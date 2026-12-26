import {
  type BotState,
  type FleetBotNode,
  type FleetPeerEdge,
  JUST_FINISHED_TTL_MS,
  getBotStatePriority,
  isBotActiveState
} from '../protocol.ts'
import { getVisibleWorkersForBot } from './layout.ts'

export const MAX_INDENT_DEPTH = 2
export const FANOUT_COLLAPSE_THRESHOLD = 4
export const FANOUT_DEFAULT_VISIBLE = 2

export type CollabBranchTone = 'collab' | 'amber' | 'error'

export interface CollabBranchSubcard {
  kind: 'subcard'
  peerBot: FleetBotNode
  edge: FleetPeerEdge
  depth: 1 | 2
  tone: CollabBranchTone
  children: CollabBranch[]
}

export interface CollabBranchPort {
  kind: 'port'
  peerBot: FleetBotNode
  edge: FleetPeerEdge
  depth: 1 | 2
  tone: CollabBranchTone
}

export type CollabBranch = CollabBranchSubcard | CollabBranchPort

export interface DeckClusterUnit {
  lead: FleetBotNode
  branches: CollabBranch[]
  absorbedBotIds: Set<string>
  attachedPeerIds: Set<string>
  priority: number
  lastActivityAt: number
  hasBlockedChild: boolean
  hasErrorChild: boolean
}

export interface BuildDeckClustersResult {
  clusters: DeckClusterUnit[]
  absorbedBotIds: Set<string>
  standbyBots: FleetBotNode[]
}

export interface StickyClusterSlot {
  seq: number
  col2?: 0 | 1
}

export interface StickyDeckLayoutState {
  nextSeq: number
  clusterByLeadId: Map<string, StickyClusterSlot>
  branchSeqByKey: Map<string, number>
}

export function createStickyDeckLayoutState(): StickyDeckLayoutState {
  return {
    nextSeq: 1,
    clusterByLeadId: new Map(),
    branchSeqByKey: new Map()
  }
}

function isLeadLiveForRecentCollab(state: BotState): boolean {
  return (
    state === 'running' ||
    state === 'running_needs_you' ||
    state === 'needs_you' ||
    state === 'waiting' ||
    state === 'error' ||
    state === 'just_finished'
  )
}

function isValidCollabEdgeForActiveLead(
  edge: FleetPeerEdge,
  lead: FleetBotNode,
  helper: FleetBotNode,
  nowMs: number
): boolean {
  if (!isBotActiveState(lead.state)) return false
  if (edge.kind === 'pending') return true
  if (edge.kind === 'recent') {
    // Settled `recent` edges only remain magnetically docked during the helper's brief
    // <= 30s `just_finished` handoff window while the lead is actively working.
    // Never resurrect an `idle`, `planned`, or independently-busy helper on a new lead turn.
    if (!isLeadLiveForRecentCollab(lead.state)) return false
    if (helper.state !== 'just_finished') return false
    if (
      typeof edge.updatedAt !== 'number' ||
      !Number.isFinite(edge.updatedAt) ||
      edge.updatedAt <= 0
    ) {
      return false
    }
    if (nowMs - edge.updatedAt > JUST_FINISHED_TTL_MS) return false
    if (
      typeof helper.justFinishedAt === 'number' &&
      Number.isFinite(helper.justFinishedAt) &&
      nowMs - helper.justFinishedAt > JUST_FINISHED_TTL_MS
    ) {
      return false
    }
    return true
  }
  return false
}

function getClusterUrgencyBand(priority: number): number {
  if (priority <= 1) return 0 // running_needs_you / needs_you
  if (priority === 2) return 1 // error
  return 2 // running / waiting / just_finished / planned
}

function getBranchStickyBand(bot: FleetBotNode): number {
  if (bot.state === 'running_needs_you' || bot.state === 'needs_you') return 0
  if (bot.state === 'error') return 1
  return 2
}

function selectBestEdge(edges: readonly FleetPeerEdge[]): FleetPeerEdge {
  return [...edges].sort((a, b) => {
    const aKind = a.kind === 'pending' ? 0 : 1
    const bKind = b.kind === 'pending' ? 0 : 1
    if (aKind !== bKind) return aKind - bKind
    const aTs = typeof a.updatedAt === 'number' ? a.updatedAt : 0
    const bTs = typeof b.updatedAt === 'number' ? b.updatedAt : 0
    if (aTs !== bTs) return bTs - aTs
    return (a.topicShort || '').localeCompare(b.topicShort || '')
  })[0]
}

