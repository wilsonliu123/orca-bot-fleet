import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { describe, it } from 'node:test'
import {
  type FleetBotDetail,
  type FleetBotNode,
  type FleetGroup,
  type FleetRecentCompletion,
  computeSummary,
  getBotStatePriority
} from './protocol.ts'
import {
  DEFAULT_GROUPS,
  UNCATEGORIZED_GROUP_ID,
  type ClassifiableBot,
  classifyBotDeterministic,
  createCustomGroup,
  createInitialGroupsStore,
  reconcileGroupsStore
} from './grouping.ts'
import { MESSAGES, SUPPORTED_LOCALES, getMessages } from './panel/i18n.ts'
import { CardDetailController } from './panel/card-detail.ts'
import { buildSquadGraph } from './panel/squad-stage.ts'
import {
  BotFleetApp,
  computeTaskDeckColumns,
  distributeCardsIntoColumns,
  filterSearchBots,
  shouldShowBottomCompletionsDock,
  shouldShowGroupFilterBar
} from './panel/app.ts'

const SRC_DIR = path.dirname(new URL(import.meta.url).pathname)

function makeBot(overrides: Partial<FleetBotNode> = {}): FleetBotNode {
  return {
    id: overrides.id ?? 'bot-backend',
    dirName: overrides.dirName ?? 'backend',
    name: overrides.name ?? '後端工程師',
    agent: overrides.agent ?? 'claude',
    workspaceListId: overrides.workspaceListId ?? 'ws-1',
    path: overrides.path ?? '/bots/backend',
    avatarKey: overrides.avatarKey ?? 'A1',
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
    lastActivityAt: overrides.lastActivityAt ?? 1_700_000_000_000,
    justFinishedAt: overrides.justFinishedAt ?? null,
    specialty: overrides.specialty ?? '核心 API'
  }
}

