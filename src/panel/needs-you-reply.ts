import type {
  FleetBotNode,
  FleetItemDetailResponse,
  FleetItemDetailSuccess,
  FleetNeedsYouItem,
  FleetReplyAnswerInput,
  FleetReplyNeedsYouInput,
  FleetReplyNeedsYouResponse
} from '../protocol.ts'
import type { UiMessages } from './i18n.ts'
import { createCheckSvg, svgEl } from './svg-icons.ts'

export type NeedsYouReplyPhase =
  | 'collapsed'
  | 'loading'
  | 'ready'
  | 'submitting'
  | 'dispatched_waiting'
  | 'stale_conflict'
  | 'send_error'
  | 'load_error'

export type NeedsYouReplySurface = 'deck' | 'kanban' | 'office' | 'gantry' | 'drawer' | 'state' | 'flow'

export type NeedsYouReplyBannerKind = 'stale' | 'unmounted' | 'uncertain' | 'error'

export interface NeedsYouReplyItemRef {
  botId: string
  itemNumber: number
  itemUid: string
  title: string
  question: string | null
  chatId: string | null
}

export interface NeedsYouReplyDraft {
  selections: Map<number, number[]>
  customOverride: boolean
  noteOpen: boolean
  customText: string
  attachmentViewed: boolean
  attachmentConfirming: boolean
}

export interface NeedsYouReplyEntry {
  key: string
  botId: string
  itemNumber: number
  itemUid: string
  title: string
  snapshotQuestion: string
  chatId: string | null
  phase: NeedsYouReplyPhase
  detail: FleetItemDetailSuccess | null
  version: number | null
  askEventId: string | null
  detailStale: boolean
  draft: NeedsYouReplyDraft
  banner: NeedsYouReplyBannerKind | null
  errorMessage: string
  dispatchedAt: number | null
  dispatchedAskEventId: string | null
  dispatchedSummary: string
  dispatchedTimedOut: boolean
}

export interface NeedsYouReplyStoreCallbacks {
  fetchItemDetail: (input: {
    botId: string
    itemNumber: number
    forceRefresh?: boolean
  }) => Promise<FleetItemDetailResponse>
  replyNeedsYou: (input: FleetReplyNeedsYouInput) => Promise<FleetReplyNeedsYouResponse>
  onFocusNeedsYou: (
    botId: string,
    itemUid?: string,
    chatId?: string | null
  ) => unknown | Promise<unknown>
  now?: () => number
}

export interface NeedsYouReplyAttribution {
  botName: string
  initials: string
  avatarColor: string
  roomColor?: string
}

export interface NeedsYouReplyPanelOptions {
  surface: NeedsYouReplySurface
  showNativeJumpInFooter?: boolean
  showHeader?: boolean
  hideReceiptNativeJump?: boolean
  attribution?: NeedsYouReplyAttribution
  onClose?: () => void
  onFocusNative?: () => void
}

