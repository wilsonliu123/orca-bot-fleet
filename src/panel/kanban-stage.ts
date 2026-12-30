import {
  type BotKanbanColumns,
  type KanbanActiveTier,
  type KanbanCard,
  buildBotKanbanColumns
} from '../kanban-model.ts'
import {
  type BotState,
  type FleetBotDoneHistoryResponse,
  type FleetBotNode,
  type FleetGroup,
  type FleetKanbanBotData,
  type FleetKanbanDataResponse,
  type FleetKanbanDoneItem,
  type FleetPeerEdge,
  type FleetRecentCompletion,
  getBotStatePriority,
  isSafeExternalUrl
} from '../protocol.ts'
import { formatRelativeTime } from './card-detail.ts'
import type { LocaleCode, UiMessages } from './i18n.ts'
import {
  type NeedsYouReplyItemRef,
  type NeedsYouReplyStore,
  createNeedsYouReceiptElement
} from './needs-you-reply.ts'
import {
  createAlertTriangleSvg,
  createBellSvg,
  createCheckSvg,
  createFilterSearchSvg,
  createGearSvg,
  createHistoryUndoSvg,
  createHourglassSvg,
  createPlannedSvg,
  createPlusSvg,
  createRepeatCycleSvg,
  createReplyAssistSvg,
  createScheduleSvg,
  createSidebarToggleSvg,
  createStandbyIconSvg,
  createWebhookBoltSvg,
  createWindowsStackSvg
} from './svg-icons.ts'

export const KANBAN_WIDE_BREAKPOINT_PX = 740
export const KANBAN_MEDIUM_BREAKPOINT_PX = 520
export const KANBAN_DONE_HISTORY_LIMIT = 5

const KANBAN_ACTIVE_CAP = 5
const KANBAN_DONE_PREVIEW_LIMIT = 5
const KANBAN_FETCH_DEBOUNCE_MS = 160
const KANBAN_DIRECT_HOLDER_CAP = 2
const KANBAN_JUMP_TOAST_MS = 2500
const KANBAN_JUMP_TOAST_FADE_MS = 200

export type KanbanLayoutMode = 'wide' | 'medium' | 'narrow'
export type KanbanTabKey = 'all' | 'active' | 'planned' | 'done'

export function resolveKanbanLayoutMode(width: number): KanbanLayoutMode {
  if (width >= KANBAN_WIDE_BREAKPOINT_PX) return 'wide'
  if (width >= KANBAN_MEDIUM_BREAKPOINT_PX) return 'medium'
  return 'narrow'
}

function parseCronMinute(field: string): number | null {
  if (!/^\d{1,2}$/.test(field)) return null
  const val = Number(field)
  return Number.isInteger(val) && val >= 0 && val <= 59 ? val : null
}

function parseCronHourList(field: string): number[] | null {
  const tokens = field.split(',')
  if (tokens.length === 0) return null
  const hours: number[] = []
  for (const tok of tokens) {
    if (!/^\d{1,2}$/.test(tok)) return null
    const val = Number(tok)
    if (!Number.isInteger(val) || val < 0 || val > 23) return null
    hours.push(val)
  }
  return hours
}

function formatHourMinute(hour: number, minute: number): string {
  return `${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')}`
}

/**
 * Pure zero-dependency humanizer for 5-field cron schedules and webhook triggers.
 * Raw expressions are never leaked into visible output; callers keep rawLabel in title.
 */
export function formatKanbanScheduleLabel(
  kind: string,
  rawLabel: string,
  msg: UiMessages
): string {
  const normKind = typeof kind === 'string' ? kind.trim().toLowerCase() : ''
  const raw = typeof rawLabel === 'string' ? rawLabel.trim() : ''
  const rawLower = raw.toLowerCase()

  if (
    normKind === 'webhook' ||
    rawLower === 'webhook' ||
    rawLower.startsWith('webhook:')
  ) {
    return msg.kanbanScheduleWebhook
  }

  if (!raw) {
    return msg.kanbanScheduleFallback
  }

  const parts = raw.split(/\s+/)
  if (parts.length !== 5) {
    return msg.kanbanScheduleFallback
  }

  const [minField, hourField, domField, monField, dowField] = parts

  // Every N minutes: */15 * * * *
  const everyMinMatch = /^\*\/(\d+)$/.exec(minField)
  if (
    everyMinMatch &&
    hourField === '*' &&
    domField === '*' &&
    monField === '*' &&
    dowField === '*'
  ) {
    const mins = Number(everyMinMatch[1])
    if (Number.isInteger(mins) && mins >= 1 && mins <= 59) {
      return msg.kanbanScheduleEveryMinutes(mins)
    }
    return msg.kanbanScheduleFallback
  }

  const minute = parseCronMinute(minField)
  const hours = parseCronHourList(hourField)
  if (minute !== null && hours !== null && domField === '*' && monField === '*') {
    const formattedTimes = hours.map((h) => formatHourMinute(h, minute)).join(' · ')
    if (dowField === '*') {
      return msg.kanbanScheduleDaily(formattedTimes)
    }
    if (dowField === '1-5' || dowField.toUpperCase() === 'MON-FRI') {
      return msg.kanbanScheduleWeekdays(formattedTimes)
    }
  }

  return msg.kanbanScheduleFallback
}

export interface KanbanStageCallbacks {
  populateAvatarSlot: (slot: HTMLElement, bot: FleetBotNode) => void
  getOpenChatsCount: (botId: string) => number | null
  fetchKanbanData: (input?: { includeAutomations?: boolean }) => Promise<FleetKanbanDataResponse>
  fetchBotDoneHistory: (input: {
    botId: string
    limit?: number
    cursor?: string
  }) => Promise<FleetBotDoneHistoryResponse>
  onFocusBot: (bot: FleetBotNode) => void
  onOpenBotDetail: (
    bot: FleetBotNode,
    originEl: HTMLElement | null,
    options?: { initialTab?: 'tasks' | 'chats' }
  ) => void
  onOpenBotMenu?: (bot: FleetBotNode, anchorEl: HTMLElement) => void
  onFocusNeedsYou?: (botId: string, itemUid?: string, chatId?: string | null) => void
  onFocusWorker?: (botId: string, workerId: string) => void
  onFocusPeerCollab?: (
    helperBotId: string,
    targetChatId: string | null,
    topicShort: string
  ) => void
  onFocusCompletion?: (completionId: string) => void
  onOpenExternalPr?: (url: string, completionId?: string) => void
  nyReplyStore?: NeedsYouReplyStore
  prefersReducedMotion: () => boolean
}

export interface KanbanStageUpdateInput {
  groups: readonly FleetGroup[]
  bots: readonly FleetBotNode[]
  recentCompletions?: readonly FleetRecentCompletion[]
  seq?: number
  width: number
  locale: LocaleCode
  msg: UiMessages
  organizeMode?: boolean
}

interface BotDoneHistoryState {
  items: FleetKanbanDoneItem[]
  seenUids: Set<string>
  nextCursor: string | null
  hasLoadedOnce: boolean
  loading: boolean
  reqGen: number
}

interface ResolvedBotState {
  bot: FleetBotNode
  botData: FleetKanbanBotData | null
  columns: BotKanbanColumns
  recentCompletions: FleetRecentCompletion[]
  heldActiveRows: Array<{ bot: FleetBotNode; card: KanbanCard }>
  heldUnattributedRows: Array<{ bot: FleetBotNode; card: KanbanCard }>
  urgentCount: number
  plannedCount: number
  activeCount: number
  heldActiveCount: number
  doneCount: number
  isActive: boolean
  urgencyRank: number
  inputIdx: number
}

interface ScopedCardRow {
  bot: FleetBotNode
  card: KanbanCard
  searchBlob: string
}

interface ScopedCompletionRow {
  bot: FleetBotNode
  completion: FleetRecentCompletion
  searchBlob: string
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

function resolveBotUrgencyRank(bot: FleetBotNode, columns: BotKanbanColumns): number {
  const hasNeedsYou =
    bot.state === 'running_needs_you' ||
    bot.state === 'needs_you' ||
    bot.needsYouCount > 0 ||
    columns.active.some((c) => c.tier === 'needs_you')
  if (hasNeedsYou) return 0

  const hasError = bot.state === 'error' || columns.active.some((c) => c.tier === 'error')
  if (hasError) return 1

  return 2 + getBotStatePriority(bot.state)
}

function createBotStatusGlyph(bot: FleetBotNode, urgencyRank: number): SVGSVGElement {
  if (urgencyRank === 0) return createBellSvg('bf-kanban-status-svg is-needs-you', false)
  if (urgencyRank === 1) return createAlertTriangleSvg('bf-kanban-status-svg is-error')
  if (bot.state === 'running') return createGearSvg('bf-kanban-status-svg is-running')
  if (bot.state === 'waiting') return createHourglassSvg('bf-kanban-status-svg is-waiting', false)
  if (bot.state === 'just_finished') return createCheckSvg('bf-kanban-status-svg is-done', false)
  if (bot.state === 'planned') return createPlannedSvg('bf-kanban-status-svg is-planned')
  return createStandbyIconSvg('bf-kanban-status-svg is-idle')
}

function createTierGlyph(tier: KanbanActiveTier): SVGSVGElement {
  if (tier === 'needs_you') return createBellSvg('bf-kanban-card-svg is-needs-you', false)
  if (tier === 'error') return createAlertTriangleSvg('bf-kanban-card-svg is-error')
  if (tier === 'waiting') return createHourglassSvg('bf-kanban-card-svg is-waiting', false)
  return createGearSvg('bf-kanban-card-svg is-running')
}

function resolveBlockerReason(card: KanbanCard): string {
  const itemQuestion = card.item?.question?.trim()
  if (itemQuestion) return itemQuestion
  const itemWait = card.item?.waitText?.trim()
  if (itemWait) return itemWait
  const workerName = card.worker?.name?.trim()
  if (workerName) return workerName
  return card.title
}

function buildCardSearchBlob(bot: FleetBotNode, card: KanbanCard, msg: UiMessages): string {
  const parts: string[] = [bot.name, card.title]
  if (card.item?.number != null) parts.push(`#${card.item.number}`)
  if (card.item?.question) parts.push(card.item.question)
  if (card.item?.waitText) parts.push(card.item.waitText)
  if (card.worker?.name) parts.push(card.worker.name)
  if (card.worker?.branch) parts.push(card.worker.branch)
  if (card.peerEdge?.peerBotName) parts.push(card.peerEdge.peerBotName)
  if (card.peerEdge?.topicShort) parts.push(card.peerEdge.topicShort)
  for (const edge of card.attachedPeerEdges) {
    parts.push(edge.peerBotName)
    if (edge.topicShort) parts.push(edge.topicShort)
  }
  if (card.doneItem?.number != null) parts.push(`#${card.doneItem.number}`)
  if (card.automation) {
    parts.push(
      formatKanbanScheduleLabel(
        card.automation.kind,
        card.automation.scheduleLabel ?? '',
        msg
      )
    )
  }
  return parts.join(' ').toLowerCase()
}

function computeInputFingerprint(input: KanbanStageUpdateInput): string {
  if (typeof input.seq === 'number') return `seq:${input.seq}`
  const botPart = input.bots
    .map(
      (b) =>
        `${b.id}:${b.state}:${b.needsYouCount}:${b.inProgressCount}:${b.waitingCount}:${b.plannedCount}:${b.lastActivityAt}:${b.workers.length}:${b.peerEdges.length}`
    )
    .join('|')
  const compPart = (input.recentCompletions ?? [])
    .map((c) => `${c.id}:${c.readAt ?? 0}`)
    .join('|')
  return `fp:${botPart}#${compPart}`
}

export class KanbanStageController {
  private readonly host: HTMLElement
  private readonly callbacks: KanbanStageCallbacks

  // Persistent DOM scaffold (strictly preserved across fleet.patch updates)
  private stageEl: HTMLElement | null = null
  private sidebarEl: HTMLElement | null = null
  private mainPaneEl: HTMLElement | null = null
  private botStripEl: HTMLElement | null = null
  private stickyHeaderEl: HTMLElement | null = null
  private headerTopEl: HTMLElement | null = null
  private headerControlsEl: HTMLElement | null = null
  private segmentedEl: HTMLElement | null = null
  private crossBotToggleBtn: HTMLButtonElement | null = null
  private filterWrapEl: HTMLElement | null = null
  private filterInputEl: HTMLInputElement | null = null
  private filterClearBtn: HTMLButtonElement | null = null
  private scrollBodyEl: HTMLElement | null = null
  private indexEl: HTMLElement | null = null
  private jumpToastEl: HTMLElement | null = null

  private hidden = false
  private disposed = false
  private visibilityGen = 0

  // V1/V2 Swiss Index UI state
  private selectedBotId: string = 'all'
  private activeTab: KanbanTabKey = 'all'
  private crossBotOnly = false
  private sidebarCollapsed = false
  private idleMenuOpen = false
  private narrowFilterOpen = false
  private filterQuery = ''
  private activeExpanded = false
  private donePreviewExpanded = false
  private unattributedExpanded = false
  private openOverflowCardId: string | null = null

  private lastInput: KanbanStageUpdateInput | null = null
  private lastRequestedFingerprint: string | null = null
  private lastAppliedKanbanSeq = -1
  private kanbanData: FleetKanbanDataResponse | null = null

  private debounceTimer: ReturnType<typeof setTimeout> | null = null
  private jumpToastTimer: ReturnType<typeof setTimeout> | null = null
  private jumpToastFadeTimer: ReturnType<typeof setTimeout> | null = null
  private activeFetchGen: number | null = null
  private fetchDirty = false

  private readonly botHistoryMap = new Map<string, BotDoneHistoryState>()
  private readonly sidebarNavBtnMap = new Map<string, HTMLButtonElement>()
  private readonly stripChipBtnMap = new Map<string, HTMLButtonElement>()
  private sidebarHeadEl: HTMLElement | null = null
  private sidebarAllBtn: HTMLButtonElement | null = null
  private sidebarToggleBtn: HTMLButtonElement | null = null
  private sidebarListEl: HTMLElement | null = null
  private stripRailEl: HTMLElement | null = null
  private stripIdleWrapEl: HTMLElement | null = null
  private stripIdleBtn: HTMLButtonElement | null = null
  private idleMenuEl: HTMLElement | null = null
  private readonly onDocumentClickBound: (ev: Event) => void
  private readonly onDocumentKeydownBound: (ev: Event) => void
  private unsubscribeNyStore: (() => void) | null = null
  private lastNySurfaceSig = ''

