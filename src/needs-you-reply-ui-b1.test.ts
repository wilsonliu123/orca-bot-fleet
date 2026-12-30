import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { describe, it } from 'node:test'
import { validateAndFormatNeedsYouReply } from './needs-you-reply.ts'
import { BotFleetApp } from './panel/app.ts'
import { CardDetailController } from './panel/card-detail.ts'
import { GantryStageController } from './panel/gantry-stage.ts'
import {
  MESSAGES,
  SUPPORTED_LOCALES,
  type LocaleCode
} from './panel/i18n.ts'
import { KanbanStageController } from './panel/kanban-stage.ts'
import { NeedsYouReplyStore } from './panel/needs-you-reply.ts'
import { OfficeStageController } from './panel/office-stage.ts'
import { buildSquadGraph } from './panel/squad-graph.ts'
import {
  computeSummary,
  type FleetBotDetail,
  type FleetBotNode,
  type FleetGroup,
  type FleetItemDetailResponse,
  type FleetItemDetailSuccess,
  type FleetKanbanBotData,
  type FleetKanbanDataResponse,
  type FleetKanbanItem,
  type FleetNeedsYouItem,
  type FleetPatch,
  type FleetReplyNeedsYouInput,
  type FleetReplyNeedsYouResponse,
  type FleetSnapshot,
  type FleetViewMode,
  type FleetWorkerNode
} from './protocol.ts'

// ============================================================================
// Item 1092 PR-B — B1 Independent Red-to-Green Lock Tests (Tier 2)
// ============================================================================
// Public-contract acceptance suite locking:
// 1. Two-step anti-misclick, on-demand itemDetail, never pre-select recommended
// 2. Multi-select, multi-question, custom override, attached note & free_text
// 3. Attachment / HTML diff two-step confirmation guardrail & path redaction
// 4. Dispatched waiting receipt, 45-60s timeout guidance, stale/error draft
//    preservation (0 auto-retries), single-open gate, cross-view sync & 2s poll
// 5. Five surface-specific contracts (Deck, Kanban, Office, Gantry, Drawer)
// 6. Module exports, 0 XSS sinks, CSS perf & 5-theme tokens, 11-locale parity,
//    and 0 new plugin capabilities.
//
// Zero top-level static import of unimplemented `src/panel/needs-you-reply.ts`
// so bun loads and executes every test case cleanly in Phase Red.

const SRC_DIR = path.dirname(new URL(import.meta.url).pathname)
const REPO_ROOT = path.resolve(SRC_DIR, '..')
const PANEL_DIR = path.join(SRC_DIR, 'panel')
const NEEDS_YOU_REPLY_FILE = path.join(PANEL_DIR, 'needs-you-reply.ts')
const NEEDS_YOU_REPLY_CSS_FILE = path.join(PANEL_DIR, 'needs-you-reply.css')
const PANEL_INDEX_HTML_FILE = path.join(PANEL_DIR, 'index.html')
const PANEL_STYLES_CSS_FILE = path.join(PANEL_DIR, 'styles.css')
const MANIFEST_FILE = path.join(REPO_ROOT, 'orca-plugin.json')

const BASE_NOW = 1_767_200_000_000

const BASELINE_CAPABILITIES = [
  'workspace:read',
  'workspace:write',
  'agent:read',
  'storage:own'
] as const

const SURFACE_SOURCE_FILES = [
  path.join(PANEL_DIR, 'needs-you-reply.ts'),
  path.join(PANEL_DIR, 'app.ts'),
  path.join(PANEL_DIR, 'kanban-stage.ts'),
  path.join(PANEL_DIR, 'office-stage.ts'),
  path.join(PANEL_DIR, 'gantry-stage.ts'),
  path.join(PANEL_DIR, 'card-detail.ts')
] as const

const REAL_SET_TIMEOUT = globalThis.setTimeout.bind(globalThis)
const REAL_CLEAR_TIMEOUT = globalThis.clearTimeout.bind(globalThis)
const REAL_SET_INTERVAL = globalThis.setInterval.bind(globalThis)
const REAL_CLEAR_INTERVAL = globalThis.clearInterval.bind(globalThis)

// ============================================================================
// Pure Utilities & Dynamic Module Loader
// ============================================================================

function stripJsComments(source: string): string {
  return source
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/(^|[^:\\])\/\/.*$/gm, '$1')
}

function stripCssComments(source: string): string {
  return source.replace(/\/\*[\s\S]*?\*\//g, '')
}

function kebabFromCamel(prop: string): string {
  return `data-${prop.replace(/[A-Z]/g, (ch) => `-${ch.toLowerCase()}`)}`
}

function camelFromDataAttr(attr: string): string {
  return attr.slice(5).replace(/-([a-z])/g, (_, ch: string) => ch.toUpperCase())
}

interface Deferred<T> {
  promise: Promise<T>
  resolve: (value: T) => void
  reject: (err: unknown) => void
}

function createDeferred<T>(): Deferred<T> {
  let resolve!: (value: T) => void
  let reject!: (err: unknown) => void
  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

function realSleep(ms: number): Promise<void> {
  return new Promise((resolve) => {
    REAL_SET_TIMEOUT(resolve, ms)
  })
}

async function flushUi(ms = 25): Promise<void> {
  await Promise.resolve()
  await realSleep(ms)
  await Promise.resolve()
}

async function loadNeedsYouReplyModule(): Promise<Record<string, unknown>> {
  assert.ok(
    fs.existsSync(NEEDS_YOU_REPLY_FILE),
    'Missing required module src/panel/needs-you-reply.ts'
  )
  const moduleUrl = new URL('./panel/needs-you-reply.ts', import.meta.url).href
  return (await import(moduleUrl)) as Record<string, unknown>
}

function collectCssFiles(dir: string): string[] {
  const out: string[] = []
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name)
    if (entry.isDirectory()) {
      out.push(...collectCssFiles(full))
    } else if (entry.isFile() && entry.name.endsWith('.css')) {
      out.push(full)
    }
  }
  return out.sort()
}

// ============================================================================
// High-Signal Domain Factories (Distinct Non-Default Values)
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
    id: overrides.id ?? 'wk-ny-301',
    workspaceListId: overrides.workspaceListId ?? 'ws-wk-ny-301',
    worktreeId: overrides.worktreeId ?? 'wt-wk-ny-301',
    path: overrides.path ?? '/work/repo/feat-ny-ui',
    name: overrides.name ?? 'worker-release',
    repo: overrides.repo ?? 'orca-bot-fleet',
    branch: overrides.branch ?? 'feat/needs-you-reply-ui',
    agent: overrides.agent ?? 'codex',
    state: overrides.state ?? 'blocked',
    taskTitle: overrides.taskTitle ?? 'Await owner rollout decision',
    terminalId: overrides.terminalId ?? null,
    dispatchId: overrides.dispatchId ?? 'ctx_ny_301',
    taskId: overrides.taskId ?? 'task_ny_301',
    originChatId: overrides.originChatId ?? null,
    prLink: overrides.prLink ?? null,
    lastActivityAt: overrides.lastActivityAt ?? BASE_NOW - 12_000
  }
}

function makeNeedsYouItem(
  overrides: Partial<FleetNeedsYouItem> & { uid: string; title: string }
): FleetNeedsYouItem {
  return {
    number: overrides.number === undefined ? 42 : overrides.number,
    question: overrides.question === undefined ? 'Choose rollout strategy for release?' : overrides.question,
    chatId: overrides.chatId === undefined ? `chat-${overrides.uid}` : overrides.chatId,
    chatKind: overrides.chatKind === undefined ? 'task' : overrides.chatKind,
    prLink: overrides.prLink ?? null,
    ...overrides
  }
}

function makeBot(overrides: Partial<FleetBotNode> & { id: string; name: string }): FleetBotNode {
  const nyItems = overrides.needsYouItems ?? []
  return {
    dirName: overrides.dirName ?? overrides.id,
    agent: overrides.agent ?? 'claude',
    workspaceListId: overrides.workspaceListId ?? `folder:${overrides.id}`,
    path: overrides.path ?? `/tmp/bots/${overrides.id}`,
    avatarKey: overrides.avatarKey ?? null,
    avatarColor: overrides.avatarColor ?? '#0ea5e9',
    groupId: overrides.groupId ?? 'grp-ops',
    groupLocked: overrides.groupLocked ?? false,
    state: overrides.state ?? (nyItems.length > 0 ? 'needs_you' : 'idle'),
    unread: overrides.unread ?? false,
    needsYouCount: overrides.needsYouCount ?? nyItems.length,
    needsYouItems: nyItems,
    waitingCount: overrides.waitingCount ?? 0,
    plannedCount: overrides.plannedCount ?? 0,
    inProgressCount: overrides.inProgressCount ?? 0,
    waitingLabel: overrides.waitingLabel ?? null,
    peerEdges: overrides.peerEdges ?? [],
    runningWorkerCount: overrides.runningWorkerCount ?? 0,
    workers: overrides.workers ?? [],
    lastActivityAt: overrides.lastActivityAt ?? BASE_NOW - 15_000,
    justFinishedAt: overrides.justFinishedAt ?? null,
    specialty: overrides.specialty ?? 'Release coordinator',
    ...overrides
  }
}

function makeItemDetailSuccess(
  overrides: Partial<FleetItemDetailSuccess> & { botId: string; itemNumber: number }
): FleetItemDetailSuccess {
  return {
    ok: true,
    status: 'needs_you',
    version: 7,
    askEventId: `evt-ask-${overrides.itemNumber}`,
    mode: 'structured',
    title: `Decision for item #${overrides.itemNumber}`,
    context: 'Canary metrics look steady across both regions.',
    questions: [
      {
        prompt: 'Which rollout track should we execute?',
        multi: false,
        recommended: 0,
        options: [
          { label: 'Canary 25% first', detail: 'Verify error budget before global cutover' },
          { label: 'Full 100% rollout', detail: 'Immediate traffic switch across all shards' },
          { label: 'Hold until Monday', detail: 'Pause deployment over the weekend' }
        ]
      }
    ],
    attachments: {
      imageCount: 0,
      fileCount: 0,
      htmlRefCount: 0,
      names: []
    },
    chatId: `chat-ny-${overrides.itemNumber}`,
    pendingReply: null,
    ...overrides
  }
}

