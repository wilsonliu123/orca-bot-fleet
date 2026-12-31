import {
  type CompletionOrigin,
  type CompletionOutcome,
  type FleetBotNode,
  type FleetRecentCompletion,
  type FleetRecentCompletionsStoreV1,
  MAX_COMPLETION_SUMMARY_CHARS,
  MAX_RECENT_COMPLETIONS,
  RECENT_COMPLETION_READ_TTL_MS,
  RECENT_COMPLETION_UNREAD_TTL_MS,
  isSafeExternalUrl
} from './protocol.ts'

export const EMPTY_COMPLETIONS_STORE: FleetRecentCompletionsStoreV1 = {
  version: 1,
  items: [],
  dismissedAtByBotId: {}
}

const MAX_DISMISSED_MAP_ENTRIES = 120
const DISMISSED_RETENTION_MS = 7 * 24 * 60 * 60 * 1000
const WORKTREE_DEDUPE_WINDOW_MS = 15_000
const CHAT_ID_PREFIX_RE = /^(?:chat:|orca_session_id:)\s*/i

function canonicalCompletionChatId(raw: string | null | undefined): string | null {
  if (typeof raw !== 'string') return null
  let clean = raw.trim()
  while (CHAT_ID_PREFIX_RE.test(clean)) {
    clean = clean.replace(CHAT_ID_PREFIX_RE, '').trim()
  }
  return clean ? clean.toLowerCase() : null
}

function deduplicateChatCompletions(
  items: readonly FleetRecentCompletion[],
  nowMs: number
): FleetRecentCompletion[] {
  const passthru: FleetRecentCompletion[] = []
  const grouped = new Map<string, FleetRecentCompletion[]>()

  for (const item of items) {
    if (isCompletionExpired(item, nowMs)) continue
    const normChatId = canonicalCompletionChatId(item.chatId)
    if ((item.origin ?? 'bot_home') === 'worker' || !normChatId) {
      passthru.push(item)
      continue
    }
    const key = `${item.botId}\u0000${normChatId}`
    const bucket = grouped.get(key)
    if (bucket) {
      bucket.push(item)
    } else {
      grouped.set(key, [item])
    }
  }

  for (const bucket of grouped.values()) {
    if (bucket.length === 1) {
      passthru.push(bucket[0])
      continue
    }
    const ordered = [...bucket].sort((a, b) => {
      if (b.completedAt !== a.completedAt) return b.completedAt - a.completedAt
      return a.id.localeCompare(b.id)
    })
    const newest = ordered[0]
    const summary = ordered.find((i) => i.summary.trim().length > 0)?.summary ?? ''
    const prLink = ordered.find((i) => i.prLink !== null)?.prLink ?? null
    const branch = ordered.find((i) => i.branch !== null)?.branch ?? null
    const outcome = ordered.find((i) => i.outcome !== 'unknown')?.outcome ?? 'unknown'
    passthru.push({
      ...newest,
      summary,
      prLink,
      branch,
      outcome
    })
  }

  return passthru
}

const MACHINE_ID_PATTERNS: readonly RegExp[] = [
  /\borca_session_id:[0-9a-f-]{8,}\b/gi,
  /\b(?:ctx|task|item|dispatch|structworker)_[a-zA-Z0-9_-]{4,}\b/g,
  /\b(?:uid|chat|run|folder):[a-zA-Z0-9_-]{6,}\b/gi,
  /\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi
]

/**
 * Strips markdown noise and raw internal session/dispatch/item/UUID tokens,
 * then truncates safely to <= maxLen Unicode code points.
 */
