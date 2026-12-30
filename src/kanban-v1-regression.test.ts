import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { BotFleetApp } from './panel/app.ts'
import { getMessages } from './panel/i18n.ts'
import { KanbanStageController } from './panel/kanban-stage.ts'
import {
  type FleetBotNode,
  type FleetGroup,
  type FleetKanbanBotData,
  type FleetKanbanDataResponse,
  type FleetSnapshot,
  computeSummary
} from './protocol.ts'

const BASE_NOW = 1_767_200_000_000

class MiniClassList {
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

class MiniElement {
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
  scrollLeft = 0
  focused = false
  detachCount = 0
  private _text = ''
  readonly classList = new MiniClassList()
  readonly style: Record<string, string> = {
    setProperty: ((k: string, v: string) => {
      ;(this.style as Record<string, string>)[k] = v
    }) as unknown as string
  }
  readonly attrs = new Map<string, string>()
  readonly dataset: Record<string, string>
  children: MiniElement[] = []
  parentElement: MiniElement | null = null
  listeners = new Map<string, Array<(ev: unknown) => void>>()

  constructor(tag: string) {
    this.tagName = tag.toUpperCase()
    const attrs = this.attrs
    this.dataset = new Proxy<Record<string, string>>(
      {},
      {
        get(_t, prop) {
          if (typeof prop !== 'string') return undefined
          return attrs.get(`data-${prop.replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`)}`)
        },
        set(_t, prop, val) {
          if (typeof prop === 'string') {
            attrs.set(`data-${prop.replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`)}`, String(val))
          }
          return true
        }
      }
    )
  }

  get isConnected(): boolean {
    return this.parentElement !== null || this.tagName === 'MAIN' || this.tagName === 'BODY'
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
    const str = String(v)
    this.attrs.set(k, str)
    if (k === 'id') this.id = str
    if (k === 'class') this.className = str
    if (k === 'title') this.title = str
    if (k === 'placeholder') this.placeholder = str
    if (k === 'type') this.type = str
    if (k === 'hidden') this.hidden = true
    if (k === 'disabled') this.disabled = true
  }
  getAttribute(k: string): string | null {
    return this.attrs.get(k) ?? null
  }
  removeAttribute(k: string): void {
    this.attrs.delete(k)
    if (k === 'hidden') this.hidden = false
    if (k === 'disabled') this.disabled = false
  }
  appendChild<T extends MiniElement>(child: T): T {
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
      child.detachCount += 1
    }
    child.parentElement = this
    this.children.push(child)
    return child
  }
  append(...nodes: Array<MiniElement | string>): void {
    for (const node of nodes) {
      if (typeof node === 'string') {
        const t = new MiniElement('#TEXT')
        t.textContent = node
        this.appendChild(t)
      } else {
        this.appendChild(node)
      }
    }
  }
  replaceChildren(...nodes: MiniElement[]): void {
    for (const old of this.children) {
      old.parentElement = null
      old.detachCount += 1
    }
    this.children = []
    this._text = ''
    for (const n of nodes) this.appendChild(n)
  }
  remove(): void {
    if (!this.parentElement) return
    this.parentElement.children = this.parentElement.children.filter((c) => c !== this)
    this.parentElement = null
    this.detachCount += 1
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
  dispatch(
    type: string,
    extra: Record<string, unknown> = {},
    docListeners?: Map<string, Array<(ev: unknown) => void>>
  ): { defaultPrevented: boolean } {
    let stopped = false
    let defaultPrevented = false
    const ev = {
      type,
      target: this as MiniElement,
      currentTarget: this as MiniElement,
      preventDefault() {
        defaultPrevented = true
      },
      stopPropagation() {
        stopped = true
      },
      ...extra
    }
    let cur: MiniElement | null = this
    while (cur && !stopped) {
      ev.currentTarget = cur
      for (const fn of [...(cur.listeners.get(type) ?? [])]) fn(ev)
      cur = cur.parentElement
    }
    if (!stopped && docListeners) {
      for (const fn of [...(docListeners.get(type) ?? [])]) fn(ev)
    }
    return { defaultPrevented }
  }
  focus(): void {
    this.focused = true
    ;(globalThis as Record<string, unknown>).__miniActiveEl = this
  }
  contains(node: unknown): boolean {
    if (node === this) return true
    return this.children.some((c) => c.contains(node))
  }
  getBoundingClientRect(): DOMRect {
    return {
      left: 0,
      top: 0,
      width: 360,
      height: 640,
      right: 360,
      bottom: 640,
      x: 0,
      y: 0,
      toJSON: () => ({})
    } as DOMRect
  }
  matches(selector: string): boolean {
    return selector
      .split(',')
      .map((s) => s.trim())
      .some((sel) => {
        let rest = sel
        const tagMatch = rest.match(/^[a-zA-Z][a-zA-Z0-9-]*/)
        if (tagMatch) {
          if (this.tagName !== tagMatch[0].toUpperCase()) return false
          rest = rest.slice(tagMatch[0].length)
        }
        const re = /\.([a-zA-Z0-9_-]+)|\[([a-zA-Z0-9_-]+)(?:="([^"]*)")?\]/g
        let consumed = ''
        let m: RegExpExecArray | null
        while ((m = re.exec(rest)) !== null) {
          consumed += m[0]
          if (m[1] !== undefined && !this.classList.contains(m[1])) return false
          if (m[2] !== undefined) {
            const v = this.getAttribute(m[2])
            if (m[3] === undefined ? v === null : v !== m[3]) return false
          }
        }
        return consumed.length === rest.length
      })
  }
  closest(selector: string): MiniElement | null {
    let cur: MiniElement | null = this
    while (cur) {
      if (cur.matches(selector)) return cur
      cur = cur.parentElement
    }
    return null
  }
  querySelectorAll(selector: string): MiniElement[] {
    const out: MiniElement[] = []
    const walk = (n: MiniElement) => {
      for (const ch of n.children) {
        if (ch.matches(selector)) out.push(ch)
        walk(ch)
      }
    }
    walk(this)
    return out
  }
  querySelector(selector: string): MiniElement | null {
    return this.querySelectorAll(selector)[0] ?? null
  }
}

