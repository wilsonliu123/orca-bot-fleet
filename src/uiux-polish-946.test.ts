import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { describe, it } from 'node:test'
import type {
  FleetBotChatsResponse,
  FleetBotDetail,
  FleetBotNode,
  FleetGroup,
  FleetRecentCompletionsStoreV1
} from './protocol.ts'
import { executeIdleTileActivation } from './panel/app.ts'
import {
  CardDetailController,
  captureDetailFocusTarget,
  computeDetailStatStrip,
  orderDetailStatStripByUrgency,
  shouldCollapseDetailRole
} from './panel/card-detail.ts'
import { MESSAGES, SUPPORTED_LOCALES, getMessages } from './panel/i18n.ts'
import {
  SHORT_VIEWPORT_CANVAS_HEIGHT,
  YOU_HUB_COMPACT_HEIGHT,
  YOU_HUB_HEIGHT,
  computeTopologyLayout,
  shouldMergeOffpageChipIntoBadge
} from './panel/layout.ts'
import {
  SquadStageController,
  buildSquadGraph,
  createAmbientCollabArcsSvg
} from './panel/squad-stage.ts'
import {
  clearAllCompletionsInStore,
  reconcileRecentCompletionsStore
} from './completions.ts'

const SRC_DIR = path.dirname(new URL(import.meta.url).pathname)

function readPanelFile(rel: string): string {
  return fs.readFileSync(path.join(SRC_DIR, 'panel', rel), 'utf8')
}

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
    specialty: 'Core architecture and delivery coordinator',
    ...overrides
  }
}

