import {
  type FleetBotNode,
  type FleetNeedsYouItem,
  type FleetStateHistoryResponse,
  type FleetStateTransitionEvent,
  JUST_FINISHED_TTL_MS,
  type StateMachineNodeId,
  isSafeExternalUrl
} from '../protocol.ts'
import { STATE_MACHINE_NODE_IDS, mapBotStateToNodeId } from '../state-machine-model.ts'
import type { LocaleCode, UiMessages } from './i18n.ts'
import type { NeedsYouReplyItemRef, NeedsYouReplyStore } from './needs-you-reply.ts'
import {
  createAlertTriangleSvg,
  createBellSvg,
  createCheckSvg,
  createGearSvg,
  createHourglassSvg,
  createPlannedSvg,
  createStandbyIconSvg,
  createWindowsStackSvg,
  svgEl
} from './svg-icons.ts'

export interface StateMachineStageCallbacks {
  populateAvatarSlot: (slot: HTMLElement, bot: FleetBotNode) => void
  fetchStateHistory: () => Promise<FleetStateHistoryResponse>
  onFocusBot: (bot: FleetBotNode) => void
  onFocusNeedsYou: (botId: string, itemUid?: string, chatId?: string | null) => void
  onFocusPeerCollab: (
    helperBotId: string,
    targetChatId?: string | null,
    topicShort?: string | null
  ) => void
  onOpenBotDetail: (
    bot: FleetBotNode,
    originEl: HTMLElement | null,
    options?: { initialTab?: 'tasks' | 'chats' }
  ) => void
  onOpenBotMenu: (bot: FleetBotNode, anchorEl: HTMLElement) => void
  onOpenExternalPr: (url: string) => void
  nyReplyStore?: NeedsYouReplyStore
  prefersReducedMotion: () => boolean
  isCvdTheme: () => boolean
}

export interface StateMachineStageUpdateInput {
  bots: readonly FleetBotNode[]
  seq: number
  width: number
  locale: LocaleCode
  msg: UiMessages
  organizeMode: boolean
}

type NodeTone = 'ny' | 'err' | 'work' | 'wait' | 'done' | 'plan' | 'idle'
type EdgeTier = 'core' | 'alert' | 'wait' | 'quiet'

interface NodeSpec {
  id: StateMachineNodeId
  tone: NodeTone
  cx: number
  cy: number
  activeDims: readonly [number, number]
  emptyDims: readonly [number, number]
  tokenCap: number
  mediumCap: number
}

interface TrackEdgeSpec {
  id: string
  from: StateMachineNodeId
  to: StateMachineNodeId
  tier: EdgeTier
  tone: NodeTone
  d: string
}

const BOARD_W = 840
const BOARD_H = 434
const WHISPER_MAX_DISPLAY = 30
const PULSE_DURATION_MS = 720
const ECHO_DELAY_MS = 520
const ECHO_DURATION_MS = 400

// Golden-ratio normalized coordinates on 840x434 CNC chassis (100% planar 0-crossing)
const NODE_SPECS: Readonly<Record<StateMachineNodeId, NodeSpec>> = {
  needs_you: {
    id: 'needs_you',
    tone: 'ny',
    cx: 310,
    cy: 90,
    activeDims: [254, 82],
    emptyDims: [132, 50],
    tokenCap: 5,
    mediumCap: 4
  },
  error: {
    id: 'error',
    tone: 'err',
    cx: 605,
    cy: 90,
    activeDims: [154, 70],
    emptyDims: [58, 58],
    tokenCap: 3,
    mediumCap: 2
  },
  planned: {
    id: 'planned',
    tone: 'plan',
    cx: 132,
    cy: 216,
    activeDims: [144, 70],
    emptyDims: [58, 58],
    tokenCap: 3,
    mediumCap: 2
  },
  running: {
    id: 'running',
    tone: 'work',
    cx: 420,
    cy: 216,
    activeDims: [274, 90],
    emptyDims: [146, 54],
    tokenCap: 6,
    mediumCap: 4
  },
  waiting: {
    id: 'waiting',
    tone: 'wait',
    cx: 708,
    cy: 216,
    activeDims: [154, 70],
    emptyDims: [58, 58],
    tokenCap: 3,
    mediumCap: 2
  },
  just_finished: {
    id: 'just_finished',
    tone: 'done',
    cx: 420,
    cy: 326,
    activeDims: [164, 50],
    emptyDims: [44, 44],
    tokenCap: 1,
    mediumCap: 1
  },
  idle: {
    id: 'idle',
    tone: 'idle',
    cx: 420,
    cy: 398,
    activeDims: [680, 42],
    emptyDims: [680, 42],
    tokenCap: 8,
    mediumCap: 6
  }
}

function getEffectiveTokenCap(spec: NodeSpec, width: number): number {
  if (width < 520) return Math.min(spec.tokenCap, 3)
  if (width < 800) return spec.mediumCap
  return spec.tokenCap
}

// 11 smooth planar CNC milled grooves (0 crossings, 0 orthogonal flowchart elbows)
const TRACK_EDGES: readonly TrackEdgeSpec[] = [
  {
    id: 'idle->planned',
    from: 'idle',
    to: 'planned',
    tier: 'quiet',
    tone: 'plan',
    d: 'M 132 377 C 132 330, 132 292, 132 252'
  },
  {
    id: 'planned->running',
    from: 'planned',
    to: 'running',
    tier: 'core',
    tone: 'work',
    d: 'M 192 216 C 236 216, 258 216, 292 216'
  },
  {
    id: 'idle->running',
    from: 'idle',
    to: 'running',
    tier: 'core',
    tone: 'work',
    d: 'M 282 377 C 280 320, 304 280, 348 250'
  },
  {
    id: 'running->needs_you',
    from: 'running',
    to: 'needs_you',
    tier: 'alert',
    tone: 'ny',
    d: 'M 382 174 C 378 144, 360 130, 342 122'
  },
  {
    id: 'needs_you->running',
    from: 'needs_you',
    to: 'running',
    tier: 'alert',
    tone: 'work',
    d: 'M 304 124 C 316 154, 336 170, 354 182'
  },
  {
    id: 'running->waiting',
    from: 'running',
    to: 'waiting',
    tier: 'wait',
    tone: 'wait',
    d: 'M 534 204 C 584 188, 616 188, 650 204'
  },
  {
    id: 'waiting->running',
    from: 'waiting',
    to: 'running',
    tier: 'wait',
    tone: 'work',
    d: 'M 650 228 C 616 244, 584 244, 534 228'
  },
  {
    id: 'running->error',
    from: 'running',
    to: 'error',
    tier: 'alert',
    tone: 'err',
    d: 'M 476 176 C 508 138, 542 120, 578 110'
  },
  {
    id: 'running->just_finished',
    from: 'running',
    to: 'just_finished',
    tier: 'core',
    tone: 'done',
    d: 'M 420 264 L 420 298'
  },
  {
    id: 'just_finished->idle',
    from: 'just_finished',
    to: 'idle',
    tier: 'core',
    tone: 'done',
    d: 'M 420 354 L 420 377'
  },
  {
    id: 'waiting->idle',
    from: 'waiting',
    to: 'idle',
    tier: 'quiet',
    tone: 'wait',
    d: 'M 708 252 C 708 304, 708 338, 708 377'
  }
]

const TRACK_EDGE_BY_ID = new Map<string, TrackEdgeSpec>(TRACK_EDGES.map((e) => [e.id, e]))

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

function getNodeLabel(id: StateMachineNodeId, msg: UiMessages): string {
  switch (id) {
    case 'needs_you':
      return msg.stateNodeNeedsYou
    case 'error':
      return msg.stateNodeError
    case 'running':
      return msg.stateNodeRunning
    case 'waiting':
      return msg.stateNodeWaiting
    case 'just_finished':
      return msg.stateNodeJustFinished
    case 'planned':
      return msg.stateNodePlanned
    case 'idle':
      return msg.stateNodeIdle
  }
}

function createNodeIconSvg(id: StateMachineNodeId, className: string): SVGSVGElement {
  switch (id) {
    case 'needs_you':
      return createBellSvg(className, false)
    case 'error':
      return createAlertTriangleSvg(className)
    case 'running':
      return createGearSvg(className)
    case 'waiting':
      return createHourglassSvg(className, false)
    case 'just_finished':
      return createCheckSvg(className, false)
    case 'planned':
      return createPlannedSvg(className)
    case 'idle':
      return createStandbyIconSvg(className)
  }
}

