import type {
  FleetItemDetailAttachments,
  FleetItemDetailOption,
  FleetItemDetailQuestion,
  FleetItemDetailResponse,
  FleetItemDetailSuccess,
  FleetReplyAnswerInput,
  FleetReplyNeedsYouInput
} from './protocol.ts'

export const MAX_ITEM_DETAIL_QUESTIONS = 10
export const MAX_ITEM_DETAIL_OPTIONS = 20
export const MAX_ITEM_DETAIL_TITLE_CODE_POINTS = 120
export const MAX_ITEM_DETAIL_PROMPT_CODE_POINTS = 160
export const MAX_ITEM_DETAIL_LABEL_CODE_POINTS = 160
export const MAX_ITEM_DETAIL_DETAIL_CODE_POINTS = 240
export const MAX_ITEM_DETAIL_CONTEXT_CODE_POINTS = 2_400
export const MAX_ITEM_DETAIL_ATTACHMENT_NAMES = 16
// Reserve headroom under 16 KiB (16,384 B) for worker-hydrated `pendingReply` and `fromCache`.
export const MAX_ITEM_DETAIL_BYTES = 15_800

export const MAX_REPLY_CUSTOM_TEXT_CODE_POINTS = 500
export const MAX_REPLY_TEXT_LEN = 2_000

