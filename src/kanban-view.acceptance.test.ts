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
  'kanbanAllStandbyTitle',
  // V1 Swiss Catalog Index required string keys
  'kanbanAllActiveLabel',
  'kanbanTabAll',
  'kanbanFilterPlaceholder',
  'kanbanSidebarToggleTooltip',
  'kanbanDoneCollapse',
  'kanbanDoneEarlierDivider',
  'kanbanLoadEarlierBtn',
  'kanbanScheduleWebhook',
  'kanbanScheduleFallback',
  'kanbanUrgentSectionTitle',
  'kanbanNoFilterMatches'
] as const

const REQUIRED_KANBAN_I18N_FN_KEYS = [
  'kanbanMicroCountsAriaLabel',
  'kanbanTruncatedMore',
  // V1 Swiss Catalog Index required function keys (all primitive args, safe for i18n.test.ts)
  'kanbanIdleMenuBtn',
  'kanbanActiveExpandMore',
  'kanbanDoneViewAll',
  'kanbanDoneUnreadBadge',
  'kanbanScheduleDaily',
  'kanbanScheduleEveryMinutes',
  'kanbanScheduleWeekdays'
] as const

// ============================================================================
// Locked Item 1051 V1 Swiss Index Contract Types & Dynamic Loader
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

type FormatKanbanScheduleLabelFn = (
  kind: string,
  rawLabel: string,
  msg: UiMessages
) => string

interface KanbanStageModuleExports {
  KANBAN_WIDE_BREAKPOINT_PX: number
  KANBAN_MEDIUM_BREAKPOINT_PX: number
  KANBAN_DONE_HISTORY_LIMIT: number
  resolveKanbanLayoutMode: (width: number) => KanbanLayoutMode
  formatKanbanScheduleLabel?: FormatKanbanScheduleLabelFn
  KanbanStageController: KanbanStageControllerCtor
}

function requireExport<T>(mod: Record<string, unknown>, name: string, filePath: string): T {
  assert.ok(
    Object.prototype.hasOwnProperty.call(mod, name) && mod[name] !== undefined,
    `Missing required export "${name}" in ${filePath}`
  )
  return mod[name] as T
}

function requireMsgString(msg: UiMessages, key: string): string {
  const rec = msg as unknown as Record<string, unknown>
  assert.equal(
    typeof rec[key],
    'string',
    `Missing required i18n string key "${key}" on UiMessages`
  )
  const value = rec[key] as string
  assert.ok(value.trim().length > 0, `i18n string key "${key}" must be non-empty`)
  return value
}

function requireMsgFn<T extends (...args: never[]) => string>(msg: UiMessages, key: string): T {
  const rec = msg as unknown as Record<string, unknown>
  assert.equal(
    typeof rec[key],
    'function',
    `Missing required i18n function key "${key}" on UiMessages`
  )
  return rec[key] as T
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
    formatKanbanScheduleLabel:
      typeof mod.formatKanbanScheduleLabel === 'function'
        ? (mod.formatKanbanScheduleLabel as FormatKanbanScheduleLabelFn)
        : undefined,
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
    branch: overrides.branch ?? 'feat/kanban-swiss-index',
    agent: overrides.agent ?? 'codex',
    state: overrides.state ?? 'working',
    taskTitle: overrides.taskTitle ?? 'Render Swiss catalog rows',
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
    scheduleLabel: overrides.scheduleLabel ?? '0 9 * * *',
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

/**
 * Deterministic 21-bot fleet fixture (9 active + 12 idle including idle "sipx agent"),
 * intentionally scrambled so idle and normal bots precede error and needs_you bots.
 */
function make21BotFleet(): {
  group: FleetGroup
  bots: FleetBotNode[]
  botsData: Record<string, FleetKanbanBotData>
  recentCompletions: FleetRecentCompletion[]
  urgentIds: readonly string[]
  activeIds: readonly string[]
  idleIds: readonly string[]
} {
  const group = makeGroup({ id: 'grp-radar-21', name: 'Fleet 21', order: 1 })

  const idleBots: FleetBotNode[] = [
    makeBot({ id: 'bot-idle-01', name: 'Archive Clerk', groupId: group.id, state: 'idle' }),
    makeBot({ id: 'bot-sipx-agent', name: 'sipx agent', groupId: group.id, state: 'idle' }),
    makeBot({ id: 'bot-idle-03', name: 'Billing Auditor', groupId: group.id, state: 'idle' }),
    makeBot({ id: 'bot-idle-04', name: 'Cache Sweeper', groupId: group.id, state: 'idle' }),
    makeBot({ id: 'bot-idle-05', name: 'Docs Linter', groupId: group.id, state: 'idle' }),
    makeBot({ id: 'bot-idle-06', name: 'Edge Probe', groupId: group.id, state: 'idle' }),
    makeBot({ id: 'bot-idle-07', name: 'Font Packer', groupId: group.id, state: 'idle' }),
    makeBot({ id: 'bot-idle-08', name: 'Geo Indexer', groupId: group.id, state: 'idle' }),
    makeBot({ id: 'bot-idle-09', name: 'Health Ping', groupId: group.id, state: 'idle' }),
    makeBot({ id: 'bot-idle-10', name: 'Image Sizer', groupId: group.id, state: 'idle' }),
    makeBot({ id: 'bot-idle-11', name: 'Log Rotator', groupId: group.id, state: 'idle' }),
    makeBot({ id: 'bot-idle-12', name: 'Quota Guard', groupId: group.id, state: 'idle' })
  ]

  const activeJustFinished = makeBot({
    id: 'bot-act-done',
    name: 'Release Finisher',
    groupId: group.id,
    state: 'just_finished',
    justFinishedAt: BASE_NOW - 8_000
  })
  const activePlanned = makeBot({
    id: 'bot-act-plan',
    name: 'Backlog Planner',
    groupId: group.id,
    state: 'planned',
    plannedCount: 1
  })
  const activeWaiting = makeBot({
    id: 'bot-act-wait',
    name: 'Vendor Waiter',
    groupId: group.id,
    state: 'waiting',
    waitingCount: 1
  })
  const activeRun1 = makeBot({
    id: 'bot-act-run-1',
    name: 'API Builder',
    groupId: group.id,
    state: 'running',
    inProgressCount: 1
  })
  const activeRun2 = makeBot({
    id: 'bot-act-run-2',
    name: 'UI Polisher',
    groupId: group.id,
    state: 'running',
    inProgressCount: 1
  })
  const activeRun3 = makeBot({
    id: 'bot-act-run-3',
    name: 'Schema Runner',
    groupId: group.id,
    state: 'running',
    inProgressCount: 1
  })
  const urgentError = makeBot({
    id: 'bot-urg-err',
    name: 'CI Watchdog',
    groupId: group.id,
    state: 'error',
    workers: [
      makeWorker({
        id: 'wk-urg-err',
        state: 'failed',
        taskTitle: 'Arm64 linker fault'
      })
    ]
  })
  const urgentNeedsYou1 = makeBot({
    id: 'bot-urg-ny-1',
    name: 'Deploy Gate',
    groupId: group.id,
    state: 'needs_you',
    needsYouCount: 1
  })
  const urgentNeedsYou2 = makeBot({
    id: 'bot-urg-ny-2',
    name: 'Security Signoff',
    groupId: group.id,
    state: 'running_needs_you',
    needsYouCount: 1,
    inProgressCount: 1
  })

  // Scrambled order: idle bots and normal active bots come BEFORE urgent bots
  const bots: FleetBotNode[] = [
    ...idleBots.slice(0, 6),
    activeJustFinished,
    activePlanned,
    activeWaiting,
    ...idleBots.slice(6),
    activeRun1,
    activeRun2,
    activeRun3,
    urgentError,
    urgentNeedsYou1,
    urgentNeedsYou2
  ]

  const botsData: Record<string, FleetKanbanBotData> = {}
  for (const b of bots) {
    botsData[b.id] = makeKanbanBotData(b.id)
  }
  botsData['bot-act-plan'] = makeKanbanBotData('bot-act-plan', {
    plannedItems: [makeKanbanItem({ uid: 'r21-plan-1', status: 'planned', title: 'Draft Q4 roadmap' })]
  })
  botsData['bot-act-wait'] = makeKanbanBotData('bot-act-wait', {
    waitingItems: [
      makeKanbanItem({
        uid: 'r21-wait-1',
        status: 'waiting',
        title: 'Await OAuth vendor ticket',
        waitText: 'Vendor SLA reply'
      })
    ]
  })
  botsData['bot-act-run-1'] = makeKanbanBotData('bot-act-run-1', {
    inProgressItems: [
      makeKanbanItem({ uid: 'r21-run-1', status: 'in_progress', title: 'Compile gRPC gateway' })
    ]
  })
  botsData['bot-act-run-2'] = makeKanbanBotData('bot-act-run-2', {
    inProgressItems: [
      makeKanbanItem({ uid: 'r21-run-2', status: 'in_progress', title: 'Tune Swiss index spacing' })
    ]
  })
  botsData['bot-act-run-3'] = makeKanbanBotData('bot-act-run-3', {
    inProgressItems: [
      makeKanbanItem({ uid: 'r21-run-3', status: 'in_progress', title: 'Backfill ledger index' })
    ]
  })
  botsData['bot-urg-ny-1'] = makeKanbanBotData('bot-urg-ny-1', {
    needsYouItems: [
      makeKanbanItem({
        uid: 'r21-ny-1',
        status: 'needs_you',
        title: 'Approve canary cutover',
        question: 'Promote build #842 to 50% traffic?'
      })
    ]
  })
  botsData['bot-urg-ny-2'] = makeKanbanBotData('bot-urg-ny-2', {
    needsYouItems: [
      makeKanbanItem({
        uid: 'r21-ny-2',
        status: 'needs_you',
        title: 'Review IAM token rotation',
        question: 'Confirm key rotation window?'
      })
    ],
    inProgressItems: [
      makeKanbanItem({ uid: 'r21-ny-run', status: 'in_progress', title: 'Audit KMS policies' })
    ]
  })

  const recentCompletions: FleetRecentCompletion[] = [
    makeRecentCompletion({
      id: 'r21-comp-1',
      botId: 'bot-act-done',
      botName: 'Release Finisher',
      summary: 'Published v0.11.0 checksums',
      readAt: null
    })
  ]

  return {
    group,
    bots,
    botsData,
    recentCompletions,
    urgentIds: ['bot-urg-ny-1', 'bot-urg-ny-2', 'bot-urg-err'],
    activeIds: [
      'bot-urg-ny-1',
      'bot-urg-ny-2',
      'bot-urg-err',
      'bot-act-run-1',
      'bot-act-run-2',
      'bot-act-run-3',
      'bot-act-wait',
      'bot-act-plan',
      'bot-act-done'
    ],
    idleIds: idleBots.map((b) => b.id)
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
  dispatchInput(
    nextValue: string,
    docListeners?: Map<string, Array<(ev: unknown) => void>>
  ): void {
    this.value = nextValue
    this.dispatchEventWithBubble('input', {}, docListeners)
  }
  dispatchKeyDown(
    key: string,
    docListeners?: Map<string, Array<(ev: unknown) => void>>
  ): void {
    this.dispatchEventWithBubble('keydown', { key }, docListeners)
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

class FakeInputElement extends FakeElement {
  constructor() {
    super('input')
  }
}

function createFakeElement(tag: string): FakeElement {
  const lower = tag.toLowerCase()
  if (lower === 'canvas') return new FakeCanvasElement()
  if (lower === 'input') return new FakeInputElement()
  return new FakeElement(tag)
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

  let width = options.width ?? 820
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
  g.HTMLInputElement = FakeInputElement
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
    inputEl: g.HTMLInputElement,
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
  g.HTMLInputElement = FakeInputElement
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
    innerWidth: 820,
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
    g.HTMLInputElement = prev.inputEl
    g.IntersectionObserver = prev.io
    g.getComputedStyle = prev.gcs
  }
}

// ============================================================================
// Group 1: 4-View Contract, Topbar Red Line, Organize Mode & Origin Focus
// ============================================================================

describe('Group 1: 4-View Contract, Topbar Red Line, Organize Mode & Origin Focus', () => {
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
    assert.deepEqual([...modes], ['deck', 'office', 'gantry', 'kanban', 'state'])
    assert.equal(validate('deck'), 'deck')
    assert.equal(validate('office'), 'office')
    assert.equal(validate('gantry'), 'gantry')
    assert.equal(validate('kanban'), 'kanban')

    for (const raw of ['board', '', 'KANBAN', ' kanban ', null, undefined, 123, {}, [], true]) {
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

      assert.equal(topbarRight!.children.length, 3, '.bf-topbar-right must strictly have 3 buttons')
      assert.equal(toggleBtn!.textContent.trim(), '', 'ViewToggle button must remain icon-only')
      assert.equal(searchBtn!.textContent.trim(), '', 'Search button must remain icon-only')
      assert.equal(moreBtn!.textContent.trim(), '⋯', 'More button must remain single-glyph ⋯ icon')
      assert.equal(
        topbar!.querySelectorAll('[role="tablist"], [role="radiogroup"], [role="tab"], [role="radio"]')
          .length,
        0,
        'Topbar must contain 0 tablist/radiogroup/tab/radio elements'
      )

      const expectedCycle: Array<KanbanExtendedViewMode | 'state'> = [
        'office',
        'gantry',
        'kanban',
        'state',
        'deck'
      ]
      for (const expectedNext of expectedCycle) {
        harness.requests.length = 0
        harness.root.querySelector('[data-view-mode-toggle="1"]')?.dispatchClick(harness.docListeners)
        await sleep(15)
        const opt = harness.root.querySelector(`[data-view-mode-option="${expectedNext}"]`)
        assert.ok(opt, `Expected 5-view quick-pick option for "${expectedNext}"`)
        opt!.dispatchClick(harness.docListeners)
        await sleep(25)
        assert.equal(
          harness.requests.some(
            (r) =>
              r.method === 'fleet.setViewMode' &&
              (r.input as { viewMode?: string })?.viewMode === expectedNext
          ),
          true,
          `Expected 5-view quick-pick selection to switch to "${expectedNext}"`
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
      assert.equal(allViewRadios.length, 5, 'More menu must render strictly 5 view mode radios')

      const kanbanRadio = popover!.querySelector('[data-view-mode-option="kanban"]')
      assert.ok(kanbanRadio, 'More menu must include [data-view-mode-option="kanban"]')
      assert.equal(kanbanRadio!.getAttribute('role'), 'menuitemradio')
      assert.equal(kanbanRadio!.getAttribute('aria-checked'), 'false')

      harness.requests.length = 0
      kanbanRadio!.dispatchClick(harness.docListeners)
      await sleep(25)
      assert.equal(
        harness.requests.some(
          (r) =>
            r.method === 'fleet.setViewMode' &&
            (r.input as { viewMode?: string })?.viewMode === 'kanban'
        ),
        true
      )

      harness.root.querySelector('[data-more-menu="1"]')?.dispatchClick(harness.docListeners)
      assert.equal(
        harness.root.querySelector('[data-view-mode-option="kanban"]')?.getAttribute('aria-checked'),
        'true'
      )
      assert.equal(
        harness.root.querySelector('[data-view-mode-option="deck"]')?.getAttribute('aria-checked'),
        'false'
      )
    } finally {
      harness.cleanup()
    }
  })

  it('1.5 hides stageHost and calls setHidden(true) when entering Organize Mode from kanban, then restores V1 Swiss index on exit', async () => {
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
      width: 820,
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
        stageHost!.querySelector('[data-kanban-index="1"]'),
        'V1 Swiss index [data-kanban-index="1"] must mount inside stageHost'
      )

      // Enter Organize Mode
      harness.root.querySelector('[data-more-menu="1"]')?.dispatchClick(harness.docListeners)
      harness.root.querySelector('[data-more-organize="1"]')?.dispatchClick(harness.docListeners)
      assert.equal(harness.root.classList.contains('is-organize'), true)
      assert.equal(stageHost!.hidden, true, 'Organize Mode must hide stageHost')
      assert.equal(deckHost!.hidden, false, 'Organize Mode must reveal deckHost')

      // Patches while in Organize Mode must NOT trigger fleet.kanbanData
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

      // Exit Organize Mode -> restores kanban V1 Swiss index
      harness.root.querySelector('.bf-btn-done')?.dispatchClick(harness.docListeners)
      assert.equal(harness.root.classList.contains('is-organize'), false)
      assert.equal(stageHost!.hidden, false)
      assert.equal(deckHost!.hidden, true)
      assert.ok(
        stageHost!.querySelector('[data-kanban-index="1"]'),
        'Exiting Organize Mode must restore V1 Swiss index [data-kanban-index="1"]'
      )
    } finally {
      harness.cleanup()
    }
  })

  it('1.6 resolves findOriginCardElement(botId) via [data-stage-bot-id] in wide sidebar AND medium/narrow strip & idle selection', async () => {
    const grp = makeGroup({ id: 'grp-origin', name: 'Origin Team', order: 1 })
    const activeBot = makeBot({
      id: 'bot-origin-active',
      name: 'Origin Active',
      groupId: grp.id,
      state: 'running',
      inProgressCount: 1,
      runningWorkerCount: 1,
      workers: [makeWorker({ id: 'wk-origin-1', taskTitle: 'Verify FLIP origin' })]
    })
    const idleBot = makeBot({
      id: 'bot-origin-idle',
      name: 'sipx agent',
      groupId: grp.id,
      state: 'idle'
    })

    const harness = await mountBotFleetApp({
      snapshot: makeSnapshot({
        groups: [grp],
        bots: [activeBot, idleBot],
        viewMode: 'kanban',
        seq: 2
      }),
      width: 820,
      reducedMotion: true,
      openChatsTotalByBotId: { 'bot-origin-active': 3, 'bot-origin-idle': 1 },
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
            'bot-origin-idle': makeKanbanBotData('bot-origin-idle')
          }
        })
    })

    try {
      const stageHost = harness.root.querySelector('[data-fleet-slot="stage"]')!
      const deckHost = harness.root.querySelector('[data-fleet-slot="deck"]')!
      const g = globalThis as Record<string, unknown>

      const sidebarReady = await waitForCondition(
        () =>
          stageHost.querySelector('[data-kanban-sidebar="1"]') !== null &&
          stageHost.querySelector('[data-kanban-bot-nav="bot-origin-active"]') !== null,
        450
      )
      assert.equal(sidebarReady, true, 'Wide mode (>=740px) must render left sidebar radar')

      // 1. Wide mode: select active bot -> open detail via [❐ N] -> close -> focus restores inside stageHost
      stageHost
        .querySelector('[data-kanban-bot-nav="bot-origin-active"]')!
        .dispatchClick(harness.docListeners)
      assert.ok(
        stageHost.querySelector('[data-stage-bot-id="bot-origin-active"]'),
        'Wide mode must expose [data-stage-bot-id="bot-origin-active"]'
      )
      const chatsBtnWide = stageHost.querySelector('[data-kanban-chats-btn="bot-origin-active"]')
      assert.ok(chatsBtnWide, 'Single-bot header must expose [data-kanban-chats-btn="bot-origin-active"]')
      chatsBtnWide!.dispatchClick(harness.docListeners)
      await sleep(30)
      assert.equal(harness.root.querySelectorAll('[role="tab"]').length, 2)

      harness.root.querySelector('.bf-detail-flip-btn')?.dispatchClick(harness.docListeners)
      await sleep(240)
      const focusedWide = g.__fakeActiveElement as FakeElement | null
      assert.ok(focusedWide, 'Closing drawer in wide mode must restore focus')
      assert.equal(stageHost.contains(focusedWide), true)
      assert.equal(deckHost.contains(focusedWide), false)
      assert.equal(
        focusedWide!.getAttribute('data-stage-bot-id') === 'bot-origin-active' ||
          focusedWide!.closest('[data-stage-bot-id="bot-origin-active"]') !== null,
        true,
        'Focus must restore to [data-stage-bot-id="bot-origin-active"] inside stageHost'
      )

      // 2. Medium mode (560px): select idle bot via [待機 N ▾] -> open detail via [❐ N] -> close -> focus restores
      harness.setWidth(560)
      await sleep(30)
      assert.ok(
        stageHost.querySelector('[data-kanban-bot-strip="1"]'),
        'Medium mode (560px) must render sticky top bot strip'
      )
      const idleMenuBtn = stageHost.querySelector('[data-kanban-idle-menu-btn="1"]')
      assert.ok(idleMenuBtn, 'Medium mode must render [data-kanban-idle-menu-btn="1"]')
      idleMenuBtn!.dispatchClick(harness.docListeners)

      const idleOption = stageHost.querySelector(
        '[data-kanban-idle-menu="1"] [data-kanban-bot-nav="bot-origin-idle"]'
      )
      assert.ok(idleOption, 'Idle dropdown must list idle bot [data-kanban-bot-nav="bot-origin-idle"]')
      idleOption!.dispatchClick(harness.docListeners)

      assert.ok(
        stageHost.querySelector('[data-stage-bot-id="bot-origin-idle"]'),
        'Selected idle bot in medium mode must keep [data-stage-bot-id="bot-origin-idle"] in DOM for FLIP origin'
      )
      const idleChatsBtn = stageHost.querySelector('[data-kanban-chats-btn="bot-origin-idle"]')
      assert.ok(idleChatsBtn, 'Selected idle bot header must expose [data-kanban-chats-btn="bot-origin-idle"]')
      idleChatsBtn!.dispatchClick(harness.docListeners)
      await sleep(30)

      harness.root.querySelector('.bf-detail-flip-btn')?.dispatchClick(harness.docListeners)
      await sleep(240)
      const focusedMediumIdle = g.__fakeActiveElement as FakeElement | null
      assert.ok(focusedMediumIdle, 'Closing drawer from selected idle bot in medium mode must restore focus')
      assert.equal(stageHost.contains(focusedMediumIdle), true)
      assert.equal(deckHost.contains(focusedMediumIdle), false)
      assert.equal(
        focusedMediumIdle!.getAttribute('data-stage-bot-id') === 'bot-origin-idle' ||
          focusedMediumIdle!.closest('[data-stage-bot-id="bot-origin-idle"]') !== null,
        true,
        'Focus must restore to [data-stage-bot-id="bot-origin-idle"] inside stageHost'
      )

      // 3. Narrow mode (390px): active bot chip keeps [data-stage-bot-id="bot-origin-active"]
      harness.setWidth(390)
      await sleep(30)
      assert.ok(
        stageHost.querySelector('[data-kanban-bot-strip="1"] [data-stage-bot-id="bot-origin-active"]'),
        'Narrow mode (390px) active bot chip must expose [data-stage-bot-id="bot-origin-active"]'
      )
    } finally {
      harness.cleanup()
    }
  })
})