function formatObservedDwell(observedAt: number | undefined, nowMs: number, fallback: string): string {
  if (typeof observedAt !== 'number' || !Number.isFinite(observedAt)) return fallback
  const diffSec = Math.max(0, Math.floor((nowMs - observedAt) / 1000))
  if (diffSec < 60) return `${diffSec}s`
  const diffMin = Math.floor(diffSec / 60)
  if (diffMin < 60) return `${diffMin}m`
  const diffHr = Math.floor(diffMin / 60)
  if (diffHr < 24) return `${diffHr}h`
  return `${Math.floor(diffHr / 24)}d`
}

function formatClockTime(ts: number): string {
  const d = new Date(ts)
  const hh = String(d.getHours()).padStart(2, '0')
  const mm = String(d.getMinutes()).padStart(2, '0')
  const ss = String(d.getSeconds()).padStart(2, '0')
  return `${hh}:${mm}:${ss}`
}

function computeJustFinishedRemainingSec(justFinishedAt: number | null, nowMs: number): number {
  if (typeof justFinishedAt !== 'number' || !Number.isFinite(justFinishedAt)) {
    return Math.round(JUST_FINISHED_TTL_MS / 1000)
  }
  const elapsed = Math.max(0, nowMs - justFinishedAt)
  return Math.max(0, Math.ceil((JUST_FINISHED_TTL_MS - elapsed) / 1000))
}

function buildRareArcPath(from: StateMachineNodeId, to: StateMachineNodeId): string {
  const a = NODE_SPECS[from]
  const b = NODE_SPECS[to]
  const mx = (a.cx + b.cx) / 2
  const my = Math.max(20, Math.min(a.cy, b.cy) - 72)
  return `M ${a.cx} ${a.cy} Q ${mx} ${my}, ${b.cx} ${b.cy}`
}

function toNeedsYouRef(bot: FleetBotNode, item: FleetNeedsYouItem): NeedsYouReplyItemRef | null {
  if (item.number === null) return null
  return {
    botId: bot.id,
    itemNumber: item.number,
    itemUid: item.uid,
    title: item.title,
    question: item.question,
    chatId: item.chatId
  }
}

export class StateMachineStageController {
  private readonly host: HTMLElement
  private readonly cb: StateMachineStageCallbacks
  private stageEl: HTMLElement | null = null
  private whisperWrapEl: HTMLElement | null = null
  private boardEl: HTMLElement | null = null
  private svgElRef: SVGSVGElement | null = null
  private transitLayerEl: HTMLElement | null = null
  private nodesLayerEl: HTMLElement | null = null
  private sheetEl: HTMLElement | null = null
  private jfSecEl: HTMLElement | null = null
  private jfPrimaryBotId: string | null = null
  private sheetDwellEl: HTMLElement | null = null
  private sheetDwellBotId: string | null = null

  private hidden = true
  private disposed = false
  private lastInput: StateMachineStageUpdateInput | null = null
  private history: FleetStateHistoryResponse | null = null
  private historyLoadedForVisibility = false
  private historyFetchInFlight = false
  private readonly lastNodeByBotId = new Map<string, StateMachineNodeId>()
  private baselineSeeded = false

  private sheetOpen = false
  private sheetMode: 'bot' | 'state' | 'paused' = 'bot'
  private selectedState: StateMachineNodeId | null = null
  private selectedBotId: string | null = null
  private selectedNyIndex = 0
  private hasEvaluatedAutoSheet = false
  private userDismissedAutoSheet = false
  private whisperOpen = false

  private activePulseEdgeId: string | null = null
  private activeRarePulse: { from: StateMachineNodeId; to: StateMachineNodeId; tone: NodeTone } | null = null
  private activeEchoNodeId: StateMachineNodeId | null = null
  private pulseTimer: ReturnType<typeof setTimeout> | null = null
  private echoDelayTimer: ReturnType<typeof setTimeout> | null = null
  private echoClearTimer: ReturnType<typeof setTimeout> | null = null
  private jfTickTimer: ReturnType<typeof setInterval> | null = null

  private lastNySig = ''
  private unsubscribeNyStore: (() => void) | null = null

  constructor(host: HTMLElement, callbacks: StateMachineStageCallbacks) {
    this.host = host
    this.cb = callbacks

    if (callbacks.nyReplyStore) {
      this.unsubscribeNyStore = callbacks.nyReplyStore.subscribe(() => {
        if (this.disposed || this.hidden) return
        const sig = callbacks.nyReplyStore!.getSurfaceRenderSig('state')
        if (sig !== this.lastNySig) {
          this.lastNySig = sig
          this.renderCurrent()
        }
      })
    }
  }

  private ensureMounted(): void {
    if (
      this.stageEl &&
      this.stageEl.parentElement === this.host &&
      this.host.children.length === 1
    ) {
      this.stageEl.hidden = this.hidden
      return
    }
    if (!this.stageEl) {
      const stage = el('section', 'bf-sm-stage')
      stage.setAttribute('data-sm-stage', '1')
      stage.setAttribute('role', 'region')
      stage.hidden = this.hidden

      const frame = el('div', 'sm-stage-frame')
      const whisperWrap = el('div', 'sm-whisper-wrap')

      const board = el('div', 'sm-board')
      const svg = svgEl('svg')
      svg.setAttribute('class', 'sm-svg')
      svg.setAttribute('viewBox', `0 0 ${BOARD_W} ${BOARD_H}`)
      svg.setAttribute('preserveAspectRatio', 'xMidYMid meet')
      svg.setAttribute('aria-hidden', 'true')

      const transitLayer = el('div', 'sm-transit-layer')
      const nodesLayer = el('div', 'sm-nodes-layer')

      board.appendChild(svg)
      board.appendChild(transitLayer)
      board.appendChild(nodesLayer)
      frame.appendChild(whisperWrap)
      frame.appendChild(board)

      const sheet = el('div', 'sm-sheet is-collapsed')
      sheet.setAttribute('data-sm-sheet', 'closed')
      sheet.setAttribute('aria-hidden', 'true')
      sheet.setAttribute('aria-live', 'polite')
      sheet.hidden = true
      sheet.addEventListener('click', (e) => {
        e.stopPropagation()
      })

      stage.appendChild(frame)
      stage.appendChild(sheet)

      // Clicking blank stage area collapses the single-layer drawer & closes whisper popover
      stage.addEventListener('click', () => {
        let changed = false
        if (this.whisperOpen) {
          this.whisperOpen = false
          changed = true
        }
        if (this.sheetOpen) {
          this.collapseSheet(true)
          changed = true
        }
        if (changed) {
          this.renderCurrent()
        }
      })

      this.stageEl = stage
      this.whisperWrapEl = whisperWrap
      this.boardEl = board
      this.svgElRef = svg
      this.transitLayerEl = transitLayer
      this.nodesLayerEl = nodesLayer
      this.sheetEl = sheet
    }
    this.stageEl.hidden = this.hidden
    this.host.replaceChildren(this.stageEl)
  }

  setHidden(hidden: boolean): void {
    if (this.disposed) return
    const wasHidden = this.hidden
    this.hidden = hidden
    if (this.stageEl) {
      this.stageEl.hidden = hidden
    }
    if (hidden) {
      this.stopTimers()
      if (!wasHidden) {
        this.whisperOpen = false
        this.hasEvaluatedAutoSheet = false
        this.userDismissedAutoSheet = false
        this.historyLoadedForVisibility = false
        this.cb.nyReplyStore?.collapseSurface('state')
      }
    } else if (wasHidden) {
      this.historyLoadedForVisibility = false
      void this.refreshStateHistory()
      if (this.lastInput) {
        this.renderCurrent()
      }
    }
  }

  update(input: StateMachineStageUpdateInput): void {
    if (this.disposed) return
    this.lastInput = input

    const nowMs = Date.now()
    const newTransitions = this.detectIncrementalTransitions(input.bots, nowMs)

    if (this.hidden) {
      return
    }

    this.ensureMounted()
    if (this.stageEl) {
      this.stageEl.setAttribute('aria-label', input.msg.stateStageAriaLabel)
    }

    if (!this.historyLoadedForVisibility) {
      this.historyLoadedForVisibility = true
      void this.refreshStateHistory()
    } else if (newTransitions.length > 0) {
      const latest = newTransitions[0]
      this.triggerTransitionPulse(latest.from, latest.to)
      void this.refreshStateHistory()
    }

    this.syncAutoSheetOnEntry(input.bots)
    this.reconcileSelection(input.bots)
    this.lastNySig = this.cb.nyReplyStore?.getSurfaceRenderSig('state') ?? ''

    this.renderCurrent()
  }

