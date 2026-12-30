import type {} from 'orca/frame'
import {
  type AvatarPayload,
  FLEET_THEMES,
  FLEET_VIEW_MODES,
  type FleetBotNode,
  type FleetGroup,
  type FleetGroupsStoreV1,
  type FleetNeedsYouItem,
  type FleetPatch,
  type FleetPeerEdge,
  type FleetRecentCompletion,
  type FleetRecentCompletionsStoreV1,
  type FleetSnapshot,
  type FleetTheme,
  type FleetViewMode,
  type FleetWorkerNode,
  type FocusResult,
  type GroupSuggestionErrorCode,
  JUST_FINISHED_FADE_WINDOW_MS,
  JUST_FINISHED_TTL_MS,
  type ParseGroupSuggestionResult,
  getBotStatePriority,
  isBotActiveState,
  isSafeExternalUrl,
  validateFleetTheme,
  validateFleetViewMode
} from '../protocol.ts'
import {
  type CoalescedBotCompletions,
  coalesceCompletionsByBot,
  filterSettledCompletions
} from '../completions.ts'
import {
  UNCATEGORIZED_GROUP_ID,
  applyGroupSuggestion,
  buildGroupingSuggestionPrompt,
  parseGroupSuggestionJson
} from '../grouping.ts'
import {
  type LocaleCode,
  type UiMessages,
  getLocalizedGroupName,
  getMessages,
  resolveHostLocale
} from './i18n.ts'
import { getVisibleWorkersForBot } from './layout.ts'
import {
  createAlertTriangleSvg,
  createBellSvg,
  createCheckDoubleSvg,
  createCheckSvg,
  createChevronUpSvg,
  createCollabElbowSvg,
  createCopySvg,
  createDeckViewSvg,
  createFestiveFlakeSvg,
  createFestiveGiftSvg,
  createFestiveHatSvg,
  createGantryViewSvg,
  createGearSvg,
  createHourglassSvg,
  createKanbanViewSvg,
  createLiquidGlassDefsSvg,
  createLockSvg,
  createOfficeViewSvg,
  createOrganizeGridSvg,
  createPencilSvg,
  createPlannedSvg,
  createReplyAssistSvg,
  createSparkleSvg,
  createStandbyIconSvg,
  createStateMachineViewSvg,
  createThemeIconSvg,
  createTrashSvg,
  createUnlockSvg,
  createWindowsStackSvg,
  svgEl
} from './svg-icons.ts'
import {
  type CollabBranch,
  type CollabBranchPort,
  type CollabBranchSubcard,
  type CollabBranchTone,
  type DeckClusterUnit,
  FANOUT_COLLAPSE_THRESHOLD,
  FANOUT_DEFAULT_VISIBLE,
  buildDeckClusters,
  createStickyDeckLayoutState,
  distributeClustersIntoColumns
} from './collab-cluster.ts'
import {
  CardDetailController,
  formatRelativeTime,
  hasActiveTextSelection
} from './card-detail.ts'
import { type SquadGraph, buildSquadGraph } from './squad-stage.ts'
import { OfficeStageController } from './office-stage.ts'
import { GantryStageController } from './gantry-stage.ts'
import { KanbanStageController } from './kanban-stage.ts'
import { StateMachineStageController } from './state-machine-stage.ts'
import {
  type NeedsYouReplyItemRef,
  NeedsYouReplyStore,
  createNeedsYouReceiptElement
} from './needs-you-reply.ts'

const SKELETON_DELAY_MS = 180
const SKELETON_MIN_HOLD_MS = 300
const HEARTBEAT_MS = 15_000
const UNDO_TOAST_MS = 6_000
const WIDE_TWO_COL_BREAKPOINT = 560

interface UndoState {
  message: string
  previousStore?: FleetGroupsStoreV1
  previousCompletionsStore?: FleetRecentCompletionsStoreV1
  previousCompletions?: FleetRecentCompletion[]
  timer: ReturnType<typeof setTimeout>
}

interface PopoverState {
  kind: 'bot-menu' | 'group-menu' | 'new-group' | 'more-menu' | 'receipt-tray' | 'view-mode'
  anchorX: number
  anchorY: number
  botId?: string
  groupId?: string
  inlineInputOpen?: boolean
  inlineMode?: 'create' | 'rename'
  draftValue?: string
  openedFromTopbar?: boolean
}

const FALLBACK_COLORS = [
  '#3b82f6',
  '#10b981',
  '#8b5cf6',
  '#f59e0b',
  '#ec4899',
  '#06b6d4',
  '#6366f1',
  '#14b8a6'
]

function computeInitials(name: string): string {
  const cleaned = name.trim()
  if (!cleaned) return 'B'
  const parts = cleaned.split(/[\s\-_/]+/).filter(Boolean)
  if (parts.length >= 2) {
    const a = Array.from(parts[0])[0] ?? ''
    const b = Array.from(parts[1])[0] ?? ''
    if (/[\u4e00-\u9fff]/.test(a) || /[\u4e00-\u9fff]/.test(b)) {
      return a.toUpperCase()
    }
    return (a + b).toUpperCase()
  }
  const chars = Array.from(cleaned)
  if (chars.length === 1) return chars[0].toUpperCase()
  if (/[\u4e00-\u9fff]/.test(chars[0])) return chars[0]
  return (chars[0] + chars[1]).toUpperCase()
}

