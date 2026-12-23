import {
  type BotChatState,
  type BotState,
  type FleetBotChatItem,
  type FleetBotChatsResponse,
  type FleetBotDetail,
  type FleetBotNode,
  type FleetGroup,
  type FleetPeerEdge,
  type FleetWaitingDetailItem,
  type FocusResult
} from '../protocol.ts'
import {
  BOT_CHAT_EXPAND_STEP,
  BOT_CHAT_INITIAL_LIMIT,
  selectVisibleBotChats
} from '../bot-chats.ts'
import { shortenPeerBotName } from '../collab.ts'
import {
  type LocaleCode,
  type UiMessages,
  getLocalizedGroupName
} from './i18n.ts'
import type { Rect } from './layout.ts'
import {
  type SquadColorSlot,
  type SquadGraph,
  SQUAD_CVD_SHAPES,
  SQUAD_CVD_TAGS
} from './squad-stage.ts'
import {
  createBellSvg,
  createCheckSvg,
  createErrorSvg,
  createFlipBackSvg,
  createGearSvg,
  createHourglassSvg,
  createPlannedSvg
} from './svg-icons.ts'

export const DETAIL_SKELETON_DELAY_MS = 180
export const DETAIL_SKELETON_MIN_HOLD_MS = 220
export const FLIP_OPEN_DURATION_MS = 280
export const FLIP_CLOSE_DURATION_MS = 240
export const REDUCED_OPEN_DURATION_MS = 150
export const REDUCED_CLOSE_DURATION_MS = 120
export const WORKING_INITIAL_LIMIT = 3
export const PLANNED_NORMAL_LIMIT = 2
export const PLANNED_PROMOTED_LIMIT = 4

export function hasActiveTextSelection(
  win: { getSelection?: () => { toString(): string } | null } | undefined =
    typeof window !== 'undefined' ? window : undefined
): boolean {
  try {
    const text = win?.getSelection?.()?.toString() ?? ''
    return text.trim().length > 0
  } catch {
    return false
  }
}

export type DetailStatTone = 'blue' | 'waiting' | 'planned' | 'amber'

export interface DetailStatCell {
  key: 'working' | 'waiting' | 'planned' | 'needs_you'
  label: string
  count: number
  tone: DetailStatTone
  highlighted: boolean
}

export interface DetailWorkingTask {
  id: string
  title: string
  sublabel: string | null
  kind: 'worker' | 'item'
  workerId?: string
  itemUid?: string
  chatId?: string | null
  state: 'working' | 'waiting' | 'blocked' | 'failed'
}

export type DetailSectionKey =
  | 'needs_you'
  | 'working'
  | 'waiting'
  | 'collab'
  | 'planned'
  | 'recent_completed'

export interface DetailSectionPlan {
  workingTasks: DetailWorkingTask[]
  plannedPromoted: boolean
  plannedInitialLimit: number
  workingInitialLimit: number
  isEmptyStandby: boolean
  isJustFinishedOnly: boolean
  sections: DetailSectionKey[]
}

export interface FlipTransform {
  dx: number
  dy: number
  scale: number
  sx: number
  sy: number
}

export type DetailTabKey = 'tasks' | 'chats'

export interface DetailOverlayState {
  phase: 'closed' | 'opening' | 'open' | 'closing'
  botId: string | null
  activeTab: DetailTabKey
  userPickedTab: boolean
  loadState: 'idle' | 'loading' | 'loaded' | 'error'
  skeletonVisible: boolean
  expandedWorking: boolean
  expandedPlanned: boolean
  chatsLoadState: 'idle' | 'loading' | 'loaded' | 'error'
  chatsSkeletonVisible: boolean
  chatsExpandedLimit: number
  chatsQuery: string
  closedHistoryExpanded: boolean
  closedHistoryLoaded: boolean
  closedHistoryLoading: boolean
  closedHistoryLimit: number
  openingChatId: string | null
}

export function createInitialDetailState(): DetailOverlayState {
  return {
    phase: 'closed',
    botId: null,
    activeTab: 'tasks',
    userPickedTab: false,
    loadState: 'idle',
    skeletonVisible: false,
    expandedWorking: false,
    expandedPlanned: false,
    chatsLoadState: 'idle',
    chatsSkeletonVisible: false,
    chatsExpandedLimit: BOT_CHAT_INITIAL_LIMIT,
    chatsQuery: '',
    closedHistoryExpanded: false,
    closedHistoryLoaded: false,
    closedHistoryLoading: false,
    closedHistoryLimit: BOT_CHAT_INITIAL_LIMIT,
    openingChatId: null
  }
}

export function computeDetailCardRect(viewportW: number, viewportH: number): Rect {
  const safeW = Math.max(240, Math.floor(viewportW))
  const safeH = Math.max(280, Math.floor(viewportH))
  const w = Math.min(Math.max(200, safeW - 28), 304)
  const h = Math.min(Math.max(240, safeH - 28), 468)
  const centeredY = Math.round((safeH - h) / 2)
  return {
    x: Math.round((safeW - w) / 2),
    y: Math.max(14, Math.min(centeredY, 180)),
    w,
    h
  }
}

/**
 * Computes strictly UNIFORM scale FLIP invert transform (sx === sy === scale) so 3D flip
 * takeoff and return NEVER stretch or distort the Bot portrait across mismatched aspect ratios.
 */
export function computeFlipTransform(originRect: Rect | null, targetRect: Rect): FlipTransform {
  if (!originRect || originRect.w <= 0 || originRect.h <= 0 || targetRect.w <= 0 || targetRect.h <= 0) {
    return { dx: 0, dy: 24, scale: 0.72, sx: 0.72, sy: 0.72 }
  }
  const originCx = originRect.x + originRect.w / 2
  const originCy = originRect.y + originRect.h / 2
  const targetCx = targetRect.x + targetRect.w / 2
  const targetCy = targetRect.y + targetRect.h / 2
  const dx = Math.round((originCx - targetCx) * 10) / 10
  const dy = Math.round((originCy - targetCy) * 10) / 10
  const rawScale = Math.min(originRect.w / targetRect.w, originRect.h / targetRect.h)
  const scale = Math.max(0.22, Math.min(1, Math.round(rawScale * 1000) / 1000))
  return { dx, dy, scale, sx: scale, sy: scale }
}

/**
 * Strips raw internal IDs (item_xxx, uid:xxx) so item lists never leak machine IDs.
 */
export function sanitizeDisplayTitle(raw: string | null | undefined, fallback = ''): string {
  if (!raw || typeof raw !== 'string') return fallback
  const cleaned = raw
    .replace(/\b(?:item|uid|task|dispatch)_[a-zA-Z0-9_-]{6,}\b/g, '')
    .replace(/\s+/g, ' ')
    .trim()
  return cleaned || fallback
}

export function formatRelativeTime(
  timestampMs: number | null | undefined,
  nowMs: number,
  msg: UiMessages
): string {
  if (typeof timestampMs !== 'number' || !Number.isFinite(timestampMs) || timestampMs <= 0) {
    return ''
  }
  const diffSec = Math.max(0, Math.floor((nowMs - timestampMs) / 1000))
  if (diffSec < 60) return msg.detailRelJustNow
  const diffMin = Math.floor(diffSec / 60)
  if (diffMin < 60) return msg.detailRelMinutes(diffMin)
  const diffHours = Math.floor(diffMin / 60)
  if (diffHours < 24) return msg.detailRelHours(diffHours)
  const diffDays = Math.floor(diffHours / 24)
  return msg.detailRelDays(diffDays)
}

/**
 * Strips raw git ref prefixes (refs/heads/, refs/remotes/origin/, refs/tags/) for human-readable branch labels.
 */
