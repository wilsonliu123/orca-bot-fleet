import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { describe, it } from 'node:test'
import type { OrcaWorkerApi } from 'orca/worker'
import { BotFleetApp } from './panel/app.ts'
import {
  MESSAGES,
  SUPPORTED_LOCALES,
  type LocaleCode,
  type UiMessages,
  getMessages
} from './panel/i18n.ts'
import * as protocolMod from './protocol.ts'
import type {
  FleetAutomationItem,
  FleetBotDetail,
  FleetBotDoneHistoryResponse,
  FleetBotNode,
  FleetGroup,
  FleetKanbanBotData,
  FleetKanbanDataResponse,
  FleetKanbanDoneItem,
  FleetKanbanItem,
  FleetPatch,
  FleetRecentCompletion,
  FleetSnapshot,
  FleetWorkerNode
} from './protocol.ts'
import { FleetEngine } from './worker.ts'

const SRC_DIR = path.dirname(new URL(import.meta.url).pathname)
const REPO_ROOT = path.resolve(SRC_DIR, '..')
const PROTOCOL_FILE = path.join(SRC_DIR, 'protocol.ts')
const KANBAN_STAGE_FILE = path.join(SRC_DIR, 'panel', 'kanban-stage.ts')
const KANBAN_STAGE_CSS_FILE = path.join(SRC_DIR, 'panel', 'kanban-stage.css')
const PANEL_INDEX_HTML_FILE = path.join(SRC_DIR, 'panel', 'index.html')
const PANEL_STYLES_CSS_FILE = path.join(SRC_DIR, 'panel', 'styles.css')
const MANIFEST_FILE = path.join(REPO_ROOT, 'orca-plugin.json')

const BASE_NOW = 1_767_100_000_000

const BASELINE_CAPABILITIES = [
  'workspace:read',
  'workspace:write',
  'agent:read',
  'storage:own'
] as const

const REQUIRED_KANBAN_I18N_STRING_KEYS = [
  'viewModeToggleToKanban',
  'viewModeKanban',
  'kanbanStageAriaLabel',
  'kanbanColPlanned',
  'kanbanColActive',
  'kanbanColDone',
  'kanbanAddTaskTooltip',
  'kanbanHistoryBtn',
  'kanbanHistoryLoading',
  'kanbanStandbyTitle',
  'kanbanAllStandbyTitle'
] as const

const REQUIRED_KANBAN_I18N_FN_KEYS = [
  'kanbanMicroCountsAriaLabel',
  'kanbanTruncatedMore'
] as const

// ============================================================================
// Locked Item 1046 PR-B Contract Types & Dynamic Loader
// ============================================================================

type KanbanExtendedViewMode = 'deck' | 'office' | 'gantry' | 'kanban'
type KanbanLayoutMode = 'wide' | 'medium' | 'narrow'

interface SnapshotWithKanbanViewMode extends Omit<FleetSnapshot, 'viewMode'> {
  viewMode: KanbanExtendedViewMode
}

interface PatchWithKanbanViewMode extends Omit<FleetPatch, 'viewMode'> {
  viewMode?: KanbanExtendedViewMode
}

interface SetViewModeResponse {
  ok: boolean
  viewMode: KanbanExtendedViewMode
  error?: string
}

interface KanbanStageCallbacks {
  populateAvatarSlot: (slot: HTMLElement, bot: FleetBotNode) => void
  getOpenChatsCount: (botId: string) => number | null
  fetchKanbanData: (input?: { includeAutomations?: boolean }) => Promise<FleetKanbanDataResponse>
  fetchBotDoneHistory: (input: {
    botId: string
    limit?: number
    cursor?: string
  }) => Promise<FleetBotDoneHistoryResponse>
  onFocusBot: (bot: FleetBotNode) => void
  onOpenBotDetail: (
    bot: FleetBotNode,
    originEl: HTMLElement | null,
    options?: { initialTab?: 'tasks' | 'chats' }
  ) => void
  onOpenBotMenu?: (bot: FleetBotNode, anchorEl: HTMLElement) => void
  onFocusNeedsYou?: (botId: string, itemUid?: string, chatId?: string | null) => void
  onFocusWorker?: (botId: string, workerId: string) => void
  onFocusCompletion?: (completionId: string) => void
  onOpenExternalPr?: (url: string, completionId?: string) => void
  prefersReducedMotion: () => boolean
}

interface KanbanStageUpdateInput {
  groups: readonly FleetGroup[]
  bots: readonly FleetBotNode[]
  recentCompletions?: readonly FleetRecentCompletion[]
  seq?: number
  width: number
  locale: LocaleCode
  msg: UiMessages
  organizeMode?: boolean
}

interface KanbanStageControllerInstance {
  update(input: KanbanStageUpdateInput): void
  setHidden(hidden: boolean): void
  dispose(): void
}

type KanbanStageControllerCtor = new (
  host: HTMLElement,
  callbacks: KanbanStageCallbacks
) => KanbanStageControllerInstance

interface KanbanStageModuleExports {
  KANBAN_WIDE_BREAKPOINT_PX: number
  KANBAN_MEDIUM_BREAKPOINT_PX: number
  KANBAN_DONE_HISTORY_LIMIT: number
  resolveKanbanLayoutMode: (width: number) => KanbanLayoutMode
  KanbanStageController: KanbanStageControllerCtor
}

function requireExport<T>(mod: Record<string, unknown>, name: string, filePath: string): T {
  assert.ok(
    Object.prototype.hasOwnProperty.call(mod, name) && mod[name] !== undefined,
    `Missing required export "${name}" in ${filePath}`
  )
  return mod[name] as T
}

async function loadKanbanStageModule(): Promise<KanbanStageModuleExports> {
  assert.ok(
    fs.existsSync(KANBAN_STAGE_FILE),
    'Missing required module src/panel/kanban-stage.ts'
  )
  const moduleUrl = new URL('./panel/kanban-stage.ts', import.meta.url).href
  const mod = (await import(moduleUrl)) as Record<string, unknown>
  return {
    KANBAN_WIDE_BREAKPOINT_PX: requireExport<number>(
      mod,
      'KANBAN_WIDE_BREAKPOINT_PX',
      'src/panel/kanban-stage.ts'
    ),
    KANBAN_MEDIUM_BREAKPOINT_PX: requireExport<number>(
      mod,
      'KANBAN_MEDIUM_BREAKPOINT_PX',
      'src/panel/kanban-stage.ts'
    ),
    KANBAN_DONE_HISTORY_LIMIT: requireExport<number>(
      mod,
      'KANBAN_DONE_HISTORY_LIMIT',
      'src/panel/kanban-stage.ts'
    ),
    resolveKanbanLayoutMode: requireExport<(width: number) => KanbanLayoutMode>(
      mod,
      'resolveKanbanLayoutMode',
      'src/panel/kanban-stage.ts'
    ),
    KanbanStageController: requireExport<KanbanStageControllerCtor>(
      mod,
      'KanbanStageController',
      'src/panel/kanban-stage.ts'
    )
  }
}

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

function sleep(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms))
}

async function waitForCondition(
  predicate: () => boolean,
  timeoutMs = 500,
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
// Test Factories (Non-Default, Distinct Values)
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
    id: overrides.id ?? 'wk-kb-101',
    workspaceListId: overrides.workspaceListId ?? 'ws-wk-kb-101',
    worktreeId: overrides.worktreeId ?? 'wt-wk-kb-101',
    path: overrides.path ?? '/work/repo/feat-kanban',
    name: overrides.name ?? 'worker-kanban',
    repo: overrides.repo ?? 'orca-bot-fleet',
    branch: overrides.branch ?? 'feat/kanban-board-view',
    agent: overrides.agent ?? 'codex',
    state: overrides.state ?? 'working',
    taskTitle: overrides.taskTitle ?? 'Assemble swimlane columns',
    terminalId: overrides.terminalId ?? null,
    dispatchId: overrides.dispatchId ?? 'ctx_kb_101',
    taskId: overrides.taskId ?? 'task_kb_101',
    originChatId: overrides.originChatId ?? null,
    prLink: overrides.prLink ?? null,
    lastActivityAt: overrides.lastActivityAt ?? BASE_NOW - 14_000
  }
}

function makeBot(overrides: Partial<FleetBotNode> & { id: string; name: string }): FleetBotNode {
  return {
    dirName: overrides.dirName ?? overrides.id,
    agent: overrides.agent ?? 'claude',
    workspaceListId: overrides.workspaceListId ?? `folder:${overrides.id}`,
    path: overrides.path ?? `/tmp/bots/${overrides.id}`,
    avatarKey: overrides.avatarKey ?? null,
    avatarColor: overrides.avatarColor ?? '#0ea5e9',
    groupId: overrides.groupId ?? 'grp-board',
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
    lastActivityAt: overrides.lastActivityAt ?? BASE_NOW - 28_000,
    justFinishedAt: overrides.justFinishedAt ?? null,
    specialty: overrides.specialty ?? 'Kanban coordinator',
    ...overrides
  }
}

function makeKanbanItem(
  overrides: Partial<FleetKanbanItem> & { uid: string; title: string; status: FleetKanbanItem['status'] }
): FleetKanbanItem {
  return {
    number: overrides.number ?? 42,
    doneMeans: overrides.doneMeans ?? 'All acceptance checks green',
    question: overrides.question ?? null,
    waitText: overrides.waitText ?? null,
    waitAt: overrides.waitAt ?? null,
    chatId: overrides.chatId ?? `chat-${overrides.uid}`,
    chatKind: overrides.chatKind ?? 'task',
    prLink: overrides.prLink ?? null,
    dispatchRefs: overrides.dispatchRefs ?? [],
    createdAt: overrides.createdAt ?? BASE_NOW - 90_000,
    updatedAt: overrides.updatedAt ?? BASE_NOW - 12_000,
    ...overrides
  }
}