function makeGroup(): FleetGroup {
  return { id: 'grp-reg', name: 'Regression', order: 1, isCustom: true }
}

function makeBot(id: string, name: string, state: FleetBotNode['state']): FleetBotNode {
  return {
    id,
    name,
    dirName: id,
    agent: 'claude',
    workspaceListId: `folder:${id}`,
    path: `/tmp/${id}`,
    avatarKey: null,
    avatarColor: '#0284c7',
    groupId: 'grp-reg',
    groupLocked: false,
    state,
    unread: false,
    needsYouCount: 0,
    needsYouItems: [],
    waitingCount: 0,
    plannedCount: 0,
    inProgressCount: state === 'running' ? 1 : 0,
    waitingLabel: null,
    peerEdges: [],
    runningWorkerCount: 0,
    workers: [],
    lastActivityAt: BASE_NOW - 5_000,
    justFinishedAt: null,
    specialty: 'Tester'
  }
}

function makeBotData(botId: string, runningTitle?: string): FleetKanbanBotData {
  return {
    botId,
    plannedItems: [],
    inProgressItems: runningTitle
      ? [
          {
            uid: `uid-${botId}`,
            number: 101,
            title: runningTitle,
            status: 'in_progress',
            doneMeans: 'Done',
            question: null,
            waitText: null,
            waitAt: null,
            chatId: `chat-${botId}`,
            chatKind: 'task',
            prLink: null,
            dispatchRefs: [],
            createdAt: BASE_NOW - 10_000,
            updatedAt: BASE_NOW - 1_000
          }
        ]
      : [],
    waitingItems: [],
    needsYouItems: [],
    truncatedCounts: { planned: 0, inProgress: 0, waiting: 0, needsYou: 0 }
  }
}

