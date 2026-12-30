import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { describe, it } from 'node:test'
import type { OrcaWorkerApi, PluginEventName, PluginEvents } from 'orca/worker'
import * as orcaCliMod from './orca-cli.ts'
import { BoundedCliRunner, type CliExecJsonFn } from './orca-cli.ts'
import * as protocolMod from './protocol.ts'
import type {
  BotItemStatus,
  FleetBotItem,
  FleetBotNode,
  FleetPatch,
  FleetPeerEdge,
  FleetSnapshot,
  FleetWorkerNode,
  WorkerPrLink
} from './protocol.ts'
import { FleetEngine } from './worker.ts'

const SRC_DIR = path.dirname(new URL(import.meta.url).pathname)
const KANBAN_MODEL_FILE = path.join(SRC_DIR, 'kanban-model.ts')

const BASE_NOW = 1_766_900_000_000

const EXPECTED_BOT_NODE_KEYS = [
  'id',
  'dirName',
  'name',
  'agent',
  'workspaceListId',
  'path',
  'avatarKey',
  'avatarColor',
  'groupId',
  'groupLocked',
  'state',
  'unread',
  'needsYouCount',
  'needsYouItems',
  'waitingCount',
  'plannedCount',
  'inProgressCount',
  'waitingLabel',
  'peerEdges',
  'runningWorkerCount',
  'workers',
  'lastActivityAt',
  'justFinishedAt',
  'specialty'
].sort()

const EXPECTED_SNAPSHOT_KEYS = [
  'seq',
  'generatedAt',
  'groups',
  'bots',
  'recentCompletions',
  'summary',
  'autoBannerVisible',
  'expandedGroupId',
  'ownerAvatarDataUrl',
  'theme',
  'viewMode',
  'degraded'
].sort()

const EXPECTED_PATCH_BOT_KEYS = [
  'seq',
  'generatedAt',
  'updatedBots',
  'removedBotIds',
  'summary'
].sort()

const EXPECTED_PATCH_GROUP_KEYS = [
  'seq',
  'generatedAt',
  'updatedBots',
  'removedBotIds',
  'groups',
  'recentCompletions',
  'summary',
  'autoBannerVisible',
  'expandedGroupId',
  'ownerAvatarDataUrl',
  'theme',
  'viewMode'
].sort()

const EXPECTED_KANBAN_ITEM_KEYS = [
  'uid',
  'number',
  'status',
  'title',
  'doneMeans',
  'question',
  'waitText',
  'waitAt',
  'chatId',
  'chatKind',
  'prLink',
  'dispatchRefs',
  'createdAt',
  'updatedAt'
].sort()

const EXPECTED_AUTOMATION_KEYS = [
  'id',
  'botId',
  'name',
  'kind',
  'scheduleLabel',
  'nextRunAt'
].sort()

// ============================================================================
// Locked Item 1046 PR-A Contract Types
// ============================================================================

type FleetAutomationKind = 'schedule' | 'event' | 'once'
type FleetAutomationStatus = 'ok' | 'stale' | 'unsupported' | 'empty'

interface FleetKanbanItem {
  uid: string
  number: number | null
  status: BotItemStatus
  title: string
  doneMeans: string | null
  question: string | null
  waitText: string | null
  waitAt: number | null
  chatId: string | null
  chatKind: string | null
  prLink: WorkerPrLink | null
  dispatchRefs: string[]
  createdAt: number | null
  updatedAt: number
}

interface FleetKanbanTruncatedCounts {
  planned: number
  inProgress: number
  waiting: number
  needsYou: number
}

interface FleetKanbanBotData {
  botId: string
  plannedItems: FleetKanbanItem[]
  inProgressItems: FleetKanbanItem[]
  waitingItems: FleetKanbanItem[]
  needsYouItems: FleetKanbanItem[]
  truncatedCounts: FleetKanbanTruncatedCounts
}

interface FleetAutomationItem {
  id: string
  botId: string
  name: string
  kind: FleetAutomationKind
  scheduleLabel: string
  nextRunAt: number | null
}

interface FleetKanbanDataResponse {
  generatedAt: number
  seq: number
  bots: Record<string, FleetKanbanBotData>
  automations: FleetAutomationItem[]
  automationsStatus: FleetAutomationStatus
}

interface FleetKanbanDoneItem {
  uid: string
  number: number | null
  title: string
  doneMeans: string | null
  chatId: string | null
  chatKind: string | null
  prLink: WorkerPrLink | null
  dispatchRefs: string[]
  createdAt: number | null
  updatedAt: number
  closedAt: number | null
}

interface FleetBotDoneHistoryResponse {
  ok: boolean
  botId: string
  items: FleetKanbanDoneItem[]
  nextCursor: string | null
  fromCache?: boolean
  error?: string
}

interface ExtendedParsedBotItem extends FleetBotItem {
  doneMeans?: string | null
  createdAt?: number | null
  dispatchRefs?: string[]
}

interface ParsedBotDoneItemsPage {
  items: FleetKanbanDoneItem[]
  nextCursor: string | null
}

interface FetchAutomationsResult {
  automations: FleetAutomationItem[]
  status: FleetAutomationStatus
}

type ParseAutomationsPayloadFn = (
  payload: unknown,
  knownBotIds?: ReadonlySet<string>
) => FleetAutomationItem[]

type FetchAutomationsLocalFn = (
  runner: BoundedCliRunner,
  knownBotIds?: ReadonlySet<string>
) => Promise<FetchAutomationsResult>

type ParseBotDoneItemsPayloadFn = (payload: unknown) => ParsedBotDoneItemsPage

type FetchBotDoneItemsLocalFn = (
  runner: BoundedCliRunner,
  botName: string,
  options?: { limit?: number; cursor?: string }
) => Promise<ParsedBotDoneItemsPage>

type KanbanCardOrigin =
  | 'item'
  | 'automation'
  | 'synthetic_worker'
  | 'synthetic_bot'
  | 'synthetic_peer_wait'
  | 'done_item'

type KanbanActiveTier = 'needs_you' | 'error' | 'running' | 'waiting'

interface KanbanCard {
  id: string
  column: 'planned' | 'active' | 'done'
  origin: KanbanCardOrigin
  title: string
  tier?: KanbanActiveTier
  item?: FleetKanbanItem | null
  doneItem?: FleetKanbanDoneItem | null
  automation?: FleetAutomationItem | null
  attachedWorkers: FleetWorkerNode[]
  attachedPeerEdges: FleetPeerEdge[]
  worker?: FleetWorkerNode | null
  peerEdge?: FleetPeerEdge | null
}

interface BotKanbanColumns {
  botId: string
  planned: KanbanCard[]
  active: KanbanCard[]
  done: KanbanCard[]
  unattributed: KanbanCard[]
}

interface BuildBotKanbanColumnsInput {
  bot: FleetBotNode
  botData?: FleetKanbanBotData | null
  automations?: readonly FleetAutomationItem[]
  doneItems?: readonly FleetKanbanDoneItem[]
  activeChatSessionId?: string | null
}

type BuildBotKanbanColumnsFn = (input: BuildBotKanbanColumnsInput) => BotKanbanColumns

// ============================================================================
// Helpers & Deterministic Factories
// ============================================================================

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

async function flushMicrotasks(): Promise<void> {
  for (let i = 0; i < 16; i += 1) {
    await Promise.resolve()
  }
}

function requireExport<T>(mod: Record<string, unknown>, name: string, filePath: string): T {
  assert.ok(
    Object.prototype.hasOwnProperty.call(mod, name) && mod[name] !== undefined,
    `Missing required export "${name}" in ${filePath}`
  )
  return mod[name] as T
}

async function loadKanbanModelModule(): Promise<{
  buildBotKanbanColumns: BuildBotKanbanColumnsFn
}> {
  assert.ok(fs.existsSync(KANBAN_MODEL_FILE), 'Missing required module src/kanban-model.ts')
  const moduleUrl = new URL('./kanban-model.ts', import.meta.url).href
  const mod = (await import(moduleUrl)) as Record<string, unknown>
  return {
    buildBotKanbanColumns: requireExport<BuildBotKanbanColumnsFn>(
      mod,
      'buildBotKanbanColumns',
      'src/kanban-model.ts'
    )
  }
}

function stripJsComments(source: string): string {
  return source
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/(^|[^:\\])\/\/.*$/gm, '$1')
}

interface TestBotSpec {
  id: string
  dir: string
  name: string
  agent?: string
  specialty?: string
}

async function withFleetEngine(
  botSpecs: readonly TestBotSpec[],
  nowRef: { value: number },
  cliExecFn: CliExecJsonFn,
  run: (ctx: {
    engine: FleetEngine
    botsRoot: string
    botPaths: Map<string, string>
    posts: Array<{ event: string; payload: unknown }>
    hasRpc: (name: string) => boolean
    emit: <K extends PluginEventName>(ev: K, payload: PluginEvents[K]) => void
    request: <T = unknown>(name: string, input?: unknown, panelId?: string) => Promise<T>
  }) => Promise<void>
): Promise<void> {
  const botsRoot = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'orca-fleet-kanban-')))
  const botPaths = new Map<string, string>()
  const workspaces = botSpecs.map((spec, idx) => {
    const dir = path.join(botsRoot, spec.dir)
    fs.mkdirSync(dir, { recursive: true })
    fs.writeFileSync(
      path.join(dir, 'bot.json'),
      JSON.stringify({ id: spec.id, name: spec.name, agent: spec.agent ?? 'codex' })
    )
    fs.writeFileSync(
      path.join(dir, 'SOUL.md'),
      `# ${spec.name}\n${spec.specialty ?? `Owns domain ${spec.id}`}`
    )
    botPaths.set(spec.id, dir)
    return {
      id: `folder:${spec.id}`,
      kind: 'folder' as const,
      name: spec.name,
      path: dir,
      branch: null,
      hostId: 'local',
      status: {
        state: 'inactive' as const,
        unread: false,
        terminalCount: 0,
        lastActivityAt: nowRef.value - (idx + 1) * 1_500
      }
    }
  })

  const storage = new Map<string, unknown>()
  const events = new Map<string, Array<(p: unknown) => void>>()
  const rpcs = new Map<string, (input: unknown, ctx: unknown) => unknown>()
  const posts: Array<{ event: string; payload: unknown }> = []
  const noop = { dispose() {} }

  const orca = {
    api: { major: 1, minor: 10 },
    grantedCapabilities: ['workspace:read', 'workspace:write', 'agent:read', 'storage:own'],
    log() {},
    commands: { register: () => noop },
    hooks: { on: () => noop },
    events: {
      on: (ev: string, fn: (p: unknown) => void) => {
        events.set(ev, [...(events.get(ev) ?? []), fn])
        return noop
      }
    },
    panels: {
      handle: (name: string, fn: (input: unknown, ctx: unknown) => unknown) => {
        rpcs.set(name, fn)
        return noop
      },
      post: (event: string, payload: unknown) => {
        posts.push({ event, payload })
      }
    },
    storage: {
      get: async (k: string) => (storage.get(k) ?? null) as never,
      set: async (k: string, v: unknown) => {
        storage.set(k, v)
      },
      delete: async (k: string) => {
        storage.delete(k)
      },
      keys: async () => [...storage.keys()],
      onDidChange: () => noop
    },
    settings: { get: async () => ({}), set: async () => {}, onDidChange: () => noop },
    secrets: { get: async () => null, set: async () => {}, delete: async () => {} },
    host: {
      has: (m: string) =>
        ['workspace.list', 'workspace.open', 'agents.list', 'terminal.focus'].includes(m),
      call: async (m: string) => {
        if (m === 'workspace.list') {
          return { workspaces, truncated: false, statusTruncated: false }
        }
        if (m === 'agents.list') return { agents: [] }
        if (m === 'workspace.open') return { opened: true }
        return {}
      }
    }
  } as unknown as OrcaWorkerApi

  const engine = new FleetEngine(orca, {
    botsRoot,
    enableWatchers: false,
    now: () => nowRef.value,
    patchDebounceMs: 10,
    reconcileIntervalMs: 60_000,
    cliExecFn
  })

  try {
    await engine.start()
    await run({
      engine,
      botsRoot,
      botPaths,
      posts,
      hasRpc: (name) => rpcs.has(name),
      emit: (ev, payload) => {
        for (const fn of events.get(ev) ?? []) fn(payload)
      },
      request: async <T = unknown>(
        name: string,
        input?: unknown,
        panelId = 'panel-kanban-1'
      ): Promise<T> => {
        const fn = rpcs.get(name)
        assert.ok(fn, `Missing RPC handler "${name}"`)
        return (await fn(input, {
          panel: { id: panelId, surface: 'panel', contributionId: 'fleet' },
          signal: new AbortController().signal
        })) as T
      }
    })
  } finally {
    engine.dispose()
    fs.rmSync(botsRoot, { recursive: true, force: true })
  }
}

