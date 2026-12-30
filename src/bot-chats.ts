import type {
  BotChatCloseRefusalCategory,
  BotChatLastTurn,
  BotChatSource,
  BotChatState,
  FleetBotChatItem
} from './protocol.ts'

export type { BotChatCloseRefusalCategory } from './protocol.ts'

export const BOT_CHAT_INITIAL_LIMIT = 6
export const BOT_CHAT_HIGH_PRIORITY_CAP = 8
export const BOT_CHAT_EXPAND_STEP = 15
export const BOT_CHAT_FILTER_THRESHOLD = 12
export const BOT_CHAT_FILTER_MAX_RESULTS = 20
export const BOT_CHAT_FALLBACK_TITLE_MAX_CHARS = 40
export const BOT_CHAT_SUMMARY_MAX_CHARS = 120
export const BOT_CHAT_BATCH_CLOSE_CAP = 100

const STRUCTURED_SESSION_PANE_RE =
  /^structured-agent-session-([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})(?::.*)?$/i

const OPEN_TARGET_PREFIX_RE = /^(?:chat:|orca_session_id:)\s*/i
const CLOSE_ID_FORBIDDEN_CHAR_RE = /[\s\x00-\x1f\x7f]/

const REFUSAL_VIEWING_RE =
  /\b(?:viewing|viewer)\b|\bcurrently\s+viewing\b|\bpane\s+is\s+focused\b|\bopen\s+in\s+(?:viewer|pane|tab|window)\b|\bfocused\s+in\b|有人正在看|正在檢視|正在查看|正在瀏覽|正在浏览/i
const REFUSAL_EXTERNAL_OR_GROUP_RE =
  /\b(?:external(?:ly)?|slack|telegram|discord|whatsapp|bridge|channel|group(?:\s+chat)?|teammate)\b|外部|群組|群组|頻道|频道|隊友|队友/i
const REFUSAL_ACTIVE_RE =
  /\b(?:running(?!\s+workers?\b)|busy|working|streaming)\b|in[\s_-]?progress|waiting(?:\s+for)?\s+repl(?:y|ies)|執行中|执行中|忙碌|等待回覆|等待回复/i
const REFUSAL_OPEN_WORK_RE =
  /\b(?:open\s+item|active\s+task|pending|unfinished|open\s+work|child\s+workers?|active\s+workers?|running\s+workers?|unread\s+mail|automation|bound)\b|待辦|待办|未完成|未讀郵件|未读邮件|自動化|自动化|待拍板/i

