import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { describe, it } from 'node:test'
import type { OrcaWorkerApi } from 'orca/worker'
import type { CliExecJsonFn } from './orca-cli.ts'
import * as protocolMod from './protocol.ts'
import type {
  BotState,
  FleetBotNode,
  FleetGroupsStoreV1,
  FleetPatch,
  FleetSnapshot,
  FleetStateHistoryResponse
} from './protocol.ts'
import {
  STATE_HISTORY_MAX_EVENTS,
  StateTransitionTracker
} from './state-machine-model.ts'
import { FleetEngine } from './worker.ts'

// ============================================================================
// B1 Locked Red-Phase Acceptance Tests — Item #1187 PR 1 (Backend / Model)
// Scope:
//   1. Independent `src/panel/squad-graph.ts` decoupling (`card-detail.ts` &
//      `svg-icons.ts` import from `./squad-graph`, never `./layout` / `./squad-stage`)
//   2. Legacy `fleet.viewMode.v1` silent compatibility + `fleet.setViewMode`
//      harmless compatibility stub
//   3. Flow split ratio preference (`fleet.flowSplitRatio.v1`) pure constants,
//      boundary clamping [0.20, 0.56] / default 0.38, and `storage:own` RPCs
//   4. 30-Bot `FleetSnapshot` zero bloat (< 48 KiB), zero new fields on
//      `FleetBotNode` / `FleetSnapshot` / `FleetPatch`, exact 4 capabilities in
//      `orca-plugin.json`, and preserved `fleet.stateHistory` 200-event ring buffer
//   5. Silent retention of `fleet.groups.v1` (never deleted or wiped on startup)
// ============================================================================

const SRC_DIR = path.dirname(new URL(import.meta.url).pathname)
const REPO_ROOT = path.resolve(SRC_DIR, '..')
const PROTOCOL_FILE = path.join(SRC_DIR, 'protocol.ts')
const MANIFEST_FILE = path.join(REPO_ROOT, 'orca-plugin.json')
const SQUAD_GRAPH_FILE = path.join(SRC_DIR, 'panel', 'squad-graph.ts')
const CARD_DETAIL_FILE = path.join(SRC_DIR, 'panel', 'card-detail.ts')
const SVG_ICONS_FILE = path.join(SRC_DIR, 'panel', 'svg-icons.ts')

const BASE_NOW = 1_769_500_000_000

const BASELINE_CAPABILITIES = [
  'agent:read',
  'storage:own',
  'workspace:read',
  'workspace:write'
] as const

const EXPECTED_BOT_NODE_ALLOWED_KEYS = [
  'agent',
  'avatarColor',
  'avatarKey',
  'dirName',
  'groupId',
  'groupLocked',
  'id',
  'inProgressCount',
  'justFinishedAt',
  'lastActivityAt',
  'name',
  'needsYouCount',
  'needsYouItems',
  'openChatsCount',
  'path',
  'paused',
  'peerEdges',
  'plannedCount',
  'runningWorkerCount',
  'specialty',
  'state',
  'unread',
  'waitingCount',
  'waitingLabel',
  'workers',
  'workspaceListId'
].sort()

const EXPECTED_SNAPSHOT_KEYS = [
  'autoBannerVisible',
  'bots',
  'degraded',
  'expandedGroupId',
  'generatedAt',
  'groups',
  'ownerAvatarDataUrl',
  'recentCompletions',
  'seq',
  'summary',
  'theme',
  'viewMode'
].sort()

const EXPECTED_PATCH_ALLOWED_KEYS = [
  'autoBannerVisible',
  'expandedGroupId',
  'generatedAt',
  'groups',
  'ownerAvatarDataUrl',
  'recentCompletions',
  'removedBotIds',
  'seq',
  'summary',
  'theme',
  'updatedBots',
  'viewMode'
].sort()

// ============================================================================
// Helpers
// ============================================================================

function stripJsComments(source: string): string {
  return source
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/(^|[^:\\])\/\/.*$/gm, '$1')
}

function extractInterfaceFieldNames(source: string, interfaceName: string): string[] {
  const re = new RegExp(`export\\s+interface\\s+${interfaceName}\\s*\\{`)
  const match = re.exec(source)
  assert.ok(match, `Could not locate "export interface ${interfaceName}" in src/protocol.ts`)
  const openBrace = match.index + match[0].length - 1
  let depth = 0
  let closeBrace = -1
  for (let i = openBrace; i < source.length; i += 1) {
    if (source[i] === '{') depth += 1
    else if (source[i] === '}') {
      depth -= 1
      if (depth === 0) {
        closeBrace = i
        break
      }
    }
  }
  assert.ok(closeBrace > openBrace, `Unbalanced braces for interface ${interfaceName}`)
  const body = source.slice(openBrace + 1, closeBrace)
  const fields: string[] = []
  let braceDepth = 0
  for (const rawLine of body.split('\n')) {
    const trimmed = rawLine.trim()
    if (braceDepth === 0) {
      const propMatch = trimmed.match(/^([a-zA-Z_$][a-zA-Z0-9_$]*)\??\s*:/)
      if (propMatch) fields.push(propMatch[1])
    }
    for (const ch of trimmed) {
      if (ch === '{') braceDepth += 1
      else if (ch === '}') braceDepth -= 1
    }
  }
  return fields.sort()
}