export function getBranchTone(bot: FleetBotNode): CollabBranchTone {
  if (bot.state === 'needs_you' || bot.state === 'running_needs_you') return 'amber'
  if (bot.state === 'error') return 'error'
  return 'collab'
}

function getBranchUrgencyRank(bot: FleetBotNode): number {
  switch (bot.state) {
    case 'running_needs_you':
    case 'needs_you':
      return 0
    case 'error':
      return 1
    case 'running':
      return 2
    case 'waiting':
      return 3
    case 'just_finished':
      return 4
    case 'planned':
      return 5
    case 'idle':
    default:
      return 6
  }
}

function compareLeadPriority(
  a: FleetBotNode,
  b: FleetBotNode,
  outboundPendingCountById: ReadonlyMap<string, number>
): number {
  const aOut = outboundPendingCountById.get(a.id) ?? 0
  const bOut = outboundPendingCountById.get(b.id) ?? 0
  if (aOut !== bOut) return bOut - aOut
  const aPrio = getBotStatePriority(a.state)
  const bPrio = getBotStatePriority(b.state)
  if (aPrio !== bPrio) return aPrio - bPrio
  if (a.lastActivityAt !== b.lastActivityAt) return b.lastActivityAt - a.lastActivityAt
  return a.id.localeCompare(b.id)
}

function collectValidInboundEdgesByLead(
  helper: FleetBotNode,
  botById: ReadonlyMap<string, FleetBotNode>,
  nowMs: number,
  ignoredLeads?: ReadonlySet<string>
): Map<string, FleetPeerEdge[]> {
  const byLead = new Map<string, FleetPeerEdge[]>()
  for (const edge of helper.peerEdges) {
    if (edge.direction !== 'inbound') continue
    if (edge.peerBotId === helper.id) continue
    if (ignoredLeads?.has(edge.peerBotId)) continue
    const lead = botById.get(edge.peerBotId)
    if (!lead) continue
    if (!isValidCollabEdgeForActiveLead(edge, lead, helper, nowMs)) continue
    const list = byLead.get(lead.id) ?? []
    list.push(edge)
    byLead.set(lead.id, list)
  }
  return byLead
}

function normalizeChatId(raw: string | null | undefined): string | null {
  if (typeof raw !== 'string') return null
  const trimmed = raw.trim().toLowerCase()
  return trimmed.length > 0 ? trimmed : null
}

function hasIndependentWorkOutsideCollab(
  helper: FleetBotNode,
  inboundEdgesFromLead: readonly FleetPeerEdge[]
): boolean {
  const collabChatIds = new Set<string>()
  for (const edge of inboundEdgesFromLead) {
    const norm = normalizeChatId(edge.targetChatId)
    if (norm) collabChatIds.add(norm)
  }

  // Independent active workers outside the collab chat
  const hasIndependentWorker = helper.workers.some((w) => {
    if (w.state === 'done') return false
    const normOrigin = normalizeChatId(w.originChatId)
    if (normOrigin && collabChatIds.has(normOrigin)) return false
    const normDispatch = normalizeChatId(w.dispatchId)
    if (normDispatch && collabChatIds.has(normDispatch)) return false
    return true
  })
  if (hasIndependentWorker) return true

  // Independent needsYouItems belonging to a different chat than the collab chat
  if (helper.needsYouItems.length > 0 && collabChatIds.size > 0) {
    const hasForeignNeedsYou = helper.needsYouItems.some((ny) => {
      const normNy = normalizeChatId(ny.chatId)
      return Boolean(normNy) && !collabChatIds.has(normNy!)
    })
    if (hasForeignNeedsYou) return true
  }

  return false
}

/**
 * Deterministic predicate for Mode 1 (Dedicated Absorbed Helper):
 * 1. Helper has valid inbound collab edge(s) from ONLY ONE active lead, and that lead is visible.
 * 2. Helper has no active workers outside this collab and no needsYouItems belonging to another chat.
 */
