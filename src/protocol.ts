import type {} from 'orca'

export type BotState =
  | 'running_needs_you'
  | 'needs_you'
  | 'running'
  | 'waiting'
  | 'just_finished'
  | 'planned'
  | 'error'
  | 'idle'

export type FleetTheme = 'follow' | 'glass-light' | 'glass-dark' | 'terminal' | 'cvd'

export const FLEET_THEMES: readonly FleetTheme[] = [
  'follow',
  'glass-light',
  'glass-dark',
  'terminal',
  'cvd'
]

export type FleetViewMode = 'deck' | 'office' | 'gantry' | 'kanban' | 'state'

export const FLEET_VIEW_MODES: readonly FleetViewMode[] = [
  'deck',
  'office',
  'gantry',
  'kanban',
  'state'
]

export type StateMachineNodeId =
  | 'needs_you'
  | 'error'
  | 'running'
  | 'waiting'
  | 'just_finished'
  | 'planned'
  | 'idle'

export interface FleetStateTransitionEvent {
  id: string
  botId: string
  botName: string
  from: StateMachineNodeId
  to: StateMachineNodeId
  at: number
}

export interface FleetStateHistoryResponse {
  transitions: FleetStateTransitionEvent[]
  observedStateSinceByBotId: Record<string, number>
  trackingSinceAt: number
  capped: boolean
}

export type WorkerRunState = 'working' | 'waiting' | 'blocked' | 'done' | 'failed'

export type BotItemStatus = 'needs_you' | 'waiting' | 'planned' | 'in_progress'

export type CompletionOutcome = 'success' | 'failed' | 'unknown'

export type CompletionOrigin = 'bot_home' | 'worker'

export interface FleetRecentCompletion {
  id: string
  botId: string
  botName: string
  groupId: string
  completedAt: number
  summary: string
  chatId: string | null
  prLink: WorkerPrLink | null
  branch: string | null
  outcome: CompletionOutcome
  origin?: CompletionOrigin
  readAt: number | null
}

export interface FleetRecentCompletionsStoreV1 {
  version: 1
  items: FleetRecentCompletion[]
  dismissedAtByBotId: Record<string, number>
}

export interface FleetItemWaitInfo {
  text: string
  at: number | null
}

export interface FleetBotItem {
  uid: string
  number: number | null
  status: BotItemStatus
  title: string
  doneMeans?: string | null
  question: string | null
  wait: FleetItemWaitInfo | null
  snoozedUntil?: number | null
  chatId: string | null
  chatKind: string | null
  prLink: WorkerPrLink | null
  dispatchRefs?: string[]
  createdAt?: number | null
  updatedAt: number
}

export type FleetAutomationKind = 'schedule' | 'event' | 'once'

export type FleetAutomationStatus = 'ok' | 'stale' | 'unsupported' | 'empty'

export interface FleetKanbanItem {
  uid: string
  number: number | null
  status: BotItemStatus
  title: string
  doneMeans: string | null
  question: string | null
  waitText: string | null
  waitAt: number | null
  chatId: string | null
  chatKind: string | null
  prLink: WorkerPrLink | null
  dispatchRefs: string[]
  createdAt: number | null
  updatedAt: number
}

export interface FleetKanbanTruncatedCounts {
  planned: number
  inProgress: number
  waiting: number
  needsYou: number
}

export interface FleetKanbanBotData {
  botId: string
  plannedItems: FleetKanbanItem[]
  inProgressItems: FleetKanbanItem[]
  waitingItems: FleetKanbanItem[]
  needsYouItems: FleetKanbanItem[]
  truncatedCounts: FleetKanbanTruncatedCounts
}

export interface FleetAutomationItem {
  id: string
  botId: string
  name: string
  kind: FleetAutomationKind
  scheduleLabel: string
  nextRunAt: number | null
}

export interface FleetKanbanDataResponse {
  generatedAt: number
  seq: number
  bots: Record<string, FleetKanbanBotData>
  automations: FleetAutomationItem[]
  automationsStatus: FleetAutomationStatus
}

export interface FleetKanbanDoneItem {
  uid: string
  number: number | null
  title: string
  doneMeans: string | null
  chatId: string | null
  chatKind: string | null
  prLink: WorkerPrLink | null
  dispatchRefs: string[]
  createdAt: number | null
  updatedAt: number
  closedAt: number | null
}