function makeBot(
  overrides: Partial<FleetBotNode> & { id: string; name: string; state: BotState }
): FleetBotNode {
  return {
    dirName: overrides.dirName ?? overrides.id,
    agent: overrides.agent ?? 'codex',
    workspaceListId: overrides.workspaceListId ?? `folder:${overrides.id}`,
    path: overrides.path ?? `/bots/${overrides.id}`,
    avatarKey: overrides.avatarKey ?? null,
    avatarColor: overrides.avatarColor ?? '#0284c7',
    groupId: overrides.groupId ?? 'grp-core',
    groupLocked: overrides.groupLocked ?? false,
    unread: overrides.unread ?? false,
    needsYouCount:
      overrides.needsYouCount ??
      (overrides.state === 'needs_you' || overrides.state === 'running_needs_you' ? 1 : 0),
    needsYouItems: overrides.needsYouItems ?? [],
    waitingCount: overrides.waitingCount ?? (overrides.state === 'waiting' ? 1 : 0),
    plannedCount: overrides.plannedCount ?? (overrides.state === 'planned' ? 1 : 0),
    inProgressCount: overrides.inProgressCount ?? (overrides.state === 'running' ? 1 : 0),
    waitingLabel: overrides.waitingLabel ?? null,
    peerEdges: overrides.peerEdges ?? [],
    runningWorkerCount:
      overrides.runningWorkerCount ??
      (overrides.state === 'running' || overrides.state === 'running_needs_you' ? 1 : 0),
    workers: overrides.workers ?? [],
    lastActivityAt: overrides.lastActivityAt ?? BASE_NOW - 35 * 60_000,
    justFinishedAt: overrides.justFinishedAt ?? null,
    specialty: overrides.specialty ?? 'Platform Engineering',
    ...overrides
  }
}

interface TestBotSpec {
  id: string
  dir: string
  name: string
  hostState?: 'inactive' | 'working' | 'active' | 'done' | 'permission'
}

interface FleetEngineTestContext {
  engine: FleetEngine
  storage: Map<string, unknown>
  deletedKeys: string[]
  posts: Array<{ event: string; payload: unknown }>
  cliCalls: string[][]
  hasRpc: (name: string) => boolean
  request: <T = unknown>(name: string, input?: unknown, panelId?: string) => Promise<T>
}

