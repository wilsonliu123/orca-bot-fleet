import type { FleetGroup } from '../protocol.ts'
import { de } from './locales/de.ts'
import { en } from './locales/en.ts'
import { es } from './locales/es.ts'
import { fr } from './locales/fr.ts'
import { ja } from './locales/ja.ts'
import { ko } from './locales/ko.ts'
import { pt } from './locales/pt.ts'
import { ru } from './locales/ru.ts'
import { tr } from './locales/tr.ts'
import { zhCN } from './locales/zh-CN.ts'
import { zhTW } from './locales/zh-TW.ts'

export type LocaleCode =
  | 'en'
  | 'zh-CN'
  | 'zh-TW'
  | 'ja'
  | 'ko'
  | 'es'
  | 'fr'
  | 'pt'
  | 'ru'
  | 'tr'
  | 'de'

export const SUPPORTED_LOCALES: readonly LocaleCode[] = [
  'en',
  'zh-CN',
  'zh-TW',
  'ja',
  'ko',
  'es',
  'fr',
  'pt',
  'ru',
  'tr',
  'de'
]

export interface UiMessages {
  appAriaLabel: string
  overviewTitle: string
  backToOverviewPrefix: string
  backToOverviewTooltip: string
  summaryAriaLabel: (needsYou: number, running: number) => string
  recomputeUnlocked: string
  recomputeUnlockedTooltip: string
  searchLabel: string
  searchPlaceholder: string
  searchEmpty: string
  organize: string
  done: string
  groupActionsLabel: string
  dockDragPrefix: string
  dockAriaLabel: string
  newGroupShort: string
  newGroupTitle: string
  hubYou: string
  hubFilterNeedsYou: string
  hubBotsCount: (count: number) => string
  hubTooltipFilterNy: string
  hubTooltipShowAll: string
  hubTooltipBackOverview: string
  ownerAvatarButtonAriaLabel: string
  ownerAvatarButtonTooltip: string
  ownerAvatarMenuTitle: string
  ownerAvatarChange: string
  ownerAvatarReset: string
  ownerAvatarTooLarge: string
  badgeNeedsYou: string
  sealNeedsYouAriaLabel: (count: number) => string
  sealRunningAriaLabel: string
  sealWaitingAriaLabel: (target: string | null) => string
  sealJustFinishedAriaLabel: string
  sealPlannedAriaLabel: (count: number) => string
  sealErrorAriaLabel: string
  groupCardTooltip: (name: string, count: number) => string
  botCardAriaLabel: (name: string) => string
  idleTileAriaLabel: (name: string) => string
  botMenuLabel: (name: string) => string
  botMenuTooltip: string
  unlockButtonTooltip: string
  unlockButtonAriaLabel: (name: string) => string
  badgeRunning: string
  badgeRunningCount: (count: number) => string
  badgeJustFinished: string
  badgeWaiting: string
  badgeWaitingTarget: (target: string) => string
  badgePlannedCount: (count: number) => string
  badgeError: string
  badgePaused: string
  pagerPrevTooltip: string
  pagerNextTooltip: string
  leafWorkerTooltip: (label: string) => string
  leafNeedsYouTooltip: (label: string) => string
  leafStackTooltip: string
  standbyEmptyGroup: string
  standbyNoNeedsYou: string
  standbyAllIdle: (total: number) => string
  idleMatrixAriaLabel: string
  idleMatrixHeader: (count: number) => string
  autoBannerText: (groupCount: number) => string
  autoBannerApply: string
  autoBannerEdit: string
  lockStateManual: string
  lockStateAuto: string
  botMenuHeader: (name: string, lockState: string) => string
  botMenuCreateAndMove: string
  botMenuUnlock: string
  groupMenuHeader: (name: string) => string
  groupMenuSystemReadonly: string
  groupMenuRename: string
  groupMenuDelete: string
  leafStackHeader: (name: string) => string
  inlineNewGroupPlaceholder: string
  inlineRenamePlaceholder: string
  inlineSubmit: string
  toastMovedAndLocked: (groupName: string) => string
  toastUnlocked: string
  toastCreatedAndMoved: (name: string) => string
  toastCreatedGroup: (name: string) => string
  toastRenamedGroup: (name: string) => string
  toastDeletedGroup: (name: string) => string
  toastRecomputed: string
  toastClearedCompletions: (count: number) => string
  toastUndo: string
  toastFocusFailed: string
  errorLoadFailed: string
  errorReconnect: string
  defaultGroupProject: string
  defaultGroupStaff: string
  defaultGroupBridge: string
  defaultGroupUncategorized: string
  // v0.2b: Topbar mode switcher & quick-chat
  modeFleetOverview: string
  modeSquadCollab: string
  modeSquadCollabCount: (count: number) => string
  modeSwitchAriaLabel: string
  quickChatTooltip: string
  quickChatAriaLabel: (name: string) => string
  // v0.2b: 3D Flip Detail Card
  detailDialogAriaLabel: (name: string) => string
  detailFlipBackTooltip: string
  detailStatWorking: string
  detailStatWaiting: string
  detailStatPlanned: string
  detailStatNeedsYou: string
  detailSectionWorking: string
  detailSectionWaiting: string
  detailSectionNeedsYou: string
  detailSectionCollabLead: string
  detailSectionCollabHelper: string
  detailSectionPlanned: string
  detailExpandMore: (count: number) => string
  detailCollapseList: string
  detailGoDecide: string
  detailOpenSquadView: string
  detailCtaSquad: string
  detailCtaHomeChat: string
  detailEmptyStandby: string
  detailJustFinishedNote: string
  detailLoadError: string
  detailRetry: string
  detailWaitingExternal: string
  detailRelJustNow: string
  detailRelMinutes: (n: number) => string
  detailRelHours: (n: number) => string
  detailRelDays: (n: number) => string
  // v0.2b: Squad Stage & Layer 0 Spotlight
  collabBadgeLeadTooltip: (count: number) => string
  collabBadgeHelperTooltip: (count: number) => string
  squadSwitcherAriaLabel: string
  squadCoreTooltip: (name: string) => string
  squadSatelliteTooltip: (name: string) => string
  squadPivotTooltip: (name: string) => string
  squadMultiLeadTooltip: (count: number) => string
  squadTopicPickerTitle: (name: string) => string
  squadOverflowTitle: string
  squadSummaryJumpHint: string
  squadSummaryLeadWaiting: (helperName: string) => string
  squadSummaryActiveCollab: (helperName: string) => string
  squadSummaryRecentCollab: (helperName: string) => string
  squadSummaryHelperNeedsYou: (helperName: string) => string
  squadEmptyTitle: string
  squadEmptySubtitle: string
  squadStatusPending: string
  squadStatusRecent: string
  squadViewOrbit: string
  squadViewList: string
  squadViewToggleAriaLabel: string
  // v0.2b-2 / v0.4: 5-Theme System (dual Apple Liquid Glass) & Color-Safe AAA explicit capsules
  themeButtonAriaLabel: string
  themeButtonTooltip: (themeName: string) => string
  themeMenuAriaLabel: string
  themeFollow: string
  themeGlassLight: string
  themeGlassDark: string
  themeTerminal: string
  themeCvd: string
  themeCvdFull: string
  cvdBadgeNeedsYou: string
  cvdBadgeRunning: string
  cvdBadgeWaiting: string
  cvdBadgeDone: string
  cvdBadgePlanned: string
  cvdBadgeError: string
  // aria-live polite announcements
  liveFilterNeedsYouOn: (count: number) => string
  liveFilterNeedsYouOff: (total: number) => string
  liveSearchResultsCount: (count: number) => string
  liveNewNeedsYou: (name: string, count: number) => string
  // Scheme A: Bottom completed receipt dock & popover tray
  receiptFallbackSummary: string
  receiptDockNarrowUnread: (total: number, unread: number) => string
  receiptDockNarrowRead: (total: number) => string
  receiptDockWideLeadSingle: (botName: string) => string
  receiptDockWideLeadMulti: (botName: string, total: number) => string
  receiptDockLatestPrefix: string
  receiptDockViewLabel: string
  receiptDockAriaLabel: (total: number, unread: number) => string
  receiptStandbyMergedUnread: (total: number, unread: number) => string
  receiptStandbyMergedRead: (total: number) => string
  receiptTrayTitle: (total: number) => string
  receiptTrayAriaLabel: string
  receiptMarkAllRead: string
  receiptClearAllAriaLabel: string
  receiptSectionUnread: (count: number) => string
  receiptSectionRead: (count: number) => string
  receiptDetailTooltip: string
  receiptDismissAriaLabel: (botName: string) => string
  receiptExpandMoreTooltip: (count: number) => string
  receiptCollapseMoreTooltip: string
  receiptNewBadge: string
  detailSectionRecentCompleted: string
  idleUnreadDotTooltip: string
  // Scheme A: Overview persistent under-card collab arc rail & Topbar recent dot
  collabArcAriaLabel: (leadName: string, helperName: string, topic?: string, count?: number) => string
  collabArcOverflowLabel: (count: number) => string
  collabArcOverflowTooltip: (count: number) => string
  collabArcJumpChatAriaLabel: (helperName: string) => string
  collabArcOffpageOutboundTooltip: (peerName: string) => string
  collabArcOffpageInboundTooltip: (leadName: string) => string
  squadTabRecentTooltip: (count: number) => string
  // Plan A: 3D Flip Card Bot Chats tab & direct jump
  detailTablistAriaLabel: string
  detailTabTasks: string
  detailTabChats: string
  detailTabChatsCount: (count: number) => string
  detailChatsFilterPlaceholder: string
  detailChatsFilterClearAriaLabel: string
  detailChatsFilterEmpty: string
  detailChatsShowMore: (remaining: number) => string
  detailChatsCollapse: string
  detailChatsSourceHome: string
  detailChatsSourceCollab: string
  detailChatsFallbackCollab: string
  detailChatsFallbackUntitled: string
  detailChatsOnlyHomeHint: string
  detailChatsEmptyOpen: string
  detailChatsHistoryToggle: string
  detailChatsHistoryToggleCount: (count: number) => string
  detailChatsHistoryShowMore: (remaining: number) => string
  detailChatsHistoryHint: string
  detailChatsHistoryEmpty: string
  detailChatsReopenAriaLabel: (title: string) => string
  detailChatsLoadError: string
  detailChatsOpening: string
  toastFocusChatFallbackHome: string
  detailChatsStateBlocked: string
  detailChatsStateWorking: string
  detailChatsStateWaiting: string
  detailChatsStateUnread: string
  detailChatsStateIdle: string
  detailChatsStateEnded: string
  // Item 943: Bot chats close, batch idle cleanup & Q2=A refusal copy
  detailChatsOpenCount: (count: number) => string
  detailChatsCloseAriaLabel: (title: string) => string
  detailChatsCleanIdle: (count: number) => string
  detailChatsCleanIdleConfirmTitle: (count: number) => string
  detailChatsCleanIdleConfirmCapped: (cap: number, total: number) => string
  detailChatsCleanIdleConfirmAction: string
  detailChatsCleanIdleCancelAction: string
  detailChatsClosedSingle: (title: string) => string
  detailChatsTabClosedSingle: (title: string) => string
  detailChatsClosedBatch: (count: number) => string
  detailChatsTabClosedBatch: (count: number) => string
  detailChatsClosedPartial: (closed: number, refused: number) => string
  detailChatsCloseAllRefused: (refused: number) => string
  detailChatsCloseUndo: string
  detailChatsCloseFailed: string
  detailChatsLastTurnFailed: string
  detailChatsLastTurnInterrupted: string
  detailChatsViewHistory: string
  detailChatsViewReasons: string
  detailChatsRefusalActive: string
  detailChatsRefusalOpenWork: string
  detailChatsRefusalViewing: string
  detailChatsRefusalExternalOrGroup: string
  detailChatsRefusalOther: string
  // Item 952: Grounded 3-Zone Flex Command Deck
  standbyShelfTitle: (count: number) => string
  standbyShelfFilterAll: string
  standbyShelfCollapseAriaLabel: string
  standbyShelfExpandAriaLabel: string
  filterNeedsYouChipLabel: (count: number) => string
  overflowActiveLabel: (count: number) => string
  detailTabTasksCount: (count: number) => string
  bellQuickDecideTooltip: (count: number) => string
  // Item 981: Route A Task-First Single-Page Command Panel
  filterErrorChipLabel: (count: number) => string
  liveFilterErrorOn: (count: number) => string
  showAllFilterBtn: string
  standbyNoErrors: string
  topbarAllStandby: (total: number) => string
  topbarRunningSummary: (count: number) => string
  moreMenuAriaLabel: string
  moreMenuThemeSection: string
  moreMenuOrganizeGroups: string
  moreMenuRecentCompletions: (count: number) => string
  cardDrawerButton: (count: number | null) => string
  cardMoreNeedsYou: (count: number) => string
  cardMoreTasks: (count: number) => string
  cardCollabOutbound: (peer: string, topic: string) => string
  cardCollabInbound: (peer: string, topic: string) => string
  cardUnreadCompletionChip: string
  detailCloseTooltip: string
  detailChatsProtectedHome: string
  // Item 993: Organize Mode AI Grouping Assistant
  aiGroupBtnShort: string
  aiGroupTriggerTooltip: string
  aiGroupTitle: string
  aiGroupCopyPrompt: string
  aiGroupCopied: string
  aiGroupInspectPrompt: string
  aiGroupCopyFallbackHint: string
  aiGroupPastePlaceholder: string
  aiGroupKeepLocked: (count: number) => string
  aiGroupApply: string
  aiGroupCancel: string
  aiGroupPreviewSummary: (groups: number, moved: number) => string
  aiGroupErrInvalidJson: string
  aiGroupErrMissingGroups: string
  aiGroupErrNoValidGroups: string
  aiGroupErrNoMatchingBots: string
  toastAiGroupApplied: (groups: number, moved: number) => string
  // Item 1006 PR-A: View mode switcher & 2.5D Office Stage
  viewModeToggleToOffice: string
  viewModeToggleToDeck: string
  moreMenuViewSection: string
  viewModeDeck: string
  viewModeOffice: string
  officeStageAriaLabel: string
  officeVisitorOverflow: (count: number) => string
  officeHoloBadgeTooltip: (count: number) => string
  officeGhostDockTooltip: (roomName: string) => string
  // Item 1006 PR-B: 3D Rocket Launch Gantry Stage
  viewModeToggleToGantry: string
  viewModeGantry: string
  gantryStageAriaLabel: string
  gantryHangarTitle: string
  gantryOrbitBadge: string
  gantryStageOverflow: (count: number) => string
  gantryHoloBadgeTooltip: (count: number) => string
  // Item 1046 PR-B: Bot Task Kanban View
  viewModeToggleToKanban: string
  viewModeKanban: string
  kanbanStageAriaLabel: string
  kanbanColPlanned: string
  kanbanColActive: string
  kanbanColDone: string
  kanbanAddTaskTooltip: string
  kanbanHistoryBtn: string
  kanbanHistoryLoading: string
  kanbanStandbyTitle: string
  kanbanAllStandbyTitle: string
  kanbanMicroCountsAriaLabel: (planned: number, active: number, done: number) => string
  kanbanTruncatedMore: (count: number) => string
  // Item 1051 V1: Swiss Catalog Index Kanban view
  kanbanAllActiveLabel: string
  kanbanTabAll: string
  kanbanFilterPlaceholder: string
  kanbanSidebarToggleTooltip: string
  kanbanDoneCollapse: string
  kanbanDoneEarlierDivider: string
  kanbanLoadEarlierBtn: string
  kanbanScheduleWebhook: string
  kanbanScheduleFallback: string
  kanbanUrgentSectionTitle: string
  kanbanNoFilterMatches: string
  kanbanIdleMenuBtn: (count: number) => string
  kanbanActiveExpandMore: (count: number) => string
  kanbanDoneViewAll: (count: number) => string
  kanbanDoneUnreadBadge: (count: number) => string
  kanbanScheduleDaily: (times: string) => string
  kanbanScheduleEveryMinutes: (minutes: number) => string
  kanbanScheduleWeekdays: (time: string) => string
  // Kanban v2: Real-Time Ball Ownership & Cross-Bot Jump
  kanbanColTask: string
  kanbanColInitiator: string
  kanbanColHolder: string
  kanbanFilterCrossBot: string
  kanbanUnattributedTitle: string
  kanbanJumpToast: (peerName: string) => string
  // Item 1092 PR-B: Inline Needs-You Reply across 4 views + Detail Drawer
  nyReplyExpandTooltip: string
  nyReplyCollapseTooltip: string
  nyReplyLoading: string
  nyReplyRecommended: string
  nyReplyCustomOption: string
  nyReplyCustomPlaceholder: string
  nyReplyNoteToggle: string
  nyReplyNotePlaceholder: string
  nyReplyFreeTextPlaceholder: string
  nyReplySubmit: string
  nyReplySubmitProgress: (answered: number, total: number) => string
  nyReplySubmitting: string
  nyReplyConfirmSend: string
  nyReplyConfirmAttachmentsHint: string
  nyReplyAttachmentCapsule: (count: number) => string
  nyReplyDispatched: string
  nyReplyDispatchedTimeout: string
  nyReplyStaleBanner: string
  nyReplyReloadLatest: string
  nyReplyUnmountedBanner: string
  nyReplyUncertainBanner: string
  nyReplySendErrorBanner: string
  nyReplyLoadErrorBanner: string
  nyReplyRetryLoad: string
  nyReplyOpenNativeChat: string
  nyReplyDraftIndicatorTooltip: string
  nyReplyShortcutHint: string
  // Item 1174: 5-View Quick-Pick Popover & Route A State Machine View
  viewModeState: string
  viewModePickerTooltip: string
  viewModePickerAriaLabel: string
  stateStageAriaLabel: string
  stateNodeNeedsYou: string
  stateNodeError: string
  stateNodeRunning: string
  stateNodeWaiting: string
  stateNodeJustFinished: string
  stateNodePlanned: string
  stateNodeIdle: string
  stateWhisperColdTooltip: string
  stateWhisperTitle: (count: number) => string
  stateWhisperEmpty: string
  stateTransitResuming: string
  stateTransitTooltip: string
  stateSheetCloseTooltip: string
  stateSheetOpenChat: string
  stateSheetPausedTitle: string
  stateSheetRunningNeedsYou: string
  stateSheetDwellBaseline: string
  stateSheetEmpty: string
  stateSheetWorkerCount: (count: number) => string
  stateSheetNeedsYouPager: (index: number, total: number) => string
  // Item 1187 PR 1: Unified Flow-on-Top, List-Below single view
  flowStageAriaLabel: string
  flowSplitterAriaLabel: string
  flowSplitterTitle: string
  flowWhisperIdle: string
  flowScopeAllActive: (count: number) => string
  flowScopeClearAriaLabel: string
  flowDetailBtn: string
  flowIdleColBot: string
  flowIdleCol24h: string
  flowIdleColActions: string
  flowIdleReady: string
  flowIdleNoDelivery: string
  flowDoneColTime: string
  flowDoneArchiveHint: string
  flowPlannedStandbyHint: string
  flowJustFinishedTag: string
  flowAllNeedsYouReplied: string
  // Task List R3: 5-entity badges, sticky group headers & humanized schedules
  kanbanScheduleHourly: (minute: string) => string
  kanbanScheduleOnce: (when: string) => string
  flowEntityWorker: string
  flowEntityItem: string
  flowEntityChat: string
  flowEntityEvent: string
  flowEntitySchedule: string
  flowGroupPlannedItems: string
  flowGroupAutomations: string
  flowVisualStateArmed: string
  flowVisualStateFailed: string
  flowIdleChatsBtn: (count: number) => string
}