const DISPATCHED_TIMEOUT_MS = 45_000
const MAX_CUSTOM_TEXT_LEN = 500
const ABS_PATH_STRIP_RE =
  /(?:\/(?:Users|home|tmp|var|private|opt|etc|Volumes)\/[^\s"'<>)\]]+|[A-Za-z]:\\[^\s"'<>)\]]+)/g

export function makeNeedsYouKey(botId: string, itemNumber: number): string {
  return `${botId}:${itemNumber}`
}

function createEmptyDraft(): NeedsYouReplyDraft {
  return {
    selections: new Map<number, number[]>(),
    customOverride: false,
    noteOpen: false,
    customText: '',
    attachmentViewed: false,
    attachmentConfirming: false
  }
}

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

function sanitizeSafeBasename(raw: string): string {
  const normalized = raw.replace(/\\/g, '/').replace(/\/+$/g, '').trim()
  const idx = normalized.lastIndexOf('/')
  const base = (idx >= 0 ? normalized.slice(idx + 1) : normalized).trim()
  if (!base || base === '.' || base === '..') return ''
  return base.replace(ABS_PATH_STRIP_RE, '').trim()
}

function sanitizeDisplayText(raw: string): string {
  return raw.replace(ABS_PATH_STRIP_RE, '').replace(/\s+/g, ' ').trim()
}

function getAttachmentCount(detail: FleetItemDetailSuccess | null): number {
  if (!detail) return 0
  return (
    Math.max(0, detail.attachments.imageCount) +
    Math.max(0, detail.attachments.fileCount) +
    Math.max(0, detail.attachments.htmlRefCount)
  )
}

export function createPaperPlaneSvg(className: string): SVGSVGElement {
  const svg = svgEl('svg')
  svg.setAttribute('class', className)
  svg.setAttribute('viewBox', '0 0 24 24')
  svg.setAttribute('fill', 'none')
  svg.setAttribute('stroke', 'currentColor')
  svg.setAttribute('stroke-width', '2')
  svg.setAttribute('stroke-linecap', 'round')
  svg.setAttribute('stroke-linejoin', 'round')
  svg.setAttribute('aria-hidden', 'true')

  const body = svgEl('path')
  body.setAttribute('d', 'M21 3L10 14')
  const wing = svgEl('path')
  wing.setAttribute('d', 'M21 3l-6.5 18-3.5-7-7-3.5L21 3z')
  svg.appendChild(body)
  svg.appendChild(wing)
  return svg
}

function createAttachmentSvg(className: string): SVGSVGElement {
  const svg = svgEl('svg')
  svg.setAttribute('class', className)
  svg.setAttribute('viewBox', '0 0 24 24')
  svg.setAttribute('fill', 'none')
  svg.setAttribute('stroke', 'currentColor')
  svg.setAttribute('stroke-width', '2')
  svg.setAttribute('stroke-linecap', 'round')
  svg.setAttribute('stroke-linejoin', 'round')
  svg.setAttribute('aria-hidden', 'true')

  const clip = svgEl('path')
  clip.setAttribute(
    'd',
    'M21.44 11.05l-8.49 8.49a5.5 5.5 0 0 1-7.78-7.78l8.49-8.49a3.5 3.5 0 0 1 4.95 4.95l-8.5 8.49a1.5 1.5 0 0 1-2.12-2.12l7.78-7.78'
  )
  svg.appendChild(clip)
  return svg
}

function isSingleNonMultiQuestion(detail: FleetItemDetailSuccess | null): boolean {
  return Boolean(
    detail &&
      detail.mode === 'structured' &&
      detail.questions.length === 1 &&
      detail.questions[0].multi === false
  )
}

function countAnsweredQuestions(
  detail: FleetItemDetailSuccess,
  draft: NeedsYouReplyDraft
): number {
  if (detail.mode !== 'structured') return 0
  if (isSingleNonMultiQuestion(detail) && draft.customOverride) {
    return draft.customText.trim().length > 0 ? 1 : 0
  }
  let count = 0
  for (let i = 0; i < detail.questions.length; i += 1) {
    const sel = draft.selections.get(i)
    if (sel && sel.length > 0) count += 1
  }
  return count
}

function canSubmitEntry(entry: NeedsYouReplyEntry): boolean {
  if (!entry.detail) return false
  if (entry.phase === 'submitting' || entry.phase === 'dispatched_waiting' || entry.phase === 'loading') {
    return false
  }
  if (entry.detail.mode === 'free_text') {
    return entry.draft.customText.trim().length > 0
  }
  if (entry.detail.mode !== 'structured' || entry.detail.questions.length === 0) {
    return false
  }
  if (isSingleNonMultiQuestion(entry.detail) && entry.draft.customOverride) {
    return entry.draft.customText.trim().length > 0
  }
  return countAnsweredQuestions(entry.detail, entry.draft) === entry.detail.questions.length
}

function buildDispatchedSummary(
  detail: FleetItemDetailSuccess,
  draft: NeedsYouReplyDraft
): string {
  if (detail.mode === 'free_text') {
    return sanitizeDisplayText(draft.customText).slice(0, 64)
  }
  if (isSingleNonMultiQuestion(detail) && draft.customOverride) {
    return sanitizeDisplayText(draft.customText).slice(0, 64)
  }
  const parts: string[] = []
  for (let qIdx = 0; qIdx < detail.questions.length; qIdx += 1) {
    const q = detail.questions[qIdx]
    const sel = draft.selections.get(qIdx) ?? []
    for (const optIdx of sel) {
      const opt = q.options[optIdx]
      if (opt?.label) parts.push(sanitizeDisplayText(opt.label))
    }
  }
  return parts.join(' / ').slice(0, 80)
}

export class NeedsYouReplyStore {
  private readonly cb: NeedsYouReplyStoreCallbacks
  private readonly entries = new Map<string, NeedsYouReplyEntry>()
  private readonly openKeyBySurface = new Map<NeedsYouReplySurface, string | null>()
  private readonly flowOpenKeys = new Set<string>()
  private readonly listeners = new Set<() => void>()
  private readonly loadSeqByKey = new Map<string, number>()
  private readonly inFlightLoadKeys = new Set<string>()
  private readonly timeoutTimers = new Map<string, ReturnType<typeof setTimeout>>()
  private readonly panelCache = new Map<string, NeedsYouReplyPanel>()
  private disposed = false

  constructor(callbacks: NeedsYouReplyStoreCallbacks) {
    this.cb = callbacks
  }

  private nowMs(): number {
    return this.cb.now ? this.cb.now() : Date.now()
  }

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener)
    return () => {
      this.listeners.delete(listener)
    }
  }

  private notify(): void {
    if (this.disposed) return
    for (const [cacheKey, panel] of this.panelCache.entries()) {
      const sepIdx = cacheKey.indexOf(':')
      const surface = cacheKey.slice(0, sepIdx) as NeedsYouReplySurface
      const entryKey = cacheKey.slice(sepIdx + 1)
      if (surface === 'flow' || this.openKeyBySurface.get(surface) === entryKey) {
        panel.sync()
      }
    }
    for (const fn of [...this.listeners]) {
      fn()
    }
  }

  getSurfaceRenderSig(surface: NeedsYouReplySurface): string {
    const openSig =
      surface === 'flow'
        ? [...this.flowOpenKeys].sort().join(',')
        : this.openKeyBySurface.get(surface) ?? ''
    const parts: string[] = [openSig]
    for (const entry of this.entries.values()) {
      const hasDraft = this.hasDraft(entry.botId, entry.itemNumber) ? '1' : '0'
      parts.push(
        `${entry.key}:${entry.phase}:${entry.dispatchedTimedOut ? '1' : '0'}:${hasDraft}:${entry.detailStale ? '1' : '0'}`
      )
    }
    return parts.join('|')
  }

  getEntry(botId: string, itemNumber: number): NeedsYouReplyEntry | null {
    return this.entries.get(makeNeedsYouKey(botId, itemNumber)) ?? null
  }

  getEntryByKey(key: string): NeedsYouReplyEntry | null {
    return this.entries.get(key) ?? null
  }

  getOpenKey(surface: NeedsYouReplySurface): string | null {
    return this.openKeyBySurface.get(surface) ?? null
  }

  isOpen(surface: NeedsYouReplySurface, botId: string, itemNumber: number): boolean {
    const key = makeNeedsYouKey(botId, itemNumber)
    if (surface === 'flow') {
      return this.flowOpenKeys.has(key)
    }
    return this.openKeyBySurface.get(surface) === key
  }

  isOpenAnywhere(key: string): boolean {
    if (this.flowOpenKeys.has(key) || this.panelCache.has(`flow:${key}`)) {
      return true
    }
    for (const val of this.openKeyBySurface.values()) {
      if (val === key) return true
    }
    return false
  }

  isDispatched(botId: string, itemNumber: number): boolean {
    const entry = this.entries.get(makeNeedsYouKey(botId, itemNumber))
    return entry?.phase === 'dispatched_waiting'
  }

  hasDraft(botId: string, itemNumber: number): boolean {
    const entry = this.entries.get(makeNeedsYouKey(botId, itemNumber))
    if (!entry || entry.phase === 'dispatched_waiting') return false
    if (entry.draft.customOverride || entry.draft.customText.trim().length > 0) return true
    for (const sel of entry.draft.selections.values()) {
      if (sel.length > 0) return true
    }
    return false
  }

  getFirstOpenableItem(bot: FleetBotNode): FleetNeedsYouItem | null {
    let fallback: FleetNeedsYouItem | null = null
    for (const item of bot.needsYouItems) {
      if (item.number === null) continue
      if (!fallback) fallback = item
      if (!this.isDispatched(bot.id, item.number)) {
        return item
      }
    }
    return fallback
  }

  areAllBotItemsDispatched(bot: FleetBotNode): boolean {
    const numbered = bot.needsYouItems.filter((item) => item.number !== null)
    if (numbered.length === 0) return false
    return numbered.every((item) => this.isDispatched(bot.id, item.number!))
  }

  getOrCreatePanel(
    surface: NeedsYouReplySurface,
    ref: NeedsYouReplyItemRef,
    msg: UiMessages,
    options?: Omit<NeedsYouReplyPanelOptions, 'surface'>
  ): NeedsYouReplyPanel {
    const cacheKey = `${surface}:${makeNeedsYouKey(ref.botId, ref.itemNumber)}`
    let panel = this.panelCache.get(cacheKey)
    if (!panel) {
      panel = new NeedsYouReplyPanel(this, ref, msg, { ...options, surface })
      this.panelCache.set(cacheKey, panel)
    } else {
      panel.updateContext(ref, msg, { ...options, surface })
    }
    return panel
  }

  private ensureEntry(ref: NeedsYouReplyItemRef): NeedsYouReplyEntry {
    const key = makeNeedsYouKey(ref.botId, ref.itemNumber)
    let entry = this.entries.get(key)
    if (!entry) {
      entry = {
        key,
        botId: ref.botId,
        itemNumber: ref.itemNumber,
        itemUid: ref.itemUid,
        title: ref.title,
        snapshotQuestion: (ref.question ?? '').trim(),
        chatId: ref.chatId,
        phase: 'collapsed',
        detail: null,
        version: null,
        askEventId: null,
        detailStale: false,
        draft: createEmptyDraft(),
        banner: null,
        errorMessage: '',
        dispatchedAt: null,
        dispatchedAskEventId: null,
        dispatchedSummary: '',
        dispatchedTimedOut: false
      }
      this.entries.set(key, entry)
    } else {
      entry.itemUid = ref.itemUid
      entry.title = ref.title
      entry.chatId = ref.chatId ?? entry.chatId
      if (ref.question !== null) {
        entry.snapshotQuestion = ref.question.trim()
      }
    }
    return entry
  }

  private clearTimeoutTimer(key: string): void {
    const t = this.timeoutTimers.get(key)
    if (t !== undefined) {
      clearTimeout(t)
      this.timeoutTimers.delete(key)
    }
  }

  private scheduleDispatchedTimeout(entry: NeedsYouReplyEntry): void {
    this.clearTimeoutTimer(entry.key)
    if (entry.phase !== 'dispatched_waiting' || entry.dispatchedAt === null) return
    const elapsed = Math.max(0, this.nowMs() - entry.dispatchedAt)
    if (elapsed >= DISPATCHED_TIMEOUT_MS) {
      entry.dispatchedTimedOut = true
      return
    }
    const remaining = Math.max(1_000, DISPATCHED_TIMEOUT_MS - elapsed)
    const timer = setTimeout(() => {
      this.timeoutTimers.delete(entry.key)
      const current = this.entries.get(entry.key)
      if (!current || current.phase !== 'dispatched_waiting') return
      current.dispatchedTimedOut = true
      this.notify()
    }, remaining)
    this.timeoutTimers.set(entry.key, timer)
  }

  private clearPanelsForKey(key: string): void {
    this.flowOpenKeys.delete(key)
    for (const cacheKey of [...this.panelCache.keys()]) {
      if (cacheKey.endsWith(`:${key}`)) {
        this.panelCache.delete(cacheKey)
      }
    }
  }

  syncWithBots(bots: readonly FleetBotNode[]): void {
    const activeMap = new Map<string, { bot: FleetBotNode; item: FleetNeedsYouItem }>()
    for (const bot of bots) {
      for (const item of bot.needsYouItems) {
        if (item.number === null) continue
        activeMap.set(makeNeedsYouKey(bot.id, item.number), { bot, item })
      }
    }

    let changed = false
    const now = this.nowMs()
    const keysToRefresh: Array<{ botId: string; itemNumber: number }> = []

    // Prune items that left needsYouItems
    for (const key of [...this.entries.keys()]) {
      if (!activeMap.has(key)) {
        this.clearTimeoutTimer(key)
        this.entries.delete(key)
        this.loadSeqByKey.delete(key)
        this.inFlightLoadKeys.delete(key)
        this.clearPanelsForKey(key)
        for (const [surface, openKey] of this.openKeyBySurface.entries()) {
          if (openKey === key) {
            this.openKeyBySurface.set(surface, null)
          }
        }
        changed = true
      }
    }

    // Reconcile remaining active items WITHOUT issuing itemDetail on unchanged 2s polls
    for (const [key, { item }] of activeMap.entries()) {
      const entry = this.entries.get(key)
      if (!entry) continue

      entry.itemUid = item.uid
      entry.title = item.title
      entry.chatId = item.chatId ?? entry.chatId

      const nextQ = (item.question ?? '').trim()
      if (nextQ && entry.snapshotQuestion && nextQ !== entry.snapshotQuestion) {
        entry.snapshotQuestion = nextQ
        entry.detailStale = true
        changed = true
        if (entry.phase === 'dispatched_waiting' || this.isOpenAnywhere(key)) {
          keysToRefresh.push({ botId: entry.botId, itemNumber: entry.itemNumber })
        }
      } else if (nextQ && !entry.snapshotQuestion) {
        entry.snapshotQuestion = nextQ
      }

      if (
        entry.phase === 'dispatched_waiting' &&
        entry.dispatchedAt !== null &&
        !entry.dispatchedTimedOut &&
        now - entry.dispatchedAt >= DISPATCHED_TIMEOUT_MS
      ) {
        entry.dispatchedTimedOut = true
        this.clearTimeoutTimer(key)
        changed = true
      }
    }

    if (changed) {
      this.notify()
    }

    for (const target of keysToRefresh) {
      void this.loadDetail(target.botId, target.itemNumber, { forceRefresh: true })
    }
  }

  toggle(surface: NeedsYouReplySurface, ref: NeedsYouReplyItemRef): void {
    const key = makeNeedsYouKey(ref.botId, ref.itemNumber)
    const currentOpen = this.openKeyBySurface.get(surface) ?? null
    if (currentOpen === key) {
      this.openKeyBySurface.set(surface, null)
      this.notify()
      return
    }
    this.openItem(surface, ref)
  }

  openItem(surface: NeedsYouReplySurface, ref: NeedsYouReplyItemRef): void {
    const entry = this.ensureEntry(ref)
    const key = entry.key
    const prevOpen = this.openKeyBySurface.get(surface) ?? null
    if (prevOpen && prevOpen !== key) {
      const prevEntry = this.entries.get(prevOpen)
      if (prevEntry && prevEntry.phase === 'ready' && !this.isOpenAnywhere(prevOpen)) {
        // Keep draft intact; phase remains ready or collapsed
        prevEntry.draft.attachmentConfirming = false
      }
    }

    this.openKeyBySurface.set(surface, key)
    if (surface === 'flow') {
      this.flowOpenKeys.add(key)
    }

    if (
      !entry.detail ||
      entry.detailStale ||
      entry.phase === 'load_error'
    ) {
      void this.loadDetail(ref.botId, ref.itemNumber, {
        forceRefresh: entry.detailStale
      })
      return
    }

    if (entry.phase === 'collapsed') {
      entry.phase = entry.dispatchedAt !== null ? 'dispatched_waiting' : 'ready'
    }
    this.notify()
  }

  collapseSurface(surface: NeedsYouReplySurface): void {
    if (surface === 'flow') {
      if (this.flowOpenKeys.size === 0 && (this.openKeyBySurface.get('flow') ?? null) === null) {
        return
      }
      this.flowOpenKeys.clear()
      this.openKeyBySurface.set('flow', null)
      this.notify()
      return
    }
    if ((this.openKeyBySurface.get(surface) ?? null) === null) return
    this.openKeyBySurface.set(surface, null)
    this.notify()
  }

  async loadDetail(
    botId: string,
    itemNumber: number,
    opts?: { forceRefresh?: boolean }
  ): Promise<void> {
    const key = makeNeedsYouKey(botId, itemNumber)
    const entry = this.entries.get(key)
    if (!entry) return
    if (this.inFlightLoadKeys.has(key) && !opts?.forceRefresh) return

    const seq = (this.loadSeqByKey.get(key) ?? 0) + 1
    this.loadSeqByKey.set(key, seq)
    this.inFlightLoadKeys.add(key)

    if (!entry.detail || entry.phase === 'load_error') {
      entry.phase = 'loading'
      entry.banner = null
      entry.errorMessage = ''
      this.notify()
    }

    try {
      const reqInput = opts?.forceRefresh
        ? { botId, itemNumber, forceRefresh: true }
        : { botId, itemNumber }
      const res = await this.cb.fetchItemDetail(reqInput)
      if (this.disposed || this.loadSeqByKey.get(key) !== seq) return
      const live = this.entries.get(key)
      if (!live) return
      this.inFlightLoadKeys.delete(key)

      if (!res || !res.ok || !Array.isArray(res.questions) || !res.attachments) {
        live.phase = 'load_error'
        live.banner = 'error'
        live.errorMessage = res && !res.ok ? (res.error ?? '') : ''
        this.notify()
        return
      }

      this.applyItemDetailSuccess(live, res)
      this.notify()
    } catch (err) {
      if (this.disposed || this.loadSeqByKey.get(key) !== seq) return
      this.inFlightLoadKeys.delete(key)
      const live = this.entries.get(key)
      if (!live) return
      live.phase = 'load_error'
      live.banner = 'error'
      live.errorMessage = err instanceof Error ? err.message : String(err)
      this.notify()
    }
  }

  private applyItemDetailSuccess(entry: NeedsYouReplyEntry, detail: FleetItemDetailSuccess): void {
    const prevAskId = entry.askEventId
    const nextAskId = detail.askEventId
    const askRotated = Boolean(prevAskId && nextAskId && prevAskId !== nextAskId)

    if (askRotated) {
      entry.draft = createEmptyDraft()
      entry.dispatchedAt = null
      entry.dispatchedAskEventId = null
      entry.dispatchedSummary = ''
      entry.dispatchedTimedOut = false
      this.clearTimeoutTimer(entry.key)
    }

    entry.detail = detail
    entry.version = detail.version
    entry.askEventId = nextAskId
    entry.detailStale = false
    entry.banner = null
    entry.errorMessage = ''
    if (detail.chatId) {
      entry.chatId = detail.chatId
    }

    if (detail.mode === 'not_needs_you') {
      entry.phase = 'collapsed'
      for (const [surface, openKey] of this.openKeyBySurface.entries()) {
        if (openKey === entry.key) this.openKeyBySurface.set(surface, null)
      }
      return
    }

    const pendingMatches = Boolean(
      detail.pendingReply &&
        (!nextAskId || detail.pendingReply.askEventId === nextAskId)
    )
    if (pendingMatches && detail.pendingReply) {
      if (detail.pendingReply.uncertain === true) {
        entry.phase = 'send_error'
        entry.banner = 'uncertain'
        entry.dispatchedAt = null
        entry.dispatchedAskEventId = null
        entry.dispatchedTimedOut = false
        this.clearTimeoutTimer(entry.key)
        return
      }
      entry.phase = 'dispatched_waiting'
      entry.dispatchedAt = detail.pendingReply.sentAt || this.nowMs()
      entry.dispatchedAskEventId = detail.pendingReply.askEventId
      entry.dispatchedTimedOut = this.nowMs() - entry.dispatchedAt >= DISPATCHED_TIMEOUT_MS
      this.scheduleDispatchedTimeout(entry)
      return
    }

    if (
      !askRotated &&
      entry.dispatchedAt !== null &&
      entry.dispatchedAskEventId === nextAskId &&
      detail.pendingReply === null &&
      prevAskId === nextAskId
    ) {
      entry.phase = 'dispatched_waiting'
      this.scheduleDispatchedTimeout(entry)
      return
    }

    entry.phase = 'ready'
  }

  selectOption(
    botId: string,
    itemNumber: number,
    questionIndex: number,
    optionIndex: number,
    multi: boolean
  ): void {
    const entry = this.entries.get(makeNeedsYouKey(botId, itemNumber))
    if (!entry || entry.phase === 'submitting' || entry.phase === 'dispatched_waiting') return
    entry.draft.attachmentConfirming = false
    if (!multi) {
      entry.draft.customOverride = false
      entry.draft.selections.set(questionIndex, [optionIndex])
    } else {
      const current = new Set(entry.draft.selections.get(questionIndex) ?? [])
      if (current.has(optionIndex)) current.delete(optionIndex)
      else current.add(optionIndex)
      const sorted = [...current].sort((a, b) => a - b)
      if (sorted.length === 0) entry.draft.selections.delete(questionIndex)
      else entry.draft.selections.set(questionIndex, sorted)
    }
    this.notify()
  }

  toggleCustomOverride(botId: string, itemNumber: number): void {
    const entry = this.entries.get(makeNeedsYouKey(botId, itemNumber))
    if (!entry || entry.phase === 'submitting' || entry.phase === 'dispatched_waiting') return
    entry.draft.attachmentConfirming = false
    entry.draft.customOverride = !entry.draft.customOverride
    if (entry.draft.customOverride) {
      entry.draft.selections.delete(0)
    }
    this.notify()
  }

  toggleNoteOpen(botId: string, itemNumber: number): void {
    const entry = this.entries.get(makeNeedsYouKey(botId, itemNumber))
    if (!entry || entry.phase === 'submitting' || entry.phase === 'dispatched_waiting') return
    entry.draft.noteOpen = !entry.draft.noteOpen
    this.notify()
  }

  setCustomText(botId: string, itemNumber: number, text: string): void {
    const entry = this.entries.get(makeNeedsYouKey(botId, itemNumber))
    if (!entry || entry.phase === 'submitting' || entry.phase === 'dispatched_waiting') return
    entry.draft.customText = text.slice(0, MAX_CUSTOM_TEXT_LEN)
    entry.draft.attachmentConfirming = false
    this.notify()
  }

  markAttachmentsViewedAndFocus(botId: string, itemNumber: number): void {
    const entry = this.entries.get(makeNeedsYouKey(botId, itemNumber))
    if (!entry) return
    entry.draft.attachmentViewed = true
    entry.draft.attachmentConfirming = false
    this.notify()
    void this.cb.onFocusNeedsYou(botId, entry.itemUid, entry.detail?.chatId ?? entry.chatId)
  }

  focusNativeChat(botId: string, itemUid: string, chatId: string | null): void {
    void this.cb.onFocusNeedsYou(botId, itemUid, chatId)
  }

  async reloadLatest(botId: string, itemNumber: number): Promise<void> {
    await this.loadDetail(botId, itemNumber, { forceRefresh: true })
  }

  async submit(botId: string, itemNumber: number): Promise<void> {
    const key = makeNeedsYouKey(botId, itemNumber)
    const entry = this.entries.get(key)
    if (!entry || !entry.detail) return
    if (entry.phase === 'submitting' || entry.phase === 'dispatched_waiting') return
    if (!canSubmitEntry(entry)) return

    const detail = entry.detail
    // Attachment / HTML diff two-step confirmation guardrail
    if (
      getAttachmentCount(detail) > 0 &&
      !entry.draft.attachmentViewed &&
      !entry.draft.attachmentConfirming
    ) {
      entry.draft.attachmentConfirming = true
      this.notify()
      return
    }

    entry.phase = 'submitting'
    entry.banner = null
    entry.errorMessage = ''
    entry.draft.attachmentConfirming = false
    this.notify()

    const trimmedCustom = entry.draft.customText.trim()
    let payload: FleetReplyNeedsYouInput

    if (detail.mode === 'free_text') {
      payload = {
        botId,
        itemNumber,
        expectedVersion: detail.version,
        expectedAskEventId: detail.askEventId ?? '',
        mode: 'free_text',
        customText: trimmedCustom
      }
    } else if (isSingleNonMultiQuestion(detail) && entry.draft.customOverride) {
      payload = {
        botId,
        itemNumber,
        expectedVersion: detail.version,
        expectedAskEventId: detail.askEventId ?? '',
        mode: 'structured',
        answers: [],
        customText: trimmedCustom
      }
    } else {
      const answers: FleetReplyAnswerInput[] = []
      for (let qIdx = 0; qIdx < detail.questions.length; qIdx += 1) {
        const optionIndices = [...(entry.draft.selections.get(qIdx) ?? [])].sort((a, b) => a - b)
        answers.push({ questionIndex: qIdx, optionIndices })
      }
      payload = {
        botId,
        itemNumber,
        expectedVersion: detail.version,
        expectedAskEventId: detail.askEventId ?? '',
        mode: 'structured',
        answers,
        ...(trimmedCustom ? { customText: trimmedCustom } : {})
      }
    }

    const summary = buildDispatchedSummary(detail, entry.draft)

    try {
      const res = await this.cb.replyNeedsYou(payload)
      if (this.disposed) return
      const live = this.entries.get(key)
      if (!live) return

      if (res && res.ok) {
        live.phase = 'dispatched_waiting'
        live.dispatchedAt = res.sentAt || this.nowMs()
        live.dispatchedAskEventId = detail.askEventId
        live.dispatchedSummary = summary
        live.dispatchedTimedOut = false
        live.banner = null
        live.errorMessage = ''
        this.scheduleDispatchedTimeout(live)
        this.notify()
        return
      }

      const code = res?.code ?? 'cli_error'
      if (code === 'already_sent') {
        live.phase = 'dispatched_waiting'
        live.dispatchedAt = live.dispatchedAt ?? this.nowMs()
        live.dispatchedAskEventId = detail.askEventId
        live.dispatchedSummary = summary
        live.banner = null
        this.scheduleDispatchedTimeout(live)
        this.notify()
        return
      }

      if (code === 'stale_version' || code === 'stale_ask') {
        live.phase = 'stale_conflict'
        live.banner = 'stale'
        live.errorMessage = res?.error ?? ''
        // 100% preserve user draft, 0 auto-retries
        this.notify()
        return
      }

      if (code === 'chat_unmounted') {
        live.phase = 'send_error'
        live.banner = 'unmounted'
        live.errorMessage = res?.error ?? ''
        this.notify()
        return
      }

      if (code === 'send_uncertain') {
        live.phase = 'send_error'
        live.banner = 'uncertain'
        live.errorMessage = res?.error ?? ''
        this.notify()
        return
      }

      live.phase = 'send_error'
      live.banner = 'error'
      live.errorMessage = res?.error ?? ''
      this.notify()
    } catch (err) {
      if (this.disposed) return
      const live = this.entries.get(key)
      if (!live) return
      live.phase = 'send_error'
      live.banner = 'error'
      live.errorMessage = err instanceof Error ? err.message : String(err)
      this.notify()
    }
  }

  dispose(): void {
    this.disposed = true
    for (const timer of this.timeoutTimers.values()) {
      clearTimeout(timer)
    }
    this.timeoutTimers.clear()
    this.listeners.clear()
    this.flowOpenKeys.clear()
    this.panelCache.clear()
  }
}

