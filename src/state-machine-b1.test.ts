import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { describe, it } from 'node:test'
import type { OrcaWorkerApi } from 'orca/worker'
import type { CliExecJsonFn } from './orca-cli.ts'
import { getMessages } from './panel/i18n.ts'
import {
  NeedsYouReplyStore,
  type NeedsYouReplyItemRef,
  type NeedsYouReplySurface
} from './panel/needs-you-reply.ts'
import * as protocolMod from './protocol.ts'
import type {
  BotState,
  FleetBotNode,
  FleetPatch,
  FleetSnapshot,
  FleetViewMode
} from './protocol.ts'
import { FleetEngine } from './worker.ts'

// ============================================================================
// B1 Locked Red-Phase Acceptance Tests — Item 1174 State Machine View (Backend)
// Scope:
//   1. Protocol & 5-View Contract (`state`), NeedsYouReplySurface `'state'`,
//      Zero Schema Bloat (30-Bot < 48 KiB), Zero Permission Creep
//   2. Pure State Machine Model (`src/state-machine-model.ts`):
//      Zero DOM dep, 7 fixed states, max 200 events, mapBotStateToNodeId,
//      StateTransitionTracker cold-start honesty, newest-first ordering,
//      no running_needs_you <-> needs_you self-loop, late-join baseline,
//      200-event ring-buffer eviction
//   3. Worker On-Demand RPC `fleet.stateHistory` (`src/worker.ts`):
//      Cold-start empty history, real transition recording & persistence across
//      subsequent reads / reconnect, 0 extra CLI commands, 0 snapshot bloat
// ============================================================================

const SRC_DIR = path.dirname(new URL(import.meta.url).pathname)
const REPO_ROOT = path.resolve(SRC_DIR, '..')
const PROTOCOL_FILE = path.join(SRC_DIR, 'protocol.ts')
const NEEDS_YOU_REPLY_FILE = path.join(SRC_DIR, 'panel', 'needs-you-reply.ts')
const STATE_MACHINE_MODEL_FILE = path.join(SRC_DIR, 'state-machine-model.ts')
const MANIFEST_FILE = path.join(REPO_ROOT, 'orca-plugin.json')

const BASE_NOW = 1_769_100_000_000

const EXPECTED_VIEW_MODES_5 = ['deck', 'office', 'gantry', 'kanban', 'state'] as const

const EXPECTED_STATE_NODE_IDS = [
  'needs_you',
  'error',
  'running',
  'waiting',
  'just_finished',
  'planned',
  'idle'
] as const

const FORBIDDEN_STATE_NODE_IDS = ['blocked', 'resuming', 'paused', 'running_needs_you'] as const

const BASELINE_CAPABILITIES = [
  'agent:read',
  'storage:own',
  'workspace:read',
  'workspace:write'
] as const

const EXPECTED_BOT_NODE_REQUIRED_KEYS = [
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
] as const

