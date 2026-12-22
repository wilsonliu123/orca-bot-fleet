import type { FleetBotItem, FleetPeerEdge, WorkerRunState } from './protocol.ts'

export const DEFAULT_STALE_ASK_MS = 45 * 60 * 1000
export const MAX_PEER_EDGES_PER_BOT = 8
export const MAX_DETAIL_PEER_EDGES = 16
export const MAX_TOPIC_SHORT_LEN = 48

const SESSION_PREFIX = 'orca_session_id:'
const STRUCTWORKER_PREFIX = 'structworker_'

export interface ParsedInboxMessage {
  id: string
  type: string
  from: string
  to: string
  subject: string
  handled: boolean
  requestId: string | null
  createdAt: number | null
}

export interface ParsedBotChatEntry {
  id: string
  title: string | null
  closed: boolean
  home: boolean
  lastActivityAt: number
}

export interface SessionLookupEntry {
  botId: string
  botName: string
  sessionId: string
  state: WorkerRunState
  updatedAt: number
}

export interface WorktreeAgentSessionInput {
  orcaSessionId: string | null
  state: WorkerRunState
  updatedAt?: number
}

export interface WorktreePsSessionInput {
  path: string
  botName: string | null
  botHome: boolean
  lastActivityAt: number
  agents: readonly WorktreeAgentSessionInput[]
}

export interface OrchestrationWorkerLookupInput {
  terminal: string | null
  workspacePath: string
  state?: string
  outcome?: string | null
  liveness?: string | null
}

export interface BotCollabSummary {
  outboundPendingCount: number
  inboundPendingCount: number
  peerEdges: FleetPeerEdge[]
  allPeerEdges: FleetPeerEdge[]
  waitingLabel: string | null
  primaryWaitingPeerBotId: string | null
}

export function extractOrcaSessionUuid(address: string | null | undefined): string | null {
  if (typeof address !== 'string') return null
  const trimmed = address.trim()
  if (!trimmed.startsWith(SESSION_PREFIX)) return null
  const uuid = trimmed.slice(SESSION_PREFIX.length).trim()
  return uuid.length > 0 ? uuid : null
}

export function extractStructWorkerId(address: string | null | undefined): string | null {
  if (typeof address !== 'string') return null
  const trimmed = address.trim()
  if (!trimmed.startsWith(STRUCTWORKER_PREFIX)) return null
  const suffix = trimmed.slice(STRUCTWORKER_PREFIX.length).trim()
  return suffix.length > 0 ? trimmed : null
}

export function parseOrchestrationInboxPayload(payload: unknown): ParsedInboxMessage[] {
  const root = payload as { ok?: boolean; result?: { messages?: unknown[] } } | null
  if (!root?.ok || !Array.isArray(root.result?.messages)) return []
  const out: ParsedInboxMessage[] = []
  for (const raw of root.result.messages) {
    if (!raw || typeof raw !== 'object') continue
    const rec = raw as Record<string, unknown>
    const id = typeof rec.id === 'string' && rec.id.trim() ? rec.id.trim() : ''
    if (!id) continue
    const payloadObj =
      rec.payload && typeof rec.payload === 'object'
        ? (rec.payload as Record<string, unknown>)
        : null
    const requestId =
      typeof payloadObj?.requestId === 'string' && payloadObj.requestId.trim()
        ? payloadObj.requestId.trim()
        : null
    const tsCandidate = rec.createdAt ?? rec.updatedAt ?? rec.at ?? rec.timestamp
    let createdAt: number | null = null
    if (typeof tsCandidate === 'number' && Number.isFinite(tsCandidate)) {
      createdAt = tsCandidate
    } else if (typeof tsCandidate === 'string' && tsCandidate.trim()) {
      const parsedTs = Date.parse(tsCandidate.trim())
      if (Number.isFinite(parsedTs)) createdAt = parsedTs
    }

    out.push({
      id,
      type: typeof rec.type === 'string' ? rec.type.trim() : '',
      from: typeof rec.from === 'string' ? rec.from.trim() : '',
      to: typeof rec.to === 'string' ? rec.to.trim() : '',
      subject: typeof rec.subject === 'string' ? rec.subject.trim() : '',
      handled: Boolean(rec.handled),
      requestId,
      createdAt
    })
  }
  return out
}

