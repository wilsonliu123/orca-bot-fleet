import {
  type BotState,
  type FleetBotNode,
  type FleetPeerEdge,
  type FleetTheme,
  getBotStatePriority
} from '../protocol.ts'
import {
  RECENT_SQUAD_TTL_MS,
  isRecentEdgeFreshForSquad,
  shortenPeerBotName
} from '../collab.ts'
export { RECENT_SQUAD_TTL_MS }
import { hasActiveTextSelection } from './card-detail.ts'
import type { UiMessages } from './i18n.ts'
import type { OverviewCollabArc, OverviewCollabRailLayout, Rect } from './layout.ts'
import { svgEl } from './svg-icons.ts'

export type SquadColorSlot = 0 | 1 | 2 | 3

export const SQUAD_PALETTE_DARK: readonly [string, string, string, string] = [
  '#38BDF8', // Cyan
  '#FB7185', // Rose
  '#34D399', // Emerald
  '#FACC15'  // Gold
]

export const SQUAD_PALETTE_LIGHT: readonly [string, string, string, string] = [
  '#0284C7', // Cyan
  '#E11D48', // Rose
  '#059669', // Emerald
  '#B45309'  // Gold/Amber
]

export const SQUAD_CVD_SHAPES: readonly ['●', '◆', '▲', '■'] = ['●', '◆', '▲', '■']
export const SQUAD_CVD_TAGS: readonly ['[1]', '[2]', '[3]', '[4]'] = ['[1]', '[2]', '[3]', '[4]']
export const SQUAD_CVD_DASH: readonly ['none', '8 4', '3 3', '8 3 2 3'] = [
  'none',
  '8 4',
  '3 3',
  '8 3 2 3'
]

export const MAX_VISIBLE_SATELLITES = 6
export const MAX_SQUAD_ANIMATED_FLOWS = 12
export const SPOTLIGHT_HOVER_DELAY_MS = 90
export const SPOTLIGHT_CLEAR_GRACE_MS = 180
export const ORBITAL_PIVOT_DURATION_MS = 420
export const SQUAD_NARROW_LIST_BREAKPOINT_PX = 360

export type SquadFlowKind = 'lead_to_helper' | 'helper_to_lead' | 'needs_you' | 'static'

export interface OtherLeadRef {
  leadBotId: string
  leadBotName: string
  colorSlot: SquadColorSlot
}

export interface SquadSatellite {
  helperBot: FleetBotNode
  edges: FleetPeerEdge[]
  primaryTopic: string
  hasPending: boolean
  flowKind: SquadFlowKind
  otherLeadRefs: OtherLeadRef[]
  allLeadSlots: SquadColorSlot[]
}

export interface SquadModel {
  leadBot: FleetBotNode
  colorSlot: SquadColorSlot
  satellites: SquadSatellite[]
  pendingEdgeCount: number
  hasActiveCollab: boolean
}

export interface OverviewLeadHelperBadge {
  helperBotId: string
  helperBotName: string
}

export interface OverviewHelperLeadDot {
  leadBotId: string
  leadBotName: string
  colorSlot: SquadColorSlot
}

export interface OverviewCollabIndicator {
  botId: string
  activeHelpers: OverviewLeadHelperBadge[]
  activeHelperOverflow: number
  supportedLeads: OverviewHelperLeadDot[]
  connectedPeerIds: string[]
  primarySquadLeadId: string | null
}

export interface SquadGraph {
  squads: SquadModel[]
  activeCollabEdgeCount: number
  recentCollabEdgeCount: number
  leadColorSlotById: Map<string, SquadColorSlot>
  squadByLeadId: Map<string, SquadModel>
  primaryLeadByHelperId: Map<string, string>
  overviewIndicatorsByBotId: Map<string, OverviewCollabIndicator>
}

export interface SplitRingArc {
  colorSlot: SquadColorSlot
  dashArray: string
  dashOffset: number
}

export interface OrbitSatellitePlacement {
  kind: 'satellite' | 'overflow'
  angleDeg: number
  cx: number
  cy: number
  hitRect: Rect
  satellite?: SquadSatellite
  overflowCount?: number
  overflowSatellites?: SquadSatellite[]
}

export interface OrbitBeamLayout {
  id: string
  x1: number
  y1: number
  x2: number
  y2: number
  flowKind: SquadFlowKind
  colorSlot: SquadColorSlot
  animated: boolean
  targetBotId: string
}

export interface SquadOrbitLayout {
  stageWidth: number
  stageHeight: number
  centerX: number
  centerY: number
  coreDiameter: number
  coreHitRect: Rect
  orbitRadius: number
  satelliteAvatarSize: number
  satelliteLabelMaxWidth: number
  nodes: OrbitSatellitePlacement[]
  beams: OrbitBeamLayout[]
  animatedFlowCount: number
}

export interface SpotlightBeam {
  id: string
  peerBotId: string
  d: string
  x1: number
  y1: number
  x2: number
  y2: number
  animated: boolean
}

export interface SpotlightOffscreenCapsule {
  peerBotId: string
  label: string
  direction: 'up' | 'down' | 'left' | 'right'
  arrow: '↑' | '↓' | '←' | '→'
}

export interface SpotlightGeometry {
  sourceBotId: string
  beams: SpotlightBeam[]
  offscreenCapsules: SpotlightOffscreenCapsule[]
  litBotIds: string[]
  animatedCount: number
}

export interface Point2D {
  x: number
  y: number
}

export function assignSquadColorSlot(
  leadBotId: string,
  orderedLeadIds: readonly string[]
): SquadColorSlot {
  const idx = orderedLeadIds.indexOf(leadBotId)
  if (idx >= 0) {
    return (idx % 4) as SquadColorSlot
  }
  let h = 2166136261
  for (let i = 0; i < leadBotId.length; i += 1) {
    h ^= leadBotId.charCodeAt(i)
    h = Math.imul(h, 16777619)
  }
  return (Math.abs(h) % 4) as SquadColorSlot
}

export function deriveSquadFlowKind(
  leadState: BotState,
  helperState: BotState,
  hasPending: boolean
): SquadFlowKind {
  if (!hasPending) return 'static'
  if (helperState === 'needs_you' || helperState === 'running_needs_you') {
    return 'needs_you'
  }
  if (
    leadState === 'waiting' &&
    (helperState === 'running' || helperState === 'waiting')
  ) {
    return 'helper_to_lead'
  }
  if (
    (leadState === 'running' || leadState === 'running_needs_you') &&
    helperState === 'running'
  ) {
    return 'lead_to_helper'
  }
  if (leadState === 'waiting') return 'helper_to_lead'
  return 'lead_to_helper'
}

interface PairEdgeBucket {
  leadBotId: string
  helperBotId: string
  edges: Map<string, FleetPeerEdge>
}

export function buildSquadGraph(
  bots: readonly FleetBotNode[],
  nowMs = Date.now(),
  recentSquadTtlMs = RECENT_SQUAD_TTL_MS
): SquadGraph {
  const botById = new Map<string, FleetBotNode>()
  for (const bot of bots) {
    botById.set(bot.id, bot)
  }

  // Reconcile directed Lead -> Helper edges from both outbound and inbound sides
  const pairBuckets = new Map<string, PairEdgeBucket>()
  const upsertDirectedEdge = (leadBotId: string, helperBotId: string, edge: FleetPeerEdge) => {
    if (leadBotId === helperBotId) return
    if (!isRecentEdgeFreshForSquad(edge, nowMs, recentSquadTtlMs)) return
    const leadBot = botById.get(leadBotId)
    const helperBot = botById.get(helperBotId)
    if (!leadBot || !helperBot) return

    const pairKey = `${leadBotId}::${helperBotId}`
    let bucket = pairBuckets.get(pairKey)
    if (!bucket) {
      bucket = { leadBotId, helperBotId, edges: new Map() }
      pairBuckets.set(pairKey, bucket)
    }

    const edgeKey = `${edge.targetChatId ?? ''}::${edge.topicShort}`
    const normalized: FleetPeerEdge = {
      peerBotId: helperBotId,
      peerBotName: helperBot.name,
      direction: 'outbound',
      kind: edge.kind,
      targetChatId: edge.targetChatId,
      topicShort: edge.topicShort,
      ...(typeof edge.updatedAt === 'number' ? { updatedAt: edge.updatedAt } : {})
    }
    const existing = bucket.edges.get(edgeKey)
    if (
      !existing ||
      (existing.kind !== 'pending' && normalized.kind === 'pending') ||
      (existing.kind === 'recent' &&
        normalized.kind === 'recent' &&
        (normalized.updatedAt ?? 0) > (existing.updatedAt ?? 0))
    ) {
      bucket.edges.set(edgeKey, normalized)
    }
  }

  for (const bot of bots) {
    for (const edge of bot.peerEdges) {
      if (edge.direction === 'outbound') {
        upsertDirectedEdge(bot.id, edge.peerBotId, edge)
      } else {
        upsertDirectedEdge(edge.peerBotId, bot.id, edge)
      }
    }
  }

  // Group buckets by Lead Bot and Helper Bot
  const bucketsByLead = new Map<string, PairEdgeBucket[]>()
  const leadsByHelper = new Map<string, Set<string>>()
  let activeCollabEdgeCount = 0
  let recentCollabEdgeCount = 0

  for (const bucket of pairBuckets.values()) {
    const leadArr = bucketsByLead.get(bucket.leadBotId) ?? []
    leadArr.push(bucket)
    bucketsByLead.set(bucket.leadBotId, leadArr)

    let helperLeads = leadsByHelper.get(bucket.helperBotId)
    if (!helperLeads) {
      helperLeads = new Set()
      leadsByHelper.set(bucket.helperBotId, helperLeads)
    }
    helperLeads.add(bucket.leadBotId)

    for (const e of bucket.edges.values()) {
      if (e.kind === 'pending') activeCollabEdgeCount += 1
      else if (e.kind === 'recent') recentCollabEdgeCount += 1
    }
  }

  // Deterministic Lead ordering: active pending squads first, then pending edge count, then state priority, then name
  const orderedLeadIds = [...bucketsByLead.keys()].sort((aId, bId) => {
    const aBuckets = bucketsByLead.get(aId) ?? []
    const bBuckets = bucketsByLead.get(bId) ?? []
    const aPending = aBuckets.reduce(
      (sum, b) => sum + [...b.edges.values()].filter((e) => e.kind === 'pending').length,
      0
    )
    const bPending = bBuckets.reduce(
      (sum, b) => sum + [...b.edges.values()].filter((e) => e.kind === 'pending').length,
      0
    )
    const aActive = aPending > 0 ? 0 : 1
    const bActive = bPending > 0 ? 0 : 1
    if (aActive !== bActive) return aActive - bActive
    if (bPending !== aPending) return bPending - aPending
    const aBot = botById.get(aId)!
    const bBot = botById.get(bId)!
    const pDiff = getBotStatePriority(aBot.state) - getBotStatePriority(bBot.state)
    if (pDiff !== 0) return pDiff
    return aBot.name.localeCompare(bBot.name)
  })

  const leadColorSlotById = new Map<string, SquadColorSlot>()
  orderedLeadIds.forEach((leadId) => {
    leadColorSlotById.set(leadId, assignSquadColorSlot(leadId, orderedLeadIds))
  })

  const squads: SquadModel[] = []
  const squadByLeadId = new Map<string, SquadModel>()
  const primaryLeadByHelperId = new Map<string, string>()

  for (const leadId of orderedLeadIds) {
    const leadBot = botById.get(leadId)!
    const colorSlot = leadColorSlotById.get(leadId) ?? 0
    const rawBuckets = bucketsByLead.get(leadId) ?? []

    let pendingEdgeCount = 0
    const satellites: SquadSatellite[] = rawBuckets
      .map((bucket) => {
        const helperBot = botById.get(bucket.helperBotId)!
        const edges = [...bucket.edges.values()].sort((a, b) => {
          const aRank = a.kind === 'pending' ? 0 : 1
          const bRank = b.kind === 'pending' ? 0 : 1
          if (aRank !== bRank) return aRank - bRank
          return a.topicShort.localeCompare(b.topicShort)
        })
        const hasPending = edges.some((e) => e.kind === 'pending')
        if (hasPending) {
          pendingEdgeCount += edges.filter((e) => e.kind === 'pending').length
        }

        const helperLeadIds = orderedLeadIds.filter(
          (id) => leadsByHelper.get(helperBot.id)?.has(id)
        )
        const otherLeadRefs: OtherLeadRef[] = helperLeadIds
          .filter((id) => id !== leadId)
          .map((otherId) => ({
            leadBotId: otherId,
            leadBotName: botById.get(otherId)?.name ?? otherId,
            colorSlot: leadColorSlotById.get(otherId) ?? 0
          }))

        const allLeadSlots: SquadColorSlot[] = [
          colorSlot,
          ...otherLeadRefs.map((ref) => ref.colorSlot)
        ]

        return {
          helperBot,
          edges,
          primaryTopic: edges[0]?.topicShort ?? '',
          hasPending,
          flowKind: deriveSquadFlowKind(leadBot.state, helperBot.state, hasPending),
          otherLeadRefs,
          allLeadSlots
        }
      })
      .sort((a, b) => {
        const aP = a.hasPending ? 0 : 1
        const bP = b.hasPending ? 0 : 1
        if (aP !== bP) return aP - bP
        const pDiff =
          getBotStatePriority(a.helperBot.state) - getBotStatePriority(b.helperBot.state)
        if (pDiff !== 0) return pDiff
        return a.helperBot.name.localeCompare(b.helperBot.name)
      })

    const squad: SquadModel = {
      leadBot,
      colorSlot,
      satellites,
      pendingEdgeCount,
      hasActiveCollab: pendingEdgeCount > 0
    }
    squads.push(squad)
    squadByLeadId.set(leadId, squad)

    for (const sat of satellites) {
      if (!primaryLeadByHelperId.has(sat.helperBot.id)) {
        primaryLeadByHelperId.set(sat.helperBot.id, leadId)
      }
    }
  }

  // Layer 0 Overview micro-indicators (strictly for active pending collabs)
  const overviewIndicatorsByBotId = new Map<string, OverviewCollabIndicator>()
  for (const bot of bots) {
    const squad = squadByLeadId.get(bot.id)
    const activeHelperSats = squad ? squad.satellites.filter((s) => s.hasPending) : []
    const activeHelpers: OverviewLeadHelperBadge[] = activeHelperSats.slice(0, 3).map((s) => ({
      helperBotId: s.helperBot.id,
      helperBotName: s.helperBot.name
    }))
    const activeHelperOverflow = Math.max(0, activeHelperSats.length - 3)

    const supportedLeads: OverviewHelperLeadDot[] = []
    for (const s of squads) {
      const match = s.satellites.find((sat) => sat.helperBot.id === bot.id && sat.hasPending)
      if (match) {
        supportedLeads.push({
          leadBotId: s.leadBot.id,
          leadBotName: s.leadBot.name,
          colorSlot: s.colorSlot
        })
      }
    }

    const connectedSet = new Set<string>()
    for (const s of activeHelperSats) connectedSet.add(s.helperBot.id)
    for (const l of supportedLeads) connectedSet.add(l.leadBotId)

    if (activeHelpers.length > 0 || supportedLeads.length > 0) {
      overviewIndicatorsByBotId.set(bot.id, {
        botId: bot.id,
        activeHelpers,
        activeHelperOverflow,
        supportedLeads,
        connectedPeerIds: [...connectedSet],
        primarySquadLeadId:
          activeHelpers.length > 0
            ? bot.id
            : supportedLeads[0]?.leadBotId ?? primaryLeadByHelperId.get(bot.id) ?? null
      })
    }
  }

  return {
    squads,
    activeCollabEdgeCount,
    recentCollabEdgeCount,
    leadColorSlotById,
    squadByLeadId,
    primaryLeadByHelperId,
    overviewIndicatorsByBotId
  }
}