  constructor(host: HTMLElement, callbacks: KanbanStageCallbacks) {
    this.host = host
    this.callbacks = callbacks
    this.onDocumentClickBound = (ev: Event) => {
      if (this.disposed) return
      const target = ev.target as Node | null
      let changed = false
      if (this.idleMenuOpen) {
        if (!target || !this.botStripEl || !this.botStripEl.contains(target)) {
          this.idleMenuOpen = false
          changed = true
        }
      }
      if (this.openOverflowCardId !== null) {
        const targetEl = target as HTMLElement | null
        const insidePopover =
          typeof targetEl?.closest === 'function' &&
          Boolean(
            targetEl.closest('[data-kanban-holder-popover="1"]') ||
              targetEl.closest('[data-kanban-holder-overflow="1"]')
          )
        if (!insidePopover) {
          this.openOverflowCardId = null
          changed = true
        }
      }
      if (changed) {
        this.renderCurrent()
      }
    }
    this.onDocumentKeydownBound = (ev: Event) => {
      if (this.disposed || this.hidden) return
      const keyEv = ev as KeyboardEvent
      if (keyEv.key !== 'Escape') return
      if (this.openOverflowCardId !== null) {
        const prevCardId = this.openOverflowCardId
        this.openOverflowCardId = null
        keyEv.preventDefault()
        keyEv.stopPropagation()
        this.renderCurrent()
        const rows = this.indexEl?.querySelectorAll<HTMLElement>('[data-kanban-card]') ?? []
        for (let i = 0; i < rows.length; i += 1) {
          if (rows[i].dataset.kanbanCard === prevCardId) {
            rows[i].querySelector<HTMLButtonElement>('button[data-kanban-holder-overflow="1"]')?.focus()
            break
          }
        }
        return
      }
      if (this.idleMenuOpen) {
        this.idleMenuOpen = false
        keyEv.preventDefault()
        keyEv.stopPropagation()
        this.renderCurrent()
        this.stripIdleBtn?.focus()
      }
    }
    if (typeof document !== 'undefined') {
      document.addEventListener('click', this.onDocumentClickBound)
      document.addEventListener('keydown', this.onDocumentKeydownBound)
    }
    if (callbacks.nyReplyStore) {
      this.unsubscribeNyStore = callbacks.nyReplyStore.subscribe(() => {
        if (this.disposed || this.hidden) return
        const sig = callbacks.nyReplyStore!.getSurfaceRenderSig('kanban')
        if (sig === this.lastNySurfaceSig) return
        this.lastNySurfaceSig = sig
        this.syncUrgentNeedsYouInPlace()
      })
    }
  }

  private getOrCreateBotHistory(botId: string): BotDoneHistoryState {
    let state = this.botHistoryMap.get(botId)
    if (!state) {
      state = {
        items: [],
        seenUids: new Set<string>(),
        nextCursor: null,
        hasLoadedOnce: false,
        loading: false,
        reqGen: 0
      }
      this.botHistoryMap.set(botId, state)
    }
    return state
  }

  private clearDebounceTimer(): void {
    if (this.debounceTimer !== null) {
      clearTimeout(this.debounceTimer)
      this.debounceTimer = null
    }
  }

  private clearJumpToast(): void {
    if (this.jumpToastFadeTimer !== null) {
      clearTimeout(this.jumpToastFadeTimer)
      this.jumpToastFadeTimer = null
    }
    if (this.jumpToastTimer !== null) {
      clearTimeout(this.jumpToastTimer)
      this.jumpToastTimer = null
    }
    if (this.jumpToastEl) {
      this.jumpToastEl.remove()
      this.jumpToastEl = null
    }
  }

  private showJumpToast(text: string): void {
    if (this.disposed || this.hidden || !this.stageEl) return
    this.clearJumpToast()
    const toast = el('div', 'bf-kanban-jump-toast', text)
    toast.dataset.kanbanJumpToast = '1'
    toast.setAttribute('role', 'status')
    toast.setAttribute('aria-live', 'polite')
    this.stageEl.appendChild(toast)
    this.jumpToastEl = toast
    const reduceMotion = this.callbacks.prefersReducedMotion()
    if (!reduceMotion && KANBAN_JUMP_TOAST_MS > KANBAN_JUMP_TOAST_FADE_MS) {
      this.jumpToastFadeTimer = setTimeout(() => {
        this.jumpToastFadeTimer = null
        if (this.jumpToastEl === toast) {
          toast.classList.add('is-fading')
        }
      }, KANBAN_JUMP_TOAST_MS - KANBAN_JUMP_TOAST_FADE_MS)
    }
    this.jumpToastTimer = setTimeout(() => {
      this.clearJumpToast()
    }, KANBAN_JUMP_TOAST_MS)
  }

  private triggerPeerJump(
    peerBotId: string,
    peerBotName: string,
    targetChatId: string | null,
    topicShort: string,
    msg?: UiMessages
  ): void {
    if (this.openOverflowCardId !== null) {
      this.openOverflowCardId = null
      this.renderCurrent()
    }
    this.callbacks.onFocusPeerCollab?.(peerBotId, targetChatId, topicShort)
    const activeMsg = msg ?? this.lastInput?.msg
    if (activeMsg) {
      this.showJumpToast(activeMsg.kanbanJumpToast(peerBotName))
    }
  }

  private selectBot(nextBotId: string): void {
    const changed = this.selectedBotId !== nextBotId
    if (changed) {
      // Invalidate any in-flight done history fetch for the previous bot to prevent cross-bot race leaks
      if (this.selectedBotId !== 'all') {
        const prevState = this.botHistoryMap.get(this.selectedBotId)
        if (prevState && prevState.loading) {
          prevState.reqGen += 1
          prevState.loading = false
        }
      }
      this.selectedBotId = nextBotId
      this.activeExpanded = false
      this.donePreviewExpanded = false
      this.openOverflowCardId = null
      if (this.scrollBodyEl) {
        this.scrollBodyEl.scrollTop = 0
      }
    }
    this.idleMenuOpen = false
    this.renderCurrent()
  }

  private resolveOriginElement(botId: string, fallbackEl: HTMLElement | null): HTMLElement | null {
    if (this.stageEl) {
      const nodes = this.stageEl.querySelectorAll<HTMLElement>('[data-stage-bot-id]')
      for (let i = 0; i < nodes.length; i += 1) {
        if (nodes[i].dataset.stageBotId === botId) {
          return nodes[i]
        }
      }
    }
    return fallbackEl
  }

  private ensureStageScaffold(msg: UiMessages): HTMLElement {
    if (this.stageEl && this.stageEl.parentElement === this.host) {
      this.stageEl.setAttribute('aria-label', msg.kanbanStageAriaLabel)
      if (this.filterInputEl) {
        this.filterInputEl.placeholder = msg.kanbanFilterPlaceholder
        this.filterInputEl.setAttribute('aria-label', msg.kanbanFilterPlaceholder)
      }
      if (this.filterClearBtn) {
        this.filterClearBtn.setAttribute('aria-label', msg.detailChatsFilterClearAriaLabel)
        this.filterClearBtn.title = msg.detailChatsFilterClearAriaLabel
      }
      if (this.crossBotToggleBtn) {
        this.crossBotToggleBtn.textContent = msg.kanbanFilterCrossBot
        this.crossBotToggleBtn.title = msg.kanbanFilterCrossBot
        this.crossBotToggleBtn.setAttribute('aria-pressed', this.crossBotOnly ? 'true' : 'false')
        this.crossBotToggleBtn.classList.toggle('is-active', this.crossBotOnly)
      }
      return this.stageEl
    }

    if (!this.stageEl) {
      const stage = el('section', 'bf-kanban-stage')
      stage.setAttribute('role', 'region')
      stage.dataset.kanbanStage = '1'
      stage.setAttribute('aria-label', msg.kanbanStageAriaLabel)

      const sidebar = el('aside', 'bf-kanban-sidebar')
      sidebar.dataset.kanbanSidebar = '1'
      sidebar.dataset.kanbanSidebarCollapsed = this.sidebarCollapsed ? '1' : '0'

      const mainPane = el('div', 'bf-kanban-main')

      const botStrip = el('div', 'bf-kanban-bot-strip')
      botStrip.dataset.kanbanBotStrip = '1'

      const stickyHeader = el('header', 'bf-kanban-sticky-header')
      stickyHeader.dataset.kanbanStickyHeader = '1'

      const headerTop = el('div', 'bf-kanban-header-top')
      const headerControls = el('div', 'bf-kanban-header-controls')

      const segmented = el('div', 'bf-kanban-segmented')
      segmented.dataset.kanbanSegmented = '1'
      segmented.setAttribute('role', 'group')

      const filterWrap = el('div', 'bf-kanban-filter-wrap')
      filterWrap.appendChild(createFilterSearchSvg('bf-kanban-filter-icon'))

      const filterInput = el('input', 'bf-kanban-filter-input')
      filterInput.type = 'search'
      filterInput.dataset.kanbanFilterInput = '1'
      filterInput.placeholder = msg.kanbanFilterPlaceholder
      filterInput.setAttribute('aria-label', msg.kanbanFilterPlaceholder)
      filterInput.value = this.filterQuery
      filterInput.addEventListener('input', () => {
        this.filterQuery = filterInput.value
        this.renderCurrent()
      })
      filterInput.addEventListener('keydown', (ev) => {
        const keyEv = ev as KeyboardEvent
        if (keyEv.key === 'Escape') {
          keyEv.preventDefault()
          keyEv.stopPropagation()
          if (this.filterQuery !== '' || filterInput.value !== '' || this.narrowFilterOpen) {
            this.filterQuery = ''
            filterInput.value = ''
            this.narrowFilterOpen = false
            this.renderCurrent()
          }
        }
      })

      const filterClear = el('button', 'bf-kanban-filter-clear', '×')
      filterClear.type = 'button'
      filterClear.hidden = this.filterQuery.length === 0
      filterClear.setAttribute('aria-label', msg.detailChatsFilterClearAriaLabel)
      filterClear.title = msg.detailChatsFilterClearAriaLabel
      filterClear.addEventListener('click', (e) => {
        e.stopPropagation()
        this.filterQuery = ''
        filterInput.value = ''
        this.renderCurrent()
        filterInput.focus()
      })

      const crossBotBtn = el('button', 'bf-kanban-cross-bot-btn', msg.kanbanFilterCrossBot)
      crossBotBtn.type = 'button'
      crossBotBtn.dataset.kanbanCrossBotToggle = '1'
      crossBotBtn.setAttribute('aria-pressed', this.crossBotOnly ? 'true' : 'false')
      crossBotBtn.title = msg.kanbanFilterCrossBot
      crossBotBtn.addEventListener('click', (e) => {
        e.stopPropagation()
        this.crossBotOnly = !this.crossBotOnly
        if (this.crossBotOnly && (this.activeTab === 'planned' || this.activeTab === 'done')) {
          this.activeTab = 'active'
        }
        this.renderCurrent()
      })

      filterWrap.append(filterInput, filterClear)
      headerControls.append(segmented, crossBotBtn, filterWrap)
      stickyHeader.append(headerTop, headerControls)

      const scrollBody = el('div', 'bf-kanban-scroll-body')
      scrollBody.dataset.kanbanScrollBody = '1'

      const indexEl = el('div', 'bf-kanban-index')
      indexEl.dataset.kanbanIndex = '1'
      scrollBody.appendChild(indexEl)

      mainPane.append(botStrip, stickyHeader, scrollBody)
      stage.append(sidebar, mainPane)

      this.stageEl = stage
      this.sidebarEl = sidebar
      this.mainPaneEl = mainPane
      this.botStripEl = botStrip
      this.stickyHeaderEl = stickyHeader
      this.headerTopEl = headerTop
      this.headerControlsEl = headerControls
      this.segmentedEl = segmented
      this.crossBotToggleBtn = crossBotBtn
      this.filterWrapEl = filterWrap
      this.filterInputEl = filterInput
      this.filterClearBtn = filterClear
      this.scrollBodyEl = scrollBody
      this.indexEl = indexEl
    } else {
      this.stageEl.setAttribute('aria-label', msg.kanbanStageAriaLabel)
    }

    this.host.replaceChildren(this.stageEl)
    return this.stageEl
  }

  update(input: KanbanStageUpdateInput): void {
    if (this.disposed) return
    this.lastInput = input

    if (this.hidden || input.organizeMode) {
      return
    }

    this.renderCurrent()

    const fp = computeInputFingerprint(input)
    if (this.kanbanData === null || fp !== this.lastRequestedFingerprint) {
      this.lastRequestedFingerprint = fp
      this.requestKanbanRefresh()
    }
  }

  toggleNarrowFilter(): boolean {
    if (this.disposed) return false
    this.narrowFilterOpen = !this.narrowFilterOpen
    if (!this.narrowFilterOpen && this.filterQuery !== '') {
      this.filterQuery = ''
      if (this.filterInputEl) this.filterInputEl.value = ''
    }
    this.renderCurrent()
    if (this.narrowFilterOpen && this.filterInputEl) {
      this.filterInputEl.focus()
    }
    return this.narrowFilterOpen
  }

  setHidden(hidden: boolean): void {
    if (this.disposed) return
    if (hidden) {
      this.hidden = true
      this.visibilityGen += 1
      this.idleMenuOpen = false
      this.openOverflowCardId = null
      this.clearDebounceTimer()
      this.clearJumpToast()
      this.activeFetchGen = null
      this.fetchDirty = false
      this.lastRequestedFingerprint = null
      for (const state of this.botHistoryMap.values()) {
        state.reqGen += 1
        state.loading = false
      }
      return
    }

    const wasHidden = this.hidden
    this.hidden = false
    if (wasHidden && this.lastInput && !this.lastInput.organizeMode) {
      this.renderCurrent()
    }
  }

  dispose(): void {
    if (this.disposed) return
    this.disposed = true
    this.hidden = true
    this.visibilityGen += 1
    this.idleMenuOpen = false
    this.openOverflowCardId = null
    this.clearDebounceTimer()
    this.clearJumpToast()
    this.unsubscribeNyStore?.()
    this.unsubscribeNyStore = null
    this.activeFetchGen = null
    this.fetchDirty = false
    if (typeof document !== 'undefined') {
      document.removeEventListener('click', this.onDocumentClickBound)
      document.removeEventListener('keydown', this.onDocumentKeydownBound)
    }
    for (const state of this.botHistoryMap.values()) {
      state.reqGen += 1
      state.loading = false
    }
    this.botHistoryMap.clear()
    this.sidebarNavBtnMap.clear()
    this.stripChipBtnMap.clear()
    this.sidebarHeadEl = null
    this.sidebarAllBtn = null
    this.sidebarToggleBtn = null
    this.sidebarListEl = null
    this.stripRailEl = null
    this.stripIdleWrapEl = null
    this.stripIdleBtn = null
    this.idleMenuEl = null
    this.stageEl?.remove()
    this.stageEl = null
    this.sidebarEl = null
    this.mainPaneEl = null
    this.botStripEl = null
    this.stickyHeaderEl = null
    this.headerTopEl = null
    this.headerControlsEl = null
    this.segmentedEl = null
    this.crossBotToggleBtn = null
    this.filterWrapEl = null
    this.filterInputEl = null
    this.filterClearBtn = null
    this.scrollBodyEl = null
    this.indexEl = null
    this.lastInput = null
    this.kanbanData = null
  }