export const MESSAGES: Record<LocaleCode, UiMessages> = {
  en,
  'zh-CN': zhCN,
  'zh-TW': zhTW,
  ja,
  ko,
  es,
  fr,
  pt,
  ru,
  tr,
  de
}

const PLUGIN_LOCALE_PREFIX_RE = /^plugin:[^/\s]+\/([^\s/]+)$/i

const PRIMARY_LOCALE_MAP = new Map<string, LocaleCode>([
  ['en', 'en'],
  ['ja', 'ja'],
  ['ko', 'ko'],
  ['es', 'es'],
  ['fr', 'fr'],
  ['pt', 'pt'],
  ['ru', 'ru'],
  ['tr', 'tr'],
  ['de', 'de']
])

export function normalizeLocale(tag: string | null | undefined): LocaleCode {
  if (!tag || typeof tag !== 'string') return 'en'
  let raw = tag.trim()
  if (!raw) return 'en'

  const pluginMatch = PLUGIN_LOCALE_PREFIX_RE.exec(raw)
  if (pluginMatch) {
    raw = pluginMatch[1]
  }

  const norm = raw.toLowerCase().replace(/_/g, '-')
  const parts = norm.split('-').filter(Boolean)
  if (parts.length === 0) return 'en'

  const primary = parts[0]
  if (primary === 'zh') {
    const subtags = parts.slice(1)
    if (subtags.includes('hant')) return 'zh-TW'
    if (subtags.includes('hans')) return 'zh-CN'
    if (subtags.some((s) => s === 'tw' || s === 'hk' || s === 'mo')) return 'zh-TW'
    return 'zh-CN'
  }

  return PRIMARY_LOCALE_MAP.get(primary) ?? 'en'
}

