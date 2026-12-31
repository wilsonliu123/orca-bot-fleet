import {
  type BotChatCloseRefusal,
  type BotChatCloseRefusalCategory,
  type BotChatState,
  type BotState,
  type FleetAutomationItem,
  type FleetBotChatItem,
  type FleetBotChatsResponse,
  type FleetBotDetail,
  type FleetBotNode,
  type FleetCloseBotChatsResponse,
  type FleetDetailItem,
  type FleetGroup,
  type FleetNeedsYouItem,
  type FleetPeerEdge,
  type FleetRecentCompletion,
  type FleetWaitingDetailItem,
  type FleetWorkerNode,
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
import {
  type LocaleCode,
  type UiMessages,
  getLocalizedGroupName
} from './i18n.ts'
import {
  type Rect,
  type SquadGraph
} from './squad-graph.ts'
import {
  type NeedsYouReplyItemRef,
  type NeedsYouReplyStore,
  createNeedsYouReceiptElement
} from './needs-you-reply.ts'
import {
  type EntityBadgeKind,
  type FlowStatusGeoKind,
  createBroomCleanSvg,
  createEntityBadgeSvg,
  createFlowStatusGeoSvg,
  createHistoryUndoSvg,
  createLockSvg
} from './svg-icons.ts'
import { formatAutomationScheduleLabel } from './unified-flow-stage.ts'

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
export const LOW_PRIORITY_INITIAL_LIMIT = 5
export const LOW_PRIORITY_ORPHAN_THRESHOLD = 6

export type DetailGroupKey =
  | 'needs_you'
  | 'error'
  | 'running'
  | 'waiting'
  | 'planned_item'
  | 'automation'
  | 'done'

type DetailBadgeVisualState =
  | 'running'
  | 'waiting'
  | 'error'
  | 'needs_you'
  | 'planned'
  | 'armed'
  | 'done_unread'
  | 'done_read'
  | 'done_failed'
  | 'idle'

interface DetailTasksPlan {
  needsYouItems: FleetNeedsYouItem[]
  soloBlockedWorkers: FleetWorkerNode[]
  failedWorkers: FleetWorkerNode[]
  workingWorkers: FleetWorkerNode[]
  inProgressItems: FleetDetailItem[]
  inboundPendingEdges: FleetPeerEdge[]
  waitingWorkers: FleetWorkerNode[]
  waitingItems: FleetWaitingDetailItem[]
  uncoveredOutboundPendingEdges: FleetPeerEdge[]
  plannedItems: FleetDetailItem[]
  automations: FleetAutomationItem[]
  recentCompletions: FleetRecentCompletion[]
  needsYouTotal: number
  errorTotal: number
  runningTotal: number
  waitingTotal: number
  plannedTotal: number
  automationTotal: number
  doneTotal: number
  totalTasksCount: number
}

export function getChatStateCvdGlyph(state: BotChatState | 'error' | 'failure'): string {
  switch (state) {
    case 'error':
    case 'failure':
      return '▲'
    case 'blocked':
      return '◆'
    case 'working':
      return '●'
    case 'waiting':
      return '❚❚'
    case 'unread':
      return '✓'
    case 'ended':
      return '◌'
    case 'idle':
    default:
      return '○'
  }
}

function sliceLowPriority<T>(
  items: readonly T[],
  expanded: boolean
): { visible: T[]; hiddenCount: number } {
  if (expanded || items.length <= LOW_PRIORITY_ORPHAN_THRESHOLD) {
    return { visible: [...items], hiddenCount: 0 }
  }
  return {
    visible: items.slice(0, LOW_PRIORITY_INITIAL_LIMIT),
    hiddenCount: items.length - LOW_PRIORITY_INITIAL_LIMIT
  }
}

function formatDetailWorkerSubtitle(wk: FleetWorkerNode): string | null {
  const branch = formatBranchLabel(wk.branch)
  if (branch) return `⎇ ${branch}`
  const repo = typeof wk.repo === 'string' ? wk.repo.trim() : ''
  return repo || null
}

function buildDetailTasksPlan(detail: FleetBotDetail, bot: FleetBotNode | null): DetailTasksPlan {
  const needsYouItems = detail.needsYouItems
  const nyChatIds = new Set<string>()
  const nyTitles = new Set<string>()
  for (const ny of needsYouItems) {
    if (ny.chatId) nyChatIds.add(ny.chatId)
    const normTitle = sanitizeDisplayTitle(ny.title).toLowerCase()
    if (normTitle) nyTitles.add(normTitle)
  }

  const soloBlockedWorkers: FleetWorkerNode[] = []
  const failedWorkers: FleetWorkerNode[] = []
  const workingWorkers: FleetWorkerNode[] = []
  const waitingWorkers: FleetWorkerNode[] = []
  const seenWorkerTitles = new Set<string>()

  for (const wk of bot?.workers ?? []) {
    if (wk.state === 'done') continue
    const title = sanitizeDisplayTitle(wk.taskTitle || wk.name, wk.name)
    const normTitle = title.toLowerCase()
    if (normTitle) seenWorkerTitles.add(normTitle)

    if (wk.state === 'failed') {
      failedWorkers.push(wk)
    } else if (wk.state === 'blocked') {
      const dupByChat = Boolean(wk.originChatId && nyChatIds.has(wk.originChatId))
      const dupByTitle = Boolean(normTitle && nyTitles.has(normTitle))
      if (!dupByChat && !dupByTitle) {
        soloBlockedWorkers.push(wk)
      }
    } else if (wk.state === 'waiting') {
      waitingWorkers.push(wk)
    } else if (wk.state === 'working') {
      workingWorkers.push(wk)
    }
  }

  const inProgressItems: FleetDetailItem[] = []
  const seenInProgressTitles = new Set<string>(seenWorkerTitles)
  for (const item of detail.inProgressItems) {
    const title = sanitizeDisplayTitle(item.title)
    if (!title) continue
    const norm = title.toLowerCase()
    if (seenInProgressTitles.has(norm)) continue
    seenInProgressTitles.add(norm)
    inProgressItems.push(item)
  }

  // Strictly pending edges only (defensive filter against any historical recent edge)
  const pendingEdges = detail.peerEdges.filter((e) => e.kind === 'pending')
  const inboundPendingEdges = pendingEdges.filter((e) => e.direction === 'inbound')
  const outboundPendingEdges = pendingEdges.filter((e) => e.direction === 'outbound')

  // Waiting + Outbound Pending merge & dedup by (peerBotId, chatId)
  const waitingItems = detail.waitingItems
  const coveredPeerChatKeys = new Set<string>()
  const coveredPeerNoChatTopics = new Set<string>()
  for (const item of waitingItems) {
    if (!item.targetPeerBotId) continue
    if (item.chatId) {
      coveredPeerChatKeys.add(`${item.targetPeerBotId}::${item.chatId}`)
    } else {
      const normTitle = sanitizeDisplayTitle(item.title || item.waitText).toLowerCase()
      if (normTitle) {
        coveredPeerNoChatTopics.add(`${item.targetPeerBotId}::${normTitle}`)
      }
    }
  }

  const uncoveredOutboundPendingEdges = outboundPendingEdges.filter((edge) => {
    if (edge.targetChatId && coveredPeerChatKeys.has(`${edge.peerBotId}::${edge.targetChatId}`)) {
      return false
    }
    const normTopic = sanitizeDisplayTitle(edge.topicShort).toLowerCase()
    if (normTopic && coveredPeerNoChatTopics.has(`${edge.peerBotId}::${normTopic}`)) {
      return false
    }
    return true
  })

  const plannedItems = detail.plannedItems
  const automations = detail.automations ?? []
  const recentCompletions = detail.recentCompletions ?? []

  const needsYouTotal = needsYouItems.length + soloBlockedWorkers.length
  const errorTotal = failedWorkers.length
  const runningTotal = workingWorkers.length + inProgressItems.length + inboundPendingEdges.length
  const waitingTotal =
    waitingWorkers.length + waitingItems.length + uncoveredOutboundPendingEdges.length
  const plannedTotal = plannedItems.length
  const automationTotal = automations.length
  const doneTotal = recentCompletions.length
  const totalTasksCount =
    needsYouTotal + errorTotal + runningTotal + waitingTotal + plannedTotal + automationTotal

  return {
    needsYouItems,
    soloBlockedWorkers,
    failedWorkers,
    workingWorkers,
    inProgressItems,
    inboundPendingEdges,
    waitingWorkers,
    waitingItems,
    uncoveredOutboundPendingEdges,
    plannedItems,
    automations,
    recentCompletions,
    needsYouTotal,
    errorTotal,
    runningTotal,
    waitingTotal,
    plannedTotal,
    automationTotal,
    doneTotal,
    totalTasksCount
  }
}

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
  expandedAutomations: boolean
  expandedDone: boolean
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
    expandedAutomations: false,
    expandedDone: false,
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
  _expandedReply = false
): Rect {
  const safeW = Math.max(240, Math.floor(viewportW))
  const safeH = Math.max(280, Math.floor(viewportH))
  const w =
    safeW <= 360
      ? Math.min(380, Math.max(280, safeW - 16))
      : Math.min(380, Math.max(280, safeW - 24))
  const h = Math.min(Math.max(240, safeH - 24), 600)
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
    'bf-detail-home-cta',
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
  const pendingEdges = detail.peerEdges.filter((e) => e.kind === 'pending')
  const outboundPendingEdges = pendingEdges.filter((e) => e.direction === 'outbound')
  const inboundPendingEdges = pendingEdges.filter((e) => e.direction === 'inbound')
  const hasWorking = workingTasks.length > 0 || inboundPendingEdges.length > 0
  const hasWaiting = detail.waitingItems.length > 0 || outboundPendingEdges.length > 0
  const hasNeedsYou = detail.needsYouItems.length > 0
  const hasCollab = pendingEdges.length > 0
  const hasPlanned = detail.plannedItems.length > 0
  const hasAutomations = (detail.automations?.length ?? 0) > 0
  const hasRecentCompleted = (detail.recentCompletions?.length ?? 0) > 0

  const plannedPromoted =
    detail.state === 'planned' && hasPlanned && !hasWorking && !hasWaiting && !hasNeedsYou
  const plannedInitialLimit = plannedPromoted ? PLANNED_PROMOTED_LIMIT : PLANNED_NORMAL_LIMIT

  const noTaskActivity =
    !hasWorking && !hasWaiting && !hasNeedsYou && !hasPlanned && !hasAutomations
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
  private chatsListHostEl: HTMLElement | null = null
  private pendingSilentDetailApply: (() => void) | null = null
  private pendingSilentChatsApply: (() => void) | null = null
  private selectionDeferredCleanup: (() => void) | null = null
  private deferredFlushTimer: ReturnType<typeof setTimeout> | null = null
  private isImeComposing = false
  private didAutoExpandNeedsYou = false
  private lastDetailFingerprint = ''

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
        const chev = toggleBtn.querySelector<HTMLElement>('.bf-detail-ny-chev')
        if (chev) chev.textContent = isOpen ? '▾' : '▸'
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
    this.didAutoExpandNeedsYou = false
    this.isImeComposing = false
    this.lastDetailFingerprint = ''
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
    if (this.deferredFlushTimer) {
      clearTimeout(this.deferredFlushTimer)
      this.deferredFlushTimer = null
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

  private isFocusInReplyPanel(): boolean {
    const active =
      typeof document !== 'undefined' ? (document.activeElement as HTMLElement | null) : null
    if (!active || !this.backFaceEl) return false
    if (typeof this.backFaceEl.contains === 'function' && !this.backFaceEl.contains(active)) {
      return false
    }
    return Boolean(typeof active.closest === 'function' && active.closest('[data-ny-reply-panel]'))
  }

  private shouldDeferSilentRefresh(): boolean {
    return hasActiveTextSelection() || this.isImeComposing || this.isFocusInReplyPanel()
  }

  private tryFlushDeferredSilentRefreshes(): void {
    if (!this.pendingSilentDetailApply && !this.pendingSilentChatsApply) return
    if (this.shouldDeferSilentRefresh()) return
    const detailFn = this.pendingSilentDetailApply
    const chatsFn = this.pendingSilentChatsApply
    this.clearSelectionDeferral()
    if (detailFn) this.runWithFocusPreservation(detailFn)
    if (chatsFn) this.runWithFocusPreservation(chatsFn)
  }

  private scheduleDeferredFlushCheck(): void {
    if (!this.pendingSilentDetailApply && !this.pendingSilentChatsApply) return
    if (this.deferredFlushTimer) clearTimeout(this.deferredFlushTimer)
    this.deferredFlushTimer = setTimeout(() => {
      this.deferredFlushTimer = null
      this.tryFlushDeferredSilentRefreshes()
    }, 10)
  }

  private runOrDeferSilentRefresh(kind: 'detail' | 'chats', apply: () => void): void {
    if (!this.shouldDeferSilentRefresh()) {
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
      this.tryFlushDeferredSilentRefreshes()
    }
    const onFocusOrCompositionEnd = () => {
      this.scheduleDeferredFlushCheck()
    }
    document.addEventListener('selectionchange', tryFlush)
    document.addEventListener('pointerup', tryFlush)
    document.addEventListener('focusout', onFocusOrCompositionEnd)
    document.addEventListener('compositionend', onFocusOrCompositionEnd)
    this.selectionDeferredCleanup = () => {
      document.removeEventListener('selectionchange', tryFlush)
      document.removeEventListener('pointerup', tryFlush)
      document.removeEventListener('focusout', onFocusOrCompositionEnd)
      document.removeEventListener('compositionend', onFocusOrCompositionEnd)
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
    this.chatsListHostEl = null
    this.activeFeedback = null
    this.feedbackPaused = false
    this.pendingFocusFirstNeedsYouCta = false
    this.isImeComposing = false
    this.didAutoExpandNeedsYou = false
    this.lastDetailFingerprint = ''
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
    backFace.addEventListener('compositionstart', () => {
      this.isImeComposing = true
    })
    backFace.addEventListener('compositionend', () => {
      this.isImeComposing = false
      this.scheduleDeferredFlushCheck()
    })
    backFace.addEventListener('focusout', () => {
      this.scheduleDeferredFlushCheck()
    })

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

    backFace.appendChild(header)
    backFace.appendChild(bodyWrap)
    backFace.appendChild(feedbackHost)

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

    this.renderHeader(bot, null)
    this.renderBody(bot, null)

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

  private computeDetailFingerprint(bot: FleetBotNode, detail: FleetBotDetail): string {
    const referencedPeerIds = new Set<string>()
    for (const w of detail.waitingItems) {
      if (w.targetPeerBotId) referencedPeerIds.add(w.targetPeerBotId)
    }
    for (const e of detail.peerEdges) {
      if (e.kind === 'pending') referencedPeerIds.add(e.peerBotId)
    }
    const peerStates = [...referencedPeerIds].sort().map((id) => {
      const peer = this.cb.getBotById(id)
      return peer ? [id, peer.name, peer.state, Boolean(peer.paused)] : [id, null, null, false]
    })
    return JSON.stringify({
      ok: detail.ok,
      botId: detail.botId,
      name: detail.name,
      roleSummary: detail.roleSummary,
      state: detail.state,
      waitingLabel: detail.waitingLabel,
      inProgressItems: detail.inProgressItems,
      waitingItems: detail.waitingItems,
      needsYouItems: detail.needsYouItems,
      plannedItems: detail.plannedItems,
      peerEdges: detail.peerEdges.filter((e) => e.kind === 'pending'),
      recentCompletions: detail.recentCompletions ?? [],
      automations: detail.automations ?? [],
      botState: bot.state,
      botName: bot.name,
      botGroupId: bot.groupId,
      botPaused: Boolean(bot.paused),
      workers: bot.workers.map((w) => ({
        id: w.id,
        name: w.name,
        state: w.state,
        branch: w.branch,
        repo: w.repo,
        taskTitle: w.taskTitle,
        originChatId: w.originChatId ?? null,
        prLink: w.prLink
      })),
      peerStates
    })
  }

  private maybeAutoExpandFirstNeedsYou(bot: FleetBotNode, detail: FleetBotDetail): void {
    if (this.didAutoExpandNeedsYou) return
    this.didAutoExpandNeedsYou = true
    const nyStore = this.cb.nyReplyStore
    if (!nyStore || this.state.activeTab !== 'tasks') return
    if (this.hasExpandedReplyInDrawer()) return

    const eligible = detail.needsYouItems.find((ny) => {
      if (ny.number === null) return false
      const entry = nyStore.getEntry(bot.id, ny.number)
      return !entry || entry.phase !== 'dispatched_waiting'
    })
    if (!eligible || eligible.number === null) return

    nyStore.toggle('drawer', {
      botId: bot.id,
      itemNumber: eligible.number,
      itemUid: eligible.uid,
      title: eligible.title,
      question: eligible.question,
      chatId: eligible.chatId
    })
    this.lastNySurfaceSig = nyStore.getSurfaceRenderSig('drawer')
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
          const nextFingerprint = this.computeDetailFingerprint(bot, detail)
          if (
            silent &&
            !isInitialDetail &&
            this.state.loadState === 'loaded' &&
            nextFingerprint === this.lastDetailFingerprint
          ) {
            this.currentDetail = detail
            return
          }
          this.currentDetail = detail
          this.lastDetailFingerprint = nextFingerprint
          const tasksPlan = buildDetailTasksPlan(detail, bot)
          const autoLandTab: DetailTabKey =
            isInitialDetail && !this.state.userPickedTab && tasksPlan.totalTasksCount === 0
              ? 'chats'
              : prevTab
          this.state = {
            ...this.state,
            activeTab: autoLandTab,
            loadState: 'loaded',
            skeletonVisible: false
          }
          if (isInitialDetail) {
            this.maybeAutoExpandFirstNeedsYou(bot, detail)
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

  private getChatsTabPriorityIndicator(): {
    tone: 'error' | 'amber' | 'blue' | 'waiting' | 'emerald'
    cvdGlyph: string
  } | null {
    const openChats = this.currentChats?.openChats
    if (!openChats || openChats.length === 0) return null
    if (openChats.some((c) => !c.closed && c.state === 'idle' && c.lastTurn?.outcome === 'failure')) {
      return { tone: 'error', cvdGlyph: '▲' }
    }
    if (openChats.some((c) => c.state === 'blocked')) {
      return { tone: 'amber', cvdGlyph: '◆' }
    }
    if (openChats.some((c) => c.state === 'working')) {
      return { tone: 'blue', cvdGlyph: '●' }
    }
    if (openChats.some((c) => c.state === 'waiting')) {
      return { tone: 'waiting', cvdGlyph: '❚❚' }
    }
    if (openChats.some((c) => c.state === 'unread')) {
      return { tone: 'emerald', cvdGlyph: '✓' }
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
    const nameEl = el('div', 'bf-detail-name', detail?.name || bot.name)
    if (roleSummary) {
      nameEl.title = roleSummary
    }
    nameRow.appendChild(nameEl)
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

    const headerActions = el('div', 'bf-detail-header-actions')
    const homeBtn = el('button', 'bf-detail-home-cta', `${msg.detailChatsSourceHome} ↗`)
    homeBtn.type = 'button'
    homeBtn.title = msg.detailCtaHomeChat
    homeBtn.setAttribute('aria-label', msg.detailCtaHomeChat)
    homeBtn.addEventListener('click', () => {
      void this.runTaskFocusAndClose(() => this.cb.onFocusBot(bot))
    })
    headerActions.appendChild(homeBtn)

    const flipBtn = el('button', 'bf-detail-flip-btn', '×')
    flipBtn.type = 'button'
    flipBtn.title = msg.detailCloseTooltip
    flipBtn.setAttribute('aria-label', msg.detailCloseTooltip)
    flipBtn.addEventListener('click', () => this.close())
    headerActions.appendChild(flipBtn)
    topRow.appendChild(headerActions)

    const frag = document.createDocumentFragment()
    frag.appendChild(topRow)

    // Clear text + exact total count dual segmented tablist
    const tablist = el('div', 'bf-mode-seg bf-detail-seg')
    tablist.setAttribute('role', 'tablist')
    tablist.setAttribute('aria-label', msg.detailTablistAriaLabel)

    const isTasks = this.state.activeTab === 'tasks'
    const isChats = this.state.activeTab === 'chats'
    const isCvd = this.cb.isCvdTheme?.() ?? false

    let totalTasksCount = 0
    let needsYouCount = 0
    if (detail) {
      const plan = buildDetailTasksPlan(detail, bot)
      totalTasksCount = plan.totalTasksCount
      needsYouCount = plan.needsYouTotal
    } else {
      needsYouCount = bot.needsYouCount
      const workingCount = Math.max(bot.inProgressCount, bot.runningWorkerCount)
      totalTasksCount = needsYouCount + workingCount + bot.waitingCount + bot.plannedCount
    }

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
    tasksTab.appendChild(el('span', 'bf-detail-tab-label', msg.detailTabTasks))
    tasksTab.appendChild(
      el('span', 'bf-detail-tab-count bf-tabular-nums', String(totalTasksCount))
    )
    if (needsYouCount > 0) {
      const nyBadge = el('span', 'bf-detail-tab-ny bf-tabular-nums')
      nyBadge.setAttribute('aria-hidden', 'true')
      nyBadge.appendChild(createFlowStatusGeoSvg('needs_you', 'bf-detail-tab-geo'))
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
    chatsTab.appendChild(el('span', 'bf-detail-tab-label', msg.detailTabChats))
    if (this.currentChats && this.currentChats.ok) {
      chatsTab.appendChild(
        el('span', 'bf-detail-tab-count bf-tabular-nums', String(this.currentChats.openTotal))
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
          const geoKind: FlowStatusGeoKind =
            prio.tone === 'error'
              ? 'error'
              : prio.tone === 'amber'
                ? 'needs_you'
                : prio.tone === 'blue'
                  ? 'running'
                  : prio.tone === 'waiting'
                    ? 'waiting'
                    : 'done'
          const geoWrap = el('span', `bf-detail-tab-prio bf-detail-tab-prio--${prio.tone}`)
          geoWrap.setAttribute('aria-hidden', 'true')
          geoWrap.appendChild(createFlowStatusGeoSvg(geoKind, 'bf-detail-tab-geo'))
          chatsTab.appendChild(geoWrap)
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

  private createDetailEntityBadge(
    entity: EntityBadgeKind,
    visualState: DetailBadgeVisualState,
    msg: UiMessages,
    rawDetail?: string | null
  ): HTMLElement {
    const badge = el('span', 'bf-entity-badge')
    badge.dataset.entity = entity
    badge.dataset.visualState = visualState
    badge.setAttribute('role', 'img')

    const entityLabel =
      entity === 'worker'
        ? msg.flowEntityWorker
        : entity === 'item'
          ? msg.flowEntityItem
          : entity === 'event'
            ? msg.flowEntityEvent
            : entity === 'schedule'
              ? msg.flowEntitySchedule
              : entity === 'home'
                ? msg.detailChatsSourceHome
                : msg.flowEntityChat
    const stateLabel =
      visualState === 'running'
        ? msg.stateNodeRunning
        : visualState === 'waiting'
          ? msg.stateNodeWaiting
          : visualState === 'error'
            ? msg.stateNodeError
            : visualState === 'needs_you'
              ? msg.stateNodeNeedsYou
              : visualState === 'armed'
                ? msg.flowVisualStateArmed
                : visualState === 'planned'
                  ? msg.stateNodePlanned
                  : visualState === 'done_failed'
                    ? msg.flowVisualStateFailed
                    : visualState === 'done_unread'
                      ? `${msg.kanbanColDone} · ${msg.receiptNewBadge}`
                      : visualState === 'done_read'
                        ? msg.kanbanColDone
                        : msg.stateNodeIdle
    const baseLabel = `${entityLabel} · ${stateLabel}`
    const trimmed = typeof rawDetail === 'string' ? rawDetail.trim() : ''
    badge.setAttribute('aria-label', baseLabel)
    badge.title = trimmed ? `${baseLabel} · ${trimmed}` : baseLabel
    badge.appendChild(createEntityBadgeSvg(entity, 'bf-entity-svg'))
    return badge
  }

  private createDetailGroupHeader(
    groupKey: DetailGroupKey,
    count: number,
    msg: UiMessages
  ): HTMLElement {
    const tone =
      groupKey === 'needs_you'
        ? 'ny'
        : groupKey === 'error'
          ? 'err'
          : groupKey === 'running'
            ? 'work'
            : groupKey === 'waiting'
              ? 'wait'
              : groupKey === 'done'
                ? 'done'
                : 'plan'
    const label =
      groupKey === 'needs_you'
        ? msg.stateNodeNeedsYou
        : groupKey === 'error'
          ? msg.stateNodeError
          : groupKey === 'running'
            ? msg.stateNodeRunning
            : groupKey === 'waiting'
              ? msg.stateNodeWaiting
              : groupKey === 'planned_item'
                ? msg.flowGroupPlannedItems
                : groupKey === 'automation'
                  ? msg.flowGroupAutomations
                  : msg.detailSectionRecentCompleted

    const hd = el('div', `bf-detail-group-hd t-${tone}`)
    hd.dataset.group = groupKey
    const geoWrap = el(
      'span',
      groupKey === 'running' ? 'bf-group-geo-wrap is-heartbeat' : 'bf-group-geo-wrap'
    )
    geoWrap.setAttribute('aria-hidden', 'true')
    geoWrap.appendChild(createFlowStatusGeoSvg(groupKey, 'bf-group-geo'))
    hd.appendChild(geoWrap)
    hd.appendChild(el('span', 'bf-detail-group-name', label))
    hd.appendChild(el('span', 'bf-detail-group-sep', '·'))
    hd.appendChild(el('span', 'bf-detail-group-count bf-tabular-nums', String(count)))
    return hd
  }

  private resolveHonestPeerStatusLabel(
    peerBot: FleetBotNode | undefined,
    edgeState: BotState | null | undefined,
    edgePaused: boolean | undefined,
    itemTargetState: BotState | null | undefined,
    msg: UiMessages
  ): string {
    if (peerBot?.paused || edgePaused) {
      return msg.badgePaused
    }
    const state = peerBot?.state ?? edgeState ?? itemTargetState ?? 'idle'
    if (state === 'needs_you' || state === 'running_needs_you') return msg.stateNodeNeedsYou
    if (state === 'running') return msg.stateNodeRunning
    if (state === 'waiting') return msg.stateNodeWaiting
    if (state === 'error') return msg.stateNodeError
    return msg.stateNodeIdle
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
      this.syncBodyScrollFade()
      return
    }

    const plan = buildDetailTasksPlan(detail, bot)
    const hasAnyContent = plan.totalTasksCount > 0 || plan.doneTotal > 0

    if (!hasAnyContent) {
      if (detail.state === 'just_finished') {
        const doneRow = el('div', 'bf-detail-done-note')
        doneRow.appendChild(createFlowStatusGeoSvg('done', 'bf-detail-section-icon bf-detail-icon--emerald'))
        doneRow.appendChild(el('span', '', msg.detailJustFinishedNote))
        frag.appendChild(doneRow)
      } else {
        frag.appendChild(el('div', 'bf-detail-empty', msg.detailEmptyStandby))
      }
      body.replaceChildren(frag)
      this.syncBodyScrollFade()
      return
    }

    const nowMs = Date.now()

    // Strict 7-group order: needs_you -> error -> running -> waiting -> planned_item -> automation -> done
    if (plan.needsYouTotal > 0) {
      frag.appendChild(this.buildNeedsYouGroup(bot, plan, msg))
    }
    if (plan.errorTotal > 0) {
      frag.appendChild(this.buildErrorGroup(bot, plan, msg))
    }
    if (plan.runningTotal > 0) {
      frag.appendChild(this.buildRunningGroup(bot, plan, msg))
    }
    if (plan.waitingTotal > 0) {
      frag.appendChild(this.buildWaitingGroup(bot, detail, plan, nowMs, msg))
    }
    if (plan.plannedTotal > 0) {
      frag.appendChild(this.buildPlannedGroup(bot, plan, msg))
    }
    if (plan.automationTotal > 0) {
      frag.appendChild(this.buildAutomationGroup(bot, plan, msg))
    }
    if (plan.doneTotal > 0) {
      frag.appendChild(this.buildDoneGroup(bot, plan, nowMs, msg))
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

    const effectiveExpandedLimit =
      this.state.chatsQuery.trim().length === 0 &&
      chatsData.openChats.length === this.state.chatsExpandedLimit + 1
        ? this.state.chatsExpandedLimit + 1
        : this.state.chatsExpandedLimit

    const selection = selectVisibleBotChats({
      openChats: chatsData.openChats,
      query: this.state.chatsQuery,
      expandedLimit: effectiveExpandedLimit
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

    const effectiveExpandedLimit =
      this.state.chatsQuery.trim().length === 0 &&
      chatsData.openChats.length === this.state.chatsExpandedLimit + 1
        ? this.state.chatsExpandedLimit + 1
        : this.state.chatsExpandedLimit

    const selection = selectVisibleBotChats({
      openChats: chatsData.openChats,
      query: this.state.chatsQuery,
      expandedLimit: effectiveExpandedLimit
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
      const hasCollabPeers = selection.items.some(
        (c) => c.source === 'collab' && Boolean(this.resolveCollabPeerBotForChat(bot, c))
      )
      const openList = el(
        'div',
        `bf-chat-list${hasCollabPeers ? ' has-collab-peers' : ''}`
      )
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
    return getChatStateCvdGlyph(state)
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

    // R3 Single-layer .bf-entity-badge (home 16x16/1.55 wireframe or chat), honest state never swallowed
    const chatEntity: EntityBadgeKind = isHomeChat ? 'home' : 'chat'
    const chatVisualState: DetailBadgeVisualState =
      chat.state === 'blocked'
        ? 'needs_you'
        : chat.state === 'working'
          ? 'running'
          : chat.state === 'waiting'
            ? 'waiting'
            : chat.state === 'unread'
              ? 'done_unread'
              : lastTurnOutcome === 'failure'
                ? 'done_failed'
                : chat.closed || chat.state === 'ended'
                  ? 'done_read'
                  : 'idle'
    const leadBadge = this.createDetailEntityBadge(chatEntity, chatVisualState, msg)
    mainBtn.appendChild(leadBadge)

    const mid = el('div', 'bf-chat-mid')
    mid.appendChild(el('span', 'bf-chat-title', displayTitle))

    const cleanSummary =
      chat.summary && chat.summary.trim() !== displayTitle.trim() ? chat.summary.trim() : ''
    const relTime = formatRelativeTime(chat.lastActivityAt, nowMs, msg)

    // R3 isomorphic geometric status mark at start of .bf-chat-meta for non-idle open chats
    let metaStatusEl: HTMLElement | null = null
    if (!chat.closed) {
      if (chat.state === 'blocked') {
        metaStatusEl = el('span', 'bf-chat-state-tag bf-chat-state-tag--blocked')
        metaStatusEl.appendChild(createFlowStatusGeoSvg('needs_you', 'bf-chat-state-geo'))
        metaStatusEl.appendChild(el('span', '', msg.detailChatsStateBlocked))
      } else if (chat.state === 'working') {
        metaStatusEl = el('span', 'bf-chat-state-tag bf-chat-state-tag--working')
        metaStatusEl.appendChild(createFlowStatusGeoSvg('running', 'bf-chat-state-geo'))
        metaStatusEl.appendChild(el('span', '', msg.stateNodeRunning))
      } else if (chat.state === 'waiting') {
        metaStatusEl = el('span', 'bf-chat-state-tag bf-chat-state-tag--waiting')
        metaStatusEl.appendChild(createFlowStatusGeoSvg('waiting', 'bf-chat-state-geo'))
        metaStatusEl.appendChild(el('span', '', msg.detailChatsStateWaiting))
      } else if (chat.state === 'unread') {
        metaStatusEl = el('span', 'bf-chat-state-tag bf-chat-state-tag--unread')
        metaStatusEl.appendChild(createFlowStatusGeoSvg('done', 'bf-chat-state-geo'))
        metaStatusEl.appendChild(el('span', '', msg.detailChatsStateUnread))
      } else if (lastTurnOutcome === 'failure') {
        metaStatusEl = el('span', 'bf-fail-badge bf-chat-fail-badge')
        metaStatusEl.appendChild(createFlowStatusGeoSvg('error', 'bf-fail-geo'))
        metaStatusEl.appendChild(el('span', '', msg.detailChatsLastTurnFailed))
      } else if (lastTurnOutcome === 'interruption') {
        metaStatusEl = el('span', 'bf-chat-state-tag bf-chat-state-tag--interruption')
        metaStatusEl.appendChild(createFlowStatusGeoSvg('interruption', 'bf-chat-state-geo'))
        metaStatusEl.appendChild(el('span', '', msg.detailChatsLastTurnInterrupted))
      }
    }

    const hasMeta = Boolean(metaStatusEl || cleanSummary || relTime)
    if (hasMeta) {
      const meta = el('div', 'bf-chat-meta')
      if (metaStatusEl) {
        meta.appendChild(metaStatusEl)
      }
      if (cleanSummary) {
        meta.appendChild(el('span', 'bf-chat-summary', cleanSummary))
      }
      if (relTime) {
        meta.appendChild(el('span', 'bf-chat-time bf-tabular-nums', relTime))
      }
      mid.appendChild(meta)
    }
    mainBtn.appendChild(mid)

    // Right-aligned fixed trail column (optional collab peer avatar + always-visible arrow)
    // preserves exact timestamp vertical alignment across all rows AND DOM order: badge < mid < peerAvatar
    const trail = el('span', 'bf-chat-trail')
    if (chat.source === 'collab') {
      const peerBot = this.resolveCollabPeerBotForChat(bot, chat)
      if (peerBot) {
        const av = el('span', 'bf-chat-peer-av')
        av.dataset.avatarBot = peerBot.id
        av.title = peerBot.name
        this.cb.populateAvatarSlot(av, peerBot)
        trail.appendChild(av)
      }
    }

    const arrowGlyph = chat.closed ? '↺' : '↗'
    const arrow = el('span', 'bf-chat-arrow', isOpening ? '…' : arrowGlyph)
    arrow.setAttribute('aria-hidden', 'true')
    trail.appendChild(arrow)
    mainBtn.appendChild(trail)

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

  private buildWorkerRow(
    bot: FleetBotNode,
    wk: FleetWorkerNode,
    visualState: 'needs_you' | 'error' | 'running' | 'waiting',
    msg: UiMessages
  ): HTMLElement {
    const row = el('button', `bf-detail-row bf-detail-row--${wk.state}`)
    row.type = 'button'
    row.dataset.workerId = wk.id
    row.appendChild(this.createDetailEntityBadge('worker', visualState, msg))

    const textCol = el('div', 'bf-detail-row-text')
    const title = sanitizeDisplayTitle(wk.taskTitle || wk.name, wk.name)
    textCol.appendChild(el('span', 'bf-detail-row-title', title))
    const sub = formatDetailWorkerSubtitle(wk)
    if (sub) {
      textCol.appendChild(el('span', 'bf-detail-row-sub', sub))
    }
    row.appendChild(textCol)
    row.appendChild(el('span', 'bf-detail-row-arrow', '↗'))

    row.addEventListener('click', () => {
      if (hasActiveTextSelection()) return
      void this.runTaskFocusAndClose(() => this.cb.onFocusWorker(bot.id, wk.id))
    })
    return row
  }

  private buildNeedsYouGroup(
    bot: FleetBotNode,
    plan: DetailTasksPlan,
    msg: UiMessages
  ): HTMLElement {
    const sec = el('section', 'bf-detail-section')
    sec.setAttribute('aria-label', msg.stateNodeNeedsYou)
    sec.appendChild(this.createDetailGroupHeader('needs_you', plan.needsYouTotal, msg))

    const nyStore = this.cb.nyReplyStore
    const list = el('div', 'bf-detail-list')

    for (const ny of plan.needsYouItems) {
      const nyNumber = ny.number
      const nyEntry = nyStore && nyNumber !== null ? nyStore.getEntry(bot.id, nyNumber) : null
      const isDispatched = Boolean(nyEntry && nyEntry.phase === 'dispatched_waiting')
      const isOpen = Boolean(
        nyStore && nyNumber !== null && nyStore.isOpen('drawer', bot.id, nyNumber)
      )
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
      titleRow.appendChild(el('span', '', cleanTitle))
      if (hasDraft && !isOpen) {
        const draftDot = el('span', 'bf-ny-draft-dot')
        draftDot.title = msg.nyReplyDraftIndicatorTooltip
        titleRow.appendChild(draftDot)
      }
      content.appendChild(titleRow)
      if (ny.question && !nyStore && !ny.question.toLowerCase().includes(cleanTitle.toLowerCase())) {
        content.appendChild(el('div', 'bf-detail-ny-question', ny.question))
      }

      if (nyStore && nyRef) {
        const toggleBtn = el('button', 'bf-detail-ny-toggle')
        toggleBtn.type = 'button'
        toggleBtn.setAttribute('data-ny-toggle', String(nyRef.itemNumber))
        toggleBtn.setAttribute('aria-expanded', String(isOpen))
        toggleBtn.title = isOpen ? msg.nyReplyCollapseTooltip : msg.nyReplyExpandTooltip
        toggleBtn.appendChild(this.createDetailEntityBadge('item', 'needs_you', msg))
        toggleBtn.appendChild(content)
        const chev = el('span', 'bf-detail-ny-chev', isOpen ? '▾' : '▸')
        chev.setAttribute('aria-hidden', 'true')
        toggleBtn.appendChild(chev)
        toggleBtn.addEventListener('click', (e) => {
          e.stopPropagation()
          if (hasActiveTextSelection()) return
          nyStore.toggle('drawer', nyRef)
        })
        head.appendChild(toggleBtn)
      } else {
        const leadRow = el('div', 'bf-detail-ny-static')
        leadRow.appendChild(this.createDetailEntityBadge('item', 'needs_you', msg))
        leadRow.appendChild(content)
        head.appendChild(leadRow)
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

    for (const wk of plan.soloBlockedWorkers) {
      list.appendChild(this.buildWorkerRow(bot, wk, 'needs_you', msg))
    }

    sec.appendChild(list)
    return sec
  }

  private buildErrorGroup(
    bot: FleetBotNode,
    plan: DetailTasksPlan,
    msg: UiMessages
  ): HTMLElement {
    const sec = el('section', 'bf-detail-section')
    sec.setAttribute('aria-label', msg.stateNodeError)
    sec.appendChild(this.createDetailGroupHeader('error', plan.errorTotal, msg))

    const list = el('div', 'bf-detail-list')
    for (const wk of plan.failedWorkers) {
      list.appendChild(this.buildWorkerRow(bot, wk, 'error', msg))
    }
    sec.appendChild(list)
    return sec
  }

  private buildRunningGroup(
    bot: FleetBotNode,
    plan: DetailTasksPlan,
    msg: UiMessages
  ): HTMLElement {
    const sec = el('section', 'bf-detail-section')
    sec.setAttribute('aria-label', msg.stateNodeRunning)
    sec.appendChild(this.createDetailGroupHeader('running', plan.runningTotal, msg))

    const list = el('div', 'bf-detail-list')

    for (const wk of plan.workingWorkers) {
      list.appendChild(this.buildWorkerRow(bot, wk, 'running', msg))
    }

    for (const item of plan.inProgressItems) {
      const row = el('button', 'bf-detail-row bf-detail-row--working')
      row.type = 'button'
      row.dataset.itemUid = item.uid
      row.appendChild(this.createDetailEntityBadge('item', 'running', msg))

      const textCol = el('div', 'bf-detail-row-text')
      textCol.appendChild(el('span', 'bf-detail-row-title', sanitizeDisplayTitle(item.title)))
      if (item.prLink?.label) {
        textCol.appendChild(el('span', 'bf-detail-row-sub', item.prLink.label))
      }
      row.appendChild(textCol)
      row.appendChild(el('span', 'bf-detail-row-arrow', '↗'))
      row.addEventListener('click', () => {
        if (hasActiveTextSelection()) return
        void this.runTaskFocusAndClose(() =>
          this.cb.onFocusNeedsYou(bot.id, item.uid, item.chatId)
        )
      })
      list.appendChild(row)
    }

    // Inbound pending edges at end of Running (blue-framed chat badge + assisting Lead Bot subtitle)
    for (const edge of plan.inboundPendingEdges) {
      const leadBot = this.cb.getBotById(edge.peerBotId)
      const assistLabel = msg.cardCollabInbound(edge.peerBotName, '')
      const row = el('button', 'bf-detail-row bf-detail-row--inbound')
      row.type = 'button'
      row.title = msg.cardCollabInbound(edge.peerBotName, edge.topicShort)
      row.setAttribute('aria-label', msg.cardCollabInbound(edge.peerBotName, edge.topicShort))
      row.appendChild(this.createDetailEntityBadge('chat', 'running', msg))

      const textCol = el('div', 'bf-detail-row-text')
      textCol.appendChild(
        el('span', 'bf-detail-row-title', sanitizeDisplayTitle(edge.topicShort, assistLabel))
      )
      textCol.appendChild(el('span', 'bf-detail-row-sub', assistLabel))
      row.appendChild(textCol)

      if (leadBot) {
        const av = el('span', 'bf-detail-mini-avatar')
        av.dataset.avatarBot = leadBot.id
        av.title = leadBot.name
        this.cb.populateAvatarSlot(av, leadBot)
        row.appendChild(av)
      }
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
    return sec
  }

  private buildWaitingGroup(
    bot: FleetBotNode,
    detail: FleetBotDetail,
    plan: DetailTasksPlan,
    nowMs: number,
    msg: UiMessages
  ): HTMLElement {
    const sec = el('section', 'bf-detail-section')
    sec.setAttribute('aria-label', msg.stateNodeWaiting)
    sec.appendChild(this.createDetailGroupHeader('waiting', plan.waitingTotal, msg))

    const list = el('div', 'bf-detail-list')
    const outboundPending = detail.peerEdges.filter(
      (e) => e.direction === 'outbound' && e.kind === 'pending'
    )

    for (const wk of plan.waitingWorkers) {
      list.appendChild(this.buildWorkerRow(bot, wk, 'waiting', msg))
    }

    for (const item of plan.waitingItems) {
      const peerBot = item.targetPeerBotId ? this.cb.getBotById(item.targetPeerBotId) : undefined
      const matchedEdge = item.targetPeerBotId
        ? outboundPending.find(
            (e) =>
              e.peerBotId === item.targetPeerBotId &&
              (!item.chatId || !e.targetChatId || e.targetChatId === item.chatId)
          )
        : undefined
      const peerName = item.targetPeerBotName || peerBot?.name || null
      const peerStatusText = peerName
        ? this.resolveHonestPeerStatusLabel(
            peerBot,
            matchedEdge?.peerState,
            matchedEdge?.peerPaused,
            item.targetPeerState,
            msg
          )
        : null
      const relTime = formatRelativeTime(item.waitAt, nowMs, msg)
      const subParts = [
        peerName ? `${peerName} · ${peerStatusText}` : msg.detailWaitingExternal,
        relTime
      ].filter(Boolean)

      const row = el('button', 'bf-detail-row bf-detail-row--waiting')
      row.type = 'button'
      row.dataset.itemUid = item.uid
      row.appendChild(this.createDetailEntityBadge('item', 'waiting', msg))

      const textCol = el('div', 'bf-detail-row-text')
      const titleText = sanitizeDisplayTitle(
        item.title || item.waitText,
        peerName || msg.detailWaitingExternal
      )
      textCol.appendChild(el('span', 'bf-detail-row-title', titleText))
      textCol.appendChild(el('span', 'bf-detail-row-sub bf-tabular-nums', subParts.join(' · ')))
      row.appendChild(textCol)

      if (peerBot) {
        const av = el('span', 'bf-detail-mini-avatar')
        av.dataset.avatarBot = peerBot.id
        av.title = peerBot.name
        this.cb.populateAvatarSlot(av, peerBot)
        row.appendChild(av)
      }
      row.appendChild(el('span', 'bf-detail-row-arrow', '↗'))

      row.addEventListener('click', () => {
        if (hasActiveTextSelection()) return
        void this.runTaskFocusAndClose(() => {
          if (item.targetPeerBotId) {
            return this.cb.onFocusPeerCollab(
              item.targetPeerBotId,
              matchedEdge?.targetChatId ?? item.chatId,
              matchedEdge?.topicShort ?? item.title
            )
          }
          return this.cb.onFocusNeedsYou(bot.id, item.uid, item.chatId)
        })
      })
      list.appendChild(row)
    }

    // Uncovered outbound pending edges (never swallowed when waitingItems is non-empty)
    for (const edge of plan.uncoveredOutboundPendingEdges) {
      const peerBot = this.cb.getBotById(edge.peerBotId)
      const peerStatusText = this.resolveHonestPeerStatusLabel(
        peerBot,
        edge.peerState,
        edge.peerPaused,
        null,
        msg
      )
      const row = el('button', 'bf-detail-row bf-detail-row--waiting')
      row.type = 'button'
      row.title = msg.cardCollabOutbound(edge.peerBotName, edge.topicShort)
      row.setAttribute('aria-label', msg.cardCollabOutbound(edge.peerBotName, edge.topicShort))
      row.appendChild(this.createDetailEntityBadge('chat', 'waiting', msg))

      const textCol = el('div', 'bf-detail-row-text')
      const titleText = sanitizeDisplayTitle(
        edge.topicShort,
        msg.cardCollabOutbound(edge.peerBotName, '')
      )
      textCol.appendChild(el('span', 'bf-detail-row-title', titleText))
      textCol.appendChild(
        el('span', 'bf-detail-row-sub', `${edge.peerBotName} · ${peerStatusText}`)
      )
      row.appendChild(textCol)

      if (peerBot) {
        const av = el('span', 'bf-detail-mini-avatar')
        av.dataset.avatarBot = peerBot.id
        av.title = peerBot.name
        this.cb.populateAvatarSlot(av, peerBot)
        row.appendChild(av)
      }
      row.appendChild(el('span', 'bf-detail-row-arrow', '↗'))

      row.addEventListener('click', () => {
        if (hasActiveTextSelection()) return
        void this.runTaskFocusAndClose(() =>
          this.cb.onFocusPeerCollab(edge.peerBotId, edge.targetChatId, edge.topicShort)
        )
      })
      list.appendChild(row)
    }

    sec.appendChild(list)
    return sec
  }

  private buildPlannedGroup(
    bot: FleetBotNode,
    plan: DetailTasksPlan,
    msg: UiMessages
  ): HTMLElement {
    const sec = el('section', 'bf-detail-section')
    sec.setAttribute('aria-label', msg.flowGroupPlannedItems)
    sec.appendChild(this.createDetailGroupHeader('planned_item', plan.plannedTotal, msg))

    const { visible, hiddenCount } = sliceLowPriority(plan.plannedItems, this.state.expandedPlanned)
    const list = el('div', 'bf-detail-list')

    for (const item of visible) {
      const row = el('button', 'bf-detail-row bf-detail-row--planned')
      row.type = 'button'
      row.dataset.itemUid = item.uid
      row.appendChild(this.createDetailEntityBadge('item', 'planned', msg))
      const textCol = el('div', 'bf-detail-row-text')
      textCol.appendChild(el('span', 'bf-detail-row-title', sanitizeDisplayTitle(item.title)))
      row.appendChild(textCol)
      row.appendChild(el('span', 'bf-detail-row-arrow', '↗'))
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

    if (hiddenCount > 0 || (this.state.expandedPlanned && plan.plannedTotal > LOW_PRIORITY_ORPHAN_THRESHOLD)) {
      const rest = plan.plannedTotal - LOW_PRIORITY_INITIAL_LIMIT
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

  private buildAutomationGroup(
    bot: FleetBotNode,
    plan: DetailTasksPlan,
    msg: UiMessages
  ): HTMLElement {
    const sec = el('section', 'bf-detail-section')
    sec.setAttribute('aria-label', msg.flowGroupAutomations)
    sec.appendChild(this.createDetailGroupHeader('automation', plan.automationTotal, msg))

    const { visible, hiddenCount } = sliceLowPriority(
      plan.automations,
      this.state.expandedAutomations
    )
    const list = el('div', 'bf-detail-list')

    for (const auto of visible) {
      const entity: EntityBadgeKind = auto.kind === 'event' ? 'event' : 'schedule'
      const rawSchedule = auto.scheduleLabel?.trim() ?? ''
      const humanSchedule = formatAutomationScheduleLabel(auto.kind, rawSchedule, msg)

      const row = el('button', 'bf-detail-row bf-detail-row--automation')
      row.type = 'button'
      row.dataset.automationId = auto.id
      row.appendChild(this.createDetailEntityBadge(entity, 'armed', msg, rawSchedule))

      const textCol = el('div', 'bf-detail-row-text')
      textCol.appendChild(el('span', 'bf-detail-row-title', sanitizeDisplayTitle(auto.name)))
      const subEl = el('span', 'bf-detail-row-sub', humanSchedule)
      if (rawSchedule) {
        subEl.title = rawSchedule
      }
      textCol.appendChild(subEl)
      row.appendChild(textCol)
      row.appendChild(el('span', 'bf-detail-row-arrow', '↗'))
      row.addEventListener('click', () => {
        if (hasActiveTextSelection()) return
        void this.runTaskFocusAndClose(() => this.cb.onFocusBot(bot))
      })
      list.appendChild(row)
    }
    sec.appendChild(list)

    if (
      hiddenCount > 0 ||
      (this.state.expandedAutomations && plan.automationTotal > LOW_PRIORITY_ORPHAN_THRESHOLD)
    ) {
      const rest = plan.automationTotal - LOW_PRIORITY_INITIAL_LIMIT
      const toggleLabel = this.state.expandedAutomations
        ? msg.detailCollapseList
        : msg.detailExpandMore(rest)
      const toggle = el(
        'button',
        'bf-detail-expand-btn bf-tabular-nums',
        this.state.expandedAutomations ? '▴' : `▾ +${rest}`
      )
      toggle.type = 'button'
      toggle.title = toggleLabel
      toggle.setAttribute('aria-label', toggleLabel)
      toggle.addEventListener('click', () => {
        this.state = { ...this.state, expandedAutomations: !this.state.expandedAutomations }
        this.renderBody(bot, this.currentDetail)
      })
      sec.appendChild(toggle)
    }

    return sec
  }

  private buildDoneGroup(
    bot: FleetBotNode,
    plan: DetailTasksPlan,
    nowMs: number,
    msg: UiMessages
  ): HTMLElement {
    const sec = el('section', 'bf-detail-section bf-detail-section--recent')
    sec.setAttribute('aria-label', msg.detailSectionRecentCompleted)
    sec.appendChild(this.createDetailGroupHeader('done', plan.doneTotal, msg))

    const { visible, hiddenCount } = sliceLowPriority(plan.recentCompletions, this.state.expandedDone)
    const list = el('div', 'bf-detail-list')

    for (const item of visible) {
      const isFailed = item.outcome === 'failed'
      const isUnread = item.readAt === null
      const visualState: DetailBadgeVisualState = isFailed
        ? 'done_failed'
        : isUnread
          ? 'done_unread'
          : 'done_read'
      const entity: EntityBadgeKind =
        item.origin === 'worker' ? 'worker' : item.origin === 'item' ? 'item' : 'chat'

      const rowWrap = el(
        'div',
        `bf-detail-recent-item${isFailed ? ' is-failed' : isUnread ? ' is-unread' : ' is-read'}`
      )
      const rowBtn = el('button', 'bf-detail-row bf-detail-row--recent')
      rowBtn.type = 'button'
      rowBtn.appendChild(this.createDetailEntityBadge(entity, visualState, msg))

      const textCol = el('div', 'bf-detail-row-text')
      const summary = sanitizeDisplayTitle(item.summary, msg.receiptFallbackSummary)
      const titleLine = el('span', 'bf-detail-row-title')
      titleLine.appendChild(document.createTextNode(summary))
      if (isFailed) {
        const failPill = el('span', 'bf-fail-badge')
        failPill.appendChild(createFlowStatusGeoSvg('error', 'bf-fail-geo'))
        failPill.appendChild(el('span', '', msg.flowVisualStateFailed))
        titleLine.appendChild(failPill)
      }
      textCol.appendChild(titleLine)

      const rel = formatRelativeTime(item.completedAt, nowMs, msg)
      const branch = formatBranchLabel(item.branch)
      const subParts = [branch ? `⎇ ${branch}` : '', rel].filter(Boolean)
      if (subParts.length > 0) {
        textCol.appendChild(el('span', 'bf-detail-row-sub bf-tabular-nums', subParts.join(' · ')))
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

    if (
      hiddenCount > 0 ||
      (this.state.expandedDone && plan.doneTotal > LOW_PRIORITY_ORPHAN_THRESHOLD)
    ) {
      const rest = plan.doneTotal - LOW_PRIORITY_INITIAL_LIMIT
      const toggleLabel = this.state.expandedDone
        ? msg.detailCollapseList
        : msg.detailExpandMore(rest)
      const toggle = el(
        'button',
        'bf-detail-expand-btn bf-tabular-nums',
        this.state.expandedDone ? '▴' : `▾ +${rest}`
      )
      toggle.type = 'button'
      toggle.title = toggleLabel
      toggle.setAttribute('aria-label', toggleLabel)
      toggle.addEventListener('click', () => {
        this.state = { ...this.state, expandedDone: !this.state.expandedDone }
        this.renderBody(bot, this.currentDetail)
      })
      sec.appendChild(toggle)
    }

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
}
