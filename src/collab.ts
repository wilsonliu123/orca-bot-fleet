import type {
  BotChatLastTurn,
  BotChatLastTurnOutcome,
  FleetBotItem,
  FleetPeerEdge,
  WorkerRunState
} from './protocol.ts'

export const DEFAULT_STALE_ASK_MS = 45 * 60 * 1000
export const DEFAULT_NULL_CREATED_QUESTION_TTL_MS = 30 * 60 * 1000
export const DEFAULT_INACTIVE_ASK_GRACE_MS = 3 * 60 * 1000
export const DEFAULT_INACTIVE_HANDOFF_GRACE_MS = 15 * 1000
export const RECENT_SQUAD_TTL_MS = 30 * 60 * 1000
export const MAX_PEER_EDGES_PER_BOT = 8
export const MAX_DETAIL_PEER_EDGES = 16
export const MAX_TOPIC_SHORT_LEN = 48

const SESSION_PREFIX = 'orca_session_id:'
const CHAT_PREFIX = 'chat:'
const STRUCTWORKER_PREFIX = 'structworker_'
const STRUCTURED_AGENT_SESSION_PREFIX = 'structured-agent-session-'
const NON_CHAT_ID_PREFIX_RE = /^(?:structworker_|term_|run:|bot:|ctx_|task_)/i
const FORBIDDEN_CHAT_ID_CHAR_RE = /[\s\x00-\x1f\x7f]/
const ENDED_WITHOUT_ANSWER_RE = /ended its turn without answering/i

export interface ParsedInboxMessage {
  id: string
  type: string
  from: string
  to: string
  subject: string
  handled: boolean
  requestId: string | null
  createdAt: number | null
  endedWithoutAnswer?: boolean
  body?: string
}

export interface ParsedBotChatEntry {
  id: string
  title: string | null
  closed: boolean
  home: boolean
  homeOf: string | null
  lastActivityAt: number
  lastAsked?: string | null
  lastSaid?: string | null
  reason?: string | null
  lastTurn?: BotChatLastTurn
}

export interface SessionLookupEntry {
  botId: string
  botName: string
  sessionId: string
  state: WorkerRunState
  updatedAt: number
  paneKey?: string | null
  hasActiveChildWorker?: boolean
  originChatId?: string | null
  dispatchId?: string | null
}

export interface WorktreeAgentSessionInput {
  orcaSessionId: string | null
  state: WorkerRunState
  updatedAt?: number
  paneKey?: string | null
  parentPaneKey?: string | null
  dispatchId?: string | null
}

export interface DispatchOwnerLookupEntry {
  botId: string
  botName: string
  originChatId: string | null
}

export interface DispatchOwnerBotItemsInput {
  botId: string
  botName: string
  inProgressItems?: readonly Pick<FleetBotItem, 'chatId' | 'dispatchRefs'>[]
  needsYouFullItems?: readonly Pick<FleetBotItem, 'chatId' | 'dispatchRefs'>[]
  waitingItems?: readonly Pick<FleetBotItem, 'chatId' | 'dispatchRefs'>[]
  plannedItems?: readonly Pick<FleetBotItem, 'chatId' | 'dispatchRefs'>[]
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
  dispatchId?: string | null
  originChatId?: string | null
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

export interface ResolveCollabGraphOptions {
  messages: readonly ParsedInboxMessage[]
  sessionLookup: ReadonlyMap<string, SessionLookupEntry>
  workerOwnerLookup?: ReadonlyMap<string, SessionLookupEntry>
  nowMs: number
  staleAskMs?: number
  nullCreatedQuestionTtlMs?: number
  inactiveAskGraceMs?: number
  inactiveHandoffGraceMs?: number
  recentSquadTtlMs?: number
  msgFirstSeenAt?: ReadonlyMap<string, number>
  handoffFirstSeenAt?: ReadonlyMap<string, number>
  liveHandoffArrivedAt?: ReadonlyMap<string, number>
  settledHandoffIds?: ReadonlySet<string> | ReadonlyMap<string, number>
}

export interface ResolveCollabGraphResult {
  summaries: Map<string, BotCollabSummary>
  nextGraceExpiryAt: number | null
  nextExpiryAt: number | null
  settledHandoffIds: string[]
}

function parseInboxTimestamp(raw: unknown): number | null {
  if (typeof raw === 'number' && Number.isFinite(raw) && raw > 0) {
    return raw
  }
  if (typeof raw === 'string') {
    const trimmed = raw.trim()
    if (!trimmed) return null
    if (/^\d+(?:\.\d+)?$/.test(trimmed)) {
      const numeric = Number(trimmed)
      if (Number.isFinite(numeric) && numeric > 0) return numeric
    }
    const parsedTs = Date.parse(trimmed)
    if (Number.isFinite(parsedTs) && parsedTs > 0) return parsedTs
  }
  return null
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
    const tsCandidates = [
      rec.createdAt,
      rec.created_at,
      rec.deliveredAt,
      rec.delivered_at,
      rec.updatedAt,
      rec.updated_at,
      rec.at,
      rec.timestamp
    ]
    let createdAt: number | null = null
    for (const candidate of tsCandidates) {
      const parsed = parseInboxTimestamp(candidate)
      if (parsed !== null) {
        createdAt = parsed
        break
      }
    }

    const endedWithoutAnswer =
      typeof rec.body === 'string' && ENDED_WITHOUT_ANSWER_RE.test(rec.body)

    out.push({
      id,
      type: typeof rec.type === 'string' ? rec.type.trim() : '',
      from: typeof rec.from === 'string' ? rec.from.trim() : '',
      to: typeof rec.to === 'string' ? rec.to.trim() : '',
      subject: typeof rec.subject === 'string' ? rec.subject.trim() : '',
      handled: Boolean(rec.handled),
      requestId,
      createdAt,
      ...(endedWithoutAnswer ? { endedWithoutAnswer: true } : {})
    })
  }
  return out
}

function normalizeBotChatLastTurnOutcome(raw: unknown): BotChatLastTurnOutcome | null {
  if (typeof raw !== 'string') return null
  const lower = raw.trim().toLowerCase()
  if (lower === 'success' || lower === 'ok' || lower === 'completed') return 'success'
  if (lower === 'failure' || lower === 'failed' || lower === 'error') return 'failure'
  if (
    lower === 'interruption' ||
    lower === 'interrupted' ||
    lower === 'cancelled' ||
    lower === 'canceled' ||
    lower === 'aborted'
  ) {
    return 'interruption'
  }
  return null
}