function makeDetail(overrides: Partial<FleetBotDetail> = {}): FleetBotDetail {
  return {
    ok: true,
    botId: 'bot-alpha',
    name: 'Alpha Lead',
    roleSummary: 'Core architecture and delivery coordinator across services',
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

const TEST_GROUPS: FleetGroup[] = [
  { id: 'grp-sipx', name: 'SIPX Line', order: 0, isCustom: false },
  { id: 'grp-project', name: 'Projects', order: 1, isCustom: false },
  { id: 'grp-staff', name: 'Staff Ops', order: 2, isCustom: false },
  { id: 'grp-bridge', name: 'Bridges', order: 3, isCustom: false }
]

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

class FakeEl {
  tagName: string
  children: FakeEl[] = []
  parent: FakeEl | null = null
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
  scrollHeight = 120
  clientHeight = 120
  focused = false
  rect = { left: 20, top: 120, width: 84, height: 112, right: 104, bottom: 232 }

  constructor(tagName: string) {
    this.tagName = tagName.toUpperCase()
  }

  get className(): string {
    return this.classList.toArray().join(' ')
  }
  set className(val: string) {
    this.classList = new FakeClassList()
    for (const tok of val.split(/\s+/)) if (tok) this.classList.add(tok)
  }
  get isConnected(): boolean {
    return true
  }
  setAttribute(name: string, val: string) {
    this.attrs.set(name, val)
    if (name.startsWith('data-')) {
      const camel = name
        .slice(5)
        .replace(/-([a-z])/g, (_, ch: string) => ch.toUpperCase())
      this.dataset[camel] = val
    }
  }
  getAttribute(name: string) {
    return this.attrs.get(name) ?? null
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
    const arr = this.listeners.get(type) ?? []
    arr.push(fn)
    this.listeners.set(type, arr)
  }
  removeEventListener(type: string, fn: (e: unknown) => void) {
    const arr = this.listeners.get(type)
    if (!arr) return
    this.listeners.set(type, arr.filter((f) => f !== fn))
  }
  dispatchClick() {
    for (const fn of [...(this.listeners.get('click') ?? [])]) {
      fn({ stopPropagation() {}, preventDefault() {}, detail: 1 })
    }
  }
  getBoundingClientRect() {
    return this.rect
  }
  focus() {
    this.focused = true
    ;(globalThis as Record<string, unknown>).__fakeActiveElement = this
  }
  contains(node: unknown): boolean {
    if (node === this) return true
    return this.children.some((c) => c.contains(node))
  }
  closest(selector: string): FakeEl | null {
    if (selector === '[data-chat-id]') {
      let cur: FakeEl | null = this
      while (cur) {
        if (cur.dataset.chatId) return cur
        cur = cur.parent
      }
    }
    return null
  }
  querySelector(selector: string): FakeEl | null {
    return this.querySelectorAll(selector)[0] ?? null
  }
  querySelectorAll(selector: string): FakeEl[] {
    const out: FakeEl[] = []
    const clsMatch = selector.match(/^\.([a-zA-Z0-9_-]+)$/)
    const attrMatch = selector.match(/^\[([a-z0-9-]+)="([^"]+)"\]$/)
    const visit = (node: FakeEl) => {
      for (const child of node.children) {
        if (clsMatch && child.classList.contains(clsMatch[1])) {
          out.push(child)
        } else if (attrMatch) {
          const val = child.getAttribute(attrMatch[1])
          if (val === attrMatch[2]) out.push(child)
        }
        visit(child)
      }
    }
    visit(this)
    return out
  }
}

function contrastRatio(hexA: string, hexB: string): number {
  const lum = (hex: string) => {
    const n = parseInt(hex.slice(1), 16)
    const [r, g, b] = [(n >> 16) & 255, (n >> 8) & 255, n & 255].map((v) => {
      const s = v / 255
      return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4)
    })
    return 0.2126 * r + 0.7152 * g + 0.7152 * 0 + 0.0722 * b
  }
  const la = lum(hexA)
  const lb = lum(hexB)
  return (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05)
}

describe('Item 946 UI/UX Polish — Packages 2, 3 & 4 (Scheme A)', () => {
  it('Package 2.1: organizeMode idle tile opens context menu (WCAG 2.5.7), renders lock btn, and hides quick-chat', () => {
    const calls: string[] = []
    executeIdleTileActivation({
      metaOrCtrl: false,
      organizeMode: true,
      hasUnreadReceipt: true,
      onFocusBot: () => calls.push('focus'),
      onOpenDetail: () => calls.push('detail'),
      onMarkRead: () => calls.push('markRead'),
      onOpenOrganizeMenu: () => calls.push('menu')
    })
    assert.deepEqual(calls, ['menu'], 'Organize mode activation must open bot context menu directly')

    const appSrc = readPanelFile('app.ts')
    const css = readPanelFile('styles.css')
    assert.ok(appSrc.includes('onOpenOrganizeMenu: openIdleOrganizeMenu'))
    assert.ok(css.includes('.bf-shell.is-organize .bf-quick-chat-btn'))
    assert.ok(css.includes('.bf-idle-tile .bf-lock-btn'))
    // Both buildBotCard and buildIdleTile guard quick-chat behind !this.organizeMode
    const quickChatGuardedMatches = appSrc.match(/if \(!this\.organizeMode\) \{\s*portraitFrame\.appendChild\(this\.buildQuickChatButton/g)
    assert.equal(quickChatGuardedMatches?.length, 2)
  })

  it('Package 2.2: 3D flip card preserves focus across fleet.patch, defers during active text selection, and silently refreshes Chats', async () => {
    const prevDoc = (globalThis as Record<string, unknown>).document
    const prevWin = (globalThis as Record<string, unknown>).window
    const prevRaf = (globalThis as Record<string, unknown>).requestAnimationFrame
    const prevHtmlEl = (globalThis as Record<string, unknown>).HTMLElement

    let selectedText = ''
    const docListeners = new Map<string, Array<() => void>>()
    ;(globalThis as Record<string, unknown>).HTMLElement = FakeEl
    ;(globalThis as Record<string, unknown>).requestAnimationFrame = (cb: () => void) => {
      cb()
      return 1
    }
    ;(globalThis as Record<string, unknown>).window = {
      getSelection: () => ({ toString: () => selectedText })
    }
    ;(globalThis as Record<string, unknown>).document = {
      createElement: (tag: string) => new FakeEl(tag),
      createElementNS: (_ns: string, tag: string) => new FakeEl(tag),
      createDocumentFragment: () => new FakeEl('#FRAGMENT'),
      createTextNode: (t: string) => {
        const n = new FakeEl('#TEXT')
        n.textContent = t
        return n
      },
      addEventListener: (type: string, fn: () => void) => {
        const arr = docListeners.get(type) ?? []
        arr.push(fn)
        docListeners.set(type, arr)
      },
      removeEventListener: (type: string, fn: () => void) => {
        const arr = docListeners.get(type)
        if (arr) docListeners.set(type, arr.filter((f) => f !== fn))
      },
      get activeElement() {
        return (globalThis as Record<string, unknown>).__fakeActiveElement ?? null
      }
    }

    try {
      let detailSeq = 0
      let chatsFetchCount = 0
      const bot = makeBot({ state: 'running', inProgressCount: 1, runningWorkerCount: 1 })
      const host = new FakeEl('div')
      const origin = new FakeEl('div')

      const ctrl = new CardDetailController(host as unknown as HTMLElement, {
        getViewportSize: () => ({ width: 340, height: 540 }),
        getShellRect: () => ({ left: 0, top: 0, width: 340, height: 540, right: 340, bottom: 540 }) as DOMRect,
        getLocaleAndMsg: () => ({ locale: 'zh-TW', msg: getMessages('zh-TW') }),
        getBotById: (id) => (id === bot.id ? bot : undefined),
        getGroupById: () => TEST_GROUPS[0],
        getSquadGraph: () => buildSquadGraph([bot]),
        fetchBotDetail: async () => {
          detailSeq += 1
          return makeDetail({
            state: 'running',
            inProgressItems: [
              {
                uid: 'item-1',
                number: detailSeq,
                title: `Task rev ${detailSeq}`,
                question: null,
                chatId: 'chat-1',
                prLink: null
              }
            ]
          })
        },
        fetchBotChats: async (): Promise<FleetBotChatsResponse> => {
          chatsFetchCount += 1
          return {
            ok: true,
            botId: bot.id,
            openChats: [
              {
                id: 'chat-1',
                title: `Chat rev ${chatsFetchCount}`,
                source: 'home',
                state: 'working',
                closed: false,
                unread: false,
                lastActivityAt: 1_700_000_000_000,
                summary: null
              }
            ],
            closedChats: [],
            openTotal: 1,
            closedTotal: 0,
            fetchedAt: 1_700_000_000_000
          }
        },
        populateAvatarSlot: () => {},
        onFocusBot: () => {},
        onFocusWorker: () => {},
        onFocusNeedsYou: () => {},
        onFocusPeerCollab: () => {},
        onOpenSquadView: () => {},
        findOriginCardElement: () => origin as unknown as HTMLElement,
        prefersReducedMotion: () => true
      })

      ctrl.open(bot, origin as unknown as HTMLElement)
      await new Promise((r) => setTimeout(r, 15))
      assert.equal(chatsFetchCount, 1)

      // Focus the primary CTA and verify captureDetailFocusTarget + preservation across silent patch
      const backFace = host.querySelector('.bf-detail-face--back')!
      const primaryCta = host.querySelector('.bf-detail-cta-primary')!
      primaryCta.focus()
      assert.equal(
        captureDetailFocusTarget(backFace as unknown as HTMLElement, primaryCta)?.selector,
        '.bf-detail-cta-primary'
      )

      // Silent patch while selecting text MUST defer DOM replacement until selection clears
      selectedText = 'Task rev 1'
      ctrl.onBotPatched(bot)
      await new Promise((r) => setTimeout(r, 15))
      const rowDuringSelection = host.querySelector('.bf-detail-row-title')
      assert.equal(rowDuringSelection?.textContent, 'Task rev 1', 'DOM must not be wiped while user selects text')

      // Clear selection and fire selectionchange -> deferred refresh applies and restores focus!
      selectedText = ''
      for (const fn of [...(docListeners.get('selectionchange') ?? [])]) fn()
      const rowAfterFlush = host.querySelector('.bf-detail-row-title')
      assert.equal(rowAfterFlush?.textContent, 'Task rev 2')
      const freshPrimaryCta = host.querySelector('.bf-detail-cta-primary')!
      assert.equal(freshPrimaryCta.focused, true, 'Silent patch flush must restore focus to .bf-detail-cta-primary')

      // Switch to Chats tab while a deferred detail refresh is pending -> switchTab clears stale deferral
      selectedText = 'Task rev 2'
      ctrl.onBotPatched(bot)
      await new Promise((r) => setTimeout(r, 15))
      const chatsTab = host.querySelectorAll('.bf-detail-tab')[1]
      chatsTab.dispatchClick()
      selectedText = ''
      for (const fn of [...(docListeners.get('selectionchange') ?? [])]) fn()
      assert.equal(ctrl.getState().activeTab, 'chats', 'Flushing after switchTab must not overwrite Chats tab')

      // Silent patch on Chats tab refreshes Chats
      ctrl.onBotPatched(bot)
      await new Promise((r) => setTimeout(r, 15))
      assert.equal(chatsFetchCount, 2, 'onBotPatched on Chats tab must silently refresh Chats')

      // Unlisted focusable control inside modal must fall back to backFace instead of escaping dialog
      const historyBtn = host.querySelector('.bf-chat-history-toggle')
      if (historyBtn) {
        const unlisted = new FakeEl('button')
        unlisted.className = 'bf-unlisted-temp-btn'
        backFace.appendChild(unlisted)
        unlisted.focus()
        ;(globalThis as Record<string, unknown>).__fakeActiveElement = unlisted
        ctrl.onBotPatched(bot)
        await new Promise((r) => setTimeout(r, 15))
        assert.equal(
          backFace.contains((globalThis as Record<string, unknown>).__fakeActiveElement),
          true,
          'Focus must never escape aria-modal dialog on silent refresh'
        )
      }
    } finally {
      ;(globalThis as Record<string, unknown>).document = prevDoc
      ;(globalThis as Record<string, unknown>).window = prevWin
      ;(globalThis as Record<string, unknown>).requestAnimationFrame = prevRaf
      ;(globalThis as Record<string, unknown>).HTMLElement = prevHtmlEl
    }
  })

  it('Package 2.3 & 2.4: Korean keep-all, 11-locale narrow overflow guards, keyboard focus loop & 24px spotlight capsule', () => {
    const css = readPanelFile('styles.css')
    const appSrc = readPanelFile('app.ts')

    // Korean word-break protection
    const koBlock = css.match(/html:lang\(ko\)\s*\{[^}]*\}/)
    assert.ok(koBlock, 'Missing html:lang(ko) block')
    assert.match(koBlock![0], /word-break:\s*keep-all/)
    assert.match(koBlock![0], /overflow-wrap:\s*anywhere/)

    // Toast max-width & ellipsis & non-shrinking undo
    const toastBlock = css.match(/(?:^|\n)\.bf-toast\s*\{[^}]*\}/)
    assert.ok(toastBlock && /max-width:\s*calc\(100%\s*-\s*16px\)/.test(toastBlock[0]))
    assert.match(css, /\.bf-toast\s*>\s*span\s*\{[^}]*text-overflow:\s*ellipsis/)
    const toastUndo = css.match(/(?:^|\n)\.bf-toast-undo\s*\{[^}]*\}/)
    assert.ok(toastUndo && /flex-shrink:\s*0/.test(toastUndo[0]))

    // Footer auto minmax(0, 1fr)
    assert.match(css, /\.bf-detail-footer\.has-squad-cta\s*\{[^}]*grid-template-columns:\s*auto minmax\(0,\s*1fr\)/)

    // Receipt tray title ellipsis & mark-all nowrap
    const trayTitle = css.match(/(?:^|\n)\.bf-receipt-tray-title\s*\{[^}]*\}/)
    assert.ok(trayTitle && /text-overflow:\s*ellipsis/.test(trayTitle[0]))
    const markAll = css.match(/(?:^|\n)\.bf-receipt-mark-all-btn\s*\{[^}]*\}/)
    assert.ok(markAll && /white-space:\s*nowrap/.test(markAll[0]) && /flex-shrink:\s*0/.test(markAll[0]))

    // Roving tabIndex on topbar .bf-mode-seg + Esc focus return + exitGroupLens focus return + receipt detail anchor
    assert.ok(appSrc.includes("fleetTab.tabIndex = this.viewMode === 'fleet' ? 0 : -1"))
    assert.ok(appSrc.includes("squadTab.tabIndex = this.viewMode === 'squad' ? 0 : -1"))
    assert.ok(appSrc.includes('[data-view-mode="squad"]'))
    assert.ok(appSrc.includes('] .bf-group-hit'))
    assert.ok(appSrc.includes('[data-receipt-dock="1"]'))

    // 24px WCAG 2.5.8 spotlight capsule
    const spotCap = css.match(/(?:^|\n)\.bf-spotlight-capsule\s*\{[^}]*\}/)
    assert.ok(spotCap && /min-height:\s*24px/.test(spotCap[0]))
  })

  it('Package 3: light bell #c2410c (>=4.5:1), reduced-transparency 6-state solids, 5-theme alignment, de-dup, multi-lane hit width, compact offpage merge, receipt undo & typography', () => {
    const css = readPanelFile('styles.css')
    const appSrc = readPanelFile('app.ts')

    // 3.1 Light bell #c2410c contrast > 4.5:1 against #ffffff
    assert.ok(contrastRatio('#c2410c', '#ffffff') >= 5.0)
    const followLight = css.match(/html\.light\[data-bf-theme="follow"\],\s*html\.light:not\(\[data-bf-theme\]\)\s*\{([\s\S]*?)\n\}/)
    const glassLight = css.match(/html\[data-bf-theme="glass-light"\]\s*\{([\s\S]*?)\n\}/)
    assert.ok(followLight && followLight[1].includes('--bf-seal-bell-bg: #c2410c;'))
    assert.ok(glassLight && glassLight[1].includes('--bf-seal-bell-bg: #c2410c;'))
    assert.ok(glassLight && glassLight[1].includes('--bf-card: rgba(255, 255, 255, 0.68);'))
    assert.ok(glassLight && glassLight[1].includes('--bf-border: rgba(15, 36, 72, 0.18);'))

    // Reduced transparency preserves 6-state semantic solids & unread dock border
    assert.ok(css.includes('background: #fff3e0 !important;'))
    assert.ok(css.includes('background: #e0f2fe !important;'))
    assert.ok(css.includes('background: #2b180e !important;'))
    assert.ok(css.includes('background: #0e223b !important;'))
    assert.ok(css.includes('html[data-bf-theme="glass-light"] .bf-receipt-dock.is-unread'))

    // 3.2 5-theme alignment
    assert.ok(
      css.includes(
        'html[data-bf-theme="terminal"] :where(.bf-seal, .bf-inset-seal--planned, .bf-badge, .bf-bot-more, .bf-lock-btn, .bf-quick-chat-btn, .bf-detail-pill, .bf-squad-summary-pill, .bf-seg-count, .bf-you-avatar-btn, .bf-pager-btn)'
      )
    )
    assert.match(
      css,
      /html\[data-bf-theme="cvd"\]\s+\.bf-group-card--needs_you\.is-compact[\s\S]*?padding-left:\s*9px/
    )
    assert.match(css, /\.bf-portrait-frame\s*\{[^}]*rgba\(255,\s*255,\s*255,\s*0\.08\)/)
    assert.equal(appSrc.includes('.bf-theme-menu, .bf-receipt-tray, .bf-detail-face--back'), false)

    // CVD topic-picker geometric glyphs (● / ✓)
    const prevDoc = (globalThis as Record<string, unknown>).document
    ;(globalThis as Record<string, unknown>).document = {
      createElement: (tag: string) => new FakeEl(tag),
      createElementNS: (_ns: string, tag: string) => new FakeEl(tag)
    }
    try {
      const lead = makeBot({
        id: 'lead-1',
        name: 'Lead',
        state: 'running',
        peerEdges: [
          { peerBotId: 'h-1', peerBotName: 'Helper', direction: 'outbound', kind: 'pending', targetChatId: 'c1', topicShort: 'Active topic' },
          { peerBotId: 'h-1', peerBotName: 'Helper', direction: 'outbound', kind: 'recent', targetChatId: 'c2', topicShort: 'Recent topic', updatedAt: Date.now() }
        ]
      })
      const helper = makeBot({ id: 'h-1', name: 'Helper', state: 'running' })
      const graph = buildSquadGraph([lead, helper])
      const squadCtrl = new SquadStageController({
        populateAvatarSlot: () => {},
        onOpenBotDetail: () => {},
        onFocusPeerCollab: () => {},
        prefersReducedMotion: () => true,
        isCvdTheme: () => true
      })
      ;(squadCtrl as unknown as { subPopover: unknown }).subPopover = {
        kind: 'topic-picker',
        helperBotId: 'h-1',
        anchorX: 100,
        anchorY: 100
      }
      const pop = (
        squadCtrl as unknown as {
          buildSubPopover: (
            s: unknown,
            layout: { stageW: number; stageH: number },
            m: unknown,
            r: () => void
          ) => FakeEl | null
        }
      ).buildSubPopover(graph.squads[0], { stageW: 340, stageH: 480 }, getMessages('en'), () => {})
      assert.ok(pop)
      const cvdMarks = pop!.querySelectorAll('.bf-squad-topic-cvd').map((n) => n.textContent)
      assert.deepEqual(cvdMarks, ['●', '✓'])

      // Multi-lane SVG gets .is-multi-lane class
      const multiSvg = createAmbientCollabArcsSvg({
        collabRail: {
          arcs: [],
          overflowArcs: [],
          overflowCount: 0,
          overflowPillRect: null,
          offpageChips: [],
          laneCount: 2,
          corridorHeight: 31,
          downgradedUltraShort: false,
          collapsedAllToOverflow: false
        },
        width: 480,
        height: 460,
        theme: 'follow',
        msg: getMessages('en'),
        onHoverArc: () => {},
        onLeaveArc: () => {},
        onActivateArc: () => {}
      }) as unknown as FakeEl
      assert.ok(multiSvg.getAttribute('class')?.includes('is-multi-lane'))
    } finally {
      ;(globalThis as Record<string, unknown>).document = prevDoc
    }

    // 3.3 Topbar summary pill de-buttonized
    const sumPill = css.match(/(?:^|\n)\.bf-summary-pill\s*\{[^}]*\}/)
    assert.ok(sumPill && /border:\s*none/.test(sumPill[0]) && /background:\s*transparent/.test(sumPill[0]))

    // 3.4 Multi-lane hit width 8px & compact offpage merge predicate
    assert.match(css, /\.bf-collab-ambient-svg\.is-multi-lane\s+\.bf-collab-arc-hit\s*\{[^}]*stroke-width:\s*8/)
    assert.equal(shouldMergeOffpageChipIntoBadge(80, true), true)
    assert.equal(shouldMergeOffpageChipIntoBadge(80, false), false)
    assert.equal(shouldMergeOffpageChipIntoBadge(84, true), false)

    // 3.5 Receipt tray enter animation, clearCompletions undo store roundtrip, tabular-nums, no text-wrap: balance, prefers-contrast: more, 0 transition: all
    assert.ok(css.includes('@keyframes bf-receipt-tray-enter'))
    assert.ok(css.includes('transform-origin: bottom center;'))
    assert.ok(css.includes('150ms cubic-bezier(0.23, 1, 0.32, 1)'))
    assert.equal(/\.bf-leaf-title\s*\{[^}]*text-wrap:\s*balance/.test(css), false)
    assert.ok(css.includes('@media (prefers-contrast: more)'))
    assert.equal(/transition\s*:\s*all\b/i.test(css), false, 'Zero transition: all allowed')
    for (const sel of ['.bf-back-btn', '.bf-pager-btn', '.bf-idle-header', '.bf-idle-pager button', '.bf-detail-wait-time']) {
      const m = css.match(new RegExp(`(?:^|\\n)${sel.replace(/\./g, '\\.')}\\s*\\{[^}]*\\}`))
      assert.ok(m && /font-variant-numeric:\s*tabular-nums/.test(m[0]), `${sel} must use tabular-nums`)
    }

    // 11-locale toastClearedCompletions + completions store restore roundtrip
    for (const loc of SUPPORTED_LOCALES) {
      assert.ok(MESSAGES[loc].toastClearedCompletions(3).includes('3'))
    }
    const now = 1_700_000_000_000
    const initialStore: FleetRecentCompletionsStoreV1 = {
      version: 1,
      items: [
        {
          id: 'cmp-1',
          botId: 'bot-a',
          botName: 'Alpha',
          groupId: 'grp-sipx',
          summary: 'Finished audit',
          outcome: 'success',
          origin: 'home',
          chatId: 'chat-a',
          prLink: null,
          completedAt: now - 10_000,
          readAt: null
        }
      ],
      dismissedAtByBotId: {}
    }
    const cleared = clearAllCompletionsInStore(initialStore, now)
    assert.equal(cleared.changed, true)
    assert.equal(cleared.store.items.length, 0)
    const restored = reconcileRecentCompletionsStore(initialStore, now + 2000)
    assert.equal(restored.items.length, 1)
    assert.equal(restored.items[0].id, 'cmp-1')
  })

  it('Package 4 (Scheme A): short-viewport 30px YOU hub frees >=28px, 3D Stat Strip orders Needs you | Working | Waiting/Planned, hides on empty standby, collapses role when >=3 active tasks & mounts 0-blur scroll fade', async () => {
    const bots = [
      makeBot({
        id: 'b1',
        name: 'Lead A',
        groupId: 'grp-sipx',
        state: 'needs_you',
        needsYouCount: 1,
        needsYouItems: [{ uid: 'ny1', number: 1, title: 'Review', question: 'OK?', chatId: 'c1', chatKind: 'home', prLink: null }]
      }),
      makeBot({ id: 'b2', name: 'Worker B', groupId: 'grp-project', state: 'running', inProgressCount: 1, runningWorkerCount: 1 })
    ]

    // Short viewport: height 440 -> canvasHeight 404 (< 460)
    const shortLay = computeTopologyLayout({
      width: 480,
      height: 440,
      lens: 'overview',
      selectedGroupId: null,
      groups: TEST_GROUPS,
      bots,
      activePage: 0,
      idlePage: 0,
      filterNeedsYouOnly: false,
      organizeMode: false,
      showAutoBanner: false
    })
    assert.ok(shortLay.canvasHeight < SHORT_VIEWPORT_CANVAS_HEIGHT)
    assert.equal(shortLay.hubRect.h, YOU_HUB_COMPACT_HEIGHT)
    assert.ok(shortLay.hubRect.y <= 5)

    // Standard viewport: height 560 -> canvasHeight 524 (>= 460) keeps 40px YOU hub
    const tallLay = computeTopologyLayout({
      width: 480,
      height: 560,
      lens: 'overview',
      selectedGroupId: null,
      groups: TEST_GROUPS,
      bots,
      activePage: 0,
      idlePage: 0,
      filterNeedsYouOnly: false,
      organizeMode: false,
      showAutoBanner: false
    })
    assert.equal(tallLay.hubRect.h, YOU_HUB_HEIGHT)
    // Short viewport tier3Y sits significantly higher than standard viewport, freeing vertical space
    assert.ok(tallLay.activeBots[0].rect.y - shortLay.activeBots[0].rect.y >= 24)

    // Urgency stat ordering helper
    const msg = getMessages('zh-TW')
    const raw = computeDetailStatStrip(
      makeDetail({
        state: 'running_needs_you',
        needsYouItems: [{ uid: 'n1', number: 1, title: 'Approve', question: 'Go?', chatId: 'c1', chatKind: 'home', prLink: null }],
        inProgressItems: [{ uid: 'w1', number: 2, title: 'Build', question: null, chatId: 'c2', prLink: null }],
        plannedItems: [{ uid: 'p1', number: 3, title: 'Later', question: null, chatId: null, prLink: null }]
      }),
      makeBot({ state: 'running_needs_you', needsYouCount: 1, inProgressCount: 1, plannedCount: 1 }),
      msg
    )
    const ordered = orderDetailStatStripByUrgency(raw)
    assert.deepEqual(
      ordered.map((c) => c.key),
      ['needs_you', 'working', 'planned']
    )

    // Role collapse threshold (>= 3 active tasks)
    assert.equal(
      shouldCollapseDetailRole(
        makeDetail({
          inProgressItems: [
            { uid: '1', number: 1, title: 'A', question: null, chatId: null, prLink: null },
            { uid: '2', number: 2, title: 'B', question: null, chatId: null, prLink: null }
          ]
        }),
        makeBot()
      ),
      false
    )
    assert.equal(
      shouldCollapseDetailRole(
        makeDetail({
          inProgressItems: [
            { uid: '1', number: 1, title: 'A', question: null, chatId: null, prLink: null },
            { uid: '2', number: 2, title: 'B', question: null, chatId: null, prLink: null }
          ],
          needsYouItems: [
            { uid: '3', number: 3, title: 'C', question: null, chatId: null, chatKind: 'home', prLink: null }
          ]
        }),
        makeBot()
      ),
      true
    )

    // DOM checks: empty standby hides .bf-detail-stats; busy bot renders urgency order, collapsible role & scroll fade
    const prevDoc = (globalThis as Record<string, unknown>).document
    const prevRaf = (globalThis as Record<string, unknown>).requestAnimationFrame
    const prevHtmlEl = (globalThis as Record<string, unknown>).HTMLElement
    ;(globalThis as Record<string, unknown>).HTMLElement = FakeEl
    ;(globalThis as Record<string, unknown>).requestAnimationFrame = (cb: () => void) => {
      cb()
      return 1
    }
    ;(globalThis as Record<string, unknown>).document = {
      createElement: (tag: string) => new FakeEl(tag),
      createElementNS: (_ns: string, tag: string) => new FakeEl(tag),
      createDocumentFragment: () => new FakeEl('#FRAGMENT'),
      createTextNode: (t: string) => {
        const n = new FakeEl('#TEXT')
        n.textContent = t
        return n
      },
      get activeElement() {
        return (globalThis as Record<string, unknown>).__fakeActiveElement ?? null
      }
    }
    try {
      const idleBot = makeBot({ state: 'idle' })
      const host = new FakeEl('div')
      const origin = new FakeEl('div')
      const idleCtrl = new CardDetailController(host as unknown as HTMLElement, {
        getViewportSize: () => ({ width: 340, height: 540 }),
        getShellRect: () => ({ left: 0, top: 0, width: 340, height: 540, right: 340, bottom: 540 }) as DOMRect,
        getLocaleAndMsg: () => ({ locale: 'zh-TW', msg }),
        getBotById: () => idleBot,
        getGroupById: () => TEST_GROUPS[0],
        getSquadGraph: () => buildSquadGraph([idleBot]),
        fetchBotDetail: async () => makeDetail({ state: 'idle' }),
        populateAvatarSlot: () => {},
        onFocusBot: () => {},
        onFocusWorker: () => {},
        onFocusNeedsYou: () => {},
        onFocusPeerCollab: () => {},
        onOpenSquadView: () => {},
        findOriginCardElement: () => origin as unknown as HTMLElement,
        prefersReducedMotion: () => true
      })
      idleCtrl.open(idleBot, origin as unknown as HTMLElement)
      await new Promise((r) => setTimeout(r, 15))
      // Switch explicitly to Tasks tab to inspect empty standby rendering
      host.querySelectorAll('.bf-detail-tab')[0].dispatchClick()
      assert.equal(host.querySelector('.bf-detail-stats'), null, 'Empty standby must hide 0/0/0 Stat Strip')
      assert.ok(host.querySelector('.bf-detail-scroll-fade'), 'Scroll fade cue element must be mounted')

      // Busy bot (>=3 tasks): urgency order + collapsible role toggle
      const busyBot = makeBot({ state: 'running_needs_you', needsYouCount: 1, inProgressCount: 2 })
      const busyHost = new FakeEl('div')
      const busyCtrl = new CardDetailController(busyHost as unknown as HTMLElement, {
        getViewportSize: () => ({ width: 340, height: 540 }),
        getShellRect: () => ({ left: 0, top: 0, width: 340, height: 540, right: 340, bottom: 540 }) as DOMRect,
        getLocaleAndMsg: () => ({ locale: 'zh-TW', msg }),
        getBotById: () => busyBot,
        getGroupById: () => TEST_GROUPS[0],
        getSquadGraph: () => buildSquadGraph([busyBot]),
        fetchBotDetail: async () =>
          makeDetail({
            state: 'running_needs_you',
            needsYouItems: [{ uid: 'n1', number: 1, title: 'Decide', question: 'Ship?', chatId: 'c1', chatKind: 'home', prLink: null }],
            inProgressItems: [
              { uid: 'w1', number: 2, title: 'Task 1', question: null, chatId: 'c2', prLink: null },
              { uid: 'w2', number: 3, title: 'Task 2', question: null, chatId: 'c3', prLink: null }
            ]
          }),
        populateAvatarSlot: () => {},
        onFocusBot: () => {},
        onFocusWorker: () => {},
        onFocusNeedsYou: () => {},
        onFocusPeerCollab: () => {},
        onOpenSquadView: () => {},
        findOriginCardElement: () => origin as unknown as HTMLElement,
        prefersReducedMotion: () => true
      })
      busyCtrl.open(busyBot, origin as unknown as HTMLElement)
      await new Promise((r) => setTimeout(r, 15))
      assert.equal(busyHost.querySelector('.bf-detail-stats'), null, 'Item 952 replaces redundant 52px Stat Strip with integrated tab counts')
      const tasksTab = busyHost.querySelector('[data-detail-tab="tasks"]')!
      assert.ok(tasksTab.querySelector('.bf-detail-tab-ny'), 'Tasks tab must surface ▲M Needs-you badge')
      const roleEl = busyHost.querySelector('.bf-detail-role')!
      assert.equal(roleEl.classList.contains('is-collapsed'), true)
      assert.equal(roleEl.getAttribute('role'), 'button')
      roleEl.focus()
      roleEl.dispatchClick()
      const expandedRoleEl = busyHost.querySelector('.bf-detail-role')!
      assert.equal(expandedRoleEl.classList.contains('is-expanded'), true)
      assert.equal(expandedRoleEl.focused, true, 'Toggling role summary must preserve focus on .bf-detail-role')
    } finally {
      ;(globalThis as Record<string, unknown>).document = prevDoc
      ;(globalThis as Record<string, unknown>).requestAnimationFrame = prevRaf
      ;(globalThis as Record<string, unknown>).HTMLElement = prevHtmlEl
    }

    // Zero backdrop-filter on scroll fade
    const css = readPanelFile('styles.css')
    const fadeRule = css.match(/(?:^|\n)\.bf-detail-scroll-fade\s*\{[^}]*\}/)
    assert.ok(fadeRule && /height:\s*14px/.test(fadeRule[0]))
    assert.equal(/backdrop-filter/i.test(fadeRule![0]), false)
  })
})
