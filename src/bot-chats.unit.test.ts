import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { describe, it } from 'node:test'
import type { OrcaWorkerApi } from 'orca/worker'
import { classifyBotChatCloseRefusal } from './bot-chats.ts'
import { CardDetailController } from './panel/card-detail.ts'
import { getMessages } from './panel/i18n.ts'
import { buildSquadGraph } from './panel/squad-stage.ts'
import type {
  FleetBotChatsResponse,
  FleetBotDetail,
  FleetBotNode,
  FocusResult
} from './protocol.ts'
import { FleetEngine } from './worker.ts'

class FakeEl {
  tagName: string
  children: FakeEl[] = []
  parent: FakeEl | null = null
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
  hidden = false
  tabIndex = -1
  scrollTop = 0
  offsetWidth = 304
  offsetParent: FakeEl | null = null
  focused = false
  rect = { left: 20, top: 100, width: 88, height: 112, right: 108, bottom: 212 }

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
  appendChild(child: FakeEl) {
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
  replaceChildren(...nodes: FakeEl[]) {
    this.children = []
    for (const n of nodes) this.appendChild(n)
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
    this.focused = true
    ;(globalThis as Record<string, unknown>).__fakeActiveElement = this
  }
  contains(node: unknown): boolean {
    return node === this || this.children.some((c) => c.contains(node))
  }
  walk(pred: (el: FakeEl) => boolean): FakeEl[] {
    const out: FakeEl[] = []
    const visit = (n: FakeEl) => {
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
  querySelector(sel: string): FakeEl | null {
    return this.querySelectorAll(sel)[0] ?? null
  }
  querySelectorAll(sel: string): FakeEl[] {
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
    id: 'bot-unit-1',
    dirName: 'unit-1',
    name: 'Unit Bot',
    agent: 'codex',
    workspaceListId: 'folder:unit-1',
    path: '/tmp/bots/unit-1',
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
    lastActivityAt: 1_735_000_000_000,
    justFinishedAt: null,
    specialty: 'Unit testing assistant',
    ...overrides
  }
}

function makeDetail(overrides: Partial<FleetBotDetail> = {}): FleetBotDetail {
  return {
    ok: true,
    botId: 'bot-unit-1',
    name: 'Unit Bot',
    roleSummary: 'Unit testing assistant',
    state: 'idle',
    waitingLabel: null,
    inProgressItems: [],
    waitingItems: [],
    needsYouItems: [],
    plannedItems: [],
    peerEdges: [],
    generatedAt: 1_735_000_000_000,
    ...overrides
  }
}

describe('bot-chats supplementary unit tests: fallbackToHome, filter/Esc, expand/collapse, history, Q1=A', () => {
  it('falls back to workspace.open with fallbackToHome=true when bot.chats.open fails in fleet.focusBotChat', async () => {
    const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'orca-fleet-bcu-')))
    const botDir = path.join(root, 'ops-bot')
    fs.mkdirSync(botDir, { recursive: true })
    fs.writeFileSync(path.join(botDir, 'bot.json'), JSON.stringify({ name: 'Ops Display Name', agent: 'codex' }))

    const hostCalls: Array<{ method: string; params: unknown }> = []
    const cliArgsLog: string[][] = []
    const rpcs = new Map<string, (input: unknown, ctx: unknown) => unknown>()
    const noop = { dispose() {} }
    const orca = {
      api: { major: 1, minor: 10 },
      grantedCapabilities: ['workspace:read', 'workspace:write', 'agent:read', 'storage:own'],
      log() {},
      commands: { register: () => noop },
      hooks: { on: () => noop },
      events: { on: () => noop },
      panels: { handle: (n: string, fn: (i: unknown, c: unknown) => unknown) => { rpcs.set(n, fn); return noop }, post() {} },
      storage: { get: async () => null, set: async () => {}, delete: async () => {}, keys: async () => [], onDidChange: () => noop },
      settings: { get: async () => ({}), set: async () => {}, onDidChange: () => noop },
      secrets: { get: async () => null, set: async () => {}, delete: async () => {} },
      host: {
        has: (m: string) => ['workspace.list', 'workspace.open', 'agents.list', 'terminal.focus'].includes(m),
        call: async (m: string, params?: unknown) => {
          hostCalls.push({ method: m, params })
          if (m === 'workspace.list') {
            return {
              workspaces: [{ id: 'folder:ops-bot', kind: 'folder', name: 'Ops Display Name', path: botDir, branch: null, hostId: 'local' }],
              truncated: false,
              statusTruncated: false
            }
          }
          if (m === 'workspace.open') return { opened: true }
          return { agents: [] }
        }
      }
    } as unknown as OrcaWorkerApi

    const engine = new FleetEngine(orca, {
      botsRoot: root,
      enableWatchers: false,
      reconcileIntervalMs: 60_000,
      cliExecFn: async (args) => {
        cliArgsLog.push([...args])
        if (args[0] === 'bot' && args[1] === 'chats' && args[2] === 'open') {
          return { ok: false }
        }
        return { ok: true, result: { worktrees: [], workers: [], messages: [], items: [] } }
      }
    })

    try {
      await engine.start()
      const ctx = { panel: { id: 'p-1', surface: 'panel', contributionId: 'fleet' }, signal: new AbortController().signal }
      const snap = (await rpcs.get('fleet.connect')!({ visible: true }, ctx)) as { bots: FleetBotNode[] }
      const bot = snap.bots[0]
      const res = (await rpcs.get('fleet.focusBotChat')!(
        { botId: bot.id, chatId: '11111111-2222-4333-8444-555555555555' },
        ctx
      )) as FocusResult

      assert.equal(res.ok, true)
      assert.equal(res.method, 'workspace.open')
      assert.equal(res.fallbackToHome, true)
      const openCall = cliArgsLog.find((a) => a[0] === 'bot' && a[1] === 'chats' && a[2] === 'open')
      assert.ok(openCall?.includes('Ops Display Name'), 'Must pass display name (--bot) to CLI')
      assert.equal(hostCalls.some((c) => c.method === 'workspace.open'), true)
    } finally {
      engine.dispose()
      fs.rmSync(root, { recursive: true, force: true })
    }
  })

  it('supports filter typing, layered Escape, +15 expand/collapse, lazy history reopen, solo home hint, and Q1=A auto-close', async () => {
    const g = globalThis as Record<string, unknown>
    const prev = { doc: g.document, win: g.window, raf: g.requestAnimationFrame, craf: g.cancelAnimationFrame, el: g.HTMLElement }
    g.HTMLElement = FakeEl
    g.requestAnimationFrame = (cb: () => void) => { cb(); return 1 }
    g.cancelAnimationFrame = () => {}
    g.window = { getSelection: () => ({ toString: () => '' }) }
    g.document = {
      createElement: (t: string) => new FakeEl(t),
      createElementNS: (_ns: string, t: string) => new FakeEl(t),
      createDocumentFragment: () => new FakeEl('#FRAGMENT'),
      createTextNode: (txt: string) => Object.assign(new FakeEl('#TEXT'), { textContent: txt }),
      get activeElement() { return g.__fakeActiveElement ?? null }
    }

    try {
      const bot = makeBot()
      const host = new FakeEl('div')
      const origin = new FakeEl('div')
      const fetchCalls: Array<{ botId: string; includeClosed?: boolean }> = []
      const focusCalls: Array<{ botId: string; chatId: string }> = []
      let focusShouldSucceed = false

      const openChats = Array.from({ length: 24 }, (_, i) => ({
        id: `open-${String(i + 1).padStart(2, '0')}`,
        title: i === 18 ? '特殊對帳稽核窗口' : `視窗任務 #${i + 1}`,
        summary: `摘要 #${i + 1}`,
        isFallbackTitle: false,
        state: i === 0 ? ('working' as const) : ('idle' as const),
        home: i === 0,
        closed: false,
        source: i === 0 ? ('home' as const) : ('side' as const),
        lastActivityAt: 1_735_000_000_000 - i * 1_000
      }))
      const closedChats = Array.from({ length: 24 }, (_, i) => ({
        id: `closed-${String(i + 1).padStart(2, '0')}`,
        title: i === 0 ? '去年歸檔紀錄' : `歷史封存 #${i + 1}`,
        summary: '已結案',
        isFallbackTitle: false,
        state: 'ended' as const,
        home: false,
        closed: true,
        source: 'side' as const,
        lastActivityAt: 1_734_000_000_000 - i * 1_000
      }))

      const ctrl = new CardDetailController(host as unknown as HTMLElement, {
        getViewportSize: () => ({ width: 380, height: 520 }),
        getShellRect: () => ({ left: 0, top: 0, width: 380, height: 520, right: 380, bottom: 520 }) as DOMRect,
        getLocaleAndMsg: () => ({ locale: 'zh-TW', msg: getMessages('zh-TW') }),
        getBotById: (id) => (id === bot.id ? bot : undefined),
        getGroupById: () => ({ id: 'grp-project', name: '專案維護', order: 1, isCustom: false }),
        getSquadGraph: () => buildSquadGraph([bot]),
        fetchBotDetail: async () => makeDetail(),
        fetchBotChats: async (botId, includeClosed): Promise<FleetBotChatsResponse> => {
          fetchCalls.push({ botId, includeClosed })
          return {
            ok: true,
            botId,
            openChats,
            closedChats: includeClosed ? closedChats : [],
            openTotal: openChats.length,
            closedTotal: includeClosed ? closedChats.length : 0,
            fetchedAt: 1_735_000_000_000
          }
        },
        populateAvatarSlot: () => {},
        onFocusBot: () => {},
        onFocusBotChat: async (botId, chatId) => {
          focusCalls.push({ botId, chatId })
          return focusShouldSucceed
            ? { ok: true, method: 'bot.chats.open' }
            : { ok: false, method: 'none', error: 'fail' }
        },
        onFocusWorker: () => {},
        onFocusNeedsYou: () => {},
        onFocusPeerCollab: () => {},
        onOpenSquadView: () => {},
        findOriginCardElement: () => origin as unknown as HTMLElement,
        prefersReducedMotion: () => true
      })

      ctrl.open(bot, origin as unknown as HTMLElement)
      await new Promise((r) => setTimeout(r, 25))

      // Standby auto-landed on chats tab with filter bar visible (24 >= 12) and initial 6 rows
      assert.equal(ctrl.getState().activeTab, 'chats')
      assert.equal(fetchCalls.length, 1)
      assert.equal(fetchCalls[0].includeClosed, false)
      assert.equal(host.querySelectorAll('.bf-chat-row').length, 6)

      // Expand +15 -> 21 rows, then collapse -> 6 rows
      const moreBtn = host.querySelector('.bf-chat-more-btn')!
      assert.ok(moreBtn)
      moreBtn.dispatch('click')
      assert.equal(host.querySelectorAll('.bf-chat-row').length, 21)
      const collapseBtn = host.querySelector('.bf-chat-collapse-btn')!
      assert.ok(collapseBtn)
      collapseBtn.dispatch('click')
      assert.equal(host.querySelectorAll('.bf-chat-row').length, 6)

      // Filter typing finds row #19 beyond default cap
      const input = host.querySelector('.bf-chat-filter-input')!
      input.value = '對帳稽核'
      input.dispatch('input')
      assert.equal(host.querySelectorAll('.bf-chat-row').length, 1)
      assert.ok(host.getFullText().includes('特殊對帳稽核窗口'))

      // First Escape clears filter without closing modal
      ctrl.handleKeyDown({ key: 'Escape', preventDefault() {}, stopPropagation() {} } as unknown as KeyboardEvent)
      assert.equal(ctrl.isOpen(), true)
      assert.equal(ctrl.getState().chatsQuery, '')
      assert.equal(host.querySelectorAll('.bf-chat-row').length, 6)

      // Lazy load closed history on click: paginated to 6 initially + expand +15 -> 21 + collapse -> 6
      const histToggle = host.querySelector('.bf-chat-history-toggle')!
      assert.equal(histToggle.getAttribute('aria-expanded'), 'false')
      histToggle.dispatch('click')
      await new Promise((r) => setTimeout(r, 20))
      assert.equal(fetchCalls.some((c) => c.includeClosed === true), true)
      assert.ok(host.getFullText().includes('去年歸檔紀錄'))
      assert.equal(host.querySelector('.bf-chat-history-hint'), null, 'Item 983 removes static history tutorial prose')
      // 6 open + 6 closed = 12 rows (NOT all 24 closed!)
      assert.equal(host.querySelectorAll('.bf-chat-row').length, 12)
      // Native button role preserved (no role="listitem" override)
      for (const row of host.querySelectorAll('.bf-chat-row')) {
        assert.equal(row.getAttribute('role'), null)
      }
      const histMoreBtn = host.querySelector('.bf-chat-history-more-btn')!
      assert.ok(histMoreBtn, 'Closed history must paginate when > 6 items')
      histMoreBtn.dispatch('click')
      assert.equal(host.querySelectorAll('.bf-chat-row').length, 27)
      const histCollapseBtn = host.querySelector('.bf-chat-history-collapse-btn')!
      assert.ok(histCollapseBtn)
      histCollapseBtn.dispatch('click')
      assert.equal(host.querySelectorAll('.bf-chat-row').length, 12)

      // Clicking row main button when focus fails keeps modal open
      const firstRow = host.querySelector('.bf-chat-row')!
      const firstMainBtn = firstRow.querySelector('.bf-chat-main')!
      firstMainBtn.dispatch('click')
      await new Promise((r) => setTimeout(r, 15))
      assert.equal(focusCalls.length, 1)
      assert.equal(ctrl.isOpen(), true)

      // Clicking row main button when focus succeeds auto-closes detail card (Q1=A)
      focusShouldSucceed = true
      firstMainBtn.dispatch('click')
      await new Promise((r) => setTimeout(r, 180))
      assert.equal(focusCalls.length, 2)
      assert.equal(ctrl.isOpen(), false)
    } finally {
      g.document = prev.doc
      g.window = prev.win
      g.requestAnimationFrame = prev.raf
      g.cancelAnimationFrame = prev.craf
      g.HTMLElement = prev.el
    }
  })

  it('PR review fixes: silent patch active->standby never hijacks Tasks tab, and detached-row focus failure clears live row busy state', async () => {
    const g = globalThis as Record<string, unknown>
    const prev = { doc: g.document, win: g.window, raf: g.requestAnimationFrame, craf: g.cancelAnimationFrame, el: g.HTMLElement }
    g.HTMLElement = FakeEl
    g.requestAnimationFrame = (cb: () => void) => { cb(); return 1 }
    g.cancelAnimationFrame = () => {}
    g.window = { getSelection: () => ({ toString: () => '' }) }
    g.document = {
      createElement: (t: string) => new FakeEl(t),
      createElementNS: (_ns: string, t: string) => new FakeEl(t),
      createDocumentFragment: () => new FakeEl('#FRAGMENT'),
      createTextNode: (txt: string) => Object.assign(new FakeEl('#TEXT'), { textContent: txt }),
      get activeElement() { return g.__fakeActiveElement ?? null }
    }

    try {
      let detailState: FleetBotDetail = makeDetail({
        state: 'running',
        inProgressItems: [
          { uid: 'ip-1', number: 1, title: 'Active task', question: null, chatId: 'c-1', prLink: null }
        ]
      })
      let bot = makeBot({ state: 'running', inProgressCount: 1 })
      const host = new FakeEl('div')
      const origin = new FakeEl('div')

      let resolveFocus!: (res: FocusResult) => void
      let resolveHistory!: (res: FleetBotChatsResponse) => void
      const openChats = [
        {
          id: 'open-1',
          title: '主對話',
          summary: '待命中',
          isFallbackTitle: true,
          state: 'idle' as const,
          home: true,
          closed: false,
          source: 'home' as const,
          lastActivityAt: 1_735_000_000_000
        }
      ]

      const ctrl = new CardDetailController(host as unknown as HTMLElement, {
        getViewportSize: () => ({ width: 380, height: 520 }),
        getShellRect: () => ({ left: 0, top: 0, width: 380, height: 520, right: 380, bottom: 520 }) as DOMRect,
        getLocaleAndMsg: () => ({ locale: 'en', msg: getMessages('en') }),
        getBotById: (id) => (id === bot.id ? bot : undefined),
        getGroupById: () => ({ id: 'grp-project', name: 'Projects', order: 1, isCustom: false }),
        getSquadGraph: () => buildSquadGraph([bot]),
        fetchBotDetail: async () => detailState,
        fetchBotChats: (_botId, includeClosed) => {
          if (includeClosed) {
            return new Promise<FleetBotChatsResponse>((resolve) => {
              resolveHistory = resolve
            })
          }
          return Promise.resolve({
            ok: true,
            botId: bot.id,
            openChats,
            closedChats: [],
            openTotal: 1,
            closedTotal: 0,
            fetchedAt: 1_735_000_000_000
          })
        },
        populateAvatarSlot: () => {},
        onFocusBot: () => {},
        onFocusBotChat: () =>
          new Promise<FocusResult>((resolve) => {
            resolveFocus = resolve
          }),
        onFocusWorker: () => {},
        onFocusNeedsYou: () => {},
        onFocusPeerCollab: () => {},
        onOpenSquadView: () => {},
        findOriginCardElement: () => origin as unknown as HTMLElement,
        prefersReducedMotion: () => true
      })

      ctrl.open(bot, origin as unknown as HTMLElement)
      await new Promise((r) => setTimeout(r, 20))
      assert.equal(ctrl.getState().activeTab, 'tasks')

      // Silent patch transitions bot from running -> empty standby: MUST NOT hijack user off Tasks tab!
      bot = makeBot({ state: 'idle', inProgressCount: 0 })
      detailState = makeDetail({ state: 'idle', inProgressItems: [] })
      ctrl.onBotPatched(bot)
      await new Promise((r) => setTimeout(r, 20))
      assert.equal(ctrl.getState().activeTab, 'tasks', 'Silent patch must not hijack active Tasks tab')

      // Switch to Chats tab; verify English fallback title localization ('主對話' -> 'Home', no duplicate source tag)
      const chatsTab = host.walk((e) => e.getAttribute('role') === 'tab')[1]
      chatsTab.dispatch('click')
      const initialRow = host.querySelector('.bf-chat-row')!
      assert.equal(initialRow.querySelector('.bf-chat-title')?.textContent, 'Home')
      assert.equal(initialRow.querySelector('.bf-chat-source'), null)

      // Start clicking row main button (in-flight focus), then trigger history re-render that replaces row DOM node
      initialRow.querySelector('.bf-chat-main')!.dispatch('click')
      const histToggle = host.querySelector('.bf-chat-history-toggle')!
      histToggle.dispatch('click')
      resolveHistory({
        ok: true,
        botId: bot.id,
        openChats,
        closedChats: [],
        openTotal: 1,
        closedTotal: 0,
        fetchedAt: 1_735_000_000_000
      })
      await new Promise((r) => setTimeout(r, 15))
      const liveRowBeforeFail = host.querySelector('.bf-chat-row')!
      assert.notEqual(liveRowBeforeFail, initialRow)
      assert.equal(liveRowBeforeFail.getAttribute('aria-busy'), 'true')

      // Focus fails -> detached-row guard re-renders live row and clears aria-busy & '…'
      resolveFocus({ ok: false, method: 'none', error: 'fail' })
      await new Promise((r) => setTimeout(r, 15))
      const liveRowAfterFail = host.querySelector('.bf-chat-row')!
      assert.equal(liveRowAfterFail.getAttribute('aria-busy'), null)
      assert.equal(liveRowAfterFail.classList.contains('is-opening'), false)
      assert.equal(liveRowAfterFail.querySelector('.bf-chat-arrow')?.textContent, '↗')

      ctrl.close()
      await new Promise((r) => setTimeout(r, 160))
    } finally {
      g.document = prev.doc
      g.window = prev.win
      g.requestAnimationFrame = prev.raf
      g.cancelAnimationFrame = prev.craf
      g.HTMLElement = prev.el
    }
  })

  it('Item 943 supplementary: focus:false skips workspace.open fallback, batch partial reasons expand, >100 cap label, single refusal flash + tooltip & keyboard focus recovery', async () => {
    const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'orca-fleet-bcu-943-')))
    const botDir = path.join(root, 'hygiene-bot')
    fs.mkdirSync(botDir, { recursive: true })
    fs.writeFileSync(path.join(botDir, 'bot.json'), JSON.stringify({ name: 'Hygiene Bot', agent: 'codex' }))

