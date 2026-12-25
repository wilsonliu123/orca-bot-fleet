import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import type { BotState, FleetBotNode, FleetGroup } from './protocol.ts'
import {
  MAX_ANIMATED_EDGES,
  MIN_FONT_SIZE_PX,
  type Rect,
  YOU_HUB_HEIGHT,
  applyEdgeAnimationCap,
  buildPrimaryLeafForBot,
  computeTopologyLayout,
  getActiveAvatarSizePx,
  getActiveRowCapacity,
  getCardSealState,
  getIdleAvatarSizePx,
  getIdleGridColumns,
  rectsOverlap,
  shouldGroupBellRing,
  stateToEdgeVisual
} from './panel/layout.ts'
import { getMessages } from './panel/i18n.ts'

const TEST_GROUPS: FleetGroup[] = [
  { id: 'grp-sipx', name: 'SIPX 專案線', order: 0, isCustom: false },
  { id: 'grp-project', name: '專案維護', order: 1, isCustom: false },
  { id: 'grp-staff', name: '跨專案幕僚', order: 2, isCustom: false },
  { id: 'grp-bridge', name: '群組橋接', order: 3, isCustom: false },
  { id: 'grp-uncategorized', name: '未分類', order: 99, isCustom: false, isSystemDefault: true }
]

function makeSyntheticBots(total: number): FleetBotNode[] {
  const states: BotState[] = [
    'running_needs_you',
    'needs_you',
    'running',
    'waiting',
    'just_finished',
    'planned',
    'error'
  ]
  const groupIds = ['grp-sipx', 'grp-project', 'grp-staff', 'grp-bridge']
  const bots: FleetBotNode[] = []
  for (let i = 0; i < total; i += 1) {
    const state: BotState = i < states.length ? states[i] : 'idle'
    const isRunning = state === 'running' || state === 'running_needs_you'
    const isNeedsYou = state === 'needs_you' || state === 'running_needs_you'
    bots.push({
      id: `bot-${i}`,
      dirName: `bot-${i}`,
      name: `Bot ${i + 1}`,
      agent: 'antigravity',
      workspaceListId: `folder:bot-${i}`,
      path: `/tmp/.orca/bots/bot-${i}`,
      avatarKey: null,
      avatarColor: null,
      groupId: groupIds[i % groupIds.length],
      groupLocked: i === 0,
      state,
      unread: state === 'just_finished',
      needsYouCount: isNeedsYou ? 2 : 0,
      needsYouItems: isNeedsYou
        ? [
            {
              uid: `ny-${i}`,
              number: 100 + i,
              title: `Approve rollout #${i}`,
              question: 'Proceed?',
              chatId: `chat-${i}`,
              chatKind: 'home',
              prLink: null
            }
          ]
        : [],
      waitingCount: state === 'waiting' ? 1 : 0,
      plannedCount: state === 'planned' ? 2 : 0,
      inProgressCount: isRunning ? 1 : 0,
      waitingLabel: state === 'waiting' ? 'UI/UX' : null,
      peerEdges: [],
      runningWorkerCount: isRunning ? 1 : 0,
      workers: isRunning
        ? [
            {
              id: `wk-${i}`,
              workspaceListId: `identity:wt2:local:wk-${i}`,
              worktreeId: `repo::/tmp/wk-${i}`,
              path: `/tmp/wk-${i}`,
              name: `feat-slice-${i}`,
              repo: 'orca-bot-fleet',
              branch: `feat/slice-${i}`,
              agent: 'antigravity',
              state: 'working',
              taskTitle: `Implement slice ${i}`,
              terminalId: null,
              dispatchId: `ctx_${i}`,
              taskId: `task_${i}`,
              prLink:
                i === 0
                  ? { label: 'PR #142', url: 'https://github.com/wilsonliu123/orca-bot-fleet/pull/142' }
                  : null,
              lastActivityAt: 1000 + i
            }
          ]
        : [],
      lastActivityAt: 1000 + i,
      justFinishedAt: state === 'just_finished' ? 999 : null,
      specialty: `Specialist #${i}`
    })
  }
  return bots
}

