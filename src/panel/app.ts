import type {} from 'orca/frame'
import {
  type AvatarPayload,
  type FleetBotNode,
  type FleetNeedsYouItem,
  type FleetPatch,
  type FleetRecentCompletion,
  type FleetRecentCompletionsStoreV1,
  type FleetSnapshot,
  type FleetTheme,
  type FleetWorkerNode,
  type FocusResult,
  JUST_FINISHED_FADE_WINDOW_MS,
  JUST_FINISHED_TTL_MS,
  isBotActiveState,
  isSafeExternalUrl,
  validateFleetTheme
} from '../protocol.ts'
import {
  type LocaleCode,
  type UiMessages,
  getMessages,
  resolveHostLocale
} from './i18n.ts'
import {
  createAlertTriangleSvg,
  createBellSvg,
  createCheckSvg,
  createGearSvg,
  createHourglassSvg,
  createLiquidGlassDefsSvg,
  createPlannedSvg,
  createStandbyIconSvg,
  createThemeIconSvg,
  svgEl
} from './svg-icons.ts'
import { CardDetailController, hasActiveTextSelection } from './card-detail.ts'
import { type SquadGraph, buildSquadGraph } from './squad-graph.ts'
import { UnifiedFlowStageController } from './unified-flow-stage.ts'
import { NeedsYouReplyStore } from './needs-you-reply.ts'
import { pinyinMatch } from './pinyin.ts'

const SKELETON_DELAY_MS = 180
const SKELETON_MIN_HOLD_MS = 300
const HEARTBEAT_MS = 15_000
const UNDO_TOAST_MS = 6_000

interface UndoState {
  message: string
  previousCompletionsStore?: FleetRecentCompletionsStoreV1
  previousCompletions?: FleetRecentCompletion[]
  timer: ReturnType<typeof setTimeout>
}