function makeCompletion(overrides: Partial<FleetRecentCompletion> = {}): FleetRecentCompletion {
  return {
    id: overrides.id ?? 'c-1',
    botId: overrides.botId ?? 'bot-sec',
    botName: overrides.botName ?? '安全稽核員',
    groupId: overrides.groupId ?? UNCATEGORIZED_GROUP_ID,
    completedAt: overrides.completedAt ?? 1_700_000_000_000,
    summary: overrides.summary ?? '完成回歸檢測',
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
  focused = false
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
  dispatchEventWithBubble(
    type: string,
    extra: Record<string, unknown> = {},
    docListeners?: Map<string, Array<(ev: unknown) => void>>
  ): void {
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
    if (!stopped && docListeners) {
      for (const fn of docListeners.get(type) ?? []) {
        fn(ev)
      }
    }
  }
  dispatchClick(): void {
    for (const fn of this.listeners.get('click') ?? []) {
      fn({
        target: this,
        currentTarget: this,
        preventDefault() {},
        stopPropagation() {}
      })
    }
  }
  focus(): void {
    this.focused = true
    ;(globalThis as Record<string, unknown>).__fakeActiveElement = this
  }
  getBoundingClientRect(): DOMRect {
    return { left: 0, top: 0, right: 120, bottom: 48, width: 120, height: 48, x: 0, y: 0, toJSON: () => ({}) } as DOMRect
  }
  matches(selector: string): boolean {
    const cleaned = selector.replace(/:not\(\[disabled\]\)/g, '')
    if (cleaned !== selector && this.disabled) return false
    if (cleaned.startsWith('#')) {
      return this.id === cleaned.slice(1)
    }
    if (cleaned.startsWith('.')) {
      return this.classList.contains(cleaned.slice(1))
    }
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

describe('Route A (Item 981): Task-First Single-Page Command Panel', () => {
  it('1. 100% domain-neutral grouping out of the box: zero private SIPX/author regexes and zero unsolicited auto-group banner', () => {
    const groupingSrc = fs.readFileSync(path.join(SRC_DIR, 'grouping.ts'), 'utf8')
    for (const forbidden of [
      'grp-sipx',
      'SIPX',
      'ailepro',
      'ai3-sipx',
      'qbibotlive',
      'sonamesh',
      'orca-token-used',
      'bots 樂園',
      'bots 乐园'
    ]) {
      assert.equal(
        groupingSrc.toLowerCase().includes(forbidden.toLowerCase()),
        false,
        `src/grouping.ts must not contain private author term "${forbidden}"`
      )
    }

    // Default out-of-the-box groups contain ONLY uncategorized
    assert.equal(DEFAULT_GROUPS.length, 1)
    assert.equal(DEFAULT_GROUPS[0].id, UNCATEGORIZED_GROUP_ID)
    assert.equal(DEFAULT_GROUPS[0].isSystemDefault, true)

    const sampleBots: ClassifiableBot[] = [
      { id: 'b1', dirName: 'backend', name: 'Backend Bot', soulSnippet: 'Handles API and sipx tests' },
      { id: 'b2', dirName: 'frontend', name: 'Frontend Bot', soulSnippet: 'Handles UI and ailepro' }
    ]
    assert.equal(classifyBotDeterministic(sampleBots[0]), UNCATEGORIZED_GROUP_ID)
    assert.equal(classifyBotDeterministic(sampleBots[1]), UNCATEGORIZED_GROUP_ID)

    const init = createInitialGroupsStore(sampleBots)
    assert.equal(init.autoBannerDismissed, true, 'Out-of-the-box must NOT show unsolicited auto-group banner')
    assert.equal(init.assignments['b1'].groupId, UNCATEGORIZED_GROUP_ID)
    assert.equal(init.assignments['b2'].groupId, UNCATEGORIZED_GROUP_ID)

    // Backward compatibility: existing user custom groups in storage:own still reconcile cleanly
    const created = createCustomGroup(init, 'My Core Team', 'b1')
    const persisted = JSON.parse(JSON.stringify(created.nextStore))
    const reloaded = reconcileGroupsStore(persisted, sampleBots)
    assert.equal(reloaded.groups.some((g) => g.name === 'My Core Team'), true)
    assert.equal(reloaded.assignments['b1'].groupId, created.groupId)
    assert.equal(reloaded.assignments['b2'].groupId, UNCATEGORIZED_GROUP_ID)
  })

  it('2. Protocol summary counts errorBots and prioritizes error bots above routine running bots', () => {
    const bots = [
      makeBot({ id: 'b-run', state: 'running', runningWorkerCount: 1 }),
      makeBot({ id: 'b-err', state: 'error' }),
      makeBot({ id: 'b-ny', state: 'needs_you', needsYouCount: 2 }),
      makeBot({ id: 'b-idle', state: 'idle' })
    ]
    const summary = computeSummary(bots) as unknown as Record<string, number>
    assert.equal(summary.errorBots, 1, 'computeSummary must report errorBots count')
    assert.ok(
      getBotStatePriority('error') < getBotStatePriority('running'),
      'error state must sort ahead of routine running state for firefighting'
    )
  })

  it('3. Responsive flow grid, adaptive group filter bar, bottom dock auto-hide at 0 unread, and search matching needsYou question', () => {
    // Single column below 560px, 2 columns at >= 560px (zero horizontal paging)
    assert.equal(computeTaskDeckColumns(340), 1)
    assert.equal(computeTaskDeckColumns(380), 1)
    assert.equal(computeTaskDeckColumns(559), 1)
    assert.equal(computeTaskDeckColumns(560), 2)
    assert.equal(computeTaskDeckColumns(760), 2)

    // Adaptive lightweight group filter bar: hidden when <= 1 non-empty group, shown when >= 2 non-empty groups or organizing
    const singleGroup: FleetGroup[] = [
      { id: UNCATEGORIZED_GROUP_ID, name: '未分類', order: 99, isCustom: false, isSystemDefault: true }
    ]
    const twoGroups: FleetGroup[] = [
      { id: 'grp-custom-a', name: 'Core', order: 0, isCustom: true },
      { id: UNCATEGORIZED_GROUP_ID, name: '未分類', order: 99, isCustom: false, isSystemDefault: true }
    ]
    const threeBotsSameGroup = [makeBot({ id: '1' }), makeBot({ id: '2' }), makeBot({ id: '3' })]
    const botsTwoGroups = [
      makeBot({ id: '1', groupId: 'grp-custom-a' }),
      makeBot({ id: '2', groupId: UNCATEGORIZED_GROUP_ID })
    ]
    assert.equal(shouldShowGroupFilterBar(singleGroup, threeBotsSameGroup, false), false)
    assert.equal(shouldShowGroupFilterBar(twoGroups, threeBotsSameGroup, false), false)
    assert.equal(shouldShowGroupFilterBar(twoGroups, botsTwoGroups, false), true)
    assert.equal(shouldShowGroupFilterBar(singleGroup, threeBotsSameGroup, true), true)

    // Bottom completions dock: visible ONLY when unreadCount > 0; auto-hidden when 0 unread
    assert.equal(shouldShowBottomCompletionsDock([]), false)
    assert.equal(
      shouldShowBottomCompletionsDock([makeCompletion({ id: 'c1', readAt: 1_700_000_100_000 })]),
      false
    )
    assert.equal(
      shouldShowBottomCompletionsDock([
        makeCompletion({ id: 'c1', readAt: 1_700_000_100_000 }),
        makeCompletion({ id: 'c2', readAt: null })
      ]),
      true
    )

    // Search matches bot name, specialty, worker taskTitle, AND needsYou title + question
    const searchBots = [
      makeBot({
        id: 'b-ny',
        name: 'Backend',
        needsYouItems: [
          {
            uid: 'ny-1',
            number: 1,
            title: 'Webhook retry cap',
            question: 'Should exponential backoff cap at 30s or 60s with jitter?',
            chatId: 'c1',
            chatKind: 'item',
            prLink: null
          }
        ]
      }),
      makeBot({ id: 'b-other', name: 'Docs', specialty: 'Release notes' })
    ]
    assert.deepEqual(
      filterSearchBots(searchBots, 'jitter').map((b) => b.id),
      ['b-ny'],
      'Search must match needsYouItems[].question'
    )
    assert.deepEqual(
      filterSearchBots(searchBots, 'retry cap').map((b) => b.id),
      ['b-ny'],
      'Search must match needsYouItems[].title'
    )
  })

  it('4. Flat detail drawer (no 3D flip/Squad CTA) auto-closes on every Tasks-tab jump action', async () => {
    const g = globalThis as Record<string, unknown>
    const prev = {
      doc: g.document,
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
    g.document = {
      createElement: (tag: string) => new FakeElement(tag),
      createElementNS: (_ns: string, tag: string) => new FakeElement(tag),
      createDocumentFragment: () => new FakeElement('#FRAGMENT'),
      createTextNode: (t: string) => {
        const n = new FakeElement('#TEXT')
        n.textContent = t
        return n
      },
      get activeElement() {
        return g.__fakeActiveElement ?? null
      }
    }

    try {
      const bot = makeBot({
        id: 'bot-backend',
        state: 'running_needs_you',
        needsYouCount: 1,
        needsYouItems: [
          {
            uid: 'ny-1',
            number: 142,
            title: '拍板 Webhook 退避',
            question: '採用 30 秒還是 60 秒？',
            chatId: 'chat-ny-1',
            chatKind: 'item',
            prLink: null
          }
        ],
        workers: [
          {
            id: 'w-1',
            workspaceListId: 'ws-w1',
            worktreeId: 'wt-1',
            path: '/w/1',
            name: 'feat-retry',
            repo: 'api',
            branch: 'feat/retry',
            agent: 'claude',
            state: 'working',
            taskTitle: '補齊重試測試',
            terminalId: 't-1',
            dispatchId: 'd-1',
            taskId: 'tk-1',
            prLink: null,
            lastActivityAt: Date.now()
          }
        ],
        peerEdges: [
          {
            peerBotId: 'bot-rev',
            peerBotName: 'PR 審查員',
            direction: 'outbound',
            kind: 'pending',
            targetChatId: 'chat-col-1',
            topicShort: '審查 PR #142'
          }
        ]
      })
      const detail: FleetBotDetail = {
        ok: true,
        botId: bot.id,
        name: bot.name,
        roleSummary: 'API',
        state: 'running_needs_you',
        waitingLabel: null,
        inProgressItems: [],
        waitingItems: [
          {
            uid: 'wt-1',
            number: null,
            title: '等待審查',
            waitText: '等待 PR 審查員',
            waitAt: Date.now() - 60_000,
            chatId: 'chat-col-1',
            prLink: null,
            targetPeerBotId: 'bot-rev',
            targetPeerBotName: 'PR 審查員',
            targetPeerState: 'waiting'
          }
        ],
        needsYouItems: bot.needsYouItems,
        plannedItems: [],
        peerEdges: bot.peerEdges,
        recentCompletions: [makeCompletion({ id: 'rc-1', botId: bot.id })],
        generatedAt: Date.now()
      }

      const actions: string[] = []
      const mountAndOpen = async () => {
        const host = new FakeElement('div')
        const trigger = new FakeElement('button')
        const ctrl = new CardDetailController(host as unknown as HTMLElement, {
          getViewportSize: () => ({ width: 380, height: 720 }),
          getShellRect: () =>
            ({ left: 0, top: 0, width: 380, height: 720, right: 380, bottom: 720 }) as DOMRect,
          getLocaleAndMsg: () => ({ locale: 'zh-TW', msg: getMessages('zh-TW') }),
          getBotById: (id) => (id === bot.id ? bot : undefined),
          getGroupById: () => undefined,
          getSquadGraph: () => buildSquadGraph([bot]),
          fetchBotDetail: async () => detail,
          populateAvatarSlot: () => {},
          onFocusBot: () => {
            actions.push('focusBot')
          },
          onFocusWorker: () => {
            actions.push('focusWorker')
          },
          onFocusNeedsYou: () => {
            actions.push('focusNeedsYou')
          },
          onFocusPeerCollab: () => {
            actions.push('focusPeerCollab')
          },
          onFocusCompletion: () => {
            actions.push('focusCompletion')
          },
          onOpenSquadView: () => {},
          findOriginCardElement: () => trigger as unknown as HTMLElement,
          prefersReducedMotion: () => true
        })
        ctrl.open(bot, trigger as unknown as HTMLElement, { initialTab: 'tasks' })
        await new Promise((r) => setTimeout(r, 20))
        return { host, ctrl }
      }

      // 4a. Flat sheet DOM: NO 3D front face clone, NO holo sweep, NO Squad CTA
      const { host: h0, ctrl: c0 } = await mountAndOpen()
      assert.equal(h0.querySelector('.bf-detail-face--front'), null, 'Flat drawer must NOT render 3D front face')
      assert.equal(h0.querySelector('.bf-detail-holo-sweep'), null, 'Flat drawer must NOT render holo sweep')
      assert.equal(h0.querySelector('.bf-detail-cta-secondary'), null, 'Flat drawer must NOT render legacy Squad CTA')

      // 4b. Clicking 去拍板 ↗ auto-closes drawer
      const nyBtn = h0.querySelector('.bf-detail-ny-cta')
      assert.ok(nyBtn, 'Expected Needs You CTA button')
      nyBtn!.dispatchClick()
      await new Promise((r) => setTimeout(r, 200))
      assert.equal(c0.isOpen(), false, 'Clicking 去拍板 ↗ must auto-close detail drawer')

      // 4c. Clicking in-progress worker row auto-closes drawer
      const { host: h1, ctrl: c1 } = await mountAndOpen()
      const wkBtn = h1.querySelector('[data-worker-id="w-1"]')
      assert.ok(wkBtn, 'Expected in-progress worker row')
      wkBtn!.dispatchClick()
      await new Promise((r) => setTimeout(r, 200))
      assert.equal(c1.isOpen(), false, 'Clicking in-progress worker row must auto-close detail drawer')

      // 4d. Clicking waiting item auto-closes drawer
      const { host: h2, ctrl: c2 } = await mountAndOpen()
      const waitBtn = h2.querySelector('.bf-detail-wait-card')
      assert.ok(waitBtn, 'Expected waiting item card')
      waitBtn!.dispatchClick()
      await new Promise((r) => setTimeout(r, 200))
      assert.equal(c2.isOpen(), false, 'Clicking waiting item must auto-close detail drawer')

      // 4e. Clicking footer Main Chat CTA auto-closes drawer
      const { host: h3, ctrl: c3 } = await mountAndOpen()
      const homeBtn = h3.querySelector('.bf-detail-cta-primary')
      assert.ok(homeBtn, 'Expected Main Chat CTA button')
      homeBtn!.dispatchClick()
      await new Promise((r) => setTimeout(r, 200))
      assert.equal(c3.isOpen(), false, 'Clicking footer Main Chat CTA must auto-close detail drawer')

      assert.deepEqual(actions, ['focusNeedsYou', 'focusWorker', 'focusPeerCollab', 'focusBot'])
    } finally {
      g.document = prev.doc
      g.requestAnimationFrame = prev.raf
      g.cancelAnimationFrame = prev.craf
      g.HTMLElement = prev.el
      g.__fakeActiveElement = prev.active
    }
  })

  it('5. Single-item read precision in worker.ts & app.ts, plus structural-tax removal in app.ts', () => {
    const workerSrc = fs.readFileSync(path.join(SRC_DIR, 'worker.ts'), 'utf8')
    const appSrc = fs.readFileSync(path.join(SRC_DIR, 'panel/app.ts'), 'utf8')

    // focusCompletion marks ONLY { id: item.id } read (never wipes sibling unread completions via botId)
    assert.equal(
      workerSrc.includes('markCompletionRead({ id: item.id, botId: item.botId })'),
      false,
      'worker.ts focusCompletion must mark ONLY item.id read, not all completions for item.botId'
    )
    assert.ok(
      workerSrc.includes('markCompletionRead({ id: item.id })'),
      'worker.ts focusCompletion must call markCompletionRead({ id: item.id })'
    )
    assert.equal(
      appSrc.includes('c.id === id || (targetItem && c.botId === targetItem.botId)'),
      false,
      'app.ts focusCompletion optimistic update must only mark the clicked completion id read'
    )

    // Structural tax removed from app.ts
    for (const removed of [
      'bf-you-hub',
      'createFiberEdgesSvg',
      'bf-card-holo',
      'attachCardTilt',
      'bf-mode-seg',
      'SquadStageController',
      'createAmbientCollabArcsSvg',
      'bf-overflow-strip'
    ]) {
      assert.equal(
        appSrc.includes(removed),
        false,
        `Route A must remove structural tax "${removed}" from src/panel/app.ts`
      )
    }

    // Item 983 unifies Terminal dock with icon-first dock (zero DONE/NEW/UNREAD filler prose)
    assert.equal(appSrc.includes('DONE · ${unread} NEW'), false, 'Terminal dock must not use legacy NEW prose')
    assert.equal(appSrc.includes('DONE · ${unread} UNREAD'), false, 'Item 983 removes Terminal dock prose filler')
  })

  it('6. 11-locale de-jargonization: zero SIPX, zero 完成回執/receipt, zero broken YOU filter hint, accurate en wide completion count', () => {
    assert.equal(SUPPORTED_LOCALES.length, 11)
    assert.equal(
      MESSAGES.en.receiptDockWideLeadMulti('Sec Auditor', 3).includes('& 3 finished'),
      false,
      'en.receiptDockWideLeadMulti must not say "Sec Auditor & 3 finished" when total is 3'
    )

    for (const locale of SUPPORTED_LOCALES) {
      const m = MESSAGES[locale] as unknown as Record<string, unknown>
      assert.equal('defaultGroupSipx' in m, false, `${locale} must remove private defaultGroupSipx key`)

      // Check all string & formatted values for banned legacy jargon/broken copy
      const checkVal = (key: string, text: string) => {
        assert.equal(text.includes('SIPX'), false, `${locale}.${key} leaked private SIPX: ${text}`)
        assert.equal(text.includes('完成回執'), false, `${locale}.${key} still uses jargon 完成回執: ${text}`)
        assert.equal(text.includes('完成回执'), false, `${locale}.${key} still uses jargon 完成回执: ${text}`)
        assert.equal(
          /\breceipt(s)?\b/i.test(text),
          false,
          `${locale}.${key} still uses jargon receipt: ${text}`
        )
        assert.equal(
          text.includes('點擊 YOU') || text.includes('Click YOU') || text.includes('点击 YOU'),
          false,
          `${locale}.${key} still references broken YOU filter hint: ${text}`
        )
      }
      for (const [k, v] of Object.entries(m)) {
        if (typeof v === 'string') checkVal(k, v)
        else if (typeof v === 'function') checkVal(k, String((v as (...a: unknown[]) => string)('Bot', 3)))
      }
    }

    // Main chat wording unified (no mixed Home Chat in zh-TW, zh-CN, en)
    assert.equal(MESSAGES['zh-TW'].detailCtaHomeChat.includes('Home Chat'), false)
    assert.equal(MESSAGES['zh-CN'].detailCtaHomeChat.includes('Home Chat'), false)
    assert.equal(MESSAGES.en.detailCtaHomeChat.includes('Home Chat'), false)
  })

  it('7. Interactive DOM flow: renders full needsYou question, single-line collab jump, unified Main Chat vs [視窗] drawer, unread standby completion badge, 0-unread auto-hide dock + More menu, and filter-empty Show All', async () => {
    const g = globalThis as Record<string, unknown>
    const prev = {
      doc: g.document,
      win: g.window,
      raf: g.requestAnimationFrame,
      craf: g.cancelAnimationFrame,
      el: g.HTMLElement,
      ro: g.ResizeObserver,
      orca: g.orca,
      active: g.__fakeActiveElement
    }

    const requests: Array<{ method: string; input: unknown }> = []
    const openedUrls: string[] = []
    let snapshotNow = Date.now()
    const mockSnapshot = {
      seq: 1,
      generatedAt: snapshotNow,
      groups: [
        { id: UNCATEGORIZED_GROUP_ID, name: '未分類', order: 99, isCustom: false, isSystemDefault: true }
      ],
      bots: [
        makeBot({
          id: 'bot-backend',
          name: '後端工程師',
          state: 'running_needs_you',
          needsYouCount: 3,
          needsYouItems: [
            {
              uid: 'ny-1',
              number: 142,
              title: '拍板 Webhook 重試退避上限',
              question: '退避上限採用 30 秒還是 60 秒？',
              chatId: 'chat-ny-1',
              chatKind: 'item',
              prLink: { label: 'PR #142', url: 'https://github.com/example/repo/pull/142' }
            },
            {
              uid: 'ny-2',
              number: 145,
              title: 'OAuth 輪換寬限期',
              question: '保留 5 分鐘還是立即作廢？',
              chatId: 'chat-ny-2',
              chatKind: 'item',
              prLink: null
            },
            {
              uid: 'ny-3',
              number: 148,
              title: '第三筆待拍板',
              question: '第三筆問題',
              chatId: 'chat-ny-3',
              chatKind: 'item',
              prLink: null
            }
          ],
          peerEdges: [
            {
              peerBotId: 'bot-rev',
              peerBotName: 'PR 審查員',
              direction: 'outbound',
              kind: 'pending',
              targetChatId: 'chat-col-142',
              topicShort: '審查 Webhook PR #142'
            }
          ],
          runningWorkerCount: 1,
          workers: [
            {
              id: 'w-1',
              workspaceListId: 'ws-w1',
              worktreeId: 'wt-1',
              path: '/w/1',
              name: 'feat-retry',
              repo: 'api',
              branch: 'feat/retry',
              agent: 'claude',
              state: 'working',
              taskTitle: '補齊重試測試',
              terminalId: 't-1',
              dispatchId: 'd-1',
              taskId: 'tk-1',
              prLink: null,
              lastActivityAt: snapshotNow
            }
          ]
        }),
        makeBot({
          id: 'bot-infra',
          name: '維運發佈員',
          state: 'error'
        }),
        makeBot({
          id: 'bot-sec',
          name: '安全稽核員',
          state: 'idle'
        })
      ],
      recentCompletions: [
        makeCompletion({
          id: 'rc-1',
          botId: 'bot-sec',
          botName: '安全稽核員',
          completedAt: snapshotNow - 60_000,
          summary: '完成滲透測試',
          readAt: null
        }),
        makeCompletion({
          id: 'rc-2',
          botId: 'bot-sec',
          botName: '安全稽核員',
          completedAt: snapshotNow - 120_000,
          summary: '完成依賴掃描',
          readAt: null
        })
      ],
      summary: {
        totalBots: 3,
        needsYouBots: 1,
        needsYouItems: 3,
        runningBots: 1,
        runningWorkers: 1,
        waitingBots: 0,
        justFinishedBots: 0,
        plannedBots: 0,
        errorBots: 1
      },
      autoBannerVisible: false,
      expandedGroupId: null,
      ownerAvatarDataUrl: null,
      theme: 'follow' as const,
      degraded: { cliUnavailable: false, walWatcherActive: true }
    }

    const docEl = new FakeElement('html')
    ;(docEl as unknown as { lang: string }).lang = 'zh-TW'
    g.HTMLElement = FakeElement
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
    g.orca = {
      locale: 'zh-TW',
      on() {},
      shell: {
        openExternal: async (url: string) => {
          openedUrls.push(url)
        }
      },
      plugin: {
        on() {},
        request: async (method: string, input: unknown) => {
          requests.push({ method, input })
          if (method === 'fleet.connect' || method === 'fleet.snapshot') return structuredClone(mockSnapshot)
          if (method === 'fleet.avatar') {
            return { botId: 'x', avatarKey: null, dataUrl: null, kind: 'initial', initials: 'B', bgColor: '#3b82f6' }
          }
          if (method === 'fleet.botDetail') {
            return {
              ok: true,
              botId: 'bot-backend',
              name: '後端工程師',
              roleSummary: 'API',
              state: 'running_needs_you',
              waitingLabel: null,
              inProgressItems: [],
              waitingItems: [],
              needsYouItems: mockSnapshot.bots[0].needsYouItems,
              plannedItems: [],
              peerEdges: mockSnapshot.bots[0].peerEdges,
              recentCompletions: [],
              generatedAt: snapshotNow
            }
          }
          if (method === 'fleet.botChats') {
            return {
              ok: true,
              botId: 'bot-backend',
              canCloseChats: true,
              openChats: [],
              closedChats: [],
              openTotal: 2,
              closedTotal: 0,
              fetchedAt: snapshotNow
            }
          }
          return { ok: true, method: 'bot.chats.open' }
        }
      }
    }

    try {
      const root = new FakeElement('main')
      root.getBoundingClientRect = () =>
        ({ left: 0, top: 0, width: 380, height: 720, right: 380, bottom: 720, x: 0, y: 0, toJSON: () => ({}) }) as DOMRect
      const app = new BotFleetApp(root as unknown as HTMLElement)
      app.init()
      await new Promise((r) => setTimeout(r, 30))

      // Single-column narrow grid (<560px) & 0 group filter bar (only 1 non-empty group)
      assert.equal(root.querySelector('.bf-active-grid')?.dataset.cols, '1')
      assert.equal(root.querySelector('.bf-group-filter-bar'), null)

      // Topbar exposes error filter chip when errorBots > 0
      assert.ok(root.querySelector('[data-filter-error="1"]'), 'Topbar must show Error filter chip')

      // Card renders BOTH needsYou title AND full question text + PR chip + single-line collab
      const questionEl = root.querySelector('.bf-tc-ny-question')
      assert.ok(questionEl?.textContent.includes('退避上限採用 30 秒還是 60 秒'), 'Card must render full needsYou question')
      const prBtn = root.querySelector('.bf-tc-pr-chip')
      assert.ok(prBtn, 'Card must render independent PR chip')
      prBtn!.dispatchClick()
      assert.deepEqual(openedUrls, ['https://github.com/example/repo/pull/142'])
      assert.equal(
        requests.some((r) => r.method === 'fleet.focusNeedsYou'),
        false,
        'Clicking PR chip must NOT trigger parent needsYou jump'
      )

      // Clicking single-line collab row jumps directly to peer collab
      const collabBtn = root.querySelector('.bf-tc-collab-btn')
      assert.ok(collabBtn, 'Card must render single-line collab row')
      collabBtn!.dispatchClick()
      assert.equal(requests.some((r) => r.method === 'fleet.focusPeerCollab'), true)

      // Primary click on active card identity jumps straight to Main Chat
      const idBtn = root.querySelector('.bf-tc-identity')
      assert.ok(idBtn)
      idBtn!.dispatchClick()
      assert.equal(requests.some((r) => r.method === 'fleet.focusBot'), true)

      // Secondary click on [視窗] button opens flat drawer directly on Chats tab
      const drawerBtn = root.querySelector('[data-open-drawer="bot-backend"]')
      assert.ok(drawerBtn)
      drawerBtn!.dispatchClick()
      await new Promise((r) => setTimeout(r, 25))
      const chatsTab = root.querySelector('#bf-detail-tab-chats')
      assert.equal(chatsTab?.getAttribute('aria-selected'), 'true', '[視窗] button must open Chats tab')
      root.querySelector('.bf-detail-flip-btn')?.dispatchClick()
      await new Promise((r) => setTimeout(r, 240))

      // Clicking +1 項待拍板 opens flat drawer directly on Tasks tab
      const moreNyBtn = root.querySelector('[data-open-tasks-drawer="bot-backend"]')
      assert.ok(moreNyBtn)
      moreNyBtn!.dispatchClick()
      await new Promise((r) => setTimeout(r, 25))
      const tasksTab = root.querySelector('#bf-detail-tab-tasks')
      assert.equal(tasksTab?.getAttribute('aria-selected'), 'true', '+k 待拍板 must open Tasks tab')
      root.querySelector('.bf-detail-flip-btn')?.dispatchClick()
      await new Promise((r) => setTimeout(r, 240))

      // Clicking standby unread completion badge jumps to rc-1 and marks ONLY rc-1 read (rc-2 stays unread!)
      assert.ok(root.querySelector('[data-receipt-dock="1"]'), 'Bottom dock must show when unread > 0')
      const unreadBadge = root.querySelector('[data-unread-completion="rc-1"]')
      assert.ok(unreadBadge, 'Standby bot with unread completion must show clickable unread badge')
      unreadBadge!.dispatchClick()
      await new Promise((r) => setTimeout(r, 20))
      assert.equal(
        requests.some((r) => r.method === 'fleet.focusCompletion' && (r.input as { id: string }).id === 'rc-1'),
        true
      )
      // Second unread completion rc-2 must STILL remain unread (single-item precision!)
      assert.ok(
        root.querySelector('[data-unread-completion="rc-2"]'),
        'Clicking rc-1 must NOT wipe sibling unread completion rc-2 for the same bot'
      )

      // Mark rc-2 read too -> unread becomes 0 -> bottom dock auto-hides, while ⋯ More menu still offers 近期完成!
      root.querySelector('[data-unread-completion="rc-2"]')?.dispatchClick()
      await new Promise((r) => setTimeout(r, 20))
      assert.equal(
        root.querySelector('[data-receipt-dock="1"]'),
        null,
        'Bottom dock must auto-hide when unreadCount === 0'
      )
      root.querySelector('[data-more-menu="1"]')?.dispatchClick()
      assert.ok(
        root.querySelector('[data-more-completions="1"]'),
        '⋯ More menu must still provide 1-click access to read recent completions'
      )
    } finally {
      g.document = prev.doc
      g.window = prev.win
      g.requestAnimationFrame = prev.raf
      g.cancelAnimationFrame = prev.craf
      g.HTMLElement = prev.el
      g.ResizeObserver = prev.ro
      g.orca = prev.orca
      g.__fakeActiveElement = prev.active
    }
  })

  it('8. UI/UX Designer Major fixes: WCAG 2.2 AA contrast (#92400e) & 24px target size, plus balanced 2-column masonry distribution', () => {
    const css = fs.readFileSync(path.join(SRC_DIR, 'panel/styles.css'), 'utf8')

    // Major-1: Follow Light & Glass Light needs-you pill & CTA use >= 6:1 #92400e (not <4.5:1 #b45309)
    const routeACss = css.slice(css.indexOf('Item 981 (Route A): Task-First Single-Page Command Panel'))
    assert.ok(
      routeACss.includes('html[data-bf-theme="glass-light"] .bf-tc-status--needs-you {\n  color: #92400e;\n}'),
      'Glass Light needs-you status must use #92400e for WCAG AA >= 4.5:1'
    )
    assert.equal(routeACss.includes('#b45309'), false, 'Route A light themes must replace #b45309 with #92400e')

    // Major-2: .bf-tc-more-btn meets WCAG 2.2 AA 2.5.8 (24x24 CSS px target size)
    const moreBtnRule = css.match(/(?:^|\n)\.bf-tc-more-btn\s*\{[^}]*\}/)
    assert.ok(moreBtnRule, 'Expected .bf-tc-more-btn rule')
    assert.match(moreBtnRule![0], /min-height:\s*24px/)
    assert.match(moreBtnRule![0], /min-width:\s*24px/)

    // Major-3: Balanced 2-column masonry places short cards under the shorter right column instead of locking row height
    const tall = makeBot({
      id: 'tall',
      state: 'running_needs_you',
      needsYouCount: 2,
      needsYouItems: [
        { uid: '1', number: 1, title: 'T1', question: 'Q1?', chatId: 'c1', chatKind: 'item', prLink: { label: 'PR #1', url: 'https://example.com/1' } },
        { uid: '2', number: 2, title: 'T2', question: 'Q2?', chatId: 'c2', chatKind: 'item', prLink: null }
      ],
      workers: [
        { id: 'w1', workspaceListId: null, worktreeId: null, path: '/w1', name: 'w1', repo: null, branch: null, agent: null, state: 'working', taskTitle: 'Task', terminalId: null, dispatchId: null, taskId: null, prLink: { label: 'PR #1', url: 'https://example.com/1' }, lastActivityAt: 1 }
      ],
      peerEdges: [{ peerBotId: 'p', peerBotName: 'Peer', direction: 'outbound', kind: 'pending', targetChatId: 'c', topicShort: 'Topic' }]
    })
    const short1 = makeBot({ id: 'short1', state: 'error' })
    const short2 = makeBot({ id: 'short2', state: 'waiting', waitingLabel: 'CI' })
    const short3 = makeBot({ id: 'short3', state: 'running', runningWorkerCount: 1 })
    const [left, right] = distributeCardsIntoColumns([tall, short1, short2, short3])
    assert.equal(left[0].id, 'tall', '#1 urgency card stays top-left')
    assert.equal(right[0].id, 'short1', '#2 urgency card stays top-right')
    assert.equal(right[1].id, 'short2', '#3 card fills under shorter right column instead of leaving vertical gap')
    assert.ok(right.length >= 2, 'Right column must stack shorter cards to balance tall left card')
  })

  it('9. PR review regressions: organize-mode click bubbling keeps bot-menu open, More menu ArrowDown traverses all items without double-skip, and stale async task jump cannot close a newly opened drawer', async () => {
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

    const docListeners = new Map<string, Array<(ev: unknown) => void>>()
    const now = Date.now()
    const snap = {
      seq: 1,
      generatedAt: now,
      groups: [
        { id: UNCATEGORIZED_GROUP_ID, name: '未分類', order: 99, isCustom: false, isSystemDefault: true }
      ],
      bots: [
        makeBot({ id: 'bot-a', name: 'Bot A', state: 'running', runningWorkerCount: 1 }),
        makeBot({ id: 'bot-b', name: 'Bot B', state: 'idle' })
      ],
      recentCompletions: [
        makeCompletion({ id: 'rc-a', botId: 'bot-b', botName: 'Bot B', completedAt: now - 60_000, readAt: now - 10_000 })
      ],
      summary: {
        totalBots: 2,
        needsYouBots: 0,
        needsYouItems: 0,
        runningBots: 1,
        runningWorkers: 1,
        waitingBots: 0,
        justFinishedBots: 0,
        plannedBots: 0,
        errorBots: 0
      },
      autoBannerVisible: false,
      expandedGroupId: null,
      ownerAvatarDataUrl: null,
      theme: 'follow' as const,
      degraded: { cliUnavailable: false, walWatcherActive: true }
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
      addEventListener: (type: string, fn: (ev: unknown) => void) => {
        const arr = docListeners.get(type) ?? []
        arr.push(fn)
        docListeners.set(type, arr)
      },
      removeEventListener() {},
      get activeElement() {
        return g.__fakeActiveElement ?? null
      }
    }
    g.orca = {
      locale: 'zh-TW',
      on() {},
      shell: { openExternal: async () => {} },
      plugin: {
        on() {},
        request: async (method: string) => {
          if (method === 'fleet.connect' || method === 'fleet.snapshot') return structuredClone(snap)
          return { ok: true }
        }
      }
    }

    try {
      const root = new FakeElement('main')
      root.getBoundingClientRect = () =>
        ({ left: 0, top: 0, width: 380, height: 720, right: 380, bottom: 720, x: 0, y: 0, toJSON: () => ({}) }) as DOMRect
      const app = new BotFleetApp(root as unknown as HTMLElement)
      app.init()
      await new Promise((r) => setTimeout(r, 25))

      // 9a. Open More menu and traverse ALL 7 items (5 themes + Organize + Recent completions) with ArrowDown bubbling
      const moreBtn = root.querySelector('[data-more-menu="1"]')!
      moreBtn.dispatchEventWithBubble('click', {}, docListeners)
      const popover = root.querySelector('.bf-more-menu')
      assert.ok(popover, 'More menu must open')
      const focusOrder: string[] = []
      const allMenuItems = popover!.querySelectorAll('.bf-theme-item, .bf-menu-item')
      assert.equal(allMenuItems.length, 7, 'Expected 5 theme items + Organize + Recent completions')
      allMenuItems[0].focus()
      focusOrder.push(allMenuItems[0].dataset.themeOption || allMenuItems[0].className)
      for (let step = 0; step < 6; step += 1) {
        const cur = g.__fakeActiveElement as FakeElement
        cur.dispatchEventWithBubble('keydown', { key: 'ArrowDown' }, docListeners)
        const next = g.__fakeActiveElement as FakeElement
        focusOrder.push(
          next.dataset.themeOption ||
            (next.dataset.moreOrganize ? 'organize' : next.dataset.moreCompletions ? 'completions' : 'other')
        )
      }
      assert.deepEqual(
        focusOrder,
        ['follow', 'glass-light', 'glass-dark', 'terminal', 'cvd', 'organize', 'completions'],
        'ArrowDown inside More menu must step cleanly 1-by-1 without double-skipping or trapping in themes'
      )

      // 9b. Enter Organize Mode -> click active card & standby row WITH full bubbling to document -> bot-menu stays open!
      const orgBtn = root.querySelector('[data-more-organize="1"]')!
      orgBtn.dispatchEventWithBubble('click', {}, docListeners)
      assert.ok(root.classList.contains('is-organize'), 'Must enter organize mode')

      const activeIdBtn = root.querySelector('.bf-tc-identity')!
      activeIdBtn.dispatchEventWithBubble('click', {}, docListeners)
      assert.ok(
        root.querySelector('.bf-popover'),
        'Clicking active card in organize mode must stopPropagation so bot-menu stays open'
      )

      // Close popover via document click, then click standby bot row with bubbling
      root.dispatchEventWithBubble('click', {}, docListeners)
      assert.equal(root.querySelector('.bf-popover'), null)
      const standbyBtn = root.querySelector('.bf-standby-main')!
      standbyBtn.dispatchEventWithBubble('click', {}, docListeners)
      assert.ok(
        root.querySelector('.bf-popover'),
        'Clicking standby bot row in organize mode must stopPropagation so bot-menu stays open'
      )

      // 9c. Stale async task jump on Bot A must NEVER close a newly opened Bot B drawer
      let resolveSlowFocus!: (val: { ok: boolean; method: 'bot.chats.open' }) => void
      const botA = makeBot({
        id: 'bot-a',
        name: 'Bot A',
        state: 'needs_you',
        needsYouCount: 1,
        needsYouItems: [{ uid: 'ny-a', number: 1, title: 'Slow jump', question: 'Q?', chatId: 'c-a', chatKind: 'item', prLink: null }]
      })
      const botB = makeBot({ id: 'bot-b', name: 'Bot B', state: 'idle' })
      const detailHost = new FakeElement('div')
      const trigger = new FakeElement('button')
      const ctrl = new CardDetailController(detailHost as unknown as HTMLElement, {
        getViewportSize: () => ({ width: 380, height: 720 }),
        getShellRect: () => ({ left: 0, top: 0, width: 380, height: 720, right: 380, bottom: 720 }) as DOMRect,
        getLocaleAndMsg: () => ({ locale: 'zh-TW', msg: getMessages('zh-TW') }),
        getBotById: (id) => (id === 'bot-a' ? botA : botB),
        getGroupById: () => undefined,
        getSquadGraph: () => buildSquadGraph([botA, botB]),
        fetchBotDetail: async (id) => ({
          ok: true,
          botId: id,
          name: id === 'bot-a' ? 'Bot A' : 'Bot B',
          roleSummary: '',
          state: id === 'bot-a' ? 'needs_you' : 'idle',
          waitingLabel: null,
          inProgressItems: [],
          waitingItems: [],
          needsYouItems: id === 'bot-a' ? botA.needsYouItems : [],
          plannedItems: [],
          peerEdges: [],
          recentCompletions: [],
          generatedAt: now
        }),
        populateAvatarSlot: () => {},
        onFocusBot: () => {},
        onFocusWorker: () => {},
        onFocusNeedsYou: () =>
          new Promise((resolve) => {
            resolveSlowFocus = resolve
          }),
        onFocusPeerCollab: () => {},
        findOriginCardElement: () => trigger as unknown as HTMLElement,
        prefersReducedMotion: () => true
      })

      ctrl.open(botA, trigger as unknown as HTMLElement, { initialTab: 'tasks' })
      await new Promise((r) => setTimeout(r, 20))
      const goBtn = detailHost.querySelector('.bf-detail-ny-cta')!
      goBtn.dispatchClick()

      // Before slow IPC resolves, user opens Bot B's drawer!
      ctrl.open(botB, trigger as unknown as HTMLElement, { initialTab: 'tasks' })
      assert.equal(ctrl.getOpenBotId(), 'bot-b')

      // Now Bot A's stale IPC resolves { ok: true }
      resolveSlowFocus({ ok: true, method: 'bot.chats.open' })
      await new Promise((r) => setTimeout(r, 40))
      assert.equal(ctrl.isOpen(), true, 'Stale async focus completion from Bot A must NOT close Bot B drawer')
      assert.equal(ctrl.getOpenBotId(), 'bot-b')
    } finally {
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
  })

  it('10. Custom high-res photo avatars (512x512 PNG dataUrl): concentric clipping on active card, global .bf-avatar-img scaling across all slots, and non-overlapping detail header', async () => {
    const css = fs.readFileSync(path.join(SRC_DIR, 'panel/styles.css'), 'utf8')
    const appSrc = fs.readFileSync(path.join(SRC_DIR, 'panel/app.ts'), 'utf8')

    // 10a. Global .bf-avatar-img rule must scale & crop custom <img> in EVERY slot (not just .bf-tc-avatar/.bf-standby-av)
    const globalAvatarRule = css.match(/(?:^|\n)\.bf-avatar-img[\s\S]*?\{[^}]*\}/)
    assert.ok(globalAvatarRule, 'styles.css must define a global .bf-avatar-img rule covering all avatar slots')
    assert.match(globalAvatarRule![0], /width:\s*100%/)
    assert.match(globalAvatarRule![0], /height:\s*100%/)
    assert.match(globalAvatarRule![0], /object-fit:\s*cover/)
    assert.match(globalAvatarRule![0], /object-position:\s*center/)
    assert.match(globalAvatarRule![0], /display:\s*block/)
    assert.match(globalAvatarRule![0], /border-radius:\s*inherit/)

    // 10b. Active card avatar uses concentric outer ring (.bf-tc-avatar) + inner clip slot (.bf-tc-avatar-slot)
    assert.ok(appSrc.includes("el('span', 'bf-tc-avatar-slot')"), 'Active card avatar must use concentric inner .bf-tc-avatar-slot')
    const tcAvatarRule = css.match(/(?:^|\n)\.bf-tc-avatar\s*\{[^}]*\}/)
    assert.ok(tcAvatarRule, 'Expected .bf-tc-avatar rule')
    assert.equal(/display:\s*grid/.test(tcAvatarRule![0]), false, '.bf-tc-avatar must use flex (not grid) to prevent intrinsic <img> overflow')
    assert.match(tcAvatarRule![0], /flex-shrink:\s*0|flex:\s*0\s+0/)
    assert.match(tcAvatarRule![0], /overflow:\s*hidden/)

    const tcSlotRule = css.match(/(?:^|\n)\.bf-tc-avatar-slot\s*\{[^}]*\}/)
    assert.ok(tcSlotRule, 'Expected .bf-tc-avatar-slot rule')
    assert.match(tcSlotRule![0], /overflow:\s*hidden/)
    assert.match(tcSlotRule![0], /border-radius:/)

    // 10c. Detail drawer avatar ring & slot enforce strict flex-shrink:0, overflow:hidden, and min-width:0 so 512x512 photo never overflows or overlaps title
    const detailRingRule = css.match(/(?:^|\n)\.bf-detail-avatar-ring\s*\{[^}]*\}/)
    assert.ok(detailRingRule, 'Expected .bf-detail-avatar-ring rule')
    assert.match(detailRingRule![0], /overflow:\s*hidden/)
    assert.match(detailRingRule![0], /flex-shrink:\s*0|flex:\s*0\s+0/)

    const detailSlotRule = css.match(/(?:^|\n)\.bf-detail-avatar-slot\s*\{[^}]*\}/)
    assert.ok(detailSlotRule, 'Expected .bf-detail-avatar-slot rule')
    assert.match(detailSlotRule![0], /min-width:\s*0/)
    assert.match(detailSlotRule![0], /min-height:\s*0/)
    assert.match(detailSlotRule![0], /overflow:\s*hidden/)

    // 10d. DOM mount with real PNG data URL (kind: 'image') across active card, standby row & detail drawer
    const g = globalThis as Record<string, unknown>
    const prev = {
      doc: g.document,
      win: g.window,
      raf: g.requestAnimationFrame,
      craf: g.cancelAnimationFrame,
      el: g.HTMLElement,
      ro: g.ResizeObserver,
      orca: g.orca,
      active: g.__fakeActiveElement
    }

    const samplePhotoDataUrl = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII='
    const now = Date.now()
    const snap = {
      seq: 1,
      generatedAt: now,
      groups: [{ id: UNCATEGORIZED_GROUP_ID, name: '未分類', order: 99, isCustom: false, isSystemDefault: true }],
      bots: [
        makeBot({ id: 'bot-photo-active', name: 'orca pluginer', avatarKey: 'avatar.png', state: 'running', runningWorkerCount: 1 }),
        makeBot({ id: 'bot-photo-idle', name: 'Release 发布师', avatarKey: 'avatar2.png', state: 'idle' })
      ],
      recentCompletions: [],
      summary: {
        totalBots: 2,
        needsYouBots: 0,
        needsYouItems: 0,
        runningBots: 1,
        runningWorkers: 1,
        waitingBots: 0,
        justFinishedBots: 0,
        plannedBots: 0,
        errorBots: 0
      },
      autoBannerVisible: false,
      expandedGroupId: null,
      ownerAvatarDataUrl: null,
      theme: 'glass-dark' as const,
      degraded: { cliUnavailable: false, walWatcherActive: true }
    }

    const docEl = new FakeElement('html')
    ;(docEl as unknown as { lang: string }).lang = 'zh-CN'
    g.HTMLElement = FakeElement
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
    g.orca = {
      locale: 'zh-CN',
      on() {},
      shell: { openExternal: async () => {} },
      plugin: {
        on() {},
        request: async (method: string, input: { botId?: string }) => {
          if (method === 'fleet.connect' || method === 'fleet.snapshot') return structuredClone(snap)
          if (method === 'fleet.avatar') {
            return {
              botId: input?.botId ?? 'bot-photo-active',
              avatarKey: 'avatar.png',
              dataUrl: samplePhotoDataUrl,
              kind: 'image',
              initials: 'OP',
              bgColor: '#3b82f6'
            }
          }
          if (method === 'fleet.botDetail') {
            return {
              ok: true,
              botId: 'bot-photo-active',
              name: 'orca pluginer',
              roleSummary: 'Maintainer',
              state: 'running',
              waitingLabel: null,
              inProgressItems: [],
              waitingItems: [],
              needsYouItems: [],
              plannedItems: [],
              peerEdges: [],
              recentCompletions: [],
              generatedAt: now
            }
          }
          if (method === 'fleet.botChats') {
            return { ok: true, botId: 'bot-photo-active', canCloseChats: true, openChats: [], closedChats: [], openTotal: 2, closedTotal: 0, fetchedAt: now }
          }
          return { ok: true }
        }
      }
    }

    try {
      const root = new FakeElement('main')
      root.getBoundingClientRect = () =>
        ({ left: 0, top: 0, width: 380, height: 720, right: 380, bottom: 720, x: 0, y: 0, toJSON: () => ({}) }) as DOMRect
      const app = new BotFleetApp(root as unknown as HTMLElement)
      app.init()
      await new Promise((r) => setTimeout(r, 30))

      const activeSlot = root.querySelector('.bf-tc-avatar-slot')
      assert.ok(activeSlot, 'Active card must mount .bf-tc-avatar-slot')
      assert.ok(activeSlot!.querySelector('.bf-avatar-img'), 'Active card slot must render img.bf-avatar-img')

      const standbySlot = root.querySelector('.bf-standby-av')
      assert.ok(standbySlot?.querySelector('.bf-avatar-img'), 'Standby row must render img.bf-avatar-img')

      // Open detail drawer and verify circular header avatar mounts img.bf-avatar-img
      root.querySelector('[data-open-drawer="bot-photo-active"]')?.dispatchClick()
      await new Promise((r) => setTimeout(r, 30))
      const detailSlot = root.querySelector('.bf-detail-avatar-slot')
      assert.ok(detailSlot?.querySelector('.bf-avatar-img'), 'Detail drawer header must render img.bf-avatar-img')
    } finally {
      g.document = prev.doc
      g.window = prev.win
      g.requestAnimationFrame = prev.raf
      g.cancelAnimationFrame = prev.craf
      g.HTMLElement = prev.el
      g.ResizeObserver = prev.ro
      g.orca = prev.orca
      g.__fakeActiveElement = prev.active
    }
  })
})
