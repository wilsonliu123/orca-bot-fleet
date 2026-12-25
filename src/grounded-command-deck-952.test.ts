import { describe, it } from 'bun:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import type {
  FleetBotDetail,
  FleetBotNode,
  FleetGroup,
  FleetPeerEdge
} from './protocol.ts'
import {
  BOTTOM_DOCK_HEIGHT,
  BOTTOM_DOCK_RESERVE_PX,
  COLLAB_ARC_MIN_LEAF_GAPS,
  COLLAB_ARC_WIDE_BREAKPOINT_PX,
  SHORT_VIEWPORT_CANVAS_HEIGHT,
  YOU_HUB_COMPACT_HEIGHT,
  YOU_HUB_HEIGHT,
  computeTopologyLayout
} from './panel/layout.ts'
import {
  CardDetailController,
  computeDetailCardRect
} from './panel/card-detail.ts'
import {
  SquadStageController,
  buildSquadGraph,
  computeSquadOrbitLayout
} from './panel/squad-stage.ts'
import { computeStackPopoverPosition } from './panel/app.ts'
import { MESSAGES, SUPPORTED_LOCALES, getMessages } from './panel/i18n.ts'

const PANEL_DIR = path.join(path.dirname(new URL(import.meta.url).pathname), 'panel')

function readPanelFile(rel: string): string {
  return fs.readFileSync(path.join(PANEL_DIR, rel), 'utf8')
}

const TEST_GROUPS: FleetGroup[] = [
  { id: 'grp-eng', name: '研發組', order: 0, isCustom: false },
  { id: 'grp-design', name: '設計品質', order: 1, isCustom: false },
  { id: 'grp-ops', name: '規劃維運', order: 2, isCustom: false }
]

function makeBot(id: string, name: string, overrides: Partial<FleetBotNode> = {}): FleetBotNode {
  const state = overrides.state ?? 'idle'
  return {
    id,
    dirName: id,
    name,
    agent: 'claude',
    workspaceListId: `ws-${id}`,
    path: `/bots/${id}`,
    avatarKey: null,
    avatarColor: '#38bdf8',
    groupId: overrides.groupId ?? 'grp-eng',
    groupLocked: false,
    state,
    unread: false,
    needsYouCount: state === 'needs_you' || state === 'running_needs_you' ? 1 : 0,
    needsYouItems:
      state === 'needs_you' || state === 'running_needs_you'
        ? [
            {
              uid: `ny-${id}`,
              number: 1,
              title: 'Approve command deck layout',
              question: 'Confirm spacing?',
              chatId: `chat-${id}`,
              chatKind: 'home',
              prLink: null
            }
          ]
        : [],
    waitingCount: state === 'waiting' ? 1 : 0,
    plannedCount: state === 'planned' ? 1 : 0,
    inProgressCount: state === 'running' || state === 'running_needs_you' ? 1 : 0,
    waitingLabel: state === 'waiting' ? 'PR 審查員' : null,
    peerEdges: [],
    runningWorkerCount: state === 'running' || state === 'running_needs_you' ? 1 : 0,
    workers:
      state === 'running' || state === 'running_needs_you'
        ? [
            {
              id: `wk-${id}`,
              workspaceListId: `ws-${id}`,
              worktreeId: `wt-${id}`,
              path: `/tmp/${id}`,
              name: `worker-${id}`,
              repo: 'orca-bot-fleet',
              branch: `feat/${id}`,
              agent: 'claude',
              state: 'working',
              taskTitle: `Build ${name}`,
              terminalId: null,
              dispatchId: null,
              taskId: null,
              prLink: null,
              lastActivityAt: 1_798_000_000_000
            }
          ]
        : [],
    lastActivityAt: 1_798_000_000_000,
    justFinishedAt: null,
    specialty: 'Frontend & Systems',
    ...overrides
  }
}

function makeEdge(
  peerBotId: string,
  peerBotName: string,
  direction: 'outbound' | 'inbound' = 'outbound',
  kind: 'pending' | 'recent' = 'pending',
  topicShort = 'Sync review',
  targetChatId: string | null = 'chat-peer'
): FleetPeerEdge {
  return {
    peerBotId,
    peerBotName,
    direction,
    kind,
    targetChatId,
    topicShort,
    updatedAt: 1_798_000_000_000
  }
}