function makeRawOpenItem(overrides: {
  uid: string
  number: number
  status: 'planned' | 'in_progress' | 'waiting' | 'needs_you'
  title: string
  doneMeans?: string | null
  description?: string | null
  question?: string | { eventId: string; text: string } | null
  wait?: { text: string; at: number | null } | null
  chat?: { id: string; kind: string } | null
  links?: Array<Record<string, unknown>>
  createdAt?: number | null
  updatedAt?: number
}) {
  return {
    uid: overrides.uid,
    number: overrides.number,
    status: overrides.status,
    title: overrides.title,
    doneMeans: overrides.doneMeans !== undefined ? overrides.doneMeans : 'Contract verified cleanly',
    description: overrides.description !== undefined ? overrides.description : null,
    question: overrides.question !== undefined ? overrides.question : null,
    wait: overrides.wait !== undefined ? overrides.wait : null,
    chat: overrides.chat !== undefined ? overrides.chat : { id: `chat-${overrides.uid}`, kind: 'side' },
    links: overrides.links ?? [],
    createdAt: overrides.createdAt !== undefined ? overrides.createdAt : BASE_NOW - 72_000,
    updatedAt: overrides.updatedAt ?? BASE_NOW - 8_400
  }
}

function makeRawDoneItem(overrides: {
  uid: string
  number: number
  title: string
  doneMeans?: string | null
  description?: string | null
  chatId?: string | null
  chatKind?: string | null
  links?: Array<Record<string, unknown>>
  createdAt?: number | null
  updatedAt?: number
  closedAt?: number | null
}) {
  return {
    uid: overrides.uid,
    number: overrides.number,
    status: 'done',
    title: overrides.title,
    doneMeans: overrides.doneMeans !== undefined ? overrides.doneMeans : 'Merged and verified',
    description: overrides.description !== undefined ? overrides.description : null,
    chat:
      overrides.chatId === null
        ? null
        : {
            id: overrides.chatId ?? `chat-done-${overrides.uid}`,
            kind: overrides.chatKind ?? 'side'
          },
    links: overrides.links ?? [],
    createdAt: overrides.createdAt !== undefined ? overrides.createdAt : BASE_NOW - 180_000,
    updatedAt: overrides.updatedAt ?? BASE_NOW - 35_000,
    closedAt: overrides.closedAt !== undefined ? overrides.closedAt : BASE_NOW - 34_000
  }
}

function makeRawAutomation(overrides: {
  id: string
  name: string
  botId: string | null
  enabled?: boolean
  prompt?: string
  rrule?: string | null
  on?: Array<Record<string, unknown>>
  once?: { by: number } | null
  nextRunAt?: number | null
}) {
  return {
    id: overrides.id,
    name: overrides.name,
    prompt: overrides.prompt ?? 'SENTINEL_AUTOMATION_PROMPT_DO_NOT_LEAK',
    bot:
      overrides.botId === null
        ? null
        : { botId: overrides.botId, runsIn: 'new-chat', resultsTo: 'home' },
    enabled: overrides.enabled ?? true,
    rrule: overrides.rrule !== undefined ? overrides.rrule : '25 9,13,17,21 * * *',
    ...(overrides.on ? { on: overrides.on } : {}),
    ...(overrides.once ? { once: overrides.once } : {}),
    nextRunAt: overrides.nextRunAt !== undefined ? overrides.nextRunAt : BASE_NOW + 3_600_000,
    createdAt: BASE_NOW - 900_000,
    updatedAt: BASE_NOW - 120_000
  }
}

function makeKanbanItem(
  overrides: Partial<FleetKanbanItem> & { uid: string; status: BotItemStatus }
): FleetKanbanItem {
  return {
    uid: overrides.uid,
    number: overrides.number !== undefined ? overrides.number : 107,
    status: overrides.status,
    title: overrides.title ?? `Task ${overrides.uid}`,
    doneMeans: overrides.doneMeans !== undefined ? overrides.doneMeans : 'Tests green',
    question: overrides.question !== undefined ? overrides.question : null,
    waitText: overrides.waitText !== undefined ? overrides.waitText : null,
    waitAt: overrides.waitAt !== undefined ? overrides.waitAt : null,
    chatId: overrides.chatId !== undefined ? overrides.chatId : `sess-${overrides.uid}`,
    chatKind: overrides.chatKind !== undefined ? overrides.chatKind : 'side',
    prLink: overrides.prLink !== undefined ? overrides.prLink : null,
    dispatchRefs: overrides.dispatchRefs ?? [],
    createdAt: overrides.createdAt !== undefined ? overrides.createdAt : BASE_NOW - 95_000,
    updatedAt: overrides.updatedAt ?? BASE_NOW - 11_000
  }
}

function makeBotNode(overrides: Partial<FleetBotNode> & { id: string; name: string }): FleetBotNode {
  return {
    id: overrides.id,
    dirName: overrides.dirName ?? overrides.id,
    name: overrides.name,
    agent: overrides.agent ?? 'codex',
    workspaceListId: overrides.workspaceListId ?? `folder:${overrides.id}`,
    path: overrides.path ?? `/bots/${overrides.id}`,
    avatarKey: overrides.avatarKey ?? null,
    avatarColor: overrides.avatarColor ?? '#3b82f6',
    groupId: overrides.groupId ?? 'grp-ops',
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
    lastActivityAt: overrides.lastActivityAt ?? BASE_NOW - 4_000,
    justFinishedAt: overrides.justFinishedAt ?? null,
    specialty: overrides.specialty ?? 'Backend contract verification'
  }
}

function makeWorkerNode(
  overrides: Partial<FleetWorkerNode> & { id: string }
): FleetWorkerNode {
  return {
    id: overrides.id,
    workspaceListId: overrides.workspaceListId ?? `ws-${overrides.id}`,
    worktreeId: overrides.worktreeId ?? `wt-${overrides.id}`,
    path: overrides.path ?? `/worktrees/${overrides.id}`,
    name: overrides.name ?? `worker-${overrides.id}`,
    repo: overrides.repo ?? 'orca-bot-fleet',
    branch: overrides.branch ?? `feat/${overrides.id}`,
    agent: overrides.agent ?? 'codex',
    state: overrides.state ?? 'working',
    taskTitle: overrides.taskTitle ?? `Execute ${overrides.id}`,
    terminalId: overrides.terminalId ?? null,
    dispatchId: overrides.dispatchId !== undefined ? overrides.dispatchId : `ctx_${overrides.id}`,
    taskId: overrides.taskId !== undefined ? overrides.taskId : `task_${overrides.id}`,
    originChatId: overrides.originChatId !== undefined ? overrides.originChatId : null,
    prLink: overrides.prLink !== undefined ? overrides.prLink : null,
    lastActivityAt: overrides.lastActivityAt ?? BASE_NOW - 2_500
  }
}

