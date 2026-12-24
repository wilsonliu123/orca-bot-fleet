import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import type { FleetBotDetail, FleetBotNode, FleetGroup } from './protocol.ts'
import {
  CardDetailController,
  FLIP_OPEN_DURATION_MS,
  PLANNED_NORMAL_LIMIT,
  PLANNED_PROMOTED_LIMIT,
  WORKING_INITIAL_LIMIT,
  buildWorkingTasks,
  computeDetailCardRect,
  computeDetailSectionPlan,
  computeDetailStatStrip,
  computeFlipTransform,
  deriveAttributePills,
  formatBranchLabel,
  formatRelativeTime,
  hasActiveTextSelection,
  sanitizeDisplayTitle
} from './panel/card-detail.ts'
import { getMessages } from './panel/i18n.ts'
import { buildSquadGraph } from './panel/squad-stage.ts'

function makeBot(overrides: Partial<FleetBotNode> = {}): FleetBotNode {
  return {
    id: 'bot-alpha',
    dirName: 'alpha',
    name: 'Alpha Lead',
    agent: 'codex',
    workspaceListId: 'ws-alpha',
    path: '/tmp/bots/alpha',
    avatarKey: null,
    avatarColor: '#38bdf8',
    groupId: 'grp-sipx',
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
    lastActivityAt: 1_700_000_000_000,
    justFinishedAt: null,
    specialty: 'Core architecture',
    ...overrides
  }
}

function makeDetail(overrides: Partial<FleetBotDetail> = {}): FleetBotDetail {
  return {
    ok: true,
    botId: 'bot-alpha',
    name: 'Alpha Lead',
    roleSummary: 'Core architecture and delivery coordinator',
    state: 'idle',
    waitingLabel: null,
    inProgressItems: [],
    waitingItems: [],
    needsYouItems: [],
    plannedItems: [],
    peerEdges: [],
    generatedAt: 1_700_000_000_000,
    ...overrides
  }
}

// Minimal DOM shim to exercise CardDetailController open/Esc/focus-return/error-retry lifecycle in Node
class FakeClassList {
  private readonly set = new Set<string>()
  add(...tokens: string[]) {
    for (const t of tokens) if (t) this.set.add(t)
  }
  remove(...tokens: string[]) {
    for (const t of tokens) this.set.delete(t)
  }
  contains(token: string) {
    return this.set.has(token)
  }
  toggle(token: string, force?: boolean) {
    if (force === undefined) {
      if (this.set.has(token)) this.set.delete(token)
      else this.set.add(token)
    } else if (force) {
      this.set.add(token)
    } else {
      this.set.delete(token)
    }
    return this.set.has(token)
  }
  toArray() {
    return [...this.set]
  }
}

class FakeElement {
  tagName: string
  children: FakeElement[] = []
  parent: FakeElement | null = null
  classList = new FakeClassList()
  style: Record<string, string> = {}
  dataset: Record<string, string> = {}
  attrs = new Map<string, string>()
  listeners = new Map<string, Array<(e: unknown) => void>>()
  textContent = ''
  type = ''
  title = ''
  tabIndex = -1
  scrollTop = 0
  offsetWidth = 300
  offsetParent: FakeElement | null = null
  focused = false
  rect = { left: 20, top: 120, width: 84, height: 112, right: 104, bottom: 232 }

  constructor(tagName: string) {
    this.tagName = tagName.toUpperCase()
    this.offsetParent = this
  }