async function withFleetEngine(
  bots: readonly TestBotSpec[],
  nowRef: { value: number },
  options: {
    initialStorage?: Record<string, unknown>
    cliExecFn?: CliExecJsonFn
    workspaceStateByBotId?: Map<string, string>
  },
  run: (ctx: FleetEngineTestContext) => Promise<void>
): Promise<void> {
  const botsRoot = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'orca-fleet-uf-')))
  const botPaths = new Map<string, string>()

  const buildWorkspaces = () =>
    bots.map((spec, idx) => {
      const dir = botPaths.get(spec.id)!
      const st = options.workspaceStateByBotId?.get(spec.id) ?? spec.hostState ?? 'inactive'
      return {
        id: `folder:${spec.id}`,
        kind: 'folder',
        name: spec.name,
        path: dir,
        branch: null,
        hostId: 'local',
        status: {
          state: st,
          unread: false,
          terminalCount: st === 'working' ? 1 : 0,
          lastActivityAt: nowRef.value - (idx + 1) * 60_000
        }
      }
    })

  for (const spec of bots) {
    const dir = path.join(botsRoot, spec.dir)
    fs.mkdirSync(dir, { recursive: true })
    fs.writeFileSync(
      path.join(dir, 'bot.json'),
      JSON.stringify({ id: spec.id, name: spec.name, agent: 'codex' })
    )
    botPaths.set(spec.id, dir)
  }

  const storage = new Map<string, unknown>(Object.entries(options.initialStorage ?? {}))
  const deletedKeys: string[] = []
  const rpcs = new Map<string, (input: unknown, ctx: unknown) => unknown>()
  const posts: Array<{ event: string; payload: unknown }> = []
  const cliCalls: string[][] = []
  const noop = { dispose() {} }

  const cliExecFn: CliExecJsonFn = async (args) => {
    cliCalls.push([...args])
    if (options.cliExecFn) return await options.cliExecFn(args)
    if (args[0] === 'worktree') return { ok: true, result: { worktrees: [] } }
    if (args[0] === 'orchestration') return { ok: true, result: { workers: [], messages: [] } }
    if (args[0] === 'bot' && args[1] === 'list') return { ok: true, result: { bots: [] } }
    return { ok: true, result: { items: [] } }
  }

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
      post(event: string, payload: unknown) {
        posts.push({ event, payload })
      }
    },
    storage: {
      get: async (k: string) => (storage.has(k) ? structuredClone(storage.get(k)) : null) as never,
      set: async (k: string, v: unknown) => {
        storage.set(k, structuredClone(v))
      },
      delete: async (k: string) => {
        deletedKeys.push(k)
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
          return { workspaces: buildWorkspaces(), truncated: false, statusTruncated: false }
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
      storage,
      deletedKeys,
      posts,
      cliCalls,
      hasRpc: (name) => rpcs.has(name),
      request: async <T = unknown>(
        name: string,
        input?: unknown,
        panelId = 'panel-uf-1'
      ): Promise<T> => {
        const fn = rpcs.get(name)
        assert.ok(fn, `Missing required RPC handler "${name}"`)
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

// ============================================================================
// Section 1: Independent `src/panel/squad-graph.ts` Decoupling
// ============================================================================

describe('1. Independent src/panel/squad-graph.ts decoupling', () => {
  it('1.1 exports all decoupled types/constants and functional buildSquadGraph without importing ./layout or ./squad-stage', async () => {
    assert.ok(
      fs.existsSync(SQUAD_GRAPH_FILE),
      'Missing required decoupled module: src/panel/squad-graph.ts'
    )

    const source = stripJsComments(fs.readFileSync(SQUAD_GRAPH_FILE, 'utf8'))

    // Must not re-introduce dependencies back onto legacy layout.ts or squad-stage.ts
    assert.equal(
      /from\s+['"]\.\/(?:layout|squad-stage)(?:\.ts)?['"]/.test(source),
      false,
      'src/panel/squad-graph.ts must NOT import from ./layout.ts or ./squad-stage.ts'
    )

    // Required type exports consumed by card-detail.ts & svg-icons.ts
    for (const typeName of ['Rect', 'EdgeLayout', 'EdgeTone', 'SquadColorSlot', 'SquadGraph']) {
      const exportRe = new RegExp(
        `export\\s+(?:type|interface)\\s+${typeName}\\b|export\\s+type\\s*\\{[^}]*\\b${typeName}\\b`
      )
      assert.ok(
        exportRe.test(source),
        `src/panel/squad-graph.ts must export type/interface "${typeName}"`
      )
    }

    const moduleUrl = new URL('./panel/squad-graph.ts', import.meta.url).href
    const mod = (await import(moduleUrl)) as Record<string, unknown>

    // Non-empty CVD constants
    for (const key of ['SQUAD_CVD_SHAPES', 'SQUAD_CVD_TAGS', 'SQUAD_CVD_DASH'] as const) {
      const arr = mod[key]
      assert.ok(Array.isArray(arr), `src/panel/squad-graph.ts must export array "${key}"`)
      assert.equal(arr.length, 4, `${key} must contain 4 distinct slot entries`)
      assert.equal(new Set(arr).size, 4, `${key} entries must be distinct`)
      for (const item of arr) {
        assert.equal(typeof item, 'string')
        assert.ok((item as string).trim().length > 0, `${key} entry must be non-empty`)
      }
    }

    assert.equal(
      typeof mod.buildSquadGraph,
      'function',
      'src/panel/squad-graph.ts must export function buildSquadGraph'
    )

    const buildSquadGraph = mod.buildSquadGraph as (
      bots: readonly FleetBotNode[],
      nowMs?: number
    ) => {
      squads: Array<{
        leadBot: FleetBotNode
        satellites: Array<{ helperBot: FleetBotNode; hasPending: boolean }>
        pendingEdgeCount: number
      }>
      activeCollabEdgeCount: number
      leadColorSlotById: Map<string, number>
      primaryLeadByHelperId: Map<string, string>
      overviewIndicatorsByBotId: Map<
        string,
        { activeHelpers: Array<{ helperBotId: string }>; supportedLeads: Array<{ leadBotId: string }> }
      >
    }

    const leadBot = makeBot({
      id: 'bot-sg-lead',
      name: 'NovaLead',
      state: 'running',
      peerEdges: [
        {
          peerBotId: 'bot-sg-helper',
          peerBotName: 'PixelHelper',
          direction: 'outbound',
          kind: 'pending',
          targetChatId: 'chat-sg-77',
          topicShort: 'Verify CNC aluminum tokens',
          updatedAt: BASE_NOW - 12_000
        }
      ]
    })
    const helperBot = makeBot({
      id: 'bot-sg-helper',
      name: 'PixelHelper',
      state: 'running',
      peerEdges: [
        {
          peerBotId: 'bot-sg-lead',
          peerBotName: 'NovaLead',
          direction: 'inbound',
          kind: 'pending',
          targetChatId: 'chat-sg-77',
          topicShort: 'Verify CNC aluminum tokens',
          updatedAt: BASE_NOW - 12_000
        }
      ]
    })
    const soloBot = makeBot({
      id: 'bot-sg-solo',
      name: 'OrbitSolo',
      state: 'idle'
    })

    const graph = buildSquadGraph([leadBot, helperBot, soloBot], BASE_NOW)
    assert.equal(graph.squads.length, 1, 'Expected 1 squad led by bot-sg-lead')
    assert.equal(graph.squads[0].leadBot.id, 'bot-sg-lead')
    assert.equal(graph.squads[0].satellites.length, 1)
    assert.equal(graph.squads[0].satellites[0].helperBot.id, 'bot-sg-helper')
    assert.equal(graph.squads[0].satellites[0].hasPending, true)
    assert.ok(graph.activeCollabEdgeCount >= 1, 'activeCollabEdgeCount must reflect pending peer edge')
    assert.equal(graph.leadColorSlotById.has('bot-sg-lead'), true)
    assert.equal(graph.primaryLeadByHelperId.get('bot-sg-helper'), 'bot-sg-lead')
    assert.equal(
      graph.overviewIndicatorsByBotId.get('bot-sg-lead')?.activeHelpers[0]?.helperBotId,
      'bot-sg-helper'
    )
    assert.equal(
      graph.overviewIndicatorsByBotId.get('bot-sg-helper')?.supportedLeads[0]?.leadBotId,
      'bot-sg-lead'
    )
  })

  it('1.2 migrates src/panel/card-detail.ts and src/panel/svg-icons.ts imports to ./squad-graph and removes all ./layout & ./squad-stage imports', () => {
    const cardDetailCode = stripJsComments(fs.readFileSync(CARD_DETAIL_FILE, 'utf8'))
    const svgIconsCode = stripJsComments(fs.readFileSync(SVG_ICONS_FILE, 'utf8'))

    assert.equal(
      /from\s+['"]\.\/squad-graph(?:\.ts)?['"]/.test(cardDetailCode),
      true,
      'src/panel/card-detail.ts must import shared squad/rect symbols from ./squad-graph.ts'
    )
    assert.equal(
      /from\s+['"]\.\/layout(?:\.ts)?['"]/.test(cardDetailCode),
      false,
      'src/panel/card-detail.ts must no longer import from ./layout.ts'
    )
    assert.equal(
      /from\s+['"]\.\/squad-stage(?:\.ts)?['"]/.test(cardDetailCode),
      false,
      'src/panel/card-detail.ts must no longer import from ./squad-stage.ts'
    )

    assert.equal(
      /from\s+['"]\.\/squad-graph(?:\.ts)?['"]/.test(svgIconsCode),
      true,
      'src/panel/svg-icons.ts must import EdgeLayout / EdgeTone from ./squad-graph.ts'
    )
    assert.equal(
      /from\s+['"]\.\/layout(?:\.ts)?['"]/.test(svgIconsCode),
      false,
      'src/panel/svg-icons.ts must no longer import from ./layout.ts'
    )
    assert.equal(
      /from\s+['"]\.\/squad-stage(?:\.ts)?['"]/.test(svgIconsCode),
      false,
      'src/panel/svg-icons.ts must no longer import from ./squad-stage.ts'
    )
  })
})

// ============================================================================
// Section 2: Legacy `fleet.viewMode.v1` Silent Compatibility & Stub RPC
// ============================================================================

describe('2. Legacy fleet.viewMode.v1 silent compatibility & fleet.setViewMode stub', () => {
  it('2.1 silently converges all legacy/unknown fleet.viewMode.v1 storage values into the single unified view without throwing', async () => {
    const legacyValues: unknown[] = [
      'deck',
      'office',
      'gantry',
      'kanban',
      'state',
      'legacy-unknown',
      ''
    ]
    const observedViewModes: string[] = []

    for (const storedVal of legacyValues) {
      const nowRef = { value: BASE_NOW + 10_000 }
      await withFleetEngine(
        [{ id: 'bot-vm-1', dir: 'vm-1', name: 'AtlasVM', hostState: 'working' }],
        nowRef,
        { initialStorage: { 'fleet.viewMode.v1': storedVal } },
        async ({ request }) => {
          const snap = await request<FleetSnapshot>('fleet.connect', { visible: true })
          assert.equal(
            typeof snap.viewMode,
            'string',
            `fleet.connect must return a string viewMode when stored value is ${JSON.stringify(storedVal)}`
          )
          assert.ok(
            snap.viewMode.trim().length > 0,
            `fleet.connect viewMode must be non-empty for stored value ${JSON.stringify(storedVal)}`
          )
          assert.equal(snap.bots.length, 1)
          observedViewModes.push(snap.viewMode)
        }
      )
    }

    assert.equal(
      new Set(observedViewModes).size,
      1,
      `All legacy fleet.viewMode.v1 values must silently converge to a single unified viewMode, got: ${JSON.stringify(observedViewModes)}`
    )
  })

  it('2.2 keeps fleet.setViewMode registered as a harmless compatibility stub for valid legacy and unknown inputs', async () => {
    const nowRef = { value: BASE_NOW + 20_000 }
    await withFleetEngine(
      [{ id: 'bot-vm-stub', dir: 'vm-stub', name: 'RelayStub', hostState: 'inactive' }],
      nowRef,
      {},
      async ({ hasRpc, request }) => {
        assert.equal(
          hasRpc('fleet.setViewMode'),
          true,
          'FleetEngine must keep RPC "fleet.setViewMode" registered for backward compatibility'
        )

        const initialSnap = await request<FleetSnapshot>('fleet.connect', { visible: true })
        const canonicalViewMode = initialSnap.viewMode

        const inputs: unknown[] = [
          { viewMode: 'deck' },
          { viewMode: 'office' },
          { viewMode: 'gantry' },
          { viewMode: 'kanban' },
          { viewMode: 'state' },
          { viewMode: 'legacy-unknown' },
          { viewMode: '' },
          {}
        ]

        for (const payload of inputs) {
          const res = await request<{ ok: boolean; viewMode: string; error?: string }>(
            'fleet.setViewMode',
            payload
          )
          assert.equal(
            res.ok,
            true,
            `fleet.setViewMode(${JSON.stringify(payload)}) must succeed without error`
          )
          assert.equal(res.error, undefined)
          assert.equal(
            res.viewMode,
            canonicalViewMode,
            `fleet.setViewMode(${JSON.stringify(payload)}) must remain converged on canonical viewMode "${canonicalViewMode}", got "${res.viewMode}"`
          )
        }

        const afterSnap = await request<FleetSnapshot>('fleet.snapshot', { forceRefresh: false })
        assert.equal(
          afterSnap.viewMode,
          canonicalViewMode,
          'Snapshot viewMode must stay converged on the single unified view after legacy setViewMode calls'
        )
      }
    )
  })
})

// ============================================================================
// Section 3: Flow Split Ratio Preference (`fleet.flowSplitRatio.v1`) & Clamping
// ============================================================================

describe('3. Flow split ratio constants, boundary clamping & storage:own persistence', () => {
  it('3.1 exports FLOW_SPLIT_RATIO_STORAGE_KEY, DEFAULT/MIN/MAX constants, and clampFlowSplitRatio with strict boundary & fallback semantics', () => {
    const mod = protocolMod as Record<string, unknown>

    assert.equal(
      mod.FLOW_SPLIT_RATIO_STORAGE_KEY,
      'fleet.flowSplitRatio.v1',
      'src/protocol.ts must export FLOW_SPLIT_RATIO_STORAGE_KEY = "fleet.flowSplitRatio.v1"'
    )
    assert.equal(
      mod.DEFAULT_FLOW_SPLIT_RATIO,
      0.38,
      'src/protocol.ts must export DEFAULT_FLOW_SPLIT_RATIO = 0.38'
    )
    assert.equal(
      mod.MIN_FLOW_SPLIT_RATIO,
      0.2,
      'src/protocol.ts must export MIN_FLOW_SPLIT_RATIO = 0.20'
    )
    assert.equal(
      mod.MAX_FLOW_SPLIT_RATIO,
      0.56,
      'src/protocol.ts must export MAX_FLOW_SPLIT_RATIO = 0.56'
    )
    assert.equal(
      typeof mod.clampFlowSplitRatio,
      'function',
      'src/protocol.ts must export function clampFlowSplitRatio(raw: unknown): number'
    )

    const clamp = mod.clampFlowSplitRatio as (raw: unknown) => number

    // Default & valid in-range values (non-default + exact bounds)
    assert.equal(clamp(0.38), 0.38)
    assert.equal(clamp(0.42), 0.42)
    assert.equal(clamp(0.2), 0.2)
    assert.equal(clamp(0.56), 0.56)

    // Invalid inputs -> fall back to 0.38
    for (const invalid of [Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY, null, undefined, 'bad', {}]) {
      assert.equal(
        clamp(invalid),
        0.38,
        `clampFlowSplitRatio(${String(invalid)}) must fall back to default 0.38`
      )
    }

    // Below minimum -> clamp to 0.20
    for (const low of [0.19, 0, -0.5]) {
      assert.equal(
        clamp(low),
        0.2,
        `clampFlowSplitRatio(${low}) must clamp to MIN_FLOW_SPLIT_RATIO (0.20)`
      )
    }

    // Above maximum -> clamp to 0.56
    for (const high of [0.57, 0.95, 2]) {
      assert.equal(
        clamp(high),
        0.56,
        `clampFlowSplitRatio(${high}) must clamp to MAX_FLOW_SPLIT_RATIO (0.56)`
      )
    }
  })

  it('3.2 reads, clamps, and persists fleet.flowSplitRatio.v1 via storage:own RPCs (fleet.getFlowSplitRatio & fleet.setFlowSplitRatio)', async () => {
    const nowRef = { value: BASE_NOW + 30_000 }

    // 1. Default 0.38 when absent + set/read round-trip + out-of-range clamping on write
    await withFleetEngine(
      [{ id: 'bot-sr-1', dir: 'sr-1', name: 'RatioBot', hostState: 'inactive' }],
      nowRef,
      {},
      async ({ hasRpc, request, storage }) => {
        assert.equal(
          hasRpc('fleet.getFlowSplitRatio'),
          true,
          'FleetEngine must register RPC "fleet.getFlowSplitRatio"'
        )
        assert.equal(
          hasRpc('fleet.setFlowSplitRatio'),
          true,
          'FleetEngine must register RPC "fleet.setFlowSplitRatio"'
        )

        const initial = await request<{ ok: boolean; ratio: number }>('fleet.getFlowSplitRatio')
        assert.equal(initial.ok, true)
        assert.equal(initial.ratio, 0.38, 'Default flow split ratio must be 0.38')

        // Persist valid non-default ratio 0.44
        const saved = await request<{ ok: boolean; ratio: number }>('fleet.setFlowSplitRatio', {
          ratio: 0.44
        })
        assert.equal(saved.ok, true)
        assert.equal(saved.ratio, 0.44)
        assert.equal(storage.get('fleet.flowSplitRatio.v1'), 0.44)

        const reread = await request<{ ok: boolean; ratio: number }>('fleet.getFlowSplitRatio')
        assert.equal(reread.ratio, 0.44)

        // Persist below min -> clamped to 0.20
        const clampedLow = await request<{ ok: boolean; ratio: number }>('fleet.setFlowSplitRatio', {
          ratio: 0.08
        })
        assert.equal(clampedLow.ok, true)
        assert.equal(clampedLow.ratio, 0.2)
        assert.equal(storage.get('fleet.flowSplitRatio.v1'), 0.2)

        // Persist above max -> clamped to 0.56
        const clampedHigh = await request<{ ok: boolean; ratio: number }>('fleet.setFlowSplitRatio', {
          ratio: 0.89
        })
        assert.equal(clampedHigh.ok, true)
        assert.equal(clampedHigh.ratio, 0.56)
        assert.equal(storage.get('fleet.flowSplitRatio.v1'), 0.56)

        // Persist invalid value -> fallback to 0.38
        const fallback = await request<{ ok: boolean; ratio: number }>('fleet.setFlowSplitRatio', {
          ratio: 'corrupt'
        })
        assert.equal(fallback.ok, true)
        assert.equal(fallback.ratio, 0.38)
        assert.equal(storage.get('fleet.flowSplitRatio.v1'), 0.38)
      }
    )

    // 2. Startup read of pre-existing out-of-range & corrupt storage values
    const startupCases: Array<{ raw: unknown; expected: number }> = [
      { raw: 0.47, expected: 0.47 },
      { raw: 0.11, expected: 0.2 },
      { raw: 0.88, expected: 0.56 },
      { raw: 'bad-ratio', expected: 0.38 }
    ]

    for (const tc of startupCases) {
      await withFleetEngine(
        [{ id: 'bot-sr-init', dir: 'sr-init', name: 'RatioInit', hostState: 'inactive' }],
        nowRef,
        { initialStorage: { 'fleet.flowSplitRatio.v1': tc.raw } },
        async ({ request }) => {
          const res = await request<{ ok: boolean; ratio: number }>('fleet.getFlowSplitRatio')
          assert.equal(res.ok, true)
          assert.equal(
            res.ratio,
            tc.expected,
            `Pre-stored fleet.flowSplitRatio.v1=${JSON.stringify(tc.raw)} must normalize to ${tc.expected}, got ${res.ratio}`
          )
        }
      )
    }
  })
})

// ============================================================================
// Section 4: 30-Bot Snapshot Zero Bloat, Exact 4 Capabilities & stateHistory
// ============================================================================

describe('4. 30-Bot FleetSnapshot zero bloat, exact 4 capabilities & fleet.stateHistory', () => {
  it('4.1 preserves exact 4 capabilities in orca-plugin.json, zero new fields on FleetBotNode/FleetSnapshot/FleetPatch, and 30-Bot payload < 48 KiB', async () => {
    const manifest = JSON.parse(fs.readFileSync(MANIFEST_FILE, 'utf8')) as {
      capabilities: Array<{ kind: string }>
    }
    const kinds = manifest.capabilities.map((c) => c.kind).sort()
    assert.equal(manifest.capabilities.length, 4, 'orca-plugin.json must keep strictly 4 capabilities')
    assert.deepEqual(
      kinds,
      [...BASELINE_CAPABILITIES],
      'orca-plugin.json capabilities must remain exact baseline 4 (zero permission creep)'
    )

    // Static interface field guardrails in src/protocol.ts
    const protocolCode = stripJsComments(fs.readFileSync(PROTOCOL_FILE, 'utf8'))
    assert.deepEqual(
      extractInterfaceFieldNames(protocolCode, 'FleetBotNode'),
      EXPECTED_BOT_NODE_ALLOWED_KEYS,
      'FleetBotNode interface must have zero new fields'
    )
    assert.deepEqual(
      extractInterfaceFieldNames(protocolCode, 'FleetSnapshot'),
      EXPECTED_SNAPSHOT_KEYS,
      'FleetSnapshot interface must have zero new fields'
    )
    assert.deepEqual(
      extractInterfaceFieldNames(protocolCode, 'FleetPatch'),
      EXPECTED_PATCH_ALLOWED_KEYS,
      'FleetPatch interface must have zero new fields'
    )

    // Runtime 30-Bot FleetSnapshot size & key-set check
    const nowRef = { value: BASE_NOW + 40_000 }
    const specs: TestBotSpec[] = Array.from({ length: 30 }, (_, idx) => ({
      id: `bot-scale-${String(idx + 1).padStart(2, '0')}`,
      dir: `scale-${String(idx + 1).padStart(2, '0')}`,
      name: `Scale Unit ${String(idx + 1).padStart(2, '0')}`,
      hostState: idx < 5 ? 'working' : 'inactive'
    }))

    await withFleetEngine(specs, nowRef, {}, async ({ engine, posts, request }) => {
      const snap = await request<FleetSnapshot>('fleet.connect', { visible: true })
      assert.equal(snap.bots.length, 30)
      assert.deepEqual(
        Object.keys(snap).sort(),
        EXPECTED_SNAPSHOT_KEYS,
        'Runtime FleetSnapshot must carry zero new fields (flowSplitRatio belongs to RPC, not snapshot)'
      )

      for (const bot of snap.bots) {
        for (const k of Object.keys(bot)) {
          assert.ok(
            EXPECTED_BOT_NODE_ALLOWED_KEYS.includes(k),
            `Unexpected extra runtime field "${k}" on FleetBotNode`
          )
        }
      }

      const bytes = Buffer.byteLength(JSON.stringify(snap), 'utf8')
      assert.ok(
        bytes < 48 * 1024,
        `30-Bot FleetSnapshot UTF-8 size must stay strictly < 48 KiB (49152 B), got ${bytes} bytes`
      )

      engine.flushPatchNow()
      for (const post of posts) {
        if (post.event === 'fleet.patch') {
          for (const k of Object.keys(post.payload as FleetPatch)) {
            assert.ok(
              EXPECTED_PATCH_ALLOWED_KEYS.includes(k),
              `Unexpected extra runtime field "${k}" on FleetPatch`
            )
          }
        }
      }
    })
  })

  it('4.2 preserves fleet.stateHistory RPC (cold-start 0 fake transitions) and 200-event ring-buffer cap', async () => {
    // 1. Ring-buffer cap invariant (205 transitions -> retain newest 200, capped=true)
    assert.equal(STATE_HISTORY_MAX_EVENTS, 200)
    const tracker = new StateTransitionTracker(STATE_HISTORY_MAX_EVENTS, BASE_NOW)
    tracker.syncBots([makeBot({ id: 'bot-ring-uf', name: 'RingUF', state: 'idle' })], BASE_NOW)
    assert.deepEqual(tracker.getHistory().transitions, [], 'Cold start must record 0 fake transitions')

    for (let i = 1; i <= 205; i += 1) {
      const nextState: BotState = i % 2 === 1 ? 'running' : 'waiting'
      tracker.syncBots(
        [makeBot({ id: 'bot-ring-uf', name: 'RingUF', state: nextState })],
        BASE_NOW + i * 1_000
      )
    }
    const cappedHistory = tracker.getHistory()
    assert.equal(cappedHistory.transitions.length, 200, 'Ring buffer must cap at 200 transitions')
    assert.equal(cappedHistory.capped, true)
    assert.equal(cappedHistory.transitions[0].at, BASE_NOW + 205_000)
    assert.equal(cappedHistory.transitions[199].at, BASE_NOW + 6_000)

    // 2. Live worker RPC `fleet.stateHistory` cold-start & real transition
    const nowRef = { value: BASE_NOW + 50_000 }
    const wsStates = new Map<string, string>([['bot-sh-1', 'inactive']])
    await withFleetEngine(
      [{ id: 'bot-sh-1', dir: 'sh-1', name: 'WhisperBot' }],
      nowRef,
      { workspaceStateByBotId: wsStates },
      async ({ hasRpc, request }) => {
        assert.equal(hasRpc('fleet.stateHistory'), true, 'fleet.stateHistory RPC must remain registered')
        await request<FleetSnapshot>('fleet.connect', { visible: true })

        const h0 = await request<FleetStateHistoryResponse>('fleet.stateHistory')
        assert.deepEqual(h0.transitions, [], 'Cold-start fleet.stateHistory must have 0 fake transitions')
        assert.deepEqual(h0.observedStateSinceByBotId, {})
        assert.equal(h0.capped, false)

        nowRef.value += 9_000
        wsStates.set('bot-sh-1', 'working')
        await request<FleetSnapshot>('fleet.snapshot', { forceRefresh: true })

        const h1 = await request<FleetStateHistoryResponse>('fleet.stateHistory')
        assert.equal(h1.transitions.length, 1)
        assert.equal(h1.transitions[0].botId, 'bot-sh-1')
        assert.equal(h1.transitions[0].from, 'idle')
        assert.equal(h1.transitions[0].to, 'running')
      }
    )
  })
})

// ============================================================================
// Section 5: Silent Retention of `fleet.groups.v1`
// ============================================================================

describe('5. Silent retention of fleet.groups.v1 without deletion or wiping', () => {
  it('5.1 retains pre-existing non-empty fleet.groups.v1 intact in storage:own across engine start and connect', async () => {
    const legacyGroupsStore: FleetGroupsStoreV1 = {
      version: 1,
      groups: [
        { id: 'grp-custom-ops', name: 'Ops Squad', order: 0, isCustom: true, isCustomName: true },
        { id: 'grp-custom-qa', name: 'QA Bench', order: 1, isCustom: true, isCustomName: true }
      ],
      assignments: {
        'bot-grp-1': { groupId: 'grp-custom-ops', locked: true },
        'bot-grp-2': { groupId: 'grp-custom-qa', locked: true }
      },
      autoBannerDismissed: true,
      expandedGroupId: 'grp-custom-ops'
    }

    const nowRef = { value: BASE_NOW + 60_000 }
    await withFleetEngine(
      [
        { id: 'bot-grp-1', dir: 'grp-1', name: 'OpsBot', hostState: 'working' },
        { id: 'bot-grp-2', dir: 'grp-2', name: 'QaBot', hostState: 'inactive' }
      ],
      nowRef,
      { initialStorage: { 'fleet.groups.v1': legacyGroupsStore } },
      async ({ request, storage, deletedKeys }) => {
        await request<FleetSnapshot>('fleet.connect', { visible: true })
        await request<FleetSnapshot>('fleet.snapshot', { forceRefresh: false })

        assert.equal(
          deletedKeys.includes('fleet.groups.v1'),
          false,
          'Engine must NEVER delete fleet.groups.v1 from storage:own'
        )
        assert.equal(
          storage.has('fleet.groups.v1'),
          true,
          'fleet.groups.v1 key must remain present in storage:own'
        )
        const storedAfter = storage.get('fleet.groups.v1') as FleetGroupsStoreV1
        assert.ok(storedAfter && typeof storedAfter === 'object')
        assert.equal(storedAfter.version, 1)
        assert.ok(
          Array.isArray(storedAfter.groups) &&
            storedAfter.groups.some((g) => g.id === 'grp-custom-ops' && g.name === 'Ops Squad') &&
            storedAfter.groups.some((g) => g.id === 'grp-custom-qa' && g.name === 'QA Bench'),
          'Stored custom groups in fleet.groups.v1 must remain intact and unwiped'
        )
        assert.deepEqual(
          storedAfter.assignments['bot-grp-1'],
          { groupId: 'grp-custom-ops', locked: true },
          'Locked group assignment for bot-grp-1 must remain preserved'
        )
        assert.deepEqual(
          storedAfter.assignments['bot-grp-2'],
          { groupId: 'grp-custom-qa', locked: true },
          'Locked group assignment for bot-grp-2 must remain preserved'
        )
      }
    )
  })
})
