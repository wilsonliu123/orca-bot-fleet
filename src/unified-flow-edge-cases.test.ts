import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { MESSAGES } from './panel/i18n.ts'
import { NeedsYouReplyStore } from './panel/needs-you-reply.ts'
import { UnifiedFlowStageController } from './panel/unified-flow-stage.ts'
import type {
  FleetBotNode,
  FleetItemDetailResponse,
  FleetKanbanDataResponse,
  FleetNeedsYouItem,
  FleetReplyNeedsYouInput,
  FleetReplyNeedsYouResponse,
  FleetStateHistoryResponse
} from './protocol.ts'

const BASE_NOW = 1_769_500_000_000

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

class FakeClassList {
  private readonly set = new Set<string>()
  private readonly onSync: () => void
  constructor(onSync: () => void) {
    this.onSync = onSync
  }
  setFromString(raw: string): void {
    this.set.clear()
    for (const part of raw.split(/\s+/)) {
      if (part) this.set.add(part)
    }
  }
  toString(): string {
    return [...this.set].join(' ')
  }
  add(...tokens: string[]): void {
    for (const t of tokens) if (t) this.set.add(t)
    this.onSync()
  }
  remove(...tokens: string[]): void {
    for (const t of tokens) this.set.delete(t)
    this.onSync()
  }
  contains(token: string): boolean {
    return this.set.has(token)
  }
  toggle(token: string, force?: boolean): boolean {
    const next = force !== undefined ? Boolean(force) : !this.set.has(token)
    if (next) this.set.add(token)
    else this.set.delete(token)
    this.onSync()
    return next
  }
}

function camelToKebab(k: string): string {
  return k.replace(/[A-Z]/g, (m) => `-${m.toLowerCase()}`)
}

function kebabToCamel(k: string): string {
  return k.replace(/-([a-z])/g, (_, ch: string) => ch.toUpperCase())
}

class FakeElement {
  readonly tagName: string
  children: FakeElement[] = []
  parentElement: FakeElement | null = null
  attrs = new Map<string, string>()
  listeners = new Map<string, Array<(ev: unknown) => void>>()
  styleProps = new Map<string, string>()
  style: Record<string, unknown>
  dataset: Record<string, string>
  classList: FakeClassList
  private _text = ''
  title = ''
  tabIndex = -1
  type = ''
  disabled = false
  checked = false
  value = ''
  name = ''

  constructor(tag: string) {
    this.tagName = tag.toUpperCase()
    this.classList = new FakeClassList(() => {
      const s = this.classList.toString()
      if (s) this.attrs.set('class', s)
      else this.attrs.delete('class')
    })
    this.style = new Proxy(
      {
        setProperty: (k: string, v: string) => {
          this.styleProps.set(k, v)
        },
        getPropertyValue: (k: string) => this.styleProps.get(k) ?? ''
      },
      {
        get: (t, p) => {
          if (typeof p === 'string' && p in t) return (t as Record<string, unknown>)[p]
          return typeof p === 'string' ? this.styleProps.get(p) ?? '' : ''
        },
        set: (_t, p, v) => {
          if (typeof p === 'string') this.styleProps.set(p, String(v))
          return true
        }
      }
    )
    this.dataset = new Proxy({} as Record<string, string>, {
      get: (_t, p) => {
        if (typeof p !== 'string') return undefined
        return this.attrs.get(`data-${camelToKebab(p)}`)
      },
      set: (_t, p, v) => {
        if (typeof p === 'string') {
          this.attrs.set(`data-${camelToKebab(p)}`, String(v))
        }
        return true
      },
      deleteProperty: (_t, p) => {
        if (typeof p === 'string') {
          this.attrs.delete(`data-${camelToKebab(p)}`)
        }
        return true
      }
    })
  }

  get className(): string {
    return this.classList.toString()
  }
  set className(val: string) {
    this.classList.setFromString(val)
    if (val) this.attrs.set('class', val)
    else this.attrs.delete('class')
  }

  get textContent(): string {
    if (this.children.length === 0) return this._text
    return this._text + this.children.map((c) => c.textContent).join('')
  }
  set textContent(v: string) {
    this._text = String(v)
    this.children = []
  }