export function createNeedsYouReceiptElement(params: {
  entry: NeedsYouReplyEntry
  msg: UiMessages
  compact?: boolean
  hideNativeJump?: boolean
  prefixNumber?: boolean
  onFocusNative: () => void
  onToggleRefresh?: () => void
  onClose?: () => void
}): HTMLElement {
  const {
    entry,
    msg,
    compact = false,
    hideNativeJump = false,
    prefixNumber = false,
    onFocusNative,
    onToggleRefresh,
    onClose
  } = params
  const receipt = el(
    'div',
    `bf-ny-receipt is-dispatched${compact ? ' is-compact' : ''}${entry.dispatchedTimedOut ? ' is-timed-out' : ''}`
  )
  receipt.setAttribute('data-ny-receipt', String(entry.itemNumber))
  receipt.setAttribute('data-ny-phase', 'dispatched_waiting')
  receipt.setAttribute('role', 'status')

  const mainRow = el('div', 'bf-ny-receipt-row')
  const lead = el('div', 'bf-ny-receipt-lead')
  lead.appendChild(createPaperPlaneSvg('bf-ny-receipt-svg'))

  const textWrap = el('div', 'bf-ny-receipt-text')
  if (prefixNumber) {
    textWrap.appendChild(
      el('span', 'bf-ny-receipt-num bf-tabular-nums', `#${entry.itemNumber}`)
    )
  }
  const statusLine = el('span', 'bf-ny-receipt-status', msg.nyReplyDispatched)
  textWrap.appendChild(statusLine)
  if (entry.dispatchedSummary) {
    const summaryEl = el('span', 'bf-ny-receipt-summary', entry.dispatchedSummary)
    summaryEl.title = entry.dispatchedSummary
    textWrap.appendChild(summaryEl)
  }
  lead.appendChild(textWrap)
  mainRow.appendChild(lead)

  const actions = el('div', 'bf-ny-receipt-actions')
  if (onToggleRefresh && entry.detailStale) {
    const refreshBtn = el('button', 'bf-ny-receipt-btn', msg.nyReplyReloadLatest)
    refreshBtn.type = 'button'
    refreshBtn.setAttribute('data-ny-toggle', String(entry.itemNumber))
    refreshBtn.addEventListener('click', (e) => {
      e.stopPropagation()
      onToggleRefresh()
    })
    actions.appendChild(refreshBtn)
  }

  if (!hideNativeJump) {
    const jumpBtn = el('button', 'bf-ny-native-jump', '↗')
    jumpBtn.type = 'button'
    jumpBtn.setAttribute('data-ny-native-jump', '1')
    jumpBtn.title = msg.nyReplyOpenNativeChat
    jumpBtn.setAttribute('aria-label', msg.nyReplyOpenNativeChat)
    jumpBtn.addEventListener('click', (e) => {
      e.stopPropagation()
      onFocusNative()
    })
    actions.appendChild(jumpBtn)
  }

  if (onClose) {
    const closeBtn = el('button', 'bf-ny-close-btn', '×')
    closeBtn.type = 'button'
    closeBtn.title = msg.nyReplyCollapseTooltip
    closeBtn.setAttribute('aria-label', msg.nyReplyCollapseTooltip)
    closeBtn.addEventListener('click', (e) => {
      e.stopPropagation()
      onClose()
    })
    actions.appendChild(closeBtn)
  }

  if (actions.children.length > 0) {
    mainRow.appendChild(actions)
  }
  receipt.appendChild(mainRow)

  if (entry.dispatchedTimedOut) {
    const timeoutRow = el('div', 'bf-ny-receipt-timeout')
    timeoutRow.appendChild(el('span', 'bf-ny-receipt-timeout-text', msg.nyReplyDispatchedTimeout))
    receipt.appendChild(timeoutRow)
  }

  return receipt
}

