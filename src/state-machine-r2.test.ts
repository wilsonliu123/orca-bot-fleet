import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { getMessages } from './panel/i18n.ts'
import { GantryStageController } from './panel/gantry-stage.ts'
import { KanbanStageController } from './panel/kanban-stage.ts'
import {
  NeedsYouReplyStore,
  type NeedsYouReplyItemRef
} from './panel/needs-you-reply.ts'
import { OfficeStageController } from './panel/office-stage.ts'
import { StateMachineStageController } from './panel/state-machine-stage.ts'
import type {
  FleetBotNode,
  FleetGroup,
  FleetItemDetailResponse,
  FleetNeedsYouItem,
  FleetStateHistoryResponse
} from './protocol.ts'

const BASE_NOW = 1_769_300_000_000

class FakeClassList {
  private set = new Set<string>()
  add(...tokens: string[]): void {
    for (const t of tokens) if (t) this.set.add(t)
  }
  remove(...tokens: string[]): void {
    for (const t of tokens) this.set.delete(t)
  }
  toggle(token: string, force?: boolean): boolean {
    const next = force ?? !this.set.has(token)
    if (next) this.set.add(token)
    else this.set.delete(token)
    return next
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

function kebabFromCamel(prop: string): string {
  return `data-${prop.replace(/[A-Z]/g, (ch) => `-${ch.toLowerCase()}`)}`
}

class FakeEl {
  readonly tagName: string
  type = ''
  value = ''
  title = ''
  placeholder = ''
  disabled = false
  hidden = false
  tabIndex = 0
  private _text = ''
  readonly classList = new FakeClassList()
  readonly style: Record<string, string> = {
    setProperty: ((k: string, v: string) => {
      ;(this.style as Record<string, string>)[k] = v
    }) as unknown as string
  }
  readonly attrs = new Map<string, string>()
  readonly dataset: Record<string, string>
  children: FakeEl[] = []
  parentElement: FakeEl | null = null
  listeners = new Map<string, Array<(ev: unknown) => void>>()
  replaceChildrenCount = 0

  constructor(tag: string) {
    this.tagName = tag.toUpperCase()
    const attrs = this.attrs
    this.dataset = new Proxy<Record<string, string>>(
      {},
      {
        get(_t, prop) {
          if (typeof prop !== 'string') return undefined
          return attrs.get(kebabFromCamel(prop))
        },
        set(_t, prop, val) {
          if (typeof prop === 'string') attrs.set(kebabFromCamel(prop), String(val))
          return true
        }
      }
    )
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
    this._text = String(val ?? '')
    this.children = []
  }
  setAttribute(k: string, v: string): void {
    this.attrs.set(k, String(v))
    if (k === 'class') this.className = String(v)
    if (k === 'hidden') this.hidden = true
  }
  getAttribute(k: string): string | null {
    return this.attrs.get(k) ?? null
  }
  removeAttribute(k: string): void {
    this.attrs.delete(k)
    if (k === 'hidden') this.hidden = false
  }
  appendChild<T extends FakeEl>(child: T): T {
    if (child.tagName === '#FRAGMENT') {
      for (const grand of child.children) {
        grand.parentElement = this
        this.children.push(grand)
      }
      child.children = []
      return child
    }
    if (child.parentElement && child.parentElement !== this) {
      child.parentElement.children = child.parentElement.children.filter((c) => c !== child)
    }
    child.parentElement = this
    this.children.push(child)
    return child
  }
  append(...nodes: Array<FakeEl | string>): void {
    for (const n of nodes) {
      if (typeof n === 'string') {
        const txt = new FakeEl('#TEXT')
        txt.textContent = n
        this.appendChild(txt)
      } else {
        this.appendChild(n)
      }
    }
  }
  replaceChildren(...nodes: FakeEl[]): void {
    this.replaceChildrenCount += 1
    for (const old of this.children) old.parentElement = null
    this.children = []
    this._text = ''
    for (const n of nodes) this.appendChild(n)
  }
  remove(): void {
    if (!this.parentElement) return
    this.parentElement.children = this.parentElement.children.filter((c) => c !== this)
    this.parentElement = null
  }
  focus(): void {}
  getBoundingClientRect(): {
    left: number
    top: number
    width: number
    height: number
    right: number
    bottom: number
  } {
    return { left: 0, top: 0, width: 820, height: 600, right: 820, bottom: 600 }
  }
  closest(selector: string): FakeEl | null {
    let cur: FakeEl | null = this
    while (cur) {
      if (cur.matchesSimple(selector)) return cur
      cur = cur.parentElement
    }
    return null
  }
  addEventListener(type: string, fn: (ev: unknown) => void): void {
    const arr = this.listeners.get(type) ?? []
    arr.push(fn)
    this.listeners.set(type, arr)
  }
  click(): void {
    const ev = {
      type: 'click',
      target: this,
      currentTarget: this,
      preventDefault() {},
      stopPropagation() {}
    }
    for (const fn of [...(this.listeners.get('click') ?? [])]) fn(ev)
  }
  contains(node: unknown): boolean {
    if (node === this) return true
    return this.children.some((c) => c.contains(node))
  }
  private matchesSimple(sel: string): boolean {
    let s = sel.trim()
    if (!s) return false
    const tagMatch = s.match(/^[a-zA-Z][a-zA-Z0-9-]*/)
    if (tagMatch) {
      if (this.tagName !== tagMatch[0].toUpperCase()) return false
      s = s.slice(tagMatch[0].length)
    }
    const tokenRe = /\.([a-zA-Z0-9_-]+)|\[([a-zA-Z0-9_-]+)(?:="([^"]*)")?\]/g
    let consumed = ''
    let m: RegExpExecArray | null
    while ((m = tokenRe.exec(s)) !== null) {
      consumed += m[0]
      if (m[1] !== undefined && !this.classList.contains(m[1])) return false
      if (m[2] !== undefined) {
        const val = this.getAttribute(m[2])
        if (m[3] === undefined) {
          if (val === null) return false
        } else if (val !== m[3]) {
          return false
        }
      }
    }
    return consumed.length === s.length
  }
  querySelector(selector: string): FakeEl | null {
    return this.querySelectorAll(selector)[0] ?? null
  }
  querySelectorAll(selector: string): FakeEl[] {
    const out: FakeEl[] = []
    const visit = (node: FakeEl) => {
      for (const ch of node.children) {
        if (ch.matchesSimple(selector)) out.push(ch)
        visit(ch)
      }
    }
    visit(this)
    return out
  }
}

async function withFakeDom(run: () => Promise<void>): Promise<void> {
  const g = globalThis as Record<string, unknown>
  const prevDoc = g.document
  g.document = {
    hidden: false,
    visibilityState: 'visible',
    createElement: (tag: string) => new FakeEl(tag),
    createElementNS: (_ns: string, tag: string) => new FakeEl(tag),
    createDocumentFragment: () => new FakeEl('#FRAGMENT'),
    createTextNode: (text: string) => {
      const n = new FakeEl('#TEXT')
      n.textContent = text
      return n
    },
    addEventListener: () => {},
    removeEventListener: () => {}
  }
  try {
    await run()
  } finally {
    if (prevDoc === undefined) delete g.document
    else g.document = prevDoc
  }
}

function makeBot(
  overrides: Partial<FleetBotNode> & { id: string; name: string; state: FleetBotNode['state'] }
): FleetBotNode {
  const items = overrides.needsYouItems ?? []
  const isNy = overrides.state === 'needs_you' || overrides.state === 'running_needs_you'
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
    needsYouCount: overrides.needsYouCount ?? (isNy ? Math.max(1, items.length) : 0),
    needsYouItems: items,
    waitingCount: overrides.waitingCount ?? 0,
    plannedCount: overrides.plannedCount ?? 0,
    inProgressCount: overrides.inProgressCount ?? 0,
    waitingLabel: overrides.waitingLabel ?? null,
    peerEdges: overrides.peerEdges ?? [],
    runningWorkerCount: overrides.runningWorkerCount ?? 0,
    workers: overrides.workers ?? [],
    lastActivityAt: overrides.lastActivityAt ?? BASE_NOW - 10_000,
    justFinishedAt: overrides.justFinishedAt ?? null,
    specialty: overrides.specialty ?? 'Engineering',
    ...overrides
  }
}

function makeNyItem(number: number, uid = `u-${number}`): FleetNeedsYouItem {
  return {
    uid,
    number,
    title: `Decision #${number}`,
    question: `Proceed with #${number}?`,
    chatId: `chat-${number}`,
    chatKind: 'side',
    prLink: null
  }
}

function makeDetail(botId: string, itemNumber: number): FleetItemDetailResponse {
  return {
    ok: true,
    botId,
    itemNumber,
    status: 'needs_you',
    version: 1,
    askEventId: `ask-${itemNumber}`,
    mode: 'structured',
    title: `Decision #${itemNumber}`,
    context: 'R2 verification',
    questions: [
      {
        prompt: `Approve #${itemNumber}?`,
        multi: false,
        recommended: 0,
        options: [
          { label: 'Approve', detail: 'Continue' },
          { label: 'Hold', detail: 'Wait' }
        ]
      }
    ],
    attachments: { imageCount: 0, fileCount: 0, htmlRefCount: 0, names: [] },
    chatId: `chat-${itemNumber}`,
    pendingReply: null
  }
}

function sleep(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms))
}

