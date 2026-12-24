import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { describe, it } from 'node:test'
import type { OrcaWorkerApi, PluginEventName, PluginEvents } from 'orca/worker'
import * as botChatsMod from './bot-chats.ts'
import * as collabMod from './collab.ts'
import * as orcaCliMod from './orca-cli.ts'
import {
  CardDetailController,
  type CardDetailCallbacks
} from './panel/card-detail.ts'
import { MESSAGES, SUPPORTED_LOCALES, getMessages } from './panel/i18n.ts'
import { buildSquadGraph } from './panel/squad-stage.ts'
import type {
  FleetBotChatItem,
  FleetBotChatsResponse,
  FleetBotDetail,
  FleetBotNode,
  FocusResult
} from './protocol.ts'
import { FleetEngine } from './worker.ts'

const SRC_DIR = path.dirname(new URL(import.meta.url).pathname)

// ============================================================================
// Locked Item 943 Contract Types & Helpers
// ============================================================================

type RefusalCategory = 'active' | 'open_work' | 'viewing' | 'external_or_group' | 'other'

type NormalizeBotChatCloseIdFn = (rawId: string) => string | null

type IsBotChatClosableFn = (chat: {
  home: boolean
  homeOf?: string | null
  closed: boolean
  state: string
}) => boolean

type SelectIdleChatsForBatchCloseFn = <
  T extends {
    id: string
    home: boolean
    homeOf?: string | null
    closed: boolean
    state: string
    lastActivityAt: number | null
  }
>(
  chats: readonly T[],
  cap?: number
) => T[]

type ClassifyBotChatCloseRefusalFn = (reason: string) => RefusalCategory

interface BotChatCloseRefusal {
  id: string
  reason: string
  category?: RefusalCategory
}

interface CloseBotChatsLocalResult {
  ok: boolean
  closedIds: string[]
  refused: BotChatCloseRefusal[]
  error?: string
}

type CloseBotChatsLocalFn = (
  runner: orcaCliMod.BoundedCliRunner,
  botName: string,
  chatIds: readonly string[]
) => Promise<CloseBotChatsLocalResult>

type DetectBotChatsCloseSupportFn = (
  runner: orcaCliMod.BoundedCliRunner
) => Promise<boolean>

type OpenBotChatFocusLocalFn = (
  runner: orcaCliMod.BoundedCliRunner,
  botName: string,
  chatId: string,
  options?: { focus?: boolean }
) => Promise<boolean>

interface ExtendedBotChatItem extends FleetBotChatItem {
  homeOf?: string | null
}

interface ExtendedBotChatsResponse extends FleetBotChatsResponse {
  canCloseChats?: boolean
  openChats: ExtendedBotChatItem[]
  closedChats: ExtendedBotChatItem[]
}

interface FleetCloseBotChatsResponse {
  ok: boolean
  botId: string
  closedIds: string[]
  refused: BotChatCloseRefusal[]
  chats?: ExtendedBotChatsResponse
  error?: string
}

interface Deferred<T> {
  promise: Promise<T>
  resolve: (value: T) => void
  reject: (err: unknown) => void
}

function createDeferred<T>(): Deferred<T> {
  let resolve!: (value: T) => void
  let reject!: (err: unknown) => void
  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

function requireExport<T>(mod: Record<string, unknown>, name: string, filePath: string): T {
  assert.ok(
    Object.prototype.hasOwnProperty.call(mod, name) && mod[name] !== undefined,
    `Missing required export "${name}" in ${filePath}`
  )
  return mod[name] as T
}

function flushMicrotasks(): Promise<void> {
  return new Promise((resolve) => queueMicrotask(() => queueMicrotask(resolve)))
}

// ============================================================================
// Lightweight Worker & DOM Harnesses (Zero External Side Effects)
// ============================================================================

async function withFleetEngine(
  botNames: string[],
  nowRef: { value: number },
  cliExecFn: (
    args: readonly string[],
    signal: AbortSignal,
    timeoutMs: number,
    options?: { allowNonZeroJson?: boolean }
  ) => Promise<unknown>,
  run: (ctx: {
    engine: FleetEngine
    hasRpc: (name: string) => boolean
    emit: <K extends PluginEventName>(ev: K, payload: PluginEvents[K]) => void
    request: <T = unknown>(name: string, input: unknown) => Promise<T>
  }) => Promise<void>
) {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'orca-fleet-bcc-')))
  const workspaces = botNames.map((name) => {
    const slug = name.toLowerCase().replace(/[^a-z0-9]+/g, '-')
    const dir = path.join(root, slug)
    fs.mkdirSync(dir, { recursive: true })
    fs.writeFileSync(path.join(dir, 'bot.json'), JSON.stringify({ name, agent: 'codex' }))
    return {
      id: `folder:${slug}`,
      kind: 'folder',
      name,
      path: dir,
      branch: null,
      hostId: 'local',
      status: {
        state: 'inactive',
        unread: false,
        terminalCount: 0,
        lastActivityAt: nowRef.value - 20_000
      }
    }
  })

  const storage = new Map<string, unknown>()
  const events = new Map<string, Array<(p: unknown) => void>>()
  const rpcs = new Map<string, (input: unknown, ctx: unknown) => unknown>()
  const noop = { dispose() {} }
  const orca = {
    api: { major: 1, minor: 10 },
    grantedCapabilities: ['workspace:read', 'workspace:write', 'agent:read', 'storage:own'],
    log() {},
    commands: { register: () => noop },
    hooks: { on: () => noop },
    events: {
      on: (ev: string, fn: (p: unknown) => void) => {
        events.set(ev, [...(events.get(ev) ?? []), fn])
        return noop
      }
    },
    panels: {
      handle: (n: string, fn: (i: unknown, c: unknown) => unknown) => {
        rpcs.set(n, fn)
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
      call: async (m: string) =>
        m === 'workspace.list'
          ? { workspaces, truncated: false, statusTruncated: false }
          : m === 'agents.list'
            ? { agents: [] }
            : m === 'workspace.open'
              ? { opened: true }
              : {}
    }
  } as unknown as OrcaWorkerApi

  const engine = new FleetEngine(orca, {
    botsRoot: root,
    enableWatchers: false,
    now: () => nowRef.value,
    patchDebounceMs: 5,
    reconcileIntervalMs: 60_000,
    cliExecFn: cliExecFn as orcaCliMod.CliExecJsonFn
  })

  try {
    await engine.start()
    await run({
      engine,
      hasRpc: (n) => rpcs.has(n),
      emit: (ev, payload) => {
        for (const fn of events.get(ev) ?? []) fn(payload)
      },
      request: async <T = unknown>(name: string, input: unknown): Promise<T> => {
        const fn = rpcs.get(name)
        assert.ok(fn, `Missing RPC handler ${name}`)
        return (await fn(input, {
          panel: { id: 'panel-close-accept-1', surface: 'panel', contributionId: 'fleet' },
          signal: new AbortController().signal
        })) as T
      }
    })
  } finally {
    engine.dispose()
    fs.rmSync(root, { recursive: true, force: true })
  }
}

class FakeElement {
  tagName: string
  children: FakeElement[] = []
  parent: FakeElement | null = null
  private classes = new Set<string>()
  style: Record<string, string> = {}
  dataset: Record<string, string> = {}
  attrs = new Map<string, string>()
  listeners = new Map<string, Array<(e: unknown) => void>>()
  textContent = ''
  type = ''
  title = ''
  value = ''
  placeholder = ''
  disabled = false
  hidden = false
  open = false
  tabIndex = -1
  scrollTop = 0
  offsetWidth = 304
  offsetParent: FakeElement | null = null
  rect = { left: 24, top: 112, width: 88, height: 114, right: 112, bottom: 226 }

  constructor(tag: string) {
    this.tagName = tag.toUpperCase()
    this.offsetParent = this
  }

  classList = {
    add: (...t: string[]) => {
      for (const x of t) if (x) this.classes.add(x)
    },
    remove: (...t: string[]) => {
      for (const x of t) this.classes.delete(x)
    },
    contains: (t: string) => this.classes.has(t),
    toggle: (t: string, f?: boolean) => {
      const on = f ?? !this.classes.has(t)
      if (on) this.classes.add(t)
      else this.classes.delete(t)
      return on
    }
  }