  dispose(): void {
    if (this.disposed) return
    this.disposed = true
    this.stopTimers()
    this.unsubscribeNyStore?.()
    this.unsubscribeNyStore = null
    this.stageEl?.remove()
    this.stageEl = null
    this.whisperWrapEl = null
    this.boardEl = null
    this.svgElRef = null
    this.transitLayerEl = null
    this.nodesLayerEl = null
    this.sheetEl = null
    this.jfSecEl = null
    this.jfPrimaryBotId = null
    this.sheetDwellEl = null
    this.sheetDwellBotId = null
  }

  private stopTimers(): void {
    if (this.pulseTimer) {
      clearTimeout(this.pulseTimer)
      this.pulseTimer = null
    }
    if (this.echoDelayTimer) {
      clearTimeout(this.echoDelayTimer)
      this.echoDelayTimer = null
    }
    if (this.echoClearTimer) {
      clearTimeout(this.echoClearTimer)
      this.echoClearTimer = null
    }
    if (this.jfTickTimer) {
      clearInterval(this.jfTickTimer)
      this.jfTickTimer = null
    }
    this.activePulseEdgeId = null
    this.activeRarePulse = null
    this.activeEchoNodeId = null
  }

  private syncJustFinishedTickTimer(hasJustFinished: boolean): void {
    if (!hasJustFinished || this.hidden || this.disposed) {
      if (this.jfTickTimer) {
        clearInterval(this.jfTickTimer)
        this.jfTickTimer = null
      }
      return
    }
    if (!this.jfTickTimer) {
      this.jfTickTimer = setInterval(() => {
        if (this.disposed || this.hidden || !this.lastInput) {
          this.syncJustFinishedTickTimer(false)
          return
        }
        this.patchJustFinishedCountdownInPlace()
      }, 1000)
    }
  }

  /**
   * In-place 1s countdown patch: updates only textContent of .sm-jf-sec and (if selected)
   * .sm-sheet-dwell without ever detaching NeedsYouReplyPanel, stealing focus, or resetting pulses.
   */
  private patchJustFinishedCountdownInPlace(): void {
    const input = this.lastInput
    if (!input) return
    const nowMs = Date.now()
    let anyRemaining = false

    if (this.jfSecEl && this.jfPrimaryBotId) {
      const jfBot = input.bots.find((b) => b.id === this.jfPrimaryBotId)
      if (jfBot && mapBotStateToNodeId(jfBot.state) === 'just_finished') {
        const rem = computeJustFinishedRemainingSec(jfBot.justFinishedAt, nowMs)
        this.jfSecEl.textContent = `${rem}s`
        if (rem > 0) anyRemaining = true
      }
    }

    if (this.sheetOpen && this.sheetMode === 'bot' && this.sheetDwellEl && this.sheetDwellBotId) {
      const selBot = input.bots.find((b) => b.id === this.sheetDwellBotId)
      if (selBot && mapBotStateToNodeId(selBot.state) === 'just_finished') {
        const rem = computeJustFinishedRemainingSec(selBot.justFinishedAt, nowMs)
        this.sheetDwellEl.textContent = `${rem}s`
        if (rem > 0) anyRemaining = true
      }
    }

    if (!anyRemaining) {
      this.syncJustFinishedTickTimer(false)
    }
  }

  private async refreshStateHistory(): Promise<void> {
    if (this.disposed || this.historyFetchInFlight) return
    this.historyFetchInFlight = true
    try {
      const res = await this.cb.fetchStateHistory()
      if (this.disposed || !res) return
      this.history = res
      if (!this.hidden && this.lastInput) {
        const grouped = this.groupBotsByNode(this.lastInput.bots)
        this.renderWhisper(grouped, this.lastInput.bots, this.lastInput.msg)
        this.patchSheetDwellInPlace()
      }
    } catch {
      // keep existing memory history on transient failure
    } finally {
      this.historyFetchInFlight = false
    }
  }

  private patchSheetDwellInPlace(): void {
    const input = this.lastInput
    if (!input || !this.sheetOpen || this.sheetMode !== 'bot') return
    if (!this.sheetDwellEl || !this.sheetDwellBotId) return
    const selBot = input.bots.find((b) => b.id === this.sheetDwellBotId)
    if (!selBot) return
    const nodeId = mapBotStateToNodeId(selBot.state)
    const nowMs = Date.now()
    this.sheetDwellEl.textContent =
      nodeId === 'just_finished'
        ? `${computeJustFinishedRemainingSec(selBot.justFinishedAt, nowMs)}s`
        : formatObservedDwell(
            this.history?.observedStateSinceByBotId[selBot.id],
            nowMs,
            input.msg.stateSheetDwellBaseline
          )
  }

  private setNodeEchoClassInPlace(nodeId: StateMachineNodeId | null): void {
    if (!this.nodesLayerEl) return
    for (const sock of this.nodesLayerEl.querySelectorAll<HTMLElement>('[data-sm-state]')) {
      sock.classList.toggle('is-echo', nodeId !== null && sock.getAttribute('data-sm-state') === nodeId)
    }
  }

  private populateBotAvatar(slot: HTMLElement, bot: FleetBotNode): void {
    slot.dataset.avatarBot = bot.id
    this.cb.populateAvatarSlot(slot, bot)
  }

  private detectIncrementalTransitions(
    bots: readonly FleetBotNode[],
    nowMs: number
  ): FleetStateTransitionEvent[] {
    if (!this.baselineSeeded) {
      this.baselineSeeded = true
      this.lastNodeByBotId.clear()
      for (const bot of bots) {
        this.lastNodeByBotId.set(bot.id, mapBotStateToNodeId(bot.state))
      }
      return []
    }

    const seen = new Set<string>()
    const emitted: FleetStateTransitionEvent[] = []
    for (const bot of bots) {
      seen.add(bot.id)
      const nextNode = mapBotStateToNodeId(bot.state)
      const prevNode = this.lastNodeByBotId.get(bot.id)
      if (prevNode === undefined) {
        this.lastNodeByBotId.set(bot.id, nextNode)
      } else if (prevNode !== nextNode) {
        this.lastNodeByBotId.set(bot.id, nextNode)
        const ev: FleetStateTransitionEvent = {
          id: `sm-local-${nowMs}-${bot.id}`,
          botId: bot.id,
          botName: bot.name,
          from: prevNode,
          to: nextNode,
          at: nowMs
        }
        emitted.unshift(ev)
        const baseHistory = this.history ?? {
          transitions: [],
          observedStateSinceByBotId: {},
          trackingSinceAt: nowMs,
          capped: false
        }
        this.history = {
          ...baseHistory,
          transitions: [ev, ...baseHistory.transitions].slice(0, 200),
          observedStateSinceByBotId: {
            ...baseHistory.observedStateSinceByBotId,
            [bot.id]: nowMs
          }
        }
      }
    }
    for (const id of [...this.lastNodeByBotId.keys()]) {
      if (!seen.has(id)) this.lastNodeByBotId.delete(id)
    }
    return emitted
  }

  private triggerTransitionPulse(from: StateMachineNodeId, to: StateMachineNodeId): void {
    if (this.disposed || this.hidden || this.cb.prefersReducedMotion()) return
    if (this.pulseTimer) clearTimeout(this.pulseTimer)
    if (this.echoDelayTimer) clearTimeout(this.echoDelayTimer)
    if (this.echoClearTimer) clearTimeout(this.echoClearTimer)

    const edgeId = `${from}->${to}`
    if (TRACK_EDGE_BY_ID.has(edgeId)) {
      this.activePulseEdgeId = edgeId
      this.activeRarePulse = null
    } else {
      this.activePulseEdgeId = null
      this.activeRarePulse = { from, to, tone: NODE_SPECS[to].tone }
    }

    this.echoDelayTimer = setTimeout(() => {
      this.echoDelayTimer = null
      if (this.disposed || this.hidden) return
      this.activeEchoNodeId = to
      this.setNodeEchoClassInPlace(to)
      this.echoClearTimer = setTimeout(() => {
        this.echoClearTimer = null
        this.activeEchoNodeId = null
        if (!this.disposed && !this.hidden) this.setNodeEchoClassInPlace(null)
      }, ECHO_DURATION_MS)
    }, ECHO_DELAY_MS)

    this.pulseTimer = setTimeout(() => {
      this.pulseTimer = null
      this.activePulseEdgeId = null
      this.activeRarePulse = null
      if (!this.disposed && !this.hidden) this.renderSvgChassis()
    }, PULSE_DURATION_MS)
  }

