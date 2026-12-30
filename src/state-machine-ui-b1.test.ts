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
  type FleetNeedsYouItem,
  type FleetRecentCompletion,
  type FleetReplyNeedsYouInput,
  type FleetReplyNeedsYouResponse,
  type FleetSnapshot,
  type FleetViewMode,
  type FleetWorkerNode
} from './protocol.ts'

// ============================================================================
// B1 Locked Red-Phase Acceptance Tests — Item 1174 State Machine View (UI)
// Scope:
//   1. Topbar 3-Button Hard Line & 5-View Quick-Pick Popover (app.ts)
//   2. Hidden Receipt Dock in `state` View (`is-state-view`)
//   3. 7 Real State Sockets & `1 Bot = 1 Token` Invariant
//   4. 30-Bot Overflow Cap (`<= 8` direct tokens + clickable `+10`)
//   5. On-Demand Single-Layer Drawer (`[data-sm-sheet]` + inline NeedsYouReplyPanel)
//   6. Optimistic Reply (`dispatched_waiting` + `[data-sm-transit-orb]`) &
//      Cold-Start Honesty (`[data-sm-whisper]`, 0 dwell fabrication, `just_finished` countdown)
//   7. Static Craft / 5-Theme / Performance / Security / 11-Locale i18n Red Lines
// ============================================================================

const SRC_DIR = path.dirname(new URL(import.meta.url).pathname)
const PANEL_DIR = path.join(SRC_DIR, 'panel')
const STATE_MACHINE_STAGE_FILE = path.join(PANEL_DIR, 'state-machine-stage.ts')
const STATE_MACHINE_STAGE_CSS_FILE = path.join(PANEL_DIR, 'state-machine-stage.css')

const BASE_NOW = 1_769_200_000_000

const EXPECTED_VIEW_MODES_5 = ['deck', 'office', 'gantry', 'kanban', 'state'] as const

const EXPECTED_STATE_NODE_IDS = [
  'needs_you',
  'error',
  'running',
  'waiting',
  'just_finished',
  'planned',
  'idle'
] as const

const FORBIDDEN_STATE_NODE_IDS = ['blocked', 'resuming', 'paused'] as const

type StateExtendedViewMode = FleetViewMode | 'state'

interface SnapshotWithStateView extends Omit<FleetSnapshot, 'viewMode'> {
  viewMode: StateExtendedViewMode
}

interface StateHistoryResponse {
  transitions: Array<{
    id: string
    botId: string
    botName: string
    from: string
    to: string
    at: number
  }>
  observedStateSinceByBotId: Record<string, number>
  trackingSinceAt: number
  capped: boolean
}

// ============================================================================
// Pure String & CSS Parsing Helpers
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
// Minimal Deterministic FakeDOM Harness (with Runtime XSS Traps)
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
  scrollHeight = 640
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
// Factories (Non-Default, Distinct Values)
// ============================================================================

function makeGroup(overrides: Partial<FleetGroup> & { id: string; name: string }): FleetGroup {
  return {
    order: 1,
    isCustom: true,
    ...overrides
  }
}

function makeWorker(overrides: Partial<FleetWorkerNode> = {}): FleetWorkerNode {
  return {
    id: overrides.id ?? 'wk-sm-101',
    workspaceListId: overrides.workspaceListId ?? 'ws-wk-sm-101',
    worktreeId: overrides.worktreeId ?? 'wt-wk-sm-101',
    path: overrides.path ?? '/work/repo/feat-sm',
    name: overrides.name ?? 'worker-sm',
    repo: overrides.repo ?? 'orca-bot-fleet',
    branch: overrides.branch ?? 'feat/state-machine-view',
    agent: overrides.agent ?? 'codex',
    state: overrides.state ?? 'working',
    taskTitle: overrides.taskTitle ?? 'Run state machine check',
    terminalId: overrides.terminalId ?? null,
    dispatchId: overrides.dispatchId ?? 'ctx_sm_101',
    taskId: overrides.taskId ?? 'task_sm_101',
    originChatId: overrides.originChatId ?? null,
    prLink: overrides.prLink ?? null,
    lastActivityAt: overrides.lastActivityAt ?? BASE_NOW - 10_000
  }
}