describe('StateMachineStageController R2 fixes', () => {
  it('1. stamps data-avatar-bot on all 5 avatar slots (token face, sheet header, sheet list row, transit orb, whisper row)', async () => {
    await withFakeDom(async () => {
      const host = new FakeEl('div')
      const botNy = makeBot({
        id: 'bot-av-ny',
        name: 'AvatarNY',
        state: 'needs_you',
        needsYouItems: [makeNyItem(101)]
      })
      const botIdle = makeBot({ id: 'bot-av-idle', name: 'AvatarIdle', state: 'idle' })

      const store = new NeedsYouReplyStore({
        fetchItemDetail: async ({ botId, itemNumber }) => makeDetail(botId, itemNumber),
        replyNeedsYou: async () => ({ ok: true, code: 'sent', sentAt: BASE_NOW, requestId: 'r-1' }),
        onFocusNeedsYou: () => {},
        now: () => BASE_NOW
      })

      const history: FleetStateHistoryResponse = {
        transitions: [
          {
            id: 'tr-av-1',
            botId: 'bot-av-ny',
            botName: 'AvatarNY',
            from: 'running',
            to: 'needs_you',
            at: BASE_NOW - 2_000
          }
        ],
        observedStateSinceByBotId: { 'bot-av-ny': BASE_NOW - 2_000 },
        trackingSinceAt: BASE_NOW - 60_000,
        capped: false
      }

      const stage = new StateMachineStageController(host as unknown as HTMLElement, {
        populateAvatarSlot: (slot, bot) => {
          slot.textContent = bot.name.slice(0, 2)
        },
        fetchStateHistory: async () => history,
        onFocusBot: () => {},
        onFocusNeedsYou: () => {},
        onFocusPeerCollab: () => {},
        onOpenBotDetail: () => {},
        onOpenBotMenu: () => {},
        onOpenExternalPr: () => {},
        nyReplyStore: store,
        prefersReducedMotion: () => true,
        isCvdTheme: () => false
      })

      try {
        stage.setHidden(false)
        stage.update({
          bots: [botNy, botIdle],
          seq: 1,
          width: 820,
          locale: 'en',
          msg: getMessages('en'),
          organizeMode: false
        })
        await sleep(25)

        // Dispatch item #101 so transit orb mounts
        store.selectOption('bot-av-ny', 101, 0, 0, false)
        await store.submit('bot-av-ny', 101)
        await sleep(15)

        // 1) Token face
        const tokFace = host.querySelector('.sm-tok-face')
        assert.equal(tokFace?.getAttribute('data-avatar-bot'), 'bot-av-ny')

        // 2) Transit orb avatar
        const transitOrb = host.querySelector('[data-sm-transit-orb]')
        assert.ok(transitOrb, 'Expected transit orb')
        assert.equal(
          transitOrb.querySelector('.sm-transit-av')?.getAttribute('data-avatar-bot'),
          'bot-av-ny'
        )

        // 3) Sheet bot header avatar
        const sheetHeadAv = host.querySelector('.sm-sheet-head')?.querySelector('.sm-sheet-av')
        assert.equal(sheetHeadAv?.getAttribute('data-avatar-bot'), 'bot-av-ny')

        // 4) Whisper popover transition row avatar
        host.querySelector('[data-sm-whisper]')?.click()
        const whisperRowAv = host.querySelector('.sm-tr-row')?.querySelector('.sm-transit-av')
        assert.equal(whisperRowAv?.getAttribute('data-avatar-bot'), 'bot-av-ny')

        // 5) Sheet list row avatar (click idle socket)
        host.querySelector('[data-sm-state="idle"]')?.click()
        const listRowAv = host.querySelector('.sm-sheet-row')?.querySelector('.sm-sheet-av')
        assert.equal(listRowAv?.getAttribute('data-avatar-bot'), 'bot-av-idle')
      } finally {
        stage.dispose()
        store.dispose()
      }
    })
  })

  it('2. does not unmount NeedsYouReplyPanel when fetchStateHistory resolves or pulse/echo timers fire', async () => {
    await withFakeDom(async () => {
      const host = new FakeEl('div')
      const botNy = makeBot({
        id: 'bot-focus-ny',
        name: 'FocusNY',
        state: 'needs_you',
        needsYouItems: [makeNyItem(201)]
      })
      const botMover = makeBot({ id: 'bot-mover', name: 'Mover', state: 'idle' })

      const store = new NeedsYouReplyStore({
        fetchItemDetail: async ({ botId, itemNumber }) => makeDetail(botId, itemNumber),
        replyNeedsYou: async () => ({ ok: true, code: 'sent', sentAt: BASE_NOW, requestId: 'r-2' }),
        onFocusNeedsYou: () => {},
        now: () => BASE_NOW
      })

      let resolveHistory!: (res: FleetStateHistoryResponse) => void
      let historyCalls = 0

      const stage = new StateMachineStageController(host as unknown as HTMLElement, {
        populateAvatarSlot: () => {},
        fetchStateHistory: () =>
          new Promise<FleetStateHistoryResponse>((resolve) => {
            historyCalls += 1
            if (historyCalls === 1) {
              resolveHistory = resolve
            } else {
              resolve({
                transitions: [
                  {
                    id: 'tr-m-1',
                    botId: 'bot-mover',
                    botName: 'Mover',
                    from: 'idle',
                    to: 'running',
                    at: BASE_NOW
                  }
                ],
                observedStateSinceByBotId: {
                  'bot-focus-ny': Date.now() - 120_000,
                  'bot-mover': BASE_NOW
                },
                trackingSinceAt: BASE_NOW - 60_000,
                capped: false
              })
            }
          }),
        onFocusBot: () => {},
        onFocusNeedsYou: () => {},
        onFocusPeerCollab: () => {},
        onOpenBotDetail: () => {},
        onOpenBotMenu: () => {},
        onOpenExternalPr: () => {},
        nyReplyStore: store,
        prefersReducedMotion: () => false,
        isCvdTheme: () => false
      })

      try {
        stage.setHidden(false)
        stage.update({
          bots: [botNy, botMover],
          seq: 1,
          width: 820,
          locale: 'en',
          msg: getMessages('en'),
          organizeMode: false
        })
        await sleep(25)

        const sheet = host.querySelector('[data-sm-sheet]')!
        const panelBefore = sheet.querySelector('[data-ny-reply-panel="201"]')!
        assert.ok(panelBefore, 'Expected mounted NeedsYouReplyPanel')

        // Resolve async fetchStateHistory -> must NOT rebuild sheet or detach panelBefore
        const replaceCountBeforeHistory = sheet.replaceChildrenCount
        resolveHistory({
          transitions: [
            {
              id: 'tr-h-1',
              botId: 'bot-focus-ny',
              botName: 'FocusNY',
              from: 'running',
              to: 'needs_you',
              at: Date.now() - 120_000
            }
          ],
          observedStateSinceByBotId: { 'bot-focus-ny': Date.now() - 120_000 },
          trackingSinceAt: BASE_NOW - 60_000,
          capped: false
        })
        await sleep(20)

        assert.equal(
          sheet.replaceChildrenCount,
          replaceCountBeforeHistory,
          'refreshStateHistory() must update whisper and dwell in place without rebuilding sm-sheet'
        )
        assert.strictEqual(sheet.querySelector('[data-ny-reply-panel="201"]'), panelBefore)
        assert.equal(sheet.querySelector('.sm-sheet-dwell')?.textContent, '2m')

        // Trigger incremental transition on another bot so pulse/echo timers fire (520ms, 720ms, 920ms)
        stage.update({
          bots: [botNy, { ...botMover, state: 'running' }],
          seq: 2,
          width: 820,
          locale: 'en',
          msg: getMessages('en'),
          organizeMode: false
        })
        const replaceCountAfterPatch = sheet.replaceChildrenCount

        // Wait past pulseTimer (720ms) and echoDelay+echoClear (920ms)
        await sleep(1_050)

        assert.equal(
          sheet.replaceChildrenCount,
          replaceCountAfterPatch,
          'pulseTimer / echoDelayTimer / echoClearTimer must NEVER rebuild sm-sheet or unmount NeedsYouReplyPanel'
        )
        assert.strictEqual(sheet.querySelector('[data-ny-reply-panel="201"]'), panelBefore)
      } finally {
        stage.dispose()
        store.dispose()
      }
    })
  })

  it('3. keeps bot non-dispatched with 0 transit orbs when only 1 of 2 needs_you items is dispatched, then shows transit orb when both are dispatched', async () => {
    await withFakeDom(async () => {
      const host = new FakeEl('div')
      const botDual = makeBot({
        id: 'bot-dual-ny',
        name: 'DualGate',
        state: 'needs_you',
        needsYouCount: 2,
        needsYouItems: [makeNyItem(301), makeNyItem(302)]
      })

      const store = new NeedsYouReplyStore({
        fetchItemDetail: async ({ botId, itemNumber }) => makeDetail(botId, itemNumber),
        replyNeedsYou: async () => ({ ok: true, code: 'sent', sentAt: BASE_NOW, requestId: 'r-3' }),
        onFocusNeedsYou: () => {},
        now: () => BASE_NOW
      })

      const stage = new StateMachineStageController(host as unknown as HTMLElement, {
        populateAvatarSlot: () => {},
        fetchStateHistory: async () => ({
          transitions: [],
          observedStateSinceByBotId: {},
          trackingSinceAt: BASE_NOW,
          capped: false
        }),
        onFocusBot: () => {},
        onFocusNeedsYou: () => {},
        onFocusPeerCollab: () => {},
        onOpenBotDetail: () => {},
        onOpenBotMenu: () => {},
        onOpenExternalPr: () => {},
        nyReplyStore: store,
        prefersReducedMotion: () => true,
        isCvdTheme: () => false
      })

      try {
        stage.setHidden(false)
        stage.update({
          bots: [botDual],
          seq: 1,
          width: 820,
          locale: 'en',
          msg: getMessages('en'),
          organizeMode: false
        })
        await sleep(25)

        // Reply ONLY to item #301 (item #302 still needs_you)
        store.selectOption('bot-dual-ny', 301, 0, 0, false)
        await store.submit('bot-dual-ny', 301)
        await sleep(20)

        const tokAfterOne = host.querySelector('[data-sm-bot-id="bot-dual-ny"]')!
        assert.equal(
          tokAfterOne.classList.contains('is-dispatched'),
          false,
          'Token must NOT show is-dispatched when 1 of 2 needs_you items is still pending'
        )
        assert.equal(
          host.querySelectorAll('[data-sm-transit-orb]').length,
          0,
          'Must render 0 [data-sm-transit-orb] elements while item #302 is still unaddressed'
        )

        // Now reply to item #302 as well -> all items dispatched -> is-dispatched + transit orb appear
        const ref302: NeedsYouReplyItemRef = {
          botId: 'bot-dual-ny',
          itemNumber: 302,
          itemUid: 'u-302',
          title: 'Decision #302',
          question: 'Proceed with #302?',
          chatId: 'chat-302'
        }
        store.openItem('state', ref302)
        await sleep(25)
        store.selectOption('bot-dual-ny', 302, 0, 0, false)
        await store.submit('bot-dual-ny', 302)
        await sleep(20)

        const tokAfterBoth = host.querySelector('[data-sm-bot-id="bot-dual-ny"]')!
        assert.equal(
          tokAfterBoth.classList.contains('is-dispatched'),
          true,
          'Token must show is-dispatched once ALL needs_you items are dispatched'
        )
        assert.equal(
          host.querySelectorAll('[data-sm-transit-orb]').length,
          1,
          'Expected [data-sm-transit-orb] once ALL needs_you items are dispatched'
        )
      } finally {
        stage.dispose()
        store.dispose()
      }
    })
  })
})