/**
 * Pure SVG Split-Ring arc geometry for shared many-to-many helper satellites.
 * Equal circumference division with crisp 3.2px gaps; zero blur/SMIL.
 */
export function computeSplitRingArcs(
  colorSlots: readonly SquadColorSlot[],
  radius: number
): SplitRingArc[] {
  const safeSlots: SquadColorSlot[] = colorSlots.length > 0 ? [...colorSlots] : [0]
  const circumference = 2 * Math.PI * radius
  if (safeSlots.length === 1) {
    return [
      {
        colorSlot: safeSlots[0],
        dashArray: `${circumference.toFixed(2)} 0`,
        dashOffset: 0
      }
    ]
  }
  const count = safeSlots.length
  const segmentSpan = circumference / count
  const gap = Math.min(3.2, segmentSpan * 0.25)
  const arcLen = Math.max(2, segmentSpan - gap)
  return safeSlots.map((colorSlot, idx) => ({
    colorSlot,
    dashArray: `${arcLen.toFixed(2)} ${(circumference - arcLen).toFixed(2)}`,
    dashOffset: Math.round(-idx * segmentSpan * 100) / 100
  }))
}

/**
 * Pure satellite angle formula following UI/UX v0.2 specification:
 * - k=1: 0°
 * - k=2: -20°, 200°
 * - k=3..6: equally spaced starting from -30° (avoids top/bottom core text collision)
 */
export function computeSatelliteAngles(slotCount: number): number[] {
  if (slotCount <= 0) return []
  if (slotCount === 1) return [0]
  if (slotCount === 2) return [-20, 200]
  const count = Math.min(MAX_VISIBLE_SATELLITES, slotCount)
  const step = 360 / count
  return Array.from({ length: count }, (_, idx) => -30 + idx * step)
}

/**
 * Dynamically scales satellite name max-width from orbitRadius & slotCount so 5-6 satellites
 * never collide horizontally or clip past narrow 280-340px sidebar edges.
 */
export function computeSatelliteLabelMaxWidth(
  orbitRadius: number,
  slotCount: number,
  stageWidth: number
): number {
  const count = Math.max(1, Math.min(MAX_VISIBLE_SATELLITES, slotCount))
  const chord = count >= 3 ? 2 * orbitRadius * Math.sin(Math.PI / count) : orbitRadius * 1.4
  const horizontalMargin = Math.max(50, stageWidth - 2 * orbitRadius - 8)
  const chordCap =
    count >= 5
      ? Math.min(chord - 12, orbitRadius * (stageWidth <= SQUAD_NARROW_LIST_BREAKPOINT_PX ? 0.78 : 0.88))
      : chord - 8
  return Math.round(Math.max(50, Math.min(96, chordCap, horizontalMargin)))
}

/**
 * Pure Solar System orbit layout guaranteeing 0 overlap for k=1..8+ satellites across 340px..560px.
 */
export function computeSquadOrbitLayout(
  stageWidth: number,
  stageHeight: number,
  squad: SquadModel
): SquadOrbitLayout {
  const safeW = Math.max(280, Math.floor(stageWidth))
  const safeH = Math.max(280, Math.floor(stageHeight))
  const centerX = Math.round(safeW / 2)
  // Asymmetric vertical offset (-8px) balances the 18px name label below satellites so top & bottom margins match symmetrically
  const centerY = Math.round(safeH / 2) - 8

  const coreDiameter = safeW >= 400 ? 68 : 66
  const coreRadius = coreDiameter / 2
  const satelliteAvatarSize = 48
  // Real rendered satellite outer button is 56x56px (half 28px) + 18px name below (total 74px tall, 46px below cy)
  const satHalfBtn = 28
  const satBottomExtent = 46
  const hitW = 56
  const hitH = satHalfBtn + satBottomExtent

  // Item 952 C: Adaptive orbit radius expanding smoothly to clamp(88px, min(W, H) * 0.34, 168px)
  // while keeping >= min(safeW * 0.31, 112) on compact 340x280 stages for guaranteed 0 core overlap.
  const specRadius = Math.max(
    Math.min(safeW * 0.31, 112),
    Math.min(Math.min(safeW, safeH) * 0.34, 168)
  )
  const maxVertR = Math.max(76, Math.min(centerY - satHalfBtn - 4, safeH - centerY - satBottomExtent - 4))
  const maxHorizR = Math.max(76, Math.floor(safeW / 2) - 40)
  const orbitRadius = Math.round(Math.min(specRadius, maxVertR, maxHorizR) * 10) / 10

  const coreHitRect: Rect = {
    x: Math.round(centerX - coreRadius - 4),
    y: Math.round(centerY - coreRadius - 4),
    w: coreDiameter + 8,
    h: coreDiameter + 24
  }

  const totalSats = squad.satellites.length
  const hasOverflow = totalSats > MAX_VISIBLE_SATELLITES
  const slotCount = hasOverflow ? MAX_VISIBLE_SATELLITES : totalSats
  const angles = computeSatelliteAngles(slotCount)

  const nodes: OrbitSatellitePlacement[] = []
  const beams: OrbitBeamLayout[] = []
  let animatedFlowCount = 0

  for (let i = 0; i < slotCount; i += 1) {
    const angleDeg = angles[i]
    const rad = (angleDeg * Math.PI) / 180
    const nx = Math.round((centerX + orbitRadius * Math.cos(rad)) * 10) / 10
    const ny = Math.round((centerY + orbitRadius * Math.sin(rad)) * 10) / 10

    const hitRect: Rect = {
      x: Math.round(nx - hitW / 2),
      y: Math.round(ny - satHalfBtn),
      w: hitW,
      h: hitH
    }

    const isOverflowSlot = hasOverflow && i === MAX_VISIBLE_SATELLITES - 1
    if (isOverflowSlot) {
      const overflowSatellites = squad.satellites.slice(MAX_VISIBLE_SATELLITES - 1)
      nodes.push({
        kind: 'overflow',
        angleDeg,
        cx: nx,
        cy: ny,
        hitRect,
        overflowCount: overflowSatellites.length,
        overflowSatellites
      })
      const startDist = coreRadius + 8
      const endDist = Math.max(startDist + 8, orbitRadius - satelliteAvatarSize / 2 - 4)
      beams.push({
        id: `beam-overflow-${squad.leadBot.id}`,
        x1: Math.round((centerX + startDist * Math.cos(rad)) * 10) / 10,
        y1: Math.round((centerY + startDist * Math.sin(rad)) * 10) / 10,
        x2: Math.round((centerX + endDist * Math.cos(rad)) * 10) / 10,
        y2: Math.round((centerY + endDist * Math.sin(rad)) * 10) / 10,
        flowKind: 'static',
        colorSlot: squad.colorSlot,
        animated: false,
        targetBotId: 'overflow'
      })
      continue
    }

    const sat = squad.satellites[i]
    nodes.push({
      kind: 'satellite',
      angleDeg,
      cx: nx,
      cy: ny,
      hitRect,
      satellite: sat
    })

    const startDist = coreRadius + 8
    const endDist = Math.max(startDist + 8, orbitRadius - satelliteAvatarSize / 2 - 4)
    const wantsAnimation = sat.flowKind !== 'static'
    const animated = wantsAnimation && animatedFlowCount < MAX_SQUAD_ANIMATED_FLOWS
    if (animated) animatedFlowCount += 1

    beams.push({
      id: `beam-${squad.leadBot.id}-${sat.helperBot.id}`,
      x1: Math.round((centerX + startDist * Math.cos(rad)) * 10) / 10,
      y1: Math.round((centerY + startDist * Math.sin(rad)) * 10) / 10,
      x2: Math.round((centerX + endDist * Math.cos(rad)) * 10) / 10,
      y2: Math.round((centerY + endDist * Math.sin(rad)) * 10) / 10,
      flowKind: sat.flowKind,
      colorSlot: squad.colorSlot,
      animated,
      targetBotId: sat.helperBot.id
    })
  }

  const satelliteLabelMaxWidth = computeSatelliteLabelMaxWidth(orbitRadius, slotCount, safeW)

  return {
    stageWidth: safeW,
    stageHeight: safeH,
    centerX,
    centerY,
    coreDiameter,
    coreHitRect,
    orbitRadius,
    satelliteAvatarSize,
    satelliteLabelMaxWidth,
    nodes,
    beams,
    animatedFlowCount
  }
}

/**
 * Computes Orbital Pivot FLIP deltas (old center - new center) for bots present in both frames.
 */
export function computeOrbitalPivotDeltas(
  prevPositions: ReadonlyMap<string, Point2D>,
  nextPositions: ReadonlyMap<string, Point2D>
): Map<string, { dx: number; dy: number }> {
  const deltas = new Map<string, { dx: number; dy: number }>()
  for (const [botId, nextPt] of nextPositions) {
    const prevPt = prevPositions.get(botId)
    if (!prevPt) continue
    const dx = Math.round((prevPt.x - nextPt.x) * 10) / 10
    const dy = Math.round((prevPt.y - nextPt.y) * 10) / 10
    if (Math.abs(dx) >= 0.5 || Math.abs(dy) >= 0.5) {
      deltas.set(botId, { dx, dy })
    }
  }
  return deltas
}