const ENVELOPE_CLOSED_RE = /─+\s*From:[\s\S]*?─+/gi
const ENVELOPE_LINE_RE = /─+\s*From:[^\r\n]*/gi
const SUBJECT_PREFIX_RE = /(?:^|\s)Subject\s*[:：]\s*/gi
const PAYLOAD_JSON_RE = /\[Payload\s*:\s*\{[\s\S]*?\}\s*\]/gi
const PAYLOAD_BRACKET_RE = /\[Payload\s*:[^\]]*\]?/gi
const ORCA_SESSION_TOKEN_RE = /\borca_session_id\s*:\s*/gi
const CHAT_PREFIX_UUID_RE = /\bchat\s*:\s*[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi
const UUID_RE = /\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi
const MACHINE_ID_RE = /\b(?:chat|item|dispatch)_[A-Za-z0-9_-]+\b/gi
const MARKDOWN_NOISE_RE = /[#*]/g
const ECHO_STRIP_RE = /[\s\p{P}\p{S}]+/gu

export interface RawBotChatInput {
  id: string
  title: string | null
  home: boolean
  homeOf?: string | null
  closed: boolean
  lastActivityAt: number
  lastAsked?: string | null
  lastSaid?: string | null
  reason?: string | null
  lastTurn?: BotChatLastTurn
}

export interface LiveChatStateHint {
  state: BotChatState
  updatedAt?: number
}

export interface SanitizeBotChatInput {
  title?: string | null
  lastAsked?: string | null
  lastSaid?: string | null
  home?: boolean
  source?: BotChatSource
}

export interface SanitizeBotChatResult {
  title: string
  summary: string
  isFallbackTitle: boolean
}

export interface BuildBotChatItemsInput {
  chats: readonly RawBotChatInput[]
  liveByChatId?: ReadonlyMap<string, LiveChatStateHint>
  collabChatIds?: ReadonlySet<string>
}

export interface BuildBotChatItemsResult {
  openChats: FleetBotChatItem[]
  closedChats: FleetBotChatItem[]
}

export interface SelectVisibleBotChatsInput {
  openChats: readonly FleetBotChatItem[]
  query: string
  expandedLimit: number
}

export interface SelectVisibleBotChatsResult {
  items: FleetBotChatItem[]
  remainingOpenCount: number
  matchedTotal: number
  isFiltered: boolean
  showFilterBar: boolean
}

function truncateCodePoints(text: string, maxChars: number): string {
  const chars = Array.from(text)
  if (chars.length <= maxChars) return text
  if (maxChars <= 1) return chars.slice(0, maxChars).join('')
  return `${chars.slice(0, maxChars - 1).join('').trimEnd()}…`
}

function cleanChatText(raw: string | null | undefined): string {
  if (typeof raw !== 'string' || !raw) return ''
  let text = raw
  // Strip payload blocks (handle nested JSON objects inside [Payload: {...}] first)
  const payloadIdx = text.search(/\[Payload\s*:/i)
  if (payloadIdx >= 0) {
    // Remove balanced bracket payload segments; if unclosed, strip to end
    let out = ''
    let cursor = 0
    while (cursor < text.length) {
      const nextIdx = text.slice(cursor).search(/\[Payload\s*:/i)
      if (nextIdx < 0) {
        out += text.slice(cursor)
        break
      }
      const absIdx = cursor + nextIdx
      out += text.slice(cursor, absIdx)
      let depth = 0
      let endIdx = text.length
      for (let i = absIdx; i < text.length; i += 1) {
        const ch = text[i]
        if (ch === '[') depth += 1
        else if (ch === ']') {
          depth -= 1
          if (depth === 0) {
            endIdx = i + 1
            break
          }
        }
      }
      cursor = endIdx
    }
    text = out
  }
  text = text
    .replace(PAYLOAD_JSON_RE, ' ')
    .replace(PAYLOAD_BRACKET_RE, ' ')
    .replace(ENVELOPE_CLOSED_RE, ' ')
    .replace(ENVELOPE_LINE_RE, ' ')
    .replace(SUBJECT_PREFIX_RE, ' ')
    .replace(ORCA_SESSION_TOKEN_RE, ' ')
    .replace(CHAT_PREFIX_UUID_RE, ' ')
    .replace(UUID_RE, ' ')
    .replace(MACHINE_ID_RE, ' ')
    .replace(MARKDOWN_NOISE_RE, '')
    .replace(/\s+/g, ' ')
    .trim()
  return text
}

function normalizeForEchoCheck(text: string): string {
  return text.toLowerCase().replace(ECHO_STRIP_RE, '')
}

function isEchoOfTitle(candidate: string, title: string): boolean {
  const normCand = normalizeForEchoCheck(candidate)
  const normTitle = normalizeForEchoCheck(title)
  if (!normCand || !normTitle) return false
  if (normCand === normTitle) return true
  const candChars = Array.from(normCand)
  const titleChars = Array.from(normTitle)
  if (candChars.length >= 10 && titleChars.length >= 10) {
    if (candChars.slice(0, 10).join('') === titleChars.slice(0, 10).join('')) {
      return true
    }
  }
  const minLen = Math.min(candChars.length, titleChars.length)
  if (minLen >= 6 && (normCand.startsWith(normTitle) || normTitle.startsWith(normCand))) {
    return true
  }
  return false
}

/**
 * Extracts canonical Orca Chat UUID from `structured-agent-session-<uuid>[:subId]`.
 * Rejects bare UUIDs, terminal panes, raw model session IDs, and malformed strings.
 */
export function extractOrcaChatIdFromPaneKey(paneKey: string | null | undefined): string | null {
  if (typeof paneKey !== 'string') return null
  const trimmed = paneKey.trim()
  if (!trimmed) return null
  const match = STRUCTURED_SESSION_PANE_RE.exec(trimmed)
  if (!match) return null
  return match[1].toLowerCase()
}

/**
 * Canonicalizes any raw/prefixed Orca chat target into `chat:<uuid>`.
 * Prevents double prefixes (`chat:chat:` or `chat:orca_session_id:`) that fail CLI validation.
 */
export function normalizeBotChatOpenTarget(chatId: string): string {
  if (typeof chatId !== 'string') return ''
  let clean = chatId.trim()
  while (OPEN_TARGET_PREFIX_RE.test(clean)) {
    clean = clean.replace(OPEN_TARGET_PREFIX_RE, '').trim()
  }
  if (!clean) return ''
  return `chat:${clean}`
}

/**
 * Strips repeated `chat:` / `orca_session_id:` prefixes and rejects empty, whitespace,
 * control characters (`\x00-\x1f`, `\x7f`), or flag-injection (`-...`) IDs.
 */
export function normalizeBotChatCloseId(rawId: string): string | null {
  if (typeof rawId !== 'string') return null
  let clean = rawId.trim()
  while (OPEN_TARGET_PREFIX_RE.test(clean)) {
    clean = clean.replace(OPEN_TARGET_PREFIX_RE, '').trim()
  }
  if (!clean) return null
  if (clean.startsWith('-')) return null
  if (CLOSE_ID_FORBIDDEN_CHAR_RE.test(clean)) return null
  return clean
}

function hasNonEmptyHomeOf(homeOf: string | null | undefined): boolean {
  return typeof homeOf === 'string' && homeOf.trim().length > 0
}

/**
 * Single-row close guard: allows ONLY open non-home non-homeOf `idle` or `unread` chats.
 */
export function isBotChatClosable(chat: {
  home: boolean
  homeOf?: string | null
  closed: boolean
  state: string
}): boolean {
  if (chat.closed || chat.home || hasNonEmptyHomeOf(chat.homeOf)) return false
  return chat.state === 'idle' || chat.state === 'unread'
}

/**
 * Batch cleanup selector (Red Line #1): strictly selects ONLY open non-home non-homeOf
 * pure `idle` chats (excludes `unread` and all active states), sorted oldest-first (`null` oldest),
 * capped at `cap` (max 100), without mutating the input array.
 */
export function selectIdleChatsForBatchClose<
  T extends {
    id: string
    home: boolean
    homeOf?: string | null
    closed: boolean
    state: string
    lastActivityAt: number | null
  }
>(chats: readonly T[], cap = BOT_CHAT_BATCH_CLOSE_CAP): T[] {
  const effectiveCap = Math.max(0, Math.min(BOT_CHAT_BATCH_CLOSE_CAP, Math.floor(cap)))
  if (effectiveCap === 0) return []
  const eligible = chats.filter(
    (c) => !c.closed && !c.home && !hasNonEmptyHomeOf(c.homeOf) && c.state === 'idle'
  )
  eligible.sort((a, b) => {
    const ta =
      typeof a.lastActivityAt === 'number' && Number.isFinite(a.lastActivityAt)
        ? a.lastActivityAt
        : Number.NEGATIVE_INFINITY
    const tb =
      typeof b.lastActivityAt === 'number' && Number.isFinite(b.lastActivityAt)
        ? b.lastActivityAt
        : Number.NEGATIVE_INFINITY
    if (ta !== tb) return ta - tb
    return compareStringAsc(a.id, b.id)
  })
  return eligible.slice(0, effectiveCap)
}

/**
 * Classifies `orca bot chats close` refusal reasons into Q2=A's 4 high-frequency user-facing
 * categories, falling back cleanly to `'other'`.
 */
export function classifyBotChatCloseRefusal(reason: string): BotChatCloseRefusalCategory {
  if (typeof reason !== 'string') return 'other'
  const text = reason.trim()
  if (!text) return 'other'
  if (REFUSAL_VIEWING_RE.test(text)) return 'viewing'
  if (REFUSAL_EXTERNAL_OR_GROUP_RE.test(text)) return 'external_or_group'
  if (REFUSAL_ACTIVE_RE.test(text)) return 'active'
  if (REFUSAL_OPEN_WORK_RE.test(text)) return 'open_work'
  return 'other'
}

/**
 * Sanitizes raw chat title/summary fields, strips envelope/payload/UUID/machine-ID/Markdown noise,
 * applies the fallback title chain (title -> lastAsked(40) -> lastSaid(40) -> source default),
 * and enforces the anti-echo guard so Line 2 never duplicates Line 1.
 */
export function sanitizeBotChatTitleAndSummary(
  input: SanitizeBotChatInput
): SanitizeBotChatResult {
  const cleanTitle = cleanChatText(input.title)
  const cleanAsked = cleanChatText(input.lastAsked)
  const cleanSaid = cleanChatText(input.lastSaid)

  let title: string
  let isFallbackTitle: boolean
  let titleOrigin: 'title' | 'asked' | 'said' | 'default'

  if (cleanTitle) {
    title = cleanTitle
    isFallbackTitle = false
    titleOrigin = 'title'
  } else if (cleanAsked) {
    title = truncateCodePoints(cleanAsked, BOT_CHAT_FALLBACK_TITLE_MAX_CHARS)
    isFallbackTitle = true
    titleOrigin = 'asked'
  } else if (cleanSaid) {
    title = truncateCodePoints(cleanSaid, BOT_CHAT_FALLBACK_TITLE_MAX_CHARS)
    isFallbackTitle = true
    titleOrigin = 'said'
  } else {
    isFallbackTitle = true
    titleOrigin = 'default'
    if (input.home || input.source === 'home') {
      title = '主對話'
    } else if (input.source === 'collab') {
      title = '跨 Bot 協作對話'
    } else {
      title = '未命名對話'
    }
  }

  let summary = ''
  if (titleOrigin === 'title') {
    if (cleanSaid && !isEchoOfTitle(cleanSaid, title)) {
      summary = truncateCodePoints(cleanSaid, BOT_CHAT_SUMMARY_MAX_CHARS)
    } else if (cleanAsked && !isEchoOfTitle(cleanAsked, title)) {
      summary = truncateCodePoints(cleanAsked, BOT_CHAT_SUMMARY_MAX_CHARS)
    }
  } else if (titleOrigin === 'asked') {
    if (cleanSaid && !isEchoOfTitle(cleanSaid, title)) {
      summary = truncateCodePoints(cleanSaid, BOT_CHAT_SUMMARY_MAX_CHARS)
    }
  }
  // titleOrigin === 'said' or 'default': no distinct summary available -> ''

  return { title, summary, isFallbackTitle }
}

function getOpenChatSortTier(item: FleetBotChatItem): number {
  if (item.state === 'blocked') return 0
  if (item.state === 'working') return 1
  if (item.state === 'waiting') return 2
  if (item.state === 'unread') return 3
  if (item.home) return 4
  return 5
}

export function isHighPriorityBotChatState(state: BotChatState): boolean {
  return state === 'blocked' || state === 'working' || state === 'waiting' || state === 'unread'
}

export function getBotChatStateRank(state: BotChatState): number {
  switch (state) {
    case 'blocked':
      return 5
    case 'working':
      return 4
    case 'waiting':
      return 3
    case 'unread':
      return 2
    case 'idle':
      return 1
    case 'ended':
      return 0
  }
}

function compareStringAsc(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0
}

function inferColdStartStateFromLastTurn(
  lastTurn: BotChatLastTurn | undefined
): BotChatState | null {
  if (!lastTurn) return null
  const st = lastTurn.state.trim().toLowerCase()
  if (st === 'blocked' || st === 'permission') return 'blocked'
  if (
    st === 'running' ||
    st === 'working' ||
    st === 'streaming' ||
    st === 'in_progress' ||
    st === 'in-progress'
  ) {
    return 'working'
  }
  if (st === 'waiting') return 'waiting'
  return null
}

/**
 * Splits raw bot chats into sorted `openChats` and `closedChats`, merging live states & collab tags,
 * guaranteeing strict `home: true` uniqueness and deterministic 6-tier priority ordering.
 */
export function buildBotChatItems(input: BuildBotChatItemsInput): BuildBotChatItemsResult {
  const { chats, liveByChatId, collabChatIds } = input
  const deduped = new Map<string, RawBotChatInput>()

  for (const chat of chats) {
    const id = chat.id?.trim()
    if (!id) continue
    const existing = deduped.get(id)
    if (!existing) {
      deduped.set(id, { ...chat, id })
      continue
    }
    // Prefer open over closed, home over non-home, then fresher activity
    const preferNext =
      (existing.closed && !chat.closed) ||
      (!existing.home && chat.home && existing.closed === chat.closed) ||
      (existing.closed === chat.closed && chat.lastActivityAt > existing.lastActivityAt)
    if (preferNext) {
      deduped.set(id, { ...chat, id })
    }
  }

  const openChats: FleetBotChatItem[] = []
  const closedChats: FleetBotChatItem[] = []
  let seenOpenHome = false

  for (const chat of deduped.values()) {
    const isHome = Boolean(chat.home) && (!chat.closed ? !seenOpenHome : false)
    if (!chat.closed && isHome) {
      seenOpenHome = true
    }

    const source: BotChatSource = isHome
      ? 'home'
      : collabChatIds?.has(chat.id)
        ? 'collab'
        : 'side'

    const liveHint = liveByChatId?.get(chat.id)
    const state: BotChatState = chat.closed
      ? 'ended'
      : liveHint && liveHint.state !== 'ended'
        ? liveHint.state
        : (inferColdStartStateFromLastTurn(chat.lastTurn) ?? 'idle')

    const sanitized = sanitizeBotChatTitleAndSummary({
      title: chat.title,
      lastAsked: chat.lastAsked,
      lastSaid: chat.lastSaid,
      home: isHome,
      source
    })

    const homeOf =
      typeof chat.homeOf === 'string' && chat.homeOf.trim() ? chat.homeOf.trim() : null

    const item: FleetBotChatItem = {
      id: chat.id,
      title: sanitized.title,
      summary: sanitized.summary,
      isFallbackTitle: sanitized.isFallbackTitle,
      state,
      home: isHome,
      homeOf,
      closed: Boolean(chat.closed),
      source,
      lastActivityAt: Number.isFinite(chat.lastActivityAt) ? chat.lastActivityAt : 0,
      ...(chat.lastTurn ? { lastTurn: chat.lastTurn } : {})
    }

    if (item.closed) {
      closedChats.push(item)
    } else {
      openChats.push(item)
    }
  }

  openChats.sort((a, b) => {
    const tierDiff = getOpenChatSortTier(a) - getOpenChatSortTier(b)
    if (tierDiff !== 0) return tierDiff
    if (b.lastActivityAt !== a.lastActivityAt) return b.lastActivityAt - a.lastActivityAt
    return compareStringAsc(a.id, b.id)
  })

  closedChats.sort((a, b) => {
    if (b.lastActivityAt !== a.lastActivityAt) return b.lastActivityAt - a.lastActivityAt
    return compareStringAsc(a.id, b.id)
  })

  return { openChats, closedChats }
}

/**
 * Selects visible open chats with high-frequency flood protection:
 * - Quick filter bar appears only when openChats.length >= 12.
 * - Unfiltered default cap = max(expandedLimit, min(8, highPriorityCount)).
 * - Filtered mode matches across title / summary / source up to 20 results.
 */
export function selectVisibleBotChats(
  input: SelectVisibleBotChatsInput
): SelectVisibleBotChatsResult {
  const { openChats, query, expandedLimit } = input
  const showFilterBar = openChats.length >= BOT_CHAT_FILTER_THRESHOLD
  const trimmed = query.trim().toLowerCase()

  if (trimmed.length > 0) {
    const matched = openChats.filter(
      (chat) =>
        chat.title.toLowerCase().includes(trimmed) ||
        chat.summary.toLowerCase().includes(trimmed) ||
        chat.source.toLowerCase().includes(trimmed)
    )
    const items = matched.slice(0, BOT_CHAT_FILTER_MAX_RESULTS)
    return {
      items,
      remainingOpenCount: Math.max(0, matched.length - items.length),
      matchedTotal: matched.length,
      isFiltered: true,
      showFilterBar
    }
  }

  let highPriorityCount = 0
  for (const chat of openChats) {
    if (isHighPriorityBotChatState(chat.state)) {
      highPriorityCount += 1
    }
  }
  const safeBaseLimit = Math.max(1, expandedLimit)
  const effectiveLimit = Math.max(
    safeBaseLimit,
    Math.min(BOT_CHAT_HIGH_PRIORITY_CAP, highPriorityCount)
  )
  const items = openChats.slice(0, effectiveLimit)
  return {
    items,
    remainingOpenCount: Math.max(0, openChats.length - items.length),
    matchedTotal: openChats.length,
    isFiltered: false,
    showFilterBar
  }
}