  private requestKanbanRefresh(): void {
    if (this.disposed || this.hidden) return

    if (this.activeFetchGen === this.visibilityGen) {
      this.fetchDirty = true
      return
    }

    this.clearDebounceTimer()
    const scheduledGen = this.visibilityGen
    this.debounceTimer = setTimeout(() => {
      this.debounceTimer = null
      if (this.disposed || this.hidden || scheduledGen !== this.visibilityGen) return
      void this.executeKanbanFetch(scheduledGen)
    }, KANBAN_FETCH_DEBOUNCE_MS)
  }

  private async executeKanbanFetch(myGen: number): Promise<void> {
    if (this.disposed || this.hidden || myGen !== this.visibilityGen) return
    if (this.activeFetchGen === myGen) {
      this.fetchDirty = true
      return
    }

    this.activeFetchGen = myGen
    this.fetchDirty = false

    try {
      const res = await this.callbacks.fetchKanbanData({ includeAutomations: true })
      if (this.disposed || this.hidden || myGen !== this.visibilityGen) return
      this.activeFetchGen = null

      if (res && typeof res === 'object') {
        const resSeq = typeof res.seq === 'number' ? res.seq : -1
        if (resSeq >= this.lastAppliedKanbanSeq) {
          this.lastAppliedKanbanSeq = resSeq
          this.kanbanData = res
          this.renderCurrent()
        }
      }
    } catch {
      if (this.disposed || this.hidden || myGen !== this.visibilityGen) return
      this.activeFetchGen = null
    }

    if (!this.disposed && !this.hidden && myGen === this.visibilityGen && this.fetchDirty) {
      this.fetchDirty = false
      this.requestKanbanRefresh()
    }
  }

  private async loadBotDoneHistory(botId: string): Promise<void> {
    if (this.disposed || this.hidden) return
    const state = this.getOrCreateBotHistory(botId)
    if (state.loading) return
    if (state.hasLoadedOnce && state.nextCursor === null) return

    state.loading = true
    state.reqGen += 1
    const myReqGen = state.reqGen
    const myVisGen = this.visibilityGen
    const cursor = state.hasLoadedOnce ? (state.nextCursor ?? undefined) : undefined

    this.renderCurrent()

    try {
      const reqInput: { botId: string; limit: number; cursor?: string } = {
        botId,
        limit: KANBAN_DONE_HISTORY_LIMIT
      }
      if (cursor !== undefined) {
        reqInput.cursor = cursor
      }
      const res = await this.callbacks.fetchBotDoneHistory(reqInput)
      if (
        this.disposed ||
        this.hidden ||
        myVisGen !== this.visibilityGen ||
        myReqGen !== state.reqGen
      ) {
        return
      }
      state.loading = false
      if (res && res.ok) {
        state.hasLoadedOnce = true
        state.nextCursor = res.nextCursor ?? null
        for (const item of res.items ?? []) {
          if (!state.seenUids.has(item.uid)) {
            state.seenUids.add(item.uid)
            state.items.push(item)
          }
        }
      }
      this.renderCurrent()
    } catch {
      if (
        this.disposed ||
        this.hidden ||
        myVisGen !== this.visibilityGen ||
        myReqGen !== state.reqGen
      ) {
        return
      }
      state.loading = false
      this.renderCurrent()
    }
  }

  private renderCurrent(): void {
    if (this.disposed || this.hidden || !this.lastInput) return
    const input = this.lastInput
    const { bots, recentCompletions = [], width, msg } = input

    const stage = this.ensureStageScaffold(msg)
    const layoutMode = resolveKanbanLayoutMode(width)
    stage.dataset.kanbanLayout = layoutMode

    // Group & sort recent completions per bot (unread first, then newest)
    const completionsByBot = new Map<string, FleetRecentCompletion[]>()
    for (const comp of recentCompletions) {
      const list = completionsByBot.get(comp.botId) ?? []
      list.push(comp)
      completionsByBot.set(comp.botId, list)
    }
    for (const list of completionsByBot.values()) {
      list.sort((a, b) => {
        const aUnread = a.readAt === null ? 0 : 1
        const bUnread = b.readAt === null ? 0 : 1
        return aUnread - bUnread || b.completedAt - a.completedAt
      })
    }

    const automations = this.kanbanData?.automations ?? []
    const botById = new Map<string, FleetBotNode>(bots.map((b) => [b.id, b]))
    const peerStateByBotId = new Map<string, BotState>(bots.map((b) => [b.id, b.state]))
    const activeBots: ResolvedBotState[] = []
    const idleBots: ResolvedBotState[] = []
    const resolvedById = new Map<string, ResolvedBotState>()
    const allResolved: ResolvedBotState[] = []

    bots.forEach((bot, inputIdx) => {
      const botData =
        this.kanbanData?.bots?.[bot.id] ??
        (this.kanbanData === null && bot.needsYouItems.length > 0
          ? {
              botId: bot.id,
              plannedItems: [],
              inProgressItems: [],
              waitingItems: [],
              needsYouItems: bot.needsYouItems.map((ny) => ({
                uid: ny.uid,
                number: ny.number,
                status: 'needs_you' as const,
                title: ny.title,
                doneMeans: null,
                question: ny.question,
                waitText: null,
                waitAt: null,
                chatId: ny.chatId,
                chatKind: ny.chatKind,
                prLink: ny.prLink,
                dispatchRefs: [],
                createdAt: null,
                updatedAt: bot.lastActivityAt
              })),
              truncatedCounts: { planned: 0, inProgress: 0, waiting: 0, needsYou: 0 }
            }
          : null)
      const histState = this.botHistoryMap.get(bot.id)
      const columns = buildBotKanbanColumns({
        bot,
        botData,
        automations,
        doneItems: histState?.items ?? [],
        peerStateByBotId
      })
      const botCompletions = completionsByBot.get(bot.id) ?? []

      const plannedCount = columns.planned.length
      const activeCount = columns.active.length
      const doneCount = botCompletions.length + columns.done.length
      const urgentCount = columns.active.filter(
        (c) => c.tier === 'needs_you' || c.tier === 'error'
      ).length
      const urgencyRank = resolveBotUrgencyRank(bot, columns)

      const entry: ResolvedBotState = {
        bot,
        botData,
        columns,
        recentCompletions: botCompletions,
        heldActiveRows: [],
        heldUnattributedRows: [],
        urgentCount,
        plannedCount,
        activeCount,
        heldActiveCount: 0,
        doneCount,
        isActive: false,
        urgencyRank,
        inputIdx
      }
      resolvedById.set(bot.id, entry)
      allResolved.push(entry)
    })

    // Q2=A: Aggregate held cross-Bot tasks onto each peer Bot without double-counting
    const heldSeenByPeer = new Map<string, Set<string>>()
    const heldUnattrSeenByPeer = new Map<string, Set<string>>()
    for (const originEntry of allResolved) {
      for (const card of originEntry.columns.active) {
        if (card.attachedPeerEdges.length === 0) continue
        const cardKey = `${originEntry.bot.id}::${card.id}`
        for (const edge of card.attachedPeerEdges) {
          if (edge.peerBotId === originEntry.bot.id) continue
          const peerEntry = resolvedById.get(edge.peerBotId)
          if (!peerEntry) continue
          let seen = heldSeenByPeer.get(edge.peerBotId)
          if (!seen) {
            seen = new Set<string>()
            heldSeenByPeer.set(edge.peerBotId, seen)
          }
          if (seen.has(cardKey)) continue
          seen.add(cardKey)
          peerEntry.heldActiveRows.push({ bot: originEntry.bot, card })
        }
      }
      for (const card of originEntry.columns.unattributed) {
        if (card.origin !== 'synthetic_peer_wait' || !card.peerEdge) continue
        const peerBotId = card.peerEdge.peerBotId
        if (peerBotId === originEntry.bot.id) continue
        const peerEntry = resolvedById.get(peerBotId)
        if (!peerEntry) continue
        const cardKey = `${originEntry.bot.id}::${card.id}`
        let seen = heldUnattrSeenByPeer.get(peerBotId)
        if (!seen) {
          seen = new Set<string>()
          heldUnattrSeenByPeer.set(peerBotId, seen)
        }
        if (seen.has(cardKey)) continue
        seen.add(cardKey)
        peerEntry.heldUnattributedRows.push({ bot: originEntry.bot, card })
      }
    }

    for (const entry of allResolved) {
      entry.heldActiveCount = entry.heldActiveRows.length
      entry.isActive =
        entry.plannedCount > 0 ||
        entry.activeCount > 0 ||
        entry.heldActiveCount > 0 ||
        entry.heldUnattributedRows.length > 0 ||
        entry.doneCount > 0 ||
        entry.bot.state !== 'idle'
      if (entry.isActive) {
        activeBots.push(entry)
      } else {
        idleBots.push(entry)
      }
    }

    // Radar sort: urgent (needs_you -> error) -> active by state priority -> input order
    activeBots.sort((a, b) => a.urgencyRank - b.urgencyRank || a.inputIdx - b.inputIdx)

    // Ensure selectedBotId still exists; fall back to 'all'
    if (this.selectedBotId !== 'all' && !resolvedById.has(this.selectedBotId)) {
      this.selectedBotId = 'all'
      this.activeExpanded = false
      this.donePreviewExpanded = false
    }

    stage.dataset.kanbanSelectedBot = this.selectedBotId
    stage.dataset.kanbanFilterOpen =
      this.narrowFilterOpen || this.filterQuery.trim().length > 0 ? '1' : '0'

    const selectedEntry =
      this.selectedBotId === 'all' ? null : (resolvedById.get(this.selectedBotId) ?? null)

    // 1. Render Navigation: Left Sidebar (wide) OR Sticky Chip Strip (medium/narrow)
    if (layoutMode === 'wide') {
      this.idleMenuOpen = false
      if (this.botStripEl) {
        if (this.botStripEl.children.length > 0) {
          this.botStripEl.replaceChildren()
        }
        this.botStripEl.hidden = true
      }
      this.stripChipBtnMap.clear()
      this.stripRailEl = null
      this.stripIdleWrapEl = null
      this.stripIdleBtn = null
      this.idleMenuEl = null
      if (this.sidebarEl) {
        this.sidebarEl.hidden = false
        this.sidebarEl.dataset.kanbanSidebarCollapsed = this.sidebarCollapsed ? '1' : '0'
        this.renderSidebar(this.sidebarEl, activeBots, idleBots, msg)
      }
    } else {
      if (this.sidebarEl) {
        if (this.sidebarEl.children.length > 0) {
          this.sidebarEl.replaceChildren()
        }
        this.sidebarEl.hidden = true
      }
      this.sidebarNavBtnMap.clear()
      this.sidebarHeadEl = null
      this.sidebarAllBtn = null
      this.sidebarToggleBtn = null
      this.sidebarListEl = null
      if (this.botStripEl) {
        this.botStripEl.hidden = false
        this.renderBotStrip(this.botStripEl, activeBots, idleBots, selectedEntry, msg)
      }
    }

    // 2. Collect rows for current scope ('all' or single bot, including Q2=A held tasks in single-bot mode)
    const scopedEntries: ResolvedBotState[] =
      selectedEntry !== null ? [selectedEntry] : [...activeBots, ...idleBots]

    const urgentRows: ScopedCardRow[] = []
    const normalActiveRows: ScopedCardRow[] = []
    const plannedRows: ScopedCardRow[] = []
    const recentDoneRows: ScopedCompletionRow[] = []
    const historyDoneRows: ScopedCardRow[] = []
    const unattributedRows: ScopedCardRow[] = []
    const seenScopedActiveKeys = new Set<string>()
    const seenScopedUnattrKeys = new Set<string>()
    let truncatedActiveTotal = 0
    let truncatedPlannedTotal = 0

    const pushScopedActiveCard = (originBot: FleetBotNode, card: KanbanCard): void => {
      const key = `${originBot.id}::${card.id}`
      if (seenScopedActiveKeys.has(key)) return
      seenScopedActiveKeys.add(key)
      const tier: KanbanActiveTier = card.tier ?? 'running'
      const row: ScopedCardRow = {
        bot: originBot,
        card,
        searchBlob: buildCardSearchBlob(originBot, card, msg)
      }
      if (tier === 'needs_you' || tier === 'error') {
        urgentRows.push(row)
      } else {
        normalActiveRows.push(row)
      }
    }

    const pushScopedUnattributedCard = (originBot: FleetBotNode, card: KanbanCard): void => {
      const key = `${originBot.id}::${card.id}`
      if (seenScopedUnattrKeys.has(key)) return
      seenScopedUnattrKeys.add(key)
      unattributedRows.push({
        bot: originBot,
        card,
        searchBlob: buildCardSearchBlob(originBot, card, msg)
      })
    }

    for (const entry of scopedEntries) {
      const trunc = entry.botData?.truncatedCounts
      if (trunc) {
        truncatedActiveTotal +=
          (trunc.needsYou ?? 0) + (trunc.inProgress ?? 0) + (trunc.waiting ?? 0)
        truncatedPlannedTotal += trunc.planned ?? 0
      }

      for (const card of entry.columns.active) {
        pushScopedActiveCard(entry.bot, card)
      }

      for (const card of entry.columns.unattributed) {
        pushScopedUnattributedCard(entry.bot, card)
      }

      for (const card of entry.columns.planned) {
        plannedRows.push({
          bot: entry.bot,
          card,
          searchBlob: buildCardSearchBlob(entry.bot, card, msg)
        })
      }

      for (const comp of entry.recentCompletions) {
        const summaryText = comp.summary || msg.receiptFallbackSummary
        recentDoneRows.push({
          bot: entry.bot,
          completion: comp,
          searchBlob: `${entry.bot.name} ${summaryText}`.toLowerCase()
        })
      }

      for (const card of entry.columns.done) {
        historyDoneRows.push({
          bot: entry.bot,
          card,
          searchBlob: buildCardSearchBlob(entry.bot, card, msg)
        })
      }
    }

    // Q2=A: In single-Bot mode, also show cross-Bot tasks currently held by the selected Bot
    if (selectedEntry !== null) {
      for (const held of selectedEntry.heldActiveRows) {
        pushScopedActiveCard(held.bot, held.card)
      }
      for (const heldUnattr of selectedEntry.heldUnattributedRows) {
        pushScopedUnattributedCard(heldUnattr.bot, heldUnattr.card)
      }
    }

    // Keep needs_you strictly before error among urgent rows, and unread before read among completions
    urgentRows.sort((a, b) => {
      const aRank = a.card.tier === 'needs_you' ? 0 : 1
      const bRank = b.card.tier === 'needs_you' ? 0 : 1
      return aRank - bRank
    })
    recentDoneRows.sort((a, b) => {
      const aUnread = a.completion.readAt === null ? 0 : 1
      const bUnread = b.completion.readAt === null ? 0 : 1
      return aUnread - bUnread || b.completion.completedAt - a.completion.completedAt
    })

    // 3. Apply inline case-insensitive filter & Cross-Bot toggle
    const normQuery = this.filterQuery.trim().toLowerCase()
    const isTextFiltering = normQuery.length > 0
    const isFiltering = isTextFiltering || this.crossBotOnly

    if (this.filterClearBtn) {
      this.filterClearBtn.hidden = this.filterQuery.length === 0
    }
    if (this.filterInputEl && this.filterInputEl.value !== this.filterQuery) {
      this.filterInputEl.value = this.filterQuery
    }
    if (this.crossBotToggleBtn) {
      this.crossBotToggleBtn.textContent = msg.kanbanFilterCrossBot
      this.crossBotToggleBtn.title = msg.kanbanFilterCrossBot
      this.crossBotToggleBtn.setAttribute('aria-pressed', this.crossBotOnly ? 'true' : 'false')
      this.crossBotToggleBtn.classList.toggle('is-active', this.crossBotOnly)
    }

    const matchesText = (row: { searchBlob: string }): boolean =>
      !isTextFiltering || row.searchBlob.includes(normQuery)

    const filteredUrgent = urgentRows.filter(
      (r) => matchesText(r) && (!this.crossBotOnly || r.card.attachedPeerEdges.length > 0)
    )
    const filteredNormalActive = normalActiveRows.filter(
      (r) => matchesText(r) && (!this.crossBotOnly || r.card.attachedPeerEdges.length > 0)
    )
    const filteredPlanned = this.crossBotOnly
      ? []
      : plannedRows.filter((r) => matchesText(r))
    const filteredRecentDone = this.crossBotOnly
      ? []
      : recentDoneRows.filter((r) => matchesText(r))
    const filteredHistoryDone = this.crossBotOnly
      ? []
      : historyDoneRows.filter((r) => matchesText(r))
    const filteredUnattributed = unattributedRows.filter(
      (r) => matchesText(r) && (!this.crossBotOnly || r.card.origin === 'synthetic_peer_wait')
    )

    const activeTotal = urgentRows.length + normalActiveRows.length
    const plannedTotal = plannedRows.length
    const doneTotal = recentDoneRows.length + historyDoneRows.length
    const allTotal = activeTotal + plannedTotal + doneTotal

    const activeHits = filteredUrgent.length + filteredNormalActive.length
    const plannedHits = filteredPlanned.length
    const doneHits = filteredRecentDone.length + filteredHistoryDone.length
    const allHits = activeHits + plannedHits + doneHits

    // 4. Render Sticky Split Header Top Row & 4-Segment Control
    if (this.headerTopEl) {
      this.renderHeaderTop(
        this.headerTopEl,
        selectedEntry,
        activeBots.length,
        urgentRows.length,
        normalActiveRows.length,
        msg
      )
    }

    if (this.segmentedEl) {
      this.renderSegmentedTabs(
        this.segmentedEl,
        {
          all: { hit: allHits, total: allTotal },
          active: { hit: activeHits, total: activeTotal },
          planned: { hit: plannedHits, total: plannedTotal },
          done: { hit: doneHits, total: doneTotal }
        },
        isFiltering,
        msg
      )
    }

    // 5. Render Unified Full-Width Swiss Catalog Index inside persistent scrollBodyEl
    if (this.indexEl) {
      this.renderIndex(this.indexEl, {
        selectedEntry,
        layoutMode,
        botById,
        allBotsEmpty: activeBots.length === 0 && selectedEntry === null,
        isFiltering,
        filteredUrgent,
        filteredNormalActive,
        filteredPlanned,
        filteredRecentDone,
        filteredHistoryDone,
        filteredUnattributed,
        truncatedActiveTotal,
        truncatedPlannedTotal,
        msg
      })
    }
  }