function parseBotChatLastTurn(raw: unknown): BotChatLastTurn | undefined {
  if (!raw || typeof raw !== 'object') return undefined
  const rec = raw as Record<string, unknown>
  const state = typeof rec.state === 'string' ? rec.state.trim().toLowerCase() : ''
  const at = parseInboxTimestamp(rec.at)
  const outcome = normalizeBotChatLastTurnOutcome(rec.outcome)
  if (!state && outcome === null) return undefined
  return {
    state: state || 'settled',
    at,
    outcome
  }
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
    const lastAsked =
      typeof rec.lastAsked === 'string' && rec.lastAsked.trim()
        ? rec.lastAsked.trim()
        : typeof rec.last_asked === 'string' && rec.last_asked.trim()
          ? rec.last_asked.trim()
          : null
    const lastSaid =
      typeof rec.lastSaid === 'string' && rec.lastSaid.trim()
        ? rec.lastSaid.trim()
        : typeof rec.last_said === 'string' && rec.last_said.trim()
          ? rec.last_said.trim()
          : null
    const reason =
      typeof rec.reason === 'string' && rec.reason.trim() ? rec.reason.trim() : null
    const homeOf =
      typeof rec.homeOf === 'string' && rec.homeOf.trim()
        ? rec.homeOf.trim()
        : typeof rec.home_of === 'string' && rec.home_of.trim()
          ? rec.home_of.trim()
          : null
    const lastTurn = parseBotChatLastTurn(rec.lastTurn ?? rec.last_turn)
    out.push({
      id,
      title: typeof rec.title === 'string' && rec.title.trim() ? rec.title.trim() : null,
      closed: Boolean(rec.closed),
      home: Boolean(rec.home),
      homeOf,
      lastActivityAt: typeof rec.lastActivityAt === 'number' ? rec.lastActivityAt : 0,
      ...(lastAsked !== null ? { lastAsked } : {}),
      ...(lastSaid !== null ? { lastSaid } : {}),
      ...(reason !== null ? { reason } : {}),
      ...(lastTurn !== undefined ? { lastTurn } : {})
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

export function normalizeCollabSubject(raw: string | null | undefined): string {
  if (!raw || typeof raw !== 'string') return ''
  return raw
    .replace(/^(?:re\s*[:：]\s*)+/i, '')
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase()
}

export function isActiveWorkerRunState(state: WorkerRunState): boolean {
  return state === 'working' || state === 'waiting' || state === 'blocked'
}

export function isRecentEdgeFreshForSquad(
  edge: Pick<FleetPeerEdge, 'kind' | 'updatedAt'>,
  nowMs: number,
  recentSquadTtlMs = RECENT_SQUAD_TTL_MS
): boolean {
  if (edge.kind !== 'recent') return true
  if (typeof edge.updatedAt !== 'number' || !Number.isFinite(edge.updatedAt) || edge.updatedAt <= 0) {
    return false
  }
  return nowMs - edge.updatedAt <= recentSquadTtlMs
}

export function extractCanonicalOriginChatId(
  raw: unknown,
  allowBareId = false
): string | null {
  if (typeof raw !== 'string') return null
  const trimmed = raw.trim()
  if (!trimmed || FORBIDDEN_CHAT_ID_CHAR_RE.test(trimmed)) return null

  const lower = trimmed.toLowerCase()
  if (lower.startsWith(STRUCTURED_AGENT_SESSION_PREFIX)) {
    const rest = trimmed.slice(STRUCTURED_AGENT_SESSION_PREFIX.length)
    const colonIdx = rest.indexOf(':')
    const candidate = (colonIdx >= 0 ? rest.slice(0, colonIdx) : rest).trim()
    if (!candidate || FORBIDDEN_CHAT_ID_CHAR_RE.test(candidate) || NON_CHAT_ID_PREFIX_RE.test(candidate)) {
      return null
    }
    return candidate.toLowerCase()
  }

  if (lower.startsWith(SESSION_PREFIX)) {
    const candidate = trimmed.slice(SESSION_PREFIX.length).trim()
    if (!candidate || FORBIDDEN_CHAT_ID_CHAR_RE.test(candidate) || NON_CHAT_ID_PREFIX_RE.test(candidate)) {
      return null
    }
    return candidate.toLowerCase()
  }

  if (lower.startsWith(CHAT_PREFIX)) {
    const candidate = trimmed.slice(CHAT_PREFIX.length).trim()
    if (!candidate || FORBIDDEN_CHAT_ID_CHAR_RE.test(candidate) || NON_CHAT_ID_PREFIX_RE.test(candidate)) {
      return null
    }
    return candidate.toLowerCase()
  }

  if (!allowBareId) return null
  if (trimmed.includes(':') || NON_CHAT_ID_PREFIX_RE.test(trimmed)) return null
  return lower
}

export function extractParentSessionIds(parentPaneKey: string | null | undefined): string[] {
  if (typeof parentPaneKey !== 'string') return []
  const trimmed = parentPaneKey.trim()
  if (!trimmed) return []

  const ids = new Set<string>()
  ids.add(trimmed)

  const orcaUuid = extractOrcaSessionUuid(trimmed)
  if (orcaUuid) ids.add(orcaUuid)

  if (trimmed.startsWith(STRUCTURED_AGENT_SESSION_PREFIX)) {
    const rest = trimmed.slice(STRUCTURED_AGENT_SESSION_PREFIX.length)
    const colonIdx = rest.indexOf(':')
    const sessionPart = (colonIdx >= 0 ? rest.slice(0, colonIdx) : rest).trim()
    if (sessionPart) ids.add(sessionPart)
  }

  if (trimmed.includes(':')) {
    for (const part of trimmed.split(':')) {
      const clean = part.trim()
      if (!clean) continue
      if (clean.startsWith(STRUCTURED_AGENT_SESSION_PREFIX)) {
        const sub = clean.slice(STRUCTURED_AGENT_SESSION_PREFIX.length).trim()
        if (sub) ids.add(sub)
      } else {
        ids.add(clean)
      }
    }
  }

  return [...ids]
}

export function selectPrimaryWorktreeAgent<T extends WorktreeAgentSessionInput>(
  agents: readonly T[]
): T | undefined {
  let best: T | undefined
  let bestRank = -1
  let bestTs = -1
  for (const agent of agents) {
    const rank =
      agent.state === 'working'
        ? 3
        : agent.state === 'blocked' || agent.state === 'waiting'
          ? 2
          : agent.state === 'failed'
            ? 1
            : 0
    const ts = agent.updatedAt ?? 0
    if (!best || rank > bestRank || (rank === bestRank && ts > bestTs)) {
      best = agent
      bestRank = rank
      bestTs = ts
    }
  }
  return best
}

function buildParentPaneChainIndexes(worktrees: readonly WorktreePsSessionInput[]): {
  parentBySessionId: Map<string, string>
  parentByPaneKey: Map<string, string>
} {
  const parentBySessionId = new Map<string, string>()
  const parentByPaneKey = new Map<string, string>()
  for (const wt of worktrees) {
    for (const agent of wt.agents) {
      const ppk = agent.parentPaneKey?.trim()
      if (!ppk) continue
      const sid = agent.orcaSessionId?.trim()
      if (sid && !parentBySessionId.has(sid)) {
        parentBySessionId.set(sid, ppk)
      }
      const pk = agent.paneKey?.trim()
      if (pk && !parentByPaneKey.has(pk)) {
        parentByPaneKey.set(pk, ppk)
      }
    }
  }
  return { parentBySessionId, parentByPaneKey }
}

function resolveSessionEntryFromParentPaneKey(
  parentPaneKey: string | null | undefined,
  sessionLookup: ReadonlyMap<string, SessionLookupEntry>,
  sessionLookupLower: ReadonlyMap<string, SessionLookupEntry>,
  paneKeyLookup: ReadonlyMap<string, SessionLookupEntry>,
  parentBySessionId: ReadonlyMap<string, string>,
  parentByPaneKey: ReadonlyMap<string, string>
): SessionLookupEntry | null {
  let cur = parentPaneKey?.trim() || null
  const visited = new Set<string>()
  while (cur && !visited.has(cur)) {
    visited.add(cur)
    const directPane = paneKeyLookup.get(cur) ?? paneKeyLookup.get(cur.toLowerCase())
    if (directPane) return directPane

    const candidateIds = extractParentSessionIds(cur)
    for (const cid of candidateIds) {
      const entry = sessionLookup.get(cid) ?? sessionLookupLower.get(cid.toLowerCase())
      if (entry) return entry
    }

    let nextParent: string | null = parentByPaneKey.get(cur) ?? null
    if (!nextParent) {
      for (const cid of candidateIds) {
        const up = parentBySessionId.get(cid)
        if (up && !visited.has(up)) {
          nextParent = up
          break
        }
      }
    }
    cur = nextParent
  }
  return null
}

function resolveRootParentPaneKey(
  parentPaneKey: string | null | undefined,
  parentBySessionId: ReadonlyMap<string, string>,
  parentByPaneKey: ReadonlyMap<string, string>
): string | null {
  let cur = parentPaneKey?.trim() || null
  if (!cur) return null
  let root = cur
  const visited = new Set<string>()
  while (cur && !visited.has(cur)) {
    visited.add(cur)
    root = cur
    let nextParent: string | null = parentByPaneKey.get(cur) ?? null
    if (!nextParent) {
      for (const cid of extractParentSessionIds(cur)) {
        const up = parentBySessionId.get(cid)
        if (up && !visited.has(up)) {
          nextParent = up
          break
        }
      }
    }
    cur = nextParent
  }
  return root
}

export function normalizeDispatchRef(raw: string | null | undefined): string | null {
  if (typeof raw !== 'string') return null
  const trimmed = raw.trim()
  if (!trimmed) return null
  const stripped = trimmed.replace(/^dispatch:/i, '').trim()
  if (!stripped) return null
  return stripped.toLowerCase()
}

/**
 * Builds a pure in-memory reverse lookup from normalized open-item `dispatchRefs` to owning Bot.
 * Priority within the same Bot: inProgress > needsYou > waiting > planned.
 * Cross-Bot duplicate dispatchRefs are conservatively dropped (never blindly assigned).
 */
export function buildDispatchOwnerLookup(
  bots: Iterable<DispatchOwnerBotItemsInput>
): Map<string, DispatchOwnerLookupEntry> {
  const lookup = new Map<string, DispatchOwnerLookupEntry>()
  const ambiguous = new Set<string>()

  const registerItems = (
    botId: string,
    botName: string,
    items: readonly Pick<FleetBotItem, 'chatId' | 'dispatchRefs'>[] | undefined
  ): void => {
    if (!items || items.length === 0) return
    for (const item of items) {
      const refs = item.dispatchRefs
      if (!refs || refs.length === 0) continue
      const originChatId = extractCanonicalOriginChatId(item.chatId, true)
      for (const rawRef of refs) {
        const key = normalizeDispatchRef(rawRef)
        if (!key || ambiguous.has(key)) continue
        const existing = lookup.get(key)
        if (!existing) {
          lookup.set(key, { botId, botName, originChatId })
        } else if (existing.botId !== botId) {
          lookup.delete(key)
          ambiguous.add(key)
        } else if (!existing.originChatId && originChatId) {
          lookup.set(key, { botId: existing.botId, botName: existing.botName, originChatId })
        }
      }
    }
  }

  for (const bot of bots) {
    registerItems(bot.botId, bot.botName, bot.inProgressItems)
    registerItems(bot.botId, bot.botName, bot.needsYouFullItems)
    registerItems(bot.botId, bot.botName, bot.waitingItems)
    registerItems(bot.botId, bot.botName, bot.plannedItems)
  }

  return lookup
}

function lookupDispatchOwner(
  dispatchId: string | null | undefined,
  dispatchOwnerLookup: ReadonlyMap<string, DispatchOwnerLookupEntry> | undefined
): DispatchOwnerLookupEntry | null {
  if (!dispatchOwnerLookup || dispatchOwnerLookup.size === 0) return null
  const norm = normalizeDispatchRef(dispatchId)
  if (!norm) return null
  const direct = dispatchOwnerLookup.get(norm)
  if (direct) return direct
  let matched: DispatchOwnerLookupEntry | null = null
  for (const [rawKey, entry] of dispatchOwnerLookup.entries()) {
    if (normalizeDispatchRef(rawKey) !== norm) continue
    if (!matched) {
      matched = entry
    } else if (matched.botId !== entry.botId) {
      return null
    }
  }
  return matched
}

/**
 * Resolves the true owning Bot and origin chat session ID of a worker worktree with strict priority:
 * 1. Primary agent's live `parentPaneKey` chain mapped into `sessionLookup`
 * 2. Candidate's `dispatchId` mapped into in-memory `dispatchOwnerLookup` (from Bot open items)
 * 3. Any other active agent's live `parentPaneKey` chain (or `dispatchId` when candidate has none)
 * 4. Static worktree creator metadata (`worktree.botName` / `botIdByPath`), conservatively extracting
 *    only explicit structured/session `parentPaneKey` UUIDs when available
 */
export function resolveWorktreeWorkerOwnerBot(options: {
  worktree: WorktreePsSessionInput
  primaryAgent?: WorktreeAgentSessionInput | null
  dispatchId?: string | null
  originChatId?: string | null
  dispatchOwnerLookup?: ReadonlyMap<string, DispatchOwnerLookupEntry>
  sessionLookup: ReadonlyMap<string, SessionLookupEntry>
  allWorktrees?: readonly WorktreePsSessionInput[]
  botIdByPath: ReadonlyMap<string, string>
  botIdByNameLower: ReadonlyMap<string, string>
  botNameById: ReadonlyMap<string, string>
}): { botId: string; botName: string; originChatId: string | null } | null {
  const {
    worktree,
    dispatchOwnerLookup,
    sessionLookup,
    allWorktrees,
    botIdByPath,
    botIdByNameLower,
    botNameById
  } = options
  const primaryAgent =
    options.primaryAgent !== undefined
      ? options.primaryAgent
      : selectPrimaryWorktreeAgent(worktree.agents)
  const { parentBySessionId, parentByPaneKey } = buildParentPaneChainIndexes(
    allWorktrees ?? [worktree]
  )

  let paneKeyLookup: Map<string, SessionLookupEntry> | null = null
  let sessionLookupLower: Map<string, SessionLookupEntry> | null = null
  if (sessionLookup.size > 0) {
    paneKeyLookup = new Map<string, SessionLookupEntry>()
    sessionLookupLower = new Map<string, SessionLookupEntry>()
    for (const [sid, entry] of sessionLookup.entries()) {
      sessionLookupLower.set(sid.toLowerCase(), entry)
      const pk = entry.paneKey?.trim()
      if (pk) {
        paneKeyLookup.set(pk, entry)
        paneKeyLookup.set(pk.toLowerCase(), entry)
      }
    }

    // 1. Live primary agent parentPaneKey -> sessionLookup (highest priority)
    if (primaryAgent?.parentPaneKey) {
      const match = resolveSessionEntryFromParentPaneKey(
        primaryAgent.parentPaneKey,
        sessionLookup,
        sessionLookupLower,
        paneKeyLookup,
        parentBySessionId,
        parentByPaneKey
      )
      if (match) {
        return {
          botId: match.botId,
          botName: match.botName,
          originChatId: extractCanonicalOriginChatId(match.sessionId, true)
        }
      }
    }
  }

  // 2. Candidate's dispatchId -> in-memory item.dispatchRefs reverse lookup
  // Checked BEFORE sibling worktree agents so multi-worker shared worktrees are never hijacked.
  const candidateDispatchId = options.dispatchId?.trim() || primaryAgent?.dispatchId?.trim() || null
  if (candidateDispatchId) {
    const dispatchMatch = lookupDispatchOwner(candidateDispatchId, dispatchOwnerLookup)
    if (dispatchMatch) {
      const parentOriginChatId = primaryAgent?.parentPaneKey
        ? extractCanonicalOriginChatId(
            resolveRootParentPaneKey(primaryAgent.parentPaneKey, parentBySessionId, parentByPaneKey),
            false
          )
        : null
      const orchOriginChatId = extractCanonicalOriginChatId(options.originChatId, true)
      return {
        botId: dispatchMatch.botId,
        botName: dispatchMatch.botName,
        originChatId: parentOriginChatId ?? orchOriginChatId ?? dispatchMatch.originChatId
      }
    }
  }

  // 3a. Deferred primary fallback (when caller passed explicit null to let dispatchOwnerLookup run first)
  // plus other active agents' live parentPaneKey -> sessionLookup
  if (sessionLookup.size > 0 && paneKeyLookup && sessionLookupLower) {
    if (options.primaryAgent === null) {
      const fallbackPrimary = selectPrimaryWorktreeAgent(worktree.agents)
      if (fallbackPrimary?.parentPaneKey) {
        const match = resolveSessionEntryFromParentPaneKey(
          fallbackPrimary.parentPaneKey,
          sessionLookup,
          sessionLookupLower,
          paneKeyLookup,
          parentBySessionId,
          parentByPaneKey
        )
        if (match) {
          return {
            botId: match.botId,
            botName: match.botName,
            originChatId: extractCanonicalOriginChatId(match.sessionId, true)
          }
        }
      }
    }
    for (const agent of worktree.agents) {
      if (agent === primaryAgent || !isActiveWorkerRunState(agent.state) || !agent.parentPaneKey) {
        continue
      }
      const match = resolveSessionEntryFromParentPaneKey(
        agent.parentPaneKey,
        sessionLookup,
        sessionLookupLower,
        paneKeyLookup,
        parentBySessionId,
        parentByPaneKey
      )
      if (match) {
        return {
          botId: match.botId,
          botName: match.botName,
          originChatId: extractCanonicalOriginChatId(match.sessionId, true)
        }
      }
    }
  }

  // 3b. Other active agents' dispatchId -> dispatchOwnerLookup (only when candidate lacked its own dispatchId)
  if (!candidateDispatchId && dispatchOwnerLookup && dispatchOwnerLookup.size > 0) {
    for (const agent of worktree.agents) {
      if (agent === primaryAgent || !isActiveWorkerRunState(agent.state) || !agent.dispatchId) {
        continue
      }
      const dispatchMatch = lookupDispatchOwner(agent.dispatchId, dispatchOwnerLookup)
      if (dispatchMatch) {
        const parentOriginChatId = agent.parentPaneKey
          ? extractCanonicalOriginChatId(
              resolveRootParentPaneKey(agent.parentPaneKey, parentBySessionId, parentByPaneKey),
              false
            )
          : null
        return {
          botId: dispatchMatch.botId,
          botName: dispatchMatch.botName,
          originChatId: parentOriginChatId ?? dispatchMatch.originChatId
        }
      }
    }
  }

  const staticBotId =
    (worktree.botName ? botIdByNameLower.get(worktree.botName.toLowerCase()) : undefined) ??
    botIdByPath.get(worktree.path)
  if (!staticBotId) return null

  const staticOriginPrimary = primaryAgent ?? selectPrimaryWorktreeAgent(worktree.agents)
  let fallbackOriginChatId: string | null = null
  if (staticOriginPrimary?.parentPaneKey) {
    const rootKey = resolveRootParentPaneKey(
      staticOriginPrimary.parentPaneKey,
      parentBySessionId,
      parentByPaneKey
    )
    fallbackOriginChatId = extractCanonicalOriginChatId(rootKey, false)
  }
  if (!fallbackOriginChatId) {
    for (const agent of worktree.agents) {
      if (agent === primaryAgent || !isActiveWorkerRunState(agent.state) || !agent.parentPaneKey) {
        continue
      }
      const rootKey = resolveRootParentPaneKey(
        agent.parentPaneKey,
        parentBySessionId,
        parentByPaneKey
      )
      const extracted = extractCanonicalOriginChatId(rootKey, false)
      if (extracted) {
        fallbackOriginChatId = extracted
        break
      }
    }
  }

  return {
    botId: staticBotId,
    botName: botNameById.get(staticBotId) ?? worktree.botName ?? staticBotId,
    originChatId: fallbackOriginChatId
  }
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
  // Pass 1: Collect active child workers' parentPaneKey references across ALL worktrees (including non-botHome!)
  const { parentBySessionId, parentByPaneKey } = buildParentPaneChainIndexes(worktrees)
  const activeParentPaneKeys = new Set<string>()
  const activeParentSessionIds = new Set<string>()
  const queue: string[] = []

  for (const wt of worktrees) {
    for (const agent of wt.agents) {
      if (!isActiveWorkerRunState(agent.state)) continue
      const ppk = agent.parentPaneKey?.trim()
      if (!ppk) continue
      const ownSid = agent.orcaSessionId?.trim()
      const ownPk = agent.paneKey?.trim()
      if ((ownPk && ppk === ownPk) || (ownSid && ppk === ownSid)) continue
      queue.push(ppk)
    }
  }

  const visitedParentKeys = new Set<string>()
  while (queue.length > 0) {
    const ppk = queue.shift()!
    if (visitedParentKeys.has(ppk)) continue
    visitedParentKeys.add(ppk)
    activeParentPaneKeys.add(ppk)

    const extractedIds = extractParentSessionIds(ppk)
    for (const id of extractedIds) {
      activeParentSessionIds.add(id)
    }

    const upByPane = parentByPaneKey.get(ppk)
    if (upByPane && !visitedParentKeys.has(upByPane)) {
      queue.push(upByPane)
    }
    for (const id of extractedIds) {
      const upBySid = parentBySessionId.get(id)
      if (upBySid && !visitedParentKeys.has(upBySid)) {
        queue.push(upBySid)
      }
    }
  }

  // Pass 2: Build Bot Home session lookup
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
      const paneKey = agent.paneKey?.trim() || null
      const updatedAt = (agent.updatedAt ?? 0) > 0 ? (agent.updatedAt ?? 0) : wt.lastActivityAt
      const hasActiveChildWorker =
        activeParentSessionIds.has(sessionId) ||
        Boolean(paneKey && activeParentPaneKeys.has(paneKey))
      const next: SessionLookupEntry = {
        botId,
        botName,
        sessionId,
        state: agent.state,
        updatedAt,
        ...(paneKey ? { paneKey } : {}),
        ...(hasActiveChildWorker ? { hasActiveChildWorker: true } : {})
      }
      const existing = lookup.get(sessionId)
      if (
        !existing ||
        rankSessionState(next.state) > rankSessionState(existing.state) ||
        next.updatedAt > existing.updatedAt
      ) {
        if (existing?.hasActiveChildWorker && !next.hasActiveChildWorker) {
          next.hasActiveChildWorker = true
        }
        if (existing?.paneKey && !next.paneKey) {
          next.paneKey = existing.paneKey
        }
        lookup.set(sessionId, next)
      } else if (hasActiveChildWorker && !existing.hasActiveChildWorker) {
        existing.hasActiveChildWorker = true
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

function normalizeSourceChatId(raw: string | null | undefined): string | null {
  if (typeof raw !== 'string') return null
  const trimmed = raw.trim()
  if (!trimmed) return null
  const stripped = trimmed.replace(/^chat:/i, '').trim()
  return stripped.length > 0 ? stripped : null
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
  botNameById: ReadonlyMap<string, string>,
  sessionLookup?: ReadonlyMap<string, SessionLookupEntry>,
  dispatchOwnerLookup?: ReadonlyMap<string, DispatchOwnerLookupEntry>
): Map<string, SessionLookupEntry> {
  const resolvedSessionLookup =
    sessionLookup ??
    buildSessionLookupFromWorktreePs(worktrees, botIdByPath, botIdByNameLower, botNameById)

  const sessionLookupLower = new Map<string, SessionLookupEntry>()
  for (const [sid, entry] of resolvedSessionLookup.entries()) {
    sessionLookupLower.set(sid.toLowerCase(), entry)
  }

  const worktreeByPath = new Map<string, WorktreePsSessionInput>()
  const worktreeMetaByPath = new Map<
    string,
    {
      state: WorkerRunState
      updatedAt: number
    }
  >()
  for (const wt of worktrees) {
    worktreeByPath.set(wt.path, wt)
    let maxAgentTs = wt.lastActivityAt
    for (const a of wt.agents) {
      if ((a.updatedAt ?? 0) > maxAgentTs) maxAgentTs = a.updatedAt ?? 0
    }
    worktreeMetaByPath.set(wt.path, {
      state: deriveWorktreeState(wt),
      updatedAt: maxAgentTs
    })
  }

  const orchCountByPath = new Map<string, number>()
  for (const ow of orchWorkers) {
    orchCountByPath.set(ow.workspacePath, (orchCountByPath.get(ow.workspacePath) ?? 0) + 1)
  }

  const lookup = new Map<string, SessionLookupEntry>()
  for (const ow of orchWorkers) {
    const workerId = extractStructWorkerId(ow.terminal)
    if (!workerId) continue
    const wt = worktreeByPath.get(ow.workspacePath)
    const wtMeta = worktreeMetaByPath.get(ow.workspacePath)
    const normOriginChatId = normalizeSourceChatId(ow.originChatId)
    const originSession = normOriginChatId
      ? (resolvedSessionLookup.get(normOriginChatId) ??
          sessionLookupLower.get(normOriginChatId.toLowerCase()) ??
          null)
      : null
    const normOwDispatch = normalizeDispatchRef(ow.dispatchId)
    let matchedAgent: WorktreeAgentSessionInput | null =
      wt && normOwDispatch
        ? wt.agents.find((a) => normalizeDispatchRef(a.dispatchId) === normOwDispatch) ?? null
        : null
    if (!matchedAgent && wt && (orchCountByPath.get(ow.workspacePath) ?? 0) === 1) {
      const solePrimary = selectPrimaryWorktreeAgent(wt.agents)
      const soleDispatch = normalizeDispatchRef(solePrimary?.dispatchId)
      if (solePrimary && (!soleDispatch || !normOwDispatch || soleDispatch === normOwDispatch)) {
        matchedAgent = solePrimary
      }
    }
    const wtOwner = wt
      ? resolveWorktreeWorkerOwnerBot({
          worktree: wt,
          primaryAgent: matchedAgent ?? (normOwDispatch ? null : undefined),
          dispatchId: ow.dispatchId ?? null,
          originChatId: ow.originChatId ?? null,
          dispatchOwnerLookup,
          sessionLookup: resolvedSessionLookup,
          allWorktrees: worktrees,
          botIdByPath,
          botIdByNameLower,
          botNameById
        })
      : null
    const dispatchOwner = !wtOwner ? lookupDispatchOwner(ow.dispatchId, dispatchOwnerLookup) : null
    const botId =
      wtOwner?.botId ??
      originSession?.botId ??
      dispatchOwner?.botId ??
      botIdByPath.get(ow.workspacePath)
    if (!botId) continue
    const botName =
      wtOwner?.botName ??
      originSession?.botName ??
      dispatchOwner?.botName ??
      botNameById.get(botId) ??
      botId
    const state = normalizeOrchWorkerRunState(ow, wtMeta?.state ?? 'done')
    const updatedAt = wtMeta?.updatedAt ?? originSession?.updatedAt ?? 0
    const originChatId =
      normOriginChatId ??
      normalizeSourceChatId(wtOwner?.originChatId) ??
      normalizeSourceChatId(dispatchOwner?.originChatId) ??
      null
    const dispatchId =
      typeof ow.dispatchId === 'string' && ow.dispatchId.trim().length > 0
        ? ow.dispatchId.trim()
        : null

    const next: SessionLookupEntry = {
      botId,
      botName,
      sessionId: workerId,
      state,
      updatedAt,
      ...(originChatId ? { originChatId } : {}),
      ...(dispatchId ? { dispatchId } : {})
    }
    const existing = lookup.get(workerId)
    if (
      !existing ||
      rankSessionState(next.state) > rankSessionState(existing.state) ||
      next.updatedAt > existing.updatedAt
    ) {
      if (existing?.originChatId && !next.originChatId) {
        next.originChatId = existing.originChatId
      }
      if (existing?.dispatchId && !next.dispatchId) {
        next.dispatchId = existing.dispatchId
      }
      lookup.set(workerId, next)
    } else {
      if (!existing.originChatId && next.originChatId) {
        existing.originChatId = next.originChatId
      }
      if (!existing.dispatchId && next.dispatchId) {
        existing.dispatchId = next.dispatchId
      }
    }
  }
  return lookup
}

interface InternalEdgeEntry {
  edge: FleetPeerEdge
  order: number
}

export function resolveCollabGraphWithMeta(
  options: ResolveCollabGraphOptions
): ResolveCollabGraphResult {
  const { messages, sessionLookup, workerOwnerLookup, nowMs } = options
  const staleAskMs = options.staleAskMs ?? DEFAULT_STALE_ASK_MS
  const nullCreatedQuestionTtlMs = Math.min(
    options.nullCreatedQuestionTtlMs ?? DEFAULT_NULL_CREATED_QUESTION_TTL_MS,
    DEFAULT_NULL_CREATED_QUESTION_TTL_MS
  )
  const inactiveAskGraceMs = Math.min(
    options.inactiveAskGraceMs ?? DEFAULT_INACTIVE_ASK_GRACE_MS,
    staleAskMs
  )
  const inactiveHandoffGraceMs = Math.min(
    options.inactiveHandoffGraceMs ?? DEFAULT_INACTIVE_HANDOFF_GRACE_MS,
    staleAskMs
  )
  const recentSquadTtlMs = options.recentSquadTtlMs ?? RECENT_SQUAD_TTL_MS
  const msgFirstSeenAt = options.msgFirstSeenAt
  const handoffFirstSeenAt = options.handoffFirstSeenAt
  const liveHandoffArrivedAt = options.liveHandoffArrivedAt
  const settledHandoffIds = options.settledHandoffIds

  let nextGraceExpiryAt = Infinity
  let nextExpiryAt = Infinity
  const newlySettledHandoffIds = new Set<string>()

  const recordExpiry = (expiryAt: number, isGrace: boolean) => {
    if (!Number.isFinite(expiryAt) || expiryAt <= nowMs) return
    if (expiryAt < nextExpiryAt) nextExpiryAt = expiryAt
    if (isGrace && expiryAt < nextGraceExpiryAt) nextGraceExpiryAt = expiryAt
  }

  const resolveEndpoint = (
    address: string
  ): {
    entry: SessionLookupEntry
    chatId: string | null
    sourceChatId: string | null
    sourceDispatchId: string | null
  } | null => {
    const sessionUuid = extractOrcaSessionUuid(address)
    if (sessionUuid) {
      const entry = sessionLookup.get(sessionUuid)
      if (!entry) return null
      return {
        entry,
        chatId: sessionUuid,
        sourceChatId: normalizeSourceChatId(sessionUuid),
        sourceDispatchId: null
      }
    }
    const workerId = extractStructWorkerId(address)
    if (workerId && workerOwnerLookup) {
      const entry = workerOwnerLookup.get(workerId)
      if (!entry) return null
      const sourceDispatchId =
        typeof entry.dispatchId === 'string' && entry.dispatchId.trim().length > 0
          ? entry.dispatchId.trim()
          : null
      return {
        entry,
        chatId: null,
        sourceChatId: normalizeSourceChatId(entry.originChatId),
        sourceDispatchId
      }
    }
    return null
  }

  // Step 1: Collect all replied request IDs, ended-without-answer notices, and loose no-requestId replies
  const repliedIds = new Set<string>()
  const replyCreatedAtByRequestId = new Map<string, number>()
  const endedTurnByChatSubject = new Map<
    string,
    { minIndex: number; maxCreatedAt: number | null }
  >()
  const looseReplyByChat = new Map<
    string,
    { minIndex: number; maxCreatedAt: number | null }
  >()
  const looseReplyBySubject = new Map<
    string,
    { minIndex: number; maxCreatedAt: number | null }
  >()

  const recordReplyMarker = (
    map: Map<string, { minIndex: number; maxCreatedAt: number | null }>,
    key: string,
    idx: number,
    createdAt: number | null
  ) => {
    const existing = map.get(key)
    if (!existing) {
      map.set(key, { minIndex: idx, maxCreatedAt: createdAt })
    } else if (
      createdAt !== null &&
      (existing.maxCreatedAt === null || createdAt > existing.maxCreatedAt)
    ) {
      existing.maxCreatedAt = createdAt
    }
  }

  for (let i = 0; i < messages.length; i += 1) {
    const msg = messages[i]
    if (msg.type !== 'status' && msg.type !== 'worker_done') continue
    if (msg.type === 'status' && msg.requestId) {
      repliedIds.add(msg.requestId)
      if (msg.createdAt !== null) {
        const prevTs = replyCreatedAtByRequestId.get(msg.requestId)
        if (prevTs === undefined || msg.createdAt > prevTs) {
          replyCreatedAtByRequestId.set(msg.requestId, msg.createdAt)
        }
      }
      continue
    }

    if (msg.type === 'status') {
      const isEndedWithoutAnswer =
        Boolean(msg.endedWithoutAnswer) ||
        (typeof msg.body === 'string' && ENDED_WITHOUT_ANSWER_RE.test(msg.body))
      if (isEndedWithoutAnswer) {
        const fromSessionUuid = extractOrcaSessionUuid(msg.from)
        const normSubject = normalizeCollabSubject(msg.subject)
        if (fromSessionUuid && normSubject) {
          recordReplyMarker(
            endedTurnByChatSubject,
            `${fromSessionUuid}:${normSubject}`,
            i,
            msg.createdAt
          )
        }
      }
    }

    // Loose no-requestId reply (status or worker_done) from Helper -> Lead
    if (!msg.requestId) {
      const replyFrom = resolveEndpoint(msg.from)
      const replyTo = resolveEndpoint(msg.to)
      if (replyFrom && replyTo && replyFrom.entry.botId !== replyTo.entry.botId) {
        const helperBotId = replyFrom.entry.botId
        const leadBotId = replyTo.entry.botId
        if (replyFrom.chatId) {
          recordReplyMarker(
            looseReplyByChat,
            `${leadBotId}:${helperBotId}:${replyFrom.chatId}`,
            i,
            msg.createdAt
          )
        }
        const normSubject = normalizeCollabSubject(msg.subject)
        if (normSubject) {
          recordReplyMarker(
            looseReplyBySubject,
            `${leadBotId}:${helperBotId}:${normSubject}`,
            i,
            msg.createdAt
          )
        }
      }
    }
  }

  // Track Side Chats already settled by a newer formal reply (inbox order is newest-first)
  const settledPeerChats = new Set<string>()

  // Per-bot deduplicated edge maps (key = direction:peerBotId:targetChatId)
  const edgesByBot = new Map<string, Map<string, InternalEdgeEntry>>()

  const upsertEdge = (botId: string, edge: FleetPeerEdge, order: number) => {
    let map = edgesByBot.get(botId)
    if (!map) {
      map = new Map()
      edgesByBot.set(botId, map)
    }
    const key =
      edge.direction === 'outbound'
        ? `${edge.direction}:${edge.peerBotId}:${edge.targetChatId ?? ''}:${edge.sourceDispatchId ?? ''}:${edge.sourceChatId ?? ''}`
        : `${edge.direction}:${edge.peerBotId}:${edge.targetChatId ?? ''}`
    const existing = map.get(key)
    if (!existing) {
      map.set(key, { edge, order })
      return
    }
    // Preserve pending over recent, and among recent edges keep the freshest updatedAt
    if (
      (existing.edge.kind !== 'pending' && edge.kind === 'pending') ||
      (existing.edge.kind === 'recent' &&
        edge.kind === 'recent' &&
        (edge.updatedAt ?? 0) > (existing.edge.updatedAt ?? 0))
    ) {
      map.set(key, { edge, order })
    }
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

    const targetChatId = toResolved.chatId
    const peerChatKey = targetChatId ? `${fromEntry.botId}:${toEntry.botId}:${targetChatId}` : null

    // Step 4: Determine pending vs recent vs pruned stale/settled ask
    let kind: 'pending' | 'recent'
    let recentUpdatedAt: number | undefined
    if (repliedIds.has(msg.id)) {
      kind = 'recent'
      if (peerChatKey) {
        settledPeerChats.add(peerChatKey)
      }
      const replyTs = replyCreatedAtByRequestId.get(msg.id)
      const msgTs = Math.max(msg.createdAt ?? 0, replyTs ?? 0)
      if (msgTs > 0) {
        recentUpdatedAt = msgTs
      } else if (toEntry.updatedAt > 0) {
        recentUpdatedAt = toEntry.updatedAt
      } else if (fromEntry.updatedAt > 0) {
        recentUpdatedAt = fromEntry.updatedAt
      }
    } else {
      // Already settled handoff must never resurrect when target Home Chat is reused
      if (msg.type === 'handoff' && settledHandoffIds?.has(msg.id)) {
        continue
      }

      // Fix 1: Newer formal reply on the same Side Chat settles older unreplied asks
      if (peerChatKey && settledPeerChats.has(peerChatKey)) {
        if (msg.type === 'handoff' && msg.handled) {
          newlySettledHandoffIds.add(msg.id)
        }
        continue
      }

      const isTargetActive =
        isActiveWorkerRunState(toEntry.state) || Boolean(toEntry.hasActiveChildWorker)

      // Fix 2: Drop unreplied question matched by "ended its turn without answering" or loose no-requestId reply when target & child workers are inactive
      if (msg.type === 'question' && !isTargetActive) {
        const normSubject = normalizeCollabSubject(msg.subject)
        if (targetChatId && normSubject) {
          const notice = endedTurnByChatSubject.get(`${targetChatId}:${normSubject}`)
          if (notice) {
            const noticeAfterQuestion =
              msg.createdAt !== null && notice.maxCreatedAt !== null
                ? notice.maxCreatedAt >= msg.createdAt
                : notice.minIndex < i
            if (noticeAfterQuestion) {
              continue
            }
          }
        }

        const isReplyNewer = (marker: { minIndex: number; maxCreatedAt: number | null } | undefined) => {
          if (!marker) return false
          return msg.createdAt !== null && marker.maxCreatedAt !== null
            ? marker.maxCreatedAt >= msg.createdAt
            : marker.minIndex < i
        }
        const chatReply = targetChatId
          ? looseReplyByChat.get(`${fromEntry.botId}:${toEntry.botId}:${targetChatId}`)
          : undefined
        const subjectReply = normSubject
          ? looseReplyBySubject.get(`${fromEntry.botId}:${toEntry.botId}:${normSubject}`)
          : undefined
        if (isReplyNewer(chatReply) || isReplyNewer(subjectReply)) {
          continue
        }
      }

      const graceMs = msg.type === 'handoff' ? inactiveHandoffGraceMs : inactiveAskGraceMs
      const firstSeen =
        msgFirstSeenAt?.get(msg.id) ??
        (msg.type === 'handoff' ? (handoffFirstSeenAt?.get(msg.id) ?? null) : null)
      const effectiveCreatedAt = msg.createdAt ?? firstSeen
      const questionMaxTtlMs =
        msg.createdAt === null ? nullCreatedQuestionTtlMs : staleAskMs * 4

      // Protect against reviving old inbox messages (within limit=150 window) when target Home Chat is reused
      if (effectiveCreatedAt !== null) {
        const effectiveAgeMs = nowMs - effectiveCreatedAt
        if (msg.type === 'handoff' && effectiveAgeMs >= staleAskMs) {
          if (msg.handled) {
            newlySettledHandoffIds.add(msg.id)
          }
          continue
        }
        if (msg.type === 'question' && effectiveAgeMs >= questionMaxTtlMs) {
          continue
        }
      }

      // Separate inactive debounce windows (15s for one-way handoff, 3m for question) prevent send-to-wake jitter
      // without propping up completed NO_REPLY handoffs or dead asks.
      if (!isTargetActive) {
        let graceAnchor: number | null = null
        if (msg.createdAt !== null) {
          graceAnchor = msg.createdAt
        } else if (msg.type === 'handoff') {
          const liveArrivedAt = liveHandoffArrivedAt?.get(msg.id) ?? 0
          const undeliveredAnchor = !msg.handled && effectiveCreatedAt !== null ? effectiveCreatedAt : 0
          const anchorTs = Math.max(toEntry.updatedAt, liveArrivedAt, undeliveredAnchor)
          graceAnchor = anchorTs > 0 ? anchorTs : null
        } else {
          // createdAt === null question with !isTargetActive converges immediately; NEVER resurrect via toEntry.updatedAt
          graceAnchor = null
        }
        const isTargetFresh = graceAnchor !== null && nowMs - graceAnchor < graceMs
        if (!isTargetFresh) {
          // Never permanently settle an undelivered (!msg.handled) handoff before Orca delivers it
          if (msg.type === 'handoff' && msg.handled) {
            newlySettledHandoffIds.add(msg.id)
          }
          continue
        }
        const graceExpiry = graceAnchor! + graceMs
        const staleExpiry =
          effectiveCreatedAt !== null
            ? effectiveCreatedAt + (msg.type === 'handoff' ? staleAskMs : questionMaxTtlMs)
            : Infinity
        recordExpiry(Math.min(graceExpiry, staleExpiry), true)
      } else if (effectiveCreatedAt !== null) {
        const staleExpiry =
          effectiveCreatedAt + (msg.type === 'handoff' ? staleAskMs : questionMaxTtlMs)
        recordExpiry(staleExpiry, false)
      }

      kind = 'pending'
    }

    const topicShort = shortenTopic(msg.subject, MAX_TOPIC_SHORT_LEN)
    const updatedAtField =
      kind === 'recent' && recentUpdatedAt !== undefined ? { updatedAt: recentUpdatedAt } : {}

    const sourceEvidenceFields = {
      ...(fromResolved.sourceChatId ? { sourceChatId: fromResolved.sourceChatId } : {}),
      ...(fromResolved.sourceDispatchId
        ? { sourceDispatchId: fromResolved.sourceDispatchId }
        : {})
    }

    upsertEdge(
      fromEntry.botId,
      {
        peerBotId: toEntry.botId,
        peerBotName: toEntry.botName,
        direction: 'outbound',
        kind,
        targetChatId,
        topicShort,
        ...updatedAtField,
        ...sourceEvidenceFields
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
        topicShort,
        ...updatedAtField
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
    const squadEdges = allEdges.filter((e) =>
      isRecentEdgeFreshForSquad(e, nowMs, recentSquadTtlMs)
    )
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

    const peerEdges = squadEdges.slice(0, MAX_PEER_EDGES_PER_BOT)
    for (const edge of peerEdges) {
      if (
        edge.kind === 'recent' &&
        typeof edge.updatedAt === 'number' &&
        Number.isFinite(edge.updatedAt) &&
        edge.updatedAt > 0
      ) {
        recordExpiry(edge.updatedAt + recentSquadTtlMs + 1, false)
      }
    }

    result.set(botId, {
      outboundPendingCount: outboundPendingEdges.length,
      inboundPendingCount: inboundPendingEdges.length,
      peerEdges,
      allPeerEdges: allEdges.slice(0, MAX_DETAIL_PEER_EDGES),
      waitingLabel,
      primaryWaitingPeerBotId
    })
  }

  return {
    summaries: result,
    nextGraceExpiryAt: Number.isFinite(nextGraceExpiryAt) ? nextGraceExpiryAt : null,
    nextExpiryAt: Number.isFinite(nextExpiryAt) ? nextExpiryAt : null,
    settledHandoffIds: [...newlySettledHandoffIds]
  }
}

export function resolveCollabGraph(
  options: ResolveCollabGraphOptions
): Map<string, BotCollabSummary> {
  return resolveCollabGraphWithMeta(options).summaries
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
