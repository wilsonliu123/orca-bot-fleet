import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { describe, it } from 'node:test'
import { UNCATEGORIZED_GROUP_ID } from './grouping.ts'
import {
  BotFleetApp,
  computeOffViewportDirection,
  computeStandbyColumns
} from './panel/app.ts'
import { CardDetailController, deriveAttributePills } from './panel/card-detail.ts'
import { MESSAGES, SUPPORTED_LOCALES, getMessages } from './panel/i18n.ts'
import { buildSquadGraph } from './panel/squad-stage.ts'
import {
  createAlertTriangleSvg,
  createBroomCleanSvg,
  createChatBubbleSvg,
  createCheckDoubleSvg,
  createHistoryUndoSvg,
  createHomeChatSvg,
  createInfoCircleSvg,
  createOrganizeGridSvg,
  createReplyAssistSvg,
  createStandbyIconSvg,
  createWindowsStackSvg
} from './panel/svg-icons.ts'
import type {
  FleetBotChatItem,
  FleetBotDetail,
  FleetBotNode,
  FleetGroup,
  FleetRecentCompletion
} from './protocol.ts'

const SRC_DIR = path.dirname(new URL(import.meta.url).pathname)
const SAMPLE_PNG_DATA_URL =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII='

function makeBot(overrides: Partial<FleetBotNode> = {}): FleetBotNode {
  return {
    id: overrides.id ?? 'bot-a',
    dirName: overrides.dirName ?? 'bot-a',
    name: overrides.name ?? 'Bot A',
    agent: overrides.agent ?? 'antigravity',
    workspaceListId: overrides.workspaceListId ?? 'ws-a',
    path: overrides.path ?? '/bots/a',
    avatarKey: overrides.avatarKey ?? null,
    avatarColor: overrides.avatarColor ?? '#3b82f6',
    groupId: overrides.groupId ?? UNCATEGORIZED_GROUP_ID,
    groupLocked: overrides.groupLocked ?? false,
    state: overrides.state ?? 'idle',
    unread: overrides.unread ?? false,
    needsYouCount: overrides.needsYouCount ?? 0,
    needsYouItems: overrides.needsYouItems ?? [],
    waitingCount: overrides.waitingCount ?? 0,
    plannedCount: overrides.plannedCount ?? 0,
    inProgressCount: overrides.inProgressCount ?? 0,
    waitingLabel: overrides.waitingLabel ?? null,
    peerEdges: overrides.peerEdges ?? [],
    runningWorkerCount: overrides.runningWorkerCount ?? 0,
    workers: overrides.workers ?? [],
    lastActivityAt: overrides.lastActivityAt ?? Date.now(),
    justFinishedAt: overrides.justFinishedAt ?? null,
    specialty: overrides.specialty ?? '負責維護核心插件與自動化驗證'
  }
}

function makeCompletion(overrides: Partial<FleetRecentCompletion> = {}): FleetRecentCompletion {
  return {
    id: overrides.id ?? 'c-1',
    botId: overrides.botId ?? 'bot-pr',
    botName: overrides.botName ?? 'PR 审查员',
    groupId: overrides.groupId ?? UNCATEGORIZED_GROUP_ID,
    completedAt: overrides.completedAt ?? Date.now() - 60_000,
    summary: overrides.summary ?? '完成安全與效能複檢',
    chatId: overrides.chatId ?? 'chat-1',
    prLink: overrides.prLink ?? null,
    branch: overrides.branch ?? null,
    outcome: overrides.outcome ?? 'success',
    origin: overrides.origin ?? 'worker',
    readAt: overrides.readAt === undefined ? null : overrides.readAt
  }
}

class FakeClassList {
  private set = new Set<string>()
  add(...tokens: string[]): void {
    for (const t of tokens) if (t) this.set.add(t)
  }
  remove(...tokens: string[]): void {
    for (const t of tokens) this.set.delete(t)
  }
  toggle(token: string, force?: boolean): boolean {
    if (force === undefined) {
      if (this.set.has(token)) {
        this.set.delete(token)
        return false
      }
      this.set.add(token)
      return true
    }
    if (force) this.set.add(token)
    else this.set.delete(token)
    return force
  }
  contains(token: string): boolean {
    return this.set.has(token)
  }
  toArray(): string[] {
    return [...this.set]
  }
  setFromString(raw: string): void {
    this.set = new Set(raw.split(/\s+/).filter(Boolean))
  }
}

class FakeElement {
  readonly tagName: string
  id = ''
  type = ''
  value = ''
  title = ''
  placeholder = ''
  disabled = false
  hidden = false
  tabIndex = 0
  scrollTop = 0
  scrollHeight = 200
  clientHeight = 200
  isConnected = true
  private _text = ''
  readonly classList = new FakeClassList()
  readonly style: Record<string, string> = {
    setProperty: ((k: string, v: string) => {
      ;(this.style as Record<string, string>)[k] = v
    }) as unknown as string
  }
  readonly dataset: Record<string, string> = {}
  readonly attrs = new Map<string, string>()
  children: FakeElement[] = []
  parentElement: FakeElement | null = null
  listeners = new Map<string, Array<(ev: unknown) => void>>()
  customRect: { left: number; top: number; right: number; bottom: number; width: number; height: number } | null = null