function makeDetail(overrides: Partial<FleetBotDetail> = {}): FleetBotDetail {
  return {
    ok: true,
    botId: 'bot-fe',
    name: '前端工程師',
    roleSummary: 'Frontend specialist',
    state: 'running_needs_you',
    waitingLabel: null,
    inProgressItems: [
      { uid: 'ip-1', number: 1, title: 'Implement 3-zone deck', question: null, chatId: 'c1', prLink: null }
    ],
    waitingItems: [],
    needsYouItems: [
      { uid: 'ny-1', number: 2, title: 'Confirm standby grid', question: '1 or 2 rows?', chatId: 'c1', chatKind: 'home', prLink: null }
    ],
    plannedItems: [],
    peerEdges: [],
    recentCompletions: [
      {
        id: 'cmp-1',
        botId: 'bot-fe',
        botName: '前端工程師',
        groupId: 'grp-eng',
        completedAt: 1_798_000_000_000,
        summary: 'Completed polish pass',
        chatId: 'c1',
        prLink: null,
        branch: 'feat/polish',
        outcome: 'success',
        origin: 'worker',
        readAt: null
      }
    ],
    generatedAt: 1_798_000_000_000,
    ...overrides
  }
}

class FakeClassList {
  private readonly set = new Set<string>()
  add(...tokens: string[]) {
    for (const t of tokens) if (t) this.set.add(t)
  }
  remove(...tokens: string[]) {
    for (const t of tokens) this.set.delete(t)
  }
  contains(t: string) {
    return this.set.has(t)
  }
  toggle(t: string, force?: boolean) {
    if (force === undefined) {
      if (this.set.has(t)) {
        this.set.delete(t)
        return false
      }
      this.set.add(t)
      return true
    }
    if (force) this.set.add(t)
    else this.set.delete(t)
    return force
  }
  toArray() {
    return Array.from(this.set)
  }
}

class FakeEl {
  tagName: string
  private _className = ''
  classList = new FakeClassList()
  dataset: Record<string, string> = {}
  style: Record<string, string> = {}
  attrs = new Map<string, string>()
  children: FakeEl[] = []
  parentNode: FakeEl | null = null
  textContent = ''
  title = ''
  type = ''
  tabIndex = 0
  disabled = false
  hidden = false
  value = ''
  scrollTop = 0
  scrollHeight = 120
  clientHeight = 120
  focused = false
  listeners = new Map<string, Array<(e: unknown) => void>>()

  constructor(tag: string) {
    this.tagName = tag.toUpperCase()
  }
  get className() {
    return this.classList.toArray().join(' ')
  }
  set className(val: string) {
    this._className = val
    this.classList = new FakeClassList()
    for (const tok of val.split(/\s+/)) if (tok) this.classList.add(tok)
  }
  get isConnected() {
    return true
  }
  setAttribute(k: string, v: string) {
    this.attrs.set(k, v)
    if (k === 'class') this.className = v
    if (k.startsWith('data-')) {
      const camel = k.slice(5).replace(/-([a-z])/g, (_, c: string) => c.toUpperCase())
      this.dataset[camel] = v
    }
  }
  getAttribute(k: string) {
    return this.attrs.get(k) ?? null
  }
  appendChild(child: FakeEl) {
    if (child.tagName === '#FRAGMENT') {
      for (const c of child.children) {
        c.parentNode = this
        this.children.push(c)
      }
      child.children = []
      return child
    }
    child.parentNode = this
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
    const ev = { target: this, stopPropagation: () => {}, preventDefault: () => {} }
    for (const fn of this.listeners.get('click') ?? []) fn(ev)
  }
  getBoundingClientRect() {
    return { left: 10, top: 80, width: 150, height: 112, right: 160, bottom: 192 }
  }
  focus() {
    this.focused = true
    ;(globalThis as Record<string, unknown>).__fakeActiveElement = this
  }
  contains(node: unknown): boolean {
    if (node === this) return true
    return this.children.some((c) => c.contains(node))
  }
  querySelector(sel: string): FakeEl | null {
    return this.querySelectorAll(sel)[0] ?? null
  }
  querySelectorAll(sel: string): FakeEl[] {
    const out: FakeEl[] = []
    const clsMatch = sel.match(/^\.([a-zA-Z0-9_-]+)$/)
    const attrMatch = sel.match(/^\[([a-zA-Z0-9_-]+)="([^"]+)"\]$/)
    const visit = (n: FakeEl) => {
      for (const ch of n.children) {
        if (clsMatch && ch.classList.contains(clsMatch[1])) out.push(ch)
        else if (attrMatch && ch.getAttribute(attrMatch[1]) === attrMatch[2]) out.push(ch)
        visit(ch)
      }
    }
    visit(this)
    return out
  }
}