interface PopoverState {
  kind: 'more-menu'
  anchorX: number
  anchorY: number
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
 * Pure helper computing ms remaining before a `just_finished` item enters its smooth fade-out window.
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
 * Search matches Bot name, specialty, active worker name/taskTitle,
 * AND needsYouItems[].title & needsYouItems[].question,
 * as plain text or as Hanyu Pinyin (full, initials, Simplified or Traditional).
 */
export function filterSearchBots(
  bots: readonly FleetBotNode[],
  rawQuery: string
): FleetBotNode[] {
  const q = rawQuery.trim().toLowerCase()
  if (!q) return [...bots]
  const hit = (text: string | null | undefined): boolean =>
    text != null && (text.toLowerCase().includes(q) || pinyinMatch(text, q))
  return bots.filter((b) => {
    if (hit(b.name)) return true
    if (hit(b.specialty)) return true
    if (b.needsYouItems.some((ny) => hit(ny.title) || hit(ny.question))) {
      return true
    }
    return b.workers.some((w) => hit(w.name) || hit(w.taskTitle))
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

function getThemeLabel(theme: FleetTheme, msg: UiMessages): string {
  switch (theme) {
    case 'glass-light':
      return msg.themeGlassLight
    case 'glass-dark':
      return msg.themeGlassDark
    case 'terminal':
      return msg.themeTerminal
    case 'cvd':
      return msg.themeCvdFull
    default:
      return msg.themeFollow
  }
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
        onFocusIndexChange?.(items.length - 1)
        buttons[items.length - 1]?.focus()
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

export interface BotFleetAppOptions {
  now?: () => Date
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
  private readonly unifiedFlowStage: UnifiedFlowStageController
  private readonly nyReplyStore: NeedsYouReplyStore
  private snapshot: FleetSnapshot | null = null
  private latestSquadGraph: SquadGraph = buildSquadGraph([])
  private loading = true
  private showSkeleton = false
  private skeletonShownAt = 0
  private skeletonDelayTimer: ReturnType<typeof setTimeout> | null = null
  private skeletonHoldTimer: ReturnType<typeof setTimeout> | null = null

  private width = 380
  private height = 640
  private searchOpen = false
  private searchQuery = ''
  private theme: FleetTheme = 'follow'
  private popover: PopoverState | null = null
  private popoverNeedsFocus = false
  private undoState: UndoState | null = null
  private returnFocusEl: HTMLElement | null = null
  private returnFocusSelector: string | null = null

  private avatarCache = new Map<string, { requestedKey: string | null; payload: AvatarPayload }>()
  private avatarInFlight = new Set<string>()
  private openChatsCountCache = new Map<string, number>()

  private heartbeatTimer: ReturnType<typeof setInterval> | null = null
  private renderRaf: number | null = null
  private lastRenderedLocale: LocaleCode | null = null
  private lastAnnouncedSearchCount: number | null = null
  private lgDefsSvg: SVGSVGElement | null = null
  private deferredRenderPending = false
  private isPointerDown = false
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

    this.unifiedFlowStage = new UnifiedFlowStageController(this.stageHost, {
      populateAvatarSlot: (slot, bot) => this.populateAvatarSlot(slot, bot),
      fetchStateHistory: () => orca.plugin.request('fleet.stateHistory', undefined),
      fetchKanbanData: (input) => orca.plugin.request('fleet.kanbanData', input),
      fetchFlowSplitRatio: () => orca.plugin.request('fleet.getFlowSplitRatio', undefined),
      persistFlowSplitRatio: (ratio) =>
        orca.plugin.request('fleet.setFlowSplitRatio', { ratio }),
      fetchBotChats: (botId) =>
        orca.plugin.request('fleet.botChats', { botId, includeClosed: false }),
      onFocusBot: (bot) => {
        void this.focusBot(bot)
      },
      onFocusBotChat: (botId, chatId) => {
        void this.focusBotChat(botId, chatId)
      },
      onFocusWorker: (botId, workerId) => {
        void this.focusWorker(botId, workerId)
      },
      onFocusNeedsYou: (botId, itemUid, chatId) => {
        void this.focusNeedsYou(botId, itemUid, chatId)
      },
      onFocusPeerCollab: (helperBotId, targetChatId, topicShort) => {
        void this.focusPeerCollab(helperBotId, targetChatId, topicShort)
      },
      onFocusCompletion: (completionId) => {
        void this.focusCompletion(completionId)
      },
      onMarkAllCompletionsRead: () => {
        void this.markAllCompletionsRead()
      },
      onOpenBotDetail: (bot, originEl, options) => this.openBotDetail(bot, originEl, options),
      onWhisperStateChanged: () => this.refreshTopbarWhisper(),
      nyReplyStore: this.nyReplyStore,
      now: () => this.nowProvider().getTime()
    })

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
        this.unifiedFlowStage.invalidateBotIdleChats(botId)
        if (this.openChatsCountCache.get(botId) !== openTotal) {
          this.openChatsCountCache.set(botId, openTotal)
          this.scheduleRender()
        }
      },
      findOriginCardElement: (botId) => {
        const escaped = escapeCssAttrValue(botId)
        return (
          this.stageHost.querySelector<HTMLElement>(`[data-flow-open-detail="${escaped}"]`) ??
          this.stageHost.querySelector<HTMLElement>(`[data-flow-bot-id="${escaped}"]`) ??
          this.stageHost.querySelector<HTMLElement>(`[data-flow-idle-bot="${escaped}"]`)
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
    this.cardDetail.dispose()
    this.nyReplyStore.dispose()
    this.unifiedFlowStage.dispose()
    if (this.undoState) {
      clearTimeout(this.undoState.timer)
      this.undoState = null
    }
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
    return false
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
      const next = this.syncLocale()
      if (this.lastRenderedLocale && this.lastRenderedLocale !== next) {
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
      if (document.visibilityState === 'hidden') {
        this.unifiedFlowStage.setHidden(true)
        void orca.plugin.request('fleet.ping', { visible: false }).catch(() => {})
      } else {
        this.unifiedFlowStage.setHidden(false)
        syncLocaleIfChanged()
        void orca.plugin
          .request('fleet.connect', { visible: true })
          .then((snap) => {
            const prevBots = this.snapshot?.bots
            this.snapshot = snap
            this.syncOpenChatsCountCacheFromSnapshot(prevBots, snap.bots)
            this.nyReplyStore.syncWithBots(snap.bots)
            this.applyThemeToDocument(snap.theme)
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
      this.destroy()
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

    const openDetailBotId = this.cardDetail.getOpenBotId()
    const prevOpenDetailBot = openDetailBotId
      ? this.snapshot.bots.find((b) => b.id === openDetailBotId)
      : undefined
    const prevRecentCompletions = this.snapshot.recentCompletions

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
    const nextTheme = patch.theme ? validateFleetTheme(patch.theme) : this.snapshot.theme
    if (patch.theme && nextTheme !== this.theme) {
      this.applyThemeToDocument(nextTheme)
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
      viewMode: 'deck'
    }
    this.nyReplyStore.syncWithBots(this.snapshot.bots)

    if (announcedBot) {
      const { msg } = this.getMsg()
      this.announce(msg.liveNewNeedsYou(announcedBot.name, announcedBot.count))
    }

    if (openDetailBotId) {
      const nextOpenDetailBot = botMap.get(openDetailBotId) ?? null
      const openBotRemoved = patch.removedBotIds.includes(openDetailBotId)
      const openBotUpdated = patch.updatedBots.some((b) => b.id === openDetailBotId)
      const relatedPeerIds = new Set<string>()
      for (const e of prevOpenDetailBot?.peerEdges ?? []) relatedPeerIds.add(e.peerBotId)
      for (const e of nextOpenDetailBot?.peerEdges ?? []) relatedPeerIds.add(e.peerBotId)
      const relatedPeerTouched =
        patch.removedBotIds.some((id) => relatedPeerIds.has(id)) ||
        patch.updatedBots.some(
          (b) =>
            relatedPeerIds.has(b.id) ||
            b.peerEdges.some((e) => e.peerBotId === openDetailBotId)
        )
      let completionsTouched = false
      if (patch.recentCompletions !== undefined) {
        const prevForBot = (prevRecentCompletions ?? []).filter((c) => c.botId === openDetailBotId)
        const nextForBot = patch.recentCompletions.filter((c) => c.botId === openDetailBotId)
        completionsTouched = JSON.stringify(prevForBot) !== JSON.stringify(nextForBot)
      }
      if (openBotRemoved || openBotUpdated || relatedPeerTouched || completionsTouched) {
        this.cardDetail.onBotPatched(nextOpenDetailBot)
      }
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
      if (e.key === 'Escape') {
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
        if (this.unifiedFlowStage.handleEscape()) {
          return
        }
      }

      if (e.key === '/' && !this.searchOpen && !this.isTextInputActive()) {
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
        !target.closest('[data-more-menu="1"]')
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
      previousCompletionsStore: completionsUndo?.previousCompletionsStore,
      previousCompletions: completionsUndo?.previousCompletions,
      timer
    }
    this.render()
  }

  private async runUndo(): Promise<void> {
    if (!this.undoState) return
    const { previousCompletionsStore, previousCompletions } = this.undoState
    clearTimeout(this.undoState.timer)
    this.undoState = null
    this.render()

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

  private async focusCompletion(id: string): Promise<FocusResult> {
    // Single-item read precision: mark ONLY the clicked completion `id` read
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

  private refreshTopbarWhisper(): void {
    if (!this.snapshot) return
    const { msg } = this.getMsg()
    const existing = this.topbarHost.querySelector<HTMLElement>('.bf-whisper-anchor')
    const activeEl = document.activeElement
    const hadFocus = Boolean(existing && activeEl && existing.contains(activeEl))
    const next = this.unifiedFlowStage.buildWhisperElement(this.snapshot.bots, msg)
    if (existing && existing.parentElement) {
      existing.parentElement.replaceChild(next, existing)
    } else {
      const topbar = this.topbarHost.querySelector<HTMLElement>('.bf-topbar')
      const right = topbar?.querySelector<HTMLElement>('.bf-topbar-right') ?? null
      if (topbar) {
        topbar.insertBefore(next, right)
      }
    }
    if (hadFocus) {
      next.querySelector<HTMLElement>('[data-flow-whisper="1"]')?.focus?.()
    }
  }

  render(): void {
    const { locale, msg } = this.getMsg()
    this.lastRenderedLocale = locale
    this.root.classList.toggle('is-organize', false)
    this.root.classList.toggle('is-wide', this.width >= 560)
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
      this.unifiedFlowStage.setHidden(true)
      this.deckHost.hidden = false
      this.deckHost.replaceChildren(errBox)
      return
    }

    const snap = this.snapshot
    this.latestSquadGraph = buildSquadGraph(snap.bots, this.nowProvider().getTime())

    const settledCompletions = snap.recentCompletions ?? []
    this.root.classList.toggle('is-unified-flow-view', true)
    this.root.classList.toggle('has-receipt-dock', false)

    this.topbarHost.replaceChildren(this.buildTopbar(snap, msg))

    this.deckHost.hidden = true
    this.stageHost.hidden = false
    this.unifiedFlowStage.setHidden(
      typeof document !== 'undefined' && document.visibilityState === 'hidden'
    )
    this.unifiedFlowStage.update({
      bots: snap.bots,
      recentCompletions: settledCompletions,
      generatedAt: snap.generatedAt,
      seq: snap.seq,
      width: this.width,
      height: this.height,
      locale,
      msg
    })

    const overlayFrag = document.createDocumentFragment()
    if (this.searchOpen) {
      overlayFrag.appendChild(this.buildSearchOverlay(snap, msg))
    }

    if (this.popover && this.popover.kind === 'more-menu') {
      const popEl = this.buildPopover(msg)
      if (popEl) overlayFrag.appendChild(popEl)
    }

    if (this.undoState) {
      overlayFrag.appendChild(this.buildUndoToast(this.undoState, msg))
    }

    this.overlayHost.replaceChildren(overlayFrag)

    this.cardDetail.syncGhostSlot()

    if (this.searchOpen) {
      const input = this.overlayHost.querySelector<HTMLInputElement>('.bf-search-input')
      input?.focus()
    } else if (this.popover && this.popoverNeedsFocus) {
      this.popoverNeedsFocus = false
      const firstItem = this.overlayHost.querySelector<HTMLElement>(
        '.bf-popover .bf-menu-item:not([disabled]), .bf-popover .bf-theme-item:not([disabled])'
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
    this.deckHost.hidden = false
    this.deckHost.replaceChildren(skel)
  }

  private buildTopbar(snap: FleetSnapshot, msg: UiMessages): HTMLElement {
    const bar = el('header', 'bf-topbar')
    const left = el('div', 'bf-topbar-left')
    const right = el('div', 'bf-topbar-right')

    const brand = el('span', 'bf-brand')
    const dot = el('span', 'bf-brand-dot')
    dot.setAttribute('aria-hidden', 'true')
    brand.appendChild(dot)
    brand.appendChild(el('span', '', 'Bot Fleet'))
    left.appendChild(brand)

    // Whisper transition pill sits beside right tools without inflating .bf-topbar-right button count
    const whisper = this.unifiedFlowStage.buildWhisperElement(snap.bots, msg)

    // Right side: STRICTLY 2 icon buttons ([Search] and [⋯])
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
    const themeName = getThemeLabel(this.theme, msg)
    const moreBtn = el(
      'button',
      `bf-btn bf-btn-icon bf-more-btn bf-theme-btn${isMoreOpen ? ' is-active' : ''}`
    )
    moreBtn.type = 'button'
    moreBtn.dataset.moreMenu = '1'
    moreBtn.dataset.themeMenuToggle = '1'
    moreBtn.title = msg.themeButtonTooltip(themeName)
    moreBtn.setAttribute('aria-label', msg.themeButtonAriaLabel)
    moreBtn.setAttribute('aria-haspopup', 'menu')
    moreBtn.setAttribute('aria-expanded', String(isMoreOpen))
    moreBtn.appendChild(createThemeIconSvg(this.theme, 'bf-theme-btn-svg'))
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
    bar.appendChild(whisper)
    bar.appendChild(right)
    return bar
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

  private buildSearchOverlay(snap: FleetSnapshot, msg: UiMessages): HTMLElement {
    const overlay = el('div', 'bf-search-overlay')
    const input = el('input', 'bf-search-input')
    input.type = 'search'
    input.placeholder = msg.searchPlaceholder
    input.value = this.searchQuery
    input.addEventListener('input', () => {
      this.searchQuery = input.value
      const listEl = overlay.querySelector('.bf-search-results')
      if (listEl) this.populateSearchResults(listEl as HTMLElement, snap, msg)
    })
    overlay.appendChild(input)

    const results = el('div', 'bf-search-results')
    this.populateSearchResults(results, snap, msg)
    overlay.appendChild(results)
    return overlay
  }

  private populateSearchResults(
    container: HTMLElement,
    snap: FleetSnapshot,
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
        // Never fall back to grey bot.specialty or retired group name in search results
        const preview =
          bot.needsYouItems[0]?.title ||
          bot.workers[0]?.taskTitle ||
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
          this.unifiedFlowStage.focusBotFromSearch(bot.id)
          void this.focusBot(bot)
        })
        frag.appendChild(row)
      }
    }
    container.replaceChildren(frag)
  }

  private buildPopover(msg: UiMessages): HTMLElement | null {
    const pop = this.popover
    if (!pop) return null
    const box = el('div', 'bf-popover bf-more-menu')
    box.setAttribute('role', 'menu')
    box.tabIndex = -1
    box.style.left = 'auto'
    box.style.right = '8px'
    box.style.top = '40px'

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
      const items = Array.from(
        box.querySelectorAll<HTMLButtonElement>(
          '.bf-menu-item:not([disabled]), .bf-theme-item:not([disabled])'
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

    return box
  }

  private buildUndoToast(undo: UndoState, msg: UiMessages): HTMLElement {
    const toast = el('div', 'bf-toast')
    toast.setAttribute('role', 'status')
    toast.appendChild(el('span', '', undo.message))
    if (undo.previousCompletionsStore) {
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
