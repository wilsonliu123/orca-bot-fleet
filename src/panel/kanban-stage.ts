import {
  type BotKanbanColumns,
  type KanbanActiveTier,
  type KanbanCard,
  buildBotKanbanColumns
} from '../kanban-model.ts'
import {
  type FleetBotDoneHistoryResponse,
  type FleetBotNode,
  type FleetGroup,
  type FleetKanbanBotData,
  type FleetKanbanDataResponse,
  type FleetKanbanDoneItem,
  type FleetRecentCompletion,
  getBotStatePriority,
  isSafeExternalUrl
} from '../protocol.ts'
import { formatRelativeTime } from './card-detail.ts'
import type { LocaleCode, UiMessages } from './i18n.ts'
import {
  createAlertTriangleSvg,
  createBellSvg,
  createCheckSvg,
  createGearSvg,
  createHistoryUndoSvg,
  createHourglassSvg,
  createPlannedSvg,
  createPlusSvg,
  createReplyAssistSvg,
  createScheduleSvg,
  createStandbyIconSvg,
  createWindowsStackSvg
} from './svg-icons.ts'

export const KANBAN_WIDE_BREAKPOINT_PX = 640
export const KANBAN_MEDIUM_BREAKPOINT_PX = 520
export const KANBAN_DONE_HISTORY_LIMIT = 5

const KANBAN_FETCH_DEBOUNCE_MS = 160

export type KanbanLayoutMode = 'wide' | 'medium' | 'narrow'