export interface FleetBotDoneHistoryResponse {
  ok: boolean
  botId: string
  items: FleetKanbanDoneItem[]
  nextCursor: string | null
  fromCache?: boolean
  error?: string
}

export interface FleetItemDetailOption {
  label: string
  detail: string
}

export interface FleetItemDetailQuestion {
  prompt: string
  multi: boolean
  recommended: number | null
  options: FleetItemDetailOption[]
}

export interface FleetItemDetailAttachments {
  imageCount: number
  fileCount: number
  htmlRefCount: number
  names: string[]
}

export interface FleetItemPendingReply {
  askEventId: string
  sentAt: number
  uncertain?: boolean
}

export type FleetItemDetailMode = 'structured' | 'free_text' | 'not_needs_you'

export type FleetItemDetailErrorCode = 'invalid_input' | 'ownership_mismatch' | 'cli_error'

export interface FleetItemDetailSuccess {
  ok: true
  botId: string
  itemNumber: number
  status: string
  version: number
  askEventId: string | null
  mode: FleetItemDetailMode
  title: string
  context: string
  questions: FleetItemDetailQuestion[]
  attachments: FleetItemDetailAttachments
  chatId: string | null
  pendingReply: FleetItemPendingReply | null
  fromCache?: boolean
}

export interface FleetItemDetailFailure {
  ok: false
  code: FleetItemDetailErrorCode
  error?: string
}

export type FleetItemDetailResponse = FleetItemDetailSuccess | FleetItemDetailFailure

export interface FleetReplyAnswerInput {
  questionIndex: number
  optionIndices: number[]
}

export type FleetReplyNeedsYouMode = 'structured' | 'free_text'

export interface FleetReplyNeedsYouInput {
  botId: string
  itemNumber: number
  expectedVersion: number
  expectedAskEventId: string
  mode: FleetReplyNeedsYouMode
  answers?: FleetReplyAnswerInput[]
  customText?: string
}

export type FleetReplyNeedsYouErrorCode =
  | 'invalid_input'
  | 'ownership_mismatch'
  | 'not_needs_you'
  | 'stale_ask'
  | 'stale_version'
  | 'chat_unmounted'
  | 'already_sent'
  | 'send_uncertain'
  | 'cli_error'

export interface FleetReplyNeedsYouSuccess {
  ok: true
  code: 'sent'
  sentAt: number
  requestId: string
}

export interface FleetReplyNeedsYouFailure {
  ok: false
  code: FleetReplyNeedsYouErrorCode
  refreshedDetail?: FleetItemDetailResponse
  error?: string
}

export type FleetReplyNeedsYouResponse = FleetReplyNeedsYouSuccess | FleetReplyNeedsYouFailure

export interface FleetPeerEdge {
  peerBotId: string
  peerBotName: string
  direction: 'outbound' | 'inbound'
  kind: 'pending' | 'recent'
  targetChatId: string | null
  topicShort: string
  updatedAt?: number | null
  sourceChatId?: string | null
  sourceDispatchId?: string | null
  peerState?: BotState | null
  peerPaused?: boolean
}

export interface FleetWaitingDetailItem {
  uid: string
  number: number | null
  title: string
  waitText: string | null
  waitAt: number | null
  chatId: string | null
  prLink: WorkerPrLink | null
  targetPeerBotId: string | null
  targetPeerBotName: string | null
  targetPeerState: BotState | null
}

export interface FleetDetailItem {
  uid: string
  number: number | null
  title: string
  question: string | null
  chatId: string | null
  prLink: WorkerPrLink | null
}

export interface FleetBotDetail {
  ok: boolean
  botId: string
  name: string
  roleSummary: string
  state: BotState
  waitingLabel: string | null
  inProgressItems: FleetDetailItem[]
  waitingItems: FleetWaitingDetailItem[]
  needsYouItems: FleetNeedsYouItem[]
  plannedItems: FleetDetailItem[]
  peerEdges: FleetPeerEdge[]
  recentCompletions?: FleetRecentCompletion[]
  automations?: FleetAutomationItem[]
  generatedAt: number
  error?: string
}

export interface WorkerPrLink {
  label: string
  url: string
}

