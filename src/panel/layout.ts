import {
  type BotState,
  type FleetBotNode,
  type FleetGroup,
  type FleetTheme,
  type WorkerRunState,
  getBotStatePriority,
  isBotActiveState
} from '../protocol.ts'
import { type LocaleCode, getLocalizedGroupName, getMessages } from './i18n.ts'
import { type SquadColorSlot, type SquadGraph, buildSquadGraph } from './squad-stage.ts'

export type LensMode = 'overview' | 'group'
export type EdgeTone = 'amber' | 'blue' | 'waiting' | 'emerald' | 'planned' | 'error' | 'idle'
export type EdgeDirection = 'up' | 'down' | 'static'
export type EdgeStyle = 'dashed' | 'dotted' | 'solid'
export type EdgeTier = 'hub-group' | 'group-bot' | 'bot-leaf' | 'idle-bus'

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
  tier?: EdgeTier
  groupId?: string
  botId?: string
  leafId?: string
}

export interface OverviewCollabArc {
  id: string
  leadBotId: string
  leadBotName: string
  helperBotId: string
  helperBotName: string
  colorSlot: SquadColorSlot
  isHelperNeedsYou: boolean
  pendingCount: number
  primaryTopic: string
  singleTargetChatId: string | null
  lane: 0 | 1 | 2
  laneY: number
  x1: number
  y1: number
  x2: number
  y2: number
  span: number
  direction: 1 | -1
  d: string
  midX: number
  midY: number
  orthogonalD: string
  orthogonalMidY: number
  ambient: boolean
}

export interface OverviewOffpageCollabChip {
  id: string
  visibleBotId: string
  leadBotId: string
  peerBotId: string
  peerBotName: string
  direction: 'outbound' | 'inbound'
  colorSlot: SquadColorSlot
  isHelperNeedsYou: boolean
  peerPageNumber: number | null
  offpagePeerCount: number
  compact: boolean
  label: string
  rect: Rect
}

export interface OverviewCollabRailLayout {
  arcs: OverviewCollabArc[]
  overflowArcs: OverviewCollabArc[]
  overflowCount: number
  overflowPillRect: Rect | null
  offpageChips: OverviewOffpageCollabChip[]
  laneCount: number
  corridorHeight: number
  downgradedUltraShort: boolean
  collapsedAllToOverflow: boolean
}

export type StandbyShelfMode = 'hidden' | 'expanded-hero' | 'expanded-waist' | 'collapsed-bar'

export interface StandbyShelfLayout {
  mode: StandbyShelfMode
  idleBots: FleetBotNode[]
  totalIdleCount: number
  reservedHeight: number
  cols: number
  maxVisibleRows: number
  canExpand: boolean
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
  standbyCollapsedOverride?: boolean | null
  squadGraph?: SquadGraph
  locale?: LocaleCode
  theme?: FleetTheme
}

export interface LayoutResult {
  canvasWidth: number
  canvasHeight: number
  topologyContentHeight: number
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
  overflowActiveBots: FleetBotNode[]
  leafNodes: LeafLayoutNode[]
  idleSectionRect: Rect | null
  idleCols: number
  idleBots: BotLayoutNode[]
  idleTotalCount: number
  idlePage: number
  idlePageCount: number
  idleHiddenCount: number
  standbyCapsuleRect: Rect | null
  standbyShelf: StandbyShelfLayout
  bottomDockReserve: number
  bottomDockRect: Rect | null
  collabRail: OverviewCollabRailLayout
  edges: EdgeLayout[]
}

export const COLLAB_ARC_LANE_OFFSETS: readonly [number, number] = [18, 28]
export const COLLAB_ARC_MIN_LEAF_GAPS: readonly [number, number] = [34, 40]
export const COLLAB_ARC_WIDE_BREAKPOINT_PX = 460
export const COLLAB_ARC_ULTRA_SHORT_CANVAS_PX = 340

export function createEmptyCollabRail(): OverviewCollabRailLayout {
  return {
    arcs: [],
    overflowArcs: [],
    overflowCount: 0,
    overflowPillRect: null,
    offpageChips: [],
    laneCount: 0,
    corridorHeight: 0,
    downgradedUltraShort: false,
    collapsedAllToOverflow: false
  }
}

export function computeCollabArcAnchor(
  rect: Rect,
  badgeKind: 'lead' | 'helper' = 'lead'
): { x: number; y: number } {
  const offsetX =
    badgeKind === 'helper' ? 12 : Math.min(20, Math.round(rect.w * 0.22))
  return {
    x: Math.round((rect.x + offsetX) * 10) / 10,
    y: Math.round((rect.y + rect.h + 4) * 10) / 10
  }
}

export function buildCollabBezierPath(
  x1: number,
  y1: number,
  x2: number,
  y2: number,
  laneY: number
): { d: string; midX: number; midY: number } {
  const rx1 = Math.round(x1 * 10) / 10
  const ry1 = Math.round(y1 * 10) / 10
  const rx2 = Math.round(x2 * 10) / 10
  const ry2 = Math.round(y2 * 10) / 10
  const rLaneY = Math.round(laneY * 10) / 10
  const midX = Math.round(((rx1 + rx2) / 2) * 10) / 10
  // Exact cubic Bézier apex at t = 0.5
  const midY = Math.round((0.125 * ry1 + 0.75 * rLaneY + 0.125 * ry2) * 10) / 10
  return {
    d: `M ${rx1} ${ry1} C ${rx1} ${rLaneY}, ${rx2} ${rLaneY}, ${rx2} ${ry2}`,
    midX,
    midY
  }
}

export function buildCollabOrthogonalPath(
  x1: number,
  y1: number,
  x2: number,
  y2: number,
  laneY: number,
  cornerRadius = 4
): { d: string; midX: number; midY: number } {
  const rx1 = Math.round(x1 * 10) / 10
  const ry1 = Math.round(y1 * 10) / 10
  const rx2 = Math.round(x2 * 10) / 10
  const ry2 = Math.round(y2 * 10) / 10
  const rLaneY = Math.round(laneY * 10) / 10
  const dx = rx2 - rx1
  const dir = dx >= 0 ? 1 : -1
  const r =
    Math.round(
      Math.max(
        0,
        Math.min(cornerRadius, Math.abs(dx) / 4, Math.max(0, (rLaneY - Math.max(ry1, ry2)) / 2))
      ) * 10
    ) / 10
  const midX = Math.round(((rx1 + rx2) / 2) * 10) / 10
  if (r <= 0.2) {
    return {
      d: `M ${rx1} ${ry1} L ${rx1} ${rLaneY} L ${rx2} ${rLaneY} L ${rx2} ${ry2}`,
      midX,
      midY: rLaneY
    }
  }
  const yCorner = Math.round((rLaneY - r) * 10) / 10
  const x1Turn = Math.round((rx1 + dir * r) * 10) / 10
  const x2Turn = Math.round((rx2 - dir * r) * 10) / 10
  return {
    d: `M ${rx1} ${ry1} L ${rx1} ${yCorner} Q ${rx1} ${rLaneY} ${x1Turn} ${rLaneY} L ${x2Turn} ${rLaneY} Q ${rx2} ${rLaneY} ${rx2} ${yCorner} L ${rx2} ${ry2}`,
    midX,
    midY: rLaneY
  }
}

function truncateShortPeerName(raw: string, maxChars = 7): string {
  const clean = raw.trim().replace(/\s+/g, ' ')
  const chars = Array.from(clean)
  if (chars.length <= maxChars) return clean
  return `${chars.slice(0, Math.max(1, maxChars - 1)).join('').trimEnd()}…`
}

export const TOPBAR_HEIGHT = 36
export const ORGANIZE_DOCK_HEIGHT = 34
export const AUTO_BANNER_HEIGHT = 32
export const BOTTOM_DOCK_RESERVE_PX = 36
export const BOTTOM_DOCK_HEIGHT = 30
export const YOU_HUB_HEIGHT = 28
export const YOU_HUB_COMPACT_HEIGHT = 26
export const SHORT_VIEWPORT_CANVAS_HEIGHT = 444
export const MIN_FONT_SIZE_PX = 11