function assertNoOverlaps(rects: Rect[], label: string): void {
  for (let i = 0; i < rects.length; i += 1) {
    for (let j = i + 1; j < rects.length; j += 1) {
      assert.equal(
        rectsOverlap(rects[i], rects[j]),
        false,
        `${label}: rect[${i}] ${JSON.stringify(rects[i])} overlaps rect[${j}] ${JSON.stringify(rects[j])}`
      )
    }
  }
}

describe('layout: responsive single-screen geometry across 18/30/50 bots and 340x540 / 420x680 / 560x800', () => {
  const BOT_COUNTS = [18, 30, 50] as const
  const VIEWPORTS = [
    { width: 340, height: 540 },
    { width: 420, height: 680 },
    { width: 480, height: 680 },
    { width: 560, height: 800 }
  ] as const

  for (const count of BOT_COUNTS) {
    for (const vp of VIEWPORTS) {
      it(`Overview Active Lens (${count} bots @ ${vp.width}x${vp.height}): 0 overlaps, single-screen bounds, font >= 11px`, () => {
        const bots = makeSyntheticBots(count)
        const layout = computeTopologyLayout({
          width: vp.width,
          height: vp.height,
          lens: 'overview',
          selectedGroupId: null,
          groups: TEST_GROUPS,
          bots,
          activePage: 0,
          idlePage: 0,
          filterNeedsYouOnly: false,
          organizeMode: false,
          showAutoBanner: true
        })

        assert.ok(layout.fontSizePx >= MIN_FONT_SIZE_PX, `fontSize ${layout.fontSizePx} < 11px`)
        assert.ok(
          layout.topbarHeight + layout.dockHeight + layout.canvasHeight + layout.bannerHeight <= vp.height,
          'Total stacked height must never exceed viewport height (scrollHeight <= clientHeight)'
        )

        const allRects: Rect[] = [
          layout.hubRect,
          ...layout.groupNodes.map((g) => g.rect),
          ...layout.activeBots.map((b) => b.rect),
          ...layout.leafNodes.map((l) => l.rect)
        ]

        // Every box fits inside canvasHeight (0 vertical scroll!)
        for (const r of allRects) {
          assert.ok(r.y >= 0, `Box top y=${r.y} out of bounds`)
          assert.ok(
            r.y + r.h <= layout.canvasHeight,
            `Box bottom ${r.y + r.h} exceeds canvasHeight ${layout.canvasHeight}`
          )
          assert.ok(r.w > 0 && r.h > 0, 'Box must have positive dimensions')
        }

        // Non-scrolling nodes fit strictly inside canvasWidth (scrollWidth <= clientWidth)
        for (const r of [layout.hubRect, ...layout.activeBots.map((b) => b.rect), ...layout.leafNodes.map((l) => l.rect)]) {
          assert.ok(r.x >= 0 && r.x + r.w <= layout.canvasWidth, `Box x=${r.x}..${r.x + r.w} exceeds width ${layout.canvasWidth}`)
        }

        // Zero card overlaps & <= 12 animated edges cap
        assertNoOverlaps(allRects, `Overview ${count}@${vp.width}x${vp.height}`)
        assert.ok(
          layout.edges.filter((e) => e.animated).length <= MAX_ANIMATED_EDGES,
          `Animated edges exceeded cap ${MAX_ANIMATED_EDGES}`
        )
      })

      it(`Group Drill-Down Lens (${count} bots @ ${vp.width}x${vp.height}): 0 overlaps, single-screen bounds, adaptive idle grid`, () => {
        const bots = makeSyntheticBots(count)
        const layout = computeTopologyLayout({
          width: vp.width,
          height: vp.height,
          lens: 'group',
          selectedGroupId: 'grp-sipx',
          groups: TEST_GROUPS,
          bots,
          activePage: 0,
          idlePage: 0,
          filterNeedsYouOnly: false,
          organizeMode: true,
          showAutoBanner: false
        })

        assert.ok(layout.fontSizePx >= MIN_FONT_SIZE_PX)
        assert.ok(
          layout.topbarHeight + layout.dockHeight + layout.canvasHeight + layout.bannerHeight <= vp.height
        )

        const cardRects: Rect[] = [
          layout.hubRect,
          ...layout.activeBots.map((b) => b.rect),
          ...layout.leafNodes.map((l) => l.rect),
          ...layout.idleBots.map((b) => b.rect)
        ]

        for (const r of cardRects) {
          assert.ok(r.x >= 0 && r.x + r.w <= layout.canvasWidth, `Drill-down box exceeds width`)
          assert.ok(
            r.y >= 0 && r.y + r.h <= layout.canvasHeight,
            `Drill-down box bottom ${r.y + r.h} exceeds canvasHeight ${layout.canvasHeight}`
          )
        }
        assertNoOverlaps(cardRects, `DrillDown ${count}@${vp.width}x${vp.height}`)

        // Idle matrix uses ONLY 1 static bus line when active bots exist (no spiderweb!)
        const idleBusEdges = layout.edges.filter((e) => e.id.startsWith('edge-idle-bus-'))
        if (layout.idleBots.length > 0 && layout.activeBots.length > 0) {
          assert.equal(idleBusEdges.length, 1, 'Expected exactly 1 static vertical bus line into idle matrix')
        }
      })
    }
  }

  it('scales active row capacity (2 at <300, 3 at <380, 4 at <430, 5 at <540, 6 at >=540), idle columns, 40px YOU hub, and hero-portrait dimensions smoothly', () => {
    assert.equal(getActiveRowCapacity(280), 2)
    assert.equal(getActiveRowCapacity(299), 2)
    assert.equal(getActiveRowCapacity(300), 3)
    assert.equal(getActiveRowCapacity(340), 3)
    assert.equal(getActiveRowCapacity(379), 3)
    assert.equal(getActiveRowCapacity(380), 4)
    assert.equal(getActiveRowCapacity(429), 4)
    assert.equal(getActiveRowCapacity(440), 5)
    assert.equal(getActiveRowCapacity(560), 6)

    assert.equal(getIdleGridColumns(340), 4)
    assert.equal(getIdleGridColumns(440), 5)
    assert.equal(getIdleGridColumns(560), 6)

    // Hero-portrait specs: active portrait 64px @ 340px, 74px @ 420px+; standby mini-portrait 40px @ 340px, 44-48px @ 420px+
    assert.equal(getActiveAvatarSizePx(340), 64)
    assert.equal(getActiveAvatarSizePx(480), 74)
    assert.equal(getIdleAvatarSizePx(340), 40)
    assert.equal(getIdleAvatarSizePx(480), 44)
  })

  it('surfaces Needs you leaf ahead of worker leaf whenever needsYouCount > 0 (including running_needs_you)', () => {
    const bots = makeSyntheticBots(4)
    const compositeBot = bots[0] // state === 'running_needs_you', has both worker and needsYouItems
    assert.equal(compositeBot.state, 'running_needs_you')
    assert.ok(compositeBot.workers.length > 0)
    assert.ok(compositeBot.needsYouItems.length > 0)

    const leaf = buildPrimaryLeafForBot(compositeBot, { x: 10, y: 100, w: 96, h: 112 }, 224, 48)
    assert.ok(leaf)
    assert.equal(leaf!.kind, 'needs_you', 'running_needs_you must prioritize Needs you leaf over worker leaf')
    assert.equal(leaf!.itemUid, compositeBot.needsYouItems[0].uid)
    assert.equal(leaf!.overflowCount, compositeBot.workers.length + compositeBot.needsYouItems.length - 1)

    // Pure running bot (needsYouCount === 0) still shows its worker leaf
    const runningBot = bots[2]
    assert.equal(runningBot.state, 'running')
    const runLeaf = buildPrimaryLeafForBot(runningBot, { x: 10, y: 100, w: 96, h: 112 }, 224, 48)
    assert.ok(runLeaf)
    assert.equal(runLeaf!.kind, 'worker')
  })

  it('enforces 5-state seal mutual exclusion and Tier 2 group bell quiet rule', () => {
    // Needs you & composite running_needs_you always take bell slot
    assert.deepEqual(getCardSealState({ state: 'needs_you', needsYouCount: 1 }), {
      kind: 'bell',
      count: 1
    })
    assert.deepEqual(getCardSealState({ state: 'running_needs_you', needsYouCount: 3 }), {
      kind: 'bell',
      count: 3
    })
    // Pure running takes 6-tooth rotating gear seal
    assert.deepEqual(getCardSealState({ state: 'running', needsYouCount: 0 }), {
      kind: 'gear'
    })
    // Waiting takes flipping hourglass seal
    assert.deepEqual(getCardSealState({ state: 'waiting', needsYouCount: 0 }), {
      kind: 'hourglass'
    })
    // Just finished takes emerald check slot
    assert.deepEqual(getCardSealState({ state: 'just_finished', needsYouCount: 0 }), {
      kind: 'done'
    })
    // Planned takes inset flat blueprint square seal
    assert.deepEqual(getCardSealState({ state: 'planned', needsYouCount: 0, plannedCount: 2 }), {
      kind: 'planned',
      count: 2
    })
    // Error takes static crimson alert seal
    assert.deepEqual(getCardSealState({ state: 'error', needsYouCount: 0 }), {
      kind: 'error'
    })
    // Idle has NO seal
    assert.equal(getCardSealState({ state: 'idle', needsYouCount: 0 }), null)

    // Group bell stays quiet when its Needs-you bot is expanded in Tier 3, rings only when folded away
    assert.equal(
      shouldGroupBellRing('grp-sipx', 1, [{ groupId: 'grp-sipx', state: 'needs_you' }]),
      false
    )
    assert.equal(
      shouldGroupBellRing('grp-sipx', 1, [{ groupId: 'grp-sipx', state: 'running_needs_you' }]),
      false
    )
    assert.equal(
      shouldGroupBellRing('grp-sipx', 1, [{ groupId: 'grp-project', state: 'needs_you' }]),
      true
    )
    assert.equal(shouldGroupBellRing('grp-sipx', 0, []), false)
  })

  it('fits 40px YOU commander hub, hero-portrait cards, and localized badges cleanly at 340x540 with zero overflow', () => {
    const bots = makeSyntheticBots(18)
    bots[0].name = 'workflow-skill-maintainer'
    bots[1].name = 'QbiAgent Live RD'

    for (const locale of ['en', 'zh-TW', 'zh-CN'] as const) {
      const ov = computeTopologyLayout({
        width: 340,
        height: 540,
        lens: 'overview',
        selectedGroupId: null,
        groups: TEST_GROUPS,
        bots,
        activePage: 0,
        idlePage: 0,
        filterNeedsYouOnly: false,
        organizeMode: false,
        showAutoBanner: true,
        locale
      })
      assert.equal(ov.hubRect.h, YOU_HUB_HEIGHT)
      assert.ok(ov.hubRect.w >= 148 && ov.hubRect.w <= 176, `hubW=${ov.hubRect.w} outside 148..176`)
      assert.equal(ov.activeAvatarSizePx, 64)
      for (const b of ov.activeBots) {
        assert.ok(b.rect.h >= 96, `Hero card h=${b.rect.h} too cramped for portrait + nameplate`)
        assert.ok(b.rect.w >= 68, `Hero card w=${b.rect.w} too narrow for nameplate badge`)
      }

      const dd = computeTopologyLayout({
        width: 340,
        height: 540,
        lens: 'group',
        selectedGroupId: 'grp-sipx',
        groups: TEST_GROUPS,
        bots,
        activePage: 0,
        idlePage: 0,
        filterNeedsYouOnly: false,
        organizeMode: false,
        showAutoBanner: false,
        locale
      })
      assert.equal(dd.idleAvatarSizePx, 40)
      for (const tile of dd.idleBots) {
        assert.ok(tile.rect.h >= 60, `Standby mini-portrait card h=${tile.rect.h} too cramped`)
      }

      const badge = getMessages(locale).badgeRunningCount(2)
      assert.ok(badge.length <= 6, `Running count badge "${badge}" too wide for 340px card`)
    }
  })

  it('encodes exact 8-state edge motion grammar and caps animated comet edges at <= 12', () => {
    assert.deepEqual(stateToEdgeVisual('needs_you'), {
      tone: 'amber',
      direction: 'up',
      style: 'dashed'
    })
    // Composite state flows DOWN in blue (never alternating amber/blue flicker)
    assert.deepEqual(stateToEdgeVisual('running_needs_you'), {
      tone: 'blue',
      direction: 'down',
      style: 'dashed'
    })
    assert.deepEqual(stateToEdgeVisual('running'), {
      tone: 'blue',
      direction: 'down',
      style: 'dashed'
    })
    assert.deepEqual(stateToEdgeVisual('waiting'), {
      tone: 'waiting',
      direction: 'static',
      style: 'dotted'
    })
    assert.deepEqual(stateToEdgeVisual('just_finished'), {
      tone: 'emerald',
      direction: 'static',
      style: 'solid'
    })
    assert.deepEqual(stateToEdgeVisual('planned'), {
      tone: 'planned',
      direction: 'static',
      style: 'dashed'
    })
    assert.deepEqual(stateToEdgeVisual('error'), {
      tone: 'error',
      direction: 'static',
      style: 'solid'
    })
    assert.deepEqual(stateToEdgeVisual('idle'), {
      tone: 'idle',
      direction: 'static',
      style: 'solid'
    })

    // Hard 60fps guardrail: 24 active flow edges -> strictly <= 12 animated, prioritized by urgency
    const syntheticEdges = Array.from({ length: 24 }, (_, idx) => ({
      id: `e-${idx}`,
      d: `M 0 0 C 0 10, 10 10, 10 20`,
      x1: 0,
      y1: 0,
      x2: 10,
      y2: 20,
      tone: idx % 2 === 0 ? ('amber' as const) : ('blue' as const),
      direction: idx % 2 === 0 ? ('up' as const) : ('down' as const),
      style: 'dashed' as const,
      priority: idx % 2 === 0 ? 1 : 2,
      animated: false
    }))
    const capped = applyEdgeAnimationCap(syntheticEdges)
    const animated = capped.filter((e) => e.animated)
    assert.equal(animated.length, MAX_ANIMATED_EDGES)
    // All 12 priority-1 amber edges win the 12 slots before priority-2 blue edges
    assert.equal(animated.every((e) => e.tone === 'amber'), true)
  })

  it('uses 3-col active row at 340px (2-col at 280px, 4-col at 380px), renders Done worker leaf for just_finished bot, and relaxes 2-card standby width', () => {
    const bots = makeSyntheticBots(8)
    // Ensure bot-4 (just_finished) has a done worker so Tier 4 Done leaf + emerald edge are reachable!
    const justFinished = bots.find((b) => b.state === 'just_finished')!
    justFinished.workers = [
      {
        id: 'wk-done-1',
        workspaceListId: 'identity:wt2:local:wk-done-1',
        worktreeId: 'repo::/tmp/wk-done-1',
        path: '/tmp/wk-done-1',
        name: 'feat-done',
        repo: 'orca-bot-fleet',
        branch: 'feat/done',
        agent: 'antigravity',
        state: 'done',
        taskTitle: 'Completed task',
        terminalId: null,
        dispatchId: 'ctx_done',
        taskId: 'task_done',
        prLink: null,
        lastActivityAt: 999
      }
    ]

    const ov280 = computeTopologyLayout({
      width: 280,
      height: 540,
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
    assert.equal(ov280.activeBots.length, 2)

    const ov340 = computeTopologyLayout({
      width: 340,
      height: 540,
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
    assert.equal(ov340.activeBots.length, 3)
    for (const b of ov340.activeBots) {
      assert.ok(b.rect.w >= 88, `3-col 340px card should be >= 88px wide for legibility, got ${b.rect.w}px`)
    }
    for (let i = 0; i < ov340.activeBots.length - 1; i += 1) {
      const gap = ov340.activeBots[i + 1].rect.x - (ov340.activeBots[i].rect.x + ov340.activeBots[i].rect.w)
      assert.ok(gap >= 7, `Expected >= 7px gap between 340px cards for seal clearance, got ${gap}px`)
    }

    const ov380 = computeTopologyLayout({
      width: 380,
      height: 540,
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
    assert.equal(ov380.activeBots.length, 4)

    // Page 2 contains just_finished bot -> verify Done worker leaf & emerald edge render cleanly
    const ovPage2 = computeTopologyLayout({
      width: 340,
      height: 540,
      lens: 'overview',
      selectedGroupId: null,
      groups: TEST_GROUPS,
      bots,
      activePage: 1,
      idlePage: 0,
      filterNeedsYouOnly: false,
      organizeMode: false,
      showAutoBanner: false
    })
    const doneLeaf = ovPage2.leafNodes.find((l) => l.botId === justFinished.id)
    assert.ok(doneLeaf, 'Expected Tier 4 Done worker leaf to render for just_finished bot')
    assert.equal(doneLeaf.state, 'done')
    const doneEdge = ovPage2.edges.find((e) => e.id === `edge-bot-leaf-${doneLeaf.id}`)
    assert.equal(doneEdge?.tone, 'emerald')

    // Drill-down with 1 active + 2 idle cards -> standby card width relaxed past 96px & idle bus anchored to hubBottomY
    const groupBots = bots.slice(0, 3).map((b, idx) => ({
      ...b,
      groupId: 'grp-sipx',
      state: idx === 0 ? ('running' as const) : ('idle' as const)
    }))
    const dd340 = computeTopologyLayout({
      width: 340,
      height: 540,
      lens: 'group',
      selectedGroupId: 'grp-sipx',
      groups: TEST_GROUPS,
      bots: groupBots,
      activePage: 0,
      idlePage: 0,
      filterNeedsYouOnly: false,
      organizeMode: false,
      showAutoBanner: false
    })
    assert.equal(dd340.idleBots.length, 2)
    assert.ok(
      dd340.idleBots[0].rect.w > 96 && dd340.idleBots[0].rect.w <= 132,
      `Expected relaxed 2-card standby width in (96..132], got ${dd340.idleBots[0].rect.w}`
    )
    const busEdge = dd340.edges.find((e) => e.id === 'edge-idle-bus-grp-sipx')
    assert.ok(busEdge)
    assert.equal(busEdge.y1, dd340.hubRect.y + dd340.hubRect.h)
  })

  it('caps Tier 2 Precision Bus Node group cards at 156px on wide viewports, centers the row, caps scrollable cards at 124px, and sorts memberStates by priority', () => {
    const allStatesBots: FleetBotNode[] = [
      'idle',
      'error',
      'planned',
      'just_finished',
      'waiting',
      'running',
      'needs_you',
      'running_needs_you'
    ].map((st, idx) => ({
      id: `bot-st-${idx}`,
      name: `Bot ${idx}`,
      groupId: 'grp-sipx',
      groupLocked: false,
      homePath: `/tmp/bot-st-${idx}`,
      homeWorkspaceListId: `ws-st-${idx}`,
      homeWorktreeId: `wt-st-${idx}`,
      avatarKey: null,
      state: st as FleetBotNode['state'],
      unread: false,
      needsYouCount: st === 'needs_you' || st === 'running_needs_you' ? 1 : 0,
      needsYouItems: [],
      waitingCount: st === 'waiting' ? 1 : 0,
      plannedCount: st === 'planned' ? 1 : 0,
      inProgressCount: st === 'running' || st === 'running_needs_you' ? 1 : 0,
      waitingLabel: null,
      peerEdges: [],
      runningWorkerCount: st === 'running' || st === 'running_needs_you' ? 1 : 0,
      workers: [],
      lastActivityAt: 1000 + idx,
      justFinishedAt: st === 'just_finished' ? 1000 : null,
      specialty: ''
    }))
    // Add 1 bot to each of the other 3 groups so all 4 groups render
    const otherBots: FleetBotNode[] = ['grp-project', 'grp-staff', 'grp-bridge'].map((gid, idx) => ({
      ...allStatesBots[0],
      id: `bot-other-${idx}`,
      name: `Other ${idx}`,
      groupId: gid,
      state: idx === 0 ? 'running' : idx === 1 ? 'planned' : 'idle'
    }))
    const bots = [...allStatesBots, ...otherBots]

    // Wide viewport (1200x700): 4 groups capped at 156px with 12px gap => 660px centered row
    const ovWide = computeTopologyLayout({
      width: 1200,
      height: 700,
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
    assert.equal(ovWide.groupsScrollable, false)
    assert.equal(ovWide.groupNodes.length, 4)
    assert.equal(ovWide.groupStripContentWidth, 4 * 156 + 3 * 12)
    for (const gn of ovWide.groupNodes) {
      assert.equal(gn.rect.w, 156)
      assert.equal(gn.rect.h, 54)
      assert.equal(gn.compact, false)
    }
    const rowLeft = ovWide.groupNodes[0].rect.x
    const lastGn = ovWide.groupNodes[ovWide.groupNodes.length - 1]
    const rowRight = lastGn.rect.x + lastGn.rect.w
    const rowCenter = (rowLeft + rowRight) / 2
    assert.ok(
      Math.abs(rowCenter - ovWide.canvasWidth / 2) <= 1,
      `Expected centered group row at ${ovWide.canvasWidth / 2}, got ${rowCenter}`
    )
    // Verify zero overlap & concentric hub-to-group fiber port alignment
    for (let i = 0; i < ovWide.groupNodes.length - 1; i += 1) {
      assert.equal(
        ovWide.groupNodes[i + 1].rect.x - (ovWide.groupNodes[i].rect.x + ovWide.groupNodes[i].rect.w),
        12
      )
    }
    for (const gn of ovWide.groupNodes) {
      const edge = ovWide.edges.find((e) => e.id === `edge-hub-${gn.group.id}`)
      assert.ok(edge, `Missing hub edge for ${gn.group.id}`)
      assert.equal(edge.x2, gn.rect.x + gn.rect.w / 2)
      assert.equal(edge.y2, gn.rect.y)
    }
    // Verify memberStates sorted strictly by priority
    const sipxNode = ovWide.groupNodes.find((g) => g.group.id === 'grp-sipx')
    assert.deepEqual(sipxNode?.memberStates, [
      'running_needs_you',
      'needs_you',
      'error',
      'running',
      'waiting',
      'just_finished',
      'planned',
      'idle'
    ])

    // Narrow viewport (340x540): compact mode, 48px height, fills usable width cleanly
    const ovNarrow = computeTopologyLayout({
      width: 340,
      height: 540,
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
    assert.equal(ovNarrow.groupsScrollable, false)
    for (const gn of ovNarrow.groupNodes) {
      assert.equal(gn.compact, true)
      assert.equal(gn.rect.h, 48)
      assert.ok(gn.rect.w >= 72 && gn.rect.w <= 80, `Expected narrow group width 72..80, got ${gn.rect.w}`)
    }

    // >= 5 groups scrollable mode at 1200px: capped strictly at 124px
    const sixGroups: FleetGroup[] = [
      ...TEST_GROUPS,
      { id: 'grp-5', name: 'Infra', order: 4, isSystemDefault: false, isCustom: true },
      { id: 'grp-6', name: 'QA', order: 5, isSystemDefault: false, isCustom: true }
    ]
    const ovScroll = computeTopologyLayout({
      width: 1200,
      height: 700,
      lens: 'overview',
      selectedGroupId: null,
      groups: sixGroups,
      bots,
      activePage: 0,
      idlePage: 0,
      filterNeedsYouOnly: false,
      organizeMode: false,
      showAutoBanner: false
    })
    assert.equal(ovScroll.groupsScrollable, true)
    assert.equal(ovScroll.groupNodes.length, 6)
    for (const gn of ovScroll.groupNodes) {
      assert.equal(gn.rect.w, 124)
      assert.equal(gn.compact, false)
    }
  })
})