  private groupBotsByNode(
    bots: readonly FleetBotNode[]
  ): Record<StateMachineNodeId, FleetBotNode[]> {
    const grouped: Record<StateMachineNodeId, FleetBotNode[]> = {
      needs_you: [],
      error: [],
      running: [],
      waiting: [],
      just_finished: [],
      planned: [],
      idle: []
    }
    for (const bot of bots) {
      const nodeId = mapBotStateToNodeId(bot.state)
      grouped[nodeId].push(bot)
    }
    grouped.needs_you.sort((a, b) => {
      const aRny = a.state === 'running_needs_you' ? 0 : 1
      const bRny = b.state === 'running_needs_you' ? 0 : 1
      if (aRny !== bRny) return aRny - bRny
      return b.needsYouCount - a.needsYouCount || a.name.localeCompare(b.name)
    })
    grouped.running.sort((a, b) => b.runningWorkerCount - a.runningWorkerCount || a.name.localeCompare(b.name))
    grouped.just_finished.sort((a, b) => (b.justFinishedAt ?? 0) - (a.justFinishedAt ?? 0))
    return grouped
  }

  private isBotDispatched(bot: FleetBotNode): boolean {
    return Boolean(this.cb.nyReplyStore?.areAllBotItemsDispatched(bot))
  }

  private syncAutoSheetOnEntry(bots: readonly FleetBotNode[]): void {
    if (this.hasEvaluatedAutoSheet) return
    this.hasEvaluatedAutoSheet = true
    if (this.userDismissedAutoSheet) return

    const nyBots = bots.filter((b) => mapBotStateToNodeId(b.state) === 'needs_you')
    if (nyBots.length === 0) {
      this.sheetOpen = false
      this.selectedBotId = null
      this.selectedState = null
      return
    }

    const first = nyBots.find((b) => b.needsYouItems.some((it) => it.number !== null)) ?? nyBots[0]
    this.sheetOpen = true
    this.sheetMode = 'bot'
    this.selectedState = 'needs_you'
    this.selectedBotId = first.id
    this.selectedNyIndex = 0
    this.ensureNeedsYouOpenInStore(first)
  }

  private reconcileSelection(bots: readonly FleetBotNode[]): void {
    if (!this.sheetOpen) return
    if (this.sheetMode === 'bot' && this.selectedBotId) {
      const bot = bots.find((b) => b.id === this.selectedBotId)
      if (!bot) {
        this.collapseSheet(false)
        return
      }
      this.selectedState = mapBotStateToNodeId(bot.state)
      if (this.selectedState === 'needs_you') {
        if (this.selectedNyIndex >= bot.needsYouItems.length) {
          this.selectedNyIndex = 0
        }
        this.ensureNeedsYouOpenInStore(bot)
      }
    }
  }

  private ensureNeedsYouOpenInStore(bot: FleetBotNode): FleetNeedsYouItem | null {
    const items = bot.needsYouItems
    if (items.length === 0) return null
    const idx = Math.min(this.selectedNyIndex, items.length - 1)
    const item = items[idx]
    const ref = toNeedsYouRef(bot, item)
    if (ref && this.cb.nyReplyStore) {
      if (!this.cb.nyReplyStore.isOpen('state', ref.botId, ref.itemNumber)) {
        this.cb.nyReplyStore.openItem('state', ref)
      }
    }
    return item
  }

  private collapseSheet(byUser: boolean): void {
    this.sheetOpen = false
    if (byUser) {
      this.userDismissedAutoSheet = true
    }
    this.cb.nyReplyStore?.collapseSurface('state')
  }

  private openBotSheet(bot: FleetBotNode): void {
    this.sheetMode = 'bot'
    this.selectedState = mapBotStateToNodeId(bot.state)
    this.selectedBotId = bot.id
    this.selectedNyIndex = 0
    this.sheetOpen = true
    this.userDismissedAutoSheet = false
    if (this.selectedState === 'needs_you') {
      this.ensureNeedsYouOpenInStore(bot)
    } else {
      this.cb.nyReplyStore?.collapseSurface('state')
    }
    this.renderCurrent()
  }

  private openStateSheet(stateId: StateMachineNodeId, grouped: Record<StateMachineNodeId, FleetBotNode[]>): void {
    const list = grouped[stateId]
    this.selectedState = stateId
    this.sheetOpen = true
    this.userDismissedAutoSheet = false
    if (stateId === 'needs_you' && list.length > 0) {
      this.sheetMode = 'bot'
      this.selectedBotId = list[0].id
      this.selectedNyIndex = 0
      this.ensureNeedsYouOpenInStore(list[0])
    } else {
      this.sheetMode = 'state'
      this.selectedBotId = null
      this.cb.nyReplyStore?.collapseSurface('state')
    }
    this.renderCurrent()
  }

  private renderCurrent(): void {
    const input = this.lastInput
    if (!input || this.disposed || this.hidden) return
    this.ensureMounted()
    if (this.stageEl) {
      this.stageEl.setAttribute('aria-label', input.msg.stateStageAriaLabel)
    }
    const nowMs = Date.now()
    const grouped = this.groupBotsByNode(input.bots)
    this.syncJustFinishedTickTimer(grouped.just_finished.length > 0)

    this.renderWhisper(grouped, input.bots, input.msg)
    this.renderSvgChassis()
    this.renderTransitOrb(grouped.needs_you, input.msg)
    this.renderSockets(grouped, input.bots, input.width, input.msg, nowMs)
    this.renderSheet(grouped, input.bots, input.msg, nowMs)
  }

  private renderWhisper(
    grouped: Record<StateMachineNodeId, FleetBotNode[]>,
    bots: readonly FleetBotNode[],
    msg: UiMessages
  ): void {
    const wrap = this.whisperWrapEl
    if (!wrap) return
    const transitions = this.history?.transitions ?? []
    const visibleList = transitions.slice(0, WHISPER_MAX_DISPLAY)
    const botById = new Map(bots.map((b) => [b.id, b]))

    const frag = document.createDocumentFragment()
    const pill = el('button', 'sm-whisper-pill')
    pill.type = 'button'
    pill.setAttribute('data-sm-whisper', '1')
    pill.setAttribute('aria-expanded', String(this.whisperOpen))

    const dot = el('span', `sm-whisper-dot${transitions.length === 0 ? ' is-quiet' : ''}`)
    dot.setAttribute('aria-hidden', 'true')
    pill.appendChild(dot)

    const textSpan = el('span', 'sm-whisper-text bf-tabular-nums')
    if (transitions.length === 0) {
      textSpan.textContent = '0'
      pill.title = msg.stateWhisperColdTooltip
      pill.setAttribute('aria-label', msg.stateWhisperColdTooltip)
    } else {
      const top = transitions[0]
      const botName = botById.get(top.botId)?.name ?? top.botName
      textSpan.textContent = `${botName} · ${getNodeLabel(top.from, msg)} → ${getNodeLabel(top.to, msg)}`
      pill.title = msg.stateWhisperTitle(transitions.length)
    }
    pill.appendChild(textSpan)

    if (transitions.length > 0) {
      pill.appendChild(el('span', 'sm-whisper-cnt bf-tabular-nums', String(transitions.length)))
    }

    pill.addEventListener('click', (e) => {
      e.stopPropagation()
      this.whisperOpen = !this.whisperOpen
      this.renderWhisper(grouped, bots, msg)
    })
    frag.appendChild(pill)

    if (this.whisperOpen) {
      const pop = el('div', 'sm-whisper-pop is-open')
      pop.setAttribute('role', 'region')
      pop.addEventListener('click', (e) => e.stopPropagation())
      pop.appendChild(
        el(
          'div',
          'sm-whisper-pop-title bf-tabular-nums',
          transitions.length > 0 ? msg.stateWhisperTitle(transitions.length) : msg.stateWhisperEmpty
        )
      )
      for (const tr of visibleList) {
        const row = el('button', 'sm-tr-row')
        row.type = 'button'
        const bot = botById.get(tr.botId)
        const name = bot?.name ?? tr.botName
        const av = el('span', 'sm-transit-av')
        if (bot) {
          this.populateBotAvatar(av, bot)
        } else {
          av.textContent = name.slice(0, 2).toUpperCase()
        }
        const desc = el('span', 'sm-tr-desc')
        const strong = el('strong', '', name)
        desc.appendChild(strong)
        desc.appendChild(
          document.createTextNode(` ${getNodeLabel(tr.from, msg)} → ${getNodeLabel(tr.to, msg)}`)
        )
        const timeEl = el('span', 'sm-tr-time bf-tabular-nums', formatClockTime(tr.at))
        row.appendChild(av)
        row.appendChild(desc)
        row.appendChild(timeEl)
        row.addEventListener('click', (e) => {
          e.stopPropagation()
          this.whisperOpen = false
          this.triggerTransitionPulse(tr.from, tr.to)
          if (bot) {
            this.openBotSheet(bot)
          } else {
            this.openStateSheet(tr.to, grouped)
          }
        })
        pop.appendChild(row)
      }
      frag.appendChild(pop)
    }

    wrap.replaceChildren(frag)
  }

