import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { describe, it } from 'node:test'
import type { OrcaWorkerApi, PluginEventName, PluginEvents } from 'orca/worker'
import type { CliExecJsonFn } from './orca-cli.ts'
import { SUPPORTED_LOCALES } from './panel/i18n.ts'
import type { BotState, FleetBotChatsResponse } from './protocol.ts'
import { FleetEngine, type FleetEngineOptions } from './worker.ts'

// ============================================================================
// PR-B B1 Locked Red-Phase Acceptance Tests — Bottom Status Bar Capsule
// ============================================================================
// Strict public-boundary test suite for `src/status-bar.ts`, `FleetEngine`
// (`src/worker.ts`), and `orca-plugin.json`.
// Zero private-method access; zero mutation of production code.

const REPO_ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..')
const MANIFEST_PATH = path.join(REPO_ROOT, 'orca-plugin.json')
const STATUS_BAR_MODULE_URL = new URL('./status-bar.ts', import.meta.url).href
const BASE_NOW = 1_767_000_000_000

const EXPECTED_STATUS_BAR_ITEM_ID = 'fleet-status'
const EXPECTED_STATUS_BAR_COMMAND_ID = 'bot-fleet.statusBarClick'
const EXPECTED_ENGINE_RANGE = '>=1.4.259'
const BASELINE_CAPABILITIES = [
  'agent:read',
  'storage:own',
  'workspace:read',
  'workspace:write'
] as const

const EXPECTED_OFFICIAL_TONES = ['neutral', 'accent', 'success', 'warning', 'danger'] as const

const EXPECTED_OFFICIAL_ICONS_55 = [
  'activity',
  'bar-chart-3',
  'bell',
  'blocks',
  'book',
  'bot',
  'bug',
  'calendar',
  'cloud',
  'code',
  'database',
  'file-text',
  'flag',
  'folder',
  'gauge',
  'globe',
  'hammer',
  'layers',
  'lightbulb',
  'package',
  'plug',
  'puzzle',
  'rocket',
  'star',
  'terminal',
  'wrench',
  'zap',
  'add',
  'remove',
  'delete',
  'edit',
  'refresh',
  'search',
  'settings',
  'check',
  'close',
  'info',
  'warning',
  'error',
  'open-external',
  'copy',
  'download',
  'upload',
  'play',
  'pause',
  'stop',
  'more',
  'expand',
  'collapse',
  'next',
  'filter',
  'branch',
  'file',
  'agent',
  'link'
] as const

// ============================================================================
// Public Export Contract Mirror (strictly mirrors `src/status-bar.ts` &
// `FleetEngineOptions` additions for contract-first B1 verification)
// ============================================================================

type StatusBarTone = (typeof EXPECTED_OFFICIAL_TONES)[number]
type StatusBarIcon = (typeof EXPECTED_OFFICIAL_ICONS_55)[number]
type StatusBarPriority = 'P0' | 'P1' | 'P2' | 'P3' | 'P4' | 'P5' | 'P6' | 'P7' | 'P8a' | 'P8b' | 'P8c'
type StatusBarSyncState = 'syncing' | 'ready' | 'error'

interface StatusBarBotInput {
  id: string
  name: string
  state: BotState
  needsYouCount?: number
  needsYouItems?: ReadonlyArray<{
    uid: string
    chatId?: string | null
    title?: string | null
  }>
  runningWorkerCount?: number
  waitingCount?: number
  unreadCompletionCount?: number
  paused?: boolean
  lastActivityAt?: number
}

interface StatusBarComputeInput {
  bots: readonly StatusBarBotInput[]
  syncState: StatusBarSyncState
  syncElapsedMs: number
  locale?: string | null
  canOpenPanel?: boolean | null
  unreadCompletionsCount?: number
  allPaused?: boolean
  maxTextChars?: number
}

interface StatusBarRenderPayload {
  id: string
  visible: boolean
  text?: string
  icon?: StatusBarIcon
  tone?: StatusBarTone
  tooltip?: string
}

type StatusBarClickTarget =
  | { kind: 'resync' }
  | { kind: 'focus-needs-you'; botId: string; chatId: string | null }
  | { kind: 'open-panel' }
  | { kind: 'focus-running'; botId: string }
  | { kind: 'status-summary' }

interface StatusBarView {
  priority: StatusBarPriority
  payload: StatusBarRenderPayload
  clickTarget: StatusBarClickTarget
  summaryLine: string
}

interface StatusBarModuleContract {
  STATUS_BAR_ITEM_ID: string
  STATUS_BAR_COMMAND_ID: string
  OFFICIAL_STATUS_BAR_ICONS: ReadonlySet<string> | readonly string[]
  computeStatusBarView: (input: StatusBarComputeInput) => StatusBarView
  isSameStatusBarPayload: (
    a: StatusBarRenderPayload | null | undefined,
    b: StatusBarRenderPayload | null | undefined
  ) => boolean
}

interface OpenPluginPanelResult {
  ok: boolean
  errorCode?: string
  error?: string
}

interface StatusBarFleetEngineOptions extends FleetEngineOptions {
  enableStatusBar?: boolean
  statusBarLocale?: string
  pluginKey?: string
  openPluginPanel?: () => Promise<OpenPluginPanelResult>
}

// ============================================================================
// Local Deterministic Helpers & Factories
// ============================================================================

const EMOJI_RE = /\p{Extended_Pictographic}/u
const BOT_FLEET_NAME_RE = /bot\s*fleet/i
const STANDALONE_ZERO_RE = /(?:^|\D)0(?:\D|$)/
const MISLEADING_OPEN_PANEL_RE =
  /open\s+(?:the\s+)?(?:bot\s*fleet\s+)?panel|開啟.*面板|打開.*面板|打开.*面板/i

const GRAPHEME_SEGMENTER = new Intl.Segmenter('en', { granularity: 'grapheme' })

let cachedStatusBarModule: StatusBarModuleContract | null = null

async function loadStatusBarModule(): Promise<StatusBarModuleContract> {
  if (!cachedStatusBarModule) {
    cachedStatusBarModule = (await import(STATUS_BAR_MODULE_URL)) as unknown as StatusBarModuleContract
  }
  return cachedStatusBarModule
}

function toIconSet(icons: ReadonlySet<string> | readonly string[]): Set<string> {
  return icons instanceof Set ? new Set(icons) : new Set(icons)
}

function countCodePoints(text: string): number {
  return Array.from(text).length
}

function countGraphemes(text: string): number {
  let count = 0
  for (const _seg of GRAPHEME_SEGMENTER.segment(text)) {
    count += 1
  }
  return count
}

function hasBrokenSurrogate(text: string): boolean {
  for (let i = 0; i < text.length; i += 1) {
    const code = text.charCodeAt(i)
    if (code >= 0xd800 && code <= 0xdbff) {
      const next = text.charCodeAt(i + 1)
      if (!(next >= 0xdc00 && next <= 0xdfff)) return true
      i += 1
    } else if (code >= 0xdc00 && code <= 0xdfff) {
      return true
    }
  }
  return false
}

function makeBotInput(
  id: string,
  name: string,
  state: BotState,
  overrides: Partial<StatusBarBotInput> = {}
): StatusBarBotInput {
  return {
    id,
    name,
    state,
    lastActivityAt: BASE_NOW - 10_000,
    ...overrides
  }
}

function assertValidVisiblePayload(
  payload: StatusBarRenderPayload,
  iconSet: ReadonlySet<string>,
  label: string
): asserts payload is Required<StatusBarRenderPayload> {
  assert.equal(payload.id, EXPECTED_STATUS_BAR_ITEM_ID, `${label}: payload.id`)
  assert.equal(payload.visible, true, `${label}: payload.visible`)
  assert.equal(typeof payload.text, 'string', `${label}: payload.text type`)
  assert.ok((payload.text ?? '').trim().length > 0, `${label}: payload.text non-empty`)
  assert.ok(
    typeof payload.icon === 'string' && iconSet.has(payload.icon),
    `${label}: icon "${String(payload.icon)}" must be in 55 official icons`
  )
  assert.ok(
    typeof payload.tone === 'string' &&
      (EXPECTED_OFFICIAL_TONES as readonly string[]).includes(payload.tone),
    `${label}: tone "${String(payload.tone)}" must be in 5 official tones`
  )
  assert.equal(typeof payload.tooltip, 'string', `${label}: payload.tooltip type`)
  assert.ok((payload.tooltip ?? '').trim().length > 0, `${label}: payload.tooltip non-empty`)
}

async function flushMicrotasks(rounds = 32): Promise<void> {
  for (let i = 0; i < rounds; i += 1) {
    await Promise.resolve()
  }
}

async function advanceFakeTimers(
  timers: { tick(ms: number): void },
  totalMs: number,
  stepMs = 50
): Promise<void> {
  let remaining = totalMs
  while (remaining > 0) {
    const chunk = Math.min(stepMs, remaining)
    timers.tick(chunk)
    remaining -= chunk
    await flushMicrotasks(12)
  }
}

interface BotFixtureSpec {
  id: string
  dir: string
  name: string
  initialHostState?: 'working' | 'permission' | 'done' | 'active' | 'inactive'
}

interface EngineHarnessOptions {
  bots: readonly BotFixtureSpec[]
  hasStatusBarHost?: boolean
  statusBarUpdateImpl?: (params: StatusBarRenderPayload) => Promise<{ ok: true }>
  workspaceListImpl?: (defaultWorkspaces: Array<Record<string, unknown>>) => Promise<{
    workspaces: Array<Record<string, unknown>>
    truncated: boolean
    statusTruncated: boolean
  }>
  cliExecFn?: CliExecJsonFn
  engineOptions?: Partial<StatusBarFleetEngineOptions>
}

interface EngineHarnessContext {
  engine: FleetEngine
  botPaths: Map<string, string>
  statusBarUpdates: StatusBarRenderPayload[]
  hostCalls: Array<{ method: string; params: unknown }>
  cliCalls: string[][]
  logs: string[]
  registeredCommands: Map<string, (args: unknown, ctx: { signal: AbortSignal }) => unknown>
  emit: <K extends PluginEventName>(event: K, payload: PluginEvents[K]) => void
  request: <T = unknown>(name: string, input?: unknown, panelId?: string) => Promise<T>
  runCommand: (commandId: string, args?: unknown) => Promise<unknown>
  assertNeverCalledSidebarToggle: () => void
}