  get className() {
    return [...this.classes].join(' ')
  }
  set className(v: string) {
    this.classes = new Set(v.split(/\s+/).filter(Boolean))
  }
  get isConnected() {
    return true
  }
  setAttribute(k: string, v: string) {
    this.attrs.set(k, v)
  }
  getAttribute(k: string) {
    return this.attrs.get(k) ?? null
  }
  removeAttribute(k: string) {
    this.attrs.delete(k)
  }
  appendChild(child: FakeElement) {
    if (child.tagName === '#FRAGMENT') {
      for (const c of child.children) {
        c.parent = this
        this.children.push(c)
      }
      child.children = []
      return child
    }
    child.parent = this
    this.children.push(child)
    return child
  }
  replaceChildren(...nodes: FakeElement[]) {
    this.children = []
    for (const n of nodes) this.appendChild(n)
  }
  remove() {
    if (this.parent) {
      this.parent.children = this.parent.children.filter((c) => c !== this)
      this.parent = null
    }
  }
  addEventListener(type: string, fn: (e: unknown) => void) {
    this.listeners.set(type, [...(this.listeners.get(type) ?? []), fn])
  }
  removeEventListener(type: string, fn: (e: unknown) => void) {
    this.listeners.set(
      type,
      (this.listeners.get(type) ?? []).filter((f) => f !== fn)
    )
  }
  dispatch(type: string, ev: Record<string, unknown> = {}) {
    for (const fn of [...(this.listeners.get(type) ?? [])]) {
      fn({ stopPropagation() {}, preventDefault() {}, target: this, currentTarget: this, ...ev })
    }
  }
  getBoundingClientRect() {
    return this.rect
  }
  getClientRects() {
    return [this.rect]
  }
  focus() {
    ;(globalThis as Record<string, unknown>).__fakeActiveElement = this
  }
  contains(node: unknown): boolean {
    return node === this || this.children.some((c) => c.contains(node))
  }
  walk(pred: (el: FakeElement) => boolean): FakeElement[] {
    const out: FakeElement[] = []
    const visit = (n: FakeElement) => {
      if (pred(n)) out.push(n)
      for (const c of n.children) visit(c)
    }
    visit(this)
    return out
  }
  getFullText(): string {
    return this.walk((n) => Boolean(n.textContent))
      .map((n) => n.textContent)
      .join(' ')
  }
  querySelector(sel: string): FakeElement | null {
    return this.querySelectorAll(sel)[0] ?? null
  }
  querySelectorAll(sel: string): FakeElement[] {
    const cls = sel.match(/^\.([a-zA-Z0-9_-]+)$/)?.[1]
    const attr = sel.match(/^\[([a-zA-Z0-9_-]+)="([^"]+)"\]$/)
    return this.walk(
      (c) =>
        c !== this &&
        (cls
          ? c.classes.has(cls)
          : attr
            ? c.getAttribute(attr[1]) === attr[2]
            : sel.includes('button') && c.tagName === 'BUTTON')
    )
  }
}

function makeBot(overrides: Partial<FleetBotNode> = {}): FleetBotNode {
  return {
    id: 'bot-close-ops',
    dirName: 'close-ops',
    name: 'Close Ops',
    agent: 'codex',
    workspaceListId: 'folder:close-ops',
    path: '/tmp/bots/close-ops',
    avatarKey: null,
    avatarColor: '#0284c7',
    groupId: 'grp-project',
    groupLocked: false,
    state: 'idle',
    unread: false,
    needsYouCount: 0,
    needsYouItems: [],
    waitingCount: 0,
    plannedCount: 0,
    inProgressCount: 0,
    waitingLabel: null,
    peerEdges: [],
    runningWorkerCount: 0,
    workers: [],
    lastActivityAt: 1_741_000_120_000,
    justFinishedAt: null,
    specialty: 'Session hygiene operator',
    ...overrides
  }
}

function makeDetail(overrides: Partial<FleetBotDetail> = {}): FleetBotDetail {
  return {
    ok: true,
    botId: 'bot-close-ops',
    name: 'Close Ops',
    roleSummary: 'Session hygiene operator',
    state: 'idle',
    waitingLabel: null,
    inProgressItems: [],
    waitingItems: [],
    needsYouItems: [],
    plannedItems: [],
    peerEdges: [],
    generatedAt: 1_741_000_125_000,
    ...overrides
  }
}

// ============================================================================
// 1. Pure Logic Contracts (`src/bot-chats.ts`)
// ============================================================================

