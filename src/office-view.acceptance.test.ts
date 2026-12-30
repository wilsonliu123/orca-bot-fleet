import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { describe, it } from 'node:test'
import type { OrcaWorkerApi } from 'orca/worker'
import { UNCATEGORIZED_GROUP_ID } from './grouping.ts'
import { BotFleetApp } from './panel/app.ts'
import { MESSAGES, SUPPORTED_LOCALES, type LocaleCode, type UiMessages, getMessages } from './panel/i18n.ts'
import * as protocolMod from './protocol.ts'
import type {
  FleetBotDetail,
  FleetBotNode,
  FleetGroup,
  FleetPatch,
  FleetPeerEdge,
  FleetSnapshot,
  FleetWorkerNode
} from './protocol.ts'
import { FleetEngine } from './worker.ts'

const SRC_DIR = path.dirname(new URL(import.meta.url).pathname)
const REPO_ROOT = path.resolve(SRC_DIR, '..')
const OFFICE_STAGE_FILE = path.join(SRC_DIR, 'panel', 'office-stage.ts')
const OFFICE_STAGE_CSS_FILE = path.join(SRC_DIR, 'panel', 'office-stage.css')
const PANEL_STYLES_CSS_FILE = path.join(SRC_DIR, 'panel', 'styles.css')
const MANIFEST_FILE = path.join(REPO_ROOT, 'orca-plugin.json')

const BASE_NOW = 1_766_700_000_000

const BASELINE_CAPABILITIES = [
  'workspace:read',
  'workspace:write',
  'agent:read',
  'storage:own'
] as const

const REQUIRED_PR_A_I18N_STRING_KEYS = [
  'viewModeToggleToOffice',
  'viewModeToggleToDeck',
  'moreMenuViewSection',
  'viewModeDeck',
  'viewModeOffice',
  'officeStageAriaLabel'
] as const

const REQUIRED_PR_A_I18N_FN_KEYS = [
  'officeVisitorOverflow',
  'officeHoloBadgeTooltip',
  'officeGhostDockTooltip'
] as const

// ============================================================================
// Locked Item 1006 PR-A Contract Types & Dynamic Loaders
// ============================================================================

type FleetViewMode = 'deck' | 'office'
type OfficeLayoutMode = 'wide' | 'narrow'

interface SnapshotWithViewMode extends FleetSnapshot {
  viewMode: FleetViewMode
}

interface PatchWithViewMode extends FleetPatch {
  viewMode?: FleetViewMode
}

interface SetViewModeResponse {
  ok: boolean
  viewMode: FleetViewMode
  error?: string
}

interface OfficeStageCallbacks {
  populateAvatarSlot: (slot: HTMLElement, bot: FleetBotNode) => void
  getOpenChatsCount: (botId: string) => number | null
  onFocusBot: (bot: FleetBotNode) => void
  onFocusPeerCollab: (
    helperBotId: string,
    targetChatId?: string | null,
    topicShort?: string | null
  ) => void
  onOpenBotDetail: (
    bot: FleetBotNode,
    originEl: HTMLElement | null,
    options?: { initialTab?: 'tasks' | 'chats' }
  ) => void
  onOpenBotMenu: (bot: FleetBotNode, anchorEl: HTMLElement) => void
  prefersReducedMotion: () => boolean
}

interface OfficeStageUpdateInput {
  groups: readonly FleetGroup[]
  bots: readonly FleetBotNode[]
  width: number
  locale: LocaleCode
  msg: UiMessages
  organizeMode?: boolean
}

interface OfficeStageControllerInstance {
  update(input: OfficeStageUpdateInput): void
  setHidden(hidden: boolean): void
  getActiveWalkCount(): number
  dispose(): void
}

type OfficeStageControllerCtor = new (
  host: HTMLElement,
  callbacks: OfficeStageCallbacks
) => OfficeStageControllerInstance

interface OfficeStageModuleExports {
  OFFICE_WIDE_BREAKPOINT_PX: number
  OFFICE_MAX_VISIBLE_VISITORS: number
  resolveOfficeLayoutMode: (width: number) => OfficeLayoutMode
  OfficeStageController: OfficeStageControllerCtor
}

function requireExport<T>(mod: Record<string, unknown>, name: string, filePath: string): T {
  assert.ok(
    Object.prototype.hasOwnProperty.call(mod, name) && mod[name] !== undefined,
    `Missing required export "${name}" in ${filePath}`
  )
  return mod[name] as T
}

async function loadOfficeStageModule(): Promise<OfficeStageModuleExports> {
  assert.ok(
    fs.existsSync(OFFICE_STAGE_FILE),
    'Missing required module src/panel/office-stage.ts'
  )
  const mod = (await import('./panel/office-stage.ts')) as Record<string, unknown>
  return {
    OFFICE_WIDE_BREAKPOINT_PX: requireExport<number>(
      mod,
      'OFFICE_WIDE_BREAKPOINT_PX',
      'src/panel/office-stage.ts'
    ),
    OFFICE_MAX_VISIBLE_VISITORS: requireExport<number>(
      mod,
      'OFFICE_MAX_VISIBLE_VISITORS',
      'src/panel/office-stage.ts'
    ),
    resolveOfficeLayoutMode: requireExport<(width: number) => OfficeLayoutMode>(
      mod,
      'resolveOfficeLayoutMode',
      'src/panel/office-stage.ts'
    ),
    OfficeStageController: requireExport<OfficeStageControllerCtor>(
      mod,
      'OfficeStageController',
      'src/panel/office-stage.ts'
    )
  }
}

function stripJsComments(source: string): string {
  return source
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/(^|[^:\\])\/\/.*$/gm, '$1')
}

function kebabFromCamel(prop: string): string {
  return `data-${prop.replace(/[A-Z]/g, (ch) => `-${ch.toLowerCase()}`)}`
}

function camelFromDataAttr(attr: string): string {
  return attr.slice(5).replace(/-([a-z])/g, (_, ch: string) => ch.toUpperCase())
}

// ============================================================================
// Test Factories (Non-Default, Distinct Values)
// ============================================================================

function makeGroup(overrides: Partial<FleetGroup> & { id: string; name: string }): FleetGroup {
  return {
    order: 0,
    isCustom: true,
    ...overrides
  }
}

function makeWorker(overrides: Partial<FleetWorkerNode> = {}): FleetWorkerNode {
  return {
    id: overrides.id ?? 'wk-alpha-1',
    workspaceListId: overrides.workspaceListId ?? 'ws-wk-alpha-1',
    worktreeId: overrides.worktreeId ?? 'wt-wk-alpha-1',
    path: overrides.path ?? '/work/repo/feat-office',
    name: overrides.name ?? 'worker-office',
    repo: overrides.repo ?? 'orca-bot-fleet',
    branch: overrides.branch ?? 'feat/office-view-stage',
    agent: overrides.agent ?? 'codex',
    state: overrides.state ?? 'working',
    taskTitle: overrides.taskTitle ?? 'Implement persistent office stage',
    terminalId: overrides.terminalId ?? null,
    dispatchId: overrides.dispatchId ?? 'ctx_office_101',
    taskId: overrides.taskId ?? 'task_office_101',
    originChatId: overrides.originChatId ?? null,
    prLink: overrides.prLink ?? null,
    lastActivityAt: overrides.lastActivityAt ?? BASE_NOW - 12_000
  }
}

function makeBot(overrides: Partial<FleetBotNode> & { id: string; name: string }): FleetBotNode {
  return {
    dirName: overrides.dirName ?? overrides.id,
    agent: overrides.agent ?? 'claude',
    workspaceListId: overrides.workspaceListId ?? `folder:${overrides.id}`,
    path: overrides.path ?? `/tmp/bots/${overrides.id}`,
    avatarKey: overrides.avatarKey ?? null,
    avatarColor: overrides.avatarColor ?? '#2563eb',
    groupId: overrides.groupId ?? 'grp-alpha',
    groupLocked: overrides.groupLocked ?? false,
    state: overrides.state ?? 'idle',
    unread: overrides.unread ?? false,
    needsYouCount: overrides.needsYouCount ?? 0,
    needsYouItems: overrides.needsYouItems ?? [],
    waitingCount: overrides.waitingCount ?? 0,
    plannedCount: overrides.plannedCount ?? 0,
    inProgressCount: overrides.inProgressCount ?? 0,
    waitingLabel: overrides.waitingLabel ?? null,
    peerEdges: overrides.peerEdges ?? [],
    runningWorkerCount: overrides.runningWorkerCount ?? 0,
    workers: overrides.workers ?? [],
    lastActivityAt: overrides.lastActivityAt ?? BASE_NOW - 30_000,
    justFinishedAt: overrides.justFinishedAt ?? null,
    specialty: overrides.specialty ?? 'Office stage specialist',
    ...overrides
  }
}

function makePeerCollabPair(params: {
  lead: { id: string; name: string }
  helper: { id: string; name: string }
  targetChatId: string
  topicShort: string
  updatedAt: number
  kind?: 'pending' | 'recent'
}): { leadOutbound: FleetPeerEdge; helperInbound: FleetPeerEdge } {
  const kind = params.kind ?? 'pending'
  return {
    leadOutbound: {
      peerBotId: params.helper.id,
      peerBotName: params.helper.name,
      direction: 'outbound',
      kind,
      targetChatId: params.targetChatId,
      topicShort: params.topicShort,
      updatedAt: params.updatedAt
    },
    helperInbound: {
      peerBotId: params.lead.id,
      peerBotName: params.lead.name,
      direction: 'inbound',
      kind,
      targetChatId: params.targetChatId,
      topicShort: params.topicShort,
      updatedAt: params.updatedAt
    }
  }
}

