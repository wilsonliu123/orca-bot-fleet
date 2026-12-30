import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { describe, it } from 'node:test'
import type { OrcaWorkerApi } from 'orca/worker'
import {
  type OrchestrationWorkerLookupInput,
  type ParsedInboxMessage,
  type WorktreePsSessionInput,
  buildSessionLookupFromWorktreePs,
  buildWorkerOwnerLookup,
  resolveCollabGraphWithMeta
} from './collab.ts'
import {
  type BotKanbanColumns,
  type BuildBotKanbanColumnsInput,
  type KanbanCard,
  buildBotKanbanColumns
} from './kanban-model.ts'
import {
  type CliExecJsonFn,
  parseBotDoneItemsPayload,
  parseBotOpenItemsPayload,
  parseWorktreePsPayload
} from './orca-cli.ts'
import type {
  BotState,
  FleetBotNode,
  FleetKanbanBotData,
  FleetKanbanDataResponse,
  FleetKanbanItem,
  FleetPeerEdge,
  FleetSnapshot,
  FleetWorkerNode
} from './protocol.ts'
import { FleetEngine } from './worker.ts'

// ============================================================================
// B1 Independent Acceptance Lock Suite (Backend / Data Model / CLI / Budgets)
// Feature: orca-bot-fleet Kanban Real-Time Ball Ownership & Cross-Bot Jump v2
// Scope: A1 (Strong Evidence + 0 Extra CLI + 30-Bot Budget + Manifest),
//        A2 (2a/2b/2c/2d 100% Strong-Evidence Attribution & Unattributed),
//        A3 (Short-Format PR Links owner/repo#N + Negative Security Guardrails)
// ============================================================================

const SRC_DIR = path.dirname(new URL(import.meta.url).pathname)
const REPO_ROOT = path.resolve(SRC_DIR, '..')
const MANIFEST_FILE = path.join(REPO_ROOT, 'orca-plugin.json')

const BASE_NOW = 1_768_200_000_000

const BASELINE_CAPABILITIES = [
  'workspace:read',
  'workspace:write',
  'agent:read',
  'storage:own'
] as const

const ALLOWED_HOT_PATH_SUBCOMMANDS = new Set([
  'worktree ps',
  'orchestration worker-list',
  'orchestration inbox',
  'bot item',
  'bot list',
  'automations list'
])

// Structural v2 contract extensions (keeps Phase Red compiling cleanly with zero TS2339)
type PeerEdgeWithEvidence = FleetPeerEdge & {
  sourceChatId?: string | null
  sourceDispatchId?: string | null
}

type OrchWorkerLookupWithEvidence = OrchestrationWorkerLookupInput & {
  dispatchId?: string | null
  originChatId?: string | null
}

type BuildColumnsInputV2 = BuildBotKanbanColumnsInput & {
  peerStateByBotId?: ReadonlyMap<string, BotState>
}

type BotKanbanColumnsV2 = BotKanbanColumns & {
  unattributed?: KanbanCard[]
}

function asEvidenceEdge(edge: FleetPeerEdge): PeerEdgeWithEvidence {
  return edge as PeerEdgeWithEvidence
}

function asV2Columns(cols: BotKanbanColumns): BotKanbanColumnsV2 {
  return cols as BotKanbanColumnsV2
}

// ============================================================================
// Deterministic Factories (Distinct, Non-Default Values)
// ============================================================================