  setAttribute(name: string, value: string): void {
    const s = String(value)
    this.attrs.set(name, s)
    if (name === 'class') this.classList.setFromString(s)
    if (name === 'disabled') this.disabled = true
  }

  getAttribute(name: string): string | null {
    return this.attrs.get(name) ?? null
  }

  hasAttribute(name: string): boolean {
    return this.attrs.has(name)
  }

  removeAttribute(name: string): void {
    this.attrs.delete(name)
    if (name === 'disabled') this.disabled = false
  }

  appendChild(child: FakeElement): FakeElement {
    if (child.tagName === '#FRAGMENT') {
      for (const c of [...child.children]) {
        this.appendChild(c)
      }
      child.children = []
      return child
    }
    if (child.parentElement) {
      child.parentElement.children = child.parentElement.children.filter((x) => x !== child)
    }
    child.parentElement = this
    this.children.push(child)
    return child
  }

  replaceChildren(...nodes: FakeElement[]): void {
    for (const c of this.children) c.parentElement = null
    this.children = []
    this._text = ''
    for (const n of nodes) this.appendChild(n)
  }

  remove(): void {
    if (!this.parentElement) return
    this.parentElement.children = this.parentElement.children.filter((x) => x !== this)
    this.parentElement = null
  }

  contains(other: unknown): boolean {
    if (other === this) return true
    return this.children.some((c) => c.contains(other))
  }

  addEventListener(type: string, fn: (ev: unknown) => void): void {
    const arr = this.listeners.get(type) ?? []
    arr.push(fn)
    this.listeners.set(type, arr)
  }

  removeEventListener(type: string, fn: (ev: unknown) => void): void {
    this.listeners.set(
      type,
      (this.listeners.get(type) ?? []).filter((f) => f !== fn)
    )
  }

  dispatchClick(): void {
    const ev = {
      type: 'click',
      target: this,
      currentTarget: this,
      bubbles: true,
      stopped: false,
      preventDefault() {},
      stopPropagation() {
        this.stopped = true
      }
    }
    let cur: FakeElement | null = this
    while (cur) {
      for (const fn of [...(cur.listeners.get('click') ?? [])]) {
        fn(ev)
      }
      if (ev.stopped) break
      cur = cur.parentElement
    }
  }

  getBoundingClientRect(): DOMRect {
    return {
      left: 0,
      top: 0,
      width: 960,
      height: 240,
      right: 960,
      bottom: 240,
      x: 0,
      y: 0,
      toJSON: () => ({})
    } as DOMRect
  }

  focus(): void {}

  matchesSingle(sel: string): boolean {
    const trimmed = sel.trim()
    if (!trimmed) return false
    const attrRe = /\[([^\]=]+)(?:="([^"]*)")?\]/g
    let rest = trimmed
    let m: RegExpExecArray | null
    while ((m = attrRe.exec(trimmed)) !== null) {
      const attrName = m[1].trim()
      const attrVal = m[2]
      if (!this.attrs.has(attrName)) return false
      if (attrVal !== undefined && this.attrs.get(attrName) !== attrVal) return false
      rest = rest.replace(m[0], '')
    }
    const classes = rest.match(/\.[a-zA-Z0-9_-]+/g) ?? []
    for (const c of classes) {
      if (!this.classList.contains(c.slice(1))) return false
      rest = rest.replace(c, '')
    }
    const tag = rest.trim()
    if (tag && tag !== '*' && this.tagName !== tag.toUpperCase()) return false
    return true
  }

  matchesSelectorChain(selector: string): boolean {
    const parts = selector.trim().split(/\s+/)
    if (!this.matchesSingle(parts[parts.length - 1])) return false
    if (parts.length === 1) return true
    let cur = this.parentElement
    let idx = parts.length - 2
    while (cur && idx >= 0) {
      if (cur.matchesSingle(parts[idx])) idx -= 1
      cur = cur.parentElement
    }
    return idx < 0
  }

  querySelectorAll(selector: string): FakeElement[] {
    const alts = selector.split(',').map((s) => s.trim()).filter(Boolean)
    const out: FakeElement[] = []
    const walk = (node: FakeElement) => {
      for (const ch of node.children) {
        if (alts.some((s) => ch.matchesSelectorChain(s))) out.push(ch)
        walk(ch)
      }
    }
    walk(this)
    return out
  }

  querySelector(selector: string): FakeElement | null {
    return this.querySelectorAll(selector)[0] ?? null
  }
}