  private renderSvgChassis(): void {
    const svg = this.svgElRef
    if (!svg) return
    svg.replaceChildren()

    const defs = svgEl('defs')
    const markerTones: Array<[string, string]> = [
      ['ny', 'var(--sm-ny)'],
      ['err', 'var(--sm-err)'],
      ['work', 'var(--sm-work)'],
      ['wait', 'var(--sm-wait)'],
      ['done', 'var(--sm-done)'],
      ['plan', 'var(--sm-plan)'],
      ['idle', 'var(--sm-idle)']
    ]
    for (const [key, col] of markerTones) {
      const marker = svgEl('marker')
      marker.setAttribute('id', `sm-mk-${key}`)
      marker.setAttribute('viewBox', '0 0 8 8')
      marker.setAttribute('refX', '6')
      marker.setAttribute('refY', '4')
      marker.setAttribute('markerWidth', '5.5')
      marker.setAttribute('markerHeight', '5.5')
      marker.setAttribute('orient', 'auto-start-reverse')
      const path = svgEl('path')
      path.setAttribute('d', 'M 1 1.4 L 6.5 4 L 1 6.6')
      path.setAttribute('fill', 'none')
      path.setAttribute('stroke', col)
      path.setAttribute('stroke-width', '1.6')
      path.setAttribute('stroke-linecap', 'round')
      path.setAttribute('stroke-linejoin', 'round')
      marker.appendChild(path)
      defs.appendChild(marker)
    }
    svg.appendChild(defs)

    // 4 machined corner registration pins
    for (const [x, y] of [
      [18, 18],
      [822, 18],
      [18, 416],
      [822, 416]
    ]) {
      const pin = svgEl('circle')
      pin.setAttribute('cx', String(x))
      pin.setAttribute('cy', String(y))
      pin.setAttribute('r', '2.5')
      pin.setAttribute('fill', 'var(--sm-groove-core)')
      pin.setAttribute('stroke', 'var(--sm-groove-lip)')
      pin.setAttribute('stroke-width', '0.9')
      svg.appendChild(pin)
    }

    // 24-tick watchmaker calibration dial around central Working well
    const ticks = svgEl('g')
    for (let i = 0; i < 24; i += 1) {
      const ang = (i / 24) * Math.PI * 2
      const rx = 148
      const ry = 53
      const x1 = 420 + Math.cos(ang) * rx
      const y1 = 216 + Math.sin(ang) * ry
      const len = i % 6 === 0 ? 6 : 3.5
      const x2 = 420 + Math.cos(ang) * (rx + len)
      const y2 = 216 + Math.sin(ang) * (ry + len)
      const ln = svgEl('line')
      ln.setAttribute('x1', x1.toFixed(1))
      ln.setAttribute('y1', y1.toFixed(1))
      ln.setAttribute('x2', x2.toFixed(1))
      ln.setAttribute('y2', y2.toFixed(1))
      ln.setAttribute('stroke', 'var(--sm-tick)')
      ln.setAttribute('stroke-width', i % 6 === 0 ? '1.3' : '0.8')
      ticks.appendChild(ln)
    }
    svg.appendChild(ticks)

    // 11 planar 3-layer CNC milled grooves
    for (const edge of TRACK_EDGES) {
      const isHighlighted =
        this.sheetOpen &&
        this.selectedState !== null &&
        (edge.from === this.selectedState || edge.to === this.selectedState)

      const lip = svgEl('path')
      lip.setAttribute('d', edge.d)
      lip.setAttribute('class', 'sm-groove-lip')
      lip.setAttribute('transform', 'translate(0, 1)')

      const top = svgEl('path')
      top.setAttribute('d', edge.d)
      top.setAttribute('class', 'sm-groove-top')
      top.setAttribute('transform', 'translate(0, -0.75)')

      const core = svgEl('path')
      core.setAttribute('d', edge.d)
      core.setAttribute('class', `sm-groove-core t-${edge.tier}`)

      const guide = svgEl('path')
      guide.setAttribute('d', edge.d)
      guide.setAttribute('class', `sm-groove-guide${isHighlighted ? ' is-hi' : ''}`)
      guide.setAttribute('stroke', `var(--sm-${edge.tone})`)
      guide.setAttribute('marker-end', `url(#sm-mk-${edge.tone})`)

      svg.appendChild(lip)
      svg.appendChild(top)
      svg.appendChild(core)
      svg.appendChild(guide)

      // Mount one-shot CSS packet ONLY when actively pulsing (0 elements on cold start)
      if (this.activePulseEdgeId === edge.id) {
        const tail = svgEl('path')
        tail.setAttribute('d', edge.d)
        tail.setAttribute('pathLength', '100')
        tail.setAttribute('class', 'sm-rail-tail is-pulsing')
        tail.setAttribute('data-sm-pulse', edge.id)
        tail.setAttribute('stroke', `var(--sm-${edge.tone})`)

        const head = svgEl('path')
        head.setAttribute('d', edge.d)
        head.setAttribute('pathLength', '100')
        head.setAttribute('class', 'sm-rail-head is-pulsing')

        svg.appendChild(tail)
        svg.appendChild(head)
      }
    }

    // On-demand rare arc (mounted ONLY while firing)
    if (this.activeRarePulse) {
      const rare = svgEl('path')
      rare.setAttribute('d', buildRareArcPath(this.activeRarePulse.from, this.activeRarePulse.to))
      rare.setAttribute('class', 'sm-rare-arc is-firing')
      rare.setAttribute(
        'data-sm-transition-pulse',
        `${this.activeRarePulse.from}->${this.activeRarePulse.to}`
      )
      rare.setAttribute('stroke', `var(--sm-${this.activeRarePulse.tone})`)
      rare.setAttribute('marker-end', `url(#sm-mk-${this.activeRarePulse.tone})`)
      svg.appendChild(rare)
    }
  }

  private renderTransitOrb(needsYouBots: readonly FleetBotNode[], msg: UiMessages): void {
    const layer = this.transitLayerEl
    if (!layer) return
    const dispatchedBot = needsYouBots.find((b) => this.isBotDispatched(b)) ?? null
    if (!dispatchedBot) {
      layer.replaceChildren()
      return
    }

    const orb = el('button', 'sm-transit-orb')
    orb.type = 'button'
    orb.setAttribute('data-sm-transit-orb', dispatchedBot.id)
    orb.title = msg.stateTransitTooltip
    orb.setAttribute('aria-label', `${dispatchedBot.name} · ${msg.stateTransitTooltip}`)

    const av = el('span', 'sm-transit-av')
    this.populateBotAvatar(av, dispatchedBot)
    orb.appendChild(av)
    orb.appendChild(el('span', 'sm-transit-lbl', `↗ ${msg.stateTransitResuming}`))
    orb.addEventListener('click', (e) => {
      e.stopPropagation()
      this.openBotSheet(dispatchedBot)
    })
    layer.replaceChildren(orb)
  }