export function resolveKanbanLayoutMode(width: number): KanbanLayoutMode {
  if (width >= KANBAN_WIDE_BREAKPOINT_PX) return 'wide'
  if (width >= KANBAN_MEDIUM_BREAKPOINT_PX) return 'medium'
  return 'narrow'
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
  onFocusCompletion?: (completionId: string) => void
  onOpenExternalPr?: (url: string, completionId?: string) => void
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

interface ResolvedBotLane {
  bot: FleetBotNode
  botData: FleetKanbanBotData | null
  columns: BotKanbanColumns
  recentCompletions: FleetRecentCompletion[]
  plannedCount: number
  activeCount: number
  doneCount: number
  urgencyRank: number
  inputIdx: number
}

interface LaneDomEntry {
  laneEl: HTMLElement
  headerEl: HTMLElement
  colsWrap: HTMLElement
  plannedCol: HTMLElement
  activeCol: HTMLElement
  doneCol: HTMLElement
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

function resolveLaneUrgencyRank(bot: FleetBotNode, columns: BotKanbanColumns): number {
  const hasNeedsYou =
    bot.state === 'running_needs_you' ||
    bot.state === 'needs_you' ||
    bot.needsYouCount > 0 ||
    columns.active.some((c) => c.tier === 'needs_you')
  if (hasNeedsYou) return 0

  const hasError =
    bot.state === 'error' || columns.active.some((c) => c.tier === 'error')
  if (hasError) return 1

  return 2 + getBotStatePriority(bot.state)
}

function createBotStatusGlyph(bot: FleetBotNode, urgencyRank: number): SVGSVGElement {
  if (urgencyRank === 0) return createBellSvg('bf-kanban-status-svg is-needs-you', false)
  if (urgencyRank === 1) return createAlertTriangleSvg('bf-kanban-status-svg is-error')
  if (bot.state === 'running') return createGearSvg('bf-kanban-status-svg is-running')
  if (bot.state === 'waiting') return createHourglassSvg('bf-kanban-status-svg is-waiting', false)
  if (bot.state === 'just_finished') return createCheckSvg('bf-kanban-status-svg is-done', false)
  return createPlannedSvg('bf-kanban-status-svg is-planned')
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

function computeInputFingerprint(input: KanbanStageUpdateInput): string {
  if (typeof input.seq === 'number') return `seq:${input.seq}`
  const botPart = input.bots
    .map(
      (b) =>
        `${b.id}:${b.state}:${b.needsYouCount}:${b.inProgressCount}:${b.waitingCount}:${b.plannedCount}:${b.lastActivityAt}:${b.workers.length}`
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

  private stageEl: HTMLElement | null = null
  private emptyBannerHost: HTMLElement | null = null
  private lanesHost: HTMLElement | null = null
  private standbyHost: HTMLElement | null = null

  private hidden = false
  private disposed = false
  private visibilityGen = 0

  private lastInput: KanbanStageUpdateInput | null = null
  private lastRequestedFingerprint: string | null = null
  private lastAppliedKanbanSeq = -1
  private kanbanData: FleetKanbanDataResponse | null = null

  private debounceTimer: ReturnType<typeof setTimeout> | null = null
  private activeFetchGen: number | null = null
  private fetchDirty = false

  private readonly botHistoryMap = new Map<string, BotDoneHistoryState>()
  private readonly laneDomMap = new Map<string, LaneDomEntry>()

  constructor(host: HTMLElement, callbacks: KanbanStageCallbacks) {
    this.host = host
    this.callbacks = callbacks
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

  private ensureStageScaffold(msg: UiMessages): HTMLElement {
    if (this.stageEl && this.stageEl.parentElement === this.host) {
      this.stageEl.setAttribute('aria-label', msg.kanbanStageAriaLabel)
      return this.stageEl
    }

    if (!this.stageEl) {
      const stage = el('section', 'bf-kanban-stage')
      stage.setAttribute('role', 'region')
      stage.dataset.kanbanStage = '1'
      stage.setAttribute('aria-label', msg.kanbanStageAriaLabel)

      const emptyBannerHost = el('div', 'bf-kanban-empty-slot')
      const lanesHost = el('div', 'bf-kanban-lanes')
      const standbyHost = el('div', 'bf-kanban-standby-slot')

      stage.append(emptyBannerHost, lanesHost, standbyHost)

      this.stageEl = stage
      this.emptyBannerHost = emptyBannerHost
      this.lanesHost = lanesHost
      this.standbyHost = standbyHost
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

  setHidden(hidden: boolean): void {
    if (this.disposed) return
    if (hidden) {
      this.hidden = true
      this.visibilityGen += 1
      this.clearDebounceTimer()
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
    this.clearDebounceTimer()
    this.activeFetchGen = null
    this.fetchDirty = false
    for (const state of this.botHistoryMap.values()) {
      state.reqGen += 1
      state.loading = false
    }
    this.botHistoryMap.clear()
    this.laneDomMap.clear()
    this.stageEl?.remove()
    this.stageEl = null
    this.emptyBannerHost = null
    this.lanesHost = null
    this.standbyHost = null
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
    const activeLanes: ResolvedBotLane[] = []
    const standbyBots: FleetBotNode[] = []

    bots.forEach((bot, inputIdx) => {
      const botData = this.kanbanData?.bots?.[bot.id] ?? null
      const histState = this.botHistoryMap.get(bot.id)
      const columns = buildBotKanbanColumns({
        bot,
        botData,
        automations,
        doneItems: histState?.items ?? []
      })
      const botCompletions = completionsByBot.get(bot.id) ?? []

      const plannedCount = columns.planned.length
      const activeCount = columns.active.length
      const doneCount = botCompletions.length + columns.done.length

      const isActiveLane =
        plannedCount > 0 || activeCount > 0 || doneCount > 0 || bot.state !== 'idle'

      if (isActiveLane) {
        activeLanes.push({
          bot,
          botData,
          columns,
          recentCompletions: botCompletions,
          plannedCount,
          activeCount,
          doneCount,
          urgencyRank: resolveLaneUrgencyRank(bot, columns),
          inputIdx
        })
      } else {
        standbyBots.push(bot)
      }
    })

    activeLanes.sort((a, b) => a.urgencyRank - b.urgencyRank || a.inputIdx - b.inputIdx)

    // Render empty banner when all bots are standby
    if (this.emptyBannerHost) {
      if (activeLanes.length === 0) {
        const banner = el('div', 'bf-kanban-empty-banner')
        banner.dataset.kanbanEmptyBanner = '1'
        banner.setAttribute('role', 'status')
        banner.appendChild(createStandbyIconSvg('bf-kanban-empty-svg'))
        banner.appendChild(el('span', 'bf-kanban-empty-title', msg.kanbanAllStandbyTitle))
        this.emptyBannerHost.replaceChildren(banner)
        this.emptyBannerHost.hidden = false
      } else {
        this.emptyBannerHost.replaceChildren()
        this.emptyBannerHost.hidden = true
      }
    }

    // Render active swimlanes in-place (preserving lane & column element references across updates)
    if (this.lanesHost) {
      const activeIds = new Set<string>()
      const orderedLaneEls: HTMLElement[] = []
      for (const laneData of activeLanes) {
        activeIds.add(laneData.bot.id)
        orderedLaneEls.push(this.reconcileLaneElement(laneData, layoutMode, msg))
      }
      for (const existingId of [...this.laneDomMap.keys()]) {
        if (!activeIds.has(existingId)) {
          this.laneDomMap.delete(existingId)
        }
      }
      const sameOrder =
        this.lanesHost.children.length === orderedLaneEls.length &&
        orderedLaneEls.every((node, i) => this.lanesHost!.children[i] === node)
      if (!sameOrder) {
        this.lanesHost.replaceChildren(...orderedLaneEls)
      }
      this.lanesHost.hidden = activeLanes.length === 0
    }

    // Render standby roster
    if (this.standbyHost) {
      if (standbyBots.length > 0) {
        this.standbyHost.replaceChildren(this.buildStandbyRoster(standbyBots, msg))
        this.standbyHost.hidden = false
      } else {
        this.standbyHost.replaceChildren()
        this.standbyHost.hidden = true
      }
    }
  }

  private getOrCreateLaneDom(botId: string): LaneDomEntry {
    let entry = this.laneDomMap.get(botId)
    if (!entry) {
      const laneEl = el('article', 'bf-kanban-lane')
      laneEl.dataset.kanbanLane = botId
      laneEl.dataset.stageBotId = botId
      laneEl.tabIndex = -1

      const headerEl = el('header', 'bf-kanban-lane-header')
      const colsWrap = el('div', 'bf-kanban-columns')

      const plannedCol = el('section', 'bf-kanban-col bf-kanban-col--planned')
      plannedCol.dataset.kanbanCol = 'planned'

      const activeCol = el('section', 'bf-kanban-col bf-kanban-col--active')
      activeCol.dataset.kanbanCol = 'active'

      const doneCol = el('section', 'bf-kanban-col bf-kanban-col--done')
      doneCol.dataset.kanbanCol = 'done'

      laneEl.append(headerEl, colsWrap)
      entry = { laneEl, headerEl, colsWrap, plannedCol, activeCol, doneCol }
      this.laneDomMap.set(botId, entry)
    }
    return entry
  }

  private reconcileLaneElement(
    lane: ResolvedBotLane,
    layoutMode: KanbanLayoutMode,
    msg: UiMessages
  ): HTMLElement {
    const { bot, botData, columns, recentCompletions, plannedCount, activeCount, doneCount } = lane
    const entry = this.getOrCreateLaneDom(bot.id)
    const { laneEl, headerEl, colsWrap, plannedCol, activeCol, doneCol } = entry

    laneEl.classList.toggle('is-urgent-needs-you', lane.urgencyRank === 0)
    laneEl.classList.toggle('is-urgent-error', lane.urgencyRank === 1)

    // Header
    const identity = el('div', 'bf-kanban-lane-identity')
    const avSlot = el('span', 'bf-kanban-lane-av')
    avSlot.dataset.avatarBot = bot.id
    this.callbacks.populateAvatarSlot(avSlot, bot)
    identity.appendChild(avSlot)

    const statusBadge = el('span', 'bf-kanban-lane-status')
    statusBadge.setAttribute('aria-hidden', 'true')
    statusBadge.appendChild(createBotStatusGlyph(bot, lane.urgencyRank))
    identity.appendChild(statusBadge)

    const nameBtn = el('button', 'bf-kanban-lane-name-btn', bot.name)
    nameBtn.type = 'button'
    nameBtn.title = bot.name
    nameBtn.addEventListener('click', () => {
      this.callbacks.onOpenBotDetail(bot, laneEl, { initialTab: 'tasks' })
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

    // Right side: micro-counts (○·●·✓) + [+] + [❐ N]
    const controls = el('div', 'bf-kanban-lane-controls')

    const microCounts = el('span', 'bf-kanban-micro-counts bf-tabular-nums')
    microCounts.dataset.kanbanMicroCounts = bot.id
    microCounts.setAttribute(
      'aria-label',
      msg.kanbanMicroCountsAriaLabel(plannedCount, activeCount, doneCount)
    )

    const mcPlanned = el('span', 'bf-kanban-mc-item is-planned')
    const symP = el('span', 'bf-kanban-mc-sym', '○')
    symP.setAttribute('aria-hidden', 'true')
    const valP = el('span', 'bf-kanban-mc-val', String(plannedCount))
    valP.dataset.kanbanCountPlanned = '1'
    mcPlanned.append(symP, valP)

    const sep1 = el('span', 'bf-kanban-mc-sep', '·')
    sep1.setAttribute('aria-hidden', 'true')

    const mcActive = el('span', 'bf-kanban-mc-item is-active')
    const symA = el('span', 'bf-kanban-mc-sym', '●')
    symA.setAttribute('aria-hidden', 'true')
    const valA = el('span', 'bf-kanban-mc-val', String(activeCount))
    valA.dataset.kanbanCountActive = '1'
    mcActive.append(symA, valA)

    const sep2 = el('span', 'bf-kanban-mc-sep', '·')
    sep2.setAttribute('aria-hidden', 'true')

    const mcDone = el('span', 'bf-kanban-mc-item is-done')
    const symD = el('span', 'bf-kanban-mc-sym', '✓')
    symD.setAttribute('aria-hidden', 'true')
    const valD = el('span', 'bf-kanban-mc-val', String(doneCount))
    valD.dataset.kanbanCountDone = '1'
    mcDone.append(symD, valD)

    microCounts.append(mcPlanned, sep1, mcActive, sep2, mcDone)
    controls.appendChild(microCounts)

    // Narrow-only compact history button when done column is empty (hidden via CSS in wide/medium)
    const histState = this.botHistoryMap.get(bot.id)
    const histExhausted = Boolean(
      histState && histState.hasLoadedOnce && histState.nextCursor === null
    )
    if (doneCount === 0 && !histExhausted) {
      const narrowHistBtn = el('button', 'bf-kanban-action-btn bf-kanban-narrow-history-btn')
      narrowHistBtn.type = 'button'
      narrowHistBtn.dataset.kanbanNarrowHistoryBtn = bot.id
      narrowHistBtn.disabled = Boolean(histState?.loading)
      narrowHistBtn.title = msg.kanbanHistoryBtn
      narrowHistBtn.setAttribute('aria-label', msg.kanbanHistoryBtn)
      narrowHistBtn.appendChild(createHistoryUndoSvg('bf-kanban-action-svg'))
      narrowHistBtn.addEventListener('click', (e) => {
        e.stopPropagation()
        void this.loadBotDoneHistory(bot.id)
      })
      controls.appendChild(narrowHistBtn)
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

    // [❐ N] chats drawer button: reads getOpenChatsCount cache, never triggers botChats storm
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
      chatsBtn.appendChild(el('span', 'bf-kanban-chats-count bf-tabular-nums', String(openChatsCount)))
    }
    chatsBtn.addEventListener('click', (e) => {
      e.stopPropagation()
      this.callbacks.onOpenBotDetail(bot, laneEl, { initialTab: 'chats' })
    })
    controls.appendChild(chatsBtn)

    headerEl.replaceChildren(identity, controls)

    // Columns grid
    const emptyMask = `p${plannedCount === 0 ? 1 : 0}-a${activeCount === 0 ? 1 : 0}-d${doneCount === 0 ? 1 : 0}`
    colsWrap.dataset.kanbanEmptyMask = emptyMask

    this.populatePlannedColumn(plannedCol, bot, laneEl, columns.planned, botData, msg)
    this.populateActiveColumn(activeCol, bot, laneEl, columns.active, botData, msg)
    this.populateDoneColumn(doneCol, bot, laneEl, recentCompletions, columns.done, msg)

    const orderedCols: HTMLElement[] =
      layoutMode === 'narrow'
        ? [activeCol, plannedCol, doneCol]
        : [plannedCol, activeCol, doneCol]
    const sameColOrder =
      colsWrap.children.length === orderedCols.length &&
      orderedCols.every((node, i) => colsWrap.children[i] === node)
    if (!sameColOrder) {
      colsWrap.replaceChildren(...orderedCols)
    }

    return laneEl
  }

  private buildColumnHeader(
    symbol: string,
    title: string,
    count: number
  ): HTMLElement {
    const head = el('div', 'bf-kanban-col-header')
    const sym = el('span', 'bf-kanban-col-sym', symbol)
    sym.setAttribute('aria-hidden', 'true')
    const label = el('span', 'bf-kanban-col-title', title)
    const countEl = el('span', 'bf-kanban-col-count bf-tabular-nums', String(count))
    head.append(sym, label, countEl)
    return head
  }

  private populatePlannedColumn(
    col: HTMLElement,
    bot: FleetBotNode,
    laneEl: HTMLElement,
    cards: readonly KanbanCard[],
    botData: FleetKanbanBotData | null,
    msg: UiMessages
  ): void {
    const isEmpty = cards.length === 0
    col.classList.toggle('is-empty', isEmpty)
    col.dataset.kanbanColEmpty = isEmpty ? '1' : '0'

    const children: HTMLElement[] = [this.buildColumnHeader('○', msg.kanbanColPlanned, cards.length)]
    if (!isEmpty) {
      const list = el('div', 'bf-kanban-card-list')
      for (const card of cards) {
        list.appendChild(this.buildPlannedCard(bot, laneEl, card))
      }
      const truncated = botData?.truncatedCounts?.planned ?? 0
      if (truncated > 0) {
        list.appendChild(el('div', 'bf-kanban-truncated', msg.kanbanTruncatedMore(truncated)))
      }
      children.push(list)
    }
    col.replaceChildren(...children)
  }

  private buildPlannedCard(
    bot: FleetBotNode,
    laneEl: HTMLElement,
    card: KanbanCard
  ): HTMLElement {
    const isAutomation = card.origin === 'automation'
    const btn = el(
      'button',
      `bf-kanban-card bf-kanban-card--planned${isAutomation ? ' bf-kanban-card--automation' : ''}`
    )
    btn.type = 'button'
    btn.dataset.kanbanCard = card.id
    btn.dataset.kanbanCardOrigin = card.origin

    const row1 = el('div', 'bf-kanban-card-row1')
    row1.appendChild(
      isAutomation
        ? createScheduleSvg('bf-kanban-card-svg is-automation')
        : createPlannedSvg('bf-kanban-card-svg is-planned')
    )
    if (!isAutomation && card.item?.number != null) {
      row1.appendChild(el('span', 'bf-kanban-card-num bf-tabular-nums', `#${card.item.number}`))
    }
    const titleEl = el('span', 'bf-kanban-card-title', card.title)
    titleEl.title = card.title
    row1.appendChild(titleEl)
    btn.appendChild(row1)

    if (isAutomation && card.automation?.scheduleLabel) {
      const sched = el('div', 'bf-kanban-schedule-label', card.automation.scheduleLabel)
      sched.dataset.kanbanScheduleLabel = '1'
      sched.title = card.automation.scheduleLabel
      btn.appendChild(sched)
    }

    btn.addEventListener('click', () => {
      this.callbacks.onOpenBotDetail(bot, laneEl, { initialTab: 'tasks' })
    })

    return btn
  }

  private populateActiveColumn(
    col: HTMLElement,
    bot: FleetBotNode,
    laneEl: HTMLElement,
    cards: readonly KanbanCard[],
    botData: FleetKanbanBotData | null,
    msg: UiMessages
  ): void {
    const isEmpty = cards.length === 0
    col.classList.toggle('is-empty', isEmpty)
    col.dataset.kanbanColEmpty = isEmpty ? '1' : '0'

    const children: HTMLElement[] = [this.buildColumnHeader('●', msg.kanbanColActive, cards.length)]
    if (!isEmpty) {
      const list = el('div', 'bf-kanban-card-list')
      for (const card of cards) {
        list.appendChild(this.buildActiveCard(bot, laneEl, card))
      }
      const trunc = botData?.truncatedCounts
      const totalTrunc = (trunc?.needsYou ?? 0) + (trunc?.inProgress ?? 0) + (trunc?.waiting ?? 0)
      if (totalTrunc > 0) {
        list.appendChild(el('div', 'bf-kanban-truncated', msg.kanbanTruncatedMore(totalTrunc)))
      }
      children.push(list)
    }
    col.replaceChildren(...children)
  }

  private buildActiveCard(
    bot: FleetBotNode,
    laneEl: HTMLElement,
    card: KanbanCard
  ): HTMLElement {
    const tier: KanbanActiveTier = card.tier ?? 'running'
    const btn = el('button', `bf-kanban-card bf-kanban-card--active bf-kanban-card--tier-${tier}`)
    btn.type = 'button'
    btn.dataset.kanbanCard = card.id
    btn.dataset.kanbanCardOrigin = card.origin
    btn.dataset.kanbanCardTier = tier

    const row1 = el('div', 'bf-kanban-card-row1')
    row1.appendChild(createTierGlyph(tier))
    if (card.item?.number != null) {
      row1.appendChild(el('span', 'bf-kanban-card-num bf-tabular-nums', `#${card.item.number}`))
    }
    const displayTitle =
      card.origin === 'synthetic_peer_wait' && card.peerEdge?.topicShort
        ? card.peerEdge.topicShort
        : card.title
    const titleEl = el('span', 'bf-kanban-card-title', displayTitle)
    titleEl.title = card.title
    row1.appendChild(titleEl)
    btn.appendChild(row1)

    // Strictly ONLY needs_you and error cards expand the 2nd-line blocker/failure reason
    if (tier === 'needs_you' || tier === 'error') {
      const reasonText = resolveBlockerReason(card)
      const reasonEl = el('div', 'bf-kanban-card-reason', reasonText)
      reasonEl.dataset.kanbanCardReason = '1'
      reasonEl.title = reasonText
      btn.appendChild(reasonEl)
    }

    // Optional compact 1-line meta row (workers / peer wait / PR link), keeping total <= 3 lines
    const metaTags: HTMLElement[] = []
    if (card.attachedWorkers.length > 0) {
      const firstWorker = card.attachedWorkers[0]
      const workerLabel =
        card.attachedWorkers.length > 1
          ? `${firstWorker.branch || firstWorker.name} +${card.attachedWorkers.length - 1}`
          : firstWorker.branch || firstWorker.name
      metaTags.push(el('span', 'bf-kanban-meta-pill is-worker', workerLabel))
    } else if (card.origin === 'synthetic_worker' && card.worker?.branch) {
      metaTags.push(el('span', 'bf-kanban-meta-pill is-worker', card.worker.branch))
    }
    if (card.attachedPeerEdges.length > 0) {
      const peer = card.attachedPeerEdges[0]
      metaTags.push(el('span', 'bf-kanban-meta-pill is-peer', `\u2192 ${peer.peerBotName}`))
    } else if (card.origin === 'synthetic_peer_wait' && card.peerEdge) {
      metaTags.push(
        el('span', 'bf-kanban-meta-pill is-peer', `\u2192 ${card.peerEdge.peerBotName}`)
      )
    }
    const prLink = card.item?.prLink ?? card.worker?.prLink ?? null
    if (prLink && isSafeExternalUrl(prLink.url)) {
      const prBadge = el('span', 'bf-kanban-meta-pill is-pr', prLink.label)
      prBadge.title = prLink.url
      metaTags.push(prBadge)
    }
    if (metaTags.length > 0) {
      const metaRow = el('div', 'bf-kanban-card-meta')
      for (const tag of metaTags.slice(0, 2)) {
        metaRow.appendChild(tag)
      }
      btn.appendChild(metaRow)
    }

    btn.addEventListener('click', () => {
      if (tier === 'needs_you' && card.item && this.callbacks.onFocusNeedsYou) {
        this.callbacks.onFocusNeedsYou(bot.id, card.item.uid, card.item.chatId)
        return
      }
      if (card.origin === 'synthetic_worker' && card.worker && this.callbacks.onFocusWorker) {
        this.callbacks.onFocusWorker(bot.id, card.worker.id)
        return
      }
      if (card.attachedWorkers.length > 0 && this.callbacks.onFocusWorker) {
        this.callbacks.onFocusWorker(bot.id, card.attachedWorkers[0].id)
        return
      }
      this.callbacks.onOpenBotDetail(bot, laneEl, { initialTab: 'tasks' })
    })

    return btn
  }

  private populateDoneColumn(
    col: HTMLElement,
    bot: FleetBotNode,
    laneEl: HTMLElement,
    recentCompletions: readonly FleetRecentCompletion[],
    doneCards: readonly KanbanCard[],
    msg: UiMessages
  ): void {
    const totalCount = recentCompletions.length + doneCards.length
    const isEmpty = totalCount === 0
    col.classList.toggle('is-empty', isEmpty)
    col.dataset.kanbanColEmpty = isEmpty ? '1' : '0'

    const children: HTMLElement[] = [this.buildColumnHeader('✓', msg.kanbanColDone, totalCount)]

    if (!isEmpty) {
      const list = el('div', 'bf-kanban-card-list')
      for (const comp of recentCompletions) {
        list.appendChild(this.buildRecentCompletionCard(bot, laneEl, comp, msg))
      }
      for (const card of doneCards) {
        list.appendChild(this.buildHistoricalDoneCard(bot, laneEl, card))
      }
      children.push(list)
    }

    // Bottom [▾ History] button: lazy-loads per-bot done history on click (0 auto-prefetch)
    const histState = this.botHistoryMap.get(bot.id)
    const exhausted = Boolean(histState && histState.hasLoadedOnce && histState.nextCursor === null)
    if (!exhausted) {
      const histBtn = el('button', 'bf-kanban-history-btn')
      histBtn.type = 'button'
      histBtn.dataset.kanbanHistoryBtn = bot.id
      if (histState?.loading) {
        histBtn.disabled = true
        histBtn.textContent = msg.kanbanHistoryLoading
      } else {
        histBtn.appendChild(createHistoryUndoSvg('bf-kanban-history-icon'))
        const chev = el('span', 'bf-kanban-history-chev', '▾')
        chev.setAttribute('aria-hidden', 'true')
        const text = el('span', 'bf-kanban-history-label', msg.kanbanHistoryBtn)
        histBtn.append(chev, text)
      }
      histBtn.title = msg.kanbanHistoryBtn
      histBtn.setAttribute('aria-label', msg.kanbanHistoryBtn)
      histBtn.addEventListener('click', (e) => {
        e.stopPropagation()
        void this.loadBotDoneHistory(bot.id)
      })
      children.push(histBtn)
    }

    col.replaceChildren(...children)
  }

  private buildRecentCompletionCard(
    bot: FleetBotNode,
    laneEl: HTMLElement,
    comp: FleetRecentCompletion,
    msg: UiMessages
  ): HTMLElement {
    const isUnread = comp.readAt === null
    const btn = el(
      'button',
      `bf-kanban-card bf-kanban-card--done${isUnread ? ' is-unread' : ' is-read'}`
    )
    btn.type = 'button'
    btn.dataset.kanbanCard = `completion:${comp.id}`
    btn.dataset.kanbanCardOrigin = 'completion'
    if (isUnread) {
      btn.dataset.kanbanCardUnread = '1'
    }

    const row1 = el('div', 'bf-kanban-card-row1')
    row1.appendChild(
      comp.outcome === 'failed'
        ? createAlertTriangleSvg('bf-kanban-card-svg is-error')
        : createCheckSvg('bf-kanban-card-svg is-done', false)
    )
    if (isUnread) {
      const dot = el('span', 'bf-kanban-unread-dot')
      dot.dataset.kanbanUnreadDot = '1'
      dot.setAttribute('aria-hidden', 'true')
      row1.appendChild(dot)
    }
    const titleEl = el('span', 'bf-kanban-card-title', comp.summary || msg.receiptFallbackSummary)
    titleEl.title = comp.summary || msg.receiptFallbackSummary
    row1.appendChild(titleEl)
    btn.appendChild(row1)

    const metaRow = el('div', 'bf-kanban-card-meta')
    if (comp.prLink && isSafeExternalUrl(comp.prLink.url)) {
      metaRow.appendChild(el('span', 'bf-kanban-meta-pill is-pr', comp.prLink.label))
    }
    if (comp.completedAt > 0) {
      metaRow.appendChild(
        el(
          'span',
          'bf-kanban-meta-time bf-tabular-nums',
          formatRelativeTime(comp.completedAt, Date.now(), msg)
        )
      )
    }
    if (metaRow.children.length > 0) {
      btn.appendChild(metaRow)
    }

    btn.addEventListener('click', () => {
      if (this.callbacks.onFocusCompletion) {
        this.callbacks.onFocusCompletion(comp.id)
      } else {
        this.callbacks.onOpenBotDetail(bot, laneEl, { initialTab: 'tasks' })
      }
    })

    return btn
  }

  private buildHistoricalDoneCard(
    bot: FleetBotNode,
    laneEl: HTMLElement,
    card: KanbanCard
  ): HTMLElement {
    const btn = el('button', 'bf-kanban-card bf-kanban-card--done is-history')
    btn.type = 'button'
    btn.dataset.kanbanCard = card.id
    btn.dataset.kanbanCardOrigin = 'done_item'

    const row1 = el('div', 'bf-kanban-card-row1')
    row1.appendChild(createCheckSvg('bf-kanban-card-svg is-done-muted', false))
    if (card.doneItem?.number != null) {
      row1.appendChild(
        el('span', 'bf-kanban-card-num bf-tabular-nums', `#${card.doneItem.number}`)
      )
    }
    const titleEl = el('span', 'bf-kanban-card-title', card.title)
    titleEl.title = card.title
    row1.appendChild(titleEl)
    btn.appendChild(row1)

    const prLink = card.doneItem?.prLink ?? null
    if (prLink && isSafeExternalUrl(prLink.url)) {
      const metaRow = el('div', 'bf-kanban-card-meta')
      metaRow.appendChild(el('span', 'bf-kanban-meta-pill is-pr', prLink.label))
      btn.appendChild(metaRow)
    }

    btn.addEventListener('click', () => {
      if (prLink && isSafeExternalUrl(prLink.url) && this.callbacks.onOpenExternalPr) {
        this.callbacks.onOpenExternalPr(prLink.url)
        return
      }
      this.callbacks.onOpenBotDetail(bot, laneEl, { initialTab: 'tasks' })
    })

    return btn
  }

  private buildStandbyRoster(bots: readonly FleetBotNode[], msg: UiMessages): HTMLElement {
    const roster = el('section', 'bf-kanban-standby')
    roster.dataset.kanbanStandby = '1'

    const titleRow = el('div', 'bf-kanban-standby-header')
    titleRow.appendChild(createStandbyIconSvg('bf-kanban-standby-svg'))
    titleRow.appendChild(el('span', 'bf-kanban-standby-title', msg.kanbanStandbyTitle))
    titleRow.appendChild(el('span', 'bf-kanban-standby-count bf-tabular-nums', String(bots.length)))
    roster.appendChild(titleRow)

    const list = el('div', 'bf-kanban-standby-list')
    for (const bot of bots) {
      const chip = el('button', 'bf-kanban-standby-chip')
      chip.type = 'button'
      chip.dataset.kanbanStandbyBot = bot.id
      chip.dataset.stageBotId = bot.id
      chip.title = bot.name

      const av = el('span', 'bf-kanban-standby-av')
      av.dataset.avatarBot = bot.id
      this.callbacks.populateAvatarSlot(av, bot)
      chip.appendChild(av)
      chip.appendChild(el('span', 'bf-kanban-standby-name', bot.name))

      chip.addEventListener('click', () => {
        this.callbacks.onOpenBotDetail(bot, chip)
      })
      list.appendChild(chip)
    }

    roster.appendChild(list)
    return roster
  }
}
