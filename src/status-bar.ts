import type { BotState } from './protocol.ts'

export const STATUS_BAR_ITEM_ID = 'fleet-status' as const
export const STATUS_BAR_COMMAND_ID = 'bot-fleet.statusBarClick' as const

export type StatusBarTone = 'neutral' | 'accent' | 'success' | 'warning' | 'danger'

export const OFFICIAL_STATUS_BAR_ICONS_LIST = [
  'activity',
  'bar-chart-3',
  'bell',
  'blocks',
  'book',
  'bot',
  'bug',
  'calendar',
  'cloud',
  'code',
  'database',
  'file-text',
  'flag',
  'folder',
  'gauge',
  'globe',
  'hammer',
  'layers',
  'lightbulb',
  'package',
  'plug',
  'puzzle',
  'rocket',
  'star',
  'terminal',
  'wrench',
  'zap',
  'add',
  'remove',
  'delete',
  'edit',
  'refresh',
  'search',
  'settings',
  'check',
  'close',
  'info',
  'warning',
  'error',
  'open-external',
  'copy',
  'download',
  'upload',
  'play',
  'pause',
  'stop',
  'more',
  'expand',
  'collapse',
  'next',
  'filter',
  'branch',
  'file',
  'agent',
  'link'
] as const

export type StatusBarIcon = (typeof OFFICIAL_STATUS_BAR_ICONS_LIST)[number]

export const OFFICIAL_STATUS_BAR_ICONS: ReadonlySet<StatusBarIcon> = new Set<StatusBarIcon>(
  OFFICIAL_STATUS_BAR_ICONS_LIST
)

export type StatusBarPriority =
  | 'P0'
  | 'P1'
  | 'P2'
  | 'P3'
  | 'P4'
  | 'P5'
  | 'P6'
  | 'P7'
  | 'P8a'
  | 'P8b'
  | 'P8c'

export type StatusBarSyncState = 'syncing' | 'ready' | 'error'

export interface StatusBarBotInput {
  id: string
  name: string
  state: BotState
  needsYouCount?: number
  needsYouItems?: ReadonlyArray<{
    uid: string
    chatId?: string | null
    title?: string | null
  }>
  runningWorkerCount?: number
  waitingCount?: number
  unreadCompletionCount?: number
  paused?: boolean
  lastActivityAt?: number
}

export interface StatusBarComputeInput {
  bots: readonly StatusBarBotInput[]
  syncState: StatusBarSyncState
  syncElapsedMs: number
  locale?: string | null
  canOpenPanel?: boolean | null
  unreadCompletionsCount?: number
  allPaused?: boolean
  maxTextChars?: number
}

export interface StatusBarRenderPayload {
  id: string
  visible: boolean
  text?: string
  icon?: StatusBarIcon
  tone?: StatusBarTone
  tooltip?: string
}

export type StatusBarClickTarget =
  | { kind: 'resync' }
  | { kind: 'focus-needs-you'; botId: string; chatId: string | null }
  | { kind: 'open-panel' }
  | { kind: 'focus-running'; botId: string }
  | { kind: 'status-summary' }

export interface StatusBarView {
  priority: StatusBarPriority
  payload: StatusBarRenderPayload
  clickTarget: StatusBarClickTarget
  summaryLine: string
}

type StatusBarLocale =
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

interface StatusBarCopy {
  syncError: string
  syncing: string
  needsYou: string
  error: string
  running: string
  done: string
  waiting: string
  paused: string
  standby: string
  overviewSyncError: string
  overviewSyncing: string
  overviewNoBots: string
  overviewStandby: (total: number) => string
  overviewPaused: (total: number) => string
  overviewSingle: (label: string, count: string) => string
  overviewDual: (pLabel: string, pCount: string, sLabel: string, sCount: string) => string
  hintResync: string
  hintFocusNeedsYou: string
  hintOpenPanel: string
  hintUnconfirmed: string
  hintFocusRunning: string
  hintStatusSummary: string
}

const DEFAULT_MAX_TEXT_CHARS = 32
const HOST_MAX_TEXT_CHARS = 64
const TOOLTIP_MAX_UTF16 = 256
const MAX_BOT_NAME_GRAPHEMES = 18
const COLD_SYNC_SHOW_THRESHOLD_MS = 300

const GRAPHEME_SEGMENTER = new Intl.Segmenter('en', { granularity: 'grapheme' })
const EMOJI_STRIP_RE = /[\p{Extended_Pictographic}\p{Regional_Indicator}\uFE0E\uFE0F\u200D]/gu
const WHITESPACE_RE = /\s+/g
const PLUGIN_LOCALE_PREFIX_RE = /^plugin:[^/\s]+\/([^\s/]+)$/i