function pickColor(seed: string, preferred?: string | null): string {
  if (preferred && /^#[0-9a-fA-F]{3,8}$/.test(preferred.trim())) return preferred.trim()
  let h = 2166136261
  for (let i = 0; i < seed.length; i += 1) {
    h ^= seed.charCodeAt(i)
    h = Math.imul(h, 16777619)
  }
  return FALLBACK_COLORS[Math.abs(h) % FALLBACK_COLORS.length]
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

export function syncVisibilityPauseClass(
  container: { classList: { toggle: (token: string, force?: boolean) => boolean } },
  visibilityState: string
): boolean {
  const paused = visibilityState === 'hidden'
  container.classList.toggle('fleet-paused', paused)
  return paused
}

export function syncDocumentLang(
  doc:
    | {
        documentElement?: {
          lang: string
          removeAttribute?: (name: string) => void
        } | null
      }
    | undefined,
  locale: LocaleCode
): void {
  const rootEl = doc?.documentElement
  if (!rootEl) return
  if (rootEl.lang !== locale) {
    rootEl.lang = locale
  }
  rootEl.removeAttribute?.('data-bf-default-lang')
}

export function executeIdleTileActivation(params: {
  metaOrCtrl: boolean
  organizeMode: boolean
  hasUnreadReceipt: boolean
  onFocusBot: () => void
  onOpenDetail: () => void
  onMarkRead: () => void
  onOpenOrganizeMenu?: () => void
}): void {
  if (params.metaOrCtrl) {
    params.onFocusBot()
    if (params.hasUnreadReceipt) params.onMarkRead()
    return
  }
  if (params.organizeMode) {
    params.onOpenOrganizeMenu?.()
    return
  }
  params.onOpenDetail()
  if (params.hasUnreadReceipt) params.onMarkRead()
}

export function escapeCssAttrValue(value: string): string {
  if (typeof CSS !== 'undefined' && typeof CSS.escape === 'function') {
    return CSS.escape(value)
  }
  return value.replace(/["\\]/g, '\\$&')
}

export function resolveOverlayFocusTarget<T extends { isConnected: boolean; focus: () => void }>(
  container: { querySelector: (selector: string) => T | null },
  selector: string | null,
  fallbackEl: T | null
): T | null {
  if (selector) {
    const fresh = container.querySelector(selector)
    if (fresh && fresh.isConnected) return fresh
  }
  if (fallbackEl && fallbackEl.isConnected) return fallbackEl
  return null
}

/**
 * Pure helper computing ms remaining before a `just_finished` card enters its smooth fade-out window.
 */
export function computeJustFinishedFadeDelayMs(
  justFinishedAt: number | null,
  nowMs: number,
  ttlMs = JUST_FINISHED_TTL_MS,
  fadeWindowMs = JUST_FINISHED_FADE_WINDOW_MS
): number | null {
  if (typeof justFinishedAt !== 'number' || !Number.isFinite(justFinishedAt)) return null
  const fadeStartAt = justFinishedAt + Math.max(0, ttlMs - fadeWindowMs)
  return Math.max(0, fadeStartAt - nowMs)
}

/**
 * Route A: 1-column full-width list below 560px (narrow sidebar), 2-column grid at >= 560px.
 * Zero horizontal paging.
 */
export function computeTaskDeckColumns(viewportWidth: number): 1 | 2 {
  return viewportWidth >= WIDE_TWO_COL_BREAKPOINT ? 2 : 1
}

/**
 * Item 983: Standby compact nameplate responsive columns:
 * < 460px -> 1 col, 460..719px -> 2 cols, >= 720px -> 3 cols.
 */
export function computeStandbyColumns(viewportWidth: number): 1 | 2 | 3 {
  if (viewportWidth >= 720) return 3
  if (viewportWidth >= 460) return 2
  return 1
}

/**
 * Determines whether a target peer card is scrolled above, below, or inside the deck viewport.
 */
export function computeOffViewportDirection(
  cardRect: { top: number; bottom: number; height: number },
  containerRect: { top: number; bottom: number; height: number }
): 'above' | 'below' | 'visible' {
  if (containerRect.height <= 0 || cardRect.height <= 0) return 'visible'
  if (cardRect.bottom <= containerRect.top + 8) return 'above'
  if (cardRect.top >= containerRect.bottom - 8) return 'below'
  return 'visible'
}

/**
 * Estimates relative rendered height (px) of a Task-First card so wide 2-column masonry
 * balances left/right column heights without leaving dead vertical whitespace gaps.
 */
export function estimateTaskCardWeight(bot: FleetBotNode): number {
  let h = 72 // header (46px avatar) + card padding
  const nyShown = Math.min(2, bot.needsYouItems.length)
  for (let i = 0; i < nyShown; i += 1) {
    const ny = bot.needsYouItems[i]
    h += 54 + (ny.question?.trim() ? 38 : 0) + (ny.prLink ? 24 : 0)
  }
  const extraNy = Math.max(bot.needsYouCount, bot.needsYouItems.length) - nyShown
  if (extraNy > 0) h += 28

  const visibleWorkers = getVisibleWorkersForBot(bot)
  const workerLimit = bot.needsYouItems.length > 0 ? 1 : 2
  const wkShown = Math.min(workerLimit, visibleWorkers.length)
  for (let i = 0; i < wkShown; i += 1) {
    h += 44 + (visibleWorkers[i].prLink ? 24 : 0)
  }
  if (visibleWorkers.length > wkShown) h += 28
  if (visibleWorkers.length === 0 && (bot.state === 'waiting' || bot.state === 'just_finished' || bot.state === 'planned')) {
    h += 44
  }
  if (bot.peerEdges.some((e) => e.kind === 'pending')) {
    h += 36
  }
  return h
}

/**
 * Distributes active cards across 2 independent vertical columns by always placing the next
 * card into the shorter column (left tie-breaker preserves #1 urgency top-left).
 */
export function distributeCardsIntoColumns(
  bots: readonly FleetBotNode[]
): [FleetBotNode[], FleetBotNode[]] {
  const left: FleetBotNode[] = []
  const right: FleetBotNode[] = []
  let leftH = 0
  let rightH = 0
  for (const bot of bots) {
    const w = estimateTaskCardWeight(bot)
    if (leftH <= rightH) {
      left.push(bot)
      leftH += w + 10
    } else {
      right.push(bot)
      rightH += w + 10
    }
  }
  return [left, right]
}

/**
 * Route A: Only render the horizontal group filter bar when >= 2 non-empty groups exist
 * (or while the user explicitly entered group organize mode).
 */
export function shouldShowGroupFilterBar(
  groups: readonly FleetGroup[],
  bots: readonly FleetBotNode[],
  organizeMode: boolean
): boolean {
  if (organizeMode) return true
  const validGroupIds = new Set(groups.map((g) => g.id))
  const nonEmptyGroupIds = new Set<string>()
  for (const bot of bots) {
    if (validGroupIds.has(bot.groupId)) {
      nonEmptyGroupIds.add(bot.groupId)
    }
  }
  return nonEmptyGroupIds.size >= 2
}

/**
 * Route A: Bottom Recent Completions dock appears ONLY when unreadCount > 0.
 * When 0 unread, it auto-hides to reclaim 36px; read completions remain in `⋯ -> Recent completions`.
 */
export function shouldShowBottomCompletionsDock(
  settledCompletions: readonly FleetRecentCompletion[]
): boolean {
  return settledCompletions.some((c) => c.readAt === null)
}

/**
 * Route A: Search matches Bot name, specialty, active worker name/taskTitle,
 * AND needsYouItems[].title & needsYouItems[].question.
 */
export function filterSearchBots(
  bots: readonly FleetBotNode[],
  rawQuery: string
): FleetBotNode[] {
  const q = rawQuery.trim().toLowerCase()
  if (!q) return [...bots]
  return bots.filter((b) => {
    if (b.name.toLowerCase().includes(q)) return true
    if (b.specialty.toLowerCase().includes(q)) return true
    if (
      b.needsYouItems.some(
        (ny) =>
          ny.title.toLowerCase().includes(q) ||
          (ny.question?.toLowerCase().includes(q) ?? false)
      )
    ) {
      return true
    }
    return b.workers.some(
      (w) =>
        w.name.toLowerCase().includes(q) ||
        (w.taskTitle?.toLowerCase().includes(q) ?? false)
    )
  })
}

export interface StackPopoverPosition {
  left: number
  top: number
  width: number
  maxHeight: number
}

export function computeStackPopoverPosition(
  anchorX: number,
  anchorY: number,
  viewportW: number,
  viewportH: number,
  itemCount: number
): StackPopoverPosition {
  const safeW = Math.max(200, Math.floor(viewportW))
  const safeH = Math.max(200, Math.floor(viewportH))
  const isNarrowSymmetric = safeW < 380
  const width = isNarrowSymmetric ? safeW - 16 : Math.min(280, Math.max(184, safeW - 16))
  const baseMaxHeight = Math.min(300, Math.max(120, safeH - 52))
  const estHeight = Math.min(baseMaxHeight, 34 + Math.max(1, itemCount) * 64)
  const left = isNarrowSymmetric ? 8 : Math.max(8, Math.min(safeW - width - 8, Math.round(anchorX)))
  const top = Math.max(40, Math.min(safeH - estHeight - 12, Math.round(anchorY)))
  const maxHeight = Math.max(120, Math.min(baseMaxHeight, safeH - top - 12))
  return { left, top, width, maxHeight }
}

export function formatStackWorkerSublabel(
  worker: Pick<FleetWorkerNode, 'name' | 'branch' | 'taskTitle'>
): string | null {
  const mainTitle = (worker.taskTitle || worker.name || '').trim()
  const mainLower = mainTitle.toLowerCase()

  const cleanName = worker.name?.trim() || ''
  if (cleanName && cleanName.toLowerCase() !== mainLower) {
    return cleanName
  }

  const rawBranch = worker.branch?.trim() || ''
  if (rawBranch) {
    const stripped = rawBranch
      .replace(/^refs\/(?:heads|remotes\/origin|tags)\//, '')
      .trim()
    const segments = stripped.split('/').filter(Boolean)
    const tail = (segments.length > 1 ? segments[segments.length - 1] : stripped).trim()
    if (tail && tail.toLowerCase() !== mainLower) {
      return tail
    }
  }
  return null
}

export function formatStackNeedsYouSublabel(
  item: Pick<FleetNeedsYouItem, 'title' | 'question' | 'prLink'>
): string | null {
  const mainLower = item.title.trim().toLowerCase()
  const cleanQuestion = item.question?.replace(/\s+/g, ' ').trim() || ''
  if (cleanQuestion && cleanQuestion.toLowerCase() !== mainLower) {
    return cleanQuestion
  }
  const prLabel = item.prLink?.label?.trim() || ''
  if (prLabel && prLabel.toLowerCase() !== mainLower) {
    return prLabel
  }
  return null
}

function prefersReducedMotion(): boolean {
  try {
    return (
      typeof window !== 'undefined' &&
      typeof window.matchMedia === 'function' &&
      window.matchMedia('(prefers-reduced-motion: reduce)').matches
    )
  } catch {
    return false
  }
}

export function prefersReducedTransparency(): boolean {
  try {
    return (
      typeof window !== 'undefined' &&
      typeof window.matchMedia === 'function' &&
      window.matchMedia('(prefers-reduced-transparency: reduce)').matches
    )
  } catch {
    return false
  }
}

export function isLiquidGlassTheme(theme: FleetTheme): boolean {
  return theme === 'glass-light' || theme === 'glass-dark'
}

export function isChromiumLiquidRefractSupported(
  ua?: string,
  cssSupports?: (prop: string, value: string) => boolean
): boolean {
  const agent =
    ua ?? (typeof navigator !== 'undefined' && typeof navigator.userAgent === 'string' ? navigator.userAgent : '')
  if (!/(?:Chrome|Chromium|Edg|Electron)\//.test(agent)) return false
  const supportsFn =
    cssSupports ??
    (typeof CSS !== 'undefined' && typeof CSS.supports === 'function'
      ? (p: string, v: string) => CSS.supports(p, v)
      : null)
  if (!supportsFn) return false
  try {
    return supportsFn('backdrop-filter', 'url(#lg-edge-refract)')
  } catch {
    return false
  }
}

export interface BuildThemeMenuOptions {
  activeTheme: FleetTheme
  msg: UiMessages
  onSelect: (theme: FleetTheme) => void
  onFocusIndexChange?: (idx: number) => void
  onEscape?: () => void
  handleArrowNavigation?: boolean
}

export function buildThemeMenuElement(options: BuildThemeMenuOptions): HTMLElement {
  const {
    activeTheme,
    msg,
    onSelect,
    onFocusIndexChange,
    onEscape,
    handleArrowNavigation = true
  } = options
  const menu = el('div', 'bf-theme-menu')
  menu.setAttribute('role', 'menu')
  menu.setAttribute('aria-label', msg.themeMenuAriaLabel)

  const items: Array<{ id: FleetTheme; label: string; swatchClass: string }> = [
    { id: 'follow', label: msg.themeFollow, swatchClass: 'bf-theme-swatch--follow' },
    { id: 'glass-light', label: msg.themeGlassLight, swatchClass: 'bf-theme-swatch--glass-light' },
    { id: 'glass-dark', label: msg.themeGlassDark, swatchClass: 'bf-theme-swatch--glass-dark' },
    { id: 'terminal', label: msg.themeTerminal, swatchClass: 'bf-theme-swatch--terminal' },
    { id: 'cvd', label: msg.themeCvdFull, swatchClass: 'bf-theme-swatch--cvd' }
  ]

  const buttons: HTMLButtonElement[] = []

  items.forEach((item, idx) => {
    const isActive = activeTheme === item.id
    const btn = el('button', `bf-theme-item${isActive ? ' is-active' : ''}`)
    btn.type = 'button'
    btn.setAttribute('role', 'menuitemradio')
    btn.setAttribute('aria-checked', String(isActive))
    btn.dataset.themeOption = item.id
    btn.appendChild(el('span', `bf-theme-swatch ${item.swatchClass}`))
    btn.appendChild(el('span', 'bf-theme-label', item.label))
    btn.appendChild(el('span', 'bf-theme-check', isActive ? '✓' : ''))

    btn.addEventListener('click', (e) => {
      e.stopPropagation()
      onSelect(item.id)
    })

    btn.addEventListener('keydown', (e) => {
      if (handleArrowNavigation && e.key === 'ArrowDown') {
        e.preventDefault()
        e.stopPropagation()
        const next = (idx + 1) % items.length
        onFocusIndexChange?.(next)
        buttons[next]?.focus()
      } else if (handleArrowNavigation && e.key === 'ArrowUp') {
        e.preventDefault()
        e.stopPropagation()
        const prev = (idx - 1 + items.length) % items.length
        onFocusIndexChange?.(prev)
        buttons[prev]?.focus()
      } else if (handleArrowNavigation && e.key === 'Home') {
        e.preventDefault()
        e.stopPropagation()
        onFocusIndexChange?.(0)
        buttons[0]?.focus()
      } else if (handleArrowNavigation && e.key === 'End') {
        e.preventDefault()
        e.stopPropagation()
        const last = items.length - 1
        onFocusIndexChange?.(last)
        buttons[last]?.focus()
      } else if (e.key === 'Escape') {
        e.preventDefault()
        e.stopPropagation()
        onEscape?.()
      }
    })

    buttons.push(btn)
    menu.appendChild(btn)
  })

  return menu
}

function getWorkerSortPriority(state: FleetWorkerNode['state']): number {
  switch (state) {
    case 'failed':
      return 0
    case 'blocked':
      return 1
    case 'working':
      return 2
    case 'waiting':
      return 3
    case 'done':
      return 4
  }
}

export interface BotFleetAppOptions {
  now?: () => Date
}

/**
 * Item 987: Local-timezone Christmas activation window (Dec 24 00:00:00.000 through Dec 25 23:59:59.999).
 * Purely OS-local clock, 0 network requests, 0 permissions.
 */
export function isChristmasWindowLocal(now: Date = new Date()): boolean {
  const ts = now.getTime()
  if (!Number.isFinite(ts)) return false
  return now.getMonth() === 11 && (now.getDate() === 24 || now.getDate() === 25)
}

/**
 * Computes milliseconds remaining until local Dec 26 00:00:00.000 during the Christmas window.
 * Returns null when outside the window.
 */
export function computeMsUntilChristmasEndLocal(now: Date = new Date()): number | null {
  if (!isChristmasWindowLocal(now)) return null
  const endOfChristmas = new Date(now.getFullYear(), 11, 26, 0, 0, 0, 0)
  return Math.max(0, endOfChristmas.getTime() - now.getTime())
}

export class BotFleetApp {
  private readonly root: HTMLElement
  private readonly nowProvider: () => Date
  private readonly contentHost: HTMLElement
  private readonly topbarHost: HTMLElement
  private readonly deckHost: HTMLElement
  private readonly stageHost: HTMLElement
  private readonly overlayHost: HTMLElement
  private readonly detailHost: HTMLElement
  private readonly liveRegion: HTMLElement
  private readonly cardDetail: CardDetailController
  private readonly officeStage: OfficeStageController
  private readonly gantryStage: GantryStageController
  private readonly kanbanStage: KanbanStageController
  private readonly stateStage: StateMachineStageController
  private readonly nyReplyStore: NeedsYouReplyStore
  private unsubscribeNyStore: (() => void) | null = null
  private lastNyDeckSig = ''
  private snapshot: FleetSnapshot | null = null
  private latestSquadGraph: SquadGraph = buildSquadGraph([])
  private loading = true
  private showSkeleton = false
  private skeletonShownAt = 0
  private skeletonDelayTimer: ReturnType<typeof setTimeout> | null = null
  private skeletonHoldTimer: ReturnType<typeof setTimeout> | null = null

  private width = 380
  private height = 640
  private selectedGroupFilter: string | null = null
  private filterNeedsYouOnly = false
  private filterErrorOnly = false
  private organizeMode = false
  private aiGroupOpen = false
  private aiGroupNeedsFocus = false
  private aiGroupDraftText = ''
  private aiGroupRespectLocked = true
  private aiGroupPromptExpanded = false
  private aiGroupCopyStatus: 'idle' | 'copied' | 'fallback' = 'idle'
  private aiGroupCopyTimer: ReturnType<typeof setTimeout> | null = null
  private aiGroupSubmitting = false
  private searchOpen = false
  private searchQuery = ''
  private theme: FleetTheme = 'follow'
  private viewMode: FleetViewMode = 'deck'
  private popover: PopoverState | null = null
  private popoverNeedsFocus = false
  private undoState: UndoState | null = null
  private expandedReceiptBotIds = new Set<string>()
  private expandedClusterIds = new Set<string>()
  private receiptDockWasVisible = false
  private receiptTrayAnimateNext = false
  private returnFocusEl: HTMLElement | null = null
  private returnFocusSelector: string | null = null

  private avatarCache = new Map<string, { requestedKey: string | null; payload: AvatarPayload }>()
  private avatarInFlight = new Set<string>()
  private openChatsCountCache = new Map<string, number>()

  private heartbeatTimer: ReturnType<typeof setInterval> | null = null
  private renderRaf: number | null = null
  private fadeTimers: Array<ReturnType<typeof setTimeout>> = []
  private fadeRafIds: number[] = []
  private lastRenderedLocale: LocaleCode | null = null
  private lastAnnouncedSearchCount: number | null = null
  private lgDefsSvg: SVGSVGElement | null = null
  private deferredRenderPending = false
  private isPointerDown = false
  private lastDeckScrollTop = 0
  private activeSpotlight: { ownerId: string; peerIds: string[] } | null = null
  private stickyDeckLayout = createStickyDeckLayoutState()
  private stickyWorkerSeq = new Map<string, number>()
  private nextWorkerStickySeq = 1
  private festiveActive = false
  private festiveExpiryTimer: ReturnType<typeof setTimeout> | null = null
  private festiveExpiryTargetMs: number | null = null
  private onLocaleSyncHandler: (() => void) | null = null
  private onVisibilityChangeHandler: (() => void) | null = null
  private onUnloadHandler: (() => void) | null = null

  constructor(root: HTMLElement, options: BotFleetAppOptions = {}) {
    this.root = root
    this.nowProvider = options.now ?? (() => new Date())
    this.contentHost = el('div', 'bf-content-host')
    this.topbarHost = el('div', 'bf-slot bf-slot-topbar')
    this.topbarHost.dataset.fleetSlot = 'topbar'
    this.deckHost = el('div', 'bf-slot bf-slot-deck')
    this.deckHost.dataset.fleetSlot = 'deck'
    this.stageHost = el('div', 'bf-slot bf-slot-stage')
    this.stageHost.dataset.fleetSlot = 'stage'
    this.stageHost.hidden = true
    this.overlayHost = el('div', 'bf-slot bf-slot-overlay')
    this.overlayHost.dataset.fleetSlot = 'overlay'
    this.contentHost.replaceChildren(
      this.topbarHost,
      this.deckHost,
      this.stageHost,
      this.overlayHost
    )
    this.detailHost = el('div', 'bf-detail-host')
    this.liveRegion = el('div', 'bf-sr-only')
    this.liveRegion.setAttribute('role', 'status')
    this.liveRegion.setAttribute('aria-live', 'polite')
    this.liveRegion.setAttribute('aria-atomic', 'true')
    this.root.replaceChildren(this.contentHost, this.detailHost, this.liveRegion)

    this.nyReplyStore = new NeedsYouReplyStore({
      fetchItemDetail: (input) => orca.plugin.request('fleet.itemDetail', input),
      replyNeedsYou: (input) => orca.plugin.request('fleet.replyNeedsYou', input),
      onFocusNeedsYou: (botId, itemUid, chatId) => this.focusNeedsYou(botId, itemUid, chatId)
    })
    this.unsubscribeNyStore = this.nyReplyStore.subscribe(() => {
      if (this.viewMode !== 'deck' || this.organizeMode || this.loading || !this.snapshot) return
      const sig = this.nyReplyStore.getSurfaceRenderSig('deck')
      if (sig === this.lastNyDeckSig) return
      this.lastNyDeckSig = sig
      this.syncDeckNeedsYouInPlace()
    })

    this.officeStage = new OfficeStageController(this.stageHost, {
      populateAvatarSlot: (slot, bot) => this.populateAvatarSlot(slot, bot),
      getOpenChatsCount: (botId) =>
        this.openChatsCountCache.get(botId) ??
        this.snapshot?.bots.find((b) => b.id === botId)?.openChatsCount ??
        null,
      onFocusBot: (bot) => {
        void this.focusBot(bot)
      },
      onFocusPeerCollab: (helperBotId, targetChatId, topicShort) => {
        void this.focusPeerCollab(helperBotId, targetChatId, topicShort)
      },
      onFocusNeedsYou: (botId, itemUid, chatId) => {
        void this.focusNeedsYou(botId, itemUid, chatId)
      },
      onOpenBotDetail: (bot, originEl, options) => this.openBotDetail(bot, originEl, options),
      onOpenBotMenu: (bot, anchorEl) => {
        const r = anchorEl.getBoundingClientRect()
        const shell = this.root.getBoundingClientRect()
        this.captureOverlayFocus(anchorEl)
        this.setExclusivePopover({
          kind: 'bot-menu',
          anchorX: Math.max(8, r.left - shell.left),
          anchorY: Math.max(40, r.bottom - shell.top + 4),
          botId: bot.id
        })
        this.render()
      },
      nyReplyStore: this.nyReplyStore,
      prefersReducedMotion: () => prefersReducedMotion()
    })

    this.gantryStage = new GantryStageController(this.stageHost, {
      populateAvatarSlot: (slot, bot) => this.populateAvatarSlot(slot, bot),
      getOpenChatsCount: (botId) =>
        this.openChatsCountCache.get(botId) ??
        this.snapshot?.bots.find((b) => b.id === botId)?.openChatsCount ??
        null,
      onFocusBot: (bot) => {
        void this.focusBot(bot)
      },
      onFocusPeerCollab: (helperBotId, targetChatId, topicShort) => {
        void this.focusPeerCollab(helperBotId, targetChatId, topicShort)
      },
      onFocusNeedsYou: (botId, itemUid, chatId) => {
        void this.focusNeedsYou(botId, itemUid, chatId)
      },
      onOpenBotDetail: (bot, originEl, options) => this.openBotDetail(bot, originEl, options),
      onOpenBotMenu: (bot, anchorEl) => {
        const r = anchorEl.getBoundingClientRect()
        const shell = this.root.getBoundingClientRect()
        this.captureOverlayFocus(anchorEl)
        this.setExclusivePopover({
          kind: 'bot-menu',
          anchorX: Math.max(8, r.left - shell.left),
          anchorY: Math.max(40, r.bottom - shell.top + 4),
          botId: bot.id
        })
        this.render()
      },
      nyReplyStore: this.nyReplyStore,
      prefersReducedMotion: () => prefersReducedMotion()
    })

    this.kanbanStage = new KanbanStageController(this.stageHost, {
      populateAvatarSlot: (slot, bot) => this.populateAvatarSlot(slot, bot),
      getOpenChatsCount: (botId) =>
        this.openChatsCountCache.get(botId) ??
        this.snapshot?.bots.find((b) => b.id === botId)?.openChatsCount ??
        null,
      fetchKanbanData: (input) => orca.plugin.request('fleet.kanbanData', input),
      fetchBotDoneHistory: (input) => orca.plugin.request('fleet.botDoneHistory', input),
      onFocusBot: (bot) => {
        void this.focusBot(bot)
      },
      onOpenBotDetail: (bot, originEl, options) => this.openBotDetail(bot, originEl, options),
      onOpenBotMenu: (bot, anchorEl) => {
        const r = anchorEl.getBoundingClientRect()
        const shell = this.root.getBoundingClientRect()
        this.captureOverlayFocus(anchorEl)
        this.setExclusivePopover({
          kind: 'bot-menu',
          anchorX: Math.max(8, r.left - shell.left),
          anchorY: Math.max(40, r.bottom - shell.top + 4),
          botId: bot.id
        })
        this.render()
      },
      onFocusNeedsYou: (botId, itemUid, chatId) => {
        void this.focusNeedsYou(botId, itemUid, chatId)
      },
      onFocusWorker: (botId, workerId) => {
        void this.focusWorker(botId, workerId)
      },
      onFocusPeerCollab: (helperBotId, targetChatId, topicShort) => {
        void this.focusPeerCollab(helperBotId, targetChatId, topicShort)
      },
      onFocusCompletion: (completionId) => {
        void this.focusCompletion(completionId)
      },
      onOpenExternalPr: (url, completionId) => {
        if (completionId) void this.markCompletionRead({ id: completionId })
        this.openExternalPr(url)
      },
      nyReplyStore: this.nyReplyStore,
      prefersReducedMotion: () => prefersReducedMotion()
    })
    this.kanbanStage.setHidden(true)

    this.stateStage = new StateMachineStageController(this.stageHost, {
      populateAvatarSlot: (slot, bot) => this.populateAvatarSlot(slot, bot),
      fetchStateHistory: () => orca.plugin.request('fleet.stateHistory', undefined),
      onFocusBot: (bot) => {
        void this.focusBot(bot)
      },
      onFocusNeedsYou: (botId, itemUid, chatId) => {
        void this.focusNeedsYou(botId, itemUid, chatId)
      },
      onFocusPeerCollab: (helperBotId, targetChatId, topicShort) => {
        void this.focusPeerCollab(helperBotId, targetChatId, topicShort)
      },
      onOpenBotDetail: (bot, originEl, options) => this.openBotDetail(bot, originEl, options),
      onOpenBotMenu: (bot, anchorEl) => {
        const r = anchorEl.getBoundingClientRect()
        const shell = this.root.getBoundingClientRect()
        this.captureOverlayFocus(anchorEl)
        this.setExclusivePopover({
          kind: 'bot-menu',
          anchorX: Math.max(8, r.left - shell.left),
          anchorY: Math.max(40, r.bottom - shell.top + 4),
          botId: bot.id
        })
        this.render()
      },
      onOpenExternalPr: (url) => {
        this.openExternalPr(url)
      },
      nyReplyStore: this.nyReplyStore,
      prefersReducedMotion: () => prefersReducedMotion(),
      isCvdTheme: () => this.theme === 'cvd'
    })
    this.stateStage.setHidden(true)

    this.cardDetail = new CardDetailController(this.detailHost, {
      getViewportSize: () => ({ width: this.width, height: this.height }),
      getShellRect: () => this.root.getBoundingClientRect(),
      getLocaleAndMsg: () => this.getMsg(),
      getBotById: (botId) => this.snapshot?.bots.find((b) => b.id === botId),
      getGroupById: (groupId) => this.snapshot?.groups.find((g) => g.id === groupId),
      getSquadGraph: () => this.latestSquadGraph,
      fetchBotDetail: (botId) => orca.plugin.request('fleet.botDetail', { botId }),
      fetchBotChats: (botId, includeClosed) =>
        orca.plugin.request('fleet.botChats', { botId, includeClosed }),
      onCloseBotChats: (botId, chatIds, includeClosed) =>
        orca.plugin.request('fleet.closeBotChats', { botId, chatIds, includeClosed }),
      populateAvatarSlot: (slot, bot) => this.populateAvatarSlot(slot, bot),
      onFocusBot: (bot) => this.focusBot(bot),
      onFocusBotChat: (botId, chatId, options) => this.focusBotChat(botId, chatId, options),
      onFocusWorker: (botId, workerId) => this.focusWorker(botId, workerId),
      onFocusNeedsYou: (botId, itemUid, chatId) => this.focusNeedsYou(botId, itemUid, chatId),
      onFocusPeerCollab: (helperBotId, targetChatId, topicShort) =>
        this.focusPeerCollab(helperBotId, targetChatId, topicShort),
      onFocusCompletion: (completionId) => this.focusCompletion(completionId),
      onOpenExternalPr: (url, completionId) => {
        if (completionId) void this.markCompletionRead({ id: completionId })
        this.openExternalPr(url)
      },
      onChatsCountUpdated: (botId, openTotal) => {
        if (this.openChatsCountCache.get(botId) !== openTotal) {
          this.openChatsCountCache.set(botId, openTotal)
          this.scheduleRender()
        }
      },
      findOriginCardElement: (botId) => {
        const escaped = escapeCssAttrValue(botId)
        if (this.viewMode === 'office' && !this.organizeMode) {
          return (
            this.stageHost.querySelector<HTMLElement>(`[data-office-bot-focus="${escaped}"]`) ??
            this.stageHost.querySelector<HTMLElement>(`[data-stage-bot-id="${escaped}"]`) ??
            this.stageHost.querySelector<HTMLElement>(`[data-bot-id="${escaped}"]`)
          )
        }
        if (this.viewMode === 'gantry' && !this.organizeMode) {
          return (
            this.stageHost.querySelector<HTMLElement>(`[data-gantry-lead-focus="${escaped}"]`) ??
            this.stageHost.querySelector<HTMLElement>(`[data-stage-bot-id="${escaped}"]`) ??
            this.stageHost.querySelector<HTMLElement>(`[data-bot-id="${escaped}"]`)
          )
        }
        if (this.viewMode === 'kanban' && !this.organizeMode) {
          return (
            this.stageHost.querySelector<HTMLElement>(`[data-stage-bot-id="${escaped}"]`) ??
            this.stageHost.querySelector<HTMLElement>(`[data-kanban-bot-nav="${escaped}"]`) ??
            this.stageHost.querySelector<HTMLElement>(`[data-bot-id="${escaped}"]`)
          )
        }
        if (this.viewMode === 'state' && !this.organizeMode) {
          return (
            this.stageHost.querySelector<HTMLElement>(`[data-stage-bot-id="${escaped}"]`) ??
            this.stageHost.querySelector<HTMLElement>(`[data-sm-bot-id="${escaped}"]`) ??
            this.stageHost.querySelector<HTMLElement>(`[data-bot-id="${escaped}"]`)
          )
        }
        return (
          this.deckHost.querySelector<HTMLElement>(`[data-open-drawer="${escaped}"]`) ??
          this.deckHost.querySelector<HTMLElement>(`[data-bot-id="${escaped}"]`)
        )
      },
      nyReplyStore: this.nyReplyStore,
      prefersReducedMotion: () => prefersReducedMotion(),
      isCvdTheme: () => this.theme === 'cvd'
    })
  }

  private getCurrentLocale(): LocaleCode {
    const orcaLocale = typeof orca !== 'undefined' ? orca.locale : null
    const docEl = typeof document !== 'undefined' ? document.documentElement : null
    const docLang = docEl && docEl.getAttribute('data-bf-default-lang') !== '1' ? docEl.lang : null
    const navLang =
      typeof navigator !== 'undefined'
        ? (navigator.languages && navigator.languages[0]) || navigator.language
        : null
    return resolveHostLocale({
      orcaLocale,
      documentLang: docLang,
      navigatorLanguage: navLang
    })
  }

  private syncLocale(): LocaleCode {
    const locale = this.getCurrentLocale()
    if (typeof document !== 'undefined') {
      syncDocumentLang(document, locale)
    }
    return locale
  }

  private getMsg(): { locale: LocaleCode; msg: UiMessages } {
    const locale = this.syncLocale()
    return { locale, msg: getMessages(locale) }
  }

  private announce(message: string): void {
    this.liveRegion.textContent = ''
    requestAnimationFrame(() => {
      this.liveRegion.textContent = message
    })
  }

  init(): void {
    void this.mount()
  }

  async mount(): Promise<void> {
    this.syncLocale()
    this.syncFestiveSeason(true)
    this.applyThemeToDocument(this.theme)
    this.measureRoot()
    this.setupResizeObserver()
    this.setupGlobalEvents()
    this.subscribeWorkerEvents()
    this.startLoadingSkeletonTimer()
    this.startHeartbeat()
    await this.connectAndLoad()
  }

  dispose(): void {
    this.destroy()
  }

  destroy(): void {
    this.unsubscribeNyStore?.()
    this.unsubscribeNyStore = null
    this.cardDetail.dispose()
    this.nyReplyStore.dispose()
    this.officeStage.dispose()
    this.gantryStage.dispose()
    this.kanbanStage.dispose()
    this.stateStage.dispose()
    this.clearFestiveExpiryTimer()
    this.clearFadeTimers()
    if (this.undoState) {
      clearTimeout(this.undoState.timer)
      this.undoState = null
    }
    this.resetAiGroupState()
    if (this.heartbeatTimer) {
      clearInterval(this.heartbeatTimer)
      this.heartbeatTimer = null
    }
    if (this.skeletonDelayTimer) {
      clearTimeout(this.skeletonDelayTimer)
      this.skeletonDelayTimer = null
    }
    if (this.skeletonHoldTimer) {
      clearTimeout(this.skeletonHoldTimer)
      this.skeletonHoldTimer = null
    }
    if (this.onLocaleSyncHandler && typeof window !== 'undefined') {
      window.removeEventListener('focus', this.onLocaleSyncHandler)
      window.removeEventListener('languagechange', this.onLocaleSyncHandler)
      this.onLocaleSyncHandler = null
    }
    if (this.onVisibilityChangeHandler && typeof document !== 'undefined') {
      document.removeEventListener('visibilitychange', this.onVisibilityChangeHandler)
      this.onVisibilityChangeHandler = null
    }
    if (this.onUnloadHandler && typeof window !== 'undefined') {
      window.removeEventListener('pagehide', this.onUnloadHandler)
      window.removeEventListener('beforeunload', this.onUnloadHandler)
      this.onUnloadHandler = null
    }
  }

  private clearFestiveExpiryTimer(): void {
    if (this.festiveExpiryTimer !== null) {
      clearTimeout(this.festiveExpiryTimer)
      this.festiveExpiryTimer = null
    }
    this.festiveExpiryTargetMs = null
  }

  private syncFestiveSeason(forceRescheduleTimer = false): boolean {
    const now = this.nowProvider()
    const active = isChristmasWindowLocal(now)
    this.festiveActive = active
    const docEl = typeof document !== 'undefined' ? document.documentElement : null
    if (docEl) {
      if (active) {
        docEl.setAttribute('data-bf-festive', '1')
      } else {
        docEl.removeAttribute('data-bf-festive')
      }
    }
    if (!active) {
      this.clearFestiveExpiryTimer()
      return false
    }
    const targetMs = new Date(now.getFullYear(), 11, 26, 0, 0, 0, 0).getTime()
    const delayMs = Math.max(0, targetMs - now.getTime())
    if (
      forceRescheduleTimer ||
      this.festiveExpiryTimer === null ||
      this.festiveExpiryTargetMs !== targetMs
    ) {
      this.clearFestiveExpiryTimer()
      this.festiveExpiryTargetMs = targetMs
      this.festiveExpiryTimer = setTimeout(() => {
        this.festiveExpiryTimer = null
        this.festiveExpiryTargetMs = null
        const stillActive = this.syncFestiveSeason(true)
        if (!stillActive) {
          if (this.shouldDeferLiveRender()) {
            this.deferredRenderPending = true
          } else {
            this.render()
          }
        }
      }, delayMs)
    }
    return true
  }

  private measureRoot(): void {
    const rect = this.root.getBoundingClientRect()
    this.width = Math.max(280, Math.round(rect.width || window.innerWidth || 380))
    this.height = Math.max(260, Math.round(rect.height || window.innerHeight || 640))
  }

  private setupResizeObserver(): void {
    const ro = new ResizeObserver(() => {
      const prevW = this.width
      const prevH = this.height
      this.measureRoot()
      if (Math.abs(prevW - this.width) > 1 || Math.abs(prevH - this.height) > 1) {
        this.cardDetail.onViewportResized()
        this.scheduleRender()
      }
    })
    ro.observe(this.root)
  }

  private isTextInputActive(): boolean {
    const active = document.activeElement
    if (!active) return false
    const tag = active.tagName.toLowerCase()
    return tag === 'input' || tag === 'textarea' || (active as HTMLElement).isContentEditable
  }

  private shouldDeferLiveRender(): boolean {
    if (this.isPointerDown) return true
    if (hasActiveTextSelection()) return true
    if (this.isTextInputActive()) return true
    if (this.popover?.inlineInputOpen) return true
    if (this.aiGroupOpen) return true
    return false
  }

  private resetAiGroupState(): void {
    this.aiGroupOpen = false
    this.aiGroupNeedsFocus = false
    this.aiGroupDraftText = ''
    this.aiGroupRespectLocked = true
    this.aiGroupPromptExpanded = false
    this.aiGroupCopyStatus = 'idle'
    this.aiGroupSubmitting = false
    if (this.aiGroupCopyTimer !== null) {
      clearTimeout(this.aiGroupCopyTimer)
      this.aiGroupCopyTimer = null
    }
  }

  private flushDeferredRenderIfReady(): void {
    if (!this.deferredRenderPending) return
    if (this.shouldDeferLiveRender()) return
    this.deferredRenderPending = false
    this.scheduleRender()
  }

  private scheduleRender(): void {
    if (this.renderRaf !== null) return
    let fired = false
    const rafId = requestAnimationFrame(() => {
      fired = true
      this.renderRaf = null
      this.render()
    })
    if (!fired) {
      this.renderRaf = rafId
    }
  }

  private startLoadingSkeletonTimer(): void {
    this.skeletonDelayTimer = setTimeout(() => {
      if (!this.loading) return
      this.showSkeleton = true
      this.skeletonShownAt = Date.now()
      this.render()
    }, SKELETON_DELAY_MS)
  }

  private applyThemeToDocument(theme: FleetTheme): void {
    const validated = validateFleetTheme(theme)
    this.theme = validated
    document.documentElement.setAttribute('data-bf-theme', validated)
    this.syncLiquidGlassRuntime()
  }

  private syncLiquidGlassRuntime(): void {
    const enableRefract =
      isLiquidGlassTheme(this.theme) &&
      isChromiumLiquidRefractSupported() &&
      !prefersReducedTransparency()
    document.documentElement.classList.toggle('bf-chromium-refract', enableRefract)
    if (enableRefract) {
      if (!this.lgDefsSvg || !this.lgDefsSvg.isConnected) {
        this.lgDefsSvg = createLiquidGlassDefsSvg()
        this.root.appendChild(this.lgDefsSvg)
      }
    } else if (this.lgDefsSvg) {
      this.lgDefsSvg.remove()
      this.lgDefsSvg = null
    }
  }

  private async selectTheme(nextTheme: FleetTheme): Promise<void> {
    const validated = validateFleetTheme(nextTheme)
    const prevTheme = this.theme
    this.applyThemeToDocument(validated)
    this.render()
    try {
      const res = await orca.plugin.request('fleet.setTheme', { theme: validated })
      if (res.ok) {
        this.applyThemeToDocument(res.theme)
        if (this.snapshot) {
          this.snapshot = { ...this.snapshot, theme: res.theme }
        }
      } else {
        this.applyThemeToDocument(prevTheme)
        this.render()
      }
    } catch {
      this.applyThemeToDocument(prevTheme)
      this.render()
    }
  }

  private async selectViewMode(nextMode: FleetViewMode): Promise<void> {
    const validated = validateFleetViewMode(nextMode)
    const prevMode = this.viewMode
    this.viewMode = validated
    if (this.snapshot) {
      this.snapshot = { ...this.snapshot, viewMode: validated }
    }
    this.render()
    try {
      const res = await orca.plugin.request('fleet.setViewMode', { viewMode: validated })
      if (res.ok) {
        this.viewMode = validateFleetViewMode(res.viewMode)
        if (this.snapshot) {
          this.snapshot = { ...this.snapshot, viewMode: this.viewMode }
        }
        this.render()
      } else {
        this.viewMode = prevMode
        if (this.snapshot) {
          this.snapshot = { ...this.snapshot, viewMode: prevMode }
        }
        this.render()
      }
    } catch {
      this.viewMode = prevMode
      if (this.snapshot) {
        this.snapshot = { ...this.snapshot, viewMode: prevMode }
      }
      this.render()
    }
  }

  private clearFadeTimers(): void {
    for (const timer of this.fadeTimers) clearTimeout(timer)
    this.fadeTimers = []
    if (typeof cancelAnimationFrame === 'function') {
      for (const id of this.fadeRafIds) cancelAnimationFrame(id)
    }
    this.fadeRafIds = []
  }

  private scheduleJustFinishedFadeOuts(bots: readonly FleetBotNode[]): void {
    this.clearFadeTimers()
    const nowMs = Date.now()
    for (const bot of bots) {
      if (bot.state !== 'just_finished' || bot.justFinishedAt === null) continue
      const delayMs = computeJustFinishedFadeDelayMs(bot.justFinishedAt, nowMs)
      if (delayMs === null) continue
      const botId = bot.id
      const applyFade = () => {
        if (this.cardDetail.isOpen() && this.cardDetail.getOpenBotId() === botId) {
          return
        }
        const cardEl = this.contentHost.querySelector<HTMLElement>(
          `[data-bot-card="${escapeCssAttrValue(botId)}"]`
        )
        cardEl?.classList.add('bf-card--fading-out')
      }
      if (delayMs === 0) {
        const raf1 = requestAnimationFrame(() => {
          const raf2 = requestAnimationFrame(applyFade)
          this.fadeRafIds.push(raf2)
        })
        this.fadeRafIds.push(raf1)
      } else {
        const timer = setTimeout(applyFade, delayMs)
        this.fadeTimers.push(timer)
      }
    }
  }

  private syncOpenChatsCountCacheFromSnapshot(
    prevBots: readonly FleetBotNode[] | undefined,
    nextBots: readonly FleetBotNode[]
  ): void {
    const prevById = new Map<string, number | undefined>()
    if (prevBots) {
      for (const b of prevBots) prevById.set(b.id, b.openChatsCount)
    }
    for (const bot of nextBots) {
      if (typeof bot.openChatsCount !== 'number') continue
      if (!prevById.has(bot.id) || bot.openChatsCount !== prevById.get(bot.id)) {
        this.openChatsCountCache.set(bot.id, bot.openChatsCount)
      }
    }
  }

  private finishLoading(snap: FleetSnapshot): void {
    const prevBots = this.snapshot?.bots
    this.snapshot = snap
    this.syncOpenChatsCountCacheFromSnapshot(prevBots, snap.bots)
    this.nyReplyStore.syncWithBots(snap.bots)
    this.applyThemeToDocument(snap.theme)
    this.viewMode = validateFleetViewMode(snap.viewMode)
    const finalize = () => {
      this.loading = false
      this.showSkeleton = false
      this.render()
    }
    if (this.skeletonDelayTimer) {
      clearTimeout(this.skeletonDelayTimer)
      this.skeletonDelayTimer = null
    }
    if (this.showSkeleton) {
      const elapsed = Date.now() - this.skeletonShownAt
      const remaining = SKELETON_MIN_HOLD_MS - elapsed
      if (remaining > 0) {
        this.skeletonHoldTimer = setTimeout(() => {
          this.skeletonHoldTimer = null
          finalize()
        }, remaining)
        return
      }
    }
    finalize()
  }

  private subscribeWorkerEvents(): void {
    orca.plugin.on('fleet.patch', (patch: FleetPatch) => {
      this.applyPatch(patch)
    })
    orca.on('theme', ({ colorScheme }) => {
      document.documentElement.classList.toggle('light', colorScheme === 'light')
      document.documentElement.classList.toggle('dark', colorScheme === 'dark')
      if (this.viewMode === 'gantry' && !this.organizeMode && this.snapshot) {
        this.scheduleRender()
      }
    })
  }

  private async connectAndLoad(): Promise<void> {
    try {
      const snap = await orca.plugin.request('fleet.connect', {
        visible: document.visibilityState !== 'hidden'
      })
      this.finishLoading(snap)
    } catch {
      try {
        const snap = await orca.plugin.request('fleet.snapshot', { forceRefresh: true })
        this.finishLoading(snap)
      } catch {
        this.loading = false
        this.showSkeleton = false
        this.render()
      }
    }
  }

  private startHeartbeat(): void {
    const syncVisibilityPause = () => {
      syncVisibilityPauseClass(this.root, document.visibilityState)
    }
    const syncLocaleIfChanged = () => {
      const prevFestive = this.festiveActive
      const nextFestive = this.syncFestiveSeason(true)
      const next = this.syncLocale()
      if ((this.lastRenderedLocale && this.lastRenderedLocale !== next) || prevFestive !== nextFestive) {
        if (this.shouldDeferLiveRender()) {
          this.deferredRenderPending = true
        } else {
          this.scheduleRender()
        }
      }
    }
    syncVisibilityPause()

    this.heartbeatTimer = setInterval(() => {
      const visible = document.visibilityState !== 'hidden'
      void orca.plugin.request('fleet.ping', { visible }).catch(() => {})
      syncLocaleIfChanged()
    }, HEARTBEAT_MS)

    window.addEventListener('focus', syncLocaleIfChanged)
    window.addEventListener('languagechange', syncLocaleIfChanged)
    this.onLocaleSyncHandler = syncLocaleIfChanged

    const onVisibilityChange = () => {
      syncVisibilityPause()
      const prevFestive = this.festiveActive
      const nextFestive = this.syncFestiveSeason(true)
      if (prevFestive !== nextFestive && !this.shouldDeferLiveRender()) {
        this.render()
      }
      if (document.visibilityState === 'hidden') {
        this.officeStage.setHidden(true)
        this.gantryStage.setHidden(true)
        this.kanbanStage.setHidden(true)
        this.stateStage.setHidden(true)
        void orca.plugin.request('fleet.ping', { visible: false }).catch(() => {})
      } else {
        this.officeStage.setHidden(!(this.viewMode === 'office' && !this.organizeMode))
        this.gantryStage.setHidden(!(this.viewMode === 'gantry' && !this.organizeMode))
        this.kanbanStage.setHidden(!(this.viewMode === 'kanban' && !this.organizeMode))
        this.stateStage.setHidden(!(this.viewMode === 'state' && !this.organizeMode))
        syncLocaleIfChanged()
        void orca.plugin
          .request('fleet.connect', { visible: true })
          .then((snap) => {
            const prevBots = this.snapshot?.bots
            this.snapshot = snap
            this.syncOpenChatsCountCacheFromSnapshot(prevBots, snap.bots)
            this.nyReplyStore.syncWithBots(snap.bots)
            this.applyThemeToDocument(snap.theme)
            this.viewMode = validateFleetViewMode(snap.viewMode)
            if (this.shouldDeferLiveRender()) {
              this.deferredRenderPending = true
            } else {
              this.render()
            }
          })
          .catch(() => {})
      }
    }
    this.onVisibilityChangeHandler = onVisibilityChange
    document.addEventListener('visibilitychange', onVisibilityChange)

    const onUnload = () => {
      this.unsubscribeNyStore?.()
      this.unsubscribeNyStore = null
      this.cardDetail.dispose()
      this.nyReplyStore.dispose()
      this.officeStage.dispose()
      this.gantryStage.dispose()
      this.kanbanStage.dispose()
      this.stateStage.dispose()
      this.clearFestiveExpiryTimer()
      this.clearFadeTimers()
      if (this.undoState) {
        clearTimeout(this.undoState.timer)
        this.undoState = null
      }
      if (this.skeletonDelayTimer) {
        clearTimeout(this.skeletonDelayTimer)
        this.skeletonDelayTimer = null
      }
      if (this.skeletonHoldTimer) {
        clearTimeout(this.skeletonHoldTimer)
        this.skeletonHoldTimer = null
      }
      if (this.heartbeatTimer) {
        clearInterval(this.heartbeatTimer)
        this.heartbeatTimer = null
      }
      void orca.plugin.request('fleet.disconnect', undefined).catch(() => {})
    }
    this.onUnloadHandler = onUnload
    window.addEventListener('pagehide', onUnload)
    window.addEventListener('beforeunload', onUnload)
  }

  private applyPatch(patch: FleetPatch): void {
    if (!this.snapshot) {
      void this.connectAndLoad()
      return
    }
    if (patch.seq <= this.snapshot.seq) return

    const prevNeedsYouById = new Map<string, number>()
    for (const b of this.snapshot.bots) prevNeedsYouById.set(b.id, b.needsYouCount)

    const botMap = new Map<string, FleetBotNode>()
    for (const b of this.snapshot.bots) botMap.set(b.id, b)
    for (const id of patch.removedBotIds) {
      botMap.delete(id)
      this.avatarCache.delete(id)
      this.openChatsCountCache.delete(id)
    }

    let announcedBot: { name: string; count: number } | null = null
    for (const updated of patch.updatedBots) {
      const prevBot = botMap.get(updated.id)
      const prevCount = prevNeedsYouById.get(updated.id) ?? 0
      if (updated.needsYouCount > prevCount) {
        announcedBot = { name: updated.name, count: updated.needsYouCount }
      }
      if (
        typeof updated.openChatsCount === 'number' &&
        updated.openChatsCount !== prevBot?.openChatsCount
      ) {
        this.openChatsCountCache.set(updated.id, updated.openChatsCount)
      }
      botMap.set(updated.id, updated)
      const cached = this.avatarCache.get(updated.id)
      if (cached && cached.requestedKey !== updated.avatarKey) {
        this.avatarCache.delete(updated.id)
      }
    }

    const nextGroups = patch.groups ?? this.snapshot.groups
    if (
      this.selectedGroupFilter &&
      !nextGroups.some((g) => g.id === this.selectedGroupFilter)
    ) {
      this.selectedGroupFilter = null
    }

    const nextTheme = patch.theme ? validateFleetTheme(patch.theme) : this.snapshot.theme
    if (patch.theme && nextTheme !== this.theme) {
      this.applyThemeToDocument(nextTheme)
    }

    const nextViewMode =
      patch.viewMode !== undefined
        ? validateFleetViewMode(patch.viewMode)
        : validateFleetViewMode(this.snapshot.viewMode)
    if (patch.viewMode !== undefined) {
      this.viewMode = nextViewMode
    }

    this.snapshot = {
      ...this.snapshot,
      seq: patch.seq,
      generatedAt: patch.generatedAt,
      groups: nextGroups,
      bots: [...botMap.values()],
      recentCompletions: patch.recentCompletions ?? this.snapshot.recentCompletions,
      summary: patch.summary,
      autoBannerVisible: false,
      theme: nextTheme,
      viewMode: nextViewMode
    }
    this.nyReplyStore.syncWithBots(this.snapshot.bots)

    if (announcedBot) {
      const { msg } = this.getMsg()
      this.announce(msg.liveNewNeedsYou(announcedBot.name, announcedBot.count))
    }

    const openDetailBotId = this.cardDetail.getOpenBotId()
    if (openDetailBotId) {
      this.cardDetail.onBotPatched(botMap.get(openDetailBotId) ?? null)
    }

    if (this.shouldDeferLiveRender()) {
      this.deferredRenderPending = true
      return
    }
    this.scheduleRender()
  }

  private restoreOverlayFocus(): void {
    const selector = this.returnFocusSelector
    const fallbackEl = this.returnFocusEl
    this.returnFocusSelector = null
    this.returnFocusEl = null
    requestAnimationFrame(() => {
      const target = resolveOverlayFocusTarget(this.contentHost, selector, fallbackEl)
      target?.focus()
    })
  }

  private captureOverlayFocus(elRef: HTMLElement | null, selector?: string): void {
    const active = document.activeElement instanceof HTMLElement ? document.activeElement : null
    this.returnFocusEl = elRef ?? active
    this.returnFocusSelector = selector ?? null
  }

  private setupGlobalEvents(): void {
    document.addEventListener('keydown', (e) => {
      if (this.cardDetail.handleKeyDown(e)) {
        return
      }
      if (this.aiGroupOpen && e.key === 'Tab') {
        const sheet = this.contentHost.querySelector<HTMLElement>('.bf-ai-group-sheet')
        if (sheet) {
          const focusables = Array.from(
            sheet.querySelectorAll<HTMLElement>(
              'button:not([disabled]), textarea:not([disabled]), input:not([disabled]), [tabindex]:not([tabindex="-1"])'
            )
          ).filter((node) => !node.hidden)
          if (focusables.length > 0) {
            const active = document.activeElement as HTMLElement | null
            const idx = active ? focusables.indexOf(active) : -1
            if (e.shiftKey) {
              if (idx <= 0) {
                e.preventDefault()
                focusables[focusables.length - 1]?.focus()
              }
            } else if (idx === -1 || idx >= focusables.length - 1) {
              e.preventDefault()
              focusables[0]?.focus()
            }
          }
          return
        }
      }
      if (e.key === 'Escape') {
        if (this.aiGroupOpen) {
          this.resetAiGroupState()
          this.render()
          this.restoreOverlayFocus()
          return
        }
        if (this.popover) {
          this.popover = null
          this.popoverNeedsFocus = false
          this.render()
          this.restoreOverlayFocus()
          return
        }
        if (this.searchOpen) {
          this.searchOpen = false
          this.searchQuery = ''
          this.lastAnnouncedSearchCount = null
          this.render()
          this.restoreOverlayFocus()
          return
        }
        if (this.organizeMode) {
          this.organizeMode = false
          this.render()
          return
        }
        if (this.filterNeedsYouOnly || this.filterErrorOnly) {
          this.filterNeedsYouOnly = false
          this.filterErrorOnly = false
          this.render()
          return
        }
      }

      if (e.key === '/' && !this.searchOpen && !this.aiGroupOpen && !this.isTextInputActive()) {
        e.preventDefault()
        const searchBtn = this.contentHost.querySelector<HTMLElement>('[data-search-toggle="1"]')
        this.captureOverlayFocus(searchBtn, '[data-search-toggle="1"]')
        this.searchOpen = true
        this.searchQuery = ''
        this.popover = null
        this.render()
      }
    })

    document.addEventListener('click', (e) => {
      const target = e.target as HTMLElement | null
      if (!target) return
      if (
        this.popover &&
        !target.closest('.bf-popover') &&
        !target.closest('[data-more-menu="1"]') &&
        !target.closest('[data-view-mode-toggle="1"]')
      ) {
        this.popover = null
        this.popoverNeedsFocus = false
        this.render()
      }
      if (
        this.searchOpen &&
        !target.closest('.bf-search-overlay') &&
        !target.closest('[data-search-toggle="1"]')
      ) {
        this.searchOpen = false
        this.searchQuery = ''
        this.lastAnnouncedSearchCount = null
        this.render()
      }
    })

    if (typeof window !== 'undefined' && typeof window.matchMedia === 'function') {
      const rtQuery = window.matchMedia('(prefers-reduced-transparency: reduce)')
      const onRtChange = () => this.syncLiquidGlassRuntime()
      rtQuery.addEventListener?.('change', onRtChange)
    }

    document.addEventListener('pointerdown', () => {
      this.isPointerDown = true
    })
    const clearPointerDown = () => {
      this.isPointerDown = false
      // Defer flush past the current click dispatch so live patches never detach clicked buttons mid-click
      setTimeout(() => this.flushDeferredRenderIfReady(), 0)
    }
    document.addEventListener('pointerup', clearPointerDown)
    document.addEventListener('pointercancel', clearPointerDown)
    document.addEventListener('selectionchange', () => {
      if (!hasActiveTextSelection()) {
        this.flushDeferredRenderIfReady()
      }
    })
    document.addEventListener('focusout', () => {
      setTimeout(() => this.flushDeferredRenderIfReady(), 0)
    })
    window.addEventListener('blur', clearPointerDown)

    // Item 983 & 985: Delegated bidirectional Hover & Keyboard Focus Peer Spotlight
    // Covers both inline .bf-tc-collab-btn rows AND Mode 2 dashed .bf-collab-port-pill coupling slots
    const findSpotlightBtn = (node: EventTarget | null): HTMLElement | null => {
      const elNode = node as HTMLElement | null
      if (!elNode || typeof elNode.closest !== 'function') return null
      return (
        elNode.closest<HTMLElement>('.bf-tc-collab-btn') ??
        elNode.closest<HTMLElement>('.bf-collab-port-pill')
      )
    }
    this.contentHost.addEventListener('pointerover', (e) => {
      const pe = e as PointerEvent
      if (pe.pointerType === 'touch') return
      if (!this.isFinePointerHoverEnv()) return
      const btn = findSpotlightBtn(e.target)
      if (!btn) return
      this.activatePeerSpotlightFromElement(btn)
    })
    this.contentHost.addEventListener('pointerout', (e) => {
      const btn = findSpotlightBtn(e.target)
      if (!btn) return
      const rel = (e as PointerEvent).relatedTarget as HTMLElement | null
      if (rel && btn.contains(rel)) return
      const focused = document.activeElement instanceof HTMLElement ? document.activeElement : null
      if (focused && findSpotlightBtn(focused) === btn) return
      this.clearPeerSpotlight()
    })
    this.contentHost.addEventListener('focusin', (e) => {
      const btn = findSpotlightBtn(e.target)
      if (!btn) return
      this.activatePeerSpotlightFromElement(btn)
    })
    this.contentHost.addEventListener('focusout', (e) => {
      const btn = findSpotlightBtn(e.target)
      if (!btn) return
      const rel = (e as FocusEvent).relatedTarget as HTMLElement | null
      if (rel && findSpotlightBtn(rel)) return
      this.clearPeerSpotlight()
    })
  }

  private isFinePointerHoverEnv(): boolean {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return true
    try {
      const q = window.matchMedia('(hover: hover) and (pointer: fine)')
      return q ? q.matches !== false : true
    } catch {
      return true
    }
  }

  private activatePeerSpotlightFromElement(btn: HTMLElement): void {
    const ownerId = btn.dataset.collabOwner || ''
    const rawPeers = btn.dataset.collabPeers || btn.dataset.collabPeer || ''
    const peerIds = rawPeers
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean)
    if (!ownerId || peerIds.length === 0) return
    if (
      this.activeSpotlight &&
      this.activeSpotlight.ownerId === ownerId &&
      this.activeSpotlight.peerIds.length === peerIds.length &&
      this.activeSpotlight.peerIds.every((id, i) => id === peerIds[i])
    ) {
      return
    }
    this.applyPeerSpotlight(ownerId, peerIds)
  }

  applyPeerSpotlight(ownerId: string, peerIds: readonly string[]): void {
    this.clearPeerSpotlight()
    const uniquePeers = [...new Set(peerIds.filter(Boolean))]
    if (!ownerId || uniquePeers.length === 0) return

    this.activeSpotlight = { ownerId, peerIds: uniquePeers }
    this.root.classList.add('has-peer-spotlight')
    const deckBody = this.contentHost.querySelector<HTMLElement>('.bf-deck-body')
    deckBody?.classList.add('has-peer-spotlight')

    const markIds = [ownerId, ...uniquePeers]
    for (const id of markIds) {
      const cardEl = this.contentHost.querySelector<HTMLElement>(
        `[data-bot-card="${escapeCssAttrValue(id)}"]`
      )
      if (cardEl) {
        cardEl.classList.add('is-peer-spotlight')
      }
    }

    // Highlight reciprocal collab rows inside peerCard AND sibling Mode 2 port pills owned by pid
    const allPortPills = Array.from(
      this.contentHost.querySelectorAll<HTMLElement>('.bf-collab-port-pill')
    )
    for (const pid of uniquePeers) {
      const peerCard = this.contentHost.querySelector<HTMLElement>(
        `[data-bot-card="${escapeCssAttrValue(pid)}"]`
      )
      const peerCollabs: HTMLElement[] = peerCard
        ? Array.from(peerCard.querySelectorAll<HTMLElement>('.bf-tc-collab-btn'))
        : []
      for (const pill of allPortPills) {
        if (pill.dataset.collabOwner === pid) {
          peerCollabs.push(pill)
        }
      }
      for (const cBtn of peerCollabs) {
        const listed = (cBtn.dataset.collabPeers || cBtn.dataset.collabPeer || '')
          .split(',')
          .map((s) => s.trim())
        if (listed.includes(ownerId)) {
          cBtn.classList.add('is-peer-collab-match')
        }
      }
    }

    // Off-viewport Edge Peer Beacon (when target peer card is scrolled above or below deck viewport)
    if (deckBody && this.snapshot) {
      const bodyRect = deckBody.getBoundingClientRect()
      let abovePeerId: string | null = null
      let belowPeerId: string | null = null
      for (const pid of uniquePeers) {
        const peerCard = this.contentHost.querySelector<HTMLElement>(
          `[data-bot-card="${escapeCssAttrValue(pid)}"]`
        )
        if (!peerCard) continue
        const dir = computeOffViewportDirection(peerCard.getBoundingClientRect(), bodyRect)
        if (dir === 'above' && !abovePeerId) abovePeerId = pid
        else if (dir === 'below' && !belowPeerId) belowPeerId = pid
      }
      if (abovePeerId) {
        const beacon = this.buildPeerBeaconElement(abovePeerId, 'above', this.snapshot)
        if (beacon) this.contentHost.appendChild(beacon)
      }
      if (belowPeerId) {
        const beacon = this.buildPeerBeaconElement(belowPeerId, 'below', this.snapshot)
        if (beacon) this.contentHost.appendChild(beacon)
      }
    }
  }

  private buildPeerBeaconElement(
    peerBotId: string,
    position: 'above' | 'below',
    snap: FleetSnapshot
  ): HTMLElement | null {
    const peerBot = snap.bots.find((b) => b.id === peerBotId)
    if (!peerBot) return null
    const beacon = el(
      'div',
      `bf-peer-beacon bf-peer-beacon--${position === 'above' ? 'top' : 'bottom'}`
    )
    beacon.dataset.peerBeacon = peerBot.id
    beacon.dataset.peerBeaconDir = position
    beacon.setAttribute('aria-hidden', 'true')
    beacon.appendChild(el('span', 'bf-peer-beacon-arrow', position === 'above' ? '▴' : '▾'))
    const av = el('span', 'bf-peer-beacon-av')
    av.dataset.avatarBot = peerBot.id
    this.populateAvatarSlot(av, peerBot)
    beacon.appendChild(av)
    beacon.appendChild(el('span', 'bf-peer-beacon-name', peerBot.name))
    return beacon
  }

  clearPeerSpotlight(): void {
    this.activeSpotlight = null
    this.root.classList.remove('has-peer-spotlight')
    const deckBody = this.contentHost.querySelector<HTMLElement>('.bf-deck-body')
    deckBody?.classList.remove('has-peer-spotlight')
    for (const node of Array.from(this.contentHost.querySelectorAll('.is-peer-spotlight'))) {
      node.classList.remove('is-peer-spotlight')
    }
    for (const node of Array.from(this.contentHost.querySelectorAll('.is-peer-collab-match'))) {
      node.classList.remove('is-peer-collab-match')
    }
    for (const beacon of Array.from(this.contentHost.querySelectorAll('.bf-peer-beacon'))) {
      beacon.remove()
    }
  }

  private setExclusivePopover(next: PopoverState | null, focusMenu = true): void {
    this.popover = next
    this.popoverNeedsFocus = Boolean(next && focusMenu)
    if (next) {
      this.searchOpen = false
      if (this.cardDetail.isOpen()) this.cardDetail.close()
    }
  }

  private showUndoToast(
    message: string,
    previousStore?: FleetGroupsStoreV1,
    completionsUndo?: {
      previousCompletionsStore: FleetRecentCompletionsStoreV1
      previousCompletions: FleetRecentCompletion[]
    }
  ): void {
    if (this.undoState) clearTimeout(this.undoState.timer)
    const timer = setTimeout(() => {
      this.undoState = null
      this.render()
    }, UNDO_TOAST_MS)
    this.undoState = {
      message,
      previousStore,
      previousCompletionsStore: completionsUndo?.previousCompletionsStore,
      previousCompletions: completionsUndo?.previousCompletions,
      timer
    }
    this.render()
  }

  private async runUndo(): Promise<void> {
    if (!this.undoState) return
    const { previousStore, previousCompletionsStore, previousCompletions } = this.undoState
    clearTimeout(this.undoState.timer)
    this.undoState = null
    this.render()

    if (previousStore) {
      try {
        const res = await orca.plugin.request('fleet.restoreGroupsStore', {
          store: previousStore
        })
        if (res.ok) {
          this.snapshot = res.snapshot
          this.render()
        }
      } catch {
        // ignore
      }
      return
    }

    if (previousCompletionsStore) {
      if (this.snapshot && previousCompletions) {
        this.snapshot = { ...this.snapshot, recentCompletions: previousCompletions }
        this.render()
      }
      try {
        const res = await orca.plugin.request('fleet.restoreCompletionsStore', {
          store: previousCompletionsStore
        })
        if (res.ok && res.recentCompletions && this.snapshot) {
          this.snapshot = { ...this.snapshot, recentCompletions: res.recentCompletions }
          this.render()
        }
      } catch {
        // ignore
      }
    }
  }

  private requestAvatarLazy(bot: FleetBotNode): void {
    const cached = this.avatarCache.get(bot.id)
    if (cached && cached.requestedKey === bot.avatarKey) return
    if (this.avatarInFlight.has(bot.id)) return
    this.avatarInFlight.add(bot.id)
    const requestedKey = bot.avatarKey
    void orca.plugin
      .request('fleet.avatar', { botId: bot.id })
      .then((payload) => {
        this.avatarCache.set(bot.id, { requestedKey, payload })
        this.updateAvatarElementInPlace(bot.id, payload)
      })
      .catch(() => {})
      .finally(() => {
        this.avatarInFlight.delete(bot.id)
      })
  }

  private applyAvatarToSlot(
    slot: HTMLElement,
    payload: AvatarPayload,
    preferredColor?: string | null
  ): void {
    slot.replaceChildren()
    if (payload.dataUrl && payload.dataUrl.startsWith('data:image/')) {
      slot.style.background =
        payload.kind === 'mascot'
          ? pickColor(payload.botId, preferredColor ?? payload.bgColor)
          : 'transparent'
      const img = document.createElement('img')
      img.src = payload.dataUrl
      img.alt = ''
      img.draggable = false
      img.className =
        payload.kind === 'mascot' ? 'bf-avatar-img bf-avatar-img--mascot' : 'bf-avatar-img'
      slot.appendChild(img)
    } else {
      slot.style.background = pickColor(payload.botId, preferredColor ?? payload.bgColor)
      slot.textContent = payload.initials
    }
  }

  private updateAvatarElementInPlace(botId: string, payload: AvatarPayload): void {
    const bot = this.snapshot?.bots.find((b) => b.id === botId)
    const nodes = this.root.querySelectorAll<HTMLElement>(
      `[data-avatar-bot="${escapeCssAttrValue(botId)}"]`
    )
    for (const node of Array.from(nodes)) {
      this.applyAvatarToSlot(node, payload, bot?.avatarColor)
    }
  }

  private openBotDetail(
    bot: FleetBotNode,
    originEl: HTMLElement | null,
    options?: { initialTab?: 'tasks' | 'chats'; focusFirstNeedsYouCta?: boolean }
  ): void {
    const hadOverlay = this.popover !== null || this.searchOpen
    this.popover = null
    this.searchOpen = false
    if (hadOverlay) {
      this.render()
    }
    this.cardDetail.open(bot, originEl, options)
  }

  private populateAvatarSlot(slot: HTMLElement, bot: FleetBotNode): void {
    const cached = this.avatarCache.get(bot.id)
    if (!bot.avatarKey) {
      if (cached) this.avatarCache.delete(bot.id)
      slot.style.background = pickColor(bot.id, bot.avatarColor)
      slot.textContent = computeInitials(bot.name)
    } else if (cached && cached.requestedKey === bot.avatarKey) {
      this.applyAvatarToSlot(slot, cached.payload, bot.avatarColor)
    } else {
      slot.style.background = pickColor(bot.id, bot.avatarColor)
      slot.textContent = computeInitials(bot.name)
      this.requestAvatarLazy(bot)
    }
  }

  private async focusBot(bot: FleetBotNode): Promise<FocusResult> {
    if (bot.state === 'just_finished') {
      const nextOptimisticState = bot.plannedCount > 0 ? 'planned' : 'idle'
      bot.state = nextOptimisticState
      bot.justFinishedAt = null
      bot.unread = false
      this.render()
    }
    try {
      const res = await orca.plugin.request('fleet.focusBot', { botId: bot.id })
      if (!res.ok) {
        const { msg } = this.getMsg()
        this.showUndoToast(msg.toastFocusFailed)
      }
      return res
    } catch {
      const { msg } = this.getMsg()
      this.showUndoToast(msg.toastFocusFailed)
      return { ok: false, method: 'none', error: 'Focus request failed' }
    }
  }

  private async focusBotChat(
    botId: string,
    chatId: string,
    options?: { focus?: boolean }
  ): Promise<FocusResult> {
    try {
      const res = await orca.plugin.request('fleet.focusBotChat', {
        botId,
        chatId,
        ...(options?.focus === undefined ? {} : { focus: options.focus })
      })
      if (!res.ok) {
        if (options?.focus !== false) {
          const { msg } = this.getMsg()
          this.showUndoToast(msg.toastFocusFailed)
        }
      } else if (res.fallbackToHome) {
        const { msg } = this.getMsg()
        this.showUndoToast(msg.toastFocusChatFallbackHome)
      }
      return res
    } catch {
      if (options?.focus !== false) {
        const { msg } = this.getMsg()
        this.showUndoToast(msg.toastFocusFailed)
      }
      return { ok: false, method: 'none', error: 'Focus request failed' }
    }
  }

  private async focusWorker(botId: string, workerId: string): Promise<FocusResult> {
    try {
      const res = await orca.plugin.request('fleet.focusWorker', { botId, workerId })
      if (!res.ok) {
        const { msg } = this.getMsg()
        this.showUndoToast(msg.toastFocusFailed)
      }
      return res
    } catch {
      const { msg } = this.getMsg()
      this.showUndoToast(msg.toastFocusFailed)
      return { ok: false, method: 'none', error: 'Focus request failed' }
    }
  }

  private async focusNeedsYou(
    botId: string,
    itemUid?: string,
    chatId?: string | null
  ): Promise<FocusResult> {
    try {
      const res = await orca.plugin.request('fleet.focusNeedsYou', { botId, itemUid, chatId })
      if (!res.ok) {
        const { msg } = this.getMsg()
        this.showUndoToast(msg.toastFocusFailed)
      }
      return res
    } catch {
      const { msg } = this.getMsg()
      this.showUndoToast(msg.toastFocusFailed)
      return { ok: false, method: 'none', error: 'Focus request failed' }
    }
  }

  private async focusPeerCollab(
    helperBotId: string,
    targetChatId?: string | null,
    topicShort?: string | null
  ): Promise<FocusResult> {
    try {
      const res = await orca.plugin.request('fleet.focusPeerCollab', {
        helperBotId,
        targetChatId,
        topicShort
      })
      if (!res.ok) {
        const { msg } = this.getMsg()
        this.showUndoToast(msg.toastFocusFailed)
      }
      return res
    } catch {
      const { msg } = this.getMsg()
      this.showUndoToast(msg.toastFocusFailed)
      return { ok: false, method: 'none', error: 'Focus request failed' }
    }
  }

  private openExternalPr(url: string): void {
    if (!isSafeExternalUrl(url)) return
    void orca.shell?.openExternal(url).catch(() => {})
  }

  private getSettledCompletions(snap: FleetSnapshot): FleetRecentCompletion[] {
    return filterSettledCompletions(snap.recentCompletions ?? [], snap.bots)
  }

  private getUnreadCompletionsForBot(
    snap: FleetSnapshot,
    botId: string
  ): FleetRecentCompletion[] {
    const items = (snap.recentCompletions ?? []).filter(
      (c) => c.botId === botId && c.readAt === null
    )
    items.sort((a, b) => b.completedAt - a.completedAt)
    return items
  }

  private getLatestUnreadCompletionForBot(
    snap: FleetSnapshot,
    botId: string
  ): FleetRecentCompletion | null {
    return this.getUnreadCompletionsForBot(snap, botId)[0] ?? null
  }

  private async markCompletionRead(target: { id?: string; botId?: string }): Promise<void> {
    if (this.snapshot?.recentCompletions) {
      const nowMs = Date.now()
      this.snapshot = {
        ...this.snapshot,
        recentCompletions: this.snapshot.recentCompletions.map((c) => {
          if (c.readAt !== null) return c
          const matchId = target.id ? c.id === target.id : true
          const matchBot = target.botId ? c.botId === target.botId : true
          return matchId && matchBot ? { ...c, readAt: nowMs } : c
        })
      }
      this.render()
    }
    try {
      await orca.plugin.request('fleet.markCompletionRead', target)
    } catch {
      // worker patch will reconcile
    }
  }

  private async markAllCompletionsRead(): Promise<void> {
    if (this.snapshot?.recentCompletions) {
      const nowMs = Date.now()
      this.snapshot = {
        ...this.snapshot,
        recentCompletions: this.snapshot.recentCompletions.map((c) =>
          c.readAt === null ? { ...c, readAt: nowMs } : c
        )
      }
      this.render()
    }
    try {
      await orca.plugin.request('fleet.markAllCompletionsRead', undefined)
    } catch {
      // worker patch will reconcile
    }
  }

  private async dismissCompletion(id: string): Promise<void> {
    if (this.snapshot?.recentCompletions) {
      const next = this.snapshot.recentCompletions.filter((c) => c.id !== id)
      this.snapshot = { ...this.snapshot, recentCompletions: next }
      const remainingSettled = this.getSettledCompletions(this.snapshot)
      if (this.popover?.kind === 'receipt-tray' && remainingSettled.length === 0) {
        this.popover = null
      }
      this.render()
    }
    try {
      await orca.plugin.request('fleet.dismissCompletion', { id })
    } catch {
      // worker patch will reconcile
    }
  }

  private async clearCompletions(): Promise<void> {
    const prevItems = this.snapshot?.recentCompletions
      ? [...this.snapshot.recentCompletions]
      : []
    const settledCount = this.snapshot
      ? this.getSettledCompletions(this.snapshot).length
      : prevItems.length
    if (this.snapshot) {
      this.snapshot = { ...this.snapshot, recentCompletions: [] }
    }
    this.expandedReceiptBotIds.clear()
    if (this.popover?.kind === 'receipt-tray') {
      this.popover = null
    }
    this.render()
    try {
      const res = await orca.plugin.request('fleet.clearCompletions', undefined)
      if (res.ok && res.previousStore && settledCount > 0) {
        const { msg } = this.getMsg()
        this.showUndoToast(msg.toastClearedCompletions(settledCount), undefined, {
          previousCompletionsStore: res.previousStore,
          previousCompletions: prevItems
        })
      }
    } catch {
      // worker patch will reconcile
    }
  }

  private async focusCompletion(id: string): Promise<FocusResult> {
    if (this.popover?.kind === 'receipt-tray') {
      this.popover = null
    }
    // Single-item read precision: mark ONLY the clicked completion `id` read!
    if (this.snapshot?.recentCompletions) {
      const nowMs = Date.now()
      this.snapshot = {
        ...this.snapshot,
        recentCompletions: this.snapshot.recentCompletions.map((c) =>
          c.readAt === null && c.id === id ? { ...c, readAt: nowMs } : c
        )
      }
      this.render()
    }
    try {
      const res = await orca.plugin.request('fleet.focusCompletion', { id })
      if (!res.ok) {
        const { msg } = this.getMsg()
        this.showUndoToast(msg.toastFocusFailed)
      }
      return res
    } catch {
      const { msg } = this.getMsg()
      this.showUndoToast(msg.toastFocusFailed)
      return { ok: false, method: 'none', error: 'Focus completion failed' }
    }
  }

  private async moveBot(botId: string, targetGroupId: string): Promise<void> {
    this.popover = null
    const { locale, msg } = this.getMsg()
    try {
      const res = await orca.plugin.request('fleet.moveBot', {
        botId,
        targetGroupId,
        lock: true
      })
      if (res.ok) {
        this.snapshot = res.snapshot
        const grp = res.snapshot.groups.find((g) => g.id === targetGroupId)
        const name = grp ? getLocalizedGroupName(grp, locale) : targetGroupId
        this.showUndoToast(msg.toastMovedAndLocked(name), res.undoToken)
      }
    } catch {
      // ignore
    }
  }

  private async unlockBot(botId: string): Promise<void> {
    this.popover = null
    const { msg } = this.getMsg()
    try {
      const res = await orca.plugin.request('fleet.unlockBot', { botId })
      if (res.ok) {
        this.snapshot = res.snapshot
        this.showUndoToast(msg.toastUnlocked, res.undoToken)
      }
    } catch {
      // ignore
    }
  }

  private async createGroup(name: string, moveBotId?: string): Promise<void> {
    const clean = name.trim()
    if (!clean) return
    this.popover = null
    const { msg } = this.getMsg()
    try {
      const res = await orca.plugin.request('fleet.createGroup', { name: clean, moveBotId })
      if (res.ok) {
        this.snapshot = res.snapshot
        this.showUndoToast(
          moveBotId ? msg.toastCreatedAndMoved(clean) : msg.toastCreatedGroup(clean),
          res.undoToken
        )
      }
    } catch {
      // ignore
    }
  }

  private async renameCurrentGroup(groupId: string, name: string): Promise<void> {
    const clean = name.trim()
    if (!clean) return
    this.popover = null
    const { msg } = this.getMsg()
    try {
      const res = await orca.plugin.request('fleet.renameGroup', { groupId, name: clean })
      if (res.ok) {
        this.snapshot = res.snapshot
        this.showUndoToast(msg.toastRenamedGroup(clean), res.undoToken)
      }
    } catch {
      // ignore
    }
  }

  private async deleteCurrentGroup(groupId: string): Promise<void> {
    this.popover = null
    const { locale, msg } = this.getMsg()
    const targetGrp = this.snapshot?.groups.find((g) => g.id === groupId)
    const targetName = targetGrp ? getLocalizedGroupName(targetGrp, locale) : groupId
    try {
      const res = await orca.plugin.request('fleet.deleteGroup', { groupId })
      if (res.ok) {
        this.snapshot = res.snapshot
        if (this.selectedGroupFilter === groupId) {
          this.selectedGroupFilter = null
        }
        this.showUndoToast(msg.toastDeletedGroup(targetName), res.undoToken)
      }
    } catch {
      // ignore
    }
  }

  render(): void {
    this.syncFestiveSeason(false)
    this.clearPeerSpotlight()
    if (!this.deckHost.hidden) {
      const existingBody = this.deckHost.querySelector<HTMLElement>('.bf-deck-body')
      if (existingBody) {
        this.lastDeckScrollTop = existingBody.scrollTop
      }
    }

    const { locale, msg } = this.getMsg()
    this.lastRenderedLocale = locale
    this.clearFadeTimers()
    const cols = computeTaskDeckColumns(this.width)
    this.root.classList.toggle('is-organize', this.organizeMode)
    this.root.classList.toggle('is-wide', cols === 2)
    this.root.classList.toggle('is-ultrawide', this.width >= 720)
    this.root.classList.toggle('is-narrow-360', this.width < 360)
    this.root.setAttribute('aria-label', msg.appAriaLabel)

    if (this.loading) {
      if (this.showSkeleton) {
        this.renderSkeleton()
      }
      return
    }

    if (!this.snapshot) {
      const errBox = el('div', 'bf-error-state')
      errBox.setAttribute('role', 'alert')
      errBox.appendChild(el('div', '', msg.errorLoadFailed))
      const retryBtn = el('button', 'bf-btn is-active', msg.errorReconnect)
      retryBtn.type = 'button'
      retryBtn.addEventListener('click', () => {
        this.loading = true
        this.render()
        void this.connectAndLoad()
      })
      errBox.appendChild(retryBtn)
      this.topbarHost.replaceChildren()
      this.overlayHost.replaceChildren()
      this.stageHost.hidden = true
      this.officeStage.setHidden(true)
      this.gantryStage.setHidden(true)
      this.kanbanStage.setHidden(true)
      this.stateStage.setHidden(true)
      this.deckHost.hidden = false
      this.deckHost.replaceChildren(errBox)
      return
    }

    const snap = this.snapshot
    this.syncStickyWorkerSeq(snap.bots)
    this.latestSquadGraph = buildSquadGraph(snap.bots, Date.now())

    const settledCompletions = this.getSettledCompletions(snap)
    if (this.popover?.kind === 'receipt-tray' && settledCompletions.length === 0) {
      this.popover = null
    }

    const showOfficeStage = this.viewMode === 'office' && !this.organizeMode
    const showGantryStage = this.viewMode === 'gantry' && !this.organizeMode
    const showKanbanStage = this.viewMode === 'kanban' && !this.organizeMode
    const showStateStage = this.viewMode === 'state' && !this.organizeMode
    this.root.classList.toggle('is-office-view', showOfficeStage)
    this.root.classList.toggle('is-gantry-view', showGantryStage)
    this.root.classList.toggle('is-kanban-view', showKanbanStage)
    this.root.classList.toggle('is-state-view', showStateStage)

    const hasBottomDock =
      !this.organizeMode &&
      !showKanbanStage &&
      !showStateStage &&
      shouldShowBottomCompletionsDock(settledCompletions)
    this.root.classList.toggle('has-receipt-dock', hasBottomDock)
    const shouldAnimateDockEntry = hasBottomDock && !this.receiptDockWasVisible
    this.receiptDockWasVisible = hasBottomDock

    this.topbarHost.replaceChildren(this.buildTopbar(snap, settledCompletions, msg))

    if (showOfficeStage) {
      this.gantryStage.setHidden(true)
      this.kanbanStage.setHidden(true)
      this.stateStage.setHidden(true)
      this.deckHost.hidden = true
      this.stageHost.hidden = false
      this.officeStage.setHidden(
        typeof document !== 'undefined' && document.visibilityState === 'hidden'
      )
      const officeBots = this.filterNeedsYouOnly
        ? snap.bots.filter((b) => b.state === 'needs_you' || b.state === 'running_needs_you')
        : this.filterErrorOnly
          ? snap.bots.filter((b) => b.state === 'error')
          : snap.bots
      this.officeStage.update({
        groups: snap.groups,
        bots: officeBots,
        width: this.width,
        locale,
        msg,
        organizeMode: this.organizeMode
      })
    } else if (showGantryStage) {
      this.officeStage.setHidden(true)
      this.kanbanStage.setHidden(true)
      this.stateStage.setHidden(true)
      this.deckHost.hidden = true
      this.stageHost.hidden = false
      this.gantryStage.setHidden(
        typeof document !== 'undefined' && document.visibilityState === 'hidden'
      )
      const gantryBots = this.filterNeedsYouOnly
        ? snap.bots.filter((b) => b.state === 'needs_you' || b.state === 'running_needs_you')
        : this.filterErrorOnly
          ? snap.bots.filter((b) => b.state === 'error')
          : snap.bots
      this.gantryStage.update({
        groups: snap.groups,
        bots: gantryBots,
        width: this.width,
        locale,
        msg,
        organizeMode: this.organizeMode
      })
    } else if (showKanbanStage) {
      this.officeStage.setHidden(true)
      this.gantryStage.setHidden(true)
      this.stateStage.setHidden(true)
      this.deckHost.hidden = true
      this.stageHost.hidden = false
      this.kanbanStage.setHidden(
        typeof document !== 'undefined' && document.visibilityState === 'hidden'
      )
      const kanbanBots = this.filterNeedsYouOnly
        ? snap.bots.filter((b) => b.state === 'needs_you' || b.state === 'running_needs_you')
        : this.filterErrorOnly
          ? snap.bots.filter((b) => b.state === 'error')
          : snap.bots
      this.kanbanStage.update({
        groups: snap.groups,
        bots: kanbanBots,
        recentCompletions: settledCompletions,
        seq: snap.seq,
        width: this.width,
        locale,
        msg,
        organizeMode: this.organizeMode
      })
    } else if (showStateStage) {
      this.officeStage.setHidden(true)
      this.gantryStage.setHidden(true)
      this.kanbanStage.setHidden(true)
      this.deckHost.hidden = true
      this.stageHost.hidden = false
      this.stateStage.setHidden(
        typeof document !== 'undefined' && document.visibilityState === 'hidden'
      )
      const stateBots = this.filterNeedsYouOnly
        ? snap.bots.filter((b) => b.state === 'needs_you' || b.state === 'running_needs_you')
        : this.filterErrorOnly
          ? snap.bots.filter((b) => b.state === 'error')
          : snap.bots
      this.stateStage.update({
        bots: stateBots,
        seq: snap.seq,
        width: this.width,
        locale,
        msg,
        organizeMode: this.organizeMode
      })
    } else {
      this.stageHost.hidden = true
      this.officeStage.setHidden(true)
      this.gantryStage.setHidden(true)
      this.kanbanStage.setHidden(true)
      this.stateStage.setHidden(true)
      this.deckHost.hidden = false

      const deckFrag = document.createDocumentFragment()
      if (shouldShowGroupFilterBar(snap.groups, snap.bots, this.organizeMode)) {
        deckFrag.appendChild(this.buildGroupFilterBar(snap, locale, msg))
      }
      deckFrag.appendChild(this.buildDeckBody(snap, cols, locale, msg))
      this.deckHost.replaceChildren(deckFrag)

      const nextBody = this.deckHost.querySelector<HTMLElement>('.bf-deck-body')
      if (nextBody && this.lastDeckScrollTop > 0) {
        nextBody.scrollTop = this.lastDeckScrollTop
      }
    }

    const overlayFrag = document.createDocumentFragment()
    if (hasBottomDock) {
      overlayFrag.appendChild(
        this.buildReceiptZone(snap, settledCompletions, shouldAnimateDockEntry, msg)
      )
    }

    if (this.searchOpen) {
      overlayFrag.appendChild(this.buildSearchOverlay(snap, locale, msg))
    }

    if (this.popover) {
      const popEl = this.buildPopover(snap, settledCompletions, locale, msg)
      if (popEl) overlayFrag.appendChild(popEl)
    }

    if (this.organizeMode && this.aiGroupOpen) {
      overlayFrag.appendChild(this.buildAiGroupSheet(snap, locale, msg))
    }

    if (this.undoState) {
      overlayFrag.appendChild(this.buildUndoToast(this.undoState, msg))
    }

    this.overlayHost.replaceChildren(overlayFrag)

    this.cardDetail.syncGhostSlot()
    this.scheduleJustFinishedFadeOuts(snap.bots)

    if (this.organizeMode && this.aiGroupOpen && this.aiGroupNeedsFocus) {
      this.aiGroupNeedsFocus = false
      const sheet = this.overlayHost.querySelector<HTMLElement>('.bf-ai-group-sheet')
      const firstFocus = sheet?.querySelector<HTMLElement>(
        '[data-ai-group-copy="1"], [data-ai-group-paste="1"]'
      )
      firstFocus?.focus()
    } else if (this.searchOpen) {
      const input = this.overlayHost.querySelector<HTMLInputElement>('.bf-search-input')
      input?.focus()
    } else if (this.popover?.inlineInputOpen) {
      this.popoverNeedsFocus = false
      const input = this.overlayHost.querySelector<HTMLInputElement>('.bf-inline-input')
      input?.focus()
    } else if (this.popover && this.popoverNeedsFocus) {
      this.popoverNeedsFocus = false
      const firstItem = this.overlayHost.querySelector<HTMLElement>(
        '.bf-popover .bf-menu-item:not([disabled]), .bf-popover .bf-theme-item:not([disabled]), .bf-popover .bf-view-mode-item:not([disabled])'
      )
      const popBox = this.overlayHost.querySelector<HTMLElement>('.bf-popover')
      ;(firstItem ?? popBox)?.focus()
    }
  }

  private renderSkeleton(): void {
    const skel = el('div', 'bf-skeleton')
    skel.setAttribute('aria-busy', 'true')
    skel.appendChild(el('div', 'bf-skel-bar'))
    const list = el('div', 'bf-skel-stack')
    for (let i = 0; i < 3; i += 1) list.appendChild(el('div', 'bf-skel-card'))
    skel.appendChild(list)
    this.topbarHost.replaceChildren()
    this.overlayHost.replaceChildren()
    this.stageHost.hidden = true
    this.officeStage.setHidden(true)
    this.gantryStage.setHidden(true)
    this.kanbanStage.setHidden(true)
    this.stateStage.setHidden(true)
    this.deckHost.hidden = false
    this.deckHost.replaceChildren(skel)
  }

  private buildTopbar(
    snap: FleetSnapshot,
    settledCompletions: readonly FleetRecentCompletion[],
    msg: UiMessages
  ): HTMLElement {
    const bar = el('header', 'bf-topbar')
    const left = el('div', 'bf-topbar-left')
    const right = el('div', 'bf-topbar-right')

    const nyBotsCount = snap.summary.needsYouBots
    const nyCount = Math.max(nyBotsCount, snap.summary.needsYouItems)
    const errorCount =
      typeof snap.summary.errorBots === 'number'
        ? snap.summary.errorBots
        : snap.bots.filter((b) => b.state === 'error').length
    const runCount = snap.summary.runningBots
    const activeCount = snap.bots.filter((b) => isBotActiveState(b.state)).length

    if (this.organizeMode) {
      const modeLead = el('span', 'bf-topbar-mode-title')
      modeLead.appendChild(createOrganizeGridSvg('bf-topbar-svg'))
      modeLead.appendChild(el('span', '', msg.moreMenuOrganizeGroups))
      left.appendChild(modeLead)

      const aiBtn = el(
        'button',
        `bf-btn bf-btn-ai-group${this.aiGroupOpen ? ' is-active' : ''}`
      )
      aiBtn.type = 'button'
      aiBtn.dataset.aiGroupOpen = '1'
      aiBtn.title = msg.aiGroupTriggerTooltip
      aiBtn.setAttribute('aria-label', msg.aiGroupTriggerTooltip)
      aiBtn.setAttribute('aria-expanded', String(this.aiGroupOpen))
      aiBtn.appendChild(createSparkleSvg('bf-topbar-svg'))
      aiBtn.appendChild(el('span', '', msg.aiGroupBtnShort))
      aiBtn.addEventListener('click', (e) => {
        e.stopPropagation()
        this.popover = null
        if (this.aiGroupOpen) {
          this.resetAiGroupState()
        } else {
          this.captureOverlayFocus(aiBtn, '[data-ai-group-open="1"]')
          this.aiGroupOpen = true
          this.aiGroupNeedsFocus = true
          this.aiGroupDraftText = ''
          this.aiGroupRespectLocked = true
          this.aiGroupPromptExpanded = false
          this.aiGroupCopyStatus = 'idle'
          this.aiGroupSubmitting = false
        }
        this.render()
      })
      right.appendChild(aiBtn)

      const doneBtn = el('button', 'bf-btn is-active bf-btn-done')
      doneBtn.type = 'button'
      doneBtn.title = msg.done
      doneBtn.setAttribute('aria-label', msg.done)
      doneBtn.appendChild(createCheckSvg('bf-topbar-svg', false))
      doneBtn.appendChild(el('span', '', msg.done))
      doneBtn.addEventListener('click', () => {
        this.organizeMode = false
        this.popover = null
        this.resetAiGroupState()
        this.render()
      })
      right.appendChild(doneBtn)
      bar.appendChild(left)
      bar.appendChild(right)
      return bar
    }

    if (activeCount === 0 && !this.filterNeedsYouOnly && !this.filterErrorOnly) {
      const standbyLabel = msg.topbarAllStandby(snap.bots.length)
      const calm = el('span', 'bf-topbar-calm bf-tabular-nums')
      calm.title = standbyLabel
      calm.setAttribute('aria-label', standbyLabel)
      calm.appendChild(createStandbyIconSvg('bf-topbar-svg bf-topbar-svg--muted'))
      calm.appendChild(el('span', '', String(snap.bots.length)))
      if (this.festiveActive) {
        calm.appendChild(createFestiveFlakeSvg('bf-festive-flake bf-festive-flake--topbar'))
      }
      left.appendChild(calm)
    } else {
      // Icon-first Needs-you filter chip: [BellSvg N]
      if (nyCount > 0 || this.filterNeedsYouOnly) {
        const nyBtn = el(
          'button',
          `bf-filter-chip bf-filter-chip--ny${this.filterNeedsYouOnly ? ' is-active' : ''}${nyCount > 0 ? ' has-count' : ''}`
        )
        nyBtn.type = 'button'
        nyBtn.dataset.filterNy = '1'
        nyBtn.setAttribute('aria-pressed', String(this.filterNeedsYouOnly))
        const nyAria = msg.filterNeedsYouChipLabel(nyCount)
        nyBtn.title = this.filterNeedsYouOnly ? msg.hubTooltipShowAll : `${nyAria} — ${msg.hubTooltipFilterNy}`
        nyBtn.setAttribute('aria-label', nyAria)
        nyBtn.appendChild(createBellSvg('bf-topbar-svg bf-topbar-svg--ny', false))
        nyBtn.appendChild(
          el('span', 'bf-filter-chip-text bf-tabular-nums', String(nyCount))
        )
        nyBtn.addEventListener('click', () => {
          this.filterNeedsYouOnly = !this.filterNeedsYouOnly
          if (this.filterNeedsYouOnly) this.filterErrorOnly = false
          this.announce(
            this.filterNeedsYouOnly
              ? msg.liveFilterNeedsYouOn(nyCount)
              : msg.liveFilterNeedsYouOff(snap.bots.length)
          )
          this.render()
        })
        left.appendChild(nyBtn)
      }

      // Icon-first Error filter chip: [AlertTriangleSvg N]
      if (errorCount > 0 || this.filterErrorOnly) {
        const errBtn = el(
          'button',
          `bf-filter-chip bf-filter-chip--error${this.filterErrorOnly ? ' is-active' : ''}${errorCount > 0 ? ' has-count' : ''}`
        )
        errBtn.type = 'button'
        errBtn.dataset.filterError = '1'
        errBtn.setAttribute('aria-pressed', String(this.filterErrorOnly))
        const errAria = msg.filterErrorChipLabel(errorCount)
        errBtn.title = this.filterErrorOnly ? msg.hubTooltipShowAll : errAria
        errBtn.setAttribute('aria-label', errAria)
        errBtn.appendChild(createAlertTriangleSvg('bf-topbar-svg bf-topbar-svg--error'))
        errBtn.appendChild(
          el('span', 'bf-filter-chip-text bf-tabular-nums', String(errorCount))
        )
        errBtn.addEventListener('click', () => {
          this.filterErrorOnly = !this.filterErrorOnly
          if (this.filterErrorOnly) this.filterNeedsYouOnly = false
          this.announce(
            this.filterErrorOnly
              ? msg.liveFilterErrorOn(errorCount)
              : msg.liveFilterNeedsYouOff(snap.bots.length)
          )
          this.render()
        })
        left.appendChild(errBtn)
      }

      // Icon-first Running metric: [GearSvg N]
      if (runCount > 0) {
        const runPill = el('span', 'bf-summary-pill bf-summary-pill--icon')
        runPill.title = msg.topbarRunningSummary(runCount)
        runPill.setAttribute('aria-label', msg.summaryAriaLabel(nyCount, runCount))
        const runSpan = el('span', 'bf-summary-run bf-tabular-nums')
        runSpan.appendChild(createGearSvg('bf-topbar-svg bf-topbar-svg--blue'))
        runSpan.appendChild(el('span', '', String(runCount)))
        runPill.appendChild(runSpan)
        left.appendChild(runPill)
      } else if (nyCount === 0 && errorCount === 0) {
        const calm = el('span', 'bf-topbar-calm bf-tabular-nums')
        calm.title = `${activeCount} / ${snap.bots.length}`
        calm.setAttribute('aria-label', `${activeCount} / ${snap.bots.length}`)
        calm.appendChild(createGearSvg('bf-topbar-svg bf-topbar-svg--blue'))
        calm.appendChild(el('span', '', `${activeCount}/${snap.bots.length}`))
        left.appendChild(calm)
      }
    }

    // Right side: ONLY [ViewToggle], [Search], and [⋯] More menu (3 icon-only 28x28 buttons)
    const isViewPopoverOpen = this.popover?.kind === 'view-mode'
    const viewToggleBtn = el(
      'button',
      `bf-btn bf-btn-icon bf-view-toggle-btn${isViewPopoverOpen ? ' is-active' : ''}`
    )
    viewToggleBtn.type = 'button'
    viewToggleBtn.dataset.viewModeToggle = '1'
    viewToggleBtn.title = msg.viewModePickerTooltip
    viewToggleBtn.setAttribute('aria-label', msg.viewModePickerAriaLabel)
    viewToggleBtn.setAttribute('aria-haspopup', 'menu')
    viewToggleBtn.setAttribute('aria-expanded', String(isViewPopoverOpen))
    viewToggleBtn.appendChild(this.createViewModeIconSvg(this.viewMode, 'bf-view-toggle-svg'))
    const caretDot = el('span', 'bf-view-toggle-caret')
    caretDot.setAttribute('aria-hidden', 'true')
    viewToggleBtn.appendChild(caretDot)
    viewToggleBtn.addEventListener('click', (e) => {
      e.stopPropagation()
      if (this.popover?.kind === 'view-mode') {
        this.popover = null
        this.popoverNeedsFocus = false
        this.render()
        this.restoreOverlayFocus()
        return
      }
      this.captureOverlayFocus(viewToggleBtn, '[data-view-mode-toggle="1"]')
      this.setExclusivePopover({
        kind: 'view-mode',
        anchorX: Math.max(8, this.width - 216),
        anchorY: 42
      })
      this.render()
    })
    right.appendChild(viewToggleBtn)

    const searchBtn = el('button', `bf-btn bf-btn-icon${this.searchOpen ? ' is-active' : ''}`)
    searchBtn.type = 'button'
    searchBtn.title = msg.searchLabel
    searchBtn.setAttribute('aria-label', msg.searchLabel)
    searchBtn.setAttribute('data-search-toggle', '1')
    const iconSvg = svgEl('svg')
    iconSvg.setAttribute('width', '14')
    iconSvg.setAttribute('height', '14')
    iconSvg.setAttribute('viewBox', '0 0 24 24')
    iconSvg.setAttribute('fill', 'none')
    iconSvg.setAttribute('stroke', 'currentColor')
    iconSvg.setAttribute('stroke-width', '2')
    iconSvg.setAttribute('stroke-linecap', 'round')
    iconSvg.setAttribute('stroke-linejoin', 'round')
    const circle = svgEl('circle')
    circle.setAttribute('cx', '11')
    circle.setAttribute('cy', '11')
    circle.setAttribute('r', '7')
    const line = svgEl('line')
    line.setAttribute('x1', '20')
    line.setAttribute('y1', '20')
    line.setAttribute('x2', '16.2')
    line.setAttribute('y2', '16.2')
    iconSvg.appendChild(circle)
    iconSvg.appendChild(line)
    searchBtn.appendChild(iconSvg)
    searchBtn.addEventListener('click', () => {
      if (this.viewMode === 'kanban' && !this.organizeMode && this.width < 440) {
        const hadOverlay = this.popover !== null || this.searchOpen
        this.popover = null
        this.popoverNeedsFocus = false
        this.searchOpen = false
        if (hadOverlay) {
          this.render()
        }
        this.kanbanStage.toggleNarrowFilter()
        return
      }
      if (!this.searchOpen) this.captureOverlayFocus(searchBtn, '[data-search-toggle="1"]')
      this.searchOpen = !this.searchOpen
      this.searchQuery = ''
      this.lastAnnouncedSearchCount = null
      this.popover = null
      if (this.searchOpen && this.cardDetail.isOpen()) {
        this.cardDetail.close()
      }
      this.render()
      if (!this.searchOpen) this.restoreOverlayFocus()
    })
    right.appendChild(searchBtn)

    const isMoreOpen = this.popover?.kind === 'more-menu'
    const moreBtn = el('button', `bf-btn bf-btn-icon bf-more-btn${isMoreOpen ? ' is-active' : ''}`, '⋯')
    moreBtn.type = 'button'
    moreBtn.dataset.moreMenu = '1'
    moreBtn.title = msg.moreMenuAriaLabel
    moreBtn.setAttribute('aria-label', msg.moreMenuAriaLabel)
    moreBtn.setAttribute('aria-haspopup', 'menu')
    moreBtn.setAttribute('aria-expanded', String(isMoreOpen))
    if (settledCompletions.length > 0 && !shouldShowBottomCompletionsDock(settledCompletions)) {
      moreBtn.dataset.hasReadCompletions = '1'
    }
    moreBtn.addEventListener('click', (e) => {
      e.stopPropagation()
      if (this.popover?.kind === 'more-menu') {
        this.popover = null
        this.popoverNeedsFocus = false
        this.render()
        this.restoreOverlayFocus()
        return
      }
      this.captureOverlayFocus(moreBtn, '[data-more-menu="1"]')
      this.setExclusivePopover({
        kind: 'more-menu',
        anchorX: Math.max(8, this.width - 216),
        anchorY: 42
      })
      this.render()
    })
    right.appendChild(moreBtn)

    bar.appendChild(left)
    bar.appendChild(right)
    return bar
  }

  private buildGroupFilterBar(
    snap: FleetSnapshot,
    locale: LocaleCode,
    msg: UiMessages
  ): HTMLElement {
    const bar = el('nav', 'bf-group-filter-bar')
    bar.setAttribute('aria-label', msg.groupActionsLabel)

    const countByGroup = new Map<string, number>()
    for (const b of snap.bots) {
      countByGroup.set(b.groupId, (countByGroup.get(b.groupId) ?? 0) + 1)
    }

    const allBtn = el(
      'button',
      `bf-group-pill bf-tabular-nums${this.selectedGroupFilter === null ? ' is-active' : ''}`,
      `${msg.standbyShelfFilterAll} ${snap.bots.length}`
    )
    allBtn.type = 'button'
    allBtn.setAttribute('aria-pressed', String(this.selectedGroupFilter === null))
    allBtn.addEventListener('click', () => {
      this.selectedGroupFilter = null
      this.render()
    })
    bar.appendChild(allBtn)

    for (const grp of snap.groups) {
      const cnt = countByGroup.get(grp.id) ?? 0
      if (cnt === 0 && !this.organizeMode) continue
      const label = getLocalizedGroupName(grp, locale)
      const isSelected = this.selectedGroupFilter === grp.id
      const pill = el(
        'button',
        `bf-group-pill bf-tabular-nums${isSelected ? ' is-active' : ''}`,
        `${label} ${cnt}`
      )
      pill.type = 'button'
      pill.setAttribute('aria-pressed', String(isSelected))
      pill.addEventListener('click', (e) => {
        if (this.organizeMode && !grp.isSystemDefault) {
          e.stopPropagation()
          const r = pill.getBoundingClientRect()
          const shell = this.root.getBoundingClientRect()
          this.captureOverlayFocus(pill)
          this.setExclusivePopover({
            kind: 'group-menu',
            anchorX: Math.max(8, r.left - shell.left),
            anchorY: Math.max(40, r.bottom - shell.top + 4),
            groupId: grp.id
          })
          this.render()
          return
        }
        this.selectedGroupFilter = isSelected ? null : grp.id
        this.render()
      })
      bar.appendChild(pill)
    }

    if (this.organizeMode) {
      const addBtn = el('button', 'bf-group-pill bf-group-pill--new', msg.newGroupShort)
      addBtn.type = 'button'
      addBtn.title = msg.newGroupTitle
      addBtn.addEventListener('click', (e) => {
        e.stopPropagation()
        this.captureOverlayFocus(addBtn)
        this.setExclusivePopover({
          kind: 'new-group',
          anchorX: Math.max(8, this.width - 220),
          anchorY: 76,
          inlineInputOpen: true,
          inlineMode: 'create'
        })
        this.render()
      })
      bar.appendChild(addBtn)
    }

    return bar
  }

  private buildDeckBody(
    snap: FleetSnapshot,
    cols: 1 | 2,
    locale: LocaleCode,
    msg: UiMessages
  ): HTMLElement {
    const body = el('div', 'bf-deck-body')
    const statusFilter: 'all' | 'needs_you' | 'error' = this.filterNeedsYouOnly
      ? 'needs_you'
      : this.filterErrorOnly
        ? 'error'
        : 'all'

    const deck = buildDeckClusters(snap.bots, {
      selectedGroupFilter: this.selectedGroupFilter,
      statusFilter,
      nowMs: Date.now(),
      stickyState: this.stickyDeckLayout
    })

    if (statusFilter !== 'all') {
      if (deck.clusters.length === 0) {
        const empty = el('div', 'bf-filter-empty')
        empty.appendChild(
          el(
            'p',
            'bf-filter-empty-text',
            this.filterNeedsYouOnly ? msg.standbyNoNeedsYou : msg.standbyNoErrors
          )
        )
        const showAllBtn = el('button', 'bf-btn is-active bf-show-all-btn', msg.showAllFilterBtn)
        showAllBtn.type = 'button'
        showAllBtn.dataset.clearFilter = '1'
        showAllBtn.addEventListener('click', () => {
          this.filterNeedsYouOnly = false
          this.filterErrorOnly = false
          this.render()
        })
        empty.appendChild(showAllBtn)
        body.appendChild(empty)
        return body
      }

      const grid = this.buildActiveCardsContainer(deck.clusters, cols, snap, locale, msg)
      body.appendChild(grid)
      return body
    }

    const idleBots = [...deck.standbyBots].sort((a, b) => {
      const aUnread = this.getLatestUnreadCompletionForBot(snap, a.id) ? 0 : 1
      const bUnread = this.getLatestUnreadCompletionForBot(snap, b.id) ? 0 : 1
      if (aUnread !== bUnread) return aUnread - bUnread
      return b.lastActivityAt - a.lastActivityAt || a.name.localeCompare(b.name)
    })

    if (deck.clusters.length > 0) {
      body.appendChild(this.buildActiveCardsContainer(deck.clusters, cols, snap, locale, msg))
    }

    if (idleBots.length > 0) {
      body.appendChild(
        this.buildStandbySection(idleBots, snap, cols, deck.clusters.length === 0, msg)
      )
    } else if (deck.clusters.length === 0) {
      const empty = el('div', 'bf-filter-empty')
      empty.appendChild(el('p', 'bf-filter-empty-text', msg.standbyEmptyGroup))
      body.appendChild(empty)
    }

    return body
  }

  private buildActiveCardsContainer(
    clusters: readonly DeckClusterUnit[],
    cols: 1 | 2,
    snap: FleetSnapshot,
    locale: LocaleCode,
    msg: UiMessages
  ): HTMLElement {
    const grid = el('section', `bf-active-grid bf-active-grid--cols-${cols}`)
    grid.dataset.cols = String(cols)

    // Assign deterministic CVD slot index across branched clusters when >= 2 coexist on screen
    const branchedCount = clusters.filter((c) => c.branches.length > 0).length
    const cvdSlotByLeadId = new Map<string, number>()
    if (branchedCount >= 2) {
      let slot = 0
      for (const c of clusters) {
        if (c.branches.length > 0) {
          cvdSlotByLeadId.set(c.lead.id, slot % 3)
          slot += 1
        }
      }
    }

    const renderClusterNode = (cluster: DeckClusterUnit): HTMLElement =>
      this.buildCollabCluster(cluster, snap, locale, msg, cvdSlotByLeadId.get(cluster.lead.id))

    if (cols === 2 && clusters.length >= 2) {
      const [leftClusters, rightClusters] = distributeClustersIntoColumns(
        clusters,
        this.expandedClusterIds,
        this.stickyDeckLayout
      )
      const leftCol = el('div', 'bf-active-col')
      const rightCol = el('div', 'bf-active-col')
      for (const cluster of leftClusters) {
        leftCol.appendChild(renderClusterNode(cluster))
      }
      for (const cluster of rightClusters) {
        rightCol.appendChild(renderClusterNode(cluster))
      }
      grid.appendChild(leftCol)
      grid.appendChild(rightCol)
    } else {
      for (const cluster of clusters) {
        grid.appendChild(renderClusterNode(cluster))
      }
    }
    return grid
  }

  private buildCollabCluster(
    cluster: DeckClusterUnit,
    snap: FleetSnapshot,
    locale: LocaleCode,
    msg: UiMessages,
    cvdSlot?: number
  ): HTMLElement {
    const hasBranches = cluster.branches.length > 0
    if (!hasBranches) {
      return this.buildTaskCard(cluster.lead, snap, locale, msg)
    }

    const group = el('div', 'bf-collab-cluster')
    group.setAttribute('role', 'group')
    group.dataset.collabCluster = cluster.lead.id
    group.setAttribute('aria-label', cluster.lead.name)
    if (cvdSlot !== undefined) {
      group.dataset.cvdSlot = String(cvdSlot)
    }

    const originTone: CollabBranchTone = cluster.hasBlockedChild
      ? 'amber'
      : cluster.hasErrorChild
        ? 'error'
        : 'collab'

    group.appendChild(
      this.buildTaskCard(cluster.lead, snap, locale, msg, {
        isLead: true,
        attachedPeerIds: cluster.attachedPeerIds,
        originTone
      })
    )

    group.appendChild(
      this.buildBranchList(cluster.lead, cluster.branches, 1, snap, msg)
    )
    return group
  }

  private buildBranchList(
    parentBot: FleetBotNode,
    branches: readonly CollabBranch[],
    depth: 1 | 2,
    snap: FleetSnapshot,
    msg: UiMessages
  ): HTMLElement {
    const container = el(
      'div',
      `bf-collab-children bf-collab-children--depth-${depth}`
    )
    const isNarrow = this.width < 360
    const canFold = depth === 1 && branches.length >= FANOUT_COLLAPSE_THRESHOLD
    const isExpanded = this.expandedClusterIds.has(parentBot.id)
    const visibleBranches =
      canFold && !isExpanded ? branches.slice(0, FANOUT_DEFAULT_VISIBLE) : branches
    const hiddenBranches =
      canFold && !isExpanded ? branches.slice(FANOUT_DEFAULT_VISIBLE) : []

    for (const branch of visibleBranches) {
      const slot = el(
        'div',
        `bf-collab-branch bf-collab-branch--${branch.tone} bf-collab-branch--${branch.kind} bf-collab-branch--depth-${branch.depth}`
      )
      slot.appendChild(
        createCollabElbowSvg({
          kind: branch.kind,
          depth: branch.depth,
          narrow: isNarrow
        })
      )
      if (branch.kind === 'subcard') {
        slot.appendChild(this.buildCollabSubcard(branch, parentBot, snap, msg))
        if (branch.children.length > 0) {
          slot.appendChild(
            this.buildBranchList(branch.peerBot, branch.children, 2, snap, msg)
          )
        }
      } else {
        slot.appendChild(this.buildCollabPortPill(branch, parentBot, msg))
      }
      container.appendChild(slot)
    }

    if (hiddenBranches.length > 0) {
      container.appendChild(
        this.buildCollabFoldBranch(parentBot.id, hiddenBranches, false, isNarrow, msg)
      )
    } else if (canFold && isExpanded) {
      container.appendChild(
        this.buildCollabFoldBranch(parentBot.id, [], true, isNarrow, msg)
      )
    }

    return container
  }

  private buildCollabSubcard(
    branch: CollabBranchSubcard,
    leadBot: FleetBotNode,
    _snap: FleetSnapshot,
    msg: UiMessages
  ): HTMLElement {
    const helper = branch.peerBot
    const hasDepth2Children = branch.children.length > 0
    const activeWorkers = helper.workers
      .filter((w) => w.state !== 'done')
      .sort(
        (a, b) =>
          getWorkerSortPriority(a.state) - getWorkerSortPriority(b.state) ||
          this.getStickyWorkerSeq(helper.id, a.id) - this.getStickyWorkerSeq(helper.id, b.id) ||
          a.id.localeCompare(b.id)
      )
    const card = el(
      'article',
      `bf-collab-subcard bf-collab-subcard--${helper.state}${hasDepth2Children ? ' is-relay-lead' : ''}`
    )
    card.dataset.botCard = helper.id
    card.dataset.collabDepth = String(branch.depth)

    // Row 1: 34px concentric avatar + 12.5px/600 name + helper status badge + optional ⋯ + [❐]
    const header = el('div', 'bf-subcard-header')

    const cleanTopic = branch.edge.topicShort.trim()
    const collabDesc = msg.cardCollabInbound(leadBot.name, cleanTopic)

    const idBtn = el('button', 'bf-subcard-identity')
    idBtn.type = 'button'
    idBtn.dataset.botId = helper.id
    idBtn.setAttribute('aria-label', msg.botCardAriaLabel(helper.name))
    idBtn.title = cleanTopic ? collabDesc : msg.quickChatTooltip

    const avWrap = el('span', `bf-subcard-avatar bf-subcard-avatar--${helper.state}`)
    const avSlot = el('span', 'bf-subcard-avatar-slot')
    avSlot.dataset.avatarBot = helper.id
    this.populateAvatarSlot(avSlot, helper)
    avWrap.appendChild(avSlot)
    idBtn.appendChild(avWrap)

    const idText = el('span', 'bf-subcard-id-text')
    idText.appendChild(el('span', 'bf-subcard-name', helper.name))
    idText.appendChild(this.buildStatusBadge(helper, msg))
    idBtn.appendChild(idText)

    idBtn.addEventListener('click', (e) => {
      if (hasActiveTextSelection()) return
      if (this.organizeMode) {
        e.stopPropagation()
        const r = idBtn.getBoundingClientRect()
        const shell = this.root.getBoundingClientRect()
        this.captureOverlayFocus(idBtn)
        this.setExclusivePopover({
          kind: 'bot-menu',
          anchorX: Math.max(8, r.left - shell.left),
          anchorY: Math.max(40, r.bottom - shell.top + 4),
          botId: helper.id
        })
        this.render()
        return
      }
      void this.focusPeerCollab(helper.id, branch.edge.targetChatId, branch.edge.topicShort)
    })
    header.appendChild(idBtn)

    const actions = el('div', 'bf-subcard-actions')
    if (this.organizeMode) {
      const moveBtn = el('button', 'bf-tc-org-btn', '⋯')
      moveBtn.type = 'button'
      moveBtn.title = msg.botMenuTooltip
      moveBtn.setAttribute('aria-label', msg.botMenuLabel(helper.name))
      moveBtn.addEventListener('click', (e) => {
        e.stopPropagation()
        const r = moveBtn.getBoundingClientRect()
        const shell = this.root.getBoundingClientRect()
        this.captureOverlayFocus(moveBtn)
        this.setExclusivePopover({
          kind: 'bot-menu',
          anchorX: Math.max(8, r.right - shell.left - 190),
          anchorY: Math.max(40, r.bottom - shell.top + 4),
          botId: helper.id
        })
        this.render()
      })
      actions.appendChild(moveBtn)
    }

    const cachedChats = this.openChatsCountCache.get(helper.id) ?? helper.openChatsCount ?? null
    actions.appendChild(
      this.buildDrawerIconButton(helper, cachedChats, 'bf-tc-drawer-btn', msg)
    )
    header.appendChild(actions)
    card.appendChild(header)

    // Row 2: In-place amber Needs-You decision block (priority) + compact active worker rows (Plan A)
    // OR compact 1-line collab topic jump when helper has no active workers (0 prose labels!)
    if (helper.needsYouItems.length > 0) {
      const nyBody = el('div', 'bf-subcard-ny-body')
      const shownNy = helper.needsYouItems.slice(0, 2)
      for (const ny of shownNy) {
        nyBody.appendChild(this.buildDeckNeedsYouItem(helper, ny, msg, 'bf-subcard-ny-item'))
      }

      const extraNy = Math.max(helper.needsYouCount, helper.needsYouItems.length) - shownNy.length
      if (extraNy > 0) {
        const moreNyLabel = msg.cardMoreNeedsYou(extraNy)
        const moreNy = el('button', 'bf-tc-more-btn bf-tc-more-btn--ny bf-tabular-nums')
        moreNy.type = 'button'
        moreNy.dataset.openTasksDrawer = helper.id
        moreNy.title = moreNyLabel
        moreNy.setAttribute('aria-label', moreNyLabel)
        moreNy.appendChild(createBellSvg('bf-tc-more-svg', false))
        moreNy.appendChild(el('span', '', `+${extraNy}`))
        moreNy.addEventListener('click', (e) => {
          e.stopPropagation()
          this.openBotDetail(helper, moreNy, { initialTab: 'tasks', focusFirstNeedsYouCta: true })
        })
        nyBody.appendChild(moreNy)
      }
      card.appendChild(nyBody)
    }

    if (activeWorkers.length > 0) {
      const workersBody = el('div', 'bf-subcard-workers')
      const shownWorkers = activeWorkers.slice(0, 2)
      for (const wk of shownWorkers) {
        const wkWrap = el('div', `bf-subcard-worker-item bf-subcard-worker-item--${wk.state}`)
        const wkBtn = el('button', `bf-subcard-worker-btn bf-subcard-worker-btn--${wk.state}`)
        wkBtn.type = 'button'
        wkBtn.dataset.workerId = wk.id

        const iconSlot = el('span', 'bf-subcard-worker-icon')
        iconSlot.setAttribute('aria-hidden', 'true')
        if (wk.state === 'failed') {
          iconSlot.appendChild(createAlertTriangleSvg('bf-tc-svg bf-tc-svg--error'))
        } else if (wk.state === 'blocked') {
          iconSlot.appendChild(createBellSvg('bf-tc-svg bf-tc-svg--amber', false))
        } else if (wk.state === 'working') {
          iconSlot.appendChild(createGearSvg('bf-tc-svg bf-tc-svg--blue'))
        } else {
          iconSlot.appendChild(createHourglassSvg('bf-tc-svg bf-tc-svg--waiting', false))
        }
        wkBtn.appendChild(iconSlot)

        const taskTitle = (wk.taskTitle || wk.name).trim()
        const cleanBranch = wk.branch ? wk.branch.replace(/^refs\/heads\//, '') : ''
        const wsMeta = [wk.repo, cleanBranch || wk.name].filter(Boolean).join(' · ')
        const fullTitle = wsMeta ? `${taskTitle} (${wsMeta})` : taskTitle
        wkBtn.title = fullTitle
        wkBtn.setAttribute('aria-label', fullTitle)
        wkBtn.appendChild(el('span', 'bf-subcard-worker-title', taskTitle))

        const arrow = el('span', 'bf-subcard-worker-arrow', '↗')
        arrow.setAttribute('aria-hidden', 'true')
        wkBtn.appendChild(arrow)

        wkBtn.addEventListener('click', (e) => {
          e.stopPropagation()
          if (hasActiveTextSelection()) return
          void this.focusWorker(helper.id, wk.id)
        })
        wkWrap.appendChild(wkBtn)

        if (wk.prLink) {
          const prUrl = wk.prLink.url
          const prBtn = el('button', 'bf-pr-chip bf-tc-pr-chip', `${wk.prLink.label} ↗`)
          prBtn.type = 'button'
          prBtn.addEventListener('click', (e) => {
            e.stopPropagation()
            this.openExternalPr(prUrl)
          })
          wkWrap.appendChild(prBtn)
        }
        workersBody.appendChild(wkWrap)
      }

      const extraWorkers = activeWorkers.length - shownWorkers.length
      if (extraWorkers > 0) {
        const moreTasksLabel = msg.cardMoreTasks(extraWorkers)
        const moreTasks = el('button', 'bf-tc-more-btn bf-subcard-worker-more bf-tabular-nums')
        moreTasks.type = 'button'
        moreTasks.dataset.openTasksDrawer = helper.id
        moreTasks.title = moreTasksLabel
        moreTasks.setAttribute('aria-label', moreTasksLabel)
        moreTasks.appendChild(createGearSvg('bf-tc-more-svg'))
        moreTasks.appendChild(el('span', '', `+${extraWorkers}`))
        moreTasks.addEventListener('click', (e) => {
          e.stopPropagation()
          this.openBotDetail(helper, moreTasks, { initialTab: 'tasks' })
        })
        workersBody.appendChild(moreTasks)
      }
      card.appendChild(workersBody)
    } else if (helper.needsYouItems.length === 0) {
      const topicBtn = el('button', 'bf-subcard-topic-btn')
      topicBtn.type = 'button'
      topicBtn.dataset.collabJump = helper.id
      topicBtn.title = collabDesc
      topicBtn.setAttribute('aria-label', collabDesc)
      topicBtn.appendChild(
        el('span', 'bf-subcard-topic-text', cleanTopic || msg.detailChatsFallbackCollab)
      )
      const arrow = el('span', 'bf-subcard-topic-arrow', '↗')
      arrow.setAttribute('aria-hidden', 'true')
      topicBtn.appendChild(arrow)
      topicBtn.addEventListener('click', () => {
        if (hasActiveTextSelection()) return
        void this.focusPeerCollab(helper.id, branch.edge.targetChatId, branch.edge.topicShort)
      })
      card.appendChild(topicBtn)
    }

    if (hasDepth2Children) {
      const relayTone: CollabBranchTone = branch.children.some((c) => c.tone === 'amber')
        ? 'amber'
        : branch.children.some((c) => c.tone === 'error')
          ? 'error'
          : 'collab'
      const port = el(
        'span',
        `bf-collab-origin-port bf-collab-origin-port--depth-2 bf-collab-origin-port--${relayTone}`
      )
      port.setAttribute('aria-hidden', 'true')
      card.appendChild(port)
    }

    return card
  }

  private buildCollabPortPill(
    branch: CollabBranchPort,
    leadBot: FleetBotNode,
    msg: UiMessages
  ): HTMLElement {
    const helper = branch.peerBot
    const cleanTopic = branch.edge.topicShort.trim()
    const fullDesc = msg.cardCollabOutbound(helper.name, cleanTopic)

    const pill = el('button', `bf-collab-port-pill bf-collab-port-pill--${branch.tone}`)
    pill.type = 'button'
    pill.dataset.collabOwner = leadBot.id
    pill.dataset.collabPeer = helper.id
    pill.dataset.collabPeers = helper.id
    pill.dataset.collabDir = 'outbound'
    pill.title = fullDesc
    pill.setAttribute('aria-label', fullDesc)

    const avWrap = el('span', 'bf-port-av-wrap')
    avWrap.setAttribute('aria-hidden', 'true')
    const avSlot = el('span', 'bf-port-av')
    avSlot.dataset.avatarBot = helper.id
    this.populateAvatarSlot(avSlot, helper)
    avWrap.appendChild(avSlot)
    const dotTone = this.getPeerStateDotTone(helper.state)
    avWrap.appendChild(el('span', `bf-port-dot bf-port-dot--${dotTone}`))
    pill.appendChild(avWrap)

    const labelText = cleanTopic ? `${helper.name} · ${cleanTopic}` : helper.name
    pill.appendChild(el('span', 'bf-port-text', labelText))

    const arrow = el('span', 'bf-port-arrow', '↗')
    arrow.setAttribute('aria-hidden', 'true')
    pill.appendChild(arrow)

    pill.addEventListener('click', () => {
      if (hasActiveTextSelection()) return
      void this.focusPeerCollab(helper.id, branch.edge.targetChatId, branch.edge.topicShort)
    })
    return pill
  }

  private buildCollabFoldBranch(
    leadBotId: string,
    hiddenBranches: readonly CollabBranch[],
    expanded: boolean,
    isNarrow: boolean,
    msg: UiMessages
  ): HTMLElement {
    const slot = el('div', 'bf-collab-branch bf-collab-branch--collab bf-collab-branch--fold')
    slot.appendChild(
      createCollabElbowSvg({
        kind: 'fold',
        depth: 1,
        narrow: isNarrow
      })
    )

    const btn = el(
      'button',
      `bf-collab-fold-pill bf-tabular-nums${expanded ? ' is-expanded' : ''}`
    )
    btn.type = 'button'
    btn.dataset.collabFold = leadBotId
    btn.setAttribute('aria-expanded', String(expanded))

    if (!expanded) {
      const label = msg.detailExpandMore(hiddenBranches.length)
      btn.title = label
      btn.setAttribute('aria-label', label)
      const stack = el('span', 'bf-fold-av-stack')
      stack.setAttribute('aria-hidden', 'true')
      for (const h of hiddenBranches.slice(0, 2)) {
        const av = el('span', 'bf-fold-av')
        av.dataset.avatarBot = h.peerBot.id
        this.populateAvatarSlot(av, h.peerBot)
        stack.appendChild(av)
      }
      btn.appendChild(stack)
      btn.appendChild(el('span', 'bf-fold-count', `+${hiddenBranches.length}`))
      const chev = el('span', 'bf-fold-caret', '▾')
      chev.setAttribute('aria-hidden', 'true')
      btn.appendChild(chev)
    } else {
      btn.title = msg.detailCollapseList
      btn.setAttribute('aria-label', msg.detailCollapseList)
      const chev = el('span', 'bf-fold-caret', '▴')
      chev.setAttribute('aria-hidden', 'true')
      btn.appendChild(chev)
    }

    btn.addEventListener('click', (e) => {
      e.stopPropagation()
      if (this.expandedClusterIds.has(leadBotId)) {
        this.expandedClusterIds.delete(leadBotId)
      } else {
        this.expandedClusterIds.add(leadBotId)
      }
      this.render()
    })

    slot.appendChild(btn)
    return slot
  }

  private buildDrawerIconButton(
    bot: FleetBotNode,
    cachedChats: number | null,
    baseClass: string,
    msg: UiMessages
  ): HTMLButtonElement {
    const hasMulti = cachedChats !== null && cachedChats >= 2
    const drawerBtn = el(
      'button',
      `${baseClass} bf-tabular-nums${hasMulti ? ' has-multi' : ' is-quiet'}`
    )
    drawerBtn.type = 'button'
    drawerBtn.dataset.openDrawer = bot.id
    const chatsSummary = msg.cardDrawerButton(cachedChats)
    drawerBtn.title = `${msg.detailDialogAriaLabel(bot.name)} (${chatsSummary})`
    drawerBtn.setAttribute('aria-label', `${bot.name} · ${chatsSummary}`)
    drawerBtn.appendChild(createWindowsStackSvg('bf-win-stack-svg'))
    if (hasMulti) {
      drawerBtn.appendChild(el('span', 'bf-win-stack-count', String(cachedChats)))
    }
    drawerBtn.addEventListener('click', (e) => {
      e.stopPropagation()
      this.openBotDetail(bot, drawerBtn, { initialTab: 'chats' })
    })
    return drawerBtn
  }

  private getPeerStateDotTone(state: FleetBotNode['state'] | undefined): string {
    if (state === 'needs_you' || state === 'running_needs_you') return 'amber'
    if (state === 'error') return 'error'
    if (state === 'running') return 'blue'
    if (state === 'waiting') return 'waiting'
    if (state === 'just_finished') return 'emerald'
    return 'idle'
  }

  private buildStatusBadge(bot: FleetBotNode, msg: UiMessages): HTMLElement {
    const group = el('span', 'bf-tc-status-group')
    const st = bot.state

    const appendPausedIfNeeded = () => {
      if (!bot.paused) return
      const pausedBadge = el('span', 'bf-tc-status bf-tc-status--paused')
      pausedBadge.dataset.botPaused = '1'
      pausedBadge.title = msg.badgePaused
      pausedBadge.setAttribute('aria-label', msg.badgePaused)
      pausedBadge.appendChild(createStandbyIconSvg('bf-tc-status-svg'))
      group.appendChild(pausedBadge)
    }

    if (st === 'running_needs_you' || st === 'needs_you') {
      const cnt = Math.max(1, bot.needsYouCount)
      const label = `${msg.badgeNeedsYou} ${cnt}`
      const badge = el('span', 'bf-tc-status bf-tc-status--needs-you bf-tabular-nums')
      badge.title = label
      badge.setAttribute('aria-label', label)
      badge.appendChild(createBellSvg('bf-tc-status-svg', false))
      badge.appendChild(el('span', 'bf-tc-status-count', String(cnt)))
      group.appendChild(badge)

      if (st === 'running_needs_you' && bot.runningWorkerCount > 0) {
        const runLabel = msg.badgeRunningCount(bot.runningWorkerCount)
        const runBadge = el('span', 'bf-tc-status bf-tc-status--running bf-tabular-nums')
        runBadge.title = runLabel
        runBadge.setAttribute('aria-label', runLabel)
        runBadge.appendChild(createGearSvg('bf-tc-status-svg'))
        runBadge.appendChild(el('span', 'bf-tc-status-count', String(bot.runningWorkerCount)))
        group.appendChild(runBadge)
      }
      appendPausedIfNeeded()
      return group
    }

    if (st === 'error') {
      const badge = el('span', 'bf-tc-status bf-tc-status--error')
      badge.title = msg.badgeError
      badge.setAttribute('aria-label', msg.badgeError)
      badge.appendChild(createAlertTriangleSvg('bf-tc-status-svg'))
      group.appendChild(badge)
      appendPausedIfNeeded()
      return group
    }

    if (st === 'running') {
      const cnt = Math.max(1, bot.runningWorkerCount)
      const label = msg.badgeRunningCount(cnt)
      const badge = el('span', 'bf-tc-status bf-tc-status--running bf-tabular-nums')
      badge.title = label
      badge.setAttribute('aria-label', label)
      badge.appendChild(createGearSvg('bf-tc-status-svg'))
      badge.appendChild(el('span', 'bf-tc-status-count', String(cnt)))
      group.appendChild(badge)
      appendPausedIfNeeded()
      return group
    }

    if (st === 'waiting') {
      const label = bot.waitingLabel ? msg.badgeWaitingTarget(bot.waitingLabel) : msg.badgeWaiting
      const badge = el('span', 'bf-tc-status bf-tc-status--waiting')
      badge.title = label
      badge.setAttribute('aria-label', label)
      badge.appendChild(createHourglassSvg('bf-tc-status-svg', false))
      group.appendChild(badge)
      appendPausedIfNeeded()
      return group
    }

    if (st === 'just_finished') {
      const badge = el('span', 'bf-tc-status bf-tc-status--done')
      badge.title = msg.badgeJustFinished
      badge.setAttribute('aria-label', msg.badgeJustFinished)
      badge.appendChild(createCheckSvg('bf-tc-status-svg', false))
      group.appendChild(badge)
      appendPausedIfNeeded()
      return group
    }

    const cnt = Math.max(1, bot.plannedCount)
    const label = msg.badgePlannedCount(cnt)
    const badge = el('span', 'bf-tc-status bf-tc-status--planned bf-tabular-nums')
    badge.title = label
    badge.setAttribute('aria-label', label)
    badge.appendChild(createPlannedSvg('bf-tc-status-svg'))
    badge.appendChild(el('span', 'bf-tc-status-count', String(cnt)))
    group.appendChild(badge)
    appendPausedIfNeeded()
    return group
  }

  private syncDeckNeedsYouInPlace(): void {
    if (!this.snapshot) return
    const { msg } = this.getMsg()
    const botById = new Map(this.snapshot.bots.map((b) => [b.id, b]))
    const items = Array.from(
      this.deckHost.querySelectorAll<HTMLElement>('.bf-tc-ny-item[data-ny-bot-id][data-ny-item-num]')
    )
    for (const nyWrap of items) {
      const botId = nyWrap.dataset.nyBotId
      const numRaw = nyWrap.dataset.nyItemNum
      if (!botId || !numRaw) continue
      const itemNum = Number(numRaw)
      if (!Number.isInteger(itemNum)) continue
      const bot = botById.get(botId)
      const ny = bot?.needsYouItems.find((item) => item.number === itemNum)
      if (!bot || !ny) continue

      const entry = this.nyReplyStore.getEntry(bot.id, itemNum)
      const isDispatched = Boolean(entry && entry.phase === 'dispatched_waiting')
      const isOpen = this.nyReplyStore.isOpen('deck', bot.id, itemNum)
      const hasDraft = this.nyReplyStore.hasDraft(bot.id, itemNum)
      const isSingleQ = Boolean(
        entry?.detail?.mode === 'structured' && entry.detail.questions.length === 1
      )

      nyWrap.classList.toggle('is-dispatched', isDispatched)
      nyWrap.classList.toggle('is-open', isOpen)
      nyWrap.classList.toggle('is-single-q', isOpen && isSingleQ)

      const chevEl = nyWrap.querySelector<HTMLElement>('.bf-tc-ny-chev')
      if (chevEl) chevEl.textContent = isOpen ? '▴' : '▾'

      const toggleBtn = nyWrap.querySelector<HTMLButtonElement>(`[data-ny-toggle="${itemNum}"]`)
      if (toggleBtn) {
        toggleBtn.setAttribute('aria-expanded', String(isOpen))
        toggleBtn.title = isOpen ? msg.nyReplyCollapseTooltip : msg.nyReplyExpandTooltip
        const existingDot = toggleBtn.querySelector<HTMLElement>('.bf-ny-draft-dot')
        if (hasDraft && !isOpen) {
          if (!existingDot) {
            const dot = el('span', 'bf-ny-draft-dot')
            dot.title = msg.nyReplyDraftIndicatorTooltip
            toggleBtn.appendChild(dot)
          }
        } else if (existingDot) {
          existingDot.remove()
        }
      }

      const nyRef: NeedsYouReplyItemRef = {
        botId: bot.id,
        itemNumber: itemNum,
        itemUid: ny.uid,
        title: ny.title,
        question: ny.question,
        chatId: ny.chatId
      }

      const existingPanel = nyWrap.querySelector<HTMLElement>(`[data-ny-reply-panel="${itemNum}"]`)
      const existingReceipt = nyWrap.querySelector<HTMLElement>(`[data-ny-receipt="${itemNum}"]`)

      if (isOpen) {
        if (existingReceipt && (!existingPanel || !existingPanel.contains(existingReceipt))) {
          existingReceipt.remove()
        }
        const panel = this.nyReplyStore.getOrCreatePanel('deck', nyRef, msg, {
          showNativeJumpInFooter: false,
          hideReceiptNativeJump: true
        })
        if (panel.el.parentElement !== nyWrap) {
          nyWrap.appendChild(panel.el)
        }
      } else {
        if (existingPanel) existingPanel.remove()
        if (isDispatched && entry) {
          const receiptEl = createNeedsYouReceiptElement({
            entry,
            msg,
            hideNativeJump: true,
            onFocusNative: () =>
              void this.focusNeedsYou(bot.id, ny.uid, entry.detail?.chatId ?? ny.chatId),
            onToggleRefresh: () => this.nyReplyStore.toggle('deck', nyRef)
          })
          if (existingReceipt) existingReceipt.remove()
          nyWrap.appendChild(receiptEl)
        } else if (existingReceipt) {
          existingReceipt.remove()
        }
      }
    }
  }

  private buildDeckNeedsYouItem(
    bot: FleetBotNode,
    ny: FleetNeedsYouItem,
    msg: UiMessages,
    extraClass?: string
  ): HTMLElement {
    const nyNumber = ny.number
    const entry = nyNumber !== null ? this.nyReplyStore.getEntry(bot.id, nyNumber) : null
    const isDispatched = Boolean(entry && entry.phase === 'dispatched_waiting')
    const isOpen = Boolean(nyNumber !== null && this.nyReplyStore.isOpen('deck', bot.id, nyNumber))
    const hasDraft = Boolean(nyNumber !== null && this.nyReplyStore.hasDraft(bot.id, nyNumber))

    const wrapClasses = ['bf-tc-ny-item']
    if (extraClass) wrapClasses.push(extraClass)
    if (isDispatched) wrapClasses.push('is-dispatched')
    if (isOpen) {
      wrapClasses.push('is-open')
      if (entry?.detail?.mode === 'structured' && entry.detail.questions.length === 1) {
        wrapClasses.push('is-single-q')
      }
    }
    const nyWrap = el('div', wrapClasses.join(' '))
    if (nyNumber !== null) {
      nyWrap.dataset.nyBotId = bot.id
      nyWrap.dataset.nyItemNum = String(nyNumber)
    }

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

    if (nyRef) {
      const rowHead = el('div', 'bf-tc-ny-btn')
      rowHead.dataset.needsYouUid = ny.uid
      rowHead.title = `${ny.title} — ${msg.detailGoDecide}`
      rowHead.setAttribute('aria-label', `${ny.title} — ${msg.detailGoDecide}`)

      const toggleBtn = el('button', 'bf-tc-ny-toggle')
      toggleBtn.type = 'button'
      toggleBtn.setAttribute('data-ny-toggle', String(nyRef.itemNumber))
      toggleBtn.setAttribute('aria-expanded', String(isOpen))
      toggleBtn.title = isOpen ? msg.nyReplyCollapseTooltip : msg.nyReplyExpandTooltip

      const nyText = el('span', 'bf-tc-ny-text')
      const titleLine = el('span', 'bf-tc-ny-title', ny.title)
      nyText.appendChild(titleLine)
      if (ny.question && ny.question.trim() && ny.question.trim() !== ny.title.trim()) {
        nyText.appendChild(el('span', 'bf-tc-ny-question', ny.question.trim()))
      }
      toggleBtn.appendChild(nyText)
      if (hasDraft && !isOpen) {
        const draftDot = el('span', 'bf-ny-draft-dot')
        draftDot.title = msg.nyReplyDraftIndicatorTooltip
        toggleBtn.appendChild(draftDot)
      }
      toggleBtn.addEventListener('click', (e) => {
        e.stopPropagation()
        if (hasActiveTextSelection()) return
        this.nyReplyStore.toggle('deck', nyRef)
      })
      rowHead.appendChild(toggleBtn)

      const rightActions = el('span', 'bf-tc-ny-actions')
      const chev = el('span', 'bf-tc-ny-chev', isOpen ? '▴' : '▾')
      chev.setAttribute('aria-hidden', 'true')
      rightActions.appendChild(chev)

      const nyArrowBtn = el('button', 'bf-tc-ny-cta bf-tc-ny-cta-btn', '↗')
      nyArrowBtn.type = 'button'
      nyArrowBtn.setAttribute('data-ny-native-jump', '1')
      nyArrowBtn.title = msg.detailGoDecide
      nyArrowBtn.setAttribute('aria-label', `${ny.title} — ${msg.detailGoDecide}`)
      nyArrowBtn.addEventListener('click', (e) => {
        e.stopPropagation()
        if (hasActiveTextSelection()) return
        void this.focusNeedsYou(bot.id, ny.uid, entry?.detail?.chatId ?? ny.chatId)
      })
      rightActions.appendChild(nyArrowBtn)
      rowHead.appendChild(rightActions)
      nyWrap.appendChild(rowHead)

      // Metadata chip sits strictly ABOVE inline reply form / receipt
      if (ny.prLink) {
        const prUrl = ny.prLink.url
        const prBtn = el('button', 'bf-pr-chip bf-tc-pr-chip', `${ny.prLink.label} ↗`)
        prBtn.type = 'button'
        prBtn.addEventListener('click', (e) => {
          e.stopPropagation()
          this.openExternalPr(prUrl)
        })
        nyWrap.appendChild(prBtn)
      }

      if (isOpen) {
        const panel = this.nyReplyStore.getOrCreatePanel('deck', nyRef, msg, {
          showNativeJumpInFooter: false,
          hideReceiptNativeJump: true
        })
        nyWrap.appendChild(panel.el)
      } else if (isDispatched && entry) {
        nyWrap.appendChild(
          createNeedsYouReceiptElement({
            entry,
            msg,
            hideNativeJump: true,
            onFocusNative: () =>
              void this.focusNeedsYou(bot.id, ny.uid, entry.detail?.chatId ?? ny.chatId),
            onToggleRefresh: () => this.nyReplyStore.toggle('deck', nyRef)
          })
        )
      }
    } else {
      // Legacy unnumbered item (number === null): native jump ONLY, 0 itemDetail calls
      const nyBtn = el('button', 'bf-tc-ny-btn')
      nyBtn.type = 'button'
      nyBtn.dataset.needsYouUid = ny.uid
      nyBtn.setAttribute('data-ny-native-jump', '1')
      nyBtn.title = `${ny.title} — ${msg.detailGoDecide}`
      nyBtn.setAttribute('aria-label', `${ny.title} — ${msg.detailGoDecide}`)

      const nyText = el('span', 'bf-tc-ny-text')
      nyText.appendChild(el('span', 'bf-tc-ny-title', ny.title))
      if (ny.question && ny.question.trim() && ny.question.trim() !== ny.title.trim()) {
        nyText.appendChild(el('span', 'bf-tc-ny-question', ny.question.trim()))
      }
      nyBtn.appendChild(nyText)
      const nyArrow = el('span', 'bf-tc-ny-cta', '↗')
      nyArrow.setAttribute('aria-hidden', 'true')
      nyBtn.appendChild(nyArrow)

      nyBtn.addEventListener('click', () => {
        if (hasActiveTextSelection()) return
        void this.focusNeedsYou(bot.id, ny.uid, ny.chatId)
      })
      nyWrap.appendChild(nyBtn)

      if (ny.prLink) {
        const prUrl = ny.prLink.url
        const prBtn = el('button', 'bf-pr-chip bf-tc-pr-chip', `${ny.prLink.label} ↗`)
        prBtn.type = 'button'
        prBtn.addEventListener('click', (e) => {
          e.stopPropagation()
          this.openExternalPr(prUrl)
        })
        nyWrap.appendChild(prBtn)
      }
    }

    return nyWrap
  }

  private buildTaskCard(
    bot: FleetBotNode,
    snap: FleetSnapshot,
    _locale: LocaleCode,
    msg: UiMessages,
    clusterOpts?: {
      isLead: boolean
      attachedPeerIds: ReadonlySet<string>
      originTone: CollabBranchTone
    }
  ): HTMLElement {
    const isLead = Boolean(clusterOpts?.isLead)
    const card = el(
      'article',
      `bf-task-card bf-task-card--${bot.state}${isLead ? ' bf-task-card--is-lead' : ''}`
    )
    card.dataset.botCard = bot.id
    card.dataset.botId = bot.id

    // Row 1: Identity (Primary click -> Main Chat) + Explicit [N 視窗] Drawer button (Secondary click -> Chats tab)
    const header = el('div', 'bf-tc-header')

    const idBtn = el('button', 'bf-tc-identity')
    idBtn.type = 'button'
    idBtn.dataset.botId = bot.id
    idBtn.setAttribute('aria-label', msg.botCardAriaLabel(bot.name))
    idBtn.title = msg.quickChatTooltip

    const avWrap = el('span', `bf-tc-avatar bf-tc-avatar--${bot.state}`)
    const avSlot = el('span', 'bf-tc-avatar-slot')
    avSlot.dataset.avatarBot = bot.id
    this.populateAvatarSlot(avSlot, bot)
    avWrap.appendChild(avSlot)
    if (this.festiveActive && bot.state !== 'error') {
      avWrap.appendChild(createFestiveHatSvg())
    }
    idBtn.appendChild(avWrap)

    const idText = el('span', 'bf-tc-id-text')
    idText.appendChild(el('span', 'bf-tc-name', bot.name))
    idText.appendChild(this.buildStatusBadge(bot, msg))
    idBtn.appendChild(idText)

    idBtn.addEventListener('click', (e) => {
      if (hasActiveTextSelection()) return
      if (this.organizeMode) {
        e.stopPropagation()
        const r = idBtn.getBoundingClientRect()
        const shell = this.root.getBoundingClientRect()
        this.captureOverlayFocus(idBtn)
        this.setExclusivePopover({
          kind: 'bot-menu',
          anchorX: Math.max(8, r.left - shell.left),
          anchorY: Math.max(40, r.bottom - shell.top + 4),
          botId: bot.id
        })
        this.render()
        return
      }
      void this.focusBot(bot)
    })
    header.appendChild(idBtn)

    const headerActions = el('div', 'bf-tc-header-actions')
    if (this.organizeMode) {
      const moveBtn = el('button', 'bf-tc-org-btn', '⋯')
      moveBtn.type = 'button'
      moveBtn.title = msg.botMenuTooltip
      moveBtn.setAttribute('aria-label', msg.botMenuLabel(bot.name))
      moveBtn.addEventListener('click', (e) => {
        e.stopPropagation()
        const r = moveBtn.getBoundingClientRect()
        const shell = this.root.getBoundingClientRect()
        this.captureOverlayFocus(moveBtn)
        this.setExclusivePopover({
          kind: 'bot-menu',
          anchorX: Math.max(8, r.right - shell.left - 190),
          anchorY: Math.max(40, r.bottom - shell.top + 4),
          botId: bot.id
        })
        this.render()
      })
      headerActions.appendChild(moveBtn)
    }

    const cachedChats = this.openChatsCountCache.get(bot.id) ?? bot.openChatsCount ?? null
    headerActions.appendChild(
      this.buildDrawerIconButton(bot, cachedChats, 'bf-tc-drawer-btn', msg)
    )

    header.appendChild(headerActions)
    card.appendChild(header)

    // Row 2-3: High-signal Task & Question Readout
    const body = el('div', 'bf-tc-body')
    let hasBodyContent = false

    // 2A. Needs You callout blocks (Title + Full Question + Inline Reply Accordion)
    if (bot.needsYouItems.length > 0) {
      hasBodyContent = true
      const nyLimit = 2
      const shownNy = bot.needsYouItems.slice(0, nyLimit)
      for (const ny of shownNy) {
        body.appendChild(this.buildDeckNeedsYouItem(bot, ny, msg))
      }

      const extraNy = Math.max(bot.needsYouCount, bot.needsYouItems.length) - shownNy.length
      if (extraNy > 0) {
        const moreNyLabel = msg.cardMoreNeedsYou(extraNy)
        const moreNy = el('button', 'bf-tc-more-btn bf-tc-more-btn--ny bf-tabular-nums')
        moreNy.type = 'button'
        moreNy.dataset.openTasksDrawer = bot.id
        moreNy.title = moreNyLabel
        moreNy.setAttribute('aria-label', moreNyLabel)
        moreNy.appendChild(createBellSvg('bf-tc-more-svg', false))
        moreNy.appendChild(el('span', '', `+${extraNy}`))
        moreNy.addEventListener('click', (e) => {
          e.stopPropagation()
          this.openBotDetail(bot, moreNy, { initialTab: 'tasks', focusFirstNeedsYouCta: true })
        })
        body.appendChild(moreNy)
      }
    }

    // 2B. Error / Working / Waiting Worker Task rows (sticky first-seen order within same state priority)
    const visibleWorkers = [...getVisibleWorkersForBot(bot)].sort(
      (a, b) =>
        getWorkerSortPriority(a.state) - getWorkerSortPriority(b.state) ||
        this.getStickyWorkerSeq(bot.id, a.id) - this.getStickyWorkerSeq(bot.id, b.id) ||
        a.id.localeCompare(b.id)
    )
    const workerLimit = bot.needsYouItems.length > 0 ? 1 : 2
    if (visibleWorkers.length > 0) {
      hasBodyContent = true
      const shownWorkers = visibleWorkers.slice(0, workerLimit)
      for (const wk of shownWorkers) {
        const wkWrap = el('div', `bf-tc-task-item bf-tc-task-item--${wk.state}`)
        const wkBtn = el('button', `bf-tc-task-btn bf-tc-task-btn--${wk.state}`)
        wkBtn.type = 'button'
        wkBtn.dataset.workerId = wk.id

        const iconSlot = el('span', 'bf-tc-task-icon')
        iconSlot.setAttribute('aria-hidden', 'true')
        if (wk.state === 'failed') {
          iconSlot.appendChild(createAlertTriangleSvg('bf-tc-svg bf-tc-svg--error'))
        } else if (wk.state === 'blocked') {
          iconSlot.appendChild(createBellSvg('bf-tc-svg bf-tc-svg--amber', false))
        } else if (wk.state === 'working') {
          iconSlot.appendChild(createGearSvg('bf-tc-svg bf-tc-svg--blue'))
        } else if (wk.state === 'done') {
          iconSlot.appendChild(createCheckSvg('bf-tc-svg bf-tc-svg--done', false))
        } else {
          iconSlot.appendChild(createHourglassSvg('bf-tc-svg bf-tc-svg--waiting', false))
        }
        wkBtn.appendChild(iconSlot)

        const taskTitle = (wk.taskTitle || wk.name).trim()
        const cleanBranch = wk.branch ? wk.branch.replace(/^refs\/heads\//, '') : ''
        const wsMeta = [wk.repo, cleanBranch || wk.name].filter(Boolean).join(' · ')
        wkBtn.title = wsMeta ? `${taskTitle} (${wsMeta})` : taskTitle
        wkBtn.appendChild(el('span', 'bf-tc-task-title', taskTitle))
        wkBtn.appendChild(el('span', 'bf-tc-task-arrow', '↗'))
        wkBtn.addEventListener('click', () => {
          if (hasActiveTextSelection()) return
          void this.focusWorker(bot.id, wk.id)
        })
        wkWrap.appendChild(wkBtn)

        if (wk.prLink) {
          const prUrl = wk.prLink.url
          const prBtn = el('button', 'bf-pr-chip bf-tc-pr-chip', `${wk.prLink.label} ↗`)
          prBtn.type = 'button'
          prBtn.addEventListener('click', (e) => {
            e.stopPropagation()
            this.openExternalPr(prUrl)
          })
          wkWrap.appendChild(prBtn)
        }

        body.appendChild(wkWrap)
      }

      const extraWorkers = visibleWorkers.length - shownWorkers.length
      if (extraWorkers > 0) {
        const moreTasksLabel = msg.cardMoreTasks(extraWorkers)
        const moreTasks = el('button', 'bf-tc-more-btn bf-tabular-nums')
        moreTasks.type = 'button'
        moreTasks.dataset.openTasksDrawer = bot.id
        moreTasks.title = moreTasksLabel
        moreTasks.setAttribute('aria-label', moreTasksLabel)
        moreTasks.appendChild(createGearSvg('bf-tc-more-svg'))
        moreTasks.appendChild(el('span', '', `+${extraWorkers}`))
        moreTasks.addEventListener('click', (e) => {
          e.stopPropagation()
          this.openBotDetail(bot, moreTasks, { initialTab: 'tasks' })
        })
        body.appendChild(moreTasks)
      }
    } else if (bot.state === 'waiting' && bot.waitingLabel) {
      hasBodyContent = true
      const waitBtn = el('button', 'bf-tc-task-btn bf-tc-task-btn--waiting')
      waitBtn.type = 'button'
      const iconSlot = el('span', 'bf-tc-task-icon')
      iconSlot.setAttribute('aria-hidden', 'true')
      iconSlot.appendChild(createHourglassSvg('bf-tc-svg bf-tc-svg--waiting', false))
      waitBtn.appendChild(iconSlot)
      waitBtn.appendChild(el('span', 'bf-tc-task-title', bot.waitingLabel))
      waitBtn.appendChild(el('span', 'bf-tc-task-arrow', '↗'))
      waitBtn.addEventListener('click', () => {
        if (hasActiveTextSelection()) return
        void this.focusBot(bot)
      })
      body.appendChild(waitBtn)
    } else if (bot.state === 'just_finished') {
      hasBodyContent = true
      const latestComp = (snap.recentCompletions ?? []).find((c) => c.botId === bot.id)
      const doneBtn = el('button', 'bf-tc-task-btn bf-tc-task-btn--done')
      doneBtn.type = 'button'
      const iconSlot = el('span', 'bf-tc-task-icon')
      iconSlot.setAttribute('aria-hidden', 'true')
      iconSlot.appendChild(createCheckSvg('bf-tc-svg bf-tc-svg--done', false))
      doneBtn.appendChild(iconSlot)
      doneBtn.appendChild(
        el('span', 'bf-tc-task-title', latestComp?.summary || msg.detailJustFinishedNote)
      )
      doneBtn.appendChild(el('span', 'bf-tc-task-arrow', '↗'))
      doneBtn.addEventListener('click', () => {
        if (hasActiveTextSelection()) return
        if (latestComp) {
          void this.focusCompletion(latestComp.id)
        } else {
          void this.focusBot(bot)
        }
      })
      body.appendChild(doneBtn)
    } else if (bot.state === 'planned' && bot.plannedCount > 0) {
      hasBodyContent = true
      const planLabel = msg.sealPlannedAriaLabel(bot.plannedCount)
      const planBtn = el('button', 'bf-tc-task-btn bf-tc-task-btn--planned bf-tabular-nums')
      planBtn.type = 'button'
      planBtn.title = planLabel
      planBtn.setAttribute('aria-label', planLabel)
      const iconSlot = el('span', 'bf-tc-task-icon')
      iconSlot.setAttribute('aria-hidden', 'true')
      iconSlot.appendChild(createPlannedSvg('bf-tc-svg bf-tc-svg--planned'))
      planBtn.appendChild(iconSlot)
      planBtn.appendChild(el('span', 'bf-tc-task-title', String(bot.plannedCount)))
      planBtn.appendChild(el('span', 'bf-tc-task-arrow', '↗'))
      planBtn.addEventListener('click', () => {
        if (hasActiveTextSelection()) return
        this.openBotDetail(bot, planBtn, { initialTab: 'tasks' })
      })
      body.appendChild(planBtn)
    }

    // 2C. Item 983/985: Icon + Peer Mini-Avatar Cross-Bot Collaboration Row
    // Item 985: Exclude outbound peers already docked/ported directly below this lead card (zero duplicate signal)
    const activeEdges = this.selectActivePeerEdges(bot, clusterOpts?.attachedPeerIds)
    if (activeEdges.length > 0) {
      hasBodyContent = true
      const primaryEdge = activeEdges[0]
      const peerName = primaryEdge.peerBotName.trim()
      const allPeerIds = [...new Set(activeEdges.map((e) => e.peerBotId))]
      const fullAriaParts = activeEdges.map((e) =>
        e.direction === 'outbound'
          ? msg.cardCollabOutbound(e.peerBotName.trim(), e.topicShort)
          : msg.cardCollabInbound(e.peerBotName.trim(), e.topicShort)
      )
      const fullTooltip = fullAriaParts.join(' · ')

      const collabBtn = el(
        'button',
        `bf-tc-collab-btn bf-tc-collab-btn--${primaryEdge.direction}`
      )
      collabBtn.type = 'button'
      collabBtn.dataset.collabOwner = bot.id
      collabBtn.dataset.collabPeer = primaryEdge.peerBotId
      collabBtn.dataset.collabPeers = allPeerIds.join(',')
      collabBtn.dataset.collabDir = primaryEdge.direction
      collabBtn.title = fullTooltip
      collabBtn.setAttribute('aria-label', fullTooltip)

      const dirSlot = el('span', 'bf-tc-collab-dir')
      dirSlot.setAttribute('aria-hidden', 'true')
      if (primaryEdge.direction === 'outbound') {
        dirSlot.appendChild(createHourglassSvg('bf-tc-collab-dir-svg bf-tc-collab-dir--out', false))
      } else {
        dirSlot.appendChild(createReplyAssistSvg('bf-tc-collab-dir-svg bf-tc-collab-dir--in'))
      }
      collabBtn.appendChild(dirSlot)

      const primaryPeerBot = snap.bots.find((b) => b.id === primaryEdge.peerBotId)
      const avWrap = el('span', 'bf-tc-collab-av-wrap')
      avWrap.setAttribute('aria-hidden', 'true')
      const avSlot = el('span', 'bf-tc-collab-av')
      if (primaryPeerBot) {
        avSlot.dataset.avatarBot = primaryPeerBot.id
        this.populateAvatarSlot(avSlot, primaryPeerBot)
      } else {
        avSlot.style.background = pickColor(primaryEdge.peerBotId)
        avSlot.textContent = computeInitials(peerName)
      }
      avWrap.appendChild(avSlot)
      const peerTone = this.getPeerStateDotTone(primaryPeerBot?.state)
      avWrap.appendChild(el('span', `bf-tc-collab-dot bf-tc-collab-dot--${peerTone}`))
      collabBtn.appendChild(avWrap)

      const displayTopic = primaryEdge.topicShort.trim() || peerName
      collabBtn.appendChild(el('span', 'bf-tc-collab-text', displayTopic))

      // Secondary peer mini-avatar stack (up to 2 peers + pure numeric +N if >= 3 secondary peers)
      const secondaryEdges: FleetPeerEdge[] = []
      const seenPeers = new Set<string>([primaryEdge.peerBotId])
      for (const edge of activeEdges.slice(1)) {
        if (seenPeers.has(edge.peerBotId)) continue
        seenPeers.add(edge.peerBotId)
        secondaryEdges.push(edge)
      }
      if (secondaryEdges.length > 0) {
        const stack = el('span', 'bf-tc-collab-stack')
        stack.setAttribute('aria-hidden', 'true')
        for (const extra of secondaryEdges.slice(0, 2)) {
          const extraBot = snap.bots.find((b) => b.id === extra.peerBotId)
          const mini = el('span', 'bf-tc-collab-stack-av')
          mini.title = extra.peerBotName.trim()
          if (extraBot) {
            mini.dataset.avatarBot = extraBot.id
            this.populateAvatarSlot(mini, extraBot)
          } else {
            mini.style.background = pickColor(extra.peerBotId)
            mini.textContent = computeInitials(extra.peerBotName)
          }
          stack.appendChild(mini)
        }
        if (secondaryEdges.length > 2) {
          stack.appendChild(
            el('span', 'bf-tc-collab-more bf-tabular-nums', `+${secondaryEdges.length - 2}`)
          )
        }
        collabBtn.appendChild(stack)
      } else if (activeEdges.length > 1) {
        // Multiple topics with the same peer
        collabBtn.appendChild(
          el('span', 'bf-tc-collab-more bf-tabular-nums', `+${activeEdges.length - 1}`)
        )
      }

      collabBtn.appendChild(el('span', 'bf-tc-collab-arrow', '↗'))
      collabBtn.addEventListener('click', () => {
        if (hasActiveTextSelection()) return
        const helperBotId =
          primaryEdge.direction === 'outbound' ? primaryEdge.peerBotId : bot.id
        void this.focusPeerCollab(helperBotId, primaryEdge.targetChatId, primaryEdge.topicShort)
      })
      body.appendChild(collabBtn)
    }

    if (hasBodyContent) {
      card.appendChild(body)
    }

    if (isLead && clusterOpts) {
      const originPort = el(
        'span',
        `bf-collab-origin-port bf-collab-origin-port--${clusterOpts.originTone}`
      )
      originPort.setAttribute('aria-hidden', 'true')
      card.appendChild(originPort)
    }

    return card
  }

  private syncStickyWorkerSeq(bots: readonly FleetBotNode[]): void {
    const liveKeys = new Set<string>()
    for (const bot of bots) {
      const visible = getVisibleWorkersForBot(bot)
      for (const wk of visible) {
        const key = `${bot.id}::${wk.id}`
        liveKeys.add(key)
        if (!this.stickyWorkerSeq.has(key)) {
          this.stickyWorkerSeq.set(key, this.nextWorkerStickySeq++)
        }
      }
    }
    for (const key of [...this.stickyWorkerSeq.keys()]) {
      if (!liveKeys.has(key)) {
        this.stickyWorkerSeq.delete(key)
      }
    }
  }

  private getStickyWorkerSeq(botId: string, workerId: string): number {
    const key = `${botId}::${workerId}`
    let seq = this.stickyWorkerSeq.get(key)
    if (seq === undefined) {
      seq = this.nextWorkerStickySeq++
      this.stickyWorkerSeq.set(key, seq)
    }
    return seq
  }

  private selectActivePeerEdges(
    bot: FleetBotNode,
    excludedOutboundPeerIds?: ReadonlySet<string>
  ): FleetPeerEdge[] {
    const pending = bot.peerEdges.filter(
      (e) =>
        e.kind === 'pending' &&
        !(e.direction === 'outbound' && excludedOutboundPeerIds?.has(e.peerBotId))
    )
    if (pending.length === 0) return []
    const seen = new Set<string>()
    const deduped: FleetPeerEdge[] = []
    for (const edge of pending) {
      const key = `${edge.direction}:${edge.peerBotId}:${edge.targetChatId ?? edge.topicShort}`
      if (seen.has(key)) continue
      seen.add(key)
      deduped.push(edge)
    }
    return deduped
  }

  private buildStandbySection(
    idleBots: readonly FleetBotNode[],
    snap: FleetSnapshot,
    _cols: 1 | 2,
    isAllIdle: boolean,
    msg: UiMessages
  ): HTMLElement {
    const standbyCols = computeStandbyColumns(this.width)
    const secTitle = msg.standbyShelfTitle(idleBots.length)
    const sec = el('section', `bf-standby-section${isAllIdle ? ' is-all-idle' : ''}`)
    sec.setAttribute('aria-label', secTitle)

    if (!isAllIdle) {
      const divider = el('div', 'bf-standby-divider')
      const chip = el('span', 'bf-standby-divider-chip bf-tabular-nums')
      chip.title = secTitle
      chip.setAttribute('aria-label', secTitle)
      if (this.festiveActive) {
        chip.appendChild(createFestiveFlakeSvg())
      }
      chip.appendChild(createStandbyIconSvg('bf-standby-divider-svg'))
      chip.appendChild(el('span', '', String(idleBots.length)))
      if (this.festiveActive) {
        chip.appendChild(createFestiveFlakeSvg())
      }
      divider.appendChild(chip)
      sec.appendChild(divider)
    }

    const list = el('div', `bf-standby-list bf-standby-list--cols-${standbyCols}`)
    list.dataset.standbyCols = String(standbyCols)
    for (const bot of idleBots) {
      const unreadItems = this.getUnreadCompletionsForBot(snap, bot.id)
      const latestUnread = unreadItems[0] ?? null
      const row = el(
        'div',
        `bf-standby-row${latestUnread ? ' has-unread' : ''}${bot.paused ? ' is-paused' : ''}`
      )
      row.dataset.botCard = bot.id

      // Primary action: click Bot body -> direct jump to Main Chat (zero grey specialty prose!)
      const mainBtn = el('button', 'bf-standby-main')
      mainBtn.type = 'button'
      mainBtn.dataset.botId = bot.id
      mainBtn.setAttribute('aria-label', msg.idleTileAriaLabel(bot.name))
      mainBtn.title = bot.specialty
        ? `${bot.name} — ${bot.specialty}`
        : `${bot.name} — ${msg.quickChatTooltip}`

      const av = el('span', 'bf-standby-av')
      av.dataset.avatarBot = bot.id
      this.populateAvatarSlot(av, bot)
      mainBtn.appendChild(av)

      mainBtn.appendChild(el('span', 'bf-standby-name', bot.name))

      mainBtn.addEventListener('click', (e) => {
        if (hasActiveTextSelection()) return
        if (this.organizeMode) {
          e.stopPropagation()
          const r = mainBtn.getBoundingClientRect()
          const shell = this.root.getBoundingClientRect()
          this.captureOverlayFocus(mainBtn)
          this.setExclusivePopover({
            kind: 'bot-menu',
            anchorX: Math.max(8, r.left - shell.left),
            anchorY: Math.max(40, r.bottom - shell.top + 4),
            botId: bot.id
          })
          this.render()
          return
        }
        void this.focusBot(bot)
      })
      row.appendChild(mainBtn)

      // Independent clickable emerald icon badge: [CheckSvg] or [CheckSvg N] when >= 2 unread
      if (latestUnread) {
        const unreadBtn = el('button', 'bf-standby-unread-btn bf-tabular-nums')
        unreadBtn.type = 'button'
        unreadBtn.dataset.unreadCompletion = latestUnread.id
        const preview = latestUnread.summary || msg.idleUnreadDotTooltip
        unreadBtn.title = preview
        unreadBtn.setAttribute('aria-label', `${bot.name}: ${preview}`)
        unreadBtn.appendChild(createCheckSvg('bf-standby-unread-svg', false))
        if (unreadItems.length >= 2) {
          unreadBtn.appendChild(el('span', 'bf-standby-unread-count', String(unreadItems.length)))
        }
        unreadBtn.addEventListener('click', (e) => {
          e.stopPropagation()
          if (hasActiveTextSelection()) return
          void this.focusCompletion(latestUnread.id)
        })
        row.appendChild(unreadBtn)
      }

      if (bot.paused) {
        const pausedBadge = el('span', 'bf-standby-paused-badge')
        pausedBadge.dataset.botPaused = '1'
        pausedBadge.title = msg.badgePaused
        pausedBadge.setAttribute('aria-label', msg.badgePaused)
        pausedBadge.appendChild(createStandbyIconSvg('bf-standby-paused-svg'))
        row.appendChild(pausedBadge)
      }

      // Secondary action: icon-only quiet [❐] for <=1/uncached, [❐ N] for >=2 cached windows
      const cachedChats = this.openChatsCountCache.get(bot.id) ?? bot.openChatsCount ?? null
      row.appendChild(
        this.buildDrawerIconButton(bot, cachedChats, 'bf-standby-drawer-btn', msg)
      )

      list.appendChild(row)
    }

    sec.appendChild(list)
    return sec
  }

  private buildReceiptZone(
    snap: FleetSnapshot,
    settled: readonly FleetRecentCompletion[],
    animateEntry: boolean,
    msg: UiMessages
  ): HTMLElement {
    const zone = el('div', 'bf-receipt-zone')
    zone.appendChild(this.buildReceiptDockPill(snap, settled, animateEntry, msg))
    return zone
  }

  private toggleReceiptTray(
    anchorX: number,
    anchorY: number,
    triggerEl: HTMLElement,
    openedFromTopbar = false
  ): void {
    if (this.popover?.kind === 'receipt-tray') {
      this.popover = null
      this.popoverNeedsFocus = false
      this.render()
      this.restoreOverlayFocus()
      return
    }
    this.captureOverlayFocus(
      triggerEl,
      openedFromTopbar ? '[data-more-menu="1"]' : '[data-receipt-dock="1"]'
    )
    this.receiptTrayAnimateNext = true
    this.setExclusivePopover({
      kind: 'receipt-tray',
      anchorX,
      anchorY,
      openedFromTopbar
    })
    this.render()
  }

  private buildReceiptAvatarStack(
    snap: FleetSnapshot,
    coalesced: readonly CoalescedBotCompletions[],
    maxCount: number
  ): HTMLElement {
    const stack = el('span', 'bf-receipt-av-stack')
    stack.setAttribute('aria-hidden', 'true')
    for (const grp of coalesced.slice(0, maxCount)) {
      const bot = snap.bots.find((b) => b.id === grp.botId)
      const av = el('span', 'bf-receipt-mini-av')
      if (bot) {
        av.dataset.avatarBot = bot.id
        this.populateAvatarSlot(av, bot)
      } else {
        av.textContent = computeInitials(grp.botName)
        av.style.background = pickColor(grp.botId)
      }
      stack.appendChild(av)
    }
    return stack
  }

  private buildReceiptDockPill(
    snap: FleetSnapshot,
    settled: readonly FleetRecentCompletion[],
    animateEntry: boolean,
    msg: UiMessages
  ): HTMLElement {
    const coalesced = coalesceCompletionsByBot(settled)
    const unreadGroups = coalesced.filter((g) => g.hasUnread)
    const displayGroups = unreadGroups.length > 0 ? unreadGroups : coalesced
    const total = settled.length
    const unread = settled.filter((c) => c.readAt === null).length
    const isUnread = unread > 0
    const isOpen = this.popover?.kind === 'receipt-tray'
    const isWide = this.width >= 420

    const latestItem = displayGroups[0]?.latest ?? settled[0]
    const summaryText = latestItem?.summary || msg.receiptFallbackSummary
    const dockAria = msg.receiptDockAriaLabel(total, unread)

    const btn = el(
      'button',
      `bf-receipt-dock${isUnread ? ' is-unread' : ' is-read'}${isOpen ? ' is-open' : ''}${animateEntry ? ' is-entering' : ''}`
    )
    btn.type = 'button'
    btn.dataset.receiptDock = '1'
    btn.title = `${dockAria} — ${summaryText}`
    btn.setAttribute('aria-expanded', String(isOpen))
    btn.setAttribute('aria-controls', 'bf-receipt-tray')
    btn.setAttribute('aria-label', dockAria)

    // Unified icon-first dock across all 5 themes (including Terminal):
    // [ CheckSvg | unread Bot mini-avatar stack | unreadCount | latest summary… | ChevronUpSvg ]
    btn.appendChild(createCheckSvg('bf-receipt-dock-check-svg', false))
    btn.appendChild(this.buildReceiptAvatarStack(snap, displayGroups, isWide ? 3 : 2))
    btn.appendChild(
      el('span', 'bf-receipt-dock-count bf-tabular-nums', String(isUnread ? unread : total))
    )
    if (this.festiveActive && isUnread) {
      btn.appendChild(createFestiveGiftSvg())
    }
    btn.appendChild(el('span', 'bf-receipt-dock-summary', summaryText))
    btn.appendChild(createChevronUpSvg('bf-receipt-dock-chevron'))

    btn.addEventListener('click', (e) => {
      e.stopPropagation()
      this.toggleReceiptTray(Math.round(this.width / 2), this.height - 36, btn, false)
    })
    return btn
  }

  private buildSearchOverlay(
    snap: FleetSnapshot,
    locale: LocaleCode,
    msg: UiMessages
  ): HTMLElement {
    const overlay = el('div', 'bf-search-overlay')
    const input = el('input', 'bf-search-input')
    input.type = 'search'
    input.placeholder = msg.searchPlaceholder
    input.value = this.searchQuery
    input.addEventListener('input', () => {
      this.searchQuery = input.value
      const listEl = overlay.querySelector('.bf-search-results')
      if (listEl) this.populateSearchResults(listEl as HTMLElement, snap, locale, msg)
    })
    overlay.appendChild(input)

    const results = el('div', 'bf-search-results')
    this.populateSearchResults(results, snap, locale, msg)
    overlay.appendChild(results)
    return overlay
  }

  private populateSearchResults(
    container: HTMLElement,
    snap: FleetSnapshot,
    locale: LocaleCode,
    msg: UiMessages
  ): void {
    const matches = filterSearchBots(snap.bots, this.searchQuery)

    if (this.searchQuery.trim().length === 0) {
      this.lastAnnouncedSearchCount = null
    } else if (this.lastAnnouncedSearchCount !== matches.length) {
      this.lastAnnouncedSearchCount = matches.length
      this.announce(msg.liveSearchResultsCount(matches.length))
    }

    const frag = document.createDocumentFragment()
    if (matches.length === 0) {
      frag.appendChild(el('div', 'bf-popover-title', msg.searchEmpty))
    } else {
      const grpName = new Map(snap.groups.map((g) => [g.id, getLocalizedGroupName(g, locale)]))
      const showGroupSub = shouldShowGroupFilterBar(snap.groups, snap.bots, false)
      for (const bot of matches.slice(0, 12)) {
        const row = el('button', 'bf-search-item')
        row.type = 'button'
        if (bot.specialty) {
          row.title = `${bot.name} — ${bot.specialty}`
        }

        const left = el('span', 'bf-search-item-lead')
        const av = el('span', 'bf-search-av')
        av.dataset.avatarBot = bot.id
        this.populateAvatarSlot(av, bot)
        left.appendChild(av)

        const textWrap = el('span', 'bf-search-item-text')
        textWrap.appendChild(el('span', 'bf-search-item-name', bot.name))
        // Never fall back to grey bot.specialty prose in search results!
        const preview =
          bot.needsYouItems[0]?.title ||
          bot.workers[0]?.taskTitle ||
          (showGroupSub ? grpName.get(bot.groupId) : '') ||
          ''
        if (preview) {
          textWrap.appendChild(el('span', 'bf-search-item-sub', preview))
        }
        left.appendChild(textWrap)
        row.appendChild(left)

        if (isBotActiveState(bot.state)) {
          row.appendChild(this.buildStatusBadge(bot, msg))
        }

        row.addEventListener('click', () => {
          this.searchOpen = false
          this.searchQuery = ''
          this.render()
          void this.focusBot(bot)
        })
        frag.appendChild(row)
      }
    }
    container.replaceChildren(frag)
  }

  private createViewModeIconSvg(mode: FleetViewMode, className: string): SVGSVGElement {
    switch (mode) {
      case 'office':
        return createOfficeViewSvg(className)
      case 'gantry':
        return createGantryViewSvg(className)
      case 'kanban':
        return createKanbanViewSvg(className)
      case 'state':
        return createStateMachineViewSvg(className)
      default:
        return createDeckViewSvg(className)
    }
  }

  private buildViewModeList(msg: UiMessages, includeShortcuts: boolean): HTMLElement {
    const viewList = el('div', 'bf-view-mode-list')
    viewList.setAttribute('role', 'group')
    viewList.setAttribute('aria-label', msg.moreMenuViewSection)
    const viewOptions: Array<{ mode: FleetViewMode; label: string }> = [
      { mode: 'deck', label: msg.viewModeDeck },
      { mode: 'office', label: msg.viewModeOffice },
      { mode: 'gantry', label: msg.viewModeGantry },
      { mode: 'kanban', label: msg.viewModeKanban },
      { mode: 'state', label: msg.viewModeState }
    ]
    viewOptions.forEach((opt, idx) => {
      const checked = this.viewMode === opt.mode
      const optBtn = el('button', `bf-view-mode-item${checked ? ' is-checked' : ''}`)
      optBtn.type = 'button'
      optBtn.dataset.viewModeOption = opt.mode
      optBtn.setAttribute('role', 'menuitemradio')
      optBtn.setAttribute('aria-checked', String(checked))
      const lead = el('span', 'bf-view-mode-item-lead')
      lead.appendChild(this.createViewModeIconSvg(opt.mode, 'bf-menu-icon'))
      lead.appendChild(el('span', '', opt.label))
      optBtn.appendChild(lead)
      if (checked) {
        const checkMark = el('span', 'bf-view-mode-check', '✓')
        checkMark.setAttribute('aria-hidden', 'true')
        optBtn.appendChild(checkMark)
      } else if (includeShortcuts) {
        const kbd = el('span', 'bf-view-mode-kbd bf-tabular-nums', String(idx + 1))
        kbd.setAttribute('aria-hidden', 'true')
        optBtn.appendChild(kbd)
      }
      optBtn.addEventListener('click', (e) => {
        e.stopPropagation()
        this.popover = null
        this.popoverNeedsFocus = false
        void this.selectViewMode(opt.mode)
        this.restoreOverlayFocus()
      })
      viewList.appendChild(optBtn)
    })
    return viewList
  }

  private buildPopover(
    snap: FleetSnapshot,
    settledCompletions: readonly FleetRecentCompletion[],
    locale: LocaleCode,
    msg: UiMessages
  ): HTMLElement | null {
    const pop = this.popover
    if (!pop) return null
    const isMenuKind =
      pop.kind === 'bot-menu' ||
      pop.kind === 'group-menu' ||
      pop.kind === 'more-menu' ||
      pop.kind === 'view-mode'
    const box = el('div', 'bf-popover')
    box.setAttribute('role', isMenuKind ? 'menu' : 'dialog')
    box.tabIndex = -1
    box.style.left = `${Math.min(this.width - 216, Math.max(8, pop.anchorX))}px`
    box.style.top = `${Math.min(this.height - 200, Math.max(40, pop.anchorY))}px`

    box.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') {
        e.preventDefault()
        e.stopPropagation()
        this.popover = null
        this.popoverNeedsFocus = false
        this.render()
        this.restoreOverlayFocus()
        return
      }
      if (e.target instanceof HTMLInputElement) return
      if (pop.kind === 'view-mode' && e.key >= '1' && e.key <= '5') {
        const targetMode = FLEET_VIEW_MODES[Number(e.key) - 1]
        if (targetMode) {
          e.preventDefault()
          e.stopPropagation()
          this.popover = null
          this.popoverNeedsFocus = false
          void this.selectViewMode(targetMode)
          this.restoreOverlayFocus()
          return
        }
      }
      const items = Array.from(
        box.querySelectorAll<HTMLButtonElement>(
          '.bf-menu-item:not([disabled]), .bf-theme-item:not([disabled]), .bf-view-mode-item:not([disabled])'
        )
      )
      if (items.length === 0) return
      const activeIdx = items.indexOf(document.activeElement as HTMLButtonElement)
      if (e.key === 'ArrowDown') {
        e.preventDefault()
        items[(activeIdx + 1 + items.length) % items.length]?.focus()
      } else if (e.key === 'ArrowUp') {
        e.preventDefault()
        items[(activeIdx - 1 + items.length) % items.length]?.focus()
      } else if (e.key === 'Home') {
        e.preventDefault()
        items[0]?.focus()
      } else if (e.key === 'End') {
        e.preventDefault()
        items[items.length - 1]?.focus()
      }
    })

    const makeIconMenuBtn = (
      label: string,
      iconSvg: SVGSVGElement,
      extraClass = ''
    ): HTMLButtonElement => {
      const btn = el('button', `bf-menu-item${extraClass ? ` ${extraClass}` : ''}`)
      btn.type = 'button'
      if (isMenuKind) btn.setAttribute('role', 'menuitem')
      const lead = el('span', 'bf-menu-item-lead')
      lead.appendChild(iconSvg)
      lead.appendChild(el('span', '', label))
      btn.appendChild(lead)
      return btn
    }

    if (pop.kind === 'view-mode') {
      box.classList.add('bf-view-mode-popover')
      box.setAttribute('aria-label', msg.viewModePickerAriaLabel)
      box.style.left = 'auto'
      box.style.right = '8px'
      box.style.top = '40px'
      box.appendChild(this.buildViewModeList(msg, true))
      return box
    }

    if (pop.kind === 'more-menu') {
      box.classList.add('bf-more-menu')
      box.style.left = 'auto'
      box.style.right = '8px'
      box.style.top = '40px'

      const themeTitle = el('div', 'bf-popover-title bf-popover-title--icon')
      themeTitle.appendChild(createThemeIconSvg(this.theme, 'bf-menu-icon'))
      themeTitle.appendChild(el('span', '', msg.moreMenuThemeSection))
      box.appendChild(themeTitle)
      const themeList = buildThemeMenuElement({
        activeTheme: this.theme,
        msg,
        handleArrowNavigation: false,
        onSelect: (t) => {
          this.popover = null
          void this.selectTheme(t)
        },
        onEscape: () => {
          this.popover = null
          this.render()
          this.restoreOverlayFocus()
        }
      })
      themeList.classList.add('bf-theme-menu--embedded')
      themeList.setAttribute('role', 'group')
      themeList.setAttribute('aria-label', msg.moreMenuThemeSection)
      box.appendChild(themeList)

      box.appendChild(el('div', 'bf-popover-sep'))

      const orgItem = makeIconMenuBtn(
        msg.moreMenuOrganizeGroups,
        createOrganizeGridSvg('bf-menu-icon')
      )
      orgItem.dataset.moreOrganize = '1'
      orgItem.addEventListener('click', () => {
        this.popover = null
        this.organizeMode = true
        this.render()
      })
      box.appendChild(orgItem)

      if (settledCompletions.length > 0) {
        const compItem = makeIconMenuBtn(
          msg.moreMenuRecentCompletions(settledCompletions.length),
          createCheckSvg('bf-menu-icon', false),
          'bf-tabular-nums'
        )
        compItem.dataset.moreCompletions = '1'
        compItem.addEventListener('click', (e) => {
          e.stopPropagation()
          const moreBtn =
            this.contentHost.querySelector<HTMLElement>('[data-more-menu="1"]') ?? compItem
          this.toggleReceiptTray(Math.round(this.width / 2), 42, moreBtn, true)
        })
        box.appendChild(compItem)
      }

      box.appendChild(el('div', 'bf-popover-sep'))

      const viewTitle = el('div', 'bf-popover-title bf-popover-title--icon')
      viewTitle.appendChild(this.createViewModeIconSvg(this.viewMode, 'bf-menu-icon'))
      viewTitle.appendChild(el('span', '', msg.moreMenuViewSection))
      box.appendChild(viewTitle)

      box.appendChild(this.buildViewModeList(msg, false))

      return box
    }

    if (pop.kind === 'bot-menu' && pop.botId) {
      const bot = snap.bots.find((b) => b.id === pop.botId)
      if (!bot) return null
      const lockLabel = bot.groupLocked ? msg.lockStateManual : msg.lockStateAuto
      box.appendChild(el('div', 'bf-popover-title', msg.botMenuHeader(bot.name, lockLabel)))

      for (const grp of snap.groups) {
        const label = getLocalizedGroupName(grp, locale)
        const item = el('button', 'bf-menu-item', grp.id === bot.groupId ? `✓ ${label}` : label)
        item.type = 'button'
        item.setAttribute('role', 'menuitem')
        item.addEventListener('click', () => void this.moveBot(bot.id, grp.id))
        box.appendChild(item)
      }

      if (pop.inlineInputOpen) {
        box.appendChild(
          this.buildInlineNameForm(
            msg.inlineNewGroupPlaceholder,
            msg.inlineSubmit,
            (name) => void this.createGroup(name, bot.id)
          )
        )
      } else {
        const newBtn = el('button', 'bf-menu-item', msg.botMenuCreateAndMove)
        newBtn.type = 'button'
        newBtn.setAttribute('role', 'menuitem')
        newBtn.addEventListener('click', (e) => {
          e.stopPropagation()
          pop.inlineInputOpen = true
          this.render()
        })
        box.appendChild(newBtn)
      }

      if (bot.groupLocked) {
        const unlockBtn = makeIconMenuBtn(msg.botMenuUnlock, createUnlockSvg('bf-menu-icon'))
        unlockBtn.addEventListener('click', () => void this.unlockBot(bot.id))
        box.appendChild(unlockBtn)
      }
      return box
    }

    if (pop.kind === 'group-menu' && pop.groupId) {
      const grp = snap.groups.find((g) => g.id === pop.groupId)
      if (!grp) return null
      const grpLabel = getLocalizedGroupName(grp, locale)
      box.appendChild(el('div', 'bf-popover-title', msg.groupMenuHeader(grpLabel)))

      if (grp.isSystemDefault) {
        box.appendChild(el('div', 'bf-popover-title', msg.groupMenuSystemReadonly))
        return box
      }

      if (pop.inlineInputOpen && pop.inlineMode === 'rename') {
        box.appendChild(
          this.buildInlineNameForm(
            msg.inlineRenamePlaceholder,
            msg.inlineSubmit,
            (name) => void this.renameCurrentGroup(grp.id, name),
            grpLabel
          )
        )
      } else {
        const renameBtn = makeIconMenuBtn(msg.groupMenuRename, createPencilSvg('bf-menu-icon'))
        renameBtn.addEventListener('click', (e) => {
          e.stopPropagation()
          pop.inlineInputOpen = true
          pop.inlineMode = 'rename'
          this.render()
        })
        box.appendChild(renameBtn)
      }

      const delBtn = makeIconMenuBtn(
        msg.groupMenuDelete,
        createTrashSvg('bf-menu-icon'),
        'bf-menu-item--danger'
      )
      delBtn.addEventListener('click', () => void this.deleteCurrentGroup(grp.id))
      box.appendChild(delBtn)
      return box
    }

    if (pop.kind === 'new-group') {
      box.appendChild(el('div', 'bf-popover-title', msg.newGroupTitle))
      box.appendChild(
        this.buildInlineNameForm(
          msg.inlineNewGroupPlaceholder,
          msg.inlineSubmit,
          (name) => void this.createGroup(name)
        )
      )
      return box
    }

    if (pop.kind === 'receipt-tray') {
      if (settledCompletions.length === 0) return null
      return this.buildReceiptTrayPopover(box, snap, settledCompletions, msg)
    }

    return null
  }

  private buildReceiptTrayPopover(
    box: HTMLElement,
    snap: FleetSnapshot,
    settled: readonly FleetRecentCompletion[],
    msg: UiMessages
  ): HTMLElement {
    const coalesced = coalesceCompletionsByBot(settled)
    const unreadTotal = settled.filter((c) => c.readAt === null).length
    const trayW = Math.min(this.width - 16, this.width >= 420 ? 360 : this.width - 16)
    const maxTrayH = Math.min(280, Math.max(150, Math.floor(this.height * 0.48)))
    const pop = this.popover!
    const left = Math.max(8, Math.min(this.width - trayW - 8, Math.round(pop.anchorX - trayW / 2)))

    box.id = 'bf-receipt-tray'
    box.classList.add('bf-popover--stack', 'bf-receipt-tray')
    if (this.receiptTrayAnimateNext) {
      box.classList.add('is-entering')
      this.receiptTrayAnimateNext = false
    }
    box.setAttribute('aria-label', msg.receiptTrayAriaLabel)
    box.style.left = `${left}px`
    if (pop.openedFromTopbar) {
      box.style.top = '42px'
      box.style.bottom = 'auto'
    } else {
      const bottomOffset = Math.max(38, this.height - pop.anchorY + 6)
      box.style.top = 'auto'
      box.style.bottom = `${Math.min(this.height - 64, bottomOffset)}px`
    }
    box.style.width = `${trayW}px`
    box.style.maxWidth = `${this.width - 16}px`
    box.style.maxHeight = `${maxTrayH}px`

    const header = el('div', 'bf-receipt-tray-header')
    const trayTitle = el('span', 'bf-receipt-tray-title bf-tabular-nums')
    trayTitle.title = msg.receiptTrayTitle(settled.length)
    trayTitle.setAttribute('aria-label', msg.receiptTrayTitle(settled.length))
    trayTitle.appendChild(createCheckSvg('bf-receipt-tray-check-svg', false))
    trayTitle.appendChild(el('span', '', String(settled.length)))
    header.appendChild(trayTitle)

    const headerActions = el('div', 'bf-receipt-tray-actions')
    if (unreadTotal > 0) {
      const markAllBtn = el('button', 'bf-receipt-mark-all-btn bf-receipt-icon-btn')
      markAllBtn.type = 'button'
      markAllBtn.title = msg.receiptMarkAllRead
      markAllBtn.setAttribute('aria-label', msg.receiptMarkAllRead)
      markAllBtn.appendChild(createCheckDoubleSvg('bf-receipt-action-svg'))
      markAllBtn.addEventListener('click', (e) => {
        e.stopPropagation()
        void this.markAllCompletionsRead()
      })
      headerActions.appendChild(markAllBtn)
      const sep = el('span', 'bf-receipt-header-sep')
      sep.setAttribute('aria-hidden', 'true')
      headerActions.appendChild(sep)
    }
    const clearBtn = el('button', 'bf-receipt-clear-btn')
    clearBtn.type = 'button'
    clearBtn.title = msg.receiptClearAllAriaLabel
    clearBtn.setAttribute('aria-label', msg.receiptClearAllAriaLabel)
    clearBtn.appendChild(createTrashSvg('bf-receipt-clear-icon'))
    clearBtn.addEventListener('click', (e) => {
      e.stopPropagation()
      void this.clearCompletions()
    })
    headerActions.appendChild(clearBtn)
    header.appendChild(headerActions)
    box.appendChild(header)

    const listEl = el('div', 'bf-receipt-tray-list')
    const unreadGroups = coalesced.filter((g) => g.hasUnread)
    const readGroups = coalesced.filter((g) => !g.hasUnread)
    const nowMs = Date.now()

    const renderGroup = (grp: CoalescedBotCompletions): void => {
      listEl.appendChild(
        this.buildReceiptRow(snap, grp.latest, grp.older.length, false, nowMs, msg)
      )
      if (grp.older.length > 0 && this.expandedReceiptBotIds.has(grp.botId)) {
        for (const olderItem of grp.older) {
          listEl.appendChild(this.buildReceiptRow(snap, olderItem, 0, true, nowMs, msg))
        }
      }
    }

    for (const grp of unreadGroups) renderGroup(grp)
    for (const grp of readGroups) renderGroup(grp)

    box.appendChild(listEl)
    return box
  }

  private buildReceiptRow(
    snap: FleetSnapshot,
    item: FleetRecentCompletion,
    olderCount: number,
    isChild: boolean,
    nowMs: number,
    msg: UiMessages
  ): HTMLElement {
    const isUnread = item.readAt === null
    const isCvd = this.theme === 'cvd'
    const bot = snap.bots.find((b) => b.id === item.botId)
    const row = el(
      'div',
      `bf-receipt-row${isUnread ? ' is-unread' : ' is-read'}${isChild ? ' is-child' : ''}`
    )
    row.dataset.completionId = item.id

    if (isChild) {
      const mainBtn = el('button', 'bf-menu-item bf-receipt-main bf-receipt-main--child')
      mainBtn.type = 'button'
      const bodyCol = el('span', 'bf-receipt-row-body')
      const line1 = el('span', 'bf-receipt-row-top')
      const summaryText = item.summary || msg.receiptFallbackSummary
      const summaryEl = el('span', 'bf-receipt-row-summary bf-receipt-child-summary', summaryText)
      summaryEl.title = summaryText
      line1.appendChild(summaryEl)
      const rel = formatRelativeTime(item.completedAt, nowMs, msg)
      if (rel) {
        line1.appendChild(el('span', 'bf-receipt-row-time bf-tabular-nums', rel))
      }
      bodyCol.appendChild(line1)
      mainBtn.appendChild(bodyCol)
      mainBtn.addEventListener('click', () => {
        if (hasActiveTextSelection()) return
        void this.focusCompletion(item.id)
      })
      row.appendChild(mainBtn)

      if (item.prLink) {
        const subBar = el('div', 'bf-receipt-row-chips bf-receipt-row-chips--child')
        const prUrl = item.prLink.url
        const prBtn = el('button', 'bf-pr-chip bf-receipt-pr-chip', `${item.prLink.label} ↗`)
        prBtn.type = 'button'
        prBtn.addEventListener('click', (e) => {
          e.stopPropagation()
          void this.markCompletionRead({ id: item.id })
          this.openExternalPr(prUrl)
        })
        subBar.appendChild(prBtn)
        row.appendChild(subBar)
      }

      const actions = el('div', 'bf-receipt-row-actions bf-receipt-row-actions--child')
      const dismissBtn = el('button', 'bf-receipt-act-btn bf-receipt-dismiss-btn', '×')
      dismissBtn.type = 'button'
      dismissBtn.title = msg.receiptDismissAriaLabel(item.botName)
      dismissBtn.setAttribute('aria-label', msg.receiptDismissAriaLabel(item.botName))
      dismissBtn.addEventListener('click', (e) => {
        e.stopPropagation()
        void this.dismissCompletion(item.id)
      })
      actions.appendChild(dismissBtn)
      row.appendChild(actions)
      return row
    }

    const mainBtn = el('button', 'bf-menu-item bf-receipt-main')
    mainBtn.type = 'button'

    const leftWrap = el('span', 'bf-receipt-row-left')
    const avWrap = el('span', 'bf-receipt-av-wrap')
    if (this.theme !== 'terminal') {
      const av = el('span', 'bf-receipt-row-av')
      if (bot) {
        av.dataset.avatarBot = bot.id
        this.populateAvatarSlot(av, bot)
      } else {
        av.textContent = computeInitials(item.botName)
        av.style.background = pickColor(item.botId)
      }
      avWrap.appendChild(av)
    }
    if (!isCvd) {
      const statusDot = el(
        'span',
        `bf-receipt-status-dot${isUnread ? ' is-unread' : ' is-read'}`,
        this.theme === 'terminal' ? '✓' : ''
      )
      statusDot.setAttribute('aria-hidden', 'true')
      avWrap.appendChild(statusDot)
    }
    leftWrap.appendChild(avWrap)
    mainBtn.appendChild(leftWrap)

    const bodyCol = el('span', 'bf-receipt-row-body')
    const line1 = el('span', 'bf-receipt-row-top')
    const nameWrap = el('span', 'bf-receipt-row-name-wrap')
    if (isCvd) {
      const inlineCheck = el(
        'span',
        `bf-receipt-cvd-check${isUnread ? ' is-unread' : ' is-read'}`,
        '✓'
      )
      inlineCheck.setAttribute('aria-hidden', 'true')
      nameWrap.appendChild(inlineCheck)
    }
    nameWrap.appendChild(el('span', 'bf-receipt-row-name', item.botName))
    if (isCvd && isUnread) {
      nameWrap.appendChild(el('span', 'bf-receipt-cvd-new', msg.receiptNewBadge))
    }
    line1.appendChild(nameWrap)
    const rel = formatRelativeTime(item.completedAt, nowMs, msg)
    if (rel) {
      line1.appendChild(el('span', 'bf-receipt-row-time bf-tabular-nums', rel))
    }
    bodyCol.appendChild(line1)

    const summaryText = item.summary || msg.receiptFallbackSummary
    const summaryEl = el('span', 'bf-receipt-row-summary', summaryText)
    summaryEl.title = summaryText
    bodyCol.appendChild(summaryEl)
    mainBtn.appendChild(bodyCol)

    mainBtn.addEventListener('click', () => {
      if (hasActiveTextSelection()) return
      void this.focusCompletion(item.id)
    })
    row.appendChild(mainBtn)

    if (item.prLink || olderCount > 0) {
      const subBar = el('div', 'bf-receipt-row-chips')
      if (item.prLink) {
        const prUrl = item.prLink.url
        const prBtn = el('button', 'bf-pr-chip bf-receipt-pr-chip', `${item.prLink.label} ↗`)
        prBtn.type = 'button'
        prBtn.addEventListener('click', (e) => {
          e.stopPropagation()
          void this.markCompletionRead({ id: item.id })
          this.openExternalPr(prUrl)
        })
        subBar.appendChild(prBtn)
      }
      if (olderCount > 0) {
        const expanded = this.expandedReceiptBotIds.has(item.botId)
        const expBtn = el(
          'button',
          'bf-receipt-coalesce-btn bf-tabular-nums',
          expanded ? '−' : `+${olderCount}`
        )
        expBtn.type = 'button'
        expBtn.setAttribute('aria-expanded', String(expanded))
        expBtn.title = expanded
          ? msg.receiptCollapseMoreTooltip
          : msg.receiptExpandMoreTooltip(olderCount)
        expBtn.addEventListener('click', (e) => {
          e.stopPropagation()
          if (expanded) {
            this.expandedReceiptBotIds.delete(item.botId)
          } else {
            this.expandedReceiptBotIds.add(item.botId)
          }
          this.render()
        })
        subBar.appendChild(expBtn)
      }
      row.appendChild(subBar)
    }

    const actions = el('div', 'bf-receipt-row-actions')
    if (bot) {
      const detailBtn = el('button', 'bf-receipt-act-btn bf-receipt-detail-btn')
      detailBtn.type = 'button'
      detailBtn.title = msg.receiptDetailTooltip
      detailBtn.setAttribute('aria-label', `${item.botName} · ${msg.receiptDetailTooltip}`)
      detailBtn.appendChild(createWindowsStackSvg('bf-receipt-detail-svg'))
      detailBtn.addEventListener('click', (e) => {
        e.stopPropagation()
        this.popover = null
        this.render()
        const originEl =
          this.contentHost.querySelector<HTMLElement>(
            `[data-open-drawer="${escapeCssAttrValue(bot.id)}"]`
          ) ?? this.contentHost.querySelector<HTMLElement>('[data-more-menu="1"]')
        this.openBotDetail(bot, originEl, { initialTab: 'tasks' })
      })
      actions.appendChild(detailBtn)
    }
    const dismissBtn = el('button', 'bf-receipt-act-btn bf-receipt-dismiss-btn', '×')
    dismissBtn.type = 'button'
    dismissBtn.title = msg.receiptDismissAriaLabel(item.botName)
    dismissBtn.setAttribute('aria-label', msg.receiptDismissAriaLabel(item.botName))
    dismissBtn.addEventListener('click', (e) => {
      e.stopPropagation()
      void this.dismissCompletion(item.id)
    })
    actions.appendChild(dismissBtn)
    row.appendChild(actions)

    return row
  }

  private buildInlineNameForm(
    placeholder: string,
    submitLabel: string,
    onSubmit: (value: string) => void,
    initialValue = ''
  ): HTMLElement {
    const form = el('form', 'bf-inline-form')
    const input = el('input', 'bf-inline-input')
    input.type = 'text'
    input.placeholder = placeholder
    input.value = this.popover?.draftValue ?? initialValue
    input.maxLength = 32
    input.addEventListener('input', () => {
      if (this.popover) this.popover.draftValue = input.value
    })

    const okBtn = el('button', 'bf-btn', submitLabel)
    okBtn.type = 'submit'
    form.addEventListener('submit', (e) => {
      e.preventDefault()
      const val = input.value.trim()
      if (val) onSubmit(val)
    })
    form.appendChild(input)
    form.appendChild(okBtn)
    return form
  }

  private buildStoreFromSnapshot(snap: FleetSnapshot): FleetGroupsStoreV1 {
    const assignments: FleetGroupsStoreV1['assignments'] = {}
    for (const bot of snap.bots) {
      assignments[bot.id] = { groupId: bot.groupId, locked: bot.groupLocked }
    }
    return {
      version: 1,
      groups: snap.groups.map((g) => ({ ...g })),
      assignments,
      autoBannerDismissed: !snap.autoBannerVisible,
      expandedGroupId: snap.expandedGroupId
    }
  }

  private formatAiGroupError(code: GroupSuggestionErrorCode, msg: UiMessages): string {
    switch (code) {
      case 'missing_groups':
        return msg.aiGroupErrMissingGroups
      case 'no_valid_groups':
        return msg.aiGroupErrNoValidGroups
      case 'no_matching_bots':
        return msg.aiGroupErrNoMatchingBots
      case 'invalid_json':
      case 'empty_input':
      default:
        return msg.aiGroupErrInvalidJson
    }
  }

  private buildAiGroupSheet(
    snap: FleetSnapshot,
    locale: LocaleCode,
    msg: UiMessages
  ): HTMLElement {
    const backdrop = el('div', 'bf-ai-group-backdrop')
    backdrop.addEventListener('click', (e) => {
      if (e.target === backdrop) {
        this.resetAiGroupState()
        this.render()
        this.restoreOverlayFocus()
      }
    })

    const sheet = el('div', 'bf-ai-group-sheet')
    sheet.setAttribute('role', 'dialog')
    sheet.setAttribute('aria-modal', 'true')
    sheet.setAttribute('aria-label', msg.aiGroupTitle)
    sheet.addEventListener('click', (e) => e.stopPropagation())

    const safePrompt = buildGroupingSuggestionPrompt(snap.bots, locale)
    const currentStore = this.buildStoreFromSnapshot(snap)
    const botById = new Map(snap.bots.map((b) => [b.id, b]))
    const lockedCount = snap.bots.filter((b) => b.groupLocked).length

    // Header
    const head = el('div', 'bf-ai-group-head')
    const headLead = el('div', 'bf-ai-group-head-lead')
    headLead.appendChild(createSparkleSvg('bf-ai-head-svg'))
    headLead.appendChild(el('span', 'bf-ai-group-title', msg.aiGroupTitle))
    headLead.appendChild(el('span', 'bf-ai-count-pill bf-tabular-nums', String(snap.bots.length)))
    head.appendChild(headLead)

    const closeBtn = el('button', 'bf-icon-btn bf-ai-close-btn', '×')
    closeBtn.type = 'button'
    closeBtn.dataset.aiGroupClose = '1'
    closeBtn.title = msg.detailCloseTooltip
    closeBtn.setAttribute('aria-label', msg.aiGroupCancel)
    closeBtn.addEventListener('click', () => {
      this.resetAiGroupState()
      this.render()
      this.restoreOverlayFocus()
    })
    head.appendChild(closeBtn)
    sheet.appendChild(head)

    // Body
    const body = el('div', 'bf-ai-group-body')

    // Step 1: Copy safe prompt + inspect toggle + fallback readonly textarea
    const step1Row = el('div', 'bf-ai-step-row')
    step1Row.appendChild(el('span', 'bf-ai-step-num bf-tabular-nums', '1'))

    const copyBtn = el(
      'button',
      `bf-btn bf-ai-copy-btn${this.aiGroupCopyStatus === 'copied' ? ' is-copied' : ''}`
    )
    copyBtn.type = 'button'
    copyBtn.dataset.aiGroupCopy = '1'
    const renderCopyBtnContents = () => {
      const isCopied = this.aiGroupCopyStatus === 'copied'
      copyBtn.classList.toggle('is-copied', isCopied)
      copyBtn.replaceChildren(
        isCopied ? createCheckSvg('bf-ai-btn-svg', false) : createCopySvg('bf-ai-btn-svg'),
        el('span', '', isCopied ? msg.aiGroupCopied : msg.aiGroupCopyPrompt)
      )
    }
    renderCopyBtnContents()

    const inspectBtn = el('button', 'bf-icon-btn bf-ai-inspect-btn', '</>')
    inspectBtn.type = 'button'
    inspectBtn.dataset.aiGroupTogglePrompt = '1'
    inspectBtn.title = msg.aiGroupInspectPrompt
    inspectBtn.setAttribute('aria-label', msg.aiGroupInspectPrompt)
    inspectBtn.setAttribute('aria-expanded', String(this.aiGroupPromptExpanded))

    const fallbackHint = el('span', 'bf-ai-copy-hint', msg.aiGroupCopyFallbackHint)
    fallbackHint.hidden = this.aiGroupCopyStatus !== 'fallback'

    const promptWrap = el('div', 'bf-ai-prompt-wrap')
    const renderPromptBox = (autoSelect = false) => {
      const open = this.aiGroupPromptExpanded || this.aiGroupCopyStatus === 'fallback'
      inspectBtn.setAttribute('aria-expanded', String(open))
      fallbackHint.hidden = this.aiGroupCopyStatus !== 'fallback'
      if (!open) {
        promptWrap.replaceChildren()
        return
      }
      let box = promptWrap.querySelector<HTMLTextAreaElement>('.bf-ai-prompt-box')
      if (!box) {
        box = el('textarea', 'bf-ai-prompt-box')
        box.readOnly = true
        box.rows = 4
        box.value = safePrompt
        box.setAttribute('aria-label', msg.aiGroupInspectPrompt)
        promptWrap.replaceChildren(box)
      }
      if (autoSelect) {
        box.focus()
        if (typeof box.select === 'function') box.select()
      }
    }

    copyBtn.addEventListener('click', () => {
      const triggerFallback = () => {
        this.aiGroupCopyStatus = 'fallback'
        this.aiGroupPromptExpanded = true
        renderCopyBtnContents()
        renderPromptBox(true)
      }
      const clip = typeof navigator !== 'undefined' ? navigator.clipboard : undefined
      if (!clip || typeof clip.writeText !== 'function') {
        triggerFallback()
        return
      }
      void clip.writeText(safePrompt).then(
        () => {
          this.aiGroupCopyStatus = 'copied'
          renderCopyBtnContents()
          fallbackHint.hidden = true
          if (this.aiGroupCopyTimer !== null) clearTimeout(this.aiGroupCopyTimer)
          this.aiGroupCopyTimer = setTimeout(() => {
            this.aiGroupCopyTimer = null
            if (this.aiGroupCopyStatus === 'copied') {
              this.aiGroupCopyStatus = 'idle'
              renderCopyBtnContents()
            }
          }, 2000)
        },
        () => {
          triggerFallback()
        }
      )
    })

    inspectBtn.addEventListener('click', () => {
      this.aiGroupPromptExpanded = !this.aiGroupPromptExpanded
      if (!this.aiGroupPromptExpanded && this.aiGroupCopyStatus === 'fallback') {
        this.aiGroupCopyStatus = 'idle'
      }
      renderPromptBox(false)
    })

    step1Row.appendChild(copyBtn)
    step1Row.appendChild(inspectBtn)
    step1Row.appendChild(fallbackHint)
    body.appendChild(step1Row)
    renderPromptBox(false)
    body.appendChild(promptWrap)

    // Step 2: Paste box + keep-locked toggle + live deterministic preview
    const step2Row = el('div', 'bf-ai-step-row bf-ai-step-row--paste')
    step2Row.appendChild(el('span', 'bf-ai-step-num bf-tabular-nums', '2'))

    let latestParsed: ParseGroupSuggestionResult | null = null
    const previewHost = el('div', 'bf-ai-preview-host')
    const pasteInput = el('textarea', 'bf-ai-paste-input')
    pasteInput.rows = 4
    pasteInput.placeholder = msg.aiGroupPastePlaceholder
    pasteInput.value = this.aiGroupDraftText
    pasteInput.dataset.aiGroupPaste = '1'
    pasteInput.setAttribute('aria-label', msg.aiGroupPastePlaceholder)

    const applyBtn = el('button', 'bf-btn is-active bf-ai-apply-btn')
    applyBtn.type = 'button'
    applyBtn.dataset.aiGroupApply = '1'
    applyBtn.appendChild(createCheckSvg('bf-ai-btn-svg', false))
    applyBtn.appendChild(el('span', '', msg.aiGroupApply))

    const updatePreview = () => {
      const trimmed = this.aiGroupDraftText.trim()
      if (!trimmed) {
        latestParsed = null
        applyBtn.disabled = true
        pasteInput.removeAttribute('aria-invalid')
        pasteInput.removeAttribute('aria-describedby')
        pasteInput.classList.remove('is-invalid')
        previewHost.replaceChildren()
        return
      }
      const parsed = parseGroupSuggestionJson(this.aiGroupDraftText, snap.bots, currentStore, {
        respectLocked: this.aiGroupRespectLocked
      })
      latestParsed = parsed

      if (!parsed.ok) {
        applyBtn.disabled = true
        pasteInput.setAttribute('aria-invalid', 'true')
        pasteInput.setAttribute('aria-describedby', 'bf-ai-paste-error')
        pasteInput.classList.add('is-invalid')
        const errBar = el('div', 'bf-ai-status bf-ai-status--error')
        errBar.id = 'bf-ai-paste-error'
        errBar.setAttribute('role', 'alert')
        errBar.appendChild(createAlertTriangleSvg('bf-ai-status-svg'))
        errBar.appendChild(el('span', '', this.formatAiGroupError(parsed.errorCode, msg)))
        previewHost.replaceChildren(errBar)
        return
      }

      pasteInput.setAttribute('aria-invalid', 'false')
      pasteInput.removeAttribute('aria-describedby')
      pasteInput.classList.remove('is-invalid')
      applyBtn.disabled = this.aiGroupSubmitting
      const previewApply = applyGroupSuggestion(currentStore, parsed.suggestion, snap.bots, {
        respectLocked: this.aiGroupRespectLocked
      })

      const frag = document.createDocumentFragment()
      const okBar = el('div', 'bf-ai-status bf-ai-status--ok bf-tabular-nums')
      okBar.appendChild(createCheckSvg('bf-ai-status-svg', false))
      okBar.appendChild(
        el(
          'span',
          '',
          msg.aiGroupPreviewSummary(
            previewApply.stats.groupCount,
            previewApply.stats.movedCount
          )
        )
      )
      frag.appendChild(okBar)

      const list = el('div', 'bf-ai-preview')
      for (const grp of parsed.suggestion.groups) {
        const card = el('div', 'bf-ai-preview-group')
        const grpHead = el('div', 'bf-ai-preview-group-head')
        grpHead.appendChild(el('span', 'bf-ai-preview-group-name', grp.name))
        const total = grp.botIds.length + grp.lockedBotIds.length
        grpHead.appendChild(el('span', 'bf-ai-count-pill bf-tabular-nums', String(total)))
        card.appendChild(grpHead)

        const members = el('div', 'bf-ai-preview-members')
        for (const bid of grp.lockedBotIds) {
          const chip = el('span', 'bf-ai-member-chip is-locked')
          chip.appendChild(createLockSvg('bf-ai-lock-svg'))
          chip.appendChild(el('span', '', botById.get(bid)?.name ?? bid))
          members.appendChild(chip)
        }
        for (const bid of grp.botIds) {
          members.appendChild(el('span', 'bf-ai-member-chip', botById.get(bid)?.name ?? bid))
        }
        card.appendChild(members)
        list.appendChild(card)
      }

      const lockedUncatIds = this.aiGroupRespectLocked
        ? snap.bots
            .filter((b) => b.groupLocked && b.groupId === UNCATEGORIZED_GROUP_ID)
            .map((b) => b.id)
        : []
      const allUncatCount = parsed.suggestion.uncategorizedBotIds.length + lockedUncatIds.length
      if (allUncatCount > 0) {
        const uncatCard = el('div', 'bf-ai-preview-group bf-ai-preview-group--uncat')
        const uHead = el('div', 'bf-ai-preview-group-head')
        uHead.appendChild(el('span', 'bf-ai-preview-group-name', msg.defaultGroupUncategorized))
        uHead.appendChild(el('span', 'bf-ai-count-pill bf-tabular-nums', String(allUncatCount)))
        uncatCard.appendChild(uHead)
        const uMembers = el('div', 'bf-ai-preview-members')
        for (const bid of lockedUncatIds) {
          const chip = el('span', 'bf-ai-member-chip is-locked')
          chip.appendChild(createLockSvg('bf-ai-lock-svg'))
          chip.appendChild(el('span', '', botById.get(bid)?.name ?? bid))
          uMembers.appendChild(chip)
        }
        for (const bid of parsed.suggestion.uncategorizedBotIds) {
          uMembers.appendChild(el('span', 'bf-ai-member-chip', botById.get(bid)?.name ?? bid))
        }
        uncatCard.appendChild(uMembers)
        list.appendChild(uncatCard)
      }

      frag.appendChild(list)
      previewHost.replaceChildren(frag)
    }

    if (lockedCount > 0) {
      const lockToggle = el('label', 'bf-ai-lock-toggle')
      const checkbox = el('input', 'bf-ai-lock-checkbox')
      checkbox.type = 'checkbox'
      checkbox.checked = this.aiGroupRespectLocked
      checkbox.dataset.aiGroupKeepLocked = '1'
      checkbox.addEventListener('change', () => {
        this.aiGroupRespectLocked = checkbox.checked
        updatePreview()
      })
      lockToggle.appendChild(checkbox)
      lockToggle.appendChild(createLockSvg('bf-ai-lock-svg'))
      lockToggle.appendChild(el('span', '', msg.aiGroupKeepLocked(lockedCount)))
      step2Row.appendChild(lockToggle)
    }
    body.appendChild(step2Row)

    pasteInput.addEventListener('input', () => {
      this.aiGroupDraftText = pasteInput.value
      updatePreview()
    })
    body.appendChild(pasteInput)
    body.appendChild(previewHost)
    sheet.appendChild(body)

    // Footer: Cancel + Apply
    const foot = el('div', 'bf-ai-group-foot')
    const cancelBtn = el('button', 'bf-btn', msg.aiGroupCancel)
    cancelBtn.type = 'button'
    cancelBtn.dataset.aiGroupCancel = '1'
    cancelBtn.addEventListener('click', () => {
      this.resetAiGroupState()
      this.render()
      this.restoreOverlayFocus()
    })

    applyBtn.addEventListener('click', () => {
      if (!latestParsed || !latestParsed.ok || this.aiGroupSubmitting) return
      this.aiGroupSubmitting = true
      applyBtn.disabled = true
      const payloadGroups = latestParsed.suggestion.groups.map((g) => ({
        name: g.name,
        botIds: [...g.botIds, ...g.lockedBotIds]
      }))
      const respectLocked = this.aiGroupRespectLocked
      void orca.plugin
        .request('fleet.applyGroupSuggestion', {
          groups: payloadGroups,
          respectLocked
        })
        .then(
          (res) => {
            this.aiGroupSubmitting = false
            if (res.ok) {
              this.snapshot = res.snapshot
              this.resetAiGroupState()
              const gCount = res.stats?.groupCount ?? payloadGroups.length
              const mCount = res.stats?.movedCount ?? 0
              this.showUndoToast(msg.toastAiGroupApplied(gCount, mCount), res.undoToken)
            } else {
              applyBtn.disabled = false
              const errBar = el('div', 'bf-ai-status bf-ai-status--error')
              errBar.setAttribute('role', 'alert')
              errBar.appendChild(createAlertTriangleSvg('bf-ai-status-svg'))
              errBar.appendChild(
                el('span', '', this.formatAiGroupError(res.errorCode ?? 'invalid_json', msg))
              )
              previewHost.replaceChildren(errBar)
            }
          },
          () => {
            this.aiGroupSubmitting = false
            applyBtn.disabled = false
          }
        )
    })

    updatePreview()
    foot.appendChild(cancelBtn)
    foot.appendChild(applyBtn)
    sheet.appendChild(foot)

    backdrop.appendChild(sheet)
    return backdrop
  }

  private buildUndoToast(undo: UndoState, msg: UiMessages): HTMLElement {
    const toast = el('div', 'bf-toast')
    toast.setAttribute('role', 'status')
    toast.appendChild(el('span', '', undo.message))
    if (undo.previousStore || undo.previousCompletionsStore) {
      const btn = el('button', 'bf-toast-undo', msg.toastUndo)
      btn.type = 'button'
      btn.addEventListener('click', () => void this.runUndo())
      toast.appendChild(btn)
    }
    return toast
  }
}

if (typeof document !== 'undefined') {
  const root = document.getElementById('app')
  if (root) {
    const app = new BotFleetApp(root)
    app.init()
  }
}