async function withMiniDom<T>(
  options: { width?: number },
  fn: (ctx: {
    host: MiniElement
    docListeners: Map<string, Array<(ev: unknown) => void>>
    winListeners: Map<string, Array<(ev: unknown) => void>>
  }) => Promise<T>
): Promise<T> {
  const g = globalThis as Record<string, unknown>
  const prev = {
    doc: g.document,
    win: g.window,
    el: g.HTMLElement,
    inputEl: g.HTMLInputElement,
    canvasEl: g.HTMLCanvasElement,
    raf: g.requestAnimationFrame,
    craf: g.cancelAnimationFrame,
    ro: g.ResizeObserver,
    io: g.IntersectionObserver,
    gcs: g.getComputedStyle,
    orca: g.orca
  }
  const width = options.width ?? 820
  const docListeners = new Map<string, Array<(ev: unknown) => void>>()
  const winListeners = new Map<string, Array<(ev: unknown) => void>>()
  const docEl = new MiniElement('html')
  ;(docEl as unknown as { lang: string }).lang = 'zh-TW'
  const bodyEl = new MiniElement('body')

  g.HTMLElement = MiniElement
  g.HTMLInputElement = MiniElement
  g.HTMLCanvasElement = MiniElement
  g.getComputedStyle = () => ({ getPropertyValue: () => '' })
  g.requestAnimationFrame = (cb: (ts: number) => void) => {
    cb(0)
    return 1
  }
  g.cancelAnimationFrame = () => {}
  g.ResizeObserver = class {
    observe() {}
    disconnect() {}
  }
  g.IntersectionObserver = class {
    observe() {}
    unobserve() {}
    disconnect() {}
  }
  g.window = {
    devicePixelRatio: 1,
    innerWidth: width,
    innerHeight: 680,
    getComputedStyle: () => ({ getPropertyValue: () => '' }),
    addEventListener(type: string, l: (ev: unknown) => void) {
      const arr = winListeners.get(type) ?? []
      arr.push(l)
      winListeners.set(type, arr)
    },
    removeEventListener(type: string, l: (ev: unknown) => void) {
      winListeners.set(
        type,
        (winListeners.get(type) ?? []).filter((f) => f !== l)
      )
    },
    matchMedia: () => ({ matches: true, addEventListener() {} }),
    getSelection: () => ({ toString: () => '' })
  }
  g.document = {
    documentElement: docEl,
    body: bodyEl,
    hidden: false,
    visibilityState: 'visible',
    createElement: (tag: string) => new MiniElement(tag),
    createElementNS: (_ns: string, tag: string) => new MiniElement(tag),
    createDocumentFragment: () => new MiniElement('#FRAGMENT'),
    createTextNode: (text: string) => {
      const n = new MiniElement('#TEXT')
      n.textContent = text
      return n
    },
    addEventListener(type: string, l: (ev: unknown) => void) {
      const arr = docListeners.get(type) ?? []
      arr.push(l)
      docListeners.set(type, arr)
    },
    removeEventListener(type: string, l: (ev: unknown) => void) {
      docListeners.set(
        type,
        (docListeners.get(type) ?? []).filter((f) => f !== l)
      )
    },
    get activeElement() {
      return g.__miniActiveEl ?? null
    }
  }

  const host = new MiniElement('main')
  try {
    return await fn({ host, docListeners, winListeners })
  } finally {
    for (const l of [...(winListeners.get('pagehide') ?? [])]) l({})
    g.document = prev.doc
    g.window = prev.win
    g.HTMLElement = prev.el
    g.HTMLInputElement = prev.inputEl
    g.HTMLCanvasElement = prev.canvasEl
    g.requestAnimationFrame = prev.raf
    g.cancelAnimationFrame = prev.craf
    g.ResizeObserver = prev.ro
    g.IntersectionObserver = prev.io
    g.getComputedStyle = prev.gcs
    g.orca = prev.orca
  }
}