export function formatBranchLabel(raw: string | null | undefined): string | null {
  if (!raw || typeof raw !== 'string') return null
  const cleaned = raw
    .trim()
    .replace(/^refs\/(?:heads|remotes\/origin|tags)\//, '')
    .trim()
  return cleaned.length > 0 ? cleaned : null
}

export function buildWorkingTasks(
  detail: FleetBotDetail | null,
  bot: FleetBotNode | null
): DetailWorkingTask[] {
  const tasks: DetailWorkingTask[] = []
  const seenTitles = new Set<string>()

  if (bot) {
    for (const wk of bot.workers) {
      if (wk.state === 'done') continue
      const title = sanitizeDisplayTitle(wk.taskTitle || wk.name, wk.name)
      const norm = title.toLowerCase()
      seenTitles.add(norm)
      tasks.push({
        id: `wk-${wk.id}`,
        title,
        sublabel: formatBranchLabel(wk.branch) || wk.repo || null,
        kind: 'worker',
        workerId: wk.id,
        state: wk.state
      })
    }
  }

  if (detail) {
    for (const item of detail.inProgressItems) {
      const title = sanitizeDisplayTitle(item.title)
      if (!title) continue
      const norm = title.toLowerCase()
      if (seenTitles.has(norm)) continue
      seenTitles.add(norm)
      tasks.push({
        id: `ip-${item.uid}`,
        title,
        sublabel: item.prLink?.label ?? null,
        kind: 'item',
        itemUid: item.uid,
        chatId: item.chatId,
        state: 'working'
      })
    }
  }

  return tasks
}

/**
 * Dynamic 3-column Stat Strip:
 * - Col 1: Working (inProgress + active workers)
 * - Col 2: Waiting — OR dynamically switches to Planned when waiting === 0 && planned > 0!
 * - Col 3: Needs you
 */
export function computeDetailStatStrip(
  detail: FleetBotDetail | null,
  bot: FleetBotNode | null,
  msg: UiMessages
): [DetailStatCell, DetailStatCell, DetailStatCell] {
  const workingTasks = buildWorkingTasks(detail, bot)
  const workingCount = Math.max(
    workingTasks.length,
    detail ? detail.inProgressItems.length : (bot?.inProgressCount ?? 0),
    bot?.runningWorkerCount ?? 0
  )

  const outboundPendingCount = (detail?.peerEdges ?? bot?.peerEdges ?? []).filter(
    (e) => e.direction === 'outbound' && e.kind === 'pending'
  ).length
  const waitingCount = detail
    ? Math.max(detail.waitingItems.length, outboundPendingCount)
    : Math.max(bot?.waitingCount ?? 0, outboundPendingCount)
  const plannedCount = detail ? detail.plannedItems.length : (bot?.plannedCount ?? 0)
  const needsYouCount = detail ? detail.needsYouItems.length : (bot?.needsYouCount ?? 0)

  const middleCell: DetailStatCell =
    waitingCount === 0 && plannedCount > 0
      ? {
          key: 'planned',
          label: msg.detailStatPlanned,
          count: plannedCount,
          tone: 'planned',
          highlighted: plannedCount > 0
        }
      : {
          key: 'waiting',
          label: msg.detailStatWaiting,
          count: waitingCount,
          tone: 'waiting',
          highlighted: waitingCount > 0
        }

  return [
    {
      key: 'working',
      label: msg.detailStatWorking,
      count: workingCount,
      tone: 'blue',
      highlighted: workingCount > 0
    },
    middleCell,
    {
      key: 'needs_you',
      label: msg.detailStatNeedsYou,
      count: needsYouCount,
      tone: 'amber',
      highlighted: needsYouCount > 0
    }
  ]
}

/**
 * Computes Body section order & promotion rules:
 * - When highest state is 'planned', Planned Queue auto-promotes to top of Body showing up to 4 items.
 * - Otherwise Planned Queue sits after active sections showing up to 2 items + expand.
 * - When 0 working/waiting/needsYou/planned and state !== 'just_finished', renders quiet Empty Standby.
 */
export function computeDetailSectionPlan(
  detail: FleetBotDetail,
  bot: FleetBotNode | null
): DetailSectionPlan {
  const workingTasks = buildWorkingTasks(detail, bot)
  const outboundPendingEdges = detail.peerEdges.filter(
    (e) => e.direction === 'outbound' && e.kind === 'pending'
  )
  const hasWorking = workingTasks.length > 0
  const hasWaiting = detail.waitingItems.length > 0 || outboundPendingEdges.length > 0
  const hasNeedsYou = detail.needsYouItems.length > 0
  const hasCollab = detail.peerEdges.length > 0
  const hasPlanned = detail.plannedItems.length > 0
  const hasRecentCompleted = (detail.recentCompletions?.length ?? 0) > 0

  const plannedPromoted =
    detail.state === 'planned' && hasPlanned && !hasWorking && !hasWaiting && !hasNeedsYou
  const plannedInitialLimit = plannedPromoted ? PLANNED_PROMOTED_LIMIT : PLANNED_NORMAL_LIMIT

  const noTaskActivity = !hasWorking && !hasWaiting && !hasNeedsYou && !hasPlanned
  const isJustFinishedOnly =
    noTaskActivity && detail.state === 'just_finished' && !hasRecentCompleted
  const isEmptyStandby =
    noTaskActivity && detail.state !== 'just_finished' && !hasRecentCompleted

  const sections: DetailSectionKey[] = []
  if (plannedPromoted) {
    sections.push('planned')
    if (hasCollab) sections.push('collab')
    if (hasRecentCompleted) sections.push('recent_completed')
  } else {
    if (hasNeedsYou) sections.push('needs_you')
    if (hasWorking) sections.push('working')
    if (hasWaiting) sections.push('waiting')
    if (hasCollab) sections.push('collab')
    if (hasPlanned) sections.push('planned')
    if (hasRecentCompleted) sections.push('recent_completed')
  }

  return {
    workingTasks,
    plannedPromoted,
    plannedInitialLimit,
    workingInitialLimit: WORKING_INITIAL_LIMIT,
    isEmptyStandby,
    isJustFinishedOnly,
    sections
  }
}

export function deriveAttributePills(
  bot: FleetBotNode,
  group: FleetGroup | undefined,
  locale: LocaleCode
): string[] {
  const pills: string[] = []
  if (group) {
    const groupName = getLocalizedGroupName(group, locale).trim()
    if (groupName) pills.push(groupName)
  }
  const agentTag = bot.agent?.trim()
  if (agentTag && pills.length < 2) {
    pills.push(agentTag)
  }
  return pills.slice(0, 2)
}

// ============================================================================
// DOM Controller: FLIP 3D Flip-to-Back Modal with Ghost Slot & Focus Trap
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

function getFocusableElements(container: HTMLElement): HTMLElement[] {
  const selectors = [
    'button:not([disabled])',
    'a[href]',
    'input:not([disabled])',
    '[tabindex]:not([tabindex="-1"])'
  ].join(',')
  return Array.from(container.querySelectorAll<HTMLElement>(selectors)).filter(
    (node) => node.offsetParent !== null || node.getClientRects().length > 0
  )
}

export interface CardDetailCallbacks {
  getViewportSize: () => { width: number; height: number }
  getShellRect: () => DOMRect
  getLocaleAndMsg: () => { locale: LocaleCode; msg: UiMessages }
  getBotById: (botId: string) => FleetBotNode | undefined
  getGroupById: (groupId: string) => FleetGroup | undefined
  getSquadGraph: () => SquadGraph
  fetchBotDetail: (botId: string) => Promise<FleetBotDetail>
  fetchBotChats?: (botId: string, includeClosed?: boolean) => Promise<FleetBotChatsResponse>
  populateAvatarSlot: (slot: HTMLElement, bot: FleetBotNode) => void
  onFocusBot: (bot: FleetBotNode) => void
  onFocusBotChat?: (botId: string, chatId: string) => Promise<FocusResult | void>
  onFocusWorker: (botId: string, workerId: string) => void
  onFocusNeedsYou: (botId: string, itemUid?: string, chatId?: string | null) => void
  onFocusPeerCollab: (helperBotId: string, targetChatId?: string | null, topicShort?: string | null) => void
  onFocusCompletion?: (completionId: string) => void
  onOpenExternalPr?: (url: string, completionId?: string) => void
  onOpenSquadView: (leadBotId: string) => void
  findOriginCardElement: (botId: string) => HTMLElement | null
  prefersReducedMotion: () => boolean
  isCvdTheme?: () => boolean
}

export class CardDetailController {
  private readonly host: HTMLElement
  private readonly cb: CardDetailCallbacks
  private state: DetailOverlayState = createInitialDetailState()
  private currentDetail: FleetBotDetail | null = null
  private currentChats: FleetBotChatsResponse | null = null
  private originRect: Rect | null = null
  private returnFocusEl: HTMLElement | null = null
  private ghostEl: HTMLElement | null = null

  private overlayEl: HTMLElement | null = null
  private flightEl: HTMLElement | null = null
  private flipperEl: HTMLElement | null = null
  private backFaceEl: HTMLElement | null = null
  private headerEl: HTMLElement | null = null
  private bodyEl: HTMLElement | null = null
  private footerEl: HTMLElement | null = null
  private chatsListHostEl: HTMLElement | null = null

  private skeletonDelayTimer: ReturnType<typeof setTimeout> | null = null
  private skeletonHoldTimer: ReturnType<typeof setTimeout> | null = null
  private skeletonShownAt = 0
  private fetchSeq = 0
  private chatsSkeletonDelayTimer: ReturnType<typeof setTimeout> | null = null
  private chatsSkeletonHoldTimer: ReturnType<typeof setTimeout> | null = null
  private chatsSkeletonShownAt = 0
  private chatsFetchSeq = 0
  private closeTimer: ReturnType<typeof setTimeout> | null = null
  private closeHandoverTimer: ReturnType<typeof setTimeout> | null = null
  private openRevealTimer: ReturnType<typeof setTimeout> | null = null
  private openSafetyTimer: ReturnType<typeof setTimeout> | null = null
  private openRafId: number | null = null
  private activeTransitionListener: { el: HTMLElement; fn: EventListener } | null = null

  constructor(host: HTMLElement, callbacks: CardDetailCallbacks) {
    this.host = host
    this.cb = callbacks
  }

  getState(): Readonly<DetailOverlayState> {
    return this.state
  }

  getOpenBotId(): string | null {
    return this.state.phase === 'closed' ? null : this.state.botId
  }

  isOpen(): boolean {
    return this.state.phase !== 'closed'
  }

  /**
   * Re-applies the Ghost Slot marker after underlying stage re-renders during live patches.
   */
  syncGhostSlot(): void {
    const botId = this.getOpenBotId()
    if (!botId) return
    const freshEl = this.cb.findOriginCardElement(botId)
    if (freshEl && freshEl !== this.ghostEl) {
      this.ghostEl?.classList.remove('is-ghost-slot')
      this.ghostEl = freshEl
      this.ghostEl.classList.add('is-ghost-slot')
    }
  }

  /**
   * Opens the 3D FLIP detail modal for `bot` from `originEl` with 0ms delay.
   */
  open(bot: FleetBotNode, originEl: HTMLElement | null): void {
    this.clearTimers()
    if (this.state.phase !== 'closed') {
      this.forceUnmountImmediate()
    }

    const shellRect = this.cb.getShellRect()
    if (originEl && originEl.isConnected) {
      const r = originEl.getBoundingClientRect()
      this.originRect = {
        x: r.left - shellRect.left,
        y: r.top - shellRect.top,
        w: r.width,
        h: r.height
      }
      this.ghostEl = originEl
      this.ghostEl.classList.add('is-ghost-slot')
      this.returnFocusEl = originEl
    } else {
      this.originRect = null
      this.ghostEl = null
      this.returnFocusEl =
        document.activeElement instanceof HTMLElement ? document.activeElement : null
    }

    this.state = {
      ...createInitialDetailState(),
      phase: 'opening',
      botId: bot.id,
      loadState: 'loading',
      chatsLoadState: this.cb.fetchBotChats ? 'loading' : 'idle'
    }
    this.currentDetail = null
    this.currentChats = null
    this.chatsListHostEl = null

    this.mountModalDom(bot)
    this.startOpenAnimation()
    this.loadDetailForBot(bot.id, false)
    if (this.cb.fetchBotChats) {
      this.loadChatsForBot(bot.id, { includeClosed: false, silent: false })
    }
  }

  /**
   * Closes the detail modal with 320ms mirror flight back to Ghost Slot and restores focus.
   */
  close(): void {
    if (this.state.phase === 'closed' || this.state.phase === 'closing') return
    this.clearTimers()
    this.state = { ...this.state, phase: 'closing' }

    const botId = this.state.botId
    // Refresh live origin rect if the card is still mounted in the underlying stage
    const liveCard = botId ? this.cb.findOriginCardElement(botId) : null
    if (liveCard) {
      const shellRect = this.cb.getShellRect()
      const r = liveCard.getBoundingClientRect()
      this.originRect = {
        x: r.left - shellRect.left,
        y: r.top - shellRect.top,
        w: r.width,
        h: r.height
      }
      this.returnFocusEl = liveCard
    }

    const overlay = this.overlayEl
    const flight = this.flightEl
    const flipper = this.flipperEl
    if (!overlay || !flight || !flipper) {
      this.finishCloseCleanup()
      return
    }

    const reduced = this.cb.prefersReducedMotion()
    if (reduced) {
      overlay.classList.remove('is-open')
      overlay.classList.add('is-closing-reduced')
      this.closeTimer = setTimeout(() => this.finishCloseCleanup(), REDUCED_CLOSE_DURATION_MS + 20)
      return
    }

    const { width, height } = this.cb.getViewportSize()
    const targetRect = computeDetailCardRect(width, height)
    const tf = computeFlipTransform(this.originRect, targetRect)

    // Dynamically attach will-change ONLY for flight duration, cleared on finish
    flight.style.willChange = 'transform, opacity'
    flipper.style.willChange = 'transform'
    overlay.classList.remove('is-open', 'is-content-ready')
    overlay.classList.add('is-closing')

    requestAnimationFrame(() => {
      if (this.overlayEl !== overlay || this.state.phase !== 'closing') return
      // Strictly uniform scale3d(scale, scale, 1) prevents any aspect-ratio portrait stretching
      flight.style.transform = `translate3d(${tf.dx}px, ${tf.dy}px, 0) scale3d(${tf.scale}, ${tf.scale}, 1)`
      flipper.style.transform = 'rotateY(0deg)'
    })

    // Smoothly release Ghost Slot right past 90deg midpoint so the real card fades in seamlessly underneath
    this.closeHandoverTimer = setTimeout(() => {
      this.closeHandoverTimer = null
      if (this.overlayEl !== overlay || this.state.phase !== 'closing') return
      this.ghostEl?.classList.remove('is-ghost-slot')
    }, 120)

    let done = false
    const complete = () => {
      if (done) return
      done = true
      this.clearTransitionListener()
      if (this.overlayEl !== overlay) return
      this.finishCloseCleanup()
    }
    const onCloseTransitionEnd: EventListener = (ev) => {
      const te = ev as TransitionEvent
      if (te.target !== flipper) return
      if (te.propertyName && te.propertyName !== 'transform') return
      complete()
    }
    this.setTransitionListener(flipper, onCloseTransitionEnd)
    this.closeTimer = setTimeout(complete, FLIP_CLOSE_DURATION_MS + 80)
  }

  /**
   * Silent live refresh when fleet.patch updates the currently open Bot.
   */
  onBotPatched(bot: FleetBotNode | null): void {
    if (this.state.phase === 'closed' || this.state.phase === 'closing') return
    if (!this.state.botId) return
    if (!bot) {
      // Bot was removed; close cleanly
      this.close()
      return
    }
    if (bot.id !== this.state.botId) return
    this.loadDetailForBot(bot.id, true)
  }

  /**
   * Repositions centered modal smoothly if sidebar resizes while open.
   */
  onViewportResized(): void {
    if (this.state.phase === 'closed' || !this.flightEl) return
    const { width, height } = this.cb.getViewportSize()
    const rect = computeDetailCardRect(width, height)
    this.flightEl.style.left = `${rect.x}px`
    this.flightEl.style.top = `${rect.y}px`
    this.flightEl.style.width = `${rect.w}px`
    this.flightEl.style.height = `${rect.h}px`
  }

  /**
   * Handles global Escape & Focus Trap Tab cycling when modal is open.
   * Returns true if the event was consumed.
   */
  handleKeyDown(e: KeyboardEvent): boolean {
    if (this.state.phase === 'closed') return false
    if (e.key === 'Escape') {
      e.preventDefault()
      e.stopPropagation()
      if (this.state.activeTab === 'chats' && this.state.chatsQuery.length > 0) {
        this.state = { ...this.state, chatsQuery: '' }
        const bot = this.state.botId ? this.cb.getBotById(this.state.botId) : undefined
        if (bot) {
          this.renderBody(bot, this.currentDetail)
          const input = this.bodyEl?.querySelector<HTMLElement>('.bf-chat-filter-input')
          ;(input ?? this.backFaceEl)?.focus()
        }
        return true
      }
      this.close()
      return true
    }
    if (e.key === 'Tab' && this.backFaceEl) {
      const focusables = getFocusableElements(this.backFaceEl)
      if (focusables.length === 0) {
        e.preventDefault()
        return true
      }
      const first = focusables[0]
      const last = focusables[focusables.length - 1]
      const active = document.activeElement
      if (e.shiftKey) {
        if (active === first || !this.backFaceEl.contains(active)) {
          e.preventDefault()
          last.focus()
        }
      } else if (active === last || !this.backFaceEl.contains(active)) {
        e.preventDefault()
        first.focus()
      }
      return true
    }
    return false
  }

  private setTransitionListener(el: HTMLElement, fn: EventListener): void {
    this.clearTransitionListener()
    el.addEventListener('transitionend', fn)
    this.activeTransitionListener = { el, fn }
  }

  private clearTransitionListener(): void {
    if (this.activeTransitionListener) {
      this.activeTransitionListener.el.removeEventListener(
        'transitionend',
        this.activeTransitionListener.fn
      )
      this.activeTransitionListener = null
    }
  }

  private clearTimers(): void {
    this.clearTransitionListener()
    if (this.skeletonDelayTimer) {
      clearTimeout(this.skeletonDelayTimer)
      this.skeletonDelayTimer = null
    }
    if (this.skeletonHoldTimer) {
      clearTimeout(this.skeletonHoldTimer)
      this.skeletonHoldTimer = null
    }
    if (this.chatsSkeletonDelayTimer) {
      clearTimeout(this.chatsSkeletonDelayTimer)
      this.chatsSkeletonDelayTimer = null
    }
    if (this.chatsSkeletonHoldTimer) {
      clearTimeout(this.chatsSkeletonHoldTimer)
      this.chatsSkeletonHoldTimer = null
    }
    if (this.closeTimer) {
      clearTimeout(this.closeTimer)
      this.closeTimer = null
    }
    if (this.closeHandoverTimer) {
      clearTimeout(this.closeHandoverTimer)
      this.closeHandoverTimer = null
    }
    if (this.openRevealTimer) {
      clearTimeout(this.openRevealTimer)
      this.openRevealTimer = null
    }
    if (this.openSafetyTimer) {
      clearTimeout(this.openSafetyTimer)
      this.openSafetyTimer = null
    }
    if (this.openRafId !== null) {
      if (typeof cancelAnimationFrame === 'function') {
        cancelAnimationFrame(this.openRafId)
      }
      this.openRafId = null
    }
  }

  private forceUnmountImmediate(): void {
    this.clearTimers()
    this.ghostEl?.classList.remove('is-ghost-slot')
    this.ghostEl = null
    this.host.replaceChildren()
    this.overlayEl = null
    this.flightEl = null
    this.flipperEl = null
    this.backFaceEl = null
    this.headerEl = null
    this.bodyEl = null
    this.footerEl = null
    this.chatsListHostEl = null
    this.state = createInitialDetailState()
    this.currentDetail = null
    this.currentChats = null
  }

  private finishCloseCleanup(): void {
    const focusTarget = this.returnFocusEl
    this.returnFocusEl = null
    this.forceUnmountImmediate()
    if (focusTarget && focusTarget.isConnected) {
      const target =
        typeof focusTarget.querySelector === 'function'
          ? focusTarget.querySelector<HTMLElement>('.bf-card-hit') ?? focusTarget
          : focusTarget
      requestAnimationFrame(() => target.focus())
    }
  }

  private mountModalDom(bot: FleetBotNode): void {
    const { width, height } = this.cb.getViewportSize()
    const { msg } = this.cb.getLocaleAndMsg()
    const targetRect = computeDetailCardRect(width, height)
    const reduced = this.cb.prefersReducedMotion()

    const overlay = el(
      'div',
      `bf-detail-overlay${reduced ? ' is-reduced' : ''}`
    )

    const scrim = el('div', 'bf-detail-scrim')
    scrim.addEventListener('click', () => {
      if (hasActiveTextSelection()) return
      this.close()
    })
    overlay.appendChild(scrim)

    const stage = el('div', 'bf-detail-stage')

    const flight = el('div', 'bf-detail-flight')
    flight.style.left = `${targetRect.x}px`
    flight.style.top = `${targetRect.y}px`
    flight.style.width = `${targetRect.w}px`
    flight.style.height = `${targetRect.h}px`

    const flipper = el('div', 'bf-detail-flipper')

    // Front face clone (visible 0deg -> 90deg during 3D flight)
    const frontFace = el('div', `bf-detail-face bf-detail-face--front bf-bot-card--${bot.state}`)
    const frontChrome = el('div', 'bf-detail-front-chrome')
    const frontPortrait = el('div', 'bf-detail-front-portrait')
    frontPortrait.dataset.avatarBot = bot.id
    this.cb.populateAvatarSlot(frontPortrait, bot)
    frontChrome.appendChild(frontPortrait)
    frontChrome.appendChild(el('div', 'bf-detail-front-name', bot.name))
    frontFace.appendChild(frontChrome)
    frontFace.appendChild(el('div', 'bf-detail-holo-sweep'))

    // Back face (180deg) — real dialog container with Header + Body + Footer
    const backFace = el('section', `bf-detail-face bf-detail-face--back bf-detail-state--${bot.state}`)
    backFace.setAttribute('role', 'dialog')
    backFace.setAttribute('aria-modal', 'true')
    backFace.setAttribute('aria-label', msg.detailDialogAriaLabel(bot.name))
    backFace.tabIndex = -1

    const header = el('header', 'bf-detail-header')
    const body = el('div', 'bf-detail-body')
    const footer = el('footer', 'bf-detail-footer')

    backFace.appendChild(header)
    backFace.appendChild(body)
    backFace.appendChild(footer)

    flipper.appendChild(frontFace)
    flipper.appendChild(backFace)
    flight.appendChild(flipper)
    stage.appendChild(flight)
    overlay.appendChild(stage)

    this.overlayEl = overlay
    this.flightEl = flight
    this.flipperEl = flipper
    this.backFaceEl = backFace
    this.headerEl = header
    this.bodyEl = body
    this.footerEl = footer

    this.renderHeader(bot, null)
    this.renderBody(bot, null)
    this.renderFooter(bot, null)

    this.host.replaceChildren(overlay)
  }

  private startOpenAnimation(): void {
    const overlay = this.overlayEl
    const flight = this.flightEl
    const flipper = this.flipperEl
    const backFace = this.backFaceEl
    if (!overlay || !flight || !flipper || !backFace) return

    const reduced = this.cb.prefersReducedMotion()
    if (reduced) {
      this.openRafId = requestAnimationFrame(() => {
        this.openRafId = null
        if (this.overlayEl !== overlay || this.state.phase !== 'opening') return
        overlay.classList.add('is-open', 'is-content-ready')
        this.state = { ...this.state, phase: 'open' }
        const closeBtn = backFace.querySelector<HTMLElement>('.bf-detail-flip-btn')
        ;(closeBtn ?? backFace).focus()
      })
      return
    }

    const { width, height } = this.cb.getViewportSize()
    const targetRect = computeDetailCardRect(width, height)
    const tf = computeFlipTransform(this.originRect, targetRect)

    // Start inverted at origin card's exact center & UNIFORM scale, attach will-change ONLY for flight
    flight.style.transition = 'none'
    flipper.style.transition = 'none'
    flight.style.willChange = 'transform'
    flipper.style.willChange = 'transform'
    flight.style.transform = `translate3d(${tf.dx}px, ${tf.dy}px, 0) scale3d(${tf.scale}, ${tf.scale}, 1)`
    flipper.style.transform = 'rotateY(0deg)'

    // Force single layout read so browser commits inverted start frame
    void flight.offsetWidth

    this.openRafId = requestAnimationFrame(() => {
      this.openRafId = null
      if (this.overlayEl !== overlay || this.state.phase !== 'opening') return
      flight.style.transition = ''
      flipper.style.transition = ''
      overlay.classList.add('is-open')
      flight.style.transform = 'translate3d(0px, 0px, 0px) scale3d(1, 1, 1)'
      flipper.style.transform = 'rotateY(180deg)'

      // Reveal back-face inner content at 130ms (just past 90deg crossover of 280ms flip)
      this.openRevealTimer = setTimeout(() => {
        this.openRevealTimer = null
        if (this.overlayEl === overlay && this.state.phase !== 'closing' && this.state.phase !== 'closed') {
          overlay.classList.add('is-content-ready')
        }
      }, 130)

      let cleared = false
      const onFlightDone = () => {
        if (cleared) return
        cleared = true
        this.clearTransitionListener()
        if (this.openSafetyTimer) {
          clearTimeout(this.openSafetyTimer)
          this.openSafetyTimer = null
        }
        if (this.overlayEl !== overlay) return
        // Strictly release will-change right after transitionend!
        flight.style.willChange = ''
        flipper.style.willChange = ''
        if (this.state.phase === 'opening') {
          this.state = { ...this.state, phase: 'open' }
          const closeBtn = backFace.querySelector<HTMLElement>('.bf-detail-flip-btn')
          ;(closeBtn ?? backFace).focus()
        }
      }
      const onOpenTransitionEnd: EventListener = (ev) => {
        const te = ev as TransitionEvent
        if (te.target !== flipper) return
        if (te.propertyName && te.propertyName !== 'transform') return
        onFlightDone()
      }
      this.setTransitionListener(flipper, onOpenTransitionEnd)
      this.openSafetyTimer = setTimeout(() => {
        this.openSafetyTimer = null
        onFlightDone()
      }, FLIP_OPEN_DURATION_MS + 90)
    })
  }

  private loadDetailForBot(botId: string, silent: boolean): void {
    const reqId = ++this.fetchSeq

    if (!silent) {
      this.state = { ...this.state, loadState: 'loading', skeletonVisible: false }
      if (this.skeletonDelayTimer) clearTimeout(this.skeletonDelayTimer)
      this.skeletonDelayTimer = setTimeout(() => {
        this.skeletonDelayTimer = null
        if (this.fetchSeq === reqId && this.state.loadState === 'loading') {
          this.state = { ...this.state, skeletonVisible: true }
          this.skeletonShownAt = Date.now()
          const bot = this.cb.getBotById(botId)
          if (bot) this.renderBody(bot, null)
        }
      }, DETAIL_SKELETON_DELAY_MS)
    }

    void this.cb
      .fetchBotDetail(botId)
      .then((detail) => {
        if (
          this.fetchSeq !== reqId ||
          this.state.botId !== botId ||
          this.state.phase === 'closed' ||
          this.state.phase === 'closing'
        ) {
          return
        }
        if (this.skeletonDelayTimer) {
          clearTimeout(this.skeletonDelayTimer)
          this.skeletonDelayTimer = null
        }

        const applyResult = () => {
          if (
            this.fetchSeq !== reqId ||
            this.state.botId !== botId ||
            this.state.phase === 'closed' ||
            this.state.phase === 'closing'
          ) {
            return
          }
          const bot = this.cb.getBotById(botId)
          if (!bot) return
          if (!detail || !detail.ok) {
            this.state = { ...this.state, loadState: 'error', skeletonVisible: false }
            this.renderBody(bot, this.currentDetail)
            return
          }
          const prevScrollTop = this.bodyEl?.scrollTop ?? 0
          const prevTab = this.state.activeTab
          const isInitialDetail = this.currentDetail === null
          this.currentDetail = detail
          const plan = computeDetailSectionPlan(detail, bot)
          const autoLandTab: DetailTabKey =
            isInitialDetail && !this.state.userPickedTab && plan.isEmptyStandby ? 'chats' : prevTab
          this.state = {
            ...this.state,
            activeTab: autoLandTab,
            loadState: 'loaded',
            skeletonVisible: false
          }
          this.renderHeader(bot, detail)
          if (!(silent && autoLandTab === 'chats' && prevTab === 'chats')) {
            this.renderBody(bot, detail)
            if (this.bodyEl && silent) {
              this.bodyEl.scrollTop = prevScrollTop
            }
          }
          this.renderFooter(bot, detail)
        }

        if (!silent && this.state.skeletonVisible) {
          const elapsed = Date.now() - this.skeletonShownAt
          const remaining = DETAIL_SKELETON_MIN_HOLD_MS - elapsed
          if (remaining > 0) {
            this.skeletonHoldTimer = setTimeout(() => {
              this.skeletonHoldTimer = null
              applyResult()
            }, remaining)
            return
          }
        }
        applyResult()
      })
      .catch(() => {
        if (
          this.fetchSeq !== reqId ||
          this.state.botId !== botId ||
          this.state.phase === 'closed' ||
          this.state.phase === 'closing'
        ) {
          return
        }
        if (this.skeletonDelayTimer) {
          clearTimeout(this.skeletonDelayTimer)
          this.skeletonDelayTimer = null
        }
        this.state = { ...this.state, loadState: 'error', skeletonVisible: false }
        const bot = this.cb.getBotById(botId)
        if (bot) this.renderBody(bot, this.currentDetail)
      })
  }

  private loadChatsForBot(
    botId: string,
    opts: { includeClosed: boolean; silent: boolean }
  ): void {
    const fetcher = this.cb.fetchBotChats
    if (!fetcher) return
    const reqId = ++this.chatsFetchSeq

    if (!opts.silent) {
      this.state = { ...this.state, chatsLoadState: 'loading', chatsSkeletonVisible: false }
      if (this.chatsSkeletonDelayTimer) clearTimeout(this.chatsSkeletonDelayTimer)
      this.chatsSkeletonDelayTimer = setTimeout(() => {
        this.chatsSkeletonDelayTimer = null
        if (this.chatsFetchSeq === reqId && this.state.chatsLoadState === 'loading') {
          this.state = { ...this.state, chatsSkeletonVisible: true }
          this.chatsSkeletonShownAt = Date.now()
          const bot = this.cb.getBotById(botId)
          if (bot && this.state.activeTab === 'chats') {
            this.renderBody(bot, this.currentDetail)
          }
        }
      }, DETAIL_SKELETON_DELAY_MS)
    }

    void fetcher(botId, opts.includeClosed)
      .then((res) => {
        if (
          this.chatsFetchSeq !== reqId ||
          this.state.botId !== botId ||
          this.state.phase === 'closed' ||
          this.state.phase === 'closing'
        ) {
          return
        }
        if (this.chatsSkeletonDelayTimer) {
          clearTimeout(this.chatsSkeletonDelayTimer)
          this.chatsSkeletonDelayTimer = null
        }

        const applyChatsResult = () => {
          if (
            this.chatsFetchSeq !== reqId ||
            this.state.botId !== botId ||
            this.state.phase === 'closed' ||
            this.state.phase === 'closing'
          ) {
            return
          }
          const bot = this.cb.getBotById(botId)
          if (!bot) return
          if (!res || !res.ok) {
            this.state = {
              ...this.state,
              chatsLoadState: 'error',
              chatsSkeletonVisible: false,
              closedHistoryLoading: false
            }
            if (this.state.activeTab === 'chats') {
              this.renderBody(bot, this.currentDetail)
            }
            return
          }
          const prevScrollTop = this.bodyEl?.scrollTop ?? 0
          const mergedClosed =
            opts.includeClosed || res.closedChats.length > 0
              ? res.closedChats
              : this.currentChats?.closedChats ?? []
          const mergedClosedTotal =
            opts.includeClosed || res.closedChats.length > 0
              ? res.closedTotal
              : this.currentChats?.closedTotal ?? 0
          this.currentChats = {
            ...res,
            closedChats: mergedClosed,
            closedTotal: mergedClosedTotal
          }
          this.state = {
            ...this.state,
            chatsLoadState: 'loaded',
            chatsSkeletonVisible: false,
            closedHistoryLoading: false,
            closedHistoryLoaded: this.state.closedHistoryLoaded || opts.includeClosed
          }
          this.renderHeader(bot, this.currentDetail)
          if (this.state.activeTab === 'chats') {
            if (opts.silent && this.chatsListHostEl && this.bodyEl?.contains(this.chatsListHostEl)) {
              this.renderChatsListInto(this.chatsListHostEl, bot)
            } else {
              this.renderBody(bot, this.currentDetail)
            }
            if (this.bodyEl && opts.silent) {
              this.bodyEl.scrollTop = prevScrollTop
            }
          }
        }

        if (!opts.silent && this.state.chatsSkeletonVisible) {
          const elapsed = Date.now() - this.chatsSkeletonShownAt
          const remaining = DETAIL_SKELETON_MIN_HOLD_MS - elapsed
          if (remaining > 0) {
            this.chatsSkeletonHoldTimer = setTimeout(() => {
              this.chatsSkeletonHoldTimer = null
              applyChatsResult()
            }, remaining)
            return
          }
        }
        applyChatsResult()
      })
      .catch(() => {
        if (
          this.chatsFetchSeq !== reqId ||
          this.state.botId !== botId ||
          this.state.phase === 'closed' ||
          this.state.phase === 'closing'
        ) {
          return
        }
        if (this.chatsSkeletonDelayTimer) {
          clearTimeout(this.chatsSkeletonDelayTimer)
          this.chatsSkeletonDelayTimer = null
        }
        this.state = {
          ...this.state,
          chatsLoadState: 'error',
          chatsSkeletonVisible: false,
          closedHistoryLoading: false
        }
        const bot = this.cb.getBotById(botId)
        if (bot && this.state.activeTab === 'chats') {
          this.renderBody(bot, this.currentDetail)
        }
      })
  }

  private switchTab(bot: FleetBotNode, tab: DetailTabKey, focusTabBtn = false): void {
    if (this.state.activeTab === tab && this.state.userPickedTab) return
    this.state = {
      ...this.state,
      activeTab: tab,
      userPickedTab: true
    }
    this.renderHeader(bot, this.currentDetail)
    this.renderBody(bot, this.currentDetail)
    if (this.bodyEl) {
      this.bodyEl.scrollTop = 0
    }
    if (focusTabBtn) {
      const tabId = tab === 'tasks' ? 'bf-detail-tab-tasks' : 'bf-detail-tab-chats'
      const target = this.headerEl?.querySelector<HTMLElement>(`[data-detail-tab="${tab}"]`)
      if (target) target.focus()
      else if (this.headerEl) {
        const byId = this.headerEl.querySelector<HTMLElement>(`#${tabId}`)
        byId?.focus()
      }
    }
  }

  private getChatsTabPriorityIndicator(): { tone: 'amber' | 'blue' | 'emerald'; cvdGlyph: string } | null {
    const openChats = this.currentChats?.openChats
    if (!openChats || openChats.length === 0) return null
    if (openChats.some((c) => c.state === 'blocked')) {
      return { tone: 'amber', cvdGlyph: '▲' }
    }
    if (openChats.some((c) => c.state === 'working')) {
      return { tone: 'blue', cvdGlyph: '●' }
    }
    if (openChats.some((c) => c.state === 'unread')) {
      return { tone: 'emerald', cvdGlyph: '■' }
    }
    return null
  }

  private renderHeader(bot: FleetBotNode, detail: FleetBotDetail | null): void {
    const header = this.headerEl
    if (!header) return
    const { locale, msg } = this.cb.getLocaleAndMsg()
    const effectiveState: BotState = detail?.state ?? bot.state

    if (this.backFaceEl) {
      this.backFaceEl.className = `bf-detail-face bf-detail-face--back bf-detail-state--${effectiveState}`
    }

    const topRow = el('div', 'bf-detail-header-top')

    const avatarRing = el('div', `bf-detail-avatar-ring bf-detail-avatar-ring--${effectiveState}`)
    const avatarSlot = el('div', 'bf-detail-avatar-slot')
    avatarSlot.dataset.avatarBot = bot.id
    this.cb.populateAvatarSlot(avatarSlot, bot)
    avatarRing.appendChild(avatarSlot)
    topRow.appendChild(avatarRing)

    const identity = el('div', 'bf-detail-identity')
    identity.appendChild(el('div', 'bf-detail-name', detail?.name || bot.name))

    const group = this.cb.getGroupById(bot.groupId)
    const pills = deriveAttributePills(bot, group, locale)
    if (pills.length > 0) {
      const pillRow = el('div', 'bf-detail-pills')
      for (const p of pills) {
        pillRow.appendChild(el('span', 'bf-detail-pill', p))
      }
      identity.appendChild(pillRow)
    }
    topRow.appendChild(identity)

    const flipBtn = el('button', 'bf-detail-flip-btn')
    flipBtn.type = 'button'
    flipBtn.title = msg.detailFlipBackTooltip
    flipBtn.setAttribute('aria-label', msg.detailFlipBackTooltip)
    flipBtn.appendChild(createFlipBackSvg('bf-detail-flip-icon'))
    flipBtn.addEventListener('click', () => this.close())
    topRow.appendChild(flipBtn)

    const frag = document.createDocumentFragment()
    frag.appendChild(topRow)

    const roleSummary = (detail?.roleSummary ?? bot.specialty ?? '').trim()
    if (roleSummary) {
      frag.appendChild(el('p', 'bf-detail-role', roleSummary))
    }

    // Plan A: 28px dual segmented tablist (任務 | 視窗 N) reusing .bf-mode-seg grammar
    const tablist = el('div', 'bf-mode-seg bf-detail-seg')
    tablist.setAttribute('role', 'tablist')
    tablist.setAttribute('aria-label', msg.detailTablistAriaLabel)

    const isTasks = this.state.activeTab === 'tasks'
    const isChats = this.state.activeTab === 'chats'
    const isCvd = this.cb.isCvdTheme?.() ?? false

    const tasksTab = el(
      'button',
      `bf-mode-tab bf-detail-tab${isTasks ? ' is-active' : ''}`,
      msg.detailTabTasks
    )
    tasksTab.type = 'button'
    tasksTab.setAttribute('role', 'tab')
    tasksTab.setAttribute('id', 'bf-detail-tab-tasks')
    tasksTab.setAttribute('aria-selected', String(isTasks))
    tasksTab.setAttribute('aria-controls', 'bf-detail-tabpanel-tasks')
    tasksTab.setAttribute('data-detail-tab', 'tasks')
    tasksTab.tabIndex = isTasks ? 0 : -1
    tasksTab.addEventListener('click', () => this.switchTab(bot, 'tasks'))

    const chatsTab = el(
      'button',
      `bf-mode-tab bf-detail-tab${isChats ? ' is-active' : ''}`
    )
    chatsTab.type = 'button'
    chatsTab.setAttribute('role', 'tab')
    chatsTab.setAttribute('id', 'bf-detail-tab-chats')
    chatsTab.setAttribute('aria-selected', String(isChats))
    chatsTab.setAttribute('aria-controls', 'bf-detail-tabpanel-chats')
    chatsTab.setAttribute('data-detail-tab', 'chats')
    chatsTab.tabIndex = isChats ? 0 : -1

    const chatsLabel =
      this.currentChats && this.currentChats.ok
        ? msg.detailTabChatsCount(this.currentChats.openTotal)
        : msg.detailTabChats
    chatsTab.appendChild(el('span', 'bf-detail-tab-label', chatsLabel))

    if (isTasks) {
      const prio = this.getChatsTabPriorityIndicator()
      if (prio) {
        if (isCvd) {
          const cvdMark = el(
            'span',
            `bf-detail-tab-cvd bf-detail-tab-cvd--${prio.tone}`,
            prio.cvdGlyph
          )
          cvdMark.setAttribute('aria-hidden', 'true')
          chatsTab.appendChild(cvdMark)
        } else {
          const dot = el('span', `bf-detail-tab-dot bf-detail-tab-dot--${prio.tone}`)
          dot.setAttribute('aria-hidden', 'true')
          chatsTab.appendChild(dot)
        }
      }
    }
    chatsTab.addEventListener('click', () => this.switchTab(bot, 'chats'))

    const onTabKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'ArrowRight' || e.key === 'ArrowLeft') {
        e.preventDefault()
        const nextTab: DetailTabKey = this.state.activeTab === 'tasks' ? 'chats' : 'tasks'
        this.switchTab(bot, nextTab, true)
      } else if (e.key === 'Home') {
        e.preventDefault()
        this.switchTab(bot, 'tasks', true)
      } else if (e.key === 'End') {
        e.preventDefault()
        this.switchTab(bot, 'chats', true)
      }
    }
    tasksTab.addEventListener('keydown', onTabKeyDown)
    chatsTab.addEventListener('keydown', onTabKeyDown)

    tablist.appendChild(tasksTab)
    tablist.appendChild(chatsTab)
    frag.appendChild(tablist)

    header.replaceChildren(frag)
  }

  private renderBody(bot: FleetBotNode, detail: FleetBotDetail | null): void {
    const body = this.bodyEl
    if (!body) return
    const { msg } = this.cb.getLocaleAndMsg()

    body.setAttribute('role', 'tabpanel')
    if (this.state.activeTab === 'chats') {
      body.setAttribute('id', 'bf-detail-tabpanel-chats')
      body.setAttribute('aria-labelledby', 'bf-detail-tab-chats')
      body.classList.add('is-chats-tab')
      this.renderChatsBody(bot, msg)
      return
    }

    body.setAttribute('id', 'bf-detail-tabpanel-tasks')
    body.setAttribute('aria-labelledby', 'bf-detail-tab-tasks')
    body.classList.remove('is-chats-tab')
    this.chatsListHostEl = null

    const frag = document.createDocumentFragment()

    // Inline error banner (never blocks Home Chat CTA!)
    if (this.state.loadState === 'error') {
      const errBar = el('div', 'bf-detail-error-bar')
      errBar.setAttribute('role', 'alert')
      errBar.appendChild(el('span', '', msg.detailLoadError))
      const retryBtn = el('button', 'bf-detail-retry-btn', msg.detailRetry)
      retryBtn.type = 'button'
      retryBtn.addEventListener('click', () => this.loadDetailForBot(bot.id, false))
      errBar.appendChild(retryBtn)
      frag.appendChild(errBar)
    }

    // Dynamic 3-column Stat Strip (always visible, tabular-nums)
    const stats = computeDetailStatStrip(detail, bot, msg)
    const statStrip = el('div', 'bf-detail-stats')
    for (const cell of stats) {
      const box = el(
        'div',
        `bf-detail-stat bf-detail-stat--${cell.tone}${cell.highlighted ? ' is-highlighted' : ''}`
      )
      box.appendChild(el('span', 'bf-detail-stat-num', String(cell.count)))
      box.appendChild(el('span', 'bf-detail-stat-label', cell.label))
      statStrip.appendChild(box)
    }
    frag.appendChild(statStrip)

    // Anti-flicker skeleton only after 180ms if still loading
    if (!detail) {
      if (this.state.skeletonVisible) {
        const skel = el('div', 'bf-detail-body-skel')
        skel.setAttribute('aria-busy', 'true')
        skel.appendChild(el('div', 'bf-detail-skel-line'))
        skel.appendChild(el('div', 'bf-detail-skel-line is-short'))
        frag.appendChild(skel)
      }
      body.replaceChildren(frag)
      return
    }

    const plan = computeDetailSectionPlan(detail, bot)
    if (plan.isEmptyStandby) {
      frag.appendChild(el('div', 'bf-detail-empty', msg.detailEmptyStandby))
      body.replaceChildren(frag)
      return
    }

    if (plan.isJustFinishedOnly) {
      const doneRow = el('div', 'bf-detail-done-note')
      doneRow.appendChild(createCheckSvg('bf-detail-section-icon bf-detail-icon--emerald', false))
      doneRow.appendChild(el('span', '', msg.detailJustFinishedNote))
      frag.appendChild(doneRow)
    }

    const squadGraph = this.cb.getSquadGraph()
    const nowMs = Date.now()

    for (const section of plan.sections) {
      if (section === 'working') {
        frag.appendChild(this.buildWorkingSection(bot, plan, msg))
      } else if (section === 'waiting') {
        frag.appendChild(this.buildWaitingSection(bot, detail, nowMs, msg))
      } else if (section === 'needs_you') {
        frag.appendChild(this.buildNeedsYouSection(bot, detail, msg))
      } else if (section === 'collab') {
        const collabEl = this.buildCollabSection(bot, detail, squadGraph, msg)
        if (collabEl) frag.appendChild(collabEl)
      } else if (section === 'planned') {
        frag.appendChild(this.buildPlannedSection(bot, detail, plan, msg))
      } else if (section === 'recent_completed') {
        const recentEl = this.buildRecentCompletedSection(bot, detail, nowMs, msg)
        if (recentEl) frag.appendChild(recentEl)
      }
    }

    body.replaceChildren(frag)
  }

  private renderChatsBody(bot: FleetBotNode, msg: UiMessages): void {
    const body = this.bodyEl
    if (!body) return
    const frag = document.createDocumentFragment()

    if (this.state.chatsLoadState === 'error') {
      const errBar = el('div', 'bf-detail-error-bar')
      errBar.setAttribute('role', 'alert')
      errBar.appendChild(el('span', '', msg.detailChatsLoadError))
      const retryBtn = el('button', 'bf-detail-retry-btn', msg.detailRetry)
      retryBtn.type = 'button'
      retryBtn.addEventListener('click', () =>
        this.loadChatsForBot(bot.id, {
          includeClosed: this.state.closedHistoryExpanded,
          silent: false
        })
      )
      errBar.appendChild(retryBtn)
      frag.appendChild(errBar)
    }

    const chatsData = this.currentChats
    if (!chatsData) {
      if (this.state.chatsSkeletonVisible) {
        const skel = el('div', 'bf-chat-skel-list')
        skel.setAttribute('aria-busy', 'true')
        for (let i = 0; i < 3; i += 1) {
          const rowSkel = el('div', 'bf-chat-skel-row')
          rowSkel.appendChild(el('span', 'bf-chat-skel-dot'))
          const lines = el('div', 'bf-chat-skel-lines')
          lines.appendChild(el('div', 'bf-chat-skel-title'))
          lines.appendChild(el('div', 'bf-chat-skel-sub'))
          rowSkel.appendChild(lines)
          skel.appendChild(rowSkel)
        }
        frag.appendChild(skel)
      }
      this.chatsListHostEl = null
      body.replaceChildren(frag)
      return
    }

    const selection = selectVisibleBotChats({
      openChats: chatsData.openChats,
      query: this.state.chatsQuery,
      expandedLimit: this.state.chatsExpandedLimit
    })

    if (selection.showFilterBar) {
      const filterBar = el('div', 'bf-chat-filter-bar')
      const input = el('input', 'bf-chat-filter-input')
      input.type = 'text'
      input.value = this.state.chatsQuery
      input.placeholder = msg.detailChatsFilterPlaceholder
      input.setAttribute('aria-label', msg.detailChatsFilterPlaceholder)

      const clearBtn = el('button', 'bf-chat-filter-clear', '×')
      clearBtn.type = 'button'
      clearBtn.setAttribute('aria-label', msg.detailChatsFilterClearAriaLabel)
      clearBtn.title = msg.detailChatsFilterClearAriaLabel
      clearBtn.hidden = this.state.chatsQuery.length === 0

      input.addEventListener('input', () => {
        this.state = { ...this.state, chatsQuery: input.value }
        clearBtn.hidden = input.value.length === 0
        if (this.chatsListHostEl) {
          this.renderChatsListInto(this.chatsListHostEl, bot)
        }
      })
      input.addEventListener('keydown', (e: KeyboardEvent) => {
        if (e.key === 'ArrowDown') {
          const firstRow = this.chatsListHostEl?.querySelector<HTMLElement>('.bf-chat-row')
          if (firstRow) {
            e.preventDefault()
            firstRow.focus()
          }
        }
      })
      clearBtn.addEventListener('click', () => {
        this.state = { ...this.state, chatsQuery: '' }
        input.value = ''
        clearBtn.hidden = true
        if (this.chatsListHostEl) {
          this.renderChatsListInto(this.chatsListHostEl, bot)
        }
        input.focus()
      })

      filterBar.appendChild(input)
      filterBar.appendChild(clearBtn)
      frag.appendChild(filterBar)
    }

    const listHost = el('div', 'bf-chat-list-host')
    this.chatsListHostEl = listHost
    this.renderChatsListInto(listHost, bot)
    frag.appendChild(listHost)

    body.replaceChildren(frag)
  }

  private renderChatsListInto(listHost: HTMLElement, bot: FleetBotNode): void {
    const chatsData = this.currentChats
    if (!chatsData) return
    const { msg } = this.cb.getLocaleAndMsg()
    const isCvd = this.cb.isCvdTheme?.() ?? false
    const nowMs = Date.now()

    const selection = selectVisibleBotChats({
      openChats: chatsData.openChats,
      query: this.state.chatsQuery,
      expandedLimit: this.state.chatsExpandedLimit
    })

    const frag = document.createDocumentFragment()

    if (selection.items.length > 0) {
      const openList = el('div', 'bf-chat-list')
      for (const chat of selection.items) {
        openList.appendChild(this.buildBotChatRow(bot, chat, nowMs, msg, isCvd))
      }
      frag.appendChild(openList)

      if (
        !selection.isFiltered &&
        chatsData.openChats.length === 1 &&
        chatsData.openChats[0].home
      ) {
        frag.appendChild(el('p', 'bf-chat-solo-hint', msg.detailChatsOnlyHomeHint))
      }
    } else {
      frag.appendChild(
        el(
          'div',
          'bf-detail-empty bf-chat-empty',
          selection.isFiltered ? msg.detailChatsFilterEmpty : msg.detailChatsEmptyOpen
        )
      )
    }

    if (!selection.isFiltered) {
      const canCollapse =
        this.state.chatsExpandedLimit > BOT_CHAT_INITIAL_LIMIT &&
        chatsData.openChats.length > BOT_CHAT_INITIAL_LIMIT
      if (selection.remainingOpenCount > 0 || canCollapse) {
        const moreRow = el('div', 'bf-chat-more-row')
        if (selection.remainingOpenCount > 0) {
          const moreBtn = el(
            'button',
            'bf-chat-more-btn',
            msg.detailChatsShowMore(selection.remainingOpenCount)
          )
          moreBtn.type = 'button'
          moreBtn.addEventListener('click', () => {
            this.state = {
              ...this.state,
              chatsExpandedLimit: this.state.chatsExpandedLimit + BOT_CHAT_EXPAND_STEP
            }
            this.renderChatsListInto(listHost, bot)
          })
          moreRow.appendChild(moreBtn)
        }
        if (canCollapse) {
          const collapseBtn = el('button', 'bf-chat-collapse-btn', msg.detailChatsCollapse)
          collapseBtn.type = 'button'
          collapseBtn.addEventListener('click', () => {
            this.state = {
              ...this.state,
              chatsExpandedLimit: BOT_CHAT_INITIAL_LIMIT
            }
            this.renderChatsListInto(listHost, bot)
          })
          moreRow.appendChild(collapseBtn)
        }
        frag.appendChild(moreRow)
      }
    }

    // Q2=A: Closed history section — collapsed by default, on-demand includeClosed:true, direct reopen with ↺ (no modal dialog)
    const historySec = el('div', 'bf-chat-history')
    const expanded = this.state.closedHistoryExpanded
    const closedChats = chatsData.closedChats
    const historyLabel =
      this.state.closedHistoryLoaded || closedChats.length > 0
        ? msg.detailChatsHistoryToggleCount(closedChats.length)
        : msg.detailChatsHistoryToggle
    const historyToggle = el(
      'button',
      `bf-chat-history-toggle${expanded ? ' is-expanded' : ''}`,
      `${expanded ? '▾' : '▸'} ${historyLabel}`
    )
    historyToggle.type = 'button'
    historyToggle.setAttribute('aria-expanded', String(expanded))
    historyToggle.addEventListener('click', () => {
      const nextExpanded = !this.state.closedHistoryExpanded
      this.state = {
        ...this.state,
        closedHistoryExpanded: nextExpanded,
        closedHistoryLoading:
          nextExpanded && !this.state.closedHistoryLoaded && Boolean(this.cb.fetchBotChats)
      }
      this.renderChatsListInto(listHost, bot)
      if (nextExpanded && !this.state.closedHistoryLoaded && this.cb.fetchBotChats) {
        this.loadChatsForBot(bot.id, { includeClosed: true, silent: true })
      }
    })
    historySec.appendChild(historyToggle)

    if (expanded) {
      historySec.appendChild(el('p', 'bf-chat-history-hint', msg.detailChatsHistoryHint))
      if (this.state.closedHistoryLoading) {
        const skel = el('div', 'bf-chat-skel-list bf-chat-skel-list--compact')
        skel.setAttribute('aria-busy', 'true')
        for (let i = 0; i < 2; i += 1) {
          const rowSkel = el('div', 'bf-chat-skel-row')
          rowSkel.appendChild(el('span', 'bf-chat-skel-dot'))
          const lines = el('div', 'bf-chat-skel-lines')
          lines.appendChild(el('div', 'bf-chat-skel-title'))
          rowSkel.appendChild(lines)
          skel.appendChild(rowSkel)
        }
        historySec.appendChild(skel)
      } else if (closedChats.length === 0) {
        historySec.appendChild(el('p', 'bf-chat-history-empty', msg.detailChatsHistoryEmpty))
      } else {
        const visibleClosed = closedChats.slice(0, this.state.closedHistoryLimit)
        const remainingClosed = Math.max(0, closedChats.length - visibleClosed.length)
        const closedList = el('div', 'bf-chat-list bf-chat-list--closed')
        for (const chat of visibleClosed) {
          closedList.appendChild(this.buildBotChatRow(bot, chat, nowMs, msg, isCvd))
        }
        historySec.appendChild(closedList)

        const canCollapseClosed =
          this.state.closedHistoryLimit > BOT_CHAT_INITIAL_LIMIT &&
          closedChats.length > BOT_CHAT_INITIAL_LIMIT
        if (remainingClosed > 0 || canCollapseClosed) {
          const closedMoreRow = el('div', 'bf-chat-more-row bf-chat-history-more-row')
          if (remainingClosed > 0) {
            const moreClosedBtn = el(
              'button',
              'bf-chat-more-btn bf-chat-history-more-btn',
              msg.detailChatsHistoryShowMore(remainingClosed)
            )
            moreClosedBtn.type = 'button'
            moreClosedBtn.addEventListener('click', () => {
              this.state = {
                ...this.state,
                closedHistoryLimit: this.state.closedHistoryLimit + BOT_CHAT_EXPAND_STEP
              }
              this.renderChatsListInto(listHost, bot)
            })
            closedMoreRow.appendChild(moreClosedBtn)
          }
          if (canCollapseClosed) {
            const collapseClosedBtn = el(
              'button',
              'bf-chat-collapse-btn bf-chat-history-collapse-btn',
              msg.detailChatsCollapse
            )
            collapseClosedBtn.type = 'button'
            collapseClosedBtn.addEventListener('click', () => {
              this.state = {
                ...this.state,
                closedHistoryLimit: BOT_CHAT_INITIAL_LIMIT
              }
              this.renderChatsListInto(listHost, bot)
            })
            closedMoreRow.appendChild(collapseClosedBtn)
          }
          historySec.appendChild(closedMoreRow)
        }
      }
    }

    frag.appendChild(historySec)
    listHost.replaceChildren(frag)
  }

  private getChatStateCvdGlyph(state: BotChatState): string {
    switch (state) {
      case 'blocked':
        return '▲'
      case 'working':
        return '●'
      case 'waiting':
        return '◆'
      case 'unread':
        return '■'
      case 'ended':
        return '◌'
      case 'idle':
      default:
        return '○'
    }
  }

  private getChatStateLabel(state: BotChatState, msg: UiMessages): string {
    switch (state) {
      case 'blocked':
        return msg.detailChatsStateBlocked
      case 'working':
        return msg.detailChatsStateWorking
      case 'waiting':
        return msg.detailChatsStateWaiting
      case 'unread':
        return msg.detailChatsStateUnread
      case 'ended':
        return msg.detailChatsStateEnded
      case 'idle':
      default:
        return msg.detailChatsStateIdle
    }
  }

  private buildBotChatRow(
    bot: FleetBotNode,
    chat: FleetBotChatItem,
    nowMs: number,
    msg: UiMessages,
    isCvd: boolean
  ): HTMLElement {
    const isOpening = this.state.openingChatId === chat.id
    const row = el(
      'button',
      `bf-chat-row bf-chat-row--${chat.state}${chat.closed ? ' is-closed' : ''}${isOpening ? ' is-opening' : ''}`
    )
    row.type = 'button'
    row.dataset.chatId = chat.id
    if (isOpening) {
      row.setAttribute('aria-busy', 'true')
    }

    // Localize default fallback titles at display layer while preserving src/bot-chats.ts pure-logic contract
    let displayTitle = chat.title
    if (chat.isFallbackTitle) {
      if (chat.title === '主對話') displayTitle = msg.detailChatsSourceHome
      else if (chat.title === '跨 Bot 協作對話') displayTitle = msg.detailChatsFallbackCollab
      else if (chat.title === '未命名對話') displayTitle = msg.detailChatsFallbackUntitled
    }

    const stateLabel = this.getChatStateLabel(chat.state, msg)
    if (chat.closed) {
      row.title = msg.detailChatsHistoryHint
      row.setAttribute('aria-label', `${msg.detailChatsReopenAriaLabel(displayTitle)} (${stateLabel})`)
    } else {
      row.setAttribute('aria-label', `${displayTitle} (${stateLabel})`)
    }

    if (isCvd) {
      const glyph = el(
        'span',
        `bf-chat-cvd-glyph bf-chat-cvd-glyph--${chat.state}`,
        this.getChatStateCvdGlyph(chat.state)
      )
      glyph.setAttribute('aria-hidden', 'true')
      row.appendChild(glyph)
    } else {
      const dot = el('span', `bf-chat-dot bf-chat-dot--${chat.state}`)
      dot.setAttribute('aria-hidden', 'true')
      row.appendChild(dot)
    }

    const mid = el('div', 'bf-chat-mid')
    mid.appendChild(el('span', 'bf-chat-title', displayTitle))

    const rawSourceTag =
      chat.source === 'home'
        ? msg.detailChatsSourceHome
        : chat.source === 'collab'
          ? msg.detailChatsSourceCollab
          : ''
    const sourceTag =
      rawSourceTag && displayTitle.trim() !== rawSourceTag.trim() ? rawSourceTag : ''
    const relTime = formatRelativeTime(chat.lastActivityAt, nowMs, msg)
    const hasMeta = Boolean(sourceTag || chat.summary || relTime)
    if (hasMeta) {
      const meta = el('div', 'bf-chat-meta')
      if (sourceTag) {
        meta.appendChild(el('span', `bf-chat-source bf-chat-source--${chat.source}`, sourceTag))
      }
      if (chat.summary) {
        meta.appendChild(el('span', 'bf-chat-summary', chat.summary))
      }
      if (relTime) {
        meta.appendChild(el('span', 'bf-chat-time bf-tabular-nums', relTime))
      }
      mid.appendChild(meta)
    }
    row.appendChild(mid)

    const arrowGlyph = chat.closed ? '↺' : '↗'
    const arrow = el('span', 'bf-chat-arrow', isOpening ? '…' : arrowGlyph)
    arrow.setAttribute('aria-hidden', 'true')
    row.appendChild(arrow)

    row.addEventListener('click', () => {
      if (hasActiveTextSelection()) return
      void this.activateChatRow(bot, chat, row)
    })
    row.addEventListener('keydown', (e: KeyboardEvent) => {
      if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return
      const rows = Array.from(this.bodyEl?.querySelectorAll<HTMLElement>('.bf-chat-row') ?? [])
      const idx = rows.indexOf(row)
      if (idx < 0) return
      e.preventDefault()
      const nextIdx =
        e.key === 'ArrowDown'
          ? Math.min(rows.length - 1, idx + 1)
          : Math.max(0, idx - 1)
      rows[nextIdx]?.focus()
    })

    return row
  }

  private async activateChatRow(
    bot: FleetBotNode,
    chat: FleetBotChatItem,
    rowEl: HTMLElement
  ): Promise<void> {
    if (this.state.openingChatId !== null) return
    this.state = { ...this.state, openingChatId: chat.id }
    rowEl.setAttribute('aria-busy', 'true')
    rowEl.classList.add('is-opening')
    const arrowEl = rowEl.querySelector<HTMLElement>('.bf-chat-arrow')
    const prevArrow = arrowEl?.textContent ?? (chat.closed ? '↺' : '↗')
    if (arrowEl) arrowEl.textContent = '…'

    try {
      if (this.cb.onFocusBotChat) {
        const res = await this.cb.onFocusBotChat(bot.id, chat.id)
        if (this.state.botId !== bot.id || this.state.phase === 'closed' || this.state.phase === 'closing') {
          return
        }
        this.state = { ...this.state, openingChatId: null }
        if (res && res.ok) {
          // Q1=A: auto-flip back & close detail card after successful jump
          this.close()
          return
        }
      } else {
        this.state = { ...this.state, openingChatId: null }
        this.cb.onFocusBot(bot)
        this.close()
        return
      }
    } catch {
      if (this.state.botId !== bot.id || this.state.phase === 'closed' || this.state.phase === 'closing') {
        return
      }
      this.state = { ...this.state, openingChatId: null }
    }

    if (this.chatsListHostEl && !this.chatsListHostEl.contains(rowEl)) {
      this.renderChatsListInto(this.chatsListHostEl, bot)
      return
    }
    rowEl.removeAttribute('aria-busy')
    rowEl.classList.remove('is-opening')
    if (arrowEl) arrowEl.textContent = prevArrow
  }

  private buildWorkingSection(
    bot: FleetBotNode,
    plan: DetailSectionPlan,
    msg: UiMessages
  ): HTMLElement {
    const sec = el('section', 'bf-detail-section')
    sec.appendChild(el('h3', 'bf-detail-section-title', msg.detailSectionWorking))

    const tasks = plan.workingTasks
    const visible = this.state.expandedWorking
      ? tasks
      : tasks.slice(0, plan.workingInitialLimit)

    const list = el('div', 'bf-detail-list')
    for (const task of visible) {
      const row = el('button', `bf-detail-row bf-detail-row--${task.state}`)
      row.type = 'button'
      if (task.state === 'working') {
        row.appendChild(createGearSvg('bf-detail-row-icon bf-detail-icon--blue'))
      } else if (task.state === 'blocked') {
        row.appendChild(createBellSvg('bf-detail-row-icon bf-detail-icon--amber', false))
      } else if (task.state === 'failed') {
        row.appendChild(createErrorSvg('bf-detail-row-icon bf-detail-icon--error'))
      } else {
        row.appendChild(createHourglassSvg('bf-detail-row-icon bf-detail-icon--waiting', false))
      }

      const textCol = el('div', 'bf-detail-row-text')
      textCol.appendChild(el('span', 'bf-detail-row-title', task.title))
      if (task.sublabel) {
        textCol.appendChild(el('span', 'bf-detail-row-sub', task.sublabel))
      }
      row.appendChild(textCol)
      row.appendChild(el('span', 'bf-detail-row-arrow', '↗'))

      row.addEventListener('click', () => {
        if (hasActiveTextSelection()) return
        if (task.kind === 'worker' && task.workerId) {
          this.cb.onFocusWorker(bot.id, task.workerId)
        } else {
          this.cb.onFocusNeedsYou(bot.id, task.itemUid, task.chatId)
        }
      })
      list.appendChild(row)
    }
    sec.appendChild(list)

    if (tasks.length > plan.workingInitialLimit) {
      const restCount = tasks.length - plan.workingInitialLimit
      const toggle = el(
        'button',
        'bf-detail-expand-btn',
        this.state.expandedWorking ? msg.detailCollapseList : msg.detailExpandMore(restCount)
      )
      toggle.type = 'button'
      toggle.addEventListener('click', () => {
        this.state = { ...this.state, expandedWorking: !this.state.expandedWorking }
        this.renderBody(bot, this.currentDetail)
      })
      sec.appendChild(toggle)
    }

    return sec
  }

  private buildWaitingSection(
    bot: FleetBotNode,
    detail: FleetBotDetail,
    nowMs: number,
    msg: UiMessages
  ): HTMLElement {
    const sec = el('section', 'bf-detail-section')
    sec.appendChild(el('h3', 'bf-detail-section-title', msg.detailSectionWaiting))

    const list = el('div', 'bf-detail-list')
    const outboundPending = detail.peerEdges.filter(
      (e) => e.direction === 'outbound' && e.kind === 'pending'
    )

    if (detail.waitingItems.length > 0) {
      for (const item of detail.waitingItems) {
        list.appendChild(this.buildWaitingItemCard(bot, item, outboundPending, nowMs, msg))
      }
    } else {
      // Pure peer-collab waiting (from orchestration inbox without bot item)
      for (const edge of outboundPending) {
        const peerBot = this.cb.getBotById(edge.peerBotId)
        const synthetic: FleetWaitingDetailItem = {
          uid: `peer-${edge.peerBotId}-${edge.targetChatId ?? ''}`,
          number: null,
          title: edge.topicShort || msg.squadSummaryLeadWaiting(edge.peerBotName),
          waitText: edge.topicShort,
          waitAt: null,
          chatId: edge.targetChatId,
          prLink: null,
          targetPeerBotId: edge.peerBotId,
          targetPeerBotName: edge.peerBotName,
          targetPeerState: peerBot?.state ?? null
        }
        list.appendChild(this.buildWaitingItemCard(bot, synthetic, outboundPending, nowMs, msg))
      }
    }

    sec.appendChild(list)
    return sec
  }

  private buildWaitingItemCard(
    bot: FleetBotNode,
    item: FleetWaitingDetailItem,
    outboundPending: readonly FleetPeerEdge[],
    nowMs: number,
    msg: UiMessages
  ): HTMLElement {
    const card = el('button', 'bf-detail-wait-card')
    card.type = 'button'

    const leftSlot = el('div', 'bf-detail-wait-avatar-wrap')
    const peerBot = item.targetPeerBotId ? this.cb.getBotById(item.targetPeerBotId) : undefined
    if (peerBot) {
      const av = el('div', 'bf-detail-mini-avatar')
      av.dataset.avatarBot = peerBot.id
      this.cb.populateAvatarSlot(av, peerBot)
      leftSlot.appendChild(av)

      const peerState = item.targetPeerState ?? peerBot.state
      const dotTone =
        peerState === 'needs_you'
          ? 'amber'
          : peerState === 'running' || peerState === 'running_needs_you'
            ? 'blue'
            : peerState === 'waiting'
              ? 'waiting'
              : peerState === 'error'
                ? 'error'
                : 'emerald'
      leftSlot.appendChild(el('span', `bf-detail-peer-dot bf-detail-peer-dot--${dotTone}`))
    } else {
      const hgWrap = el('div', 'bf-detail-wait-external-icon')
      hgWrap.appendChild(createHourglassSvg('bf-detail-row-icon bf-detail-icon--waiting', false))
      leftSlot.appendChild(hgWrap)
    }
    card.appendChild(leftSlot)

    const mid = el('div', 'bf-detail-wait-mid')
    const who = item.targetPeerBotName || msg.detailWaitingExternal
    const relTime = formatRelativeTime(item.waitAt, nowMs, msg)
    const metaRow = el('div', 'bf-detail-wait-meta')
    metaRow.appendChild(el('span', 'bf-detail-wait-who', who))
    if (relTime) {
      metaRow.appendChild(el('span', 'bf-detail-wait-time', relTime))
    }
    mid.appendChild(metaRow)

    const topicText = sanitizeDisplayTitle(item.title || item.waitText, who)
    mid.appendChild(el('div', 'bf-detail-wait-topic', topicText))
    card.appendChild(mid)
    card.appendChild(el('span', 'bf-detail-row-arrow', '↗'))

    card.addEventListener('click', () => {
      if (hasActiveTextSelection()) return
      if (item.targetPeerBotId) {
        const edge = outboundPending.find((e) => e.peerBotId === item.targetPeerBotId)
        this.cb.onFocusPeerCollab(
          item.targetPeerBotId,
          edge?.targetChatId ?? item.chatId,
          edge?.topicShort ?? item.title
        )
      } else {
        this.cb.onFocusNeedsYou(bot.id, item.uid, item.chatId)
      }
    })

    return card
  }

  private buildNeedsYouSection(
    bot: FleetBotNode,
    detail: FleetBotDetail,
    msg: UiMessages
  ): HTMLElement {
    const sec = el('section', 'bf-detail-section')
    sec.appendChild(el('h3', 'bf-detail-section-title', msg.detailSectionNeedsYou))

    const list = el('div', 'bf-detail-list')
    for (const ny of detail.needsYouItems.slice(0, 4)) {
      const card = el('div', 'bf-detail-ny-card')
      const content = el('div', 'bf-detail-ny-content')
      content.appendChild(el('div', 'bf-detail-ny-title', sanitizeDisplayTitle(ny.title)))
      if (ny.question) {
        content.appendChild(el('div', 'bf-detail-ny-question', ny.question))
      }
      card.appendChild(content)

      const goBtn = el('button', 'bf-detail-ny-cta', msg.detailGoDecide)
      goBtn.type = 'button'
      goBtn.addEventListener('click', () => {
        this.cb.onFocusNeedsYou(bot.id, ny.uid, ny.chatId)
      })
      card.appendChild(goBtn)
      list.appendChild(card)
    }

    sec.appendChild(list)
    return sec
  }

  private buildCollabSection(
    bot: FleetBotNode,
    detail: FleetBotDetail,
    squadGraph: SquadGraph,
    msg: UiMessages
  ): HTMLElement | null {
    const outbound = detail.peerEdges.filter((e) => e.direction === 'outbound')
    const inbound = detail.peerEdges.filter((e) => e.direction === 'inbound')
    if (outbound.length === 0 && inbound.length === 0) return null

    const sec = el('section', 'bf-detail-section')

    // Lead Bot -> Helper Bot avatar capsules + [Open Squad View ✦]
    if (outbound.length > 0) {
      sec.appendChild(el('h3', 'bf-detail-section-title', msg.detailSectionCollabLead))
      const chips = el('div', 'bf-detail-helper-chips')
      const seenHelpers = new Set<string>()
      for (const edge of outbound) {
        if (seenHelpers.has(edge.peerBotId)) continue
        seenHelpers.add(edge.peerBotId)
        const helperBot = this.cb.getBotById(edge.peerBotId)
        const chip = el('button', `bf-detail-helper-chip${edge.kind === 'pending' ? ' is-pending' : ''}`)
        chip.type = 'button'
        if (helperBot) {
          const av = el('span', 'bf-detail-chip-avatar')
          av.dataset.avatarBot = helperBot.id
          this.cb.populateAvatarSlot(av, helperBot)
          chip.appendChild(av)
        }
        chip.appendChild(el('span', 'bf-detail-chip-name', shortenPeerBotName(edge.peerBotName)))
        chip.addEventListener('click', () => {
          this.cb.onFocusPeerCollab(edge.peerBotId, edge.targetChatId, edge.topicShort)
        })
        chips.appendChild(chip)
      }
      sec.appendChild(chips)
    }

    // Helper Bot -> Many-to-many Lead Bot support list with dedicated Lead squad color bars!
    if (inbound.length > 0) {
      sec.appendChild(el('h3', 'bf-detail-section-title', msg.detailSectionCollabHelper))
      const list = el('div', 'bf-detail-list')
      const isCvd = this.cb.isCvdTheme?.() ?? false
      for (const edge of inbound.slice(0, 6)) {
        const leadBot = this.cb.getBotById(edge.peerBotId)
        const slot: SquadColorSlot = squadGraph.leadColorSlotById.get(edge.peerBotId) ?? 0
        const row = el('button', 'bf-detail-lead-row')
        row.type = 'button'

        if (isCvd) {
          row.appendChild(
            el(
              'span',
              `bf-squad-cvd-glyph bf-squad-fg--${slot}`,
              `${SQUAD_CVD_SHAPES[slot]} ${SQUAD_CVD_TAGS[slot]}`
            )
          )
        } else {
          row.appendChild(el('span', `bf-squad-pill-dot bf-squad-dot--${slot}`))
        }
        if (leadBot) {
          const av = el('span', 'bf-detail-mini-avatar')
          av.dataset.avatarBot = leadBot.id
          this.cb.populateAvatarSlot(av, leadBot)
          row.appendChild(av)
        }
        const info = el('div', 'bf-detail-row-text')
        info.appendChild(el('span', 'bf-detail-row-title', edge.peerBotName))
        if (edge.topicShort) {
          info.appendChild(el('span', 'bf-detail-row-sub', edge.topicShort))
        }
        row.appendChild(info)
        row.appendChild(el('span', 'bf-detail-row-arrow', '↗'))
        row.addEventListener('click', () => {
          if (hasActiveTextSelection()) return
          this.cb.onFocusPeerCollab(bot.id, edge.targetChatId, edge.topicShort)
        })
        list.appendChild(row)
      }
      sec.appendChild(list)
    }

    return sec
  }

  private buildPlannedSection(
    bot: FleetBotNode,
    detail: FleetBotDetail,
    plan: DetailSectionPlan,
    msg: UiMessages
  ): HTMLElement {
    const sec = el('section', 'bf-detail-section')
    sec.appendChild(el('h3', 'bf-detail-section-title', msg.detailSectionPlanned))

    const items = detail.plannedItems
    const visible = this.state.expandedPlanned
      ? items
      : items.slice(0, plan.plannedInitialLimit)

    const list = el('div', 'bf-detail-list')
    for (const item of visible) {
      const row = el('button', 'bf-detail-row bf-detail-row--planned')
      row.type = 'button'
      row.appendChild(createPlannedSvg('bf-detail-row-icon bf-detail-icon--planned'))
      const textCol = el('div', 'bf-detail-row-text')
      textCol.appendChild(el('span', 'bf-detail-row-title', sanitizeDisplayTitle(item.title)))
      row.appendChild(textCol)
      row.addEventListener('click', () => {
        if (hasActiveTextSelection()) return
        if (item.chatId) {
          this.cb.onFocusNeedsYou(bot.id, item.uid, item.chatId)
        } else {
          this.cb.onFocusBot(bot)
        }
      })
      list.appendChild(row)
    }
    sec.appendChild(list)

    if (items.length > plan.plannedInitialLimit) {
      const rest = items.length - plan.plannedInitialLimit
      const toggle = el(
        'button',
        'bf-detail-expand-btn',
        this.state.expandedPlanned ? msg.detailCollapseList : msg.detailExpandMore(rest)
      )
      toggle.type = 'button'
      toggle.addEventListener('click', () => {
        this.state = { ...this.state, expandedPlanned: !this.state.expandedPlanned }
        this.renderBody(bot, this.currentDetail)
      })
      sec.appendChild(toggle)
    }

    return sec
  }

  private buildRecentCompletedSection(
    bot: FleetBotNode,
    detail: FleetBotDetail,
    nowMs: number,
    msg: UiMessages
  ): HTMLElement | null {
    const items = (detail.recentCompletions ?? []).slice(0, 5)
    if (items.length === 0) return null

    const sec = el('section', 'bf-detail-section bf-detail-section--recent')
    sec.appendChild(el('h3', 'bf-detail-section-title', msg.detailSectionRecentCompleted))

    const list = el('div', 'bf-detail-list')
    const isCvd = this.cb.isCvdTheme?.() ?? false
    for (const item of items) {
      const isUnread = item.readAt === null
      const rowWrap = el(
        'div',
        `bf-detail-recent-item${isUnread ? ' is-unread' : ' is-read'}`
      )
      const rowBtn = el('button', 'bf-detail-row bf-detail-row--recent')
      rowBtn.type = 'button'

      if (isCvd) {
        rowBtn.appendChild(
          el(
            'span',
            `bf-detail-recent-glyph${isUnread ? ' is-unread' : ' is-read'}`,
            '✓'
          )
        )
      } else {
        rowBtn.appendChild(
          el('span', `bf-detail-recent-dot${isUnread ? ' is-unread' : ' is-read'}`)
        )
      }

      const textCol = el('div', 'bf-detail-row-text')
      const summary = sanitizeDisplayTitle(item.summary, msg.receiptFallbackSummary)
      textCol.appendChild(el('span', 'bf-detail-row-title', summary))
      const rel = formatRelativeTime(item.completedAt, nowMs, msg)
      if (rel) {
        textCol.appendChild(el('span', 'bf-detail-row-sub bf-tabular-nums', rel))
      }
      rowBtn.appendChild(textCol)
      rowBtn.appendChild(el('span', 'bf-detail-row-arrow', '↗'))
      rowBtn.addEventListener('click', () => {
        if (hasActiveTextSelection()) return
        if (this.cb.onFocusCompletion) {
          this.cb.onFocusCompletion(item.id)
        } else {
          this.cb.onFocusBot(bot)
        }
      })
      rowWrap.appendChild(rowBtn)

      if (item.prLink && this.cb.onOpenExternalPr) {
        const prUrl = item.prLink.url
        const prBtn = el('button', 'bf-pr-chip bf-detail-recent-pr', `${item.prLink.label} ↗`)
        prBtn.type = 'button'
        prBtn.addEventListener('click', (e) => {
          e.stopPropagation()
          this.cb.onOpenExternalPr?.(prUrl, item.id)
        })
        rowWrap.appendChild(prBtn)
      }
      list.appendChild(rowWrap)
    }

    sec.appendChild(list)
    return sec
  }

  private renderFooter(bot: FleetBotNode, detail: FleetBotDetail | null): void {
    const footer = this.footerEl
    if (!footer) return
    const { msg } = this.cb.getLocaleAndMsg()
    const edges = detail?.peerEdges ?? bot.peerEdges
    const hasActiveCollab = edges.some((e) => e.kind === 'pending') || edges.length > 0

    footer.className = `bf-detail-footer${hasActiveCollab ? ' has-squad-cta' : ''}`
    const frag = document.createDocumentFragment()

    if (hasActiveCollab) {
      const squadGraph = this.cb.getSquadGraph()
      const targetLeadId =
        squadGraph.squadByLeadId.has(bot.id)
          ? bot.id
          : squadGraph.primaryLeadByHelperId.get(bot.id) ??
            edges.find((e) => e.direction === 'inbound')?.peerBotId ??
            bot.id

      const squadBtn = el('button', 'bf-detail-cta-secondary', msg.detailCtaSquad)
      squadBtn.type = 'button'
      squadBtn.addEventListener('click', () => {
        this.close()
        this.cb.onOpenSquadView(targetLeadId)
      })
      frag.appendChild(squadBtn)
    }

    const homeBtn = el('button', 'bf-detail-cta-primary', msg.detailCtaHomeChat)
    homeBtn.type = 'button'
    homeBtn.addEventListener('click', () => {
      this.cb.onFocusBot(bot)
    })
    frag.appendChild(homeBtn)

    footer.replaceChildren(frag)
  }
}