describe('1. src/bot-chats.ts pure close contracts (Item 943 Plan B + Q2=A)', () => {
  it('1A.1 normalizeBotChatCloseId strips single, repeated, and mixed nested prefixes while preserving valid non-flag IDs', () => {
    const normalizeBotChatCloseId = requireExport<NormalizeBotChatCloseIdFn>(
      botChatsMod as Record<string, unknown>,
      'normalizeBotChatCloseId',
      'src/bot-chats.ts'
    )

    assert.equal(
      normalizeBotChatCloseId('d4c3b2a1-6f5e-4879-bcda-fe0987654321'),
      'd4c3b2a1-6f5e-4879-bcda-fe0987654321'
    )
    assert.equal(normalizeBotChatCloseId('chat:sess-b8e2'), 'sess-b8e2')
    assert.equal(normalizeBotChatCloseId('orca_session_id:sess-c9d3'), 'sess-c9d3')
    assert.equal(normalizeBotChatCloseId('chat:chat:sess-d4e5'), 'sess-d4e5')
    assert.equal(
      normalizeBotChatCloseId('  chat:orca_session_id:chat:sess-a7f9  '),
      'sess-a7f9'
    )
    assert.equal(
      normalizeBotChatCloseId('ORCA_SESSION_ID:CHAT:9a8b7c6d-1234-4567-89ab-cdef01234567'),
      '9a8b7c6d-1234-4567-89ab-cdef01234567'
    )
  })

  it('1A.2 normalizeBotChatCloseId strictly rejects empty, prefix-only, flag injection, whitespace, and control characters', () => {
    const normalizeBotChatCloseId = requireExport<NormalizeBotChatCloseIdFn>(
      botChatsMod as Record<string, unknown>,
      'normalizeBotChatCloseId',
      'src/bot-chats.ts'
    )

    const invalidInputs = [
      '',
      '   ',
      '\t',
      'chat:',
      'orca_session_id:',
      'chat:orca_session_id:',
      'chat:   ',
      '-f',
      '--all',
      '--environment',
      'chat:--force',
      'orca_session_id:-x',
      'chat:orca_session_id:--bot',
      'sess a7f9',
      'sess\ta7f9',
      'chat:sess a7f9',
      'sess\na7f9',
      'sess\ra7f9',
      'sess\0a7f9',
      'sess\x1ba7f9'
    ]

    for (const raw of invalidInputs) {
      assert.equal(
        normalizeBotChatCloseId(raw),
        null,
        `Expected null for invalid close ID: ${JSON.stringify(raw)}`
      )
    }
  })

  it('1B.1 isBotChatClosable allows only open non-home non-homeOf idle/unread chats and rejects full negative matrix', () => {
    const isBotChatClosable = requireExport<IsBotChatClosableFn>(
      botChatsMod as Record<string, unknown>,
      'isBotChatClosable',
      'src/bot-chats.ts'
    )

    // Positive cases
    assert.equal(isBotChatClosable({ home: false, closed: false, state: 'idle' }), true)
    assert.equal(
      isBotChatClosable({ home: false, homeOf: null, closed: false, state: 'unread' }),
      true
    )
    assert.equal(
      isBotChatClosable({ home: false, homeOf: '', closed: false, state: 'idle' }),
      true
    )

    // Exhaustive negative matrix
    const forbiddenCases: Array<{
      label: string
      chat: { home: boolean; homeOf?: string | null; closed: boolean; state: string }
    }> = [
      { label: 'home:true idle', chat: { home: true, homeOf: null, closed: false, state: 'idle' } },
      { label: 'home:true unread', chat: { home: true, homeOf: null, closed: false, state: 'unread' } },
      {
        label: 'home:false with non-empty homeOf idle',
        chat: { home: false, homeOf: 'orca-pluginer', closed: false, state: 'idle' }
      },
      {
        label: 'home:false with non-empty homeOf unread',
        chat: { home: false, homeOf: 'orca-pluginer', closed: false, state: 'unread' }
      },
      { label: 'closed:true idle', chat: { home: false, homeOf: null, closed: true, state: 'idle' } },
      { label: 'closed:true ended', chat: { home: false, homeOf: null, closed: true, state: 'ended' } },
      { label: 'working', chat: { home: false, homeOf: null, closed: false, state: 'working' } },
      { label: 'waiting', chat: { home: false, homeOf: null, closed: false, state: 'waiting' } },
      { label: 'blocked', chat: { home: false, homeOf: null, closed: false, state: 'blocked' } },
      { label: 'ended open', chat: { home: false, homeOf: null, closed: false, state: 'ended' } },
      { label: 'unknown state', chat: { home: false, homeOf: null, closed: false, state: 'paused' } }
    ]

    for (const tc of forbiddenCases) {
      assert.equal(isBotChatClosable(tc.chat), false, `Expected false for ${tc.label}`)
    }
  })

  it('1C.1 selectIdleChatsForBatchClose (Red Line #1): selects ONLY open non-home non-homeOf pure idle chats and excludes unread/blocked/working/waiting/home/homeOf/closed', () => {
    const selectIdleChatsForBatchClose = requireExport<SelectIdleChatsForBatchCloseFn>(
      botChatsMod as Record<string, unknown>,
      'selectIdleChatsForBatchClose',
      'src/bot-chats.ts'
    )

    const dataset = [
      { id: 'c-home', home: true, homeOf: 'bot-a', closed: false, state: 'idle', lastActivityAt: 1_740_000_010_000 },
      { id: 'c-home-of', home: false, homeOf: 'bot-beta', closed: false, state: 'idle', lastActivityAt: 1_740_000_020_000 },
      { id: 'c-unread', home: false, homeOf: null, closed: false, state: 'unread', lastActivityAt: 1_740_000_030_000 },
      { id: 'c-blocked', home: false, homeOf: null, closed: false, state: 'blocked', lastActivityAt: 1_740_000_040_000 },
      { id: 'c-working', home: false, homeOf: null, closed: false, state: 'working', lastActivityAt: 1_740_000_050_000 },
      { id: 'c-waiting', home: false, homeOf: null, closed: false, state: 'waiting', lastActivityAt: 1_740_000_060_000 },
      { id: 'c-closed', home: false, homeOf: null, closed: true, state: 'idle', lastActivityAt: 1_740_000_070_000 },
      { id: 'c-idle-newer', home: false, homeOf: null, closed: false, state: 'idle', lastActivityAt: 1_740_000_900_000 },
      { id: 'c-idle-oldest', home: false, homeOf: null, closed: false, state: 'idle', lastActivityAt: 1_740_000_110_000 },
      { id: 'c-idle-mid', home: false, homeOf: '', closed: false, state: 'idle', lastActivityAt: 1_740_000_450_000 }
    ]

    const selected = selectIdleChatsForBatchClose(dataset)
    assert.deepEqual(
      selected.map((c) => c.id),
      ['c-idle-oldest', 'c-idle-mid', 'c-idle-newer']
    )
  })

  it('1C.2 selectIdleChatsForBatchClose: caps 135 shuffled idle chats to oldest 100 ASC, honors custom cap, preserves immutability, and handles null lastActivityAt', () => {
    const selectIdleChatsForBatchClose = requireExport<SelectIdleChatsForBatchCloseFn>(
      botChatsMod as Record<string, unknown>,
      'selectIdleChatsForBatchClose',
      'src/bot-chats.ts'
    )

    // 135 eligible idle chats ordered newest-to-oldest (descending) with non-zero distinct timestamps
    const newestFirst = Array.from({ length: 135 }, (_, idx) => {
      const rank = 135 - idx // 135 down to 1 (1 is oldest, 135 is newest)
      return {
        id: `idle-${String(rank).padStart(3, '0')}`,
        home: false,
        homeOf: null as string | null,
        closed: false,
        state: 'idle',
        lastActivityAt: 1_740_100_000_000 + rank * 7_000
      }
    })
    const beforeSnapshot = newestFirst.map((c) => ({ ...c }))

    const defaultTop100 = selectIdleChatsForBatchClose(newestFirst)
    assert.equal(defaultTop100.length, 100, 'Default batch close cap must be exactly 100')
    assert.equal(defaultTop100[0].id, 'idle-001', 'First selected must be the oldest idle chat')
    assert.equal(defaultTop100[99].id, 'idle-100', '100th selected must be the 100th oldest chat')
    assert.equal(
      defaultTop100.some((c) => c.id === 'idle-135' || c.id === 'idle-101'),
      false,
      'Must NEVER pick the newest chats when capping to 100'
    )
    // Verify strict ascending order
    for (let i = 1; i < defaultTop100.length; i += 1) {
      assert.ok(
        (defaultTop100[i - 1].lastActivityAt ?? 0) <= (defaultTop100[i].lastActivityAt ?? 0),
        'Selected batch must be sorted oldest-first (ASC)'
      )
    }
    // Verify input array was not mutated
    assert.deepEqual(newestFirst, beforeSnapshot, 'Input array must remain unmodified')

    // Custom cap
    const customTop4 = selectIdleChatsForBatchClose(newestFirst, 4)
    assert.deepEqual(
      customTop4.map((c) => c.id),
      ['idle-001', 'idle-002', 'idle-003', 'idle-004']
    )
    assert.deepEqual(selectIdleChatsForBatchClose(newestFirst, 0), [])

    // Null lastActivityAt boundary: must not crash or select newest real timestamp
    const withNulls = [
      { id: 'real-newest', home: false, homeOf: null, closed: false, state: 'idle', lastActivityAt: 1_740_999_000_000 },
      { id: 'null-ts', home: false, homeOf: null, closed: false, state: 'idle', lastActivityAt: null },
      { id: 'real-older', home: false, homeOf: null, closed: false, state: 'idle', lastActivityAt: 1_740_200_000_000 }
    ]
    const pickedTwo = selectIdleChatsForBatchClose(withNulls, 2)
    assert.deepEqual(
      pickedTwo.map((c) => c.id),
      ['null-ts', 'real-older']
    )
  })

  it('1D.1 classifyBotChatCloseRefusal (Q2=A): maps all 4 high-frequency refusal categories and falls back unknown/empty to other', () => {
    const classifyBotChatCloseRefusal = requireExport<ClassifyBotChatCloseRefusalFn>(
      botChatsMod as Record<string, unknown>,
      'classifyBotChatCloseRefusal',
      'src/bot-chats.ts'
    )

    // 1. active
    for (const reason of [
      'agent is currently running',
      'chat session is busy',
      'worker is still working on this thread',
      '對話執行中，暫無法關閉'
    ]) {
      assert.equal(classifyBotChatCloseRefusal(reason), 'active', `Expected active for "${reason}"`)
    }

    // 2. open_work
    for (const reason of [
      'chat still has an open item bound',
      'active task pending approval',
      'unfinished work remains in this chat',
      '尚有未完成待辦項目'
    ]) {
      assert.equal(
        classifyBotChatCloseRefusal(reason),
        'open_work',
        `Expected open_work for "${reason}"`
      )
    }

    // 3. viewing
    for (const reason of [
      'user is currently viewing this chat',
      'pane is focused in workspace',
      'chat is open in viewer',
      '有人正在看這個對話視窗'
    ]) {
      assert.equal(
        classifyBotChatCloseRefusal(reason),
        'viewing',
        `Expected viewing for "${reason}"`
      )
    }

    // 4. external_or_group
    for (const reason of [
      'external channel threads cannot be closed',
      'Slack bridge conversation is managed externally',
      'group chat is protected from closing',
      '外部或群組對話不支援直接關閉'
    ]) {
      assert.equal(
        classifyBotChatCloseRefusal(reason),
        'external_or_group',
        `Expected external_or_group for "${reason}"`
      )
    }

    // 5. fallback other
    for (const reason of ['', '   ', 'unexpected storage lock conflict', 'unknown refusal code 99']) {
      assert.equal(classifyBotChatCloseRefusal(reason), 'other', `Expected other for "${reason}"`)
    }
  })
})

// ============================================================================
// 2. `src/collab.ts` & `src/bot-chats.ts` (`homeOf` Preservation Contract)
// ============================================================================