export interface FleetWorkerNode {
  id: string
  workspaceListId: string | null
  worktreeId: string | null
  path: string
  name: string
  repo: string | null
  branch: string | null
  agent: string | null
  state: WorkerRunState
  taskTitle: string | null
  terminalId: string | null
  dispatchId: string | null
  taskId: string | null
  originChatId?: string | null
  sessionId?: string | null
  paneKey?: string | null
  prLink: WorkerPrLink | null
  lastActivityAt: number
}

export interface FleetNeedsYouItem {
  uid: string
  number: number | null
  title: string
  question: string | null
  chatId: string | null
  chatKind: string | null
  prLink: WorkerPrLink | null
}

export interface FleetBotNode {
  id: string
  dirName: string
  name: string
  agent: string
  workspaceListId: string | null
  path: string
  avatarKey: string | null
  avatarColor: string | null
  groupId: string
  groupLocked: boolean
  state: BotState
  unread: boolean
  needsYouCount: number
  needsYouItems: FleetNeedsYouItem[]
  waitingCount: number
  plannedCount: number
  inProgressCount: number
  waitingLabel: string | null
  peerEdges: FleetPeerEdge[]
  runningWorkerCount: number
  workers: FleetWorkerNode[]
  lastActivityAt: number
  justFinishedAt: number | null
  specialty: string
  paused?: boolean
  openChatsCount?: number
}

export interface FleetGroup {
  id: string
  name: string
  order: number
  isCustom: boolean
  isCustomName?: boolean
  isSystemDefault?: boolean
}

export interface FleetGroupAssignment {
  groupId: string
  locked: boolean
}

export interface FleetGroupsStoreV1 {
  version: 1
  groups: FleetGroup[]
  assignments: Record<string, FleetGroupAssignment>
  autoBannerDismissed: boolean
  expandedGroupId: string | null
}

export interface FleetSummaryCounts {
  totalBots: number
  needsYouBots: number
  needsYouItems: number
  runningBots: number
  runningWorkers: number
  waitingBots: number
  justFinishedBots: number
  plannedBots: number
  errorBots: number
}

export interface FleetSnapshot {
  seq: number
  generatedAt: number
  groups: FleetGroup[]
  bots: FleetBotNode[]
  recentCompletions?: FleetRecentCompletion[]
  summary: FleetSummaryCounts
  autoBannerVisible: boolean
  expandedGroupId: string | null
  ownerAvatarDataUrl: string | null
  theme: FleetTheme
  viewMode: FleetViewMode
  degraded: {
    cliUnavailable: boolean
    walWatcherActive: boolean
  }
}

export interface FleetPatch {
  seq: number
  generatedAt: number
  updatedBots: FleetBotNode[]
  removedBotIds: string[]
  groups?: FleetGroup[]
  recentCompletions?: FleetRecentCompletion[]
  summary: FleetSummaryCounts
  autoBannerVisible?: boolean
  expandedGroupId?: string | null
  ownerAvatarDataUrl?: string | null
  theme?: FleetTheme
  viewMode?: FleetViewMode
}

export interface AvatarPayload {
  botId: string
  avatarKey: string | null
  dataUrl: string | null
  kind: 'image' | 'mascot' | 'initial'
  initials: string
  bgColor: string
}

export interface FocusResult {
  ok: boolean
  method:
    | 'workspace.open'
    | 'worktree.activate'
    | 'terminal.focus'
    | 'terminal.switch'
    | 'bot.chats.open'
    | 'none'
  fallbackToHome?: boolean
  error?: string
}

export type BotChatState = 'blocked' | 'working' | 'waiting' | 'unread' | 'idle' | 'ended'

export type BotChatLastTurnOutcome = 'success' | 'failure' | 'interruption'

export interface BotChatLastTurn {
  state: string
  at: number | null
  outcome: BotChatLastTurnOutcome | null
}

export type BotChatSource = 'home' | 'collab' | 'side'

export type BotChatCloseRefusalCategory =
  | 'active'
  | 'open_work'
  | 'viewing'
  | 'external_or_group'
  | 'other'

export interface BotChatCloseRefusal {
  id: string
  reason: string
  category?: BotChatCloseRefusalCategory
}