export function shouldMergeOffpageChipIntoBadge(
  botWidth: number,
  hasCollabBadge: boolean
): boolean {
  return botWidth < 84 && hasCollabBadge
}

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

interface EdgeMeta {
  tier?: EdgeTier
  groupId?: string
  botId?: string
  leafId?: string
  dOverride?: string
}

function round1(n: number): number {
  return Math.round(n * 10) / 10
}

export function getBusCornerRadius(canvasWidth: number, theme?: FleetTheme): number {
  if (theme === 'terminal') return 2
  return canvasWidth < 420 ? 6 : 10
}

/**
 * Plan A Architectural Rounded Bus Path:
 * - Preserves `endGap` (default 2px) breathing clearance from both source and target card borders.
 * - Straight vertical drops (|dx| < 1.5px) emit a crisp two-point line with zero unnecessary elbows.
 * - Spanned branches drop vertically to shared `busY`, turn with adaptive radius `r = min(maxR, |dx|/2, dy1, dy2)`
 *   so narrow horizontal/vertical clearances never fold back or self-intersect.
 */
export function buildRoundedBusPath(
  x1: number,
  y1: number,
  x2: number,
  y2: number,
  busY: number,
  maxR = 10,
  endGap = 2
): string {
  const rx1 = round1(x1)
  const rx2 = round1(x2)
  const sy = round1(y1 + endGap)
  const ey = round1(y2 - endGap)
  const dx = rx2 - rx1
  const dxAbs = Math.abs(dx)

  if (ey <= sy || dxAbs < 1.5) {
    return `M ${rx1} ${sy} L ${rx2} ${ey}`
  }

  const by = round1(Math.max(sy, Math.min(ey, busY)))
  const dy1 = Math.max(0, by - sy)
  const dy2 = Math.max(0, ey - by)
  const r = round1(Math.max(0, Math.min(maxR, dxAbs / 2, dy1, dy2)))

  if (r <= 0.2) {
    return `M ${rx1} ${sy} L ${rx1} ${by} L ${rx2} ${by} L ${rx2} ${ey}`
  }

  const dir = dx > 0 ? 1 : -1
  const yTurn1 = round1(by - r)
  const xTurn1 = round1(rx1 + dir * r)
  const xTurn2 = round1(rx2 - dir * r)
  const yTurn2 = round1(by + r)
  return `M ${rx1} ${sy} L ${rx1} ${yTurn1} Q ${rx1} ${by} ${xTurn1} ${by} L ${xTurn2} ${by} Q ${rx2} ${by} ${rx2} ${yTurn2} L ${rx2} ${ey}`
}

const SUB_BUS_LANE_DELTAS: readonly number[] = [0, -4, 4]

/**
 * Assigns slight vertical lane offsets for Tier 1->2 hub-to-group branches when >=2 active groups
 * sit on the same side (left or right) of YOU, preventing higher-priority active lines from swallowing
 * inner sibling lines on the shared horizontal bus rail.
 * - Single active group per side and all idle groups remain at delta 0 (shared bus1Y).
 * - 2 active groups on same side: outer gets -3px, inner gets +3px.
 * - 3+ active groups on same side: spread cleanly from outer (-3) to inner (+3).
 */
export function assignHubBusLaneDeltas(
  hubX: number,
  nodes: readonly { groupId: string; cx: number; active: boolean }[]
): Map<string, number> {
  const result = new Map<string, number>()
  const leftActive: Array<{ groupId: string; dist: number }> = []
  const rightActive: Array<{ groupId: string; dist: number }> = []

  for (const n of nodes) {
    result.set(n.groupId, 0)
    if (!n.active) continue
    const dx = n.cx - hubX
    if (Math.abs(dx) < 1.5) continue
    if (dx < 0) leftActive.push({ groupId: n.groupId, dist: Math.abs(dx) })
    else rightActive.push({ groupId: n.groupId, dist: Math.abs(dx) })
  }

  const assignSide = (side: Array<{ groupId: string; dist: number }>) => {
    if (side.length < 2) return
    // Outermost first -> upper lane (-3), innermost -> lower lane (+3)
    side.sort((a, b) => b.dist - a.dist)
    if (side.length === 2) {
      result.set(side[0].groupId, -3)
      result.set(side[1].groupId, 3)
      return
    }
    const span = 6
    for (let i = 0; i < side.length; i += 1) {
      const t = side.length > 1 ? i / (side.length - 1) : 0.5
      result.set(side[i].groupId, round1(-3 + t * span))
    }
  }

  assignSide(leftActive)
  assignSide(rightActive)
  return result
}

/**
 * Assigns vertical lane offsets (0, -4, +4 px) across active groups whose Tier 2->3
 * horizontal bus intervals overlap, preventing colliding horizontal bus rails.
 */
export function assignSubBusLaneDeltas(
  intervals: readonly { groupId: string; minX: number; maxX: number }[]
): Map<string, number> {
  const result = new Map<string, number>()
  const placed: Array<{ minX: number; maxX: number; delta: number }> = []
  for (let i = 0; i < intervals.length; i += 1) {
    const cur = intervals[i]
    const used = new Set<number>()
    for (const prev of placed) {
      if (cur.minX < prev.maxX + 4 && prev.minX < cur.maxX + 4) {
        used.add(prev.delta)
      }
    }
    const chosen =
      SUB_BUS_LANE_DELTAS.find((d) => !used.has(d)) ??
      SUB_BUS_LANE_DELTAS[i % SUB_BUS_LANE_DELTAS.length]
    result.set(cur.groupId, chosen)
    placed.push({ minX: cur.minX, maxX: cur.maxX, delta: chosen })
  }
  return result
}

const EDGE_Z_ORDER_RANK: Record<EdgeTone, number> = {
  idle: 0,
  planned: 1,
  waiting: 2,
  emerald: 3,
  error: 4,
  blue: 5,
  amber: 6
}

/**
 * Z-Order: draw all idle lines first, then static active lines, then active flow lines (blue/amber)
 * on top so active state color cleanly illuminates the shared vertical trunk from YOU.
 */