describe('2. src/collab.ts & src/bot-chats.ts homeOf preservation contract', () => {
  it('2A.1 parseBotChatsPayload preserves non-empty homeOf and normalizes missing/null/blank homeOf to null', () => {
    const parsed = collabMod.parseBotChatsPayload({
      ok: true,
      result: {
        chats: [
          {
            id: 'chat-with-homeof',
            title: '跨 Bot 主視窗',
            home: false,
            homeOf: 'orca-pluginer',
            closed: false,
            lastActivityAt: 1_741_100_000_000
          },
          {
            id: 'chat-null-homeof',
            title: '普通閒置視窗',
            home: false,
            homeOf: null,
            closed: false,
            lastActivityAt: 1_741_100_010_000
          },
          {
            id: 'chat-missing-homeof',
            title: '缺省欄位視窗',
            home: false,
            closed: false,
            lastActivityAt: 1_741_100_020_000
          },
          {
            id: 'chat-blank-homeof',
            title: '空白欄位視窗',
            home: false,
            homeOf: '   ',
            closed: false,
            lastActivityAt: 1_741_100_030_000
          }
        ]
      }
    }) as Array<collabMod.ParsedBotChatEntry & { homeOf?: string | null }>

    assert.equal(parsed.length, 4)
    const byId = new Map(parsed.map((c) => [c.id, c]))
    assert.equal(byId.get('chat-with-homeof')?.homeOf, 'orca-pluginer')
    assert.equal(byId.get('chat-null-homeof')?.homeOf, null)
    assert.equal(byId.get('chat-missing-homeof')?.homeOf, null)
    assert.equal(byId.get('chat-blank-homeof')?.homeOf, null)
  })

  it('2A.2 buildBotChatItems preserves homeOf on secondary home:false idle chat and both close guards exclude it', () => {
    const isBotChatClosable = requireExport<IsBotChatClosableFn>(
      botChatsMod as Record<string, unknown>,
      'isBotChatClosable',
      'src/bot-chats.ts'
    )
    const selectIdleChatsForBatchClose = requireExport<SelectIdleChatsForBatchCloseFn>(
      botChatsMod as Record<string, unknown>,
      'selectIdleChatsForBatchClose',
      'src/bot-chats.ts'
    )

    const rawChats = collabMod.parseBotChatsPayload({
      ok: true,
      result: {
        chats: [
          {
            id: 'c-primary-home',
            title: 'Bot Alpha 主對話',
            home: true,
            homeOf: 'bot-alpha',
            closed: false,
            lastActivityAt: 1_741_200_100_000
          },
          {
            id: 'c-secondary-homeof',
            title: 'Bot Beta 共用主視窗',
            home: false,
            homeOf: 'bot-beta',
            closed: false,
            lastActivityAt: 1_741_200_050_000
          },
          {
            id: 'c-regular-idle',
            title: '一般附屬討論',
            home: false,
            homeOf: null,
            closed: false,
            lastActivityAt: 1_741_200_200_000
          }
        ]
      }
    })

    const built = botChatsMod.buildBotChatItems({
      chats: rawChats,
      liveByChatId: new Map(),
      collabChatIds: new Set()
    })

    const openChats = built.openChats as ExtendedBotChatItem[]
    const byId = new Map(openChats.map((c) => [c.id, c]))

    assert.equal(byId.get('c-primary-home')?.home, true)
    assert.equal(byId.get('c-primary-home')?.homeOf, 'bot-alpha')
    assert.equal(byId.get('c-secondary-homeof')?.home, false)
    assert.equal(byId.get('c-secondary-homeof')?.state, 'idle')
    assert.equal(byId.get('c-secondary-homeof')?.closed, false)
    assert.equal(byId.get('c-secondary-homeof')?.homeOf, 'bot-beta')
    assert.equal(byId.get('c-regular-idle')?.homeOf, null)

    assert.equal(isBotChatClosable(byId.get('c-primary-home')!), false)
    assert.equal(isBotChatClosable(byId.get('c-secondary-homeof')!), false)
    assert.equal(isBotChatClosable(byId.get('c-regular-idle')!), true)

    const batch = selectIdleChatsForBatchClose(openChats)
    assert.deepEqual(
      batch.map((c) => c.id),
      ['c-regular-idle']
    )
  })
})

// ============================================================================
// 3. `src/orca-cli.ts` (CLI Bridge, Non-Zero JSON, Probe, Lightweight Reopen)
// ============================================================================

describe('3. src/orca-cli.ts close bridge, Red Line #2 non-zero stdout JSON, probe & focus:false', () => {
  it('3A.1 closeBotChatsLocal uses repeatable --chat (no --), --bot, --environment local, --json, timeout>=10s, caps >100 IDs, and filters invalid IDs', async () => {
    const closeBotChatsLocal = requireExport<CloseBotChatsLocalFn>(
      orcaCliMod as Record<string, unknown>,
      'closeBotChatsLocal',
      'src/orca-cli.ts'
    )

    const recordedCalls: Array<{
      args: string[]
      timeoutMs: number
      options?: { allowNonZeroJson?: boolean }
    }> = []

    const runner = new orcaCliMod.BoundedCliRunner({
      execFn: (async (
        args: readonly string[],
        _signal: AbortSignal,
        timeoutMs: number,
        options?: { allowNonZeroJson?: boolean }
      ) => {
        recordedCalls.push({ args: [...args], timeoutMs, options })
        const ids: string[] = []
        for (let i = 0; i < args.length; i += 1) {
          if (args[i] === '--chat' && args[i + 1]) ids.push(args[i + 1])
        }
        return {
          ok: true,
          result: { chats: ids.map((id) => ({ id, status: 'closed' })) }
        }
      }) as orcaCliMod.CliExecJsonFn
    })

    // 115 valid IDs mixed with prefixes, duplicates, and dangerous/invalid IDs
    const validIds = Array.from({ length: 115 }, (_, i) => `chat-ok-${String(i + 1).padStart(3, '0')}`)
    const mixedInput = [
      '--force',
      '-x',
      'chat:--all',
      'orca_session_id:-v',
      'bad id with space',
      'bad\nnewline',
      'bad\x1besc',
      'chat:',
      '',
      `chat:orca_session_id:${validIds[0]}`,
      ...validIds
    ]

    const res = await closeBotChatsLocal(runner, 'Alpha Ops', mixedInput)
    assert.equal(recordedCalls.length, 1)
    const call = recordedCalls[0]

    // CLI argument contract
    assert.deepEqual(call.args.slice(0, 3), ['bot', 'chats', 'close'])
    assert.equal(call.args.includes('--'), false, 'CLI args must NEVER include standalone "--" separator')
    const botFlagIdx = call.args.indexOf('--bot')
    assert.ok(botFlagIdx >= 0 && call.args[botFlagIdx + 1] === 'Alpha Ops')
    const envFlagIdx = call.args.indexOf('--environment')
    assert.ok(envFlagIdx >= 0 && call.args[envFlagIdx + 1] === 'local')
    assert.equal(call.args.includes('--json'), true)
    assert.ok(call.timeoutMs >= 10_000, `Expected timeoutMs >= 10000, got ${call.timeoutMs}`)
    assert.equal(call.options?.allowNonZeroJson, true, 'Must pass allowNonZeroJson: true')

    // Extract repeatable --chat values: strictly capped at 100, normalized, deduplicated, zero invalid IDs
    const sentChatIds: string[] = []
    for (let i = 0; i < call.args.length; i += 1) {
      if (call.args[i] === '--chat') {
        sentChatIds.push(call.args[i + 1] ?? '')
      }
    }
    assert.equal(sentChatIds.length, 100, 'Must cap repeatable --chat arguments to at most 100')
    assert.equal(new Set(sentChatIds).size, 100, 'Sent --chat IDs must be deduplicated')
    assert.equal(sentChatIds[0], 'chat-ok-001')
    assert.equal(sentChatIds[99], 'chat-ok-100')
    for (const sent of sentChatIds) {
      assert.equal(sent.startsWith('-'), false, `Flag-like ID leaked into CLI args: ${sent}`)
      assert.equal(/[\s\x00-\x1f\x7f]/.test(sent), false, `Whitespace/control char leaked: ${sent}`)
      assert.equal(/^(?:chat:|orca_session_id:)/i.test(sent), false, `Unstripped prefix leaked: ${sent}`)
    }
    assert.equal(res.ok, true)
    assert.equal(res.closedIds.length, 100)

    // Purely invalid input must NEVER invoke runner
    recordedCalls.length = 0
    const badOnly = await closeBotChatsLocal(runner, 'Alpha Ops', [
      '--all',
      '-f',
      'chat:--force',
      'with space',
      'ctrl\nchar',
      ''
    ])
    assert.equal(recordedCalls.length, 0, 'Must not invoke CLI when zero valid IDs remain')
    assert.equal(badOnly.ok, false)
    assert.deepEqual(badOnly.closedIds, [])
  })

  it('3A.2 closeBotChatsLocal (Red Line #2): parses stdout JSON on exitCode=1 via allowNonZeroJson=true, splits closedIds/refused, and never treats unknown status as closed', async () => {
    const closeBotChatsLocal = requireExport<CloseBotChatsLocalFn>(
      orcaCliMod as Record<string, unknown>,
      'closeBotChatsLocal',
      'src/orca-cli.ts'
    )

    // Real child-process stub exiting with code 1 while emitting valid partial-close JSON on stdout
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'orca-cli-nonzero-'))
    const fakeOrcaBin = path.join(tmpDir, 'fake-orca.mjs')
    const partialPayload = {
      ok: true,
      result: {
        chats: [
          { id: 'c-closed-1', status: 'closed' },
          { id: 'c-refused-1', status: 'refused', reason: 'agent is currently running' },
          { id: 'c-unknown-1', status: 'skipped', reason: 'already archived upstream' }
        ]
      }
    }
    fs.writeFileSync(
      fakeOrcaBin,
      `#!${process.execPath}\nprocess.stdout.write(${JSON.stringify(JSON.stringify(partialPayload))});\nprocess.exit(1);\n`,
      { mode: 0o755 }
    )

    const prevOrcaBin = process.env.ORCA_BIN
    process.env.ORCA_BIN = fakeOrcaBin
    const runner = new orcaCliMod.BoundedCliRunner({ timeoutMs: 15_000 })

    try {
      const res = await closeBotChatsLocal(runner, 'Alpha Ops', [
        'c-closed-1',
        'c-refused-1',
        'c-unknown-1'
      ])

      assert.equal(res.ok, true, 'Non-zero exit code with ok:true JSON stdout must NOT fail as system error')
      assert.deepEqual(res.closedIds, ['c-closed-1'])
      assert.equal(
        res.closedIds.includes('c-unknown-1'),
        false,
        'Unknown non-closed status ("skipped") must NEVER be treated as closed'
      )

      const refusedRunning = res.refused.find((r) => r.id === 'c-refused-1')
      assert.ok(refusedRunning, 'Refused chat must be preserved in refused[]')
      assert.equal(refusedRunning.reason, 'agent is currently running')

      const unknownNotClosed = res.refused.find((r) => r.id === 'c-unknown-1')
      assert.ok(unknownNotClosed, 'Unknown non-closed status must be surfaced in refused[] rather than silently dropped')
    } finally {
      runner.dispose()
      if (prevOrcaBin === undefined) delete process.env.ORCA_BIN
      else process.env.ORCA_BIN = prevOrcaBin
      fs.rmSync(tmpDir, { recursive: true, force: true })
    }
  })

  it('3B.1 detectBotChatsCloseSupport: zero-arg local probe detects Missing <chat-id> vs Unknown command and never caches transient errors as false', async () => {
    const detectBotChatsCloseSupport = requireExport<DetectBotChatsCloseSupportFn>(
      orcaCliMod as Record<string, unknown>,
      'detectBotChatsCloseSupport',
      'src/orca-cli.ts'
    )

    // 1. Supported CLI -> Missing <chat-id> => true (and verifies zero chat-id args)
    const supportedCalls: string[][] = []
    const supportedRunner = new orcaCliMod.BoundedCliRunner({
      execFn: (async (args: readonly string[]) => {
        supportedCalls.push([...args])
        return { ok: false, error: 'Missing <chat-id>' }
      }) as orcaCliMod.CliExecJsonFn
    })
    assert.equal(await detectBotChatsCloseSupport(supportedRunner), true)
    assert.equal(supportedCalls.length, 1)
    assert.deepEqual(supportedCalls[0].slice(0, 3), ['bot', 'chats', 'close'])
    assert.equal(supportedCalls[0].includes('--json'), true)
    assert.equal(supportedCalls[0].includes('--chat'), false, 'Probe must NEVER pass --chat or any chat-id')
    assert.equal(
      supportedCalls[0].some((arg) => !['bot', 'chats', 'close', '--environment', 'local', '--json'].includes(arg)),
      false,
      `Probe passed unexpected positional/chat-id arg: ${JSON.stringify(supportedCalls[0])}`
    )

    // 2. Legacy CLI -> Unknown command => false
    const legacyRunner = new orcaCliMod.BoundedCliRunner({
      execFn: (async () => ({
        ok: false,
        error: 'Unknown command: close'
      })) as orcaCliMod.CliExecJsonFn
    })
    assert.equal(await detectBotChatsCloseSupport(legacyRunner), false)

    // 3. Transient errors (timeout / ENOENT / AbortError) MUST return false without throwing AND NOT cache false
    for (const makeTransientErr of [
      () => Object.assign(new Error('spawn orca ENOENT'), { code: 'ENOENT' }),
      () => Object.assign(new Error('The operation was aborted'), { name: 'AbortError' }),
      () => Object.assign(new Error('Command timed out'), { killed: true, code: 'ETIMEDOUT' })
    ]) {
      let attempt = 0
      const flakyRunner = new orcaCliMod.BoundedCliRunner({
        execFn: (async () => {
          attempt += 1
          if (attempt === 1) throw makeTransientErr()
          return { ok: false, error: 'Missing <chat-id>' }
        }) as orcaCliMod.CliExecJsonFn
      })

      assert.equal(await detectBotChatsCloseSupport(flakyRunner), false)
      assert.equal(
        await detectBotChatsCloseSupport(flakyRunner),
        true,
        'Transient probe failure must NOT be permanently cached as false'
      )
      assert.equal(attempt, 2, 'Second call after transient failure must re-probe CLI')
    }
  })

  it('3C.1 openBotChatFocusLocal omits --focus when { focus: false } for Q1=A lightweight reopen and keeps --focus when omitted or true', async () => {
    const openBotChatFocusLocal = orcaCliMod.openBotChatFocusLocal as OpenBotChatFocusLocalFn
    const seenArgs: string[][] = []

    const runner = new orcaCliMod.BoundedCliRunner({
      execFn: (async (args: readonly string[]) => {
        seenArgs.push([...args])
        return { ok: true }
      }) as orcaCliMod.CliExecJsonFn
    })

    const targetUuid = '12345678-9abc-4def-8123-456789abcdef'

    assert.equal(await openBotChatFocusLocal(runner, 'Alpha Ops', targetUuid), true)
    assert.equal(seenArgs[0].includes('--focus'), true, 'Default call must keep --focus')

    assert.equal(await openBotChatFocusLocal(runner, 'Alpha Ops', targetUuid, { focus: true }), true)
    assert.equal(seenArgs[1].includes('--focus'), true, 'Explicit focus:true must keep --focus')

    assert.equal(await openBotChatFocusLocal(runner, 'Alpha Ops', targetUuid, { focus: false }), true)
    assert.equal(
      seenArgs[2].includes('--focus'),
      false,
      'Q1=A lightweight reopen ({ focus: false }) must NOT pass --focus'
    )
    assert.deepEqual(seenArgs[2], [
      'bot',
      'chats',
      'open',
      `chat:${targetUuid}`,
      '--bot',
      'Alpha Ops',
      '--environment',
      'local',
      '--json'
    ])
  })
})