  private renderSidebar(
    sidebar: HTMLElement,
    activeBots: readonly ResolvedBotState[],
    idleBots: readonly ResolvedBotState[],
    msg: UiMessages
  ): void {
    if (
      !this.sidebarHeadEl ||
      !this.sidebarListEl ||
      !this.sidebarAllBtn ||
      !this.sidebarToggleBtn ||
      this.sidebarHeadEl.parentElement !== sidebar
    ) {
      const head = el('div', 'bf-kanban-sidebar-head')
      const allBtn = el('button', 'bf-kanban-nav-item bf-kanban-nav-item--all')
      allBtn.type = 'button'
      allBtn.dataset.kanbanBotNav = 'all'
      allBtn.addEventListener('click', () => this.selectBot('all'))

      const toggleBtn = el('button', 'bf-kanban-sidebar-toggle')
      toggleBtn.type = 'button'
      toggleBtn.dataset.kanbanSidebarToggle = '1'
      toggleBtn.appendChild(createSidebarToggleSvg('bf-kanban-sidebar-toggle-svg'))
      toggleBtn.addEventListener('click', () => {
        this.sidebarCollapsed = !this.sidebarCollapsed
        this.renderCurrent()
      })

      head.append(allBtn, toggleBtn)

      const list = el('div', 'bf-kanban-sidebar-list')
      list.setAttribute('role', 'list')

      sidebar.replaceChildren(head, list)
      this.sidebarHeadEl = head
      this.sidebarAllBtn = allBtn
      this.sidebarToggleBtn = toggleBtn
      this.sidebarListEl = list
    }

    // Reconcile persistent [全部活躍] & [◧] head buttons strictly in-place (preserving focus)
    const totalUrgent = activeBots.reduce((sum, b) => sum + b.urgentCount, 0)
    const allBtn = this.sidebarAllBtn
    const isAllSelected = this.selectedBotId === 'all'
    allBtn.className = `bf-kanban-nav-item bf-kanban-nav-item--all${isAllSelected ? ' is-selected' : ''}`
    allBtn.dataset.active = isAllSelected ? '1' : '0'
    allBtn.setAttribute('aria-pressed', isAllSelected ? 'true' : 'false')
    allBtn.title = msg.kanbanAllActiveLabel

    const allDot = el(
      'span',
      `bf-kanban-nav-all-dot${totalUrgent > 0 ? ' has-urgent' : ''}`
    )
    allDot.setAttribute('aria-hidden', 'true')
    const allLabel = el('span', 'bf-kanban-nav-label', msg.kanbanAllActiveLabel)
    const allCount = el(
      'span',
      'bf-kanban-nav-count bf-tabular-nums',
      String(activeBots.length)
    )
    allBtn.replaceChildren(allDot, allLabel, allCount)

    const toggleBtn = this.sidebarToggleBtn
    toggleBtn.setAttribute('aria-expanded', this.sidebarCollapsed ? 'false' : 'true')
    toggleBtn.setAttribute('aria-label', msg.kanbanSidebarToggleTooltip)
    toggleBtn.title = msg.kanbanSidebarToggleTooltip

    // Scrollable 21-Bot Radar list (reconciled in-place to preserve button references & focus)
    const list = this.sidebarListEl
    const liveIds = new Set<string>()
    const orderedNodes: HTMLElement[] = []

    for (const entry of activeBots) {
      liveIds.add(entry.bot.id)
      orderedNodes.push(this.reconcileSidebarBotItem(entry, false))
    }

    if (idleBots.length > 0) {
      const existingDivider = list.querySelector<HTMLElement>('.bf-kanban-sidebar-divider')
      const divider = existingDivider ?? el('div', 'bf-kanban-sidebar-divider')
      divider.replaceChildren(
        el('span', 'bf-kanban-sidebar-divider-text', msg.kanbanIdleMenuBtn(idleBots.length))
      )
      orderedNodes.push(divider)

      for (const entry of idleBots) {
        liveIds.add(entry.bot.id)
        orderedNodes.push(this.reconcileSidebarBotItem(entry, true))
      }
    }

    for (const oldId of [...this.sidebarNavBtnMap.keys()]) {
      if (!liveIds.has(oldId)) {
        this.sidebarNavBtnMap.delete(oldId)
      }
    }

    const sameOrder =
      list.children.length === orderedNodes.length &&
      orderedNodes.every((node, idx) => list.children[idx] === node)
    if (!sameOrder) {
      list.replaceChildren(...orderedNodes)
    }
  }

  private reconcileSidebarBotItem(entry: ResolvedBotState, isIdle: boolean): HTMLButtonElement {
    const { bot } = entry
    const isSelected = this.selectedBotId === bot.id
    const isUrgent = entry.urgencyRank <= 1

    let btn = this.sidebarNavBtnMap.get(bot.id)
    if (!btn) {
      btn = el('button', 'bf-kanban-nav-item')
      btn.type = 'button'
      btn.dataset.kanbanBotNav = bot.id
      btn.dataset.stageBotId = bot.id
      const capturedBotId = bot.id
      btn.addEventListener('click', () => this.selectBot(capturedBotId))
      this.sidebarNavBtnMap.set(bot.id, btn)
    }

    const totalActiveCount = entry.activeCount + entry.heldActiveCount
    btn.className = `bf-kanban-nav-item${isSelected ? ' is-selected' : ''}${isIdle ? ' is-idle' : ''}${entry.urgencyRank === 0 ? ' is-urgent-ny' : entry.urgencyRank === 1 ? ' is-urgent-err' : ''}`
    btn.dataset.active = isSelected ? '1' : '0'
    btn.setAttribute('aria-pressed', isSelected ? 'true' : 'false')
    btn.title =
      isUrgent && totalActiveCount > entry.urgentCount
        ? `${bot.name} (${totalActiveCount})`
        : bot.name

    const avWrap = el('span', 'bf-kanban-nav-av-wrap')
    const av = el('span', 'bf-kanban-nav-av')
    av.dataset.avatarBot = bot.id
    this.callbacks.populateAvatarSlot(av, bot)
    avWrap.appendChild(av)

    const statusPip = el('span', 'bf-kanban-nav-status-pip')
    statusPip.setAttribute('aria-hidden', 'true')
    statusPip.appendChild(createBotStatusGlyph(bot, entry.urgencyRank))
    avWrap.appendChild(statusPip)

    const name = el('span', 'bf-kanban-nav-label', bot.name)
    const children: HTMLElement[] = [avWrap, name]

    const badgeCount = isUrgent
      ? Math.max(1, entry.urgentCount)
      : totalActiveCount > 0
        ? totalActiveCount
        : entry.heldUnattributedRows.length > 0
          ? entry.heldUnattributedRows.length
          : entry.plannedCount > 0
            ? entry.plannedCount
            : entry.doneCount
    if (badgeCount > 0) {
      const badge = el(
        'span',
        `bf-kanban-nav-count bf-tabular-nums${entry.urgencyRank === 0 ? ' is-ny' : entry.urgencyRank === 1 ? ' is-err' : ''}`,
        String(badgeCount)
      )
      children.push(badge)
    }

    btn.replaceChildren(...children)
    return btn
  }