/**
 * Pure Layer 0 Single-Source In-Viewport Spotlight Geometry:
 * - Strictly draws quadratic Bézier beams ONLY to peers currently visible inside viewportRect.
 * - Off-viewport or paged-away peers convert to directional micro-capsules (NEVER broken stub lines!).
 * - Caps active animated beams at <= maxAnimatedFlows (12).
 */
export function computeSpotlightGeometry(options: {
  sourceBotId: string
  peerBotIds: readonly string[]
  cardRects: ReadonlyMap<string, Rect>
  peerNames: ReadonlyMap<string, string>
  viewportRect: Rect
  maxAnimatedFlows?: number
}): SpotlightGeometry {
  const { sourceBotId, peerBotIds, cardRects, peerNames, viewportRect } = options
  const maxAnimated = Math.max(0, options.maxAnimatedFlows ?? MAX_SQUAD_ANIMATED_FLOWS)
  const sourceRect = cardRects.get(sourceBotId)

  const beams: SpotlightBeam[] = []
  const offscreenCapsules: SpotlightOffscreenCapsule[] = []
  const litBotIds: string[] = [sourceBotId]

  if (!sourceRect) {
    return {
      sourceBotId,
      beams,
      offscreenCapsules,
      litBotIds,
      animatedCount: 0
    }
  }

  const isInViewport = (r: Rect): boolean =>
    r.x + r.w > viewportRect.x + 2 &&
    r.x < viewportRect.x + viewportRect.w - 2 &&
    r.y + r.h > viewportRect.y + 2 &&
    r.y < viewportRect.y + viewportRect.h - 2

  const srcCx = sourceRect.x + sourceRect.w / 2
  const srcCy = sourceRect.y + sourceRect.h / 2
  let animatedCount = 0

  for (const peerId of peerBotIds) {
    if (peerId === sourceBotId) continue
    const peerRect = cardRects.get(peerId)
    const shortName = shortenPeerBotName(peerNames.get(peerId) ?? peerId)

    if (!peerRect || !isInViewport(peerRect)) {
      let direction: 'up' | 'down' | 'left' | 'right' = 'up'
      if (peerRect) {
        const dx = peerRect.x + peerRect.w / 2 - srcCx
        const dy = peerRect.y + peerRect.h / 2 - srcCy
        if (Math.abs(dy) >= Math.abs(dx)) {
          direction = dy < 0 ? 'up' : 'down'
        } else {
          direction = dx < 0 ? 'left' : 'right'
        }
      }
      const arrow =
        direction === 'up'
          ? '↑'
          : direction === 'down'
            ? '↓'
            : direction === 'left'
              ? '←'
              : '→'
      offscreenCapsules.push({
        peerBotId: peerId,
        label: shortName,
        direction,
        arrow
      })
      continue
    }

    litBotIds.push(peerId)
    const dstCx = peerRect.x + peerRect.w / 2
    const dstCy = peerRect.y + peerRect.h / 2

    // Quadratic Bézier control point lifted slightly perpendicular to the chord
    const midX = (srcCx + dstCx) / 2
    const midY = (srcCy + dstCy) / 2
    const dx = dstCx - srcCx
    const dy = dstCy - srcCy
    const dist = Math.hypot(dx, dy) || 1
    const lift = Math.min(34, Math.max(16, dist * 0.2))
    // Arch upward cleanly when roughly horizontal
    const nx = -dy / dist
    const ny = dx / dist
    const sign = ny > 0 ? -1 : 1
    const qx = Math.round((midX + nx * lift * sign) * 10) / 10
    const qy = Math.round((midY + ny * lift * sign) * 10) / 10

    const x1 = Math.round(srcCx * 10) / 10
    const y1 = Math.round(srcCy * 10) / 10
    const x2 = Math.round(dstCx * 10) / 10
    const y2 = Math.round(dstCy * 10) / 10
    const animated = animatedCount < maxAnimated
    if (animated) animatedCount += 1

    beams.push({
      id: `spot-${sourceBotId}-${peerId}`,
      peerBotId: peerId,
      d: `M ${x1} ${y1} Q ${qx} ${qy} ${x2} ${y2}`,
      x1,
      y1,
      x2,
      y2,
      animated
    })
  }

  return {
    sourceBotId,
    beams,
    offscreenCapsules,
    litBotIds,
    animatedCount
  }
}

// ============================================================================
// DOM Controllers: Layer 0 Spotlight + Layer 2 Solar System Squad Stage
// ============================================================================

function el<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  className?: string,
  text?: string
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag)
  if (className) node.className = className
  if (text !== undefined) node.textContent = text
  return node
}

export interface SquadStageCallbacks {
  populateAvatarSlot: (slot: HTMLElement, bot: FleetBotNode) => void
  onOpenBotDetail: (bot: FleetBotNode, originEl: HTMLElement) => void
  onFocusPeerCollab: (helperBotId: string, targetChatId?: string | null, topicShort?: string | null) => void
  onSelectedLeadChanged?: (leadBotId: string | null) => void
  prefersReducedMotion: () => boolean
  isCvdTheme?: () => boolean
}

export function buildCollabArrowPolygonPoints(
  midX: number,
  midY: number,
  direction: 1 | -1,
  width: number,
  height: number
): string {
  const halfW = width / 2
  const halfH = height / 2
  const tipX = Math.round((midX + direction * halfW) * 10) / 10
  const baseX = Math.round((midX - direction * halfW) * 10) / 10
  const topY = Math.round((midY - halfH) * 10) / 10
  const botY = Math.round((midY + halfH) * 10) / 10
  const cy = Math.round(midY * 10) / 10
  return `${tipX},${cy} ${baseX},${topY} ${baseX},${botY}`
}

export function createAmbientCollabArcsSvg(options: {
  collabRail: OverviewCollabRailLayout
  width: number
  height: number
  theme: FleetTheme
  msg: UiMessages
  onHoverArc: (arc: OverviewCollabArc, hitEl: SVGPathElement) => void
  onLeaveArc: (relatedTarget: EventTarget | null) => void
  onActivateArc: (arc: OverviewCollabArc) => void
}): SVGSVGElement {
  const { collabRail, width, height, theme, msg, onHoverArc, onLeaveArc, onActivateArc } = options
  const svg = svgEl('svg')
  svg.setAttribute(
    'class',
    `bf-collab-ambient-svg${collabRail.laneCount >= 2 ? ' is-multi-lane' : ''}`
  )
  svg.setAttribute('viewBox', `0 0 ${width} ${height}`)

  const isTerminal = theme === 'terminal'
  const isCvd = theme === 'cvd'

  for (const arc of collabRail.arcs) {
    const pathD = isTerminal ? arc.orthogonalD : arc.d
    const arrowY = isTerminal ? arc.orthogonalMidY : arc.midY
    const toneClass = arc.isHelperNeedsYou
      ? 'bf-collab-arc--amber'
      : `bf-collab-arc--slot-${arc.colorSlot}`

    const g = svgEl('g')
    g.setAttribute('class', `bf-collab-arc-group ${toneClass}`)
    g.setAttribute('data-collab-arc-id', arc.id)
    g.setAttribute('data-arc-lead', arc.leadBotId)
    g.setAttribute('data-arc-helper', arc.helperBotId)

    // Bridge knockout under-stroke cleanly breaks intermediate Bot->Leaf vertical stems
    const knockout = svgEl('path')
    knockout.setAttribute('class', 'bf-collab-arc-knockout')
    knockout.setAttribute('d', pathD)
    g.appendChild(knockout)

    // Ambient static dashed arc (zero flow animation, zero glow)
    const line = svgEl('path')
    line.setAttribute('class', 'bf-collab-arc-line')
    line.setAttribute('d', pathD)
    if (isCvd) {
      line.setAttribute('stroke-dasharray', SQUAD_CVD_DASH[arc.colorSlot])
    }
    g.appendChild(line)

    // Midpoint solid directional arrowhead (6x5px; Lead -> Helper)
    const arrow = svgEl('polygon')
    arrow.setAttribute('class', 'bf-collab-arc-arrow')
    arrow.setAttribute(
      'points',
      buildCollabArrowPolygonPoints(
        arc.midX,
        arrowY,
        arc.direction,
        isTerminal ? 7 : 6,
        5
      )
    )
    g.appendChild(arrow)

    // Endpoints (Terminal 3x3 square, CVD geometric marker, Follow/Glass 2.5px circle)
    const endpoints: Array<[number, number]> = [
      [arc.x1, arc.y1],
      [arc.x2, arc.y2]
    ]
    for (const [ex, ey] of endpoints) {
      if (isTerminal) {
        const sq = svgEl('rect')
        sq.setAttribute('class', 'bf-collab-arc-endpoint')
        sq.setAttribute('x', String(Math.round((ex - 1.5) * 10) / 10))
        sq.setAttribute('y', String(Math.round((ey - 1.5) * 10) / 10))
        sq.setAttribute('width', '3')
        sq.setAttribute('height', '3')
        g.appendChild(sq)
      } else if (isCvd) {
        const sym = svgEl('text')
        sym.setAttribute('class', 'bf-collab-arc-cvd-sym')
        sym.setAttribute('x', String(ex))
        sym.setAttribute('y', String(Math.round((ey + 3.2) * 10) / 10))
        sym.setAttribute('text-anchor', 'middle')
        sym.textContent = SQUAD_CVD_SHAPES[arc.colorSlot]
        g.appendChild(sym)
      } else {
        const dot = svgEl('circle')
        dot.setAttribute('class', 'bf-collab-arc-endpoint')
        dot.setAttribute('cx', String(ex))
        dot.setAttribute('cy', String(ey))
        dot.setAttribute('r', '1.5')
        g.appendChild(dot)
      }
    }

    if (isCvd && arc.isHelperNeedsYou) {
      const warn = svgEl('text')
      warn.setAttribute('class', 'bf-collab-arc-cvd-warn')
      warn.setAttribute('x', String(Math.round((arc.midX - arc.direction * 9) * 10) / 10))
      warn.setAttribute('y', String(Math.round((arrowY + 3.2) * 10) / 10))
      warn.setAttribute('text-anchor', 'middle')
      warn.textContent = '▲'
      g.appendChild(warn)
    }

    // 14px transparent interactive hit path (role="button", tabindex="0", 0ms Spotlight trigger)
    const hit = svgEl('path')
    hit.setAttribute('class', 'bf-collab-arc-hit')
    hit.setAttribute('d', pathD)
    hit.setAttribute('role', 'button')
    hit.setAttribute('tabindex', '0')
    hit.setAttribute(
      'aria-label',
      msg.collabArcAriaLabel(
        arc.leadBotName,
        arc.helperBotName,
        arc.primaryTopic,
        arc.pendingCount
      )
    )
    hit.addEventListener('pointerenter', () => onHoverArc(arc, hit))
    hit.addEventListener('focus', () => onHoverArc(arc, hit))
    hit.addEventListener('pointerleave', (e) =>
      onLeaveArc((e as PointerEvent).relatedTarget)
    )
    hit.addEventListener('blur', (e) => onLeaveArc((e as FocusEvent).relatedTarget))
    hit.addEventListener('click', (e) => {
      e.stopPropagation()
      onActivateArc(arc)
    })
    hit.addEventListener('keydown', (e) => {
      const ke = e as KeyboardEvent
      if (ke.key === 'Enter' || ke.key === ' ') {
        ke.preventDefault()
        ke.stopPropagation()
        onActivateArc(arc)
      }
    })
    g.appendChild(hit)

    svg.appendChild(g)
  }

  return svg
}

export interface ArcSpotlightOptions {
  stageEl: HTMLElement
  arc: OverviewCollabArc
  sourceEl?: Element | null
  theme: FleetTheme
  msg: UiMessages
  onOpenSquad: (leadBotId: string) => void
  onFocusPeerCollab: (helperBotId: string, targetChatId?: string | null, topicShort?: string | null) => void
}