export function parseBotChatsPayload(payload: unknown): ParsedBotChatEntry[] {
  const root = payload as { ok?: boolean; result?: { chats?: unknown[] } } | null
  if (!root?.ok || !Array.isArray(root.result?.chats)) return []
  const out: ParsedBotChatEntry[] = []
  for (const raw of root.result.chats) {
    if (!raw || typeof raw !== 'object') continue
    const rec = raw as Record<string, unknown>
    const id = typeof rec.id === 'string' && rec.id.trim() ? rec.id.trim() : ''
    if (!id) continue
    out.push({
      id,
      title: typeof rec.title === 'string' && rec.title.trim() ? rec.title.trim() : null,
      closed: Boolean(rec.closed),
      home: Boolean(rec.home),
      lastActivityAt: typeof rec.lastActivityAt === 'number' ? rec.lastActivityAt : 0
    })
  }
  return out
}

function truncateCodePoints(text: string, maxLen: number): string {
  const chars = Array.from(text)
  if (chars.length <= maxLen) return text
  if (maxLen <= 1) return chars.slice(0, maxLen).join('')
  return `${chars.slice(0, maxLen - 1).join('').trimEnd()}…`
}

export function shortenTopic(raw: string | null | undefined, maxLen = MAX_TOPIC_SHORT_LEN): string {
  if (!raw || typeof raw !== 'string') return ''
  const cleaned = raw
    .replace(/^(?:re:\s*)+/i, '')
    .replace(/\s+/g, ' ')
    .trim()
  if (!cleaned) return ''
  return truncateCodePoints(cleaned, maxLen)
}

export function shortenPeerBotName(name: string): string {
  const trimmed = name.trim().replace(/\s+/g, ' ')
  if (!trimmed) return ''
  const asciiPrefixWithCjk = trimmed.match(/^([A-Za-z0-9/+-]{2,8})\s+[\u4e00-\u9fff]/)
  if (asciiPrefixWithCjk) {
    return asciiPrefixWithCjk[1]
  }
  return truncateCodePoints(trimmed, 10)
}

export function extractMentionedBotFromWaitText(waitText: string | null | undefined): string | null {
  if (!waitText || typeof waitText !== 'string') return null
  const match = waitText.match(/bot:([^\n（()）,:;，。、]+)/i)
  if (!match) return null
  let candidate = match[1].trim()
  // Stop before trailing CJK/English action phrases separated by space (e.g. "UI/UX 设计师 完成走查")
  const tokens = candidate.split(/\s+/)
  if (tokens.length >= 3) {
    candidate = tokens.slice(0, 2).join(' ')
  }
  candidate = candidate.trim()
  return candidate.length > 0 ? candidate : null
}

function rankSessionState(state: WorkerRunState): number {
  if (state === 'working') return 4
  if (state === 'blocked') return 3
  if (state === 'waiting') return 2
  if (state === 'failed') return 1
  return 0
}

export function buildSessionLookupFromWorktreePs(
  worktrees: readonly WorktreePsSessionInput[],
  botIdByPath: ReadonlyMap<string, string>,
  botIdByNameLower: ReadonlyMap<string, string>,
  botNameById: ReadonlyMap<string, string>
): Map<string, SessionLookupEntry> {
  const lookup = new Map<string, SessionLookupEntry>()
  for (const wt of worktrees) {
    if (!wt.botHome) continue
    const botId =
      botIdByPath.get(wt.path) ??
      (wt.botName ? botIdByNameLower.get(wt.botName.toLowerCase()) : undefined)
    if (!botId) continue
    const botName = botNameById.get(botId) ?? wt.botName ?? botId

    for (const agent of wt.agents) {
      const sessionId = agent.orcaSessionId?.trim()
      if (!sessionId) continue
      const updatedAt = (agent.updatedAt ?? 0) > 0 ? (agent.updatedAt ?? 0) : wt.lastActivityAt
      const next: SessionLookupEntry = {
        botId,
        botName,
        sessionId,
        state: agent.state,
        updatedAt
      }
      const existing = lookup.get(sessionId)
      if (
        !existing ||
        rankSessionState(next.state) > rankSessionState(existing.state) ||
        next.updatedAt > existing.updatedAt
      ) {
        lookup.set(sessionId, next)
      }
    }
  }
  return lookup
}