// ============================================================================
// 4. `src/protocol.ts` & `src/worker.ts` (RPC, Partial Failure, Mutex, Legacy)
// ============================================================================

describe('4. src/protocol.ts & src/worker.ts fleet.closeBotChats RPC, Red Line #2 mutex & Red Line #3 degradation', () => {
  it('4A.1 declares fleet.closeBotChats in protocol.ts and closes idle/unread non-home chats with synchronous list refresh', async () => {
    const protocolSrc = fs.readFileSync(path.join(SRC_DIR, 'protocol.ts'), 'utf8')
    assert.ok(
      /['"]fleet\.closeBotChats['"]/.test(protocolSrc),
      'src/protocol.ts must declare fleet.closeBotChats RPC contract'
    )

    const nowRef = { value: 1_741_300_000_000 }
    const closedSet = new Set<string>()
    const initialChats = [
      { id: 'c-home', title: '主對話', home: true, homeOf: 'Alpha Ops', closed: false, lastActivityAt: nowRef.value - 90_000 },
      { id: 'c-idle-1', title: '閒置排查視窗', home: false, homeOf: null, closed: false, lastActivityAt: nowRef.value - 60_000 },
      { id: 'c-unread-1', title: '未讀完成視窗', home: false, homeOf: null, closed: false, lastActivityAt: nowRef.value - 30_000 }
    ]

    await withFleetEngine(
      ['Alpha Ops'],
      nowRef,
      async (args) => {
        if (args[0] === 'worktree') return { ok: true, result: { worktrees: [] } }
        if (args[0] === 'orchestration') return { ok: true, result: { workers: [], messages: [] } }
        if (args[0] === 'bot' && args[1] === 'chats' && args[2] === 'close') {
          if (!args.includes('--chat')) {
            return { ok: false, error: 'Missing <chat-id>' }
          }
          const ids: string[] = []
          for (let i = 0; i < args.length; i += 1) {
            if (args[i] === '--chat' && args[i + 1]) {
              ids.push(args[i + 1])
              closedSet.add(args[i + 1])
            }
          }
          return { ok: true, result: { chats: ids.map((id) => ({ id, status: 'closed' })) } }
        }
        if (args[0] === 'bot' && args[1] === 'chats') {
          const includeClosed = args.includes('--all')
          return {
            ok: true,
            result: {
              chats: initialChats
                .map((c) => ({ ...c, closed: closedSet.has(c.id) }))
                .filter((c) => includeClosed || !c.closed)
            }
          }
        }
        return { ok: true, result: { items: [] } }
      },
      async ({ hasRpc, request }) => {
        const snap = await request<{ bots: FleetBotNode[] }>('fleet.connect', { visible: true })
        const alpha = snap.bots.find((b) => b.name === 'Alpha Ops')!

        assert.equal(hasRpc('fleet.closeBotChats'), true, 'worker.ts must register fleet.closeBotChats')

        const before = await request<ExtendedBotChatsResponse>('fleet.botChats', { botId: alpha.id })
        assert.equal(before.ok, true)
        assert.equal(before.canCloseChats, true)
        assert.equal(before.openTotal, 3)

        // Close idle chat
        const res1 = await request<FleetCloseBotChatsResponse>('fleet.closeBotChats', {
          botId: alpha.id,
          chatIds: ['c-idle-1']
        })
        assert.equal(res1.ok, true)
        assert.deepEqual(res1.closedIds, ['c-idle-1'])
        assert.deepEqual(res1.refused, [])
        assert.equal(res1.chats?.ok, true)
        assert.equal(res1.chats?.openTotal, 2)
        assert.equal(res1.chats?.openChats.some((c) => c.id === 'c-idle-1'), false)

        // Close unread non-home chat
        const res2 = await request<FleetCloseBotChatsResponse>('fleet.closeBotChats', {
          botId: alpha.id,
          chatIds: ['c-unread-1']
        })
        assert.equal(res2.ok, true)
        assert.deepEqual(res2.closedIds, ['c-unread-1'])
        assert.deepEqual(res2.refused, [])
        assert.equal(res2.chats?.ok, true)
        assert.equal(res2.chats?.openTotal, 1)
        assert.deepEqual(
          res2.chats?.openChats.map((c) => c.id),
          ['c-home']
        )
      }
    )
  })

  it('4A.2 fleet.closeBotChats returns ok:true with closedIds/refused and chats:undefined when close succeeds but post-close refresh fails', async () => {
    const nowRef = { value: 1_741_350_000_000 }
    await withFleetEngine(
      ['Beta Ops'],
      nowRef,
      async (args) => {
        if (args[0] === 'worktree') return { ok: true, result: { worktrees: [] } }
        if (args[0] === 'orchestration') return { ok: true, result: { workers: [], messages: [] } }
        if (args[0] === 'bot' && args[1] === 'chats' && args[2] === 'close') {
          if (!args.includes('--chat')) return { ok: false, error: 'Missing <chat-id>' }
          return {
            ok: true,
            result: {
              chats: [
                { id: 'c-idle-ok', status: 'closed' },
                { id: 'c-busy-refused', status: 'refused', reason: 'chat has an open item' }
              ]
            }
          }
        }
        if (args[0] === 'bot' && args[1] === 'chats') {
          throw new Error('Simulated timeout during post-close getBotChats refresh')
        }
        return { ok: true, result: { items: [] } }
      },
      async ({ request }) => {
        const snap = await request<{ bots: FleetBotNode[] }>('fleet.connect', { visible: true })
        const beta = snap.bots.find((b) => b.name === 'Beta Ops')!

        const res = await request<FleetCloseBotChatsResponse>('fleet.closeBotChats', {
          botId: beta.id,
          chatIds: ['c-idle-ok', 'c-busy-refused']
        })

        assert.equal(res.ok, true, 'Close success MUST NOT be masked as failure when refresh fails')
        assert.deepEqual(res.closedIds, ['c-idle-ok'])
        assert.equal(res.refused.length, 1)
        assert.equal(res.refused[0].id, 'c-busy-refused')
        assert.equal(res.refused[0].reason, 'chat has an open item')
        assert.equal(res.chats, undefined, 'Failed post-close refresh must yield chats: undefined')
      }
    )
  })

  it('4A.3 fleet.closeBotChats (Red Line #2): per-Bot concurrency mutex prevents concurrent double-click resend via deterministic deferred Promise and releases lock after completion', async () => {
    const nowRef = { value: 1_741_400_000_000 }
    const firstCloseStarted = createDeferred<void>()
    const firstCloseGate = createDeferred<unknown>()
    let closeCallsCount = 0
    let inFlightCloseCount = 0
    let peakInFlightCloseCount = 0
    const closedTargetsLog: string[][] = []

    await withFleetEngine(
      ['Gamma Ops'],
      nowRef,
      async (args) => {
        if (args[0] === 'worktree') return { ok: true, result: { worktrees: [] } }
        if (args[0] === 'orchestration') return { ok: true, result: { workers: [], messages: [] } }
        if (args[0] === 'bot' && args[1] === 'chats' && args[2] === 'close') {
          if (!args.includes('--chat')) return { ok: false, error: 'Missing <chat-id>' }
          const ids: string[] = []
          for (let i = 0; i < args.length; i += 1) {
            if (args[i] === '--chat' && args[i + 1]) ids.push(args[i + 1])
          }
          closeCallsCount += 1
          closedTargetsLog.push(ids)
          inFlightCloseCount += 1
          if (inFlightCloseCount > peakInFlightCloseCount) {
            peakInFlightCloseCount = inFlightCloseCount
          }
          try {
            if (closeCallsCount === 1) {
              firstCloseStarted.resolve()
              return await firstCloseGate.promise
            }
            return { ok: true, result: { chats: ids.map((id) => ({ id, status: 'closed' })) } }
          } finally {
            inFlightCloseCount -= 1
          }
        }
        if (args[0] === 'bot' && args[1] === 'chats') {
          return { ok: true, result: { chats: [] } }
        }
        return { ok: true, result: { items: [] } }
      },
      async ({ hasRpc, request }) => {
        const snap = await request<{ bots: FleetBotNode[] }>('fleet.connect', { visible: true })
        const gamma = snap.bots.find((b) => b.name === 'Gamma Ops')!

        assert.equal(hasRpc('fleet.closeBotChats'), true, 'worker.ts must register fleet.closeBotChats')

        // Fire two concurrent close requests for the same Bot (simulating rapid double-click)
        const p1 = request<FleetCloseBotChatsResponse>('fleet.closeBotChats', {
          botId: gamma.id,
          chatIds: ['c-double-click-1']
        })
        await Promise.race([
          firstCloseStarted.promise,
          p1.then((early) => {
            throw new Error(`fleet.closeBotChats resolved before close CLI started: ${JSON.stringify(early)}`)
          })
        ])

        const p2 = request<FleetCloseBotChatsResponse>('fleet.closeBotChats', {
          botId: gamma.id,
          chatIds: ['c-double-click-1']
        })
        await flushMicrotasks()

        // While p1 is still in-flight, underlying CLI MUST NOT have received a 2nd concurrent call
        assert.equal(
          closeCallsCount,
          1,
          'Red Line #2: second concurrent close on same Bot must NEVER invoke CLI concurrently'
        )
        assert.equal(peakInFlightCloseCount, 1)

        // Complete first close
        firstCloseGate.resolve({
          ok: true,
          result: { chats: [{ id: 'c-double-click-1', status: 'closed' }] }
        })
        const [r1, r2] = await Promise.all([p1, p2])

        assert.equal(r1.ok, true)
        assert.deepEqual(r1.closedIds, ['c-double-click-1'])
        assert.equal(peakInFlightCloseCount, 1, 'Peak concurrent close CLI calls per Bot must stay 1')
        assert.equal(
          closedTargetsLog.filter((ids) => ids.includes('c-double-click-1')).length,
          1,
          'Double-clicked chat ID must NOT be resent to CLI a second time'
        )
        assert.equal(r2.ok, false, 'Concurrent duplicate close on same Bot must be rejected/guarded by mutex')

        // Lock MUST be released after p1 settles: a subsequent close succeeds normally
        const r3 = await request<FleetCloseBotChatsResponse>('fleet.closeBotChats', {
          botId: gamma.id,
          chatIds: ['c-next-after-unlock']
        })
        assert.equal(r3.ok, true)
        assert.deepEqual(r3.closedIds, ['c-next-after-unlock'])
      }
    )
  })

  it('4A.4 fleet.botChats (Red Line #3): degrades cleanly on legacy Orca (Unknown command), loads full list, and returns canCloseChats:false', async () => {
    const nowRef = { value: 1_741_450_000_000 }
    await withFleetEngine(
      ['Delta Legacy'],
      nowRef,
      async (args) => {
        if (args[0] === 'worktree') return { ok: true, result: { worktrees: [] } }
        if (args[0] === 'orchestration') return { ok: true, result: { workers: [], messages: [] } }
        if (args[0] === 'bot' && args[1] === 'chats' && args[2] === 'close') {
          return { ok: false, error: 'Unknown command: close' }
        }
        if (args[0] === 'bot' && args[1] === 'chats') {
          return {
            ok: true,
            result: {
              chats: [
                { id: 'c-leg-home', title: '主對話', home: true, closed: false, lastActivityAt: nowRef.value - 5_000 },
                { id: 'c-leg-side', title: '一般視窗', home: false, closed: false, lastActivityAt: nowRef.value - 10_000 }
              ]
            }
          }
        }
        return { ok: true, result: { items: [] } }
      },
      async ({ request }) => {
        const snap = await request<{ bots: FleetBotNode[] }>('fleet.connect', { visible: true })
        const delta = snap.bots.find((b) => b.name === 'Delta Legacy')!

        const res = await request<ExtendedBotChatsResponse>('fleet.botChats', { botId: delta.id })
        assert.equal(res.ok, true)
        assert.equal(res.openChats.length, 2)
        assert.equal(res.canCloseChats, false, 'Red Line #3: legacy Orca must report canCloseChats: false')
      }
    )
  })
})

// ============================================================================
// 5. DOM / CSS / i18n Red-Line Contracts
// ============================================================================

describe('5. Panel DOM, CSS z-index/backdrop-filter & 11-locale i18n red-line contracts', () => {
  it('5A.1 card-detail.ts: splits .bf-chat-row (0 nested <button>), renders .bf-chat-close-btn, >=2 idle cleanup toolbar, inline confirm (cancel focus + Esc), .bf-detail-feedback + Q1=A undo, and canCloseChats degradation', async () => {
    const cardDetailSrc = fs.readFileSync(path.join(SRC_DIR, 'panel/card-detail.ts'), 'utf8')
    assert.equal(/\b(?:window\.)?confirm\s*\(/.test(cardDetailSrc), false, 'Must NEVER use modal window.confirm()')
    assert.ok(cardDetailSrc.includes('bf-chat-close-btn'), 'card-detail.ts must render .bf-chat-close-btn')
    assert.ok(cardDetailSrc.includes('bf-detail-feedback'), 'card-detail.ts must render .bf-detail-feedback')
    assert.ok(cardDetailSrc.includes('canCloseChats'), 'card-detail.ts must respect canCloseChats degradation')

    const g = globalThis as Record<string, unknown>
    const prev = {
      doc: g.document,
      win: g.window,
      raf: g.requestAnimationFrame,
      craf: g.cancelAnimationFrame,
      el: g.HTMLElement,
      active: g.__fakeActiveElement
    }
    g.HTMLElement = FakeElement
    g.requestAnimationFrame = (cb: () => void) => {
      cb()
      return 1
    }
    g.cancelAnimationFrame = () => {}
    g.window = { getSelection: () => ({ toString: () => '' }) }
    g.document = {
      createElement: (t: string) => new FakeElement(t),
      createElementNS: (_ns: string, t: string) => new FakeElement(t),
      createDocumentFragment: () => new FakeElement('#FRAGMENT'),
      createTextNode: (txt: string) => Object.assign(new FakeElement('#TEXT'), { textContent: txt }),
      get activeElement() {
        return g.__fakeActiveElement ?? null
      }
    }

    const mountChats = async (
      chatsResp: ExtendedBotChatsResponse,
      hooks?: {
        onCloseBotChats?: (
          botId: string,
          chatIds: string[],
          includeClosed?: boolean
        ) => Promise<FleetCloseBotChatsResponse>
        onFocusBotChat?: (
          botId: string,
          chatId: string,
          options?: { focus?: boolean }
        ) => Promise<FocusResult>
      }
    ) => {
      const bot = makeBot()
      const host = new FakeElement('div')
      const origin = new FakeElement('div')
      const callbacks = {
        getViewportSize: () => ({ width: 360, height: 540 }),
        getShellRect: () => ({ left: 0, top: 0, width: 360, height: 540, right: 360, bottom: 540 }) as DOMRect,
        getLocaleAndMsg: () => ({ locale: 'zh-TW' as const, msg: getMessages('zh-TW') }),
        getBotById: (id: string) => (id === bot.id ? bot : undefined),
        getGroupById: () => ({ id: 'grp-project', name: '專案維護', order: 1, isCustom: false }),
        getSquadGraph: () => buildSquadGraph([bot]),
        fetchBotDetail: async () => makeDetail(),
        fetchBotChats: async () => chatsResp,
        onCloseBotChats: hooks?.onCloseBotChats,
        onFocusBotChat: hooks?.onFocusBotChat,
        populateAvatarSlot: () => {},
        onFocusBot: () => {},
        onFocusWorker: () => {},
        onFocusNeedsYou: () => {},
        onFocusPeerCollab: () => {},
        onOpenSquadView: () => {},
        findOriginCardElement: () => origin as unknown as HTMLElement,
        prefersReducedMotion: () => true
      } as unknown as CardDetailCallbacks

      const ctrl = new CardDetailController(host as unknown as HTMLElement, callbacks)
      ctrl.open(bot, origin as unknown as HTMLElement)
      await new Promise((r) => setTimeout(r, 20))
      return { bot, host, ctrl }
    }

    try {
      const closeCalls: Array<{ botId: string; chatIds: string[] }> = []
      const focusCalls: Array<{ botId: string; chatId: string; options?: { focus?: boolean } }> = []

      const richChats: ExtendedBotChatsResponse = {
        ok: true,
        botId: 'bot-close-ops',
        canCloseChats: true,
        openTotal: 6,
        closedTotal: 0,
        fetchedAt: 1_741_500_000_000,
        closedChats: [],
        openChats: [
          {
            id: 'c-working', title: '資料遷移中', summary: '執行中', isFallbackTitle: false,
            state: 'working', home: false, homeOf: null, closed: false, source: 'side', lastActivityAt: 1_741_499_900_000
          },
          {
            id: 'c-unread', title: '未讀審計', summary: '剛完成', isFallbackTitle: false,
            state: 'unread', home: false, homeOf: null, closed: false, source: 'side', lastActivityAt: 1_741_499_800_000
          },
          {
            id: 'c-home', title: '主對話', summary: '待命中', isFallbackTitle: true,
            state: 'idle', home: true, homeOf: 'Close Ops', closed: false, source: 'home', lastActivityAt: 1_741_499_700_000
          },
          {
            id: 'c-home-of', title: '他機主視窗', summary: '受保護', isFallbackTitle: false,
            state: 'idle', home: false, homeOf: 'other-bot', closed: false, source: 'side', lastActivityAt: 1_741_499_600_000
          },
          {
            id: 'c-idle-1', title: '閒置視窗甲', summary: '舊任務甲', isFallbackTitle: false,
            state: 'idle', home: false, homeOf: null, closed: false, source: 'side', lastActivityAt: 1_741_499_500_000
          },
          {
            id: 'c-idle-2', title: '閒置視窗乙', summary: '舊任務乙', isFallbackTitle: false,
            state: 'idle', home: false, homeOf: null, closed: false, source: 'side', lastActivityAt: 1_741_499_400_000
          }
        ]
      }

      const caseA = await mountChats(richChats, {
        onCloseBotChats: async (botId, chatIds) => {
          closeCalls.push({ botId, chatIds: [...chatIds] })
          const closedSet = new Set(chatIds)
          const remaining = richChats.openChats.filter((c) => !closedSet.has(c.id))
          return {
            ok: true,
            botId,
            closedIds: [...chatIds],
            refused: [],
            chats: {
              ...richChats,
              openChats: remaining,
              openTotal: remaining.length
            }
          }
        },
        onFocusBotChat: async (botId, chatId, options) => {
          focusCalls.push({ botId, chatId, options })
          return { ok: true, method: 'bot.chats.open' }
        }
      })

      // 1. Structural: .bf-chat-row is NOT a <button>, zero nested <button> inside <button>
      const rows = caseA.host.querySelectorAll('.bf-chat-row')
      assert.equal(rows.length, 6)
      for (const row of rows) {
        assert.notEqual(row.tagName, 'BUTTON', '.bf-chat-row must be a container, not a <button>')
      }
      const allButtons = caseA.host.walk((n) => n.tagName === 'BUTTON')
      const nestedButtons = allButtons.filter(
        (btn) => btn.walk((child) => child !== btn && child.tagName === 'BUTTON').length > 0
      )
      assert.equal(nestedButtons.length, 0, 'Forbidden nested <button> inside <button>')

      // 2. Close button appears ONLY on closable rows (unread + 2 pure idle = 3), never on working/home/homeOf
      const closeBtns = caseA.host.querySelectorAll('.bf-chat-close-btn')
      assert.equal(closeBtns.length, 3, 'Expected .bf-chat-close-btn only on unread and non-home idle rows')

      // 3. Batch cleanup toolbar visible when pure idle >= 2 -> inline confirm bar -> cancel focus + Esc cancels confirm bar first
      const cleanupBtn = caseA.host.querySelector('.bf-chat-cleanup-btn')
      assert.ok(cleanupBtn, 'Expected batch cleanup button when pure idle count >= 2')
      cleanupBtn.dispatch('click')

      const confirmBar = caseA.host.querySelector('.bf-chat-confirm-bar')
      assert.ok(confirmBar, 'Clicking cleanup button must show inline confirm bar')
      const cancelBtn = caseA.host.querySelector('.bf-chat-confirm-cancel')
      assert.ok(cancelBtn, 'Inline confirm bar must provide cancel button')
      assert.equal(g.__fakeActiveElement, cancelBtn, 'Inline confirm bar must focus cancel button by default')

      // Esc collapses confirm bar first without closing detail card
      caseA.ctrl.handleKeyDown({
        key: 'Escape',
        preventDefault() {},
        stopPropagation() {}
      } as unknown as KeyboardEvent)
      assert.equal(caseA.ctrl.isOpen(), true, 'First Escape must keep detail card open')
      assert.equal(
        caseA.host.querySelector('.bf-chat-confirm-bar'),
        null,
        'First Escape must dismiss inline confirm bar'
      )

      // 4. Single-row close -> .bf-detail-feedback + Q1=A lightweight undo calls focus:false
      closeBtns[closeBtns.length - 1].dispatch('click')
      await new Promise((r) => setTimeout(r, 20))
      assert.equal(closeCalls.length, 1)
      const feedbackEl = caseA.host.querySelector('.bf-detail-feedback')
      assert.ok(feedbackEl, 'Closing a chat must show card-bottom .bf-detail-feedback')
      const undoBtn = caseA.host.querySelector('.bf-detail-feedback-undo')
      assert.ok(undoBtn, 'Q1=A: feedback bar must include lightweight undo/reopen button')
      undoBtn.dispatch('click')
      await new Promise((r) => setTimeout(r, 15))
      assert.equal(focusCalls.length, 1)
      assert.deepEqual(focusCalls[0].options, { focus: false })

      caseA.ctrl.close()

      // 5. Batch cleanup toolbar MUST stay hidden when pure idle < 2 (1 idle + 1 unread + 1 home)
      const oneIdleChats: ExtendedBotChatsResponse = {
        ...richChats,
        openChats: richChats.openChats.filter((c) => c.id !== 'c-idle-2'),
        openTotal: 5
      }
      const caseB = await mountChats(oneIdleChats)
      assert.equal(
        caseB.host.querySelector('.bf-chat-cleanup-btn'),
        null,
        'Batch cleanup toolbar must NOT show when pure non-home idle count < 2'
      )
      caseB.ctrl.close()

      // 6. Legacy Orca degradation (canCloseChats: false): hides all close buttons & cleanup toolbar
      const legacyChats: ExtendedBotChatsResponse = {
        ...richChats,
        canCloseChats: false
      }
      const caseC = await mountChats(legacyChats)
      assert.equal(caseC.host.querySelectorAll('.bf-chat-row').length, 6)
      assert.equal(caseC.host.querySelectorAll('.bf-chat-close-btn').length, 0)
      assert.equal(caseC.host.querySelector('.bf-chat-cleanup-btn'), null)
      caseC.ctrl.close()
    } finally {
      g.document = prev.doc
      g.window = prev.win
      g.requestAnimationFrame = prev.raf
      g.cancelAnimationFrame = prev.craf
      g.HTMLElement = prev.el
      g.__fakeActiveElement = prev.active
    }
  })

  it('5B.1 styles.css: enforces .bf-toast z-index > .bf-detail-host (60), defines close/confirm/feedback rules, and adds 0 new backdrop-filter layers', () => {
    const cssRaw = fs.readFileSync(path.join(SRC_DIR, 'panel/styles.css'), 'utf8')
    const css = cssRaw.replace(/\/\*[\s\S]*?\*\//g, '')

    const findRuleZIndex = (exactSelector: string): number | null => {
      for (const block of css.split('}')) {
        const idx = block.lastIndexOf('{')
        if (idx < 0) continue
        const selector = block.slice(0, idx).trim()
        const body = block.slice(idx + 1)
        const selectors = selector.split(',').map((s) => s.trim())
        if (!selectors.includes(exactSelector)) continue
        const match = body.match(/z-index\s*:\s*(\d+)/)
        if (match) return Number(match[1])
      }
      return null
    }

    const detailHostZ = findRuleZIndex('.bf-detail-host')
    const toastZ = findRuleZIndex('.bf-toast')
    assert.equal(detailHostZ, 60, 'Expected .bf-detail-host baseline z-index to remain 60')
    assert.ok(
      toastZ !== null && toastZ > detailHostZ,
      `Expected .bf-toast z-index (${String(toastZ)}) to be strictly greater than .bf-detail-host (${detailHostZ})`
    )

    // Required new selectors for close button, inline confirm bar, and card-bottom feedback
    assert.ok(/\.bf-chat-close-btn\b/.test(css), 'styles.css must style .bf-chat-close-btn')
    assert.ok(/\.bf-detail-feedback\b/.test(css), 'styles.css must style .bf-detail-feedback')
    assert.ok(/\.bf-chat-confirm-bar\b/.test(css), 'styles.css must style .bf-chat-confirm-bar')

    // Zero new backdrop-filter / -webkit-backdrop-filter on close/confirm/feedback/cleanup rules
    const NEW_CLOSE_UI_RE = /\.bf-(?:chat-close-btn|detail-feedback|chat-confirm|chat-cleanup)\b/
    const ALLOWED_BLUR = [
      '.bf-detail-scrim',
      '.bf-topbar',
      '.bf-hub',
      '.bf-hub-refract',
      '.bf-detail-face--back',
      '.bf-search-overlay',
      '.bf-popover',
      '.bf-theme-menu',
      '.bf-receipt-tray'
    ]

    let standardActive = 0
    let totalActive = 0
    const forbiddenNewBlur: string[] = []

    for (const block of css.split('}')) {
      const idx = block.lastIndexOf('{')
      if (idx < 0) continue
      const selector = block.slice(0, idx).trim()
      const body = block.slice(idx + 1)
      if (!selector) continue

      for (const m of body.matchAll(/(?:^|[;\s])(-webkit-)?backdrop-filter\s*:\s*([^;!}]+)/gi)) {
        if (m[2].trim().toLowerCase() === 'none') continue
        totalActive += 1
        if (!m[1]) standardActive += 1
        if (NEW_CLOSE_UI_RE.test(selector) || !ALLOWED_BLUR.some((tok) => selector.includes(tok))) {
          forbiddenNewBlur.push(`${selector} -> ${m[0].trim()}`)
        }
      }
    }

    assert.equal(
      forbiddenNewBlur.length,
      0,
      `0 new backdrop-filter layers allowed on close/confirm/feedback UI: ${forbiddenNewBlur.join('; ')}`
    )
    assert.ok(standardActive <= 8, `Standard active backdrop-filter ${standardActive} exceeded baseline 8`)
    assert.ok(totalActive <= 14, `Total active (-webkit-)?backdrop-filter ${totalActive} exceeded baseline 14`)
  })

  it('5C.1 i18n.ts: all 11 locales provide complete, non-empty, distinct copy for close, batch clean idle, inline confirm/cancel, partial summary, Q1=A undo & Q2=A refusal categories', () => {
    assert.equal(SUPPORTED_LOCALES.length, 11)

    const stringKeys = [
      'detailChatsCleanIdleConfirmAction',
      'detailChatsCleanIdleCancelAction',
      'detailChatsCloseUndo',
      'detailChatsCloseFailed',
      'detailChatsRefusalActive',
      'detailChatsRefusalOpenWork',
      'detailChatsRefusalViewing',
      'detailChatsRefusalExternalOrGroup',
      'detailChatsRefusalOther'
    ] as const

    const fnKeys: ReadonlyArray<{
      key: string
      args: unknown[]
      expectSubstrings: string[]
    }> = [
      { key: 'detailChatsCloseAriaLabel', args: ['對帳視窗'], expectSubstrings: ['對帳視窗'] },
      { key: 'detailChatsCleanIdle', args: [7], expectSubstrings: ['7'] },
      { key: 'detailChatsCleanIdleConfirmTitle', args: [7], expectSubstrings: ['7'] },
      { key: 'detailChatsClosedSingle', args: ['對帳視窗'], expectSubstrings: ['對帳視窗'] },
      { key: 'detailChatsClosedBatch', args: [7], expectSubstrings: ['7'] },
      { key: 'detailChatsClosedPartial', args: [5, 2], expectSubstrings: ['5', '2'] },
      { key: 'detailChatsCloseAllRefused', args: [3], expectSubstrings: ['3'] }
    ]

    for (const locale of SUPPORTED_LOCALES) {
      const bundle = MESSAGES[locale] as unknown as Record<string, unknown>

      for (const key of stringKeys) {
        const val = bundle[key]
        assert.equal(typeof val, 'string', `Missing string key ${locale}.${key}`)
        assert.ok((val as string).trim().length > 0, `Empty string key ${locale}.${key}`)
      }

      for (const spec of fnKeys) {
        const fn = bundle[spec.key]
        assert.equal(typeof fn, 'function', `Missing formatter function ${locale}.${spec.key}`)
        const rendered = (fn as (...a: unknown[]) => string)(...spec.args)
        assert.equal(typeof rendered, 'string', `Non-string output from ${locale}.${spec.key}`)
        assert.ok(rendered.trim().length > 0, `Empty output from ${locale}.${spec.key}`)
        for (const sub of spec.expectSubstrings) {
          assert.ok(
            rendered.includes(sub),
            `${locale}.${spec.key}(${spec.args.join(', ')}) must include "${sub}", got "${rendered}"`
          )
        }
      }

      // Confirm and cancel labels must be distinct
      assert.notEqual(
        bundle.detailChatsCleanIdleConfirmAction,
        bundle.detailChatsCleanIdleCancelAction,
        `${locale}: confirm and cancel labels must be distinct`
      )

      // All 5 Q2=A refusal copy labels must be pairwise distinct
      const refusalLabels = [
        bundle.detailChatsRefusalActive,
        bundle.detailChatsRefusalOpenWork,
        bundle.detailChatsRefusalViewing,
        bundle.detailChatsRefusalExternalOrGroup,
        bundle.detailChatsRefusalOther
      ] as string[]
      assert.equal(
        new Set(refusalLabels).size,
        5,
        `${locale}: all 5 refusal category labels must be distinct`
      )
    }
  })
})
