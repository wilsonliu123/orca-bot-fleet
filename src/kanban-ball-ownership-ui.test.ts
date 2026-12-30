import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { describe, it } from 'node:test'
import { BotFleetApp } from './panel/app.ts'
import {
  MESSAGES,
  SUPPORTED_LOCALES,
  type LocaleCode,
  getMessages
} from './panel/i18n.ts'
import {
  KanbanStageController,
  type KanbanStageCallbacks
} from './panel/kanban-stage.ts'
import { NeedsYouReplyStore } from './panel/needs-you-reply.ts'
import {
  FLEET_VIEW_MODES,
  computeSummary,
  type FleetBotNode,
  type FleetGroup,
  type FleetItemDetailResponse,
  type FleetKanbanBotData,
  type FleetKanbanDataResponse,
  type FleetKanbanItem,
  type FleetPeerEdge,
  type FleetReplyNeedsYouInput,
  type FleetReplyNeedsYouResponse,
  type FleetSnapshot,
  type FleetWorkerNode
} from './protocol.ts'

// ============================================================================
// B1 Independent Acceptance Lock Suite (UI / Interactions / CSS / i18n / Q1&Q2)
// Feature: orca-bot-fleet Kanban Real-Time Ball Ownership & Cross-Bot Jump v2
// Scope: B4 (4 Views + 0 innerHTML/backdrop-filter/transition:all/0-rAF),
//        B5 (Wide >=740px 3-Track Swiss Catalog + L2 Urgent + Holder Caps/Overflow),
//        B6 (App Wiring + 3 Jump Entries + stopPropagation + Auto-Fading Toast + 0 Write RPC),
//        B7 (Cross-Bot Toggle + Segmented Tabs + <740px Two-Line & overflow-x:hidden),
//        B8 (Q1=A: Unattributed Activity Collapsed by Default + Expandable Jumps + Hide @ 0),
//        B9 (Q2=A: Left Bot Radar Initiated + Held Bidirectional Scope & Count),
//        B10 (11 Locales + 5 Themes Light Zero Black Blocks + NeedsYouReplyPanel Non-Regression)
// ============================================================================

const SRC_DIR = path.dirname(new URL(import.meta.url).pathname)
const PANEL_DIR = path.join(SRC_DIR, 'panel')
const KANBAN_STAGE_FILE = path.join(PANEL_DIR, 'kanban-stage.ts')
const KANBAN_STAGE_CSS_FILE = path.join(PANEL_DIR, 'kanban-stage.css')
const APP_FILE = path.join(PANEL_DIR, 'app.ts')

const BASE_NOW = 1_768_300_000_000

const REQUIRED_V2_I18N_STRING_KEYS = [
  'kanbanColTask',
  'kanbanColInitiator',
  'kanbanColHolder',
  'kanbanFilterCrossBot',
  'kanbanUnattributedTitle'
] as const

const REQUIRED_V2_I18N_FN_KEYS = ['kanbanJumpToast'] as const

const WRITE_RPC_METHODS = new Set([
  'fleet.replyNeedsYou',
  'fleet.moveBot',
  'fleet.unlockBot',
  'fleet.createGroup',
  'fleet.renameGroup',
  'fleet.deleteGroup',
  'fleet.recomputeUnlocked',
  'fleet.applyGroupSuggestion',
  'fleet.restoreGroupsStore',
  'fleet.closeBotChats',
  'fleet.dispatchWorker',
  'fleet.reassignTask'
])

type PeerEdgeWithEvidence = FleetPeerEdge & {
  sourceChatId?: string | null
  sourceDispatchId?: string | null
}

type KanbanStageCallbacksV2 = KanbanStageCallbacks & {
  onFocusPeerCollab?: (
    helperBotId: string,
    targetChatId: string | null,
    topicShort: string
  ) => void
}

function stripJsComments(source: string): string {
  return source
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/(^|[^:\\])\/\/.*$/gm, '$1')
}

function stripCssComments(source: string): string {
  return source.replace(/\/\*[\s\S]*?\*\//g, '')
}

function extractBalancedCallBlock(source: string, marker: string): string | null {
  const start = source.indexOf(marker)
  if (start < 0) return null
  const openParen = source.indexOf('(', start)
  if (openParen < 0) return null
  let depth = 0
  let inQuote: string | null = null
  for (let i = openParen; i < source.length; i += 1) {
    const ch = source[i]
    if (inQuote) {
      if (ch === '\\') {
        i += 1
      } else if (ch === inQuote) {
        inQuote = null
      }
      continue
    }
    if (ch === "'" || ch === '"' || ch === '`') {
      inQuote = ch
      continue
    }
    if (ch === '(') depth += 1
    else if (ch === ')') {
      depth -= 1
      if (depth === 0) return source.slice(start, i + 1)
    }
  }
  return null
}

function extractBraceBlocks(css: string, headerRe: RegExp): string[] {
  const blocks: string[] = []
  const re = new RegExp(headerRe.source, headerRe.flags.includes('g') ? headerRe.flags : `${headerRe.flags}g`)
  let match: RegExpExecArray | null
  while ((match = re.exec(css)) !== null) {
    const openBrace = css.indexOf('{', match.index + match[0].length - 1)
    if (openBrace < 0) continue
    let depth = 0
    for (let i = openBrace; i < css.length; i += 1) {
      if (css[i] === '{') depth += 1
      else if (css[i] === '}') {
        depth -= 1
        if (depth === 0) {
          blocks.push(css.slice(openBrace + 1, i))
          break
        }
      }
    }
  }
  return blocks
}

function kebabFromCamel(prop: string): string {
  return `data-${prop.replace(/[A-Z]/g, (ch) => `-${ch.toLowerCase()}`)}`
}

function camelFromDataAttr(attr: string): string {
  return attr.slice(5).replace(/-([a-z])/g, (_, ch: string) => ch.toUpperCase())
}

function sleep(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms))
}

async function waitForCondition(
  predicate: () => boolean,
  timeoutMs = 700,
  stepMs = 15
): Promise<boolean> {
  const deadline = Date.now() + timeoutMs
  while (Date.now() <= deadline) {
    if (predicate()) return true
    await sleep(stepMs)
  }
  return predicate()
}

// ============================================================================
// Minimal Deterministic FakeDOM Harness (with innerHTML Trap & 0-rAF Counter)
// ============================================================================

class FakeClassList {
  private set = new Set<string>()
  add(...tokens: string[]): void {
    for (const t of tokens) if (t) this.set.add(t)
  }
  remove(...tokens: string[]): void {
    for (const t of tokens) this.set.delete(t)
  }
  toggle(token: string, force?: boolean): boolean {
    const next = force ?? !this.set.has(token)
    if (next) this.set.add(token)
    else this.set.delete(token)
    return next
  }
  contains(token: string): boolean {
    return this.set.has(token)
  }
  toArray(): string[] {
    return [...this.set]
  }
  setFromString(raw: string): void {
    this.set = new Set(raw.split(/\s+/).filter(Boolean))
  }
}

class FakeElement {
  readonly tagName: string
  id = ''
  type = ''
  value = ''
  title = ''
  placeholder = ''
  disabled = false
  hidden = false
  tabIndex = 0
  scrollTop = 0
  clientWidth = 860
  clientHeight = 640
  offsetWidth = 860
  offsetHeight = 640
  focused = false
  private _text = ''
  readonly classList = new FakeClassList()
  readonly style: Record<string, string> = {
    setProperty: ((k: string, v: string) => {
      ;(this.style as Record<string, string>)[k] = v
    }) as unknown as string
  }
  readonly attrs = new Map<string, string>()
  readonly dataset: Record<string, string>
  children: FakeElement[] = []
  parentElement: FakeElement | null = null
  listeners = new Map<string, Array<(ev: unknown) => void>>()
  rect = { left: 16, top: 64, width: 320, height: 120, right: 336, bottom: 184, x: 16, y: 64 }

  constructor(tag: string) {
    this.tagName = tag.toUpperCase()
    const attrs = this.attrs
    this.dataset = new Proxy<Record<string, string>>(
      {},
      {
        get(_t, prop) {
          if (typeof prop !== 'string') return undefined
          return attrs.get(kebabFromCamel(prop))
        },
        set(_t, prop, val) {
          if (typeof prop === 'string') {
            attrs.set(kebabFromCamel(prop), String(val))
          }
          return true
        },
        deleteProperty(_t, prop) {
          if (typeof prop === 'string') attrs.delete(kebabFromCamel(prop))
          return true
        },
        has(_t, prop) {
          return typeof prop === 'string' && attrs.has(kebabFromCamel(prop))
        }
      }
    )
  }

  get isConnected(): boolean {
    return true
  }
  get parentNode(): FakeElement | null {
    return this.parentElement
  }
  get className(): string {
    return this.classList.toArray().join(' ')
  }
  set className(val: string) {
    this.classList.setFromString(val)
  }
  get textContent(): string {
    if (this.children.length === 0) return this._text
    return this._text + this.children.map((c) => c.textContent).join('')
  }
  set textContent(val: string) {
    this._text = String(val ?? '')
    this.children = []
  }

  // Runtime XSS trap
  get innerHTML(): string {
    return ''
  }
  set innerHTML(_val: string) {
    throw new Error('Security Red Line: innerHTML assignment is forbidden')
  }
  get outerHTML(): string {
    return ''
  }
  set outerHTML(_val: string) {
    throw new Error('Security Red Line: outerHTML assignment is forbidden')
  }
  insertAdjacentHTML(): never {
    throw new Error('Security Red Line: insertAdjacentHTML is forbidden')
  }