export class NeedsYouReplyPanel {
  readonly el: HTMLElement
  private readonly store: NeedsYouReplyStore
  private ref: NeedsYouReplyItemRef
  private msg: UiMessages
  private options: NeedsYouReplyPanelOptions
  private lastStructureKey = ''
  private textareaEl: HTMLTextAreaElement | null = null
  private submitBtnEl: HTMLButtonElement | null = null
  private confirmHintEl: HTMLElement | null = null
  private counterEl: HTMLElement | null = null

  constructor(
    store: NeedsYouReplyStore,
    ref: NeedsYouReplyItemRef,
    msg: UiMessages,
    options: NeedsYouReplyPanelOptions
  ) {
    this.store = store
    this.ref = ref
    this.msg = msg
    this.options = options

    this.el = el('div', `bf-ny-panel bf-ny-panel--${options.surface}`)
    this.el.setAttribute('data-ny-reply-panel', String(ref.itemNumber))
    this.el.addEventListener('click', (e) => {
      e.stopPropagation()
    })
    this.el.addEventListener('keydown', (ev) => {
      const keyEv = ev as KeyboardEvent
      if (keyEv.key !== 'Enter' || !(keyEv.metaKey || keyEv.ctrlKey)) return
      const entry = this.store.getEntry(this.ref.botId, this.ref.itemNumber)
      if (!entry || !canSubmitEntry(entry)) return
      if (entry.phase === 'submitting' || entry.phase === 'dispatched_waiting') return
      keyEv.preventDefault()
      keyEv.stopPropagation()
      void this.store.submit(this.ref.botId, this.ref.itemNumber)
    })
    this.sync()
  }