const EXPECTED_BOT_NODE_ALLOWED_KEYS = [
  ...EXPECTED_BOT_NODE_REQUIRED_KEYS,
  'paused',
  'openChatsCount'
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

const EXPECTED_PATCH_ALLOWED_KEYS = [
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

const ALLOWED_HOT_PATH_CLI_PREFIXES = new Set([
  'worktree ps',
  'orchestration worker-list',
  'orchestration inbox',
  'bot item',
  'bot list'
])

// ============================================================================
// Contract Types (Pre-Implementation Safe — Zero Static Imports of New Files)
// ============================================================================

type StateMachineNodeId = (typeof EXPECTED_STATE_NODE_IDS)[number]

interface StateTransitionEventContract {
  id: string
  botId: string
  botName: string
  from: StateMachineNodeId
  to: StateMachineNodeId
  at: number
}

interface StateHistoryResponseContract {
  transitions: StateTransitionEventContract[]
  observedStateSinceByBotId: Record<string, number>
  trackingSinceAt: number
  capped: boolean
}

interface StateTransitionTrackerContract {
  syncBots: (
    bots: ReadonlyArray<Pick<FleetBotNode, 'id' | 'name' | 'state'> & Partial<FleetBotNode>>,
    nowMs?: number
  ) => unknown
  getHistory: () => StateHistoryResponseContract
}

interface StateMachineModelModuleContract {
  STATE_MACHINE_NODE_IDS: readonly string[]
  STATE_HISTORY_MAX_EVENTS: number
  mapBotStateToNodeId: (state: BotState) => StateMachineNodeId
  createStateTransitionTracker?: (maxEvents?: number) => StateTransitionTrackerContract
  StateTransitionTracker?: new (maxEvents?: number) => StateTransitionTrackerContract
}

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

let cachedModelMod: StateMachineModelModuleContract | null = null

async function loadStateMachineModel(): Promise<StateMachineModelModuleContract> {
  if (cachedModelMod) return cachedModelMod
  if (!fs.existsSync(STATE_MACHINE_MODEL_FILE)) {
    assert.fail('Missing required pure model module: src/state-machine-model.ts')
  }
  const moduleUrl = new URL('./state-machine-model.ts', import.meta.url).href
  const raw = (await import(moduleUrl)) as Record<string, unknown>

  assert.ok(
    Array.isArray(raw.STATE_MACHINE_NODE_IDS),
    'src/state-machine-model.ts must export STATE_MACHINE_NODE_IDS array'
  )
  assert.equal(
    typeof raw.STATE_HISTORY_MAX_EVENTS,
    'number',
    'src/state-machine-model.ts must export numeric STATE_HISTORY_MAX_EVENTS'
  )
  assert.equal(
    typeof raw.mapBotStateToNodeId,
    'function',
    'src/state-machine-model.ts must export function mapBotStateToNodeId'
  )
  const hasFactory = typeof raw.createStateTransitionTracker === 'function'
  const hasCtor = typeof raw.StateTransitionTracker === 'function'
  assert.ok(
    hasFactory || hasCtor,
    'src/state-machine-model.ts must export createStateTransitionTracker or StateTransitionTracker'
  )

  cachedModelMod = raw as unknown as StateMachineModelModuleContract
  return cachedModelMod
}

function createTracker(
  mod: StateMachineModelModuleContract,
  maxEvents?: number
): StateTransitionTrackerContract {
  const tracker =
    typeof mod.createStateTransitionTracker === 'function'
      ? mod.createStateTransitionTracker(maxEvents)
      : new mod.StateTransitionTracker!(maxEvents)
  assert.equal(typeof tracker?.syncBots, 'function', 'Tracker must expose syncBots(bots, nowMs)')
  assert.equal(typeof tracker?.getHistory, 'function', 'Tracker must expose getHistory()')
  return tracker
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
    avatarColor: overrides.avatarColor ?? '#38bdf8',
    groupId: overrides.groupId ?? 'grp-core',
    groupLocked: overrides.groupLocked ?? false,
    unread: overrides.unread ?? false,
    needsYouCount: overrides.needsYouCount ?? (overrides.state === 'needs_you' || overrides.state === 'running_needs_you' ? 1 : 0),
    needsYouItems: overrides.needsYouItems ?? [],
    waitingCount: overrides.waitingCount ?? (overrides.state === 'waiting' ? 1 : 0),
    plannedCount: overrides.plannedCount ?? (overrides.state === 'planned' ? 1 : 0),
    inProgressCount: overrides.inProgressCount ?? (overrides.state === 'running' ? 1 : 0),
    waitingLabel: overrides.waitingLabel ?? null,
    peerEdges: overrides.peerEdges ?? [],
    runningWorkerCount: overrides.runningWorkerCount ?? (overrides.state === 'running' || overrides.state === 'running_needs_you' ? 1 : 0),
    workers: overrides.workers ?? [],
    lastActivityAt: overrides.lastActivityAt ?? BASE_NOW - 47 * 60_000,
    justFinishedAt: overrides.justFinishedAt ?? null,
    specialty: overrides.specialty ?? 'Engineering',
    ...overrides
  }
}

class MiniEl {
  readonly tagName: string
  className = ''
  type = ''
  value = ''
  title = ''
  placeholder = ''
  disabled = false
  hidden = false
  textContent = ''
  readonly attrs = new Map<string, string>()
  readonly children: MiniEl[] = []
  readonly style: Record<string, string> = {}

  constructor(tag: string) {
    this.tagName = tag.toUpperCase()
  }
  setAttribute(k: string, v: string): void {
    this.attrs.set(k, String(v))
    if (k === 'class') this.className = String(v)
  }
  getAttribute(k: string): string | null {
    return this.attrs.get(k) ?? null
  }
  removeAttribute(k: string): void {
    this.attrs.delete(k)
  }
  appendChild<T extends MiniEl>(child: T): T {
    this.children.push(child)
    return child
  }
  replaceChildren(...nodes: MiniEl[]): void {
    this.children.length = 0
    for (const n of nodes) this.children.push(n)
  }
  addEventListener(): void {}
  removeEventListener(): void {}
  classList = {
    add: (token: string) => {
      const set = new Set(this.className.split(/\s+/).filter(Boolean))
      set.add(token)
      this.className = [...set].join(' ')
    },
    remove: (token: string) => {
      const set = new Set(this.className.split(/\s+/).filter(Boolean))
      set.delete(token)
      this.className = [...set].join(' ')
    },
    toggle: (token: string, force?: boolean) => {
      const set = new Set(this.className.split(/\s+/).filter(Boolean))
      const next = force ?? !set.has(token)
      if (next) set.add(token)
      else set.delete(token)
      this.className = [...set].join(' ')
      return next
    },
    contains: (token: string) => this.className.split(/\s+/).includes(token)
  }
}

async function withMiniDocument(run: () => Promise<void> | void): Promise<void> {
  const g = globalThis as Record<string, unknown>
  const prevDoc = g.document
  g.document = {
    createElement: (tag: string) => new MiniEl(tag),
    createElementNS: (_ns: string, tag: string) => new MiniEl(tag),
    createDocumentFragment: () => new MiniEl('#FRAGMENT'),
    createTextNode: (text: string) => {
      const n = new MiniEl('#TEXT')
      n.textContent = text
      return n
    }
  }
  try {
    await run()
  } finally {
    if (prevDoc === undefined) delete g.document
    else g.document = prevDoc
  }
}

interface TestBotSpec {
  id: string
  dir: string
  name: string
  hostState?: 'inactive' | 'working' | 'active' | 'done' | 'permission'
}

async function withFleetEngine(
  bots: readonly TestBotSpec[],
  nowRef: { value: number },
  options: {
    cliExecFn?: CliExecJsonFn
    workspaceStateByBotId?: Map<string, string>
  },
  run: (ctx: {
    engine: FleetEngine
    posts: Array<{ event: string; payload: unknown }>
    cliCalls: string[][]
    hasRpc: (name: string) => boolean
    request: <T = unknown>(name: string, input?: unknown, panelId?: string) => Promise<T>
  }) => Promise<void>
): Promise<void> {
  const botsRoot = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'orca-fleet-sm-')))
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

  const storage = new Map<string, unknown>()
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
      posts,
      cliCalls,
      hasRpc: (name) => rpcs.has(name),
      request: async <T = unknown>(
        name: string,
        input?: unknown,
        panelId = 'panel-sm-1'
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
// Section 1: Protocol, View Mode, NeedsYouReplySurface, Schema & Manifest
// ============================================================================

describe('1. Protocol, 5-view mode, NeedsYouReplySurface, zero schema bloat & manifest guardrails', () => {
  it('1.1 exports exact 5 FLEET_VIEW_MODES including "state" and validates "state" while safely rejecting unknown modes', () => {
    assert.deepEqual(
      [...protocolMod.FLEET_VIEW_MODES],
      [...EXPECTED_VIEW_MODES_5],
      'FLEET_VIEW_MODES must contain exact 5 modes: deck, office, gantry, kanban, state'
    )

    assert.equal(protocolMod.validateFleetViewMode('deck'), 'deck')
    assert.equal(protocolMod.validateFleetViewMode('office'), 'deck')
    assert.equal(protocolMod.validateFleetViewMode('gantry'), 'deck')
    assert.equal(protocolMod.validateFleetViewMode('kanban'), 'deck')
    assert.equal(
      protocolMod.validateFleetViewMode('state'),
      'deck',
      'PR 1 5->1 unification: validateFleetViewMode converges legacy modes to canonical "deck"'
    )

    for (const invalid of ['matrix', 'STATE', ' state ', '', null, undefined, 42, {}, [], '__proto__']) {
      const result = protocolMod.validateFleetViewMode(invalid)
      assert.notEqual(result, 'state' as FleetViewMode, `Invalid mode ${JSON.stringify(invalid)} must not return "state"`)
      assert.equal(result, 'deck', `Invalid mode ${JSON.stringify(invalid)} must safely fall back to "deck"`)
    }

    const protocolCode = stripJsComments(fs.readFileSync(PROTOCOL_FILE, 'utf8'))
    const viewModeUnion = protocolCode.match(
      /export\s+type\s+FleetViewMode\s*=\s*(?:\|?\s*['"][a-zA-Z0-9_-]+['"]\s*)+/
    )
    assert.ok(
      viewModeUnion !== null && /['"]state['"]/.test(viewModeUnion[0]),
      'src/protocol.ts FleetViewMode type union must include "state"'
    )
  })

  it('1.2 supports "state" in NeedsYouReplySurface type union and at runtime in NeedsYouReplyStore & NeedsYouReplyPanel', async () => {
    const nyCode = stripJsComments(fs.readFileSync(NEEDS_YOU_REPLY_FILE, 'utf8'))
    const surfaceUnion = nyCode.match(
      /export\s+type\s+NeedsYouReplySurface\s*=\s*(?:\|?\s*['"][a-zA-Z0-9_-]+['"]\s*)+/
    )
    assert.ok(
      surfaceUnion !== null && /['"]state['"]/.test(surfaceUnion[0]),
      'src/panel/needs-you-reply.ts NeedsYouReplySurface union must include "state"'
    )

    await withMiniDocument(async () => {
      const store = new NeedsYouReplyStore({
        fetchItemDetail: async ({ botId, itemNumber }) => ({
          ok: true,
          botId,
          itemNumber,
          status: 'needs_you',
          version: 2,
          askEventId: 'ask-state-1',
          mode: 'structured',
          title: 'Approve rollout',
          context: 'State machine inline drawer test',
          questions: [
            {
              prompt: 'Proceed?',
              multi: false,
              recommended: 0,
              options: [
                { label: 'Yes', detail: 'Ship now' },
                { label: 'Hold', detail: 'Wait for QA' }
              ]
            }
          ],
          attachments: { imageCount: 0, fileCount: 0, htmlRefCount: 0, names: [] },
          chatId: 'chat-ny-state-1',
          pendingReply: null
        }),
        replyNeedsYou: async () => ({
          ok: true,
          code: 'sent',
          sentAt: BASE_NOW + 100,
          requestId: 'req-state-1'
        }),
        onFocusNeedsYou: () => {},
        now: () => BASE_NOW
      })

      try {
        const ref: NeedsYouReplyItemRef = {
          botId: 'bot-state-ny',
          itemNumber: 73,
          itemUid: 'uid-state-73',
          title: 'Approve rollout',
          question: 'Proceed?',
          chatId: 'chat-ny-state-1'
        }
        const stateSurface = 'state' as NeedsYouReplySurface
        store.openItem(stateSurface, ref)
        assert.equal(store.isOpen(stateSurface, 'bot-state-ny', 73), true)
        assert.equal(store.getOpenKey(stateSurface), 'bot-state-ny:73')

        const panel = store.getOrCreatePanel(stateSurface, ref, getMessages('en'))
        assert.equal(
          panel.el.getAttribute('data-ny-reply-panel'),
          '73',
          'NeedsYouReplyPanel must mount with data-ny-reply-panel="73" on surface "state"'
        )
        assert.equal(
          panel.el.classList.contains('bf-ny-panel--state'),
          true,
          'NeedsYouReplyPanel must attach bf-ny-panel--state class for surface "state"'
        )
      } finally {
        store.dispose()
      }
    })
  })

  it('1.3 enforces zero schema bloat on FleetBotNode / FleetSnapshot / FleetPatch and keeps 30-Bot FleetSnapshot < 48 KiB', async () => {
    // 1. Source interface field-set guardrail in src/protocol.ts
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

    // 2. Live 30-Bot FleetEngine snapshot & patch guardrail (< 48 KiB UTF-8)
    const nowRef = { value: BASE_NOW }
    const specs: TestBotSpec[] = Array.from({ length: 30 }, (_, idx) => ({
      id: `bot-scale-${String(idx + 1).padStart(2, '0')}`,
      dir: `scale-${String(idx + 1).padStart(2, '0')}`,
      name: `Scale Bot ${String(idx + 1).padStart(2, '0')}`,
      hostState: idx < 6 ? 'working' : 'inactive'
    }))

    await withFleetEngine(specs, nowRef, {}, async ({ engine, posts, request }) => {
      const snap = await request<FleetSnapshot>('fleet.connect', { visible: true })
      assert.equal(snap.bots.length, 30)
      assert.deepEqual(
        Object.keys(snap).sort(),
        EXPECTED_SNAPSHOT_KEYS,
        'Live FleetSnapshot must have zero extra fields'
      )
      for (const bot of snap.bots) {
        const botKeys = Object.keys(bot).sort()
        for (const k of botKeys) {
          assert.ok(
            EXPECTED_BOT_NODE_ALLOWED_KEYS.includes(k),
            `Unexpected extra field "${k}" on FleetBotNode`
          )
        }
      }

      const payloadBytes = Buffer.byteLength(JSON.stringify(snap), 'utf8')
      assert.ok(
        payloadBytes < 48 * 1024,
        `30-Bot FleetSnapshot payload must stay strictly < 48 KiB (got ${payloadBytes} bytes)`
      )

      // Verify bot-only FleetPatch carries zero extra fields
      engine.flushPatchNow()
      posts.length = 0
      const updated = await request<FleetSnapshot>('fleet.snapshot', { forceRefresh: false })
      assert.equal(updated.bots.length, 30)
      for (const p of posts) {
        if (p.event === 'fleet.patch') {
          const patchKeys = Object.keys(p.payload as FleetPatch)
          for (const k of patchKeys) {
            assert.ok(
              EXPECTED_PATCH_ALLOWED_KEYS.includes(k),
              `Unexpected extra field "${k}" on FleetPatch`
            )
          }
        }
      }
      assert.ok(EXPECTED_PATCH_BOT_KEYS.every((k) => EXPECTED_PATCH_ALLOWED_KEYS.includes(k)))
    })
  })

  it('1.4 preserves exact 4 manifest capabilities in orca-plugin.json (zero permission creep / needsReconsent=false)', () => {
    const manifest = JSON.parse(fs.readFileSync(MANIFEST_FILE, 'utf8')) as {
      capabilities: Array<{ kind: string }>
    }
    const kinds = manifest.capabilities.map((c) => c.kind).sort()
    assert.equal(manifest.capabilities.length, 4, 'Manifest must keep strictly 4 capabilities')
    assert.deepEqual(
      kinds,
      [...BASELINE_CAPABILITIES],
      'Manifest capabilities must remain unchanged (needsReconsent = false)'
    )
  })
})

// ============================================================================
// Section 2: Pure State Machine Model (`src/state-machine-model.ts`)
// ============================================================================

describe('2. Pure State Machine Model (src/state-machine-model.ts)', () => {
  it('2.1 has zero DOM dependency (static & runtime), exports fixed 7 main states (excluding blocked/resuming/paused), and STATE_HISTORY_MAX_EVENTS === 200', async () => {
    assert.equal(typeof globalThis.document, 'undefined', 'Model test must run in plain Node without document')
    assert.equal(typeof globalThis.window, 'undefined', 'Model test must run in plain Node without window')

    const mod = await loadStateMachineModel()

    const source = stripJsComments(fs.readFileSync(STATE_MACHINE_MODEL_FILE, 'utf8'))
    assert.equal(
      /\b(?:document|window|HTMLElement|SVGElement|Element)\b/.test(source),
      false,
      'src/state-machine-model.ts must have zero DOM references (document/window/HTMLElement)'
    )

    assert.equal(mod.STATE_MACHINE_NODE_IDS.length, 7, 'STATE_MACHINE_NODE_IDS must contain strictly 7 states')
    assert.deepEqual(
      [...mod.STATE_MACHINE_NODE_IDS].sort(),
      [...EXPECTED_STATE_NODE_IDS].sort(),
      'STATE_MACHINE_NODE_IDS must match exact 7 main states'
    )
    assert.equal(
      new Set(mod.STATE_MACHINE_NODE_IDS).size,
      7,
      'STATE_MACHINE_NODE_IDS must have no duplicates'
    )
    for (const forbidden of FORBIDDEN_STATE_NODE_IDS) {
      assert.equal(
        mod.STATE_MACHINE_NODE_IDS.includes(forbidden),
        false,
        `STATE_MACHINE_NODE_IDS must strictly exclude "${forbidden}"`
      )
    }

    assert.equal(
      mod.STATE_HISTORY_MAX_EVENTS,
      200,
      'STATE_HISTORY_MAX_EVENTS must equal 200'
    )
  })

  it('2.2 maps running_needs_you -> needs_you and maps all 7 main states 1:1 via mapBotStateToNodeId', async () => {
    const mod = await loadStateMachineModel()

    assert.equal(mod.mapBotStateToNodeId('running_needs_you'), 'needs_you')
    for (const nodeId of EXPECTED_STATE_NODE_IDS) {
      assert.equal(
        mod.mapBotStateToNodeId(nodeId),
        nodeId,
        `mapBotStateToNodeId("${nodeId}") must map 1:1 to "${nodeId}"`
      )
    }
  })

  it('2.3 enforces cold-start honesty: first syncBots emits 0 transitions and never copies bot.lastActivityAt into observedStateSinceByBotId', async () => {
    const mod = await loadStateMachineModel()
    const tracker = createTracker(mod)

    const t0 = BASE_NOW + 1_000
    const botA = makeBot({
      id: 'bot-cold-a',
      name: 'Alpha Runner',
      state: 'running',
      lastActivityAt: t0 - 47 * 60_000
    })
    const botB = makeBot({
      id: 'bot-cold-b',
      name: 'Beta Waiter',
      state: 'waiting',
      lastActivityAt: t0 - 19 * 60_000
    })
    const botC = makeBot({
      id: 'bot-cold-c',
      name: 'Gamma Urgent',
      state: 'needs_you',
      lastActivityAt: t0 - 8 * 60_000
    })

    tracker.syncBots([botA, botB, botC], t0)
    const h0 = tracker.getHistory()

    assert.deepEqual(h0.transitions, [], 'Cold start must emit 0 transition events')
    assert.deepEqual(
      h0.observedStateSinceByBotId,
      {},
      'Cold start must leave observedStateSinceByBotId empty (NEVER copy bot.lastActivityAt)'
    )
    assert.equal(h0.capped, false)
    assert.equal(typeof h0.trackingSinceAt, 'number')
    assert.ok(
      Number.isFinite(h0.trackingSinceAt) && h0.trackingSinceAt > 0,
      `trackingSinceAt must be a finite positive timestamp (got ${String(h0.trackingSinceAt)})`
    )

    // Subsequent sync with unchanged states must keep trackingSinceAt stable and emit nothing
    tracker.syncBots([botA, botB, botC], t0 + 15_000)
    const h1 = tracker.getHistory()
    assert.equal(h1.trackingSinceAt, h0.trackingSinceAt, 'trackingSinceAt must stay stable across syncs')
    assert.deepEqual(h1.transitions, [])
    assert.deepEqual(h1.observedStateSinceByBotId, {})
  })

  it('2.4 records real state transitions with exact fields, observedStateSinceByBotId, and newest-first ordering', async () => {
    const mod = await loadStateMachineModel()
    const tracker = createTracker(mod)

    const t0 = BASE_NOW + 10_000
    const t1 = t0 + 12_500
    const t2 = t1 + 7_300

    const botA = makeBot({ id: 'bot-tr-a', name: 'Architect Alpha', state: 'running', lastActivityAt: t0 - 30_000 })
    const botB = makeBot({ id: 'bot-tr-b', name: 'Builder Beta', state: 'waiting', lastActivityAt: t0 - 45_000 })

    tracker.syncBots([botA, botB], t0)

    // t1: Bot A changes running -> needs_you; Bot B stays waiting
    tracker.syncBots(
      [
        makeBot({ ...botA, state: 'needs_you', lastActivityAt: t1 }),
        makeBot({ ...botB, state: 'waiting', lastActivityAt: t0 - 45_000 })
      ],
      t1
    )

    const h1 = tracker.getHistory()
    assert.equal(h1.transitions.length, 1, 'Expected 1 real transition event at t1')
    const ev1 = h1.transitions[0]
    assert.equal(typeof ev1.id, 'string')
    assert.ok(ev1.id.trim().length > 0, 'Transition event id must be non-empty')
    assert.equal(ev1.botId, 'bot-tr-a')
    assert.equal(ev1.botName, 'Architect Alpha')
    assert.equal(ev1.from, 'running')
    assert.equal(ev1.to, 'needs_you')
    assert.equal(ev1.at, t1)

    assert.equal(h1.observedStateSinceByBotId['bot-tr-a'], t1)
    assert.equal(
      Object.prototype.hasOwnProperty.call(h1.observedStateSinceByBotId, 'bot-tr-b'),
      false,
      'Unchanged Bot B must remain absent from observedStateSinceByBotId'
    )

    // t2: Bot B changes waiting -> error (must appear at index 0, newest-first)
    tracker.syncBots(
      [
        makeBot({ ...botA, state: 'needs_you', lastActivityAt: t1 }),
        makeBot({ ...botB, state: 'error', lastActivityAt: t2 })
      ],
      t2
    )

    const h2 = tracker.getHistory()
    assert.equal(h2.transitions.length, 2)
    assert.equal(h2.transitions[0].botId, 'bot-tr-b')
    assert.equal(h2.transitions[0].from, 'waiting')
    assert.equal(h2.transitions[0].to, 'error')
    assert.equal(h2.transitions[0].at, t2)
    assert.equal(h2.transitions[1].botId, 'bot-tr-a')
    assert.equal(h2.transitions[1].at, t1)
    assert.notEqual(h2.transitions[0].id, h2.transitions[1].id)
    assert.equal(h2.observedStateSinceByBotId['bot-tr-a'], t1)
    assert.equal(h2.observedStateSinceByBotId['bot-tr-b'], t2)
  })

  it('2.5 emits 0 self-loop events for running_needs_you <-> needs_you and unchanged states', async () => {
    const mod = await loadStateMachineModel()
    const tracker = createTracker(mod)

    const t0 = BASE_NOW + 20_000
    const bot = makeBot({ id: 'bot-loop-1', name: 'Dual State Bot', state: 'needs_you', lastActivityAt: t0 - 90_000 })

    tracker.syncBots([bot], t0)
    tracker.syncBots([makeBot({ ...bot, state: 'running_needs_you' })], t0 + 3_000)
    tracker.syncBots([makeBot({ ...bot, state: 'needs_you' })], t0 + 6_000)
    tracker.syncBots([makeBot({ ...bot, state: 'needs_you' })], t0 + 9_000)

    const history = tracker.getHistory()
    assert.deepEqual(
      history.transitions,
      [],
      'running_needs_you <-> needs_you maps to same node and must emit 0 transition events'
    )
    assert.equal(
      Object.prototype.hasOwnProperty.call(history.observedStateSinceByBotId, 'bot-loop-1'),
      false,
      'Self-loop must not fabricate observedStateSinceByBotId entry'
    )
  })

  it('2.6 treats a late-joining bot as baseline only on first appearance and records its subsequent transition', async () => {
    const mod = await loadStateMachineModel()
    const tracker = createTracker(mod)

    const t0 = BASE_NOW + 30_000
    const t3 = t0 + 18_000
    const t4 = t3 + 5_500

    const botInitial = makeBot({ id: 'bot-init-1', name: 'Initial Bot', state: 'idle' })
    tracker.syncBots([botInitial], t0)

    // Brand-new bot appears at t3
    const botLate = makeBot({
      id: 'bot-late-9',
      name: 'Late Joiner',
      state: 'running',
      lastActivityAt: t3 - 33 * 60_000
    })
    tracker.syncBots([botInitial, botLate], t3)

    const hAfterJoin = tracker.getHistory()
    assert.deepEqual(hAfterJoin.transitions, [], 'Late-joining bot first appearance must emit 0 transitions')
    assert.equal(
      Object.prototype.hasOwnProperty.call(hAfterJoin.observedStateSinceByBotId, 'bot-late-9'),
      false,
      'Late-joining bot must be absent from observedStateSinceByBotId until a real transition occurs'
    )

    // Real transition for late-joining bot at t4
    tracker.syncBots(
      [botInitial, makeBot({ ...botLate, state: 'just_finished', justFinishedAt: t4 })],
      t4
    )

    const hAfterMove = tracker.getHistory()
    assert.equal(hAfterMove.transitions.length, 1)
    assert.equal(hAfterMove.transitions[0].botId, 'bot-late-9')
    assert.equal(hAfterMove.transitions[0].botName, 'Late Joiner')
    assert.equal(hAfterMove.transitions[0].from, 'running')
    assert.equal(hAfterMove.transitions[0].to, 'just_finished')
    assert.equal(hAfterMove.transitions[0].at, t4)
    assert.equal(hAfterMove.observedStateSinceByBotId['bot-late-9'], t4)
  })

  it('2.7 enforces 200-event ring-buffer eviction: 205 transitions retain newest #205..#6 and set capped=true', async () => {
    const mod = await loadStateMachineModel()
    const tracker = createTracker(mod)

    const t0 = BASE_NOW + 100_000
    tracker.syncBots([makeBot({ id: 'bot-ring', name: 'Ring Bot', state: 'idle' })], t0)

    for (let i = 1; i <= 205; i += 1) {
      const nextState: BotState = i % 2 === 1 ? 'running' : 'waiting'
      tracker.syncBots(
        [makeBot({ id: 'bot-ring', name: 'Ring Bot', state: nextState })],
        t0 + i * 1_000
      )
    }

    const history = tracker.getHistory()
    assert.equal(history.transitions.length, 200, 'Ring buffer must cap retained events at 200')
    assert.equal(history.capped, true, 'capped flag must be true after > 200 transitions')
    assert.equal(
      history.transitions[0].at,
      t0 + 205 * 1_000,
      'Index 0 must be newest event (#205)'
    )
    assert.equal(
      history.transitions[199].at,
      t0 + 6 * 1_000,
      'Index 199 must be oldest retained event (#6; #1..#5 evicted)'
    )
    for (let idx = 1; idx < history.transitions.length; idx += 1) {
      assert.ok(
        history.transitions[idx - 1].at > history.transitions[idx].at,
        `Events must be strictly newest-first at index ${idx}`
      )
    }
  })
})

// ============================================================================
// Section 3: Worker On-Demand RPC `fleet.stateHistory` (`src/worker.ts`)
// ============================================================================

describe('3. Worker on-demand RPC fleet.stateHistory (src/worker.ts)', () => {
  it('3.1 serves fleet.stateHistory on demand with cold-start honesty, persists real transitions across reconnects, 0 extra CLI calls, and 0 snapshot bloat', async () => {
    const nowRef = { value: BASE_NOW + 500_000 }
    const wsStates = new Map<string, string>([
      ['bot-rpc-a', 'inactive'],
      ['bot-rpc-b', 'inactive']
    ])

    await withFleetEngine(
      [
        { id: 'bot-rpc-a', dir: 'rpc-a', name: 'Alpha Worker' },
        { id: 'bot-rpc-b', dir: 'rpc-b', name: 'Beta Worker' }
      ],
      nowRef,
      { workspaceStateByBotId: wsStates },
      async ({ engine, cliCalls, hasRpc, request }) => {
        assert.equal(
          hasRpc('fleet.stateHistory'),
          true,
          'FleetEngine must register on-demand RPC handler "fleet.stateHistory"'
        )

        const snap0 = await request<FleetSnapshot>('fleet.connect', { visible: true }, 'panel-1')
        assert.equal(snap0.bots.find((b) => b.id === 'bot-rpc-a')?.state, 'idle')

        // Cold-start RPC check (must invoke 0 CLI calls)
        cliCalls.length = 0
        const h0 = await request<StateHistoryResponseContract>('fleet.stateHistory', undefined, 'panel-1')
        assert.equal(cliCalls.length, 0, 'fleet.stateHistory must invoke strictly 0 CLI commands')
        assert.deepEqual(h0.transitions, [], 'Cold-start fleet.stateHistory must return empty transitions')
        assert.deepEqual(
          h0.observedStateSinceByBotId,
          {},
          'Cold-start fleet.stateHistory must return empty observedStateSinceByBotId'
        )
        assert.equal(h0.capped, false)
        assert.ok(
          typeof h0.trackingSinceAt === 'number' && Number.isFinite(h0.trackingSinceAt) && h0.trackingSinceAt > 0,
          'trackingSinceAt must be a finite positive timestamp'
        )

        // Trigger a real state transition: bot-rpc-a idle -> running
        nowRef.value += 14_000
        wsStates.set('bot-rpc-a', 'working')
        const snap1 = await request<FleetSnapshot>('fleet.snapshot', { forceRefresh: true }, 'panel-1')
        engine.flushPatchNow()

        assert.equal(snap1.bots.find((b) => b.id === 'bot-rpc-a')?.state, 'running')

        // Verify hot-path invoked zero unknown CLI commands
        for (const args of cliCalls) {
          const prefix = args.slice(0, 2).join(' ')
          assert.ok(
            ALLOWED_HOT_PATH_CLI_PREFIXES.has(prefix),
            `Unexpected CLI command invoked on hot path: "${args.join(' ')}"`
          )
        }

        // Verify FleetSnapshot itself carries zero history fields
        const snapRec = snap1 as unknown as Record<string, unknown>
        assert.equal('transitions' in snapRec, false, 'FleetSnapshot must not include transitions')
        assert.equal(
          'observedStateSinceByBotId' in snapRec,
          false,
          'FleetSnapshot must not include observedStateSinceByBotId'
        )
        assert.equal('stateHistory' in snapRec, false, 'FleetSnapshot must not include stateHistory')

        // Query fleet.stateHistory -> must include idle -> running transition
        cliCalls.length = 0
        const h1 = await request<StateHistoryResponseContract>('fleet.stateHistory', undefined, 'panel-1')
        assert.equal(cliCalls.length, 0, 'fleet.stateHistory must invoke strictly 0 CLI commands')
        assert.equal(h1.transitions.length, 1, 'Expected 1 recorded transition after idle -> running')
        assert.equal(h1.transitions[0].botId, 'bot-rpc-a')
        assert.equal(h1.transitions[0].botName, 'Alpha Worker')
        assert.equal(h1.transitions[0].from, 'idle')
        assert.equal(h1.transitions[0].to, 'running')
        assert.equal(h1.observedStateSinceByBotId['bot-rpc-a'], h1.transitions[0].at)
        assert.equal(
          Object.prototype.hasOwnProperty.call(h1.observedStateSinceByBotId, 'bot-rpc-b'),
          false,
          'Unchanged bot-rpc-b must stay absent from observedStateSinceByBotId'
        )

        // Simulate view switch / sidebar close & reopen -> history must persist in worker memory
        await request('fleet.disconnect', undefined, 'panel-1')
        await request<FleetSnapshot>('fleet.connect', { visible: true }, 'panel-2')
        cliCalls.length = 0
        const h2 = await request<StateHistoryResponseContract>('fleet.stateHistory', undefined, 'panel-2')
        assert.equal(cliCalls.length, 0, 'Reopened panel fleet.stateHistory must invoke 0 CLI commands')
        assert.equal(h2.transitions.length, 1, 'Transition history must persist across panel reconnect')
        assert.equal(h2.transitions[0].id, h1.transitions[0].id)
        assert.equal(h2.observedStateSinceByBotId['bot-rpc-a'], h1.observedStateSinceByBotId['bot-rpc-a'])
      }
    )
  })
})