  setAttribute(k: string, v: string): void {
    const str = String(v)
    this.attrs.set(k, str)
    if (k === 'id') this.id = str
    if (k === 'class') this.className = str
    if (k === 'title') this.title = str
    if (k === 'placeholder') this.placeholder = str
    if (k === 'type') this.type = str
    if (k === 'value') this.value = str
    if (k === 'hidden') this.hidden = true
    if (k === 'disabled') this.disabled = true
  }
  getAttribute(k: string): string | null {
    if (k === 'id' && this.id) return this.id
    if (k === 'title' && this.title && !this.attrs.has('title')) return this.title
    return this.attrs.get(k) ?? null
  }
  hasAttribute(k: string): boolean {
    return this.attrs.has(k)
  }
  removeAttribute(k: string): void {
    this.attrs.delete(k)
    if (k === 'hidden') this.hidden = false
    if (k === 'disabled') this.disabled = false
  }
  appendChild<T extends FakeElement>(child: T): T {
    if (child.tagName === '#FRAGMENT') {
      for (const grand of child.children) {
        grand.parentElement = this
        this.children.push(grand)
      }
      child.children = []
      return child
    }
    if (child.parentElement && child.parentElement !== this) {
      child.parentElement.children = child.parentElement.children.filter((c) => c !== child)
    }
    child.parentElement = this
    this.children.push(child)
    return child
  }
  insertBefore<T extends FakeElement>(child: T, ref: FakeElement | null): T {
    if (!ref) return this.appendChild(child)
    if (child.parentElement && child.parentElement !== this) {
      child.parentElement.children = child.parentElement.children.filter((c) => c !== child)
    }
    const idx = this.children.indexOf(ref)
    child.parentElement = this
    if (idx < 0) this.children.push(child)
    else this.children.splice(idx, 0, child)
    return child
  }
  append(...nodes: Array<FakeElement | string>): void {
    for (const node of nodes) {
      if (typeof node === 'string') {
        const t = new FakeElement('#TEXT')
        t.textContent = node
        this.appendChild(t)
      } else {
        this.appendChild(node)
      }
    }
  }
  replaceChildren(...nodes: FakeElement[]): void {
    for (const old of this.children) old.parentElement = null
    this.children = []
    this._text = ''
    for (const n of nodes) this.appendChild(n)
  }
  remove(): void {
    if (!this.parentElement) return
    this.parentElement.children = this.parentElement.children.filter((c) => c !== this)
    this.parentElement = null
  }
  addEventListener(type: string, fn: (ev: unknown) => void): void {
    const arr = this.listeners.get(type) ?? []
    arr.push(fn)
    this.listeners.set(type, arr)
  }
  removeEventListener(type: string, fn: (ev: unknown) => void): void {
    const arr = this.listeners.get(type)
    if (!arr) return
    this.listeners.set(
      type,
      arr.filter((f) => f !== fn)
    )
  }
  dispatchEventWithBubble(
    type: string,
    extra: Record<string, unknown> = {},
    docListeners?: Map<string, Array<(ev: unknown) => void>>
  ): { stopped: boolean; defaultPrevented: boolean } {
    let stopped = false
    let defaultPrevented = false
    const ev = {
      type,
      target: this as FakeElement,
      currentTarget: this as FakeElement,
      preventDefault() {
        defaultPrevented = true
      },
      stopPropagation() {
        stopped = true
      },
      ...extra
    }
    let cur: FakeElement | null = this
    while (cur && !stopped) {
      ev.currentTarget = cur
      for (const fn of [...(cur.listeners.get(type) ?? [])]) {
        fn(ev)
      }
      cur = cur.parentElement
    }
    if (!stopped && docListeners) {
      for (const fn of [...(docListeners.get(type) ?? [])]) {
        fn(ev)
      }
    }
    return { stopped, defaultPrevented }
  }
  dispatchClick(
    docListeners?: Map<string, Array<(ev: unknown) => void>>
  ): { stopped: boolean; defaultPrevented: boolean } {
    return this.dispatchEventWithBubble('click', {}, docListeners)
  }
  focus(): void {
    this.focused = true
    ;(globalThis as Record<string, unknown>).__fakeActiveElement = this
  }
  contains(node: unknown): boolean {
    if (node === this) return true
    return this.children.some((c) => c.contains(node))
  }
  getBoundingClientRect(): DOMRect {
    return { ...this.rect, toJSON: () => ({}) } as DOMRect
  }
  closest(selector: string): FakeElement | null {
    let cur: FakeElement | null = this
    while (cur) {
      if (cur.matches(selector)) return cur
      cur = cur.parentElement
    }
    return null
  }
  private matchesSimple(rawSelector: string): boolean {
    let sel = rawSelector.trim()
    if (!sel) return false
    if (sel.includes(':not([disabled])')) {
      if (this.disabled) return false
      sel = sel.replace(/:not\(\[disabled\]\)/g, '')
    }
    const tagMatch = sel.match(/^[a-zA-Z][a-zA-Z0-9-]*/)
    if (tagMatch) {
      if (this.tagName !== tagMatch[0].toUpperCase()) return false
      sel = sel.slice(tagMatch[0].length)
    }
    const tokenRe = /#([a-zA-Z0-9_-]+)|\.([a-zA-Z0-9_-]+)|\[([a-zA-Z0-9_-]+)(?:="([^"]*)")?\]/g
    let consumed = ''
    let m: RegExpExecArray | null
    while ((m = tokenRe.exec(sel)) !== null) {
      consumed += m[0]
      if (m[1] !== undefined && this.id !== m[1]) return false
      if (m[2] !== undefined && !this.classList.contains(m[2])) return false
      if (m[3] !== undefined) {
        const attrVal = this.getAttribute(m[3])
        if (m[4] === undefined) {
          if (attrVal === null) return false
        } else if (attrVal !== m[4]) {
          return false
        }
      }
    }
    return consumed.length === sel.length
  }
  matches(selector: string): boolean {
    const groups = selector
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean)
    return groups.some((group) => {
      const tokens = group.replace(/\s*>\s*/g, ' > ').split(/\s+/).filter(Boolean)
      const last = tokens[tokens.length - 1]
      if (!this.matchesSimple(last)) return false
      let cur: FakeElement | null = this
      let idx = tokens.length - 2
      while (idx >= 0) {
        if (tokens[idx] === '>') {
          const parentSel = tokens[idx - 1]
          cur = cur?.parentElement ?? null
          if (!cur || !cur.matchesSimple(parentSel)) return false
          idx -= 2
        } else {
          const ancSel = tokens[idx]
          let anc: FakeElement | null = cur?.parentElement ?? null
          while (anc && !anc.matchesSimple(ancSel)) anc = anc.parentElement
          if (!anc) return false
          cur = anc
          idx -= 1
        }
      }
      return true
    })
  }
  querySelector(selector: string): FakeElement | null {
    return this.querySelectorAll(selector)[0] ?? null
  }
  querySelectorAll(selector: string): FakeElement[] {
    const out: FakeElement[] = []
    const visit = (node: FakeElement) => {
      for (const ch of node.children) {
        if (ch.matches(selector)) out.push(ch)
        visit(ch)
      }
    }
    visit(this)
    return out
  }
}

class FakeCanvasElement extends FakeElement {
  width = 300
  height = 150
  constructor() {
    super('canvas')
  }
  getContext(): null {
    return null
  }
}

class FakeInputElement extends FakeElement {
  constructor() {
    super('input')
  }
}

function createFakeEl(tag: string): FakeElement {
  const lower = tag.toLowerCase()
  if (lower === 'canvas') return new FakeCanvasElement()
  if (lower === 'input') return new FakeInputElement()
  return new FakeElement(tag)
}

async function withFakeDom(
  run: (ctx: {
    host: FakeElement
    docListeners: Map<string, Array<(ev: unknown) => void>>
    getRafCount: () => number
  }) => Promise<void>
): Promise<void> {
  const g = globalThis as Record<string, unknown>
  const prev = {
    document: g.document,
    window: g.window,
    HTMLElement: g.HTMLElement,
    HTMLCanvasElement: g.HTMLCanvasElement,
    HTMLInputElement: g.HTMLInputElement,
    requestAnimationFrame: g.requestAnimationFrame,
    cancelAnimationFrame: g.cancelAnimationFrame,
    getComputedStyle: g.getComputedStyle
  }

  let rafCount = 0
  const docListeners = new Map<string, Array<(ev: unknown) => void>>()
  const docEl = new FakeElement('html')
  const bodyEl = new FakeElement('body')
  const host = new FakeElement('div')
  bodyEl.appendChild(host)

  g.HTMLElement = FakeElement
  g.HTMLCanvasElement = FakeCanvasElement
  g.HTMLInputElement = FakeInputElement
  g.getComputedStyle = () => ({ getPropertyValue: () => '' })
  g.requestAnimationFrame = () => {
    rafCount += 1
    return rafCount
  }
  g.cancelAnimationFrame = () => {}
  g.window = {
    devicePixelRatio: 1,
    innerWidth: 960,
    innerHeight: 720,
    getComputedStyle: g.getComputedStyle,
    addEventListener() {},
    removeEventListener() {},
    matchMedia: () => ({ matches: false, addEventListener() {} }),
    getSelection: () => ({ toString: () => '' })
  }
  g.document = {
    documentElement: docEl,
    body: bodyEl,
    hidden: false,
    visibilityState: 'visible',
    createElement: (tag: string) => createFakeEl(tag),
    createElementNS: (_ns: string, tag: string) => createFakeEl(tag),
    createDocumentFragment: () => new FakeElement('#FRAGMENT'),
    createTextNode: (t: string) => {
      const n = new FakeElement('#TEXT')
      n.textContent = t
      return n
    },
    addEventListener(type: string, fn: (ev: unknown) => void) {
      const arr = docListeners.get(type) ?? []
      arr.push(fn)
      docListeners.set(type, arr)
    },
    removeEventListener(type: string, fn: (ev: unknown) => void) {
      docListeners.set(
        type,
        (docListeners.get(type) ?? []).filter((f) => f !== fn)
      )
    },
    get activeElement() {
      return g.__fakeActiveElement ?? null
    }
  }

  try {
    await run({ host, docListeners, getRafCount: () => rafCount })
  } finally {
    g.document = prev.document
    g.window = prev.window
    g.HTMLElement = prev.HTMLElement
    g.HTMLCanvasElement = prev.HTMLCanvasElement
    g.HTMLInputElement = prev.HTMLInputElement
    g.requestAnimationFrame = prev.requestAnimationFrame
    g.cancelAnimationFrame = prev.cancelAnimationFrame
    g.getComputedStyle = prev.getComputedStyle
  }
}

// ============================================================================
// Factories (Non-Default, Distinct Values)
// ============================================================================

function makeGroup(id = 'grp-fleet', name = 'Core Fleet'): FleetGroup {
  return { id, name, order: 1, isCustom: true }
}

function makeWorker(overrides: Partial<FleetWorkerNode> = {}): FleetWorkerNode {
  return {
    id: overrides.id ?? 'wk-ui-301',
    workspaceListId: overrides.workspaceListId ?? 'ws-wk-ui-301',
    worktreeId: overrides.worktreeId ?? 'wt-wk-ui-301',
    path: overrides.path ?? '/work/repo/feat-ball',
    name: overrides.name ?? 'worker-ball',
    repo: overrides.repo ?? 'orca-bot-fleet',
    branch: overrides.branch ?? 'feat/ball-ui',
    agent: overrides.agent ?? 'codex',
    state: overrides.state ?? 'working',
    taskTitle: overrides.taskTitle ?? 'Implement ball track',
    terminalId: overrides.terminalId ?? null,
    dispatchId: overrides.dispatchId ?? 'ctx_ui_301',
    taskId: overrides.taskId ?? 'task_ui_301',
    originChatId: overrides.originChatId ?? null,
    prLink: overrides.prLink ?? null,
    lastActivityAt: overrides.lastActivityAt ?? BASE_NOW - 2_000
  }
}

function makeItem(
  overrides: Partial<FleetKanbanItem> & { uid: string; title: string }
): FleetKanbanItem {
  return {
    number: overrides.number ?? 201,
    status: overrides.status ?? 'in_progress',
    doneMeans: overrides.doneMeans ?? 'Verified',
    question: overrides.question ?? null,
    waitText: overrides.waitText ?? null,
    waitAt: overrides.waitAt ?? null,
    chatId: overrides.chatId ?? `chat-${overrides.uid}`,
    chatKind: overrides.chatKind ?? 'side',
    prLink: overrides.prLink ?? null,
    dispatchRefs: overrides.dispatchRefs ?? [],
    createdAt: overrides.createdAt ?? BASE_NOW - 60_000,
    updatedAt: overrides.updatedAt ?? BASE_NOW - 3_000,
    ...overrides
  }
}

function makeBotData(
  botId: string,
  overrides: Partial<FleetKanbanBotData> = {}
): FleetKanbanBotData {
  return {
    botId,
    plannedItems: overrides.plannedItems ?? [],
    inProgressItems: overrides.inProgressItems ?? [],
    waitingItems: overrides.waitingItems ?? [],
    needsYouItems: overrides.needsYouItems ?? [],
    truncatedCounts: overrides.truncatedCounts ?? {
      planned: 0,
      inProgress: 0,
      waiting: 0,
      needsYou: 0
    }
  }
}

function makeEdge(
  overrides: Partial<PeerEdgeWithEvidence> & { peerBotId: string; peerBotName: string }
): PeerEdgeWithEvidence {
  return {
    direction: overrides.direction ?? 'outbound',
    kind: overrides.kind ?? 'pending',
    targetChatId: overrides.targetChatId ?? `chat-dst-${overrides.peerBotId}`,
    topicShort: overrides.topicShort ?? `Topic for ${overrides.peerBotName}`,
    sourceChatId: overrides.sourceChatId ?? null,
    sourceDispatchId: overrides.sourceDispatchId ?? null,
    ...overrides
  }
}