function makeKanbanBotData(
  botId: string,
  overrides: Partial<Omit<FleetKanbanBotData, 'botId'>> = {}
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

function makeKanbanDataResponse(params: {
  seq: number
  bots: Record<string, FleetKanbanBotData>
  automations?: FleetAutomationItem[]
  automationsStatus?: FleetKanbanDataResponse['automationsStatus']
  generatedAt?: number
}): FleetKanbanDataResponse {
  return {
    generatedAt: params.generatedAt ?? BASE_NOW + params.seq * 100,
    seq: params.seq,
    bots: params.bots,
    automations: params.automations ?? [],
    automationsStatus: params.automationsStatus ?? (params.automations?.length ? 'ok' : 'empty')
  }
}

function makeAutomation(
  overrides: Partial<FleetAutomationItem> & { id: string; botId: string; name: string }
): FleetAutomationItem {
  return {
    kind: overrides.kind ?? 'schedule',
    scheduleLabel: overrides.scheduleLabel ?? 'Every day 09:00',
    nextRunAt: overrides.nextRunAt ?? BASE_NOW + 3_600_000,
    ...overrides
  }
}

function makeRecentCompletion(
  overrides: Partial<FleetRecentCompletion> & { id: string; botId: string; botName: string; summary: string }
): FleetRecentCompletion {
  return {
    groupId: overrides.groupId ?? 'grp-board',
    completedAt: overrides.completedAt ?? BASE_NOW - 15_000,
    chatId: overrides.chatId ?? `chat-comp-${overrides.id}`,
    prLink: overrides.prLink ?? null,
    branch: overrides.branch ?? null,
    outcome: overrides.outcome ?? 'success',
    origin: overrides.origin ?? 'bot_home',
    readAt: overrides.readAt === undefined ? null : overrides.readAt,
    ...overrides
  }
}

function makeDoneItem(
  overrides: Partial<FleetKanbanDoneItem> & { uid: string; title: string }
): FleetKanbanDoneItem {
  return {
    number: overrides.number ?? 77,
    doneMeans: overrides.doneMeans ?? 'Merged and verified',
    chatId: overrides.chatId ?? `chat-done-${overrides.uid}`,
    chatKind: overrides.chatKind ?? 'task',
    prLink: overrides.prLink ?? null,
    dispatchRefs: overrides.dispatchRefs ?? [],
    createdAt: overrides.createdAt ?? BASE_NOW - 300_000,
    updatedAt: overrides.updatedAt ?? BASE_NOW - 120_000,
    closedAt: overrides.closedAt ?? BASE_NOW - 110_000,
    ...overrides
  }
}

function makeSnapshot(params: {
  groups: FleetGroup[]
  bots: FleetBotNode[]
  viewMode: KanbanExtendedViewMode
  recentCompletions?: FleetRecentCompletion[]
  seq?: number
}): SnapshotWithKanbanViewMode {
  return {
    seq: params.seq ?? 1,
    generatedAt: BASE_NOW,
    groups: params.groups,
    bots: params.bots,
    recentCompletions: params.recentCompletions ?? [],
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
    sharedStorage?: Map<string, unknown>
    storageGetErrorKeys?: ReadonlySet<string>
  },
  run: (ctx: {
    engine: FleetEngine
    storage: Map<string, unknown>
    postedPatches: PatchWithKanbanViewMode[]
    hasRpc: (name: string) => boolean
    request: <T = unknown>(name: string, input?: unknown, panelId?: string) => Promise<T>
  }) => Promise<void>
): Promise<void> {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'orca-fleet-kanban-')))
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

  const storage =
    options.sharedStorage ?? new Map<string, unknown>(Object.entries(options.initialStorage ?? {}))
  const rpcs = new Map<string, (input: unknown, ctx: unknown) => unknown>()
  const postedPatches: PatchWithKanbanViewMode[] = []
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
          postedPatches.push(payload as PatchWithKanbanViewMode)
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
        panelId = 'panel-kanban-1'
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
  scrollHeight = 640
  clientWidth = 720
  clientHeight = 480
  offsetWidth = 720
  offsetHeight = 480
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

  // Runtime XSS Red Line trap: any HTML injection attempt fails loudly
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
    docListeners?: Map<string, Array<(ev: unknown) => void>>,
    winListeners?: Map<string, Array<(ev: unknown) => void>>
  ): void {
    let stopped = false
    const ev = {
      type,
      target: this as FakeElement,
      currentTarget: this as FakeElement,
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
    if (!stopped && winListeners) {
      for (const fn of [...(winListeners.get(type) ?? [])]) {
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

function createFakeElement(tag: string): FakeElement {
  return tag.toLowerCase() === 'canvas' ? new FakeCanvasElement() : new FakeElement(tag)
}

function mockGetComputedStyle(): Record<string, unknown> {
  return {
    getPropertyValue: () => ''
  }
}

interface MountedAppHarness {
  root: FakeElement
  app: BotFleetApp
  docListeners: Map<string, Array<(ev: unknown) => void>>
  winListeners: Map<string, Array<(ev: unknown) => void>>
  requests: Array<{ method: string; input: unknown }>
  emitPatch: (patch: PatchWithKanbanViewMode) => void
  setWidth: (width: number) => void
  setDocumentHidden: (hidden: boolean) => void
  cleanup: () => void
}

async function mountBotFleetApp(options: {
  snapshot: SnapshotWithKanbanViewMode
  width?: number
  height?: number
  locale?: LocaleCode
  reducedMotion?: boolean
  openChatsTotalByBotId?: Record<string, number>
  kanbanDataHandler?: (
    input: { includeAutomations?: boolean } | undefined
  ) => Promise<FleetKanbanDataResponse> | FleetKanbanDataResponse
  botDoneHistoryHandler?: (input: {
    botId: string
    limit?: number
    cursor?: string
  }) => Promise<FleetBotDoneHistoryResponse> | FleetBotDoneHistoryResponse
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
    ro: g.ResizeObserver,
    io: g.IntersectionObserver,
    gcs: g.getComputedStyle,
    orca: g.orca,
    active: g.__fakeActiveElement
  }

  let width = options.width ?? 760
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
  const bodyEl = new FakeElement('body')

  g.HTMLElement = FakeElement
  g.HTMLCanvasElement = FakeCanvasElement
  g.HTMLInputElement = class FakeHtmlInputElement {}
  g.getComputedStyle = mockGetComputedStyle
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
      return docHidden
    },
    get visibilityState() {
      return docHidden ? 'hidden' : 'visible'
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
        if (method === 'fleet.setViewMode') {
          const requested = (input as { viewMode?: string } | undefined)?.viewMode
          const nextMode: KanbanExtendedViewMode =
            requested === 'office' || requested === 'gantry' || requested === 'kanban'
              ? requested
              : 'deck'
          currentSnap = { ...currentSnap, viewMode: nextMode }
          return { ok: true, viewMode: nextMode }
        }
        if (method === 'fleet.kanbanData') {
          if (options.kanbanDataHandler) {
            return await options.kanbanDataHandler(
              input as { includeAutomations?: boolean } | undefined
            )
          }
          const botsData: Record<string, FleetKanbanBotData> = {}
          for (const b of currentSnap.bots) {
            botsData[b.id] = makeKanbanBotData(b.id)
          }
          return makeKanbanDataResponse({ seq: currentSnap.seq, bots: botsData })
        }
        if (method === 'fleet.botDoneHistory') {
          const req = input as { botId: string; limit?: number; cursor?: string }
          if (options.botDoneHistoryHandler) {
            return await options.botDoneHistoryHandler(req)
          }
          return {
            ok: true,
            botId: req.botId,
            items: [],
            nextCursor: null
          }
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
  await sleep(30)

  return {
    root,
    app,
    docListeners,
    winListeners,
    requests,
    emitPatch(patch: PatchWithKanbanViewMode) {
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
      g.HTMLCanvasElement = prev.canvasEl
      g.HTMLInputElement = prev.inputEl
      g.ResizeObserver = prev.ro
      g.IntersectionObserver = prev.io
      g.getComputedStyle = prev.gcs
      g.orca = prev.orca
      g.__fakeActiveElement = prev.active
    }
  }
}

async function withIsolatedKanbanDom<T>(
  options: { hidden?: boolean; reducedMotion?: boolean },
  run: (ctx: {
    host: FakeElement
    docListeners: Map<string, Array<(ev: unknown) => void>>
    winListeners: Map<string, Array<(ev: unknown) => void>>
    setHidden: (hidden: boolean) => void
    rafQueue: Array<{ id: number; cb: (ts: number) => void }>
    getScheduledRafCount: () => number
    getSetIntervalCount: () => number
    stepRaf: (deltaMs: number) => void
  }) => Promise<T>
): Promise<T> {
  const g = globalThis as Record<string, unknown>
  const prev = {
    doc: g.document,
    win: g.window,
    raf: g.requestAnimationFrame,
    craf: g.cancelAnimationFrame,
    el: g.HTMLElement,
    io: g.IntersectionObserver,
    gcs: g.getComputedStyle,
    setInterval: globalThis.setInterval,
    perfNow: globalThis.performance?.now
  }

  let docHidden = Boolean(options.hidden)
  let fakeNowMs = 30_000
  let nextRafId = 1
  let scheduledRafCount = 0
  let setIntervalCount = 0
  const rafQueue: Array<{ id: number; cb: (ts: number) => void }> = []
  const docListeners = new Map<string, Array<(ev: unknown) => void>>()
  const winListeners = new Map<string, Array<(ev: unknown) => void>>()
  const docEl = new FakeElement('html')
  docEl.dataset.bfTheme = 'follow'
  const bodyEl = new FakeElement('body')

  if (globalThis.performance) {
    globalThis.performance.now = () => fakeNowMs
  }
  globalThis.setInterval = ((...args: Parameters<typeof setInterval>) => {
    setIntervalCount += 1
    return prev.setInterval(...args)
  }) as typeof setInterval

  g.HTMLElement = FakeElement
  g.getComputedStyle = mockGetComputedStyle
  g.IntersectionObserver = class {
    observe(): void {}
    unobserve(): void {}
    disconnect(): void {}
  }
  g.requestAnimationFrame = (cb: (ts: number) => void) => {
    scheduledRafCount += 1
    const id = nextRafId++
    rafQueue.push({ id, cb })
    return id
  }
  g.cancelAnimationFrame = (id: number) => {
    const idx = rafQueue.findIndex((item) => item.id === id)
    if (idx >= 0) rafQueue.splice(idx, 1)
  }
  g.window = {
    devicePixelRatio: 1,
    innerWidth: 760,
    innerHeight: 720,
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
      matches: q.includes('prefers-reduced-motion') ? Boolean(options.reducedMotion) : false,
      addEventListener() {}
    })
  }
  g.document = {
    documentElement: docEl,
    body: bodyEl,
    get hidden() {
      return docHidden
    },
    get visibilityState() {
      return docHidden ? 'hidden' : 'visible'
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
    }
  }

  const host = new FakeElement('div')
  try {
    return await run({
      host,
      docListeners,
      winListeners,
      setHidden(next: boolean) {
        docHidden = next
        for (const fn of [...(docListeners.get('visibilitychange') ?? [])]) fn({})
      },
      rafQueue,
      getScheduledRafCount: () => scheduledRafCount,
      getSetIntervalCount: () => setIntervalCount,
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
    globalThis.setInterval = prev.setInterval
    g.document = prev.doc
    g.window = prev.win
    g.requestAnimationFrame = prev.raf
    g.cancelAnimationFrame = prev.craf
    g.HTMLElement = prev.el
    g.IntersectionObserver = prev.io
    g.getComputedStyle = prev.gcs
  }
}

// ============================================================================
// Group 1: 4-View Contract, Topbar Red Line & Organize Mode Exclusivity
// ============================================================================

describe('Group 1: 4-View Contract, Topbar Red Line & Organize Mode Exclusivity', () => {
  it('1.1 exports FLEET_VIEW_MODES=["deck","office","gantry","kanban"], validates kanban, and falls back unknown values to deck', () => {
    const mod = protocolMod as unknown as Record<string, unknown>
    const key = requireExport<string>(mod, 'VIEW_MODE_STORAGE_KEY', 'src/protocol.ts')
    const modes = requireExport<readonly string[]>(mod, 'FLEET_VIEW_MODES', 'src/protocol.ts')
    const validate = requireExport<(raw: unknown) => KanbanExtendedViewMode>(
      mod,
      'validateFleetViewMode',
      'src/protocol.ts'
    )

    assert.equal(key, 'fleet.viewMode.v1')
    assert.deepEqual([...modes], ['deck', 'office', 'gantry', 'kanban'])

    assert.equal(validate('deck'), 'deck')
    assert.equal(validate('office'), 'office')
    assert.equal(validate('gantry'), 'gantry')
    assert.equal(validate('kanban'), 'kanban')

    const invalidInputs: unknown[] = [
      'board',
      '',
      'KANBAN',
      ' kanban ',
      null,
      undefined,
      123,
      {},
      [],
      true,
      '__proto__'
    ]
    for (const raw of invalidInputs) {
      assert.equal(
        validate(raw),
        'deck',
        `Expected fallback 'deck' for invalid viewMode ${JSON.stringify(raw)}`
      )
    }

    const protocolCode = stripJsComments(fs.readFileSync(PROTOCOL_FILE, 'utf8'))
    const viewModeUnionMatch = protocolCode.match(
      /export\s+type\s+FleetViewMode\s*=\s*(?:\|?\s*['"][a-zA-Z0-9_-]+['"]\s*)+/
    )
    assert.ok(
      viewModeUnionMatch !== null && /['"]kanban['"]/.test(viewModeUnionMatch[0]),
      'src/protocol.ts must include "kanban" in FleetViewMode union type'
    )
  })

  it('1.2 persists "kanban" via fleet.setViewMode, restores on cold start, broadcasts patch, and falls back invalid values to deck', async () => {
    const storageKey = requireExport<string>(
      protocolMod as unknown as Record<string, unknown>,
      'VIEW_MODE_STORAGE_KEY',
      'src/protocol.ts'
    )
    const sharedStorage = new Map<string, unknown>()

    await withFleetEngine(
      { botNames: ['Kanban Lead', 'Triage Bot'], sharedStorage },
      async ({ engine, postedPatches, request }) => {
        await request<SnapshotWithKanbanViewMode>('fleet.connect', { visible: true }, 'panel-k1')
        const res = await request<SetViewModeResponse>(
          'fleet.setViewMode',
          { viewMode: 'kanban' },
          'panel-k1'
        )
        assert.deepEqual(res, { ok: true, viewMode: 'kanban' })
        assert.equal(sharedStorage.get(storageKey), 'kanban')
        assert.equal((engine.buildSnapshot() as SnapshotWithKanbanViewMode).viewMode, 'kanban')

        engine.flushPatchNow()
        const kanbanPatch = postedPatches.at(-1)
        assert.ok(kanbanPatch, 'Expected fleet.patch broadcast for kanban viewMode sync')
        assert.equal(kanbanPatch!.viewMode, 'kanban')
      }
    )

    await withFleetEngine(
      { botNames: ['Kanban Lead', 'Triage Bot'], sharedStorage },
      async ({ request }) => {
        const restored = await request<SnapshotWithKanbanViewMode>('fleet.connect', { visible: true })
        assert.equal(restored.viewMode, 'kanban', 'Cold reload must restore persisted kanban mode')

        const invalidRes = await request<SetViewModeResponse>('fleet.setViewMode', {
          viewMode: 'board'
        })
        assert.equal(invalidRes.ok, true)
        assert.equal(invalidRes.viewMode, 'deck')
        assert.equal(sharedStorage.get(storageKey), 'deck')
      }
    )
  })

  it('1.3 keeps strictly 3 icon-only 28x28 topbar buttons, 0 tablist/radiogroup, and cycles ViewToggle deck -> office -> gantry -> kanban -> deck', async () => {
    const grp = makeGroup({ id: 'grp-board', name: 'Board Team', order: 1 })
    const bot = makeBot({
      id: 'bot-cycle-1',
      name: 'Cycle Bot',
      groupId: 'grp-board',
      state: 'running',
      runningWorkerCount: 1,
      workers: [makeWorker({ id: 'wk-cycle-1' })]
    })

    const harness = await mountBotFleetApp({
      snapshot: makeSnapshot({ groups: [grp], bots: [bot], viewMode: 'deck' }),
      width: 340
    })

    try {
      const topbar = harness.root.querySelector('.bf-topbar')
      const topbarRight = harness.root.querySelector('.bf-topbar-right')
      assert.ok(topbar && topbarRight, 'Expected .bf-topbar and .bf-topbar-right')

      const toggleBtn = topbarRight!.querySelector('[data-view-mode-toggle="1"]')
      const searchBtn = topbarRight!.querySelector('[data-search-toggle="1"]')
      const moreBtn = topbarRight!.querySelector('[data-more-menu="1"]')
      assert.ok(toggleBtn && searchBtn && moreBtn, 'Expected ViewToggle, Search, More icon buttons')

      assert.equal(
        topbarRight!.children.length,
        3,
        '.bf-topbar-right must strictly contain 3 icon-only buttons (never 4+)'
      )
      for (const btn of [toggleBtn!, searchBtn!, moreBtn!]) {
        assert.equal(btn.classList.contains('bf-btn-icon'), true)
      }
      assert.equal(toggleBtn!.textContent.trim(), '', 'ViewToggle button must remain icon-only')
      assert.equal(searchBtn!.textContent.trim(), '', 'Search button must remain icon-only')
      assert.equal(moreBtn!.textContent.trim(), '⋯', 'More button must remain single-glyph ⋯ icon')
      assert.equal(
        topbar!.querySelectorAll('[role="tablist"], [role="radiogroup"], [role="tab"], [role="radio"]')
          .length,
        0,
        'Topbar must contain 0 tablist/radiogroup/tab/radio elements'
      )

      const expectedCycle: KanbanExtendedViewMode[] = ['office', 'gantry', 'kanban', 'deck']
      for (const expectedNext of expectedCycle) {
        harness.requests.length = 0
        harness.root.querySelector('[data-view-mode-toggle="1"]')?.dispatchClick(harness.docListeners)
        await sleep(25)
        assert.equal(
          harness.requests.some(
            (r) =>
              r.method === 'fleet.setViewMode' &&
              (r.input as { viewMode?: string })?.viewMode === expectedNext
          ),
          true,
          `Expected ViewToggle click to cycle to "${expectedNext}"`
        )
      }
    } finally {
      harness.cleanup()
    }
  })

  it('1.4 renders 4 menuitemradio view options in More menu including [data-view-mode-option="kanban"] and updates aria-checked on click', async () => {
    const grp = makeGroup({ id: 'grp-board', name: 'Board Team', order: 1 })
    const bot = makeBot({
      id: 'bot-menu-1',
      name: 'Menu Bot',
      groupId: 'grp-board',
      state: 'running',
      runningWorkerCount: 1
    })

    const harness = await mountBotFleetApp({
      snapshot: makeSnapshot({ groups: [grp], bots: [bot], viewMode: 'deck' }),
      width: 480
    })

    try {
      harness.root.querySelector('[data-more-menu="1"]')?.dispatchClick(harness.docListeners)
      const popover = harness.root.querySelector('.bf-more-menu')
      assert.ok(popover, 'Expected .bf-more-menu popover')

      const allViewRadios = popover!.querySelectorAll('[data-view-mode-option]')
      assert.equal(allViewRadios.length, 4, 'More menu must render strictly 4 view mode radios')

      const deckRadio = popover!.querySelector('[data-view-mode-option="deck"]')
      const officeRadio = popover!.querySelector('[data-view-mode-option="office"]')
      const gantryRadio = popover!.querySelector('[data-view-mode-option="gantry"]')
      const kanbanRadio = popover!.querySelector('[data-view-mode-option="kanban"]')
      assert.ok(
        deckRadio && officeRadio && gantryRadio && kanbanRadio,
        'More menu must include deck, office, gantry, and kanban menuitemradio options'
      )

      for (const radio of [deckRadio!, officeRadio!, gantryRadio!, kanbanRadio!]) {
        assert.equal(radio.getAttribute('role'), 'menuitemradio')
        assert.equal(radio.classList.contains('bf-view-mode-item'), true)
      }
      assert.equal(deckRadio!.getAttribute('aria-checked'), 'true')
      assert.equal(kanbanRadio!.getAttribute('aria-checked'), 'false')

      // Select kanban option -> calls fleet.setViewMode({ viewMode: 'kanban' })
      harness.requests.length = 0
      kanbanRadio!.dispatchClick(harness.docListeners)
      await sleep(25)
      assert.equal(
        harness.requests.some(
          (r) =>
            r.method === 'fleet.setViewMode' &&
            (r.input as { viewMode?: string })?.viewMode === 'kanban'
        ),
        true,
        'Clicking kanban menuitemradio must invoke fleet.setViewMode({ viewMode: "kanban" })'
      )

      // Reopen More menu -> kanban checked, others unchecked
      harness.root.querySelector('[data-more-menu="1"]')?.dispatchClick(harness.docListeners)
      assert.equal(
        harness.root.querySelector('[data-view-mode-option="kanban"]')?.getAttribute('aria-checked'),
        'true'
      )
      assert.equal(
        harness.root.querySelector('[data-view-mode-option="deck"]')?.getAttribute('aria-checked'),
        'false'
      )
      assert.equal(
        harness.root.querySelector('[data-view-mode-option="office"]')?.getAttribute('aria-checked'),
        'false'
      )
      assert.equal(
        harness.root.querySelector('[data-view-mode-option="gantry"]')?.getAttribute('aria-checked'),
        'false'
      )
    } finally {
      harness.cleanup()
    }
  })

  it('1.5 hides stageHost and calls setHidden(true) when entering Organize Mode from kanban, then restores kanban on exit', async () => {
    const grp = makeGroup({ id: 'grp-board', name: 'Board Team', order: 1 })
    const bot = makeBot({
      id: 'bot-org-1',
      name: 'Organize Guard',
      groupId: 'grp-board',
      state: 'running',
      inProgressCount: 1,
      runningWorkerCount: 1,
      workers: [makeWorker({ id: 'wk-org-1', taskTitle: 'Build organize barrier' })]
    })

    const harness = await mountBotFleetApp({
      snapshot: makeSnapshot({ groups: [grp], bots: [bot], viewMode: 'kanban', seq: 2 }),
      width: 760,
      kanbanDataHandler: () =>
        makeKanbanDataResponse({
          seq: 2,
          bots: {
            'bot-org-1': makeKanbanBotData('bot-org-1', {
              inProgressItems: [
                makeKanbanItem({
                  uid: 'item-org-1',
                  status: 'in_progress',
                  title: 'Build organize barrier'
                })
              ]
            })
          }
        })
    })

    try {
      const stageHost = harness.root.querySelector('[data-fleet-slot="stage"]')
      const deckHost = harness.root.querySelector('[data-fleet-slot="deck"]')
      assert.ok(stageHost && deckHost, 'Expected persistent stageHost and deckHost')

      const fetchedInitial = await waitForCondition(
        () => harness.requests.some((r) => r.method === 'fleet.kanbanData'),
        450
      )
      assert.equal(fetchedInitial, true, 'Mounting in kanban view must load fleet.kanbanData')
      assert.equal(stageHost!.hidden, false, 'stageHost must be visible in kanban view')
      assert.equal(deckHost!.hidden, true, 'deckHost must be hidden in kanban view')
      assert.ok(
        stageHost!.querySelector('[data-kanban-stage="1"]'),
        'Kanban stage root must mount inside stageHost'
      )

      // Enter Organize Mode
      harness.root.querySelector('[data-more-menu="1"]')?.dispatchClick(harness.docListeners)
      harness.root.querySelector('[data-more-organize="1"]')?.dispatchClick(harness.docListeners)
      assert.equal(harness.root.classList.contains('is-organize'), true)
      assert.equal(stageHost!.hidden, true, 'Organize Mode must hide stageHost')
      assert.equal(deckHost!.hidden, false, 'Organize Mode must reveal deckHost')

      // Patches while in Organize Mode must NOT trigger fleet.kanbanData (controller is setHidden(true))
      harness.requests.length = 0
      harness.emitPatch({
        seq: 3,
        generatedAt: BASE_NOW + 1_000,
        updatedBots: [{ ...bot, inProgressCount: 2 }],
        removedBotIds: [],
        summary: protocolMod.computeSummary([{ ...bot, inProgressCount: 2 }])
      })
      await sleep(320)
      assert.equal(
        harness.requests.filter((r) => r.method === 'fleet.kanbanData').length,
        0,
        'Kanban controller must be hidden in Organize Mode and issue 0 fleet.kanbanData calls'
      )

      // Exit Organize Mode -> restores kanban stageHost & setHidden(false)
      harness.root.querySelector('.bf-btn-done')?.dispatchClick(harness.docListeners)
      assert.equal(harness.root.classList.contains('is-organize'), false)
      assert.equal(stageHost!.hidden, false, 'Exiting Organize Mode must restore stageHost')
      assert.equal(deckHost!.hidden, true, 'Exiting Organize Mode must re-hide deckHost')
      assert.ok(
        stageHost!.querySelector('[data-kanban-lane="bot-org-1"]'),
        'Exiting Organize Mode must restore active kanban swimlane'
      )
    } finally {
      harness.cleanup()
    }
  })

  it('1.6 resolves findOriginCardElement(botId) to [data-stage-bot-id] in kanban view for BOTH active swimlanes and standby chips', async () => {
    const grp = makeGroup({ id: 'grp-board', name: 'Board Team', order: 1 })
    const activeBot = makeBot({
      id: 'bot-origin-active',
      name: 'Origin Active',
      groupId: 'grp-board',
      state: 'running',
      inProgressCount: 1,
      runningWorkerCount: 1,
      workers: [makeWorker({ id: 'wk-origin-1', taskTitle: 'Verify FLIP origin' })]
    })
    const standbyBot = makeBot({
      id: 'bot-origin-standby',
      name: 'Origin Standby',
      groupId: 'grp-board',
      state: 'idle'
    })

    const harness = await mountBotFleetApp({
      snapshot: makeSnapshot({
        groups: [grp],
        bots: [activeBot, standbyBot],
        viewMode: 'kanban',
        seq: 2
      }),
      width: 760,
      reducedMotion: true,
      openChatsTotalByBotId: { 'bot-origin-active': 3, 'bot-origin-standby': 1 },
      kanbanDataHandler: () =>
        makeKanbanDataResponse({
          seq: 2,
          bots: {
            'bot-origin-active': makeKanbanBotData('bot-origin-active', {
              inProgressItems: [
                makeKanbanItem({
                  uid: 'item-origin-1',
                  status: 'in_progress',
                  title: 'Verify FLIP origin'
                })
              ]
            }),
            'bot-origin-standby': makeKanbanBotData('bot-origin-standby')
          }
        })
    })

    try {
      const stageHost = harness.root.querySelector('[data-fleet-slot="stage"]')!
      const deckHost = harness.root.querySelector('[data-fleet-slot="deck"]')!
      const g = globalThis as Record<string, unknown>

      await waitForCondition(
        () =>
          stageHost.querySelector('[data-stage-bot-id="bot-origin-active"]') !== null &&
          stageHost.querySelector('[data-stage-bot-id="bot-origin-standby"]') !== null,
        450
      )

      const activeOrigin = stageHost.querySelector('[data-stage-bot-id="bot-origin-active"]')
      const standbyOrigin = stageHost.querySelector('[data-stage-bot-id="bot-origin-standby"]')
      assert.ok(activeOrigin, 'Active swimlane must expose [data-stage-bot-id="bot-origin-active"]')
      assert.ok(standbyOrigin, 'Standby chip must expose [data-stage-bot-id="bot-origin-standby"]')

      // 1. Active swimlane -> open detail drawer via [❐ N] button -> close -> focus restores inside stageHost
      const chatsBtn = stageHost.querySelector('[data-kanban-chats-btn="bot-origin-active"]')
      assert.ok(chatsBtn, 'Active swimlane header must expose [data-kanban-chats-btn="bot-origin-active"]')
      chatsBtn!.dispatchClick(harness.docListeners)
      await sleep(30)
      assert.equal(
        harness.root.querySelectorAll('[role="tab"]').length,
        2,
        'CardDetailController must preserve 2 tabs (tasks | chats)'
      )

      harness.root.querySelector('.bf-detail-flip-btn')?.dispatchClick(harness.docListeners)
      await sleep(240)
      const focusedAfterActive = g.__fakeActiveElement as FakeElement | null
      assert.ok(focusedAfterActive, 'Closing drawer from active lane must restore focus')
      assert.equal(stageHost.contains(focusedAfterActive), true)
      assert.equal(deckHost.contains(focusedAfterActive), false)
      assert.equal(
        focusedAfterActive!.getAttribute('data-stage-bot-id') === 'bot-origin-active' ||
          focusedAfterActive!.closest('[data-stage-bot-id="bot-origin-active"]') !== null,
        true,
        'Focus must restore to active bot origin inside stageHost'
      )

      // 2. Standby chip -> click chip -> opens CardDetailController -> close -> focus restores to standby chip
      const standbyChip = stageHost.querySelector('[data-kanban-standby-bot="bot-origin-standby"]')
      assert.ok(standbyChip, 'Standby roster must render [data-kanban-standby-bot="bot-origin-standby"]')
      standbyChip!.dispatchClick(harness.docListeners)
      await sleep(30)
      assert.ok(
        harness.root.querySelector('.bf-detail-flip-btn'),
        'Clicking standby chip must open CardDetailController'
      )

      harness.root.querySelector('.bf-detail-flip-btn')?.dispatchClick(harness.docListeners)
      await sleep(240)
      const focusedAfterStandby = g.__fakeActiveElement as FakeElement | null
      assert.ok(focusedAfterStandby, 'Closing drawer from standby chip must restore focus')
      assert.equal(stageHost.contains(focusedAfterStandby), true)
      assert.equal(deckHost.contains(focusedAfterStandby), false)
      assert.equal(
        focusedAfterStandby!.getAttribute('data-stage-bot-id') === 'bot-origin-standby' ||
          focusedAfterStandby!.closest('[data-stage-bot-id="bot-origin-standby"]') !== null,
        true,
        'Focus must restore to standby bot chip inside stageHost'
      )
    } finally {
      harness.cleanup()
    }
  })
})

// ============================================================================
// Group 2: Persistent stageHost, Zero Flicker, Zero Polling & Zero botChats Storm
// ============================================================================

describe('Group 2: Persistent stageHost, Zero Flicker, Zero Polling & Zero botChats Storm', () => {
  it('2.1 keeps kanban root node reference (===) and scrollTop=184 strictly unchanged across consecutive fleet.patch broadcasts', async () => {
    const grp = makeGroup({ id: 'grp-board', name: 'Board Team', order: 1 })
    const botA = makeBot({
      id: 'bot-persist-a',
      name: 'Alpha Board',
      groupId: 'grp-board',
      state: 'running',
      inProgressCount: 1,
      runningWorkerCount: 1,
      workers: [makeWorker({ id: 'wk-pa-1', taskTitle: 'Patch 1 task' })]
    })
    const botB = makeBot({
      id: 'bot-persist-b',
      name: 'Beta Board',
      groupId: 'grp-board',
      state: 'idle'
    })

    let kanbanSeq = 2
    const harness = await mountBotFleetApp({
      snapshot: makeSnapshot({ groups: [grp], bots: [botA, botB], viewMode: 'kanban', seq: 2 }),
      width: 760,
      kanbanDataHandler: () =>
        makeKanbanDataResponse({
          seq: kanbanSeq,
          bots: {
            'bot-persist-a': makeKanbanBotData('bot-persist-a', {
              inProgressItems: [
                makeKanbanItem({
                  uid: `item-pa-${kanbanSeq}`,
                  status: 'in_progress',
                  title: `Live Task Seq ${kanbanSeq}`
                })
              ]
            }),
            'bot-persist-b': makeKanbanBotData('bot-persist-b')
          }
        })
    })

    try {
      const contentHost = harness.root.querySelector('.bf-content-host')!
      const stageHost = contentHost.querySelector('[data-fleet-slot="stage"]')!
      assert.ok(stageHost, 'Expected persistent stageHost')

      const ready = await waitForCondition(
        () => stageHost.querySelector('[data-kanban-stage="1"]') !== null,
        450
      )
      assert.equal(ready, true, 'Expected [data-kanban-stage="1"] inside stageHost')

      const stageRoot = stageHost.querySelector('[data-kanban-stage="1"]')!
      stageHost.scrollTop = 184

      // Emit 3 consecutive patches
      for (const nextSeq of [3, 4, 5]) {
        kanbanSeq = nextSeq
        const updatedA = makeBot({
          ...botA,
          workers: [makeWorker({ id: 'wk-pa-1', taskTitle: `Patch ${nextSeq} task` })]
        })
        harness.emitPatch({
          seq: nextSeq,
          generatedAt: BASE_NOW + nextSeq * 1_000,
          updatedBots: [updatedA],
          removedBotIds: [],
          summary: protocolMod.computeSummary([updatedA, botB])
        })
      }

      await waitForCondition(() => stageRoot.textContent.includes('Live Task Seq 5'), 500)

      assert.equal(
        contentHost.querySelector('[data-fleet-slot="stage"]'),
        stageHost,
        'stageHost reference must stay strictly ==='
      )
      assert.equal(
        stageHost.querySelector('[data-kanban-stage="1"]'),
        stageRoot,
        'Kanban root element reference must stay strictly === across consecutive patches'
      )
      assert.equal(
        stageHost.scrollTop,
        184,
        'stageHost.scrollTop must remain strictly 184 (zero scroll reset / zero flicker)'
      )
      assert.ok(
        stageRoot.textContent.includes('Live Task Seq 5'),
        'Kanban stage must update in place with latest data'
      )
    } finally {
      harness.cleanup()
    }
  })

  it('2.2 enforces debounce coalescing, single-flight non-overlap, seq stale-response discard, and dispose() cleanup on KanbanStageController', async () => {
    const mod = await loadKanbanStageModule()

    await withIsolatedKanbanDom({ hidden: false, reducedMotion: true }, async ({ host }) => {
      const grp = makeGroup({ id: 'grp-board', name: 'Board Team', order: 1 })
      const bot = makeBot({
        id: 'bot-sf-1',
        name: 'SingleFlight Bot',
        groupId: 'grp-board',
        state: 'running',
        inProgressCount: 1
      })

      const pendingFetches: Array<Deferred<FleetKanbanDataResponse>> = []
      const ctrl = new mod.KanbanStageController(host as unknown as HTMLElement, {
        populateAvatarSlot: () => {},
        getOpenChatsCount: () => null,
        fetchKanbanData: () => {
          const d = createDeferred<FleetKanbanDataResponse>()
          pendingFetches.push(d)
          return d.promise
        },
        fetchBotDoneHistory: async () => ({
          ok: true,
          botId: bot.id,
          items: [],
          nextCursor: null
        }),
        onFocusBot: () => {},
        onOpenBotDetail: () => {},
        prefersReducedMotion: () => true
      })

      try {
        // 1. Initial update -> triggers first fetch
        ctrl.update({
          groups: [grp],
          bots: [bot],
          seq: 10,
          width: 760,
          locale: 'en',
          msg: getMessages('en')
        })
        const firstArrived = await waitForCondition(() => pendingFetches.length === 1, 450)
        assert.equal(firstArrived, true, 'Initial visible update must trigger fleet.kanbanData')

        pendingFetches[0].resolve(
          makeKanbanDataResponse({
            seq: 10,
            bots: {
              'bot-sf-1': makeKanbanBotData('bot-sf-1', {
                inProgressItems: [
                  makeKanbanItem({ uid: 'sf-10', status: 'in_progress', title: 'Task Seq 10' })
                ]
              })
            }
          })
        )
        await sleep(30)
        assert.ok(host.textContent.includes('Task Seq 10'))

        // 2. Debounce burst: 5 rapid patches coalesce into 1 fetch (never 5)
        const countBeforeBurst = pendingFetches.length
        for (const seq of [11, 12, 13, 14, 15]) {
          ctrl.update({
            groups: [grp],
            bots: [{ ...bot, lastActivityAt: BASE_NOW + seq * 100 }],
            seq,
            width: 760,
            locale: 'en',
            msg: getMessages('en')
          })
        }
        const burstFired = await waitForCondition(
          () => pendingFetches.length > countBeforeBurst,
          450
        )
        assert.equal(burstFired, true, 'Debounced burst must trigger a coalesced fetch')
        await sleep(300)
        assert.equal(
          pendingFetches.length - countBeforeBurst,
          1,
          '5 rapid patches must debounce into strictly 1 fleet.kanbanData call'
        )

        // 3. Single-flight: while fetch #2 is pending, 3 more patches must NOT overlap
        const inFlightIdx = pendingFetches.length - 1
        for (const seq of [16, 17, 18]) {
          ctrl.update({
            groups: [grp],
            bots: [{ ...bot, lastActivityAt: BASE_NOW + seq * 100 }],
            seq,
            width: 760,
            locale: 'en',
            msg: getMessages('en')
          })
        }
        await sleep(320)
        assert.equal(
          pendingFetches.length,
          inFlightIdx + 1,
          'Single-flight must NOT start a concurrent overlapping fleet.kanbanData call while one is pending'
        )

        // Resolve in-flight fetch #2 -> dirty flag must schedule exactly 1 follow-up fetch #3
        pendingFetches[inFlightIdx].resolve(
          makeKanbanDataResponse({
            seq: 20,
            bots: {
              'bot-sf-1': makeKanbanBotData('bot-sf-1', {
                inProgressItems: [
                  makeKanbanItem({ uid: 'sf-20', status: 'in_progress', title: 'Fresh Seq 20' })
                ]
              })
            }
          })
        )
        const followUpFired = await waitForCondition(
          () => pendingFetches.length === inFlightIdx + 2,
          450
        )
        assert.equal(
          followUpFired,
          true,
          'Completing an in-flight fetch with dirty patches must trigger 1 follow-up fetch'
        )
        assert.ok(host.textContent.includes('Fresh Seq 20'))

        // 4. seq stale-response discard: fetch #3 returns an OLDER seq (15 < 20) -> MUST be discarded
        pendingFetches[inFlightIdx + 1].resolve(
          makeKanbanDataResponse({
            seq: 15,
            bots: {
              'bot-sf-1': makeKanbanBotData('bot-sf-1', {
                inProgressItems: [
                  makeKanbanItem({ uid: 'sf-15', status: 'in_progress', title: 'Stale Seq 15' })
                ]
              })
            }
          })
        )
        await sleep(40)
        assert.ok(
          host.textContent.includes('Fresh Seq 20'),
          'Newer seq 20 data must remain intact when stale seq 15 arrives late'
        )
        assert.equal(
          host.textContent.includes('Stale Seq 15'),
          false,
          'Stale lower-seq response must be discarded and never overwrite newer DOM'
        )

        // 5. Out-of-order across hide/unhide: pre-hide pending fetch resolving AFTER post-hide fresh fetch must be discarded
        ctrl.update({
          groups: [grp],
          bots: [{ ...bot, lastActivityAt: BASE_NOW + 2_500 }],
          seq: 25,
          width: 760,
          locale: 'en',
          msg: getMessages('en')
        })
        const preHideFired = await waitForCondition(
          () => pendingFetches.length === inFlightIdx + 3,
          450
        )
        assert.equal(preHideFired, true)
        const preHideDeferred = pendingFetches[inFlightIdx + 2]

        ctrl.setHidden(true)
        ctrl.setHidden(false)
        ctrl.update({
          groups: [grp],
          bots: [{ ...bot, lastActivityAt: BASE_NOW + 3_000 }],
          seq: 30,
          width: 760,
          locale: 'en',
          msg: getMessages('en')
        })
        const postHideFired = await waitForCondition(
          () => pendingFetches.length === inFlightIdx + 4,
          450
        )
        assert.equal(postHideFired, true)
        const postHideDeferred = pendingFetches[inFlightIdx + 3]

        postHideDeferred.resolve(
          makeKanbanDataResponse({
            seq: 30,
            bots: {
              'bot-sf-1': makeKanbanBotData('bot-sf-1', {
                inProgressItems: [
                  makeKanbanItem({ uid: 'sf-30', status: 'in_progress', title: 'Fresh Post-Hide 30' })
                ]
              })
            }
          })
        )
        await sleep(30)
        assert.ok(host.textContent.includes('Fresh Post-Hide 30'))

        // Now resolve old pre-hide request late with seq 25 -> must be discarded
        preHideDeferred.resolve(
          makeKanbanDataResponse({
            seq: 25,
            bots: {
              'bot-sf-1': makeKanbanBotData('bot-sf-1', {
                inProgressItems: [
                  makeKanbanItem({ uid: 'sf-25', status: 'in_progress', title: 'Late Pre-Hide 25' })
                ]
              })
            }
          })
        )
        await sleep(30)
        assert.ok(host.textContent.includes('Fresh Post-Hide 30'))
        assert.equal(host.textContent.includes('Late Pre-Hide 25'), false)

        // 6. dispose() cancels pending timers, ignores late responses, and unmounts cleanly
        ctrl.update({
          groups: [grp],
          bots: [{ ...bot, lastActivityAt: BASE_NOW + 3_500 }],
          seq: 35,
          width: 760,
          locale: 'en',
          msg: getMessages('en')
        })
        const countAtDispose = pendingFetches.length
        ctrl.dispose()
        await sleep(320)
        assert.equal(
          pendingFetches.length,
          countAtDispose,
          'dispose() must cancel pending debounce timers and fire 0 background requests'
        )
        assert.equal(
          host.querySelector('[data-kanban-stage="1"]'),
          null,
          'dispose() must clean up mounted kanban stage from host'
        )
      } finally {
        ctrl.dispose()
      }
    })
  })

  it('2.3 issues 0 fleet.kanbanData when hidden or in non-kanban views, 0 setInterval polling, and 0 fleet.botChats storm', async () => {
    const mod = await loadKanbanStageModule()

    // Part A: Isolated controller verifies 0 setInterval and 0 fetches when hidden (plus ignores late in-flight response)
    await withIsolatedKanbanDom({ hidden: false, reducedMotion: true }, async ({
      host,
      getSetIntervalCount
    }) => {
      const grp = makeGroup({ id: 'grp-board', name: 'Board Team', order: 1 })
      const bot = makeBot({
        id: 'bot-hide-1',
        name: 'Hidden Guard',
        groupId: 'grp-board',
        state: 'running',
        inProgressCount: 1
      })

      const fetches: Array<Deferred<FleetKanbanDataResponse>> = []
      const ctrl = new mod.KanbanStageController(host as unknown as HTMLElement, {
        populateAvatarSlot: () => {},
        getOpenChatsCount: () => null,
        fetchKanbanData: () => {
          const d = createDeferred<FleetKanbanDataResponse>()
          fetches.push(d)
          return d.promise
        },
        fetchBotDoneHistory: async () => ({ ok: true, botId: bot.id, items: [], nextCursor: null }),
        onFocusBot: () => {},
        onOpenBotDetail: () => {},
        prefersReducedMotion: () => true
      })

      try {
        // Hidden BEFORE any update -> strictly 0 fetches
        ctrl.setHidden(true)
        ctrl.update({
          groups: [grp],
          bots: [bot],
          seq: 1,
          width: 760,
          locale: 'en',
          msg: getMessages('en')
        })
        await sleep(320)
        assert.equal(fetches.length, 0, 'setHidden(true) must suppress fleet.kanbanData (0 calls)')

        // Unhide -> starts fetch #1; hide while pending -> late resolve must NOT write or re-fetch
        ctrl.setHidden(false)
        ctrl.update({
          groups: [grp],
          bots: [bot],
          seq: 2,
          width: 760,
          locale: 'en',
          msg: getMessages('en')
        })
        const started = await waitForCondition(() => fetches.length === 1, 450)
        assert.equal(started, true)

        ctrl.setHidden(true)
        ctrl.update({
          groups: [grp],
          bots: [{ ...bot, lastActivityAt: BASE_NOW + 500 }],
          seq: 3,
          width: 760,
          locale: 'en',
          msg: getMessages('en')
        })
        fetches[0].resolve(
          makeKanbanDataResponse({
            seq: 2,
            bots: {
              'bot-hide-1': makeKanbanBotData('bot-hide-1', {
                inProgressItems: [
                  makeKanbanItem({
                    uid: 'late-hidden-item',
                    status: 'in_progress',
                    title: 'Should Not Render While Hidden'
                  })
                ]
              })
            }
          })
        )
        await sleep(320)
        assert.equal(
          fetches.length,
          1,
          'In-flight completion while hidden must NOT restart fetching'
        )
        assert.equal(
          host.textContent.includes('Should Not Render While Hidden'),
          false,
          'In-flight response arriving after setHidden(true) must NOT write into DOM'
        )
        assert.equal(
          getSetIntervalCount(),
          0,
          'KanbanStageController must register strictly 0 setInterval polling timers'
        )
      } finally {
        ctrl.dispose()
      }
    })

    // Part B: Mounted BotFleetApp across deck / office / gantry -> 0 fleet.kanbanData; kanban -> 0 fleet.botChats storm
    const grp = makeGroup({ id: 'grp-board', name: 'Board Team', order: 1 })
    const botCached = makeBot({
      id: 'bot-kb-cached',
      name: 'Cached Lane',
      groupId: 'grp-board',
      state: 'running',
      inProgressCount: 1,
      runningWorkerCount: 1,
      workers: [makeWorker({ id: 'wk-kbc-1' })]
    })
    const botUncached = makeBot({
      id: 'bot-kb-miss',
      name: 'Uncached Lane',
      groupId: 'grp-board',
      state: 'waiting',
      waitingCount: 1,
      workers: [makeWorker({ id: 'wk-kbm-1', state: 'waiting' })]
    })

    const harness = await mountBotFleetApp({
      snapshot: makeSnapshot({
        groups: [grp],
        bots: [botCached, botUncached],
        viewMode: 'deck',
        seq: 1
      }),
      width: 760,
      openChatsTotalByBotId: { 'bot-kb-cached': 5, 'bot-kb-miss': 11 },
      kanbanDataHandler: () =>
        makeKanbanDataResponse({
          seq: 10,
          bots: {
            'bot-kb-cached': makeKanbanBotData('bot-kb-cached', {
              inProgressItems: [
                makeKanbanItem({ uid: 'kb-c1', status: 'in_progress', title: 'Active Cached Task' })
              ]
            }),
            'bot-kb-miss': makeKanbanBotData('bot-kb-miss', {
              waitingItems: [
                makeKanbanItem({ uid: 'kb-m1', status: 'waiting', title: 'Waiting Uncached Task' })
              ]
            })
          }
        })
    })

    try {
      // Warm openChatsCountCache ONLY for bot-kb-cached in deck view
      harness.root.querySelector('[data-open-drawer="bot-kb-cached"]')?.dispatchClick(harness.docListeners)
      await sleep(30)
      harness.root.querySelector('.bf-detail-flip-btn')?.dispatchClick(harness.docListeners)
      await sleep(220)

      // Check deck, office, gantry views with patches -> strictly 0 fleet.kanbanData calls
      harness.requests.length = 0
      harness.emitPatch({
        seq: 2,
        generatedAt: BASE_NOW + 1_000,
        updatedBots: [{ ...botCached, lastActivityAt: BASE_NOW + 1_000 }],
        removedBotIds: [],
        summary: protocolMod.computeSummary([botCached, botUncached])
      })

      for (const nonKanbanMode of ['office', 'gantry'] as const) {
        harness.root.querySelector('[data-more-menu="1"]')?.dispatchClick(harness.docListeners)
        harness.root
          .querySelector(`[data-view-mode-option="${nonKanbanMode}"]`)
          ?.dispatchClick(harness.docListeners)
        await sleep(25)
        const nextSeq = nonKanbanMode === 'office' ? 3 : 4
        harness.emitPatch({
          seq: nextSeq,
          generatedAt: BASE_NOW + nextSeq * 1_000,
          updatedBots: [{ ...botUncached, lastActivityAt: BASE_NOW + nextSeq * 1_000 }],
          removedBotIds: [],
          summary: protocolMod.computeSummary([botCached, botUncached])
        })
      }
      await sleep(320)
      assert.equal(
        harness.requests.filter((r) => r.method === 'fleet.kanbanData').length,
        0,
        'Non-kanban views (deck/office/gantry) must issue strictly 0 fleet.kanbanData calls'
      )

      // Switch to kanban and send consecutive patches -> 0 fleet.botChats storm!
      harness.requests.length = 0
      harness.root.querySelector('[data-more-menu="1"]')?.dispatchClick(harness.docListeners)
      harness.root.querySelector('[data-view-mode-option="kanban"]')?.dispatchClick(harness.docListeners)

      await waitForCondition(
        () => harness.requests.some((r) => r.method === 'fleet.kanbanData'),
        450
      )

      for (const seq of [5, 6, 7]) {
        harness.emitPatch({
          seq,
          generatedAt: BASE_NOW + seq * 1_000,
          updatedBots: [{ ...botCached, lastActivityAt: BASE_NOW + seq * 1_000 }],
          removedBotIds: [],
          summary: protocolMod.computeSummary([botCached, botUncached])
        })
      }
      await sleep(320)

      assert.equal(
        harness.requests.filter((r) => r.method === 'fleet.botChats').length,
        0,
        'Entering kanban and receiving consecutive patches must trigger strictly 0 fleet.botChats RPC calls'
      )

      const stageHost = harness.root.querySelector('[data-fleet-slot="stage"]')!
      const cachedChatsBtn = stageHost.querySelector('[data-kanban-chats-btn="bot-kb-cached"]')
      const missChatsBtn = stageHost.querySelector('[data-kanban-chats-btn="bot-kb-miss"]')
      assert.ok(cachedChatsBtn && missChatsBtn, 'Expected [❐ N] header buttons on active lanes')
      assert.ok(
        cachedChatsBtn!.textContent.includes('5'),
        `Cached bot [❐ N] must show 5, got "${cachedChatsBtn!.textContent}"`
      )
      assert.equal(
        /\d/.test(missChatsBtn!.textContent),
        false,
        `Cache-miss bot [❐] must not fabricate digits, got "${missChatsBtn!.textContent}"`
      )
    } finally {
      harness.cleanup()
    }
  })
})

// ============================================================================
// Group 3: Scheme A Spatial Layout, Empty-Column Collapse & Three-Column Interactions
// ============================================================================

describe('Group 3: Scheme A Spatial Layout, Empty-Column Collapse & Three-Column Interactions', () => {
  it('3.1 pins active swimlanes with needs_you or error above normal active lanes even under reversed input order', async () => {
    const mod = await loadKanbanStageModule()

    await withIsolatedKanbanDom({ hidden: false, reducedMotion: true }, async ({ host }) => {
      const grp = makeGroup({ id: 'grp-board', name: 'Board Team', order: 1 })
      // Intentionally feed normal active bots FIRST, and error / needs_you bots LAST
      const normalRun = makeBot({
        id: 'bot-normal-run',
        name: 'Normal Runner',
        groupId: 'grp-board',
        state: 'running',
        inProgressCount: 1
      })
      const normalPlan = makeBot({
        id: 'bot-normal-plan',
        name: 'Normal Planner',
        groupId: 'grp-board',
        state: 'planned',
        plannedCount: 1
      })
      const errorBot = makeBot({
        id: 'bot-urgent-error',
        name: 'Fault Watcher',
        groupId: 'grp-board',
        state: 'error',
        workers: [makeWorker({ id: 'wk-err-1', state: 'failed', taskTitle: 'Build pipeline failed' })]
      })
      const needsYouBot = makeBot({
        id: 'bot-urgent-ny',
        name: 'Approval Gate',
        groupId: 'grp-board',
        state: 'needs_you',
        needsYouCount: 1
      })

      const ctrl = new mod.KanbanStageController(host as unknown as HTMLElement, {
        populateAvatarSlot: () => {},
        getOpenChatsCount: () => null,
        fetchKanbanData: async () =>
          makeKanbanDataResponse({
            seq: 11,
            bots: {
              'bot-normal-run': makeKanbanBotData('bot-normal-run', {
                inProgressItems: [
                  makeKanbanItem({ uid: 'n-run-1', status: 'in_progress', title: 'Routine sync' })
                ]
              }),
              'bot-normal-plan': makeKanbanBotData('bot-normal-plan', {
                plannedItems: [
                  makeKanbanItem({ uid: 'n-plan-1', status: 'planned', title: 'Backlog cleanup' })
                ]
              }),
              'bot-urgent-error': makeKanbanBotData('bot-urgent-error'),
              'bot-urgent-ny': makeKanbanBotData('bot-urgent-ny', {
                needsYouItems: [
                  makeKanbanItem({
                    uid: 'u-ny-1',
                    status: 'needs_you',
                    title: 'Confirm release tag',
                    question: 'Ship v0.11.0 to production?'
                  })
                ]
              })
            }
          }),
        fetchBotDoneHistory: async () => ({ ok: true, botId: '', items: [], nextCursor: null }),
        onFocusBot: () => {},
        onOpenBotDetail: () => {},
        prefersReducedMotion: () => true
      })

      try {
        ctrl.update({
          groups: [grp],
          bots: [normalRun, normalPlan, errorBot, needsYouBot],
          seq: 11,
          width: 760,
          locale: 'en',
          msg: getMessages('en')
        })
        await waitForCondition(
          () => host.querySelectorAll('[data-kanban-lane]').length === 4,
          450
        )

        const laneIds = host
          .querySelectorAll('[data-kanban-lane]')
          .map((lane) => lane.getAttribute('data-kanban-lane'))
        assert.equal(laneIds.length, 4, 'All 4 active bots must render swimlanes')
        assert.deepEqual(
          new Set(laneIds.slice(0, 2)),
          new Set(['bot-urgent-ny', 'bot-urgent-error']),
          `needs_you and error lanes must be pinned to the top 2 positions, got ${JSON.stringify(laneIds)}`
        )
        assert.deepEqual(
          new Set(laneIds.slice(2, 4)),
          new Set(['bot-normal-run', 'bot-normal-plan']),
          `Normal active lanes must follow urgent lanes, got ${JSON.stringify(laneIds)}`
        )
      } finally {
        ctrl.dispose()
      }
    })
  })

  it('3.2 wires lane header [+] strictly to fleet.focusBot (0 write RPCs) and [❐ N] to CardDetailController', async () => {
    const grp = makeGroup({ id: 'grp-board', name: 'Board Team', order: 1 })
    const bot = makeBot({
      id: 'bot-header-actions',
      name: 'Action Lead',
      groupId: 'grp-board',
      state: 'running',
      inProgressCount: 1,
      runningWorkerCount: 1,
      workers: [makeWorker({ id: 'wk-ha-1', taskTitle: 'Verify header actions' })]
    })

    const harness = await mountBotFleetApp({
      snapshot: makeSnapshot({ groups: [grp], bots: [bot], viewMode: 'kanban', seq: 2 }),
      width: 760,
      openChatsTotalByBotId: { 'bot-header-actions': 4 },
      kanbanDataHandler: () =>
        makeKanbanDataResponse({
          seq: 2,
          bots: {
            'bot-header-actions': makeKanbanBotData('bot-header-actions', {
              inProgressItems: [
                makeKanbanItem({ uid: 'ha-1', status: 'in_progress', title: 'Verify header actions' })
              ]
            })
          }
        })
    })

    try {
      const stageHost = harness.root.querySelector('[data-fleet-slot="stage"]')!
      const loaded = await waitForCondition(
        () => stageHost.querySelector('[data-kanban-lane="bot-header-actions"]') !== null,
        450
      )
      assert.equal(loaded, true)

      const lane = stageHost.querySelector('[data-kanban-lane="bot-header-actions"]')!
      assert.ok(lane.querySelector('[data-kanban-col="planned"]'), 'Lane must render planned column')
      assert.ok(lane.querySelector('[data-kanban-col="active"]'), 'Lane must render active column')
      assert.ok(lane.querySelector('[data-kanban-col="done"]'), 'Lane must render done column')

      // Click [+] button -> triggers fleet.focusBot ONLY (zero write/create/mutate RPCs, no detail drawer)
      harness.requests.length = 0
      const addBtn = lane.querySelector('[data-kanban-add-btn="bot-header-actions"]')
      assert.ok(addBtn, 'Lane header must expose [data-kanban-add-btn="bot-header-actions"]')
      addBtn!.dispatchClick(harness.docListeners)
      await sleep(25)

      assert.equal(
        harness.requests.some(
          (r) =>
            r.method === 'fleet.focusBot' &&
            (r.input as { botId?: string })?.botId === 'bot-header-actions'
        ),
        true,
        'Clicking [+] must call fleet.focusBot with the lane botId'
      )
      const forbiddenWriteCalls = harness.requests.filter(
        (r) =>
          r.method !== 'fleet.focusBot' &&
          r.method !== 'fleet.kanbanData' &&
          r.method !== 'fleet.ping'
      )
      assert.equal(
        forbiddenWriteCalls.length,
        0,
        `Clicking [+] must NOT call any write/create/mutate RPC, got ${JSON.stringify(forbiddenWriteCalls)}`
      )
      assert.equal(
        harness.root.querySelector('.bf-detail-overlay.is-open'),
        null,
        'Clicking [+] must NOT open CardDetailController'
      )

      // Click [❐ N] button -> opens CardDetailController for bot-header-actions (0 focusBot calls)
      harness.requests.length = 0
      const chatsBtn = lane.querySelector('[data-kanban-chats-btn="bot-header-actions"]')
      assert.ok(chatsBtn, 'Lane header must expose [data-kanban-chats-btn="bot-header-actions"]')
      chatsBtn!.dispatchClick(harness.docListeners)
      await sleep(30)

      assert.equal(
        harness.requests.some((r) => r.method === 'fleet.focusBot'),
        false,
        'Clicking [❐ N] must NOT trigger fleet.focusBot'
      )
      assert.ok(
        harness.root.querySelector('.bf-detail-flip-btn'),
        'Clicking [❐ N] must open CardDetailController'
      )
    } finally {
      harness.cleanup()
    }
  })

  it('3.3 verifies wide (>=640px) 56px empty rail & 0.85/1.35/0.85 grid, medium (520-639px) 2-col, and narrow (<520px) hidden empties + ○·●·✓ micro-counts + active->planned->done order', async () => {
    const mod = await loadKanbanStageModule()

    assert.equal(mod.KANBAN_WIDE_BREAKPOINT_PX, 640)
    assert.equal(mod.KANBAN_MEDIUM_BREAKPOINT_PX, 520)
    assert.equal(mod.resolveKanbanLayoutMode(820), 'wide')
    assert.equal(mod.resolveKanbanLayoutMode(640), 'wide')
    assert.equal(mod.resolveKanbanLayoutMode(639), 'medium')
    assert.equal(mod.resolveKanbanLayoutMode(520), 'medium')
    assert.equal(mod.resolveKanbanLayoutMode(519), 'narrow')
    assert.equal(mod.resolveKanbanLayoutMode(340), 'narrow')

    // Dual verification Part A: CSS structural rules in src/panel/kanban-stage.css
    assert.ok(
      fs.existsSync(KANBAN_STAGE_CSS_FILE),
      'Missing required stylesheet src/panel/kanban-stage.css'
    )
    const cssClean = stripCssComments(fs.readFileSync(KANBAN_STAGE_CSS_FILE, 'utf8'))
    assert.match(
      cssClean,
      /0\.85fr\s+1\.35fr\s+0\.85fr/,
      'Wide 3-column non-empty layout must configure 0.85fr 1.35fr 0.85fr proportions'
    )
    assert.match(
      cssClean,
      /56px/,
      'Wide empty columns must collapse to 56px quiet narrow rails in kanban-stage.css'
    )
    assert.match(
      cssClean,
      /\[data-kanban-layout="medium"\][\s\S]*?(?:repeat\(\s*2\s*,|minmax\([^)]+\)\s+minmax\(|1fr\s+1fr)/,
      'Medium layout (520-639px) must define a 2-column adaptive grid rule'
    )
    assert.match(
      cssClean,
      /\[data-kanban-layout="narrow"\][\s\S]*?(?:data-kanban-col-empty="1"|\.is-empty)[\s\S]*?display\s*:\s*none/,
      'Narrow layout (<520px) must hide empty columns via display: none'
    )

    // Dual verification Part B: Runtime DOM across Wide (760), Medium (560), and Narrow (390)
    await withIsolatedKanbanDom({ hidden: false, reducedMotion: true }, async ({ host }) => {
      const grp = makeGroup({ id: 'grp-bp', name: 'Responsive Team', order: 1 })
      const botFull = makeBot({
        id: 'bot-full-3',
        name: 'Full Three Cols',
        groupId: 'grp-bp',
        state: 'running',
        plannedCount: 2,
        inProgressCount: 3
      })
      const botOneEmpty = makeBot({
        id: 'bot-one-empty',
        name: 'One Empty Col',
        groupId: 'grp-bp',
        state: 'running',
        plannedCount: 1,
        inProgressCount: 1
      })
      const botTwoEmpty = makeBot({
        id: 'bot-two-empty',
        name: 'Two Empty Cols',
        groupId: 'grp-bp',
        state: 'running',
        inProgressCount: 1
      })

      const recentFull = makeRecentCompletion({
        id: 'rc-full-1',
        botId: 'bot-full-3',
        botName: 'Full Three Cols',
        summary: 'Delivered dark theme polish',
        readAt: BASE_NOW - 5_000
      })

      const ctrl = new mod.KanbanStageController(host as unknown as HTMLElement, {
        populateAvatarSlot: () => {},
        getOpenChatsCount: () => null,
        fetchKanbanData: async () =>
          makeKanbanDataResponse({
            seq: 21,
            bots: {
              'bot-full-3': makeKanbanBotData('bot-full-3', {
                plannedItems: [
                  makeKanbanItem({ uid: 'f-p1', status: 'planned', title: 'Plan Alpha' }),
                  makeKanbanItem({ uid: 'f-p2', status: 'planned', title: 'Plan Beta' })
                ],
                inProgressItems: [
                  makeKanbanItem({ uid: 'f-a1', status: 'in_progress', title: 'Run Alpha' }),
                  makeKanbanItem({ uid: 'f-a2', status: 'in_progress', title: 'Run Beta' }),
                  makeKanbanItem({ uid: 'f-a3', status: 'in_progress', title: 'Run Gamma' })
                ]
              }),
              'bot-one-empty': makeKanbanBotData('bot-one-empty', {
                plannedItems: [
                  makeKanbanItem({ uid: 'o-p1', status: 'planned', title: 'Single Plan' })
                ],
                inProgressItems: [
                  makeKanbanItem({ uid: 'o-a1', status: 'in_progress', title: 'Single Run' })
                ]
              }),
              'bot-two-empty': makeKanbanBotData('bot-two-empty', {
                inProgressItems: [
                  makeKanbanItem({ uid: 't-a1', status: 'in_progress', title: 'Solo Active' })
                ]
              })
            }
          }),
        fetchBotDoneHistory: async () => ({ ok: true, botId: '', items: [], nextCursor: null }),
        onFocusBot: () => {},
        onOpenBotDetail: () => {},
        prefersReducedMotion: () => true
      })

      try {
        // 1. Wide (760px)
        ctrl.update({
          groups: [grp],
          bots: [botFull, botOneEmpty, botTwoEmpty],
          recentCompletions: [recentFull],
          seq: 21,
          width: 760,
          locale: 'zh-TW',
          msg: getMessages('zh-TW')
        })
        await waitForCondition(() => host.textContent.includes('Plan Alpha'), 450)

        const stageWide = host.querySelector('[data-kanban-stage="1"]')!
        assert.equal(stageWide.getAttribute('data-kanban-layout'), 'wide')

        const fullLane = host.querySelector('[data-kanban-lane="bot-full-3"]')!
        const fullColsWide = fullLane.querySelectorAll('[data-kanban-col]')
        assert.deepEqual(
          fullColsWide.map((c) => c.getAttribute('data-kanban-col')),
          ['planned', 'active', 'done'],
          'Wide mode column order must be planned | active | done'
        )
        for (const col of fullColsWide) {
          assert.equal(col.getAttribute('data-kanban-col-empty'), '0')
          assert.equal(col.classList.contains('is-empty'), false)
        }

        // Single empty column (done empty) -> marked empty, zero filler copy
        const oneEmptyLane = host.querySelector('[data-kanban-lane="bot-one-empty"]')!
        const oneDoneCol = oneEmptyLane.querySelector('[data-kanban-col="done"]')!
        assert.equal(oneDoneCol.getAttribute('data-kanban-col-empty'), '1')
        assert.equal(oneDoneCol.classList.contains('is-empty'), true)
        assert.equal(/暫無資料|暂无数据|No data/i.test(oneDoneCol.textContent), false)

        // Two empty columns (planned & done empty) -> both marked empty, active non-empty, zero filler copy
        const twoEmptyLane = host.querySelector('[data-kanban-lane="bot-two-empty"]')!
        const twoPlanCol = twoEmptyLane.querySelector('[data-kanban-col="planned"]')!
        const twoActiveCol = twoEmptyLane.querySelector('[data-kanban-col="active"]')!
        const twoDoneCol = twoEmptyLane.querySelector('[data-kanban-col="done"]')!
        assert.equal(twoPlanCol.getAttribute('data-kanban-col-empty'), '1')
        assert.equal(twoPlanCol.classList.contains('is-empty'), true)
        assert.equal(twoActiveCol.getAttribute('data-kanban-col-empty'), '0')
        assert.equal(twoDoneCol.getAttribute('data-kanban-col-empty'), '1')
        assert.equal(twoDoneCol.classList.contains('is-empty'), true)
        assert.equal(/暫無資料|暂无数据|No data/i.test(twoPlanCol.textContent), false)
        assert.equal(/暫無資料|暂无数据|No data/i.test(twoDoneCol.textContent), false)

        // 2. Medium (560px)
        ctrl.update({
          groups: [grp],
          bots: [botFull, botOneEmpty, botTwoEmpty],
          recentCompletions: [recentFull],
          seq: 21,
          width: 560,
          locale: 'zh-TW',
          msg: getMessages('zh-TW')
        })
        assert.equal(
          host.querySelector('[data-kanban-stage="1"]')?.getAttribute('data-kanban-layout'),
          'medium'
        )

        // 3. Narrow (390px): micro-counts ○·●·✓ + non-empty order active -> planned -> done + empty columns marked empty
        ctrl.update({
          groups: [grp],
          bots: [botFull, botOneEmpty, botTwoEmpty],
          recentCompletions: [recentFull],
          seq: 21,
          width: 390,
          locale: 'zh-TW',
          msg: getMessages('zh-TW')
        })
        assert.equal(
          host.querySelector('[data-kanban-stage="1"]')?.getAttribute('data-kanban-layout'),
          'narrow'
        )

        const fullLaneNarrow = host.querySelector('[data-kanban-lane="bot-full-3"]')!
        const microCounts = fullLaneNarrow.querySelector('[data-kanban-micro-counts="bot-full-3"]')
        assert.ok(microCounts, 'Narrow lane header must expose [data-kanban-micro-counts="bot-full-3"]')
        assert.ok(microCounts!.textContent.includes('○'), 'Micro-counts must contain ○ symbol')
        assert.ok(microCounts!.textContent.includes('●'), 'Micro-counts must contain ● symbol')
        assert.ok(microCounts!.textContent.includes('✓'), 'Micro-counts must contain ✓ symbol')
        assert.equal(
          microCounts!.querySelector('[data-kanban-count-planned]')?.textContent.trim(),
          '2'
        )
        assert.equal(
          microCounts!.querySelector('[data-kanban-count-active]')?.textContent.trim(),
          '3'
        )
        assert.equal(
          microCounts!.querySelector('[data-kanban-count-done]')?.textContent.trim(),
          '1'
        )

        // Narrow visual/DOM order of non-empty columns must be active -> planned -> done
        const fullNonEmptyColsNarrow = fullLaneNarrow
          .querySelectorAll('[data-kanban-col]')
          .filter((c) => c.getAttribute('data-kanban-col-empty') !== '1')
          .map((c) => c.getAttribute('data-kanban-col'))
        assert.deepEqual(
          fullNonEmptyColsNarrow,
          ['active', 'planned', 'done'],
          'Narrow mode non-empty section order must be active -> planned -> done'
        )
      } finally {
        ctrl.dispose()
      }
    })
  })

  it('3.4 renders needs_you/error pinned top with 2nd-line reason (vs normal working negative), dashed automation card with schedule label, and done unread green dot vs read state', async () => {
    const mod = await loadKanbanStageModule()

    // Check automation dashed border rule in CSS
    assert.ok(fs.existsSync(KANBAN_STAGE_CSS_FILE), 'Missing src/panel/kanban-stage.css')
    const cssClean = stripCssComments(fs.readFileSync(KANBAN_STAGE_CSS_FILE, 'utf8'))
    assert.match(
      cssClean,
      /(?:\.bf-kanban-card--automation|\[data-kanban-card-origin="automation"\])[\s\S]*?dashed/i,
      'Automation cards must use dashed border styling in kanban-stage.css'
    )

    await withIsolatedKanbanDom({ hidden: false, reducedMotion: true }, async ({ host }) => {
      const grp = makeGroup({ id: 'grp-cards', name: 'Card Semantics', order: 1 })
      const bot = makeBot({
        id: 'bot-cards-1',
        name: 'Card Verifier',
        groupId: 'grp-cards',
        state: 'running_needs_you',
        needsYouCount: 1,
        inProgressCount: 1,
        plannedCount: 1,
        workers: [
          makeWorker({
            id: 'wk-err-card',
            state: 'failed',
            taskTitle: 'Compiler crashed on arm64'
          })
        ]
      })

      const unreadCompletion = makeRecentCompletion({
        id: 'comp-unread-1',
        botId: 'bot-cards-1',
        botName: 'Card Verifier',
        summary: 'Shipped unread receipt card',
        readAt: null
      })
      const readCompletion = makeRecentCompletion({
        id: 'comp-read-2',
        botId: 'bot-cards-1',
        botName: 'Card Verifier',
        summary: 'Shipped already read card',
        readAt: BASE_NOW - 40_000
      })

      const ctrl = new mod.KanbanStageController(host as unknown as HTMLElement, {
        populateAvatarSlot: () => {},
        getOpenChatsCount: () => null,
        fetchKanbanData: async () =>
          makeKanbanDataResponse({
            seq: 31,
            bots: {
              'bot-cards-1': makeKanbanBotData('bot-cards-1', {
                plannedItems: [
                  makeKanbanItem({
                    uid: 'plan-oneoff-1',
                    status: 'planned',
                    title: 'One-off migration note'
                  })
                ],
                inProgressItems: [
                  makeKanbanItem({
                    uid: 'run-normal-1',
                    status: 'in_progress',
                    title: 'Normal working task'
                  })
                ],
                needsYouItems: [
                  makeKanbanItem({
                    uid: 'ny-blocker-1',
                    status: 'needs_you',
                    title: 'Approve database cutover',
                    question: 'Run cutover window at 02:00 UTC?'
                  })
                ]
              })
            },
            automations: [
              makeAutomation({
                id: 'auto-nightly-9',
                botId: 'bot-cards-1',
                name: 'Nightly Dependency Sweep',
                kind: 'schedule',
                scheduleLabel: 'Daily 09:00'
              })
            ]
          }),
        fetchBotDoneHistory: async () => ({ ok: true, botId: bot.id, items: [], nextCursor: null }),
        onFocusBot: () => {},
        onOpenBotDetail: () => {},
        prefersReducedMotion: () => true
      })

      try {
        ctrl.update({
          groups: [grp],
          bots: [bot],
          recentCompletions: [unreadCompletion, readCompletion],
          seq: 31,
          width: 760,
          locale: 'en',
          msg: getMessages('en')
        })
        await waitForCondition(() => host.textContent.includes('Approve database cutover'), 450)

        const lane = host.querySelector('[data-kanban-lane="bot-cards-1"]')!

        // 1. Active column: needs_you & error pinned at top with 2nd-line reason; normal working does NOT expand reason
        const activeCol = lane.querySelector('[data-kanban-col="active"]')!
        const activeCards = activeCol.querySelectorAll('[data-kanban-card]')
        assert.ok(activeCards.length >= 3, `Expected >=3 active cards, got ${activeCards.length}`)

        const topTiers = activeCards.slice(0, 2).map((c) => c.getAttribute('data-kanban-card-tier'))
        assert.deepEqual(
          new Set(topTiers),
          new Set(['needs_you', 'error']),
          `Top 2 active cards must be needs_you and error, got ${JSON.stringify(topTiers)}`
        )

        const nyCard = activeCol.querySelector('[data-kanban-card="item:ny-blocker-1"]')!
        assert.ok(nyCard, 'Expected needs_you card [data-kanban-card="item:ny-blocker-1"]')
        const nyReason = nyCard.querySelector('[data-kanban-card-reason="1"]')
        assert.ok(nyReason, 'needs_you card must expand 2nd-line reason [data-kanban-card-reason="1"]')
        assert.ok(nyReason!.textContent.includes('Run cutover window at 02:00 UTC?'))

        const errCard = activeCol.querySelector('[data-kanban-card-tier="error"]')!
        assert.ok(errCard, 'Expected error card in active column')
        assert.ok(
          errCard.querySelector('[data-kanban-card-reason="1"]'),
          'error card must expand 2nd-line failure/blocker reason'
        )

        const normalRunCard = activeCol.querySelector('[data-kanban-card="item:run-normal-1"]')!
        assert.ok(normalRunCard, 'Expected normal running card')
        assert.equal(
          normalRunCard.querySelector('[data-kanban-card-reason="1"]'),
          null,
          'Normal working card must NOT falsely expand a blocker 2nd line'
        )

        // 2. Planned column: automation card has dashed class + schedule label; one-off item does NOT
        const plannedCol = lane.querySelector('[data-kanban-col="planned"]')!
        const autoCard = plannedCol.querySelector('[data-kanban-card-origin="automation"]')!
        const oneOffCard = plannedCol.querySelector('[data-kanban-card="item:plan-oneoff-1"]')!
        assert.ok(autoCard && oneOffCard, 'Expected both automation and one-off planned cards')
        assert.equal(autoCard.classList.contains('bf-kanban-card--automation'), true)
        assert.equal(oneOffCard.classList.contains('bf-kanban-card--automation'), false)
        const schedBadge = autoCard.querySelector('[data-kanban-schedule-label="1"]')
        assert.ok(schedBadge, 'Automation card must render [data-kanban-schedule-label="1"]')
        assert.ok(schedBadge!.textContent.includes('Daily 09:00'))

        // 3. Done column: unread completion shows green dot, read completion does NOT
        const doneCol = lane.querySelector('[data-kanban-col="done"]')!
        const unreadCard = doneCol
          .querySelectorAll('[data-kanban-card]')
          .find((c) => c.textContent.includes('Shipped unread receipt card'))
        const readCard = doneCol
          .querySelectorAll('[data-kanban-card]')
          .find((c) => c.textContent.includes('Shipped already read card'))
        assert.ok(unreadCard && readCard, 'Expected both unread and read completion cards in done column')

        assert.equal(unreadCard!.getAttribute('data-kanban-card-unread'), '1')
        assert.ok(
          unreadCard!.querySelector('[data-kanban-unread-dot="1"]'),
          'Unread done card must display unread green dot [data-kanban-unread-dot="1"]'
        )
        assert.notEqual(readCard!.getAttribute('data-kanban-card-unread'), '1')
        assert.equal(
          readCard!.querySelector('[data-kanban-unread-dot="1"]'),
          null,
          'Read done card must NOT display an unread dot'
        )
      } finally {
        ctrl.dispose()
      }
    })
  })

  it('3.5 lazy-loads per-bot Done history via [▾ 歷史] (0 auto-prefetch), paginates with cursor (deduped), hides/disables on end, and discards stale reqGen responses', async () => {
    const mod = await loadKanbanStageModule()
    assert.equal(mod.KANBAN_DONE_HISTORY_LIMIT, 5)

    await withIsolatedKanbanDom({ hidden: false, reducedMotion: true }, async ({ host }) => {
      const grp = makeGroup({ id: 'grp-hist', name: 'History Team', order: 1 })
      const bot = makeBot({
        id: 'bot-hist-1',
        name: 'History Keeper',
        groupId: 'grp-hist',
        state: 'running',
        inProgressCount: 1
      })

      const historyCalls: Array<{
        input: { botId: string; limit?: number; cursor?: string }
        deferred: Deferred<FleetBotDoneHistoryResponse>
      }> = []

      const ctrl = new mod.KanbanStageController(host as unknown as HTMLElement, {
        populateAvatarSlot: () => {},
        getOpenChatsCount: () => null,
        fetchKanbanData: async () =>
          makeKanbanDataResponse({
            seq: 41,
            bots: {
              'bot-hist-1': makeKanbanBotData('bot-hist-1', {
                inProgressItems: [
                  makeKanbanItem({ uid: 'h-active-1', status: 'in_progress', title: 'Active Stream' })
                ]
              })
            }
          }),
        fetchBotDoneHistory: (input) => {
          const deferred = createDeferred<FleetBotDoneHistoryResponse>()
          historyCalls.push({ input, deferred })
          return deferred.promise
        },
        onFocusBot: () => {},
        onOpenBotDetail: () => {},
        prefersReducedMotion: () => true
      })

      try {
        // Negative red line: initial kanban load must trigger 0 fleet.botDoneHistory calls
        ctrl.update({
          groups: [grp],
          bots: [bot],
          seq: 41,
          width: 760,
          locale: 'en',
          msg: getMessages('en')
        })
        await waitForCondition(() => host.textContent.includes('Active Stream'), 450)
        await sleep(60)
        assert.equal(
          historyCalls.length,
          0,
          'Entering kanban and loading fleet.kanbanData must NEVER auto-prefetch fleet.botDoneHistory'
        )

        const lane = host.querySelector('[data-kanban-lane="bot-hist-1"]')!
        const histBtn1 = lane.querySelector('[data-kanban-history-btn="bot-hist-1"]')
        assert.ok(histBtn1, 'Done column bottom must expose [data-kanban-history-btn="bot-hist-1"]')

        // Click 1 -> calls fleet.botDoneHistory({ botId: 'bot-hist-1', limit: 5 })
        histBtn1!.dispatchClick()
        assert.equal(historyCalls.length, 1, 'Clicking [▾ 歷史] must invoke fleet.botDoneHistory once')
        assert.equal(historyCalls[0].input.botId, 'bot-hist-1')
        assert.equal(historyCalls[0].input.limit, 5)
        assert.equal(historyCalls[0].input.cursor, undefined)

        historyCalls[0].deferred.resolve({
          ok: true,
          botId: 'bot-hist-1',
          items: [
            makeDoneItem({ uid: 'done-p1-a', title: 'Archived PR #101' }),
            makeDoneItem({ uid: 'done-p1-b', title: 'Archived PR #102' })
          ],
          nextCursor: 'cursor-page-2'
        })
        await sleep(30)

        const doneCol = lane.querySelector('[data-kanban-col="done"]')!
        assert.ok(doneCol.textContent.includes('Archived PR #101'))
        assert.ok(doneCol.textContent.includes('Archived PR #102'))
        assert.equal(
          doneCol.querySelectorAll('[data-kanban-unread-dot="1"]').length,
          0,
          'Historical done items must NOT display unread dots'
        )

        // Click 2 -> passes cursor 'cursor-page-2', appends without duplicates, hides/disables button when nextCursor is null
        const histBtn2 = lane.querySelector('[data-kanban-history-btn="bot-hist-1"]')
        assert.ok(histBtn2 && !histBtn2.hidden && !histBtn2.disabled)
        histBtn2!.dispatchClick()
        assert.equal(historyCalls.length, 2)
        assert.equal(historyCalls[1].input.botId, 'bot-hist-1')
        assert.equal(historyCalls[1].input.limit, 5)
        assert.equal(historyCalls[1].input.cursor, 'cursor-page-2')

        historyCalls[1].deferred.resolve({
          ok: true,
          botId: 'bot-hist-1',
          items: [
            makeDoneItem({ uid: 'done-p1-b', title: 'Archived PR #102' }), // intentional duplicate uid
            makeDoneItem({ uid: 'done-p2-c', title: 'Archived PR #103' })
          ],
          nextCursor: null
        })
        await sleep(30)

        assert.ok(doneCol.textContent.includes('Archived PR #103'))
        const done102Matches = doneCol
          .querySelectorAll('[data-kanban-card]')
          .filter((c) => c.textContent.includes('Archived PR #102'))
        assert.equal(done102Matches.length, 1, 'Pagination must deduplicate overlapping done item uids')

        const histBtnEnd = lane.querySelector('[data-kanban-history-btn="bot-hist-1"]')
        assert.equal(
          histBtnEnd === null || histBtnEnd.hidden || histBtnEnd.disabled,
          true,
          'History button must be hidden or disabled when nextCursor is null'
        )
      } finally {
        ctrl.dispose()
      }
    })

    // Part B: reqGen stale-response protection across setHidden(true) & rapid superseded clicks
    await withIsolatedKanbanDom({ hidden: false, reducedMotion: true }, async ({ host }) => {
      const grp = makeGroup({ id: 'grp-gen', name: 'Gen Guard', order: 1 })
      const bot = makeBot({
        id: 'bot-gen-1',
        name: 'Gen Bot',
        groupId: 'grp-gen',
        state: 'running',
        inProgressCount: 1
      })

      const calls: Array<Deferred<FleetBotDoneHistoryResponse>> = []
      const ctrl = new mod.KanbanStageController(host as unknown as HTMLElement, {
        populateAvatarSlot: () => {},
        getOpenChatsCount: () => null,
        fetchKanbanData: async () =>
          makeKanbanDataResponse({
            seq: 51,
            bots: {
              'bot-gen-1': makeKanbanBotData('bot-gen-1', {
                inProgressItems: [
                  makeKanbanItem({ uid: 'g-active', status: 'in_progress', title: 'Gen Active' })
                ]
              })
            }
          }),
        fetchBotDoneHistory: () => {
          const d = createDeferred<FleetBotDoneHistoryResponse>()
          calls.push(d)
          return d.promise
        },
        onFocusBot: () => {},
        onOpenBotDetail: () => {},
        prefersReducedMotion: () => true
      })

      try {
        ctrl.update({
          groups: [grp],
          bots: [bot],
          seq: 51,
          width: 760,
          locale: 'en',
          msg: getMessages('en')
        })
        await waitForCondition(() => host.textContent.includes('Gen Active'), 450)

        // Click -> request #1 pending -> hide view -> resolve #1 late -> MUST be discarded!
        host.querySelector('[data-kanban-history-btn="bot-gen-1"]')?.dispatchClick()
        assert.equal(calls.length, 1)

        ctrl.setHidden(true)
        calls[0].resolve({
          ok: true,
          botId: 'bot-gen-1',
          items: [makeDoneItem({ uid: 'stale-hidden-done', title: 'Ghost Stale History Item' })],
          nextCursor: 'stale-cursor'
        })
        await sleep(30)
        assert.equal(
          host.textContent.includes('Ghost Stale History Item'),
          false,
          'Stale fleet.botDoneHistory resolving after setHidden(true) must be discarded'
        )

        // Unhide -> click starts request #2, then hide/unhide + click starts request #3 -> #3 resolves before #2 -> #2 late resolve MUST be discarded
        ctrl.setHidden(false)
        host.querySelector('[data-kanban-history-btn="bot-gen-1"]')?.dispatchClick()
        assert.equal(calls.length, 2)
        const gen2Deferred = calls[1]

        ctrl.setHidden(true)
        ctrl.setHidden(false)
        host.querySelector('[data-kanban-history-btn="bot-gen-1"]')?.dispatchClick()
        assert.equal(calls.length, 3)
        const gen3Deferred = calls[2]

        gen3Deferred.resolve({
          ok: true,
          botId: 'bot-gen-1',
          items: [makeDoneItem({ uid: 'fresh-gen3', title: 'Fresh Gen3 Done' })],
          nextCursor: null
        })
        await sleep(30)
        assert.ok(host.textContent.includes('Fresh Gen3 Done'))

        gen2Deferred.resolve({
          ok: true,
          botId: 'bot-gen-1',
          items: [makeDoneItem({ uid: 'stale-gen2', title: 'Stale Gen2 Done' })],
          nextCursor: 'stale-gen2-cursor'
        })
        await sleep(30)
        assert.ok(host.textContent.includes('Fresh Gen3 Done'))
        assert.equal(
          host.textContent.includes('Stale Gen2 Done'),
          false,
          'Older reqGen botDoneHistory response arriving late must be discarded'
        )
      } finally {
        ctrl.dispose()
      }
    })
  })

  it('3.6 folds standby bots (0 planned/0 active/0 recent done) into Standby Roster chips and renders All-Standby calm banner with 0 active swimlanes', async () => {
    const mod = await loadKanbanStageModule()

    await withIsolatedKanbanDom({ hidden: false, reducedMotion: true }, async ({ host }) => {
      const grp = makeGroup({ id: 'grp-standby', name: 'Standby Pool', order: 1 })
      const activeBot = makeBot({
        id: 'bot-active-only',
        name: 'Active One',
        groupId: 'grp-standby',
        state: 'running',
        inProgressCount: 1
      })
      const standbyA = makeBot({
        id: 'bot-standby-a',
        name: 'Standby Alpha',
        groupId: 'grp-standby',
        state: 'idle'
      })
      const standbyB = makeBot({
        id: 'bot-standby-b',
        name: 'Standby Beta',
        groupId: 'grp-standby',
        state: 'idle'
      })

      const focusedBots: string[] = []
      const openedDetails: string[] = []
      let currentMode: 'mixed' | 'all_standby' = 'mixed'

      const ctrl = new mod.KanbanStageController(host as unknown as HTMLElement, {
        populateAvatarSlot: () => {},
        getOpenChatsCount: () => null,
        fetchKanbanData: async () =>
          currentMode === 'mixed'
            ? makeKanbanDataResponse({
                seq: 61,
                bots: {
                  'bot-active-only': makeKanbanBotData('bot-active-only', {
                    inProgressItems: [
                      makeKanbanItem({ uid: 'mix-1', status: 'in_progress', title: 'Active Duty' })
                    ]
                  }),
                  'bot-standby-a': makeKanbanBotData('bot-standby-a'),
                  'bot-standby-b': makeKanbanBotData('bot-standby-b')
                }
              })
            : makeKanbanDataResponse({
                seq: 62,
                bots: {
                  'bot-standby-a': makeKanbanBotData('bot-standby-a'),
                  'bot-standby-b': makeKanbanBotData('bot-standby-b')
                }
              }),
        fetchBotDoneHistory: async () => ({ ok: true, botId: '', items: [], nextCursor: null }),
        onFocusBot: (b) => focusedBots.push(b.id),
        onOpenBotDetail: (b) => openedDetails.push(b.id),
        prefersReducedMotion: () => true
      })

      try {
        // 1. Mixed fleet: 1 active lane + 2 standby chips, NO all-standby banner
        ctrl.update({
          groups: [grp],
          bots: [activeBot, standbyA, standbyB],
          seq: 61,
          width: 760,
          locale: 'en',
          msg: getMessages('en')
        })
        await waitForCondition(() => host.textContent.includes('Active Duty'), 450)

        assert.equal(host.querySelectorAll('[data-kanban-lane]').length, 1)
        assert.ok(host.querySelector('[data-kanban-lane="bot-active-only"]'))
        assert.equal(host.querySelector('[data-kanban-lane="bot-standby-a"]'), null)
        assert.equal(host.querySelector('[data-kanban-lane="bot-standby-b"]'), null)
        assert.equal(host.querySelector('[data-kanban-empty-banner="1"]'), null)

        const roster = host.querySelector('[data-kanban-standby="1"]')
        assert.ok(roster, 'Expected Standby Roster [data-kanban-standby="1"]')
        const chipA = roster!.querySelector('[data-kanban-standby-bot="bot-standby-a"]')
        const chipB = roster!.querySelector('[data-kanban-standby-bot="bot-standby-b"]')
        assert.ok(chipA && chipB, 'Expected standby chips for both idle bots')
        assert.equal(chipA!.getAttribute('data-stage-bot-id'), 'bot-standby-a')
        assert.equal(chipB!.getAttribute('data-stage-bot-id'), 'bot-standby-b')

        // Clicking standby chip opens CardDetailController (NOT focusBot)
        chipA!.dispatchClick()
        assert.deepEqual(openedDetails, ['bot-standby-a'])
        assert.equal(focusedBots.length, 0)

        // 2. All-standby empty state: 0 active lanes + calm empty banner + standby chips
        currentMode = 'all_standby'
        ctrl.update({
          groups: [grp],
          bots: [standbyA, standbyB],
          seq: 62,
          width: 760,
          locale: 'en',
          msg: getMessages('en')
        })
        await waitForCondition(
          () => host.querySelector('[data-kanban-empty-banner="1"]') !== null,
          450
        )

        assert.equal(
          host.querySelectorAll('[data-kanban-lane]').length,
          0,
          'All-standby empty state must render strictly 0 active swimlanes'
        )
        assert.ok(
          host.querySelector('[data-kanban-empty-banner="1"]'),
          'All-standby empty state must render calm empty banner [data-kanban-empty-banner="1"]'
        )
        assert.equal(
          host.querySelectorAll('[data-kanban-standby-bot]').length,
          2,
          'All-standby empty state must retain standby bot chips'
        )
      } finally {
        ctrl.dispose()
      }
    })
  })
})

// ============================================================================
// Group 4: Read-Only & Hard Technical Guardrails (Static + Runtime Double Lock)
// ============================================================================

describe('Group 4: Read-Only & Hard Technical Guardrails (Static + Runtime Double Lock)', () => {
  it('4.1 enforces 0 innerHTML, 0 SMIL/SVG filter, 0 drag-to-mutate, 0 setInterval in kanban-stage.ts and safe XSS rendering at runtime', async () => {
    assert.ok(
      fs.existsSync(KANBAN_STAGE_FILE),
      'Static security scan requires src/panel/kanban-stage.ts to exist'
    )
    const codeOnly = stripJsComments(fs.readFileSync(KANBAN_STAGE_FILE, 'utf8'))

    assert.equal(
      /\b(?:innerHTML|outerHTML|insertAdjacentHTML)\b/.test(codeOnly),
      false,
      'Security Red Line: src/panel/kanban-stage.ts must contain 0 innerHTML/outerHTML/insertAdjacentHTML'
    )
    assert.equal(
      /<animate(?:Transform|Motion|Color)?\b|<set\b|<filter\b|\bfeGaussianBlur\b|\bfilter\s*:\s*url\s*\(|(?:svgEl|createElementNS)\s*\([^)]*['"](?:animate|animateTransform|animateMotion|set|filter|feGaussianBlur)['"]/i.test(
        codeOnly
      ),
      false,
      'Visual Red Line: src/panel/kanban-stage.ts must contain 0 SMIL / SVG filter constructs'
    )
    assert.equal(
      /\bdraggable\b|\b(?:ondragstart|ondrop|ondragover)\b|['"](?:dragstart|dragover|drop)['"]/i.test(
        codeOnly
      ),
      false,
      'Read-Only Red Line: src/panel/kanban-stage.ts must contain 0 drag-to-mutate handlers or draggable attributes'
    )
    assert.equal(
      /\bsetInterval\s*\(/.test(codeOnly),
      false,
      'Zero-Polling Red Line: src/panel/kanban-stage.ts must contain 0 setInterval calls'
    )

    const mod = await loadKanbanStageModule()
    await withIsolatedKanbanDom({ hidden: false, reducedMotion: true }, async ({ host }) => {
      const xssBotName = '<img src=x onerror=alert(1)>'
      const xssTaskTitle = '<script>alert(1)</script>'
      const xssQuestion = '<svg onload=alert(1)>'

      const grp = makeGroup({ id: 'grp-xss', name: 'XSS Guard', order: 1 })
      const bot = makeBot({
        id: 'bot-xss-kb',
        name: xssBotName,
        groupId: 'grp-xss',
        state: 'needs_you',
        needsYouCount: 1
      })

      const ctrl = new mod.KanbanStageController(host as unknown as HTMLElement, {
        populateAvatarSlot: () => {},
        getOpenChatsCount: () => 2,
        fetchKanbanData: async () =>
          makeKanbanDataResponse({
            seq: 71,
            bots: {
              'bot-xss-kb': makeKanbanBotData('bot-xss-kb', {
                needsYouItems: [
                  makeKanbanItem({
                    uid: 'xss-item-1',
                    status: 'needs_you',
                    title: xssTaskTitle,
                    question: xssQuestion
                  })
                ]
              })
            }
          }),
        fetchBotDoneHistory: async () => ({ ok: true, botId: bot.id, items: [], nextCursor: null }),
        onFocusBot: () => {},
        onOpenBotDetail: () => {},
        prefersReducedMotion: () => true
      })

      try {
        ctrl.update({
          groups: [grp],
          bots: [bot],
          seq: 71,
          width: 760,
          locale: 'en',
          msg: getMessages('en')
        })
        await waitForCondition(() => host.textContent.includes(xssTaskTitle), 450)

        assert.equal(host.walk((n) => n.tagName === 'SCRIPT').length, 0)
        assert.equal(host.walk((n) => n.tagName === 'IMG' && n.hasAttribute('onerror')).length, 0)
        assert.equal(host.walk((n) => n.tagName === 'SVG' && n.hasAttribute('onload')).length, 0)
        assert.equal(
          host.querySelectorAll('[draggable="true"]').length,
          0,
          'Runtime kanban DOM must contain 0 draggable="true" elements'
        )
        assert.ok(host.textContent.includes(xssBotName))
        assert.ok(host.textContent.includes(xssTaskTitle))
        assert.ok(host.textContent.includes(xssQuestion))
      } finally {
        ctrl.dispose()
      }
    })
  })

  it('4.2 maintains steady-state 0-rAF across initial render, patches, history load, and hide/unhide', async () => {
    const mod = await loadKanbanStageModule()

    await withIsolatedKanbanDom({ hidden: false, reducedMotion: false }, async ({
      host,
      rafQueue,
      getScheduledRafCount,
      stepRaf
    }) => {
      const grp = makeGroup({ id: 'grp-raf', name: 'Power Guard', order: 1 })
      const bot = makeBot({
        id: 'bot-raf-1',
        name: 'Zero rAF Bot',
        groupId: 'grp-raf',
        state: 'running',
        inProgressCount: 1
      })

      const ctrl = new mod.KanbanStageController(host as unknown as HTMLElement, {
        populateAvatarSlot: () => {},
        getOpenChatsCount: () => 2,
        fetchKanbanData: async () =>
          makeKanbanDataResponse({
            seq: 81,
            bots: {
              'bot-raf-1': makeKanbanBotData('bot-raf-1', {
                inProgressItems: [
                  makeKanbanItem({ uid: 'raf-1', status: 'in_progress', title: 'Steady Render' })
                ]
              })
            }
          }),
        fetchBotDoneHistory: async () => ({
          ok: true,
          botId: bot.id,
          items: [makeDoneItem({ uid: 'raf-done-1', title: 'History Steady' })],
          nextCursor: null
        }),
        onFocusBot: () => {},
        onOpenBotDetail: () => {},
        prefersReducedMotion: () => false
      })

      try {
        ctrl.update({
          groups: [grp],
          bots: [bot],
          seq: 81,
          width: 760,
          locale: 'en',
          msg: getMessages('en')
        })
        await waitForCondition(() => host.textContent.includes('Steady Render'), 450)

        for (const seq of [82, 83, 84]) {
          ctrl.update({
            groups: [grp],
            bots: [{ ...bot, lastActivityAt: BASE_NOW + seq * 100 }],
            seq,
            width: 760,
            locale: 'en',
            msg: getMessages('en')
          })
        }
        host.querySelector('[data-kanban-history-btn="bot-raf-1"]')?.dispatchClick()
        await sleep(50)

        ctrl.setHidden(true)
        ctrl.setHidden(false)
        for (let i = 0; i < 6; i += 1) stepRaf(200)

        assert.equal(
          rafQueue.length,
          0,
          'Kanban stage must never leave a persistent requestAnimationFrame loop running'
        )
        assert.equal(
          getScheduledRafCount(),
          0,
          'Kanban stage steady-state updates must maintain 0-rAF'
        )
      } finally {
        ctrl.dispose()
      }
    })
  })

  it('4.3 enforces kanban-stage.css guardrails (0 backdrop-filter, 0 transition: all, 0 SVG filter), index.html link, 5 themes, and a11y media queries', () => {
    assert.ok(
      fs.existsSync(KANBAN_STAGE_CSS_FILE),
      'Missing required stylesheet src/panel/kanban-stage.css'
    )
    const rawKanbanCss = fs.readFileSync(KANBAN_STAGE_CSS_FILE, 'utf8')
    assert.ok(rawKanbanCss.trim().length > 0, 'src/panel/kanban-stage.css must be non-empty')

    const indexHtml = fs.readFileSync(PANEL_INDEX_HTML_FILE, 'utf8')
    const hasKanbanLink =
      /<link\b[^>]*rel=["']stylesheet["'][^>]*href=["'](?:\.\/)?kanban-stage\.css["'][^>]*>/i.test(
        indexHtml
      ) ||
      /<link\b[^>]*href=["'](?:\.\/)?kanban-stage\.css["'][^>]*rel=["']stylesheet["'][^>]*>/i.test(
        indexHtml
      )
    assert.ok(
      hasKanbanLink,
      'src/panel/index.html must link ./kanban-stage.css'
    )

    const cleanCss = stripCssComments(rawKanbanCss)
    assert.equal(
      /(?:-webkit-)?backdrop-filter\s*:/i.test(cleanCss),
      false,
      'CSS Red Line: kanban-stage.css must contain 0 backdrop-filter / -webkit-backdrop-filter declarations'
    )
    assert.equal(
      /\btransition(?:-property)?\s*:\s*[^;{}]*\ball\b/i.test(cleanCss),
      false,
      'CSS Red Line: kanban-stage.css must contain 0 transition: all / transition-property: all declarations'
    )
    assert.equal(
      /\bfilter\s*:\s*url\s*\(|\bfeGaussianBlur\b/i.test(cleanCss),
      false,
      'CSS Red Line: kanban-stage.css must contain 0 SVG filter url() / feGaussianBlur declarations'
    )

    // 5-theme parity: follow, glass-light, glass-dark, terminal, cvd
    assert.match(
      cleanCss,
      /data-bf-theme="follow"/,
      'kanban-stage.css must support follow theme (data-bf-theme="follow")'
    )
    assert.match(
      cleanCss,
      /data-bf-theme="glass-light"/,
      'kanban-stage.css must support glass-light theme'
    )
    assert.match(
      cleanCss,
      /data-bf-theme="glass-dark"/,
      'kanban-stage.css must support glass-dark theme'
    )
    assert.match(
      cleanCss,
      /data-bf-theme="terminal"/,
      'kanban-stage.css must support terminal theme'
    )
    assert.match(
      cleanCss,
      /data-bf-theme="cvd"/,
      'kanban-stage.css must support cvd theme'
    )

    // Accessibility media queries
    assert.match(
      cleanCss,
      /@media\s*\(\s*prefers-reduced-motion\s*:\s*reduce\s*\)/,
      'kanban-stage.css must include @media (prefers-reduced-motion: reduce)'
    )
    assert.match(
      cleanCss,
      /@media\s*\(\s*prefers-reduced-transparency\s*:\s*reduce\s*\)/,
      'kanban-stage.css must include @media (prefers-reduced-transparency: reduce)'
    )

    // Preserve styles.css Liquid Glass budget
    const mainCssClean = stripCssComments(fs.readFileSync(PANEL_STYLES_CSS_FILE, 'utf8'))
    let mainStandardBackdrop = 0
    let mainTotalBackdrop = 0
    for (const match of mainCssClean.matchAll(
      /(?:^|[;\s])(-webkit-)?backdrop-filter\s*:\s*([^;!}]+)/gi
    )) {
      if (match[2].trim().toLowerCase() === 'none') continue
      mainTotalBackdrop += 1
      if (!match[1]) mainStandardBackdrop += 1
    }
    assert.ok(
      mainStandardBackdrop <= 8 && mainTotalBackdrop <= 14,
      `styles.css Liquid Glass budget exceeded: standard=${mainStandardBackdrop}, total=${mainTotalBackdrop}`
    )
  })

  it('4.4 enforces 11-locale parity for all kanban i18n keys and zero hardcoded CJK/English UI copy in kanban-stage.ts', () => {
    assert.equal(SUPPORTED_LOCALES.length, 11)
    const enRecord = MESSAGES.en as unknown as Record<string, unknown>

    for (const key of REQUIRED_KANBAN_I18N_STRING_KEYS) {
      assert.ok(
        Object.prototype.hasOwnProperty.call(enRecord, key),
        `Missing required kanban i18n string key "${key}" in en locale`
      )
    }
    for (const key of REQUIRED_KANBAN_I18N_FN_KEYS) {
      assert.ok(
        Object.prototype.hasOwnProperty.call(enRecord, key),
        `Missing required kanban i18n function key "${key}" in en locale`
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

      for (const key of REQUIRED_KANBAN_I18N_STRING_KEYS) {
        const val = bundle[key]
        assert.equal(typeof val, 'string', `${locale}.${key} must be a string`)
        assert.ok((val as string).trim().length > 0, `${locale}.${key} must be non-empty`)
      }

      const microFn = bundle.kanbanMicroCountsAriaLabel as (
        p: number,
        a: number,
        d: number
      ) => string
      assert.equal(typeof microFn, 'function', `${locale}.kanbanMicroCountsAriaLabel must be a function`)
      const microRendered = microFn(2, 3, 4)
      assert.equal(typeof microRendered, 'string')
      assert.ok(microRendered.trim().length > 0)
      assert.ok(
        microRendered.includes('2') && microRendered.includes('3') && microRendered.includes('4'),
        `${locale}.kanbanMicroCountsAriaLabel(2,3,4) "${microRendered}" must include 2, 3, and 4`
      )

      const truncFn = bundle.kanbanTruncatedMore as (count: number) => string
      assert.equal(typeof truncFn, 'function', `${locale}.kanbanTruncatedMore must be a function`)
      const truncRendered = truncFn(5)
      assert.equal(typeof truncRendered, 'string')
      assert.ok(truncRendered.trim().length > 0)
      assert.ok(
        truncRendered.includes('5'),
        `${locale}.kanbanTruncatedMore(5) "${truncRendered}" must include 5`
      )
    }

    // Zero hardcoded CJK or English UI copy in src/panel/kanban-stage.ts
    assert.ok(fs.existsSync(KANBAN_STAGE_FILE), 'Missing src/panel/kanban-stage.ts')
    const codeOnly = stripJsComments(fs.readFileSync(KANBAN_STAGE_FILE, 'utf8'))
    assert.equal(
      /[\u4e00-\u9fff]/.test(codeOnly),
      false,
      'src/panel/kanban-stage.ts must contain 0 hardcoded CJK UI strings (use msg.* i18n keys)'
    )
    assert.equal(
      /['"](?:No data|no data|No items|No tasks|In Progress|All bots on standby|Standby Roster|Loading\.\.\.|Loading…)['"]/.test(
        codeOnly
      ),
      false,
      'src/panel/kanban-stage.ts must contain 0 hardcoded English UI placeholder/label strings'
    )
  })

  it('4.5 enforces Permissions Red Line: 0 new permissions added to orca-plugin.json', () => {
    const manifest = JSON.parse(fs.readFileSync(MANIFEST_FILE, 'utf8')) as {
      capabilities: Array<{ kind: string }>
    }
    assert.deepEqual(
      manifest.capabilities.map((c) => c.kind),
      [...BASELINE_CAPABILITIES],
      'PR-B must strictly preserve existing 4 capabilities with 0 new permissions'
    )
  })
})