  private renderBotStrip(
    strip: HTMLElement,
    activeBots: readonly ResolvedBotState[],
    idleBots: readonly ResolvedBotState[],
    selectedEntry: ResolvedBotState | null,
    msg: UiMessages
  ): void {
    // Keep stripRailEl & stripIdleWrapEl permanently attached to strip (never detach rail on patch)
    if (
      !this.stripRailEl ||
      !this.stripIdleWrapEl ||
      this.stripRailEl.parentElement !== strip ||
      this.stripIdleWrapEl.parentElement !== strip
    ) {
      this.stripRailEl = el('div', 'bf-kanban-strip-rail')
      this.stripIdleWrapEl = el('div', 'bf-kanban-idle-menu-wrap')
      this.stripIdleBtn = null
      this.idleMenuEl = null
      strip.replaceChildren(this.stripRailEl, this.stripIdleWrapEl)
    }
    const rail = this.stripRailEl
    const idleWrap = this.stripIdleWrapEl

    const railNodes: HTMLElement[] = []
    const liveIds = new Set<string>()

    // [全部活躍] chip
    let allChip = this.stripChipBtnMap.get('all')
    if (!allChip) {
      allChip = el('button', 'bf-kanban-strip-chip bf-kanban-strip-chip--all')
      allChip.type = 'button'
      allChip.dataset.kanbanBotNav = 'all'
      allChip.addEventListener('click', () => this.selectBot('all'))
      this.stripChipBtnMap.set('all', allChip)
    }
    liveIds.add('all')
    allChip.className = `bf-kanban-strip-chip bf-kanban-strip-chip--all${this.selectedBotId === 'all' ? ' is-selected' : ''}`
    allChip.dataset.active = this.selectedBotId === 'all' ? '1' : '0'
    allChip.setAttribute('aria-pressed', this.selectedBotId === 'all' ? 'true' : 'false')
    allChip.replaceChildren(
      el('span', 'bf-kanban-strip-chip-name', msg.kanbanAllActiveLabel),
      el('span', 'bf-kanban-strip-chip-count bf-tabular-nums', String(activeBots.length))
    )
    railNodes.push(allChip)

    // Active bot chips (reconciled in-place)
    for (const entry of activeBots) {
      liveIds.add(entry.bot.id)
      railNodes.push(this.reconcileStripBotChip(entry))
    }

    // If an idle bot is currently selected, pin its chip in the strip so it stays visible & focusable for FLIP origin
    if (selectedEntry && !selectedEntry.isActive) {
      liveIds.add(selectedEntry.bot.id)
      railNodes.push(this.reconcileStripBotChip(selectedEntry))
    }

    for (const oldId of [...this.stripChipBtnMap.keys()]) {
      if (!liveIds.has(oldId)) {
        this.stripChipBtnMap.delete(oldId)
      }
    }

    const sameRailOrder =
      rail.children.length === railNodes.length &&
      railNodes.every((node, idx) => rail.children[idx] === node)
    if (!sameRailOrder) {
      rail.replaceChildren(...railNodes)
    }

    // Reconcile pinned [待機 N ▾] trigger in-place inside stripIdleWrapEl
    if (idleBots.length > 0) {
      idleWrap.hidden = false
      if (!this.stripIdleBtn || this.stripIdleBtn.parentElement !== idleWrap) {
        const idleBtn = el('button', 'bf-kanban-strip-chip bf-kanban-idle-menu-btn')
        idleBtn.type = 'button'
        idleBtn.dataset.kanbanIdleMenuBtn = '1'
        idleBtn.setAttribute('aria-haspopup', 'menu')
        idleBtn.addEventListener('click', (e) => {
          e.stopPropagation()
          this.idleMenuOpen = !this.idleMenuOpen
          this.renderCurrent()
        })
        idleWrap.replaceChildren(idleBtn)
        this.stripIdleBtn = idleBtn
      }
      const idleBtn = this.stripIdleBtn
      idleBtn.className = `bf-kanban-strip-chip bf-kanban-idle-menu-btn${this.idleMenuOpen ? ' is-open' : ''}`
      idleBtn.setAttribute('aria-expanded', this.idleMenuOpen ? 'true' : 'false')
      const caret = el('span', 'bf-kanban-idle-menu-caret', '▾')
      caret.setAttribute('aria-hidden', 'true')
      idleBtn.replaceChildren(
        el('span', 'bf-kanban-idle-menu-label', msg.kanbanIdleMenuBtn(idleBots.length)),
        caret
      )
    } else {
      idleWrap.hidden = true
      if (idleWrap.children.length > 0) {
        idleWrap.replaceChildren()
      }
      this.stripIdleBtn = null
    }

    // Incrementally mount/update/remove idle menu popover without disturbing stripRailEl
    if (this.idleMenuOpen && idleBots.length > 0) {
      if (!this.idleMenuEl || this.idleMenuEl.parentElement !== strip) {
        const menu = el('div', 'bf-kanban-idle-menu')
        menu.dataset.kanbanIdleMenu = '1'
        menu.setAttribute('role', 'menu')
        menu.addEventListener('click', (e) => e.stopPropagation())
        strip.appendChild(menu)
        this.idleMenuEl = menu
      }
      const menuItems: HTMLElement[] = []
      for (const entry of idleBots) {
        const opt = el(
          'button',
          `bf-kanban-idle-option${this.selectedBotId === entry.bot.id ? ' is-selected' : ''}`
        )
        opt.type = 'button'
        opt.setAttribute('role', 'menuitem')
        opt.dataset.kanbanBotNav = entry.bot.id
        opt.dataset.active = this.selectedBotId === entry.bot.id ? '1' : '0'
        opt.title = entry.bot.name

        const av = el('span', 'bf-kanban-strip-av')
        av.dataset.avatarBot = entry.bot.id
        this.callbacks.populateAvatarSlot(av, entry.bot)

        opt.append(av, el('span', 'bf-kanban-idle-option-name', entry.bot.name))
        opt.addEventListener('click', () => this.selectBot(entry.bot.id))
        menuItems.push(opt)
      }
      this.idleMenuEl.replaceChildren(...menuItems)
    } else if (this.idleMenuEl) {
      this.idleMenuEl.remove()
      this.idleMenuEl = null
    }
  }

  private reconcileStripBotChip(entry: ResolvedBotState): HTMLButtonElement {
    const { bot } = entry
    const isSelected = this.selectedBotId === bot.id
    let chip = this.stripChipBtnMap.get(bot.id)
    if (!chip) {
      chip = el('button', 'bf-kanban-strip-chip')
      chip.type = 'button'
      chip.dataset.kanbanBotNav = bot.id
      chip.dataset.stageBotId = bot.id
      const capturedBotId = bot.id
      chip.addEventListener('click', () => this.selectBot(capturedBotId))
      this.stripChipBtnMap.set(bot.id, chip)
    }

    const totalActiveCount = entry.activeCount + entry.heldActiveCount
    chip.className = `bf-kanban-strip-chip${isSelected ? ' is-selected' : ''}${entry.urgencyRank === 0 ? ' is-urgent-ny' : entry.urgencyRank === 1 ? ' is-urgent-err' : ''}${!entry.isActive ? ' is-idle' : ''}`
    chip.dataset.active = isSelected ? '1' : '0'
    chip.setAttribute('aria-pressed', isSelected ? 'true' : 'false')
    chip.title =
      entry.urgencyRank <= 1 && totalActiveCount > entry.urgentCount
        ? `${bot.name} (${totalActiveCount})`
        : bot.name

    const av = el('span', 'bf-kanban-strip-av')
    av.dataset.avatarBot = bot.id
    this.callbacks.populateAvatarSlot(av, bot)

    const children: HTMLElement[] = [av, el('span', 'bf-kanban-strip-chip-name', bot.name)]
    const badgeCount =
      entry.urgencyRank <= 1
        ? Math.max(1, entry.urgentCount)
        : totalActiveCount > 0
          ? totalActiveCount
          : entry.heldUnattributedRows.length > 0
            ? entry.heldUnattributedRows.length
            : entry.plannedCount
    if (badgeCount > 0) {
      children.push(
        el(
          'span',
          `bf-kanban-strip-chip-count bf-tabular-nums${entry.urgencyRank === 0 ? ' is-ny' : entry.urgencyRank === 1 ? ' is-err' : ''}`,
          String(badgeCount)
        )
      )
    }

    chip.replaceChildren(...children)
    return chip
  }

  private renderHeaderTop(
    headerTop: HTMLElement,
    selectedEntry: ResolvedBotState | null,
    activeBotCount: number,
    urgentCount: number,
    activeTotal: number,
    msg: UiMessages
  ): void {
    const identity = el('div', 'bf-kanban-header-identity')
    const controls = el('div', 'bf-kanban-header-actions')

    if (selectedEntry === null) {
      // Overview 'all' mode: strictly 0 [+] or [❐ N] single-bot buttons
      identity.appendChild(el('h2', 'bf-kanban-header-title', msg.kanbanAllActiveLabel))
      const meta = el('div', 'bf-kanban-header-summary bf-tabular-nums')
      if (urgentCount > 0) {
        const nyPill = el(
          'span',
          'bf-kanban-summary-pill is-urgent',
          `${msg.kanbanUrgentSectionTitle} ${urgentCount}`
        )
        meta.appendChild(nyPill)
      }
      if (activeTotal > 0 || urgentCount === 0) {
        meta.appendChild(
          el(
            'span',
            'bf-kanban-summary-pill is-active',
            `${msg.kanbanColActive} ${activeTotal}`
          )
        )
      }
      if (activeBotCount > 0) {
        meta.appendChild(
          el('span', 'bf-kanban-summary-pill is-bots', msg.hubBotsCount(activeBotCount))
        )
      }
      controls.appendChild(meta)
      headerTop.replaceChildren(identity, controls)
      return
    }

    // Single-Bot mode: Avatar + Status + Name + Collab pill + [+] & [❐ N]
    const { bot } = selectedEntry
    const avSlot = el('span', 'bf-kanban-header-av')
    avSlot.dataset.avatarBot = bot.id
    this.callbacks.populateAvatarSlot(avSlot, bot)
    identity.appendChild(avSlot)

    const statusBadge = el('span', 'bf-kanban-header-status')
    statusBadge.setAttribute('aria-hidden', 'true')
    statusBadge.appendChild(createBotStatusGlyph(bot, selectedEntry.urgencyRank))
    identity.appendChild(statusBadge)

    const nameBtn = el('button', 'bf-kanban-header-name-btn', bot.name)
    nameBtn.type = 'button'
    nameBtn.title = bot.name
    nameBtn.addEventListener('click', () => {
      this.callbacks.onOpenBotDetail(
        bot,
        this.resolveOriginElement(bot.id, nameBtn),
        { initialTab: 'tasks' }
      )
    })
    identity.appendChild(nameBtn)

    const pendingPeers = bot.peerEdges.filter((e) => e.kind === 'pending')
    if (pendingPeers.length > 0) {
      const collabPill = el('span', 'bf-kanban-collab-badge')
      collabPill.dataset.kanbanCollabBadge = bot.id
      collabPill.appendChild(createReplyAssistSvg('bf-kanban-collab-svg'))
      const firstPeer = pendingPeers[0]
      const peerLabel =
        pendingPeers.length > 1
          ? `${firstPeer.peerBotName} +${pendingPeers.length - 1}`
          : firstPeer.peerBotName
      collabPill.appendChild(el('span', 'bf-kanban-collab-text', peerLabel))
      collabPill.title = peerLabel
      identity.appendChild(collabPill)
    }

    // [+] quick-focus button: strictly calls onFocusBot (0 write RPCs)
    const addBtn = el('button', 'bf-kanban-action-btn bf-kanban-add-btn')
    addBtn.type = 'button'
    addBtn.dataset.kanbanAddBtn = bot.id
    addBtn.title = msg.kanbanAddTaskTooltip
    addBtn.setAttribute('aria-label', msg.kanbanAddTaskTooltip)
    addBtn.appendChild(createPlusSvg('bf-kanban-action-svg'))
    addBtn.addEventListener('click', (e) => {
      e.stopPropagation()
      this.callbacks.onFocusBot(bot)
    })
    controls.appendChild(addBtn)

    // [❐ N] chats drawer button: reads cache only, 0 fleet.botChats storm
    const openChatsCount = this.callbacks.getOpenChatsCount(bot.id)
    const chatsBtn = el(
      'button',
      `bf-kanban-action-btn bf-kanban-chats-btn${openChatsCount !== null && openChatsCount > 1 ? ' has-multi' : ''}`
    )
    chatsBtn.type = 'button'
    chatsBtn.dataset.kanbanChatsBtn = bot.id
    const chatsLabel = msg.cardDrawerButton(openChatsCount)
    chatsBtn.title = chatsLabel
    chatsBtn.setAttribute('aria-label', chatsLabel)
    chatsBtn.appendChild(createWindowsStackSvg('bf-kanban-action-svg'))
    if (openChatsCount !== null) {
      chatsBtn.appendChild(
        el('span', 'bf-kanban-chats-count bf-tabular-nums', String(openChatsCount))
      )
    }
    chatsBtn.addEventListener('click', (e) => {
      e.stopPropagation()
      this.callbacks.onOpenBotDetail(
        bot,
        this.resolveOriginElement(bot.id, chatsBtn),
        { initialTab: 'chats' }
      )
    })
    controls.appendChild(chatsBtn)

    headerTop.replaceChildren(identity, controls)
  }

  private renderSegmentedTabs(
    segmented: HTMLElement,
    counts: Record<KanbanTabKey, { hit: number; total: number }>,
    isFiltering: boolean,
    msg: UiMessages
  ): void {
    const specs: ReadonlyArray<{ key: KanbanTabKey; label: string }> = [
      { key: 'all', label: msg.kanbanTabAll },
      { key: 'active', label: msg.kanbanColActive },
      { key: 'planned', label: msg.kanbanColPlanned },
      { key: 'done', label: msg.kanbanColDone }
    ]

    const nodes: HTMLElement[] = []
    for (const spec of specs) {
      const isActive = this.activeTab === spec.key
      const btn = el('button', `bf-kanban-seg-btn${isActive ? ' is-active' : ''}`)
      btn.type = 'button'
      btn.dataset.kanbanTab = spec.key
      btn.dataset.active = isActive ? '1' : '0'
      btn.setAttribute('aria-pressed', isActive ? 'true' : 'false')

      const labelEl = el('span', 'bf-kanban-seg-label', spec.label)
      const countInfo = counts[spec.key]
      const countText = isFiltering
        ? `${countInfo.hit}/${countInfo.total}`
        : String(countInfo.total)
      const countEl = el('span', 'bf-kanban-tab-count bf-tabular-nums', countText)
      countEl.dataset.kanbanTabCount = '1'
      if (isFiltering && countInfo.hit === 0) {
        countEl.classList.add('is-zero')
      }

      btn.append(labelEl, countEl)
      btn.addEventListener('click', () => {
        if (this.activeTab !== spec.key) {
          this.activeTab = spec.key
          if (this.scrollBodyEl) {
            this.scrollBodyEl.scrollTop = 0
          }
          this.renderCurrent()
        }
      })
      nodes.push(btn)
    }

    segmented.replaceChildren(...nodes)
  }

