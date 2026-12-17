import type { FleetGroup } from '../protocol.ts'

export type LocaleCode = 'en' | 'zh-TW' | 'zh-CN'

export const SUPPORTED_LOCALES: readonly LocaleCode[] = ['en', 'zh-TW', 'zh-CN']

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
  toastUndo: string
  toastFocusFailed: string
  errorLoadFailed: string
  errorReconnect: string
  defaultGroupSipx: string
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
  // v0.2b-2: 4-Theme System & Color-Safe AAA explicit capsules
  themeButtonAriaLabel: string
  themeButtonTooltip: (themeName: string) => string
  themeMenuAriaLabel: string
  themeFollow: string
  themeGlass: string
  themeTerminal: string
  themeCvd: string
  themeCvdFull: string
  cvdBadgeNeedsYou: string
  cvdBadgeRunning: string
  cvdBadgeWaiting: string
  cvdBadgeDone: string
  cvdBadgePlanned: string
  cvdBadgeError: string
}

export const MESSAGES: Record<LocaleCode, UiMessages> = {
  en: {
    appAriaLabel: 'Orca Bot Fleet Topology',
    overviewTitle: 'Overview',
    backToOverviewPrefix: '← All',
    backToOverviewTooltip: 'Back to overview (Esc)',
    summaryAriaLabel: (ny, run) => `${ny} needs you, ${run} running`,
    recomputeUnlocked: 'Auto-sort',
    recomputeUnlockedTooltip: 'Reclassify unlocked bots from SOUL.md (keeps locked bots)',
    searchLabel: 'Search bots or tasks',
    searchPlaceholder: 'Search bot name, specialty, or active worker...',
    searchEmpty: 'No matching bots',
    organize: 'Edit',
    done: 'Done',
    groupActionsLabel: 'Group actions',
    dockDragPrefix: 'Drop to move:',
    dockAriaLabel: 'Drag-to-move group dock',
    newGroupShort: '+ New',
    newGroupTitle: 'New group',
    hubYou: 'YOU',
    hubFilterNeedsYou: 'Needs you',
    hubBotsCount: (n) => `${n} Bots`,
    hubTooltipFilterNy: 'Click to show only Needs you bots',
    hubTooltipShowAll: 'Click to show all active bots',
    hubTooltipBackOverview: 'Back to overview',
    ownerAvatarButtonAriaLabel: 'Customize your commander avatar',
    ownerAvatarButtonTooltip: 'Set or change your avatar',
    ownerAvatarMenuTitle: 'YOU · Avatar',
    ownerAvatarChange: 'Change avatar…',
    ownerAvatarReset: 'Reset to default',
    ownerAvatarTooLarge: 'Image could not be compressed under 64 KB',
    badgeNeedsYou: 'Review',
    sealNeedsYouAriaLabel: (n) => `${n} pending decision${n > 1 ? 's' : ''}`,
    sealRunningAriaLabel: 'Running',
    sealWaitingAriaLabel: (t) => (t ? `Waiting on ${t}` : 'Waiting'),
    sealJustFinishedAriaLabel: 'Just finished',
    sealPlannedAriaLabel: (n) => `${n} planned item${n > 1 ? 's' : ''}`,
    sealErrorAriaLabel: 'Error or disconnected',
    groupCardTooltip: (name, n) => `${name} (${n} bots) — click to inspect group`,
    botCardAriaLabel: (name) => `${name}, click to inspect details, Cmd/Ctrl+click for Home Chat`,
    idleTileAriaLabel: (name) => `${name} (standby), click to inspect details, Cmd/Ctrl+click for Home Chat`,
    botMenuLabel: (name) => `${name} menu`,
    botMenuTooltip: 'Group & bot actions',
    unlockButtonTooltip: 'Locked to group — click to unlock',
    unlockButtonAriaLabel: (name) => `Unlock group for ${name}`,
    badgeRunning: 'Run',
    badgeRunningCount: (n) => (n === 1 ? '1 run' : `${n} runs`),
    badgeJustFinished: 'Done',
    badgeWaiting: 'Wait',
    badgeWaitingTarget: (t) => `Wait ${t}`,
    badgePlannedCount: (n) => `${n} plan`,
    badgeError: 'Error',
    pagerPrevTooltip: 'Previous active bots page',
    pagerNextTooltip: 'Show more active bots',
    leafWorkerTooltip: (label) => `Worker: ${label} — click to open Worker Chat`,
    leafNeedsYouTooltip: (label) => `Needs you: ${label}`,
    leafStackTooltip: 'View all workers and pending items',
    standbyEmptyGroup: 'No bots in this group yet',
    standbyNoNeedsYou: 'No Needs you items · Click YOU for all',
    standbyAllIdle: (n) => `All standby · Click a group above (${n} bots)`,
    idleMatrixAriaLabel: 'Standby bots grid',
    idleMatrixHeader: (n) => `Standby (${n})`,
    autoBannerText: (n) => `Auto-grouped (${n})`,
    autoBannerApply: 'Apply',
    autoBannerEdit: 'Edit',
    lockStateManual: 'Locked',
    lockStateAuto: 'Auto',
    botMenuHeader: (name, lockState) => `${name} (${lockState}) · Move to`,
    botMenuCreateAndMove: '+ New group & move…',
    botMenuUnlock: '🔓 Unlock (restore auto-group)',
    groupMenuHeader: (name) => `Group: ${name}`,
    groupMenuSystemReadonly: 'Default group cannot be renamed or deleted',
    groupMenuRename: '✏️ Rename group',
    groupMenuDelete: '🗑 Delete group (keeps bots)',
    leafStackHeader: (name) => `${name} · Tasks & items`,
    inlineNewGroupPlaceholder: 'Group name…',
    inlineRenamePlaceholder: 'New group name…',
    inlineSubmit: 'OK',
    toastMovedAndLocked: (g) => `Moved to "${g}" & locked`,
    toastUnlocked: 'Unlocked & auto-classified',
    toastCreatedAndMoved: (n) => `Created "${n}" & moved bot`,
    toastCreatedGroup: (n) => `Created group "${n}"`,
    toastRenamedGroup: (n) => `Renamed to "${n}"`,
    toastDeletedGroup: (n) => `Deleted "${n}" (bots preserved)`,
    toastRecomputed: 'Recomputed unlocked bots',
    toastUndo: 'Undo',
    toastFocusFailed: 'Unable to open target workspace',
    errorLoadFailed: 'Unable to load Bot Fleet status',
    errorReconnect: 'Reconnect',
    defaultGroupSipx: 'SIPX Line',
    defaultGroupProject: 'Projects',
    defaultGroupStaff: 'Staff Ops',
    defaultGroupBridge: 'Bridges',
    defaultGroupUncategorized: 'Other',
    modeFleetOverview: 'Fleet',
    modeSquadCollab: 'Squad',
    modeSquadCollabCount: (n) => `Squad ${n}`,
    modeSwitchAriaLabel: 'Switch view mode',
    quickChatTooltip: 'Open Home Chat',
    quickChatAriaLabel: (name) => `Open ${name} Home Chat`,
    detailDialogAriaLabel: (name) => `${name} details`,
    detailFlipBackTooltip: 'Flip back (Esc)',
    detailStatWorking: 'Working',
    detailStatWaiting: 'Waiting',
    detailStatPlanned: 'Planned',
    detailStatNeedsYou: 'Needs you',
    detailSectionWorking: 'In Progress',
    detailSectionWaiting: 'Waiting On',
    detailSectionNeedsYou: 'Needs Your Decision',
    detailSectionCollabLead: 'Collaborating Helpers',
    detailSectionCollabHelper: 'Supporting Lead Bots',
    detailSectionPlanned: 'Planned Queue',
    detailExpandMore: (n) => `Show ${n} more`,
    detailCollapseList: 'Show less',
    detailGoDecide: 'Review ↗',
    detailOpenSquadView: 'Open Squad View ✦',
    detailCtaSquad: 'Squad ✦',
    detailCtaHomeChat: 'Open Home Chat ↗',
    detailEmptyStandby: 'Standing by',
    detailJustFinishedNote: 'Task just completed',
    detailLoadError: 'Unable to load latest details',
    detailRetry: 'Retry',
    detailWaitingExternal: 'External condition',
    detailRelJustNow: 'just now',
    detailRelMinutes: (n) => `${n}m ago`,
    detailRelHours: (n) => `${n}h ago`,
    detailRelDays: (n) => `${n}d ago`,
    collabBadgeLeadTooltip: (n) =>
      `${n} active helper${Number(n) === 1 ? '' : 's'} — click for Squad View`,
    collabBadgeHelperTooltip: (n) =>
      `Supporting ${n} lead bot${Number(n) === 1 ? '' : 's'} — click for Squad View`,
    squadSwitcherAriaLabel: 'Lead bot squads',
    squadCoreTooltip: (name) => `${name} — click to inspect details`,
    squadSatelliteTooltip: (name) => `${name} — click to open collab chat`,
    squadPivotTooltip: (name) => `Switch squad camera to ${name}`,
    squadMultiLeadTooltip: (n) => `Also supporting ${n} other squads`,
    squadTopicPickerTitle: (name) => `${name} · Choose thread`,
    squadOverflowTitle: 'More squad helpers',
    squadSummaryJumpHint: 'Open ↗',
    squadSummaryLeadWaiting: (name) => `Waiting on ${name}`,
    squadSummaryActiveCollab: (name) => `Collaborating with ${name}`,
    squadSummaryRecentCollab: (name) => `Recent collab with ${name}`,
    squadSummaryHelperNeedsYou: (name) => `${name} needs your decision`,
    squadEmptyTitle: 'No active bot squads',
    squadEmptySubtitle: 'Cross-bot handoffs and helper collaborations will orbit here automatically.',
    squadStatusPending: 'Active',
    squadStatusRecent: 'Recent',
    themeButtonAriaLabel: 'Theme',
    themeButtonTooltip: (name) => `Theme: ${name}`,
    themeMenuAriaLabel: 'Select theme',
    themeFollow: 'Follow Orca',
    themeGlass: 'Liquid Glass',
    themeTerminal: 'Terminal',
    themeCvd: 'Color-Safe',
    themeCvdFull: 'Color-Safe AAA',
    cvdBadgeNeedsYou: 'ACTION',
    cvdBadgeRunning: 'RUN',
    cvdBadgeWaiting: 'WAIT',
    cvdBadgeDone: 'DONE',
    cvdBadgePlanned: 'PLAN',
    cvdBadgeError: 'ERR'
  },
  'zh-TW': {
    appAriaLabel: 'Orca Bot Fleet 拓樸圖',
    overviewTitle: '全景',
    backToOverviewPrefix: '← 全景',
    backToOverviewTooltip: '返回全景視角 (Esc)',
    summaryAriaLabel: (ny, run) => `待你決策 ${ny}，執行中 ${run}`,
    recomputeUnlocked: '重算未鎖定',
    recomputeUnlockedTooltip: '依 SOUL.md 重算所有未鎖定 Bot 的分組（保留已鎖定 Bot）',
    searchLabel: '搜尋 Bot 或任務',
    searchPlaceholder: '搜尋 Bot 名稱、專長或運行中 Worker...',
    searchEmpty: '找不到符合的 Bot',
    organize: '整理',
    done: '完成',
    groupActionsLabel: '分組操作',
    dockDragPrefix: '拖入換組:',
    dockAriaLabel: '拖曳換組停靠列',
    newGroupShort: '+ 新組',
    newGroupTitle: '新建分組',
    hubYou: 'YOU',
    hubFilterNeedsYou: '僅看待辦',
    hubBotsCount: (n) => `${n} Bots`,
    hubTooltipFilterNy: '點擊僅看 Needs you 待辦 Bot',
    hubTooltipShowAll: '點擊顯示全部活躍 Bot',
    hubTooltipBackOverview: '返回全景視角',
    ownerAvatarButtonAriaLabel: '自訂 YOU 指揮官頭像',
    ownerAvatarButtonTooltip: '點擊設定或更換自訂頭像',
    ownerAvatarMenuTitle: 'YOU · 頭像設定',
    ownerAvatarChange: '更換頭像…',
    ownerAvatarReset: '恢復預設頭像',
    ownerAvatarTooLarge: '圖片無法壓縮至 64 KB 以內',
    badgeNeedsYou: '待拍板',
    sealNeedsYouAriaLabel: (n) => `待你決策 ${n} 筆`,
    sealRunningAriaLabel: '執行中',
    sealWaitingAriaLabel: (t) => (t ? `等待 ${t}` : '等待中'),
    sealJustFinishedAriaLabel: '剛完成任務',
    sealPlannedAriaLabel: (n) => `計劃中 ${n} 項`,
    sealErrorAriaLabel: '異常或斷線',
    groupCardTooltip: (name, n) => `${name}（${n} 位 Bot）— 點擊鑽入分組`,
    botCardAriaLabel: (name) => `${name}，點擊檢視詳情，Cmd/Ctrl+點擊直進 Home Chat`,
    idleTileAriaLabel: (name) => `${name}（待機），點擊檢視詳情，Cmd/Ctrl+點擊直進 Home Chat`,
    botMenuLabel: (name) => `${name} 選單`,
    botMenuTooltip: '分組與操作選單',
    unlockButtonTooltip: '已手動鎖定分組 — 點擊一鍵解除鎖定',
    unlockButtonAriaLabel: (name) => `解除 ${name} 的分組鎖定`,
    badgeRunning: '執行中',
    badgeRunningCount: (n) => `執行 ${n}`,
    badgeJustFinished: '剛完成',
    badgeWaiting: '等待中',
    badgeWaitingTarget: (t) => `等 ${t}`,
    badgePlannedCount: (n) => `計劃 ${n}`,
    badgeError: '異常',
    pagerPrevTooltip: '上一頁活躍 Bot',
    pagerNextTooltip: '切換更多活躍 Bot',
    leafWorkerTooltip: (label) => `Worker: ${label} — 點擊跳轉 Worker Chat`,
    leafNeedsYouTooltip: (label) => `待你決策: ${label}`,
    leafStackTooltip: '查看所有 Worker 與待辦項目',
    standbyEmptyGroup: '此分組目前沒有 Bot',
    standbyNoNeedsYou: '目前無 Needs you 待辦 · 點擊 YOU 返回全部',
    standbyAllIdle: (n) => `全員待命 · 點擊上方分組檢視全部 ${n} 位 Bot`,
    idleMatrixAriaLabel: '待機 Bot 矩陣',
    idleMatrixHeader: (n) => `待機 (${n})`,
    autoBannerText: (n) => `已自動分組（${n} 組）`,
    autoBannerApply: '套用',
    autoBannerEdit: '整理',
    lockStateManual: '手動鎖定',
    lockStateAuto: '自動歸類',
    botMenuHeader: (name, lockState) => `${name}（${lockState}）· 移至分組`,
    botMenuCreateAndMove: '+ 新建分組並移入…',
    botMenuUnlock: '🔓 解除鎖定（恢復自動分組）',
    groupMenuHeader: (name) => `分組：${name}`,
    groupMenuSystemReadonly: '系統預設分組不可刪除或重命名',
    groupMenuRename: '✏️ 重命名分組',
    groupMenuDelete: '🗑 刪除分組（不刪 Bot）',
    leafStackHeader: (name) => `${name} · 任務與待辦`,
    inlineNewGroupPlaceholder: '新分組名稱…',
    inlineRenamePlaceholder: '輸入新分組名稱…',
    inlineSubmit: '確定',
    toastMovedAndLocked: (g) => `已移至「${g}」並鎖定`,
    toastUnlocked: '已解除分組鎖定並重算',
    toastCreatedAndMoved: (n) => `已建立「${n}」並移入`,
    toastCreatedGroup: (n) => `已建立分組「${n}」`,
    toastRenamedGroup: (n) => `已更名為「${n}」`,
    toastDeletedGroup: (n) => `已刪除「${n}」（Bot 已安全歸位）`,
    toastRecomputed: '已重算未鎖定 Bot 分組',
    toastUndo: '復原',
    toastFocusFailed: '暫無法跳轉至目標對話工作區',
    errorLoadFailed: '暫無法讀取 Bot Fleet 狀態',
    errorReconnect: '重新連線',
    defaultGroupSipx: 'SIPX 專案線',
    defaultGroupProject: '專案維護',
    defaultGroupStaff: '跨專案幕僚',
    defaultGroupBridge: '群組橋接',
    defaultGroupUncategorized: '未分類',
    modeFleetOverview: '艦隊',
    modeSquadCollab: '戰隊',
    modeSquadCollabCount: (n) => `戰隊 ${n}`,
    modeSwitchAriaLabel: '切換檢視模式',
    quickChatTooltip: '直進 Home Chat',
    quickChatAriaLabel: (name) => `直進 ${name} 的 Home Chat`,
    detailDialogAriaLabel: (name) => `${name} 詳細資訊`,
    detailFlipBackTooltip: '翻回正面 (Esc)',
    detailStatWorking: '進行中',
    detailStatWaiting: '等待中',
    detailStatPlanned: '計劃中',
    detailStatNeedsYou: '待拍板',
    detailSectionWorking: '進行中任務',
    detailSectionWaiting: '等待回饋中',
    detailSectionNeedsYou: '待拍板摘要',
    detailSectionCollabLead: '協作輔助 Bot',
    detailSectionCollabHelper: '目前同時支援的主 Bot',
    detailSectionPlanned: '已排程計劃',
    detailExpandMore: (n) => `展開其餘 ${n} 項`,
    detailCollapseList: '收合',
    detailGoDecide: '去拍板 ↗',
    detailOpenSquadView: '開啟戰隊視圖 ✦',
    detailCtaSquad: '戰隊 ✦',
    detailCtaHomeChat: '進入 Home Chat ↗',
    detailEmptyStandby: '目前待命',
    detailJustFinishedNote: '剛完成任務',
    detailLoadError: '暫無法載入最新詳情',
    detailRetry: '重試',
    detailWaitingExternal: '外部條件',
    detailRelJustNow: '剛剛',
    detailRelMinutes: (n) => `${n} 分鐘前`,
    detailRelHours: (n) => `${n} 小時前`,
    detailRelDays: (n) => `${n} 天前`,
    collabBadgeLeadTooltip: (n) => `${n} 位活躍輔助 Bot — 點擊進入戰隊鏡頭`,
    collabBadgeHelperTooltip: (n) => `正在支援 ${n} 位主 Bot — 點擊進入戰隊鏡頭`,
    squadSwitcherAriaLabel: '主 Bot 戰隊清單',
    squadCoreTooltip: (name) => `${name} — 點擊翻看屬性大卡`,
    squadSatelliteTooltip: (name) => `${name} — 點擊直跳協作對話`,
    squadPivotTooltip: (name) => `切鏡至 ${name} 的戰隊`,
    squadMultiLeadTooltip: (n) => `同時支援其他 ${n} 支戰隊`,
    squadTopicPickerTitle: (name) => `${name} · 選擇協作主題`,
    squadOverflowTitle: '更多戰隊輔助 Bot',
    squadSummaryJumpHint: '開啟 ↗',
    squadSummaryLeadWaiting: (name) => `等待 ${name} 回覆`,
    squadSummaryActiveCollab: (name) => `與 ${name} 協作中`,
    squadSummaryRecentCollab: (name) => `近期曾與 ${name} 協作`,
    squadSummaryHelperNeedsYou: (name) => `${name} 等待你拍板`,
    squadEmptyTitle: '目前沒有活躍戰隊協作',
    squadEmptySubtitle: '當主 Bot 與輔助 Bot 展開跨對話協作時，太陽系戰隊軌道會自動浮現於此。',
    squadStatusPending: '協作中',
    squadStatusRecent: '近期',
    themeButtonAriaLabel: '切換主題',
    themeButtonTooltip: (name) => `主題：${name}`,
    themeMenuAriaLabel: '選擇主題',
    themeFollow: '跟隨 Orca',
    themeGlass: '液態玻璃',
    themeTerminal: '終端機',
    themeCvd: '色弱友善',
    themeCvdFull: '色弱友善 AAA',
    cvdBadgeNeedsYou: '待處理',
    cvdBadgeRunning: '執行中',
    cvdBadgeWaiting: '等待中',
    cvdBadgeDone: '已完成',
    cvdBadgePlanned: '排程',
    cvdBadgeError: '錯誤'
  },
  'zh-CN': {
    appAriaLabel: 'Orca Bot Fleet 拓扑图',
    overviewTitle: '全景',
    backToOverviewPrefix: '← 全景',
    backToOverviewTooltip: '返回全景视角 (Esc)',
    summaryAriaLabel: (ny, run) => `待你决策 ${ny}，执行中 ${run}`,
    recomputeUnlocked: '重算未锁定',
    recomputeUnlockedTooltip: '按 SOUL.md 重算所有未锁定 Bot 的分组（保留已锁定 Bot）',
    searchLabel: '搜索 Bot 或任务',
    searchPlaceholder: '搜索 Bot 名称、专长或运行中 Worker...',
    searchEmpty: '找不到匹配的 Bot',
    organize: '整理',
    done: '完成',
    groupActionsLabel: '分组操作',
    dockDragPrefix: '拖入换组:',
    dockAriaLabel: '拖拽换组停靠栏',
    newGroupShort: '+ 新组',
    newGroupTitle: '新建分组',
    hubYou: 'YOU',
    hubFilterNeedsYou: '仅看待办',
    hubBotsCount: (n) => `${n} Bots`,
    hubTooltipFilterNy: '点击仅看 Needs you 待办 Bot',
    hubTooltipShowAll: '点击显示全部活跃 Bot',
    hubTooltipBackOverview: '返回全景视角',
    ownerAvatarButtonAriaLabel: '自定义 YOU 指挥官头像',
    ownerAvatarButtonTooltip: '点击设置或更换自定义头像',
    ownerAvatarMenuTitle: 'YOU · 头像设置',
    ownerAvatarChange: '更换头像…',
    ownerAvatarReset: '恢复默认头像',
    ownerAvatarTooLarge: '图片无法压缩至 64 KB 以内',
    badgeNeedsYou: '待拍板',
    sealNeedsYouAriaLabel: (n) => `待你决策 ${n} 项`,
    sealRunningAriaLabel: '执行中',
    sealWaitingAriaLabel: (t) => (t ? `等待 ${t}` : '等待中'),
    sealJustFinishedAriaLabel: '刚完成任务',
    sealPlannedAriaLabel: (n) => `计划中 ${n} 项`,
    sealErrorAriaLabel: '异常或断线',
    groupCardTooltip: (name, n) => `${name}（${n} 位 Bot）— 点击钻入分组`,
    botCardAriaLabel: (name) => `${name}，点击查看详情，Cmd/Ctrl+点击直进 Home Chat`,
    idleTileAriaLabel: (name) => `${name}（待机），点击查看详情，Cmd/Ctrl+点击直进 Home Chat`,
    botMenuLabel: (name) => `${name} 菜单`,
    botMenuTooltip: '分组与操作菜单',
    unlockButtonTooltip: '已手动锁定分组 — 点击一键解除锁定',
    unlockButtonAriaLabel: (name) => `解除 ${name} 的分组锁定`,
    badgeRunning: '执行中',
    badgeRunningCount: (n) => `运行 ${n}`,
    badgeJustFinished: '刚完成',
    badgeWaiting: '等待中',
    badgeWaitingTarget: (t) => `等 ${t}`,
    badgePlannedCount: (n) => `计划 ${n}`,
    badgeError: '异常',
    pagerPrevTooltip: '上一页活跃 Bot',
    pagerNextTooltip: '切换更多活跃 Bot',
    leafWorkerTooltip: (label) => `Worker: ${label} — 点击跳转 Worker Chat`,
    leafNeedsYouTooltip: (label) => `待你决策: ${label}`,
    leafStackTooltip: '查看所有 Worker 与待办项目',
    standbyEmptyGroup: '此分组目前没有 Bot',
    standbyNoNeedsYou: '目前无 Needs you 待办 · 点击 YOU 返回全部',
    standbyAllIdle: (n) => `全员待命 · 点击上方分组查看全部 ${n} 位 Bot`,
    idleMatrixAriaLabel: '待机 Bot 矩阵',
    idleMatrixHeader: (n) => `待机 (${n})`,
    autoBannerText: (n) => `已自动分组（${n} 组）`,
    autoBannerApply: '应用',
    autoBannerEdit: '整理',
    lockStateManual: '手动锁定',
    lockStateAuto: '自动归类',
    botMenuHeader: (name, lockState) => `${name}（${lockState}）· 移至分组`,
    botMenuCreateAndMove: '+ 新建分组并移入…',
    botMenuUnlock: '🔓 解除锁定（恢复自动分组）',
    groupMenuHeader: (name) => `分组：${name}`,
    groupMenuSystemReadonly: '系统默认分组不可删除或重命名',
    groupMenuRename: '✏️ 重命名分组',
    groupMenuDelete: '🗑 删除分组（不删 Bot）',
    leafStackHeader: (name) => `${name} · 任务与待办`,
    inlineNewGroupPlaceholder: '新分组名称…',
    inlineRenamePlaceholder: '输入新分组名称…',
    inlineSubmit: '确定',
    toastMovedAndLocked: (g) => `已移至「${g}」并锁定`,
    toastUnlocked: '已解除分组锁定并重算',
    toastCreatedAndMoved: (n) => `已创建「${n}」并移入`,
    toastCreatedGroup: (n) => `已创建分组「${n}」`,
    toastRenamedGroup: (n) => `已更名为「${n}」`,
    toastDeletedGroup: (n) => `已删除「${n}」（Bot 已安全归位）`,
    toastRecomputed: '已重算未锁定 Bot 分组',
    toastUndo: '撤销',
    toastFocusFailed: '暂无法跳转至目标对话工作区',
    errorLoadFailed: '暂无法读取 Bot Fleet 状态',
    errorReconnect: '重新连接',
    defaultGroupSipx: 'SIPX 项目线',
    defaultGroupProject: '项目维护',
    defaultGroupStaff: '跨项目幕僚',
    defaultGroupBridge: '群组桥接',
    defaultGroupUncategorized: '未分类',
    modeFleetOverview: '舰队',
    modeSquadCollab: '战队',
    modeSquadCollabCount: (n) => `战队 ${n}`,
    modeSwitchAriaLabel: '切换视图模式',
    quickChatTooltip: '直进 Home Chat',
    quickChatAriaLabel: (name) => `直进 ${name} 的 Home Chat`,
    detailDialogAriaLabel: (name) => `${name} 详细信息`,
    detailFlipBackTooltip: '翻回正面 (Esc)',
    detailStatWorking: '进行中',
    detailStatWaiting: '等待中',
    detailStatPlanned: '计划中',
    detailStatNeedsYou: '待拍板',
    detailSectionWorking: '进行中任务',
    detailSectionWaiting: '等待反馈中',
    detailSectionNeedsYou: '待拍板摘要',
    detailSectionCollabLead: '协作辅助 Bot',
    detailSectionCollabHelper: '当前同时支援的主 Bot',
    detailSectionPlanned: '已排程计划',
    detailExpandMore: (n) => `展开其余 ${n} 项`,
    detailCollapseList: '收起',
    detailGoDecide: '去拍板 ↗',
    detailOpenSquadView: '开启战队视图 ✦',
    detailCtaSquad: '战队 ✦',
    detailCtaHomeChat: '进入 Home Chat ↗',
    detailEmptyStandby: '目前待命',
    detailJustFinishedNote: '刚完成任务',
    detailLoadError: '暂无法加载最新详情',
    detailRetry: '重试',
    detailWaitingExternal: '外部条件',
    detailRelJustNow: '刚刚',
    detailRelMinutes: (n) => `${n} 分钟前`,
    detailRelHours: (n) => `${n} 小时前`,
    detailRelDays: (n) => `${n} 天前`,
    collabBadgeLeadTooltip: (n) => `${n} 位活跃辅助 Bot — 点击进入战队镜头`,
    collabBadgeHelperTooltip: (n) => `正在支援 ${n} 位主 Bot — 点击进入战队镜头`,
    squadSwitcherAriaLabel: '主 Bot 战队列表',
    squadCoreTooltip: (name) => `${name} — 点击翻看属性大卡`,
    squadSatelliteTooltip: (name) => `${name} — 点击直跳协作对话`,
    squadPivotTooltip: (name) => `切镜至 ${name} 的战队`,
    squadMultiLeadTooltip: (n) => `同时支援其他 ${n} 支战队`,
    squadTopicPickerTitle: (name) => `${name} · 选择协作主题`,
    squadOverflowTitle: '更多战队辅助 Bot',
    squadSummaryJumpHint: '打开 ↗',
    squadSummaryLeadWaiting: (name) => `等待 ${name} 回复`,
    squadSummaryActiveCollab: (name) => `与 ${name} 协作中`,
    squadSummaryRecentCollab: (name) => `近期曾与 ${name} 协作`,
    squadSummaryHelperNeedsYou: (name) => `${name} 等待你拍板`,
    squadEmptyTitle: '目前没有活跃战队协作',
    squadEmptySubtitle: '当主 Bot 与辅助 Bot 展开跨对话协作时，太阳系战队轨道会自动浮现于此。',
    squadStatusPending: '协作中',
    squadStatusRecent: '近期',
    themeButtonAriaLabel: '切换主题',
    themeButtonTooltip: (name) => `主题：${name}`,
    themeMenuAriaLabel: '选择主题',
    themeFollow: '跟随 Orca',
    themeGlass: '液态玻璃',
    themeTerminal: '终端',
    themeCvd: '色弱友善',
    themeCvdFull: '色弱友善 AAA',
    cvdBadgeNeedsYou: '待处理',
    cvdBadgeRunning: '执行中',
    cvdBadgeWaiting: '等待中',
    cvdBadgeDone: '已完成',
    cvdBadgePlanned: '排程',
    cvdBadgeError: '错误'
  }
}

export function detectLocaleFromTag(tag: string | null | undefined): LocaleCode {
  if (!tag || typeof tag !== 'string') return 'en'
  const norm = tag.trim().toLowerCase().replace(/_/g, '-')
  if (!norm) return 'en'
  if (/^zh-(hant|tw|hk|mo)\b/.test(norm)) return 'zh-TW'
  if (/^zh(-(hans|cn|sg))?\b/.test(norm)) return 'zh-CN'
  return 'en'
}

export function resolveHostLocale(sources: {
  orcaLocale?: string | null
  documentLang?: string | null
  navigatorLanguage?: string | null
}): LocaleCode {
  const candidates = [sources.orcaLocale, sources.documentLang, sources.navigatorLanguage]
  for (const raw of candidates) {
    if (typeof raw === 'string' && raw.trim().length > 0) {
      return detectLocaleFromTag(raw)
    }
  }
  return 'en'
}

export function getMessages(locale: LocaleCode): UiMessages {
  return MESSAGES[locale] ?? MESSAGES.en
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
    case 'grp-sipx':
      return msg.defaultGroupSipx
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