export function isDedicatedAbsorbedHelper(
  helper: FleetBotNode,
  lead: FleetBotNode,
  allBots: readonly FleetBotNode[],
  visibleLeadIds: ReadonlySet<string>,
  nowMs = Date.now(),
  ignoredLeadsForHelper?: ReadonlySet<string>
): boolean {
  if (helper.id === lead.id) return false
  if (!isBotActiveState(lead.state) || !visibleLeadIds.has(lead.id)) return false

  const botById = new Map<string, FleetBotNode>()
  for (const b of allBots) botById.set(b.id, b)

  const inboundByLead = collectValidInboundEdgesByLead(
    helper,
    botById,
    nowMs,
    ignoredLeadsForHelper
  )
  if (inboundByLead.size !== 1) return false
  const edgesFromLead = inboundByLead.get(lead.id)
  if (!edgesFromLead || edgesFromLead.length === 0) return false

  if (hasIndependentWorkOutsideCollab(helper, edgesFromLead)) return false
  return true
}

function computeStatusMatch(
  bot: FleetBotNode,
  statusFilter: 'all' | 'needs_you' | 'error'
): boolean {
  if (statusFilter === 'all') return true
  if (statusFilter === 'needs_you') {
    return bot.state === 'needs_you' || bot.state === 'running_needs_you'
  }
  return bot.state === 'error'
}

function filterBranchesByStatus(
  branches: readonly CollabBranch[],
  statusFilter: 'all' | 'needs_you' | 'error'
): CollabBranch[] {
  if (statusFilter === 'all') return [...branches]
  const kept: CollabBranch[] = []
  for (const br of branches) {
    if (br.kind !== 'subcard') continue
    const childKept = filterBranchesByStatus(br.children, statusFilter)
    if (computeStatusMatch(br.peerBot, statusFilter) || childKept.length > 0) {
      kept.push({
        ...br,
        children: childKept
      })
    }
  }
  return kept
}

function collectClusterBots(lead: FleetBotNode, branches: readonly CollabBranch[]): FleetBotNode[] {
  const bots: FleetBotNode[] = [lead]
  const walk = (list: readonly CollabBranch[]) => {
    for (const br of list) {
      if (br.kind === 'subcard') {
        bots.push(br.peerBot)
        walk(br.children)
      }
    }
  }
  walk(branches)
  return bots
}

function collectAttachedPeerIds(branches: readonly CollabBranch[]): Set<string> {
  const ids = new Set<string>()
  for (const br of branches) {
    ids.add(br.peerBot.id)
  }
  return ids
}