export interface FleetBotChatItem {
  id: string
  title: string
  summary: string
  isFallbackTitle: boolean
  state: BotChatState
  home: boolean
  homeOf?: string | null
  closed: boolean
  source: BotChatSource
  lastActivityAt: number
  lastTurn?: BotChatLastTurn
}

export interface FleetBotChatsResponse {
  ok: boolean
  botId: string
  canCloseChats?: boolean
  openChats: FleetBotChatItem[]
  closedChats: FleetBotChatItem[]
  openTotal: number
  closedTotal: number
  fetchedAt: number
  error?: string
}

export interface FleetCloseBotChatsResponse {
  ok: boolean
  botId: string
  closedIds: string[]
  tabClosedIds?: string[]
  refused: BotChatCloseRefusal[]
  chats?: FleetBotChatsResponse
  error?: string
}

export type GroupSuggestionErrorCode =
  | 'empty_input'
  | 'invalid_json'
  | 'missing_groups'
  | 'no_valid_groups'
  | 'no_matching_bots'

export interface SuggestedGroupInput {
  name: string
  botIds: string[]
}

export interface ParsedSuggestedGroup {
  id: string | null
  name: string
  botIds: string[]
  lockedBotIds: string[]
  isPreservedLocked?: boolean
}

export interface ParsedGroupSuggestion {
  groups: ParsedSuggestedGroup[]
  uncategorizedBotIds: string[]
  lockedKeptBotIds: string[]
  ignoredUnknownBotIds: string[]
  duplicateBotIds: string[]
  truncatedGroupCount: number
  respectLocked: boolean
}

export type ParseGroupSuggestionResult =
  | { ok: true; suggestion: ParsedGroupSuggestion }
  | { ok: false; errorCode: GroupSuggestionErrorCode }

export interface ApplyGroupSuggestionStats {
  groupCount: number
  movedCount: number
  lockedKeptCount: number
  uncategorizedCount: number
}

export interface GroupActionResult {
  ok: boolean
  snapshot: FleetSnapshot
  undoToken?: FleetGroupsStoreV1
  error?: string
}

export interface ApplyGroupSuggestionResult extends GroupActionResult {
  stats?: ApplyGroupSuggestionStats
  errorCode?: GroupSuggestionErrorCode
}

export const GROUPS_STORAGE_KEY = 'fleet.groups.v1'
export const OWNER_AVATAR_STORAGE_KEY = 'fleet.ownerAvatar.v1'
export const THEME_STORAGE_KEY = 'fleet.theme.v1'
export const VIEW_MODE_STORAGE_KEY = 'fleet.viewMode.v1'
export const FLOW_SPLIT_RATIO_STORAGE_KEY = 'fleet.flowSplitRatio.v1'
export const DEFAULT_FLOW_SPLIT_RATIO = 0.38
export const MIN_FLOW_SPLIT_RATIO = 0.20
export const MAX_FLOW_SPLIT_RATIO = 0.56
export const RECENT_COMPLETIONS_STORAGE_KEY = 'fleet.recentCompletions.v1'
export const MAX_OWNER_AVATAR_BYTES = 65_536 // 64 KiB
export const MAX_RECENT_COMPLETIONS = 20
export const MAX_COMPLETION_SUMMARY_CHARS = 120
export const RECENT_COMPLETION_UNREAD_TTL_MS = 24 * 60 * 60 * 1000 // 24h
export const RECENT_COMPLETION_READ_TTL_MS = 2 * 60 * 60 * 1000 // 2h
export const JUST_FINISHED_TTL_MS = 30_000
export const JUST_FINISHED_FADE_WINDOW_MS = 1_200

export function validateFleetTheme(raw: unknown): FleetTheme {
  if (raw === 'glass') return 'glass-dark'
  if (
    raw === 'follow' ||
    raw === 'glass-light' ||
    raw === 'glass-dark' ||
    raw === 'terminal' ||
    raw === 'cvd'
  ) {
    return raw
  }
  return 'follow'
}

export function validateFleetViewMode(_raw: unknown): FleetViewMode {
  return 'deck'
}