function makeEmptyBotData(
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

function getActiveTierRank(card: KanbanCard): number {
  if (card.tier === 'needs_you' || card.tier === 'error') return 0
  if (card.tier === 'running') return 1
  if (card.tier === 'waiting') return 2
  assert.fail(`Active card "${card.id}" missing valid tier (got ${String(card.tier)})`)
}

// ============================================================================
// 4.0 PR-A Scope Invariants & Anti-Regression Isolation
// ============================================================================

describe('PR-A 4.0: scope invariants, zero schema drift, non-kanban & hidden isolation', () => {
  it('exports 4 FLEET_VIEW_MODES including kanban and preserves exact FleetBotNode / FleetSnapshot / FleetPatch field sets', async () => {
    assert.deepEqual([...protocolMod.FLEET_VIEW_MODES], ['deck', 'office', 'gantry', 'kanban', 'state'])
    assert.equal(protocolMod.validateFleetViewMode('kanban'), 'deck')

    const nowRef = { value: BASE_NOW }
    await withFleetEngine(
      [{ id: 'bot-atlas', dir: 'atlas', name: 'Atlas Ops' }],
      nowRef,
      async () => ({ ok: true, result: { worktrees: [], workers: [], items: [], messages: [] } }),
      async ({ engine, posts, request }) => {
        const snap = (await request('fleet.connect', { visible: true })) as FleetSnapshot
        assert.deepEqual(Object.keys(snap).sort(), EXPECTED_SNAPSHOT_KEYS)
        assert.equal(snap.bots.length, 1)
        assert.deepEqual(Object.keys(snap.bots[0]).sort(), EXPECTED_BOT_NODE_KEYS)

        // Flush any startup groups-dirty state so the next patch is strictly a bot-only patch
        engine.flushPatchNow()
        posts.length = 0

        // Trigger a bot-only patch and verify FleetPatch keys have zero extra fields
        engine.applyOpenItems(
          'bot-atlas',
          orcaCliMod.parseBotOpenItemsPayload({
            ok: true,
            result: {
              items: [
                makeRawOpenItem({
                  uid: 'item-inv-1',
                  number: 41,
                  status: 'planned',
                  title: 'Keep snapshot schema untouched'
                })
              ]
            }
          }),
          nowRef.value + 10
        )
        engine.flushPatchNow()
        const botPatch = posts.at(-1)?.payload as FleetPatch
        assert.ok(botPatch, 'Expected flushed FleetPatch after applyOpenItems')
        assert.deepEqual(Object.keys(botPatch).sort(), EXPECTED_PATCH_BOT_KEYS)
        assert.deepEqual(Object.keys(botPatch.updatedBots[0]).sort(), EXPECTED_BOT_NODE_KEYS)

        // Trigger a groups/theme patch and verify FleetPatch keys remain untouched
        await request('fleet.setTheme', { theme: 'glass-dark' })
        engine.flushPatchNow()
        const groupPatch = posts.at(-1)?.payload as FleetPatch
        assert.ok(groupPatch, 'Expected flushed FleetPatch after setTheme')
        assert.deepEqual(Object.keys(groupPatch).sort(), EXPECTED_PATCH_GROUP_KEYS)
      }
    )
  })

  it('keeps 30-Bot FleetSnapshot strictly < 48 KiB and issues 0 automations list CLI calls across deck, office, and gantry views', async () => {
    const nowRef = { value: BASE_NOW }
    const bots30: TestBotSpec[] = Array.from({ length: 30 }, (_, i) => ({
      id: `bot-load-${i + 1}`,
      dir: `load-${i + 1}`,
      name: `Fleet Load Bot ${i + 1}`,
      specialty: `Manages domain segment ${i + 1}`
    }))
    const cliLog: string[][] = []

    await withFleetEngine(
      bots30,
      nowRef,
      async (args) => {
        cliLog.push([...args])
        return { ok: true, result: { worktrees: [], workers: [], items: [], messages: [] } }
      },
      async ({ engine, botPaths, request }) => {
        await request('fleet.connect', { visible: true })

        // Load heavy open items (16 per bucket with large descriptions/reports) into memory for all 30 bots
        for (let b = 0; b < bots30.length; b += 1) {
          const spec = bots30[b]
          const rawItems = []
          for (let k = 0; k < 16; k += 1) {
            rawItems.push(
              makeRawOpenItem({
                uid: `load-${b}-p-${k}`,
                number: 100 + k,
                status: 'planned',
                title: `Planned backlog task ${b}-${k} with realistic title`,
                description: 'D'.repeat(2_000),
                links: [
                  {
                    kind: 'dispatch',
                    ref: `ctx_load_${b}_${k}`,
                    report: { body: 'R'.repeat(3_000) }
                  }
                ]
              }),
              makeRawOpenItem({
                uid: `load-${b}-ip-${k}`,
                number: 200 + k,
                status: 'in_progress',
                title: `Active task ${b}-${k} running in pipeline`,
                description: 'D'.repeat(2_000)
              }),
              makeRawOpenItem({
                uid: `load-${b}-w-${k}`,
                number: 300 + k,
                status: 'waiting',
                title: `Waiting task ${b}-${k}`,
                wait: { text: `Waiting on external review ${k}`, at: nowRef.value - 5_000 }
              })
            )
          }
          engine.applyOpenItems(
            spec.id,
            orcaCliMod.parseBotOpenItemsPayload({ ok: true, result: { items: rawItems } }),
            nowRef.value + 50
          )
        }

        // Attach worktree sessions for all 30 bots
        engine.applyWorktreePsSnapshot(
          bots30.map((spec, i) => ({
            worktreeId: `folder:${spec.id}`,
            path: botPaths.get(spec.id)!,
            displayName: spec.name,
            repo: 'Bots',
            branch: null,
            botName: spec.name,
            botHome: true,
            status: i < 5 ? 'working' : 'done',
            unread: false,
            lastActivityAt: nowRef.value - (i + 1) * 1_000,
            prLink: null,
            agents: [
              {
                state: (i < 5 ? 'working' : 'done') as 'working' | 'done',
                outcome: null,
                agentType: 'codex',
                taskTitle: null,
                displayName: null,
                conversationName: null,
                paneKey: null,
                orcaSessionId: `sess-load-${i + 1}`,
                updatedAt: nowRef.value - (i + 1) * 1_000
              }
            ]
          })),
          [],
          nowRef.value + 60
        )

        for (const mode of ['deck', 'office', 'gantry'] as const) {
          const res = (await request('fleet.setViewMode', { viewMode: mode })) as {
            ok: boolean
            viewMode: string
          }
          assert.equal(res.ok, true)
          const snap = (await request('fleet.snapshot', { forceRefresh: true })) as FleetSnapshot
          assert.equal(snap.viewMode, 'deck')
          assert.equal(snap.bots.length, 30)
          const bytes = Buffer.byteLength(JSON.stringify(snap), 'utf8')
          assert.ok(
            bytes < 48 * 1024,
            `30-Bot FleetSnapshot in "${mode}" view exceeded 48 KiB budget: ${bytes} bytes`
          )
        }

        const automationCalls = cliLog.filter((args) => args[0] === 'automations')
        assert.equal(
          automationCalls.length,
          0,
          `Expected 0 automations CLI calls outside Kanban, got ${automationCalls.length}`
        )
      }
    )
  })

  it('spawns strictly 0 CLI processes while panel is hidden even under Layer 0 events and WAL doorbells', async () => {
    const nowRef = { value: BASE_NOW }
    const cliLog: string[][] = []

    await withFleetEngine(
      [{ id: 'bot-stealth', dir: 'stealth', name: 'Stealth Bot' }],
      nowRef,
      async (args) => {
        cliLog.push([...args])
        return { ok: true, result: { worktrees: [], workers: [], items: [], messages: [] } }
      },
      async ({ engine, emit, request }) => {
        await request('fleet.connect', { visible: false })
        await request('fleet.ping', { visible: false })

        emit('agent.status.changed', {
          workspaceListId: 'folder:bot-stealth',
          workspaceId: 'folder:bot-stealth',
          state: 'working',
          receivedAt: nowRef.value + 1_000
        } as PluginEvents['agent.status.changed'])
        emit('agent.status.changed', {
          workspaceListId: 'folder:bot-stealth',
          workspaceId: 'folder:bot-stealth',
          state: 'done',
          mainAgent: { state: 'done', outcome: 'success' },
          receivedAt: nowRef.value + 2_000
        } as PluginEvents['agent.status.changed'])

        engine.handleWalDoorbellEvent('bot-items.sqlite-wal', 5)
        engine.handleWalDoorbellEvent('orchestration.db-wal', 5)
        await flushMicrotasks()

        assert.equal(
          cliLog.length,
          0,
          `Hidden panel must spawn 0 CLI calls, saw ${JSON.stringify(cliLog)}`
        )
      }
    )
  })
})

// ============================================================================
// 4.1 RPC 1: fleet.kanbanData
// ============================================================================

describe('PR-A 4.1: fleet.kanbanData projection, whitelist, caps, automations, perf & size budget', () => {
  it('supports default / {} / includeAutomations:true|false, enforces 12-item bucket cap + exact truncatedCounts, whitelist fields, truncation, and zero secret leakage', async () => {
    const nowRef = { value: BASE_NOW }
    const cliLog: string[][] = []
    const DESC_SENTINEL = 'SENTINEL_ITEM_DESCRIPTION_LEAK_99182'
    const REPORT_SENTINEL = 'SENTINEL_REPORT_BODY_LEAK_77412'
    const PROMPT_SENTINEL = 'SENTINEL_AUTOMATION_PROMPT_LEAK_55309'

    await withFleetEngine(
      [
        { id: 'bot-atlas', dir: 'atlas', name: 'Atlas Ops' },
        { id: 'bot-beacon', dir: 'beacon', name: 'Beacon QA' }
      ],
      nowRef,
      async (args) => {
        cliLog.push([...args])
        if (args[0] === 'automations' && args[1] === 'list') {
          return {
            ok: true,
            result: {
              automations: [
                makeRawAutomation({
                  id: 'auto-keep-1',
                  name: `Schedule-${'A'.repeat(95)}`,
                  botId: 'bot-atlas',
                  enabled: true,
                  prompt: PROMPT_SENTINEL,
                  rrule: `FREQ=WEEKLY;BYDAY=MO,TU,WE,TH,FR;BYHOUR=9,13,17;BYMINUTE=25;COMMENT=${'X'.repeat(60)}`,
                  nextRunAt: nowRef.value + 180_000
                }),
                makeRawAutomation({
                  id: 'auto-disabled-2',
                  name: 'Disabled Nightly',
                  botId: 'bot-atlas',
                  enabled: false,
                  prompt: PROMPT_SENTINEL
                }),
                makeRawAutomation({
                  id: 'auto-null-bot-3',
                  name: 'Orphan Null Bot',
                  botId: null,
                  enabled: true,
                  prompt: PROMPT_SENTINEL
                }),
                makeRawAutomation({
                  id: 'auto-ghost-bot-4',
                  name: 'Ghost Missing Bot',
                  botId: 'bot-nonexistent-999',
                  enabled: true,
                  prompt: PROMPT_SENTINEL
                })
              ]
            }
          }
        }
        return { ok: true, result: { worktrees: [], workers: [], items: [], messages: [] } }
      },
      async ({ engine, request }) => {
        await request('fleet.connect', { visible: true })

        // Seed Atlas with 15 planned, 13 in_progress, 9 waiting, 14 needs_you (and rich truncation/leak fixtures)
        const rawAtlasItems = [
          ...Array.from({ length: 15 }, (_, i) =>
            makeRawOpenItem({
              uid: `atlas-plan-${i + 1}`,
              number: 500 + i + 1,
              status: 'planned',
              title: i === 0 ? `PlanTitle-${'T'.repeat(150)}` : `Planned task #${i + 1}`,
              doneMeans: i === 0 ? `DoneMeans-${'M'.repeat(150)}` : i === 1 ? null : `Acceptance #${i + 1}`,
              description: `${DESC_SENTINEL}-${i}`,
              chat: i === 1 ? null : { id: `chat-plan-${i + 1}`, kind: 'side' },
              links: [
                ...Array.from({ length: 10 }, (__, d) => ({
                  kind: 'dispatch',
                  ref: `ctx_plan_${i}_${d + 1}`,
                  report: { body: `${REPORT_SENTINEL}-${i}-${d}` }
                })),
                { kind: 'pr', ref: 'https://github.com/acme/repo/pull/412' }
              ],
              createdAt: nowRef.value - 200_000 + i * 100,
              updatedAt: nowRef.value - 10_000 + i * 100
            })
          ),
          ...Array.from({ length: 13 }, (_, i) =>
            makeRawOpenItem({
              uid: `atlas-ip-${i + 1}`,
              number: 600 + i + 1,
              status: 'in_progress',
              title: `In-progress task #${i + 1}`,
              description: DESC_SENTINEL,
              links: [{ kind: 'dispatch', ref: `ctx_ip_${i + 1}`, report: { body: REPORT_SENTINEL } }]
            })
          ),
          ...Array.from({ length: 9 }, (_, i) =>
            makeRawOpenItem({
              uid: `atlas-wait-${i + 1}`,
              number: 700 + i + 1,
              status: 'waiting',
              title: `Waiting task #${i + 1}`,
              wait: {
                text: i === 0 ? `WaitNote-${'W'.repeat(170)}` : `Waiting for Beacon #${i + 1}`,
                at: i === 0 ? nowRef.value - 14_000 : null
              },
              description: DESC_SENTINEL
            })
          ),
          ...Array.from({ length: 14 }, (_, i) =>
            makeRawOpenItem({
              uid: `atlas-ny-${i + 1}`,
              number: 800 + i + 1,
              status: 'needs_you',
              title: `Needs-you item #${i + 1}`,
              question:
                i === 0
                  ? { eventId: 'ev_q_1', text: `Question-${'Q'.repeat(200)}` }
                  : `Approve step #${i + 1}?`,
              description: DESC_SENTINEL
            })
          )
        ]

        engine.applyOpenItems(
          'bot-atlas',
          orcaCliMod.parseBotOpenItemsPayload({ ok: true, result: { items: rawAtlasItems } }),
          nowRef.value + 100
        )

        cliLog.length = 0

        // 1. includeAutomations: false -> 0 CLI calls of any kind, safe empty automations state, < 50ms
        const t0 = performance.now()
        const resNoAuto = (await request('fleet.kanbanData', {
          includeAutomations: false
        })) as FleetKanbanDataResponse
        const elapsedNoAuto = performance.now() - t0

        assert.equal(cliLog.length, 0, 'includeAutomations:false must spawn 0 CLI calls')
        assert.ok(elapsedNoAuto < 50, `fleet.kanbanData took ${elapsedNoAuto.toFixed(1)}ms (>= 50ms)`)
        assert.deepEqual(resNoAuto.automations, [])
        assert.equal(resNoAuto.automationsStatus, 'empty')
        assert.equal(typeof resNoAuto.generatedAt, 'number')
        assert.equal(typeof resNoAuto.seq, 'number')

        // Check per-bot projection, 12-item caps & exact overflow counts
        const atlas = resNoAuto.bots['bot-atlas']
        const beacon = resNoAuto.bots['bot-beacon']
        assert.ok(atlas, 'Expected bot-atlas entry in bots Record')
        assert.ok(beacon, 'Expected bot-beacon entry in bots Record')
        assert.equal(atlas.botId, 'bot-atlas')
        assert.equal(atlas.plannedItems.length, 12)
        assert.equal(atlas.inProgressItems.length, 12)
        assert.equal(atlas.waitingItems.length, 9)
        assert.equal(atlas.needsYouItems.length, 12)
        assert.deepEqual(atlas.truncatedCounts, {
          planned: 3,
          inProgress: 1,
          waiting: 0,
          needsYou: 2
        })

        // Verify strict whitelist keys, truncation limits, dispatchRefs cap 8, and nullable fields
        const firstPlanned = atlas.plannedItems.find((x) => x.uid === 'atlas-plan-1')
        assert.ok(firstPlanned, 'Expected atlas-plan-1 in plannedItems')
        assert.deepEqual(Object.keys(firstPlanned).sort(), EXPECTED_KANBAN_ITEM_KEYS)
        assert.ok(Array.from(firstPlanned.title).length <= 120, 'title must be <= 120 chars')
        assert.ok(
          firstPlanned.doneMeans !== null && Array.from(firstPlanned.doneMeans).length <= 120,
          'doneMeans must be <= 120 chars'
        )
        assert.equal(firstPlanned.dispatchRefs.length, 8, 'dispatchRefs must be capped at 8')
        assert.deepEqual(firstPlanned.prLink, {
          label: 'PR #412',
          url: 'https://github.com/acme/repo/pull/412'
        })

        const secondPlanned = atlas.plannedItems.find((x) => x.uid === 'atlas-plan-2')
        assert.ok(secondPlanned)
        assert.equal(secondPlanned.doneMeans, null)
        assert.equal(secondPlanned.chatId, null)
        assert.equal(secondPlanned.chatKind, null)
        assert.equal(secondPlanned.question, null)
        assert.equal(secondPlanned.waitText, null)
        assert.equal(secondPlanned.waitAt, null)

        const firstWaiting = atlas.waitingItems.find((x) => x.uid === 'atlas-wait-1')
        assert.ok(firstWaiting)
        assert.ok(
          firstWaiting.waitText !== null && Array.from(firstWaiting.waitText).length <= 140,
          'waitText must be <= 140 chars'
        )
        assert.equal(firstWaiting.waitAt, nowRef.value - 14_000)

        const firstNeedsYou = atlas.needsYouItems.find((x) => x.uid === 'atlas-ny-1')
        assert.ok(firstNeedsYou)
        assert.ok(
          firstNeedsYou.question !== null && Array.from(firstNeedsYou.question).length <= 160,
          'question must be <= 160 chars'
        )

        // Strict non-leakage on item projection
        const noAutoJson = JSON.stringify(resNoAuto)
        assert.equal(noAutoJson.includes(DESC_SENTINEL), false, 'Must never leak item description')
        assert.equal(noAutoJson.includes(REPORT_SENTINEL), false, 'Must never leak report.body')
        assert.equal('description' in firstPlanned, false)
        assert.equal('report' in firstPlanned, false)
        assert.equal('links' in firstPlanned, false)

        // 2. Default (undefined) and {} and { includeAutomations: true } load & filter automations with 0 open-item CLI spawns
        const t1 = performance.now()
        const resDefault = (await request('fleet.kanbanData', undefined)) as FleetKanbanDataResponse
        const elapsedDefault = performance.now() - t1

        assert.ok(elapsedDefault < 50, `fleet.kanbanData default took ${elapsedDefault.toFixed(1)}ms`)
        const openItemSpawns = cliLog.filter(
          (args) => args[0] === 'bot' && args[1] === 'item' && args[2] === 'list'
        )
        assert.equal(openItemSpawns.length, 0, 'fleet.kanbanData must spawn 0 open-item CLI calls')
        assert.equal(resDefault.automationsStatus, 'ok')
        assert.equal(resDefault.automations.length, 1, 'Only enabled automation for existing bot kept')

        const keptAuto = resDefault.automations[0]
        assert.deepEqual(Object.keys(keptAuto).sort(), EXPECTED_AUTOMATION_KEYS)
        assert.equal(keptAuto.id, 'auto-keep-1')
        assert.equal(keptAuto.botId, 'bot-atlas')
        assert.equal(keptAuto.kind, 'schedule')
        assert.ok(Array.from(keptAuto.name).length <= 80, 'automation name must be <= 80 chars')
        assert.ok(
          keptAuto.scheduleLabel.length > 0 && Array.from(keptAuto.scheduleLabel).length <= 48,
          'automation scheduleLabel must be non-empty and <= 48 chars'
        )
        assert.equal(keptAuto.nextRunAt, nowRef.value + 180_000)
        assert.equal('prompt' in keptAuto, false, 'Automation projection must not contain prompt key')
        assert.equal(
          JSON.stringify(resDefault).includes(PROMPT_SENTINEL),
          false,
          'fleet.kanbanData must never leak automation prompt'
        )

        // Also verify {} and { includeAutomations: true } are accepted cleanly
        const resEmptyObj = (await request('fleet.kanbanData', {})) as FleetKanbanDataResponse
        assert.equal(resEmptyObj.automationsStatus, 'ok')
        assert.equal(resEmptyObj.automations.length, 1)

        const resExplicitTrue = (await request('fleet.kanbanData', {
          includeAutomations: true
        })) as FleetKanbanDataResponse
        assert.equal(resExplicitTrue.automationsStatus, 'ok')
        assert.equal(resExplicitTrue.automations.length, 1)
      }
    )
  })

  it('keeps 30-Bot high-pressure fleet.kanbanData response strictly under 96 KiB UTF-8 budget', async () => {
    const nowRef = { value: BASE_NOW }
    const bots30: TestBotSpec[] = Array.from({ length: 30 }, (_, i) => ({
      id: `bot-stress-${i + 1}`,
      dir: `stress-${i + 1}`,
      name: `Stress Bot ${i + 1}`
    }))
    const rawAutomations = bots30.map((spec, i) =>
      makeRawAutomation({
        id: `auto-stress-${i + 1}`,
        name: `Daily Sync Automation ${i + 1} ${'N'.repeat(90)}`,
        botId: spec.id,
        enabled: true,
        prompt: `SUPER_LONG_PROMPT_${i}_${'P'.repeat(6_000)}`,
        rrule: '25 9,13,17,21 * * *',
        nextRunAt: nowRef.value + (i + 1) * 60_000
      })
    )

    await withFleetEngine(
      bots30,
      nowRef,
      async (args) => {
        if (args[0] === 'automations' && args[1] === 'list') {
          return { ok: true, result: { automations: rawAutomations } }
        }
        return { ok: true, result: { worktrees: [], workers: [], items: [], messages: [] } }
      },
      async ({ engine, request }) => {
        await request('fleet.connect', { visible: true })

        // Load realistic 30-Bot stress data: 4 heavily overloaded bots (>12 in all 4 buckets)
        // + 26 bots with open items, every item carrying 4 KiB description & 5 KiB report.body
        // (unstripped payload would exceed 2 MiB; properly capped & whitelisted stays well under 96 KiB)
        for (let b = 0; b < bots30.length; b += 1) {
          const spec = bots30[b]
          const isOverloaded = b < 4
          const items = isOverloaded
            ? [
                ...Array.from({ length: 15 }, (_, k) =>
                  makeRawOpenItem({
                    uid: `s-${b}-p-${k}`,
                    number: 10 + k,
                    status: 'planned',
                    title: `Planned #${b}-${k}`,
                    doneMeans: null,
                    description: 'X'.repeat(4_000),
                    chat: { id: `c-${b}-p-${k}`, kind: 'side' },
                    links: [
                      {
                        kind: 'dispatch',
                        ref: `ctx_s_${b}_p_${k}`,
                        report: { body: 'Y'.repeat(5_000) }
                      }
                    ]
                  })
                ),
                ...Array.from({ length: 14 }, (_, k) =>
                  makeRawOpenItem({
                    uid: `s-${b}-ip-${k}`,
                    number: 40 + k,
                    status: 'in_progress',
                    title: `Active #${b}-${k}`,
                    doneMeans: null,
                    description: 'X'.repeat(4_000),
                    chat: { id: `c-${b}-ip-${k}`, kind: 'side' }
                  })
                ),
                ...Array.from({ length: 13 }, (_, k) =>
                  makeRawOpenItem({
                    uid: `s-${b}-w-${k}`,
                    number: 70 + k,
                    status: 'waiting',
                    title: `Waiting #${b}-${k}`,
                    doneMeans: null,
                    wait: { text: `Wait #${k}`, at: nowRef.value - 5_000 },
                    description: 'X'.repeat(4_000),
                    chat: { id: `c-${b}-w-${k}`, kind: 'side' }
                  })
                ),
                ...Array.from({ length: 13 }, (_, k) =>
                  makeRawOpenItem({
                    uid: `s-${b}-ny-${k}`,
                    number: 90 + k,
                    status: 'needs_you',
                    title: `NeedsYou #${b}-${k}`,
                    doneMeans: null,
                    question: `Confirm #${k}?`,
                    description: 'X'.repeat(4_000),
                    chat: { id: `c-${b}-ny-${k}`, kind: 'side' }
                  })
                )
              ]
            : [
                makeRawOpenItem({
                  uid: `s-${b}-p-0`,
                  number: 10,
                  status: 'planned',
                  title: `Planned #${b}-0`,
                  doneMeans: null,
                  description: 'X'.repeat(4_000),
                  chat: { id: `c-${b}-p-0`, kind: 'side' },
                  links: [
                    {
                      kind: 'dispatch',
                      ref: `ctx_s_${b}_0`,
                      report: { body: 'Y'.repeat(5_000) }
                    }
                  ]
                }),
                makeRawOpenItem({
                  uid: `s-${b}-ip-0`,
                  number: 20,
                  status: 'in_progress',
                  title: `Active #${b}-0`,
                  doneMeans: null,
                  description: 'X'.repeat(4_000),
                  chat: { id: `c-${b}-ip-0`, kind: 'side' }
                })
              ]
          engine.applyOpenItems(
            spec.id,
            orcaCliMod.parseBotOpenItemsPayload({ ok: true, result: { items } }),
            nowRef.value + 10
          )
        }

        const res = (await request('fleet.kanbanData', {
          includeAutomations: true
        })) as FleetKanbanDataResponse
        assert.equal(Object.keys(res.bots).length, 30)
        assert.equal(res.automations.length, 30)
        assert.deepEqual(res.bots['bot-stress-1'].truncatedCounts, {
          planned: 3,
          inProgress: 2,
          waiting: 1,
          needsYou: 1
        })
        const bytes = Buffer.byteLength(JSON.stringify(res), 'utf8')
        assert.ok(
          bytes < 96 * 1024,
          `30-Bot stress fleet.kanbanData exceeded 96 KiB budget: ${bytes} bytes`
        )
      }
    )
  })
})

// ============================================================================
// 4.2 RPC 2: fleet.botDoneHistory
// ============================================================================

describe('PR-A 4.2: fleet.botDoneHistory limit clamping, 1-slot gate, 45s TTL cache, singleflight, invalidation & cursor safety', () => {
  it('clamps limit to 1..10 (default 5) and strips description & report.body from Done items', async () => {
    const nowRef = { value: BASE_NOW }
    const seenLimits: Array<{ bot: string; limit: string; cursor: string | null }> = []
    const DONE_DESC_SENTINEL = 'SENTINEL_DONE_DESCRIPTION_8821'
    const DONE_REPORT_SENTINEL = 'SENTINEL_DONE_REPORT_BODY_3391'

    await withFleetEngine(
      [{ id: 'bot-chronicle', dir: 'chronicle', name: 'Chronicle Bot' }],
      nowRef,
      async (args) => {
        if (args[0] === 'bot' && args[1] === 'item' && args[2] === 'list' && args.includes('done')) {
          const botIdx = args.indexOf('--bot')
          const limitIdx = args.indexOf('--limit')
          const cursorIdx = args.indexOf('--cursor')
          seenLimits.push({
            bot: botIdx >= 0 ? args[botIdx + 1] : '',
            limit: limitIdx >= 0 ? args[limitIdx + 1] : '',
            cursor: cursorIdx >= 0 ? args[cursorIdx + 1] : null
          })
          return {
            ok: true,
            result: {
              items: [
                makeRawDoneItem({
                  uid: 'done-item-1',
                  number: 901,
                  title: `Shipped-${'Z'.repeat(140)}`,
                  doneMeans: `Verified-${'V'.repeat(140)}`,
                  description: DONE_DESC_SENTINEL,
                  links: [
                    {
                      kind: 'dispatch',
                      ref: 'ctx_done_1',
                      report: { body: DONE_REPORT_SENTINEL }
                    },
                    { kind: 'pr', ref: 'https://github.com/acme/repo/pull/901' }
                  ]
                })
              ],
              nextCursor: 'cur_next_page_2'
            }
          }
        }
        return { ok: true, result: { worktrees: [], workers: [], items: [], messages: [] } }
      },
      async ({ request }) => {
        // Default (omitted) -> 5
        const rDefault = (await request('fleet.botDoneHistory', {
          botId: 'bot-chronicle'
        })) as FleetBotDoneHistoryResponse
        assert.equal(rDefault.ok, true)
        assert.equal(rDefault.botId, 'bot-chronicle')
        assert.equal(rDefault.nextCursor, 'cur_next_page_2')
        assert.equal(rDefault.fromCache, false)
        assert.equal(rDefault.items.length, 1)
        assert.ok(Array.from(rDefault.items[0].title).length <= 120)
        assert.ok(
          rDefault.items[0].doneMeans !== null &&
            Array.from(rDefault.items[0].doneMeans).length <= 120
        )
        assert.deepEqual(rDefault.items[0].dispatchRefs, ['ctx_done_1'])
        assert.deepEqual(rDefault.items[0].prLink, {
          label: 'PR #901',
          url: 'https://github.com/acme/repo/pull/901'
        })
        const serialized = JSON.stringify(rDefault)
        assert.equal(serialized.includes(DONE_DESC_SENTINEL), false)
        assert.equal(serialized.includes(DONE_REPORT_SENTINEL), false)
        assert.equal('description' in rDefault.items[0], false)
        assert.equal('report' in rDefault.items[0], false)
        assert.equal('links' in rDefault.items[0], false)

        // 0 -> 1, -4 -> 1, 7 -> 7, 25 -> 10 (distinct cursors so every call hits CLI)
        await request('fleet.botDoneHistory', { botId: 'bot-chronicle', limit: 0, cursor: 'cur_zero' })
        await request('fleet.botDoneHistory', { botId: 'bot-chronicle', limit: -4, cursor: 'cur_neg' })
        await request('fleet.botDoneHistory', { botId: 'bot-chronicle', limit: 7, cursor: 'cur_seven' })
        await request('fleet.botDoneHistory', { botId: 'bot-chronicle', limit: 25, cursor: 'cur_over' })

        assert.deepEqual(
          seenLimits.map((x) => x.limit),
          ['5', '1', '1', '7', '10']
        )
      }
    )
  })

  it('enforces 1-slot dedicated gate across 6 concurrent botDoneHistory calls while keeping >= 2 BoundedCliRunner(3) slots unstarved for active sync', async () => {
    const nowRef = { value: BASE_NOW }
    const bots6: TestBotSpec[] = Array.from({ length: 6 }, (_, i) => ({
      id: `bot-gate-${i + 1}`,
      dir: `gate-${i + 1}`,
      name: `Gate Bot ${i + 1}`
    }))

    let activeDoneCalls = 0
    let peakDoneCalls = 0
    let activeNormalCalls = 0
    let peakNormalCalls = 0

    const doneDeferreds = new Map<string, Deferred<unknown>>()
    const doneStartedOrder: string[] = []
    const normalDeferreds: Array<Deferred<unknown>> = []

    await withFleetEngine(
      bots6,
      nowRef,
      async (args) => {
        if (args[0] === 'bot' && args[1] === 'item' && args[2] === 'list' && args.includes('done')) {
          const botName = args[args.indexOf('--bot') + 1]
          activeDoneCalls += 1
          if (activeDoneCalls > peakDoneCalls) peakDoneCalls = activeDoneCalls
          doneStartedOrder.push(botName)
          const d = createDeferred<unknown>()
          doneDeferreds.set(botName, d)
          try {
            return await d.promise
          } finally {
            activeDoneCalls -= 1
          }
        }
        if (args[0] === 'worktree' && args[1] === 'ps') {
          activeNormalCalls += 1
          if (activeNormalCalls > peakNormalCalls) peakNormalCalls = activeNormalCalls
          const d = createDeferred<unknown>()
          normalDeferreds.push(d)
          try {
            return await d.promise
          } finally {
            activeNormalCalls -= 1
          }
        }
        return { ok: true, result: { worktrees: [], workers: [], items: [], messages: [] } }
      },
      async ({ engine, hasRpc, request }) => {
        assert.equal(hasRpc('fleet.botDoneHistory'), true, 'Missing RPC handler "fleet.botDoneHistory"')

        // Fire 6 concurrent botDoneHistory requests for 6 distinct bots
        const pendingDone = bots6.map((b) =>
          request<FleetBotDoneHistoryResponse>('fleet.botDoneHistory', {
            botId: b.id,
            limit: 6
          })
        )
        await flushMicrotasks()

        // Strictly 1 Done CLI call may be in-flight at a time!
        assert.equal(activeDoneCalls, 1, 'Done history gate must allow at most 1 in-flight CLI call')
        assert.equal(peakDoneCalls, 1)
        assert.equal(doneStartedOrder.length, 1)

        // While the 1 Done slot is blocked, BoundedCliRunner(3) MUST still have >= 2 slots free for normal active sync!
        const normalCall1 = engine.cliRunner.runJson(['worktree', 'ps', '--environment', 'local', '--json'])
        const normalCall2 = engine.cliRunner.runJson(['worktree', 'ps', '--environment', 'local', '--json'])
        await flushMicrotasks()

        assert.equal(
          activeNormalCalls,
          2,
          '2 normal active sync CLI calls must run concurrently while Done gate is held'
        )
        assert.ok(peakNormalCalls >= 2)
        assert.equal(activeDoneCalls, 1, 'Done concurrency must still remain 1')

        // Finish both normal calls first while Done #1 is still held
        for (const nd of normalDeferreds) {
          nd.resolve({ ok: true, result: { worktrees: [] } })
        }
        await Promise.all([normalCall1, normalCall2])

        // Now release all 6 Done calls sequentially and verify peak concurrency stays <= 1 throughout
        for (let i = 0; i < bots6.length; i += 1) {
          const currentBotName = doneStartedOrder[i]
          assert.ok(currentBotName, `Expected Done call #${i + 1} to have started`)
          assert.equal(activeDoneCalls, 1)
          const d = doneDeferreds.get(currentBotName)!
          d.resolve({
            ok: true,
            result: {
              items: [
                makeRawDoneItem({
                  uid: `done-uid-${currentBotName}`,
                  number: 300 + i,
                  title: `Finished work for ${currentBotName}`
                })
              ],
              nextCursor: null
            }
          })
          await flushMicrotasks()
          // Wait one macrotask-free microtask chain for next queued waiter
          await flushMicrotasks()
        }

        const results = await Promise.all(pendingDone)
        assert.equal(peakDoneCalls, 1, `Done history peak concurrency must be <= 1, got ${peakDoneCalls}`)
        for (let i = 0; i < bots6.length; i += 1) {
          assert.equal(results[i].ok, true)
          assert.equal(results[i].botId, bots6[i].id)
          assert.equal(results[i].items.length, 1)
          assert.equal(results[i].items[0].uid, `done-uid-${bots6[i].name}`)
        }
      }
    )
  })

  it('caches for 45s TTL, deduplicates in-flight same-key calls, isolates keys, and invalidates immediately on recordCompletion or WAL itemsDirtySeq', async () => {
    const nowRef = { value: BASE_NOW }
    let doneSpawnCount = 0
    let versionCounter = 0
    let blockNextDone: Deferred<unknown> | null = null

    await withFleetEngine(
      [
        { id: 'bot-cache-a', dir: 'cache-a', name: 'Cache Alpha' },
        { id: 'bot-cache-b', dir: 'cache-b', name: 'Cache Beta' }
      ],
      nowRef,
      async (args) => {
        if (args[0] === 'bot' && args[1] === 'item' && args[2] === 'list' && args.includes('done')) {
          doneSpawnCount += 1
          versionCounter += 1
          const botName = args[args.indexOf('--bot') + 1]
          const cursorIdx = args.indexOf('--cursor')
          const cursorVal = cursorIdx >= 0 ? args[cursorIdx + 1] : 'first'
          const payload = {
            ok: true,
            result: {
              items: [
                makeRawDoneItem({
                  uid: `uid-${botName}-${cursorVal}-v${versionCounter}`,
                  number: 400 + versionCounter,
                  title: `Done ${botName} ${cursorVal} v${versionCounter}`
                })
              ],
              nextCursor: cursorVal === 'first' ? 'cur_page_2' : null
            }
          }
          if (blockNextDone) {
            const d = blockNextDone
            blockNextDone = null
            await d.promise
          }
          return payload
        }
        return { ok: true, result: { worktrees: [], workers: [], items: [], messages: [] } }
      },
      async ({ engine, emit, hasRpc, request }) => {
        assert.equal(hasRpc('fleet.botDoneHistory'), true, 'Missing RPC handler "fleet.botDoneHistory"')

        // 1. In-flight singleflight dedup: 3 concurrent identical requests -> 1 CLI spawn
        const gate = createDeferred<unknown>()
        blockNextDone = gate
        const [p1, p2, p3] = [
          request<FleetBotDoneHistoryResponse>('fleet.botDoneHistory', {
            botId: 'bot-cache-a',
            limit: 6
          }),
          request<FleetBotDoneHistoryResponse>('fleet.botDoneHistory', {
            botId: 'bot-cache-a',
            limit: 6
          }),
          request<FleetBotDoneHistoryResponse>('fleet.botDoneHistory', {
            botId: 'bot-cache-a',
            limit: 6
          })
        ]
        await flushMicrotasks()
        assert.equal(doneSpawnCount, 1, 'Concurrent identical requests must coalesce into 1 CLI spawn')
        gate.resolve(undefined)
        const [r1, r2, r3] = await Promise.all([p1, p2, p3])
        assert.equal(r1.items[0].uid, r2.items[0].uid)
        assert.equal(r2.items[0].uid, r3.items[0].uid)
        assert.equal(doneSpawnCount, 1)

        // 2. Within 45s (+44,000ms) -> 0 CLI spawns, fromCache: true
        nowRef.value += 44_000
        const rHit = (await request('fleet.botDoneHistory', {
          botId: 'bot-cache-a',
          limit: 6
        })) as FleetBotDoneHistoryResponse
        assert.equal(doneSpawnCount, 1, 'Within 45s TTL must hit cache with 0 CLI spawns')
        assert.equal(rHit.fromCache, true)
        assert.equal(rHit.items[0].uid, r1.items[0].uid)

        // 3. Key isolation: different cursor and different botId must NOT collide with cache
        const rPage2 = (await request('fleet.botDoneHistory', {
          botId: 'bot-cache-a',
          limit: 6,
          cursor: 'cur_page_2'
        })) as FleetBotDoneHistoryResponse
        assert.equal(doneSpawnCount, 2)
        assert.equal(rPage2.fromCache, false)
        assert.notEqual(rPage2.items[0].uid, r1.items[0].uid)

        const rBotB = (await request('fleet.botDoneHistory', {
          botId: 'bot-cache-b',
          limit: 6
        })) as FleetBotDoneHistoryResponse
        assert.equal(doneSpawnCount, 3)
        assert.equal(rBotB.fromCache, false)
        assert.equal(rBotB.botId, 'bot-cache-b')

        // 4. Past 45s (+2,000ms => total +46,000ms since bot-cache-a first fetch) -> fresh CLI spawn
        nowRef.value += 2_000
        const rExpired = (await request('fleet.botDoneHistory', {
          botId: 'bot-cache-a',
          limit: 6
        })) as FleetBotDoneHistoryResponse
        assert.equal(doneSpawnCount, 4, 'Past 45s TTL must re-fetch from CLI')
        assert.equal(rExpired.fromCache, false)
        assert.notEqual(rExpired.items[0].uid, r1.items[0].uid)

        // 5. Invalidation via recordCompletion (triggered by working -> done event for bot-cache-a) within 45s
        nowRef.value += 3_000
        emit('agent.status.changed', {
          workspaceListId: 'folder:bot-cache-a',
          workspaceId: 'folder:bot-cache-a',
          state: 'working',
          receivedAt: nowRef.value
        } as PluginEvents['agent.status.changed'])
        nowRef.value += 1_000
        emit('agent.status.changed', {
          workspaceListId: 'folder:bot-cache-a',
          workspaceId: 'folder:bot-cache-a',
          state: 'done',
          mainAgent: { state: 'done', outcome: 'success' },
          receivedAt: nowRef.value
        } as PluginEvents['agent.status.changed'])

        const rAfterCompletion = (await request('fleet.botDoneHistory', {
          botId: 'bot-cache-a',
          limit: 6
        })) as FleetBotDoneHistoryResponse
        assert.equal(
          doneSpawnCount,
          5,
          'recordCompletion for bot-cache-a must immediately invalidate its done-history cache'
        )
        assert.equal(rAfterCompletion.fromCache, false)

        // Unrelated bot-cache-b must still be served from cache (fetched 6s ago)
        const rBotBStillCached = (await request('fleet.botDoneHistory', {
          botId: 'bot-cache-b',
          limit: 6
        })) as FleetBotDoneHistoryResponse
        assert.equal(doneSpawnCount, 5, 'Unrelated bot cache should not be invalidated by bot-cache-a completion')
        assert.equal(rBotBStillCached.fromCache, true)

        // 6. Invalidation via WAL itemsDirtySeq advancing within 45s
        nowRef.value += 2_000
        engine.handleWalDoorbellEvent('bot-items.sqlite-wal', 60_000)

        const rAfterWalA = (await request('fleet.botDoneHistory', {
          botId: 'bot-cache-a',
          limit: 6
        })) as FleetBotDoneHistoryResponse
        assert.equal(doneSpawnCount, 6, 'WAL itemsDirtySeq advance must immediately invalidate cache')
        assert.equal(rAfterWalA.fromCache, false)

        const rAfterWalB = (await request('fleet.botDoneHistory', {
          botId: 'bot-cache-b',
          limit: 6
        })) as FleetBotDoneHistoryResponse
        assert.equal(doneSpawnCount, 7, 'WAL itemsDirtySeq advance must invalidate all bots done-history cache')
        assert.equal(rAfterWalB.fromCache, false)
      }
    )
  })

  it('safely rejects empty, dash-prefixed, and control-char cursors with 0 CLI spawns', async () => {
    const nowRef = { value: BASE_NOW }
    let cliSpawns = 0
    const badCursors = [
      '',
      '   ',
      '-',
      '-n',
      '--all',
      '--environment=remote',
      'cur_abc\r\n--all',
      'cur_abc\n--limit',
      'cur_abc\0tail',
      'cur_abc\x1b[31m'
    ]

    await withFleetEngine(
      [{ id: 'bot-guard', dir: 'guard', name: 'Guard Bot' }],
      nowRef,
      async () => {
        cliSpawns += 1
        return { ok: true, result: { items: [], nextCursor: null } }
      },
      async ({ request }) => {
        for (const badCursor of badCursors) {
          const res = (await request('fleet.botDoneHistory', {
            botId: 'bot-guard',
            limit: 5,
            cursor: badCursor
          })) as FleetBotDoneHistoryResponse
          assert.equal(res.ok, false, `Cursor ${JSON.stringify(badCursor)} must be rejected`)
          assert.deepEqual(res.items, [])
          assert.equal(res.nextCursor, null)
          assert.ok(
            typeof res.error === 'string' && res.error.length > 0,
            `Rejected cursor ${JSON.stringify(badCursor)} must include error message`
          )
        }
        assert.equal(cliSpawns, 0, 'Invalid cursors must trigger strictly 0 CLI spawns')
      }
    )

    // Also verify direct CLI helper rejects invalid cursors before invoking runner.runJson
    const fetchBotDoneItemsLocal = requireExport<FetchBotDoneItemsLocalFn>(
      orcaCliMod as unknown as Record<string, unknown>,
      'fetchBotDoneItemsLocal',
      'src/orca-cli.ts'
    )
    let directSpawns = 0
    const runner = new BoundedCliRunner({
      execFn: (async () => {
        directSpawns += 1
        return { ok: true, result: { items: [], nextCursor: null } }
      }) as CliExecJsonFn
    })
    try {
      for (const badCursor of ['', '--all', '-n', 'bad\r\n', 'bad\0', 'bad\x1b']) {
        await assert.rejects(
          () => fetchBotDoneItemsLocal(runner, 'Guard Bot', { limit: 5, cursor: badCursor }),
          `fetchBotDoneItemsLocal must reject invalid cursor ${JSON.stringify(badCursor)}`
        )
      }
      assert.equal(directSpawns, 0)
    } finally {
      runner.dispose()
    }
  })
})

// ============================================================================
// 4.3 CLI Parsing & Non-Toxic Degradation (src/orca-cli.ts)
// ============================================================================

describe('PR-A 4.3: parseBotOpenItemsPayload, parseAutomationsPayload, fetchAutomationsLocal & WeakMap non-toxic degradation', () => {
  it('parseBotOpenItemsPayload collects ALL dispatch links (cap 8), preserves doneMeans & createdAt, and strips description & report.body', () => {
    const DESC_SENTINEL = 'SENTINEL_PARSE_OPEN_DESC_441'
    const REPORT_SENTINEL = 'SENTINEL_PARSE_OPEN_REPORT_882'

    const parsed = orcaCliMod.parseBotOpenItemsPayload({
      ok: true,
      result: {
        items: [
          makeRawOpenItem({
            uid: 'open-multi-dispatch',
            number: 214,
            status: 'in_progress',
            title: 'Multi-dispatch backend rollout',
            doneMeans: 'All 3 worker dispatches merged',
            description: DESC_SENTINEL,
            createdAt: BASE_NOW - 140_000,
            updatedAt: BASE_NOW - 9_000,
            links: [
              { kind: 'url', ref: 'https://docs.example.com/spec' },
              { kind: 'dispatch', ref: 'ctx_disp_01', report: { body: REPORT_SENTINEL } },
              { kind: 'file', ref: 'src/worker.ts' },
              { kind: 'dispatch', ref: 'ctx_disp_02', report: { body: REPORT_SENTINEL } },
              { kind: 'pr', ref: 'https://github.com/acme/repo/pull/214' },
              { kind: 'dispatch', ref: 'ctx_disp_03', report: { body: REPORT_SENTINEL } }
            ]
          }),
          makeRawOpenItem({
            uid: 'open-cap-10-dispatch',
            number: 215,
            status: 'planned',
            title: 'Ten dispatch links capped at eight',
            doneMeans: null,
            description: DESC_SENTINEL,
            createdAt: null,
            links: Array.from({ length: 10 }, (_, idx) => ({
              kind: 'dispatch',
              ref: `ctx_cap_${idx + 1}`,
              report: { body: `${REPORT_SENTINEL}_${idx}` }
            }))
          })
        ]
      }
    })

    const multi = parsed.inProgressItems[0] as ExtendedParsedBotItem
    assert.ok(multi)
    assert.deepEqual(multi.dispatchRefs, ['ctx_disp_01', 'ctx_disp_02', 'ctx_disp_03'])
    assert.equal(multi.doneMeans, 'All 3 worker dispatches merged')
    assert.equal(multi.createdAt, BASE_NOW - 140_000)
    assert.deepEqual(multi.prLink, {
      label: 'PR #214',
      url: 'https://github.com/acme/repo/pull/214'
    })

    const capped = parsed.plannedItems[0] as ExtendedParsedBotItem
    assert.ok(capped)
    assert.equal(capped.dispatchRefs?.length, 8)
    assert.deepEqual(capped.dispatchRefs, [
      'ctx_cap_1',
      'ctx_cap_2',
      'ctx_cap_3',
      'ctx_cap_4',
      'ctx_cap_5',
      'ctx_cap_6',
      'ctx_cap_7',
      'ctx_cap_8'
    ])
    assert.equal(capped.doneMeans, null)
    assert.equal(capped.createdAt, null)

    const json = JSON.stringify(parsed)
    assert.equal(json.includes(DESC_SENTINEL), false)
    assert.equal(json.includes(REPORT_SENTINEL), false)
    assert.equal('description' in multi, false)
    assert.equal('links' in multi, false)
    assert.equal('report' in multi, false)
  })

  it('parseBotDoneItemsPayload parses done items, nextCursor, dispatchRefs (cap 8), and strips description & report.body', () => {
    const parseBotDoneItemsPayload = requireExport<ParseBotDoneItemsPayloadFn>(
      orcaCliMod as unknown as Record<string, unknown>,
      'parseBotDoneItemsPayload',
      'src/orca-cli.ts'
    )
    const DESC_SENTINEL = 'SENTINEL_PARSE_DONE_DESC_119'
    const REPORT_SENTINEL = 'SENTINEL_PARSE_DONE_REPORT_228'

    const page = parseBotDoneItemsPayload({
      ok: true,
      result: {
        items: [
          makeRawDoneItem({
            uid: 'done-parse-1',
            number: 512,
            title: `Done-${'D'.repeat(140)}`,
            doneMeans: `Verified-${'V'.repeat(140)}`,
            description: DESC_SENTINEL,
            chatId: 'sess-done-512',
            chatKind: 'side',
            createdAt: BASE_NOW - 240_000,
            updatedAt: BASE_NOW - 18_000,
            closedAt: BASE_NOW - 17_000,
            links: [
              ...Array.from({ length: 10 }, (_, idx) => ({
                kind: 'dispatch',
                ref: `ctx_done_cap_${idx + 1}`,
                report: { body: `${REPORT_SENTINEL}_${idx}` }
              })),
              { kind: 'pr', ref: 'https://github.com/acme/repo/pull/512' }
            ]
          })
        ],
        nextCursor: 'cur_done_page_2'
      }
    })

    assert.equal(page.nextCursor, 'cur_done_page_2')
    assert.equal(page.items.length, 1)
    const item = page.items[0]
    assert.equal(item.uid, 'done-parse-1')
    assert.equal(item.number, 512)
    assert.ok(Array.from(item.title).length <= 120)
    assert.ok(item.doneMeans !== null && Array.from(item.doneMeans).length <= 120)
    assert.equal(item.dispatchRefs.length, 8)
    assert.equal(item.closedAt, BASE_NOW - 17_000)
    assert.deepEqual(item.prLink, {
      label: 'PR #512',
      url: 'https://github.com/acme/repo/pull/512'
    })
    const serialized = JSON.stringify(page)
    assert.equal(serialized.includes(DESC_SENTINEL), false)
    assert.equal(serialized.includes(REPORT_SENTINEL), false)
    assert.equal('description' in item, false)
    assert.equal('links' in item, false)
    assert.equal('report' in item, false)
  })

  it('parseAutomationsPayload parses cron, RFC 5545, event on[], and once in one payload while filtering disabled/null-bot and stripping prompt', () => {
    const parseAutomationsPayload = requireExport<ParseAutomationsPayloadFn>(
      orcaCliMod as unknown as Record<string, unknown>,
      'parseAutomationsPayload',
      'src/orca-cli.ts'
    )

    const PROMPT_SECRET = 'SENTINEL_PARSE_AUTO_PROMPT_7761'
    const onceTargetTs = BASE_NOW + 7_200_000

    const result = parseAutomationsPayload({
      ok: true,
      result: {
        automations: [
          makeRawAutomation({
            id: 'auto-cron-1',
            name: `Cron Patrol ${'C'.repeat(90)}`,
            botId: 'bot-atlas',
            enabled: true,
            prompt: PROMPT_SECRET,
            rrule: '25 9,13,17,21 * * *',
            nextRunAt: BASE_NOW + 600_000
          }),
          makeRawAutomation({
            id: 'auto-rrule-2',
            name: 'Daily Digest RFC5545',
            botId: 'bot-atlas',
            enabled: true,
            prompt: PROMPT_SECRET,
            rrule: 'FREQ=DAILY;BYHOUR=10;BYMINUTE=0',
            nextRunAt: BASE_NOW + 1_200_000
          }),
          makeRawAutomation({
            id: 'auto-event-3',
            name: 'PR Opened Event Listener',
            botId: 'bot-beacon',
            enabled: true,
            prompt: PROMPT_SECRET,
            rrule: null,
            on: [
              {
                id: 'trig-gh-1',
                source: 'github',
                event: 'pull_request.opened.with.very.long.event.qualifier.name.exceeding.forty.eight.chars'
              }
            ],
            nextRunAt: null
          }),
          makeRawAutomation({
            id: 'auto-once-4',
            name: 'One-Shot Migration Cutover',
            botId: 'bot-beacon',
            enabled: true,
            prompt: PROMPT_SECRET,
            rrule: null,
            once: { by: onceTargetTs },
            nextRunAt: onceTargetTs
          }),
          makeRawAutomation({
            id: 'auto-disabled-5',
            name: 'Disabled Cron',
            botId: 'bot-atlas',
            enabled: false,
            prompt: PROMPT_SECRET,
            rrule: '0 8 * * *'
          }),
          makeRawAutomation({
            id: 'auto-orphan-6',
            name: 'Null Bot Cron',
            botId: null,
            enabled: true,
            prompt: PROMPT_SECRET,
            rrule: '0 9 * * *'
          })
        ]
      }
    })

    assert.equal(result.length, 4)
    const byId = new Map(result.map((a) => [a.id, a]))

    const cron = byId.get('auto-cron-1')!
    assert.equal(cron.kind, 'schedule')
    assert.equal(cron.botId, 'bot-atlas')
    assert.ok(Array.from(cron.name).length <= 80)
    assert.ok(cron.scheduleLabel.length > 0 && Array.from(cron.scheduleLabel).length <= 48)
    assert.equal(cron.nextRunAt, BASE_NOW + 600_000)

    const rrule = byId.get('auto-rrule-2')!
    assert.equal(rrule.kind, 'schedule')
    assert.equal(rrule.botId, 'bot-atlas')
    assert.ok(rrule.scheduleLabel.length > 0 && Array.from(rrule.scheduleLabel).length <= 48)

    const ev = byId.get('auto-event-3')!
    assert.equal(ev.kind, 'event')
    assert.equal(ev.botId, 'bot-beacon')
    assert.equal(ev.nextRunAt, null)
    assert.ok(ev.scheduleLabel.length > 0 && Array.from(ev.scheduleLabel).length <= 48)

    const once = byId.get('auto-once-4')!
    assert.equal(once.kind, 'once')
    assert.equal(once.botId, 'bot-beacon')
    assert.equal(once.nextRunAt, onceTargetTs)
    assert.ok(once.scheduleLabel.length > 0 && Array.from(once.scheduleLabel).length <= 48)

    for (const item of result) {
      assert.deepEqual(Object.keys(item).sort(), EXPECTED_AUTOMATION_KEYS)
      assert.equal('prompt' in item, false)
    }
    assert.equal(JSON.stringify(result).includes(PROMPT_SECRET), false)
  })

  it('caches unsupported per BoundedCliRunner WeakMap for Unknown command & unknown option (<= 1 spawn), retries on new runner, and returns empty on 0 automations', async () => {
    const fetchAutomationsLocal = requireExport<FetchAutomationsLocalFn>(
      orcaCliMod as unknown as Record<string, unknown>,
      'fetchAutomationsLocal',
      'src/orca-cli.ts'
    )

    // Case 1: Unknown command structured JSON error -> at most 1 attempt per runner
    let callsUnknownCmd = 0
    const runnerUnknownCmd = new BoundedCliRunner({
      execFn: (async () => {
        callsUnknownCmd += 1
        return {
          ok: false,
          error: { code: 'invalid_argument', message: 'Unknown command: automations list' }
        }
      }) as CliExecJsonFn
    })

    // Case 2: unknown option thrown error -> at most 1 attempt per runner
    let callsUnknownOpt = 0
    const runnerUnknownOpt = new BoundedCliRunner({
      execFn: (async () => {
        callsUnknownOpt += 1
        throw new Error('unknown option: --environment')
      }) as CliExecJsonFn
    })

    // Case 3: Fresh runner instance retries cleanly and returns empty when 0 valid automations
    let callsFreshRunner = 0
    const freshRunner = new BoundedCliRunner({
      execFn: (async () => {
        callsFreshRunner += 1
        return {
          ok: true,
          result: {
            automations: [
              makeRawAutomation({ id: 'only-disabled', name: 'Off', botId: 'bot-a', enabled: false })
            ]
          }
        }
      }) as CliExecJsonFn
    })

    try {
      const u1 = await fetchAutomationsLocal(runnerUnknownCmd)
      const u2 = await fetchAutomationsLocal(runnerUnknownCmd)
      const u3 = await fetchAutomationsLocal(runnerUnknownCmd)
      assert.deepEqual(u1, { automations: [], status: 'unsupported' })
      assert.deepEqual(u2, { automations: [], status: 'unsupported' })
      assert.deepEqual(u3, { automations: [], status: 'unsupported' })
      assert.equal(callsUnknownCmd, 1, 'Unknown command must be cached per runner after 1 attempt')

      const o1 = await fetchAutomationsLocal(runnerUnknownOpt)
      const o2 = await fetchAutomationsLocal(runnerUnknownOpt)
      const o3 = await fetchAutomationsLocal(runnerUnknownOpt)
      assert.deepEqual(o1, { automations: [], status: 'unsupported' })
      assert.deepEqual(o2, { automations: [], status: 'unsupported' })
      assert.deepEqual(o3, { automations: [], status: 'unsupported' })
      assert.equal(callsUnknownOpt, 1, 'unknown option must be cached per runner after 1 attempt')

      const emptyRes = await fetchAutomationsLocal(freshRunner)
      assert.equal(callsFreshRunner, 1, 'New BoundedCliRunner instance must retry (WeakMap, not global)')
      assert.deepEqual(emptyRes, { automations: [], status: 'empty' })
    } finally {
      runnerUnknownCmd.dispose()
      runnerUnknownOpt.dispose()
      freshRunner.dispose()
    }
  })

  it('degrades non-toxically in FleetEngine: unsupported never sets degraded.cliUnavailable, transient timeout serves stale cache and recovers to ok', async () => {
    const nowRef = { value: BASE_NOW }

    // Subtest A: Unsupported automations CLI never flips degraded.cliUnavailable and leaves active sync intact
    let unsupportedAutoCalls = 0
    await withFleetEngine(
      [{ id: 'bot-resilient', dir: 'resilient', name: 'Resilient Bot' }],
      nowRef,
      async (args) => {
        if (args[0] === 'automations') {
          unsupportedAutoCalls += 1
          return {
            ok: false,
            error: { code: 'invalid_argument', message: 'Unknown command: automations list' }
          }
        }
        return { ok: true, result: { worktrees: [], workers: [], items: [], messages: [] } }
      },
      async ({ request }) => {
        await request('fleet.connect', { visible: true })
        const k1 = (await request('fleet.kanbanData', {
          includeAutomations: true
        })) as FleetKanbanDataResponse
        const k2 = (await request('fleet.kanbanData', {
          includeAutomations: true
        })) as FleetKanbanDataResponse

        assert.equal(k1.automationsStatus, 'unsupported')
        assert.deepEqual(k1.automations, [])
        assert.equal(k2.automationsStatus, 'unsupported')
        assert.equal(unsupportedAutoCalls, 1, 'Unsupported must only attempt automations CLI once')

        const snap = (await request('fleet.snapshot')) as FleetSnapshot
        assert.equal(
          snap.degraded.cliUnavailable,
          false,
          'Unsupported automations CLI must NEVER poison global degraded.cliUnavailable'
        )
      }
    )

    // Subtest B: Transient timeout serves previous cached automations with status 'stale', never caches unsupported, and recovers to 'ok'
    let mode: 'ok_v1' | 'timeout' | 'ok_v2' = 'ok_v1'
    let autoAttempts = 0
    await withFleetEngine(
      [{ id: 'bot-stale', dir: 'stale', name: 'Stale Recovery Bot' }],
      nowRef,
      async (args) => {
        if (args[0] === 'automations') {
          autoAttempts += 1
          if (mode === 'timeout') {
            const err = new Error('Command timed out') as Error & { code?: string }
            err.name = 'AbortError'
            err.code = 'ETIMEDOUT'
            throw err
          }
          return {
            ok: true,
            result: {
              automations: [
                makeRawAutomation({
                  id: mode === 'ok_v1' ? 'auto-v1' : 'auto-v2',
                  name: mode === 'ok_v1' ? 'Cached Automation v1' : 'Recovered Automation v2',
                  botId: 'bot-stale',
                  enabled: true,
                  rrule: 'FREQ=DAILY;BYHOUR=10;BYMINUTE=0'
                })
              ]
            }
          }
        }
        return { ok: true, result: { worktrees: [], workers: [], items: [], messages: [] } }
      },
      async ({ request }) => {
        await request('fleet.connect', { visible: true })

        const res1 = (await request('fleet.kanbanData', {
          includeAutomations: true
        })) as FleetKanbanDataResponse
        assert.equal(res1.automationsStatus, 'ok')
        assert.equal(res1.automations.length, 1)
        assert.equal(res1.automations[0].id, 'auto-v1')

        // Advance past any cache TTL and simulate transient CLI timeout
        nowRef.value += 600_000
        mode = 'timeout'
        const resStale = (await request('fleet.kanbanData', {
          includeAutomations: true
        })) as FleetKanbanDataResponse
        assert.equal(resStale.automationsStatus, 'stale')
        assert.equal(resStale.automations.length, 1, 'Stale fallback must preserve prior successful automations')
        assert.equal(resStale.automations[0].id, 'auto-v1')

        const snapDuringTimeout = (await request('fleet.snapshot')) as FleetSnapshot
        assert.equal(
          snapDuringTimeout.degraded.cliUnavailable,
          false,
          'Transient automations timeout must NEVER set degraded.cliUnavailable = true'
        )

        // Advance again and recover -> must retry (not stuck in unsupported!) and return 'ok'
        nowRef.value += 600_000
        mode = 'ok_v2'
        const resRecovered = (await request('fleet.kanbanData', {
          includeAutomations: true
        })) as FleetKanbanDataResponse
        assert.equal(resRecovered.automationsStatus, 'ok')
        assert.equal(resRecovered.automations.length, 1)
        assert.equal(resRecovered.automations[0].id, 'auto-v2')
        assert.ok(autoAttempts >= 3, 'Timeout must never write to unsupported cache')
      }
    )
  })
})

// ============================================================================
// 4.4 Conservative Dedup Pure Model (src/kanban-model.ts, Zero DOM)
// ============================================================================

describe('PR-A 4.4: src/kanban-model.ts pure 3-column assembly, active sorting, exact merge & conservative anti-swallow', () => {
  it('has zero DOM dependencies and sorts active column strictly: needs_you/error -> running/synth -> waiting', async () => {
    const { buildBotKanbanColumns } = await loadKanbanModelModule()

    // Static check: src/kanban-model.ts must have zero DOM references
    const rawSource = stripJsComments(fs.readFileSync(KANBAN_MODEL_FILE, 'utf8'))
    assert.equal(/\b(window|document|HTMLElement|Element|DOMParser)\b/.test(rawSource), false)

    const bot = makeBotNode({
      id: 'bot-sort',
      name: 'Sort Bot',
      state: 'running_needs_you',
      runningWorkerCount: 1,
      workers: [
        makeWorkerNode({
          id: 'wk-waiting-1',
          state: 'waiting',
          dispatchId: 'ctx_sort_wait',
          originChatId: null
        }),
        makeWorkerNode({
          id: 'wk-running-1',
          state: 'working',
          dispatchId: 'ctx_sort_run',
          originChatId: null
        }),
        makeWorkerNode({
          id: 'wk-failed-1',
          state: 'failed',
          dispatchId: 'ctx_sort_fail',
          originChatId: null
        })
      ],
      peerEdges: [
        {
          peerBotId: 'bot-peer-unmatched',
          peerBotName: 'Security Reviewer',
          direction: 'outbound',
          kind: 'pending',
          targetChatId: 'sess-peer-991',
          topicShort: 'Audit token rotation'
        }
      ]
    })

    const botData = makeEmptyBotData('bot-sort', {
      waitingItems: [
        makeKanbanItem({
          uid: 'sort-wait-item',
          status: 'waiting',
          waitText: 'Waiting for CI pipeline',
          chatId: 'sess-ci-11'
        })
      ],
      inProgressItems: [
        makeKanbanItem({
          uid: 'sort-ip-item',
          status: 'in_progress',
          chatId: 'sess-ip-22'
        })
      ],
      needsYouItems: [
        makeKanbanItem({
          uid: 'sort-ny-item',
          status: 'needs_you',
          question: 'Approve production cutover?',
          chatId: 'sess-ny-33'
        })
      ],
      plannedItems: [
        makeKanbanItem({
          uid: 'sort-plan-item',
          status: 'planned',
          chatId: 'sess-plan-44'
        })
      ]
    })

    const cols = buildBotKanbanColumns({
      bot,
      botData,
      doneItems: [
        {
          uid: 'sort-done-1',
          number: 77,
          title: 'Completed item',
          doneMeans: 'Merged',
          chatId: 'sess-done-55',
          chatKind: 'side',
          prLink: null,
          dispatchRefs: [],
          createdAt: BASE_NOW - 120_000,
          updatedAt: BASE_NOW - 20_000,
          closedAt: BASE_NOW - 19_000
        }
      ]
    })

    assert.equal(cols.botId, 'bot-sort')
    assert.equal(cols.planned.length, 1)
    assert.equal(cols.done.length, 1)
    assert.equal(cols.active.length, 3, `Expected 3 item active cards, got ${cols.active.length}`)
    assert.equal(
      cols.unattributed.length,
      4,
      `Expected 4 unattributed cards (3 orphan workers + 1 peer wait), got ${cols.unattributed.length}`
    )

    const ranks = cols.active.map(getActiveTierRank)
    assert.ok(ranks.includes(0), 'Active column must include needs_you/error tier (0)')
    assert.ok(ranks.includes(1), 'Active column must include running/synth tier (1)')
    assert.ok(ranks.includes(2), 'Active column must include waiting tier (2)')
    for (let i = 1; i < ranks.length; i += 1) {
      assert.ok(
        ranks[i - 1] <= ranks[i],
        `Active column sorting violated at index ${i}: ranks=${JSON.stringify(ranks)}`
      )
    }

    const unattrRanks = cols.unattributed.map(getActiveTierRank)
    for (let i = 1; i < unattrRanks.length; i += 1) {
      assert.ok(
        unattrRanks[i - 1] <= unattrRanks[i],
        `Unattributed sorting violated at index ${i}: ranks=${JSON.stringify(unattrRanks)}`
      )
    }
  })

  it('exact merge positive cases: dispatchId hitting non-index-0 dispatchRefs, unique non-Home originChatId (strip chat:), and outbound pending peerEdge -> waitingItem or synthetic wait card', async () => {
    const { buildBotKanbanColumns } = await loadKanbanModelModule()

    const itemByDispatch = makeKanbanItem({
      uid: 'item-disp-multi',
      number: 301,
      status: 'in_progress',
      title: 'Multi-dispatch feature implementation',
      chatId: 'sess-disp-home',
      chatKind: 'home',
      dispatchRefs: ['ctx_old_00', 'ctx_target_idx1', 'ctx_target_idx2']
    })

    const itemByUniqueSideChat = makeKanbanItem({
      uid: 'item-unique-side',
      number: 302,
      status: 'in_progress',
      title: 'Unique side-chat worker task',
      chatId: 'sess-side-unique-77',
      chatKind: 'side',
      dispatchRefs: []
    })

    const itemAmbiguousA = makeKanbanItem({
      uid: 'item-ambig-a',
      number: 303,
      status: 'in_progress',
      title: 'Shared collab item A',
      chatId: 'sess-collab-shared-88',
      chatKind: 'collab',
      dispatchRefs: []
    })

    const itemAmbiguousB = makeKanbanItem({
      uid: 'item-ambig-b',
      number: 304,
      status: 'in_progress',
      title: 'Shared collab item B',
      chatId: 'sess-collab-shared-88',
      chatKind: 'collab',
      dispatchRefs: []
    })

    const waitingMatchedByChat = makeKanbanItem({
      uid: 'wait-match-chat',
      number: 305,
      status: 'waiting',
      title: 'Wait on design review chat',
      waitText: 'Pending feedback',
      chatId: 'sess-peer-design-55',
      chatKind: 'collab'
    })

    const waitingMatchedByPeerName = makeKanbanItem({
      uid: 'wait-match-peer',
      number: 306,
      status: 'waiting',
      title: 'Wait on QA Reviewer signoff',
      waitText: 'Waiting for QA Reviewer to confirm release',
      chatId: 'sess-other-66',
      chatKind: 'side'
    })

    const wkDispatchIdx1 = makeWorkerNode({
      id: 'wk-disp-idx1',
      dispatchId: 'ctx_target_idx1',
      originChatId: null
    })
    const wkDispatchIdx2 = makeWorkerNode({
      id: 'wk-disp-idx2',
      dispatchId: 'ctx_target_idx2',
      originChatId: null
    })
    const wkUniqueSide = makeWorkerNode({
      id: 'wk-unique-side',
      dispatchId: 'ctx_unmatched_side',
      originChatId: 'chat:sess-side-unique-77'
    })
    const wkAmbiguous = makeWorkerNode({
      id: 'wk-ambig-shared',
      dispatchId: 'ctx_unmatched_ambig',
      originChatId: 'chat:sess-collab-shared-88'
    })

    const bot = makeBotNode({
      id: 'bot-merge',
      name: 'Merge Bot',
      state: 'running',
      runningWorkerCount: 4,
      workers: [wkDispatchIdx1, wkDispatchIdx2, wkUniqueSide, wkAmbiguous],
      peerEdges: [
        {
          peerBotId: 'bot-design',
          peerBotName: 'Design Lead',
          direction: 'outbound',
          kind: 'pending',
          targetChatId: 'sess-dst-design-55',
          sourceChatId: 'sess-peer-design-55',
          topicShort: 'Check spacing'
        },
        {
          peerBotId: 'bot-qa',
          peerBotName: 'QA Reviewer',
          direction: 'outbound',
          kind: 'pending',
          targetChatId: 'sess-qa-unrelated-77',
          topicShort: 'Confirm release'
        },
        {
          peerBotId: 'bot-ops',
          peerBotName: 'Infra Ops',
          direction: 'outbound',
          kind: 'pending',
          targetChatId: 'sess-ops-unmatched-99',
          topicShort: 'Provision staging DB'
        },
        {
          // Inbound edge must NOT generate a synthetic outbound wait card
          peerBotId: 'bot-caller',
          peerBotName: 'Caller Bot',
          direction: 'inbound',
          kind: 'pending',
          targetChatId: 'sess-inbound-11',
          topicShort: 'Help caller'
        }
      ]
    })

    const cols = buildBotKanbanColumns({
      bot,
      botData: makeEmptyBotData('bot-merge', {
        inProgressItems: [itemByDispatch, itemByUniqueSideChat, itemAmbiguousA, itemAmbiguousB],
        waitingItems: [waitingMatchedByChat, waitingMatchedByPeerName]
      })
    })

    const cardByItemUid = new Map(
      cols.active.filter((c) => c.origin === 'item' && c.item).map((c) => [c.item!.uid, c])
    )
    const synthWorkers = cols.unattributed.filter((c) => c.origin === 'synthetic_worker')
    const synthPeerWaits = cols.unattributed.filter((c) => c.origin === 'synthetic_peer_wait')

    // 1. Both non-index-0 dispatch workers merged into item-disp-multi, zero duplicate synth cards
    const dispCard = cardByItemUid.get('item-disp-multi')!
    assert.ok(dispCard)
    assert.deepEqual(
      dispCard.attachedWorkers.map((w) => w.id).sort(),
      ['wk-disp-idx1', 'wk-disp-idx2']
    )

    // 2. Unique non-Home originChatId (after stripping chat:) merged into item-unique-side
    const sideCard = cardByItemUid.get('item-unique-side')!
    assert.ok(sideCard)
    assert.deepEqual(
      sideCard.attachedWorkers.map((w) => w.id),
      ['wk-unique-side']
    )

    // 2b. Ambiguous shared non-Home chatId (2 items) must stay conservative -> NOT merged, worker kept in unattributed
    assert.equal(cardByItemUid.get('item-ambig-a')!.attachedWorkers.length, 0)
    assert.equal(cardByItemUid.get('item-ambig-b')!.attachedWorkers.length, 0)
    assert.deepEqual(
      synthWorkers.map((c) => c.worker?.id),
      ['wk-ambig-shared']
    )

    // 3. Strong-evidence sourceChatId attaches to waitingItem; waitText guessing is disabled (v2) so unmatched edges land in unattributed
    assert.deepEqual(
      cardByItemUid.get('wait-match-chat')!.attachedPeerEdges.map((e) => e.peerBotId),
      ['bot-design']
    )
    assert.deepEqual(
      cardByItemUid.get('wait-match-peer')!.attachedPeerEdges.map((e) => e.peerBotId),
      []
    )
    assert.deepEqual(
      synthPeerWaits.map((c) => c.peerEdge?.peerBotId).sort(),
      ['bot-ops', 'bot-qa']
    )
    assert.equal(synthPeerWaits[0].tier, 'waiting')
    assert.equal(getActiveTierRank(synthPeerWaits[0]), 2)
  })

  it('conservative anti-swallow red lines: Home-chat unbound workers, null originChatId worker, and Bot self active with/without activeChatSessionId', async () => {
    const { buildBotKanbanColumns } = await loadKanbanModelModule()

    // Red Line 1 & 2: Home-chat item must NEVER swallow 2 unbound workers from Home chat,
    // and worker with originChatId === null must NEVER be swallowed!
    const homeItem = makeKanbanItem({
      uid: 'item-home-open',
      number: 401,
      status: 'in_progress',
      title: 'Home chat umbrella tracking item',
      chatId: 'sess-home-42',
      chatKind: 'home',
      dispatchRefs: []
    })

    const wkHomeA = makeWorkerNode({
      id: 'wk-home-a',
      dispatchId: 'ctx_unbound_home_a',
      originChatId: 'chat:sess-home-42'
    })
    const wkHomeB = makeWorkerNode({
      id: 'wk-home-b',
      dispatchId: 'ctx_unbound_home_b',
      originChatId: 'chat:sess-home-42'
    })
    const wkNullOrigin = makeWorkerNode({
      id: 'wk-null-origin',
      dispatchId: 'ctx_unbound_null',
      originChatId: null
    })

    const colsHome = buildBotKanbanColumns({
      bot: makeBotNode({
        id: 'bot-home-guard',
        name: 'Home Guard Bot',
        state: 'running',
        runningWorkerCount: 3,
        workers: [wkHomeA, wkHomeB, wkNullOrigin]
      }),
      botData: makeEmptyBotData('bot-home-guard', {
        inProgressItems: [homeItem]
      })
    })

    const homeCard = colsHome.active.find((c) => c.origin === 'item' && c.item?.uid === 'item-home-open')!
    assert.ok(homeCard)
    assert.equal(
      homeCard.attachedWorkers.length,
      0,
      'Home-chat item without dispatchId match must NEVER absorb unbound workers'
    )

    assert.equal(
      colsHome.active.filter((c) => c.origin === 'synthetic_worker').length,
      0,
      'Unmatched synthetic_worker cards must not mix into colsHome.active'
    )
    const synthWorkerIds = colsHome.unattributed
      .filter((c) => c.origin === 'synthetic_worker')
      .map((c) => c.worker?.id)
      .sort()
    assert.deepEqual(
      synthWorkerIds,
      ['wk-home-a', 'wk-home-b', 'wk-null-origin'],
      'Both Home-chat workers and null-origin worker must stay in unattributed'
    )

    // Red Line 3a: Bot self active with 0 workers & no in_progress items -> adds 1 synthetic_bot card
    const colsSelfNoItems = buildBotKanbanColumns({
      bot: makeBotNode({
        id: 'bot-self-a',
        name: 'Self Active A',
        state: 'running',
        runningWorkerCount: 0,
        workers: []
      }),
      botData: makeEmptyBotData('bot-self-a'),
      activeChatSessionId: null
    })
    const synthBotCardsA = colsSelfNoItems.active.filter((c) => c.origin === 'synthetic_bot')
    assert.equal(synthBotCardsA.length, 1, 'Bot self active without items must emit 1 synthetic_bot card')
    assert.equal(synthBotCardsA[0].tier, 'running')

    // Red Line 3b: Bot self active with 0 workers & uncovered non-Home activeChatSessionId -> adds 1 synthetic_bot card
    const colsSelfUncoveredChat = buildBotKanbanColumns({
      bot: makeBotNode({
        id: 'bot-self-b',
        name: 'Self Active B',
        state: 'running',
        runningWorkerCount: 0,
        workers: []
      }),
      botData: makeEmptyBotData('bot-self-b', {
        inProgressItems: [
          makeKanbanItem({
            uid: 'ip-existing-side',
            status: 'in_progress',
            chatId: 'sess-side-covered-10',
            chatKind: 'side'
          })
        ]
      }),
      activeChatSessionId: 'sess-side-untracked-99'
    })
    assert.equal(
      colsSelfUncoveredChat.active.filter((c) => c.origin === 'synthetic_bot').length,
      1,
      'Uncovered active chat session must emit 1 synthetic_bot card'
    )

    // Red Line 3c: Bot self active with 0 workers, activeChatSessionId === null, AND existing in_progress item -> 0 synthetic_bot cards
    const colsSelfCoveredNullChat = buildBotKanbanColumns({
      bot: makeBotNode({
        id: 'bot-self-c',
        name: 'Self Active C',
        state: 'running',
        runningWorkerCount: 0,
        workers: []
      }),
      botData: makeEmptyBotData('bot-self-c', {
        inProgressItems: [
          makeKanbanItem({
            uid: 'ip-already-present',
            status: 'in_progress',
            chatId: 'sess-side-20',
            chatKind: 'side'
          })
        ]
      }),
      activeChatSessionId: null
    })
    assert.equal(
      colsSelfCoveredNullChat.active.filter((c) => c.origin === 'synthetic_bot').length,
      0,
      'When activeChatSessionId is null and an in_progress item already exists, must NOT fabricate a synthetic_bot card'
    )
  })
})