export function buildDeckClusters(
  allBots: readonly FleetBotNode[],
  options: {
    selectedGroupFilter: string | null
    statusFilter: 'all' | 'needs_you' | 'error'
    nowMs?: number
    stickyState?: StickyDeckLayoutState
  }
): BuildDeckClustersResult {
  const nowMs = options.nowMs ?? Date.now()
  const stickyState = options.stickyState
  const botById = new Map<string, FleetBotNode>()
  for (const b of allBots) botById.set(b.id, b)

  const groupFilteredBots = options.selectedGroupFilter
    ? allBots.filter((b) => b.groupId === options.selectedGroupFilter)
    : [...allBots]

  const visibleLeadIds = new Set<string>(
    groupFilteredBots.filter((b) => isBotActiveState(b.state)).map((b) => b.id)
  )

  // Count outbound pending edges per bot to break mutual cycles deterministically
  const outboundPendingCountById = new Map<string, number>()
  for (const b of allBots) {
    const cnt = b.peerEdges.filter(
      (e) => e.direction === 'outbound' && e.kind === 'pending' && e.peerBotId !== b.id
    ).length
    outboundPendingCountById.set(b.id, cnt)
  }

  // Symmetric active collab lookup: leadId -> peerId -> best matched outbound edge
  const matchedOutboundByLead = new Map<string, Map<string, FleetPeerEdge>>()
  const hasMatchedDirected = (leadId: string, helperId: string): boolean => {
    const lead = botById.get(leadId)
    const helper = botById.get(helperId)
    if (!lead || !helper || leadId === helperId) return false
    if (!isBotActiveState(lead.state)) return false
    const hasOut = lead.peerEdges.some(
      (e) =>
        e.direction === 'outbound' &&
        e.peerBotId === helperId &&
        isValidCollabEdgeForActiveLead(e, lead, helper, nowMs)
    )
    const hasIn = helper.peerEdges.some(
      (e) =>
        e.direction === 'inbound' &&
        e.peerBotId === leadId &&
        isValidCollabEdgeForActiveLead(e, lead, helper, nowMs)
    )
    return hasOut && hasIn
  }

  // Step 1: Identify mutual pairs (A <-> B) and suppress back-edges from loser -> winner
  const ignoredInboundLeadsByBot = new Map<string, Set<string>>()
  const suppressedPairDir = new Set<string>() // `${fromId}->${toId}`
  for (let i = 0; i < allBots.length; i += 1) {
    const a = allBots[i]
    for (let j = i + 1; j < allBots.length; j += 1) {
      const b = allBots[j]
      if (hasMatchedDirected(a.id, b.id) && hasMatchedDirected(b.id, a.id)) {
        const cmp = compareLeadPriority(a, b, outboundPendingCountById)
        const winner = cmp <= 0 ? a : b
        const loser = cmp <= 0 ? b : a
        // Suppress loser -> winner so winner is never absorbed by loser
        suppressedPairDir.add(`${loser.id}->${winner.id}`)
        const set = ignoredInboundLeadsByBot.get(winner.id) ?? new Set<string>()
        set.add(loser.id)
        ignoredInboundLeadsByBot.set(winner.id, set)
      }
    }
  }

  // Build matched outbound edges per active lead (excluding suppressed mutual back-edges)
  for (const lead of allBots) {
    if (!isBotActiveState(lead.state)) continue
    const grouped = new Map<string, FleetPeerEdge[]>()
    for (const edge of lead.peerEdges) {
      if (edge.direction !== 'outbound') continue
      if (edge.peerBotId === lead.id) continue
      if (suppressedPairDir.has(`${lead.id}->${edge.peerBotId}`)) continue
      const helper = botById.get(edge.peerBotId)
      if (!helper) continue
      if (!isValidCollabEdgeForActiveLead(edge, lead, helper, nowMs)) continue
      const hasMatchingInbound = helper.peerEdges.some(
        (inE) =>
          inE.direction === 'inbound' &&
          inE.peerBotId === lead.id &&
          isValidCollabEdgeForActiveLead(inE, lead, helper, nowMs)
      )
      if (!hasMatchingInbound) continue
      const arr = grouped.get(helper.id) ?? []
      arr.push(edge)
      grouped.set(helper.id, arr)
    }
    if (grouped.size > 0) {
      const bestMap = new Map<string, FleetPeerEdge>()
      for (const [peerId, edges] of grouped) {
        bestMap.set(peerId, selectBestEdge(edges))
      }
      matchedOutboundByLead.set(lead.id, bestMap)
    }
  }

  // Step 2: Determine Mode 1 candidate parent for each helper
  // Cross-group rule: allow a helper from ANY group to dock under a visible active lead,
  // while if the lead is NOT visible in the current group filter, the helper stays independent.
  const parentOf = new Map<string, string>() // helperId -> leadId
  for (const helper of allBots) {
    const ignored = ignoredInboundLeadsByBot.get(helper.id)
    const inboundByLead = collectValidInboundEdgesByLead(helper, botById, nowMs, ignored)
    if (inboundByLead.size !== 1) continue
    const [[onlyLeadId, edgesFromLead]] = [...inboundByLead.entries()]
    const onlyLead = botById.get(onlyLeadId)
    if (!onlyLead) continue
    if (!visibleLeadIds.has(onlyLead.id)) continue
    // Also require lead to have the matched outbound edge (excluding suppressed back-edge)
    if (!matchedOutboundByLead.get(onlyLead.id)?.has(helper.id)) continue
    if (hasIndependentWorkOutsideCollab(helper, edgesFromLead)) continue
    parentOf.set(helper.id, onlyLead.id)
  }

  // Step 3: Break any remaining k-cycles (k >= 3, e.g., A -> B -> C -> A) deterministically
  const visitedGlobal = new Set<string>()
  for (const startId of [...parentOf.keys()]) {
    if (visitedGlobal.has(startId)) continue
    const pathIds: string[] = []
    const pathIndex = new Map<string, number>()
    let cur: string | undefined = startId
    while (cur && parentOf.has(cur) && !visitedGlobal.has(cur)) {
      if (pathIndex.has(cur)) {
        const cycleSlice = pathIds.slice(pathIndex.get(cur)!)
        // Elect highest-priority lead in the cycle to be root (delete its parentOf)
        const cycleBots = cycleSlice
          .map((id) => botById.get(id))
          .filter((b): b is FleetBotNode => Boolean(b))
        cycleBots.sort((a, b) => compareLeadPriority(a, b, outboundPendingCountById))
        if (cycleBots[0]) {
          parentOf.delete(cycleBots[0].id)
        }
        break
      }
      pathIndex.set(cur, pathIds.length)
      pathIds.push(cur)
      cur = parentOf.get(cur)
    }
    for (const id of pathIds) visitedGlobal.add(id)
  }

  // Step 4: Enforce MAX_INDENT_DEPTH = 2 (A=0 -> B=1 -> C=2; D at depth 3 detaches to top-level + Mode 2 port!)
  const computeDepth = (botId: string): number => {
    let depth = 0
    let cur: string | undefined = botId
    const seen = new Set<string>()
    while (cur && parentOf.has(cur) && !seen.has(cur)) {
      seen.add(cur)
      depth += 1
      cur = parentOf.get(cur)
    }
    return depth
  }

  // Peel strictly the shallowest overflow layer (depth === MAX_INDENT_DEPTH + 1) per wave
  // so >= 5-node relay chains produce identical topology regardless of allBots input order.
  while (true) {
    const overflowIds = [...parentOf.keys()].filter(
      (botId) => computeDepth(botId) === MAX_INDENT_DEPTH + 1
    )
    if (overflowIds.length === 0) break
    for (const botId of overflowIds) {
      parentOf.delete(botId)
    }
  }

  // Also ensure any absorbed helper's ancestor root is actually visible in the group filter
  for (const botId of [...parentOf.keys()]) {
    let root = botId
    const seen = new Set<string>()
    while (parentOf.has(root) && !seen.has(root)) {
      seen.add(root)
      root = parentOf.get(root)!
    }
    if (!visibleLeadIds.has(root)) {
      parentOf.delete(botId)
    }
  }

  const absorbedBotIds = new Set<string>(parentOf.keys())

  // Prune sticky branch slots only for collaborations that are no longer live across allBots
  if (stickyState) {
    const liveBranchKeys = new Set<string>()
    for (const [leadId, peerMap] of matchedOutboundByLead) {
      for (const peerId of peerMap.keys()) {
        liveBranchKeys.add(`${leadId}::${peerId}`)
      }
    }
    for (const key of [...stickyState.branchSeqByKey.keys()]) {
      if (!liveBranchKeys.has(key)) {
        stickyState.branchSeqByKey.delete(key)
      }
    }
  }

  // Step 5: Build branch trees recursively under each top-level root
  const sortBranches = (parentBotId: string, branches: CollabBranch[]): CollabBranch[] => {
    if (!stickyState) {
      return branches.sort((a, b) => {
        const rankDiff = getBranchUrgencyRank(a.peerBot) - getBranchUrgencyRank(b.peerBot)
        if (rankDiff !== 0) return rankDiff
        const kindDiff = (a.kind === 'subcard' ? 0 : 1) - (b.kind === 'subcard' ? 0 : 1)
        if (kindDiff !== 0) return kindDiff
        if (a.peerBot.lastActivityAt !== b.peerBot.lastActivityAt) {
          return b.peerBot.lastActivityAt - a.peerBot.lastActivityAt
        }
        return a.peerBot.name.localeCompare(b.peerBot.name)
      })
    }

    // Seed newcomers deterministically on first appearance, then lock order by first-seen seq
    const newcomers = branches.filter(
      (br) => !stickyState.branchSeqByKey.has(`${parentBotId}::${br.peerBot.id}`)
    )
    newcomers.sort((a, b) => {
      const rankDiff = getBranchUrgencyRank(a.peerBot) - getBranchUrgencyRank(b.peerBot)
      if (rankDiff !== 0) return rankDiff
      const kindDiff = (a.kind === 'subcard' ? 0 : 1) - (b.kind === 'subcard' ? 0 : 1)
      if (kindDiff !== 0) return kindDiff
      if (a.peerBot.lastActivityAt !== b.peerBot.lastActivityAt) {
        return b.peerBot.lastActivityAt - a.peerBot.lastActivityAt
      }
      return a.peerBot.id.localeCompare(b.peerBot.id)
    })
    for (const br of newcomers) {
      stickyState.branchSeqByKey.set(`${parentBotId}::${br.peerBot.id}`, stickyState.nextSeq++)
    }

    return branches.sort((a, b) => {
      const bandDiff = getBranchStickyBand(a.peerBot) - getBranchStickyBand(b.peerBot)
      if (bandDiff !== 0) return bandDiff
      const kindDiff = (a.kind === 'subcard' ? 0 : 1) - (b.kind === 'subcard' ? 0 : 1)
      if (kindDiff !== 0) return kindDiff
      const seqA = stickyState.branchSeqByKey.get(`${parentBotId}::${a.peerBot.id}`) ?? Number.MAX_SAFE_INTEGER
      const seqB = stickyState.branchSeqByKey.get(`${parentBotId}::${b.peerBot.id}`) ?? Number.MAX_SAFE_INTEGER
      if (seqA !== seqB) return seqA - seqB
      return a.peerBot.id.localeCompare(b.peerBot.id)
    })
  }

  const buildBranchesFor = (
    node: FleetBotNode,
    depth: 0 | 1 | 2,
    ancestors: ReadonlySet<string>
  ): CollabBranch[] => {
    const outboundMap = matchedOutboundByLead.get(node.id)
    if (!outboundMap || outboundMap.size === 0) return []
    const nextAncestors = new Set(ancestors)
    nextAncestors.add(node.id)

    const branches: CollabBranch[] = []
    for (const [peerId, edge] of outboundMap) {
      if (nextAncestors.has(peerId)) continue
      const peerBot = botById.get(peerId)
      if (!peerBot) continue
      const tone = getBranchTone(peerBot)
      if (parentOf.get(peerId) === node.id && depth < MAX_INDENT_DEPTH) {
        const nextDepth = (depth + 1) as 1 | 2
        const children = buildBranchesFor(peerBot, nextDepth, nextAncestors)
        branches.push({
          kind: 'subcard',
          peerBot,
          edge,
          depth: nextDepth,
          tone,
          children
        })
      } else {
        const portDepth = Math.min(MAX_INDENT_DEPTH, depth + 1) as 1 | 2
        branches.push({
          kind: 'port',
          peerBot,
          edge,
          depth: portDepth,
          tone
        })
      }
    }
    return sortBranches(node.id, branches)
  }

  const rootActiveBots = groupFilteredBots.filter(
    (b) => isBotActiveState(b.state) && !absorbedBotIds.has(b.id)
  )

  const rawClusters: DeckClusterUnit[] = []
  for (const lead of rootActiveBots) {
    const allBranches = buildBranchesFor(lead, 0, new Set())
    const leadMatches = computeStatusMatch(lead, options.statusFilter)
    const filteredBranches =
      options.statusFilter === 'all'
        ? allBranches
        : leadMatches
          ? allBranches
          : filterBranchesByStatus(allBranches, options.statusFilter)

    if (options.statusFilter !== 'all' && !leadMatches && filteredBranches.length === 0) {
      continue
    }

    const clusterBots = collectClusterBots(lead, filteredBranches)
    const clusterAbsorbed = new Set<string>(clusterBots.slice(1).map((b) => b.id))
    const priority = Math.min(...clusterBots.map((b) => getBotStatePriority(b.state)))
    const lastActivityAt = Math.max(...clusterBots.map((b) => b.lastActivityAt))
    const hasBlockedChild = clusterBots
      .slice(1)
      .some((b) => b.state === 'needs_you' || b.state === 'running_needs_you')
    const hasErrorChild = clusterBots.slice(1).some((b) => b.state === 'error')

    rawClusters.push({
      lead,
      branches: filteredBranches,
      absorbedBotIds: clusterAbsorbed,
      attachedPeerIds: collectAttachedPeerIds(filteredBranches),
      priority,
      lastActivityAt,
      hasBlockedChild,
      hasErrorChild
    })
  }

  if (stickyState) {
    // Prune sticky cluster slots ONLY when a bot truly returns to idle (or disappears / gets absorbed),
    // never when temporarily hidden by a group or status filter.
    for (const leadId of [...stickyState.clusterByLeadId.keys()]) {
      const bot = botById.get(leadId)
      if (!bot || !isBotActiveState(bot.state) || absorbedBotIds.has(leadId)) {
        stickyState.clusterByLeadId.delete(leadId)
      }
    }

    // Seed newcomers in deterministic initial priority order, then keep their seq locked
    const newcomers = rawClusters.filter((c) => !stickyState.clusterByLeadId.has(c.lead.id))
    newcomers.sort(
      (a, b) =>
        a.priority - b.priority ||
        b.lastActivityAt - a.lastActivityAt ||
        a.lead.name.localeCompare(b.lead.name)
    )
    for (const c of newcomers) {
      stickyState.clusterByLeadId.set(c.lead.id, { seq: stickyState.nextSeq++ })
    }

    rawClusters.sort((a, b) => {
      const bandDiff = getClusterUrgencyBand(a.priority) - getClusterUrgencyBand(b.priority)
      if (bandDiff !== 0) return bandDiff
      const seqA = stickyState.clusterByLeadId.get(a.lead.id)?.seq ?? Number.MAX_SAFE_INTEGER
      const seqB = stickyState.clusterByLeadId.get(b.lead.id)?.seq ?? Number.MAX_SAFE_INTEGER
      if (seqA !== seqB) return seqA - seqB
      return a.lead.name.localeCompare(b.lead.name)
    })
  } else {
    rawClusters.sort(
      (a, b) =>
        a.priority - b.priority ||
        b.lastActivityAt - a.lastActivityAt ||
        a.lead.name.localeCompare(b.lead.name)
    )
  }

  const standbyBots = groupFilteredBots.filter(
    (b) => !isBotActiveState(b.state) && !absorbedBotIds.has(b.id)
  )

  return {
    clusters: rawClusters,
    absorbedBotIds,
    standbyBots
  }
}

