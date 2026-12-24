import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { describe, it } from 'node:test'
import type { OrcaWorkerApi, PluginEventName, PluginEvents } from 'orca/worker'
import {
  clearAllCompletionsInStore,
  coalesceCompletionsByBot,
  dismissCompletionInStore,
  filterSettledCompletions,
  markAllCompletionsReadInStore,
  markCompletionReadInStore,
  pruneAndBoundCompletionsStore,
  reconcileRecentCompletionsStore,
  sanitizeCompletionSummary,
  upsertRecentCompletion
} from './completions.ts'
import { parseWorktreePsPayload } from './orca-cli.ts'
import { executeIdleTileActivation } from './panel/app.ts'
import { computeDetailSectionPlan } from './panel/card-detail.ts'
import { MESSAGES, SUPPORTED_LOCALES } from './panel/i18n.ts'
import {
  BOTTOM_DOCK_RESERVE_PX,
  computeTopologyLayout,
  rectsOverlap
} from './panel/layout.ts'
import {
  type FleetBotDetail,
  type FleetBotNode,
  type FleetGroup,
  type FleetRecentCompletion,
  type FleetRecentCompletionsStoreV1,
  type FleetSnapshot,
  MAX_COMPLETION_SUMMARY_CHARS,
  MAX_RECENT_COMPLETIONS,
  RECENT_COMPLETION_READ_TTL_MS,
  RECENT_COMPLETION_UNREAD_TTL_MS,
  RECENT_COMPLETIONS_STORAGE_KEY
} from './protocol.ts'
import { FleetEngine } from './worker.ts'

function createFakeOrca(options?: {
  workspaces?: Array<Record<string, unknown>>
  initialStorage?: Record<string, unknown>
}) {
  const storageMap = new Map<string, unknown>(Object.entries(options?.initialStorage ?? {}))
  const eventHandlers = new Map<string, Array<(payload: unknown) => void>>()
  const rpcHandlers = new Map<
    string,
    (
      input: unknown,
      ctx: { panel: { id: string; surface: 'panel'; contributionId: string }; signal: AbortSignal }
    ) => unknown
  >()
  const posts: Array<{ event: string; payload: unknown }> = []
  const hostCalls: Array<{ method: string; params: unknown }> = []
  let workspaces = options?.workspaces ?? []

  const orca = {
    api: { major: 1, minor: 10 },
    grantedCapabilities: ['workspace:read', 'workspace:write', 'agent:read', 'storage:own'],
    log() {},
    commands: { register: () => ({ dispose() {} }) },
    hooks: { on: () => ({ dispose() {} }) },
    events: {
      on(event: string, handler: (payload: unknown) => void) {
        const list = eventHandlers.get(event) ?? []
        list.push(handler)
        eventHandlers.set(event, list)
        return { dispose() {} }
      }
    },
    panels: {
      handle(
        name: string,
        handler: (
          input: unknown,
          ctx: { panel: { id: string; surface: 'panel'; contributionId: string }; signal: AbortSignal }
        ) => unknown
      ) {
        rpcHandlers.set(name, handler)
        return { dispose() {} }
      },
      post(event: string, payload: unknown) {
        posts.push({ event, payload })
      }
    },
    storage: {
      async get(key: string) {
        return (storageMap.get(key) ?? null) as never
      },
      async set(key: string, value: unknown) {
        storageMap.set(key, value)
      },
      async delete(key: string) {
        storageMap.delete(key)
      },
      async keys() {
        return [...storageMap.keys()]
      },
      onDidChange() {
        return { dispose() {} }
      }
    },
    settings: {
      async get() {
        return {}
      },
      async set() {},
      onDidChange() {
        return { dispose() {} }
      }
    },
    secrets: {
      async get() {
        return null
      },
      async set() {},
      async delete() {}
    },
    host: {
      has(method: string) {
        return ['workspace.list', 'workspace.open', 'agents.list', 'terminal.focus'].includes(method)
      },
      async call(method: string, params?: unknown) {
        hostCalls.push({ method, params })
        if (method === 'workspace.list') {
          return { workspaces, truncated: false, statusTruncated: false }
        }
        if (method === 'agents.list') {
          return { agents: [] }
        }
        if (method === 'workspace.open') {
          return { opened: true }
        }
        return {}
      }
    }
  } as unknown as OrcaWorkerApi

  return {
    orca,
    storageMap,
    posts,
    hostCalls,
    setWorkspaces(next: Array<Record<string, unknown>>) {
      workspaces = next
    },
    emit<K extends PluginEventName>(event: K, payload: PluginEvents[K]) {
      for (const h of eventHandlers.get(event) ?? []) {
        h(payload)
      }
    },
    async request<T = unknown>(name: string, input: unknown, panelId = 'p-1'): Promise<T> {
      const handler = rpcHandlers.get(name)
      assert.ok(handler, `Missing RPC handler ${name}`)
      const ctrl = new AbortController()
      return (await handler(input, {
        panel: { id: panelId, surface: 'panel', contributionId: 'fleet' },
        signal: ctrl.signal
      })) as T
    }
  }
}

function createTempBotsDir(botNames: string[]): { root: string; pathsByName: Record<string, string> } {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'orca-fleet-rc-')))
  const pathsByName: Record<string, string> = {}
  for (const name of botNames) {
    const dirName = name.toLowerCase().replace(/[^a-z0-9]+/g, '-')
    const dir = path.join(root, dirName)
    fs.mkdirSync(dir, { recursive: true })
    fs.writeFileSync(
      path.join(dir, 'bot.json'),
      JSON.stringify({ name, agent: 'antigravity' })
    )
    pathsByName[name] = dir
  }
  return { root, pathsByName }
}

const TEST_GROUPS: FleetGroup[] = [
  { id: 'grp-sipx', name: 'SIPX 專案線', order: 0, isCustom: false },
  { id: 'grp-project', name: '專案維護', order: 1, isCustom: false },
  { id: 'grp-uncategorized', name: '未分類', order: 99, isCustom: false, isSystemDefault: true }
]

function makeBot(id: string, name: string, state: FleetBotNode['state'], hasWorker = false): FleetBotNode {
  return {
    id,
    dirName: id,
    name,
    agent: 'antigravity',
    workspaceListId: `folder:${id}`,
    path: `/tmp/${id}`,
    avatarKey: null,
    avatarColor: null,
    groupId: 'grp-project',
    groupLocked: false,
    state,
    unread: state === 'just_finished',
    needsYouCount: state === 'needs_you' || state === 'running_needs_you' ? 1 : 0,
    needsYouItems:
      state === 'needs_you' || state === 'running_needs_you'
        ? [
            {
              uid: `ny-${id}`,
              number: 1,
              title: 'Approve spec',
              question: 'Ship?',
              chatId: 'chat-1',
              chatKind: 'home',
              prLink: null
            }
          ]
        : [],
    waitingCount: state === 'waiting' ? 1 : 0,
    plannedCount: state === 'planned' ? 1 : 0,
    inProgressCount: state === 'running' ? 1 : 0,
    waitingLabel: null,
    peerEdges: [],
    runningWorkerCount: hasWorker ? 1 : 0,
    workers: hasWorker
      ? [
          {
            id: `wk-${id}`,
            workspaceListId: `wt-${id}`,
            worktreeId: `wt-${id}`,
            path: `/tmp/wk-${id}`,
            name: 'feat-receipt',
            repo: 'orca-bot-fleet',
            branch: 'feat/receipt',
            agent: 'antigravity',
            state: 'working',
            taskTitle: 'Implement dock pill',
            terminalId: null,
            dispatchId: 'ctx_abc',
            taskId: 'task_abc',
            prLink: null,
            lastActivityAt: 10_000
          }
        ]
      : [],
    lastActivityAt: 10_000,
    justFinishedAt: state === 'just_finished' ? 10_000 : null,
    specialty: 'Plugin engineer'
  }
}