describe('Item 1051 V1 Kanban PR-Review R1 Regression Guards', () => {
  it('R1.1 preserves sidebar head buttons AND medium/narrow stripRailEl + scrollLeft + idleBtn in-place across patches', async () => {
    await withMiniDom({ width: 820 }, async ({ host }) => {
      const group = makeGroup()
      const botA = makeBot('bot-a', 'Alpha', 'running')
      const botIdle = makeBot('bot-idle', 'Idle One', 'idle')
      const msg = getMessages('zh-TW')

      let seq = 1
      const ctrl = new KanbanStageController(host as unknown as HTMLElement, {
        populateAvatarSlot: () => {},
        getOpenChatsCount: () => null,
        fetchKanbanData: async (): Promise<FleetKanbanDataResponse> => ({
          generatedAt: BASE_NOW,
          seq,
          bots: { 'bot-a': makeBotData('bot-a', `Task ${seq}`), 'bot-idle': makeBotData('bot-idle') },
          automations: [],
          automationsStatus: 'empty'
        }),
        fetchBotDoneHistory: async () => ({ ok: true, botId: 'bot-a', items: [], nextCursor: null }),
        onFocusBot: () => {},
        onOpenBotDetail: () => {},
        prefersReducedMotion: () => true
      })

      try {
        // Wide mode: sidebarAllBtn & sidebarToggleBtn remain === and never detached across patches
        ctrl.update({ groups: [group], bots: [botA, botIdle], seq: 1, width: 820, locale: 'zh-TW', msg })
        const allBtn1 = host.querySelector('[data-kanban-bot-nav="all"]')!
        const toggleBtn1 = host.querySelector('[data-kanban-sidebar-toggle="1"]')!
        assert.ok(allBtn1 && toggleBtn1)
        const allDetach0 = allBtn1.detachCount
        const toggleDetach0 = toggleBtn1.detachCount

        seq = 2
        ctrl.update({
          groups: [group],
          bots: [{ ...botA, lastActivityAt: BASE_NOW }, botIdle],
          seq: 2,
          width: 820,
          locale: 'zh-TW',
          msg
        })
        assert.equal(host.querySelector('[data-kanban-bot-nav="all"]'), allBtn1)
        assert.equal(host.querySelector('[data-kanban-sidebar-toggle="1"]'), toggleBtn1)
        assert.equal(allBtn1.detachCount, allDetach0, 'sidebar allBtn must not be detached on patch')
        assert.equal(toggleBtn1.detachCount, toggleDetach0, 'sidebar toggleBtn must not be detached on patch')

        // Narrow mode: stripRailEl & stripIdleBtn remain ===, never detached, scrollLeft preserved
        ctrl.update({ groups: [group], bots: [botA, botIdle], seq: 3, width: 360, locale: 'zh-TW', msg })
        const rail1 = host.querySelector('.bf-kanban-strip-rail')!
        const idleBtn1 = host.querySelector('[data-kanban-idle-menu-btn="1"]')!
        assert.ok(rail1 && idleBtn1)
        rail1.scrollLeft = 140
        const railDetach0 = rail1.detachCount
        const idleDetach0 = idleBtn1.detachCount

        seq = 4
        ctrl.update({
          groups: [group],
          bots: [{ ...botA, lastActivityAt: BASE_NOW + 1000 }, botIdle],
          seq: 4,
          width: 360,
          locale: 'zh-TW',
          msg
        })
        assert.equal(host.querySelector('.bf-kanban-strip-rail'), rail1)
        assert.equal(host.querySelector('[data-kanban-idle-menu-btn="1"]'), idleBtn1)
        assert.equal(rail1.detachCount, railDetach0, 'stripRailEl must NEVER be detached across patches')
        assert.equal(idleBtn1.detachCount, idleDetach0, 'stripIdleBtn must NEVER be detached across patches')
        assert.equal(rail1.scrollLeft, 140, 'stripRailEl.scrollLeft must remain strictly preserved')
      } finally {
        ctrl.dispose()
      }
    })
  })

  it('R1.2 renders empty-state banner instead of blank empty <section> after single-bot Done history returns empty', async () => {
    await withMiniDom({ width: 820 }, async ({ host }) => {
      const group = makeGroup()
      const botA = makeBot('bot-empty-done', 'Empty Done Bot', 'running')
      const msg = getMessages('zh-TW')

      const ctrl = new KanbanStageController(host as unknown as HTMLElement, {
        populateAvatarSlot: () => {},
        getOpenChatsCount: () => null,
        fetchKanbanData: async (): Promise<FleetKanbanDataResponse> => ({
          generatedAt: BASE_NOW,
          seq: 10,
          bots: { 'bot-empty-done': makeBotData('bot-empty-done', 'Running work') },
          automations: [],
          automationsStatus: 'empty'
        }),
        fetchBotDoneHistory: async () => ({
          ok: true,
          botId: 'bot-empty-done',
          items: [],
          nextCursor: null
        }),
        onFocusBot: () => {},
        onOpenBotDetail: () => {},
        prefersReducedMotion: () => true
      })

      try {
        ctrl.update({ groups: [group], bots: [botA], seq: 10, width: 820, locale: 'zh-TW', msg })
        host.querySelector('[data-kanban-bot-nav="bot-empty-done"]')!.dispatch('click')
        host.querySelector('[data-kanban-tab="done"]')!.dispatch('click')

        const loadBtn = host.querySelector('[data-kanban-history-btn="bot-empty-done"]')
        assert.ok(loadBtn, 'Before loading, single-bot done tab must show load-earlier button')
        loadBtn!.dispatch('click')
        await new Promise((r) => setTimeout(r, 30))

        assert.equal(
          host.querySelector('.bf-kanban-section--done'),
          null,
          'Must NOT mount an empty <section> when history is exhausted and 0 done items exist'
        )
        const emptyBanner = host.querySelector('[data-kanban-empty-banner="1"]')
        assert.ok(emptyBanner, 'Must display [data-kanban-empty-banner="1"] after empty history load')
      } finally {
        ctrl.dispose()
      }
    })
  })

  it('R1.3 does not hijack Enter/Space keydown on nested holder button inside task row', async () => {
    await withMiniDom({ width: 820 }, async ({ host }) => {
      const group = makeGroup()
      const botA: FleetBotNode = {
        ...makeBot('bot-kb', 'Keyboard Bot', 'running'),
        peerEdges: [
          {
            peerBotId: 'bot-peer-kb',
            peerBotName: 'Peer KB',
            direction: 'outbound',
            kind: 'pending',
            targetChatId: 'chat-peer-kb',
            sourceChatId: 'chat-bot-kb',
            topicShort: 'Keyboard check'
          }
        ]
      }
      const botPeer = makeBot('bot-peer-kb', 'Peer KB', 'running')
      const msg = getMessages('zh-TW')
      let detailOpens = 0

      const ctrl = new KanbanStageController(host as unknown as HTMLElement, {
        populateAvatarSlot: () => {},
        getOpenChatsCount: () => null,
        fetchKanbanData: async (): Promise<FleetKanbanDataResponse> => ({
          generatedAt: BASE_NOW,
          seq: 20,
          bots: {
            'bot-kb': makeBotData('bot-kb', 'Keyboard Navigation Task'),
            'bot-peer-kb': makeBotData('bot-peer-kb')
          },
          automations: [],
          automationsStatus: 'empty'
        }),
        fetchBotDoneHistory: async () => ({ ok: true, botId: 'bot-kb', items: [], nextCursor: null }),
        onFocusBot: () => {},
        onOpenBotDetail: () => {
          detailOpens += 1
        },
        onFocusPeerCollab: () => {},
        prefersReducedMotion: () => true
      })

      try {
        ctrl.update({ groups: [group], bots: [botA, botPeer], seq: 20, width: 820, locale: 'zh-TW', msg })
        await new Promise((r) => setTimeout(r, 220))

        const nestedBtn = host.querySelector('button[data-kanban-holder-btn="bot-peer-kb"]')
        assert.ok(nestedBtn, 'Expected nested holder button[data-kanban-holder-btn="bot-peer-kb"] in active row')

        const enterRes = nestedBtn!.dispatch('keydown', { key: 'Enter' })
        const spaceRes = nestedBtn!.dispatch('keydown', { key: ' ' })
        assert.equal(enterRes.defaultPrevented, false, 'Parent row must NOT preventDefault Enter on nested button')
        assert.equal(spaceRes.defaultPrevented, false, 'Parent row must NOT preventDefault Space on nested button')
        assert.equal(detailOpens, 0, 'Keydown on nested holder button must NOT activate parent row')

        // Direct Enter on the row itself still activates the row
        const row = host.querySelector('[data-kanban-card]')!
        const rowRes = row.dispatch('keydown', { key: 'Enter' })
        assert.equal(rowRes.defaultPrevented, true)
        assert.equal(detailOpens, 1)
      } finally {
        ctrl.dispose()
      }
    })
  })

  it('R1.4 unmounts open More popover before toggling narrow (<440px) Kanban inline filter', async () => {
    await withMiniDom({ width: 360 }, async ({ host, docListeners }) => {
      const group = makeGroup()
      const botA = makeBot('bot-narrow', 'Narrow Bot', 'running')
      const snap: FleetSnapshot = {
        seq: 30,
        generatedAt: BASE_NOW,
        groups: [group],
        bots: [botA],
        recentCompletions: [],
        summary: computeSummary([botA]),
        autoBannerVisible: false,
        expandedGroupId: null,
        ownerAvatarDataUrl: null,
        theme: 'follow',
        viewMode: 'kanban',
        degraded: { cliUnavailable: false, walWatcherActive: true }
      }

      ;(globalThis as Record<string, unknown>).orca = {
        locale: 'zh-TW',
        on() {},
        shell: { openExternal: async () => {} },
        plugin: {
          on() {},
          request: async (method: string) => {
            if (method === 'fleet.connect' || method === 'fleet.snapshot') return structuredClone(snap)
            if (method === 'fleet.kanbanData') {
              return {
                generatedAt: BASE_NOW,
                seq: 30,
                bots: { 'bot-narrow': makeBotData('bot-narrow', 'Narrow task') },
                automations: [],
                automationsStatus: 'empty'
              }
            }
            return { ok: true }
          }
        }
      }

      const app = new BotFleetApp(host as unknown as HTMLElement)
      app.init()
      await new Promise((r) => setTimeout(r, 40))

      // Open More popover first
      host.querySelector('[data-more-menu="1"]')!.dispatch('click', {}, docListeners)
      assert.ok(host.querySelector('.bf-more-menu'), 'Expected .bf-more-menu popover to be open')

      // Click topbar search button at 360px -> must unmount .bf-more-menu AND open narrow filter
      host.querySelector('[data-search-toggle="1"]')!.dispatch('click', {}, docListeners)
      assert.equal(
        host.querySelector('.bf-more-menu'),
        null,
        'Clicking narrow search toggle must unmount previously open .bf-more-menu popover'
      )
      assert.equal(
        host.querySelector('[data-kanban-stage="1"]')?.getAttribute('data-kanban-filter-open'),
        '1',
        'Clicking narrow search toggle must open Kanban narrow inline filter'
      )
    })
  })
})