function makeNeedsYouItem(
  overrides: Partial<FleetNeedsYouItem> & { uid: string; number: number; title: string }
): FleetNeedsYouItem {
  return {
    question: overrides.question ?? 'Approve deployment?',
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
    avatarColor: overrides.avatarColor ?? '#38bdf8',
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
    waitingLabel: overrides.waitingLabel ?? (overrides.state === 'waiting' ? 'Awaiting review' : null),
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

function makeSnapshot(params: {
  groups?: FleetGroup[]
  bots: FleetBotNode[]
  viewMode: StateExtendedViewMode
  recentCompletions?: FleetRecentCompletion[]
  seq?: number
}): SnapshotWithStateView {
  return {
    seq: params.seq ?? 1,
    generatedAt: BASE_NOW,
    groups: params.groups ?? [makeGroup({ id: 'grp-fleet', name: 'Fleet Core', order: 0 })],
    bots: params.bots,
    recentCompletions: params.recentCompletions ?? [],
    summary: computeSummary(params.bots),
    autoBannerVisible: false,
    expandedGroupId: null,
    ownerAvatarDataUrl: null,
    theme: 'follow',
    viewMode: params.viewMode,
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
    version: 3,
    askEventId: `ask-${params.itemNumber}`,
    mode: 'structured',
    title: params.title ?? `Decision #${params.itemNumber}`,
    context: 'Confirm next step for state machine stage',
    questions: [
      {
        prompt: 'Select action',
        multi: false,
        recommended: 0,
        options: [
          { label: 'Proceed now', detail: 'Continue execution immediately' },
          { label: 'Defer', detail: 'Pause until next cycle' }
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
  docListeners: Map<string, Array<(ev: unknown) => void>>
  requests: Array<{ method: string; input: unknown }>
  botDetailRequests: string[]
  replyRequests: FleetReplyNeedsYouInput[]
  dispatchDocKeyDown: (key: string) => void
  cleanup: () => void
}

async function mountBotFleetApp(options: {
  snapshot: SnapshotWithStateView
  width?: number
  height?: number
  locale?: LocaleCode
  stateHistory?: StateHistoryResponse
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

  const width = options.width ?? 820
  const height = options.height ?? 720
  let currentSnap = structuredClone(options.snapshot)

  const docListeners = new Map<string, Array<(ev: unknown) => void>>()
  const winListeners = new Map<string, Array<(ev: unknown) => void>>()
  const requests: Array<{ method: string; input: unknown }> = []
  const botDetailRequests: string[] = []
  const replyRequests: FleetReplyNeedsYouInput[] = []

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

  const defaultStateHistory: StateHistoryResponse = options.stateHistory ?? {
    transitions: [],
    observedStateSinceByBotId: {},
    trackingSinceAt: BASE_NOW,
    capped: false
  }

  g.orca = {
    locale: options.locale ?? 'en',
    on() {},
    shell: { openExternal: async () => {} },
    plugin: {
      on() {},
      request: async (method: string, input?: unknown) => {
        requests.push({ method, input })
        if (method === 'fleet.connect' || method === 'fleet.snapshot') {
          return structuredClone(currentSnap)
        }
        if (method === 'fleet.ping') {
          return { ok: true, activePanels: 1 }
        }
        if (method === 'fleet.setViewMode') {
          const requested = (input as { viewMode?: string } | undefined)?.viewMode
          const nextMode: StateExtendedViewMode =
            requested === 'office' ||
            requested === 'gantry' ||
            requested === 'kanban' ||
            requested === 'state'
              ? requested
              : 'deck'
          currentSnap = { ...currentSnap, viewMode: nextMode }
          return { ok: true, viewMode: nextMode }
        }
        if (method === 'fleet.stateHistory') {
          return structuredClone(defaultStateHistory)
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
        if (method === 'fleet.kanbanData') {
          return {
            generatedAt: BASE_NOW,
            seq: currentSnap.seq,
            bots: {},
            automations: [],
            automationsStatus: 'empty'
          }
        }
        if (method === 'fleet.avatar') {
          const botId = (input as { botId: string }).botId
          return {
            botId,
            avatarKey: null,
            dataUrl: null,
            kind: 'initial',
            initials: 'B',
            bgColor: '#38bdf8'
          }
        }
        return { ok: true }
      }
    }
  }

  const app = new BotFleetApp(root as unknown as HTMLElement)
  app.init()
  await sleep(30)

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
    docListeners,
    requests,
    botDetailRequests,
    replyRequests,
    dispatchDocKeyDown: (key: string) => {
      const ev = {
        type: 'keydown',
        key,
        target: bodyEl,
        preventDefault() {},
        stopPropagation() {}
      }
      for (const fn of [...(docListeners.get('keydown') ?? [])]) {
        fn(ev)
      }
    },
    cleanup
  }
}

// ============================================================================
// Stage Query Helpers (Contract-Based, Zero Private Class Assumptions)
// ============================================================================

function findOpenViewPopover(root: FakeElement): FakeElement | null {
  const menus = root.querySelectorAll('[role="menu"]')
  for (const menu of menus) {
    if (menu.classList.contains('bf-more-menu')) continue
    if (menu.querySelectorAll('[role="menuitemradio"]').length > 0) {
      return menu
    }
  }
  return null
}

function socketContainsBot(socket: FakeElement, bot: FleetBotNode): boolean {
  const walk = (node: FakeElement): boolean => {
    if (node.hasAttribute('data-sm-overflow')) return false
    for (const [k, v] of node.attrs.entries()) {
      if (v === bot.id || v.includes(bot.name)) return true
      if ((k === 'aria-label' || k === 'title') && v.includes(bot.name)) return true
    }
    if (node.title.includes(bot.name)) return true
    if (node.children.length === 0 && node.textContent.includes(bot.name)) return true
    return node.children.some((ch) => walk(ch))
  }
  return walk(socket)
}

function readSocketDisplayedCount(socket: FakeElement): number {
  const directAttr = socket.getAttribute('data-sm-count')
  if (directAttr !== null && /^\d+$/.test(directAttr.trim())) {
    return Number.parseInt(directAttr.trim(), 10)
  }
  const countEl = socket.querySelector('[data-sm-count]')
  if (countEl && /^\d+$/.test(countEl.textContent.trim())) {
    return Number.parseInt(countEl.textContent.trim(), 10)
  }
  // Fallback: locate pure integer count badge inside socket header (excluding overflow +N & bot tokens)
  const queue: FakeElement[] = [...socket.children]
  while (queue.length > 0) {
    const cur = queue.shift()!
    if (cur.hasAttribute('data-sm-overflow')) continue
    if (cur.children.length === 0) {
      const txt = cur.textContent.trim()
      if (/^\d+$/.test(txt)) {
        return Number.parseInt(txt, 10)
      }
    } else {
      queue.push(...cur.children)
    }
  }
  assert.fail(
    `Could not read displayed numeric count from [data-sm-state="${socket.getAttribute('data-sm-state')}"]`
  )
}

function isSheetExpanded(root: FakeElement): boolean {
  const sheet = root.querySelector('[data-sm-sheet]')
  if (!sheet) return false
  if (sheet.hidden) return false
  if (sheet.getAttribute('aria-hidden') === 'true') return false
  const sheetVal = sheet.getAttribute('data-sm-sheet')
  if (sheetVal === 'closed' || sheetVal === 'collapsed' || sheetVal === 'false') return false
  if (sheet.getAttribute('data-open') === 'false' || sheet.getAttribute('data-sm-open') === 'false') {
    return false
  }
  if (sheet.classList.contains('is-collapsed') || sheet.classList.contains('is-hidden')) {
    return false
  }
  return sheet.children.length > 0 || sheet.textContent.trim().length > 0
}

function findSheetCloseButton(sheet: FakeElement): FakeElement | null {
  const explicit = sheet.querySelector('[data-sm-sheet-close], [data-sm-close]')
  if (explicit) return explicit
  const buttons = sheet.querySelectorAll('button')
  for (const btn of buttons) {
    if (btn.closest('[data-ny-reply-panel]')) continue
    const label = `${btn.getAttribute('aria-label') ?? ''} ${btn.title} ${btn.textContent}`.trim()
    if (/^(?:×|✕|x)$/i.test(btn.textContent.trim()) || /close|關閉|关闭|collapse/i.test(label)) {
      return btn
    }
  }
  return null
}

function findSheetOpenDetailButton(sheet: FakeElement): FakeElement | null {
  const explicit = sheet.querySelector('[data-sm-open-detail], [data-open-bot-detail]')
  if (explicit) return explicit
  for (const btn of sheet.querySelectorAll('button')) {
    if (btn.textContent.includes('❐')) return btn
  }
  return null
}

function findStageBlankSurface(root: FakeElement): FakeElement {
  const stageSlot = root.querySelector('[data-fleet-slot="stage"]')
  assert.ok(stageSlot, 'Expected [data-fleet-slot="stage"] host')
  const stageRoot =
    stageSlot.querySelector('[data-sm-stage]') ??
    stageSlot.children.find((ch) => !ch.hidden && ch.querySelector('[data-sm-state]') !== null) ??
    stageSlot
  return stageRoot
}

// ============================================================================
// Section 1: Topbar 3-Button Hard Line & 5-View Quick-Pick Popover
// ============================================================================

describe('1. Topbar 3-button hard line & 5-view quick-pick popover (app.ts)', () => {
  it('1.1 keeps strictly 3 icon buttons in .bf-topbar-right and 0 tablist/radiogroup in .bf-topbar', async () => {
    const bot = makeBot({ id: 'bot-tb-1', name: 'Topbar Bot', state: 'running' })
    const harness = await mountBotFleetApp({
      snapshot: makeSnapshot({ bots: [bot], viewMode: 'deck' }),
      width: 340
    })

    try {
      const topbar = harness.root.querySelector('.bf-topbar')
      const topbarRight = harness.root.querySelector('.bf-topbar-right')
      assert.ok(topbar && topbarRight, 'Expected .bf-topbar and .bf-topbar-right')

      const toggleBtn = topbarRight.querySelector('[data-view-mode-toggle="1"]')
      const searchBtn = topbarRight.querySelector('[data-search-toggle="1"]')
      const moreBtn = topbarRight.querySelector('[data-more-menu="1"]')
      assert.ok(toggleBtn && searchBtn && moreBtn, 'Expected [ViewToggle], [Search], [⋯] buttons')
      assert.equal(
        topbarRight.children.length,
        3,
        '.bf-topbar-right must strictly keep 3 icon buttons'
      )
      assert.equal(
        topbar.querySelectorAll('[role="tablist"], [role="radiogroup"], [role="tab"], [role="radio"]').length,
        0,
        '.bf-topbar must contain 0 tablist/radiogroup/tab/radio elements'
      )
    } finally {
      harness.cleanup()
    }
  })

  it('1.2 opens 5-view role="menu" popover on [ViewToggle] click and switches directly to "state" in 1 click', async () => {
    const bot = makeBot({ id: 'bot-pop-1', name: 'Popover Bot', state: 'running' })
    const harness = await mountBotFleetApp({
      snapshot: makeSnapshot({ bots: [bot], viewMode: 'deck' }),
      width: 480
    })

    try {
      harness.requests.length = 0
      const toggleBtn = harness.root.querySelector('[data-view-mode-toggle="1"]')
      assert.ok(toggleBtn, 'Expected [data-view-mode-toggle="1"]')
      toggleBtn.dispatchClick(harness.docListeners)
      await sleep(25)

      // Clicking [ViewToggle] must open the popover, NOT cycle views directly
      assert.equal(
        harness.requests.filter((r) => r.method === 'fleet.setViewMode').length,
        0,
        'Clicking [ViewToggle] must open the 5-view popover without directly cycling views'
      )

      const viewMenu = findOpenViewPopover(harness.root)
      assert.ok(viewMenu, 'Clicking [ViewToggle] must open a role="menu" 5-view popover')

      const radios = viewMenu.querySelectorAll('[role="menuitemradio"]')
      assert.equal(radios.length, 5, '5-view popover must contain strictly 5 role="menuitemradio" buttons')

      for (const mode of EXPECTED_VIEW_MODES_5) {
        const radio = viewMenu.querySelector(`[data-view-mode-option="${mode}"]`)
        assert.ok(radio, `5-view popover must contain [data-view-mode-option="${mode}"]`)
        assert.equal(radio.getAttribute('role'), 'menuitemradio')
        assert.equal(
          radio.getAttribute('aria-checked'),
          mode === 'deck' ? 'true' : 'false',
          `aria-checked must be true ONLY on active view ("deck"), got ${radio.getAttribute('aria-checked')} for "${mode}"`
        )
      }

      // 1-click direct switch to "state"
      const stateRadio = viewMenu.querySelector('[data-view-mode-option="state"]')!
      stateRadio.dispatchClick(harness.docListeners)
      await sleep(30)

      const setModeCalls = harness.requests.filter((r) => r.method === 'fleet.setViewMode')
      assert.equal(setModeCalls.length, 1, 'Selecting "state" must invoke fleet.setViewMode exactly once (no intermediate views)')
      assert.equal(
        (setModeCalls[0].input as { viewMode?: string })?.viewMode,
        'state',
        'Selecting "state" must switch directly to "state"'
      )
      assert.equal(
        findOpenViewPopover(harness.root),
        null,
        '5-view popover must close after selecting a view'
      )
    } finally {
      harness.cleanup()
    }
  })

  it('1.3 keeps 5-view popover and More menu mutually exclusive, closes on Escape without switching, and syncs More menu to 5 views', async () => {
    const bot = makeBot({ id: 'bot-excl-1', name: 'Mutex Bot', state: 'running' })
    const harness = await mountBotFleetApp({
      snapshot: makeSnapshot({ bots: [bot], viewMode: 'state' }),
      width: 480
    })

    try {
      // Open ⋯ More menu -> verify all 5 views synced with "state" checked
      harness.root.querySelector('[data-more-menu="1"]')?.dispatchClick(harness.docListeners)
      const moreMenu = harness.root.querySelector('.bf-more-menu')
      assert.ok(moreMenu, 'Expected .bf-more-menu to open')
      const moreRadios = moreMenu.querySelectorAll('[data-view-mode-option]')
      assert.equal(moreRadios.length, 5, 'More menu view list must stay in sync with all 5 views')
      for (const mode of EXPECTED_VIEW_MODES_5) {
        const opt = moreMenu.querySelector(`[data-view-mode-option="${mode}"]`)
        assert.ok(opt, `More menu must include [data-view-mode-option="${mode}"]`)
        assert.equal(opt.getAttribute('aria-checked'), mode === 'state' ? 'true' : 'false')
      }

      // Opening [ViewToggle] while ⋯ More menu is open must close ⋯ More menu (single popover)
      harness.root.querySelector('[data-view-mode-toggle="1"]')?.dispatchClick(harness.docListeners)
      assert.equal(
        harness.root.querySelector('.bf-more-menu'),
        null,
        'Opening 5-view popover must close open ⋯ More menu'
      )
      assert.ok(findOpenViewPopover(harness.root), '5-view popover must be open')
      assert.equal(
        harness.root.querySelectorAll('[role="menu"]').length,
        1,
        'Only 1 popover menu may be open at a time'
      )

      // Opening ⋯ More menu while 5-view popover is open must close 5-view popover
      harness.root.querySelector('[data-more-menu="1"]')?.dispatchClick(harness.docListeners)
      assert.equal(
        findOpenViewPopover(harness.root),
        null,
        'Opening ⋯ More menu must close open 5-view popover'
      )
      assert.ok(harness.root.querySelector('.bf-more-menu'), '⋯ More menu must be open')

      // Re-open 5-view popover, then press Escape -> closes popover without changing active view
      harness.root.querySelector('[data-view-mode-toggle="1"]')?.dispatchClick(harness.docListeners)
      assert.ok(findOpenViewPopover(harness.root), '5-view popover must reopen')
      harness.requests.length = 0
      harness.dispatchDocKeyDown('Escape')
      await sleep(20)

      assert.equal(findOpenViewPopover(harness.root), null, 'Pressing Escape must close the 5-view popover')
      assert.equal(
        harness.requests.filter((r) => r.method === 'fleet.setViewMode').length,
        0,
        'Pressing Escape must not change active viewMode'
      )
      assert.equal(harness.root.classList.contains('is-state-view'), true)
    } finally {
      harness.cleanup()
    }
  })
})

// ============================================================================
// Section 2: Hidden Receipt Dock in `state` View
// ============================================================================

describe('2. Hidden Receipt Dock in state view', () => {
  it('2.1 adds is-state-view on root and hides the bottom Receipt Dock in state view', async () => {
    const bot = makeBot({ id: 'bot-rcpt-1', name: 'Receipt Bot', state: 'idle' })
    const unreadCompletion: FleetRecentCompletion = {
      id: 'comp-1',
      botId: 'bot-rcpt-1',
      botName: 'Receipt Bot',
      groupId: 'grp-fleet',
      completedAt: BASE_NOW - 10_000,
      summary: 'Finished nightly build',
      chatId: 'chat-comp-1',
      prLink: null,
      branch: 'main',
      outcome: 'success',
      readAt: null
    }

    const harness = await mountBotFleetApp({
      snapshot: makeSnapshot({
        bots: [bot],
        viewMode: 'deck',
        recentCompletions: [unreadCompletion]
      }),
      width: 680
    })

    try {
      // Baseline: Receipt Dock is visible in deck view
      assert.equal(harness.root.classList.contains('has-receipt-dock'), true)
      assert.ok(harness.root.querySelector('[data-receipt-dock="1"]'))

      // Switch to state view via 5-view popover
      harness.root.querySelector('[data-view-mode-toggle="1"]')?.dispatchClick(harness.docListeners)
      await sleep(25)
      const viewMenu = findOpenViewPopover(harness.root)
      assert.ok(viewMenu, 'Expected 5-view popover')
      viewMenu.querySelector('[data-view-mode-option="state"]')?.dispatchClick(harness.docListeners)
      await sleep(30)

      assert.equal(
        harness.root.classList.contains('is-state-view'),
        true,
        'Switching to state view must add is-state-view to panel root'
      )
      assert.equal(
        harness.root.classList.contains('has-receipt-dock'),
        false,
        'state view must not set has-receipt-dock'
      )
      assert.equal(
        harness.root.querySelector('[data-receipt-dock="1"]'),
        null,
        'state view must hide bottom Receipt Dock'
      )
      assert.equal(
        harness.root.querySelector('.bf-receipt-zone'),
        null,
        'state view must not mount .bf-receipt-zone over Standby recess'
      )
    } finally {
      harness.cleanup()
    }
  })
})

// ============================================================================
// Section 3: 7 Real State Sockets & `1 Bot = 1 Token` Invariant
// ============================================================================

describe('3. 7 real state sockets & 1 Bot = 1 Token invariant', () => {
  it('3.1 renders strictly 7 [data-sm-state] nodes, sums counts === totalBots, maps running_needs_you & paused strictly to needs_you', async () => {
    const nyBot = makeBot({
      id: 'bot-s-ny',
      name: 'AlphaNeedsYou',
      state: 'needs_you',
      needsYouItems: [makeNeedsYouItem({ uid: 'u-ny', number: 11, title: 'Approve PR' })]
    })
    const rnyBot = makeBot({
      id: 'bot-s-rny',
      name: 'BetaRunNY',
      state: 'running_needs_you',
      needsYouItems: [makeNeedsYouItem({ uid: 'u-rny', number: 12, title: 'Confirm branch' })],
      workers: [makeWorker({ id: 'wk-rny-1' })]
    })
    const pausedNyBot = makeBot({
      id: 'bot-s-paused-ny',
      name: 'GammaPausedNY',
      state: 'needs_you',
      paused: true,
      needsYouItems: [makeNeedsYouItem({ uid: 'u-pny', number: 13, title: 'Paused gate' })]
    })
    const errBot = makeBot({ id: 'bot-s-err', name: 'DeltaError', state: 'error' })
    const runBot = makeBot({
      id: 'bot-s-run',
      name: 'EpsilonRun',
      state: 'running',
      workers: [makeWorker({ id: 'wk-run-1' })]
    })
    const waitBot = makeBot({ id: 'bot-s-wait', name: 'ZetaWait', state: 'waiting' })
    const doneBot = makeBot({
      id: 'bot-s-done',
      name: 'EtaDone',
      state: 'just_finished',
      justFinishedAt: Date.now() - 8_000
    })
    const planBot = makeBot({ id: 'bot-s-plan', name: 'ThetaPlan', state: 'planned', plannedCount: 2 })
    const idleBot = makeBot({ id: 'bot-s-idle', name: 'IotaIdle', state: 'idle' })

    const bots = [nyBot, rnyBot, pausedNyBot, errBot, runBot, waitBot, doneBot, planBot, idleBot]
    const snap = makeSnapshot({ bots, viewMode: 'state' })

    const harness = await mountBotFleetApp({ snapshot: snap, width: 820 })

    try {
      const sockets = harness.root.querySelectorAll('[data-sm-state]')
      assert.equal(sockets.length, 7, 'State machine stage must render strictly 7 [data-sm-state] sockets')

      const renderedStates = sockets.map((s) => s.getAttribute('data-sm-state'))
      assert.deepEqual(
        [...renderedStates].sort(),
        [...EXPECTED_STATE_NODE_IDS].sort(),
        'Rendered [data-sm-state] nodes must match the exact 7 real states'
      )
      for (const forbidden of FORBIDDEN_STATE_NODE_IDS) {
        assert.equal(
          harness.root.querySelector(`[data-sm-state="${forbidden}"]`),
          null,
          `Must render 0 [data-sm-state="${forbidden}"] nodes`
        )
      }

      // Sum of displayed socket counts === snap.summary.totalBots (9)
      const countSum = sockets.reduce((acc, sock) => acc + readSocketDisplayedCount(sock), 0)
      assert.equal(
        countSum,
        snap.summary.totalBots,
        `Sum of displayed counts across 7 sockets (${countSum}) must equal snap.summary.totalBots (${snap.summary.totalBots})`
      )

      const needsYouSocket = harness.root.querySelector('[data-sm-state="needs_you"]')!
      const runningSocket = harness.root.querySelector('[data-sm-state="running"]')!
      const idleSocket = harness.root.querySelector('[data-sm-state="idle"]')!

      // running_needs_you bot appears ONLY in needs_you with [data-sm-running-needs-you="true"], NOT in running
      const rnyBadges = needsYouSocket.querySelectorAll('[data-sm-running-needs-you="true"]')
      assert.equal(
        rnyBadges.length,
        1,
        'running_needs_you bot must render inside [data-sm-state="needs_you"] with [data-sm-running-needs-you="true"]'
      )
      assert.equal(
        runningSocket.querySelectorAll('[data-sm-running-needs-you="true"]').length,
        0,
        'running_needs_you bot must NOT appear in [data-sm-state="running"]'
      )
      assert.equal(
        socketContainsBot(runningSocket, rnyBot),
        false,
        'BetaRunNY (running_needs_you) must NOT be duplicated into [data-sm-state="running"]'
      )

      // paused: true + needs_you stays in needs_you with [data-sm-paused="true"], NOT in idle
      const pausedBadges = needsYouSocket.querySelectorAll('[data-sm-paused="true"]')
      assert.equal(
        pausedBadges.length,
        1,
        'Paused needs_you bot must stay in [data-sm-state="needs_you"] with [data-sm-paused="true"]'
      )
      assert.equal(
        idleSocket.querySelectorAll('[data-sm-paused="true"]').length,
        0,
        'Paused needs_you bot must NOT be moved to [data-sm-state="idle"]'
      )
      assert.equal(
        socketContainsBot(idleSocket, pausedNyBot),
        false,
        'GammaPausedNY must NOT appear in [data-sm-state="idle"]'
      )
    } finally {
      harness.cleanup()
    }
  })
})

// ============================================================================
// Section 4: 30-Bot Overflow Cap
// ============================================================================

describe('4. 30-Bot overflow cap in idle socket', () => {
  it('4.1 caps direct idle tokens at <= 8, renders clickable [data-sm-overflow] showing +10, expands on click, and totals 30 bots', async () => {
    const idleBots: FleetBotNode[] = Array.from({ length: 18 }, (_, i) =>
      makeBot({
        id: `bot-idle-${String(i + 1).padStart(2, '0')}`,
        name: `IdleUnit-${String(i + 1).padStart(2, '0')}`,
        state: 'idle'
      })
    )
    const activeBots: FleetBotNode[] = [
      makeBot({
        id: 'bot-act-1',
        name: 'ActNY-01',
        state: 'needs_you',
        needsYouItems: [makeNeedsYouItem({ uid: 'u-a1', number: 21, title: 'Review A1' })]
      }),
      makeBot({
        id: 'bot-act-2',
        name: 'ActNY-02',
        state: 'needs_you',
        needsYouItems: [makeNeedsYouItem({ uid: 'u-a2', number: 22, title: 'Review A2' })]
      }),
      makeBot({ id: 'bot-act-3', name: 'ActErr-01', state: 'error' }),
      makeBot({ id: 'bot-act-4', name: 'ActRun-01', state: 'running' }),
      makeBot({ id: 'bot-act-5', name: 'ActRun-02', state: 'running' }),
      makeBot({ id: 'bot-act-6', name: 'ActRun-03', state: 'running' }),
      makeBot({ id: 'bot-act-7', name: 'ActWait-01', state: 'waiting' }),
      makeBot({ id: 'bot-act-8', name: 'ActWait-02', state: 'waiting' }),
      makeBot({
        id: 'bot-act-9',
        name: 'ActDone-01',
        state: 'just_finished',
        justFinishedAt: Date.now() - 5_000
      }),
      makeBot({
        id: 'bot-act-10',
        name: 'ActDone-02',
        state: 'just_finished',
        justFinishedAt: Date.now() - 9_000
      }),
      makeBot({ id: 'bot-act-11', name: 'ActPlan-01', state: 'planned' }),
      makeBot({ id: 'bot-act-12', name: 'ActPlan-02', state: 'planned' })
    ]

    const allBots = [...activeBots, ...idleBots]
    assert.equal(allBots.length, 30)
    const snap = makeSnapshot({ bots: allBots, viewMode: 'state' })

    const harness = await mountBotFleetApp({ snapshot: snap, width: 820 })

    try {
      const sockets = harness.root.querySelectorAll('[data-sm-state]')
      assert.equal(sockets.length, 7, 'State machine stage must render strictly 7 [data-sm-state] sockets')

      const countSum = sockets.reduce((acc, sock) => acc + readSocketDisplayedCount(sock), 0)
      assert.equal(countSum, 30, 'Total represented bots across all 7 sockets must equal 30')

      const idleSocket = harness.root.querySelector('[data-sm-state="idle"]')!
      assert.equal(readSocketDisplayedCount(idleSocket), 18, 'Idle socket count must show 18')

      const directlyVisibleIdleBefore = idleBots.filter((b) => socketContainsBot(idleSocket, b))
      assert.ok(
        directlyVisibleIdleBefore.length > 0 && directlyVisibleIdleBefore.length <= 8,
        `[data-sm-state="idle"] must render at most 8 direct bot tokens before expansion (got ${directlyVisibleIdleBefore.length})`
      )

      const overflowBtn = idleSocket.querySelector('[data-sm-overflow]')
      assert.ok(overflowBtn, 'Expected clickable [data-sm-overflow] inside [data-sm-state="idle"]')
      assert.ok(
        overflowBtn.textContent.includes('+10'),
        `[data-sm-overflow] must show "+10", got "${overflowBtn.textContent}"`
      )

      // Click [data-sm-overflow] -> must expand access to overflowed idle bots without error
      overflowBtn.dispatchClick(harness.docListeners)
      await sleep(25)

      const visibleIdleAcrossRootAfter = idleBots.filter((b) =>
        socketContainsBot(harness.root, b)
      )
      assert.ok(
        visibleIdleAcrossRootAfter.length > directlyVisibleIdleBefore.length ||
          overflowBtn.getAttribute('aria-expanded') === 'true' ||
          idleSocket.querySelector('[data-sm-overflow]') === null,
        'Clicking [data-sm-overflow] must reveal/expand access to overflowed idle bots'
      )
    } finally {
      harness.cleanup()
    }
  })
})

// ============================================================================
// Section 5: On-Demand Single-Layer Drawer (`[data-sm-sheet]`)
// ============================================================================

describe('5. On-demand single-layer drawer ([data-sm-sheet])', () => {
  it('5.1 auto-opens [data-sm-sheet] when >= 1 needs_you bot exists and mounts single-layer NeedsYouReplyPanel inline (surface="state")', async () => {
    const botNy = makeBot({
      id: 'bot-sheet-ny',
      name: 'Release Approver',
      state: 'needs_you',
      needsYouItems: [
        makeNeedsYouItem({
          uid: 'u-sheet-42',
          number: 42,
          title: 'Approve production deploy',
          question: 'Deploy v0.13 now?'
        })
      ]
    })
    const botRun = makeBot({ id: 'bot-sheet-run', name: 'Build Runner', state: 'running' })

    const harness = await mountBotFleetApp({
      snapshot: makeSnapshot({ bots: [botNy, botRun], viewMode: 'state' }),
      width: 820
    })

    try {
      const ready = await waitForCondition(
        () => harness.root.querySelector('[data-sm-sheet] [data-ny-reply-panel="42"]') !== null
      )
      assert.ok(ready, 'Entering state view with needs_you bot must auto-open [data-sm-sheet] with inline NeedsYouReplyPanel')
      assert.equal(isSheetExpanded(harness.root), true, '[data-sm-sheet] must be expanded')

      const sheet = harness.root.querySelector('[data-sm-sheet]')!
      const replyPanels = sheet.querySelectorAll('[data-ny-reply-panel]')
      assert.equal(replyPanels.length, 1, 'Drawer must mount strictly 1 inline NeedsYouReplyPanel')
      const panel = replyPanels[0]
      assert.equal(panel.getAttribute('data-ny-reply-panel'), '42')
      assert.equal(
        panel.classList.contains('bf-ny-panel--state'),
        true,
        'Inline NeedsYouReplyPanel must use surface="state" (.bf-ny-panel--state)'
      )
      assert.equal(
        sheet.querySelectorAll('[data-sm-sheet]').length,
        0,
        'Single-layer drawer must not nest a duplicate [data-sm-sheet]'
      )
      assert.equal(
        sheet.querySelectorAll('.bf-card, .bf-detail-card').length,
        0,
        'Single-layer drawer must not wrap NeedsYouReplyPanel in a nested duplicate card wrapper'
      )
    } finally {
      harness.cleanup()
    }
  })

  it('5.2 keeps [data-sm-sheet] collapsed by default when 0 needs_you / running_needs_you bots exist', async () => {
    const bots = [
      makeBot({ id: 'bot-calm-run', name: 'Calm Runner', state: 'running' }),
      makeBot({ id: 'bot-calm-wait', name: 'Calm Waiter', state: 'waiting' }),
      makeBot({ id: 'bot-calm-idle', name: 'Calm Idle', state: 'idle' })
    ]

    const harness = await mountBotFleetApp({
      snapshot: makeSnapshot({ bots, viewMode: 'state' }),
      width: 820
    })

    try {
      assert.equal(
        harness.root.classList.contains('is-state-view'),
        true,
        'Must be rendered in state view before verifying collapsed drawer'
      )
      assert.equal(
        harness.root.querySelectorAll('[data-sm-state]').length,
        7,
        'State stage must render 7 [data-sm-state] sockets'
      )
      assert.equal(
        isSheetExpanded(harness.root),
        false,
        '[data-sm-sheet] must remain collapsed by default when 0 needs_you / running_needs_you bots exist'
      )
    } finally {
      harness.cleanup()
    }
  })

  it('5.3 collapses [data-sm-sheet] on drawer close button click and on blank stage click', async () => {
    const makeSheetSnap = () =>
      makeSnapshot({
        bots: [
          makeBot({
            id: 'bot-close-ny',
            name: 'Close Test Bot',
            state: 'needs_you',
            needsYouItems: [makeNeedsYouItem({ uid: 'u-close-51', number: 51, title: 'Close me' })]
          })
        ],
        viewMode: 'state'
      })

    // Part A: Close button collapses [data-sm-sheet]
    const hClose = await mountBotFleetApp({ snapshot: makeSheetSnap(), width: 820 })
    try {
      const opened = await waitForCondition(() => isSheetExpanded(hClose.root))
      assert.ok(opened, 'Expected [data-sm-sheet] to auto-open')

      const sheet = hClose.root.querySelector('[data-sm-sheet]')!
      const closeBtn = findSheetCloseButton(sheet)
      assert.ok(closeBtn, 'Expected a close button inside [data-sm-sheet]')
      closeBtn.dispatchClick(hClose.docListeners)
      await sleep(25)

      assert.equal(
        isSheetExpanded(hClose.root),
        false,
        'Clicking drawer close button must collapse [data-sm-sheet]'
      )
    } finally {
      hClose.cleanup()
    }

    // Part B: Clicking blank stage area collapses [data-sm-sheet]
    const hBlank = await mountBotFleetApp({ snapshot: makeSheetSnap(), width: 820 })
    try {
      const opened = await waitForCondition(() => isSheetExpanded(hBlank.root))
      assert.ok(opened, 'Expected [data-sm-sheet] to auto-open')

      const blankSurface = findStageBlankSurface(hBlank.root)
      blankSurface.dispatchClick(hBlank.docListeners)
      await sleep(25)

      assert.equal(
        isSheetExpanded(hBlank.root),
        false,
        'Clicking blank stage area must collapse [data-sm-sheet]'
      )
    } finally {
      hBlank.cleanup()
    }
  })

  it('5.4 opens CardDetailController (onOpenBotDetail) for the selected bot when clicking [❐] inside [data-sm-sheet]', async () => {
    const botNy = makeBot({
      id: 'bot-detail-ny',
      name: 'Detail Target Bot',
      state: 'needs_you',
      needsYouItems: [makeNeedsYouItem({ uid: 'u-det-61', number: 61, title: 'Inspect details' })]
    })

    const harness = await mountBotFleetApp({
      snapshot: makeSnapshot({ bots: [botNy], viewMode: 'state' }),
      width: 820
    })

    try {
      const opened = await waitForCondition(() => isSheetExpanded(harness.root))
      assert.ok(opened, 'Expected [data-sm-sheet] to auto-open')

      const sheet = harness.root.querySelector('[data-sm-sheet]')!
      const detailBtn = findSheetOpenDetailButton(sheet)
      assert.ok(detailBtn, 'Expected [❐] / open-detail button inside [data-sm-sheet]')
      detailBtn.dispatchClick(harness.docListeners)

      const detailOpened = await waitForCondition(
        () =>
          harness.botDetailRequests.includes('bot-detail-ny') &&
          harness.root.querySelector('.bf-detail-host [data-detail-tab="tasks"], .bf-detail-host .bf-detail-scrim') !== null
      )
      assert.ok(
        detailOpened,
        'Clicking [❐] inside [data-sm-sheet] must invoke onOpenBotDetail and open CardDetailController for bot-detail-ny'
      )
    } finally {
      harness.cleanup()
    }
  })
})

// ============================================================================
// Section 6: Optimistic Reply (`dispatched_waiting`) & Cold-Start Honesty
// ============================================================================

describe('6. Optimistic reply (dispatched_waiting) & cold-start honesty', () => {
  it('6.1 keeps bot token in needs_you and shows [data-sm-transit-orb] when nyReplyStore enters dispatched_waiting', async () => {
    const botNy = makeBot({
      id: 'bot-opt-ny',
      name: 'OptimisticGate',
      state: 'needs_you',
      needsYouItems: [
        makeNeedsYouItem({
          uid: 'u-opt-88',
          number: 88,
          title: 'Confirm schema migration',
          question: 'Run migration?'
        })
      ]
    })

    const harness = await mountBotFleetApp({
      snapshot: makeSnapshot({ bots: [botNy], viewMode: 'state' }),
      width: 820
    })

    try {
      const panelReady = await waitForCondition(
        () =>
          harness.root.querySelector(
            '[data-sm-sheet] [data-ny-reply-panel="88"] [data-ny-opt-q="0"][data-ny-opt-idx="0"]'
          ) !== null
      )
      assert.ok(panelReady, 'Expected ready inline NeedsYouReplyPanel for item #88')

      const panel = harness.root.querySelector('[data-sm-sheet] [data-ny-reply-panel="88"]')!
      panel.querySelector('[data-ny-opt-q="0"][data-ny-opt-idx="0"]')!.dispatchClick(harness.docListeners)
      await sleep(15)
      panel.querySelector('[data-ny-submit="1"]')!.dispatchClick(harness.docListeners)

      const dispatched = await waitForCondition(
        () =>
          harness.replyRequests.length === 1 &&
          harness.root.querySelector('[data-ny-phase="dispatched_waiting"]') !== null
      )
      assert.ok(dispatched, 'Submitting reply must transition nyReplyStore to dispatched_waiting')

      // Token must remain in [data-sm-state="needs_you"] (NOT prematurely moved to running)
      const nySocket = harness.root.querySelector('[data-sm-state="needs_you"]')!
      const runSocket = harness.root.querySelector('[data-sm-state="running"]')!
      assert.equal(
        socketContainsBot(nySocket, botNy),
        true,
        'Dispatched bot token must stay in [data-sm-state="needs_you"] until authoritative state updates'
      )
      assert.equal(
        socketContainsBot(runSocket, botNy),
        false,
        'Dispatched bot token must not prematurely relocate to [data-sm-state="running"]'
      )

      // Transit orb must be visible on stage
      const transitOrb = harness.root.querySelector('[data-sm-transit-orb]')
      assert.ok(
        transitOrb && !transitOrb.hidden,
        'Expected visible [data-sm-transit-orb] on stage while nyReplyStore is dispatched_waiting'
      )
    } finally {
      harness.cleanup()
    }
  })

  it('6.2 displays 0 in [data-sm-whisper] on cold start, emits 0 initial pulses, never fakes dwell from lastActivityAt, and shows just_finished countdown', async () => {
    const now = Date.now()
    const botNyCold = makeBot({
      id: 'bot-cold-ny',
      name: 'ColdUrgent',
      state: 'needs_you',
      lastActivityAt: now - 47 * 60_000,
      needsYouItems: [makeNeedsYouItem({ uid: 'u-cold-91', number: 91, title: 'Cold check' })]
    })
    const botRunCold = makeBot({
      id: 'bot-cold-run',
      name: 'ColdRunner',
      state: 'running',
      lastActivityAt: now - 53 * 60_000
    })
    const botJustDone = makeBot({
      id: 'bot-cold-jf',
      name: 'FreshFinish',
      state: 'just_finished',
      justFinishedAt: now - 12_000,
      lastActivityAt: now - 61 * 60_000
    })

    const harness = await mountBotFleetApp({
      snapshot: makeSnapshot({
        bots: [botNyCold, botRunCold, botJustDone],
        viewMode: 'state'
      }),
      width: 820,
      stateHistory: {
        transitions: [],
        observedStateSinceByBotId: {},
        trackingSinceAt: now,
        capped: false
      }
    })

    try {
      const whisper = harness.root.querySelector('[data-sm-whisper]')
      assert.ok(whisper, 'Expected [data-sm-whisper] footer/summary element on state stage')
      assert.match(
        whisper.textContent,
        /\b0\b|0/,
        `Cold-start [data-sm-whisper] must display 0 transitions, got "${whisper.textContent}"`
      )

      // 0 initial transition pulse elements
      assert.equal(
        harness.root.querySelectorAll('[data-sm-pulse], [data-sm-transition-pulse], [data-sm-transit-orb]').length,
        0,
        'Cold start must render 0 initial transition pulse or transit orb elements'
      )

      // Must NEVER display lastActivityAt offsets (47m / 53m / 61m) as state dwell duration
      const stageSlot = harness.root.querySelector('[data-fleet-slot="stage"]')!
      const stageText = stageSlot.textContent
      assert.equal(
        /\b47\s*(?:m|min|分)\b/i.test(stageText),
        false,
        `Stage/drawer must NEVER fabricate state dwell duration from lastActivityAt (found 47m in "${stageText}")`
      )
      assert.equal(
        /\b53\s*(?:m|min|分)\b/i.test(stageText),
        false,
        `Stage/drawer must NEVER fabricate state dwell duration from lastActivityAt (found 53m in "${stageText}")`
      )
      assert.equal(
        /\b61\s*(?:m|min|分)\b/i.test(stageText),
        false,
        `Stage/drawer must NEVER fabricate state dwell duration from lastActivityAt (found 61m in "${stageText}")`
      )

      // just_finished bot with justFinishedAt = now - 12_000 (~18s remaining of 30s TTL) MUST show exact countdown seconds
      const jfSocket = harness.root.querySelector('[data-sm-state="just_finished"]')!
      assert.match(
        jfSocket.textContent,
        /\b1[6-9]\s*(?:s|秒)?\b|1[6-9]s/i,
        `[data-sm-state="just_finished"] must display exact countdown seconds (~18s) from justFinishedAt, got "${jfSocket.textContent}"`
      )
    } finally {
      harness.cleanup()
    }
  })
})

// ============================================================================
// Section 7: Static Craft / 5-Theme / Performance / Security / 11-Locale i18n
// ============================================================================

describe('7. Static craft, 5-theme, performance, security & 11-locale i18n red lines', () => {
  it('7.1 enforces 0 innerHTML/rAF/feGaussianBlur in state-machine-stage.ts and 0 backdrop-filter/transition:all/feGaussianBlur/dashed borders in state-machine-stage.css', () => {
    assert.ok(
      fs.existsSync(STATE_MACHINE_STAGE_FILE),
      'Missing required file: src/panel/state-machine-stage.ts'
    )
    assert.ok(
      fs.existsSync(STATE_MACHINE_STAGE_CSS_FILE),
      'Missing required file: src/panel/state-machine-stage.css'
    )

    const tsCode = stripJsComments(fs.readFileSync(STATE_MACHINE_STAGE_FILE, 'utf8'))
    const cssCode = stripCssComments(fs.readFileSync(STATE_MACHINE_STAGE_CSS_FILE, 'utf8'))

    // state-machine-stage.ts red lines
    assert.equal(
      /\.(?:innerHTML|outerHTML)\b|insertAdjacentHTML\s*\(/.test(tsCode),
      false,
      'Security Red Line: 0 innerHTML / outerHTML / insertAdjacentHTML in state-machine-stage.ts'
    )
    assert.equal(
      /\brequestAnimationFrame\s*\(/.test(tsCode),
      false,
      'Performance Red Line: 0 requestAnimationFrame in state-machine-stage.ts'
    )
    assert.equal(
      /feGaussianBlur/i.test(tsCode),
      false,
      'Performance Red Line: 0 feGaussianBlur in state-machine-stage.ts'
    )

    // state-machine-stage.css red lines
    assert.equal(
      /(?:-webkit-)?backdrop-filter\s*:/i.test(cssCode),
      false,
      'Performance Red Line: 0 backdrop-filter (including -webkit-backdrop-filter) in state-machine-stage.css'
    )
    assert.equal(
      /\btransition(?:-property)?\s*:\s*[^;{}]*\ball\b/i.test(cssCode),
      false,
      'Performance Red Line: 0 transition: all in state-machine-stage.css'
    )
    assert.equal(
      /feGaussianBlur/i.test(cssCode),
      false,
      'Performance Red Line: 0 feGaussianBlur in state-machine-stage.css'
    )
    assert.equal(
      /\bborder(?:-style|-top|-right|-bottom|-left)?\s*:[^;{}]*\bdashed\b/i.test(cssCode),
      false,
      'Craft Red Line: 0 border-style: dashed / dashed borders in state-machine-stage.css'
    )
  })

  it('7.2 enforces 5-theme light/CVD rules (3 light selectors, cvd #000 + stroke-dasharray) and @container (max-width: 519px)', () => {
    assert.ok(
      fs.existsSync(STATE_MACHINE_STAGE_CSS_FILE),
      'Missing required file: src/panel/state-machine-stage.css'
    )
    assert.ok(
      fs.existsSync(STATE_MACHINE_STAGE_FILE),
      'Missing required file: src/panel/state-machine-stage.ts'
    )

    const cssCode = stripCssComments(fs.readFileSync(STATE_MACHINE_STAGE_CSS_FILE, 'utf8'))
    const tsCode = stripJsComments(fs.readFileSync(STATE_MACHINE_STAGE_FILE, 'utf8'))

    // All 3 required light-theme selectors must have non-empty override blocks
    for (const selector of [
      'html.light[data-bf-theme="follow"]',
      'html.light:not([data-bf-theme])',
      'html[data-bf-theme="glass-light"]'
    ]) {
      const blocks = findNonEmptyBlocksForSelector(cssCode, selector)
      assert.ok(
        blocks.length > 0,
        `state-machine-stage.css must contain a non-empty light-theme override block for "${selector}"`
      )
      const combined = blocks.map((b) => b.body).join('\n')
      assert.ok(
        /--[a-zA-Z0-9_-]+\s*:|(?:background|color|border)\s*:/i.test(combined),
        `Light-theme block for "${selector}" must override surface/recess/sheet tokens or color properties`
      )
    }

    // CVD high-contrast rule with #000 / #000000 AND stroke-dasharray non-color encoding
    const cvdBlocks = findNonEmptyBlocksForSelector(cssCode, '[data-bf-theme="cvd"]')
    assert.ok(
      cvdBlocks.length > 0,
      'state-machine-stage.css must contain [data-bf-theme="cvd"] rules'
    )
    const cvdCombined = cvdBlocks.map((b) => b.body).join('\n')
    assert.ok(
      /#000(?:000)?\b|rgb\(\s*0\s*,\s*0\s*,\s*0\s*\)/i.test(cvdCombined),
      'CVD theme block must include #000 / #000000 high-contrast ink/surface rules'
    )
    assert.ok(
      /stroke-dasharray/i.test(cssCode) || /stroke-dasharray/i.test(tsCode),
      'CVD non-color encoding must include stroke-dasharray in state-machine-stage.css or state-machine-stage.ts'
    )

    // Responsive @container (max-width: 519px) vertical rack layout
    const containerBlocks = parseTopLevelAndNestedCssBlocks(cssCode).filter(
      (b) =>
        /^@container\b/i.test(b.header) &&
        /\(\s*max-width\s*:\s*519px\s*\)/i.test(b.header) &&
        b.body.replace(/\s+/g, '').length > 0
    )
    assert.ok(
      containerBlocks.length > 0,
      'state-machine-stage.css must define a non-empty @container rule matching (max-width: 519px)'
    )
  })

  it('7.3 verifies 11-locale 100% key parity and non-empty distinct "state" view label across all 11 locales', async () => {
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
          assert.ok(rendered.trim().length > 0, `Empty formatted i18n value for ${locale}.${key}`)
        }
      }
    }

    // Verify rendered "state" view label is present, non-empty, and distinct across all 11 locales
    const bot = makeBot({ id: 'bot-i18n-1', name: 'Locale Bot', state: 'idle' })
    for (const locale of SUPPORTED_LOCALES) {
      const harness = await mountBotFleetApp({
        snapshot: makeSnapshot({ bots: [bot], viewMode: 'deck' }),
        width: 480,
        locale
      })
      try {
        harness.root.querySelector('[data-view-mode-toggle="1"]')?.dispatchClick(harness.docListeners)
        await sleep(25)
        const viewMenu = findOpenViewPopover(harness.root)
        assert.ok(viewMenu, `[${locale}] Expected 5-view popover on [ViewToggle] click`)

        const stateOpt = viewMenu.querySelector('[data-view-mode-option="state"]')
        assert.ok(stateOpt, `[${locale}] Missing [data-view-mode-option="state"] in 5-view popover`)
        const stateLabel = stateOpt.textContent.replace(/✓/g, '').trim()
        assert.ok(stateLabel.length > 0, `[${locale}] "state" view label must be non-empty`)

        const otherLabels = ['deck', 'office', 'gantry', 'kanban'].map((m) => {
          const opt = viewMenu.querySelector(`[data-view-mode-option="${m}"]`)
          return (opt?.textContent ?? '').replace(/✓/g, '').trim()
        })
        assert.equal(
          otherLabels.includes(stateLabel),
          false,
          `[${locale}] "state" view label ("${stateLabel}") must be distinct from the other 4 view labels`
        )
      } finally {
        harness.cleanup()
      }
    }
  })
})