  get className(): string {
    return this.classList.toArray().join(' ')
  }
  set className(val: string) {
    this.classList = new FakeClassList()
    for (const tok of val.split(/\s+/)) {
      if (tok) this.classList.add(tok)
    }
  }
  get isConnected(): boolean {
    return true
  }
  setAttribute(name: string, val: string) {
    this.attrs.set(name, val)
  }
  getAttribute(name: string) {
    return this.attrs.get(name) ?? null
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
  addEventListener(type: string, fn: (e: unknown) => void) {
    const arr = this.listeners.get(type) ?? []
    arr.push(fn)
    this.listeners.set(type, arr)
  }
  removeEventListener(type: string, fn: (e: unknown) => void) {
    const arr = this.listeners.get(type)
    if (!arr) return
    this.listeners.set(
      type,
      arr.filter((item) => item !== fn)
    )
  }
  dispatchEvent(type: string, event: unknown) {
    for (const fn of [...(this.listeners.get(type) ?? [])]) {
      fn(event)
    }
  }
  dispatchClick() {
    for (const fn of this.listeners.get('click') ?? []) {
      fn({ stopPropagation() {}, preventDefault() {} })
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
    if (node === this) return true
    return this.children.some((c) => c.contains(node))
  }
  querySelector(selector: string): FakeElement | null {
    return this.querySelectorAll(selector)[0] ?? null
  }
  querySelectorAll(selector: string): FakeElement[] {
    const out: FakeElement[] = []
    const clsMatch = selector.match(/^\.([a-zA-Z0-9_-]+)$/)
    const visit = (node: FakeElement) => {
      for (const child of node.children) {
        if (clsMatch) {
          if (child.classList.contains(clsMatch[1])) out.push(child)
        } else if (selector.includes('button') && child.tagName === 'BUTTON') {
          out.push(child)
        }
        visit(child)
      }
    }
    visit(this)
    return out
  }
}

describe('card-detail: dynamic Stat Strip, Planned promotion, FLIP geometry, Esc focus return & degraded retry', () => {
  it('switches middle Stat Strip cell dynamically from Waiting to Planned when waiting === 0 && planned > 0', () => {
    const msg = getMessages('zh-TW')

    // Case 1: waiting === 0 && planned > 0 -> middle cell becomes Planned
    const plannedBot = makeBot({ state: 'planned', plannedCount: 3 })
    const plannedDetail = makeDetail({
      state: 'planned',
      plannedItems: [
        { uid: 'p1', number: 1, title: 'Ship v0.2b', question: null, chatId: null, prLink: null },
        { uid: 'p2', number: 2, title: 'Polish docs', question: null, chatId: null, prLink: null },
        { uid: 'p3', number: 3, title: 'Release notes', question: null, chatId: null, prLink: null }
      ]
    })
    const stripPlanned = computeDetailStatStrip(plannedDetail, plannedBot, msg)
    assert.equal(stripPlanned[0].key, 'working')
    assert.equal(stripPlanned[0].count, 0)
    assert.equal(stripPlanned[1].key, 'planned')
    assert.equal(stripPlanned[1].label, '計劃中')
    assert.equal(stripPlanned[1].count, 3)
    assert.equal(stripPlanned[1].highlighted, true)
    assert.equal(stripPlanned[2].key, 'needs_you')
    assert.equal(stripPlanned[2].count, 0)

    // Case 2: waiting > 0 && planned > 0 -> middle cell stays Waiting
    const waitDetail = makeDetail({
      state: 'waiting',
      waitingItems: [
        {
          uid: 'w1',
          number: 1,
          title: 'UX walkthrough',
          waitText: 'Waiting on UI/UX',
          waitAt: 1_700_000_000_000,
          chatId: 'c1',
          prLink: null,
          targetPeerBotId: 'bot-ux',
          targetPeerBotName: 'UI/UX',
          targetPeerState: 'running'
        }
      ],
      plannedItems: plannedDetail.plannedItems
    })
    const stripWait = computeDetailStatStrip(waitDetail, makeBot({ state: 'waiting', waitingCount: 1 }), msg)
    assert.equal(stripWait[1].key, 'waiting')
    assert.equal(stripWait[1].label, '等待中')
    assert.equal(stripWait[1].count, 1)
    assert.equal(stripWait[1].highlighted, true)
  })

  it('promotes Planned Queue to top of Body with limit 4 when highest state is Planned, else keeps limit 2 below active sections', () => {
    const plannedItems = Array.from({ length: 6 }, (_, i) => ({
      uid: `p-${i}`,
      number: i + 1,
      title: `Planned task ${i + 1}`,
      question: null,
      chatId: null,
      prLink: null
    }))

    const promotedPlan = computeDetailSectionPlan(
      makeDetail({ state: 'planned', plannedItems }),
      makeBot({ state: 'planned', plannedCount: 6 })
    )
    assert.equal(promotedPlan.plannedPromoted, true)
    assert.equal(promotedPlan.plannedInitialLimit, PLANNED_PROMOTED_LIMIT)
    assert.equal(promotedPlan.sections[0], 'planned')
    assert.equal(promotedPlan.isEmptyStandby, false)

    const mixedPlan = computeDetailSectionPlan(
      makeDetail({
        state: 'running',
        inProgressItems: [
          { uid: 'ip1', number: 1, title: 'Active coding', question: null, chatId: 'c1', prLink: null }
        ],
        plannedItems
      }),
      makeBot({ state: 'running', inProgressCount: 1, plannedCount: 6 })
    )
    assert.equal(mixedPlan.plannedPromoted, false)
    assert.equal(mixedPlan.plannedInitialLimit, PLANNED_NORMAL_LIMIT)
    assert.equal(mixedPlan.workingInitialLimit, WORKING_INITIAL_LIMIT)
    assert.deepEqual(mixedPlan.sections, ['working', 'planned'])

    // Needs you MUST always pin to first section ahead of working, waiting, collab, and planned
    const fullPlan = computeDetailSectionPlan(
      makeDetail({
        state: 'running_needs_you',
        inProgressItems: [
          { uid: 'ip1', number: 1, title: 'Active coding', question: null, chatId: 'c1', prLink: null }
        ],
        waitingItems: [
          {
            uid: 'w1',
            number: 2,
            title: 'Waiting peer',
            waitText: null,
            waitAt: 1_700_000_000_000,
            chatId: 'c2',
            prLink: null,
            targetPeerBotId: 'bot-ux',
            targetPeerBotName: 'UI/UX',
            targetPeerState: 'running'
          }
        ],
        needsYouItems: [
          { uid: 'ny1', number: 3, title: 'Approve Scheme A', question: 'Confirm?', chatId: 'c3', chatKind: 'home', prLink: null }
        ],
        peerEdges: [
          { peerBotId: 'bot-ux', peerBotName: 'UI/UX', direction: 'outbound', kind: 'pending', targetChatId: 'c2', topicShort: 'UX' }
        ],
        plannedItems
      }),
      makeBot({ state: 'running_needs_you', needsYouCount: 1, inProgressCount: 1, plannedCount: 6 })
    )
    assert.deepEqual(fullPlan.sections, ['needs_you', 'working', 'waiting', 'collab', 'planned'])
    assert.equal(FLIP_OPEN_DURATION_MS, 280, '3D flip open duration must be tightened to 280ms')
  })

  it('guards detail row and scrim clicks when user has an active text selection and restores focus to .bf-card-hit', async () => {
    assert.equal(hasActiveTextSelection({ getSelection: () => ({ toString: () => 'feat/my-branch' }) }), true)
    assert.equal(hasActiveTextSelection({ getSelection: () => ({ toString: () => '   ' }) }), false)
    assert.equal(hasActiveTextSelection({ getSelection: () => null }), false)
    assert.equal(hasActiveTextSelection(undefined), false)

    const prevDoc = (globalThis as Record<string, unknown>).document
    const prevWin = (globalThis as Record<string, unknown>).window
    const prevRaf = (globalThis as Record<string, unknown>).requestAnimationFrame
    const prevHtmlEl = (globalThis as Record<string, unknown>).HTMLElement

    let selectedText = ''
    ;(globalThis as Record<string, unknown>).HTMLElement = FakeElement
    ;(globalThis as Record<string, unknown>).requestAnimationFrame = (cb: () => void) => {
      cb()
      return 1
    }
    ;(globalThis as Record<string, unknown>).window = {
      getSelection: () => ({ toString: () => selectedText })
    }
    ;(globalThis as Record<string, unknown>).document = {
      createElement: (tag: string) => new FakeElement(tag),
      createElementNS: (_ns: string, tag: string) => new FakeElement(tag),
      createDocumentFragment: () => new FakeElement('#FRAGMENT'),
      createTextNode: (t: string) => {
        const n = new FakeElement('#TEXT')
        n.textContent = t
        return n
      },
      get activeElement() {
        return (globalThis as Record<string, unknown>).__fakeActiveElement ?? null
      }
    }

    try {
      const bot = makeBot({ state: 'running', runningWorkerCount: 1 })
      const host = new FakeElement('div')
      const originCard = new FakeElement('div')
      originCard.className = 'bf-bot-card'
      const hitBtn = new FakeElement('button')
      hitBtn.className = 'bf-card-hit bf-bot-card-hit'
      originCard.appendChild(hitBtn)

      let workerFocusCalls = 0
      const ctrl = new CardDetailController(host as unknown as HTMLElement, {
        getViewportSize: () => ({ width: 340, height: 540 }),
        getShellRect: () =>
          ({ left: 0, top: 0, width: 340, height: 540, right: 340, bottom: 540 }) as DOMRect,
        getLocaleAndMsg: () => ({ locale: 'zh-TW', msg: getMessages('zh-TW') }),
        getBotById: (id) => (id === bot.id ? bot : undefined),
        getGroupById: () => ({ id: 'grp-sipx', name: 'SIPX 專案線', order: 0, isCustom: false }),
        getSquadGraph: () => buildSquadGraph([bot]),
        fetchBotDetail: async () =>
          makeDetail({
            state: 'running',
            inProgressItems: [
              { uid: 'ip-1', number: 1, title: 'feat/selectable-branch', question: null, chatId: 'c1', prLink: null }
            ]
          }),
        populateAvatarSlot: () => {},
        onFocusBot: () => {},
        onFocusWorker: () => {
          workerFocusCalls += 1
        },
        onFocusNeedsYou: () => {
          workerFocusCalls += 1
        },
        onFocusPeerCollab: () => {},
        onOpenSquadView: () => {},
        findOriginCardElement: () => originCard as unknown as HTMLElement,
        prefersReducedMotion: () => true
      })

      ctrl.open(bot, originCard as unknown as HTMLElement)
      await new Promise((r) => setTimeout(r, 15))

      // Active text selection blocks both row click and scrim close
      selectedText = 'feat/selectable-branch'
      const row = host.querySelector('.bf-detail-row')
      assert.ok(row)
      row!.dispatchClick()
      assert.equal(workerFocusCalls, 0, 'Row click must not fire while text is selected')

      const scrim = host.querySelector('.bf-detail-scrim')
      assert.ok(scrim)
      scrim!.dispatchClick()
      assert.equal(ctrl.isOpen(), true, 'Scrim click must not close modal while text is selected')

      // Clearing selection restores click-to-close and focuses sibling .bf-card-hit button
      selectedText = ''
      scrim!.dispatchClick()
      await new Promise((r) => setTimeout(r, 180))
      assert.equal(ctrl.isOpen(), false)
      assert.equal(hitBtn.focused, true, 'Close must restore focus to .bf-card-hit inside origin card')
    } finally {
      ;(globalThis as Record<string, unknown>).document = prevDoc
      ;(globalThis as Record<string, unknown>).window = prevWin
      ;(globalThis as Record<string, unknown>).requestAnimationFrame = prevRaf
      ;(globalThis as Record<string, unknown>).HTMLElement = prevHtmlEl
    }
  })

  it('distinguishes quiet Empty Standby from Just Finished and strips raw internal Item IDs', () => {
    const idlePlan = computeDetailSectionPlan(makeDetail({ state: 'idle' }), makeBot({ state: 'idle' }))
    assert.equal(idlePlan.isEmptyStandby, true)
    assert.equal(idlePlan.isJustFinishedOnly, false)

    const donePlan = computeDetailSectionPlan(
      makeDetail({ state: 'just_finished' }),
      makeBot({ state: 'just_finished' })
    )
    assert.equal(donePlan.isEmptyStandby, false)
    assert.equal(donePlan.isJustFinishedOnly, true)

    assert.equal(sanitizeDisplayTitle('Review item_abcdef123456 layout'), 'Review layout')
    assert.equal(sanitizeDisplayTitle('task_1f1a45784c05 Build squad orbit'), 'Build squad orbit')
    assert.equal(formatBranchLabel('refs/heads/wilsonliu123/feat-v02b'), 'wilsonliu123/feat-v02b')
    assert.equal(formatBranchLabel('refs/remotes/origin/main'), 'main')
    assert.equal(formatBranchLabel('feat/clean-name'), 'feat/clean-name')
    assert.equal(formatBranchLabel(''), null)

    const botWithRef = makeBot({
      workers: [
        {
          id: 'wk-1',
          workspaceListId: 'ws-1',
          worktreeId: 'wt-1',
          path: '/tmp/wt',
          name: 'worker-1',
          repo: 'orca-bot-fleet',
          branch: 'refs/heads/wilsonliu123/feat-v02b-3d-flip-squad',
          agent: 'codex',
          state: 'working',
          taskTitle: 'Implement v0.2b',
          terminalId: null,
          dispatchId: null,
          taskId: null,
          prLink: null,
          lastActivityAt: 1_700_000_000_000
        }
      ]
    })
    const tasks = buildWorkingTasks(null, botWithRef)
    assert.equal(tasks[0].sublabel, 'wilsonliu123/feat-v02b-3d-flip-squad')

    const now = 1_700_000_600_000
    assert.equal(formatRelativeTime(now - 20_000, now, getMessages('zh-TW')), '剛剛')
    assert.equal(formatRelativeTime(now - 5 * 60_000, now, getMessages('en')), '5m ago')
    assert.equal(formatRelativeTime(now - 3 * 3600_000, now, getMessages('zh-CN')), '3 小时前')
  })

  it('clamps centered back-card dimensions to min(viewport-28, 304) x min(viewport-24, 560) with true vertical centering and uniform FLIP transform', () => {
    const r340 = computeDetailCardRect(340, 540)
    assert.equal(r340.w, 304)
    assert.equal(r340.h, 516)
    assert.equal(r340.x, 18)
    assert.equal(r340.y, 12)

    const r780 = computeDetailCardRect(380, 780)
    assert.equal(r780.w, 304)
    assert.equal(r780.h, 560)
    assert.equal(r780.y, 110)

    const rNarrow = computeDetailCardRect(290, 420)
    assert.equal(rNarrow.w, 262)
    assert.equal(rNarrow.h, 396)

    const tf = computeFlipTransform({ x: 16, y: 180, w: 76, h: 110 }, r340)
    assert.ok(tf.dx < 0, 'origin on left yields negative dx')
    assert.equal(tf.sx, tf.scale, 'FLIP transform must use strictly uniform scale (sx === scale)')
    assert.equal(tf.sy, tf.scale, 'FLIP transform must use strictly uniform scale (sy === scale)')
    assert.ok(tf.scale >= 0.22 && tf.scale < 0.3, `expected proportional uniform scale, got ${tf.scale}`)

    // Wide idle tile & circular squad core must ALSO keep sx === sy === scale (zero portrait stretch)
    const tfWideTile = computeFlipTransform({ x: 10, y: 360, w: 96, h: 68 }, r340)
    assert.equal(tfWideTile.sx, tfWideTile.sy)
    assert.equal(tfWideTile.sx, tfWideTile.scale)

    const tfCore = computeFlipTransform({ x: 136, y: 120, w: 68, h: 68 }, r340)
    assert.equal(tfCore.sx, tfCore.sy)
    assert.equal(tfCore.sx, tfCore.scale)

    const grp: FleetGroup = { id: 'grp-sipx', name: 'SIPX 專案線', order: 0, isCustom: false }
    assert.deepEqual(deriveAttributePills(makeBot(), grp, 'en'), ['SIPX Line', 'codex'])
    assert.equal(buildWorkingTasks(makeDetail(), makeBot()).length, 0)
  })

  it('handles open -> Ghost Slot -> degraded error retry -> live silent patch -> Esc close & focus return', async () => {
    const prevDoc = (globalThis as Record<string, unknown>).document
    const prevRaf = (globalThis as Record<string, unknown>).requestAnimationFrame
    const prevHtmlEl = (globalThis as Record<string, unknown>).HTMLElement

    ;(globalThis as Record<string, unknown>).HTMLElement = FakeElement
    ;(globalThis as Record<string, unknown>).requestAnimationFrame = (cb: () => void) => {
      cb()
      return 1
    }
    ;(globalThis as Record<string, unknown>).document = {
      createElement: (tag: string) => new FakeElement(tag),
      createElementNS: (_ns: string, tag: string) => new FakeElement(tag),
      createDocumentFragment: () => new FakeElement('#FRAGMENT'),
      createTextNode: (t: string) => {
        const n = new FakeElement('#TEXT')
        n.textContent = t
        return n
      },
      get activeElement() {
        return (globalThis as Record<string, unknown>).__fakeActiveElement ?? null
      }
    }

    try {
      const bot = makeBot({ state: 'running', runningWorkerCount: 1 })
      const host = new FakeElement('div')
      const originCard = new FakeElement('div')
      let fetchCount = 0
      let focusedHomeCount = 0

      const ctrl = new CardDetailController(host as unknown as HTMLElement, {
        getViewportSize: () => ({ width: 340, height: 540 }),
        getShellRect: () =>
          ({ left: 0, top: 0, width: 340, height: 540, right: 340, bottom: 540 }) as DOMRect,
        getLocaleAndMsg: () => ({ locale: 'zh-TW', msg: getMessages('zh-TW') }),
        getBotById: (id) => (id === bot.id ? bot : undefined),
        getGroupById: () => ({ id: 'grp-sipx', name: 'SIPX 專案線', order: 0, isCustom: false }),
        getSquadGraph: () => buildSquadGraph([bot]),
        fetchBotDetail: async () => {
          fetchCount += 1
          if (fetchCount === 1) {
            throw new Error('simulated rpc failure')
          }
          return makeDetail({
            state: 'running',
            inProgressItems: [
              { uid: 'ip-1', number: 1, title: 'Implement v0.2b', question: null, chatId: 'c1', prLink: null }
            ]
          })
        },
        populateAvatarSlot: () => {},
        onFocusBot: () => {
          focusedHomeCount += 1
        },
        onFocusWorker: () => {},
        onFocusNeedsYou: () => {},
        onFocusPeerCollab: () => {},
        onOpenSquadView: () => {},
        findOriginCardElement: () => originCard as unknown as HTMLElement,
        prefersReducedMotion: () => true
      })

      ctrl.open(bot, originCard as unknown as HTMLElement)
      assert.equal(ctrl.isOpen(), true)
      assert.equal(originCard.classList.contains('is-ghost-slot'), true)

      // Wait microtask for first failing fetch
      await new Promise((r) => setTimeout(r, 15))
      assert.equal(ctrl.getState().loadState, 'error')

      // Primary Home Chat CTA must still work even during degraded error!
      const homeBtn = host.querySelector('.bf-detail-cta-primary')
      assert.ok(homeBtn, 'Home Chat primary CTA must remain mounted on error')
      homeBtn!.dispatchClick()
      assert.equal(focusedHomeCount, 1)

      // Retry button recovers cleanly
      const retryBtn = host.querySelector('.bf-detail-retry-btn')
      assert.ok(retryBtn, 'Inline retry button must render on RPC error')
      retryBtn!.dispatchClick()
      await new Promise((r) => setTimeout(r, 15))
      assert.equal(ctrl.getState().loadState, 'loaded')
      assert.equal(fetchCount, 2)

      // Silent refresh on live fleet.patch
      ctrl.onBotPatched(bot)
      await new Promise((r) => setTimeout(r, 15))
      assert.equal(fetchCount, 3)

      // Esc closes and returns focus strictly to originCard
      let prevented = false
      const handled = ctrl.handleKeyDown({
        key: 'Escape',
        preventDefault() {
          prevented = true
        },
        stopPropagation() {}
      } as unknown as KeyboardEvent)
      assert.equal(handled, true)
      assert.equal(prevented, true)
      await new Promise((r) => setTimeout(r, 180))
      assert.equal(ctrl.isOpen(), false)
      assert.equal(originCard.classList.contains('is-ghost-slot'), false)
      assert.equal(originCard.focused, true, 'Focus must restore to exact original front card')
    } finally {
      ;(globalThis as Record<string, unknown>).document = prevDoc
      ;(globalThis as Record<string, unknown>).requestAnimationFrame = prevRaf
      ;(globalThis as Record<string, unknown>).HTMLElement = prevHtmlEl
    }
  })

  it('ignores bubbled child transitionend events during 3D open/close and restores focus to Squad Core button', async () => {
    const prevDoc = (globalThis as Record<string, unknown>).document
    const prevRaf = (globalThis as Record<string, unknown>).requestAnimationFrame
    const prevCancelRaf = (globalThis as Record<string, unknown>).cancelAnimationFrame
    const prevHtmlEl = (globalThis as Record<string, unknown>).HTMLElement

    ;(globalThis as Record<string, unknown>).HTMLElement = FakeElement
    ;(globalThis as Record<string, unknown>).requestAnimationFrame = (cb: () => void) => {
      cb()
      return 1
    }
    ;(globalThis as Record<string, unknown>).cancelAnimationFrame = () => {}
    ;(globalThis as Record<string, unknown>).document = {
      createElement: (tag: string) => new FakeElement(tag),
      createElementNS: (_ns: string, tag: string) => new FakeElement(tag),
      createDocumentFragment: () => new FakeElement('#FRAGMENT'),
      createTextNode: (t: string) => {
        const n = new FakeElement('#TEXT')
        n.textContent = t
        return n
      },
      get activeElement() {
        return (globalThis as Record<string, unknown>).__fakeActiveElement ?? null
      }
    }

    try {
      const bot = makeBot({ state: 'running', runningWorkerCount: 1 })
      const host = new FakeElement('div')
      const squadCoreBtn = new FakeElement('button')
      squadCoreBtn.className = 'bf-squad-core-btn'

      const ctrl = new CardDetailController(host as unknown as HTMLElement, {
        getViewportSize: () => ({ width: 340, height: 540 }),
        getShellRect: () =>
          ({ left: 0, top: 0, width: 340, height: 540, right: 340, bottom: 540 }) as DOMRect,
        getLocaleAndMsg: () => ({ locale: 'en', msg: getMessages('en') }),
        getBotById: (id) => (id === bot.id ? bot : undefined),
        getGroupById: () => ({ id: 'grp-sipx', name: 'SIPX 專案線', order: 0, isCustom: false }),
        getSquadGraph: () => buildSquadGraph([bot]),
        fetchBotDetail: async () => makeDetail({ state: 'running' }),
        populateAvatarSlot: () => {},
        onFocusBot: () => {},
        onFocusWorker: () => {},
        onFocusNeedsYou: () => {},
        onFocusPeerCollab: () => {},
        onOpenSquadView: () => {},
        // Simulates app.ts unwrapping .bf-squad-core-wrap -> focusable .bf-squad-core-btn
        findOriginCardElement: () => squadCoreBtn as unknown as HTMLElement,
        prefersReducedMotion: () => false
      })

      ctrl.open(bot, squadCoreBtn as unknown as HTMLElement)
      const flipper = host.querySelector('.bf-detail-flipper')!
      const childBody = host.querySelector('.bf-detail-body')!
      assert.equal(ctrl.getState().phase, 'opening')

      // Bubbled child opacity transitionend MUST NOT complete opening prematurely
      flipper.dispatchEvent('transitionend', { target: childBody, propertyName: 'opacity' })
      assert.equal(ctrl.getState().phase, 'opening')

      // Non-transform property on flipper MUST NOT complete opening prematurely
      flipper.dispatchEvent('transitionend', { target: flipper, propertyName: 'opacity' })
      assert.equal(ctrl.getState().phase, 'opening')

      // Exact transform transitionend on flipper completes opening and clears will-change
      flipper.dispatchEvent('transitionend', { target: flipper, propertyName: 'transform' })
      assert.equal(ctrl.getState().phase, 'open')
      assert.equal(flipper.style.willChange, '')

      // Now close: bubbled child opacity transitionend at 220ms MUST NOT prematurely unmount!
      const flight = host.querySelector('.bf-detail-flight')!
      ctrl.close()
      assert.equal(ctrl.getState().phase, 'closing')
      const closeScaleMatch = flight.style.transform.match(/scale3d\(([^,]+),\s*([^,]+),\s*1\)/)
      assert.ok(closeScaleMatch, `close transform must use uniform scale3d, got: ${flight.style.transform}`)
      assert.equal(closeScaleMatch![1], closeScaleMatch![2], 'close transform must NEVER distort aspect ratio')
      flipper.dispatchEvent('transitionend', { target: childBody, propertyName: 'opacity' })
      assert.equal(ctrl.getState().phase, 'closing', 'Child opacity transitionend must not truncate close')
      assert.equal(ctrl.isOpen(), true)

      // Exact transform transitionend on flipper finishes close & restores focus to Squad Core button
      flipper.dispatchEvent('transitionend', { target: flipper, propertyName: 'transform' })
      assert.equal(ctrl.isOpen(), false)
      assert.equal(squadCoreBtn.focused, true, 'Focus must restore to focusable .bf-squad-core-btn')
    } finally {
      ;(globalThis as Record<string, unknown>).document = prevDoc
      ;(globalThis as Record<string, unknown>).requestAnimationFrame = prevRaf
      ;(globalThis as Record<string, unknown>).cancelAnimationFrame = prevCancelRaf
      ;(globalThis as Record<string, unknown>).HTMLElement = prevHtmlEl
    }
  })
})