  private buildTokenButton(bot: FleetBotNode, mini: boolean, msg: UiMessages): HTMLButtonElement {
    const isRny = bot.state === 'running_needs_you'
    const isPaused = bot.paused === true
    const isDispatched = mapBotStateToNodeId(bot.state) === 'needs_you' && this.isBotDispatched(bot)
    const isSelected = this.sheetOpen && this.sheetMode === 'bot' && this.selectedBotId === bot.id

    const classes = ['sm-tok']
    if (mini) classes.push('is-mini')
    if (isRny) classes.push('is-gmt')
    if (isDispatched) classes.push('is-dispatched')
    if (isPaused) classes.push('is-paused')
    if (isSelected) classes.push('is-selected')

    const btn = el('button', classes.join(' '))
    btn.type = 'button'
    btn.setAttribute('data-stage-bot-id', bot.id)
    btn.setAttribute('data-sm-bot-id', bot.id)
    btn.setAttribute('data-bot-id', bot.id)
    if (isRny) btn.setAttribute('data-sm-running-needs-you', 'true')
    if (isPaused) btn.setAttribute('data-sm-paused', 'true')
    if (isDispatched) btn.setAttribute('data-sm-dispatched', 'true')

    const parts = [bot.name]
    if (isRny) parts.push(msg.stateSheetRunningNeedsYou)
    if (isPaused) parts.push(msg.badgePaused)
    const label = parts.join(' · ')
    btn.title = label
    btn.setAttribute('aria-label', label)

    const face = el('span', 'sm-tok-face')
    this.populateBotAvatar(face, bot)
    btn.appendChild(face)

    if (bot.unread) {
      const pearl = el('span', 'sm-pearl-unread')
      pearl.setAttribute('aria-hidden', 'true')
      btn.appendChild(pearl)
    }

    // Subtractive micro-badge rule: at most 1 bottom-right precision bead
    if (!mini) {
      const nodeId = mapBotStateToNodeId(bot.state)
      if (nodeId === 'needs_you' && bot.needsYouCount > 1) {
        btn.appendChild(el('span', 'sm-bead-br bf-tabular-nums', String(bot.needsYouCount)))
      } else if (nodeId === 'running' && bot.runningWorkerCount > 0) {
        btn.appendChild(el('span', 'sm-bead-br bf-tabular-nums', String(bot.runningWorkerCount)))
      } else if (isPaused) {
        btn.appendChild(el('span', 'sm-bead-br is-pause', '❚❚'))
      }
    }

    btn.addEventListener('click', (e) => {
      e.stopPropagation()
      this.openBotSheet(bot)
    })
    btn.addEventListener('dblclick', (e) => {
      e.stopPropagation()
      const firstNy = bot.needsYouItems[0]
      if (mapBotStateToNodeId(bot.state) === 'needs_you' && firstNy) {
        this.cb.onFocusNeedsYou(bot.id, firstNy.uid, firstNy.chatId)
      } else {
        this.cb.onFocusBot(bot)
      }
    })
    btn.addEventListener('contextmenu', (e) => {
      e.preventDefault()
      e.stopPropagation()
      this.cb.onOpenBotMenu(bot, btn)
    })

    return btn
  }

  private renderSockets(
    grouped: Record<StateMachineNodeId, FleetBotNode[]>,
    allBots: readonly FleetBotNode[],
    width: number,
    msg: UiMessages,
    nowMs: number
  ): void {
    const layer = this.nodesLayerEl
    if (!layer) return
    this.jfSecEl = null
    this.jfPrimaryBotId = null
    const frag = document.createDocumentFragment()

    for (const nodeId of STATE_MACHINE_NODE_IDS) {
      const spec = NODE_SPECS[nodeId]
      const bots = grouped[nodeId]
      const effectiveCap = getEffectiveTokenCap(spec, width)
      const isEmpty = bots.length === 0
      const isSelected =
        this.sheetOpen &&
        this.sheetMode !== 'paused' &&
        this.selectedState === nodeId
      const isEcho = this.activeEchoNodeId === nodeId
      const label = getNodeLabel(nodeId, msg)

      const classes = ['sm-node', `t-${spec.tone}`]
      if (isEmpty) classes.push('is-empty')
      if (isSelected) classes.push('is-selected')
      if (isEcho) classes.push('is-echo')
      if (nodeId === 'idle') classes.push('sm-node-standby')
      if (nodeId === 'just_finished') classes.push('sm-node-jf')

      const node = el('div', classes.join(' '))
      node.setAttribute('data-sm-state', nodeId)
      node.setAttribute('data-sm-count', String(bots.length))
      node.setAttribute('role', 'group')
      node.setAttribute('aria-label', `${label} (${bots.length})`)

      const dims = isEmpty ? spec.emptyDims : spec.activeDims
      node.style.left = `${((spec.cx / BOARD_W) * 100).toFixed(3)}%`
      node.style.top = `${((spec.cy / BOARD_H) * 100).toFixed(3)}%`
      node.style.width = `${((dims[0] / BOARD_W) * 100).toFixed(3)}%`
      node.style.height = `${((dims[1] / BOARD_H) * 100).toFixed(3)}%`

      // Narrow-mode metallic spine pivot (hidden in wide mode via CSS, revealed @container <=519px)
      const pivot = el('span', 'sm-nr-pivot')
      pivot.setAttribute('aria-hidden', 'true')
      if (!isEmpty) {
        pivot.appendChild(createNodeIconSvg(nodeId, 'sm-nr-pivot-svg'))
      }
      node.appendChild(pivot)

      if (isEmpty && nodeId !== 'idle') {
        // Empty Satin Machined Dimple: native keyboard-accessible button (0 nested buttons, 0 dashed border)
        const wellBtn = el('button', 'sm-node-well sm-node-well--empty-btn')
        wellBtn.type = 'button'
        wellBtn.setAttribute('aria-label', `${label} (0)`)
        const iconWrap = el('span', 'sm-dimple-icon')
        iconWrap.setAttribute('aria-hidden', 'true')
        iconWrap.appendChild(createNodeIconSvg(nodeId, 'sm-well-svg'))
        wellBtn.appendChild(iconWrap)

        const sub = el('span', 'sm-well-sub-label')
        sub.appendChild(el('span', 'sm-well-sub-text', label))
        const zeroCnt = el('span', 'sm-well-sub-cnt bf-tabular-nums', '0')
        zeroCnt.setAttribute('data-sm-count', '0')
        sub.appendChild(zeroCnt)
        wellBtn.appendChild(sub)

        wellBtn.addEventListener('click', (e) => {
          e.stopPropagation()
          this.openStateSheet(nodeId, grouped)
        })
        node.appendChild(wellBtn)
      } else {
        const well = el('div', 'sm-node-well')
        const makeCapBtn = (): HTMLButtonElement => {
          const capBtn = el('button', 'sm-well-cap')
          capBtn.type = 'button'
          capBtn.setAttribute('aria-label', `${label} (${bots.length})`)
          capBtn.addEventListener('click', (e) => {
            e.stopPropagation()
            this.openStateSheet(nodeId, grouped)
          })
          return capBtn
        }

        if (nodeId === 'idle') {
          const cap = makeCapBtn()
          cap.appendChild(createNodeIconSvg('idle', 'sm-well-svg'))
          cap.appendChild(el('span', 'sm-well-lbl', label))
          const cntEl = el('span', 'sm-well-cnt bf-tabular-nums', String(bots.length))
          cntEl.setAttribute('data-sm-count', String(bots.length))
          cap.appendChild(cntEl)
          well.appendChild(cap)

          const row = el('div', 'sm-token-row is-stacked')
          for (const bot of bots.slice(0, effectiveCap)) {
            row.appendChild(this.buildTokenButton(bot, true, msg))
          }
          if (bots.length > effectiveCap) {
            const overflowCount = bots.length - effectiveCap
            const ovBtn = el('button', 'sm-plus-bead bf-tabular-nums', `+${overflowCount}`)
            ovBtn.type = 'button'
            ovBtn.setAttribute('data-sm-overflow', String(overflowCount))
            ovBtn.setAttribute(
              'aria-expanded',
              String(this.sheetOpen && this.sheetMode === 'state' && this.selectedState === 'idle')
            )
            ovBtn.title = `${label} (+${overflowCount})`
            ovBtn.addEventListener('click', (e) => {
              e.stopPropagation()
              this.openStateSheet('idle', grouped)
            })
            row.appendChild(ovBtn)
          }
          well.appendChild(row)

          const pausedCount = allBots.filter((b) => b.paused === true).length
          if (pausedCount > 0) {
            const pausedBtn = el('button', 'sm-paused-tail bf-tabular-nums', `❚❚ ${pausedCount}`)
            pausedBtn.type = 'button'
            pausedBtn.setAttribute('data-sm-paused-tail', String(pausedCount))
            pausedBtn.title = msg.stateSheetPausedTitle
            pausedBtn.addEventListener('click', (e) => {
              e.stopPropagation()
              this.sheetMode = 'paused'
              this.selectedBotId = null
              this.sheetOpen = true
              this.userDismissedAutoSheet = false
              this.cb.nyReplyStore?.collapseSurface('state')
              this.renderCurrent()
            })
            well.appendChild(pausedBtn)
          }
          node.appendChild(well)
        } else if (nodeId === 'just_finished') {
          const primary = bots[0]
          const remainSec = computeJustFinishedRemainingSec(primary.justFinishedAt, nowMs)
          const totalSec = Math.max(1, Math.round(JUST_FINISHED_TTL_MS / 1000))
          const startOffset = Math.min(100, Math.max(0, Math.round(((totalSec - remainSec) / totalSec) * 100)))

          const gaugeWrap = el('div', 'sm-jf-gauge')
          const gaugeSvg = svgEl('svg')
          gaugeSvg.setAttribute('class', 'sm-jf-svg')
          gaugeSvg.setAttribute('viewBox', '0 0 42 42')
          gaugeSvg.setAttribute('aria-hidden', 'true')

          const trackCircle = svgEl('circle')
          trackCircle.setAttribute('class', 'sm-jf-track')
          trackCircle.setAttribute('cx', '21')
          trackCircle.setAttribute('cy', '21')
          trackCircle.setAttribute('r', '19')

          const progCircle = svgEl('circle')
          progCircle.setAttribute('class', 'sm-jf-prog')
          progCircle.setAttribute('cx', '21')
          progCircle.setAttribute('cy', '21')
          progCircle.setAttribute('r', '19')
          progCircle.setAttribute('pathLength', '100')
          progCircle.style.setProperty('--jf-start', String(startOffset))
          progCircle.style.setProperty('--jf-dur', `${Math.max(1, remainSec)}s`)

          gaugeSvg.appendChild(trackCircle)
          gaugeSvg.appendChild(progCircle)
          gaugeWrap.appendChild(gaugeSvg)
          gaugeWrap.appendChild(this.buildTokenButton(primary, false, msg))

          const metaCol = el('div', 'sm-jf-meta')
          const cap = makeCapBtn()
          cap.appendChild(el('span', 'sm-well-lbl', label))
          const cntEl = el('span', 'sm-well-cnt bf-tabular-nums', String(bots.length))
          cntEl.setAttribute('data-sm-count', String(bots.length))
          cap.appendChild(cntEl)
          metaCol.appendChild(cap)
          const secEl = el('span', 'sm-jf-sec bf-tabular-nums', `${remainSec}s`)
          this.jfSecEl = secEl
          this.jfPrimaryBotId = primary.id
          metaCol.appendChild(secEl)

          well.appendChild(gaugeWrap)
          well.appendChild(metaCol)

          if (bots.length > 1) {
            const overflowCount = bots.length - 1
            const ovBtn = el('button', 'sm-plus-bead bf-tabular-nums', `+${overflowCount}`)
            ovBtn.type = 'button'
            ovBtn.setAttribute('data-sm-overflow', String(overflowCount))
            ovBtn.addEventListener('click', (e) => {
              e.stopPropagation()
              this.openStateSheet('just_finished', grouped)
            })
            well.appendChild(ovBtn)
          }
          node.appendChild(well)
        } else {
          const cap = makeCapBtn()
          cap.appendChild(createNodeIconSvg(nodeId, 'sm-well-svg'))
          cap.appendChild(el('span', 'sm-well-lbl', label))
          const cntEl = el('span', 'sm-well-cnt bf-tabular-nums', String(bots.length))
          cntEl.setAttribute('data-sm-count', String(bots.length))
          cap.appendChild(cntEl)
          well.appendChild(cap)

          const visibleBots = bots.slice(0, effectiveCap)
          const hasOverflow = bots.length > effectiveCap
          const useStacked = hasOverflow || visibleBots.length > 3
          const row = el('div', `sm-token-row${useStacked ? ' is-stacked' : ''}`)
          for (const bot of visibleBots) {
            row.appendChild(this.buildTokenButton(bot, false, msg))
          }
          if (hasOverflow) {
            const overflowCount = bots.length - effectiveCap
            const ovBtn = el('button', 'sm-plus-bead bf-tabular-nums', `+${overflowCount}`)
            ovBtn.type = 'button'
            ovBtn.setAttribute('data-sm-overflow', String(overflowCount))
            ovBtn.setAttribute(
              'aria-expanded',
              String(this.sheetOpen && this.sheetMode === 'state' && this.selectedState === nodeId)
            )
            ovBtn.addEventListener('click', (e) => {
              e.stopPropagation()
              this.openStateSheet(nodeId, grouped)
            })
            row.appendChild(ovBtn)
          }
          well.appendChild(row)
          node.appendChild(well)
        }
      }

      node.addEventListener('click', (e) => {
        e.stopPropagation()
        this.openStateSheet(nodeId, grouped)
      })

      frag.appendChild(node)
    }

    layer.replaceChildren(frag)
  }

