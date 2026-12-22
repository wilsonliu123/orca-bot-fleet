import {
  type BotState,
  type FleetBotNode,
  type FleetGroup,
  type WorkerRunState,
  getBotStatePriority,
  isBotActiveState
} from '../protocol.ts'
import { type LocaleCode, getLocalizedGroupName, getMessages } from './i18n.ts'

export type LensMode = 'overview' | 'group'
export type EdgeTone = 'amber' | 'blue' | 'waiting' | 'emerald' | 'planned' | 'error' | 'idle'
export type EdgeDirection = 'up' | 'down' | 'static'
export type EdgeStyle = 'dashed' | 'dotted' | 'solid'

export const MAX_ANIMATED_EDGES = 12

export interface Rect {
  x: number
  y: number
  w: number
  h: number
}

export interface GroupSummaryNode {
  group: FleetGroup
  rect: Rect
  compact: boolean
  botCount: number
  needsYouCount: number
  runningCount: number
  waitingCount: number
  justFinishedCount: number
  plannedCount: number
  dominantState: BotState
  memberStates: BotState[]
}

export interface BotLayoutNode {
  bot: FleetBotNode
  rect: Rect
  compact: boolean
}

export interface LeafLayoutNode {
  id: string
  botId: string
  kind: 'worker' | 'needs_you'
  rect: Rect
  label: string
  sublabel: string | null
  state: BotState | WorkerRunState
  workerId?: string
  itemUid?: string
  chatId?: string | null
  prLink: { label: string; url: string } | null
  overflowCount: number
}

export interface EdgeLayout {
  id: string
  d: string
  x1: number
  y1: number
  x2: number
  y2: number
  tone: EdgeTone
  direction: EdgeDirection
  style: EdgeStyle
  priority: number
  animated: boolean
  opacity?: number
}

export interface LayoutInput {
  width: number
  height: number
  lens: LensMode
  selectedGroupId: string | null
  groups: readonly FleetGroup[]
  bots: readonly FleetBotNode[]
  activePage: number
  idlePage: number
  filterNeedsYouOnly: boolean
  organizeMode: boolean
  showAutoBanner: boolean
  settledCompletionCount?: number
  locale?: LocaleCode
}

export interface LayoutResult {
  canvasWidth: number
  canvasHeight: number
  topbarHeight: number
  dockHeight: number
  bannerHeight: number
  fontSizePx: number
  activeAvatarSizePx: number
  idleAvatarSizePx: number
  lens: LensMode
  hubRect: Rect
  hubLabel: string
  hubSublabel: string
  groupsScrollable: boolean
  groupStripContentWidth: number
  groupNodes: GroupSummaryNode[]
  newGroupCardRect: Rect | null
  activeBots: BotLayoutNode[]
  activeTotalCount: number
  activePage: number
  activePageCount: number
  activeHiddenCount: number
  leafNodes: LeafLayoutNode[]
  idleSectionRect: Rect | null
  idleCols: number
  idleBots: BotLayoutNode[]
  idleTotalCount: number
  idlePage: number
  idlePageCount: number
  idleHiddenCount: number
  standbyCapsuleRect: Rect | null
  bottomDockReserve: number
  bottomDockRect: Rect | null
  edges: EdgeLayout[]
}

export const TOPBAR_HEIGHT = 36
export const ORGANIZE_DOCK_HEIGHT = 34
export const AUTO_BANNER_HEIGHT = 32
export const BOTTOM_DOCK_RESERVE_PX = 36
export const BOTTOM_DOCK_HEIGHT = 30
export const YOU_HUB_HEIGHT = 40
export const MIN_FONT_SIZE_PX = 11

export type CardSealState =
  | { kind: 'bell'; count: number }
  | { kind: 'gear' }
  | { kind: 'hourglass' }
  | { kind: 'done' }
  | { kind: 'planned'; count: number }
  | { kind: 'error' }
  | null

/**
 * Single-slot top-right 5-state seal family (100% mutually exclusive silhouette x motion):
 * - needs_you / running_needs_you -> raised warm coral-orange bell seal
 * - running -> raised cobalt-blue 6-tooth rotating gear seal
 * - waiting -> raised soft indigo-violet flipping hourglass seal
 * - just_finished -> raised emerald check + sparkle seal
 * - planned -> inset flat blueprint cool-slate rounded square (0 glow, 0 motion)
 * - error -> raised static crimson alert seal (0 blink)
 * - idle -> no seal
 */
export function getCardSealState(
  bot: Pick<FleetBotNode, 'state' | 'needsYouCount'> & { plannedCount?: number }
): CardSealState {
  if (bot.state === 'needs_you' || bot.state === 'running_needs_you') {
    return { kind: 'bell', count: Math.max(1, bot.needsYouCount) }
  }
  if (bot.state === 'running') {
    return { kind: 'gear' }
  }
  if (bot.state === 'waiting') {
    return { kind: 'hourglass' }
  }
  if (bot.state === 'just_finished') {
    return { kind: 'done' }
  }
  if (bot.state === 'planned') {
    return { kind: 'planned', count: Math.max(1, bot.plannedCount ?? 1) }
  }
  if (bot.state === 'error') {
    return { kind: 'error' }
  }
  return null
}

/**
 * Tier 2 Group bell quiet rule:
 * Only ring the mini bell on a Group card when it has Needs-you bots that are NOT
 * currently expanded & ringing in Tier 3 below (e.g. folded onto another page).
 */