  constructor(tag: string) {
    this.tagName = tag.toUpperCase()
  }

  get className(): string {
    return this.classList.toArray().join(' ')
  }
  set className(val: string) {
    this.classList.setFromString(val)
  }

  get textContent(): string {
    if (this.children.length === 0) return this._text
    return this._text + this.children.map((c) => c.textContent).join('')
  }
  set textContent(val: string) {
    this._text = val
    this.children = []
  }

  setAttribute(k: string, v: string): void {
    this.attrs.set(k, v)
    if (k === 'id') this.id = v
    if (k === 'class') this.className = v
  }
  getAttribute(k: string): string | null {
    return this.attrs.get(k) ?? null
  }
  removeAttribute(k: string): void {
    this.attrs.delete(k)
  }
  appendChild<T extends FakeElement>(child: T): T {
    if (child.tagName === '#FRAGMENT') {
      for (const grand of child.children) {
        grand.parentElement = this
        this.children.push(grand)
      }
      child.children = []
      return child
    }
    child.parentElement = this
    this.children.push(child)
    return child
  }
  replaceChildren(...nodes: FakeElement[]): void {
    this.children = []
    this._text = ''
    for (const n of nodes) this.appendChild(n)
  }
  remove(): void {
    if (!this.parentElement) return
    this.parentElement.children = this.parentElement.children.filter((c) => c !== this)
    this.parentElement = null
  }
  contains(node: FakeElement | null): boolean {
    if (!node) return false
    let cur: FakeElement | null = node
    while (cur) {
      if (cur === this) return true
      cur = cur.parentElement
    }
    return false
  }
  addEventListener(type: string, fn: (ev: unknown) => void): void {
    const arr = this.listeners.get(type) ?? []
    arr.push(fn)
    this.listeners.set(type, arr)
  }
  removeEventListener(type: string, fn: (ev: unknown) => void): void {
    const arr = this.listeners.get(type)
    if (!arr) return
    this.listeners.set(
      type,
      arr.filter((f) => f !== fn)
    )
  }
  closest(selector: string): FakeElement | null {
    let cur: FakeElement | null = this
    while (cur) {
      if (cur.matches(selector)) return cur
      cur = cur.parentElement
    }
    return null
  }
  dispatchEventWithBubble(type: string, extra: Record<string, unknown> = {}): void {
    let stopped = false
    const ev = {
      target: this,
      currentTarget: this,
      preventDefault() {},
      stopPropagation() {
        stopped = true
      },
      ...extra
    }
    let cur: FakeElement | null = this
    while (cur && !stopped) {
      ev.currentTarget = cur
      for (const fn of cur.listeners.get(type) ?? []) {
        fn(ev)
      }
      cur = cur.parentElement
    }
  }
  dispatchClick(): void {
    this.dispatchEventWithBubble('click')
  }
  focus(): void {
    ;(globalThis as Record<string, unknown>).__fakeActiveElement = this
  }
  getBoundingClientRect(): DOMRect {
    const r = this.customRect ?? { left: 0, top: 0, right: 380, bottom: 720, width: 380, height: 720 }
    return { ...r, x: r.left, y: r.top, toJSON: () => ({}) } as DOMRect
  }
  matches(selector: string): boolean {
    const cleaned = selector.replace(/:not\(\[disabled\]\)/g, '')
    if (cleaned !== selector && this.disabled) return false
    if (cleaned.startsWith('#')) return this.id === cleaned.slice(1)
    if (cleaned.startsWith('.')) return this.classList.contains(cleaned.slice(1))
    const attrMatch = cleaned.match(/^\[([^=\]]+)(?:="([^"]*)")?\]$/)
    if (attrMatch) {
      const attrName = attrMatch[1]
      let val = this.getAttribute(attrName)
      if (val === null && attrName.startsWith('data-')) {
        const camel = attrName.slice(5).replace(/-([a-z])/g, (_, ch: string) => ch.toUpperCase())
        if (camel in this.dataset) val = this.dataset[camel]
      }
      return attrMatch[2] === undefined ? val !== null : val === attrMatch[2]
    }
    return this.tagName === cleaned.toUpperCase()
  }
  querySelector(selector: string): FakeElement | null {
    return this.querySelectorAll(selector)[0] ?? null
  }
  querySelectorAll(selector: string): FakeElement[] {
    const parts = selector.split(',').map((s) => s.trim())
    const out: FakeElement[] = []
    const walk = (node: FakeElement) => {
      for (const ch of node.children) {
        if (parts.some((p) => ch.matches(p))) out.push(ch)
        walk(ch)
      }
    }
    walk(this)
    return out
  }
}