function estimateLeadWeight(bot: FleetBotNode, attachedPeerIds: ReadonlySet<string>): number {
  let h = 62
  const nyShown = Math.min(2, bot.needsYouItems.length)
  for (let i = 0; i < nyShown; i += 1) {
    const ny = bot.needsYouItems[i]
    h += 54 + (ny.question?.trim() ? 38 : 0) + (ny.prLink ? 24 : 0)
  }
  const extraNy = Math.max(bot.needsYouCount, bot.needsYouItems.length) - nyShown
  if (extraNy > 0) h += 28

  const visibleWorkers = getVisibleWorkersForBot(bot)
  const workerLimit = bot.needsYouItems.length > 0 ? 1 : 2
  const wkShown = Math.min(workerLimit, visibleWorkers.length)
  for (let i = 0; i < wkShown; i += 1) {
    h += 44 + (visibleWorkers[i].prLink ? 24 : 0)
  }
  if (visibleWorkers.length > wkShown) h += 28
  if (
    visibleWorkers.length === 0 &&
    (bot.state === 'waiting' || bot.state === 'just_finished' || bot.state === 'planned')
  ) {
    h += 44
  }

  const remainingCollab = bot.peerEdges.some(
    (e) =>
      e.kind === 'pending' &&
      !(e.direction === 'outbound' && attachedPeerIds.has(e.peerBotId))
  )
  if (remainingCollab) {
    h += 36
  }
  return h
}