export function clampFlowSplitRatio(raw: unknown): number {
  if (typeof raw !== 'number' || !Number.isFinite(raw)) {
    return DEFAULT_FLOW_SPLIT_RATIO
  }
  if (raw < MIN_FLOW_SPLIT_RATIO) return MIN_FLOW_SPLIT_RATIO
  if (raw > MAX_FLOW_SPLIT_RATIO) return MAX_FLOW_SPLIT_RATIO
  return raw
}

const OWNER_AVATAR_DATA_URL_RE = /^data:image\/(png|jpeg|webp);base64,([A-Za-z0-9+/]+={0,2})$/

export function validateOwnerAvatarDataUrl(raw: unknown): string | null {
  if (typeof raw !== 'string') return null
  const trimmed = raw.trim()
  if (trimmed.length === 0 || trimmed.length > 96_000) return null
  const match = trimmed.match(OWNER_AVATAR_DATA_URL_RE)
  if (!match) return null
  const b64 = match[2]
  if (b64.length % 4 !== 0) return null
  const padding = b64.endsWith('==') ? 2 : b64.endsWith('=') ? 1 : 0
  const decodedBytes = (b64.length * 3) / 4 - padding
  if (decodedBytes <= 0 || decodedBytes > MAX_OWNER_AVATAR_BYTES) return null
  return trimmed
}

export function isBotActiveState(state: BotState): boolean {
  return state !== 'idle'
}

export function getBotStatePriority(state: BotState): number {
  switch (state) {
    case 'running_needs_you':
      return 0
    case 'needs_you':
      return 1
    case 'error':
      return 2
    case 'running':
      return 3
    case 'waiting':
      return 4
    case 'just_finished':
      return 5
    case 'planned':
      return 6
    case 'idle':
      return 7
  }
}

export function computeSummary(bots: readonly FleetBotNode[]): FleetSummaryCounts {
  let needsYouBots = 0
  let needsYouItems = 0
  let runningBots = 0
  let runningWorkers = 0
  let waitingBots = 0
  let justFinishedBots = 0
  let plannedBots = 0
  let errorBots = 0

  for (const bot of bots) {
    if (bot.state === 'needs_you' || bot.state === 'running_needs_you') {
      needsYouBots += 1
      needsYouItems += Math.max(1, bot.needsYouCount)
    }
    if (bot.state === 'running' || bot.state === 'running_needs_you') {
      runningBots += 1
    }
    if (bot.state === 'waiting') {
      waitingBots += 1
    }
    if (bot.state === 'just_finished') {
      justFinishedBots += 1
    }
    if (bot.state === 'planned') {
      plannedBots += 1
    }
    if (bot.state === 'error') {
      errorBots += 1
    }
    runningWorkers += bot.runningWorkerCount
  }

  return {
    totalBots: bots.length,
    needsYouBots,
    needsYouItems,
    runningBots,
    runningWorkers,
    waitingBots,
    justFinishedBots,
    plannedBots,
    errorBots
  }
}

export function normalizeFsPath(rawPath: string | null | undefined): string {
  if (!rawPath) return ''
  let normalized = rawPath.trim().replace(/\\/g, '/')
  while (normalized.length > 1 && normalized.endsWith('/')) {
    normalized = normalized.slice(0, -1)
  }
  return normalized
}

export function isSafeExternalUrl(rawUrl: string | null | undefined): boolean {
  if (!rawUrl || typeof rawUrl !== 'string') return false
  try {
    const parsed = new URL(rawUrl.trim())
    return parsed.protocol === 'https:' || parsed.protocol === 'http:'
  } catch {
    return false
  }
}