function makeSnapshot(params: {
  groups: FleetGroup[]
  bots: FleetBotNode[]
  viewMode: FleetViewMode
  seq?: number
}): FleetSnapshot {
  return {
    seq: params.seq ?? 1,
    generatedAt: BASE_NOW,
    groups: params.groups,
    bots: params.bots,
    recentCompletions: [],
    summary: computeSummary(params.bots),
    autoBannerVisible: false,
    expandedGroupId: null,
    ownerAvatarDataUrl: null,
    theme: 'follow',
    viewMode: params.viewMode,
    degraded: {
      cliUnavailable: false,
      walWatcherActive: true
    }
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

function makeKanbanDataFromBots(bots: readonly FleetBotNode[], seq: number): FleetKanbanDataResponse {
  const botsData: Record<string, FleetKanbanBotData> = {}
  for (const bot of bots) {
    const nyItems: FleetKanbanItem[] = bot.needsYouItems.map((ny) => ({
      uid: ny.uid,
      number: ny.number,
      status: 'needs_you',
      title: ny.title,
      doneMeans: null,
      question: ny.question,
      waitText: null,
      waitAt: null,
      chatId: ny.chatId,
      chatKind: ny.chatKind,
      prLink: ny.prLink,
      dispatchRefs: [],
      createdAt: BASE_NOW - 60_000,
      updatedAt: BASE_NOW - 10_000
    }))
    botsData[bot.id] = {
      botId: bot.id,
      plannedItems: [],
      inProgressItems: [],
      waitingItems: [],
      needsYouItems: nyItems,
      truncatedCounts: { planned: 0, inProgress: 0, waiting: 0, needsYou: 0 }
    }
  }
  return {
    generatedAt: BASE_NOW + seq * 100,
    seq,
    bots: botsData,
    automations: [],
    automationsStatus: 'empty'
  }
}

// ============================================================================
// Lightweight Fake DOM + Deterministic Virtual Clock Harness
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
  name = ''
  value = ''
  title = ''
  placeholder = ''
  checked = false
  disabled = false
  hidden = false
  readOnly = false
  rows = 3
  maxLength = -1
  tabIndex = 0
  scrollTop = 0
  scrollHeight = 640
  clientWidth = 760
  clientHeight = 480
  offsetWidth = 760
  offsetHeight = 480
  focused = false
  private _text = ''
  readonly classList = new FakeClassList()
  readonly style: Record<string, string> = {
    setProperty: ((k: string, v: string) => {
      ;(this.style as Record<string, string>)[k] = v
    }) as unknown as string,
    removeProperty: ((k: string) => {
      delete (this.style as Record<string, string>)[k]
    }) as unknown as string
  }
  readonly attrs = new Map<string, string>()
  readonly dataset: Record<string, string>
  children: FakeElement[] = []
  parentElement: FakeElement | null = null
  listeners = new Map<string, Array<(ev: unknown) => void>>()
  rect = { left: 24, top: 72, width: 320, height: 120, right: 344, bottom: 192, x: 24, y: 72 }

  constructor(tag: string) {
    this.tagName = tag.toUpperCase()
    const attrs = this.attrs
    this.dataset = new Proxy<Record<string, string>>(
      {},
      {
        get(_target, prop) {
          if (typeof prop !== 'string') return undefined
          return attrs.get(kebabFromCamel(prop))
        },
        set(_target, prop, value) {
          if (typeof prop === 'string') {
            attrs.set(kebabFromCamel(prop), String(value))
          }
          return true
        },
        deleteProperty(_target, prop) {
          if (typeof prop === 'string') {
            attrs.delete(kebabFromCamel(prop))
          }
          return true
        },
        has(_target, prop) {
          return typeof prop === 'string' && attrs.has(kebabFromCamel(prop))
        },
        ownKeys() {
          const keys: string[] = []
          for (const k of attrs.keys()) {
            if (k.startsWith('data-')) keys.push(camelFromDataAttr(k))
          }
          return keys
        },
        getOwnPropertyDescriptor(_target, prop) {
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
  get childNodes(): FakeElement[] {
    return this.children
  }
  get firstElementChild(): FakeElement | null {
    return this.children.find((c) => !c.tagName.startsWith('#')) ?? null
  }
  get lastElementChild(): FakeElement | null {
    for (let i = this.children.length - 1; i >= 0; i -= 1) {
      if (!this.children[i].tagName.startsWith('#')) return this.children[i]
    }
    return null
  }
  get nextElementSibling(): FakeElement | null {
    if (!this.parentElement) return null
    const siblings = this.parentElement.children
    const idx = siblings.indexOf(this)
    if (idx < 0) return null
    for (let i = idx + 1; i < siblings.length; i += 1) {
      if (!siblings[i].tagName.startsWith('#')) return siblings[i]
    }
    return null
  }
  get previousElementSibling(): FakeElement | null {
    if (!this.parentElement) return null
    const siblings = this.parentElement.children
    const idx = siblings.indexOf(this)
    if (idx <= 0) return null
    for (let i = idx - 1; i >= 0; i -= 1) {
      if (!siblings[i].tagName.startsWith('#')) return siblings[i]
    }
    return null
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

  // Runtime XSS Red Line trap: any HTML injection sink fails immediately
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
    if (k === 'name') this.name = str
    if (k === 'value') this.value = str
    if (k === 'hidden') this.hidden = true
    if (k === 'disabled') this.disabled = true
    if (k === 'checked') this.checked = true
  }
  getAttribute(k: string): string | null {
    if (k === 'id' && this.id) return this.id
    if (k === 'title' && this.title && !this.attrs.has('title')) return this.title
    if (k === 'placeholder' && this.placeholder && !this.attrs.has('placeholder')) {
      return this.placeholder
    }
    if (k === 'type' && this.type && !this.attrs.has('type')) return this.type
    if (k === 'name' && this.name && !this.attrs.has('name')) return this.name
    return this.attrs.get(k) ?? null
  }
  hasAttribute(k: string): boolean {
    if (k === 'disabled' && this.disabled) return true
    if (k === 'hidden' && this.hidden) return true
    if (k === 'checked' && this.checked) return true
    return this.attrs.has(k)
  }
  removeAttribute(k: string): void {
    this.attrs.delete(k)
    if (k === 'hidden') this.hidden = false
    if (k === 'disabled') this.disabled = false
    if (k === 'checked') this.checked = false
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
  insertBefore<T extends FakeElement>(child: T, refNode: FakeElement | null): T {
    if (!refNode) return this.appendChild(child)
    const idx = this.children.indexOf(refNode)
    if (idx < 0) return this.appendChild(child)
    if (child.tagName === '#FRAGMENT') {
      const items = [...child.children]
      child.children = []
      for (let i = 0; i < items.length; i += 1) {
        items[i].parentElement = this
        this.children.splice(idx + i, 0, items[i])
      }
      return child
    }
    if (child.parentElement) {
      child.parentElement.children = child.parentElement.children.filter((c) => c !== child)
    }
    child.parentElement = this
    this.children.splice(idx, 0, child)
    return child
  }
  append(...nodes: Array<FakeElement | string>): void {
    for (const node of nodes) {
      if (typeof node === 'string') {
        const textNode = new FakeElement('#TEXT')
        textNode.textContent = node
        this.appendChild(textNode)
      } else {
        this.appendChild(node)
      }
    }
  }
  prepend(...nodes: Array<FakeElement | string>): void {
    const first = this.children[0] ?? null
    for (const node of nodes) {
      if (typeof node === 'string') {
        const textNode = new FakeElement('#TEXT')
        textNode.textContent = node
        this.insertBefore(textNode, first)
      } else {
        this.insertBefore(node, first)
      }
    }
  }
  replaceChildren(...nodes: Array<FakeElement | string>): void {
    for (const old of this.children) old.parentElement = null
    this.children = []
    this._text = ''
    this.append(...nodes)
  }
  remove(): void {
    if (!this.parentElement) return
    this.parentElement.children = this.parentElement.children.filter((c) => c !== this)
    this.parentElement = null
  }
  scrollIntoView(): void {}
  setSelectionRange(): void {}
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
    docListeners?: Map<string, Array<(ev: unknown) => void>>,
    winListeners?: Map<string, Array<(ev: unknown) => void>>
  ): void {
    let stopped = false
    let defaultPrevented = false
    const ev = {
      type,
      target: this as FakeElement,
      currentTarget: this as FakeElement,
      get defaultPrevented() {
        return defaultPrevented
      },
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
    if (!stopped && winListeners) {
      for (const fn of [...(winListeners.get(type) ?? [])]) {
        fn(ev)
      }
    }
  }
  dispatchClick(docListeners?: Map<string, Array<(ev: unknown) => void>>): void {
    if (this.disabled) return
    this.dispatchEventWithBubble('click', {}, docListeners)
  }
  dispatchInput(
    nextValue: string,
    docListeners?: Map<string, Array<(ev: unknown) => void>>
  ): void {
    this.value = nextValue
    this.dispatchEventWithBubble('input', {}, docListeners)
    this.dispatchEventWithBubble('change', {}, docListeners)
  }
  dispatchKeyDown(
    key: string,
    extra: Record<string, unknown> = {},
    docListeners?: Map<string, Array<(ev: unknown) => void>>
  ): void {
    this.dispatchEventWithBubble('keydown', { key, ...extra }, docListeners)
  }
  focus(): void {
    this.focused = true
    ;(globalThis as Record<string, unknown>).__fakeActiveElement = this
  }
  blur(): void {
    this.focused = false
  }
  contains(node: unknown): boolean {
    if (node === this) return true
    return this.children.some((c) => c.contains(node))
  }
  getBoundingClientRect(): DOMRect {
    return { ...this.rect, toJSON: () => ({}) } as DOMRect
  }
  getClientRects(): DOMRect[] {
    return this.hidden ? [] : [this.getBoundingClientRect()]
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
    if (sel.includes(':checked')) {
      if (!this.checked && this.getAttribute('aria-checked') !== 'true') return false
      sel = sel.replace(/:checked/g, '')
    }
    const tagMatch = sel.match(/^[a-zA-Z][a-zA-Z0-9-]*/)
    if (tagMatch) {
      if (this.tagName !== tagMatch[0].toUpperCase()) return false
      sel = sel.slice(tagMatch[0].length)
    }
    const tokenRe =
      /#([a-zA-Z0-9_-]+)|\.([a-zA-Z0-9_-]+)|\[([a-zA-Z0-9_-]+)(?:([\^$*]?=)["']([^"']*)["'])?\]/g
    let consumed = ''
    let m: RegExpExecArray | null
    while ((m = tokenRe.exec(sel)) !== null) {
      consumed += m[0]
      if (m[1] !== undefined && this.id !== m[1]) return false
      if (m[2] !== undefined && !this.classList.contains(m[2])) return false
      if (m[3] !== undefined) {
        const attrName = m[3]
        const attrVal = this.getAttribute(attrName)
        if (m[4] === undefined) {
          if (attrVal === null && !this.hasAttribute(attrName)) return false
        } else {
          if (attrVal === null) return false
          const op = m[4]
          const expected = m[5]
          if (op === '=' && attrVal !== expected) return false
          if (op === '^=' && !attrVal.startsWith(expected)) return false
          if (op === '$=' && !attrVal.endsWith(expected)) return false
          if (op === '*=' && !attrVal.includes(expected)) return false
        }
      }
    }
    return consumed.length === sel.length
  }
  matches(selector: string): boolean {
    const groups = selector.split(',').map((s) => s.trim()).filter(Boolean)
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
  walk(pred: (el: FakeElement) => boolean): FakeElement[] {
    const out: FakeElement[] = []
    const visit = (node: FakeElement) => {
      if (pred(node)) out.push(node)
      for (const ch of node.children) visit(ch)
    }
    visit(this)
    return out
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

function createFakeElement(tag: string): FakeElement {
  const lower = tag.toLowerCase()
  if (lower === 'canvas') return new FakeCanvasElement()
  if (lower === 'input') return new FakeInputElement()
  if (lower === 'textarea') return new FakeTextAreaElement()
  return new FakeElement(tag)
}

function mockGetComputedStyle(): Record<string, unknown> {
  return {
    getPropertyValue: () => ''
  }
}

interface VirtualTimerEntry {
  id: number
  cb: () => void
  fireAt: number
  intervalMs: number | null
  cleared: boolean
}

interface MountedAppHarness {
  root: FakeElement
  app: BotFleetApp
  docListeners: Map<string, Array<(ev: unknown) => void>>
  winListeners: Map<string, Array<(ev: unknown) => void>>
  requests: Array<{ method: string; input: unknown }>
  itemDetailRequests: Array<{ botId: string; itemNumber: number; forceRefresh?: boolean }>
  replyRequests: FleetReplyNeedsYouInput[]
  focusNeedsYouRequests: Array<{ botId: string; itemUid?: string; chatId?: string | null }>
  getRafScheduledCount: () => number
  getPendingRafCount: () => number
  stepRaf: (deltaMs?: number) => void
  flushRaf: (maxFrames?: number) => void
  now: () => number
  advanceTime: (deltaMs: number) => Promise<void>
  emitPatch: (patch: FleetPatch) => void
  setWidth: (width: number) => void
  switchViewMode: (mode: FleetViewMode) => Promise<void>
  openDrawerTasks: (botId: string) => Promise<void>
  cleanup: () => void
}

async function mountBotFleetApp(options: {
  snapshot: FleetSnapshot
  width?: number
  height?: number
  locale?: LocaleCode
  reducedMotion?: boolean
  useVirtualLongTimers?: boolean
  deferRaf?: boolean
  itemDetailHandler?: (input: {
    botId: string
    itemNumber: number
    forceRefresh?: boolean
  }) => Promise<FleetItemDetailResponse> | FleetItemDetailResponse
  replyNeedsYouHandler?: (
    input: FleetReplyNeedsYouInput
  ) => Promise<FleetReplyNeedsYouResponse> | FleetReplyNeedsYouResponse
  botDetailHandler?: (botId: string) => Promise<FleetBotDetail> | FleetBotDetail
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
    textAreaEl: g.HTMLTextAreaElement,
    ro: g.ResizeObserver,
    io: g.IntersectionObserver,
    gcs: g.getComputedStyle,
    orca: g.orca,
    active: g.__fakeActiveElement,
    dateNow: Date.now,
    perfNow: globalThis.performance?.now,
    setTimeout: globalThis.setTimeout,
    clearTimeout: globalThis.clearTimeout,
    setInterval: globalThis.setInterval,
    clearInterval: globalThis.clearInterval
  }

  let width = options.width ?? 820
  const height = options.height ?? 720
  let virtualNow = BASE_NOW
  let currentSnap = structuredClone(options.snapshot)

  let nextVirtualTimerId = 900_000
  const virtualTimers = new Map<number, VirtualTimerEntry>()

  let rafScheduledCount = 0
  let nextRafId = 1
  const pendingRafs = new Map<number, (ts: number) => void>()

  const docListeners = new Map<string, Array<(ev: unknown) => void>>()
  const winListeners = new Map<string, Array<(ev: unknown) => void>>()
  const pluginListeners = new Map<string, Array<(payload: unknown) => void>>()
  const resizeCallbacks: Array<() => void> = []

  const requests: Array<{ method: string; input: unknown }> = []
  const itemDetailRequests: Array<{ botId: string; itemNumber: number; forceRefresh?: boolean }> = []
  const replyRequests: FleetReplyNeedsYouInput[] = []
  const focusNeedsYouRequests: Array<{ botId: string; itemUid?: string; chatId?: string | null }> =
    []

  if (options.useVirtualLongTimers) {
    Date.now = () => virtualNow
    if (globalThis.performance) {
      globalThis.performance.now = () => virtualNow - BASE_NOW
    }
    ;(globalThis as Record<string, unknown>).setTimeout = (
      fn: (...args: unknown[]) => void,
      delay = 0,
      ...args: unknown[]
    ) => {
      const ms = Math.max(0, Number(delay) || 0)
      if (ms >= 1_000) {
        const id = nextVirtualTimerId++
        virtualTimers.set(id, {
          id,
          cb: () => fn(...args),
          fireAt: virtualNow + ms,
          intervalMs: null,
          cleared: false
        })
        return id as unknown as ReturnType<typeof setTimeout>
      }
      return REAL_SET_TIMEOUT(fn, ms, ...args)
    }
    ;(globalThis as Record<string, unknown>).clearTimeout = (id: unknown) => {
      if (typeof id === 'number' && virtualTimers.has(id)) {
        const entry = virtualTimers.get(id)!
        entry.cleared = true
        virtualTimers.delete(id)
        return
      }
      REAL_CLEAR_TIMEOUT(id as ReturnType<typeof setTimeout>)
    }
    ;(globalThis as Record<string, unknown>).setInterval = (
      fn: (...args: unknown[]) => void,
      delay = 0,
      ...args: unknown[]
    ) => {
      const ms = Math.max(100, Number(delay) || 1_000)
      if (ms >= 1_000) {
        const id = nextVirtualTimerId++
        virtualTimers.set(id, {
          id,
          cb: () => fn(...args),
          fireAt: virtualNow + ms,
          intervalMs: ms,
          cleared: false
        })
        return id as unknown as ReturnType<typeof setInterval>
      }
      return REAL_SET_INTERVAL(fn, ms, ...args)
    }
    ;(globalThis as Record<string, unknown>).clearInterval = (id: unknown) => {
      if (typeof id === 'number' && virtualTimers.has(id)) {
        const entry = virtualTimers.get(id)!
        entry.cleared = true
        virtualTimers.delete(id)
        return
      }
      REAL_CLEAR_INTERVAL(id as ReturnType<typeof setInterval>)
    }
  }

  const docEl = new FakeElement('html')
  ;(docEl as unknown as { lang: string }).lang = options.locale ?? 'zh-TW'
  const bodyEl = new FakeElement('body')

  g.HTMLElement = FakeElement
  g.HTMLCanvasElement = FakeCanvasElement
  g.HTMLInputElement = FakeInputElement
  g.HTMLTextAreaElement = FakeTextAreaElement
  g.getComputedStyle = mockGetComputedStyle
  g.requestAnimationFrame = (cb: (ts: number) => void) => {
    rafScheduledCount += 1
    if (options.deferRaf) {
      const id = nextRafId++
      pendingRafs.set(id, cb)
      return id
    }
    cb(virtualNow - BASE_NOW)
    return nextRafId++
  }
  g.cancelAnimationFrame = (id: number) => {
    pendingRafs.delete(id)
  }
  g.ResizeObserver = class {
    private readonly cb: () => void
    constructor(cb: () => void) {
      this.cb = cb
      resizeCallbacks.push(cb)
    }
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
    get innerWidth() {
      return width
    },
    get innerHeight() {
      return height
    },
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
    matchMedia: (query: string) => ({
      matches: query.includes('prefers-reduced-motion')
        ? Boolean(options.reducedMotion ?? true)
        : false,
      addEventListener() {}
    }),
    getSelection: () => ({ toString: () => '' })
  }
  g.document = {
    documentElement: docEl,
    body: bodyEl,
    get hidden() {
      return false
    },
    get visibilityState() {
      return 'visible'
    },
    createElement: (tag: string) => createFakeElement(tag),
    createElementNS: (_ns: string, tag: string) => createFakeElement(tag),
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
  g.orca = {
    locale: options.locale ?? 'zh-TW',
    on() {},
    shell: { openExternal: async () => {} },
    plugin: {
      on(ev: string, fn: (payload: unknown) => void) {
        const arr = pluginListeners.get(ev) ?? []
        arr.push(fn)
        pluginListeners.set(ev, arr)
      },
      request: async (method: string, input?: unknown) => {
        requests.push({ method, input })
        if (method === 'fleet.connect' || method === 'fleet.snapshot') {
          return structuredClone(currentSnap)
        }
        if (method === 'fleet.ping') {
          return { ok: true, activePanels: 1 }
        }
        if (method === 'fleet.setViewMode') {
          const reqMode = (input as { viewMode?: FleetViewMode } | undefined)?.viewMode ?? 'deck'
          currentSnap = { ...currentSnap, viewMode: reqMode }
          return { ok: true, viewMode: reqMode }
        }
        if (method === 'fleet.kanbanData') {
          return makeKanbanDataFromBots(currentSnap.bots, currentSnap.seq)
        }
        if (method === 'fleet.botDoneHistory') {
          const req = input as { botId: string }
          return { ok: true, botId: req.botId, items: [], nextCursor: null }
        }
        if (method === 'fleet.botDetail') {
          const botId = (input as { botId: string }).botId
          if (options.botDetailHandler) return await options.botDetailHandler(botId)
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
            fetchedAt: virtualNow
          }
        }
        if (method === 'fleet.focusNeedsYou') {
          const req = input as { botId: string; itemUid?: string; chatId?: string | null }
          focusNeedsYouRequests.push(req)
          return { ok: true, method: 'bot.chats.open' }
        }
        if (method === 'fleet.itemDetail') {
          const req = input as { botId: string; itemNumber: number; forceRefresh?: boolean }
          itemDetailRequests.push(req)
          if (options.itemDetailHandler) {
            return await options.itemDetailHandler(req)
          }
          return makeItemDetailSuccess({ botId: req.botId, itemNumber: req.itemNumber })
        }
        if (method === 'fleet.replyNeedsYou') {
          const req = input as FleetReplyNeedsYouInput
          replyRequests.push(structuredClone(req))
          if (options.replyNeedsYouHandler) {
            return await options.replyNeedsYouHandler(req)
          }
          return {
            ok: true,
            code: 'sent',
            sentAt: virtualNow,
            requestId: `req-${req.itemNumber}-${replyRequests.length}`
          }
        }
        return { ok: true, method: 'bot.chats.open' }
      }
    }
  }

  const root = new FakeElement('main')
  root.getBoundingClientRect = () =>
    ({
      left: 0,
      top: 0,
      width,
      height,
      right: width,
      bottom: height,
      x: 0,
      y: 0,
      toJSON: () => ({})
    }) as DOMRect

  const locale = options.locale ?? 'zh-TW'
  const msg = MESSAGES[locale]
  const req = (g.orca as { plugin: { request: (m: string, i?: unknown) => Promise<unknown> } }).plugin.request
  const stageSlot = new FakeElement('div')
  stageSlot.setAttribute('data-fleet-slot', 'stage')
  const detailHost = new FakeElement('div')
  detailHost.className = 'bf-detail-host'
  root.appendChild(stageSlot)
  root.appendChild(detailHost)

  const nyStore = new NeedsYouReplyStore({
    fetchItemDetail: (input) => req('fleet.itemDetail', input) as Promise<FleetItemDetailResponse>,
    replyNeedsYou: (input) => req('fleet.replyNeedsYou', input) as Promise<FleetReplyNeedsYouResponse>,
    onFocusNeedsYou: (botId, itemUid, chatId) => {
      void req('fleet.focusNeedsYou', { botId, itemUid, chatId })
    },
    getMsg: () => msg,
    getLocale: () => locale
  })

  const detailCtrl = new CardDetailController(detailHost as unknown as HTMLElement, {
    getViewportSize: () => ({ width, height }),
    getShellRect: () => root.getBoundingClientRect() as unknown as DOMRect,
    getLocaleAndMsg: () => ({ locale, msg }),
    getBotById: (id) => currentSnap.bots.find((b) => b.id === id),
    getGroupById: (id) => currentSnap.groups.find((gr) => gr.id === id),
    getSquadGraph: () => buildSquadGraph(currentSnap.bots),
    fetchBotDetail: (botId) => req('fleet.botDetail', { botId }) as Promise<FleetBotDetail>,
    fetchBotChats: (botId) => req('fleet.botChats', { botId }) as Promise<never>,
    populateAvatarSlot: (slot, bot) => {
      slot.textContent = bot.name.slice(0, 1)
    },
    onFocusBot: () => {},
    onFocusWorker: () => {},
    onFocusNeedsYou: (botId, itemUid, chatId) => {
      void req('fleet.focusNeedsYou', { botId, itemUid, chatId })
    },
    onFocusPeerCollab: () => {},
    findOriginCardElement: () => null,
    nyReplyStore: nyStore,
    prefersReducedMotion: () => Boolean(options.reducedMotion ?? true)
  })

  let activeMode: FleetViewMode = currentSnap.viewMode
  let kanbanCtrl: KanbanStageController | null = null
  let officeCtrl: OfficeStageController | null = null
  let gantryCtrl: GantryStageController | null = null

  const teardownStage = () => {
    kanbanCtrl?.dispose()
    kanbanCtrl = null
    officeCtrl?.dispose()
    officeCtrl = null
    gantryCtrl?.dispose()
    gantryCtrl = null
    stageSlot.replaceChildren()
  }

  const mountStageForMode = (mode: FleetViewMode) => {
    teardownStage()
    activeMode = mode
    nyStore.syncWithBots(currentSnap.bots)
    if (mode === 'office') {
      officeCtrl = new OfficeStageController(stageSlot as unknown as HTMLElement, {
        populateAvatarSlot: (slot, bot) => {
          slot.textContent = bot.name.slice(0, 1)
        },
        getOpenChatsCount: () => 1,
        onFocusBot: () => {},
        onFocusPeerCollab: () => {},
        onOpenBotDetail: (bot, originEl, opts) => {
          void detailCtrl.open(bot, originEl, opts)
        },
        onOpenBotMenu: () => {},
        onFocusNeedsYou: (botId, itemUid, chatId) => {
          void req('fleet.focusNeedsYou', { botId, itemUid, chatId })
        },
        nyReplyStore: nyStore,
        prefersReducedMotion: () => Boolean(options.reducedMotion ?? true)
      })
      officeCtrl.update({
        groups: currentSnap.groups,
        bots: currentSnap.bots,
        width,
        locale,
        msg,
        organizeMode: false
      })
    } else if (mode === 'gantry') {
      gantryCtrl = new GantryStageController(stageSlot as unknown as HTMLElement, {
        populateAvatarSlot: (slot, bot) => {
          slot.textContent = bot.name.slice(0, 1)
        },
        getOpenChatsCount: () => 1,
        onFocusBot: () => {},
        onFocusPeerCollab: () => {},
        onOpenBotDetail: (bot, originEl, opts) => {
          void detailCtrl.open(bot, originEl, opts)
        },
        onOpenBotMenu: () => {},
        onFocusNeedsYou: (botId, itemUid, chatId) => {
          void req('fleet.focusNeedsYou', { botId, itemUid, chatId })
        },
        nyReplyStore: nyStore,
        prefersReducedMotion: () => Boolean(options.reducedMotion ?? true)
      })
      gantryCtrl.update({
        groups: currentSnap.groups,
        bots: currentSnap.bots,
        width,
        locale,
        msg,
        organizeMode: false
      })
    } else {
      // 'deck' and 'kanban' both mount KanbanStageController in PR 1 (Deck cards retired; Kanban preserves [data-ny-toggle] contract)
      kanbanCtrl = new KanbanStageController(stageSlot as unknown as HTMLElement, {
        populateAvatarSlot: (slot, bot) => {
          slot.textContent = bot.name.slice(0, 1)
        },
        getOpenChatsCount: () => 1,
        fetchKanbanData: (input) => req('fleet.kanbanData', input) as Promise<FleetKanbanDataResponse>,
        fetchBotDoneHistory: (input) => req('fleet.botDoneHistory', input) as Promise<never>,
        onFocusBot: () => {},
        onOpenBotDetail: (bot, originEl, opts) => {
          void detailCtrl.open(bot, originEl, opts)
        },
        onFocusNeedsYou: (botId, itemUid, chatId) => {
          void req('fleet.focusNeedsYou', { botId, itemUid, chatId })
        },
        nyReplyStore: nyStore,
        prefersReducedMotion: () => Boolean(options.reducedMotion ?? true)
      })
      kanbanCtrl.update({
        groups: currentSnap.groups,
        bots: currentSnap.bots,
        recentCompletions: currentSnap.recentCompletions,
        seq: currentSnap.seq,
        width,
        locale,
        msg,
        organizeMode: false
      })
    }
  }

  const updateCurrentStage = () => {
    nyStore.syncWithBots(currentSnap.bots)
    if (officeCtrl) {
      officeCtrl.update({
        groups: currentSnap.groups,
        bots: currentSnap.bots,
        width,
        locale,
        msg,
        organizeMode: false
      })
    } else if (gantryCtrl) {
      gantryCtrl.update({
        groups: currentSnap.groups,
        bots: currentSnap.bots,
        width,
        locale,
        msg,
        organizeMode: false
      })
    } else if (kanbanCtrl) {
      kanbanCtrl.update({
        groups: currentSnap.groups,
        bots: currentSnap.bots,
        recentCompletions: currentSnap.recentCompletions,
        seq: currentSnap.seq,
        width,
        locale,
        msg,
        organizeMode: false
      })
    }
  }

  mountStageForMode(activeMode)
  await flushUi(35)

  return {
    root,
    app: null as unknown as BotFleetApp,
    docListeners,
    winListeners,
    requests,
    itemDetailRequests,
    replyRequests,
    focusNeedsYouRequests,
    getRafScheduledCount: () => rafScheduledCount,
    getPendingRafCount: () => pendingRafs.size,
    stepRaf(deltaMs = 16): void {
      virtualNow += deltaMs
      const batch = [...pendingRafs.entries()]
      pendingRafs.clear()
      for (const [, cb] of batch) {
        cb(virtualNow - BASE_NOW)
      }
    },
    flushRaf(maxFrames = 6): void {
      for (let i = 0; i < maxFrames && pendingRafs.size > 0; i += 1) {
        virtualNow += 16
        const batch = [...pendingRafs.entries()]
        pendingRafs.clear()
        for (const [, cb] of batch) {
          cb(virtualNow - BASE_NOW)
        }
      }
    },
    now: () => virtualNow,
    async advanceTime(deltaMs: number): Promise<void> {
      const targetNow = virtualNow + deltaMs
      let guard = 0
      while (guard < 200) {
        guard += 1
        let earliest: VirtualTimerEntry | null = null
        for (const entry of virtualTimers.values()) {
          if (entry.cleared || entry.fireAt > targetNow) continue
          if (!earliest || entry.fireAt < earliest.fireAt) {
            earliest = entry
          }
        }
        if (!earliest) break
        virtualNow = earliest.fireAt
        if (earliest.intervalMs !== null) {
          earliest.fireAt += earliest.intervalMs
        } else {
          virtualTimers.delete(earliest.id)
        }
        earliest.cb()
        await Promise.resolve()
      }
      virtualNow = targetNow
      await flushUi(15)
    },
    emitPatch(patch: FleetPatch): void {
      const botMap = new Map(currentSnap.bots.map((b) => [b.id, b]))
      for (const removed of patch.removedBotIds) botMap.delete(removed)
      for (const updated of patch.updatedBots) botMap.set(updated.id, updated)
      currentSnap = {
        ...currentSnap,
        seq: patch.seq,
        generatedAt: patch.generatedAt,
        groups: patch.groups ?? currentSnap.groups,
        bots: [...botMap.values()],
        recentCompletions: patch.recentCompletions ?? currentSnap.recentCompletions,
        summary: patch.summary,
        viewMode: patch.viewMode ?? currentSnap.viewMode
      }
      for (const fn of pluginListeners.get('fleet.patch') ?? []) {
        fn(patch)
      }
      updateCurrentStage()
    },
    setWidth(nextWidth: number): void {
      width = nextWidth
      updateCurrentStage()
      detailCtrl.onViewportResized()
      for (const cb of resizeCallbacks) cb()
      for (const fn of [...(winListeners.get('resize') ?? [])]) fn({})
    },
    async switchViewMode(mode: FleetViewMode): Promise<void> {
      currentSnap = { ...currentSnap, viewMode: mode }
      mountStageForMode(mode)
      await flushUi(35)
    },
    async openDrawerTasks(botId: string): Promise<void> {
      const bot = currentSnap.bots.find((b) => b.id === botId)
      assert.ok(bot, `Expected bot "${botId}" for drawer`)
      await detailCtrl.open(bot, null, { initialTab: 'tasks' })
      await flushUi(30)
      const tasksTab = root.querySelector('[data-detail-tab="tasks"]')
      if (tasksTab && tasksTab.getAttribute('aria-selected') !== 'true') {
        tasksTab.dispatchClick(docListeners)
        await flushUi(25)
      }
    },
    cleanup(): void {
      teardownStage()
      detailCtrl.dispose()
      nyStore.dispose()
      for (const fn of [...(winListeners.get('pagehide') ?? [])]) fn({})
      virtualTimers.clear()
      pendingRafs.clear()
      Date.now = prev.dateNow
      if (globalThis.performance && prev.perfNow) {
        globalThis.performance.now = prev.perfNow
      }
      globalThis.setTimeout = prev.setTimeout
      globalThis.clearTimeout = prev.clearTimeout
      globalThis.setInterval = prev.setInterval
      globalThis.clearInterval = prev.clearInterval
      g.document = prev.doc
      g.window = prev.win
      g.requestAnimationFrame = prev.raf
      g.cancelAnimationFrame = prev.craf
      g.HTMLElement = prev.el
      g.HTMLCanvasElement = prev.canvasEl
      g.HTMLInputElement = prev.inputEl
      g.HTMLTextAreaElement = prev.textAreaEl
      g.ResizeObserver = prev.ro
      g.IntersectionObserver = prev.io
      g.getComputedStyle = prev.gcs
      g.orca = prev.orca
      g.__fakeActiveElement = prev.active
    }
  }
}

// ============================================================================
// Semantic DOM/ARIA Inspection & Interaction Helpers
// ============================================================================

function isElementDisabled(el: FakeElement): boolean {
  return Boolean(
    el.disabled || el.hasAttribute('disabled') || el.getAttribute('aria-disabled') === 'true'
  )
}

function isOptionSelected(optEl: FakeElement): boolean {
  const ariaChecked = optEl.getAttribute('aria-checked')
  if (ariaChecked === 'true') return true
  if (ariaChecked === 'false') return false
  if (optEl.tagName === 'INPUT') return Boolean(optEl.checked)
  const nestedInput = optEl.querySelector('input[type="radio"], input[type="checkbox"]')
  if (nestedInput) return Boolean(nestedInput.checked)
  return false
}

function activateOption(
  optEl: FakeElement,
  panel: FakeElement,
  docListeners?: Map<string, Array<(ev: unknown) => void>>
): void {
  const targetInput =
    optEl.tagName === 'INPUT'
      ? optEl
      : optEl.tagName === 'LABEL'
        ? optEl.querySelector('input[type="radio"], input[type="checkbox"]')
        : null

  if (targetInput && (targetInput.type === 'radio' || targetInput.type === 'checkbox')) {
    if (targetInput.type === 'radio') {
      if (targetInput.name) {
        for (const sibling of panel.querySelectorAll(`input[type="radio"][name="${targetInput.name}"]`)) {
          sibling.checked = false
        }
      }
      targetInput.checked = true
    } else {
      targetInput.checked = !targetInput.checked
    }
    targetInput.dispatchEventWithBubble('click', {}, docListeners)
    targetInput.dispatchEventWithBubble('change', {}, docListeners)
    return
  }

  optEl.dispatchClick(docListeners)
}

function assertOptionAriaSemantics(panel: FakeElement, qIdx: number, multi: boolean): FakeElement[] {
  const opts = panel.querySelectorAll(`[data-ny-opt-q="${qIdx}"]`)
  assert.ok(opts.length > 0, `Expected options for question ${qIdx} ([data-ny-opt-q="${qIdx}"])`)

  const expectedRole = multi ? 'checkbox' : 'radio'
  const expectedInputType = multi ? 'checkbox' : 'radio'

  for (const opt of opts) {
    const role = opt.getAttribute('role')
    const ariaChecked = opt.getAttribute('aria-checked')
    const nativeInput =
      opt.tagName === 'INPUT'
        ? opt
        : opt.querySelector(`input[type="${expectedInputType}"]`)

    const hasAriaPattern =
      role === expectedRole && (ariaChecked === 'true' || ariaChecked === 'false')
    const hasNativePattern = Boolean(nativeInput && nativeInput.type === expectedInputType)

    assert.ok(
      hasAriaPattern || hasNativePattern,
      `Option [data-ny-opt-q="${qIdx}"][data-ny-opt-idx="${opt.getAttribute('data-ny-opt-idx')}"] must expose role="${expectedRole}" + aria-checked OR native <input type="${expectedInputType}">`
    )
    if (!multi && hasAriaPattern) {
      const groupAncestor = opt.closest('[role="radiogroup"]')
      assert.ok(
        groupAncestor,
        `Single-select radio option in Q${qIdx} must reside inside role="radiogroup"`
      )
    }
  }
  return opts
}

function requireToggleAndOpen(
  harness: MountedAppHarness,
  itemNumber: number,
  scope: FakeElement = harness.root
): FakeElement {
  const toggle = scope.querySelector(`[data-ny-toggle="${itemNumber}"]`)
  assert.ok(toggle, `Expected single-item toggle [data-ny-toggle="${itemNumber}"]`)
  toggle.dispatchClick(harness.docListeners)
  return toggle
}

function requirePanel(
  root: FakeElement,
  itemNumber: number
): FakeElement {
  const panel = root.querySelector(`[data-ny-reply-panel="${itemNumber}"]`)
  assert.ok(panel, `Expected reply panel [data-ny-reply-panel="${itemNumber}"]`)
  return panel
}

function findTextInputInPanel(panel: FakeElement): FakeElement {
  const input =
    panel.querySelector('textarea') ??
    panel.querySelector('input[type="text"]') ??
    panel.querySelector('input:not([type="radio"]):not([type="checkbox"])')
  assert.ok(input, 'Expected visible text input or <textarea> inside reply panel')
  return input
}

function assertNoLocalAbsPathInDom(root: FakeElement): void {
  const absPathRe = /(?:\/Users\/|\/home\/|\/private\/|\/tmp\/|[A-Za-z]:\\)/
  assert.equal(
    absPathRe.test(root.textContent),
    false,
    `Local absolute path leaked into DOM textContent: "${root.textContent}"`
  )
  for (const node of root.walk(() => true)) {
    for (const [attr, val] of node.attrs.entries()) {
      assert.equal(
        absPathRe.test(val),
        false,
        `Local absolute path leaked into DOM attribute ${attr}="${val}"`
      )
    }
  }
}

// ============================================================================
// Suite 1: Two-Step Anti-Misclick, On-Demand Loading & Never Pre-Select
// ============================================================================

describe('PR-B 1: Two-step anti-misclick, on-demand itemDetail & never pre-select recommended', () => {
  it('1.1 calls fleet.itemDetail strictly on-demand when [data-ny-toggle] is clicked, with 0 calls during mount and 2s polling refreshes', async () => {
    const grp = makeGroup({ id: 'grp-ops', name: 'Release Ops' })
    const item42 = makeNeedsYouItem({
      uid: 'ny-42',
      number: 42,
      title: 'Approve staging cutover',
      question: 'Which rollout track should we execute?'
    })
    const bot = makeBot({
      id: 'bot-release',
      name: 'Release Pilot',
      groupId: grp.id,
      state: 'needs_you',
      needsYouCount: 1,
      needsYouItems: [item42]
    })
    const detail42 = makeItemDetailSuccess({
      botId: bot.id,
      itemNumber: 42,
      version: 7,
      askEventId: 'evt-ask-42'
    })

    const harness = await mountBotFleetApp({
      snapshot: makeSnapshot({ groups: [grp], bots: [bot], viewMode: 'deck', seq: 1 }),
      useVirtualLongTimers: true,
      itemDetailHandler: () => detail42
    })

    try {
      // Initial mount + 2 consecutive 2s polling patch cycles must trigger ZERO fleet.itemDetail calls
      assert.equal(harness.itemDetailRequests.length, 0, 'Mount must not prefetch fleet.itemDetail')

      for (const seq of [2, 3]) {
        await harness.advanceTime(2_000)
        harness.emitPatch({
          seq,
          generatedAt: harness.now(),
          updatedBots: [{ ...bot, lastActivityAt: harness.now() - 1_000 }],
          removedBotIds: [],
          summary: computeSummary([bot])
        })
        await flushUi(20)
      }
      assert.equal(
        harness.itemDetailRequests.length,
        0,
        '2s background polling refreshes must issue strictly 0 fleet.itemDetail calls'
      )
      assert.equal(
        harness.root.querySelector('[data-ny-reply-panel="42"]'),
        null,
        'Reply panel must remain collapsed before explicit toggle click'
      )

      // Expand on demand via [data-ny-toggle="42"]
      requireToggleAndOpen(harness, 42)
      await flushUi(30)

      assert.equal(
        harness.itemDetailRequests.length,
        1,
        'Clicking [data-ny-toggle="42"] must trigger exactly 1 on-demand fleet.itemDetail call'
      )
      assert.equal(harness.itemDetailRequests[0].botId, bot.id)
      assert.equal(harness.itemDetailRequests[0].itemNumber, 42)

      const panel = requirePanel(harness.root, 42)
      assert.equal(panel.getAttribute('data-ny-phase'), 'ready')
    } finally {
      harness.cleanup()
    }
  })

  it('1.2 preserves native jump only for item.number === null with 0 fleet.itemDetail calls and 0 reply panels', async () => {
    const grp = makeGroup({ id: 'grp-ops', name: 'Release Ops' })
    const legacyItem = makeNeedsYouItem({
      uid: 'ny-legacy-null',
      number: null,
      title: 'Legacy unnumbered decision',
      question: 'Review legacy chat message?',
      chatId: 'chat-legacy-null'
    })
    const bot = makeBot({
      id: 'bot-legacy',
      name: 'Legacy Clerk',
      groupId: grp.id,
      state: 'needs_you',
      needsYouCount: 1,
      needsYouItems: [legacyItem]
    })

    const harness = await mountBotFleetApp({
      snapshot: makeSnapshot({ groups: [grp], bots: [bot], viewMode: 'deck' })
    })

    try {
      assert.equal(
        harness.root.querySelectorAll('[data-ny-toggle]').length,
        0,
        'item.number === null must not render an inline expand toggle'
      )
      assert.equal(
        harness.root.querySelectorAll('[data-ny-reply-panel]').length,
        0,
        'item.number === null must never render [data-ny-reply-panel]'
      )

      const nativeJump = harness.root.querySelector('[data-ny-native-jump="1"]')
      assert.ok(nativeJump, 'item.number === null must preserve native jump button [data-ny-native-jump="1"]')
      nativeJump.dispatchClick(harness.docListeners)
      await flushUi(20)

      assert.equal(harness.itemDetailRequests.length, 0, 'item.number === null must issue 0 fleet.itemDetail calls')
      assert.equal(harness.focusNeedsYouRequests.length, 1, 'Clicking native jump must invoke fleet.focusNeedsYou')
      assert.equal(harness.focusNeedsYouRequests[0].botId, bot.id)
      assert.equal(harness.focusNeedsYouRequests[0].itemUid, legacyItem.uid)
    } finally {
      harness.cleanup()
    }
  })

  it('1.3 renders [data-ny-recommended="1"] for recommended=0 and non-zero index without pre-selecting, keeps submit disabled, and submits exact 0-based indices on 2nd step', async () => {
    const grp = makeGroup({ id: 'grp-ops', name: 'Release Ops' })
    const item42 = makeNeedsYouItem({
      uid: 'ny-rec-42',
      number: 42,
      title: 'Pick region & strategy'
    })
    const item77 = makeNeedsYouItem({
      uid: 'ny-rec-77',
      number: 77,
      title: 'Pick fallback cache tier'
    })
    const bot = makeBot({
      id: 'bot-rec',
      name: 'Canary Guard',
      groupId: grp.id,
      state: 'needs_you',
      needsYouCount: 2,
      needsYouItems: [item42, item77]
    })

    const detail42 = makeItemDetailSuccess({
      botId: bot.id,
      itemNumber: 42,
      version: 7,
      askEventId: 'evt-rec-zero-42',
      questions: [
        {
          prompt: 'Select canary wave size',
          multi: false,
          recommended: 0,
          options: [
            { label: 'Wave 10%', detail: 'Safest ramp' },
            { label: 'Wave 50%', detail: 'Balanced ramp' }
          ]
        }
      ]
    })
    const detail77 = makeItemDetailSuccess({
      botId: bot.id,
      itemNumber: 77,
      version: 13,
      askEventId: 'evt-rec-nonzero-77',
      questions: [
        {
          prompt: 'Select fallback cache tier',
          multi: false,
          recommended: 2,
          options: [
            { label: 'No cache', detail: 'Direct origin reads' },
            { label: 'Memory L1', detail: 'Per-process LRU' },
            { label: 'Regional Redis', detail: 'Shared warm cache' }
          ]
        }
      ]
    })

    const harness = await mountBotFleetApp({
      snapshot: makeSnapshot({ groups: [grp], bots: [bot], viewMode: 'deck' }),
      itemDetailHandler: ({ itemNumber }) => (itemNumber === 42 ? detail42 : detail77)
    })

    try {
      // Case A: recommended: 0
      requireToggleAndOpen(harness, 42)
      await flushUi(30)

      const panel42 = requirePanel(harness.root, 42)
      const opts42 = assertOptionAriaSemantics(panel42, 0, false)
      assert.equal(opts42.length, 2)

      const opt0 = panel42.querySelector('[data-ny-opt-q="0"][data-ny-opt-idx="0"]')!
      const opt1 = panel42.querySelector('[data-ny-opt-q="0"][data-ny-opt-idx="1"]')!
      assert.ok(opt0 && opt1, 'Expected options [data-ny-opt-q="0"][data-ny-opt-idx="0|1"]')

      // Recommended badge appears on option 0 ONLY, and NO option is pre-selected
      assert.ok(
        opt0.querySelector('[data-ny-recommended="1"]') || opt0.getAttribute('data-ny-recommended') === '1',
        'recommended: 0 must render [data-ny-recommended="1"] badge on option 0'
      )
      assert.equal(
        opt1.querySelector('[data-ny-recommended="1"]'),
        null,
        'Non-recommended option 1 must not render [data-ny-recommended="1"]'
      )
      assert.equal(isOptionSelected(opt0), false, 'Recommended option 0 MUST NOT be pre-selected')
      assert.equal(isOptionSelected(opt1), false, 'Option 1 must start unselected')

      const submit42 = panel42.querySelector('[data-ny-submit="1"]')
      assert.ok(submit42, 'Expected primary submit button [data-ny-submit="1"]')
      assert.equal(isElementDisabled(submit42), true, 'Submit button must be disabled before user selects')

      // Step 1: single click selects option 0 with 0 replyNeedsYou calls
      activateOption(opt0, panel42, harness.docListeners)
      await flushUi(15)
      assert.equal(isOptionSelected(opt0), true, 'Clicking option 0 must mark it selected')
      assert.equal(harness.replyRequests.length, 0, 'Single-clicking option must NOT send reply immediately')
      assert.equal(isElementDisabled(submit42), false, 'Submit button must enable after selection')

      // Step 2: explicit submit sends exact 0-based payload aligned with PR-A
      submit42.dispatchClick(harness.docListeners)
      await flushUi(25)

      assert.equal(harness.replyRequests.length, 1, 'Submit click must send exactly 1 fleet.replyNeedsYou call')
      const req42 = harness.replyRequests[0]
      assert.equal(req42.botId, bot.id)
      assert.equal(req42.itemNumber, 42)
      assert.equal(req42.expectedVersion, 7)
      assert.equal(req42.expectedAskEventId, 'evt-rec-zero-42')
      assert.equal(req42.mode, 'structured')
      assert.deepEqual(req42.answers, [{ questionIndex: 0, optionIndices: [0] }])
      assert.equal(validateAndFormatNeedsYouReply(detail42, req42).ok, true)

      // Case B: non-zero recommended: 2
      requireToggleAndOpen(harness, 77)
      await flushUi(30)

      const panel77 = requirePanel(harness.root, 77)
      const opt77_0 = panel77.querySelector('[data-ny-opt-q="0"][data-ny-opt-idx="0"]')!
      const opt77_2 = panel77.querySelector('[data-ny-opt-q="0"][data-ny-opt-idx="2"]')!
      assert.ok(opt77_0 && opt77_2)
      assert.equal(opt77_0.querySelector('[data-ny-recommended="1"]'), null)
      assert.ok(
        opt77_2.querySelector('[data-ny-recommended="1"]') || opt77_2.getAttribute('data-ny-recommended') === '1',
        'recommended: 2 must render [data-ny-recommended="1"] on option 2'
      )
      assert.equal(isOptionSelected(opt77_2), false, 'Non-zero recommended option 2 MUST NOT be pre-selected')

      // Select non-zero option 1 and submit
      const opt77_1 = panel77.querySelector('[data-ny-opt-q="0"][data-ny-opt-idx="1"]')!
      activateOption(opt77_1, panel77, harness.docListeners)
      await flushUi(15)
      panel77.querySelector('[data-ny-submit="1"]')!.dispatchClick(harness.docListeners)
      await flushUi(25)

      assert.equal(harness.replyRequests.length, 2)
      const req77 = harness.replyRequests[1]
      assert.equal(req77.itemNumber, 77)
      assert.equal(req77.expectedVersion, 13)
      assert.equal(req77.expectedAskEventId, 'evt-rec-nonzero-77')
      assert.deepEqual(req77.answers, [{ questionIndex: 0, optionIndices: [1] }])
      assert.equal(validateAndFormatNeedsYouReply(detail77, req77).ok, true)
    } finally {
      harness.cleanup()
    }
  })
})

// ============================================================================
// Suite 2: Multi-Select, Multi-Question, Custom Override, Note & Free-Text
// ============================================================================

describe('PR-B 2: Multi-select, multi-question, custom override, attached note & free_text mode', () => {
  it('2.1 enforces 2-question progress (1/2 keeps submit disabled) and submits Q0 single + Q1 multi [1, 2] in one call', async () => {
    const grp = makeGroup({ id: 'grp-ops', name: 'Release Ops' })
    const item77 = makeNeedsYouItem({ uid: 'ny-multi-77', number: 77, title: 'Multi-question rollout gate' })
    const bot = makeBot({
      id: 'bot-multi',
      name: 'Release Gatekeeper',
      groupId: grp.id,
      needsYouItems: [item77]
    })
    const detail77 = makeItemDetailSuccess({
      botId: bot.id,
      itemNumber: 77,
      version: 11,
      askEventId: 'evt-ask-multi-77',
      questions: [
        {
          prompt: 'Choose primary rollout window',
          multi: false,
          recommended: 0,
          options: [
            { label: '09:00 UTC', detail: 'Morning traffic' },
            { label: '15:00 UTC', detail: 'Midday window' }
          ]
        },
        {
          prompt: 'Select target regions to enable',
          multi: true,
          recommended: null,
          options: [
            { label: 'us-east-1', detail: 'Primary North America' },
            { label: 'eu-central-1', detail: 'Frankfurt hub' },
            { label: 'ap-northeast-1', detail: 'Tokyo hub' }
          ]
        }
      ]
    })

    const harness = await mountBotFleetApp({
      snapshot: makeSnapshot({ groups: [grp], bots: [bot], viewMode: 'deck' }),
      itemDetailHandler: () => detail77
    })

    try {
      requireToggleAndOpen(harness, 77)
      await flushUi(30)

      const panel = requirePanel(harness.root, 77)
      assertOptionAriaSemantics(panel, 0, false)
      assertOptionAriaSemantics(panel, 1, true)

      const submitBtn = panel.querySelector('[data-ny-submit="1"]')!
      assert.ok(submitBtn)
      assert.equal(isElementDisabled(submitBtn), true)

      // Answer Q0 only -> submit stays disabled & shows 1/2 progress
      const q0Opt1 = panel.querySelector('[data-ny-opt-q="0"][data-ny-opt-idx="1"]')!
      activateOption(q0Opt1, panel, harness.docListeners)
      await flushUi(15)

      assert.equal(
        isElementDisabled(submitBtn),
        true,
        'Submit must remain disabled when only 1 of 2 questions is answered'
      )
      assert.match(
        panel.textContent,
        /1\s*\/\s*2/,
        `Panel must display 1/2 progress when only Q0 is answered (got: "${panel.textContent}")`
      )

      // Complete Q1 multi-select with two distinct non-zero indices: 1 and 2
      const q1Opt1 = panel.querySelector('[data-ny-opt-q="1"][data-ny-opt-idx="1"]')!
      const q1Opt2 = panel.querySelector('[data-ny-opt-q="1"][data-ny-opt-idx="2"]')!
      activateOption(q1Opt1, panel, harness.docListeners)
      activateOption(q1Opt2, panel, harness.docListeners)
      await flushUi(15)

      assert.equal(isOptionSelected(q1Opt1), true)
      assert.equal(isOptionSelected(q1Opt2), true)
      assert.equal(isElementDisabled(submitBtn), false, 'Submit must enable once all 2 questions are answered')

      submitBtn.dispatchClick(harness.docListeners)
      await flushUi(25)

      assert.equal(harness.replyRequests.length, 1)
      const req = harness.replyRequests[0]
      assert.equal(req.mode, 'structured')
      assert.equal(req.expectedVersion, 11)
      assert.equal(req.expectedAskEventId, 'evt-ask-multi-77')
      const sortedAnswers = [...(req.answers ?? [])].sort((a, b) => a.questionIndex - b.questionIndex)
      assert.equal(sortedAnswers.length, 2)
      assert.deepEqual(sortedAnswers[0], { questionIndex: 0, optionIndices: [1] })
      assert.deepEqual(
        {
          questionIndex: sortedAnswers[1].questionIndex,
          optionIndices: [...sortedAnswers[1].optionIndices].sort((a, b) => a - b)
        },
        { questionIndex: 1, optionIndices: [1, 2] }
      )
      assert.equal(validateAndFormatNeedsYouReply(detail77, req).ok, true)
    } finally {
      harness.cleanup()
    }
  })

  it('2.2 supports single-select [data-ny-custom-toggle="1"] custom answer override', async () => {
    const grp = makeGroup({ id: 'grp-ops', name: 'Release Ops' })
    const item42 = makeNeedsYouItem({ uid: 'ny-custom-42', number: 42, title: 'Custom rollout path' })
    const bot = makeBot({
      id: 'bot-custom',
      name: 'Rollout Bot',
      groupId: grp.id,
      needsYouItems: [item42]
    })
    const detail42 = makeItemDetailSuccess({
      botId: bot.id,
      itemNumber: 42,
      version: 9,
      askEventId: 'evt-custom-42'
    })

    const harness = await mountBotFleetApp({
      snapshot: makeSnapshot({ groups: [grp], bots: [bot], viewMode: 'deck' }),
      itemDetailHandler: () => detail42
    })

    try {
      requireToggleAndOpen(harness, 42)
      await flushUi(30)

      const panel = requirePanel(harness.root, 42)
      const customToggle = panel.querySelector('[data-ny-custom-toggle="1"]')
      assert.ok(customToggle, 'Single-select question must expose [data-ny-custom-toggle="1"]')
      customToggle.dispatchClick(harness.docListeners)
      await flushUi(15)

      const submitBtn = panel.querySelector('[data-ny-submit="1"]')!
      assert.equal(isElementDisabled(submitBtn), true, 'Blank custom answer must keep submit disabled')

      const input = findTextInputInPanel(panel)
      input.dispatchInput('Use staged 10% shadow traffic first', harness.docListeners)
      await flushUi(15)

      assert.equal(isElementDisabled(submitBtn), false, 'Non-empty custom answer must enable submit')
      submitBtn.dispatchClick(harness.docListeners)
      await flushUi(25)

      assert.equal(harness.replyRequests.length, 1)
      const req = harness.replyRequests[0]
      assert.equal(req.mode, 'structured')
      assert.equal(req.customText?.trim(), 'Use staged 10% shadow traffic first')
      const q0Indices = req.answers?.find((a) => a.questionIndex === 0)?.optionIndices ?? []
      assert.deepEqual(q0Indices, [], 'Custom override must submit 0 selected optionIndices for Q0')
      assert.equal(validateAndFormatNeedsYouReply(detail42, req).ok, true)
    } finally {
      harness.cleanup()
    }
  })

  it('2.3 allows attaching optional note via [data-ny-note-toggle="1"] alongside selected option', async () => {
    const grp = makeGroup({ id: 'grp-ops', name: 'Release Ops' })
    const item88 = makeNeedsYouItem({ uid: 'ny-note-88', number: 88, title: 'Attach deployment note' })
    const bot = makeBot({
      id: 'bot-note',
      name: 'Release Scribe',
      groupId: grp.id,
      needsYouItems: [item88]
    })
    const detail88 = makeItemDetailSuccess({
      botId: bot.id,
      itemNumber: 88,
      version: 14,
      askEventId: 'evt-note-88'
    })

    const harness = await mountBotFleetApp({
      snapshot: makeSnapshot({ groups: [grp], bots: [bot], viewMode: 'deck' }),
      itemDetailHandler: () => detail88
    })

    try {
      requireToggleAndOpen(harness, 88)
      await flushUi(30)

      const panel = requirePanel(harness.root, 88)
      const opt2 = panel.querySelector('[data-ny-opt-q="0"][data-ny-opt-idx="2"]')!
      activateOption(opt2, panel, harness.docListeners)
      await flushUi(15)

      const noteToggle = panel.querySelector('[data-ny-note-toggle="1"]')
      assert.ok(noteToggle, 'Structured reply panel must expose [data-ny-note-toggle="1"]')
      noteToggle.dispatchClick(harness.docListeners)
      await flushUi(15)

      const noteField = findTextInputInPanel(panel)
      noteField.dispatchInput('Keep audit logs retained for 48 hours', harness.docListeners)
      await flushUi(15)

      panel.querySelector('[data-ny-submit="1"]')!.dispatchClick(harness.docListeners)
      await flushUi(25)

      assert.equal(harness.replyRequests.length, 1)
      const req = harness.replyRequests[0]
      assert.equal(req.mode, 'structured')
      assert.deepEqual(req.answers, [{ questionIndex: 0, optionIndices: [2] }])
      assert.equal(req.customText?.trim(), 'Keep audit logs retained for 48 hours')
      assert.equal(validateAndFormatNeedsYouReply(detail88, req).ok, true)
    } finally {
      harness.cleanup()
    }
  })

  it('2.4 renders direct <textarea> in free_text mode, blocks blank/whitespace submits, and submits valid text', async () => {
    const grp = makeGroup({ id: 'grp-ops', name: 'Release Ops' })
    const item91 = makeNeedsYouItem({ uid: 'ny-free-91', number: 91, title: 'Provide incident summary' })
    const bot = makeBot({
      id: 'bot-free',
      name: 'Incident Bot',
      groupId: grp.id,
      needsYouItems: [item91]
    })
    const detail91 = makeItemDetailSuccess({
      botId: bot.id,
      itemNumber: 91,
      version: 5,
      askEventId: 'evt-free-91',
      mode: 'free_text',
      questions: [],
      context: 'Please specify the post-mortem action items.'
    })

    const harness = await mountBotFleetApp({
      snapshot: makeSnapshot({ groups: [grp], bots: [bot], viewMode: 'deck' }),
      itemDetailHandler: () => detail91
    })

    try {
      requireToggleAndOpen(harness, 91)
      await flushUi(30)

      const panel = requirePanel(harness.root, 91)
      const textarea = panel.querySelector('textarea')
      assert.ok(textarea, 'mode="free_text" must directly render a <textarea>')

      const submitBtn = panel.querySelector('[data-ny-submit="1"]')!
      assert.ok(submitBtn)
      assert.equal(isElementDisabled(submitBtn), true, 'Empty free_text must disable submit')

      textarea.dispatchInput('   \n\t  ', harness.docListeners)
      await flushUi(15)
      assert.equal(isElementDisabled(submitBtn), true, 'Whitespace-only free_text must keep submit disabled')

      textarea.dispatchInput('Approve hotfix PR and notify SRE channel', harness.docListeners)
      await flushUi(15)
      assert.equal(isElementDisabled(submitBtn), false, 'Valid free_text must enable submit')

      submitBtn.dispatchClick(harness.docListeners)
      await flushUi(25)

      assert.equal(harness.replyRequests.length, 1)
      const req = harness.replyRequests[0]
      assert.equal(req.mode, 'free_text')
      assert.equal(req.expectedVersion, 5)
      assert.equal(req.expectedAskEventId, 'evt-free-91')
      assert.equal(req.customText?.trim(), 'Approve hotfix PR and notify SRE channel')
      assert.equal(validateAndFormatNeedsYouReply(detail91, req).ok, true)
    } finally {
      harness.cleanup()
    }
  })
})

// ============================================================================
// Suite 3: Attachment & HTML Diff Two-Step Confirmation Guardrail
// ============================================================================

describe('PR-B 3: Attachment & HTML diff two-step confirmation guardrail', () => {
  it('3.1 shows [data-ny-attachment-jump="1"] for image/file/html attachments, redacts local paths, wires focusNeedsYou, and requires 2 clicks to submit unviewed', async () => {
    const grp = makeGroup({ id: 'grp-ops', name: 'Release Ops' })
    const cases: Array<{
      itemNumber: number
      attachments: FleetItemDetailSuccess['attachments']
      label: string
    }> = [
      {
        itemNumber: 42,
        attachments: { imageCount: 2, fileCount: 0, htmlRefCount: 0, names: ['before.png', 'after.png'] },
        label: 'imageCount > 0'
      },
      {
        itemNumber: 43,
        attachments: { imageCount: 0, fileCount: 1, htmlRefCount: 0, names: ['schema-diff.sql'] },
        label: 'fileCount > 0'
      },
      {
        itemNumber: 44,
        attachments: { imageCount: 0, fileCount: 0, htmlRefCount: 1, names: ['before-after.html'] },
        label: 'htmlRefCount > 0'
      }
    ]

    for (const c of cases) {
      const nyItem = makeNeedsYouItem({
        uid: `ny-att-${c.itemNumber}`,
        number: c.itemNumber,
        title: `Inspect visual diff (${c.label})`,
        chatId: `chat-att-${c.itemNumber}`
      })
      const bot = makeBot({
        id: `bot-att-${c.itemNumber}`,
        name: 'Visual Reviewer',
        groupId: grp.id,
        needsYouItems: [nyItem]
      })
      const detail = makeItemDetailSuccess({
        botId: bot.id,
        itemNumber: c.itemNumber,
        version: 4,
        askEventId: `evt-att-${c.itemNumber}`,
        attachments: c.attachments
      })

      const harness = await mountBotFleetApp({
        snapshot: makeSnapshot({ groups: [grp], bots: [bot], viewMode: 'deck' }),
        itemDetailHandler: () => detail
      })

      try {
        requireToggleAndOpen(harness, c.itemNumber)
        await flushUi(30)

        const panel = requirePanel(harness.root, c.itemNumber)
        const jumpCapsule = panel.querySelector('[data-ny-attachment-jump="1"]')
        assert.ok(jumpCapsule, `Expected [data-ny-attachment-jump="1"] when ${c.label}`)

        // Security red line: zero local absolute paths anywhere in panel text or attributes
        assertNoLocalAbsPathInDom(panel)

        // Select an option WITHOUT viewing attachments yet -> 1st submit enters confirmation (0 RPC)
        const opt1 = panel.querySelector('[data-ny-opt-q="0"][data-ny-opt-idx="1"]')!
        activateOption(opt1, panel, harness.docListeners)
        await flushUi(15)

        const submitBtn = panel.querySelector('[data-ny-submit="1"]')!
        submitBtn.dispatchClick(harness.docListeners)
        await flushUi(20)
        assert.equal(
          harness.replyRequests.length,
          0,
          `Unviewed attachment (${c.label}): 1st submit click must enter confirmation without calling fleet.replyNeedsYou`
        )

        // Clicking [data-ny-attachment-jump="1"] invokes fleet.focusNeedsYou
        jumpCapsule.dispatchClick(harness.docListeners)
        await flushUi(15)
        assert.equal(
          harness.focusNeedsYouRequests.length,
          1,
          `Clicking [data-ny-attachment-jump="1"] (${c.label}) must call fleet.focusNeedsYou`
        )
        assert.equal(harness.focusNeedsYouRequests[0].botId, bot.id)

        // 2nd submit click executes actual send
        const submitBtn2 = panel.querySelector('[data-ny-submit="1"]')!
        submitBtn2.dispatchClick(harness.docListeners)
        await flushUi(25)
        assert.equal(
          harness.replyRequests.length,
          1,
          `2nd submit click (${c.label}) must invoke fleet.replyNeedsYou exactly once`
        )
      } finally {
        harness.cleanup()
      }
    }
  })

  it('3.2 hides [data-ny-attachment-jump="1"] and submits on 1st click when all attachment counts are 0', async () => {
    const grp = makeGroup({ id: 'grp-ops', name: 'Release Ops' })
    const item45 = makeNeedsYouItem({ uid: 'ny-no-att-45', number: 45, title: 'Plain text decision' })
    const bot = makeBot({
      id: 'bot-no-att',
      name: 'Plain Reviewer',
      groupId: grp.id,
      needsYouItems: [item45]
    })
    const detail = makeItemDetailSuccess({
      botId: bot.id,
      itemNumber: 45,
      version: 3,
      askEventId: 'evt-no-att-45',
      attachments: { imageCount: 0, fileCount: 0, htmlRefCount: 0, names: [] }
    })

    const harness = await mountBotFleetApp({
      snapshot: makeSnapshot({ groups: [grp], bots: [bot], viewMode: 'deck' }),
      itemDetailHandler: () => detail
    })

    try {
      requireToggleAndOpen(harness, 45)
      await flushUi(30)

      const panel = requirePanel(harness.root, 45)
      assert.equal(
        panel.querySelector('[data-ny-attachment-jump="1"]'),
        null,
        'Zero attachments must not render [data-ny-attachment-jump="1"]'
      )

      activateOption(panel.querySelector('[data-ny-opt-q="0"][data-ny-opt-idx="1"]')!, panel, harness.docListeners)
      await flushUi(15)

      panel.querySelector('[data-ny-submit="1"]')!.dispatchClick(harness.docListeners)
      await flushUi(25)

      assert.equal(
        harness.replyRequests.length,
        1,
        'Zero attachments must submit immediately on 1st submit click'
      )
    } finally {
      harness.cleanup()
    }
  })
})

// ============================================================================
// Suite 4: Dispatched Transition, Single-Open, Cross-View Sync & 2s Polling
// ============================================================================

describe('PR-B 4: Dispatched receipt, 45-60s timeout, draft preservation, single-open gate, cross-view sync & 2s poll', () => {
  it('4.1 locks form during submitting (double-click = 1 RPC) and converges to dispatched_waiting receipt with hidden submit & preserved native jump', async () => {
    const grp = makeGroup({ id: 'grp-ops', name: 'Release Ops' })
    const item42 = makeNeedsYouItem({ uid: 'ny-sub-42', number: 42, title: 'Lock submit double-click' })
    const bot = makeBot({
      id: 'bot-sub',
      name: 'Submit Guard',
      groupId: grp.id,
      needsYouItems: [item42]
    })
    const detail42 = makeItemDetailSuccess({
      botId: bot.id,
      itemNumber: 42,
      version: 8,
      askEventId: 'evt-sub-42'
    })
    const replyDeferred = createDeferred<FleetReplyNeedsYouResponse>()

    const harness = await mountBotFleetApp({
      snapshot: makeSnapshot({ groups: [grp], bots: [bot], viewMode: 'deck' }),
      itemDetailHandler: () => detail42,
      replyNeedsYouHandler: () => replyDeferred.promise
    })

    try {
      requireToggleAndOpen(harness, 42)
      await flushUi(30)

      const panel = requirePanel(harness.root, 42)
      activateOption(panel.querySelector('[data-ny-opt-q="0"][data-ny-opt-idx="1"]')!, panel, harness.docListeners)
      await flushUi(15)

      const submitBtn = panel.querySelector('[data-ny-submit="1"]')!
      // Double-click rapidly while in-flight
      submitBtn.dispatchClick(harness.docListeners)
      submitBtn.dispatchClick(harness.docListeners)
      await flushUi(15)

      assert.equal(harness.replyRequests.length, 1, 'Double-click during submit must send strictly 1 RPC')
      assert.equal(
        panel.getAttribute('data-ny-phase'),
        'submitting',
        'Panel must enter data-ny-phase="submitting" while reply RPC is in-flight'
      )
      assert.equal(isElementDisabled(submitBtn), true, 'Submit button must be locked during submitting')

      // Resolve with code: 'sent'
      replyDeferred.resolve({
        ok: true,
        code: 'sent',
        sentAt: BASE_NOW + 500,
        requestId: 'req-42-once'
      })
      await flushUi(30)

      const receipt = harness.root.querySelector('[data-ny-receipt="42"]')
      assert.ok(receipt, 'Successful send must render cyan dashed receipt [data-ny-receipt="42"]')

      const dispatchedPhaseEl = harness.root.querySelector('[data-ny-phase="dispatched_waiting"]')
      assert.ok(
        dispatchedPhaseEl,
        'Successful send must transition to data-ny-phase="dispatched_waiting"'
      )

      const panelAfter = harness.root.querySelector('[data-ny-reply-panel="42"]')
      if (panelAfter) {
        assert.equal(panelAfter.getAttribute('data-ny-phase'), 'dispatched_waiting')
        const visibleSubmit = panelAfter.querySelector('[data-ny-submit="1"]')
        assert.ok(
          !visibleSubmit || visibleSubmit.hidden,
          'Primary submit button must be hidden in dispatched_waiting to prevent duplicate send'
        )
      }

      const nativeJump = harness.root.querySelector('[data-ny-native-jump="1"]')
      assert.ok(nativeJump, 'Native jump button [data-ny-native-jump="1"] must remain available after send')
    } finally {
      harness.cleanup()
    }
  })

  it('4.2 hydrates existing pendingReply straight into dispatched_waiting and shows honest 45-60s timeout guidance without blind resend', async () => {
    const grp = makeGroup({ id: 'grp-ops', name: 'Release Ops' })
    const item55 = makeNeedsYouItem({ uid: 'ny-pend-55', number: 55, title: 'Already sent reply' })
    const bot = makeBot({
      id: 'bot-pend',
      name: 'Waiting Bot',
      groupId: grp.id,
      needsYouItems: [item55]
    })
    const detailWithPending = makeItemDetailSuccess({
      botId: bot.id,
      itemNumber: 55,
      version: 6,
      askEventId: 'evt-pend-55',
      pendingReply: {
        askEventId: 'evt-pend-55',
        sentAt: BASE_NOW
      }
    })

    const harness = await mountBotFleetApp({
      snapshot: makeSnapshot({ groups: [grp], bots: [bot], viewMode: 'deck' }),
      useVirtualLongTimers: true,
      itemDetailHandler: () => detailWithPending
    })

    try {
      requireToggleAndOpen(harness, 55)
      await flushUi(30)

      const panel = requirePanel(harness.root, 55)
      assert.equal(
        panel.getAttribute('data-ny-phase'),
        'dispatched_waiting',
        'Existing pendingReply from fleet.itemDetail must hydrate directly into dispatched_waiting'
      )
      assert.ok(
        harness.root.querySelector('[data-ny-receipt="55"]'),
        'Hydrated pendingReply must render [data-ny-receipt="55"]'
      )

      const beforeTimeoutText = (harness.root.querySelector('[data-ny-receipt="55"]')?.textContent ?? '') +
        panel.textContent

      // Advance deterministic fake clock past 60s (0 real sleep!) and trigger a normal patch tick
      await harness.advanceTime(61_000)
      harness.emitPatch({
        seq: 2,
        generatedAt: harness.now(),
        updatedBots: [{ ...bot, lastActivityAt: harness.now() - 500 }],
        removedBotIds: [],
        summary: computeSummary([bot])
      })
      await flushUi(25)

      const panelAfter = harness.root.querySelector('[data-ny-reply-panel="55"]')
      const receiptAfter = harness.root.querySelector('[data-ny-receipt="55"]')
      const afterTimeoutText = (receiptAfter?.textContent ?? '') + (panelAfter?.textContent ?? '')

      // Timeout prompt must surface additional guidance pointing to native chat (↗)
      assert.notEqual(
        afterTimeoutText,
        beforeTimeoutText,
        'Staying in dispatched_waiting > 60s must surface timeout guidance'
      )
      assert.ok(
        harness.root.querySelector('[data-ny-native-jump="1"]'),
        'Timeout guidance must preserve native jump ↗ button'
      )

      // Strictly ZERO blind one-click resend button ([data-ny-submit="1"]) in timeout state
      const submitAfter = panelAfter?.querySelector('[data-ny-submit="1"]')
      assert.ok(
        !submitAfter || submitAfter.hidden,
        '45-60s timeout state must NEVER show a blind one-click resend button'
      )
      assert.equal(harness.replyRequests.length, 0, 'Timeout must never auto-resend')
    } finally {
      harness.cleanup()
    }
  })

  it('4.3 preserves unsent draft with 0 auto-retries across stale_version, stale_ask, chat_unmounted, send_uncertain, send_error & load_error', async () => {
    const grp = makeGroup({ id: 'grp-ops', name: 'Release Ops' })

    // Subcase A & B: stale_version & stale_ask
    for (const staleCode of ['stale_version', 'stale_ask'] as const) {
      const ny = makeNeedsYouItem({ uid: `ny-${staleCode}`, number: 61, title: `Handle ${staleCode}` })
      const bot = makeBot({ id: `bot-${staleCode}`, name: 'Stale Bot', groupId: grp.id, needsYouItems: [ny] })
      const initialDetail = makeItemDetailSuccess({
        botId: bot.id,
        itemNumber: 61,
        version: 4,
        askEventId: 'evt-stale-v1'
      })
      const refreshedDetail = makeItemDetailSuccess({
        botId: bot.id,
        itemNumber: 61,
        version: 5,
        askEventId: staleCode === 'stale_ask' ? 'evt-stale-v2' : 'evt-stale-v1'
      })
      let detailCalls = 0

      const harness = await mountBotFleetApp({
        snapshot: makeSnapshot({ groups: [grp], bots: [bot], viewMode: 'deck' }),
        useVirtualLongTimers: true,
        itemDetailHandler: () => {
          detailCalls += 1
          return detailCalls === 1 ? initialDetail : refreshedDetail
        },
        replyNeedsYouHandler: () => ({
          ok: false,
          code: staleCode,
          refreshedDetail,
          error: `Simulated ${staleCode}`
        })
      })

      try {
        requireToggleAndOpen(harness, 61)
        await flushUi(30)

        const panel = requirePanel(harness.root, 61)
        const opt1 = panel.querySelector('[data-ny-opt-q="0"][data-ny-opt-idx="1"]')!
        activateOption(opt1, panel, harness.docListeners)
        const noteToggle = panel.querySelector('[data-ny-note-toggle="1"]')!
        noteToggle.dispatchClick(harness.docListeners)
        await flushUi(10)
        findTextInputInPanel(panel).dispatchInput('Keep my unsent rationale', harness.docListeners)
        await flushUi(10)

        panel.querySelector('[data-ny-submit="1"]')!.dispatchClick(harness.docListeners)
        await flushUi(25)
        await harness.advanceTime(5_000)

        assert.equal(harness.replyRequests.length, 1, `${staleCode}: must perform 0 automatic retries`)
        assert.equal(panel.getAttribute('data-ny-phase'), 'stale_conflict')
        const banner = panel.querySelector('[data-ny-banner="stale"]')
        assert.ok(banner, `${staleCode}: must render [data-ny-banner="stale"]`)
        const reloadBtn = banner.querySelector('button')
        assert.ok(reloadBtn, `${staleCode}: stale banner must include a reload latest action button`)

        // Draft MUST be preserved untouched!
        const opt1After = panel.querySelector('[data-ny-opt-q="0"][data-ny-opt-idx="1"]')!
        assert.equal(isOptionSelected(opt1After), true, `${staleCode}: selected option draft must be preserved`)
        assert.equal(
          findTextInputInPanel(panel).value,
          'Keep my unsent rationale',
          `${staleCode}: typed note draft must be preserved`
        )
      } finally {
        harness.cleanup()
      }
    }

    // Subcase C & D: chat_unmounted & send_uncertain
    for (const [errCode, bannerType] of [
      ['chat_unmounted', 'unmounted'],
      ['send_uncertain', 'uncertain']
    ] as const) {
      const ny = makeNeedsYouItem({ uid: `ny-${errCode}`, number: 62, title: `Handle ${errCode}` })
      const bot = makeBot({ id: `bot-${errCode}`, name: 'Guard Bot', groupId: grp.id, needsYouItems: [ny] })
      const detail = makeItemDetailSuccess({
        botId: bot.id,
        itemNumber: 62,
        version: 4,
        askEventId: `evt-${errCode}`
      })

      const harness = await mountBotFleetApp({
        snapshot: makeSnapshot({ groups: [grp], bots: [bot], viewMode: 'deck' }),
        useVirtualLongTimers: true,
        itemDetailHandler: () => detail,
        replyNeedsYouHandler: () => ({
          ok: false,
          code: errCode,
          error: `Simulated ${errCode}`
        })
      })

      try {
        requireToggleAndOpen(harness, 62)
        await flushUi(30)

        const panel = requirePanel(harness.root, 62)
        activateOption(panel.querySelector('[data-ny-opt-q="0"][data-ny-opt-idx="2"]')!, panel, harness.docListeners)
        panel.querySelector('[data-ny-note-toggle="1"]')!.dispatchClick(harness.docListeners)
        await flushUi(10)
        findTextInputInPanel(panel).dispatchInput('Draft survives failure', harness.docListeners)
        await flushUi(10)

        panel.querySelector('[data-ny-submit="1"]')!.dispatchClick(harness.docListeners)
        await flushUi(25)
        await harness.advanceTime(5_000)

        assert.equal(harness.replyRequests.length, 1, `${errCode}: strictly 0 automatic retries`)
        const banner = panel.querySelector(`[data-ny-banner="${bannerType}"]`)
        assert.ok(banner, `${errCode}: must render [data-ny-banner="${bannerType}"]`)

        // Native jump guidance must be available
        const jumpBtn =
          banner.querySelector('[data-ny-native-jump="1"]') ??
          panel.querySelector('[data-ny-native-jump="1"]')
        assert.ok(jumpBtn, `${errCode}: must expose native open guidance [data-ny-native-jump="1"]`)

        // Draft preserved
        assert.equal(
          isOptionSelected(panel.querySelector('[data-ny-opt-q="0"][data-ny-opt-idx="2"]')!),
          true,
          `${errCode}: selected option must be preserved`
        )
        assert.equal(
          findTextInputInPanel(panel).value,
          'Draft survives failure',
          `${errCode}: note draft must be preserved`
        )
      } finally {
        harness.cleanup()
      }
    }

    // Subcase E: general send_error & load_error
    {
      const nySend = makeNeedsYouItem({ uid: 'ny-send-err', number: 63, title: 'Send CLI error' })
      const nyLoad = makeNeedsYouItem({ uid: 'ny-load-err', number: 64, title: 'Load CLI error' })
      const bot = makeBot({
        id: 'bot-errs',
        name: 'Error Bot',
        groupId: grp.id,
        needsYouItems: [nySend, nyLoad]
      })

      const harness = await mountBotFleetApp({
        snapshot: makeSnapshot({ groups: [grp], bots: [bot], viewMode: 'deck' }),
        itemDetailHandler: ({ itemNumber }) => {
          if (itemNumber === 64) {
            return { ok: false, code: 'cli_error', error: 'Simulated load failure' }
          }
          return makeItemDetailSuccess({ botId: bot.id, itemNumber: 63, version: 2, askEventId: 'evt-63' })
        },
        replyNeedsYouHandler: () => ({ ok: false, code: 'cli_error', error: 'Simulated send failure' })
      })

      try {
        // send_error
        requireToggleAndOpen(harness, 63)
        await flushUi(30)
        const panel63 = requirePanel(harness.root, 63)
        activateOption(panel63.querySelector('[data-ny-opt-q="0"][data-ny-opt-idx="1"]')!, panel63, harness.docListeners)
        panel63.querySelector('[data-ny-submit="1"]')!.dispatchClick(harness.docListeners)
        await flushUi(25)

        assert.equal(panel63.getAttribute('data-ny-phase'), 'send_error')
        assert.ok(panel63.querySelector('[data-ny-banner="error"]'), 'send_error must render [data-ny-banner="error"]')
        assert.equal(
          isOptionSelected(panel63.querySelector('[data-ny-opt-q="0"][data-ny-opt-idx="1"]')!),
          true,
          'send_error must preserve selected option draft'
        )

        // load_error
        requireToggleAndOpen(harness, 64)
        await flushUi(30)
        const panel64 = requirePanel(harness.root, 64)
        assert.equal(panel64.getAttribute('data-ny-phase'), 'load_error')
        assert.ok(panel64.querySelector('[data-ny-banner="error"]'), 'load_error must render [data-ny-banner="error"]')
      } finally {
        harness.cleanup()
      }
    }
  })

  it('4.4 enforces single-open gate in the same view while preserving the collapsed 1st item draft on re-open', async () => {
    const grp = makeGroup({ id: 'grp-ops', name: 'Release Ops' })
    const item42 = makeNeedsYouItem({ uid: 'ny-gate-42', number: 42, title: 'First open decision' })
    const item77 = makeNeedsYouItem({ uid: 'ny-gate-77', number: 77, title: 'Second open decision' })
    const bot = makeBot({
      id: 'bot-gate',
      name: 'Gatekeeper',
      groupId: grp.id,
      needsYouItems: [item42, item77]
    })

    const harness = await mountBotFleetApp({
      snapshot: makeSnapshot({ groups: [grp], bots: [bot], viewMode: 'deck' }),
      itemDetailHandler: ({ itemNumber }) =>
        makeItemDetailSuccess({
          botId: bot.id,
          itemNumber,
          version: 5,
          askEventId: `evt-gate-${itemNumber}`
        })
    })

    try {
      // Open #42 and enter unsent draft (option 2 + note)
      requireToggleAndOpen(harness, 42)
      await flushUi(30)
      const panel42 = requirePanel(harness.root, 42)
      activateOption(panel42.querySelector('[data-ny-opt-q="0"][data-ny-opt-idx="2"]')!, panel42, harness.docListeners)
      panel42.querySelector('[data-ny-note-toggle="1"]')!.dispatchClick(harness.docListeners)
      await flushUi(10)
      findTextInputInPanel(panel42).dispatchInput('Hold until DB backup completes', harness.docListeners)
      await flushUi(10)

      // Open #77 -> #42 must collapse automatically (single-open gate)
      requireToggleAndOpen(harness, 77)
      await flushUi(30)

      assert.equal(
        harness.root.querySelector('[data-ny-reply-panel="42"]'),
        null,
        'Expanding 2nd item must auto-collapse 1st item (single-open gate)'
      )
      assert.ok(harness.root.querySelector('[data-ny-reply-panel="77"]'))

      // Re-open #42 -> draft (option 2 + note text) MUST be restored!
      requireToggleAndOpen(harness, 42)
      await flushUi(30)

      const reopened42 = requirePanel(harness.root, 42)
      assert.equal(
        harness.root.querySelector('[data-ny-reply-panel="77"]'),
        null,
        'Re-opening 1st item must collapse 2nd item'
      )
      assert.equal(
        isOptionSelected(reopened42.querySelector('[data-ny-opt-q="0"][data-ny-opt-idx="2"]')!),
        true,
        'Collapsed 1st item must restore previously selected option upon re-open'
      )
      assert.equal(
        findTextInputInPanel(reopened42).value,
        'Hold until DB backup completes',
        'Collapsed 1st item must restore previously typed note upon re-open'
      )
    } finally {
      harness.cleanup()
    }
  })

  it('4.5 synchronizes drafts and dispatched_waiting receipts across Deck <-> Kanban <-> Office <-> Gantry <-> Drawer', async () => {
    const grp = makeGroup({ id: 'grp-sync', name: 'Sync Fleet' })
    const item42 = makeNeedsYouItem({ uid: 'ny-sync-42', number: 42, title: 'Cross-view synced decision' })
    const bot = makeBot({
      id: 'bot-sync',
      name: 'Sync Pilot',
      groupId: grp.id,
      state: 'running_needs_you',
      needsYouCount: 1,
      needsYouItems: [item42],
      runningWorkerCount: 1,
      workers: [makeWorker({ id: 'wk-sync-1', state: 'blocked', taskTitle: 'Wait for decision #42' })]
    })

    const harness = await mountBotFleetApp({
      snapshot: makeSnapshot({ groups: [grp], bots: [bot], viewMode: 'deck' }),
      width: 820,
      itemDetailHandler: () =>
        makeItemDetailSuccess({
          botId: bot.id,
          itemNumber: 42,
          version: 9,
          askEventId: 'evt-sync-42'
        })
    })

    try {
      // 1. Create unsent draft in Deck (select option 1 + note)
      requireToggleAndOpen(harness, 42)
      await flushUi(30)
      const deckPanel = requirePanel(harness.root, 42)
      activateOption(deckPanel.querySelector('[data-ny-opt-q="0"][data-ny-opt-idx="1"]')!, deckPanel, harness.docListeners)
      deckPanel.querySelector('[data-ny-note-toggle="1"]')!.dispatchClick(harness.docListeners)
      await flushUi(10)
      findTextInputInPanel(deckPanel).dispatchInput('Cross-surface draft note', harness.docListeners)
      await flushUi(15)

      // 2. Switch to Kanban -> same draft immediately visible
      await harness.switchViewMode('kanban')
      let kanbanPanel = harness.root.querySelector('[data-ny-reply-panel="42"]')
      if (!kanbanPanel) {
        requireToggleAndOpen(harness, 42)
        await flushUi(25)
        kanbanPanel = requirePanel(harness.root, 42)
      }
      assert.equal(
        isOptionSelected(kanbanPanel.querySelector('[data-ny-opt-q="0"][data-ny-opt-idx="1"]')!),
        true,
        'Kanban must immediately reflect unsent option draft from Deck'
      )
      assert.equal(
        findTextInputInPanel(kanbanPanel).value,
        'Cross-surface draft note',
        'Kanban must immediately reflect unsent note draft from Deck'
      )

      // 3. Submit from Kanban -> enters dispatched_waiting
      kanbanPanel.querySelector('[data-ny-submit="1"]')!.dispatchClick(harness.docListeners)
      await flushUi(30)
      assert.ok(harness.root.querySelector('[data-ny-receipt="42"]'), 'Kanban must show receipt after send')

      // 4. Switch to Office -> immediately reflects dispatched state
      await harness.switchViewMode('office')
      const officePlacard = harness.root.querySelector('.bf-office-placard')
      assert.ok(officePlacard, 'Office placard must exist')
      assert.ok(
        officePlacard.classList.contains('bf-office-placard--dispatched') ||
          Boolean(harness.root.querySelector('[data-ny-receipt="42"]')),
        'Office must immediately reflect dispatched_waiting state from Kanban'
      )

      // 5. Switch to Gantry -> immediately reflects RESUMING / dispatched state
      await harness.switchViewMode('gantry')
      const gantryBeacon = harness.root.querySelector('.bf-gantry-pad-beacon')
      assert.ok(gantryBeacon, 'Gantry beacon must exist')
      assert.ok(
        gantryBeacon.classList.contains('is-resuming') ||
          Boolean(harness.root.querySelector('[data-ny-receipt="42"]')),
        'Gantry must immediately reflect dispatched_waiting / RESUMING state'
      )

      // 6. Switch to Deck and open Drawer Tasks tab -> both reflect dispatched receipt
      await harness.switchViewMode('deck')
      assert.ok(harness.root.querySelector('[data-ny-receipt="42"]'), 'Deck must reflect dispatched receipt')

      await harness.openDrawerTasks(bot.id)
      const drawerEl = harness.root.querySelector('.bf-detail-sheet') ?? harness.root
      assert.ok(
        drawerEl.querySelector('[data-ny-receipt="42"]'),
        'Drawer Tasks tab must immediately reflect dispatched receipt'
      )
    } finally {
      harness.cleanup()
    }
  })

  it('4.6 preserves open panel, draft & receipt across 2s polls while askEventId is unchanged, resets on new askEventId, and clears when item leaves needsYouItems', async () => {
    const grp = makeGroup({ id: 'grp-poll', name: 'Polling Fleet' })
    const item42 = makeNeedsYouItem({
      uid: 'ny-poll-42',
      number: 42,
      title: 'Round 1 decision',
      question: 'Approve round 1?'
    })
    const bot = makeBot({
      id: 'bot-poll',
      name: 'Poller Bot',
      groupId: grp.id,
      needsYouItems: [item42]
    })

    let activeDetail = makeItemDetailSuccess({
      botId: bot.id,
      itemNumber: 42,
      version: 6,
      askEventId: 'evt-round-1'
    })

    const harness = await mountBotFleetApp({
      snapshot: makeSnapshot({ groups: [grp], bots: [bot], viewMode: 'deck', seq: 1 }),
      useVirtualLongTimers: true,
      itemDetailHandler: () => activeDetail
    })

    try {
      // Open #42 and enter unsent draft
      requireToggleAndOpen(harness, 42)
      await flushUi(30)
      const panel = requirePanel(harness.root, 42)
      activateOption(panel.querySelector('[data-ny-opt-q="0"][data-ny-opt-idx="1"]')!, panel, harness.docListeners)
      panel.querySelector('[data-ny-note-toggle="1"]')!.dispatchClick(harness.docListeners)
      await flushUi(10)
      findTextInputInPanel(panel).dispatchInput('Survives 2s patch', harness.docListeners)
      await flushUi(10)

      // 2s poll patch with SAME question -> MUST NOT wipe open state or draft
      await harness.advanceTime(2_000)
      harness.emitPatch({
        seq: 2,
        generatedAt: harness.now(),
        updatedBots: [{ ...bot, lastActivityAt: harness.now() - 200 }],
        removedBotIds: [],
        summary: computeSummary([bot])
      })
      await flushUi(20)

      const panelAfterPoll = requirePanel(harness.root, 42)
      assert.equal(
        isOptionSelected(panelAfterPoll.querySelector('[data-ny-opt-q="0"][data-ny-opt-idx="1"]')!),
        true,
        '2s poll patch with unchanged askEventId must preserve selected option'
      )
      assert.equal(
        findTextInputInPanel(panelAfterPoll).value,
        'Survives 2s patch',
        '2s poll patch with unchanged askEventId must preserve typed note'
      )

      // Submit -> dispatched_waiting receipt survives subsequent 2s poll patch
      panelAfterPoll.querySelector('[data-ny-submit="1"]')!.dispatchClick(harness.docListeners)
      await flushUi(25)
      assert.ok(harness.root.querySelector('[data-ny-receipt="42"]'))

      await harness.advanceTime(2_000)
      harness.emitPatch({
        seq: 3,
        generatedAt: harness.now(),
        updatedBots: [{ ...bot, lastActivityAt: harness.now() - 100 }],
        removedBotIds: [],
        summary: computeSummary([bot])
      })
      await flushUi(20)
      assert.ok(
        harness.root.querySelector('[data-ny-receipt="42"]'),
        '2s poll patch with unchanged askEventId must preserve dispatched_waiting receipt'
      )

      // Rotate to a NEW question / askEventId (round 2) -> receipt & draft MUST reset
      activeDetail = makeItemDetailSuccess({
        botId: bot.id,
        itemNumber: 42,
        version: 9,
        askEventId: 'evt-round-2',
        pendingReply: null,
        questions: [
          {
            prompt: 'Round 2 follow-up decision',
            multi: false,
            recommended: 0,
            options: [
              { label: 'Ship phase 2', detail: 'Proceed to next milestone' },
              { label: 'Rollback phase 1', detail: 'Revert changes' }
            ]
          }
        ]
      })
      const botRound2: FleetBotNode = {
        ...bot,
        needsYouItems: [{ ...item42, question: 'Round 2 follow-up decision' }],
        lastActivityAt: harness.now()
      }
      harness.emitPatch({
        seq: 4,
        generatedAt: harness.now(),
        updatedBots: [botRound2],
        removedBotIds: [],
        summary: computeSummary([botRound2])
      })
      await flushUi(25)

      // Trigger toggle if collapsed so fresh detail with evt-round-2 loads
      let round2Panel = harness.root.querySelector('[data-ny-reply-panel="42"]')
      if (!round2Panel || round2Panel.getAttribute('data-ny-phase') === 'dispatched_waiting') {
        const toggle = harness.root.querySelector('[data-ny-toggle="42"]')
        if (toggle) {
          toggle.dispatchClick(harness.docListeners)
          await flushUi(30)
        }
        round2Panel = harness.root.querySelector('[data-ny-reply-panel="42"]')
        if (!round2Panel) {
          requireToggleAndOpen(harness, 42)
          await flushUi(30)
          round2Panel = requirePanel(harness.root, 42)
        }
      }

      assert.equal(
        round2Panel.getAttribute('data-ny-phase'),
        'ready',
        'New askEventId must reset dispatched_waiting back to ready'
      )
      assert.equal(
        isOptionSelected(round2Panel.querySelector('[data-ny-opt-q="0"][data-ny-opt-idx="1"]')!),
        false,
        'New askEventId must clear previous round selection draft'
      )

      // Remove item #42 from needsYouItems -> clears expanded panel & receipt completely
      const botCleared: FleetBotNode = {
        ...bot,
        state: 'running',
        needsYouCount: 0,
        needsYouItems: [],
        inProgressCount: 1,
        lastActivityAt: harness.now() + 2_000
      }
      harness.emitPatch({
        seq: 5,
        generatedAt: harness.now() + 2_000,
        updatedBots: [botCleared],
        removedBotIds: [],
        summary: computeSummary([botCleared])
      })
      await flushUi(25)

      assert.equal(
        harness.root.querySelector('[data-ny-reply-panel="42"]'),
        null,
        'Removing item from needsYouItems must clear expanded panel'
      )
      assert.equal(
        harness.root.querySelector('[data-ny-receipt="42"]'),
        null,
        'Removing item from needsYouItems must clear dispatched receipt'
      )
    } finally {
      harness.cleanup()
    }
  })
})

// ============================================================================
// Suite 5: Five Surface-Specific Contracts (Deck, Kanban, Office, Gantry, Drawer)
// ============================================================================

describe('PR-B 5: Five surface-specific visual & interaction contracts', () => {
  it('5.1 Deck/Kanban surface: expands inline inside urgent card, ↗ native jump does NOT expand (0 itemDetail), and post-send converges to dispatched receipt', async () => {
    const grp = makeGroup({ id: 'grp-deck', name: 'Deck Squad' })
    const item42 = makeNeedsYouItem({ uid: 'ny-deck-42', number: 42, title: 'Deck inline reply' })
    const bot = makeBot({ id: 'bot-deck', name: 'Deck Lead', groupId: grp.id, needsYouItems: [item42] })

    const harness = await mountBotFleetApp({
      snapshot: makeSnapshot({ groups: [grp], bots: [bot], viewMode: 'deck' }),
      itemDetailHandler: () => makeItemDetailSuccess({ botId: bot.id, itemNumber: 42, version: 5, askEventId: 'evt-deck-42' })
    })

    try {
      const card =
        harness.root.querySelector(`[data-ny-bot-id="${bot.id}"]`) ??
        harness.root.querySelector(`[data-bot-id="${bot.id}"]`)
      assert.ok(card, 'Expected bot urgent card')

      // Clicking ↗ ([data-ny-native-jump="1"]) must jump without expanding
      const nativeJump = card.querySelector('[data-ny-native-jump="1"]')
      assert.ok(nativeJump, 'Needs_you item must expose [data-ny-native-jump="1"] (↗)')
      nativeJump.dispatchClick(harness.docListeners)
      await flushUi(20)

      assert.equal(harness.focusNeedsYouRequests.length, 1, 'Clicking ↗ must call fleet.focusNeedsYou')
      assert.equal(harness.itemDetailRequests.length, 0, 'Clicking ↗ must NOT call fleet.itemDetail')
      assert.equal(
        card.querySelector('[data-ny-reply-panel="42"]'),
        null,
        'Clicking ↗ must NOT expand inline reply panel'
      )

      // Expand inside card via toggle, select & submit -> converges to dispatched receipt
      requireToggleAndOpen(harness, 42, card)
      await flushUi(30)

      const panel = requirePanel(card, 42)
      activateOption(panel.querySelector('[data-ny-opt-q="0"][data-ny-opt-idx="0"]')!, panel, harness.docListeners)
      panel.querySelector('[data-ny-submit="1"]')!.dispatchClick(harness.docListeners)
      await flushUi(25)

      const receipt = card.querySelector('[data-ny-receipt="42"]')
      assert.ok(receipt, 'Card must render [data-ny-receipt="42"] after send')
      assert.ok(
        receipt.classList.contains('is-dispatched') ||
          card.classList.contains('bf-kanban-card--dispatched') ||
          Boolean(card.querySelector('.is-dispatched')),
        'Card must converge to dispatched receipt state after send'
      )
    } finally {
      harness.cleanup()
    }
  })

  it('5.2 Kanban: Urgent L2 needs_you card expands in-place with single-open gate and switches to .bf-kanban-card--dispatched after send', async () => {
    const grp = makeGroup({ id: 'grp-kb', name: 'Kanban Squad' })
    const item42 = makeNeedsYouItem({ uid: 'ny-kb-42', number: 42, title: 'Kanban urgent decision A' })
    const item43 = makeNeedsYouItem({ uid: 'ny-kb-43', number: 43, title: 'Kanban urgent decision B' })
    const bot = makeBot({
      id: 'bot-kb',
      name: 'Kanban Lead',
      groupId: grp.id,
      needsYouItems: [item42, item43]
    })

    const harness = await mountBotFleetApp({
      snapshot: makeSnapshot({ groups: [grp], bots: [bot], viewMode: 'kanban' }),
      width: 820,
      itemDetailHandler: ({ itemNumber }) =>
        makeItemDetailSuccess({ botId: bot.id, itemNumber, version: 6, askEventId: `evt-kb-${itemNumber}` })
    })

    try {
      const urgentSection = harness.root.querySelector('.bf-kanban-section--urgent')
      assert.ok(urgentSection, 'Expected Kanban Urgent L2 section')

      // Expand #42 in-place
      requireToggleAndOpen(harness, 42, urgentSection)
      await flushUi(30)
      assert.ok(urgentSection.querySelector('[data-ny-reply-panel="42"]'), 'Urgent L2 card #42 must expand in-place')

      // Expand #43 -> enforces single-open gate (#42 collapses)
      requireToggleAndOpen(harness, 43, urgentSection)
      await flushUi(30)
      assert.equal(
        urgentSection.querySelector('[data-ny-reply-panel="42"]'),
        null,
        'Kanban Urgent L2 must enforce single-open gate'
      )
      const panel43 = requirePanel(urgentSection, 43)

      // Submit #43 -> card transitions to .bf-kanban-card--dispatched
      activateOption(panel43.querySelector('[data-ny-opt-q="0"][data-ny-opt-idx="1"]')!, panel43, harness.docListeners)
      panel43.querySelector('[data-ny-submit="1"]')!.dispatchClick(harness.docListeners)
      await flushUi(30)

      assert.ok(
        urgentSection.querySelector('.bf-kanban-card--dispatched'),
        'Sent Kanban Urgent L2 card must transition to .bf-kanban-card--dispatched'
      )
      assert.ok(
        urgentSection.querySelector('[data-ny-receipt="43"]'),
        'Sent Kanban Urgent L2 card must display [data-ny-receipt="43"]'
      )
    } finally {
      harness.cleanup()
    }
  })

  it('5.3 Office: .bf-office-placard is a clickable button (not aria-hidden), mounts panel in top-level .bf-office-stage slot for wide/narrow, and marks .bf-office-placard--dispatched after send', async () => {
    const grp = makeGroup({ id: 'grp-off', name: 'Office Wing' })
    const item42 = makeNeedsYouItem({ uid: 'ny-off-42', number: 42, title: 'Office desk signoff' })
    const bot = makeBot({ id: 'bot-off', name: 'Office Architect', groupId: grp.id, needsYouItems: [item42] })

    const harness = await mountBotFleetApp({
      snapshot: makeSnapshot({ groups: [grp], bots: [bot], viewMode: 'office' }),
      width: 720,
      itemDetailHandler: () =>
        makeItemDetailSuccess({ botId: bot.id, itemNumber: 42, version: 4, askEventId: 'evt-off-42' })
    })

    try {
      const stage = harness.root.querySelector('.bf-office-stage')
      assert.ok(stage, 'Expected .bf-office-stage')
      const grid = stage.querySelector('.bf-office-grid')
      assert.ok(grid, 'Expected .bf-office-grid inside .bf-office-stage')

      const placard = stage.querySelector('.bf-office-placard')
      assert.ok(placard, 'Expected .bf-office-placard for needs_you bot')
      assert.equal(
        placard.tagName,
        'BUTTON',
        '.bf-office-placard must be a clickable <button> element'
      )
      assert.notEqual(
        placard.getAttribute('aria-hidden'),
        'true',
        '.bf-office-placard must NOT have aria-hidden="true"'
      )

      // Wide viewport (>= 560px): clicking placard opens reply panel in top-level slot outside .bf-office-grid
      placard.dispatchClick(harness.docListeners)
      await flushUi(30)

      const widePanel = requirePanel(stage, 42)
      assert.equal(
        grid.contains(widePanel),
        false,
        'Office reply bubble card must mount in a top-level slot under .bf-office-stage (outside .bf-office-grid)'
      )
      assert.equal(stage.dataset.officeLayout, 'wide')

      // Narrow viewport (< 560px): transitions cleanly to narrow bottom-dock layout while keeping panel open
      harness.setWidth(360)
      await flushUi(25)

      const narrowPanel = requirePanel(stage, 42)
      assert.equal(stage.dataset.officeLayout, 'narrow')
      assert.equal(
        grid.contains(narrowPanel),
        false,
        'Office narrow bottom dock must remain mounted in top-level .bf-office-stage slot'
      )

      // Submit reply -> placard transitions to .bf-office-placard--dispatched
      activateOption(narrowPanel.querySelector('[data-ny-opt-q="0"][data-ny-opt-idx="0"]')!, narrowPanel, harness.docListeners)
      narrowPanel.querySelector('[data-ny-submit="1"]')!.dispatchClick(harness.docListeners)
      await flushUi(30)

      const updatedPlacard = stage.querySelector('.bf-office-placard')
      assert.ok(updatedPlacard, 'Office placard must remain present in dispatched state')
      assert.ok(
        updatedPlacard.classList.contains('bf-office-placard--dispatched'),
        'Sent Office placard must transition to .bf-office-placard--dispatched'
      )
    } finally {
      harness.cleanup()
    }
  })

  it('5.4 Gantry: clicking T-HOLD beacon or held stage chip opens console below .bf-gantry-canvas-wrap (0 persistent rAF), and post-send switches beacon to RESUMING (.is-resuming)', async () => {
    const grp = makeGroup({ id: 'grp-gan', name: 'Launch Ops' })
    const item42 = makeNeedsYouItem({ uid: 'ny-gan-42', number: 42, title: 'Clear launch hold' })
    const bot = makeBot({
      id: 'bot-gan',
      name: 'Pad Commander',
      groupId: grp.id,
      state: 'running_needs_you',
      needsYouCount: 1,
      needsYouItems: [item42],
      runningWorkerCount: 1,
      workers: [makeWorker({ id: 'wk-gan-1', state: 'blocked', taskTitle: 'Stage 1 ignition hold' })]
    })

    const harness = await mountBotFleetApp({
      snapshot: makeSnapshot({ groups: [grp], bots: [bot], viewMode: 'gantry' }),
      width: 820,
      deferRaf: true,
      reducedMotion: true,
      itemDetailHandler: () =>
        makeItemDetailSuccess({ botId: bot.id, itemNumber: 42, version: 10, askEventId: 'evt-gan-42' })
    })

    try {
      harness.flushRaf(6)
      const padCard = harness.root.querySelector('.bf-gantry-pad-card')
      assert.ok(padCard, 'Expected .bf-gantry-pad-card')
      const canvasWrap = padCard.querySelector('.bf-gantry-canvas-wrap')
      assert.ok(canvasWrap, 'Expected .bf-gantry-canvas-wrap')

      // 1. Clicking held stage chip opens release console below canvas wrap
      const holdChip = padCard.querySelector('.bf-gantry-stage-chip.is-hold')
      assert.ok(holdChip, 'Expected held stage chip .bf-gantry-stage-chip.is-hold')
      holdChip.dispatchClick(harness.docListeners)
      await flushUi(30)
      harness.flushRaf(6)

      const panelFromChip = requirePanel(padCard, 42)
      assert.equal(
        canvasWrap.contains(panelFromChip),
        false,
        'Gantry release console must NOT cover or mount inside .bf-gantry-canvas-wrap'
      )
      const wrapIdx = padCard.children.indexOf(canvasWrap)
      const panelChildIdx = padCard.children.findIndex((ch) => ch === panelFromChip || ch.contains(panelFromChip))
      assert.ok(
        wrapIdx >= 0 && panelChildIdx > wrapIdx,
        'Gantry release console must be positioned below .bf-gantry-canvas-wrap'
      )

      // 2. Clicking T-HOLD beacon toggles / opens release console
      const beacon = padCard.querySelector('.bf-gantry-pad-beacon.is-hold')
      assert.ok(beacon, 'Expected T-HOLD beacon .bf-gantry-pad-beacon.is-hold')
      beacon.dispatchClick(harness.docListeners)
      await flushUi(20)
      harness.flushRaf(6)
      if (!padCard.querySelector('[data-ny-reply-panel="42"]')) {
        // First click collapsed the already-open panel; click again to verify beacon opens it
        beacon.dispatchClick(harness.docListeners)
        await flushUi(30)
        harness.flushRaf(6)
      }
      const panel = requirePanel(padCard, 42)

      // 0 persistent rAF loop while expanded (6 frames is plenty to drain one-shot scheduleRender)
      harness.flushRaf(6)
      assert.equal(
        harness.getPendingRafCount(),
        0,
        'Gantry release console must maintain 0 persistent rAF loops'
      )

      // 3. Submit -> beacon immediately transitions to RESUMING (.is-resuming) + single-line receipt
      activateOption(panel.querySelector('[data-ny-opt-q="0"][data-ny-opt-idx="1"]')!, panel, harness.docListeners)
      panel.querySelector('[data-ny-submit="1"]')!.dispatchClick(harness.docListeners)
      await flushUi(30)
      harness.flushRaf(6)

      const updatedBeacon = padCard.querySelector('.bf-gantry-pad-beacon')
      assert.ok(updatedBeacon, 'Expected gantry beacon after send')
      assert.ok(
        updatedBeacon.classList.contains('is-resuming'),
        'Gantry beacon must immediately gain .is-resuming class after reply is sent'
      )
      assert.match(
        updatedBeacon.textContent,
        /RESUMING/i,
        `Gantry beacon text must immediately switch to RESUMING (got "${updatedBeacon.textContent}")`
      )
      assert.ok(
        padCard.querySelector('[data-ny-receipt="42"]'),
        'Gantry pad must converge to single-line telemetry receipt [data-ny-receipt="42"]'
      )
      assert.equal(
        harness.getPendingRafCount(),
        0,
        'Gantry post-send state must keep 0 persistent rAF loops'
      )
    } finally {
      harness.cleanup()
    }
  })

  it('5.5 Drawer (CardDetailController): Tasks tab exposes all >=5 needsYouItems without hard 4-item cut, widens up to <=388px on wide viewport (>=560px), and stays <=300px at 320px', async () => {
    const grp = makeGroup({ id: 'grp-drw', name: 'Drawer Ops' })
    const sixItems = [42, 43, 44, 45, 46, 47].map((n) =>
      makeNeedsYouItem({
        uid: `ny-drw-${n}`,
        number: n,
        title: `Drawer decision #${n}`,
        question: `Confirm item #${n}?`
      })
    )
    const bot = makeBot({
      id: 'bot-drw',
      name: 'Drawer Pilot',
      groupId: grp.id,
      state: 'needs_you',
      needsYouCount: 6,
      needsYouItems: sixItems
    })

    const harness = await mountBotFleetApp({
      snapshot: makeSnapshot({ groups: [grp], bots: [bot], viewMode: 'deck' }),
      width: 820,
      itemDetailHandler: ({ itemNumber }) =>
        makeItemDetailSuccess({
          botId: bot.id,
          itemNumber,
          version: 3,
          askEventId: `evt-drw-${itemNumber}`
        })
    })

    try {
      await harness.openDrawerTasks(bot.id)
      const drawer = harness.root.querySelector('.bf-detail-sheet') ?? harness.root.querySelector('.bf-detail-flight')
      assert.ok(drawer, 'Expected open Drawer sheet')

      // If Drawer collapses >4 items behind an expand-more button, clicking it must reveal items #46 and #47
      if (!drawer.querySelector('[data-ny-toggle="47"]')) {
        const expandBtn = drawer
          .querySelectorAll('button')
          .find((b) => /\+\s*2|more|展開|更多/i.test(b.textContent) && !b.hasAttribute('data-ny-toggle'))
        if (expandBtn) {
          expandBtn.dispatchClick(harness.docListeners)
          await flushUi(20)
        }
      }

      for (const num of [42, 43, 44, 45, 46, 47]) {
        assert.ok(
          drawer.querySelector(`[data-ny-toggle="${num}"]`),
          `Drawer Tasks tab must make item #${num} reachable (no hard 4-item dead-end)`
        )
      }

      // Expand item #47 on wide viewport (>= 560px) -> drawer widens (>304px and <=388px)
      requireToggleAndOpen(harness, 47, drawer)
      await flushUi(30)
      requirePanel(drawer, 47)

      const flightEl = harness.root.querySelector('.bf-detail-flight')
      assert.ok(flightEl, 'Expected .bf-detail-flight container')
      const wideWidth = Number.parseFloat(flightEl.style.width || '0')
      assert.ok(
        wideWidth > 304 && wideWidth <= 388,
        `Wide viewport (>=560px) expanded drawer width must widen into (304, 388]px, got ${wideWidth}px`
      )

      // Shrink viewport to 320px -> drawer width MUST stay <= 300px
      harness.setWidth(320)
      await flushUi(25)
      const narrowWidth = Number.parseFloat(flightEl.style.width || '0')
      assert.ok(
        narrowWidth > 0 && narrowWidth <= 300,
        `320px narrow viewport drawer width must stay <= 300px, got ${narrowWidth}px`
      )
    } finally {
      harness.cleanup()
    }
  })
})

// ============================================================================
// Suite 6: Static Engineering, Security, CSS Themes, 11 Locales & Permissions
// ============================================================================

describe('PR-B 6: Module exports, 0 XSS sinks, CSS perf & 5 themes, 11-locale parity & 0 new permissions', () => {
  it('6.1 exports NeedsYouReplyStore and NeedsYouReplyPanel/factory from src/panel/needs-you-reply.ts and enforces 0 XSS sinks across reply & 5 surface files', async () => {
    const mod = await loadNeedsYouReplyModule()
    assert.equal(
      typeof mod.NeedsYouReplyStore,
      'function',
      'src/panel/needs-you-reply.ts must export NeedsYouReplyStore'
    )
    const panelFactory =
      mod.NeedsYouReplyPanel ?? mod.renderNeedsYouReplyPanel ?? mod.createNeedsYouReplyPanel
    assert.equal(
      typeof panelFactory,
      'function',
      'src/panel/needs-you-reply.ts must export NeedsYouReplyPanel (or render factory)'
    )

    for (const filePath of SURFACE_SOURCE_FILES) {
      assert.ok(fs.existsSync(filePath), `Expected source file ${path.relative(REPO_ROOT, filePath)}`)
      const code = stripJsComments(fs.readFileSync(filePath, 'utf8'))
      assert.equal(
        /\b(?:innerHTML|outerHTML|insertAdjacentHTML)\b/.test(code),
        false,
        `Security Red Line: 0 innerHTML / outerHTML / insertAdjacentHTML allowed in ${path.relative(REPO_ROOT, filePath)}`
      )
    }
  })

  it('6.2 enforces 0 backdrop-filter and 0 transition:all in reply CSS, preserves styles.css budget, and defines --bf-ny-* tokens across all 5 themes', () => {
    const cssFiles = collectCssFiles(PANEL_DIR)
    assert.ok(cssFiles.length > 0, 'Expected CSS files in src/panel/')

    // If dedicated needs-you-reply.css exists, verify index.html links it and 0 backdrop-filter / transition:all
    if (fs.existsSync(NEEDS_YOU_REPLY_CSS_FILE)) {
      const indexHtml = fs.readFileSync(PANEL_INDEX_HTML_FILE, 'utf8')
      const linked =
        /<link\b[^>]*rel=["']stylesheet["'][^>]*href=["'](?:\.\/)?needs-you-reply\.css["'][^>]*>/i.test(
          indexHtml
        ) ||
        /<link\b[^>]*href=["'](?:\.\/)?needs-you-reply\.css["'][^>]*rel=["']stylesheet["'][^>]*>/i.test(
          indexHtml
        )
      assert.ok(linked, 'src/panel/index.html must link ./needs-you-reply.css when split out')

      const cleanNyCss = stripCssComments(fs.readFileSync(NEEDS_YOU_REPLY_CSS_FILE, 'utf8'))
      assert.equal(
        /(?:-webkit-)?backdrop-filter\s*:/i.test(cleanNyCss),
        false,
        'CSS Red Line: 0 backdrop-filter in src/panel/needs-you-reply.css'
      )
      assert.equal(
        /\btransition(?:-property)?\s*:\s*[^;{}]*\ball\b/i.test(cleanNyCss),
        false,
        'CSS Red Line: 0 transition: all in src/panel/needs-you-reply.css'
      )
    }

    let combinedCleanCss = ''
    for (const cssFile of cssFiles) {
      const clean = stripCssComments(fs.readFileSync(cssFile, 'utf8'))
      combinedCleanCss += `\n${clean}`

      // Zero transition: all anywhere in panel stylesheets
      assert.equal(
        /\btransition(?:-property)?\s*:\s*[^;{}]*\ball\b/i.test(clean),
        false,
        `CSS Red Line: 0 transition: all allowed in ${path.relative(REPO_ROOT, cssFile)}`
      )

      // Zero backdrop-filter in any rule block touching needs-you reply selectors/tokens
      for (const block of clean.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
        const selector = block[1]
        const body = block[2]
        if (/(?:--bf-ny-|data-ny-|\.bf-ny-|bf-office-placard--dispatched|bf-kanban-card--dispatched|\.is-resuming)/.test(selector + body)) {
          assert.equal(
            /(?:-webkit-)?backdrop-filter\s*:\s*(?!none\b)/i.test(body),
            false,
            `CSS Red Line: 0 backdrop-filter in reply style block (${selector.trim()})`
          )
        }
      }
    }

    // Preserve styles.css Liquid Glass baseline (<= 14 total live backdrop-filter declarations)
    const stylesClean = stripCssComments(fs.readFileSync(PANEL_STYLES_CSS_FILE, 'utf8'))
    const liveBackdropCount = [...stylesClean.matchAll(/(?:^|[;\s])(-webkit-)?backdrop-filter\s*:\s*([^;!}]+)/gi)]
      .filter((m) => m[2].trim().toLowerCase() !== 'none').length
    assert.ok(
      liveBackdropCount <= 14,
      `styles.css must not add new backdrop-filter layers (baseline <= 14, got ${liveBackdropCount})`
    )

    // Verify --bf-ny-* tokens are defined across all 5 themes (follow dark, follow light, glass-light, glass-dark, terminal, cvd)
    const themeBlocks = [...combinedCleanCss.matchAll(/([^{}]+)\{([^{}]*--bf-ny-[a-z0-9-]+\s*:[^{}]*)\}/gi)]
    const hasThemeTokens = (selectorRe: RegExp): boolean =>
      themeBlocks.some((m) => selectorRe.test(m[1]))

    assert.ok(
      hasThemeTokens(/(?::root|data-bf-theme="follow")/),
      'Missing --bf-ny-* CSS tokens for follow (dark) theme'
    )
    assert.ok(
      hasThemeTokens(/html\.light(?:\[data-bf-theme="follow"\]|:not\(\[data-bf-theme\]\))/),
      'Missing --bf-ny-* CSS tokens for follow light theme'
    )
    assert.ok(
      hasThemeTokens(/data-bf-theme="glass-light"/),
      'Missing --bf-ny-* CSS tokens for glass-light theme'
    )
    assert.ok(
      hasThemeTokens(/data-bf-theme="glass-dark"/),
      'Missing --bf-ny-* CSS tokens for glass-dark theme'
    )
    assert.ok(
      hasThemeTokens(/data-bf-theme="terminal"/),
      'Missing --bf-ny-* CSS tokens for terminal theme'
    )
    assert.ok(
      hasThemeTokens(/data-bf-theme="cvd"/),
      'Missing --bf-ny-* CSS tokens for cvd (Color-Safe AAA) theme'
    )
  })

  it('6.3 enforces 11-locale parity for all needsYouReply i18n keys (0 missing/empty) and 0 new capabilities in orca-plugin.json', () => {
    assert.equal(SUPPORTED_LOCALES.length, 11)

    const enKeys = Object.keys(MESSAGES.en).sort()
    const replyKeys = enKeys.filter((k) => /^(?:needsYouReply|nyReply|ny[A-Z])/.test(k))
    assert.ok(
      replyKeys.length >= 10,
      `Expected >= 10 needsYouReply / nyReply i18n keys in src/panel/i18n.ts (found ${replyKeys.length})`
    )

    for (const locale of SUPPORTED_LOCALES) {
      const bundle = MESSAGES[locale] as unknown as Record<string, unknown>
      assert.deepEqual(
        Object.keys(bundle).sort(),
        enKeys,
        `11-locale key parity mismatch for locale "${locale}"`
      )
      for (const key of replyKeys) {
        const val = bundle[key]
        if (typeof val === 'string') {
          assert.ok(val.trim().length > 0, `Empty i18n string for ${locale}.${key}`)
        } else if (typeof val === 'function') {
          const sample = (val as (...args: unknown[]) => string)(1, 2)
          assert.equal(typeof sample, 'string', `${locale}.${key}() must return a string`)
          assert.ok(sample.trim().length > 0, `Empty formatted string for ${locale}.${key}()`)
        } else {
          assert.fail(`Unexpected value type for ${locale}.${key}: ${typeof val}`)
        }
      }
    }

    // 0 new plugin capabilities in orca-plugin.json
    const manifest = JSON.parse(fs.readFileSync(MANIFEST_FILE, 'utf8')) as {
      capabilities: Array<{ kind: string }>
    }
    assert.deepEqual(
      manifest.capabilities.map((c) => c.kind),
      [...BASELINE_CAPABILITIES],
      'PR-B must preserve exact PR-A capabilities with 0 new permissions'
    )
  })
})