export function shouldGroupBellRing(
  groupId: string,
  groupNeedsYouCount: number,
  expandedActiveBots: readonly Pick<FleetBotNode, 'groupId' | 'state'>[]
): boolean {
  if (groupNeedsYouCount <= 0) return false
  const hasVisibleRingingChild = expandedActiveBots.some(
    (b) =>
      b.groupId === groupId && (b.state === 'needs_you' || b.state === 'running_needs_you')
  )
  return !hasVisibleRingingChild
}

export function sortBotsByPriority(bots: readonly FleetBotNode[]): FleetBotNode[] {
  return [...bots].sort((a, b) => {
    const pDiff = getBotStatePriority(a.state) - getBotStatePriority(b.state)
    if (pDiff !== 0) return pDiff
    if (b.needsYouCount !== a.needsYouCount) return b.needsYouCount - a.needsYouCount
    if (b.runningWorkerCount !== a.runningWorkerCount) {
      return b.runningWorkerCount - a.runningWorkerCount
    }
    if (b.lastActivityAt !== a.lastActivityAt) return b.lastActivityAt - a.lastActivityAt
    return a.name.localeCompare(b.name)
  })
}

export function deriveGroupDominantState(bots: readonly FleetBotNode[]): BotState {
  let hasRunning = false
  let hasNeedsYou = false
  let hasWaiting = false
  let hasJustFinished = false
  let hasPlanned = false
  let hasError = false
  for (const bot of bots) {
    if (bot.state === 'running_needs_you') {
      hasRunning = true
      hasNeedsYou = true
    } else if (bot.state === 'needs_you') {
      hasNeedsYou = true
    } else if (bot.state === 'running') {
      hasRunning = true
    } else if (bot.state === 'waiting') {
      hasWaiting = true
    } else if (bot.state === 'just_finished') {
      hasJustFinished = true
    } else if (bot.state === 'planned') {
      hasPlanned = true
    } else if (bot.state === 'error') {
      hasError = true
    }
  }
  if (hasRunning && hasNeedsYou) return 'running_needs_you'
  if (hasNeedsYou) return 'needs_you'
  if (hasRunning) return 'running'
  if (hasWaiting) return 'waiting'
  if (hasJustFinished) return 'just_finished'
  if (hasPlanned) return 'planned'
  if (hasError) return 'error'
  return 'idle'
}

export function stateToEdgeVisual(state: BotState): {
  tone: EdgeTone
  direction: EdgeDirection
  style: EdgeStyle
} {
  switch (state) {
    case 'needs_you':
      return { tone: 'amber', direction: 'up', style: 'dashed' }
    case 'running_needs_you':
      return { tone: 'blue', direction: 'down', style: 'dashed' }
    case 'running':
      return { tone: 'blue', direction: 'down', style: 'dashed' }
    case 'waiting':
      return { tone: 'waiting', direction: 'static', style: 'dotted' }
    case 'just_finished':
      return { tone: 'emerald', direction: 'static', style: 'solid' }
    case 'planned':
      return { tone: 'planned', direction: 'static', style: 'dashed' }
    case 'error':
      return { tone: 'error', direction: 'static', style: 'solid' }
    case 'idle':
      return { tone: 'idle', direction: 'static', style: 'solid' }
  }
}

function makeEdge(
  id: string,
  x1: number,
  y1: number,
  x2: number,
  y2: number,
  vis: { tone: EdgeTone; direction: EdgeDirection; style: EdgeStyle },
  priority: number,
  opacity?: number,
  straight = false
): EdgeLayout {
  const rx1 = Math.round(x1 * 10) / 10
  const ry1 = Math.round(y1 * 10) / 10
  const rx2 = Math.round(x2 * 10) / 10
  const ry2 = Math.round(y2 * 10) / 10
  const d = straight ? `M ${rx1} ${ry1} L ${rx2} ${ry2}` : cubicVerticalPath(rx1, ry1, rx2, ry2)
  return {
    id,
    d,
    x1: rx1,
    y1: ry1,
    x2: rx2,
    y2: ry2,
    tone: vis.tone,
    direction: vis.direction,
    style: vis.style,
    priority,
    animated: false,
    ...(opacity !== undefined ? { opacity } : {})
  }
}

/**
 * 60fps guardrail: strictly cap simultaneously animated comet-tail edges to <= MAX_ANIMATED_EDGES (12).
 * Excess active edges degrade cleanly to static bright fiber lines.
 */
export function applyEdgeAnimationCap(
  edges: readonly EdgeLayout[],
  maxAnimated = MAX_ANIMATED_EDGES
): EdgeLayout[] {
  const cap = Math.max(0, maxAnimated)
  const eligible = edges
    .map((edge, idx) => ({ edge, idx }))
    .filter(({ edge }) => edge.direction === 'down' || edge.direction === 'up')
    .sort((a, b) => a.edge.priority - b.edge.priority || a.idx - b.idx)

  const animatedIndices = new Set<number>(
    eligible.slice(0, cap).map(({ idx }) => idx)
  )
  return edges.map((edge, idx) => ({
    ...edge,
    animated: animatedIndices.has(idx)
  }))
}