function installFakeDom() {
  const g = globalThis as Record<string, unknown>
  const prev = {
    doc: g.document,
    win: g.window,
    raf: g.requestAnimationFrame,
    craf: g.cancelAnimationFrame,
    el: g.HTMLElement,
    inputEl: g.HTMLInputElement,
    ro: g.ResizeObserver,
    orca: g.orca,
    active: g.__fakeActiveElement
  }
  const docEl = new FakeElement('html')
  ;(docEl as unknown as { lang: string }).lang = 'zh-TW'
  g.HTMLElement = FakeElement
  g.HTMLInputElement = class FakeHtmlInputElement {}
  g.requestAnimationFrame = (cb: () => void) => {
    cb()
    return 1
  }
  g.cancelAnimationFrame = () => {}
  g.ResizeObserver = class {
    observe(): void {}
    disconnect(): void {}
  }
  g.window = {
    innerWidth: 380,
    innerHeight: 720,
    addEventListener() {},
    removeEventListener() {},
    matchMedia: () => ({ matches: true, addEventListener() {} }),
    getSelection: () => ({ toString: () => '' })
  }
  g.document = {
    documentElement: docEl,
    visibilityState: 'visible',
    createElement: (tag: string) => new FakeElement(tag),
    createElementNS: (_ns: string, tag: string) => new FakeElement(tag),
    createDocumentFragment: () => new FakeElement('#FRAGMENT'),
    createTextNode: (t: string) => {
      const n = new FakeElement('#TEXT')
      n.textContent = t
      return n
    },
    addEventListener() {},
    removeEventListener() {},
    get activeElement() {
      return g.__fakeActiveElement ?? null
    }
  }
  return () => {
    g.document = prev.doc
    g.window = prev.win
    g.requestAnimationFrame = prev.raf
    g.cancelAnimationFrame = prev.craf
    g.HTMLElement = prev.el
    g.HTMLInputElement = prev.inputEl
    g.ResizeObserver = prev.ro
    g.orca = prev.orca
    g.__fakeActiveElement = prev.active
  }
}