function estimateBranchWeight(branch: CollabBranch): number {
  if (branch.kind === 'port') {
    return 36
  }
  const activeWorkers = branch.peerBot.workers.filter((w) => w.state !== 'done')
  let h = 76
  if (branch.peerBot.needsYouItems.length > 0) {
    const nyShown = Math.min(2, branch.peerBot.needsYouItems.length)
    h = 46
    for (let i = 0; i < nyShown; i += 1) {
      const ny = branch.peerBot.needsYouItems[i]
      h += 54 + (ny.question?.trim() ? 36 : 0) + (ny.prLink ? 22 : 0)
    }
    if (activeWorkers.length > 0) {
      const wkShown = Math.min(2, activeWorkers.length)
      h += wkShown * 32 + (activeWorkers.length > 2 ? 24 : 0)
    }
  } else if (activeWorkers.length > 0) {
    const wkShown = Math.min(2, activeWorkers.length)
    h = 52 + wkShown * 32 + (activeWorkers.length > 2 ? 24 : 0)
  }
  for (const child of branch.children) {
    h += estimateBranchWeight(child)
  }
  return h
}

export function estimateClusterWeight(
  cluster: DeckClusterUnit,
  expandedClusterIds?: ReadonlySet<string>
): number {
  let h = estimateLeadWeight(cluster.lead, cluster.attachedPeerIds)
  if (cluster.branches.length === 0) return h

  const isCollapsed =
    cluster.branches.length >= FANOUT_COLLAPSE_THRESHOLD &&
    !(expandedClusterIds?.has(cluster.lead.id) ?? false)
  const visible = isCollapsed
    ? cluster.branches.slice(0, FANOUT_DEFAULT_VISIBLE)
    : cluster.branches
  for (const br of visible) {
    h += estimateBranchWeight(br)
  }
  if (isCollapsed) {
    h += 32
  }
  return h
}