  updateContext(
    ref: NeedsYouReplyItemRef,
    msg: UiMessages,
    options?: NeedsYouReplyPanelOptions
  ): void {
    this.ref = ref
    this.msg = msg
    if (options) this.options = options
    this.sync()
  }

  private focusNative(): void {
    if (this.options.onFocusNative) {
      this.options.onFocusNative()
      return
    }
    const entry = this.store.getEntry(this.ref.botId, this.ref.itemNumber)
    this.store.focusNativeChat(
      this.ref.botId,
      entry?.itemUid ?? this.ref.itemUid,
      entry?.detail?.chatId ?? entry?.chatId ?? this.ref.chatId
    )
  }

  private computeStructureKey(entry: NeedsYouReplyEntry | null): string {
    if (!entry) return 'none'
    const d = entry.detail
    const phaseGroup =
      entry.phase === 'loading' ||
      entry.phase === 'load_error' ||
      entry.phase === 'dispatched_waiting'
        ? entry.phase
        : 'form'
    const showTextField =
      d?.mode === 'free_text' ||
      (isSingleNonMultiQuestion(d) && entry.draft.customOverride) ||
      entry.draft.noteOpen ||
      (!entry.draft.customOverride && entry.draft.customText.length > 0)
    return [
      this.options.surface,
      this.msg.nyReplySubmit,
      this.options.showHeader ? 'hdr1' : 'hdr0',
      this.options.showNativeJumpInFooter ? 'nj1' : 'nj0',
      this.options.hideReceiptNativeJump ? 'hrj1' : 'hrj0',
      this.options.attribution?.botName ?? '',
      phaseGroup,
      entry.banner ?? '',
      d ? `${d.mode}:${d.version}:${d.askEventId ?? ''}:${d.questions.length}:${getAttachmentCount(d)}` : 'nodetail',
      entry.draft.customOverride ? 'co1' : 'co0',
      showTextField ? 'tf1' : 'tf0',
      entry.draft.attachmentViewed ? 'av1' : 'av0',
      entry.draft.attachmentConfirming ? 'ac1' : 'ac0',
      entry.dispatchedTimedOut ? 'to1' : 'to0',
      entry.dispatchedSummary
    ].join('|')
  }