describe('Item 952 Scheme A: Grounded 3-Zone Flex Command Deck', () => {
  it('A2 & A3 & A4: enforces compact 26-28px YOU hub, widened 144-168px cards for 1-2 active bots, 4-state Standby Shelf, Overflow Active Strip, and permanently bottom-anchored Zone 3 Receipt Dock', () => {
    // Compact YOU root anchor constants: 26-28px
    assert.ok(YOU_HUB_HEIGHT >= 26 && YOU_HUB_HEIGHT <= 28, `YOU_HUB_HEIGHT (${YOU_HUB_HEIGHT}) must be 26-28px`)
    assert.ok(
      YOU_HUB_COMPACT_HEIGHT >= 24 && YOU_HUB_COMPACT_HEIGHT <= YOU_HUB_HEIGHT,
      `YOU_HUB_COMPACT_HEIGHT (${YOU_HUB_COMPACT_HEIGHT}) must be <= YOU_HUB_HEIGHT`
    )

    // Case 1: 0 active bots (All Standby) at 380x780 with 3 receipts
    const idleBots = [
      makeBot('i1', '前端工程師', { groupId: 'grp-eng' }),
      makeBot('i2', '後端工程師', { groupId: 'grp-eng' }),
      makeBot('i3', 'UI/UX 設計師', { groupId: 'grp-design' }),
      makeBot('i4', 'PR 審查員', { groupId: 'grp-design' }),
      makeBot('i5', '發布維運', { groupId: 'grp-ops' })
    ]
    const layIdle = computeTopologyLayout({
      width: 380,
      height: 780,
      lens: 'overview',
      selectedGroupId: null,
      groups: TEST_GROUPS,
      bots: idleBots,
      activePage: 0,
      idlePage: 0,
      filterNeedsYouOnly: false,
      organizeMode: false,
      showAutoBanner: false,
      settledCompletionCount: 3
    })
    assert.equal(layIdle.activeBots.length, 0)
    assert.equal(layIdle.standbyCapsuleRect, null, 'Floating mid-air standbyCapsuleRect must be abolished when idle bots exist')
    assert.equal(layIdle.standbyShelf.mode, 'expanded-hero', '0 active bots must promote Standby Shelf to expanded-hero')
    assert.equal(layIdle.standbyShelf.totalIdleCount, 5)
    assert.equal(layIdle.bottomDockReserve, BOTTOM_DOCK_RESERVE_PX, 'Zone 3 Receipt Dock must stay anchored when 0 active bots')
    assert.ok(layIdle.bottomDockRect, 'bottomDockRect must exist when settledCompletionCount > 0 even at 0 active')
    assert.equal(layIdle.bottomDockRect!.h, BOTTOM_DOCK_HEIGHT)
    assert.equal(layIdle.bottomDockRect!.y + layIdle.bottomDockRect!.h, 780, 'Zone 3 Receipt Dock must pin flush to viewport bottom')

    // Case 2: 2 active bots + 5 idle bots at 380x780 with receipts -> widened 144-168px cards + expanded-waist shelf + grounded Zone 3 dock
    const twoActive = [
      makeBot('a1', '前端工程師', { groupId: 'grp-eng', state: 'running_needs_you' }),
      makeBot('a2', 'UI/UX 設計師', { groupId: 'grp-design', state: 'running' }),
      ...idleBots
    ]
    const layActive2 = computeTopologyLayout({
      width: 380,
      height: 780,
      lens: 'overview',
      selectedGroupId: null,
      groups: TEST_GROUPS,
      bots: twoActive,
      activePage: 0,
      idlePage: 0,
      filterNeedsYouOnly: false,
      organizeMode: false,
      showAutoBanner: false,
      settledCompletionCount: 2
    })
    assert.equal(layActive2.activeBots.length, 2)
    for (const b of layActive2.activeBots) {
      assert.ok(
        b.rect.w >= 144 && b.rect.w <= 168,
        `1-2 active bots at 380px must widen card to 144-168px, got ${b.rect.w}`
      )
    }
    for (const leaf of layActive2.leafNodes) {
      assert.ok(leaf.rect.w >= 144 && leaf.rect.w <= 168, `Tier 4 leaf must inherit widened width 144-168px, got ${leaf.rect.w}`)
    }
    assert.equal(layActive2.standbyShelf.mode, 'expanded-waist', '1-2 active bots at 380x780 must show expanded-waist Standby Shelf')
    assert.equal(layActive2.standbyShelf.totalIdleCount, 5)
    assert.equal(layActive2.bottomDockRect!.y + layActive2.bottomDockRect!.h, 780, 'Zone 3 dock must stay at identical bottom Y across active/idle transitions')
    assert.equal(layActive2.bottomDockRect!.y, layIdle.bottomDockRect!.y, 'Zero vertical jump of Zone 3 Receipt Dock when last active bot exits')

    // Case 2b: filterNeedsYouOnly=true MUST NOT hide Zone 3 Receipt Dock!
    const layFiltered = computeTopologyLayout({
      width: 380,
      height: 780,
      lens: 'overview',
      selectedGroupId: null,
      groups: TEST_GROUPS,
      bots: twoActive,
      activePage: 0,
      idlePage: 0,
      filterNeedsYouOnly: true,
      organizeMode: false,
      showAutoBanner: false,
      settledCompletionCount: 2
    })
    assert.equal(layFiltered.bottomDockReserve, BOTTOM_DOCK_RESERVE_PX)
    assert.ok(layFiltered.bottomDockRect, 'Zone 3 Receipt Dock must remain anchored when filterNeedsYouOnly is active')

    // Case 3: 6+ active bots at 380x780 -> Standby Shelf auto-collapses + Overflow Active Strip populated!
    const sixActive = [
      makeBot('s1', 'Bot 1', { groupId: 'grp-eng', state: 'running_needs_you' }),
      makeBot('s2', 'Bot 2', { groupId: 'grp-eng', state: 'running' }),
      makeBot('s3', 'Bot 3', { groupId: 'grp-design', state: 'running' }),
      makeBot('s4', 'Bot 4', { groupId: 'grp-design', state: 'waiting' }),
      makeBot('s5', 'Bot 5', { groupId: 'grp-ops', state: 'running' }),
      makeBot('s6', 'Bot 6', { groupId: 'grp-ops', state: 'running' }),
      makeBot('i1', 'Idle 1', { groupId: 'grp-ops', state: 'idle' }),
      makeBot('i2', 'Idle 2', { groupId: 'grp-ops', state: 'idle' })
    ]
    const layHighConc = computeTopologyLayout({
      width: 380,
      height: 780,
      lens: 'overview',
      selectedGroupId: null,
      groups: TEST_GROUPS,
      bots: sixActive,
      activePage: 0,
      idlePage: 0,
      filterNeedsYouOnly: false,
      organizeMode: false,
      showAutoBanner: false,
      settledCompletionCount: 1
    })
    assert.equal(layHighConc.standbyShelf.mode, 'collapsed-bar', '6+ active bots must auto-collapse Standby Shelf into single-line bar')
    assert.equal(layHighConc.overflowActiveBots.length, 2, 'High viewport (>=640px) with 6 active bots (>4 capacity) must populate wire-free Overflow Active Strip')
    // Major 2: When Overflow Active Strip is mounted, no +26px right pager reserve steals card width!
    assert.ok(layHighConc.activeBots[0].rect.w >= 82, `High-concurrency 4-col card must reclaim +26px pager reserve (>=82px), got ${layHighConc.activeBots[0].rect.w}`)
    assert.ok(layHighConc.bottomDockRect, 'Zone 3 dock must stay anchored under high concurrency')

    // Case 4: Short viewport (< 460px) -> Standby Shelf auto-collapses & zero overflow
    const layShort = computeTopologyLayout({
      width: 340,
      height: 440,
      lens: 'overview',
      selectedGroupId: null,
      groups: TEST_GROUPS,
      bots: twoActive,
      activePage: 0,
      idlePage: 0,
      filterNeedsYouOnly: false,
      organizeMode: false,
      showAutoBanner: false,
      settledCompletionCount: 2
    })
    assert.ok(layShort.canvasHeight < SHORT_VIEWPORT_CANVAS_HEIGHT)
    assert.equal(layShort.hubRect.h, YOU_HUB_COMPACT_HEIGHT)
    assert.equal(layShort.standbyShelf.mode, 'collapsed-bar', 'Short viewport (<460px) must auto-collapse Standby Shelf')
    assert.equal(layShort.overflowActiveBots.length, 0)
    assert.ok(layShort.bottomDockRect, 'Short viewport with receipts must still anchor Zone 3 dock cleanly')

    // Case 4b: Short viewport with explicit user expand at 380x500 (1 receipt) -> canExpand=true, expands cleanly without dead click
    const layShortExpandable = computeTopologyLayout({
      width: 380,
      height: 500,
      lens: 'overview',
      selectedGroupId: null,
      groups: TEST_GROUPS,
      bots: twoActive,
      activePage: 0,
      idlePage: 0,
      filterNeedsYouOnly: false,
      organizeMode: false,
      showAutoBanner: false,
      settledCompletionCount: 1,
      standbyCollapsedOverride: false
    })
    assert.equal(layShortExpandable.standbyShelf.canExpand, true, '380x500 must report canExpand=true')
    assert.equal(
      layShortExpandable.standbyShelf.mode,
      'expanded-waist',
      'Explicit expand at 380x500 must expand Standby Shelf instead of dead-clicking'
    )
    assert.ok(
      layShortExpandable.topologyContentHeight + layShortExpandable.standbyShelf.reservedHeight <=
        layShortExpandable.canvasHeight,
      'Expanded shelf + topology must stay strictly within canvasHeight'
    )

    // Case 4c: Ultra-short 340x380 with Receipt + active Worker + Idle Bot -> collapsed bar stays unclipped inside canvasHeight & canExpand=false
    const layUltraShort = computeTopologyLayout({
      width: 340,
      height: 380,
      lens: 'overview',
      selectedGroupId: null,
      groups: TEST_GROUPS,
      bots: twoActive,
      activePage: 0,
      idlePage: 0,
      filterNeedsYouOnly: false,
      organizeMode: false,
      showAutoBanner: false,
      settledCompletionCount: 2,
      standbyCollapsedOverride: false
    })
    assert.equal(layUltraShort.standbyShelf.mode, 'collapsed-bar')
    assert.equal(layUltraShort.standbyShelf.canExpand, false, '340x380 with active leaves + dock must report canExpand=false to avoid dead click')
    assert.ok(
      layUltraShort.topologyContentHeight + layUltraShort.standbyShelf.reservedHeight <=
        layUltraShort.canvasHeight,
      `Collapsed shelf must NOT be clipped by .bf-stage overflow:hidden (${layUltraShort.topologyContentHeight} + ${layUltraShort.standbyShelf.reservedHeight} > ${layUltraShort.canvasHeight})`
    )
    for (const b of layUltraShort.activeBots) {
      assert.ok(b.rect.y + b.rect.h <= layUltraShort.topologyContentHeight)
    }
    for (const leaf of layUltraShort.leafNodes) {
      assert.ok(leaf.rect.y + leaf.rect.h <= layUltraShort.topologyContentHeight)
    }

    // Case 5: Group Drill-Down lens also anchors Zone 3 Receipt Dock when receipts exist
    const layGroup = computeTopologyLayout({
      width: 380,
      height: 780,
      lens: 'group',
      selectedGroupId: 'grp-eng',
      groups: TEST_GROUPS,
      bots: twoActive,
      activePage: 0,
      idlePage: 0,
      filterNeedsYouOnly: false,
      organizeMode: false,
      showAutoBanner: false,
      settledCompletionCount: 2
    })
    assert.equal(layGroup.bottomDockReserve, BOTTOM_DOCK_RESERVE_PX, 'Group lens must also anchor Zone 3 Receipt Dock')
    assert.ok(layGroup.bottomDockRect)
  })

  it('A2: enforces Collab Corridor 1-narrow (<460px) / 2-wide (>=460px) cap, 34/40px corridor height, and narrow <380px symmetric Stack Popover margins', () => {
    assert.equal(COLLAB_ARC_WIDE_BREAKPOINT_PX, 460)
    assert.deepEqual(COLLAB_ARC_MIN_LEAF_GAPS, [34, 40])

    const bots = [
      makeBot('b1', 'Alpha', {
        groupId: 'grp-eng',
        state: 'running',
        peerEdges: [
          makeEdge('b2', 'Beta', 'outbound', 'pending', 'Topic 1', 'c1'),
          makeEdge('b4', 'Delta', 'outbound', 'pending', 'Topic 3', 'c3')
        ]
      }),
      makeBot('b2', 'Beta', {
        groupId: 'grp-design',
        state: 'running',
        peerEdges: [makeEdge('b3', 'Gamma', 'outbound', 'pending', 'Topic 2', 'c2')]
      }),
      makeBot('b3', 'Gamma', {
        groupId: 'grp-ops',
        state: 'needs_you',
        needsYouCount: 1
      }),
      makeBot('b4', 'Delta', { groupId: 'grp-ops', state: 'running' })
    ]

    // Narrow < 460px (e.g. 380px) -> max 1 persistent arc (Needs you pair prioritized), corridor >= 34px
    const layNarrow = computeTopologyLayout({
      width: 380,
      height: 780,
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
    assert.equal(layNarrow.collabRail.arcs.length, 1, 'Narrow (<460px) must cap persistent ambient collab arcs to 1')
    assert.equal(layNarrow.collabRail.overflowCount, 2)
    assert.ok(
      layNarrow.collabRail.arcs[0].leadBotId === 'b3' || layNarrow.collabRail.arcs[0].helperBotId === 'b3',
      'Needs-you pair must take priority for the 1 narrow ambient slot'
    )
    const nBotBottom = layNarrow.activeBots[0].rect.y + layNarrow.activeBots[0].rect.h
    assert.ok(layNarrow.leafNodes[0].rect.y - nBotBottom >= 34, 'Single-lane collab corridor must be >= 34px')

    // Wide >= 460px (e.g. 560px) -> max 2 persistent arcs, 3rd folds into +N collab, corridor >= 40px
    const layWide = computeTopologyLayout({
      width: 560,
      height: 780,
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
    assert.equal(layWide.collabRail.arcs.length, 2, 'Wide (>=460px) must cap persistent ambient collab arcs to 2')
    assert.equal(layWide.collabRail.overflowCount, 1, '3rd collab arc must fold into +N collab pill')
    const wBotBottom = layWide.activeBots[0].rect.y + layWide.activeBots[0].rect.h
    assert.ok(layWide.leafNodes[0].rect.y - wBotBottom >= 40, 'Dual-lane collab corridor must be >= 40px')

    // Narrow < 380px stack popover uses symmetric left: 8px, right: 8px (width = viewportW - 16)
    const popNarrow = computeStackPopoverPosition(220, 300, 340, 640, 3)
    assert.equal(popNarrow.left, 8)
    assert.equal(popNarrow.width, 324)
    assert.equal(340 - (popNarrow.left + popNarrow.width), 8)
  })

  it('B: 3D detail card centers at up to 560px height, removes 52px Stat Strip in favor of integrated tab badge, supports initialTab="chats" & focusFirstNeedsYouCta, and converges Chats footer', async () => {
    // True vertical centering up to 560px height (no 468px / 180px hard cap!)
    const r780 = computeDetailCardRect(380, 780)
    assert.equal(r780.h, 560, '380x780 detail card must reach 560px max height')
    assert.equal(r780.y, 110, '380x780 detail card must vertically center at (780 - 560) / 2 = 110')

    const rTall = computeDetailCardRect(420, 1000)
    assert.equal(rTall.h, 560)
    assert.equal(rTall.y, 220, 'Tall viewport must NOT clamp y to 180')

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
      const bot = makeBot('bot-fe', '前端工程師', {
        state: 'running_needs_you',
        needsYouCount: 2,
        inProgressCount: 1,
        runningWorkerCount: 1
      })
      const host = new FakeEl('div')
      const origin = new FakeEl('div')
      const ctrl = new CardDetailController(host as unknown as HTMLElement, {
        getViewportSize: () => ({ width: 380, height: 780 }),
        getShellRect: () => ({ left: 0, top: 0, width: 380, height: 780, right: 380, bottom: 780 }) as DOMRect,
        getLocaleAndMsg: () => ({ locale: 'zh-TW', msg: getMessages('zh-TW') }),
        getBotById: () => bot,
        getGroupById: () => TEST_GROUPS[0],
        getSquadGraph: () => buildSquadGraph([bot]),
        fetchBotDetail: async () => makeDetail(),
        fetchBotChats: async () => ({
          ok: true,
          botId: bot.id,
          openChats: [
            {
              chatId: 'c-home',
              title: '主對話',
              home: true,
              homeOf: bot.id,
              state: 'idle',
              source: 'home',
              closed: false,
              updatedAt: 1_798_000_000_000
            }
          ],
          openTotal: 1,
          closedChats: [],
          closedTotal: 2,
          canCloseChats: true,
          generatedAt: 1_798_000_000_000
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

      // 1. Open with focusFirstNeedsYouCta -> no .bf-detail-stats, Tasks tab carries count & ▲M badge, first .bf-detail-ny-cta receives focus
      ctrl.open(bot, origin as unknown as HTMLElement, { focusFirstNeedsYouCta: true })
      await new Promise((r) => setTimeout(r, 20))
      assert.equal(host.querySelector('.bf-detail-stats'), null, '52px .bf-detail-stats strip must be removed')
      const tasksTab = host.querySelector('[data-detail-tab="tasks"]')!
      assert.ok(tasksTab.querySelector('.bf-detail-tab-ny'), 'Tasks tab must carry inline ▲M Needs-you badge')
      const firstCta = host.querySelector('.bf-detail-ny-cta')!
      assert.equal(firstCta.focused, true, 'Opening via bell (>=2 items) must auto-focus first Go Decide CTA')
      assert.ok(host.querySelector('.bf-detail-cta-primary'), 'Tasks tab must retain primary Home Chat footer CTA')

      // 2. Open standby bot directly on Chats tab -> lands immediately on Chats tab and hides duplicate primary Home Chat footer CTA
      const idleBot = makeBot('bot-idle', '架構師', { state: 'idle' })
      ctrl.open(idleBot, origin as unknown as HTMLElement, { initialTab: 'chats' })
      assert.equal(ctrl.getState().activeTab, 'chats', 'Standby click must immediately land on Chats tab without Tasks flash')
      await new Promise((r) => setTimeout(r, 20))
      assert.equal(host.querySelector('.bf-detail-cta-primary'), null, 'Chats tab footer must omit duplicate primary Home Chat CTA')

      // 3. Non-reduced-motion 3D flip race: fetchBotDetail resolves (10ms) BEFORE transitionend (280ms)
      //    Focus must land on first .bf-detail-ny-cta (NOT stolen back by .bf-detail-flip-btn!)
      const animHost = new FakeEl('div')
      const animCtrl = new CardDetailController(animHost as unknown as HTMLElement, {
        getViewportSize: () => ({ width: 380, height: 780 }),
        getShellRect: () => ({ left: 0, top: 0, width: 380, height: 780, right: 380, bottom: 780 }) as DOMRect,
        getLocaleAndMsg: () => ({ locale: 'zh-TW', msg: getMessages('zh-TW') }),
        getBotById: () => bot,
        getGroupById: () => TEST_GROUPS[0],
        getSquadGraph: () => buildSquadGraph([bot]),
        fetchBotDetail: async () => makeDetail(),
        populateAvatarSlot: () => {},
        onFocusBot: () => {},
        onFocusWorker: () => {},
        onFocusNeedsYou: () => {},
        onFocusPeerCollab: () => {},
        onOpenSquadView: () => {},
        findOriginCardElement: () => origin as unknown as HTMLElement,
        prefersReducedMotion: () => false
      })
      animCtrl.open(bot, origin as unknown as HTMLElement, { focusFirstNeedsYouCta: true })
      // Let fast RPC resolve while phase is still 'opening'
      await new Promise((r) => setTimeout(r, 25))
      assert.equal(animCtrl.getState().phase, 'opening')
      // Simulate flat sheet transitionend on .bf-detail-sheet-flight
      const flight = animHost.querySelector('.bf-detail-sheet-flight')!
      for (const fn of flight.listeners.get('transitionend') ?? []) {
        fn({ target: flight, propertyName: 'transform' })
      }
      assert.equal(animCtrl.getState().phase, 'open')
      const animNyCta = animHost.querySelector('.bf-detail-ny-cta')!
      const animCloseBtn = animHost.querySelector('.bf-detail-flip-btn')!
      assert.equal(animNyCta.focused, true, 'First Go Decide CTA must keep focus after flat sheet transitionend')
      assert.equal(animCloseBtn.focused, false, 'Close button must NOT steal focus from Go Decide CTA')
      animCtrl.close()
    } finally {
      ;(globalThis as Record<string, unknown>).document = prevDoc
      ;(globalThis as Record<string, unknown>).requestAnimationFrame = prevRaf
      ;(globalThis as Record<string, unknown>).HTMLElement = prevHtmlEl
    }
  })

  it('C: Squad orbit removes 336px hard height cap and inline flex: 0 0 lock so .bf-squad-summary stays grounded at viewport bottom', () => {
    const h1 = makeBot('h1', 'Helper A', { state: 'running' })
    const h2 = makeBot('h2', 'Helper B', { state: 'running' })
    const h3 = makeBot('h3', 'Helper C', { state: 'waiting' })
    const lead = makeBot('l1', 'Lead', {
      state: 'running',
      peerEdges: [
        makeEdge('h1', 'Helper A', 'outbound', 'pending', 'T1'),
        makeEdge('h2', 'Helper B', 'outbound', 'pending', 'T2'),
        makeEdge('h3', 'Helper C', 'outbound', 'pending', 'T3')
      ]
    })
    const graph = buildSquadGraph([lead, h1, h2, h3])
    const squad = graph.squads[0]

    // Tall 380x780 stage (orbitH = 780 - 36 - 38 - 44 = 662) -> orbit scales beyond old 112px cap cleanly
    const tallLayout = computeSquadOrbitLayout(380, 662, squad)
    assert.equal(tallLayout.stageHeight, 662)
    assert.ok(tallLayout.orbitRadius > 112 && tallLayout.orbitRadius <= 168, `Expected adaptive radius in (112, 168], got ${tallLayout.orbitRadius}`)

    const prevDoc = (globalThis as Record<string, unknown>).document
    ;(globalThis as Record<string, unknown>).document = {
      createElement: (tag: string) => new FakeEl(tag),
      createElementNS: (_ns: string, tag: string) => new FakeEl(tag)
    }
    try {
      const ctrl = new SquadStageController({
        populateAvatarSlot: () => {},
        onOpenBotDetail: () => {},
        onFocusPeerCollab: () => {},
        prefersReducedMotion: () => true
      })
      const stageEl = ctrl.buildStageElement({
        graph,
        width: 380,
        height: 744,
        msg: getMessages('zh-TW'),
        onRequestRerender: () => {}
      }) as unknown as FakeEl
      const orbitEl = stageEl.querySelector('.bf-squad-orbit')!
      assert.ok(orbitEl, 'Expected .bf-squad-orbit element')
      assert.equal(orbitEl.style.flex ?? '', '', '.bf-squad-orbit must NOT inline flex: 0 0 hard height lock')
      assert.equal(orbitEl.style.height ?? '', '', '.bf-squad-orbit must NOT inline hard pixel height lock')
    } finally {
      ;(globalThis as Record<string, unknown>).document = prevDoc
    }
  })

  it('D: enforces 0 blur on Standby Shelf / Overflow Strip / Filter Chip, explicit :focus-visible rings on both outline:none targets, 11-locale parity & 0 new plugin permissions', () => {
    const css = readPanelFile('styles.css')
    const manifest = JSON.parse(
      fs.readFileSync(path.join(PANEL_DIR, '../../orca-plugin.json'), 'utf8')
    )

    // 0 new capabilities
    assert.equal(manifest.capabilities.length, 4)

    // Zero backdrop-filter: blur() on Tier 2 grounded deck zones
    const forbiddenNewZonesRe = /\.(bf-standby-shelf|bf-overflow-strip|bf-filter-chip)\b/
    for (const block of css.split('}')) {
      const [selector = '', body = ''] = block.split('{')
      const cleanSel = selector.replace(/\/\*[\s\S]*?\*\//g, '').trim()
      if (!cleanSel) continue
      if (forbiddenNewZonesRe.test(cleanSel)) {
        assert.equal(
          /backdrop-filter\s*:\s*blur\(/i.test(body),
          false,
          `Forbidden backdrop-filter: blur() in "${cleanSel}"`
        )
      }
    }

    // Grounded 3-zone CSS contracts & UI/UX Gate 1 Major/Polish guards
    assert.match(css, /\.bf-standby-shelf\s*\{[^}]*margin-top:\s*auto/)
    assert.match(css, /\.bf-detail-section--recent\s*\{[^}]*margin-top:\s*auto/)
    assert.match(css, /\.bf-chat-history\s*\{[^}]*margin-top:\s*auto/)
    assert.match(css, /\.bf-squad-orbit\s*\{[^}]*flex:\s*1\s+1\s+auto[\s\S]*?min-height:\s*240px/)
    assert.match(css, /\.bf-chat-filter-input:focus-visible\s*\{[^}]*outline:\s*2px\s+solid/)
    assert.match(css, /\.bf-detail-face--back:focus-visible\s*\{[^}]*outline:\s*2px\s+solid/)
    assert.match(css, /\.bf-collab-arc-knockout\s*\{[^}]*stroke-width:\s*(8|9|10)/)
    assert.match(css, /html\[data-bf-theme="glass-light"\]\s+\.bf-filter-chip--ny\.has-count/)
    assert.match(css, /html\[data-bf-theme="glass-dark"\]\s+\.bf-filter-chip--ny\.has-count/)
    assert.match(css, /\.bf-standby-toggle\s*\{[^}]*width:\s*24px[\s\S]*?height:\s*24px/)
    assert.match(css, /\.bf-standby-chip\s*\{[^}]*height:\s*24px/)
    assert.match(css, /\.bf-overflow-chip\s*\{[^}]*height:\s*24px/)
    assert.match(css, /\.bf-stack-btn--corner::after\s*\{[^}]*inset:\s*-4px\s+-3px/)
    assert.match(css, /text-wrap:\s*pretty/)

    // 11-locale completeness for Item 952 keys
    for (const loc of SUPPORTED_LOCALES) {
      const m = MESSAGES[loc]
      assert.ok(m.standbyShelfTitle(5).includes('5'), `${loc}.standbyShelfTitle`)
      assert.ok(m.standbyShelfFilterAll.length > 0, `${loc}.standbyShelfFilterAll`)
      assert.ok(m.standbyShelfCollapseAriaLabel.length > 0, `${loc}.standbyShelfCollapseAriaLabel`)
      assert.ok(m.standbyShelfExpandAriaLabel.length > 0, `${loc}.standbyShelfExpandAriaLabel`)
      assert.ok(m.filterNeedsYouChipLabel(2).includes('2'), `${loc}.filterNeedsYouChipLabel`)
      assert.ok(m.overflowActiveLabel(3).includes('3'), `${loc}.overflowActiveLabel`)
      assert.ok(m.detailTabTasksCount(4).includes('4'), `${loc}.detailTabTasksCount`)
      assert.ok(m.bellQuickDecideTooltip(1).length > 0, `${loc}.bellQuickDecideTooltip`)
    }
  })
})