  private renderIndex(
    indexEl: HTMLElement,
    ctx: {
      selectedEntry: ResolvedBotState | null
      layoutMode: KanbanLayoutMode
      botById: ReadonlyMap<string, FleetBotNode>
      allBotsEmpty: boolean
      isFiltering: boolean
      filteredUrgent: readonly ScopedCardRow[]
      filteredNormalActive: readonly ScopedCardRow[]
      filteredPlanned: readonly ScopedCardRow[]
      filteredRecentDone: readonly ScopedCompletionRow[]
      filteredHistoryDone: readonly ScopedCardRow[]
      filteredUnattributed: readonly ScopedCardRow[]
      truncatedActiveTotal: number
      truncatedPlannedTotal: number
      msg: UiMessages
    }
  ): void {
    const {
      selectedEntry,
      layoutMode,
      botById,
      allBotsEmpty,
      isFiltering,
      filteredUrgent,
      filteredNormalActive,
      filteredPlanned,
      filteredRecentDone,
      filteredHistoryDone,
      filteredUnattributed,
      truncatedActiveTotal,
      truncatedPlannedTotal,
      msg
    } = ctx

    const frag = document.createDocumentFragment()
    let renderedAnySection = false

    const includeActive = this.activeTab === 'all' || this.activeTab === 'active'
    const includePlanned = this.activeTab === 'all' || this.activeTab === 'planned'
    const includeDone = this.activeTab === 'all' || this.activeTab === 'done'

    const hasTrackRows =
      (includeActive && (filteredUrgent.length > 0 || filteredNormalActive.length > 0)) ||
      (includePlanned && filteredPlanned.length > 0)
    if (hasTrackRows) {
      frag.appendChild(this.buildTrackHeader(msg))
    }

    // 1. Urgent L2 Focus Section (needs_you / error pinned at top, NEVER truncated by Cap-5)
    if (includeActive && filteredUrgent.length > 0) {
      renderedAnySection = true
      const sec = el('section', 'bf-kanban-section bf-kanban-section--urgent')
      sec.appendChild(
        this.buildSectionHeader(msg.kanbanUrgentSectionTitle, filteredUrgent.length, 'urgent')
      )
      const list = el('div', 'bf-kanban-urgent-list')
      for (const row of filteredUrgent) {
        list.appendChild(
          this.buildActiveRow(row.bot, row.card, true, botById, layoutMode, msg)
        )
      }
      sec.appendChild(list)
      frag.appendChild(sec)
    }

    // 2. Normal Active Section (running / waiting, 0 reason line, Cap-5 on 'all' tab)
    if (includeActive && filteredNormalActive.length > 0) {
      renderedAnySection = true
      const shouldCap =
        this.activeTab === 'all' &&
        !isFiltering &&
        !this.activeExpanded &&
        filteredNormalActive.length > KANBAN_ACTIVE_CAP
      const visibleRows = shouldCap
        ? filteredNormalActive.slice(0, KANBAN_ACTIVE_CAP)
        : filteredNormalActive

      const sec = el('section', 'bf-kanban-section bf-kanban-section--active')
      sec.appendChild(
        this.buildSectionHeader(msg.kanbanColActive, filteredNormalActive.length, 'active')
      )

      const sheet = el('div', 'bf-kanban-sheet')
      for (const row of visibleRows) {
        sheet.appendChild(
          this.buildActiveRow(row.bot, row.card, false, botById, layoutMode, msg)
        )
      }
      sec.appendChild(sheet)

      if (shouldCap) {
        const remaining = filteredNormalActive.length - KANBAN_ACTIVE_CAP
        const expandBtn = el('button', 'bf-kanban-expand-btn')
        expandBtn.type = 'button'
        expandBtn.dataset.kanbanActiveExpand = '1'
        expandBtn.textContent = `▾ ${msg.kanbanActiveExpandMore(remaining)}`
        expandBtn.addEventListener('click', () => {
          this.activeExpanded = true
          this.renderCurrent()
        })
        sec.appendChild(expandBtn)
      }

      if (truncatedActiveTotal > 0 && !isFiltering) {
        sec.appendChild(
          el('div', 'bf-kanban-truncated', msg.kanbanTruncatedMore(truncatedActiveTotal))
        )
      }

      frag.appendChild(sec)
    }

    // 3. Planned & Automations Section
    if (includePlanned && filteredPlanned.length > 0) {
      renderedAnySection = true
      const sec = el('section', 'bf-kanban-section bf-kanban-section--planned')
      sec.appendChild(
        this.buildSectionHeader(msg.kanbanColPlanned, filteredPlanned.length, 'planned')
      )

      const sheet = el('div', 'bf-kanban-sheet')
      for (const row of filteredPlanned) {
        sheet.appendChild(this.buildPlannedRow(row.bot, row.card, msg))
      }
      sec.appendChild(sheet)

      if (truncatedPlannedTotal > 0 && !isFiltering) {
        sec.appendChild(
          el('div', 'bf-kanban-truncated', msg.kanbanTruncatedMore(truncatedPlannedTotal))
        )
      }

      frag.appendChild(sec)
    }

    // 4. Done Section (3-stage collapse on 'all' tab; full screen on 'done' tab)
    const totalDoneFiltered = filteredRecentDone.length + filteredHistoryDone.length
    const unreadDoneCount = filteredRecentDone.filter((r) => r.completion.readAt === null).length

    if (includeDone) {
      if (this.activeTab === 'all' && !isFiltering) {
        if (totalDoneFiltered > 0) {
          renderedAnySection = true
          if (!this.donePreviewExpanded) {
            // Stage 1: Single compact summary row; 0 done detail rows in DOM
            const latestTitle =
              filteredRecentDone.length > 0
                ? filteredRecentDone[0].completion.summary || msg.receiptFallbackSummary
                : filteredHistoryDone[0].card.title

            const summaryBtn = el('button', 'bf-kanban-done-summary')
            summaryBtn.type = 'button'
            summaryBtn.dataset.kanbanDoneSummary = '1'
            summaryBtn.setAttribute('aria-expanded', 'false')

            summaryBtn.appendChild(createCheckSvg('bf-kanban-done-summary-svg', false))
            summaryBtn.appendChild(
              el('span', 'bf-kanban-done-summary-title', msg.kanbanColDone)
            )
            summaryBtn.appendChild(
              el(
                'span',
                'bf-kanban-done-summary-count bf-tabular-nums',
                String(totalDoneFiltered)
              )
            )
            if (unreadDoneCount > 0) {
              summaryBtn.appendChild(
                el(
                  'span',
                  'bf-kanban-done-unread-pill bf-tabular-nums',
                  msg.kanbanDoneUnreadBadge(unreadDoneCount)
                )
              )
            }
            const previewEl = el('span', 'bf-kanban-done-summary-preview', latestTitle)
            previewEl.title = latestTitle
            summaryBtn.appendChild(previewEl)

            const chev = el('span', 'bf-kanban-done-summary-chev', '▸')
            chev.setAttribute('aria-hidden', 'true')
            summaryBtn.appendChild(chev)

            summaryBtn.addEventListener('click', () => {
              this.donePreviewExpanded = true
              this.renderCurrent()
            })
            frag.appendChild(summaryBtn)
          } else {
            // Stage 2: In-place preview of up to 5 items + [▴ Collapse] & [View all N ▸]
            const sec = el('section', 'bf-kanban-section bf-kanban-section--done')

            const head = el('div', 'bf-kanban-section-head')
            const left = el('div', 'bf-kanban-section-head-left')
            left.appendChild(el('span', 'bf-kanban-section-dot is-done'))
            left.appendChild(el('span', 'bf-kanban-section-title', msg.kanbanColDone))
            left.appendChild(
              el('span', 'bf-kanban-section-count bf-tabular-nums', String(totalDoneFiltered))
            )
            if (unreadDoneCount > 0) {
              left.appendChild(
                el(
                  'span',
                  'bf-kanban-done-unread-pill bf-tabular-nums',
                  msg.kanbanDoneUnreadBadge(unreadDoneCount)
                )
              )
            }

            const actions = el('div', 'bf-kanban-section-actions')
            const collapseBtn = el('button', 'bf-kanban-text-btn')
            collapseBtn.type = 'button'
            collapseBtn.dataset.kanbanDoneCollapse = '1'
            collapseBtn.textContent = `▴ ${msg.kanbanDoneCollapse}`
            collapseBtn.addEventListener('click', () => {
              this.donePreviewExpanded = false
              this.renderCurrent()
            })

            const viewAllBtn = el('button', 'bf-kanban-text-btn is-primary')
            viewAllBtn.type = 'button'
            viewAllBtn.dataset.kanbanDoneViewAll = '1'
            viewAllBtn.textContent = `${msg.kanbanDoneViewAll(totalDoneFiltered)} ▸`
            viewAllBtn.addEventListener('click', () => {
              this.activeTab = 'done'
              if (this.scrollBodyEl) {
                this.scrollBodyEl.scrollTop = 0
              }
              this.renderCurrent()
            })

            actions.append(collapseBtn, viewAllBtn)
            head.append(left, actions)
            sec.appendChild(head)

            const sheet = el('div', 'bf-kanban-sheet')
            const previewRecent = filteredRecentDone.slice(0, KANBAN_DONE_PREVIEW_LIMIT)
            const remainingSlots = Math.max(0, KANBAN_DONE_PREVIEW_LIMIT - previewRecent.length)
            const previewHistory =
              remainingSlots > 0 ? filteredHistoryDone.slice(0, remainingSlots) : []

            for (const row of previewRecent) {
              sheet.appendChild(
                this.buildRecentCompletionRow(row.bot, row.completion, msg)
              )
            }
            if (previewHistory.length > 0) {
              sheet.appendChild(this.buildEarlierDivider(msg))
              for (const row of previewHistory) {
                sheet.appendChild(this.buildHistoricalDoneRow(row.bot, row.card))
              }
            }
            sec.appendChild(sheet)
            frag.appendChild(sec)
          }
        }
      } else {
        // Stage 3 full Done tab OR active inline filter auto-expanded Done
        const showSingleBotHistoryBtn =
          this.activeTab === 'done' && selectedEntry !== null && !isFiltering
        const histBtn =
          showSingleBotHistoryBtn && selectedEntry
            ? this.buildLoadEarlierButton(selectedEntry.bot.id, msg)
            : null

        if (totalDoneFiltered > 0 || histBtn !== null) {
          renderedAnySection = true
          const sec = el('section', 'bf-kanban-section bf-kanban-section--done')
          if (this.activeTab === 'all' && totalDoneFiltered > 0) {
            sec.appendChild(
              this.buildSectionHeader(msg.kanbanColDone, totalDoneFiltered, 'done')
            )
          }

          if (totalDoneFiltered > 0) {
            const sheet = el('div', 'bf-kanban-sheet')
            for (const row of filteredRecentDone) {
              sheet.appendChild(
                this.buildRecentCompletionRow(row.bot, row.completion, msg)
              )
            }
            if (filteredHistoryDone.length > 0) {
              sheet.appendChild(this.buildEarlierDivider(msg))
              for (const row of filteredHistoryDone) {
                sheet.appendChild(this.buildHistoricalDoneRow(row.bot, row.card))
              }
            }
            sec.appendChild(sheet)
          }

          if (histBtn) {
            sec.appendChild(histBtn)
          }

          frag.appendChild(sec)
        }
      }
    }

    // 4b. Q1=A: Bottom Unattributed Activity Section (hidden when 0, collapsed by default)
    if (includeActive && filteredUnattributed.length > 0) {
      renderedAnySection = true
      frag.appendChild(this.buildUnattributedSection(filteredUnattributed, botById, msg))
    }

    // 5. Empty states (All standby / Single-bot standby / Zero filter matches)
    if (!renderedAnySection) {
      const empty = el('div', 'bf-kanban-empty-banner')
      empty.dataset.kanbanEmptyBanner = '1'
      empty.setAttribute('role', 'status')
      empty.appendChild(createStandbyIconSvg('bf-kanban-empty-svg'))
      const emptyText = isFiltering
        ? msg.kanbanNoFilterMatches
        : allBotsEmpty
          ? msg.kanbanAllStandbyTitle
          : msg.kanbanStandbyTitle
      empty.appendChild(el('span', 'bf-kanban-empty-title', emptyText))
      frag.appendChild(empty)
    }

    indexEl.replaceChildren(frag)
  }

  private buildSectionHeader(
    title: string,
    count: number,
    tone: 'urgent' | 'active' | 'planned' | 'done'
  ): HTMLElement {
    const head = el('div', 'bf-kanban-section-head')
    const left = el('div', 'bf-kanban-section-head-left')
    const glyphWrap = el('span', `bf-kanban-section-glyph is-${tone}`)
    glyphWrap.setAttribute('aria-hidden', 'true')
    if (tone === 'urgent') {
      glyphWrap.appendChild(createBellSvg('bf-kanban-section-svg', false))
    } else if (tone === 'active') {
      glyphWrap.appendChild(createGearSvg('bf-kanban-section-svg'))
    } else if (tone === 'planned') {
      glyphWrap.appendChild(createPlannedSvg('bf-kanban-section-svg'))
    } else {
      glyphWrap.appendChild(createCheckSvg('bf-kanban-section-svg', false))
    }
    left.append(
      glyphWrap,
      el('span', 'bf-kanban-section-title', title),
      el('span', 'bf-kanban-section-count bf-tabular-nums', String(count))
    )
    head.appendChild(left)
    return head
  }

  private buildEarlierDivider(msg: UiMessages): HTMLElement {
    const divider = el('div', 'bf-kanban-earlier-divider')
    divider.dataset.kanbanDoneEarlierDivider = '1'
    divider.appendChild(el('span', 'bf-kanban-earlier-divider-label', msg.kanbanDoneEarlierDivider))
    return divider
  }

  private buildLoadEarlierButton(botId: string, msg: UiMessages): HTMLElement | null {
    const histState = this.botHistoryMap.get(botId)
    const exhausted = Boolean(
      histState && histState.hasLoadedOnce && histState.nextCursor === null
    )
    if (exhausted) return null

    const btn = el('button', 'bf-kanban-history-btn')
    btn.type = 'button'
    btn.dataset.kanbanHistoryBtn = botId
    if (histState?.loading) {
      btn.disabled = true
      btn.textContent = msg.kanbanHistoryLoading
    } else {
      btn.appendChild(createHistoryUndoSvg('bf-kanban-history-icon'))
      btn.appendChild(el('span', 'bf-kanban-history-label', `▾ ${msg.kanbanLoadEarlierBtn}`))
    }
    btn.title = msg.kanbanLoadEarlierBtn
    btn.setAttribute('aria-label', msg.kanbanLoadEarlierBtn)
    btn.addEventListener('click', (e) => {
      e.stopPropagation()
      void this.loadBotDoneHistory(botId)
    })
    return btn
  }

  private wireRowActivation(row: HTMLElement, onActivate: () => void): void {
    row.setAttribute('role', 'button')
    row.tabIndex = 0
    row.addEventListener('click', () => onActivate())
    row.addEventListener('keydown', (ev) => {
      const target = ev.target as HTMLElement | null
      if (
        target &&
        target !== row &&
        typeof target.closest === 'function' &&
        target.closest('button, a, input')
      ) {
        return
      }
      const keyEv = ev as KeyboardEvent
      if (keyEv.key === 'Enter' || keyEv.key === ' ') {
        keyEv.preventDefault()
        onActivate()
      }
    })
  }

  private buildTrackHeader(msg: UiMessages): HTMLElement {
    const head = el('div', 'bf-kanban-track-head')
    head.dataset.kanbanColHeader = '1'
    head.setAttribute('aria-hidden', 'true')
    head.append(
      el('span', 'bf-kanban-track-head-cell is-task', msg.kanbanColTask),
      el('span', 'bf-kanban-track-head-cell is-initiator', msg.kanbanColInitiator),
      el('span', 'bf-kanban-track-head-cell is-holder', msg.kanbanColHolder)
    )
    return head
  }

  private buildInitiatorCell(
    bot: FleetBotNode,
    options: { isWorking: boolean; isDimmed: boolean }
  ): HTMLElement {
    const cell = el('div', 'bf-kanban-initiator-cell')
    const init = el(
      'span',
      `bf-kanban-initiator${options.isDimmed ? ' is-dimmed' : ''}`
    )
    init.dataset.kanbanInitiator = bot.id
    if (options.isDimmed) {
      init.dataset.kanbanInitiatorDimmed = '1'
    }
    init.title = bot.name

    const av = el('span', 'bf-kanban-initiator-av')
    av.dataset.avatarBot = bot.id
    this.callbacks.populateAvatarSlot(av, bot)

    const name = el('span', 'bf-kanban-initiator-name', bot.name)
    init.append(av, name)

    if (options.isWorking) {
      const workDot = el('span', 'bf-kanban-initiator-working-dot')
      workDot.dataset.kanbanInitiatorWorking = '1'
      workDot.setAttribute('aria-hidden', 'true')
      init.appendChild(workDot)
    }

    cell.appendChild(init)
    return cell
  }