type StageViewKind = 'deck' | 'office' | 'gantry' | 'kanban' | 'state'

function makeSharedStageHarness() {
  const stageHost = new FakeEl('div')
  stageHost.className = 'bf-slot-stage'

  const groups: FleetGroup[] = [
    {
      id: 'grp-core',
      name: 'Core Engineering',
      kind: 'builtin',
      order: 0
    }
  ]

  const bots: FleetBotNode[] = [
    makeBot({ id: 'bot-run-1', name: 'BuilderBot', state: 'running', runningWorkerCount: 2 }),
    makeBot({ id: 'bot-idle-1', name: 'StandbyBot', state: 'idle' })
  ]

  const msg = getMessages('en')
  let seq = 0

  const officeStage = new OfficeStageController(stageHost as unknown as HTMLElement, {
    populateAvatarSlot: () => {},
    getOpenChatsCount: () => 0,
    onFocusBot: () => {},
    onFocusPeerCollab: () => {},
    onOpenBotDetail: () => {},
    onOpenBotMenu: () => {},
    prefersReducedMotion: () => true
  })

  const gantryStage = new GantryStageController(stageHost as unknown as HTMLElement, {
    populateAvatarSlot: () => {},
    getOpenChatsCount: () => 0,
    onFocusBot: () => {},
    onFocusPeerCollab: () => {},
    onOpenBotDetail: () => {},
    onOpenBotMenu: () => {},
    prefersReducedMotion: () => true
  })

  const kanbanStage = new KanbanStageController(stageHost as unknown as HTMLElement, {
    populateAvatarSlot: () => {},
    getOpenChatsCount: () => 0,
    fetchKanbanData: async () => ({
      generatedAt: BASE_NOW,
      seq,
      bots: {},
      automations: [],
      automationsStatus: 'empty'
    }),
    fetchBotDoneHistory: async ({ botId }) => ({
      ok: true,
      botId,
      items: [],
      nextCursor: null,
      hasMore: false
    }),
    onFocusBot: () => {},
    onOpenBotDetail: () => {}
  })

  const stateStage = new StateMachineStageController(stageHost as unknown as HTMLElement, {
    populateAvatarSlot: () => {},
    fetchStateHistory: async () => ({
      transitions: [],
      observedStateSinceByBotId: {},
      trackingSinceAt: BASE_NOW,
      capped: false
    }),
    onFocusBot: () => {},
    onFocusNeedsYou: () => {},
    onFocusPeerCollab: () => {},
    onOpenBotDetail: () => {},
    onOpenBotMenu: () => {},
    onOpenExternalPr: () => {},
    prefersReducedMotion: () => true,
    isCvdTheme: () => false
  })

  officeStage.setHidden(true)
  gantryStage.setHidden(true)
  kanbanStage.setHidden(true)
  stateStage.setHidden(true)

  const switchTo = (mode: StageViewKind) => {
    seq += 1
    if (mode === 'office') {
      gantryStage.setHidden(true)
      kanbanStage.setHidden(true)
      stateStage.setHidden(true)
      stageHost.hidden = false
      officeStage.setHidden(false)
      officeStage.update({ groups, bots, width: 820, locale: 'en', msg, organizeMode: false })
    } else if (mode === 'gantry') {
      officeStage.setHidden(true)
      kanbanStage.setHidden(true)
      stateStage.setHidden(true)
      stageHost.hidden = false
      gantryStage.setHidden(false)
      gantryStage.update({ groups, bots, width: 820, locale: 'en', msg, organizeMode: false })
    } else if (mode === 'kanban') {
      officeStage.setHidden(true)
      gantryStage.setHidden(true)
      stateStage.setHidden(true)
      stageHost.hidden = false
      kanbanStage.setHidden(false)
      kanbanStage.update({
        groups,
        bots,
        recentCompletions: [],
        seq,
        width: 820,
        locale: 'en',
        msg,
        organizeMode: false
      })
    } else if (mode === 'state') {
      officeStage.setHidden(true)
      gantryStage.setHidden(true)
      kanbanStage.setHidden(true)
      stageHost.hidden = false
      stateStage.setHidden(false)
      stateStage.update({ bots, seq, width: 820, locale: 'en', msg, organizeMode: false })
    } else {
      stageHost.hidden = true
      officeStage.setHidden(true)
      gantryStage.setHidden(true)
      kanbanStage.setHidden(true)
      stateStage.setHidden(true)
    }
  }

  const assertExclusiveStateMounted = (label: string) => {
    assert.equal(
      stageHost.children.length,
      1,
      `${label}: stageHost must have exactly 1 child (got ${stageHost.children.length})`
    )
    const soleChild = stageHost.children[0]
    assert.equal(
      soleChild.getAttribute('data-sm-stage'),
      '1',
      `${label}: sole child of stageHost must be [data-sm-stage="1"]`
    )
    assert.equal(soleChild.parentElement, stageHost, `${label}: stageEl must be attached to stageHost`)
    assert.equal(soleChild.hidden, false, `${label}: [data-sm-stage="1"] must have hidden === false`)
    assert.equal(
      stageHost.querySelector('.bf-office-stage'),
      null,
      `${label}: must not leave .bf-office-stage remnant in stageHost`
    )
    assert.equal(
      stageHost.querySelector('.bf-gantry-stage'),
      null,
      `${label}: must not leave .bf-gantry-stage remnant in stageHost`
    )
    assert.equal(
      stageHost.querySelector('.bf-kanban-stage'),
      null,
      `${label}: must not leave .bf-kanban-stage remnant in stageHost`
    )

    const sockets = stageHost.querySelectorAll('[data-sm-state]')
    assert.equal(sockets.length, 7, `${label}: must render all 7 [data-sm-state] nodes`)

    // Verify mounted DOM is actually live and interactive
    const runningSocket = stageHost.querySelector('[data-sm-state="running"]')
    assert.ok(runningSocket, `${label}: running socket must exist`)
    runningSocket.click()
    const sheet = stageHost.querySelector('[data-sm-sheet]')
    assert.equal(
      sheet?.getAttribute('data-sm-sheet'),
      'open',
      `${label}: clicking [data-sm-state="running"] must open [data-sm-sheet]`
    )
    assert.ok(
      sheet?.textContent.includes('BuilderBot'),
      `${label}: opened sheet must display BuilderBot`
    )
  }

  const dispose = () => {
    officeStage.dispose()
    gantryStage.dispose()
    kanbanStage.dispose()
    stateStage.dispose()
  }

  return {
    stageHost,
    bots,
    msg,
    officeStage,
    gantryStage,
    kanbanStage,
    stateStage,
    switchTo,
    assertExclusiveStateMounted,
    dispose
  }
}