export const detectLocaleFromTag = normalizeLocale

export function resolveHostLocale(sources: {
  orcaLocale?: string | null
  documentLang?: string | null
  navigatorLanguage?: string | null
}): LocaleCode {
  const candidates = [sources.orcaLocale, sources.documentLang, sources.navigatorLanguage]
  for (const raw of candidates) {
    if (typeof raw === 'string') {
      const trimmed = raw.trim()
      if (trimmed.length > 0 && trimmed.toLowerCase() !== 'system') {
        return normalizeLocale(trimmed)
      }
    }
  }
  return 'en'
}

export function getMessages(locale: LocaleCode): UiMessages {
  return Object.hasOwn(MESSAGES, locale) ? MESSAGES[locale] : MESSAGES.en
}

export function getLocalizedGroupName(
  group: Pick<FleetGroup, 'id' | 'name' | 'isCustom' | 'isCustomName'>,
  locale: LocaleCode
): string {
  // User-created or user-renamed groups ALWAYS preserve their verbatim custom name across locale changes
  if (group.isCustom || group.isCustomName) {
    return group.name
  }
  const msg = getMessages(locale)
  switch (group.id) {
    case 'grp-project':
      return msg.defaultGroupProject
    case 'grp-staff':
      return msg.defaultGroupStaff
    case 'grp-bridge':
      return msg.defaultGroupBridge
    case 'grp-uncategorized':
      return msg.defaultGroupUncategorized
    default:
      return group.name
  }
}