  sync(): void {
    const entry = this.store.getEntry(this.ref.botId, this.ref.itemNumber)
    const phase: NeedsYouReplyPhase = entry?.phase ?? 'loading'
    this.el.setAttribute('data-ny-reply-panel', String(this.ref.itemNumber))
    this.el.setAttribute('data-ny-phase', phase)

    const structKey = this.computeStructureKey(entry)
    if (structKey === this.lastStructureKey) {
      this.syncInteractiveStateInPlace(entry)
      return
    }
    this.lastStructureKey = structKey
    this.rebuild(entry)
  }

  private syncInteractiveStateInPlace(entry: NeedsYouReplyEntry | null): void {
    if (!entry || !entry.detail) return
    const detail = entry.detail
    const locked = entry.phase === 'submitting'

    if (detail.mode === 'structured') {
      for (let qIdx = 0; qIdx < detail.questions.length; qIdx += 1) {
        const q = detail.questions[qIdx]
        const selected = entry.draft.selections.get(qIdx) ?? []
        const badge = this.el.querySelector<HTMLElement>(`[data-ny-q-badge="${qIdx}"]`)
        if (badge) {
          const answered =
            (isSingleNonMultiQuestion(detail) && entry.draft.customOverride
              ? entry.draft.customText.trim().length > 0
              : selected.length > 0)
          badge.classList.toggle('is-done', answered)
          badge.textContent = answered ? `✓${qIdx + 1}` : `Q${qIdx + 1}`
        }

        for (let optIdx = 0; optIdx < q.options.length; optIdx += 1) {
          const optBtn = this.el.querySelector<HTMLButtonElement>(
            `[data-ny-opt-q="${qIdx}"][data-ny-opt-idx="${optIdx}"]`
          )
          if (!optBtn) continue
          const isSel = selected.includes(optIdx)
          optBtn.setAttribute('aria-checked', String(isSel))
          optBtn.classList.toggle('is-selected', isSel)
          optBtn.disabled = locked
        }
      }

      const customToggle = this.el.querySelector<HTMLButtonElement>('[data-ny-custom-toggle="1"]')
      if (customToggle) {
        customToggle.setAttribute('aria-checked', String(entry.draft.customOverride))
        customToggle.classList.toggle('is-selected', entry.draft.customOverride)
        customToggle.disabled = locked
      }
    }

    if (this.textareaEl) {
      if (this.textareaEl.value !== entry.draft.customText) {
        this.textareaEl.value = entry.draft.customText
      }
      this.textareaEl.disabled = locked
    }

    if (this.counterEl) {
      const len = Array.from(entry.draft.customText).length
      this.counterEl.textContent = `${len}/${MAX_CUSTOM_TEXT_LEN}`
    }

    this.syncSubmitButton(entry)
  }

  private syncSubmitButton(entry: NeedsYouReplyEntry): void {
    const btn = this.submitBtnEl
    if (!btn || !entry.detail) return
    const detail = entry.detail
    const isSubmitting = entry.phase === 'submitting'
    const canSubmit = canSubmitEntry(entry)

    btn.disabled = isSubmitting || !canSubmit
    btn.classList.toggle('is-confirm', entry.draft.attachmentConfirming && !isSubmitting)

    if (isSubmitting) {
      btn.textContent = this.msg.nyReplySubmitting
    } else if (entry.draft.attachmentConfirming) {
      btn.textContent = this.msg.nyReplyConfirmSend
    } else if (detail.mode === 'structured' && detail.questions.length > 1) {
      const answered = countAnsweredQuestions(detail, entry.draft)
      btn.textContent =
        answered < detail.questions.length
          ? this.msg.nyReplySubmitProgress(answered, detail.questions.length)
          : this.msg.nyReplySubmit
    } else {
      btn.textContent = this.msg.nyReplySubmit
    }

    if (this.confirmHintEl) {
      this.confirmHintEl.hidden = !entry.draft.attachmentConfirming
    }
  }

