import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { describe, it } from 'node:test'
import type { OrcaWorkerApi } from 'orca/worker'
import {
  buildSessionLookupFromWorktreePs,
  buildWorkerOwnerLookup,
  extractStructWorkerId,
  parseOrchestrationInboxPayload,
  resolveCollabGraph
} from './collab.ts'
import {
  BoundedCliRunner,
  DEFAULT_INBOX_LIMIT,
  MAX_INBOX_LIMIT,
  fetchOrchestrationInboxLocal
} from './orca-cli.ts'
import { MESSAGES, SUPPORTED_LOCALES, getMessages } from './panel/i18n.ts'
import { buildSquadGraph } from './panel/squad-graph.ts'
import type { FleetBotNode, FleetGroup, FleetPeerEdge } from './protocol.ts'
import { FleetEngine } from './worker.ts'

const TEST_GROUPS: FleetGroup[] = [
  { id: 'grp-sipx', name: 'SIPX 專案線', order: 0, isCustom: false },
  { id: 'grp-project', name: '專案維護', order: 1, isCustom: false },
  { id: 'grp-staff', name: '跨專案幕僚', order: 2, isCustom: false },
  { id: 'grp-bridge', name: '群組橋接', order: 3, isCustom: false },
  { id: 'grp-uncategorized', name: '未分類', order: 99, isCustom: false, isSystemDefault: true }
]

function makeBot(id: string, name: string, overrides: Partial<FleetBotNode> = {}): FleetBotNode {
  return {
    id,
    dirName: id,
    name,
    agent: 'codex',
    workspaceListId: `folder:${id}`,
    path: `/tmp/bots/${id}`,
    avatarKey: null,
    avatarColor: null,
    groupId: 'grp-sipx',
    groupLocked: false,
    state: 'running',
    unread: false,
    needsYouCount: 0,
    needsYouItems: [],
    waitingCount: 0,
    plannedCount: 0,
    inProgressCount: 1,
    waitingLabel: null,
    peerEdges: [],
    runningWorkerCount: 1,
    workers: [
      {
        id: `wk-${id}`,
        workspaceListId: `wt-${id}`,
        worktreeId: `repo::/tmp/wk-${id}`,
        path: `/tmp/wk-${id}`,
        name: `feat-${id}`,
        repo: 'orca-bot-fleet',
        branch: `feat/${id}`,
        agent: 'codex',
        state: 'working',
        taskTitle: `Implement ${name}`,
        terminalId: null,
        dispatchId: `ctx_${id}`,
        taskId: `task_${id}`,
        prLink: null,
        lastActivityAt: 1_800_000_000_000
      }
    ],
    lastActivityAt: 1_800_000_000_000,
    justFinishedAt: null,
    specialty: '',
    ...overrides
  }
}

function makeEdge(
  peerBotId: string,
  peerBotName: string,
  direction: 'outbound' | 'inbound',
  kind: 'pending' | 'recent',
  topicShort: string,
  targetChatId: string | null = `chat-${peerBotId}`
): FleetPeerEdge {
  return {
    peerBotId,
    peerBotName,
    direction,
    kind,
    targetChatId,
    topicShort
  }
}

function createFakeOrcaForInbox() {
  const storageMap = new Map<string, unknown>()
  const posted: Array<{ event: string; payload: unknown }> = []
  const requestHandlers = new Map<
    string,
    (input: unknown, ctx: { panel: { id: string } }) => Promise<unknown> | unknown
  >()
  const orca = {
    log() {},
    storage: {
      async get(key: string) {
        return storageMap.get(key)
      },
      async set(key: string, val: unknown) {
        storageMap.set(key, val)
      }
    },
    events: {
      on() {
        return { dispose() {} }
      }
    },
    panels: {
      broadcast() {},
      post(event: string, payload: unknown) {
        posted.push({ event, payload })
      },
      handle(name: string, fn: (input: unknown, ctx: { panel: { id: string } }) => unknown) {
        requestHandlers.set(name, fn)
        return { dispose() {} }
      }
    },
    host: {
      has: () => false,
      async call() {
        return { workspaces: [] }
      }
    }
  } as unknown as OrcaWorkerApi

  return {
    orca,
    posted,
    request(name: string, input?: unknown, panelId = 'panel-1') {
      const fn = requestHandlers.get(name)
      if (!fn) throw new Error(`Missing handler ${name}`)
      return fn(input, { panel: { id: panelId } })
    }
  }
}