  private renderSheet(
    grouped: Record<StateMachineNodeId, FleetBotNode[]>,
    allBots: readonly FleetBotNode[],
    msg: UiMessages,
    nowMs: number
  ): void {
    const sheet = this.sheetEl
    if (!sheet) return
    this.sheetDwellEl = null
    this.sheetDwellBotId = null

    if (!this.sheetOpen) {
      sheet.hidden = true
      sheet.setAttribute('aria-hidden', 'true')
      sheet.setAttribute('data-sm-sheet', 'closed')
      sheet.classList.remove('is-open')
      sheet.classList.add('is-collapsed')
      sheet.replaceChildren()
      return
    }

    sheet.hidden = false
    sheet.setAttribute('aria-hidden', 'false')
    sheet.setAttribute('data-sm-sheet', 'open')
    sheet.classList.add('is-open')
    sheet.classList.remove('is-collapsed')

    const frag = document.createDocumentFragment()

    const makeCloseBtn = (): HTMLButtonElement => {
      const btn = el('button', 'sm-act-btn sm-act-btn--close', '×')
      btn.type = 'button'
      btn.setAttribute('data-sm-sheet-close', '1')
      btn.title = msg.stateSheetCloseTooltip
      btn.setAttribute('aria-label', msg.stateSheetCloseTooltip)
      btn.addEventListener('click', (e) => {
        e.stopPropagation()
        this.collapseSheet(true)
        this.renderCurrent()
      })
      return btn
    }

    const makeDetailBtn = (bot: FleetBotNode): HTMLButtonElement => {
      const btn = el('button', 'sm-act-btn sm-act-btn--detail')
      btn.type = 'button'
      btn.setAttribute('data-sm-open-detail', bot.id)
      btn.title = msg.receiptDetailTooltip
      btn.setAttribute('aria-label', `${bot.name} · ${msg.receiptDetailTooltip}`)
      btn.appendChild(createWindowsStackSvg('sm-act-svg'))
      btn.addEventListener('click', (e) => {
        e.stopPropagation()
        this.cb.onOpenBotDetail(bot, btn, { initialTab: 'tasks' })
      })
      return btn
    }

    if (this.sheetMode === 'paused') {
      const pausedBots = allBots.filter((b) => b.paused === true)
      const head = el('div', 'sm-sheet-head')
      head.appendChild(el('span', 'sm-sheet-name', `❚❚ ${msg.stateSheetPausedTitle}`))
      head.appendChild(el('span', 'sm-sheet-tag bf-tabular-nums', String(pausedBots.length)))
      const acts = el('div', 'sm-sheet-acts')
      acts.appendChild(makeCloseBtn())
      head.appendChild(acts)
      frag.appendChild(head)

      const list = el('div', 'sm-sheet-list')
      if (pausedBots.length === 0) {
        list.appendChild(el('div', 'sm-sheet-empty', msg.stateSheetEmpty))
      } else {
        for (const bot of pausedBots) {
          list.appendChild(this.buildSheetBotRow(bot, msg, makeDetailBtn(bot)))
        }
      }
      frag.appendChild(list)
      sheet.replaceChildren(frag)
      return
    }

    const selectedBot =
      this.sheetMode === 'bot' && this.selectedBotId
        ? allBots.find((b) => b.id === this.selectedBotId) ?? null
        : null

    if (selectedBot) {
      const nodeId = mapBotStateToNodeId(selectedBot.state)
      const head = el('div', 'sm-sheet-head')

      const av = el('span', 'sm-sheet-av')
      this.populateBotAvatar(av, selectedBot)
      head.appendChild(av)
      head.appendChild(el('span', 'sm-sheet-name', selectedBot.name))

      const tagParts = [
        selectedBot.state === 'running_needs_you'
          ? msg.stateSheetRunningNeedsYou
          : getNodeLabel(nodeId, msg)
      ]
      if (selectedBot.paused) tagParts.push(`❚❚ ${msg.badgePaused}`)
      head.appendChild(el('span', `sm-sheet-tag t-${NODE_SPECS[nodeId].tone}`, tagParts.join(' · ')))

      const dwellText =
        nodeId === 'just_finished'
          ? `${computeJustFinishedRemainingSec(selectedBot.justFinishedAt, nowMs)}s`
          : formatObservedDwell(
              this.history?.observedStateSinceByBotId[selectedBot.id],
              nowMs,
              msg.stateSheetDwellBaseline
            )
      const dwellEl = el('span', 'sm-sheet-dwell bf-tabular-nums', dwellText)
      this.sheetDwellEl = dwellEl
      this.sheetDwellBotId = selectedBot.id
      head.appendChild(dwellEl)

      const acts = el('div', 'sm-sheet-acts')
      if (nodeId === 'needs_you' && selectedBot.needsYouItems.length > 1) {
        const swBtn = el(
          'button',
          'sm-act-btn bf-tabular-nums',
          `${msg.stateSheetNeedsYouPager(
            Math.min(this.selectedNyIndex, selectedBot.needsYouItems.length - 1) + 1,
            selectedBot.needsYouItems.length
          )} ▾`
        )
        swBtn.type = 'button'
        swBtn.addEventListener('click', (e) => {
          e.stopPropagation()
          this.selectedNyIndex = (this.selectedNyIndex + 1) % selectedBot.needsYouItems.length
          this.ensureNeedsYouOpenInStore(selectedBot)
          this.renderCurrent()
        })
        acts.appendChild(swBtn)
      }

      const jumpBtn = el('button', 'sm-act-btn', `↗ ${msg.stateSheetOpenChat}`)
      jumpBtn.type = 'button'
      jumpBtn.addEventListener('click', (e) => {
        e.stopPropagation()
        const activeItem = selectedBot.needsYouItems[Math.min(this.selectedNyIndex, Math.max(0, selectedBot.needsYouItems.length - 1))]
        if (nodeId === 'needs_you' && activeItem) {
          this.cb.onFocusNeedsYou(selectedBot.id, activeItem.uid, activeItem.chatId)
        } else {
          this.cb.onFocusBot(selectedBot)
        }
      })
      acts.appendChild(jumpBtn)
      acts.appendChild(makeDetailBtn(selectedBot))
      acts.appendChild(makeCloseBtn())
      head.appendChild(acts)
      frag.appendChild(head)

      if (nodeId === 'needs_you') {
        const activeItem = this.ensureNeedsYouOpenInStore(selectedBot)
        const ref = activeItem ? toNeedsYouRef(selectedBot, activeItem) : null
        if (ref && this.cb.nyReplyStore) {
          const panel = this.cb.nyReplyStore.getOrCreatePanel('state', ref, msg, {
            showHeader: false,
            showNativeJumpInFooter: false,
            onFocusNative: () =>
              this.cb.onFocusNeedsYou(selectedBot.id, ref.itemUid, ref.chatId)
          })
          // Single-layer direct mount: ZERO extra wrapper card around NeedsYouReplyPanel
          frag.appendChild(panel.el)
        } else if (activeItem) {
          const fallbackRow = el('div', 'sm-sheet-row is-static')
          fallbackRow.appendChild(
            el('div', 'sm-sheet-row-sub', activeItem.question || activeItem.title)
          )
          frag.appendChild(fallbackRow)
        }
      } else {
        const body = el('div', 'sm-sheet-body')
        if (selectedBot.workers.length > 0) {
          const wkList = el('div', 'sm-sheet-list')
          for (const wk of selectedBot.workers.slice(0, 4)) {
            const row = el('div', 'sm-sheet-row is-static')
            const info = el('div', 'sm-sheet-row-info')
            info.appendChild(el('div', 'sm-sheet-row-title', wk.taskTitle || wk.name))
            if (wk.branch) {
              info.appendChild(el('div', 'sm-sheet-row-sub', wk.branch))
            }
            row.appendChild(info)
            if (wk.prLink && isSafeExternalUrl(wk.prLink.url)) {
              const prBtn = el('button', 'sm-act-btn', `${wk.prLink.label} ↗`)
              prBtn.type = 'button'
              const prUrl = wk.prLink.url
              prBtn.addEventListener('click', (e) => {
                e.stopPropagation()
                this.cb.onOpenExternalPr(prUrl)
              })
              row.appendChild(prBtn)
            }
            wkList.appendChild(row)
          }
          body.appendChild(wkList)
        } else {
          const summaryRow = el('div', 'sm-sheet-row is-static')
          const info = el('div', 'sm-sheet-row-info')
          const subText =
            (nodeId === 'waiting' && selectedBot.waitingLabel) ||
            selectedBot.specialty ||
            getNodeLabel(nodeId, msg)
          info.appendChild(el('div', 'sm-sheet-row-sub', subText))
          summaryRow.appendChild(info)

          const peer = selectedBot.peerEdges[0]
          if (peer) {
            const peerBtn = el('button', 'sm-act-btn', `↗ ${peer.peerBotName}`)
            peerBtn.type = 'button'
            peerBtn.addEventListener('click', (e) => {
              e.stopPropagation()
              this.cb.onFocusPeerCollab(peer.peerBotId, peer.targetChatId, peer.topicShort)
            })
            summaryRow.appendChild(peerBtn)
          }
          body.appendChild(summaryRow)
        }
        frag.appendChild(body)
      }

      sheet.replaceChildren(frag)
      return
    }

    // State list mode (clicking a state socket or +N overflow bead)
    const stateId = this.selectedState ?? 'idle'
    const botsInState = grouped[stateId]
    const head = el('div', 'sm-sheet-head')
    head.appendChild(el('span', 'sm-sheet-name', getNodeLabel(stateId, msg)))
    head.appendChild(
      el('span', `sm-sheet-tag t-${NODE_SPECS[stateId].tone} bf-tabular-nums`, String(botsInState.length))
    )
    const acts = el('div', 'sm-sheet-acts')
    acts.appendChild(makeCloseBtn())
    head.appendChild(acts)
    frag.appendChild(head)

    const list = el('div', 'sm-sheet-list')
    if (botsInState.length === 0) {
      list.appendChild(el('div', 'sm-sheet-empty', msg.stateSheetEmpty))
    } else {
      for (const bot of botsInState) {
        list.appendChild(this.buildSheetBotRow(bot, msg, makeDetailBtn(bot)))
      }
    }
    frag.appendChild(list)
    sheet.replaceChildren(frag)
  }

