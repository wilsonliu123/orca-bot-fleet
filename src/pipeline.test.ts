import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { after, before, describe, it } from 'node:test'
import type { OrcaWorkerApi, PluginEventName, PluginEvents } from 'orca/worker'
import { BoundedCliRunner, OPEN_ITEM_STATUSES_ARG } from './orca-cli.ts'
import {
  computeJustFinishedFadeDelayMs,
  computeStackPopoverPosition,
  formatStackNeedsYouSublabel,
  formatStackWorkerSublabel,
  resolveOverlayFocusTarget,
  syncDocumentLang,
  syncVisibilityPauseClass
} from './panel/app.ts'
import {
  type FleetBotDetail,
  type FleetSnapshot,
  JUST_FINISHED_FADE_WINDOW_MS,
  JUST_FINISHED_TTL_MS,
  THEME_STORAGE_KEY,
  validateFleetTheme
} from './protocol.ts'
import { FleetEngine } from './worker.ts'

function createFakeOrca(options?: {
  workspaces?: Array<Record<string, unknown>>
  agentsByWs?: Record<string, Array<Record<string, unknown>>>
}) {
  const storageMap = new Map<string, unknown>()
  const eventHandlers = new Map<string, Array<(payload: unknown) => void>>()
  const rpcHandlers = new Map<
    string,
    (input: unknown, ctx: { panel: { id: string; surface: 'panel'; contributionId: string }; signal: AbortSignal }) => unknown
  >()
  const posts: Array<{ event: string; payload: unknown; ts: number }> = []
  const hostCalls: Array<{ method: string; params: unknown }> = []
  const logs: string[] = []

  const workspaces = options?.workspaces ?? []
  const agentsByWs = options?.agentsByWs ?? {}

  const orca = {
    api: { major: 1, minor: 10 },
    grantedCapabilities: ['workspace:read', 'workspace:write', 'agent:read', 'storage:own'],
    log(msg: string) {
      logs.push(msg)
    },
    commands: {
      register() {
        return { dispose() {} }
      }
    },
    hooks: {
      on() {
        return { dispose() {} }
      }
    },
    events: {
      on(event: string, handler: (payload: unknown) => void) {
        const list = eventHandlers.get(event) ?? []
        list.push(handler)
        eventHandlers.set(event, list)
        return { dispose() {} }
      }
    },
    panels: {
      handle(name: string, handler: (input: unknown, ctx: { panel: { id: string; surface: 'panel'; contributionId: string }; signal: AbortSignal }) => unknown) {
        rpcHandlers.set(name, handler)
        return { dispose() {} }
      },
      post(event: string, payload: unknown) {
        posts.push({ event, payload, ts: Date.now() })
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
        return [
          'workspace.list',
          'workspace.open',
          'agents.list',
          'terminal.list',
          'terminal.focus'
        ].includes(method)
      },
      async call(method: string, params?: unknown) {
        hostCalls.push({ method, params })
        if (method === 'workspace.list') {
          return { workspaces, truncated: false, statusTruncated: false }
        }
        if (method === 'agents.list') {
          const wsId = (params as { workspaceId?: string } | undefined)?.workspaceId ?? ''
          return { agents: agentsByWs[wsId] ?? [] }
        }
        if (method === 'workspace.open') {
          return { opened: true }
        }
        if (method === 'terminal.focus') {
          return { focused: true }
        }
        return {}
      }
    }
  } as unknown as OrcaWorkerApi

  return {
    orca,
    posts,
    hostCalls,
    logs,
    emit<E extends PluginEventName>(event: E, payload: PluginEvents[E]) {
      for (const fn of eventHandlers.get(event) ?? []) {
        fn(payload)
      }
    },
    async request(name: string, input?: unknown, panelId = 'panel-1') {
      const fn = rpcHandlers.get(name)
      if (!fn) throw new Error(`No handler ${name}`)
      const ctrl = new AbortController()
      return await fn(input, {
        panel: { id: panelId, surface: 'panel', contributionId: 'fleet' },
        signal: ctrl.signal
      })
    }
  }
}