describe('Item 983: Icon-as-Language (Zero Prose Clutter) & Bidirectional Peer Spotlight', () => {
  it('1. Concrete monochrome SVG icon library provides distinct 24x24 currentColor aria-hidden silhouettes', () => {
    const restore = installFakeDom()
    try {
      const builders = [
        createWindowsStackSvg('i-win'),
        createAlertTriangleSvg('i-err'),
        createReplyAssistSvg('i-in'),
        createHomeChatSvg('i-home'),
        createBroomCleanSvg('i-broom'),
        createCheckDoubleSvg('i-chk2'),
        createStandbyIconSvg('i-sb'),
        createInfoCircleSvg('i-info'),
        createChatBubbleSvg('i-chat'),
        createHistoryUndoSvg('i-hist'),
        createOrganizeGridSvg('i-org')
      ]
      const signatures = new Set<string>()
      for (const svg of builders) {
        const el = svg as unknown as FakeElement
        assert.equal(el.getAttribute('viewBox'), '0 0 24 24')
        assert.ok(
          el.getAttribute('stroke') === 'currentColor' || el.getAttribute('fill') === 'currentColor',
          'SVG icon must inherit currentColor'
        )
        assert.equal(el.getAttribute('aria-hidden'), 'true')
        const sig = el.children
          .map((c) => `${c.tagName}:${c.getAttribute('d') ?? ''}:${c.getAttribute('x') ?? ''}:${c.getAttribute('cx') ?? ''}`)
          .join('|')
        assert.ok(sig.length > 0, 'Every SVG icon must contain vector primitives')
        assert.equal(signatures.has(sig), false, `Duplicate SVG silhouette detected: ${sig}`)
        signatures.add(sig)
      }
    } finally {
      restore()
    }
  })

  it('2. Responsive standby columns (1/2/3), off-viewport direction helper, and 11-locale protected home key', () => {
    assert.equal(computeStandbyColumns(340), 1)
    assert.equal(computeStandbyColumns(459), 1)
    assert.equal(computeStandbyColumns(460), 2)
    assert.equal(computeStandbyColumns(719), 2)
    assert.equal(computeStandbyColumns(720), 3)
    assert.equal(computeStandbyColumns(960), 3)

    const vp = { top: 40, bottom: 680, height: 640 }
    assert.equal(computeOffViewportDirection({ top: -100, bottom: 30, height: 130 }, vp), 'above')
    assert.equal(computeOffViewportDirection({ top: 700, bottom: 740, height: 40 }, vp), 'below')
    assert.equal(computeOffViewportDirection({ top: 120, bottom: 160, height: 40 }, vp), 'visible')

    for (const locale of SUPPORTED_LOCALES) {
      const m = MESSAGES[locale]
      assert.ok(
        typeof m.detailChatsProtectedHome === 'string' && m.detailChatsProtectedHome.trim().length > 0,
        `${locale} must define non-empty detailChatsProtectedHome`
      )
    }

    // Engine pill removed from deriveAttributePills
    const customGrp: FleetGroup = { id: 'grp-core', name: 'Core Team', order: 0, isCustom: true }
    assert.deepEqual(deriveAttributePills(makeBot({ agent: 'antigravity' }), customGrp, 'en'), ['Core Team'])
    assert.deepEqual(
      deriveAttributePills(makeBot({ agent: 'claude' }), { id: UNCATEGORIZED_GROUP_ID, name: '未分類', order: 99, isCustom: false, isSystemDefault: true }, 'zh-TW'),
      []
    )
  })

  it('3. Main deck DOM: zero .bf-standby-sub, single-window quiet [❐] vs multi-window [❐ N], unread check count, collab mini-avatars, bidirectional Hover/Focus Spotlight (active<->active & active<->standby) & Edge Peer Beacon', async () => {
    const restore = installFakeDom()
    const now = Date.now()
    const mockSnapshot = {
      seq: 1,
      generatedAt: now,
      groups: [{ id: UNCATEGORIZED_GROUP_ID, name: '未分類', order: 99, isCustom: false, isSystemDefault: true }],
      bots: [
        makeBot({
          id: 'bot-lead',
          name: 'orca pluginer',
          avatarKey: 'lead.png',
          state: 'running_needs_you',
          needsYouCount: 3,
          needsYouItems: [
            { uid: 'ny-1', number: 1, title: '核准重設計', question: '套用圖標化與雙向點亮？', chatId: 'c1', chatKind: 'item', prLink: null },
            { uid: 'ny-2', number: 2, title: '確認降噪', question: '透明度 0.82？', chatId: 'c2', chatKind: 'item', prLink: null },
            { uid: 'ny-3', number: 3, title: '第三筆', question: 'Q3？', chatId: 'c3', chatKind: 'item', prLink: null }
          ],
          runningWorkerCount: 1,
          workers: [
            {
              id: 'w-1', workspaceListId: 'ws-1', worktreeId: 'wt-1', path: '/w/1', name: 'w1',
              repo: 'repo', branch: 'feat', agent: 'antigravity', state: 'working', taskTitle: '實作圖標化',
              terminalId: 't1', dispatchId: 'd1', taskId: 'tk1', prLink: null, lastActivityAt: now
            }
          ],
          peerEdges: [
            { peerBotId: 'bot-active-peer', peerBotName: 'PR 审查员', direction: 'outbound', kind: 'pending', targetChatId: 'c-col-1', topicShort: '審查路線 A' },
            { peerBotId: 'bot-standby-peer', peerBotName: 'UI/UX 设计师', direction: 'outbound', kind: 'pending', targetChatId: 'c-col-2', topicShort: '對齊間距' },
            { peerBotId: 'bot-offscreen', peerBotName: '遠端發佈員', direction: 'outbound', kind: 'pending', targetChatId: 'c-col-3', topicShort: '發版檢查' },
            { peerBotId: 'bot-fourth', peerBotName: '第四協作員', direction: 'outbound', kind: 'pending', targetChatId: 'c-col-4', topicShort: '補充驗證' },
            { peerBotId: 'bot-fifth', peerBotName: '第五協作員', direction: 'outbound', kind: 'pending', targetChatId: 'c-col-5', topicShort: '回歸確認' }
          ]
        }),
        makeBot({
          id: 'bot-active-peer',
          name: 'PR 审查员',
          avatarKey: 'pr.png',
          state: 'running',
          runningWorkerCount: 1,
          workers: [
            {
              id: 'w-pr-indep', workspaceListId: 'ws-pr', worktreeId: 'wt-pr', path: '/w/pr', name: 'pr-indep',
              repo: 'repo', branch: 'audit', agent: 'codex', state: 'working', taskTitle: '獨立審查佇列',
              terminalId: 't-pr', dispatchId: 'd-pr', taskId: 'tk-pr', prLink: null, lastActivityAt: now
            }
          ],
          peerEdges: [
            { peerBotId: 'bot-lead', peerBotName: 'orca pluginer', direction: 'inbound', kind: 'pending', targetChatId: 'c-col-1', topicShort: '審查路線 A' }
          ]
        }),
        makeBot({ id: 'bot-err', name: '異常檢查員', state: 'error' }),
        makeBot({ id: 'bot-standby-peer', name: 'UI/UX 设计师', avatarKey: 'uiux.png', state: 'idle', specialty: '負責桌面與行動端高信噪比介面設計' }),
        makeBot({ id: 'bot-single-win', name: '單窗待機員', state: 'idle', specialty: '應隱藏於 title 而非表面' }),
        makeBot({ id: 'bot-offscreen', name: '遠端發佈員', avatarKey: 'rel.png', state: 'idle', specialty: '發版自動化' }),
        makeBot({ id: 'bot-fourth', name: '第四協作員', state: 'idle', specialty: '補充驗證' }),
        makeBot({ id: 'bot-fifth', name: '第五協作員', state: 'idle', specialty: '回歸確認' })
      ],
      recentCompletions: [
        makeCompletion({ id: 'rc-1', botId: 'bot-standby-peer', botName: 'UI/UX 设计师', summary: '完成圖標設計規格', readAt: null }),
        makeCompletion({ id: 'rc-2', botId: 'bot-standby-peer', botName: 'UI/UX 设计师', summary: '完成雙向點亮標註', readAt: null }),
        makeCompletion({ id: 'rc-3', botId: 'bot-single-win', botName: '單窗待機員', summary: '完成單筆檢查', readAt: null })
      ],
      summary: {
        totalBots: 7, needsYouBots: 1, needsYouItems: 3, runningBots: 2, runningWorkers: 2,
        waitingBots: 0, justFinishedBots: 0, plannedBots: 0, errorBots: 1
      },
      autoBannerVisible: false,
      expandedGroupId: null,
      ownerAvatarDataUrl: null,
      theme: 'glass-dark' as const,
      degraded: { cliUnavailable: false, walWatcherActive: true }
    }

    const chatCounts: Record<string, number> = {
      'bot-lead': 3,
      'bot-standby-peer': 2,
      'bot-single-win': 1
    }

    ;(globalThis as Record<string, unknown>).orca = {
      locale: 'zh-TW',
      on() {},
      shell: { openExternal: async () => {} },
      plugin: {
        on() {},
        request: async (method: string, input: { botId?: string }) => {
          if (method === 'fleet.connect' || method === 'fleet.snapshot') return structuredClone(mockSnapshot)
          if (method === 'fleet.avatar') {
            return {
              botId: input?.botId ?? 'bot-lead',
              avatarKey: 'photo.png',
              dataUrl: SAMPLE_PNG_DATA_URL,
              kind: 'image',
              initials: 'OP',
              bgColor: '#3b82f6'
            }
          }
          if (method === 'fleet.botDetail') {
            return {
              ok: true, botId: input?.botId ?? 'bot-lead', name: 'orca pluginer', roleSummary: 'Core maintainer',
              state: 'running_needs_you', waitingLabel: null, inProgressItems: [], waitingItems: [],
              needsYouItems: mockSnapshot.bots[0].needsYouItems, plannedItems: [], peerEdges: mockSnapshot.bots[0].peerEdges,
              recentCompletions: [], generatedAt: now
            }
          }
          if (method === 'fleet.botChats') {
            const cnt = chatCounts[input?.botId ?? ''] ?? 1
            return { ok: true, botId: input?.botId ?? '', canCloseChats: true, openChats: [], closedChats: [], openTotal: cnt, closedTotal: 0, fetchedAt: now }
          }
          return { ok: true }
        }
      }
    }

    try {
      const root = new FakeElement('main')
      const app = new BotFleetApp(root as unknown as HTMLElement)
      app.init()
      await new Promise((r) => setTimeout(r, 35))

      // 3a. Zero .bf-standby-sub grey specialty prose on surface, moved into mainBtn.title!
      assert.equal(root.querySelector('.bf-standby-sub'), null, 'Standby rows must NOT render .bf-standby-sub')
      const standbyMain = root.querySelector('[data-bot-id="bot-standby-peer"]')!
      assert.ok(standbyMain.title.includes('負責桌面與行動端高信噪比介面設計'), 'Specialty must move to hover title')

      // 3b. Needs-You callout removes repeated '去拍板' text while preserving aria-label & title
      const nyBtn = root.querySelector('.bf-tc-ny-btn')!
      assert.equal(nyBtn.querySelector('.bf-tc-ny-cta')?.textContent, '↗')
      assert.equal(nyBtn.textContent.includes('去拍板'), false)
      assert.ok(nyBtn.title.includes('去拍板') && (nyBtn.getAttribute('aria-label') ?? '').includes('去拍板'))

      // 3c. Topbar filter chips are icon+number only with full aria-label & title
      const nyChip = root.querySelector('[data-filter-ny="1"]')!
      const errChip = root.querySelector('[data-filter-error="1"]')!
      assert.equal(nyChip.textContent.trim(), '3')
      assert.equal(errChip.textContent.trim(), '1')
      assert.ok((nyChip.getAttribute('aria-label') ?? '').length > 0 && nyChip.title.length > 0)
      assert.ok((errChip.getAttribute('aria-label') ?? '').length > 0 && errChip.title.length > 0)

      // 3d. Standby unread badge: 2 unread -> shows '2' beside CheckSvg; 1 unread -> icon only (no '新完成' prose)
      const multiUnread = root.querySelector('[data-unread-completion="rc-1"]')!
      assert.equal(multiUnread.textContent.trim(), '2')
      assert.equal(multiUnread.textContent.includes('新完成'), false)
      const singleUnread = root.querySelector('[data-unread-completion="rc-3"]')!
      assert.equal(singleUnread.textContent.trim(), '')
      assert.ok((singleUnread.getAttribute('aria-label') ?? '').includes('完成單筆檢查'))

      // 3e. Prime cached chat counts (2 vs 1) via drawer open/close: >=2 shows count, <=1 hides '1' (.is-quiet)
      root.querySelector('[data-open-drawer="bot-standby-peer"]')?.dispatchClick()
      await new Promise((r) => setTimeout(r, 25))
      root.querySelector('.bf-detail-flip-btn')?.dispatchClick()
      await new Promise((r) => setTimeout(r, 150))
      root.querySelector('[data-open-drawer="bot-single-win"]')?.dispatchClick()
      await new Promise((r) => setTimeout(r, 25))
      root.querySelector('.bf-detail-flip-btn')?.dispatchClick()
      await new Promise((r) => setTimeout(r, 150))

      const multiWinBtn = root.querySelector('[data-open-drawer="bot-standby-peer"]')!
      assert.equal(multiWinBtn.classList.contains('has-multi'), true)
      assert.equal(multiWinBtn.textContent.trim(), '2')
      const singleWinBtn = root.querySelector('[data-open-drawer="bot-single-win"]')!
      assert.equal(singleWinBtn.classList.contains('is-quiet'), true)
      assert.equal(singleWinBtn.textContent.trim(), '', 'Single-window standby button must hide digit 1')
      assert.ok((singleWinBtn.getAttribute('aria-label') ?? '').length > 0 && singleWinBtn.title.length > 0)

      // 3f. Collab row (for non-docked peers) + Item 985 Mode 2 port pill (for active multi-role peer)
      const leadCluster = root.querySelector('[data-collab-cluster="bot-lead"]')!
      const leadCard = root.querySelector('[data-bot-card="bot-lead"]')!
      const leadCollab = leadCard.querySelector('.bf-tc-collab-btn')!
      assert.ok(leadCollab.querySelector('.bf-tc-collab-dir--out'), 'Outbound collab must render hourglass SVG')
      assert.equal(leadCollab.textContent.includes('等待'), false, 'Collab surface must not print 等待 prose')
      assert.ok(leadCollab.title.includes('等待 UI/UX 设计师'), 'Full human collab sentence stays on title')
      assert.ok(leadCollab.querySelector('.bf-tc-collab-av')?.querySelector('.bf-avatar-img'), 'Primary peer mini-avatar must render .bf-avatar-img')
      assert.equal(leadCollab.querySelectorAll('.bf-tc-collab-stack-av').length, 2, 'Secondary stack caps at 2 mini-avatars')
      assert.equal(leadCollab.querySelector('.bf-tc-collab-more')?.textContent, '+1', '3rd secondary peer shows +1 overflow')

      const prPortPill = leadCluster.querySelector('.bf-collab-port-pill')!
      assert.ok(prPortPill, 'Active multi-role peer renders as Mode 2 coupling port pill')
      assert.ok(prPortPill.title.includes('等待 PR 审查员'), 'Port pill preserves full human collab sentence on title')

      const prCard = root.querySelector('[data-bot-card="bot-active-peer"]')!
      const prCollab = prCard.querySelector('.bf-tc-collab-btn')!
      assert.ok(prCollab.querySelector('.bf-tc-collab-dir--in'), 'Inbound collab must render reply assist SVG')
      assert.equal(prCollab.textContent.includes('協助'), false, 'Inbound surface must not print 協助 prose')

      // 3g. Bidirectional Hover Peer Spotlight: active <-> standby + Edge Peer Beacon, AND Mode 2 port <-> active peer!
      const deckBody = root.querySelector('.bf-deck-body')!
      deckBody.customRect = { left: 0, top: 40, right: 380, bottom: 680, width: 380, height: 640 }
      leadCard.customRect = { left: 10, top: 50, right: 370, bottom: 200, width: 360, height: 150 }
      prCard.customRect = { left: 10, top: 210, right: 370, bottom: 320, width: 360, height: 110 }
      const standbyPeerCard = root.querySelector('[data-bot-card="bot-standby-peer"]')!
      standbyPeerCard.customRect = { left: 10, top: 340, right: 370, bottom: 376, width: 360, height: 36 }
      const offscreenCard = root.querySelector('[data-bot-card="bot-offscreen"]')!
      offscreenCard.customRect = { left: 10, top: 760, right: 370, bottom: 796, width: 360, height: 36 }

      leadCollab.dispatchEventWithBubble('pointerover', { pointerType: 'mouse' })
      assert.equal(deckBody.classList.contains('has-peer-spotlight'), true)
      assert.equal(leadCard.classList.contains('is-peer-spotlight'), true, 'Source active card lights up')
      assert.equal(standbyPeerCard.classList.contains('is-peer-spotlight'), true, 'Standby peer row lights up too!')

      const bottomBeacon = root.querySelector('.bf-peer-beacon--bottom')
      assert.ok(bottomBeacon, 'Off-viewport peer below deck must show bottom Edge Peer Beacon')
      assert.equal(bottomBeacon!.dataset.peerBeacon, 'bot-offscreen')
      assert.ok(bottomBeacon!.querySelector('.bf-peer-beacon-av')?.querySelector('.bf-avatar-img'), 'Beacon renders peer mini-avatar')

      // Pointerout clears spotlight & beacons cleanly
      leadCollab.dispatchEventWithBubble('pointerout', { relatedTarget: null })
      assert.equal(deckBody.classList.contains('has-peer-spotlight'), false)
      assert.equal(standbyPeerCard.classList.contains('is-peer-spotlight'), false)
      assert.equal(root.querySelector('.bf-peer-beacon'), null)

      // Hovering Mode 2 port pill lights up lead + active peer card + reciprocal collab button
      prPortPill.dispatchEventWithBubble('pointerover', { pointerType: 'mouse' })
      assert.equal(leadCard.classList.contains('is-peer-spotlight'), true)
      assert.equal(prCard.classList.contains('is-peer-spotlight'), true, 'Active peer card lights up from port pill')
      assert.equal(prCollab.classList.contains('is-peer-collab-match'), true, 'Reciprocal collab button lights up')
      prPortPill.dispatchEventWithBubble('pointerout', { relatedTarget: null })
      assert.equal(prCard.classList.contains('is-peer-spotlight'), false)
      assert.equal(prCollab.classList.contains('is-peer-collab-match'), false)

      // Keyboard focusin / focusout triggers and clears spotlight identically (including reverse match on sibling port pill!)
      prCollab.dispatchEventWithBubble('focusin')
      assert.equal(prCard.classList.contains('is-peer-spotlight'), true)
      assert.equal(leadCard.classList.contains('is-peer-spotlight'), true)
      assert.equal(prPortPill.classList.contains('is-peer-collab-match'), true, 'Reverse focusin must illuminate sibling Mode 2 port pill')
      prCollab.dispatchEventWithBubble('focusout', { relatedTarget: null })
      assert.equal(deckBody.classList.contains('has-peer-spotlight'), false)
      assert.equal(prPortPill.classList.contains('is-peer-collab-match'), false)

      // 3h. Bottom receipt dock & tray: zero prose filler, CheckSvg + mini-avatars + count + summary, tray has CheckDoubleSvg & WindowsStackSvg
      const dock = root.querySelector('[data-receipt-dock="1"]')!
      assert.equal(dock.textContent.includes('等 '), false, 'Dock must not print 等 N 項已完成 prose')
      assert.equal(dock.textContent.includes('檢視'), false, 'Dock must not print 檢視 prose')
      assert.ok(dock.querySelector('.bf-receipt-dock-check-svg'))
      assert.ok(dock.querySelector('.bf-receipt-mini-av')?.querySelector('.bf-avatar-img'))

      dock.dispatchClick()
      assert.equal(root.querySelector('.bf-receipt-section-divider'), null, 'Tray must not print 未讀/稍早已讀 section headers')
      const markAllBtn = root.querySelector('.bf-receipt-mark-all-btn')!
      assert.ok(markAllBtn.querySelector('.bf-receipt-action-svg'), 'Tray Mark All Read must use CheckDoubleSvg')
      assert.ok((markAllBtn.getAttribute('aria-label') ?? '').length > 0)
      const detailIconBtn = root.querySelector('.bf-receipt-detail-btn')!
      assert.ok(detailIconBtn.querySelector('.bf-receipt-detail-svg'), 'Tray row detail button must use WindowsStackSvg')
      assert.equal(detailIconBtn.textContent.trim(), '', 'Tray row detail button must omit text 詳情')
      assert.ok((detailIconBtn.getAttribute('aria-label') ?? '').length > 0)
    } finally {
      restore()
    }
  })

  it('4. Flat detail drawer: zero .bf-detail-role, zero section headings, zero solo/history hints, ⓘ tooltip, icon tabs, broom cleanup, protected lock icon & photo collab avatar', async () => {
    const restore = installFakeDom()
    const now = Date.now()
    const peerBot = makeBot({ id: 'bot-pr', name: 'PR 审查员', avatarKey: 'pr.png', state: 'running' })
    const bot = makeBot({
      id: 'bot-lead',
      name: 'orca pluginer',
      agent: 'antigravity',
      state: 'running_needs_you',
      needsYouCount: 1,
      needsYouItems: [{ uid: 'ny-1', number: 1, title: '核准發版', question: '立即熱重載？', chatId: 'c1', chatKind: 'item', prLink: null }],
      peerEdges: [{ peerBotId: 'bot-pr', peerBotName: 'PR 审查员', direction: 'outbound', kind: 'pending', targetChatId: 'chat-col', topicShort: '審查 PR' }]
    })
    const detail: FleetBotDetail = {
      ok: true, botId: bot.id, name: bot.name, roleSummary: '維護 Orca Bot Fleet 外掛',
      state: 'running_needs_you', waitingLabel: null, inProgressItems: [], waitingItems: [],
      needsYouItems: bot.needsYouItems, plannedItems: [{ uid: 'p1', number: 2, title: '補測', status: 'planned', chatId: null, prLink: null }],
      peerEdges: bot.peerEdges, recentCompletions: [makeCompletion({ id: 'rc-1', botId: bot.id })], generatedAt: now
    }
    const openChats: FleetBotChatItem[] = [
      { id: 'c-home', title: '主對話', summary: '', isFallbackTitle: true, state: 'blocked', home: true, homeOf: bot.id, closed: false, source: 'home', lastActivityAt: now - 5_000 },
      { id: 'chat-col', title: '審查 PR', summary: 'PR 审查员', isFallbackTitle: false, state: 'working', home: false, closed: false, source: 'collab', lastActivityAt: now - 10_000 },
      { id: 'c-idle-1', title: '閒置視窗 1', summary: '', isFallbackTitle: false, state: 'idle', home: false, closed: false, source: 'side', lastActivityAt: now - 60_000 },
      { id: 'c-idle-2', title: '閒置視窗 2', summary: '', isFallbackTitle: false, state: 'idle', home: false, closed: false, source: 'side', lastActivityAt: now - 120_000 }
    ]

    try {
      const host = new FakeElement('div')
      const trigger = new FakeElement('button')
      const ctrl = new CardDetailController(host as unknown as HTMLElement, {
        getViewportSize: () => ({ width: 380, height: 720 }),
        getShellRect: () => ({ left: 0, top: 0, width: 380, height: 720, right: 380, bottom: 720 }) as DOMRect,
        getLocaleAndMsg: () => ({ locale: 'zh-TW', msg: getMessages('zh-TW') }),
        getBotById: (id) => (id === bot.id ? bot : id === peerBot.id ? peerBot : undefined),
        getGroupById: () => ({ id: UNCATEGORIZED_GROUP_ID, name: '未分類', order: 99, isCustom: false, isSystemDefault: true }),
        getSquadGraph: () => buildSquadGraph([bot, peerBot]),
        fetchBotDetail: async () => detail,
        fetchBotChats: async () => ({ ok: true, botId: bot.id, canCloseChats: true, openChats, closedChats: [], openTotal: openChats.length, closedTotal: 0, fetchedAt: now }),
        populateAvatarSlot: (slot) => {
          const img = document.createElement('img')
          img.src = SAMPLE_PNG_DATA_URL
          img.className = 'bf-avatar-img'
          slot.appendChild(img)
        },
        onFocusBot: () => {},
        onFocusWorker: () => {},
        onFocusNeedsYou: () => {},
        onFocusPeerCollab: () => {},
        findOriginCardElement: () => trigger as unknown as HTMLElement,
        prefersReducedMotion: () => true
      })

      // Open on Tasks tab
      ctrl.open(bot, trigger as unknown as HTMLElement, { initialTab: 'tasks' })
      await new Promise((r) => setTimeout(r, 25))
      assert.equal(host.querySelector('.bf-detail-role'), null, 'Drawer must not render .bf-detail-role')
      assert.equal(host.querySelector('.bf-detail-pill'), null, 'Drawer must drop engine pill for default group')
      assert.equal(host.querySelector('.bf-detail-section-title'), null, 'Tasks tab must remove grey section headings')
      const infoIcon = host.querySelector('[data-detail-role-info="1"]')!
      assert.equal(infoIcon.title, '維護 Orca Bot Fleet 外掛')
      assert.equal(infoIcon.getAttribute('aria-label'), '維護 Orca Bot Fleet 外掛')
      const homeCta = host.querySelector('.bf-detail-cta-primary')!
      assert.ok(homeCta.querySelector('.bf-detail-cta-svg'), 'Tasks footer CTA must include HomeChatSvg')

      // Switch to Chats tab
      host.querySelector('#bf-detail-tab-chats')!.dispatchClick()
      await new Promise((r) => setTimeout(r, 25))
      assert.equal(host.querySelector('.bf-chat-open-count'), null, 'Chats tab must remove redundant 開啟中 N text')
      assert.equal(host.querySelector('.bf-chat-source'), null, 'Chat rows must remove [主對話]/[協作] text pills')
      assert.equal(host.querySelector('.bf-chat-solo-hint'), null, 'Chats tab must remove static solo hint')
      assert.equal(host.querySelector('.bf-chat-history-hint'), null, 'Chats tab must remove static history hint')

      const broomBtn = host.querySelector('.bf-chat-cleanup-btn')!
      assert.ok(broomBtn.querySelector('.bf-chat-cleanup-svg'), 'Cleanup button must render BroomCleanSvg')
      assert.equal(broomBtn.textContent.trim(), '2')
      assert.ok((broomBtn.getAttribute('aria-label') ?? '').length > 0)

      // Home & active collab rows show muted lock icon with plain-language tooltip; idle rows show ×
      assert.equal(host.querySelectorAll('.bf-chat-lock-icon').length, 2)
      assert.equal(host.querySelectorAll('.bf-chat-close-btn').length, 2)
      const homeLock = host.querySelector('.bf-chat-lock-icon')!
      assert.ok(homeLock.title.includes('主對話'))

      // Collab chat row renders 16px peer mini-avatar with .bf-avatar-img
      assert.ok(host.querySelector('.bf-chat-peer-av')?.querySelector('.bf-avatar-img'), 'Collab chat row must render peer photo avatar')
    } finally {
      restore()
    }
  })

  it('5. CSS & manifest guardrails: global .bf-avatar-img covers all new mini-avatar slots, dim opacity >= 0.75, 0 new permissions', () => {
    const css = fs.readFileSync(path.join(SRC_DIR, 'panel/styles.css'), 'utf8')
    const manifest = JSON.parse(fs.readFileSync(path.join(SRC_DIR, '../orca-plugin.json'), 'utf8'))

    // Global .bf-avatar-img rule covers all Item 983 mini-avatar slots
    const globalAvatarRule = css.match(/(?:^|\n)\.bf-avatar-img[\s\S]*?\{[^}]*\}/)
    assert.ok(globalAvatarRule)
    for (const sel of [
      '.bf-tc-collab-av img',
      '.bf-tc-collab-stack-av img',
      '.bf-peer-beacon-av img',
      '.bf-chat-peer-av img',
      '.bf-search-av img'
    ]) {
      assert.ok(globalAvatarRule![0].includes(sel), `Global avatar cover rule must include ${sel}`)
    }

    // Standby row height is 46px (Item 994 Plan A: 34px crisp portrait avatar + breathing room)
    const sbRowRule = css.match(/(?:^|\n)\.bf-standby-row\s*\{[^}]*\}/)
    assert.ok(sbRowRule && /height:\s*46px/.test(sbRowRule[0]), '.bf-standby-row must be 46px tall')

    // Peer spotlight dimmed opacity must never drop below 0.75
    const dimRule = css.match(/\.bf-deck-body\.has-peer-spotlight[\s\S]*?\{[^}]*\}/)
    assert.ok(dimRule, 'Expected .bf-deck-body.has-peer-spotlight dim rule')
    const opMatch = dimRule![0].match(/opacity:\s*([0-9.]+)/)
    assert.ok(opMatch && parseFloat(opMatch[1]) >= 0.75, 'Spotlight dimmed opacity must stay >= 0.75')

    // Zero new permissions in orca-plugin.json
    assert.deepEqual(
      manifest.capabilities.map((c: { kind: string }) => c.kind),
      ['workspace:read', 'workspace:write', 'agent:read', 'storage:own']
    )
  })
})
