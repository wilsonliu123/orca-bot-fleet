import {
  type BotState,
  type FleetBotNode,
  type FleetPeerEdge,
  getBotStatePriority
} from '../protocol.ts'
import { RECENT_SQUAD_TTL_MS, isRecentEdgeFreshForSquad } from '../collab.ts'

export { RECENT_SQUAD_TTL_MS }

export interface Rect {
  x: number
  y: number
  w: number
  h: number
}

export type EdgeTone = 'amber' | 'blue' | 'waiting' | 'emerald' | 'planned' | 'error' | 'idle'
export type EdgeDirection = 'up' | 'down' | 'static'
export type EdgeStyle = 'dashed' | 'dotted' | 'solid'
export type EdgeTier = 'hub-group' | 'group-bot' | 'bot-leaf' | 'idle-bus'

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