  private buildHolderButton(
    edge: FleetPeerEdge,
    botById: ReadonlyMap<string, FleetBotNode>,
    msg?: UiMessages
  ): HTMLButtonElement {
    const peerBot = botById.get(edge.peerBotId) ?? null
    const peerState: BotState = peerBot?.state ?? 'running'
    const btn = el(
      'button',
      `bf-kanban-holder-btn is-state-${peerState}`
    )
    btn.type = 'button'
    btn.dataset.kanbanHolderBtn = edge.peerBotId
    btn.dataset.holderState = peerState
    btn.title = edge.topicShort
      ? `${edge.peerBotName} — ${edge.topicShort}`
      : edge.peerBotName

    const av = el('span', 'bf-kanban-holder-av')
    if (peerBot) {
      av.dataset.avatarBot = peerBot.id
      this.callbacks.populateAvatarSlot(av, peerBot)
    } else {
      av.textContent = Array.from(edge.peerBotName.trim())[0]?.toUpperCase() ?? 'B'
    }

    const name = el('span', 'bf-kanban-holder-name', edge.peerBotName)

    const stateDot = el('span', `bf-kanban-holder-state is-state-${peerState}`)
    stateDot.dataset.holderState = peerState
    stateDot.setAttribute('aria-hidden', 'true')

    const arrow = el('span', 'bf-kanban-holder-arrow', '↗')
    arrow.setAttribute('aria-hidden', 'true')

    btn.append(av, name, stateDot, arrow)
    btn.addEventListener('click', (e) => {
      e.stopPropagation()
      this.triggerPeerJump(
        edge.peerBotId,
        edge.peerBotName,
        edge.targetChatId,
        edge.topicShort,
        msg
      )
    })
    return btn
  }

  private buildHolderCell(
    card: KanbanCard,
    botById: ReadonlyMap<string, FleetBotNode>,
    layoutMode: KanbanLayoutMode,
    msg?: UiMessages
  ): HTMLElement {
    const cell = el('div', 'bf-kanban-holder-cell')
    cell.dataset.kanbanHolderCell = '1'

    const edges = card.attachedPeerEdges
    if (edges.length === 0) {
      const dash = el('span', 'bf-kanban-holder-dash', '—')
      dash.setAttribute('aria-hidden', 'true')
      cell.appendChild(dash)
      return cell
    }

    cell.classList.add('has-holders')
    if (edges.length >= 2) {
      cell.classList.add('has-multi')
    }
    if (layoutMode !== 'wide') {
      const handoffArrow = el('span', 'bf-kanban-handoff-arrow', '↳')
      handoffArrow.dataset.kanbanHandoffArrow = '1'
      handoffArrow.setAttribute('aria-hidden', 'true')
      cell.appendChild(handoffArrow)
    }

    const directEdges = edges.slice(0, KANBAN_DIRECT_HOLDER_CAP)
    const overflowEdges = edges.slice(KANBAN_DIRECT_HOLDER_CAP)

    for (const edge of directEdges) {
      cell.appendChild(this.buildHolderButton(edge, botById, msg))
    }

    if (overflowEdges.length > 0) {
      const isOpen = this.openOverflowCardId === card.id
      const overflowWrap = el('div', 'bf-kanban-holder-overflow-wrap')

      const overflowBtn = el(
        'button',
        `bf-kanban-holder-overflow${isOpen ? ' is-open' : ''}`,
        `+${overflowEdges.length} ▾`
      )
      overflowBtn.type = 'button'
      overflowBtn.dataset.kanbanHolderOverflow = '1'
      overflowBtn.setAttribute('aria-haspopup', 'menu')
      overflowBtn.setAttribute('aria-expanded', isOpen ? 'true' : 'false')
      overflowBtn.addEventListener('click', (e) => {
        e.stopPropagation()
        this.openOverflowCardId = this.openOverflowCardId === card.id ? null : card.id
        this.renderCurrent()
      })
      overflowWrap.appendChild(overflowBtn)

      if (isOpen) {
        const popover = el('div', 'bf-kanban-holder-popover')
        popover.dataset.kanbanHolderPopover = '1'
        popover.setAttribute('role', 'menu')
        popover.addEventListener('click', (e) => e.stopPropagation())
        for (const extraEdge of overflowEdges) {
          const itemBtn = this.buildHolderButton(extraEdge, botById, msg)
          itemBtn.setAttribute('role', 'menuitem')
          popover.appendChild(itemBtn)
        }
        overflowWrap.appendChild(popover)
      }

      cell.appendChild(overflowWrap)
    }

    return cell
  }

  private buildUnattributedSection(
    rows: readonly ScopedCardRow[],
    botById: ReadonlyMap<string, FleetBotNode>,
    msg: UiMessages
  ): HTMLElement {
    const sec = el(
      'section',
      `bf-kanban-section bf-kanban-unattributed${this.unattributedExpanded ? ' is-expanded' : ''}`
    )
    sec.dataset.kanbanUnattributed = '1'

    const toggleBtn = el('button', 'bf-kanban-unattributed-toggle')
    toggleBtn.type = 'button'
    toggleBtn.dataset.kanbanUnattributedToggle = '1'
    toggleBtn.setAttribute('aria-expanded', this.unattributedExpanded ? 'true' : 'false')

    const chev = el(
      'span',
      'bf-kanban-unattributed-chev',
      this.unattributedExpanded ? '▾' : '▸'
    )
    chev.setAttribute('aria-hidden', 'true')

    toggleBtn.append(
      chev,
      el('span', 'bf-kanban-unattributed-title', msg.kanbanUnattributedTitle),
      el('span', 'bf-kanban-unattributed-count bf-tabular-nums', String(rows.length))
    )
    toggleBtn.addEventListener('click', (e) => {
      e.stopPropagation()
      this.unattributedExpanded = !this.unattributedExpanded
      this.renderCurrent()
    })
    sec.appendChild(toggleBtn)

    if (this.unattributedExpanded) {
      const list = el('div', 'bf-kanban-unattributed-list')
      list.dataset.kanbanUnattributedList = '1'

      for (const { bot, card } of rows) {
        const tier: KanbanActiveTier = card.tier ?? 'waiting'
        const itemRow = el(
          'div',
          `bf-kanban-unattributed-row bf-kanban-card--tier-${tier}`
        )
        itemRow.dataset.kanbanUnattributedRow = card.id

        const left = el('div', 'bf-kanban-unattributed-row-main')
        left.appendChild(createTierGlyph(tier))
        const titleText =
          card.origin === 'synthetic_peer_wait' && card.peerEdge?.topicShort
            ? card.peerEdge.topicShort
            : card.title
        const titleEl = el('span', 'bf-kanban-card-title', titleText)
        titleEl.title = card.title
        left.appendChild(titleEl)

        const initCell = this.buildInitiatorCell(bot, {
          isWorking: card.origin === 'synthetic_worker' && card.worker?.state === 'working',
          isDimmed: card.origin === 'synthetic_peer_wait'
        })

        const actionCell = el('div', 'bf-kanban-unattributed-row-action')
        if (card.origin === 'synthetic_peer_wait' && card.peerEdge) {
          actionCell.appendChild(this.buildHolderButton(card.peerEdge, botById, msg))
        } else if (card.origin === 'synthetic_worker' && card.worker) {
          const worker = card.worker
          const wkBtn = el('button', 'bf-kanban-worker-jump-btn')
          wkBtn.type = 'button'
          wkBtn.dataset.kanbanWorkerJump = worker.id
          wkBtn.title = worker.taskTitle || worker.name || worker.id
          const wkLabel = worker.branch || worker.name || worker.id
          const arrow = el('span', 'bf-kanban-holder-arrow', '↗')
          arrow.setAttribute('aria-hidden', 'true')
          wkBtn.append(el('span', 'bf-kanban-worker-jump-label', wkLabel), arrow)
          wkBtn.addEventListener('click', (e) => {
            e.stopPropagation()
            this.callbacks.onFocusWorker?.(bot.id, worker.id)
          })
          actionCell.appendChild(wkBtn)
        }

        itemRow.append(left, initCell, actionCell)
        list.appendChild(itemRow)
      }

      sec.appendChild(list)
    }

    return sec
  }

  private buildActiveRow(
    bot: FleetBotNode,
    card: KanbanCard,
    isUrgent: boolean,
    botById: ReadonlyMap<string, FleetBotNode>,
    layoutMode: KanbanLayoutMode,
    msg?: UiMessages
  ): HTMLElement {
    const tier: KanbanActiveTier = card.tier ?? 'running'
    const nyStore = this.callbacks.nyReplyStore
    const isUrgentNy = Boolean(isUrgent && tier === 'needs_you' && card.item)
    const nyNumber = isUrgentNy ? card.item!.number : null
    const nyEntry =
      nyStore && nyNumber !== null ? nyStore.getEntry(bot.id, nyNumber) : null
    const isDispatched = Boolean(nyEntry && nyEntry.phase === 'dispatched_waiting')
    const isNyOpen = Boolean(nyStore && nyNumber !== null && nyStore.isOpen('kanban', bot.id, nyNumber))
    const hasNyDraft = Boolean(nyStore && nyNumber !== null && nyStore.hasDraft(bot.id, nyNumber))
    const nyRef: NeedsYouReplyItemRef | null =
      isUrgentNy && nyNumber !== null && card.item
        ? {
            botId: bot.id,
            itemNumber: nyNumber,
            itemUid: card.item.uid,
            title: card.item.title,
            question: card.item.question,
            chatId: card.item.chatId
          }
        : null

    const hasPeerHolders = card.attachedPeerEdges.length > 0
    const row = el(
      'div',
      `bf-kanban-card ${isUrgent ? 'bf-kanban-card--urgent' : 'bf-kanban-card--row'} bf-kanban-card--tier-${tier}${hasPeerHolders ? ' is-cross-bot' : ''}${isDispatched ? ' bf-kanban-card--dispatched' : ''}`
    )
    row.dataset.kanbanCard = card.id
    row.dataset.kanbanCardOrigin = card.origin
    row.dataset.kanbanCardTier = tier
    row.dataset.kanbanCardSection = isUrgent ? 'urgent' : 'active'
    row.dataset.kanbanCardSurface = isUrgent ? 'urgent' : 'normal'
    if (nyRef) {
      row.dataset.nyBotId = bot.id
      row.dataset.nyItemNum = String(nyRef.itemNumber)
      row.dataset.nyItemUid = nyRef.itemUid
      row.dataset.nyItemTitle = nyRef.title
      if (nyRef.chatId) row.dataset.nyChatId = nyRef.chatId
    }

    const line1 = el('div', 'bf-kanban-card-row1 bf-kanban-card-row1--tracks')

    // Track 1: Task title, quiet demoted PR code, optional local worker tag & urgent NY controls
    const taskCell = el('div', 'bf-kanban-task-cell')
    taskCell.appendChild(createTierGlyph(tier))
    if (card.item?.number != null) {
      taskCell.appendChild(el('span', 'bf-kanban-card-num bf-tabular-nums', `#${card.item.number}`))
    }

    const displayTitle =
      card.origin === 'synthetic_peer_wait' && card.peerEdge?.topicShort
        ? card.peerEdge.topicShort
        : card.title
    const titleEl = el('span', 'bf-kanban-card-title', displayTitle)
    titleEl.title = card.title
    taskCell.appendChild(titleEl)

    const prLink = card.item?.prLink ?? card.worker?.prLink ?? null
    if (prLink && isSafeExternalUrl(prLink.url)) {
      const prCode = el('span', 'bf-kanban-pr-inline bf-tabular-nums', prLink.label)
      prCode.title = prLink.url
      taskCell.appendChild(prCode)
    }

    if (card.attachedWorkers.length > 0) {
      const firstWorker = card.attachedWorkers[0]
      const workerLabel =
        card.attachedWorkers.length > 1
          ? `${firstWorker.branch || firstWorker.name} +${card.attachedWorkers.length - 1}`
          : firstWorker.branch || firstWorker.name
      taskCell.appendChild(el('span', 'bf-kanban-meta-pill is-worker', workerLabel))
    }

    if (hasNyDraft && !isNyOpen && msg) {
      const draftDot = el('span', 'bf-ny-draft-dot')
      draftDot.title = msg.nyReplyDraftIndicatorTooltip
      taskCell.appendChild(draftDot)
    }

    if (isUrgentNy && card.item) {
      const nyActions = el('div', 'bf-kanban-ny-actions')
      if (nyStore && nyRef) {
        const toggleBtn = el('button', 'bf-kanban-ny-toggle-btn', isNyOpen ? '▴' : '▾')
        toggleBtn.type = 'button'
        toggleBtn.setAttribute('data-ny-toggle', String(nyRef.itemNumber))
        toggleBtn.setAttribute('aria-expanded', String(isNyOpen))
        if (msg) {
          const tip = isNyOpen ? msg.nyReplyCollapseTooltip : msg.nyReplyExpandTooltip
          toggleBtn.title = tip
          toggleBtn.setAttribute('aria-label', tip)
        }
        toggleBtn.addEventListener('click', (e) => {
          e.stopPropagation()
          nyStore.toggle('kanban', nyRef)
        })
        nyActions.appendChild(toggleBtn)
      }
      const jumpBtn = el('button', 'bf-ny-native-jump', '↗')
      jumpBtn.type = 'button'
      jumpBtn.setAttribute('data-ny-native-jump', '1')
      if (msg) {
        jumpBtn.title = msg.detailGoDecide
        jumpBtn.setAttribute('aria-label', `${card.item.title} — ${msg.detailGoDecide}`)
      }
      jumpBtn.addEventListener('click', (e) => {
        e.stopPropagation()
        this.callbacks.onFocusNeedsYou?.(bot.id, card.item!.uid, card.item!.chatId)
      })
      nyActions.appendChild(jumpBtn)
      taskCell.appendChild(nyActions)
    }

    // Track 2: Passive quiet Initiator info (frameless non-button, bubbles to parent row)
    const hasLocalWorkingWorker =
      card.origin === 'synthetic_bot' || card.attachedWorkers.some((w) => w.state === 'working')
    const isPurePeerWait =
      hasPeerHolders &&
      !hasLocalWorkingWorker &&
      (tier === 'waiting' || card.item?.status === 'waiting')
    const initiatorCell = this.buildInitiatorCell(bot, {
      isWorking: hasLocalWorkingWorker,
      isDimmed: isPurePeerWait
    })

    // Track 3: Current Holder cell (muted "—" for single-Bot; max 2 clickable pills + "+N ▾" for cross-Bot)
    const holderCell = this.buildHolderCell(card, botById, layoutMode, msg)

    line1.append(taskCell, initiatorCell, holderCell)
    row.appendChild(line1)

    // Strictly ONLY urgent (needs_you / error) cards expand [data-kanban-card-reason="1"]
    if (isUrgent && (tier === 'needs_you' || tier === 'error')) {
      const reasonText = resolveBlockerReason(card)
      const reasonEl = el('div', 'bf-kanban-card-reason', reasonText)
      reasonEl.dataset.kanbanCardReason = '1'
      reasonEl.title = reasonText
      row.appendChild(reasonEl)
    }

    if (nyStore && nyRef && msg) {
      if (isNyOpen) {
        const panel = nyStore.getOrCreatePanel('kanban', nyRef, msg, {
          showNativeJumpInFooter: false,
          hideReceiptNativeJump: true
        })
        row.appendChild(panel.el)
      } else if (isDispatched && nyEntry) {
        row.appendChild(
          createNeedsYouReceiptElement({
            entry: nyEntry,
            msg,
            hideNativeJump: true,
            onFocusNative: () =>
              this.callbacks.onFocusNeedsYou?.(
                bot.id,
                card.item!.uid,
                nyEntry.detail?.chatId ?? card.item!.chatId
              ),
            onToggleRefresh: () => nyStore.toggle('kanban', nyRef)
          })
        )
      }
    }

    this.wireRowActivation(row, () => {
      if (tier === 'needs_you' && card.item) {
        if (nyStore && nyRef) {
          nyStore.toggle('kanban', nyRef)
          return
        }
        if (this.callbacks.onFocusNeedsYou) {
          this.callbacks.onFocusNeedsYou(bot.id, card.item.uid, card.item.chatId)
          return
        }
      }
      if (card.origin === 'synthetic_worker' && card.worker && this.callbacks.onFocusWorker) {
        this.callbacks.onFocusWorker(bot.id, card.worker.id)
        return
      }
      if (card.attachedWorkers.length > 0 && this.callbacks.onFocusWorker) {
        this.callbacks.onFocusWorker(bot.id, card.attachedWorkers[0].id)
        return
      }
      this.callbacks.onOpenBotDetail(
        bot,
        this.resolveOriginElement(bot.id, row),
        { initialTab: 'tasks' }
      )
    })

    return row
  }