function makeBot(
  overrides: Partial<FleetBotNode> & { id: string; name: string }
): FleetBotNode {
  return {
    dirName: overrides.dirName ?? overrides.id,
    agent: overrides.agent ?? 'codex',
    workspaceListId: overrides.workspaceListId ?? `folder:${overrides.id}`,
    path: overrides.path ?? `/bots/${overrides.id}`,
    avatarKey: overrides.avatarKey ?? null,
    avatarColor: overrides.avatarColor ?? '#38bdf8',
    groupId: overrides.groupId ?? 'grp-fleet',
    groupLocked: overrides.groupLocked ?? false,
    state: overrides.state ?? 'running',
    unread: overrides.unread ?? false,
    needsYouCount: overrides.needsYouCount ?? 0,
    needsYouItems: overrides.needsYouItems ?? [],
    waitingCount: overrides.waitingCount ?? 0,
    plannedCount: overrides.plannedCount ?? 0,
    inProgressCount: overrides.inProgressCount ?? 1,
    waitingLabel: overrides.waitingLabel ?? null,
    peerEdges: overrides.peerEdges ?? [],
    runningWorkerCount: overrides.runningWorkerCount ?? 0,
    workers: overrides.workers ?? [],
    lastActivityAt: overrides.lastActivityAt ?? BASE_NOW - 2_000,
    justFinishedAt: overrides.justFinishedAt ?? null,
    specialty: overrides.specialty ?? 'Engineering',
    ...overrides
  }
}

// ============================================================================
// B4. Zero New Views + Hard Guardrails (0 innerHTML, 0 backdrop-filter,
//     0 transition: all, 0 requestAnimationFrame)
// ============================================================================