export function cubicVerticalPath(x1: number, y1: number, x2: number, y2: number): string {
  const midY = Math.round((y1 + y2) / 2)
  const rx1 = Math.round(x1 * 10) / 10
  const ry1 = Math.round(y1 * 10) / 10
  const rx2 = Math.round(x2 * 10) / 10
  const ry2 = Math.round(y2 * 10) / 10
  return `M ${rx1} ${ry1} C ${rx1} ${midY}, ${rx2} ${midY}, ${rx2} ${ry2}`
}

export function getActiveRowCapacity(width: number): number {
  if (width >= 540) return 6
  if (width >= 430) return 5
  if (width >= 380) return 4
  if (width >= 300) return 3
  return 2
}

export function getIdleGridColumns(width: number): number {
  if (width >= 540) return 6
  if (width >= 430) return 5
  return 4
}

export function getActiveAvatarSizePx(width: number): number {
  if (width >= 420) return 74
  return 64
}

export function getIdleAvatarSizePx(width: number): number {
  if (width >= 420) return 44
  return 40
}

export function getVisibleWorkersForBot(bot: FleetBotNode): FleetBotNode['workers'] {
  const activeWorkers = bot.workers.filter((w) => w.state !== 'done')
  if (activeWorkers.length > 0) return activeWorkers
  if (bot.state === 'just_finished') {
    const doneWorker = bot.workers.find((w) => w.state === 'done')
    return doneWorker ? [doneWorker] : []
  }
  return []
}

export function buildPrimaryLeafForBot(
  bot: FleetBotNode,
  botRect: Rect,
  leafY: number,
  leafH: number
): LeafLayoutNode | null {
  const visibleWorkers = getVisibleWorkersForBot(bot)
  const needsItems = bot.needsYouItems

  const totalLeaves = visibleWorkers.length + needsItems.length
  if (totalLeaves === 0) return null

  // Always surface pending Needs you items first (including running_needs_you) so decisions are never hidden in +N
  const preferNeedsYou =
    needsItems.length > 0 &&
    (bot.needsYouCount > 0 ||
      bot.state === 'needs_you' ||
      bot.state === 'running_needs_you' ||
      visibleWorkers.length === 0)

  if (preferNeedsYou) {
    const first = needsItems[0]
    return {
      id: `leaf-ny-${bot.id}-${first.uid}`,
      botId: bot.id,
      kind: 'needs_you',
      rect: { x: botRect.x, y: leafY, w: botRect.w, h: leafH },
      label: first.title,
      sublabel: first.question,
      state: 'needs_you',
      itemUid: first.uid,
      chatId: first.chatId,
      prLink: first.prLink,
      overflowCount: Math.max(0, totalLeaves - 1)
    }
  }

  const primaryWorker = visibleWorkers[0]
  return {
    id: `leaf-wk-${bot.id}-${primaryWorker.id}`,
    botId: bot.id,
    kind: 'worker',
    rect: { x: botRect.x, y: leafY, w: botRect.w, h: leafH },
    label: primaryWorker.taskTitle || primaryWorker.name,
    sublabel: primaryWorker.branch || primaryWorker.repo,
    state: primaryWorker.state,
    workerId: primaryWorker.id,
    prLink: primaryWorker.prLink,
    overflowCount: Math.max(0, totalLeaves - 1)
  }
}

export function rectsOverlap(a: Rect, b: Rect): boolean {
  return a.x < b.x + b.w && a.x + a.w > b.x && a.y < b.y + b.h && a.y + a.h > b.y
}

export function computeTopologyLayout(input: LayoutInput): LayoutResult {
  const width = Math.max(280, Math.floor(input.width))
  const totalHeight = Math.max(360, Math.floor(input.height))
  const topbarHeight = TOPBAR_HEIGHT
  const dockHeight = input.lens === 'group' && input.organizeMode ? ORGANIZE_DOCK_HEIGHT : 0
  const bannerHeight = input.showAutoBanner ? AUTO_BANNER_HEIGHT : 0
  const canvasWidth = width
  const canvasHeight = Math.max(260, totalHeight - topbarHeight - dockHeight - bannerHeight)

  const padX = width >= 440 ? 14 : 10
  const usableW = Math.max(240, canvasWidth - padX * 2)
  const fontSizePx = width >= 460 ? 12 : MIN_FONT_SIZE_PX
  const activeAvatarSizePx = getActiveAvatarSizePx(canvasWidth)
  const idleAvatarSizePx = getIdleAvatarSizePx(canvasWidth)
  const locale: LocaleCode = input.locale ?? 'zh-TW'

  if (input.lens === 'group' && input.selectedGroupId) {
    return computeGroupDrillDownLayout({
      ...input,
      canvasWidth,
      canvasHeight,
      topbarHeight,
      dockHeight,
      bannerHeight,
      padX,
      usableW,
      fontSizePx,
      activeAvatarSizePx,
      idleAvatarSizePx,
      locale
    })
  }

  return computeOverviewLayout({
    ...input,
    canvasWidth,
    canvasHeight,
    topbarHeight,
    dockHeight,
    bannerHeight,
    padX,
    usableW,
    fontSizePx,
    activeAvatarSizePx,
    idleAvatarSizePx,
    locale
  })
}

interface InternalLayoutCtx extends LayoutInput {
  canvasWidth: number
  canvasHeight: number
  topbarHeight: number
  dockHeight: number
  bannerHeight: number
  padX: number
  usableW: number
  fontSizePx: number
  activeAvatarSizePx: number
  idleAvatarSizePx: number
  locale: LocaleCode
}

