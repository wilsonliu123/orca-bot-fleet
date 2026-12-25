import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { describe, it } from 'node:test'
import { UNCATEGORIZED_GROUP_ID } from './grouping.ts'
import {
  BotFleetApp,
  computeMsUntilChristmasEndLocal,
  isChristmasWindowLocal
} from './panel/app.ts'
import {
  createFestiveFlakeSvg,
  createFestiveGiftSvg,
  createFestiveHatSvg
} from './panel/svg-icons.ts'
import type { FleetBotNode, FleetRecentCompletion, FleetSnapshot } from './protocol.ts'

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
    specialty: overrides.specialty ?? 'Core plugin engineering'
  }
}

function makeCompletion(overrides: Partial<FleetRecentCompletion> = {}): FleetRecentCompletion {
  return {
    id: overrides.id ?? 'c-1',
    botId: overrides.botId ?? 'bot-pr',
    botName: overrides.botName ?? 'PR 审查员',
    groupId: overrides.groupId ?? UNCATEGORIZED_GROUP_ID,
    completedAt: overrides.completedAt ?? Date.now() - 60_000,
    summary: overrides.summary ?? '完成聖誕視覺複驗',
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
  dispatchClick(): void {
    const ev = {
      target: this,
      currentTarget: this,
      preventDefault() {},
      stopPropagation() {}
    }
    for (const fn of this.listeners.get('click') ?? []) {
      fn(ev)
    }
  }
  focus(): void {
    ;(globalThis as Record<string, unknown>).__fakeActiveElement = this
  }
  getBoundingClientRect(): DOMRect {
    return {
      left: 0,
      top: 0,
      right: 380,
      bottom: 720,
      width: 380,
      height: 720,
      x: 0,
      y: 0,
      toJSON: () => ({})
    } as DOMRect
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
  const docListeners = new Map<string, Array<(ev: unknown) => void>>()
  const winListeners = new Map<string, Array<(ev: unknown) => void>>()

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
    addEventListener(type: string, fn: (ev: unknown) => void) {
      const arr = winListeners.get(type) ?? []
      arr.push(fn)
      winListeners.set(type, arr)
    },
    removeEventListener(type: string, fn: (ev: unknown) => void) {
      const arr = winListeners.get(type)
      if (!arr) return
      winListeners.set(
        type,
        arr.filter((f) => f !== fn)
      )
    },
    dispatch(type: string) {
      for (const fn of winListeners.get(type) ?? []) fn({})
    },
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
    addEventListener(type: string, fn: (ev: unknown) => void) {
      const arr = docListeners.get(type) ?? []
      arr.push(fn)
      docListeners.set(type, arr)
    },
    removeEventListener(type: string, fn: (ev: unknown) => void) {
      const arr = docListeners.get(type)
      if (!arr) return
      docListeners.set(
        type,
        arr.filter((f) => f !== fn)
      )
    },
    dispatch(type: string) {
      for (const fn of docListeners.get(type) ?? []) fn({})
    },
    get activeElement() {
      return g.__fakeActiveElement ?? null
    }
  }
  return {
    docEl,
    dispatchDoc: (type: string) => {
      for (const fn of docListeners.get(type) ?? []) fn({})
    },
    dispatchWin: (type: string) => {
      for (const fn of winListeners.get(type) ?? []) fn({})
    },
    restore: () => {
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
}

function makeRichSnapshot(nowMs: number, overrides: Partial<FleetSnapshot> = {}): FleetSnapshot {
  return {
    seq: overrides.seq ?? 1,
    generatedAt: overrides.generatedAt ?? nowMs,
    groups: overrides.groups ?? [
      { id: UNCATEGORIZED_GROUP_ID, name: '未分類', order: 99, isCustom: false, isSystemDefault: true }
    ],
    bots: overrides.bots ?? [
      makeBot({
        id: 'bot-lead',
        name: 'orca pluginer',
        avatarKey: 'lead.png',
        state: 'running_needs_you',
        needsYouCount: 1,
        needsYouItems: [
          { uid: 'ny-1', number: 987, title: '聖誕限定拍板', question: '套用方案 A？', chatId: 'c1', chatKind: 'item', prLink: null }
        ],
        runningWorkerCount: 1,
        workers: [
          {
            id: 'w-1', workspaceListId: 'ws-1', worktreeId: 'wt-1', path: '/w/1', name: 'w1',
            repo: 'orca-bot-fleet', branch: 'feat', agent: 'antigravity', state: 'working', taskTitle: '實作聖誕微元素',
            terminalId: 't1', dispatchId: 'd1', taskId: 'tk1', prLink: null, lastActivityAt: nowMs
          }
        ],
        peerEdges: [
          { peerBotId: 'bot-sub', peerBotName: 'UI/UX 设计师', direction: 'outbound', kind: 'pending', targetChatId: 'c-sub', topicShort: '視覺複驗' },
          { peerBotId: 'bot-port', peerBotName: 'PR 审查员', direction: 'outbound', kind: 'pending', targetChatId: 'c-port', topicShort: '安全審查' }
        ]
      }),
      makeBot({
        id: 'bot-sub',
        name: 'UI/UX 设计师',
        avatarKey: 'uiux.png',
        state: 'running',
        peerEdges: [
          { peerBotId: 'bot-lead', peerBotName: 'orca pluginer', direction: 'inbound', kind: 'pending', targetChatId: 'c-sub', topicShort: '視覺複驗' }
        ]
      }),
      makeBot({
        id: 'bot-port',
        name: 'PR 审查员',
        avatarKey: 'pr.png',
        state: 'running',
        runningWorkerCount: 1,
        workers: [
          {
            id: 'w-pr', workspaceListId: 'ws-pr', worktreeId: 'wt-pr', path: '/w/pr', name: 'w-pr',
            repo: 'repo', branch: 'audit', agent: 'codex', state: 'working', taskTitle: '獨立審查',
            terminalId: 't-pr', dispatchId: 'd-pr', taskId: 'tk-pr', prLink: null, lastActivityAt: nowMs
          }
        ],
        peerEdges: [
          { peerBotId: 'bot-lead', peerBotName: 'orca pluginer', direction: 'inbound', kind: 'pending', targetChatId: 'c-port', topicShort: '安全審查' }
        ]
      }),
      makeBot({
        id: 'bot-err',
        name: '異常檢查員',
        avatarKey: 'err.png',
        state: 'error'
      }),
      makeBot({
        id: 'bot-idle-1',
        name: '待機小幫手',
        avatarKey: 'idle.png',
        state: 'idle',
        specialty: '負責日常巡檢'
      })
    ],
    recentCompletions: overrides.recentCompletions ?? [
      makeCompletion({ id: 'rc-1', botId: 'bot-idle-1', botName: '待機小幫手', summary: '完成聖誕驗收測試', readAt: null })
    ],
    summary: overrides.summary ?? {
      totalBots: 5, needsYouBots: 1, needsYouItems: 1, runningBots: 3, runningWorkers: 2,
      waitingBots: 0, justFinishedBots: 0, plannedBots: 0, errorBots: 1
    },
    autoBannerVisible: false,
    expandedGroupId: null,
    ownerAvatarDataUrl: null,
    theme: overrides.theme ?? 'glass-dark',
    degraded: { cliUnavailable: false, walWatcherActive: true }
  }
}

function installMockOrca(snap: FleetSnapshot) {
  ;(globalThis as Record<string, unknown>).orca = {
    locale: 'zh-TW',
    on() {},
    shell: { openExternal: async () => {} },
    plugin: {
      on() {},
      request: async (method: string, input: { botId?: string }) => {
        if (method === 'fleet.connect' || method === 'fleet.snapshot') return structuredClone(snap)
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
        return { ok: true }
      }
    }
  }
}

describe('Item 987: Christmas Limited Micro-Elements (Plan A) & Local-Timezone Auto-Expiry', () => {
  it('1. Local timezone date boundary: active ONLY Dec 24 00:00:00.000 through Dec 25 23:59:59.999, expires exactly at Dec 26 00:00:00.000', () => {
    const dec23End = new Date(2026, 11, 23, 23, 59, 59, 999)
    const dec24Start = new Date(2026, 11, 24, 0, 0, 0, 0)
    const dec24Mid = new Date(2026, 11, 24, 18, 30, 0, 0)
    const dec25Mid = new Date(2026, 11, 25, 15, 29, 37, 0)
    const dec25End = new Date(2026, 11, 25, 23, 59, 59, 999)
    const dec26Start = new Date(2026, 11, 26, 0, 0, 0, 0)
    const nov25 = new Date(2026, 10, 25, 12, 0, 0, 0)
    const invalid = new Date(Number.NaN)

    assert.equal(isChristmasWindowLocal(dec23End), false)
    assert.equal(isChristmasWindowLocal(dec24Start), true)
    assert.equal(isChristmasWindowLocal(dec24Mid), true)
    assert.equal(isChristmasWindowLocal(dec25Mid), true)
    assert.equal(isChristmasWindowLocal(dec25End), true)
    assert.equal(isChristmasWindowLocal(dec26Start), false)
    assert.equal(isChristmasWindowLocal(nov25), false)
    assert.equal(isChristmasWindowLocal(invalid), false)

    assert.equal(computeMsUntilChristmasEndLocal(dec23End), null)
    assert.equal(computeMsUntilChristmasEndLocal(dec24Start), 48 * 60 * 60 * 1000)
    assert.equal(computeMsUntilChristmasEndLocal(dec25End), 1)
    assert.equal(computeMsUntilChristmasEndLocal(dec26Start), null)
    assert.equal(computeMsUntilChristmasEndLocal(invalid), null)
  })

  it('2. Festive SVG builders produce crisp, zero-blur, aria-hidden vector geometry', () => {
    const env = installFakeDom()
    try {
      const hat = createFestiveHatSvg() as unknown as FakeElement
      assert.equal(hat.getAttribute('viewBox'), '0 0 16 16')
      assert.equal(hat.getAttribute('aria-hidden'), 'true')
      assert.equal(hat.classList.contains('bf-festive-hat'), true)
      assert.ok(hat.children.length >= 3, 'Hat must include body, trim, and pom-pom')
      assert.equal(hat.querySelector('feGaussianBlur'), null)

      const flake = createFestiveFlakeSvg() as unknown as FakeElement
      assert.equal(flake.getAttribute('stroke'), 'currentColor')
      assert.equal(flake.getAttribute('fill'), 'none')
      assert.equal(flake.getAttribute('aria-hidden'), 'true')
      assert.equal(flake.classList.contains('bf-festive-flake'), true)
      assert.ok(flake.children.length >= 1)

      const gift = createFestiveGiftSvg() as unknown as FakeElement
      assert.equal(gift.getAttribute('stroke'), 'var(--bf-festive-gold)')
      assert.equal(gift.getAttribute('fill'), 'none')
      assert.equal(gift.getAttribute('aria-hidden'), 'true')
      assert.equal(gift.classList.contains('bf-festive-gift-svg'), true)
      assert.ok(gift.children.length >= 3)
    } finally {
      env.restore()
    }
  })

  it('3. Festive DOM during Dec 25: top-level non-error hats, fail-clean error/small avatars, waist flakes, unread gift preserving check icon, photo clipping intact, and zero More menu switch', async () => {
    const env = installFakeDom()
    const christmasNow = new Date(2026, 11, 25, 15, 0, 0, 0)
    const snap = makeRichSnapshot(christmasNow.getTime())
    installMockOrca(snap)

    const root = new FakeElement('main')
    const app = new BotFleetApp(root as unknown as HTMLElement, { now: () => christmasNow })
    try {
      app.init()
      await new Promise((r) => setTimeout(r, 35))

      // Root attribute enabled
      assert.equal(env.docEl.getAttribute('data-bf-festive'), '1')

      // Top-level non-error active cards get hat inside .bf-tc-avatar AFTER .bf-tc-avatar-slot (photo intact!)
      const leadCard = root.querySelector('[data-bot-card="bot-lead"]')!
      const leadAvatar = leadCard.querySelector('.bf-tc-avatar')!
      const leadSlot = leadAvatar.querySelector('.bf-tc-avatar-slot')!
      assert.ok(leadSlot.querySelector('.bf-avatar-img'), 'Photo avatar must remain inside .bf-tc-avatar-slot')
      assert.equal(leadSlot.querySelector('.bf-festive-hat'), null, 'Hat must NOT sit inside clipped .bf-tc-avatar-slot')
      assert.equal(leadAvatar.querySelectorAll('.bf-festive-hat').length, 1, 'Top-level lead card must wear 1 hat')

      const portActiveCard = root.querySelector('[data-bot-card="bot-port"]')!
      assert.equal(portActiveCard.querySelectorAll('.bf-festive-hat').length, 1, 'Top-level active non-error card must wear 1 hat')

      // Fail-Clean: error active card MUST NOT wear hat
      const errCard = root.querySelector('[data-bot-card="bot-err"]')!
      assert.equal(errCard.querySelector('.bf-festive-hat'), null, 'Error state card must NEVER render hat')

      // Fail-Clean: all small avatars (subcards, standby rows, collab mini-avatars, coupling ports, receipt dock) MUST NOT wear hat
      const subcard = root.querySelector('.bf-collab-subcard')
      assert.ok(subcard, 'Expected docked collab subcard in snapshot')
      assert.equal(subcard!.querySelector('.bf-festive-hat'), null, 'Subcard 26px avatar must NEVER wear hat')

      const portPill = root.querySelector('.bf-collab-port-pill')
      assert.ok(portPill, 'Expected coupling port pill in snapshot')
      assert.equal(portPill!.querySelector('.bf-festive-hat'), null, 'Coupling port 20px avatar must NEVER wear hat')

      const standbyRow = root.querySelector('.bf-standby-row')!
      assert.equal(standbyRow.querySelector('.bf-festive-hat'), null, 'Standby row must NEVER wear hat')
      assert.equal(root.querySelector('.bf-standby-sub'), null, 'Must preserve zero .bf-standby-sub contract')

      // Waist standby divider chip has 1 flake on each side (2 total)
      const dividerChip = root.querySelector('.bf-standby-divider-chip')!
      const dividerFlakes = dividerChip.querySelectorAll('.bf-festive-flake')
      assert.equal(dividerFlakes.length, 2, 'Standby divider chip must flank [⏸ N] with 2 frost flakes')
      assert.equal(dividerChip.children[0].classList.contains('bf-festive-flake'), true)
      assert.equal(dividerChip.children[dividerChip.children.length - 1].classList.contains('bf-festive-flake'), true)

      // Bottom receipt dock (unread): MUST preserve .bf-receipt-dock-check-svg AND render .bf-festive-gift-svg between count and summary
      const dock = root.querySelector('[data-receipt-dock="1"]')!
      assert.equal(dock.classList.contains('is-unread'), true)
      assert.ok(dock.querySelector('.bf-receipt-dock-check-svg'), 'Must preserve .bf-receipt-dock-check-svg')
      const giftSvg = dock.querySelector('.bf-festive-gift-svg')
      assert.ok(giftSvg, 'Unread receipt dock must render champagne-gold wireframe gift SVG during Christmas')
      const countIdx = dock.children.findIndex((c) => c.classList.contains('bf-receipt-dock-count'))
      const giftIdx = dock.children.findIndex((c) => c.classList.contains('bf-festive-gift-svg'))
      const summaryIdx = dock.children.findIndex((c) => c.classList.contains('bf-receipt-dock-summary'))
      assert.ok(countIdx >= 0 && giftIdx === countIdx + 1 && summaryIdx === giftIdx + 1, 'Gift icon must sit between count and summary')
      assert.equal(dock.querySelector('.bf-festive-hat'), null, 'Receipt dock mini-avatars must NEVER wear hat')

      // Zero menu toggle residue in More menu
      const moreBtn = root.querySelector('[data-more-menu="1"]')!
      moreBtn.dispatchClick()
      const popover = root.querySelector('.bf-popover')!
      const popText = popover.textContent
      assert.equal(/聖誕|圣诞|christmas|festive|holiday/i.test(popText), false, 'More menu must have 0 persistent festive toggle items')
    } finally {
      app.destroy()
      env.restore()
    }
  })

  it('4. All-standby mode places 1 flake beside .bf-topbar-calm count, and read-only receipt dock omits gift icon', async () => {
    const env = installFakeDom()
    const christmasNow = new Date(2026, 11, 24, 9, 0, 0, 0)
    const snap = makeRichSnapshot(christmasNow.getTime(), {
      bots: [
        makeBot({ id: 'bot-i1', name: '待機一', state: 'idle' }),
        makeBot({ id: 'bot-i2', name: '待機二', state: 'idle' })
      ],
      recentCompletions: [
        makeCompletion({ id: 'rc-read', botId: 'bot-i1', botName: '待機一', readAt: christmasNow.getTime() - 10_000 })
      ],
      summary: {
        totalBots: 2, needsYouBots: 0, needsYouItems: 0, runningBots: 0, runningWorkers: 0,
        waitingBots: 0, justFinishedBots: 0, plannedBots: 0, errorBots: 0
      }
    })
    installMockOrca(snap)

    const root = new FakeElement('main')
    const app = new BotFleetApp(root as unknown as HTMLElement, { now: () => christmasNow })
    try {
      app.init()
      await new Promise((r) => setTimeout(r, 35))

      assert.equal(root.querySelector('.bf-standby-divider-chip'), null, 'All-standby mode has no waist divider')
      assert.equal(root.querySelector('.bf-standby-sub'), null, 'Must preserve zero .bf-standby-sub contract')
      const calm = root.querySelector('.bf-topbar-calm')!
      const flakes = calm.querySelectorAll('.bf-festive-flake')
      assert.equal(flakes.length, 1, 'All-standby .bf-topbar-calm must attach 1 monochrome flake beside count')
      assert.equal(calm.textContent.trim(), '2')

      // All-read receipt dock (or hidden if only read completions -> verify read state does not show gift)
      assert.equal(root.querySelector('.bf-festive-gift-svg'), null, 'Read-only completions must NOT render festive gift icon')
    } finally {
      app.destroy()
      env.restore()
    }
  })

  it('5. Crossing local 12/26 00:00:00 via single expiry setTimeout removes data-bf-festive and all Christmas elements instantly without reload', async () => {
    const env = installFakeDom()
    const startReal = Date.now()
    const dec25AlmostEnd = new Date(2026, 11, 25, 23, 59, 59, 955).getTime()
    const nowFn = () => new Date(dec25AlmostEnd + (Date.now() - startReal))

    const snap = makeRichSnapshot(dec25AlmostEnd)
    installMockOrca(snap)

    const root = new FakeElement('main')
    const app = new BotFleetApp(root as unknown as HTMLElement, { now: nowFn })
    try {
      app.init()
      await new Promise((r) => setTimeout(r, 20))

      // Before midnight: active festive state
      assert.equal(env.docEl.getAttribute('data-bf-festive'), '1')
      assert.ok(root.querySelectorAll('.bf-festive-hat').length >= 1)
      assert.equal(root.querySelectorAll('.bf-festive-flake').length, 2)
      assert.equal(root.querySelectorAll('.bf-festive-gift-svg').length, 1)

      // Wait for single expiry setTimeout to cross local Dec 26 00:00:00.000
      await new Promise((r) => setTimeout(r, 90))

      assert.equal(env.docEl.getAttribute('data-bf-festive'), null, 'data-bf-festive must be removed immediately at 12/26 00:00:00')
      assert.equal(root.querySelectorAll('.bf-festive-hat').length, 0, 'All Santa hats must vanish at midnight')
      assert.equal(root.querySelectorAll('.bf-festive-flake').length, 0, 'All snowflakes must vanish at midnight')
      assert.equal(root.querySelectorAll('.bf-festive-gift-svg').length, 0, 'Gift icon must vanish at midnight')
      assert.ok(root.querySelector('.bf-receipt-dock-check-svg'), 'Check icon must remain intact after festive teardown')
    } finally {
      app.destroy()
      env.restore()
    }
  })

  it('6. visibilitychange re-evaluates local date and tears down festive state cleanly when returning on Dec 26', async () => {
    const env = installFakeDom()
    let currentNow = new Date(2026, 11, 25, 14, 0, 0, 0)
    const snap = makeRichSnapshot(currentNow.getTime())
    installMockOrca(snap)

    const root = new FakeElement('main')
    const app = new BotFleetApp(root as unknown as HTMLElement, { now: () => currentNow })
    try {
      app.init()
      await new Promise((r) => setTimeout(r, 35))
      assert.equal(env.docEl.getAttribute('data-bf-festive'), '1')
      assert.ok(root.querySelectorAll('.bf-festive-hat').length >= 1)

      // Simulate waking laptop on Dec 26
      currentNow = new Date(2026, 11, 26, 8, 30, 0, 0)
      env.dispatchDoc('visibilitychange')
      await new Promise((r) => setTimeout(r, 25))

      assert.equal(env.docEl.getAttribute('data-bf-festive'), null)
      assert.equal(root.querySelectorAll('.bf-festive-hat').length, 0)
      assert.equal(root.querySelectorAll('.bf-festive-flake').length, 0)
      assert.equal(root.querySelectorAll('.bf-festive-gift-svg').length, 0)
    } finally {
      app.destroy()
      env.restore()
    }
  })

  it('7. CSS 5-theme token matrix (CVD zero red, Terminal wireframe), photo clipping guard, 0 persistent animations, 0 new backdrop-filter & 0 new permissions', () => {
    const cssRaw = fs.readFileSync(path.join(SRC_DIR, 'panel/styles.css'), 'utf8')
    const css = cssRaw.replace(/\/\*[\s\S]*?\*\//g, '')
    const manifest = JSON.parse(fs.readFileSync(path.join(SRC_DIR, '../orca-plugin.json'), 'utf8'))

    // 7a. Festive avatar overflow override is strictly scoped to html[data-bf-festive="1"] .bf-tc-avatar
    const festiveAvatarRule = css.match(/html\[data-bf-festive="1"\]\s+\.bf-tc-avatar\s*\{[^}]*\}/)
    assert.ok(festiveAvatarRule, 'Must scope overflow: visible strictly to html[data-bf-festive="1"] .bf-tc-avatar')
    assert.match(festiveAvatarRule![0], /position:\s*relative/)
    assert.match(festiveAvatarRule![0], /overflow:\s*visible/)

    // Base .bf-tc-avatar and inner .bf-tc-avatar-slot remain clipped
    const baseAvatarRule = css.match(/(?:^|\n)\.bf-tc-avatar\s*\{[^}]*\}/)
    assert.ok(baseAvatarRule && /overflow:\s*hidden/.test(baseAvatarRule[0]))
    const innerSlotRule = css.match(/(?:^|\n)\.bf-tc-avatar-slot\s*\{[^}]*\}/)
    assert.ok(innerSlotRule && /overflow:\s*hidden/.test(innerSlotRule[0]) && /border-radius:/.test(innerSlotRule[0]))

    // 7b. Exact positioning & sizing rules (Item 994 Plan A: proportional 17px hat on 46px avatar)
    const hatRule = css.match(/(?:^|\n)\.bf-festive-hat\s*\{[^}]*\}/)
    assert.ok(hatRule, 'Expected .bf-festive-hat CSS rule')
    assert.match(hatRule![0], /position:\s*absolute/)
    assert.match(hatRule![0], /top:\s*-7px/)
    assert.match(hatRule![0], /right:\s*-5px/)
    assert.match(hatRule![0], /width:\s*17px/)
    assert.match(hatRule![0], /height:\s*17px/)
    assert.match(hatRule![0], /rotate\(14deg\)/)
    assert.match(hatRule![0], /pointer-events:\s*none/)
    assert.match(hatRule![0], /z-index:\s*4/)

    const flakeRule = css.match(/(?:^|\n)\.bf-festive-flake\s*\{[^}]*\}/)
    assert.ok(flakeRule && /width:\s*9px/.test(flakeRule[0]) && /height:\s*9px/.test(flakeRule[0]) && /opacity:\s*0\.46/.test(flakeRule[0]))

    const topbarFlakeRule = css.match(/\.bf-topbar-calm\s+\.bf-festive-flake[\s\S]*?\{[^}]*\}/)
    assert.ok(topbarFlakeRule && /width:\s*10px/.test(topbarFlakeRule[0]) && /height:\s*10px/.test(topbarFlakeRule[0]))

    const giftRule = css.match(/(?:^|\n)\.bf-festive-gift-svg\s*\{[^}]*\}/)
    assert.ok(giftRule && /width:\s*11px/.test(giftRule[0]) && /height:\s*11px/.test(giftRule[0]))

    // 7c. 5-theme token matrix verification
    // Follow Dark (:root)
    assert.match(css, /--bf-festive-hat:\s*#e05245/i)
    assert.match(css, /--bf-festive-trim:\s*#f8fafc/i)
    assert.match(css, /--bf-festive-outline:\s*#141923/i)
    assert.match(css, /--bf-festive-gold:\s*#fde68a/i)

    // Glass Dark
    const glassDarkFestive = css.match(/html\[data-bf-theme="glass-dark"\][^{]*\{[^}]*--bf-festive-outline[^}]*\}/)
    assert.ok(glassDarkFestive && /rgba\(\s*5\s*,\s*9\s*,\s*20\s*,\s*0\.72\s*\)/.test(glassDarkFestive[0]))

    // Follow Light & Glass Light
    const lightFestive = css.match(/html\.light\[data-bf-theme="follow"\][\s\S]*?html\[data-bf-theme="glass-light"\][^{]*\{[^}]*--bf-festive-hat[^}]*\}/)
    assert.ok(lightFestive, 'Expected shared Follow Light / Glass Light festive token block')
    assert.match(lightFestive![0], /--bf-festive-hat:\s*#b8332a/i)
    assert.match(lightFestive![0], /--bf-festive-trim:\s*#ffffff/i)
    assert.match(lightFestive![0], /--bf-festive-outline:\s*rgba\(\s*15\s*,\s*23\s*,\s*42\s*,\s*0\.26\s*\)/i)
    assert.match(lightFestive![0], /--bf-festive-gold:\s*#92400e/i)

    // Terminal wireframe hat
    const termFestive = css.match(/html\[data-bf-theme="terminal"\][^{]*\{[^}]*--bf-festive-hat[^}]*\}/)
    assert.ok(termFestive, 'Expected Terminal festive token block')
    assert.match(termFestive![0], /--bf-festive-hat:\s*var\(--bf-card\)/)
    assert.match(termFestive![0], /#39ff88/i)
    assert.match(termFestive![0], /--bf-festive-gold:\s*#5ce1ff/i)

    // CVD AAA (STRICTLY ZERO RED!)
    const cvdFestive = css.match(/html\[data-bf-theme="cvd"\][^{]*\{[^}]*--bf-festive-hat[^}]*\}/)
    assert.ok(cvdFestive, 'Expected CVD festive token block')
    assert.match(cvdFestive![0], /--bf-festive-hat:\s*#000000/i)
    assert.match(cvdFestive![0], /--bf-festive-trim:\s*#ffffff/i)
    assert.match(cvdFestive![0], /--bf-festive-outline:\s*#7dd3fc/i)
    assert.match(cvdFestive![0], /--bf-festive-gold:\s*#fde047/i)
    assert.equal(/#(e05245|b8332a|ef4444|f43f5e|dc2626|ff0000)/i.test(cvdFestive![0]), false, 'CVD festive tokens MUST NOT use red!')

    // 7d. Zero backdrop-filter, zero animation on any .bf-festive-* rule, zero new permissions
    for (const block of css.split('}')) {
      const idx = block.indexOf('{')
      if (idx === -1) continue
      const sel = block.slice(0, idx)
      const body = block.slice(idx + 1)
      if (!sel.includes('bf-festive')) continue
      assert.equal(/backdrop-filter\s*:/i.test(body), false, `Forbidden backdrop-filter in festive selector: ${sel.trim()}`)
      assert.equal(/(?:^|[;\s])animation(?:-name)?\s*:/i.test(body), false, `Forbidden persistent animation in festive selector: ${sel.trim()}`)
    }

    assert.deepEqual(
      manifest.capabilities.map((c: { kind: string }) => c.kind),
      ['workspace:read', 'workspace:write', 'agent:read', 'storage:own']
    )
  })
})