export interface BadgeSpotlightOptions {
  stageEl: HTMLElement
  sourceBotId: string
  sourceBadgeEl?: HTMLElement | null
  indicator: OverviewCollabIndicator
  allBots: readonly FleetBotNode[]
  collabRail?: OverviewCollabRailLayout | null
  theme?: FleetTheme
  msg?: UiMessages
  onOpenSquad: (leadBotId: string) => void
  onFocusPeerCollab?: (helperBotId: string, targetChatId?: string | null, topicShort?: string | null) => void
}

export class OverviewSpotlightController {
  private hoverTimer: ReturnType<typeof setTimeout> | null = null
  private clearTimer: ReturnType<typeof setTimeout> | null = null
  private activeSourceBotId: string | null = null
  private activeArcId: string | null = null
  private sourceTriggerEl: Element | null = null
  private overlaySvg: SVGSVGElement | null = null
  private capsuleBox: HTMLElement | null = null
  private topicPill: HTMLElement | null = null
  private stageEl: HTMLElement | null = null

  /**
   * 0ms immediate Spotlight when hovering or focusing an under-card ambient collab arc.
   */
  activateArcSpotlight(options: ArcSpotlightOptions): void {
    this.cancelClearTimer()
    this.cancelHoverTimer()
    if (this.activeArcId === options.arc.id && this.stageEl === options.stageEl) {
      return
    }
    this.clear()
    const { stageEl, arc, sourceEl, theme, msg, onOpenSquad, onFocusPeerCollab } = options
    if (!stageEl.isConnected) return
    this.stageEl = stageEl
    this.activeArcId = arc.id
    this.activeSourceBotId = arc.leadBotId
    this.sourceTriggerEl = sourceEl ?? null

    const stageRect = stageEl.getBoundingClientRect()
    const stageW = stageRect.width > 0 ? stageRect.width : 340
    const stageH = stageRect.height > 0 ? stageRect.height : 480

    const litSet = new Set<string>([arc.leadBotId, arc.helperBotId])
    stageEl.classList.add('is-spotlight-active')
    for (const node of Array.from(stageEl.querySelectorAll<HTMLElement>('[data-bot-id]'))) {
      const id = node.dataset.botId
      if (!id) continue
      if (litSet.has(id)) {
        node.classList.add('is-spotlight-lit')
      } else {
        node.classList.add('is-spotlight-dimmed')
      }
    }
    for (const leaf of Array.from(stageEl.querySelectorAll<HTMLElement>('.bf-leaf'))) {
      leaf.classList.add('is-spotlight-dimmed')
    }
    for (const grp of Array.from(stageEl.querySelectorAll<Element>('[data-collab-arc-id]'))) {
      if ((grp as HTMLElement).dataset?.collabArcId === arc.id || grp.getAttribute('data-collab-arc-id') === arc.id) {
        grp.classList.add('is-spotlight-target')
      } else {
        grp.classList.add('is-spotlight-dimmed')
      }
    }
    for (const chip of Array.from(stageEl.querySelectorAll<HTMLElement>('[data-collab-offpage-owner]'))) {
      const ownerId = chip.dataset.collabOffpageOwner
      if (!ownerId || !litSet.has(ownerId)) {
        chip.classList.add('is-spotlight-dimmed')
      }
    }

    const svg = this.createSpotlightArcsSvg([arc], stageW, stageH, theme)
    stageEl.appendChild(svg)
    this.overlaySvg = svg

    const firstLeaf = stageEl.querySelector<HTMLElement>('.bf-leaf')
    const leafTopY =
      firstLeaf && stageRect.height > 0
        ? Math.round(firstLeaf.getBoundingClientRect().top - stageRect.top)
        : null

    const pill = this.createTopicSummaryPill({
      arc,
      stageW,
      stageH,
      leafTopY,
      theme,
      msg,
      onOpenSquad,
      onFocusPeerCollab
    })
    stageEl.appendChild(pill)
    this.topicPill = pill
  }

  scheduleSpotlight(options: BadgeSpotlightOptions): void {
    this.cancelClearTimer()
    if (
      this.activeSourceBotId === options.sourceBotId &&
      this.activeArcId === null &&
      this.stageEl === options.stageEl
    ) {
      return
    }
    this.cancelHoverTimer()
    this.hoverTimer = setTimeout(() => {
      this.hoverTimer = null
      this.activateSpotlight(options)
    }, SPOTLIGHT_HOVER_DELAY_MS)
  }

  /**
   * Grace-period clear so pointer/keyboard moving from source badge/arc to topic pill or offscreen capsule stays interactive.
   */
  scheduleClear(relatedTarget?: EventTarget | null, graceMs = SPOTLIGHT_CLEAR_GRACE_MS): void {
    this.cancelHoverTimer()
    if (relatedTarget && typeof Node !== 'undefined' && relatedTarget instanceof Node) {
      if (
        this.capsuleBox?.contains(relatedTarget) ||
        this.topicPill?.contains(relatedTarget) ||
        this.sourceTriggerEl?.contains(relatedTarget)
      ) {
        return
      }
    }
    this.cancelClearTimer()
    this.clearTimer = setTimeout(() => {
      this.clearTimer = null
      this.clear()
    }, graceMs)
  }

  cancelClearTimer(): void {
    if (this.clearTimer) {
      clearTimeout(this.clearTimer)
      this.clearTimer = null
    }
  }

  private cancelHoverTimer(): void {
    if (this.hoverTimer) {
      clearTimeout(this.hoverTimer)
      this.hoverTimer = null
    }
  }

  isActive(): boolean {
    return this.activeSourceBotId !== null || this.activeArcId !== null
  }

  clear(): void {
    this.cancelHoverTimer()
    this.cancelClearTimer()
    if (this.stageEl) {
      this.stageEl.classList.remove('is-spotlight-active')
      for (const node of Array.from(
        this.stageEl.querySelectorAll<Element>(
          '.is-spotlight-lit, .is-spotlight-dimmed, .is-spotlight-target'
        )
      )) {
        node.classList.remove('is-spotlight-lit', 'is-spotlight-dimmed', 'is-spotlight-target')
      }
    }
    this.overlaySvg?.remove()
    this.overlaySvg = null
    this.capsuleBox?.remove()
    this.capsuleBox = null
    this.topicPill?.remove()
    this.topicPill = null
    this.activeSourceBotId = null
    this.activeArcId = null
    this.sourceTriggerEl = null
    this.stageEl = null
  }

  private createSpotlightArcsSvg(
    arcs: readonly OverviewCollabArc[],
    stageW: number,
    stageH: number,
    theme: FleetTheme
  ): SVGSVGElement {
    const svg = svgEl('svg')
    svg.setAttribute('class', 'bf-spotlight-svg')
    svg.setAttribute('viewBox', `0 0 ${Math.round(stageW)} ${Math.round(stageH)}`)
    svg.setAttribute('aria-hidden', 'true')

    const isTerminal = theme === 'terminal'
    const isCvd = theme === 'cvd'

    for (const arc of arcs) {
      const pathD = isTerminal ? arc.orthogonalD : arc.d
      const arrowY = isTerminal ? arc.orthogonalMidY : arc.midY
      const toneClass = arc.isHelperNeedsYou
        ? 'bf-collab-arc--amber'
        : `bf-collab-arc--slot-${arc.colorSlot}`
      const g = svgEl('g')
      g.setAttribute('class', `bf-spotlight-arc-group ${toneClass}`)

      // Bridge knockout under-stroke
      const knockout = svgEl('path')
      knockout.setAttribute('class', 'bf-collab-arc-knockout bf-collab-arc-knockout--spotlight')
      knockout.setAttribute('d', pathD)
      g.appendChild(knockout)

      // Reduced-motion high-contrast casing stroke (revealed via CSS under prefers-reduced-motion: reduce)
      const casing = svgEl('path')
      casing.setAttribute('class', 'bf-spotlight-arc-casing')
      casing.setAttribute('d', pathD)
      g.appendChild(casing)

      // Active flowing dashed stroke
      const flow = svgEl('path')
      flow.setAttribute('class', 'bf-spotlight-arc-flow is-animated')
      flow.setAttribute('d', pathD)
      if (isCvd) {
        flow.setAttribute(
          'stroke-dasharray',
          SQUAD_CVD_DASH[arc.colorSlot] === 'none' ? '10 3' : SQUAD_CVD_DASH[arc.colorSlot]
        )
      }
      g.appendChild(flow)

      // Enlarged 7.5x6px midpoint directional arrowhead (Lead -> Helper)
      const arrow = svgEl('polygon')
      arrow.setAttribute('class', 'bf-spotlight-arc-arrow')
      arrow.setAttribute(
        'points',
        buildCollabArrowPolygonPoints(
          arc.midX,
          arrowY,
          arc.direction,
          isTerminal ? 8.5 : 7.5,
          6
        )
      )
      g.appendChild(arrow)

      // Endpoints (Terminal 3.5px square, CVD geometric marker, else 3px circle)
      const endpoints: Array<[number, number]> = [
        [arc.x1, arc.y1],
        [arc.x2, arc.y2]
      ]
      for (const [ex, ey] of endpoints) {
        if (isTerminal) {
          const sq = svgEl('rect')
          sq.setAttribute('class', 'bf-spotlight-arc-endpoint')
          sq.setAttribute('x', String(Math.round((ex - 1.75) * 10) / 10))
          sq.setAttribute('y', String(Math.round((ey - 1.75) * 10) / 10))
          sq.setAttribute('width', '3.5')
          sq.setAttribute('height', '3.5')
          g.appendChild(sq)
        } else if (isCvd) {
          const sym = svgEl('text')
          sym.setAttribute('class', 'bf-collab-arc-cvd-sym')
          sym.setAttribute('x', String(ex))
          sym.setAttribute('y', String(Math.round((ey + 3.4) * 10) / 10))
          sym.setAttribute('text-anchor', 'middle')
          sym.textContent = SQUAD_CVD_SHAPES[arc.colorSlot]
          g.appendChild(sym)
        } else {
          const dot = svgEl('circle')
          dot.setAttribute('class', 'bf-spotlight-arc-endpoint')
          dot.setAttribute('cx', String(ex))
          dot.setAttribute('cy', String(ey))
          dot.setAttribute('r', '3')
          g.appendChild(dot)
        }
      }

      if (isCvd && arc.isHelperNeedsYou) {
        const warn = svgEl('text')
        warn.setAttribute('class', 'bf-collab-arc-cvd-warn')
        warn.setAttribute('x', String(Math.round((arc.midX - arc.direction * 10) * 10) / 10))
        warn.setAttribute('y', String(Math.round((arrowY + 3.4) * 10) / 10))
        warn.setAttribute('text-anchor', 'middle')
        warn.textContent = '▲'
        g.appendChild(warn)
      }

      svg.appendChild(g)
    }

    return svg
  }