    let workspaceOpenCount = 0
    const rpcs = new Map<string, (input: unknown, ctx: unknown) => unknown>()
    const noop = { dispose() {} }
    const orca = {
      api: { major: 1, minor: 10 },
      grantedCapabilities: ['workspace:read', 'workspace:write', 'agent:read', 'storage:own'],
      log() {},
      commands: { register: () => noop },
      hooks: { on: () => noop },
      events: { on: () => noop },
      panels: { handle: (n: string, fn: (i: unknown, c: unknown) => unknown) => { rpcs.set(n, fn); return noop }, post() {} },
      storage: { get: async () => null, set: async () => {}, delete: async () => {}, keys: async () => [], onDidChange: () => noop },
      settings: { get: async () => ({}), set: async () => {}, onDidChange: () => noop },
      secrets: { get: async () => null, set: async () => {}, delete: async () => {} },
      host: {
        has: (m: string) => ['workspace.list', 'workspace.open', 'agents.list', 'terminal.focus'].includes(m),
        call: async (m: string) => {
          if (m === 'workspace.list') {
            return {
              workspaces: [{ id: 'folder:hygiene-bot', kind: 'folder', name: 'Hygiene Bot', path: botDir, branch: null, hostId: 'local' }],
              truncated: false,
              statusTruncated: false
            }
          }
          if (m === 'workspace.open') {
            workspaceOpenCount += 1
            return { opened: true }
          }
          return { agents: [] }
        }
      }
    } as unknown as OrcaWorkerApi