function deriveWorktreeState(wt: WorktreePsSessionInput): WorkerRunState {
  if (wt.agents.some((a) => a.state === 'working')) return 'working'
  if (wt.agents.some((a) => a.state === 'blocked')) return 'blocked'
  if (wt.agents.some((a) => a.state === 'waiting')) return 'waiting'
  if (wt.agents.some((a) => a.state === 'failed')) return 'failed'
  return 'done'
}

function normalizeOrchWorkerRunState(
  ow: OrchestrationWorkerLookupInput,
  fallbackState: WorkerRunState
): WorkerRunState {
  if (ow.state === 'working' || (ow.liveness === 'live' && ow.outcome === 'in_progress')) {
    return 'working'
  }
  if (ow.state === 'blocked') return 'blocked'
  if (ow.state === 'waiting') return 'waiting'
  if (ow.state === 'failed' || ow.outcome === 'failed' || ow.outcome === 'error') {
    return 'failed'
  }
  return fallbackState
}

/**
 * Reverse-maps `structworker_<uuid>` terminal addresses to their owning Bot using
 * already-fetched `orchWorkers` and `worktree ps` tables (zero extra CLI calls).
 */
export function buildWorkerOwnerLookup(
  orchWorkers: readonly OrchestrationWorkerLookupInput[],
  worktrees: readonly WorktreePsSessionInput[],
  botIdByPath: ReadonlyMap<string, string>,
  botIdByNameLower: ReadonlyMap<string, string>,
  botNameById: ReadonlyMap<string, string>
): Map<string, SessionLookupEntry> {
  const worktreeMetaByPath = new Map<
    string,
    { botId: string; state: WorkerRunState; updatedAt: number }
  >()
  for (const wt of worktrees) {
    const botId =
      botIdByPath.get(wt.path) ??
      (wt.botName ? botIdByNameLower.get(wt.botName.toLowerCase()) : undefined)
    if (!botId) continue
    let maxAgentTs = wt.lastActivityAt
    for (const a of wt.agents) {
      if ((a.updatedAt ?? 0) > maxAgentTs) maxAgentTs = a.updatedAt ?? 0
    }
    worktreeMetaByPath.set(wt.path, {
      botId,
      state: deriveWorktreeState(wt),
      updatedAt: maxAgentTs
    })
  }

  const lookup = new Map<string, SessionLookupEntry>()
  for (const ow of orchWorkers) {
    const workerId = extractStructWorkerId(ow.terminal)
    if (!workerId) continue
    const wtMeta = worktreeMetaByPath.get(ow.workspacePath)
    const botId = wtMeta?.botId ?? botIdByPath.get(ow.workspacePath)
    if (!botId) continue
    const botName = botNameById.get(botId) ?? botId
    const state = normalizeOrchWorkerRunState(ow, wtMeta?.state ?? 'done')
    const updatedAt = wtMeta?.updatedAt ?? 0

    const next: SessionLookupEntry = {
      botId,
      botName,
      sessionId: workerId,
      state,
      updatedAt
    }
    const existing = lookup.get(workerId)
    if (
      !existing ||
      rankSessionState(next.state) > rankSessionState(existing.state) ||
      next.updatedAt > existing.updatedAt
    ) {
      lookup.set(workerId, next)
    }
  }
  return lookup
}

interface InternalEdgeEntry {
  edge: FleetPeerEdge
  order: number
}