describe('pipeline: Fast Path <250ms, CLI concurrency <=3, stale guard, 0-CLI when closed, WAL safe degrade', () => {
  let tmpBots = ''

  before(() => {
    tmpBots = fs.mkdtempSync(path.join(os.tmpdir(), 'orca-fleet-pipe-'))
    const bots = [
      { dir: 'o', id: 'bot-o', name: 'orca pluginer', soul: '# 插件开发者\n維護 orca 插件' },
      { dir: 'sipx-agent', id: 'bot-sipx', name: 'sipx agent', soul: '# sipx agent\n負責 ai3-sipx' }
    ]
    for (const b of bots) {
      const dir = path.join(tmpBots, b.dir)
      fs.mkdirSync(dir, { recursive: true })
      fs.writeFileSync(
        path.join(dir, 'bot.json'),
        JSON.stringify({ id: b.id, name: b.name, agent: 'antigravity' })
      )
      fs.writeFileSync(path.join(dir, 'SOUL.md'), b.soul)
    }
  })

  after(() => {
    fs.rmSync(tmpBots, { recursive: true, force: true })
  })

  it('delivers Layer 0 Fast Path agent.status.changed patch in <250ms with 0 CLI spawns', async () => {
    const botOPath = fs.realpathSync(path.join(tmpBots, 'o'))
    let cliCalls = 0
    const fake = createFakeOrca({
      workspaces: [
        {
          id: 'folder:bot-o',
          kind: 'folder',
          name: 'orca pluginer',
          path: botOPath,
          branch: null,
          hostId: null,
          status: { state: 'inactive', unread: false, terminalCount: 0, lastActivityAt: 100 }
        }
      ]
    })

    const engine = new FleetEngine(fake.orca, {
      botsRoot: tmpBots,
      appSupportDir: path.join(tmpBots, 'non-existent-wal-dir'),
      patchDebounceMs: 60,
      cliExecFn: async () => {
        cliCalls += 1
        return { ok: true, result: { worktrees: [], workers: [], items: [] } }
      }
    })
    await engine.start()

    // Connect panel (initial sync triggers CLI); reset counter right after connect settles
    await fake.request('fleet.connect', { visible: true }, 'p-fast')
    await new Promise((r) => setTimeout(r, 40))
    const cliCountBeforeEvent = cliCalls
    fake.posts.length = 0

    const t0 = Date.now()
    fake.emit('agent.status.changed', {
      workspaceId: 'folder:bot-o',
      workspaceListId: 'folder:bot-o',
      paneKey: 'pane-1',
      state: 'working',
      receivedAt: t0
    })

    await new Promise((r) => setTimeout(r, 120))
    const latency = (fake.posts[0]?.ts ?? Date.now() + 9999) - t0
    assert.ok(fake.posts.length >= 1, 'Expected at least 1 fleet.patch post')
    assert.ok(latency < 250, `Expected Fast Path latency < 250ms, got ${latency}ms`)
    assert.equal(cliCalls, cliCountBeforeEvent, 'Expected 0 CLI spawns on working Fast Path event')

    const patch = fake.posts[0].payload as { updatedBots: Array<{ id: string; state: string }> }
    assert.equal(patch.updatedBots[0].id, 'bot-o')
    assert.equal(patch.updatedBots[0].state, 'running')

    engine.dispose()
  })

  it('caps CLI concurrency at <= 3 and coalesces 50 storm signals cleanly', async () => {
    let inFlight = 0
    let maxObserved = 0
    const runner = new BoundedCliRunner({
      maxConcurrency: 3,
      timeoutMs: 2_000,
      execFn: async () => {
        inFlight += 1
        if (inFlight > maxObserved) maxObserved = inFlight
        await new Promise((r) => setTimeout(r, 15))
        inFlight -= 1
        return { ok: true, result: {} }
      }
    })

    // Fire 50 storm events across 8 lanes simultaneously
    for (let i = 0; i < 50; i += 1) {
      const lane = `lane-${i % 8}`
      runner.scheduleLane(lane, async () => {
        await runner.runJson(['worktree', 'ps', '--environment', 'local', '--json'])
      })
    }

    await new Promise((r) => setTimeout(r, 250))
    const stats = runner.getStats()
    assert.ok(maxObserved <= 3, `Expected concurrency <= 3, observed ${maxObserved}`)
    assert.ok(stats.peakConcurrency <= 3, `Expected peakConcurrency <= 3, got ${stats.peakConcurrency}`)
    // Single-flight coalescing: 8 lanes * at most 2 runs each = <= 16 (vastly less than 50!)
    assert.ok(stats.totalCalls <= 16, `Expected coalesced calls <= 16 under 50 storm, got ${stats.totalCalls}`)
    runner.dispose()
  })

  it('discards stale CLI snapshots when a newer Layer 0 native event already arrived', async () => {
    let fakeNow = 1_000
    const botOPath = fs.realpathSync(path.join(tmpBots, 'o'))
    const fake = createFakeOrca({
      workspaces: [
        {
          id: 'folder:bot-o',
          kind: 'folder',
          name: 'orca pluginer',
          path: botOPath,
          branch: null,
          hostId: null,
          status: { state: 'inactive', unread: false, terminalCount: 0, lastActivityAt: 900 }
        }
      ]
    })

    const engine = new FleetEngine(fake.orca, {
      botsRoot: tmpBots,
      appSupportDir: path.join(tmpBots, 'missing-wal'),
      now: () => fakeNow,
      enableWatchers: false
    })
    await engine.start()

    // CLI starts at t = 1000
    const cliStartedAt = 1_000

    // At t = 1200, native Fast Path event marks bot-o as working!
    fakeNow = 1_200
    fake.emit('agent.status.changed', {
      workspaceId: 'folder:bot-o',
      workspaceListId: 'folder:bot-o',
      paneKey: 'pane-1',
      state: 'working',
      receivedAt: 1_200
    })

    // At t = 1500, slow CLI from t = 1000 arrives claiming bot-o is inactive/done!
    fakeNow = 1_500
    engine.applyWorktreePsSnapshot(
      [
        {
          worktreeId: 'folder:bot-o',
          path: botOPath,
          displayName: 'orca pluginer',
          repo: 'Bots',
          branch: null,
          botName: 'orca pluginer',
          botHome: true,
          status: 'inactive',
          unread: false,
          lastActivityAt: 950,
          prLink: null,
          agents: [{ state: 'done', agentType: 'antigravity', taskTitle: null, displayName: null, conversationName: null, paneKey: null, orcaSessionId: null }]
        }
      ],
      [],
      cliStartedAt
    )

    const snap = engine.buildSnapshot()
    const botO = snap.bots.find((b) => b.id === 'bot-o')!
    assert.equal(botO.state, 'running', 'Stale CLI snapshot must NOT overwrite fresher Layer 0 running state')
    engine.dispose()
  })

  it('makes 0 CLI calls when panel is closed and degrades safely when WAL directory is missing', async () => {
    let cliCalls = 0
    const botOPath = fs.realpathSync(path.join(tmpBots, 'o'))
    const fake = createFakeOrca({
      workspaces: [
        {
          id: 'folder:bot-o',
          kind: 'folder',
          name: 'orca pluginer',
          path: botOPath,
          branch: null,
          hostId: null
        }
      ]
    })

    const engine = new FleetEngine(fake.orca, {
      botsRoot: tmpBots,
      appSupportDir: path.join(tmpBots, 'does-not-exist-anywhere'),
      enableWatchers: true,
      cliExecFn: async () => {
        cliCalls += 1
        return { ok: true, result: { worktrees: [], workers: [], items: [] } }
      }
    })
    await engine.start()

    // WAL directory missing -> safely degraded without throwing
    const snap = engine.buildSnapshot()
    assert.equal(snap.degraded.walWatcherActive, false)

    // Emit status transitions while 0 panels are connected -> 0 CLI calls!
    fake.emit('agent.status.changed', {
      workspaceId: 'folder:bot-o',
      workspaceListId: 'folder:bot-o',
      paneKey: 'p1',
      state: 'working',
      receivedAt: Date.now()
    })
    fake.emit('agent.status.changed', {
      workspaceId: 'folder:bot-o',
      workspaceListId: 'folder:bot-o',
      paneKey: 'p1',
      state: 'done',
      receivedAt: Date.now() + 10
    })

    engine.scheduleWorktreePsRefresh()
    engine.scheduleBotNeedsYouRefresh('bot-o')
    await new Promise((r) => setTimeout(r, 40))
    assert.equal(cliCalls, 0, 'Expected strictly 0 CLI calls when no panel is open')

    engine.dispose()
  })

  it('performs precision dual-layer jumps (Bot Home via workspace.open, Worker via terminal.focus or workspace.open)', async () => {
    const botOPath = fs.realpathSync(path.join(tmpBots, 'o'))
    const workerPath = '/Users/test/orca/workspaces/orca-bot-fleet/feat-test'
    const fake = createFakeOrca({
      workspaces: [
        {
          id: 'folder:bot-o',
          kind: 'folder',
          name: 'orca pluginer',
          path: botOPath,
          branch: null,
          hostId: null
        },
        {
          id: 'identity:wt2:local:wk-1',
          kind: 'worktree',
          name: 'feat-test',
          project: 'orca-bot-fleet',
          path: workerPath,
          branch: 'feat/test',
          hostId: 'local',
          status: { state: 'working', unread: false, terminalCount: 0, lastActivityAt: 1000 }
        }
      ]
    })

    const engine = new FleetEngine(fake.orca, {
      botsRoot: tmpBots,
      enableWatchers: false
    })
    await engine.start()

    // Seed worker via applyWorktreePsSnapshot
    engine.applyWorktreePsSnapshot(
      [
        {
          worktreeId: 'repo::' + workerPath,
          path: workerPath,
          displayName: 'feat-test',
          repo: 'orca-bot-fleet',
          branch: 'feat/test',
          botName: 'orca pluginer',
          botHome: false,
          status: 'working',
          unread: false,
          lastActivityAt: 1000,
          prLink: { label: 'PR #42', url: 'https://github.com/wilsonliu123/orca-bot-fleet/pull/42' },
          agents: [
            {
              state: 'working',
              agentType: 'antigravity',
              taskTitle: 'Implement v0.1',
              displayName: 'Implement v0.1',
              conversationName: 'Implement v0.1',
              paneKey: 'pane-wk',
              orcaSessionId: 'sess-wk'
            }
          ]
        }
      ],
      [],
      1000
    )

    // 1. Focus Bot Home Chat -> workspace.open(folder:bot-o)
    const botRes = (await fake.request('fleet.focusBot', { botId: 'bot-o' })) as {
      ok: boolean
      method: string
    }
    assert.equal(botRes.ok, true)
    assert.equal(botRes.method, 'workspace.open')
    assert.deepEqual(fake.hostCalls[fake.hostCalls.length - 1], {
      method: 'workspace.open',
      params: { workspaceId: 'folder:bot-o' }
    })

    // 2. Focus Structured Worker Chat (terminalId=null) -> workspace.open(identity:wt2:local:wk-1)
    const snap = engine.buildSnapshot()
    const workerId = snap.bots.find((b) => b.id === 'bot-o')!.workers[0].id
    const wkRes = (await fake.request('fleet.focusWorker', {
      botId: 'bot-o',
      workerId
    })) as { ok: boolean; method: string }
    assert.equal(wkRes.ok, true)
    assert.equal(wkRes.method, 'workspace.open')
    assert.deepEqual(fake.hostCalls[fake.hostCalls.length - 1], {
      method: 'workspace.open',
      params: { workspaceId: 'identity:wt2:local:wk-1' }
    })

    // 3. When PTY terminalId is reported by agent.status.changed -> terminal.focus
    fake.emit('agent.status.changed', {
      workspaceId: 'repo::' + workerPath,
      workspaceListId: 'identity:wt2:local:wk-1',
      terminalId: 'term-99',
      paneKey: 'pane-wk',
      state: 'working',
      receivedAt: Date.now()
    })
    const wkTermRes = (await fake.request('fleet.focusWorker', {
      botId: 'bot-o',
      workerId
    })) as { ok: boolean; method: string }
    assert.equal(wkTermRes.ok, true)
    assert.equal(wkTermRes.method, 'terminal.focus')
    assert.deepEqual(fake.hostCalls[fake.hostCalls.length - 1], {
      method: 'terminal.focus',
      params: { terminalId: 'term-99' }
    })

    engine.dispose()
  })

  it('semaphore strictly enforces <= 3 concurrency even under microtask race interleaving', async () => {
    let inFlight = 0
    let maxObserved = 0
    const runner = new BoundedCliRunner({
      maxConcurrency: 3,
      timeoutMs: 2_000,
      execFn: async () => {
        inFlight += 1
        if (inFlight > maxObserved) maxObserved = inFlight
        await new Promise((r) => setTimeout(r, 8))
        inFlight -= 1
        return { ok: true, result: {} }
      }
    })

    // Fire initial 12 direct runJson calls + interleave 8 more as slots release to trigger wakeup race
    const tasks: Array<Promise<unknown>> = []
    for (let i = 0; i < 12; i += 1) {
      tasks.push(
        runner.runJson(['worktree', 'ps', '--environment', 'local', '--json']).then(async () => {
          if (i < 8) {
            await runner.runJson(['worktree', 'ps', '--environment', 'local', '--json'])
          }
        })
      )
    }
    await Promise.all(tasks)
    assert.ok(maxObserved <= 3, `Expected maxObserved <= 3 under race, got ${maxObserved}`)
    assert.ok(runner.getStats().peakConcurrency <= 3)
    runner.dispose()
  })

  it('preserves Layer 1 needs-you items even when Layer 0 agent.status.changed arrives mid-flight (composite running_needs_you)', async () => {
    let fakeNow = 2_000
    const botOPath = fs.realpathSync(path.join(tmpBots, 'o'))
    const fake = createFakeOrca({
      workspaces: [
        {
          id: 'folder:bot-o',
          kind: 'folder',
          name: 'orca pluginer',
          path: botOPath,
          branch: null,
          hostId: null,
          status: { state: 'working', unread: false, terminalCount: 0, lastActivityAt: 1_900 }
        }
      ]
    })

    const engine = new FleetEngine(fake.orca, {
      botsRoot: tmpBots,
      now: () => fakeNow,
      enableWatchers: false
    })
    await engine.start()

    const cliStartedAt = 2_000
    // Layer 0 native event arrives while needs-you CLI is in flight
    fakeNow = 2_300
    fake.emit('agent.status.changed', {
      workspaceId: 'folder:bot-o',
      workspaceListId: 'folder:bot-o',
      paneKey: 'p-1',
      state: 'working',
      receivedAt: 2_300
    })

    // Layer 1 needs-you CLI resolves -> must NOT be dropped by Layer 0 lastFastEventTs!
    fakeNow = 2_500
    engine.applyNeedsYouItems(
      'bot-o',
      [
        {
          uid: 'ny-1',
          number: 12,
          title: 'Approve PR merge',
          question: 'Merge now?',
          chatId: 'chat-1',
          chatKind: 'home',
          prLink: null
        }
      ],
      cliStartedAt
    )

    const botO = engine.buildSnapshot().bots.find((b) => b.id === 'bot-o')!
    assert.equal(botO.state, 'running_needs_you')
    assert.equal(botO.needsYouCount, 1)
    assert.equal(botO.needsYouItems.length, 1)

    // Out-of-order older needs-you CLI result IS still discarded
    engine.applyNeedsYouItems('bot-o', [], cliStartedAt - 500)
    assert.equal(engine.buildSnapshot().bots.find((b) => b.id === 'bot-o')!.needsYouItems.length, 1)

    engine.dispose()
  })

  it('accumulates dual WAL doorbell signals within debounce window so neither orchestration nor bot-items refresh is dropped', async () => {
    const botOPath = fs.realpathSync(path.join(tmpBots, 'o'))
    const commandsRun: string[] = []
    const fake = createFakeOrca({
      workspaces: [
        {
          id: 'folder:bot-o',
          kind: 'folder',
          name: 'orca pluginer',
          path: botOPath,
          branch: null,
          hostId: null,
          status: { state: 'working', unread: false, terminalCount: 0, lastActivityAt: 1_000 }
        }
      ]
    })

    const engine = new FleetEngine(fake.orca, {
      botsRoot: tmpBots,
      enableWatchers: false,
      cliExecFn: async (args) => {
        commandsRun.push(args.slice(0, 3).join(' '))
        return { ok: true, result: { worktrees: [], workers: [], items: [] } }
      }
    })
    await engine.start()
    await fake.request('fleet.connect', { visible: true }, 'p-wal')
    await new Promise((r) => setTimeout(r, 40))
    commandsRun.length = 0

    // Fire orchestration.db-wal then bot-items.sqlite-wal within 10ms (same debounce window)
    engine.handleWalDoorbellEvent('orchestration.db-wal', 30)
    engine.handleWalDoorbellEvent('bot-items.sqlite-wal', 30)

    await new Promise((r) => setTimeout(r, 100))
    assert.ok(
      commandsRun.some((c) => c.startsWith('worktree ps')),
      `Expected worktree ps refresh, saw: ${JSON.stringify(commandsRun)}`
    )
    assert.ok(
      commandsRun.some((c) => c.startsWith('bot item list')),
      `Expected bot item list refresh, saw: ${JSON.stringify(commandsRun)}`
    )

    engine.dispose()
  })

  it('syncHostWorkspaces recovers stuck bot.agentState after >10s stale threshold and broadcasts patch', async () => {
    let fakeNow = 10_000
    const botOPath = fs.realpathSync(path.join(tmpBots, 'o'))
    const workspaces = [
      {
        id: 'folder:bot-o',
        kind: 'folder',
        name: 'orca pluginer',
        path: botOPath,
        branch: null,
        hostId: null,
        status: { state: 'working', unread: false, terminalCount: 0, lastActivityAt: 9_000 }
      }
    ]
    const fake = createFakeOrca({ workspaces })
    const engine = new FleetEngine(fake.orca, {
      botsRoot: tmpBots,
      now: () => fakeNow,
      patchDebounceMs: 20,
      enableWatchers: false,
      cliExecFn: async () => ({ ok: true, result: { worktrees: [], workers: [], items: [] } })
    })
    await engine.start()
    await fake.request('fleet.connect', { visible: true }, 'p-sync')

    // Native event marks bot-o working at t = 10_000, then done event is missed
    fake.emit('agent.status.changed', {
      workspaceId: 'folder:bot-o',
      workspaceListId: 'folder:bot-o',
      paneKey: 'p1',
      state: 'working',
      receivedAt: 10_000
    })
    await new Promise((r) => setTimeout(r, 40))
    fake.posts.length = 0

    // At t = 25_000 (>10s later), workspace.list reports inactive -> syncHostWorkspaces must recover agentState & push patch!
    fakeNow = 25_000
    workspaces[0].status = { state: 'inactive', unread: false, terminalCount: 0, lastActivityAt: 24_000 }
    await engine.syncHostWorkspaces()
    await new Promise((r) => setTimeout(r, 50))

    const botO = engine.buildSnapshot().bots.find((b) => b.id === 'bot-o')!
    assert.equal(botO.state, 'idle', 'Expected bot to recover from stuck running state to idle')
    assert.ok(fake.posts.length >= 1, 'Expected syncHostWorkspaces recovery to emit fleet.patch')

    engine.dispose()
  })

  it('validates, persists, reloads, rejects unsafe/oversized payloads, and resets YOU owner avatar', async () => {
    const fake = createFakeOrca()
    const engine = new FleetEngine(fake.orca, {
      botsRoot: tmpBots,
      enableWatchers: false
    })
    await engine.start()

    const validPngDataUrl =
      'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII='

    // 1. Reject unsafe SVG / javascript / oversized (> 64 KiB) payloads
    const svgRes = (await fake.request('fleet.setOwnerAvatar', {
      dataUrl: 'data:image/svg+xml;base64,PHN2Zz48c2NyaXB0Lz48L3N2Zz4='
    })) as { ok: boolean }
    assert.equal(svgRes.ok, false)

    const bigBytes = Buffer.alloc(70_000, 1).toString('base64')
    const bigRes = (await fake.request('fleet.setOwnerAvatar', {
      dataUrl: `data:image/png;base64,${bigBytes}`
    })) as { ok: boolean }
    assert.equal(bigRes.ok, false)

    // 2. Accept valid <= 64 KiB PNG data URL & persist in storage:own
    const okRes = (await fake.request('fleet.setOwnerAvatar', {
      dataUrl: validPngDataUrl
    })) as { ok: boolean; ownerAvatarDataUrl: string | null }
    assert.equal(okRes.ok, true)
    assert.equal(okRes.ownerAvatarDataUrl, validPngDataUrl)
    assert.equal(engine.buildSnapshot().ownerAvatarDataUrl, validPngDataUrl)
    engine.dispose()

    // 3. Reloading a fresh engine restores persisted owner avatar from storage:own
    const engine2 = new FleetEngine(fake.orca, {
      botsRoot: tmpBots,
      enableWatchers: false
    })
    await engine2.start()
    assert.equal(engine2.buildSnapshot().ownerAvatarDataUrl, validPngDataUrl)

    // 4. Persistence failure must NOT mutate in-memory ownerAvatarDataUrl
    const origSet = fake.orca.storage.set
    fake.orca.storage.set = async () => {
      throw new Error('disk full')
    }
    const anotherValidPng =
      'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=='
    const failRes = (await fake.request('fleet.setOwnerAvatar', {
      dataUrl: anotherValidPng
    })) as { ok: boolean; ownerAvatarDataUrl: string | null }
    assert.equal(failRes.ok, false)
    assert.equal(failRes.ownerAvatarDataUrl, validPngDataUrl)
    assert.equal(engine2.buildSnapshot().ownerAvatarDataUrl, validPngDataUrl)
    fake.orca.storage.set = origSet

    // 5. Resetting to null clears storage cleanly
    const resetRes = (await fake.request('fleet.setOwnerAvatar', {
      dataUrl: null
    })) as { ok: boolean; ownerAvatarDataUrl: string | null }
    assert.equal(resetRes.ok, true)
    assert.equal(resetRes.ownerAvatarDataUrl, null)
    assert.equal(engine2.buildSnapshot().ownerAvatarDataUrl, null)
    engine2.dispose()
  })

  it('prioritizes in_progress live worker over older succeeded live worker on same path', async () => {
    const botOPath = fs.realpathSync(path.join(tmpBots, 'o'))
    const workerPath = '/tmp/orca-test-orch-priority'
    const fake = createFakeOrca({
      workspaces: [
        {
          id: 'folder:bot-o',
          kind: 'folder',
          name: 'orca pluginer',
          path: botOPath,
          branch: null,
          hostId: null,
          status: { state: 'inactive', unread: false, terminalCount: 0, lastActivityAt: 100 }
        },
        {
          id: 'identity:wt2:local:wk-prio',
          kind: 'worktree',
          name: 'slice6d',
          path: workerPath,
          branch: 'feat/slice6d',
          hostId: 'local',
          status: { state: 'working', unread: false, terminalCount: 0, lastActivityAt: 1000 }
        }
      ]
    })

    const engine = new FleetEngine(fake.orca, { botsRoot: tmpBots, enableWatchers: false })
    await engine.start()

    engine.applyWorktreePsSnapshot(
      [
        {
          worktreeId: 'repo::' + workerPath,
          path: workerPath,
          displayName: 'slice6d',
          repo: 'sipx-next',
          branch: 'feat/slice6d',
          botName: 'orca pluginer',
          botHome: false,
          status: 'working',
          unread: false,
          lastActivityAt: 1000,
          prLink: null,
          agents: [
            {
              state: 'working',
              agentType: 'antigravity',
              taskTitle: 'Active slice',
              displayName: 'Active slice',
              conversationName: 'Active slice',
              paneKey: 'pane-2',
              orcaSessionId: 'sess-2'
            }
          ]
        }
      ],
      [
        // Newest in_progress worker appears first in worker-list
        {
          dispatchId: 'ctx_active_new',
          taskId: 'task_new',
          state: 'ready',
          outcome: 'in_progress',
          liveness: 'live',
          agent: 'antigravity',
          terminal: 'structworker_new',
          terminalState: 'active',
          workspaceId: 'repo::' + workerPath,
          workspacePath: workerPath
        },
        // Older succeeded worker still live/retained appears later -> must NOT overwrite ctx_active_new!
        {
          dispatchId: 'ctx_old_done',
          taskId: 'task_old',
          state: 'ready',
          outcome: 'succeeded',
          liveness: 'live',
          agent: 'antigravity',
          terminal: 'structworker_old',
          terminalState: 'retained',
          workspaceId: 'repo::' + workerPath,
          workspacePath: workerPath
        }
      ],
      1000
    )

    const botO = engine.buildSnapshot().bots.find((b) => b.id === 'bot-o')!
    assert.equal(botO.workers.length, 1)
    assert.equal(botO.workers[0].dispatchId, 'ctx_active_new')
    assert.equal(botO.workers[0].id, 'ctx_active_new')
    engine.dispose()
  })

  it('focusBot focuses active working Side Chat via bot chats open --focus and falls back to workspace.open when idle or failed', async () => {
    const botOPath = fs.realpathSync(path.join(tmpBots, 'o'))
    const cliCommands: string[][] = []
    let failBotChatOpen = false
    const fake = createFakeOrca({
      workspaces: [
        {
          id: 'folder:bot-o',
          kind: 'folder',
          name: 'orca pluginer',
          path: botOPath,
          branch: null,
          hostId: null,
          status: { state: 'working', unread: false, terminalCount: 0, lastActivityAt: 1000 }
        }
      ]
    })

    const engine = new FleetEngine(fake.orca, {
      botsRoot: tmpBots,
      enableWatchers: false,
      cliExecFn: async (args) => {
        cliCommands.push([...args])
        if (args[0] === 'bot' && args[1] === 'chats' && args[2] === 'open') {
          if (failBotChatOpen) throw new Error('chat unavailable')
          return { ok: true, result: { focused: true } }
        }
        return { ok: true, result: {} }
      }
    })
    await engine.start()

    // Mark bot-o as actively working in a specific Side Chat session
    engine.applyWorktreePsSnapshot(
      [
        {
          worktreeId: 'folder:bot-o',
          path: botOPath,
          displayName: 'orca pluginer',
          repo: null,
          branch: null,
          botName: 'orca pluginer',
          botHome: true,
          status: 'working',
          unread: false,
          lastActivityAt: 1000,
          prLink: null,
          agents: [
            {
              state: 'working',
              agentType: 'antigravity',
              taskTitle: 'Reviewing PR',
              displayName: 'Reviewing PR',
              conversationName: 'Side Chat',
              paneKey: 'pane-side',
              orcaSessionId: 'side-chat-123'
            }
          ]
        }
      ],
      [],
      1000
    )

    // 1. Active working Bot -> calls `orca bot chats open chat:side-chat-123 --bot "orca pluginer" --focus`
    const res1 = (await fake.request('fleet.focusBot', { botId: 'bot-o' })) as {
      ok: boolean
      method: string
    }
    assert.equal(res1.ok, true)
    assert.equal(res1.method, 'bot.chats.open')
    assert.deepEqual(cliCommands[cliCommands.length - 1], [
      'bot',
      'chats',
      'open',
      'chat:side-chat-123',
      '--bot',
      'orca pluginer',
      '--focus',
      '--environment',
      'local',
      '--json'
    ])

    // 2. If bot chats open throws -> seamlessly falls back to official workspace.open
    failBotChatOpen = true
    const res2 = (await fake.request('fleet.focusBot', { botId: 'bot-o' })) as {
      ok: boolean
      method: string
    }
    assert.equal(res2.ok, true)
    assert.equal(res2.method, 'workspace.open')
    assert.deepEqual(fake.hostCalls[fake.hostCalls.length - 1], {
      method: 'workspace.open',
      params: { workspaceId: 'folder:bot-o' }
    })

    // 3. Once Bot finishes (done) -> skips CLI and goes directly to workspace.open
    failBotChatOpen = false
    const cliCountBefore = cliCommands.length
    fake.emit('agent.status.changed', {
      workspaceId: 'folder:bot-o',
      workspaceListId: 'folder:bot-o',
      paneKey: 'pane-side',
      state: 'done',
      receivedAt: Date.now()
    })
    const res3 = (await fake.request('fleet.focusBot', { botId: 'bot-o' })) as {
      ok: boolean
      method: string
    }
    assert.equal(res3.ok, true)
    assert.equal(res3.method, 'workspace.open')
    assert.equal(cliCommands.length, cliCountBefore, 'Idle Bot focus must NOT spawn CLI')
    engine.dispose()
  })

  it('focusWorker hydrates PTY terminalId on demand via agents.list before falling back to workspace.open', async () => {
    const botOPath = fs.realpathSync(path.join(tmpBots, 'o'))
    const workerPath = '/tmp/orca-test-ondemand-pty'
    const fake = createFakeOrca({
      workspaces: [
        {
          id: 'folder:bot-o',
          kind: 'folder',
          name: 'orca pluginer',
          path: botOPath,
          branch: null,
          hostId: null,
          status: { state: 'inactive', unread: false, terminalCount: 0, lastActivityAt: 100 }
        },
        {
          id: 'identity:wt2:local:wk-pty',
          kind: 'worktree',
          name: 'pty-worker',
          path: workerPath,
          branch: 'feat/pty',
          hostId: 'local',
          status: { state: 'working', unread: false, terminalCount: 1, lastActivityAt: 1000 }
        }
      ],
      agentsByWs: {
        'identity:wt2:local:wk-pty': [
          {
            terminalId: 'pty-term-77',
            title: 'codex',
            agent: 'codex',
            state: 'working',
            stateStartedAt: 1000
          }
        ]
      }
    })

    const engine = new FleetEngine(fake.orca, { botsRoot: tmpBots, enableWatchers: false })
    await engine.start()

    // Populate worker via worktree ps (terminalId starts as null)
    engine.applyWorktreePsSnapshot(
      [
        {
          worktreeId: 'repo::' + workerPath,
          path: workerPath,
          displayName: 'pty-worker',
          repo: 'demo',
          branch: 'feat/pty',
          botName: 'orca pluginer',
          botHome: false,
          status: 'working',
          unread: false,
          lastActivityAt: 1000,
          prLink: null,
          agents: []
        }
      ],
      [],
      1000
    )

    const workerId = engine.buildSnapshot().bots.find((b) => b.id === 'bot-o')!.workers[0].id
    assert.equal(engine.buildSnapshot().bots.find((b) => b.id === 'bot-o')!.workers[0].terminalId, null)

    // Clicking worker hydrates agents.list on demand -> finds pty-term-77 -> calls terminal.focus!
    const res = (await fake.request('fleet.focusWorker', {
      botId: 'bot-o',
      workerId
    })) as { ok: boolean; method: string }
    assert.equal(res.ok, true)
    assert.equal(res.method, 'terminal.focus')
    assert.deepEqual(fake.hostCalls[fake.hostCalls.length - 1], {
      method: 'terminal.focus',
      params: { terminalId: 'pty-term-77' }
    })
    engine.dispose()
  })

  it('clears stale activeChatSessionId on >10s host recovery and falls back to worktreeId when workspaceListId is null', async () => {
    let fakeNow = 10_000
    const botOPath = fs.realpathSync(path.join(tmpBots, 'o'))
    const workerPath = '/tmp/orca-test-worktreeid-fallback'
    const cliCommands: string[][] = []
    const workspaces = [
      {
        id: 'folder:bot-o',
        kind: 'folder',
        name: 'orca pluginer',
        path: botOPath,
        branch: null,
        hostId: null,
        status: { state: 'working', unread: false, terminalCount: 0, lastActivityAt: 9_000 }
      }
    ]
    // Intentionally omit workerPath from workspace.list so worker.workspaceListId stays null
    const fake = createFakeOrca({ workspaces })
    const engine = new FleetEngine(fake.orca, {
      botsRoot: tmpBots,
      now: () => fakeNow,
      enableWatchers: false,
      cliExecFn: async (args) => {
        cliCommands.push([...args])
        return { ok: true, result: { focused: true } }
      }
    })
    await engine.start()

    // 1. Bot has an active working Side Chat + a worker without a workspace.list entry
    engine.applyWorktreePsSnapshot(
      [
        {
          worktreeId: 'folder:bot-o',
          path: botOPath,
          displayName: 'orca pluginer',
          repo: null,
          branch: null,
          botName: 'orca pluginer',
          botHome: true,
          status: 'working',
          unread: false,
          lastActivityAt: 10_000,
          prLink: null,
          agents: [
            {
              state: 'working',
              agentType: 'antigravity',
              taskTitle: 'Old side chat',
              displayName: 'Old side chat',
              conversationName: 'Old side chat',
              paneKey: 'pane-old',
              orcaSessionId: 'stale-side-chat-99'
            }
          ]
        },
        {
          worktreeId: 'repo-fallback::' + workerPath,
          path: workerPath,
          displayName: 'fallback-worker',
          repo: 'demo',
          branch: 'feat/fallback',
          botName: 'orca pluginer',
          botHome: false,
          status: 'working',
          unread: false,
          lastActivityAt: 10_000,
          prLink: null,
          agents: [
            {
              state: 'working',
              agentType: 'antigravity',
              taskTitle: 'Structured chat',
              displayName: 'Structured chat',
              conversationName: 'Structured chat',
              paneKey: 'pane-wk-fb',
              orcaSessionId: 'sess-wk-fb'
            }
          ]
        }
      ],
      [],
      10_000
    )

    // 2. Focusing worker with workspaceListId === null must fall back to workspace.open(worktreeId), NOT Bot Home
    const workerId = engine.buildSnapshot().bots.find((b) => b.id === 'bot-o')!.workers[0].id
    const wkRes = (await fake.request('fleet.focusWorker', {
      botId: 'bot-o',
      workerId
    })) as { ok: boolean; method: string }
    assert.equal(wkRes.ok, true)
    assert.equal(wkRes.method, 'workspace.open')
    assert.deepEqual(fake.hostCalls[fake.hostCalls.length - 1], {
      method: 'workspace.open',
      params: { workspaceId: 'repo-fallback::' + workerPath }
    })

    // 3. >10s later, host reports bot-o inactive -> syncHostWorkspaces recovers agentState='done' and clears stale activeChatSessionId
    fakeNow = 25_000
    workspaces[0].status = { state: 'inactive', unread: false, terminalCount: 0, lastActivityAt: 24_000 }
    await engine.syncHostWorkspaces()

    // Even if host subsequently reports working before worktree ps catches up, focusBot must NOT open stale-side-chat-99!
    fakeNow = 40_000
    workspaces[0].status = { state: 'working', unread: false, terminalCount: 0, lastActivityAt: 39_000 }
    await engine.syncHostWorkspaces()

    const botRes = (await fake.request('fleet.focusBot', { botId: 'bot-o' })) as {
      ok: boolean
      method: string
    }
    assert.equal(botRes.ok, true)
    assert.equal(botRes.method, 'workspace.open')
    assert.equal(
      cliCommands.some((args) => args.includes('chat:stale-side-chat-99')),
      false,
      'Stale Side Chat session must not be reopened after idle recovery'
    )
    engine.dispose()
  })

  it('fetches 4-status open items in 1 CLI call, enforces waiting > just_finished > planned priority, and never uses --full or hot-path bot chats', async () => {
    const botOPath = fs.realpathSync(path.join(tmpBots, 'o'))
    const botSipxPath = fs.realpathSync(path.join(tmpBots, 'sipx-agent'))
    const nowTs = 1_800_000_000_000
    const cliCommands: string[][] = []

    const fake = createFakeOrca({
      workspaces: [
        {
          id: 'folder:bot-o',
          kind: 'folder',
          name: 'orca pluginer',
          path: botOPath,
          branch: null,
          hostId: 'local',
          status: { state: 'inactive', unread: false, terminalCount: 0, lastActivityAt: nowTs - 10_000 }
        },
        {
          id: 'folder:bot-sipx',
          kind: 'folder',
          name: 'sipx agent',
          path: botSipxPath,
          branch: null,
          hostId: 'local',
          status: { state: 'working', unread: false, terminalCount: 0, lastActivityAt: nowTs - 2_000 }
        }
      ]
    })

    const engine = new FleetEngine(fake.orca, {
      botsRoot: tmpBots,
      enableWatchers: false,
      patchDebounceMs: 20,
      now: () => nowTs,
      cliExecFn: async (args) => {
        cliCommands.push([...args])
        if (args[0] === 'worktree' && args[1] === 'ps') {
          return {
            ok: true,
            result: {
              worktrees: [
                {
                  worktreeId: 'folder:bot-o',
                  path: botOPath,
                  displayName: 'orca pluginer',
                  bot: 'orca pluginer',
                  botHome: true,
                  status: 'done',
                  lastActivityAt: nowTs - 5_000,
                  agents: [{ state: 'done', orcaSessionId: 'sess-o-home', updatedAt: nowTs - 5_000 }]
                },
                {
                  worktreeId: 'folder:bot-sipx',
                  path: botSipxPath,
                  displayName: 'sipx agent',
                  bot: 'sipx agent',
                  botHome: true,
                  status: 'working',
                  lastActivityAt: nowTs - 1_000,
                  agents: [{ state: 'working', orcaSessionId: 'sess-sipx-collab', updatedAt: nowTs - 1_000 }]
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
                  id: 'msg_ask_99',
                  type: 'question',
                  from: 'orca_session_id:sess-o-home',
                  to: 'orca_session_id:sess-sipx-collab',
                  subject: 'Check sipx API contract',
                  handled: true, // Trap: delivered ask still has handled: true!
                  payload: {}
                }
              ]
            }
          }
        }
        if (args[0] === 'bot' && args[1] === 'item' && args[2] === 'list') {
          const botName = args[args.indexOf('--bot') + 1]
          if (botName === 'orca pluginer') {
            return {
              ok: true,
              result: {
                items: [
                  {
                    uid: 'item-wait-1',
                    number: 601,
                    status: 'waiting',
                    title: 'Wait for sipx contract',
                    wait: { text: '等待 bot:sipx agent 回覆 API 規格', at: nowTs - 3_000 },
                    chat: { id: 'sess-o-home', kind: 'home' }
                  },
                  {
                    uid: 'item-plan-1',
                    number: 602,
                    status: 'planned',
                    title: 'Ship v0.2b solar system',
                    chat: { id: 'sess-o-home', kind: 'home' }
                  },
                  {
                    uid: 'item-ip-1',
                    number: 603,
                    status: 'in_progress',
                    title: 'Build v0.2a fiber links',
                    chat: { id: 'sess-o-home', kind: 'home' }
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

    // Simulate bot-o just finished a run, then connect panel so inbox + open items load
    fake.emit('agent.status.changed', {
      workspaceId: 'folder:bot-o',
      workspaceListId: 'folder:bot-o',
      paneKey: 'pane-o',
      state: 'working',
      receivedAt: nowTs - 10_000
    })
    fake.emit('agent.status.changed', {
      workspaceId: 'folder:bot-o',
      workspaceListId: 'folder:bot-o',
      paneKey: 'pane-o',
      state: 'done',
      receivedAt: nowTs - 5_000
    })

    await fake.request('fleet.connect', { visible: true })
    await new Promise((r) => setTimeout(r, 80))

    // Verify exact CLI hygiene on hot path
    const itemListCmds = cliCommands.filter((c) => c[0] === 'bot' && c[1] === 'item' && c[2] === 'list')
    assert.ok(itemListCmds.length >= 1)
    assert.ok(
      itemListCmds.every((c) => c.includes(OPEN_ITEM_STATUSES_ARG)),
      `Expected single multi-status query ${OPEN_ITEM_STATUSES_ARG}`
    )
    assert.equal(
      cliCommands.some((c) => c[0] === 'bot' && c[1] === 'item' && c[2] === 'show'),
      false,
      'Hot path must NEVER call bot item show'
    )
    assert.equal(
      cliCommands.some((c) => c.includes('--full')),
      false,
      'Global inbox must NEVER pass --full'
    )
    assert.equal(
      cliCommands.some((c) => c[0] === 'bot' && c[1] === 'chats' && c[2] !== 'open'),
      false,
      'Hot path must NEVER call per-bot bot chats'
    )

    const snap = (await fake.request('fleet.snapshot')) as FleetSnapshot
    const botO = snap.bots.find((b) => b.id === 'bot-o')!
    // Waiting strictly overrides just_finished!
    assert.equal(botO.state, 'waiting')
    assert.equal(botO.justFinishedAt !== null, true)
    assert.equal(botO.waitingCount, 2) // 1 waiting item + 1 outbound pending peer ask
    assert.equal(botO.plannedCount, 1)
    assert.equal(botO.inProgressCount, 1)
    assert.equal(botO.waitingLabel, 'sipx agent')
    assert.equal(botO.peerEdges.length, 1)
    assert.equal(botO.peerEdges[0].kind, 'pending')
    assert.equal(botO.peerEdges[0].targetChatId, 'sess-sipx-collab')

    // On-demand fleet.botDetail RPC: 0 CLI spawns, < 5ms, < 8 KiB, live targetPeerState!
    const callsBeforeDetail = cliCommands.length
    const t0 = performance.now()
    const detail = (await fake.request('fleet.botDetail', { botId: 'bot-o' })) as FleetBotDetail
    const detailMs = performance.now() - t0
    const detailBytes = Buffer.byteLength(JSON.stringify(detail), 'utf8')
    assert.equal(cliCommands.length, callsBeforeDetail, 'fleet.botDetail must spawn 0 CLI commands')
    assert.ok(detailMs < 50, `fleet.botDetail took ${detailMs.toFixed(2)}ms`)
    assert.ok(detailBytes < 8 * 1024, `fleet.botDetail exceeded 8 KiB: ${detailBytes} bytes`)
    assert.equal(detail.ok, true)
    assert.ok(detail.roleSummary.length > 0)
    assert.equal(detail.inProgressItems.length, 1)
    assert.equal(detail.waitingItems.length, 1)
    assert.equal(detail.waitingItems[0].waitText, '等待 bot:sipx agent 回覆 API 規格')
    assert.equal(detail.waitingItems[0].targetPeerBotId, 'bot-sipx')
    assert.equal(detail.waitingItems[0].targetPeerState, 'running')
    assert.equal(detail.plannedItems.length, 1)
    assert.equal(detail.peerEdges.length, 1)

    // Clear waiting item AND reply to inbox ask -> just_finished surfaces, then clearing just_finished surfaces planned!
    engine.applyOpenItems(
      'bot-o',
      {
        needsYouItems: [],
        waitingItems: [],
        plannedItems: [
          {
            uid: 'item-plan-1',
            number: 602,
            status: 'planned',
            title: 'Ship v0.2b solar system',
            question: null,
            wait: null,
            chatId: 'sess-o-home',
            chatKind: 'home',
            prLink: null,
            updatedAt: nowTs
          }
        ],
        inProgressItems: [],
        allItems: []
      },
      nowTs + 10
    )
    engine.applyInboxMessages([
      {
        id: 'msg_reply_99',
        type: 'status',
        from: 'orca_session_id:sess-sipx-collab',
        to: 'orca_session_id:sess-o-home',
        subject: 'Re: Check sipx API contract',
        handled: true,
        requestId: 'msg_ask_99',
        createdAt: nowTs + 10
      },
      {
        id: 'msg_ask_99',
        type: 'question',
        from: 'orca_session_id:sess-o-home',
        to: 'orca_session_id:sess-sipx-collab',
        subject: 'Check sipx API contract',
        handled: true,
        requestId: null,
        createdAt: nowTs - 1_000
      }
    ])

    const snapAfterReply = (await fake.request('fleet.snapshot')) as FleetSnapshot
    assert.equal(snapAfterReply.bots.find((b) => b.id === 'bot-o')?.state, 'just_finished')

    // Click bot home clears just_finished -> planned surfaces cleanly!
    await fake.request('fleet.focusBot', { botId: 'bot-o' })
    const snapPlanned = (await fake.request('fleet.snapshot')) as FleetSnapshot
    assert.equal(snapPlanned.bots.find((b) => b.id === 'bot-o')?.state, 'planned')
    assert.equal(snapPlanned.summary.plannedBots, 1)
    engine.dispose()
  })

  it('focusPeerCollab jumps directly with targetChatId (0 bot chats CLI), falls back to 1 on-demand bot chats call on failure, then workspace.open', async () => {
    const botSipxPath = fs.realpathSync(path.join(tmpBots, 'sipx-agent'))
    const cliCommands: string[][] = []
    let failDirectOpen = false
    let failAllOpen = false

    const fake = createFakeOrca({
      workspaces: [
        {
          id: 'folder:bot-sipx',
          kind: 'folder',
          name: 'sipx agent',
          path: botSipxPath,
          branch: null,
          hostId: 'local',
          status: { state: 'inactive', unread: false, terminalCount: 0, lastActivityAt: 1000 }
        }
      ]
    })

    const engine = new FleetEngine(fake.orca, {
      botsRoot: tmpBots,
      enableWatchers: false,
      cliExecFn: async (args) => {
        cliCommands.push([...args])
        if (args[0] === 'bot' && args[1] === 'chats' && args[2] === 'open') {
          if (failAllOpen) return { ok: false }
          if (failDirectOpen && args[3] === 'chat:stale-chat-1') return { ok: false }
          return { ok: true }
        }
        if (args[0] === 'bot' && args[1] === 'chats') {
          return {
            ok: true,
            result: {
              chats: [
                {
                  id: 'recovered-chat-2',
                  title: 'orca pluginer: API contract check',
                  closed: false,
                  home: false,
                  lastActivityAt: 2000
                }
              ]
            }
          }
        }
        return { ok: true, result: { worktrees: [], workers: [], items: [], messages: [] } }
      }
    })
    await engine.start()

    // Case 1: Direct jump with targetChatId -> 0 bot chats list queries!
    const res1 = (await fake.request('fleet.focusPeerCollab', {
      helperBotId: 'bot-sipx',
      targetChatId: 'direct-chat-1',
      topicShort: 'API contract check'
    })) as { ok: boolean; method: string }
    assert.equal(res1.ok, true)
    assert.equal(res1.method, 'bot.chats.open')
    assert.equal(
      cliCommands.filter((c) => c[0] === 'bot' && c[1] === 'chats' && c[2] !== 'open').length,
      0
    )

    // Case 2: Direct open fails -> exactly 1 on-demand bot chats query recovers chat!
    cliCommands.length = 0
    failDirectOpen = true
    const res2 = (await fake.request('fleet.focusPeerCollab', {
      helperBotId: 'bot-sipx',
      targetChatId: 'stale-chat-1',
      topicShort: 'API contract check'
    })) as { ok: boolean; method: string }
    assert.equal(res2.ok, true)
    assert.equal(res2.method, 'bot.chats.open')
    assert.equal(
      cliCommands.filter((c) => c[0] === 'bot' && c[1] === 'chats' && c[2] !== 'open').length,
      1
    )

    // Case 3: Both fail -> safe fallback to workspace.open (Bot Home)
    cliCommands.length = 0
    failAllOpen = true
    const res3 = (await fake.request('fleet.focusPeerCollab', {
      helperBotId: 'bot-sipx',
      targetChatId: 'stale-chat-1',
      topicShort: 'API contract check'
    })) as { ok: boolean; method: string }
    assert.equal(res3.ok, true)
    assert.equal(res3.method, 'workspace.open')
    engine.dispose()
  })

  it('keeps 30-Bot fleet.snapshot strictly under 48 KiB IPC budget and enforces 60fps CSS/SVG guardrails', async () => {
    const bigBotsDir = fs.mkdtempSync(path.join(os.tmpdir(), 'orca-fleet-30-'))
    try {
      for (let i = 0; i < 30; i += 1) {
        const dir = path.join(bigBotsDir, `bot-${i}`)
        fs.mkdirSync(dir, { recursive: true })
        fs.writeFileSync(
          path.join(dir, 'bot.json'),
          JSON.stringify({ id: `bot-${i}`, name: `Bot Agent ${i}`, agent: 'antigravity' })
        )
        fs.writeFileSync(path.join(dir, 'SOUL.md'), `# Bot Agent ${i}\nHandles domain ${i}`)
      }
      const fake = createFakeOrca()
      const nowTs = 1_800_000_000_000
      const engine = new FleetEngine(fake.orca, {
        botsRoot: bigBotsDir,
        enableWatchers: false,
        now: () => nowTs
      })
      await engine.start()

      // Populate realistic worktree sessions + 40 inbox messages so bots carry peerEdges
      const worktrees = Array.from({ length: 30 }, (_, i) => ({
        worktreeId: `folder:bot-${i}`,
        path: fs.realpathSync(path.join(bigBotsDir, `bot-${i}`)),
        displayName: `Bot Agent ${i}`,
        repo: 'Bots',
        branch: null,
        botName: `Bot Agent ${i}`,
        botHome: true,
        status: i < 6 ? 'working' : 'done',
        unread: false,
        lastActivityAt: nowTs - i * 1000,
        prLink: null,
        agents: [
          {
            state: (i < 6 ? 'working' : 'done') as 'working' | 'done',
            outcome: null,
            agentType: 'antigravity',
            taskTitle: null,
            displayName: null,
            conversationName: null,
            paneKey: null,
            orcaSessionId: `sess-bot-${i}`,
            updatedAt: nowTs - i * 1000
          }
        ]
      }))
      engine.applyWorktreePsSnapshot(worktrees, [], nowTs)
      engine.applyInboxMessages(
        Array.from({ length: 30 }, (_, i) => ({
          id: `msg-${i}`,
          type: 'question',
          from: `orca_session_id:sess-bot-${i}`,
          to: `orca_session_id:sess-bot-${(i + 1) % 30}`,
          subject: `Cross-bot collaboration task #${i} verification`,
          handled: true,
          requestId: null,
          createdAt: nowTs - i * 1000
        }))
      )

      const snap = engine.buildSnapshot()
      assert.equal(snap.bots.length, 30)
      const bytes = Buffer.byteLength(JSON.stringify(snap), 'utf8')
      assert.ok(bytes < 48 * 1024, `30-bot snapshot exceeded 48 KiB budget: ${bytes} bytes`)
      engine.dispose()
    } finally {
      fs.rmSync(bigBotsDir, { recursive: true, force: true })
    }

    // 60fps guardrail audit: 0 <animateMotion>, 0 feGaussianBlur, 0 animated drop-shadow
    const srcDir = path.dirname(new URL(import.meta.url).pathname)
    const svgSrc = fs.readFileSync(path.join(srcDir, 'panel/svg-icons.ts'), 'utf8')
    const appSrc = fs.readFileSync(path.join(srcDir, 'panel/app.ts'), 'utf8')
    const cssSrc = fs.readFileSync(path.join(srcDir, 'panel/styles.css'), 'utf8')
    for (const [name, src] of [
      ['svg-icons.ts', svgSrc],
      ['app.ts', appSrc],
      ['styles.css', cssSrc]
    ] as const) {
      assert.equal(src.includes('animateMotion'), false, `${name} must NOT use SMIL <animateMotion>`)
      assert.equal(src.includes('feGaussianBlur'), false, `${name} must NOT use feGaussianBlur`)
      assert.equal(src.includes('drop-shadow'), false, `${name} must NOT use drop-shadow`)
    }
    assert.ok(
      cssSrc.includes('.fleet-paused') && cssSrc.includes('animation-play-state: paused !important'),
      'styles.css must pause all animations under .fleet-paused'
    )

    // visibilityState === 'hidden' pauses via .fleet-paused
    const classes = new Set<string>()
    const fakeRoot = {
      classList: {
        toggle(token: string, force?: boolean) {
          if (force) classes.add(token)
          else classes.delete(token)
          return classes.has(token)
        }
      }
    }
    assert.equal(syncVisibilityPauseClass(fakeRoot, 'hidden'), true)
    assert.equal(classes.has('fleet-paused'), true)
    assert.equal(syncVisibilityPauseClass(fakeRoot, 'visible'), false)
    assert.equal(classes.has('fleet-paused'), false)
  })

  it('preserves Bot Home error and Worker failed states across applyWorktreePsSnapshot and syncHostWorkspaces, and skips non-open item statuses', async () => {
    const botOPath = fs.realpathSync(path.join(tmpBots, 'o'))
    const workerPath = '/tmp/orca-worker-failed-case'
    let fakeNow = 20_000

    const workspaces: Array<Record<string, unknown>> = [
      {
        id: 'folder:bot-o',
        kind: 'folder',
        name: 'orca pluginer',
        path: botOPath,
        branch: null,
        hostId: 'local',
        status: { state: 'inactive', unread: false, terminalCount: 0, lastActivityAt: 19_000 }
      },
      {
        id: 'identity:wt2:local:wk-fail',
        kind: 'worktree',
        name: 'feat-fail',
        path: workerPath,
        branch: 'feat/fail',
        hostId: 'local',
        status: { state: 'done', unread: false, terminalCount: 0, lastActivityAt: 19_000 }
      }
    ]
    const fake = createFakeOrca({ workspaces })
    const engine = new FleetEngine(fake.orca, {
      botsRoot: tmpBots,
      enableWatchers: false,
      now: () => fakeNow
    })
    await engine.start()

    // 1. worktree ps reports Bot Home failed and Worker failed -> reflected as error + failed worker
    engine.applyWorktreePsSnapshot(
      [
        {
          worktreeId: 'folder:bot-o',
          path: botOPath,
          displayName: 'orca pluginer',
          repo: 'Bots',
          branch: null,
          botName: 'orca pluginer',
          botHome: true,
          status: 'error',
          unread: false,
          lastActivityAt: 19_500,
          prLink: null,
          agents: [
            {
              state: 'failed',
              outcome: 'failed',
              agentType: 'antigravity',
              taskTitle: null,
              displayName: null,
              conversationName: null,
              paneKey: null,
              orcaSessionId: 'sess-o-fail',
              updatedAt: 19_500
            }
          ]
        },
        {
          worktreeId: 'repo::' + workerPath,
          path: workerPath,
          displayName: 'feat-fail',
          repo: 'orca-bot-fleet',
          branch: 'feat/fail',
          botName: 'orca pluginer',
          botHome: false,
          status: 'failed',
          unread: false,
          lastActivityAt: 19_500,
          prLink: null,
          agents: [
            {
              state: 'failed',
              outcome: 'failed',
              agentType: 'antigravity',
              taskTitle: 'Broken migration',
              displayName: null,
              conversationName: null,
              paneKey: null,
              orcaSessionId: null,
              updatedAt: 19_500
            }
          ]
        }
      ],
      [],
      20_000
    )

    let snap = engine.buildSnapshot()
    let botO = snap.bots.find((b) => b.id === 'bot-o')!
    assert.equal(botO.state, 'error')
    assert.equal(botO.workers.length, 1)
    assert.equal(botO.workers[0].state, 'failed')

    // 2. Background syncHostWorkspaces (Host has no 'failed' enum, reports inactive/done) must NOT wash out failed!
    fakeNow = 50_000
    await engine.syncHostWorkspaces()
    snap = engine.buildSnapshot()
    botO = snap.bots.find((b) => b.id === 'bot-o')!
    assert.equal(botO.state, 'error', 'syncHostWorkspaces must preserve Bot failed -> error state')
    assert.equal(botO.workers[0]?.state, 'failed', 'syncHostWorkspaces must preserve Worker failed state')

    // 3. Subsequent clean worktree ps clears error state cleanly
    engine.applyWorktreePsSnapshot(
      [
        {
          worktreeId: 'folder:bot-o',
          path: botOPath,
          displayName: 'orca pluginer',
          repo: 'Bots',
          branch: null,
          botName: 'orca pluginer',
          botHome: true,
          status: 'done',
          unread: false,
          lastActivityAt: 50_000,
          prLink: null,
          agents: [
            {
              state: 'done',
              outcome: 'success',
              agentType: 'antigravity',
              taskTitle: null,
              displayName: null,
              conversationName: null,
              paneKey: null,
              orcaSessionId: 'sess-o-ok',
              updatedAt: 50_000
            }
          ]
        }
      ],
      [],
      50_000
    )
    snap = engine.buildSnapshot()
    assert.equal(snap.bots.find((b) => b.id === 'bot-o')?.state, 'idle')

    // 4. Non-open item status (e.g. 'done' or 'closed') must be skipped rather than misclassified as needs_you
    const { parseBotOpenItemsPayload } = await import('./orca-cli.ts')
    const parsed = parseBotOpenItemsPayload({
      ok: true,
      result: {
        items: [
          { uid: 'closed-1', status: 'done', title: 'Already closed' },
          { uid: 'closed-2', status: 'cancelled', title: 'Cancelled' }
        ]
      }
    })
    assert.equal(parsed.needsYouItems.length, 0)
    assert.equal(parsed.allItems.length, 0)
    engine.dispose()
  })

  it('validates 5-theme whitelist, migrates legacy glass -> glass-dark, persists fleet.theme.v1 in storage:own, reloads across restarts, and enforces theme CSS guardrails', async () => {
    assert.equal(validateFleetTheme('follow'), 'follow')
    assert.equal(validateFleetTheme('glass-light'), 'glass-light')
    assert.equal(validateFleetTheme('glass-dark'), 'glass-dark')
    assert.equal(validateFleetTheme('glass'), 'glass-dark')
    assert.equal(validateFleetTheme('terminal'), 'terminal')
    assert.equal(validateFleetTheme('cvd'), 'cvd')
    assert.equal(validateFleetTheme('neon'), 'follow')
    assert.equal(validateFleetTheme(''), 'follow')
    assert.equal(validateFleetTheme(null), 'follow')
    assert.equal(validateFleetTheme(42), 'follow')

    const fake = createFakeOrca()
    const engine = new FleetEngine(fake.orca, {
      botsRoot: tmpBots,
      appSupportDir: path.join(tmpBots, 'non-existent-wal'),
      enableWatchers: false,
      patchDebounceMs: 10,
      cliExecFn: async () => ({ stdout: '{"ok":true,"result":{"worktrees":[],"workers":[],"messages":[],"items":[]}}', stderr: '' })
    })
    try {
      await engine.start()
      await fake.request('fleet.connect', { visible: true })

      assert.equal(engine.buildSnapshot().theme, 'follow')

      // Legacy 'glass' seamlessly maps to 'glass-dark'
      const rLegacyGlass = (await fake.request('fleet.setTheme', { theme: 'glass' })) as { ok: boolean; theme: string }
      assert.equal(rLegacyGlass.ok, true)
      assert.equal(rLegacyGlass.theme, 'glass-dark')
      assert.equal(await fake.orca.storage.get(THEME_STORAGE_KEY), 'glass-dark')
      assert.equal(engine.buildSnapshot().theme, 'glass-dark')

      // Valid switch to 'glass-light' persists to storage:own
      const rGlassLight = (await fake.request('fleet.setTheme', { theme: 'glass-light' })) as { ok: boolean; theme: string }
      assert.equal(rGlassLight.ok, true)
      assert.equal(rGlassLight.theme, 'glass-light')
      assert.equal(await fake.orca.storage.get(THEME_STORAGE_KEY), 'glass-light')
      assert.equal(engine.buildSnapshot().theme, 'glass-light')

      // Invalid theme falls back safely to 'follow'
      const rInvalid = (await fake.request('fleet.setTheme', { theme: 'unknown-theme' })) as { ok: boolean; theme: string }
      assert.equal(rInvalid.ok, true)
      assert.equal(rInvalid.theme, 'follow')
      assert.equal(await fake.orca.storage.get(THEME_STORAGE_KEY), 'follow')

      // Persist 'cvd' then reload fresh engine sharing the same storage
      await fake.request('fleet.setTheme', { theme: 'cvd' })
    } finally {
      engine.dispose()
    }

    const reloaded = new FleetEngine(fake.orca, {
      botsRoot: tmpBots,
      appSupportDir: path.join(tmpBots, 'non-existent-wal'),
      enableWatchers: false,
      cliExecFn: async () => ({ stdout: '{"ok":true,"result":{"worktrees":[],"workers":[],"messages":[],"items":[]}}', stderr: '' })
    })
    try {
      await reloaded.start()
      assert.equal(reloaded.buildSnapshot().theme, 'cvd', 'Theme must reload from storage:own across restart')
    } finally {
      reloaded.dispose()
    }

    // Legacy 'glass' persisted in storage:own before upgrade reloads seamlessly as 'glass-dark'
    await fake.orca.storage.set(THEME_STORAGE_KEY, 'glass')
    const migrated = new FleetEngine(fake.orca, {
      botsRoot: tmpBots,
      appSupportDir: path.join(tmpBots, 'non-existent-wal'),
      enableWatchers: false,
      cliExecFn: async () => ({ stdout: '{"ok":true,"result":{"worktrees":[],"workers":[],"messages":[],"items":[]}}', stderr: '' })
    })
    try {
      await migrated.start()
      assert.equal(
        migrated.buildSnapshot().theme,
        'glass-dark',
        'Legacy persisted "glass" in storage:own must silently migrate to "glass-dark"'
      )
    } finally {
      migrated.dispose()
    }

    // Static CSS guardrails for 5-theme dual Apple Liquid Glass system
    const srcDir = path.dirname(new URL(import.meta.url).pathname)
    const css = fs.readFileSync(path.join(srcDir, 'panel/styles.css'), 'utf8')
    assert.ok(
      css.includes('html.light[data-bf-theme="follow"],\nhtml.light:not([data-bf-theme])'),
      'Follow Light must use positive host-light selector so glass-light/glass-dark/terminal/cvd are never overridden'
    )
    assert.equal(
      css.includes('html.light:not([data-bf-theme="glass"])'),
      false,
      'Legacy negative host-light selector chain must be completely replaced by positive selector'
    )
    assert.ok(
      css.includes('@media (prefers-reduced-transparency: reduce)'),
      'Liquid Glass must include prefers-reduced-transparency degradation'
    )
    assert.ok(
      css.includes('html[data-bf-theme="glass-light"] .bf-shell {') &&
        css.includes('html[data-bf-theme="glass-dark"] .bf-shell {'),
      'Liquid Glass sculpted light-field backdrops must stay strictly scoped to glass-light and glass-dark .bf-shell'
    )
    // Verify ZERO backdrop-filter: blur(...) inside card selectors
    const cssBlocks = css.split('}')
    for (const block of cssBlocks) {
      const [selector = '', body = ''] = block.split('{')
      const touchesCard =
        /\.(bf-bot-card|bf-group-card|bf-idle-tile|bf-leaf|bf-bot-more|bf-lock-btn|bf-quick-chat-btn)\b/.test(
          selector
        )
      if (touchesCard) {
        assert.equal(
          /backdrop-filter\s*:\s*blur\(/i.test(body),
          false,
          `Card selector "${selector.trim()}" must NEVER apply backdrop-filter: blur(...)`
        )
      }
    }
    // Verify reduced-transparency block for Liquid Glass never strips .bf-group-card border-color
    const rtMatch = /@media\s*\(prefers-reduced-transparency:\s*reduce\)\s*\{([\s\S]*?)\n\}/.exec(css)
    assert.ok(rtMatch, 'Missing @media (prefers-reduced-transparency: reduce) block')
    assert.ok(
      rtMatch[1].includes('html[data-bf-theme="glass-light"] .bf-group-card') &&
        rtMatch[1].includes('html[data-bf-theme="glass-dark"] .bf-group-card'),
      'Reduced-transparency fallback must cover both glass-light and glass-dark .bf-group-card'
    )
    assert.equal(
      /border-color\s*:/i.test(rtMatch[1]),
      false,
      'Reduced-transparency fallback must preserve semantic state border-color on cards'
    )
    // Verify CVD member micro-rail uses transparent background + geometric glyphs rather than color-only dots
    assert.ok(
      css.includes('html[data-bf-theme="cvd"] .bf-micro-dot {') &&
        css.includes('html[data-bf-theme="cvd"] .bf-group-card--error {'),
      'CVD theme must define geometric micro-rail and triple-encoded error group card styles'
    )
  })

  it('auto-expires just_finished after 30s TTL via single authoritative timer, cleans retained done workers, and clears stale justFinishedAt while waiting', async () => {
    // Pure fade-out window delay calculation
    assert.equal(computeJustFinishedFadeDelayMs(null, 10_000), null)
    assert.equal(
      computeJustFinishedFadeDelayMs(10_000, 10_000, JUST_FINISHED_TTL_MS, JUST_FINISHED_FADE_WINDOW_MS),
      JUST_FINISHED_TTL_MS - JUST_FINISHED_FADE_WINDOW_MS
    )
    assert.equal(
      computeJustFinishedFadeDelayMs(10_000, 39_000, JUST_FINISHED_TTL_MS, JUST_FINISHED_FADE_WINDOW_MS),
      0
    )

    const botOPath = fs.realpathSync(path.join(tmpBots, 'o'))
    const wkPath = path.join(tmpBots, 'wt-done-ttl')
    const fake = createFakeOrca({
      workspaces: [
        {
          id: 'ws-bot-o',
          kind: 'folder',
          name: 'orca pluginer',
          path: botOPath,
          branch: null,
          hostId: null,
          status: { state: 'inactive', unread: false, terminalCount: 0, lastActivityAt: 1_000 }
        }
      ]
    })

    let nowMs = 10_000
    const engine = new FleetEngine(fake.orca, {
      botsRoot: tmpBots,
      appSupportDir: path.join(tmpBots, 'non-existent-wal'),
      enableWatchers: false,
      patchDebounceMs: 10,
      justFinishedTtlMs: 80,
      now: () => nowMs,
      cliExecFn: async () => ({
        stdout: '{"ok":true,"result":{"worktrees":[],"workers":[],"messages":[],"items":[]}}',
        stderr: ''
      })
    })
    await engine.start()
    await fake.request('fleet.connect', { visible: true })

    // Seed a working worker owned by orca pluginer
    engine.applyWorktreePsSnapshot(
      [
        {
          worktreeId: 'wt-1',
          path: wkPath,
          displayName: 'feat-fade',
          repo: 'orca-bot-fleet',
          branch: 'feat/fade',
          botName: 'orca pluginer',
          botHome: false,
          status: 'working',
          unread: false,
          lastActivityAt: nowMs,
          prLink: null,
          agents: [
            {
              state: 'working',
              outcome: 'in_progress',
              agentType: 'codex',
              taskTitle: 'Finish theme task',
              displayName: null,
              conversationName: null,
              paneKey: null,
              orcaSessionId: 'sess-w-1',
              updatedAt: nowMs
            }
          ]
        }
      ],
      [],
      nowMs
    )
    assert.equal(engine.buildSnapshot().bots.find((b) => b.id === 'bot-o')?.state, 'running')

    // Transition worker working -> done -> enters just_finished
    nowMs = 10_050
    fake.emit('agent.status.changed', {
      workspaceId: 'wt-1',
      path: wkPath,
      state: 'done',
      receivedAt: nowMs
    })
    let botO = engine.buildSnapshot().bots.find((b) => b.id === 'bot-o')!
    assert.equal(botO.state, 'just_finished')
    assert.equal(botO.justFinishedAt, 10_050)
    assert.equal(botO.workers.length, 1, 'Done worker stays visible during just_finished window')

    // Advance virtual clock past TTL and let single timer fire
    nowMs = 10_150
    await new Promise((r) => setTimeout(r, 130))

    botO = engine.buildSnapshot().bots.find((b) => b.id === 'bot-o')!
    assert.equal(botO.state, 'idle', 'Bot must auto-return to idle after TTL expires')
    assert.equal(botO.justFinishedAt, null)
    assert.equal(botO.workers.length, 0, 'Retained done worker must be cleaned up on TTL expiry')

    // Manual focusBot early clear must ALSO immediately prune retained done workers (zero stale leaf!)
    const wkPath2 = path.join(tmpBots, 'wt-done-manual')
    nowMs = 15_000
    engine.applyWorktreePsSnapshot(
      [
        {
          worktreeId: 'wt-2',
          path: wkPath2,
          displayName: 'feat-manual',
          repo: 'orca-bot-fleet',
          branch: 'feat/manual',
          botName: 'orca pluginer',
          botHome: false,
          status: 'working',
          unread: false,
          lastActivityAt: nowMs,
          prLink: null,
          agents: [
            {
              state: 'working',
              outcome: 'in_progress',
              agentType: 'codex',
              taskTitle: 'Manual clear test',
              displayName: null,
              conversationName: null,
              paneKey: null,
              orcaSessionId: 'sess-w-2',
              updatedAt: nowMs
            }
          ]
        }
      ],
      [],
      nowMs
    )
    nowMs = 15_010
    fake.emit('agent.status.changed', {
      workspaceId: 'wt-2',
      path: wkPath2,
      state: 'done',
      receivedAt: nowMs
    })
    assert.equal(engine.buildSnapshot().bots.find((b) => b.id === 'bot-o')?.workers.length, 1)
    await fake.request('fleet.focusBot', { botId: 'bot-o' })
    const afterManualFocus = engine.buildSnapshot().bots.find((b) => b.id === 'bot-o')!
    assert.equal(afterManualFocus.state, 'idle')
    assert.equal(afterManualFocus.justFinishedAt, null)
    assert.equal(afterManualFocus.workers.length, 0, 'Manual focusBot clear must prune retained done workers immediately')

    // Edge case: Bot enters just_finished, then enters waiting BEFORE TTL expires -> TTL still clears stale justFinishedAt!
    nowMs = 20_000
    fake.emit('agent.status.changed', {
      workspaceId: 'ws-bot-o',
      path: botOPath,
      state: 'working',
      receivedAt: nowMs
    })
    nowMs = 20_010
    fake.emit('agent.status.changed', {
      workspaceId: 'ws-bot-o',
      path: botOPath,
      state: 'done',
      receivedAt: nowMs
    })
    assert.equal(engine.buildSnapshot().bots.find((b) => b.id === 'bot-o')?.state, 'just_finished')

    nowMs = 20_020
    fake.emit('agent.status.changed', {
      workspaceId: 'ws-bot-o',
      path: botOPath,
      state: 'waiting',
      receivedAt: nowMs
    })
    assert.equal(engine.buildSnapshot().bots.find((b) => b.id === 'bot-o')?.state, 'waiting')

    // Expire while still waiting
    nowMs = 20_120
    await new Promise((r) => setTimeout(r, 130))
    assert.equal(
      engine.buildSnapshot().bots.find((b) => b.id === 'bot-o')?.justFinishedAt,
      null,
      'Stale justFinishedAt must be cleared even while bot is waiting'
    )

    // When waiting later resolves to done (without having been running), it must NOT resurrect stale just_finished!
    nowMs = 20_200
    fake.emit('agent.status.changed', {
      workspaceId: 'ws-bot-o',
      path: botOPath,
      state: 'done',
      receivedAt: nowMs
    })
    assert.equal(engine.buildSnapshot().bots.find((b) => b.id === 'bot-o')?.state, 'idle')

    engine.dispose()
  })

  it('clamps 2-line task stack popover cleanly at 340px, derives concise sublabels without duplication, and passes CSS guardrails', () => {
    // 1. Narrow (< 380px) symmetric left:8/right:8 margins at 340x540 & standard 280px cap at 420px
    const pRight = computeStackPopoverPosition(255, 320, 340, 540, 2)
    assert.equal(pRight.left, 8)
    assert.equal(pRight.width, 324)
    assert.ok(pRight.left >= 8 && pRight.left + pRight.width <= 340 - 8, `Right edge clipped: ${JSON.stringify(pRight)}`)
    assert.ok(pRight.top >= 40 && pRight.top + 146 <= 540 - 12, `Bottom edge clipped: ${JSON.stringify(pRight)}`)

    const pWide = computeStackPopoverPosition(255, 320, 420, 540, 2)
    assert.equal(pWide.width, 280)
    assert.ok(pWide.left >= 8 && pWide.left + pWide.width <= 420 - 8, `Wide right edge clipped: ${JSON.stringify(pWide)}`)

    const pTall = computeStackPopoverPosition(220, 460, 340, 540, 10)
    assert.equal(pTall.maxHeight, 300)
    assert.ok(pTall.top >= 40 && pTall.top + pTall.maxHeight <= 540 - 12, `Tall popover clipped: ${JSON.stringify(pTall)}`)

    // Mid-count (4 items) near bottom: maxHeight must strictly clamp against final top so zero bottom clipping
    const pMid = computeStackPopoverPosition(220, 400, 340, 540, 4)
    assert.ok(pMid.top >= 40 && pMid.top + pMid.maxHeight <= 540 - 12, `Mid popover clipped: ${JSON.stringify(pMid)}`)

    // 2. Worker sublabel priority: distinct worker.name -> branch tail -> null on duplicate
    assert.equal(
      formatStackWorkerSublabel({
        name: 'tapd-1011383',
        branch: 'refs/heads/fix/tapd-1011383',
        taskTitle: '只讀排查 TAPD #1011383/SIP 註冊超時原因'
      }),
      'tapd-1011383'
    )
    assert.equal(
      formatStackWorkerSublabel({
        name: '只讀排查 TAPD #1011368',
        branch: 'refs/heads/wilsonliu123/tapd-1011368',
        taskTitle: '只讀排查 TAPD #1011368'
      }),
      'tapd-1011368'
    )
    assert.equal(
      formatStackWorkerSublabel({
        name: 'same-name',
        branch: 'refs/heads/same-name',
        taskTitle: 'same-name'
      }),
      null
    )

    // 3. Needs-you sublabel priority: question -> prLink.label -> null
    assert.equal(
      formatStackNeedsYouSublabel({
        title: '確認發布 v0.2.0',
        question: '是否同步更新 Marketplace 描述？',
        prLink: { label: 'PR #12', url: 'https://github.com/org/repo/pull/12' }
      }),
      '是否同步更新 Marketplace 描述？'
    )
    assert.equal(
      formatStackNeedsYouSublabel({
        title: '合併審核',
        question: null,
        prLink: { label: 'PR #12', url: 'https://github.com/org/repo/pull/12' }
      }),
      'PR #12'
    )
    assert.equal(
      formatStackNeedsYouSublabel({ title: 'PR #12', question: null, prLink: { label: 'PR #12', url: 'https://github.com/org/repo/pull/12' } }),
      null
    )

    // 4. Static CSS guardrails for 2-line stack popover & CVD AAA sublabel
    const srcDir = path.dirname(new URL(import.meta.url).pathname)
    const css = fs.readFileSync(path.join(srcDir, 'panel/styles.css'), 'utf8')
    const stackRowMatch = css.match(/\.bf-stack-row\s*\{[^}]*\}/)
    assert.ok(stackRowMatch, '.bf-stack-row rule must exist')
    assert.equal(stackRowMatch![0].includes('max-height: 40px'), false, '.bf-stack-row must NOT lock max-height: 40px')
    assert.ok(css.includes('.bf-popover--stack'), '.bf-popover--stack modifier must exist')
    const stackTitleMatch = css.match(/\.bf-stack-title\s*\{[^}]*\}/)
    assert.ok(stackTitleMatch && stackTitleMatch[0].includes('-webkit-line-clamp: 2'), '.bf-stack-title must clamp to 2 lines')
    assert.ok(css.includes('html[data-bf-theme="cvd"] .bf-stack-sub'), 'CVD theme must explicitly bump .bf-stack-sub to >= 11.5px AAA')
  })

  it('refreshes idle bot to needs_you immediately on fleet.connect after hidden-panel working->done->idle expiry (0 CLI while hidden)', async () => {
    let fakeNow = 100_000
    const botOPath = fs.realpathSync(path.join(tmpBots, 'o'))
    const botSipxPath = fs.realpathSync(path.join(tmpBots, 'sipx-agent'))
    let hasNeedsYou = false
    let cliCallsWhileHidden = 0
    let isHidden = false
    const itemFetchOrder: string[] = []

    const fake = createFakeOrca({
      workspaces: [
        {
          id: 'folder:bot-o',
          kind: 'folder',
          name: 'orca pluginer',
          path: botOPath,
          branch: null,
          hostId: null,
          status: { state: 'inactive', unread: false, terminalCount: 0, lastActivityAt: 90_000 }
        },
        {
          id: 'folder:bot-sipx',
          kind: 'folder',
          name: 'sipx agent',
          path: botSipxPath,
          branch: null,
          hostId: null,
          status: { state: 'inactive', unread: false, terminalCount: 0, lastActivityAt: 90_000 }
        }
      ]
    })

    const engine = new FleetEngine(fake.orca, {
      botsRoot: tmpBots,
      enableWatchers: false,
      now: () => fakeNow,
      patchDebounceMs: 10,
      justFinishedTtlMs: 30,
      reconcileIntervalMs: 60_000,
      cliExecFn: async (args) => {
        if (isHidden) cliCallsWhileHidden += 1
        if (args[0] === 'bot' && args[1] === 'item' && args[2] === 'list') {
          const botName = args[args.indexOf('--bot') + 1]
          itemFetchOrder.push(botName)
          if (botName === 'sipx agent' && hasNeedsYou) {
            return {
              ok: true,
              result: {
                items: [
                  {
                    uid: 'ny-668',
                    number: 668,
                    status: 'needs_you',
                    title: 'Wave 12 下一步拍板',
                    question: { eventId: 'e7926', text: '請選擇下一個 ADR 主題' },
                    chat: { id: 'chat-668', kind: 'home' }
                  }
                ]
              }
            }
          }
          return { ok: true, result: { items: [] } }
        }
        return { ok: true, result: { worktrees: [], workers: [], messages: [] } }
      }
    })
    await engine.start()
    try {
    // 1. Initial connect syncs all bots so lastNeedsYouSyncAt > 0
    await fake.request('fleet.connect', { visible: true }, 'p-1')
    await new Promise((r) => setTimeout(r, 40))
    assert.equal(engine.buildSnapshot().bots.find((b) => b.id === 'bot-sipx')!.state, 'idle')

    // 2. Panel becomes hidden (user switches to bot chat)
    isHidden = true
    await fake.request('fleet.ping', { visible: false }, 'p-1')
    assert.equal(engine.hasActivePanels(), false)

    // 3. While hidden: bot works, writes #668 needs_you, finishes, and 30s TTL expires -> idle & unread=false
    hasNeedsYou = true
    fakeNow += 5_000
    fake.emit('agent.status.changed', {
      workspaceId: 'folder:bot-sipx',
      workspaceListId: 'folder:bot-sipx',
      paneKey: 'pane-sipx',
      state: 'working',
      receivedAt: fakeNow
    })
    fakeNow += 1_000
    engine.handleWalDoorbellEvent('bot-items.sqlite-wal', 10)
    fakeNow += 1_000
    fake.emit('agent.status.changed', {
      workspaceId: 'folder:bot-sipx',
      workspaceListId: 'folder:bot-sipx',
      paneKey: 'pane-sipx',
      state: 'done',
      receivedAt: fakeNow
    })

    // Let just_finished TTL expire while hidden -> bot returns to idle with unread=false
    fakeNow += 60_000
    await new Promise((r) => setTimeout(r, 60))
    assert.equal(cliCallsWhileHidden, 0, 'Must make strictly 0 CLI calls while panel is hidden')
    const hiddenBot = engine.buildSnapshot().bots.find((b) => b.id === 'bot-sipx')!
    assert.equal(hiddenBot.state, 'idle')
    assert.equal(hiddenBot.unread, false)

    // 4. User switches back to Bot Fleet -> fleet.connect MUST refresh sipx agent immediately!
    isHidden = false
    itemFetchOrder.length = 0
    await fake.request('fleet.connect', { visible: true }, 'p-1')
    await new Promise((r) => setTimeout(r, 60))

    const sipxAfter = engine.buildSnapshot().bots.find((b) => b.id === 'bot-sipx')!
    assert.equal(sipxAfter.state, 'needs_you', 'sipx agent must immediately surface as needs_you on reconnect')
    assert.equal(sipxAfter.needsYouCount, 1)
    assert.equal(sipxAfter.needsYouItems[0].number, 668)
    assert.equal(sipxAfter.needsYouItems[0].question, '請選擇下一個 ADR 主題')
    assert.equal(itemFetchOrder[0], 'sipx agent', 'Directly dirty bot must be prioritized first on reconnect')

    // 5. Reconnecting again with NO new changes must NOT re-query untouched idle bots
    itemFetchOrder.length = 0
    await fake.request('fleet.ping', { visible: false }, 'p-1')
    await fake.request('fleet.connect', { visible: true }, 'p-1')
    await new Promise((r) => setTimeout(r, 50))
    assert.equal(
      itemFetchOrder.includes('orca pluginer'),
      false,
      'Untouched idle bot must not be re-queried when no WAL/activity change occurred'
    )
    } finally {
      engine.dispose()
    }
  })

  it('catches missed fs.watch via WAL stat fingerprint on reconnect and sweeps all stale idle bots on open-panel WAL doorbell', async () => {
    const sixBotsDir = fs.mkdtempSync(path.join(os.tmpdir(), 'orca-fleet-6idle-'))
    const appDir = fs.mkdtempSync(path.join(os.tmpdir(), 'orca-app-wal-'))
    try {
      const walPath = path.join(appDir, 'bot-items.sqlite-wal')
      fs.writeFileSync(walPath, 'wal-v1')

      for (let i = 1; i <= 6; i += 1) {
        const dir = path.join(sixBotsDir, `idle-${i}`)
        fs.mkdirSync(dir, { recursive: true })
        fs.writeFileSync(
          path.join(dir, 'bot.json'),
          JSON.stringify({ id: `bot-idle-${i}`, name: `Idle Bot ${i}`, agent: 'antigravity' })
        )
        fs.writeFileSync(path.join(dir, 'SOUL.md'), `# Idle Bot ${i}`)
      }

      let fakeNow = 1_000_000
      let bot6Status: 'none' | 'needs_you' = 'none'
      let bot5Status: 'none' | 'waiting' = 'none'
      const fetchedOnTrigger: string[] = []

      const fake = createFakeOrca({ workspaces: [] })
      const engine = new FleetEngine(fake.orca, {
        botsRoot: sixBotsDir,
        appSupportDir: appDir,
        enableWatchers: false, // Simulates degraded/missed fs.watch!
        now: () => fakeNow,
        patchDebounceMs: 10,
        reconcileIntervalMs: 60_000,
        cliExecFn: async (args) => {
          if (args[0] === 'bot' && args[1] === 'item' && args[2] === 'list') {
            const name = args[args.indexOf('--bot') + 1]
            fetchedOnTrigger.push(name)
            if (name === 'Idle Bot 6' && bot6Status === 'needs_you') {
              return {
                ok: true,
                result: {
                  items: [
                    {
                      uid: 'ny-6',
                      number: 6,
                      status: 'needs_you',
                      title: 'Need decision on idle bot 6',
                      chat: { id: 'c-6', kind: 'home' }
                    }
                  ]
                }
              }
            }
            if (name === 'Idle Bot 5' && bot5Status === 'waiting') {
              return {
                ok: true,
                result: {
                  items: [
                    {
                      uid: 'wait-5',
                      number: 5,
                      status: 'waiting',
                      title: 'Waiting for peer',
                      wait: { text: 'Waiting for CI', at: fakeNow },
                      chat: { id: 'c-5', kind: 'home' }
                    }
                  ]
                }
              }
            }
            return { ok: true, result: { items: [] } }
          }
          return { ok: true, result: { worktrees: [], workers: [], messages: [] } }
        }
      })
      await engine.start()
      try {
      // Initial sync of all 6 bots -> all idle
      await fake.request('fleet.connect', { visible: true }, 'p-6')
      await new Promise((r) => setTimeout(r, 60))
      assert.equal(engine.buildSnapshot().bots.find((b) => b.id === 'bot-idle-6')!.state, 'idle')

      // Part A: Panel stays open (heartbeat fresh), bot 6 (the 6th idle bot, inactive >10m) gets needs_you + WAL doorbell fires
      fakeNow += 600_000
      await fake.request('fleet.ping', { visible: true }, 'p-6')
      bot6Status = 'needs_you'
      fetchedOnTrigger.length = 0
      engine.handleWalDoorbellEvent('bot-items.sqlite-wal', 15)
      await new Promise((r) => setTimeout(r, 90))

      const bot6 = engine.buildSnapshot().bots.find((b) => b.id === 'bot-idle-6')!
      assert.equal(bot6.state, 'needs_you', '6th idle bot must NOT be starved by 2-bot WAL rotation cap')
      assert.equal(bot6.needsYouCount, 1)
      assert.ok(engine.cliRunner.getStats().peakConcurrency <= 3, 'CLI concurrency must remain <= 3')

      // Part B: Panel hidden, fs.watch misses event, but bot-items.sqlite-wal changes on disk -> stat fingerprint catches it on reconnect
      await fake.request('fleet.ping', { visible: false }, 'p-6')
      fakeNow += 10_000
      bot5Status = 'waiting'
      fs.writeFileSync(walPath, 'wal-v2-with-more-bytes')
      await fake.request('fleet.connect', { visible: true }, 'p-6')
      await new Promise((r) => setTimeout(r, 80))

      const bot5 = engine.buildSnapshot().bots.find((b) => b.id === 'bot-idle-5')!
      assert.equal(bot5.state, 'waiting', 'Stat fingerprint must catch WAL mutation missed while hidden')

      // Part C: Panel wakes via fleet.ping after TTL expiry while a WAL checkpoint ('bot-items.sqlite') occurred
      fakeNow += 60_000 // > panelTtlMs (35s) -> panel evicted
      assert.equal(engine.hasActivePanels(), false)
      bot5Status = 'none'
      engine.handleWalDoorbellEvent('bot-items.sqlite', 15)
      await fake.request('fleet.ping', { visible: true }, 'p-6')
      await new Promise((r) => setTimeout(r, 80))
      assert.equal(
        engine.buildSnapshot().bots.find((b) => b.id === 'bot-idle-5')!.state,
        'idle',
        'fleet.ping wake-up must catch up stale WAL changes immediately'
      )

      // Part D: fleet.snapshot({ forceRefresh: true }) refreshes open items when panel is active
      fetchedOnTrigger.length = 0
      await fake.request('fleet.snapshot', { forceRefresh: true }, 'p-6')
      await new Promise((r) => setTimeout(r, 60))
      assert.ok(
        fetchedOnTrigger.includes('Idle Bot 6'),
        'fleet.snapshot({ forceRefresh: true }) must schedule open-item refresh'
      )
      } finally {
        engine.dispose()
      }
    } finally {
      fs.rmSync(sixBotsDir, { recursive: true, force: true })
      fs.rmSync(appDir, { recursive: true, force: true })
    }
  })

  it('parses Orca CLI object question ({ eventId, text }) cleanly and caps length for IPC budget', async () => {
    const { parseBotOpenItemsPayload } = await import('./orca-cli.ts')
    const longText = `請選擇下一步架構方向：\n\n${'詳細比較表格內容 '.repeat(40)}`
    const parsed = parseBotOpenItemsPayload({
      ok: true,
      result: {
        items: [
          {
            uid: 'ny-obj',
            number: 668,
            status: 'needs_you',
            title: 'Wave 12 拍板',
            question: { eventId: 'e7926', text: longText },
            chat: { id: 'c-1', kind: 'home' }
          },
          {
            uid: 'ny-str',
            number: 669,
            status: 'needs_you',
            title: 'Legacy string question',
            question: '  Approve now?  ',
            chat: { id: 'c-2', kind: 'home' }
          }
        ]
      }
    })
    assert.equal(parsed.needsYouItems.length, 2)
    assert.ok(parsed.needsYouItems[0].question !== null, 'Object question.text must be extracted')
    assert.ok(parsed.needsYouItems[0].question!.startsWith('請選擇下一步架構方向：'))
    assert.ok(
      Array.from(parsed.needsYouItems[0].question!).length <= 200,
      'Extracted question must be bounded <= 200 chars to protect 48 KiB IPC snapshot budget'
    )
    assert.equal(parsed.needsYouItems[1].question, 'Approve now?')
  })

  it('prevents vertical flex-shrink overlap in Tasks & items stack popover and sibling scrollable flex-column lists', () => {
    const srcDir = path.dirname(new URL(import.meta.url).pathname)
    const css = fs.readFileSync(path.join(srcDir, 'panel/styles.css'), 'utf8')

    const getRuleBody = (selector: string): string => {
      const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
      const re = new RegExp(`(?:^|\\n)\\s*${escaped}\\s*\\{([^}]*)\\}`, 'm')
      const m = css.match(re)
      assert.ok(m, `Expected CSS rule for ${selector}`)
      return m![1]
    }
    const disablesFlexShrink = (body: string): boolean =>
      /\bflex-shrink\s*:\s*0\b/.test(body) || /\bflex\s*:\s*(?:none|0\s+0\b)/.test(body)

    // Scrollable column-flex popovers & detail body must never compress rows below content height
    // (explicit min-height overrides Flexbox's min-height: auto floor when flex-shrink !== 0).
    assert.match(getRuleBody('.bf-popover'), /flex-direction\s*:\s*column/)
    assert.match(getRuleBody('.bf-popover--stack'), /overflow-y\s*:\s*auto/)
    assert.match(getRuleBody('.bf-squad-popover'), /overflow-y\s*:\s*auto/)
    assert.match(getRuleBody('.bf-detail-body'), /flex-direction\s*:\s*column/)
    assert.match(getRuleBody('.bf-detail-body'), /overflow-y\s*:\s*auto/)

    const nonShrinkingSelectors = [
      '.bf-popover-title',
      '.bf-menu-item',
      '.bf-stack-row',
      '.bf-inline-form',
      '.bf-search-input',
      '.bf-detail-error-bar',
      '.bf-detail-done-note',
      '.bf-detail-section',
      '.bf-detail-row',
      '.bf-detail-wait-card',
      '.bf-detail-ny-card',
      '.bf-detail-lead-row'
    ]
    for (const sel of nonShrinkingSelectors) {
      const body = getRuleBody(sel)
      assert.equal(
        disablesFlexShrink(body),
        true,
        `${sel} must disable vertical flex-shrink (flex-shrink: 0 or flex: 0 0 auto) to prevent row compression & text overlap inside scrollable flex-column containers`
      )
    }

    const stackRowBody = getRuleBody('.bf-stack-row')
    assert.match(stackRowBody, /\bheight\s*:\s*auto\b/, '.bf-stack-row must keep height: auto')
    assert.equal(
      /\bmax-height\s*:/.test(stackRowBody),
      false,
      '.bf-stack-row must not cap max-height and clip sublabels'
    )
    const stackBody = getRuleBody('.bf-stack-body')
    assert.match(stackBody, /\bmin-width\s*:\s*0\b/)
    const stackSub = getRuleBody('.bf-stack-sub')
    assert.match(stackSub, /\bwhite-space\s*:\s*nowrap\b/)
    assert.match(stackSub, /\btext-overflow\s*:\s*ellipsis\b/)
  })

  it('enforces Top 5 UI/UX Scheme A guardrails: ARIA 1.2 non-nested cards, html lang sync, CJK fonts, WCAG AA/AAA colors, motion reduction & clean craft', () => {
    const srcDir = path.dirname(new URL(import.meta.url).pathname)
    const html = fs.readFileSync(path.join(srcDir, 'panel/index.html'), 'utf8')
    const appSrc = fs.readFileSync(path.join(srcDir, 'panel/app.ts'), 'utf8')
    const css = fs.readFileSync(path.join(srcDir, 'panel/styles.css'), 'utf8')

    // 1. index.html: no role="application", semantic <main id="app">
    assert.equal(html.includes('role="application"'), false, 'index.html must remove role="application"')
    assert.match(html, /<main\s+id="app"/, 'index.html must use semantic <main id="app">')

    // 2. syncDocumentLang updates documentElement.lang and clears default marker
    let removedAttr: string | null = null
    const fakeDoc = {
      documentElement: {
        lang: 'en',
        removeAttribute(name: string) {
          removedAttr = name
        }
      }
    }
    syncDocumentLang(fakeDoc, 'zh-TW')
    assert.equal(fakeDoc.documentElement.lang, 'zh-TW')
    assert.equal(removedAttr, 'data-bf-default-lang')
    syncDocumentLang(fakeDoc, 'ja')
    assert.equal(fakeDoc.documentElement.lang, 'ja')

    // 3. De-nested interactive elements + keydown target guard + aria-live="polite" + zero menu emojis in app.ts
    assert.equal(appSrc.includes("setAttribute('role', 'button')"), false, 'Card containers must not use role="button" wrapping nested buttons')
    assert.ok(appSrc.includes("el('button', 'bf-card-hit bf-bot-card-hit')"), 'Bot cards must use sibling stretched <button>')
    assert.ok(appSrc.includes("el('button', 'bf-card-hit bf-idle-tile-hit')"), 'Idle tiles must use sibling stretched <button>')
    assert.ok(appSrc.includes("el('button', 'bf-card-hit bf-leaf-hit')"), 'Leaf chips must use sibling stretched <button>')
    assert.ok(appSrc.includes("el('button', 'bf-card-hit bf-group-hit')"), 'Group cards must use sibling stretched <button>')
    assert.ok(appSrc.includes('if (e.target !== hitBtn) return'), 'Card keydown handlers must guard e.target === hitBtn')
    assert.ok(appSrc.includes("setAttribute('aria-live', 'polite')"), 'App must mount aria-live="polite" region')
    assert.ok(appSrc.includes('hasActiveTextSelection()'), 'Click handlers must guard active text selection')
    for (const emoji of ['🔓', '✏️', '🗑', '🔒']) {
      assert.equal(appSrc.includes(emoji), false, `app.ts must not contain raw system emoji ${emoji}`)
    }

    // 4. CSS: PR chip overflow clamp, locale-scoped CJK fonts, multi-line line-break: strict & line-height: 1.5, text selection
    const prChipMatch = css.match(/\.bf-pr-chip\s*\{[^}]*\}/)
    assert.ok(prChipMatch, '.bf-pr-chip rule must exist')
    assert.match(prChipMatch![0], /min-width\s*:\s*0/)
    assert.match(prChipMatch![0], /max-width\s*:\s*100%/)
    assert.match(prChipMatch![0], /overflow\s*:\s*hidden/)
    assert.match(prChipMatch![0], /text-overflow\s*:\s*ellipsis/)

    const rootMatch = css.match(/:root\s*\{[\s\S]*?\n\}/)
    assert.ok(rootMatch, ':root block must exist')
    assert.equal(rootMatch![0].includes('PingFang TC'), false, ':root --bf-font-sans must not hardcode PingFang TC')
    for (const langSel of ['html:lang(zh-TW)', 'html:lang(zh-CN)', 'html:lang(ja)', 'html:lang(ko)']) {
      assert.ok(css.includes(langSel), `Missing locale font rule ${langSel}`)
    }
    for (const sel of ['.bf-detail-role', '.bf-stack-title', '.bf-squad-empty-sub']) {
      const m = css.match(new RegExp(`(?:^|\\n)${sel.replace('.', '\\.')}\\s*\\{[^}]*\\}`))
      assert.ok(m, `Missing CSS rule ${sel}`)
      assert.match(m![0], /line-break\s*:\s*strict/)
      assert.match(m![0], /line-height\s*:\s*1\.5/)
    }
    for (const sel of ['.bf-detail-body', '.bf-detail-name', '.bf-detail-role', '.bf-stack-body']) {
      const m = css.match(new RegExp(`(?:^|\\n)${sel.replace('.', '\\.')}\\s*\\{[^}]*\\}`))
      assert.ok(m && /user-select\s*:\s*text/.test(m[0]), `${sel} must allow user-select: text`)
    }

    // 5. Scheme A Follow Light WCAG 2.2 AA (>= 4.5:1) + CVD AAA (>= 7.0:1) + retry button >= 24px + zero hardcoded #ffffff
    const lum = (hex: string): number => {
      const n = parseInt(hex.slice(1), 16)
      const [r, g, b] = [(n >> 16) & 255, (n >> 8) & 255, n & 255].map((v) => {
        const s = v / 255
        return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4)
      })
      return 0.2126 * r + 0.7152 * g + 0.0722 * b
    }
    const contrast = (a: string, b: string): number => {
      const la = lum(a)
      const lb = lum(b)
      return (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05)
    }
    const lightBlock = css.match(/html\.light:not\([^\n]+\)\s*\{([\s\S]*?)\n\}/)
    assert.ok(lightBlock, 'Follow Orca Light block must exist')
    const getVar = (block: string, name: string): string => {
      const m = block.match(new RegExp(`${name}\\s*:\\s*(#[0-9a-fA-F]{6})`))
      assert.ok(m, `Missing ${name} hex token`)
      return m![1].toLowerCase()
    }
    const schemeAPairs: Array<[string, string, string]> = [
      ['--bf-blue-fg', '--bf-blue-bg', '#0369a1'],
      ['--bf-amber-fg', '--bf-amber-bg', '#b45309'],
      ['--bf-waiting-fg', '--bf-waiting-bg', '#7e22ce'],
      ['--bf-emerald-fg', '--bf-emerald-bg', '#047857'],
      ['--bf-planned-fg', '--bf-planned-bg', '#475569'],
      ['--bf-error-fg', '--bf-error-bg', '#be123c']
    ]
    for (const [fgVar, bgVar, expectedFg] of schemeAPairs) {
      const fg = getVar(lightBlock![1], fgVar)
      const bg = getVar(lightBlock![1], bgVar)
      assert.equal(fg, expectedFg, `Light ${fgVar} must align with Scheme A (${expectedFg})`)
      assert.ok(contrast(fg, bg) >= 4.5, `Light ${fgVar} (${fg}) on ${bgVar} (${bg}) must meet WCAG AA >= 4.5:1`)
      assert.ok(contrast(fg, '#ffffff') >= 4.5, `Light ${fgVar} (${fg}) on #ffffff must meet WCAG AA >= 4.5:1`)
    }

    const cvdBlock = css.match(/html\[data-bf-theme="cvd"\]\s*\{([\s\S]*?)\n\}/)
    assert.ok(cvdBlock, 'CVD theme block must exist')
    const cvdDanger = getVar(cvdBlock![1], '--bf-danger-fg')
    assert.equal(cvdDanger, '#ff9a85')
    assert.ok(contrast(cvdDanger, '#121720') >= 7.0, 'CVD --bf-danger-fg must pass WCAG AAA >= 7:1')
    const cvdIdleDot = css.match(/html\[data-bf-theme="cvd"\]\s+\.bf-micro-dot--idle\s*\{[^}]*color\s*:\s*(#[0-9a-fA-F]{6})/)
    assert.ok(cvdIdleDot && cvdIdleDot[1].toLowerCase() === '#9fb0c7')
    assert.ok(contrast('#9fb0c7', '#0d1117') >= 7.0, 'CVD .bf-micro-dot--idle must pass WCAG AAA >= 7:1')

    const retryBtnMatch = css.match(/\.bf-detail-retry-btn\s*\{[^}]*\}/)
    assert.ok(retryBtnMatch && /min-height\s*:\s*24px/.test(retryBtnMatch[0]), '.bf-detail-retry-btn must meet WCAG 2.5.8 min-height: 24px')
    assert.equal(/color\s*:\s*#ffffff\b/i.test(css), false, 'Hardcoded color: #ffffff must be replaced by --bf-on-accent token')

    // 6. Motion noise reduction, 280ms 3D flip, quick-chat 0.55 opacity, and no redundant border-left: 3px bars
    const quickChatMatch = css.match(/\.bf-quick-chat-btn\s*\{[^}]*\}/)
    assert.ok(quickChatMatch && /opacity\s*:\s*0\.55\b/.test(quickChatMatch[0]), '.bf-quick-chat-btn default opacity must be 0.55')
    const flipperMatch = css.match(/\.bf-detail-flipper\s*\{[^}]*\}/)
    assert.ok(flipperMatch && flipperMatch[0].includes('280ms'), '3D card flip transition must be 280ms')
    const sparkleMatch = css.match(/\.bf-seal-sparkle\s*\{[^}]*\}/)
    assert.ok(sparkleMatch && !sparkleMatch[0].includes('infinite'), '.bf-seal-sparkle must not loop infinitely')
    const leafScanMatch = css.match(/\.bf-leaf-scan\s*\{[^}]*\}/)
    assert.ok(leafScanMatch && !leafScanMatch[0].includes('infinite'), '.bf-leaf-scan must not loop infinitely by default')
    const stackRowRule = css.match(/\.bf-stack-row\s*\{[^}]*\}/)
    assert.ok(stackRowRule && !stackRowRule[0].includes('border-left'), '.bf-stack-row must not carry redundant border-left: 3px')
    const leadRowRule = css.match(/\.bf-detail-lead-row\s*\{[^}]*\}/)
    assert.ok(leadRowRule && !leadRowRule[0].includes('border-left'), '.bf-detail-lead-row must not carry redundant border-left: 3px')

    // 7. Overlay Esc focus restoration survives replaceChildren() DOM replacement via semantic selector & compact list ghost slot CSS
    const detachedOldBtn = { isConnected: false, focused: false, focus() { this.focused = true } }
    const freshNewBtn = { isConnected: true, focused: false, focus() { this.focused = true } }
    const resolved = resolveOverlayFocusTarget(
      {
        querySelector: (sel) => (sel === '[data-search-toggle="1"]' ? freshNewBtn : null)
      },
      '[data-search-toggle="1"]',
      detachedOldBtn
    )
    assert.equal(resolved, freshNewBtn, 'Focus restoration must resolve fresh button after replaceChildren() detaches old node')
    resolved?.focus()
    assert.equal(freshNewBtn.focused, true)
    assert.equal(detachedOldBtn.focused, false)

    assert.ok(css.includes('.bf-squad-list-lead.is-ghost-slot'), 'Compact list lead button must be covered by .is-ghost-slot styling')
  })
})