function setupFakeDom() {
  const g = globalThis as Record<string, unknown>
  const prev = {
    document: g.document,
    window: g.window,
    HTMLElement: g.HTMLElement,
    ResizeObserver: g.ResizeObserver
  }
  const docEl = new FakeElement('html')
  const bodyEl = new FakeElement('body')
  const docListeners = new Map<string, Array<(ev: unknown) => void>>()

  g.HTMLElement = FakeElement
  g.ResizeObserver = class {
    observe(): void {}
    disconnect(): void {}
  }
  g.window = {
    innerWidth: 960,
    innerHeight: 680,
    addEventListener() {},
    removeEventListener() {},
    getComputedStyle: () => ({ getPropertyValue: () => '' })
  }
  g.document = {
    documentElement: docEl,
    body: bodyEl,
    activeElement: null,
    createElement: (tag: string) => new FakeElement(tag),
    createElementNS: (_ns: string, tag: string) => new FakeElement(tag),
    createDocumentFragment: () => new FakeElement('#FRAGMENT'),
    createTextNode: (t: string) => {
      const n = new FakeElement('#TEXT')
      n.textContent = t
      return n
    },
    addEventListener(type: string, fn: (ev: unknown) => void) {
      const arr = docListeners.get(type) ?? []
      arr.push(fn)
      docListeners.set(type, arr)
    },
    removeEventListener(type: string, fn: (ev: unknown) => void) {
      docListeners.set(
        type,
        (docListeners.get(type) ?? []).filter((f) => f !== fn)
      )
    }
  }

  return {
    host: new FakeElement('div'),
    cleanup() {
      g.document = prev.document
      g.window = prev.window
      g.HTMLElement = prev.HTMLElement
      g.ResizeObserver = prev.ResizeObserver
    }
  }
}

function makeNeedsYouItem(overrides: Partial<FleetNeedsYouItem> & { uid: string; number: number; title: string }): FleetNeedsYouItem {
  return {
    uid: overrides.uid,
    number: overrides.number,
    title: overrides.title,
    question: overrides.question ?? `Question for #${overrides.number}`,
    chatId: overrides.chatId ?? `chat-${overrides.number}`,
    updatedAt: overrides.updatedAt ?? BASE_NOW
  }
}

function makeBot(overrides: Partial<FleetBotNode> & { id: string; name: string }): FleetBotNode {
  const needsYouItems = overrides.needsYouItems ?? []
  return {
    id: overrides.id,
    name: overrides.name,
    specialty: '',
    groupId: 'grp-1',
    state: overrides.state ?? 'idle',
    paused: overrides.paused ?? false,
    unread: overrides.unread ?? false,
    needsYouCount: overrides.needsYouCount ?? needsYouItems.length,
    needsYouItems,
    plannedCount: overrides.plannedCount ?? 0,
    inProgressCount: overrides.inProgressCount ?? 0,
    runningWorkerCount: overrides.runningWorkerCount ?? 0,
    workers: overrides.workers ?? [],
    peerEdges: overrides.peerEdges ?? [],
    avatarKey: null,
    lastActivityAt: overrides.lastActivityAt ?? BASE_NOW,
    justFinishedAt: overrides.justFinishedAt ?? null,
    errorMessage: overrides.errorMessage ?? null
  }
}

function makeDetail(botId: string, itemNumber: number, prompt: string, askEventId: string): FleetItemDetailResponse {
  return {
    ok: true,
    botId,
    itemNumber,
    status: 'needs_you',
    title: `Item #${itemNumber}`,
    context: '',
    version: 1,
    askEventId,
    mode: 'structured',
    questions: [
      {
        prompt,
        multi: false,
        recommended: 0,
        options: [
          { label: `${prompt} — Yes`, detail: 'Proceed' },
          { label: `${prompt} — No`, detail: 'Cancel' }
        ]
      }
    ],
    attachments: { imageCount: 0, fileCount: 0, htmlRefCount: 0, names: [] },
    chatId: `chat-${itemNumber}`,
    pendingReply: null
  }
}

