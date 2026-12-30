import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { describe, it } from 'node:test'
import type { OrcaWorkerApi } from 'orca/worker'
import {
  BoundedCliRunner,
  openPluginPanelLocal,
  resolvePluginKeyLocal
} from './orca-cli.ts'
import { SUPPORTED_LOCALES } from './panel/i18n.ts'
import {
  type StatusBarRenderPayload,
  computeStatusBarView,
  normalizeStatusBarLocale
} from './status-bar.ts'
import { FleetEngine } from './worker.ts'

describe('status-bar unit helpers: pluginKey resolution, openPluginPanelLocal, and edge guards', () => {
  it('resolvePluginKeyLocal finds local.bot-fleet when id is null and prefers running plugin', async () => {
    const calls: string[][] = []
    const runner = new BoundedCliRunner({
      execFn: async (args) => {
        calls.push([...args])
        return {
          ok: true,
          result: {
            plugins: [
              { pluginKey: 'stablyai.orca-docx', name: 'Word Document Viewer', status: 'idle', panels: [] },
              { pluginKey: 'wilsonliu123.bot-fleet', name: 'Bot Fleet', status: 'idle', panels: [{ id: 'fleet' }] },
              { pluginKey: 'local.bot-fleet', name: 'Bot Fleet', status: 'running', panels: [{ id: 'fleet' }] }
            ]
          }
        }
      }
    })

    const key = await resolvePluginKeyLocal(runner)
    assert.equal(key, 'local.bot-fleet')
    assert.deepEqual(calls[0], ['plugin', 'list', '--environment', 'local', '--json'])
    runner.dispose()
  })

  it('openPluginPanelLocal auto-resolves pluginKey when omitted and parses no_workspace failure', async () => {
    const calls: string[][] = []
    const runner = new BoundedCliRunner({
      execFn: async (args) => {
        calls.push([...args])
        if (args[0] === 'plugin' && args[1] === 'list') {
          return {
            ok: true,
            result: {
              plugins: [
                { pluginKey: 'local.bot-fleet', name: 'Bot Fleet', status: 'running', panels: [{ id: 'fleet' }] }
              ]
            }
          }
        }
        return {
          ok: false,
          error: { code: 'no_workspace', message: 'No active workspace to show panel' }
        }
      }
    })

    const res = await openPluginPanelLocal(runner, { panelId: 'fleet' })
    assert.equal(res.ok, false)
    assert.equal(res.errorCode, 'no_workspace')
    assert.equal(calls.length, 2)
    assert.deepEqual(calls[1], [
      'plugin',
      'open',
      'local.bot-fleet',
      '--panel',
      'fleet',
      '--environment',
      'local',
      '--json'
    ])
    runner.dispose()
  })

  it('computeStatusBarView handles non-finite maxTextChars, regional indicator flags, and locale normalization', () => {
    assert.equal(normalizeStatusBarLocale('zh_Hant_TW'), 'zh-TW')
    assert.equal(normalizeStatusBarLocale('zh-Hans-CN'), 'zh-CN')
    assert.equal(normalizeStatusBarLocale('plugin:local.bot-fleet/de-DE'), 'de')
    assert.equal(normalizeStatusBarLocale('unknown-XX'), 'en')

    const view = computeStatusBarView({
      bots: [
        {
          id: 'b-flag',
          name: '🇹🇼🚀FlagBot',
          state: 'needs_you',
          needsYouCount: 2
        }
      ],
      syncState: 'ready',
      syncElapsedMs: 400,
      locale: 'zh-TW',
      canOpenPanel: true,
      maxTextChars: Number.NaN
    })
    assert.equal(view.priority, 'P1')
    assert.equal(view.payload.text, '待拍板 2')
    assert.ok(view.payload.tooltip?.includes('FlagBot (2)'))
    assert.equal(/\p{Regional_Indicator}|\p{Extended_Pictographic}/u.test(view.payload.tooltip ?? ''), false)
  })

  it('UX Major 1 & 2 & Polish 1: brands tooltip line 0 with Bot Fleet, fixes n===1 singular phrasing across 11 locales, and uses CJK punctuation without leading comma before +N', () => {
    for (const locale of SUPPORTED_LOCALES) {
      const standbyOne = computeStatusBarView({
        bots: [{ id: 'b1', name: 'Solo', state: 'idle' }],
        syncState: 'ready',
        syncElapsedMs: 500,
        locale,
        canOpenPanel: false
      })
      const pausedOne = computeStatusBarView({
        bots: [{ id: 'b1', name: 'Solo', state: 'idle', paused: true }],
        syncState: 'ready',
        syncElapsedMs: 500,
        locale,
        canOpenPanel: false
      })
      const p0View = computeStatusBarView({
        bots: [],
        syncState: 'error',
        syncElapsedMs: 500,
        locale
      })

      for (const view of [standbyOne, pausedOne, p0View]) {
        const firstLine = (view.payload.tooltip ?? '').split('\n')[0] ?? ''
        assert.ok(
          firstLine.startsWith('Bot Fleet · '),
          `${locale}/${view.priority}: tooltip first line must start with "Bot Fleet · ", got "${firstLine}"`
        )
      }

      const standbyFirst = (standbyOne.payload.tooltip ?? '').split('\n')[0] ?? ''
      const pausedFirst = (pausedOne.payload.tooltip ?? '').split('\n')[0] ?? ''
      assert.equal(/1\s+bots\b/i.test(standbyFirst), false, `${locale} standby singular bug: "${standbyFirst}"`)
      assert.equal(/1\s+bots\b/i.test(pausedFirst), false, `${locale} paused singular bug: "${pausedFirst}"`)
      assert.equal(/Alle\s+1\s+Bots/i.test(standbyFirst), false, `de standby singular bug: "${standbyFirst}"`)
      assert.equal(/共\s*1\s*[位个]\s*Bot\s*全[員员]/.test(standbyFirst), false, `${locale} CJK singular bug: "${standbyFirst}"`)
    }

    // CJK fullwidth colon/comma + no leading comma before +N
    const cjkView = computeStatusBarView({
      bots: [
        { id: 'b1', name: 'Alpha', state: 'running', lastActivityAt: 500 },
        { id: 'b2', name: 'Beta', state: 'running', lastActivityAt: 400 },
        { id: 'b3', name: 'Gamma', state: 'running', lastActivityAt: 300 },
        { id: 'b4', name: 'Delta', state: 'running', lastActivityAt: 200 }
      ],
      syncState: 'ready',
      syncElapsedMs: 500,
      locale: 'zh-TW',
      canOpenPanel: true
    })
    const cjkDetail = (cjkView.payload.tooltip ?? '').split('\n')[1] ?? ''
    assert.equal(cjkDetail, '執行：Alpha、Beta、Gamma +1')

    const enView = computeStatusBarView({
      bots: [
        { id: 'b1', name: 'Alpha', state: 'running', lastActivityAt: 500 },
        { id: 'b2', name: 'Beta', state: 'running', lastActivityAt: 400 },
        { id: 'b3', name: 'Gamma', state: 'running', lastActivityAt: 300 },
        { id: 'b4', name: 'Delta', state: 'running', lastActivityAt: 200 }
      ],
      syncState: 'ready',
      syncElapsedMs: 500,
      locale: 'en',
      canOpenPanel: true
    })
    const enDetail = (enView.payload.tooltip ?? '').split('\n')[1] ?? ''
    assert.equal(enDetail, 'Run: Alpha, Beta, Gamma +1')
  })

  it('UX Major 3: immediately hides static manifest placeholder (P8a) on cold start and enforces >=350ms dwell after P8b renders', async (t) => {
    t.mock.timers.enable({ apis: ['setTimeout', 'setInterval', 'Date'], now: 1_767_000_000_000 })
    const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'orca-sb-dwell-')))
    const botDir = path.join(root, 'b1')
    fs.mkdirSync(botDir, { recursive: true })
    fs.writeFileSync(path.join(botDir, 'bot.json'), JSON.stringify({ id: 'bot-1', name: 'Bot One', agent: 'antigravity' }))
    fs.writeFileSync(path.join(botDir, 'SOUL.md'), '# Bot One')

    const updates: StatusBarRenderPayload[] = []
    let resolveWorkspaceList!: (v: unknown) => void
    const workspaceListPromise = new Promise((resolve) => {
      resolveWorkspaceList = resolve
    })

    const noop = { dispose() {} }
    const orca = {
      api: { major: 1, minor: 10 },
      grantedCapabilities: ['workspace:read', 'workspace:write', 'agent:read', 'storage:own'],
      log() {},
      commands: { register: () => noop },
      hooks: { on: () => noop },
      events: { on: () => noop },
      panels: { handle: () => noop, post() {} },
      storage: { get: async () => null, set: async () => {}, delete: async () => {}, keys: async () => [], onDidChange: () => noop },
      settings: { get: async () => ({}), set: async () => {}, onDidChange: () => noop },
      secrets: { get: async () => null, set: async () => {}, delete: async () => {} },
      host: {
        has: (m: string) => ['workspace.list', 'statusBar.update'].includes(m),
        async call(method: string, params?: unknown) {
          if (method === 'statusBar.update') {
            updates.push(params as StatusBarRenderPayload)
            return { ok: true }
          }
          if (method === 'workspace.list') {
            return await workspaceListPromise
          }
          return {}
        }
      }
    } as unknown as OrcaWorkerApi

    const engine = new FleetEngine(orca, {
      botsRoot: root,
      appSupportDir: path.join(root, 'no-wal'),
      enableWatchers: false,
      now: () => Date.now(),
      statusBarLocale: 'zh-TW'
    })

    try {
      const startPromise = engine.start()
      for (let i = 0; i < 8; i += 1) await Promise.resolve()

      // Immediately hidden (P8a) before workspace.list resolves -> eliminates first-frame "Standby" flash
      assert.ok(updates.length >= 1, 'Expected immediate P8a hide call on cold start')
      assert.equal(updates[0].visible, false)

      // Advance past 300ms threshold -> P8b ("同步中") appears
      t.mock.timers.tick(310)
      for (let i = 0; i < 16; i += 1) await Promise.resolve()
      assert.equal(updates.at(-1)?.visible, true)
      assert.equal(updates.at(-1)?.icon, 'refresh')
      assert.equal(updates.at(-1)?.text, '同步中')

      // Resolve workspace.list just 20ms later -> P7 must wait remaining dwell (>=350ms) so P8b never single-frame flickers
      t.mock.timers.tick(20)
      resolveWorkspaceList({
        workspaces: [
          {
            id: 'folder:bot-1',
            kind: 'folder',
            name: 'Bot One',
            path: fs.realpathSync(botDir),
            branch: null,
            hostId: 'local',
            status: { state: 'inactive', unread: false, terminalCount: 0, lastActivityAt: Date.now() }
          }
        ],
        truncated: false,
        statusTruncated: false
      })
      await startPromise
      for (let i = 0; i < 16; i += 1) await Promise.resolve()
      assert.equal(updates.at(-1)?.icon, 'refresh', 'P8b must hold during 350ms dwell window')

      // Advance past remaining dwell -> P7 Standby renders cleanly
      t.mock.timers.tick(350)
      for (let i = 0; i < 16; i += 1) await Promise.resolve()
      assert.equal(updates.at(-1)?.icon, 'bot')
      assert.equal(updates.at(-1)?.text, '全員待機')
    } finally {
      engine.dispose()
      fs.rmSync(root, { recursive: true, force: true })
      t.mock.timers.reset()
    }
  })

  it('PR review fix: tryOpenPluginPanel calls plugin list strictly once when pluginKey cannot be resolved', async () => {
    const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'orca-sb-key-')))
    const botDir = path.join(root, 'b1')
    fs.mkdirSync(botDir, { recursive: true })
    fs.writeFileSync(path.join(botDir, 'bot.json'), JSON.stringify({ id: 'bot-1', name: 'Bot One', agent: 'antigravity' }))
    fs.writeFileSync(path.join(botDir, 'SOUL.md'), '# Bot One')

    const commands = new Map<string, (args: unknown, ctx: { signal: AbortSignal }) => unknown>()
    const cliCalls: string[][] = []
    const noop = { dispose() {} }
    const orca = {
      api: { major: 1, minor: 10 },
      grantedCapabilities: ['workspace:read', 'workspace:write', 'agent:read', 'storage:own'],
      log() {},
      commands: {
        register(id: string, fn: (args: unknown, ctx: { signal: AbortSignal }) => unknown) {
          commands.set(id, fn)
          return { dispose() { commands.delete(id) } }
        }
      },
      hooks: { on: () => noop },
      events: { on: () => noop },
      panels: { handle: () => noop, post() {} },
      storage: { get: async () => null, set: async () => {}, delete: async () => {}, keys: async () => [], onDidChange: () => noop },
      settings: { get: async () => ({}), set: async () => {}, onDidChange: () => noop },
      secrets: { get: async () => null, set: async () => {}, delete: async () => {} },
      host: {
        has: (m: string) => ['workspace.list', 'statusBar.update'].includes(m),
        async call(method: string) {
          if (method === 'workspace.list') {
            return {
              workspaces: [
                {
                  id: 'folder:bot-1',
                  kind: 'folder',
                  name: 'Bot One',
                  path: fs.realpathSync(botDir),
                  branch: null,
                  hostId: 'local',
                  status: { state: 'inactive', unread: false, terminalCount: 0, lastActivityAt: 1_767_000_000_000 }
                }
              ],
              truncated: false,
              statusTruncated: false
            }
          }
          return { ok: true }
        }
      }
    } as unknown as OrcaWorkerApi

    const engine = new FleetEngine(orca, {
      botsRoot: root,
      appSupportDir: path.join(root, 'no-wal'),
      enableWatchers: false,
      statusBarLocale: 'en',
      cliExecFn: async (args) => {
        cliCalls.push([...args])
        return { ok: true, result: { plugins: [] } }
      }
    })

    try {
      await engine.start()
      const clickHandler = commands.get('bot-fleet.statusBarClick')
      assert.ok(clickHandler)
      const res = await clickHandler(undefined, { signal: new AbortController().signal })

      const listCalls = cliCalls.filter((args) => args[0] === 'plugin' && args[1] === 'list')
      const openCalls = cliCalls.filter((args) => args[0] === 'plugin' && args[1] === 'open')
      assert.equal(listCalls.length, 1, `Expected plugin list called exactly once, saw ${listCalls.length}`)
      assert.equal(openCalls.length, 0, 'Must not call plugin open when pluginKey is null')
      assert.equal(typeof res, 'string')
      assert.ok((res as string).startsWith('Bot Fleet · '))
    } finally {
      engine.dispose()
      fs.rmSync(root, { recursive: true, force: true })
    }
  })

  it('PR-A + PR-B integration: bot.paused synced from orca bot list flows into status bar P6 (Paused)', async () => {
    const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'orca-sb-paused-')))
    const botDir = path.join(root, 'b1')
    fs.mkdirSync(botDir, { recursive: true })
    fs.writeFileSync(path.join(botDir, 'bot.json'), JSON.stringify({ id: 'bot-1', name: 'Bot One', agent: 'antigravity' }))
    fs.writeFileSync(path.join(botDir, 'SOUL.md'), '# Bot One')

    const updates: StatusBarRenderPayload[] = []
    const panelHandlers = new Map<string, (input: unknown, ctx: { panel: { id: string } }) => unknown>()
    const noop = { dispose() {} }
    const orca = {
      api: { major: 1, minor: 10 },
      grantedCapabilities: ['workspace:read', 'workspace:write', 'agent:read', 'storage:own'],
      log() {},
      commands: { register: () => noop },
      hooks: { on: () => noop },
      events: { on: () => noop },
      panels: {
        handle(method: string, fn: (input: unknown, ctx: { panel: { id: string } }) => unknown) {
          panelHandlers.set(method, fn)
          return noop
        },
        post() {}
      },
      storage: { get: async () => null, set: async () => {}, delete: async () => {}, keys: async () => [], onDidChange: () => noop },
      settings: { get: async () => ({}), set: async () => {}, onDidChange: () => noop },
      secrets: { get: async () => null, set: async () => {}, delete: async () => {} },
      host: {
        has: (m: string) => ['workspace.list', 'statusBar.update'].includes(m),
        async call(method: string, params?: unknown) {
          if (method === 'statusBar.update') {
            updates.push(params as StatusBarRenderPayload)
            return { ok: true }
          }
          if (method === 'workspace.list') {
            return {
              workspaces: [
                {
                  id: 'folder:bot-1',
                  kind: 'folder',
                  name: 'Bot One',
                  path: fs.realpathSync(botDir),
                  branch: null,
                  hostId: 'local',
                  status: { state: 'inactive', unread: false, terminalCount: 0, lastActivityAt: 1_767_000_000_000 }
                }
              ],
              truncated: false,
              statusTruncated: false
            }
          }
          return { ok: true }
        }
      }
    } as unknown as OrcaWorkerApi

    const engine = new FleetEngine(orca, {
      botsRoot: root,
      appSupportDir: path.join(root, 'no-wal'),
      enableWatchers: false,
      statusBarLocale: 'en',
      cliExecFn: async (args) => {
        if (args[0] === 'bot' && args[1] === 'list') {
          return {
            ok: true,
            result: {
              bots: [{ id: 'bot-1', name: 'Bot One', paused: true, chatsCount: 1 }]
            }
          }
        }
        return { ok: true, result: { items: [] } }
      }
    })

    try {
      await engine.start()
      const connectHandler = panelHandlers.get('fleet.connect')
      assert.ok(connectHandler)
      await connectHandler({ visible: true }, { panel: { id: 'p1' } })
      await new Promise((resolve) => setTimeout(resolve, 60))

      const last = updates.at(-1)
      assert.ok(last, 'Expected status bar updates after paused bot list sync')
      assert.equal(last.text, 'Paused')
      assert.equal(last.icon, 'pause')
      assert.equal(last.tone, 'neutral')
    } finally {
      engine.dispose()
      fs.rmSync(root, { recursive: true, force: true })
    }
  })
})
