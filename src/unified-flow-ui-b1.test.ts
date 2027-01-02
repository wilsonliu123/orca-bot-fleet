import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { describe, it } from 'node:test'
import { BotFleetApp } from './panel/app.ts'
import {
  MESSAGES,
  SUPPORTED_LOCALES,
  type LocaleCode
} from './panel/i18n.ts'
import {
  computeSummary,
  type FleetBotDetail,
  type FleetBotNode,
  type FleetGroup,
  type FleetItemDetailResponse,
  type FleetKanbanDataResponse,
  type FleetNeedsYouItem,
  type FleetPatch,
  type FleetRecentCompletion,
  type FleetReplyNeedsYouInput,
  type FleetReplyNeedsYouResponse,
  type FleetSnapshot,
  type FleetStateHistoryResponse,
  type FleetViewMode,
  type FleetWorkerNode
} from './protocol.ts'

// ============================================================================
// B1 Locked Red-Phase Acceptance Tests — Item #1187 PR 1 (Unified Flow UI)
// Scope:
//   1. 38px ultra-clean topbar & 5 streamlining red lines (2 right buttons,
//      no view toggle / duplicate alert chips / grouping entries / ReceiptDock /
//      4 Christmas micro-elements on Dec 24 & Dec 25; Whisper pill preserved)
//   2. Top CNC lifecycle flow (single status filter: Row 1 planned->running->done|idle,
//      Row 2 needs_you(incl. running_needs_you w/ 1 Bot = 1 Token) / waiting / error,
//      calm-day convergence, 30s just_finished merged in done w/o TTL empty screen)
//   3. 38:62 default split + draggable 2px chamfer seam (pointer drag + keyboard
//      + storage:own persistence + dblclick reset to 0.38 + optical downward detent
//      + ZERO second [All|Active|Planned|Done] tab bar in bottom list header)
//   4. Bottom 100% full-width 3-track list interactions (inline NeedsYouReplyPanel,
//      optimistic dispatched_waiting lock + lit return groove, idle standby ready
//      index sorted by 24h completions w/ chat & detail buttons, bot focus w/
//      Kanban v2 bidirectional ball ownership, built-in Done mark-all-read)
//   5. Static craft red lines, 5 themes (3 light selectors zero dark blocks, CVD
//      #000 + stroke-dasharray), narrow <620px (340px), and 11-locale parity
// ============================================================================

const SRC_DIR = path.dirname(new URL(import.meta.url).pathname)
const PANEL_DIR = path.join(SRC_DIR, 'panel')
const APP_FILE = path.join(PANEL_DIR, 'app.ts')
const STYLES_CSS_FILE = path.join(PANEL_DIR, 'styles.css')
const INDEX_HTML_FILE = path.join(PANEL_DIR, 'index.html')
const UNIFIED_STAGE_FILE = path.join(PANEL_DIR, 'unified-flow-stage.ts')
const UNIFIED_STAGE_CSS_FILE = path.join(PANEL_DIR, 'unified-flow-stage.css')

const BASE_NOW = 1_769_600_000_000

// ============================================================================
// Pure CSS / Source Parsing Helpers
// ============================================================================

function stripJsComments(source: string): string {
  return source
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/(^|[^:\\])\/\/.*$/gm, '$1')
}

