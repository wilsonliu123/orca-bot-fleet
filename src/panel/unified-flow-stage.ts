import {
  type BotState,
  DEFAULT_FLOW_SPLIT_RATIO,
  type FleetBotChatsResponse,
  type FleetBotNode,
  type FleetKanbanDataResponse,
  type FleetNeedsYouItem,
  type FleetPeerEdge,
  type FleetRecentCompletion,
  type FleetStateHistoryResponse,
  type FleetStateTransitionEvent,
  type FleetWorkerNode,
  JUST_FINISHED_TTL_MS,
  MAX_FLOW_SPLIT_RATIO,
  MIN_FLOW_SPLIT_RATIO,
  clampFlowSplitRatio
} from '../protocol.ts'
import { type KanbanCard, buildBotKanbanColumns } from '../kanban-model.ts'
import { formatBranchLabel, formatRelativeTime } from './card-detail.ts'
import type { LocaleCode, UiMessages } from './i18n.ts'
import type { NeedsYouReplyItemRef, NeedsYouReplyStore } from './needs-you-reply.ts'
import {
  type EntityBadgeKind,
  createEntityBadgeSvg,
  createFlowStatusGeoSvg,
  svgEl
} from './svg-icons.ts'

export type FlowStationKey =
  | 'planned'
  | 'running'
  | 'done'
  | 'idle'
  | 'needs_you'
  | 'waiting'
  | 'error'

type FlowTone = 'plan' | 'work' | 'done' | 'idle' | 'ny' | 'wait' | 'err'

interface StationMeta {
  key: FlowStationKey
  glyph: string
  tone: FlowTone
}

const STATION_META: Readonly<Record<FlowStationKey, StationMeta>> = {
  planned: { key: 'planned', glyph: '○', tone: 'plan' },
  running: { key: 'running', glyph: '◉', tone: 'work' },
  done: { key: 'done', glyph: '✓', tone: 'done' },
  idle: { key: 'idle', glyph: '☾', tone: 'idle' },
  needs_you: { key: 'needs_you', glyph: '◆?', tone: 'ny' },
  waiting: { key: 'waiting', glyph: '⏸', tone: 'wait' },
  error: { key: 'error', glyph: '▲!', tone: 'err' }
}

const PULSE_DURATION_MS = 680
const ECHO_DELAY_MS = 520
const ECHO_DURATION_MS = 380
const TWENTY_FOUR_HOURS_MS = 24 * 60 * 60 * 1000
const SPLIT_KEYBOARD_STEP = 0.02

export interface UnifiedFlowScope {
  kind: 'all' | 'station' | 'bot'
  value: string | null
}

export interface UnifiedFlowStageCallbacks {
  populateAvatarSlot: (slot: HTMLElement, bot: FleetBotNode) => void
  fetchStateHistory: () => Promise<FleetStateHistoryResponse>
  fetchKanbanData: (input?: { includeAutomations?: boolean }) => Promise<FleetKanbanDataResponse>
  fetchFlowSplitRatio: () => Promise<{ ok: boolean; ratio: number }>
  persistFlowSplitRatio: (ratio: number) => Promise<{ ok: boolean; ratio: number }>
  fetchBotChats?: (botId: string) => Promise<FleetBotChatsResponse>
  onFocusBot: (bot: FleetBotNode) => void
  onFocusBotChat?: (botId: string, chatId: string) => void
  onFocusWorker: (botId: string, workerId: string) => void
  onFocusNeedsYou: (botId: string, itemUid?: string, chatId?: string | null) => void
  onFocusPeerCollab: (
    helperBotId: string,
    targetChatId?: string | null,
    topicShort?: string | null
  ) => void
  onFocusCompletion: (completionId: string) => void
  onMarkAllCompletionsRead: () => void
  onOpenBotDetail: (
    bot: FleetBotNode,
    originEl: HTMLElement | null,
    options?: { initialTab?: 'tasks' | 'chats' }
  ) => void
  onWhisperStateChanged?: () => void
  nyReplyStore?: NeedsYouReplyStore
  now?: () => number
}

export interface UnifiedFlowStageUpdateInput {
  bots: readonly FleetBotNode[]
  recentCompletions: readonly FleetRecentCompletion[]
  generatedAt: number
  seq: number
  width: number
  height: number
  locale: LocaleCode
  msg: UiMessages
}

type TaskListVisualState =
  | 'running'
  | 'waiting'
  | 'error'
  | 'needs_you'
  | 'armed'
  | 'planned'
  | 'done_unread'
  | 'done_read'
  | 'done_failed'

type TaskListGroupKey = 'error' | 'running' | 'waiting' | 'planned_item' | 'automation'

const TASK_LIST_GROUP_ORDER: readonly TaskListGroupKey[] = [
  'error',
  'running',
  'waiting',
  'planned_item',
  'automation'
]

interface UnifiedTaskRow {
  id: string
  tier: 'needs_you' | 'error' | 'running' | 'waiting' | 'planned'
  originBot: FleetBotNode
  title: string
  subtitle: string | null
  subtitleTitle: string | null
  needsYouItem: FleetNeedsYouItem | null
  card: KanbanCard | null
  peerHolders: FleetPeerEdge[]
  workers: FleetWorkerNode[]
  crossBot: boolean
}

function appendAll(parent: Node, ...children: Node[]): void {
  for (const child of children) parent.appendChild(child)
}

function hasNonEmptySelection(): boolean {
  if (typeof window === 'undefined' || typeof window.getSelection !== 'function') return false
  const sel = window.getSelection()
  return Boolean(sel && sel.toString().length > 0)
}

function countIdleClosableChats(res: FleetBotChatsResponse | null | undefined): number {
  if (!res || !res.ok || !Array.isArray(res.openChats)) return 0
  return res.openChats.filter(
    (c) =>
      !c.closed &&
      !c.home &&
      !(typeof c.homeOf === 'string' && c.homeOf.trim().length > 0) &&
      c.state === 'idle'
  ).length
}