declare module 'orca' {
  interface PluginRequests {
    'fleet.connect': {
      input: { visible?: boolean }
      output: FleetSnapshot
    }
    'fleet.disconnect': {
      input: undefined
      output: { ok: true }
    }
    'fleet.ping': {
      input: { visible?: boolean }
      output: { ok: true; activePanels: number }
    }
    'fleet.snapshot': {
      input: { forceRefresh?: boolean } | undefined
      output: FleetSnapshot
    }
    'fleet.avatar': {
      input: { botId: string }
      output: AvatarPayload
    }
    'fleet.botDetail': {
      input: { botId: string }
      output: FleetBotDetail
    }
    'fleet.botChats': {
      input: { botId: string; includeClosed?: boolean }
      output: FleetBotChatsResponse
    }
    'fleet.focusBotChat': {
      input: { botId: string; chatId: string; focus?: boolean }
      output: FocusResult
    }
    'fleet.closeBotChats': {
      input: { botId: string; chatIds: string[]; includeClosed?: boolean }
      output: FleetCloseBotChatsResponse
    }
    'fleet.focusBot': {
      input: { botId: string }
      output: FocusResult
    }
    'fleet.focusPeerCollab': {
      input: { helperBotId: string; targetChatId?: string | null; topicShort?: string | null }
      output: FocusResult
    }
    'fleet.focusWorker': {
      input: { botId: string; workerId: string }
      output: FocusResult
    }
    'fleet.focusNeedsYou': {
      input: { botId: string; itemUid?: string; chatId?: string | null }
      output: FocusResult
    }
    'fleet.moveBot': {
      input: { botId: string; targetGroupId: string; lock?: boolean }
      output: GroupActionResult
    }
    'fleet.unlockBot': {
      input: { botId: string }
      output: GroupActionResult
    }
    'fleet.createGroup': {
      input: { name: string; moveBotId?: string }
      output: GroupActionResult
    }
    'fleet.renameGroup': {
      input: { groupId: string; name: string }
      output: GroupActionResult
    }
    'fleet.deleteGroup': {
      input: { groupId: string }
      output: GroupActionResult
    }
    'fleet.recomputeUnlocked': {
      input: undefined
      output: GroupActionResult
    }
    'fleet.applyGroupSuggestion': {
      input: {
        groups: SuggestedGroupInput[]
        respectLocked?: boolean
      }
      output: ApplyGroupSuggestionResult
    }
    'fleet.restoreGroupsStore': {
      input: { store: FleetGroupsStoreV1 }
      output: GroupActionResult
    }
    'fleet.dismissAutoBanner': {
      input: undefined
      output: GroupActionResult
    }
    'fleet.setExpandedGroup': {
      input: { groupId: string | null }
      output: { ok: true }
    }
    'fleet.setOwnerAvatar': {
      input: { dataUrl: string | null }
      output: { ok: boolean; ownerAvatarDataUrl: string | null; error?: string }
    }
    'fleet.setTheme': {
      input: { theme: FleetTheme }
      output: { ok: boolean; theme: FleetTheme; error?: string }
    }
    'fleet.setViewMode': {
      input: { viewMode?: FleetViewMode | string } | undefined
      output: { ok: boolean; viewMode: FleetViewMode; error?: string }
    }
    'fleet.getFlowSplitRatio': {
      input: undefined
      output: { ok: true; ratio: number }
    }
    'fleet.setFlowSplitRatio': {
      input: { ratio: number }
      output: { ok: boolean; ratio: number; error?: string }
    }
    'fleet.markCompletionRead': {
      input: { id?: string; botId?: string }
      output: { ok: boolean }
    }
    'fleet.markAllCompletionsRead': {
      input: undefined
      output: { ok: boolean }
    }
    'fleet.dismissCompletion': {
      input: { id: string }
      output: { ok: boolean }
    }
    'fleet.clearCompletions': {
      input: undefined
      output: { ok: boolean; previousStore?: FleetRecentCompletionsStoreV1 }
    }
    'fleet.restoreCompletionsStore': {
      input: { store: FleetRecentCompletionsStoreV1 }
      output: { ok: boolean; recentCompletions?: FleetRecentCompletion[] }
    }
    'fleet.focusCompletion': {
      input: { id: string }
      output: FocusResult
    }
    'fleet.kanbanData': {
      input: { includeAutomations?: boolean } | undefined
      output: FleetKanbanDataResponse
    }
    'fleet.botDoneHistory': {
      input: { botId: string; limit?: number; cursor?: string }
      output: FleetBotDoneHistoryResponse
    }
    'fleet.itemDetail': {
      input: { botId: string; itemNumber: number; forceRefresh?: boolean }
      output: FleetItemDetailResponse
    }
    'fleet.replyNeedsYou': {
      input: FleetReplyNeedsYouInput
      output: FleetReplyNeedsYouResponse
    }
    'fleet.stateHistory': {
      input: undefined
      output: FleetStateHistoryResponse
    }
  }

  interface PluginPanelEvents {
    'fleet.patch': FleetPatch
  }
}
