import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { after, before, describe, it } from 'node:test'
import type { OrcaWorkerApi, PluginEventName, PluginEvents } from 'orca/worker'
import { BoundedCliRunner } from './orca-cli.ts'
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
})