  private buildSheetBotRow(
    bot: FleetBotNode,
    msg: UiMessages,
    detailBtn: HTMLButtonElement
  ): HTMLElement {
    const row = el('div', 'sm-sheet-row')
    row.setAttribute('data-sm-sheet-bot', bot.id)
    row.setAttribute('role', 'button')
    row.tabIndex = 0

    const av = el('span', 'sm-sheet-av')
    this.populateBotAvatar(av, bot)
    row.appendChild(av)

    const info = el('div', 'sm-sheet-row-info')
    const titleParts = [bot.name]
    if (bot.paused) titleParts.push('❚❚')
    if (bot.runningWorkerCount > 0) titleParts.push(msg.stateSheetWorkerCount(bot.runningWorkerCount))
    info.appendChild(el('div', 'sm-sheet-row-title', titleParts.join(' · ')))

    const nodeId = mapBotStateToNodeId(bot.state)
    const subText =
      (nodeId === 'needs_you' && (bot.needsYouItems[0]?.question || bot.needsYouItems[0]?.title)) ||
      (nodeId === 'waiting' && bot.waitingLabel) ||
      bot.specialty ||
      getNodeLabel(nodeId, msg)
    info.appendChild(el('div', 'sm-sheet-row-sub', subText))
    row.appendChild(info)
    row.appendChild(detailBtn)

    row.addEventListener('click', (e) => {
      e.stopPropagation()
      this.openBotSheet(bot)
    })
    row.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault()
        e.stopPropagation()
        this.openBotSheet(bot)
      }
    })

    return row
  }
}