  private syncUrgentNeedsYouInPlace(): void {
    const nyStore = this.callbacks.nyReplyStore
    if (!nyStore || !this.indexEl || !this.lastInput) return
    const { msg, bots } = this.lastInput
    const botById = new Map(bots.map((b) => [b.id, b]))
    const rows = Array.from(
      this.indexEl.querySelectorAll<HTMLElement>(
        '.bf-kanban-card--urgent[data-ny-bot-id][data-ny-item-num]'
      )
    )
    for (const row of rows) {
      const botId = row.dataset.nyBotId
      const numRaw = row.dataset.nyItemNum
      const itemUid = row.dataset.nyItemUid ?? ''
      const title = row.dataset.nyItemTitle ?? ''
      const chatId = row.dataset.nyChatId ?? null
      if (!botId || !numRaw) continue
      const itemNum = Number(numRaw)
      if (!Number.isInteger(itemNum)) continue

      const bot = botById.get(botId)
      const nyItem = bot?.needsYouItems.find((i) => i.number === itemNum)
      const nyRef: NeedsYouReplyItemRef = {
        botId,
        itemNumber: itemNum,
        itemUid: nyItem?.uid ?? itemUid,
        title: nyItem?.title ?? title,
        question: nyItem?.question ?? null,
        chatId: nyItem?.chatId ?? chatId
      }

      const entry = nyStore.getEntry(botId, itemNum)
      const isDispatched = Boolean(entry && entry.phase === 'dispatched_waiting')
      const isOpen = nyStore.isOpen('kanban', botId, itemNum)
      const hasDraft = nyStore.hasDraft(botId, itemNum)

      row.classList.toggle('bf-kanban-card--dispatched', isDispatched)

      const toggleBtn = row.querySelector<HTMLButtonElement>(`[data-ny-toggle="${itemNum}"]`)
      if (toggleBtn) {
        toggleBtn.textContent = isOpen ? '▴' : '▾'
        toggleBtn.setAttribute('aria-expanded', String(isOpen))
        const tip = isOpen ? msg.nyReplyCollapseTooltip : msg.nyReplyExpandTooltip
        toggleBtn.title = tip
        toggleBtn.setAttribute('aria-label', tip)
      }

      const taskSlot =
        row.querySelector<HTMLElement>('.bf-kanban-task-cell') ??
        row.querySelector<HTMLElement>('.bf-kanban-card-row1')
      const existingDot = taskSlot?.querySelector<HTMLElement>('.bf-ny-draft-dot')
      if (hasDraft && !isOpen) {
        if (taskSlot && !existingDot) {
          const dot = el('span', 'bf-ny-draft-dot')
          dot.title = msg.nyReplyDraftIndicatorTooltip
          const anchor =
            taskSlot.querySelector('.bf-kanban-ny-actions') ??
            taskSlot.querySelector('.bf-kanban-row-meta')
          if (anchor) taskSlot.insertBefore(dot, anchor)
          else taskSlot.appendChild(dot)
        }
      } else if (existingDot) {
        existingDot.remove()
      }

      const existingPanel = row.querySelector<HTMLElement>(`[data-ny-reply-panel="${itemNum}"]`)
      const existingReceipt = row.querySelector<HTMLElement>(`[data-ny-receipt="${itemNum}"]`)

      if (isOpen) {
        if (existingReceipt && (!existingPanel || !existingPanel.contains(existingReceipt))) {
          existingReceipt.remove()
        }
        const panel = nyStore.getOrCreatePanel('kanban', nyRef, msg, {
          showNativeJumpInFooter: false,
          hideReceiptNativeJump: true
        })
        if (panel.el.parentElement !== row) {
          row.appendChild(panel.el)
        }
      } else {
        if (existingPanel) existingPanel.remove()
        if (isDispatched && entry) {
          if (existingReceipt) existingReceipt.remove()
          row.appendChild(
            createNeedsYouReceiptElement({
              entry,
              msg,
              hideNativeJump: true,
              onFocusNative: () =>
                this.callbacks.onFocusNeedsYou?.(
                  botId,
                  nyRef.itemUid,
                  entry.detail?.chatId ?? nyRef.chatId
                ),
              onToggleRefresh: () => nyStore.toggle('kanban', nyRef)
            })
          )
        } else if (existingReceipt) {
          existingReceipt.remove()
        }
      }
    }
  }

  private buildEmptyHolderCell(): HTMLElement {
    const cell = el('div', 'bf-kanban-holder-cell')
    cell.dataset.kanbanHolderCell = '1'
    const dash = el('span', 'bf-kanban-holder-dash', '—')
    dash.setAttribute('aria-hidden', 'true')
    cell.appendChild(dash)
    return cell
  }

  private buildPlannedRow(
    bot: FleetBotNode,
    card: KanbanCard,
    msg: UiMessages
  ): HTMLElement {
    const isAutomation = card.origin === 'automation'
    const row = el(
      'div',
      `bf-kanban-card bf-kanban-card--row bf-kanban-card--planned${isAutomation ? ' bf-kanban-card--automation' : ''}`
    )
    row.dataset.kanbanCard = card.id
    row.dataset.kanbanCardOrigin = card.origin
    row.dataset.kanbanCardSection = 'planned'
    row.dataset.kanbanCardSurface = 'normal'

    const line1 = el('div', 'bf-kanban-card-row1 bf-kanban-card-row1--tracks')
    const taskCell = el('div', 'bf-kanban-task-cell')
    taskCell.appendChild(
      isAutomation
        ? createScheduleSvg('bf-kanban-card-svg is-automation')
        : createPlannedSvg('bf-kanban-card-svg is-planned')
    )
    if (!isAutomation && card.item?.number != null) {
      taskCell.appendChild(el('span', 'bf-kanban-card-num bf-tabular-nums', `#${card.item.number}`))
    }

    const titleEl = el('span', 'bf-kanban-card-title', card.title)
    titleEl.title = card.title
    taskCell.appendChild(titleEl)

    if (isAutomation && card.automation) {
      const rawExpr = card.automation.scheduleLabel ?? ''
      const humanLabel = formatKanbanScheduleLabel(card.automation.kind, rawExpr, msg)
      const isWebhook =
        card.automation.kind.trim().toLowerCase() === 'webhook' ||
        rawExpr.trim().toLowerCase().startsWith('webhook:') ||
        rawExpr.trim().toLowerCase() === 'webhook'
      const schedWrap = el('span', 'bf-kanban-schedule-meta')
      schedWrap.appendChild(
        isWebhook
          ? createWebhookBoltSvg('bf-kanban-schedule-glyph')
          : createRepeatCycleSvg('bf-kanban-schedule-glyph')
      )
      const schedBadge = el('span', 'bf-kanban-schedule-label bf-tabular-nums', humanLabel)
      schedBadge.dataset.kanbanScheduleLabel = '1'
      schedBadge.title = rawExpr
      schedWrap.appendChild(schedBadge)
      taskCell.appendChild(schedWrap)
    }

    const initiatorCell = this.buildInitiatorCell(bot, { isWorking: false, isDimmed: false })
    const holderCell = this.buildEmptyHolderCell()
    line1.append(taskCell, initiatorCell, holderCell)
    row.appendChild(line1)

    this.wireRowActivation(row, () => {
      this.callbacks.onOpenBotDetail(
        bot,
        this.resolveOriginElement(bot.id, row),
        { initialTab: 'tasks' }
      )
    })

    return row
  }

  private buildRecentCompletionRow(
    bot: FleetBotNode,
    comp: FleetRecentCompletion,
    msg: UiMessages
  ): HTMLElement {
    const isUnread = comp.readAt === null
    const row = el(
      'div',
      `bf-kanban-card bf-kanban-card--row bf-kanban-card--done${isUnread ? ' is-unread' : ' is-read'}`
    )
    row.dataset.kanbanCard = `completion:${comp.id}`
    row.dataset.kanbanCardOrigin = 'completion'
    row.dataset.kanbanCardSection = 'done'
    row.dataset.kanbanCardSurface = 'normal'
    if (isUnread) {
      row.dataset.kanbanCardUnread = '1'
    }

    const line1 = el('div', 'bf-kanban-card-row1 bf-kanban-card-row1--tracks')
    const taskCell = el('div', 'bf-kanban-task-cell')
    taskCell.appendChild(
      comp.outcome === 'failed'
        ? createAlertTriangleSvg('bf-kanban-card-svg is-error')
        : createCheckSvg('bf-kanban-card-svg is-done', false)
    )
    if (isUnread) {
      const dot = el('span', 'bf-kanban-unread-dot')
      dot.dataset.kanbanUnreadDot = '1'
      dot.setAttribute('aria-hidden', 'true')
      taskCell.appendChild(dot)
    }

    const summary = comp.summary || msg.receiptFallbackSummary
    const titleEl = el('span', 'bf-kanban-card-title', summary)
    titleEl.title = summary
    taskCell.appendChild(titleEl)

    if (comp.prLink && isSafeExternalUrl(comp.prLink.url)) {
      const prCode = el('span', 'bf-kanban-pr-inline bf-tabular-nums', comp.prLink.label)
      prCode.title = comp.prLink.url
      taskCell.appendChild(prCode)
    }
    if (comp.completedAt > 0) {
      taskCell.appendChild(
        el(
          'span',
          'bf-kanban-meta-time bf-tabular-nums',
          formatRelativeTime(comp.completedAt, Date.now(), msg)
        )
      )
    }

    const initiatorCell = this.buildInitiatorCell(bot, { isWorking: false, isDimmed: false })
    const holderCell = this.buildEmptyHolderCell()
    line1.append(taskCell, initiatorCell, holderCell)
    row.appendChild(line1)

    this.wireRowActivation(row, () => {
      if (this.callbacks.onFocusCompletion) {
        this.callbacks.onFocusCompletion(comp.id)
      } else {
        this.callbacks.onOpenBotDetail(
          bot,
          this.resolveOriginElement(bot.id, row),
          { initialTab: 'tasks' }
        )
      }
    })

    return row
  }

  private buildHistoricalDoneRow(
    bot: FleetBotNode,
    card: KanbanCard
  ): HTMLElement {
    const row = el('div', 'bf-kanban-card bf-kanban-card--row bf-kanban-card--done is-history')
    row.dataset.kanbanCard = card.id
    row.dataset.kanbanCardOrigin = 'done_item'
    row.dataset.kanbanCardSection = 'done'
    row.dataset.kanbanCardSurface = 'normal'

    const line1 = el('div', 'bf-kanban-card-row1 bf-kanban-card-row1--tracks')
    const taskCell = el('div', 'bf-kanban-task-cell')
    taskCell.appendChild(createCheckSvg('bf-kanban-card-svg is-done-muted', false))
    if (card.doneItem?.number != null) {
      taskCell.appendChild(
        el('span', 'bf-kanban-card-num bf-tabular-nums', `#${card.doneItem.number}`)
      )
    }

    const titleEl = el('span', 'bf-kanban-card-title', card.title)
    titleEl.title = card.title
    taskCell.appendChild(titleEl)

    const prLink = card.doneItem?.prLink ?? null
    if (prLink && isSafeExternalUrl(prLink.url)) {
      const prCode = el('span', 'bf-kanban-pr-inline bf-tabular-nums', prLink.label)
      prCode.title = prLink.url
      taskCell.appendChild(prCode)
    }

    const initiatorCell = this.buildInitiatorCell(bot, { isWorking: false, isDimmed: false })
    const holderCell = this.buildEmptyHolderCell()
    line1.append(taskCell, initiatorCell, holderCell)
    row.appendChild(line1)

    this.wireRowActivation(row, () => {
      if (prLink && isSafeExternalUrl(prLink.url) && this.callbacks.onOpenExternalPr) {
        this.callbacks.onOpenExternalPr(prLink.url)
        return
      }
      this.callbacks.onOpenBotDetail(
        bot,
        this.resolveOriginElement(bot.id, row),
        { initialTab: 'tasks' }
      )
    })

    return row
  }
}