describe('B4: Zero new views & hard security/performance guardrails', () => {
  it('B4.1 keeps strictly 4 views and enforces 0 innerHTML, 0 backdrop-filter, 0 transition: all, and 0 requestAnimationFrame', async () => {
    assert.deepEqual(
      [...FLEET_VIEW_MODES],
      ['deck', 'office', 'gantry', 'kanban', 'state'],
      'FLEET_VIEW_MODES must list the exact 5 supported views including state'
    )

    const tsCode = stripJsComments(fs.readFileSync(KANBAN_STAGE_FILE, 'utf8'))
    const cssCode = stripCssComments(fs.readFileSync(KANBAN_STAGE_CSS_FILE, 'utf8'))

    assert.equal(
      /\.(?:innerHTML|outerHTML)\b|insertAdjacentHTML\s*\(/.test(tsCode),
      false,
      'Hard Guardrail: 0 innerHTML / outerHTML / insertAdjacentHTML in kanban-stage.ts'
    )
    assert.equal(
      /\brequestAnimationFrame\s*\(/.test(tsCode),
      false,
      'Hard Guardrail: 0 requestAnimationFrame in kanban-stage.ts'
    )
    assert.equal(
      /(?:-webkit-)?backdrop-filter\s*:/i.test(cssCode),
      false,
      'Hard Guardrail: 0 backdrop-filter in kanban-stage.css'
    )
    assert.equal(
      /\btransition(?:-property)?\s*:\s*[^;{}]*\ball\b/i.test(cssCode),
      false,
      'Hard Guardrail: 0 transition: all in kanban-stage.css'
    )

    // Runtime 0-rAF verification
    await withFakeDom(async ({ host, getRafCount }) => {
      const grp = makeGroup()
      const botA = makeBot({
        id: 'bot-b4-a',
        name: 'Alpha Lead',
        peerEdges: [
          makeEdge({
            peerBotId: 'bot-b4-b',
            peerBotName: 'Beta Peer',
            sourceChatId: 'chat-b4-side',
            targetChatId: 'chat-b4-peer'
          })
        ]
      })
      const botB = makeBot({ id: 'bot-b4-b', name: 'Beta Peer', state: 'running', inProgressCount: 0 })

      const ctrl = new KanbanStageController(
        host as unknown as HTMLElement,
        {
          populateAvatarSlot: () => {},
          getOpenChatsCount: () => 1,
          fetchKanbanData: async () => ({
            generatedAt: BASE_NOW,
            seq: 1,
            bots: {
              'bot-b4-a': makeBotData('bot-b4-a', {
                inProgressItems: [
                  makeItem({
                    uid: 'b4-item-1',
                    title: 'Verify 0-rAF ball track',
                    chatId: 'chat-b4-side',
                    chatKind: 'side'
                  })
                ]
              }),
              'bot-b4-b': makeBotData('bot-b4-b')
            },
            automations: [],
            automationsStatus: 'empty'
          }),
          fetchBotDoneHistory: async () => ({ ok: true, botId: 'bot-b4-a', items: [], nextCursor: null }),
          onFocusBot: () => {},
          onOpenBotDetail: () => {},
          onFocusPeerCollab: () => {},
          prefersReducedMotion: () => false
        } as KanbanStageCallbacksV2
      )

      try {
        ctrl.update({
          groups: [grp],
          bots: [botA, botB],
          seq: 1,
          width: 900,
          locale: 'en',
          msg: getMessages('en')
        })
        await waitForCondition(() => host.textContent.includes('Verify 0-rAF ball track'))
        assert.equal(getRafCount(), 0, 'Kanban render must schedule 0 requestAnimationFrame calls')
      } finally {
        ctrl.dispose()
      }
    })
  })
})

// ============================================================================
// B5. Wide (>=740px) Fixed 3-Track Swiss Catalog + L2 Urgent + Holder Caps
// ============================================================================

describe('B5: Wide (>=740px) fixed 3-track Swiss catalog, L2 Urgent & holder overflow', () => {
  it('B5.1 renders L2 Urgent pinned (no 3px border-left), 3-track micro header, passive initiator states, and 0 persistent legend', async () => {
    const cssCode = stripCssComments(fs.readFileSync(KANBAN_STAGE_CSS_FILE, 'utf8'))
    assert.equal(
      /border-left(?:-width)?\s*:\s*(?:[3-9]|\d{2,})px\b/i.test(cssCode),
      false,
      'B5 Red Line: L2 Urgent cards must NOT use a thick border-left: 3px accent bar'
    )

    await withFakeDom(async ({ host }) => {
      const grp = makeGroup()
      const openedDetails: string[] = []
      const peerJumps: Array<[string, string | null, string]> = []

      const localWorker = makeWorker({
        id: 'wk-b5-local',
        dispatchId: 'ctx_b5_local_work',
        state: 'working'
      })

      const botOrigin = makeBot({
        id: 'bot-b5-origin',
        name: 'Lead Planner',
        state: 'running_needs_you',
        needsYouCount: 1,
        runningWorkerCount: 1,
        workers: [localWorker],
        peerEdges: [
          makeEdge({
            peerBotId: 'bot-b5-peer',
            peerBotName: 'Security Auditor',
            targetChatId: 'chat-b5-peer-dst',
            topicShort: 'Audit JWT',
            sourceChatId: 'chat-b5-wait-only'
          })
        ]
      })
      const botPeer = makeBot({
        id: 'bot-b5-peer',
        name: 'Security Auditor',
        state: 'running',
        inProgressCount: 0
      })

      const kanbanData: FleetKanbanDataResponse = {
        generatedAt: BASE_NOW,
        seq: 10,
        bots: {
          'bot-b5-origin': makeBotData('bot-b5-origin', {
            needsYouItems: [
              makeItem({
                uid: 'b5-urgent-1',
                number: 11,
                status: 'needs_you',
                title: 'Approve production cutover',
                question: 'Ship v0.12 now?',
                chatId: 'chat-b5-ny',
                chatKind: 'side'
              })
            ],
            inProgressItems: [
              makeItem({
                uid: 'b5-local-run',
                number: 12,
                status: 'in_progress',
                title: 'Compile Rust tokenizer locally',
                chatId: 'chat-b5-local',
                chatKind: 'side',
                dispatchRefs: ['ctx_b5_local_work']
              })
            ],
            waitingItems: [
              makeItem({
                uid: 'b5-peer-wait',
                number: 13,
                status: 'waiting',
                title: 'Wait for JWT security signoff',
                waitText: 'Pending audit',
                chatId: 'chat-b5-wait-only',
                chatKind: 'side'
              })
            ]
          }),
          'bot-b5-peer': makeBotData('bot-b5-peer')
        },
        automations: [],
        automationsStatus: 'empty'
      }

      const msg = getMessages('zh-TW')
      const ctrl = new KanbanStageController(
        host as unknown as HTMLElement,
        {
          populateAvatarSlot: () => {},
          getOpenChatsCount: () => 2,
          fetchKanbanData: async () => kanbanData,
          fetchBotDoneHistory: async () => ({
            ok: true,
            botId: 'bot-b5-origin',
            items: [],
            nextCursor: null
          }),
          onFocusBot: () => {},
          onOpenBotDetail: (bot) => openedDetails.push(bot.id),
          onFocusPeerCollab: (peerId, chatId, topic) => peerJumps.push([peerId, chatId, topic]),
          prefersReducedMotion: () => true
        } as KanbanStageCallbacksV2
      )

      try {
        ctrl.update({
          groups: [grp],
          bots: [botOrigin, botPeer],
          seq: 10,
          width: 920,
          locale: 'zh-TW',
          msg
        })
        const ready = await waitForCondition(
          () => host.querySelector('[data-kanban-card="item:b5-local-run"]') !== null
        )
        assert.ok(ready, 'Expected kanban rows to render after fetchKanbanData')

        // 1. L2 Urgent pinned before Active section
        const sections = host.querySelectorAll('.bf-kanban-section')
        assert.ok(sections.length >= 2, 'Expected urgent and active sections')
        assert.ok(
          sections[0].classList.contains('bf-kanban-section--urgent'),
          'L2 Urgent section must be pinned first'
        )

        // 2. Three-track micro column header & 0 persistent legend/tutorial banner
        const colHeader = host.querySelector('[data-kanban-col-header="1"]')
        assert.ok(
          colHeader,
          'Wide (>=740px) task list must render 3-track micro column header [data-kanban-col-header="1"]'
        )
        const msgRec = msg as unknown as Record<string, unknown>
        assert.equal(typeof msgRec.kanbanColTask, 'string', 'Missing i18n key msg.kanbanColTask')
        assert.equal(typeof msgRec.kanbanColInitiator, 'string', 'Missing i18n key msg.kanbanColInitiator')
        assert.equal(typeof msgRec.kanbanColHolder, 'string', 'Missing i18n key msg.kanbanColHolder')
        assert.ok(colHeader.textContent.includes(msgRec.kanbanColTask as string))
        assert.ok(colHeader.textContent.includes(msgRec.kanbanColInitiator as string))
        assert.ok(colHeader.textContent.includes(msgRec.kanbanColHolder as string))
        assert.equal(
          host.querySelectorAll('[data-kanban-legend], [data-kanban-tutorial], .bf-kanban-legend').length,
          0,
          'Must render 0 persistent tutorial banner / bottom legend'
        )

        // 3. Initiator track: passive non-button info, working dot on local worker, dimmed on pure handoff wait
        const localRow = host.querySelector('[data-kanban-card="item:b5-local-run"]')!
        const localInit = localRow.querySelector('[data-kanban-initiator="bot-b5-origin"]')
        assert.ok(localInit, 'Task row must render initiator column [data-kanban-initiator="<botId>"]')
        assert.notEqual(
          localInit.tagName,
          'BUTTON',
          'Initiator track must be passive info (not an action button capsule)'
        )
        assert.ok(
          localInit.querySelector('[data-kanban-initiator-working="1"]'),
          'Initiator with active local worker must display working indicator [data-kanban-initiator-working="1"]'
        )

        const waitRow = host.querySelector('[data-kanban-card="item:b5-peer-wait"]')!
        const waitInit = waitRow.querySelector('[data-kanban-initiator="bot-b5-origin"]')
        assert.ok(waitInit, 'Waiting handoff row must render initiator column')
        assert.ok(
          waitInit.dataset.kanbanInitiatorDimmed === '1' || waitInit.classList.contains('is-dimmed'),
          'Initiator purely waiting on external peer ball must show dimmed state (data-kanban-initiator-dimmed="1" or .is-dimmed)'
        )

        // Clicking initiator column opens parent task detail (NOT peer jump)
        waitInit.dispatchClick()
        assert.equal(openedDetails.length, 1, 'Clicking initiator/row must activate parent task')
        assert.equal(openedDetails[0], 'bot-b5-origin')
        assert.equal(peerJumps.length, 0, 'Clicking initiator column must NOT trigger onFocusPeerCollab')
      } finally {
        ctrl.dispose()
      }
    })
  })

  it('B5.2 renders muted — for single-Bot task, caps direct cross-Bot holder buttons at 2 (needs_you first), and opens +N ▾ overflow popover', async () => {
    await withFakeDom(async ({ host }) => {
      const grp = makeGroup()
      const botOrigin = makeBot({
        id: 'bot-b52-origin',
        name: 'Origin Lead',
        peerEdges: [
          makeEdge({
            peerBotId: 'bot-b52-run',
            peerBotName: 'Builder Bot',
            targetChatId: 'chat-dst-b52-run',
            topicShort: 'Compile artifact',
            sourceDispatchId: 'ctx_b52_1'
          }),
          makeEdge({
            peerBotId: 'bot-b52-wait',
            peerBotName: 'Docs Bot',
            targetChatId: 'chat-dst-b52-wait',
            topicShort: 'Draft release notes',
            sourceDispatchId: 'ctx_b52_2'
          }),
          makeEdge({
            peerBotId: 'bot-b52-ny',
            peerBotName: 'Security Gate',
            targetChatId: 'chat-dst-b52-ny',
            topicShort: 'Approve IAM policy',
            sourceDispatchId: 'ctx_b52_3'
          })
        ]
      })
      const botRun = makeBot({ id: 'bot-b52-run', name: 'Builder Bot', state: 'running', inProgressCount: 0 })
      const botWait = makeBot({ id: 'bot-b52-wait', name: 'Docs Bot', state: 'waiting', inProgressCount: 0 })
      const botNy = makeBot({
        id: 'bot-b52-ny',
        name: 'Security Gate',
        state: 'needs_you',
        needsYouCount: 1,
        inProgressCount: 0
      })

      const kanbanData: FleetKanbanDataResponse = {
        generatedAt: BASE_NOW,
        seq: 11,
        bots: {
          'bot-b52-origin': makeBotData('bot-b52-origin', {
            inProgressItems: [
              makeItem({
                uid: 'b52-solo',
                number: 21,
                status: 'in_progress',
                title: 'Pure single-bot refactor',
                chatId: 'chat-b52-solo',
                chatKind: 'side',
                dispatchRefs: []
              }),
              makeItem({
                uid: 'b52-multi3',
                number: 22,
                status: 'in_progress',
                title: 'Three-peer parallel review',
                chatId: 'chat-b52-multi',
                chatKind: 'side',
                dispatchRefs: ['ctx_b52_1', 'ctx_b52_2', 'ctx_b52_3']
              })
            ]
          }),
          'bot-b52-run': makeBotData('bot-b52-run'),
          'bot-b52-wait': makeBotData('bot-b52-wait'),
          'bot-b52-ny': makeBotData('bot-b52-ny')
        },
        automations: [],
        automationsStatus: 'empty'
      }

      const ctrl = new KanbanStageController(
        host as unknown as HTMLElement,
        {
          populateAvatarSlot: () => {},
          getOpenChatsCount: () => 1,
          fetchKanbanData: async () => kanbanData,
          fetchBotDoneHistory: async () => ({ ok: true, botId: 'bot-b52-origin', items: [], nextCursor: null }),
          onFocusBot: () => {},
          onOpenBotDetail: () => {},
          onFocusPeerCollab: () => {},
          prefersReducedMotion: () => true
        } as KanbanStageCallbacksV2
      )

      try {
        ctrl.update({
          groups: [grp],
          bots: [botOrigin, botRun, botWait, botNy],
          seq: 11,
          width: 920,
          locale: 'en',
          msg: getMessages('en')
        })
        const ready = await waitForCondition(
          () => host.querySelector('[data-kanban-card="item:b52-multi3"]') !== null
        )
        assert.ok(ready)

        // 1. Pure single-Bot task shows muted — and 0 jump buttons
        const soloRow = host.querySelector('[data-kanban-card="item:b52-solo"]')!
        const soloHolderCell = soloRow.querySelector('[data-kanban-holder-cell="1"]')
        assert.ok(soloHolderCell, 'Task row must render holder column [data-kanban-holder-cell="1"]')
        assert.ok(
          soloHolderCell.textContent.includes('—'),
          `Pure single-Bot holder cell must show muted "—", got "${soloHolderCell.textContent}"`
        )
        assert.equal(
          soloHolderCell.querySelectorAll('button').length,
          0,
          'Pure single-Bot holder cell must contain 0 action buttons'
        )
        assert.equal(
          soloHolderCell.textContent.includes('↗'),
          false,
          'Pure single-Bot holder cell must NOT contain ↗ jump glyph'
        )

        // 2. 3-holder task shows max 2 direct <button> pills (needs_you prioritized first!) + [+1 ▾] overflow button
        const multiRow = host.querySelector('[data-kanban-card="item:b52-multi3"]')!
        const holderCell = multiRow.querySelector('[data-kanban-holder-cell="1"]')
        assert.ok(holderCell, 'Multi-holder row must render holder column [data-kanban-holder-cell="1"]')

        const directHolderBtns = holderCell.querySelectorAll('button[data-kanban-holder-btn]')
        assert.equal(
          directHolderBtns.length,
          2,
          `Direct visible holder buttons must cap at 2 (got ${directHolderBtns.length})`
        )
        assert.equal(
          directHolderBtns[0].dataset.kanbanHolderBtn,
          'bot-b52-ny',
          'needs_you peer holder must be ordered first among direct pills'
        )
        for (const btn of directHolderBtns) {
          assert.ok(btn.textContent.includes('↗'), 'Each holder capsule button must show ↗ jump glyph')
          assert.ok(
            btn.dataset.holderState || btn.querySelector('[data-holder-state]'),
            'Each holder capsule button must carry peer state indicator (data-holder-state)'
          )
        }

        // 3. Overflow trigger [+1 ▾] opens popover revealing 3rd holder button
        const overflowBtn = holderCell.querySelector('button[data-kanban-holder-overflow="1"]')
        assert.ok(overflowBtn, '3rd+ holders must collapse into button[data-kanban-holder-overflow="1"]')
        assert.equal(overflowBtn.getAttribute('aria-expanded'), 'false')
        assert.ok(
          overflowBtn.textContent.includes('+1') && overflowBtn.textContent.includes('▾'),
          `Overflow trigger must show "+1 ▾", got "${overflowBtn.textContent}"`
        )

        overflowBtn.dispatchClick()
        const refreshedMulti = host.querySelector('[data-kanban-card="item:b52-multi3"]')!
        const expandedOverflowBtn = refreshedMulti.querySelector('button[data-kanban-holder-overflow="1"]')
        assert.equal(expandedOverflowBtn?.getAttribute('aria-expanded'), 'true')

        const popover = host.querySelector('[data-kanban-holder-popover="1"]')
        assert.ok(popover, 'Clicking +N ▾ must open holder overflow popover [data-kanban-holder-popover="1"]')
        const overflowPeerBtn = popover.querySelector('button[data-kanban-holder-btn="bot-b52-wait"]')
        assert.ok(
          overflowPeerBtn && overflowPeerBtn.textContent.includes('↗'),
          'Overflow popover must contain clickable 3rd holder button with ↗'
        )
      } finally {
        ctrl.dispose()
      }
    })
  })
})

// ============================================================================
// B6. One-Click Side Chat Jump (3 Entry Points) + App Wiring + Auto-Fading Toast
//     + Zero Write RPC Red Line
// ============================================================================

describe('B6: App wiring, 3 cross-Bot jump entry points, stopPropagation, auto-fading Toast & 0 write RPCs', () => {
  it('B6.1 wires onFocusPeerCollab in app.ts, jumps from direct/overflow/unattributed with stopPropagation + auto-fading Toast, and sends 0 write RPCs', async () => {
    // 1. Static wiring check on src/panel/app.ts (balanced parens, param-name & formatting agnostic)
    const appSource = stripJsComments(fs.readFileSync(APP_FILE, 'utf8'))
    const kanbanCtorBlock = extractBalancedCallBlock(appSource, 'new KanbanStageController(')
    assert.ok(kanbanCtorBlock, 'Expected balanced new KanbanStageController(...) call in src/panel/app.ts')
    assert.match(
      kanbanCtorBlock,
      /\bonFocusPeerCollab\s*(?::|\()/,
      'src/panel/app.ts must wire onFocusPeerCollab into KanbanStageController'
    )
    assert.match(
      kanbanCtorBlock,
      /\bonFocusPeerCollab[\s\S]*?this\.focusPeerCollab\s*\(/,
      'src/panel/app.ts onFocusPeerCollab callback must delegate to this.focusPeerCollab(...)'
    )

    // 2. Unit DOM test of all 3 jump entry points + stopPropagation + auto-fading toast
    await withFakeDom(async ({ host }) => {
      const grp = makeGroup()
      const peerJumps: Array<{ peerBotId: string; targetChatId: string | null; topicShort: string }> = []
      let parentRowActivations = 0
      let focusBotCalls = 0
      let focusWorkerCalls = 0

      const botOrigin = makeBot({
        id: 'bot-b6-origin',
        name: 'Origin Coordinator',
        peerEdges: [
          makeEdge({
            peerBotId: 'bot-b6-p1',
            peerBotName: 'Alpha Peer',
            targetChatId: 'chat-b6-p1',
            topicShort: 'Check direct jump',
            sourceDispatchId: 'ctx_b6_1'
          }),
          makeEdge({
            peerBotId: 'bot-b6-p2',
            peerBotName: 'Beta Peer',
            targetChatId: 'chat-b6-p2',
            topicShort: 'Check second pill',
            sourceDispatchId: 'ctx_b6_2'
          }),
          makeEdge({
            peerBotId: 'bot-b6-p3',
            peerBotName: 'Gamma Overflow',
            targetChatId: 'chat-b6-p3',
            topicShort: 'Check overflow jump',
            sourceDispatchId: 'ctx_b6_3'
          }),
          makeEdge({
            peerBotId: 'bot-b6-unattr',
            peerBotName: 'Delta Unattributed',
            targetChatId: 'chat-b6-unattr',
            topicShort: 'Check unattributed jump',
            sourceDispatchId: null,
            sourceChatId: 'chat-b6-home'
          })
        ]
      })
      const peers = [
        makeBot({ id: 'bot-b6-p1', name: 'Alpha Peer', state: 'needs_you', needsYouCount: 1, inProgressCount: 0 }),
        makeBot({ id: 'bot-b6-p2', name: 'Beta Peer', state: 'running', inProgressCount: 0 }),
        makeBot({ id: 'bot-b6-p3', name: 'Gamma Overflow', state: 'waiting', inProgressCount: 0 }),
        makeBot({ id: 'bot-b6-unattr', name: 'Delta Unattributed', state: 'running', inProgressCount: 0 })
      ]

      const kanbanData: FleetKanbanDataResponse = {
        generatedAt: BASE_NOW,
        seq: 20,
        bots: {
          'bot-b6-origin': makeBotData('bot-b6-origin', {
            inProgressItems: [
              makeItem({
                uid: 'b6-multi',
                number: 31,
                status: 'in_progress',
                title: 'Multi-peer task for jump test',
                chatId: 'chat-b6-side',
                chatKind: 'side',
                dispatchRefs: ['ctx_b6_1', 'ctx_b6_2', 'ctx_b6_3']
              }),
              makeItem({
                uid: 'b6-home-1',
                number: 32,
                status: 'in_progress',
                title: 'Home stream item 1',
                chatId: 'chat-b6-home',
                chatKind: 'home'
              }),
              makeItem({
                uid: 'b6-home-2',
                number: 33,
                status: 'waiting',
                title: 'Home stream item 2',
                chatId: 'chat-b6-home',
                chatKind: 'home'
              })
            ]
          }),
          'bot-b6-p1': makeBotData('bot-b6-p1'),
          'bot-b6-p2': makeBotData('bot-b6-p2'),
          'bot-b6-p3': makeBotData('bot-b6-p3'),
          'bot-b6-unattr': makeBotData('bot-b6-unattr')
        },
        automations: [],
        automationsStatus: 'empty'
      }

      // Deterministic virtual timer harness for toast auto-dismiss (supports 1- or 2-stage fade within <=6000ms)
      const origSetTimeout = globalThis.setTimeout
      const origClearTimeout = globalThis.clearTimeout
      let virtualNow = 0
      let nextVirtualId = 10_000
      const pendingTimers = new Map<number, { dueAt: number; fn: () => void }>()
      const virtualSetTimeout = ((
        fn: (...args: unknown[]) => void,
        delay = 0,
        ...args: unknown[]
      ) => {
        const id = nextVirtualId++
        const ms = typeof delay === 'number' && Number.isFinite(delay) ? Math.max(0, delay) : 0
        pendingTimers.set(id, { dueAt: virtualNow + ms, fn: () => fn(...args) })
        return id as unknown as ReturnType<typeof setTimeout>
      }) as typeof setTimeout
      const virtualClearTimeout = ((id: unknown) => {
        if (typeof id === 'number') pendingTimers.delete(id)
        origClearTimeout(id as ReturnType<typeof setTimeout>)
      }) as typeof clearTimeout
      const advanceVirtualTime = (deltaMs: number): number => {
        const target = virtualNow + deltaMs
        let fired = 0
        while (true) {
          let nextId: number | null = null
          let nextDue = Infinity
          for (const [id, entry] of pendingTimers) {
            if (entry.dueAt <= target && entry.dueAt < nextDue) {
              nextDue = entry.dueAt
              nextId = id
            }
          }
          if (nextId === null) break
          const entry = pendingTimers.get(nextId)!
          pendingTimers.delete(nextId)
          virtualNow = entry.dueAt
          fired += 1
          entry.fn()
        }
        virtualNow = target
        return fired
      }

      const ctrl = new KanbanStageController(
        host as unknown as HTMLElement,
        {
          populateAvatarSlot: () => {},
          getOpenChatsCount: () => 1,
          fetchKanbanData: async () => kanbanData,
          fetchBotDoneHistory: async () => ({ ok: true, botId: 'bot-b6-origin', items: [], nextCursor: null }),
          onFocusBot: () => {
            focusBotCalls += 1
          },
          onOpenBotDetail: () => {
            parentRowActivations += 1
          },
          onFocusWorker: () => {
            focusWorkerCalls += 1
          },
          onFocusPeerCollab: (peerBotId, targetChatId, topicShort) => {
            peerJumps.push({ peerBotId, targetChatId, topicShort })
          },
          prefersReducedMotion: () => true
        } as KanbanStageCallbacksV2
      )

      try {
        ctrl.update({
          groups: [grp],
          bots: [botOrigin, ...peers],
          seq: 20,
          width: 920,
          locale: 'en',
          msg: getMessages('en')
        })
        const ready = await waitForCondition(
          () => host.querySelector('[data-kanban-card="item:b6-multi"]') !== null
        )
        assert.ok(ready)

        const winObj = globalThis.window as unknown as Record<string, unknown>
        globalThis.setTimeout = virtualSetTimeout
        globalThis.clearTimeout = virtualClearTimeout
        winObj.setTimeout = virtualSetTimeout
        winObj.clearTimeout = virtualClearTimeout

        // Entry 1: Direct visible holder pill on regular task row
        const directBtn = host.querySelector(
          '[data-kanban-card="item:b6-multi"] button[data-kanban-holder-btn="bot-b6-p1"]'
        )
        assert.ok(directBtn, 'Entry 1: expected direct holder button for bot-b6-p1')
        const directEvt = directBtn.dispatchClick()
        assert.equal(directEvt.stopped, true, 'Direct holder click must call stopPropagation()')
        assert.deepEqual(peerJumps[0], {
          peerBotId: 'bot-b6-p1',
          targetChatId: 'chat-b6-p1',
          topicShort: 'Check direct jump'
        })
        assert.equal(parentRowActivations, 0, 'Direct holder click must NOT bubble to parent row detail')

        // Verify jump feedback Toast appears and auto-dismisses within <= 6000ms
        const toastEl = host.querySelector('[data-kanban-jump-toast="1"]')
        assert.ok(toastEl, 'Clicking a cross-Bot holder pill must render jump feedback toast [data-kanban-jump-toast="1"]')
        assert.equal(toastEl.getAttribute('role'), 'status')
        assert.ok(
          toastEl.textContent.includes('Alpha Peer'),
          `Jump toast must mention target peer name, got "${toastEl.textContent}"`
        )
        const firedCount = advanceVirtualTime(6_000)
        assert.ok(firedCount > 0, 'Jump toast must schedule auto-dismiss timer (<= 6000ms)')
        assert.equal(
          host.querySelector('[data-kanban-jump-toast="1"]'),
          null,
          'Jump toast must auto-fade / remove after advancing 6000ms'
        )

        // Entry 2: Overflow [+1 ▾] popover holder button
        const overflowBtn = host.querySelector(
          '[data-kanban-card="item:b6-multi"] button[data-kanban-holder-overflow="1"]'
        )
        assert.ok(overflowBtn, 'Entry 2: expected overflow button')
        overflowBtn.dispatchClick()
        const popoverBtn = host.querySelector(
          '[data-kanban-holder-popover="1"] button[data-kanban-holder-btn="bot-b6-p3"]'
        )
        assert.ok(popoverBtn, 'Entry 2: expected overflow holder button for bot-b6-p3')
        const popEvt = popoverBtn.dispatchClick()
        assert.equal(popEvt.stopped, true, 'Overflow holder click must call stopPropagation()')
        assert.deepEqual(peerJumps[1], {
          peerBotId: 'bot-b6-p3',
          targetChatId: 'chat-b6-p3',
          topicShort: 'Check overflow jump'
        })
        assert.equal(parentRowActivations, 0, 'Overflow holder click must NOT trigger parent row detail')

        // Entry 3: Unattributed activity cross-Bot jump button
        const unattrToggle = host.querySelector('button[data-kanban-unattributed-toggle="1"]')
        assert.ok(unattrToggle, 'Entry 3: expected unattributed toggle button')
        unattrToggle.dispatchClick()
        const unattrPeerBtn = host.querySelector(
          '[data-kanban-unattributed="1"] button[data-kanban-holder-btn="bot-b6-unattr"]'
        )
        assert.ok(unattrPeerBtn, 'Entry 3: expected unattributed cross-Bot jump button')
        const unattrEvt = unattrPeerBtn.dispatchClick()
        assert.equal(unattrEvt.stopped, true, 'Unattributed holder click must call stopPropagation()')
        assert.deepEqual(peerJumps[2], {
          peerBotId: 'bot-b6-unattr',
          targetChatId: 'chat-b6-unattr',
          topicShort: 'Check unattributed jump'
        })
        assert.equal(parentRowActivations, 0)
        assert.equal(focusBotCalls, 0)
        assert.equal(focusWorkerCalls, 0)
      } finally {
        globalThis.setTimeout = origSetTimeout
        globalThis.clearTimeout = origClearTimeout
        pendingTimers.clear()
        ctrl.dispose()
      }
    })

    // 3. Full BotFleetApp integration: holder click dispatches fleet.focusPeerCollab RPC and 0 write RPCs
    const g = globalThis as Record<string, unknown>
    const prev = {
      document: g.document,
      window: g.window,
      HTMLElement: g.HTMLElement,
      HTMLCanvasElement: g.HTMLCanvasElement,
      HTMLInputElement: g.HTMLInputElement,
      ResizeObserver: g.ResizeObserver,
      IntersectionObserver: g.IntersectionObserver,
      getComputedStyle: g.getComputedStyle,
      requestAnimationFrame: g.requestAnimationFrame,
      cancelAnimationFrame: g.cancelAnimationFrame,
      orca: g.orca
    }

    const rpcLog: Array<{ method: string; input: unknown }> = []
    const grp = makeGroup()
    const botLead = makeBot({
      id: 'bot-app-lead',
      name: 'App Lead',
      peerEdges: [
        makeEdge({
          peerBotId: 'bot-app-peer',
          peerBotName: 'App Peer',
          targetChatId: 'chat-app-peer-55',
          topicShort: 'Verify RPC wiring',
          sourceChatId: 'chat-app-lead-side'
        })
      ]
    })
    const botPeer = makeBot({ id: 'bot-app-peer', name: 'App Peer', state: 'running', inProgressCount: 0 })
    const snapshot: FleetSnapshot = {
      seq: 1,
      generatedAt: BASE_NOW,
      groups: [grp],
      bots: [botLead, botPeer],
      recentCompletions: [],
      summary: computeSummary([botLead, botPeer]),
      autoBannerVisible: false,
      expandedGroupId: null,
      ownerAvatarDataUrl: null,
      theme: 'follow',
      viewMode: 'kanban',
      degraded: { cliUnavailable: false, walWatcherActive: true }
    }

    const root = new FakeElement('div')
    const docEl = new FakeElement('html')
    const bodyEl = new FakeElement('body')
    bodyEl.appendChild(root)

    g.HTMLElement = FakeElement
    g.HTMLCanvasElement = FakeCanvasElement
    g.HTMLInputElement = FakeInputElement
    g.getComputedStyle = () => ({ getPropertyValue: () => '' })
    g.requestAnimationFrame = (cb: (ts: number) => void) => {
      cb(0)
      return 1
    }
    g.cancelAnimationFrame = () => {}
    g.ResizeObserver = class {
      observe() {}
      disconnect() {}
    }
    g.IntersectionObserver = class {
      observe() {}
      unobserve() {}
      disconnect() {}
    }
    g.window = {
      devicePixelRatio: 1,
      innerWidth: 920,
      innerHeight: 720,
      getComputedStyle: g.getComputedStyle,
      addEventListener() {},
      removeEventListener() {},
      matchMedia: () => ({ matches: true, addEventListener() {} }),
      getSelection: () => ({ toString: () => '' })
    }
    g.document = {
      documentElement: docEl,
      body: bodyEl,
      hidden: false,
      visibilityState: 'visible',
      createElement: (tag: string) => createFakeEl(tag),
      createElementNS: (_ns: string, tag: string) => createFakeEl(tag),
      createDocumentFragment: () => new FakeElement('#FRAGMENT'),
      createTextNode: (t: string) => {
        const n = new FakeElement('#TEXT')
        n.textContent = t
        return n
      },
      addEventListener() {},
      removeEventListener() {},
      activeElement: null
    }
    g.orca = {
      locale: 'en',
      on() {},
      shell: { openExternal: async () => {} },
      plugin: {
        on() {},
        request: async (method: string, input?: unknown) => {
          rpcLog.push({ method, input })
          if (method === 'fleet.connect' || method === 'fleet.snapshot') return structuredClone(snapshot)
          if (method === 'fleet.kanbanData') {
            return {
              generatedAt: BASE_NOW,
              seq: 1,
              bots: {
                'bot-app-lead': makeBotData('bot-app-lead', {
                  inProgressItems: [
                    makeItem({
                      uid: 'app-item-1',
                      title: 'Verify live app focusPeerCollab',
                      chatId: 'chat-app-lead-side',
                      chatKind: 'side'
                    })
                  ]
                }),
                'bot-app-peer': makeBotData('bot-app-peer')
              },
              automations: [],
              automationsStatus: 'empty'
            }
          }
          if (method === 'fleet.focusPeerCollab') {
            return { ok: true, method: 'bot.chats.open' }
          }
          if (method === 'fleet.avatar') {
            return {
              botId: (input as { botId?: string })?.botId ?? '',
              avatarKey: null,
              dataUrl: null,
              kind: 'initial',
              initials: 'AP',
              bgColor: '#38bdf8'
            }
          }
          return { ok: true }
        }
      }
    }

    const app = new BotFleetApp(root as unknown as HTMLElement)
    try {
      await app.mount()
      const ready = await waitForCondition(
        () => root.querySelector('button[data-flow-holder-jump="bot-app-peer"]') !== null
      )
      assert.ok(ready, 'BotFleetApp unified flow view must render clickable cross-Bot holder button')

      const holderBtn = root.querySelector('button[data-flow-holder-jump="bot-app-peer"]')!
      holderBtn.dispatchClick()
      await sleep(30)

      const focusCalls = rpcLog.filter((r) => r.method === 'fleet.focusPeerCollab')
      assert.equal(focusCalls.length, 1, 'Clicking holder button in BotFleetApp must send fleet.focusPeerCollab RPC')
      assert.deepEqual(focusCalls[0].input, {
        helperBotId: 'bot-app-peer',
        targetChatId: 'chat-app-peer-55',
        topicShort: 'Verify RPC wiring'
      })

      const writeCalls = rpcLog.filter((r) => WRITE_RPC_METHODS.has(r.method))
      assert.equal(
        writeCalls.length,
        0,
        `RED LINE: clicking holder button must emit 0 write/dispatch RPCs, got ${JSON.stringify(writeCalls)}`
      )
    } finally {
      app.dispose()
      g.document = prev.document
      g.window = prev.window
      g.HTMLElement = prev.HTMLElement
      g.HTMLCanvasElement = prev.HTMLCanvasElement
      g.HTMLInputElement = prev.HTMLInputElement
      g.ResizeObserver = prev.ResizeObserver
      g.IntersectionObserver = prev.IntersectionObserver
      g.getComputedStyle = prev.getComputedStyle
      g.requestAnimationFrame = prev.requestAnimationFrame
      g.cancelAnimationFrame = prev.cancelAnimationFrame
      g.orca = prev.orca
    }
  })
})

// ============================================================================
// B7. Top "Cross-Bot Only" Toggle + Medium/Narrow (<740px) Two-Line Anti-Glue
// ============================================================================

describe('B7: Cross-Bot filter toggle & <740px two-line anti-glue layout', () => {
  it('B7.1 filters to cross-Bot tasks only, coordinates with segmented tabs, and enforces <740px two-line ↳ & overflow-x: hidden', async () => {
    // 1. CSS static check for <740px breakpoint: hide 3-column header + enforce overflow-x: hidden
    // Supports all valid equivalent <740px syntax (max-width: 739px / 739.98px / 740px, width < 740px,
    // width <= 739px, or [data-kanban-layout="medium"|"narrow"]) across any number of blocks.
    const cleanCss = stripCssComments(fs.readFileSync(KANBAN_STAGE_CSS_FILE, 'utf8'))
    const narrowContainerBlocks = extractBraceBlocks(
      cleanCss,
      /@(?:container|media)[^{]*(?:max-width\s*:\s*(?:739(?:\.\d+)?|740)px|width\s*<\s*740px|width\s*<=\s*739(?:\.\d+)?px)[^{]*\{/gi
    )
    const layoutAttrNarrowBlocks = extractBraceBlocks(
      cleanCss,
      /\[data-kanban-layout="(?:medium|narrow)"\][^{]*\{/gi
    )
    assert.ok(
      narrowContainerBlocks.length > 0,
      'kanban-stage.css must define @container/@media <740px rule (e.g. max-width: 739px / 739.98px / 740px or width < 740px)'
    )
    const combinedNarrowCss = [...narrowContainerBlocks, ...layoutAttrNarrowBlocks].join('\n')
    assert.match(
      combinedNarrowCss,
      /display\s*:\s*none/,
      'Under <740px breakpoint, kanban-stage.css must hide the 3-track micro column header (display: none)'
    )
    assert.match(
      cleanCss,
      /overflow-x\s*:\s*hidden/,
      'kanban-stage.css must enforce overflow-x: hidden to prevent double horizontal scrollbars'
    )

    // 2. Runtime filter toggle + segmented tabs + narrow (<740px) ↳ handoff layout
    await withFakeDom(async ({ host }) => {
      const grp = makeGroup()
      const botA = makeBot({
        id: 'bot-b7-a',
        name: 'Planner A',
        peerEdges: [
          makeEdge({
            peerBotId: 'bot-b7-b',
            peerBotName: 'Reviewer B',
            targetChatId: 'chat-b7-peer',
            topicShort: 'Cross-bot check',
            sourceChatId: 'chat-b7-cross'
          })
        ]
      })
      const botB = makeBot({ id: 'bot-b7-b', name: 'Reviewer B', state: 'running', inProgressCount: 0 })

      const kanbanData: FleetKanbanDataResponse = {
        generatedAt: BASE_NOW,
        seq: 30,
        bots: {
          'bot-b7-a': makeBotData('bot-b7-a', {
            inProgressItems: [
              makeItem({
                uid: 'b7-solo-ip',
                number: 41,
                status: 'in_progress',
                title: 'Solo active task',
                chatId: 'chat-b7-solo',
                chatKind: 'side'
              }),
              makeItem({
                uid: 'b7-cross-ip',
                number: 42,
                status: 'in_progress',
                title: 'Cross-bot active task',
                chatId: 'chat-b7-cross',
                chatKind: 'side'
              })
            ],
            plannedItems: [
              makeItem({
                uid: 'b7-solo-plan',
                number: 43,
                status: 'planned',
                title: 'Solo planned backlog item',
                chatId: 'chat-b7-plan',
                chatKind: 'side'
              })
            ]
          }),
          'bot-b7-b': makeBotData('bot-b7-b')
        },
        automations: [],
        automationsStatus: 'empty'
      }

      const ctrl = new KanbanStageController(
        host as unknown as HTMLElement,
        {
          populateAvatarSlot: () => {},
          getOpenChatsCount: () => 1,
          fetchKanbanData: async () => kanbanData,
          fetchBotDoneHistory: async () => ({ ok: true, botId: 'bot-b7-a', items: [], nextCursor: null }),
          onFocusBot: () => {},
          onOpenBotDetail: () => {},
          onFocusPeerCollab: () => {},
          prefersReducedMotion: () => true
        } as KanbanStageCallbacksV2
      )

      try {
        ctrl.update({
          groups: [grp],
          bots: [botA, botB],
          seq: 30,
          width: 880,
          locale: 'zh-TW',
          msg: getMessages('zh-TW')
        })
        const ready = await waitForCondition(
          () => host.querySelector('[data-kanban-card="item:b7-cross-ip"]') !== null
        )
        assert.ok(ready)

        // Initially both solo and cross-bot rows visible
        assert.ok(host.querySelector('[data-kanban-card="item:b7-solo-ip"]'))
        assert.ok(host.querySelector('[data-kanban-card="item:b7-cross-ip"]'))

        const toggleBtn = host.querySelector('button[data-kanban-cross-bot-toggle="1"]')
        assert.ok(toggleBtn, 'Sticky header must render Cross-Bot toggle button[data-kanban-cross-bot-toggle="1"]')
        assert.equal(toggleBtn.getAttribute('aria-pressed'), 'false')

        // Enable Cross-Bot only filter
        toggleBtn.dispatchClick()
        const activeToggle = host.querySelector('button[data-kanban-cross-bot-toggle="1"]')!
        assert.equal(activeToggle.getAttribute('aria-pressed'), 'true')
        assert.equal(
          host.querySelector('[data-kanban-card="item:b7-solo-ip"]'),
          null,
          'Enabling Cross-Bot filter must hide pure single-Bot active tasks'
        )
        assert.equal(
          host.querySelector('[data-kanban-card="item:b7-solo-plan"]'),
          null,
          'Enabling Cross-Bot filter must hide pure single-Bot planned tasks'
        )
        assert.ok(
          host.querySelector('[data-kanban-card="item:b7-cross-ip"]'),
          'Enabling Cross-Bot filter must keep tasks with >= 1 external holder'
        )

        // Coordinate with Segmented tabs: switching to 'planned' yields 0 matches, switching to 'active' keeps b7-cross-ip
        host.querySelector('button[data-kanban-tab="planned"]')?.dispatchClick()
        assert.equal(host.querySelector('[data-kanban-card="item:b7-cross-ip"]'), null)

        host.querySelector('button[data-kanban-tab="active"]')?.dispatchClick()
        assert.ok(host.querySelector('[data-kanban-card="item:b7-cross-ip"]'))
        assert.equal(host.querySelector('[data-kanban-card="item:b7-solo-ip"]'), null)

        // Turn Cross-Bot filter back OFF -> solo task returns
        host.querySelector('button[data-kanban-cross-bot-toggle="1"]')?.dispatchClick()
        assert.ok(host.querySelector('[data-kanban-card="item:b7-solo-ip"]'))

        // Resize to medium (<740px) and narrow (<520px): cross-Bot row renders ↳ two-line connector
        for (const narrowWidth of [600, 420]) {
          ctrl.update({
            groups: [grp],
            bots: [botA, botB],
            seq: 30,
            width: narrowWidth,
            locale: 'zh-TW',
            msg: getMessages('zh-TW')
          })
          const crossRow = host.querySelector('[data-kanban-card="item:b7-cross-ip"]')!
          assert.ok(
            crossRow.textContent.includes('↳') ||
              crossRow.querySelector('[data-kanban-handoff-arrow="1"]') !== null,
            `At width=${narrowWidth}px (<740px), cross-Bot row must render "↳" two-line handoff connector`
          )
        }
      } finally {
        ctrl.dispose()
      }
    })
  })
})

// ============================================================================
// B8. Q1 = A: Unattributed Activity Collapsed by Default + Expandable Jumps
//     + Completely Hidden When Count is 0
// ============================================================================

describe('B8 (Q1=A): Unattributed activity collapsed by default, expandable with ↗ jumps & hidden when 0', () => {
  it('B8.1 defaults collapsed (aria-expanded="false"), expands to jump cross-Bot & orphan worker, and hides when count = 0', async () => {
    await withFakeDom(async ({ host }) => {
      const grp = makeGroup()
      const peerJumps: Array<[string, string | null, string]> = []
      const workerJumps: Array<[string, string]> = []
      let detailOpens = 0

      const orphanWorker = makeWorker({
        id: 'wk-b8-orphan',
        name: 'orphan-bench',
        dispatchId: 'ctx_b8_orphan_none',
        originChatId: 'chat-b8-home',
        taskTitle: 'Detached nightly benchmark'
      })

      const botWithUnattr = makeBot({
        id: 'bot-b8-lead',
        name: 'Home Stream Lead',
        runningWorkerCount: 1,
        workers: [orphanWorker],
        peerEdges: [
          makeEdge({
            peerBotId: 'bot-b8-peer',
            peerBotName: 'Audit Peer',
            targetChatId: 'chat-b8-audit-dst',
            topicShort: 'Check home thread',
            sourceDispatchId: null,
            sourceChatId: 'chat-b8-home'
          })
        ]
      })
      const botPeer = makeBot({ id: 'bot-b8-peer', name: 'Audit Peer', state: 'running', inProgressCount: 0 })

      let currentData: FleetKanbanDataResponse = {
        generatedAt: BASE_NOW,
        seq: 40,
        bots: {
          'bot-b8-lead': makeBotData('bot-b8-lead', {
            inProgressItems: [
              makeItem({
                uid: 'b8-home-1',
                number: 51,
                status: 'in_progress',
                title: 'Home item 1',
                chatId: 'chat-b8-home',
                chatKind: 'home'
              }),
              makeItem({
                uid: 'b8-home-2',
                number: 52,
                status: 'waiting',
                title: 'Home item 2',
                chatId: 'chat-b8-home',
                chatKind: 'home'
              })
            ]
          }),
          'bot-b8-peer': makeBotData('bot-b8-peer')
        },
        automations: [],
        automationsStatus: 'empty'
      }

      const ctrl = new KanbanStageController(
        host as unknown as HTMLElement,
        {
          populateAvatarSlot: () => {},
          getOpenChatsCount: () => 1,
          fetchKanbanData: async () => currentData,
          fetchBotDoneHistory: async () => ({ ok: true, botId: 'bot-b8-lead', items: [], nextCursor: null }),
          onFocusBot: () => {},
          onOpenBotDetail: () => {
            detailOpens += 1
          },
          onFocusWorker: (botId, workerId) => workerJumps.push([botId, workerId]),
          onFocusPeerCollab: (peerId, chatId, topic) => peerJumps.push([peerId, chatId, topic]),
          prefersReducedMotion: () => true
        } as KanbanStageCallbacksV2
      )

      try {
        ctrl.update({
          groups: [grp],
          bots: [botWithUnattr, botPeer],
          seq: 40,
          width: 900,
          locale: 'zh-TW',
          msg: getMessages('zh-TW')
        })
        const ready = await waitForCondition(
          () => host.querySelector('[data-kanban-card="item:b8-home-1"]') !== null
        )
        assert.ok(ready)

        // 1. Bottom unattributed section exists & is COLLAPSED by default (Q1 = A)
        const unattrSec = host.querySelector('[data-kanban-unattributed="1"]')
        assert.ok(unattrSec, 'Must render bottom [data-kanban-unattributed="1"] when unattributed count > 0')
        const toggleBtn = unattrSec.querySelector('button[data-kanban-unattributed-toggle="1"]')
        assert.ok(toggleBtn, 'Must render collapse toggle button[data-kanban-unattributed-toggle="1"]')
        assert.equal(
          toggleBtn.getAttribute('aria-expanded'),
          'false',
          'Q1=A: unattributed activity section MUST default to collapsed (aria-expanded="false")'
        )
        assert.ok(
          toggleBtn.textContent.includes('2'),
          `Unattributed header must display count 2, got "${toggleBtn.textContent}"`
        )

        // Detail list hidden/absent while collapsed
        const listBefore = unattrSec.querySelector('[data-kanban-unattributed-list="1"]')
        assert.ok(
          listBefore === null || listBefore.hidden === true,
          'Q1=A: unattributed detail rows must be hidden/not expanded before clicking toggle'
        )

        // 2. Click toggle -> expands & exposes ↗ jump buttons for peer edge and orphan worker
        toggleBtn.dispatchClick()
        const expandedToggle = host.querySelector('button[data-kanban-unattributed-toggle="1"]')!
        assert.equal(expandedToggle.getAttribute('aria-expanded'), 'true')

        const expandedList = host.querySelector('[data-kanban-unattributed-list="1"]')
        assert.ok(expandedList && expandedList.hidden === false, 'Expanded unattributed list must be visible')

        const peerJumpBtn = expandedList.querySelector('button[data-kanban-holder-btn="bot-b8-peer"]')
        assert.ok(peerJumpBtn && peerJumpBtn.textContent.includes('↗'), 'Unattributed peer edge must have ↗ button')
        peerJumpBtn.dispatchClick()
        assert.deepEqual(peerJumps, [['bot-b8-peer', 'chat-b8-audit-dst', 'Check home thread']])

        const workerJumpBtn = expandedList.querySelector('button[data-kanban-worker-jump="wk-b8-orphan"]')
        assert.ok(workerJumpBtn && workerJumpBtn.textContent.includes('↗'), 'Orphan worker must have ↗ button')
        workerJumpBtn.dispatchClick()
        assert.deepEqual(workerJumps, [['bot-b8-lead', 'wk-b8-orphan']])
        assert.equal(detailOpens, 0, 'Unattributed ↗ jumps must NOT trigger parent detail open')

        // 3. When unattributed count drops to 0, section must completely disappear
        const cleanBot = makeBot({
          id: 'bot-b8-lead',
          name: 'Home Stream Lead',
          runningWorkerCount: 0,
          workers: [],
          peerEdges: []
        })
        currentData = { ...currentData, seq: 41 }
        ctrl.update({
          groups: [grp],
          bots: [cleanBot, botPeer],
          seq: 41,
          width: 900,
          locale: 'zh-TW',
          msg: getMessages('zh-TW')
        })
        await sleep(30)
        assert.equal(
          host.querySelector('[data-kanban-unattributed="1"]'),
          null,
          'When unattributed count === 0, [data-kanban-unattributed="1"] must not render in DOM'
        )
      } finally {
        ctrl.dispose()
      }
    })
  })
})

// ============================================================================
// B9. Q2 = A: Left Bot Radar Includes "Initiated + Held" (Zero Double-Count)
// ============================================================================

describe('B9 (Q2=A): Left Bot Radar includes both initiated and held tasks without double counting', () => {
  it('B9.1 shows 0-initiated advisor Bot as active with held count 1, displays held task on click, and counts hybrid Bot accurately', async () => {
    await withFakeDom(async ({ host }) => {
      const grp = makeGroup()

      // Origin Bot initiates 3 tasks:
      // 1) solo task
      // 2) held by bot-q2-advisor (who has 0 initiated items of its own!)
      // 3) held by bot-q2-hybrid (who ALSO initiates 1 own item)
      const botOrigin = makeBot({
        id: 'bot-q2-origin',
        name: 'Lead Orchestrator',
        state: 'running',
        inProgressCount: 3,
        peerEdges: [
          makeEdge({
            peerBotId: 'bot-q2-advisor',
            peerBotName: 'Security Advisor',
            targetChatId: 'chat-dst-advisor-1',
            topicShort: 'Review token rotation',
            sourceDispatchId: 'ctx_q2_advisor'
          }),
          makeEdge({
            peerBotId: 'bot-q2-hybrid',
            peerBotName: 'QA Hybrid',
            targetChatId: 'chat-dst-hybrid-2',
            topicShort: 'Verify E2E matrix',
            sourceDispatchId: 'ctx_q2_hybrid'
          })
        ]
      })

      // Advisor Bot has 0 initiated items, 0 workers, and idle state unless counted via held ball!
      const botAdvisor = makeBot({
        id: 'bot-q2-advisor',
        name: 'Security Advisor',
        state: 'idle',
        inProgressCount: 0,
        waitingCount: 0,
        plannedCount: 0,
        needsYouCount: 0,
        workers: [],
        peerEdges: []
      })

      // Hybrid Bot initiates 1 task AND holds 1 task from botOrigin -> total count must be 2
      const botHybrid = makeBot({
        id: 'bot-q2-hybrid',
        name: 'QA Hybrid',
        state: 'running',
        inProgressCount: 1,
        workers: [],
        peerEdges: []
      })

      const kanbanData: FleetKanbanDataResponse = {
        generatedAt: BASE_NOW,
        seq: 50,
        bots: {
          'bot-q2-origin': makeBotData('bot-q2-origin', {
            inProgressItems: [
              makeItem({
                uid: 'q2-solo-origin',
                number: 61,
                status: 'in_progress',
                title: 'Origin solo housekeeping',
                chatId: 'chat-q2-solo',
                chatKind: 'side'
              }),
              makeItem({
                uid: 'q2-held-by-advisor',
                number: 62,
                status: 'in_progress',
                title: 'Rotate JWT signing keys',
                chatId: 'chat-q2-adv',
                chatKind: 'side',
                dispatchRefs: ['ctx_q2_advisor']
              }),
              makeItem({
                uid: 'q2-held-by-hybrid',
                number: 63,
                status: 'in_progress',
                title: 'Cross-browser matrix run',
                chatId: 'chat-q2-hyb',
                chatKind: 'side',
                dispatchRefs: ['ctx_q2_hybrid']
              })
            ]
          }),
          'bot-q2-advisor': makeBotData('bot-q2-advisor'),
          'bot-q2-hybrid': makeBotData('bot-q2-hybrid', {
            inProgressItems: [
              makeItem({
                uid: 'q2-hybrid-own',
                number: 64,
                status: 'in_progress',
                title: 'Maintain flaky test quarantine',
                chatId: 'chat-q2-hyb-own',
                chatKind: 'side'
              })
            ]
          })
        },
        automations: [],
        automationsStatus: 'empty'
      }

      const ctrl = new KanbanStageController(
        host as unknown as HTMLElement,
        {
          populateAvatarSlot: () => {},
          getOpenChatsCount: () => 1,
          fetchKanbanData: async () => kanbanData,
          fetchBotDoneHistory: async () => ({ ok: true, botId: 'bot-q2-advisor', items: [], nextCursor: null }),
          onFocusBot: () => {},
          onOpenBotDetail: () => {},
          onFocusPeerCollab: () => {},
          prefersReducedMotion: () => true
        } as KanbanStageCallbacksV2
      )

      try {
        ctrl.update({
          groups: [grp],
          bots: [botOrigin, botAdvisor, botHybrid],
          seq: 50,
          width: 920,
          locale: 'en',
          msg: getMessages('en')
        })
        const ready = await waitForCondition(
          () => host.querySelector('[data-kanban-card="item:q2-held-by-advisor"]') !== null
        )
        assert.ok(ready)

        // 1. Left sidebar radar must show bot-q2-advisor as ACTIVE with count 1 (0 initiated + 1 held)
        const advisorNav = host.querySelector('button[data-kanban-bot-nav="bot-q2-advisor"]')
        assert.ok(advisorNav, 'Expected sidebar nav item for bot-q2-advisor')
        assert.equal(
          advisorNav.classList.contains('is-idle'),
          false,
          'Q2=A: Bot with 0 initiated items but 1 held ball must appear as active (not idle) in left radar'
        )
        const advisorCount = advisorNav.querySelector('.bf-kanban-nav-count')
        assert.equal(
          advisorCount?.textContent.trim(),
          '1',
          `Q2=A: Advisor radar badge count must reflect 1 held task, got "${advisorCount?.textContent}"`
        )

        // 2. Hybrid Bot radar badge must reflect 2 (1 initiated + 1 held, no double count)
        const hybridNav = host.querySelector('button[data-kanban-bot-nav="bot-q2-hybrid"]')!
        const hybridCount = hybridNav.querySelector('.bf-kanban-nav-count')
        assert.equal(
          hybridCount?.textContent.trim(),
          '2',
          `Q2=A: Hybrid radar badge count must be 2 (1 initiated + 1 held), got "${hybridCount?.textContent}"`
        )

        // 3. Clicking bot-q2-advisor in left radar shows the held task (and hides origin's unrelated solo task)
        advisorNav.dispatchClick()
        assert.ok(
          host.querySelector('[data-kanban-card="item:q2-held-by-advisor"]'),
          'Q2=A: selecting Advisor Bot must show tasks currently held by Advisor Bot'
        )
        assert.equal(
          host.querySelector('[data-kanban-card="item:q2-solo-origin"]'),
          null,
          'Selecting Advisor Bot must NOT show unrelated tasks of Origin Bot'
        )

        // 4. Clicking bot-q2-hybrid shows BOTH its initiated task AND its held task
        host.querySelector('button[data-kanban-bot-nav="bot-q2-hybrid"]')?.dispatchClick()
        assert.ok(
          host.querySelector('[data-kanban-card="item:q2-hybrid-own"]'),
          'Q2=A: selecting Hybrid Bot must show its initiated task'
        )
        assert.ok(
          host.querySelector('[data-kanban-card="item:q2-held-by-hybrid"]'),
          'Q2=A: selecting Hybrid Bot must ALSO show tasks currently held by it'
        )
        assert.equal(host.querySelector('[data-kanban-card="item:q2-solo-origin"]'), null)
      } finally {
        ctrl.dispose()
      }
    })
  })
})

// ============================================================================
// B10. 11-Locale Parity, 5-Theme Light Zero Black Blocks & NeedsYouReplyPanel
// ============================================================================

describe('B10: 11-locale parity, 5-theme light zero black blocks & NeedsYouReplyPanel non-regression', () => {
  it('B10.1 enforces 11-locale parity for all v2 ball-ownership keys and 0 hardcoded UI strings in kanban-stage.ts', () => {
    assert.equal(SUPPORTED_LOCALES.length, 11)
    const enRecord = MESSAGES.en as unknown as Record<string, unknown>

    for (const key of REQUIRED_V2_I18N_STRING_KEYS) {
      assert.equal(
        typeof enRecord[key],
        'string',
        `Missing required v2 i18n string key "${key}" in en locale`
      )
    }
    for (const key of REQUIRED_V2_I18N_FN_KEYS) {
      assert.equal(
        typeof enRecord[key],
        'function',
        `Missing required v2 i18n function key "${key}" in en locale`
      )
    }

    const enKeys = Object.keys(MESSAGES.en).sort()
    for (const locale of SUPPORTED_LOCALES) {
      const bundle = MESSAGES[locale] as unknown as Record<string, unknown>
      assert.deepEqual(
        Object.keys(bundle).sort(),
        enKeys,
        `11-locale parity mismatch for ${locale}`
      )
      for (const key of REQUIRED_V2_I18N_STRING_KEYS) {
        const val = bundle[key]
        assert.equal(typeof val, 'string', `${locale}.${key} must be a string`)
        assert.ok((val as string).trim().length > 0, `${locale}.${key} must be non-empty`)
      }
      const toastFn = bundle.kanbanJumpToast as (peerName: string) => string
      assert.equal(typeof toastFn, 'function', `${locale}.kanbanJumpToast must be a function`)
      const toastOut = toastFn('Security Auditor')
      assert.equal(typeof toastOut, 'string')
      assert.ok(
        toastOut.includes('Security Auditor'),
        `${locale}.kanbanJumpToast("Security Auditor") must include peer name, got "${toastOut}"`
      )
    }

    // Zero hardcoded CJK or English v2 labels in kanban-stage.ts
    const tsCode = stripJsComments(fs.readFileSync(KANBAN_STAGE_FILE, 'utf8'))
    assert.equal(
      /[\u4e00-\u9fff]/.test(tsCode),
      false,
      'kanban-stage.ts must contain 0 hardcoded CJK strings (use msg.* keys)'
    )
    assert.equal(
      /['"](?:Cross-bot only|Unattributed activity|Initiator|Current holder|Holding · Jump)['"]/.test(
        tsCode
      ),
      false,
      'kanban-stage.ts must contain 0 hardcoded English v2 labels'
    )
  })

  it('B10.2 enforces 5-theme parity and zero hardcoded black/dark background blocks in component rules & light themes', () => {
    const cleanCss = stripCssComments(fs.readFileSync(KANBAN_STAGE_CSS_FILE, 'utf8'))

    for (const theme of ['follow', 'glass-light', 'glass-dark', 'terminal', 'cvd']) {
      assert.match(
        cleanCss,
        new RegExp(`data-bf-theme="${theme}"`),
        `kanban-stage.css must maintain ${theme} theme block`
      )
    }

    // Require v2 ball-ownership CSS selectors to exist in kanban-stage.css (prevents vacuous baseline pass;
    // accepts canonical [data-kanban-*] attribute selectors or semantic .bf-kanban-* class names)
    assert.match(
      cleanCss,
      /data-kanban-col-header|bf-kanban-(?:track-head|col-head|col-header|table-head)/,
      'kanban-stage.css must style the 3-track micro column header (e.g. [data-kanban-col-header] or .bf-kanban-track-head)'
    )
    assert.match(
      cleanCss,
      /data-kanban-holder-btn|bf-kanban-(?:holder-btn|holder-pill|holder-chip|ball-btn|ball-pill)/,
      'kanban-stage.css must style cross-Bot holder action pills (e.g. [data-kanban-holder-btn] or .bf-kanban-holder-btn)'
    )
    assert.match(
      cleanCss,
      /data-kanban-jump-toast|bf-kanban-(?:jump-toast|toast)/,
      'kanban-stage.css must style jump feedback toast using theme tokens (e.g. [data-kanban-jump-toast] or .bf-kanban-jump-toast)'
    )

    // Component rules MUST NOT hardcode black/dark hex or rgb() backgrounds (must use var(--bf-kb-...))
    const hardcodedDarkBgRe =
      /background(?:-color)?\s*:\s*(?:#(?:0[0-3][0-9a-f]{4}|000|111|222)\b|rgba?\(\s*(?:0|[12]\d?)\s*,\s*(?:0|[12]\d?)\s*,\s*(?:0|[12]\d?)\b|black\b)/gi
    const violations = [...cleanCss.matchAll(hardcodedDarkBgRe)].map((m) => m[0])
    assert.deepEqual(
      violations,
      [],
      `5-Theme Light Zero-Black-Block Red Line: component/light CSS must use var(--bf-kb-...) tokens instead of hardcoded dark backgrounds (${violations.join(', ')})`
    )

    // Light theme blocks must not define pure black surface tokens
    const lightBlockRe =
      /(?:html\.light[^{]*|html\[data-bf-theme="glass-light"\][^{]*)\{([^}]*)\}/g
    const lightBlocks = [...cleanCss.matchAll(lightBlockRe)].map((m) => m[1])
    assert.ok(lightBlocks.length >= 2, 'Expected Follow Light and Liquid Glass Light theme blocks')
    for (const block of lightBlocks) {
      assert.equal(
        /--bf-kb-[a-z-]*bg\s*:\s*(?:#000\b|#000000\b|#111\b|#111111\b|black\b)/i.test(block),
        false,
        'Light theme token block must never assign black/near-black surface background'
      )
    }
  })

  it('B10.3 keeps NeedsYouReplyPanel inline reply working on urgent cards alongside cross-Bot holder pills', async () => {
    await withFakeDom(async ({ host }) => {
      const grp = makeGroup()
      const peerJumps: Array<[string, string | null, string]> = []
      const submittedReplies: FleetReplyNeedsYouInput[] = []

      const nyStore = new NeedsYouReplyStore({
        fetchItemDetail: async ({ botId, itemNumber }): Promise<FleetItemDetailResponse> => ({
          ok: true,
          botId,
          itemNumber,
          status: 'needs_you',
          version: 3,
          askEventId: 'ask-evt-b10',
          mode: 'structured',
          title: 'Approve canary rollout',
          context: 'Security Advisor completed check',
          questions: [
            {
              prompt: 'Proceed with 25% canary?',
              multi: false,
              recommended: 0,
              options: [
                { label: 'Approve canary', detail: 'Roll out to 25% traffic' },
                { label: 'Hold', detail: 'Keep at 0%' }
              ]
            }
          ],
          attachments: { imageCount: 0, fileCount: 0, htmlRefCount: 0, names: [] },
          chatId: 'chat-b10-ny',
          pendingReply: null
        }),
        replyNeedsYou: async (input): Promise<FleetReplyNeedsYouResponse> => {
          submittedReplies.push(input)
          return {
            ok: true,
            code: 'sent',
            sentAt: BASE_NOW + 500,
            requestId: 'req-b10-1'
          }
        },
        onFocusNeedsYou: () => {},
        now: () => BASE_NOW
      })

      const botLead = makeBot({
        id: 'bot-b10-lead',
        name: 'Deploy Lead',
        state: 'needs_you',
        needsYouCount: 1,
        needsYouItems: [
          {
            uid: 'b10-ny-item',
            number: 91,
            title: 'Approve canary rollout',
            question: 'Proceed with 25% canary?',
            chatId: 'chat-b10-ny',
            chatKind: 'side',
            prLink: null
          }
        ],
        peerEdges: [
          makeEdge({
            peerBotId: 'bot-b10-sec',
            peerBotName: 'Security Advisor',
            targetChatId: 'chat-b10-sec-dst',
            topicShort: 'Canary signoff',
            sourceDispatchId: 'ctx_b10_sec'
          })
        ]
      })
      const botSec = makeBot({
        id: 'bot-b10-sec',
        name: 'Security Advisor',
        state: 'running',
        inProgressCount: 0
      })

      const kanbanData: FleetKanbanDataResponse = {
        generatedAt: BASE_NOW,
        seq: 60,
        bots: {
          'bot-b10-lead': makeBotData('bot-b10-lead', {
            needsYouItems: [
              makeItem({
                uid: 'b10-ny-item',
                number: 91,
                status: 'needs_you',
                title: 'Approve canary rollout',
                question: 'Proceed with 25% canary?',
                chatId: 'chat-b10-ny',
                chatKind: 'side',
                dispatchRefs: ['ctx_b10_sec']
              })
            ]
          }),
          'bot-b10-sec': makeBotData('bot-b10-sec')
        },
        automations: [],
        automationsStatus: 'empty'
      }

      let kanbanFetched = false
      const ctrl = new KanbanStageController(
        host as unknown as HTMLElement,
        {
          populateAvatarSlot: () => {},
          getOpenChatsCount: () => 1,
          fetchKanbanData: async () => {
            kanbanFetched = true
            return kanbanData
          },
          fetchBotDoneHistory: async () => ({ ok: true, botId: 'bot-b10-lead', items: [], nextCursor: null }),
          onFocusBot: () => {},
          onOpenBotDetail: () => {},
          onFocusPeerCollab: (peerId, chatId, topic) => peerJumps.push([peerId, chatId, topic]),
          nyReplyStore: nyStore,
          prefersReducedMotion: () => true
        } as KanbanStageCallbacksV2
      )

      try {
        ctrl.update({
          groups: [grp],
          bots: [botLead, botSec],
          seq: 60,
          width: 920,
          locale: 'en',
          msg: getMessages('en')
        })
        const ready = await waitForCondition(
          () => kanbanFetched && host.querySelector('[data-kanban-card="item:b10-ny-item"]') !== null
        )
        assert.ok(ready)
        await sleep(25)

        // 1. Existing NeedsYouReplyPanel flow opens, selects option, and submits reply without regression
        const nyToggle = host.querySelector('button[data-ny-toggle="91"]')
        assert.ok(nyToggle, 'NeedsYouReplyPanel toggle button must remain intact')
        nyToggle.dispatchClick()
        const panelReady = await waitForCondition(
          () => host.querySelector('[data-ny-reply-panel="91"] button[data-ny-opt-q="0"][data-ny-opt-idx="0"]') !== null
        )
        assert.ok(panelReady, 'NeedsYouReplyPanel must load and render options without regression')

        const firstOption = host.querySelector(
          '[data-ny-reply-panel="91"] button[data-ny-opt-q="0"][data-ny-opt-idx="0"]'
        )!
        firstOption.dispatchClick()
        const submitBtn = host.querySelector('[data-ny-reply-panel="91"] button[data-ny-submit="1"]')
        assert.ok(submitBtn, 'NeedsYouReplyPanel must expose submit button')
        submitBtn.dispatchClick()

        const sent = await waitForCondition(() => submittedReplies.length === 1)
        assert.ok(sent, 'NeedsYouReplyPanel must submit reply without regression')
        assert.equal(submittedReplies[0].itemNumber, 91)

        // Collapse reply panel before testing independent holder jump
        host.querySelector('button[data-ny-toggle="91"]')?.dispatchClick()
        await sleep(15)

        // 2. Clicking cross-Bot holder pill on urgent card jumps WITHOUT reopening NeedsYouReplyPanel
        const urgentCard = host.querySelector('[data-kanban-card="item:b10-ny-item"]')!
        const holderBtn = urgentCard.querySelector('button[data-kanban-holder-btn="bot-b10-sec"]')
        assert.ok(holderBtn, 'Urgent needs_you card with cross-Bot holder must render holder jump button')
        holderBtn.dispatchClick()
        assert.deepEqual(peerJumps, [['bot-b10-sec', 'chat-b10-sec-dst', 'Canary signoff']])
        assert.equal(
          host.querySelector('[data-ny-reply-panel="91"]'),
          null,
          'Clicking cross-Bot holder pill on urgent card must NOT toggle NeedsYouReplyPanel'
        )
      } finally {
        ctrl.dispose()
        nyStore.dispose()
      }
    })
  })
})