  private createTopicSummaryPill(options: {
    arc: OverviewCollabArc
    stageW: number
    stageH: number
    leafTopY?: number | null
    theme: FleetTheme
    msg: UiMessages
    onOpenSquad: (leadBotId: string) => void
    onFocusPeerCollab?: (
      helperBotId: string,
      targetChatId?: string | null,
      topicShort?: string | null
    ) => void
  }): HTMLElement {
    const { arc, stageW, stageH, leafTopY, theme, msg, onOpenSquad, onFocusPeerCollab } = options
    const isCvd = theme === 'cvd'
    const isTerminal = theme === 'terminal'
    const arrowY = isTerminal ? arc.orthogonalMidY : arc.midY
    const maxW = Math.max(120, Math.min(240, Math.round(stageW - 24)))

    const pill = el(
      'div',
      `bf-spotlight-topic-pill ${arc.isHelperNeedsYou ? 'bf-collab-arc--amber' : `bf-collab-arc--slot-${arc.colorSlot}`}`
    )
    pill.setAttribute('role', 'group')
    pill.style.maxWidth = `${maxW}px`

    const mainBtn = el('button', 'bf-spotlight-topic-main')
    mainBtn.type = 'button'
    if (isCvd) {
      const marker = arc.isHelperNeedsYou
        ? `▲ ${SQUAD_CVD_SHAPES[arc.colorSlot]}`
        : SQUAD_CVD_SHAPES[arc.colorSlot]
      mainBtn.appendChild(el('span', 'bf-spotlight-topic-cvd', marker))
    } else {
      mainBtn.appendChild(el('span', 'bf-spotlight-topic-dot'))
    }
    const labelText = arc.primaryTopic || `${arc.leadBotName} → ${arc.helperBotName}`
    mainBtn.appendChild(el('span', 'bf-spotlight-topic-text', labelText))
    if (arc.pendingCount > 1) {
      mainBtn.appendChild(el('span', 'bf-spotlight-topic-count', `×${arc.pendingCount}`))
    }
    mainBtn.title = msg.collabArcAriaLabel(
      arc.leadBotName,
      arc.helperBotName,
      arc.primaryTopic,
      arc.pendingCount
    )
    mainBtn.addEventListener('click', (e) => {
      e.stopPropagation()
      this.clear()
      onOpenSquad(arc.leadBotId)
    })
    pill.appendChild(mainBtn)

    if (arc.singleTargetChatId && onFocusPeerCollab) {
      const jumpBtn = el('button', 'bf-spotlight-topic-jump', '↗')
      jumpBtn.type = 'button'
      jumpBtn.dataset.arcJumpChat = arc.singleTargetChatId
      jumpBtn.title = msg.collabArcJumpChatAriaLabel(arc.helperBotName)
      jumpBtn.setAttribute('aria-label', msg.collabArcJumpChatAriaLabel(arc.helperBotName))
      jumpBtn.addEventListener('click', (e) => {
        e.stopPropagation()
        this.clear()
        onFocusPeerCollab(arc.helperBotId, arc.singleTargetChatId, arc.primaryTopic)
      })
      pill.appendChild(jumpBtn)
    }

    // Position centered vertically around midpoint inside the corridor so it never encroaches into Tier 4 Leaf text
    const estW = Math.min(
      maxW,
      Math.max(108, labelText.length * 8 + (arc.singleTargetChatId ? 54 : 30))
    )
    const leftX = Math.max(12, Math.min(stageW - estW - 12, Math.round(arc.midX - estW / 2)))
    const pillH = 24
    let topY = Math.round(arrowY - 3)
    if (leafTopY !== null && leafTopY !== undefined && leafTopY > 0) {
      topY = Math.min(topY, Math.round(leafTopY - pillH - 2))
    }
    topY = Math.max(8, Math.min(stageH - pillH - 6, topY))
    pill.style.left = `${leftX}px`
    pill.style.top = `${topY}px`

    pill.addEventListener('pointerenter', () => this.cancelClearTimer())
    pill.addEventListener('focusin', () => this.cancelClearTimer())
    pill.addEventListener('pointerleave', (e) => this.scheduleClear(e.relatedTarget))
    pill.addEventListener('focusout', (e) => this.scheduleClear(e.relatedTarget))

    return pill
  }

  private activateSpotlight(options: BadgeSpotlightOptions): void {
    this.clear()
    const {
      stageEl,
      sourceBotId,
      sourceBadgeEl,
      indicator,
      allBots,
      collabRail,
      theme = 'follow',
      msg,
      onOpenSquad,
      onFocusPeerCollab
    } = options
    if (!stageEl.isConnected) return
    this.stageEl = stageEl
    this.activeSourceBotId = sourceBotId
    this.activeArcId = null
    this.sourceTriggerEl = sourceBadgeEl ?? null

    const stageRect = stageEl.getBoundingClientRect()
    if (stageRect.width <= 0 || stageRect.height <= 0) return

    const cardRects = new Map<string, Rect>()
    const cardEls = new Map<string, HTMLElement>()
    for (const node of Array.from(stageEl.querySelectorAll<HTMLElement>('[data-bot-id]'))) {
      const id = node.dataset.botId
      if (!id) continue
      const r = node.getBoundingClientRect()
      cardRects.set(id, {
        x: r.left - stageRect.left,
        y: r.top - stageRect.top,
        w: r.width,
        h: r.height
      })
      cardEls.set(id, node)
    }

    // Collect all same-page pending arcs connected to sourceBotId (both ambient and overflowed)
    const connectedRailArcs = collabRail
      ? [...collabRail.arcs, ...collabRail.overflowArcs].filter(
          (a) => a.leadBotId === sourceBotId || a.helperBotId === sourceBotId
        )
      : []

    const peerNames = new Map<string, string>()
    for (const b of allBots) peerNames.set(b.id, b.name)

    const geom = computeSpotlightGeometry({
      sourceBotId,
      peerBotIds: indicator.connectedPeerIds,
      cardRects,
      peerNames,
      viewportRect: { x: 0, y: 0, w: stageRect.width, h: stageRect.height }
    })

    const litSet = new Set(geom.litBotIds)
    for (const a of connectedRailArcs) {
      litSet.add(a.leadBotId)
      litSet.add(a.helperBotId)
    }
    const targetArcIds = new Set(connectedRailArcs.map((a) => a.id))

    stageEl.classList.add('is-spotlight-active')
    for (const [id, node] of cardEls) {
      if (litSet.has(id)) {
        node.classList.add('is-spotlight-lit')
      } else {
        node.classList.add('is-spotlight-dimmed')
      }
    }
    for (const leaf of Array.from(stageEl.querySelectorAll<HTMLElement>('.bf-leaf'))) {
      leaf.classList.add('is-spotlight-dimmed')
    }
    for (const grp of Array.from(stageEl.querySelectorAll<Element>('[data-collab-arc-id]'))) {
      const arcId =
        (grp as HTMLElement).dataset?.collabArcId ?? grp.getAttribute('data-collab-arc-id') ?? ''
      if (targetArcIds.has(arcId)) {
        grp.classList.add('is-spotlight-target')
      } else {
        grp.classList.add('is-spotlight-dimmed')
      }
    }
    for (const chip of Array.from(stageEl.querySelectorAll<HTMLElement>('[data-collab-offpage-owner]'))) {
      const ownerId = chip.dataset.collabOffpageOwner
      if (!ownerId || !litSet.has(ownerId)) {
        chip.classList.add('is-spotlight-dimmed')
      }
    }

    if (connectedRailArcs.length > 0) {
      // Render connected same-page arcs on the under-card rail (including overflowed arcs!)
      const svg = this.createSpotlightArcsSvg(
        connectedRailArcs,
        stageRect.width,
        stageRect.height,
        theme
      )
      stageEl.appendChild(svg)
      this.overlaySvg = svg

      if (msg) {
        const firstLeaf = stageEl.querySelector<HTMLElement>('.bf-leaf')
        const leafTopY =
          firstLeaf && stageRect.height > 0
            ? Math.round(firstLeaf.getBoundingClientRect().top - stageRect.top)
            : null
        const pill = this.createTopicSummaryPill({
          arc: connectedRailArcs[0],
          stageW: stageRect.width,
          stageH: stageRect.height,
          leafTopY,
          theme,
          msg,
          onOpenSquad,
          onFocusPeerCollab
        })
        stageEl.appendChild(pill)
        this.topicPill = pill
      }
    } else if (geom.beams.length > 0) {
      // Legacy fallback when collabRail is not provided (e.g. group drill-down or unit tests)
      const svg = svgEl('svg')
      svg.setAttribute('class', 'bf-spotlight-svg')
      svg.setAttribute('viewBox', `0 0 ${Math.round(stageRect.width)} ${Math.round(stageRect.height)}`)
      svg.setAttribute('aria-hidden', 'true')

      for (const beam of geom.beams) {
        const base = svgEl('path')
        base.setAttribute('class', 'bf-spotlight-base')
        base.setAttribute('d', beam.d)
        svg.appendChild(base)

        const flow = svgEl('path')
        flow.setAttribute(
          'class',
          `bf-spotlight-flow${beam.animated ? ' is-animated' : ''}`
        )
        flow.setAttribute('d', beam.d)
        svg.appendChild(flow)

        const dot = svgEl('circle')
        dot.setAttribute('class', 'bf-spotlight-dot')
        dot.setAttribute('cx', String(beam.x2))
        dot.setAttribute('cy', String(beam.y2))
        dot.setAttribute('r', '3')
        svg.appendChild(dot)
      }
      stageEl.appendChild(svg)
      this.overlaySvg = svg
    }

    // Off-viewport directional micro-capsules anchored to source card top edge
    const srcRect = cardRects.get(sourceBotId)
    if (geom.offscreenCapsules.length > 0 && srcRect) {
      const box = el('div', 'bf-spotlight-offscreen')
      const topY = Math.max(4, srcRect.y - 24)
      const leftX = Math.max(
        6,
        Math.min(stageRect.width - 130, srcRect.x + srcRect.w / 2 - 58)
      )
      box.style.left = `${Math.round(leftX)}px`
      box.style.top = `${Math.round(topY)}px`

      for (const cap of geom.offscreenCapsules.slice(0, 2)) {
        const pill = el('button', 'bf-spotlight-capsule', `${cap.arrow} ${cap.label}`)
        pill.type = 'button'
        pill.addEventListener('click', (e) => {
          e.stopPropagation()
          const targetLead = indicator.primarySquadLeadId
          this.clear()
          if (targetLead) onOpenSquad(targetLead)
        })
        box.appendChild(pill)
      }
      box.addEventListener('pointerenter', () => this.cancelClearTimer())
      box.addEventListener('focusin', () => this.cancelClearTimer())
      box.addEventListener('pointerleave', (e) => this.scheduleClear(e.relatedTarget))
      box.addEventListener('focusout', (e) => this.scheduleClear(e.relatedTarget))
      stageEl.appendChild(box)
      this.capsuleBox = box
    }
  }

  getActiveSourceBotId(): string | null {
    return this.activeSourceBotId
  }

  getActiveArcId(): string | null {
    return this.activeArcId
  }
}

type SquadSubPopover =
  | { kind: 'topic-picker'; helperBotId: string; anchorX: number; anchorY: number }
  | { kind: 'lead-pivot'; helperBotId: string; anchorX: number; anchorY: number }
  | { kind: 'overflow-helpers'; anchorX: number; anchorY: number }