/**
 * Distributes indivisible DeckClusterUnit groups across 2 vertical columns
 * without ever splitting a lead from its docked helpers.
 * When `stickyState` is provided, already-active clusters stay pinned to their assigned
 * column so height or activity jitter never causes cards to jump between left and right columns.
 */
export function distributeClustersIntoColumns(
  clusters: readonly DeckClusterUnit[],
  expandedClusterIds?: ReadonlySet<string>,
  stickyState?: StickyDeckLayoutState
): [DeckClusterUnit[], DeckClusterUnit[]] {
  const left: DeckClusterUnit[] = []
  const right: DeckClusterUnit[] = []
  let leftH = 0
  let rightH = 0

  if (!stickyState) {
    for (const cluster of clusters) {
      const w = estimateClusterWeight(cluster, expandedClusterIds)
      if (leftH <= rightH) {
        left.push(cluster)
        leftH += w + 12
      } else {
        right.push(cluster)
        rightH += w + 12
      }
    }
    return [left, right]
  }

  const orderIndex = new Map<string, number>()
  const unpinned: DeckClusterUnit[] = []
  for (let i = 0; i < clusters.length; i += 1) {
    const cluster = clusters[i]
    orderIndex.set(cluster.lead.id, i)
    const slot = stickyState.clusterByLeadId.get(cluster.lead.id)
    if (slot?.col2 === 0 || slot?.col2 === 1) {
      const w = estimateClusterWeight(cluster, expandedClusterIds)
      if (slot.col2 === 0) {
        left.push(cluster)
        leftH += w + 12
      } else {
        right.push(cluster)
        rightH += w + 12
      }
    } else {
      unpinned.push(cluster)
    }
  }

  for (const cluster of unpinned) {
    const w = estimateClusterWeight(cluster, expandedClusterIds)
    const col: 0 | 1 = leftH <= rightH ? 0 : 1
    if (col === 0) {
      left.push(cluster)
      leftH += w + 12
    } else {
      right.push(cluster)
      rightH += w + 12
    }
    const existing = stickyState.clusterByLeadId.get(cluster.lead.id)
    if (existing) {
      existing.col2 = col
    } else {
      stickyState.clusterByLeadId.set(cluster.lead.id, { seq: stickyState.nextSeq++, col2: col })
    }
  }

  // Keep each column ordered by the cluster list's urgency-band + sticky-seq order
  const byClusterOrder = (a: DeckClusterUnit, b: DeckClusterUnit) =>
    (orderIndex.get(a.lead.id) ?? 0) - (orderIndex.get(b.lead.id) ?? 0)
  left.sort(byClusterOrder)
  right.sort(byClusterOrder)

  // Only rebalance if an entire column went empty while the other still holds >= 2 cards
  if (left.length === 0 && right.length >= 2) {
    const moved = right.shift()!
    left.push(moved)
    const slot = stickyState.clusterByLeadId.get(moved.lead.id)
    if (slot) slot.col2 = 0
  } else if (right.length === 0 && left.length >= 2) {
    const [moved] = left.splice(1, 1)
    right.push(moved)
    const slot = stickyState.clusterByLeadId.get(moved.lead.id)
    if (slot) slot.col2 = 1
  }

  return [left, right]
}