  private rebuild(entry: NeedsYouReplyEntry | null): void {
    const prevTextarea = this.textareaEl
    this.submitBtnEl = null
    this.confirmHintEl = null
    this.counterEl = null

    const frag = document.createDocumentFragment()

    // Dispatched waiting state: single-line cyan dashed receipt with ZERO duplicate header/↗
    if (entry && entry.phase === 'dispatched_waiting') {
      const isFloatingSurface =
        this.options.surface === 'gantry' || this.options.surface === 'office'
      frag.appendChild(
        createNeedsYouReceiptElement({
          entry,
          msg: this.msg,
          compact: this.options.surface === 'gantry',
          hideNativeJump: Boolean(this.options.hideReceiptNativeJump),
          prefixNumber: isFloatingSurface,
          onFocusNative: () => this.focusNative(),
          onClose: isFloatingSurface ? this.options.onClose : undefined
        })
      )
      this.textareaEl = null
      this.el.replaceChildren(frag)
      return
    }

    if (this.options.showHeader) {
      const hdr = el('div', 'bf-ny-panel-header')
      const titleCol = el('div', 'bf-ny-panel-title-col')

      if (this.options.attribution) {
        const attr = this.options.attribution
        const attrRow = el('div', 'bf-ny-panel-attr')
        if (attr.roomColor) {
          const roomDot = el('span', 'bf-ny-attr-dot')
          roomDot.style.background = attr.roomColor
          roomDot.setAttribute('aria-hidden', 'true')
          attrRow.appendChild(roomDot)
        }
        const av = el('span', 'bf-ny-attr-av', attr.initials)
        av.style.background = attr.avatarColor
        av.setAttribute('aria-hidden', 'true')
        attrRow.appendChild(av)
        attrRow.appendChild(el('span', 'bf-ny-attr-name', attr.botName))
        attrRow.appendChild(
          el('span', 'bf-ny-panel-num bf-tabular-nums', `#${this.ref.itemNumber}`)
        )
        titleCol.appendChild(attrRow)
      }

      const titleWrap = el('div', 'bf-ny-panel-title-wrap')
      if (!this.options.attribution) {
        titleWrap.appendChild(
          el('span', 'bf-ny-panel-num bf-tabular-nums', `#${this.ref.itemNumber}`)
        )
      }
      const titleText = sanitizeDisplayText(entry?.detail?.title || this.ref.title)
      const titleEl = el('span', 'bf-ny-panel-title', titleText)
      titleEl.title = titleText
      titleWrap.appendChild(titleEl)
      titleCol.appendChild(titleWrap)
      hdr.appendChild(titleCol)

      const hdrActions = el('div', 'bf-ny-panel-header-actions')
      const jumpBtn = el('button', 'bf-ny-native-jump', '↗')
      jumpBtn.type = 'button'
      jumpBtn.setAttribute('data-ny-native-jump', '1')
      jumpBtn.title = this.msg.nyReplyOpenNativeChat
      jumpBtn.setAttribute('aria-label', this.msg.nyReplyOpenNativeChat)
      jumpBtn.addEventListener('click', (e) => {
        e.stopPropagation()
        this.focusNative()
      })
      hdrActions.appendChild(jumpBtn)

      if (this.options.onClose) {
        const closeBtn = el('button', 'bf-ny-close-btn', '×')
        closeBtn.type = 'button'
        closeBtn.title = this.msg.nyReplyCollapseTooltip
        closeBtn.setAttribute('aria-label', this.msg.nyReplyCollapseTooltip)
        closeBtn.addEventListener('click', (e) => {
          e.stopPropagation()
          this.options.onClose?.()
        })
        hdrActions.appendChild(closeBtn)
      }
      hdr.appendChild(hdrActions)
      frag.appendChild(hdr)
    }

    if (!entry || entry.phase === 'loading') {
      const loading = el('div', 'bf-ny-loading')
      loading.setAttribute('role', 'status')
      loading.appendChild(el('span', 'bf-ny-loading-dot'))
      loading.appendChild(el('span', '', this.msg.nyReplyLoading))
      frag.appendChild(loading)
      this.textareaEl = null
      this.el.replaceChildren(frag)
      return
    }

    if (entry.phase === 'load_error' || !entry.detail) {
      frag.appendChild(this.buildBanner('error', true))
      this.textareaEl = null
      this.el.replaceChildren(frag)
      return
    }

    const detail = entry.detail
    const locked = entry.phase === 'submitting'

    // Status banner (stale / unmounted / uncertain / error)
    if (entry.banner) {
      frag.appendChild(this.buildBanner(entry.banner, false))
    }

    // Compact semantic attachment capsule (zero raw filenames, zero local paths)
    const attCount = getAttachmentCount(detail)
    if (attCount > 0) {
      const attBtn = el(
        'button',
        `bf-ny-att-capsule${entry.draft.attachmentViewed ? ' is-viewed' : ''}`
      )
      attBtn.type = 'button'
      attBtn.setAttribute('data-ny-attachment-jump', '1')
      attBtn.appendChild(createAttachmentSvg('bf-ny-att-svg'))
      const labelText = this.msg.nyReplyAttachmentCapsule(attCount)
      attBtn.appendChild(el('span', 'bf-ny-att-label', labelText))
      if (!entry.draft.attachmentViewed) {
        const unreadDot = el('span', 'bf-ny-att-unread-dot')
        unreadDot.setAttribute('aria-hidden', 'true')
        attBtn.appendChild(unreadDot)
      }
      attBtn.title = labelText
      attBtn.addEventListener('click', (e) => {
        e.stopPropagation()
        this.store.markAttachmentsViewedAndFocus(entry.botId, entry.itemNumber)
      })
      frag.appendChild(attBtn)
    }

    // Context preview (only when free_text or distinct brief context exists, sanitized)
    const safeCtx = sanitizeDisplayText(detail.context)
    if (safeCtx && detail.mode === 'free_text') {
      frag.appendChild(el('div', 'bf-ny-context', safeCtx))
    }

    if (detail.mode === 'structured') {
      const singleNonMulti = isSingleNonMultiQuestion(detail)
      const multiQuestion = detail.questions.length > 1

      for (let qIdx = 0; qIdx < detail.questions.length; qIdx += 1) {
        const q = detail.questions[qIdx]
        const qBlock = el('div', 'bf-ny-question-block')

        const selected = entry.draft.selections.get(qIdx) ?? []
        const isAnswered =
          singleNonMulti && entry.draft.customOverride
            ? entry.draft.customText.trim().length > 0
            : selected.length > 0

        const qHeader = el('div', 'bf-ny-question-head')
        if (multiQuestion) {
          const badge = el(
            'span',
            `bf-ny-q-badge bf-tabular-nums${isAnswered ? ' is-done' : ''}`,
            isAnswered ? `✓${qIdx + 1}` : `Q${qIdx + 1}`
          )
          badge.setAttribute('data-ny-q-badge', String(qIdx))
          qHeader.appendChild(badge)
        }
        qHeader.appendChild(el('span', 'bf-ny-q-prompt', sanitizeDisplayText(q.prompt)))
        qBlock.appendChild(qHeader)

        const optsGroup = el('div', 'bf-ny-options')
        optsGroup.setAttribute('role', q.multi ? 'group' : 'radiogroup')
        optsGroup.setAttribute('aria-label', sanitizeDisplayText(q.prompt))

        for (let optIdx = 0; optIdx < q.options.length; optIdx += 1) {
          const opt = q.options[optIdx]
          const isSelected = selected.includes(optIdx)
          const optBtn = el(
            'button',
            `bf-ny-opt${q.multi ? ' is-multi' : ' is-single'}${isSelected ? ' is-selected' : ''}`
          )
          optBtn.type = 'button'
          optBtn.setAttribute('role', q.multi ? 'checkbox' : 'radio')
          optBtn.setAttribute('aria-checked', String(isSelected))
          optBtn.setAttribute('data-ny-opt-q', String(qIdx))
          optBtn.setAttribute('data-ny-opt-idx', String(optIdx))
          optBtn.disabled = locked

          const marker = el('span', `bf-ny-opt-marker${q.multi ? ' is-check' : ' is-radio'}`)
          marker.setAttribute('aria-hidden', 'true')
          if (q.multi) {
            marker.appendChild(createCheckSvg('bf-ny-opt-check-svg', false))
          }
          optBtn.appendChild(marker)

          const optBody = el('span', 'bf-ny-opt-body')
          const labelRow = el('span', 'bf-ny-opt-label-row')
          labelRow.appendChild(el('span', 'bf-ny-opt-label', sanitizeDisplayText(opt.label)))
          if (q.recommended === optIdx) {
            const recBadge = el('span', 'bf-ny-rec-badge', this.msg.nyReplyRecommended)
            recBadge.setAttribute('data-ny-recommended', '1')
            labelRow.appendChild(recBadge)
          }
          optBody.appendChild(labelRow)

          if (opt.detail && opt.detail.trim()) {
            optBody.appendChild(el('span', 'bf-ny-opt-detail', sanitizeDisplayText(opt.detail)))
          }
          optBtn.appendChild(optBody)

          optBtn.addEventListener('click', (e) => {
            e.stopPropagation()
            this.store.selectOption(entry.botId, entry.itemNumber, qIdx, optIdx, q.multi)
          })
          optsGroup.appendChild(optBtn)
        }

        // Single-select single-question custom answer override option
        if (singleNonMulti) {
          const customBtn = el(
            'button',
            `bf-ny-opt is-single bf-ny-opt--custom${entry.draft.customOverride ? ' is-selected' : ''}`
          )
          customBtn.type = 'button'
          customBtn.setAttribute('role', 'radio')
          customBtn.setAttribute('aria-checked', String(entry.draft.customOverride))
          customBtn.setAttribute('data-ny-custom-toggle', '1')
          customBtn.disabled = locked

          const marker = el('span', 'bf-ny-opt-marker is-radio')
          marker.setAttribute('aria-hidden', 'true')
          customBtn.appendChild(marker)

          const bodySpan = el('span', 'bf-ny-opt-body')
          bodySpan.appendChild(
            el('span', 'bf-ny-opt-label', `✎ ${this.msg.nyReplyCustomOption}`)
          )
          customBtn.appendChild(bodySpan)

          customBtn.addEventListener('click', (e) => {
            e.stopPropagation()
            this.store.toggleCustomOverride(entry.botId, entry.itemNumber)
          })
          optsGroup.appendChild(customBtn)
        }

        qBlock.appendChild(optsGroup)
        frag.appendChild(qBlock)
      }

      // Textarea: shown for custom override OR optional note (auto-expanded when draft text exists)
      const showCustomArea = singleNonMulti && entry.draft.customOverride
      const showNoteArea =
        !showCustomArea && (entry.draft.noteOpen || entry.draft.customText.length > 0)
      if (showCustomArea || showNoteArea) {
        frag.appendChild(
          this.buildTextareaBlock(
            entry,
            showCustomArea ? this.msg.nyReplyCustomPlaceholder : this.msg.nyReplyNotePlaceholder,
            locked,
            prevTextarea
          )
        )
      } else {
        this.textareaEl = null
      }
    } else {
      // free_text mode: direct textarea
      frag.appendChild(
        this.buildTextareaBlock(entry, this.msg.nyReplyFreeTextPlaceholder, locked, prevTextarea)
      )
    }

    // Two-step attachment confirmation hint (only shown when triggered)
    const confirmHint = el('div', 'bf-ny-confirm-hint', this.msg.nyReplyConfirmAttachmentsHint)
    confirmHint.setAttribute('role', 'status')
    confirmHint.hidden = !entry.draft.attachmentConfirming
    this.confirmHintEl = confirmHint
    frag.appendChild(confirmHint)

    // Footer actions
    const footer = el('div', 'bf-ny-footer')
    const leftActions = el('div', 'bf-ny-footer-left')

    if (detail.mode === 'structured' && !(isSingleNonMultiQuestion(detail) && entry.draft.customOverride)) {
      const noteBtn = el(
        'button',
        `bf-ny-note-btn${entry.draft.noteOpen || entry.draft.customText.length > 0 ? ' is-active' : ''}`,
        `＋ ${this.msg.nyReplyNoteToggle}`
      )
      noteBtn.type = 'button'
      noteBtn.setAttribute('data-ny-note-toggle', '1')
      noteBtn.disabled = locked
      noteBtn.addEventListener('click', (e) => {
        e.stopPropagation()
        this.store.toggleNoteOpen(entry.botId, entry.itemNumber)
      })
      leftActions.appendChild(noteBtn)
    } else if (detail.mode === 'free_text') {
      leftActions.appendChild(el('span', 'bf-ny-shortcut-hint', this.msg.nyReplyShortcutHint))
    }

    if (this.options.showNativeJumpInFooter) {
      const jumpBtn = el('button', 'bf-ny-native-jump', '↗')
      jumpBtn.type = 'button'
      jumpBtn.setAttribute('data-ny-native-jump', '1')
      jumpBtn.title = this.msg.nyReplyOpenNativeChat
      jumpBtn.setAttribute('aria-label', this.msg.nyReplyOpenNativeChat)
      jumpBtn.addEventListener('click', (e) => {
        e.stopPropagation()
        this.focusNative()
      })
      leftActions.appendChild(jumpBtn)
    }

    footer.appendChild(leftActions)

    const submitBtn = el('button', 'bf-ny-submit-btn bf-tabular-nums')
    submitBtn.type = 'button'
    submitBtn.setAttribute('data-ny-submit', '1')
    submitBtn.addEventListener('click', (e) => {
      e.stopPropagation()
      void this.store.submit(entry.botId, entry.itemNumber)
    })
    this.submitBtnEl = submitBtn
    this.syncSubmitButton(entry)
    footer.appendChild(submitBtn)

    frag.appendChild(footer)
    this.el.replaceChildren(frag)
  }