function escapeAttr(value: string): string {
  if (typeof CSS !== 'undefined' && typeof CSS.escape === 'function') {
    return CSS.escape(value)
  }
  return value.replace(/["\\]/g, '\\$&')
}

export class SquadStageController {
  private readonly callbacks: SquadStageCallbacks
  private selectedLeadBotId: string | null = null
  private focusedHelperBotId: string | null = null
  private viewLayoutMode: 'orbit' | 'list' = 'orbit'
  private subPopover: SquadSubPopover | null = null
  private subPopoverNeedsFocus = false
  private subPopoverReturnSelector: string | null = null
  private pendingSubPopoverFocusSelector: string | null = null
  private pendingFocusLeadId: string | null = null
  private lastNodePositions = new Map<string, Point2D>()
  private pendingPivotFrom: Map<string, Point2D> | null = null

  constructor(callbacks: SquadStageCallbacks) {
    this.callbacks = callbacks
  }

  getSelectedLeadBotId(): string | null {
    return this.selectedLeadBotId
  }

  getViewLayoutMode(): 'orbit' | 'list' {
    return this.viewLayoutMode
  }

  setViewLayoutMode(mode: 'orbit' | 'list'): void {
    this.viewLayoutMode = mode
    this.subPopover = null
    this.subPopoverNeedsFocus = false
    this.subPopoverReturnSelector = null
  }

  selectLeadBot(leadBotId: string | null, capturePositions = false): void {
    if (capturePositions && this.lastNodePositions.size > 0) {
      this.pendingPivotFrom = new Map(this.lastNodePositions)
    } else {
      this.pendingPivotFrom = null
    }
    this.selectedLeadBotId = leadBotId
    this.focusedHelperBotId = null
    this.subPopover = null
    this.subPopoverNeedsFocus = false
    this.subPopoverReturnSelector = null
    this.callbacks.onSelectedLeadChanged?.(leadBotId)
  }

  closeSubPopover(restoreFocus = false): boolean {
    if (!this.subPopover) return false
    this.subPopover = null
    this.subPopoverNeedsFocus = false
    if (restoreFocus && this.subPopoverReturnSelector) {
      this.pendingSubPopoverFocusSelector = this.subPopoverReturnSelector
    }
    this.subPopoverReturnSelector = null
    return true
  }

  private flushPendingSubPopoverFocus(root: HTMLElement): void {
    if (!this.pendingSubPopoverFocusSelector) return
    const selector = this.pendingSubPopoverFocusSelector
    this.pendingSubPopoverFocusSelector = null
    requestAnimationFrame(() => {
      if (typeof root.querySelector === 'function') {
        root.querySelector<HTMLElement>(selector)?.focus()
      }
    })
  }

  hasSubPopover(): boolean {
    return this.subPopover !== null
  }

  /**
   * Builds the complete Layer 2 Solar System Squad Stage element (strictly <= 1 squad mounted in DOM).
   */
  buildStageElement(options: {
    graph: SquadGraph
    width: number
    height: number
    msg: UiMessages
    onRequestRerender: () => void
  }): HTMLElement {
    const { graph, width, height, msg, onRequestRerender } = options
    const wrapper = el('section', 'bf-squad-view')
    wrapper.style.height = `${height}px`

    if (graph.squads.length === 0) {
      this.selectedLeadBotId = null
      this.lastNodePositions.clear()
      const empty = el('div', 'bf-squad-empty')
      const icon = el('div', 'bf-squad-empty-ring')
      icon.setAttribute('aria-hidden', 'true')
      empty.appendChild(icon)
      empty.appendChild(el('div', 'bf-squad-empty-title', msg.squadEmptyTitle))
      empty.appendChild(el('div', 'bf-squad-empty-sub', msg.squadEmptySubtitle))
      wrapper.appendChild(empty)
      return wrapper
    }

    // Resolve active squad (keep selected lead if still present, else pick top-ranked squad)
    const activeSquad =
      (this.selectedLeadBotId ? graph.squadByLeadId.get(this.selectedLeadBotId) : undefined) ??
      graph.squads[0]
    this.selectedLeadBotId = activeSquad.leadBot.id

    const isNarrow = width <= SQUAD_NARROW_LIST_BREAKPOINT_PX
    const useCompactList = isNarrow && this.viewLayoutMode === 'list'

    // 1. Top Lead-Bot Quick Switcher Pill Bar (horizontal scroll, roving tabindex + ArrowLeft/ArrowRight)
    const headerBar = el('div', 'bf-squad-header-bar')
    const switcher = el('div', 'bf-squad-switcher')
    switcher.setAttribute('role', 'tablist')
    switcher.setAttribute('aria-label', msg.squadSwitcherAriaLabel)

    const isCvd = this.callbacks.isCvdTheme?.() ?? false
    const pillEls: HTMLButtonElement[] = []
    for (let i = 0; i < graph.squads.length; i += 1) {
      const squad = graph.squads[i]
      const isSelected = squad.leadBot.id === activeSquad.leadBot.id
      const pill = el(
        'button',
        `bf-squad-pill bf-squad-slot--${squad.colorSlot}${isSelected ? ' is-selected' : ''}${squad.hasActiveCollab ? '' : ' is-recent-only'}`
      )
      pill.type = 'button'
      pill.setAttribute('role', 'tab')
      pill.setAttribute('aria-selected', String(isSelected))
      pill.tabIndex = isSelected ? 0 : -1
      pill.dataset.squadLeadId = squad.leadBot.id

      if (isCvd) {
        pill.appendChild(
          el(
            'span',
            `bf-squad-cvd-glyph bf-squad-fg--${squad.colorSlot}`,
            `${SQUAD_CVD_SHAPES[squad.colorSlot]} ${SQUAD_CVD_TAGS[squad.colorSlot]}`
          )
        )
      } else {
        pill.appendChild(el('span', `bf-squad-pill-dot bf-squad-dot--${squad.colorSlot}`))
      }
      pill.appendChild(el('span', 'bf-squad-pill-name', squad.leadBot.name))
      pill.appendChild(el('span', 'bf-squad-pill-count', String(squad.satellites.length)))
      pill.addEventListener('click', () => {
        if (squad.leadBot.id === this.selectedLeadBotId) return
        this.selectLeadBot(squad.leadBot.id, true)
        onRequestRerender()
      })
      switcher.appendChild(pill)
      pillEls.push(pill)
    }

    switcher.addEventListener('keydown', (e) => {
      if (graph.squads.length <= 1) return
      const curIdx = Math.max(
        0,
        graph.squads.findIndex((s) => s.leadBot.id === this.selectedLeadBotId)
      )
      let nextIdx = -1
      if (e.key === 'ArrowRight') {
        nextIdx = (curIdx + 1) % graph.squads.length
      } else if (e.key === 'ArrowLeft') {
        nextIdx = (curIdx - 1 + graph.squads.length) % graph.squads.length
      } else if (e.key === 'Home') {
        nextIdx = 0
      } else if (e.key === 'End') {
        nextIdx = graph.squads.length - 1
      }
      if (nextIdx >= 0 && nextIdx !== curIdx) {
        e.preventDefault()
        const targetLeadId = graph.squads[nextIdx].leadBot.id
        this.pendingFocusLeadId = targetLeadId
        this.selectLeadBot(targetLeadId, true)
        onRequestRerender()
      }
    })

    if (this.pendingFocusLeadId) {
      const targetId = this.pendingFocusLeadId
      this.pendingFocusLeadId = null
      const match = pillEls.find((p) => p.dataset.squadLeadId === targetId)
      if (match) {
        requestAnimationFrame(() => match.focus())
      }
    }

    headerBar.appendChild(switcher)

    if (isNarrow) {
      const toggleBtn = el(
        'button',
        `bf-squad-view-toggle${useCompactList ? ' is-list' : ''}`,
        useCompactList ? msg.squadViewOrbit : msg.squadViewList
      )
      toggleBtn.type = 'button'
      toggleBtn.dataset.squadViewToggle = '1'
      toggleBtn.setAttribute('aria-label', msg.squadViewToggleAriaLabel)
      toggleBtn.setAttribute('aria-pressed', String(useCompactList))
      toggleBtn.addEventListener('click', () => {
        this.setViewLayoutMode(useCompactList ? 'orbit' : 'list')
        onRequestRerender()
      })
      headerBar.appendChild(toggleBtn)
    }
    wrapper.appendChild(headerBar)

    if (useCompactList) {
      wrapper.appendChild(this.buildCompactListStage(activeSquad, graph, width, height, msg, onRequestRerender))
      this.flushPendingSubPopoverFocus(wrapper)
      return wrapper
    }

    // 2. Solar Orbit Stage: flex: 1 1 auto (min-height 240px) removes 336px hard cap so .bf-squad-summary anchors flush to bottom
    const switcherH = 38
    const summaryH = 44
    const orbitH = Math.max(240, height - switcherH - summaryH)
    const layout = computeSquadOrbitLayout(width, orbitH, activeSquad)

    const orbitStage = el('div', `bf-squad-orbit bf-squad-slot--${activeSquad.colorSlot}`)
    orbitStage.addEventListener('click', (e) => {
      const target = e.target as HTMLElement | null
      if (this.subPopover && target && !target.closest('.bf-squad-popover')) {
        this.subPopover = null
        onRequestRerender()
      }
    })

    // Reference subtle static orbit ring + energy flow beams (0 SMIL!)
    const svg = svgEl('svg')
    svg.setAttribute('class', 'bf-squad-svg')
    svg.setAttribute('viewBox', `0 0 ${layout.stageWidth} ${layout.stageHeight}`)
    svg.setAttribute('aria-hidden', 'true')

    const orbitGuide = svgEl('circle')
    orbitGuide.setAttribute('class', 'bf-squad-orbit-guide')
    orbitGuide.setAttribute('cx', String(layout.centerX))
    orbitGuide.setAttribute('cy', String(layout.centerY))
    orbitGuide.setAttribute('r', String(layout.orbitRadius))
    svg.appendChild(orbitGuide)

    for (const beam of layout.beams) {
      if (beam.flowKind === 'helper_to_lead') {
        const rail = svgEl('line')
        rail.setAttribute('class', 'bf-squad-beam-rail bf-squad-beam-rail--waiting')
        rail.setAttribute('x1', String(beam.x1))
        rail.setAttribute('y1', String(beam.y1))
        rail.setAttribute('x2', String(beam.x2))
        rail.setAttribute('y2', String(beam.y2))
        svg.appendChild(rail)

        const flow = svgEl('line')
        flow.setAttribute(
          'class',
          `bf-squad-beam bf-squad-beam--in${beam.animated ? ' is-animated' : ''}`
        )
        flow.setAttribute('x1', String(beam.x1))
        flow.setAttribute('y1', String(beam.y1))
        flow.setAttribute('x2', String(beam.x2))
        flow.setAttribute('y2', String(beam.y2))
        svg.appendChild(flow)
      } else if (beam.flowKind === 'lead_to_helper') {
        const rail = svgEl('line')
        rail.setAttribute(
          'class',
          `bf-squad-beam-rail bf-squad-beam-rail--slot-${beam.colorSlot}`
        )
        rail.setAttribute('x1', String(beam.x1))
        rail.setAttribute('y1', String(beam.y1))
        rail.setAttribute('x2', String(beam.x2))
        rail.setAttribute('y2', String(beam.y2))
        svg.appendChild(rail)

        const flow = svgEl('line')
        flow.setAttribute(
          'class',
          `bf-squad-beam bf-squad-beam--out bf-squad-stroke--${beam.colorSlot}${beam.animated ? ' is-animated' : ''}`
        )
        if (isCvd && SQUAD_CVD_DASH[beam.colorSlot] !== 'none') {
          flow.setAttribute('stroke-dasharray', SQUAD_CVD_DASH[beam.colorSlot])
        }
        flow.setAttribute('x1', String(beam.x1))
        flow.setAttribute('y1', String(beam.y1))
        flow.setAttribute('x2', String(beam.x2))
        flow.setAttribute('y2', String(beam.y2))
        svg.appendChild(flow)
      } else if (beam.flowKind === 'needs_you') {
        const flow = svgEl('line')
        flow.setAttribute(
          'class',
          `bf-squad-beam bf-squad-beam--amber${beam.animated ? ' is-animated' : ''}`
        )
        flow.setAttribute('x1', String(beam.x1))
        flow.setAttribute('y1', String(beam.y1))
        flow.setAttribute('x2', String(beam.x2))
        flow.setAttribute('y2', String(beam.y2))
        svg.appendChild(flow)
      } else {
        const line = svgEl('line')
        line.setAttribute('class', 'bf-squad-beam bf-squad-beam--static')
        line.setAttribute('x1', String(beam.x1))
        line.setAttribute('y1', String(beam.y1))
        line.setAttribute('x2', String(beam.x2))
        line.setAttribute('y2', String(beam.y2))
        svg.appendChild(line)
      }
    }
    orbitStage.appendChild(svg)

    // Summary bar ref updated on satellite hover/focus without re-rendering whole orbit
    const summaryBar = el('div', 'bf-squad-summary')
    const renderSummaryFor = (sat: SquadSatellite | null) => {
      this.populateSummaryBar(summaryBar, activeSquad, sat, msg)
    }

    const nextPositions = new Map<string, Point2D>()
    const pivotElements = new Map<string, HTMLElement>()

    // Central Lead Core (66-68px avatar + dual slow-rotating dashed rings via CSS transform)
    const leadBot = activeSquad.leadBot
    const coreWrap = el(
      'div',
      `bf-squad-core-wrap bf-squad-core--${leadBot.state} bf-squad-slot--${activeSquad.colorSlot}`
    )
    coreWrap.style.left = `${layout.centerX}px`
    coreWrap.style.top = `${layout.centerY}px`
    coreWrap.dataset.botId = leadBot.id
    nextPositions.set(leadBot.id, { x: layout.centerX, y: layout.centerY })
    pivotElements.set(leadBot.id, coreWrap)

    const outerRing = el('span', 'bf-squad-ring bf-squad-ring--outer')
    outerRing.setAttribute('aria-hidden', 'true')
    const innerRing = el('span', 'bf-squad-ring bf-squad-ring--inner')
    innerRing.setAttribute('aria-hidden', 'true')
    coreWrap.appendChild(outerRing)
    coreWrap.appendChild(innerRing)

    const coreBtn = el('button', 'bf-squad-core-btn')
    coreBtn.type = 'button'
    coreBtn.style.width = `${layout.coreDiameter}px`
    coreBtn.style.height = `${layout.coreDiameter}px`
    coreBtn.title = msg.squadCoreTooltip(leadBot.name)
    coreBtn.setAttribute('aria-label', msg.squadCoreTooltip(leadBot.name))
    const coreAvatar = el('div', 'bf-squad-avatar-slot')
    coreAvatar.dataset.avatarBot = leadBot.id
    this.callbacks.populateAvatarSlot(coreAvatar, leadBot)
    coreBtn.appendChild(coreAvatar)
    coreBtn.addEventListener('click', (e) => {
      e.stopPropagation()
      this.callbacks.onOpenBotDetail(leadBot, coreBtn)
    })
    coreWrap.appendChild(coreBtn)
    coreWrap.appendChild(el('div', 'bf-squad-core-name', leadBot.name))
    orbitStage.appendChild(coreWrap)

    // Satellites (max 6 visible; 6th becomes +N overflow if >6)
    const defaultSat =
      activeSquad.satellites.find((s) => s.helperBot.id === this.focusedHelperBotId) ??
      activeSquad.satellites[0] ??
      null

    for (const node of layout.nodes) {
      if (node.kind === 'overflow') {
        const ovWrap = el('div', 'bf-squad-sat-wrap bf-squad-sat-wrap--overflow')
        ovWrap.style.left = `${node.cx}px`
        ovWrap.style.top = `${node.cy}px`

        const ovBtn = el('button', 'bf-squad-overflow-btn', `+${node.overflowCount ?? 1}`)
        ovBtn.type = 'button'
        ovBtn.dataset.squadOverflow = '1'
        ovBtn.title = msg.squadOverflowTitle
        ovBtn.setAttribute('aria-label', msg.squadOverflowTitle)
        ovBtn.addEventListener('click', (e) => {
          e.stopPropagation()
          this.subPopoverReturnSelector = '[data-squad-overflow="1"]'
          this.subPopoverNeedsFocus = true
          this.subPopover = {
            kind: 'overflow-helpers',
            anchorX: node.cx,
            anchorY: node.cy
          }
          onRequestRerender()
        })
        ovWrap.appendChild(ovBtn)
        orbitStage.appendChild(ovWrap)
        continue
      }

      const sat = node.satellite!
      const helper = sat.helperBot
      const satWrap = el(
        'div',
        `bf-squad-sat-wrap bf-squad-sat--${helper.state}${sat.hasPending ? ' is-pending' : ' is-recent'}`
      )
      satWrap.style.left = `${node.cx}px`
      satWrap.style.top = `${node.cy}px`
      satWrap.dataset.botId = helper.id
      nextPositions.set(helper.id, { x: node.cx, y: node.cy })
      pivotElements.set(helper.id, satWrap)

      const satBtn = el('button', 'bf-squad-sat-btn')
      satBtn.type = 'button'
      satBtn.dataset.squadSatId = helper.id
      satBtn.title = msg.squadSatelliteTooltip(helper.name)
      satBtn.setAttribute('aria-label', msg.squadSatelliteTooltip(helper.name))

      // Split-Ring SVG around 48px satellite avatar (dual-encoded multi-lead ring)
      const ringSvg = svgEl('svg')
      ringSvg.setAttribute('class', 'bf-split-ring')
      ringSvg.setAttribute('viewBox', '0 0 56 56')
      ringSvg.setAttribute('aria-hidden', 'true')
      const arcs = computeSplitRingArcs(sat.allLeadSlots, 25.5)
      for (const arc of arcs) {
        const circle = svgEl('circle')
        circle.setAttribute('class', `bf-split-ring-arc bf-squad-stroke--${arc.colorSlot}`)
        circle.setAttribute('cx', '28')
        circle.setAttribute('cy', '28')
        circle.setAttribute('r', '25.5')
        circle.setAttribute('stroke-dasharray', arc.dashArray)
        circle.setAttribute('stroke-dashoffset', String(arc.dashOffset))
        ringSvg.appendChild(circle)
      }
      satBtn.appendChild(ringSvg)

      const satAvatar = el('div', 'bf-squad-avatar-slot bf-squad-avatar-slot--sat')
      satAvatar.dataset.avatarBot = helper.id
      this.callbacks.populateAvatarSlot(satAvatar, helper)
      satBtn.appendChild(satAvatar)

      // Live helper status micro-dot on bottom-right of satellite circle
      if (helper.state !== 'idle') {
        const stateDot = el('span', `bf-squad-state-dot bf-squad-state-dot--${helper.state}`)
        stateDot.setAttribute('aria-hidden', 'true')
        satBtn.appendChild(stateDot)
      }

      satBtn.addEventListener('pointerenter', () => {
        this.focusedHelperBotId = helper.id
        renderSummaryFor(sat)
      })
      satBtn.addEventListener('focus', () => {
        this.focusedHelperBotId = helper.id
        renderSummaryFor(sat)
      })
      satBtn.addEventListener('click', (e) => {
        e.stopPropagation()
        if (sat.edges.length >= 2) {
          this.subPopoverReturnSelector = `[data-squad-sat-id="${escapeAttr(helper.id)}"]`
          this.subPopoverNeedsFocus = true
          this.subPopover = {
            kind: 'topic-picker',
            helperBotId: helper.id,
            anchorX: node.cx,
            anchorY: node.cy
          }
          onRequestRerender()
        } else {
          const edge = sat.edges[0]
          this.callbacks.onFocusPeerCollab(helper.id, edge?.targetChatId, edge?.topicShort)
        }
      })

      satWrap.appendChild(satBtn)

      // Top-right Other-Lead Micro-Avatar Corner Badge (20x20px visual, 24x24px hit area, Orbital Pivot!)
      if (sat.otherLeadRefs.length === 1) {
        const other = sat.otherLeadRefs[0]
        const otherLeadBot = graph.squadByLeadId.get(other.leadBotId)?.leadBot
        const pivotBtn = el(
          'button',
          `bf-squad-pivot-badge bf-squad-slot--${other.colorSlot}`
        )
        pivotBtn.type = 'button'
        pivotBtn.title = msg.squadPivotTooltip(other.leadBotName)
        pivotBtn.setAttribute('aria-label', msg.squadPivotTooltip(other.leadBotName))
        pivotBtn.dataset.pivotLeadId = other.leadBotId

        if (otherLeadBot) {
          const miniSlot = el('span', 'bf-squad-pivot-avatar')
          miniSlot.dataset.avatarBot = otherLeadBot.id
          this.callbacks.populateAvatarSlot(miniSlot, otherLeadBot)
          pivotBtn.appendChild(miniSlot)
        } else {
          pivotBtn.textContent = shortenPeerBotName(other.leadBotName).slice(0, 2)
        }

        pivotBtn.addEventListener('click', (e) => {
          e.stopPropagation()
          this.selectLeadBot(other.leadBotId, true)
          onRequestRerender()
        })
        satWrap.appendChild(pivotBtn)
      } else if (sat.otherLeadRefs.length >= 2) {
        const multiBtn = el('button', 'bf-squad-pivot-badge bf-squad-pivot-badge--multi')
        multiBtn.type = 'button'
        multiBtn.dataset.squadPivotHelperId = helper.id
        multiBtn.title = msg.squadMultiLeadTooltip(sat.otherLeadRefs.length)
        multiBtn.setAttribute('aria-label', msg.squadMultiLeadTooltip(sat.otherLeadRefs.length))
        multiBtn.appendChild(el('span', 'bf-squad-pivot-plus', `+${sat.otherLeadRefs.length}`))
        const dotRow = el('span', 'bf-squad-pivot-dots')
        for (const ref of sat.otherLeadRefs.slice(0, 3)) {
          if (isCvd) {
            dotRow.appendChild(
              el('span', `bf-squad-cvd-mini bf-squad-fg--${ref.colorSlot}`, SQUAD_CVD_SHAPES[ref.colorSlot])
            )
          } else {
            dotRow.appendChild(el('span', `bf-squad-mini-dot bf-squad-dot--${ref.colorSlot}`))
          }
        }
        multiBtn.appendChild(dotRow)
        multiBtn.addEventListener('click', (e) => {
          e.stopPropagation()
          this.subPopoverReturnSelector = `[data-squad-pivot-helper-id="${escapeAttr(helper.id)}"]`
          this.subPopoverNeedsFocus = true
          this.subPopover = {
            kind: 'lead-pivot',
            helperBotId: helper.id,
            anchorX: node.cx,
            anchorY: node.cy
          }
          onRequestRerender()
        })
        satWrap.appendChild(multiBtn)
      }

      const satNameEl = el('div', 'bf-squad-sat-name', helper.name)
      satNameEl.style.maxWidth = `${layout.satelliteLabelMaxWidth}px`
      satWrap.appendChild(satNameEl)
      orbitStage.appendChild(satWrap)
    }

    // Inline Sub-Popovers (Topic Quick-Pick, Multi-Lead Pivot, +N Overflow Helpers)
    if (this.subPopover) {
      const pop = this.buildSubPopover(activeSquad, layout, msg, onRequestRerender)
      if (pop) orbitStage.appendChild(pop)
    }

    wrapper.appendChild(orbitStage)

    // 3. Bottom Summary Bar (44px)
    renderSummaryFor(defaultSat)
    wrapper.appendChild(summaryBar)

    // Apply Orbital Pivot FLIP animation (420ms cubic-bezier(0.22,1,0.36,1)) for shared nodes
    const prevPositions = this.pendingPivotFrom
    this.pendingPivotFrom = null
    this.lastNodePositions = nextPositions

    if (prevPositions && prevPositions.size > 0) {
      this.applyOrbitalPivotTransition(orbitStage, prevPositions, nextPositions, pivotElements)
    }

    this.flushPendingSubPopoverFocus(wrapper)
    return wrapper
  }

  private applyOrbitalPivotTransition(
    orbitStage: HTMLElement,
    prevPositions: ReadonlyMap<string, Point2D>,
    nextPositions: ReadonlyMap<string, Point2D>,
    elements: ReadonlyMap<string, HTMLElement>
  ): void {
    if (this.callbacks.prefersReducedMotion()) {
      orbitStage.classList.add('is-pivot-fade')
      requestAnimationFrame(() => {
        orbitStage.classList.remove('is-pivot-fade')
      })
      return
    }

    const deltas = computeOrbitalPivotDeltas(prevPositions, nextPositions)
    if (deltas.size === 0) return

    const animatedNodes: HTMLElement[] = []
    for (const [botId, { dx, dy }] of deltas) {
      const node = elements.get(botId)
      if (!node) continue
      node.style.transition = 'none'
      node.style.willChange = 'transform'
      node.style.transform = `translate3d(calc(-50% + ${dx}px), calc(-50% + ${dy}px), 0)`
      animatedNodes.push(node)
    }

    if (animatedNodes.length === 0) return

    requestAnimationFrame(() => {
      // Trigger single reflow then animate to target orbital slots
      void orbitStage.offsetWidth
      for (const node of animatedNodes) {
        node.style.transition = `transform ${ORBITAL_PIVOT_DURATION_MS}ms cubic-bezier(0.22, 1, 0.36, 1)`
        node.style.transform = 'translate3d(-50%, -50%, 0)'
        const cleanup = () => {
          node.style.willChange = ''
          node.style.transition = ''
          node.style.transform = ''
        }
        node.addEventListener('transitionend', cleanup, { once: true })
        setTimeout(cleanup, ORBITAL_PIVOT_DURATION_MS + 60)
      }
    })
  }

  private populateSummaryBar(
    bar: HTMLElement,
    squad: SquadModel,
    sat: SquadSatellite | null,
    msg: UiMessages
  ): void {
    bar.replaceChildren()
    if (!sat) return

    const left = el('div', 'bf-squad-summary-main')
    const statusText = sat.hasPending ? msg.squadStatusPending : msg.squadStatusRecent
    const badgeCls =
      sat.flowKind === 'needs_you'
        ? 'bf-badge--amber'
        : sat.flowKind === 'helper_to_lead'
          ? 'bf-badge--waiting'
          : sat.hasPending
            ? 'bf-badge--blue'
            : 'bf-badge--planned'
    left.appendChild(el('span', `bf-squad-summary-pill ${badgeCls}`, statusText))

    const topicText =
      sat.primaryTopic ||
      (sat.flowKind === 'needs_you'
        ? msg.squadSummaryHelperNeedsYou(sat.helperBot.name)
        : sat.flowKind === 'helper_to_lead'
          ? msg.squadSummaryLeadWaiting(sat.helperBot.name)
          : sat.hasPending
            ? msg.squadSummaryActiveCollab(sat.helperBot.name)
            : msg.squadSummaryRecentCollab(sat.helperBot.name))

    const titleEl = el(
      'span',
      'bf-squad-summary-topic',
      `${shortenPeerBotName(sat.helperBot.name)} · ${topicText}`
    )
    titleEl.title = `${sat.helperBot.name}: ${topicText}`
    left.appendChild(titleEl)

    const jumpBtn = el('button', 'bf-squad-summary-cta', msg.squadSummaryJumpHint)
    jumpBtn.type = 'button'
    jumpBtn.addEventListener('click', () => {
      const edge = sat.edges[0]
      this.callbacks.onFocusPeerCollab(sat.helperBot.id, edge?.targetChatId, edge?.topicShort)
    })

    bar.appendChild(left)
    bar.appendChild(jumpBtn)
    bar.dataset.leadId = squad.leadBot.id
  }

  private buildCompactListStage(
    squad: SquadModel,
    graph: SquadGraph,
    width: number,
    height: number,
    msg: UiMessages,
    onRequestRerender: () => void
  ): HTMLElement {
    const listStage = el('div', 'bf-squad-list-stage')
    listStage.style.height = `${Math.max(200, height - 38)}px`

    // Lead Bot header card (click opens 3D detail back card; data-bot-id enables Ghost Slot sync & focus return)
    const leadBtn = el('button', `bf-squad-list-lead bf-squad-slot--${squad.colorSlot}`)
    leadBtn.type = 'button'
    leadBtn.dataset.botId = squad.leadBot.id
    leadBtn.title = msg.squadCoreTooltip(squad.leadBot.name)
    const leadAv = el('span', 'bf-detail-mini-avatar')
    leadAv.dataset.avatarBot = squad.leadBot.id
    this.callbacks.populateAvatarSlot(leadAv, squad.leadBot)
    leadBtn.appendChild(leadAv)
    const leadInfo = el('span', 'bf-squad-list-lead-info')
    leadInfo.appendChild(el('span', 'bf-squad-list-lead-name', squad.leadBot.name))
    leadInfo.appendChild(el('span', 'bf-squad-list-lead-meta', `${squad.satellites.length}`))
    leadBtn.appendChild(leadInfo)
    leadBtn.addEventListener('click', () => {
      if (hasActiveTextSelection()) return
      this.callbacks.onOpenBotDetail(squad.leadBot, leadBtn)
    })
    listStage.appendChild(leadBtn)

    // Helper satellite rows (zero label overlap, shows all satellites cleanly)
    const rows = el('div', 'bf-squad-list-rows')
    for (const sat of squad.satellites) {
      const helper = sat.helperBot
      const rowWrap = el('div', `bf-squad-list-row${sat.hasPending ? ' is-pending' : ' is-recent'}`)
      const mainBtn = el('button', 'bf-squad-list-row-btn')
      mainBtn.type = 'button'
      mainBtn.dataset.listHelperId = helper.id
      mainBtn.title = msg.squadSatelliteTooltip(helper.name)

      const av = el('span', 'bf-detail-mini-avatar')
      av.dataset.avatarBot = helper.id
      this.callbacks.populateAvatarSlot(av, helper)
      mainBtn.appendChild(av)

      const textCol = el('span', 'bf-squad-list-text')
      const topLine = el('span', 'bf-squad-list-top')
      topLine.appendChild(el('span', 'bf-squad-list-name', helper.name))
      const statusCls =
        sat.flowKind === 'needs_you'
          ? 'bf-badge--amber'
          : sat.flowKind === 'helper_to_lead'
            ? 'bf-badge--waiting'
            : sat.hasPending
              ? 'bf-badge--blue'
              : 'bf-badge--planned'
      topLine.appendChild(
        el('span', `bf-squad-summary-pill ${statusCls}`, sat.hasPending ? msg.squadStatusPending : msg.squadStatusRecent)
      )
      textCol.appendChild(topLine)

      const topicText =
        sat.primaryTopic ||
        (sat.hasPending ? msg.squadSummaryActiveCollab(helper.name) : msg.squadSummaryRecentCollab(helper.name))
      textCol.appendChild(el('span', 'bf-squad-list-topic', topicText))
      mainBtn.appendChild(textCol)
      mainBtn.appendChild(el('span', 'bf-detail-row-arrow', '↗'))

      mainBtn.addEventListener('click', () => {
        if (hasActiveTextSelection()) return
        if (sat.edges.length >= 2) {
          this.subPopoverReturnSelector = `[data-list-helper-id="${escapeAttr(helper.id)}"]`
          this.subPopoverNeedsFocus = true
          this.subPopover = {
            kind: 'topic-picker',
            helperBotId: helper.id,
            anchorX: Math.round(width / 2),
            anchorY: 72
          }
          onRequestRerender()
        } else {
          const edge = sat.edges[0]
          this.callbacks.onFocusPeerCollab(helper.id, edge?.targetChatId, edge?.topicShort)
        }
      })
      rowWrap.appendChild(mainBtn)

      if (sat.otherLeadRefs.length > 0) {
        const firstRef = sat.otherLeadRefs[0]
        const pivotBtn = el('button', `bf-squad-list-pivot bf-squad-slot--${firstRef.colorSlot}`, '✦')
        pivotBtn.type = 'button'
        pivotBtn.dataset.listPivotId = helper.id
        pivotBtn.title =
          sat.otherLeadRefs.length === 1
            ? msg.squadPivotTooltip(firstRef.leadBotName)
            : msg.squadMultiLeadTooltip(sat.otherLeadRefs.length)
        pivotBtn.setAttribute('aria-label', pivotBtn.title)
        pivotBtn.addEventListener('click', (e) => {
          e.stopPropagation()
          if (sat.otherLeadRefs.length === 1) {
            this.selectLeadBot(firstRef.leadBotId, false)
            onRequestRerender()
          } else {
            this.subPopoverReturnSelector = `[data-list-pivot-id="${escapeAttr(helper.id)}"]`
            this.subPopoverNeedsFocus = true
            this.subPopover = {
              kind: 'lead-pivot',
              helperBotId: helper.id,
              anchorX: Math.round(width / 2),
              anchorY: 72
            }
            onRequestRerender()
          }
        })
        rowWrap.appendChild(pivotBtn)
      }
      rows.appendChild(rowWrap)
    }
    listStage.appendChild(rows)

    if (this.subPopover) {
      const pseudoLayout = computeSquadOrbitLayout(width, Math.max(220, height - 38), squad)
      const pop = this.buildSubPopover(squad, pseudoLayout, msg, onRequestRerender)
      if (pop) listStage.appendChild(pop)
    }

    // Keep graph referenced for future extensions without unused warning
    void graph
    return listStage
  }

  private buildSubPopover(
    squad: SquadModel,
    layout: SquadOrbitLayout,
    msg: UiMessages,
    onRequestRerender: () => void
  ): HTMLElement | null {
    const pop = this.subPopover
    if (!pop) return null

    const box = el('div', 'bf-popover bf-squad-popover')
    box.setAttribute('role', 'menu')
    box.tabIndex = -1
    const left = Math.max(8, Math.min(layout.stageWidth - 208, pop.anchorX - 96))
    const maxPopH = Math.max(96, layout.stageHeight - 16)
    const estPopH = Math.min(184, maxPopH)
    const top = Math.max(8, Math.min(layout.stageHeight - estPopH - 8, pop.anchorY + 18))
    box.style.left = `${Math.round(left)}px`
    box.style.top = `${Math.round(top)}px`

    box.addEventListener('keydown', (e) => {
      const items = Array.from(
        box.querySelectorAll<HTMLButtonElement>('.bf-menu-item:not([disabled])')
      )
      if (e.key === 'Escape') {
        e.preventDefault()
        e.stopPropagation()
        this.closeSubPopover(true)
        onRequestRerender()
        return
      }
      if (items.length === 0) return
      const activeIdx = items.indexOf(document.activeElement as HTMLButtonElement)
      if (e.key === 'ArrowDown') {
        e.preventDefault()
        items[(activeIdx + 1 + items.length) % items.length]?.focus()
      } else if (e.key === 'ArrowUp') {
        e.preventDefault()
        items[(activeIdx - 1 + items.length) % items.length]?.focus()
      } else if (e.key === 'Home') {
        e.preventDefault()
        items[0]?.focus()
      } else if (e.key === 'End') {
        e.preventDefault()
        items[items.length - 1]?.focus()
      }
    })

    const finalizeBox = () => {
      if (this.subPopoverNeedsFocus) {
        this.subPopoverNeedsFocus = false
        requestAnimationFrame(() => {
          const first = box.querySelector<HTMLElement>('.bf-menu-item:not([disabled])')
          ;(first ?? box).focus()
        })
      }
      return box
    }

    if (pop.kind === 'topic-picker') {
      const sat = squad.satellites.find((s) => s.helperBot.id === pop.helperBotId)
      if (!sat) return null
      box.appendChild(el('div', 'bf-popover-title', msg.squadTopicPickerTitle(sat.helperBot.name)))
      for (const edge of sat.edges.slice(0, 6)) {
        const btn = el('button', 'bf-menu-item bf-squad-topic-row')
        btn.type = 'button'
        if (this.callbacks.isCvdTheme?.()) {
          const isPending = edge.kind === 'pending'
          const cvdGlyph = el(
            'span',
            `bf-squad-topic-cvd ${isPending ? 'bf-squad-topic-cvd--pending' : 'bf-squad-topic-cvd--recent'}`,
            isPending ? '●' : '✓'
          )
          cvdGlyph.setAttribute('aria-hidden', 'true')
          btn.appendChild(cvdGlyph)
        } else {
          btn.appendChild(
            el(
              'span',
              `bf-dot ${edge.kind === 'pending' ? 'bf-dot--blue' : 'bf-dot--emerald'}`
            )
          )
        }
        btn.appendChild(
          el('span', 'bf-stack-label', edge.topicShort || msg.squadSummaryActiveCollab(sat.helperBot.name))
        )
        btn.addEventListener('click', (e) => {
          e.stopPropagation()
          this.subPopover = null
          onRequestRerender()
          this.callbacks.onFocusPeerCollab(sat.helperBot.id, edge.targetChatId, edge.topicShort)
        })
        box.appendChild(btn)
      }
      return finalizeBox()
    }

    if (pop.kind === 'lead-pivot') {
      const sat = squad.satellites.find((s) => s.helperBot.id === pop.helperBotId)
      if (!sat) return null
      box.appendChild(
        el('div', 'bf-popover-title', msg.squadMultiLeadTooltip(sat.otherLeadRefs.length))
      )
      for (const ref of sat.otherLeadRefs) {
        const btn = el('button', 'bf-menu-item')
        btn.type = 'button'
        const leftWrap = el('span', 'bf-squad-pivot-row')
        if (this.callbacks.isCvdTheme?.()) {
          leftWrap.appendChild(
            el(
              'span',
              `bf-squad-cvd-glyph bf-squad-fg--${ref.colorSlot}`,
              `${SQUAD_CVD_SHAPES[ref.colorSlot]} ${SQUAD_CVD_TAGS[ref.colorSlot]}`
            )
          )
        } else {
          leftWrap.appendChild(el('span', `bf-squad-pill-dot bf-squad-dot--${ref.colorSlot}`))
        }
        leftWrap.appendChild(el('span', '', ref.leadBotName))
        btn.appendChild(leftWrap)
        btn.appendChild(el('span', 'bf-hub-sub', '✦'))
        btn.addEventListener('click', (e) => {
          e.stopPropagation()
          this.selectLeadBot(ref.leadBotId, true)
          onRequestRerender()
        })
        box.appendChild(btn)
      }
      return finalizeBox()
    }

    if (pop.kind === 'overflow-helpers') {
      const rest = squad.satellites.slice(MAX_VISIBLE_SATELLITES - 1)
      if (rest.length === 0) return null
      box.appendChild(el('div', 'bf-popover-title', msg.squadOverflowTitle))
      for (const sat of rest) {
        const btn = el('button', 'bf-menu-item')
        btn.type = 'button'
        btn.appendChild(el('span', 'bf-stack-label', sat.helperBot.name))
        btn.appendChild(
          el('span', 'bf-hub-sub', sat.hasPending ? msg.squadStatusPending : msg.squadStatusRecent)
        )
        btn.addEventListener('click', (e) => {
          e.stopPropagation()
          this.subPopover = null
          onRequestRerender()
          const edge = sat.edges[0]
          this.callbacks.onFocusPeerCollab(sat.helperBot.id, edge?.targetChatId, edge?.topicShort)
        })
        box.appendChild(btn)
      }
      return finalizeBox()
    }

    return null
  }
}
