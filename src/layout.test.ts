import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import type { BotState, FleetBotNode, FleetGroup } from './protocol.ts'
import {
  MIN_FONT_SIZE_PX,
  type Rect,
  computeTopologyLayout,
  getActiveAvatarSizePx,
  getActiveRowCapacity,
  getIdleAvatarSizePx,
  getIdleGridColumns,
  rectsOverlap,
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
    'running',
    'just_finished',
    'waiting'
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

        // Zero card overlaps
        assertNoOverlaps(allRects, `Overview ${count}@${vp.width}x${vp.height}`)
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

  it('scales active row capacity, idle columns, and enlarged avatars smoothly with panel width', () => {
    assert.equal(getActiveRowCapacity(340), 4)
    assert.equal(getActiveRowCapacity(440), 5)
    assert.equal(getActiveRowCapacity(560), 6)

    assert.equal(getIdleGridColumns(340), 4)
    assert.equal(getIdleGridColumns(440), 5)
    assert.equal(getIdleGridColumns(560), 6)

    // Enlarged avatar specs: active 38-42px @ 340px, 44-48px @ 420px+; standby 30-34px @ 340px, 36-38px @ 420px+
    const active340 = getActiveAvatarSizePx(340)
    const active480 = getActiveAvatarSizePx(480)
    const idle340 = getIdleAvatarSizePx(340)
    const idle480 = getIdleAvatarSizePx(480)
    assert.ok(active340 >= 38 && active340 <= 42, `active340=${active340} expected 38-42`)
    assert.ok(active480 >= 44 && active480 <= 48, `active480=${active480} expected 44-48`)
    assert.ok(idle340 >= 30 && idle340 <= 34, `idle340=${idle340} expected 30-34`)
    assert.ok(idle480 >= 36 && idle480 <= 38, `idle480=${idle480} expected 36-38`)
  })

  it('fits enlarged avatars and English long-copy badges/labels cleanly at 340x540 with zero overflow', () => {
    const bots = makeSyntheticBots(18)
    // Give bots longer English names & composite state to stress-test 340px width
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
      assert.ok(ov.activeAvatarSizePx >= 38 && ov.activeAvatarSizePx <= 42)
      for (const b of ov.activeBots) {
        // Card height must comfortably fit enlarged circular avatar + name + badges
        assert.ok(
          b.rect.h >= ov.activeAvatarSizePx + 46,
          `Bot card h=${b.rect.h} too cramped for avatar=${ov.activeAvatarSizePx}`
        )
        // Card width must fit composite dual badges (?2 + 1 run / 執行 1 / 运行 1) without clipping
        assert.ok(b.rect.w >= 68, `Bot card w=${b.rect.w} too narrow for dual badges`)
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
      assert.ok(dd.idleAvatarSizePx >= 30 && dd.idleAvatarSizePx <= 34)
      for (const tile of dd.idleBots) {
        assert.ok(
          tile.rect.h >= dd.idleAvatarSizePx + 22,
          `Idle tile h=${tile.rect.h} too cramped for standby avatar=${dd.idleAvatarSizePx}`
        )
      }

      // Verify localized running count badge stays concise (<= 6 chars) across all 3 locales
      const badge = getMessages(locale).badgeRunningCount(2)
      assert.ok(badge.length <= 6, `Running count badge "${badge}" too wide for 340px dual badge`)
    }
  })

  it('encodes exact 6-state edge motion grammar (including composite running_needs_you)', () => {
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
    assert.deepEqual(stateToEdgeVisual('idle'), {
      tone: 'idle',
      direction: 'static',
      style: 'solid'
    })
  })
})
