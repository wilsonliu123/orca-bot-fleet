import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { describe, it } from 'node:test'
import type { OrcaWorkerApi, PluginEventName, PluginEvents } from 'orca/worker'
import { CardDetailController } from './panel/card-detail.ts'
import { getMessages } from './panel/i18n.ts'
import { buildSquadGraph } from './panel/squad-stage.ts'
import type { FleetBotDetail, FleetBotNode } from './protocol.ts'
import { FleetEngine } from './worker.ts'

const SRC_DIR = path.dirname(new URL(import.meta.url).pathname)

/** Direct loader for `src/bot-chats.ts` (no try-catch: missing module/exports fail loudly). */
const loadBotChats = () => import('./bot-chats.ts')

interface RawChatInput {
  id: string
  title: string | null
  home: boolean
  closed: boolean
  lastActivityAt: number
  lastAsked?: string | null
  lastSaid?: string | null
}

// ============================================================================
// Lightweight Worker & DOM Harnesses
// ============================================================================

async function withFleetEngine(
  botNames: string[],
  nowRef: { value: number },
  cliExecFn: (args: readonly string[]) => Promise<unknown>,
  run: (ctx: {
    engine: FleetEngine
    hasRpc: (name: string) => boolean
    emit: <K extends PluginEventName>(ev: K, payload: PluginEvents[K]) => void
    request: <T = unknown>(name: string, input: unknown) => Promise<T>
  }) => Promise<void>
) {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'orca-fleet-bc-')))
  const workspaces = botNames.map((name) => {
    const slug = name.toLowerCase().replace(/[^a-z0-9]+/g, '-')
    const dir = path.join(root, slug)
    fs.mkdirSync(dir, { recursive: true })
    fs.writeFileSync(path.join(dir, 'bot.json'), JSON.stringify({ name, agent: 'antigravity' }))
    return {
      id: `folder:${slug}`, kind: 'folder', name, path: dir, branch: null, hostId: 'local',
      status: { state: 'inactive', unread: false, terminalCount: 0, lastActivityAt: nowRef.value - 20_000 }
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
    events: { on: (ev: string, fn: (p: unknown) => void) => { events.set(ev, [...(events.get(ev) ?? []), fn]); return noop } },
    panels: { handle: (n: string, fn: (i: unknown, c: unknown) => unknown) => { rpcs.set(n, fn); return noop }, post() {} },
    storage: {
      get: async (k: string) => (storage.get(k) ?? null) as never,
      set: async (k: string, v: unknown) => { storage.set(k, v) },
      delete: async (k: string) => { storage.delete(k) },
      keys: async () => [...storage.keys()],
      onDidChange: () => noop
    },
    settings: { get: async () => ({}), set: async () => {}, onDidChange: () => noop },
    secrets: { get: async () => null, set: async () => {}, delete: async () => {} },
    host: {
      has: (m: string) => ['workspace.list', 'workspace.open', 'agents.list', 'terminal.focus'].includes(m),
      call: async (m: string) =>
        m === 'workspace.list' ? { workspaces, truncated: false, statusTruncated: false }
          : m === 'agents.list' ? { agents: [] }
            : m === 'workspace.open' ? { opened: true } : {}
    }
  } as unknown as OrcaWorkerApi

  const engine = new FleetEngine(orca, {
    botsRoot: root, enableWatchers: false, now: () => nowRef.value,
    patchDebounceMs: 5, reconcileIntervalMs: 60_000, cliExecFn: (args) => cliExecFn(args)
  })
  try {
    await engine.start()
    await run({
      engine,
      hasRpc: (n) => rpcs.has(n),
      emit: (ev, payload) => { for (const fn of events.get(ev) ?? []) fn(payload) },
      request: async <T = unknown>(name: string, input: unknown): Promise<T> => {
        const fn = rpcs.get(name)
        assert.ok(fn, `Missing RPC handler ${name}`)
        return (await fn(input, {
          panel: { id: 'panel-accept-1', surface: 'panel', contributionId: 'fleet' },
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
  textContent = ''; type = ''; title = ''; value = ''; placeholder = ''
  disabled = false; hidden = false; open = false
  tabIndex = -1; scrollTop = 0; offsetWidth = 304
  offsetParent: FakeElement | null = null
  rect = { left: 24, top: 112, width: 88, height: 114, right: 112, bottom: 226 }

  constructor(tag: string) { this.tagName = tag.toUpperCase(); this.offsetParent = this }
  classList = {
    add: (...t: string[]) => { for (const x of t) if (x) this.classes.add(x) },
    remove: (...t: string[]) => { for (const x of t) this.classes.delete(x) },
    contains: (t: string) => this.classes.has(t),
    toggle: (t: string, f?: boolean) => { const on = f ?? !this.classes.has(t); on ? this.classes.add(t) : this.classes.delete(t); return on }
  }
  get className() { return [...this.classes].join(' ') }
  set className(v: string) { this.classes = new Set(v.split(/\s+/).filter(Boolean)) }
  get isConnected() { return true }
  setAttribute(k: string, v: string) { this.attrs.set(k, v) }
  getAttribute(k: string) { return this.attrs.get(k) ?? null }
  removeAttribute(k: string) { this.attrs.delete(k) }
  appendChild(child: FakeElement) {
    if (child.tagName === '#FRAGMENT') {
      for (const c of child.children) { c.parent = this; this.children.push(c) }
      child.children = []
      return child
    }
    child.parent = this
    this.children.push(child)
    return child
  }
  replaceChildren(...nodes: FakeElement[]) { this.children = []; for (const n of nodes) this.appendChild(n) }
  remove() { if (this.parent) { this.parent.children = this.parent.children.filter((c) => c !== this); this.parent = null } }
  addEventListener(type: string, fn: (e: unknown) => void) { this.listeners.set(type, [...(this.listeners.get(type) ?? []), fn]) }
  removeEventListener(type: string, fn: (e: unknown) => void) { this.listeners.set(type, (this.listeners.get(type) ?? []).filter((f) => f !== fn)) }
  dispatchClick() { for (const fn of [...(this.listeners.get('click') ?? [])]) fn({ stopPropagation() {}, preventDefault() {}, target: this, currentTarget: this }) }
  getBoundingClientRect() { return this.rect }
  getClientRects() { return [this.rect] }
  focus() { (globalThis as Record<string, unknown>).__fakeActiveElement = this }
  contains(node: unknown): boolean { return node === this || this.children.some((c) => c.contains(node)) }
  walk(pred: (el: FakeElement) => boolean): FakeElement[] {
    const out: FakeElement[] = []
    const visit = (n: FakeElement) => { if (pred(n)) out.push(n); for (const c of n.children) visit(c) }
    visit(this)
    return out
  }
  getFullText(): string { return this.walk((n) => Boolean(n.textContent)).map((n) => n.textContent).join(' ') }
  querySelector(sel: string) { return this.querySelectorAll(sel)[0] ?? null }
  querySelectorAll(sel: string): FakeElement[] {
    const cls = sel.match(/^\.([a-zA-Z0-9_-]+)$/)?.[1]
    const attr = sel.match(/^\[([a-zA-Z0-9_-]+)="([^"]+)"\]$/)
    return this.walk((c) => c !== this && (cls ? c.classes.has(cls) : attr ? c.getAttribute(attr[1]) === attr[2] : sel.includes('button') && c.tagName === 'BUTTON'))
  }
}

function makeBot(overrides: Partial<FleetBotNode> = {}): FleetBotNode {
  return {
    id: 'bot-ledger-ops', dirName: 'ledger-ops', name: 'Ledger Ops', agent: 'codex',
    workspaceListId: 'folder:ledger-ops', path: '/tmp/bots/ledger-ops', avatarKey: null, avatarColor: '#0284c7',
    groupId: 'grp-project', groupLocked: false, state: 'idle', unread: false,
    needsYouCount: 0, needsYouItems: [], waitingCount: 0, plannedCount: 0, inProgressCount: 0,
    waitingLabel: null, peerEdges: [], runningWorkerCount: 0, workers: [],
    lastActivityAt: 1_735_000_120_000, justFinishedAt: null, specialty: 'Payment reconciliation specialist',
    ...overrides
  }
}

function makeDetail(overrides: Partial<FleetBotDetail> = {}): FleetBotDetail {
  return {
    ok: true, botId: 'bot-ledger-ops', name: 'Ledger Ops', roleSummary: 'Payment reconciliation specialist',
    state: 'idle', waitingLabel: null, inProgressItems: [], waitingItems: [], needsYouItems: [],
    plannedItems: [], peerEdges: [], generatedAt: 1_735_000_125_000,
    ...overrides
  }
}

function extractMethodBody(source: string, signature: string): string {
  const start = source.indexOf(signature)
  assert.ok(start >= 0, `Expected method signature: ${signature}`)
  const braceStart = source.indexOf('{', start)
  let depth = 0
  for (let i = braceStart; i < source.length; i += 1) {
    if (source[i] === '{') depth += 1
    else if (source[i] === '}' && --depth === 0) return source.slice(start, i + 1)
  }
  throw new Error(`Unclosed method body: ${signature}`)
}

// ============================================================================
// 3A. Pure Logic Module (`src/bot-chats.ts` — 5 public functions)
// ============================================================================

describe('3A.1 extractOrcaChatIdFromPaneKey', () => {
  it('extracts Orca Chat UUID from structured-agent-session paneKeys with or without subId', async () => {
    const { extractOrcaChatIdFromPaneKey } = await loadBotChats()
    assert.equal(extractOrcaChatIdFromPaneKey('structured-agent-session-a1b2c3d4-e5f6-4789-abcd-1234567890ef:pane-7'), 'a1b2c3d4-e5f6-4789-abcd-1234567890ef')
    assert.equal(extractOrcaChatIdFromPaneKey('structured-agent-session-f0e1d2c3-b4a5-4678-9abc-fedcba987654'), 'f0e1d2c3-b4a5-4678-9abc-fedcba987654')
    assert.equal(extractOrcaChatIdFromPaneKey('structured-agent-session-9c8b7a6d-5e4f-4321-8765-abcdef123456:sub:extra'), '9c8b7a6d-5e4f-4321-8765-abcdef123456')
  })

  it('rejects nullish/blank inputs, invalid prefixes, bare UUIDs, and raw model session IDs', async () => {
    const { extractOrcaChatIdFromPaneKey } = await loadBotChats()
    for (const raw of [
      null, undefined, '', '   ',
      'terminal-a1b2c3d4-e5f6-4789-abcd-1234567890ef',
      'orca_session_id:a1b2c3d4-e5f6-4789-abcd-1234567890ef',
      'chat:a1b2c3d4-e5f6-4789-abcd-1234567890ef',
      'a1b2c3d4-e5f6-4789-abcd-1234567890ef',
      'ses_01JXYZ9876', 'thread_abc123',
      'structured-agent-session-not-a-uuid', 'structured-agent-session-', 'structured-agent-session-:sub'
    ]) {
      assert.equal(extractOrcaChatIdFromPaneKey(raw), null, `Expected null for ${String(raw)}`)
    }
  })
})

describe('3A.2 normalizeBotChatOpenTarget', () => {
  it('canonicalizes bare UUID, chat:, orca_session_id:, and padded/double chat:orca_session_id: inputs', async () => {
    const { normalizeBotChatOpenTarget } = await loadBotChats()
    assert.equal(normalizeBotChatOpenTarget('d4c3b2a1-6f5e-4879-bcda-fe0987654321'), 'chat:d4c3b2a1-6f5e-4879-bcda-fe0987654321')
    assert.equal(normalizeBotChatOpenTarget('chat:e5d4c3b2-7a6f-4980-cdef-112233445566'), 'chat:e5d4c3b2-7a6f-4980-cdef-112233445566')
    assert.equal(normalizeBotChatOpenTarget('orca_session_id:f6e5d4c3-8b7a-4091-def0-223344556677'), 'chat:f6e5d4c3-8b7a-4091-def0-223344556677')
    assert.equal(normalizeBotChatOpenTarget('chat:orca_session_id:12345678-9abc-4def-8123-456789abcdef'), 'chat:12345678-9abc-4def-8123-456789abcdef')
    assert.equal(normalizeBotChatOpenTarget('  chat:orca_session_id:87654321-cba9-4fed-9321-fedcba987654  '), 'chat:87654321-cba9-4fed-9321-fedcba987654')
  })
})

describe('3A.3 sanitizeBotChatTitleAndSummary', () => {
  const UUID_RE = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i

  it('preserves explicit title and independent summary with isFallbackTitle=false', async () => {
    const { sanitizeBotChatTitleAndSummary } = await loadBotChats()
    const res = sanitizeBotChatTitleAndSummary({
      title: '支付對帳異常排查',
      lastAsked: '請核對昨日結算批次的入帳差異',
      lastSaid: '已鎖定兩筆手續費差異並產出修補方案',
      home: false,
      source: 'side'
    })
    assert.equal(res.isFallbackTitle, false)
    assert.equal(res.title, '支付對帳異常排查')
    assert.ok(res.summary.length > 0 && res.summary !== res.title)
  })

  it('Red Line #3: strips envelope headers, payload JSON, UUIDs, chat_/item_/dispatch_ IDs, Markdown #/*, and collapses whitespace', async () => {
    const { sanitizeBotChatTitleAndSummary } = await loadBotChats()
    const res = sanitizeBotChatTitleAndSummary({
      title: '──── From: ORCA_SESSION_ID:D5051F1D-277D-4E8A-B2F2-62CD314BC342 (question) ──── Subject: 排查支付對帳異常\n[Payload: {"botRequest":{"from":"orca pluginer"}}]',
      lastAsked: null,
      lastSaid: '## **重點**   核對 a1b2c3d4-e5f6-4789-abcd-1234567890ef chat_9f8e7d item_412 dispatch_ctx_88\n\n已完成三筆比對',
      home: false,
      source: 'collab'
    })
    for (const text of [res.title, res.summary]) {
      assert.equal(text.includes('──── From:') || text.includes('[Payload:'), false)
      assert.equal(UUID_RE.test(text) || /\b(?:chat|item|dispatch)_[A-Za-z0-9_-]+\b/i.test(text), false)
      assert.equal(/[#*]/.test(text) || /[\r\n]|\s{2,}/.test(text), false)
    }
    assert.ok(res.title.includes('排查支付對帳異常'))
    assert.ok(res.summary.includes('重點') && res.summary.includes('已完成三筆比對'))
  })

  it('applies title fallback chain (lastAsked <=40 -> lastSaid <=40 -> source human default)', async () => {
    const { sanitizeBotChatTitleAndSummary } = await loadBotChats()
    const fromAsked = sanitizeBotChatTitleAndSummary({
      title: '  chat_9f8e7d D5051F1D-277D-4E8A-B2F2-62CD314BC342  ',
      lastAsked: '請幫忙逐一追蹤昨日跨境結算通道重試失敗造成的手續費入帳落差與重放補帳排程狀態確認清單',
      lastSaid: '已確認根因為重試逾時並補齊重放批次',
      home: false,
      source: 'side'
    })
    assert.equal(fromAsked.isFallbackTitle, true)
    assert.ok(Array.from(fromAsked.title).length > 0 && Array.from(fromAsked.title).length <= 40 && fromAsked.title.includes('跨境結算'))

    const fromSaid = sanitizeBotChatTitleAndSummary({
      title: null,
      lastAsked: 'item_412 dispatch_ctx_88',
      lastSaid: '已經完成整個資料庫連線池逾時參數與重試退避策略的壓測報告整理並輸出最終建議清單提供查閱',
      home: false,
      source: 'side'
    })
    assert.equal(fromSaid.isFallbackTitle, true)
    assert.ok(Array.from(fromSaid.title).length > 0 && Array.from(fromSaid.title).length <= 40 && fromSaid.title.includes('資料庫連線池'))

    const homeDef = sanitizeBotChatTitleAndSummary({ title: '', lastAsked: null, lastSaid: 'chat_deadbeef', home: true, source: 'home' })
    const collabDef = sanitizeBotChatTitleAndSummary({ title: null, lastAsked: 'dispatch_ctx_91', lastSaid: '', home: false, source: 'collab' })
    const sideDef = sanitizeBotChatTitleAndSummary({ title: undefined, lastAsked: 'D5051F1D-277D-4E8A-B2F2-62CD314BC342', lastSaid: 'item_889', home: false, source: 'side' })
    assert.deepEqual([homeDef.title, collabDef.title, sideDef.title], ['主對話', '跨 Bot 協作對話', '未命名對話'])
    assert.equal(homeDef.isFallbackTitle && collabDef.isFallbackTitle && sideDef.isFallbackTitle, true)
  })

  it('enforces anti-echo guard for lastAsked fallback and 10-char normalized prefix while preserving distinct summaries', async () => {
    const { sanitizeBotChatTitleAndSummary } = await loadBotChats()
    const withSaid = sanitizeBotChatTitleAndSummary({
      title: null,
      lastAsked: '查詢本月雲端費用異常增長項目',
      lastSaid: '已標出三組未釋放測試叢集與預計節省金額',
      home: false,
      source: 'side'
    })
    assert.equal(withSaid.isFallbackTitle, true)
    assert.equal(withSaid.summary, '已標出三組未釋放測試叢集與預計節省金額')

    const noSaid = sanitizeBotChatTitleAndSummary({
      title: '', lastAsked: '整理每週發布檢核待辦清單', lastSaid: null, home: false, source: 'side'
    })
    assert.equal(noSaid.isFallbackTitle, true)
    assert.equal(noSaid.summary, '')

    const samePrefix = sanitizeBotChatTitleAndSummary({
      title: '排查支付對帳異常原因與補救方案',
      lastAsked: '排查支付對帳異常原因與補救方案的完整時間軸紀錄',
      lastSaid: '排查支付對帳異常原因與補救方案已全部整理完畢',
      home: false,
      source: 'side'
    })
    assert.equal(samePrefix.summary, '')

    const distinct = sanitizeBotChatTitleAndSummary({
      title: '檢視訂單退款流程', lastAsked: null, lastSaid: '已補齊自動化回歸測資並完成邊界案例驗證', home: false, source: 'side'
    })
    assert.equal(distinct.summary, '已補齊自動化回歸測資並完成邊界案例驗證')
  })
})

describe('3A.4 buildBotChatItems', () => {
  it('splits open/closed, sorts by 6-tier priority over timestamp with id tie-break, marks closed ended, and tags source', async () => {
    const { buildBotChatItems } = await loadBotChats()
    const res = buildBotChatItems({
      chats: [
        { id: 'c-idle-new', title: '常規回報', home: false, closed: false, lastActivityAt: 1_735_000_900_000, lastSaid: '巡檢正常' },
        { id: 'c-closed-old', title: '封存紀錄', home: false, closed: true, lastActivityAt: 1_735_000_200_000, lastSaid: '已結案' },
        { id: 'c-idle-tie-b', title: '筆記 B', home: false, closed: false, lastActivityAt: 1_735_000_850_000, lastSaid: '事項 B' },
        { id: 'c-idle-tie-a', title: '筆記 A', home: false, closed: false, lastActivityAt: 1_735_000_850_000, lastSaid: '事項 A' },
        { id: 'c-home', title: '主控台對話', home: true, closed: false, lastActivityAt: 1_735_000_500_000, lastSaid: '待命中' },
        { id: 'c-unread', title: '未讀結算', home: false, closed: false, lastActivityAt: 1_735_000_400_000, lastSaid: '待檢閱' },
        { id: 'c-waiting', title: '等待回覆', home: false, closed: false, lastActivityAt: 1_735_000_300_000, lastSaid: '已發送' },
        { id: 'c-working', title: '資料回填', home: false, closed: false, lastActivityAt: 1_735_000_200_000, lastSaid: '處理中' },
        { id: 'c-blocked', title: '授權核准', home: false, closed: false, lastActivityAt: 1_735_000_100_000, lastSaid: '待確認' },
        { id: 'c-closed-z', title: '歷史 Z', home: false, closed: true, lastActivityAt: 1_735_000_700_000, lastSaid: '完成 Z' },
        { id: 'c-closed-a', title: '歷史 A', home: false, closed: true, lastActivityAt: 1_735_000_700_000, lastSaid: '完成 A' }
      ],
      liveByChatId: new Map([
        ['c-blocked', { state: 'blocked' }], ['c-working', { state: 'working' }],
        ['c-waiting', { state: 'waiting' }], ['c-unread', { state: 'unread' }],
        ['c-home', { state: 'idle' }], ['c-closed-z', { state: 'working' }]
      ]),
      collabChatIds: new Set(['c-waiting', 'c-home'])
    })

    assert.equal(res.openChats.every((c) => !c.closed), true)
    assert.equal(res.closedChats.every((c) => c.closed && c.state === 'ended'), true)
    assert.deepEqual(res.openChats.map((c) => c.id), ['c-blocked', 'c-working', 'c-waiting', 'c-unread', 'c-home', 'c-idle-new', 'c-idle-tie-a', 'c-idle-tie-b'])
    assert.deepEqual(res.closedChats.map((c) => c.id), ['c-closed-a', 'c-closed-z', 'c-closed-old'])

    const byId = new Map(res.openChats.map((c) => [c.id, c]))
    assert.equal(byId.get('c-home')?.source, 'home')
    assert.equal(byId.get('c-waiting')?.source, 'collab')
    assert.equal(byId.get('c-working')?.source, 'side')
  })

  it('keeps home:true strictly unique when blocked/working and sanitizes emitted fields', async () => {
    const { buildBotChatItems } = await loadBotChats()
    const res = buildBotChatItems({
      chats: [
        {
          id: 'c-home-live',
          title: '──── From: ORCA_SESSION_ID:D5051F1D-277D-4E8A-B2F2-62CD314BC342 (question) ──── Subject: 主線授權決策\n[Payload: {"from":"qa"}]',
          home: true, closed: false, lastActivityAt: 1_735_000_111_000,
          lastSaid: '## **請核准** item_777 dispatch_ctx_33 發布變更'
        },
        { id: 'c-side-work', title: '背景作業', home: false, closed: false, lastActivityAt: 1_735_000_999_000, lastSaid: '同步中' }
      ],
      liveByChatId: new Map([['c-home-live', { state: 'blocked' }], ['c-side-work', { state: 'working' }]]),
      collabChatIds: new Set()
    })
    assert.deepEqual(res.openChats.map((c) => c.id), ['c-home-live', 'c-side-work'])
    assert.equal(res.openChats.filter((c) => c.id === 'c-home-live').length, 1)
    assert.equal(/ORCA_SESSION_ID|\[Payload:|item_777|dispatch_ctx_33|\*\*/.test(`${res.openChats[0].title} ${res.openChats[0].summary}`), false)
  })
})

describe('3A.5 selectVisibleBotChats', () => {
  async function genOpenChats(total: number, opts?: { highCount?: number; kwIndices?: ReadonlySet<number>; kw?: string }) {
    const { buildBotChatItems } = await loadBotChats()
    const states: Array<'blocked' | 'working' | 'waiting' | 'unread'> = ['blocked', 'working', 'waiting', 'unread']
    const liveByChatId = new Map<string, { state: 'blocked' | 'working' | 'waiting' | 'unread' | 'idle' | 'ended' }>()
    const chats: RawChatInput[] = Array.from({ length: total }, (_, i) => {
      const id = `chat-${String(i + 1).padStart(3, '0')}`
      liveByChatId.set(id, { state: i < (opts?.highCount ?? 0) ? states[i % 4] : 'idle' })
      return {
        id,
        title: opts?.kwIndices?.has(i) ? `${opts.kw ?? '對帳稽核'} 視窗 #${i + 1}` : `工作視窗 #${i + 1}`,
        home: false, closed: false, lastActivityAt: 1_735_100_000_000 - i * 1_000,
        lastSaid: `第 ${i + 1} 筆獨立進度摘要`
      }
    })
    return buildBotChatItems({ chats, liveByChatId, collabChatIds: new Set() }).openChats
  }

  it('shows quick filter bar only when openChats.length >= 12 (2, 5, 11 vs 12, 165)', async () => {
    const { selectVisibleBotChats } = await loadBotChats()
    for (const n of [2, 5, 11]) assert.equal(selectVisibleBotChats({ openChats: await genOpenChats(n), query: '', expandedLimit: 6 }).showFilterBar, false)
    for (const n of [12, 165]) assert.equal(selectVisibleBotChats({ openChats: await genOpenChats(n), query: '', expandedLimit: 6 }).showFilterBar, true)
  })

  it('truncates 165 open chats to 6 and expands in +15 steps until remainingOpenCount=0', async () => {
    const { selectVisibleBotChats } = await loadBotChats()
    const openChats = await genOpenChats(165, { highCount: 3 })
    const p1 = selectVisibleBotChats({ openChats, query: '', expandedLimit: 6 })
    assert.deepEqual([p1.items.length, p1.remainingOpenCount, p1.isFiltered, p1.showFilterBar], [6, 159, false, true])
    const p2 = selectVisibleBotChats({ openChats, query: '', expandedLimit: 21 })
    assert.deepEqual([p2.items.length, p2.remainingOpenCount], [21, 144])
    const p3 = selectVisibleBotChats({ openChats, query: '', expandedLimit: 36 })
    assert.deepEqual([p3.items.length, p3.remainingOpenCount], [36, 129])
    const all = selectVisibleBotChats({ openChats, query: '', expandedLimit: 180 })
    assert.deepEqual([all.items.length, all.remainingOpenCount], [165, 0])
  })

  it('auto-relaxes cap to 7 for 7 high-priority chats and caps at 8 for 10 high-priority chats', async () => {
    const { selectVisibleBotChats } = await loadBotChats()
    const v7 = selectVisibleBotChats({ openChats: await genOpenChats(20, { highCount: 7 }), query: '', expandedLimit: 6 })
    assert.deepEqual([v7.items.length, v7.remainingOpenCount], [7, 13])
    const v10 = selectVisibleBotChats({ openChats: await genOpenChats(20, { highCount: 10 }), query: '', expandedLimit: 6 })
    assert.deepEqual([v10.items.length, v10.remainingOpenCount], [8, 12])
  })

  it('filters across title/summary/source beyond default cap (max 20) and treats whitespace query as unfiltered', async () => {
    const { selectVisibleBotChats, buildBotChatItems } = await loadBotChats()
    const kwIndices = new Set(Array.from({ length: 25 }, (_, k) => 20 + k * 4))
    const open165 = await genOpenChats(165, { highCount: 2, kwIndices, kw: '對帳稽核' })

    const hit = selectVisibleBotChats({ openChats: open165, query: '對帳稽核', expandedLimit: 6 })
    assert.equal(hit.isFiltered, true)
    assert.equal(hit.items.length, 20)
    assert.equal(hit.items.every((c) => c.title.includes('對帳稽核')), true)

    const blank = selectVisibleBotChats({ openChats: open165, query: '   ', expandedLimit: 6 })
    assert.deepEqual([blank.isFiltered, blank.items.length, blank.remainingOpenCount], [false, 6, 159])

    const deepChats: RawChatInput[] = Array.from({ length: 16 }, (_, i) => ({
      id: `deep-${String(i + 1).padStart(2, '0')}`,
      title: `日常討論 ${i + 1}`,
      home: false, closed: false, lastActivityAt: 1_735_200_000_000 - i * 1_000,
      lastSaid: i === 11 ? '專屬關鍵摘要金鑰量子通道' : `一般進度 ${i + 1}`
    }))
    const builtDeep = buildBotChatItems({ chats: deepChats, liveByChatId: new Map(), collabChatIds: new Set(['deep-14']) }).openChats

    const sumHit = selectVisibleBotChats({ openChats: builtDeep, query: '量子通道', expandedLimit: 6 })
    assert.equal(sumHit.isFiltered && sumHit.items.some((c) => c.id === 'deep-12'), true)
    const srcHit = selectVisibleBotChats({ openChats: builtDeep, query: 'collab', expandedLimit: 6 })
    assert.equal(srcHit.isFiltered && srcHit.items.some((c) => c.id === 'deep-14'), true)
  })
})

// ============================================================================
// 3B.1 Protocol & Worker Contracts (Red Line #1 + Active Chat ID Fix)
// ============================================================================

describe('3B.1 protocol.ts & worker.ts: on-demand RPCs, Red Line #1 polling isolation & paneKey chatId fix', () => {
  it('declares fleet.botChats and fleet.focusBotChat RPC contracts in src/protocol.ts', () => {
    const src = fs.readFileSync(path.join(SRC_DIR, 'protocol.ts'), 'utf8')
    assert.ok(/['"]fleet\.botChats['"]/.test(src), 'protocol.ts must declare fleet.botChats')
    assert.ok(/['"]fleet\.focusBotChat['"]/.test(src), 'protocol.ts must declare fleet.focusBotChat')
  })

  it('handles fleet.botChats & fleet.focusBotChat via real openBotChatFocusLocal (normalized target) with 0 background bot chats scans (Red Line #1)', async () => {
    const cliCalls: string[][] = []
    const nowRef = { value: 1_735_300_000_000 }
    await withFleetEngine(
      ['Alpha Ops', 'Beta Ops'],
      nowRef,
      async (args) => {
        cliCalls.push([...args])
        if (args[0] === 'worktree') return { ok: true, result: { worktrees: [] } }
        if (args[0] === 'orchestration') return { ok: true, result: { workers: [], messages: [] } }
        if (args[0] === 'bot' && args[1] === 'chats' && args[2] === 'open') return { ok: true }
        if (args[0] === 'bot' && args[1] === 'chats') {
          return {
            ok: true,
            result: {
              chats: [
                { id: 'a1b2c3d4-e5f6-4789-abcd-1234567890ef', title: '主對話視窗', home: true, closed: false, lastActivityAt: nowRef.value - 5_000 },
                { id: 'f0e1d2c3-b4a5-4678-9abc-fedcba987654', title: '已結案調查', home: false, closed: true, lastActivityAt: nowRef.value - 80_000 }
              ]
            }
          }
        }
        return { ok: true, result: { items: [] } }
      },
      async ({ engine, hasRpc, request }) => {
        const snap = await request<{ bots: FleetBotNode[] }>('fleet.connect', { visible: true })
        await request('fleet.ping', { visible: true })
        await request('fleet.snapshot', { forceRefresh: true })
        await engine.syncHostWorkspaces()
        await new Promise((r) => setTimeout(r, 30))

        const bgScans = cliCalls.filter((a) => a[0] === 'bot' && a[1] === 'chats' && a[2] !== 'open')
        assert.equal(bgScans.length, 0, `Red Line #1: background polling must NEVER scan bot chats, saw ${JSON.stringify(bgScans)}`)

        const alpha = snap.bots.find((b) => b.name === 'Alpha Ops')!
        assert.equal(hasRpc('fleet.botChats'), true, 'worker.ts must register fleet.botChats')
        const listRes = await request<{ ok: boolean; openChats: unknown[]; closedChats: unknown[] }>('fleet.botChats', { botId: alpha.id })
        assert.equal(listRes.ok && listRes.openChats.length === 1 && listRes.closedChats.length === 1, true)

        // Real jump API in src/worker.ts + src/orca-cli.ts is openBotChatFocusLocal (`orca bot chats open <chat:uuid> --bot <name> --focus`)
        assert.equal(hasRpc('fleet.focusBotChat'), true, 'worker.ts must register fleet.focusBotChat')
        const focusRes = await request<{ ok: boolean; method: string }>('fleet.focusBotChat', {
          botId: alpha.id,
          chatId: '  chat:orca_session_id:a1b2c3d4-e5f6-4789-abcd-1234567890ef  '
        })
        assert.deepEqual([focusRes.ok, focusRes.method], [true, 'bot.chats.open'])
        const lastOpen = cliCalls.filter((a) => a[0] === 'bot' && a[1] === 'chats' && a[2] === 'open').at(-1)
        assert.ok(lastOpen?.includes('chat:a1b2c3d4-e5f6-4789-abcd-1234567890ef'))
        assert.equal(lastOpen?.some((arg) => arg.includes('orca_session_id:') || arg.startsWith('chat:chat:')), false)
      }
    )

    const workerSrc = fs.readFileSync(path.join(SRC_DIR, 'worker.ts'), 'utf8')
    for (const sig of ['private startReconcileTimer()', 'private async runBackgroundReconcile()', 'private async refreshWorktreePsOnce()', 'private scheduleStaleOpenItemsRefresh(']) {
      assert.equal(/fetchBotChatsLocal|['"]chats['"]/.test(extractMethodBody(workerSrc, sig)), false, `Red Line #1: "${sig}" must not scan bot chats`)
    }
  })

  it('fixes active chatId mismatch: handleAgentStatusChanged & recordCompletion extract UUID from ev.paneKey instead of raw ev.sessionId', async () => {
    const openedTargets: string[] = []
    const nowRef = { value: 1_735_400_000_000 }
    await withFleetEngine(
      ['Gamma Ops'],
      nowRef,
      async (args) => {
        if (args[0] === 'bot' && args[1] === 'chats' && args[2] === 'open') { openedTargets.push(args[3] ?? ''); return { ok: true } }
        if (args[0] === 'worktree') return { ok: true, result: { worktrees: [] } }
        if (args[0] === 'orchestration') return { ok: true, result: { workers: [], messages: [] } }
        return { ok: true, result: { items: [] } }
      },
      async ({ engine, emit, request }) => {
        const snap = await request<{ bots: FleetBotNode[] }>('fleet.connect', { visible: true })
        const gamma = snap.bots.find((b) => b.name === 'Gamma Ops')!
        const chatUuid = 'c7d8e9f0-1234-4567-89ab-cdef01234567'
        const rawSession = 'ses_01RAWMODEL999'

        nowRef.value += 1_000
        emit('agent.status.changed', {
          workspaceId: 'folder:gamma-ops', workspaceListId: 'folder:gamma-ops',
          paneKey: `structured-agent-session-${chatUuid}:pane-3`, sessionId: rawSession, state: 'working', receivedAt: nowRef.value
        })
        const focusRes = await request<{ ok: boolean }>('fleet.focusBot', { botId: gamma.id })
        assert.equal(focusRes.ok, true)
        assert.equal(openedTargets[0], `chat:${chatUuid}`, `Expected chat:${chatUuid} from paneKey, got ${openedTargets[0]}`)

        nowRef.value += 2_000
        emit('agent.status.changed', {
          workspaceId: 'folder:gamma-ops', workspaceListId: 'folder:gamma-ops',
          paneKey: `structured-agent-session-${chatUuid}:pane-3`, sessionId: rawSession, state: 'done', receivedAt: nowRef.value
        })
        assert.equal(engine.getRecentCompletions()[0]?.chatId, chatUuid)

        openedTargets.length = 0
        const rawSession2 = 'ses_01RAWMODEL888'
        nowRef.value += 5_000
        emit('agent.status.changed', {
          workspaceId: 'folder:gamma-ops', workspaceListId: 'folder:gamma-ops',
          paneKey: 'terminal-pane-9', sessionId: rawSession2, state: 'working', receivedAt: nowRef.value
        })
        await request('fleet.focusBot', { botId: gamma.id })
        assert.equal(openedTargets.some((t) => t.includes(rawSession2)), false)

        nowRef.value += 2_000
        emit('agent.status.changed', {
          workspaceId: 'folder:gamma-ops', workspaceListId: 'folder:gamma-ops',
          paneKey: 'terminal-pane-9', sessionId: rawSession2, state: 'done', receivedAt: nowRef.value
        })
        assert.equal(engine.getRecentCompletions().find((c) => c.completedAt === nowRef.value)?.chatId, null)
      }
    )

    const workerSrc = fs.readFileSync(path.join(SRC_DIR, 'worker.ts'), 'utf8')
    assert.ok(extractMethodBody(workerSrc, 'handleAgentStatusChanged(').includes('extractOrcaChatIdFromPaneKey'))
  })
})

// ============================================================================
// 3B.2 Card Detail UI Contract (Plan A + Q1=A + Q2=A + Red Line #2)
// ============================================================================

describe('3B.2 card-detail.ts: Plan A tablist, Red Line #2 landing rules, Q1=A & Q2=A', () => {
  it('renders role="tablist" with 任務/視窗 tabs, pins Needs you above fold on active bots, and auto-lands on 視窗 for standby bots (Red Line #2)', async () => {
    const g = globalThis as Record<string, unknown>
    const prev = { doc: g.document, win: g.window, raf: g.requestAnimationFrame, craf: g.cancelAnimationFrame, el: g.HTMLElement }
    g.HTMLElement = FakeElement
    g.requestAnimationFrame = (cb: () => void) => { cb(); return 1 }
    g.cancelAnimationFrame = () => {}
    g.window = { getSelection: () => ({ toString: () => '' }) }
    g.document = {
      createElement: (t: string) => new FakeElement(t),
      createElementNS: (_ns: string, t: string) => new FakeElement(t),
      createDocumentFragment: () => new FakeElement('#FRAGMENT'),
      createTextNode: (txt: string) => Object.assign(new FakeElement('#TEXT'), { textContent: txt }),
      get activeElement() { return g.__fakeActiveElement ?? null }
    }

    const mount = (bot: FleetBotNode, detail: FleetBotDetail) => {
      const host = new FakeElement('div')
      const origin = new FakeElement('div')
      const noop = () => {}
      const ctrl = new CardDetailController(host as unknown as HTMLElement, {
        getViewportSize: () => ({ width: 340, height: 540 }),
        getShellRect: () => ({ left: 0, top: 0, width: 340, height: 540, right: 340, bottom: 540 }) as DOMRect,
        getLocaleAndMsg: () => ({ locale: 'zh-TW', msg: getMessages('zh-TW') }),
        getBotById: (id) => (id === bot.id ? bot : undefined),
        getGroupById: () => ({ id: 'grp-project', name: '專案維護', order: 1, isCustom: false }),
        getSquadGraph: () => buildSquadGraph([bot]),
        fetchBotDetail: async () => detail,
        populateAvatarSlot: noop, onFocusBot: noop, onFocusWorker: noop,
        onFocusNeedsYou: noop, onFocusPeerCollab: noop, onOpenSquadView: noop,
        findOriginCardElement: () => origin as unknown as HTMLElement,
        prefersReducedMotion: () => true
      })
      ctrl.open(bot, origin as unknown as HTMLElement)
      return { ctrl, host }
    }

    const activeBot = makeBot({
      id: 'bot-active-ny', name: 'Active Approval Bot', state: 'needs_you', needsYouCount: 1,
      needsYouItems: [{ uid: 'ny-91', number: 91, title: '核准清算匯率門檻異動', question: '是否套用？', chatId: 'a1b2c3d4-e5f6-4789-abcd-1234567890ef', chatKind: 'home', prLink: null }]
    })
    const standbyBot = makeBot({ id: 'bot-standby-idle', name: 'Standby Helper Bot', state: 'idle' })
    const active = mount(activeBot, makeDetail({ botId: activeBot.id, name: activeBot.name, state: 'needs_you', needsYouItems: activeBot.needsYouItems }))
    const standby = mount(standbyBot, makeDetail({ botId: standbyBot.id, name: standbyBot.name, state: 'idle' }))

    try {
      await new Promise((r) => setTimeout(r, 20))
      const tablist = active.host.walk((e) => e.getAttribute('role') === 'tablist')[0]
      assert.ok(tablist, 'Back card must render role="tablist"')
      const tabs = tablist!.walk((e) => e.getAttribute('role') === 'tab')
      assert.equal(tabs.length, 2, 'role="tablist" must render 2 role="tab" controls')
      const tasksTab = tabs.find((e) => (e.getAttribute('aria-label') ?? '').includes('任務'))
      const chatsTab = tabs.find((e) => (e.getAttribute('aria-label') ?? '').includes('視窗'))
      assert.ok(tasksTab && chatsTab, 'Expected 任務 and 視窗 tabs (icon-first with localized aria-label)')
      assert.equal(tasksTab!.getAttribute('aria-selected'), 'true')
      assert.equal(chatsTab!.getAttribute('aria-selected'), 'false')
      assert.ok(active.host.getFullText().includes('核准清算匯率門檻異動'))

      chatsTab!.dispatchClick()
      await new Promise((r) => setTimeout(r, 10))
      const switched = active.host.walk((e) => e.getAttribute('role') === 'tab')
      assert.equal(switched.find((e) => (e.getAttribute('aria-label') ?? '').includes('視窗'))?.getAttribute('aria-selected'), 'true')
      assert.equal(switched.find((e) => (e.getAttribute('aria-label') ?? '').includes('任務'))?.getAttribute('aria-selected'), 'false')

      const stTabs = standby.host.walk((e) => e.getAttribute('role') === 'tab')
      assert.equal(stTabs.find((e) => (e.getAttribute('aria-label') ?? '').includes('視窗'))?.getAttribute('aria-selected'), 'true')
      assert.equal(stTabs.find((e) => (e.getAttribute('aria-label') ?? '').includes('任務'))?.getAttribute('aria-selected'), 'false')
    } finally {
      active.ctrl.close()
      standby.ctrl.close()
      await new Promise((r) => setTimeout(r, 180))
      g.document = prev.doc; g.window = prev.win; g.requestAnimationFrame = prev.raf; g.cancelAnimationFrame = prev.craf; g.HTMLElement = prev.el
    }
  })

  it('enforces Q1=A (focusBotChat success auto-closes detail card) and Q2=A (closed history collapsed, inline hint, ↺, zero confirm())', () => {
    const cardDetailSrc = fs.readFileSync(path.join(SRC_DIR, 'panel/card-detail.ts'), 'utf8')
    const appSrc = fs.readFileSync(path.join(SRC_DIR, 'panel/app.ts'), 'utf8')
    const zhTwSrc = fs.readFileSync(path.join(SRC_DIR, 'panel/locales/zh-TW.ts'), 'utf8')
    const panelSrc = `${cardDetailSrc}\n${appSrc}`
    const panelAndCopy = `${cardDetailSrc}\n${zhTwSrc}`

    assert.ok(/['"]fleet\.botChats['"]/.test(panelSrc), 'Panel must fetch bot chats on demand via fleet.botChats')
    assert.ok(/['"]fleet\.focusBotChat['"]/.test(panelSrc), 'Panel must focus bot chat via fleet.focusBotChat')
    const hasAutoClose =
      /fleet\.focusBotChat[\s\S]{0,1200}(?:cardDetail\.close|this\.close)\(\)/.test(appSrc) ||
      /(?:onFocusBotChat|focusBotChat|onOpenBotChat|onSelectBotChat)[\s\S]{0,1200}this\.close\(\)/.test(cardDetailSrc)
    assert.equal(hasAutoClose, true, 'Q1=A: focusing an open bot chat must auto-close detail card on success')

    assert.ok(panelAndCopy.includes('點擊歷史視窗會重新載入並開啟分頁'), 'Q2=A: missing closed history inline hint')
    assert.ok(panelAndCopy.includes('↺'), 'Q2=A: missing ↺ reopen symbol for closed history chats')
    assert.equal(/\b(?:window\.)?confirm\s*\(/.test(cardDetailSrc), false, 'Q2=A: closed history click must NEVER call confirm()')
    assert.ok(cardDetailSrc.includes('closedChats'), 'card-detail.ts must handle closedChats section')
    assert.equal(/<details[^>]*\bopen\b|setAttribute\(\s*['"]open['"]/.test(cardDetailSrc), false, 'Q2=A: closed history must default to collapsed')
  })
})

// ============================================================================
// 3B.3 Liquid Glass Budget Guardrail (`src/panel/styles.css` — Red Line #4)
// ============================================================================

describe('3B.3 styles.css: Red Line #4 — 0 new backdrop-filter layers & <=3 Liquid Glass cap preserved', () => {
  it('adds 0 new non-none backdrop-filter declarations beyond v0.5.0 baseline (8 standard / 14 total)', () => {
    const cssRaw = fs.readFileSync(path.join(SRC_DIR, 'panel/styles.css'), 'utf8')
    const css = cssRaw.replace(/\/\*[\s\S]*?\*\//g, '')
    const ALLOWED = ['.bf-detail-scrim', '.bf-topbar', '.bf-hub', '.bf-hub-refract', '.bf-detail-face--back', '.bf-search-overlay', '.bf-popover', '.bf-theme-menu', '.bf-receipt-tray']

    let standardActive = 0
    let totalActive = 0
    const unexpected: string[] = []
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
        if (!ALLOWED.some((tok) => selector.includes(tok))) unexpected.push(`${selector} -> ${m[0].trim()}`)
      }
    }

    assert.equal(unexpected.length, 0, `Red Line #4: forbidden new backdrop-filter in ${unexpected.join('; ')}`)
    assert.ok(standardActive <= 8, `Red Line #4: standard active backdrop-filter ${standardActive} > baseline 8`)
    assert.ok(totalActive <= 14, `Red Line #4: total active (-webkit-)?backdrop-filter ${totalActive} > baseline 14`)
    assert.ok(/html\.bf-chromium-refract\s+\.bf-shell:has\(\.bf-theme-menu,\s*\.bf-search-overlay,\s*\.bf-popover,\s*\.bf-detail-overlay\.is-open\)\s+\.bf-hub-refract\s*\{[^}]*display:\s*none;/.test(cssRaw))
    assert.ok(/html\[data-bf-theme="glass-light"\]\s+\.bf-detail-scrim,\s*html\[data-bf-theme="glass-dark"\]\s+\.bf-detail-scrim\s*\{[^}]*backdrop-filter:\s*none/.test(cssRaw))
    assert.ok(/html\[data-bf-theme="glass-light"\]\s+\.bf-detail-face--back\s*\{[^}]*backdrop-filter:\s*none/.test(cssRaw))
    assert.ok(/html\[data-bf-theme="glass-dark"\]\s+\.bf-detail-face--back\s*\{[^}]*backdrop-filter:\s*none/.test(cssRaw))
  })
})