function makeKanbanItem(
  overrides: Partial<FleetKanbanItem> & { uid: string; title: string }
): FleetKanbanItem {
  return {
    number: overrides.number ?? 101,
    status: overrides.status ?? 'in_progress',
    doneMeans: overrides.doneMeans ?? 'All checks verified',
    question: overrides.question ?? null,
    waitText: overrides.waitText ?? null,
    waitAt: overrides.waitAt ?? null,
    chatId: overrides.chatId ?? `chat-${overrides.uid}`,
    chatKind: overrides.chatKind ?? 'side',
    prLink: overrides.prLink ?? null,
    dispatchRefs: overrides.dispatchRefs ?? [],
    createdAt: overrides.createdAt ?? BASE_NOW - 120_000,
    updatedAt: overrides.updatedAt ?? BASE_NOW - 5_000,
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

function makeWorkerNode(overrides: Partial<FleetWorkerNode> = {}): FleetWorkerNode {
  return {
    id: overrides.id ?? 'wk-alpha-501',
    workspaceListId: overrides.workspaceListId ?? 'ws-wk-alpha-501',
    worktreeId: overrides.worktreeId ?? 'wt-alpha-501',
    path: overrides.path ?? '/work/repo/feat-ball-ownership',
    name: overrides.name ?? 'worker-ball',
    repo: overrides.repo ?? 'orca-bot-fleet',
    branch: overrides.branch ?? 'feat/ball-ownership',
    agent: overrides.agent ?? 'codex',
    state: overrides.state ?? 'working',
    taskTitle: overrides.taskTitle ?? 'Implement strong attribution',
    terminalId: overrides.terminalId ?? null,
    dispatchId: overrides.dispatchId ?? 'ctx_alpha_501',
    taskId: overrides.taskId ?? 'task_alpha_501',
    originChatId: overrides.originChatId ?? null,
    prLink: overrides.prLink ?? null,
    lastActivityAt: overrides.lastActivityAt ?? BASE_NOW - 4_000
  }
}

function makeBotNode(
  overrides: Partial<FleetBotNode> & { id: string; name: string }
): FleetBotNode {
  return {
    dirName: overrides.dirName ?? overrides.id,
    agent: overrides.agent ?? 'codex',
    workspaceListId: overrides.workspaceListId ?? `folder:${overrides.id}`,
    path: overrides.path ?? `/bots/${overrides.id}`,
    avatarKey: overrides.avatarKey ?? null,
    avatarColor: overrides.avatarColor ?? '#38bdf8',
    groupId: overrides.groupId ?? 'grp-core',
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
    lastActivityAt: overrides.lastActivityAt ?? BASE_NOW - 3_000,
    justFinishedAt: overrides.justFinishedAt ?? null,
    specialty: overrides.specialty ?? 'Engineering',
    ...overrides
  }
}

function makeEvidenceEdge(
  overrides: Partial<PeerEdgeWithEvidence> & { peerBotId: string; peerBotName: string }
): PeerEdgeWithEvidence {
  return {
    direction: overrides.direction ?? 'outbound',
    kind: overrides.kind ?? 'pending',
    targetChatId: overrides.targetChatId ?? `chat-dst-${overrides.peerBotId}`,
    topicShort: overrides.topicShort ?? `Review with ${overrides.peerBotName}`,
    sourceChatId: overrides.sourceChatId ?? null,
    sourceDispatchId: overrides.sourceDispatchId ?? null,
    ...overrides
  }
}

interface TestBotSpec {
  id: string
  dir: string
  name: string
}

async function withFleetEngine(
  bots: readonly TestBotSpec[],
  nowRef: { value: number },
  cliExecFn: CliExecJsonFn,
  run: (ctx: {
    engine: FleetEngine
    botPaths: Map<string, string>
    request: <T = unknown>(name: string, input?: unknown, panelId?: string) => Promise<T>
  }) => Promise<void>
): Promise<void> {
  const botsRoot = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'orca-fleet-ball-')))
  const botPaths = new Map<string, string>()

  const workspaces = bots.map((spec, idx) => {
    const dir = path.join(botsRoot, spec.id)
    fs.mkdirSync(dir, { recursive: true })
    fs.writeFileSync(
      path.join(dir, 'bot.json'),
      JSON.stringify({ id: spec.id, name: spec.name, agent: 'codex' })
    )
    botPaths.set(spec.id, dir)
    return {
      id: `folder:${spec.id}`,
      kind: 'folder',
      name: spec.name,
      path: dir,
      branch: null,
      hostId: 'local',
      status: {
        state: 'inactive',
        unread: false,
        terminalCount: 0,
        lastActivityAt: nowRef.value - (idx + 1) * 2_000
      }
    }
  })

  const storage = new Map<string, unknown>()
  const rpcs = new Map<string, (input: unknown, ctx: unknown) => unknown>()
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
      post() {}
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
    patchDebounceMs: 5,
    reconcileIntervalMs: 60_000,
    cliExecFn
  })

  try {
    await engine.start()
    await run({
      engine,
      botPaths,
      request: async <T = unknown>(
        name: string,
        input?: unknown,
        panelId = 'panel-ball-1'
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

async function waitFor(predicate: () => boolean, timeoutMs = 800, stepMs = 15): Promise<boolean> {
  const deadline = Date.now() + timeoutMs
  while (Date.now() <= deadline) {
    if (predicate()) return true
    await new Promise((r) => setTimeout(r, stepMs))
  }
  return predicate()
}

// ============================================================================
// A1. Strong-Evidence Fields (sourceChatId / sourceDispatchId), 0 Extra CLI,
//     30-Bot Payload Budgets, and Zero-Permission-Change Guardrail
// ============================================================================

describe('A1: FleetPeerEdge strong-evidence fields, 0 extra CLI polling, 30-Bot budget & manifest guardrail', () => {
  it('A1.1a populates sourceChatId and sourceDispatchId in resolveCollabGraphWithMeta from in-memory sessionLookup & workerOwnerLookup', () => {
    const botIdByPath = new Map<string, string>([
      ['/bots/alpha', 'bot-alpha'],
      ['/bots/beta', 'bot-beta'],
      ['/bots/gamma', 'bot-gamma']
    ])
    const botIdByNameLower = new Map<string, string>([
      ['alpha lead', 'bot-alpha'],
      ['beta reviewer', 'bot-beta'],
      ['gamma auditor', 'bot-gamma']
    ])
    const botNameById = new Map<string, string>([
      ['bot-alpha', 'Alpha Lead'],
      ['bot-beta', 'Beta Reviewer'],
      ['bot-gamma', 'Gamma Auditor']
    ])

    const worktrees: WorktreePsSessionInput[] = [
      {
        path: '/bots/alpha',
        botName: 'Alpha Lead',
        botHome: true,
        lastActivityAt: BASE_NOW - 2_000,
        agents: [
          {
            orcaSessionId: 'chat-alpha-side-91',
            state: 'working',
            updatedAt: BASE_NOW - 1_500,
            paneKey: 'structured-agent-session-chat-alpha-side-91:tab-1'
          },
          {
            orcaSessionId: 'chat-alpha-home-10',
            state: 'working',
            updatedAt: BASE_NOW - 1_800,
            paneKey: 'structured-agent-session-chat-alpha-home-10:tab-0'
          }
        ]
      },
      {
        path: '/work/alpha/wt-active-77',
        botName: 'Alpha Lead',
        botHome: false,
        lastActivityAt: BASE_NOW - 1_200,
        agents: [
          {
            orcaSessionId: 'wk-sess-77',
            state: 'working',
            updatedAt: BASE_NOW - 1_200,
            parentPaneKey: 'structured-agent-session-chat-alpha-home-10:tab-0'
          }
        ]
      },
      {
        path: '/bots/beta',
        botName: 'Beta Reviewer',
        botHome: true,
        lastActivityAt: BASE_NOW - 1_000,
        agents: [
          {
            orcaSessionId: 'chat-beta-collab-42',
            state: 'working',
            updatedAt: BASE_NOW - 1_000
          }
        ]
      },
      {
        path: '/bots/gamma',
        botName: 'Gamma Auditor',
        botHome: true,
        lastActivityAt: BASE_NOW - 900,
        agents: [
          {
            orcaSessionId: 'chat-gamma-collab-83',
            state: 'working',
            updatedAt: BASE_NOW - 900
          }
        ]
      }
    ]

    const orchWorkers: OrchWorkerLookupWithEvidence[] = [
      {
        terminal: 'structworker_w77',
        workspacePath: '/work/alpha/wt-active-77',
        dispatchId: 'ctx_disp_alpha_77',
        originChatId: 'chat-alpha-home-10',
        state: 'working',
        outcome: 'in_progress',
        liveness: 'live'
      },
      {
        // Worker whose worktree is already absent from worktree ps, but still known via orchWorkers + originChatId
        terminal: 'structworker_w88',
        workspacePath: '/work/alpha/wt-pruned-88',
        dispatchId: 'ctx_disp_alpha_88',
        originChatId: 'chat-alpha-side-91',
        state: 'waiting',
        outcome: 'in_progress',
        liveness: 'live'
      }
    ]

    const sessionLookup = buildSessionLookupFromWorktreePs(
      worktrees,
      botIdByPath,
      botIdByNameLower,
      botNameById
    )
    const workerOwnerLookup = buildWorkerOwnerLookup(
      orchWorkers,
      worktrees,
      botIdByPath,
      botIdByNameLower,
      botNameById,
      sessionLookup
    )

    const messages: ParsedInboxMessage[] = [
      {
        id: 'msg-bot-chat-1',
        type: 'question',
        from: 'orca_session_id:chat-alpha-side-91',
        to: 'orca_session_id:chat-beta-collab-42',
        subject: 'Validate ball-ownership schema',
        handled: false,
        requestId: null,
        createdAt: BASE_NOW - 4_000
      },
      {
        id: 'msg-worker-live-2',
        type: 'question',
        from: 'structworker_w77',
        to: 'orca_session_id:chat-gamma-collab-83',
        subject: 'Run security threat review',
        handled: false,
        requestId: null,
        createdAt: BASE_NOW - 3_000
      },
      {
        id: 'msg-worker-pruned-3',
        type: 'handoff',
        from: 'structworker_w88',
        to: 'orca_session_id:chat-beta-collab-42',
        subject: 'Follow up pruned worktree review',
        handled: false,
        requestId: null,
        createdAt: BASE_NOW - 2_000
      }
    ]

    const resolved = resolveCollabGraphWithMeta({
      messages,
      sessionLookup,
      workerOwnerLookup,
      nowMs: BASE_NOW
    })

    const alphaSummary = resolved.summaries.get('bot-alpha')
    assert.ok(alphaSummary, 'Expected collab summary for initiator bot-alpha')

    const toBetaDirect = alphaSummary.peerEdges.find(
      (e) =>
        e.direction === 'outbound' &&
        e.peerBotId === 'bot-beta' &&
        e.targetChatId === 'chat-beta-collab-42' &&
        e.topicShort.includes('Validate ball-ownership')
    )
    assert.ok(toBetaDirect, 'Expected outbound pending edge from Alpha side chat to Beta')
    assert.equal(
      asEvidenceEdge(toBetaDirect).sourceChatId,
      'chat-alpha-side-91',
      'Bot-chat-initiated outbound edge must carry initiator sourceChatId'
    )
    assert.equal(
      asEvidenceEdge(toBetaDirect).sourceDispatchId ?? null,
      null,
      'Bot-chat-initiated edge without worker dispatch should have null/undefined sourceDispatchId'
    )

    const toGammaWorker = alphaSummary.peerEdges.find(
      (e) =>
        e.direction === 'outbound' &&
        e.peerBotId === 'bot-gamma' &&
        e.targetChatId === 'chat-gamma-collab-83'
    )
    assert.ok(toGammaWorker, 'Expected outbound pending edge from structworker_w77 to Gamma')
    assert.equal(
      asEvidenceEdge(toGammaWorker).sourceDispatchId,
      'ctx_disp_alpha_77',
      'Worker-initiated outbound edge must carry sourceDispatchId from orchestration worker-list'
    )
    assert.equal(
      asEvidenceEdge(toGammaWorker).sourceChatId,
      'chat-alpha-home-10',
      'Worker-initiated outbound edge must carry origin sourceChatId'
    )

    // Worker whose worktree is gone from worktree ps must still resolve owner via originChatId -> sessionLookup
    const prunedWorkerEdge = alphaSummary.peerEdges.find(
      (e) =>
        e.direction === 'outbound' &&
        asEvidenceEdge(e).sourceDispatchId === 'ctx_disp_alpha_88'
    )
    assert.ok(
      prunedWorkerEdge,
      'Worker absent from worktree ps must still emit outbound edge with sourceDispatchId via hot-path worker-list + sessionLookup'
    )
    assert.equal(
      asEvidenceEdge(prunedWorkerEdge).sourceChatId,
      'chat-alpha-side-91',
      'Pruned worker edge must preserve normalized sourceChatId'
    )
  })

  it('A1.1b FleetEngine hot-path emits sourceChatId & sourceDispatchId with 0 extra background CLI polling commands', async () => {
    const nowRef = { value: BASE_NOW }
    const cliCalls: string[][] = []
    const specs: TestBotSpec[] = [
      { id: 'bot-orch', dir: 'orch', name: 'Orchestrator' },
      { id: 'bot-sec', dir: 'sec', name: 'Security Reviewer' }
    ]

    let orchPath = ''
    let secPath = ''

    await withFleetEngine(
      specs,
      nowRef,
      async (args) => {
        cliCalls.push([...args])
        if (args[0] === 'worktree' && args[1] === 'ps') {
          return {
            ok: true,
            result: {
              worktrees: [
                {
                  worktreeId: 'wt-home-orch',
                  displayName: 'orch',
                  path: orchPath,
                  bot: 'Orchestrator',
                  botHome: true,
                  lastActivityAt: nowRef.value - 2_000,
                  agents: [
                    {
                      orcaSessionId: 'chat-orch-side-501',
                      state: 'working',
                      updatedAt: nowRef.value - 2_000,
                      paneKey: 'structured-agent-session-chat-orch-side-501:tab-1'
                    }
                  ]
                },
                {
                  worktreeId: 'wt-worker-502',
                  displayName: 'feat-auth',
                  path: '/work/orch/feat-auth',
                  bot: 'Orchestrator',
                  botHome: false,
                  lastActivityAt: nowRef.value - 1_500,
                  agents: [
                    {
                      orcaSessionId: 'wk-sess-502',
                      state: 'working',
                      updatedAt: nowRef.value - 1_500,
                      parentPaneKey: 'structured-agent-session-chat-orch-side-501:tab-1'
                    }
                  ]
                },
                {
                  worktreeId: 'wt-home-sec',
                  displayName: 'sec',
                  path: secPath,
                  bot: 'Security Reviewer',
                  botHome: true,
                  lastActivityAt: nowRef.value - 1_000,
                  agents: [
                    {
                      orcaSessionId: 'chat-sec-collab-901',
                      state: 'working',
                      updatedAt: nowRef.value - 1_000
                    }
                  ]
                }
              ]
            }
          }
        }
        if (args[0] === 'orchestration' && args[1] === 'worker-list') {
          return {
            ok: true,
            result: {
              workers: [
                {
                  dispatchId: 'ctx_orch_worker_502',
                  taskId: 'task_502',
                  state: 'working',
                  outcome: 'in_progress',
                  liveness: 'live',
                  agent: 'codex',
                  terminal: 'structworker_w502',
                  terminalState: 'active',
                  workspace: 'local::/work/orch/feat-auth',
                  originChatId: 'chat-orch-side-501'
                }
              ]
            }
          }
        }
        if (args[0] === 'orchestration' && args[1] === 'inbox') {
          return {
            ok: true,
            result: {
              messages: [
                {
                  id: 'msg-e2e-502',
                  type: 'question',
                  from: 'structworker_w502',
                  to: 'orca_session_id:chat-sec-collab-901',
                  subject: 'Audit OAuth PKCE flow',
                  handled: false,
                  createdAt: nowRef.value - 1_000
                }
              ]
            }
          }
        }
        if (args[0] === 'bot' && args[1] === 'item') {
          return { ok: true, result: { items: [] } }
        }
        return { ok: true, result: {} }
      },
      async ({ engine, botPaths, request }) => {
        orchPath = botPaths.get('bot-orch')!
        secPath = botPaths.get('bot-sec')!

        await request<FleetSnapshot>('fleet.connect', { visible: true })
        engine.scheduleWorktreePsRefresh()

        const hydrated = await waitFor(() => {
          const snap = engine.buildSnapshot()
          const orch = snap.bots.find((b) => b.id === 'bot-orch')
          return Boolean(orch && orch.peerEdges.length > 0)
        })
        assert.ok(hydrated, 'Expected FleetEngine hot-path refresh to hydrate peerEdges')

        const snap = engine.buildSnapshot()
        const orchBot = snap.bots.find((b) => b.id === 'bot-orch')!
        const edge = orchBot.peerEdges.find(
          (e) => e.direction === 'outbound' && e.peerBotId === 'bot-sec'
        )
        assert.ok(edge, 'Expected outbound peerEdge from Orchestrator to Security Reviewer')
        assert.equal(
          asEvidenceEdge(edge).sourceDispatchId,
          'ctx_orch_worker_502',
          'FleetSnapshot outbound peerEdge must include sourceDispatchId from hot-path worker-list'
        )
        assert.equal(
          asEvidenceEdge(edge).sourceChatId,
          'chat-orch-side-501',
          'FleetSnapshot outbound peerEdge must include sourceChatId from hot-path session/worker metadata'
        )

        // Strict 0 extra background CLI polling commands guardrail
        assert.ok(cliCalls.length > 0, 'Expected baseline hot-path CLI calls to run')
        for (const call of cliCalls) {
          const subcmd = `${call[0] ?? ''} ${call[1] ?? ''}`.trim()
          assert.ok(
            ALLOWED_HOT_PATH_SUBCOMMANDS.has(subcmd),
            `Unexpected extra background CLI command "${call.join(' ')}" (subcmd="${subcmd}") — must stay 0 extra CLI polling`
          )
        }
      }
    )
  })

  it('A1.2 enforces 30-Bot scale payload guardrails (< 48 KiB FleetSnapshot & < 96 KiB fleet.kanbanData) with strong-evidence fields populated', async () => {
    const nowRef = { value: BASE_NOW }
    const specs: TestBotSpec[] = Array.from({ length: 30 }, (_, i) => ({
      id: `bot-scale-${i + 1}`,
      dir: `scale-${i + 1}`,
      name: `Fleet Bot ${i + 1}`
    }))

    await withFleetEngine(
      specs,
      nowRef,
      async (args) => {
        if (args[0] === 'automations' && args[1] === 'list') {
          return { ok: true, result: { automations: [] } }
        }
        return { ok: true, result: { worktrees: [], workers: [], items: [], messages: [] } }
      },
      async ({ engine, botPaths, request }) => {
        await request<FleetSnapshot>('fleet.connect', { visible: true })

        // Build 30-bot realistic worktrees, orchWorkers, and cross-bot inbox messages
        const worktrees = parseWorktreePsPayload({
          ok: true,
          result: {
            worktrees: specs.map((spec, idx) => ({
              worktreeId: `wt-home-${spec.id}`,
              displayName: spec.dir,
              repo: 'orca-bot-fleet',
              branch: 'main',
              path: botPaths.get(spec.id)!,
              bot: spec.name,
              botHome: true,
              lastActivityAt: nowRef.value - (idx + 1) * 500,
              agents: [
                {
                  orcaSessionId: `chat-home-${spec.id}`,
                  state: 'working',
                  updatedAt: nowRef.value - 1_000,
                  paneKey: `structured-agent-session-chat-home-${spec.id}:tab-1`
                }
              ]
            }))
          }
        })

        const orchWorkers = specs.slice(0, 15).map((spec, idx) => ({
          dispatchId: `ctx_scale_disp_${idx + 1}`,
          taskId: `task_scale_${idx + 1}`,
          state: 'working',
          outcome: 'in_progress',
          liveness: 'live',
          agent: 'codex',
          terminal: `structworker_scale_${idx + 1}`,
          terminalState: 'active',
          workspaceId: `local::${botPaths.get(spec.id)!}`,
          workspacePath: botPaths.get(spec.id)!,
          originChatId: `chat-home-${spec.id}`
        }))

        const inboxMessages: ParsedInboxMessage[] = specs.slice(0, 15).map((spec, idx) => ({
          id: `msg-scale-${idx + 1}`,
          type: 'question',
          from: `structworker_scale_${idx + 1}`,
          to: `orca_session_id:chat-home-bot-scale-${idx + 16}`,
          subject: `Cross-bot handoff review #${idx + 1}`,
          handled: false,
          requestId: null,
          createdAt: nowRef.value - 1_200
        }))

        engine.applyInboxMessages(inboxMessages)
        engine.applyWorktreePsSnapshot(worktrees, orchWorkers, nowRef.value)

        for (let i = 0; i < specs.length; i += 1) {
          const spec = specs[i]
          const parsed = parseBotOpenItemsPayload({
            ok: true,
            result: {
              items: [
                {
                  uid: `scale-item-ip-${i + 1}`,
                  number: 100 + i,
                  status: 'in_progress',
                  title: `Ship ball ownership module #${i + 1}`,
                  doneMeans: 'Tests pass',
                  chat: { id: `chat-side-${spec.id}`, kind: 'side' },
                  links: [{ kind: 'dispatch', ref: `ctx_scale_disp_${i + 1}` }],
                  createdAt: nowRef.value - 60_000,
                  updatedAt: nowRef.value - 2_000
                },
                {
                  uid: `scale-item-w-${i + 1}`,
                  number: 200 + i,
                  status: 'waiting',
                  title: `Await peer signoff #${i + 1}`,
                  wait: { text: 'Waiting on reviewer', at: nowRef.value - 3_000 },
                  chat: { id: `chat-wait-${spec.id}`, kind: 'side' },
                  links: [],
                  createdAt: nowRef.value - 50_000,
                  updatedAt: nowRef.value - 3_000
                }
              ]
            }
          })
          engine.applyOpenItems(spec.id, parsed, nowRef.value + 5)
        }

        const snap = engine.buildSnapshot()
        assert.equal(snap.bots.length, 30)

        // Ensure strong-evidence fields are actually serialized into the snapshot being measured
        const sampleBot = snap.bots.find((b) => b.id === 'bot-scale-1')!
        const sampleEdge = sampleBot.peerEdges.find((e) => e.direction === 'outbound')
        assert.ok(sampleEdge, 'Expected outbound peerEdge on bot-scale-1')
        assert.equal(
          asEvidenceEdge(sampleEdge).sourceDispatchId,
          'ctx_scale_disp_1',
          '30-Bot budget check requires sourceDispatchId to be populated on serialized peerEdges'
        )
        assert.equal(
          asEvidenceEdge(sampleEdge).sourceChatId,
          'chat-home-bot-scale-1',
          '30-Bot budget check requires sourceChatId to be populated on serialized peerEdges'
        )

        const snapBytes = Buffer.byteLength(JSON.stringify(snap), 'utf8')
        assert.ok(
          snapBytes < 48 * 1024,
          `30-Bot FleetSnapshot exceeded 48 KiB (49,152 B) guardrail: ${snapBytes} bytes`
        )

        const kanbanRes = await request<FleetKanbanDataResponse>('fleet.kanbanData', {
          includeAutomations: true
        })
        const kanbanBytes = Buffer.byteLength(JSON.stringify(kanbanRes), 'utf8')
        assert.ok(
          kanbanBytes < 96 * 1024,
          `30-Bot fleet.kanbanData exceeded 96 KiB (98,304 B) guardrail: ${kanbanBytes} bytes`
        )
      }
    )
  })

  it('A1.3 preserves exact 4 capabilities in orca-plugin.json with needsReconsent = false', () => {
    const manifest = JSON.parse(fs.readFileSync(MANIFEST_FILE, 'utf8')) as {
      capabilities: Array<{ kind: string }>
    }
    const kinds = manifest.capabilities.map((c) => c.kind)
    const baselineSet = new Set<string>(BASELINE_CAPABILITIES)
    const needsReconsent = kinds.some((k) => !baselineSet.has(k))

    assert.equal(needsReconsent, false, 'No new capability may trigger plugin reconsent')
    assert.deepEqual(
      kinds,
      [...BASELINE_CAPABILITIES],
      'orca-plugin.json must strictly keep the 4 baseline capabilities'
    )
  })
})

// ============================================================================
// A2. 100% Strong-Evidence Attribution (in_progress, needs_you, waiting)
//     & Zero-Guess / Unattributed Separation Red Lines
// ============================================================================

describe('A2: 100% strong-evidence peer attribution & unattributed separation in kanban-model.ts', () => {
  it('A2.1 (2a) attributes outbound pending edges by sourceDispatchId across in_progress, needs_you, and waiting even when workers[] is empty', () => {
    const itemInProgress = makeKanbanItem({
      uid: 'item-2a-ip',
      number: 401,
      status: 'in_progress',
      title: 'Build payment webhook router',
      chatId: 'chat-home-2a',
      chatKind: 'home',
      dispatchRefs: ['ctx_older_001', 'ctx_disp_ip_401']
    })
    const itemNeedsYou = makeKanbanItem({
      uid: 'item-2a-ny',
      number: 402,
      status: 'needs_you',
      title: 'Approve database migration plan',
      question: 'Proceed with online backfill?',
      chatId: 'chat-home-2a',
      chatKind: 'home',
      dispatchRefs: ['ctx_disp_ny_402']
    })
    const itemWaiting = makeKanbanItem({
      uid: 'item-2a-wait',
      number: 403,
      status: 'waiting',
      title: 'Wait for QA load test report',
      waitText: 'Pending benchmark numbers',
      chatId: 'chat-home-2a',
      chatKind: 'home',
      dispatchRefs: ['ctx_disp_wait_403']
    })

    const edgeIp = makeEvidenceEdge({
      peerBotId: 'bot-sec-2a',
      peerBotName: 'Security Auditor',
      targetChatId: 'chat-sec-side-401',
      topicShort: 'Webhook HMAC review',
      sourceDispatchId: 'ctx_disp_ip_401',
      sourceChatId: 'chat-home-2a'
    })
    const edgeNy = makeEvidenceEdge({
      peerBotId: 'bot-dba-2a',
      peerBotName: 'DBA Advisor',
      targetChatId: 'chat-dba-side-402',
      topicShort: 'Migration lock check',
      sourceDispatchId: 'ctx_disp_ny_402',
      sourceChatId: 'chat-home-2a'
    })
    const edgeWait = makeEvidenceEdge({
      peerBotId: 'bot-qa-2a',
      peerBotName: 'QA Runner',
      targetChatId: 'chat-qa-side-403',
      topicShort: 'P99 latency verification',
      sourceDispatchId: 'ctx_disp_wait_403',
      sourceChatId: 'chat-home-2a'
    })

    // Crucially: bot.workers is EMPTY (simulating worker worktrees already removed from worktree ps)
    const bot = makeBotNode({
      id: 'bot-lead-2a',
      name: 'Lead Orchestrator',
      state: 'running_needs_you',
      workers: [],
      runningWorkerCount: 0,
      peerEdges: [edgeIp, edgeNy, edgeWait]
    })

    const cols = asV2Columns(
      buildBotKanbanColumns({
        bot,
        botData: makeBotData('bot-lead-2a', {
          inProgressItems: [itemInProgress],
          needsYouItems: [itemNeedsYou],
          waitingItems: [itemWaiting]
        })
      })
    )

    const byUid = new Map(
      cols.active.filter((c) => c.origin === 'item' && c.item).map((c) => [c.item!.uid, c])
    )

    assert.deepEqual(
      byUid.get('item-2a-ip')?.attachedPeerEdges.map((e) => e.peerBotId),
      ['bot-sec-2a'],
      'in_progress item must receive outbound pending edge matched by non-index-0 sourceDispatchId even when worktree is gone'
    )
    assert.deepEqual(
      byUid.get('item-2a-ny')?.attachedPeerEdges.map((e) => e.peerBotId),
      ['bot-dba-2a'],
      'needs_you item must receive outbound pending edge matched by sourceDispatchId'
    )
    assert.deepEqual(
      byUid.get('item-2a-wait')?.attachedPeerEdges.map((e) => e.peerBotId),
      ['bot-qa-2a'],
      'waiting item must receive outbound pending edge matched by sourceDispatchId'
    )

    assert.ok(Array.isArray(cols.unattributed), 'BotKanbanColumns must expose unattributed array')
    assert.equal(
      cols.unattributed.filter((c) => c.origin === 'synthetic_peer_wait').length,
      0,
      'Matched dispatch edges must not leak into unattributed'
    )
  })

  it('A2.2 (2b) attributes by unique non-Home sourceChatId and NEVER false-matches targetChatId against initiator item.chatId', () => {
    const uniqueSideIp = makeKanbanItem({
      uid: 'item-2b-side-ip',
      number: 501,
      status: 'in_progress',
      title: 'Design API contract in side chat',
      chatId: 'chat-unique-side-501',
      chatKind: 'side',
      dispatchRefs: []
    })
    const uniqueCollabWait = makeKanbanItem({
      uid: 'item-2b-collab-wait',
      number: 502,
      status: 'waiting',
      title: 'Sync release checklist',
      chatId: 'chat:chat-unique-collab-502',
      chatKind: 'collab',
      dispatchRefs: []
    })
    const trapItemCollision = makeKanbanItem({
      uid: 'item-2b-target-trap',
      number: 503,
      status: 'waiting',
      title: 'Unrelated waiting item with colliding chatId',
      waitText: 'Awaiting external vendor',
      chatId: 'chat-trap-collision-503',
      chatKind: 'side',
      dispatchRefs: []
    })
    const sharedSideA = makeKanbanItem({
      uid: 'item-2b-shared-a',
      number: 504,
      status: 'in_progress',
      title: 'Shared side chat task A',
      chatId: 'chat-shared-side-504',
      chatKind: 'side',
      dispatchRefs: []
    })
    const sharedSideB = makeKanbanItem({
      uid: 'item-2b-shared-b',
      number: 505,
      status: 'waiting',
      title: 'Shared side chat task B',
      chatId: 'chat-shared-side-504',
      chatKind: 'side',
      dispatchRefs: []
    })

    // Positive 1: sourceDispatchId omitted, sourceChatId (with chat: prefix) hits unique non-Home in_progress item
    const edgeBySideChat = makeEvidenceEdge({
      peerBotId: 'bot-arch-2b',
      peerBotName: 'Architect',
      targetChatId: 'chat-dst-arch-901',
      topicShort: 'API schema check',
      sourceDispatchId: null,
      sourceChatId: 'chat:chat-unique-side-501'
    })
    // Positive 2: sourceDispatchId misses, falls back to unique non-Home sourceChatId on waiting item
    const edgeByCollabFallback = makeEvidenceEdge({
      peerBotId: 'bot-rel-2b',
      peerBotName: 'Release Bot',
      targetChatId: 'chat-dst-rel-902',
      topicShort: 'Checklist verification',
      sourceDispatchId: 'ctx_nonexistent_999',
      sourceChatId: 'chat-unique-collab-502'
    })
    // Negative Red Line 1: targetChatId collides with trapItemCollision.chatId, but sourceChatId does NOT match!
    const edgeTargetCollisionMismatch = makeEvidenceEdge({
      peerBotId: 'bot-trap-1',
      peerBotName: 'Trap Peer One',
      targetChatId: 'chat-trap-collision-503',
      topicShort: 'Must never attach via targetChatId',
      sourceDispatchId: null,
      sourceChatId: 'chat-unrelated-source-777'
    })
    // Negative Red Line 2: sourceChatId is null and targetChatId collides with trapItemCollision.chatId
    const edgeTargetCollisionNullSource = makeEvidenceEdge({
      peerBotId: 'bot-trap-2',
      peerBotName: 'Trap Peer Two',
      targetChatId: 'chat-trap-collision-503',
      topicShort: 'Null source must never match targetChatId',
      sourceDispatchId: null,
      sourceChatId: null
    })
    // Negative Red Line 3: sourceChatId points to ambiguous non-Home chat shared by 2 active items
    const edgeAmbiguousNonHome = makeEvidenceEdge({
      peerBotId: 'bot-ambig-3',
      peerBotName: 'Ambiguous Peer',
      targetChatId: 'chat-dst-ambig-903',
      topicShort: 'Shared side chat must not guess',
      sourceDispatchId: null,
      sourceChatId: 'chat-shared-side-504'
    })

    const bot = makeBotNode({
      id: 'bot-lead-2b',
      name: 'Origin Bot 2B',
      peerEdges: [
        edgeBySideChat,
        edgeByCollabFallback,
        edgeTargetCollisionMismatch,
        edgeTargetCollisionNullSource,
        edgeAmbiguousNonHome
      ]
    })

    const cols = asV2Columns(
      buildBotKanbanColumns({
        bot,
        botData: makeBotData('bot-lead-2b', {
          inProgressItems: [uniqueSideIp, sharedSideA],
          waitingItems: [uniqueCollabWait, trapItemCollision, sharedSideB]
        })
      })
    )

    const byUid = new Map(
      cols.active.filter((c) => c.origin === 'item' && c.item).map((c) => [c.item!.uid, c])
    )

    assert.deepEqual(
      byUid.get('item-2b-side-ip')?.attachedPeerEdges.map((e) => e.peerBotId),
      ['bot-arch-2b'],
      'Unique non-Home side chat sourceChatId (chat:-prefixed) must attach to in_progress item'
    )
    assert.deepEqual(
      byUid.get('item-2b-collab-wait')?.attachedPeerEdges.map((e) => e.peerBotId),
      ['bot-rel-2b'],
      'Unmatched sourceDispatchId must fall back to unique non-Home sourceChatId'
    )

    // Strict negative red lines
    assert.equal(
      byUid.get('item-2b-target-trap')?.attachedPeerEdges.length,
      0,
      'RED LINE: must NEVER match edge.targetChatId against initiator item.chatId'
    )
    assert.equal(
      byUid.get('item-2b-shared-a')?.attachedPeerEdges.length,
      0,
      'Ambiguous shared non-Home chatId must not guess item A'
    )
    assert.equal(
      byUid.get('item-2b-shared-b')?.attachedPeerEdges.length,
      0,
      'Ambiguous shared non-Home chatId must not guess item B'
    )

    assert.ok(Array.isArray(cols.unattributed), 'BotKanbanColumns must expose unattributed array')
    assert.deepEqual(
      cols.unattributed
        .filter((c) => c.origin === 'synthetic_peer_wait')
        .map((c) => c.peerEdge?.peerBotId)
        .sort(),
      ['bot-ambig-3', 'bot-trap-1', 'bot-trap-2'],
      'All 3 non-attributable edges must land in unattributed'
    )
  })

  it('A2.3 (2c) retains all 3 concurrent outbound pending peer holders without truncating to [0] and sorts needs_you first', () => {
    const multiBallItem = makeKanbanItem({
      uid: 'item-2c-multi',
      number: 601,
      status: 'in_progress',
      title: 'Release v0.12 multi-bot review',
      chatId: 'chat-multi-601',
      chatKind: 'side',
      dispatchRefs: ['ctx_multi_run_1', 'ctx_multi_ny_2']
    })

    const edgeRunning = makeEvidenceEdge({
      peerBotId: 'bot-peer-run',
      peerBotName: 'Build Runner',
      targetChatId: 'chat-dst-run-601',
      topicShort: 'Compile bundle',
      sourceDispatchId: 'ctx_multi_run_1',
      sourceChatId: 'chat-multi-601'
    })
    const edgeWaiting = makeEvidenceEdge({
      peerBotId: 'bot-peer-wait',
      peerBotName: 'Docs Bot',
      targetChatId: 'chat-dst-wait-602',
      topicShort: 'Update changelog',
      sourceDispatchId: null,
      sourceChatId: 'chat-multi-601'
    })
    const edgeNeedsYou = makeEvidenceEdge({
      peerBotId: 'bot-peer-ny',
      peerBotName: 'Security Gate',
      targetChatId: 'chat-dst-ny-603',
      topicShort: 'Sign off IAM diff',
      sourceDispatchId: 'ctx_multi_ny_2',
      sourceChatId: 'chat-multi-601'
    })

    const bot = makeBotNode({
      id: 'bot-lead-2c',
      name: 'Release Lead',
      peerEdges: [edgeRunning, edgeWaiting, edgeNeedsYou]
    })

    const peerStateByBotId = new Map<string, BotState>([
      ['bot-peer-run', 'running'],
      ['bot-peer-wait', 'waiting'],
      ['bot-peer-ny', 'needs_you']
    ])

    const input: BuildColumnsInputV2 = {
      bot,
      botData: makeBotData('bot-lead-2c', {
        inProgressItems: [multiBallItem]
      }),
      peerStateByBotId
    }

    const cols = asV2Columns(buildBotKanbanColumns(input))
    const card = cols.active.find((c) => c.item?.uid === 'item-2c-multi')
    assert.ok(card, 'Expected multi-ball task card in active list')
    assert.equal(
      card.attachedPeerEdges.length,
      3,
      'Must preserve ALL 3 concurrent peer holders (never silently drop 2nd/3rd)'
    )
    assert.deepEqual(
      card.attachedPeerEdges.map((e) => e.peerBotId),
      ['bot-peer-ny', 'bot-peer-run', 'bot-peer-wait'],
      'Holders must be prioritized with needs_you first, followed by running then waiting'
    )
  })

  it('A2.4 (2d) enforces Home-chat multi-item zero-guess anti-swallow and strict separation of unattributed activities', () => {
    // Home Chat has >= 2 open items, AND Item 1's title + waitText literally mention the peer bot & topic!
    const homeItemMentioningPeer = makeKanbanItem({
      uid: 'item-2d-home-1',
      number: 701,
      status: 'waiting',
      title: 'Security Auditor review for OAuth token exchange',
      waitText: 'Waiting for bot:Security Auditor to approve OAuth token exchange',
      chatId: 'chat-home-shared-700',
      chatKind: 'home',
      dispatchRefs: []
    })
    const homeItemOther = makeKanbanItem({
      uid: 'item-2d-home-2',
      number: 702,
      status: 'in_progress',
      title: 'Refactor worker backoff timer',
      chatId: 'chat-home-shared-700',
      chatKind: 'home',
      dispatchRefs: []
    })

    const homePeerEdge = makeEvidenceEdge({
      peerBotId: 'bot-sec-2d',
      peerBotName: 'Security Auditor',
      targetChatId: 'chat-sec-dst-701',
      topicShort: 'OAuth token exchange',
      sourceDispatchId: null,
      sourceChatId: 'chat-home-shared-700'
    })

    const orphanWorker = makeWorkerNode({
      id: 'wk-orphan-799',
      name: 'worker-orphan-799',
      dispatchId: 'ctx_orphan_unmatched_799',
      originChatId: 'chat-home-shared-700',
      taskTitle: 'Detached background benchmark'
    })

    const bot = makeBotNode({
      id: 'bot-home-2d',
      name: 'Home Stream Bot',
      state: 'running',
      runningWorkerCount: 1,
      workers: [orphanWorker],
      peerEdges: [homePeerEdge]
    })

    const cols = asV2Columns(
      buildBotKanbanColumns({
        bot,
        botData: makeBotData('bot-home-2d', {
          waitingItems: [homeItemMentioningPeer],
          inProgressItems: [homeItemOther]
        })
      })
    )

    // 1. Neither Home Chat item may absorb the peer edge by string/waitText/title heuristic
    for (const card of cols.active) {
      if (card.origin === 'item') {
        assert.equal(
          card.attachedPeerEdges.length,
          0,
          `RED LINE: Home-chat item ${card.item?.uid} must NEVER absorb peer edge via title/waitText keyword guessing`
        )
        assert.equal(
          card.attachedWorkers.length,
          0,
          `RED LINE: Home-chat item ${card.item?.uid} must NEVER absorb orphan worker`
        )
      }
    }

    // 2. Regular active list MUST NOT contain synthetic_worker or synthetic_peer_wait
    assert.equal(
      cols.active.some(
        (c) => c.origin === 'synthetic_worker' || c.origin === 'synthetic_peer_wait'
      ),
      false,
      'RED LINE: synthetic_worker and synthetic_peer_wait must NOT be mixed into regular cols.active rows'
    )

    // 3. Dedicated unattributed collection MUST contain both orphan worker and unattributed peer edge
    assert.ok(
      Array.isArray(cols.unattributed),
      'BotKanbanColumns must return dedicated unattributed array'
    )
    assert.equal(cols.unattributed.length, 2, 'Expected 2 unattributed entries (1 worker + 1 peer edge)')
    assert.ok(
      cols.unattributed.some(
        (c) => c.origin === 'synthetic_worker' && c.worker?.id === 'wk-orphan-799'
      ),
      'Orphan worker must appear in cols.unattributed'
    )
    assert.ok(
      cols.unattributed.some(
        (c) => c.origin === 'synthetic_peer_wait' && c.peerEdge?.peerBotId === 'bot-sec-2d'
      ),
      'Unattributed Home-chat cross-Bot edge must appear in cols.unattributed'
    )
  })
})

// ============================================================================
// A3. Short-Format PR Link Parsing (owner/repo#N) + Negative Security Guardrails
// ============================================================================

describe('A3: Short-format PR link parsing in links[kind=pr] & hostile-input rejection', () => {
  it('A3.1 parses owner/repo#N in links[kind=pr] for both open and done items while preserving full GitHub/GitLab URLs', () => {
    const openParsed = parseBotOpenItemsPayload({
      ok: true,
      result: {
        items: [
          {
            uid: 'pr-short-1',
            number: 801,
            status: 'in_progress',
            title: 'Short PR ref standard',
            links: [{ kind: 'pr', ref: 'acme-org/fleet-core#42' }],
            updatedAt: BASE_NOW - 1_000
          },
          {
            uid: 'pr-short-2',
            number: 802,
            status: 'waiting',
            title: 'Short PR ref with dots and underscores',
            links: [{ kind: 'pr', ref: 'my.org/service_api-v2#1098' }],
            updatedAt: BASE_NOW - 1_100
          },
          {
            uid: 'pr-full-gh',
            number: 803,
            status: 'in_progress',
            title: 'Full GitHub PR URL',
            links: [{ kind: 'pr', ref: 'https://github.com/acme-org/fleet-core/pull/77' }],
            updatedAt: BASE_NOW - 1_200
          },
          {
            uid: 'pr-full-gl',
            number: 804,
            status: 'in_progress',
            title: 'Full GitLab MR URL',
            links: [{ kind: 'pr', ref: 'https://gitlab.com/acme-org/fleet-core/-/merge_requests/88' }],
            updatedAt: BASE_NOW - 1_300
          },
          {
            uid: 'pr-wrong-kind',
            number: 805,
            status: 'in_progress',
            title: 'Non-PR link kind must not parse short ref as PR',
            links: [{ kind: 'dispatch', ref: 'acme-org/fleet-core#99' }],
            updatedAt: BASE_NOW - 1_400
          }
        ]
      }
    })

    const byUid = new Map(openParsed.allItems.map((it) => [it.uid, it]))

    assert.deepEqual(byUid.get('pr-short-1')?.prLink, {
      label: 'PR #42',
      url: 'https://github.com/acme-org/fleet-core/pull/42'
    })
    assert.deepEqual(byUid.get('pr-short-2')?.prLink, {
      label: 'PR #1098',
      url: 'https://github.com/my.org/service_api-v2/pull/1098'
    })
    assert.deepEqual(byUid.get('pr-full-gh')?.prLink, {
      label: 'PR #77',
      url: 'https://github.com/acme-org/fleet-core/pull/77'
    })
    assert.deepEqual(byUid.get('pr-full-gl')?.prLink, {
      label: 'MR !88',
      url: 'https://gitlab.com/acme-org/fleet-core/-/merge_requests/88'
    })
    assert.equal(
      byUid.get('pr-wrong-kind')?.prLink,
      null,
      'Non-pr link kind (e.g. dispatch) must not be converted into a PR link'
    )

    const doneParsed = parseBotDoneItemsPayload({
      ok: true,
      result: {
        items: [
          {
            uid: 'done-pr-short-1',
            number: 806,
            title: 'Done item with short PR ref',
            links: [{ kind: 'pr', ref: 'acme-org/fleet-core#42' }],
            updatedAt: BASE_NOW - 2_000,
            closedAt: BASE_NOW - 2_000
          }
        ]
      }
    })
    assert.deepEqual(doneParsed.items[0]?.prLink, {
      label: 'PR #42',
      url: 'https://github.com/acme-org/fleet-core/pull/42'
    })
  })

  it('A3.2 safely ignores invalid, malformed, or hostile PR ref strings', () => {
    const invalidRefs = [
      '',
      '   ',
      'acme-org/fleet-core',
      'acme-org/fleet-core#',
      'acme-org/fleet-core#abc',
      'acme-org/fleet-core#0',
      'acme-org/fleet-core#-5',
      '/fleet-core#42',
      'acme-org/#42',
      'acme org/fleet-core#42',
      'acme-org/fleet core#42',
      'a/b/c#42',
      '../../etc/passwd#42',
      'javascript:alert(1)#42',
      'javascript:acme/repo#42',
      'data:text/html,<h1>x</h1>#42',
      'acme-org/fleet-core#42?evil=1'
    ]

    const parsed = parseBotOpenItemsPayload({
      ok: true,
      result: {
        items: invalidRefs.map((ref, idx) => ({
          uid: `pr-invalid-${idx}`,
          number: 900 + idx,
          status: 'in_progress',
          title: `Invalid PR ref #${idx}`,
          links: [{ kind: 'pr', ref }],
          updatedAt: BASE_NOW - 500
        }))
      }
    })

    for (let i = 0; i < invalidRefs.length; i += 1) {
      const item = parsed.allItems[i]
      assert.equal(
        item.prLink,
        null,
        `Invalid/hostile PR ref "${invalidRefs[i]}" must be safely ignored (expected null, got ${JSON.stringify(item.prLink)})`
      )
    }
  })
})