function makeSnapshot(params: {
  groups: FleetGroup[]
  bots: FleetBotNode[]
  viewMode: FleetViewMode
  seq?: number
}): SnapshotWithViewMode {
  return {
    seq: params.seq ?? 1,
    generatedAt: BASE_NOW,
    groups: params.groups,
    bots: params.bots,
    recentCompletions: [],
    summary: protocolMod.computeSummary(params.bots),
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

function makeDetail(bot: FleetBotNode): FleetBotDetail {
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
// Lightweight Worker & DOM Harnesses (Zero External Side Effects)
// ============================================================================

async function withFleetEngine(
  options: {
    botNames: string[]
    initialStorage?: Record<string, unknown>
    storageGetErrorKeys?: ReadonlySet<string>
  },
  run: (ctx: {
    engine: FleetEngine
    storage: Map<string, unknown>
    postedPatches: PatchWithViewMode[]
    hasRpc: (name: string) => boolean
    request: <T = unknown>(name: string, input?: unknown, panelId?: string) => Promise<T>
  }) => Promise<void>
): Promise<void> {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'orca-fleet-office-')))
  const workspaces = options.botNames.map((name, idx) => {
    const slug = name.toLowerCase().replace(/[^a-z0-9]+/g, '-')
    const dir = path.join(root, slug)
    fs.mkdirSync(dir, { recursive: true })
    fs.writeFileSync(path.join(dir, 'bot.json'), JSON.stringify({ name, agent: 'codex' }))
    return {
      id: `folder:${slug}`,
      kind: 'folder',
      name,
      path: dir,
      branch: null,
      hostId: 'local',
      status: {
        state: 'inactive',
        unread: false,
        terminalCount: 0,
        lastActivityAt: BASE_NOW - (idx + 1) * 5_000
      }
    }
  })

  const storage = new Map<string, unknown>(Object.entries(options.initialStorage ?? {}))
  const rpcs = new Map<string, (input: unknown, ctx: unknown) => unknown>()
  const postedPatches: PatchWithViewMode[] = []
  const noop = { dispose() {} }

  const orca = {
    api: { major: 1, minor: 10 },
    grantedCapabilities: [...BASELINE_CAPABILITIES],
    log() {},
    commands: { register: () => noop },
    hooks: { on: () => noop },
    events: { on: () => noop },
    panels: {
      handle: (name: string, fn: (input: unknown, ctx: unknown) => unknown) => {
        rpcs.set(name, fn)
        return noop
      },
      post: (eventName: string, payload: unknown) => {
        if (eventName === 'fleet.patch') {
          postedPatches.push(payload as PatchWithViewMode)
        }
      }
    },
    storage: {
      get: async (key: string) => {
        if (options.storageGetErrorKeys?.has(key)) {
          throw new Error(`Simulated storage read failure for ${key}`)
        }
        return (storage.get(key) ?? null) as never
      },
      set: async (key: string, value: unknown) => {
        storage.set(key, value)
      },
      delete: async (key: string) => {
        storage.delete(key)
      },
      keys: async () => [...storage.keys()],
      onDidChange: () => noop
    },
    settings: { get: async () => ({}), set: async () => {}, onDidChange: () => noop },
    secrets: { get: async () => null, set: async () => {}, delete: async () => {} },
    host: {
      has: (method: string) =>
        ['workspace.list', 'workspace.open', 'agents.list', 'terminal.focus'].includes(method),
      call: async (method: string) =>
        method === 'workspace.list'
          ? { workspaces, truncated: false, statusTruncated: false }
          : method === 'agents.list'
            ? { agents: [] }
            : method === 'workspace.open'
              ? { opened: true }
              : {}
    }
  } as unknown as OrcaWorkerApi

  const engine = new FleetEngine(orca, {
    botsRoot: root,
    enableWatchers: false,
    now: () => BASE_NOW,
    patchDebounceMs: 5,
    reconcileIntervalMs: 60_000,
    cliExecFn: async (args) => {
      if (args[0] === 'worktree') return { ok: true, result: { worktrees: [] } }
      if (args[0] === 'orchestration') return { ok: true, result: { workers: [], messages: [] } }
      return { ok: true, result: { items: [] } }
    }
  })

  try {
    await engine.start()
    await run({
      engine,
      storage,
      postedPatches,
      hasRpc: (name) => rpcs.has(name),
      request: async <T = unknown>(
        name: string,
        input?: unknown,
        panelId = 'panel-office-1'
      ): Promise<T> => {
        const fn = rpcs.get(name)
        assert.ok(fn, `Missing RPC handler ${name}`)
        return (await fn(input, {
          panel: { id: panelId, surface: 'panel', contributionId: 'fleet' },
          signal: new AbortController().signal
        })) as T
      }
    })
  } finally {
    engine.dispose()
    fs.rmSync(root, { recursive: true, force: true })
  }
}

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
  scrollHeight = 480
  clientHeight = 320
  offsetWidth = 320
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
  rect = { left: 16, top: 64, width: 84, height: 84, right: 100, bottom: 148, x: 16, y: 64 }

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

  // Runtime XSS Red Line trap: any attempt to inject HTML fails loudly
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
    if (k === 'hidden') this.hidden = true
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
  ): void {
    let stopped = false
    const ev = {
      target: this,
      currentTarget: this,
      preventDefault() {},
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
  }
  dispatchClick(docListeners?: Map<string, Array<(ev: unknown) => void>>): void {
    this.dispatchEventWithBubble('click', {}, docListeners)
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
    // Extract tag prefix if present
    const tagMatch = sel.match(/^[a-zA-Z][a-zA-Z0-9-]*/)
    if (tagMatch) {
      if (this.tagName !== tagMatch[0].toUpperCase()) return false
      sel = sel.slice(tagMatch[0].length)
    }
    // Match #id, .class, [attr], [attr="val"] tokens
    const tokenRe = /#([a-zA-Z0-9_-]+)|\.([a-zA-Z0-9_-]+)|\[([a-zA-Z0-9_-]+)(?:="([^"]*)")?\]/g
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
          if (attrVal === null) return false
        } else if (attrVal !== m[4]) {
          return false
        }
      }
    }
    return consumed.length === sel.length
  }
  matches(selector: string): boolean {
    const groups = selector.split(',').map((s) => s.trim()).filter(Boolean)
    return groups.some((group) => {
      // Handle '>' and descendant whitespace combinators from right to left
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
          let anc = cur?.parentElement ?? null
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

interface MountedAppHarness {
  root: FakeElement
  app: BotFleetApp
  docListeners: Map<string, Array<(ev: unknown) => void>>
  requests: Array<{ method: string; input: unknown }>
  emitPatch: (patch: PatchWithViewMode) => void
  setWidth: (width: number) => void
  setDocumentHidden: (hidden: boolean) => void
  cleanup: () => void
}

async function mountBotFleetApp(options: {
  snapshot: SnapshotWithViewMode
  width?: number
  height?: number
  locale?: LocaleCode
  reducedMotion?: boolean
  openChatsTotalByBotId?: Record<string, number>
}): Promise<MountedAppHarness> {
  const g = globalThis as Record<string, unknown>
  const prev = {
    doc: g.document,
    win: g.window,
    raf: g.requestAnimationFrame,
    craf: g.cancelAnimationFrame,
    el: g.HTMLElement,
    inputEl: g.HTMLInputElement,
    ro: g.ResizeObserver,
    orca: g.orca,
    active: g.__fakeActiveElement
  }

  let width = options.width ?? 640
  const height = options.height ?? 720
  let docHidden = false
  let currentSnap = structuredClone(options.snapshot)

  const docListeners = new Map<string, Array<(ev: unknown) => void>>()
  const winListeners = new Map<string, Array<(ev: unknown) => void>>()
  const pluginListeners = new Map<string, Array<(payload: unknown) => void>>()
  const resizeCallbacks: Array<() => void> = []
  const requests: Array<{ method: string; input: unknown }> = []

  const docEl = new FakeElement('html')
  ;(docEl as unknown as { lang: string }).lang = options.locale ?? 'zh-TW'

  g.HTMLElement = FakeElement
  g.HTMLInputElement = class FakeHtmlInputElement {}
  g.requestAnimationFrame = (cb: (ts: number) => void) => {
    cb(0)
    return 1
  }
  g.cancelAnimationFrame = () => {}
  g.ResizeObserver = class {
    private readonly cb: () => void
    constructor(cb: () => void) {
      this.cb = cb
      resizeCallbacks.push(cb)
    }
    observe(): void {}
    disconnect(): void {}
  }
  g.window = {
    get innerWidth() {
      return width
    },
    get innerHeight() {
      return height
    },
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
      matches:
        query.includes('prefers-reduced-motion')
          ? Boolean(options.reducedMotion ?? true)
          : false,
      addEventListener() {}
    }),
    getSelection: () => ({ toString: () => '' })
  }
  g.document = {
    documentElement: docEl,
    get hidden() {
      return docHidden
    },
    get visibilityState() {
      return docHidden ? 'hidden' : 'visible'
    },
    createElement: (tag: string) => new FakeElement(tag),
    createElementNS: (_ns: string, tag: string) => new FakeElement(tag),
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
        if (method === 'fleet.setViewMode') {
          const requested = (input as { viewMode?: FleetViewMode } | undefined)?.viewMode
          const nextMode: FleetViewMode = requested === 'office' ? 'office' : 'deck'
          currentSnap = { ...currentSnap, viewMode: nextMode }
          return { ok: true, viewMode: nextMode }
        }
        if (method === 'fleet.botDetail') {
          const botId = (input as { botId: string }).botId
          const bot = currentSnap.bots.find((b) => b.id === botId) ?? currentSnap.bots[0]
          return makeDetail(bot)
        }
        if (method === 'fleet.botChats') {
          const botId = (input as { botId: string }).botId
          const total = options.openChatsTotalByBotId?.[botId] ?? 1
          return {
            ok: true,
            botId,
            canCloseChats: true,
            openChats: [],
            closedChats: [],
            openTotal: total,
            closedTotal: 0,
            fetchedAt: BASE_NOW
          }
        }
        if (method === 'fleet.moveBot') {
          const { botId, targetGroupId } = input as { botId: string; targetGroupId: string }
          currentSnap = {
            ...currentSnap,
            seq: currentSnap.seq + 1,
            bots: currentSnap.bots.map((b) =>
              b.id === botId ? { ...b, groupId: targetGroupId, groupLocked: true } : b
            )
          }
          return { ok: true, snapshot: structuredClone(currentSnap) }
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

  const app = new BotFleetApp(root as unknown as HTMLElement)
  app.init()
  await new Promise((r) => setTimeout(r, 30))

  return {
    root,
    app,
    docListeners,
    requests,
    emitPatch(patch: PatchWithViewMode) {
      const botMap = new Map(currentSnap.bots.map((b) => [b.id, b]))
      for (const removed of patch.removedBotIds) botMap.delete(removed)
      for (const updated of patch.updatedBots) botMap.set(updated.id, updated)
      currentSnap = {
        ...currentSnap,
        seq: patch.seq,
        generatedAt: patch.generatedAt,
        groups: patch.groups ?? currentSnap.groups,
        bots: [...botMap.values()],
        summary: patch.summary,
        viewMode: patch.viewMode ?? currentSnap.viewMode
      }
      for (const fn of pluginListeners.get('fleet.patch') ?? []) {
        fn(patch)
      }
    },
    setWidth(nextWidth: number) {
      width = nextWidth
      for (const cb of resizeCallbacks) cb()
    },
    setDocumentHidden(hidden: boolean) {
      docHidden = hidden
      for (const fn of docListeners.get('visibilitychange') ?? []) fn({})
    },
    cleanup() {
      for (const fn of [...(winListeners.get('pagehide') ?? [])]) fn({})
      g.document = prev.doc
      g.window = prev.win
      g.requestAnimationFrame = prev.raf
      g.cancelAnimationFrame = prev.craf
      g.HTMLElement = prev.el
      g.HTMLInputElement = prev.inputEl
      g.ResizeObserver = prev.ro
      g.orca = prev.orca
      g.__fakeActiveElement = prev.active
    }
  }
}

// ============================================================================
// Module A: Protocol, Persistence & Zero New Permissions
// ============================================================================

describe('Module A: Protocol, Worker Persistence & Zero New Permissions', () => {
  it('A.1 exports VIEW_MODE_STORAGE_KEY, FLEET_VIEW_MODES, and validateFleetViewMode with strict fallback to deck', () => {
    const mod = protocolMod as unknown as Record<string, unknown>
    const key = requireExport<string>(mod, 'VIEW_MODE_STORAGE_KEY', 'src/protocol.ts')
    const modes = requireExport<readonly string[]>(mod, 'FLEET_VIEW_MODES', 'src/protocol.ts')
    const validate = requireExport<(raw: unknown) => FleetViewMode>(
      mod,
      'validateFleetViewMode',
      'src/protocol.ts'
    )

    assert.equal(key, 'fleet.viewMode.v1')
    assert.deepEqual([...modes], ['deck', 'office', 'gantry', 'kanban', 'state'])

    assert.equal(validate('deck'), 'deck')
    assert.equal(validate('office'), 'office')

    const invalidInputs: unknown[] = [
      undefined,
      null,
      '',
      'rocket',
      'OFFICE',
      ' office ',
      123,
      true,
      {},
      [],
      '__proto__'
    ]
    for (const raw of invalidInputs) {
      assert.equal(validate(raw), 'deck', `Expected fallback 'deck' for ${JSON.stringify(raw)}`)
    }
  })

  it('A.2a worker initializes viewMode from storage:own and safely falls back to deck on missing or corrupt values', async () => {
    const storageKey = requireExport<string>(
      protocolMod as unknown as Record<string, unknown>,
      'VIEW_MODE_STORAGE_KEY',
      'src/protocol.ts'
    )

    await withFleetEngine(
      { botNames: ['Ledger Ops'], initialStorage: { [storageKey]: 'office' } },
      async ({ request }) => {
        const snap = await request<SnapshotWithViewMode>('fleet.connect', { visible: true })
        assert.equal(snap.viewMode, 'office')
      }
    )

    await withFleetEngine({ botNames: ['Ledger Ops'] }, async ({ request }) => {
      const snap = await request<SnapshotWithViewMode>('fleet.connect', { visible: true })
      assert.equal(snap.viewMode, 'deck')
    })

    for (const corrupt of ['broken', { nested: 'office' }, 42]) {
      await withFleetEngine(
        { botNames: ['Ledger Ops'], initialStorage: { [storageKey]: corrupt } },
        async ({ request }) => {
          const snap = await request<SnapshotWithViewMode>('fleet.connect', { visible: true })
          assert.equal(
            snap.viewMode,
            'deck',
            `Corrupt stored value ${JSON.stringify(corrupt)} must fall back to deck`
          )
        }
      )
    }

    await withFleetEngine(
      { botNames: ['Ledger Ops'], storageGetErrorKeys: new Set([storageKey]) },
      async ({ request }) => {
        const snap = await request<SnapshotWithViewMode>('fleet.connect', { visible: true })
        assert.equal(snap.viewMode, 'deck', 'Storage read error must fall back safely to deck')
      }
    )
  })

  it('A.2b fleet.setViewMode persists to storage:own, broadcasts multi-panel fleet.patch, round-trips deck, and never persists corrupt values', async () => {
    const storageKey = requireExport<string>(
      protocolMod as unknown as Record<string, unknown>,
      'VIEW_MODE_STORAGE_KEY',
      'src/protocol.ts'
    )

    await withFleetEngine({ botNames: ['Ledger Ops', 'QA Bot'] }, async ({
      engine,
      storage,
      postedPatches,
      hasRpc,
      request
    }) => {
      await request<SnapshotWithViewMode>('fleet.connect', { visible: true }, 'panel-primary')
      await request<SnapshotWithViewMode>('fleet.connect', { visible: true }, 'panel-secondary')
      assert.equal(hasRpc('fleet.setViewMode'), true, 'worker.ts must register fleet.setViewMode')

      const toOffice = await request<SetViewModeResponse>(
        'fleet.setViewMode',
        { viewMode: 'office' },
        'panel-primary'
      )
      assert.deepEqual(toOffice, { ok: true, viewMode: 'office' })
      assert.equal(storage.get(storageKey), 'office')
      assert.equal((engine.buildSnapshot() as SnapshotWithViewMode).viewMode, 'office')

      engine.flushPatchNow()
      const officePatch = postedPatches.at(-1)
      assert.ok(officePatch, 'Expected fleet.patch broadcast for multi-panel sync')
      assert.equal(officePatch!.viewMode, 'office')

      const backToDeck = await request<SetViewModeResponse>(
        'fleet.setViewMode',
        { viewMode: 'deck' },
        'panel-secondary'
      )
      assert.deepEqual(backToDeck, { ok: true, viewMode: 'deck' })
      assert.equal(storage.get(storageKey), 'deck')
      assert.equal((engine.buildSnapshot() as SnapshotWithViewMode).viewMode, 'deck')

      engine.flushPatchNow()
      const deckPatch = postedPatches.at(-1)
      assert.equal(deckPatch?.viewMode, 'deck')

      // Switch to office first, then pass corrupt value: must safely fall back to deck and never store corrupt value
      await request<SetViewModeResponse>('fleet.setViewMode', { viewMode: 'office' }, 'panel-primary')
      const badRes = await request<SetViewModeResponse>(
        'fleet.setViewMode',
        { viewMode: 'spaceship' },
        'panel-primary'
      )
      assert.equal(badRes.ok, true)
      assert.equal(badRes.viewMode, 'deck')
      assert.equal(storage.get(storageKey), 'deck')
      assert.notEqual(storage.get(storageKey), 'spaceship')
    })
  })

  it('A.3 declares fleet.setViewMode in src/protocol.ts and adds 0 new capabilities to orca-plugin.json', () => {
    const protocolSrc = fs.readFileSync(path.join(SRC_DIR, 'protocol.ts'), 'utf8')
    assert.ok(
      /['"]fleet\.setViewMode['"]/.test(protocolSrc),
      'src/protocol.ts must declare fleet.setViewMode in PluginRequests'
    )

    const manifest = JSON.parse(fs.readFileSync(MANIFEST_FILE, 'utf8')) as {
      capabilities: Array<{ kind: string }>
    }
    const kinds = manifest.capabilities.map((c) => c.kind)
    assert.deepEqual(
      kinds,
      [...BASELINE_CAPABILITIES],
      'PR-A must add 0 new permissions to orca-plugin.json'
    )
  })
})

// ============================================================================
// Module B: Persistent Stage Layer stageHost & Deck Zero-Regression
// ============================================================================

describe('Module B: Persistent Stage Layer stageHost, Organize Mode, Origin Focus, 320px Topbar & Zero IPC Storm', () => {
  it('B.1 preserves 4 persistent contentHost slots, exact stageHost DOM identity (===), and scrollTop=180 across 3+ fleet.patch broadcasts', async () => {
    const grpEng = makeGroup({ id: 'grp-eng', name: 'Engineering', order: 0 })
    const grpQa = makeGroup({ id: 'grp-qa', name: 'Quality', order: 1 })
    const botA = makeBot({ id: 'bot-alpha', name: 'Alpha Eng', groupId: 'grp-eng', state: 'running', runningWorkerCount: 1 })
    const botB = makeBot({ id: 'bot-beta', name: 'Beta QA', groupId: 'grp-qa', state: 'idle' })

    const harness = await mountBotFleetApp({
      snapshot: makeSnapshot({ groups: [grpEng, grpQa], bots: [botA, botB], viewMode: 'office' }),
      width: 640
    })

    try {
      const contentHost = harness.root.querySelector('.bf-content-host')
      assert.ok(contentHost, 'Expected .bf-content-host container')

      const topbarHost = contentHost!.querySelector('[data-fleet-slot="topbar"]')
      const deckHost = contentHost!.querySelector('[data-fleet-slot="deck"]')
      const stageHost = contentHost!.querySelector('[data-fleet-slot="stage"]')
      const overlayHost = contentHost!.querySelector('[data-fleet-slot="overlay"]')

      assert.ok(topbarHost, 'Missing persistent [data-fleet-slot="topbar"]')
      assert.ok(deckHost, 'Missing persistent [data-fleet-slot="deck"]')
      assert.ok(stageHost, 'Missing persistent [data-fleet-slot="stage"]')
      assert.ok(overlayHost, 'Missing persistent [data-fleet-slot="overlay"]')

      assert.equal(topbarHost!.parentElement, contentHost)
      assert.equal(deckHost!.parentElement, contentHost)
      assert.equal(stageHost!.parentElement, contentHost)
      assert.equal(overlayHost!.parentElement, contentHost)
      assert.equal(stageHost!.hidden, false, 'stageHost must be visible in office view')
      assert.equal(deckHost!.hidden, true, 'deckHost must be hidden in office view')

      stageHost!.scrollTop = 180

      // Patch 2: Bot Alpha transitions to needs_you
      const botA2 = makeBot({
        ...botA,
        state: 'needs_you',
        needsYouCount: 1,
        needsYouItems: [
          {
            uid: 'ny-201',
            number: 201,
            title: 'Approve canary rollout',
            question: 'Proceed to 25%?',
            chatId: 'chat-ny-201',
            chatKind: 'home',
            prLink: null
          }
        ]
      })
      harness.emitPatch({
        seq: 2,
        generatedAt: BASE_NOW + 1_000,
        updatedBots: [botA2],
        removedBotIds: [],
        summary: protocolMod.computeSummary([botA2, botB])
      })

      // Patch 3: Bot Beta becomes active with a worker
      const botB3 = makeBot({
        ...botB,
        state: 'running',
        runningWorkerCount: 1,
        workers: [makeWorker({ id: 'wk-beta-9', taskTitle: 'Verify release smoke tests' })]
      })
      harness.emitPatch({
        seq: 3,
        generatedAt: BASE_NOW + 2_000,
        updatedBots: [botB3],
        removedBotIds: [],
        summary: protocolMod.computeSummary([botA2, botB3])
      })

      // Patch 4: Cross-office collaboration begins (Beta visits Alpha's office)
      const pair = makePeerCollabPair({
        lead: { id: botA2.id, name: botA2.name },
        helper: { id: botB3.id, name: botB3.name },
        targetChatId: 'chat-collab-404',
        topicShort: 'Canary regression check',
        updatedAt: BASE_NOW + 3_000
      })
      const botA4 = { ...botA2, state: 'waiting' as const, peerEdges: [pair.leadOutbound] }
      const botB4 = { ...botB3, peerEdges: [pair.helperInbound] }
      harness.emitPatch({
        seq: 4,
        generatedAt: BASE_NOW + 3_000,
        updatedBots: [botA4, botB4],
        removedBotIds: [],
        summary: protocolMod.computeSummary([botA4, botB4])
      })

      assert.strictEqual(
        contentHost!.querySelector('[data-fleet-slot="stage"]'),
        stageHost,
        'stageHost DOM node identity must stay strictly === across fleet.patch updates'
      )
      assert.strictEqual(
        contentHost!.querySelector('[data-fleet-slot="topbar"]'),
        topbarHost
      )
      assert.strictEqual(
        contentHost!.querySelector('[data-fleet-slot="deck"]'),
        deckHost
      )
      assert.strictEqual(
        contentHost!.querySelector('[data-fleet-slot="overlay"]'),
        overlayHost
      )
      assert.equal(
        stageHost!.scrollTop,
        180,
        'stageHost.scrollTop must NOT reset to 0 after fleet.patch broadcasts'
      )
      assert.ok(
        stageHost!.querySelector('[data-office-visitor-bot="bot-beta"]'),
        'stageHost must reflect live patch updates in-place'
      )
    } finally {
      harness.cleanup()
    }
  })

  it('B.2 auto-switches from office stageHost to deckHost in Organize Mode with AI Grouping intact, and restores stageHost on exit', async () => {
    const grpEng = makeGroup({ id: 'grp-eng', name: 'Engineering', order: 0 })
    const grpOps = makeGroup({ id: 'grp-ops', name: 'Operations', order: 1 })
    const botA = makeBot({ id: 'bot-a', name: 'Bot Alpha', groupId: 'grp-eng', state: 'running', runningWorkerCount: 1 })
    const botB = makeBot({ id: 'bot-b', name: 'Bot Beta', groupId: 'grp-ops', state: 'idle' })

    const harness = await mountBotFleetApp({
      snapshot: makeSnapshot({ groups: [grpEng, grpOps], bots: [botA, botB], viewMode: 'office' }),
      width: 600
    })

    try {
      const stageHost = harness.root.querySelector('[data-fleet-slot="stage"]')
      const deckHost = harness.root.querySelector('[data-fleet-slot="deck"]')
      assert.ok(stageHost && deckHost, 'Expected persistent stageHost and deckHost')
      assert.equal(stageHost!.hidden, false)
      assert.equal(deckHost!.hidden, true)

      // Enter Organize Mode via ⋯ More menu
      harness.root.querySelector('[data-more-menu="1"]')?.dispatchClick(harness.docListeners)
      const orgBtn = harness.root.querySelector('[data-more-organize="1"]')
      assert.ok(orgBtn, 'Expected Organize groups item in More menu')
      orgBtn!.dispatchClick(harness.docListeners)

      assert.equal(harness.root.classList.contains('is-organize'), true)
      assert.equal(stageHost!.hidden, true, 'stageHost must hide while organizeMode === true')
      assert.equal(deckHost!.hidden, false, 'deckHost must show while organizeMode === true')

      // AI Grouping Assistant must remain fully operational inside Organize Mode
      const aiGroupBtn = harness.root.querySelector('[data-ai-group-open="1"]')
      assert.ok(aiGroupBtn, 'AI Grouping button must be present in Organize Mode topbar')
      aiGroupBtn!.dispatchClick(harness.docListeners)
      assert.ok(
        harness.root.querySelector('.bf-ai-group-sheet'),
        'AI Grouping sheet must open cleanly in Organize Mode'
      )

      // Exit Organize Mode -> restores office stageHost with preserved identity
      const doneBtn = harness.root.querySelector('.bf-btn-done')
      assert.ok(doneBtn, 'Expected Done button to exit Organize Mode')
      doneBtn!.dispatchClick(harness.docListeners)

      assert.equal(harness.root.classList.contains('is-organize'), false)
      assert.equal(stageHost!.hidden, false, 'stageHost must reappear after exiting Organize Mode')
      assert.equal(deckHost!.hidden, true, 'deckHost must hide again when returning to office view')
      assert.strictEqual(harness.root.querySelector('[data-fleet-slot="stage"]'), stageHost)
    } finally {
      harness.cleanup()
    }
  })

  it('B.3 resolves findOriginCardElement from stageHost in office view (and deckHost in deck view) while keeping original 2-tab CardDetailController', async () => {
    const grpEng = makeGroup({ id: 'grp-eng', name: 'Engineering', order: 0 })
    const botA = makeBot({
      id: 'bot-origin-1',
      name: 'Origin Bot',
      groupId: 'grp-eng',
      state: 'running',
      runningWorkerCount: 1,
      workers: [makeWorker({ id: 'wk-origin-1' })]
    })

    const harness = await mountBotFleetApp({
      snapshot: makeSnapshot({ groups: [grpEng], bots: [botA], viewMode: 'office' }),
      width: 600,
      reducedMotion: true
    })

    try {
      const stageHost = harness.root.querySelector('[data-fleet-slot="stage"]')
      const deckHost = harness.root.querySelector('[data-fleet-slot="deck"]')
      assert.ok(stageHost && deckHost, 'Expected persistent stageHost and deckHost')

      const stageOrigin = stageHost!.querySelector('[data-stage-bot-id="bot-origin-1"]')
      assert.ok(stageOrigin, 'Office stage must expose [data-stage-bot-id="<botId>"]')

      // Open detail drawer from office view via desk-corner chats button
      const chatsBtn = stageHost!.querySelector('[data-office-chats-btn="bot-origin-1"]')
      assert.ok(chatsBtn, 'Office bot must expose desk-corner [data-office-chats-btn="<botId>"]')
      chatsBtn!.dispatchClick(harness.docListeners)
      await new Promise((r) => setTimeout(r, 25))

      const tabs = harness.root.querySelectorAll('[role="tab"]')
      assert.equal(tabs.length, 2, 'Detail drawer must keep strictly 2 tabs (tasks | chats, +0 new tabs)')
      assert.equal(harness.root.querySelector('#bf-detail-tab-chats')?.getAttribute('aria-selected'), 'true')
      assert.equal(harness.root.querySelector('#bf-detail-tab-tasks')?.getAttribute('aria-selected'), 'false')

      // Close drawer -> focus must return to stageHost origin for bot-origin-1 (NOT hidden deckHost)
      harness.root.querySelector('.bf-detail-flip-btn')?.dispatchClick(harness.docListeners)
      await new Promise((r) => setTimeout(r, 240))
      const officeActiveEl = (globalThis as Record<string, unknown>).__fakeActiveElement as FakeElement | null
      assert.ok(officeActiveEl, 'Closing detail drawer must restore focus')
      assert.equal(
        stageHost!.contains(officeActiveEl),
        true,
        'In office view, findOriginCardElement must restore focus inside stageHost'
      )
      assert.equal(
        officeActiveEl!.closest('[data-stage-bot-id="bot-origin-1"]') !== null ||
          officeActiveEl!.getAttribute('data-bot-id') === 'bot-origin-1',
        true,
        'Restored focus element must belong to bot-origin-1 inside stageHost'
      )
      assert.equal(deckHost!.contains(officeActiveEl), false)

      // Switch to deck view via 5-view quick-pick popover -> deck origin lookup & focus return must have zero regression
      const toggleBtn = harness.root.querySelector('[data-view-mode-toggle="1"]')
      assert.ok(toggleBtn, 'Expected topbar view toggle button')
      toggleBtn!.dispatchClick(harness.docListeners)
      harness.root.querySelector('[data-view-mode-option="deck"]')?.dispatchClick(harness.docListeners)
      await new Promise((r) => setTimeout(r, 25))

      assert.equal(deckHost!.hidden, false)
      assert.equal(stageHost!.hidden, true)

      const deckDrawerBtn = deckHost!.querySelector('[data-open-drawer="bot-origin-1"]')
      assert.ok(deckDrawerBtn, 'Deck view must preserve [data-open-drawer="<botId>"]')
      deckDrawerBtn!.dispatchClick(harness.docListeners)
      await new Promise((r) => setTimeout(r, 25))

      assert.equal(harness.root.querySelectorAll('[role="tab"]').length, 2)
      harness.root.querySelector('.bf-detail-flip-btn')?.dispatchClick(harness.docListeners)
      await new Promise((r) => setTimeout(r, 240))

      const deckActiveEl = (globalThis as Record<string, unknown>).__fakeActiveElement as FakeElement | null
      assert.ok(deckActiveEl && deckHost!.contains(deckActiveEl), 'Deck view must restore focus inside deckHost')
    } finally {
      harness.cleanup()
    }
  })

  it('B.4 enforces 320px narrow topbar guardrail (1 icon toggle left of Search, 0 segmented text bar) and More menu menuitemradio view selector', async () => {
    const grpEng = makeGroup({ id: 'grp-eng', name: 'Engineering', order: 0 })
    const botA = makeBot({ id: 'bot-narrow-1', name: 'Narrow Bot', groupId: 'grp-eng', state: 'running', runningWorkerCount: 1 })

    const harness = await mountBotFleetApp({
      snapshot: makeSnapshot({ groups: [grpEng], bots: [botA], viewMode: 'deck' }),
      width: 320
    })

    try {
      const topbar = harness.root.querySelector('.bf-topbar')
      const topbarRight = harness.root.querySelector('.bf-topbar-right')
      assert.ok(topbar && topbarRight, 'Expected .bf-topbar and .bf-topbar-right')

      const toggleBtn = topbarRight!.querySelector('[data-view-mode-toggle="1"]')
      const searchBtn = topbarRight!.querySelector('[data-search-toggle="1"]')
      const moreBtn = topbarRight!.querySelector('[data-more-menu="1"]')
      assert.ok(toggleBtn, 'Topbar must add [data-view-mode-toggle="1"] icon button')
      assert.ok(searchBtn && moreBtn, 'Topbar must keep Search and More buttons')

      const rightIdxToggle = topbarRight!.children.indexOf(toggleBtn!)
      const rightIdxSearch = topbarRight!.children.indexOf(searchBtn!)
      const rightIdxMore = topbarRight!.children.indexOf(moreBtn!)
      assert.equal(
        rightIdxToggle >= 0 && rightIdxToggle < rightIdxSearch && rightIdxSearch < rightIdxMore,
        true,
        'View toggle button must sit immediately to the left of [Search] inside .bf-topbar-right'
      )
      assert.equal(
        topbarRight!.children.length,
        3,
        'Narrow 320px topbar-right must have strictly 3 icon buttons: [ViewToggle, Search, More]'
      )
      assert.equal(
        toggleBtn!.classList.contains('bf-btn-icon'),
        true,
        'View toggle must be a single 28x28 .bf-btn-icon button'
      )
      assert.equal(
        toggleBtn!.textContent.trim(),
        '',
        'Topbar view toggle must be icon-only (no text label stealing narrow width)'
      )

      // Negative guardrail: forbid multi-cell text segmented view switcher in topbar
      assert.equal(
        topbar!.querySelectorAll('[role="tablist"], [role="radiogroup"], [role="tab"], [role="radio"]').length,
        0,
        'Topbar must NOT contain a multi-cell segmented view switcher'
      )

      // Click topbar toggle -> opens 5-view popover; select office -> calls fleet.setViewMode
      toggleBtn!.dispatchClick(harness.docListeners)
      harness.root.querySelector('[data-view-mode-option="office"]')?.dispatchClick(harness.docListeners)
      await new Promise((r) => setTimeout(r, 20))
      assert.equal(
        harness.requests.some(
          (r) =>
            r.method === 'fleet.setViewMode' &&
            (r.input as { viewMode?: string })?.viewMode === 'office'
        ),
        true,
        'Selecting office in topbar quick-pick popover must invoke fleet.setViewMode({ viewMode: "office" })'
      )

      // Open ⋯ More menu -> must provide role="menuitemradio" options for deck & office
      harness.root.querySelector('[data-more-menu="1"]')?.dispatchClick(harness.docListeners)
      const deckRadio = harness.root.querySelector('[data-view-mode-option="deck"]')
      const officeRadio = harness.root.querySelector('[data-view-mode-option="office"]')
      assert.ok(deckRadio && officeRadio, 'More menu must render deck & office view mode radio items')
      assert.equal(deckRadio!.getAttribute('role'), 'menuitemradio')
      assert.equal(officeRadio!.getAttribute('role'), 'menuitemradio')
      assert.equal(officeRadio!.getAttribute('aria-checked'), 'true')
      assert.equal(deckRadio!.getAttribute('aria-checked'), 'false')

      // Click deck option in More menu -> switches office -> deck via fleet.setViewMode
      deckRadio!.dispatchClick(harness.docListeners)
      await new Promise((r) => setTimeout(r, 20))
      assert.equal(
        harness.requests.some(
          (r) =>
            r.method === 'fleet.setViewMode' &&
            (r.input as { viewMode?: string })?.viewMode === 'deck'
        ),
        true,
        'Selecting deck radio in More menu must invoke fleet.setViewMode({ viewMode: "deck" })'
      )
    } finally {
      harness.cleanup()
    }
  })

  it('B.5 triggers 0 fleet.botChats IPC calls on office mount/patches and renders cached count (3) vs icon-only on cache miss', async () => {
    const grpEng = makeGroup({ id: 'grp-eng', name: 'Engineering', order: 0 })
    const grpQa = makeGroup({ id: 'grp-qa', name: 'QA', order: 1 })
    const botCached = makeBot({ id: 'bot-cached', name: 'Cached Bot', groupId: 'grp-eng', state: 'running', runningWorkerCount: 1 })
    const botMiss1 = makeBot({ id: 'bot-miss-1', name: 'Uncached One', groupId: 'grp-eng', state: 'idle' })
    const botMiss2 = makeBot({ id: 'bot-miss-2', name: 'Uncached Two', groupId: 'grp-qa', state: 'waiting' })

    const harness = await mountBotFleetApp({
      snapshot: makeSnapshot({
        groups: [grpEng, grpQa],
        bots: [botCached, botMiss1, botMiss2],
        viewMode: 'deck'
      }),
      width: 640,
      openChatsTotalByBotId: { 'bot-cached': 3, 'bot-miss-1': 7, 'bot-miss-2': 5 }
    })

    try {
      // Warm openChatsCountCache ONLY for bot-cached by opening its Chats tab once in deck view
      harness.root.querySelector('[data-open-drawer="bot-cached"]')?.dispatchClick(harness.docListeners)
      await new Promise((r) => setTimeout(r, 30))
      harness.root.querySelector('.bf-detail-flip-btn')?.dispatchClick(harness.docListeners)
      await new Promise((r) => setTimeout(r, 220))

      // Reset request log before mounting office view and sending patches
      harness.requests.length = 0

      // Switch to office view via 5-view quick-pick popover
      const toggleBtn = harness.root.querySelector('[data-view-mode-toggle="1"]')
      assert.ok(toggleBtn, 'Expected [data-view-mode-toggle="1"]')
      toggleBtn!.dispatchClick(harness.docListeners)
      harness.root.querySelector('[data-view-mode-option="office"]')?.dispatchClick(harness.docListeners)
      await new Promise((r) => setTimeout(r, 25))

      // Push 2 patches across multiple groups
      const updatedMiss1 = { ...botMiss1, state: 'running' as const, runningWorkerCount: 1 }
      harness.emitPatch({
        seq: 2,
        generatedAt: BASE_NOW + 1_000,
        updatedBots: [updatedMiss1],
        removedBotIds: [],
        summary: protocolMod.computeSummary([botCached, updatedMiss1, botMiss2])
      })
      const updatedMiss2 = { ...botMiss2, state: 'needs_you' as const, needsYouCount: 1 }
      harness.emitPatch({
        seq: 3,
        generatedAt: BASE_NOW + 2_000,
        updatedBots: [updatedMiss2],
        removedBotIds: [],
        summary: protocolMod.computeSummary([botCached, updatedMiss1, updatedMiss2])
      })
      await new Promise((r) => setTimeout(r, 25))

      const botChatsCalls = harness.requests.filter((r) => r.method === 'fleet.botChats')
      assert.equal(
        botChatsCalls.length,
        0,
        `Zero IPC storm violated: expected 0 fleet.botChats calls in office view, saw ${botChatsCalls.length}`
      )

      const stageHost = harness.root.querySelector('[data-fleet-slot="stage"]')
      assert.ok(stageHost, 'Expected persistent stageHost')

      const cachedBtn = stageHost!.querySelector('[data-office-chats-btn="bot-cached"]')
      const missBtn1 = stageHost!.querySelector('[data-office-chats-btn="bot-miss-1"]')
      const missBtn2 = stageHost!.querySelector('[data-office-chats-btn="bot-miss-2"]')
      assert.ok(cachedBtn && missBtn1 && missBtn2, 'Expected desk-corner chats buttons for all bots')

      assert.ok(
        cachedBtn!.textContent.includes('3'),
        `Cached bot desk-corner button must show cached count 3, got "${cachedBtn!.textContent}"`
      )
      assert.equal(
        /\d/.test(missBtn1!.textContent),
        false,
        `Cache-miss bot desk-corner button must show icon only (no digit/no fake 0), got "${missBtn1!.textContent}"`
      )
      assert.equal(
        /\d/.test(missBtn2!.textContent),
        false,
        `Cache-miss bot desk-corner button must show icon only (no digit/no fake 0), got "${missBtn2!.textContent}"`
      )
    } finally {
      harness.cleanup()
    }
  })
})

// ============================================================================
// Module C: Office View Semantics & Owner-Approved Ergonomics
// ============================================================================

async function withIsolatedOfficeDom<T>(
  options: { hidden?: boolean; reducedMotion?: boolean },
  run: (ctx: {
    host: FakeElement
    setHidden: (hidden: boolean) => void
    rafQueue: Array<{ id: number; cb: (ts: number) => void }>
    getScheduledRafCount: () => number
    getCancelledRafCount: () => number
    stepRaf: (ts: number) => void
  }) => Promise<T>
): Promise<T> {
  const g = globalThis as Record<string, unknown>
  const prev = {
    doc: g.document,
    win: g.window,
    raf: g.requestAnimationFrame,
    craf: g.cancelAnimationFrame,
    el: g.HTMLElement,
    perfNow: globalThis.performance?.now
  }

  let docHidden = Boolean(options.hidden)
  let fakeNowMs = 10_000
  let nextRafId = 1
  let scheduledCount = 0
  let cancelledCount = 0
  const rafQueue: Array<{ id: number; cb: (ts: number) => void }> = []
  const docListeners = new Map<string, Array<(ev: unknown) => void>>()

  if (globalThis.performance) {
    globalThis.performance.now = () => fakeNowMs
  }
  g.HTMLElement = FakeElement
  g.requestAnimationFrame = (cb: (ts: number) => void) => {
    scheduledCount += 1
    const id = nextRafId++
    rafQueue.push({ id, cb })
    return id
  }
  g.cancelAnimationFrame = (id: number) => {
    const idx = rafQueue.findIndex((item) => item.id === id)
    if (idx >= 0) {
      rafQueue.splice(idx, 1)
      cancelledCount += 1
    }
  }
  g.window = {
    matchMedia: (q: string) => ({
      matches: q.includes('prefers-reduced-motion') ? Boolean(options.reducedMotion) : false,
      addEventListener() {}
    })
  }
  g.document = {
    get hidden() {
      return docHidden
    },
    get visibilityState() {
      return docHidden ? 'hidden' : 'visible'
    },
    createElement: (tag: string) => new FakeElement(tag),
    createElementNS: (_ns: string, tag: string) => new FakeElement(tag),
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
    }
  }

  const host = new FakeElement('div')
  try {
    return await run({
      host,
      setHidden(next: boolean) {
        docHidden = next
        for (const fn of [...(docListeners.get('visibilitychange') ?? [])]) fn({})
      },
      rafQueue,
      getScheduledRafCount: () => scheduledCount,
      getCancelledRafCount: () => cancelledCount,
      stepRaf(deltaMs: number) {
        fakeNowMs += deltaMs
        const batch = rafQueue.splice(0, rafQueue.length)
        for (const entry of batch) entry.cb(fakeNowMs)
      }
    })
  } finally {
    if (globalThis.performance && prev.perfNow) {
      globalThis.performance.now = prev.perfNow
    }
    g.document = prev.doc
    g.window = prev.win
    g.requestAnimationFrame = prev.raf
    g.cancelAnimationFrame = prev.craf
    g.HTMLElement = prev.el
  }
}

describe('Module C: Office View Semantics & Owner-Approved Ergonomics', () => {
  it('C.1 maps groups to offices, hides empty rooms without residents/visitors, and switches wide (>=560 center corridor) vs narrow (<560 left corridor)', async () => {
    const mod = await loadOfficeStageModule()
    assert.equal(mod.OFFICE_WIDE_BREAKPOINT_PX, 560)
    assert.equal(mod.resolveOfficeLayoutMode(640), 'wide')
    assert.equal(mod.resolveOfficeLayoutMode(560), 'wide')
    assert.equal(mod.resolveOfficeLayoutMode(559), 'narrow')
    assert.equal(mod.resolveOfficeLayoutMode(320), 'narrow')

    await withIsolatedOfficeDom({ reducedMotion: true }, async ({ host }) => {
      const grpA = makeGroup({ id: 'grp-a', name: 'Office Alpha', order: 0 })
      const grpB = makeGroup({ id: 'grp-b', name: 'Office Beta', order: 1 })
      const grpEmpty = makeGroup({ id: 'grp-empty', name: 'Ghost Empty Room', order: 2 })

      const botA = makeBot({ id: 'bot-a', name: 'Alice', groupId: 'grp-a', state: 'running' })
      const botB = makeBot({ id: 'bot-b', name: 'Bob', groupId: 'grp-b', state: 'idle' })

      const ctrl = new mod.OfficeStageController(host as unknown as HTMLElement, {
        populateAvatarSlot: () => {},
        getOpenChatsCount: () => null,
        onFocusBot: () => {},
        onFocusPeerCollab: () => {},
        onOpenBotDetail: () => {},
        onOpenBotMenu: () => {},
        prefersReducedMotion: () => true
      })

      try {
        // Wide boundary: 560px -> dual column + center corridor
        ctrl.update({
          groups: [grpA, grpB, grpEmpty],
          bots: [botA, botB],
          width: 560,
          locale: 'en',
          msg: getMessages('en')
        })
        const stageWide = host.querySelector('[data-office-layout]')
        assert.ok(stageWide, 'Expected office stage root with data-office-layout')
        assert.equal(stageWide!.getAttribute('data-office-layout'), 'wide')
        assert.equal(stageWide!.getAttribute('data-corridor-position'), 'center')
        assert.ok(host.querySelector('[data-office-room="grp-a"]'))
        assert.ok(host.querySelector('[data-office-room="grp-b"]'))
        assert.equal(
          host.querySelector('[data-office-room="grp-empty"]'),
          null,
          'Empty office with 0 residents and 0 visitors must be hidden outside Organize Mode'
        )

        // Wide 640px
        ctrl.update({
          groups: [grpA, grpB, grpEmpty],
          bots: [botA, botB],
          width: 640,
          locale: 'en',
          msg: getMessages('en')
        })
        assert.equal(host.querySelector('[data-office-layout]')?.getAttribute('data-office-layout'), 'wide')
        assert.equal(host.querySelector('[data-office-layout]')?.getAttribute('data-corridor-position'), 'center')

        // Narrow boundary: 559px -> single column + left corridor
        ctrl.update({
          groups: [grpA, grpB, grpEmpty],
          bots: [botA, botB],
          width: 559,
          locale: 'en',
          msg: getMessages('en')
        })
        assert.equal(host.querySelector('[data-office-layout]')?.getAttribute('data-office-layout'), 'narrow')
        assert.equal(host.querySelector('[data-office-layout]')?.getAttribute('data-corridor-position'), 'left')

        // Narrow 320px
        ctrl.update({
          groups: [grpA, grpB, grpEmpty],
          bots: [botA, botB],
          width: 320,
          locale: 'en',
          msg: getMessages('en')
        })
        assert.equal(host.querySelector('[data-office-layout]')?.getAttribute('data-office-layout'), 'narrow')
        assert.equal(host.querySelector('[data-office-layout]')?.getAttribute('data-corridor-position'), 'left')
      } finally {
        ctrl.dispose()
      }
    })
  })

  it('C.2a prioritizes needs-you/error over earlier pending for primary anchor and renders 1 Home Ghost Dock + 1 Primary + (N-1) Holo clones with ×N badges (N=2 and N=3)', async () => {
    const mod = await loadOfficeStageModule()

    await withIsolatedOfficeDom({ reducedMotion: true }, async ({ host }) => {
      const grpA = makeGroup({ id: 'grp-office-a', name: 'Office A', order: 0 })
      const grpB = makeGroup({ id: 'grp-office-b', name: 'Office B', order: 1 })
      const grpC = makeGroup({ id: 'grp-office-c', name: 'Office C', order: 2 })
      const grpD = makeGroup({ id: 'grp-office-d', name: 'Office D', order: 3 })

      const ctrl = new mod.OfficeStageController(host as unknown as HTMLElement, {
        populateAvatarSlot: () => {},
        getOpenChatsCount: () => null,
        onFocusBot: () => {},
        onFocusPeerCollab: () => {},
        onOpenBotDetail: () => {},
        onOpenBotMenu: () => {},
        prefersReducedMotion: () => true
      })

      try {
        // N = 2: Office B is earlier pending, Office C is later needs_you -> Primary anchors in Office C, Holo (×2) in Office B
        const pB = makePeerCollabPair({
          lead: { id: 'lead-b', name: 'Lead B' },
          helper: { id: 'helper-a', name: 'Helper A' },
          targetChatId: 'chat-ab-early',
          topicShort: 'Review API contract',
          updatedAt: BASE_NOW - 60_000
        })
        const pC = makePeerCollabPair({
          lead: { id: 'lead-c', name: 'Lead C' },
          helper: { id: 'helper-a', name: 'Helper A' },
          targetChatId: 'chat-ac-urgent',
          topicShort: 'Unblock approval',
          updatedAt: BASE_NOW - 10_000
        })

        const helperA = makeBot({
          id: 'helper-a',
          name: 'Helper A',
          groupId: 'grp-office-a',
          state: 'running',
          peerEdges: [pB.helperInbound, pC.helperInbound]
        })
        const leadB = makeBot({
          id: 'lead-b',
          name: 'Lead B',
          groupId: 'grp-office-b',
          state: 'waiting',
          peerEdges: [pB.leadOutbound]
        })
        const leadC = makeBot({
          id: 'lead-c',
          name: 'Lead C',
          groupId: 'grp-office-c',
          state: 'needs_you',
          needsYouCount: 1,
          peerEdges: [pC.leadOutbound]
        })

        ctrl.update({
          groups: [grpA, grpB, grpC],
          bots: [helperA, leadB, leadC],
          width: 640,
          locale: 'en',
          msg: getMessages('en')
        })

        const roomA = host.querySelector('[data-office-room="grp-office-a"]')!
        const roomB = host.querySelector('[data-office-room="grp-office-b"]')!
        const roomC = host.querySelector('[data-office-room="grp-office-c"]')!
        assert.ok(roomA && roomB && roomC, 'All 3 offices must render')

        assert.equal(roomA.querySelectorAll('[data-office-ghost-bot="helper-a"]').length, 1, 'Office A must show 1 Home Ghost Dock')
        assert.equal(roomC.querySelectorAll('[data-office-visitor-bot="helper-a"][data-visitor-kind="primary"]').length, 1, 'Office C (needs_you) must anchor the physical Primary visitor')
        const holoInB = roomB.querySelector('[data-office-visitor-bot="helper-a"][data-visitor-kind="holo"]')
        assert.ok(holoInB, 'Office B (pending) must show Holo clone')
        assert.equal(holoInB!.querySelector('[data-office-holo-badge]')?.textContent.trim(), '×2')

        // N = 3: Office C has state='error' (later), Office B & D are earlier pending -> Primary in C, 2 Holos (each ×3) in B and D
        const pD = makePeerCollabPair({
          lead: { id: 'lead-d', name: 'Lead D' },
          helper: { id: 'helper-a', name: 'Helper A' },
          targetChatId: 'chat-ad-mid',
          topicShort: 'Trace latency',
          updatedAt: BASE_NOW - 40_000
        })
        const helperA3 = { ...helperA, peerEdges: [pB.helperInbound, pD.helperInbound, pC.helperInbound] }
        const leadCError = { ...leadC, state: 'error' as const, needsYouCount: 0 }
        const leadD = makeBot({
          id: 'lead-d',
          name: 'Lead D',
          groupId: 'grp-office-d',
          state: 'running',
          peerEdges: [pD.leadOutbound]
        })

        ctrl.update({
          groups: [grpA, grpB, grpC, grpD],
          bots: [helperA3, leadB, leadCError, leadD],
          width: 640,
          locale: 'en',
          msg: getMessages('en')
        })

        assert.equal(host.querySelectorAll('[data-office-ghost-bot="helper-a"]').length, 1)
        assert.equal(
          host.querySelector('[data-office-room="grp-office-c"]')?.querySelectorAll('[data-office-visitor-bot="helper-a"][data-visitor-kind="primary"]').length,
          1,
          'Office C (error) must anchor Primary visitor for N=3'
        )
        const holos3 = host.querySelectorAll('[data-office-visitor-bot="helper-a"][data-visitor-kind="holo"]')
        assert.equal(holos3.length, 2, 'N=3 must render strictly 2 Holo clones')
        for (const holo of holos3) {
          assert.equal(holo.querySelector('[data-office-holo-badge]')?.textContent.trim(), '×3')
        }
      } finally {
        ctrl.dispose()
      }
    })
  })

  it('C.2b anchors earliest pending when both targets are pending (N=2), and renders 0 holo clones / no ×1 badge for single cross-office visit (N=1)', async () => {
    const mod = await loadOfficeStageModule()

    await withIsolatedOfficeDom({ reducedMotion: true }, async ({ host }) => {
      const grpA = makeGroup({ id: 'grp-office-a', name: 'Office A', order: 0 })
      const grpB = makeGroup({ id: 'grp-office-b', name: 'Office B', order: 1 })
      const grpC = makeGroup({ id: 'grp-office-c', name: 'Office C', order: 2 })

      const ctrl = new mod.OfficeStageController(host as unknown as HTMLElement, {
        populateAvatarSlot: () => {},
        getOpenChatsCount: () => null,
        onFocusBot: () => {},
        onFocusPeerCollab: () => {},
        onOpenBotDetail: () => {},
        onOpenBotMenu: () => {},
        prefersReducedMotion: () => true
      })

      try {
        // Both pending: Office B is LATER, Office C is EARLIER -> Primary anchors in Office C, Holo (×2) in Office B
        const pBLater = makePeerCollabPair({
          lead: { id: 'lead-b', name: 'Lead B' },
          helper: { id: 'helper-a', name: 'Helper A' },
          targetChatId: 'chat-later-b',
          topicShort: 'Later pending task',
          updatedAt: BASE_NOW - 5_000
        })
        const pCEarly = makePeerCollabPair({
          lead: { id: 'lead-c', name: 'Lead C' },
          helper: { id: 'helper-a', name: 'Helper A' },
          targetChatId: 'chat-early-c',
          topicShort: 'Earliest pending task',
          updatedAt: BASE_NOW - 90_000
        })

        const helperA = makeBot({
          id: 'helper-a',
          name: 'Helper A',
          groupId: 'grp-office-a',
          state: 'running',
          peerEdges: [pBLater.helperInbound, pCEarly.helperInbound]
        })
        const leadB = makeBot({ id: 'lead-b', name: 'Lead B', groupId: 'grp-office-b', state: 'waiting', peerEdges: [pBLater.leadOutbound] })
        const leadC = makeBot({ id: 'lead-c', name: 'Lead C', groupId: 'grp-office-c', state: 'waiting', peerEdges: [pCEarly.leadOutbound] })

        ctrl.update({
          groups: [grpA, grpB, grpC],
          bots: [helperA, leadB, leadC],
          width: 640,
          locale: 'en',
          msg: getMessages('en')
        })

        assert.equal(
          host.querySelector('[data-office-room="grp-office-c"]')?.querySelectorAll('[data-office-visitor-bot="helper-a"][data-visitor-kind="primary"]').length,
          1,
          'Earliest pending (Office C) must anchor the physical Primary visitor'
        )
        const holoB = host.querySelector('[data-office-room="grp-office-b"]')?.querySelector('[data-office-visitor-bot="helper-a"][data-visitor-kind="holo"]')
        assert.ok(holoB, 'Later pending (Office B) must be a Holo clone')
        assert.equal(holoB!.querySelector('[data-office-holo-badge]')?.textContent.trim(), '×2')

        // N = 1: single cross-office collaboration -> 1 Home Ghost Dock + 1 Primary + 0 Holos + no ×1 badge
        const helperSingle = makeBot({
          id: 'helper-a',
          name: 'Helper A',
          groupId: 'grp-office-a',
          state: 'running',
          peerEdges: [pCEarly.helperInbound]
        })
        ctrl.update({
          groups: [grpA, grpC],
          bots: [helperSingle, leadC],
          width: 640,
          locale: 'en',
          msg: getMessages('en')
        })

        assert.equal(host.querySelectorAll('[data-office-ghost-bot="helper-a"]').length, 1)
        assert.equal(host.querySelectorAll('[data-office-visitor-bot="helper-a"][data-visitor-kind="primary"]').length, 1)
        assert.equal(host.querySelectorAll('[data-office-visitor-bot="helper-a"][data-visitor-kind="holo"]').length, 0)
        assert.equal(host.querySelectorAll('[data-office-holo-badge]').length, 0)
        assert.equal(host.textContent.includes('×1'), false, 'N=1 must NEVER render a ×1 badge')
      } finally {
        ctrl.dispose()
      }
    })
  })

  it('C.2c dispatches distinct targetChatId to focusPeerCollab when clicking Primary vs Holo visitor seats', async () => {
    const mod = await loadOfficeStageModule()

    await withIsolatedOfficeDom({ reducedMotion: true }, async ({ host }) => {
      const grpA = makeGroup({ id: 'grp-office-a', name: 'Office A', order: 0 })
      const grpB = makeGroup({ id: 'grp-office-b', name: 'Office B', order: 1 })
      const grpC = makeGroup({ id: 'grp-office-c', name: 'Office C', order: 2 })

      const pB = makePeerCollabPair({
        lead: { id: 'lead-b', name: 'Lead B' },
        helper: { id: 'helper-a', name: 'Helper A' },
        targetChatId: 'chat-target-b-882',
        topicShort: 'Audit Billing',
        updatedAt: BASE_NOW - 50_000
      })
      const pC = makePeerCollabPair({
        lead: { id: 'lead-c', name: 'Lead C' },
        helper: { id: 'helper-a', name: 'Helper A' },
        targetChatId: 'chat-target-c-991',
        topicShort: 'Urgent Migration',
        updatedAt: BASE_NOW - 10_000
      })

      const helperA = makeBot({ id: 'helper-a', name: 'Helper A', groupId: 'grp-office-a', state: 'running', peerEdges: [pB.helperInbound, pC.helperInbound] })
      const leadB = makeBot({ id: 'lead-b', name: 'Lead B', groupId: 'grp-office-b', state: 'waiting', peerEdges: [pB.leadOutbound] })
      const leadC = makeBot({ id: 'lead-c', name: 'Lead C', groupId: 'grp-office-c', state: 'needs_you', needsYouCount: 1, peerEdges: [pC.leadOutbound] })

      const collabCalls: Array<{ helperBotId: string; targetChatId: string | null | undefined; topicShort: string | null | undefined }> = []
      const ctrl = new mod.OfficeStageController(host as unknown as HTMLElement, {
        populateAvatarSlot: () => {},
        getOpenChatsCount: () => null,
        onFocusBot: () => {},
        onFocusPeerCollab: (helperBotId, targetChatId, topicShort) => {
          collabCalls.push({ helperBotId, targetChatId, topicShort })
        },
        onOpenBotDetail: () => {},
        onOpenBotMenu: () => {},
        prefersReducedMotion: () => true
      })

      try {
        ctrl.update({
          groups: [grpA, grpB, grpC],
          bots: [helperA, leadB, leadC],
          width: 640,
          locale: 'en',
          msg: getMessages('en')
        })

        const primarySeat = host.querySelector('[data-office-visitor-bot="helper-a"][data-visitor-kind="primary"]')
        const holoSeat = host.querySelector('[data-office-visitor-bot="helper-a"][data-visitor-kind="holo"]')
        assert.ok(primarySeat && holoSeat)

        primarySeat!.dispatchClick()
        holoSeat!.dispatchClick()

        assert.equal(collabCalls.length, 2)
        assert.equal(collabCalls[0].helperBotId, 'helper-a')
        assert.equal(collabCalls[0].targetChatId, 'chat-target-c-991')
        assert.equal(collabCalls[1].helperBotId, 'helper-a')
        assert.equal(collabCalls[1].targetChatId, 'chat-target-b-882')
      } finally {
        ctrl.dispose()
      }
    })
  })

  it('C.3 caps same-room visitors at 2 non-overlapping seats and renders +1 / +3 overflow badges for 3 / 5 visitors (none for 2)', async () => {
    const mod = await loadOfficeStageModule()
    assert.equal(mod.OFFICE_MAX_VISIBLE_VISITORS, 2)

    await withIsolatedOfficeDom({ reducedMotion: true }, async ({ host }) => {
      const grpHost = makeGroup({ id: 'grp-host', name: 'Core Project', order: 0 })
      const grpStaff = makeGroup({ id: 'grp-staff', name: 'Specialists', order: 1 })

      const ctrl = new mod.OfficeStageController(host as unknown as HTMLElement, {
        populateAvatarSlot: () => {},
        getOpenChatsCount: () => null,
        onFocusBot: () => {},
        onFocusPeerCollab: () => {},
        onOpenBotDetail: () => {},
        onOpenBotMenu: () => {},
        prefersReducedMotion: () => true
      })

      const renderVisitorCount = (visitorCount: number) => {
        const helpers: FleetBotNode[] = []
        const leadEdges: FleetPeerEdge[] = []
        for (let i = 1; i <= visitorCount; i += 1) {
          const pair = makePeerCollabPair({
            lead: { id: 'lead-core', name: 'Core Lead' },
            helper: { id: `visitor-${i}`, name: `Visitor ${i}` },
            targetChatId: `chat-v-${i}`,
            topicShort: `Workstream ${i}`,
            updatedAt: BASE_NOW - (10 - i) * 5_000
          })
          leadEdges.push(pair.leadOutbound)
          helpers.push(
            makeBot({
              id: `visitor-${i}`,
              name: `Visitor ${i}`,
              groupId: 'grp-staff',
              state: 'running',
              peerEdges: [pair.helperInbound]
            })
          )
        }
        const lead = makeBot({
          id: 'lead-core',
          name: 'Core Lead',
          groupId: 'grp-host',
          state: 'waiting',
          peerEdges: leadEdges
        })
        ctrl.update({
          groups: [grpHost, grpStaff],
          bots: [lead, ...helpers],
          width: 640,
          locale: 'en',
          msg: getMessages('en')
        })
        return host.querySelector('[data-office-room="grp-host"]')!
      }

      try {
        // 2 visitors -> 2 seats, 0 overflow badge
        const room2 = renderVisitorCount(2)
        const seats2 = room2.querySelectorAll('[data-office-visitor-bot]')
        assert.equal(seats2.length, 2)
        assert.deepEqual(seats2.map((s) => s.getAttribute('data-visitor-slot')), ['0', '1'])
        assert.equal(room2.querySelector('[data-office-visitor-overflow]'), null)

        // 3 visitors -> 2 seats + "+1" badge
        const room3 = renderVisitorCount(3)
        const seats3 = room3.querySelectorAll('[data-office-visitor-bot]')
        assert.equal(seats3.length, 2)
        assert.deepEqual(seats3.map((s) => s.getAttribute('data-visitor-slot')), ['0', '1'])
        const badge3 = room3.querySelector('[data-office-visitor-overflow]')
        assert.ok(badge3, '3 visitors must render overflow badge')
        assert.equal(badge3!.getAttribute('data-overflow-count'), '1')
        assert.ok(badge3!.textContent.includes('+1'))

        // 5 visitors -> 2 seats + "+3" badge
        const room5 = renderVisitorCount(5)
        const seats5 = room5.querySelectorAll('[data-office-visitor-bot]')
        assert.equal(seats5.length, 2)
        assert.deepEqual(seats5.map((s) => s.getAttribute('data-visitor-slot')), ['0', '1'])
        const badge5 = room5.querySelector('[data-office-visitor-overflow]')
        assert.ok(badge5, '5 visitors must render overflow badge')
        assert.equal(badge5!.getAttribute('data-overflow-count'), '3')
        assert.ok(badge5!.textContent.includes('+3'))
      } finally {
        ctrl.dispose()
      }
    })
  })

  it('C.4 implements Owner Q1 efficiency-first clicks (avatar -> focusBot, visitor -> focusPeerCollab, ❐ -> Chats tab, worker light -> Tasks tab) without cross-triggering', async () => {
    const grpEng = makeGroup({ id: 'grp-eng', name: 'Engineering', order: 0 })
    const grpStaff = makeGroup({ id: 'grp-staff', name: 'Staff', order: 1 })
    const pair = makePeerCollabPair({
      lead: { id: 'bot-lead', name: 'Lead Eng' },
      helper: { id: 'bot-helper', name: 'Helper QA' },
      targetChatId: 'chat-q1-collab',
      topicShort: 'Verify Q1 clicks',
      updatedAt: BASE_NOW - 15_000
    })

    const lead = makeBot({
      id: 'bot-lead',
      name: 'Lead Eng',
      groupId: 'grp-eng',
      state: 'running',
      runningWorkerCount: 1,
      workers: [makeWorker({ id: 'wk-q1', state: 'working', taskTitle: 'Run smoke checks' })],
      peerEdges: [pair.leadOutbound]
    })
    const helper = makeBot({
      id: 'bot-helper',
      name: 'Helper QA',
      groupId: 'grp-staff',
      state: 'running',
      peerEdges: [pair.helperInbound]
    })

    const harness = await mountBotFleetApp({
      snapshot: makeSnapshot({ groups: [grpEng, grpStaff], bots: [lead, helper], viewMode: 'office' }),
      width: 640
    })

    try {
      const stageHost = harness.root.querySelector('[data-fleet-slot="stage"]')
      assert.ok(stageHost, 'Expected persistent stageHost')

      // 1. Click resident bot avatar -> focusBot only (no drawer)
      harness.requests.length = 0
      const focusBtn = stageHost!.querySelector('[data-office-bot-focus="bot-lead"]')
      assert.ok(focusBtn, 'Expected [data-office-bot-focus="bot-lead"]')
      focusBtn!.dispatchClick(harness.docListeners)
      await new Promise((r) => setTimeout(r, 20))
      assert.equal(
        harness.requests.some(
          (r) => r.method === 'fleet.focusBot' && (r.input as { botId?: string })?.botId === 'bot-lead'
        ),
        true
      )
      assert.equal(harness.root.querySelector('.bf-detail-overlay.is-open'), null, 'Avatar click must NOT open detail drawer')

      // 2. Click visitor seat -> focusPeerCollab with targetChatId (no focusBot, no drawer)
      harness.requests.length = 0
      const visitorSeat = stageHost!.querySelector('[data-office-visitor-bot="bot-helper"]')
      assert.ok(visitorSeat, 'Expected [data-office-visitor-bot="bot-helper"]')
      visitorSeat!.dispatchClick(harness.docListeners)
      await new Promise((r) => setTimeout(r, 20))
      assert.equal(
        harness.requests.some(
          (r) =>
            r.method === 'fleet.focusPeerCollab' &&
            (r.input as { helperBotId?: string; targetChatId?: string })?.helperBotId === 'bot-helper' &&
            (r.input as { targetChatId?: string })?.targetChatId === 'chat-q1-collab'
        ),
        true
      )
      assert.equal(harness.requests.some((r) => r.method === 'fleet.focusBot'), false)

      // 3. Click desk-corner ❐ chats button -> opens detail drawer directly on Chats tab (no focusBot)
      harness.requests.length = 0
      const chatsBtn = stageHost!.querySelector('[data-office-chats-btn="bot-lead"]')
      assert.ok(chatsBtn, 'Expected [data-office-chats-btn="bot-lead"]')
      chatsBtn!.dispatchClick(harness.docListeners)
      await new Promise((r) => setTimeout(r, 25))
      assert.equal(harness.requests.some((r) => r.method === 'fleet.focusBot'), false, '❐ click must NOT trigger focusBot')
      assert.equal(harness.root.querySelector('#bf-detail-tab-chats')?.getAttribute('aria-selected'), 'true')
      harness.root.querySelector('.bf-detail-flip-btn')?.dispatchClick(harness.docListeners)
      await new Promise((r) => setTimeout(r, 220))

      // 4. Click desk-edge Worker light dot -> opens detail drawer directly on Tasks tab (no focusBot)
      harness.requests.length = 0
      const workerLightsBtn = stageHost!.querySelector('[data-office-worker-lights="bot-lead"]')
      assert.ok(workerLightsBtn, 'Expected [data-office-worker-lights="bot-lead"]')
      workerLightsBtn!.dispatchClick(harness.docListeners)
      await new Promise((r) => setTimeout(r, 25))
      assert.equal(harness.requests.some((r) => r.method === 'fleet.focusBot'), false, 'Worker light click must NOT trigger focusBot')
      assert.equal(harness.root.querySelector('#bf-detail-tab-tasks')?.getAttribute('aria-selected'), 'true')
    } finally {
      harness.cleanup()
    }
  })

  it('C.5 enforces Owner Q2 Phase 1 group move via existing bot-menu Popover (moveBot) with 0 draggable="true" cross-room drag', async () => {
    const grpEng = makeGroup({ id: 'grp-eng', name: 'Engineering', order: 0 })
    const grpOps = makeGroup({ id: 'grp-ops', name: 'Operations', order: 1 })
    const botA = makeBot({ id: 'bot-move-1', name: 'Movable Bot', groupId: 'grp-eng', state: 'running' })
    const botB = makeBot({ id: 'bot-ops-1', name: 'Ops Anchor', groupId: 'grp-ops', state: 'idle' })

    const harness = await mountBotFleetApp({
      snapshot: makeSnapshot({ groups: [grpEng, grpOps], bots: [botA, botB], viewMode: 'office' }),
      width: 640
    })

    try {
      const stageHost = harness.root.querySelector('[data-fleet-slot="stage"]')
      assert.ok(stageHost, 'Expected persistent stageHost')

      assert.equal(
        stageHost!.querySelectorAll('[draggable="true"]').length,
        0,
        'Owner Q2: Phase 1 office view must NOT implement pointer drag-to-move (draggable="true")'
      )

      const menuBtn = stageHost!.querySelector('[data-office-bot-menu="bot-move-1"]')
      assert.ok(menuBtn, 'Expected [data-office-bot-menu="bot-move-1"] trigger for existing bot-menu Popover')
      menuBtn!.dispatchClick(harness.docListeners)

      const popover = harness.root.querySelector('.bf-popover[role="menu"]')
      assert.ok(popover, 'Clicking office bot menu trigger must open existing bot-menu Popover')

      const opsMenuItem = popover!
        .querySelectorAll('.bf-menu-item')
        .find((item) => item.textContent.includes('Operations'))
      assert.ok(opsMenuItem, 'Expected target group "Operations" inside bot-menu Popover')
      opsMenuItem!.dispatchClick(harness.docListeners)
      await new Promise((r) => setTimeout(r, 25))

      assert.equal(
        harness.requests.some(
          (r) =>
            r.method === 'fleet.moveBot' &&
            (r.input as { botId?: string; targetGroupId?: string })?.botId === 'bot-move-1' &&
            (r.input as { targetGroupId?: string })?.targetGroupId === 'grp-ops'
        ),
        true,
        'Selecting group in bot-menu Popover must trigger fleet.moveBot'
      )
    } finally {
      harness.cleanup()
    }
  })
})

// ============================================================================
// Module D: Power Saving (rAF), Security (XSS), Visuals & 11-Locale Parity
// ============================================================================

describe('Module D: On-Demand rAF, Zero innerHTML/XSS, Zero backdrop-filter & 11-Locale Parity', () => {
  it('D.1 schedules 0 rAF when idle/non-moving/hidden/reduced-motion, and positively runs then stops rAF for active walks', async () => {
    const mod = await loadOfficeStageModule()
    const grpA = makeGroup({ id: 'grp-a', name: 'Room A', order: 0 })
    const grpB = makeGroup({ id: 'grp-b', name: 'Room B', order: 1 })
    const pair = makePeerCollabPair({
      lead: { id: 'lead-b', name: 'Lead B' },
      helper: { id: 'helper-a', name: 'Helper A' },
      targetChatId: 'chat-walk-1',
      topicShort: 'Walk test',
      updatedAt: BASE_NOW
    })

    const helperIdle = makeBot({ id: 'helper-a', name: 'Helper A', groupId: 'grp-a', state: 'idle' })
    const helperRunningSameRoom = makeBot({ id: 'helper-a', name: 'Helper A', groupId: 'grp-a', state: 'running', runningWorkerCount: 1 })
    const helperVisiting = makeBot({ id: 'helper-a', name: 'Helper A', groupId: 'grp-a', state: 'running', peerEdges: [pair.helperInbound] })
    const leadIdle = makeBot({ id: 'lead-b', name: 'Lead B', groupId: 'grp-b', state: 'idle' })
    const leadWaiting = makeBot({ id: 'lead-b', name: 'Lead B', groupId: 'grp-b', state: 'waiting', peerEdges: [pair.leadOutbound] })

    // 1. Idle + non-movement patch -> 0 rAF; then start walk -> positive rAF -> completes -> stops scheduling
    await withIsolatedOfficeDom({ hidden: false, reducedMotion: false }, async ({
      host,
      rafQueue,
      getScheduledRafCount,
      getCancelledRafCount,
      stepRaf,
      setHidden
    }) => {
      const ctrl = new mod.OfficeStageController(host as unknown as HTMLElement, {
        populateAvatarSlot: () => {},
        getOpenChatsCount: () => null,
        onFocusBot: () => {},
        onFocusPeerCollab: () => {},
        onOpenBotDetail: () => {},
        onOpenBotMenu: () => {},
        prefersReducedMotion: () => false
      })

      try {
        // Initial mount with no walks
        ctrl.update({ groups: [grpA, grpB], bots: [helperIdle, leadIdle], width: 640, locale: 'en', msg: getMessages('en') })
        assert.equal(ctrl.getActiveWalkCount(), 0)
        assert.equal(getScheduledRafCount(), 0, 'Initial idle render must schedule 0 rAF')

        // Non-movement status patch (same office)
        ctrl.update({ groups: [grpA, grpB], bots: [helperRunningSameRoom, leadIdle], width: 640, locale: 'en', msg: getMessages('en') })
        assert.equal(ctrl.getActiveWalkCount(), 0)
        assert.equal(getScheduledRafCount(), 0, 'Non-movement patch must schedule 0 rAF')

        // Positive anti-vacuous check: Helper A starts walking from Room A -> Room B
        ctrl.update({ groups: [grpA, grpB], bots: [helperVisiting, leadWaiting], width: 640, locale: 'en', msg: getMessages('en') })
        assert.ok(ctrl.getActiveWalkCount() > 0, 'Cross-office transition must start an active walk')
        assert.ok(getScheduledRafCount() >= 1, 'Active walk while visible & non-reduced-motion must schedule rAF')

        // Advance deterministic fake timestamps (both rAF ts & performance.now) until walk completes
        for (const deltaMs of [16, 160, 320, 640, 1_500, 3_000]) {
          stepRaf(deltaMs)
        }
        assert.equal(ctrl.getActiveWalkCount(), 0, 'Walk must complete and drop activeWalks to 0')
        const countAfterFinish = getScheduledRafCount()
        assert.equal(rafQueue.length, 0, 'Must NOT keep scheduling rAF after activeWalks reaches 0')
        assert.equal(getScheduledRafCount(), countAfterFinish)

        // Start a return walk (Room B -> Room A), then hide tab -> must cancel active rAF and schedule 0 more
        ctrl.update({ groups: [grpA, grpB], bots: [helperIdle, leadIdle], width: 640, locale: 'en', msg: getMessages('en') })
        assert.ok(rafQueue.length >= 1, 'Return walk must queue rAF while visible')
        setHidden(true)
        ctrl.setHidden(true)
        assert.ok(getCancelledRafCount() >= 1, 'Hiding document must cancel pending walk rAF')
        assert.equal(rafQueue.length, 0, 'No rAF may remain queued when document.hidden === true')

        // Trigger another walk while hidden -> strictly 0 new rAF scheduled
        const beforeHiddenWalk = getScheduledRafCount()
        ctrl.update({ groups: [grpA, grpB], bots: [helperVisiting, leadWaiting], width: 640, locale: 'en', msg: getMessages('en') })
        assert.equal(getScheduledRafCount(), beforeHiddenWalk, 'Starting walk while document.hidden===true must schedule 0 rAF')
      } finally {
        ctrl.dispose()
      }
    })

    // 2. prefers-reduced-motion: reduce -> strictly 0 rAF even on cross-office walk
    await withIsolatedOfficeDom({ hidden: false, reducedMotion: true }, async ({
      host,
      getScheduledRafCount
    }) => {
      const ctrl = new mod.OfficeStageController(host as unknown as HTMLElement, {
        populateAvatarSlot: () => {},
        getOpenChatsCount: () => null,
        onFocusBot: () => {},
        onFocusPeerCollab: () => {},
        onOpenBotDetail: () => {},
        onOpenBotMenu: () => {},
        prefersReducedMotion: () => true
      })

      try {
        ctrl.update({ groups: [grpA, grpB], bots: [helperIdle, leadIdle], width: 640, locale: 'en', msg: getMessages('en') })
        ctrl.update({ groups: [grpA, grpB], bots: [helperVisiting, leadWaiting], width: 640, locale: 'en', msg: getMessages('en') })
        assert.equal(ctrl.getActiveWalkCount(), 0, 'Reduced motion must complete walk immediately without animation')
        assert.equal(getScheduledRafCount(), 0, 'prefers-reduced-motion: reduce must schedule 0 rAF')
      } finally {
        ctrl.dispose()
      }
    })
  })

  it('D.2 enforces Security Red Line: 0 innerHTML/outerHTML/insertAdjacentHTML in office-stage.ts and safe textContent XSS rendering at runtime', async () => {
    assert.ok(
      fs.existsSync(OFFICE_STAGE_FILE),
      'Security scan requires src/panel/office-stage.ts to exist first'
    )
    const rawSrc = fs.readFileSync(OFFICE_STAGE_FILE, 'utf8')
    const codeOnly = stripJsComments(rawSrc)
    assert.equal(
      /\b(?:innerHTML|outerHTML|insertAdjacentHTML)\b/.test(codeOnly),
      false,
      'src/panel/office-stage.ts must contain 0 innerHTML / outerHTML / insertAdjacentHTML calls'
    )

    const mod = await loadOfficeStageModule()
    await withIsolatedOfficeDom({ reducedMotion: true }, async ({ host }) => {
      const maliciousGroupName = '<svg onload=alert(1)>'
      const maliciousBotName = '<img src=x onerror=alert(1)>'
      const maliciousTaskTitle = '<script>alert(1)</script>'

      const grp = makeGroup({ id: 'grp-xss', name: maliciousGroupName, order: 0 })
      const bot = makeBot({
        id: 'bot-xss',
        name: maliciousBotName,
        groupId: 'grp-xss',
        state: 'running',
        runningWorkerCount: 1,
        workers: [makeWorker({ id: 'wk-xss', taskTitle: maliciousTaskTitle })],
        needsYouItems: [
          {
            uid: 'ny-xss',
            number: 1,
            title: maliciousTaskTitle,
            question: maliciousTaskTitle,
            chatId: 'chat-xss',
            chatKind: 'home',
            prLink: null
          }
        ]
      })

      const ctrl = new mod.OfficeStageController(host as unknown as HTMLElement, {
        populateAvatarSlot: () => {},
        getOpenChatsCount: () => 2,
        onFocusBot: () => {},
        onFocusPeerCollab: () => {},
        onOpenBotDetail: () => {},
        onOpenBotMenu: () => {},
        prefersReducedMotion: () => true
      })

      try {
        ctrl.update({
          groups: [grp],
          bots: [bot],
          width: 640,
          locale: 'en',
          msg: getMessages('en')
        })

        assert.ok(
          host.textContent.includes(maliciousBotName),
          'Malicious bot name must render literally as safe textContent'
        )
        assert.ok(
          host.textContent.includes(maliciousGroupName),
          'Malicious group name must render literally as safe textContent'
        )
        assert.equal(host.walk((n) => n.tagName === 'SCRIPT').length, 0, 'Must generate 0 <script> elements')
        assert.equal(
          host.walk((n) => n.tagName === 'IMG' && n.hasAttribute('onerror')).length,
          0,
          'Must generate 0 <img onerror> elements'
        )
        assert.equal(
          host.walk((n) => n.tagName === 'SVG' && n.hasAttribute('onload')).length,
          0,
          'Must generate 0 <svg onload> elements'
        )
      } finally {
        ctrl.dispose()
      }
    })
  })

  it('D.3 enforces Visual Red Line: office styles exist, contain 0 backdrop-filter declarations, and preserve styles.css Liquid Glass budget', () => {
    const hasDedicatedCss =
      fs.existsSync(OFFICE_STAGE_CSS_FILE) &&
      fs.readFileSync(OFFICE_STAGE_CSS_FILE, 'utf8').trim().length > 0
    const mainCssRaw = fs.readFileSync(PANEL_STYLES_CSS_FILE, 'utf8')
    const mainCssClean = mainCssRaw.replace(/\/\*[\s\S]*?\*\//g, '')
    const hasOfficeRulesInMain = /\.bf-office-[a-z0-9_-]+/i.test(mainCssClean)

    assert.ok(
      hasDedicatedCss || hasOfficeRulesInMain,
      'Missing office view styles: expected non-empty src/panel/office-stage.css or .bf-office-* rules in src/panel/styles.css'
    )

    const officeBlocks: string[] = []
    if (hasDedicatedCss) {
      const dedicatedClean = fs
        .readFileSync(OFFICE_STAGE_CSS_FILE, 'utf8')
        .replace(/\/\*[\s\S]*?\*\//g, '')
      officeBlocks.push(dedicatedClean)
    }

    let mainStandardBackdrop = 0
    let mainTotalBackdrop = 0
    for (const block of mainCssClean.split('}')) {
      const braceIdx = block.lastIndexOf('{')
      if (braceIdx < 0) continue
      const selector = block.slice(0, braceIdx).trim()
      const body = block.slice(braceIdx + 1)
      if (
        /\.bf-office|\bdata-fleet-slot="stage"|\.bf-slot-stage/.test(selector)
      ) {
        officeBlocks.push(`${selector} { ${body} }`)
      }
      for (const match of body.matchAll(/(?:^|[;\s])(-webkit-)?backdrop-filter\s*:\s*([^;!}]+)/gi)) {
        if (match[2].trim().toLowerCase() === 'none') continue
        mainTotalBackdrop += 1
        if (!match[1]) mainStandardBackdrop += 1
      }
    }

    assert.ok(officeBlocks.length > 0, 'Expected at least 1 office style block to inspect')
    const combinedOfficeCss = officeBlocks.join('\n')
    assert.equal(
      /(?:-webkit-)?backdrop-filter\s*:/i.test(combinedOfficeCss),
      false,
      'Visual Red Line: office styles must contain 0 backdrop-filter / -webkit-backdrop-filter declarations'
    )
    assert.ok(
      mainStandardBackdrop <= 8 && mainTotalBackdrop <= 14,
      `styles.css Liquid Glass budget exceeded: standard=${mainStandardBackdrop} (max 8), total=${mainTotalBackdrop} (max 14)`
    )
  })

  it('D.4 enforces 11-locale parity and non-empty values for all PR-A view mode and office stage i18n keys', () => {
    assert.equal(SUPPORTED_LOCALES.length, 11)
    const enRecord = MESSAGES.en as unknown as Record<string, unknown>

    for (const key of REQUIRED_PR_A_I18N_STRING_KEYS) {
      assert.ok(
        Object.prototype.hasOwnProperty.call(enRecord, key),
        `Missing required PR-A i18n key "${key}" in en locale`
      )
    }
    for (const key of REQUIRED_PR_A_I18N_FN_KEYS) {
      assert.ok(
        Object.prototype.hasOwnProperty.call(enRecord, key),
        `Missing required PR-A i18n function key "${key}" in en locale`
      )
    }

    const enKeys = Object.keys(MESSAGES.en).sort()
    for (const locale of SUPPORTED_LOCALES) {
      const bundle = MESSAGES[locale] as unknown as Record<string, unknown>
      assert.deepEqual(
        Object.keys(bundle).sort(),
        enKeys,
        `11-locale key parity mismatch for ${locale}`
      )

      for (const key of REQUIRED_PR_A_I18N_STRING_KEYS) {
        const val = bundle[key]
        assert.equal(typeof val, 'string', `${locale}.${key} must be a string`)
        assert.ok((val as string).trim().length > 0, `${locale}.${key} must be non-empty`)
      }

      for (const key of REQUIRED_PR_A_I18N_FN_KEYS) {
        const fn = bundle[key]
        assert.equal(typeof fn, 'function', `${locale}.${key} must be a function`)
        const sampleArg = key === 'officeGhostDockTooltip' ? 'Alpha' : 3
        const rendered = (fn as (arg: unknown) => string)(sampleArg)
        assert.equal(typeof rendered, 'string', `${locale}.${key} must return a string`)
        assert.ok(rendered.trim().length > 0, `${locale}.${key} returned empty string`)
        assert.ok(
          rendered.includes(String(sampleArg)),
          `${locale}.${key} output "${rendered}" must include argument "${String(sampleArg)}"`
        )
      }
    }
  })
})