function stripCssComments(source: string): string {
  return source.replace(/\/\*[\s\S]*?\*\//g, '')
}

interface CssRuleBlock {
  header: string
  body: string
}

function parseTopLevelAndNestedCssBlocks(css: string): CssRuleBlock[] {
  const results: CssRuleBlock[] = []
  const scan = (chunk: string) => {
    let i = 0
    while (i < chunk.length) {
      const open = chunk.indexOf('{', i)
      if (open < 0) break
      const header = chunk.slice(i, open).trim()
      let depth = 1
      let j = open + 1
      while (j < chunk.length && depth > 0) {
        if (chunk[j] === '{') depth += 1
        else if (chunk[j] === '}') depth -= 1
        j += 1
      }
      const body = chunk.slice(open + 1, j - 1)
      if (header) {
        results.push({ header, body })
        if (header.startsWith('@')) {
          scan(body)
        }
      }
      i = j
    }
  }
  scan(css)
  return results
}

function findNonEmptyBlocksForSelector(css: string, selectorSubstring: string): CssRuleBlock[] {
  const blocks = parseTopLevelAndNestedCssBlocks(css)
  return blocks.filter((b) => {
    if (b.header.startsWith('@')) return false
    const selectors = b.header.split(',').map((s) => s.trim())
    const matches = selectors.some((sel) => sel.includes(selectorSubstring))
    if (!matches) return false
    return b.body.replace(/\s+/g, '').length > 0
  })
}

function hexRelativeLuminance(hex: string): number | null {
  const cleaned = hex.replace(/^#/, '')
  let r = 0
  let g = 0
  let b = 0
  if (cleaned.length === 3) {
    r = Number.parseInt(cleaned[0] + cleaned[0], 16)
    g = Number.parseInt(cleaned[1] + cleaned[1], 16)
    b = Number.parseInt(cleaned[2] + cleaned[2], 16)
  } else if (cleaned.length === 6) {
    r = Number.parseInt(cleaned.slice(0, 2), 16)
    g = Number.parseInt(cleaned.slice(2, 4), 16)
    b = Number.parseInt(cleaned.slice(4, 6), 16)
  } else {
    return null
  }
  if ([r, g, b].some((v) => Number.isNaN(v))) return null
  return (0.2126 * r + 0.7152 * g + 0.0722 * b) / 255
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
// Deterministic FakeDOM Harness (with Runtime XSS Traps & Pointer Events)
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
  scrollHeight = 680
  clientWidth = 960
  clientHeight = 680
  offsetWidth = 960
  offsetHeight = 680
  focused = false
  private _text = ''
  readonly classList = new FakeClassList()
  readonly style: Record<string, string> = {
    setProperty: ((k: string, v: string) => {
      ;(this.style as Record<string, string>)[k] = v
    }) as unknown as string,
    getPropertyValue: ((k: string) => {
      return (this.style as Record<string, string>)[k] ?? ''
    }) as unknown as string
  }
  readonly attrs = new Map<string, string>()
  readonly dataset: Record<string, string>
  children: FakeElement[] = []
  parentElement: FakeElement | null = null
  listeners = new Map<string, Array<(ev: unknown) => void>>()
  rect = { left: 0, top: 0, width: 960, height: 240, right: 960, bottom: 240, x: 0, y: 0 }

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
          if (typeof prop === 'string') attrs.set(kebabFromCamel(prop), String(val))
          return true
        },
        deleteProperty(_t, prop) {
          if (typeof prop === 'string') attrs.delete(kebabFromCamel(prop))
          return true
        },
        has(_t, prop) {
          return typeof prop === 'string' && attrs.has(kebabFromCamel(prop))
        },
        ownKeys() {
          const keys: string[] = []
          for (const k of attrs.keys()) {
            if (k.startsWith('data-')) keys.push(camelFromDataAttr(k))
          }
          return keys
        },
        getOwnPropertyDescriptor(_t, prop) {
          if (typeof prop === 'string' && attrs.has(kebabFromCamel(prop))) {
            return { enumerable: true, configurable: true, value: attrs.get(kebabFromCamel(prop)) }
          }
          return undefined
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
  get offsetParent(): FakeElement | null {
    return this.hidden ? null : this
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

  // Runtime XSS traps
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

  setPointerCapture(_pointerId: number): void {}
  releasePointerCapture(_pointerId: number): void {}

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
    if (k === 'tabindex') this.tabIndex = Number.parseInt(str, 10) || 0
  }
  getAttribute(k: string): string | null {
    if (k === 'id' && this.id) return this.id
    if (k === 'title' && this.title && !this.attrs.has('title')) return this.title
    if (k === 'placeholder' && this.placeholder && !this.attrs.has('placeholder')) {
      return this.placeholder
    }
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

class FakeTextAreaElement extends FakeElement {
  constructor() {
    super('textarea')
  }
}

function createFakeEl(tag: string): FakeElement {
  const lower = tag.toLowerCase()
  if (lower === 'canvas') return new FakeCanvasElement()
  if (lower === 'input') return new FakeInputElement()
  if (lower === 'textarea') return new FakeTextAreaElement()
  return new FakeElement(tag)
}

// ============================================================================
// Factories
// ============================================================================

function makeGroup(overrides: Partial<FleetGroup> & { id: string; name: string }): FleetGroup {
  return { order: 0, isCustom: true, ...overrides }
}

function makeWorker(overrides: Partial<FleetWorkerNode> = {}): FleetWorkerNode {
  return {
    id: overrides.id ?? 'wk-uf-101',
    workspaceListId: overrides.workspaceListId ?? 'ws-wk-uf-101',
    worktreeId: overrides.worktreeId ?? 'wt-wk-uf-101',
    path: overrides.path ?? '/work/repo/feat-uf',
    name: overrides.name ?? 'worker-uf',
    repo: overrides.repo ?? 'orca-bot-fleet',
    branch: overrides.branch ?? 'feat/unified-flow-kanban',
    agent: overrides.agent ?? 'codex',
    state: overrides.state ?? 'working',
    taskTitle: overrides.taskTitle ?? 'Build unified flow deck',
    terminalId: overrides.terminalId ?? null,
    dispatchId: overrides.dispatchId ?? 'ctx_uf_101',
    taskId: overrides.taskId ?? 'task_uf_101',
    originChatId: overrides.originChatId ?? null,
    prLink: overrides.prLink ?? null,
    lastActivityAt: overrides.lastActivityAt ?? BASE_NOW - 10_000
  }
}

function makeNeedsYouItem(
  overrides: Partial<FleetNeedsYouItem> & { uid: string; number: number; title: string }
): FleetNeedsYouItem {
  return {
    question: overrides.question ?? 'Approve unified flow release?',
    chatId: overrides.chatId ?? `chat-${overrides.uid}`,
    chatKind: overrides.chatKind ?? 'side',
    prLink: overrides.prLink ?? null,
    ...overrides
  }
}

function makeBot(
  overrides: Partial<FleetBotNode> & { id: string; name: string; state: FleetBotNode['state'] }
): FleetBotNode {
  const needsYouItems = overrides.needsYouItems ?? []
  const isNy = overrides.state === 'needs_you' || overrides.state === 'running_needs_you'
  return {
    dirName: overrides.dirName ?? overrides.id,
    agent: overrides.agent ?? 'codex',
    workspaceListId: overrides.workspaceListId ?? `folder:${overrides.id}`,
    path: overrides.path ?? `/bots/${overrides.id}`,
    avatarKey: overrides.avatarKey ?? null,
    avatarColor: overrides.avatarColor ?? '#0284c7',
    groupId: overrides.groupId ?? 'grp-fleet',
    groupLocked: overrides.groupLocked ?? false,
    unread: overrides.unread ?? false,
    needsYouCount: overrides.needsYouCount ?? (isNy ? Math.max(1, needsYouItems.length) : 0),
    needsYouItems,
    waitingCount: overrides.waitingCount ?? (overrides.state === 'waiting' ? 1 : 0),
    plannedCount: overrides.plannedCount ?? (overrides.state === 'planned' ? 1 : 0),
    inProgressCount:
      overrides.inProgressCount ??
      (overrides.state === 'running' || overrides.state === 'running_needs_you' ? 1 : 0),
    waitingLabel: overrides.waitingLabel ?? (overrides.state === 'waiting' ? 'Awaiting peer' : null),
    peerEdges: overrides.peerEdges ?? [],
    runningWorkerCount:
      overrides.runningWorkerCount ??
      (overrides.state === 'running' || overrides.state === 'running_needs_you' ? 1 : 0),
    workers: overrides.workers ?? [],
    lastActivityAt: overrides.lastActivityAt ?? BASE_NOW - 15_000,
    justFinishedAt: overrides.justFinishedAt ?? null,
    specialty: overrides.specialty ?? 'Engineering',
    ...overrides
  }
}

function makeCompletion(
  overrides: Partial<FleetRecentCompletion> & { id: string; botId: string; botName: string; summary: string }
): FleetRecentCompletion {
  return {
    groupId: overrides.groupId ?? 'grp-fleet',
    completedAt: overrides.completedAt ?? BASE_NOW - 8_000,
    chatId: overrides.chatId ?? `chat-${overrides.id}`,
    prLink: overrides.prLink ?? null,
    branch: overrides.branch ?? 'main',
    outcome: overrides.outcome ?? 'success',
    readAt: overrides.readAt ?? null,
    ...overrides
  }
}

function makeSnapshot(params: {
  groups?: FleetGroup[]
  bots: FleetBotNode[]
  viewMode?: FleetViewMode | string
  recentCompletions?: FleetRecentCompletion[]
  seq?: number
  generatedAt?: number
}): FleetSnapshot {
  return {
    seq: params.seq ?? 1,
    generatedAt: params.generatedAt ?? BASE_NOW,
    groups: params.groups ?? [
      makeGroup({ id: 'grp-fleet', name: 'Fleet Core', order: 0 }),
      makeGroup({ id: 'grp-ops', name: 'Ops Team', order: 1 })
    ],
    bots: params.bots,
    recentCompletions: params.recentCompletions ?? [],
    summary: computeSummary(params.bots),
    autoBannerVisible: false,
    expandedGroupId: null,
    ownerAvatarDataUrl: null,
    theme: 'follow',
    viewMode: (params.viewMode ?? 'deck') as FleetViewMode,
    degraded: { cliUnavailable: false, walWatcherActive: true }
  }
}

function makeItemDetailSuccess(params: {
  botId: string
  itemNumber: number
  title?: string
}): FleetItemDetailResponse {
  return {
    ok: true,
    botId: params.botId,
    itemNumber: params.itemNumber,
    status: 'needs_you',
    version: 4,
    askEventId: `ask-${params.itemNumber}`,
    mode: 'structured',
    title: params.title ?? `Decision #${params.itemNumber}`,
    context: 'Confirm next action for unified flow stage',
    questions: [
      {
        prompt: 'Select option',
        multi: false,
        recommended: 0,
        options: [
          { label: 'Approve & ship', detail: 'Proceed immediately' },
          { label: 'Hold', detail: 'Wait for review' }
        ]
      }
    ],
    attachments: { imageCount: 0, fileCount: 0, htmlRefCount: 0, names: [] },
    chatId: `chat-ny-${params.itemNumber}`,
    pendingReply: null
  }
}

function makeBotDetail(bot: FleetBotNode): FleetBotDetail {
  return {
    ok: true,
    botId: bot.id,
    name: bot.name,
    roleSummary: bot.specialty,
    state: bot.state,
    waitingLabel: bot.waitingLabel,
    inProgressItems: [],
    waitingItems: [],
    needsYouItems: bot.needsYouItems,
    plannedItems: [],
    peerEdges: bot.peerEdges,
    recentCompletions: [],
    generatedAt: BASE_NOW
  }
}

// ============================================================================
// Mounted BotFleetApp Harness
// ============================================================================

interface MountedAppHarness {
  app: BotFleetApp
  root: FakeElement
  docEl: FakeElement
  docListeners: Map<string, Array<(ev: unknown) => void>>
  requests: Array<{ method: string; input: unknown }>
  botDetailRequests: string[]
  focusBotRequests: string[]
  focusPeerRequests: Array<{ helperBotId: string; targetChatId?: string | null; topicShort?: string | null }>
  replyRequests: FleetReplyNeedsYouInput[]
  savedRatios: number[]
  emitPatch: (patch: FleetPatch) => void
  dispatchDocKeyDown: (key: string) => void
  cleanup: () => void
}

async function mountBotFleetApp(options: {
  snapshot: FleetSnapshot
  width?: number
  height?: number
  locale?: LocaleCode
  now?: () => Date
  initialSplitRatio?: number
  stateHistory?: FleetStateHistoryResponse
  kanbanData?: FleetKanbanDataResponse
  itemDetailHandler?: (input: { botId: string; itemNumber: number }) => FleetItemDetailResponse
  replyNeedsYouHandler?: (input: FleetReplyNeedsYouInput) => FleetReplyNeedsYouResponse
}): Promise<MountedAppHarness> {
  const g = globalThis as Record<string, unknown>
  const prev = {
    doc: g.document,
    win: g.window,
    raf: g.requestAnimationFrame,
    craf: g.cancelAnimationFrame,
    el: g.HTMLElement,
    canvasEl: g.HTMLCanvasElement,
    inputEl: g.HTMLInputElement,
    taEl: g.HTMLTextAreaElement,
    ro: g.ResizeObserver,
    io: g.IntersectionObserver,
    gcs: g.getComputedStyle,
    orca: g.orca,
    active: g.__fakeActiveElement
  }

  const width = options.width ?? 960
  const height = options.height ?? 680
  let currentSnap = structuredClone(options.snapshot)
  let currentRatio = options.initialSplitRatio ?? 0.38

  const docListeners = new Map<string, Array<(ev: unknown) => void>>()
  const winListeners = new Map<string, Array<(ev: unknown) => void>>()
  const pluginListeners = new Map<string, Array<(payload: unknown) => void>>()
  const requests: Array<{ method: string; input: unknown }> = []
  const botDetailRequests: string[] = []
  const focusBotRequests: string[] = []
  const focusPeerRequests: Array<{
    helperBotId: string
    targetChatId?: string | null
    topicShort?: string | null
  }> = []
  const replyRequests: FleetReplyNeedsYouInput[] = []
  const savedRatios: number[] = []

  const docEl = new FakeElement('html')
  ;(docEl as unknown as { lang: string }).lang = options.locale ?? 'en'
  const bodyEl = new FakeElement('body')
  const root = new FakeElement('main')
  root.id = 'app'
  root.className = 'bf-shell'
  root.clientWidth = width
  root.clientHeight = height
  root.offsetWidth = width
  root.offsetHeight = height
  root.rect = { left: 0, top: 0, width, height, right: width, bottom: height, x: 0, y: 0 }
  bodyEl.appendChild(root)

  const mockGetComputedStyle = () => ({ getPropertyValue: () => '' })

  g.HTMLElement = FakeElement
  g.HTMLCanvasElement = FakeCanvasElement
  g.HTMLInputElement = FakeInputElement
  g.HTMLTextAreaElement = FakeTextAreaElement
  g.getComputedStyle = mockGetComputedStyle
  g.requestAnimationFrame = (cb: (ts: number) => void) => {
    cb(0)
    return 1
  }
  g.cancelAnimationFrame = () => {}
  g.ResizeObserver = class {
    observe(): void {}
    disconnect(): void {}
  }
  g.IntersectionObserver = class {
    observe(): void {}
    unobserve(): void {}
    disconnect(): void {}
  }
  g.window = {
    devicePixelRatio: 1,
    innerWidth: width,
    innerHeight: height,
    getComputedStyle: mockGetComputedStyle,
    addEventListener(type: string, fn: (ev: unknown) => void) {
      const arr = winListeners.get(type) ?? []
      arr.push(fn)
      winListeners.set(type, arr)
    },
    removeEventListener(type: string, fn: (ev: unknown) => void) {
      winListeners.set(
        type,
        (winListeners.get(type) ?? []).filter((f) => f !== fn)
      )
    },
    matchMedia: (q: string) => ({
      matches: q.includes('prefers-reduced-motion'),
      addEventListener() {}
    }),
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

  const defaultStateHistory: FleetStateHistoryResponse = options.stateHistory ?? {
    transitions: [],
    observedStateSinceByBotId: {},
    trackingSinceAt: BASE_NOW,
    capped: false
  }

  const defaultKanbanData: FleetKanbanDataResponse = options.kanbanData ?? {
    generatedAt: BASE_NOW,
    seq: currentSnap.seq,
    bots: {},
    automations: [],
    automationsStatus: 'empty'
  }

  const emitPatch = (patch: FleetPatch) => {
    currentSnap = {
      ...currentSnap,
      seq: patch.seq,
      generatedAt: patch.generatedAt,
      summary: patch.summary,
      recentCompletions: patch.recentCompletions ?? currentSnap.recentCompletions
    }
    const updatedMap = new Map(patch.updatedBots.map((b) => [b.id, b]))
    currentSnap.bots = currentSnap.bots
      .filter((b) => !patch.removedBotIds.includes(b.id))
      .map((b) => updatedMap.get(b.id) ?? b)
    for (const fn of [...(pluginListeners.get('fleet.patch') ?? [])]) {
      fn(structuredClone(patch))
    }
  }

  g.orca = {
    locale: options.locale ?? 'en',
    on() {},
    shell: { openExternal: async () => {} },
    plugin: {
      on(event: string, fn: (payload: unknown) => void) {
        const arr = pluginListeners.get(event) ?? []
        arr.push(fn)
        pluginListeners.set(event, arr)
      },
      request: async (method: string, input?: unknown) => {
        requests.push({ method, input })
        if (method === 'fleet.connect' || method === 'fleet.snapshot') {
          return structuredClone(currentSnap)
        }
        if (method === 'fleet.ping') {
          return { ok: true, activePanels: 1 }
        }
        if (method === 'fleet.getFlowSplitRatio') {
          return { ok: true, ratio: currentRatio }
        }
        if (method === 'fleet.setFlowSplitRatio') {
          const raw = (input as { ratio?: unknown } | undefined)?.ratio
          const next =
            typeof raw === 'number' && Number.isFinite(raw)
              ? Math.max(0.2, Math.min(0.56, raw))
              : 0.38
          currentRatio = next
          savedRatios.push(next)
          return { ok: true, ratio: next }
        }
        if (method === 'fleet.setViewMode') {
          return { ok: true, viewMode: currentSnap.viewMode }
        }
        if (method === 'fleet.stateHistory') {
          return structuredClone(defaultStateHistory)
        }
        if (method === 'fleet.kanbanData') {
          return structuredClone(defaultKanbanData)
        }
        if (method === 'fleet.itemDetail') {
          const req = input as { botId: string; itemNumber: number }
          if (options.itemDetailHandler) return options.itemDetailHandler(req)
          return makeItemDetailSuccess(req)
        }
        if (method === 'fleet.replyNeedsYou') {
          const req = input as FleetReplyNeedsYouInput
          replyRequests.push(structuredClone(req))
          if (options.replyNeedsYouHandler) return options.replyNeedsYouHandler(req)
          return { ok: true, code: 'sent', sentAt: BASE_NOW + 500, requestId: `req-${req.itemNumber}` }
        }
        if (method === 'fleet.botDetail') {
          const botId = (input as { botId: string }).botId
          botDetailRequests.push(botId)
          const bot = currentSnap.bots.find((b) => b.id === botId) ?? currentSnap.bots[0]
          return makeBotDetail(bot)
        }
        if (method === 'fleet.botChats') {
          const botId = (input as { botId: string }).botId
          return {
            ok: true,
            botId,
            canCloseChats: true,
            openChats: [],
            closedChats: [],
            openTotal: 1,
            closedTotal: 0,
            fetchedAt: BASE_NOW
          }
        }
        if (method === 'fleet.focusBot') {
          const botId = (input as { botId: string }).botId
          focusBotRequests.push(botId)
          return { ok: true, method: 'workspace.open' }
        }
        if (method === 'fleet.focusPeerCollab') {
          const req = input as {
            helperBotId: string
            targetChatId?: string | null
            topicShort?: string | null
          }
          focusPeerRequests.push(structuredClone(req))
          return { ok: true, method: 'bot.chats.open' }
        }
        if (method === 'fleet.markAllCompletionsRead') {
          const readTs = options.now ? options.now().getTime() : BASE_NOW + 1_000
          const updatedCompletions = (currentSnap.recentCompletions ?? []).map((c) => ({
            ...c,
            readAt: c.readAt ?? readTs
          }))
          emitPatch({
            seq: currentSnap.seq + 1,
            generatedAt: readTs,
            updatedBots: [],
            removedBotIds: [],
            recentCompletions: updatedCompletions,
            summary: currentSnap.summary
          })
          return { ok: true }
        }
        if (method === 'fleet.botDoneHistory') {
          const botId = (input as { botId: string }).botId
          return { ok: true, botId, items: [], nextCursor: null }
        }
        if (method === 'fleet.avatar') {
          const botId = (input as { botId: string }).botId
          return {
            botId,
            avatarKey: null,
            dataUrl: null,
            kind: 'initial',
            initials: 'BT',
            bgColor: '#0284c7'
          }
        }
        return { ok: true }
      }
    }
  }

  const app = new BotFleetApp(
    root as unknown as HTMLElement,
    options.now ? { now: options.now } : undefined
  )
  app.init()
  await sleep(35)

  const cleanup = () => {
    for (const fn of [...(winListeners.get('pagehide') ?? [])]) fn({})
    g.document = prev.doc
    g.window = prev.win
    g.requestAnimationFrame = prev.raf
    g.cancelAnimationFrame = prev.craf
    g.HTMLElement = prev.el
    g.HTMLCanvasElement = prev.canvasEl
    g.HTMLInputElement = prev.inputEl
    g.HTMLTextAreaElement = prev.taEl
    g.ResizeObserver = prev.ro
    g.IntersectionObserver = prev.io
    g.getComputedStyle = prev.gcs
    g.orca = prev.orca
    g.__fakeActiveElement = prev.active
  }

  return {
    app,
    root,
    docEl,
    docListeners,
    requests,
    botDetailRequests,
    focusBotRequests,
    focusPeerRequests,
    replyRequests,
    savedRatios,
    emitPatch,
    dispatchDocKeyDown: (key: string) => {
      const ev = {
        type: 'keydown',
        key,
        target: bodyEl,
        preventDefault() {},
        stopPropagation() {}
      }
      for (const fn of [...(docListeners.get('keydown') ?? [])]) fn(ev)
    },
    cleanup
  }
}

function readStationCount(station: FakeElement): number {
  const direct = station.getAttribute('data-flow-count')
  if (direct !== null && /^\d+$/.test(direct.trim())) {
    return Number.parseInt(direct.trim(), 10)
  }
  const countEl = station.querySelector('[data-flow-station-count]')
  if (countEl && /^\d+$/.test(countEl.textContent.trim())) {
    return Number.parseInt(countEl.textContent.trim(), 10)
  }
  assert.fail(
    `Could not read numeric count on [data-flow-station="${station.getAttribute('data-flow-station')}"]`
  )
}

function isDetentActive(detent: FakeElement): boolean {
  return detent.getAttribute('data-active') === 'true' || detent.classList.contains('is-on')
}

// ============================================================================
// Section 1: 38px Ultra-Clean Topbar & 5 Streamlining Red Lines
// ============================================================================

describe('1. 38px ultra-clean topbar & 5 streamlining red lines', () => {
  it('1.1 locks 38px topbar height in CSS, keeps strictly 2 right icon buttons ([Search] & [⋯]), removes view toggle / alert chips / grouping entries / ReceiptDock', async () => {
    const stylesCss = stripCssComments(fs.readFileSync(STYLES_CSS_FILE, 'utf8'))
    const unifiedCss = fs.existsSync(UNIFIED_STAGE_CSS_FILE)
      ? stripCssComments(fs.readFileSync(UNIFIED_STAGE_CSS_FILE, 'utf8'))
      : ''
    const combinedCss = `${stylesCss}\n${unifiedCss}`
    const topbarBlocks = findNonEmptyBlocksForSelector(combinedCss, '.bf-topbar')
    const has38pxHeight = topbarBlocks.some((b) => /\bheight\s*:\s*38px\b/i.test(b.body))
    assert.ok(has38pxHeight, 'CSS must lock .bf-topbar height to 38px')

    const bots = [
      makeBot({
        id: 'bot-tb-ny',
        name: 'NovaTop',
        state: 'needs_you',
        needsYouItems: [makeNeedsYouItem({ uid: 'u-tb-1', number: 101, title: 'Confirm topbar' })]
      }),
      makeBot({ id: 'bot-tb-err', name: 'ForgeTop', state: 'error' }),
      makeBot({ id: 'bot-tb-run', name: 'AtlasTop', state: 'running' })
    ]
    const completions = [
      makeCompletion({ id: 'c-tb-1', botId: 'bot-tb-run', botName: 'AtlasTop', summary: 'Shipped PR #1' }),
      makeCompletion({ id: 'c-tb-2', botId: 'bot-tb-ny', botName: 'NovaTop', summary: 'Audited tokens' })
    ]

    // Verify any legacy viewMode still mounts the single unified view without legacy controls
    for (const legacyMode of ['deck', 'office', 'gantry', 'kanban', 'state'] as const) {
      const harness = await mountBotFleetApp({
        snapshot: makeSnapshot({ bots, viewMode: legacyMode, recentCompletions: completions }),
        width: 960
      })

      try {
        assert.ok(
          harness.root.querySelector('[data-unified-flow-stage="1"]'),
          `Legacy viewMode="${legacyMode}" must render [data-unified-flow-stage="1"]`
        )

        const topbar = harness.root.querySelector('.bf-topbar')
        const topbarRight = harness.root.querySelector('.bf-topbar-right')
        assert.ok(topbar && topbarRight, 'Expected .bf-topbar and .bf-topbar-right')

        // Strictly 2 icon buttons on right: [Search] and [⋯]
        const searchBtn = topbarRight.querySelector('[data-search-toggle="1"]')
        const moreBtn = topbarRight.querySelector('[data-more-menu="1"]')
        assert.ok(searchBtn && moreBtn, 'Topbar right must keep [data-search-toggle="1"] and [data-more-menu="1"]')
        assert.equal(
          topbarRight.querySelectorAll('button').length,
          2,
          '.bf-topbar-right must strictly contain 2 icon buttons ([Search] and [⋯])'
        )

        // Removed items: view-mode toggle, duplicate NY/Error alert chips, grouping bar/entries, ReceiptDock
        assert.equal(
          harness.root.querySelector('[data-view-mode-toggle="1"]'),
          null,
          '[data-view-mode-toggle="1"] must be removed'
        )
        assert.equal(
          topbar.querySelector('[data-filter-ny="1"], [data-filter-error="1"], .bf-filter-chip--ny, .bf-filter-chip--error'),
          null,
          'Duplicate NeedsYou/Error alert chips must be removed from topbar'
        )
        assert.equal(
          harness.root.querySelector('.bf-group-bar, [data-more-organize="1"], .bf-btn-ai-group, [data-ai-group-toggle]'),
          null,
          'Manual and AI grouping UI entries must be removed'
        )
        assert.equal(
          harness.root.classList.contains('has-receipt-dock'),
          false,
          'Bottom ReceiptDock must be removed (no has-receipt-dock class)'
        )
        assert.equal(
          harness.root.querySelector('[data-receipt-dock="1"], .bf-receipt-zone'),
          null,
          'Bottom ReceiptDock must not render even with multiple unread completions'
        )

        // ⋯ More menu must NOT contain view-mode radios or group management actions
        moreBtn.dispatchClick(harness.docListeners)
        const moreMenu = harness.root.querySelector('.bf-more-menu')
        assert.ok(moreMenu, 'Clicking [data-more-menu="1"] must open .bf-more-menu')
        assert.equal(
          moreMenu.querySelectorAll('[data-view-mode-option]').length,
          0,
          '⋯ More menu must NOT contain view-mode radio options'
        )
        assert.equal(
          moreMenu.querySelector('[data-more-organize="1"], [data-ai-group-toggle], [data-more-completions="1"]'),
          null,
          '⋯ More menu must NOT contain group management or legacy receipt tray items'
        )
      } finally {
        harness.cleanup()
      }
    }
  })

  it('1.2 removes all 4 Christmas limited micro-elements on Dec 24 & Dec 25 (DOM and source residue)', async () => {
    const appCode = stripJsComments(fs.readFileSync(APP_FILE, 'utf8'))
    const stylesCode = stripCssComments(fs.readFileSync(STYLES_CSS_FILE, 'utf8'))

    assert.equal(
      /createFestiveHatSvg|createFestiveFlakeSvg|createFestiveGiftSvg|data-bf-festive|bf-festive-(?:hat|flake|gift|antler)/.test(
        appCode
      ),
      false,
      'src/panel/app.ts must remove all 4 Christmas micro-element hooks and data-bf-festive'
    )
    assert.equal(
      /data-bf-festive|bf-festive-(?:hat|flake|gift|antler)|--bf-festive-/.test(stylesCode),
      false,
      'src/panel/styles.css must remove all Christmas micro-element CSS rules and variables'
    )

    const dates = [
      new Date(2026, 11, 24, 14, 0, 0, 0),
      new Date(2026, 11, 25, 18, 30, 0, 0)
    ]

    for (const festiveDate of dates) {
      const ts = festiveDate.getTime()
      const bots = [
        makeBot({ id: 'bot-xmas-run', name: 'WinterRun', state: 'running', lastActivityAt: ts - 10_000 }),
        makeBot({ id: 'bot-xmas-idle', name: 'WinterIdle', state: 'idle', lastActivityAt: ts - 20_000 })
      ]
      const completions = [
        makeCompletion({
          id: 'c-xmas-1',
          botId: 'bot-xmas-run',
          botName: 'WinterRun',
          summary: 'December deploy',
          completedAt: ts - 5_000
        })
      ]

      const harness = await mountBotFleetApp({
        snapshot: makeSnapshot({ bots, recentCompletions: completions, generatedAt: ts }),
        width: 960,
        now: () => festiveDate
      })

      try {
        assert.equal(
          harness.docEl.getAttribute('data-bf-festive'),
          null,
          `Must not set data-bf-festive on ${festiveDate.toISOString()}`
        )
        assert.equal(
          harness.root.querySelectorAll(
            '.bf-festive-hat, .bf-festive-flake, .bf-festive-gift-svg, .bf-festive-antler'
          ).length,
          0,
          `Must render 0 Christmas micro-elements on ${festiveDate.toISOString()}`
        )
      } finally {
        harness.cleanup()
      }
    }
  })

  it('1.3 preserves top-right Whisper transition pill with cold-start 0 honesty and never displays lastActivityAt as dwell time', async () => {
    const now = BASE_NOW
    const bots = [
      makeBot({
        id: 'bot-wh-ny',
        name: 'WhisperNY',
        state: 'needs_you',
        lastActivityAt: now - 47 * 60_000,
        needsYouItems: [makeNeedsYouItem({ uid: 'u-wh-1', number: 109, title: 'Whisper check' })]
      }),
      makeBot({
        id: 'bot-wh-run',
        name: 'WhisperRun',
        state: 'running',
        lastActivityAt: now - 53 * 60_000
      }),
      makeBot({
        id: 'bot-wh-wait',
        name: 'WhisperWait',
        state: 'waiting',
        lastActivityAt: now - 61 * 60_000
      })
    ]

    const harness = await mountBotFleetApp({
      snapshot: makeSnapshot({ bots }),
      width: 960,
      now: () => new Date(now),
      stateHistory: {
        transitions: [],
        observedStateSinceByBotId: {},
        trackingSinceAt: now,
        capped: false
      }
    })

    try {
      const whisper = harness.root.querySelector('.bf-topbar [data-flow-whisper="1"]')
      assert.ok(whisper, 'Topbar must preserve Whisper transition pill [data-flow-whisper="1"]')
      assert.match(
        whisper.textContent,
        /\b0\b|0/,
        `Cold-start Whisper pill must display 0 transitions, got "${whisper.textContent}"`
      )
      assert.equal(
        harness.root.querySelectorAll('[data-flow-pulse="firing"]').length,
        0,
        'Cold start must emit 0 fake transition pulses'
      )

      const stageText = harness.root.textContent
      for (const fakeMins of ['47', '53', '61']) {
        assert.equal(
          new RegExp(`\\b${fakeMins}\\s*(?:m|min|分)\\b`, 'i').test(stageText),
          false,
          `Must NEVER fabricate state dwell time from lastActivityAt (found ${fakeMins}m in UI)`
        )
      }
    } finally {
      harness.cleanup()
    }
  })
})

// ============================================================================
// Section 2: Top CNC Lifecycle Flow (Single Status Filter)
// ============================================================================

describe('2. Top CNC lifecycle flow (spine, detours, 1 Bot = 1 Token, calm-day, 30s done)', () => {
  it('2.1 lays out Row 1 planned->running->done|idle left-to-right and Row 2 needs_you/waiting/error enforcing 1 Bot = 1 Token', async () => {
    const bots = [
      makeBot({ id: 'bot-f-plan', name: 'BeaconPlan', state: 'planned', plannedCount: 2 }),
      makeBot({ id: 'bot-f-run', name: 'AtlasRun', state: 'running', workers: [makeWorker()] }),
      makeBot({
        id: 'bot-f-jf',
        name: 'PulseDone',
        state: 'just_finished',
        justFinishedAt: BASE_NOW - 8_000
      }),
      makeBot({ id: 'bot-f-idle', name: 'QuillIdle', state: 'idle' }),
      makeBot({
        id: 'bot-f-ny',
        name: 'SentryNY',
        state: 'needs_you',
        paused: true,
        needsYouItems: [makeNeedsYouItem({ uid: 'u-f-ny', number: 201, title: 'Paused gate' })]
      }),
      makeBot({
        id: 'bot-f-rny',
        name: 'NovaRunNY',
        state: 'running_needs_you',
        needsYouItems: [makeNeedsYouItem({ uid: 'u-f-rny', number: 202, title: 'Dual state gate' })],
        workers: [makeWorker({ id: 'wk-f-rny' })]
      }),
      makeBot({ id: 'bot-f-wait', name: 'RelayWait', state: 'waiting' }),
      makeBot({ id: 'bot-f-err', name: 'ForgeErr', state: 'error' })
    ]

    const harness = await mountBotFleetApp({
      snapshot: makeSnapshot({ bots }),
      width: 960,
      now: () => new Date(BASE_NOW)
    })

    try {
      const row1 = harness.root.querySelector('[data-flow-row="main"]')
      assert.ok(row1, 'Expected Row 1 [data-flow-row="main"]')
      const row1Stations = row1
        .querySelectorAll('[data-flow-station]')
        .map((el) => el.getAttribute('data-flow-station'))
      assert.deepEqual(
        row1Stations,
        ['planned', 'running', 'done', 'idle'],
        'Row 1 must render left-to-right flow stations: planned -> running -> done | idle'
      )

      const row2 = harness.root.querySelector('[data-flow-row="detour"]')
      assert.ok(row2, 'Expected Row 2 [data-flow-row="detour"] when detours are active')
      const row2Stations = row2
        .querySelectorAll('[data-flow-station]')
        .map((el) => el.getAttribute('data-flow-station'))
      assert.deepEqual(
        row2Stations,
        ['needs_you', 'waiting', 'error'],
        'Row 2 must mount needs_you, waiting, error beneath running'
      )

      const nyStation = row2.querySelector('[data-flow-station="needs_you"]')!
      const runStation = row1.querySelector('[data-flow-station="running"]')!
      const idleStation = row1.querySelector('[data-flow-station="idle"]')!

      // B1 unified contract: station counts match clickable list rows (bot-f-run worker + bot-f-rny worker = 2),
      // while avatar tokens strictly enforce 1 Bot = 1 Token (running_needs_you rendered ONLY in needs_you)
      assert.equal(readStationCount(nyStation), 2, 'needs_you count must match clickable needs_you task rows (2)')
      assert.equal(readStationCount(runStation), 2, 'running count must match clickable running task rows (2)')

      const rnyTokenInNy = nyStation.querySelector(
        '[data-flow-bot-id="bot-f-rny"][data-flow-running-needs-you="true"]'
      )
      assert.ok(
        rnyTokenInNy,
        'running_needs_you bot must appear inside needs_you with [data-flow-running-needs-you="true"]'
      )
      assert.equal(
        runStation.querySelector('[data-flow-bot-id="bot-f-rny"]'),
        null,
        'running_needs_you bot must NOT appear in running station'
      )

      // Paused needs_you stays in needs_you with explicit paused marker
      assert.ok(
        nyStation.querySelector('[data-flow-bot-id="bot-f-ny"][data-flow-paused="true"]'),
        'Paused needs_you bot must remain in needs_you with [data-flow-paused="true"]'
      )
      assert.equal(idleStation.querySelector('[data-flow-bot-id="bot-f-ny"]'), null)

      // Global wide flow 1 Bot = 1 Token uniqueness check
      const wideFlow = harness.root.querySelector('[data-flow-wide="1"]') ?? harness.root.querySelector('[data-flow-deck="1"]')!
      const tokenIds = wideFlow
        .querySelectorAll('[data-flow-bot-id]')
        .map((t) => t.getAttribute('data-flow-bot-id'))
      assert.equal(
        new Set(tokenIds).size,
        tokenIds.length,
        `Every bot must render strictly 1 token across flow stations (duplicates found: ${JSON.stringify(tokenIds)})`
      )
    } finally {
      harness.cleanup()
    }
  })

  it('2.2 converges to calm-day dimple row when needs_you/waiting/error === 0 and auto-expands detour row when any becomes > 0', async () => {
    const calmBots = [
      makeBot({ id: 'bot-c-run', name: 'CalmAtlas', state: 'running' }),
      makeBot({ id: 'bot-c-idle', name: 'CalmQuill', state: 'idle' })
    ]

    const harness = await mountBotFleetApp({
      snapshot: makeSnapshot({ bots: calmBots }),
      width: 960
    })

    try {
      const deck = harness.root.querySelector('[data-flow-deck="1"]')
      assert.ok(deck, 'Expected [data-flow-deck="1"]')
      assert.equal(
        deck.getAttribute('data-flow-calm'),
        'true',
        'Deck must enter calm state [data-flow-calm="true"] when needs_you/waiting/error are all 0'
      )
      const calmRow = deck.querySelector('[data-flow-calm-row="1"]')
      assert.ok(calmRow, 'Calm state must render 3-dimple row [data-flow-calm-row="1"]')
      assert.equal(
        calmRow.querySelectorAll('[data-flow-station="needs_you"], [data-flow-station="waiting"], [data-flow-station="error"]').length,
        3,
        'Calm-day dimple row must render 3 dimples for needs_you, waiting, error'
      )
      assert.equal(
        deck.querySelector('[data-flow-row="detour"]'),
        null,
        'Calm state must collapse expanded detour row [data-flow-row="detour"]'
      )

      // Live patch introduces 1 waiting bot -> auto-expands detour row
      const waitingBot = makeBot({ id: 'bot-c-idle', name: 'CalmQuill', state: 'waiting' })
      const nextBots = [calmBots[0], waitingBot]
      harness.emitPatch({
        seq: 2,
        generatedAt: BASE_NOW + 5_000,
        updatedBots: [waitingBot],
        removedBotIds: [],
        summary: computeSummary(nextBots)
      })
      await sleep(25)

      const updatedDeck = harness.root.querySelector('[data-flow-deck="1"]')!
      assert.equal(
        updatedDeck.getAttribute('data-flow-calm'),
        'false',
        'Deck must exit calm state [data-flow-calm="false"] when any detour count > 0'
      )
      assert.ok(
        updatedDeck.querySelector('[data-flow-row="detour"] [data-flow-station="waiting"]'),
        'Expanded detour row must appear when waiting > 0'
      )
    } finally {
      harness.cleanup()
    }
  })

  it('2.3 merges 30s just_finished into done station with countdown ring and retains delivery in Done list after 30s TTL expires', async () => {
    let nowMs = BASE_NOW
    const jfBot = makeBot({
      id: 'bot-jf-1',
      name: 'PulseRunner',
      state: 'just_finished',
      justFinishedAt: nowMs - 10_000,
      unread: true
    })
    const olderBot = makeBot({ id: 'bot-old-done', name: 'QuillDone', state: 'idle' })
    const completions = [
      makeCompletion({
        id: 'comp-older',
        botId: 'bot-old-done',
        botName: 'QuillDone',
        summary: 'Older release summary',
        completedAt: nowMs - 20 * 60_000,
        readAt: nowMs - 10 * 60_000
      }),
      makeCompletion({
        id: 'comp-fresh',
        botId: 'bot-jf-1',
        botName: 'PulseRunner',
        summary: 'Telemetry latency benchmark report',
        completedAt: nowMs - 10_000,
        readAt: null
      })
    ]

    const harness = await mountBotFleetApp({
      snapshot: makeSnapshot({ bots: [jfBot, olderBot], recentCompletions: completions }),
      width: 960,
      now: () => new Date(nowMs)
    })

    try {
      const doneStation = harness.root.querySelector('[data-flow-row="main"] [data-flow-station="done"]')
      assert.ok(doneStation, 'Expected done station in Row 1')
      const jfToken = doneStation.querySelector('[data-flow-bot-id="bot-jf-1"]')
      assert.ok(jfToken, 'just_finished bot avatar must appear inside done station')
      assert.ok(
        doneStation.querySelector('[data-flow-jf-ring="bot-jf-1"], [data-flow-jf-ring]'),
        'just_finished bot inside done station must render 30s radial countdown ring [data-flow-jf-ring]'
      )

      // Click done station -> fresh completion is pinned at the top of Done list
      doneStation.dispatchClick(harness.docListeners)
      await sleep(25)

      const listPane = harness.root.querySelector('[data-flow-list-pane="1"]')
      assert.ok(listPane, 'Expected bottom list pane [data-flow-list-pane="1"]')
      const doneRowsBefore = listPane.querySelectorAll('[data-flow-done-row]')
      assert.ok(doneRowsBefore.length >= 2, 'Clicking done station must show completed deliveries')
      assert.ok(
        doneRowsBefore[0].textContent.includes('Telemetry latency benchmark report'),
        'just_finished delivery must be pinned at the top of Done list'
      )

      // Advance clock past 30s TTL and patch bot-jf-1 -> idle
      nowMs += 35_000
      const expiredBot = makeBot({
        ...jfBot,
        state: 'idle',
        justFinishedAt: null
      })
      harness.emitPatch({
        seq: 2,
        generatedAt: nowMs,
        updatedBots: [expiredBot],
        removedBotIds: [],
        recentCompletions: completions,
        summary: computeSummary([expiredBot, olderBot])
      })
      await sleep(25)

      // Bot moves to idle station, yet Done list STILL retains its delivery (NO TTL empty screen!)
      const idleStationAfter = harness.root.querySelector('[data-flow-row="main"] [data-flow-station="idle"]')!
      assert.ok(
        idleStationAfter.querySelector('[data-flow-bot-id="bot-jf-1"]'),
        'After 30s TTL, bot must relocate to idle station'
      )
      const listPaneAfter = harness.root.querySelector('[data-flow-list-pane="1"]')!
      assert.ok(
        listPaneAfter.textContent.includes('Telemetry latency benchmark report'),
        'Done list must retain the completed delivery after 30s TTL expires (zero empty-screen regression)'
      )
    } finally {
      harness.cleanup()
    }
  })
})

// ============================================================================
// Section 3: 38:62 Default Split, Draggable Chamfer Seam, Detent & Single Bar
// ============================================================================

describe('3. 38:62 default split, draggable seam, keyboard, dblclick reset, detent & no second tab bar', () => {
  it('3.1 renders horizontal separator at default 0.38, updates & clamps via pointer drag and keyboard, persists via storage:own RPC, and resets to 0.38 on dblclick', async () => {
    const bots = [
      makeBot({ id: 'bot-sp-1', name: 'SplitAtlas', state: 'running' }),
      makeBot({ id: 'bot-sp-2', name: 'SplitIdle', state: 'idle' })
    ]

    const harness = await mountBotFleetApp({
      snapshot: makeSnapshot({ bots }),
      width: 960,
      height: 680,
      initialSplitRatio: 0.38
    })

    try {
      const splitter = harness.root.querySelector('[data-flow-splitter="1"]')
      assert.ok(splitter, 'Expected draggable seam splitter [data-flow-splitter="1"]')
      assert.equal(splitter.getAttribute('role'), 'separator')
      assert.equal(splitter.getAttribute('aria-orientation'), 'horizontal')
      assert.equal(splitter.getAttribute('aria-valuenow'), '38', 'Default split ratio must be 38%')

      // Ensure deck has realistic height rect for pointer drag math
      const deck = harness.root.querySelector('[data-flow-deck="1"]')
      assert.ok(deck, 'Expected top flow deck [data-flow-deck="1"]')
      deck.rect = { left: 0, top: 38, width: 960, height: 244, right: 960, bottom: 282, x: 0, y: 38 }

      // Pointer drag down dramatically -> clamps at 0.56 and persists
      splitter.dispatchEventWithBubble('pointerdown', { clientY: 282, pointerId: 1 }, harness.docListeners)
      splitter.dispatchEventWithBubble('pointermove', { clientY: 540, pointerId: 1 }, harness.docListeners)
      splitter.dispatchEventWithBubble('pointerup', { clientY: 540, pointerId: 1 }, harness.docListeners)
      await sleep(25)

      assert.equal(
        splitter.getAttribute('aria-valuenow'),
        '56',
        'Dragging far down must clamp split ratio to MAX 0.56 (56%)'
      )
      assert.ok(
        harness.savedRatios.some((r) => Math.abs(r - 0.56) < 0.001),
        'Pointer drag end must persist clamped ratio via fleet.setFlowSplitRatio'
      )

      // Pointer drag up dramatically -> clamps at 0.20 and persists
      deck.rect = { left: 0, top: 38, width: 960, height: 360, right: 960, bottom: 398, x: 0, y: 38 }
      splitter.dispatchEventWithBubble('pointerdown', { clientY: 398, pointerId: 2 }, harness.docListeners)
      splitter.dispatchEventWithBubble('pointermove', { clientY: 60, pointerId: 2 }, harness.docListeners)
      splitter.dispatchEventWithBubble('pointerup', { clientY: 60, pointerId: 2 }, harness.docListeners)
      await sleep(25)

      assert.equal(
        splitter.getAttribute('aria-valuenow'),
        '20',
        'Dragging far up must clamp split ratio to MIN 0.20 (20%)'
      )
      assert.ok(
        harness.savedRatios.some((r) => Math.abs(r - 0.2) < 0.001),
        'Pointer drag up must persist clamped 0.20 via fleet.setFlowSplitRatio'
      )

      // Keyboard adjustment (ArrowDown increases ratio from 0.20 and persists)
      const prevSaves = harness.savedRatios.length
      splitter.dispatchEventWithBubble('keydown', { key: 'ArrowDown' }, harness.docListeners)
      await sleep(20)
      const afterArrowVal = Number.parseInt(splitter.getAttribute('aria-valuenow') ?? '0', 10)
      assert.ok(
        afterArrowVal > 20 && afterArrowVal <= 56,
        `ArrowDown on separator must increase split ratio within [20, 56], got ${afterArrowVal}`
      )
      assert.ok(
        harness.savedRatios.length > prevSaves,
        'Keyboard adjustment on separator must persist updated ratio via fleet.setFlowSplitRatio'
      )

      // Double-click seam splitter -> resets to default 0.38 and persists
      splitter.dispatchEventWithBubble('dblclick', {}, harness.docListeners)
      await sleep(25)
      assert.equal(
        splitter.getAttribute('aria-valuenow'),
        '38',
        'Double-clicking seam splitter must reset ratio to default 0.38 (38%)'
      )
      assert.equal(
        harness.savedRatios[harness.savedRatios.length - 1],
        0.38,
        'Double-click reset must persist 0.38 via fleet.setFlowSplitRatio'
      )
    } finally {
      harness.cleanup()
    }
  })

  it('3.2 activates optical downward detent on station/avatar selection and forbids a second [All|Active|Planned|Done] tab bar in bottom list header', async () => {
    const bots = [
      makeBot({ id: 'bot-dt-run', name: 'DetentRun', state: 'running' }),
      makeBot({ id: 'bot-dt-plan', name: 'DetentPlan', state: 'planned' })
    ]

    const harness = await mountBotFleetApp({
      snapshot: makeSnapshot({ bots }),
      width: 960
    })

    try {
      const detent = harness.root.querySelector('[data-flow-detent="1"]')
      assert.ok(detent, 'Expected optical downward alignment detent [data-flow-detent="1"]')
      assert.equal(isDetentActive(detent), false, 'Detent must start inactive in "all" scope')

      // Bottom list bar must NEVER have a second segmented tab bar
      const listPane = harness.root.querySelector('[data-flow-list-pane="1"]')
      const listBar = harness.root.querySelector('[data-flow-list-bar="1"]')
      assert.ok(listPane && listBar, 'Expected [data-flow-list-pane="1"] and [data-flow-list-bar="1"]')
      assert.equal(
        listBar.querySelectorAll('[role="tablist"], [role="tab"], [data-kanban-tab], .bf-kanban-segmented').length,
        0,
        'Bottom list header must NOT render a second [All|Active|Planned|Done] segmented tab bar'
      )

      // Clicking a station activates detent and shows scope pill + clear button
      const runStation = harness.root.querySelector('[data-flow-row="main"] [data-flow-station="running"]')
      assert.ok(runStation, 'Expected Row 1 running station [data-flow-row="main"] [data-flow-station="running"]')
      runStation.dispatchClick(harness.docListeners)
      await sleep(20)

      assert.equal(
        isDetentActive(harness.root.querySelector('[data-flow-detent="1"]')!),
        true,
        'Clicking a flow station must activate [data-flow-detent="1"]'
      )
      const clearBtn = harness.root.querySelector('[data-flow-list-bar="1"] [data-flow-scope-clear="1"]')
      assert.ok(clearBtn, 'Filtered list bar must show scope clear button [data-flow-scope-clear="1"]')

      // Clearing scope deactivates detent
      clearBtn.dispatchClick(harness.docListeners)
      await sleep(20)
      assert.equal(
        isDetentActive(harness.root.querySelector('[data-flow-detent="1"]')!),
        false,
        'Clearing scope must deactivate [data-flow-detent="1"]'
      )

      // Clicking a bot avatar activates detent as well
      const botToken = harness.root.querySelector('[data-flow-bot-id="bot-dt-run"]')!
      botToken.dispatchClick(harness.docListeners)
      await sleep(20)
      assert.equal(
        isDetentActive(harness.root.querySelector('[data-flow-detent="1"]')!),
        true,
        'Clicking a bot avatar token must activate [data-flow-detent="1"]'
      )
    } finally {
      harness.cleanup()
    }
  })
})

// ============================================================================
// Section 4: Bottom 100% Full-Width 3-Track List Interactions
// ============================================================================

describe('4. Bottom 100% full-width 3-track list interactions', () => {
  it('4.1 renders NeedsYouReplyPanel inline (zero legacy sm-sheet), locks card on dispatched_waiting, and lights needs_you->running return groove', async () => {
    const nyBot = makeBot({
      id: 'bot-ny-inline',
      name: 'NovaInline',
      state: 'needs_you',
      needsYouItems: [
        makeNeedsYouItem({
          uid: 'u-inline-401',
          number: 401,
          title: 'Approve CNC seam spec',
          question: 'Adopt 38:62 default?'
        })
      ]
    })

    const harness = await mountBotFleetApp({
      snapshot: makeSnapshot({ bots: [nyBot] }),
      width: 960
    })

    try {
      const ready = await waitForCondition(
        () =>
          harness.root.querySelector(
            '[data-flow-list-pane="1"] [data-ny-reply-panel="401"] [data-ny-opt-q="0"][data-ny-opt-idx="0"]'
          ) !== null
      )
      assert.ok(ready, 'needs_you item must render NeedsYouReplyPanel inline inside [data-flow-list-pane="1"]')
      assert.equal(
        harness.root.querySelector('[data-sm-sheet]'),
        null,
        'Must NEVER mount legacy [data-sm-sheet] drawer in unified flow view'
      )

      const panel = harness.root.querySelector('[data-flow-list-pane="1"] [data-ny-reply-panel="401"]')!
      panel.querySelector('[data-ny-opt-q="0"][data-ny-opt-idx="0"]')!.dispatchClick(harness.docListeners)
      await sleep(15)
      panel.querySelector('[data-ny-submit="1"]')!.dispatchClick(harness.docListeners)

      const dispatched = await waitForCondition(
        () =>
          harness.replyRequests.length === 1 &&
          harness.root.querySelector('[data-ny-phase="dispatched_waiting"]') !== null
      )
      assert.ok(dispatched, 'Submitting inline reply must enter dispatched_waiting')

      // Card is locked & top needs_you -> running return groove lights up
      const urgentCard = harness.root.querySelector('[data-flow-urgent-card="bot-ny-inline"]')
      assert.ok(
        urgentCard && urgentCard.getAttribute('data-dispatched') === 'true',
        'Dispatched urgent card must be marked locked [data-flow-urgent-card="bot-ny-inline"][data-dispatched="true"]'
      )
      assert.ok(
        harness.root.querySelector('[data-flow-return-active="true"]'),
        'Sending reply must light up needs_you->running return groove [data-flow-return-active="true"]'
      )
    } finally {
      harness.cleanup()
    }
  })

  it('4.2 clicking idle station renders Standby Ready Index sorted by 24h completions with open-chat and CardDetailController buttons', async () => {
    const idleLow = makeBot({ id: 'bot-idle-low', name: 'DriftZero', state: 'idle' })
    const idleMid = makeBot({ id: 'bot-idle-mid', name: 'QuillOne', state: 'idle' })
    const idleTop = makeBot({ id: 'bot-idle-top', name: 'AtlasThree', state: 'idle' })

    const completions = [
      makeCompletion({ id: 'c-i-1', botId: 'bot-idle-top', botName: 'AtlasThree', summary: 'Fix A', completedAt: BASE_NOW - 10_000 }),
      makeCompletion({ id: 'c-i-2', botId: 'bot-idle-top', botName: 'AtlasThree', summary: 'Fix B', completedAt: BASE_NOW - 20_000 }),
      makeCompletion({ id: 'c-i-3', botId: 'bot-idle-top', botName: 'AtlasThree', summary: 'Fix C', completedAt: BASE_NOW - 30_000 }),
      makeCompletion({ id: 'c-i-4', botId: 'bot-idle-mid', botName: 'QuillOne', summary: 'Docs', completedAt: BASE_NOW - 40_000 })
    ]

    const harness = await mountBotFleetApp({
      snapshot: makeSnapshot({
        bots: [idleLow, idleMid, idleTop],
        recentCompletions: completions
      }),
      width: 960
    })

    try {
      const idleStation = harness.root.querySelector('[data-flow-row="main"] [data-flow-station="idle"]')
      assert.ok(idleStation, 'Expected Row 1 idle station [data-flow-row="main"] [data-flow-station="idle"]')
      idleStation.dispatchClick(harness.docListeners)
      await sleep(25)

      const rows = harness.root.querySelectorAll('[data-flow-list-pane="1"] [data-flow-idle-bot]')
      assert.equal(rows.length, 3, 'Idle standby index must list all 3 idle bots')
      assert.deepEqual(
        rows.map((r) => r.getAttribute('data-flow-idle-bot')),
        ['bot-idle-top', 'bot-idle-mid', 'bot-idle-low'],
        'Idle standby ready index must sort descending by 24h completion count'
      )

      // One-click open Home chat directly via standby row body (Item 1226 removed duplicate chat button)
      assert.equal(
        rows[0].querySelector('[data-flow-open-chat="bot-idle-top"]'),
        null,
        'Standby row must omit redundant [data-flow-open-chat] button now that row body opens Home chat directly'
      )
      rows[0].dispatchClick(harness.docListeners)
      await sleep(20)
      assert.ok(
        harness.focusBotRequests.includes('bot-idle-top'),
        'Clicking standby row body must invoke fleet.focusBot for bot-idle-top'
      )

      // Open shared CardDetailController (triggers fleet.botDetail RPC)
      const detailBtn = rows[0].querySelector('[data-flow-open-detail="bot-idle-top"]')
      assert.ok(detailBtn, 'Standby row must provide [data-flow-open-detail="<botId>"] button')
      detailBtn.dispatchClick(harness.docListeners)

      const detailOpened = await waitForCondition(
        () => harness.botDetailRequests.includes('bot-idle-top')
      )
      assert.ok(
        detailOpened,
        'Clicking detail button in standby index must open CardDetailController and invoke fleet.botDetail'
      )
    } finally {
      harness.cleanup()
    }
  })

  it('4.3 focusing Bot(botId) preserves Kanban v2 bidirectional ball ownership (originated + held), supports peer jump & detail, and Done has built-in mark-all-read', async () => {
    const botOrigin = makeBot({
      id: 'bot-origin',
      name: 'AtlasOrigin',
      state: 'running',
      peerEdges: [
        {
          peerBotId: 'bot-holder',
          peerBotName: 'PixelHolder',
          direction: 'outbound',
          kind: 'pending',
          targetChatId: 'chat-peer-77',
          topicShort: 'Align CNC aluminum tokens',
          updatedAt: BASE_NOW - 5_000
        }
      ]
    })
    const botHolder = makeBot({
      id: 'bot-holder',
      name: 'PixelHolder',
      state: 'running',
      peerEdges: [
        {
          peerBotId: 'bot-origin',
          peerBotName: 'AtlasOrigin',
          direction: 'inbound',
          kind: 'pending',
          targetChatId: 'chat-peer-77',
          topicShort: 'Align CNC aluminum tokens',
          updatedAt: BASE_NOW - 5_000
        }
      ]
    })

    const kanbanData: FleetKanbanDataResponse = {
      generatedAt: BASE_NOW,
      seq: 1,
      bots: {
        'bot-origin': {
          botId: 'bot-origin',
          plannedItems: [],
          inProgressItems: [
            {
              uid: 'u-cross-1',
              number: 501,
              status: 'in_progress',
              title: 'Unify 5-theme CNC aluminum surface tokens',
              doneMeans: null,
              question: null,
              waitText: null,
              waitAt: null,
              chatId: 'chat-origin-1',
              chatKind: 'side',
              prLink: null,
              dispatchRefs: [],
              createdAt: BASE_NOW - 60_000,
              updatedAt: BASE_NOW - 5_000
            }
          ],
          waitingItems: [],
          needsYouItems: [],
          truncatedCounts: { planned: 0, inProgress: 0, waiting: 0, needsYou: 0 }
        },
        'bot-holder': {
          botId: 'bot-holder',
          plannedItems: [],
          inProgressItems: [
            {
              uid: 'u-own-2',
              number: 502,
              status: 'in_progress',
              title: 'Implement draggable chamfer seam splitter',
              doneMeans: null,
              question: null,
              waitText: null,
              waitAt: null,
              chatId: 'chat-holder-1',
              chatKind: 'side',
              prLink: null,
              dispatchRefs: [],
              createdAt: BASE_NOW - 50_000,
              updatedAt: BASE_NOW - 4_000
            }
          ],
          waitingItems: [],
          needsYouItems: [],
          truncatedCounts: { planned: 0, inProgress: 0, waiting: 0, needsYou: 0 }
        }
      },
      automations: [],
      automationsStatus: 'empty'
    }

    const unreadCompletions = [
      makeCompletion({
        id: 'c-mar-1',
        botId: 'bot-holder',
        botName: 'PixelHolder',
        summary: 'Completed daylight theme audit',
        readAt: null
      })
    ]

    const harness = await mountBotFleetApp({
      snapshot: makeSnapshot({
        bots: [botOrigin, botHolder],
        recentCompletions: unreadCompletions
      }),
      kanbanData,
      width: 960
    })

    try {
      // Wait for kanbanData hydration
      await waitForCondition(() =>
        harness.root.textContent.includes('Unify 5-theme CNC aluminum surface tokens')
      )

      // 1. Click bot-holder avatar -> shows BOTH bot-holder's own task AND cross-bot task held for bot-origin
      const holderToken = harness.root.querySelector('[data-flow-bot-id="bot-holder"]')
      assert.ok(holderToken, 'Expected bot avatar token [data-flow-bot-id="bot-holder"] in top CNC flow')
      holderToken.dispatchClick(harness.docListeners)
      await sleep(25)

      const listPane = harness.root.querySelector('[data-flow-list-pane="1"]')!
      assert.ok(
        listPane.textContent.includes('Implement draggable chamfer seam splitter'),
        'Bot focus must include tasks originated by bot-holder'
      )
      assert.ok(
        listPane.textContent.includes('Unify 5-theme CNC aluminum surface tokens'),
        'Bot focus must preserve Kanban v2 bidirectional ball ownership (tasks held by bot-holder)'
      )

      // Collaborator jump button triggers fleet.focusPeerCollab
      const jumpBtn = listPane.querySelector('[data-flow-holder-jump]')
      assert.ok(jumpBtn, 'Task row must render collaborator jump button [data-flow-holder-jump="<botId>"]')
      jumpBtn.dispatchClick(harness.docListeners)
      await sleep(20)
      assert.ok(
        harness.focusPeerRequests.length >= 1,
        'Clicking [data-flow-holder-jump] must invoke fleet.focusPeerCollab'
      )

      // Detail button in bot scope bar triggers fleet.botDetail
      const scopeDetailBtn = harness.root.querySelector('[data-flow-list-bar="1"] [data-flow-open-detail="bot-holder"]')
      assert.ok(scopeDetailBtn, 'Bot focus scope bar must provide [data-flow-open-detail="bot-holder"]')
      scopeDetailBtn.dispatchClick(harness.docListeners)
      await waitForCondition(() => harness.botDetailRequests.includes('bot-holder'))
      assert.ok(harness.botDetailRequests.includes('bot-holder'))

      // Close detail overlay if open, clear scope, test Done built-in "Mark all read"
      harness.dispatchDocKeyDown('Escape')
      await sleep(20)
      const clearBtn = harness.root.querySelector('[data-flow-list-bar="1"] [data-flow-scope-clear="1"]')
      clearBtn?.dispatchClick(harness.docListeners)
      await sleep(20)

      const markAllBtn = harness.root.querySelector('[data-flow-list-pane="1"] [data-flow-mark-all-read="1"]')
      assert.ok(markAllBtn, 'Done bar/section must include built-in [data-flow-mark-all-read="1"] button')
      markAllBtn.dispatchClick(harness.docListeners)

      const markedRead = await waitForCondition(
        () =>
          harness.requests.some((r) => r.method === 'fleet.markAllCompletionsRead') &&
          harness.root.querySelector('[data-flow-list-pane="1"] [data-flow-mark-all-read="1"]') === null
      )
      assert.ok(
        markedRead,
        'Clicking [data-flow-mark-all-read="1"] must invoke fleet.markAllCompletionsRead and clear unread state'
      )
    } finally {
      harness.cleanup()
    }
  })

  it('4.4 renders localized receiptFallbackSummary instead of blank text when completion summary is empty in buildDoneList and buildIdleStandbyIndex', async () => {
    const idleBlankBot = makeBot({ id: 'bot-idle-blank', name: 'PR Reviewer', state: 'idle' })
    const idleNoDeliveryBot = makeBot({ id: 'bot-idle-none', name: 'StandbyZero', state: 'idle' })
    const runBot = makeBot({ id: 'bot-run-ok', name: 'UT Developer', state: 'running' })

    const completions = [
      makeCompletion({
        id: 'c-blank-1',
        botId: 'bot-idle-blank',
        botName: 'PR Reviewer',
        summary: '',
        completedAt: BASE_NOW - 5_000,
        readAt: null
      }),
      makeCompletion({
        id: 'c-nonempty-1',
        botId: 'bot-run-ok',
        botName: 'UT Developer',
        summary: 'Issue #183 Wave 2B',
        completedAt: BASE_NOW - 10_000,
        readAt: BASE_NOW - 8_000
      })
    ]

    const harness = await mountBotFleetApp({
      snapshot: makeSnapshot({
        bots: [idleBlankBot, idleNoDeliveryBot, runBot],
        recentCompletions: completions
      }),
      locale: 'zh-CN',
      width: 960
    })

    try {
      const msg = MESSAGES['zh-CN']

      // 1. Expand Done list in default "all" scope and verify blank summary falls back to receiptFallbackSummary
      const doneToggle = harness.root.querySelector('[data-flow-done-bar="1"] .bf-done-bar-toggle')
      assert.ok(doneToggle, 'Expected collapsible Done bar toggle button')
      doneToggle.dispatchClick(harness.docListeners)
      await sleep(20)

      const blankDoneRow = harness.root.querySelector('[data-flow-done-row="c-blank-1"]')
      assert.ok(blankDoneRow, 'Expected Done row for c-blank-1')
      const blankName = blankDoneRow.querySelector('.bf-t-name')
      assert.ok(blankName, 'Expected .bf-t-name in Done row')
      assert.equal(
        blankName.textContent.trim(),
        msg.receiptFallbackSummary,
        'buildDoneList must render msg.receiptFallbackSummary when comp.summary is empty'
      )

      const normalDoneRow = harness.root.querySelector('[data-flow-done-row="c-nonempty-1"]')
      assert.ok(normalDoneRow, 'Expected Done row for c-nonempty-1')
      assert.equal(
        normalDoneRow.querySelector('.bf-t-name')?.textContent.trim(),
        'Issue #183 Wave 2B',
        'buildDoneList must preserve non-empty comp.summary'
      )

      // 2. Click Idle station and verify buildIdleStandbyIndex falls back when latest.summary is empty
      const idleStation = harness.root.querySelector('[data-flow-row="main"] [data-flow-station="idle"]')
      assert.ok(idleStation, 'Expected idle station')
      idleStation.dispatchClick(harness.docListeners)
      await sleep(20)

      const blankIdleRow = harness.root.querySelector('[data-flow-idle-bot="bot-idle-blank"]')
      assert.ok(blankIdleRow, 'Expected standby row for bot-idle-blank')
      assert.equal(
        blankIdleRow.querySelector('.bf-t-sub')?.textContent.trim(),
        msg.receiptFallbackSummary,
        'buildIdleStandbyIndex must render msg.receiptFallbackSummary when latest.summary is empty'
      )

      const noDeliveryRow = harness.root.querySelector('[data-flow-idle-bot="bot-idle-none"]')
      assert.ok(noDeliveryRow, 'Expected standby row for bot-idle-none')
      assert.equal(
        noDeliveryRow.querySelector('.bf-t-sub')?.textContent.trim(),
        msg.flowIdleNoDelivery,
        'buildIdleStandbyIndex must keep msg.flowIdleNoDelivery when bot has no completions'
      )
    } finally {
      harness.cleanup()
    }
  })
})

// ============================================================================
// Section 5: Static Craft, 5 Themes (Zero Dark Blocks), Narrow <620px & 11 Locales
// ============================================================================

describe('5. Static craft red lines, 5 themes, narrow <620px (340px) & 11-locale parity', () => {
  it('5.1 enforces zero innerHTML/rAF/backdrop-filter/transition:all/feGaussianBlur/dashed-borders and index.html stylesheet load', () => {
    assert.ok(
      fs.existsSync(UNIFIED_STAGE_FILE),
      'Missing required file: src/panel/unified-flow-stage.ts'
    )
    assert.ok(
      fs.existsSync(UNIFIED_STAGE_CSS_FILE),
      'Missing required file: src/panel/unified-flow-stage.css'
    )

    const indexHtml = fs.readFileSync(INDEX_HTML_FILE, 'utf8')
    assert.match(
      indexHtml,
      /href=["']\.\/unified-flow-stage\.css["']/,
      'src/panel/index.html must load ./unified-flow-stage.css'
    )

    const tsCode = stripJsComments(fs.readFileSync(UNIFIED_STAGE_FILE, 'utf8'))
    const cssCode = stripCssComments(fs.readFileSync(UNIFIED_STAGE_CSS_FILE, 'utf8'))

    // TS guardrails
    assert.equal(
      /\.(?:innerHTML|outerHTML)\b|insertAdjacentHTML\s*\(/.test(tsCode),
      false,
      'Security Red Line: 0 innerHTML / outerHTML / insertAdjacentHTML in unified-flow-stage.ts'
    )
    assert.equal(
      /\brequestAnimationFrame\s*\(/.test(tsCode),
      false,
      'Performance Red Line: 0 persistent requestAnimationFrame in unified-flow-stage.ts'
    )
    assert.equal(
      /feGaussianBlur/i.test(tsCode),
      false,
      'Performance Red Line: 0 feGaussianBlur in unified-flow-stage.ts'
    )

    // CSS guardrails
    assert.equal(
      /(?:-webkit-)?backdrop-filter\s*:/i.test(cssCode),
      false,
      'Performance Red Line: 0 backdrop-filter in unified-flow-stage.css'
    )
    assert.equal(
      /\btransition(?:-property)?\s*:\s*[^;{}]*\ball\b/i.test(cssCode),
      false,
      'Performance Red Line: 0 transition: all in unified-flow-stage.css'
    )
    assert.equal(
      /feGaussianBlur/i.test(cssCode),
      false,
      'Performance Red Line: 0 feGaussianBlur in unified-flow-stage.css'
    )
    assert.equal(
      /\bborder(?:-style|-top|-right|-bottom|-left)?\s*:[^;{}]*\bdashed\b/i.test(cssCode),
      false,
      'Craft Red Line: 0 border-style: dashed in unified-flow-stage.css'
    )
  })

  it('5.2 enforces 5 themes (3 light selectors with zero dark surface blocks, CVD #000 + stroke-dasharray) and @container (max-width: 619px) + 340px narrow runtime', async () => {
    assert.ok(
      fs.existsSync(UNIFIED_STAGE_CSS_FILE),
      'Missing required file: src/panel/unified-flow-stage.css'
    )
    assert.ok(
      fs.existsSync(UNIFIED_STAGE_FILE),
      'Missing required file: src/panel/unified-flow-stage.ts'
    )

    const cssCode = stripCssComments(fs.readFileSync(UNIFIED_STAGE_CSS_FILE, 'utf8'))
    const tsCode = stripJsComments(fs.readFileSync(UNIFIED_STAGE_FILE, 'utf8'))

    // 1. All 3 light-theme selectors exist and surface variables have zero dark hex blocks
    const lightSelectors = [
      'html.light[data-bf-theme="follow"]',
      'html.light:not([data-bf-theme])',
      'html[data-bf-theme="glass-light"]'
    ]
    const surfaceVarRe =
      /(--[a-z0-9_-]*(?:l0|l1|l2|deck|chassis|well|dimple|surface|bg|cutout|groove-lip)[a-z0-9_-]*)\s*:\s*([^;]+);/gi

    for (const selector of lightSelectors) {
      const blocks = findNonEmptyBlocksForSelector(cssCode, selector)
      assert.ok(
        blocks.length > 0,
        `unified-flow-stage.css must define non-empty light-theme block for "${selector}"`
      )
      const combined = blocks.map((b) => b.body).join('\n')
      let match: RegExpExecArray | null
      let surfaceCount = 0
      surfaceVarRe.lastIndex = 0
      while ((match = surfaceVarRe.exec(combined)) !== null) {
        const varName = match[1]
        const varVal = match[2]
        // Skip foreground/accent/border tokens
        if (/(?:fg|text|ink|muted|border|shadow|accent)/i.test(varName)) continue
        const hexes = varVal.match(/#[0-9a-f]{3,6}\b/gi) ?? []
        for (const hex of hexes) {
          const lum = hexRelativeLuminance(hex)
          if (lum !== null) {
            surfaceCount += 1
            assert.ok(
              lum >= 0.55,
              `Light theme "${selector}" surface token ${varName} contains dark block color ${hex} (luminance=${lum.toFixed(2)})`
            )
          }
        }
      }
      assert.ok(
        surfaceCount > 0,
        `Light theme "${selector}" must explicitly declare light surface hex variables (zero dark-theme fallback)`
      )
    }

    // 2. CVD high contrast (#000 / #000000) + stroke-dasharray non-color encoding
    const cvdBlocks = findNonEmptyBlocksForSelector(cssCode, '[data-bf-theme="cvd"]')
    assert.ok(cvdBlocks.length > 0, 'unified-flow-stage.css must define [data-bf-theme="cvd"] rules')
    const cvdCombined = cvdBlocks.map((b) => b.body).join('\n')
    assert.ok(
      /#000(?:000)?\b|rgb\(\s*0\s*,\s*0\s*,\s*0\s*\)/i.test(cvdCombined),
      'CVD theme block must include #000 / #000000 high-contrast rules'
    )
    assert.ok(
      /stroke-dasharray/i.test(cssCode) || /stroke-dasharray/i.test(tsCode),
      'CVD non-color encoding must include SVG stroke-dasharray in CSS or TS'
    )

    // 3. @container (max-width: 619px) narrow sidebar CSS rule
    const containerBlocks = parseTopLevelAndNestedCssBlocks(cssCode).filter(
      (b) =>
        /^@container\b/i.test(b.header) &&
        /\(\s*max-width\s*:\s*619px\s*\)/i.test(b.header) &&
        b.body.replace(/\s+/g, '').length > 0
    )
    assert.ok(
      containerBlocks.length > 0,
      'unified-flow-stage.css must define a non-empty @container (max-width: 619px) rule'
    )

    // 4. Runtime check at 340px narrow width
    const narrowBots = [
      makeBot({
        id: 'bot-n-ny',
        name: 'NarrowNY',
        state: 'needs_you',
        needsYouItems: [makeNeedsYouItem({ uid: 'u-n-1', number: 601, title: 'Narrow gate' })]
      }),
      makeBot({ id: 'bot-n-run', name: 'NarrowRun', state: 'running' }),
      makeBot({ id: 'bot-n-idle', name: 'NarrowIdle', state: 'idle' })
    ]
    const harness = await mountBotFleetApp({
      snapshot: makeSnapshot({ bots: narrowBots }),
      width: 340,
      height: 640
    })

    try {
      const narrowBar = harness.root.querySelector('[data-flow-narrow="1"]')
      assert.ok(narrowBar, 'At 340px width, stage must render narrow flow container [data-flow-narrow="1"]')
      const narrowRunPill = narrowBar.querySelector('[data-flow-station="running"]')
      assert.ok(narrowRunPill, 'Narrow flow bar must expose clickable [data-flow-station="running"]')
      narrowRunPill.dispatchClick(harness.docListeners)
      await sleep(20)
      assert.ok(
        harness.root.querySelector('[data-flow-list-bar="1"] [data-flow-scope-clear="1"]'),
        'Clicking a narrow flow pill at 340px must filter bottom list and show clear button'
      )
    } finally {
      harness.cleanup()
    }
  })

  it('5.3 verifies 11-locale 100% key parity and non-empty localized unified flow labels across all 11 locales', async () => {
    assert.equal(SUPPORTED_LOCALES.length, 11)
    const enKeys = Object.keys(MESSAGES.en).sort()

    for (const locale of SUPPORTED_LOCALES) {
      const bundle = MESSAGES[locale]
      assert.deepEqual(
        Object.keys(bundle).sort(),
        enKeys,
        `11-locale key parity mismatch between en and ${locale}`
      )
      for (const key of enKeys) {
        const val = (bundle as unknown as Record<string, unknown>)[key]
        if (typeof val === 'string') {
          assert.ok(val.trim().length > 0, `Empty i18n string for ${locale}.${key}`)
        } else if (typeof val === 'function') {
          const rendered = (val as (...args: unknown[]) => string)('Sample', 2)
          assert.equal(typeof rendered, 'string')
          assert.ok(rendered.trim().length > 0, `Empty formatted i18n string for ${locale}.${key}`)
        }
      }
    }

    // Verify rendered unified flow UI across all 11 locales has non-empty station & splitter labels
    const bots = [
      makeBot({ id: 'bot-i18n-run', name: 'LocaleRun', state: 'running' }),
      makeBot({ id: 'bot-i18n-idle', name: 'LocaleIdle', state: 'idle' })
    ]
    for (const locale of SUPPORTED_LOCALES) {
      const harness = await mountBotFleetApp({
        snapshot: makeSnapshot({ bots }),
        width: 960,
        locale
      })
      try {
        const stage = harness.root.querySelector('[data-unified-flow-stage="1"]')
        assert.ok(stage, `[${locale}] Expected [data-unified-flow-stage="1"]`)
        const splitter = stage.querySelector('[data-flow-splitter="1"]')
        assert.ok(splitter, `[${locale}] Expected [data-flow-splitter="1"]`)
        assert.ok(
          (splitter.getAttribute('aria-label') ?? '').trim().length > 0,
          `[${locale}] [data-flow-splitter="1"] must have non-empty localized aria-label`
        )
        for (const st of ['planned', 'running', 'done', 'idle'] as const) {
          const el = stage.querySelector(`[data-flow-row="main"] [data-flow-station="${st}"]`)
          assert.ok(el, `[${locale}] Missing Row 1 station "${st}"`)
          assert.ok(
            el.textContent.trim().length > 0,
            `[${locale}] Station "${st}" must render non-empty localized text`
          )
        }
      } finally {
        harness.cleanup()
      }
    }
  })
})