// ============================================================================
// Group 2: Module A — 21-Bot Radar, Breakpoints, Default 'all' & Anti-Swimlane
// ============================================================================

describe('Group 2: Module A — 21-Bot Radar, Breakpoints (>=740/520), Default "all" & Anti-Swimlane', () => {
  it('2.1 enforces 740px/520px breakpoints, wide [◧] 48px sidebar toggle, and medium/narrow sticky chip strip + [待機 N ▾] idle menu', async () => {
    const mod = await loadKanbanStageModule()

    // Pure breakpoint contract
    assert.equal(mod.KANBAN_WIDE_BREAKPOINT_PX, 740, 'V1 wide breakpoint must be 740px')
    assert.equal(mod.KANBAN_MEDIUM_BREAKPOINT_PX, 520, 'V1 medium breakpoint must be 520px')
    assert.equal(mod.resolveKanbanLayoutMode(960), 'wide')
    assert.equal(mod.resolveKanbanLayoutMode(740), 'wide')
    assert.equal(mod.resolveKanbanLayoutMode(739), 'medium')
    assert.equal(mod.resolveKanbanLayoutMode(520), 'medium')
    assert.equal(mod.resolveKanbanLayoutMode(519), 'narrow')
    assert.equal(mod.resolveKanbanLayoutMode(320), 'narrow')

    await withIsolatedKanbanDom({ hidden: false, reducedMotion: true }, async ({ host }) => {
      const fleet = make21BotFleet()
      const ctrl = new mod.KanbanStageController(host as unknown as HTMLElement, {
        populateAvatarSlot: () => {},
        getOpenChatsCount: () => null,
        fetchKanbanData: async () =>
          makeKanbanDataResponse({ seq: 201, bots: fleet.botsData }),
        fetchBotDoneHistory: async () => ({ ok: true, botId: '', items: [], nextCursor: null }),
        onFocusBot: () => {},
        onOpenBotDetail: () => {},
        prefersReducedMotion: () => true
      })

      try {
        // 1. Wide (740px boundary): shows left sidebar + [◧] collapse/expand toggle
        ctrl.update({
          groups: [fleet.group],
          bots: fleet.bots,
          recentCompletions: fleet.recentCompletions,
          seq: 201,
          width: 740,
          locale: 'zh-TW',
          msg: getMessages('zh-TW')
        })
        await waitForCondition(() => host.textContent.includes('Approve canary cutover'), 450)

        const stage = host.querySelector('[data-kanban-stage="1"]')!
        assert.equal(stage.getAttribute('data-kanban-layout'), 'wide')

        const sidebar = stage.querySelector('[data-kanban-sidebar="1"]')
        assert.ok(sidebar && !sidebar.hidden, 'Wide (>=740px) must render visible [data-kanban-sidebar="1"]')
        assert.notEqual(sidebar!.getAttribute('data-kanban-sidebar-collapsed'), '1')

        const toggleBtn = sidebar!.querySelector('[data-kanban-sidebar-toggle="1"]')
        assert.ok(toggleBtn, 'Wide sidebar must provide [◧] toggle [data-kanban-sidebar-toggle="1"]')
        assert.equal(toggleBtn!.getAttribute('aria-expanded'), 'true')

        // Click [◧] -> collapses to 48px avatar strip
        toggleBtn!.dispatchClick()
        assert.equal(
          stage.querySelector('[data-kanban-sidebar="1"]')?.getAttribute('data-kanban-sidebar-collapsed'),
          '1',
          'Clicking [◧] must set data-kanban-sidebar-collapsed="1"'
        )
        assert.equal(
          stage.querySelector('[data-kanban-sidebar-toggle="1"]')?.getAttribute('aria-expanded'),
          'false'
        )

        // Click [◧] again -> restores expanded sidebar
        stage.querySelector('[data-kanban-sidebar-toggle="1"]')!.dispatchClick()
        assert.equal(
          stage.querySelector('[data-kanban-sidebar="1"]')?.getAttribute('data-kanban-sidebar-collapsed'),
          '0',
          'Second [◧] click must expand sidebar back to data-kanban-sidebar-collapsed="0"'
        )
        assert.equal(
          stage.querySelector('[data-kanban-sidebar-toggle="1"]')?.getAttribute('aria-expanded'),
          'true'
        )

        // 2. Medium (739px boundary): collapses left sidebar into sticky active bot strip + [待機 12 ▾]
        ctrl.update({
          groups: [fleet.group],
          bots: fleet.bots,
          recentCompletions: fleet.recentCompletions,
          seq: 201,
          width: 739,
          locale: 'zh-TW',
          msg: getMessages('zh-TW')
        })
        assert.equal(stage.getAttribute('data-kanban-layout'), 'medium')

        const sidebarInMedium = stage.querySelector('[data-kanban-sidebar="1"]')
        assert.equal(
          sidebarInMedium === null || sidebarInMedium.hidden,
          true,
          'Medium (739px) must hide/remove wide sidebar'
        )
        const stripMedium = stage.querySelector('[data-kanban-bot-strip="1"]')
        assert.ok(stripMedium && !stripMedium.hidden, 'Medium (739px) must render [data-kanban-bot-strip="1"]')

        const idleBtnMedium = stripMedium!.querySelector('[data-kanban-idle-menu-btn="1"]')
        assert.ok(idleBtnMedium, 'Medium strip must render [待機 12 ▾] button [data-kanban-idle-menu-btn="1"]')
        assert.ok(
          idleBtnMedium!.textContent.includes('12'),
          `Idle dropdown button must include idle count 12, got "${idleBtnMedium!.textContent}"`
        )

        // Open idle menu -> lists all 12 idle bots including sipx agent -> click sipx agent switches view
        idleBtnMedium!.dispatchClick()
        const idleMenu = stage.querySelector('[data-kanban-idle-menu="1"]')
        assert.ok(idleMenu && !idleMenu.hidden, 'Clicking [待機 12 ▾] must open [data-kanban-idle-menu="1"]')
        const idleMenuItems = idleMenu!.querySelectorAll('[data-kanban-bot-nav]')
        assert.equal(idleMenuItems.length, 12, 'Idle dropdown must list all 12 idle bots')

        const sipxItem = idleMenu!.querySelector('[data-kanban-bot-nav="bot-sipx-agent"]')
        assert.ok(sipxItem, 'Idle dropdown must contain idle "sipx agent"')
        sipxItem!.dispatchClick()
        assert.equal(
          stage.getAttribute('data-kanban-selected-bot'),
          'bot-sipx-agent',
          'Clicking idle bot in dropdown must immediately switch to that single bot'
        )

        // 3. Narrow (320px boundary): retains sticky bot strip + idle menu trigger
        ctrl.update({
          groups: [fleet.group],
          bots: fleet.bots,
          recentCompletions: fleet.recentCompletions,
          seq: 201,
          width: 320,
          locale: 'zh-TW',
          msg: getMessages('zh-TW')
        })
        assert.equal(stage.getAttribute('data-kanban-layout'), 'narrow')
        assert.ok(
          stage.querySelector('[data-kanban-bot-strip="1"]'),
          'Narrow (320px) must render sticky bot chip strip'
        )
        assert.ok(
          stage.querySelector('[data-kanban-idle-menu-btn="1"]'),
          'Narrow (320px) must render [待機 12 ▾] idle trigger'
        )
      } finally {
        ctrl.dispose()
      }
    })
  })

  it('2.2 defaults to "all" unified Swiss index (0 swimlanes, 0 3-col headers, 0 single-bot actions) and switches via clickable row bot micro-badge', async () => {
    const mod = await loadKanbanStageModule()

    await withIsolatedKanbanDom({ hidden: false, reducedMotion: true }, async ({ host }) => {
      const fleet = make21BotFleet()
      const focusedBots: string[] = []
      const openedDetails: string[] = []

      const ctrl = new mod.KanbanStageController(host as unknown as HTMLElement, {
        populateAvatarSlot: () => {},
        getOpenChatsCount: () => 2,
        fetchKanbanData: async () =>
          makeKanbanDataResponse({ seq: 202, bots: fleet.botsData }),
        fetchBotDoneHistory: async () => ({ ok: true, botId: '', items: [], nextCursor: null }),
        onFocusBot: (b) => focusedBots.push(b.id),
        onOpenBotDetail: (b) => openedDetails.push(b.id),
        prefersReducedMotion: () => true
      })

      try {
        ctrl.update({
          groups: [fleet.group],
          bots: fleet.bots,
          recentCompletions: fleet.recentCompletions,
          seq: 202,
          width: 820,
          locale: 'zh-TW',
          msg: getMessages('zh-TW')
        })
        await waitForCondition(() => host.textContent.includes('Compile gRPC gateway'), 450)

        const stage = host.querySelector('[data-kanban-stage="1"]')!
        assert.equal(
          stage.getAttribute('data-kanban-selected-bot'),
          'all',
          'Kanban must default to "all" ("全部活躍") overview selection'
        )
        const allNav = stage.querySelector('[data-kanban-bot-nav="all"]')
        assert.ok(allNav, 'Left sidebar must render [data-kanban-bot-nav="all"]')
        assert.equal(allNav!.getAttribute('aria-pressed'), 'true')
        assert.equal(allNav!.getAttribute('data-active'), '1')

        // Single unified Swiss catalog index list
        assert.equal(
          stage.querySelectorAll('[data-kanban-index="1"]').length,
          1,
          'Right pane must render strictly 1 unified Swiss catalog index [data-kanban-index="1"]'
        )

        // Anti-swimlane & anti-3-col red lines
        assert.equal(
          stage.querySelectorAll('[data-kanban-lane]').length,
          0,
          'Anti-Swimlane Red Line: must render 0 [data-kanban-lane] swimlanes'
        )
        assert.equal(
          stage.querySelectorAll('[data-kanban-col]').length,
          0,
          'Anti-3-Column Red Line: must render 0 [data-kanban-col] repeated 3-column headers'
        )
        assert.equal(
          stage.querySelectorAll('[data-kanban-empty-mask]').length,
          0,
          'Anti-Empty-Rail Red Line: must render 0 [data-kanban-empty-mask] grids'
        )

        // Negative red line: NO single-bot [+] or [❐ N] in 'all' mode
        assert.equal(
          stage.querySelectorAll('[data-kanban-add-btn]').length,
          0,
          'Overview "all" mode must NOT render single-bot [+] button'
        )
        assert.equal(
          stage.querySelectorAll('[data-kanban-chats-btn]').length,
          0,
          'Overview "all" mode must NOT render single-bot [❐ N] button'
        )

        // V2 3-track Swiss catalog: active rows render passive [data-kanban-initiator] (bubbles to detail),
        // while clicking left sidebar [data-kanban-bot-nav="bot-act-run-1"] 1-click switches to that single bot
        const rowInitiator = stage.querySelector('[data-kanban-initiator="bot-act-run-1"]')
        assert.ok(
          rowInitiator,
          'Rows in "all" overview must expose passive initiator column [data-kanban-initiator="bot-act-run-1"]'
        )
        rowInitiator!.dispatchClick()
        assert.equal(
          openedDetails.length,
          1,
          'Clicking passive initiator column must bubble to open parent task detail'
        )
        assert.equal(openedDetails[0], 'bot-act-run-1')
        assert.equal(focusedBots.length, 0, 'Clicking initiator column must NOT call onFocusBot')

        const navBtn = stage.querySelector('[data-kanban-bot-nav="bot-act-run-1"]')
        assert.ok(navBtn, 'Left radar must expose [data-kanban-bot-nav="bot-act-run-1"]')
        navBtn!.dispatchClick()
        assert.equal(
          stage.getAttribute('data-kanban-selected-bot'),
          'bot-act-run-1',
          'Clicking left radar bot button must 1-click switch to that single bot'
        )
      } finally {
        ctrl.dispose()
      }
    })
  })

  it('2.3 sorts 21-bot radar (urgent -> active -> idle), 1-click switches active or idle sipx agent, and wires single-bot [+] (0 write RPCs) & [❐ N]', async () => {
    const fleet = make21BotFleet()

    const harness = await mountBotFleetApp({
      snapshot: makeSnapshot({
        groups: [fleet.group],
        bots: fleet.bots,
        recentCompletions: fleet.recentCompletions,
        viewMode: 'kanban',
        seq: 203
      }),
      width: 860,
      openChatsTotalByBotId: { 'bot-sipx-agent': 2, 'bot-act-run-1': 4 },
      kanbanDataHandler: () =>
        makeKanbanDataResponse({ seq: 203, bots: fleet.botsData })
    })

    try {
      const stageHost = harness.root.querySelector('[data-fleet-slot="stage"]')!
      const ready = await waitForCondition(
        () => stageHost.querySelector('[data-kanban-sidebar="1"]') !== null,
        450
      )
      assert.equal(ready, true, 'Expected 21-bot sidebar radar in wide kanban view')

      const sidebar = stageHost.querySelector('[data-kanban-sidebar="1"]')!
      const botNavItems = sidebar
        .querySelectorAll('[data-kanban-bot-nav]')
        .filter((el) => el.getAttribute('data-kanban-bot-nav') !== 'all')
      const orderedIds = botNavItems.map((el) => el.getAttribute('data-kanban-bot-nav')!)

      assert.equal(orderedIds.length, 21, `Expected all 21 bots in sidebar radar, got ${orderedIds.length}`)

      // Urgent bots (needs_you / error) occupy the first 3 positions
      assert.deepEqual(
        new Set(orderedIds.slice(0, 3)),
        new Set(fleet.urgentIds),
        `Top 3 radar entries must be needs_you/error bots, got ${JSON.stringify(orderedIds.slice(0, 3))}`
      )

      // All 9 active bots precede all 12 idle bots
      assert.deepEqual(
        new Set(orderedIds.slice(0, 9)),
        new Set(fleet.activeIds),
        `First 9 radar entries must be active bots, got ${JSON.stringify(orderedIds.slice(0, 9))}`
      )
      assert.deepEqual(
        new Set(orderedIds.slice(9, 21)),
        new Set(fleet.idleIds),
        `Last 12 radar entries must be idle bots, got ${JSON.stringify(orderedIds.slice(9, 21))}`
      )

      // 1-click switch to idle "sipx agent"
      const sipxNav = sidebar.querySelector('[data-kanban-bot-nav="bot-sipx-agent"]')
      assert.ok(sipxNav, 'Expected idle "sipx agent" entry in 21-bot radar')
      sipxNav!.dispatchClick(harness.docListeners)

      const stage = stageHost.querySelector('[data-kanban-stage="1"]')!
      assert.equal(stage.getAttribute('data-kanban-selected-bot'), 'bot-sipx-agent')

      // Single-bot header [+] strictly calls fleet.focusBot (0 write RPCs, no detail drawer)
      harness.requests.length = 0
      const addBtn = stage.querySelector('[data-kanban-add-btn="bot-sipx-agent"]')
      assert.ok(addBtn, 'Single-bot view must expose [+] button [data-kanban-add-btn="bot-sipx-agent"]')
      addBtn!.dispatchClick(harness.docListeners)
      await sleep(25)

      assert.equal(
        harness.requests.some(
          (r) =>
            r.method === 'fleet.focusBot' &&
            (r.input as { botId?: string })?.botId === 'bot-sipx-agent'
        ),
        true,
        'Clicking [+] in single-bot header must call fleet.focusBot for sipx agent'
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
        `Clicking [+] must issue 0 write/create/mutate RPCs, got ${JSON.stringify(forbiddenWriteCalls)}`
      )
      assert.equal(
        harness.root.querySelector('.bf-detail-overlay.is-open'),
        null,
        'Clicking [+] must NOT open CardDetailController'
      )

      // Single-bot header [❐ N] opens CardDetailController (0 focusBot calls)
      harness.requests.length = 0
      const chatsBtn = stage.querySelector('[data-kanban-chats-btn="bot-sipx-agent"]')
      assert.ok(chatsBtn, 'Single-bot view must expose [❐ N] button [data-kanban-chats-btn="bot-sipx-agent"]')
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
})

// ============================================================================
// Group 3: Module B — Sticky Split, Segmented 4-Tab, Urgent L2, Cap-5 & Filter
// ============================================================================

describe('Group 3: Module B — Sticky Split, Segmented 4-Tab, Urgent L2, Cap-5 & Inline Filter', () => {
  it('3.1 renders Sticky Header (4-segment Segmented + filter input), pins Urgent L2 focus cards with reason, and forbids reason on normal running/waiting rows', async () => {
    const mod = await loadKanbanStageModule()

    await withIsolatedKanbanDom({ hidden: false, reducedMotion: true }, async ({ host }) => {
      const grp = makeGroup({ id: 'grp-b1', name: 'Swiss Index', order: 1 })
      const bot = makeBot({
        id: 'bot-b1',
        name: 'Core Engine',
        groupId: grp.id,
        state: 'running_needs_you',
        needsYouCount: 1,
        inProgressCount: 2,
        waitingCount: 1,
        workers: [
          makeWorker({ id: 'wk-b1-err', state: 'failed', taskTitle: 'TLS cert validation failed' })
        ]
      })

      const ctrl = new mod.KanbanStageController(host as unknown as HTMLElement, {
        populateAvatarSlot: () => {},
        getOpenChatsCount: () => null,
        fetchKanbanData: async () =>
          makeKanbanDataResponse({
            seq: 301,
            bots: {
              'bot-b1': makeKanbanBotData('bot-b1', {
                needsYouItems: [
                  makeKanbanItem({
                    uid: 'b1-ny-1',
                    status: 'needs_you',
                    title: 'Confirm schema cutover',
                    question: 'Run zero-downtime migration now?'
                  })
                ],
                inProgressItems: [
                  makeKanbanItem({ uid: 'b1-run-1', status: 'in_progress', title: 'Stream telemetry' }),
                  makeKanbanItem({ uid: 'b1-run-2', status: 'in_progress', title: 'Compact WAL log' })
                ],
                waitingItems: [
                  makeKanbanItem({
                    uid: 'b1-wait-1',
                    status: 'waiting',
                    title: 'Wait for DNS propagation',
                    waitText: 'TTL 300s'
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
          seq: 301,
          width: 820,
          locale: 'zh-TW',
          msg: getMessages('zh-TW')
        })
        await waitForCondition(() => host.textContent.includes('Confirm schema cutover'), 450)

        const stickyHeader = host.querySelector('[data-kanban-sticky-header="1"]')
        assert.ok(stickyHeader, 'Right pane must render sticky header [data-kanban-sticky-header="1"]')

        const segmented = stickyHeader!.querySelector('[data-kanban-segmented="1"]')
        assert.ok(segmented, 'Sticky header must contain 4-segment control [data-kanban-segmented="1"]')
        const tabs = segmented!.querySelectorAll('[data-kanban-tab]')
        assert.deepEqual(
          tabs.map((t) => t.getAttribute('data-kanban-tab')),
          ['all', 'active', 'planned', 'done'],
          'Segmented control must expose all / active / planned / done tabs in order'
        )
        assert.equal(tabs[0].getAttribute('aria-pressed'), 'true')
        assert.equal(tabs[0].getAttribute('data-active'), '1')
        assert.equal(tabs[1].getAttribute('aria-pressed'), 'false')

        const filterInput = stickyHeader!.querySelector('input[data-kanban-filter-input="1"]')
        assert.ok(filterInput, 'Sticky header must include inline filter <input data-kanban-filter-input="1">')

        // Urgent L2 focus cards pinned at top of index with [data-kanban-card-reason="1"];
        // orphan failed worker (wk-b1-err) is isolated in Q1=A [data-kanban-unattributed="1"]
        const indexEl = host.querySelector('[data-kanban-index="1"]')!
        const allCards = indexEl.querySelectorAll('[data-kanban-card]')
        assert.equal(allCards.length, 4, `Expected 4 attributed task rows, got ${allCards.length}`)

        assert.equal(
          allCards[0].getAttribute('data-kanban-card-tier'),
          'needs_you',
          'Top row in index must be urgent needs_you'
        )

        const nyCard = indexEl.querySelector('[data-kanban-card="item:b1-ny-1"]')!
        assert.equal(nyCard.getAttribute('data-kanban-card-section'), 'urgent')
        assert.equal(nyCard.getAttribute('data-kanban-card-surface'), 'urgent')
        const nyReason = nyCard.querySelector('[data-kanban-card-reason="1"]')
        assert.ok(nyReason, 'needs_you card must expand [data-kanban-card-reason="1"]')
        assert.ok(nyReason!.textContent.includes('Run zero-downtime migration now?'))

        const unattrSec = indexEl.querySelector('[data-kanban-unattributed="1"]')
        assert.ok(unattrSec, 'Orphan failed worker must be isolated in [data-kanban-unattributed="1"]')

        // Negative red line: normal running & waiting rows MUST NOT render [data-kanban-card-reason="1"]
        const normalActiveRows = indexEl.querySelectorAll(
          '[data-kanban-card][data-kanban-card-section="active"]'
        )
        assert.equal(normalActiveRows.length, 3, 'Expected 2 running + 1 waiting normal active rows')
        for (const row of normalActiveRows) {
          assert.equal(
            row.querySelector('[data-kanban-card-reason="1"]'),
            null,
            `Normal ${row.getAttribute('data-kanban-card-tier')} row must NOT render [data-kanban-card-reason="1"]`
          )
        }
      } finally {
        ctrl.dispose()
      }
    })
  })

  it('3.2 enforces Cap-5 boundaries (=5 no button; >5 shows 5 + [▾ 顯示其餘 3 筆], urgent never capped, click expands all, active tab uncapped)', async () => {
    const mod = await loadKanbanStageModule()

    await withIsolatedKanbanDom({ hidden: false, reducedMotion: true }, async ({ host }) => {
      const grp = makeGroup({ id: 'grp-cap5', name: 'Cap5 Team', order: 1 })
      const bot = makeBot({
        id: 'bot-cap5',
        name: 'Throughput Bot',
        groupId: grp.id,
        state: 'running_needs_you',
        needsYouCount: 2,
        inProgressCount: 5
      })

      let mode: 'exact5' | 'over8' = 'exact5'

      const ctrl = new mod.KanbanStageController(host as unknown as HTMLElement, {
        populateAvatarSlot: () => {},
        getOpenChatsCount: () => null,
        fetchKanbanData: async () => {
          const count = mode === 'exact5' ? 5 : 8
          const inProgressItems = Array.from({ length: count }, (_, idx) =>
            makeKanbanItem({
              uid: `cap-run-${idx + 1}`,
              number: 100 + idx + 1,
              status: 'in_progress',
              title: `Active Pipeline #${idx + 1}`
            })
          )
          return makeKanbanDataResponse({
            seq: mode === 'exact5' ? 310 : 311,
            bots: {
              'bot-cap5': makeKanbanBotData('bot-cap5', {
                needsYouItems: [
                  makeKanbanItem({
                    uid: 'cap-ny-1',
                    status: 'needs_you',
                    title: 'Urgent Gate Alpha',
                    question: 'Approve canary alpha?'
                  }),
                  makeKanbanItem({
                    uid: 'cap-ny-2',
                    status: 'needs_you',
                    title: 'Urgent Gate Beta',
                    question: 'Approve canary beta?'
                  })
                ],
                inProgressItems
              })
            }
          })
        },
        fetchBotDoneHistory: async () => ({ ok: true, botId: bot.id, items: [], nextCursor: null }),
        onFocusBot: () => {},
        onOpenBotDetail: () => {},
        prefersReducedMotion: () => true
      })

      try {
        // Boundary 1: exactly 5 normal active rows -> show all 5, NO expand button
        ctrl.update({
          groups: [grp],
          bots: [bot],
          seq: 310,
          width: 820,
          locale: 'zh-TW',
          msg: getMessages('zh-TW')
        })
        await waitForCondition(() => host.textContent.includes('Active Pipeline #5'), 450)

        assert.equal(
          host.querySelectorAll('[data-kanban-card][data-kanban-card-section="urgent"]').length,
          2,
          'Both urgent items must render'
        )
        assert.equal(
          host.querySelectorAll('[data-kanban-card][data-kanban-card-section="active"]').length,
          5,
          'Boundary =5 must show all 5 normal active rows'
        )
        assert.equal(
          host.querySelector('[data-kanban-active-expand="1"]'),
          null,
          'Boundary =5 must NOT render Cap-5 expand button'
        )

        // Boundary 2: 2 urgent + 8 normal active -> 2 urgent + 5 normal active + expand button showing 3
        mode = 'over8'
        ctrl.update({
          groups: [grp],
          bots: [{ ...bot, inProgressCount: 8 }],
          seq: 311,
          width: 820,
          locale: 'zh-TW',
          msg: getMessages('zh-TW')
        })
        await waitForCondition(
          () => host.querySelector('[data-kanban-active-expand="1"]') !== null,
          450
        )

        const urgentCards = host.querySelectorAll(
          '[data-kanban-card][data-kanban-card-section="urgent"]'
        )
        assert.equal(urgentCards.length, 2, 'Urgent items must NEVER be truncated by Cap-5')
        for (const u of urgentCards) {
          assert.ok(u.querySelector('[data-kanban-card-reason="1"]'))
        }

        assert.equal(
          host.querySelectorAll('[data-kanban-card][data-kanban-card-section="active"]').length,
          5,
          'Boundary >5 on "all" tab must cap normal active rows to 5'
        )
        const expandBtn = host.querySelector('[data-kanban-active-expand="1"]')!
        assert.ok(
          expandBtn.textContent.includes('3'),
          `Cap-5 expand button must show exact remainder 3 (8 - 5), got "${expandBtn.textContent}"`
        )

        // Switching to "active" tab bypasses Cap-5 directly (before clicking expand)
        host.querySelector('[data-kanban-tab="active"]')!.dispatchClick()
        assert.equal(
          host.querySelectorAll('[data-kanban-card][data-kanban-card-section="active"]').length,
          8,
          '"active" tab must show all 8 normal active rows with zero Cap-5 truncation'
        )
        assert.equal(
          host.querySelectorAll('[data-kanban-card][data-kanban-card-section="urgent"]').length,
          2,
          '"active" tab must retain all 2 urgent items'
        )
        assert.equal(host.querySelector('[data-kanban-active-expand="1"]'), null)

        // Return to "all" tab -> Cap-5 active -> click expand button -> shows all 8 immediately
        host.querySelector('[data-kanban-tab="all"]')!.dispatchClick()
        assert.equal(
          host.querySelectorAll('[data-kanban-card][data-kanban-card-section="active"]').length,
          5
        )
        host.querySelector('[data-kanban-active-expand="1"]')!.dispatchClick()
        assert.equal(
          host.querySelectorAll('[data-kanban-card][data-kanban-card-section="active"]').length,
          8,
          'Clicking Cap-5 expand button must immediately reveal all 8 normal active rows'
        )
        assert.equal(
          host.querySelector('[data-kanban-active-expand="1"]'),
          null,
          'Cap-5 expand button must disappear once all active rows are expanded'
        )
      } finally {
        ctrl.dispose()
      }
    })
  })

  it('3.3 filters case-insensitively across states, auto-lifts Cap-5 & auto-expands Done with hit/total counts, and restores pre-filter state on Escape or clear', async () => {
    const mod = await loadKanbanStageModule()

    await withIsolatedKanbanDom({ hidden: false, reducedMotion: true }, async ({ host }) => {
      const grp = makeGroup({ id: 'grp-flt', name: 'Filter Team', order: 1 })
      const bot = makeBot({
        id: 'bot-flt',
        name: 'Searchable Bot',
        groupId: grp.id,
        state: 'running_needs_you',
        needsYouCount: 1,
        inProgressCount: 7,
        plannedCount: 2
      })

      const completions: FleetRecentCompletion[] = [
        makeRecentCompletion({
          id: 'flt-done-1',
          botId: bot.id,
          botName: bot.name,
          summary: 'Rotated AUTHTOKEN signing key',
          readAt: null
        }),
        makeRecentCompletion({
          id: 'flt-done-2',
          botId: bot.id,
          botName: bot.name,
          summary: 'Cleaned old CSS snapshot',
          readAt: BASE_NOW - 40_000
        })
      ]

      const ctrl = new mod.KanbanStageController(host as unknown as HTMLElement, {
        populateAvatarSlot: () => {},
        getOpenChatsCount: () => null,
        fetchKanbanData: async () =>
          makeKanbanDataResponse({
            seq: 320,
            bots: {
              'bot-flt': makeKanbanBotData('bot-flt', {
                needsYouItems: [
                  makeKanbanItem({
                    uid: 'flt-ny-1',
                    status: 'needs_you',
                    title: 'Verify authtoken expiry',
                    question: 'Extend TTL to 24h?'
                  })
                ],
                inProgressItems: [
                  makeKanbanItem({ uid: 'flt-run-1', status: 'in_progress', title: 'Task Alpha 1' }),
                  makeKanbanItem({ uid: 'flt-run-2', status: 'in_progress', title: 'Task Alpha 2' }),
                  makeKanbanItem({ uid: 'flt-run-3', status: 'in_progress', title: 'Task Alpha 3' }),
                  makeKanbanItem({ uid: 'flt-run-4', status: 'in_progress', title: 'Task Alpha 4' }),
                  makeKanbanItem({ uid: 'flt-run-5', status: 'in_progress', title: 'Task Alpha 5' }),
                  makeKanbanItem({ uid: 'flt-run-6', status: 'in_progress', title: 'Task Alpha 6' }),
                  // Row #7 is beyond Cap-5!
                  makeKanbanItem({
                    uid: 'flt-run-7',
                    status: 'in_progress',
                    title: 'Patch AuthToken refresh loop'
                  })
                ],
                plannedItems: [
                  makeKanbanItem({ uid: 'flt-plan-1', status: 'planned', title: 'Write release notes' }),
                  makeKanbanItem({ uid: 'flt-plan-2', status: 'planned', title: 'Bump plugin icon' })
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
          recentCompletions: completions,
          seq: 320,
          width: 820,
          locale: 'zh-TW',
          msg: getMessages('zh-TW')
        })
        await waitForCondition(() => host.textContent.includes('Task Alpha 1'), 450)

        // Pre-filter baseline: Cap-5 active (Task #7 hidden) & Done collapsed (0 done rows)
        assert.equal(
          host.querySelectorAll('[data-kanban-card][data-kanban-card-section="active"]').length,
          5,
          'Pre-filter baseline must cap normal active rows to 5 in [data-kanban-card-section="active"]'
        )
        assert.equal(host.textContent.includes('Patch AuthToken refresh loop'), false)
        assert.equal(
          host.querySelectorAll('[data-kanban-card][data-kanban-card-section="done"]').length,
          0,
          'Done rows must start collapsed before filtering'
        )
        assert.ok(host.querySelector('[data-kanban-done-summary="1"]'))

        const filterInput = host.querySelector('input[data-kanban-filter-input="1"]')!
        filterInput.dispatchInput('authtoken')

        // Active filter: case-insensitive hits across urgent (1), active #7 (1, Cap-5 lifted!), done (1, auto-expanded!), planned (0)
        assert.ok(
          host.textContent.includes('Verify authtoken expiry'),
          'Filter must match urgent row'
        )
        assert.ok(
          host.textContent.includes('Patch AuthToken refresh loop'),
          'Filter must auto-lift Cap-5 and surface hidden active row #7'
        )
        assert.equal(
          host.textContent.includes('Task Alpha 1'),
          false,
          'Non-matching active rows must be filtered out'
        )
        assert.equal(
          host.querySelectorAll('[data-kanban-card][data-kanban-card-section="done"]').length,
          1,
          'Filter must auto-expand matching done rows'
        )
        assert.ok(
          host.textContent.includes('Rotated AUTHTOKEN signing key'),
          'Filter must match uppercase AUTHTOKEN in done section'
        )
        assert.equal(
          host.textContent.includes('Cleaned old CSS snapshot'),
          false,
          'Non-matching done rows must be filtered out'
        )

        // Segmented tab badges show hit/total (verifying both 0/total and partial hit/total)
        const tabAllCount = host
          .querySelector('[data-kanban-tab="all"] [data-kanban-tab-count]')
          ?.textContent.trim()
        const tabActiveCount = host
          .querySelector('[data-kanban-tab="active"] [data-kanban-tab-count]')
          ?.textContent.trim()
        const tabPlannedCount = host
          .querySelector('[data-kanban-tab="planned"] [data-kanban-tab-count]')
          ?.textContent.trim()
        const tabDoneCount = host
          .querySelector('[data-kanban-tab="done"] [data-kanban-tab-count]')
          ?.textContent.trim()

        assert.equal(tabAllCount, '3/12', `Expected all tab hit/total "3/12", got "${tabAllCount}"`)
        assert.equal(
          tabActiveCount,
          '2/8',
          `Expected active tab hit/total "2/8" (1 urgent + 1 running of 8), got "${tabActiveCount}"`
        )
        assert.equal(
          tabPlannedCount,
          '0/2',
          `Expected planned tab 0-hit "0/2", got "${tabPlannedCount}"`
        )
        assert.equal(
          tabDoneCount,
          '1/2',
          `Expected done tab hit/total "1/2", got "${tabDoneCount}"`
        )

        // Press Escape -> clears input and immediately restores pre-filter Cap-5 and done collapsed state
        filterInput.dispatchKeyDown('Escape')
        assert.equal(filterInput.value, '', 'Escape must clear filter input')
        assert.equal(
          host.querySelectorAll('[data-kanban-card][data-kanban-card-section="active"]').length,
          5,
          'Escape must restore Cap-5 truncation (5 active rows)'
        )
        assert.ok(
          host.querySelector('[data-kanban-active-expand="1"]'),
          'Escape must restore Cap-5 expand button'
        )
        assert.equal(
          host.querySelectorAll('[data-kanban-card][data-kanban-card-section="done"]').length,
          0,
          'Escape must restore pre-filter collapsed Done state (0 done rows expanded)'
        )
        assert.ok(host.querySelector('[data-kanban-done-summary="1"]'))
        assert.equal(
          host.querySelector('[data-kanban-tab="all"] [data-kanban-tab-count]')?.textContent.trim(),
          '12',
          'Escape must restore plain numeric tab count'
        )

        // Re-filter and clear manually via input('') -> also restores pre-filter state cleanly
        filterInput.dispatchInput('authtoken')
        assert.equal(
          host.querySelectorAll('[data-kanban-card][data-kanban-card-section="done"]').length,
          1
        )
        filterInput.dispatchInput('')
        assert.equal(
          host.querySelectorAll('[data-kanban-card][data-kanban-card-section="active"]').length,
          5
        )
        assert.equal(
          host.querySelectorAll('[data-kanban-card][data-kanban-card-section="done"]').length,
          0,
          'Clearing filter input must restore pre-filter collapsed Done state'
        )
      } finally {
        ctrl.dispose()
      }
    })
  })
})

// ============================================================================
// Group 4: Module C — 3-Stage Done Collapse, Cache, Pagination & Zero O(N) Storm
// ============================================================================

describe('Group 4: Module C — 3-Stage Done Collapse, Cache Preservation & Zero O(N) Storm', () => {
  it('4.1 enforces Done Stage 1 (collapsed summary), Stage 2 (5-item in-place preview + collapse), and preserves loaded history cache with 0 extra fetches', async () => {
    const mod = await loadKanbanStageModule()

    await withIsolatedKanbanDom({ hidden: false, reducedMotion: true }, async ({ host }) => {
      const grp = makeGroup({ id: 'grp-done', name: 'Done Team', order: 1 })
      const bot = makeBot({
        id: 'bot-done-1',
        name: 'Shipper Bot',
        groupId: grp.id,
        state: 'running',
        inProgressCount: 1
      })

      // 7 recent completions: 2 unread + 5 read
      const completions: FleetRecentCompletion[] = [
        makeRecentCompletion({
          id: 'c-1',
          botId: bot.id,
          botName: bot.name,
          summary: 'Latest Shipped Swiss Index',
          completedAt: BASE_NOW - 1_000,
          readAt: null
        }),
        makeRecentCompletion({
          id: 'c-2',
          botId: bot.id,
          botName: bot.name,
          summary: 'Second Unread Patch',
          completedAt: BASE_NOW - 2_000,
          readAt: null
        }),
        makeRecentCompletion({
          id: 'c-3',
          botId: bot.id,
          botName: bot.name,
          summary: 'Read Task #3',
          completedAt: BASE_NOW - 3_000,
          readAt: BASE_NOW - 500
        }),
        makeRecentCompletion({
          id: 'c-4',
          botId: bot.id,
          botName: bot.name,
          summary: 'Read Task #4',
          completedAt: BASE_NOW - 4_000,
          readAt: BASE_NOW - 500
        }),
        makeRecentCompletion({
          id: 'c-5',
          botId: bot.id,
          botName: bot.name,
          summary: 'Read Task #5',
          completedAt: BASE_NOW - 5_000,
          readAt: BASE_NOW - 500
        }),
        makeRecentCompletion({
          id: 'c-6',
          botId: bot.id,
          botName: bot.name,
          summary: 'Read Task #6 (beyond preview 5)',
          completedAt: BASE_NOW - 6_000,
          readAt: BASE_NOW - 500
        }),
        makeRecentCompletion({
          id: 'c-7',
          botId: bot.id,
          botName: bot.name,
          summary: 'Read Task #7 (beyond preview 5)',
          completedAt: BASE_NOW - 7_000,
          readAt: BASE_NOW - 500
        })
      ]

      let historyFetchCount = 0
      const ctrl = new mod.KanbanStageController(host as unknown as HTMLElement, {
        populateAvatarSlot: () => {},
        getOpenChatsCount: () => null,
        fetchKanbanData: async () =>
          makeKanbanDataResponse({
            seq: 401,
            bots: {
              'bot-done-1': makeKanbanBotData('bot-done-1', {
                inProgressItems: [
                  makeKanbanItem({ uid: 'd-act-1', status: 'in_progress', title: 'Ongoing release' })
                ]
              })
            }
          }),
        fetchBotDoneHistory: async () => {
          historyFetchCount += 1
          return {
            ok: true,
            botId: bot.id,
            items: [makeDoneItem({ uid: 'hist-cached-1', title: 'Cached Archived Milestone' })],
            nextCursor: 'cursor-next'
          }
        },
        onFocusBot: () => {},
        onOpenBotDetail: () => {},
        prefersReducedMotion: () => true
      })

      try {
        ctrl.update({
          groups: [grp],
          bots: [bot],
          recentCompletions: completions,
          seq: 401,
          width: 820,
          locale: 'zh-TW',
          msg: getMessages('zh-TW')
        })
        await waitForCondition(() => host.textContent.includes('Ongoing release'), 450)

        // Stage 1: Collapsed into 1 compact summary row; 0 done detail rows in DOM
        const summaryRow = host.querySelector('[data-kanban-done-summary="1"]')
        assert.ok(summaryRow, 'Done Stage 1 must render 1 summary row [data-kanban-done-summary="1"]')
        assert.equal(summaryRow!.getAttribute('aria-expanded'), 'false')
        assert.ok(summaryRow!.textContent.includes('7'), 'Summary row must display done count 7')
        assert.ok(summaryRow!.textContent.includes('2'), 'Summary row must display unread count 2')
        assert.ok(
          summaryRow!.textContent.includes('Latest Shipped Swiss Index'),
          'Summary row must preview latest completed title'
        )
        assert.equal(
          host.querySelectorAll('[data-kanban-card][data-kanban-card-section="done"]').length,
          0,
          'Stage 1 collapsed Done must render strictly 0 done detail rows in DOM'
        )

        // Stage 2: Click summary row -> expands latest 5 only + shows [▴ 收起] & [查看全部 7 筆 ▸]
        summaryRow!.dispatchClick()
        assert.equal(
          host.querySelectorAll('[data-kanban-card][data-kanban-card-section="done"]').length,
          5,
          'Stage 2 in-place preview must show strictly 5 done rows when 7 exist'
        )
        assert.equal(host.textContent.includes('Read Task #6 (beyond preview 5)'), false)

        const collapseBtn = host.querySelector('[data-kanban-done-collapse="1"]')
        const viewAllBtn = host.querySelector('[data-kanban-done-view-all="1"]')
        assert.ok(collapseBtn, 'Stage 2 must render [▴ 收起] button [data-kanban-done-collapse="1"]')
        assert.ok(viewAllBtn, 'Stage 2 must render [查看全部 7 筆 ▸] button [data-kanban-done-view-all="1"]')
        assert.ok(
          viewAllBtn!.textContent.includes('7'),
          `[查看全部 N 筆 ▸] must include total count 7, got "${viewAllBtn!.textContent}"`
        )

        // Switch to single bot -> load history once -> collapse/re-expand on all tab -> 0 extra fetches & cache intact
        host.querySelector('[data-kanban-bot-nav="bot-done-1"]')!.dispatchClick()
        host.querySelector('[data-kanban-tab="done"]')!.dispatchClick()
        host.querySelector('[data-kanban-history-btn="bot-done-1"]')!.dispatchClick()
        await waitForCondition(() => host.textContent.includes('Cached Archived Milestone'), 450)
        assert.equal(historyFetchCount, 1)

        // Go back to "all" tab -> expand Done preview -> collapse via [▴ 收起] -> expand again -> go to done tab
        host.querySelector('[data-kanban-tab="all"]')!.dispatchClick()
        host.querySelector('[data-kanban-done-summary="1"]')?.dispatchClick()
        host.querySelector('[data-kanban-done-collapse="1"]')!.dispatchClick()
        assert.equal(
          host.querySelectorAll('[data-kanban-card][data-kanban-card-section="done"]').length,
          0,
          'Clicking [▴ 收起] must collapse Done back to 1 summary row'
        )
        assert.ok(host.querySelector('[data-kanban-done-summary="1"]'))

        host.querySelector('[data-kanban-done-summary="1"]')!.dispatchClick()
        host.querySelector('[data-kanban-done-view-all="1"]')!.dispatchClick()
        assert.ok(
          host.textContent.includes('Cached Archived Milestone'),
          'Collapsing and re-expanding Done must preserve previously loaded history cache'
        )
        assert.equal(
          historyFetchCount,
          1,
          'Collapse/re-expand must trigger 0 extra fetchBotDoneHistory RPC calls'
        )
      } finally {
        ctrl.dispose()
      }
    })
  })

  it('4.2 supports Done Stage 3 full tab (unread green dot vs read, Earlier divider), single-bot pagination with uid dedup/end, and reqGen race discard', async () => {
    const mod = await loadKanbanStageModule()
    assert.equal(mod.KANBAN_DONE_HISTORY_LIMIT, 5)

    await withIsolatedKanbanDom({ hidden: false, reducedMotion: true }, async ({ host }) => {
      const grp = makeGroup({ id: 'grp-s3', name: 'Stage3 Team', order: 1 })
      const botA = makeBot({
        id: 'bot-s3-a',
        name: 'Bot Alpha',
        groupId: grp.id,
        state: 'running',
        inProgressCount: 1
      })
      const botB = makeBot({
        id: 'bot-s3-b',
        name: 'Bot Beta',
        groupId: grp.id,
        state: 'running',
        inProgressCount: 1
      })

      const completions: FleetRecentCompletion[] = [
        makeRecentCompletion({
          id: 's3-unread',
          botId: botA.id,
          botName: botA.name,
          summary: 'Alpha Unread Receipt',
          completedAt: BASE_NOW - 1_000,
          readAt: null
        }),
        makeRecentCompletion({
          id: 's3-read',
          botId: botA.id,
          botName: botA.name,
          summary: 'Alpha Read Receipt',
          completedAt: BASE_NOW - 2_000,
          readAt: BASE_NOW - 500
        })
      ]

      const historyCalls: Array<{
        input: { botId: string; limit?: number; cursor?: string }
        deferred: Deferred<FleetBotDoneHistoryResponse>
      }> = []

      const ctrl = new mod.KanbanStageController(host as unknown as HTMLElement, {
        populateAvatarSlot: () => {},
        getOpenChatsCount: () => null,
        fetchKanbanData: async () =>
          makeKanbanDataResponse({
            seq: 402,
            bots: {
              'bot-s3-a': makeKanbanBotData('bot-s3-a', {
                inProgressItems: [makeKanbanItem({ uid: 's3-a-run', status: 'in_progress', title: 'Alpha Active' })]
              }),
              'bot-s3-b': makeKanbanBotData('bot-s3-b', {
                inProgressItems: [makeKanbanItem({ uid: 's3-b-run', status: 'in_progress', title: 'Beta Active' })]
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
        ctrl.update({
          groups: [grp],
          bots: [botA, botB],
          recentCompletions: completions,
          seq: 402,
          width: 820,
          locale: 'zh-TW',
          msg: getMessages('zh-TW')
        })
        await waitForCondition(() => host.textContent.includes('Alpha Active'), 450)

        // Select Bot Alpha and jump to Done tab via Stage 2 -> [查看全部 N 筆 ▸]
        const alphaNav = host.querySelector('[data-kanban-bot-nav="bot-s3-a"]')
        assert.ok(alphaNav, 'Expected [data-kanban-bot-nav="bot-s3-a"] in sidebar radar')
        alphaNav!.dispatchClick()
        const alphaDoneSummary = host.querySelector('[data-kanban-done-summary="1"]')
        assert.ok(alphaDoneSummary, 'Expected Done Stage 1 summary row [data-kanban-done-summary="1"]')
        alphaDoneSummary!.dispatchClick()
        const alphaViewAll = host.querySelector('[data-kanban-done-view-all="1"]')
        assert.ok(alphaViewAll, 'Expected Done Stage 2 [查看全部 N 筆 ▸] [data-kanban-done-view-all="1"]')
        alphaViewAll!.dispatchClick()

        assert.equal(
          host.querySelector('[data-kanban-tab="done"]')?.getAttribute('data-active'),
          '1',
          'Clicking [查看全部 N 筆 ▸] must activate the "done" full-screen tab'
        )

        // Unread green dot vs read distinction
        const doneCardsInitial = host.querySelectorAll(
          '[data-kanban-card][data-kanban-card-section="done"]'
        )
        const unreadCard = doneCardsInitial.find((c) => c.textContent.includes('Alpha Unread Receipt'))
        const readCard = doneCardsInitial.find((c) => c.textContent.includes('Alpha Read Receipt'))
        assert.ok(unreadCard && readCard, 'Both unread and read completions must appear on done tab')
        assert.equal(unreadCard!.getAttribute('data-kanban-card-unread'), '1')
        assert.ok(unreadCard!.querySelector('[data-kanban-unread-dot="1"]'))
        assert.notEqual(readCard!.getAttribute('data-kanban-card-unread'), '1')
        assert.equal(readCard!.querySelector('[data-kanban-unread-dot="1"]'), null)

        // Page 1: click [▾ 載入更早 (+5)]
        const loadBtn1 = host.querySelector('[data-kanban-history-btn="bot-s3-a"]')
        assert.ok(loadBtn1, 'Single-bot done tab must expose [data-kanban-history-btn="bot-s3-a"]')
        loadBtn1!.dispatchClick()

        assert.equal(historyCalls.length, 1)
        assert.deepEqual(historyCalls[0].input, { botId: 'bot-s3-a', limit: 5 })

        historyCalls[0].deferred.resolve({
          ok: true,
          botId: 'bot-s3-a',
          items: [
            makeDoneItem({ uid: 'hist-p1-1', title: 'Archived Ticket #201' }),
            makeDoneItem({ uid: 'hist-p1-2', title: 'Archived Ticket #202' })
          ],
          nextCursor: 'cursor-alpha-2'
        })
        await sleep(30)

        // "更早" divider must appear before history items
        const earlierDivider = host.querySelector('[data-kanban-done-earlier-divider="1"]')
        assert.ok(
          earlierDivider,
          'Loaded history must insert [data-kanban-done-earlier-divider="1"] ("更早") divider'
        )
        const indexWalk = host
          .querySelector('[data-kanban-index="1"]')!
          .walk(
            (n) =>
              n.getAttribute('data-kanban-done-earlier-divider') === '1' ||
              n.getAttribute('data-kanban-card-origin') === 'completion' ||
              n.getAttribute('data-kanban-card-origin') === 'done_item'
          )
        const dividerPos = indexWalk.findIndex(
          (n) => n.getAttribute('data-kanban-done-earlier-divider') === '1'
        )
        const firstHistoryPos = indexWalk.findIndex(
          (n) => n.getAttribute('data-kanban-card-origin') === 'done_item'
        )
        const lastRecentPos = indexWalk.reduce(
          (acc, n, i) => (n.getAttribute('data-kanban-card-origin') === 'completion' ? i : acc),
          -1
        )
        assert.ok(
          dividerPos > lastRecentPos && dividerPos < firstHistoryPos,
          'Earlier divider must be positioned after recent completions and before loaded history items'
        )

        // Page 2: sends nextCursor, deduplicates overlapping uid, hides/disables button on nextCursor === null
        const loadBtn2 = host.querySelector('[data-kanban-history-btn="bot-s3-a"]')
        assert.ok(loadBtn2 && !loadBtn2.hidden && !loadBtn2.disabled)
        loadBtn2!.dispatchClick()
        assert.equal(historyCalls.length, 2)
        assert.deepEqual(historyCalls[1].input, {
          botId: 'bot-s3-a',
          limit: 5,
          cursor: 'cursor-alpha-2'
        })

        historyCalls[1].deferred.resolve({
          ok: true,
          botId: 'bot-s3-a',
          items: [
            makeDoneItem({ uid: 'hist-p1-2', title: 'Archived Ticket #202' }), // duplicate uid
            makeDoneItem({ uid: 'hist-p2-3', title: 'Archived Ticket #203' })
          ],
          nextCursor: null
        })
        await sleep(30)

        const dupMatches = host
          .querySelectorAll('[data-kanban-card][data-kanban-card-section="done"]')
          .filter((c) => c.textContent.includes('Archived Ticket #202'))
        assert.equal(dupMatches.length, 1, 'Pagination must deduplicate overlapping uids')
        assert.ok(host.textContent.includes('Archived Ticket #203'))

        const loadBtnEnd = host.querySelector('[data-kanban-history-btn="bot-s3-a"]')
        assert.equal(
          loadBtnEnd === null || loadBtnEnd.hidden || loadBtnEnd.disabled,
          true,
          'Load earlier button must hide or disable when nextCursor === null'
        )

        // Race test A: rapid bot switch -> stale Bot B fetch resolving while viewing Bot A must not pollute Bot A
        const betaNav = host.querySelector('[data-kanban-bot-nav="bot-s3-b"]')
        assert.ok(betaNav, 'Expected [data-kanban-bot-nav="bot-s3-b"] in sidebar radar')
        betaNav!.dispatchClick()
        host.querySelector('[data-kanban-tab="done"]')!.dispatchClick()
        host.querySelector('[data-kanban-history-btn="bot-s3-b"]')!.dispatchClick()
        assert.equal(historyCalls.length, 3)
        const switchRaceReq = historyCalls[2]

        host.querySelector('[data-kanban-bot-nav="bot-s3-a"]')!.dispatchClick()
        switchRaceReq.deferred.resolve({
          ok: true,
          botId: 'bot-s3-b',
          items: [makeDoneItem({ uid: 'beta-switch-race', title: 'Beta Cross-Bot Leak' })],
          nextCursor: 'cursor-beta-leak'
        })
        await sleep(30)
        assert.equal(
          host.textContent.includes('Beta Cross-Bot Leak'),
          false,
          'Late history response from previous bot must never pollute current bot list after rapid bot switch'
        )

        // Race test B: hide/unhide supersedes reqGen -> older late resolve must be discarded
        host.querySelector('[data-kanban-bot-nav="bot-s3-b"]')!.dispatchClick()
        host.querySelector('[data-kanban-tab="done"]')!.dispatchClick()
        host.querySelector('[data-kanban-history-btn="bot-s3-b"]')!.dispatchClick()
        assert.equal(historyCalls.length, 4)
        const staleBetaReq = historyCalls[3]

        ctrl.setHidden(true)
        ctrl.setHidden(false)
        host.querySelector('[data-kanban-history-btn="bot-s3-b"]')!.dispatchClick()
        assert.equal(historyCalls.length, 5)
        const freshBetaReq = historyCalls[4]

        freshBetaReq.deferred.resolve({
          ok: true,
          botId: 'bot-s3-b',
          items: [makeDoneItem({ uid: 'beta-fresh', title: 'Beta Fresh History' })],
          nextCursor: null
        })
        await sleep(30)
        assert.ok(host.textContent.includes('Beta Fresh History'))

        // Now resolve older reqGen late -> MUST be discarded!
        staleBetaReq.deferred.resolve({
          ok: true,
          botId: 'bot-s3-b',
          items: [makeDoneItem({ uid: 'beta-stale', title: 'Beta Ghost Stale Item' })],
          nextCursor: 'stale-cursor'
        })
        await sleep(30)
        assert.ok(host.textContent.includes('Beta Fresh History'))
        assert.equal(
          host.textContent.includes('Beta Ghost Stale Item'),
          false,
          'Late older reqGen response must be discarded and never pollute current bot list'
        )
      } finally {
        ctrl.dispose()
      }
    })
  })

  it('4.3 enforces Zero O(N) Storm Red Line: 0 auto-prefetch across 21 bots/tabs and 0 load-earlier button or fetches in "all" overview mode', async () => {
    const mod = await loadKanbanStageModule()

    await withIsolatedKanbanDom({ hidden: false, reducedMotion: true }, async ({ host }) => {
      const fleet = make21BotFleet()
      let historyCalls = 0

      const ctrl = new mod.KanbanStageController(host as unknown as HTMLElement, {
        populateAvatarSlot: () => {},
        getOpenChatsCount: () => null,
        fetchKanbanData: async () =>
          makeKanbanDataResponse({ seq: 403, bots: fleet.botsData }),
        fetchBotDoneHistory: async (input) => {
          historyCalls += 1
          return { ok: true, botId: input.botId, items: [], nextCursor: null }
        },
        onFocusBot: () => {},
        onOpenBotDetail: () => {},
        prefersReducedMotion: () => true
      })

      try {
        ctrl.update({
          groups: [fleet.group],
          bots: fleet.bots,
          recentCompletions: fleet.recentCompletions,
          seq: 403,
          width: 820,
          locale: 'zh-TW',
          msg: getMessages('zh-TW')
        })
        await waitForCondition(() => host.textContent.includes('Compile gRPC gateway'), 450)

        // Cycle all 4 tabs in 'all' overview mode
        for (const tab of ['active', 'planned', 'done', 'all'] as const) {
          const tabEl = host.querySelector(`[data-kanban-tab="${tab}"]`)
          assert.ok(tabEl, `Expected segmented tab [data-kanban-tab="${tab}"]`)
          tabEl!.dispatchClick()
        }
        // Stay on 'done' tab in 'all' overview mode -> MUST have 0 load-earlier buttons
        host.querySelector('[data-kanban-tab="done"]')!.dispatchClick()
        assert.equal(
          host.querySelectorAll('[data-kanban-history-btn]').length,
          0,
          'Overview "all" mode (including done tab) must render strictly 0 [data-kanban-history-btn] buttons'
        )

        // Switch across several individual bots -> still 0 auto-prefetch
        for (const botId of ['bot-urg-ny-1', 'bot-act-run-1', 'bot-sipx-agent']) {
          const navEl = host.querySelector(`[data-kanban-bot-nav="${botId}"]`)
          assert.ok(navEl, `Expected [data-kanban-bot-nav="${botId}"] in 21-bot radar`)
          navEl!.dispatchClick()
        }
        await sleep(80)

        assert.equal(
          historyCalls,
          0,
          'Entering kanban with 21 bots, cycling tabs, and switching bots must issue strictly 0 auto-prefetch fetchBotDoneHistory calls'
        )
      } finally {
        ctrl.dispose()
      }
    })
  })
})

// ============================================================================
// Group 5: Module D — Schedule & Webhook Humanization (Pure Function + DOM)
// ============================================================================

describe('Group 5: Module D — Schedule & Webhook Humanization (Pure Function + DOM)', () => {
  it('5.1 exports pure formatKanbanScheduleLabel(kind, rawLabel, msg) covering 5-field cron, webhook, multi-locale msg, and safe fallbacks', async () => {
    const mod = await loadKanbanStageModule()
    assert.equal(
      typeof mod.formatKanbanScheduleLabel,
      'function',
      'Missing required export "formatKanbanScheduleLabel" in src/panel/kanban-stage.ts'
    )
    const fmt = mod.formatKanbanScheduleLabel!
    const msgTw = getMessages('zh-TW')
    const msgEn = getMessages('en')

    // 1. Multi-hour non-zero minute daily cron: 25 9,13,17,21 * * *
    const multiTw = fmt('schedule', '25 9,13,17,21 * * *', msgTw)
    const multiEn = fmt('schedule', '25 9,13,17,21 * * *', msgEn)
    assert.notEqual(multiTw, multiEn, 'formatKanbanScheduleLabel must use localized msg (zh-TW != en)')
    for (const out of [multiTw, multiEn]) {
      assert.equal(out.includes('25 9,13,17,21'), false, `Must not leak raw cron: "${out}"`)
      assert.equal(out.includes('* * *'), false, `Must not leak raw cron stars: "${out}"`)
      assert.match(out, /0?9:25/, `Expected 09:25 in "${out}"`)
      assert.ok(out.includes('13:25'), `Expected 13:25 in "${out}"`)
      assert.ok(out.includes('17:25'), `Expected 17:25 in "${out}"`)
      assert.ok(out.includes('21:25'), `Expected 21:25 in "${out}"`)
    }

    // 2. Daily single time: 0 2 * * *
    const dailyTw = fmt('schedule', '0 2 * * *', msgTw)
    const dailyEn = fmt('schedule', '0 2 * * *', msgEn)
    const dailyFnTw = requireMsgFn<(times: string) => string>(msgTw, 'kanbanScheduleDaily')
    const dailyFnEn = requireMsgFn<(times: string) => string>(msgEn, 'kanbanScheduleDaily')
    assert.equal(dailyTw, dailyFnTw('02:00'))
    assert.equal(dailyEn, dailyFnEn('02:00'))
    assert.notEqual(dailyTw, dailyEn)
    assert.equal(dailyTw.includes('0 2 * * *'), false)

    // 3. Every N minutes: */15 * * * *
    const minTw = fmt('schedule', '*/15 * * * *', msgTw)
    const minEn = fmt('schedule', '*/15 * * * *', msgEn)
    const minFnTw = requireMsgFn<(m: number) => string>(msgTw, 'kanbanScheduleEveryMinutes')
    const minFnEn = requireMsgFn<(m: number) => string>(msgEn, 'kanbanScheduleEveryMinutes')
    assert.equal(minTw, minFnTw(15))
    assert.equal(minEn, minFnEn(15))
    assert.notEqual(minTw, minEn)
    assert.equal(minEn.includes('*/15'), false)

    // 4. Weekdays: 0 9 * * 1-5
    const wkTw = fmt('schedule', '0 9 * * 1-5', msgTw)
    const wkEn = fmt('schedule', '0 9 * * 1-5', msgEn)
    const wkFnTw = requireMsgFn<(t: string) => string>(msgTw, 'kanbanScheduleWeekdays')
    const wkFnEn = requireMsgFn<(t: string) => string>(msgEn, 'kanbanScheduleWeekdays')
    assert.equal(wkTw, wkFnTw('09:00'))
    assert.equal(wkEn, wkFnEn('09:00'))
    assert.notEqual(wkTw, wkEn)
    assert.equal(wkEn.includes('1-5'), false)

    // 5. Webhook: both rawLabel='webhook:call' (kind='event') and kind='webhook'
    const hookLabelTw = requireMsgString(msgTw, 'kanbanScheduleWebhook')
    const hookLabelEn = requireMsgString(msgEn, 'kanbanScheduleWebhook')
    assert.notEqual(hookLabelTw, hookLabelEn)
    assert.equal(fmt('event', 'webhook:call', msgTw), hookLabelTw)
    assert.equal(fmt('event', 'webhook:call', msgEn), hookLabelEn)
    assert.equal(fmt('webhook', 'webhook:call', msgTw), hookLabelTw)
    assert.equal(fmt('webhook', 'inbound:trigger', msgEn), hookLabelEn)
    assert.equal(hookLabelTw.includes('webhook:call'), false)
    assert.equal(hookLabelEn.includes('webhook:call'), false)

    // 6. Fallback boundaries: complex cron, empty string, 6-field cron -> never throw, never leak raw cron
    const fallbackTw = requireMsgString(msgTw, 'kanbanScheduleFallback')
    const fallbackEn = requireMsgString(msgEn, 'kanbanScheduleFallback')
    assert.notEqual(fallbackTw, fallbackEn)

    for (const badExpr of ['17 3 15 */2 1,4', '', '   ', '0 0 9 * * 1-5']) {
      assert.equal(
        fmt('schedule', badExpr, msgTw),
        fallbackTw,
        `Unrecognized/invalid expression ${JSON.stringify(badExpr)} must safely fall back in zh-TW`
      )
      assert.equal(
        fmt('schedule', badExpr, msgEn),
        fallbackEn,
        `Unrecognized/invalid expression ${JSON.stringify(badExpr)} must safely fall back in en`
      )
    }
  })

  it('5.2 renders humanized schedule/webhook labels in DOM (0 raw cron or webhook:call visible) while preserving raw expression in title tooltip', async () => {
    const mod = await loadKanbanStageModule()
    assert.equal(
      typeof mod.formatKanbanScheduleLabel,
      'function',
      'Missing required export "formatKanbanScheduleLabel" in src/panel/kanban-stage.ts'
    )
    const fmt = mod.formatKanbanScheduleLabel!

    await withIsolatedKanbanDom({ hidden: false, reducedMotion: true }, async ({ host }) => {
      const grp = makeGroup({ id: 'grp-sched', name: 'Schedule Team', order: 1 })
      const bot = makeBot({
        id: 'bot-sched-1',
        name: 'Cron Runner',
        groupId: grp.id,
        state: 'planned',
        plannedCount: 2
      })

      const rawCron = '25 9,13,17,21 * * *'
      const rawWebhook = 'webhook:call'
      const msg = getMessages('zh-TW')

      const ctrl = new mod.KanbanStageController(host as unknown as HTMLElement, {
        populateAvatarSlot: () => {},
        getOpenChatsCount: () => null,
        fetchKanbanData: async () =>
          makeKanbanDataResponse({
            seq: 501,
            bots: { 'bot-sched-1': makeKanbanBotData('bot-sched-1') },
            automations: [
              makeAutomation({
                id: 'auto-cron-multi',
                botId: 'bot-sched-1',
                name: 'Four-Times Digest',
                kind: 'schedule',
                scheduleLabel: rawCron
              }),
              makeAutomation({
                id: 'auto-hook-call',
                botId: 'bot-sched-1',
                name: 'PR Webhook Listener',
                kind: 'event',
                scheduleLabel: rawWebhook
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
          seq: 501,
          width: 820,
          locale: 'zh-TW',
          msg
        })
        await waitForCondition(() => host.textContent.includes('Four-Times Digest'), 450)

        const cronCard = host.querySelector('[data-kanban-card="automation:auto-cron-multi"]')
        const hookCard = host.querySelector('[data-kanban-card="automation:auto-hook-call"]')
        assert.ok(cronCard && hookCard, 'Both cron and webhook automation cards must render')

        const cronBadge = cronCard!.querySelector('[data-kanban-schedule-label="1"]')
        const hookBadge = hookCard!.querySelector('[data-kanban-schedule-label="1"]')
        assert.ok(cronBadge && hookBadge, 'Automation cards must expose [data-kanban-schedule-label="1"]')

        // Visible text red line: NEVER expose raw cron or webhook:call
        assert.equal(
          cronCard!.textContent.includes(rawCron),
          false,
          `Card visible text must NOT contain raw cron "${rawCron}", got "${cronCard!.textContent}"`
        )
        assert.equal(
          hookCard!.textContent.includes(rawWebhook),
          false,
          `Card visible text must NOT contain raw "${rawWebhook}", got "${hookCard!.textContent}"`
        )

        // Visible text matches humanized output; title tooltip keeps exact raw expression
        assert.equal(cronBadge!.textContent.trim(), fmt('schedule', rawCron, msg))
        assert.equal(cronBadge!.getAttribute('title'), rawCron)
        assert.equal(hookBadge!.textContent.trim(), fmt('event', rawWebhook, msg))
        assert.equal(hookBadge!.getAttribute('title'), rawWebhook)
      } finally {
        ctrl.dispose()
      }
    })
  })
})

// ============================================================================
// Group 6: Module E — Stability, Fetch Control, CSS, Security, 11 Locales & Perms
// ============================================================================

describe('Group 6: Module E — Stability, Fetch Control, CSS, Security, 11 Locales & Permissions', () => {
  it('6.1 keeps [data-kanban-stage="1"] & [data-kanban-scroll-body="1"] references (===) and scrollTop=240 strictly unchanged across consecutive fleet.patch updates', async () => {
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
      width: 820,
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
        () =>
          stageHost.querySelector('[data-kanban-stage="1"]') !== null &&
          stageHost.querySelector('[data-kanban-scroll-body="1"]') !== null,
        450
      )
      assert.equal(ready, true, 'Expected [data-kanban-stage="1"] and [data-kanban-scroll-body="1"]')

      const stageRoot = stageHost.querySelector('[data-kanban-stage="1"]')!
      const scrollBody = stageHost.querySelector('[data-kanban-scroll-body="1"]')!
      stageHost.scrollTop = 184
      scrollBody.scrollTop = 240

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

      assert.equal(contentHost.querySelector('[data-fleet-slot="stage"]'), stageHost)
      assert.equal(
        stageHost.querySelector('[data-kanban-stage="1"]'),
        stageRoot,
        '[data-kanban-stage="1"] reference must stay strictly === across patches'
      )
      assert.equal(
        stageHost.querySelector('[data-kanban-scroll-body="1"]'),
        scrollBody,
        '[data-kanban-scroll-body="1"] reference must stay strictly === across patches'
      )
      assert.equal(
        scrollBody.scrollTop,
        240,
        'Main scroll area scrollTop must remain strictly 240 across consecutive patches'
      )
      assert.equal(stageHost.scrollTop, 184)
      assert.ok(stageRoot.textContent.includes('Live Task Seq 5'))
    } finally {
      harness.cleanup()
    }
  })

  it('6.2 enforces debounce coalescing, single-flight non-overlap, seq & visibilityGen stale-response discard, and dispose() cleanup', async () => {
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
          width: 820,
          locale: 'en',
          msg: getMessages('en')
        })
        assert.equal(await waitForCondition(() => pendingFetches.length === 1, 450), true)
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

        // 2. Debounce burst: 5 rapid patches coalesce into 1 fetch
        const countBeforeBurst = pendingFetches.length
        for (const seq of [11, 12, 13, 14, 15]) {
          ctrl.update({
            groups: [grp],
            bots: [{ ...bot, lastActivityAt: BASE_NOW + seq * 100 }],
            seq,
            width: 820,
            locale: 'en',
            msg: getMessages('en')
          })
        }
        assert.equal(await waitForCondition(() => pendingFetches.length > countBeforeBurst, 450), true)
        await sleep(300)
        assert.equal(pendingFetches.length - countBeforeBurst, 1)

        // 3. Single-flight non-overlap + dirty follow-up
        const inFlightIdx = pendingFetches.length - 1
        for (const seq of [16, 17, 18]) {
          ctrl.update({
            groups: [grp],
            bots: [{ ...bot, lastActivityAt: BASE_NOW + seq * 100 }],
            seq,
            width: 820,
            locale: 'en',
            msg: getMessages('en')
          })
        }
        await sleep(320)
        assert.equal(pendingFetches.length, inFlightIdx + 1)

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
        assert.equal(await waitForCondition(() => pendingFetches.length === inFlightIdx + 2, 450), true)
        assert.ok(host.textContent.includes('Fresh Seq 20'))

        // 4. Stale lower seq (15 < 20) discarded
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
        assert.ok(host.textContent.includes('Fresh Seq 20'))
        assert.equal(host.textContent.includes('Stale Seq 15'), false)

        // 5. visibilityGen stale discard across hide/unhide
        ctrl.update({
          groups: [grp],
          bots: [{ ...bot, lastActivityAt: BASE_NOW + 2_500 }],
          seq: 25,
          width: 820,
          locale: 'en',
          msg: getMessages('en')
        })
        assert.equal(await waitForCondition(() => pendingFetches.length === inFlightIdx + 3, 450), true)
        const preHideDeferred = pendingFetches[inFlightIdx + 2]

        ctrl.setHidden(true)
        ctrl.setHidden(false)
        ctrl.update({
          groups: [grp],
          bots: [{ ...bot, lastActivityAt: BASE_NOW + 3_000 }],
          seq: 30,
          width: 820,
          locale: 'en',
          msg: getMessages('en')
        })
        assert.equal(await waitForCondition(() => pendingFetches.length === inFlightIdx + 4, 450), true)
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

        // 6. dispose() cancels timers & unmounts
        ctrl.update({
          groups: [grp],
          bots: [{ ...bot, lastActivityAt: BASE_NOW + 3_500 }],
          seq: 35,
          width: 820,
          locale: 'en',
          msg: getMessages('en')
        })
        const countAtDispose = pendingFetches.length
        ctrl.dispose()
        await sleep(320)
        assert.equal(pendingFetches.length, countAtDispose)
        assert.equal(host.querySelector('[data-kanban-stage="1"]'), null)
      } finally {
        ctrl.dispose()
      }
    })
  })

  it('6.3 issues 0 fleet.kanbanData when hidden or in non-kanban views, 0 setInterval polling, and 0 fleet.botChats storm', async () => {
    const mod = await loadKanbanStageModule()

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
        ctrl.setHidden(true)
        ctrl.update({
          groups: [grp],
          bots: [bot],
          seq: 1,
          width: 820,
          locale: 'en',
          msg: getMessages('en')
        })
        await sleep(320)
        assert.equal(fetches.length, 0)

        ctrl.setHidden(false)
        ctrl.update({
          groups: [grp],
          bots: [bot],
          seq: 2,
          width: 820,
          locale: 'en',
          msg: getMessages('en')
        })
        assert.equal(await waitForCondition(() => fetches.length === 1, 450), true)

        ctrl.setHidden(true)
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
        assert.equal(fetches.length, 1)
        assert.equal(host.textContent.includes('Should Not Render While Hidden'), false)
        assert.equal(getSetIntervalCount(), 0)
      } finally {
        ctrl.dispose()
      }
    })

    // Mounted BotFleetApp: 0 fleet.kanbanData in deck/office/gantry; 0 fleet.botChats storm in kanban
    const grp = makeGroup({ id: 'grp-board', name: 'Board Team', order: 1 })
    const botCached = makeBot({
      id: 'bot-kb-cached',
      name: 'Cached Bot',
      groupId: 'grp-board',
      state: 'running',
      inProgressCount: 1,
      runningWorkerCount: 1,
      workers: [makeWorker({ id: 'wk-kbc-1' })]
    })
    const botUncached = makeBot({
      id: 'bot-kb-miss',
      name: 'Uncached Bot',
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
      width: 820,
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

      harness.requests.length = 0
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
        'Non-kanban views must issue strictly 0 fleet.kanbanData calls'
      )

      // Switch to kanban + consecutive patches -> strictly 0 fleet.botChats storm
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
        'Entering kanban and receiving consecutive patches must trigger strictly 0 fleet.botChats calls'
      )

      // Inspect single-bot header [❐ N] for cached vs uncached bot -> still 0 fleet.botChats
      const stageHost = harness.root.querySelector('[data-fleet-slot="stage"]')!
      const cachedNav = stageHost.querySelector('[data-kanban-bot-nav="bot-kb-cached"]')
      assert.ok(cachedNav, 'Expected [data-kanban-bot-nav="bot-kb-cached"] in sidebar')
      cachedNav!.dispatchClick(harness.docListeners)
      const cachedChatsBtn = stageHost.querySelector('[data-kanban-chats-btn="bot-kb-cached"]')
      assert.ok(cachedChatsBtn)
      assert.ok(cachedChatsBtn!.textContent.includes('5'))

      const missNav = stageHost.querySelector('[data-kanban-bot-nav="bot-kb-miss"]')
      assert.ok(missNav)
      missNav!.dispatchClick(harness.docListeners)
      const missChatsBtn = stageHost.querySelector('[data-kanban-chats-btn="bot-kb-miss"]')
      assert.ok(missChatsBtn)
      assert.equal(/\d/.test(missChatsBtn!.textContent), false)
      assert.equal(harness.requests.filter((r) => r.method === 'fleet.botChats').length, 0)
    } finally {
      harness.cleanup()
    }
  })

  it('6.4 enforces 0 innerHTML/SMIL/drag/setInterval, safe runtime XSS escaping, and steady-state 0-rAF', async () => {
    assert.ok(fs.existsSync(KANBAN_STAGE_FILE), 'Missing src/panel/kanban-stage.ts')
    const codeOnly = stripJsComments(fs.readFileSync(KANBAN_STAGE_FILE, 'utf8'))

    assert.equal(
      /\b(?:innerHTML|outerHTML|insertAdjacentHTML)\b/.test(codeOnly),
      false,
      'Security Red Line: 0 innerHTML/outerHTML/insertAdjacentHTML in kanban-stage.ts'
    )
    assert.equal(
      /<animate(?:Transform|Motion|Color)?\b|<set\b|<filter\b|\bfeGaussianBlur\b|\bfilter\s*:\s*url\s*\(|(?:svgEl|createElementNS)\s*\([^)]*['"](?:animate|animateTransform|animateMotion|set|filter|feGaussianBlur)['"]/i.test(
        codeOnly
      ),
      false,
      'Visual Red Line: 0 SMIL / SVG filter constructs in kanban-stage.ts'
    )
    assert.equal(
      /\bdraggable\b|\b(?:ondragstart|ondrop|ondragover)\b|['"](?:dragstart|dragover|drop)['"]/i.test(
        codeOnly
      ),
      false,
      'Read-Only Red Line: 0 draggable / drag-to-mutate handlers in kanban-stage.ts'
    )
    assert.equal(
      /\bsetInterval\s*\(/.test(codeOnly),
      false,
      'Zero-Polling Red Line: 0 setInterval calls in kanban-stage.ts'
    )

    const mod = await loadKanbanStageModule()
    await withIsolatedKanbanDom({ hidden: false, reducedMotion: false }, async ({
      host,
      rafQueue,
      getScheduledRafCount,
      stepRaf
    }) => {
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
            seq: 641,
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
          seq: 641,
          width: 820,
          locale: 'en',
          msg: getMessages('en')
        })
        await waitForCondition(() => host.textContent.includes(xssTaskTitle), 450)

        assert.equal(host.walk((n) => n.tagName === 'SCRIPT').length, 0)
        assert.equal(host.walk((n) => n.tagName === 'IMG' && n.hasAttribute('onerror')).length, 0)
        assert.equal(host.walk((n) => n.tagName === 'SVG' && n.hasAttribute('onload')).length, 0)
        assert.equal(host.querySelectorAll('[draggable="true"]').length, 0)
        assert.ok(host.textContent.includes(xssBotName))
        assert.ok(host.textContent.includes(xssTaskTitle))
        assert.ok(host.textContent.includes(xssQuestion))

        for (const seq of [642, 643]) {
          ctrl.update({
            groups: [grp],
            bots: [{ ...bot, lastActivityAt: BASE_NOW + seq * 100 }],
            seq,
            width: 820,
            locale: 'en',
            msg: getMessages('en')
          })
        }
        host.querySelector('[data-kanban-bot-nav="bot-xss-kb"]')?.dispatchClick()
        host.querySelector('[data-kanban-tab="done"]')?.dispatchClick()
        host.querySelector('[data-kanban-history-btn="bot-xss-kb"]')?.dispatchClick()
        await sleep(50)

        ctrl.setHidden(true)
        ctrl.setHidden(false)
        for (let i = 0; i < 6; i += 1) stepRaf(200)

        assert.equal(rafQueue.length, 0, 'Must never leave a persistent rAF loop running')
        assert.equal(getScheduledRafCount(), 0, 'Steady-state updates must maintain 0-rAF')
      } finally {
        ctrl.dispose()
      }
    })
  })

  it('6.5 enforces CSS container-type, @container 740px/520px, Tonal Layering L0/L1/L2, 48px collapsed sidebar, 5 themes, a11y, and anti-3-col/perf red lines', () => {
    assert.ok(fs.existsSync(KANBAN_STAGE_CSS_FILE), 'Missing src/panel/kanban-stage.css')
    const rawKanbanCss = fs.readFileSync(KANBAN_STAGE_CSS_FILE, 'utf8')
    assert.ok(rawKanbanCss.trim().length > 0)

    const indexHtml = fs.readFileSync(PANEL_INDEX_HTML_FILE, 'utf8')
    const hasKanbanLink =
      /<link\b[^>]*rel=["']stylesheet["'][^>]*href=["'](?:\.\/)?kanban-stage\.css["'][^>]*>/i.test(
        indexHtml
      ) ||
      /<link\b[^>]*href=["'](?:\.\/)?kanban-stage\.css["'][^>]*rel=["']stylesheet["'][^>]*>/i.test(
        indexHtml
      )
    assert.ok(hasKanbanLink, 'src/panel/index.html must link ./kanban-stage.css')

    const cleanCss = stripCssComments(rawKanbanCss)

    // Performance & visual red lines
    assert.equal(
      /(?:-webkit-)?backdrop-filter\s*:/i.test(cleanCss),
      false,
      'CSS Red Line: 0 backdrop-filter / -webkit-backdrop-filter in kanban-stage.css'
    )
    assert.equal(
      /\btransition(?:-property)?\s*:\s*[^;{}]*\ball\b/i.test(cleanCss),
      false,
      'CSS Red Line: 0 transition: all / transition-property: all in kanban-stage.css'
    )
    assert.equal(
      /\bfilter\s*:\s*url\s*\(|\bfeGaussianBlur\b/i.test(cleanCss),
      false,
      'CSS Red Line: 0 SVG filter url() / feGaussianBlur in kanban-stage.css'
    )

    // Anti-swimlane & anti-old-3-col-narrow-rail red lines (without blocking 48px collapsed sidebar)
    assert.equal(
      /data-kanban-empty-mask/.test(cleanCss),
      false,
      'V1 CSS Red Line: must remove old data-kanban-empty-mask 3-column rules'
    )
    assert.equal(
      /0\.85fr\s+1\.35fr\s+0\.85fr/.test(cleanCss),
      false,
      'V1 CSS Red Line: must remove old 0.85fr 1.35fr 0.85fr 3-column proportions'
    )
    assert.equal(
      /\.bf-kanban-lane\b|\.bf-kanban-columns\b|\.bf-kanban-col\b/.test(cleanCss),
      false,
      'V1 CSS Red Line: must remove legacy swimlane & 3-column CSS selectors'
    )
    // Anti-old-3-col-narrow-rail check: parse top-level tracks outside (...) so 2-track
    // collapsed sidebar rules like "grid-template-columns: 48px minmax(0, 1fr)" are allowed.
    for (const match of cleanCss.matchAll(/grid-template-columns\s*:\s*([^;{}]+)/gi)) {
      const declVal = match[1].trim()
      assert.equal(
        /\b(?:56px|44px)\b/.test(declVal),
        false,
        `V1 CSS Red Line: must remove 56px / 44px empty-column narrow rail ("${declVal}")`
      )
      // Replace parenthesized function arguments (e.g. minmax(0, 1fr)) before counting tracks
      let collapsedParens = declVal
      while (/\([^()]*\)/.test(collapsedParens)) {
        collapsedParens = collapsedParens.replace(/\([^()]*\)/g, '()')
      }
      const tracks = collapsedParens.split(/\s+/).filter(Boolean)
      assert.equal(
        tracks.length >= 3 && /\b48px\b/.test(declVal),
        false,
        `V1 CSS Red Line: must not use 48px as a 3-column empty-rail track ("${declVal}")`
      )
    }

    // V1 Required CSS architecture: Container Queries, Tonal Layering L0/L1/L2, 48px collapsed sidebar
    assert.match(
      cleanCss,
      /container-type\s*:\s*inline-size/,
      'V1 CSS must declare container-type: inline-size'
    )
    assert.match(
      cleanCss,
      /@container[^{]*\b(?:740|739)px\b/,
      'V1 CSS must declare @container rule for 740px breakpoint'
    )
    assert.match(
      cleanCss,
      /@container[^{]*\b(?:520|519)px\b/,
      'V1 CSS must declare @container rule for 520px breakpoint'
    )
    assert.match(
      cleanCss,
      /--bf-kb-[a-z-]*l0\b/i,
      'V1 CSS must define Tonal Layering L0 surface token (e.g. --bf-kb-surface-l0)'
    )
    assert.match(
      cleanCss,
      /--bf-kb-[a-z-]*l1\b/i,
      'V1 CSS must define Tonal Layering L1 surface token (e.g. --bf-kb-surface-l1)'
    )
    assert.match(
      cleanCss,
      /--bf-kb-[a-z-]*l2\b/i,
      'V1 CSS must define Tonal Layering L2 surface token (e.g. --bf-kb-surface-l2)'
    )

    // Accept either literal 48px inside [data-kanban-sidebar-collapsed="1"] rule OR var(--...) defined as 48px
    const collapsedBlocks = [
      ...cleanCss.matchAll(/\[data-kanban-sidebar-collapsed="1"\][^{]*\{([^}]*)\}/g)
    ].map((m) => m[1])
    assert.ok(
      collapsedBlocks.length > 0,
      'V1 CSS must include a [data-kanban-sidebar-collapsed="1"] rule block'
    )
    const hasDirect48px = collapsedBlocks.some((block) => /\b48px\b/.test(block))
    const hasVar48px = collapsedBlocks.some((block) =>
      [...block.matchAll(/var\(\s*(--[a-zA-Z0-9_-]+)/g)].some((vm) =>
        new RegExp(`${vm[1]}\\s*:\\s*48px\\b`).test(cleanCss)
      )
    )
    assert.ok(
      hasDirect48px || hasVar48px,
      'V1 CSS must style [data-kanban-sidebar-collapsed="1"] to 48px (literal or CSS var = 48px)'
    )

    // 5-theme parity & accessibility media queries
    for (const theme of ['follow', 'glass-light', 'glass-dark', 'terminal', 'cvd']) {
      assert.match(
        cleanCss,
        new RegExp(`data-bf-theme="${theme}"`),
        `kanban-stage.css must support ${theme} theme`
      )
    }
    assert.match(cleanCss, /@media\s*\(\s*prefers-reduced-motion\s*:\s*reduce\s*\)/)
    assert.match(cleanCss, /@media\s*\(\s*prefers-reduced-transparency\s*:\s*reduce\s*\)/)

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

  it('6.6 enforces 11-locale parity for all V1 kanban i18n keys, 0 hardcoded UI copy in kanban-stage.ts, and 0 new permissions in orca-plugin.json', () => {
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

      const microFn = bundle.kanbanMicroCountsAriaLabel as (p: number, a: number, d: number) => string
      assert.equal(typeof microFn, 'function')
      const microRendered = microFn(2, 3, 4)
      assert.ok(microRendered.includes('2') && microRendered.includes('3') && microRendered.includes('4'))

      for (const [fnKey, arg, expectedSubstr] of [
        ['kanbanTruncatedMore', 5, '5'],
        ['kanbanIdleMenuBtn', 12, '12'],
        ['kanbanActiveExpandMore', 3, '3'],
        ['kanbanDoneViewAll', 7, '7'],
        ['kanbanDoneUnreadBadge', 2, '2'],
        ['kanbanScheduleDaily', '02:00', '02:00'],
        ['kanbanScheduleEveryMinutes', 15, '15'],
        ['kanbanScheduleWeekdays', '09:00', '09:00']
      ] as const) {
        const fn = bundle[fnKey] as (v: string | number) => string
        assert.equal(typeof fn, 'function', `${locale}.${fnKey} must be a function`)
        const rendered = fn(arg)
        assert.equal(typeof rendered, 'string')
        assert.ok(rendered.trim().length > 0, `${locale}.${fnKey} returned empty string`)
        assert.ok(
          rendered.includes(expectedSubstr),
          `${locale}.${fnKey}(${JSON.stringify(arg)}) "${rendered}" must include "${expectedSubstr}"`
        )
      }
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
      /['"](?:No data|no data|No items|No tasks|In Progress|All bots on standby|Standby Roster|Loading\.\.\.|Loading…|All active|Load earlier|Webhook trigger|Show \d+ more)['"]/.test(
        codeOnly
      ),
      false,
      'src/panel/kanban-stage.ts must contain 0 hardcoded English UI strings'
    )

    // Permissions Red Line: 0 new permissions in orca-plugin.json
    const manifest = JSON.parse(fs.readFileSync(MANIFEST_FILE, 'utf8')) as {
      capabilities: Array<{ kind: string }>
    }
    assert.deepEqual(
      manifest.capabilities.map((c) => c.kind),
      [...BASELINE_CAPABILITIES],
      'V1 must strictly preserve existing 4 capabilities with 0 new permissions'
    )
  })
})