const PRIMARY_LOCALE_MAP = new Map<string, StatusBarLocale>([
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

export function normalizeStatusBarLocale(tag: string | null | undefined): StatusBarLocale {
  if (!tag || typeof tag !== 'string') return 'en'
  let raw = tag.trim()
  if (!raw) return 'en'

  const pluginMatch = PLUGIN_LOCALE_PREFIX_RE.exec(raw)
  if (pluginMatch) raw = pluginMatch[1]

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

const CJK_FULLWIDTH_LOCALES = new Set<StatusBarLocale>(['zh-TW', 'zh-CN', 'ja'])
const TOOLTIP_BRAND_PREFIX = 'Bot Fleet · '

const COPY_BY_LOCALE: Record<StatusBarLocale, StatusBarCopy> = {
  en: {
    syncError: 'Sync error',
    syncing: 'Syncing',
    needsYou: 'Needs you',
    error: 'Error',
    running: 'Run',
    done: 'Done',
    waiting: 'Wait',
    paused: 'Paused',
    standby: 'Standby',
    overviewSyncError: 'Bot sync unavailable',
    overviewSyncing: 'Syncing bot status',
    overviewNoBots: 'No local bots configured',
    overviewStandby: (n) => (n === 1 ? '1 bot on standby' : `All ${n} bots on standby`),
    overviewPaused: (n) => (n === 1 ? '1 bot paused' : `All ${n} bots paused`),
    overviewSingle: (l, c) => `${l}: ${c}`,
    overviewDual: (pl, pc, sl, sc) => `${pl}: ${pc} · ${sl}: ${sc}`,
    hintResync: 'Click to retry sync',
    hintFocusNeedsYou: 'Click to jump to urgent decision',
    hintOpenPanel: 'Click to open Bot Fleet panel',
    hintUnconfirmed: 'Click to inspect fleet status',
    hintFocusRunning: 'Click to jump to active bot',
    hintStatusSummary: 'Click to view status summary'
  },
  'zh-TW': {
    syncError: '同步異常',
    syncing: '同步中',
    needsYou: '待拍板',
    error: '異常',
    running: '執行',
    done: '已完成',
    waiting: '等待',
    paused: '已暫停',
    standby: '全員待機',
    overviewSyncError: '狀態同步異常',
    overviewSyncing: '正在同步 Bot 狀態',
    overviewNoBots: '尚未設定本機 Bot',
    overviewStandby: (n) => (n === 1 ? '1 位 Bot 待機中' : `共 ${n} 位 Bot 全員待機`),
    overviewPaused: (n) => (n === 1 ? '1 位 Bot 已暫停' : `共 ${n} 位 Bot 全員暫停`),
    overviewSingle: (l, c) => `${l} ${c}`,
    overviewDual: (pl, pc, sl, sc) => `${pl} ${pc} · ${sl} ${sc}`,
    hintResync: '點擊重新同步狀態',
    hintFocusNeedsYou: '點擊直跳最急待拍板對話',
    hintOpenPanel: '點擊開啟 Bot Fleet 面板',
    hintUnconfirmed: '點擊檢視艦隊目前狀態',
    hintFocusRunning: '點擊直跳執行中的 Bot',
    hintStatusSummary: '點擊檢視目前狀態摘要'
  },
  'zh-CN': {
    syncError: '同步异常',
    syncing: '同步中',
    needsYou: '待拍板',
    error: '异常',
    running: '运行',
    done: '已完成',
    waiting: '等待',
    paused: '已暂停',
    standby: '全员待机',
    overviewSyncError: '状态同步异常',
    overviewSyncing: '正在同步 Bot 状态',
    overviewNoBots: '尚未配置本地 Bot',
    overviewStandby: (n) => (n === 1 ? '1 个 Bot 待机中' : `共 ${n} 个 Bot 全员待机`),
    overviewPaused: (n) => (n === 1 ? '1 个 Bot 已暂停' : `共 ${n} 个 Bot 全员暂停`),
    overviewSingle: (l, c) => `${l} ${c}`,
    overviewDual: (pl, pc, sl, sc) => `${pl} ${pc} · ${sl} ${sc}`,
    hintResync: '点击重新同步状态',
    hintFocusNeedsYou: '点击直跳最急待拍板对话',
    hintOpenPanel: '点击打开 Bot Fleet 面板',
    hintUnconfirmed: '点击查看舰队当前状态',
    hintFocusRunning: '点击直跳运行中的 Bot',
    hintStatusSummary: '点击查看当前状态摘要'
  },
  ja: {
    syncError: '同期エラー',
    syncing: '同期中',
    needsYou: '要確認',
    error: 'エラー',
    running: '実行',
    done: '完了',
    waiting: '待機',
    paused: '一時停止',
    standby: '全員待機',
    overviewSyncError: 'ステータス同期エラー',
    overviewSyncing: 'ステータスを同期中',
    overviewNoBots: 'ローカル Bot 未設定',
    overviewStandby: (n) => (n === 1 ? '1 台の Bot が待機中' : `${n} 台の Bot が待機中`),
    overviewPaused: (n) => (n === 1 ? '1 台の Bot が一時停止中' : `${n} 台の Bot が一時停止中`),
    overviewSingle: (l, c) => `${l}: ${c}`,
    overviewDual: (pl, pc, sl, sc) => `${pl}: ${pc} · ${sl}: ${sc}`,
    hintResync: 'クリックして再同期',
    hintFocusNeedsYou: 'クリックして最優先の確認へ移動',
    hintOpenPanel: 'クリックして Bot Fleet パネルを開く',
    hintUnconfirmed: 'クリックして状況を確認',
    hintFocusRunning: 'クリックして実行中の Bot へ移動',
    hintStatusSummary: 'クリックして状態サマリーを表示'
  },
  ko: {
    syncError: '동기화 오류',
    syncing: '동기화 중',
    needsYou: '확인 필요',
    error: '오류',
    running: '실행',
    done: '완료',
    waiting: '대기',
    paused: '일시정지',
    standby: '모두 대기',
    overviewSyncError: '상태 동기화 오류',
    overviewSyncing: '상태 동기화 중',
    overviewNoBots: '로컬 Bot 없음',
    overviewStandby: (n) => (n === 1 ? 'Bot 1개 대기 중' : `Bot ${n}개 모두 대기 중`),
    overviewPaused: (n) => (n === 1 ? 'Bot 1개 일시정지' : `Bot ${n}개 모두 일시정지`),
    overviewSingle: (l, c) => `${l}: ${c}`,
    overviewDual: (pl, pc, sl, sc) => `${pl}: ${pc} · ${sl}: ${sc}`,
    hintResync: '클릭하여 다시 동기화',
    hintFocusNeedsYou: '클릭하여 긴급 확인 대화로 이동',
    hintOpenPanel: '클릭하여 Bot Fleet 패널 열기',
    hintUnconfirmed: '클릭하여 현재 상태 확인',
    hintFocusRunning: '클릭하여 실행 중인 Bot으로 이동',
    hintStatusSummary: '클릭하여 상태 요약 보기'
  },
  es: {
    syncError: 'Error de sync',
    syncing: 'Sincronizando',
    needsYou: 'Revisar',
    error: 'Error',
    running: 'Activo',
    done: 'Listo',
    waiting: 'Espera',
    paused: 'Pausado',
    standby: 'En espera',
    overviewSyncError: 'Error de sincronización',
    overviewSyncing: 'Sincronizando estado',
    overviewNoBots: 'Sin bots locales',
    overviewStandby: (n) => (n === 1 ? '1 bot en espera' : `${n} bots en espera`),
    overviewPaused: (n) => (n === 1 ? '1 bot en pausa' : `${n} bots en pausa`),
    overviewSingle: (l, c) => `${l}: ${c}`,
    overviewDual: (pl, pc, sl, sc) => `${pl}: ${pc} · ${sl}: ${sc}`,
    hintResync: 'Clic para reintentar',
    hintFocusNeedsYou: 'Clic para ir a revisión urgente',
    hintOpenPanel: 'Clic para abrir Bot Fleet',
    hintUnconfirmed: 'Clic para consultar el estado',
    hintFocusRunning: 'Clic para ir al bot activo',
    hintStatusSummary: 'Clic para ver resumen'
  },
  fr: {
    syncError: 'Erreur sync',
    syncing: 'Synchro',
    needsYou: 'Décider',
    error: 'Erreur',
    running: 'Actif',
    done: 'Fini',
    waiting: 'Attente',
    paused: 'En pause',
    standby: 'En veille',
    overviewSyncError: 'Erreur de synchronisation',
    overviewSyncing: 'Synchronisation en cours',
    overviewNoBots: 'Aucun bot local',
    overviewStandby: (n) => (n === 1 ? '1 bot en veille' : `${n} bots en veille`),
    overviewPaused: (n) => (n === 1 ? '1 bot en pause' : `${n} bots en pause`),
    overviewSingle: (l, c) => `${l}: ${c}`,
    overviewDual: (pl, pc, sl, sc) => `${pl}: ${pc} · ${sl}: ${sc}`,
    hintResync: 'Cliquer pour resynchroniser',
    hintFocusNeedsYou: 'Cliquer pour ouvrir la décision urgente',
    hintOpenPanel: 'Cliquer pour ouvrir Bot Fleet',
    hintUnconfirmed: 'Cliquer pour vérifier l’état',
    hintFocusRunning: 'Cliquer pour aller au bot actif',
    hintStatusSummary: 'Cliquer pour afficher le résumé'
  },
  pt: {
    syncError: 'Erro de sync',
    syncing: 'Sincronizando',
    needsYou: 'Revisar',
    error: 'Erro',
    running: 'Ativo',
    done: 'Feito',
    waiting: 'Espera',
    paused: 'Pausado',
    standby: 'Em espera',
    overviewSyncError: 'Erro de sincronização',
    overviewSyncing: 'Sincronizando estado',
    overviewNoBots: 'Nenhum bot local',
    overviewStandby: (n) => (n === 1 ? '1 bot em espera' : `${n} bots em espera`),
    overviewPaused: (n) => (n === 1 ? '1 bot pausado' : `${n} bots pausados`),
    overviewSingle: (l, c) => `${l}: ${c}`,
    overviewDual: (pl, pc, sl, sc) => `${pl}: ${pc} · ${sl}: ${sc}`,
    hintResync: 'Clique para tentar novamente',
    hintFocusNeedsYou: 'Clique para ir à decisão urgente',
    hintOpenPanel: 'Clique para abrir Bot Fleet',
    hintUnconfirmed: 'Clique para consultar o estado',
    hintFocusRunning: 'Clique para ir ao bot ativo',
    hintStatusSummary: 'Clique para ver o resumo'
  },
  ru: {
    syncError: 'Ошибка синхр.',
    syncing: 'Синхр.',
    needsYou: 'Решить',
    error: 'Ошибка',
    running: 'Работа',
    done: 'Готово',
    waiting: 'Ждёт',
    paused: 'Пауза',
    standby: 'Ожидание',
    overviewSyncError: 'Ошибка синхронизации',
    overviewSyncing: 'Синхронизация статуса',
    overviewNoBots: 'Локальные боты не настроены',
    overviewStandby: (n) => (n === 1 ? '1 бот в ожидании' : `Все боты (${n}) в ожидании`),
    overviewPaused: (n) => (n === 1 ? '1 бот на паузе' : `Все боты (${n}) на паузе`),
    overviewSingle: (l, c) => `${l}: ${c}`,
    overviewDual: (pl, pc, sl, sc) => `${pl}: ${pc} · ${sl}: ${sc}`,
    hintResync: 'Нажмите для повторной синхр.',
    hintFocusNeedsYou: 'Нажмите для срочного решения',
    hintOpenPanel: 'Нажмите, чтобы открыть Bot Fleet',
    hintUnconfirmed: 'Нажмите для проверки статуса',
    hintFocusRunning: 'Нажмите для перехода к боту',
    hintStatusSummary: 'Нажмите для сводки статуса'
  },
  tr: {
    syncError: 'Eşitleme hatası',
    syncing: 'Eşitleniyor',
    needsYou: 'Karar',
    error: 'Hata',
    running: 'Aktif',
    done: 'Bitti',
    waiting: 'Bekle',
    paused: 'Duraklatıldı',
    standby: 'Beklemede',
    overviewSyncError: 'Durum eşitleme hatası',
    overviewSyncing: 'Durum eşitleniyor',
    overviewNoBots: 'Yerel bot yok',
    overviewStandby: (n) => (n === 1 ? '1 bot beklemede' : `Tüm ${n} bot beklemede`),
    overviewPaused: (n) => (n === 1 ? '1 bot duraklatıldı' : `Tüm ${n} bot duraklatıldı`),
    overviewSingle: (l, c) => `${l}: ${c}`,
    overviewDual: (pl, pc, sl, sc) => `${pl}: ${pc} · ${sl}: ${sc}`,
    hintResync: 'Yeniden eşitlemek için tıklayın',
    hintFocusNeedsYou: 'Acil karara gitmek için tıklayın',
    hintOpenPanel: 'Bot Fleet panelini açmak için tıklayın',
    hintUnconfirmed: 'Durumu incelemek için tıklayın',
    hintFocusRunning: 'Aktif bota gitmek için tıklayın',
    hintStatusSummary: 'Durum özetini görmek için tıklayın'
  },
  de: {
    syncError: 'Sync-Fehler',
    syncing: 'Synchronisiert',
    needsYou: 'Prüfen',
    error: 'Fehler',
    running: 'Aktiv',
    done: 'Fertig',
    waiting: 'Wartend',
    paused: 'Pausiert',
    standby: 'Bereit',
    overviewSyncError: 'Synchronisierungsfehler',
    overviewSyncing: 'Status wird synchronisiert',
    overviewNoBots: 'Keine lokalen Bots',
    overviewStandby: (n) => (n === 1 ? '1 Bot bereit' : `Alle ${n} Bots bereit`),
    overviewPaused: (n) => (n === 1 ? '1 Bot pausiert' : `Alle ${n} Bots pausiert`),
    overviewSingle: (l, c) => `${l}: ${c}`,
    overviewDual: (pl, pc, sl, sc) => `${pl}: ${pc} · ${sl}: ${sc}`,
    hintResync: 'Klicken zum erneuten Sync',
    hintFocusNeedsYou: 'Klicken für dringende Entscheidung',
    hintOpenPanel: 'Klicken zum Öffnen von Bot Fleet',
    hintUnconfirmed: 'Klicken zur Statusprüfung',
    hintFocusRunning: 'Klicken zum aktiven Bot',
    hintStatusSummary: 'Klicken für Statusübersicht'
  }
}

function countCodePoints(text: string): number {
  return Array.from(text).length
}

function splitGraphemes(text: string): string[] {
  const out: string[] = []
  for (const seg of GRAPHEME_SEGMENTER.segment(text)) {
    out.push(seg.segment)
  }
  return out
}

function truncateByGraphemes(text: string, maxGraphemes: number): string {
  const graphemes = splitGraphemes(text)
  if (graphemes.length <= maxGraphemes) return text
  if (maxGraphemes <= 1) return '…'
  return `${graphemes.slice(0, maxGraphemes - 1).join('').trimEnd()}…`
}

function truncatePrefixByCodePoints(label: string, maxCodePoints: number): string {
  if (maxCodePoints <= 0) return ''
  if (maxCodePoints === 1) return '…'
  const graphemes = splitGraphemes(label)
  let prefix = ''
  let used = 0
  const budget = maxCodePoints - 1
  for (const g of graphemes) {
    const len = countCodePoints(g)
    if (used + len > budget) break
    prefix += g
    used += len
  }
  const trimmed = prefix.trimEnd()
  return trimmed.length > 0 ? `${trimmed}…` : '…'
}

function formatCapCount(n: number): string {
  const safe = Math.max(1, Math.floor(n))
  return safe > 99 ? '99+' : String(safe)
}

function sanitizeBotName(rawName: string, fallbackId: string, maxGraphemes = MAX_BOT_NAME_GRAPHEMES): string {
  const cleaned = rawName.replace(EMOJI_STRIP_RE, '').replace(WHITESPACE_RE, ' ').trim()
  const base = cleaned.length > 0 ? cleaned : fallbackId.replace(EMOJI_STRIP_RE, '').replace(WHITESPACE_RE, ' ').trim() || 'Bot'
  return truncateByGraphemes(base, maxGraphemes)
}

function formatCapsuleText(
  primaryLabel: string,
  primaryCount: number | null,
  secondary: { label: string; count: number } | null,
  maxChars: number
): string {
  const safeMax = Number.isFinite(maxChars) ? maxChars : DEFAULT_MAX_TEXT_CHARS
  const limit = Math.max(1, Math.min(HOST_MAX_TEXT_CHARS, Math.floor(safeMax)))

  if (primaryCount === null) {
    if (countCodePoints(primaryLabel) <= limit) return primaryLabel
    return truncatePrefixByCodePoints(primaryLabel, limit)
  }

  const countStr = formatCapCount(primaryCount)
  const primarySegment = `${primaryLabel} ${countStr}`

  if (secondary) {
    const secCountStr = formatCapCount(secondary.count)
    const fullDual = `${primarySegment} · ${secondary.label} ${secCountStr}`
    if (countCodePoints(fullDual) <= limit) return fullDual
  }

  // Step 1: Drop secondary micro-count first
  if (countCodePoints(primarySegment) <= limit) return primarySegment

  // Step 2: Trim label prefix only; NEVER truncate trailing count or 99+
  const countLen = countCodePoints(countStr)
  const availWithSpace = limit - countLen - 1
  if (availWithSpace >= 2) {
    return `${truncatePrefixByCodePoints(primaryLabel, availWithSpace)} ${countStr}`
  }
  const availNoSpace = limit - countLen
  if (availNoSpace >= 2) {
    return `${truncatePrefixByCodePoints(primaryLabel, availNoSpace)}${countStr}`
  }
  if (availNoSpace === 1) {
    return `…${countStr}`
  }
  return countStr
}

function getBotNeedsYouCount(bot: StatusBarBotInput): number {
  const explicit =
    typeof bot.needsYouCount === 'number' && Number.isFinite(bot.needsYouCount)
      ? Math.max(0, Math.floor(bot.needsYouCount))
      : 0
  const itemsLen = bot.needsYouItems?.length ?? 0
  const byState = bot.state === 'needs_you' || bot.state === 'running_needs_you' ? 1 : 0
  return Math.max(explicit, itemsLen, byState)
}

function getBotUnreadCount(bot: StatusBarBotInput): number {
  const explicit =
    typeof bot.unreadCompletionCount === 'number' && Number.isFinite(bot.unreadCompletionCount)
      ? Math.max(0, Math.floor(bot.unreadCompletionCount))
      : 0
  if (explicit > 0) return explicit
  return bot.state === 'just_finished' ? 1 : 0
}

function sortByUrgencyNeedsYou(a: StatusBarBotInput, b: StatusBarBotInput): number {
  const rankA = a.state === 'running_needs_you' ? 0 : 1
  const rankB = b.state === 'running_needs_you' ? 0 : 1
  if (rankA !== rankB) return rankA - rankB
  const actDiff = (b.lastActivityAt ?? 0) - (a.lastActivityAt ?? 0)
  if (actDiff !== 0) return actDiff
  return a.id.localeCompare(b.id)
}

function sortByActivityDesc(a: StatusBarBotInput, b: StatusBarBotInput): number {
  const actDiff = (b.lastActivityAt ?? 0) - (a.lastActivityAt ?? 0)
  if (actDiff !== 0) return actDiff
  return a.id.localeCompare(b.id)
}

interface TooltipGroupSpec {
  label: string
  bots: readonly StatusBarBotInput[]
  includeCount: boolean
  defaultMaxShown: number
}

function formatTooltipGroupLine(
  spec: TooltipGroupSpec,
  maxShown: number,
  nameMaxGraphemes: number,
  locale: StatusBarLocale
): string | null {
  if (spec.bots.length === 0 || maxShown <= 0) return null
  const shown = spec.bots.slice(0, maxShown)
  const parts = shown.map((bot) => {
    const safeName = sanitizeBotName(bot.name, bot.id, nameMaxGraphemes)
    if (spec.includeCount) {
      const k = getBotNeedsYouCount(bot)
      if (k > 1) return `${safeName} (${formatCapCount(k)})`
    }
    return safeName
  })
  const overflow = spec.bots.length - shown.length
  const fullwidth = CJK_FULLWIDTH_LOCALES.has(locale)
  const colonSep = fullwidth ? '：' : ': '
  const itemSep = fullwidth ? '、' : ', '
  const joined = parts.join(itemSep)
  return overflow > 0
    ? `${spec.label}${colonSep}${joined} +${overflow}`
    : `${spec.label}${colonSep}${joined}`
}

function buildBoundedTooltip(
  overviewLine: string,
  primaryGroup: TooltipGroupSpec | null,
  secondaryGroup: TooltipGroupSpec | null,
  clickHintLine: string,
  locale: StatusBarLocale
): string {
  const brandedOverview = overviewLine.startsWith(TOOLTIP_BRAND_PREFIX)
    ? overviewLine
    : `${TOOLTIP_BRAND_PREFIX}${overviewLine}`
  const assemble = (middle: string[]): string =>
    [brandedOverview, ...middle, clickHintLine].join('\n')

  if (!primaryGroup && !secondaryGroup) {
    return assemble([])
  }

  // Try progressive middle-line compression; NEVER alter brandedOverview or clickHintLine.
  const attempts: Array<{ pMax: number; sMax: number; nameCap: number }> = [
    { pMax: primaryGroup?.defaultMaxShown ?? 0, sMax: secondaryGroup?.defaultMaxShown ?? 0, nameCap: MAX_BOT_NAME_GRAPHEMES },
    { pMax: primaryGroup?.defaultMaxShown ?? 0, sMax: Math.min(1, secondaryGroup?.defaultMaxShown ?? 0), nameCap: MAX_BOT_NAME_GRAPHEMES },
    { pMax: Math.min(2, primaryGroup?.defaultMaxShown ?? 0), sMax: Math.min(1, secondaryGroup?.defaultMaxShown ?? 0), nameCap: 14 },
    { pMax: Math.min(2, primaryGroup?.defaultMaxShown ?? 0), sMax: 0, nameCap: 14 },
    { pMax: Math.min(1, primaryGroup?.defaultMaxShown ?? 0), sMax: 0, nameCap: 12 },
    { pMax: Math.min(1, primaryGroup?.defaultMaxShown ?? 0), sMax: 0, nameCap: 8 },
    { pMax: 0, sMax: 0, nameCap: 8 }
  ]

  for (const step of attempts) {
    const middle: string[] = []
    if (primaryGroup && step.pMax > 0) {
      const line = formatTooltipGroupLine(primaryGroup, step.pMax, step.nameCap, locale)
      if (line) middle.push(line)
    }
    if (secondaryGroup && step.sMax > 0) {
      const line = formatTooltipGroupLine(secondaryGroup, step.sMax, step.nameCap, locale)
      if (line) middle.push(line)
    }
    const candidate = assemble(middle)
    if (candidate.length <= TOOLTIP_MAX_UTF16) {
      return candidate
    }
  }

  return assemble([])
}

export function computeStatusBarView(input: StatusBarComputeInput): StatusBarView {
  const locale = normalizeStatusBarLocale(input.locale)
  const copy = COPY_BY_LOCALE[locale]
  const maxTextChars = input.maxTextChars ?? DEFAULT_MAX_TEXT_CHARS
  const bots = input.bots
  const totalBots = bots.length

  const needsYouBots = bots.filter((b) => getBotNeedsYouCount(b) > 0).sort(sortByUrgencyNeedsYou)
  const needsYouTotal = needsYouBots.reduce((sum, b) => sum + getBotNeedsYouCount(b), 0)

  const errorBots = bots.filter((b) => b.state === 'error').sort(sortByActivityDesc)
  const errorCount = errorBots.length

  const runningBots = bots
    .filter((b) => b.state === 'running' || b.state === 'running_needs_you')
    .sort(sortByActivityDesc)
  const runningCount = runningBots.length

  const unreadByBots = bots.reduce((sum, b) => sum + getBotUnreadCount(b), 0)
  const explicitUnread =
    typeof input.unreadCompletionsCount === 'number' && Number.isFinite(input.unreadCompletionsCount)
      ? Math.max(0, Math.floor(input.unreadCompletionsCount))
      : 0
  const justFinishedCount = Math.max(explicitUnread, unreadByBots)
  const justFinishedBots = bots
    .filter((b) => b.state === 'just_finished' || getBotUnreadCount(b) > 0)
    .sort(sortByActivityDesc)

  const waitingBots = bots.filter((b) => b.state === 'waiting').sort(sortByActivityDesc)
  const waitingCount = waitingBots.length

  const allPaused =
    totalBots > 0 && (input.allPaused === true || bots.every((b) => b.paused === true))

  // Helper to resolve clickTarget & click hint when needsYou === 0
  const resolveDefaultClick = (): { target: StatusBarClickTarget; hint: string } => {
    if (input.canOpenPanel === true) {
      return { target: { kind: 'open-panel' }, hint: copy.hintOpenPanel }
    }
    if (input.canOpenPanel === false) {
      if (runningBots.length > 0) {
        return {
          target: { kind: 'focus-running', botId: runningBots[0].id },
          hint: copy.hintFocusRunning
        }
      }
      return { target: { kind: 'status-summary' }, hint: copy.hintStatusSummary }
    }
    // Unconfirmed capability (null / undefined): worker may attempt open-panel,
    // but tooltip MUST remain honest and never promise opening the panel.
    return { target: { kind: 'open-panel' }, hint: copy.hintUnconfirmed }
  }

  // P0: Sync error beats everything
  if (input.syncState === 'error') {
    const text = formatCapsuleText(copy.syncError, null, null, maxTextChars)
    const summaryLine = `${TOOLTIP_BRAND_PREFIX}${copy.overviewSyncError}`
    const tooltip = buildBoundedTooltip(summaryLine, null, null, copy.hintResync, locale)
    return {
      priority: 'P0',
      payload: {
        id: STATUS_BAR_ITEM_ID,
        visible: true,
        text,
        icon: 'error',
        tone: 'danger',
        tooltip
      },
      clickTarget: { kind: 'resync' },
      summaryLine
    }
  }

  // P8a / P8b: Cold sync with no bots yet
  if (input.syncState === 'syncing' && totalBots === 0) {
    const summaryLine = `${TOOLTIP_BRAND_PREFIX}${copy.overviewSyncing}`
    if (input.syncElapsedMs <= COLD_SYNC_SHOW_THRESHOLD_MS) {
      return {
        priority: 'P8a',
        payload: { id: STATUS_BAR_ITEM_ID, visible: false },
        clickTarget: resolveDefaultClick().target,
        summaryLine
      }
    }
    const { target, hint } = resolveDefaultClick()
    const text = formatCapsuleText(copy.syncing, null, null, maxTextChars)
    const tooltip = buildBoundedTooltip(summaryLine, null, null, hint, locale)
    return {
      priority: 'P8b',
      payload: {
        id: STATUS_BAR_ITEM_ID,
        visible: true,
        text,
        icon: 'refresh',
        tone: 'neutral',
        tooltip
      },
      clickTarget: target,
      summaryLine
    }
  }

  // P8c: Ready with 0 bots -> hidden
  if (totalBots === 0) {
    return {
      priority: 'P8c',
      payload: { id: STATUS_BAR_ITEM_ID, visible: false },
      clickTarget: resolveDefaultClick().target,
      summaryLine: `${TOOLTIP_BRAND_PREFIX}${copy.overviewNoBots}`
    }
  }

  // P1: Needs you
  if (needsYouTotal > 0) {
    const topBot = needsYouBots[0]
    const topChatId =
      topBot.needsYouItems?.find((item) => item.chatId)?.chatId ??
      topBot.needsYouItems?.[0]?.chatId ??
      null

    const secondarySpec =
      errorCount > 0
        ? { kind: 'error' as const, label: copy.error, count: errorCount, bots: errorBots }
        : runningCount > 0
          ? { kind: 'running' as const, label: copy.running, count: runningCount, bots: runningBots }
          : null

    const text = formatCapsuleText(
      copy.needsYou,
      needsYouTotal,
      secondarySpec ? { label: secondarySpec.label, count: secondarySpec.count } : null,
      maxTextChars
    )

    const summaryLine = `${TOOLTIP_BRAND_PREFIX}${
      secondarySpec
        ? copy.overviewDual(
            copy.needsYou,
            formatCapCount(needsYouTotal),
            secondarySpec.label,
            formatCapCount(secondarySpec.count)
          )
        : copy.overviewSingle(copy.needsYou, formatCapCount(needsYouTotal))
    }`

    const primaryIds = new Set(needsYouBots.map((b) => b.id))
    const primaryGroup: TooltipGroupSpec = {
      label: copy.needsYou,
      bots: needsYouBots,
      includeCount: true,
      defaultMaxShown: 3
    }
    const dedupSecondaryBots = secondarySpec
      ? secondarySpec.bots.filter((b) => !primaryIds.has(b.id))
      : []
    const secondaryGroup: TooltipGroupSpec | null =
      secondarySpec && dedupSecondaryBots.length > 0
        ? {
            label: secondarySpec.label,
            bots: dedupSecondaryBots,
            includeCount: false,
            defaultMaxShown: 2
          }
        : null

    const tooltip = buildBoundedTooltip(summaryLine, primaryGroup, secondaryGroup, copy.hintFocusNeedsYou, locale)
    return {
      priority: 'P1',
      payload: {
        id: STATUS_BAR_ITEM_ID,
        visible: true,
        text,
        icon: 'bell',
        tone: 'warning',
        tooltip
      },
      clickTarget: { kind: 'focus-needs-you', botId: topBot.id, chatId: topChatId },
      summaryLine
    }
  }

  // P2: Error
  if (errorCount > 0) {
    const { target, hint } = resolveDefaultClick()
    const secondarySpec =
      runningCount > 0
        ? { label: copy.running, count: runningCount, bots: runningBots }
        : null

    const text = formatCapsuleText(
      copy.error,
      errorCount,
      secondarySpec ? { label: secondarySpec.label, count: secondarySpec.count } : null,
      maxTextChars
    )
    const summaryLine = `${TOOLTIP_BRAND_PREFIX}${
      secondarySpec
        ? copy.overviewDual(
            copy.error,
            formatCapCount(errorCount),
            secondarySpec.label,
            formatCapCount(secondarySpec.count)
          )
        : copy.overviewSingle(copy.error, formatCapCount(errorCount))
    }`

    const primaryIds = new Set(errorBots.map((b) => b.id))
    const primaryGroup: TooltipGroupSpec = {
      label: copy.error,
      bots: errorBots,
      includeCount: false,
      defaultMaxShown: 3
    }
    const dedupSecondaryBots = secondarySpec
      ? secondarySpec.bots.filter((b) => !primaryIds.has(b.id))
      : []
    const secondaryGroup: TooltipGroupSpec | null =
      secondarySpec && dedupSecondaryBots.length > 0
        ? {
            label: secondarySpec.label,
            bots: dedupSecondaryBots,
            includeCount: false,
            defaultMaxShown: 2
          }
        : null

    const tooltip = buildBoundedTooltip(summaryLine, primaryGroup, secondaryGroup, hint, locale)
    return {
      priority: 'P2',
      payload: {
        id: STATUS_BAR_ITEM_ID,
        visible: true,
        text,
        icon: 'error',
        tone: 'danger',
        tooltip
      },
      clickTarget: target,
      summaryLine
    }
  }

  // P3: Running (single-segment, no secondary micro-count)
  if (runningCount > 0) {
    const { target, hint } = resolveDefaultClick()
    const text = formatCapsuleText(copy.running, runningCount, null, maxTextChars)
    const summaryLine = `${TOOLTIP_BRAND_PREFIX}${copy.overviewSingle(copy.running, formatCapCount(runningCount))}`
    const primaryGroup: TooltipGroupSpec = {
      label: copy.running,
      bots: runningBots,
      includeCount: false,
      defaultMaxShown: 3
    }
    const tooltip = buildBoundedTooltip(summaryLine, primaryGroup, null, hint, locale)
    return {
      priority: 'P3',
      payload: {
        id: STATUS_BAR_ITEM_ID,
        visible: true,
        text,
        icon: 'activity',
        tone: 'accent',
        tooltip
      },
      clickTarget: target,
      summaryLine
    }
  }

  // P4: Just finished / unread completions (single-segment)
  if (justFinishedCount > 0) {
    const { target, hint } = resolveDefaultClick()
    const text = formatCapsuleText(copy.done, justFinishedCount, null, maxTextChars)
    const summaryLine = `${TOOLTIP_BRAND_PREFIX}${copy.overviewSingle(copy.done, formatCapCount(justFinishedCount))}`
    const primaryGroup: TooltipGroupSpec | null =
      justFinishedBots.length > 0
        ? {
            label: copy.done,
            bots: justFinishedBots,
            includeCount: false,
            defaultMaxShown: 3
          }
        : null
    const tooltip = buildBoundedTooltip(summaryLine, primaryGroup, null, hint, locale)
    return {
      priority: 'P4',
      payload: {
        id: STATUS_BAR_ITEM_ID,
        visible: true,
        text,
        icon: 'check',
        tone: 'success',
        tooltip
      },
      clickTarget: target,
      summaryLine
    }
  }

  // P5: Waiting (single-segment)
  if (waitingCount > 0) {
    const { target, hint } = resolveDefaultClick()
    const text = formatCapsuleText(copy.waiting, waitingCount, null, maxTextChars)
    const summaryLine = `${TOOLTIP_BRAND_PREFIX}${copy.overviewSingle(copy.waiting, formatCapCount(waitingCount))}`
    const primaryGroup: TooltipGroupSpec = {
      label: copy.waiting,
      bots: waitingBots,
      includeCount: false,
      defaultMaxShown: 3
    }
    const tooltip = buildBoundedTooltip(summaryLine, primaryGroup, null, hint, locale)
    return {
      priority: 'P5',
      payload: {
        id: STATUS_BAR_ITEM_ID,
        visible: true,
        text,
        icon: 'bot',
        tone: 'neutral',
        tooltip
      },
      clickTarget: target,
      summaryLine
    }
  }

  // P6: All paused
  if (allPaused) {
    const { target, hint } = resolveDefaultClick()
    const text = formatCapsuleText(copy.paused, null, null, maxTextChars)
    const summaryLine = `${TOOLTIP_BRAND_PREFIX}${copy.overviewPaused(totalBots)}`
    const tooltip = buildBoundedTooltip(summaryLine, null, null, hint, locale)
    return {
      priority: 'P6',
      payload: {
        id: STATUS_BAR_ITEM_ID,
        visible: true,
        text,
        icon: 'pause',
        tone: 'neutral',
        tooltip
      },
      clickTarget: target,
      summaryLine
    }
  }

  // P7: All standby (totalBots > 0, visible resident, no digits/0)
  const { target, hint } = resolveDefaultClick()
  const text = formatCapsuleText(copy.standby, null, null, maxTextChars)
  const summaryLine = `${TOOLTIP_BRAND_PREFIX}${copy.overviewStandby(totalBots)}`
  const tooltip = buildBoundedTooltip(summaryLine, null, null, hint, locale)
  return {
    priority: 'P7',
    payload: {
      id: STATUS_BAR_ITEM_ID,
      visible: true,
      text,
      icon: 'bot',
      tone: 'neutral',
      tooltip
    },
    clickTarget: target,
    summaryLine
  }
}

export function isSameStatusBarPayload(
  a: StatusBarRenderPayload | null | undefined,
  b: StatusBarRenderPayload | null | undefined
): boolean {
  if (!a && !b) return true
  if (!a || !b) return false
  return (
    a.id === b.id &&
    a.visible === b.visible &&
    a.text === b.text &&
    a.icon === b.icon &&
    a.tone === b.tone &&
    a.tooltip === b.tooltip
  )
}