export function resolveCollabGraph(options: {
  messages: readonly ParsedInboxMessage[]
  sessionLookup: ReadonlyMap<string, SessionLookupEntry>
  workerOwnerLookup?: ReadonlyMap<string, SessionLookupEntry>
  nowMs: number
  staleAskMs?: number
}): Map<string, BotCollabSummary> {
  const { messages, sessionLookup, workerOwnerLookup, nowMs } = options
  const staleAskMs = options.staleAskMs ?? DEFAULT_STALE_ASK_MS

  // Step 1: Collect all replied request IDs from status messages (NEVER rely on !msg.handled!)
  const repliedIds = new Set<string>()
  for (const msg of messages) {
    if (msg.type === 'status' && msg.requestId) {
      repliedIds.add(msg.requestId)
    }
  }

  // Per-bot deduplicated edge maps (key = direction:peerBotId:targetChatId)
  const edgesByBot = new Map<string, Map<string, InternalEdgeEntry>>()

  const upsertEdge = (botId: string, edge: FleetPeerEdge, order: number) => {
    let map = edgesByBot.get(botId)
    if (!map) {
      map = new Map()
      edgesByBot.set(botId, map)
    }
    const key = `${edge.direction}:${edge.peerBotId}:${edge.targetChatId ?? ''}`
    const existing = map.get(key)
    if (!existing) {
      map.set(key, { edge, order })
      return
    }
    // Always preserve pending over recent for the same peer+chat edge
    if (existing.edge.kind !== 'pending' && edge.kind === 'pending') {
      map.set(key, { edge, order })
    }
  }

  const resolveEndpoint = (
    address: string
  ): { entry: SessionLookupEntry; chatId: string | null } | null => {
    const sessionUuid = extractOrcaSessionUuid(address)
    if (sessionUuid) {
      const entry = sessionLookup.get(sessionUuid)
      return entry ? { entry, chatId: sessionUuid } : null
    }
    const workerId = extractStructWorkerId(address)
    if (workerId && workerOwnerLookup) {
      const entry = workerOwnerLookup.get(workerId)
      return entry ? { entry, chatId: null } : null
    }
    return null
  }

  for (let i = 0; i < messages.length; i += 1) {
    const msg = messages[i]
    // Step 2: Keep ONLY question/handoff (never worker_done/status/escalation)
    if (msg.type !== 'question' && msg.type !== 'handoff') continue

    // Step 3: Reverse-lookup from/to via hot-path sessionLookup or structworker owner map (0 extra CLI!)
    const fromResolved = resolveEndpoint(msg.from)
    const toResolved = resolveEndpoint(msg.to)
    if (!fromResolved || !toResolved) continue
    const fromEntry = fromResolved.entry
    const toEntry = toResolved.entry
    // Strict self-edge guard: never create fake self-collab when a worker messages its own owner Bot
    if (fromEntry.botId === toEntry.botId) continue

    // Step 4: Determine pending vs recent vs pruned stale ask
    let kind: 'pending' | 'recent'
    if (repliedIds.has(msg.id)) {
      kind = 'recent'
    } else {
      const isTargetActive =
        toEntry.state === 'working' ||
        toEntry.state === 'waiting' ||
        toEntry.state === 'blocked'
      const isTargetFresh =
        toEntry.updatedAt > 0 && nowMs - toEntry.updatedAt < staleAskMs
      // Protect against reviving old inbox messages (within limit=150 window) when target Home Chat is reused
      if (msg.createdAt !== null) {
        const msgAgeMs = nowMs - msg.createdAt
        if (msg.type === 'handoff' && msgAgeMs >= staleAskMs) {
          continue
        }
        if (
          msg.type === 'question' &&
          (msgAgeMs >= staleAskMs * 4 || (!isTargetActive && msgAgeMs >= staleAskMs))
        ) {
          continue
        }
      }
      if (isTargetActive || isTargetFresh) {
        kind = 'pending'
      } else {
        // Stale/abandoned unreplied ask: drop so it never locks sender in waiting
        continue
      }
    }

    const topicShort = shortenTopic(msg.subject, MAX_TOPIC_SHORT_LEN)
    const targetChatId = toResolved.chatId

    upsertEdge(
      fromEntry.botId,
      {
        peerBotId: toEntry.botId,
        peerBotName: toEntry.botName,
        direction: 'outbound',
        kind,
        targetChatId,
        topicShort
      },
      i
    )
    upsertEdge(
      toEntry.botId,
      {
        peerBotId: fromEntry.botId,
        peerBotName: fromEntry.botName,
        direction: 'inbound',
        kind,
        targetChatId,
        topicShort
      },
      i
    )
  }

  const result = new Map<string, BotCollabSummary>()
  for (const [botId, edgeMap] of edgesByBot) {
    const sorted = [...edgeMap.values()].sort((a, b) => {
      const aKindRank = a.edge.kind === 'pending' ? 0 : 1
      const bKindRank = b.edge.kind === 'pending' ? 0 : 1
      if (aKindRank !== bKindRank) return aKindRank - bKindRank
      const aDirRank = a.edge.direction === 'outbound' ? 0 : 1
      const bDirRank = b.edge.direction === 'outbound' ? 0 : 1
      if (aDirRank !== bDirRank) return aDirRank - bDirRank
      return a.order - b.order
    })

    const allEdges = sorted.map((s) => s.edge)
    const outboundPendingEdges = allEdges.filter(
      (e) => e.direction === 'outbound' && e.kind === 'pending'
    )
    const inboundPendingEdges = allEdges.filter(
      (e) => e.direction === 'inbound' && e.kind === 'pending'
    )

    const uniquePendingPeers = new Map<string, string>()
    for (const edge of outboundPendingEdges) {
      if (!uniquePendingPeers.has(edge.peerBotId)) {
        uniquePendingPeers.set(edge.peerBotId, edge.peerBotName)
      }
    }

    let waitingLabel: string | null = null
    let primaryWaitingPeerBotId: string | null = null
    if (uniquePendingPeers.size === 1) {
      const [peerId, peerName] = [...uniquePendingPeers.entries()][0]
      waitingLabel = shortenPeerBotName(peerName)
      primaryWaitingPeerBotId = peerId
    } else if (uniquePendingPeers.size >= 2) {
      waitingLabel = `${uniquePendingPeers.size} Bots`
      primaryWaitingPeerBotId = [...uniquePendingPeers.keys()][0]
    }

    result.set(botId, {
      outboundPendingCount: outboundPendingEdges.length,
      inboundPendingCount: inboundPendingEdges.length,
      peerEdges: allEdges.slice(0, MAX_PEER_EDGES_PER_BOT),
      allPeerEdges: allEdges.slice(0, MAX_DETAIL_PEER_EDGES),
      waitingLabel,
      primaryWaitingPeerBotId
    })
  }

  return result
}