describe('completed receipt dock: pure store, lifecycle, anti-false-positive, layout, themes & i18n', () => {
  it('sanitizes markdown and strips raw session/dispatch/item/UUID IDs while capping at <= 120 chars', () => {
    const raw =
      '**結論**：已完成 `orca_session_id:a6aa8288-9644-4392-a5ff-95efb701685f` (ctx_ec241af8694e, task_070b6b82509b, item_abc12345) 的 [PR #42](https://example.com/pull/42) 驗證，' +
      '並確認所有單元測試、跨視窗已讀同步、四套主題對比度與 340px 窄側欄版面零重疊檢查均已全部通過，接下來將送交設計師進行量化走查與最終審查確認流程，確保整體互動體驗與效能表現完全達標無誤。'
    const clean = sanitizeCompletionSummary(raw)
    assert.ok(Array.from(clean).length <= MAX_COMPLETION_SUMMARY_CHARS)
    assert.equal(clean.includes('orca_session_id'), false)
    assert.equal(clean.includes('a6aa8288-9644-4392-a5ff-95efb701685f'), false)
    assert.equal(clean.includes('ctx_ec241af8694e'), false)
    assert.equal(clean.includes('task_070b6b82509b'), false)
    assert.equal(clean.includes('item_abc12345'), false)
    assert.equal(clean.includes('**'), false)
    assert.ok(clean.includes('PR #42'))
    assert.ok(clean.endsWith('…'))

    // Pure machine-ID string yields empty string (UI uses localized fallback)
    assert.equal(sanitizeCompletionSummary('orca_session_id:a6aa8288-9644-4392-a5ff-95efb701685f ctx_12345'), '')
  })

  it('parses worktree ps Home session activity and sanitizes lastAssistantMessage with zero extra CLI calls', () => {
    const parsed = parseWorktreePsPayload({
      ok: true,
      result: {
        worktrees: [
          {
            worktreeId: 'folder:bot-a',
            path: '/tmp/bots/bot-a',
            displayName: 'Alpha Bot',
            bot: 'Alpha Bot',
            botHome: true,
            status: 'inactive',
            unread: true,
            isActive: false,
            lastActivityAt: 1_000_000,
            linkedPR: { number: 88, url: 'https://github.com/org/repo/pull/88' },
            agents: [
              {
                state: 'done',
                agentType: 'antigravity',
                orcaSessionId: '11111111-2222-3333-4444-555555555555',
                updatedAt: 1_000_500,
                mainAgent: { state: 'done', outcome: 'success' },
                lastAssistantMessage: '**Done** shipped fix for ctx_secret12345!',
                activity: {
                  status: 'done',
                  unread: true,
                  title: 'Home',
                  sortAt: 1_000_500
                }
              }
            ]
          }
        ]
      }
    })
    assert.equal(parsed.length, 1)
    assert.equal(parsed[0].unread, true)
    assert.equal(parsed[0].isActive, false)
    assert.deepEqual(parsed[0].prLink, { label: 'PR #88', url: 'https://github.com/org/repo/pull/88' })
    assert.equal(parsed[0].agents[0].activity?.title, 'Home')
    assert.equal(parsed[0].agents[0].activity?.unread, true)
    assert.equal(parsed[0].agents[0].lastAssistantMessage, 'Done shipped fix for !')
  })

  it('enforces capacity cap of 20 (evicting oldest READ first, then oldest UNREAD) and coalesces same-Bot items', () => {
    const baseNow = 10_000_000
    let store: FleetRecentCompletionsStoreV1 = { version: 1, items: [], dismissedAtByBotId: {} }

    // Add 18 unread items + 5 read items (total 23 -> must evict 3 oldest READ items!)
    for (let i = 0; i < 18; i += 1) {
      store = upsertRecentCompletion(
        store,
        {
          botId: `bot-u-${i}`,
          botName: `Unread ${i}`,
          groupId: 'grp-project',
          completedAt: baseNow - (30 - i) * 1000,
          summary: `Unread summary ${i}`,
          chatId: null,
          prLink: null,
          branch: null,
          outcome: 'success',
          source: 'event'
        },
        baseNow
      ).store
    }
    for (let i = 0; i < 5; i += 1) {
      store.items.push({
        id: `rc-read-${i}`,
        botId: `bot-r-${i}`,
        botName: `Read ${i}`,
        groupId: 'grp-project',
        completedAt: baseNow - (100 - i) * 1000,
        summary: `Read summary ${i}`,
        chatId: null,
        prLink: null,
        branch: null,
        outcome: 'success',
        readAt: baseNow - (50 - i) * 1000
      })
    }

    const bounded = pruneAndBoundCompletionsStore(store, baseNow)
    assert.equal(bounded.items.length, MAX_RECENT_COMPLETIONS)
    // All 18 unread items must survive; only the 3 oldest read items (0, 1, 2) evicted
    const unreadRemaining = bounded.items.filter((i) => i.readAt === null)
    const readRemaining = bounded.items.filter((i) => i.readAt !== null)
    assert.equal(unreadRemaining.length, 18)
    assert.deepEqual(
      readRemaining.map((i) => i.id).sort(),
      ['rc-read-3', 'rc-read-4']
    )

    // Now test 22 unread items (0 read) -> oldest 2 unread evicted
    let allUnread: FleetRecentCompletionsStoreV1 = { version: 1, items: [], dismissedAtByBotId: {} }
    for (let i = 0; i < 22; i += 1) {
      allUnread = upsertRecentCompletion(
        allUnread,
        {
          botId: `bot-${i}`,
          botName: `Bot ${i}`,
          groupId: 'grp-project',
          completedAt: baseNow - (22 - i) * 1000,
          summary: `Task ${i}`,
          chatId: null,
          prLink: null,
          branch: null,
          outcome: 'success',
          source: 'event'
        },
        baseNow
      ).store
    }
    assert.equal(allUnread.items.length, MAX_RECENT_COMPLETIONS)
    assert.equal(allUnread.items.some((i) => i.botId === 'bot-0'), false)
    assert.equal(allUnread.items.some((i) => i.botId === 'bot-1'), false)
    assert.equal(allUnread.items.some((i) => i.botId === 'bot-21'), true)

    // Test Bot-level Coalescing (+k) & unread-first ordering
    const items: FleetRecentCompletion[] = [
      {
        id: 'r1',
        botId: 'bot-a',
        botName: 'Alpha',
        groupId: 'grp-project',
        completedAt: baseNow - 5000,
        summary: 'Alpha latest',
        chatId: null,
        prLink: null,
        branch: null,
        outcome: 'success',
        readAt: null
      },
      {
        id: 'r2',
        botId: 'bot-a',
        botName: 'Alpha',
        groupId: 'grp-project',
        completedAt: baseNow - 20_000,
        summary: 'Alpha older',
        chatId: null,
        prLink: null,
        branch: null,
        outcome: 'success',
        readAt: baseNow - 10_000
      },
      {
        id: 'r3',
        botId: 'bot-b',
        botName: 'Beta',
        groupId: 'grp-project',
        completedAt: baseNow - 1000,
        summary: 'Beta already read',
        chatId: null,
        prLink: null,
        branch: null,
        outcome: 'success',
        readAt: baseNow - 500
      }
    ]
    const coalesced = coalesceCompletionsByBot(items)
    assert.equal(coalesced.length, 2)
    // Alpha (unread) comes strictly before Beta (read even though Beta is newer!)
    assert.equal(coalesced[0].botId, 'bot-a')
    assert.equal(coalesced[0].latest.id, 'r1')
    assert.equal(coalesced[0].older.length, 1)
    assert.equal(coalesced[0].older[0].id, 'r2')
    assert.equal(coalesced[1].botId, 'bot-b')
    assert.equal(coalesced[1].hasUnread, false)
  })

  it('handles 0-30s highlight exclusion, >30s settlement without unread loss, 2h read TTL, 24h unread TTL, and dismiss/clear non-resurrection', async () => {
    const { root, pathsByName } = createTempBotsDir(['Alpha Bot', 'Beta Bot'])
    let fakeNow = 20_000_000
    const fake = createFakeOrca({
      workspaces: [
        {
          id: 'folder:alpha',
          kind: 'folder',
          name: 'Alpha Bot',
          path: pathsByName['Alpha Bot'],
          branch: null,
          hostId: 'local',
          status: { state: 'inactive', unread: false, terminalCount: 0, lastActivityAt: fakeNow - 60_000 }
        },
        {
          id: 'folder:beta',
          kind: 'folder',
          name: 'Beta Bot',
          path: pathsByName['Beta Bot'],
          branch: null,
          hostId: 'local',
          status: { state: 'inactive', unread: false, terminalCount: 0, lastActivityAt: fakeNow - 60_000 }
        }
      ]
    })

    const engine = new FleetEngine(fake.orca, {
      botsRoot: root,
      enableWatchers: false,
      now: () => fakeNow,
      justFinishedTtlMs: 30,
      patchDebounceMs: 5,
      cliExecFn: async (args) => {
        if (args[0] === 'worktree') return { ok: true, result: { worktrees: [] } }
        if (args[0] === 'orchestration') return { ok: true, result: { workers: [], messages: [] } }
        if (args[0] === 'bot' && args[1] === 'chats' && args[2] === 'open') return { ok: true }
        return { ok: true, result: { items: [] } }
      }
    })

    try {
      await engine.start()
      await fake.request('fleet.connect', { visible: true }, 'p-1')

      // 1. Alpha transitions working -> done via Layer 0
      fakeNow += 1000
      fake.emit('agent.status.changed', {
        workspaceId: 'folder:alpha',
        workspaceListId: 'folder:alpha',
        paneKey: 'pane-a',
        sessionId: 'sess-alpha-1',
        state: 'working',
        receivedAt: fakeNow
      })
      fakeNow += 2000
      fake.emit('agent.status.changed', {
        workspaceId: 'folder:alpha',
        workspaceListId: 'folder:alpha',
        paneKey: 'pane-a',
        sessionId: 'sess-alpha-1',
        state: 'done',
        receivedAt: fakeNow
      })

      // During 0-30s highlight: Alpha is just_finished in Tier 3, so settled dock count MUST exclude Alpha!
      const snapDuringHighlight = engine.buildSnapshot()
      const alphaDuring = snapDuringHighlight.bots.find((b) => b.name === 'Alpha Bot')!
      assert.equal(alphaDuring.state, 'just_finished')
      assert.equal((snapDuringHighlight.recentCompletions ?? []).length, 1)
      assert.equal(
        filterSettledCompletions(snapDuringHighlight.recentCompletions ?? [], snapDuringHighlight.bots).length,
        0,
        'In-highlight (0-30s) completion must NOT also appear in Bottom Dock Pill'
      )

      // 2. After >30s TTL: Tier 3 highlight retires to idle, completion settles into Bottom Dock STILL UNREAD!
      fakeNow += 60_000
      await new Promise((r) => setTimeout(r, 50))
      const snapAfterHighlight = engine.buildSnapshot()
      const alphaAfter = snapAfterHighlight.bots.find((b) => b.name === 'Alpha Bot')!
      assert.equal(alphaAfter.state, 'idle')
      const settled = filterSettledCompletions(
        snapAfterHighlight.recentCompletions ?? [],
        snapAfterHighlight.bots
      )
      assert.equal(settled.length, 1)
      assert.equal(settled[0].readAt, null, 'Settled completion must preserve unread state after 30s expiry')

      // 3. Cross-window workspace.changed marks Alpha read (enters 2h cool-gray retention, NOT deleted immediately)
      fakeNow += 5_000
      fake.emit('workspace.changed', {
        context: { workspaceId: 'folder:alpha' }
      } as unknown as PluginEvents['workspace.changed'])
      const afterRead = engine.getRecentCompletions()
      assert.equal(afterRead.length, 1)
      assert.equal(afterRead[0].readAt, fakeNow)

      // 1h59m later: STILL retained in cool-gray read state
      fakeNow += RECENT_COMPLETION_READ_TTL_MS - 60_000
      assert.equal(engine.getRecentCompletions().length, 1)

      // 2h01m after readAt: silently expired!
      fakeNow += 120_000
      assert.equal(engine.getRecentCompletions().length, 0)

      // 4. Test 24h unread TTL & manual dismiss non-resurrection against worktree ps re-sync
      const betaDoneAt = fakeNow - 10_000
      const betaPsEntry = parseWorktreePsPayload({
        ok: true,
        result: {
          worktrees: [
            {
              worktreeId: 'folder:beta',
              path: pathsByName['Beta Bot'],
              displayName: 'Beta Bot',
              bot: 'Beta Bot',
              botHome: true,
              status: 'inactive',
              unread: true,
              isActive: false,
              lastActivityAt: betaDoneAt,
              agents: [
                {
                  state: 'done',
                  orcaSessionId: 'sess-beta-home',
                  updatedAt: betaDoneAt,
                  mainAgent: { state: 'done', outcome: 'success' },
                  lastAssistantMessage: 'Finished migrating API schema',
                  activity: { status: 'done', unread: true, title: 'Home', sortAt: betaDoneAt }
                }
              ]
            }
          ]
        }
      })
      engine.applyWorktreePsSnapshot(betaPsEntry, [], fakeNow)
      const betaList = engine.getRecentCompletions()
      assert.equal(betaList.length, 1)
      assert.equal(betaList[0].summary, 'Finished migrating API schema')
      assert.equal(betaList[0].readAt, null)

      // Dismiss Beta's completion -> immediately gone AND does NOT resurrect when same worktree ps syncs again!
      await fake.request('fleet.dismissCompletion', { id: betaList[0].id })
      assert.equal(engine.getRecentCompletions().length, 0)
      engine.applyWorktreePsSnapshot(betaPsEntry, [], fakeNow + 1000)
      assert.equal(
        engine.getRecentCompletions().length,
        0,
        'Dismissed completion must NEVER resurrect on subsequent worktree ps sync'
      )

      // Verify persisted storage contains dismissedAtByBotId under storage:own key
      const persisted = fake.storageMap.get(RECENT_COMPLETIONS_STORAGE_KEY) as FleetRecentCompletionsStoreV1
      assert.ok(persisted && persisted.version === 1)
      assert.ok(persisted.dismissedAtByBotId[betaList[0].botId] >= betaDoneAt)

      // A genuinely NEWER completion (completedAt > dismissedAt) DOES appear, and expires after 24h unread TTL
      const betaNewerAt = betaDoneAt + 30_000
      const betaNewerPs = parseWorktreePsPayload({
        ok: true,
        result: {
          worktrees: [
            {
              worktreeId: 'folder:beta',
              path: pathsByName['Beta Bot'],
              displayName: 'Beta Bot',
              bot: 'Beta Bot',
              botHome: true,
              status: 'inactive',
              unread: true,
              isActive: false,
              lastActivityAt: betaNewerAt,
              agents: [
                {
                  state: 'done',
                  orcaSessionId: 'sess-beta-home',
                  updatedAt: betaNewerAt,
                  mainAgent: { state: 'done', outcome: 'success' },
                  lastAssistantMessage: 'Completed second round',
                  activity: { status: 'done', unread: true, title: 'Home', sortAt: betaNewerAt }
                }
              ]
            }
          ]
        }
      })
      engine.applyWorktreePsSnapshot(betaNewerPs, [], fakeNow + 2000)
      assert.equal(engine.getRecentCompletions().length, 1)
      assert.equal(engine.getRecentCompletions()[0].summary, 'Completed second round')

      // Advance past 24h unread TTL -> automatically pruned
      fakeNow = betaNewerAt + RECENT_COMPLETION_UNREAD_TTL_MS + 1000
      assert.equal(engine.getRecentCompletions().length, 0)
    } finally {
      engine.dispose()
      fs.rmSync(root, { recursive: true, force: true })
    }
  })

  it('catches offline/reconnect completions with 0 background CLI calls while hidden and blocks cross-bot Side Chats & working bots', async () => {
    const { root, pathsByName } = createTempBotsDir([
      'Owner Done Bot',
      'SideChat Only Bot',
      'Still Working Bot'
    ])
    let fakeNow = 50_000_000
    let isHidden = true
    let cliCallsWhileHidden = 0
    let botItemDoneCalls = 0
    const openedChats: string[] = []

    const fake = createFakeOrca({
      workspaces: [
        {
          id: 'folder:owner-done',
          kind: 'folder',
          name: 'Owner Done Bot',
          path: pathsByName['Owner Done Bot'],
          branch: null,
          hostId: 'local',
          status: { state: 'done', unread: true, terminalCount: 0, lastActivityAt: fakeNow - 60_000 }
        },
        {
          id: 'folder:sidechat',
          kind: 'folder',
          name: 'SideChat Only Bot',
          path: pathsByName['SideChat Only Bot'],
          branch: null,
          hostId: 'local',
          status: { state: 'inactive', unread: false, terminalCount: 0, lastActivityAt: fakeNow - 60_000 }
        },
        {
          id: 'folder:working',
          kind: 'folder',
          name: 'Still Working Bot',
          path: pathsByName['Still Working Bot'],
          branch: null,
          hostId: 'local',
          status: { state: 'working', unread: true, terminalCount: 0, lastActivityAt: fakeNow - 10_000 }
        }
      ]
    })

    const engine = new FleetEngine(fake.orca, {
      botsRoot: root,
      enableWatchers: false,
      now: () => fakeNow,
      patchDebounceMs: 5,
      cliExecFn: async (args) => {
        if (isHidden) cliCallsWhileHidden += 1
        if (args.includes('--status') && args.some((a) => a.includes('done'))) {
          botItemDoneCalls += 1
        }
        if (args[0] === 'worktree' && args[1] === 'ps') {
          return {
            ok: true,
            result: {
              worktrees: [
                // Positive case: owner-facing Home completion (wt.unread === true, Home done)
                {
                  worktreeId: 'folder:owner-done',
                  path: pathsByName['Owner Done Bot'],
                  displayName: 'Owner Done Bot',
                  bot: 'Owner Done Bot',
                  botHome: true,
                  status: 'inactive',
                  unread: true,
                  isActive: false,
                  lastActivityAt: fakeNow - 60_000,
                  agents: [
                    {
                      state: 'done',
                      orcaSessionId: 'chat-owner-home-1',
                      updatedAt: fakeNow - 60_000,
                      mainAgent: { state: 'done', outcome: 'success' },
                      lastAssistantMessage: 'All 7 hotfixes analyzed and documented',
                      activity: { status: 'done', unread: true, title: 'Home', sortAt: fakeNow - 60_000 }
                    }
                  ]
                },
                // Negative guardrail #1: Pure cross-bot Side Chat (wt.unread === false, side chat activity.unread === true)
                {
                  worktreeId: 'folder:sidechat',
                  path: pathsByName['SideChat Only Bot'],
                  displayName: 'SideChat Only Bot',
                  bot: 'SideChat Only Bot',
                  botHome: true,
                  status: 'inactive',
                  unread: false,
                  isActive: false,
                  lastActivityAt: fakeNow - 30_000,
                  agents: [
                    {
                      state: 'done',
                      orcaSessionId: 'chat-side-home',
                      updatedAt: fakeNow - 86_400_000 * 3,
                      mainAgent: { state: 'done', outcome: 'success' },
                      activity: { status: 'done', unread: false, title: 'Home', sortAt: fakeNow - 86_400_000 * 3 }
                    },
                    {
                      state: 'done',
                      orcaSessionId: 'chat-cross-bot-1',
                      updatedAt: fakeNow - 30_000,
                      mainAgent: { state: 'done', outcome: 'success' },
                      lastAssistantMessage: 'Cross-bot peer reply',
                      activity: {
                        status: 'done',
                        unread: true,
                        title: 'orca pluginer: [orca-bot-fleet] review',
                        sortAt: fakeNow - 30_000
                      }
                    }
                  ]
                },
                // Negative guardrail #2: Currently working Bot (wt.unread === true, Home done, but side agent working)
                {
                  worktreeId: 'folder:working',
                  path: pathsByName['Still Working Bot'],
                  displayName: 'Still Working Bot',
                  bot: 'Still Working Bot',
                  botHome: true,
                  status: 'working',
                  unread: true,
                  isActive: false,
                  lastActivityAt: fakeNow - 5_000,
                  agents: [
                    {
                      state: 'done',
                      orcaSessionId: 'chat-wk-home',
                      updatedAt: fakeNow - 20_000,
                      mainAgent: { state: 'done', outcome: 'success' },
                      lastAssistantMessage: 'Earlier Home turn',
                      activity: { status: 'done', unread: true, title: 'Home', sortAt: fakeNow - 20_000 }
                    },
                    {
                      state: 'working',
                      orcaSessionId: 'chat-wk-active',
                      updatedAt: fakeNow - 2_000,
                      activity: { status: 'working', unread: true, title: 'Webhook task', sortAt: fakeNow - 2_000 }
                    }
                  ]
                }
              ]
            }
          }
        }
        if (args[0] === 'bot' && args[1] === 'chats' && args[2] === 'open') {
          openedChats.push(args[3] ?? '')
          return { ok: true }
        }
        if (args[0] === 'orchestration') return { ok: true, result: { workers: [], messages: [] } }
        return { ok: true, result: { items: [] } }
      }
    })

    try {
      await engine.start()
      // Panel is still hidden -> 0 CLI calls!
      await new Promise((r) => setTimeout(r, 40))
      assert.equal(cliCallsWhileHidden, 0, 'Strictly 0 CLI calls while panel is closed/hidden')

      // Panel connects -> discovers Owner Done Bot ONLY (blocks SideChat Only Bot and Still Working Bot!)
      isHidden = false
      const snap = await fake.request<FleetSnapshot>('fleet.connect', { visible: true }, 'p-1')
      const receipts = snap.recentCompletions ?? []
      assert.equal(receipts.length, 1, 'Exactly 1 owner-facing completed receipt expected')
      assert.equal(receipts[0].botName, 'Owner Done Bot')
      assert.equal(receipts[0].summary, 'All 7 hotfixes analyzed and documented')
      assert.equal(botItemDoneCalls, 0, 'Must NEVER poll bot item list --status done')

      // Clicking focusCompletion opens exact chat via `bot chats open --focus` and marks it read (2h retention)
      const focusRes = await fake.request<{ ok: boolean; method: string }>('fleet.focusCompletion', {
        id: receipts[0].id
      })
      assert.equal(focusRes.ok, true)
      assert.equal(focusRes.method, 'bot.chats.open')
      assert.deepEqual(openedChats, ['chat:chat-owner-home-1'])
      assert.notEqual(engine.getRecentCompletions()[0].readAt, null)

      // Host syncHostWorkspaces continuously syncs unread=false for another unread completion -> auto-marks read
      const syncedEngineStore = reconcileRecentCompletionsStore(
        {
          version: 1,
          items: [
            {
              id: 'rc-sync-test',
              botId: 'owner-done-bot',
              botName: 'Owner Done Bot',
              groupId: 'grp-project',
              completedAt: fakeNow - 5000,
              summary: 'Unread before host sync',
              chatId: null,
              prLink: null,
              branch: null,
              outcome: 'success',
              readAt: null
            }
          ],
          dismissedAtByBotId: {}
        },
        fakeNow
      )
      assert.equal(syncedEngineStore.items[0].readAt, null)
      fake.setWorkspaces([
        {
          id: 'folder:owner-done',
          kind: 'folder',
          name: 'Owner Done Bot',
          path: pathsByName['Owner Done Bot'],
          branch: null,
          hostId: 'local',
          status: { state: 'done', unread: false, terminalCount: 0, lastActivityAt: fakeNow }
        }
      ])
      // Push an unread receipt via clear+event, then syncHostWorkspaces with unread:false -> marks read
      await fake.request('fleet.clearCompletions', undefined)
      assert.equal(engine.getRecentCompletions().length, 0)
      fakeNow += 20_000
      fake.emit('agent.status.changed', {
        workspaceId: 'folder:owner-done',
        workspaceListId: 'folder:owner-done',
        paneKey: 'pane-od',
        state: 'working',
        receivedAt: fakeNow
      })
      fakeNow += 1_000
      fake.emit('agent.status.changed', {
        workspaceId: 'folder:owner-done',
        workspaceListId: 'folder:owner-done',
        paneKey: 'pane-od',
        state: 'done',
        receivedAt: fakeNow
      })
      assert.equal(engine.getRecentCompletions()[0].readAt, null)
      // Advance past 10s fast-event guard and run syncHostWorkspaces with unread: false
      fakeNow += 15_000
      await engine.syncHostWorkspaces()
      assert.notEqual(
        engine.getRecentCompletions()[0].readAt,
        null,
        'syncHostWorkspaces must continuously sync Host unread=false to mark receipts read'
      )
    } finally {
      engine.dispose()
      fs.rmSync(root, { recursive: true, force: true })
    }
  })

  it('enforces layout geometry invariants: 0 items -> bottomDockReserve=0, activeBots=0 -> merged Standby, 340px zero overlap', () => {
    const activeBots = [
      makeBot('b1', 'Bot One', 'needs_you', true),
      makeBot('b2', 'Bot Two', 'running', true),
      makeBot('b3', 'Bot Three', 'waiting', false)
    ]

    // 1. 0 settled completions -> bottomDockReserve === 0 and bottomDockRect === null
    const layoutZero = computeTopologyLayout({
      width: 340,
      height: 520,
      lens: 'overview',
      selectedGroupId: null,
      groups: TEST_GROUPS,
      bots: activeBots,
      activePage: 0,
      idlePage: 0,
      filterNeedsYouOnly: false,
      organizeMode: false,
      showAutoBanner: false,
      settledCompletionCount: 0
    })
    assert.equal(layoutZero.bottomDockReserve, 0)
    assert.equal(layoutZero.bottomDockRect, null)

    // 2. With settled completions at 340px -> bottomDockReserve === 36, ZERO overlap with Tier 3 & Tier 4 leaves!
    for (const h of [380, 460, 540, 640]) {
      const layoutWithDock = computeTopologyLayout({
        width: 340,
        height: h,
        lens: 'overview',
        selectedGroupId: null,
        groups: TEST_GROUPS,
        bots: activeBots,
        activePage: 0,
        idlePage: 0,
        filterNeedsYouOnly: false,
        organizeMode: false,
        showAutoBanner: false,
        settledCompletionCount: 3
      })
      assert.equal(layoutWithDock.bottomDockReserve, BOTTOM_DOCK_RESERVE_PX)
      assert.ok(layoutWithDock.bottomDockRect, `Expected bottomDockRect at 340x${h}`)
      const dock = layoutWithDock.bottomDockRect!
      assert.equal(dock.h, 30)
      assert.equal(dock.y + dock.h, h, `Zone 3 Dock must pin flush to viewport bottom at 340x${h}`)

      for (const b of layoutWithDock.activeBots) {
        assert.ok(
          b.rect.y + b.rect.h <= layoutWithDock.canvasHeight,
          `Tier 3 bot ${b.bot.id} overflows Zone 2A stage above Zone 3 dock at 340x${h}`
        )
      }
      for (const leaf of layoutWithDock.leafNodes) {
        assert.ok(
          leaf.rect.y + leaf.rect.h <= layoutWithDock.canvasHeight,
          `Tier 4 leaf ${leaf.id} overflows Zone 2A stage above Zone 3 dock at 340x${h}`
        )
      }
    }

    // 3. Item 952 Zone 2B + Zone 3: activeBots === 0 promotes Standby Shelf to expanded-hero & keeps Zone 3 dock pinned at bottom
    const idleBots = [makeBot('i1', 'Idle One', 'idle'), makeBot('i2', 'Idle Two', 'idle')]
    const layoutStandby = computeTopologyLayout({
      width: 340,
      height: 520,
      lens: 'overview',
      selectedGroupId: null,
      groups: TEST_GROUPS,
      bots: idleBots,
      activePage: 0,
      idlePage: 0,
      filterNeedsYouOnly: false,
      organizeMode: false,
      showAutoBanner: false,
      settledCompletionCount: 2
    })
    assert.equal(layoutStandby.activeBots.length, 0)
    assert.equal(layoutStandby.standbyCapsuleRect, null, 'Floating mid-air standbyCapsuleRect must be removed when idle bots exist')
    assert.equal(layoutStandby.standbyShelf.mode, 'expanded-hero', '0 active bots must promote Standby Shelf to expanded-hero')
    assert.equal(layoutStandby.bottomDockReserve, BOTTOM_DOCK_RESERVE_PX, 'Zone 3 Receipt Dock must stay anchored when activeBots === 0')
    assert.ok(layoutStandby.bottomDockRect, 'Zone 3 Receipt Dock must remain visible at bottom when activeBots === 0')
    assert.equal(layoutStandby.bottomDockRect!.y + layoutStandby.bottomDockRect!.h, 520, 'Zone 3 Receipt Dock must pin to viewport bottom')
  })

  it('places recent_completed strictly after needs_you -> working -> waiting -> collab on 3D back card', () => {
    const bot = makeBot('b-detail', 'Detail Bot', 'idle')
    const baseDetail: FleetBotDetail = {
      ok: true,
      botId: bot.id,
      name: bot.name,
      roleSummary: 'Engineer',
      state: 'idle',
      waitingLabel: null,
      inProgressItems: [],
      waitingItems: [],
      needsYouItems: [],
      plannedItems: [],
      peerEdges: [],
      recentCompletions: [
        {
          id: 'rc-1',
          botId: bot.id,
          botName: bot.name,
          groupId: bot.groupId,
          completedAt: 100_000,
          summary: 'Finished audit',
          chatId: 'chat-1',
          prLink: null,
          branch: null,
          outcome: 'success',
          readAt: null
        }
      ],
      generatedAt: 105_000
    }

    // Idle bot with recentCompletions replaces empty standby with recent_completed section
    const idlePlan = computeDetailSectionPlan(baseDetail, bot)
    assert.equal(idlePlan.isEmptyStandby, false)
    assert.deepEqual(idlePlan.sections, ['recent_completed'])

    // Active bot with all sections keeps recent_completed strictly last
    const activeBot = makeBot('b-active', 'Active Bot', 'running_needs_you', true)
    const fullDetail: FleetBotDetail = {
      ...baseDetail,
      botId: activeBot.id,
      state: 'running_needs_you',
      needsYouItems: activeBot.needsYouItems,
      waitingItems: [
        {
          uid: 'w1',
          number: 2,
          title: 'Wait peer',
          waitText: 'waiting',
          waitAt: 99_000,
          chatId: null,
          prLink: null,
          targetPeerBotId: null,
          targetPeerBotName: null,
          targetPeerState: null
        }
      ],
      peerEdges: [
        {
          peerBotId: 'peer-1',
          peerBotName: 'Peer',
          direction: 'outbound',
          kind: 'pending',
          targetChatId: null,
          topicShort: 'review'
        }
      ],
      plannedItems: [{ uid: 'p1', number: 3, title: 'Next step', question: null, chatId: null, prLink: null }]
    }
    const fullPlan = computeDetailSectionPlan(fullDetail, activeBot)
    assert.deepEqual(fullPlan.sections, [
      'needs_you',
      'working',
      'waiting',
      'collab',
      'planned',
      'recent_completed'
    ])
  })

  it('verifies 11-locale receipt keys, 4-theme CSS tokens, and zero new plugin permissions/settings', () => {
    const receiptKeys = [
      'receiptFallbackSummary',
      'receiptDockNarrowUnread',
      'receiptDockNarrowRead',
      'receiptDockWideLeadSingle',
      'receiptDockWideLeadMulti',
      'receiptDockLatestPrefix',
      'receiptDockViewLabel',
      'receiptDockAriaLabel',
      'receiptStandbyMergedUnread',
      'receiptStandbyMergedRead',
      'receiptTrayTitle',
      'receiptTrayAriaLabel',
      'receiptMarkAllRead',
      'receiptClearAllAriaLabel',
      'receiptSectionUnread',
      'receiptSectionRead',
      'receiptDetailTooltip',
      'receiptDismissAriaLabel',
      'receiptExpandMoreTooltip',
      'receiptCollapseMoreTooltip',
      'receiptNewBadge',
      'detailSectionRecentCompleted',
      'idleUnreadDotTooltip'
    ] as const

    for (const locale of SUPPORTED_LOCALES) {
      const bundle = MESSAGES[locale] as unknown as Record<string, unknown>
      for (const k of receiptKeys) {
        assert.ok(k in bundle, `Missing key ${k} in locale ${locale}`)
      }
    }

    const css = fs.readFileSync(path.join(process.cwd(), 'src/panel/styles.css'), 'utf8')
    // Follow Dark/Light, Liquid Glass, Terminal, CVD AAA tokens & rules present
    assert.ok(css.includes('--bf-receipt-unread-border'))
    assert.ok(css.includes('html[data-bf-theme="glass-light"] .bf-receipt-tray'))
    assert.ok(css.includes('html[data-bf-theme="glass-dark"] .bf-receipt-tray'))
    assert.ok(css.includes('html[data-bf-theme="terminal"] .bf-receipt-dock'))
    assert.ok(css.includes('html[data-bf-theme="cvd"] .bf-receipt-dock.is-unread'))
    assert.ok(css.includes('3px double #4be3b5'))
    assert.ok(css.includes('1.5px solid #8b9bb4'))
    assert.ok(css.includes('2.5px solid #ffd60a'))
    assert.ok(css.includes('--bf-receipt-dot-read: #64748b'))
    assert.ok(css.includes('.bf-idle-unread-dot'))
    assert.ok(css.includes('overscroll-behavior: contain'))

    // Manifest red lines: 0 new permissions, 0 new settings
    const manifest = JSON.parse(
      fs.readFileSync(path.join(process.cwd(), 'orca-plugin.json'), 'utf8')
    ) as { capabilities: Array<{ kind: string }>; contributes: Record<string, unknown> }
    assert.deepEqual(
      manifest.capabilities.map((c) => c.kind),
      ['workspace:read', 'workspace:write', 'agent:read', 'storage:own']
    )
    assert.equal('settings' in manifest.contributes, false)
  })

  it('supports markCompletionRead, markAllCompletionsRead, dismissCompletion, and clearAllCompletions store helpers deterministically', () => {
    const now = 5_000_000
    let store: FleetRecentCompletionsStoreV1 = { version: 1, items: [], dismissedAtByBotId: {} }
    store = upsertRecentCompletion(
      store,
      {
        botId: 'b1',
        botName: 'B1',
        groupId: 'grp-project',
        completedAt: now - 10_000,
        summary: 'One',
        chatId: null,
        prLink: null,
        branch: null,
        outcome: 'success',
        source: 'event'
      },
      now
    ).store
    store = upsertRecentCompletion(
      store,
      {
        botId: 'b2',
        botName: 'B2',
        groupId: 'grp-project',
        completedAt: now - 5_000,
        summary: 'Two',
        chatId: null,
        prLink: null,
        branch: null,
        outcome: 'success',
        source: 'event'
      },
      now
    ).store

    const r1 = markCompletionReadInStore(store, { botId: 'b1' }, now)
    assert.equal(r1.changed, true)
    assert.equal(r1.store.items.find((i) => i.botId === 'b1')!.readAt, now)
    assert.equal(r1.store.items.find((i) => i.botId === 'b2')!.readAt, null)

    const rAll = markAllCompletionsReadInStore(r1.store, now + 500)
    assert.equal(rAll.changed, true)
    // b1 keeps original readAt (countdown not artificially extended!), b2 gets now + 500
    assert.equal(rAll.store.items.find((i) => i.botId === 'b1')!.readAt, now)
    assert.equal(rAll.store.items.find((i) => i.botId === 'b2')!.readAt, now + 500)

    const dismissed = dismissCompletionInStore(rAll.store, rAll.store.items[0].id, now + 1000)
    assert.equal(dismissed.changed, true)
    assert.equal(dismissed.store.items.length, 1)

    // Dismissing ONLY the newest completion of a Bot with 2 items must preserve its older item while blocking resurrection
    let multiStore: FleetRecentCompletionsStoreV1 = { version: 1, items: [], dismissedAtByBotId: {} }
    multiStore = upsertRecentCompletion(
      multiStore,
      {
        botId: 'b-multi',
        botName: 'Multi',
        groupId: 'grp-project',
        completedAt: now - 30_000,
        summary: 'Older run',
        chatId: null,
        prLink: null,
        branch: null,
        outcome: 'success',
        source: 'event'
      },
      now
    ).store
    multiStore = upsertRecentCompletion(
      multiStore,
      {
        botId: 'b-multi',
        botName: 'Multi',
        groupId: 'grp-project',
        completedAt: now - 5_000,
        summary: 'Newer run',
        chatId: null,
        prLink: null,
        branch: null,
        outcome: 'success',
        source: 'event'
      },
      now
    ).store
    assert.equal(multiStore.items.length, 2)
    const afterSingleDismiss = dismissCompletionInStore(multiStore, multiStore.items[0].id, now + 100)
    assert.equal(afterSingleDismiss.store.items.length, 1, 'Older item of same Bot must survive dismissing newer item')
    assert.equal(afterSingleDismiss.store.items[0].summary, 'Older run')
    // Re-syncing the dismissed newer timestamp must NOT resurrect it
    const afterResync = upsertRecentCompletion(
      afterSingleDismiss.store,
      {
        botId: 'b-multi',
        botName: 'Multi',
        groupId: 'grp-project',
        completedAt: now - 5_000,
        summary: 'Newer run',
        chatId: null,
        prLink: null,
        branch: null,
        outcome: 'success',
        source: 'worktree_ps'
      },
      now + 200
    )
    assert.equal(afterResync.changed, false)
    assert.equal(afterResync.store.items.length, 1)

    const cleared = clearAllCompletionsInStore(dismissed.store, now + 2000)
    assert.equal(cleared.changed, true)
    assert.equal(cleared.store.items.length, 0)
  })

  it('preserves worker-origin unread receipts across Host/worktree unread=false sync and cold restart until explicitly viewed', async () => {
    const { root, pathsByName } = createTempBotsDir(['Lead Bot'])
    const workerPath = path.join(root, 'wk-feat-1')
    let fakeNow = 70_000_000

    const fake = createFakeOrca({
      workspaces: [
        {
          id: 'folder:lead',
          kind: 'folder',
          name: 'Lead Bot',
          path: pathsByName['Lead Bot'],
          branch: null,
          hostId: 'local',
          status: { state: 'inactive', unread: false, terminalCount: 0, lastActivityAt: fakeNow - 60_000 }
        },
        {
          id: 'wt:feat-1',
          kind: 'worktree',
          name: 'wk-feat-1',
          path: workerPath,
          branch: 'feat/receipt',
          hostId: 'local',
          status: { state: 'working', unread: false, terminalCount: 0, lastActivityAt: fakeNow - 5_000 }
        }
      ]
    })

    const makeEngine = () =>
      new FleetEngine(fake.orca, {
        botsRoot: root,
        enableWatchers: false,
        now: () => fakeNow,
        justFinishedTtlMs: 30_000,
        patchDebounceMs: 5,
        cliExecFn: async (args) => {
          if (args[0] === 'worktree') return { ok: true, result: { worktrees: [] } }
          if (args[0] === 'orchestration') return { ok: true, result: { workers: [], messages: [] } }
          return { ok: true, result: { items: [] } }
        }
      })

    const engine = makeEngine()
    try {
      await engine.start()
      await fake.request('fleet.connect', { visible: true }, 'p-1')

      // Seed active child worker belonging to Lead Bot
      engine.applyWorktreePsSnapshot(
        parseWorktreePsPayload({
          ok: true,
          result: {
            worktrees: [
              {
                worktreeId: 'wt:feat-1',
                path: workerPath,
                displayName: 'wk-feat-1',
                repo: 'orca-bot-fleet',
                branch: 'feat/receipt',
                bot: 'Lead Bot',
                botHome: false,
                status: 'working',
                unread: false,
                lastActivityAt: fakeNow,
                agents: [
                  {
                    state: 'working',
                    agentType: 'antigravity',
                    taskTitle: 'Implement worker receipt fix',
                    updatedAt: fakeNow
                  }
                ]
              }
            ]
          }
        }),
        [],
        fakeNow
      )

      // Child worker finishes -> records unread worker-origin receipt
      fakeNow += 2_000
      fake.emit('agent.status.changed', {
        workspaceId: 'wt:feat-1',
        workspaceListId: 'wt:feat-1',
        paneKey: 'pane-wk',
        state: 'done',
        receivedAt: fakeNow
      })
      const afterDone = engine.getRecentCompletions()
      assert.equal(afterDone.length, 1)
      assert.equal(afterDone[0].origin, 'worker')
      assert.equal(afterDone[0].readAt, null)

      // Host syncHostWorkspaces with Bot Home unread=false MUST NOT mark worker-origin receipt read!
      fakeNow += 20_000
      await engine.syncHostWorkspaces()
      assert.equal(
        engine.getRecentCompletions()[0].readAt,
        null,
        'Host workspace.list unread=false must not mark worker-origin receipt read'
      )

      // worktree ps with Bot Home unread=false & isActive=false MUST NOT mark worker-origin receipt read!
      engine.applyWorktreePsSnapshot(
        parseWorktreePsPayload({
          ok: true,
          result: {
            worktrees: [
              {
                worktreeId: 'folder:lead',
                path: pathsByName['Lead Bot'],
                displayName: 'Lead Bot',
                bot: 'Lead Bot',
                botHome: true,
                status: 'inactive',
                unread: false,
                isActive: false,
                lastActivityAt: fakeNow - 60_000,
                agents: []
              }
            ]
          }
        }),
        [],
        fakeNow
      )
      assert.equal(
        engine.getRecentCompletions()[0].readAt,
        null,
        'worktree ps unread=false (inactive) must not mark worker-origin receipt read'
      )

      // Flush persisted storage and simulate plugin cold restart -> worker receipt MUST stay unread!
      await new Promise((r) => setTimeout(r, 300))
      engine.dispose()

      const restarted = makeEngine()
      try {
        await restarted.start()
        const afterRestart = restarted.getRecentCompletions()
        assert.equal(afterRestart.length, 1)
        assert.equal(afterRestart[0].origin, 'worker')
        assert.equal(
          afterRestart[0].readAt,
          null,
          'Cold restart syncHostWorkspaces must keep worker-origin receipt unread'
        )

        // Explicit workspace.changed DOES mark worker-origin receipt read!
        fakeNow += 1_000
        fake.emit('workspace.changed', {
          context: { workspaceId: 'folder:lead' }
        } as unknown as PluginEvents['workspace.changed'])
        assert.equal(restarted.getRecentCompletions()[0].readAt, fakeNow)
      } finally {
        restarted.dispose()
      }
    } finally {
      engine.dispose()
      fs.rmSync(root, { recursive: true, force: true })
    }
  })

  it('prevents dismissed/cleared Layer 0 receipts from resurrecting when worktree ps reports a slightly later timestamp', () => {
    const eventTs = 80_000_000
    const dismissNow = eventTs + 5_000
    const slightlyLaterPsTs = eventTs + 2_500 // transcript flush lags ev.receivedAt by 2.5s (still <= dismissNow)

    let store: FleetRecentCompletionsStoreV1 = { version: 1, items: [], dismissedAtByBotId: {} }
    store = upsertRecentCompletion(
      store,
      {
        botId: 'bot-lag',
        botName: 'Lag Bot',
        groupId: 'grp-project',
        completedAt: eventTs,
        summary: 'Layer 0 event completion',
        chatId: null,
        prLink: null,
        branch: null,
        outcome: 'success',
        source: 'event'
      },
      eventTs
    ).store

    const afterDismiss = dismissCompletionInStore(store, store.items[0].id, dismissNow)
    assert.equal(afterDismiss.store.items.length, 0)
    assert.ok(afterDismiss.store.dismissedAtByBotId['bot-lag'] >= dismissNow)

    // Subsequent worktree ps arrives with completedAt = eventTs + 2500 -> MUST NOT resurrect!
    const afterPs = upsertRecentCompletion(
      afterDismiss.store,
      {
        botId: 'bot-lag',
        botName: 'Lag Bot',
        groupId: 'grp-project',
        completedAt: slightlyLaterPsTs,
        summary: 'Lag Bot transcript summary',
        chatId: 'chat-1',
        prLink: null,
        branch: null,
        outcome: 'success',
        source: 'worktree_ps'
      },
      dismissNow + 1_000
    )
    assert.equal(afterPs.changed, false)
    assert.equal(afterPs.store.items.length, 0)

    // Same guarantee for clearAllCompletionsInStore
    const s2 = upsertRecentCompletion(
      { version: 1, items: [], dismissedAtByBotId: {} },
      {
        botId: 'bot-lag',
        botName: 'Lag Bot',
        groupId: 'grp-project',
        completedAt: eventTs,
        summary: 'Cleared item',
        chatId: null,
        prLink: null,
        branch: null,
        outcome: 'success',
        source: 'event'
      },
      eventTs
    ).store
    const afterClear = clearAllCompletionsInStore(s2, dismissNow)
    const afterClearPs = upsertRecentCompletion(
      afterClear.store,
      {
        botId: 'bot-lag',
        botName: 'Lag Bot',
        groupId: 'grp-project',
        completedAt: slightlyLaterPsTs,
        summary: 'Cleared item transcript',
        chatId: null,
        prLink: null,
        branch: null,
        outcome: 'success',
        source: 'worktree_ps'
      },
      dismissNow + 1_000
    )
    assert.equal(afterClearPs.changed, false)
    assert.equal(afterClearPs.store.items.length, 0)
  })

  it('orders Idle Tile activation so openBotDetail runs BEFORE markCompletionRead and guards organizeMode', () => {
    // 1. organizeMode=true: must NOT open detail and must NOT clear unread receipt
    const orgCalls: string[] = []
    executeIdleTileActivation({
      metaOrCtrl: false,
      organizeMode: true,
      hasUnreadReceipt: true,
      onFocusBot: () => orgCalls.push('focus'),
      onOpenDetail: () => orgCalls.push('openDetail'),
      onMarkRead: () => orgCalls.push('markRead')
    })
    assert.deepEqual(orgCalls, [], 'organizeMode click must not open detail or clear unread')

    // 2. Normal click with unread receipt: openDetail MUST run strictly BEFORE markRead (so originEl stays in DOM!)
    const normalCalls: string[] = []
    executeIdleTileActivation({
      metaOrCtrl: false,
      organizeMode: false,
      hasUnreadReceipt: true,
      onFocusBot: () => normalCalls.push('focus'),
      onOpenDetail: () => normalCalls.push('openDetail'),
      onMarkRead: () => normalCalls.push('markRead')
    })
    assert.deepEqual(normalCalls, ['openDetail', 'markRead'])

    // 3. Cmd/Ctrl click with unread receipt: focusBot runs before markRead, no detail card opened
    const metaCalls: string[] = []
    executeIdleTileActivation({
      metaOrCtrl: true,
      organizeMode: false,
      hasUnreadReceipt: true,
      onFocusBot: () => metaCalls.push('focus'),
      onOpenDetail: () => metaCalls.push('openDetail'),
      onMarkRead: () => metaCalls.push('markRead')
    })
    assert.deepEqual(metaCalls, ['focus', 'markRead'])
  })
})