describe('overview-collab-arcs: Fix A1/A2 data pipeline, Scheme A under-card arc rail geometry, Spotlight, 4 themes & 11 locales', () => {
  const NOW = 1_800_000_000_000

  it('Fix A1: raises fetchOrchestrationInboxLocal default & clamp limit to 150 while still never passing --full', async () => {
    assert.equal(DEFAULT_INBOX_LIMIT, 150)
    assert.equal(MAX_INBOX_LIMIT, 150)

    const seenArgs: string[][] = []
    const runner = new BoundedCliRunner({
      execFn: async (args) => {
        seenArgs.push([...args])
        return { ok: true, result: { messages: [] } }
      }
    })

    await fetchOrchestrationInboxLocal(runner)
    await fetchOrchestrationInboxLocal(runner, 999)
    await fetchOrchestrationInboxLocal(runner, 0)
    await fetchOrchestrationInboxLocal(runner, 120)
    runner.dispose()

    assert.deepEqual(seenArgs[0], ['orchestration', 'inbox', '--limit', '150', '--environment', 'local', '--json'])
    assert.deepEqual(seenArgs[1], ['orchestration', 'inbox', '--limit', '150', '--environment', 'local', '--json'])
    assert.deepEqual(seenArgs[2], ['orchestration', 'inbox', '--limit', '1', '--environment', 'local', '--json'])
    assert.deepEqual(seenArgs[3], ['orchestration', 'inbox', '--limit', '120', '--environment', 'local', '--json'])
    for (const args of seenArgs) {
      assert.equal(args.includes('--full'), false, 'Inbox fetch must NEVER pass --full')
    }
  })

  it('Fix A2: resolves structworker_<uuid> to owning Bot via orchWorkers + worktree ps (0 extra CLI), blocks self-edges & worker_done', () => {
    assert.equal(
      extractStructWorkerId('structworker_19a9c34b-9373-4898-8ae4-849ebe8f3e54'),
      'structworker_19a9c34b-9373-4898-8ae4-849ebe8f3e54'
    )
    assert.equal(extractStructWorkerId('structworker_   '), null)
    assert.equal(extractStructWorkerId('orca_session_id:abc'), null)
    assert.equal(extractStructWorkerId('run:run_123'), null)

    const botIdByPath = new Map([
      ['/bots/pluginer', 'bot-pluginer'],
      ['/bots/reviewer', 'bot-reviewer'],
      ['/bots/uiux', 'bot-uiux']
    ])
    const botIdByNameLower = new Map([
      ['orca pluginer', 'bot-pluginer'],
      ['pr 审查员', 'bot-reviewer'],
      ['ui/ux 设计师', 'bot-uiux']
    ])
    const botNameById = new Map([
      ['bot-pluginer', 'orca pluginer'],
      ['bot-reviewer', 'PR 审查员'],
      ['bot-uiux', 'UI/UX 设计师']
    ])

    const worktrees = [
      {
        path: '/bots/pluginer',
        botName: 'orca pluginer',
        botHome: true,
        lastActivityAt: NOW - 5_000,
        agents: [{ orcaSessionId: 'sess-pluginer-home', state: 'done' as const, updatedAt: NOW - 5_000 }]
      },
      {
        path: '/bots/reviewer',
        botName: 'PR 审查员',
        botHome: true,
        lastActivityAt: NOW - 2_000,
        agents: [{ orcaSessionId: 'sess-rev-chat', state: 'working' as const, updatedAt: NOW - 2_000 }]
      },
      {
        path: '/bots/uiux',
        botName: 'UI/UX 设计师',
        botHome: true,
        lastActivityAt: NOW - 3_000,
        agents: [{ orcaSessionId: 'sess-uiux-chat', state: 'working' as const, updatedAt: NOW - 3_000 }]
      },
      {
        path: '/worktrees/feat-overview-collab-arcs',
        botName: 'orca pluginer',
        botHome: false,
        lastActivityAt: NOW - 1_000,
        agents: [{ orcaSessionId: 'sess-worker-ignore', state: 'working' as const, updatedAt: NOW - 1_000 }]
      },
      {
        path: '/worktrees/uiux-audit',
        botName: 'UI/UX 设计师',
        botHome: false,
        lastActivityAt: NOW - 1_000,
        agents: [{ orcaSessionId: null, state: 'working' as const, updatedAt: NOW - 1_000 }]
      }
    ]

    const sessionLookup = buildSessionLookupFromWorktreePs(
      worktrees,
      botIdByPath,
      botIdByNameLower,
      botNameById
    )
    const workerOwnerLookup = buildWorkerOwnerLookup(
      [
        {
          terminal: 'structworker_dev-1111',
          workspacePath: '/worktrees/feat-overview-collab-arcs',
          state: 'working',
          outcome: 'in_progress',
          liveness: 'live'
        },
        {
          terminal: 'structworker_ux-2222',
          workspacePath: '/worktrees/uiux-audit',
          state: 'working',
          outcome: 'in_progress',
          liveness: 'live'
        }
      ],
      worktrees,
      botIdByPath,
      botIdByNameLower,
      botNameById
    )

    assert.equal(workerOwnerLookup.get('structworker_dev-1111')?.botId, 'bot-pluginer')
    assert.equal(workerOwnerLookup.get('structworker_ux-2222')?.botId, 'bot-uiux')

    const messages = parseOrchestrationInboxPayload({
      ok: true,
      result: {
        messages: [
          // 1. Valid cross-bot: pluginer's dev worker sends PR review request directly to PR 审查员
          {
            id: 'msg_pr_review',
            type: 'question',
            from: 'structworker_dev-1111',
            to: 'orca_session_id:sess-rev-chat',
            subject: '[orca-bot-fleet] Scheme A PR review',
            handled: true
          },
          // 2. Valid cross-bot: pluginer home sends handoff to UI/UX worker (to is structworker_*)
          {
            id: 'msg_to_worker',
            type: 'handoff',
            from: 'orca_session_id:sess-pluginer-home',
            to: 'structworker_ux-2222',
            subject: 'Visual QA check',
            handled: true
          },
          // 3. Self-edge MUST BE IGNORED: pluginer's worker asking pluginer's own home session
          {
            id: 'msg_self_ask',
            type: 'question',
            from: 'structworker_dev-1111',
            to: 'orca_session_id:sess-pluginer-home',
            subject: 'Question to own coordinator',
            handled: true
          },
          // 4. worker_done MUST BE IGNORED even if between two different bots
          {
            id: 'msg_worker_done_cross',
            type: 'worker_done',
            from: 'structworker_dev-1111',
            to: 'orca_session_id:sess-rev-chat',
            subject: 'Worker finished',
            handled: true
          }
        ]
      }
    })

    const graph = resolveCollabGraph({
      messages,
      sessionLookup,
      workerOwnerLookup,
      nowMs: NOW
    })

    const pluginer = graph.get('bot-pluginer')
    const reviewer = graph.get('bot-reviewer')
    const uiux = graph.get('bot-uiux')

    assert.ok(pluginer)
    assert.equal(pluginer.outboundPendingCount, 2)
    assert.equal(
      pluginer.peerEdges.some((e) => e.peerBotId === 'bot-pluginer'),
      false,
      'Self-edge (fromBotId === toBotId) must strictly be ignored'
    )
    const revEdge = pluginer.peerEdges.find((e) => e.peerBotId === 'bot-reviewer')
    assert.ok(revEdge)
    assert.equal(revEdge.kind, 'pending')
    assert.equal(revEdge.targetChatId, 'sess-rev-chat')

    const uiuxEdge = pluginer.peerEdges.find((e) => e.peerBotId === 'bot-uiux')
    assert.ok(uiuxEdge)
    assert.equal(uiuxEdge.kind, 'pending')
    assert.equal(
      uiuxEdge.targetChatId,
      null,
      'When target is structworker_*, targetChatId must be null rather than leaking raw terminal ID'
    )

    assert.ok(reviewer)
    assert.equal(reviewer.inboundPendingCount, 1)
    assert.equal(reviewer.peerEdges[0].peerBotId, 'bot-pluginer')

    assert.ok(uiux)
    assert.equal(uiux.inboundPendingCount, 1)
    assert.equal(uiux.peerEdges[0].peerBotId, 'bot-pluginer')
  })

  it('Fix A1+A2 integration: FleetEngine fetches inbox limit=150 and resolves structworker cross-bot collab with zero extra CLI', async () => {
    const tmpBots = fs.mkdtempSync(path.join(os.tmpdir(), 'bf-a1a2-'))
    try {
      for (const [dir, name] of [
        ['pluginer', 'orca pluginer'],
        ['reviewer', 'PR 审查员']
      ] as const) {
        const d = path.join(tmpBots, dir)
        fs.mkdirSync(d, { recursive: true })
        fs.writeFileSync(path.join(d, 'bot.json'), JSON.stringify({ name, agent: 'codex' }))
        fs.writeFileSync(path.join(d, 'SOUL.md'), `# ${name}\n`)
      }

      const pluginerPath = fs.realpathSync(path.join(tmpBots, 'pluginer'))
      const reviewerPath = fs.realpathSync(path.join(tmpBots, 'reviewer'))
      const cliCalls: string[][] = []
      const fake = createFakeOrcaForInbox()

      const engine = new FleetEngine(fake.orca, {
        botsRoot: tmpBots,
        enableWatchers: false,
        now: () => NOW,
        cliExecFn: async (args) => {
          cliCalls.push([...args])
          if (args[0] === 'worktree' && args[1] === 'ps') {
            return {
              ok: true,
              result: {
                worktrees: [
                  {
                    worktreeId: 'folder:pluginer',
                    path: pluginerPath,
                    displayName: 'orca pluginer',
                    bot: 'orca pluginer',
                    botHome: true,
                    status: 'done',
                    lastActivityAt: NOW - 5_000,
                    agents: [{ state: 'done', orcaSessionId: 'sess-p', updatedAt: NOW - 5_000 }]
                  },
                  {
                    worktreeId: 'folder:reviewer',
                    path: reviewerPath,
                    displayName: 'PR 审查员',
                    bot: 'PR 审查员',
                    botHome: true,
                    status: 'working',
                    lastActivityAt: NOW - 1_000,
                    agents: [{ state: 'working', orcaSessionId: 'sess-r', updatedAt: NOW - 1_000 }]
                  },
                  {
                    worktreeId: 'repo::/tmp/wk-collab',
                    path: '/tmp/wk-collab',
                    displayName: 'feat-collab',
                    bot: 'orca pluginer',
                    botHome: false,
                    status: 'working',
                    lastActivityAt: NOW - 1_000,
                    agents: [{ state: 'working', updatedAt: NOW - 1_000 }]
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
                    dispatchId: 'ctx_1',
                    taskId: 'task_1',
                    state: 'working',
                    outcome: 'in_progress',
                    liveness: 'live',
                    agent: 'codex',
                    terminal: 'structworker_abc-999',
                    workspace: 'repo::/tmp/wk-collab'
                  }
                ]
              }
            }
          }
          if (args[0] === 'orchestration' && args[1] === 'inbox') {
            // Put 60 noisy worker_done messages ahead of our real cross-bot ask (index 60 > old limit 40!)
            const noise = Array.from({ length: 60 }, (_, idx) => ({
              id: `noise_${idx}`,
              type: 'worker_done',
              from: 'structworker_abc-999',
              to: 'orca_session_id:sess-p',
              subject: `Noise #${idx}`,
              handled: true
            }))
            return {
              ok: true,
              result: {
                messages: [
                  ...noise,
                  {
                    id: 'msg_deep_ask',
                    type: 'question',
                    from: 'structworker_abc-999',
                    to: 'orca_session_id:sess-r',
                    subject: 'Deep inbox PR review beyond 40',
                    handled: true
                  }
                ]
              }
            }
          }
          if (args[0] === 'bot' && args[1] === 'item' && args[2] === 'list') {
            return { ok: true, result: { items: [] } }
          }
          return { ok: true, result: {} }
        }
      })

      await engine.start()
      await fake.request('fleet.connect', { visible: true })
      await new Promise((r) => setTimeout(r, 80))

      const inboxCall = cliCalls.find((c) => c[0] === 'orchestration' && c[1] === 'inbox')
      assert.ok(inboxCall, 'Expected orchestration inbox CLI call')
      assert.deepEqual(inboxCall, ['orchestration', 'inbox', '--limit', '150', '--environment', 'local', '--json'])
      assert.equal(
        cliCalls.some((c) => c[0] === 'bot' && c[1] === 'chats'),
        false,
        'Zero extra bot chats CLI calls allowed'
      )

      const snap = engine.buildSnapshot()
      const pluginerBot = snap.bots.find((b) => b.name === 'orca pluginer')!
      assert.equal(pluginerBot.peerEdges.length, 1)
      assert.equal(pluginerBot.peerEdges[0].peerBotName, 'PR 审查员')
      assert.equal(pluginerBot.peerEdges[0].kind, 'pending')
      assert.equal(pluginerBot.peerEdges[0].targetChatId, 'sess-r')

      engine.dispose()
    } finally {
      fs.rmSync(tmpBots, { recursive: true, force: true })
    }
  })

  it('PR Fix 1: parses ISO timestamps and prevents old handoffs / cross-day questions from reviving as ghost pending arcs when target Home Chat is working', () => {
    const STALE = 45 * 60 * 1000
    const botIdByPath = new Map([
      ['/bots/a', 'bot-a'],
      ['/bots/b', 'bot-b']
    ])
    const botIdByNameLower = new Map([
      ['bot a', 'bot-a'],
      ['bot b', 'bot-b']
    ])
    const botNameById = new Map([
      ['bot-a', 'Bot A'],
      ['bot-b', 'Bot B']
    ])
    const sessionLookup = buildSessionLookupFromWorktreePs(
      [
        {
          path: '/bots/a',
          botName: 'Bot A',
          botHome: true,
          lastActivityAt: NOW - 1_000,
          agents: [{ orcaSessionId: 'sess-a', state: 'done', updatedAt: NOW - 1_000 }]
        },
        {
          // Target Home Chat is currently working on an unrelated new task
          path: '/bots/b',
          botName: 'Bot B',
          botHome: true,
          lastActivityAt: NOW - 1_000,
          agents: [{ orcaSessionId: 'sess-b-home', state: 'working', updatedAt: NOW - 1_000 }]
        }
      ],
      botIdByPath,
      botIdByNameLower,
      botNameById
    )

    const oldIsoHandoff = new Date(NOW - STALE - 60_000).toISOString() // 46m ago (> staleAskMs)
    const crossDayIsoQuestion = new Date(NOW - STALE * 4 - 60_000).toISOString() // > 3h ago (> 4*staleAskMs)
    const freshQuestion = NOW - 10 * 60 * 1000 // 10m ago (valid active ask)

    const messages = parseOrchestrationInboxPayload({
      ok: true,
      result: {
        messages: [
          {
            id: 'msg_old_handoff',
            type: 'handoff',
            from: 'orca_session_id:sess-a',
            to: 'orca_session_id:sess-b-home',
            subject: 'Yesterday handoff',
            handled: true,
            createdAt: oldIsoHandoff
          },
          {
            id: 'msg_cross_day_question',
            type: 'question',
            from: 'orca_session_id:sess-a',
            to: 'orca_session_id:sess-b-home',
            subject: 'Cross-day abandoned question',
            handled: true,
            timestamp: crossDayIsoQuestion
          },
          {
            id: 'msg_fresh_question',
            type: 'question',
            from: 'orca_session_id:sess-a',
            to: 'orca_session_id:sess-b-home',
            subject: 'Fresh active review',
            handled: true,
            createdAt: freshQuestion
          }
        ]
      }
    })

    assert.equal(messages[0].createdAt, NOW - STALE - 60_000, 'ISO string createdAt must parse to epoch ms')
    assert.equal(messages[1].createdAt, NOW - STALE * 4 - 60_000, 'ISO string timestamp must parse to epoch ms')

    const graph = resolveCollabGraph({
      messages,
      sessionLookup,
      nowMs: NOW,
      staleAskMs: STALE
    })
    const aSummary = graph.get('bot-a')
    assert.ok(aSummary)
    assert.equal(aSummary.outboundPendingCount, 1, 'Only the fresh question may remain pending')
    assert.equal(aSummary.peerEdges.length, 1)
    assert.equal(aSummary.peerEdges[0].topicShort, 'Fresh active review')
  })

  it('Shared-worktree cross-bot worker ownership: attributes active parentPaneKey worker to UT Developer (running), keeps sipx agent waiting (0 stolen workers), and renders Overview collab arc', async () => {
    const tmpBots = fs.mkdtempSync(path.join(os.tmpdir(), 'bf-shared-wt-'))
    try {
      for (const [dir, name] of [
        ['sipx-agent', 'sipx agent'],
        ['ut-developer', 'UT Developer']
      ] as const) {
        const d = path.join(tmpBots, dir)
        fs.mkdirSync(d, { recursive: true })
        fs.writeFileSync(path.join(d, 'bot.json'), JSON.stringify({ name, agent: 'antigravity' }))
        fs.writeFileSync(path.join(d, 'SOUL.md'), `# ${name}\n`)
      }

      const sipxPath = fs.realpathSync(path.join(tmpBots, 'sipx-agent'))
      const utPath = fs.realpathSync(path.join(tmpBots, 'ut-developer'))
      const sharedWtPath = '/tmp/ai3-sipx/fix-issue-98-consult-cancel'
      let clock = NOW
      const fake = createFakeOrcaForInbox()
      let engine: FleetEngine | null = null

      try {
        engine = new FleetEngine(fake.orca, {
        botsRoot: tmpBots,
        enableWatchers: false,
        now: () => clock,
        cliExecFn: async (args) => {
          if (args[0] === 'worktree' && args[1] === 'ps') {
            return {
              ok: true,
              result: {
                worktrees: [
                  {
                    worktreeId: 'folder:sipx',
                    path: sipxPath,
                    displayName: 'sipx agent',
                    bot: 'sipx agent',
                    botHome: true,
                    status: 'done',
                    lastActivityAt: clock - 10 * 60_000,
                    agents: [
                      {
                        state: 'done',
                        orcaSessionId: '99487fed-4d8b-41fc-88b3-b3f380221fcb',
                        paneKey: 'structured-agent-session-99487fed-4d8b-41fc-88b3-b3f380221fcb:2c7c',
                        updatedAt: clock - 10 * 60_000
                      }
                    ]
                  },
                  {
                    worktreeId: 'folder:ut',
                    path: utPath,
                    displayName: 'UT Developer',
                    bot: 'UT Developer',
                    botHome: true,
                    status: 'done',
                    lastActivityAt: clock - 8 * 60_000,
                    agents: [
                      {
                        state: 'done',
                        orcaSessionId: '7a21bb5b-b9e8-4666-af7d-d871f204f4e5',
                        paneKey: 'structured-agent-session-7a21bb5b-b9e8-4666-af7d-d871f204f4e5:533c',
                        updatedAt: clock - 8 * 60_000
                      }
                    ]
                  },
                  {
                    // Worktree was originally created by sipx agent (bot: "sipx agent"),
                    // but the active working agent was dispatched by UT Developer's Side Chat!
                    worktreeId: `repo::${sharedWtPath}`,
                    path: sharedWtPath,
                    displayName: 'fix-issue-98-consult-cancel',
                    repo: 'ai3-sipx',
                    branch: 'wilsonliu/fix-issue-98-consult-cancel',
                    bot: 'sipx agent',
                    botHome: false,
                    status: 'working',
                    lastActivityAt: clock - 5_000,
                    agents: [
                      {
                        state: 'done',
                        orcaSessionId: 'c854593b-7a21-4479-a66f-a07dbcbe542a',
                        paneKey: 'structured-agent-session-c854593b-7a21-4479-a66f-a07dbcbe542a:52c8',
                        parentPaneKey: 'structured-agent-session-99487fed-4d8b-41fc-88b3-b3f380221fcb:2c7c',
                        taskTitle: 'Issue #98 Phase 2：外科修復',
                        updatedAt: clock - 12 * 60_000
                      },
                      {
                        state: 'working',
                        orcaSessionId: '2a5f88a8-049b-4e08-a65d-62398a27f2a3',
                        paneKey: 'structured-agent-session-2a5f88a8-049b-4e08-a65d-62398a27f2a3:5f78',
                        parentPaneKey: 'structured-agent-session-7a21bb5b-b9e8-4666-af7d-d871f204f4e5:533c',
                        taskTitle: '[ai3-sipx] Issue #98 UT 補齊',
                        updatedAt: clock - 5_000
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
                    dispatchId: 'ctx_ut_live',
                    taskId: 'task_ut_live',
                    state: 'ready',
                    outcome: 'in_progress',
                    liveness: 'live',
                    agent: 'antigravity',
                    terminal: 'structworker_ut-live-999',
                    workspace: `repo::${sharedWtPath}`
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
                    id: 'msg_ut_ended',
                    type: 'status',
                    from: 'orca_session_id:7a21bb5b-b9e8-4666-af7d-d871f204f4e5',
                    to: 'run:run_e0605fc8af3e',
                    subject: 'Re: [ai3-sipx] Issue #98 UT 補齊',
                    body: "UT Developer ended its turn without answering your question, so do it yourself or tell your owner that UT Developer couldn't take it.",
                    handled: true
                  },
                  {
                    id: 'msg_ut_ask',
                    type: 'question',
                    from: 'orca_session_id:99487fed-4d8b-41fc-88b3-b3f380221fcb',
                    to: 'orca_session_id:7a21bb5b-b9e8-4666-af7d-d871f204f4e5',
                    subject: '[ai3-sipx] Issue #98 UT 補齊',
                    handled: true
                  }
                ]
              }
            }
          }
          if (args[0] === 'bot' && args[1] === 'item' && args[2] === 'list') {
            const botArgIdx = args.indexOf('--bot')
            const botName = botArgIdx >= 0 ? args[botArgIdx + 1] : ''
            if (botName === 'UT Developer') {
              return {
                ok: true,
                result: {
                  items: [
                    {
                      uid: 'item-904',
                      number: 904,
                      status: 'in-progress',
                      title: 'Issue #98 UT 補齊',
                      updatedAt: clock - 8 * 60_000
                    }
                  ]
                }
              }
            }
            return { ok: true, result: { items: [] } }
          }
          return { ok: true, result: {} }
        }
      })

      await engine.start()
      await fake.request('fleet.connect', { visible: true })
      await new Promise((r) => setTimeout(r, 80))

      const snap = engine.buildSnapshot()
      const sipxBot = snap.bots.find((b) => b.name === 'sipx agent')!
      const utBot = snap.bots.find((b) => b.name === 'UT Developer')!

      assert.equal(utBot.state, 'running', 'UT Developer must be running on Overview via its parentPaneKey live worker')
      assert.equal(utBot.runningWorkerCount, 1)
      assert.equal(utBot.workers.length, 1)
      assert.equal(utBot.workers[0].taskTitle, '[ai3-sipx] Issue #98 UT 補齊')

      assert.equal(sipxBot.runningWorkerCount, 0, 'sipx agent must NOT steal UT Developer live worker on shared worktree')
      assert.equal(sipxBot.workers.length, 0)
      assert.equal(sipxBot.state, 'waiting', 'sipx agent must remain waiting for UT Developer')
      assert.equal(sipxBot.peerEdges.length, 1)
      assert.equal(sipxBot.peerEdges[0].kind, 'pending')
      assert.equal(sipxBot.peerEdges[0].peerBotId, utBot.id)

      // Also verify buildWorkerOwnerLookup maps structworker_ut-live-999 on shared worktree to UT Developer (not sipx agent)
      const botIdByPath = new Map([
        [sipxPath, sipxBot.id],
        [utPath, utBot.id]
      ])
      const botIdByNameLower = new Map([
        ['sipx agent', sipxBot.id],
        ['ut developer', utBot.id]
      ])
      const botNameById = new Map([
        [sipxBot.id, 'sipx agent'],
        [utBot.id, 'UT Developer']
      ])
      const sharedWts = [
        {
          path: sipxPath,
          botName: 'sipx agent',
          botHome: true,
          lastActivityAt: clock - 10 * 60_000,
          agents: [{ orcaSessionId: '99487fed-4d8b-41fc-88b3-b3f380221fcb', state: 'done' as const, updatedAt: clock - 10 * 60_000 }]
        },
        {
          path: utPath,
          botName: 'UT Developer',
          botHome: true,
          lastActivityAt: clock - 8 * 60_000,
          agents: [{ orcaSessionId: '7a21bb5b-b9e8-4666-af7d-d871f204f4e5', state: 'done' as const, updatedAt: clock - 8 * 60_000 }]
        },
        {
          path: sharedWtPath,
          botName: 'sipx agent',
          botHome: false,
          lastActivityAt: clock - 5_000,
          agents: [
            {
              orcaSessionId: '2a5f88a8-049b-4e08-a65d-62398a27f2a3',
              parentPaneKey: 'structured-agent-session-7a21bb5b-b9e8-4666-af7d-d871f204f4e5:533c',
              state: 'working' as const,
              updatedAt: clock - 5_000
            }
          ]
        }
      ]
      const workerLookup = buildWorkerOwnerLookup(
        [
          {
            terminal: 'structworker_ut-live-999',
            workspacePath: sharedWtPath,
            state: 'ready',
            outcome: 'in_progress',
            liveness: 'live'
          }
        ],
        sharedWts,
        botIdByPath,
        botIdByNameLower,
        botNameById
      )
      assert.equal(
        workerLookup.get('structworker_ut-live-999')?.botId,
        utBot.id,
        'buildWorkerOwnerLookup must attribute shared-worktree structworker to parentPaneKey owner (UT Developer)'
      )
      } finally {
        engine?.dispose()
      }
    } finally {
      fs.rmSync(tmpBots, { recursive: true, force: true })
    }
  })

  it('Fix 3 integration: FleetEngine naturally expires >30m recent satellite on heartbeat without restarting plugin or extra CLI', async () => {
    const tmpBots = fs.mkdtempSync(path.join(os.tmpdir(), 'bf-recent-ttl-'))
    let engine: FleetEngine | null = null
    try {
      for (const [dir, name] of [
        ['lead', 'Lead Bot'],
        ['helper', 'Helper Bot']
      ] as const) {
        const d = path.join(tmpBots, dir)
        fs.mkdirSync(d, { recursive: true })
        fs.writeFileSync(path.join(d, 'bot.json'), JSON.stringify({ name, agent: 'codex' }))
        fs.writeFileSync(path.join(d, 'SOUL.md'), `# ${name}\n`)
      }

      const leadPath = fs.realpathSync(path.join(tmpBots, 'lead'))
      const helperPath = fs.realpathSync(path.join(tmpBots, 'helper'))
      let clock = NOW
      let cliCount = 0
      const fake = createFakeOrcaForInbox()

      engine = new FleetEngine(fake.orca, {
        botsRoot: tmpBots,
        enableWatchers: false,
        now: () => clock,
        cliExecFn: async (args) => {
          cliCount += 1
          if (args[0] === 'worktree' && args[1] === 'ps') {
            return {
              ok: true,
              result: {
                worktrees: [
                  {
                    worktreeId: 'folder:lead',
                    path: leadPath,
                    displayName: 'Lead Bot',
                    bot: 'Lead Bot',
                    botHome: true,
                    status: 'done',
                    lastActivityAt: NOW - 15 * 60_000,
                    agents: [{ state: 'done', orcaSessionId: 'sess-l', updatedAt: NOW - 15 * 60_000 }]
                  },
                  {
                    worktreeId: 'folder:helper',
                    path: helperPath,
                    displayName: 'Helper Bot',
                    bot: 'Helper Bot',
                    botHome: true,
                    status: 'done',
                    lastActivityAt: NOW - 15 * 60_000,
                    agents: [{ state: 'done', orcaSessionId: 'sess-h', updatedAt: NOW - 15 * 60_000 }]
                  }
                ]
              }
            }
          }
          if (args[0] === 'orchestration' && args[1] === 'worker-list') {
            return { ok: true, result: { workers: [] } }
          }
          if (args[0] === 'orchestration' && args[1] === 'inbox') {
            return {
              ok: true,
              result: {
                messages: [
                  {
                    id: 'rep_1',
                    type: 'status',
                    from: 'orca_session_id:sess-h',
                    to: 'orca_session_id:sess-l',
                    subject: 'Re: Done 15m ago',
                    handled: true,
                    payload: { requestId: 'ask_1' }
                  },
                  {
                    id: 'ask_1',
                    type: 'question',
                    from: 'orca_session_id:sess-l',
                    to: 'orca_session_id:sess-h',
                    subject: 'Done 15m ago',
                    handled: true
                  }
                ]
              }
            }
          }
          if (args[0] === 'bot' && args[1] === 'item' && args[2] === 'list') {
            return { ok: true, result: { items: [] } }
          }
          return { ok: true, result: {} }
        }
      })

      await engine.start()
      await fake.request('fleet.connect', { visible: true })
      await new Promise((r) => setTimeout(r, 80))

      // Initially 15m old -> visible in peerEdges
      const snap1 = engine.buildSnapshot()
      const lead1 = snap1.bots.find((b) => b.name === 'Lead Bot')!
      assert.equal(lead1.peerEdges.length, 1)
      assert.equal(lead1.peerEdges[0].kind, 'recent')

      // Advance clock by 20m (total age 35m > 30m TTL) and send fleet.ping -> expires with 0 extra CLI!
      const cliBeforePing = cliCount
      clock = NOW + 20 * 60_000
      await fake.request('fleet.ping', { visible: true })
      const snap2 = engine.buildSnapshot()
      const lead2 = snap2.bots.find((b) => b.name === 'Lead Bot')!
      assert.equal(lead2.peerEdges.length, 0, 'Recent satellite >30m must automatically expire on heartbeat')
      assert.equal(cliCount, cliBeforePing, 'Heartbeat recent TTL expiry must invoke 0 extra CLI calls')
    } finally {
      engine?.dispose()
      fs.rmSync(tmpBots, { recursive: true, force: true })
    }
  })

  it('Anti-resurrection on Home Chat reuse (createdAt === null): settled handoff never revives when target Bot starts new work hours later, while new handoff works normally', async () => {
    const tmpBots = fs.mkdtempSync(path.join(os.tmpdir(), 'bf-handoff-resurrect-'))
    let engine: FleetEngine | null = null
    try {
      for (const [dir, name] of [
        ['sender', 'Sender Bot'],
        ['target', 'Target Bot']
      ] as const) {
        const d = path.join(tmpBots, dir)
        fs.mkdirSync(d, { recursive: true })
        fs.writeFileSync(path.join(d, 'bot.json'), JSON.stringify({ name, agent: 'codex' }))
        fs.writeFileSync(path.join(d, 'SOUL.md'), `# ${name}\n`)
      }

      const senderPath = fs.realpathSync(path.join(tmpBots, 'sender'))
      const targetPath = fs.realpathSync(path.join(tmpBots, 'target'))
      let clock = NOW
      let phase: 1 | 2 = 1
      const fake = createFakeOrcaForInbox()

      engine = new FleetEngine(fake.orca, {
        botsRoot: tmpBots,
        enableWatchers: false,
        now: () => clock,
        cliExecFn: async (args) => {
          if (args[0] === 'worktree' && args[1] === 'ps') {
            return {
              ok: true,
              result: {
                worktrees: [
                  {
                    worktreeId: 'folder:sender',
                    path: senderPath,
                    displayName: 'Sender Bot',
                    bot: 'Sender Bot',
                    botHome: true,
                    status: 'done',
                    lastActivityAt: clock - 20_000,
                    agents: [{ state: 'done', orcaSessionId: 'sess-sender-home', updatedAt: clock - 20_000 }]
                  },
                  {
                    worktreeId: 'folder:target',
                    path: targetPath,
                    displayName: 'Target Bot',
                    bot: 'Target Bot',
                    botHome: true,
                    status: phase === 1 ? 'done' : 'working',
                    lastActivityAt: phase === 1 ? clock - 20_000 : clock,
                    agents: [
                      {
                        state: phase === 1 ? 'done' : 'working',
                        orcaSessionId: 'sess-target-home',
                        updatedAt: phase === 1 ? clock - 20_000 : clock
                      }
                    ]
                  }
                ]
              }
            }
          }
          if (args[0] === 'orchestration' && args[1] === 'worker-list') {
            return { ok: true, result: { workers: [] } }
          }
          if (args[0] === 'orchestration' && args[1] === 'inbox') {
            const messages: Array<Record<string, unknown>> = [
              {
                id: 'msg_old_handoff_no_ts',
                type: 'handoff',
                from: 'orca_session_id:sess-sender-home',
                to: 'orca_session_id:sess-target-home',
                subject: 'Old settled handoff without createdAt',
                handled: true
              }
            ]
            if (phase === 2) {
              messages.unshift({
                id: 'msg_new_handoff_no_ts',
                type: 'handoff',
                from: 'orca_session_id:sess-sender-home',
                to: 'orca_session_id:sess-target-home',
                subject: 'Brand new handoff',
                handled: true
              })
            }
            return { ok: true, result: { messages } }
          }
          if (args[0] === 'bot' && args[1] === 'item' && args[2] === 'list') {
            return { ok: true, result: { items: [] } }
          }
          return { ok: true, result: {} }
        }
      })

      await engine.start()
      await fake.request('fleet.connect', { visible: true })
      await new Promise((r) => setTimeout(r, 80))

      // Phase 1: Target is done 20s ago (> 15s handoff grace) -> handoff MUST be settled and not pending
      const snap1 = engine.buildSnapshot()
      const sender1 = snap1.bots.find((b) => b.name === 'Sender Bot')!
      const pending1 = sender1.peerEdges.filter((e) => e.direction === 'outbound' && e.kind === 'pending')
      assert.equal(pending1.length, 0, 'Old handoff >15s inactive must settle in Phase 1')
      assert.equal(sender1.peerEdges.length, 0)

      // Phase 2: 3 hours later, Target Bot starts brand-new work in Home Chat (reusing sess-target-home)
      // Inbox still contains msg_old_handoff_no_ts (no createdAt!) plus a brand-new msg_new_handoff_no_ts
      clock = NOW + 3 * 60 * 60_000
      phase = 2
      await fake.request('fleet.ping', { visible: true })
      engine.scheduleWorktreePsRefresh()
      await new Promise((r) => setTimeout(r, 80))

      const snap2 = engine.buildSnapshot()
      const sender2 = snap2.bots.find((b) => b.name === 'Sender Bot')!
      const pending2 = sender2.peerEdges.filter((e) => e.direction === 'outbound' && e.kind === 'pending')
      assert.equal(pending2.length, 1, 'Only the new handoff may be pending; settled old handoff must not resurrect')
      assert.equal(sender2.peerEdges.length, 1)
      assert.equal(sender2.peerEdges[0].topicShort, 'Brand new handoff')

      // Even if we ONLY keep msg_old_handoff_no_ts (no new handoff) while Target is still working: 0 pending!
      engine.applyInboxMessages(
        parseOrchestrationInboxPayload({
          ok: true,
          result: {
            messages: [
              {
                id: 'msg_old_handoff_no_ts',
                type: 'handoff',
                from: 'orca_session_id:sess-sender-home',
                to: 'orca_session_id:sess-target-home',
                subject: 'Old settled handoff without createdAt',
                handled: true
              }
            ]
          }
        })
      )
      const snap3 = engine.buildSnapshot()
      const sender3 = snap3.bots.find((b) => b.name === 'Sender Bot')!
      const pending3 = sender3.peerEdges.filter((e) => e.direction === 'outbound' && e.kind === 'pending')
      assert.equal(
        pending3.length,
        0,
        'Settled old handoff without createdAt must NEVER resurrect when target Home Chat is reused'
      )
    } finally {
      engine?.dispose()
      fs.rmSync(tmpBots, { recursive: true, force: true })
    }
  })

  it('Single collabExpiryTimer: auto-settles inactive handoff on 15s boundary with 0 extra CLI, pushes fleet.patch, and cleans up on dispose', async () => {
    const tmpBots = fs.mkdtempSync(path.join(os.tmpdir(), 'bf-collab-timer-'))
    let engine: FleetEngine | null = null
    let engine2: FleetEngine | null = null
    try {
      for (const [dir, name] of [
        ['sender', 'Sender Bot'],
        ['target', 'Target Bot']
      ] as const) {
        const d = path.join(tmpBots, dir)
        fs.mkdirSync(d, { recursive: true })
        fs.writeFileSync(path.join(d, 'bot.json'), JSON.stringify({ name, agent: 'codex' }))
        fs.writeFileSync(path.join(d, 'SOUL.md'), `# ${name}\n`)
      }

      const senderPath = fs.realpathSync(path.join(tmpBots, 'sender'))
      const targetPath = fs.realpathSync(path.join(tmpBots, 'target'))
      let cliCount = 0
      const baseNow = Date.now()
      const targetDoneAt = baseNow - 14_700 // 300ms remaining inside 15s handoff debounce window
      const fake = createFakeOrcaForInbox()

      engine = new FleetEngine(fake.orca, {
        botsRoot: tmpBots,
        enableWatchers: false,
        patchDebounceMs: 20,
        cliExecFn: async (args) => {
          cliCount += 1
          if (args[0] === 'worktree' && args[1] === 'ps') {
            return {
              ok: true,
              result: {
                worktrees: [
                  {
                    worktreeId: 'folder:sender',
                    path: senderPath,
                    displayName: 'Sender Bot',
                    bot: 'Sender Bot',
                    botHome: true,
                    status: 'done',
                    lastActivityAt: targetDoneAt,
                    agents: [{ state: 'done', orcaSessionId: 'sess-sender', updatedAt: targetDoneAt }]
                  },
                  {
                    worktreeId: 'folder:target',
                    path: targetPath,
                    displayName: 'Target Bot',
                    bot: 'Target Bot',
                    botHome: true,
                    status: 'done',
                    lastActivityAt: targetDoneAt,
                    agents: [{ state: 'done', orcaSessionId: 'sess-target', updatedAt: targetDoneAt }]
                  }
                ]
              }
            }
          }
          if (args[0] === 'orchestration' && args[1] === 'worker-list') {
            return { ok: true, result: { workers: [] } }
          }
          if (args[0] === 'orchestration' && args[1] === 'inbox') {
            return {
              ok: true,
              result: {
                messages: [
                  {
                    id: 'msg_timer_handoff',
                    type: 'handoff',
                    from: 'orca_session_id:sess-sender',
                    to: 'orca_session_id:sess-target',
                    subject: 'Expiring handoff',
                    handled: true
                  }
                ]
              }
            }
          }
          if (args[0] === 'bot' && args[1] === 'item' && args[2] === 'list') {
            return { ok: true, result: { items: [] } }
          }
          return { ok: true, result: {} }
        }
      })

      await engine.start()
      await fake.request('fleet.connect', { visible: true })
      await new Promise((r) => setTimeout(r, 60))

      // Still inside 15s grace window (~240ms left) -> must be pending
      const snapBefore = engine.buildSnapshot()
      const senderBefore = snapBefore.bots.find((b) => b.name === 'Sender Bot')!
      const pendingBefore = senderBefore.peerEdges.filter(
        (e) => e.direction === 'outbound' && e.kind === 'pending'
      )
      assert.equal(pendingBefore.length, 1, 'Handoff must still be pending before 15s timer expires')

      const cliBeforeExpiry = cliCount
      const patchesBeforeExpiry = fake.posted.filter((p) => p.event === 'fleet.patch').length

      // Wait ~420ms with ZERO fleet.ping and ZERO reconcile ticks -> single collabExpiryTimer must settle it!
      await new Promise((r) => setTimeout(r, 420))

      const snapAfter = engine.buildSnapshot()
      const senderAfter = snapAfter.bots.find((b) => b.name === 'Sender Bot')!
      const pendingAfter = senderAfter.peerEdges.filter(
        (e) => e.direction === 'outbound' && e.kind === 'pending'
      )
      assert.equal(pendingAfter.length, 0, 'Single collabExpiryTimer must settle expired handoff automatically')
      assert.equal(cliCount, cliBeforeExpiry, 'collabExpiryTimer recomputation must make 0 extra CLI calls')
      const patchesAfterExpiry = fake.posted.filter((p) => p.event === 'fleet.patch').length
      assert.ok(
        patchesAfterExpiry > patchesBeforeExpiry,
        'collabExpiryTimer settlement must emit a fleet.patch to active panels'
      )

      // Timer-settled handoff must also enter settledHandoffIds and never resurrect if Target later becomes working
      engine.applyWorktreePsSnapshot(
        [
          {
            worktreeId: 'folder:sender',
            path: senderPath,
            displayName: 'Sender Bot',
            repo: null,
            branch: null,
            prLink: null,
            botName: 'Sender Bot',
            botHome: true,
            status: 'done',
            lastActivityAt: Date.now(),
            agents: [{ state: 'done', orcaSessionId: 'sess-sender', updatedAt: Date.now() }]
          },
          {
            worktreeId: 'folder:target',
            path: targetPath,
            displayName: 'Target Bot',
            repo: null,
            branch: null,
            prLink: null,
            botName: 'Target Bot',
            botHome: true,
            status: 'working',
            lastActivityAt: Date.now(),
            agents: [{ state: 'working', orcaSessionId: 'sess-target', updatedAt: Date.now() }]
          }
        ],
        [],
        Date.now()
      )
      const senderAfterReuse = engine.buildSnapshot().bots.find((b) => b.name === 'Sender Bot')!
      assert.equal(
        senderAfterReuse.peerEdges.filter((e) => e.direction === 'outbound' && e.kind === 'pending').length,
        0,
        'Timer-settled handoff must stay in settledHandoffIds and never resurrect when Target becomes working'
      )

      // Timer cleanup check on dispose(): no patches emitted after dispose
      const fake2 = createFakeOrcaForInbox()
      const doneAt2 = Date.now() - 14_700
      engine2 = new FleetEngine(fake2.orca, {
        botsRoot: tmpBots,
        enableWatchers: false,
        patchDebounceMs: 10,
        cliExecFn: async (args) => {
          if (args[0] === 'worktree' && args[1] === 'ps') {
            return {
              ok: true,
              result: {
                worktrees: [
                  {
                    worktreeId: 'folder:sender',
                    path: senderPath,
                    displayName: 'Sender Bot',
                    bot: 'Sender Bot',
                    botHome: true,
                    status: 'done',
                    lastActivityAt: doneAt2,
                    agents: [{ state: 'done', orcaSessionId: 'sess-sender', updatedAt: doneAt2 }]
                  },
                  {
                    worktreeId: 'folder:target',
                    path: targetPath,
                    displayName: 'Target Bot',
                    bot: 'Target Bot',
                    botHome: true,
                    status: 'done',
                    lastActivityAt: doneAt2,
                    agents: [{ state: 'done', orcaSessionId: 'sess-target', updatedAt: doneAt2 }]
                  }
                ]
              }
            }
          }
          if (args[0] === 'orchestration' && args[1] === 'worker-list') return { ok: true, result: { workers: [] } }
          if (args[0] === 'orchestration' && args[1] === 'inbox') {
            return {
              ok: true,
              result: {
                messages: [
                  {
                    id: 'msg_dispose_handoff',
                    type: 'handoff',
                    from: 'orca_session_id:sess-sender',
                    to: 'orca_session_id:sess-target',
                    subject: 'Dispose check',
                    handled: true
                  }
                ]
              }
            }
          }
          return { ok: true, result: { items: [] } }
        }
      })
      await engine2.start()
      await fake2.request('fleet.connect', { visible: true })
      await new Promise((r) => setTimeout(r, 60))
      const patchesAtDispose = fake2.posted.length
      engine2.dispose()
      await new Promise((r) => setTimeout(r, 420))
      assert.equal(fake2.posted.length, patchesAtDispose, 'dispose() must clear collabExpiryTimer without leaking')
    } finally {
      engine?.dispose()
      engine2?.dispose()
      fs.rmSync(tmpBots, { recursive: true, force: true })
    }
  })

  it('Steady-state send-to-wake race (createdAt === null): new handoff to 10m-idle target stays pending during wake window, tracks working phase, settles after 15s done, and never resurrects', async () => {
    const tmpBots = fs.mkdtempSync(path.join(os.tmpdir(), 'bf-handoff-wake-race-'))
    let engine: FleetEngine | null = null
    try {
      for (const [dir, name] of [
        ['sender', 'Sender Bot'],
        ['target', 'Target Bot']
      ] as const) {
        const d = path.join(tmpBots, dir)
        fs.mkdirSync(d, { recursive: true })
        fs.writeFileSync(path.join(d, 'bot.json'), JSON.stringify({ name, agent: 'codex' }))
        fs.writeFileSync(path.join(d, 'SOUL.md'), `# ${name}\n`)
      }

      const senderPath = fs.realpathSync(path.join(tmpBots, 'sender'))
      const targetPath = fs.realpathSync(path.join(tmpBots, 'target'))
      let clock = NOW
      let targetState: 'done' | 'working' = 'done'
      let targetUpdatedAt = NOW - 10 * 60_000 // Target has been idle for 10 minutes
      let includeNewHandoff = false
      let newHandoffHandled = false
      const fake = createFakeOrcaForInbox()

      engine = new FleetEngine(fake.orca, {
        botsRoot: tmpBots,
        enableWatchers: false,
        now: () => clock,
        cliExecFn: async (args) => {
          if (args[0] === 'worktree' && args[1] === 'ps') {
            return {
              ok: true,
              result: {
                worktrees: [
                  {
                    worktreeId: 'folder:sender',
                    path: senderPath,
                    displayName: 'Sender Bot',
                    bot: 'Sender Bot',
                    botHome: true,
                    status: 'done',
                    lastActivityAt: clock - 5_000,
                    agents: [{ state: 'done', orcaSessionId: 'sess-sender-home', updatedAt: clock - 5_000 }]
                  },
                  {
                    worktreeId: 'folder:target',
                    path: targetPath,
                    displayName: 'Target Bot',
                    bot: 'Target Bot',
                    botHome: true,
                    status: targetState,
                    lastActivityAt: targetUpdatedAt,
                    agents: [
                      {
                        state: targetState,
                        orcaSessionId: 'sess-target-home',
                        updatedAt: targetUpdatedAt
                      }
                    ]
                  }
                ]
              }
            }
          }
          if (args[0] === 'orchestration' && args[1] === 'worker-list') {
            return { ok: true, result: { workers: [] } }
          }
          if (args[0] === 'orchestration' && args[1] === 'inbox') {
            const messages: Array<Record<string, unknown>> = [
              {
                // Baseline old handoff already in inbox at cold start (must settle immediately without 15s grace)
                id: 'msg_baseline_old',
                type: 'handoff',
                from: 'orca_session_id:sess-sender-home',
                to: 'orca_session_id:sess-target-home',
                subject: 'Baseline old handoff from 10m ago',
                handled: true
              }
            ]
            if (includeNewHandoff) {
              messages.unshift({
                id: 'msg_live_handoff',
                type: 'handoff',
                from: 'orca_session_id:sess-sender-home',
                to: 'orca_session_id:sess-target-home',
                subject: 'Fresh steady-state handoff',
                handled: newHandoffHandled
              })
            }
            return { ok: true, result: { messages } }
          }
          if (args[0] === 'bot' && args[1] === 'item' && args[2] === 'list') {
            return { ok: true, result: { items: [] } }
          }
          return { ok: true, result: {} }
        }
      })

      // Step 1: Cold-start baseline hydration (target idle 10m -> msg_baseline_old settles immediately, 0 false grace)
      await engine.start()
      await fake.request('fleet.connect', { visible: true })
      await new Promise((r) => setTimeout(r, 80))

      const snap0 = engine.buildSnapshot()
      const sender0 = snap0.bots.find((b) => b.name === 'Sender Bot')!
      assert.equal(
        sender0.peerEdges.filter((e) => e.direction === 'outbound' && e.kind === 'pending').length,
        0,
        'Cold-start baseline old handoff against 10m-idle target must settle immediately with 0 false grace'
      )

      // Step 2: Steady state (T + 5s) -> new untimestamped handoff arrives while worktree ps still shows target done 10m ago!
      // First observed while handled: true (or false) before target wakes up -> MUST stay pending within 15s and NOT enter settledHandoffIds!
      clock = NOW + 5_000
      includeNewHandoff = true
      newHandoffHandled = true
      await fake.request('fleet.ping', { visible: true })
      engine.scheduleWorktreePsRefresh()
      await new Promise((r) => setTimeout(r, 80))

      const snapWakeRace = engine.buildSnapshot()
      const senderWakeRace = snapWakeRace.bots.find((b) => b.name === 'Sender Bot')!
      const pendingWakeRace = senderWakeRace.peerEdges.filter(
        (e) => e.direction === 'outbound' && e.kind === 'pending'
      )
      assert.equal(
        pendingWakeRace.length,
        1,
        'Steady-state new untimestamped handoff must remain pending during 15s send-to-wake window even if target was idle 10m'
      )
      assert.equal(pendingWakeRace[0].topicShort, 'Fresh steady-state handoff')

      // Step 3: 2s later (T + 7s) -> target Bot wakes up to working -> MUST stay pending (never blackholed!)
      clock = NOW + 7_000
      targetState = 'working'
      targetUpdatedAt = clock
      await fake.request('fleet.ping', { visible: true })
      engine.scheduleWorktreePsRefresh()
      await new Promise((r) => setTimeout(r, 80))

      const snapWorking = engine.buildSnapshot()
      const senderWorking = snapWorking.bots.find((b) => b.name === 'Sender Bot')!
      const pendingWorking = senderWorking.peerEdges.filter(
        (e) => e.direction === 'outbound' && e.kind === 'pending'
      )
      assert.equal(
        pendingWorking.length,
        1,
        'Live handoff must remain pending once target wakes up to working 2s later'
      )
      assert.equal(pendingWorking[0].topicShort, 'Fresh steady-state handoff')

      // Step 4: Target finishes task at T + 60s (NO_REPLY, done) -> still pending at T + 70s (< 15s), settles at T + 76s (> 15s)
      targetState = 'done'
      targetUpdatedAt = NOW + 60_000
      clock = NOW + 70_000
      await fake.request('fleet.ping', { visible: true })
      engine.scheduleWorktreePsRefresh()
      await new Promise((r) => setTimeout(r, 80))

      const senderPostDone10s = engine.buildSnapshot().bots.find((b) => b.name === 'Sender Bot')!
      assert.equal(
        senderPostDone10s.peerEdges.filter((e) => e.direction === 'outbound' && e.kind === 'pending').length,
        1,
        'Finished handoff within 10s after done must remain in short 15s debounce window'
      )

      clock = NOW + 76_000
      await fake.request('fleet.ping', { visible: true })
      const senderSettled = engine.buildSnapshot().bots.find((b) => b.name === 'Sender Bot')!
      assert.equal(
        senderSettled.peerEdges.filter((e) => e.direction === 'outbound' && e.kind === 'pending').length,
        0,
        'Finished handoff >15s after done must settle cleanly'
      )

      // Step 5: Hours later, target reuses Home Chat for unrelated work -> msg_live_handoff must NEVER resurrect!
      clock = NOW + 2 * 60 * 60_000
      targetState = 'working'
      targetUpdatedAt = clock
      await fake.request('fleet.ping', { visible: true })
      engine.scheduleWorktreePsRefresh()
      await new Promise((r) => setTimeout(r, 80))

      const senderReuse = engine.buildSnapshot().bots.find((b) => b.name === 'Sender Bot')!
      assert.equal(
        senderReuse.peerEdges.filter((e) => e.direction === 'outbound' && e.kind === 'pending').length,
        0,
        'Settled live handoff must NEVER resurrect when target Bot reuses Home Chat hours later'
      )
    } finally {
      engine?.dispose()
      fs.rmSync(tmpBots, { recursive: true, force: true })
    }
  })
})