export function sanitizeCompletionSummary(
  raw: string | null | undefined,
  maxLen = MAX_COMPLETION_SUMMARY_CHARS
): string {
  if (!raw || typeof raw !== 'string') return ''
  let text = raw
    // Convert markdown links [label](url) -> label
    .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
    .replace(/\r?\n+/g, ' ')

  // Strip machine IDs BEFORE removing markdown punctuation so underscores stay intact for matching
  for (const re of MACHINE_ID_PATTERNS) {
    text = text.replace(re, '')
  }

  // Strip markdown headings / bold / code ticks / strikethrough / emphasis without breaking snake_case words
  text = text
    .replace(/(^|\s)#{1,6}\s+/g, '$1')
    .replace(/[*`~]/g, '')
    .replace(/(^|\s)_(?=\S)|(?<=\S)_(\s|$)/g, '$1$2')
    .replace(/\(\s*,?\s*\)/g, '')
    .replace(/\[\s*\]/g, '')
    .replace(/^[•\-–—:：\s]+/, '')
    .replace(/\s+/g, ' ')
    .trim()

  if (!text) return ''
  const chars = Array.from(text)
  if (chars.length <= maxLen) return text
  return `${chars.slice(0, Math.max(1, maxLen - 1)).join('').trimEnd()}…`
}

export function normalizeCompletionOutcome(raw: unknown): CompletionOutcome {
  if (raw === 'success' || raw === 'failed') return raw
  if (raw === 'error') return 'failed'
  return 'unknown'
}

export function isCompletionExpired(item: FleetRecentCompletion, nowMs: number): boolean {
  if (!Number.isFinite(item.completedAt) || item.completedAt <= 0) return true
  if (item.readAt !== null) {
    if (!Number.isFinite(item.readAt) || item.readAt <= 0) return true
    return nowMs - item.readAt >= RECENT_COMPLETION_READ_TTL_MS
  }
  return nowMs - item.completedAt >= RECENT_COMPLETION_UNREAD_TTL_MS
}

export function sortCompletions(items: readonly FleetRecentCompletion[]): FleetRecentCompletion[] {
  return [...items].sort((a, b) => {
    const aRead = a.readAt !== null ? 1 : 0
    const bRead = b.readAt !== null ? 1 : 0
    if (aRead !== bRead) return aRead - bRead
    if (b.completedAt !== a.completedAt) return b.completedAt - a.completedAt
    return a.id.localeCompare(b.id)
  })
}

export function pruneAndBoundCompletionsStore(
  store: FleetRecentCompletionsStoreV1,
  nowMs: number,
  maxItems = MAX_RECENT_COMPLETIONS
): FleetRecentCompletionsStoreV1 {
  const dismissedAtByBotId: Record<string, number> = {}
  const dismissedEntries = Object.entries(store.dismissedAtByBotId)
    .filter(([, ts]) => typeof ts === 'number' && Number.isFinite(ts) && ts > 0 && nowMs - ts < DISMISSED_RETENTION_MS)
    .sort((a, b) => b[1] - a[1])
    .slice(0, MAX_DISMISSED_MAP_ENTRIES)
  for (const [botId, ts] of dismissedEntries) {
    dismissedAtByBotId[botId] = ts
  }

  const seenIds = new Set<string>()
  const kept: FleetRecentCompletion[] = []
  for (const item of store.items) {
    if (!item || !item.id || !item.botId) continue
    if (seenIds.has(item.id)) continue
    if (isCompletionExpired(item, nowMs)) continue
    seenIds.add(item.id)
    kept.push(item)
  }

  let bounded = kept
  if (bounded.length > maxItems) {
    // Eviction priority: oldest READ first, then oldest UNREAD
    const evictOrder = [...bounded].sort((a, b) => {
      const aIsRead = a.readAt !== null ? 0 : 1
      const bIsRead = b.readAt !== null ? 0 : 1
      if (aIsRead !== bIsRead) return aIsRead - bIsRead
      const aTs = a.readAt ?? a.completedAt
      const bTs = b.readAt ?? b.completedAt
      if (aTs !== bTs) return aTs - bTs
      return a.id.localeCompare(b.id)
    })
    const dropIds = new Set(evictOrder.slice(0, bounded.length - maxItems).map((i) => i.id))
    bounded = bounded.filter((i) => !dropIds.has(i.id))
  }

  return {
    version: 1,
    items: sortCompletions(bounded),
    dismissedAtByBotId
  }
}

export function reconcileRecentCompletionsStore(
  raw: unknown,
  nowMs: number
): FleetRecentCompletionsStoreV1 {
  if (!raw || typeof raw !== 'object') {
    return { version: 1, items: [], dismissedAtByBotId: {} }
  }
  const obj = raw as Record<string, unknown>
  const rawItems = Array.isArray(obj.items) ? obj.items : []
  const rawDismissed =
    obj.dismissedAtByBotId && typeof obj.dismissedAtByBotId === 'object'
      ? (obj.dismissedAtByBotId as Record<string, unknown>)
      : {}

  const dismissedAtByBotId: Record<string, number> = {}
  for (const [botId, ts] of Object.entries(rawDismissed)) {
    if (typeof botId === 'string' && botId.trim() && typeof ts === 'number' && Number.isFinite(ts) && ts > 0) {
      dismissedAtByBotId[botId] = ts
    }
  }

  const items: FleetRecentCompletion[] = []
  for (const entry of rawItems) {
    if (!entry || typeof entry !== 'object') continue
    const rec = entry as Record<string, unknown>
    const id = typeof rec.id === 'string' && rec.id.trim() ? rec.id.trim() : ''
    const botId = typeof rec.botId === 'string' && rec.botId.trim() ? rec.botId.trim() : ''
    const botName = typeof rec.botName === 'string' && rec.botName.trim() ? rec.botName.trim() : ''
    const groupId = typeof rec.groupId === 'string' && rec.groupId.trim() ? rec.groupId.trim() : 'grp-uncategorized'
    const completedAt =
      typeof rec.completedAt === 'number' && Number.isFinite(rec.completedAt) && rec.completedAt > 0
        ? rec.completedAt
        : 0
    if (!id || !botId || !botName || completedAt <= 0) continue

    const readAt =
      rec.readAt === null || rec.readAt === undefined
        ? null
        : typeof rec.readAt === 'number' && Number.isFinite(rec.readAt) && rec.readAt > 0
          ? rec.readAt
          : null

    let prLink: FleetRecentCompletion['prLink'] = null
    if (rec.prLink && typeof rec.prLink === 'object') {
      const pr = rec.prLink as Record<string, unknown>
      if (typeof pr.url === 'string' && isSafeExternalUrl(pr.url)) {
        prLink = {
          label: typeof pr.label === 'string' && pr.label.trim() ? pr.label.trim().slice(0, 32) : 'PR',
          url: pr.url.trim()
        }
      }
    }

    items.push({
      id,
      botId,
      botName,
      groupId,
      completedAt,
      summary: sanitizeCompletionSummary(typeof rec.summary === 'string' ? rec.summary : ''),
      chatId: typeof rec.chatId === 'string' && rec.chatId.trim() ? rec.chatId.trim() : null,
      prLink,
      branch: typeof rec.branch === 'string' && rec.branch.trim() ? rec.branch.trim().slice(0, 96) : null,
      outcome: normalizeCompletionOutcome(rec.outcome),
      origin: rec.origin === 'worker' ? 'worker' : 'bot_home',
      readAt
    })
  }

  const deduplicated = deduplicateChatCompletions(items, nowMs)
  return pruneAndBoundCompletionsStore({ version: 1, items: deduplicated, dismissedAtByBotId }, nowMs)
}

export function backfillBlankCompletionSummariesInStore(
  store: FleetRecentCompletionsStoreV1,
  botId: string,
  titleByChatId: ReadonlyMap<string, string>,
  nowMs: number
): { store: FleetRecentCompletionsStoreV1; changed: boolean } {
  if (!botId || titleByChatId.size === 0 || store.items.length === 0) {
    return { store, changed: false }
  }
  let changed = false
  const nextItems = store.items.map((item) => {
    if (item.botId !== botId) return item
    if (item.summary.trim().length > 0) return item
    const normCid = canonicalCompletionChatId(item.chatId)
    if (!normCid) return item
    const rawTitle = titleByChatId.get(normCid)
    if (!rawTitle) return item
    const sanitized = sanitizeCompletionSummary(rawTitle)
    if (!sanitized) return item
    changed = true
    return { ...item, summary: sanitized }
  })
  if (!changed) {
    return { store, changed: false }
  }
  return {
    store: pruneAndBoundCompletionsStore({ ...store, items: nextItems }, nowMs),
    changed: true
  }
}

export interface RecordCompletionInput {
  botId: string
  botName: string
  groupId: string
  completedAt: number
  summary: string
  chatId: string | null
  prLink: FleetRecentCompletion['prLink']
  branch: string | null
  outcome: CompletionOutcome
  origin?: CompletionOrigin
  source: 'event' | 'worktree_ps'
}

export function upsertRecentCompletion(
  store: FleetRecentCompletionsStoreV1,
  input: RecordCompletionInput,
  nowMs: number
): { store: FleetRecentCompletionsStoreV1; changed: boolean } {
  const cleanStore = pruneAndBoundCompletionsStore(store, nowMs)
  if (!input.botId || !input.botName || !Number.isFinite(input.completedAt) || input.completedAt <= 0) {
    return { store: cleanStore, changed: false }
  }
  const dismissedAt = cleanStore.dismissedAtByBotId[input.botId] ?? 0
  if (input.completedAt <= dismissedAt) {
    return { store: cleanStore, changed: false }
  }
  if (nowMs - input.completedAt >= RECENT_COMPLETION_UNREAD_TTL_MS) {
    return { store: cleanStore, changed: false }
  }

  const sanitizedSummary = sanitizeCompletionSummary(input.summary)
  const inputOrigin: CompletionOrigin = input.origin ?? 'bot_home'
  const trimmedInputChatId =
    typeof input.chatId === 'string' && input.chatId.trim() ? input.chatId.trim() : null
  const normInputChatId = canonicalCompletionChatId(trimmedInputChatId)
  const canMergeSameChat = inputOrigin !== 'worker' && normInputChatId !== null

  // Check if an existing completion for this bot already covers this completion timestamp
  let matchedBySameChat = false
  let existingIdx = cleanStore.items.findIndex((item) => {
    if (item.botId !== input.botId) return false
    const itemNormChatId = canonicalCompletionChatId(item.chatId)
    const chatConflict =
      normInputChatId !== null && itemNormChatId !== null && normInputChatId !== itemNormChatId
    if (
      item.completedAt === input.completedAt &&
      (item.origin ?? 'bot_home') === inputOrigin &&
      !chatConflict
    ) {
      return true
    }
    if (input.source === 'worktree_ps') {
      // Worktree ps is a passive snapshot: never duplicate an existing completion at or near this timestamp
      if (Math.abs(item.completedAt - input.completedAt) <= WORKTREE_DEDUPE_WINDOW_MS) return true
      // If we already recorded an even newer completion for this bot, ignore older worktree snapshot
      if (item.completedAt >= input.completedAt) return true
    }
    return false
  })

  if (existingIdx < 0 && canMergeSameChat) {
    existingIdx = cleanStore.items.findIndex(
      (item) =>
        item.botId === input.botId &&
        (item.origin ?? 'bot_home') !== 'worker' &&
        canonicalCompletionChatId(item.chatId) === normInputChatId
    )
    if (existingIdx >= 0) {
      matchedBySameChat = true
    }
  }

  if (existingIdx >= 0) {
    const existing = cleanStore.items[existingIdx]
    const existingNormChatId = canonicalCompletionChatId(existing.chatId)
    const hasCrossChatConflict =
      normInputChatId !== null &&
      existingNormChatId !== null &&
      normInputChatId !== existingNormChatId
    const hasCrossOriginConflict = (existing.origin ?? 'bot_home') !== inputOrigin
    if (input.source === 'worktree_ps' && (hasCrossChatConflict || hasCrossOriginConflict)) {
      return { store: cleanStore, changed: false }
    }
    const normalizedOutcome = normalizeCompletionOutcome(input.outcome)
    const isNewerOrSameTurn = matchedBySameChat && input.completedAt >= existing.completedAt
    const isStrictlyNewerTurn = matchedBySameChat && input.completedAt > existing.completedAt

    const nextCompletedAt = matchedBySameChat
      ? Math.max(existing.completedAt, input.completedAt)
      : existing.completedAt
    const nextReadAt = isStrictlyNewerTurn ? null : existing.readAt
    const nextSummary = isNewerOrSameTurn
      ? sanitizedSummary || existing.summary
      : existing.summary || sanitizedSummary
    const nextChatId = existing.chatId ?? trimmedInputChatId
    const nextPrLink = isNewerOrSameTurn
      ? input.prLink ?? existing.prLink
      : existing.prLink ?? input.prLink
    const nextBranch = isNewerOrSameTurn
      ? input.branch ?? existing.branch
      : existing.branch ?? input.branch
    const nextOutcome = isNewerOrSameTurn
      ? normalizedOutcome !== 'unknown'
        ? normalizedOutcome
        : existing.outcome
      : existing.outcome !== 'unknown'
        ? existing.outcome
        : normalizedOutcome
    const nextGroupId = input.groupId || existing.groupId
    const nextBotName = input.botName || existing.botName

    const didChange =
      nextCompletedAt !== existing.completedAt ||
      nextReadAt !== existing.readAt ||
      nextSummary !== existing.summary ||
      nextChatId !== existing.chatId ||
      nextPrLink !== existing.prLink ||
      nextBranch !== existing.branch ||
      nextOutcome !== existing.outcome ||
      nextGroupId !== existing.groupId ||
      nextBotName !== existing.botName

    if (!didChange) {
      return { store: cleanStore, changed: false }
    }
    const updatedItems = [...cleanStore.items]
    updatedItems[existingIdx] = {
      ...existing,
      botName: nextBotName,
      groupId: nextGroupId,
      completedAt: nextCompletedAt,
      readAt: nextReadAt,
      summary: nextSummary,
      chatId: nextChatId,
      prLink: nextPrLink,
      branch: nextBranch,
      outcome: nextOutcome
    }
    return {
      store: pruneAndBoundCompletionsStore(
        { ...cleanStore, items: updatedItems },
        nowMs
      ),
      changed: true
    }
  }

  // Generate collision-free ID even if two distinct events share a millisecond
  let id = `rc-${input.botId}-${Math.floor(input.completedAt)}`
  let suffix = 1
  const existingIds = new Set(cleanStore.items.map((i) => i.id))
  while (existingIds.has(id)) {
    suffix += 1
    id = `rc-${input.botId}-${Math.floor(input.completedAt)}-${suffix}`
  }

  const nextItem: FleetRecentCompletion = {
    id,
    botId: input.botId,
    botName: input.botName,
    groupId: input.groupId,
    completedAt: input.completedAt,
    summary: sanitizedSummary,
    chatId: trimmedInputChatId,
    prLink: input.prLink,
    branch: input.branch,
    outcome: normalizeCompletionOutcome(input.outcome),
    origin: input.origin ?? 'bot_home',
    readAt: null
  }

  return {
    store: pruneAndBoundCompletionsStore(
      { ...cleanStore, items: [nextItem, ...cleanStore.items] },
      nowMs
    ),
    changed: true
  }
}

export function markCompletionReadInStore(
  store: FleetRecentCompletionsStoreV1,
  target: { id?: string; botId?: string; upToTimestamp?: number; excludeOrigin?: CompletionOrigin },
  nowMs: number
): { store: FleetRecentCompletionsStoreV1; changed: boolean } {
  let changed = false
  const nextItems = store.items.map((item) => {
    if (item.readAt !== null) return item
    if (target.excludeOrigin && (item.origin ?? 'bot_home') === target.excludeOrigin) return item
    const matchId = target.id ? item.id === target.id : true
    const matchBot = target.botId ? item.botId === target.botId : true
    const matchTs =
      typeof target.upToTimestamp === 'number' ? item.completedAt <= target.upToTimestamp : true
    if (matchId && matchBot && matchTs) {
      changed = true
      return { ...item, readAt: nowMs }
    }
    return item
  })
  if (!changed) {
    const pruned = pruneAndBoundCompletionsStore(store, nowMs)
    return { store: pruned, changed: pruned.items.length !== store.items.length }
  }
  return {
    store: pruneAndBoundCompletionsStore({ ...store, items: nextItems }, nowMs),
    changed: true
  }
}

export function markAllCompletionsReadInStore(
  store: FleetRecentCompletionsStoreV1,
  nowMs: number
): { store: FleetRecentCompletionsStoreV1; changed: boolean } {
  let changed = false
  const nextItems = store.items.map((item) => {
    if (item.readAt !== null) return item
    changed = true
    return { ...item, readAt: nowMs }
  })
  if (!changed) {
    const pruned = pruneAndBoundCompletionsStore(store, nowMs)
    return { store: pruned, changed: pruned.items.length !== store.items.length }
  }
  return {
    store: pruneAndBoundCompletionsStore({ ...store, items: nextItems }, nowMs),
    changed: true
  }
}

export function dismissCompletionInStore(
  store: FleetRecentCompletionsStoreV1,
  id: string,
  nowMs: number
): { store: FleetRecentCompletionsStoreV1; changed: boolean; dismissedBotId: string | null } {
  const target = store.items.find((i) => i.id === id)
  if (!target) {
    return { store: pruneAndBoundCompletionsStore(store, nowMs), changed: false, dismissedBotId: null }
  }
  const nextItems = store.items.filter((i) => i.id !== id)
  const hasNewerSameBot = nextItems.some(
    (i) => i.botId === target.botId && i.completedAt > target.completedAt
  )
  const prevDismissed = store.dismissedAtByBotId[target.botId] ?? 0
  const nextDismissed = {
    ...store.dismissedAtByBotId,
    [target.botId]: hasNewerSameBot
      ? Math.max(prevDismissed, target.completedAt)
      : Math.max(prevDismissed, target.completedAt, nowMs)
  }
  return {
    store: pruneAndBoundCompletionsStore(
      { version: 1, items: nextItems, dismissedAtByBotId: nextDismissed },
      nowMs
    ),
    changed: true,
    dismissedBotId: target.botId
  }
}

export function clearAllCompletionsInStore(
  store: FleetRecentCompletionsStoreV1,
  nowMs: number
): { store: FleetRecentCompletionsStoreV1; changed: boolean } {
  if (store.items.length === 0) {
    return { store: pruneAndBoundCompletionsStore(store, nowMs), changed: false }
  }
  const nextDismissed = { ...store.dismissedAtByBotId }
  for (const item of store.items) {
    const prev = nextDismissed[item.botId] ?? 0
    nextDismissed[item.botId] = Math.max(prev, item.completedAt, nowMs)
  }
  return {
    store: pruneAndBoundCompletionsStore(
      { version: 1, items: [], dismissedAtByBotId: nextDismissed },
      nowMs
    ),
    changed: true
  }
}

export function getNextCompletionExpiryAt(store: FleetRecentCompletionsStoreV1): number | null {
  let earliest = Infinity
  for (const item of store.items) {
    const exp =
      item.readAt !== null
        ? item.readAt + RECENT_COMPLETION_READ_TTL_MS
        : item.completedAt + RECENT_COMPLETION_UNREAD_TTL_MS
    if (exp < earliest) earliest = exp
  }
  return Number.isFinite(earliest) ? earliest : null
}

/**
 * Excludes completions belonging to a Bot currently in the 0-30s Tier 3 `just_finished`
 * highlight state so the same Bot NEVER displays simultaneously in Tier 3 and the Bottom Dock.
 */
export function filterSettledCompletions(
  completions: readonly FleetRecentCompletion[],
  bots: readonly Pick<FleetBotNode, 'id' | 'state'>[]
): FleetRecentCompletion[] {
  const justFinishedBotIds = new Set<string>()
  for (const b of bots) {
    if (b.state === 'just_finished') {
      justFinishedBotIds.add(b.id)
    }
  }
  return completions.filter((c) => !justFinishedBotIds.has(c.botId))
}

export interface CoalescedBotCompletions {
  botId: string
  botName: string
  groupId: string
  latest: FleetRecentCompletion
  older: FleetRecentCompletion[]
  totalCount: number
  unreadCount: number
  hasUnread: boolean
}

/**
 * Bot-level Coalescing for the Popover Tray:
 * - Multiple completions by the same Bot collapse into 1 row (latest + `+k` badge).
 * - Preserves strict "unread first -> newest first" ordering.
 */
export function coalesceCompletionsByBot(
  completions: readonly FleetRecentCompletion[]
): CoalescedBotCompletions[] {
  const sorted = sortCompletions(completions)
  const byBot = new Map<string, FleetRecentCompletion[]>()
  for (const item of sorted) {
    const arr = byBot.get(item.botId)
    if (arr) {
      arr.push(item)
    } else {
      byBot.set(item.botId, [item])
    }
  }

  const groups: CoalescedBotCompletions[] = []
  for (const [botId, items] of byBot) {
    // Within a Bot group: unread first, then newest first
    const ordered = sortCompletions(items)
    const latest = ordered[0]
    const older = ordered.slice(1)
    const unreadCount = ordered.filter((i) => i.readAt === null).length
    groups.push({
      botId,
      botName: latest.botName,
      groupId: latest.groupId,
      latest,
      older,
      totalCount: ordered.length,
      unreadCount,
      hasUnread: unreadCount > 0
    })
  }

  groups.sort((a, b) => {
    const aRead = a.hasUnread ? 0 : 1
    const bRead = b.hasUnread ? 0 : 1
    if (aRead !== bRead) return aRead - bRead
    if (b.latest.completedAt !== a.latest.completedAt) {
      return b.latest.completedAt - a.latest.completedAt
    }
    return a.botName.localeCompare(b.botName)
  })
  return groups
}