export function deriveWaitingLabel(
  collab: BotCollabSummary | undefined,
  waitingItems: readonly FleetBotItem[]
): string | null {
  if (collab?.waitingLabel) return collab.waitingLabel
  if (waitingItems.length === 0) return null

  for (const item of waitingItems) {
    const waitText = item.wait?.text?.trim()
    if (!waitText) continue
    const mentionedBot = extractMentionedBotFromWaitText(waitText)
    if (mentionedBot) return shortenPeerBotName(mentionedBot)
    const stripped = waitText
      .replace(/^(?:等待|waiting\s+(?:for|on))\s*/i, '')
      .replace(/\s+/g, ' ')
      .trim()
    if (stripped) return truncateCodePoints(stripped, 12)
  }
  return null
}

export function matchPeerCollabChatId(
  chats: readonly ParsedBotChatEntry[],
  preferredChatId: string | null | undefined,
  topicShort: string | null | undefined
): string | null {
  if (chats.length === 0) return null
  const cleanPreferred = preferredChatId?.replace(/^chat:/, '').trim() || null
  if (cleanPreferred) {
    const exact = chats.find((c) => c.id === cleanPreferred)
    if (exact) return exact.id
  }
  const cleanTopic = topicShort?.replace(/…+$/, '').trim().toLowerCase() || ''
  if (cleanTopic.length >= 3) {
    const topicMatch = chats.find(
      (c) => !c.home && c.title && c.title.toLowerCase().includes(cleanTopic)
    )
    if (topicMatch) return topicMatch.id
  }
  const nonHome = chats
    .filter((c) => !c.home)
    .sort((a, b) => b.lastActivityAt - a.lastActivityAt)
  if (nonHome.length > 0) return nonHome[0].id
  return chats[0].id
}