export function sortEdgesForZOrder(edges: readonly EdgeLayout[]): EdgeLayout[] {
  return edges
    .map((edge, idx) => ({ edge, idx }))
    .sort((a, b) => {
      const rankDiff = EDGE_Z_ORDER_RANK[a.edge.tone] - EDGE_Z_ORDER_RANK[b.edge.tone]
      return rankDiff !== 0 ? rankDiff : a.idx - b.idx
    })
    .map(({ edge }) => edge)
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
  straight = false,
  meta?: EdgeMeta
): EdgeLayout {
  const rx1 = round1(x1)
  const ry1 = round1(y1)
  const rx2 = round1(x2)
  const ry2 = round1(y2)
  const d =
    meta?.dOverride ??
    (straight ? `M ${rx1} ${ry1} L ${rx2} ${ry2}` : cubicVerticalPath(rx1, ry1, rx2, ry2))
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
    ...(opacity !== undefined ? { opacity } : {}),
    ...(meta?.tier !== undefined ? { tier: meta.tier } : {}),
    ...(meta?.groupId !== undefined ? { groupId: meta.groupId } : {}),
    ...(meta?.botId !== undefined ? { botId: meta.botId } : {}),
    ...(meta?.leafId !== undefined ? { leafId: meta.leafId } : {})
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
  const hasSettledCompletions = (input.settledCompletionCount ?? 0) > 0
  const bottomDockReserve =
    hasSettledCompletions && !input.organizeMode ? BOTTOM_DOCK_RESERVE_PX : 0
  const canvasWidth = width
  const canvasHeight = Math.max(
    220,
    totalHeight - topbarHeight - dockHeight - bannerHeight - bottomDockReserve
  )

  const padX = width >= 440 ? 14 : 10
  const usableW = Math.max(240, canvasWidth - padX * 2)
  const fontSizePx = width >= 460 ? 12 : MIN_FONT_SIZE_PX
  const activeAvatarSizePx = getActiveAvatarSizePx(canvasWidth)
  const idleAvatarSizePx = getIdleAvatarSizePx(canvasWidth)
  const locale: LocaleCode = input.locale ?? 'zh-TW'

  const bottomDockRect: Rect | null =
    bottomDockReserve > 0
      ? {
          x: padX,
          y: totalHeight - BOTTOM_DOCK_HEIGHT,
          w: usableW,
          h: BOTTOM_DOCK_HEIGHT
        }
      : null

  if (input.lens === 'group' && input.selectedGroupId) {
    return computeGroupDrillDownLayout({
      ...input,
      totalHeight,
      canvasWidth,
      canvasHeight,
      topbarHeight,
      dockHeight,
      bannerHeight,
      bottomDockReserve,
      bottomDockRect,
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
    totalHeight,
    canvasWidth,
    canvasHeight,
    topbarHeight,
    dockHeight,
    bannerHeight,
    bottomDockReserve,
    bottomDockRect,
    padX,
    usableW,
    fontSizePx,
    activeAvatarSizePx,
    idleAvatarSizePx,
    locale
  })
}

interface InternalLayoutCtx extends LayoutInput {
  totalHeight: number
  canvasWidth: number
  canvasHeight: number
  topbarHeight: number
  dockHeight: number
  bannerHeight: number
  bottomDockReserve: number
  bottomDockRect: Rect | null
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
  // Item 952 Zone 2A: compact 28px YOU root anchor (26px on short viewports < 480px)
  const isShortViewport = canvasHeight < SHORT_VIEWPORT_CANVAS_HEIGHT
  const topPad = isShortViewport ? 4 : Math.max(8, Math.min(12, Math.round(canvasHeight * 0.018)))
  const hubH = isShortViewport ? YOU_HUB_COMPACT_HEIGHT : YOU_HUB_HEIGHT
  const hubW = Math.min(176, Math.max(148, Math.round(usableW * 0.48)))
  const hubRect: Rect = {
    x: Math.round((canvasWidth - hubW) / 2),
    y: topPad,
    w: hubW,
    h: hubH
  }

  const gap1 = isShortViewport
    ? Math.max(14, Math.min(18, Math.round(canvasHeight * 0.04)))
    : Math.max(20, Math.min(30, Math.round(canvasHeight * 0.05)))
  const groupY = hubRect.y + hubRect.h + gap1
  const desiredGroupH = usableW >= 640 ? 54 : usableW >= 420 ? 52 : 48
  const groupH =
    isShortViewport
      ? Math.min(desiredGroupH, Math.max(44, Math.round(canvasHeight * 0.11)))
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

  // Tier 1 -> Tier 2 shared-trunk rounded bus (same-side >=2 active groups get ±3px micro-lanes)
  const hubCenterX = hubRect.x + hubRect.w / 2
  const hubBottomY = hubRect.y + hubRect.h
  const busMaxR = getBusCornerRadius(canvasWidth, ctx.theme)
  const bus1Y = hubBottomY + Math.round(gap1 * 0.46)
  const visibleHubGroupNodes = groupNodes.filter((gn) => {
    const cx = gn.rect.x + gn.rect.w / 2
    return !groupsScrollable || cx <= canvasWidth - padX + 4
  })
  const hubBusLaneDeltas = assignHubBusLaneDeltas(
    hubCenterX,
    visibleHubGroupNodes.map((gn) => ({
      groupId: gn.group.id,
      cx: gn.rect.x + gn.rect.w / 2,
      active: gn.dominantState !== 'idle'
    }))
  )
  const groupNodeById = new Map<string, GroupSummaryNode>()
  for (const gn of groupNodes) {
    groupNodeById.set(gn.group.id, gn)
    const cx = gn.rect.x + gn.rect.w / 2
    if (!groupsScrollable || cx <= canvasWidth - padX + 4) {
      const vis = stateToEdgeVisual(gn.dominantState)
      const laneDelta = hubBusLaneDeltas.get(gn.group.id) ?? 0
      // Clamp groupBusY so dy1 >= 4 and dy2 >= 4 always preserve r >= 4px rounded elbows
      const groupBusY = Math.max(
        hubBottomY + 6,
        Math.min(gn.rect.y - 6, bus1Y + laneDelta)
      )
      edges.push(
        makeEdge(
          `edge-hub-${gn.group.id}`,
          hubCenterX,
          hubBottomY,
          cx,
          gn.rect.y,
          vis,
          20 + getBotStatePriority(gn.dominantState),
          undefined,
          false,
          {
            tier: 'hub-group',
            groupId: gn.group.id,
            dOverride: buildRoundedBusPath(hubCenterX, hubBottomY, cx, gn.rect.y, groupBusY, busMaxR, 2)
          }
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

  const allIdle = sortBotsByPriority(ctx.bots.filter((b) => !isBotActiveState(b.state)))
  const idleCols = getIdleGridColumns(canvasWidth)
  const visibleBotIdSet = new Set<string>(pageBots.map((b) => b.id))

  // Wire-free Overflow Active Strip on tall viewports (>= 640px) when active bots exceed single-row capacity
  const overflowActiveBots: FleetBotNode[] =
    ctx.totalHeight >= 640 && allActive.length > capacity && !ctx.organizeMode
      ? allActive.filter((b) => !visibleBotIdSet.has(b.id))
      : []
  const overflowStripReserve = overflowActiveBots.length > 0 ? 34 : 0

  const gap2 = isShortViewport
    ? Math.max(16, Math.min(22, Math.round(canvasHeight * 0.05)))
    : Math.max(24, Math.min(38, Math.round(canvasHeight * 0.07)))
  const tier3Y = groupY + groupH + gap2

  // Zone 2B: Standby Shelf vertical weight (4 scenarios: 0 active / 1-2 active / 6+ active / short viewport < 460px)
  const showStandbyShelf = !ctx.filterNeedsYouOnly && allIdle.length > 0
  const hasAnyActiveLeaves = pageBots.some(
    (b) => getVisibleWorkersForBot(b).length > 0 || b.needsYouItems.length > 0
  )
  const minActiveTopologyH =
    tier3Y + 84 + (hasAnyActiveLeaves ? 46 : 0) + overflowStripReserve
  const maxExpandableShelfH = canvasHeight - minActiveTopologyH
  const canExpandStandby =
    showStandbyShelf && (pageBots.length === 0 || maxExpandableShelfH >= 88)

  let standbyShelfMode: StandbyShelfMode = 'hidden'
  let standbyShelfReserved = 0
  let standbyShelfMaxRows = 0

  if (showStandbyShelf) {
    if (pageBots.length === 0) {
      standbyShelfMode = 'expanded-hero'
      standbyShelfMaxRows = Math.max(2, Math.ceil(allIdle.length / idleCols))
      standbyShelfReserved = Math.max(120, canvasHeight - (groupY + groupH + 14))
    } else {
      const autoCollapse =
        allActive.length >= 6 || ctx.totalHeight < 460 || canvasHeight < 420
      const explicitExpand = ctx.standbyCollapsedOverride === false
      const wantsCollapsed =
        ctx.standbyCollapsedOverride === true ||
        (ctx.standbyCollapsedOverride == null && autoCollapse)
      if (wantsCollapsed) {
        standbyShelfMode = 'collapsed-bar'
        standbyShelfMaxRows = 0
        standbyShelfReserved = ctx.totalHeight < 430 ? 26 : 28
      } else if (explicitExpand) {
        if (canExpandStandby) {
          standbyShelfMode = 'expanded-waist'
          standbyShelfMaxRows = maxExpandableShelfH >= 196 ? 2 : 1
          standbyShelfReserved = Math.min(
            maxExpandableShelfH,
            standbyShelfMaxRows === 2 ? 210 : 108
          )
        } else {
          standbyShelfMode = 'collapsed-bar'
          standbyShelfMaxRows = 0
          standbyShelfReserved = ctx.totalHeight < 430 ? 26 : 28
        }
      } else {
        const estimatedActiveTopology = tier3Y + 118 + 40 + 50 + overflowStripReserve
        const availForShelf = canvasHeight - estimatedActiveTopology
        if (availForShelf >= 112) {
          standbyShelfMode = 'expanded-waist'
          standbyShelfMaxRows = availForShelf >= 196 ? 2 : 1
          standbyShelfReserved = Math.min(availForShelf, standbyShelfMaxRows === 2 ? 210 : 118)
        } else {
          standbyShelfMode = 'collapsed-bar'
          standbyShelfMaxRows = 0
          standbyShelfReserved = ctx.totalHeight < 430 ? 26 : 28
        }
      }
    }
  }

  // Always reserve shelf space for BOTH expanded-waist and collapsed-bar so .bf-stage { overflow: hidden } never clips the collapsed bar
  const effectiveShelfReserve =
    standbyShelfMode === 'expanded-waist' || standbyShelfMode === 'collapsed-bar'
      ? standbyShelfReserved
      : 0

  const topologyBudgetH = Math.max(
    150,
    canvasHeight - effectiveShelfReserve - overflowStripReserve
  )
  const remainingH = Math.max(84, topologyBudgetH - tier3Y - 6)

  const activeBots: BotLayoutNode[] = []
  const leafNodes: LeafLayoutNode[] = []
  let standbyCapsuleRect: Rect | null = null
  let collabRail: OverviewCollabRailLayout = createEmptyCollabRail()
  let topologyContentHeight = Math.min(canvasHeight, groupY + groupH + 14)

  if (pageBots.length === 0) {
    // Only show empty-filter / 0-bot capsule when Standby Shelf is hidden (never float mid-air over idle bots!)
    if (!showStandbyShelf) {
      const capW = Math.min(usableW, Math.max(220, Math.round(usableW * 0.86)))
      const capH = 44
      standbyCapsuleRect = {
        x: Math.round((canvasWidth - capW) / 2),
        y: Math.min(canvasHeight - capH - 12, tier3Y + Math.round(Math.max(0, remainingH - capH) * 0.25)),
        w: capW,
        h: capH
      }
      topologyContentHeight = Math.min(canvasHeight, standbyCapsuleRect.y + standbyCapsuleRect.h + 12)
    }
  } else {
    // Gather active pending cross-bot collaboration pairs for Under-Card Collab Arc Rail
    interface PendingPairCandidate {
      leadBotId: string
      leadBotName: string
      helperBotId: string
      helperBotName: string
      colorSlot: SquadColorSlot
      isNeedsYouPriority: boolean
      isHelperNeedsYou: boolean
      pendingCount: number
      primaryTopic: string
      singleTargetChatId: string | null
      squadOrderIndex: number
    }

    const activePageByBotId = new Map<string, number>()
    for (let idx = 0; idx < allActive.length; idx += 1) {
      activePageByBotId.set(allActive[idx].id, Math.floor(idx / capacity))
    }

    const samePageCandidates: PendingPairCandidate[] = []
    const offpageByVisibleBot = new Map<
      string,
      Array<{
        candidate: PendingPairCandidate
        direction: 'outbound' | 'inbound'
        peerBotId: string
        peerBotName: string
        peerPageNumber: number | null
      }>
    >()

    const squadGraphForRail = !ctx.organizeMode ? (ctx.squadGraph ?? buildSquadGraph(ctx.bots)) : null
    if (squadGraphForRail) {
      let seqIdx = 0
      for (const squad of squadGraphForRail.squads) {
        for (const sat of squad.satellites) {
          if (!sat.hasPending) continue
          const leadBot = squad.leadBot
          const helperBot = sat.helperBot
          if (leadBot.id === helperBot.id) continue
          const pendingEdges = sat.edges.filter((e) => e.kind === 'pending')
          if (pendingEdges.length === 0) continue

          const isLeadNy =
            leadBot.state === 'needs_you' || leadBot.state === 'running_needs_you'
          const isHelperNy =
            helperBot.state === 'needs_you' || helperBot.state === 'running_needs_you'
          const firstTargetChatId = pendingEdges[0]?.targetChatId?.trim() || null
          const candidate: PendingPairCandidate = {
            leadBotId: leadBot.id,
            leadBotName: leadBot.name,
            helperBotId: helperBot.id,
            helperBotName: helperBot.name,
            colorSlot: squad.colorSlot,
            isNeedsYouPriority: isLeadNy || isHelperNy,
            isHelperNeedsYou: isHelperNy,
            pendingCount: pendingEdges.length,
            primaryTopic: pendingEdges[0]?.topicShort || sat.primaryTopic || '',
            singleTargetChatId: pendingEdges.length === 1 ? firstTargetChatId : null,
            squadOrderIndex: seqIdx++
          }

          const leadVis = visibleBotIdSet.has(leadBot.id)
          const helperVis = visibleBotIdSet.has(helperBot.id)
          if (leadVis && helperVis) {
            samePageCandidates.push(candidate)
          } else if (leadVis && !helperVis) {
            const pIdx = activePageByBotId.get(helperBot.id)
            const list = offpageByVisibleBot.get(leadBot.id) ?? []
            list.push({
              candidate,
              direction: 'outbound',
              peerBotId: helperBot.id,
              peerBotName: helperBot.name,
              peerPageNumber: pIdx !== undefined ? pIdx + 1 : null
            })
            offpageByVisibleBot.set(leadBot.id, list)
          } else if (!leadVis && helperVis) {
            const pIdx = activePageByBotId.get(leadBot.id)
            const list = offpageByVisibleBot.get(helperBot.id) ?? []
            list.push({
              candidate,
              direction: 'inbound',
              peerBotId: leadBot.id,
              peerBotName: leadBot.name,
              peerPageNumber: pIdx !== undefined ? pIdx + 1 : null
            })
            offpageByVisibleBot.set(helperBot.id, list)
          }
        }
      }
    }

    // Priority order: needs_you/running_needs_you pairs first, then buildSquadGraph order
    samePageCandidates.sort((a, b) => {
      const aNy = a.isNeedsYouPriority ? 0 : 1
      const bNy = b.isNeedsYouPriority ? 0 : 1
      if (aNy !== bNy) return aNy - bNy
      return a.squadOrderIndex - b.squadOrderIndex
    })

    const maxConcurrentArcs = canvasWidth >= COLLAB_ARC_WIDE_BREAKPOINT_PX ? 2 : 1
    const desiredLaneCount = Math.min(maxConcurrentArcs, samePageCandidates.length)

    const hasAnyLeaves = pageBots.some(
      (b) => getVisibleWorkersForBot(b).length > 0 || b.needsYouItems.length > 0
    )
    const baseLeafGap = hasAnyLeaves ? Math.max(14, Math.min(24, Math.round(remainingH * 0.1))) : 0
    const baseLeafH = hasAnyLeaves ? Math.min(52, Math.max(38, Math.round(remainingH * 0.24))) : 0
    const targetHeroH = canvasWidth >= 420 ? 122 : pageBots.length <= 3 ? 114 : 110
    const maxLeafBottom = topologyBudgetH - 4
    const maxNoLeafLaneY = topologyBudgetH - 10

    let effectiveLaneCount = 0
    let downgradedUltraShort = false
    let collapsedAllToOverflow = false
    let corridorHeight = 0
    let customSingleLaneOffset: number | null = null

    let botH: number
    let safeLeafY: number
    let safeLeafH: number

    if (desiredLaneCount === 0) {
      // Strictly 0px corridor reserve when no same-page persistent arcs
      const maxAllowedBotH = hasAnyLeaves ? remainingH - baseLeafGap - baseLeafH - 8 : remainingH - 12
      const minHeroH = ctx.bottomDockReserve > 0 ? 84 : 96
      botH = Math.max(minHeroH, Math.min(targetHeroH, maxAllowedBotH))

      let leafGap = baseLeafGap
      safeLeafH = baseLeafH
      // If off-page chips exist alongside leaves, ensure >= 28px air (wide) / >= 22px (narrow) when space allows
      const minOffpageLeafGap = canvasWidth >= 400 ? 30 : 22
      if (hasAnyLeaves && offpageByVisibleBot.size > 0 && leafGap < minOffpageLeafGap) {
        const extra = minOffpageLeafGap - leafGap
        const availForExtra = Math.max(0, maxLeafBottom - (tier3Y + botH + leafGap + safeLeafH))
        const botCanShrink = Math.max(0, botH - 84)
        if (availForExtra + botCanShrink >= extra) {
          const takeFromBot = Math.max(0, extra - availForExtra)
          botH -= takeFromBot
          leafGap = minOffpageLeafGap
        }
      }
      safeLeafY = tier3Y + botH + leafGap
      if (hasAnyLeaves && safeLeafY + safeLeafH > maxLeafBottom) {
        const overflow = safeLeafY + safeLeafH - maxLeafBottom
        const shrinkGap = Math.min(overflow, Math.max(0, leafGap - 8))
        safeLeafY -= shrinkGap
        let stillOver = safeLeafY + safeLeafH - maxLeafBottom
        if (stillOver > 0) {
          const shrinkLeaf = Math.min(stillOver, Math.max(0, safeLeafH - 34))
          safeLeafH -= shrinkLeaf
          stillOver = safeLeafY + safeLeafH - maxLeafBottom
        }
        if (stillOver > 0) {
          const shrinkBot = Math.min(stillOver, Math.max(0, botH - 76))
          botH -= shrinkBot
          safeLeafY -= shrinkBot
        }
      }
    } else if (hasAnyLeaves) {
      const availH = maxLeafBottom - tier3Y
      const minHeroH = 84
      const minLeafH = 34
      let chosenGap = baseLeafGap
      let resolved = false

      // On ultra-short canvases (< 340px) with leaves + Zone 3 dock, keep hero cards & 2-line leaves legible:
      // < 300px folds ambient arcs into +N pill; 300..339px caps concurrent lanes to 1.
      const ultraCrampedCollapse = Boolean(ctx.bottomDockRect && canvasHeight < 300)
      const laneCapForHeight = ultraCrampedCollapse
        ? 0
        : canvasHeight < COLLAB_ARC_ULTRA_SHORT_CANVAS_PX
          ? Math.min(desiredLaneCount, 1)
          : desiredLaneCount

      // Try laneCapForHeight down to 1 with standard minLeafGap (34 / 40)
      for (let lanes = laneCapForHeight; lanes >= 1; lanes -= 1) {
        const reqGap = COLLAB_ARC_MIN_LEAF_GAPS[lanes - 1]
        if (availH >= minHeroH + reqGap + minLeafH) {
          effectiveLaneCount = lanes
          if (lanes < desiredLaneCount && canvasHeight < COLLAB_ARC_ULTRA_SHORT_CANVAS_PX) {
            downgradedUltraShort = true
          }
          chosenGap = Math.max(baseLeafGap, reqGap)
          corridorHeight = chosenGap
          resolved = true
          break
        }
      }

      if (resolved) {
        // Prefer shrinking botH within [84..targetHeroH] first, then leafH within [34..baseLeafH], never overflowing Zone 2A
        safeLeafH = baseLeafH
        const maxBotForTargetLeaf = availH - chosenGap - safeLeafH
        if (maxBotForTargetLeaf >= minHeroH) {
          botH = Math.min(targetHeroH, maxBotForTargetLeaf)
        } else {
          botH = minHeroH
          safeLeafH = Math.max(minLeafH, Math.min(baseLeafH, availH - chosenGap - botH))
        }
        safeLeafY = tier3Y + botH + chosenGap
      } else {
        // Ultra-short viewport guardrail (canvasHeight < 340 and botH=84, leafH=34 still tight)
        const spareGap = availH - minHeroH - minLeafH
        if (!ultraCrampedCollapse && spareGap >= 20) {
          effectiveLaneCount = 1
          downgradedUltraShort = true
          chosenGap = spareGap
          corridorHeight = spareGap
          customSingleLaneOffset = Math.min(18, Math.max(12, spareGap - 6))
          botH = minHeroH
          safeLeafH = minLeafH
          safeLeafY = tier3Y + botH + chosenGap
        } else if (!ultraCrampedCollapse && spareGap >= 18) {
          effectiveLaneCount = 1
          downgradedUltraShort = true
          chosenGap = spareGap
          corridorHeight = spareGap
          customSingleLaneOffset = 12
          botH = minHeroH
          safeLeafH = minLeafH
          safeLeafY = tier3Y + botH + chosenGap
        } else {
          // < 18px gap: do NOT force-draw arcs; fold all into +N collab overflow pill
          effectiveLaneCount = 0
          downgradedUltraShort = true
          collapsedAllToOverflow = true
          corridorHeight = 0
          const maxAllowedBotH = remainingH - baseLeafGap - baseLeafH - 8
          botH = Math.max(minHeroH, Math.min(targetHeroH, maxAllowedBotH))
          safeLeafY = tier3Y + botH + baseLeafGap
          safeLeafH = baseLeafH
          if (safeLeafY + safeLeafH > maxLeafBottom) {
            const overflow = safeLeafY + safeLeafH - maxLeafBottom
            const shrinkGap = Math.min(overflow, Math.max(0, baseLeafGap - 8))
            safeLeafY -= shrinkGap
            const stillOver = safeLeafY + safeLeafH - maxLeafBottom
            if (stillOver > 0) {
              safeLeafH = Math.max(minLeafH, safeLeafH - stillOver)
            }
          }
        }
      }
    } else {
      // No Tier 4 Leaves: force laneY <= maxNoLeafLaneY
      const minHeroH = 84
      const defaultBotH = Math.max(
        ctx.bottomDockReserve > 0 ? 84 : 96,
        Math.min(targetHeroH, remainingH - 12)
      )
      botH = defaultBotH
      safeLeafY = tier3Y + botH
      safeLeafH = 0

      let resolved = false
      for (let lanes = desiredLaneCount; lanes >= 1; lanes -= 1) {
        const reqLaneDepth = COLLAB_ARC_LANE_OFFSETS[lanes - 1]
        const maxBotForLanes = maxNoLeafLaneY - tier3Y - reqLaneDepth
        if (maxBotForLanes >= minHeroH) {
          effectiveLaneCount = lanes
          botH = Math.max(minHeroH, Math.min(defaultBotH, maxBotForLanes))
          corridorHeight = reqLaneDepth + 8
          if (lanes < desiredLaneCount && canvasHeight < COLLAB_ARC_ULTRA_SHORT_CANVAS_PX) {
            downgradedUltraShort = true
          }
          resolved = true
          break
        }
      }

      if (!resolved) {
        const spareBelowMinHero = maxNoLeafLaneY - (tier3Y + minHeroH)
        if (spareBelowMinHero >= 12) {
          effectiveLaneCount = 1
          downgradedUltraShort = true
          botH = minHeroH
          customSingleLaneOffset = Math.min(18, spareBelowMinHero)
          corridorHeight = customSingleLaneOffset + 6
        } else {
          effectiveLaneCount = 0
          downgradedUltraShort = true
          collapsedAllToOverflow = true
          botH = Math.max(minHeroH, Math.min(defaultBotH, maxNoLeafLaneY - tier3Y))
          corridorHeight = 0
        }
      }
    }

    // Reserve compact right slot ONLY when paged without Overflow Active Strip (frees +26px horizontal card width on tall viewports!)
    const pagerReserve = activePageCount > 1 && overflowActiveBots.length === 0 ? 26 : 0
    const rowUsableW = Math.max(200, usableW - pagerReserve)
    const botGapX = pageBots.length >= 4 && canvasWidth < 400 ? 7 : pageBots.length >= 5 ? 7 : 8
    const equalSlotW = Math.floor(
      (rowUsableW - botGapX * Math.max(0, pageBots.length - 1)) / Math.max(1, pageBots.length)
    )
    const maxBotW =
      pageBots.length <= 2
        ? Math.min(168, Math.max(144, equalSlotW))
        : Math.min(126, Math.max(76, Math.floor(rowUsableW / Math.max(2, pageBots.length))))
    const botW = Math.min(maxBotW, equalSlotW)
    const rowTotalW = pageBots.length * botW + Math.max(0, pageBots.length - 1) * botGapX
    const botStartX = Math.round(padX + (rowUsableW - rowTotalW) / 2)

    const botNodeById = new Map<string, BotLayoutNode>()
    for (let i = 0; i < pageBots.length; i += 1) {
      const bot = pageBots[i]
      const rect: Rect = {
        x: botStartX + i * (botW + botGapX),
        y: tier3Y,
        w: botW,
        h: botH
      }
      const botNode: BotLayoutNode = { bot, rect, compact: botW < 84 }
      activeBots.push(botNode)
      botNodeById.set(bot.id, botNode)
    }

    // Tier 2 -> Tier 3 adaptive sub-bus with multi-active-group laneDelta (0, -4, +4)
    const subBusIntervalsByGroup = new Map<string, { groupId: string; minX: number; maxX: number }>()
    for (const botNode of activeBots) {
      const { bot, rect } = botNode
      const parentGroup = groupNodeById.get(bot.groupId)
      const srcX = parentGroup
        ? Math.min(canvasWidth - padX - 8, Math.max(padX + 8, parentGroup.rect.x + parentGroup.rect.w / 2))
        : hubCenterX
      const dstX = rect.x + rect.w / 2
      const prev = subBusIntervalsByGroup.get(bot.groupId)
      if (prev) {
        prev.minX = Math.min(prev.minX, srcX, dstX)
        prev.maxX = Math.max(prev.maxX, srcX, dstX)
      } else {
        subBusIntervalsByGroup.set(bot.groupId, {
          groupId: bot.groupId,
          minX: Math.min(srcX, dstX),
          maxX: Math.max(srcX, dstX)
        })
      }
    }
    const subBusLaneDeltas = assignSubBusLaneDeltas(Array.from(subBusIntervalsByGroup.values()))
    const subBusBaseY = groupY + groupH + Math.round(gap2 * 0.48)
    const subBusMaxR =
      ctx.theme === 'terminal'
        ? 2
        : canvasWidth < 420
          ? 6
          : Math.min(10, Math.max(8, Math.round(gap2 * 0.28)))

    for (const botNode of activeBots) {
      const { bot, rect } = botNode
      const parentGroup = groupNodeById.get(bot.groupId)
      const srcX = parentGroup
        ? Math.min(canvasWidth - padX - 8, Math.max(padX + 8, parentGroup.rect.x + parentGroup.rect.w / 2))
        : hubCenterX
      const srcY = parentGroup ? parentGroup.rect.y + parentGroup.rect.h : groupY + groupH
      const laneDelta = subBusLaneDeltas.get(bot.groupId) ?? 0
      const bus2Y = Math.max(srcY + 6, Math.min(rect.y - 6, subBusBaseY + laneDelta))
      const vis = stateToEdgeVisual(bot.state)
      edges.push(
        makeEdge(
          `edge-grp-bot-${bot.id}`,
          srcX,
          srcY,
          rect.x + rect.w / 2,
          rect.y,
          vis,
          getBotStatePriority(bot.state),
          undefined,
          false,
          {
            tier: 'group-bot',
            groupId: bot.groupId,
            botId: bot.id,
            dOverride: buildRoundedBusPath(srcX, srcY, rect.x + rect.w / 2, rect.y, bus2Y, subBusMaxR, 2)
          }
        )
      )

      // Tier 4 leaf chip + minimal straight anchor stem (2px breathing clearance top & bottom)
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
          const stemX = rect.x + rect.w / 2
          edges.push(
            makeEdge(
              `edge-bot-leaf-${leaf.id}`,
              stemX,
              rect.y + rect.h,
              leaf.rect.x + leaf.rect.w / 2,
              leaf.rect.y,
              leafEdgeVis,
              10 + (leafEdgeVis.tone === 'amber' ? 0 : 1),
              undefined,
              true,
              {
                tier: 'bot-leaf',
                groupId: bot.groupId,
                botId: bot.id,
                leafId: leaf.id,
                dOverride: buildRoundedBusPath(
                  stemX,
                  rect.y + rect.h,
                  leaf.rect.x + leaf.rect.w / 2,
                  leaf.rect.y,
                  (rect.y + rect.h + leaf.rect.y) / 2,
                  0,
                  2
                )
              }
            )
          )
        }
      }
    }

    // Build Under-Card Collab Arc Rail paths, overflow pill, and off-page dock chips
    const tier3Bottom = tier3Y + botH
    const selectedCandidates = samePageCandidates.slice(0, effectiveLaneCount)
    const overflowCandidates = samePageCandidates.slice(effectiveLaneCount)

    const getBadgeKindForBot = (botId: string): 'lead' | 'helper' => {
      const ind = squadGraphForRail?.overviewIndicatorsByBotId.get(botId)
      return ind && ind.activeHelpers.length > 0 ? 'lead' : 'helper'
    }

    // Inner-short, outer-long lane assignment (shortest horizontal span -> Lane 0)
    const measuredSelected = selectedCandidates.map((cand) => {
      const leadNode = botNodeById.get(cand.leadBotId)!
      const helperNode = botNodeById.get(cand.helperBotId)!
      const p1 = computeCollabArcAnchor(leadNode.rect, getBadgeKindForBot(cand.leadBotId))
      const p2 = computeCollabArcAnchor(helperNode.rect, getBadgeKindForBot(cand.helperBotId))
      return {
        cand,
        leadRect: leadNode.rect,
        helperRect: helperNode.rect,
        x1: p1.x,
        y1: p1.y,
        x2: p2.x,
        y2: p2.y,
        span: Math.abs(p2.x - p1.x),
        minX: Math.min(p1.x, p2.x)
      }
    })
    measuredSelected.sort((a, b) => {
      if (a.span !== b.span) return a.span - b.span
      if (a.minX !== b.minX) return a.minX - b.minX
      return a.cand.squadOrderIndex - b.cand.squadOrderIndex
    })

    // Fan out multiple arcs sharing the same card anchor (±4px ordered by peer X) so vertical drops never collide
    const fanAttachmentsByBot = new Map<
      string,
      Array<{ itemIdx: number; end: 'lead' | 'helper'; peerX: number }>
    >()
    measuredSelected.forEach((item, idx) => {
      const leadList = fanAttachmentsByBot.get(item.cand.leadBotId) ?? []
      leadList.push({ itemIdx: idx, end: 'lead', peerX: item.x2 })
      fanAttachmentsByBot.set(item.cand.leadBotId, leadList)

      const helperList = fanAttachmentsByBot.get(item.cand.helperBotId) ?? []
      helperList.push({ itemIdx: idx, end: 'helper', peerX: item.x1 })
      fanAttachmentsByBot.set(item.cand.helperBotId, helperList)
    })
    for (const [botId, attachments] of fanAttachmentsByBot) {
      if (attachments.length <= 1) continue
      const botRect = botNodeById.get(botId)?.rect
      if (!botRect) continue
      attachments.sort((a, b) => a.peerX - b.peerX || a.itemIdx - b.itemIdx)
      const mid = (attachments.length - 1) / 2
      const minXBound = botRect.x + 8
      const maxXBound = botRect.x + Math.max(24, Math.floor(botRect.w / 2) - 10)
      attachments.forEach((att, slotIdx) => {
        const delta = Math.round((slotIdx - mid) * 4 * 10) / 10
        const targetItem = measuredSelected[att.itemIdx]
        if (att.end === 'lead') {
          targetItem.x1 = Math.round(
            Math.max(minXBound, Math.min(maxXBound, targetItem.x1 + delta)) * 10
          ) / 10
        } else {
          targetItem.x2 = Math.round(
            Math.max(minXBound, Math.min(maxXBound, targetItem.x2 + delta)) * 10
          ) / 10
        }
      })
    }

    const ambientArcs: OverviewCollabArc[] = measuredSelected.map((item, idx) => {
      const lane = Math.min(1, idx) as 0 | 1
      const rawOffset =
        lane === 0 && customSingleLaneOffset !== null
          ? customSingleLaneOffset
          : COLLAB_ARC_LANE_OFFSETS[lane]
      const rawLaneY = tier3Bottom + rawOffset
      const clampedLaneY = hasAnyLeaves
        ? Math.min(rawLaneY, safeLeafY - 6)
        : Math.min(rawLaneY, maxNoLeafLaneY)
      const bez = buildCollabBezierPath(item.x1, item.y1, item.x2, item.y2, clampedLaneY)
      const ortho = buildCollabOrthogonalPath(item.x1, item.y1, item.x2, item.y2, clampedLaneY)
      return {
        id: `collab-arc-${item.cand.leadBotId}-${item.cand.helperBotId}`,
        leadBotId: item.cand.leadBotId,
        leadBotName: item.cand.leadBotName,
        helperBotId: item.cand.helperBotId,
        helperBotName: item.cand.helperBotName,
        colorSlot: item.cand.colorSlot,
        isHelperNeedsYou: item.cand.isHelperNeedsYou,
        pendingCount: item.cand.pendingCount,
        primaryTopic: item.cand.primaryTopic,
        singleTargetChatId: item.cand.singleTargetChatId,
        lane,
        laneY: clampedLaneY,
        x1: item.x1,
        y1: item.y1,
        x2: item.x2,
        y2: item.y2,
        span: Math.round(Math.abs(item.x2 - item.x1) * 10) / 10,
        direction: item.x2 >= item.x1 ? 1 : -1,
        d: bez.d,
        midX: bez.midX,
        midY: bez.midY,
        orthogonalD: ortho.d,
        orthogonalMidY: ortho.midY,
        ambient: true
      }
    })

    // Precompute geometry for overflowed same-page arcs so badge hover can reveal them cleanly in Spotlight
    const overflowArcs: OverviewCollabArc[] = overflowCandidates.map((cand) => {
      const leadNode = botNodeById.get(cand.leadBotId)!
      const helperNode = botNodeById.get(cand.helperBotId)!
      const p1 = computeCollabArcAnchor(leadNode.rect, getBadgeKindForBot(cand.leadBotId))
      const p2 = computeCollabArcAnchor(helperNode.rect, getBadgeKindForBot(cand.helperBotId))
      const rawLaneY = tier3Bottom + (customSingleLaneOffset ?? COLLAB_ARC_LANE_OFFSETS[0])
      const clampedLaneY = hasAnyLeaves
        ? Math.min(rawLaneY, safeLeafY - 6)
        : Math.min(rawLaneY, maxNoLeafLaneY)
      const bez = buildCollabBezierPath(p1.x, p1.y, p2.x, p2.y, clampedLaneY)
      const ortho = buildCollabOrthogonalPath(p1.x, p1.y, p2.x, p2.y, clampedLaneY)
      return {
        id: `collab-arc-ov-${cand.leadBotId}-${cand.helperBotId}`,
        leadBotId: cand.leadBotId,
        leadBotName: cand.leadBotName,
        helperBotId: cand.helperBotId,
        helperBotName: cand.helperBotName,
        colorSlot: cand.colorSlot,
        isHelperNeedsYou: cand.isHelperNeedsYou,
        pendingCount: cand.pendingCount,
        primaryTopic: cand.primaryTopic,
        singleTargetChatId: cand.singleTargetChatId,
        lane: 0,
        laneY: clampedLaneY,
        x1: p1.x,
        y1: p1.y,
        x2: p2.x,
        y2: p2.y,
        span: Math.round(Math.abs(p2.x - p1.x) * 10) / 10,
        direction: p2.x >= p1.x ? 1 : -1,
        d: bez.d,
        midX: bez.midX,
        midY: bez.midY,
        orthogonalD: ortho.d,
        orthogonalMidY: ortho.midY,
        ambient: false
      }
    })

    // Overflow "+N collab" capsule rect at right end of bottom rail
    const overflowCount = overflowCandidates.length
    let overflowPillRect: Rect | null = null
    if (overflowCount > 0 && activeBots.length > 0) {
      const lastBotRect = activeBots[activeBots.length - 1].rect
      const pillW = canvasWidth < 380 ? 58 : 66
      const pillH = 18
      const pillX = Math.max(padX, Math.min(canvasWidth - padX - pillW, lastBotRect.x + lastBotRect.w - pillW))
      const maxPillBottom = hasAnyLeaves
        ? safeLeafY - 2
        : maxNoLeafLaneY
      const deepestArcY =
        ambientArcs.length > 0 ? Math.max(...ambientArcs.map((a) => a.laneY)) : tier3Bottom + 16
      const desiredY =
        ambientArcs.length > 0
          ? tier3Bottom + Math.max(3, Math.round((deepestArcY - tier3Bottom - pillH) / 2))
          : tier3Bottom + 2
      const pillY = Math.max(tier3Bottom + 2, Math.min(desiredY, maxPillBottom - pillH))
      overflowPillRect = {
        x: Math.round(pillX),
        y: Math.round(pillY),
        w: pillW,
        h: pillH
      }
    }

    // Off-page Dock Chips (NEVER draw broken stub lines toward canvas edges! Deduplicate cards already anchored by an ambient arc)
    const botsWithAmbientArc = new Set<string>()
    for (const arc of ambientArcs) {
      botsWithAmbientArc.add(arc.leadBotId)
      botsWithAmbientArc.add(arc.helperBotId)
    }
    const offpageChips: OverviewOffpageCollabChip[] = []
    for (const botNode of activeBots) {
      const entries = offpageByVisibleBot.get(botNode.bot.id)
      if (!entries || entries.length === 0) continue
      // Item 952 A2: deduplicate left/right dual-capsule pinching on cards already participating in an ambient arc
      if (botsWithAmbientArc.has(botNode.bot.id)) continue
      entries.sort((a, b) => {
        const aNy = a.candidate.isNeedsYouPriority ? 0 : 1
        const bNy = b.candidate.isNeedsYouPriority ? 0 : 1
        if (aNy !== bNy) return aNy - bNy
        return a.candidate.squadOrderIndex - b.candidate.squadOrderIndex
      })
      const primary = entries[0]
      const arrow = primary.direction === 'outbound' ? '→' : '←'
      let useCompactChip = botNode.compact || canvasWidth < 400
      const formatCompactLabel = () =>
        entries.length > 1
          ? `${arrow} ${entries.length}`
          : primary.peerPageNumber !== null
            ? `${arrow} P${primary.peerPageNumber}`
            : `${arrow} 1`
      let label = useCompactChip
        ? formatCompactLabel()
        : `${arrow} ${truncateShortPeerName(primary.peerBotName, 7)}`
      const chipH = 16
      let chipW = useCompactChip
        ? Math.min(Math.floor(botNode.rect.w * 0.48), 44)
        : Math.min(botNode.rect.w + 4, 108)
      const maxChipBottom = hasAnyLeaves
        ? safeLeafY - 3
        : maxNoLeafLaneY
      let chipX: number
      let chipY: number
      if (useCompactChip) {
        // Right-align compact chip under right half of card: clears left .bf-collab-badge & center vertical stem.
        // When the card ALSO participates in a same-page ambient arc, dock symmetrically on the card bottom edge
        // (tier3Bottom - 7px, matching bottom-left .bf-collab-badge) so tier3Bottom + 10..30px corridor stays 100% clear!
        chipX = Math.max(
          padX,
          Math.min(canvasWidth - padX - chipW, botNode.rect.x + botNode.rect.w - chipW - 2)
        )
        chipY = botsWithAmbientArc.has(botNode.bot.id)
          ? tier3Bottom - 7
          : Math.max(tier3Bottom + 2, Math.min(tier3Bottom + 3, maxChipBottom - chipH))
      } else {
        // Wide card: sit cleanly below .bf-collab-badge bottom (+10px) so portrait/badge are 0px occluded
        const anchor = computeCollabArcAnchor(botNode.rect, getBadgeKindForBot(botNode.bot.id))
        const rawX = botsWithAmbientArc.has(botNode.bot.id)
          ? Math.max(botNode.rect.x + 2, Math.round(anchor.x + 8))
          : botNode.rect.x + 2
        chipX = Math.max(padX, Math.min(canvasWidth - padX - chipW, rawX))
        chipY = Math.max(tier3Bottom + 4, Math.min(tier3Bottom + 11, maxChipBottom - chipH))
      }

      // Guard against collision with rightmost "+N collab" overflowPillRect (same z-index: 6)
      let chipRect: Rect = {
        x: Math.round(chipX),
        y: Math.round(chipY),
        w: Math.round(chipW),
        h: chipH
      }
      if (overflowPillRect && rectsOverlap(chipRect, overflowPillRect)) {
        const maxPillBottom = hasAnyLeaves
          ? safeLeafY - 2
          : maxNoLeafLaneY
        if (!useCompactChip) {
          // Wide card: try clamping width cleanly to the left of overflowPillRect first
          const availLeftW = overflowPillRect.x - chipRect.x - 4
          if (availLeftW >= 44) {
            chipW = Math.min(chipW, availLeftW)
            chipRect = { ...chipRect, w: Math.round(chipW) }
          } else {
            // Degrade to compact dock chip symmetrically on card bottom edge
            useCompactChip = true
            label = formatCompactLabel()
            chipW = Math.min(Math.floor(botNode.rect.w * 0.48), 44)
            chipX = Math.max(
              padX,
              Math.min(canvasWidth - padX - chipW, botNode.rect.x + botNode.rect.w - chipW - 2)
            )
            chipY = tier3Bottom - 7
            chipRect = { x: Math.round(chipX), y: Math.round(chipY), w: Math.round(chipW), h: chipH }
          }
        } else {
          // Narrow card: dock symmetrically on card bottom edge (tier3Bottom - 7) to yield the rail corridor
          chipY = tier3Bottom - 7
          chipRect = { ...chipRect, y: Math.round(chipY) }
        }

        // If docked bottom-edge chip still vertically touches overflowPillRect, nudge overflowPillRect down
        // when corridor space allows, otherwise lift chipY cleanly above overflowPillRect.
        if (rectsOverlap(chipRect, overflowPillRect)) {
          const pushedPillY = chipRect.y + chipRect.h + 2
          if (pushedPillY + overflowPillRect.h <= maxPillBottom) {
            overflowPillRect = { ...overflowPillRect, y: Math.round(pushedPillY) }
          } else {
            chipRect = { ...chipRect, y: Math.round(overflowPillRect.y - chipH - 2) }
          }
        }
      }

      offpageChips.push({
        id: `collab-offpage-${botNode.bot.id}-${primary.peerBotId}`,
        visibleBotId: botNode.bot.id,
        leadBotId: primary.candidate.leadBotId,
        peerBotId: primary.peerBotId,
        peerBotName: primary.peerBotName,
        direction: primary.direction,
        colorSlot: primary.candidate.colorSlot,
        isHelperNeedsYou: primary.candidate.isHelperNeedsYou,
        peerPageNumber: primary.peerPageNumber,
        offpagePeerCount: entries.length,
        compact: useCompactChip,
        label,
        rect: chipRect
      })
    }

    collabRail = {
      arcs: ambientArcs,
      overflowArcs,
      overflowCount,
      overflowPillRect,
      offpageChips,
      laneCount: effectiveLaneCount,
      corridorHeight,
      downgradedUltraShort,
      collapsedAllToOverflow
    }

    const deepestLeafBottom =
      leafNodes.length > 0 ? Math.max(...leafNodes.map((l) => l.rect.y + l.rect.h)) : 0
    const deepestArcBottom =
      ambientArcs.length > 0 ? Math.max(...ambientArcs.map((a) => a.laneY + 8)) : 0
    const deepestChipBottom =
      offpageChips.length > 0 ? Math.max(...offpageChips.map((c) => c.rect.y + c.rect.h + 2)) : 0
    const deepestPillBottom = overflowPillRect ? overflowPillRect.y + overflowPillRect.h + 2 : 0
    topologyContentHeight = Math.min(
      topologyBudgetH,
      Math.max(
        tier3Bottom + 8,
        deepestLeafBottom + 6,
        deepestArcBottom,
        deepestChipBottom,
        deepestPillBottom
      )
    )
  }

  const msg = getMessages(ctx.locale)
  return {
    canvasWidth,
    canvasHeight,
    topologyContentHeight,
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
    overflowActiveBots,
    leafNodes,
    idleSectionRect: null,
    idleCols,
    idleBots: [],
    idleTotalCount: 0,
    idlePage: 0,
    idlePageCount: 1,
    idleHiddenCount: 0,
    standbyCapsuleRect,
    standbyShelf: {
      mode: standbyShelfMode,
      idleBots: showStandbyShelf ? allIdle : [],
      totalIdleCount: showStandbyShelf ? allIdle.length : 0,
      reservedHeight: standbyShelfReserved,
      cols: idleCols,
      maxVisibleRows: standbyShelfMaxRows,
      canExpand: canExpandStandby
    },
    bottomDockReserve: ctx.bottomDockReserve,
    bottomDockRect: ctx.bottomDockRect,
    collabRail,
    edges: applyEdgeAnimationCap(sortEdgesForZOrder(edges))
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

    const busMaxR = getBusCornerRadius(canvasWidth, ctx.theme)
    const drillBusY = hubBottomY + Math.round(gapTop * 0.46)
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
          getBotStatePriority(bot.state),
          undefined,
          false,
          {
            tier: 'group-bot',
            groupId: group.id,
            botId: bot.id,
            dOverride: buildRoundedBusPath(
              hubCenterX,
              hubBottomY,
              rect.x + rect.w / 2,
              rect.y,
              drillBusY,
              busMaxR,
              2
            )
          }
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
          const stemX = rect.x + rect.w / 2
          edges.push(
            makeEdge(
              `edge-gbot-leaf-${leaf.id}`,
              stemX,
              rect.y + rect.h,
              leaf.rect.x + leaf.rect.w / 2,
              leaf.rect.y,
              leafEdgeVis,
              10 + (leafEdgeVis.tone === 'amber' ? 0 : 1),
              undefined,
              true,
              {
                tier: 'bot-leaf',
                groupId: group.id,
                botId: bot.id,
                leafId: leaf.id,
                dOverride: buildRoundedBusPath(
                  stemX,
                  rect.y + rect.h,
                  leaf.rect.x + leaf.rect.w / 2,
                  leaf.rect.y,
                  (rect.y + rect.h + leaf.rect.y) / 2,
                  0,
                  2
                )
              }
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
    // - If ALL members are idle AND <= idleCols (single clean row), draw thin static rounded bus paths from Group Hub to each card!
    // - Otherwise, draw ONLY 1 static low-opacity vertical bus line into the idle matrix (zero spiderweb!).
    const idleBusMaxR = getBusCornerRadius(canvasWidth, ctx.theme)
    if (pageActive.length === 0 && visibleIdle.length <= idleCols) {
      const idleBusY = hubBottomY + Math.round(busGap * 0.46)
      for (const ib of idleBots) {
        const cx = ib.rect.x + ib.rect.w / 2
        edges.push(
          makeEdge(
            `edge-ghub-idle-${ib.bot.id}`,
            hubCenterX,
            hubBottomY,
            cx,
            idleSectionRect.y,
            { tone: 'idle', direction: 'static', style: 'solid' },
            99,
            0.45,
            false,
            {
              tier: 'hub-group',
              groupId: group.id,
              botId: ib.bot.id,
              dOverride: buildRoundedBusPath(
                hubCenterX,
                hubBottomY,
                cx,
                idleSectionRect.y,
                idleBusY,
                idleBusMaxR,
                2
              )
            }
          )
        )
      }
    } else {
      // Anchor bus line cleanly from Group Hub bottom straight through center spine to idle matrix (no floating mid-air stub)
      const cx = Math.round(hubCenterX)
      const sy = Math.round(hubBottomY)
      edges.push(
        makeEdge(
          `edge-idle-bus-${group.id}`,
          cx,
          sy,
          cx,
          idleSectionRect.y,
          { tone: 'idle', direction: 'static', style: 'solid' },
          99,
          0.32,
          true,
          {
            tier: 'idle-bus',
            groupId: group.id,
            dOverride: buildRoundedBusPath(cx, sy, cx, idleSectionRect.y, (sy + idleSectionRect.y) / 2, 0, 2)
          }
        )
      )
    }
  }

  const msg = getMessages(ctx.locale)
  return {
    canvasWidth,
    canvasHeight,
    topologyContentHeight: canvasHeight,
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
    overflowActiveBots: [],
    leafNodes,
    idleSectionRect,
    idleCols,
    idleBots,
    idleTotalCount: idleMembers.length,
    idlePage,
    idlePageCount,
    idleHiddenCount,
    standbyCapsuleRect,
    standbyShelf: {
      mode: 'hidden',
      idleBots: [],
      totalIdleCount: 0,
      reservedHeight: 0,
      cols: idleCols,
      maxVisibleRows: 0,
      canExpand: false
    },
    bottomDockReserve: ctx.bottomDockReserve,
    bottomDockRect: ctx.bottomDockRect,
    collabRail: createEmptyCollabRail(),
    edges: applyEdgeAnimationCap(sortEdgesForZOrder(edges))
  }
}
