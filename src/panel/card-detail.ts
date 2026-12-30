import {
  type BotChatCloseRefusal,
  type BotChatCloseRefusalCategory,
  type BotChatState,
  type BotState,
  type FleetBotChatItem,
  type FleetBotChatsResponse,
  type FleetBotDetail,
  type FleetBotNode,
  type FleetCloseBotChatsResponse,
  type FleetGroup,
  type FleetPeerEdge,
  type FleetWaitingDetailItem,
  type FocusResult
} from '../protocol.ts'
import {
  BOT_CHAT_EXPAND_STEP,
  BOT_CHAT_FILTER_THRESHOLD,
  BOT_CHAT_INITIAL_LIMIT,
  classifyBotChatCloseRefusal,
  isBotChatClosable,
  selectIdleChatsForBatchClose,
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
  type NeedsYouReplyItemRef,
  type NeedsYouReplyStore,
  createNeedsYouReceiptElement
} from './needs-you-reply.ts'
import {
  type SquadColorSlot,
  type SquadGraph,
  SQUAD_CVD_SHAPES,
  SQUAD_CVD_TAGS
} from './squad-stage.ts'
import {
  createAlertTriangleSvg,
  createBellSvg,
  createBroomCleanSvg,
  createChatBubbleSvg,
  createCheckSvg,
  createGearSvg,
  createHistoryUndoSvg,
  createHomeChatSvg,
  createHourglassSvg,
  createInfoCircleSvg,
  createLockSvg,
  createPlannedSvg,
  createReplyAssistSvg,
  createStandbyIconSvg,
  createWindowsStackSvg
} from './svg-icons.ts'

export const DETAIL_SKELETON_DELAY_MS = 180
export const DETAIL_SKELETON_MIN_HOLD_MS = 220
export const DETAIL_FEEDBACK_SUCCESS_MS = 6_000
export const DETAIL_FEEDBACK_WARNING_MS = 8_000
export const DETAIL_REFUSAL_FLASH_MS = 180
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
  roleExpanded: boolean
  chatsLoadState: 'idle' | 'loading' | 'loaded' | 'error'
  chatsSkeletonVisible: boolean
  chatsExpandedLimit: number
  chatsQuery: string
  closedHistoryExpanded: boolean
  closedHistoryLoaded: boolean
  closedHistoryLoading: boolean
  closedHistoryLimit: number
  openingChatId: string | null
  closingChatIds: string[]
  batchConfirmOpen: boolean
  batchClosing: boolean
  flashingRefusedChatIds: string[]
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
    roleExpanded: false,
    chatsLoadState: 'idle',
    chatsSkeletonVisible: false,
    chatsExpandedLimit: BOT_CHAT_INITIAL_LIMIT,
    chatsQuery: '',
    closedHistoryExpanded: false,
    closedHistoryLoaded: false,
    closedHistoryLoading: false,
    closedHistoryLimit: BOT_CHAT_INITIAL_LIMIT,
    openingChatId: null,
    closingChatIds: [],
    batchConfirmOpen: false,
    batchClosing: false,
    flashingRefusedChatIds: []
  }
}

