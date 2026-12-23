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
import {
  COLLAB_ARC_LANE_OFFSETS,
  COLLAB_ARC_MIN_LEAF_GAPS,
  type Rect,
  computeCollabArcAnchor,
  computeTopologyLayout,
  rectsOverlap
} from './panel/layout.ts'
import {
  OverviewSpotlightController,
  SPOTLIGHT_CLEAR_GRACE_MS,
  SPOTLIGHT_HOVER_DELAY_MS,
  SQUAD_CVD_DASH,
  SQUAD_CVD_SHAPES,
  buildSquadGraph,
  createAmbientCollabArcsSvg
} from './panel/squad-stage.ts'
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

    assert.deepEqual(seenArgs[0], ['orchestration', 'inbox', '--limit', '150', '--json'])
    assert.deepEqual(seenArgs[1], ['orchestration', 'inbox', '--limit', '150', '--json'])
    assert.deepEqual(seenArgs[2], ['orchestration', 'inbox', '--limit', '1', '--json'])
    assert.deepEqual(seenArgs[3], ['orchestration', 'inbox', '--limit', '120', '--json'])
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
      assert.deepEqual(inboxCall, ['orchestration', 'inbox', '--limit', '150', '--json'])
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

  it('Geometry: reserves 0px corridor when 0 collabs, enforces 1/2/3 lane depths & minLeafGap (24/31/38) with Bottom Dock, and downgrades/collapses on ultra-short viewports', () => {
    const botsNoCollab = [
      makeBot('b1', 'Alpha', { groupId: 'grp-sipx' }),
      makeBot('b2', 'Beta', { groupId: 'grp-project' }),
      makeBot('b3', 'Gamma', { groupId: 'grp-staff' }),
      makeBot('b4', 'Delta', { groupId: 'grp-bridge' })
    ]

    // 1. Zero collab -> strictly 0px corridor reserve, identical layout
    const layoutZero = computeTopologyLayout({
      width: 840,
      height: 540,
      lens: 'overview',
      selectedGroupId: null,
      groups: TEST_GROUPS,
      bots: botsNoCollab,
      activePage: 0,
      idlePage: 0,
      filterNeedsYouOnly: false,
      organizeMode: false,
      showAutoBanner: false,
      settledCompletionCount: 2
    })
    assert.equal(layoutZero.collabRail.arcs.length, 0)
    assert.equal(layoutZero.collabRail.corridorHeight, 0)
    assert.equal(layoutZero.collabRail.laneCount, 0)

    // 2. 1, 2, 3 lanes with Tier 4 Leaves + 30px Bottom Dock at 840px wide
    for (const laneTarget of [1, 2, 3] as const) {
      const bots = [
        makeBot('b1', 'Alpha', { groupId: 'grp-sipx' }),
        makeBot('b2', 'Beta', { groupId: 'grp-project' }),
        makeBot('b3', 'Gamma', { groupId: 'grp-staff' }),
        makeBot('b4', 'Delta', { groupId: 'grp-bridge' })
      ]
      if (laneTarget >= 1) {
        bots[0].peerEdges.push(makeEdge('b2', 'Beta', 'outbound', 'pending', 'Edge 1', 'c-1'))
      }
      if (laneTarget >= 2) {
        bots[1].peerEdges.push(makeEdge('b3', 'Gamma', 'outbound', 'pending', 'Edge 2', 'c-2'))
      }
      if (laneTarget >= 3) {
        bots[0].peerEdges.push(makeEdge('b4', 'Delta', 'outbound', 'pending', 'Edge 3', 'c-3'))
      }

      const lay = computeTopologyLayout({
        width: 840,
        height: 460,
        lens: 'overview',
        selectedGroupId: null,
        groups: TEST_GROUPS,
        bots,
        activePage: 0,
        idlePage: 0,
        filterNeedsYouOnly: false,
        organizeMode: false,
        showAutoBanner: false,
        settledCompletionCount: 2
      })

      assert.equal(lay.collabRail.arcs.length, laneTarget)
      assert.equal(lay.collabRail.laneCount, laneTarget)
      const tier3Bottom = lay.activeBots[0].rect.y + lay.activeBots[0].rect.h
      const leafY = lay.leafNodes[0].rect.y
      const leafBottom = leafY + lay.leafNodes[0].rect.h

      assert.ok(
        leafY - tier3Bottom >= COLLAB_ARC_MIN_LEAF_GAPS[laneTarget - 1],
        `lane=${laneTarget}: leafGap ${leafY - tier3Bottom} < minLeafGap ${COLLAB_ARC_MIN_LEAF_GAPS[laneTarget - 1]}`
      )
      assert.ok(lay.bottomDockRect, 'Expected bottomDockRect')
      assert.ok(
        leafBottom <= lay.bottomDockRect!.y - 4,
        `lane=${laneTarget}: leafBottom ${leafBottom} collided with bottomDockRect.y - 4 (${lay.bottomDockRect!.y - 4})`
      )
      for (let i = 0; i < laneTarget; i += 1) {
        const arc = lay.collabRail.arcs[i]
        assert.equal(arc.lane, i)
        assert.equal(arc.laneY, tier3Bottom + COLLAB_ARC_LANE_OFFSETS[i])
        assert.ok(leafY - arc.laneY >= 8, `Expected >= 8px air below lane ${i}`)
      }
      // Verify exact anchor formula (lead badge vs helper dot badge)
      const b0Rect = lay.activeBots[0].rect
      const expectedLeadAnchor = computeCollabArcAnchor(b0Rect, 'lead')
      assert.equal(expectedLeadAnchor.x, b0Rect.x + Math.min(20, Math.round(b0Rect.w * 0.22)))
      assert.equal(expectedLeadAnchor.y, b0Rect.y + b0Rect.h + 4)
      const expectedHelperAnchor = computeCollabArcAnchor(b0Rect, 'helper')
      assert.equal(expectedHelperAnchor.x, b0Rect.x + 12)
      assert.equal(expectedHelperAnchor.y, b0Rect.y + b0Rect.h + 4)
    }

    // 3. No Tier 4 Leaves: force laneY <= bottomDockRect.y - 10 (and <= canvasHeight - 12 without dock)
    const botsNoLeaves = [
      makeBot('nl1', 'NoLeaf A', {
        groupId: 'grp-sipx',
        workers: [],
        runningWorkerCount: 0,
        peerEdges: [makeEdge('nl2', 'NoLeaf B', 'outbound', 'pending', 'Ping', 'c-nl')]
      }),
      makeBot('nl2', 'NoLeaf B', {
        groupId: 'grp-project',
        workers: [],
        runningWorkerCount: 0
      })
    ]
    const layNoLeavesDock = computeTopologyLayout({
      width: 340,
      height: 360,
      lens: 'overview',
      selectedGroupId: null,
      groups: TEST_GROUPS,
      bots: botsNoLeaves,
      activePage: 0,
      idlePage: 0,
      filterNeedsYouOnly: false,
      organizeMode: false,
      showAutoBanner: false,
      settledCompletionCount: 1
    })
    assert.equal(layNoLeavesDock.leafNodes.length, 0)
    assert.equal(layNoLeavesDock.collabRail.arcs.length, 1)
    assert.ok(
      layNoLeavesDock.collabRail.arcs[0].laneY <= layNoLeavesDock.bottomDockRect!.y - 10,
      'No-leaf laneY must stay <= bottomDockRect.y - 10'
    )

    // 4. Ultra-short viewport (canvasHeight < 340px): auto-downgrade to 1 lane, and collapse to +N when < 18px
    const tightBots = [
      makeBot('u1', 'Short A', {
        groupId: 'grp-sipx',
        peerEdges: [
          makeEdge('u2', 'Short B', 'outbound', 'pending', 'Edge 1', 'c1'),
          makeEdge('u3', 'Short C', 'outbound', 'pending', 'Edge 2', 'c2')
        ]
      }),
      makeBot('u2', 'Short B', { groupId: 'grp-project' }),
      makeBot('u3', 'Short C', { groupId: 'grp-staff' })
    ]
    // height=360, banner=false, dock=1 -> canvasHeight=324 (<340), tight enough to downgrade 2 lanes -> 1 lane
    const layDowngrade = computeTopologyLayout({
      width: 340,
      height: 360,
      lens: 'overview',
      selectedGroupId: null,
      groups: TEST_GROUPS,
      bots: tightBots,
      activePage: 0,
      idlePage: 0,
      filterNeedsYouOnly: false,
      organizeMode: false,
      showAutoBanner: false,
      settledCompletionCount: 1
    })
    assert.ok(layDowngrade.canvasHeight < 340)
    assert.equal(layDowngrade.collabRail.arcs.length, 1, 'Ultra-short viewport must downgrade 2 lanes to 1')
    assert.equal(layDowngrade.collabRail.downgradedUltraShort, true)
    assert.equal(layDowngrade.collabRail.overflowCount, 1)
    const dgLeaf = layDowngrade.leafNodes[0]
    assert.ok(dgLeaf.rect.y + dgLeaf.rect.h <= layDowngrade.bottomDockRect!.y - 4)

    // height=360 + autoBanner=true (32px) + dock=1 -> canvasHeight=292, spareGap < 18px -> collapse all arcs to +N
    const layCollapse = computeTopologyLayout({
      width: 340,
      height: 360,
      lens: 'overview',
      selectedGroupId: null,
      groups: TEST_GROUPS,
      bots: tightBots,
      activePage: 0,
      idlePage: 0,
      filterNeedsYouOnly: false,
      organizeMode: false,
      showAutoBanner: true,
      settledCompletionCount: 1
    })
    assert.equal(layCollapse.collabRail.arcs.length, 0, 'Cramped ultra-short viewport (<18px) must collapse all arcs')
    assert.equal(layCollapse.collabRail.collapsedAllToOverflow, true)
    assert.equal(layCollapse.collabRail.overflowCount, 2)
    assert.ok(layCollapse.collabRail.overflowPillRect, 'Collapsed arcs must show +N collab pill')
  })

  it('Dedup, Concurrency Cap (2 narrow / 3 wide), Inner-Short-Outer-Long lane ordering, +N overflow & Off-Page Dock Chips', () => {
    // Same pair (b1 -> b2) has 2 pending threads -> deduplicated into 1 arc with pendingCount=2 and singleTargetChatId=null
    // 4 total same-page pairs -> capped to 2 at 340px (wait: 340px capacity=3 cards -> use 380px capacity=4 for 4 same-page cards!)
    const bots = [
      makeBot('b1', 'Alpha', {
        groupId: 'grp-sipx',
        state: 'running',
        peerEdges: [
          makeEdge('b2', 'Beta', 'outbound', 'pending', 'Thread A', 'chat-1'),
          makeEdge('b2', 'Beta', 'outbound', 'pending', 'Thread B', 'chat-2'),
          makeEdge('b4', 'Delta', 'outbound', 'pending', 'Long Span', 'chat-4')
        ]
      }),
      makeBot('b2', 'Beta', {
        groupId: 'grp-project',
        state: 'running',
        peerEdges: [makeEdge('b3', 'Gamma', 'outbound', 'pending', 'Mid Span', 'chat-3')]
      }),
      makeBot('b3', 'Gamma', {
        groupId: 'grp-staff',
        state: 'needs_you',
        needsYouCount: 1,
        needsYouItems: [
          { uid: 'ny1', number: 1, title: 'Decide API', question: null, chatId: null, chatKind: null, prLink: null }
        ],
        peerEdges: [makeEdge('b4', 'Delta', 'outbound', 'pending', 'Urgent Pair', 'chat-ny')]
      }),
      makeBot('b4', 'Delta', { groupId: 'grp-bridge', state: 'running' })
    ]

    // Narrow (< 540px, width=400 -> 4 visible cards, cap=2 arcs)
    const layNarrow = computeTopologyLayout({
      width: 400,
      height: 540,
      lens: 'overview',
      selectedGroupId: null,
      groups: TEST_GROUPS,
      bots,
      activePage: 0,
      idlePage: 0,
      filterNeedsYouOnly: false,
      organizeMode: false,
      showAutoBanner: false
    })
    assert.equal(layNarrow.collabRail.arcs.length, 2, 'Narrow viewport (<540px) must cap ambient arcs at 2')
    assert.equal(layNarrow.collabRail.overflowCount, 2, '4 unique pairs - 2 ambient = 2 overflow')
    assert.ok(layNarrow.collabRail.overflowPillRect, 'Expected +N collab overflow pill')
    // Needs-you pairs (b2->b3 and b3->b4) must be prioritized into the 2 ambient slots!
    assert.ok(
      layNarrow.collabRail.arcs.every(
        (a) => a.leadBotId === 'b3' || a.helperBotId === 'b3'
      ),
      'needs_you/running_needs_you pairs must be prioritized for ambient slots'
    )

    // Wide (>= 540px, width=840 -> 4 visible cards, cap=3 arcs, sorted inner-short to outer-long)
    const layWide = computeTopologyLayout({
      width: 840,
      height: 540,
      lens: 'overview',
      selectedGroupId: null,
      groups: TEST_GROUPS,
      bots,
      activePage: 0,
      idlePage: 0,
      filterNeedsYouOnly: false,
      organizeMode: false,
      showAutoBanner: false
    })
    assert.equal(layWide.collabRail.arcs.length, 3, 'Wide viewport (>=540px) must cap ambient arcs at 3')
    assert.equal(layWide.collabRail.overflowCount, 1)
    assert.ok(
      layWide.collabRail.arcs[0].span <= layWide.collabRail.arcs[1].span &&
        layWide.collabRail.arcs[1].span <= layWide.collabRail.arcs[2].span,
      'Selected arcs must be assigned inner-short to outer-long (Lane 0 <= Lane 1 <= Lane 2)'
    )
    assert.equal(layWide.collabRail.arcs[0].lane, 0)
    assert.equal(layWide.collabRail.arcs[1].lane, 1)
    assert.equal(layWide.collabRail.arcs[2].lane, 2)
    // Verify dedup on b1->b2 (2 pending threads -> 1 arc entry, either ambient or overflow)
    const allB1B2 = [...layWide.collabRail.arcs, ...layWide.collabRail.overflowArcs].filter(
      (a) => a.leadBotId === 'b1' && a.helperBotId === 'b2'
    )
    assert.equal(allB1B2.length, 1, 'Multiple pending edges on same (Lead, Helper) pair must merge into 1 arc')
    assert.equal(allB1B2[0].pendingCount, 2)
    assert.equal(allB1B2[0].singleTargetChatId, null, 'Multi-thread pair must NOT expose singleTargetChatId')

    // Off-page peer: 5 active bots at 340px (capacity=3 -> page 1 shows 3 bots, page 2 has 2 bots)
    const pagedBots = [
      makeBot('p1', 'Lead One', {
        groupId: 'grp-sipx',
        state: 'needs_you',
        needsYouCount: 1,
        peerEdges: [makeEdge('p4', 'Reviewer Bot', 'outbound', 'pending', 'Cross-page ask', 'c-p4')]
      }),
      makeBot('p2', 'Bot Two', { groupId: 'grp-project', state: 'running' }),
      makeBot('p3', 'Bot Three', { groupId: 'grp-staff', state: 'running' }),
      makeBot('p4', 'Reviewer Bot', { groupId: 'grp-bridge', state: 'waiting' }),
      makeBot('p5', 'Bot Five', { groupId: 'grp-bridge', state: 'planned', workers: [], runningWorkerCount: 0 })
    ]
    // Compact (380px -> 4 cards, w < 84 compact; let's test 340px non-compact w>=84 AND 380px compact w<84)
    const layOffpageWide = computeTopologyLayout({
      width: 340,
      height: 540,
      lens: 'overview',
      selectedGroupId: null,
      groups: TEST_GROUPS,
      bots: pagedBots,
      activePage: 0,
      idlePage: 0,
      filterNeedsYouOnly: false,
      organizeMode: false,
      showAutoBanner: false
    })
    assert.equal(layOffpageWide.collabRail.arcs.length, 0, 'Off-page peer must NEVER draw a broken stub arc')
    assert.equal(layOffpageWide.collabRail.offpageChips.length, 1)
    assert.equal(layOffpageWide.collabRail.offpageChips[0].visibleBotId, 'p1')
    assert.equal(layOffpageWide.collabRail.offpageChips[0].peerPageNumber, 2)
    assert.ok(layOffpageWide.collabRail.offpageChips[0].label.startsWith('→ '))

    // Compact card (380px with 4 active bots + 5th bot on page 2 -> compact cards w < 84 -> "→ P2")
    const pagedCompactBots = [
      makeBot('c1', 'Lead One', {
        groupId: 'grp-sipx',
        state: 'needs_you',
        needsYouCount: 1,
        peerEdges: [makeEdge('c5', 'Offpage Reviewer', 'outbound', 'pending', 'Ask P2', 'c-p5')]
      }),
      makeBot('c2', 'Bot Two', { groupId: 'grp-project', state: 'running' }),
      makeBot('c3', 'Bot Three', { groupId: 'grp-staff', state: 'running' }),
      makeBot('c4', 'Bot Four', { groupId: 'grp-bridge', state: 'running' }),
      makeBot('c5', 'Offpage Reviewer', { groupId: 'grp-bridge', state: 'waiting' })
    ]
    const layOffpageCompact = computeTopologyLayout({
      width: 380,
      height: 540,
      lens: 'overview',
      selectedGroupId: null,
      groups: TEST_GROUPS,
      bots: pagedCompactBots,
      activePage: 0,
      idlePage: 0,
      filterNeedsYouOnly: false,
      organizeMode: false,
      showAutoBanner: false
    })
    assert.equal(layOffpageCompact.collabRail.arcs.length, 0)
    assert.equal(layOffpageCompact.collabRail.offpageChips.length, 1)
    assert.equal(layOffpageCompact.collabRail.offpageChips[0].compact, true)
    assert.equal(layOffpageCompact.collabRail.offpageChips[0].label, '→ P2')

    // Zero overlap between offpage chip and Tier 4 leaves
    for (const chip of layOffpageCompact.collabRail.offpageChips) {
      for (const leaf of layOffpageCompact.leafNodes) {
        assert.equal(
          rectsOverlap(chip.rect, leaf.rect),
          false,
          'Off-page dock chip must not overlap Tier 4 leaf'
        )
      }
    }
  })

  it('Topbar 3-state counts & Ambient <-> Spotlight interaction (0ms arc hover, 90ms badge hover, single-chat jump button)', async () => {
    assert.equal(SPOTLIGHT_HOVER_DELAY_MS, 90)

    // State 1: pending > 0 (must strictly count ONLY pending, never mix recent!)
    const bPendingLead = makeBot('l1', 'Lead', {
      peerEdges: [
        makeEdge('h1', 'Helper', 'outbound', 'pending', 'Active review', 'chat-h1'),
        makeEdge('h2', 'Old Peer', 'outbound', 'recent', 'Done review', 'chat-h2')
      ]
    })
    const bH1 = makeBot('h1', 'Helper', { state: 'needs_you', needsYouCount: 1 })
    const bH2 = makeBot('h2', 'Old Peer', { state: 'idle', workers: [], runningWorkerCount: 0 })
    const gPending = buildSquadGraph([bPendingLead, bH1, bH2])
    assert.equal(gPending.activeCollabEdgeCount, 1, 'Pending count must NOT include recent edges')
    assert.equal(gPending.recentCollabEdgeCount, 1)

    // State 2: pending === 0 && recent > 0 -> recent muted dot
    const bRecentOnly = makeBot('l2', 'Lead 2', {
      peerEdges: [makeEdge('h2', 'Old Peer', 'outbound', 'recent', 'Yesterday review', 'chat-h2')]
    })
    const gRecent = buildSquadGraph([bRecentOnly, bH2])
    assert.equal(gRecent.activeCollabEdgeCount, 0)
    assert.equal(gRecent.recentCollabEdgeCount, 1)

    // State 3: pending === 0 && recent === 0 -> plain text
    const gEmpty = buildSquadGraph([makeBot('solo', 'Solo')])
    assert.equal(gEmpty.activeCollabEdgeCount, 0)
    assert.equal(gEmpty.recentCollabEdgeCount, 0)

    // DOM test: createAmbientCollabArcsSvg across follow/terminal/cvd + Spotlight 0ms activation + ↗ jump button
    const prevDoc = (globalThis as Record<string, unknown>).document
    class MiniEl {
      tag: string
      className = ''
      attrs = new Map<string, string>()
      dataset: Record<string, string> = {}
      style: Record<string, string> = {}
      textContent = ''
      title = ''
      type = ''
      children: MiniEl[] = []
      listeners = new Map<string, Array<(e: unknown) => void>>()
      removed = false
      classList = {
        set: new Set<string>(),
        add: (...ts: string[]) => ts.forEach((t) => this.classList.set.add(t)),
        remove: (...ts: string[]) => ts.forEach((t) => this.classList.set.delete(t)),
        has: (t: string) => this.classList.set.has(t)
      }
      constructor(tag: string) {
        this.tag = tag
      }
      get isConnected() {
        return !this.removed
      }
      setAttribute(k: string, v: string) {
        this.attrs.set(k, v)
        if (k === 'class') this.className = v
        if (k.startsWith('data-')) {
          const camel = k
            .slice(5)
            .replace(/-([a-z])/g, (_, ch: string) => ch.toUpperCase())
          this.dataset[camel] = v
        }
      }
      getAttribute(k: string) {
        return this.attrs.get(k) ?? null
      }
      appendChild(c: MiniEl) {
        this.children.push(c)
        return c
      }
      remove() {
        this.removed = true
      }
      contains(target: unknown): boolean {
        return target === this || this.children.some((c) => c.contains(target))
      }
      addEventListener(type: string, fn: (e: unknown) => void) {
        const list = this.listeners.get(type) ?? []
        list.push(fn)
        this.listeners.set(type, list)
      }
      fire(type: string, ev: unknown = { stopPropagation() {}, preventDefault() {} }) {
        for (const fn of this.listeners.get(type) ?? []) fn(ev)
      }
      getBoundingClientRect() {
        return { left: 0, top: 0, width: 640, height: 480 }
      }
      walk(pred: (n: MiniEl) => boolean, acc: MiniEl[] = []): MiniEl[] {
        for (const c of this.children) {
          if (c.removed) continue
          if (pred(c)) acc.push(c)
          c.walk(pred, acc)
        }
        return acc
      }
      querySelector(sel: string): MiniEl | null {
        if (sel === '.bf-leaf') return this.walk((n) => n.className.includes('bf-leaf'))[0] ?? null
        return null
      }
      querySelectorAll(sel: string): MiniEl[] {
        if (sel === '[data-bot-id]') return this.walk((n) => Boolean(n.dataset.botId))
        if (sel === '[data-collab-arc-id]') return this.walk((n) => Boolean(n.getAttribute('data-collab-arc-id')))
        if (sel === '.bf-leaf') return this.walk((n) => n.className.includes('bf-leaf'))
        if (sel === '[data-collab-offpage-owner]') {
          return this.walk((n) => Boolean(n.dataset.collabOffpageOwner))
        }
        if (sel.includes('.is-spotlight-')) {
          return this.walk(
            (n) =>
              n.classList.has('is-spotlight-lit') ||
              n.classList.has('is-spotlight-dimmed') ||
              n.classList.has('is-spotlight-target')
          )
        }
        return []
      }
    }

    ;(globalThis as Record<string, unknown>).document = {
      createElement: (tag: string) => new MiniEl(tag),
      createElementNS: (_ns: string, tag: string) => new MiniEl(tag)
    }

    try {
      const layout = computeTopologyLayout({
        width: 640,
        height: 480,
        lens: 'overview',
        selectedGroupId: null,
        groups: TEST_GROUPS,
        bots: [bPendingLead, bH1],
        activePage: 0,
        idlePage: 0,
        filterNeedsYouOnly: false,
        organizeMode: false,
        showAutoBanner: false
      })
      assert.equal(layout.collabRail.arcs.length, 1)
      const arc = layout.collabRail.arcs[0]
      assert.equal(arc.isHelperNeedsYou, true)
      assert.equal(arc.singleTargetChatId, 'chat-h1')
      assert.ok(arc.d.includes(' C '), 'Standard path must be cubic Bézier')
      assert.ok(arc.orthogonalD.includes(' Q '), 'Terminal path must be 4px rounded orthogonal bus')

      const msg = getMessages('zh-TW')
      // Follow theme SVG: circle endpoints + role="button" tabindex="0" hit path
      const followSvg = createAmbientCollabArcsSvg({
        collabRail: layout.collabRail,
        width: 640,
        height: 480,
        theme: 'follow',
        msg,
        onHoverArc() {},
        onLeaveArc() {},
        onActivateArc() {}
      }) as unknown as MiniEl
      const followHit = followSvg.walk((n) => n.className === 'bf-collab-arc-hit')[0]
      assert.equal(followHit.getAttribute('role'), 'button')
      assert.equal(followHit.getAttribute('tabindex'), '0')
      assert.ok(followHit.getAttribute('aria-label')?.includes('Lead'))
      assert.equal(followSvg.walk((n) => n.tag === 'circle' && n.className === 'bf-collab-arc-endpoint').length, 2)

      // Terminal theme SVG: orthogonal path + 3x3 square <rect> endpoints
      const termSvg = createAmbientCollabArcsSvg({
        collabRail: layout.collabRail,
        width: 640,
        height: 480,
        theme: 'terminal',
        msg,
        onHoverArc() {},
        onLeaveArc() {},
        onActivateArc() {}
      }) as unknown as MiniEl
      const termLine = termSvg.walk((n) => n.className === 'bf-collab-arc-line')[0]
      assert.equal(termLine.getAttribute('d'), arc.orthogonalD)
      const termRects = termSvg.walk((n) => n.tag === 'rect' && n.className === 'bf-collab-arc-endpoint')
      assert.equal(termRects.length, 2)
      assert.equal(termRects[0].getAttribute('width'), '3')

      // CVD theme SVG: geometric symbol endpoints + amber warning triangle
      const cvdSvg = createAmbientCollabArcsSvg({
        collabRail: layout.collabRail,
        width: 640,
        height: 480,
        theme: 'cvd',
        msg,
        onHoverArc() {},
        onLeaveArc() {},
        onActivateArc() {}
      }) as unknown as MiniEl
      const cvdSyms = cvdSvg.walk((n) => n.className === 'bf-collab-arc-cvd-sym')
      assert.equal(cvdSyms.length, 2)
      assert.equal(cvdSyms[0].textContent, SQUAD_CVD_SHAPES[arc.colorSlot])
      const cvdWarn = cvdSvg.walk((n) => n.className === 'bf-collab-arc-cvd-warn')
      assert.equal(cvdWarn.length, 1)
      assert.equal(cvdWarn[0].textContent, '▲')

      // Spotlight 0ms immediate activation + single-chat ↗ jump button + 180ms grace period
      const stage = new MiniEl('section')
      const c1 = new MiniEl('div')
      c1.dataset.botId = 'l1'
      const c2 = new MiniEl('div')
      c2.dataset.botId = 'h1'
      const c3 = new MiniEl('div')
      c3.dataset.botId = 'unrelated'
      stage.appendChild(c1)
      stage.appendChild(c2)
      stage.appendChild(c3)
      stage.appendChild(followSvg)

      const ctrl = new OverviewSpotlightController()
      let jumped: { helper: string; chat: string | null | undefined } | null = null
      let openedSquad: string | null = null
      ctrl.activateArcSpotlight({
        stageEl: stage as unknown as HTMLElement,
        arc,
        theme: 'follow',
        msg,
        onOpenSquad: (leadId) => {
          openedSquad = leadId
        },
        onFocusPeerCollab: (helper, chat) => {
          jumped = { helper, chat }
        }
      })

      assert.equal(ctrl.isActive(), true, 'Arc hover must activate Spotlight immediately at 0ms')
      assert.equal(c1.classList.has('is-spotlight-lit'), true)
      assert.equal(c2.classList.has('is-spotlight-lit'), true)
      assert.equal(c3.classList.has('is-spotlight-dimmed'), true)

      const topicPill = stage.walk((n) => n.className.includes('bf-spotlight-topic-pill'))[0]
      assert.ok(topicPill, 'Spotlight must float single-line topic summary capsule')
      const jumpBtn = topicPill.walk((n) => n.className === 'bf-spotlight-topic-jump')[0]
      assert.ok(jumpBtn, 'Single concrete targetChatId must render embedded ↗ jump button')

      // Moving pointer onto topic pill during 180ms grace period keeps Spotlight alive
      ctrl.scheduleClear(null, SPOTLIGHT_CLEAR_GRACE_MS)
      topicPill.fire('pointerenter')
      await new Promise((r) => setTimeout(r, SPOTLIGHT_CLEAR_GRACE_MS + 30))
      assert.equal(ctrl.isActive(), true)

      jumpBtn.fire('click')
      assert.deepEqual(jumped, { helper: 'h1', chat: 'chat-h1' })
      assert.equal(openedSquad, null)
      assert.equal(ctrl.isActive(), false)

      // CVD Spotlight must preserve geometric endpoint symbols + amber warning ▲ + distinct slot-0 dash
      ctrl.activateArcSpotlight({
        stageEl: stage as unknown as HTMLElement,
        arc,
        theme: 'cvd',
        msg,
        onOpenSquad() {},
        onFocusPeerCollab() {}
      })
      const cvdSpotSvg = stage.walk((n) => n.className === 'bf-spotlight-svg')[0]
      assert.ok(cvdSpotSvg)
      assert.equal(cvdSpotSvg.walk((n) => n.className === 'bf-collab-arc-cvd-sym').length, 2)
      assert.equal(cvdSpotSvg.walk((n) => n.className === 'bf-collab-arc-cvd-warn').length, 1)
      const cvdSpotFlow = cvdSpotSvg.walk((n) => n.className.includes('bf-spotlight-arc-flow'))[0]
      assert.equal(cvdSpotFlow.getAttribute('stroke-dasharray'), '10 3')
      ctrl.clear()
    } finally {
      ;(globalThis as Record<string, unknown>).document = prevDoc
    }
  })

  it('4-Theme CSS tokens, z-index layering, Liquid Glass 0 new backdrop-filter, Follow Light >=0.85 opacity, CVD AAA & 11-locale parity', () => {
    const srcDir = path.dirname(new URL(import.meta.url).pathname)
    const css = fs.readFileSync(path.join(srcDir, 'panel/styles.css'), 'utf8')
    const appSrc = fs.readFileSync(path.join(srcDir, 'panel/app.ts'), 'utf8')

    // Z-index hierarchy check
    assert.match(css, /\.bf-collab-ambient-svg\s*\{[^}]*z-index:\s*4/)
    assert.match(css, /\.bf-collab-badge\s*\{[^}]*z-index:\s*6/)
    assert.match(css, /\.bf-receipt-dock\s*\{[^}]*z-index:\s*14/)
    assert.match(css, /\.bf-spotlight-svg\s*\{[^}]*z-index:\s*22/)
    assert.match(css, /\.bf-spotlight-topic-pill\s*\{[^}]*z-index:\s*26/)

    // Dimmed opacity = 0.34 + .bf-svg & overflow pill dimmed during Spotlight + WCAG 2.4.7 focus ring
    assert.match(css, /\.bf-stage\.is-spotlight-active\s+\.bf-collab-arc-group\.is-spotlight-dimmed\s*\{[^}]*opacity:\s*0\.34/)
    assert.match(css, /\.bf-stage\.is-spotlight-active\s+\.bf-svg\s*\{[^}]*opacity:\s*0\.3/)
    assert.match(css, /\.bf-collab-arc-hit:focus-visible\s*\{[^}]*outline:\s*2px solid var\(--bf-focus-ring\)/)
    assert.equal(/\.bf-collab-arc-hit:focus-visible\s*\{[^}]*outline:\s*none/.test(css), false)

    // Follow Light ambient opacity >= 0.85 (WCAG 1.4.11 >= 3.0:1) via positive selector
    assert.match(
      css,
      /html\.light\[data-bf-theme="follow"\]\s+\.bf-collab-arc-line,\s*html\.light:not\(\[data-bf-theme\]\)\s+\.bf-collab-arc-line\s*\{[^}]*opacity:\s*0\.85/
    )

    // Liquid Glass Light & Dark: 0 new backdrop-filter, canvas-matched knockout, high-contrast capsules
    assert.match(
      css,
      /html\[data-bf-theme="glass-light"\]\s+\.bf-collab-arc-knockout\s*\{[^}]*rgba\(230,\s*238,\s*249,\s*0\.92\)[^}]*stroke-width:\s*5/
    )
    const glassLightPillBlock = css.match(
      /html\[data-bf-theme="glass-light"\]\s+\.bf-spotlight-topic-pill,[\s\S]*?\}/
    )
    assert.ok(glassLightPillBlock, 'Expected Liquid Glass Light topic pill override')
    assert.match(glassLightPillBlock![0], /backdrop-filter:\s*none/)
    assert.match(glassLightPillBlock![0], /rgba\(252,\s*254,\s*255,\s*0\.86\)/)

    assert.match(
      css,
      /html\[data-bf-theme="glass-dark"\]\s+\.bf-collab-arc-knockout\s*\{[^}]*rgba\(6,\s*12,\s*26,\s*0\.9\)/
    )
    const glassDarkPillBlock = css.match(
      /html\[data-bf-theme="glass-dark"\]\s+\.bf-spotlight-topic-pill,[\s\S]*?\}/
    )
    assert.ok(glassDarkPillBlock, 'Expected Liquid Glass Dark topic pill override')
    assert.match(glassDarkPillBlock![0], /backdrop-filter:\s*none/)
    assert.match(glassDarkPillBlock![0], /rgba\(12,\s*20,\s*38,\s*0\.88\)/)

    // Terminal: stroke-linecap: butt & 4px radius
    assert.match(css, /html\[data-bf-theme="terminal"\]\s+\.bf-collab-arc-knockout,[\s\S]*?stroke-linecap:\s*butt/)
    assert.match(css, /html\[data-bf-theme="terminal"\]\s+\.bf-spotlight-topic-pill,[\s\S]*?border-radius:\s*4px/)

    // CVD AAA: #000000 4px knockout, 0.95 ambient opacity, 1.75px / 2.6px stroke, #121720 pill, diamond recent dot
    assert.match(css, /html\[data-bf-theme="cvd"\]\s+\.bf-collab-arc-knockout\s*\{[^}]*stroke:\s*#000000;[^}]*stroke-width:\s*4/)
    assert.match(css, /html\[data-bf-theme="cvd"\]\s+\.bf-collab-arc-line\s*\{[^}]*opacity:\s*0\.95;[^}]*stroke-width:\s*1\.75/)
    assert.match(css, /html\[data-bf-theme="cvd"\]\s+\.bf-spotlight-arc-flow\s*\{[^}]*stroke-width:\s*2\.6/)
    assert.match(css, /html\[data-bf-theme="cvd"\]\s+\.bf-spotlight-topic-pill\s*\{[^}]*background:\s*#121720/)
    assert.match(css, /html\[data-bf-theme="cvd"\]\s+\.bf-seg-dot--recent\s*\{[^}]*width:\s*6px;[^}]*height:\s*6px/)
    assert.equal(SQUAD_CVD_DASH.length, 4)

    // Topbar 3-state dot (5x5 muted static dot) & app.ts 3-state branching
    assert.match(css, /\.bf-seg-dot--recent\s*\{[^}]*width:\s*5px;[^}]*height:\s*5px;[^}]*opacity:\s*0\.78/)
    assert.ok(appSrc.includes('bf-seg-dot--recent'), 'Topbar must mount .bf-seg-dot--recent when pending === 0 && recent > 0')

    // Reduced motion guardrail for Spotlight arc
    assert.match(css, /\.bf-spotlight-arc-casing\s*\{\s*display:\s*block;\s*\}/)
    assert.match(css, /\.bf-spotlight-arc-flow\.is-animated\s*\{[^}]*stroke-width:\s*2\.5/)

    // 11-locale parity for all 7 new keys
    const newKeys = [
      'collabArcAriaLabel',
      'collabArcOverflowLabel',
      'collabArcOverflowTooltip',
      'collabArcJumpChatAriaLabel',
      'collabArcOffpageOutboundTooltip',
      'collabArcOffpageInboundTooltip',
      'squadTabRecentTooltip'
    ] as const
    assert.equal(SUPPORTED_LOCALES.length, 11)
    for (const loc of SUPPORTED_LOCALES) {
      const m = MESSAGES[loc]
      for (const k of newKeys) {
        const fn = m[k] as (...args: unknown[]) => string
        assert.equal(typeof fn, 'function', `Missing ${loc}.${k}`)
        const out = fn('Alpha', 'Beta', 'Topic', 2)
        assert.ok(out.trim().length > 0, `Empty localized text for ${loc}.${k}`)
      }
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

  it('PR Fix 2: prevents overlap between rightmost card off-page dock chip and +N collab overflowPillRect in both narrow and wide viewports', () => {
    // Build 5 same-page active bots (4 visible on 400px, 5 visible on 840px) + 1 idle off-page peer
    // with enough same-page pending arcs to trigger overflowCount > 0 AND an off-page pending ask on the rightmost visible card!
    const offpageIdlePeer = makeBot('off-peer', 'Offpage Peer', {
      groupId: 'grp-bridge',
      state: 'idle',
      workers: [],
      runningWorkerCount: 0
    })

    // Narrow viewport (380px -> 4 cards visible, cap=2 arcs; 3 same-page arcs -> overflowCount=1; rightmost card b4 has offpage ask)
    const narrowBots = [
      makeBot('nb1', 'Alpha', {
        groupId: 'grp-sipx',
        peerEdges: [
          makeEdge('nb2', 'Beta', 'outbound', 'pending', 'Arc 1', 'c1'),
          makeEdge('nb3', 'Gamma', 'outbound', 'pending', 'Arc 2', 'c2')
        ]
      }),
      makeBot('nb2', 'Beta', {
        groupId: 'grp-project',
        peerEdges: [makeEdge('nb3', 'Gamma', 'outbound', 'pending', 'Arc 3', 'c3')]
      }),
      makeBot('nb3', 'Gamma', { groupId: 'grp-staff' }),
      makeBot('nb4', 'Delta', {
        groupId: 'grp-bridge',
        peerEdges: [makeEdge('off-peer', 'Offpage Peer', 'outbound', 'pending', 'Rightmost offpage', 'c-off')]
      }),
      offpageIdlePeer
    ]

    for (const height of [540, 360]) {
      const layNarrow = computeTopologyLayout({
        width: 380,
        height,
        lens: 'overview',
        selectedGroupId: null,
        groups: TEST_GROUPS,
        bots: narrowBots,
        activePage: 0,
        idlePage: 0,
        filterNeedsYouOnly: false,
        organizeMode: false,
        showAutoBanner: height === 360,
        settledCompletionCount: 1
      })
      assert.ok(layNarrow.collabRail.overflowCount > 0, `Expected overflowCount > 0 at 380x${height}`)
      assert.ok(layNarrow.collabRail.overflowPillRect, `Expected overflowPillRect at 380x${height}`)
      assert.equal(layNarrow.collabRail.offpageChips.length, 1)
      assert.equal(
        rectsOverlap(layNarrow.collabRail.offpageChips[0].rect, layNarrow.collabRail.overflowPillRect!),
        false,
        `Narrow 380x${height}: rightmost off-page chip must NOT overlap +N collab overflowPillRect`
      )
    }

    // Wide viewport (840px -> 5 cards visible, cap=3 arcs; 4 same-page arcs -> overflowCount=1; rightmost card wb5 has offpage ask)
    const wideBots = [
      makeBot('wb1', 'Alpha', {
        groupId: 'grp-sipx',
        peerEdges: [
          makeEdge('wb2', 'Beta', 'outbound', 'pending', 'Arc 1', 'c1'),
          makeEdge('wb3', 'Gamma', 'outbound', 'pending', 'Arc 2', 'c2'),
          makeEdge('wb4', 'Delta', 'outbound', 'pending', 'Arc 3', 'c3')
        ]
      }),
      makeBot('wb2', 'Beta', {
        groupId: 'grp-project',
        peerEdges: [makeEdge('wb4', 'Delta', 'outbound', 'pending', 'Arc 4', 'c4')]
      }),
      makeBot('wb3', 'Gamma', { groupId: 'grp-staff' }),
      makeBot('wb4', 'Delta', { groupId: 'grp-staff' }),
      makeBot('wb5', 'Epsilon', {
        groupId: 'grp-bridge',
        peerEdges: [makeEdge('off-peer', 'Offpage Peer', 'outbound', 'pending', 'Wide rightmost offpage', 'c-off2')]
      }),
      offpageIdlePeer
    ]
    const layWide = computeTopologyLayout({
      width: 840,
      height: 540,
      lens: 'overview',
      selectedGroupId: null,
      groups: TEST_GROUPS,
      bots: wideBots,
      activePage: 0,
      idlePage: 0,
      filterNeedsYouOnly: false,
      organizeMode: false,
      showAutoBanner: false,
      settledCompletionCount: 1
    })
    assert.ok(layWide.collabRail.overflowCount > 0)
    assert.ok(layWide.collabRail.overflowPillRect)
    assert.equal(layWide.collabRail.offpageChips.length, 1)
    assert.equal(
      rectsOverlap(layWide.collabRail.offpageChips[0].rect, layWide.collabRail.overflowPillRect!),
      false,
      'Wide 840x540: rightmost off-page chip must NOT overlap +N collab overflowPillRect'
    )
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

      // Overview layout must show BOTH sipx agent & UT Developer in Tier 3 and draw the live collab arc between them!
      const layout = computeTopologyLayout({
        width: 840,
        height: 540,
        lens: 'overview',
        selectedGroupId: null,
        groups: snap.groups,
        bots: snap.bots,
        activePage: 0,
        idlePage: 0,
        filterNeedsYouOnly: false,
        organizeMode: false,
        showAutoBanner: false
      })
      const activeIds = new Set(layout.activeBots.map((n) => n.bot.id))
      assert.equal(activeIds.has(sipxBot.id), true, 'sipx agent must be visible on Overview')
      assert.equal(activeIds.has(utBot.id), true, 'UT Developer must be visible on Overview')
      assert.equal(layout.collabRail.arcs.length, 1, 'Overview must render live under-card collab arc sipx -> UT Developer')
      assert.equal(layout.collabRail.arcs[0].leadBotId, sipxBot.id)
      assert.equal(layout.collabRail.arcs[0].helperBotId, utBot.id)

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
