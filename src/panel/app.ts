import type {} from 'orca/frame'
import {
  type AvatarPayload,
  FLEET_THEMES,
  type FleetBotNode,
  type FleetGroupsStoreV1,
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
  isSafeExternalUrl,
  validateFleetTheme,
  validateOwnerAvatarDataUrl
} from '../protocol.ts'
import { isRecentEdgeFreshForSquad } from '../collab.ts'
import {
  type CoalescedBotCompletions,
  coalesceCompletionsByBot,
  filterSettledCompletions
} from '../completions.ts'
import {
  type LocaleCode,
  type UiMessages,
  getLocalizedGroupName,
  getMessages,
  resolveHostLocale
} from './i18n.ts'
import {
  type BotLayoutNode,
  type CardSealState,
  type GroupSummaryNode,
  type LayoutResult,
  type LeafLayoutNode,
  type LensMode,
  type OverviewCollabRailLayout,
  type OverviewOffpageCollabChip,
  YOU_HUB_COMPACT_HEIGHT,
  computeTopologyLayout,
  getCardSealState,
  getVisibleWorkersForBot,
  shouldGroupBellRing,
  shouldMergeOffpageChipIntoBadge
} from './layout.ts'
import {
  createBellSvg,
  createCheckSvg,
  createChevronUpSvg,
  createErrorSvg,
  createFiberEdgesSvg,
  createGearSvg,
  createHourglassSvg,
  createLiquidGlassDefsSvg,
  createLockSvg,
  createPencilSvg,
  createPlannedSvg,
  createQuickChatSvg,
  createThemeIconSvg,
  createTrashSvg,
  createUnlockSvg,
  svgEl
} from './svg-icons.ts'
import {
  CardDetailController,
  formatRelativeTime,
  hasActiveTextSelection
} from './card-detail.ts'
import {
  type OverviewCollabIndicator,
  SQUAD_CVD_SHAPES,
  type SquadGraph,
  OverviewSpotlightController,
  SquadStageController,
  buildSquadGraph,
  createAmbientCollabArcsSvg
} from './squad-stage.ts'

const SKELETON_DELAY_MS = 180
const SKELETON_MIN_HOLD_MS = 300
const HEARTBEAT_MS = 15_000
const UNDO_TOAST_MS = 6_000
const OWNER_AVATAR_DIM = 128

interface UndoState {
  message: string
  previousStore?: FleetGroupsStoreV1
  previousCompletionsStore?: FleetRecentCompletionsStoreV1
  previousCompletions?: FleetRecentCompletion[]
  timer: ReturnType<typeof setTimeout>
}

interface PopoverState {
  kind: 'bot-menu' | 'group-menu' | 'leaf-stack' | 'new-group' | 'owner-avatar-menu' | 'receipt-tray'
  anchorX: number
  anchorY: number
  botId?: string
  groupId?: string
  inlineInputOpen?: boolean
  inlineMode?: 'create' | 'rename'
  draftValue?: string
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
    return ((Array.from(parts[0])[0] ?? '') + (Array.from(parts[1])[0] ?? '')).toUpperCase()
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
  // Capture originRect & mount 3D FLIP detail BEFORE optimistic markRead triggers a full DOM re-render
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
 * Returns null if `justFinishedAt` is null; 0 if already inside the fade window or past TTL.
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

function supportsFineHover(): boolean {
  try {
    return (
      typeof window !== 'undefined' &&
      typeof window.matchMedia === 'function' &&
      window.matchMedia('(hover: hover) and (pointer: fine)').matches
    )
  } catch {
    return false
  }
}

export function isLiquidGlassTheme(theme: FleetTheme): boolean {
  return theme === 'glass-light' || theme === 'glass-dark'
}

/**
 * Safely detects Chromium-family engines (Chrome, Chromium, Edge, Electron) that support
 * SVG url(#lg-edge-refract) backdrop-filter progressive enhancement, strictly excluding
 * Safari / WKWebView / Firefox.
 */
export function isChromiumLiquidRefractSupported(
  ua?: string,
  cssSupports?: (prop: string, value: string) => boolean
): boolean {
  const agent = ua ?? (typeof navigator !== 'undefined' ? navigator.userAgent : '')
  if (!agent) return false
  const hasChromium = /\b(Chrome|Chromium|Edg|Electron)\/\d+/i.test(agent)
  const isFirefox = /\bFirefox\//i.test(agent)
  if (!hasChromium || isFirefox) return false
  const supportsFn =
    cssSupports ??
    (typeof CSS !== 'undefined' && typeof CSS.supports === 'function'
      ? (p: string, v: string) => CSS.supports(p, v)
      : null)
  if (supportsFn) {
    try {
      return supportsFn('backdrop-filter', 'url(#lg-edge-refract)')
    } catch {
      return false
    }
  }
  return true
}

function createDefaultCommanderSvg(): SVGSVGElement {
  const svg = svgEl('svg')
  svg.setAttribute('width', '16')
  svg.setAttribute('height', '16')
  svg.setAttribute('viewBox', '0 0 24 24')
  svg.setAttribute('fill', 'currentColor')
  svg.setAttribute('aria-hidden', 'true')
  const head = svgEl('circle')
  head.setAttribute('cx', '12')
  head.setAttribute('cy', '8.5')
  head.setAttribute('r', '4')
  const body = svgEl('path')
  body.setAttribute('d', 'M4.5 20.5a7.5 7.5 0 0 1 15 0')
  svg.appendChild(head)
  svg.appendChild(body)
  return svg
}

function createCameraMicroSvg(): SVGSVGElement {
  const svg = svgEl('svg')
  svg.setAttribute('width', '13')
  svg.setAttribute('height', '13')
  svg.setAttribute('viewBox', '0 0 24 24')
  svg.setAttribute('fill', 'none')
  svg.setAttribute('stroke', 'currentColor')
  svg.setAttribute('stroke-width', '2.2')
  svg.setAttribute('stroke-linecap', 'round')
  svg.setAttribute('stroke-linejoin', 'round')
  svg.setAttribute('aria-hidden', 'true')
  const box = svgEl('path')
  box.setAttribute('d', 'M4 8h3l1.5-2h7L17 8h3a1.5 1.5 0 0 1 1.5 1.5v8A1.5 1.5 0 0 1 20 19H4a1.5 1.5 0 0 1-1.5-1.5v-8A1.5 1.5 0 0 1 4 8z')
  const lens = svgEl('circle')
  lens.setAttribute('cx', '12')
  lens.setAttribute('cy', '13.5')
  lens.setAttribute('r', '3')
  svg.appendChild(box)
  svg.appendChild(lens)
  return svg
}

async function cropAndCompressOwnerAvatar(file: File): Promise<string | null> {
  if (!['image/png', 'image/jpeg', 'image/webp'].includes(file.type)) {
    return null
  }
  const objectUrl = URL.createObjectURL(file)
  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const image = new Image()
      image.onload = () => resolve(image)
      image.onerror = () => reject(new Error('Failed to decode selected image'))
      image.src = objectUrl
    })
    const side = Math.min(img.naturalWidth, img.naturalHeight)
    if (side <= 0) return null
    const sx = Math.floor((img.naturalWidth - side) / 2)
    const sy = Math.floor((img.naturalHeight - side) / 2)

    const canvas = document.createElement('canvas')
    canvas.width = OWNER_AVATAR_DIM
    canvas.height = OWNER_AVATAR_DIM
    const ctx = canvas.getContext('2d')
    if (!ctx) return null
    ctx.imageSmoothingEnabled = true
    ctx.imageSmoothingQuality = 'high'
    ctx.drawImage(img, sx, sy, side, side, 0, 0, OWNER_AVATAR_DIM, OWNER_AVATAR_DIM)

    const attempts: Array<[string, number | undefined]> = [
      ['image/webp', 0.86],
      ['image/webp', 0.72],
      ['image/jpeg', 0.84],
      ['image/jpeg', 0.68],
      ['image/png', undefined]
    ]
    for (const [mime, quality] of attempts) {
      const candidate =
        quality !== undefined ? canvas.toDataURL(mime, quality) : canvas.toDataURL(mime)
      const valid = validateOwnerAvatarDataUrl(candidate)
      if (valid) return valid
    }
    return null
  } catch {
    return null
  } finally {
    URL.revokeObjectURL(objectUrl)
  }
}

export interface BuildThemeMenuOptions {
  activeTheme: FleetTheme
  msg: UiMessages
  onSelect: (theme: FleetTheme) => void
  onFocusIndexChange?: (idx: number) => void
  onEscape?: () => void
}

export function buildThemeMenuElement(options: BuildThemeMenuOptions): HTMLElement {
  const { activeTheme, msg, onSelect, onFocusIndexChange, onEscape } = options
  const menu = el('div', 'bf-theme-menu')
  menu.setAttribute('role', 'menu')
  menu.setAttribute('aria-label', msg.themeMenuAriaLabel)

  FLEET_THEMES.forEach((themeKey, idx) => {
    const checked = activeTheme === themeKey
    const item = el('button', `bf-theme-item${checked ? ' is-checked' : ''}`)
    item.type = 'button'
    item.setAttribute('role', 'menuitemradio')
    item.setAttribute('aria-checked', String(checked))
    item.dataset.themeOption = themeKey

    // 28x20 mini swatch preview (1 status bar + 3 semantic dots; CVD uses ● ◆ ▲ geometric glyphs)
    const swatch = el('span', `bf-theme-swatch bf-theme-swatch--${themeKey}`)
    swatch.setAttribute('aria-hidden', 'true')
    swatch.appendChild(el('span', 'bf-theme-swatch-bar'))
    const dots = el('span', 'bf-theme-swatch-dots')
    if (themeKey === 'cvd') {
      dots.appendChild(el('span', 'bf-theme-swatch-glyph bf-theme-swatch-g1', '●'))
      dots.appendChild(el('span', 'bf-theme-swatch-glyph bf-theme-swatch-g2', '◆'))
      dots.appendChild(el('span', 'bf-theme-swatch-glyph bf-theme-swatch-g3', '▲'))
    } else {
      dots.appendChild(el('span', 'bf-theme-swatch-dot bf-theme-swatch-d1'))
      dots.appendChild(el('span', 'bf-theme-swatch-dot bf-theme-swatch-d2'))
      dots.appendChild(el('span', 'bf-theme-swatch-dot bf-theme-swatch-d3'))
    }
    swatch.appendChild(dots)
    item.appendChild(swatch)

    const labelWrap = el('span', 'bf-theme-label-wrap')
    const baseName =
      themeKey === 'follow'
        ? msg.themeFollow
        : themeKey === 'glass-light'
          ? msg.themeGlassLight
          : themeKey === 'glass-dark'
            ? msg.themeGlassDark
            : themeKey === 'terminal'
              ? msg.themeTerminal
              : msg.themeCvd
    labelWrap.appendChild(el('span', 'bf-theme-label', baseName))
    if (themeKey === 'cvd') {
      labelWrap.appendChild(el('span', 'bf-theme-aaa-badge', 'AAA'))
    }
    item.appendChild(labelWrap)

    item.appendChild(el('span', 'bf-theme-check', checked ? '✓' : ''))

    item.addEventListener('click', (e) => {
      e.stopPropagation()
      onSelect(themeKey)
    })
    item.addEventListener('keydown', (e) => {
      if (e.key === 'ArrowDown') {
        e.preventDefault()
        const nextIdx = (idx + 1) % FLEET_THEMES.length
        onFocusIndexChange?.(nextIdx)
        const nodes = menu.querySelectorAll<HTMLElement>('.bf-theme-item')
        nodes[nextIdx]?.focus()
      } else if (e.key === 'ArrowUp') {
        e.preventDefault()
        const nextIdx = (idx - 1 + FLEET_THEMES.length) % FLEET_THEMES.length
        onFocusIndexChange?.(nextIdx)
        const nodes = menu.querySelectorAll<HTMLElement>('.bf-theme-item')
        nodes[nextIdx]?.focus()
      } else if (e.key === 'Home') {
        e.preventDefault()
        onFocusIndexChange?.(0)
        menu.querySelectorAll<HTMLElement>('.bf-theme-item')[0]?.focus()
      } else if (e.key === 'End') {
        e.preventDefault()
        const lastIdx = FLEET_THEMES.length - 1
        onFocusIndexChange?.(lastIdx)
        menu.querySelectorAll<HTMLElement>('.bf-theme-item')[lastIdx]?.focus()
      } else if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault()
        onSelect(themeKey)
      } else if (e.key === 'Escape') {
        e.preventDefault()
        e.stopPropagation()
        onEscape?.()
      }
    })
    menu.appendChild(item)
  })
  return menu
}

class BotFleetApp {
  private readonly root: HTMLElement
  private readonly contentHost: HTMLElement
  private readonly detailHost: HTMLElement
  private readonly liveRegionEl: HTMLElement
  private readonly fileInput: HTMLInputElement
  private readonly cardDetail: CardDetailController
  private readonly spotlight = new OverviewSpotlightController()
  private readonly squadStage: SquadStageController
  private snapshot: FleetSnapshot | null = null
  private theme: FleetTheme = 'follow'
  private locale: LocaleCode = 'en'
  private lastSyncedDocLang: LocaleCode | null = null
  private lastRenderedLocale: LocaleCode | null = null
  private lastAnnouncedSearchCount: number | null = null
  private themeMenuOpen = false
  private themeFocusIndex = 0
  private latestSquadGraph: SquadGraph = buildSquadGraph([])
  private viewMode: 'fleet' | 'squad' = 'fleet'
  private lens: LensMode = 'overview'
  private selectedGroupId: string | null = null
  private fadeTimers: Array<ReturnType<typeof setTimeout>> = []
  private fadeRafIds: number[] = []
  private activePage = 0
  private idlePage = 0
  private filterNeedsYouOnly = false
  private standbyCollapsedOverride: boolean | null = null
  private standbyGroupFilter: string | null = null
  private organizeMode = false
  private searchOpen = false
  private searchQuery = ''
  private popover: PopoverState | null = null
  private popoverNeedsFocus = false
  private readonly expandedReceiptBotIds = new Set<string>()
  private receiptDockWasVisible = false
  private receiptTrayAnimateNext = false
  private undoState: UndoState | null = null
  private lastFocusedBeforeOverlay: HTMLElement | null = null
  private lastFocusSelectorBeforeOverlay: string | null = null
  private draggingBotId: string | null = null
  private isComposing = false
  private isPointerDown = false
  private renderDeferred = false
  private lensTransitionTimer: ReturnType<typeof setTimeout> | null = null
  private inLensTransition = false

  // Anti-flicker loading state
  private loading = true
  private showSkeleton = false
  private skeletonShownAt = 0
  private skeletonDelayTimer: ReturnType<typeof setTimeout> | null = null
  private skeletonHoldTimer: ReturnType<typeof setTimeout> | null = null

  // Dimensions & ResizeObserver
  private width = 340
  private height = 540
  private rafPending = false

  // Lazy avatar cache (botId -> { requestedKey, payload })
  private readonly avatarCache = new Map<
    string,
    { requestedKey: string | null; payload: AvatarPayload }
  >()
  private readonly avatarPending = new Set<string>()
  private heartbeatTimer: ReturnType<typeof setInterval> | null = null
  private lgDefsSvg: SVGSVGElement | null = null
  private lgSheenRafId: number | null = null
  private lgSheenTarget: HTMLElement | null = null
  private lgSheenClientX = 0
  private lgSheenClientY = 0