    const engine = new FleetEngine(orca, {
      botsRoot: root,
      enableWatchers: false,
      reconcileIntervalMs: 60_000,
      cliExecFn: async (args) => {
        if (args[0] === 'bot' && args[1] === 'chats' && args[2] === 'open') {
          return { ok: false }
        }
        return { ok: true, result: { worktrees: [], workers: [], messages: [], items: [] } }
      }
    })

    try {
      await engine.start()
      const ctx = { panel: { id: 'p-943', surface: 'panel', contributionId: 'fleet' }, signal: new AbortController().signal }
      const snap = (await rpcs.get('fleet.connect')!({ visible: true }, ctx)) as { bots: FleetBotNode[] }
      const bot = snap.bots[0]
      const res = (await rpcs.get('fleet.focusBotChat')!(
        { botId: bot.id, chatId: '11111111-2222-4333-8444-555555555555', focus: false },
        ctx
      )) as FocusResult
      assert.equal(res.ok, false)
      assert.equal(workspaceOpenCount, 0, 'focus:false reopen must never steal focus via workspace.open fallback')
    } finally {
      engine.dispose()
      fs.rmSync(root, { recursive: true, force: true })
    }

    // Panel UI: >100 cap confirm title, partial batch reasons expand, single refusal flash + other tooltip, keyboard focus recovery
    const g = globalThis as Record<string, unknown>
    const prev = { doc: g.document, win: g.window, raf: g.requestAnimationFrame, craf: g.cancelAnimationFrame, el: g.HTMLElement, active: g.__fakeActiveElement }
    g.HTMLElement = FakeEl
    g.requestAnimationFrame = (cb: () => void) => { cb(); return 1 }
    g.cancelAnimationFrame = () => {}
    g.window = { getSelection: () => ({ toString: () => '' }) }
    g.document = {
      createElement: (t: string) => new FakeEl(t),
      createElementNS: (_ns: string, t: string) => new FakeEl(t),
      createDocumentFragment: () => new FakeEl('#FRAGMENT'),
      createTextNode: (txt: string) => Object.assign(new FakeEl('#TEXT'), { textContent: txt }),
      get activeElement() { return g.__fakeActiveElement ?? null }
    }