  private buildTextareaBlock(
    entry: NeedsYouReplyEntry,
    placeholder: string,
    locked: boolean,
    prevTextarea: HTMLTextAreaElement | null
  ): HTMLElement {
    const wrap = el('div', 'bf-ny-textarea-wrap')
    let ta: HTMLTextAreaElement
    if (prevTextarea) {
      ta = prevTextarea
    } else {
      ta = document.createElement('textarea')
      ta.className = 'bf-ny-textarea'
      ta.rows = 3
      ta.maxLength = MAX_CUSTOM_TEXT_LEN
      ta.addEventListener('input', () => {
        this.store.setCustomText(this.ref.botId, this.ref.itemNumber, ta.value)
      })
    }
    ta.placeholder = placeholder
    ta.disabled = locked
    if (ta.value !== entry.draft.customText) {
      ta.value = entry.draft.customText
    }
    this.textareaEl = ta
    wrap.appendChild(ta)

    const meta = el('div', 'bf-ny-textarea-meta')
    const counter = el(
      'span',
      'bf-ny-char-count bf-tabular-nums',
      `${Array.from(entry.draft.customText).length}/${MAX_CUSTOM_TEXT_LEN}`
    )
    this.counterEl = counter
    meta.appendChild(counter)
    wrap.appendChild(meta)
    return wrap
  }

  private buildBanner(kind: NeedsYouReplyBannerKind, isLoadError: boolean): HTMLElement {
    const toneClass = kind === 'stale' || kind === 'uncertain' ? 'is-warn' : 'is-error'
    const banner = el('div', `bf-ny-banner ${toneClass}`)
    banner.setAttribute('data-ny-banner', kind)
    banner.setAttribute('role', 'alert')

    const text =
      kind === 'stale'
        ? this.msg.nyReplyStaleBanner
        : kind === 'unmounted'
          ? this.msg.nyReplyUnmountedBanner
          : kind === 'uncertain'
            ? this.msg.nyReplyUncertainBanner
            : isLoadError
              ? this.msg.nyReplyLoadErrorBanner
              : this.msg.nyReplySendErrorBanner

    banner.appendChild(el('span', 'bf-ny-banner-text', text))

    const actions = el('div', 'bf-ny-banner-actions')
    if (kind === 'stale' || isLoadError) {
      const reloadBtn = el(
        'button',
        'bf-ny-banner-btn',
        kind === 'stale' ? this.msg.nyReplyReloadLatest : this.msg.nyReplyRetryLoad
      )
      reloadBtn.type = 'button'
      reloadBtn.addEventListener('click', (e) => {
        e.stopPropagation()
        void this.store.reloadLatest(this.ref.botId, this.ref.itemNumber)
      })
      actions.appendChild(reloadBtn)
    }

    const jumpBtn = el('button', 'bf-ny-banner-btn bf-ny-banner-jump', this.msg.nyReplyOpenNativeChat)
    jumpBtn.type = 'button'
    jumpBtn.setAttribute('data-ny-native-jump', '1')
    jumpBtn.addEventListener('click', (e) => {
      e.stopPropagation()
      this.focusNative()
    })
    actions.appendChild(jumpBtn)

    banner.appendChild(actions)
    return banner
  }
}