function escapeAttrSelector(val: string): string {
  return val.replace(/\\/g, '\\\\').replace(/"/g, '\\"')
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

function getStationLabel(key: FlowStationKey, msg: UiMessages): string {
  switch (key) {
    case 'planned':
      return msg.stateNodePlanned
    case 'running':
      return msg.stateNodeRunning
    case 'done':
      return msg.kanbanColDone
    case 'idle':
      return msg.stateNodeIdle
    case 'needs_you':
      return msg.stateNodeNeedsYou
    case 'waiting':
      return msg.stateNodeWaiting
    case 'error':
      return msg.stateNodeError
  }
}

function mapBotStateToStation(state: BotState): FlowStationKey {
  switch (state) {
    case 'running_needs_you':
    case 'needs_you':
      return 'needs_you'
    case 'error':
      return 'error'
    case 'running':
      return 'running'
    case 'waiting':
      return 'waiting'
    case 'just_finished':
      return 'done'
    case 'planned':
      return 'planned'
    case 'idle':
      return 'idle'
  }
}

function mapStateNodeToFlowStation(nodeId: string): FlowStationKey {
  if (nodeId === 'just_finished') return 'done'
  if (
    nodeId === 'planned' ||
    nodeId === 'running' ||
    nodeId === 'done' ||
    nodeId === 'idle' ||
    nodeId === 'needs_you' ||
    nodeId === 'waiting' ||
    nodeId === 'error'
  ) {
    return nodeId
  }
  return 'running'
}

function computeJustFinishedRemainingSec(justFinishedAt: number | null, nowMs: number): number {
  if (typeof justFinishedAt !== 'number' || !Number.isFinite(justFinishedAt)) {
    return Math.round(JUST_FINISHED_TTL_MS / 1000)
  }
  const elapsed = Math.max(0, nowMs - justFinishedAt)
  const remainMs = Math.max(1_000, JUST_FINISHED_TTL_MS - elapsed)
  return Math.max(1, Math.min(30, Math.ceil(remainMs / 1000)))
}

function formatClockTime(ts: number): string {
  const d = new Date(ts)
  const hh = String(d.getHours()).padStart(2, '0')
  const mm = String(d.getMinutes()).padStart(2, '0')
  const ss = String(d.getSeconds()).padStart(2, '0')
  return `${hh}:${mm}:${ss}`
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
 * Pure zero-dependency humanizer for webhook events, 5-field cron schedules, and one-time triggers.
 * Raw schedule expressions are preserved separately in element `title` attributes for hover audit.
 */
export function formatAutomationScheduleLabel(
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

  // One-time trigger: e.g. "Once 2026-12-31 18:00Z"
  const onceMatch = /^once\s+(\d{4}-\d{2}-\d{2})\s+(\d{1,2}:\d{2})(?::\d{2})?\s*(Z|UTC)?$/i.exec(raw)
  if (onceMatch) {
    const [, datePart, timePart, tzPart] = onceMatch
    const suffix = tzPart ? ' UTC' : ''
    return msg.kanbanScheduleOnce(`${datePart} ${timePart}${suffix}`)
  }
  if (normKind === 'once') {
    const stripped = raw.replace(/^once\s+/i, '').replace(/Z$/i, ' UTC').trim()
    return stripped ? msg.kanbanScheduleOnce(stripped) : msg.kanbanScheduleFallback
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
  // Hourly at :MM: e.g. 15 * * * *
  if (minute !== null && hourField === '*' && domField === '*' && monField === '*' && dowField === '*') {
    return msg.kanbanScheduleHourly(String(minute).padStart(2, '0'))
  }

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

function formatWorkerSubtitle(worker: FleetWorkerNode | undefined): string | null {
  if (!worker) return null
  const branch = formatBranchLabel(worker.branch)
  if (branch) return `⎇ ${branch}`
  const repo = typeof worker.repo === 'string' ? worker.repo.trim() : ''
  return repo || null
}

function truncateWorkerJumpTitle(raw: string): string {
  const chars = Array.from(raw)
  return chars.length <= 24 ? raw : `${chars.slice(0, 23).join('').trimEnd()}…`
}

function formatWorkerJumpLabel(
  wk: FleetWorkerNode,
  allWorkers: readonly FleetWorkerNode[],
  index: number
): string {
  const baseName = wk.name
  const hasNameCollision =
    allWorkers.length > 1 && allWorkers.some((other) => other !== wk && other.name === baseName)
  if (!hasNameCollision) return baseName
  const taskTitle = typeof wk.taskTitle === 'string' ? wk.taskTitle.trim() : ''
  if (taskTitle && taskTitle !== baseName) {
    const candidate = truncateWorkerJumpTitle(taskTitle)
    const truncatedCollision = allWorkers.some((other) => {
      if (other === wk) return false
      const otherTitle = typeof other.taskTitle === 'string' ? other.taskTitle.trim() : ''
      return otherTitle && truncateWorkerJumpTitle(otherTitle) === candidate
    })
    return truncatedCollision ? `${candidate} #${index + 1}` : candidate
  }
  const suffix = wk.dispatchId?.trim().slice(-4) || String(index + 1)
  return `${baseName} #${suffix}`
}

function resolveTaskRowEntity(row: UnifiedTaskRow): EntityBadgeKind {
  const card = row.card
  if (card?.origin === 'automation') {
    return card.automation?.kind === 'event' ? 'event' : 'schedule'
  }
  if (card?.origin === 'synthetic_worker') {
    return 'worker'
  }
  if (card?.origin === 'item') {
    return row.workers.length > 0 ? 'worker' : 'item'
  }
  return 'chat'
}

function resolveTaskRowVisualState(row: UnifiedTaskRow): TaskListVisualState {
  if (row.tier === 'needs_you') return 'needs_you'
  if (row.tier === 'error') return 'error'
  if (row.tier === 'running') return 'running'
  if (row.tier === 'waiting') return 'waiting'
  return row.card?.origin === 'automation' ? 'armed' : 'planned'
}

function resolveTaskRowGroupKey(row: UnifiedTaskRow): TaskListGroupKey {
  if (row.tier === 'error') return 'error'
  if (row.tier === 'running') return 'running'
  if (row.tier === 'waiting') return 'waiting'
  return row.card?.origin === 'automation' ? 'automation' : 'planned_item'
}

function getEntityLabel(entity: EntityBadgeKind, msg: UiMessages): string {
  switch (entity) {
    case 'worker':
      return msg.flowEntityWorker
    case 'item':
      return msg.flowEntityItem
    case 'chat':
      return msg.flowEntityChat
    case 'event':
      return msg.flowEntityEvent
    case 'schedule':
      return msg.flowEntitySchedule
    case 'home':
      return msg.detailChatsSourceHome
  }
}

function getVisualStateLabel(state: TaskListVisualState, msg: UiMessages): string {
  switch (state) {
    case 'running':
      return msg.stateNodeRunning
    case 'waiting':
      return msg.stateNodeWaiting
    case 'error':
      return msg.stateNodeError
    case 'needs_you':
      return msg.stateNodeNeedsYou
    case 'armed':
      return msg.flowVisualStateArmed
    case 'planned':
      return msg.stateNodePlanned
    case 'done_unread':
      return `${msg.kanbanColDone} · ${msg.receiptNewBadge}`
    case 'done_read':
      return msg.kanbanColDone
    case 'done_failed':
      return msg.flowVisualStateFailed
  }
}

function getGroupHeaderLabel(group: TaskListGroupKey, msg: UiMessages): string {
  switch (group) {
    case 'error':
      return msg.stateNodeError
    case 'running':
      return msg.stateNodeRunning
    case 'waiting':
      return msg.stateNodeWaiting
    case 'planned_item':
      return msg.flowGroupPlannedItems
    case 'automation':
      return msg.flowGroupAutomations
  }
}

function getGroupHeaderTone(group: TaskListGroupKey): FlowTone {
  switch (group) {
    case 'error':
      return 'err'
    case 'running':
      return 'work'
    case 'waiting':
      return 'wait'
    case 'planned_item':
    case 'automation':
      return 'plan'
  }
}

function createEntityBadgeEl(
  entity: EntityBadgeKind,
  visualState: TaskListVisualState,
  msg: UiMessages,
  rawDetail?: string | null
): HTMLElement {
  const badge = el('span', 'bf-entity-badge')
  badge.dataset.entity = entity
  badge.dataset.visualState = visualState
  badge.setAttribute('role', 'img')

  const entityLabel = getEntityLabel(entity, msg)
  const stateLabel = getVisualStateLabel(visualState, msg)
  const baseLabel = `${entityLabel} · ${stateLabel}`
  const trimmedDetail = typeof rawDetail === 'string' ? rawDetail.trim() : ''

  badge.setAttribute('aria-label', baseLabel)
  badge.title = trimmedDetail ? `${baseLabel} · ${trimmedDetail}` : baseLabel
  badge.appendChild(createEntityBadgeSvg(entity, 'bf-entity-svg'))
  return badge
}

export class UnifiedFlowStageController {
  private readonly host: HTMLElement
  private readonly cb: UnifiedFlowStageCallbacks
  private readonly stageEl: HTMLElement
  private readonly flowDeckEl: HTMLElement
  private readonly flowWideEl: HTMLElement
  private readonly flowSvgEl: SVGSVGElement
  private readonly flowRow1El: HTMLElement
  private readonly flowRow2HostEl: HTMLElement
  private readonly flowNarrowEl: HTMLElement
  private readonly splitterEl: HTMLElement
  private readonly dragBadgeEl: HTMLElement
  private readonly detentEl: HTMLElement
  private readonly listPaneEl: HTMLElement

  private lastInput: UnifiedFlowStageUpdateInput | null = null
  private hidden = false
  private disposed = false

  private splitRatio = DEFAULT_FLOW_SPLIT_RATIO
  private ratioHydrated = false
  private lastAllDetoursCalm = true
  private scope: UnifiedFlowScope = { kind: 'all', value: null }
  private crossBotOnly = false
  private doneCollapsed = true
  private whisperOpen = false
  private plusPopStation: FlowStationKey | null = null
  private narrowTrayStation: FlowStationKey | null = null
  private rowOverflowMenu: { rowId: string; kind: 'holders' | 'workers' } | null = null
  private idleChatsCountByBotId = new Map<string, number>()
  private idleChatsSeqByBotId = new Map<string, number>()
  private idleChatsInFlight = new Set<string>()

  private stateHistory: FleetStateHistoryResponse = {
    transitions: [],
    observedStateSinceByBotId: {},
    trackingSinceAt: 0,
    capped: false
  }
  private seenTransitionIds = new Set<string>()
  private historyHydrated = false
  private lastHistorySeq = -1
  private kanbanData: FleetKanbanDataResponse | null = null
  private lastKanbanSeq = -1
  private kanbanInFlight = false
  private historyInFlight = false
  private kanbanDirty = false
  private historyDirty = false

  private activePulseEdgeIds = new Set<string>()
  private pulseTimers = new Map<string, ReturnType<typeof setTimeout>>()
  private echoTimers: Array<ReturnType<typeof setTimeout>> = []
  private unsubscribeNyStore: (() => void) | null = null
  private resizeObserver: ResizeObserver | null = null

  private isDragging = false
  private dragStartY = 0
  private dragStartHeight = 0
  private dragBodyHeight = 640
  private readonly onDocPointerMoveBound: (e: Event) => void
  private readonly onDocPointerUpBound: (e: Event) => void
  private readonly onDocClickBound: (e: Event) => void

  constructor(host: HTMLElement, callbacks: UnifiedFlowStageCallbacks) {
    this.host = host
    this.cb = callbacks

    this.stageEl = el('div', 'bf-uf-stage')
    this.stageEl.dataset.unifiedFlowStage = '1'

    this.flowDeckEl = el('section', 'bf-flow-deck')
    this.flowDeckEl.dataset.flowDeck = '1'
    this.flowDeckEl.dataset.flowCalm = 'true'

    this.flowWideEl = el('div', 'bf-flow-wide')
    this.flowWideEl.dataset.flowWide = '1'

    this.flowSvgEl = svgEl('svg')
    this.flowSvgEl.setAttribute('class', 'bf-flow-svg')
    this.flowSvgEl.setAttribute('aria-hidden', 'true')

    this.flowRow1El = el('div', 'bf-flow-row1')
    this.flowRow1El.dataset.flowRow = 'main'

    this.flowRow2HostEl = el('div', 'bf-flow-row2-host')

    appendAll(this.flowWideEl, this.flowSvgEl, this.flowRow1El, this.flowRow2HostEl)

    this.flowNarrowEl = el('div', 'bf-flow-narrow')
    this.flowNarrowEl.dataset.flowNarrow = '1'

    appendAll(this.flowDeckEl, this.flowWideEl, this.flowNarrowEl)

    this.splitterEl = el('div', 'bf-seam-splitter')
    this.splitterEl.dataset.flowSplitter = '1'
    this.splitterEl.setAttribute('role', 'separator')
    this.splitterEl.setAttribute('aria-orientation', 'horizontal')
    this.splitterEl.setAttribute('aria-valuemin', String(Math.round(MIN_FLOW_SPLIT_RATIO * 100)))
    this.splitterEl.setAttribute('aria-valuemax', String(Math.round(MAX_FLOW_SPLIT_RATIO * 100)))
    this.splitterEl.setAttribute('aria-valuenow', String(Math.round(this.splitRatio * 100)))
    this.splitterEl.tabIndex = 0

    const grip = el('span', 'bf-seam-grip')
    grip.setAttribute('aria-hidden', 'true')
    this.dragBadgeEl = el('span', 'bf-drag-badge', '38% : 62%')
    this.dragBadgeEl.dataset.flowDragBadge = '1'
    this.detentEl = el('span', 'bf-seam-detent')
    this.detentEl.dataset.flowDetent = '1'
    this.detentEl.dataset.active = 'false'
    this.detentEl.setAttribute('aria-hidden', 'true')
    appendAll(this.splitterEl, grip, this.dragBadgeEl, this.detentEl)

    this.listPaneEl = el('main', 'bf-list-pane')
    this.listPaneEl.dataset.flowListPane = '1'

    appendAll(this.stageEl, this.flowDeckEl, this.splitterEl, this.listPaneEl)

    this.onDocPointerMoveBound = (e) => this.handlePointerMove(e as PointerEvent)
    this.onDocPointerUpBound = () => this.handlePointerUp()
    this.onDocClickBound = (e) => {
      const target = e.target as HTMLElement | null
      if (this.whisperOpen && (!target || !target.closest('.bf-whisper-anchor'))) {
        this.whisperOpen = false
        this.cb.onWhisperStateChanged?.()
      }
      if (this.plusPopStation && (!target || !target.closest('.bf-plus-wrap'))) {
        this.plusPopStation = null
        this.renderCurrent()
      }
      if (this.rowOverflowMenu && (!target || !target.closest('.bf-ball-more-wrap'))) {
        this.rowOverflowMenu = null
        this.renderCurrent()
      }
    }

    this.bindSplitterEvents()
    document.addEventListener('click', this.onDocClickBound)

    if (typeof ResizeObserver !== 'undefined') {
      this.resizeObserver = new ResizeObserver(() => {
        if (!this.hidden && this.lastInput) {
          this.applyDeckGeometry(this.lastAllDetoursCalm)
          this.drawCncGrooves(this.lastInput.bots)
          this.updateSeamDetent(this.lastInput.bots)
        }
      })
      this.resizeObserver.observe(this.stageEl)
    }

    if (this.cb.nyReplyStore) {
      this.unsubscribeNyStore = this.cb.nyReplyStore.subscribe(() => {
        if (this.disposed || this.hidden || !this.lastInput) return
        this.syncDispatchedStateInPlace(this.lastInput.bots)
      })
    }
  }

  private nowMs(): number {
    return this.cb.now ? this.cb.now() : Date.now()
  }

  setHidden(hidden: boolean): void {
    this.hidden = hidden
    if (hidden) {
      this.stopDragging()
    }
  }

  dispose(): void {
    this.disposed = true
    this.stopDragging()
    this.unsubscribeNyStore?.()
    this.unsubscribeNyStore = null
    this.resizeObserver?.disconnect()
    this.resizeObserver = null
    document.removeEventListener('click', this.onDocClickBound)
    for (const timer of this.pulseTimers.values()) clearTimeout(timer)
    this.pulseTimers.clear()
    for (const timer of this.echoTimers) clearTimeout(timer)
    this.echoTimers = []
  }

  focusBotFromSearch(botId: string): void {
    this.scope = { kind: 'bot', value: botId }
    this.narrowTrayStation = null
    this.plusPopStation = null
    this.rowOverflowMenu = null
    this.renderCurrent()
  }

  invalidateBotIdleChats(botId: string): void {
    this.idleChatsSeqByBotId.delete(botId)
    if (!this.disposed && this.lastInput && this.scope.kind === 'bot' && this.scope.value === botId) {
      this.hydrateBotIdleChatsIfNeeded(botId, this.lastInput.seq)
    }
  }

  update(input: UnifiedFlowStageUpdateInput): void {
    if (this.disposed) return
    this.lastInput = input
    if (this.stageEl.parentElement !== this.host) {
      this.host.replaceChildren(this.stageEl)
    }

    this.flowDeckEl.setAttribute('aria-label', input.msg.flowStageAriaLabel)
    this.splitterEl.setAttribute('aria-label', input.msg.flowSplitterAriaLabel)
    this.splitterEl.title = input.msg.flowSplitterTitle

    if (!this.ratioHydrated) {
      this.ratioHydrated = true
      void this.hydrateSplitRatio()
    }

    if (input.seq !== this.lastHistorySeq) {
      if (this.historyInFlight) {
        this.historyDirty = true
      } else {
        this.historyDirty = false
        void this.hydrateStateHistory(input.seq)
      }
    }

    if (input.seq !== this.lastKanbanSeq) {
      if (this.kanbanInFlight) {
        this.kanbanDirty = true
      } else {
        this.kanbanDirty = false
        void this.hydrateKanbanData(input.seq)
      }
    }

    if (
      this.scope.kind === 'bot' &&
      this.scope.value &&
      !input.bots.some((b) => b.id === this.scope.value)
    ) {
      this.scope = { kind: 'all', value: null }
    }

    this.renderCurrent()
  }

  buildWhisperElement(bots: readonly FleetBotNode[], msg: UiMessages): HTMLElement {
    const anchor = el('div', 'bf-whisper-anchor')
    const transitions = this.stateHistory.transitions
    const latest = transitions[0] ?? null

    const btn = el('button', 'bf-whisper-btn')
    btn.type = 'button'
    btn.dataset.flowWhisper = '1'
    btn.setAttribute('aria-haspopup', 'menu')
    btn.setAttribute('aria-expanded', String(this.whisperOpen))
    btn.title =
      transitions.length > 0
        ? msg.stateWhisperTitle(transitions.length)
        : msg.stateWhisperColdTooltip

    const dot = el('span', 'bf-w-dot')
    const latestTo = latest ? mapStateNodeToFlowStation(latest.to) : null
    dot.style.background = latestTo
      ? `var(--uf-${STATION_META[latestTo].tone})`
      : 'var(--uf-muted)'

    const txt = el('span', 'bf-w-txt')
    const cnt = el('span', 'bf-w-cnt bf-tabular-nums')
    if (latest && latestTo) {
      const latestFrom = mapStateNodeToFlowStation(latest.from)
      const bot = bots.find((b) => b.id === latest.botId)
      txt.textContent = `${bot ? bot.name : latest.botName} ${STATION_META[latestFrom].glyph}→${STATION_META[latestTo].glyph}`
      cnt.textContent = `· ${transitions.length}`
    } else {
      txt.textContent = msg.flowWhisperIdle
      cnt.textContent = '0'
    }
    appendAll(btn, dot, txt, cnt)
    btn.addEventListener('click', (e) => {
      e.stopPropagation()
      this.whisperOpen = !this.whisperOpen
      this.cb.onWhisperStateChanged?.()
    })
    anchor.appendChild(btn)

    const pop = el('div', `bf-whisper-pop${this.whisperOpen ? ' is-open' : ''}`)
    pop.dataset.flowWhisperPop = '1'
    pop.setAttribute('role', 'menu')
    pop.addEventListener('click', (e) => e.stopPropagation())
    const head = el(
      'div',
      'bf-wp-head',
      transitions.length > 0
        ? msg.stateWhisperTitle(transitions.length)
        : msg.stateWhisperEmpty
    )
    pop.appendChild(head)

    for (const tr of transitions.slice(0, 30)) {
      const fromKey = mapStateNodeToFlowStation(tr.from)
      const toKey = mapStateNodeToFlowStation(tr.to)
      const bot = bots.find((b) => b.id === tr.botId)
      const row = el('button', 'bf-wp-row')
      row.type = 'button'
      row.setAttribute('role', 'menuitem')
      row.dataset.flowWhisperRow = tr.id

      const av = el('span', 'bf-wp-av')
      if (bot) {
        av.dataset.avatarBot = bot.id
        this.cb.populateAvatarSlot(av, bot)
      } else {
        av.style.background = '#64748b'
        av.textContent = tr.botName.slice(0, 2).toUpperCase()
      }

      const desc = el('span', 'bf-wp-desc')
      const strong = el('strong', '', bot ? bot.name : tr.botName)
      appendAll(desc, 
        strong,
        document.createTextNode(
          ` ${getStationLabel(fromKey, msg)} → ${getStationLabel(toKey, msg)}`
        )
      )
      const time = el('span', 'bf-wp-time', formatClockTime(tr.at))
      appendAll(row, av, desc, time)

      row.addEventListener('click', (e) => {
        e.stopPropagation()
        this.whisperOpen = false
        this.rowOverflowMenu = null
        this.scope = { kind: 'bot', value: tr.botId }
        this.cb.onWhisperStateChanged?.()
        this.renderCurrent()
        this.fireFlowPacket(fromKey, toKey)
      })
      pop.appendChild(row)
    }

    anchor.appendChild(pop)
    return anchor
  }

  handleEscape(): boolean {
    if (this.whisperOpen) {
      this.whisperOpen = false
      this.cb.onWhisperStateChanged?.()
      return true
    }
    if (this.plusPopStation !== null) {
      const prevStation = this.plusPopStation
      this.plusPopStation = null
      this.renderCurrent()
      const btn = this.flowWideEl.querySelector<HTMLElement>(
        `[data-flow-plus-btn="${prevStation}"]`
      )
      btn?.focus?.()
      return true
    }
    if (this.rowOverflowMenu !== null) {
      const prev = this.rowOverflowMenu
      this.rowOverflowMenu = null
      this.renderCurrent()
      const attr = prev.kind === 'holders' ? 'data-flow-holders-more' : 'data-flow-workers-more'
      const trigger = this.listPaneEl.querySelector<HTMLElement>(
        `[data-flow-task-row="${escapeAttrSelector(prev.rowId)}"] [${attr}="1"]`
      )
      trigger?.focus?.()
      return true
    }
    if (this.scope.kind !== 'all' || this.narrowTrayStation !== null) {
      this.scope = { kind: 'all', value: null }
      this.narrowTrayStation = null
      this.renderCurrent()
      return true
    }
    return false
  }

  private async hydrateSplitRatio(): Promise<void> {
    try {
      const res = await this.cb.fetchFlowSplitRatio()
      if (this.disposed) return
      const next = clampFlowSplitRatio(res?.ratio)
      if (Math.abs(next - this.splitRatio) > 0.0001) {
        this.splitRatio = next
        if (this.lastInput) {
          this.applyDeckGeometry(this.lastAllDetoursCalm)
          this.drawCncGrooves(this.lastInput.bots)
          this.updateSeamDetent(this.lastInput.bots)
        }
      }
    } catch {
      // keep default 0.38
    }
  }

  private async hydrateStateHistory(reqSeq: number): Promise<void> {
    this.historyInFlight = true
    try {
      const res = await this.cb.fetchStateHistory()
      if (this.disposed || !res || !Array.isArray(res.transitions)) return
      this.lastHistorySeq = reqSeq
      const newEvents: FleetStateTransitionEvent[] = []
      if (this.historyHydrated) {
        for (const tr of res.transitions) {
          if (!this.seenTransitionIds.has(tr.id)) {
            newEvents.push(tr)
          }
        }
      }
      this.seenTransitionIds = new Set(res.transitions.map((t) => t.id))
      this.historyHydrated = true
      this.stateHistory = res
      this.cb.onWhisperStateChanged?.()

      for (const ev of newEvents.slice(0, 3)) {
        this.fireFlowPacket(
          mapStateNodeToFlowStation(ev.from),
          mapStateNodeToFlowStation(ev.to)
        )
      }
    } catch {
      // ignore transient errors; leave lastHistorySeq unchanged so next update retries
    } finally {
      this.historyInFlight = false
      if (
        !this.disposed &&
        this.historyDirty &&
        this.lastInput &&
        this.lastInput.seq !== this.lastHistorySeq
      ) {
        this.historyDirty = false
        void this.hydrateStateHistory(this.lastInput.seq)
      }
    }
  }

  private async hydrateKanbanData(reqSeq: number): Promise<void> {
    this.kanbanInFlight = true
    try {
      const res = await this.cb.fetchKanbanData({ includeAutomations: true })
      if (this.disposed || !res || !res.bots || typeof res.bots !== 'object') return
      this.lastKanbanSeq = reqSeq
      this.kanbanData = res
      if (this.lastInput) {
        this.renderCurrent()
      }
    } catch {
      // ignore transient errors; leave lastKanbanSeq unchanged so next update retries
    } finally {
      this.kanbanInFlight = false
      if (
        !this.disposed &&
        this.kanbanDirty &&
        this.lastInput &&
        this.lastInput.seq !== this.lastKanbanSeq
      ) {
        this.kanbanDirty = false
        void this.hydrateKanbanData(this.lastInput.seq)
      }
    }
  }

  private bindSplitterEvents(): void {
    this.splitterEl.addEventListener('pointerdown', (e) => {
      const pe = e as PointerEvent
      if (this.lastInput && this.lastInput.width < 620) return
      pe.preventDefault()
      this.isDragging = true
      this.dragStartY = pe.clientY
      const deckRect = this.flowDeckEl.getBoundingClientRect()
      const stageH =
        this.lastInput ? Math.max(240, this.lastInput.height - 38) : 642
      this.dragBodyHeight = stageH
      this.dragStartHeight =
        deckRect.height > 0 ? deckRect.height : Math.round(this.splitRatio * stageH)
      this.splitterEl.classList.add('is-dragging')
      try {
        this.splitterEl.setPointerCapture?.(pe.pointerId)
      } catch {
        // FakeDOM or non-capturable pointer
      }
      document.addEventListener('pointermove', this.onDocPointerMoveBound)
      document.addEventListener('pointerup', this.onDocPointerUpBound)
      document.addEventListener('pointercancel', this.onDocPointerUpBound)
    })

    this.splitterEl.addEventListener('dblclick', (e) => {
      e.preventDefault()
      this.setAndPersistRatio(DEFAULT_FLOW_SPLIT_RATIO)
    })

    this.splitterEl.addEventListener('keydown', (e) => {
      const ke = e as KeyboardEvent
      let next: number | null = null
      if (ke.key === 'ArrowDown') {
        next = clampFlowSplitRatio(Math.round((this.splitRatio + SPLIT_KEYBOARD_STEP) * 100) / 100)
      } else if (ke.key === 'ArrowUp') {
        next = clampFlowSplitRatio(Math.round((this.splitRatio - SPLIT_KEYBOARD_STEP) * 100) / 100)
      } else if (ke.key === 'Home') {
        next = MIN_FLOW_SPLIT_RATIO
      } else if (ke.key === 'End') {
        next = MAX_FLOW_SPLIT_RATIO
      }
      if (next !== null) {
        ke.preventDefault()
        this.setAndPersistRatio(next)
      }
    })
  }

  private handlePointerMove(pe: PointerEvent): void {
    if (!this.isDragging) return
    const deltaY = pe.clientY - this.dragStartY
    const nextH = this.dragStartHeight + deltaY
    const rawRatio = nextH / Math.max(240, this.dragBodyHeight)
    const clamped = clampFlowSplitRatio(Math.round(rawRatio * 100) / 100)
    this.splitRatio = clamped
    if (this.lastInput) {
      this.applyDeckGeometry(this.lastAllDetoursCalm)
      this.drawCncGrooves(this.lastInput.bots)
      this.updateSeamDetent(this.lastInput.bots)
    }
  }

  private handlePointerUp(): void {
    if (!this.isDragging) return
    this.stopDragging()
    this.setAndPersistRatio(this.splitRatio)
  }

  private stopDragging(): void {
    this.isDragging = false
    this.splitterEl.classList.remove('is-dragging')
    document.removeEventListener('pointermove', this.onDocPointerMoveBound)
    document.removeEventListener('pointerup', this.onDocPointerUpBound)
    document.removeEventListener('pointercancel', this.onDocPointerUpBound)
  }

  private setAndPersistRatio(ratio: number): void {
    const clamped = clampFlowSplitRatio(ratio)
    this.splitRatio = clamped
    if (this.lastInput) {
      this.applyDeckGeometry(this.lastAllDetoursCalm)
      this.drawCncGrooves(this.lastInput.bots)
      this.updateSeamDetent(this.lastInput.bots)
    } else {
      const pct = Math.round(clamped * 100)
      this.splitterEl.setAttribute('aria-valuenow', String(pct))
      this.dragBadgeEl.textContent = `${pct}% : ${100 - pct}%`
    }
    void this.cb.persistFlowSplitRatio(clamped).catch(() => {})
  }

  private bucketBots(bots: readonly FleetBotNode[]): Record<FlowStationKey, FleetBotNode[]> {
    const buckets: Record<FlowStationKey, FleetBotNode[]> = {
      planned: [],
      running: [],
      done: [],
      idle: [],
      needs_you: [],
      waiting: [],
      error: []
    }
    for (const bot of bots) {
      // Strict 1 Bot = 1 Token: running_needs_you merges into needs_you ONLY
      buckets[mapBotStateToStation(bot.state)].push(bot)
    }
    return buckets
  }

  private computeStationCounts(
    buckets: Record<FlowStationKey, FleetBotNode[]>,
    taskRows: readonly UnifiedTaskRow[],
    recentCompletions: readonly FleetRecentCompletion[]
  ): Record<FlowStationKey, number> {
    const counts: Record<FlowStationKey, number> = {
      planned: 0,
      running: 0,
      done: 0,
      idle: buckets.idle.length,
      needs_you: 0,
      waiting: 0,
      error: 0
    }
    for (const row of taskRows) {
      counts[row.tier] += 1
    }
    const completionBotIds = new Set<string>()
    for (const comp of recentCompletions) {
      completionBotIds.add(comp.botId)
    }
    let unmatchedJustFinished = 0
    for (const bot of buckets.done) {
      if (!completionBotIds.has(bot.id)) {
        unmatchedJustFinished += 1
      }
    }
    counts.done = recentCompletions.length + unmatchedJustFinished
    return counts
  }

  private applyDeckGeometry(allDetoursCalm: boolean): void {
    const bodyH = this.lastInput ? Math.max(240, this.lastInput.height - 38) : 642
    const pct = Math.round(this.splitRatio * 100)
    const botPct = 100 - pct
    const topH = Math.round(this.splitRatio * bodyH)

    this.flowDeckEl.style.setProperty('--bf-top-h', `${topH}px`)
    this.splitterEl.setAttribute('aria-valuenow', String(pct))
    this.dragBadgeEl.textContent = `${pct}% : ${botPct}%`

    const isCompact = (!allDetoursCalm && topH < 216) || (allDetoursCalm && topH < 146)
    const isGenerous = (!allDetoursCalm && topH >= 282) || (allDetoursCalm && topH >= 190)
    this.flowWideEl.classList.toggle('is-compact', isCompact)
    this.flowWideEl.classList.toggle('is-generous', isGenerous)

    const detourGap = isCompact
      ? Math.max(16, Math.round(topH - 110))
      : Math.max(30, Math.min(68, Math.round((topH - 156) * 0.52)))
    const calmGap = isCompact
      ? 10
      : Math.max(16, Math.min(32, Math.round((topH - 118) * 0.42)))
    this.flowWideEl.style.setProperty('--bf-detour-gap', `${detourGap}px`)
    this.flowWideEl.style.setProperty('--bf-calm-gap', `${calmGap}px`)
  }

  private hydrateBotIdleChatsIfNeeded(botId: string, reqSeq: number): void {
    if (!this.cb.fetchBotChats || this.disposed) return
    if (this.idleChatsSeqByBotId.get(botId) === reqSeq) return
    if (this.idleChatsInFlight.has(botId)) return
    this.idleChatsInFlight.add(botId)
    void this.cb
      .fetchBotChats(botId)
      .then((res) => {
        if (this.disposed) return
        const count = countIdleClosableChats(res)
        const prev = this.idleChatsCountByBotId.get(botId)
        this.idleChatsCountByBotId.set(botId, count)
        this.idleChatsSeqByBotId.set(botId, reqSeq)
        if (prev !== count && this.scope.kind === 'bot' && this.scope.value === botId) {
          this.renderCurrent()
        }
      })
      .catch(() => {})
      .finally(() => {
        this.idleChatsInFlight.delete(botId)
      })
  }

  private setScope(kind: UnifiedFlowScope['kind'], value: string | null): void {
    this.plusPopStation = null
    this.rowOverflowMenu = null
    if (this.scope.kind === kind && this.scope.value === value && kind !== 'all') {
      this.scope = { kind: 'all', value: null }
      this.narrowTrayStation = null
    } else {
      this.scope = { kind, value }
      if (kind === 'station' && value) {
        this.narrowTrayStation = value as FlowStationKey
      } else if (kind === 'all') {
        this.narrowTrayStation = null
      }
    }
    this.renderCurrent()
  }

  private isBotAnyItemDispatched(bot: FleetBotNode): boolean {
    if (!this.cb.nyReplyStore) return false
    if (bot.state !== 'needs_you' && bot.state !== 'running_needs_you') return false
    for (const item of bot.needsYouItems) {
      if (item.number !== null && this.cb.nyReplyStore.isDispatched(bot.id, item.number)) {
        return true
      }
    }
    return false
  }

  private isBotAllDispatched(bot: FleetBotNode): boolean {
    if (!this.cb.nyReplyStore) return false
    if (bot.state !== 'needs_you' && bot.state !== 'running_needs_you') return false
    return this.cb.nyReplyStore.areAllBotItemsDispatched(bot)
  }

  private hasAnyDispatchedNeedsYou(bots: readonly FleetBotNode[]): boolean {
    return bots.some((b) => this.isBotAnyItemDispatched(b))
  }

  private syncDispatchedStateInPlace(bots: readonly FleetBotNode[]): void {
    const anyDispatched = this.hasAnyDispatchedNeedsYou(bots)

    // 1. Update each urgent card strictly by its own (botId, itemNumber)
    const cards = Array.from(
      this.listPaneEl.querySelectorAll<HTMLElement>('[data-flow-urgent-card]')
    )
    for (const card of cards) {
      const botId = card.dataset.flowUrgentCard
      if (!botId) continue
      const itemRaw = card.dataset.flowUrgentItem
      const itemNum = itemRaw !== undefined && itemRaw !== '' ? Number(itemRaw) : Number.NaN
      const dispatched =
        Number.isInteger(itemNum) && this.cb.nyReplyStore
          ? this.cb.nyReplyStore.isDispatched(botId, itemNum)
          : false
      card.dataset.dispatched = dispatched ? 'true' : 'false'
      card.classList.toggle('is-dispatched', dispatched)
    }

    // 2. Update top flow bot tokens only when ALL numbered needs_you items of that bot are dispatched
    const tokens = Array.from(this.flowDeckEl.querySelectorAll<HTMLElement>('[data-flow-bot-id]'))
    for (const tok of tokens) {
      const botId = tok.dataset.flowBotId
      if (!botId) continue
      const bot = bots.find((b) => b.id === botId)
      const allDispatched = bot ? this.isBotAllDispatched(bot) : false
      tok.classList.toggle('is-dispatched', allDispatched)
      if (!tok.classList.contains('is-mini') && bot && mapBotStateToStation(bot.state) === 'needs_you') {
        const existingBead = tok.querySelector<HTMLElement>('.bf-tok-bead')
        if (allDispatched) {
          if (existingBead) {
            existingBead.textContent = '↗'
          } else {
            tok.appendChild(el('span', 'bf-tok-bead', '↗'))
          }
        } else if (bot.needsYouCount > 1) {
          if (existingBead) {
            existingBead.textContent = String(bot.needsYouCount)
          } else {
            tok.appendChild(el('span', 'bf-tok-bead', String(bot.needsYouCount)))
          }
        } else if (existingBead) {
          existingBead.remove()
        }
      }
    }

    // 3. Light up needs_you->running return groove in-place whenever any item is dispatched
    const returnGlow = this.flowSvgEl.querySelector<SVGElement>('[data-flow-return-active]')
    if (returnGlow) {
      returnGlow.setAttribute('data-flow-return-active', anyDispatched ? 'true' : 'false')
      returnGlow.classList.toggle('is-on', anyDispatched)
    }
  }

  private renderCurrent(): void {
    const input = this.lastInput
    if (!input || this.disposed) return

    const buckets = this.bucketBots(input.bots)
    const taskRows = this.buildUnifiedTaskRows(input.bots, input.msg)
    const stationCounts = this.computeStationCounts(buckets, taskRows, input.recentCompletions)
    const allDetoursCalm =
      buckets.needs_you.length === 0 &&
      buckets.waiting.length === 0 &&
      buckets.error.length === 0 &&
      stationCounts.needs_you === 0 &&
      stationCounts.waiting === 0 &&
      stationCounts.error === 0
    this.lastAllDetoursCalm = allDetoursCalm

    this.flowDeckEl.dataset.flowCalm = allDetoursCalm ? 'true' : 'false'
    this.applyDeckGeometry(allDetoursCalm)

    this.renderTopFlow(buckets, stationCounts, allDetoursCalm, input)
    this.drawCncGrooves(input.bots)
    this.updateSeamDetent(input.bots)
    if (this.scope.kind === 'bot' && this.scope.value) {
      this.hydrateBotIdleChatsIfNeeded(this.scope.value, input.seq)
    }
    this.renderListPane(buckets, taskRows, input)
  }

  private makeToken(
    bot: FleetBotNode,
    stationKey: FlowStationKey,
    mini: boolean,
    msg: UiMessages
  ): HTMLElement {
    const isGmt = bot.state === 'running_needs_you'
    const isPaused = bot.paused === true
    const isDispatched = this.isBotAllDispatched(bot)
    const isPicked = this.scope.kind === 'bot' && this.scope.value === bot.id

    const btn = el(
      mini ? 'span' : 'button',
      `bf-tok${mini ? ' is-mini' : ''}${isGmt ? ' is-gmt' : ''}${isDispatched ? ' is-dispatched' : ''}${isPaused ? ' is-paused' : ''}${isPicked ? ' is-picked' : ''}`
    )
    if (!mini) {
      ;(btn as HTMLButtonElement).type = 'button'
      btn.setAttribute('aria-label', bot.name)
    } else {
      btn.setAttribute('aria-hidden', 'true')
    }
    btn.dataset.flowBotId = bot.id
    btn.dataset.stageBotId = bot.id
    if (isGmt) {
      btn.dataset.flowRunningNeedsYou = 'true'
    }
    if (isPaused) {
      btn.dataset.flowPaused = 'true'
    }
    btn.style.setProperty('--st-c', `var(--uf-${STATION_META[stationKey].tone})`)
    btn.style.setProperty('--st-fg', `var(--uf-${STATION_META[stationKey].tone}-fg)`)
    btn.title = isGmt
      ? `${bot.name} (${msg.stateSheetRunningNeedsYou})`
      : isPaused
        ? `${bot.name} (${msg.badgePaused})`
        : bot.name

    const face = el('span', 'bf-tok-face')
    face.dataset.avatarBot = bot.id
    this.cb.populateAvatarSlot(face, bot)
    btn.appendChild(face)

    if (!mini) {
      if (bot.unread) {
        btn.appendChild(el('span', 'bf-tok-unread'))
      }
      if (isDispatched) {
        const bead = el('span', 'bf-tok-bead', '↗')
        btn.appendChild(bead)
      } else if (stationKey === 'needs_you' && bot.needsYouCount > 1) {
        btn.appendChild(el('span', 'bf-tok-bead', String(bot.needsYouCount)))
      } else if (stationKey === 'running' && bot.runningWorkerCount > 0) {
        btn.appendChild(el('span', 'bf-tok-bead', String(bot.runningWorkerCount)))
      }
      btn.addEventListener('click', (e) => {
        e.stopPropagation()
        this.setScope('bot', bot.id)
      })
      btn.addEventListener('dblclick', (e) => {
        e.stopPropagation()
        this.cb.onFocusBot(bot)
      })
    }

    if (stationKey === 'done' && bot.state === 'just_finished') {
      const wrap = el('span', 'bf-jf-wrap')
      const rem = computeJustFinishedRemainingSec(bot.justFinishedAt, this.nowMs())
      const off = Math.min(100, Math.max(0, Math.round(((30 - rem) / 30) * 100)))

      const ringSvg = svgEl('svg')
      ringSvg.setAttribute('class', 'bf-jf-ring')
      ringSvg.setAttribute('viewBox', '0 0 34 34')
      ringSvg.setAttribute('data-flow-jf-ring', bot.id)
      ringSvg.setAttribute('aria-hidden', 'true')

      const track = svgEl('circle')
      track.setAttribute('class', 'bf-jf-track')
      track.setAttribute('cx', '17')
      track.setAttribute('cy', '17')
      track.setAttribute('r', '15.2')

      const prog = svgEl('circle')
      prog.setAttribute('class', 'bf-jf-prog')
      prog.setAttribute('cx', '17')
      prog.setAttribute('cy', '17')
      prog.setAttribute('r', '15.2')
      prog.setAttribute('pathLength', '100')
      prog.style.setProperty('--jf-off', String(off))
      prog.style.setProperty('--jf-dur', `${rem}s`)

      appendAll(ringSvg, track, prog)
      appendAll(wrap, ringSvg, btn)
      return wrap
    }

    return btn
  }

  private makeStationEl(
    key: FlowStationKey,
    botsList: readonly FleetBotNode[],
    displayCount: number,
    cap: number,
    isDetour: boolean,
    input: UnifiedFlowStageUpdateInput
  ): HTMLElement {
    const meta = STATION_META[key]
    const label = getStationLabel(key, input.msg)
    const isEmptyDetour = isDetour && displayCount === 0 && botsList.length === 0
    const isSelected = this.scope.kind === 'station' && this.scope.value === key
    const isWide = key === 'running' || key === 'needs_you'

    const node = el(
      'div',
      `bf-station t-${meta.tone}${isWide && !isEmptyDetour ? ' st-wide' : ''}${key === 'idle' ? ' st-standby' : ''}${isEmptyDetour ? ' is-dimple' : ''}${!isEmptyDetour && displayCount > 0 && key !== 'idle' && key !== 'planned' ? ' is-lit' : ''}${(key === 'needs_you' || key === 'error') && displayCount > 0 ? ' is-urgent-lit' : ''}${isSelected ? ' is-selected' : ''}`
    )
    node.dataset.flowStation = key
    node.dataset.flowCount = String(displayCount)
    node.setAttribute('role', 'button')
    node.tabIndex = 0
    node.setAttribute('aria-pressed', String(isSelected))

    const activate = () => this.setScope('station', key)
    node.addEventListener('click', activate)
    node.addEventListener('keydown', (e) => {
      const ke = e as KeyboardEvent
      if (ke.key === 'Enter' || ke.key === ' ') {
        ke.preventDefault()
        activate()
      }
    })

    if (isEmptyDetour) {
      const ic = el('span', 'bf-st-ic')
      ic.appendChild(createFlowStatusGeoSvg(key, 'bf-st-geo'))
      appendAll(node, ic, el('span', 'bf-st-lbl', label))
      const numEl = el('span', 'bf-st-num', '0')
      numEl.dataset.flowStationCount = '1'
      node.appendChild(numEl)
      return node
    }

    const head = el('div', 'bf-st-head')
    const hl = el('span', 'bf-st-head-l')
    const ic = el('span', 'bf-st-ic')
    ic.appendChild(createFlowStatusGeoSvg(key, 'bf-st-geo'))
    appendAll(hl, ic, el('span', 'bf-st-lbl', label))

    const hr = el('span', 'bf-st-head-r')
    const numEl = el('span', 'bf-st-num', String(displayCount))
    numEl.dataset.flowStationCount = '1'
    hr.appendChild(numEl)

    if (key === 'done') {
      const unreadN = input.recentCompletions.filter((c) => c.readAt === null).length
      if (unreadN > 0) {
        hr.appendChild(el('span', 'bf-st-unread-dot', `● ${unreadN}`))
      }
    }
    appendAll(head, hl, hr)
    node.appendChild(head)

    const row = el('div', `bf-tok-row${key === 'idle' ? ' is-stack' : ''}`)
    if (key === 'idle') {
      const vis = input.width < 860 ? 2 : 3
      for (const b of botsList.slice(0, vis)) {
        row.appendChild(this.makeToken(b, 'idle', true, input.msg))
      }
      if (botsList.length > vis) {
        const pw = el('span', 'bf-plus-wrap')
        const pb = el('button', 'bf-plus-btn', `+${botsList.length - vis}`)
        pb.type = 'button'
        pb.addEventListener('click', (e) => {
          e.stopPropagation()
          this.setScope('station', 'idle')
        })
        pw.appendChild(pb)
        row.appendChild(pw)
      }
      node.appendChild(row)
    } else if (botsList.length > 0) {
      for (const b of botsList.slice(0, cap)) {
        row.appendChild(this.makeToken(b, key, false, input.msg))
      }
      if (botsList.length > cap) {
        const pw = el('span', 'bf-plus-wrap')
        const isPopOpen = this.plusPopStation === key
        const pb = el('button', 'bf-plus-btn', `+${botsList.length - cap}`)
        pb.type = 'button'
        pb.dataset.flowPlusBtn = key
        pb.setAttribute('aria-haspopup', 'menu')
        pb.setAttribute('aria-expanded', String(isPopOpen))
        pb.addEventListener('click', (e) => {
          e.stopPropagation()
          this.plusPopStation = this.plusPopStation === key ? null : key
          this.renderCurrent()
          const nextBtn = this.flowWideEl.querySelector<HTMLElement>(`[data-flow-plus-btn="${key}"]`)
          nextBtn?.focus?.()
        })
        const alignLeft = key === 'planned' || key === 'needs_you'
        const pop = el(
          'div',
          `bf-plus-pop${alignLeft ? ' is-align-left' : ''}${isPopOpen ? ' is-open' : ''}`
        )
        pop.setAttribute('role', 'menu')
        for (const extraBot of botsList.slice(cap)) {
          const item = el('button', 'bf-wp-row')
          item.type = 'button'
          item.setAttribute('role', 'menuitem')
          const av = el('span', 'bf-wp-av')
          av.dataset.avatarBot = extraBot.id
          this.cb.populateAvatarSlot(av, extraBot)
          appendAll(item, av, el('strong', '', extraBot.name))
          item.addEventListener('click', (ev) => {
            ev.stopPropagation()
            this.setScope('bot', extraBot.id)
          })
          pop.appendChild(item)
        }
        appendAll(pw, pb, pop)
        row.appendChild(pw)
      }
      node.appendChild(row)
    } else if (!this.flowWideEl.classList.contains('is-compact')) {
      const hint =
        key === 'done'
          ? input.msg.flowDoneArchiveHint
          : key === 'planned'
            ? input.msg.flowPlannedStandbyHint
            : ''
      if (hint) {
        row.appendChild(el('span', 'bf-tok-empty', hint))
        node.appendChild(row)
      }
    }

    return node
  }

  private renderTopFlow(
    buckets: Record<FlowStationKey, FleetBotNode[]>,
    stationCounts: Record<FlowStationKey, number>,
    allDetoursCalm: boolean,
    input: UnifiedFlowStageUpdateInput
  ): void {
    const isMed = input.width < 860
    const isTightWide = input.width < 720

    // Row 1: planned -> running -> done | idle
    const spine = el('div', 'bf-flow-main-spine')
    appendAll(spine, 
      this.makeStationEl('planned', buckets.planned, stationCounts.planned, isMed ? 1 : 2, false, input),
      this.makeStationEl(
        'running',
        buckets.running,
        stationCounts.running,
        isTightWide ? 2 : isMed ? 3 : 4,
        false,
        input
      ),
      this.makeStationEl('done', buckets.done, stationCounts.done, isMed ? 1 : 2, false, input)
    )
    const divider = el('span', 'bf-flow-divider')
    divider.setAttribute('aria-hidden', 'true')
    const standby = this.makeStationEl('idle', buckets.idle, stationCounts.idle, 3, false, input)
    this.flowRow1El.replaceChildren(spine, divider, standby)

    // Row 2: Detours OR Calm-Day 3-Dimple Row
    if (allDetoursCalm) {
      const calm = el('div', 'bf-flow-calm-row')
      calm.dataset.flowCalmRow = '1'
      for (const k of ['needs_you', 'waiting', 'error'] as const) {
        const item = el('button', 'bf-calm-dot-item')
        item.type = 'button'
        item.dataset.flowStation = k
        item.dataset.flowCount = '0'
        const dot = el('span', 'bf-dimple-dot')
        dot.setAttribute('aria-hidden', 'true')
        const lbl = el('span', '', `${getStationLabel(k, input.msg)} `)
        const cnt = el('span', '', '0')
        cnt.dataset.flowStationCount = '1'
        appendAll(item, dot, lbl, cnt)
        item.addEventListener('click', () => this.setScope('station', k))
        calm.appendChild(item)
      }
      this.flowRow2HostEl.replaceChildren(calm)
    } else {
      const r2 = el('div', 'bf-flow-row2')
      r2.dataset.flowRow = 'detour'
      appendAll(r2, 
        this.makeStationEl('needs_you', buckets.needs_you, stationCounts.needs_you, isMed ? 2 : 3, true, input),
        this.makeStationEl('waiting', buckets.waiting, stationCounts.waiting, isMed ? 2 : 3, true, input),
        this.makeStationEl('error', buckets.error, stationCounts.error, 2, true, input)
      )
      this.flowRow2HostEl.replaceChildren(r2)
    }

    // Narrow (<620px, tested down to 340px) 2-Row Compact Flow Bar + In-place Avatar Tray
    const r1 = el('div', 'bf-fn-r1')
    const mkNarrowPill = (k: FlowStationKey, cnt: number): HTMLButtonElement => {
      const p = el(
        'button',
        `bf-fn-pill${this.scope.kind === 'station' && this.scope.value === k ? ' is-active' : ''}`
      )
      p.type = 'button'
      p.dataset.flowStation = k
      p.dataset.flowCount = String(cnt)
      p.style.setProperty('--p-c', `var(--uf-${STATION_META[k].tone})`)
      p.style.setProperty('--p-bg', `var(--uf-${STATION_META[k].tone}-bg)`)
      p.style.setProperty('--p-fg', `var(--uf-${STATION_META[k].tone}-fg)`)
      p.setAttribute('aria-label', `${getStationLabel(k, input.msg)} ${cnt}`)
      const ic = el('span', 'bf-fn-ic')
      ic.style.color = `var(--uf-${STATION_META[k].tone})`
      ic.appendChild(createFlowStatusGeoSvg(k, 'bf-fn-geo'))
      appendAll(p, ic, el('span', '', String(cnt)))
      p.addEventListener('click', () => this.setScope('station', k))
      return p
    }
    const mkArrow = () => el('span', 'bf-fn-arrow', '→')
    appendAll(r1, 
      mkNarrowPill('planned', stationCounts.planned),
      mkArrow(),
      mkNarrowPill('running', stationCounts.running),
      mkArrow(),
      mkNarrowPill('done', stationCounts.done),
      el('span', 'bf-fn-div'),
      mkNarrowPill('idle', stationCounts.idle)
    )

    const narrowChildren: HTMLElement[] = [r1]
    if (!allDetoursCalm) {
      const r2n = el('div', 'bf-fn-r2')
      r2n.appendChild(el('span', 'bf-fn-arrow', '↳'))
      for (const k of ['needs_you', 'waiting', 'error'] as const) {
        if (stationCounts[k] > 0 || buckets[k].length > 0) {
          r2n.appendChild(mkNarrowPill(k, stationCounts[k]))
        }
      }
      narrowChildren.push(r2n)
    }

    if (
      this.narrowTrayStation &&
      buckets[this.narrowTrayStation] &&
      buckets[this.narrowTrayStation].length > 0
    ) {
      const tray = el('div', 'bf-fn-tray')
      tray.dataset.flowNarrowTray = this.narrowTrayStation
      const list = el('div', 'bf-fn-tray-list')
      for (const bot of buckets[this.narrowTrayStation]) {
        list.appendChild(this.makeToken(bot, this.narrowTrayStation, false, input.msg))
      }
      const closeBtn = el('button', 'bf-fn-tray-close', '▴')
      closeBtn.type = 'button'
      closeBtn.setAttribute('aria-label', input.msg.kanbanDoneCollapse)
      closeBtn.addEventListener('click', () => {
        this.narrowTrayStation = null
        this.renderCurrent()
      })
      appendAll(tray, list, closeBtn)
      narrowChildren.push(tray)
    }

    this.flowNarrowEl.replaceChildren(...narrowChildren)
  }

  private drawCncGrooves(bots: readonly FleetBotNode[]): void {
    const wr = this.flowWideEl.getBoundingClientRect()
    const w = wr.width >= 20 ? wr.width : Math.max(620, this.lastInput?.width ?? 960)
    const h = wr.height >= 20 ? wr.height : 240

    const measureStation = (key: FlowStationKey, selectorPrefix = '') => {
      const node = this.flowWideEl.querySelector<HTMLElement>(
        `${selectorPrefix}[data-flow-station="${key}"]`
      )
      if (!node) return null
      const r = node.getBoundingClientRect()
      return {
        l: r.left - wr.left,
        r: r.right - wr.left,
        t: r.top - wr.top,
        b: r.bottom - wr.top,
        cx: (r.left + r.right) / 2 - wr.left,
        cy: (r.top + r.bottom) / 2 - wr.top
      }
    }

    const hasDetourRow = this.flowWideEl.querySelector('.bf-flow-row2') !== null
    let pl = measureStation('planned', '.bf-flow-row1 ')
    let wk = measureStation('running', '.bf-flow-row1 ')
    let dn = measureStation('done', '.bf-flow-row1 ')
    let ny = hasDetourRow ? measureStation('needs_you', '.bf-flow-row2 ') : null
    let wt = hasDetourRow ? measureStation('waiting', '.bf-flow-row2 ') : null
    let er = hasDetourRow ? measureStation('error', '.bf-flow-row2 ') : null

    // Fallback proportional coordinates when layout rects are uncomputed (e.g. non-layout test DOM)
    const unlaidOut =
      !pl || !wk || !dn || (pl.l === wk.l && wk.l === dn.l && pl.t === wk.t)
    if (unlaidOut) {
      const y1 = Math.round(h * 0.28)
      const y2 = Math.round(h * 0.74)
      pl = { l: 24, r: 156, t: y1 - 32, b: y1 + 32, cx: 90, cy: y1 }
      wk = { l: Math.round(w * 0.34), r: Math.round(w * 0.52), t: y1 - 32, b: y1 + 32, cx: Math.round(w * 0.43), cy: y1 }
      dn = { l: Math.round(w * 0.62), r: Math.round(w * 0.76), t: y1 - 32, b: y1 + 32, cx: Math.round(w * 0.69), cy: y1 }
      if (hasDetourRow) {
        ny = { l: Math.round(w * 0.16), r: Math.round(w * 0.34), t: y2 - 30, b: y2 + 30, cx: Math.round(w * 0.25), cy: y2 }
        wt = { l: Math.round(w * 0.37), r: Math.round(w * 0.50), t: y2 - 30, b: y2 + 30, cx: Math.round(w * 0.435), cy: y2 }
        er = { l: Math.round(w * 0.53), r: Math.round(w * 0.66), t: y2 - 30, b: y2 + 30, cx: Math.round(w * 0.595), cy: y2 }
      }
    }

    if (!pl || !wk || !dn) return

    const paths: Array<{ id: string; d: string; tone: FlowTone; dash: string }> = [
      { id: 'planned->running', d: `M ${pl.r + 1} ${pl.cy} L ${wk.l - 2} ${wk.cy}`, tone: 'work', dash: '' },
      { id: 'running->done', d: `M ${wk.r + 1} ${wk.cy} L ${dn.l - 2} ${dn.cy}`, tone: 'done', dash: 'd-done' }
    ]

    if (ny && wt && er) {
      const gapY = Math.max(12, ny.t - wk.b)
      const c1 = Math.max(10, gapY * 0.56)
      const c2 = Math.max(10, gapY * 0.44)
      const laneSep = gapY > 28 ? 16 : 9
      paths.push(
        {
          id: 'running->needs_you',
          d: `M ${wk.cx - 22} ${wk.b + 1} C ${wk.cx - 22} ${wk.b + c1}, ${ny.cx - laneSep / 2} ${ny.t - c2}, ${ny.cx - laneSep / 2} ${ny.t - 1}`,
          tone: 'ny',
          dash: 'd-ny'
        },
        {
          id: 'needs_you->running',
          d: `M ${ny.cx + laneSep} ${ny.t - 1} C ${ny.cx + laneSep} ${ny.t - c2}, ${wk.cx - 6} ${wk.b + c1}, ${wk.cx - 6} ${wk.b + 1}`,
          tone: 'work',
          dash: ''
        },
        {
          id: 'running->waiting',
          d: `M ${wk.cx + 4} ${wk.b + 1} C ${wk.cx + 4} ${wk.b + c1}, ${wt.cx} ${wt.t - c2}, ${wt.cx} ${wt.t - 1}`,
          tone: 'wait',
          dash: 'd-wait'
        },
        {
          id: 'running->error',
          d: `M ${wk.cx + 22} ${wk.b + 1} C ${wk.cx + 22} ${wk.b + c1}, ${er.cx} ${er.t - c2}, ${er.cx} ${er.t - 1}`,
          tone: 'err',
          dash: 'd-err'
        }
      )
    }

    this.flowSvgEl.setAttribute('viewBox', `0 0 ${w} ${h}`)
    const frag = document.createDocumentFragment()
    const anyDispatched = this.hasAnyDispatchedNeedsYou(bots)

    for (const p of paths) {
      const lip = svgEl('path')
      lip.setAttribute('d', p.d)
      lip.setAttribute('class', 'cnc-lip')
      lip.setAttribute('transform', 'translate(0, 1.1)')

      const top = svgEl('path')
      top.setAttribute('d', p.d)
      top.setAttribute('class', 'cnc-top')
      top.setAttribute('transform', 'translate(0, -0.8)')

      const core = svgEl('path')
      core.setAttribute('d', p.d)
      core.setAttribute('class', p.dash ? `cnc-core ${p.dash}` : 'cnc-core')

      appendAll(frag, lip, top, core)

      if (p.id === 'needs_you->running') {
        const ret = svgEl('path')
        ret.setAttribute('d', p.d)
        ret.setAttribute('class', `cnc-return-glow${anyDispatched ? ' is-on' : ''}`)
        ret.setAttribute('data-flow-return-active', anyDispatched ? 'true' : 'false')
        frag.appendChild(ret)
      }

      const firing = this.activePulseEdgeIds.has(p.id)
      const tail = svgEl('path')
      tail.setAttribute('d', p.d)
      tail.setAttribute('pathLength', '100')
      tail.setAttribute('data-flow-edge-tail', p.id)
      tail.setAttribute('class', `cnc-packet-tail${firing ? ' is-firing' : ''}`)
      tail.setAttribute('stroke', `var(--uf-${p.tone})`)
      if (firing) tail.setAttribute('data-flow-pulse', 'firing')

      const head = svgEl('path')
      head.setAttribute('d', p.d)
      head.setAttribute('pathLength', '100')
      head.setAttribute('data-flow-edge-head', p.id)
      head.setAttribute('class', `cnc-packet-head${firing ? ' is-firing' : ''}`)
      if (firing) head.setAttribute('data-flow-pulse', 'firing')

      appendAll(frag, tail, head)
    }

    // Main horizontal spine directional chevrons
    for (const [mx, my] of [
      [(pl.r + wk.l) / 2, wk.cy],
      [(wk.r + dn.l) / 2, dn.cy]
    ]) {
      const tri = svgEl('path')
      tri.setAttribute('d', `M ${mx - 3.5} ${my - 4} L ${mx + 4.5} ${my} L ${mx - 3.5} ${my + 4} Z`)
      tri.setAttribute('fill', 'var(--uf-muted)')
      tri.setAttribute('opacity', '0.78')
      frag.appendChild(tri)
    }

    // Detour entry & return directional micro-chevrons
    if (ny && wt && er && ny.t - wk.b > 22) {
      const laneSep = 16
      const addDownChev = (x: number, y: number, fill: string) => {
        const tri = svgEl('path')
        tri.setAttribute('d', `M ${x - 3.5} ${y - 6} L ${x + 3.5} ${y - 6} L ${x} ${y - 1.5} Z`)
        tri.setAttribute('fill', fill)
        tri.setAttribute('opacity', '0.82')
        frag.appendChild(tri)
      }
      addDownChev(ny.cx - laneSep / 2, ny.t, 'var(--uf-ny)')
      addDownChev(wt.cx, wt.t, 'var(--uf-wait)')
      addDownChev(er.cx, er.t, 'var(--uf-err)')

      const up = svgEl('path')
      const ux = wk.cx - 6
      const uy = wk.b + 2
      up.setAttribute('d', `M ${ux - 3.2} ${uy + 5.5} L ${ux + 3.2} ${uy + 5.5} L ${ux} ${uy + 1} Z`)
      up.setAttribute('fill', anyDispatched ? 'var(--uf-work)' : 'var(--uf-muted)')
      up.setAttribute('opacity', anyDispatched ? '1' : '0.68')
      frag.appendChild(up)
    }

    this.flowSvgEl.replaceChildren(frag)
  }

  private updateSeamDetent(bots: readonly FleetBotNode[]): void {
    if (this.scope.kind === 'all' || !this.scope.value) {
      this.detentEl.classList.remove('is-on')
      this.detentEl.dataset.active = 'false'
      return
    }

    const isNarrow = (this.lastInput?.width ?? 960) < 620
    const searchScope = isNarrow ? this.flowNarrowEl : this.flowWideEl
    let targetEl: HTMLElement | null = null
    let tone: FlowTone = 'work'

    if (this.scope.kind === 'station') {
      const key = this.scope.value as FlowStationKey
      targetEl = searchScope.querySelector<HTMLElement>(`[data-flow-station="${key}"]`)
      tone = STATION_META[key]?.tone ?? 'work'
    } else if (this.scope.kind === 'bot') {
      const botId = this.scope.value
      const bot = bots.find((b) => b.id === botId)
      const sk = bot ? mapBotStateToStation(bot.state) : 'running'
      tone = STATION_META[sk].tone
      targetEl =
        searchScope.querySelector<HTMLElement>(`[data-flow-bot-id="${botId}"]`) ??
        searchScope.querySelector<HTMLElement>(`[data-flow-station="${sk}"]`)
    }

    if (!targetEl) {
      this.detentEl.classList.remove('is-on')
      this.detentEl.dataset.active = 'false'
      return
    }

    const dr = this.flowDeckEl.getBoundingClientRect()
    const tr = targetEl.getBoundingClientRect()
    const deckW = dr.width > 0 ? dr.width : (this.lastInput?.width ?? 960)
    const rawCx = (tr.left + tr.right) / 2 - dr.left
    const cx = Number.isFinite(rawCx) && rawCx > 0
      ? Math.max(20, Math.min(deckW - 20, rawCx))
      : Math.round(deckW / 2)

    this.detentEl.style.left = `${cx}px`
    this.detentEl.style.setProperty('--detent-c', `var(--uf-${tone})`)
    this.detentEl.classList.add('is-on')
    this.detentEl.dataset.active = 'true'
  }

  private fireFlowPacket(from: FlowStationKey, to: FlowStationKey): void {
    const id = `${from}->${to}`
    const prevTimer = this.pulseTimers.get(id)
    if (prevTimer) clearTimeout(prevTimer)

    this.activePulseEdgeIds.add(id)
    const tail = this.flowSvgEl.querySelector<SVGElement>(`[data-flow-edge-tail="${id}"]`)
    const head = this.flowSvgEl.querySelector<SVGElement>(`[data-flow-edge-head="${id}"]`)
    if (tail && head) {
      tail.classList.add('is-firing')
      head.classList.add('is-firing')
      tail.setAttribute('data-flow-pulse', 'firing')
      head.setAttribute('data-flow-pulse', 'firing')
    }

    const clearTimer = setTimeout(() => {
      this.pulseTimers.delete(id)
      this.activePulseEdgeIds.delete(id)
      const liveTail = this.flowSvgEl.querySelector<SVGElement>(`[data-flow-edge-tail="${id}"]`)
      const liveHead = this.flowSvgEl.querySelector<SVGElement>(`[data-flow-edge-head="${id}"]`)
      liveTail?.classList.remove('is-firing')
      liveHead?.classList.remove('is-firing')
      liveTail?.removeAttribute('data-flow-pulse')
      liveHead?.removeAttribute('data-flow-pulse')
    }, PULSE_DURATION_MS)
    this.pulseTimers.set(id, clearTimer)

    const targetStation = this.flowWideEl.querySelector<HTMLElement>(`[data-flow-station="${to}"]`)
    if (targetStation) {
      const echoStart = setTimeout(() => {
        targetStation.classList.add('is-echo')
        const echoEnd = setTimeout(() => {
          targetStation.classList.remove('is-echo')
        }, ECHO_DURATION_MS)
        this.echoTimers.push(echoEnd)
      }, ECHO_DELAY_MS)
      this.echoTimers.push(echoStart)
    }
  }

  private buildUnifiedTaskRows(bots: readonly FleetBotNode[], msg: UiMessages): UnifiedTaskRow[] {
    const rows: UnifiedTaskRow[] = []
    const peerStateByBotId = new Map<string, BotState>(bots.map((b) => [b.id, b.state]))
    const automations = this.kanbanData?.automations ?? []

    for (const bot of bots) {
      const botData = this.kanbanData?.bots[bot.id] ?? null
      const effectiveBotData =
        botData ??
        (bot.needsYouItems.length > 0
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

      const columns = buildBotKanbanColumns({
        bot,
        botData: effectiveBotData,
        automations,
        doneItems: [],
        peerStateByBotId
      })

      // Outbound pending peerEdges that were not matched to a specific item by dispatchRefs/chatId
      const attachedPeerKeys = new Set<string>()
      for (const card of columns.active) {
        for (const pe of card.attachedPeerEdges) {
          attachedPeerKeys.add(`${pe.peerBotId}::${pe.targetChatId ?? ''}::${pe.topicShort}`)
        }
      }
      const unmatchedOutboundPeers = bot.peerEdges.filter(
        (e) =>
          e.direction === 'outbound' &&
          e.kind === 'pending' &&
          !attachedPeerKeys.has(`${e.peerBotId}::${e.targetChatId ?? ''}::${e.topicShort}`)
      )

      const primaryActiveItemIndex = columns.active.findIndex(
        (c) => c.origin === 'item' && (c.tier === 'running' || c.tier === 'waiting')
      )

      columns.active.forEach((card, idx) => {
        const tier = card.tier ?? 'running'
        const peers: FleetPeerEdge[] = [...card.attachedPeerEdges]
        if (idx === primaryActiveItemIndex && unmatchedOutboundPeers.length > 0) {
          peers.push(...unmatchedOutboundPeers)
        }
        const workers: FleetWorkerNode[] = [...card.attachedWorkers]
        if (card.worker) workers.push(card.worker)

        let nyItem: FleetNeedsYouItem | null = null
        if (tier === 'needs_you') {
          nyItem =
            bot.needsYouItems.find(
              (ny) =>
                (card.item && ny.uid === card.item.uid) ||
                (card.item?.number != null && ny.number === card.item.number)
            ) ??
            (card.item
              ? {
                  uid: card.item.uid,
                  number: card.item.number,
                  title: card.item.title,
                  question: card.item.question,
                  chatId: card.item.chatId,
                  chatKind: card.item.chatKind,
                  prLink: card.item.prLink
                }
              : null)
        }

        const workerSub = formatWorkerSubtitle(workers[0])
        const subtitle =
          card.item?.waitText ??
          (tier === 'waiting' ? bot.waitingLabel : null) ??
          workerSub
        const subtitleTitle = workers[0]?.branch?.trim() || workers[0]?.repo?.trim() || null

        rows.push({
          id: `${bot.id}:${card.id}`,
          tier,
          originBot: bot,
          title: card.title,
          subtitle,
          subtitleTitle,
          needsYouItem: nyItem,
          card,
          peerHolders: peers,
          workers,
          crossBot: peers.some((p) => p.peerBotId !== bot.id)
        })
      })

      // Include unattributed active cards (workers or peer waits if not already absorbed above)
      for (const card of columns.unattributed) {
        if (
          card.origin === 'synthetic_peer_wait' &&
          primaryActiveItemIndex >= 0 &&
          unmatchedOutboundPeers.length > 0
        ) {
          continue
        }
        const tier = card.tier ?? 'waiting'
        const peers = card.peerEdge ? [card.peerEdge] : []
        const workers = card.worker ? [card.worker] : []
        const workerSub = formatWorkerSubtitle(workers[0])
        rows.push({
          id: `${bot.id}:${card.id}`,
          tier,
          originBot: bot,
          title: card.title,
          subtitle: card.peerEdge?.topicShort ?? workerSub,
          subtitleTitle: workers[0]?.branch?.trim() || workers[0]?.repo?.trim() || null,
          needsYouItem: null,
          card,
          peerHolders: peers,
          workers,
          crossBot: peers.some((p) => p.peerBotId !== bot.id)
        })
      }

      // Error / Waiting synthetic fallback when bot is in error/waiting without kanban items
      if (
        (bot.state === 'error' || bot.state === 'waiting') &&
        columns.active.length === 0 &&
        columns.unattributed.length === 0
      ) {
        const outboundPeers = bot.peerEdges.filter(
          (e) => e.direction === 'outbound' && e.kind === 'pending'
        )
        rows.push({
          id: `${bot.id}:state:${bot.state}`,
          tier: bot.state === 'error' ? 'error' : 'waiting',
          originBot: bot,
          title: bot.waitingLabel || bot.name,
          subtitle: bot.specialty || null,
          subtitleTitle: null,
          needsYouItem: null,
          card: null,
          peerHolders: outboundPeers,
          workers: [],
          crossBot: outboundPeers.some((p) => p.peerBotId !== bot.id)
        })
      }

      // Planned cards
      for (const card of columns.planned) {
        const rawSchedule = card.automation?.scheduleLabel?.trim() || null
        const humanSchedule = card.automation
          ? formatAutomationScheduleLabel(card.automation.kind, rawSchedule ?? '', msg)
          : null
        rows.push({
          id: `${bot.id}:${card.id}`,
          tier: 'planned',
          originBot: bot,
          title: card.title,
          subtitle: humanSchedule,
          subtitleTitle: rawSchedule,
          needsYouItem: null,
          card,
          peerHolders: [],
          workers: [],
          crossBot: false
        })
      }
      if (bot.state === 'planned' && columns.planned.length === 0) {
        rows.push({
          id: `${bot.id}:planned:fallback`,
          tier: 'planned',
          originBot: bot,
          title: bot.name,
          subtitle: bot.specialty || null,
          subtitleTitle: null,
          needsYouItem: null,
          card: null,
          peerHolders: [],
          workers: [],
          crossBot: false
        })
      }
    }

    const tierRank: Record<UnifiedTaskRow['tier'], number> = {
      needs_you: 0,
      error: 1,
      running: 2,
      waiting: 3,
      planned: 4
    }
    rows.sort((a, b) => tierRank[a.tier] - tierRank[b.tier])
    return rows
  }

  private renderListPane(
    buckets: Record<FlowStationKey, FleetBotNode[]>,
    taskRows: readonly UnifiedTaskRow[],
    input: UnifiedFlowStageUpdateInput
  ): void {
    const { msg, locale } = input
    const unreadCompletionsCount = input.recentCompletions.filter((c) => c.readAt === null).length

    // 1. Sticky List Header Bar (ZERO second segmented tab bar)
    const bar = el('div', 'bf-list-bar')
    bar.dataset.flowListBar = '1'

    const activeTotal = taskRows.filter((r) => r.tier !== 'planned').length
    if (this.scope.kind === 'all') {
      bar.appendChild(el('span', 'bf-list-title', msg.flowScopeAllActive(activeTotal)))
    } else if (this.scope.kind === 'station' && this.scope.value) {
      const sk = this.scope.value as FlowStationKey
      const meta = STATION_META[sk]
      const chip = el('span', 'bf-scope-pill')
      const glyph = el('span', 'bf-scope-ic')
      glyph.style.color = `var(--uf-${meta.tone})`
      glyph.appendChild(createFlowStatusGeoSvg(sk, 'bf-scope-geo'))
      const lbl = el('span', '', getStationLabel(sk, msg))
      const clearBtn = el('button', 'bf-scope-x', '×')
      clearBtn.type = 'button'
      clearBtn.dataset.flowScopeClear = '1'
      clearBtn.setAttribute('aria-label', msg.flowScopeClearAriaLabel)
      clearBtn.addEventListener('click', () => this.setScope('all', null))
      appendAll(chip, glyph, lbl, clearBtn)
      bar.appendChild(chip)
    } else if (this.scope.kind === 'bot' && this.scope.value) {
      const bot = input.bots.find((b) => b.id === this.scope.value)
      if (bot) {
        const sk = mapBotStateToStation(bot.state)
        const chip = el('span', 'bf-scope-pill')
        const av = el('span', 'bf-scope-av')
        av.dataset.avatarBot = bot.id
        this.cb.populateAvatarSlot(av, bot)
        const nameEl = el('span', '', bot.name)
        const stEl = el('span', 'bf-scope-state', getStationLabel(sk, msg))
        stEl.style.color = `var(--uf-${STATION_META[sk].tone}-fg)`
        const clearBtn = el('button', 'bf-scope-x', '×')
        clearBtn.type = 'button'
        clearBtn.dataset.flowScopeClear = '1'
        clearBtn.setAttribute('aria-label', msg.flowScopeClearAriaLabel)
        clearBtn.addEventListener('click', () => this.setScope('all', null))
        appendAll(chip, av, nameEl, stEl, clearBtn)
        bar.appendChild(chip)
      }
    }

    const tools = el('div', 'bf-list-tools')
    if (this.scope.kind === 'bot' && this.scope.value) {
      const bot = input.bots.find((b) => b.id === this.scope.value)
      if (bot) {
        const chatBtn = el('button', 'bf-btn-sm', `+ ${msg.stateSheetOpenChat}`)
        chatBtn.type = 'button'
        chatBtn.dataset.flowOpenChat = bot.id
        chatBtn.addEventListener('click', () => this.cb.onFocusBot(bot))

        const idleChatsCount = this.idleChatsCountByBotId.get(bot.id) ?? 0
        if (idleChatsCount > 0) {
          const idleBtn = el(
            'button',
            'bf-btn-sm bf-tabular-nums',
            msg.flowIdleChatsBtn(idleChatsCount)
          )
          idleBtn.type = 'button'
          idleBtn.dataset.flowIdleChats = '1'
          idleBtn.addEventListener('click', () =>
            this.cb.onOpenBotDetail(bot, idleBtn, { initialTab: 'chats' })
          )
          tools.appendChild(idleBtn)
        }

        const detBtn = el('button', 'bf-btn-sm', `❐ ${msg.flowDetailBtn}`)
        detBtn.type = 'button'
        detBtn.dataset.flowOpenDetail = bot.id
        detBtn.addEventListener('click', () => this.cb.onOpenBotDetail(bot, detBtn))

        appendAll(tools, chatBtn, detBtn)
      }
    } else if (this.scope.kind === 'station' && this.scope.value === 'done') {
      if (unreadCompletionsCount > 0) {
        const markBtn = el('button', 'bf-btn-sm', `✓✓ ${msg.receiptMarkAllRead}`)
        markBtn.type = 'button'
        markBtn.dataset.flowMarkAllRead = '1'
        markBtn.addEventListener('click', () => this.cb.onMarkAllCompletionsRead())
        tools.appendChild(markBtn)
      }
    } else if (!(this.scope.kind === 'station' && this.scope.value === 'idle')) {
      const cbBtn = el(
        'button',
        `bf-btn-sm${this.crossBotOnly ? ' is-on' : ''}`,
        msg.kanbanFilterCrossBot
      )
      cbBtn.type = 'button'
      cbBtn.dataset.flowCrossBotFilter = '1'
      cbBtn.setAttribute('aria-pressed', String(this.crossBotOnly))
      cbBtn.addEventListener('click', () => {
        this.crossBotOnly = !this.crossBotOnly
        this.renderCurrent()
      })
      tools.appendChild(cbBtn)
    }
    bar.appendChild(tools)

    const body = el('div', 'bf-list-body')

    // Mode A: Idle Standby Ready Index (sorted descending by 24h completions)
    if (this.scope.kind === 'station' && this.scope.value === 'idle') {
      body.appendChild(this.buildIdleStandbyIndex(buckets.idle, input))
      this.listPaneEl.replaceChildren(bar, body)
      return
    }

    // Mode B: Done Completed Deliveries (just_finished pinned on top; retained after 30s TTL)
    if (this.scope.kind === 'station' && this.scope.value === 'done') {
      body.appendChild(this.buildDoneList(buckets.done, input))
      this.listPaneEl.replaceChildren(bar, body)
      return
    }

    // Mode C: Filtered Active / Planned / Focused-Bot Catalog
    const filtered = taskRows.filter((row) => {
      if (this.crossBotOnly && !row.crossBot) return false
      if (this.scope.kind === 'all') return row.tier !== 'planned'
      if (this.scope.kind === 'station') return row.tier === this.scope.value
      if (this.scope.kind === 'bot' && this.scope.value) {
        const targetId = this.scope.value
        return (
          row.originBot.id === targetId ||
          row.peerHolders.some((edge) => edge.peerBotId === targetId)
        )
      }
      return true
    })

    // C1. Urgent Needs-You Inline Reply Cards (shared NeedsYouReplyPanel, zero sm-sheet)
    const urgents = filtered.filter((r) => r.tier === 'needs_you')
    for (const row of urgents) {
      body.appendChild(this.buildUrgentReplyCard(row, msg))
    }

    if (this.scope.kind === 'station' && this.scope.value === 'needs_you' && urgents.length === 0) {
      const okBar = el('div', 'bf-done-bar')
      const okLbl = el('span', 'bf-done-bar-title', `✓ ${msg.flowAllNeedsYouReplied}`)
      okLbl.style.color = 'var(--uf-done)'
      const resetBtn = el('button', 'bf-btn-sm is-on', msg.showAllFilterBtn)
      resetBtn.type = 'button'
      resetBtn.addEventListener('click', () => this.setScope('all', null))
      appendAll(okBar, okLbl, el('span', 'bf-done-bar-spacer'), resetBtn)
      body.appendChild(okBar)
    }

    // C2. 3-Track Swiss Catalog Table
    const normals = filtered.filter((r) => r.tier !== 'needs_you')
    if (normals.length > 0) {
      body.appendChild(this.buildSwissTaskTable(normals, input))
    } else if (urgents.length === 0 && !(this.scope.kind === 'station' && this.scope.value === 'needs_you')) {
      body.appendChild(el('div', 'bf-uf-empty', msg.kanbanNoFilterMatches))
    }

    // C3. Collapsible Done Bar in `all` scope with built-in Mark-All-Read
    if (this.scope.kind === 'all' && input.recentCompletions.length > 0) {
      const doneBar = el('div', 'bf-done-bar')
      doneBar.dataset.flowDoneBar = '1'
      const toggleBtn = el('button', 'bf-done-bar-toggle')
      toggleBtn.type = 'button'
      toggleBtn.setAttribute('aria-expanded', String(!this.doneCollapsed))
      const chev = el('span', 'bf-done-bar-chev', this.doneCollapsed ? '▸' : '▾')
      chev.setAttribute('aria-hidden', 'true')
      const doneIc = el('span', 'bf-done-bar-ic')
      doneIc.style.color = 'var(--uf-done)'
      doneIc.appendChild(createFlowStatusGeoSvg('done', 'bf-done-geo'))
      const title = el(
        'span',
        'bf-done-bar-title',
        `${msg.kanbanColDone} · ${input.recentCompletions.length}`
      )
      appendAll(toggleBtn, chev, doneIc, title)
      if (unreadCompletionsCount > 0) {
        toggleBtn.appendChild(
          el('span', 'bf-st-unread-dot', msg.kanbanDoneUnreadBadge(unreadCompletionsCount))
        )
      }
      toggleBtn.addEventListener('click', () => {
        this.doneCollapsed = !this.doneCollapsed
        this.renderCurrent()
      })
      doneBar.appendChild(toggleBtn)
      if (unreadCompletionsCount > 0) {
        const markBtn = el('button', 'bf-btn-sm', `✓✓ ${msg.receiptMarkAllRead}`)
        markBtn.type = 'button'
        markBtn.dataset.flowMarkAllRead = '1'
        markBtn.addEventListener('click', (e) => {
          e.stopPropagation()
          this.cb.onMarkAllCompletionsRead()
        })
        doneBar.appendChild(markBtn)
      }
      body.appendChild(doneBar)

      if (!this.doneCollapsed) {
        body.appendChild(this.buildDoneList(buckets.done, input))
      }
    }

    this.listPaneEl.replaceChildren(bar, body)
    void locale
  }

  private buildUrgentReplyCard(row: UnifiedTaskRow, msg: UiMessages): HTMLElement {
    const bot = row.originBot
    const item = row.needsYouItem
    const isDispatched =
      item && item.number !== null && this.cb.nyReplyStore
        ? this.cb.nyReplyStore.isDispatched(bot.id, item.number)
        : false

    const card = el('div', `bf-urgent-card${isDispatched ? ' is-dispatched' : ''}`)
    card.dataset.flowUrgentCard = bot.id
    if (item && item.number !== null) {
      card.dataset.flowUrgentItem = String(item.number)
    }
    card.dataset.dispatched = isDispatched ? 'true' : 'false'

    const top = el('div', 'bf-uc-top')
    const badge = createEntityBadgeEl(resolveTaskRowEntity(row), 'needs_you', msg, row.subtitleTitle)
    const av = el('span', 'bf-uc-av')
    av.dataset.avatarBot = bot.id
    this.cb.populateAvatarSlot(av, bot)

    const qText = (item?.question?.trim() || row.title || bot.name).trim()
    const qEl = el('span', 'bf-uc-q', qText)

    const meta = el('span', 'bf-uc-meta')
    meta.appendChild(el('span', '', bot.name))
    if (bot.state === 'running_needs_you') {
      meta.appendChild(el('span', 'bf-uc-tag', msg.stateSheetRunningNeedsYou))
    }
    if (bot.paused) {
      meta.appendChild(el('span', 'bf-uc-tag', msg.badgePaused))
    }
    appendAll(top, badge, av, qEl, meta)
    card.appendChild(top)

    if (item && item.number !== null && this.cb.nyReplyStore) {
      const ref: NeedsYouReplyItemRef = {
        botId: bot.id,
        itemNumber: item.number,
        itemUid: item.uid,
        title: item.title,
        question: item.question,
        chatId: item.chatId
      }
      const existing = this.cb.nyReplyStore.getEntry(bot.id, item.number)
      if (!existing || existing.phase === 'collapsed') {
        this.cb.nyReplyStore.openItem('flow', ref)
      }
      const panel = this.cb.nyReplyStore.getOrCreatePanel('flow', ref, msg, {
        showHeader: false,
        showNativeJumpInFooter: true
      })
      card.appendChild(panel.el)
    } else {
      const openBtn = el('button', 'bf-btn-sm', msg.nyReplyOpenNativeChat)
      openBtn.type = 'button'
      openBtn.addEventListener('click', () => {
        this.cb.onFocusNeedsYou(bot.id, item?.uid, item?.chatId)
      })
      card.appendChild(openBtn)
    }

    return card
  }

  private triggerRowPrimaryJump(row: UnifiedTaskRow): void {
    if (row.workers.length > 0) {
      this.cb.onFocusWorker(row.originBot.id, row.workers[0].id)
      return
    }
    if (row.peerHolders.length > 0) {
      const edge = row.peerHolders[0]
      this.cb.onFocusPeerCollab(edge.peerBotId, edge.targetChatId, edge.topicShort)
      return
    }
    const dedicatedChatId = row.card?.item?.chatId?.trim() || null
    if (dedicatedChatId && this.cb.onFocusBotChat) {
      this.cb.onFocusBotChat(row.originBot.id, dedicatedChatId)
      return
    }
    this.cb.onFocusBot(row.originBot)
  }

  private buildSwissTaskTable(
    rows: readonly UnifiedTaskRow[],
    input: UnifiedFlowStageUpdateInput
  ): HTMLElement {
    const { msg } = input
    const tbl = el('div', 'bf-swiss-tbl')

    const head = el('div', 'bf-t-head')
    appendAll(head, 
      el('span', '', msg.kanbanColTask),
      el('span', '', msg.kanbanColInitiator),
      el('span', 'bf-t-head-right', msg.kanbanColHolder)
    )
    tbl.appendChild(head)

    const grouped = new Map<TaskListGroupKey, UnifiedTaskRow[]>()
    for (const key of TASK_LIST_GROUP_ORDER) grouped.set(key, [])
    for (const row of rows) {
      grouped.get(resolveTaskRowGroupKey(row))!.push(row)
    }

    const nonEmptyGroups = TASK_LIST_GROUP_ORDER
      .map((key) => ({ key, rows: grouped.get(key)! }))
      .filter((g) => g.rows.length > 0)

    const showGroupHeaders = this.scope.kind !== 'station' || nonEmptyGroups.length >= 2

    for (const group of nonEmptyGroups) {
      if (showGroupHeaders) {
        const tone = getGroupHeaderTone(group.key)
        const hd = el('div', `bf-list-group-hd t-${tone}`)
        hd.dataset.group = group.key
        const geoWrap = el(
          'span',
          group.key === 'running' ? 'bf-group-geo-wrap is-heartbeat' : 'bf-group-geo-wrap'
        )
        geoWrap.appendChild(createFlowStatusGeoSvg(group.key, 'bf-group-geo'))
        const nameEl = el('span', 'bf-list-group-name', getGroupHeaderLabel(group.key, msg))
        const sepEl = el('span', 'bf-list-group-sep', '·')
        sepEl.setAttribute('aria-hidden', 'true')
        const cntEl = el('span', 'bf-list-group-count', String(group.rows.length))
        appendAll(hd, geoWrap, nameEl, sepEl, cntEl)
        tbl.appendChild(hd)
      }

      for (const row of group.rows) {
        const tr = el('div', 'bf-t-row is-clickable')
        tr.dataset.flowTaskRow = row.id
        tr.setAttribute('role', 'button')
        tr.tabIndex = 0

        const taskCol = el('div', 'bf-t-task')
        const entity = resolveTaskRowEntity(row)
        const visualState = resolveTaskRowVisualState(row)
        const badge = createEntityBadgeEl(entity, visualState, msg, row.subtitleTitle)

        const textCol = el('div', 'bf-t-text')
        textCol.appendChild(el('div', 'bf-t-name', row.title))
        const isHeldByFocusedBot =
          this.scope.kind === 'bot' &&
          this.scope.value !== null &&
          row.originBot.id !== this.scope.value
        const subParts: string[] = []
        if (isHeldByFocusedBot) {
          subParts.push(`${msg.kanbanColInitiator}: ${row.originBot.name}`)
        }
        if (row.subtitle) {
          subParts.push(row.subtitle)
        }
        if (subParts.length > 0) {
          const subEl = el('div', 'bf-t-sub', subParts.join(' · '))
          if (row.subtitleTitle) {
            subEl.title = row.subtitleTitle
          }
          textCol.appendChild(subEl)
        }
        appendAll(taskCol, badge, textCol)

        const originCol = el('div', 'bf-t-origin')
        const originBtn = el('button', 'bf-origin-link', row.originBot.name)
        originBtn.type = 'button'
        originBtn.dataset.flowOriginFilter = row.originBot.id
        originBtn.title = row.originBot.name
        originBtn.addEventListener('click', (e) => {
          e.stopPropagation()
          this.setScope('bot', row.originBot.id)
        })
        originCol.appendChild(originBtn)

        const ballCol = el('div', 'bf-t-ball')
        if (row.peerHolders.length > 0) {
          for (const edge of row.peerHolders.slice(0, 2)) {
            const jBtn = el('button', 'bf-ball-btn', `${edge.peerBotName} ↗`)
            jBtn.type = 'button'
            jBtn.dataset.flowHolderJump = edge.peerBotId
            jBtn.addEventListener('click', (e) => {
              e.stopPropagation()
              this.cb.onFocusPeerCollab(edge.peerBotId, edge.targetChatId, edge.topicShort)
            })
            ballCol.appendChild(jBtn)
          }
          if (row.peerHolders.length > 2) {
            const remaining = row.peerHolders.slice(2)
            const isMenuOpen =
              this.rowOverflowMenu?.rowId === row.id && this.rowOverflowMenu.kind === 'holders'
            const wrap = el('span', 'bf-ball-more-wrap')
            const moreBtn = el(
              'button',
              `bf-ball-btn bf-ball-more-btn${isMenuOpen ? ' is-open' : ''}`,
              `+${remaining.length}`
            )
            moreBtn.type = 'button'
            moreBtn.dataset.flowHoldersMore = '1'
            moreBtn.setAttribute('aria-haspopup', 'menu')
            moreBtn.setAttribute('aria-expanded', String(isMenuOpen))
            moreBtn.addEventListener('click', (e) => {
              e.stopPropagation()
              const nextOpen = !isMenuOpen
              moreBtn.setAttribute('aria-expanded', String(nextOpen))
              this.plusPopStation = null
              this.rowOverflowMenu = nextOpen ? { rowId: row.id, kind: 'holders' } : null
              this.renderCurrent()
            })
            wrap.appendChild(moreBtn)
            if (isMenuOpen) {
              const menu = el('div', 'bf-ball-more-menu')
              menu.setAttribute('role', 'menu')
              menu.addEventListener('click', (e) => e.stopPropagation())
              for (const edge of remaining) {
                const itemBtn = el('button', 'bf-ball-more-item', `${edge.peerBotName} ↗`)
                itemBtn.type = 'button'
                itemBtn.setAttribute('role', 'menuitem')
                itemBtn.dataset.flowHolderJump = edge.peerBotId
                itemBtn.addEventListener('click', (e) => {
                  e.stopPropagation()
                  this.rowOverflowMenu = null
                  this.renderCurrent()
                  this.cb.onFocusPeerCollab(edge.peerBotId, edge.targetChatId, edge.topicShort)
                })
                menu.appendChild(itemBtn)
              }
              wrap.appendChild(menu)
            }
            ballCol.appendChild(wrap)
          }
        } else if (row.workers.length > 0) {
          const wk = row.workers[0]
          const wBtn = el('button', 'bf-ball-btn', `${formatWorkerJumpLabel(wk, row.workers, 0)} ↗`)
          wBtn.type = 'button'
          wBtn.dataset.flowWorkerJump = wk.id
          wBtn.addEventListener('click', (e) => {
            e.stopPropagation()
            this.cb.onFocusWorker(row.originBot.id, wk.id)
          })
          ballCol.appendChild(wBtn)
          if (row.workers.length > 1) {
            const remaining = row.workers.slice(1)
            const isMenuOpen =
              this.rowOverflowMenu?.rowId === row.id && this.rowOverflowMenu.kind === 'workers'
            const wrap = el('span', 'bf-ball-more-wrap')
            const moreBtn = el(
              'button',
              `bf-ball-btn bf-ball-more-btn${isMenuOpen ? ' is-open' : ''}`,
              `+${remaining.length}`
            )
            moreBtn.type = 'button'
            moreBtn.dataset.flowWorkersMore = '1'
            moreBtn.setAttribute('aria-haspopup', 'menu')
            moreBtn.setAttribute('aria-expanded', String(isMenuOpen))
            moreBtn.addEventListener('click', (e) => {
              e.stopPropagation()
              const nextOpen = !isMenuOpen
              moreBtn.setAttribute('aria-expanded', String(nextOpen))
              this.plusPopStation = null
              this.rowOverflowMenu = nextOpen ? { rowId: row.id, kind: 'workers' } : null
              this.renderCurrent()
            })
            wrap.appendChild(moreBtn)
            if (isMenuOpen) {
              const menu = el('div', 'bf-ball-more-menu')
              menu.setAttribute('role', 'menu')
              menu.addEventListener('click', (e) => e.stopPropagation())
              remaining.forEach((extraWk, extraIdx) => {
                const itemBtn = el(
                  'button',
                  'bf-ball-more-item',
                  `${formatWorkerJumpLabel(extraWk, row.workers, extraIdx + 1)} ↗`
                )
                itemBtn.type = 'button'
                itemBtn.setAttribute('role', 'menuitem')
                itemBtn.dataset.flowWorkerJump = extraWk.id
                itemBtn.addEventListener('click', (e) => {
                  e.stopPropagation()
                  this.rowOverflowMenu = null
                  this.renderCurrent()
                  this.cb.onFocusWorker(row.originBot.id, extraWk.id)
                })
                menu.appendChild(itemBtn)
              })
              wrap.appendChild(menu)
            }
            ballCol.appendChild(wrap)
          }
        } else {
          const selfBtn = el('button', 'bf-ball-btn', `${row.originBot.name} ↗`)
          selfBtn.type = 'button'
          selfBtn.dataset.flowOpenChat = row.originBot.id
          selfBtn.addEventListener('click', (e) => {
            e.stopPropagation()
            const dedicatedChatId = row.card?.item?.chatId?.trim() || null
            if (dedicatedChatId && this.cb.onFocusBotChat) {
              this.cb.onFocusBotChat(row.originBot.id, dedicatedChatId)
            } else {
              this.cb.onFocusBot(row.originBot)
            }
          })
          ballCol.appendChild(selfBtn)
        }

        appendAll(tr, taskCol, originCol, ballCol)
        tr.addEventListener('click', (e) => {
          if (hasNonEmptySelection()) return
          const target = e.target as HTMLElement | null
          if (target && target !== tr && target.closest('button, a, input, textarea, [role="menu"]')) {
            return
          }
          this.triggerRowPrimaryJump(row)
        })
        tr.addEventListener('keydown', (e) => {
          const ke = e as KeyboardEvent
          if (ke.target === tr && (ke.key === 'Enter' || ke.key === ' ')) {
            ke.preventDefault()
            this.triggerRowPrimaryJump(row)
          }
        })
        tbl.appendChild(tr)
      }
    }

    return tbl
  }

  private buildIdleStandbyIndex(
    idleBots: readonly FleetBotNode[],
    input: UnifiedFlowStageUpdateInput
  ): HTMLElement {
    const { msg } = input
    const now = input.generatedAt > 0 ? input.generatedAt : this.nowMs()
    const cutoff = now - TWENTY_FOUR_HOURS_MS

    const statsByBot = new Map<string, { count24h: number; latest: FleetRecentCompletion | null }>()
    for (const c of input.recentCompletions) {
      if (c.completedAt < cutoff) continue
      const cur = statsByBot.get(c.botId) ?? { count24h: 0, latest: null }
      cur.count24h += 1
      if (!cur.latest || c.completedAt > cur.latest.completedAt) {
        cur.latest = c
      }
      statsByBot.set(c.botId, cur)
    }

    const sorted = [...idleBots].sort((a, b) => {
      const ca = statsByBot.get(a.id)?.count24h ?? 0
      const cb = statsByBot.get(b.id)?.count24h ?? 0
      if (cb !== ca) return cb - ca
      const la = statsByBot.get(a.id)?.latest?.completedAt ?? 0
      const lb = statsByBot.get(b.id)?.latest?.completedAt ?? 0
      if (lb !== la) return lb - la
      return a.name.localeCompare(b.name)
    })

    const tbl = el('div', 'bf-swiss-tbl')
    const head = el('div', 'bf-t-head')
    appendAll(head, 
      el('span', '', msg.flowIdleColBot),
      el('span', '', msg.flowIdleCol24h),
      el('span', 'bf-t-head-right', msg.flowIdleColActions)
    )
    tbl.appendChild(head)

    if (sorted.length === 0) {
      tbl.appendChild(el('div', 'bf-uf-empty', msg.stateSheetEmpty))
      return tbl
    }

    for (const bot of sorted) {
      const stat = statsByBot.get(bot.id)
      const count24h = stat?.count24h ?? 0
      const latest = stat?.latest ?? null

      const tr = el('div', 'bf-t-row is-clickable')
      tr.dataset.flowIdleBot = bot.id
      tr.setAttribute('role', 'button')
      tr.tabIndex = 0

      const taskCol = el('div', 'bf-t-task')
      const av = el('span', 'bf-uc-av')
      av.dataset.avatarBot = bot.id
      this.cb.populateAvatarSlot(av, bot)

      const textCol = el('div', 'bf-t-text')
      textCol.appendChild(
        el('div', 'bf-t-name', `${bot.name}${bot.paused ? ' ❚❚' : ''}`)
      )
      textCol.appendChild(
        el(
          'div',
          'bf-t-sub',
          latest ? (latest.summary.trim() || msg.receiptFallbackSummary) : msg.flowIdleNoDelivery
        )
      )
      appendAll(taskCol, av, textCol)

      const originCol = el(
        'div',
        'bf-t-origin',
        count24h > 0 && latest
          ? `✓ ${count24h} · ${formatRelativeTime(latest.completedAt, now, msg)}`
          : msg.flowIdleReady
      )

      const ballCol = el('div', 'bf-t-ball')
      const detBtn = el('button', 'bf-btn-sm', `${msg.flowDetailBtn} ❐`)
      detBtn.type = 'button'
      detBtn.dataset.flowOpenDetail = bot.id
      detBtn.addEventListener('click', (e) => {
        e.stopPropagation()
        this.cb.onOpenBotDetail(bot, detBtn)
      })

      ballCol.appendChild(detBtn)
      appendAll(tr, taskCol, originCol, ballCol)
      tr.addEventListener('click', () => {
        if (hasNonEmptySelection()) return
        this.cb.onFocusBot(bot)
      })
      tr.addEventListener('keydown', (e) => {
        const ke = e as KeyboardEvent
        if (ke.target === tr && (ke.key === 'Enter' || ke.key === ' ')) {
          ke.preventDefault()
          this.cb.onFocusBot(bot)
        }
      })
      tbl.appendChild(tr)
    }

    return tbl
  }

  private buildDoneList(
    justFinishedBots: readonly FleetBotNode[],
    input: UnifiedFlowStageUpdateInput
  ): HTMLElement {
    const { msg } = input
    const now = this.nowMs()
    const jfBotIds = new Set(justFinishedBots.map((b) => b.id))

    const sortedCompletions = [...input.recentCompletions].sort((a, b) => {
      const aJf = jfBotIds.has(a.botId) ? 0 : 1
      const bJf = jfBotIds.has(b.botId) ? 0 : 1
      if (aJf !== bJf) return aJf - bJf
      return b.completedAt - a.completedAt
    })

    const tbl = el('div', 'bf-swiss-tbl')
    const head = el('div', 'bf-t-head')
    appendAll(head, 
      el('span', '', msg.kanbanColDone),
      el('span', '', msg.kanbanColInitiator),
      el('span', 'bf-t-head-right', msg.flowDoneColTime)
    )
    tbl.appendChild(head)

    if (sortedCompletions.length === 0 && justFinishedBots.length === 0) {
      tbl.appendChild(el('div', 'bf-uf-empty', msg.stateSheetEmpty))
      return tbl
    }

    for (const comp of sortedCompletions) {
      const isJf = jfBotIds.has(comp.botId)
      const isUnread = comp.readAt === null
      const tr = el('div', 'bf-t-row is-clickable')
      tr.dataset.flowDoneRow = comp.id
      tr.setAttribute('role', 'button')
      tr.tabIndex = 0

      const taskCol = el('div', 'bf-t-task')
      const entity: EntityBadgeKind = comp.origin === 'worker' ? 'worker' : 'chat'
      const visualState: TaskListVisualState =
        comp.outcome === 'failed'
          ? 'done_failed'
          : isUnread
            ? 'done_unread'
            : 'done_read'
      const cleanBranch = formatBranchLabel(comp.branch)
      const badge = createEntityBadgeEl(entity, visualState, msg, comp.branch ?? null)

      const textCol = el('div', 'bf-t-text')
      const nameEl = el('div', 'bf-t-name', comp.summary.trim() || msg.receiptFallbackSummary)
      if (comp.outcome === 'failed') {
        const failPill = el('span', 'bf-fail-badge')
        failPill.appendChild(createFlowStatusGeoSvg('error', 'bf-fail-geo'))
        failPill.appendChild(document.createTextNode(msg.flowVisualStateFailed))
        nameEl.appendChild(failPill)
      } else if (isJf) {
        nameEl.appendChild(el('span', 'bf-jf-badge', msg.flowJustFinishedTag))
      }
      textCol.appendChild(nameEl)
      if (cleanBranch && comp.origin === 'worker') {
        const subEl = el('div', 'bf-t-sub', `⎇ ${cleanBranch}`)
        if (comp.branch) subEl.title = comp.branch
        textCol.appendChild(subEl)
      }
      appendAll(taskCol, badge, textCol)

      const originCol = el('div', 'bf-t-origin', comp.botName)
      const timeCol = el('div', 'bf-t-ball')
      timeCol.appendChild(el('span', 'bf-t-sub', formatRelativeTime(comp.completedAt, now, msg)))

      appendAll(tr, taskCol, originCol, timeCol)
      tr.addEventListener('click', () => {
        if (hasNonEmptySelection()) return
        this.cb.onFocusCompletion(comp.id)
      })
      tr.addEventListener('keydown', (e) => {
        const ke = e as KeyboardEvent
        if (ke.key === 'Enter' || ke.key === ' ') {
          ke.preventDefault()
          this.cb.onFocusCompletion(comp.id)
        }
      })
      tbl.appendChild(tr)
    }

    // Synthetic row for any just_finished bot that has no recentCompletion yet
    const seenBotIds = new Set(sortedCompletions.map((c) => c.botId))
    for (const bot of justFinishedBots) {
      if (seenBotIds.has(bot.id)) continue
      const tr = el('div', 'bf-t-row is-clickable')
      tr.dataset.flowDoneRow = `jf:${bot.id}`
      tr.setAttribute('role', 'button')
      tr.tabIndex = 0
      const taskCol = el('div', 'bf-t-task')
      const badge = createEntityBadgeEl('chat', 'done_unread', msg)
      const textCol = el('div', 'bf-t-text')
      const nameEl = el('div', 'bf-t-name', bot.name)
      nameEl.appendChild(el('span', 'bf-jf-badge', msg.flowJustFinishedTag))
      textCol.appendChild(nameEl)
      appendAll(taskCol, badge, textCol)
      const originCol = el('div', 'bf-t-origin', bot.name)
      const timeCol = el('div', 'bf-t-ball')
      timeCol.appendChild(
        el(
          'span',
          'bf-t-sub',
          formatRelativeTime(bot.justFinishedAt ?? now, now, msg)
        )
      )
      appendAll(tr, taskCol, originCol, timeCol)
      tr.addEventListener('click', () => this.cb.onFocusBot(bot))
      tr.addEventListener('keydown', (e) => {
        const ke = e as KeyboardEvent
        if (ke.key === 'Enter' || ke.key === ' ') {
          ke.preventDefault()
          this.cb.onFocusBot(bot)
        }
      })
      tbl.appendChild(tr)
    }

    return tbl
  }
}