export function computeDetailCardRect(
  viewportW: number,
  viewportH: number,
  expandedReply = false
): Rect {
  const safeW = Math.max(240, Math.floor(viewportW))
  const safeH = Math.max(280, Math.floor(viewportH))
  const maxW = expandedReply ? (safeW >= 560 ? 388 : 300) : 304
  const w = Math.min(Math.max(200, safeW - 28), maxW)
  const h = Math.min(Math.max(240, safeH - 24), 560)
  const centeredY = Math.round((safeH - h) / 2)
  return {
    x: Math.round((safeW - w) / 2),
    y: Math.max(12, centeredY),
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
 * Reorders the 3-column Stat Strip to match Body urgency:
 * Col 1: Needs you | Col 2: Working | Col 3: Waiting or Planned.
 */
export function orderDetailStatStripByUrgency(
  stats: readonly [DetailStatCell, DetailStatCell, DetailStatCell]
): [DetailStatCell, DetailStatCell, DetailStatCell] {
  const needsYou = stats.find((c) => c.key === 'needs_you') ?? stats[2]
  const working = stats.find((c) => c.key === 'working') ?? stats[0]
  const secondary = stats.find((c) => c.key === 'waiting' || c.key === 'planned') ?? stats[1]
  return [needsYou, working, secondary]
}

/**
 * Collapses the 2-line role summary to 1 line (expandable on click) when >= 3 active tasks exist.
 */
export function shouldCollapseDetailRole(
  detail: FleetBotDetail | null,
  bot: FleetBotNode | null
): boolean {
  if (detail) {
    const workingCount = buildWorkingTasks(detail, bot).length
    const totalActive = workingCount + detail.needsYouItems.length + detail.waitingItems.length
    return totalActive >= 3
  }
  if (!bot) return false
  const totalActive =
    Math.max(bot.inProgressCount, bot.runningWorkerCount) + bot.needsYouCount + bot.waitingCount
  return totalActive >= 3
}

interface CapturedDetailFocus {
  selector: string
  attrKey?: string
  attrVal?: string
  childClass?: string
  selectionStart?: number | null
  selectionEnd?: number | null
}

function escapeAttrSelector(val: string): string {
  return val.replace(/["\\]/g, '\\$&')
}

export function captureDetailFocusTarget(
  backFaceEl: HTMLElement | null,
  activeEl: unknown
): CapturedDetailFocus | null {
  if (!backFaceEl || !activeEl || typeof activeEl !== 'object') return null
  if (typeof backFaceEl.contains === 'function' && !backFaceEl.contains(activeEl as Node)) {
    return null
  }
  if (activeEl === backFaceEl) {
    return { selector: '__back_face__' }
  }
  const elem = activeEl as HTMLElement
  const getAttr = (k: string): string | null =>
    typeof elem.getAttribute === 'function' ? elem.getAttribute(k) : null

  const tab = getAttr('data-detail-tab') ?? elem.dataset?.detailTab
  if (tab) {
    return {
      selector: `[data-detail-tab="${escapeAttrSelector(tab)}"]`,
      attrKey: 'data-detail-tab',
      attrVal: tab
    }
  }
  const workerId = getAttr('data-worker-id') ?? elem.dataset?.workerId
  if (workerId) {
    return {
      selector: `[data-worker-id="${escapeAttrSelector(workerId)}"]`,
      attrKey: 'data-worker-id',
      attrVal: workerId
    }
  }
  const itemUid = getAttr('data-item-uid') ?? elem.dataset?.itemUid
  if (itemUid) {
    return {
      selector: `[data-item-uid="${escapeAttrSelector(itemUid)}"]`,
      attrKey: 'data-item-uid',
      attrVal: itemUid
    }
  }
  const chatRow =
    typeof elem.closest === 'function'
      ? (elem.closest('[data-chat-id]') as HTMLElement | null)
      : (elem as unknown as { parent?: HTMLElement | null }).parent?.dataset?.chatId
        ? ((elem as unknown as { parent?: HTMLElement | null }).parent ?? null)
        : null
  const chatId = chatRow?.getAttribute?.('data-chat-id') ?? chatRow?.dataset?.chatId ?? getAttr('data-chat-id') ?? elem.dataset?.chatId
  if (chatId) {
    const isClose = elem.classList?.contains?.('bf-chat-close-btn')
    const childClass = isClose ? 'bf-chat-close-btn' : 'bf-chat-main'
    return {
      selector: `[data-chat-id="${escapeAttrSelector(chatId)}"] .${childClass}`,
      attrKey: 'data-chat-id',
      attrVal: chatId,
      childClass
    }
  }
  if (getAttr('data-detail-role-toggle') === '1' || elem.dataset?.detailRoleToggle === '1') {
    return { selector: '.bf-detail-role', attrKey: 'data-detail-role-toggle', attrVal: '1' }
  }

  const singleClasses = [
    'bf-chat-filter-input',
    'bf-chat-cleanup-btn',
    'bf-chat-history-toggle',
    'bf-detail-flip-btn',
    'bf-detail-cta-primary',
    'bf-detail-cta-secondary',
    'bf-detail-retry-btn'
  ]
  for (const cls of singleClasses) {
    if (elem.classList?.contains?.(cls)) {
      const captured: CapturedDetailFocus = { selector: `.${cls}` }
      if (cls === 'bf-chat-filter-input' && 'selectionStart' in elem) {
        const inp = elem as HTMLInputElement
        captured.selectionStart = inp.selectionStart
        captured.selectionEnd = inp.selectionEnd
      }
      return captured
    }
  }

  return null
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
  _bot: FleetBotNode,
  group: FleetGroup | undefined,
  locale: LocaleCode
): string[] {
  const pills: string[] = []
  if (group && !group.isSystemDefault) {
    const groupName = getLocalizedGroupName(group, locale).trim()
    if (groupName) pills.push(groupName)
  }
  return pills.slice(0, 1)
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
    'textarea:not([disabled])',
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
  onCloseBotChats?: (
    botId: string,
    chatIds: string[],
    includeClosed?: boolean
  ) => Promise<FleetCloseBotChatsResponse>
  populateAvatarSlot: (slot: HTMLElement, bot: FleetBotNode) => void
  onFocusBot: (bot: FleetBotNode) => FocusResult | void | Promise<FocusResult | void>
  onFocusBotChat?: (
    botId: string,
    chatId: string,
    options?: { focus?: boolean }
  ) => Promise<FocusResult | void>
  onFocusWorker: (botId: string, workerId: string) => FocusResult | void | Promise<FocusResult | void>
  onFocusNeedsYou: (
    botId: string,
    itemUid?: string,
    chatId?: string | null
  ) => FocusResult | void | Promise<FocusResult | void>
  onFocusPeerCollab: (
    helperBotId: string,
    targetChatId?: string | null,
    topicShort?: string | null
  ) => FocusResult | void | Promise<FocusResult | void>
  onFocusCompletion?: (completionId: string) => FocusResult | void | Promise<FocusResult | void>
  onOpenExternalPr?: (url: string, completionId?: string) => void
  onOpenSquadView?: (leadBotId: string) => void
  onChatsCountUpdated?: (botId: string, openTotal: number) => void
  findOriginCardElement: (botId: string) => HTMLElement | null
  nyReplyStore?: NeedsYouReplyStore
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
  private bodyScrollFadeEl: HTMLElement | null = null
  private feedbackHostEl: HTMLElement | null = null
  private footerEl: HTMLElement | null = null
  private chatsListHostEl: HTMLElement | null = null
  private pendingSilentDetailApply: (() => void) | null = null
  private pendingSilentChatsApply: (() => void) | null = null
  private selectionDeferredCleanup: (() => void) | null = null

  private activeFeedback: {
    botId: string
    kind: 'success' | 'warning' | 'error'
    role: 'status' | 'alert'
    text: string
    tooltip?: string
    undoChatId?: string
    showViewHistory?: boolean
    refusedDetails?: Array<{
      id: string
      title: string
      reasonLabel: string
      rawReason: string
      isOther: boolean
    }>
    reasonsExpanded?: boolean
    durationMs: number
  } | null = null
  private feedbackTimer: ReturnType<typeof setTimeout> | null = null
  private feedbackPaused = false
  private flashClearTimer: ReturnType<typeof setTimeout> | null = null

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
  private needsYouExpanded = false
  private unsubscribeNyStore: (() => void) | null = null
  private lastNySurfaceSig = ''

  constructor(host: HTMLElement, callbacks: CardDetailCallbacks) {
    this.host = host
    this.cb = callbacks
    if (callbacks.nyReplyStore) {
      this.unsubscribeNyStore = callbacks.nyReplyStore.subscribe(() => {
        if (this.state.phase === 'closed' || this.state.phase === 'closing' || !this.state.botId) {
          return
        }
        const sig = callbacks.nyReplyStore!.getSurfaceRenderSig('drawer')
        if (sig === this.lastNySurfaceSig) return
        this.lastNySurfaceSig = sig
        this.syncDrawerRect()
        if (this.state.activeTab === 'tasks') {
          this.syncDrawerNeedsYouInPlace()
        }
      })
    }
  }

  dispose(): void {
    this.unsubscribeNyStore?.()
    this.unsubscribeNyStore = null
    this.clearTimers()
    this.forceUnmountImmediate()
  }

  private syncDrawerNeedsYouInPlace(): void {
    const nyStore = this.cb.nyReplyStore
    if (!nyStore || !this.bodyEl || !this.state.botId) return
    const bot = this.cb.getBotById(this.state.botId)
    const detail = this.currentDetail
    if (!bot || !detail) return
    const { msg } = this.cb.getLocaleAndMsg()
    const nyByNum = new Map<number, (typeof detail.needsYouItems)[number]>()
    for (const item of detail.needsYouItems) {
      if (item.number !== null) nyByNum.set(item.number, item)
    }

    const cards = Array.from(
      this.bodyEl.querySelectorAll<HTMLElement>('.bf-detail-ny-card[data-ny-item-num]')
    )
    for (const card of cards) {
      const numRaw = card.dataset.nyItemNum
      if (!numRaw) continue
      const nyNumber = Number(numRaw)
      if (!Number.isInteger(nyNumber)) continue
      const ny = nyByNum.get(nyNumber)
      if (!ny) continue

      const nyEntry = nyStore.getEntry(bot.id, nyNumber)
      const isDispatched = Boolean(nyEntry && nyEntry.phase === 'dispatched_waiting')
      const isOpen = nyStore.isOpen('drawer', bot.id, nyNumber)
      const hasDraft = nyStore.hasDraft(bot.id, nyNumber)

      card.classList.toggle('is-dispatched', isDispatched)

      const toggleBtn = card.querySelector<HTMLButtonElement>(`[data-ny-toggle="${nyNumber}"]`)
      if (toggleBtn) {
        toggleBtn.setAttribute('aria-expanded', String(isOpen))
        toggleBtn.title = isOpen ? msg.nyReplyCollapseTooltip : msg.nyReplyExpandTooltip
        const titleRow = toggleBtn.querySelector<HTMLElement>('.bf-detail-ny-title')
        const existingDot = titleRow?.querySelector<HTMLElement>('.bf-ny-draft-dot')
        if (hasDraft && !isOpen) {
          if (titleRow && !existingDot) {
            const dot = el('span', 'bf-ny-draft-dot')
            dot.title = msg.nyReplyDraftIndicatorTooltip
            titleRow.appendChild(dot)
          }
        } else if (existingDot) {
          existingDot.remove()
        }
      }

      const nyRef: NeedsYouReplyItemRef = {
        botId: bot.id,
        itemNumber: nyNumber,
        itemUid: ny.uid,
        title: ny.title,
        question: ny.question,
        chatId: ny.chatId
      }

      const existingPanel = card.querySelector<HTMLElement>(`[data-ny-reply-panel="${nyNumber}"]`)
      const existingReceipt = card.querySelector<HTMLElement>(`[data-ny-receipt="${nyNumber}"]`)

      if (isOpen) {
        if (existingReceipt && (!existingPanel || !existingPanel.contains(existingReceipt))) {
          existingReceipt.remove()
        }
        const panel = nyStore.getOrCreatePanel('drawer', nyRef, msg, {
          showNativeJumpInFooter: false,
          hideReceiptNativeJump: true,
          onFocusNative: () => {
            void this.runTaskFocusAndClose(() =>
              this.cb.onFocusNeedsYou(bot.id, ny.uid, nyEntry?.detail?.chatId ?? ny.chatId)
            )
          }
        })
        if (panel.el.parentElement !== card) {
          card.appendChild(panel.el)
        }
      } else {
        if (existingPanel) existingPanel.remove()
        if (isDispatched && nyEntry) {
          if (existingReceipt) existingReceipt.remove()
          card.appendChild(
            createNeedsYouReceiptElement({
              entry: nyEntry,
              msg,
              hideNativeJump: true,
              onFocusNative: () => {
                void this.runTaskFocusAndClose(() =>
                  this.cb.onFocusNeedsYou(bot.id, ny.uid, nyEntry.detail?.chatId ?? ny.chatId)
                )
              },
              onToggleRefresh: () => nyStore.toggle('drawer', nyRef)
            })
          )
        } else if (existingReceipt) {
          existingReceipt.remove()
        }
      }
    }
    this.syncBodyScrollFade()
  }

  private hasExpandedReplyInDrawer(): boolean {
    const nyStore = this.cb.nyReplyStore
    if (!nyStore || !this.state.botId || this.state.activeTab !== 'tasks') return false
    const openKey = nyStore.getOpenKey('drawer')
    return Boolean(openKey && openKey.startsWith(`${this.state.botId}:`))
  }

  private syncDrawerRect(): void {
    if (this.state.phase === 'closed' || !this.flightEl) return
    const { width, height } = this.cb.getViewportSize()
    const rect = computeDetailCardRect(width, height, this.hasExpandedReplyInDrawer())
    this.flightEl.style.left = `${rect.x}px`
    this.flightEl.style.top = `${rect.y}px`
    this.flightEl.style.width = `${rect.w}px`
    this.flightEl.style.height = `${rect.h}px`
    this.syncBodyScrollFade()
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

  private pendingFocusFirstNeedsYouCta = false

  /**
   * Opens the 3D FLIP detail modal for `bot` from `originEl` with 0ms delay.
   */
  open(
    bot: FleetBotNode,
    originEl: HTMLElement | null,
    options?: { initialTab?: DetailTabKey; focusFirstNeedsYouCta?: boolean }
  ): void {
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

    const initialTab: DetailTabKey = options?.initialTab ?? 'tasks'
    this.pendingFocusFirstNeedsYouCta = Boolean(options?.focusFirstNeedsYouCta)

    this.state = {
      ...createInitialDetailState(),
      phase: 'opening',
      botId: bot.id,
      activeTab: initialTab,
      userPickedTab: Boolean(options?.initialTab),
      loadState: 'loading',
      chatsLoadState: this.cb.fetchBotChats ? 'loading' : 'idle'
    }
    this.currentDetail = null
    this.currentChats = null
    this.chatsListHostEl = null
    this.needsYouExpanded = false
    this.lastNySurfaceSig = this.cb.nyReplyStore?.getSurfaceRenderSig('drawer') ?? ''

    this.mountModalDom(bot)
    this.startOpenAnimation()
    this.loadDetailForBot(bot.id, false)
    if (this.cb.fetchBotChats) {
      this.loadChatsForBot(bot.id, { includeClosed: false, silent: false })
    }
  }

  /**
   * Closes the flat detail sheet and restores focus to the trigger control.
   */
  close(): void {
    if (this.state.phase === 'closed' || this.state.phase === 'closing') return
    this.clearTimers()
    this.state = { ...this.state, phase: 'closing' }

    const botId = this.state.botId
    const liveCard = botId ? this.cb.findOriginCardElement(botId) : null
    if (liveCard) {
      this.returnFocusEl = liveCard
    }

    const overlay = this.overlayEl
    const flight = this.flightEl
    if (!overlay || !flight) {
      this.finishCloseCleanup()
      return
    }

    const reduced = this.cb.prefersReducedMotion()
    this.ghostEl?.classList.remove('is-ghost-slot')
    overlay.classList.remove('is-open', 'is-content-ready')
    overlay.classList.add(reduced ? 'is-closing-reduced' : 'is-closing')

    if (reduced) {
      this.closeTimer = setTimeout(() => this.finishCloseCleanup(), REDUCED_CLOSE_DURATION_MS + 20)
      return
    }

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
      if (te.target !== flight) return
      if (te.propertyName && te.propertyName !== 'transform' && te.propertyName !== 'opacity') return
      complete()
    }
    this.setTransitionListener(flight, onCloseTransitionEnd)
    this.closeTimer = setTimeout(complete, 220)
  }

  private async runTaskFocusAndClose(
    invoke: () => FocusResult | void | Promise<FocusResult | void>
  ): Promise<void> {
    const originOverlay = this.overlayEl
    if (!originOverlay) return
    try {
      const res = await invoke()
      if (
        this.overlayEl !== originOverlay ||
        this.state.phase === 'closed' ||
        this.state.phase === 'closing'
      ) {
        return
      }
      if (res && typeof res === 'object' && 'ok' in res && res.ok === false) {
        return
      }
      this.close()
    } catch {
      // Keep drawer open if invocation throws
    }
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
    const canSilentRefreshChats =
      this.state.activeTab === 'chats' &&
      Boolean(this.cb.fetchBotChats) &&
      this.state.openingChatId === null &&
      this.state.closingChatIds.length === 0 &&
      !this.state.batchClosing &&
      !this.state.batchConfirmOpen
    if (canSilentRefreshChats) {
      this.loadChatsForBot(bot.id, {
        includeClosed: this.state.closedHistoryExpanded,
        silent: true
      })
    }
  }

  /**
   * Repositions centered modal smoothly if sidebar resizes while open.
   */
  onViewportResized(): void {
    this.syncDrawerRect()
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
      if (this.state.activeTab === 'chats' && this.state.batchConfirmOpen) {
        this.state = { ...this.state, batchConfirmOpen: false }
        const bot = this.state.botId ? this.cb.getBotById(this.state.botId) : undefined
        if (bot && this.chatsListHostEl) {
          this.renderChatsListInto(this.chatsListHostEl, bot)
        }
        const cleanupBtn = this.bodyEl?.querySelector<HTMLElement>('.bf-chat-cleanup-btn')
        ;(cleanupBtn ?? this.backFaceEl)?.focus()
        return true
      }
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
    if (this.feedbackTimer) {
      clearTimeout(this.feedbackTimer)
      this.feedbackTimer = null
    }
    if (this.flashClearTimer) {
      clearTimeout(this.flashClearTimer)
      this.flashClearTimer = null
    }
    if (this.openRafId !== null) {
      if (typeof cancelAnimationFrame === 'function') {
        cancelAnimationFrame(this.openRafId)
      }
      this.openRafId = null
    }
    this.clearSelectionDeferral()
  }

  private clearSelectionDeferral(): void {
    if (this.selectionDeferredCleanup) {
      this.selectionDeferredCleanup()
      this.selectionDeferredCleanup = null
    }
    this.pendingSilentDetailApply = null
    this.pendingSilentChatsApply = null
  }

  private restoreCapturedFocus(captured: CapturedDetailFocus | null): void {
    if (!captured || !this.backFaceEl) return
    const focusEl = (elTarget: HTMLElement | null) => {
      if (!elTarget || typeof elTarget.focus !== 'function') return
      try {
        elTarget.focus({ preventScroll: true })
      } catch {
        elTarget.focus()
      }
      if (
        captured.selectionStart !== undefined &&
        captured.selectionStart !== null &&
        'setSelectionRange' in elTarget &&
        typeof (elTarget as HTMLInputElement).setSelectionRange === 'function'
      ) {
        try {
          ;(elTarget as HTMLInputElement).setSelectionRange(
            captured.selectionStart,
            captured.selectionEnd ?? captured.selectionStart
          )
        } catch {
          // ignore
        }
      }
    }

    if (captured.selector === '__back_face__') {
      focusEl(this.backFaceEl)
      return
    }

    let target: HTMLElement | null = null
    try {
      target = this.backFaceEl.querySelector<HTMLElement>(captured.selector)
    } catch {
      target = null
    }

    // Fallback walk for lightweight DOM shims that only support class selectors
    if (!target && captured.attrKey && captured.attrVal) {
      const visit = (node: HTMLElement): HTMLElement | null => {
        const attrVal =
          node.getAttribute?.(captured.attrKey!) ??
          (captured.attrKey === 'data-detail-tab'
            ? node.dataset?.detailTab
            : captured.attrKey === 'data-worker-id'
              ? node.dataset?.workerId
              : captured.attrKey === 'data-item-uid'
                ? node.dataset?.itemUid
                : captured.attrKey === 'data-chat-id'
                  ? node.dataset?.chatId
                  : undefined)
        if (attrVal === captured.attrVal) {
          if (captured.childClass) {
            return node.querySelector<HTMLElement>(`.${captured.childClass}`) ?? node
          }
          return node
        }
        const children = Array.from((node as unknown as { children?: Iterable<HTMLElement> }).children ?? [])
        for (const ch of children) {
          const found = visit(ch)
          if (found) return found
        }
        return null
      }
      target = visit(this.backFaceEl)
    }

    focusEl(target ?? this.backFaceEl)
  }

  private runWithFocusPreservation(fn: () => void): void {
    const active = typeof document !== 'undefined' ? document.activeElement : null
    const hadFocusInside = Boolean(
      active &&
        this.backFaceEl &&
        typeof this.backFaceEl.contains === 'function' &&
        this.backFaceEl.contains(active as Node)
    )
    const captured = captureDetailFocusTarget(this.backFaceEl, active)
    fn()
    const afterActive = typeof document !== 'undefined' ? document.activeElement : null
    const focusLost =
      !afterActive ||
      Boolean(
        this.backFaceEl &&
          typeof this.backFaceEl.contains === 'function' &&
          !this.backFaceEl.contains(afterActive)
      )
    if (captured) {
      if (focusLost || captured.selector !== '__back_face__') {
        this.restoreCapturedFocus(captured)
      }
    } else if (hadFocusInside && focusLost && this.backFaceEl) {
      try {
        this.backFaceEl.focus({ preventScroll: true })
      } catch {
        this.backFaceEl.focus()
      }
    }
  }

  private runOrDeferSilentRefresh(kind: 'detail' | 'chats', apply: () => void): void {
    if (!hasActiveTextSelection()) {
      this.runWithFocusPreservation(apply)
      return
    }
    if (kind === 'detail') {
      this.pendingSilentDetailApply = apply
    } else {
      this.pendingSilentChatsApply = apply
    }
    if (this.selectionDeferredCleanup) return
    if (typeof document === 'undefined' || typeof document.addEventListener !== 'function') return

    const tryFlush = () => {
      if (hasActiveTextSelection()) return
      const detailFn = this.pendingSilentDetailApply
      const chatsFn = this.pendingSilentChatsApply
      this.clearSelectionDeferral()
      if (detailFn) this.runWithFocusPreservation(detailFn)
      if (chatsFn) this.runWithFocusPreservation(chatsFn)
    }
    document.addEventListener('selectionchange', tryFlush)
    document.addEventListener('pointerup', tryFlush)
    this.selectionDeferredCleanup = () => {
      document.removeEventListener('selectionchange', tryFlush)
      document.removeEventListener('pointerup', tryFlush)
    }
  }

  private syncBodyScrollFade(): void {
    const update = () => {
      const body = this.bodyEl
      const fade = this.bodyScrollFadeEl
      if (!body || !fade) return
      const scrollH = typeof body.scrollHeight === 'number' ? body.scrollHeight : 0
      const clientH = typeof body.clientHeight === 'number' ? body.clientHeight : 0
      const scrollT = typeof body.scrollTop === 'number' ? body.scrollTop : 0
      const hasMoreBelow = scrollH > clientH + 2 && scrollT + clientH < scrollH - 2
      fade.classList.toggle('is-visible', hasMoreBelow)
    }
    update()
    if (typeof requestAnimationFrame === 'function') {
      requestAnimationFrame(update)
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
    this.bodyScrollFadeEl = null
    this.feedbackHostEl = null
    this.footerEl = null
    this.chatsListHostEl = null
    this.activeFeedback = null
    this.feedbackPaused = false
    this.pendingFocusFirstNeedsYouCta = false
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
      if (typeof requestAnimationFrame === 'function') {
        requestAnimationFrame(() => target.focus())
      } else {
        target.focus()
      }
    }
  }

  private mountModalDom(bot: FleetBotNode): void {
    const { width, height } = this.cb.getViewportSize()
    const { msg } = this.cb.getLocaleAndMsg()
    const targetRect = computeDetailCardRect(width, height, this.hasExpandedReplyInDrawer())
    const reduced = this.cb.prefersReducedMotion()

    const overlay = el(
      'div',
      `bf-detail-overlay bf-detail-overlay--flat${reduced ? ' is-reduced' : ''}`
    )

    const scrim = el('div', 'bf-detail-scrim')
    scrim.addEventListener('click', () => {
      if (hasActiveTextSelection()) return
      this.close()
    })
    overlay.appendChild(scrim)

    const stage = el('div', 'bf-detail-stage bf-detail-stage--flat')

    const flight = el('div', 'bf-detail-flight bf-detail-sheet-flight')
    flight.style.left = `${targetRect.x}px`
    flight.style.top = `${targetRect.y}px`
    flight.style.width = `${targetRect.w}px`
    flight.style.height = `${targetRect.h}px`

    // Flat sheet dialog container (zero 3D flip / front-face clone / holo sweep)
    const backFace = el(
      'section',
      `bf-detail-face bf-detail-face--back bf-detail-sheet bf-detail-state--${bot.state}`
    )
    backFace.setAttribute('role', 'dialog')
    backFace.setAttribute('aria-modal', 'true')
    backFace.setAttribute('aria-label', msg.detailDialogAriaLabel(bot.name))
    backFace.tabIndex = -1

    const header = el('header', 'bf-detail-header')
    const bodyWrap = el('div', 'bf-detail-body-wrap')
    const body = el('div', 'bf-detail-body')
    body.addEventListener('scroll', () => this.syncBodyScrollFade())
    const bodyScrollFade = el('div', 'bf-detail-scroll-fade')
    bodyScrollFade.setAttribute('aria-hidden', 'true')
    bodyWrap.appendChild(body)
    bodyWrap.appendChild(bodyScrollFade)
    const feedbackHost = el('div', 'bf-detail-feedback-region')
    feedbackHost.setAttribute('aria-live', 'polite')
    feedbackHost.setAttribute('aria-atomic', 'false')
    const footer = el('footer', 'bf-detail-footer')

    backFace.appendChild(header)
    backFace.appendChild(bodyWrap)
    backFace.appendChild(feedbackHost)
    backFace.appendChild(footer)

    flight.appendChild(backFace)
    stage.appendChild(flight)
    overlay.appendChild(stage)

    this.overlayEl = overlay
    this.flightEl = flight
    this.flipperEl = null
    this.backFaceEl = backFace
    this.headerEl = header
    this.bodyEl = body
    this.bodyScrollFadeEl = bodyScrollFade
    this.feedbackHostEl = feedbackHost
    this.footerEl = footer

    this.renderHeader(bot, null)
    this.renderBody(bot, null)
    this.renderFooter(bot, null)

    this.host.replaceChildren(overlay)
  }

  private startOpenAnimation(): void {
    const overlay = this.overlayEl
    const flight = this.flightEl
    const backFace = this.backFaceEl
    if (!overlay || !flight || !backFace) return

    const reduced = this.cb.prefersReducedMotion()
    if (reduced) {
      this.openRafId = requestAnimationFrame(() => {
        this.openRafId = null
        if (this.overlayEl !== overlay || this.state.phase !== 'opening') return
        overlay.classList.add('is-open', 'is-content-ready')
        this.state = { ...this.state, phase: 'open' }
        this.focusInitialOpenTarget(backFace)
      })
      return
    }

    this.openRafId = requestAnimationFrame(() => {
      this.openRafId = null
      if (this.overlayEl !== overlay || this.state.phase !== 'opening') return
      overlay.classList.add('is-open', 'is-content-ready')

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
        if (this.state.phase === 'opening') {
          this.state = { ...this.state, phase: 'open' }
          this.focusInitialOpenTarget(backFace)
        }
      }
      const onOpenTransitionEnd: EventListener = (ev) => {
        const te = ev as TransitionEvent
        if (te.target !== flight) return
        if (te.propertyName && te.propertyName !== 'transform' && te.propertyName !== 'opacity') return
        onFlightDone()
      }
      this.setTransitionListener(flight, onOpenTransitionEnd)
      this.openSafetyTimer = setTimeout(() => {
        this.openSafetyTimer = null
        onFlightDone()
      }, 220)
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
          const renderUpdate = () => {
            if (
              this.state.botId !== botId ||
              this.state.phase === 'closed' ||
              this.state.phase === 'closing'
            ) {
              return
            }
            const liveBot = this.cb.getBotById(botId)
            if (!liveBot) return
            const liveScrollTop = this.bodyEl?.scrollTop ?? 0
            this.renderHeader(liveBot, this.currentDetail)
            if (!(silent && this.state.activeTab === 'chats')) {
              this.renderBody(liveBot, this.currentDetail)
              if (this.bodyEl && silent) {
                this.bodyEl.scrollTop = liveScrollTop
              }
            }
            this.renderFooter(liveBot, this.currentDetail)
            this.syncBodyScrollFade()
            if (
              this.pendingFocusFirstNeedsYouCta &&
              this.state.phase === 'open' &&
              this.backFaceEl
            ) {
              const firstNyCta = this.backFaceEl.querySelector<HTMLElement>('.bf-detail-ny-cta')
              if (firstNyCta) {
                this.pendingFocusFirstNeedsYouCta = false
                firstNyCta.focus()
              }
            }
          }
          if (silent) {
            this.runOrDeferSilentRefresh('detail', renderUpdate)
          } else {
            this.pendingSilentDetailApply = null
            if (!this.pendingSilentChatsApply) this.clearSelectionDeferral()
            renderUpdate()
          }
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
          this.cb.onChatsCountUpdated?.(botId, res.openTotal)
          this.state = {
            ...this.state,
            chatsLoadState: 'loaded',
            chatsSkeletonVisible: false,
            closedHistoryLoading: false,
            closedHistoryLoaded: this.state.closedHistoryLoaded || opts.includeClosed
          }
          const renderChatsUpdate = () => {
            if (
              this.state.botId !== botId ||
              this.state.phase === 'closed' ||
              this.state.phase === 'closing'
            ) {
              return
            }
            const liveBot = this.cb.getBotById(botId)
            if (!liveBot) return
            const liveScrollTop = this.bodyEl?.scrollTop ?? 0
            this.renderHeader(liveBot, this.currentDetail)
            if (this.state.activeTab === 'chats') {
              if (opts.silent) {
                this.refreshChatsViewForThreshold(liveBot, liveScrollTop)
              } else {
                this.renderBody(liveBot, this.currentDetail)
              }
            }
            this.syncBodyScrollFade()
          }
          if (opts.silent) {
            this.runOrDeferSilentRefresh('chats', renderChatsUpdate)
          } else {
            this.pendingSilentChatsApply = null
            if (!this.pendingSilentDetailApply) this.clearSelectionDeferral()
            renderChatsUpdate()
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
    this.pendingFocusFirstNeedsYouCta = false
    this.clearSelectionDeferral()
    this.clearFeedback()
    this.state = {
      ...this.state,
      activeTab: tab,
      userPickedTab: true,
      batchConfirmOpen: false
    }
    this.renderHeader(bot, this.currentDetail)
    this.renderBody(bot, this.currentDetail)
    this.renderFooter(bot, this.currentDetail)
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
      this.backFaceEl.className = `bf-detail-face bf-detail-face--back bf-detail-sheet bf-detail-state--${effectiveState}`
    }

    const topRow = el('div', 'bf-detail-header-top')

    const avatarRing = el('div', `bf-detail-avatar-ring bf-detail-avatar-ring--${effectiveState}`)
    const avatarSlot = el('div', 'bf-detail-avatar-slot')
    avatarSlot.dataset.avatarBot = bot.id
    this.cb.populateAvatarSlot(avatarSlot, bot)
    avatarRing.appendChild(avatarSlot)
    topRow.appendChild(avatarRing)

    const roleSummary = (detail?.roleSummary ?? bot.specialty ?? '').trim()

    const identity = el('div', 'bf-detail-identity')
    const nameRow = el('div', 'bf-detail-name-row')
    nameRow.appendChild(el('div', 'bf-detail-name', detail?.name || bot.name))
    if (roleSummary) {
      const infoBtn = el('button', 'bf-detail-info-icon')
      infoBtn.type = 'button'
      infoBtn.dataset.detailRoleInfo = '1'
      infoBtn.title = roleSummary
      infoBtn.setAttribute('aria-label', roleSummary)
      infoBtn.appendChild(createInfoCircleSvg('bf-detail-info-svg'))
      nameRow.appendChild(infoBtn)
    }
    identity.appendChild(nameRow)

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

    const flipBtn = el('button', 'bf-detail-flip-btn', '×')
    flipBtn.type = 'button'
    flipBtn.title = msg.detailCloseTooltip
    flipBtn.setAttribute('aria-label', msg.detailCloseTooltip)
    flipBtn.addEventListener('click', () => this.close())
    topRow.appendChild(flipBtn)

    const frag = document.createDocumentFragment()
    frag.appendChild(topRow)

    // Item 983: Icon-first 28px dual segmented tablist ([GearSvg N · BellSvg M] | [WindowsStackSvg K])
    const tablist = el('div', 'bf-mode-seg bf-detail-seg')
    tablist.setAttribute('role', 'tablist')
    tablist.setAttribute('aria-label', msg.detailTablistAriaLabel)

    const isTasks = this.state.activeTab === 'tasks'
    const isChats = this.state.activeTab === 'chats'
    const isCvd = this.cb.isCvdTheme?.() ?? false

    const stats = computeDetailStatStrip(detail, bot, msg)
    const needsYouCount = stats.find((c) => c.key === 'needs_you')?.count ?? 0
    const workingCount = stats.find((c) => c.key === 'working')?.count ?? 0
    const secondaryCount = stats.find((c) => c.key === 'waiting' || c.key === 'planned')?.count ?? 0
    const totalTasksCount = needsYouCount + workingCount + secondaryCount

    const tasksTab = el(
      'button',
      `bf-mode-tab bf-detail-tab${isTasks ? ' is-active' : ''}`
    )
    tasksTab.type = 'button'
    tasksTab.setAttribute('role', 'tab')
    tasksTab.setAttribute('id', 'bf-detail-tab-tasks')
    tasksTab.setAttribute('aria-selected', String(isTasks))
    tasksTab.setAttribute('aria-controls', 'bf-detail-tabpanel-tasks')
    tasksTab.setAttribute('data-detail-tab', 'tasks')
    tasksTab.tabIndex = isTasks ? 0 : -1
    const tasksLabel =
      totalTasksCount > 0 ? msg.detailTabTasksCount(totalTasksCount) : msg.detailTabTasks
    const tasksFullAria =
      needsYouCount > 0
        ? `${tasksLabel} · ${msg.filterNeedsYouChipLabel(needsYouCount)}`
        : tasksLabel
    tasksTab.title = tasksFullAria
    tasksTab.setAttribute('aria-label', tasksFullAria)
    tasksTab.appendChild(createGearSvg('bf-detail-tab-svg bf-detail-tab-svg--tasks'))
    tasksTab.appendChild(
      el('span', 'bf-detail-tab-label bf-tabular-nums', String(totalTasksCount))
    )
    if (needsYouCount > 0) {
      const sep = el('span', 'bf-detail-tab-sep', '·')
      sep.setAttribute('aria-hidden', 'true')
      tasksTab.appendChild(sep)
      const nyBadge = el('span', 'bf-detail-tab-ny bf-tabular-nums')
      nyBadge.setAttribute('aria-hidden', 'true')
      nyBadge.appendChild(createBellSvg('bf-detail-tab-svg bf-detail-tab-svg--ny', false))
      nyBadge.appendChild(el('span', '', String(needsYouCount)))
      tasksTab.appendChild(nyBadge)
    }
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
    chatsTab.title = chatsLabel
    chatsTab.setAttribute('aria-label', chatsLabel)
    chatsTab.appendChild(createWindowsStackSvg('bf-detail-tab-svg bf-detail-tab-svg--chats'))
    if (this.currentChats && this.currentChats.ok) {
      chatsTab.appendChild(
        el('span', 'bf-detail-tab-label bf-tabular-nums', String(this.currentChats.openTotal))
      )
    }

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

    // Item 952 B.2: Redundant 52px 3-cell Stat Strip removed (counts integrated into segmented Tasks tab, freeing +56px)
    const plan = detail ? computeDetailSectionPlan(detail, bot) : null

    // Anti-flicker skeleton only after 180ms if still loading
    if (!detail || !plan) {
      if (this.state.skeletonVisible) {
        const skel = el('div', 'bf-detail-body-skel')
        skel.setAttribute('aria-busy', 'true')
        skel.appendChild(el('div', 'bf-detail-skel-line'))
        skel.appendChild(el('div', 'bf-detail-skel-line is-short'))
        frag.appendChild(skel)
      }
      body.replaceChildren(frag)
      this.syncBodyScrollFade()
      return
    }

    if (plan.isEmptyStandby) {
      frag.appendChild(el('div', 'bf-detail-empty', msg.detailEmptyStandby))
      body.replaceChildren(frag)
      this.syncBodyScrollFade()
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
    this.syncBodyScrollFade()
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
      this.syncBodyScrollFade()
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
        this.state = {
          ...this.state,
          chatsQuery: input.value,
          batchConfirmOpen: input.value.trim().length > 0 ? false : this.state.batchConfirmOpen
        }
        clearBtn.hidden = input.value.length === 0
        if (this.chatsListHostEl) {
          this.renderChatsListInto(this.chatsListHostEl, bot)
        }
      })
      input.addEventListener('keydown', (e: KeyboardEvent) => {
        if (e.key === 'ArrowDown') {
          const firstRowBtn = this.chatsListHostEl?.querySelector<HTMLElement>('.bf-chat-main')
          if (firstRowBtn) {
            e.preventDefault()
            firstRowBtn.focus()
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
    this.syncBodyScrollFade()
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

    const canCloseChats = Boolean(chatsData.canCloseChats)
    const batchCandidates = selectIdleChatsForBatchClose(chatsData.openChats)
    const totalEligibleIdle = chatsData.openChats.filter(
      (c) =>
        !c.closed &&
        !c.home &&
        !(typeof c.homeOf === 'string' && c.homeOf.trim().length > 0) &&
        c.state === 'idle'
    ).length
    const showCleanupBtn =
      canCloseChats && batchCandidates.length >= 2 && this.state.chatsQuery.trim().length === 0
    const isAnyCloseBusy =
      this.state.batchClosing ||
      this.state.closingChatIds.length > 0 ||
      this.state.openingChatId !== null

    const frag = document.createDocumentFragment()

    if (chatsData.openChats.length > 0 && showCleanupBtn) {
      const toolbar = el('div', 'bf-chat-toolbar bf-chat-toolbar--icon')
      const cleanupLabel = msg.detailChatsCleanIdle(totalEligibleIdle)
      const cleanupBtn = el(
        'button',
        `bf-chat-cleanup-btn bf-tabular-nums${this.state.batchConfirmOpen ? ' is-active' : ''}`
      )
      cleanupBtn.type = 'button'
      cleanupBtn.disabled = isAnyCloseBusy
      cleanupBtn.title = cleanupLabel
      cleanupBtn.setAttribute('aria-label', cleanupLabel)
      cleanupBtn.setAttribute('aria-expanded', String(this.state.batchConfirmOpen))
      cleanupBtn.appendChild(createBroomCleanSvg('bf-chat-cleanup-svg'))
      cleanupBtn.appendChild(el('span', '', String(totalEligibleIdle)))
      cleanupBtn.addEventListener('click', () => {
        const nextOpen = !this.state.batchConfirmOpen
        this.state = { ...this.state, batchConfirmOpen: nextOpen }
        this.renderChatsListInto(listHost, bot)
        if (nextOpen) {
          const cancelBtn = listHost.querySelector<HTMLElement>('.bf-chat-confirm-cancel')
          cancelBtn?.focus()
        }
      })
      toolbar.appendChild(cleanupBtn)
      frag.appendChild(toolbar)

      if (this.state.batchConfirmOpen) {
        const confirmBar = el('div', 'bf-chat-confirm-bar')
        confirmBar.setAttribute('role', 'region')
        const confirmTitle =
          totalEligibleIdle > batchCandidates.length
            ? msg.detailChatsCleanIdleConfirmCapped(batchCandidates.length, totalEligibleIdle)
            : msg.detailChatsCleanIdleConfirmTitle(batchCandidates.length)
        confirmBar.setAttribute('aria-label', confirmTitle)
        confirmBar.appendChild(el('span', 'bf-chat-confirm-text bf-tabular-nums', confirmTitle))

        const actions = el('div', 'bf-chat-confirm-actions')
        const cancelBtn = el(
          'button',
          'bf-chat-confirm-cancel',
          msg.detailChatsCleanIdleCancelAction
        )
        cancelBtn.type = 'button'
        cancelBtn.disabled = this.state.batchClosing
        cancelBtn.addEventListener('click', () => {
          this.state = { ...this.state, batchConfirmOpen: false }
          this.renderChatsListInto(listHost, bot)
          const btn = listHost.querySelector<HTMLElement>('.bf-chat-cleanup-btn')
          btn?.focus()
        })

        const okBtn = el('button', 'bf-chat-confirm-ok', msg.detailChatsCleanIdleConfirmAction)
        okBtn.type = 'button'
        okBtn.disabled = isAnyCloseBusy
        okBtn.addEventListener('click', () => {
          void this.executeBatchCloseIdle(bot, batchCandidates)
        })

        actions.appendChild(cancelBtn)
        actions.appendChild(okBtn)
        confirmBar.appendChild(actions)
        frag.appendChild(confirmBar)
      }
    }

    if (selection.items.length > 0) {
      const openList = el('div', 'bf-chat-list')
      for (const chat of selection.items) {
        openList.appendChild(this.buildBotChatRow(bot, chat, nowMs, msg, isCvd, canCloseChats))
      }
      frag.appendChild(openList)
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
          const moreLabel = msg.detailChatsShowMore(selection.remainingOpenCount)
          const moreBtn = el(
            'button',
            'bf-chat-more-btn bf-tabular-nums',
            `▾ +${selection.remainingOpenCount}`
          )
          moreBtn.type = 'button'
          moreBtn.title = moreLabel
          moreBtn.setAttribute('aria-label', moreLabel)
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
          const collapseBtn = el('button', 'bf-chat-collapse-btn', '▴')
          collapseBtn.type = 'button'
          collapseBtn.title = msg.detailChatsCollapse
          collapseBtn.setAttribute('aria-label', msg.detailChatsCollapse)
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

    // Q2=A: Closed history section — collapsed by default, icon-first [▸ ↺ N] disclosure (zero tutorial prose)
    const historySec = el('div', 'bf-chat-history')
    const expanded = this.state.closedHistoryExpanded
    const closedChats = chatsData.closedChats
    const showClosedCount = this.state.closedHistoryLoaded || closedChats.length > 0
    const historyLabel = showClosedCount
      ? msg.detailChatsHistoryToggleCount(closedChats.length)
      : msg.detailChatsHistoryToggle
    const historyToggle = el(
      'button',
      `bf-chat-history-toggle bf-tabular-nums${expanded ? ' is-expanded' : ''}`
    )
    historyToggle.type = 'button'
    historyToggle.title = historyLabel
    historyToggle.setAttribute('aria-label', historyLabel)
    historyToggle.setAttribute('aria-expanded', String(expanded))
    historyToggle.appendChild(el('span', 'bf-chat-history-caret', expanded ? '▾' : '▸'))
    historyToggle.appendChild(createHistoryUndoSvg('bf-chat-history-svg'))
    if (showClosedCount) {
      historyToggle.appendChild(el('span', 'bf-chat-history-count', String(closedChats.length)))
    }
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
          closedList.appendChild(this.buildBotChatRow(bot, chat, nowMs, msg, isCvd, false))
        }
        historySec.appendChild(closedList)

        const canCollapseClosed =
          this.state.closedHistoryLimit > BOT_CHAT_INITIAL_LIMIT &&
          closedChats.length > BOT_CHAT_INITIAL_LIMIT
        if (remainingClosed > 0 || canCollapseClosed) {
          const closedMoreRow = el('div', 'bf-chat-more-row bf-chat-history-more-row')
          if (remainingClosed > 0) {
            const moreClosedLabel = msg.detailChatsHistoryShowMore(remainingClosed)
            const moreClosedBtn = el(
              'button',
              'bf-chat-more-btn bf-chat-history-more-btn bf-tabular-nums',
              `▾ +${remainingClosed}`
            )
            moreClosedBtn.type = 'button'
            moreClosedBtn.title = moreClosedLabel
            moreClosedBtn.setAttribute('aria-label', moreClosedLabel)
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
              '▴'
            )
            collapseClosedBtn.type = 'button'
            collapseClosedBtn.title = msg.detailChatsCollapse
            collapseClosedBtn.setAttribute('aria-label', msg.detailChatsCollapse)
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
    this.syncBodyScrollFade()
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

  private getLocalizedChatDisplayTitle(chat: FleetBotChatItem, msg: UiMessages): string {
    if (chat.isFallbackTitle) {
      if (chat.title === '主對話') return msg.detailChatsSourceHome
      if (chat.title === '跨 Bot 協作對話') return msg.detailChatsFallbackCollab
      if (chat.title === '未命名對話') return msg.detailChatsFallbackUntitled
    }
    return chat.title
  }

  private getRefusalReasonLabel(
    category: BotChatCloseRefusalCategory,
    msg: UiMessages
  ): string {
    switch (category) {
      case 'active':
        return msg.detailChatsRefusalActive
      case 'open_work':
        return msg.detailChatsRefusalOpenWork
      case 'viewing':
        return msg.detailChatsRefusalViewing
      case 'external_or_group':
        return msg.detailChatsRefusalExternalOrGroup
      case 'other':
      default:
        return msg.detailChatsRefusalOther
    }
  }

  private resolveCollabPeerBotForChat(
    bot: FleetBotNode,
    chat: FleetBotChatItem
  ): FleetBotNode | undefined {
    const directPeerId = (chat as { peerBotId?: string }).peerBotId
    if (directPeerId) {
      const found = this.cb.getBotById(directPeerId)
      if (found) return found
    }
    const edges = this.currentDetail?.peerEdges ?? bot.peerEdges
    const byChatId = edges.find((e) => e.targetChatId && e.targetChatId === chat.id)
    if (byChatId) {
      const found = this.cb.getBotById(byChatId.peerBotId)
      if (found) return found
    }
    const summaryTrim = chat.summary.trim()
    if (summaryTrim) {
      const byName = edges.find((e) => e.peerBotName.trim() === summaryTrim)
      if (byName) {
        const found = this.cb.getBotById(byName.peerBotId)
        if (found) return found
      }
    }
    return undefined
  }

  private getProtectedChatReason(chat: FleetBotChatItem, msg: UiMessages): string {
    if (chat.home || (typeof chat.homeOf === 'string' && chat.homeOf.trim().length > 0)) {
      return msg.detailChatsProtectedHome
    }
    if (chat.state === 'blocked' || chat.state === 'working' || chat.state === 'waiting') {
      return msg.detailChatsRefusalActive
    }
    return msg.detailChatsRefusalOther
  }

  private buildBotChatRow(
    bot: FleetBotNode,
    chat: FleetBotChatItem,
    nowMs: number,
    msg: UiMessages,
    _isCvd: boolean,
    canCloseChats: boolean
  ): HTMLElement {
    const isOpening = this.state.openingChatId === chat.id
    const isClosing = this.state.closingChatIds.includes(chat.id)
    const isFlashing = this.state.flashingRefusedChatIds.includes(chat.id)
    const isRowBusy = isOpening || isClosing
    const isAnyCloseBusy =
      this.state.batchClosing ||
      this.state.closingChatIds.length > 0 ||
      this.state.openingChatId !== null

    const row = el(
      'div',
      `bf-chat-row bf-chat-row--${chat.state}${chat.closed ? ' is-closed' : ''}${isOpening ? ' is-opening' : ''}${isClosing ? ' is-closing' : ''}${isFlashing ? ' is-refused-flash' : ''}`
    )
    row.dataset.chatId = chat.id
    if (isRowBusy) {
      row.setAttribute('aria-busy', 'true')
    }

    const displayTitle = this.getLocalizedChatDisplayTitle(chat, msg)
    const lastTurnOutcome = !chat.closed && chat.state === 'idle' ? (chat.lastTurn?.outcome ?? null) : null
    const baseStateLabel = this.getChatStateLabel(chat.state, msg)
    const stateLabel =
      lastTurnOutcome === 'failure'
        ? `${baseStateLabel} · ${msg.detailChatsLastTurnFailed}`
        : lastTurnOutcome === 'interruption'
          ? `${baseStateLabel} · ${msg.detailChatsLastTurnInterrupted}`
          : baseStateLabel
    if (lastTurnOutcome) {
      row.dataset.lastTurnOutcome = lastTurnOutcome
    }
    const isHomeChat = Boolean(chat.home || chat.source === 'home')

    const mainBtn = el('button', 'bf-chat-main')
    mainBtn.type = 'button'
    mainBtn.disabled = isRowBusy
    if (chat.closed) {
      mainBtn.title = msg.detailChatsReopenAriaLabel(displayTitle)
      mainBtn.setAttribute(
        'aria-label',
        `${msg.detailChatsReopenAriaLabel(displayTitle)} (${stateLabel})`
      )
    } else {
      mainBtn.title = `${displayTitle} (${stateLabel})`
      mainBtn.setAttribute('aria-label', `${displayTitle} (${stateLabel})`)
    }

    const leadSlot = el('span', `bf-chat-lead-icon bf-chat-lead-icon--${chat.state}`)
    leadSlot.setAttribute('aria-hidden', 'true')
    if (isHomeChat) {
      const homeOutcomeCls =
        lastTurnOutcome === 'failure' || lastTurnOutcome === 'interruption'
          ? ` bf-chat-icon--${lastTurnOutcome}`
          : ''
      leadSlot.appendChild(
        createHomeChatSvg(`bf-chat-icon bf-chat-icon--home bf-chat-icon--${chat.state}${homeOutcomeCls}`)
      )
    } else if (chat.source === 'collab') {
      const peerBot = this.resolveCollabPeerBotForChat(bot, chat)
      if (peerBot) {
        const av = el('span', 'bf-chat-peer-av')
        av.dataset.avatarBot = peerBot.id
        this.cb.populateAvatarSlot(av, peerBot)
        leadSlot.appendChild(av)
      } else {
        leadSlot.appendChild(createReplyAssistSvg('bf-chat-icon bf-chat-icon--collab'))
      }
    } else if (chat.state === 'blocked') {
      leadSlot.appendChild(createBellSvg('bf-chat-icon bf-chat-icon--blocked', false))
    } else if (chat.state === 'working') {
      leadSlot.appendChild(createGearSvg('bf-chat-icon bf-chat-icon--working'))
    } else if (chat.state === 'waiting') {
      leadSlot.appendChild(createHourglassSvg('bf-chat-icon bf-chat-icon--waiting', false))
    } else if (chat.state === 'unread') {
      leadSlot.appendChild(createCheckSvg('bf-chat-icon bf-chat-icon--unread', false))
    } else if (lastTurnOutcome === 'failure') {
      leadSlot.appendChild(createAlertTriangleSvg('bf-chat-icon bf-chat-icon--failure'))
    } else if (lastTurnOutcome === 'interruption') {
      leadSlot.appendChild(createStandbyIconSvg('bf-chat-icon bf-chat-icon--interruption'))
    } else if (lastTurnOutcome === 'success') {
      leadSlot.appendChild(createCheckSvg('bf-chat-icon bf-chat-icon--success', false))
    } else {
      leadSlot.appendChild(createChatBubbleSvg('bf-chat-icon bf-chat-icon--idle'))
    }
    mainBtn.appendChild(leadSlot)

    const mid = el('div', 'bf-chat-mid')
    mid.appendChild(el('span', 'bf-chat-title', displayTitle))

    const cleanSummary =
      chat.summary && chat.summary.trim() !== displayTitle.trim() ? chat.summary.trim() : ''
    const relTime = formatRelativeTime(chat.lastActivityAt, nowMs, msg)
    const hasMeta = Boolean(cleanSummary || relTime)
    if (hasMeta) {
      const meta = el('div', 'bf-chat-meta')
      if (cleanSummary) {
        meta.appendChild(el('span', 'bf-chat-summary', cleanSummary))
      }
      if (relTime) {
        meta.appendChild(el('span', 'bf-chat-time bf-tabular-nums', relTime))
      }
      mid.appendChild(meta)
    }
    mainBtn.appendChild(mid)

    const arrowGlyph = chat.closed ? '↺' : '↗'
    const arrow = el('span', 'bf-chat-arrow', isOpening ? '…' : arrowGlyph)
    arrow.setAttribute('aria-hidden', 'true')
    mainBtn.appendChild(arrow)

    mainBtn.addEventListener('click', () => {
      if (hasActiveTextSelection()) return
      void this.activateChatRow(bot, chat, row, mainBtn)
    })
    mainBtn.addEventListener('keydown', (e: KeyboardEvent) => {
      if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return
      const btns = Array.from(this.bodyEl?.querySelectorAll<HTMLElement>('.bf-chat-main') ?? [])
      const idx = btns.indexOf(mainBtn)
      if (idx < 0) return
      e.preventDefault()
      const nextIdx =
        e.key === 'ArrowDown'
          ? Math.min(btns.length - 1, idx + 1)
          : Math.max(0, idx - 1)
      btns[nextIdx]?.focus()
    })

    row.appendChild(mainBtn)

    if (!chat.closed && canCloseChats) {
      if (isBotChatClosable(chat)) {
        const actionSlot = el('div', 'bf-chat-action-slot')
        const closeLabel = msg.detailChatsCloseAriaLabel(displayTitle)
        const closeBtn = el('button', 'bf-chat-close-btn', isClosing ? '…' : '×')
        closeBtn.type = 'button'
        closeBtn.title = closeLabel
        closeBtn.setAttribute('aria-label', closeLabel)
        closeBtn.disabled = isAnyCloseBusy
        closeBtn.addEventListener('click', (e: Event) => {
          e.stopPropagation()
          const viaKeyboard = (e as MouseEvent).detail === 0
          void this.closeSingleChat(bot, chat, displayTitle, viaKeyboard)
        })
        actionSlot.appendChild(closeBtn)
        row.appendChild(actionSlot)
      } else {
        const actionSlot = el('div', 'bf-chat-action-slot')
        const lockReason = this.getProtectedChatReason(chat, msg)
        const lockBadge = el('span', 'bf-chat-lock-icon')
        lockBadge.title = lockReason
        lockBadge.setAttribute('aria-label', lockReason)
        lockBadge.appendChild(createLockSvg('bf-chat-lock-svg'))
        actionSlot.appendChild(lockBadge)
        row.appendChild(actionSlot)
      }
    }

    return row
  }

  private async activateChatRow(
    bot: FleetBotNode,
    chat: FleetBotChatItem,
    rowEl: HTMLElement,
    mainBtn: HTMLButtonElement
  ): Promise<void> {
    if (
      this.state.openingChatId !== null ||
      this.state.closingChatIds.length > 0 ||
      this.state.batchClosing
    ) {
      return
    }
    this.state = { ...this.state, openingChatId: chat.id }
    rowEl.setAttribute('aria-busy', 'true')
    rowEl.classList.add('is-opening')
    mainBtn.disabled = true
    const closeBtn = rowEl.querySelector<HTMLButtonElement>('.bf-chat-close-btn')
    if (closeBtn) closeBtn.disabled = true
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
    mainBtn.disabled = false
    if (closeBtn) closeBtn.disabled = false
    if (arrowEl) arrowEl.textContent = prevArrow
  }

  private refreshChatsViewForThreshold(bot: FleetBotNode, prevScrollTop?: number): void {
    const hasFilterBar = Boolean(this.bodyEl?.querySelector('.bf-chat-filter-bar'))
    const shouldShowFilterBar =
      (this.currentChats?.openChats.length ?? 0) >= BOT_CHAT_FILTER_THRESHOLD
    const listAttached = Boolean(this.chatsListHostEl && this.bodyEl?.contains(this.chatsListHostEl))

    if (hasFilterBar !== shouldShowFilterBar || !listAttached) {
      if (!shouldShowFilterBar && this.state.chatsQuery.length > 0) {
        this.state = { ...this.state, chatsQuery: '' }
      }
      this.renderBody(bot, this.currentDetail)
    } else if (this.chatsListHostEl) {
      this.renderChatsListInto(this.chatsListHostEl, bot)
    }

    if (this.bodyEl && prevScrollTop !== undefined) {
      this.bodyEl.scrollTop = prevScrollTop
    }
  }

  private applyPostCloseChatsUpdate(
    bot: FleetBotNode,
    res: FleetCloseBotChatsResponse
  ): void {
    // Invalidate any in-flight older fetchBotChats so stale results never resurrect closed chats
    this.chatsFetchSeq += 1
    if (this.chatsSkeletonDelayTimer) {
      clearTimeout(this.chatsSkeletonDelayTimer)
      this.chatsSkeletonDelayTimer = null
    }
    if (this.chatsSkeletonHoldTimer) {
      clearTimeout(this.chatsSkeletonHoldTimer)
      this.chatsSkeletonHoldTimer = null
    }

    const prevScrollTop = this.bodyEl?.scrollTop ?? 0
    const hasClosedAny = res.closedIds.length > 0
    const hasFreshExpandedHistory = Boolean(res.chats && res.chats.ok && this.state.closedHistoryExpanded)

    if (res.chats && res.chats.ok) {
      const invalidateCollapsedHistory = hasClosedAny && !hasFreshExpandedHistory
      const mergedClosed = hasFreshExpandedHistory
        ? res.chats.closedChats
        : invalidateCollapsedHistory
          ? []
          : res.chats.closedChats.length > 0
            ? res.chats.closedChats
            : this.currentChats?.closedChats ?? []
      const mergedClosedTotal = hasFreshExpandedHistory
        ? res.chats.closedTotal
        : invalidateCollapsedHistory
          ? 0
          : res.chats.closedChats.length > 0
            ? res.chats.closedTotal
            : this.currentChats?.closedTotal ?? 0
      this.currentChats = {
        ...res.chats,
        closedChats: mergedClosed,
        closedTotal: mergedClosedTotal
      }
      this.state = {
        ...this.state,
        chatsLoadState: 'loaded',
        chatsSkeletonVisible: false,
        closedHistoryLoading: false,
        closedHistoryLoaded: hasFreshExpandedHistory
          ? true
          : invalidateCollapsedHistory
            ? false
            : this.state.closedHistoryLoaded
      }
    } else if (this.currentChats && hasClosedAny) {
      const closedSet = new Set(res.closedIds)
      const nextOpen = this.currentChats.openChats.filter((c) => !closedSet.has(c.id))
      this.currentChats = {
        ...this.currentChats,
        openChats: nextOpen,
        openTotal: nextOpen.length,
        closedChats: [],
        closedTotal: 0
      }
      this.state = {
        ...this.state,
        closedHistoryLoading: false,
        closedHistoryLoaded: false
      }
    }

    if (this.currentChats) {
      this.cb.onChatsCountUpdated?.(bot.id, this.currentChats.openTotal)
    }
    this.renderHeader(bot, this.currentDetail)
    if (this.state.activeTab === 'chats') {
      this.refreshChatsViewForThreshold(bot, prevScrollTop)
    }
  }

  private triggerRefusedFlash(bot: FleetBotNode, chatIds: string[]): void {
    if (chatIds.length === 0) return
    if (this.flashClearTimer) {
      clearTimeout(this.flashClearTimer)
      this.flashClearTimer = null
    }
    this.state = { ...this.state, flashingRefusedChatIds: [...chatIds] }
    if (this.chatsListHostEl && this.state.activeTab === 'chats') {
      this.renderChatsListInto(this.chatsListHostEl, bot)
      const firstRefusedRow = Array.from(
        this.chatsListHostEl.querySelectorAll<HTMLElement>('.bf-chat-row')
      ).find((r) => r.dataset.chatId === chatIds[0])
      if (firstRefusedRow && typeof firstRefusedRow.scrollIntoView === 'function') {
        firstRefusedRow.scrollIntoView({ block: 'nearest' })
      }
    }
    this.flashClearTimer = setTimeout(() => {
      this.flashClearTimer = null
      if (this.state.botId !== bot.id || this.state.phase === 'closed') return
      this.state = { ...this.state, flashingRefusedChatIds: [] }
      if (this.chatsListHostEl && this.state.activeTab === 'chats') {
        this.renderChatsListInto(this.chatsListHostEl, bot)
      }
    }, DETAIL_REFUSAL_FLASH_MS)
  }

  private buildRefusedDetailEntries(
    refused: readonly BotChatCloseRefusal[],
    titleById: ReadonlyMap<string, string>,
    msg: UiMessages
  ): Array<{
    id: string
    title: string
    reasonLabel: string
    rawReason: string
    isOther: boolean
  }> {
    return refused.slice(0, 3).map((r) => {
      const category = r.category ?? classifyBotChatCloseRefusal(r.reason)
      return {
        id: r.id,
        title: titleById.get(r.id) ?? r.id,
        reasonLabel: this.getRefusalReasonLabel(category, msg),
        rawReason: r.reason,
        isOther: category === 'other'
      }
    })
  }

  private async closeSingleChat(
    bot: FleetBotNode,
    chat: FleetBotChatItem,
    displayTitle: string,
    viaKeyboard: boolean
  ): Promise<void> {
    const closeFn = this.cb.onCloseBotChats
    if (
      !closeFn ||
      this.state.openingChatId !== null ||
      this.state.closingChatIds.length > 0 ||
      this.state.batchClosing
    ) {
      return
    }

    const openListEl = this.chatsListHostEl?.querySelector<HTMLElement>('.bf-chat-list')
    const prevRows = Array.from(openListEl?.querySelectorAll<HTMLElement>('.bf-chat-row') ?? [])
    const prevRowIndex = prevRows.findIndex((r) => r.dataset.chatId === chat.id)

    this.state = { ...this.state, closingChatIds: [chat.id] }
    if (this.chatsListHostEl && this.state.activeTab === 'chats') {
      this.renderChatsListInto(this.chatsListHostEl, bot)
    }

    try {
      const res = await closeFn(bot.id, [chat.id], this.state.closedHistoryExpanded)
      if (
        this.state.botId !== bot.id ||
        this.state.phase === 'closed' ||
        this.state.phase === 'closing'
      ) {
        return
      }
      this.state = { ...this.state, closingChatIds: [] }
      const { msg } = this.cb.getLocaleAndMsg()

      if (res.ok && res.closedIds.includes(chat.id)) {
        this.applyPostCloseChatsUpdate(bot, res)
        this.showFeedback({
          botId: bot.id,
          kind: 'success',
          role: 'status',
          text: msg.detailChatsClosedSingle(displayTitle),
          undoChatId: chat.id,
          durationMs: DETAIL_FEEDBACK_SUCCESS_MS
        })
        if (viaKeyboard && this.chatsListHostEl) {
          const nextOpenList = this.chatsListHostEl.querySelector<HTMLElement>('.bf-chat-list')
          const nextMainBtns = Array.from(
            nextOpenList?.querySelectorAll<HTMLElement>('.bf-chat-main') ?? []
          )
          if (nextMainBtns.length > 0) {
            const targetIdx =
              prevRowIndex >= 0 ? Math.min(prevRowIndex, nextMainBtns.length - 1) : 0
            nextMainBtns[targetIdx]?.focus()
          } else {
            const fallbackFocus =
              this.headerEl?.querySelector<HTMLElement>('[data-detail-tab="chats"]') ??
              this.backFaceEl
            fallbackFocus?.focus()
          }
        }
        return
      }

      if (res.ok && res.tabClosedIds?.includes(chat.id)) {
        this.applyPostCloseChatsUpdate(bot, res)
        this.showFeedback({
          botId: bot.id,
          kind: 'success',
          role: 'status',
          text: msg.detailChatsTabClosedSingle(displayTitle),
          durationMs: DETAIL_FEEDBACK_SUCCESS_MS
        })
        return
      }

      if (res.refused.length > 0) {
        if (res.chats && res.chats.ok) {
          this.applyPostCloseChatsUpdate(bot, res)
        } else if (this.chatsListHostEl && this.state.activeTab === 'chats') {
          this.renderChatsListInto(this.chatsListHostEl, bot)
        }
        const first = res.refused[0]
        const category = first.category ?? classifyBotChatCloseRefusal(first.reason)
        this.triggerRefusedFlash(bot, [chat.id])
        this.showFeedback({
          botId: bot.id,
          kind: 'warning',
          role: 'status',
          text: this.getRefusalReasonLabel(category, msg),
          tooltip: category === 'other' && first.reason ? first.reason : undefined,
          durationMs: DETAIL_FEEDBACK_WARNING_MS
        })
        return
      }

      if (this.chatsListHostEl && this.state.activeTab === 'chats') {
        this.renderChatsListInto(this.chatsListHostEl, bot)
      }
      this.showFeedback({
        botId: bot.id,
        kind: 'error',
        role: 'alert',
        text: msg.detailChatsCloseFailed,
        durationMs: DETAIL_FEEDBACK_WARNING_MS
      })
    } catch {
      if (
        this.state.botId !== bot.id ||
        this.state.phase === 'closed' ||
        this.state.phase === 'closing'
      ) {
        return
      }
      this.state = { ...this.state, closingChatIds: [] }
      if (this.chatsListHostEl && this.state.activeTab === 'chats') {
        this.renderChatsListInto(this.chatsListHostEl, bot)
      }
      const { msg } = this.cb.getLocaleAndMsg()
      this.showFeedback({
        botId: bot.id,
        kind: 'error',
        role: 'alert',
        text: msg.detailChatsCloseFailed,
        durationMs: DETAIL_FEEDBACK_WARNING_MS
      })
    }
  }

  private async executeBatchCloseIdle(
    bot: FleetBotNode,
    candidates: readonly FleetBotChatItem[]
  ): Promise<void> {
    const closeFn = this.cb.onCloseBotChats
    if (
      !closeFn ||
      candidates.length === 0 ||
      this.state.openingChatId !== null ||
      this.state.closingChatIds.length > 0 ||
      this.state.batchClosing
    ) {
      return
    }

    const { msg } = this.cb.getLocaleAndMsg()
    const titleById = new Map<string, string>()
    for (const c of candidates) {
      titleById.set(c.id, this.getLocalizedChatDisplayTitle(c, msg))
    }
    const targetIds = candidates.map((c) => c.id)

    this.state = {
      ...this.state,
      batchConfirmOpen: false,
      batchClosing: true,
      closingChatIds: targetIds
    }
    if (this.chatsListHostEl && this.state.activeTab === 'chats') {
      this.renderChatsListInto(this.chatsListHostEl, bot)
    }

    try {
      const res = await closeFn(bot.id, targetIds, this.state.closedHistoryExpanded)
      if (
        this.state.botId !== bot.id ||
        this.state.phase === 'closed' ||
        this.state.phase === 'closing'
      ) {
        return
      }
      this.state = {
        ...this.state,
        batchClosing: false,
        closingChatIds: []
      }
      const { msg: latestMsg } = this.cb.getLocaleAndMsg()

      if (!res.ok) {
        if (this.chatsListHostEl && this.state.activeTab === 'chats') {
          this.renderChatsListInto(this.chatsListHostEl, bot)
        }
        this.showFeedback({
          botId: bot.id,
          kind: 'error',
          role: 'alert',
          text: latestMsg.detailChatsCloseFailed,
          durationMs: DETAIL_FEEDBACK_WARNING_MS
        })
        return
      }

      this.applyPostCloseChatsUpdate(bot, res)

      const tabClosedCount = res.tabClosedIds?.length ?? 0
      const succeededCount = res.closedIds.length + tabClosedCount

      if (succeededCount > 0 && res.refused.length === 0) {
        const text =
          res.closedIds.length > 0 && tabClosedCount > 0
            ? `${latestMsg.detailChatsClosedBatch(res.closedIds.length)} · ${latestMsg.detailChatsTabClosedBatch(tabClosedCount)}`
            : res.closedIds.length > 0
              ? latestMsg.detailChatsClosedBatch(res.closedIds.length)
              : latestMsg.detailChatsTabClosedBatch(tabClosedCount)
        this.showFeedback({
          botId: bot.id,
          kind: 'success',
          role: 'status',
          text,
          showViewHistory: res.closedIds.length > 0,
          durationMs: DETAIL_FEEDBACK_SUCCESS_MS
        })
      } else if (succeededCount > 0 && res.refused.length > 0) {
        this.triggerRefusedFlash(
          bot,
          res.refused.map((r) => r.id)
        )
        this.showFeedback({
          botId: bot.id,
          kind: 'warning',
          role: 'status',
          text: latestMsg.detailChatsClosedPartial(succeededCount, res.refused.length),
          refusedDetails: this.buildRefusedDetailEntries(res.refused, titleById, latestMsg),
          reasonsExpanded: false,
          durationMs: DETAIL_FEEDBACK_WARNING_MS
        })
      } else if (res.refused.length > 0) {
        this.triggerRefusedFlash(
          bot,
          res.refused.map((r) => r.id)
        )
        this.showFeedback({
          botId: bot.id,
          kind: 'warning',
          role: 'alert',
          text: latestMsg.detailChatsCloseAllRefused(res.refused.length),
          refusedDetails: this.buildRefusedDetailEntries(res.refused, titleById, latestMsg),
          reasonsExpanded: false,
          durationMs: DETAIL_FEEDBACK_WARNING_MS
        })
      } else {
        this.showFeedback({
          botId: bot.id,
          kind: 'error',
          role: 'alert',
          text: latestMsg.detailChatsCloseFailed,
          durationMs: DETAIL_FEEDBACK_WARNING_MS
        })
      }
    } catch {
      if (
        this.state.botId !== bot.id ||
        this.state.phase === 'closed' ||
        this.state.phase === 'closing'
      ) {
        return
      }
      this.state = {
        ...this.state,
        batchClosing: false,
        closingChatIds: []
      }
      if (this.chatsListHostEl && this.state.activeTab === 'chats') {
        this.renderChatsListInto(this.chatsListHostEl, bot)
      }
      const { msg: latestMsg } = this.cb.getLocaleAndMsg()
      this.showFeedback({
        botId: bot.id,
        kind: 'error',
        role: 'alert',
        text: latestMsg.detailChatsCloseFailed,
        durationMs: DETAIL_FEEDBACK_WARNING_MS
      })
    }
  }

  private async reopenChatLightweight(bot: FleetBotNode, chatId: string): Promise<void> {
    if (!this.cb.onFocusBotChat) return
    this.clearFeedback()
    try {
      const res = await this.cb.onFocusBotChat(bot.id, chatId, { focus: false })
      if (
        this.state.botId !== bot.id ||
        this.state.phase === 'closed' ||
        this.state.phase === 'closing'
      ) {
        return
      }
      if (res && res.ok) {
        if (!this.state.closedHistoryExpanded) {
          this.state = {
            ...this.state,
            closedHistoryLoaded: false,
            closedHistoryLoading: false
          }
          if (this.currentChats) {
            this.currentChats = {
              ...this.currentChats,
              closedChats: [],
              closedTotal: 0
            }
          }
        }
        if (this.cb.fetchBotChats) {
          this.loadChatsForBot(bot.id, {
            includeClosed: this.state.closedHistoryExpanded,
            silent: true
          })
        }
        return
      }
    } catch {
      if (
        this.state.botId !== bot.id ||
        this.state.phase === 'closed' ||
        this.state.phase === 'closing'
      ) {
        return
      }
    }
    const { msg } = this.cb.getLocaleAndMsg()
    this.showFeedback({
      botId: bot.id,
      kind: 'error',
      role: 'alert',
      text: msg.toastFocusFailed,
      durationMs: DETAIL_FEEDBACK_WARNING_MS
    })
  }

  private scheduleFeedbackDismiss(): void {
    if (this.feedbackTimer) {
      clearTimeout(this.feedbackTimer)
      this.feedbackTimer = null
    }
    const fb = this.activeFeedback
    if (!fb || this.feedbackPaused || fb.reasonsExpanded) return
    this.feedbackTimer = setTimeout(() => {
      this.feedbackTimer = null
      this.clearFeedback()
    }, fb.durationMs)
  }

  private clearFeedback(): void {
    if (this.feedbackTimer) {
      clearTimeout(this.feedbackTimer)
      this.feedbackTimer = null
    }
    this.activeFeedback = null
    this.feedbackPaused = false
    this.feedbackHostEl?.replaceChildren()
  }

  private showFeedback(fb: NonNullable<CardDetailController['activeFeedback']>): void {
    this.activeFeedback = fb
    this.feedbackPaused = false
    this.renderFeedback()
    this.scheduleFeedbackDismiss()
  }

  private renderFeedback(): void {
    const host = this.feedbackHostEl
    if (!host) return
    const fb = this.activeFeedback
    if (!fb || fb.botId !== this.state.botId) {
      host.replaceChildren()
      return
    }
    const bot = this.cb.getBotById(fb.botId)
    if (!bot) {
      host.replaceChildren()
      return
    }
    const { msg } = this.cb.getLocaleAndMsg()
    const isCvd = this.cb.isCvdTheme?.() ?? false

    const bar = el('div', `bf-detail-feedback bf-detail-feedback--${fb.kind}`)
    bar.setAttribute('role', fb.role)
    if (fb.tooltip) {
      bar.title = fb.tooltip
    }

    const pause = () => {
      this.feedbackPaused = true
      if (this.feedbackTimer) {
        clearTimeout(this.feedbackTimer)
        this.feedbackTimer = null
      }
    }
    const resume = () => {
      this.feedbackPaused = false
      this.scheduleFeedbackDismiss()
    }
    bar.addEventListener('mouseenter', pause)
    bar.addEventListener('mouseleave', resume)
    bar.addEventListener('focusin', pause)
    bar.addEventListener('focusout', resume)

    const topRow = el('div', 'bf-detail-feedback-row')
    if (isCvd) {
      const symbol = fb.kind === 'success' ? '✓' : fb.kind === 'warning' ? '▲' : '✕'
      const glyph = el('span', 'bf-detail-feedback-glyph', symbol)
      glyph.setAttribute('aria-hidden', 'true')
      topRow.appendChild(glyph)
    }

    const msgEl = el('span', 'bf-detail-feedback-text', fb.text)
    if (fb.tooltip) {
      msgEl.title = fb.tooltip
    }
    topRow.appendChild(msgEl)

    if (fb.undoChatId) {
      const targetId = fb.undoChatId
      const undoBtn = el('button', 'bf-detail-feedback-undo', msg.detailChatsCloseUndo)
      undoBtn.type = 'button'
      undoBtn.addEventListener('click', () => {
        void this.reopenChatLightweight(bot, targetId)
      })
      topRow.appendChild(undoBtn)
    } else if (fb.showViewHistory) {
      const histBtn = el('button', 'bf-detail-feedback-action', msg.detailChatsViewHistory)
      histBtn.type = 'button'
      histBtn.addEventListener('click', () => {
        const needsLoad = !this.state.closedHistoryLoaded && Boolean(this.cb.fetchBotChats)
        this.state = {
          ...this.state,
          closedHistoryExpanded: true,
          closedHistoryLoading: needsLoad
        }
        if (this.chatsListHostEl) {
          this.renderChatsListInto(this.chatsListHostEl, bot)
        }
        if (needsLoad && this.cb.fetchBotChats) {
          this.loadChatsForBot(bot.id, { includeClosed: true, silent: true })
        }
        this.clearFeedback()
        const histEl = this.chatsListHostEl?.querySelector<HTMLElement>('.bf-chat-history')
        if (histEl && typeof histEl.scrollIntoView === 'function') {
          histEl.scrollIntoView({ block: 'nearest' })
        }
      })
      topRow.appendChild(histBtn)
    } else if (fb.refusedDetails && fb.refusedDetails.length > 0) {
      const reasonsBtn = el(
        'button',
        'bf-detail-feedback-action',
        `${msg.detailChatsViewReasons} ${fb.reasonsExpanded ? '▴' : '▾'}`
      )
      reasonsBtn.type = 'button'
      reasonsBtn.setAttribute('aria-expanded', String(Boolean(fb.reasonsExpanded)))
      reasonsBtn.addEventListener('click', () => {
        fb.reasonsExpanded = !fb.reasonsExpanded
        this.renderFeedback()
        this.scheduleFeedbackDismiss()
        if (fb.reasonsExpanded && this.chatsListHostEl && fb.refusedDetails && fb.refusedDetails.length > 0) {
          const targetId = fb.refusedDetails[0].id
          const targetRow = Array.from(
            this.chatsListHostEl.querySelectorAll<HTMLElement>('.bf-chat-row')
          ).find((r) => r.dataset.chatId === targetId)
          if (targetRow && typeof targetRow.scrollIntoView === 'function') {
            targetRow.scrollIntoView({ block: 'nearest' })
          }
        }
      })
      topRow.appendChild(reasonsBtn)
    }

    bar.appendChild(topRow)

    if (fb.reasonsExpanded && fb.refusedDetails && fb.refusedDetails.length > 0) {
      const list = el('ul', 'bf-detail-feedback-reasons')
      for (const entry of fb.refusedDetails) {
        const li = el('li', 'bf-detail-feedback-reason-item')
        if (entry.isOther && entry.rawReason) {
          li.title = entry.rawReason
        }
        li.appendChild(el('span', 'bf-detail-feedback-reason-title', entry.title))
        li.appendChild(el('span', 'bf-detail-feedback-reason-text', entry.reasonLabel))
        list.appendChild(li)
      }
      bar.appendChild(list)
    }

    host.replaceChildren(bar)
  }

  private buildWorkingSection(
    bot: FleetBotNode,
    plan: DetailSectionPlan,
    msg: UiMessages
  ): HTMLElement {
    const sec = el('section', 'bf-detail-section')
    sec.setAttribute('aria-label', msg.detailSectionWorking)

    const tasks = plan.workingTasks
    const visible = this.state.expandedWorking
      ? tasks
      : tasks.slice(0, plan.workingInitialLimit)

    const list = el('div', 'bf-detail-list')
    for (const task of visible) {
      const row = el('button', `bf-detail-row bf-detail-row--${task.state}`)
      row.type = 'button'
      if (task.workerId) row.dataset.workerId = task.workerId
      else if (task.itemUid) row.dataset.itemUid = task.itemUid
      if (task.state === 'working') {
        row.appendChild(createGearSvg('bf-detail-row-icon bf-detail-icon--blue'))
      } else if (task.state === 'blocked') {
        row.appendChild(createBellSvg('bf-detail-row-icon bf-detail-icon--amber', false))
      } else if (task.state === 'failed') {
        row.appendChild(createAlertTriangleSvg('bf-detail-row-icon bf-detail-icon--error'))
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
        void this.runTaskFocusAndClose(() =>
          task.kind === 'worker' && task.workerId
            ? this.cb.onFocusWorker(bot.id, task.workerId)
            : this.cb.onFocusNeedsYou(bot.id, task.itemUid, task.chatId)
        )
      })
      list.appendChild(row)
    }
    sec.appendChild(list)

    if (tasks.length > plan.workingInitialLimit) {
      const restCount = tasks.length - plan.workingInitialLimit
      const toggleLabel = this.state.expandedWorking
        ? msg.detailCollapseList
        : msg.detailExpandMore(restCount)
      const toggle = el(
        'button',
        'bf-detail-expand-btn bf-tabular-nums',
        this.state.expandedWorking ? '▴' : `▾ +${restCount}`
      )
      toggle.type = 'button'
      toggle.title = toggleLabel
      toggle.setAttribute('aria-label', toggleLabel)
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
    sec.setAttribute('aria-label', msg.detailSectionWaiting)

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
    card.dataset.itemUid = item.uid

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
      void this.runTaskFocusAndClose(() => {
        if (item.targetPeerBotId) {
          const edge = outboundPending.find((e) => e.peerBotId === item.targetPeerBotId)
          return this.cb.onFocusPeerCollab(
            item.targetPeerBotId,
            edge?.targetChatId ?? item.chatId,
            edge?.topicShort ?? item.title
          )
        }
        return this.cb.onFocusNeedsYou(bot.id, item.uid, item.chatId)
      })
    })

    return card
  }

  private buildNeedsYouSection(
    bot: FleetBotNode,
    detail: FleetBotDetail,
    msg: UiMessages
  ): HTMLElement {
    const sec = el('section', 'bf-detail-section')
    sec.setAttribute('aria-label', msg.detailSectionNeedsYou)

    const nyStore = this.cb.nyReplyStore
    const list = el('div', 'bf-detail-list')
    const totalCount = detail.needsYouItems.length
    const visibleItems =
      this.needsYouExpanded || totalCount <= 4
        ? detail.needsYouItems
        : detail.needsYouItems.slice(0, 4)

    for (const ny of visibleItems) {
      const nyNumber = ny.number
      const nyEntry = nyStore && nyNumber !== null ? nyStore.getEntry(bot.id, nyNumber) : null
      const isDispatched = Boolean(nyEntry && nyEntry.phase === 'dispatched_waiting')
      const isOpen = Boolean(nyStore && nyNumber !== null && nyStore.isOpen('drawer', bot.id, nyNumber))
      const hasDraft = Boolean(nyStore && nyNumber !== null && nyStore.hasDraft(bot.id, nyNumber))
      const nyRef: NeedsYouReplyItemRef | null =
        nyNumber !== null
          ? {
              botId: bot.id,
              itemNumber: nyNumber,
              itemUid: ny.uid,
              title: ny.title,
              question: ny.question,
              chatId: ny.chatId
            }
          : null

      const card = el('div', `bf-detail-ny-card${isDispatched ? ' is-dispatched' : ''}`)
      if (nyNumber !== null) {
        card.dataset.nyItemNum = String(nyNumber)
      }
      const head = el('div', 'bf-detail-ny-head')
      const content = el('div', 'bf-detail-ny-content')
      const cleanTitle = sanitizeDisplayTitle(ny.title)
      const titleRow = el('div', 'bf-detail-ny-title')
      titleRow.appendChild(createBellSvg('bf-detail-ny-bell', false))
      titleRow.appendChild(el('span', '', cleanTitle))
      if (hasDraft && !isOpen) {
        const draftDot = el('span', 'bf-ny-draft-dot')
        draftDot.title = msg.nyReplyDraftIndicatorTooltip
        titleRow.appendChild(draftDot)
      }
      content.appendChild(titleRow)
      if (ny.question) {
        content.appendChild(el('div', 'bf-detail-ny-question', ny.question))
      }

      if (nyStore && nyRef) {
        const toggleBtn = el('button', 'bf-detail-ny-toggle')
        toggleBtn.type = 'button'
        toggleBtn.setAttribute('data-ny-toggle', String(nyRef.itemNumber))
        toggleBtn.setAttribute('aria-expanded', String(isOpen))
        toggleBtn.title = isOpen ? msg.nyReplyCollapseTooltip : msg.nyReplyExpandTooltip
        toggleBtn.appendChild(content)
        toggleBtn.addEventListener('click', (e) => {
          e.stopPropagation()
          if (hasActiveTextSelection()) return
          nyStore.toggle('drawer', nyRef)
        })
        head.appendChild(toggleBtn)
      } else {
        head.appendChild(content)
      }

      const goBtn = el('button', 'bf-detail-ny-cta', '↗')
      goBtn.type = 'button'
      goBtn.dataset.itemUid = ny.uid
      goBtn.setAttribute('data-ny-native-jump', '1')
      goBtn.title = msg.detailGoDecide
      goBtn.setAttribute('aria-label', `${cleanTitle} — ${msg.detailGoDecide}`)
      goBtn.addEventListener('click', (e) => {
        e.stopPropagation()
        void this.runTaskFocusAndClose(() =>
          this.cb.onFocusNeedsYou(bot.id, ny.uid, nyEntry?.detail?.chatId ?? ny.chatId)
        )
      })
      head.appendChild(goBtn)
      card.appendChild(head)

      if (nyStore && nyRef) {
        if (isOpen) {
          const panel = nyStore.getOrCreatePanel('drawer', nyRef, msg, {
            showNativeJumpInFooter: false,
            hideReceiptNativeJump: true,
            onFocusNative: () => {
              void this.runTaskFocusAndClose(() =>
                this.cb.onFocusNeedsYou(bot.id, ny.uid, nyEntry?.detail?.chatId ?? ny.chatId)
              )
            }
          })
          card.appendChild(panel.el)
        } else if (isDispatched && nyEntry) {
          card.appendChild(
            createNeedsYouReceiptElement({
              entry: nyEntry,
              msg,
              hideNativeJump: true,
              onFocusNative: () => {
                void this.runTaskFocusAndClose(() =>
                  this.cb.onFocusNeedsYou(bot.id, ny.uid, nyEntry.detail?.chatId ?? ny.chatId)
                )
              },
              onToggleRefresh: () => nyStore.toggle('drawer', nyRef)
            })
          )
        }
      }

      list.appendChild(card)
    }

    if (totalCount > 4) {
      const remaining = totalCount - 4
      const moreBtn = el(
        'button',
        'bf-detail-ny-expand-more bf-tabular-nums',
        this.needsYouExpanded
          ? msg.detailCollapseList
          : `+${remaining} · ${msg.detailExpandMore(remaining)}`
      )
      moreBtn.type = 'button'
      moreBtn.addEventListener('click', (e) => {
        e.stopPropagation()
        this.needsYouExpanded = !this.needsYouExpanded
        this.renderBody(bot, detail)
      })
      list.appendChild(moreBtn)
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
    sec.setAttribute(
      'aria-label',
      outbound.length > 0 ? msg.detailSectionCollabLead : msg.detailSectionCollabHelper
    )

    // Lead Bot -> Helper Bot avatar capsules
    if (outbound.length > 0) {
      const chips = el('div', 'bf-detail-helper-chips')
      const seenHelpers = new Set<string>()
      for (const edge of outbound) {
        if (seenHelpers.has(edge.peerBotId)) continue
        seenHelpers.add(edge.peerBotId)
        const helperBot = this.cb.getBotById(edge.peerBotId)
        const chip = el('button', `bf-detail-helper-chip${edge.kind === 'pending' ? ' is-pending' : ''}`)
        chip.type = 'button'
        chip.title = msg.cardCollabOutbound(edge.peerBotName, edge.topicShort)
        chip.setAttribute('aria-label', msg.cardCollabOutbound(edge.peerBotName, edge.topicShort))
        chip.appendChild(createHourglassSvg('bf-detail-chip-dir', false))
        if (helperBot) {
          const av = el('span', 'bf-detail-chip-avatar')
          av.dataset.avatarBot = helperBot.id
          this.cb.populateAvatarSlot(av, helperBot)
          chip.appendChild(av)
        }
        chip.appendChild(el('span', 'bf-detail-chip-name', shortenPeerBotName(edge.peerBotName)))
        chip.addEventListener('click', () => {
          void this.runTaskFocusAndClose(() =>
            this.cb.onFocusPeerCollab(edge.peerBotId, edge.targetChatId, edge.topicShort)
          )
        })
        chips.appendChild(chip)
      }
      sec.appendChild(chips)
    }

    // Helper Bot -> Many-to-many Lead Bot support list
    if (inbound.length > 0) {
      const list = el('div', 'bf-detail-list')
      const isCvd = this.cb.isCvdTheme?.() ?? false
      for (const edge of inbound.slice(0, 6)) {
        const leadBot = this.cb.getBotById(edge.peerBotId)
        const slot: SquadColorSlot = squadGraph.leadColorSlotById.get(edge.peerBotId) ?? 0
        const row = el('button', 'bf-detail-lead-row')
        row.type = 'button'
        row.title = msg.cardCollabInbound(edge.peerBotName, edge.topicShort)
        row.setAttribute('aria-label', msg.cardCollabInbound(edge.peerBotName, edge.topicShort))
        row.appendChild(createReplyAssistSvg('bf-detail-lead-dir'))

        if (isCvd) {
          row.appendChild(
            el(
              'span',
              `bf-squad-cvd-glyph bf-squad-fg--${slot}`,
              `${SQUAD_CVD_SHAPES[slot]} ${SQUAD_CVD_TAGS[slot]}`
            )
          )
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
          void this.runTaskFocusAndClose(() =>
            this.cb.onFocusPeerCollab(bot.id, edge.targetChatId, edge.topicShort)
          )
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
    sec.setAttribute('aria-label', msg.detailSectionPlanned)

    const items = detail.plannedItems
    const visible = this.state.expandedPlanned
      ? items
      : items.slice(0, plan.plannedInitialLimit)

    const list = el('div', 'bf-detail-list')
    for (const item of visible) {
      const row = el('button', 'bf-detail-row bf-detail-row--planned')
      row.type = 'button'
      row.dataset.itemUid = item.uid
      row.appendChild(createPlannedSvg('bf-detail-row-icon bf-detail-icon--planned'))
      const textCol = el('div', 'bf-detail-row-text')
      textCol.appendChild(el('span', 'bf-detail-row-title', sanitizeDisplayTitle(item.title)))
      row.appendChild(textCol)
      row.addEventListener('click', () => {
        if (hasActiveTextSelection()) return
        void this.runTaskFocusAndClose(() =>
          item.chatId
            ? this.cb.onFocusNeedsYou(bot.id, item.uid, item.chatId)
            : this.cb.onFocusBot(bot)
        )
      })
      list.appendChild(row)
    }
    sec.appendChild(list)

    if (items.length > plan.plannedInitialLimit) {
      const rest = items.length - plan.plannedInitialLimit
      const toggleLabel = this.state.expandedPlanned
        ? msg.detailCollapseList
        : msg.detailExpandMore(rest)
      const toggle = el(
        'button',
        'bf-detail-expand-btn bf-tabular-nums',
        this.state.expandedPlanned ? '▴' : `▾ +${rest}`
      )
      toggle.type = 'button'
      toggle.title = toggleLabel
      toggle.setAttribute('aria-label', toggleLabel)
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
    sec.setAttribute('aria-label', msg.detailSectionRecentCompleted)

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
        void this.runTaskFocusAndClose(() =>
          this.cb.onFocusCompletion
            ? this.cb.onFocusCompletion(item.id)
            : this.cb.onFocusBot(bot)
        )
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

  private focusInitialOpenTarget(backFace: HTMLElement): void {
    if (this.pendingFocusFirstNeedsYouCta) {
      const firstNyCta = backFace.querySelector<HTMLElement>('.bf-detail-ny-cta')
      if (firstNyCta) {
        this.pendingFocusFirstNeedsYouCta = false
        firstNyCta.focus()
        return
      }
    }
    const closeBtn = backFace.querySelector<HTMLElement>('.bf-detail-flip-btn')
    ;(closeBtn ?? backFace).focus()
  }

  private renderFooter(bot: FleetBotNode, _detail: FleetBotDetail | null): void {
    const footer = this.footerEl
    if (!footer) return
    const { msg } = this.cb.getLocaleAndMsg()
    const isChatsTab = this.state.activeTab === 'chats'

    footer.className = `bf-detail-footer${isChatsTab ? ' is-chats-tab' : ''}`
    const frag = document.createDocumentFragment()

    // On Chats tab, row #1 IS Main Chat; omit duplicate primary CTA to save vertical space
    if (!isChatsTab) {
      const homeBtn = el('button', 'bf-detail-cta-primary')
      homeBtn.type = 'button'
      homeBtn.title = msg.detailCtaHomeChat
      homeBtn.setAttribute('aria-label', msg.detailCtaHomeChat)
      homeBtn.appendChild(createHomeChatSvg('bf-detail-cta-svg'))
      homeBtn.appendChild(el('span', '', `${msg.detailChatsSourceHome} ↗`))
      homeBtn.addEventListener('click', () => {
        void this.runTaskFocusAndClose(() => this.cb.onFocusBot(bot))
      })
      frag.appendChild(homeBtn)
    }

    footer.hidden = isChatsTab
    footer.replaceChildren(frag)
  }
}