function computeOverviewLayout(ctx: InternalLayoutCtx): LayoutResult {
  const { canvasWidth, canvasHeight, padX, usableW, fontSizePx } = ctx
  const edges: EdgeLayout[] = []

  // Group bots by groupId
  const botsByGroup = new Map<string, FleetBotNode[]>()
  for (const bot of ctx.bots) {
    const arr = botsByGroup.get(bot.groupId) ?? []
    arr.push(bot)
    botsByGroup.set(bot.groupId, arr)
  }

  // Visible groups: non-empty OR custom OR uncategorized in organize mode
  const rawVisibleGroups = ctx.groups.filter((g) => {
    const count = botsByGroup.get(g.id)?.length ?? 0
    return count > 0 || g.isCustom || (ctx.organizeMode && g.isSystemDefault)
  })
  const visibleGroups = rawVisibleGroups.length > 0 ? rawVisibleGroups : ctx.groups.slice(0, 1)

  // Sort active groups to front while preserving relative order among equal priority
  const groupStats = visibleGroups.map((g) => {
    const members = botsByGroup.get(g.id) ?? []
    const dominantState = deriveGroupDominantState(members)
    return {
      group: g,
      members,
      dominantState,
      needsYouCount: members.filter(
        (b) => b.state === 'needs_you' || b.state === 'running_needs_you'
      ).length,
      runningCount: members.filter(
        (b) => b.state === 'running' || b.state === 'running_needs_you'
      ).length,
      waitingCount: members.filter((b) => b.state === 'waiting').length,
      justFinishedCount: members.filter((b) => b.state === 'just_finished').length,
      plannedCount: members.filter((b) => b.state === 'planned').length
    }
  })

  groupStats.sort((a, b) => {
    const pDiff = getBotStatePriority(a.dominantState) - getBotStatePriority(b.dominantState)
    if (pDiff !== 0) return pDiff
    return a.group.order - b.group.order
  })

  // Vertical budget proportional to canvasHeight (guarantees zero vertical overflow!)
  const topPad = Math.max(8, Math.round(canvasHeight * 0.02))
  const hubH = YOU_HUB_HEIGHT
  const hubW = Math.min(176, Math.max(148, Math.round(usableW * 0.48)))
  const hubRect: Rect = {
    x: Math.round((canvasWidth - hubW) / 2),
    y: topPad,
    w: hubW,
    h: hubH
  }

  const gap1 = Math.max(20, Math.min(34, Math.round(canvasHeight * 0.058)))
  const groupY = hubRect.y + hubRect.h + gap1
  const desiredGroupH = usableW >= 640 ? 54 : usableW >= 420 ? 52 : 48
  const groupH =
    canvasHeight < 420
      ? Math.min(desiredGroupH, Math.max(46, Math.round(canvasHeight * 0.11)))
      : desiredGroupH

  const gapX = usableW >= 640 ? 12 : usableW >= 420 ? 10 : 6
  const extraNewCard = ctx.organizeMode ? 1 : 0
  const totalBusCards = groupStats.length + extraNewCard
  const minGroupW = 72
  const maxGroupW = 156
  const equalW = Math.floor((usableW - gapX * Math.max(0, totalBusCards - 1)) / Math.max(1, totalBusCards))
  const groupsScrollable = totalBusCards >= 5 || equalW < minGroupW
  const cardW = groupsScrollable
    ? Math.max(minGroupW, Math.min(124, Math.floor(usableW / 4.2)))
    : Math.min(maxGroupW, equalW)
  const groupCompact = cardW < 120
  const groupStripContentWidth =
    totalBusCards * cardW + Math.max(0, totalBusCards - 1) * gapX

  const startX = groupsScrollable
    ? padX
    : Math.round((canvasWidth - groupStripContentWidth) / 2)

  const groupNodes: GroupSummaryNode[] = groupStats.map((st, idx) => ({
    group: st.group,
    rect: {
      x: startX + idx * (cardW + gapX),
      y: groupY,
      w: cardW,
      h: groupH
    },
    compact: groupCompact,
    botCount: st.members.length,
    needsYouCount: st.needsYouCount,
    runningCount: st.runningCount,
    waitingCount: st.waitingCount,
    justFinishedCount: st.justFinishedCount,
    plannedCount: st.plannedCount,
    dominantState: st.dominantState,
    memberStates: [...st.members]
      .sort((a, b) => getBotStatePriority(a.state) - getBotStatePriority(b.state))
      .map((b) => b.state)
  }))

  const newGroupCardRect: Rect | null = ctx.organizeMode
    ? {
        x: startX + groupNodes.length * (cardW + gapX),
        y: groupY,
        w: cardW,
        h: groupH
      }
    : null

  // Tier 1 -> Tier 2 edges (only for groups within visible viewport x-range when scrollable)
  const hubCenterX = hubRect.x + hubRect.w / 2
  const hubBottomY = hubRect.y + hubRect.h
  const groupNodeById = new Map<string, GroupSummaryNode>()
  for (const gn of groupNodes) {
    groupNodeById.set(gn.group.id, gn)
    const cx = gn.rect.x + gn.rect.w / 2
    if (!groupsScrollable || cx <= canvasWidth - padX + 4) {
      const vis = stateToEdgeVisual(gn.dominantState)
      edges.push(
        makeEdge(
          `edge-hub-${gn.group.id}`,
          hubCenterX,
          hubBottomY,
          cx,
          gn.rect.y,
          vis,
          20 + getBotStatePriority(gn.dominantState)
        )
      )
    }
  }

  // Tier 3: Active Bots (single horizontal row, never wraps)
  const allActive = sortBotsByPriority(
    ctx.bots.filter((b) => {
      if (ctx.filterNeedsYouOnly) {
        return b.state === 'needs_you' || b.state === 'running_needs_you'
      }
      return isBotActiveState(b.state)
    })
  )

  const capacity = getActiveRowCapacity(canvasWidth)
  const activePageCount = Math.max(1, Math.ceil(allActive.length / capacity))
  const activePage = Math.max(0, Math.min(ctx.activePage, activePageCount - 1))
  const pageBotsRaw = allActive.slice(activePage * capacity, activePage * capacity + capacity)
  const activeHiddenCount = Math.max(0, allActive.length - pageBotsRaw.length)

  // Minimize edge crossings between Tier 2 (Groups) and Tier 3 (Active Bots):
  // order the visible page left-to-right by parent Group x-position!
  const groupOrderIndex = new Map<string, number>()
  groupNodes.forEach((gn, idx) => groupOrderIndex.set(gn.group.id, idx))
  const pageBots = [...pageBotsRaw].sort((a, b) => {
    const ga = groupOrderIndex.get(a.groupId) ?? 999
    const gb = groupOrderIndex.get(b.groupId) ?? 999
    if (ga !== gb) return ga - gb
    const pDiff = getBotStatePriority(a.state) - getBotStatePriority(b.state)
    if (pDiff !== 0) return pDiff
    return a.name.localeCompare(b.name)
  })

  const hasSettledCompletions = (ctx.settledCompletionCount ?? 0) > 0
  const bottomDockReserve =
    pageBots.length > 0 && hasSettledCompletions && !ctx.organizeMode ? BOTTOM_DOCK_RESERVE_PX : 0

  const gap2 = Math.max(24, Math.min(44, Math.round(canvasHeight * 0.08)))
  const tier3Y = groupY + groupH + gap2
  const remainingH = Math.max(96, canvasHeight - tier3Y - 10 - bottomDockReserve)

  const activeBots: BotLayoutNode[] = []
  const leafNodes: LeafLayoutNode[] = []
  let standbyCapsuleRect: Rect | null = null
  let bottomDockRect: Rect | null = null

  if (bottomDockReserve > 0) {
    const dockW = Math.min(usableW, canvasWidth >= 420 ? Math.min(540, usableW) : usableW)
    bottomDockRect = {
      x: Math.round((canvasWidth - dockW) / 2),
      y: canvasHeight - BOTTOM_DOCK_HEIGHT - 4,
      w: dockW,
      h: BOTTOM_DOCK_HEIGHT
    }
  }

  if (pageBots.length === 0) {
    const capRatio = hasSettledCompletions && usableW < 420 ? 0.98 : 0.86
    const capW = Math.min(usableW, Math.max(220, Math.round(usableW * capRatio)))
    const capH = 44
    standbyCapsuleRect = {
      x: Math.round((canvasWidth - capW) / 2),
      y: Math.min(canvasHeight - capH - 12, tier3Y + Math.round(Math.max(0, remainingH - capH) * 0.3)),
      w: capW,
      h: capH
    }
  } else {
    const hasAnyLeaves = pageBots.some(
      (b) => getVisibleWorkersForBot(b).length > 0 || b.needsYouItems.length > 0
    )
    const leafGap = hasAnyLeaves ? Math.max(14, Math.min(26, Math.round(remainingH * 0.11))) : 0
    const leafH = hasAnyLeaves ? Math.min(52, Math.max(38, Math.round(remainingH * 0.25))) : 0
    const targetHeroH = canvasWidth >= 420 ? 122 : pageBots.length <= 3 ? 114 : 110
    const maxAllowedBotH = hasAnyLeaves ? remainingH - leafGap - leafH - 8 : remainingH - 12
    const minHeroH = bottomDockReserve > 0 ? 84 : 96
    const botH = Math.max(minHeroH, Math.min(targetHeroH, maxAllowedBotH))

    // Guarantee zero overlap between Tier 4 leaves and Bottom Dock Pill even on ultra-short viewports
    const maxLeafBottom = bottomDockRect ? bottomDockRect.y - 4 : canvasHeight - 4
    let safeLeafY = tier3Y + botH + leafGap
    let safeLeafH = leafH
    if (hasAnyLeaves && safeLeafY + safeLeafH > maxLeafBottom) {
      const overflow = safeLeafY + safeLeafH - maxLeafBottom
      const shrinkGap = Math.min(overflow, Math.max(0, leafGap - 8))
      safeLeafY -= shrinkGap
      const stillOver = safeLeafY + safeLeafH - maxLeafBottom
      if (stillOver > 0) {
        safeLeafH = Math.max(34, safeLeafH - stillOver)
      }
    }

    // Reserve compact right slot if paged; keep >= 7px gap in narrow 4-col so compact raised seals keep >= 3.5px clearance
    const pagerReserve = activePageCount > 1 ? 26 : 0
    const rowUsableW = Math.max(200, usableW - pagerReserve)
    const botGapX = pageBots.length >= 4 && canvasWidth < 400 ? 7 : pageBots.length >= 5 ? 7 : 8
    const maxBotW = Math.min(126, Math.max(76, Math.floor(rowUsableW / Math.max(2, pageBots.length))))
    const botW = Math.min(
      maxBotW,
      Math.floor((rowUsableW - botGapX * Math.max(0, pageBots.length - 1)) / pageBots.length)
    )
    const rowTotalW = pageBots.length * botW + Math.max(0, pageBots.length - 1) * botGapX
    const botStartX = Math.round(padX + (rowUsableW - rowTotalW) / 2)

    for (let i = 0; i < pageBots.length; i += 1) {
      const bot = pageBots[i]
      const rect: Rect = {
        x: botStartX + i * (botW + botGapX),
        y: tier3Y,
        w: botW,
        h: botH
      }
      activeBots.push({ bot, rect, compact: botW < 84 })

      // Edge from parent group -> bot
      const parentGroup = groupNodeById.get(bot.groupId)
      const srcX = parentGroup
        ? Math.min(canvasWidth - padX - 8, Math.max(padX + 8, parentGroup.rect.x + parentGroup.rect.w / 2))
        : hubCenterX
      const srcY = parentGroup ? parentGroup.rect.y + parentGroup.rect.h : groupY + groupH
      const vis = stateToEdgeVisual(bot.state)
      edges.push(
        makeEdge(
          `edge-grp-bot-${bot.id}`,
          srcX,
          srcY,
          rect.x + rect.w / 2,
          rect.y,
          vis,
          getBotStatePriority(bot.state)
        )
      )

      // Tier 4 leaf chip
      if (hasAnyLeaves) {
        const leaf = buildPrimaryLeafForBot(bot, rect, safeLeafY, safeLeafH)
        if (leaf) {
          leafNodes.push(leaf)
          const leafEdgeVis =
            leaf.kind === 'needs_you' || leaf.state === 'blocked'
              ? { tone: 'amber' as const, direction: 'up' as const, style: 'dashed' as const }
              : leaf.state === 'working'
                ? { tone: 'blue' as const, direction: 'down' as const, style: 'dashed' as const }
                : leaf.state === 'failed'
                  ? { tone: 'error' as const, direction: 'static' as const, style: 'solid' as const }
                  : leaf.state === 'done'
                    ? { tone: 'emerald' as const, direction: 'static' as const, style: 'solid' as const }
                    : { tone: 'waiting' as const, direction: 'static' as const, style: 'dotted' as const }
          edges.push(
            makeEdge(
              `edge-bot-leaf-${leaf.id}`,
              rect.x + rect.w / 2,
              rect.y + rect.h,
              leaf.rect.x + leaf.rect.w / 2,
              leaf.rect.y,
              leafEdgeVis,
              10 + (leafEdgeVis.tone === 'amber' ? 0 : 1)
            )
          )
        }
      }
    }
  }

  const msg = getMessages(ctx.locale)
  return {
    canvasWidth,
    canvasHeight,
    topbarHeight: ctx.topbarHeight,
    dockHeight: ctx.dockHeight,
    bannerHeight: ctx.bannerHeight,
    fontSizePx,
    activeAvatarSizePx: ctx.activeAvatarSizePx,
    idleAvatarSizePx: ctx.idleAvatarSizePx,
    lens: 'overview',
    hubRect,
    hubLabel: msg.hubYou,
    hubSublabel: ctx.filterNeedsYouOnly
      ? msg.hubFilterNeedsYou
      : msg.hubBotsCount(ctx.bots.length),
    groupsScrollable,
    groupStripContentWidth,
    groupNodes,
    newGroupCardRect,
    activeBots,
    activeTotalCount: allActive.length,
    activePage,
    activePageCount,
    activeHiddenCount,
    leafNodes,
    idleSectionRect: null,
    idleCols: getIdleGridColumns(canvasWidth),
    idleBots: [],
    idleTotalCount: 0,
    idlePage: 0,
    idlePageCount: 1,
    idleHiddenCount: 0,
    standbyCapsuleRect,
    bottomDockReserve,
    bottomDockRect,
    edges: applyEdgeAnimationCap(edges)
  }
}