  constructor(root: HTMLElement) {
    this.root = root
    this.contentHost = el('div', 'bf-content-host')
    this.detailHost = el('div', 'bf-detail-host')
    this.liveRegionEl = el('div', 'bf-visually-hidden')
    this.liveRegionEl.setAttribute('role', 'status')
    this.liveRegionEl.setAttribute('aria-live', 'polite')
    this.liveRegionEl.setAttribute('aria-atomic', 'true')
    this.root.replaceChildren(this.contentHost, this.detailHost, this.liveRegionEl)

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
      onFocusBot: (bot) => void this.focusBot(bot),
      onFocusBotChat: (botId, chatId, options) => this.focusBotChat(botId, chatId, options),
      onFocusWorker: (botId, workerId) => void this.focusWorker(botId, workerId),
      onFocusNeedsYou: (botId, itemUid, chatId) => void this.focusNeedsYou(botId, itemUid, chatId),
      onFocusPeerCollab: (helperBotId, targetChatId, topicShort) =>
        void this.focusPeerCollab(helperBotId, targetChatId, topicShort),
      onFocusCompletion: (completionId) => void this.focusCompletion(completionId),
      onOpenExternalPr: (url, completionId) => {
        if (completionId) void this.markCompletionRead({ id: completionId })
        this.openExternalPr(url)
      },
      onOpenSquadView: (leadBotId) => this.openSquadView(leadBotId),
      findOriginCardElement: (botId) => {
        const node = this.contentHost.querySelector<HTMLElement>(
          `[data-bot-id="${CSS.escape(botId)}"]`
        )
        if (!node) return null
        if (node.classList.contains('bf-squad-core-wrap')) {
          return node.querySelector<HTMLElement>('.bf-squad-core-btn') ?? node
        }
        return node
      },
      prefersReducedMotion,
      isCvdTheme: () => this.theme === 'cvd'
    })

    this.squadStage = new SquadStageController({
      populateAvatarSlot: (slot, bot) => this.populateAvatarSlot(slot, bot),
      onOpenBotDetail: (bot, originEl) => this.openBotDetail(bot, originEl),
      onFocusPeerCollab: (helperBotId, targetChatId, topicShort) =>
        void this.focusPeerCollab(helperBotId, targetChatId, topicShort),
      prefersReducedMotion,
      isCvdTheme: () => this.theme === 'cvd'
    })

    this.fileInput = document.createElement('input')
    this.fileInput.type = 'file'
    this.fileInput.accept = 'image/png,image/jpeg,image/webp'
    this.fileInput.className = 'bf-visually-hidden'
    this.fileInput.tabIndex = -1
    this.fileInput.setAttribute('aria-hidden', 'true')
    this.fileInput.addEventListener('change', () => {
      const file = this.fileInput.files?.[0]
      this.fileInput.value = ''
      if (file) void this.handleOwnerAvatarFile(file)
    })
    document.body.appendChild(this.fileInput)
  }

  private getCurrentLocale(): LocaleCode {
    const orcaLocale = typeof orca !== 'undefined' ? orca.locale : null
    const docEl = typeof document !== 'undefined' ? document.documentElement : null
    const rawDocLang = docEl?.lang ?? null
    const isDefaultOrSelfSynced =
      Boolean(docEl?.hasAttribute?.('data-bf-default-lang')) ||
      (this.lastSyncedDocLang !== null && rawDocLang === this.lastSyncedDocLang)
    const docLang = isDefaultOrSelfSynced ? null : rawDocLang
    const navLang =
      typeof navigator !== 'undefined'
        ? navigator.language || navigator.languages?.[0] || null
        : null
    return resolveHostLocale({
      orcaLocale,
      documentLang: docLang,
      navigatorLanguage: navLang
    })
  }

  private syncLocale(): LocaleCode {
    this.locale = this.getCurrentLocale()
    if (typeof document !== 'undefined') {
      syncDocumentLang(document, this.locale)
      this.lastSyncedDocLang = this.locale
    }
    return this.locale
  }

  private getMsg(): { locale: LocaleCode; msg: UiMessages } {
    const locale = this.syncLocale()
    return { locale, msg: getMessages(locale) }
  }

  private announce(message: string): void {
    if (!message) return
    this.liveRegionEl.textContent = ''
    queueMicrotask(() => {
      this.liveRegionEl.textContent = message
    })
  }

  init(): void {
    this.syncLocale()
    this.measureRoot()
    syncVisibilityPauseClass(this.root, document.visibilityState)
    this.setupResizeObserver()
    this.setupGlobalEvents()
    this.startLoadingSkeletonTimer()
    this.subscribeWorkerEvents()
    void this.connectAndLoad()
    this.startHeartbeat()
  }

  private measureRoot(): void {
    const rect = this.root.getBoundingClientRect()
    if (rect.width >= 200) this.width = Math.floor(rect.width)
    if (rect.height >= 200) this.height = Math.floor(rect.height)
  }

  private setupResizeObserver(): void {
    if (typeof ResizeObserver === 'undefined') return
    const ro = new ResizeObserver((entries) => {
      for (const entry of entries) {
        const nextW = Math.floor(entry.contentRect.width)
        const nextH = Math.floor(entry.contentRect.height)
        if (nextW >= 200 && nextH >= 200 && (nextW !== this.width || nextH !== this.height)) {
          this.width = nextW
          this.height = nextH
          this.cardDetail.onViewportResized()
          this.scheduleRender()
        }
      }
    })
    ro.observe(this.root)
  }

  private isTextInputActive(): boolean {
    const active = document.activeElement
    if (!(active instanceof HTMLInputElement)) return false
    return active.classList.contains('bf-search-input') || active.classList.contains('bf-inline-input')
  }

  private shouldDeferLiveRender(): boolean {
    return (
      this.draggingBotId !== null ||
      this.isComposing ||
      this.isPointerDown ||
      this.isTextInputActive()
    )
  }

  private flushDeferredRenderIfReady(): void {
    if (this.renderDeferred && !this.shouldDeferLiveRender()) {
      this.renderDeferred = false
      this.scheduleRender()
    }
  }

  private scheduleRender(fromLiveUpdate = false): void {
    if (fromLiveUpdate && this.shouldDeferLiveRender()) {
      this.renderDeferred = true
      return
    }
    if (this.rafPending) return
    this.rafPending = true
    requestAnimationFrame(() => {
      this.rafPending = false
      if (fromLiveUpdate && this.shouldDeferLiveRender()) {
        this.renderDeferred = true
        return
      }
      this.renderDeferred = false
      this.render()
    })
  }

  private startLoadingSkeletonTimer(): void {
    this.skeletonDelayTimer = setTimeout(() => {
      this.skeletonDelayTimer = null
      if (this.loading) {
        this.showSkeleton = true
        this.skeletonShownAt = Date.now()
        this.render()
      }
    }, SKELETON_DELAY_MS)
  }

  private applyThemeToDocument(theme: FleetTheme): void {
    this.theme = validateFleetTheme(theme)
    if (typeof document !== 'undefined' && document.documentElement) {
      document.documentElement.dataset.bfTheme = this.theme
      this.syncLiquidGlassRuntime()
    }
  }

  private syncLiquidGlassRuntime(): void {
    if (typeof document === 'undefined' || !document.documentElement) return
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

  private getThemeDisplayName(theme: FleetTheme, msg: UiMessages): string {
    switch (theme) {
      case 'glass-light':
        return msg.themeGlassLight
      case 'glass-dark':
        return msg.themeGlassDark
      case 'terminal':
        return msg.themeTerminal
      case 'cvd':
        return msg.themeCvdFull
      case 'follow':
      default:
        return msg.themeFollow
    }
  }

  private async selectTheme(nextTheme: FleetTheme): Promise<void> {
    const validated = validateFleetTheme(nextTheme)
    const prevTheme = this.theme
    this.themeMenuOpen = false
    this.applyThemeToDocument(validated)
    this.render()
    this.restoreThemeTriggerFocus()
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

  private restoreThemeTriggerFocus(): void {
    requestAnimationFrame(() => {
      const btn = this.contentHost.querySelector<HTMLElement>('[data-theme-toggle="1"]')
      btn?.focus()
    })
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
        // Do not startle the user if they are currently reading this Bot's 3D detail back card
        if (this.cardDetail.isOpen() && this.cardDetail.getOpenBotId() === botId) {
          return
        }
        const cardEl = this.contentHost.querySelector<HTMLElement>(
          `[data-bot-id="${CSS.escape(botId)}"]`
        )
        cardEl?.classList.add('bf-card--fading-out')
        const leafEls = this.contentHost.querySelectorAll<HTMLElement>(
          `[data-leaf-bot-id="${CSS.escape(botId)}"][data-leaf-state="done"]`
        )
        for (const leafEl of Array.from(leafEls)) {
          leafEl.classList.add('bf-card--fading-out')
        }
      }
      if (delayMs === 0) {
        // Double rAF guarantees Chromium paints initial opacity:1 before smoothly fading to 0 after live re-render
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

  private finishLoading(snap: FleetSnapshot): void {
    this.snapshot = snap
    this.applyThemeToDocument(snap.theme)
    if (snap.expandedGroupId && snap.groups.some((g) => g.id === snap.expandedGroupId)) {
      this.selectedGroupId = snap.expandedGroupId
      this.lens = 'group'
    }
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

  private hasExpiredRecentSquadEdge(nowMs: number): boolean {
    for (const squad of this.latestSquadGraph.squads) {
      for (const sat of squad.satellites) {
        for (const edge of sat.edges) {
          if (edge.kind === 'recent' && !isRecentEdgeFreshForSquad(edge, nowMs)) {
            return true
          }
        }
      }
    }
    return false
  }

  private startHeartbeat(): void {
    this.heartbeatTimer = setInterval(() => {
      const visible = document.visibilityState !== 'hidden'
      void orca.plugin.request('fleet.ping', { visible }).catch(() => {})
      if (visible && this.snapshot) {
        if (
          this.lastRenderedLocale !== this.getCurrentLocale() ||
          this.hasExpiredRecentSquadEdge(Date.now())
        ) {
          this.scheduleRender(true)
        }
      }
    }, HEARTBEAT_MS)

    const syncLocaleIfChanged = () => {
      if (this.snapshot && this.lastRenderedLocale !== this.getCurrentLocale()) {
        this.render()
      }
    }

    window.addEventListener('focus', syncLocaleIfChanged)
    window.addEventListener('languagechange', syncLocaleIfChanged)

    document.addEventListener('visibilitychange', () => {
      const paused = syncVisibilityPauseClass(this.root, document.visibilityState)
      if (paused) {
        void orca.plugin.request('fleet.ping', { visible: false }).catch(() => {})
      } else {
        syncLocaleIfChanged()
        void orca.plugin
          .request('fleet.connect', { visible: true })
          .then((snap) => {
            if (
              this.snapshot &&
              snap.seq < this.snapshot.seq &&
              snap.generatedAt <= this.snapshot.generatedAt
            ) {
              return
            }
            this.snapshot = snap
            this.applyThemeToDocument(snap.theme)
            this.render()
          })
          .catch(() => {})
      }
    })

    const onUnload = () => {
      if (this.heartbeatTimer) clearInterval(this.heartbeatTimer)
      this.clearFadeTimers()
      void orca.plugin.request('fleet.disconnect', undefined).catch(() => {})
    }
    window.addEventListener('pagehide', onUnload)
    window.addEventListener('beforeunload', onUnload)
  }

  private applyPatch(patch: FleetPatch): void {
    if (!this.snapshot) return
    if (patch.seq <= this.snapshot.seq) return

    const prevNeedsYouByBot = new Map<string, number>()
    for (const bot of this.snapshot.bots) {
      prevNeedsYouByBot.set(bot.id, bot.needsYouCount)
    }

    const byId = new Map<string, FleetBotNode>()
    for (const bot of this.snapshot.bots) byId.set(bot.id, bot)
    for (const id of patch.removedBotIds) byId.delete(id)
    for (const updated of patch.updatedBots) byId.set(updated.id, updated)

    // Announce newly arrived Needs you items via aria-live="polite"
    const newlyNeedsYou = patch.updatedBots.find((b) => {
      const prevCount = prevNeedsYouByBot.get(b.id) ?? 0
      return (
        (b.state === 'needs_you' || b.state === 'running_needs_you') &&
        b.needsYouCount > prevCount
      )
    })
    if (newlyNeedsYou) {
      const { msg } = this.getMsg()
      this.announce(msg.liveNewNeedsYou(newlyNeedsYou.name, newlyNeedsYou.needsYouCount))
    }

    const nextGroups = patch.groups ?? this.snapshot.groups
    this.snapshot = {
      ...this.snapshot,
      seq: patch.seq,
      generatedAt: patch.generatedAt,
      groups: nextGroups,
      bots: [...byId.values()],
      recentCompletions:
        patch.recentCompletions !== undefined
          ? patch.recentCompletions
          : this.snapshot.recentCompletions,
      summary: patch.summary,
      autoBannerVisible:
        patch.autoBannerVisible !== undefined
          ? patch.autoBannerVisible
          : this.snapshot.autoBannerVisible,
      expandedGroupId:
        patch.expandedGroupId !== undefined ? patch.expandedGroupId : this.snapshot.expandedGroupId,
      ownerAvatarDataUrl:
        patch.ownerAvatarDataUrl !== undefined
          ? patch.ownerAvatarDataUrl
          : this.snapshot.ownerAvatarDataUrl,
      theme: patch.theme !== undefined ? validateFleetTheme(patch.theme) : this.snapshot.theme
    }

    if (patch.theme !== undefined) {
      this.applyThemeToDocument(patch.theme)
    }

    if (patch.expandedGroupId !== undefined) {
      if (
        patch.expandedGroupId &&
        this.snapshot.groups.some((g) => g.id === patch.expandedGroupId)
      ) {
        this.lens = 'group'
        this.selectedGroupId = patch.expandedGroupId
      } else if (patch.expandedGroupId === null) {
        this.lens = 'overview'
        this.selectedGroupId = null
      }
    }

    if (
      this.lens === 'group' &&
      this.selectedGroupId &&
      !this.snapshot.groups.some((g) => g.id === this.selectedGroupId)
    ) {
      this.lens = 'overview'
      this.selectedGroupId = null
    }

    const openDetailBotId = this.cardDetail.getOpenBotId()
    if (openDetailBotId) {
      if (patch.removedBotIds.includes(openDetailBotId)) {
        this.cardDetail.onBotPatched(null)
      } else {
        const updatedOpenBot = patch.updatedBots.find((b) => b.id === openDetailBotId)
        if (updatedOpenBot) {
          this.cardDetail.onBotPatched(updatedOpenBot)
        }
      }
    }

    this.scheduleRender(true)
  }

  private restoreOverlayFocus(): void {
    const selector = this.lastFocusSelectorBeforeOverlay
    const fallback = this.lastFocusedBeforeOverlay
    this.lastFocusSelectorBeforeOverlay = null
    this.lastFocusedBeforeOverlay = null
    requestAnimationFrame(() => {
      const target = resolveOverlayFocusTarget(
        this.contentHost as unknown as { querySelector: (s: string) => HTMLElement | null },
        selector,
        fallback
      )
      target?.focus()
    })
  }

  private captureOverlayFocus(
    triggerEl?: HTMLElement | null,
    returnSelector?: string | null
  ): void {
    if (returnSelector) {
      this.lastFocusSelectorBeforeOverlay = returnSelector
    }
    if (triggerEl) {
      this.lastFocusedBeforeOverlay = triggerEl
    } else if (!this.lastFocusedBeforeOverlay && document.activeElement instanceof HTMLElement) {
      this.lastFocusedBeforeOverlay = document.activeElement
    }
  }

  private setupGlobalEvents(): void {
    document.addEventListener('compositionstart', () => {
      this.isComposing = true
    })
    document.addEventListener('compositionend', () => {
      this.isComposing = false
      this.flushDeferredRenderIfReady()
    })
    document.addEventListener('focusout', () => {
      queueMicrotask(() => this.flushDeferredRenderIfReady())
    })

    document.addEventListener('keydown', (e) => {
      if (this.cardDetail.handleKeyDown(e)) {
        return
      }
      if (e.key === 'Escape') {
        if (this.spotlight.isActive()) {
          this.spotlight.clear()
          return
        }
        if (this.themeMenuOpen) {
          this.themeMenuOpen = false
          this.render()
          this.restoreThemeTriggerFocus()
          return
        }
        if (this.popover) {
          this.popover = null
          this.popoverNeedsFocus = false
          this.render()
          this.restoreOverlayFocus()
          return
        }
        if (this.squadStage.closeSubPopover(true)) {
          this.render()
          return
        }
        if (this.searchOpen) {
          this.searchOpen = false
          this.searchQuery = ''
          this.render()
          this.restoreOverlayFocus()
          return
        }
        if (this.viewMode === 'squad') {
          this.viewMode = 'fleet'
          this.render()
          requestAnimationFrame(() =>
            this.contentHost.querySelector<HTMLElement>('[data-view-mode="squad"]')?.focus()
          )
          return
        }
        if (this.lens === 'group') {
          this.exitGroupLens()
        }
      }
    })

    document.addEventListener('pointerdown', (e) => {
      const target = e.target as HTMLElement | null
      if (
        e.button === 0 &&
        target &&
        (target.closest('.bf-bot-card') ||
          target.closest('.bf-idle-tile') ||
          target.closest('.bf-leaf') ||
          target.closest('.bf-group-card'))
      ) {
        this.isPointerDown = true
      }
      if (
        this.themeMenuOpen &&
        target &&
        !target.closest('.bf-theme-menu') &&
        !target.closest('[data-theme-toggle="1"]')
      ) {
        this.themeMenuOpen = false
        this.render()
      }
      if (
        this.popover &&
        target &&
        !target.closest('.bf-popover') &&
        !target.closest('.bf-bot-more') &&
        !target.closest('.bf-stack-btn') &&
        !target.closest('[data-group-more="1"]') &&
        !target.closest('.bf-group-card--new') &&
        !target.closest('.bf-you-avatar-btn') &&
        !target.closest('[data-receipt-dock="1"]')
      ) {
        this.popover = null
        this.render()
      }
      if (
        this.searchOpen &&
        target &&
        !target.closest('.bf-search-overlay') &&
        !target.closest('[data-search-toggle="1"]')
      ) {
        this.searchOpen = false
        this.searchQuery = ''
        this.render()
      }
    })

    const clearPointerDown = () => {
      if (!this.isPointerDown) return
      this.isPointerDown = false
      // Flush after click event fires on the intact DOM node
      setTimeout(() => this.flushDeferredRenderIfReady(), 0)
    }

    // Pointer-tracking liquid sheen (--mx, --my) throttled via rAF on fine-pointer hover devices
    const LG_SHEEN_SELECTOR =
      '.bf-hub, .bf-bot-card, .bf-idle-tile, .bf-group-card, .bf-leaf, .bf-receipt-dock, .bf-standby--receipts'
    this.root.addEventListener(
      'pointermove',
      (e) => {
        if (
          !isLiquidGlassTheme(this.theme) ||
          !supportsFineHover() ||
          prefersReducedMotion() ||
          prefersReducedTransparency()
        ) {
          return
        }
        const raw = e.target as HTMLElement | null
        const hit = raw?.closest<HTMLElement>(LG_SHEEN_SELECTOR) ?? null
        if (!hit) return
        this.lgSheenTarget = hit
        this.lgSheenClientX = e.clientX
        this.lgSheenClientY = e.clientY
        if (this.lgSheenRafId !== null) return
        this.lgSheenRafId = requestAnimationFrame(() => {
          this.lgSheenRafId = null
          const target = this.lgSheenTarget
          if (!target || !target.isConnected) return
          const rect = target.getBoundingClientRect()
          if (rect.width <= 0 || rect.height <= 0) return
          const mx = Math.max(0, Math.min(rect.width, this.lgSheenClientX - rect.left))
          const my = Math.max(0, Math.min(rect.height, this.lgSheenClientY - rect.top))
          target.style.setProperty('--mx', `${Math.round(mx)}px`)
          target.style.setProperty('--my', `${Math.round(my)}px`)
        })
      },
      { passive: true }
    )

    if (typeof window !== 'undefined' && typeof window.matchMedia === 'function') {
      const rtQuery = window.matchMedia('(prefers-reduced-transparency: reduce)')
      const onRtChange = () => this.syncLiquidGlassRuntime()
      if (typeof rtQuery.addEventListener === 'function') {
        rtQuery.addEventListener('change', onRtChange)
      }
    }
    document.addEventListener('pointerup', clearPointerDown)
    document.addEventListener('pointercancel', clearPointerDown)
    document.addEventListener('dragend', clearPointerDown)
    document.addEventListener('contextmenu', clearPointerDown)
    window.addEventListener('blur', clearPointerDown)
  }

  private async handleOwnerAvatarFile(file: File): Promise<void> {
    const { msg } = this.getMsg()
    const dataUrl = await cropAndCompressOwnerAvatar(file)
    if (!dataUrl) {
      this.showUndoToast(msg.ownerAvatarTooLarge)
      return
    }
    try {
      const res = await orca.plugin.request('fleet.setOwnerAvatar', { dataUrl })
      if (res.ok && this.snapshot) {
        this.snapshot = { ...this.snapshot, ownerAvatarDataUrl: res.ownerAvatarDataUrl }
        this.render()
      } else if (!res.ok) {
        this.showUndoToast(msg.ownerAvatarTooLarge)
      }
    } catch {
      this.showUndoToast(msg.ownerAvatarTooLarge)
    }
  }

  private async resetOwnerAvatar(): Promise<void> {
    this.popover = null
    try {
      const res = await orca.plugin.request('fleet.setOwnerAvatar', { dataUrl: null })
      if (res.ok && this.snapshot) {
        this.snapshot = { ...this.snapshot, ownerAvatarDataUrl: null }
      }
    } catch {
      // ignore
    }
    this.render()
  }

  private setExclusivePopover(next: PopoverState): void {
    this.themeMenuOpen = false
    this.searchOpen = false
    if (this.cardDetail.isOpen()) this.cardDetail.close()
    this.popoverNeedsFocus = true
    this.popover = next
  }

  private openOwnerAvatarMenu(
    anchorX: number,
    anchorY: number,
    triggerEl?: HTMLElement | null,
    returnSelector = '.bf-you-avatar-btn'
  ): void {
    this.captureOverlayFocus(triggerEl, returnSelector)
    this.setExclusivePopover({
      kind: 'owner-avatar-menu',
      anchorX: Math.min(this.width - 196, Math.max(8, anchorX)),
      anchorY: Math.max(40, anchorY)
    })
    this.render()
  }

  private triggerLensFade(): void {
    this.inLensTransition = true
    if (this.lensTransitionTimer) clearTimeout(this.lensTransitionTimer)
    this.lensTransitionTimer = setTimeout(() => {
      this.inLensTransition = false
      const stage = this.root.querySelector('.bf-stage')
      stage?.classList.remove('is-lens-transition')
    }, 30)
  }

  private enterGroupLens(groupId: string): void {
    this.lens = 'group'
    this.selectedGroupId = groupId
    this.activePage = 0
    this.idlePage = 0
    this.popover = null
    this.triggerLensFade()
    this.render()
    void orca.plugin.request('fleet.setExpandedGroup', { groupId }).catch(() => {})
  }

  private exitGroupLens(): void {
    const prevGroupId = this.selectedGroupId
    this.lens = 'overview'
    this.selectedGroupId = null
    this.activePage = 0
    this.idlePage = 0
    this.popover = null
    this.triggerLensFade()
    this.render()
    if (prevGroupId) {
      const sel = `[data-group-id="${escapeCssAttrValue(prevGroupId)}"] .bf-group-hit`
      requestAnimationFrame(() => {
        this.contentHost.querySelector<HTMLElement>(sel)?.focus()
      })
    }
    void orca.plugin.request('fleet.setExpandedGroup', { groupId: null }).catch(() => {})
  }

  private showUndoToast(
    message: string,
    previousStore?: FleetGroupsStoreV1,
    completionsUndo?: {
      previousCompletionsStore?: FleetRecentCompletionsStoreV1
      previousCompletions?: FleetRecentCompletion[]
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
    const current = this.undoState
    if (!current) return
    clearTimeout(current.timer)
    this.undoState = null
    if (current.previousStore) {
      try {
        const res = await orca.plugin.request('fleet.restoreGroupsStore', {
          store: current.previousStore
        })
        if (res.ok) this.snapshot = res.snapshot
      } catch {
        // ignore
      }
      this.render()
      return
    }
    if (current.previousCompletionsStore) {
      if (this.snapshot && current.previousCompletions) {
        this.snapshot = { ...this.snapshot, recentCompletions: current.previousCompletions }
        this.render()
      }
      try {
        const res = await orca.plugin.request('fleet.restoreCompletionsStore', {
          store: current.previousCompletionsStore
        })
        if (res.ok && res.recentCompletions && this.snapshot) {
          this.snapshot = { ...this.snapshot, recentCompletions: res.recentCompletions }
        }
      } catch {
        // ignore
      }
      this.render()
    }
  }

  private requestAvatarLazy(bot: FleetBotNode): void {
    const requestedKey = bot.avatarKey ?? null
    const cacheKey = `${bot.id}:${requestedKey ?? 'none'}`
    const cached = this.avatarCache.get(bot.id)
    if (cached && cached.requestedKey === requestedKey) return
    if (this.avatarPending.has(cacheKey)) return
    this.avatarPending.add(cacheKey)

    void orca.plugin
      .request('fleet.avatar', { botId: bot.id })
      .then((payload) => {
        this.avatarCache.set(bot.id, { requestedKey, payload })
        this.avatarPending.delete(cacheKey)
        this.updateAvatarElementInPlace(bot.id, payload)
      })
      .catch(() => {
        this.avatarPending.delete(cacheKey)
      })
  }

  private applyAvatarToSlot(
    slot: HTMLElement,
    payload: AvatarPayload,
    explicitColor?: string | null
  ): void {
    if (payload.dataUrl) {
      const isMascot = payload.kind === 'mascot'
      if (isMascot) {
        slot.dataset.avatarKind = 'mascot'
        slot.style.background =
          explicitColor && /^#[0-9a-fA-F]{3,8}$/.test(explicitColor.trim())
            ? `radial-gradient(circle at 50% 42%, color-mix(in srgb, ${explicitColor.trim()} 38%, var(--bf-card-elev)), color-mix(in srgb, ${explicitColor.trim()} 14%, var(--bf-bg)))`
            : ''
      } else {
        delete slot.dataset.avatarKind
        slot.style.background = ''
      }
      const img = document.createElement('img')
      img.className = isMascot ? 'bf-portrait-img bf-portrait-img--mascot' : 'bf-portrait-img'
      img.src = payload.dataUrl
      img.alt = ''
      img.decoding = 'async'
      slot.replaceChildren(img)
    } else {
      delete slot.dataset.avatarKind
      slot.style.background = payload.bgColor
      slot.replaceChildren(document.createTextNode(payload.initials))
    }
  }

  private updateAvatarElementInPlace(botId: string, payload: AvatarPayload): void {
    const bot = this.snapshot?.bots.find((b) => b.id === botId)
    const nodes = this.root.querySelectorAll<HTMLElement>(
      `[data-avatar-bot="${CSS.escape(botId)}"]`
    )
    for (const node of Array.from(nodes)) {
      this.applyAvatarToSlot(node, payload, bot?.avatarColor)
    }
  }

  private openSquadView(leadBotId?: string | null): void {
    this.spotlight.clear()
    this.popover = null
    this.searchOpen = false
    this.organizeMode = false
    this.viewMode = 'squad'
    if (leadBotId) {
      this.squadStage.selectLeadBot(leadBotId, false)
    }
    this.render()
  }

  private openBotDetail(
    bot: FleetBotNode,
    originEl: HTMLElement | null,
    options?: { initialTab?: 'tasks' | 'chats'; focusFirstNeedsYouCta?: boolean }
  ): void {
    this.spotlight.clear()
    const hadOverlay = this.popover !== null || this.themeMenuOpen || this.searchOpen
    this.popover = null
    this.themeMenuOpen = false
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

  private buildPortraitFrame(bot: FleetBotNode): HTMLElement {
    const frame = el('div', 'bf-portrait-frame')
    const slot = el('div', 'bf-portrait-slot')
    slot.setAttribute('data-avatar-bot', bot.id)
    this.populateAvatarSlot(slot, bot)
    frame.appendChild(slot)
    return frame
  }

  /**
   * Single rAF-throttled 3D tilt controller mounted on outer anchor shell -> transforms inner .bf-card-3d.
   * Disabled under prefers-reduced-motion or while dragging in organize mode; clears will-change 450ms after leave.
   */
  private attachCardTilt(outerEl: HTMLElement, card3dEl: HTMLElement, maxDeg: number): void {
    let rafId = 0
    let pendingEvent: PointerEvent | null = null
    let cleanupTimer: ReturnType<typeof setTimeout> | null = null

    outerEl.addEventListener('pointerenter', () => {
      if (prefersReducedMotion() || this.organizeMode || this.draggingBotId !== null) return
      if (cleanupTimer) {
        clearTimeout(cleanupTimer)
        cleanupTimer = null
      }
      card3dEl.classList.add('is-tilting')
    })

    outerEl.addEventListener('pointermove', (ev) => {
      if (prefersReducedMotion() || this.organizeMode || this.draggingBotId !== null) return
      pendingEvent = ev
      if (rafId) return
      rafId = requestAnimationFrame(() => {
        rafId = 0
        const e = pendingEvent
        pendingEvent = null
        if (!e || this.organizeMode || this.draggingBotId !== null) return
        const r = outerEl.getBoundingClientRect()
        if (r.width <= 0 || r.height <= 0) return
        const px = Math.max(0, Math.min(1, (e.clientX - r.left) / r.width))
        const py = Math.max(0, Math.min(1, (e.clientY - r.top) / r.height))
        const rx = ((0.5 - py) * 2 * maxDeg).toFixed(2)
        const ry = ((px - 0.5) * 2 * maxDeg).toFixed(2)
        card3dEl.style.setProperty('--rx', `${rx}deg`)
        card3dEl.style.setProperty('--ry', `${ry}deg`)
        card3dEl.style.setProperty('--mx', `${(px * 100).toFixed(1)}%`)
        card3dEl.style.setProperty('--my', `${(py * 100).toFixed(1)}%`)
      })
    })

    outerEl.addEventListener('pointerleave', () => {
      if (rafId) {
        cancelAnimationFrame(rafId)
        rafId = 0
      }
      pendingEvent = null
      card3dEl.classList.remove('is-tilting')
      card3dEl.style.setProperty('--rx', '0deg')
      card3dEl.style.setProperty('--ry', '0deg')
      if (cleanupTimer) clearTimeout(cleanupTimer)
      cleanupTimer = setTimeout(() => {
        cleanupTimer = null
        card3dEl.style.willChange = ''
      }, 450)
    })
  }

  private buildRaisedSeal(
    seal: CardSealState,
    bellIndex: number,
    bot: FleetBotNode,
    cardEl: HTMLElement,
    msg: UiMessages
  ): HTMLElement | null {
    if (!seal || seal.kind === 'planned') return null

    if (seal.kind === 'bell') {
      const isCapsule = seal.count >= 2
      const badge = el(
        'button',
        `bf-seal bf-seal--bell bf-seal--bell-btn${isCapsule ? ' bf-seal--capsule' : ''}`
      )
      badge.type = 'button'
      badge.dataset.bellAction = '1'
      badge.title = msg.bellQuickDecideTooltip(seal.count)
      badge.setAttribute('aria-label', `${msg.sealNeedsYouAriaLabel(seal.count)} · ${msg.bellQuickDecideTooltip(seal.count)}`)
      badge.style.setProperty('--idx', String(bellIndex))
      badge.appendChild(createBellSvg('bf-bell-svg', true))
      if (isCapsule) {
        badge.appendChild(el('span', 'bf-seal-count', String(seal.count)))
      }
      badge.addEventListener('click', (e) => {
        e.stopPropagation()
        if (this.organizeMode) return
        if (bot.needsYouCount <= 1 && bot.needsYouItems.length > 0) {
          const first = bot.needsYouItems[0]
          void this.focusNeedsYou(bot.id, first.uid, first.chatId)
        } else {
          this.openBotDetail(bot, cardEl, {
            initialTab: 'tasks',
            focusFirstNeedsYouCta: true
          })
        }
      })
      return badge
    }

    if (seal.kind === 'gear') {
      const gearBadge = el('span', 'bf-seal bf-seal--gear')
      gearBadge.setAttribute('aria-label', msg.sealRunningAriaLabel)
      gearBadge.appendChild(createGearSvg('bf-gear-svg'))
      return gearBadge
    }

    if (seal.kind === 'hourglass') {
      const waitBadge = el('span', 'bf-seal bf-seal--waiting')
      waitBadge.setAttribute('aria-label', msg.sealWaitingAriaLabel(bot.waitingLabel))
      waitBadge.appendChild(createHourglassSvg('bf-hourglass-svg', true))
      return waitBadge
    }

    if (seal.kind === 'error') {
      const errBadge = el('span', 'bf-seal bf-seal--error')
      errBadge.setAttribute('aria-label', msg.sealErrorAriaLabel)
      errBadge.appendChild(createErrorSvg('bf-error-svg'))
      return errBadge
    }

    const doneBadge = el('span', 'bf-seal bf-seal--done')
    doneBadge.setAttribute('aria-label', msg.sealJustFinishedAriaLabel)
    doneBadge.appendChild(createCheckSvg('bf-check-svg', true))
    doneBadge.appendChild(el('span', 'bf-seal-sparkle'))
    return doneBadge
  }

  private buildInsetPlannedSeal(count: number, msg: UiMessages): HTMLElement {
    const badge = el('span', 'bf-inset-seal bf-inset-seal--planned')
    badge.setAttribute('aria-label', msg.sealPlannedAriaLabel(count))
    badge.appendChild(createPlannedSvg('bf-planned-svg'))
    return badge
  }

  private async focusBot(bot: FleetBotNode, cardEl?: HTMLElement): Promise<void> {
    if (bot.state === 'just_finished') {
      const nextOptimisticState = bot.plannedCount > 0 ? 'planned' : 'idle'
      const sealEl = cardEl?.querySelector('.bf-seal--done')
      if (sealEl) {
        sealEl.classList.add('bf-seal--clearing')
        setTimeout(() => {
          bot.state = nextOptimisticState
          bot.justFinishedAt = null
          bot.unread = false
          this.render()
        }, 160)
      } else {
        bot.state = nextOptimisticState
        bot.justFinishedAt = null
        bot.unread = false
        this.render()
      }
    }
    try {
      const res = await orca.plugin.request('fleet.focusBot', { botId: bot.id })
      if (!res.ok) {
        const { msg } = this.getMsg()
        this.showUndoToast(msg.toastFocusFailed)
      }
    } catch {
      const { msg } = this.getMsg()
      this.showUndoToast(msg.toastFocusFailed)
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

  private async focusWorker(botId: string, workerId: string): Promise<void> {
    try {
      const res = await orca.plugin.request('fleet.focusWorker', { botId, workerId })
      if (!res.ok) {
        const { msg } = this.getMsg()
        this.showUndoToast(msg.toastFocusFailed)
      }
    } catch {
      const { msg } = this.getMsg()
      this.showUndoToast(msg.toastFocusFailed)
    }
  }

  private async focusNeedsYou(
    botId: string,
    itemUid?: string,
    chatId?: string | null
  ): Promise<void> {
    try {
      const res = await orca.plugin.request('fleet.focusNeedsYou', { botId, itemUid, chatId })
      if (!res.ok) {
        const { msg } = this.getMsg()
        this.showUndoToast(msg.toastFocusFailed)
      }
    } catch {
      const { msg } = this.getMsg()
      this.showUndoToast(msg.toastFocusFailed)
    }
  }

  private async focusPeerCollab(
    helperBotId: string,
    targetChatId?: string | null,
    topicShort?: string | null
  ): Promise<void> {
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
    } catch {
      const { msg } = this.getMsg()
      this.showUndoToast(msg.toastFocusFailed)
    }
  }

  private openExternalPr(url: string): void {
    if (!isSafeExternalUrl(url)) return
    void orca.shell?.openExternal(url).catch(() => {})
  }

  private getSettledCompletions(snap: FleetSnapshot): FleetRecentCompletion[] {
    return filterSettledCompletions(snap.recentCompletions ?? [], snap.bots)
  }

  private hasUnreadCompletion(snap: FleetSnapshot, botId: string): boolean {
    return (snap.recentCompletions ?? []).some((c) => c.botId === botId && c.readAt === null)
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
      // Keep tray open per spec so user sees rows & dock pill transition to cool gray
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
    const settledCount = this.snapshot ? this.getSettledCompletions(this.snapshot).length : prevItems.length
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

  private async focusCompletion(id: string): Promise<void> {
    if (this.popover?.kind === 'receipt-tray') {
      this.popover = null
    }
    if (this.snapshot?.recentCompletions) {
      const nowMs = Date.now()
      const targetItem = this.snapshot.recentCompletions.find((c) => c.id === id)
      this.snapshot = {
        ...this.snapshot,
        recentCompletions: this.snapshot.recentCompletions.map((c) =>
          c.readAt === null && (c.id === id || (targetItem && c.botId === targetItem.botId))
            ? { ...c, readAt: nowMs }
            : c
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
    } catch {
      const { msg } = this.getMsg()
      this.showUndoToast(msg.toastFocusFailed)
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
    this.popover = null
    const { msg } = this.getMsg()
    const clean = name.trim()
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
    this.popover = null
    const { msg } = this.getMsg()
    const clean = name.trim()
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
    const oldGrp = this.snapshot?.groups.find((g) => g.id === groupId)
    const oldName = oldGrp ? getLocalizedGroupName(oldGrp, locale) : ''
    try {
      const res = await orca.plugin.request('fleet.deleteGroup', { groupId })
      if (res.ok) {
        this.snapshot = res.snapshot
        if (this.selectedGroupId === groupId) {
          this.lens = 'overview'
          this.selectedGroupId = null
        }
        this.showUndoToast(msg.toastDeletedGroup(oldName), res.undoToken)
      }
    } catch {
      // ignore
    }
  }

  private async recomputeUnlocked(): Promise<void> {
    const { msg } = this.getMsg()
    try {
      const res = await orca.plugin.request('fleet.recomputeUnlocked', undefined)
      if (res.ok) {
        this.snapshot = res.snapshot
        this.showUndoToast(msg.toastRecomputed, res.undoToken)
      }
    } catch {
      // ignore
    }
  }

  private async dismissAutoBanner(enterOrganize: boolean): Promise<void> {
    if (enterOrganize) this.organizeMode = true
    try {
      const res = await orca.plugin.request('fleet.dismissAutoBanner', undefined)
      if (res.ok) this.snapshot = res.snapshot
    } catch {
      // ignore
    }
    this.render()
  }

  render(): void {
    const { locale, msg } = this.getMsg()
    this.lastRenderedLocale = locale
    this.clearFadeTimers()
    this.spotlight.clear()
    this.root.classList.toggle('is-organize', this.organizeMode && this.viewMode === 'fleet')
    this.root.classList.toggle('is-wide', this.width >= 420)
    this.root.classList.toggle('is-ultrawide', this.width >= 720)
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
      this.contentHost.replaceChildren(errBox)
      return
    }

    const snap = this.snapshot
    this.latestSquadGraph = buildSquadGraph(snap.bots, Date.now())

    if (this.viewMode === 'squad') {
      const frag = document.createDocumentFragment()
      frag.appendChild(this.buildTopbar(snap, null, locale, msg))
      const stageH = Math.max(260, this.height - 36)
      frag.appendChild(
        this.squadStage.buildStageElement({
          graph: this.latestSquadGraph,
          width: this.width,
          height: stageH,
          msg,
          onRequestRerender: () => this.render()
        })
      )
      if (this.searchOpen) {
        frag.appendChild(this.buildSearchOverlay(snap, locale, msg))
      }
      if (this.themeMenuOpen) {
        frag.appendChild(this.buildThemeMenu(msg))
      }
      if (this.undoState) {
        frag.appendChild(this.buildUndoToast(this.undoState, msg))
      }
      this.contentHost.replaceChildren(frag)
      this.cardDetail.syncGhostSlot()
      if (this.themeMenuOpen) {
        const items = this.contentHost.querySelectorAll<HTMLElement>('.bf-theme-item')
        items[this.themeFocusIndex]?.focus()
      } else if (this.searchOpen) {
        const input = this.contentHost.querySelector<HTMLInputElement>('.bf-search-input')
        input?.focus()
      }
      return
    }

    const settledCompletions = this.getSettledCompletions(snap)
    if (this.popover?.kind === 'receipt-tray' && settledCompletions.length === 0) {
      this.popover = null
    }
    const showBanner = snap.autoBannerVisible && !this.organizeMode && this.lens === 'overview'
    const layout = computeTopologyLayout({
      width: this.width,
      height: this.height,
      lens: this.lens,
      selectedGroupId: this.selectedGroupId,
      groups: snap.groups,
      bots: snap.bots,
      activePage: this.activePage,
      idlePage: this.idlePage,
      filterNeedsYouOnly: this.filterNeedsYouOnly,
      organizeMode: this.organizeMode,
      showAutoBanner: showBanner,
      settledCompletionCount: !this.organizeMode ? settledCompletions.length : 0,
      standbyCollapsedOverride: this.standbyCollapsedOverride,
      squadGraph: this.latestSquadGraph,
      locale,
      theme: this.theme
    })
    const hasBottomDock = Boolean(layout.bottomDockRect && settledCompletions.length > 0)
    this.root.classList.toggle('has-receipt-dock', hasBottomDock)
    const shouldAnimateDockEntry = hasBottomDock && !this.receiptDockWasVisible
    this.receiptDockWasVisible = hasBottomDock

    // Sync clamped pages back
    this.activePage = layout.activePage
    this.idlePage = layout.idlePage

    const frag = document.createDocumentFragment()
    frag.appendChild(this.buildTopbar(snap, layout, locale, msg))

    if (this.lens === 'group' && this.organizeMode) {
      frag.appendChild(this.buildOrganizeDock(snap, locale, msg))
    }

    frag.appendChild(
      this.buildStage(snap, layout, locale, msg)
    )

    if (showBanner) {
      frag.appendChild(this.buildAutoBanner(snap, msg))
    }

    // Zone 3: Permanently bottom-anchored Completed Receipt Dock (outside .bf-stage, flex: 0 0 auto)
    if (hasBottomDock) {
      frag.appendChild(
        this.buildReceiptZone(snap, settledCompletions, shouldAnimateDockEntry, msg)
      )
    }

    if (this.searchOpen) {
      frag.appendChild(this.buildSearchOverlay(snap, locale, msg))
    }

    if (this.themeMenuOpen) {
      frag.appendChild(this.buildThemeMenu(msg))
    }

    if (this.popover) {
      const popEl = this.buildPopover(snap, locale, msg)
      if (popEl) frag.appendChild(popEl)
    }

    if (this.undoState) {
      frag.appendChild(this.buildUndoToast(this.undoState, msg))
    }

    this.contentHost.replaceChildren(frag)
    this.cardDetail.syncGhostSlot()
    this.scheduleJustFinishedFadeOuts(snap.bots)

    if (this.themeMenuOpen) {
      const items = this.contentHost.querySelectorAll<HTMLElement>('.bf-theme-item')
      items[this.themeFocusIndex]?.focus()
    } else if (this.searchOpen) {
      const input = this.contentHost.querySelector<HTMLInputElement>('.bf-search-input')
      input?.focus()
    } else if (this.popover?.inlineInputOpen) {
      this.popoverNeedsFocus = false
      const input = this.contentHost.querySelector<HTMLInputElement>('.bf-inline-input')
      input?.focus()
    } else if (this.popover && this.popoverNeedsFocus) {
      this.popoverNeedsFocus = false
      const firstItem = this.contentHost.querySelector<HTMLElement>(
        '.bf-popover .bf-menu-item:not([disabled])'
      )
      const popBox = this.contentHost.querySelector<HTMLElement>('.bf-popover')
      ;(firstItem ?? popBox)?.focus()
    }
  }

  private renderSkeleton(): void {
    const skel = el('div', 'bf-skeleton')
    skel.setAttribute('aria-busy', 'true')
    skel.appendChild(el('div', 'bf-skel-bar'))
    const row = el('div', 'bf-skel-row')
    for (let i = 0; i < 4; i += 1) row.appendChild(el('div', 'bf-skel-card'))
    skel.appendChild(row)
    this.contentHost.replaceChildren(skel)
  }

  private buildTopbar(
    snap: FleetSnapshot,
    layout: LayoutResult | null,
    locale: LocaleCode,
    msg: UiMessages
  ): HTMLElement {
    const bar = el('header', 'bf-topbar')
    const left = el('div', 'bf-topbar-left')
    const right = el('div', 'bf-topbar-right')

    const isGroupLens = this.viewMode === 'fleet' && layout?.lens === 'group' && Boolean(this.selectedGroupId)

    if (isGroupLens && this.selectedGroupId) {
      const grp = snap.groups.find((g) => g.id === this.selectedGroupId)
      const grpLabel = grp ? getLocalizedGroupName(grp, locale) : ''
      const count = snap.bots.filter((b) => b.groupId === this.selectedGroupId).length
      const backBtn = el(
        'button',
        'bf-back-btn',
        `${msg.backToOverviewPrefix} / ${grpLabel} (${count})`
      )
      backBtn.type = 'button'
      backBtn.title = msg.backToOverviewTooltip
      backBtn.addEventListener('click', () => this.exitGroupLens())
      left.appendChild(backBtn)
    } else {
      // Explicit Topbar Segmented Control: [ 艦隊總覽 | 戰隊協作 (N) ]
      const seg = el('div', 'bf-mode-seg')
      seg.setAttribute('role', 'tablist')
      seg.setAttribute('aria-label', msg.modeSwitchAriaLabel)

      const fleetTab = el(
        'button',
        `bf-mode-tab${this.viewMode === 'fleet' ? ' is-active' : ''}`,
        msg.modeFleetOverview
      )
      fleetTab.type = 'button'
      fleetTab.setAttribute('role', 'tab')
      fleetTab.setAttribute('aria-selected', String(this.viewMode === 'fleet'))
      fleetTab.tabIndex = this.viewMode === 'fleet' ? 0 : -1
      fleetTab.dataset.viewMode = 'fleet'
      fleetTab.addEventListener('click', () => {
        if (this.viewMode === 'fleet') return
        this.viewMode = 'fleet'
        this.popover = null
        this.render()
      })

      const activeEdges = this.latestSquadGraph.activeCollabEdgeCount
      const recentEdges = this.latestSquadGraph.recentCollabEdgeCount
      const squadTab = el(
        'button',
        `bf-mode-tab${this.viewMode === 'squad' ? ' is-active' : ''}`
      )
      squadTab.type = 'button'
      squadTab.setAttribute('role', 'tab')
      squadTab.setAttribute('aria-selected', String(this.viewMode === 'squad'))
      squadTab.tabIndex = this.viewMode === 'squad' ? 0 : -1
      squadTab.dataset.viewMode = 'squad'
      squadTab.appendChild(el('span', 'bf-mode-tab-label', msg.modeSquadCollab))
      if (activeEdges > 0) {
        squadTab.appendChild(el('span', 'bf-seg-count', String(activeEdges)))
      } else if (recentEdges > 0) {
        const recentDot = el('span', 'bf-seg-dot--recent')
        recentDot.setAttribute('aria-hidden', 'true')
        squadTab.appendChild(recentDot)
        const recentTip = msg.squadTabRecentTooltip(recentEdges)
        squadTab.title = recentTip
        squadTab.setAttribute('aria-label', recentTip)
      }
      squadTab.addEventListener('click', () => {
        if (this.viewMode === 'squad') return
        this.openSquadView()
      })

      seg.appendChild(fleetTab)
      seg.appendChild(squadTab)
      seg.addEventListener('keydown', (e) => {
        if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
          e.preventDefault()
          if (this.viewMode === 'fleet') {
            this.openSquadView()
            requestAnimationFrame(() =>
              this.contentHost.querySelector<HTMLElement>('[data-view-mode="squad"]')?.focus()
            )
          } else {
            this.viewMode = 'fleet'
            this.popover = null
            this.render()
            requestAnimationFrame(() =>
              this.contentHost.querySelector<HTMLElement>('[data-view-mode="fleet"]')?.focus()
            )
          }
        }
      })
      left.appendChild(seg)

      if (this.viewMode === 'fleet' && !this.organizeMode) {
        // Zone 1 explicit clickable Needs-you filter toggle chip (replaces hidden filter on YOU hub)
        const nyCount = snap.summary.needsYouBots
        const isZeroIdleNy = nyCount === 0 && !this.filterNeedsYouOnly
        const nyFilterBtn = el(
          'button',
          `bf-filter-chip bf-filter-chip--ny${this.filterNeedsYouOnly ? ' is-active' : ''}${nyCount > 0 ? ' has-count' : ''}${isZeroIdleNy ? ' is-zero' : ''}`
        )
        nyFilterBtn.type = 'button'
        nyFilterBtn.dataset.filterNy = '1'
        nyFilterBtn.disabled = isZeroIdleNy
        nyFilterBtn.setAttribute('aria-pressed', String(this.filterNeedsYouOnly))
        nyFilterBtn.title = this.filterNeedsYouOnly ? msg.hubTooltipShowAll : msg.hubTooltipFilterNy
        const showCompactChip = this.width < 410
        nyFilterBtn.setAttribute(
          'aria-label',
          msg.filterNeedsYouChipLabel(nyCount)
        )
        if (this.theme === 'cvd' || nyCount > 0 || this.filterNeedsYouOnly) {
          nyFilterBtn.appendChild(el('span', 'bf-filter-chip-glyph', '▲'))
        } else {
          nyFilterBtn.appendChild(el('span', `bf-dot ${isZeroIdleNy ? 'bf-dot--muted' : 'bf-dot--amber'}`))
        }
        nyFilterBtn.appendChild(
          el(
            'span',
            'bf-filter-chip-text bf-tabular-nums',
            showCompactChip ? String(nyCount) : msg.filterNeedsYouChipLabel(nyCount)
          )
        )
        nyFilterBtn.addEventListener('click', () => {
          if (nyCount === 0 && !this.filterNeedsYouOnly) return
          this.filterNeedsYouOnly = !this.filterNeedsYouOnly
          this.activePage = 0
          if (this.filterNeedsYouOnly) {
            this.announce(msg.liveFilterNeedsYouOn(nyCount))
          } else {
            this.announce(msg.liveFilterNeedsYouOff(snap.bots.length))
          }
          this.render()
        })
        left.appendChild(nyFilterBtn)

        const runZero = snap.summary.runningBots === 0
        const runPill = el('span', `bf-summary-pill${runZero ? ' is-zero' : ''}`)
        runPill.setAttribute(
          'aria-label',
          msg.summaryAriaLabel(snap.summary.needsYouBots, snap.summary.runningBots)
        )
        const runSpan = el('span', `bf-summary-run${runZero ? ' is-zero' : ''}`)
        if (this.theme === 'cvd') {
          runSpan.appendChild(
            el(
              'span',
              `bf-summary-cvd-glyph ${runZero ? 'bf-summary-cvd-glyph--muted' : 'bf-summary-cvd-glyph--blue'}`,
              runZero ? '○' : '●'
            )
          )
        } else {
          runSpan.appendChild(el('span', `bf-dot ${runZero ? 'bf-dot--muted' : 'bf-dot--blue'}`))
        }
        runSpan.appendChild(document.createTextNode(String(snap.summary.runningBots)))
        runPill.appendChild(runSpan)
        left.appendChild(runPill)
      }
    }

    if (this.viewMode === 'fleet' && this.organizeMode) {
      const recomputeBtn = el('button', 'bf-btn', msg.recomputeUnlocked)
      recomputeBtn.type = 'button'
      recomputeBtn.title = msg.recomputeUnlockedTooltip
      recomputeBtn.addEventListener('click', () => void this.recomputeUnlocked())
      right.appendChild(recomputeBtn)
    }

    // Icon-only Theme Switcher (28x28px, no caret) — hidden during organizeMode to free 86px
    if (!this.organizeMode) {
      right.appendChild(this.buildThemeSwitcher(msg))
    }

    if (!isGroupLens && !this.organizeMode) {
      const searchBtn = el('button', 'bf-btn bf-btn-icon')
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
      if (this.searchOpen) searchBtn.classList.add('is-active')
      searchBtn.addEventListener('click', () => {
        if (!this.searchOpen) this.captureOverlayFocus(searchBtn, '[data-search-toggle="1"]')
        this.searchOpen = !this.searchOpen
        this.searchQuery = ''
        this.lastAnnouncedSearchCount = null
        this.popover = null
        this.themeMenuOpen = false
        if (this.searchOpen && this.cardDetail.isOpen()) {
          this.cardDetail.close()
        }
        this.render()
        if (!this.searchOpen) this.restoreOverlayFocus()
      })
      right.appendChild(searchBtn)
    }

    if (this.viewMode === 'fleet') {
      const orgBtn = el('button', 'bf-btn', this.organizeMode ? msg.done : msg.organize)
      orgBtn.type = 'button'
      if (this.organizeMode) orgBtn.classList.add('is-active')
      orgBtn.addEventListener('click', () => {
        this.organizeMode = !this.organizeMode
        this.themeMenuOpen = false
        this.popover = null
        this.render()
      })
      right.appendChild(orgBtn)
    }

    if (isGroupLens && this.selectedGroupId) {
      const grpMore = el('button', 'bf-btn bf-btn-icon', '⋯')
      grpMore.type = 'button'
      grpMore.title = msg.groupActionsLabel
      grpMore.setAttribute('aria-label', msg.groupActionsLabel)
      grpMore.setAttribute('data-group-more', '1')
      grpMore.addEventListener('click', (e) => {
        e.stopPropagation()
        this.captureOverlayFocus(grpMore, '[data-group-more="1"]')
        this.setExclusivePopover({
          kind: 'group-menu',
          anchorX: Math.max(8, this.width - 200),
          anchorY: 40,
          groupId: this.selectedGroupId ?? undefined
        })
        this.render()
      })
      right.appendChild(grpMore)
    }

    bar.appendChild(left)
    bar.appendChild(right)
    return bar
  }

  private buildThemeSwitcher(msg: UiMessages): HTMLElement {
    const trigger = el('button', `bf-btn bf-btn-icon bf-theme-btn${this.themeMenuOpen ? ' is-active' : ''}`)
    trigger.type = 'button'
    trigger.dataset.themeToggle = '1'
    trigger.setAttribute('aria-haspopup', 'menu')
    trigger.setAttribute('aria-expanded', String(this.themeMenuOpen))
    trigger.setAttribute('aria-label', msg.themeButtonAriaLabel)
    trigger.title = msg.themeButtonTooltip(this.getThemeDisplayName(this.theme, msg))
    trigger.appendChild(createThemeIconSvg(this.theme, 'bf-theme-icon'))
    trigger.addEventListener('click', (e) => {
      e.stopPropagation()
      this.themeMenuOpen = !this.themeMenuOpen
      if (this.themeMenuOpen) {
        this.popover = null
        this.searchOpen = false
        if (this.cardDetail.isOpen()) this.cardDetail.close()
        this.themeFocusIndex = Math.max(0, FLEET_THEMES.indexOf(this.theme))
      }
      this.render()
    })
    trigger.addEventListener('keydown', (e) => {
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        e.preventDefault()
        this.themeMenuOpen = true
        this.popover = null
        this.searchOpen = false
        if (this.cardDetail.isOpen()) this.cardDetail.close()
        this.themeFocusIndex = Math.max(0, FLEET_THEMES.indexOf(this.theme))
        this.render()
      }
    })
    return trigger
  }

  private buildThemeMenu(msg: UiMessages): HTMLElement {
    return buildThemeMenuElement({
      activeTheme: this.theme,
      msg,
      onSelect: (themeKey) => {
        void this.selectTheme(themeKey)
      },
      onFocusIndexChange: (nextIdx) => {
        this.themeFocusIndex = nextIdx
      },
      onEscape: () => {
        this.themeMenuOpen = false
        this.render()
        this.restoreThemeTriggerFocus()
      }
    })
  }

  private buildOrganizeDock(snap: FleetSnapshot, locale: LocaleCode, msg: UiMessages): HTMLElement {
    const dock = el('div', 'bf-dock')
    dock.setAttribute('aria-label', msg.dockAriaLabel)
    dock.appendChild(el('span', 'bf-dock-label', msg.dockDragPrefix))

    for (const grp of snap.groups) {
      if (grp.id === this.selectedGroupId) continue
      const chip = el('button', 'bf-dock-chip', getLocalizedGroupName(grp, locale))
      chip.type = 'button'
      chip.addEventListener('dragover', (e) => {
        e.preventDefault()
        chip.classList.add('is-drag-over')
      })
      chip.addEventListener('dragleave', () => chip.classList.remove('is-drag-over'))
      chip.addEventListener('drop', (e) => {
        e.preventDefault()
        chip.classList.remove('is-drag-over')
        const botId = e.dataTransfer?.getData('text/plain') || this.draggingBotId
        if (botId) void this.moveBot(botId, grp.id)
      })
      dock.appendChild(chip)
    }

    const addChip = el('button', 'bf-dock-chip', msg.newGroupShort)
    addChip.type = 'button'
    addChip.dataset.dockNewGroup = '1'
    addChip.addEventListener('click', () => {
      this.captureOverlayFocus(addChip, '[data-dock-new-group="1"]')
      this.setExclusivePopover({
        kind: 'new-group',
        anchorX: Math.max(8, this.width - 210),
        anchorY: 72,
        inlineInputOpen: true,
        inlineMode: 'create'
      })
      this.render()
    })
    dock.appendChild(addChip)
    return dock
  }

  private buildYouCommanderHub(
    snap: FleetSnapshot,
    layout: LayoutResult,
    msg: UiMessages
  ): HTMLElement {
    const isCompactHub = layout.hubRect.h <= YOU_HUB_COMPACT_HEIGHT
    const hub = el(
      'div',
      `bf-hub bf-hub--you${this.filterNeedsYouOnly ? ' is-filter-ny' : ''}${isCompactHub ? ' is-compact' : ''}`
    )
    hub.style.left = `${layout.hubRect.x}px`
    hub.style.top = `${layout.hubRect.y}px`
    hub.style.width = `${layout.hubRect.w}px`
    hub.style.height = `${layout.hubRect.h}px`

    // Independent Chromium edge-only refraction backing layer (center text zone masked out)
    const refractLayer = el('span', 'bf-hub-refract')
    refractLayer.setAttribute('aria-hidden', 'true')
    hub.appendChild(refractLayer)

    // Left zone: independent circular avatar button (28px / 30px)
    const avatarBtn = el('button', 'bf-you-avatar-btn')
    avatarBtn.type = 'button'
    avatarBtn.title = msg.ownerAvatarButtonTooltip
    avatarBtn.setAttribute('aria-label', msg.ownerAvatarButtonAriaLabel)

    if (snap.ownerAvatarDataUrl) {
      const img = document.createElement('img')
      img.className = 'bf-you-avatar-img'
      img.src = snap.ownerAvatarDataUrl
      img.alt = ''
      avatarBtn.appendChild(img)
    } else {
      avatarBtn.appendChild(createDefaultCommanderSvg())
    }
    const camOverlay = el('span', 'bf-you-cam')
    camOverlay.appendChild(createCameraMicroSvg())
    avatarBtn.appendChild(camOverlay)

    avatarBtn.addEventListener('click', (e) => {
      e.stopPropagation()
      if (snap.ownerAvatarDataUrl) {
        this.openOwnerAvatarMenu(layout.hubRect.x, layout.hubRect.y + layout.hubRect.h + 42, avatarBtn)
      } else {
        this.fileInput.click()
      }
    })

    // Right zone: compact YOU identity anchor (explicit Needs-you filter moved to Zone 1 Topbar HUD)
    const bodyLabel = el('div', 'bf-you-body-btn bf-you-body-static')
    bodyLabel.appendChild(el('span', 'bf-hub-label', layout.hubLabel))
    const hubDivider = el('span', 'bf-hub-divider')
    hubDivider.setAttribute('aria-hidden', 'true')
    bodyLabel.appendChild(hubDivider)
    bodyLabel.appendChild(el('span', 'bf-hub-sub', layout.hubSublabel))

    hub.addEventListener('contextmenu', (e) => {
      e.preventDefault()
      this.openOwnerAvatarMenu(e.clientX, e.clientY)
    })

    hub.appendChild(avatarBtn)
    hub.appendChild(bodyLabel)
    return hub
  }

  private buildStage(
    snap: FleetSnapshot,
    layout: LayoutResult,
    locale: LocaleCode,
    msg: UiMessages
  ): HTMLElement {
    const stage = el('section', 'bf-stage')
    if (this.inLensTransition) stage.classList.add('is-lens-transition')
    if (layout.standbyShelf.mode === 'expanded-hero') {
      stage.classList.add('is-standby-hero')
    }

    const topoHeight =
      layout.lens === 'overview' && layout.standbyShelf.mode !== 'hidden'
        ? layout.topologyContentHeight
        : layout.canvasHeight

    const topoLayer = el('div', 'bf-topology-layer')
    topoLayer.style.height = `${topoHeight}px`

    // Style 1 Architectural Rounded Bus SVG edge layer (0 SMIL motion, <=12 capped comet tails)
    const edgesSvg = createFiberEdgesSvg(layout.edges, layout.canvasWidth, topoHeight)
    topoLayer.appendChild(edgesSvg)

    // Scheme A: Persistent Under-Card Collab Arc Rail SVG layer (z-index: 4, static ambient dashed arcs)
    if (layout.lens === 'overview' && layout.collabRail.arcs.length > 0) {
      topoLayer.appendChild(
        this.buildAmbientCollabArcsSvg(
          layout.collabRail,
          layout.canvasWidth,
          topoHeight,
          topoLayer,
          msg
        )
      )
    }

    // HTML card layer
    const nodesLayer = el('div', 'bf-nodes')

    // Tier 1 Hub
    if (layout.lens === 'overview') {
      nodesLayer.appendChild(this.buildYouCommanderHub(snap, layout, msg))
    } else {
      const hub = el('button', 'bf-hub')
      hub.type = 'button'
      hub.style.left = `${layout.hubRect.x}px`
      hub.style.top = `${layout.hubRect.y}px`
      hub.style.width = `${layout.hubRect.w}px`
      hub.style.height = `${layout.hubRect.h}px`
      const refractLayer = el('span', 'bf-hub-refract')
      refractLayer.setAttribute('aria-hidden', 'true')
      hub.appendChild(refractLayer)
      hub.appendChild(el('span', 'bf-hub-label', layout.hubLabel))
      hub.appendChild(el('span', 'bf-hub-sub', layout.hubSublabel))
      hub.title = msg.hubTooltipBackOverview
      hub.addEventListener('click', () => this.exitGroupLens())
      nodesLayer.appendChild(hub)
    }

    // Tier 2 Group Bus (Overview)
    if (layout.lens === 'overview' && layout.groupNodes.length > 0) {
      this.appendGroupBus(nodesLayer, layout, locale, msg)
    }

    // Tier 3 Active Bots (Hero-Portrait Collectible Cards)
    let bellIdx = 0
    for (const item of layout.activeBots) {
      const seal = getCardSealState(item.bot)
      const currentBellIdx = seal?.kind === 'bell' ? bellIdx++ : 0
      nodesLayer.appendChild(
        this.buildBotCard(item, layout.fontSizePx, currentBellIdx, topoLayer, snap, layout.collabRail, msg)
      )
    }

    // Scheme A: Under-Card Collab Off-Page Dock Chips & Overflow "+N collab" capsule
    if (layout.lens === 'overview') {
      const activeBotWidthById = new Map<string, number>()
      for (const item of layout.activeBots) {
        activeBotWidthById.set(item.bot.id, item.rect.w)
      }
      for (const chip of layout.collabRail.offpageChips) {
        const ownerW = activeBotWidthById.get(chip.visibleBotId) ?? 999
        const ownerHasBadge = this.latestSquadGraph.overviewIndicatorsByBotId.has(chip.visibleBotId)
        if (shouldMergeOffpageChipIntoBadge(ownerW, ownerHasBadge)) {
          continue
        }
        nodesLayer.appendChild(this.buildOffpageCollabChip(chip, msg))
      }
      if (layout.collabRail.overflowCount > 0 && layout.collabRail.overflowPillRect) {
        nodesLayer.appendChild(
          this.buildCollabOverflowPill(
            layout.collabRail.overflowCount,
            layout.collabRail.overflowPillRect,
            msg
          )
        )
      }
    }

    // Inline active row pager (+N ›) — omitted when Overflow Active Strip is mounted to prevent signal duplication & card squeeze
    if (layout.activePageCount > 1 && layout.activeBots.length > 0 && layout.overflowActiveBots.length === 0) {
      const lastBot = layout.activeBots[layout.activeBots.length - 1]
      const pager = el('div', 'bf-pager')
      pager.style.left = `${Math.min(layout.canvasWidth - 34, lastBot.rect.x + lastBot.rect.w + 4)}px`
      pager.style.top = `${lastBot.rect.y + Math.max(0, Math.round((lastBot.rect.h - 60) / 2))}px`

      if (layout.activePage > 0) {
        const prevBtn = el('button', 'bf-pager-btn', '‹')
        prevBtn.type = 'button'
        prevBtn.title = msg.pagerPrevTooltip
        prevBtn.addEventListener('click', () => {
          this.activePage = Math.max(0, this.activePage - 1)
          this.render()
        })
        pager.appendChild(prevBtn)
      }
      const nextBtn = el(
        'button',
        'bf-pager-btn',
        layout.activePage < layout.activePageCount - 1 ? `+${layout.activeHiddenCount}›` : '1'
      )
      nextBtn.type = 'button'
      nextBtn.title = msg.pagerNextTooltip
      nextBtn.addEventListener('click', () => {
        this.activePage = (this.activePage + 1) % layout.activePageCount
        this.render()
      })
      pager.appendChild(nextBtn)
      nodesLayer.appendChild(pager)
    }

    // Tier 4 Leaf Chips (Workers / Needs-you with 5-state dedicated micro-motion)
    for (let leafIdx = 0; leafIdx < layout.leafNodes.length; leafIdx += 1) {
      nodesLayer.appendChild(this.buildLeafCard(layout.leafNodes[leafIdx], leafIdx, msg))
    }

    // P1.8: Hover / Focus full-chain path highlight (YOU -> Group -> Bot -> Leaf), non-conflicting with Collab Spotlight
    this.attachTopologyChainHover(topoLayer, edgesSvg, nodesLayer, layout)

    // Empty-filter / 0-bot Standby Capsule (never floats over idle bots — Zone 2B Standby Shelf replaces it!)
    if (layout.standbyCapsuleRect) {
      const text =
        layout.lens === 'group'
          ? msg.standbyEmptyGroup
          : this.filterNeedsYouOnly
            ? msg.standbyNoNeedsYou
            : msg.standbyAllIdle(snap.summary.totalBots)
      const cap = el('div', 'bf-standby', text)
      cap.style.left = `${layout.standbyCapsuleRect.x}px`
      cap.style.top = `${layout.standbyCapsuleRect.y}px`
      cap.style.width = `${layout.standbyCapsuleRect.w}px`
      cap.style.height = `${layout.standbyCapsuleRect.h}px`
      nodesLayer.appendChild(cap)
    }

    // Drill-Down Idle Mini-Portrait Collectible Matrix
    if (layout.idleSectionRect) {
      const box = el('section', 'bf-idle-box')
      box.setAttribute('aria-label', msg.idleMatrixAriaLabel)
      box.style.left = `${layout.idleSectionRect.x}px`
      box.style.top = `${layout.idleSectionRect.y}px`
      box.style.width = `${layout.idleSectionRect.w}px`
      box.style.height = `${layout.idleSectionRect.h}px`

      const hdr = el('div', 'bf-idle-header')
      hdr.appendChild(el('span', '', msg.idleMatrixHeader(layout.idleTotalCount)))
      if (layout.idlePageCount > 1) {
        const pager = el('div', 'bf-idle-pager')
        const prev = el('button', '', '‹')
        prev.type = 'button'
        prev.addEventListener('click', () => {
          this.idlePage = (this.idlePage - 1 + layout.idlePageCount) % layout.idlePageCount
          this.render()
        })
        const next = el('button', '', `${layout.idlePage + 1}/${layout.idlePageCount} ›`)
        next.type = 'button'
        next.addEventListener('click', () => {
          this.idlePage = (this.idlePage + 1) % layout.idlePageCount
          this.render()
        })
        pager.appendChild(prev)
        pager.appendChild(next)
        hdr.appendChild(pager)
      }
      box.appendChild(hdr)
      nodesLayer.appendChild(box)

      for (const idleItem of layout.idleBots) {
        nodesLayer.appendChild(this.buildIdleTile(idleItem, snap, msg))
      }
    }

    topoLayer.appendChild(nodesLayer)
    stage.appendChild(topoLayer)

    // Wire-free Overflow Active Strip (high viewport >= 640px & activeBots > row capacity)
    if (layout.lens === 'overview' && layout.overflowActiveBots.length > 0) {
      stage.appendChild(
        this.buildOverflowActiveStrip(layout.overflowActiveBots, layout.activePageCount, msg)
      )
    }

    // Zone 2B: Waist Collapsible Standby Shelf (or Hero Matrix when 0 active)
    if (layout.lens === 'overview' && layout.standbyShelf.mode !== 'hidden') {
      stage.appendChild(this.buildStandbyShelf(snap, layout, locale, msg))
    }

    return stage
  }

  private buildOverflowActiveStrip(
    overflowBots: readonly FleetBotNode[],
    activePageCount: number,
    msg: UiMessages
  ): HTMLElement {
    const strip = el('div', 'bf-overflow-strip')
    strip.setAttribute('aria-label', msg.overflowActiveLabel(overflowBots.length))
    strip.appendChild(
      el('span', 'bf-overflow-strip-label bf-tabular-nums', msg.overflowActiveLabel(overflowBots.length))
    )
    const row = el('div', 'bf-overflow-strip-chips')
    const isCvd = this.theme === 'cvd'
    for (const bot of overflowBots) {
      const chip = el('button', `bf-overflow-chip bf-overflow-chip--${bot.state}`)
      chip.type = 'button'
      chip.dataset.botId = bot.id
      const stateLabel =
        bot.state === 'needs_you' || bot.state === 'running_needs_you'
          ? msg.badgeNeedsYou
          : bot.state === 'waiting'
            ? msg.badgeWaiting
            : bot.state === 'error'
              ? msg.badgeError
              : bot.state === 'planned'
                ? msg.badgePlannedCount(Math.max(1, bot.plannedCount))
                : msg.badgeRunning
      chip.title = bot.specialty ? `${bot.name} (${stateLabel}) — ${bot.specialty}` : `${bot.name} (${stateLabel})`
      chip.setAttribute('aria-label', `${bot.name} · ${stateLabel}`)
      if (isCvd) {
        const glyph =
          bot.state === 'needs_you' || bot.state === 'running_needs_you'
            ? '▲'
            : bot.state === 'waiting'
              ? '◆'
              : bot.state === 'error'
                ? '✕'
                : bot.state === 'planned'
                  ? '□'
                  : '●'
        const cvdEl = el('span', `bf-overflow-chip-cvd bf-overflow-chip-cvd--${bot.state}`, glyph)
        cvdEl.setAttribute('aria-hidden', 'true')
        chip.appendChild(cvdEl)
      } else {
        const dot = el('span', `bf-overflow-chip-dot bf-overflow-chip-dot--${bot.state}`)
        dot.setAttribute('aria-hidden', 'true')
        chip.appendChild(dot)
      }
      chip.appendChild(el('span', 'bf-overflow-chip-name', bot.name))
      chip.addEventListener('click', (e) => {
        if (hasActiveTextSelection()) return
        if (e.metaKey || e.ctrlKey) {
          void this.focusBot(bot, chip)
          return
        }
        this.openBotDetail(bot, chip)
      })
      row.appendChild(chip)
    }
    strip.appendChild(row)

    if (activePageCount > 1) {
      const cycleBtn = el('button', 'bf-overflow-cycle-btn', '›')
      cycleBtn.type = 'button'
      cycleBtn.title = msg.pagerNextTooltip
      cycleBtn.setAttribute('aria-label', msg.pagerNextTooltip)
      cycleBtn.addEventListener('click', () => {
        this.activePage = (this.activePage + 1) % activePageCount
        this.render()
      })
      strip.appendChild(cycleBtn)
    }
    return strip
  }

  private buildStandbyShelf(
    snap: FleetSnapshot,
    layout: LayoutResult,
    locale: LocaleCode,
    msg: UiMessages
  ): HTMLElement {
    const shelfInfo = layout.standbyShelf
    const isHero = shelfInfo.mode === 'expanded-hero'
    const isCollapsed = shelfInfo.mode === 'collapsed-bar'
    const shelf = el(
      'section',
      `bf-standby-shelf${isHero ? ' is-hero' : isCollapsed ? ' is-collapsed' : ' is-waist'}`
    )
    shelf.setAttribute('aria-label', msg.standbyShelfTitle(shelfInfo.totalIdleCount))

    // Validate selected group filter still has standby bots
    const idleByGroup = new Map<string, FleetBotNode[]>()
    for (const b of shelfInfo.idleBots) {
      const arr = idleByGroup.get(b.groupId) ?? []
      arr.push(b)
      idleByGroup.set(b.groupId, arr)
    }
    if (this.standbyGroupFilter && !idleByGroup.has(this.standbyGroupFilter)) {
      this.standbyGroupFilter = null
    }

    const header = el('div', 'bf-standby-shelf-header')
    const titleWrap = el('div', 'bf-standby-shelf-title-wrap')
    titleWrap.appendChild(
      el('span', 'bf-standby-shelf-title bf-tabular-nums', msg.standbyShelfTitle(shelfInfo.totalIdleCount))
    )

    // Group quick-filter chips (when expanded or compact group tags when collapsed)
    const chips = el('div', 'bf-standby-filter-chips')
    if (!isCollapsed && idleByGroup.size > 1) {
      const allBtn = el(
        'button',
        `bf-standby-chip${this.standbyGroupFilter === null ? ' is-active' : ''}`,
        msg.standbyShelfFilterAll
      )
      allBtn.type = 'button'
      allBtn.setAttribute('aria-pressed', String(this.standbyGroupFilter === null))
      allBtn.addEventListener('click', () => {
        this.standbyGroupFilter = null
        this.render()
      })
      chips.appendChild(allBtn)

      for (const grp of snap.groups) {
        const count = idleByGroup.get(grp.id)?.length ?? 0
        if (count === 0) continue
        const isSel = this.standbyGroupFilter === grp.id
        const gBtn = el(
          'button',
          `bf-standby-chip bf-tabular-nums${isSel ? ' is-active' : ''}`,
          `${getLocalizedGroupName(grp, locale)} ${count}`
        )
        gBtn.type = 'button'
        gBtn.setAttribute('aria-pressed', String(isSel))
        gBtn.addEventListener('click', () => {
          this.standbyGroupFilter = isSel ? null : grp.id
          this.render()
        })
        chips.appendChild(gBtn)
      }
    } else if (isCollapsed) {
      const grpSummary = snap.groups
        .filter((g) => (idleByGroup.get(g.id)?.length ?? 0) > 0)
        .slice(0, 3)
        .map((g) => `${getLocalizedGroupName(g, locale)} ${idleByGroup.get(g.id)!.length}`)
        .join(' · ')
      if (grpSummary) {
        chips.appendChild(el('span', 'bf-standby-collapsed-summary bf-tabular-nums', grpSummary))
      }
    }
    titleWrap.appendChild(chips)
    header.appendChild(titleWrap)

    const canToggleShelf = !isHero && (!isCollapsed || shelfInfo.canExpand)
    if (canToggleShelf) {
      const toggleBtn = el('button', 'bf-standby-toggle', isCollapsed ? '▴' : '▾')
      toggleBtn.type = 'button'
      toggleBtn.dataset.standbyToggle = '1'
      toggleBtn.setAttribute('aria-expanded', String(!isCollapsed))
      const ariaLabel = isCollapsed
        ? msg.standbyShelfExpandAriaLabel
        : msg.standbyShelfCollapseAriaLabel
      toggleBtn.title = ariaLabel
      toggleBtn.setAttribute('aria-label', ariaLabel)
      toggleBtn.addEventListener('click', () => {
        this.standbyCollapsedOverride = !isCollapsed
        this.render()
      })
      header.appendChild(toggleBtn)
    }

    if (isCollapsed && shelfInfo.canExpand) {
      header.classList.add('is-clickable-bar')
      header.addEventListener('click', (e) => {
        if ((e.target as HTMLElement | null)?.closest('button')) return
        this.standbyCollapsedOverride = false
        this.render()
      })
    }

    shelf.appendChild(header)

    if (!isCollapsed) {
      const filteredIdle = this.standbyGroupFilter
        ? shelfInfo.idleBots.filter((b) => b.groupId === this.standbyGroupFilter)
        : shelfInfo.idleBots

      const grid = el('div', `bf-standby-grid${isHero ? ' is-hero' : ' is-waist'}`)
      grid.style.setProperty('--bf-standby-cols', String(Math.min(shelfInfo.cols, Math.max(3, filteredIdle.length))))
      for (const bot of filteredIdle) {
        grid.appendChild(
          this.buildIdleTile(
            { bot, rect: { x: 0, y: 0, w: 84, h: 76 }, compact: true },
            snap,
            msg,
            true
          )
        )
      }
      shelf.appendChild(grid)
    }

    return shelf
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

  private toggleReceiptTray(anchorX: number, anchorY: number, triggerEl: HTMLElement): void {
    if (this.popover?.kind === 'receipt-tray') {
      this.popover = null
      this.popoverNeedsFocus = false
      this.render()
      this.restoreOverlayFocus()
      return
    }
    this.captureOverlayFocus(triggerEl, '[data-receipt-dock="1"]')
    this.receiptTrayAnimateNext = true
    this.setExclusivePopover({
      kind: 'receipt-tray',
      anchorX,
      anchorY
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
    const total = settled.length
    const unread = settled.filter((c) => c.readAt === null).length
    const isUnread = unread > 0
    const isOpen = this.popover?.kind === 'receipt-tray'
    const isWide = this.width >= 420
    const isTerminal = this.theme === 'terminal'
    const arrow = isOpen ? '▾' : '▴'

    const btn = el(
      'button',
      `bf-receipt-dock${isUnread ? ' is-unread' : ' is-read'}${isOpen ? ' is-open' : ''}${animateEntry ? ' is-entering' : ''}`
    )
    btn.type = 'button'
    btn.dataset.receiptDock = '1'
    btn.setAttribute('aria-expanded', String(isOpen))
    btn.setAttribute('aria-controls', 'bf-receipt-tray')
    btn.setAttribute('aria-label', msg.receiptDockAriaLabel(total, unread))

    if (isTerminal) {
      const label = isUnread
        ? `[✓ ${total} DONE · ${unread} NEW ${arrow}]`
        : `[✓ ${total} DONE ${arrow}]`
      btn.appendChild(el('span', 'bf-receipt-dock-text bf-tabular-nums', label))
    } else {
      btn.appendChild(this.buildReceiptAvatarStack(snap, coalesced, isWide ? 3 : 2))
      const checkEl = el('span', 'bf-receipt-dock-check', '✓')
      checkEl.setAttribute('aria-hidden', 'true')
      btn.appendChild(checkEl)

      if (isWide) {
        const latestGroup = coalesced[0]
        const latestItem = latestGroup?.latest
        const leadText =
          total === 1 && latestGroup
            ? msg.receiptDockWideLeadSingle(latestGroup.botName)
            : msg.receiptDockWideLeadMulti(latestGroup?.botName ?? '', total)
        const summaryText = latestItem?.summary || msg.receiptFallbackSummary
        const relTime = latestItem ? formatRelativeTime(latestItem.completedAt, Date.now(), msg) : ''
        const wideBody = el('span', 'bf-receipt-dock-text bf-tabular-nums')
        wideBody.appendChild(el('span', 'bf-receipt-dock-lead', leadText))
        if (isUnread) {
          wideBody.appendChild(el('span', 'bf-receipt-dock-sep', '\u00a0·\u00a0'))
          wideBody.appendChild(el('span', 'bf-receipt-dock-unread', msg.receiptSectionUnread(unread)))
        }
        wideBody.appendChild(el('span', 'bf-receipt-dock-sep', '\u00a0·\u00a0'))
        wideBody.appendChild(
          el(
            'span',
            'bf-receipt-dock-summary',
            `${msg.receiptDockLatestPrefix}${summaryText}${relTime ? ` (${relTime})` : ''}`
          )
        )
        btn.appendChild(wideBody)
        const cta = el('span', 'bf-receipt-dock-cta')
        cta.appendChild(el('span', '', msg.receiptDockViewLabel))
        cta.appendChild(createChevronUpSvg('bf-receipt-dock-chevron'))
        btn.appendChild(cta)
      } else {
        const narrowText = isUnread
          ? msg.receiptDockNarrowUnread(total, unread)
          : msg.receiptDockNarrowRead(total)
        btn.appendChild(el('span', 'bf-receipt-dock-text bf-tabular-nums', narrowText))
        btn.appendChild(createChevronUpSvg('bf-receipt-dock-chevron'))
      }
    }

    btn.addEventListener('click', (e) => {
      e.stopPropagation()
      this.toggleReceiptTray(Math.round(this.width / 2), this.height - 36, btn)
    })
    return btn
  }

  private appendGroupBus(
    container: HTMLElement,
    layout: LayoutResult,
    locale: LocaleCode,
    msg: UiMessages
  ): void {
    const first = layout.groupNodes[0]
    const stripBuffer = 4
    const strip = el('div', `bf-group-strip${layout.groupsScrollable ? ' is-scrollable' : ''}`)
    strip.style.top = `${first.rect.y - stripBuffer}px`
    strip.style.height = `${first.rect.h + stripBuffer * 2}px`

    const inner = el('div')
    inner.style.position = 'relative'
    inner.style.height = `${first.rect.h + stripBuffer * 2}px`
    inner.style.width = `${Math.max(layout.canvasWidth, layout.groupStripContentWidth + 20)}px`

    const expandedBots = layout.activeBots.map((b) => b.bot)
    for (const gn of layout.groupNodes) {
      const ringGroupBell = shouldGroupBellRing(gn.group.id, gn.needsYouCount, expandedBots)
      inner.appendChild(
        this.buildGroupCard(gn, first.rect.y - stripBuffer, ringGroupBell, locale, msg)
      )
    }

    if (layout.newGroupCardRect) {
      const r = layout.newGroupCardRect
      const addCard = el('button', 'bf-group-card bf-group-card--new', msg.newGroupShort)
      addCard.type = 'button'
      addCard.style.left = `${r.x}px`
      addCard.style.top = `${stripBuffer}px`
      addCard.style.width = `${r.w}px`
      addCard.style.height = `${r.h}px`
      addCard.addEventListener('click', (e) => {
        e.stopPropagation()
        this.captureOverlayFocus(addCard, '.bf-group-card--new')
        this.setExclusivePopover({
          kind: 'new-group',
          anchorX: Math.min(this.width - 210, Math.max(8, r.x - 60)),
          anchorY: r.y + r.h + 42,
          inlineInputOpen: true,
          inlineMode: 'create'
        })
        this.render()
      })
      inner.appendChild(addCard)
    }

    strip.appendChild(inner)
    container.appendChild(strip)
  }

  private buildGroupMicroRail(memberStates: readonly FleetBotNode['state'][]): HTMLElement {
    const rail = el('span', 'bf-group-micro-rail')
    rail.setAttribute('aria-hidden', 'true')
    const overflow = memberStates.length > 6
    const shown = overflow ? memberStates.slice(0, 5) : memberStates
    for (const st of shown) {
      const glyph =
        st === 'needs_you' || st === 'running_needs_you'
          ? '▲'
          : st === 'running'
            ? '●'
            : st === 'waiting'
              ? '◆'
              : st === 'just_finished'
                ? '✓'
                : st === 'planned'
                  ? '□'
                  : st === 'error'
                    ? '✕'
                    : '○'
      const dot = el('span', `bf-micro-dot bf-micro-dot--${st}`, glyph)
      rail.appendChild(dot)
    }
    if (overflow) {
      rail.appendChild(el('span', 'bf-micro-more', '+'))
    }
    return rail
  }

  private buildGroupStatusContent(
    gn: GroupSummaryNode,
    ringBell: boolean,
    msg: UiMessages
  ): HTMLElement {
    const dots = el('span', 'bf-group-dots')
    if (gn.needsYouCount > 0) {
      const nyStat = el('span', 'bf-group-stat bf-group-stat--amber')
      nyStat.appendChild(
        createBellSvg(`bf-group-bell-svg${ringBell ? ' is-ringing' : ''}`, false)
      )
      nyStat.appendChild(document.createTextNode(String(gn.needsYouCount)))
      dots.appendChild(nyStat)
    }
    if (gn.runningCount > 0) {
      const compactRun = gn.needsYouCount > 0 && gn.rect.w < 120
      const runStat = el('span', 'bf-group-stat bf-group-stat--blue')
      if (compactRun) {
        runStat.appendChild(el('span', 'bf-dot bf-dot--blue'))
        runStat.appendChild(document.createTextNode(String(gn.runningCount)))
      } else {
        runStat.appendChild(document.createTextNode(msg.badgeRunningCount(gn.runningCount)))
      }
      dots.appendChild(runStat)
    }
    if (gn.waitingCount > 0 && gn.needsYouCount === 0 && gn.runningCount === 0) {
      const waitStat = el('span', 'bf-group-stat bf-group-stat--waiting')
      waitStat.appendChild(createHourglassSvg('bf-group-check-svg', false))
      waitStat.appendChild(document.createTextNode(String(gn.waitingCount)))
      dots.appendChild(waitStat)
    } else if (gn.justFinishedCount > 0 && gn.needsYouCount === 0 && gn.runningCount === 0) {
      const finStat = el('span', 'bf-group-stat bf-group-stat--emerald')
      finStat.appendChild(createCheckSvg('bf-group-check-svg', false))
      finStat.appendChild(document.createTextNode(String(gn.justFinishedCount)))
      dots.appendChild(finStat)
    } else if (gn.plannedCount > 0 && gn.needsYouCount === 0 && gn.runningCount === 0) {
      const planStat = el('span', 'bf-group-stat bf-group-stat--planned')
      planStat.appendChild(createPlannedSvg('bf-group-check-svg'))
      planStat.appendChild(document.createTextNode(String(gn.plannedCount)))
      dots.appendChild(planStat)
    } else if (
      gn.dominantState === 'error' &&
      gn.needsYouCount === 0 &&
      gn.runningCount === 0 &&
      gn.waitingCount === 0 &&
      gn.justFinishedCount === 0 &&
      gn.plannedCount === 0
    ) {
      const errCount = gn.memberStates.filter((s) => s === 'error').length
      const errStat = el('span', 'bf-group-stat bf-group-stat--error', `!${errCount}`)
      dots.appendChild(errStat)
    }
    return dots
  }

  private buildGroupCard(
    gn: GroupSummaryNode,
    stripTopY: number,
    ringBell: boolean,
    locale: LocaleCode,
    msg: UiMessages
  ): HTMLElement {
    const displayName = getLocalizedGroupName(gn.group, locale)
    const isActive =
      gn.dominantState === 'needs_you' ||
      gn.dominantState === 'running_needs_you' ||
      gn.dominantState === 'running' ||
      gn.dominantState === 'waiting' ||
      gn.dominantState === 'just_finished' ||
      gn.dominantState === 'error'
    const card = el(
      'div',
      `bf-group-card bf-group-card--${gn.dominantState}${gn.compact ? ' is-compact' : ' is-wide'}${isActive ? ' is-active-bus' : ''}`
    )
    card.dataset.groupId = gn.group.id
    card.style.left = `${gn.rect.x}px`
    card.style.top = `${gn.rect.y - stripTopY}px`
    card.style.width = `${gn.rect.w}px`
    card.style.height = `${gn.rect.h}px`

    const hitBtn = el('button', 'bf-card-hit bf-group-hit')
    hitBtn.type = 'button'
    hitBtn.title = msg.groupCardTooltip(displayName, gn.botCount)
    hitBtn.setAttribute('aria-label', msg.groupCardTooltip(displayName, gn.botCount))
    hitBtn.addEventListener('click', () => {
      if (hasActiveTextSelection()) return
      this.enterGroupLens(gn.group.id)
    })
    hitBtn.addEventListener('keydown', (e) => {
      if (e.target !== hitBtn) return
      if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault()
        this.enterGroupLens(gn.group.id)
      }
    })
    card.appendChild(hitBtn)

    if (isActive) {
      const rail = el('span', 'bf-group-rail')
      rail.setAttribute('aria-hidden', 'true')
      card.appendChild(rail)
    }

    const head = el('div', 'bf-group-head')
    head.appendChild(el('div', 'bf-group-name', displayName))

    if (!gn.compact) {
      head.appendChild(el('span', 'bf-group-count', String(gn.botCount)))
      if (this.organizeMode) {
        const moreBtn = el('button', 'bf-group-more-btn', '⋯')
        moreBtn.type = 'button'
        moreBtn.title = msg.groupActionsLabel
        moreBtn.setAttribute('aria-label', `${displayName} · ${msg.groupActionsLabel}`)
        moreBtn.addEventListener('click', (e) => {
          e.stopPropagation()
          this.captureOverlayFocus(
            moreBtn,
            `[data-group-id="${escapeCssAttrValue(gn.group.id)}"] .bf-group-more-btn`
          )
          this.setExclusivePopover({
            kind: 'group-menu',
            anchorX: Math.min(this.width - 200, Math.max(8, gn.rect.x)),
            anchorY: gn.rect.y + gn.rect.h + 42,
            groupId: gn.group.id
          })
          this.render()
        })
        head.appendChild(moreBtn)
      } else {
        const chev = el('span', 'bf-group-chev', '›')
        chev.setAttribute('aria-hidden', 'true')
        head.appendChild(chev)
      }
    }
    card.appendChild(head)

    const meta = el('div', 'bf-group-meta')
    const statusDots = this.buildGroupStatusContent(gn, ringBell, msg)

    if (gn.compact) {
      meta.appendChild(el('span', 'bf-group-count', String(gn.botCount)))
      if (statusDots.childNodes.length > 0) {
        meta.appendChild(statusDots)
      } else {
        const chev = el('span', 'bf-group-chev bf-group-chev--compact', '›')
        chev.setAttribute('aria-hidden', 'true')
        meta.appendChild(chev)
      }
    } else {
      if (statusDots.childNodes.length > 0) {
        statusDots.classList.add('bf-group-status-pill')
        meta.appendChild(statusDots)
      } else if (gn.memberStates.length > 0) {
        meta.appendChild(this.buildGroupMicroRail(gn.memberStates))
      }
    }
    card.appendChild(meta)

    // Drop target in organize mode
    card.addEventListener('dragover', (e) => {
      if (!this.organizeMode) return
      e.preventDefault()
      card.classList.add('is-drag-over')
    })
    card.addEventListener('dragleave', () => card.classList.remove('is-drag-over'))
    card.addEventListener('drop', (e) => {
      if (!this.organizeMode) return
      e.preventDefault()
      card.classList.remove('is-drag-over')
      const botId = e.dataTransfer?.getData('text/plain') || this.draggingBotId
      if (botId) void this.moveBot(botId, gn.group.id)
    })

    return card
  }

  private buildQuickChatButton(
    bot: FleetBotNode,
    cardEl: HTMLElement,
    msg: UiMessages
  ): HTMLElement {
    const btn = el('button', 'bf-quick-chat-btn')
    btn.type = 'button'
    btn.dataset.quickChat = '1'
    btn.title = msg.quickChatTooltip
    btn.setAttribute('aria-label', msg.quickChatAriaLabel(bot.name))
    btn.appendChild(createQuickChatSvg('bf-quick-chat-svg'))
    btn.addEventListener('click', (e) => {
      e.stopPropagation()
      void this.focusBot(bot, cardEl)
    })
    btn.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' || e.key === ' ') {
        e.stopPropagation()
      }
    })
    return btn
  }

  private buildAmbientCollabArcsSvg(
    collabRail: OverviewCollabRailLayout,
    width: number,
    height: number,
    stageEl: HTMLElement,
    msg: UiMessages
  ): SVGSVGElement {
    return createAmbientCollabArcsSvg({
      collabRail,
      width,
      height,
      theme: this.theme,
      msg,
      onHoverArc: (arc, hitEl) => {
        if (this.organizeMode || this.draggingBotId !== null) return
        this.spotlight.activateArcSpotlight({
          stageEl,
          arc,
          sourceEl: hitEl,
          theme: this.theme,
          msg,
          onOpenSquad: (leadId) => this.openSquadView(leadId),
          onFocusPeerCollab: (helperId, chatId, topic) =>
            void this.focusPeerCollab(helperId, chatId, topic)
        })
      },
      onLeaveArc: (relatedTarget) => this.spotlight.scheduleClear(relatedTarget),
      onActivateArc: (arc) => {
        this.spotlight.clear()
        this.openSquadView(arc.leadBotId)
      }
    })
  }

  private buildOffpageCollabChip(
    chip: OverviewOffpageCollabChip,
    msg: UiMessages
  ): HTMLElement {
    const toneClass = chip.isHelperNeedsYou
      ? 'bf-collab-arc--amber'
      : `bf-collab-arc--slot-${chip.colorSlot}`
    const btn = el(
      'button',
      `bf-collab-offpage-chip ${toneClass}${chip.compact ? ' is-compact' : ''}`
    )
    btn.type = 'button'
    btn.dataset.collabOffpage = chip.peerBotId
    btn.dataset.collabOffpageOwner = chip.visibleBotId
    btn.style.left = `${chip.rect.x}px`
    btn.style.top = `${chip.rect.y}px`
    btn.style.maxWidth = `${chip.rect.w}px`
    btn.style.height = `${chip.rect.h}px`

    const tooltip =
      chip.direction === 'outbound'
        ? msg.collabArcOffpageOutboundTooltip(chip.peerBotName)
        : msg.collabArcOffpageInboundTooltip(chip.peerBotName)
    btn.title = tooltip
    btn.setAttribute('aria-label', tooltip)

    if (this.theme === 'cvd') {
      const sym = chip.isHelperNeedsYou
        ? `▲${SQUAD_CVD_SHAPES[chip.colorSlot]}`
        : SQUAD_CVD_SHAPES[chip.colorSlot]
      btn.appendChild(el('span', 'bf-collab-offpage-cvd', sym))
    } else {
      btn.appendChild(el('span', 'bf-collab-offpage-dot'))
    }
    btn.appendChild(el('span', 'bf-collab-offpage-label', chip.label))

    btn.addEventListener('click', (e) => {
      e.stopPropagation()
      this.spotlight.clear()
      this.openSquadView(chip.leadBotId)
    })
    return btn
  }

  private buildCollabOverflowPill(
    overflowCount: number,
    rect: { x: number; y: number; w: number; h: number },
    msg: UiMessages
  ): HTMLElement {
    const btn = el('button', 'bf-collab-overflow-pill', msg.collabArcOverflowLabel(overflowCount))
    btn.type = 'button'
    btn.dataset.collabOverflow = '1'
    btn.style.left = `${rect.x}px`
    btn.style.top = `${rect.y}px`
    btn.style.height = `${rect.h}px`
    const tip = msg.collabArcOverflowTooltip(overflowCount)
    btn.title = tip
    btn.setAttribute('aria-label', tip)
    btn.addEventListener('click', (e) => {
      e.stopPropagation()
      this.spotlight.clear()
      this.openSquadView()
    })
    return btn
  }

  private buildOverviewCollabBadge(
    indicator: OverviewCollabIndicator,
    stageEl: HTMLElement,
    snap: FleetSnapshot,
    collabRail: OverviewCollabRailLayout,
    narrowBadge: boolean,
    msg: UiMessages,
    mergedOffpageChips: readonly OverviewOffpageCollabChip[] = []
  ): HTMLElement {
    const isLead = indicator.activeHelpers.length > 0
    const badge = el(
      'button',
      `bf-collab-badge${isLead ? ' bf-collab-badge--lead' : ' bf-collab-badge--helper'}${narrowBadge ? ' is-narrow' : ''}`
    )
    badge.type = 'button'
    badge.dataset.collabBadge = indicator.botId
    const totalActiveHelpers = indicator.activeHelpers.length + indicator.activeHelperOverflow
    const baseTooltip = isLead
      ? msg.collabBadgeLeadTooltip(totalActiveHelpers)
      : msg.collabBadgeHelperTooltip(indicator.supportedLeads.length)
    const offpageNote =
      mergedOffpageChips.length > 0
        ? mergedOffpageChips
            .map((chip) =>
              chip.direction === 'outbound'
                ? msg.collabArcOffpageOutboundTooltip(chip.peerBotName)
                : msg.collabArcOffpageInboundTooltip(chip.peerBotName)
            )
            .join(' · ')
        : ''
    const tooltip = offpageNote ? `${baseTooltip} (${offpageNote})` : baseTooltip
    badge.title = tooltip
    badge.setAttribute('aria-label', tooltip)
    if (mergedOffpageChips.length > 0) {
      badge.dataset.mergedOffpageCount = String(
        mergedOffpageChips.reduce((sum, c) => sum + c.offpagePeerCount, 0)
      )
    }

    if (isLead) {
      const stack = el('span', 'bf-collab-av-stack')
      // Narrow cards (<400px or botW<100px): cap avatars to <=2 (1 + "+N" when >=3) to keep >=6px clearance from center stem
      const maxShownAvatars = narrowBadge ? (totalActiveHelpers > 2 ? 1 : 2) : 3
      const shownHelpers = indicator.activeHelpers.slice(0, maxShownAvatars)
      const hiddenOverflow = Math.max(0, totalActiveHelpers - shownHelpers.length)
      for (const h of shownHelpers) {
        const helperBot = snap.bots.find((b) => b.id === h.helperBotId)
        const av = el('span', 'bf-collab-mini-av')
        if (helperBot) {
          av.dataset.avatarBot = helperBot.id
          this.populateAvatarSlot(av, helperBot)
        } else {
          av.textContent = computeInitials(h.helperBotName)
        }
        stack.appendChild(av)
      }
      if (hiddenOverflow > 0) {
        stack.appendChild(el('span', 'bf-collab-av-more', `+${hiddenOverflow}`))
      }
      badge.appendChild(stack)
    }

    if (indicator.supportedLeads.length > 0) {
      const dotRow = el('span', 'bf-collab-dot-row')
      const isCvd = this.theme === 'cvd'
      for (const lead of indicator.supportedLeads.slice(0, 4)) {
        if (isCvd) {
          dotRow.appendChild(
            el('span', `bf-collab-cvd-glyph bf-squad-fg--${lead.colorSlot}`, SQUAD_CVD_SHAPES[lead.colorSlot])
          )
        } else {
          dotRow.appendChild(el('span', `bf-collab-dot bf-squad-dot--${lead.colorSlot}`))
        }
      }
      badge.appendChild(dotRow)
    }

    const triggerSpotlight = () => {
      if (this.organizeMode || this.draggingBotId !== null) return
      this.spotlight.scheduleSpotlight({
        stageEl,
        sourceBotId: indicator.botId,
        sourceBadgeEl: badge,
        indicator,
        allBots: snap.bots,
        collabRail,
        theme: this.theme,
        msg,
        onOpenSquad: (leadId) => this.openSquadView(leadId),
        onFocusPeerCollab: (helperId, chatId, topic) =>
          void this.focusPeerCollab(helperId, chatId, topic)
      })
    }
    badge.addEventListener('pointerenter', triggerSpotlight)
    badge.addEventListener('focus', triggerSpotlight)
    badge.addEventListener('pointerleave', (e) => this.spotlight.scheduleClear(e.relatedTarget))
    badge.addEventListener('blur', (e) => this.spotlight.scheduleClear(e.relatedTarget))
    badge.addEventListener('click', (e) => {
      e.stopPropagation()
      this.spotlight.clear()
      if (indicator.primarySquadLeadId) {
        this.openSquadView(indicator.primarySquadLeadId)
      } else {
        this.openSquadView()
      }
    })
    return badge
  }

  private buildBotCard(
    item: BotLayoutNode,
    fontSizePx: number,
    bellIndex: number,
    stageEl: HTMLElement,
    snap: FleetSnapshot,
    collabRail: OverviewCollabRailLayout,
    msg: UiMessages
  ): HTMLElement {
    const { bot, rect, compact } = item
    // Layer 1: Outer anchor shell (NO 3D transform -> rock-solid SVG anchors & hit box!)
    const card = el(
      'div',
      `bf-bot-card bf-bot-card--${bot.state}${compact ? ' is-compact' : ''}`
    )
    card.dataset.botId = bot.id
    card.style.left = `${rect.x}px`
    card.style.top = `${rect.y}px`
    card.style.width = `${rect.w}px`
    card.style.height = `${rect.h}px`

    // Layer 2: 3D tilt carrier
    const card3d = el('div', 'bf-card-3d')

    // Layer 3: Clipped card chrome
    const chrome = el('div', 'bf-card-chrome')
    if (bot.state !== 'idle' && bot.state !== 'planned') {
      const capGlow = el('span', 'bf-card-cap-glow')
      capGlow.setAttribute('aria-hidden', 'true')
      chrome.appendChild(capGlow)
    }
    chrome.appendChild(el('div', 'bf-card-glare'))
    chrome.appendChild(el('div', 'bf-card-holo'))

    // Primary sibling stretched trigger button (ARIA 1.2 compliant: zero nested interactive controls)
    const hitBtn = el('button', 'bf-card-hit bf-bot-card-hit')
    hitBtn.type = 'button'
    hitBtn.setAttribute('aria-label', msg.botCardAriaLabel(bot.name))
    hitBtn.title = bot.specialty ? `${bot.name} — ${bot.specialty}` : bot.name
    hitBtn.addEventListener('click', (e) => {
      if (hasActiveTextSelection()) return
      if (e.metaKey || e.ctrlKey) {
        void this.focusBot(bot, card)
        return
      }
      if (this.organizeMode) {
        this.openBotContextMenu(
          bot.id,
          rect.x,
          rect.y + 36,
          hitBtn,
          `[data-bot-id="${escapeCssAttrValue(bot.id)}"] .bf-bot-card-hit`
        )
        return
      }
      this.openBotDetail(bot, card)
    })
    hitBtn.addEventListener('keydown', (e) => {
      if (e.target !== hitBtn) return
      if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault()
        if (e.metaKey || e.ctrlKey) {
          void this.focusBot(bot, card)
        } else if (this.organizeMode) {
          this.openBotContextMenu(
            bot.id,
            rect.x,
            rect.y + 36,
            hitBtn,
            `[data-bot-id="${escapeCssAttrValue(bot.id)}"] .bf-bot-card-hit`
          )
        } else {
          this.openBotDetail(bot, card)
        }
      }
    })
    chrome.appendChild(hitBtn)

    // Top-left frosted menu button (sibling above stretched trigger, isolated from top-right raised seal)
    const moreBtn = el('button', 'bf-bot-more', '⋯')
    moreBtn.type = 'button'
    moreBtn.title = msg.botMenuTooltip
    moreBtn.setAttribute('aria-label', msg.botMenuLabel(bot.name))
    moreBtn.addEventListener('click', (e) => {
      e.stopPropagation()
      this.openBotContextMenu(
        bot.id,
        rect.x,
        rect.y + 36,
        moreBtn,
        `[data-bot-id="${escapeCssAttrValue(bot.id)}"] .bf-bot-more`
      )
    })
    chrome.appendChild(moreBtn)

    if (this.organizeMode && bot.groupLocked) {
      const lockBtn = el('button', 'bf-lock-btn')
      lockBtn.type = 'button'
      lockBtn.title = msg.unlockButtonTooltip
      lockBtn.setAttribute('aria-label', msg.unlockButtonAriaLabel(bot.name))
      lockBtn.appendChild(createLockSvg('bf-lock-icon'))
      lockBtn.addEventListener('click', (e) => {
        e.stopPropagation()
        void this.unlockBot(bot.id)
      })
      chrome.appendChild(lockBtn)
    }

    // Inset 18x18 flat rounded square seal for Planned state (inside chrome, 0 glow, 0 motion)
    const sealState = getCardSealState(bot)
    if (sealState?.kind === 'planned') {
      chrome.appendChild(this.buildInsetPlannedSeal(sealState.count, msg))
    }

    // Upper near-full-bleed hero portrait + bottom-right quick-chat corner badge (hidden in organizeMode)
    const portraitFrame = this.buildPortraitFrame(bot)
    if (!this.organizeMode) {
      portraitFrame.appendChild(this.buildQuickChatButton(bot, card, msg))
    }
    chrome.appendChild(portraitFrame)

    // Lower nameplate (z-index 2, always sharp above gloss; zero redundant ?N pill!)
    const nameplate = el('div', 'bf-nameplate')
    const nameEl = el('div', 'bf-bot-name', bot.name)
    nameEl.style.fontSize = `${fontSizePx}px`
    nameplate.appendChild(nameEl)

    const badges = el('div', 'bf-bot-badges')
    const isCvd = this.theme === 'cvd'
    if (bot.state === 'running_needs_you') {
      // Composite complementarity: top-right carries coral bell only; nameplate shows [blue dot] Running N
      const badge = el('span', 'bf-badge bf-badge--blue bf-badge--composite')
      badge.appendChild(el('span', 'bf-dot bf-dot--blue'))
      badge.appendChild(
        document.createTextNode(
          isCvd
            ? bot.runningWorkerCount > 0
              ? `${msg.cvdBadgeRunning} ${bot.runningWorkerCount}`
              : msg.cvdBadgeRunning
            : bot.runningWorkerCount > 0
              ? msg.badgeRunningCount(bot.runningWorkerCount)
              : msg.badgeRunning
        )
      )
      badges.appendChild(badge)
    } else if (bot.state === 'running') {
      badges.appendChild(
        el(
          'span',
          'bf-badge bf-badge--blue',
          isCvd
            ? bot.runningWorkerCount > 0
              ? `${msg.cvdBadgeRunning} ${bot.runningWorkerCount}`
              : msg.cvdBadgeRunning
            : bot.runningWorkerCount > 0
              ? msg.badgeRunningCount(bot.runningWorkerCount)
              : msg.badgeRunning
        )
      )
    } else if (bot.state === 'needs_you') {
      badges.appendChild(
        el('span', 'bf-badge bf-badge--amber', isCvd ? msg.cvdBadgeNeedsYou : msg.badgeNeedsYou)
      )
    } else if (bot.state === 'waiting') {
      const fullWaitLabel = bot.waitingLabel
        ? msg.badgeWaitingTarget(bot.waitingLabel)
        : msg.badgeWaiting
      // Avoid ugly "Wait o..." truncation on narrow 340px 4-col cards; full peer stays in tooltip & back card
      const waitText = isCvd
        ? msg.cvdBadgeWaiting
        : rect.w < 96
          ? msg.badgeWaiting
          : fullWaitLabel
      const waitBadge = el('span', 'bf-badge bf-badge--waiting', waitText)
      waitBadge.title = fullWaitLabel
      badges.appendChild(waitBadge)
    } else if (bot.state === 'just_finished') {
      badges.appendChild(
        el('span', 'bf-badge bf-badge--emerald', isCvd ? msg.cvdBadgeDone : msg.badgeJustFinished)
      )
    } else if (bot.state === 'planned') {
      const plannedCount = Math.max(1, bot.plannedCount)
      badges.appendChild(
        el(
          'span',
          'bf-badge bf-badge--planned',
          isCvd ? `${msg.cvdBadgePlanned} ${plannedCount}` : msg.badgePlannedCount(plannedCount)
        )
      )
    } else if (bot.state === 'error') {
      badges.appendChild(
        el('span', 'bf-badge bf-badge--error', isCvd ? msg.cvdBadgeError : msg.badgeError)
      )
    }
    nameplate.appendChild(badges)
    chrome.appendChild(nameplate)
    card3d.appendChild(chrome)

    // Raised top-right symmetric seal mounted on .bf-card-3d (floats above card edge!)
    const sealEl = this.buildRaisedSeal(sealState, bellIndex, bot, card, msg)
    if (sealEl) card3d.appendChild(sealEl)

    // Layer 0 bottom-left collab micro-badge (active helpers stacked avatars / multi-lead color dots)
    const collabIndicator = this.latestSquadGraph.overviewIndicatorsByBotId.get(bot.id)
    if (collabIndicator) {
      card.classList.add('has-collab-badge')
      const narrowBadge = this.width < 400 || rect.w < 100
      const mergedOffpage = shouldMergeOffpageChipIntoBadge(rect.w, true)
        ? collabRail.offpageChips.filter((c) => c.visibleBotId === bot.id)
        : []
      card3d.appendChild(
        this.buildOverviewCollabBadge(
          collabIndicator,
          stageEl,
          snap,
          collabRail,
          narrowBadge,
          msg,
          mergedOffpage
        )
      )
    }

    // Tier 1 Card Hover: micro-brighten only this card's own under-card collab arcs (NEVER dim other cards)
    if (
      collabRail.arcs.some((a) => a.leadBotId === bot.id || a.helperBotId === bot.id)
    ) {
      const escapedId = escapeCssAttrValue(bot.id)
      const toggleCardArcHover = (active: boolean) => {
        for (const arcGrp of Array.from(
          stageEl.querySelectorAll<Element>(
            `[data-arc-lead="${escapedId}"], [data-arc-helper="${escapedId}"]`
          )
        )) {
          arcGrp.classList.toggle('is-card-hover', active)
        }
      }
      card.addEventListener('pointerenter', () => toggleCardArcHover(true))
      card.addEventListener('pointerleave', () => toggleCardArcHover(false))
    }

    card.appendChild(card3d)
    this.attachCardTilt(card, card3d, 8.5)

    card.addEventListener('contextmenu', (e) => {
      e.preventDefault()
      this.openBotContextMenu(
        bot.id,
        e.clientX,
        e.clientY,
        hitBtn,
        `[data-bot-id="${escapeCssAttrValue(bot.id)}"] .bf-bot-card-hit`
      )
    })

    if (this.organizeMode) {
      card.draggable = true
      card.addEventListener('dragstart', (e) => {
        this.draggingBotId = bot.id
        card.classList.add('is-dragging')
        card3d.classList.remove('is-tilting')
        e.dataTransfer?.setData('text/plain', bot.id)
      })
      card.addEventListener('dragend', () => {
        this.draggingBotId = null
        card.classList.remove('is-dragging')
        this.flushDeferredRenderIfReady()
      })
    }

    return card
  }

  private buildIdleTile(
    item: BotLayoutNode,
    snap: FleetSnapshot,
    msg: UiMessages,
    inShelf = false
  ): HTMLElement {
    const { bot, rect } = item
    const hasUnreadReceipt = this.hasUnreadCompletion(snap, bot.id)
    const tile = el(
      'div',
      `bf-idle-tile${inShelf ? ' bf-standby-tile' : ''}${hasUnreadReceipt ? ' has-unread-receipt' : ''}`
    )
    tile.dataset.botId = bot.id
    if (!inShelf) {
      tile.style.left = `${rect.x}px`
      tile.style.top = `${rect.y}px`
      tile.style.width = `${rect.w}px`
      tile.style.height = `${rect.h}px`
    }

    const card3d = el('div', 'bf-card-3d')
    const chrome = el('div', 'bf-card-chrome')
    if (!inShelf) {
      chrome.appendChild(el('div', 'bf-card-glare'))
      chrome.appendChild(el('div', 'bf-card-holo'))
    }

    const hitBtn = el('button', 'bf-card-hit bf-idle-tile-hit')
    hitBtn.type = 'button'
    hitBtn.setAttribute('aria-label', msg.idleTileAriaLabel(bot.name))
    hitBtn.title = bot.specialty ? `${bot.name} — ${bot.specialty}` : bot.name
    const openIdleOrganizeMenu = () => {
      const anchorX = inShelf
        ? Math.max(8, tile.getBoundingClientRect().left - this.root.getBoundingClientRect().left)
        : rect.x
      const anchorY = inShelf
        ? Math.max(40, tile.getBoundingClientRect().top - this.root.getBoundingClientRect().top)
        : rect.y + 36
      this.openBotContextMenu(
        bot.id,
        anchorX,
        anchorY,
        hitBtn,
        `[data-bot-id="${escapeCssAttrValue(bot.id)}"] .bf-idle-tile-hit`
      )
    }
    hitBtn.addEventListener('click', (e) => {
      if (hasActiveTextSelection()) return
      executeIdleTileActivation({
        metaOrCtrl: e.metaKey || e.ctrlKey,
        organizeMode: this.organizeMode,
        hasUnreadReceipt,
        onFocusBot: () => void this.focusBot(bot, tile),
        onOpenDetail: () => this.openBotDetail(bot, tile, { initialTab: 'chats' }),
        onMarkRead: () => void this.markCompletionRead({ botId: bot.id }),
        onOpenOrganizeMenu: openIdleOrganizeMenu
      })
    })
    hitBtn.addEventListener('keydown', (e) => {
      if (e.target !== hitBtn) return
      if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault()
        executeIdleTileActivation({
          metaOrCtrl: e.metaKey || e.ctrlKey,
          organizeMode: this.organizeMode,
          hasUnreadReceipt,
          onFocusBot: () => void this.focusBot(bot, tile),
          onOpenDetail: () => this.openBotDetail(bot, tile, { initialTab: 'chats' }),
          onMarkRead: () => void this.markCompletionRead({ botId: bot.id }),
          onOpenOrganizeMenu: openIdleOrganizeMenu
        })
      }
    })
    chrome.appendChild(hitBtn)

    if (this.organizeMode && bot.groupLocked) {
      const lockBtn = el('button', 'bf-lock-btn')
      lockBtn.type = 'button'
      lockBtn.title = msg.unlockButtonTooltip
      lockBtn.setAttribute('aria-label', msg.unlockButtonAriaLabel(bot.name))
      lockBtn.appendChild(createLockSvg('bf-lock-icon'))
      lockBtn.addEventListener('click', (e) => {
        e.stopPropagation()
        void this.unlockBot(bot.id)
      })
      chrome.appendChild(lockBtn)
    }

    const portraitFrame = this.buildPortraitFrame(bot)
    if (!this.organizeMode) {
      portraitFrame.appendChild(this.buildQuickChatButton(bot, tile, msg))
    }
    chrome.appendChild(portraitFrame)

    const nameplate = el('div', 'bf-nameplate')
    if (hasUnreadReceipt) {
      const nameRow = el('div', 'bf-idle-name-row')
      const dot = el(
        'span',
        'bf-idle-unread-dot',
        this.theme === 'cvd' ? '✓' : ''
      )
      dot.title = msg.idleUnreadDotTooltip
      dot.setAttribute('aria-hidden', 'true')
      nameRow.appendChild(dot)
      nameRow.appendChild(el('div', 'bf-bot-name', bot.name))
      nameplate.appendChild(nameRow)
    } else {
      nameplate.appendChild(el('div', 'bf-bot-name', bot.name))
    }
    chrome.appendChild(nameplate)
    card3d.appendChild(chrome)
    tile.appendChild(card3d)

    this.attachCardTilt(tile, card3d, 6)

    tile.addEventListener('contextmenu', (e) => {
      e.preventDefault()
      this.openBotContextMenu(
        bot.id,
        e.clientX,
        e.clientY,
        hitBtn,
        `[data-bot-id="${escapeCssAttrValue(bot.id)}"] .bf-idle-tile-hit`
      )
    })

    if (this.organizeMode) {
      tile.draggable = true
      tile.addEventListener('dragstart', (e) => {
        this.draggingBotId = bot.id
        tile.classList.add('is-dragging')
        card3d.classList.remove('is-tilting')
        e.dataTransfer?.setData('text/plain', bot.id)
      })
      tile.addEventListener('dragend', () => {
        this.draggingBotId = null
        tile.classList.remove('is-dragging')
        this.flushDeferredRenderIfReady()
      })
    }
    return tile
  }

  private buildLeafCard(leaf: LeafLayoutNode, leafIndex: number, msg: UiMessages): HTMLElement {
    const visualState: 'working' | 'blocked' | 'waiting' | 'done' | 'failed' =
      leaf.kind === 'needs_you' || leaf.state === 'blocked'
        ? 'blocked'
        : leaf.state === 'working'
          ? 'working'
          : leaf.state === 'failed'
            ? 'failed'
            : leaf.state === 'done'
              ? 'done'
              : 'waiting'

    const isNarrowCornerStack = leaf.overflowCount > 0 && leaf.rect.w < 116
    const card = el(
      'div',
      `bf-leaf bf-leaf--${leaf.kind} bf-leaf--state-${visualState}${leaf.overflowCount > 0 ? ' has-corner-stack' : ''}${isNarrowCornerStack ? ' is-narrow-corner-stack' : ''}`
    )
    card.dataset.leafId = leaf.id
    card.dataset.leafBotId = leaf.botId
    card.dataset.leafState = visualState
    const insetX = leaf.rect.w > 60 ? 2 : 0
    card.style.left = `${leaf.rect.x + insetX}px`
    card.style.top = `${leaf.rect.y}px`
    card.style.width = `${Math.max(40, leaf.rect.w - insetX * 2)}px`
    card.style.height = `${leaf.rect.h}px`
    card.style.setProperty('--stagger-index', String(leafIndex))

    const leafTooltip =
      leaf.kind === 'worker'
        ? msg.leafWorkerTooltip(leaf.label)
        : msg.leafNeedsYouTooltip(leaf.label)

    const activate = () => {
      if (hasActiveTextSelection()) return
      if (leaf.kind === 'worker' && leaf.workerId) {
        void this.focusWorker(leaf.botId, leaf.workerId)
      } else {
        void this.focusNeedsYou(leaf.botId, leaf.itemUid, leaf.chatId)
      }
    }

    // Sibling stretched trigger button (keeps .bf-pr-chip and .bf-stack-btn outside interactive container)
    const hitBtn = el('button', 'bf-card-hit bf-leaf-hit')
    hitBtn.type = 'button'
    hitBtn.title = leafTooltip
    hitBtn.setAttribute('aria-label', leafTooltip)
    hitBtn.addEventListener('click', activate)
    hitBtn.addEventListener('keydown', (e) => {
      if (e.target !== hitBtn) return
      if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault()
        activate()
      }
    })
    card.appendChild(hitBtn)

    // Inset rounded left 2.5px semantic accent bar (replaces heavy full-bleed strip)
    card.appendChild(el('span', `bf-leaf-bar bf-leaf-bar--${visualState}`))

    // Bottom 2px soft scan bar for working state (staggered phase via --stagger-index)
    if (visualState === 'working') {
      const scanTrack = el('span', 'bf-leaf-scan-track')
      scanTrack.appendChild(el('span', 'bf-leaf-scan'))
      card.appendChild(scanTrack)
    }

    // One-shot diagonal settle shimmer for done state
    if (visualState === 'done') {
      card.appendChild(el('span', 'bf-leaf-done-sweep'))
    }

    const topRow = el('div', 'bf-leaf-row')
    if (visualState === 'working') {
      const dot = el('span', 'bf-leaf-dot bf-leaf-dot--working')
      dot.setAttribute('aria-hidden', 'true')
      topRow.appendChild(dot)
    } else if (visualState === 'waiting') {
      topRow.appendChild(createHourglassSvg('bf-leaf-icon bf-leaf-icon--hourglass', false))
    } else if (visualState === 'done') {
      topRow.appendChild(createCheckSvg('bf-leaf-icon bf-leaf-icon--done', false))
    } else if (visualState === 'failed') {
      topRow.appendChild(createErrorSvg('bf-leaf-icon bf-leaf-icon--failed'))
    }

    topRow.appendChild(el('span', 'bf-leaf-title', leaf.label))

    // Needs you / Blocked: top-right embedded 14px mini bell (omitted on narrow +N corner-stack leaves to preserve title width)
    if (visualState === 'blocked' && !isNarrowCornerStack) {
      topRow.appendChild(createBellSvg('bf-leaf-icon bf-leaf-icon--bell', false))
    }
    card.appendChild(topRow)

    // Top-right corner +N badge frees full line-2 width on narrow cards to avoid double truncation
    if (leaf.overflowCount > 0) {
      const stackBtn = el('button', 'bf-stack-btn bf-stack-btn--corner', `+${leaf.overflowCount}`)
      stackBtn.type = 'button'
      stackBtn.title = msg.leafStackTooltip
      stackBtn.setAttribute('aria-label', msg.leafStackTooltip)
      stackBtn.addEventListener('click', (e) => {
        e.stopPropagation()
        this.captureOverlayFocus(
          stackBtn,
          `[data-leaf-bot-id="${escapeCssAttrValue(leaf.botId)}"] .bf-stack-btn`
        )
        this.setExclusivePopover({
          kind: 'leaf-stack',
          anchorX: leaf.rect.x,
          anchorY: leaf.rect.y + 36,
          botId: leaf.botId
        })
        this.render()
      })
      card.appendChild(stackBtn)
    }

    if (leaf.prLink) {
      const footer = el('div', 'bf-leaf-footer')
      const prUrl = leaf.prLink.url
      const prBtn = el('button', 'bf-pr-chip', `${leaf.prLink.label} ↗`)
      prBtn.type = 'button'
      prBtn.addEventListener('click', (e) => {
        e.stopPropagation()
        this.openExternalPr(prUrl)
      })
      footer.appendChild(prBtn)
      card.appendChild(footer)
    }

    return card
  }

  private attachTopologyChainHover(
    stageEl: HTMLElement,
    edgesSvg: SVGSVGElement,
    nodesLayer: HTMLElement,
    layout: LayoutResult
  ): void {
    const botGroupById = new Map<string, string>()
    for (const item of layout.activeBots) {
      botGroupById.set(item.bot.id, item.bot.groupId)
    }
    for (const item of layout.idleBots) {
      botGroupById.set(item.bot.id, item.bot.groupId)
    }

    const edgeGroups = Array.from(edgesSvg.querySelectorAll<Element>('.bf-edge-group'))
    if (edgeGroups.length === 0) return
    const edgeIndexByEl = new Map<Element, number>()
    edgeGroups.forEach((eg, idx) => edgeIndexByEl.set(eg, idx))

    let activeChainKey: string | null = null
    let movedGroups: Element[] = []

    const restoreMovedEdges = () => {
      if (movedGroups.length === 0) return
      // Re-insert only moved groups from highest original index downward so untouched siblings keep transitions & animation phase
      const toRestore = [...movedGroups].sort(
        (a, b) => (edgeIndexByEl.get(b) ?? 0) - (edgeIndexByEl.get(a) ?? 0)
      )
      for (const eg of toRestore) {
        const origIdx = edgeIndexByEl.get(eg)
        if (origIdx === undefined) continue
        const anchor = edgeGroups[origIdx + 1] ?? null
        edgesSvg.insertBefore(eg, anchor)
      }
      movedGroups = []
    }

    const clearChain = () => {
      if (activeChainKey === null) return
      activeChainKey = null
      stageEl.classList.remove('is-chain-hover')
      for (const eg of edgeGroups) eg.classList.remove('is-chain-lit')
      restoreMovedEdges()
    }

    const applyChain = (target: EventTarget | null) => {
      if (this.organizeMode || this.draggingBotId !== null || !(target instanceof Element)) {
        clearChain()
        return
      }
      // Do not hijack when hovering under-card collab badges / offpage chips / overflow pill
      if (target.closest('.bf-collab-badge, .bf-collab-offpage-chip, .bf-collab-overflow-pill')) {
        clearChain()
        return
      }
      const leafEl = target.closest<HTMLElement>('.bf-leaf[data-leaf-bot-id]')
      const botEl = target.closest<HTMLElement>('.bf-bot-card[data-bot-id]')
      const grpEl = target.closest<HTMLElement>('.bf-group-card[data-group-id]')

      let key: string | null = null
      let matchGroupId: string | null = null
      let matchBotId: string | null = null
      let matchLeafId: string | null = null

      if (leafEl) {
        matchBotId = leafEl.dataset.leafBotId ?? null
        matchLeafId = leafEl.dataset.leafId ?? null
        matchGroupId = matchBotId ? (botGroupById.get(matchBotId) ?? null) : null
        key = `leaf:${matchLeafId ?? matchBotId ?? ''}`
      } else if (botEl) {
        matchBotId = botEl.dataset.botId ?? null
        matchGroupId = matchBotId ? (botGroupById.get(matchBotId) ?? null) : null
        key = `bot:${matchBotId ?? ''}`
      } else if (grpEl) {
        matchGroupId = grpEl.dataset.groupId ?? null
        key = `grp:${matchGroupId ?? ''}`
      }

      if (!key) {
        clearChain()
        return
      }
      if (key === activeChainKey) return
      activeChainKey = key
      stageEl.classList.add('is-chain-hover')

      // Restore only previously moved groups, then elevate only lit groups that sit behind an unlit group
      restoreMovedEdges()
      const litIndices: number[] = []
      let lastUnlitIdx = -1
      for (let i = 0; i < edgeGroups.length; i += 1) {
        const eg = edgeGroups[i]
        const tier = eg.getAttribute('data-edge-tier')
        const egGroup = eg.getAttribute('data-edge-group')
        const egBot = eg.getAttribute('data-edge-bot')
        const egLeaf = eg.getAttribute('data-edge-leaf')

        let lit = false
        if (leafEl) {
          lit =
            (tier === 'hub-group' && egGroup === matchGroupId) ||
            (tier === 'group-bot' && egBot === matchBotId) ||
            (tier === 'bot-leaf' && (matchLeafId ? egLeaf === matchLeafId : egBot === matchBotId))
        } else if (botEl) {
          lit =
            (tier === 'hub-group' && egGroup === matchGroupId) ||
            egBot === matchBotId
        } else if (grpEl) {
          lit = egGroup === matchGroupId
        }
        eg.classList.toggle('is-chain-lit', lit)
        if (lit) litIndices.push(i)
        else lastUnlitIdx = i
      }

      for (const idx of litIndices) {
        if (idx < lastUnlitIdx) {
          const eg = edgeGroups[idx]
          edgesSvg.appendChild(eg)
          movedGroups.push(eg)
        }
      }
    }

    nodesLayer.addEventListener('pointerover', (e) => applyChain(e.target))
    nodesLayer.addEventListener('pointerleave', () => clearChain())
    nodesLayer.addEventListener('focusin', (e) => applyChain(e.target))
    nodesLayer.addEventListener('focusout', (e) => {
      const next = e.relatedTarget
      if (next instanceof Element && nodesLayer.contains(next)) {
        applyChain(next)
      } else {
        clearChain()
      }
    })
  }

  private openBotContextMenu(
    botId: string,
    rawX: number,
    rawY: number,
    triggerEl?: HTMLElement | null,
    returnSelector?: string | null
  ): void {
    this.captureOverlayFocus(triggerEl, returnSelector)
    this.setExclusivePopover({
      kind: 'bot-menu',
      anchorX: Math.min(this.width - 205, Math.max(8, rawX)),
      anchorY: Math.min(this.height - 210, Math.max(40, rawY)),
      botId
    })
    this.render()
  }

  private buildAutoBanner(snap: FleetSnapshot, msg: UiMessages): HTMLElement {
    const activeGroupsCount = snap.groups.filter((g) =>
      snap.bots.some((b) => b.groupId === g.id)
    ).length
    const bar = el('div', 'bf-banner')
    bar.appendChild(el('span', '', msg.autoBannerText(activeGroupsCount)))

    const actions = el('div', 'bf-banner-actions')
    const applyBtn = el('button', 'bf-banner-btn bf-banner-btn--primary', msg.autoBannerApply)
    applyBtn.type = 'button'
    applyBtn.addEventListener('click', () => void this.dismissAutoBanner(false))
    const editBtn = el('button', 'bf-banner-btn', msg.autoBannerEdit)
    editBtn.type = 'button'
    editBtn.addEventListener('click', () => void this.dismissAutoBanner(true))

    actions.appendChild(applyBtn)
    actions.appendChild(editBtn)
    bar.appendChild(actions)
    return bar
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
    const q = this.searchQuery.trim().toLowerCase()
    const matches = snap.bots.filter((b) => {
      if (!q) return true
      if (b.name.toLowerCase().includes(q)) return true
      if (b.specialty.toLowerCase().includes(q)) return true
      return b.workers.some(
        (w) =>
          w.name.toLowerCase().includes(q) ||
          (w.taskTitle?.toLowerCase().includes(q) ?? false)
      )
    })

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
      for (const bot of matches.slice(0, 12)) {
        const row = el('button', 'bf-search-item')
        row.type = 'button'
        row.appendChild(el('span', '', bot.name))
        row.appendChild(el('span', 'bf-hub-sub', grpName.get(bot.groupId) ?? ''))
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

  private buildPopover(
    snap: FleetSnapshot,
    locale: LocaleCode,
    msg: UiMessages
  ): HTMLElement | null {
    const pop = this.popover
    if (!pop) return null
    const isMenuKind =
      pop.kind === 'bot-menu' || pop.kind === 'group-menu' || pop.kind === 'owner-avatar-menu'
    const box = el('div', 'bf-popover')
    box.setAttribute('role', isMenuKind ? 'menu' : 'dialog')
    box.tabIndex = -1
    box.style.left = `${Math.min(this.width - 200, Math.max(8, pop.anchorX))}px`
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
      const items = Array.from(
        box.querySelectorAll<HTMLButtonElement>('.bf-menu-item:not([disabled])')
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

    if (pop.kind === 'owner-avatar-menu') {
      box.appendChild(el('div', 'bf-popover-title', msg.ownerAvatarMenuTitle))
      const changeBtn = el('button', 'bf-menu-item', msg.ownerAvatarChange)
      changeBtn.type = 'button'
      changeBtn.setAttribute('role', 'menuitem')
      changeBtn.addEventListener('click', () => {
        this.popover = null
        this.render()
        this.fileInput.click()
      })
      box.appendChild(changeBtn)

      const resetBtn = el('button', 'bf-menu-item bf-menu-item--danger', msg.ownerAvatarReset)
      resetBtn.type = 'button'
      resetBtn.setAttribute('role', 'menuitem')
      resetBtn.disabled = !snap.ownerAvatarDataUrl
      resetBtn.addEventListener('click', () => void this.resetOwnerAvatar())
      box.appendChild(resetBtn)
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

    if (pop.kind === 'leaf-stack' && pop.botId) {
      const bot = snap.bots.find((b) => b.id === pop.botId)
      if (!bot) return null
      const visibleWorkers = getVisibleWorkersForBot(bot)
      const totalItems = bot.needsYouItems.length + visibleWorkers.length
      const pos = computeStackPopoverPosition(
        pop.anchorX,
        pop.anchorY,
        this.width,
        this.height,
        totalItems
      )
      box.classList.add('bf-popover--stack')
      box.style.left = `${pos.left}px`
      box.style.top = `${pos.top}px`
      box.style.width = `${pos.width}px`
      box.style.maxHeight = `${pos.maxHeight}px`

      box.appendChild(el('div', 'bf-popover-title', msg.leafStackHeader(bot.name)))

      // +N expanded stack rows (2-line title + optional 1-line sublabel): NO bottom scan bar, top-aligned state icon only
      for (const ny of bot.needsYouItems) {
        const btn = el('button', 'bf-menu-item bf-stack-row bf-stack-row--blocked')
        btn.type = 'button'
        const sub = formatStackNeedsYouSublabel(ny)
        btn.title = sub ? `${ny.title} — ${sub}` : ny.title
        btn.appendChild(createBellSvg('bf-stack-icon bf-stack-icon--blocked', false))
        const body = el('span', 'bf-stack-body')
        body.appendChild(el('span', 'bf-stack-title', ny.title))
        if (sub) body.appendChild(el('span', 'bf-stack-sub', sub))
        btn.appendChild(body)
        btn.addEventListener('click', () => {
          if (hasActiveTextSelection()) return
          this.popover = null
          this.render()
          void this.focusNeedsYou(bot.id, ny.uid, ny.chatId)
        })
        box.appendChild(btn)
      }

      for (const wk of visibleWorkers) {
        const wkVisual =
          wk.state === 'working'
            ? 'working'
            : wk.state === 'blocked'
              ? 'blocked'
              : wk.state === 'failed'
                ? 'failed'
                : wk.state === 'done'
                  ? 'done'
                  : 'waiting'
        const btn = el('button', `bf-menu-item bf-stack-row bf-stack-row--${wkVisual}`)
        btn.type = 'button'
        const title = wk.taskTitle || wk.name
        const sub = formatStackWorkerSublabel(wk)
        btn.title = sub ? `${title} — ${sub}` : title
        if (wkVisual === 'working') {
          btn.appendChild(createGearSvg('bf-stack-icon bf-stack-icon--working'))
        } else if (wkVisual === 'blocked') {
          btn.appendChild(createBellSvg('bf-stack-icon bf-stack-icon--blocked', false))
        } else if (wkVisual === 'failed') {
          btn.appendChild(createErrorSvg('bf-stack-icon bf-stack-icon--failed'))
        } else if (wkVisual === 'done') {
          btn.appendChild(createCheckSvg('bf-stack-icon bf-stack-icon--done', false))
        } else {
          btn.appendChild(createHourglassSvg('bf-stack-icon bf-stack-icon--waiting', false))
        }
        const body = el('span', 'bf-stack-body')
        body.appendChild(el('span', 'bf-stack-title', title))
        if (sub) body.appendChild(el('span', 'bf-stack-sub', sub))
        btn.appendChild(body)
        btn.addEventListener('click', () => {
          if (hasActiveTextSelection()) return
          this.popover = null
          this.render()
          void this.focusWorker(bot.id, wk.id)
        })
        box.appendChild(btn)
      }
      return box
    }

    if (pop.kind === 'receipt-tray') {
      const settled = this.getSettledCompletions(snap)
      if (settled.length === 0) return null
      return this.buildReceiptTrayPopover(box, snap, settled, msg)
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
    const maxTrayH = Math.min(260, Math.max(140, Math.floor(this.height * 0.42)))
    const pop = this.popover!
    const left = Math.max(8, Math.min(this.width - trayW - 8, Math.round(pop.anchorX - trayW / 2)))
    // Grounded upward drawer flush above Zone 3 Receipt Dock (covers only Standby Shelf on tall viewports)
    const bottomOffset = Math.max(38, this.height - pop.anchorY + 6)

    box.id = 'bf-receipt-tray'
    box.classList.add('bf-popover--stack', 'bf-receipt-tray')
    if (this.receiptTrayAnimateNext) {
      box.classList.add('is-entering')
      this.receiptTrayAnimateNext = false
    }
    box.setAttribute('aria-label', msg.receiptTrayAriaLabel)
    box.style.left = `${left}px`
    box.style.top = 'auto'
    box.style.bottom = `${Math.min(this.height - 64, bottomOffset)}px`
    box.style.width = `${trayW}px`
    box.style.maxWidth = `${this.width - 16}px`
    box.style.maxHeight = `${maxTrayH}px`

    // Sticky tray header
    const header = el('div', 'bf-receipt-tray-header')
    header.appendChild(el('span', 'bf-receipt-tray-title bf-tabular-nums', msg.receiptTrayTitle(settled.length)))

    const headerActions = el('div', 'bf-receipt-tray-actions')
    if (unreadTotal > 0) {
      const markAllBtn = el('button', 'bf-receipt-mark-all-btn', msg.receiptMarkAllRead)
      markAllBtn.type = 'button'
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
    const showSectionHeaders = unreadGroups.length > 0 && readGroups.length > 0
    const nowMs = Date.now()

    const renderGroup = (grp: CoalescedBotCompletions): void => {
      listEl.appendChild(this.buildReceiptRow(snap, grp.latest, grp.older.length, false, nowMs, msg))
      if (grp.older.length > 0 && this.expandedReceiptBotIds.has(grp.botId)) {
        for (const olderItem of grp.older) {
          listEl.appendChild(this.buildReceiptRow(snap, olderItem, 0, true, nowMs, msg))
        }
      }
    }

    if (unreadGroups.length > 0) {
      if (showSectionHeaders) {
        const unreadItemCount = unreadGroups.reduce((sum, g) => sum + g.unreadCount, 0)
        listEl.appendChild(
          el('div', 'bf-receipt-section-divider bf-tabular-nums', msg.receiptSectionUnread(unreadItemCount))
        )
      }
      for (const grp of unreadGroups) renderGroup(grp)
    }

    if (readGroups.length > 0) {
      if (showSectionHeaders) {
        const readItemCount = readGroups.reduce((sum, g) => sum + g.totalCount, 0)
        listEl.appendChild(
          el('div', 'bf-receipt-section-divider bf-tabular-nums', msg.receiptSectionRead(readItemCount))
        )
      }
      for (const grp of readGroups) renderGroup(grp)
    }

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

    // Compact child row when expanded from +k: omit repeated avatar & Bot name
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

    // Main clickable area (sibling of action controls -> ARIA 1.2 compliant, zero nested buttons)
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

    // Inline PR chip & +k coalesce expander & right hover/focus actions (all sibling buttons!)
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
        const expBtn = el('button', 'bf-receipt-coalesce-btn bf-tabular-nums', expanded ? '−' : `+${olderCount}`)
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
      const detailBtn = el('button', 'bf-receipt-act-btn', msg.receiptDetailTooltip)
      detailBtn.type = 'button'
      detailBtn.title = msg.receiptDetailTooltip
      detailBtn.addEventListener('click', (e) => {
        e.stopPropagation()
        this.popover = null
        this.render()
        const originEl =
          this.contentHost.querySelector<HTMLElement>(
            `[data-bot-id="${escapeCssAttrValue(bot.id)}"]`
          ) ?? this.contentHost.querySelector<HTMLElement>('[data-receipt-dock="1"]')
        this.openBotDetail(bot, originEl)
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