async function withStatusBarEngine(
  opts: EngineHarnessOptions,
  run: (ctx: EngineHarnessContext) => Promise<void>
): Promise<void> {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'orca-fleet-sb-')))
  const botPaths = new Map<string, string>()

  const workspaces = opts.bots.map((spec, idx) => {
    const dir = path.join(root, spec.dir)
    fs.mkdirSync(dir, { recursive: true })
    fs.writeFileSync(
      path.join(dir, 'bot.json'),
      JSON.stringify({ id: spec.id, name: spec.name, agent: 'antigravity' })
    )
    fs.writeFileSync(path.join(dir, 'SOUL.md'), `# ${spec.name}\nBot ${spec.id}`)
    const realDir = fs.realpathSync(dir)
    botPaths.set(spec.id, realDir)
    return {
      id: `folder:${spec.id}`,
      kind: 'folder',
      name: spec.name,
      path: realDir,
      branch: null,
      hostId: 'local',
      status: {
        state: spec.initialHostState ?? 'inactive',
        unread: false,
        terminalCount: 0,
        lastActivityAt: BASE_NOW - (idx + 1) * 1_000
      }
    }
  })

  const storage = new Map<string, unknown>()
  const eventHandlers = new Map<string, Array<(payload: unknown) => void>>()
  const rpcHandlers = new Map<string, (input: unknown, ctx: unknown) => unknown>()
  const registeredCommands = new Map<
    string,
    (args: unknown, ctx: { signal: AbortSignal }) => unknown
  >()
  const hostCalls: Array<{ method: string; params: unknown }> = []
  const statusBarUpdates: StatusBarRenderPayload[] = []
  const cliCalls: string[][] = []
  const logs: string[] = []
  const hasStatusBarHost = opts.hasStatusBarHost ?? true
  const noop = { dispose() {} }

  const orca = {
    api: { major: 1, minor: 10 },
    grantedCapabilities: [...BASELINE_CAPABILITIES],
    log(msg: string) {
      logs.push(msg)
    },
    commands: {
      register(
        commandId: string,
        handler: (args: unknown, ctx: { signal: AbortSignal }) => unknown
      ) {
        registeredCommands.set(commandId, handler)
        return {
          dispose() {
            registeredCommands.delete(commandId)
          }
        }
      }
    },
    hooks: { on: () => noop },
    events: {
      on(ev: string, fn: (payload: unknown) => void) {
        eventHandlers.set(ev, [...(eventHandlers.get(ev) ?? []), fn])
        return noop
      }
    },
    panels: {
      handle(name: string, fn: (input: unknown, ctx: unknown) => unknown) {
        rpcHandlers.set(name, fn)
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
    settings: {
      get: async () => ({}),
      set: async () => {},
      onDidChange: () => noop
    },
    secrets: {
      get: async () => null,
      set: async () => {},
      delete: async () => {}
    },
    host: {
      has(method: string) {
        const supported = [
          'workspace.list',
          'workspace.open',
          'agents.list',
          'terminal.list',
          'terminal.focus',
          'commands.run'
        ]
        if (hasStatusBarHost) supported.push('statusBar.update')
        return supported.includes(method)
      },
      async call(method: string, params?: unknown) {
        hostCalls.push({ method, params })
        if (method === 'statusBar.update') {
          const payload = params as StatusBarRenderPayload
          statusBarUpdates.push(payload)
          if (opts.statusBarUpdateImpl) {
            return await opts.statusBarUpdateImpl(payload)
          }
          return { ok: true as const }
        }
        if (method === 'workspace.list') {
          if (opts.workspaceListImpl) return await opts.workspaceListImpl(workspaces)
          return { workspaces, truncated: false, statusTruncated: false }
        }
        if (method === 'agents.list') {
          return { agents: [] }
        }
        if (method === 'workspace.open') {
          return { opened: true }
        }
        if (method === 'terminal.focus') {
          return { focused: true }
        }
        if (method === 'commands.run') {
          return { ran: true }
        }
        return {}
      }
    }
  } as unknown as OrcaWorkerApi

  const wrappedCliExecFn: CliExecJsonFn = async (args, signal, timeoutMs, cliOpts) => {
    cliCalls.push([...args])
    if (opts.cliExecFn) {
      return await opts.cliExecFn(args, signal, timeoutMs, cliOpts)
    }
    return { ok: true, result: { worktrees: [], workers: [], items: [], messages: [] } }
  }

  const fullOptions: StatusBarFleetEngineOptions = {
    botsRoot: root,
    appSupportDir: path.join(root, 'missing-wal-dir'),
    enableWatchers: false,
    now: () => Date.now(),
    patchDebounceMs: 10,
    reconcileIntervalMs: 25_000,
    enableStatusBar: hasStatusBarHost,
    statusBarLocale: 'en',
    cliExecFn: wrappedCliExecFn,
    ...opts.engineOptions
  }

  const engine = new FleetEngine(orca, fullOptions as FleetEngineOptions)

  const ctx: EngineHarnessContext = {
    engine,
    botPaths,
    statusBarUpdates,
    hostCalls,
    cliCalls,
    logs,
    registeredCommands,
    emit(ev, payload) {
      for (const fn of eventHandlers.get(ev) ?? []) fn(payload)
    },
    async request<T = unknown>(name: string, input?: unknown, panelId = 'panel-sb-1'): Promise<T> {
      const fn = rpcHandlers.get(name)
      assert.ok(fn, `Expected registered RPC handler "${name}"`)
      return (await fn(input, {
        panel: { id: panelId, surface: 'panel', contributionId: 'fleet' },
        signal: new AbortController().signal
      })) as T
    },
    async runCommand(commandId: string, args?: unknown): Promise<unknown> {
      const fn = registeredCommands.get(commandId)
      assert.ok(fn, `Expected registered command "${commandId}"`)
      return await fn(args, { signal: new AbortController().signal })
    },
    assertNeverCalledSidebarToggle() {
      const forbidden = hostCalls.filter(
        (c) =>
          c.method === 'commands.run' &&
          (c.params as { action?: string } | undefined)?.action === 'sidebar.right.toggle'
      )
      assert.equal(
        forbidden.length,
        0,
        `Forbidden sidebar.right.toggle call detected: ${JSON.stringify(forbidden)}`
      )
    }
  }

  try {
    await engine.start()
    await run(ctx)
  } finally {
    engine.dispose()
    fs.rmSync(root, { recursive: true, force: true })
  }
}

// ============================================================================
// Suite A — Visual Scheme B, P0–P8 Priority, Secondary Allow-List & Whitelists
// ============================================================================

describe('PR-B Suite A: visual scheme B, P0–P8 priority, icon/tone whitelists, and secondary micro-count rules', () => {
  it('A1: exports locked IDs and exact 55-icon official whitelist matching Orca Host API', async () => {
    const mod = await loadStatusBarModule()
    assert.equal(mod.STATUS_BAR_ITEM_ID, EXPECTED_STATUS_BAR_ITEM_ID)
    assert.equal(mod.STATUS_BAR_COMMAND_ID, EXPECTED_STATUS_BAR_COMMAND_ID)

    const icons = toIconSet(mod.OFFICIAL_STATUS_BAR_ICONS)
    assert.equal(icons.size, 55, `Expected strictly 55 official icons, got ${icons.size}`)
    assert.deepEqual([...icons].sort(), [...EXPECTED_OFFICIAL_ICONS_55].sort())

    for (const requiredIcon of ['error', 'bell', 'activity', 'check', 'bot', 'pause', 'refresh']) {
      assert.ok(icons.has(requiredIcon), `Official whitelist must include "${requiredIcon}"`)
    }
  })

  it('A2: enforces strict P0 > P1 > P2 > P3 > P4 > P5 > P6 > P7 > P8 priority with exact icon/tone/visible mappings', async () => {
    const mod = await loadStatusBarModule()
    const iconSet = toIconSet(mod.OFFICIAL_STATUS_BAR_ICONS)

    const p1Bot = makeBotInput('b-p1', 'Alpha', 'needs_you', {
      needsYouCount: 3,
      needsYouItems: [{ uid: 'ny-1', chatId: 'chat-ny-1', title: 'Approve deploy' }]
    })
    const p2Bot = makeBotInput('b-p2', 'Bravo', 'error')
    const p3BotA = makeBotInput('b-p3a', 'Charlie', 'running')
    const p3BotB = makeBotInput('b-p3b', 'Delta', 'running')
    const p4Bot = makeBotInput('b-p4', 'Echo', 'just_finished', { unreadCompletionCount: 5 })
    const p5Bot = makeBotInput('b-p5', 'Foxtrot', 'waiting', { waitingCount: 1 })
    const p6BotA = makeBotInput('b-p6a', 'Golf', 'idle', { paused: true })
    const p6BotB = makeBotInput('b-p6b', 'Hotel', 'idle', { paused: true })
    const p7BotA = makeBotInput('b-p7a', 'India', 'idle')
    const p7BotB = makeBotInput('b-p7b', 'Juliet', 'planned')

    // P0 beats everything (even when P1..P6 all exist simultaneously)
    const vP0 = mod.computeStatusBarView({
      bots: [p1Bot, p2Bot, p3BotA, p4Bot, p5Bot],
      syncState: 'error',
      syncElapsedMs: 1_200,
      locale: 'en',
      canOpenPanel: true
    })
    assert.equal(vP0.priority, 'P0')
    assertValidVisiblePayload(vP0.payload, iconSet, 'P0')
    assert.equal(vP0.payload.icon, 'error')
    assert.equal(vP0.payload.tone, 'danger')

    // P1 beats P2..P7
    const vP1 = mod.computeStatusBarView({
      bots: [p1Bot, p2Bot, p3BotA, p4Bot, p5Bot, p7BotA],
      syncState: 'ready',
      syncElapsedMs: 900,
      locale: 'en',
      canOpenPanel: true
    })
    assert.equal(vP1.priority, 'P1')
    assertValidVisiblePayload(vP1.payload, iconSet, 'P1')
    assert.equal(vP1.payload.icon, 'bell')
    assert.equal(vP1.payload.tone, 'warning')

    // P2 beats P3..P7
    const vP2 = mod.computeStatusBarView({
      bots: [p2Bot, p3BotA, p3BotB, p4Bot, p5Bot, p7BotA],
      syncState: 'ready',
      syncElapsedMs: 900,
      locale: 'en',
      canOpenPanel: true
    })
    assert.equal(vP2.priority, 'P2')
    assertValidVisiblePayload(vP2.payload, iconSet, 'P2')
    assert.equal(vP2.payload.icon, 'error')
    assert.equal(vP2.payload.tone, 'danger')

    // P3 beats P4..P7
    const vP3 = mod.computeStatusBarView({
      bots: [p3BotA, p3BotB, p4Bot, p5Bot, p7BotA],
      syncState: 'ready',
      syncElapsedMs: 900,
      locale: 'en',
      canOpenPanel: true
    })
    assert.equal(vP3.priority, 'P3')
    assertValidVisiblePayload(vP3.payload, iconSet, 'P3')
    assert.equal(vP3.payload.icon, 'activity')
    assert.equal(vP3.payload.tone, 'accent')

    // P4 beats P5..P7
    const vP4 = mod.computeStatusBarView({
      bots: [p4Bot, p5Bot, p7BotA],
      syncState: 'ready',
      syncElapsedMs: 900,
      locale: 'en',
      canOpenPanel: true
    })
    assert.equal(vP4.priority, 'P4')
    assertValidVisiblePayload(vP4.payload, iconSet, 'P4')
    assert.equal(vP4.payload.icon, 'check')
    assert.equal(vP4.payload.tone, 'success')

    // P5 beats P6..P7
    const vP5 = mod.computeStatusBarView({
      bots: [p5Bot, p6BotA, p7BotA],
      syncState: 'ready',
      syncElapsedMs: 900,
      locale: 'en',
      canOpenPanel: true
    })
    assert.equal(vP5.priority, 'P5')
    assertValidVisiblePayload(vP5.payload, iconSet, 'P5')
    assert.equal(vP5.payload.icon, 'bot')
    assert.equal(vP5.payload.tone, 'neutral')

    // P6 (all paused) beats P7
    const vP6 = mod.computeStatusBarView({
      bots: [p6BotA, p6BotB],
      syncState: 'ready',
      syncElapsedMs: 900,
      locale: 'en',
      canOpenPanel: true
    })
    assert.equal(vP6.priority, 'P6')
    assertValidVisiblePayload(vP6.payload, iconSet, 'P6')
    assert.equal(vP6.payload.icon, 'pause')
    assert.equal(vP6.payload.tone, 'neutral')

    // P7 (all standby, totalBots > 0) beats P8 and stays visibly resident without any digits/0
    const vP7 = mod.computeStatusBarView({
      bots: [p7BotA, p7BotB],
      syncState: 'ready',
      syncElapsedMs: 900,
      locale: 'en',
      canOpenPanel: true
    })
    assert.equal(vP7.priority, 'P7')
    assertValidVisiblePayload(vP7.payload, iconSet, 'P7')
    assert.equal(vP7.payload.icon, 'bot')
    assert.equal(vP7.payload.tone, 'neutral')
    assert.equal(/\d/.test(vP7.payload.text), false, `P7 standby text must contain no digits: "${vP7.payload.text}"`)

    // P8b (slow cold sync > 300ms)
    const vP8b = mod.computeStatusBarView({
      bots: [],
      syncState: 'syncing',
      syncElapsedMs: 450,
      locale: 'en',
      canOpenPanel: null
    })
    assert.equal(vP8b.priority, 'P8b')
    assertValidVisiblePayload(vP8b.payload, iconSet, 'P8b')
    assert.equal(vP8b.payload.icon, 'refresh')
    assert.equal(vP8b.payload.tone, 'neutral')
  })

  it('A3: enforces exact cold-start visibility boundaries (0ms, 300ms -> hidden; 301ms -> visible) and empty fleet hidden', async () => {
    const mod = await loadStatusBarModule()
    const iconSet = toIconSet(mod.OFFICIAL_STATUS_BAR_ICONS)

    // P8a at 0ms -> hidden
    const v0 = mod.computeStatusBarView({
      bots: [],
      syncState: 'syncing',
      syncElapsedMs: 0,
      locale: 'zh-TW'
    })
    assert.equal(v0.priority, 'P8a')
    assert.equal(v0.payload.id, EXPECTED_STATUS_BAR_ITEM_ID)
    assert.equal(v0.payload.visible, false)

    // P8a at exact 300ms boundary -> still hidden
    const v300 = mod.computeStatusBarView({
      bots: [],
      syncState: 'syncing',
      syncElapsedMs: 300,
      locale: 'zh-TW'
    })
    assert.equal(v300.priority, 'P8a')
    assert.equal(v300.payload.visible, false)

    // P8b at exact 301ms boundary -> visible with refresh/neutral
    const v301 = mod.computeStatusBarView({
      bots: [],
      syncState: 'syncing',
      syncElapsedMs: 301,
      locale: 'zh-TW'
    })
    assert.equal(v301.priority, 'P8b')
    assertValidVisiblePayload(v301.payload, iconSet, 'P8b@301ms')
    assert.equal(v301.payload.icon, 'refresh')
    assert.equal(v301.payload.tone, 'neutral')

    // P8c: ready with totalBots === 0 -> hidden
    const vEmpty = mod.computeStatusBarView({
      bots: [],
      syncState: 'ready',
      syncElapsedMs: 5_000,
      locale: 'zh-TW'
    })
    assert.equal(vEmpty.priority, 'P8c')
    assert.equal(vEmpty.payload.id, EXPECTED_STATUS_BAR_ITEM_ID)
    assert.equal(vEmpty.payload.visible, false)
  })

  it('A4: renders secondary micro-count (<primary> · <secondary>) strictly for the 3 allowed pairs and prioritizes err over run on P1', async () => {
    const mod = await loadStatusBarModule()

    const nyBot = makeBotInput('b-ny', 'Alpha', 'needs_you', { needsYouCount: 3 })
    const errBots = [
      makeBotInput('b-e1', 'ErrOne', 'error'),
      makeBotInput('b-e2', 'ErrTwo', 'error')
    ]
    const runBots = [
      makeBotInput('b-r1', 'Run1', 'running'),
      makeBotInput('b-r2', 'Run2', 'running'),
      makeBotInput('b-r3', 'Run3', 'running'),
      makeBotInput('b-r4', 'Run4', 'running')
    ]

    // 1. P1 + err > 0 (run === 0)
    const p1Err = mod.computeStatusBarView({
      bots: [nyBot, ...errBots],
      syncState: 'ready',
      syncElapsedMs: 500,
      locale: 'en'
    })
    const p1ErrParts = (p1Err.payload.text ?? '').split('·').map((s) => s.trim())
    assert.equal(p1ErrParts.length, 2, `Expected 2 segments for P1+err, got "${p1Err.payload.text}"`)
    assert.ok(p1ErrParts[0].includes('3'), `Primary segment should show 3: "${p1ErrParts[0]}"`)
    assert.ok(p1ErrParts[1].includes('2'), `Secondary segment should show 2: "${p1ErrParts[1]}"`)

    // 2. P1 + err > 0 + run > 0 -> err wins over run (P2 > P3), strictly 2 segments (never 3!)
    const p1ErrRun = mod.computeStatusBarView({
      bots: [nyBot, ...errBots, ...runBots],
      syncState: 'ready',
      syncElapsedMs: 500,
      locale: 'en'
    })
    const p1ErrRunParts = (p1ErrRun.payload.text ?? '').split('·').map((s) => s.trim())
    assert.equal(
      p1ErrRunParts.length,
      2,
      `Expected exactly 2 segments for P1+err+run, got "${p1ErrRun.payload.text}"`
    )
    assert.ok(p1ErrRunParts[0].includes('3'))
    assert.ok(
      p1ErrRunParts[1].includes('2') && !p1ErrRunParts[1].includes('4'),
      `Secondary must prioritize err(2) over run(4): "${p1ErrRunParts[1]}"`
    )

    // 3. P1 + run > 0 (err === 0)
    const p1Run = mod.computeStatusBarView({
      bots: [nyBot, ...runBots],
      syncState: 'ready',
      syncElapsedMs: 500,
      locale: 'en'
    })
    const p1RunParts = (p1Run.payload.text ?? '').split('·').map((s) => s.trim())
    assert.equal(p1RunParts.length, 2, `Expected 2 segments for P1+run, got "${p1Run.payload.text}"`)
    assert.ok(p1RunParts[0].includes('3'))
    assert.ok(p1RunParts[1].includes('4'))

    // 4. P2 + run > 0
    const p2Run = mod.computeStatusBarView({
      bots: [...errBots, ...runBots],
      syncState: 'ready',
      syncElapsedMs: 500,
      locale: 'en'
    })
    const p2RunParts = (p2Run.payload.text ?? '').split('·').map((s) => s.trim())
    assert.equal(p2RunParts.length, 2, `Expected 2 segments for P2+run, got "${p2Run.payload.text}"`)
    assert.ok(p2RunParts[0].includes('2'))
    assert.ok(p2RunParts[1].includes('4'))
  })

  it('A5: forbids secondary micro-count stacking on P3–P8 and disallowed P1/P2 combinations', async () => {
    const mod = await loadStatusBarModule()

    const cases: Array<{ name: string; input: StatusBarComputeInput }> = [
      {
        name: 'P1 + unread + waiting (err=0, run=0)',
        input: {
          bots: [
            makeBotInput('b1', 'A', 'needs_you', { needsYouCount: 2 }),
            makeBotInput('b2', 'B', 'just_finished', { unreadCompletionCount: 3 }),
            makeBotInput('b3', 'C', 'waiting')
          ],
          syncState: 'ready',
          syncElapsedMs: 500,
          locale: 'zh-TW'
        }
      },
      {
        name: 'P2 + unread + waiting (run=0)',
        input: {
          bots: [
            makeBotInput('b1', 'A', 'error'),
            makeBotInput('b2', 'B', 'just_finished', { unreadCompletionCount: 3 }),
            makeBotInput('b3', 'C', 'waiting')
          ],
          syncState: 'ready',
          syncElapsedMs: 500,
          locale: 'zh-TW'
        }
      },
      {
        name: 'P3 + unread + waiting',
        input: {
          bots: [
            makeBotInput('b1', 'A', 'running'),
            makeBotInput('b2', 'B', 'just_finished', { unreadCompletionCount: 4 }),
            makeBotInput('b3', 'C', 'waiting')
          ],
          syncState: 'ready',
          syncElapsedMs: 500,
          locale: 'zh-TW'
        }
      },
      {
        name: 'P4 + waiting',
        input: {
          bots: [
            makeBotInput('b1', 'A', 'just_finished', { unreadCompletionCount: 3 }),
            makeBotInput('b2', 'B', 'waiting')
          ],
          syncState: 'ready',
          syncElapsedMs: 500,
          locale: 'zh-TW'
        }
      },
      {
        name: 'P5 + paused + idle',
        input: {
          bots: [
            makeBotInput('b1', 'A', 'waiting'),
            makeBotInput('b2', 'B', 'idle', { paused: true }),
            makeBotInput('b3', 'C', 'idle')
          ],
          syncState: 'ready',
          syncElapsedMs: 500,
          locale: 'zh-TW'
        }
      },
      {
        name: 'P6 all paused',
        input: {
          bots: [makeBotInput('b1', 'A', 'idle', { paused: true })],
          syncState: 'ready',
          syncElapsedMs: 500,
          locale: 'zh-TW'
        }
      },
      {
        name: 'P7 all standby',
        input: {
          bots: [makeBotInput('b1', 'A', 'idle')],
          syncState: 'ready',
          syncElapsedMs: 500,
          locale: 'zh-TW'
        }
      },
      {
        name: 'P8b slow sync',
        input: {
          bots: [],
          syncState: 'syncing',
          syncElapsedMs: 800,
          locale: 'zh-TW'
        }
      },
      {
        name: 'P0 sync error with underlying P1+P3',
        input: {
          bots: [
            makeBotInput('b1', 'A', 'needs_you', { needsYouCount: 2 }),
            makeBotInput('b2', 'B', 'running')
          ],
          syncState: 'error',
          syncElapsedMs: 800,
          locale: 'zh-TW'
        }
      }
    ]

    for (const tc of cases) {
      const view = mod.computeStatusBarView(tc.input)
      assert.equal(
        (view.payload.text ?? '').includes('·'),
        false,
        `${tc.name} must be single-segment without "·", got "${view.payload.text}"`
      )
    }
  })
})

// ============================================================================
// Suite B — 11-Locale Completeness, Character / Width Guards & Tooltip Caps
// ============================================================================

describe('PR-B Suite B: character/width anti-overflow redlines across all 11 supported locales', () => {
  it('B1: enforces label-first formatting and count boundaries (1, 2, 99, 100->99+, 9999->99+) across all 11 locales', async () => {
    const mod = await loadStatusBarModule()
    assert.equal(SUPPORTED_LOCALES.length, 11, 'Expected all 11 supported locales from i18n.ts')

    for (const locale of SUPPORTED_LOCALES) {
      for (const [count, expectedSuffix, forbiddenToken] of [
        [1, '1', '99+'],
        [2, '2', '99+'],
        [99, '99', '99+'],
        [100, '99+', '100'],
        [9999, '99+', '9999']
      ] as const) {
        const view = mod.computeStatusBarView({
          bots: [makeBotInput('b-1', 'Alpha', 'needs_you', { needsYouCount: count })],
          syncState: 'ready',
          syncElapsedMs: 500,
          locale,
          canOpenPanel: true
        })
        const text = view.payload.text ?? ''
        assert.equal(
          /^\d/.test(text),
          false,
          `${locale} count=${count}: must be label-first (not starting with digit), got "${text}"`
        )
        assert.ok(
          text.endsWith(expectedSuffix),
          `${locale} count=${count}: expected suffix "${expectedSuffix}", got "${text}"`
        )
        assert.equal(
          text.includes(forbiddenToken),
          false,
          `${locale} count=${count}: must not contain "${forbiddenToken}", got "${text}"`
        )
        assert.ok(
          countCodePoints(text) <= 32,
          `${locale} count=${count}: text length ${countCodePoints(text)} exceeds 32 ("${text}")`
        )
      }

      // Extreme dual-segment count (P1=100, err=105) stays <= 32 chars and caps both to 99+
      const dualBots: StatusBarBotInput[] = [
        makeBotInput('b-ny', 'Alpha', 'needs_you', { needsYouCount: 100 }),
        ...Array.from({ length: 105 }, (_, i) => makeBotInput(`b-err-${i}`, `Err${i}`, 'error'))
      ]
      const dualView = mod.computeStatusBarView({
        bots: dualBots,
        syncState: 'ready',
        syncElapsedMs: 500,
        locale,
        canOpenPanel: true
      })
      const dualText = dualView.payload.text ?? ''
      assert.ok(
        countCodePoints(dualText) <= 32,
        `${locale} dual 99+ exceeded 32 chars: "${dualText}"`
      )
      assert.equal(dualText.includes('100'), false)
      assert.equal(dualText.includes('105'), false)
      assert.ok(dualText.includes('99+'), `${locale} dual must preserve 99+: "${dualText}"`)
    }
  })

  it('B2: forbids standalone 0, Emoji, and "Bot Fleet" plugin name across all 11 locales and all visible states (P0–P7, P8b)', async () => {
    const mod = await loadStatusBarModule()
    const iconSet = toIconSet(mod.OFFICIAL_STATUS_BAR_ICONS)

    const scenarios: Array<{ label: string; input: Omit<StatusBarComputeInput, 'locale'> }> = [
      { label: 'P0', input: { bots: [makeBotInput('b1', 'A', 'idle')], syncState: 'error', syncElapsedMs: 600 } },
      { label: 'P1', input: { bots: [makeBotInput('b1', 'A', 'needs_you', { needsYouCount: 1 })], syncState: 'ready', syncElapsedMs: 600 } },
      { label: 'P2', input: { bots: [makeBotInput('b1', 'A', 'error')], syncState: 'ready', syncElapsedMs: 600 } },
      { label: 'P3', input: { bots: [makeBotInput('b1', 'A', 'running')], syncState: 'ready', syncElapsedMs: 600 } },
      { label: 'P4', input: { bots: [makeBotInput('b1', 'A', 'just_finished', { unreadCompletionCount: 2 })], syncState: 'ready', syncElapsedMs: 600 } },
      { label: 'P5', input: { bots: [makeBotInput('b1', 'A', 'waiting')], syncState: 'ready', syncElapsedMs: 600 } },
      { label: 'P6', input: { bots: [makeBotInput('b1', 'A', 'idle', { paused: true })], syncState: 'ready', syncElapsedMs: 600 } },
      { label: 'P7', input: { bots: [makeBotInput('b1', 'A', 'idle'), makeBotInput('b2', 'B', 'idle')], syncState: 'ready', syncElapsedMs: 600 } },
      { label: 'P8b', input: { bots: [], syncState: 'syncing', syncElapsedMs: 600 } }
    ]

    for (const locale of SUPPORTED_LOCALES) {
      for (const sc of scenarios) {
        const view = mod.computeStatusBarView({ ...sc.input, locale, canOpenPanel: true })
        assertValidVisiblePayload(view.payload, iconSet, `${locale}/${sc.label}`)
        const text = view.payload.text
        assert.ok(
          countCodePoints(text) <= 32,
          `${locale}/${sc.label}: text exceeds 32 chars ("${text}")`
        )
        assert.equal(
          STANDALONE_ZERO_RE.test(text),
          false,
          `${locale}/${sc.label}: text must never contain standalone 0 ("${text}")`
        )
        assert.equal(
          EMOJI_RE.test(text),
          false,
          `${locale}/${sc.label}: text must never contain Emoji ("${text}")`
        )
        assert.equal(
          BOT_FLEET_NAME_RE.test(text),
          false,
          `${locale}/${sc.label}: text must never repeat plugin name Bot Fleet ("${text}")`
        )
        if (sc.label === 'P7') {
          assert.equal(
            /\d/.test(text),
            false,
            `${locale}/P7: standby text must contain no digits at all ("${text}")`
          )
        }
      }
    }
  })

  it('B3: over-width truncation drops secondary micro-count first, then trims label prefix, NEVER truncating trailing count or 99+', async () => {
    const mod = await loadStatusBarModule()

    const dualBots: StatusBarBotInput[] = [
      makeBotInput('b-ny', 'Alpha', 'needs_you', { needsYouCount: 150 }),
      makeBotInput('b-r1', 'Run1', 'running'),
      makeBotInput('b-r2', 'Run2', 'running')
    ]

    const fullDual = mod.computeStatusBarView({
      bots: dualBots,
      syncState: 'ready',
      syncElapsedMs: 500,
      locale: 'en'
    })
    const fullText = fullDual.payload.text ?? ''
    assert.ok(fullText.includes('·'), `Baseline dual text should contain "·": "${fullText}"`)
    const primaryOnlyLength = countCodePoints(fullText.split('·')[0].trim())

    // Step 1: cap tight enough to exclude secondary but accommodate full primary
    const dropSecondaryCap = primaryOnlyLength + 1
    const droppedSecondary = mod.computeStatusBarView({
      bots: dualBots,
      syncState: 'ready',
      syncElapsedMs: 500,
      locale: 'en',
      maxTextChars: dropSecondaryCap
    })
    const droppedText = droppedSecondary.payload.text ?? ''
    assert.ok(countCodePoints(droppedText) <= dropSecondaryCap)
    assert.equal(
      droppedText.includes('·'),
      false,
      `Step 1 must drop secondary segment first: "${droppedText}"`
    )
    assert.ok(
      droppedText.endsWith('99+'),
      `Step 1 must preserve trailing 99+: "${droppedText}"`
    )

    // Step 2: cap tighter than primary alone -> truncates label prefix only, NEVER trailing 99+ or number
    const tightCap = 6
    const trimmed99Plus = mod.computeStatusBarView({
      bots: dualBots,
      syncState: 'ready',
      syncElapsedMs: 500,
      locale: 'en',
      maxTextChars: tightCap
    })
    const trimmed99Text = trimmed99Plus.payload.text ?? ''
    assert.ok(countCodePoints(trimmed99Text) <= tightCap, `Expected <= ${tightCap}, got "${trimmed99Text}"`)
    assert.ok(
      trimmed99Text.endsWith('99+'),
      `Trailing "99+" must NEVER be truncated: "${trimmed99Text}"`
    )

    const trimmedNum = mod.computeStatusBarView({
      bots: [makeBotInput('b-ny', 'Alpha', 'needs_you', { needsYouCount: 42 })],
      syncState: 'ready',
      syncElapsedMs: 500,
      locale: 'en',
      maxTextChars: 5
    })
    const trimmedNumText = trimmedNum.payload.text ?? ''
    assert.ok(countCodePoints(trimmedNumText) <= 5)
    assert.ok(
      trimmedNumText.endsWith('42'),
      `Trailing number "42" must NEVER be truncated: "${trimmedNumText}"`
    )
  })

  it('B4: tooltip enforces 4-part layout, <=18-grapheme safe bot names, (k) merging, cross-state dedup, and 3+N / 2+N listing caps', async () => {
    const mod = await loadStatusBarModule()

    // 1. Same-bot (k) merging + cross-state dedup (Omega is running_needs_you, Beta is running)
    const dedupView = mod.computeStatusBarView({
      bots: [
        makeBotInput('b-omega', 'Omega', 'running_needs_you', { needsYouCount: 3 }),
        makeBotInput('b-beta', 'Beta', 'running')
      ],
      syncState: 'ready',
      syncElapsedMs: 500,
      locale: 'en',
      canOpenPanel: true
    })
    const dedupTooltip = dedupView.payload.tooltip ?? ''
    const dedupLines = dedupTooltip.split('\n')
    assert.ok(
      dedupLines.length >= 3 && dedupLines.length <= 4,
      `Expected 3-4 lines for 2 groups (overview + 1-2 detail + click hint), got ${dedupLines.length}: ${JSON.stringify(dedupLines)}`
    )
    const dedupMiddle = dedupLines.slice(1, -1)
    assert.equal(dedupMiddle.length, 2, `Expected 2 middle detail lines, got: ${JSON.stringify(dedupMiddle)}`)
    assert.ok(
      dedupMiddle[0].includes('Omega (3)'),
      `Primary detail line must merge multi-item bot as "Omega (3)": "${dedupMiddle[0]}"`
    )
    assert.equal(
      dedupMiddle[1].includes('Omega'),
      false,
      `Cross-state bot Omega must NOT repeat in secondary group line: "${dedupMiddle[1]}"`
    )
    assert.ok(
      dedupMiddle[1].includes('Beta'),
      `Secondary group line must list Beta: "${dedupMiddle[1]}"`
    )

    // 2. Group caps: primary max 3 + "+N" (5 bots -> +2), secondary max 2 + "+N" (4 bots -> +2)
    const capView = mod.computeStatusBarView({
      bots: [
        makeBotInput('p1-1', 'Alpha', 'needs_you', { needsYouCount: 1, lastActivityAt: BASE_NOW - 100 }),
        makeBotInput('p1-2', 'Bravo', 'needs_you', { needsYouCount: 1, lastActivityAt: BASE_NOW - 200 }),
        makeBotInput('p1-3', 'Charlie', 'needs_you', { needsYouCount: 1, lastActivityAt: BASE_NOW - 300 }),
        makeBotInput('p1-4', 'DeltaHidden', 'needs_you', { needsYouCount: 1, lastActivityAt: BASE_NOW - 400 }),
        makeBotInput('p1-5', 'EchoHidden', 'needs_you', { needsYouCount: 1, lastActivityAt: BASE_NOW - 500 }),
        makeBotInput('r-1', 'Foxtrot', 'running', { lastActivityAt: BASE_NOW - 100 }),
        makeBotInput('r-2', 'Golf', 'running', { lastActivityAt: BASE_NOW - 200 }),
        makeBotInput('r-3', 'HotelHidden', 'running', { lastActivityAt: BASE_NOW - 300 }),
        makeBotInput('r-4', 'IndiaHidden', 'running', { lastActivityAt: BASE_NOW - 400 })
      ],
      syncState: 'ready',
      syncElapsedMs: 500,
      locale: 'en',
      canOpenPanel: true
    })
    const capMiddle = (capView.payload.tooltip ?? '').split('\n').slice(1, -1)
    assert.equal(capMiddle.length, 2)
    assert.ok(capMiddle[0].includes('+2'), `Primary group (5 bots) must show "+2": "${capMiddle[0]}"`)
    assert.equal(capMiddle[0].includes('DeltaHidden'), false)
    assert.equal(capMiddle[0].includes('EchoHidden'), false)
    assert.ok(capMiddle[1].includes('+2'), `Secondary group (4 bots) must show "+2": "${capMiddle[1]}"`)
    assert.equal(capMiddle[1].includes('HotelHidden'), false)
    assert.equal(capMiddle[1].includes('IndiaHidden'), false)

    // 3. Single bot name <= 18 graphemes, surrogate-pair safe, and zero Emoji
    const longAscii = 'AutonomousDeploymentCoordinatorBot1234567890'
    const longCjk = '超級無敵長名字的自動化測試機器人專員一二三四五六七八九十'
    const emojiAndNonBmp = '🚀🔥𠀀𠀁𠀂𠀃𠀄𠀅𠀆𠀇𠀈𠀉𠀊𠀋𠀌𠀍𠀎𠀏𠀐𠀑𠀒𠀓𠀔𠀕'

    for (const [label, rawName] of [
      ['ASCII', longAscii],
      ['CJK', longCjk],
      ['Emoji+Surrogate', emojiAndNonBmp]
    ] as const) {
      const view = mod.computeStatusBarView({
        bots: [makeBotInput('b-long', rawName, 'needs_you', { needsYouCount: 1 })],
        syncState: 'ready',
        syncElapsedMs: 500,
        locale: 'en',
        canOpenPanel: true
      })
      const tooltip = view.payload.tooltip ?? ''
      assert.equal(EMOJI_RE.test(tooltip), false, `${label}: tooltip must strip Emoji: "${tooltip}"`)
      assert.equal(
        hasBrokenSurrogate(tooltip),
        false,
        `${label}: tooltip must never split surrogate pair`
      )
      const detailLine = tooltip.split('\n')[1] ?? ''
      assert.ok(detailLine.length > 0, `${label}: expected bot detail line`)
      const colonIdx = detailLine.indexOf(':')
      const displayedName = (colonIdx >= 0 ? detailLine.slice(colonIdx + 1) : detailLine).trim()
      assert.ok(
        countGraphemes(displayedName) <= 18,
        `${label}: displayed bot name exceeds 18 graphemes (${countGraphemes(displayedName)}): "${displayedName}"`
      )
    }
  })

  it('B5: enforces tooltip UTF-16 <= 256 across all 11 locales with 22 long-name bots while preserving first & last lines intact', async () => {
    const mod = await loadStatusBarModule()

    const shortBaselineBots: StatusBarBotInput[] = [
      makeBotInput('ny-1', 'A', 'needs_you', { needsYouCount: 25 }),
      makeBotInput('err-1', 'E', 'error'),
      makeBotInput('run-1', 'R', 'running')
    ]

    const extremeLongBots: StatusBarBotInput[] = [
      ...Array.from({ length: 10 }, (_, i) =>
        makeBotInput(`ny-${i}`, `🚀極長中文名稱與SuperLongAsciiBotIdentifier_${i}_End`, 'needs_you', {
          needsYouCount: i === 0 ? 16 : 1,
          lastActivityAt: BASE_NOW - i * 100
        })
      ),
      makeBotInput('err-1', '🔥超長異常機器人名稱ErrorDiagnosticAgentIdentifier_01', 'error'),
      ...Array.from({ length: 11 }, (_, i) =>
        makeBotInput(`run-${i}`, `⚡執行中超長名稱WorkerOrchestrationBotIdentifier_${i}`, 'running', {
          lastActivityAt: BASE_NOW - i * 100
        })
      )
    ]

    for (const locale of SUPPORTED_LOCALES) {
      const shortView = mod.computeStatusBarView({
        bots: shortBaselineBots,
        syncState: 'ready',
        syncElapsedMs: 500,
        locale,
        canOpenPanel: true
      })
      const longView = mod.computeStatusBarView({
        bots: extremeLongBots,
        syncState: 'ready',
        syncElapsedMs: 500,
        locale,
        canOpenPanel: true
      })

      const shortTooltip = shortView.payload.tooltip ?? ''
      const longTooltip = longView.payload.tooltip ?? ''
      assert.ok(
        longTooltip.length <= 256,
        `${locale}: tooltip UTF-16 length ${longTooltip.length} exceeds 256`
      )
      assert.equal(EMOJI_RE.test(longTooltip), false, `${locale}: tooltip must not contain Emoji`)
      assert.equal(hasBrokenSurrogate(longTooltip), false, `${locale}: broken surrogate in tooltip`)

      const shortLines = shortTooltip.split('\n')
      const longLines = longTooltip.split('\n')
      assert.ok(
        longLines.length >= 2 && longLines.length <= 4,
        `${locale}: expected 2–4 tooltip lines, got ${longLines.length}`
      )
      // Overflow compression MUST ONLY affect middle detail lines; first & last lines are preserved verbatim
      assert.equal(
        longLines[0],
        shortLines[0],
        `${locale}: first overview line was altered/truncated under overflow`
      )
      assert.equal(
        longLines[longLines.length - 1],
        shortLines[shortLines.length - 1],
        `${locale}: last click-preview line was altered/truncated under overflow`
      )
    }
  })
})

// ============================================================================
// Suite C — Click Behavior Contract & Honest Tooltip Click Preview
// ============================================================================

describe('PR-B Suite C: click routing, safe panel open, fallback degradation, and tooltip click-preview honesty', () => {
  it('C1: aligns computeStatusBarView clickTarget and tooltip last-line hint honestly across capability states', async () => {
    const mod = await loadStatusBarModule()

    // P0 -> resync
    const vP0 = mod.computeStatusBarView({
      bots: [],
      syncState: 'error',
      syncElapsedMs: 500,
      locale: 'en',
      canOpenPanel: true
    })
    assert.deepEqual(vP0.clickTarget, { kind: 'resync' })

    // P1 -> focus-needs-you (picks most urgent needs-you bot & its chatId)
    const vP1 = mod.computeStatusBarView({
      bots: [
        makeBotInput('b-idle', 'IdleBot', 'idle'),
        makeBotInput('b-ny', 'UrgentBot', 'needs_you', {
          needsYouCount: 2,
          needsYouItems: [{ uid: 'ny-88', chatId: 'chat-ny-88', title: 'Merge?' }]
        })
      ],
      syncState: 'ready',
      syncElapsedMs: 500,
      locale: 'en',
      canOpenPanel: true
    })
    assert.deepEqual(vP1.clickTarget, {
      kind: 'focus-needs-you',
      botId: 'b-ny',
      chatId: 'chat-ny-88'
    })

    // needsYou === 0 + canOpenPanel: true -> open-panel
    const vOpen = mod.computeStatusBarView({
      bots: [makeBotInput('b-idle', 'IdleBot', 'idle')],
      syncState: 'ready',
      syncElapsedMs: 500,
      locale: 'en',
      canOpenPanel: true
    })
    assert.deepEqual(vOpen.clickTarget, { kind: 'open-panel' })

    // needsYou === 0 + canOpenPanel: false + runningBots > 0 -> focus-running
    const vFocusRunning = mod.computeStatusBarView({
      bots: [makeBotInput('b-run', 'RunBot', 'running')],
      syncState: 'ready',
      syncElapsedMs: 500,
      locale: 'en',
      canOpenPanel: false
    })
    assert.deepEqual(vFocusRunning.clickTarget, { kind: 'focus-running', botId: 'b-run' })

    // needsYou === 0 + canOpenPanel: false + runningBots === 0 -> status-summary
    const vSummary = mod.computeStatusBarView({
      bots: [makeBotInput('b-idle', 'IdleBot', 'idle')],
      syncState: 'ready',
      syncElapsedMs: 500,
      locale: 'en',
      canOpenPanel: false
    })
    assert.deepEqual(vSummary.clickTarget, { kind: 'status-summary' })

    // Tooltip honesty: unconfirmed (null/undefined) or known-failed (false) MUST NOT claim opening panel
    for (const locale of SUPPORTED_LOCALES) {
      const confirmed = mod.computeStatusBarView({
        bots: [makeBotInput('b-idle', 'IdleBot', 'idle')],
        syncState: 'ready',
        syncElapsedMs: 500,
        locale,
        canOpenPanel: true
      })
      const unconfirmed = mod.computeStatusBarView({
        bots: [makeBotInput('b-idle', 'IdleBot', 'idle')],
        syncState: 'ready',
        syncElapsedMs: 500,
        locale,
        canOpenPanel: null
      })
      const failed = mod.computeStatusBarView({
        bots: [makeBotInput('b-idle', 'IdleBot', 'idle')],
        syncState: 'ready',
        syncElapsedMs: 500,
        locale,
        canOpenPanel: false
      })

      const confirmedHint = (confirmed.payload.tooltip ?? '').split('\n').at(-1) ?? ''
      const unconfirmedHint = (unconfirmed.payload.tooltip ?? '').split('\n').at(-1) ?? ''
      const failedHint = (failed.payload.tooltip ?? '').split('\n').at(-1) ?? ''

      assert.notEqual(
        unconfirmedHint,
        confirmedHint,
        `${locale}: unconfirmed capability must not claim panel open ("${unconfirmedHint}")`
      )
      assert.notEqual(
        failedHint,
        confirmedHint,
        `${locale}: known-failed capability must not claim panel open ("${failedHint}")`
      )
      if (locale === 'en' || locale === 'zh-TW' || locale === 'zh-CN') {
        assert.equal(
          MISLEADING_OPEN_PANEL_RE.test(unconfirmedHint),
          false,
          `${locale}: unconfirmed hint misleadingly mentions opening panel: "${unconfirmedHint}"`
        )
        assert.equal(
          MISLEADING_OPEN_PANEL_RE.test(failedHint),
          false,
          `${locale}: failed hint misleadingly mentions opening panel: "${failedHint}"`
        )
      }
    }
  })

  it('C2: clicking status bar when needsYou > 0 jumps straight to most urgent needs-you chat and NEVER calls sidebar.right.toggle or plugin open', async () => {
    let openPanelCalled = 0
    await withStatusBarEngine(
      {
        bots: [
          { id: 'bot-idle', dir: 'idle', name: 'Idle Bot' },
          { id: 'bot-run', dir: 'run', name: 'Run Bot', initialHostState: 'working' },
          { id: 'bot-urgent', dir: 'urgent', name: 'Urgent Bot' }
        ],
        cliExecFn: async (args) => {
          if (args[0] === 'bot' && args[1] === 'chats' && args[2] === 'open') {
            return { ok: true, result: { opened: true } }
          }
          return { ok: true, result: { worktrees: [], workers: [], items: [] } }
        },
        engineOptions: {
          openPluginPanel: async () => {
            openPanelCalled += 1
            return { ok: true }
          }
        }
      },
      async (ctx) => {
        ctx.engine.applyNeedsYouItems(
          'bot-urgent',
          [
            {
              uid: 'ny-901',
              number: 901,
              title: 'Approve PR #901',
              question: 'Ship now?',
              chatId: 'chat-urgent-901',
              chatKind: 'chat',
              prLink: null
            }
          ],
          BASE_NOW + 1_000
        )

        ctx.cliCalls.length = 0
        await ctx.runCommand(EXPECTED_STATUS_BAR_COMMAND_ID)

        ctx.assertNeverCalledSidebarToggle()
        assert.equal(openPanelCalled, 0, 'Must not call openPluginPanel when needsYou > 0')

        const chatOpenCall = ctx.cliCalls.find(
          (args) => args[0] === 'bot' && args[1] === 'chats' && args[2] === 'open'
        )
        assert.ok(
          chatOpenCall,
          `Expected direct bot chats open for urgent needs-you item, saw CLI calls: ${JSON.stringify(ctx.cliCalls)}`
        )
        assert.ok(chatOpenCall.includes('Urgent Bot'))
        assert.ok(chatOpenCall.some((arg) => arg.includes('chat-urgent-901')))
        assert.ok(chatOpenCall.includes('--focus'))
      }
    )
  })

  it('C3: clicking status bar when needsYou === 0 opens panel idempotently via official CLI argv across P3–P7 and NEVER calls sidebar.right.toggle', async () => {
    // Part 1: Default CLI path (no openPluginPanel injection) verifies exact `orca plugin open` argv
    await withStatusBarEngine(
      {
        bots: [
          { id: 'bot-a', dir: 'a', name: 'Bot Alpha' },
          { id: 'bot-b', dir: 'b', name: 'Bot Beta' }
        ],
        cliExecFn: async (args) => {
          if (args[0] === 'plugin' && args[1] === 'open') {
            return { ok: true, result: { opened: true } }
          }
          return { ok: true, result: { worktrees: [], workers: [], items: [] } }
        },
        engineOptions: {
          pluginKey: 'wilsonliu123.bot-fleet'
        }
      },
      async (ctx) => {
        ctx.cliCalls.length = 0
        ctx.hostCalls.length = 0

        await ctx.runCommand(EXPECTED_STATUS_BAR_COMMAND_ID)

        ctx.assertNeverCalledSidebarToggle()
        const pluginOpenCall = ctx.cliCalls.find(
          (args) => args[0] === 'plugin' && args[1] === 'open'
        )
        assert.ok(
          pluginOpenCall,
          `Expected "orca plugin open" CLI invocation, saw: ${JSON.stringify(ctx.cliCalls)}`
        )
        assert.equal(pluginOpenCall[2], 'wilsonliu123.bot-fleet')
        const panelIdx = pluginOpenCall.indexOf('--panel')
        assert.ok(panelIdx >= 3 && pluginOpenCall[panelIdx + 1] === 'fleet')
        const envIdx = pluginOpenCall.indexOf('--environment')
        assert.ok(envIdx >= 3 && pluginOpenCall[envIdx + 1] === 'local')
        assert.ok(pluginOpenCall.includes('--json'))

        const workspaceOpens = ctx.hostCalls.filter((c) => c.method === 'workspace.open')
        assert.equal(
          workspaceOpens.length,
          0,
          'Opening panel successfully must not hijack workspace via workspace.open'
        )
      }
    )

    // Part 2: Injected openPluginPanel across P3 (running), P4 (just_finished), P5 (waiting), P7 (standby)
    let openPanelCount = 0
    await withStatusBarEngine(
      {
        bots: [{ id: 'bot-a', dir: 'a', name: 'Bot Alpha' }],
        engineOptions: {
          openPluginPanel: async () => {
            openPanelCount += 1
            return { ok: true }
          }
        }
      },
      async (ctx) => {
        // P7 standby
        await ctx.runCommand(EXPECTED_STATUS_BAR_COMMAND_ID)
        // P3 running
        ctx.emit('agent.status.changed', {
          workspaceId: 'folder:bot-a',
          workspaceListId: 'folder:bot-a',
          paneKey: 'pane-1',
          state: 'working',
          receivedAt: BASE_NOW + 2_000
        })
        await ctx.runCommand(EXPECTED_STATUS_BAR_COMMAND_ID)
        // P4 just_finished
        ctx.emit('agent.status.changed', {
          workspaceId: 'folder:bot-a',
          workspaceListId: 'folder:bot-a',
          paneKey: 'pane-1',
          state: 'done',
          receivedAt: BASE_NOW + 3_000
        })
        await ctx.runCommand(EXPECTED_STATUS_BAR_COMMAND_ID)
        // P5 waiting
        ctx.emit('agent.status.changed', {
          workspaceId: 'folder:bot-a',
          workspaceListId: 'folder:bot-a',
          paneKey: 'pane-1',
          state: 'waiting',
          receivedAt: BASE_NOW + 4_000
        })
        await ctx.runCommand(EXPECTED_STATUS_BAR_COMMAND_ID)

        assert.equal(openPanelCount, 4, 'Expected openPluginPanel called for P7, P3, P4, and P5')
        ctx.assertNeverCalledSidebarToggle()
      }
    )
  })

  it('C4: when openPluginPanel fails (no_workspace) and runningBots > 0, degrades to focusBotHome and never calls sidebar.right.toggle', async () => {
    await withStatusBarEngine(
      {
        bots: [
          { id: 'bot-idle', dir: 'idle', name: 'Idle Bot' },
          { id: 'bot-run', dir: 'run', name: 'Active Runner', initialHostState: 'working' }
        ],
        engineOptions: {
          openPluginPanel: async () => ({ ok: false, errorCode: 'no_workspace' })
        }
      },
      async (ctx) => {
        ctx.hostCalls.length = 0
        await ctx.runCommand(EXPECTED_STATUS_BAR_COMMAND_ID)

        ctx.assertNeverCalledSidebarToggle()
        const openedRunningBot = ctx.hostCalls.some(
          (c) =>
            c.method === 'workspace.open' &&
            (c.params as { workspaceId?: string } | undefined)?.workspaceId === 'folder:bot-run'
        )
        assert.equal(
          openedRunningBot,
          true,
          `Expected fallback focusBotHome on running bot, hostCalls: ${JSON.stringify(ctx.hostCalls)}`
        )
      }
    )
  })

  it('C5: when openPluginPanel fails (no_workspace) and runningBots === 0, NEVER hijacks workspace and returns single-line human summary string', async () => {
    await withStatusBarEngine(
      {
        bots: [
          { id: 'bot-a', dir: 'a', name: 'Bot Alpha' },
          { id: 'bot-b', dir: 'b', name: 'Bot Beta' }
        ],
        engineOptions: {
          openPluginPanel: async () => ({ ok: false, errorCode: 'no_workspace' })
        }
      },
      async (ctx) => {
        ctx.hostCalls.length = 0
        ctx.cliCalls.length = 0

        const result = await ctx.runCommand(EXPECTED_STATUS_BAR_COMMAND_ID)

        ctx.assertNeverCalledSidebarToggle()
        const workspaceOpens = ctx.hostCalls.filter((c) => c.method === 'workspace.open')
        assert.equal(
          workspaceOpens.length,
          0,
          'Must NEVER hijack workspace via workspace.open when runningBots === 0'
        )
        const chatOpens = ctx.cliCalls.filter(
          (args) => args[0] === 'bot' && args[1] === 'chats' && args[2] === 'open'
        )
        assert.equal(chatOpens.length, 0, 'Must NEVER open bot chat when runningBots === 0')

        assert.equal(
          typeof result,
          'string',
          `Expected single-line human summary string, got: ${JSON.stringify(result)}`
        )
        const summary = result as string
        assert.ok(summary.trim().length > 0, 'Summary string must be non-empty')
        assert.equal(/[\r\n]/.test(summary), false, `Summary must be single-line: "${summary}"`)
        assert.equal(EMOJI_RE.test(summary), false, `Summary must not contain Emoji: "${summary}"`)
      }
    )
  })

  it('C6: clicking status bar on P0 sync failure triggers resync, recovers out of P0, and NEVER calls sidebar.right.toggle', async () => {
    let failWorkspaceList = true
    let workspaceListCalls = 0

    await withStatusBarEngine(
      {
        bots: [{ id: 'bot-a', dir: 'a', name: 'Bot Alpha' }],
        workspaceListImpl: async (defaultWorkspaces) => {
          workspaceListCalls += 1
          if (failWorkspaceList) {
            throw new Error('host workspace.list temporarily unavailable')
          }
          return {
            workspaces: defaultWorkspaces,
            truncated: false,
            statusTruncated: false
          }
        },
        engineOptions: {
          openPluginPanel: async () => ({ ok: true })
        }
      },
      async (ctx) => {
        await flushMicrotasks()
        const beforeClick = ctx.statusBarUpdates.at(-1)
        assert.ok(beforeClick, 'Expected statusBar.update during P0 sync failure')
        assert.equal(beforeClick.tone, 'danger')
        assert.equal(beforeClick.icon, 'error')
        assert.equal(beforeClick.visible, true)

        const callsBefore = workspaceListCalls
        failWorkspaceList = false
        await ctx.runCommand(EXPECTED_STATUS_BAR_COMMAND_ID)
        await flushMicrotasks()

        ctx.assertNeverCalledSidebarToggle()
        assert.ok(
          workspaceListCalls > callsBefore,
          'P0 click must trigger a fresh host workspace resync'
        )
        const afterClick = ctx.statusBarUpdates.at(-1)
        assert.ok(afterClick, 'Expected statusBar.update after P0 recovery')
        assert.notEqual(
          afterClick.tone,
          'danger',
          `Expected recovery out of P0 danger tone, got: ${JSON.stringify(afterClick)}`
        )
      }
    )
  })
})

// ============================================================================
// Suite D — Manifest & Compatibility Redlines (`orca-plugin.json`)
// ============================================================================

describe('PR-B Suite D: orca-plugin.json manifest contributions and zero-expansion compatibility guards', () => {
  it('D1: declares fleet-status statusBarItem (omitting alignment) and bot-fleet.statusBarClick command', () => {
    const manifest = JSON.parse(fs.readFileSync(MANIFEST_PATH, 'utf8')) as {
      contributes?: {
        statusBarItems?: Array<Record<string, unknown>>
        commands?: Array<Record<string, unknown>>
      }
    }

    const items = manifest.contributes?.statusBarItems
    assert.ok(Array.isArray(items) && items.length >= 1, 'contributes.statusBarItems must be declared')

    const fleetItem = items.find((item) => item.id === EXPECTED_STATUS_BAR_ITEM_ID)
    assert.ok(fleetItem, `contributes.statusBarItems must contain id "${EXPECTED_STATUS_BAR_ITEM_ID}"`)
    assert.equal(fleetItem.command, EXPECTED_STATUS_BAR_COMMAND_ID)
    assert.equal(
      'alignment' in fleetItem,
      false,
      'statusBarItems entry MUST omit the alignment field (!("alignment" in item))'
    )

    const commands = manifest.contributes?.commands
    assert.ok(Array.isArray(commands) && commands.length >= 1, 'contributes.commands must be declared')
    const clickCmd = commands.find((cmd) => cmd.id === EXPECTED_STATUS_BAR_COMMAND_ID)
    assert.ok(clickCmd, `contributes.commands must contain id "${EXPECTED_STATUS_BAR_COMMAND_ID}"`)
  })

  it('D2: preserves engines.orca >=1.4.259, exact 4 baseline capabilities, and 0 settings additions', () => {
    const manifest = JSON.parse(fs.readFileSync(MANIFEST_PATH, 'utf8')) as {
      engines?: { orca?: string }
      capabilities?: Array<{ kind?: string }>
      contributes?: { settings?: unknown[] }
    }

    assert.equal(manifest.engines?.orca, EXPECTED_ENGINE_RANGE)

    const capKinds = (manifest.capabilities ?? []).map((c) => c.kind).sort()
    assert.deepEqual(capKinds, [...BASELINE_CAPABILITIES])

    const settings = manifest.contributes?.settings
    assert.ok(
      settings === undefined || (Array.isArray(settings) && settings.length === 0),
      `Expected 0 settings additions, got: ${JSON.stringify(settings)}`
    )
  })
})

// ============================================================================
// Suite E — Hidden-Period Power Saving, Throttling, Dedup, Degradation & Anti-Leak
// ============================================================================

describe('PR-B Suite E: hidden-period power saving, throttling, diff dedup, no-desktop degradation, and anti-leak', () => {
  it('E1: consumes strictly 0 CLI calls and 0 duplicate statusBar.update calls over 5 hidden minutes with no events', async (t) => {
    t.mock.timers.enable({ apis: ['setTimeout', 'setInterval', 'Date'], now: BASE_NOW })
    try {
      await withStatusBarEngine(
        {
          bots: [
            { id: 'bot-1', dir: 'b1', name: 'Bot One' },
            { id: 'bot-2', dir: 'b2', name: 'Bot Two' },
            { id: 'bot-3', dir: 'b3', name: 'Bot Three' }
          ]
        },
        async (ctx) => {
          // Connect panel, let initial sync settle, then hide & disconnect
          await ctx.request('fleet.connect', { visible: true }, 'p-hide')
          await advanceFakeTimers(t.mock.timers, 500, 50)
          await ctx.request('fleet.ping', { visible: false }, 'p-hide')
          await ctx.request('fleet.disconnect', undefined, 'p-hide')
          assert.equal(ctx.engine.hasActivePanels(), false)

          // Ensure initial status bar state has settled before the 5-minute idle window
          await advanceFakeTimers(t.mock.timers, 500, 50)
          assert.ok(
            ctx.statusBarUpdates.length >= 1,
            'Expected initial statusBar.update to have been emitted before hidden idle window'
          )

          ctx.cliCalls.length = 0
          const updatesBeforeIdle = ctx.statusBarUpdates.length

          // Advance 5 full virtual minutes (300_000ms) with zero events
          await advanceFakeTimers(t.mock.timers, 300_000, 10_000)

          assert.equal(
            ctx.cliCalls.length,
            0,
            `Expected strictly 0 CLI calls over 5 hidden idle minutes, saw: ${JSON.stringify(ctx.cliCalls)}`
          )
          assert.equal(
            ctx.statusBarUpdates.length,
            updatesBeforeIdle,
            `Expected strictly 0 duplicate statusBar.update calls over 5 hidden idle minutes`
          )
        }
      )
    } finally {
      t.mock.timers.reset()
    }
  })

  it('E2: updates single targeted bot within 3s on hidden agent.status.changed and clears back to standby within 3s on WAL resolution', async (t) => {
    t.mock.timers.enable({ apis: ['setTimeout', 'setInterval', 'Date'], now: BASE_NOW })
    try {
      let bot2HasNeedsYou = false
      let inFlight = 0
      let maxInFlight = 0
      const queriedBots: string[] = []

      await withStatusBarEngine(
        {
          bots: [
            { id: 'bot-1', dir: 'b1', name: 'Bot One' },
            { id: 'bot-2', dir: 'b2', name: 'Bot Two' },
            { id: 'bot-3', dir: 'b3', name: 'Bot Three' },
            { id: 'bot-4', dir: 'b4', name: 'Bot Four' },
            { id: 'bot-5', dir: 'b5', name: 'Bot Five' }
          ],
          engineOptions: {
            justFinishedTtlMs: 1_000
          },
          cliExecFn: async (args) => {
            inFlight += 1
            if (inFlight > maxInFlight) maxInFlight = inFlight
            try {
              await new Promise((r) => setTimeout(r, 25))
              if (args[0] === 'bot' && args[1] === 'item' && args[2] === 'list') {
                const botName = args[args.indexOf('--bot') + 1]
                queriedBots.push(botName)
                if (botName === 'Bot Two' && bot2HasNeedsYou) {
                  return {
                    ok: true,
                    result: {
                      items: [
                        {
                          uid: 'ny-401',
                          number: 401,
                          status: 'needs_you',
                          title: 'Hidden turn needs decision',
                          question: { eventId: 'e401', text: 'Proceed?' },
                          chat: { id: 'chat-401', kind: 'home' }
                        }
                      ]
                    }
                  }
                }
                return { ok: true, result: { items: [] } }
              }
              return { ok: true, result: { worktrees: [], workers: [], items: [] } }
            } finally {
              inFlight -= 1
            }
          }
        },
        async (ctx) => {
          assert.equal(ctx.engine.hasActivePanels(), false)
          await advanceFakeTimers(t.mock.timers, 500, 50)

          // Step 1: Bot Two completes a turn while hidden and creates a needs_you item
          queriedBots.length = 0
          maxInFlight = 0
          bot2HasNeedsYou = true

          ctx.emit('agent.status.changed', {
            workspaceId: 'folder:bot-2',
            workspaceListId: 'folder:bot-2',
            paneKey: 'pane-b2',
            state: 'working',
            receivedAt: Date.now()
          })
          await advanceFakeTimers(t.mock.timers, 100, 50)

          ctx.emit('agent.status.changed', {
            workspaceId: 'folder:bot-2',
            workspaceListId: 'folder:bot-2',
            paneKey: 'pane-b2',
            state: 'done',
            receivedAt: Date.now()
          })

          await advanceFakeTimers(t.mock.timers, 3_000, 100)

          assert.ok(maxInFlight <= 1, `Expected hidden CLI concurrency <= 1, observed ${maxInFlight}`)
          assert.equal(
            queriedBots.filter((b) => b === 'Bot Two').length,
            1,
            `Expected <= 1 targeted CLI query for Bot Two, saw: ${JSON.stringify(queriedBots)}`
          )
          assert.equal(
            queriedBots.filter((b) => b !== 'Bot Two').length,
            0,
            `Expected 0 CLI queries for unrelated bots, saw: ${JSON.stringify(queriedBots)}`
          )

          const afterArrival = ctx.statusBarUpdates.at(-1)
          assert.ok(afterArrival, 'Expected statusBar.update after hidden needs_you arrival')
          assert.equal(afterArrival.visible, true)
          assert.equal(afterArrival.tone, 'warning')
          assert.equal(afterArrival.icon, 'bell')
          assert.ok(
            (afterArrival.text ?? '').includes('1'),
            `Expected count 1 in status bar text, got "${afterArrival.text}"`
          )

          // Step 2: WAL write reflects resolution (and owner read completion) -> queries priority target set only, restores standby <= 3s
          await ctx.engine.markAllCompletionsRead()
          queriedBots.length = 0
          maxInFlight = 0
          bot2HasNeedsYou = false
          ctx.engine.handleWalDoorbellEvent('bot-items.sqlite-wal')
          await advanceFakeTimers(t.mock.timers, 3_000, 100)

          assert.ok(maxInFlight <= 1, `Expected hidden WAL concurrency <= 1, observed ${maxInFlight}`)
          assert.ok(
            queriedBots.includes('Bot Two'),
            `Expected WAL resolution to query priority bot "Bot Two", saw: ${JSON.stringify(queriedBots)}`
          )
          assert.ok(
            new Set(queriedBots).size < 5,
            `Hidden WAL must query priority set only, NOT all 5 bots: ${JSON.stringify(queriedBots)}`
          )

          const afterResolved = ctx.statusBarUpdates.at(-1)
          assert.ok(afterResolved, 'Expected statusBar.update after WAL resolution')
          assert.equal(afterResolved.visible, true)
          assert.equal(afterResolved.tone, 'neutral')
          assert.equal(afterResolved.icon, 'bot')
          assert.equal(
            /\d/.test(afterResolved.text ?? ''),
            false,
            `Restored standby text must have no digits/0: "${afterResolved.text}"`
          )
        }
      )
    } finally {
      t.mock.timers.reset()
    }
  })

  it('E3: throttles 10 rapid hidden WAL bursts across 21 bots with concurrency <= 1 and zero full-fleet fan-out', async (t) => {
    t.mock.timers.enable({ apis: ['setTimeout', 'setInterval', 'Date'], now: BASE_NOW })
    try {
      const bots21: BotFixtureSpec[] = Array.from({ length: 21 }, (_, idx) => {
        const num = String(idx + 1).padStart(2, '0')
        return {
          id: `bot-${num}`,
          dir: `b-${num}`,
          name: `Bot ${num}`,
          initialHostState: idx === 6 ? 'working' : 'inactive'
        }
      })

      let inFlight = 0
      let maxInFlight = 0
      const queriedBots: string[] = []
      const forbiddenCommands: string[][] = []

      await withStatusBarEngine(
        {
          bots: bots21,
          cliExecFn: async (args) => {
            inFlight += 1
            if (inFlight > maxInFlight) maxInFlight = inFlight
            try {
              if (
                (args[0] === 'bot' && args[1] === 'chats') ||
                args[0] === 'automations' ||
                (args[0] === 'orchestration' && (args[1] === 'inbox' || args[1] === 'worker-list'))
              ) {
                forbiddenCommands.push([...args])
              }
              await new Promise((r) => setTimeout(r, 30))
              if (args[0] === 'bot' && args[1] === 'item' && args[2] === 'list') {
                queriedBots.push(args[args.indexOf('--bot') + 1])
                return { ok: true, result: { items: [] } }
              }
              return { ok: true, result: { worktrees: [], workers: [], items: [] } }
            } finally {
              inFlight -= 1
            }
          }
        },
        async (ctx) => {
          assert.equal(ctx.engine.hasActivePanels(), false)
          // Seed Bot 03 as a priority needs_you target alongside running Bot 07
          ctx.engine.applyNeedsYouItems(
            'bot-03',
            [
              {
                uid: 'ny-21-1',
                number: 1,
                title: 'Priority item',
                question: 'Confirm?',
                chatId: 'chat-03',
                chatKind: 'home',
                prLink: null
              }
            ],
            Date.now()
          )
          await advanceFakeTimers(t.mock.timers, 500, 50)

          ctx.cliCalls.length = 0
          queriedBots.length = 0
          maxInFlight = 0

          // Fire 10 rapid WAL writes spaced 50ms apart
          for (let i = 0; i < 10; i += 1) {
            ctx.engine.handleWalDoorbellEvent('bot-items.sqlite-wal')
            await advanceFakeTimers(t.mock.timers, 50, 50)
          }

          // Advance through debounce + cooldown window
          await advanceFakeTimers(t.mock.timers, 10_000, 50)

          assert.ok(maxInFlight <= 1, `Hidden WAL concurrency must be <= 1, observed ${maxInFlight}`)
          assert.ok(
            queriedBots.length >= 1,
            'Expected at least 1 priority target query after hidden WAL burst'
          )
          const distinctBots = new Set(queriedBots)
          assert.ok(
            distinctBots.size <= 5 && distinctBots.size < 21,
            `Hidden WAL must NOT fan out to all 21 bots; queried ${distinctBots.size} distinct bots: ${JSON.stringify([...distinctBots])}`
          )
          assert.ok(
            ctx.cliCalls.length <= 6,
            `Expected debounced/cooled-down CLI count <= 6 across 10 WAL bursts, got ${ctx.cliCalls.length}`
          )
          assert.equal(
            forbiddenCommands.length,
            0,
            `Hidden period must never call bot chats/automations/inbox/worker-list: ${JSON.stringify(forbiddenCommands)}`
          )
        }
      )
    } finally {
      t.mock.timers.reset()
    }
  })

  it('E4: deduplicates identical statusBar.update payloads (unit isSameStatusBarPayload + FleetEngine integration)', async () => {
    const mod = await loadStatusBarModule()

    const basePayload: StatusBarRenderPayload = {
      id: EXPECTED_STATUS_BAR_ITEM_ID,
      visible: true,
      text: 'Standby',
      icon: 'bot',
      tone: 'neutral',
      tooltip: 'All 2 bots on standby\nClick to open Bot Fleet panel'
    }

    assert.equal(mod.isSameStatusBarPayload(basePayload, { ...basePayload }), true)
    assert.equal(mod.isSameStatusBarPayload(null, null), true)
    assert.equal(mod.isSameStatusBarPayload(undefined, null), true)
    assert.equal(mod.isSameStatusBarPayload(basePayload, null), false)
    assert.equal(mod.isSameStatusBarPayload(basePayload, { ...basePayload, visible: false }), false)
    assert.equal(mod.isSameStatusBarPayload(basePayload, { ...basePayload, text: 'Running 1' }), false)
    assert.equal(mod.isSameStatusBarPayload(basePayload, { ...basePayload, icon: 'activity' }), false)
    assert.equal(mod.isSameStatusBarPayload(basePayload, { ...basePayload, tone: 'accent' }), false)
    assert.equal(mod.isSameStatusBarPayload(basePayload, { ...basePayload, tooltip: 'Changed' }), false)

    // Integration: FleetEngine suppresses duplicate updates and emits on real state transitions
    await withStatusBarEngine(
      {
        bots: [
          { id: 'bot-1', dir: 'b1', name: 'Bot One' },
          { id: 'bot-2', dir: 'b2', name: 'Bot Two' }
        ]
      },
      async (ctx) => {
        await flushMicrotasks()
        const countAfterStart = ctx.statusBarUpdates.length
        assert.ok(countAfterStart >= 1, 'Expected initial statusBar.update after start()')

        // Repeated identical workspace sync must NOT call statusBar.update again
        await ctx.engine.syncHostWorkspaces()
        await ctx.engine.syncHostWorkspaces()
        await flushMicrotasks()
        assert.equal(
          ctx.statusBarUpdates.length,
          countAfterStart,
          'Identical state must not trigger duplicate statusBar.update calls'
        )

        // Real transition (idle -> working) MUST trigger statusBar.update with accent/activity
        ctx.emit('agent.status.changed', {
          workspaceId: 'folder:bot-1',
          workspaceListId: 'folder:bot-1',
          paneKey: 'pane-1',
          state: 'working',
          receivedAt: BASE_NOW + 5_000
        })
        await flushMicrotasks()

        assert.equal(
          ctx.statusBarUpdates.length,
          countAfterStart + 1,
          'Expected exactly 1 new statusBar.update on state transition'
        )
        const latest = ctx.statusBarUpdates.at(-1)!
        assert.equal(latest.icon, 'activity')
        assert.equal(latest.tone, 'accent')
        assert.equal(latest.visible, true)
      }
    )
  })

  it('E5: degrades silently in no-desktop hosts (has("statusBar.update")===false or unavailable error) without throwing or breaking engine flows', async () => {
    // Case 1: host.has('statusBar.update') === false
    await withStatusBarEngine(
      {
        bots: [{ id: 'bot-1', dir: 'b1', name: 'Bot One' }],
        hasStatusBarHost: false,
        engineOptions: {
          enableStatusBar: true
        }
      },
      async (ctx) => {
        ctx.emit('agent.status.changed', {
          workspaceId: 'folder:bot-1',
          workspaceListId: 'folder:bot-1',
          paneKey: 'pane-1',
          state: 'working',
          receivedAt: BASE_NOW + 1_000
        })
        ctx.engine.handleWalDoorbellEvent('bot-items.sqlite-wal')
        await flushMicrotasks()

        assert.equal(
          ctx.statusBarUpdates.length,
          0,
          'Must not call statusBar.update when host.has("statusBar.update") is false'
        )
        const snap = ctx.engine.buildSnapshot()
        assert.equal(snap.bots.find((b) => b.id === 'bot-1')?.state, 'running')
      }
    )

    // Case 2: host.has('statusBar.update') === true, but statusBar.update rejects with `unavailable`
    await withStatusBarEngine(
      {
        bots: [{ id: 'bot-1', dir: 'b1', name: 'Bot One' }],
        hasStatusBarHost: true,
        statusBarUpdateImpl: async () => {
          const err = Object.assign(new Error('Desktop window unavailable'), {
            code: 'unavailable',
            retryable: false
          })
          throw err
        }
      },
      async (ctx) => {
        ctx.emit('agent.status.changed', {
          workspaceId: 'folder:bot-1',
          workspaceListId: 'folder:bot-1',
          paneKey: 'pane-1',
          state: 'working',
          receivedAt: BASE_NOW + 2_000
        })
        await flushMicrotasks()

        // Engine remains healthy and continues processing snapshots/RPCs cleanly
        const snap = ctx.engine.buildSnapshot()
        assert.equal(snap.bots.find((b) => b.id === 'bot-1')?.state, 'running')
        assert.ok(ctx.statusBarUpdates.length >= 1, 'Expected initial statusBar.update attempt before silent degrade')
      }
    )
  })

  it('E6: bounds per-bot liveChatStates strictly to <= 50 entries (verified via public fleet.botChats RPC)', async () => {
    const totalChats = 65
    const chatIds = Array.from(
      { length: totalChats },
      (_, idx) => `00000000-0000-4000-8000-${String(idx + 1).padStart(12, '0')}`
    )

    await withStatusBarEngine(
      {
        bots: [{ id: 'bot-1', dir: 'b1', name: 'Bot One' }],
        cliExecFn: async (args) => {
          if (args[0] === 'bot' && args[1] === 'chats' && args[2] === '--bot') {
            return {
              ok: true,
              result: {
                chats: chatIds.map((id, idx) => ({
                  id,
                  title: `Chat ${idx + 1}`,
                  home: idx === 0,
                  closed: false,
                  lastActivityAt: BASE_NOW + (idx + 1) * 1_000
                }))
              }
            }
          }
          if (args[0] === 'bot' && args[1] === 'chats' && args[2] === 'close') {
            return { ok: true, result: {} }
          }
          return { ok: true, result: { worktrees: [], workers: [], items: [] } }
        }
      },
      async (ctx) => {
        // Emit 65 distinct structured chat working events on the same bot
        for (let i = 0; i < totalChats; i += 1) {
          ctx.emit('agent.status.changed', {
            workspaceId: 'folder:bot-1',
            workspaceListId: 'folder:bot-1',
            paneKey: `structured-agent-session-${chatIds[i]}:pane-1`,
            state: 'working',
            receivedAt: BASE_NOW + (i + 1) * 1_000
          })
        }

        const chatsRes = await ctx.request<FleetBotChatsResponse>('fleet.botChats', {
          botId: 'bot-1'
        })
        assert.equal(chatsRes.ok, true)
        assert.equal(chatsRes.openChats.length, totalChats)

        const workingLiveCount = chatsRes.openChats.filter((c) => c.state === 'working').length
        assert.ok(
          workingLiveCount >= 1 && workingLiveCount <= 50,
          `Expected per-bot liveChatStates cap <= 50 (observed ${workingLiveCount} live working chats out of ${totalChats})`
        )

        const oldest = chatsRes.openChats.find((c) => c.id === chatIds[0])
        const newest = chatsRes.openChats.find((c) => c.id === chatIds[totalChats - 1])
        assert.equal(oldest?.state, 'idle', 'Oldest liveChatStates entry (#1) should be evicted')
        assert.equal(newest?.state, 'working', 'Newest liveChatStates entry (#65) should be retained')
      }
    )
  })

  it('E7: dispose() clears all status-bar and hidden-refresh timers with 0 subsequent CLI or statusBar.update calls', async (t) => {
    t.mock.timers.enable({ apis: ['setTimeout', 'setInterval', 'Date'], now: BASE_NOW })
    try {
      await withStatusBarEngine(
        {
          bots: [
            { id: 'bot-1', dir: 'b1', name: 'Bot One' },
            { id: 'bot-2', dir: 'b2', name: 'Bot Two' }
          ]
        },
        async (ctx) => {
          await advanceFakeTimers(t.mock.timers, 500, 50)
          assert.ok(
            ctx.statusBarUpdates.length >= 1,
            'Expected active statusBar.update before dispose() so timer cleanup is non-vacuous'
          )

          // Arm hidden status-bar & WAL timers before disposing
          ctx.emit('agent.status.changed', {
            workspaceId: 'folder:bot-1',
            workspaceListId: 'folder:bot-1',
            paneKey: 'pane-1',
            state: 'working',
            receivedAt: Date.now()
          })
          ctx.emit('agent.status.changed', {
            workspaceId: 'folder:bot-1',
            workspaceListId: 'folder:bot-1',
            paneKey: 'pane-1',
            state: 'done',
            receivedAt: Date.now() + 10
          })
          ctx.engine.handleWalDoorbellEvent('bot-items.sqlite-wal')

          // Dispose immediately while timers are pending
          ctx.engine.dispose()

          ctx.cliCalls.length = 0
          const updatesAtDispose = ctx.statusBarUpdates.length

          // Advance 60 virtual seconds
          await advanceFakeTimers(t.mock.timers, 60_000, 1_000)

          assert.equal(
            ctx.cliCalls.length,
            0,
            `Expected 0 CLI calls after dispose(), saw: ${JSON.stringify(ctx.cliCalls)}`
          )
          assert.equal(
            ctx.statusBarUpdates.length,
            updatesAtDispose,
            'Expected 0 statusBar.update calls after dispose()'
          )
        }
      )
    } finally {
      t.mock.timers.reset()
    }
  })
})