    try {
      const bot = makeBot()
      const host = new FakeEl('div')
      const origin = new FakeEl('div')
      let openChats = Array.from({ length: 105 }, (_, i) => ({
        id: `idle-${String(i + 1).padStart(3, '0')}`,
        title: `閒置視窗 ${i + 1}`,
        summary: '待整理',
        isFallbackTitle: false,
        state: 'idle' as const,
        home: false,
        homeOf: null,
        closed: false,
        source: 'side' as const,
        lastActivityAt: 1_735_000_000_000 - i * 1_000
      }))

      let nextCloseMode: 'partial' | 'refused_other' | 'ok' = 'partial'
      const ctrl = new CardDetailController(host as unknown as HTMLElement, {
        getViewportSize: () => ({ width: 380, height: 520 }),
        getShellRect: () => ({ left: 0, top: 0, width: 380, height: 520, right: 380, bottom: 520 }) as DOMRect,
        getLocaleAndMsg: () => ({ locale: 'zh-TW', msg: getMessages('zh-TW') }),
        getBotById: (id) => (id === bot.id ? bot : undefined),
        getGroupById: () => ({ id: 'grp-project', name: '專案維護', order: 1, isCustom: false }),
        getSquadGraph: () => buildSquadGraph([bot]),
        fetchBotDetail: async () => makeDetail(),
        fetchBotChats: async (botId) => ({
          ok: true,
          botId,
          canCloseChats: true,
          openChats,
          closedChats: [],
          openTotal: openChats.length,
          closedTotal: 0,
          fetchedAt: 1_735_000_000_000
        }),
        onCloseBotChats: async (botId, chatIds) => {
          if (nextCloseMode === 'partial') {
            const closedIds = chatIds.slice(0, chatIds.length - 1)
            const refusedId = chatIds[chatIds.length - 1]
            const closedSet = new Set(closedIds)
            openChats = openChats.filter((c) => !closedSet.has(c.id))
            return {
              ok: true,
              botId,
              closedIds,
              refused: [{ id: refusedId, reason: 'pane is focused in workspace', category: 'viewing' }],
              chats: {
                ok: true,
                botId,
                canCloseChats: true,
                openChats,
                closedChats: [],
                openTotal: openChats.length,
                closedTotal: 0,
                fetchedAt: 1_735_000_000_000
              }
            }
          }
          if (nextCloseMode === 'refused_other') {
            return {
              ok: true,
              botId,
              closedIds: [],
              refused: [{ id: chatIds[0], reason: 'custom lock 42', category: 'other' }]
            }
          }
          const closedSet = new Set(chatIds)
          openChats = openChats.filter((c) => !closedSet.has(c.id))
          return {
            ok: true,
            botId,
            closedIds: [...chatIds],
            refused: [],
            chats: {
              ok: true,
              botId,
              canCloseChats: true,
              openChats,
              closedChats: [],
              openTotal: openChats.length,
              closedTotal: 0,
              fetchedAt: 1_735_000_000_000
            }
          }
        },
        populateAvatarSlot: () => {},
        onFocusBot: () => {},
        onFocusBotChat: async () => ({ ok: true, method: 'bot.chats.open' }),
        onFocusWorker: () => {},
        onFocusNeedsYou: () => {},
        onFocusPeerCollab: () => {},
        onOpenSquadView: () => {},
        findOriginCardElement: () => origin as unknown as HTMLElement,
        prefersReducedMotion: () => true
      })

      ctrl.open(bot, origin as unknown as HTMLElement)
      await new Promise((r) => setTimeout(r, 25))

      // >100 idle cap confirm title
      host.querySelector('.bf-chat-cleanup-btn')!.dispatch('click')
      const confirmText = host.querySelector('.bf-chat-confirm-text')?.textContent ?? ''
      assert.ok(confirmText.includes('100') && confirmText.includes('105'), `Expected capped confirm label, got: ${confirmText}`)

      // Execute partial batch close -> expand reasons list
      host.querySelector('.bf-chat-confirm-ok')!.dispatch('click')
      await new Promise((r) => setTimeout(r, 20))
      const viewReasonsBtn = host.querySelector('.bf-detail-feedback-action')!
      assert.ok(viewReasonsBtn)
      viewReasonsBtn.dispatch('click')
      assert.ok(host.querySelector('.bf-detail-feedback-reasons'), 'Clicking View reasons must render reasons list')

      // Single close refused with category 'other' -> tooltip preserves raw reason + amber flash
      nextCloseMode = 'refused_other'
      host.querySelectorAll('.bf-chat-close-btn')[0].dispatch('click')
      await new Promise((r) => setTimeout(r, 20))
      const fb = host.querySelector('.bf-detail-feedback')!
      assert.equal(fb.title, 'custom lock 42')
      assert.equal(host.querySelector('.bf-chat-row')?.classList.contains('is-refused-flash'), true)

      // Keyboard-triggered single close (detail === 0) recovers focus to next .bf-chat-main
      nextCloseMode = 'ok'
      host.querySelectorAll('.bf-chat-close-btn')[0].dispatch('click', { detail: 0 })
      await new Promise((r) => setTimeout(r, 20))
      const firstRemainingMain = host.querySelector('.bf-chat-main')
      assert.equal(g.__fakeActiveElement, firstRemainingMain, 'Keyboard single close must move focus to next .bf-chat-main')

      ctrl.close()
      await new Promise((r) => setTimeout(r, 160))
    } finally {
      g.document = prev.doc
      g.window = prev.win
      g.requestAnimationFrame = prev.raf
      g.cancelAnimationFrame = prev.craf
      g.HTMLElement = prev.el
      g.__fakeActiveElement = prev.active
    }
  })

  it('PR review R2 regressions: chatsFetchSeq race, collapsed history cache invalidation on close/reopen, 12-chat filter bar threshold crossing & running worker refusal category', async () => {
    // 4. running worker refusal must classify as open_work (not shadowed by active)
    assert.equal(classifyBotChatCloseRefusal('has a running worker'), 'open_work')
    assert.equal(classifyBotChatCloseRefusal('chat has running workers'), 'open_work')
    assert.equal(classifyBotChatCloseRefusal('agent is currently running'), 'active')
    assert.equal(classifyBotChatCloseRefusal('worker is still working on this thread'), 'active')

    const g = globalThis as Record<string, unknown>
    const prev = { doc: g.document, win: g.window, raf: g.requestAnimationFrame, craf: g.cancelAnimationFrame, el: g.HTMLElement, active: g.__fakeActiveElement }
    g.HTMLElement = FakeEl
    g.requestAnimationFrame = (cb: () => void) => { cb(); return 1 }
    g.cancelAnimationFrame = () => {}
    g.window = { getSelection: () => ({ toString: () => '' }) }
    g.document = {
      createElement: (t: string) => new FakeEl(t),
      createElementNS: (_ns: string, t: string) => new FakeEl(t),
      createDocumentFragment: () => new FakeEl('#FRAGMENT'),
      createTextNode: (txt: string) => Object.assign(new FakeEl('#TEXT'), { textContent: txt }),
      get activeElement() { return g.__fakeActiveElement ?? null }
    }

    try {
      const bot = makeBot()
      const host = new FakeEl('div')
      const origin = new FakeEl('div')

      let openChats = Array.from({ length: 12 }, (_, i) => ({
        id: `open-t-${String(i + 1).padStart(2, '0')}`,
        title: i === 0 ? '目標視窗一號' : `閒置視窗 ${i + 1}`,
        summary: '待處理',
        isFallbackTitle: false,
        state: 'idle' as const,
        home: false,
        homeOf: null,
        closed: false,
        source: 'side' as const,
        lastActivityAt: 1_735_000_000_000 - i * 1_000
      }))
      let closedChats: Array<{
        id: string
        title: string
        summary: string
        isFallbackTitle: boolean
        state: 'ended'
        home: boolean
        homeOf: null
        closed: boolean
        source: 'side'
        lastActivityAt: number
      }> = []

      let pendingStaleFetchResolve: ((res: FleetBotChatsResponse) => void) | null = null
      let holdNextHistoryFetch = false
      const includeClosedFetchLog: boolean[] = []

      const makeResp = (includeClosed: boolean): FleetBotChatsResponse => ({
        ok: true,
        botId: bot.id,
        canCloseChats: true,
        openChats: [...openChats],
        closedChats: includeClosed ? [...closedChats] : [],
        openTotal: openChats.length,
        closedTotal: includeClosed ? closedChats.length : 0,
        fetchedAt: 1_735_000_000_000
      })

      const ctrl = new CardDetailController(host as unknown as HTMLElement, {
        getViewportSize: () => ({ width: 380, height: 520 }),
        getShellRect: () => ({ left: 0, top: 0, width: 380, height: 520, right: 380, bottom: 520 }) as DOMRect,
        getLocaleAndMsg: () => ({ locale: 'zh-TW', msg: getMessages('zh-TW') }),
        getBotById: (id) => (id === bot.id ? bot : undefined),
        getGroupById: () => ({ id: 'grp-project', name: '專案維護', order: 1, isCustom: false }),
        getSquadGraph: () => buildSquadGraph([bot]),
        fetchBotDetail: async () => makeDetail(),
        fetchBotChats: (_botId, includeClosed) => {
          const inc = Boolean(includeClosed)
          includeClosedFetchLog.push(inc)
          if (holdNextHistoryFetch && inc) {
            holdNextHistoryFetch = false
            return new Promise<FleetBotChatsResponse>((resolve) => {
              pendingStaleFetchResolve = resolve
            })
          }
          return Promise.resolve(makeResp(inc))
        },
        onCloseBotChats: async (botId, chatIds, includeClosed) => {
          const closedSet = new Set(chatIds)
          const moved = openChats
            .filter((c) => closedSet.has(c.id))
            .map((c) => ({ ...c, closed: true, state: 'ended' as const }))
          openChats = openChats.filter((c) => !closedSet.has(c.id))
          closedChats = [...moved, ...closedChats]
          return {
            ok: true,
            botId,
            closedIds: [...chatIds],
            refused: [],
            chats: makeResp(Boolean(includeClosed))
          }
        },
        populateAvatarSlot: () => {},
        onFocusBot: () => {},
        onFocusBotChat: async (_botId, chatId, options) => {
          if (options?.focus === false) {
            const target = closedChats.find((c) => c.id === chatId)
            if (target) {
              closedChats = closedChats.filter((c) => c.id !== chatId)
              openChats = [{ ...target, closed: false, state: 'idle' }, ...openChats]
            }
          }
          return { ok: true, method: 'bot.chats.open' }
        },
        onFocusWorker: () => {},
        onFocusNeedsYou: () => {},
        onFocusPeerCollab: () => {},
        onOpenSquadView: () => {},
        findOriginCardElement: () => origin as unknown as HTMLElement,
        prefersReducedMotion: () => true
      })

      ctrl.open(bot, origin as unknown as HTMLElement)
      await new Promise((r) => setTimeout(r, 25))

      // 3A. Initially 12 open chats -> filter bar MUST be mounted
      assert.ok(host.querySelector('.bf-chat-filter-bar'), 'Expected filter bar at 12 open chats')
      const filterInput = host.querySelector('.bf-chat-filter-input')!
      filterInput.value = '目標視窗一號'
      filterInput.dispatch('input')
      assert.equal(host.querySelector('.bf-chat-cleanup-btn'), null, 'Query hides cleanup button')

      // 1. Trigger slow in-flight history fetch, then immediately close the filtered chat (12 -> 11)
      const staleSnapshot = makeResp(true)
      holdNextHistoryFetch = true
      host.querySelector('.bf-chat-history-toggle')!.dispatch('click')
      assert.ok(pendingStaleFetchResolve, 'Slow history fetch should be in-flight')

      // Close chat while history fetch is in-flight
      host.querySelector('.bf-chat-close-btn')!.dispatch('click')
      await new Promise((r) => setTimeout(r, 20))

      // 3B. Dropping 12 -> 11 must remove .bf-chat-filter-bar, clear chatsQuery, and restore cleanup button!
      assert.equal(host.querySelector('.bf-chat-filter-bar'), null, 'Filter bar must unmount below 12 chats')
      assert.equal(ctrl.getState().chatsQuery, '', 'chatsQuery must clear when filter bar unmounts')
      assert.ok(host.querySelector('.bf-chat-cleanup-btn'), 'Cleanup button must reappear after query clears')

      // Now stale in-flight fetch resolves with old 12 openChats -> chatsFetchSeq MUST drop it so closed chat does NOT resurrect!
      pendingStaleFetchResolve!(staleSnapshot)
      await new Promise((r) => setTimeout(r, 20))
      assert.equal(host.querySelector('.bf-chat-filter-bar'), null, 'Stale fetch must not resurrect closed chat or filter bar')
      const chatsTabAfterClose = host.querySelector('[data-detail-tab="chats"]')!
      assert.equal(chatsTabAfterClose.getAttribute('aria-label')?.includes('11'), true, 'Chats tab aria-label must reflect 11 open chats without stale resurrection')

      // 3C. Lightweight reopen (11 -> 12) must re-mount .bf-chat-filter-bar AND invalidate collapsed history cache
      // Collapse history first
      host.querySelector('.bf-chat-history-toggle')!.dispatch('click')
      assert.equal(ctrl.getState().closedHistoryExpanded, false)

      host.querySelector('.bf-detail-feedback-undo')!.dispatch('click')
      await new Promise((r) => setTimeout(r, 25))
      assert.ok(host.querySelector('.bf-chat-filter-bar'), 'Crossing upward 11 -> 12 must re-mount filter bar')
      assert.equal(ctrl.getState().closedHistoryLoaded, false, 'Reopen while history collapsed must invalidate closedHistoryLoaded')

      // 2. Expand history (loads & sets closedHistoryLoaded=true), collapse it, then batch close 12 chats -> click "View history" must re-fetch includeClosed:true!
      host.querySelector('.bf-chat-history-toggle')!.dispatch('click')
      await new Promise((r) => setTimeout(r, 20))
      assert.equal(ctrl.getState().closedHistoryLoaded, true)
      host.querySelector('.bf-chat-history-toggle')!.dispatch('click')
      assert.equal(ctrl.getState().closedHistoryExpanded, false)

      const incBeforeBatch = includeClosedFetchLog.filter(Boolean).length
      host.querySelector('.bf-chat-cleanup-btn')!.dispatch('click')
      host.querySelector('.bf-chat-confirm-ok')!.dispatch('click')
      await new Promise((r) => setTimeout(r, 25))

      assert.equal(ctrl.getState().closedHistoryLoaded, false, 'Batch close while history collapsed must invalidate closedHistoryLoaded')
      const viewHistoryBtn = host.querySelector('.bf-detail-feedback-action')!
      assert.ok(viewHistoryBtn)
      viewHistoryBtn.dispatch('click')
      await new Promise((r) => setTimeout(r, 25))

      const incAfterBatch = includeClosedFetchLog.filter(Boolean).length
      assert.equal(incAfterBatch, incBeforeBatch + 1, 'Clicking View history after collapsed close must re-fetch includeClosed:true')
      assert.ok(host.getFullText().includes('目標視窗一號'), 'Newly closed chat must appear in refreshed history')

      ctrl.close()
      await new Promise((r) => setTimeout(r, 160))
    } finally {
      g.document = prev.doc
      g.window = prev.win
      g.requestAnimationFrame = prev.raf
      g.cancelAnimationFrame = prev.craf
      g.HTMLElement = prev.el
      g.__fakeActiveElement = prev.active
    }
  })
})