describe('PR 1 R2 regression tests (PR Reviewer Important #1-#3)', () => {
  it('1. catches up queued seq during in-flight kanban/history hydration and retries after transient error', async () => {
    const dom = setupFakeDom()
    const kanbanDeferred: Array<{ resolve: (v: FleetKanbanDataResponse) => void; reject: (e: Error) => void }> = []
    const historyDeferred: Array<{ resolve: (v: FleetStateHistoryResponse) => void; reject: (e: Error) => void }> = []
    let whisperRefreshes = 0

    const bot = makeBot({ id: 'bot-seq', name: 'SeqBot', state: 'running', inProgressCount: 1 })

    const stage = new UnifiedFlowStageController(dom.host as unknown as HTMLElement, {
      populateAvatarSlot: (slot, b) => {
        slot.textContent = b.name.slice(0, 2)
      },
      fetchFlowSplitRatio: async () => ({ ok: true, ratio: 0.38 }),
      persistFlowSplitRatio: async (r) => ({ ok: true, ratio: r }),
      fetchStateHistory: () =>
        new Promise<FleetStateHistoryResponse>((resolve, reject) => {
          historyDeferred.push({ resolve, reject })
        }),
      fetchKanbanData: () =>
        new Promise<FleetKanbanDataResponse>((resolve, reject) => {
          kanbanDeferred.push({ resolve, reject })
        }),
      onFocusBot: () => {},
      onFocusNeedsYou: () => {},
      onFocusWorker: () => {},
      onFocusPeerCollab: () => {},
      onFocusCompletion: () => {},
      onOpenBotDetail: () => {},
      onMarkAllCompletionsRead: () => {},
      onWhisperStateChanged: () => {
        whisperRefreshes += 1
      },
      prefersReducedMotion: () => true,
      now: () => BASE_NOW
    })

    try {
      // seq 1 kicks off initial requests
      stage.update({
        bots: [bot],
        recentCompletions: [],
        seq: 1,
        generatedAt: BASE_NOW,
        width: 960,
        height: 680,
        locale: 'en',
        msg: MESSAGES.en
      })
      assert.equal(kanbanDeferred.length, 1)
      assert.equal(historyDeferred.length, 1)

      // seq 2 arrives WHILE seq 1 is still in-flight
      stage.update({
        bots: [bot],
        recentCompletions: [],
        seq: 2,
        generatedAt: BASE_NOW + 1000,
        width: 960,
        height: 680,
        locale: 'en',
        msg: MESSAGES.en
      })
      assert.equal(kanbanDeferred.length, 1, 'Should not overlap concurrent kanban RPCs')
      assert.equal(historyDeferred.length, 1, 'Should not overlap concurrent history RPCs')

      // Resolve seq 1 -> finally MUST immediately trigger catch-up for seq 2
      kanbanDeferred[0].resolve({
        generatedAt: BASE_NOW,
        seq: 1,
        bots: {
          [bot.id]: {
            botId: bot.id,
            inProgressItems: [{ uid: 't1', number: 1, title: 'Task Seq 1', status: 'in_progress', updatedAt: BASE_NOW }],
            plannedItems: [],
            waitingItems: [],
            needsYouItems: [],
            truncatedCounts: { planned: 0, inProgress: 0, waiting: 0, needsYou: 0 }
          }
        },
        automations: [],
        automationsStatus: 'empty'
      })
      historyDeferred[0].resolve({
        transitions: [],
        observedStateSinceByBotId: {},
        trackingSinceAt: BASE_NOW,
        capped: false
      })
      await sleep(20)

      assert.equal(kanbanDeferred.length, 2, 'Must catch up seq 2 for kanbanData once seq 1 settles')
      assert.equal(historyDeferred.length, 2, 'Must catch up seq 2 for stateHistory once seq 1 settles')

      // Resolve seq 2 -> DOM and Whisper reflect seq 2
      kanbanDeferred[1].resolve({
        generatedAt: BASE_NOW + 1000,
        seq: 2,
        bots: {
          [bot.id]: {
            botId: bot.id,
            inProgressItems: [{ uid: 't2', number: 2, title: 'Task Seq 2 Fresh', status: 'in_progress', updatedAt: BASE_NOW + 1000 }],
            plannedItems: [],
            waitingItems: [],
            needsYouItems: [],
            truncatedCounts: { planned: 0, inProgress: 0, waiting: 0, needsYou: 0 }
          }
        },
        automations: [],
        automationsStatus: 'empty'
      })
      historyDeferred[1].resolve({
        transitions: [
          {
            id: 'tr-seq2',
            botId: bot.id,
            botName: bot.name,
            from: 'planned',
            to: 'running',
            at: BASE_NOW + 1000
          }
        ],
        observedStateSinceByBotId: { [bot.id]: BASE_NOW + 1000 },
        trackingSinceAt: BASE_NOW,
        capped: false
      })
      await sleep(20)

      assert.ok(dom.host.textContent.includes('Task Seq 2 Fresh'), 'List must display seq 2 task')
      assert.ok(whisperRefreshes >= 2)
      const whisper = stage.buildWhisperElement([bot], MESSAGES.en) as unknown as FakeElement
      assert.ok(whisper.textContent.includes('· 1'), 'Whisper must display seq 2 transition')

      // Transient RPC error on seq 3 must NOT poison lastSeq -> retry on next update(seq: 3)
      stage.update({
        bots: [bot],
        recentCompletions: [],
        seq: 3,
        generatedAt: BASE_NOW + 2000,
        width: 960,
        height: 680,
        locale: 'en',
        msg: MESSAGES.en
      })
      assert.equal(kanbanDeferred.length, 3)
      assert.equal(historyDeferred.length, 3)
      kanbanDeferred[2].reject(new Error('transient'))
      historyDeferred[2].reject(new Error('transient'))
      await sleep(20)

      stage.update({
        bots: [bot],
        recentCompletions: [],
        seq: 3,
        generatedAt: BASE_NOW + 2500,
        width: 960,
        height: 680,
        locale: 'en',
        msg: MESSAGES.en
      })
      assert.equal(kanbanDeferred.length, 4, 'Failed seq 3 must retry on next update(seq: 3)')
      assert.equal(historyDeferred.length, 4, 'Failed seq 3 history must retry on next update(seq: 3)')
    } finally {
      stage.dispose()
      dom.cleanup()
    }
  })

  it('2. dispatches only the replied urgent card and waits for all items before marking multi-item Bot token dispatched', async () => {
    const dom = setupFakeDom()
    const item10 = makeNeedsYouItem({ uid: 'u-10', number: 10, title: 'Approve DB migration' })
    const item11 = makeNeedsYouItem({ uid: 'u-11', number: 11, title: 'Approve DNS cutover' })
    const bot = makeBot({
      id: 'bot-multi',
      name: 'MultiBot',
      state: 'needs_you',
      needsYouCount: 2,
      needsYouItems: [item10, item11]
    })

    const replyCalls: FleetReplyNeedsYouInput[] = []
    const nyStore = new NeedsYouReplyStore({
      fetchItemDetail: async ({ botId, itemNumber }) =>
        makeDetail(botId, itemNumber, `Prompt #${itemNumber}`, `evt-${itemNumber}`),
      replyNeedsYou: async (input): Promise<FleetReplyNeedsYouResponse> => {
        replyCalls.push(input)
        return { ok: true, code: 'sent', sentAt: BASE_NOW + 100, requestId: `req-${input.itemNumber}` }
      },
      onFocusNeedsYou: () => {},
      getMsg: () => MESSAGES.en,
      getLocale: () => 'en',
      now: () => BASE_NOW
    })

    const stage = new UnifiedFlowStageController(dom.host as unknown as HTMLElement, {
      populateAvatarSlot: (slot, b) => {
        slot.textContent = b.name.slice(0, 2)
      },
      fetchFlowSplitRatio: async () => ({ ok: true, ratio: 0.38 }),
      persistFlowSplitRatio: async (r) => ({ ok: true, ratio: r }),
      fetchStateHistory: async () => ({
        transitions: [],
        observedStateSinceByBotId: {},
        trackingSinceAt: BASE_NOW,
        capped: false
      }),
      fetchKanbanData: async () => ({
        generatedAt: BASE_NOW,
        seq: 1,
        bots: {},
        automations: [],
        automationsStatus: 'empty'
      }),
      onFocusBot: () => {},
      onFocusNeedsYou: () => {},
      onFocusWorker: () => {},
      onFocusPeerCollab: () => {},
      onFocusCompletion: () => {},
      onOpenBotDetail: () => {},
      onMarkAllCompletionsRead: () => {},
      nyReplyStore: nyStore,
      prefersReducedMotion: () => true,
      now: () => BASE_NOW
    })

    try {
      nyStore.syncWithBots([bot])
      stage.update({
        bots: [bot],
        recentCompletions: [],
        seq: 1,
        generatedAt: BASE_NOW,
        width: 960,
        height: 680,
        locale: 'en',
        msg: MESSAGES.en
      })
      await sleep(35)

      const card10 = dom.host.querySelector('[data-flow-urgent-card="bot-multi"][data-flow-urgent-item="10"]')
      const card11 = dom.host.querySelector('[data-flow-urgent-card="bot-multi"][data-flow-urgent-item="11"]')
      assert.ok(card10 && card11, 'Expected both #10 and #11 urgent cards')

      // Reply ONLY to #10
      const opt10 = card10.querySelector('[data-ny-opt-q="0"][data-ny-opt-idx="0"]')
      const submit10 = card10.querySelector('[data-ny-submit="1"]')
      assert.ok(opt10 && submit10)
      opt10.dispatchClick()
      await sleep(10)
      submit10.dispatchClick()
      await sleep(30)

      assert.equal(replyCalls.length, 1)
      assert.equal(card10.getAttribute('data-dispatched'), 'true', 'Card #10 must be dispatched')
      assert.equal(card10.classList.contains('is-dispatched'), true)
      assert.equal(card11.getAttribute('data-dispatched'), 'false', 'Unreplied card #11 must stay non-dispatched')
      assert.equal(card11.classList.contains('is-dispatched'), false)

      const tokAfterOne = dom.host.querySelector('[data-flow-bot-id="bot-multi"]')!
      assert.equal(
        tokAfterOne.classList.contains('is-dispatched'),
        false,
        'Bot token must NOT turn dispatched while #11 is still pending'
      )
      assert.equal(
        tokAfterOne.querySelector('.bf-tok-bead')?.textContent,
        '2',
        'Bot token count bead must NOT be overwritten with ↗ while #11 is still pending'
      )
      assert.equal(
        dom.host.querySelector('[data-flow-return-active="true"]') !== null,
        true,
        'Return groove must still light up when at least 1 item is dispatched'
      )

      // Now reply to #11 -> all items dispatched -> Bot token flips to dispatched + ↗
      const opt11 = card11.querySelector('[data-ny-opt-q="0"][data-ny-opt-idx="0"]')
      const submit11 = card11.querySelector('[data-ny-submit="1"]')
      assert.ok(opt11 && submit11)
      opt11.dispatchClick()
      await sleep(10)
      submit11.dispatchClick()
      await sleep(30)

      assert.equal(replyCalls.length, 2)
      assert.equal(card11.getAttribute('data-dispatched'), 'true')
      assert.equal(card11.classList.contains('is-dispatched'), true)
      assert.equal(
        tokAfterOne.classList.contains('is-dispatched'),
        true,
        'Bot token must flip to .is-dispatched once ALL items are dispatched'
      )
      assert.equal(tokAfterOne.querySelector('.bf-tok-bead')?.textContent, '↗')
    } finally {
      stage.dispose()
      nyStore.dispose()
      dom.cleanup()
    }
  })

  it('3. auto-refreshes stale question on non-last expanded flow card when multiple flow cards are open simultaneously', async () => {
    const dom = setupFakeDom()
    const itemA1 = makeNeedsYouItem({ uid: 'u-a1', number: 1, title: 'A decision', question: 'Round 1 question A?' })
    const itemB2 = makeNeedsYouItem({ uid: 'u-b2', number: 2, title: 'B decision', question: 'Round 1 question B?' })
    const botA = makeBot({ id: 'bot-a', name: 'BotA', state: 'needs_you', needsYouItems: [itemA1] })
    const botB = makeBot({ id: 'bot-b', name: 'BotB', state: 'needs_you', needsYouItems: [itemB2] })

    let promptA = 'Round 1 question A?'
    let askEventIdA = 'evt-a-1'
    const detailCalls: Array<{ botId: string; itemNumber: number; forceRefresh?: boolean }> = []

    const nyStore = new NeedsYouReplyStore({
      fetchItemDetail: async (input) => {
        detailCalls.push(input)
        if (input.botId === 'bot-a') {
          return makeDetail('bot-a', 1, promptA, askEventIdA)
        }
        return makeDetail('bot-b', 2, 'Round 1 question B?', 'evt-b-1')
      },
      replyNeedsYou: async (input) => ({
        ok: true,
        code: 'sent',
        sentAt: BASE_NOW + 100,
        requestId: `req-${input.itemNumber}`
      }),
      onFocusNeedsYou: () => {},
      getMsg: () => MESSAGES.en,
      getLocale: () => 'en',
      now: () => BASE_NOW
    })

    const stage = new UnifiedFlowStageController(dom.host as unknown as HTMLElement, {
      populateAvatarSlot: (slot, b) => {
        slot.textContent = b.name.slice(0, 2)
      },
      fetchFlowSplitRatio: async () => ({ ok: true, ratio: 0.38 }),
      persistFlowSplitRatio: async (r) => ({ ok: true, ratio: r }),
      fetchStateHistory: async () => ({
        transitions: [],
        observedStateSinceByBotId: {},
        trackingSinceAt: BASE_NOW,
        capped: false
      }),
      fetchKanbanData: async () => ({
        generatedAt: BASE_NOW,
        seq: 1,
        bots: {},
        automations: [],
        automationsStatus: 'empty'
      }),
      onFocusBot: () => {},
      onFocusNeedsYou: () => {},
      onFocusWorker: () => {},
      onFocusPeerCollab: () => {},
      onFocusCompletion: () => {},
      onOpenBotDetail: () => {},
      onMarkAllCompletionsRead: () => {},
      nyReplyStore: nyStore,
      prefersReducedMotion: () => true,
      now: () => BASE_NOW
    })

    try {
      nyStore.syncWithBots([botA, botB])
      stage.update({
        bots: [botA, botB],
        recentCompletions: [],
        seq: 1,
        generatedAt: BASE_NOW,
        width: 960,
        height: 680,
        locale: 'en',
        msg: MESSAGES.en
      })
      await sleep(35)

      // Both cards are open simultaneously; openKeyBySurface.get('flow') points to 'bot-b:2'
      assert.equal(nyStore.getOpenKey('flow'), 'bot-b:2')
      assert.equal(nyStore.isOpenAnywhere('bot-a:1'), true, 'Non-last open flow card must report isOpenAnywhere === true')
      assert.equal(nyStore.isOpenAnywhere('bot-b:2'), true)

      // Bot A updates #1's question -> syncWithBots MUST auto-trigger forceRefresh for bot-a::1
      promptA = 'Round 2 updated question A?'
      askEventIdA = 'evt-a-2'
      const botAUpdated = makeBot({
        id: 'bot-a',
        name: 'BotA',
        state: 'needs_you',
        needsYouItems: [{ ...itemA1, question: promptA }]
      })

      detailCalls.length = 0
      nyStore.syncWithBots([botAUpdated, botB])
      await sleep(35)

      assert.equal(
        detailCalls.some((c) => c.botId === 'bot-a' && c.itemNumber === 1 && c.forceRefresh === true),
        true,
        'Updating question on non-last open flow card must auto-trigger forceRefresh loadDetail'
      )

      const cardA = dom.host.querySelector('[data-flow-urgent-card="bot-a"][data-flow-urgent-item="1"]')!
      assert.ok(
        cardA.textContent.includes('Round 2 updated question A? — Yes'),
        `Card A must render refreshed Round 2 options, got: ${cardA.textContent}`
      )
    } finally {
      stage.dispose()
      nyStore.dispose()
      dom.cleanup()
    }
  })
})