function computeGroupDrillDownLayout(ctx: InternalLayoutCtx): LayoutResult {
  const { canvasWidth, canvasHeight, padX, usableW, fontSizePx } = ctx
  const edges: EdgeLayout[] = []

  const group =
    ctx.groups.find((g) => g.id === ctx.selectedGroupId) ??
    ctx.groups[0] ?? {
      id: 'grp-uncategorized',
      name: '未分類',
      order: 99,
      isCustom: false
    }

  const members = sortBotsByPriority(ctx.bots.filter((b) => b.groupId === group.id))
  const activeMembers = members.filter((b) => isBotActiveState(b.state))
  const idleMembers = members.filter((b) => !isBotActiveState(b.state))

  const topPad = Math.max(8, Math.round(canvasHeight * 0.02))
  const hubH = Math.min(34, Math.max(28, Math.round(canvasHeight * 0.068)))
  const hubW = Math.min(184, Math.max(126, Math.round(usableW * 0.48)))
  const hubRect: Rect = {
    x: Math.round((canvasWidth - hubW) / 2),
    y: topPad,
    w: hubW,
    h: hubH
  }
  const hubCenterX = hubRect.x + hubRect.w / 2
  const hubBottomY = hubRect.y + hubRect.h

  const activeBots: BotLayoutNode[] = []
  const leafNodes: LeafLayoutNode[] = []
  const idleBots: BotLayoutNode[] = []

  const capacity = getActiveRowCapacity(canvasWidth)
  const activePageCount = Math.max(1, Math.ceil(activeMembers.length / capacity))
  const activePage = Math.max(0, Math.min(ctx.activePage, activePageCount - 1))
  const pageActive = activeMembers.slice(activePage * capacity, activePage * capacity + capacity)
  const activeHiddenCount = Math.max(0, activeMembers.length - pageActive.length)

  const idleCols = getIdleGridColumns(canvasWidth)
  let upperBottomY = hubBottomY

  if (pageActive.length > 0) {
    const hasLeaves = pageActive.some(
      (b) => getVisibleWorkersForBot(b).length > 0 || b.needsYouItems.length > 0
    )
    const gapTop = Math.max(16, Math.min(24, Math.round(canvasHeight * 0.042)))
    const activeY = hubBottomY + gapTop
    const upperBudget = idleMembers.length > 0 ? Math.round(canvasHeight * 0.45) : canvasHeight - activeY - 12
    const leafGap = hasLeaves ? 14 : 0
    const leafH = hasLeaves ? Math.min(46, Math.max(36, Math.round(upperBudget * 0.24))) : 0
    const targetHeroH = canvasWidth >= 420 ? 118 : 108
    const maxAllowedH = hasLeaves ? upperBudget - leafGap - leafH : upperBudget
    const botH = Math.max(92, Math.min(targetHeroH, maxAllowedH))

    const pagerReserve = activePageCount > 1 ? 26 : 0
    const rowUsableW = Math.max(200, usableW - pagerReserve)
    const botGapX = pageActive.length >= 4 && canvasWidth < 400 ? 7 : pageActive.length >= 5 ? 7 : 8
    const maxBotW = Math.min(120, Math.max(74, Math.floor(rowUsableW / Math.max(2, pageActive.length))))
    const botW = Math.min(
      maxBotW,
      Math.floor((rowUsableW - botGapX * Math.max(0, pageActive.length - 1)) / pageActive.length)
    )
    const rowTotalW = pageActive.length * botW + Math.max(0, pageActive.length - 1) * botGapX
    const startX = Math.round(padX + (rowUsableW - rowTotalW) / 2)

    for (let i = 0; i < pageActive.length; i += 1) {
      const bot = pageActive[i]
      const rect: Rect = { x: startX + i * (botW + botGapX), y: activeY, w: botW, h: botH }
      activeBots.push({ bot, rect, compact: botW < 84 })

      const vis = stateToEdgeVisual(bot.state)
      edges.push(
        makeEdge(
          `edge-ghub-bot-${bot.id}`,
          hubCenterX,
          hubBottomY,
          rect.x + rect.w / 2,
          rect.y,
          vis,
          getBotStatePriority(bot.state)
        )
      )

      if (hasLeaves) {
        const leaf = buildPrimaryLeafForBot(bot, rect, rect.y + rect.h + leafGap, leafH)
        if (leaf) {
          leafNodes.push(leaf)
          const leafEdgeVis =
            leaf.kind === 'needs_you' || leaf.state === 'blocked'
              ? { tone: 'amber' as const, direction: 'up' as const, style: 'dashed' as const }
              : leaf.state === 'working'
                ? { tone: 'blue' as const, direction: 'down' as const, style: 'dashed' as const }
                : leaf.state === 'failed'
                  ? { tone: 'error' as const, direction: 'static' as const, style: 'solid' as const }
                  : leaf.state === 'done'
                    ? { tone: 'emerald' as const, direction: 'static' as const, style: 'solid' as const }
                    : { tone: 'waiting' as const, direction: 'static' as const, style: 'dotted' as const }
          edges.push(
            makeEdge(
              `edge-gbot-leaf-${leaf.id}`,
              rect.x + rect.w / 2,
              rect.y + rect.h,
              leaf.rect.x + leaf.rect.w / 2,
              leaf.rect.y,
              leafEdgeVis,
              10 + (leafEdgeVis.tone === 'amber' ? 0 : 1)
            )
          )
          upperBottomY = Math.max(upperBottomY, leaf.rect.y + leaf.rect.h)
        }
      }
      upperBottomY = Math.max(upperBottomY, rect.y + rect.h)
    }
  }

  // Lower section: Idle mini-avatar matrix (strictly fits within canvasHeight with 0 scroll!)
  let idleSectionRect: Rect | null = null
  let idlePage = 0
  let idlePageCount = 1
  let idleHiddenCount = 0
  let standbyCapsuleRect: Rect | null = null

  if (members.length === 0) {
    const capW = Math.min(usableW, 260)
    const capH = 44
    standbyCapsuleRect = {
      x: Math.round((canvasWidth - capW) / 2),
      y: hubBottomY + 36,
      w: capW,
      h: capH
    }
  } else if (idleMembers.length > 0) {
    const busGap = pageActive.length > 0 ? 18 : 24
    const sectionY = upperBottomY + busGap
    const sectionH = Math.max(88, canvasHeight - sectionY - 8)
    const sectionHeaderH = 26
    const innerPad = 8
    const innerW = Math.max(180, usableW - innerPad * 2)
    const innerH = Math.max(54, sectionH - sectionHeaderH - innerPad)

    const cellGapX = 6
    const cellGapY = 6
    const baseCellW = Math.floor((innerW - cellGapX * (idleCols - 1)) / idleCols)
    const minTileH = ctx.idleAvatarSizePx + 22
    const targetCellH = Math.min(76, Math.max(minTileH, Math.round(baseCellW * 0.96)))
    const maxRows = Math.max(1, Math.floor((innerH + cellGapY) / (targetCellH + cellGapY)))
    const pageSize = Math.max(1, maxRows * idleCols)
    idlePageCount = Math.max(1, Math.ceil(idleMembers.length / pageSize))
    idlePage = Math.max(0, Math.min(ctx.idlePage, idlePageCount - 1))
    const visibleIdle = idleMembers.slice(idlePage * pageSize, idlePage * pageSize + pageSize)
    idleHiddenCount = Math.max(0, idleMembers.length - visibleIdle.length)

    // Keep standby mini-portrait aspect ratio balanced; relax width cap to 132px when <= 2 single-row cards so names stay legible
    const effectiveCols =
      visibleIdle.length > 0 && visibleIdle.length < idleCols
        ? Math.max(2, visibleIdle.length)
        : idleCols
    const rowsUsed = Math.max(1, Math.ceil(visibleIdle.length / effectiveCols))
    const maxCellW = rowsUsed === 1 && visibleIdle.length <= 2 ? 132 : 96
    const cellW = Math.min(
      maxCellW,
      Math.floor((innerW - cellGapX * (effectiveCols - 1)) / effectiveCols)
    )
    const preferredCellH =
      rowsUsed === 1
        ? Math.min(86, Math.max(minTileH, Math.round(cellW * 0.9)))
        : targetCellH
    const actualCellH = Math.min(
      preferredCellH,
      Math.floor((innerH - cellGapY * Math.max(0, rowsUsed - 1)) / rowsUsed)
    )
    const gridTotalH = rowsUsed * actualCellH + Math.max(0, rowsUsed - 1) * cellGapY
    const boxH = Math.min(sectionH, sectionHeaderH + gridTotalH + innerPad * 2)

    idleSectionRect = {
      x: padX,
      y: sectionY,
      w: usableW,
      h: boxH
    }

    const rowCols = Math.min(effectiveCols, visibleIdle.length)
    const rowTotalW = rowCols * cellW + Math.max(0, rowCols - 1) * cellGapX
    const startGridX =
      visibleIdle.length > 0 && visibleIdle.length < idleCols
        ? Math.round(padX + (usableW - rowTotalW) / 2)
        : padX + innerPad
    const startGridY = sectionY + sectionHeaderH + Math.round(innerPad * 0.5)

    for (let idx = 0; idx < visibleIdle.length; idx += 1) {
      const col = idx % effectiveCols
      const row = Math.floor(idx / effectiveCols)
      const rect: Rect = {
        x: startGridX + col * (cellW + cellGapX),
        y: startGridY + row * (actualCellH + cellGapY),
        w: cellW,
        h: actualCellH
      }
      idleBots.push({ bot: visibleIdle[idx], rect, compact: cellW < 84 })
    }

    // Edge rule:
    // - If ALL members are idle AND <= idleCols (single clean row), draw thin static Bézier curves directly from Group Hub to each card!
    // - Otherwise, draw ONLY 1 static low-opacity vertical bus line into the idle matrix (zero spiderweb!).
    if (pageActive.length === 0 && visibleIdle.length <= idleCols) {
      for (const ib of idleBots) {
        edges.push(
          makeEdge(
            `edge-ghub-idle-${ib.bot.id}`,
            hubCenterX,
            hubBottomY,
            ib.rect.x + ib.rect.w / 2,
            idleSectionRect.y,
            { tone: 'idle', direction: 'static', style: 'solid' },
            99,
            0.45
          )
        )
      }
    } else {
      // Anchor bus line cleanly from Group Hub bottom straight through center spine to idle matrix (no floating mid-air stub)
      edges.push(
        makeEdge(
          `edge-idle-bus-${group.id}`,
          Math.round(hubCenterX),
          Math.round(hubBottomY),
          Math.round(hubCenterX),
          idleSectionRect.y,
          { tone: 'idle', direction: 'static', style: 'solid' },
          99,
          0.32,
          true
        )
      )
    }
  }

  const msg = getMessages(ctx.locale)
  return {
    canvasWidth,
    canvasHeight,
    topbarHeight: ctx.topbarHeight,
    dockHeight: ctx.dockHeight,
    bannerHeight: ctx.bannerHeight,
    fontSizePx,
    activeAvatarSizePx: ctx.activeAvatarSizePx,
    idleAvatarSizePx: ctx.idleAvatarSizePx,
    lens: 'group',
    hubRect,
    hubLabel: getLocalizedGroupName(group, ctx.locale),
    hubSublabel: msg.hubBotsCount(members.length),
    groupsScrollable: false,
    groupStripContentWidth: usableW,
    groupNodes: [],
    newGroupCardRect: null,
    activeBots,
    activeTotalCount: activeMembers.length,
    activePage,
    activePageCount,
    activeHiddenCount,
    leafNodes,
    idleSectionRect,
    idleCols,
    idleBots,
    idleTotalCount: idleMembers.length,
    idlePage,
    idlePageCount,
    idleHiddenCount,
    standbyCapsuleRect,
    bottomDockReserve: 0,
    bottomDockRect: null,
    edges: applyEdgeAnimationCap(edges)
  }
}