describe('StateMachineStageController shared stageHost exclusive mount regressions (Item 1180)', () => {
  for (const fromView of ['office', 'gantry', 'kanban'] as const) {
    it(`exclusively mounts [data-sm-stage="1"] on ${fromView} -> state without leaving sibling stage remnants`, async () => {
      await withFakeDom(async () => {
        const h = makeSharedStageHarness()
        try {
          h.switchTo(fromView)
          assert.equal(h.stageHost.children.length, 1, `precondition: ${fromView} mounted`)
          assert.ok(
            h.stageHost.querySelector(`.bf-${fromView}-stage`),
            `precondition: .bf-${fromView}-stage present`
          )

          h.switchTo('state')
          h.assertExclusiveStateMounted(`${fromView} -> state`)
        } finally {
          h.dispose()
        }
      })
    })
  }

  const roundTrips: ReadonlyArray<readonly StageViewKind[]> = [
    ['deck', 'state', 'kanban', 'state'],
    ['deck', 'state', 'office', 'state'],
    ['deck', 'state', 'gantry', 'state'],
    ['kanban', 'deck', 'state']
  ]

  for (const sequence of roundTrips) {
    const label = sequence.join(' -> ')
    it(`remounts [data-sm-stage="1"] cleanly with 7 interactive nodes after round-trip ${label}`, async () => {
      await withFakeDom(async () => {
        const h = makeSharedStageHarness()
        try {
          for (const view of sequence) {
            h.switchTo(view)
          }
          h.assertExclusiveStateMounted(label)
        } finally {
          h.dispose()
        }
      })
    })
  }

  it('does not clobber kanban DOM when stateStage is hidden and receives update(), and remounts cleanly on setHidden(false)', async () => {
    await withFakeDom(async () => {
      const h = makeSharedStageHarness()
      try {
        // Case 1: stateStage has never been mounted yet, kanban owns stageHost
        h.switchTo('kanban')
        const kanbanEl1 = h.stageHost.querySelector('.bf-kanban-stage')
        assert.ok(kanbanEl1, 'precondition: kanban mounted in stageHost')
        assert.equal(h.stageHost.children.length, 1)

        h.stateStage.setHidden(true)
        h.stateStage.update({
          bots: h.bots,
          seq: 100,
          width: 820,
          locale: 'en',
          msg: h.msg,
          organizeMode: false
        })

        assert.equal(
          h.stageHost.children.length,
          1,
          'hidden stateStage.update() must not append to stageHost'
        )
        assert.strictEqual(
          h.stageHost.children[0],
          kanbanEl1,
          'hidden stateStage.update() must preserve kanban DOM in stageHost (cold stateStage)'
        )
        assert.equal(h.stageHost.querySelector('[data-sm-stage="1"]'), null)

        // Case 2: stateStage was previously mounted, then hidden and detached by kanban
        h.switchTo('state')
        h.assertExclusiveStateMounted('warm mount')
        h.switchTo('kanban')
        const kanbanEl2 = h.stageHost.querySelector('.bf-kanban-stage')
        assert.ok(kanbanEl2, 'precondition: kanban re-mounted in stageHost')
        assert.equal(h.stageHost.children.length, 1)

        h.stateStage.setHidden(true)
        h.stateStage.update({
          bots: h.bots,
          seq: 101,
          width: 820,
          locale: 'en',
          msg: h.msg,
          organizeMode: false
        })

        assert.equal(
          h.stageHost.children.length,
          1,
          'hidden stateStage.update() must not replace kanban DOM (warm stateStage)'
        )
        assert.strictEqual(
          h.stageHost.children[0],
          kanbanEl2,
          'hidden stateStage.update() must preserve kanban DOM after stateStage was previously mounted'
        )

        // Case 3: setHidden(false) alone (without a follow-up update) remounts stateStage exclusively
        h.kanbanStage.setHidden(true)
        h.stateStage.setHidden(false)
        h.assertExclusiveStateMounted('setHidden(false) without follow-up update')
      } finally {
        h.dispose()
      }
    })
  })
})