const ANSI_CSI_RE = /\x1b\[[0-?]*[ -/]*[@-~]/g
const CONTROL_CHARS_RE = /[\x00-\x08\x0b\x0c\x0e-\x1f\x7f-\x9f]/g
const BIDI_CHARS_RE = /[\u200e\u200f\u202a-\u202e\u2066-\u2069]/g

const QUOTED_HTML_REF_RE = /@["']([^"'\r\n]+?\.html?)["']/gi
const UNQUOTED_HTML_REF_RE = /@((?:\/|[A-Za-z]:\\)[^\s"'<>]+?\.html?)/gi
const RAW_LOCAL_ABS_PATH_RE =
  /(?:^|(?<=[\s"'([<]))(?:\/(?:Users|home|tmp|var|private|opt|etc|Volumes)\/[^\s"'<>)\]]+|[A-Za-z]:\\[^\s"'<>)\]]+)/g

const CHAT_ID_PREFIX_RE = /^(?:chat:|orca_session_id:)\s*/i
const UNSAFE_ID_CHAR_RE = /[\s\x00-\x1f\x7f]/

export function countCodePoints(text: string): number {
  return Array.from(text).length
}

export function truncateCodePoints(text: string, maxCodePoints: number, ellipsis = '…'): string {
  if (maxCodePoints <= 0) return ''
  const cps = Array.from(text)
  if (cps.length <= maxCodePoints) return text
  const ellipsisCps = Array.from(ellipsis)
  if (ellipsisCps.length === 0 || maxCodePoints <= ellipsisCps.length) {
    return cps.slice(0, maxCodePoints).join('')
  }
  return `${cps.slice(0, maxCodePoints - ellipsisCps.length).join('').trimEnd()}${ellipsis}`
}

function truncateUtf16Safe(text: string, maxUnits: number, ellipsis = '…'): string {
  if (maxUnits <= 0) return ''
  if (text.length <= maxUnits && countCodePoints(text) <= maxUnits) return text
  const targetUnits = Math.max(0, maxUnits - ellipsis.length)
  let acc = ''
  let cpCount = 0
  const maxCps = Math.max(0, maxUnits - Array.from(ellipsis).length)
  for (const cp of Array.from(text)) {
    if (acc.length + cp.length > targetUnits || cpCount + 1 > maxCps) break
    acc += cp
    cpCount += 1
  }
  return `${acc.trimEnd()}${ellipsis}`
}

export function stripUnsafeChars(raw: string): string {
  return raw
    .replace(ANSI_CSI_RE, '')
    .replace(CONTROL_CHARS_RE, '')
    .replace(BIDI_CHARS_RE, '')
}

export function sanitizeMultilineText(raw: string): string {
  return stripUnsafeChars(raw)
    .replace(/\r\n?/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
}

export function sanitizeSingleLineText(raw: string, maxCodePoints: number): string {
  const flat = stripUnsafeChars(raw)
    .replace(/[\r\n\t]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
  return truncateCodePoints(flat, maxCodePoints)
}

export function normalizeChatSessionId(raw: unknown): string | null {
  if (typeof raw !== 'string') return null
  let clean = raw.trim()
  while (CHAT_ID_PREFIX_RE.test(clean)) {
    clean = clean.replace(CHAT_ID_PREFIX_RE, '').trim()
  }
  if (!clean || clean.startsWith('-') || UNSAFE_ID_CHAR_RE.test(clean)) return null
  return clean
}

function normalizeStatusString(raw: unknown): string {
  if (typeof raw !== 'string') return ''
  const trimmed = raw.trim().toLowerCase()
  if (trimmed === 'needs-you' || trimmed === 'needs_you') return 'needs_you'
  if (trimmed === 'in-progress' || trimmed === 'in_progress') return 'in_progress'
  return trimmed
}

function extractSafeBasename(raw: unknown): string | null {
  if (typeof raw !== 'string') return null
  const cleaned = stripUnsafeChars(raw).replace(/[\r\n\t]+/g, ' ').trim()
  if (!cleaned) return null
  const normalized = cleaned.replace(/\\/g, '/').replace(/\/+$/g, '')
  const sepIdx = normalized.lastIndexOf('/')
  const base = (sepIdx >= 0 ? normalized.slice(sepIdx + 1) : normalized).trim()
  if (!base || base === '.' || base === '..') return null
  if (base.includes('/') || base.includes('\\')) return null
  return truncateCodePoints(base, 80)
}

function extractHtmlRefPaths(rawText: string): string[] {
  const found: string[] = []
  const seen = new Set<string>()
  const collect = (re: RegExp): void => {
    re.lastIndex = 0
    let match: RegExpExecArray | null
    while ((match = re.exec(rawText)) !== null) {
      const refPath = (match[1] ?? '').trim()
      if (!refPath || seen.has(refPath)) continue
      seen.add(refPath)
      found.push(refPath)
    }
  }
  collect(QUOTED_HTML_REF_RE)
  collect(UNQUOTED_HTML_REF_RE)
  return found
}

function stripLocalPathsFromContext(rawText: string): string {
  return rawText
    .replace(QUOTED_HTML_REF_RE, '')
    .replace(UNQUOTED_HTML_REF_RE, '')
    .replace(RAW_LOCAL_ABS_PATH_RE, '')
}

function extractAttachmentItemName(entry: unknown): string | null {
  if (typeof entry === 'string') return extractSafeBasename(entry)
  if (!entry || typeof entry !== 'object') return null
  const rec = entry as Record<string, unknown>
  return (
    extractSafeBasename(rec.name) ??
    extractSafeBasename(rec.filename) ??
    extractSafeBasename(rec.path)
  )
}

function extractAttachments(
  eventData: Record<string, unknown> | null,
  rawTexts: readonly string[]
): FleetItemDetailAttachments {
  const images = Array.isArray(eventData?.images) ? eventData!.images : []
  const files = Array.isArray(eventData?.files) ? eventData!.files : []

  const htmlPaths: string[] = []
  const seenHtmlPaths = new Set<string>()
  for (const raw of rawTexts) {
    if (!raw) continue
    for (const p of extractHtmlRefPaths(raw)) {
      if (seenHtmlPaths.has(p)) continue
      seenHtmlPaths.add(p)
      htmlPaths.push(p)
    }
  }

  const names: string[] = []
  const seenNames = new Set<string>()
  const pushName = (name: string | null): void => {
    if (!name || seenNames.has(name)) return
    if (names.length >= MAX_ITEM_DETAIL_ATTACHMENT_NAMES) return
    seenNames.add(name)
    names.push(name)
  }

  for (const img of images) pushName(extractAttachmentItemName(img))
  for (const file of files) pushName(extractAttachmentItemName(file))
  for (const htmlPath of htmlPaths) pushName(extractSafeBasename(htmlPath))

  return {
    imageCount: images.length,
    fileCount: files.length,
    htmlRefCount: htmlPaths.length,
    names
  }
}

function parseAskQuestions(rawAsk: unknown): FleetItemDetailQuestion[] {
  if (!rawAsk || typeof rawAsk !== 'object') return []
  const askObj = rawAsk as Record<string, unknown>
  if (!Array.isArray(askObj.questions)) return []

  const questions: FleetItemDetailQuestion[] = []
  for (const rawQ of askObj.questions) {
    if (questions.length >= MAX_ITEM_DETAIL_QUESTIONS) break
    if (!rawQ || typeof rawQ !== 'object') continue
    const qRec = rawQ as Record<string, unknown>
    const prompt =
      typeof qRec.prompt === 'string'
        ? sanitizeSingleLineText(qRec.prompt, MAX_ITEM_DETAIL_PROMPT_CODE_POINTS)
        : ''
    if (!prompt) continue

    const rawOptions = Array.isArray(qRec.options) ? qRec.options : []
    const options: FleetItemDetailOption[] = []
    for (const rawOpt of rawOptions) {
      if (options.length >= MAX_ITEM_DETAIL_OPTIONS) break
      if (!rawOpt || typeof rawOpt !== 'object') continue
      const optRec = rawOpt as Record<string, unknown>
      const label =
        typeof optRec.label === 'string'
          ? sanitizeSingleLineText(optRec.label, MAX_ITEM_DETAIL_LABEL_CODE_POINTS)
          : ''
      if (!label) continue
      const detail =
        typeof optRec.detail === 'string'
          ? sanitizeSingleLineText(optRec.detail, MAX_ITEM_DETAIL_DETAIL_CODE_POINTS)
          : ''
      options.push({ label, detail })
    }
    if (options.length === 0) continue

    const rawRec = qRec.recommended
    const recommended =
      typeof rawRec === 'number' &&
      Number.isInteger(rawRec) &&
      rawRec >= 0 &&
      rawRec < options.length
        ? rawRec
        : null

    questions.push({
      prompt,
      multi: Boolean(qRec.multi),
      recommended,
      options
    })
  }

  return questions
}

function enforceItemDetailByteBudget(detail: FleetItemDetailSuccess): FleetItemDetailSuccess {
  const byteSize = (d: FleetItemDetailSuccess): number =>
    Buffer.byteLength(JSON.stringify(d), 'utf8')

  if (byteSize(detail) <= MAX_ITEM_DETAIL_BYTES) return detail

  // Step 1: Trim attachment names
  if (detail.attachments.names.length > 8) {
    detail.attachments = {
      ...detail.attachments,
      names: detail.attachments.names.slice(0, 8).map((n) => truncateCodePoints(n, 48))
    }
    if (byteSize(detail) <= MAX_ITEM_DETAIL_BYTES) return detail
  }

  // Step 2: Shrink context progressively
  for (const ctxCap of [800, 300, 120, 0]) {
    if (countCodePoints(detail.context) > ctxCap) {
      detail.context = ctxCap === 0 ? '' : truncateCodePoints(detail.context, ctxCap)
      if (byteSize(detail) <= MAX_ITEM_DETAIL_BYTES) return detail
    }
  }

  // Step 3: Shrink option details progressively while keeping all questions & options intact
  for (const detailCap of [80, 40, 16, 0]) {
    detail.questions = detail.questions.map((q) => ({
      ...q,
      options: q.options.map((opt) => ({
        ...opt,
        detail: detailCap === 0 ? '' : truncateCodePoints(opt.detail, detailCap)
      }))
    }))
    if (byteSize(detail) <= MAX_ITEM_DETAIL_BYTES) return detail
  }

  // Step 4: Shrink prompt and option labels progressively while keeping all questions & options intact
  for (const [promptCap, labelCap] of [
    [96, 80],
    [64, 48],
    [48, 24],
    [32, 12],
    [20, 6]
  ] as const) {
    detail.questions = detail.questions.map((q) => ({
      ...q,
      prompt: truncateCodePoints(q.prompt, promptCap),
      options: q.options.map((opt) => ({
        ...opt,
        label: truncateCodePoints(opt.label, labelCap)
      }))
    }))
    if (byteSize(detail) <= MAX_ITEM_DETAIL_BYTES) return detail
  }

  // Step 5: Emergency trim on attachment names & title
  detail.attachments = { ...detail.attachments, names: [] }
  detail.title = truncateCodePoints(detail.title, 48)
  if (byteSize(detail) <= MAX_ITEM_DETAIL_BYTES) return detail

  // Final safety net if payload still exceeds budget
  while (detail.questions.length > 1 && byteSize(detail) > MAX_ITEM_DETAIL_BYTES) {
    detail.questions = detail.questions.slice(0, detail.questions.length - 1)
  }
  return detail
}

function extractCliErrorFromPayload(payload: unknown): string {
  if (!payload || typeof payload !== 'object') return 'Invalid CLI response'
  const rec = payload as { error?: unknown }
  if (typeof rec.error === 'string' && rec.error.trim()) return rec.error.trim()
  if (rec.error && typeof rec.error === 'object') {
    const errRec = rec.error as { message?: unknown }
    if (typeof errRec.message === 'string' && errRec.message.trim()) return errRec.message.trim()
  }
  return 'Invalid bot item show response'
}

interface RawEventRecord {
  id: string
  kind: string
  actor: Record<string, unknown> | null
  data: Record<string, unknown> | null
}

function normalizeRawEvent(raw: unknown): RawEventRecord | null {
  if (!raw || typeof raw !== 'object') return null
  const rec = raw as Record<string, unknown>
  const id = typeof rec.id === 'string' && rec.id.trim() ? rec.id.trim() : ''
  const kind = typeof rec.kind === 'string' ? rec.kind.trim().toLowerCase() : ''
  const actor =
    rec.actor && typeof rec.actor === 'object' ? (rec.actor as Record<string, unknown>) : null
  const data =
    rec.data && typeof rec.data === 'object' ? (rec.data as Record<string, unknown>) : null
  return { id, kind, actor, data }
}

/**
 * Pure parser for `orca bot item show <n> --environment local --json`.
 * - Verifies bot ownership via `owner.botId` or `assignee.botId` before exposing any content.
 * - Prevents historical `ask` resurrection across non-`needs_you` status transitions or `actor.kind === 'owner'`.
 * - Sanitizes control/Bidi chars, strips raw local paths, extracts basename-only attachments,
 *   and enforces the strict `< 16 KiB` serialized UTF-8 budget.
 */
export function parseBotItemDetail(
  payload: unknown,
  expectedBotId: string,
  expectedItemNumber: number
): FleetItemDetailResponse {
  const root = payload as {
    ok?: unknown
    error?: unknown
    result?: { item?: unknown; events?: unknown }
  } | null

  if (!root || typeof root !== 'object' || root.ok !== true) {
    return { ok: false, code: 'cli_error', error: extractCliErrorFromPayload(payload) }
  }
  if (!root.result || typeof root.result !== 'object' || !root.result.item || typeof root.result.item !== 'object') {
    return { ok: false, code: 'cli_error', error: 'Missing item in bot item show response' }
  }

  const item = root.result.item as Record<string, unknown>
  const owner =
    item.owner && typeof item.owner === 'object' ? (item.owner as Record<string, unknown>) : null
  const assignee =
    item.assignee && typeof item.assignee === 'object'
      ? (item.assignee as Record<string, unknown>)
      : null

  const ownerBotId = typeof owner?.botId === 'string' ? owner.botId.trim() : ''
  const assigneeBotId = typeof assignee?.botId === 'string' ? assignee.botId.trim() : ''

  if (ownerBotId !== expectedBotId && assigneeBotId !== expectedBotId) {
    return {
      ok: false,
      code: 'ownership_mismatch',
      error: 'Item does not belong to target bot'
    }
  }

  const itemNumber =
    typeof item.number === 'number' && Number.isSafeInteger(item.number) && item.number > 0
      ? item.number
      : expectedItemNumber
  const status = normalizeStatusString(item.status) || 'unknown'
  const version =
    typeof item.version === 'number' && Number.isFinite(item.version) ? Math.trunc(item.version) : 0
  const title =
    typeof item.title === 'string' && item.title.trim()
      ? sanitizeSingleLineText(item.title, MAX_ITEM_DETAIL_TITLE_CODE_POINTS) || 'Untitled item'
      : 'Untitled item'

  const chatObj =
    item.chat && typeof item.chat === 'object' ? (item.chat as Record<string, unknown>) : null
  const chatId = normalizeChatSessionId(chatObj?.id)

  if (status !== 'needs_you') {
    return {
      ok: true,
      botId: expectedBotId,
      itemNumber,
      status,
      version,
      askEventId: null,
      mode: 'not_needs_you',
      title,
      context: '',
      questions: [],
      attachments: { imageCount: 0, fileCount: 0, htmlRefCount: 0, names: [] },
      chatId,
      pendingReply: null
    }
  }

  const rawEvents = Array.isArray(root.result.events) ? root.result.events : []
  const events: RawEventRecord[] = []
  for (const rawEv of rawEvents) {
    const parsed = normalizeRawEvent(rawEv)
    if (parsed) events.push(parsed)
  }

  const questionObj =
    item.question && typeof item.question === 'object'
      ? (item.question as Record<string, unknown>)
      : null
  const explicitEventId =
    typeof questionObj?.eventId === 'string' && questionObj.eventId.trim()
      ? questionObj.eventId.trim()
      : null
  const fallbackQuestionText =
    typeof questionObj?.text === 'string' ? questionObj.text : ''

  let selectedEvent: RawEventRecord | null = null
  let questions: FleetItemDetailQuestion[] = []
  let askEventId: string | null = null

  if (explicitEventId) {
    askEventId = explicitEventId
    selectedEvent = events.find((ev) => ev.id === explicitEventId) ?? null
    if (selectedEvent?.data?.ask) {
      questions = parseAskQuestions(selectedEvent.data.ask)
    }
  } else {
    // Fallback reverse scan: stop at ANY non-needs_you status transition or actor.kind === 'owner'
    let structuredEvent: RawEventRecord | null = null
    let structuredQuestions: FleetItemDetailQuestion[] = []
    let latestCommentEvent: RawEventRecord | null = null
    let latestNeedsYouStatusEvent: RawEventRecord | null = null

    for (let i = events.length - 1; i >= 0; i -= 1) {
      const ev = events[i]
      if (ev.actor?.kind === 'owner') {
        break
      }
      if (ev.kind === 'status') {
        const toStatus = normalizeStatusString(ev.data?.to)
        if (toStatus !== 'needs_you') {
          break
        }
        if (!latestNeedsYouStatusEvent) {
          latestNeedsYouStatusEvent = ev
        }
        continue
      }
      if (ev.data?.ask) {
        const parsedQs = parseAskQuestions(ev.data.ask)
        if (parsedQs.length > 0) {
          structuredEvent = ev
          structuredQuestions = parsedQs
          break
        }
      }
      if (!latestCommentEvent && (ev.kind === 'commented' || typeof ev.data?.text === 'string')) {
        latestCommentEvent = ev
      }
    }

    if (structuredEvent && structuredQuestions.length > 0) {
      selectedEvent = structuredEvent
      questions = structuredQuestions
      askEventId = structuredEvent.id || null
    } else {
      selectedEvent = latestCommentEvent ?? latestNeedsYouStatusEvent
      const rawLastEventId =
        typeof item.lastEventId === 'string' && item.lastEventId.trim()
          ? item.lastEventId.trim()
          : null
      askEventId = selectedEvent?.id || rawLastEventId
    }
  }

  const askObj =
    selectedEvent?.data?.ask && typeof selectedEvent.data.ask === 'object'
      ? (selectedEvent.data.ask as Record<string, unknown>)
      : null
  const rawAskContext = typeof askObj?.context === 'string' ? askObj.context : ''
  const rawEventText = typeof selectedEvent?.data?.text === 'string' ? selectedEvent.data.text : ''

  const rawContextSource = rawAskContext || rawEventText || fallbackQuestionText
  const sanitizedContext = truncateCodePoints(
    sanitizeMultilineText(stripLocalPathsFromContext(rawContextSource)),
    MAX_ITEM_DETAIL_CONTEXT_CODE_POINTS
  )

  const attachments = extractAttachments(selectedEvent?.data ?? null, [
    rawAskContext,
    rawEventText,
    fallbackQuestionText
  ])

  const detail: FleetItemDetailSuccess = {
    ok: true,
    botId: expectedBotId,
    itemNumber,
    status: 'needs_you',
    version,
    askEventId,
    mode: questions.length > 0 ? 'structured' : 'free_text',
    title,
    context: sanitizedContext,
    questions,
    attachments,
    chatId,
    pendingReply: null
  }

  return enforceItemDetailByteBudget(detail)
}

export type ValidateAndFormatReplyResult =
  | { ok: true; text: string }
  | { ok: false; code: 'invalid_input'; error: string }

function quoteCustomTextLines(sanitizedCustomText: string): string {
  return sanitizedCustomText
    .split('\n')
    .map((line) => `> ${line}`)
    .join('\n')
}

/**
 * Validates user reply input against the freshly fetched `FleetItemDetailSuccess`,
 * reconstructs option labels exclusively from server-side `detail.questions`,
 * sanitizes and `> `-quotes `customText`, and formats the `<= 2000`-char envelope
 * with header `[Bot Fleet 回覆 · Item #<n>] <title>` and `in-progress` footer.
 */
export function validateAndFormatNeedsYouReply(
  detail: FleetItemDetailSuccess,
  input: Pick<FleetReplyNeedsYouInput, 'mode' | 'answers' | 'customText'>
): ValidateAndFormatReplyResult {
  if (input.mode !== 'structured' && input.mode !== 'free_text') {
    return { ok: false, code: 'invalid_input', error: 'Invalid reply mode' }
  }

  let sanitizedCustomText = ''
  if (input.customText !== undefined && input.customText !== null) {
    if (typeof input.customText !== 'string') {
      return { ok: false, code: 'invalid_input', error: 'customText must be a string' }
    }
    const normalizedForCount = input.customText.replace(/\r\n?/g, '\n')
    if (countCodePoints(normalizedForCount) > MAX_REPLY_CUSTOM_TEXT_CODE_POINTS) {
      return {
        ok: false,
        code: 'invalid_input',
        error: `customText exceeds ${MAX_REPLY_CUSTOM_TEXT_CODE_POINTS} code points`
      }
    }
    sanitizedCustomText = sanitizeMultilineText(input.customText)
  }

  const safeTitle = sanitizeSingleLineText(detail.title, MAX_ITEM_DETAIL_TITLE_CODE_POINTS) || 'Untitled item'
  const header = `[Bot Fleet 回覆 · Item #${detail.itemNumber}] ${safeTitle}`
  const footer = `請依上述回覆繼續執行，並同步將 Item #${detail.itemNumber} 設為 in-progress。`

  const bodyParts: string[] = []

  if (input.mode === 'free_text') {
    if (!sanitizedCustomText) {
      return { ok: false, code: 'invalid_input', error: 'Free-text reply cannot be blank' }
    }
    bodyParts.push(`回覆內容：\n${quoteCustomTextLines(sanitizedCustomText)}`)
  } else {
    if (detail.mode !== 'structured' || detail.questions.length === 0) {
      return { ok: false, code: 'invalid_input', error: 'Item does not have structured questions' }
    }

    const rawAnswers = input.answers ?? []
    if (!Array.isArray(rawAnswers)) {
      return { ok: false, code: 'invalid_input', error: 'answers must be an array' }
    }

    const answerByQuestionIndex = new Map<number, number[]>()
    for (const rawAns of rawAnswers) {
      if (!rawAns || typeof rawAns !== 'object') {
        return { ok: false, code: 'invalid_input', error: 'Invalid answer entry' }
      }
      const ans = rawAns as FleetReplyAnswerInput
      if (
        typeof ans.questionIndex !== 'number' ||
        !Number.isInteger(ans.questionIndex) ||
        ans.questionIndex < 0 ||
        ans.questionIndex >= detail.questions.length
      ) {
        return { ok: false, code: 'invalid_input', error: 'questionIndex out of bounds' }
      }
      if (answerByQuestionIndex.has(ans.questionIndex)) {
        return { ok: false, code: 'invalid_input', error: 'Duplicate questionIndex in answers' }
      }
      if (!Array.isArray(ans.optionIndices)) {
        return { ok: false, code: 'invalid_input', error: 'optionIndices must be an array' }
      }

      const q = detail.questions[ans.questionIndex]
      if (!q.multi && ans.optionIndices.length > 1) {
        return {
          ok: false,
          code: 'invalid_input',
          error: 'Single-select question cannot accept multiple optionIndices'
        }
      }

      const seenOpts = new Set<number>()
      const validatedOpts: number[] = []
      for (const optIdx of ans.optionIndices) {
        if (
          typeof optIdx !== 'number' ||
          !Number.isInteger(optIdx) ||
          optIdx < 0 ||
          optIdx >= q.options.length
        ) {
          return { ok: false, code: 'invalid_input', error: 'optionIndex out of bounds' }
        }
        if (seenOpts.has(optIdx)) {
          return { ok: false, code: 'invalid_input', error: 'Duplicate optionIndex' }
        }
        seenOpts.add(optIdx)
        validatedOpts.push(optIdx)
      }
      answerByQuestionIndex.set(ans.questionIndex, validatedOpts)
    }

    const isSingleNonMultiQuestion =
      detail.questions.length === 1 && detail.questions[0].multi === false
    const q0Selection = answerByQuestionIndex.get(0) ?? []

    if (isSingleNonMultiQuestion && q0Selection.length === 0) {
      // Allowed override: single-select Q0 answered purely via customText
      if (!sanitizedCustomText) {
        return {
          ok: false,
          code: 'invalid_input',
          error: 'Must select an option or provide customText'
        }
      }
      const safePrompt = sanitizeSingleLineText(
        detail.questions[0].prompt,
        MAX_ITEM_DETAIL_PROMPT_CODE_POINTS
      )
      bodyParts.push(`Q1. ${safePrompt}\n改以自訂回覆：\n${quoteCustomTextLines(sanitizedCustomText)}`)
    } else {
      // Every question must have at least one selected option
      for (let qIdx = 0; qIdx < detail.questions.length; qIdx += 1) {
        const selected = answerByQuestionIndex.get(qIdx)
        if (!selected || selected.length === 0) {
          return {
            ok: false,
            code: 'invalid_input',
            error: `Missing selection for question ${qIdx + 1}`
          }
        }
      }

      for (let qIdx = 0; qIdx < detail.questions.length; qIdx += 1) {
        const q = detail.questions[qIdx]
        const selected = answerByQuestionIndex.get(qIdx)!
        const safePrompt = sanitizeSingleLineText(q.prompt, MAX_ITEM_DETAIL_PROMPT_CODE_POINTS)
        const labels = selected.map((optIdx) =>
          sanitizeSingleLineText(q.options[optIdx].label, MAX_ITEM_DETAIL_LABEL_CODE_POINTS)
        )
        bodyParts.push(`Q${qIdx + 1}. ${safePrompt}\n選擇：${labels.join(' / ')}`)
      }

      if (sanitizedCustomText) {
        bodyParts.push(`補充說明：\n${quoteCustomTextLines(sanitizedCustomText)}`)
      }
    }
  }

  let body = bodyParts.join('\n\n')
  const wrapperLen = header.length + footer.length + 4 // two "\n\n" separators
  const maxBodyLen = Math.max(0, MAX_REPLY_TEXT_LEN - wrapperLen)
  if (body.length > maxBodyLen || countCodePoints(body) > maxBodyLen) {
    body = truncateUtf16Safe(body, maxBodyLen)
  }

  const finalText = body ? `${header}\n\n${body}\n\n${footer}` : `${header}\n\n${footer}`
  return { ok: true, text: finalText }
}
