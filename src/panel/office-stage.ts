import { type FleetBotNode, type FleetGroup, getBotStatePriority } from '../protocol.ts'
import { type LocaleCode, type UiMessages, getLocalizedGroupName } from './i18n.ts'
import {
  type NeedsYouReplyItemRef,
  type NeedsYouReplyStore,
  createPaperPlaneSvg
} from './needs-you-reply.ts'
import {
  createAlertTriangleSvg,
  createBellSvg,
  createCheckSvg,
  createWindowsStackSvg,
  svgEl
} from './svg-icons.ts'

export const OFFICE_WIDE_BREAKPOINT_PX = 560
export const OFFICE_MAX_VISIBLE_VISITORS = 2

export type OfficeLayoutMode = 'wide' | 'narrow'

export function resolveOfficeLayoutMode(width: number): OfficeLayoutMode {
  return width >= OFFICE_WIDE_BREAKPOINT_PX ? 'wide' : 'narrow'
}

export interface OfficeStageCallbacks {
  populateAvatarSlot: (slot: HTMLElement, bot: FleetBotNode) => void
  getOpenChatsCount: (botId: string) => number | null
  onFocusBot: (bot: FleetBotNode) => void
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
  onFocusNeedsYou?: (botId: string, itemUid?: string, chatId?: string | null) => void
  nyReplyStore?: NeedsYouReplyStore
  prefersReducedMotion: () => boolean
}

export interface OfficeStageUpdateInput {
  groups: readonly FleetGroup[]
  bots: readonly FleetBotNode[]
  width: number
  locale: LocaleCode
  msg: UiMessages
  organizeMode?: boolean
}

interface Point2D {
  x: number
  y: number
}

interface CrossOfficeVisit {
  helper: FleetBotNode
  lead: FleetBotNode
  targetRoomId: string
  targetChatId: string | null
  topicShort: string | null
  updatedAt: number
}

interface ResolvedVisitorEntry extends CrossOfficeVisit {
  kind: 'primary' | 'holo'
  totalPresence: number
}

interface BotPresenceInfo {
  isDispatched: boolean
  primaryRoomId: string
  primaryVisit: ResolvedVisitorEntry | null
  holoVisits: ResolvedVisitorEntry[]
  totalPresence: number
}

interface ActiveWalk {
  botId: string
  waypoints: Point2D[]
  totalLen: number
  startTime: number
  duration: number
  targetRoomId: string
  currentPt: Point2D
  pawnEl: HTMLElement
}

const MAX_CONCURRENT_WALKS = 8
const WALK_COOLDOWN_MS = 400
const ROOM_ACCENT_PALETTE = [
  '#38bdf8',
  '#a78bfa',
  '#10b981',
  '#f59e0b',
  '#fb7185',
  '#22d3ee'
] as const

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

function escapeAttr(value: string): string {
  return value.replace(/\\/g, '\\\\').replace(/"/g, '\\"')
}

function hashRoomColor(groupId: string, index: number): string {
  let hash = 0
  for (let i = 0; i < groupId.length; i += 1) {
    hash = ((hash << 5) - hash + groupId.charCodeAt(i)) | 0
  }
  const slot = Math.abs(hash + index) % ROOM_ACCENT_PALETTE.length
  return ROOM_ACCENT_PALETTE[slot]
}

function visitUrgencyRank(lead: FleetBotNode): number {
  if (lead.state === 'needs_you' || lead.state === 'running_needs_you') return 0
  if (lead.state === 'error') return 1
  return 2
}

function isNeedsYouState(state: FleetBotNode['state']): boolean {
  return state === 'needs_you' || state === 'running_needs_you'
}

function isWorkingAtDeskState(state: FleetBotNode['state']): boolean {
  return state === 'running' || state === 'running_needs_you' || state === 'needs_you'
}

function normalizeVisualState(state: FleetBotNode['state']): string {
  if (state === 'running_needs_you' || state === 'needs_you') return 'needs-you'
  if (state === 'running') return 'working'
  return state
}

function easeOutCubic(t: number): number {
  return 1 - Math.pow(1 - t, 3)
}

function samplePolyline(pts: readonly Point2D[], dist: number): Point2D {
  let acc = 0
  for (let i = 1; i < pts.length; i += 1) {
    const seg = Math.hypot(pts[i].x - pts[i - 1].x, pts[i].y - pts[i - 1].y)
    if (acc + seg >= dist || i === pts.length - 1) {
      const localT = seg > 0 ? Math.min(1, Math.max(0, (dist - acc) / seg)) : 1
      return {
        x: pts[i - 1].x + (pts[i].x - pts[i - 1].x) * localT,
        y: pts[i - 1].y + (pts[i].y - pts[i - 1].y) * localT
      }
    }
    acc += seg
  }
  return pts[pts.length - 1]
}

function resolveCrossOfficePresence(
  bots: readonly FleetBotNode[]
): {
  presenceByBotId: Map<string, BotPresenceInfo>
  visitorsByRoomId: Map<string, ResolvedVisitorEntry[]>
} {
  const botById = new Map<string, FleetBotNode>()
  for (const bot of bots) botById.set(bot.id, bot)

  const visitsByHelperRoom = new Map<string, CrossOfficeVisit>()

  const upsertVisit = (candidate: CrossOfficeVisit): void => {
    const key = `${candidate.helper.id}::${candidate.targetRoomId}`
    const prev = visitsByHelperRoom.get(key)
    if (!prev) {
      visitsByHelperRoom.set(key, candidate)
      return
    }
    const prevRank = visitUrgencyRank(prev.lead)
    const nextRank = visitUrgencyRank(candidate.lead)
    const better =
      nextRank < prevRank ||
      (nextRank === prevRank && candidate.updatedAt < prev.updatedAt) ||
      (nextRank === prevRank &&
        candidate.updatedAt === prev.updatedAt &&
        !prev.targetChatId &&
        Boolean(candidate.targetChatId))
    if (better) {
      visitsByHelperRoom.set(key, {
        ...candidate,
        targetChatId: candidate.targetChatId ?? prev.targetChatId,
        topicShort: candidate.topicShort || prev.topicShort
      })
    } else if (!prev.targetChatId && candidate.targetChatId) {
      visitsByHelperRoom.set(key, {
        ...prev,
        targetChatId: candidate.targetChatId,
        topicShort: prev.topicShort || candidate.topicShort
      })
    }
  }

  for (const bot of bots) {
    for (const edge of bot.peerEdges) {
      if (edge.kind !== 'pending') continue
      if (edge.direction === 'inbound') {
        const lead = botById.get(edge.peerBotId)
        if (!lead || lead.groupId === bot.groupId) continue
        upsertVisit({
          helper: bot,
          lead,
          targetRoomId: lead.groupId,
          targetChatId: edge.targetChatId ?? null,
          topicShort: edge.topicShort || null,
          updatedAt: typeof edge.updatedAt === 'number' ? edge.updatedAt : Number.MAX_SAFE_INTEGER
        })
      } else if (edge.direction === 'outbound') {
        const helper = botById.get(edge.peerBotId)
        if (!helper || helper.groupId === bot.groupId) continue
        upsertVisit({
          helper,
          lead: bot,
          targetRoomId: bot.groupId,
          targetChatId: edge.targetChatId ?? null,
          topicShort: edge.topicShort || null,
          updatedAt: typeof edge.updatedAt === 'number' ? edge.updatedAt : Number.MAX_SAFE_INTEGER
        })
      }
    }
  }

  const visitsByHelper = new Map<string, CrossOfficeVisit[]>()
  for (const visit of visitsByHelperRoom.values()) {
    const arr = visitsByHelper.get(visit.helper.id) ?? []
    arr.push(visit)
    visitsByHelper.set(visit.helper.id, arr)
  }

  const presenceByBotId = new Map<string, BotPresenceInfo>()
  const visitorsByRoomId = new Map<string, ResolvedVisitorEntry[]>()

  for (const bot of bots) {
    const rawVisits = visitsByHelper.get(bot.id) ?? []
    if (rawVisits.length === 0) {
      presenceByBotId.set(bot.id, {
        isDispatched: false,
        primaryRoomId: bot.groupId,
        primaryVisit: null,
        holoVisits: [],
        totalPresence: 0
      })
      continue
    }

    rawVisits.sort(
      (a, b) =>
        visitUrgencyRank(a.lead) - visitUrgencyRank(b.lead) ||
        a.updatedAt - b.updatedAt ||
        a.targetRoomId.localeCompare(b.targetRoomId)
    )

    const totalPresence = rawVisits.length
    const primaryVisit: ResolvedVisitorEntry = {
      ...rawVisits[0],
      kind: 'primary',
      totalPresence
    }
    const holoVisits: ResolvedVisitorEntry[] = rawVisits.slice(1).map((v) => ({
      ...v,
      kind: 'holo',
      totalPresence
    }))

    presenceByBotId.set(bot.id, {
      isDispatched: true,
      primaryRoomId: primaryVisit.targetRoomId,
      primaryVisit,
      holoVisits,
      totalPresence
    })

    for (const entry of [primaryVisit, ...holoVisits]) {
      const list = visitorsByRoomId.get(entry.targetRoomId) ?? []
      list.push(entry)
      visitorsByRoomId.set(entry.targetRoomId, list)
    }
  }

  for (const list of visitorsByRoomId.values()) {
    list.sort(
      (a, b) =>
        (a.kind === 'primary' ? 0 : 1) - (b.kind === 'primary' ? 0 : 1) ||
        getBotStatePriority(a.helper.state) - getBotStatePriority(b.helper.state) ||
        a.updatedAt - b.updatedAt ||
        a.helper.id.localeCompare(b.helper.id)
    )
  }

  return { presenceByBotId, visitorsByRoomId }
}

export class OfficeStageController {
  private readonly host: HTMLElement
  private readonly callbacks: OfficeStageCallbacks

  private stageEl: HTMLElement | null = null
  private corridorEl: HTMLElement | null = null
  private gridEl: HTMLElement | null = null
  private resonanceSvg: SVGSVGElement | null = null
  private walkLayerEl: HTMLElement | null = null
  private replySlotEl: HTMLElement | null = null
  private lastMsg: UiMessages | null = null
  private lastLayoutMode: OfficeLayoutMode = 'wide'
  private lastNySurfaceSig = ''
  private lastClickedPlacardEl: HTMLElement | null = null
  private unsubscribeNyStore: (() => void) | null = null

  private hidden = false
  private disposed = false
  private hasInitializedLocations = false
  private hoveredBotId: string | null = null
  private latestPresence = new Map<string, BotPresenceInfo>()
  private latestBotsById = new Map<string, FleetBotNode>()
  private latestRoomColorById = new Map<string, string>()

  private prevPrimaryRoomByBot = new Map<string, string>()
  private lastWalkStartedAtByBot = new Map<string, number>()
  private activeWalks = new Map<string, ActiveWalk>()
  private rafId: number | null = null

  private readonly boundStepWalks: (ts: number) => void
  private readonly boundVisibilityChange: () => void

  constructor(host: HTMLElement, callbacks: OfficeStageCallbacks) {
    this.host = host
    this.callbacks = callbacks
    this.boundStepWalks = (ts) => this.stepWalks(ts)
    this.boundVisibilityChange = () => {
      if (typeof document !== 'undefined' && document.hidden) {
        this.stopAllWalksAndCancelRaf()
      }
    }
    if (typeof document !== 'undefined' && typeof document.addEventListener === 'function') {
      document.addEventListener('visibilitychange', this.boundVisibilityChange)
    }
    if (callbacks.nyReplyStore) {
      this.unsubscribeNyStore = callbacks.nyReplyStore.subscribe(() => {
        if (this.disposed || this.hidden) return
        const sig = callbacks.nyReplyStore!.getSurfaceRenderSig('office')
        if (sig === this.lastNySurfaceSig) return
        this.lastNySurfaceSig = sig
        this.syncPlacardDispatchedStates()
        this.syncReplySlot()
      })
    }
  }

  private nowMs(): number {
    if (typeof performance !== 'undefined' && typeof performance.now === 'function') {
      return performance.now()
    }
    return Date.now()
  }

  private isDocumentHidden(): boolean {
    return typeof document !== 'undefined' && Boolean(document.hidden)
  }

  private ensureStageScaffold(msg: UiMessages): HTMLElement {
    if (this.stageEl && this.stageEl.parentElement === this.host) {
      this.stageEl.setAttribute('aria-label', msg.officeStageAriaLabel)
      return this.stageEl
    }

    const stage = el('section', 'bf-office-stage')
    stage.setAttribute('role', 'region')
    stage.setAttribute('aria-label', msg.officeStageAriaLabel)

    const corridor = el('div', 'bf-office-corridor')
    corridor.setAttribute('aria-hidden', 'true')

    const grid = el('div', 'bf-office-grid')

    const resonance = svgEl('svg')
    resonance.setAttribute('class', 'bf-office-resonance-layer')
    resonance.setAttribute('aria-hidden', 'true')

    const walkLayer = el('div', 'bf-office-walk-layer')
    walkLayer.setAttribute('aria-hidden', 'true')

    const replySlot = el('div', 'bf-office-reply-slot')
    replySlot.hidden = true

    stage.appendChild(corridor)
    stage.appendChild(grid)
    stage.appendChild(resonance)
    stage.appendChild(walkLayer)
    stage.appendChild(replySlot)
    stage.addEventListener('mouseleave', () => this.setHoveredBot(null))

    this.host.replaceChildren(stage)
    this.stageEl = stage
    this.corridorEl = corridor
    this.gridEl = grid
    this.resonanceSvg = resonance
    this.walkLayerEl = walkLayer
    this.replySlotEl = replySlot
    return stage
  }

  update(input: OfficeStageUpdateInput): void {
    if (this.disposed) return

    const { groups, bots, width, locale, msg, organizeMode = false } = input
    this.lastMsg = msg
    const stage = this.ensureStageScaffold(msg)
    const layoutMode = resolveOfficeLayoutMode(width)
    this.lastLayoutMode = layoutMode
    const corridorPosition = layoutMode === 'wide' ? 'center' : 'left'
    stage.dataset.officeLayout = layoutMode
    stage.dataset.corridorPosition = corridorPosition

    const { presenceByBotId, visitorsByRoomId } = resolveCrossOfficePresence(bots)
    this.latestPresence = presenceByBotId
    this.latestBotsById = new Map(bots.map((b) => [b.id, b]))

    const residentsByGroup = new Map<string, FleetBotNode[]>()
    for (const bot of bots) {
      const list = residentsByGroup.get(bot.groupId) ?? []
      list.push(bot)
      residentsByGroup.set(bot.groupId, list)
    }
    for (const list of residentsByGroup.values()) {
      list.sort(
        (a, b) =>
          getBotStatePriority(a.state) - getBotStatePriority(b.state) ||
          a.name.localeCompare(b.name)
      )
    }

    const sortedGroups = [...groups].sort(
      (a, b) => a.order - b.order || a.id.localeCompare(b.id)
    )
    const visibleGroups = sortedGroups.filter((grp) => {
      if (organizeMode) return true
      const residents = residentsByGroup.get(grp.id)
      const visitors = visitorsByRoomId.get(grp.id)
      return (residents !== undefined && residents.length > 0) || (visitors !== undefined && visitors.length > 0)
    })

    const roomNameById = new Map<string, string>()
    const roomColorById = new Map<string, string>()
    sortedGroups.forEach((grp, idx) => {
      roomNameById.set(grp.id, getLocalizedGroupName(grp, locale))
      roomColorById.set(grp.id, hashRoomColor(grp.id, idx))
    })
    this.latestRoomColorById = roomColorById

    // Capture pre-update anchor positions for bots that are about to move cross-office
    const prevPoints = new Map<string, Point2D>()
    if (this.hasInitializedLocations && this.gridEl) {
      for (const bot of bots) {
        const prevRoom = this.prevPrimaryRoomByBot.get(bot.id)
        const nextPresence = presenceByBotId.get(bot.id)
        const nextRoom = nextPresence ? nextPresence.primaryRoomId : bot.groupId
        if (prevRoom && prevRoom !== nextRoom) {
          const pt = this.measureBotSeatPoint(bot.id, prevRoom)
          if (pt) prevPoints.set(bot.id, pt)
        }
      }
    }

    const gridFrag = document.createDocumentFragment()
    visibleGroups.forEach((grp, idx) => {
      const residents = residentsByGroup.get(grp.id) ?? []
      const visitors = visitorsByRoomId.get(grp.id) ?? []
      const roomEl = this.buildRoomElement({
        group: grp,
        roomIndex: idx,
        roomName: roomNameById.get(grp.id) ?? grp.name,
        roomColor: roomColorById.get(grp.id) ?? ROOM_ACCENT_PALETTE[0],
        residents,
        visitors,
        presenceByBotId,
        roomNameById,
        roomColorById,
        layoutMode,
        msg
      })
      gridFrag.appendChild(roomEl)
    })

    this.gridEl?.replaceChildren(gridFrag)

    // Reconcile cross-office transitions & on-demand rAF walks
    const currentBotIds = new Set(bots.map((b) => b.id))
    for (const staleId of [...this.prevPrimaryRoomByBot.keys()]) {
      if (!currentBotIds.has(staleId)) {
        this.prevPrimaryRoomByBot.delete(staleId)
        this.lastWalkStartedAtByBot.delete(staleId)
        this.cancelWalkForBot(staleId)
      }
    }

    const canAnimate =
      !this.hidden && !this.isDocumentHidden() && !this.callbacks.prefersReducedMotion()
    const nowTs = this.nowMs()

    if (!this.hasInitializedLocations) {
      for (const bot of bots) {
        const presence = presenceByBotId.get(bot.id)
        this.prevPrimaryRoomByBot.set(bot.id, presence ? presence.primaryRoomId : bot.groupId)
      }
      this.hasInitializedLocations = true
    } else {
      for (const bot of bots) {
        const presence = presenceByBotId.get(bot.id)
        const nextRoom = presence ? presence.primaryRoomId : bot.groupId
        const prevRoom = this.prevPrimaryRoomByBot.get(bot.id)
        this.prevPrimaryRoomByBot.set(bot.id, nextRoom)

        if (!prevRoom || prevRoom === nextRoom) continue

        if (!canAnimate) {
          this.cancelWalkForBot(bot.id)
          continue
        }

        const lastStart = this.lastWalkStartedAtByBot.get(bot.id) ?? -Infinity
        if (nowTs - lastStart < WALK_COOLDOWN_MS) {
          this.cancelWalkForBot(bot.id)
          continue
        }

        if (!this.activeWalks.has(bot.id) && this.activeWalks.size >= MAX_CONCURRENT_WALKS) {
          continue
        }

        this.startWalk(bot, prevRoom, nextRoom, prevPoints.get(bot.id) ?? null, nowTs)
      }
    }

    if (this.hoveredBotId) {
      this.hoveredBotId = null
      this.clearResonanceBeams()
    }
    this.syncReplySlot()
  }

  setHidden(hidden: boolean): void {
    this.hidden = hidden
    if (hidden) {
      this.hoveredBotId = null
      this.clearResonanceBeams()
      this.stopAllWalksAndCancelRaf()
    }
  }

  getActiveWalkCount(): number {
    return this.activeWalks.size
  }

  dispose(): void {
    this.disposed = true
    this.unsubscribeNyStore?.()
    this.unsubscribeNyStore = null
    this.hoveredBotId = null
    this.clearResonanceBeams()
    this.stopAllWalksAndCancelRaf()
    this.prevPrimaryRoomByBot.clear()
    this.lastWalkStartedAtByBot.clear()
    if (typeof document !== 'undefined' && typeof document.removeEventListener === 'function') {
      document.removeEventListener('visibilitychange', this.boundVisibilityChange)
    }
  }

  private buildRoomElement(params: {
    group: FleetGroup
    roomIndex: number
    roomName: string
    roomColor: string
    residents: readonly FleetBotNode[]
    visitors: readonly ResolvedVisitorEntry[]
    presenceByBotId: ReadonlyMap<string, BotPresenceInfo>
    roomNameById: ReadonlyMap<string, string>
    roomColorById: ReadonlyMap<string, string>
    layoutMode: OfficeLayoutMode
    msg: UiMessages
  }): HTMLElement {
    const {
      group,
      roomIndex,
      roomName,
      roomColor,
      residents,
      visitors,
      presenceByBotId,
      roomNameById,
      roomColorById,
      layoutMode,
      msg
    } = params

    const colClass = roomIndex % 2 === 0 ? 'bf-office-room--left' : 'bf-office-room--right'
    let residentsHere = 0
    let hasNeedsYou = false
    let allNeedsYouDispatched = true
    let hasError = false
    const nyStore = this.callbacks.nyReplyStore

    for (const bot of residents) {
      const p = presenceByBotId.get(bot.id)
      if (!p?.isDispatched) {
        residentsHere += 1
        if (isNeedsYouState(bot.state)) {
          hasNeedsYou = true
          if (!nyStore || !nyStore.areAllBotItemsDispatched(bot)) {
            allNeedsYouDispatched = false
          }
        }
        if (bot.state === 'error') hasError = true
      }
    }
    for (const v of visitors) {
      if (isNeedsYouState(v.helper.state)) {
        hasNeedsYou = true
        if (!nyStore || !nyStore.areAllBotItemsDispatched(v.helper)) {
          allNeedsYouDispatched = false
        }
      }
      if (v.helper.state === 'error') hasError = true
    }

    const roomClasses = ['bf-office-room', colClass]
    if (hasNeedsYou) roomClasses.push('has-needs-you')
    if (hasNeedsYou && allNeedsYouDispatched) roomClasses.push('is-ny-dispatched')
    if (hasError) roomClasses.push('has-error')

    const roomEl = el('section', roomClasses.join(' '))
    roomEl.dataset.officeRoom = group.id

    const doorEl = el('div', 'bf-office-door')
    doorEl.dataset.doorRoom = group.id
    doorEl.setAttribute('aria-hidden', 'true')
    roomEl.appendChild(doorEl)

    // Header: color dot + room name + occupancy pill
    const header = el('div', 'bf-office-room-header')
    const titleWrap = el('div', 'bf-office-room-title-wrap')
    const dot = el('span', 'bf-office-room-dot')
    dot.style.background = roomColor
    dot.setAttribute('aria-hidden', 'true')
    titleWrap.appendChild(dot)
    const nameEl = el('span', 'bf-office-room-name', roomName)
    nameEl.title = roomName
    titleWrap.appendChild(nameEl)
    header.appendChild(titleWrap)

    const occupancyText =
      visitors.length > 0 ? `${residentsHere}+${visitors.length}` : String(residentsHere)
    const badgeEl = el('span', 'bf-office-room-badge bf-tabular-nums', occupancyText)
    header.appendChild(badgeEl)
    roomEl.appendChild(header)

    // Interior: resident desks + guest collaboration dock
    const interior = el('div', 'bf-office-room-interior')
    const deskRow = el('div', 'bf-office-desk-row')
    for (const bot of residents) {
      const presence = presenceByBotId.get(bot.id)
      deskRow.appendChild(
        this.buildResidentDesk(bot, presence ?? null, roomNameById, roomColorById, msg)
      )
    }
    interior.appendChild(deskRow)

    const shouldRenderGuestZone = visitors.length > 0 || (layoutMode === 'wide' && residents.length <= 2)
    if (shouldRenderGuestZone) {
      const guestZone = el(
        'div',
        `bf-office-guest-zone${visitors.length > 0 ? ' is-occupied' : ' is-empty'}`
      )
      guestZone.dataset.guestDock = group.id

      if (visitors.length === 0) {
        const emptySlot = el('div', 'bf-office-guest-empty')
        emptySlot.setAttribute('aria-hidden', 'true')
        const emptySvg = svgEl('svg')
        emptySvg.setAttribute('class', 'bf-office-guest-empty-svg')
        emptySvg.setAttribute('viewBox', '0 0 20 20')
        emptySvg.setAttribute('fill', 'none')
        const ring = svgEl('circle')
        ring.setAttribute('cx', '10')
        ring.setAttribute('cy', '10')
        ring.setAttribute('r', '6.5')
        ring.setAttribute('stroke', 'currentColor')
        ring.setAttribute('stroke-width', '1.4')
        ring.setAttribute('stroke-dasharray', '3 3')
        const plus = svgEl('path')
        plus.setAttribute('d', 'M10 7v6M7 10h6')
        plus.setAttribute('stroke', 'currentColor')
        plus.setAttribute('stroke-width', '1.4')
        plus.setAttribute('stroke-linecap', 'round')
        emptySvg.appendChild(ring)
        emptySvg.appendChild(plus)
        emptySlot.appendChild(emptySvg)
        guestZone.appendChild(emptySlot)
      } else {
        const visibleVisitors = visitors.slice(0, OFFICE_MAX_VISIBLE_VISITORS)
        visibleVisitors.forEach((visit, slotIdx) => {
          guestZone.appendChild(this.buildVisitorSeat(visit, slotIdx, msg))
        })

        const overflowCount = visitors.length - OFFICE_MAX_VISIBLE_VISITORS
        if (overflowCount > 0) {
          const overflowBtn = el(
            'button',
            'bf-office-visitor-overflow bf-tabular-nums',
            `+${overflowCount}`
          )
          overflowBtn.type = 'button'
          overflowBtn.dataset.officeVisitorOverflow = '1'
          overflowBtn.dataset.overflowCount = String(overflowCount)
          const tip = msg.officeVisitorOverflow(overflowCount)
          overflowBtn.title = tip
          overflowBtn.setAttribute('aria-label', tip)
          const firstHidden = visitors[OFFICE_MAX_VISIBLE_VISITORS]
          overflowBtn.addEventListener('click', (e) => {
            e.stopPropagation()
            if (firstHidden) {
              this.callbacks.onFocusPeerCollab(
                firstHidden.helper.id,
                firstHidden.targetChatId,
                firstHidden.topicShort
              )
            }
          })
          guestZone.appendChild(overflowBtn)
        }
      }

      interior.appendChild(guestZone)
    }

    roomEl.appendChild(interior)
    return roomEl
  }

  private buildResidentDesk(
    bot: FleetBotNode,
    presence: BotPresenceInfo | null,
    roomNameById: ReadonlyMap<string, string>,
    roomColorById: ReadonlyMap<string, string>,
    msg: UiMessages
  ): HTMLElement {
    const isDispatched = Boolean(presence?.isDispatched)
    const visualState = normalizeVisualState(bot.state)
    const workingAtDesk = !isDispatched && isWorkingAtDeskState(bot.state)
    const nyAllDispatched = Boolean(
      isNeedsYouState(bot.state) &&
        this.callbacks.nyReplyStore &&
        this.callbacks.nyReplyStore.areAllBotItemsDispatched(bot)
    )

    const deskClasses = ['bf-office-desk']
    if (workingAtDesk) deskClasses.push('is-working')
    if (isDispatched) deskClasses.push('is-dispatched')
    if (nyAllDispatched) deskClasses.push('is-ny-dispatched')
    if (this.activeWalks.has(bot.id) && !isDispatched) deskClasses.push('is-walking-target')

    const desk = el('div', deskClasses.join(' '))
    desk.dataset.stageBotId = bot.id
    desk.dataset.homeDesk = bot.id
    desk.dataset.state = visualState

    // Top-left subtle group-move trigger (Owner Q2 Phase 1: reuses existing bot-menu Popover)
    const menuBtn = el('button', 'bf-office-bot-menu-btn', '⋯')
    menuBtn.type = 'button'
    menuBtn.dataset.officeBotMenu = bot.id
    menuBtn.title = msg.botMenuTooltip
    menuBtn.setAttribute('aria-label', msg.botMenuLabel(bot.name))
    menuBtn.setAttribute('aria-haspopup', 'menu')
    menuBtn.addEventListener('click', (e) => {
      e.stopPropagation()
      this.callbacks.onOpenBotMenu(bot, menuBtn)
    })
    desk.appendChild(menuBtn)

    // Top-right desk-corner Chats button (Zero IPC: reads openChatsCountCache only!)
    const cachedChats = this.callbacks.getOpenChatsCount(bot.id)
    const showChatsNum = cachedChats !== null && cachedChats >= 2
    const chatsBtn = el(
      'button',
      `bf-office-chats-btn bf-tabular-nums${showChatsNum ? ' has-multi' : ' is-single'}`
    )
    chatsBtn.type = 'button'
    chatsBtn.dataset.officeChatsBtn = bot.id
    const chatsLabel = msg.cardDrawerButton(cachedChats)
    chatsBtn.title = `${bot.name} — ${chatsLabel}`
    chatsBtn.setAttribute('aria-label', `${bot.name} — ${chatsLabel}`)
    chatsBtn.appendChild(createWindowsStackSvg('bf-office-chats-svg'))
    if (showChatsNum) {
      chatsBtn.appendChild(el('span', 'bf-office-chats-count', String(cachedChats)))
    }
    chatsBtn.addEventListener('click', (e) => {
      e.stopPropagation()
      this.callbacks.onOpenBotDetail(bot, chatsBtn, { initialTab: 'chats' })
    })
    desk.appendChild(chatsBtn)

    // Center occupant: either Home Ghost Dock (if visiting elsewhere) or Resident Actor
    if (isDispatched && presence) {
      const targetRoomId = presence.primaryRoomId
      const targetRoomName = roomNameById.get(targetRoomId) ?? targetRoomId
      const targetColor = roomColorById.get(targetRoomId) ?? ROOM_ACCENT_PALETTE[0]
      const ghostTip = msg.officeGhostDockTooltip(targetRoomName)

      const ghostBtn = el('button', 'bf-office-ghost-dock')
      ghostBtn.type = 'button'
      ghostBtn.dataset.officeGhostBot = bot.id
      ghostBtn.dataset.officeBotFocus = bot.id
      ghostBtn.dataset.botId = bot.id
      ghostBtn.title = `${bot.name} — ${ghostTip}`
      ghostBtn.setAttribute('aria-label', `${bot.name} — ${ghostTip}`)

      const silhouette = el('span', 'bf-office-ghost-silhouette', '↗')
      silhouette.setAttribute('aria-hidden', 'true')
      ghostBtn.appendChild(silhouette)

      const plate = el('span', 'bf-office-ghost-plate')
      const plateDot = el('span', 'bf-office-ghost-dot')
      plateDot.style.background = targetColor
      plateDot.setAttribute('aria-hidden', 'true')
      plate.appendChild(plateDot)
      plate.appendChild(el('span', 'bf-office-ghost-room', targetRoomName))
      ghostBtn.appendChild(plate)

      ghostBtn.appendChild(el('span', 'bf-office-ghost-name', bot.name))

      ghostBtn.addEventListener('click', (e) => {
        e.stopPropagation()
        this.callbacks.onFocusBot(bot)
      })
      ghostBtn.addEventListener('mouseenter', () => this.setHoveredBot(bot.id))
      ghostBtn.addEventListener('mouseleave', () => this.setHoveredBot(null))
      ghostBtn.addEventListener('focus', () => this.setHoveredBot(bot.id))
      ghostBtn.addEventListener('blur', () => this.setHoveredBot(null))
      desk.appendChild(ghostBtn)
    } else {
      const actorWrap = el('div', 'bf-office-actor-wrap')
      const actorBtn = el('button', 'bf-office-actor-btn')
      actorBtn.type = 'button'
      actorBtn.dataset.officeBotFocus = bot.id
      actorBtn.dataset.botId = bot.id
      actorBtn.dataset.state = visualState
      actorBtn.title = bot.specialty ? `${bot.name} — ${bot.specialty}` : bot.name
      actorBtn.setAttribute('aria-label', msg.botCardAriaLabel(bot.name))

      actorBtn.appendChild(this.buildActorFigure(bot, 'resident', 0, msg))
      actorBtn.appendChild(el('span', 'bf-office-actor-name', bot.name))

      actorBtn.addEventListener('click', (e) => {
        e.stopPropagation()
        this.callbacks.onFocusBot(bot)
      })
      actorWrap.appendChild(actorBtn)
      const placard = this.buildNeedsYouPlacard(bot, msg)
      if (placard) actorWrap.appendChild(placard)
      desk.appendChild(actorWrap)
    }

    // Desk front edge: laptop light bar + clickable Worker micro-dots (opens Tasks tab)
    const edgeBar = el('div', 'bf-office-desk-edge')
    const laptop = el('span', 'bf-office-laptop')
    laptop.setAttribute('aria-hidden', 'true')
    edgeBar.appendChild(laptop)

    const workerCount = Math.max(bot.workers.length, bot.runningWorkerCount)
    if (workerCount > 0) {
      const workersBtn = el('button', 'bf-office-workers-btn bf-tabular-nums')
      workersBtn.type = 'button'
      workersBtn.dataset.officeWorkerLights = bot.id
      const workerSummary =
        bot.workers.length > 0
          ? bot.workers
              .slice(0, 3)
              .map((w) => w.taskTitle || w.name)
              .join(' / ')
          : msg.detailTabTasksCount(workerCount)
      workersBtn.title = workerSummary
      workersBtn.setAttribute('aria-label', `${bot.name} — ${msg.detailTabTasksCount(workerCount)}`)

      const dotsToRender = Math.min(3, workerCount)
      for (let i = 0; i < dotsToRender; i += 1) {
        const w = bot.workers[i]
        const dotCls =
          w?.state === 'failed'
            ? 'is-error'
            : w?.state === 'blocked'
              ? 'is-amber'
              : w?.state === 'done'
                ? 'is-done'
                : w?.state === 'waiting'
                  ? 'is-waiting'
                  : 'is-running'
        const wDot = el('span', `bf-office-w-dot ${dotCls}`)
        wDot.setAttribute('aria-hidden', 'true')
        workersBtn.appendChild(wDot)
      }
      if (workerCount > 3) {
        workersBtn.appendChild(el('span', 'bf-office-w-extra', `+${workerCount - 3}`))
      }
      workersBtn.addEventListener('click', (e) => {
        e.stopPropagation()
        this.callbacks.onOpenBotDetail(bot, workersBtn, { initialTab: 'tasks' })
      })
      edgeBar.appendChild(workersBtn)
    }

    desk.appendChild(edgeBar)
    return desk
  }

  private buildVisitorSeat(
    visit: ResolvedVisitorEntry,
    slotIndex: number,
    msg: UiMessages
  ): HTMLElement {
    const bot = visit.helper
    const visualState = normalizeVisualState(bot.state)
    const isHolo = visit.kind === 'holo'

    const seatClasses = [
      'bf-office-visitor-seat',
      isHolo ? 'bf-office-visitor-seat--holo' : 'bf-office-visitor-seat--primary'
    ]
    if (!isHolo && this.activeWalks.has(bot.id)) {
      seatClasses.push('is-walking-target')
    }

    const seatBtn = el('button', seatClasses.join(' '))
    seatBtn.type = 'button'
    seatBtn.dataset.officeVisitorBot = bot.id
    seatBtn.dataset.visitorKind = visit.kind
    seatBtn.dataset.visitorSlot = String(slotIndex)
    seatBtn.dataset.botId = bot.id
    seatBtn.dataset.state = visualState

    const topicSuffix = visit.topicShort ? ` · ${visit.topicShort}` : ''
    const holoSuffix = isHolo ? ` (${msg.officeHoloBadgeTooltip(visit.totalPresence)})` : ''
    seatBtn.title = `${bot.name}${topicSuffix}${holoSuffix}`
    seatBtn.setAttribute('aria-label', `${bot.name}${topicSuffix}${holoSuffix}`)

    seatBtn.appendChild(
      this.buildActorFigure(bot, isHolo ? 'holo' : 'primary', visit.totalPresence, msg)
    )
    seatBtn.appendChild(el('span', 'bf-office-actor-name', bot.name))

    seatBtn.addEventListener('click', (e) => {
      e.stopPropagation()
      this.callbacks.onFocusPeerCollab(bot.id, visit.targetChatId, visit.topicShort)
    })
    seatBtn.addEventListener('mouseenter', () => this.setHoveredBot(bot.id))
    seatBtn.addEventListener('mouseleave', () => this.setHoveredBot(null))
    seatBtn.addEventListener('focus', () => this.setHoveredBot(bot.id))
    seatBtn.addEventListener('blur', () => this.setHoveredBot(null))

    const placard = this.buildNeedsYouPlacard(bot, msg)
    if (!placard) return seatBtn

    const wrap = el('div', 'bf-office-visitor-wrap')
    wrap.appendChild(seatBtn)
    wrap.appendChild(placard)
    return wrap
  }

  private buildActorFigure(
    bot: FleetBotNode,
    kind: 'resident' | 'primary' | 'holo',
    totalPresence: number,
    msg: UiMessages
  ): HTMLElement {
    const figure = el('span', `bf-office-actor-figure${kind === 'holo' ? ' is-holo' : ''}`)

    if (kind === 'holo') {
      const cone = el('span', 'bf-office-holo-cone')
      cone.setAttribute('aria-hidden', 'true')
      figure.appendChild(cone)
    }

    const plinth = el('span', 'bf-office-plinth')
    plinth.setAttribute('aria-hidden', 'true')
    figure.appendChild(plinth)

    const ring = el('span', 'bf-office-avatar-ring')
    const slot = el('span', 'bf-office-avatar-slot')
    slot.dataset.avatarBot = bot.id
    this.callbacks.populateAvatarSlot(slot, bot)
    ring.appendChild(slot)
    figure.appendChild(ring)

    // State indicator badges (never duplicate ×1 on single visits; Needs-You placard mounts as sibling <button> on actor/visitor wrap for valid HTML5)
    if (bot.state === 'error') {
      const errBadge = el('span', 'bf-office-state-badge bf-office-state-badge--error')
      errBadge.setAttribute('aria-hidden', 'true')
      errBadge.appendChild(createAlertTriangleSvg('bf-office-badge-svg'))
      figure.appendChild(errBadge)
    } else if (bot.state === 'just_finished') {
      const doneBadge = el('span', 'bf-office-state-badge bf-office-state-badge--done')
      doneBadge.setAttribute('aria-hidden', 'true')
      doneBadge.appendChild(createCheckSvg('bf-office-badge-svg', false))
      figure.appendChild(doneBadge)
    } else if (bot.state === 'waiting') {
      const waitBadge = el('span', 'bf-office-state-badge bf-office-state-badge--waiting', '•••')
      waitBadge.setAttribute('aria-hidden', 'true')
      figure.appendChild(waitBadge)
    }

    if (kind === 'holo' && totalPresence >= 2) {
      const holoBadge = el('span', 'bf-office-holo-badge bf-tabular-nums', `×${totalPresence}`)
      holoBadge.dataset.officeHoloBadge = '1'
      holoBadge.title = msg.officeHoloBadgeTooltip(totalPresence)
      figure.appendChild(holoBadge)
    }

    return figure
  }

  private buildNeedsYouPlacard(bot: FleetBotNode, msg: UiMessages): HTMLButtonElement | null {
    if (!isNeedsYouState(bot.state)) return null
    const nyStore = this.callbacks.nyReplyStore
    const firstOpenable = nyStore?.getFirstOpenableItem(bot) ?? null
    const allDispatched = Boolean(nyStore && nyStore.areAllBotItemsDispatched(bot))
    const count = Math.max(1, bot.needsYouCount)

    const placard = el(
      'button',
      `bf-office-placard bf-tabular-nums${allDispatched ? ' bf-office-placard--dispatched' : ''}`
    )
    placard.type = 'button'
    placard.dataset.officePlacardBot = bot.id
    if (firstOpenable && firstOpenable.number !== null) {
      placard.setAttribute('data-ny-toggle', String(firstOpenable.number))
    } else {
      placard.setAttribute('data-ny-native-jump', '1')
    }
    const label = allDispatched
      ? `${bot.name} — ${msg.nyReplyDispatched}`
      : `${bot.name} — ${msg.sealNeedsYouAriaLabel(count)}`
    placard.title = label
    placard.setAttribute('aria-label', label)

    placard.appendChild(
      allDispatched
        ? createPaperPlaneSvg('bf-office-placard-svg')
        : createBellSvg('bf-office-placard-svg', false)
    )
    placard.appendChild(el('span', '', String(count)))

    const botId = bot.id
    placard.addEventListener('click', (e) => {
      e.stopPropagation()
      this.lastClickedPlacardEl = placard
      const liveBot = this.latestBotsById.get(botId) ?? bot
      const liveItem = nyStore?.getFirstOpenableItem(liveBot) ?? null
      if (nyStore && liveItem && liveItem.number !== null) {
        const ref: NeedsYouReplyItemRef = {
          botId: liveBot.id,
          itemNumber: liveItem.number,
          itemUid: liveItem.uid,
          title: liveItem.title,
          question: liveItem.question,
          chatId: liveItem.chatId
        }
        nyStore.toggle('office', ref)
        return
      }
      const fallback = liveBot.needsYouItems[0]
      if (fallback && this.callbacks.onFocusNeedsYou) {
        this.callbacks.onFocusNeedsYou(liveBot.id, fallback.uid, fallback.chatId)
      } else {
        this.callbacks.onFocusBot(liveBot)
      }
    })
    return placard
  }

  private syncPlacardDispatchedStates(): void {
    if (!this.gridEl || !this.callbacks.nyReplyStore || !this.lastMsg) return
    const nyStore = this.callbacks.nyReplyStore
    const msg = this.lastMsg

    for (const placard of Array.from(
      this.gridEl.querySelectorAll<HTMLButtonElement>('[data-office-placard-bot]')
    )) {
      const botId = placard.dataset.officePlacardBot
      if (!botId) continue
      const bot = this.latestBotsById.get(botId)
      if (!bot) continue
      const allDispatched = nyStore.areAllBotItemsDispatched(bot)
      const nextOpenable = nyStore.getFirstOpenableItem(bot)
      if (nextOpenable && nextOpenable.number !== null) {
        placard.setAttribute('data-ny-toggle', String(nextOpenable.number))
        placard.removeAttribute('data-ny-native-jump')
      } else {
        placard.removeAttribute('data-ny-toggle')
        placard.setAttribute('data-ny-native-jump', '1')
      }
      const count = Math.max(1, bot.needsYouCount)
      placard.classList.toggle('bf-office-placard--dispatched', allDispatched)
      const deskEl = placard.closest<HTMLElement>('.bf-office-desk')
      deskEl?.classList.toggle('is-ny-dispatched', allDispatched)
      placard.replaceChildren(
        allDispatched
          ? createPaperPlaneSvg('bf-office-placard-svg')
          : createBellSvg('bf-office-placard-svg', false),
        el('span', '', String(count))
      )
      const label = allDispatched
        ? `${bot.name} — ${msg.nyReplyDispatched}`
        : `${bot.name} — ${msg.sealNeedsYouAriaLabel(count)}`
      placard.title = label
      placard.setAttribute('aria-label', label)
    }

    for (const roomEl of Array.from(
      this.gridEl.querySelectorAll<HTMLElement>('.bf-office-room.has-needs-you')
    )) {
      const placards = Array.from(
        roomEl.querySelectorAll<HTMLElement>('[data-office-placard-bot]')
      )
      const allDispatched =
        placards.length > 0 &&
        placards.every((p) => p.classList.contains('bf-office-placard--dispatched'))
      roomEl.classList.toggle('is-ny-dispatched', allDispatched)
    }
  }

  private syncReplySlot(): void {
    const slot = this.replySlotEl
    const nyStore = this.callbacks.nyReplyStore
    const msg = this.lastMsg
    if (!slot || !nyStore || !msg) return

    const openKey = nyStore.getOpenKey('office')
    if (!openKey) {
      slot.hidden = true
      slot.replaceChildren()
      return
    }
    const entry = nyStore.getEntryByKey(openKey)
    if (!entry) {
      slot.hidden = true
      slot.replaceChildren()
      return
    }
    const bot = this.latestBotsById.get(entry.botId)
    if (!bot) {
      slot.hidden = true
      slot.replaceChildren()
      return
    }

    slot.hidden = false
    slot.setAttribute('data-ny-office-dock', this.lastLayoutMode)

    const ref: NeedsYouReplyItemRef = {
      botId: entry.botId,
      itemNumber: entry.itemNumber,
      itemUid: entry.itemUid,
      title: entry.title,
      question: entry.snapshotQuestion,
      chatId: entry.chatId
    }
    const initials =
      bot.name
        .split(/\s+/)
        .filter(Boolean)
        .slice(0, 2)
        .map((w) => w[0]?.toUpperCase() ?? '')
        .join('') || bot.name.slice(0, 2).toUpperCase()
    const panel = nyStore.getOrCreatePanel('office', ref, msg, {
      showHeader: true,
      showNativeJumpInFooter: false,
      attribution: {
        botName: bot.name,
        initials,
        avatarColor: bot.avatarColor ?? '#0ea5e9',
        roomColor: this.latestRoomColorById.get(bot.groupId)
      },
      onClose: () => nyStore.collapseSurface('office')
    })

    let popover = slot.querySelector<HTMLElement>('.bf-office-reply-popover')
    if (!popover) {
      popover = el('div', 'bf-office-reply-popover')
      const caret = el('span', 'bf-office-reply-caret')
      caret.setAttribute('aria-hidden', 'true')
      popover.appendChild(caret)
      popover.appendChild(panel.el)
      slot.replaceChildren(popover)
    } else if (panel.el.parentElement !== popover) {
      const caret = popover.querySelector('.bf-office-reply-caret') ?? el('span', 'bf-office-reply-caret')
      caret.setAttribute('aria-hidden', 'true')
      popover.replaceChildren(caret, panel.el)
    }

    if (this.lastLayoutMode === 'wide' && this.stageEl) {
      const stageRect = this.stageEl.getBoundingClientRect()
      const clickedMatch =
        this.lastClickedPlacardEl &&
        this.lastClickedPlacardEl.isConnected &&
        this.lastClickedPlacardEl.dataset.officePlacardBot === entry.botId
          ? this.lastClickedPlacardEl
          : null
      const placardEl =
        clickedMatch ??
        this.gridEl?.querySelector<HTMLElement>(
          `[data-office-placard-bot="${escapeAttr(entry.botId)}"]`
        )
      const anchor =
        placardEl?.closest<HTMLElement>('.bf-office-visitor-wrap, .bf-office-desk') ??
        placardEl ??
        this.gridEl?.querySelector<HTMLElement>(
          `[data-home-desk="${escapeAttr(entry.botId)}"]`
        )
      if (anchor && stageRect.width > 0) {
        const aRect = anchor.getBoundingClientRect()
        const popW = Math.min(320, Math.max(220, stageRect.width - 28))
        const anchorCenterX = aRect.left - stageRect.left + aRect.width / 2
        const rawLeft = anchorCenterX - popW / 2
        const clampedLeft = Math.max(14, Math.min(rawLeft, Math.max(14, stageRect.width - popW - 14)))
        const rawTop = aRect.bottom - stageRect.top + 10
        const caretX = Math.max(22, Math.min(popW - 22, anchorCenterX - clampedLeft))
        popover.style.left = `${Math.round(clampedLeft)}px`
        popover.style.top = `${Math.max(14, Math.round(rawTop))}px`
        popover.style.setProperty('--bf-ny-caret-x', `${Math.round(caretX)}px`)
      } else {
        popover.style.left = '14px'
        popover.style.top = '14px'
      }
    } else {
      popover.style.left = ''
      popover.style.top = ''
    }
  }

  private setHoveredBot(botId: string | null): void {
    this.hoveredBotId = botId
    this.applyResonanceHighlight()
  }

  private applyResonanceHighlight(): void {
    if (!this.stageEl) return
    const activeId = this.hoveredBotId
    const resonanceNodes = this.stageEl.querySelectorAll<HTMLElement>(
      '[data-office-ghost-bot], [data-office-visitor-bot]'
    )
    for (const node of Array.from(resonanceNodes)) {
      const nodeBotId =
        node.getAttribute('data-office-ghost-bot') ?? node.getAttribute('data-office-visitor-bot')
      node.classList.toggle('is-resonating', Boolean(activeId && nodeBotId === activeId))
    }
    this.drawResonanceBeams()
  }

  private clearResonanceBeams(): void {
    this.resonanceSvg?.replaceChildren()
  }

  private drawResonanceBeams(): void {
    if (!this.resonanceSvg || !this.stageEl) return
    this.resonanceSvg.replaceChildren()
    const botId = this.hoveredBotId
    if (!botId) return
    const presence = this.latestPresence.get(botId)
    if (!presence || !presence.isDispatched) return

    const escaped = escapeAttr(botId)
    const primaryEl = this.stageEl.querySelector<HTMLElement>(
      `[data-office-visitor-bot="${escaped}"][data-visitor-kind="primary"]`
    )
    const primaryPt = primaryEl ? this.getElementCenterInStage(primaryEl) : null
    if (!primaryPt) return

    const targetEls: HTMLElement[] = []
    const ghostEl = this.stageEl.querySelector<HTMLElement>(`[data-office-ghost-bot="${escaped}"]`)
    if (ghostEl) targetEls.push(ghostEl)
    const holoEls = this.stageEl.querySelectorAll<HTMLElement>(
      `[data-office-visitor-bot="${escaped}"][data-visitor-kind="holo"]`
    )
    for (const h of Array.from(holoEls)) targetEls.push(h)

    for (const targetEl of targetEls) {
      const targetPt = this.getElementCenterInStage(targetEl)
      if (!targetPt) continue
      const dx = targetPt.x - primaryPt.x
      const dy = targetPt.y - primaryPt.y
      const dist = Math.hypot(dx, dy)
      const trim = dist > 56 ? 24 : 0
      const ux = dist > 0 ? dx / dist : 0
      const uy = dist > 0 ? dy / dist : 0
      const sx = primaryPt.x + ux * trim
      const sy = primaryPt.y + uy * trim
      const ex = targetPt.x - ux * trim
      const ey = targetPt.y - uy * trim
      const mx = (sx + ex) / 2
      const my = (sy + ey) / 2 - 20
      const path = svgEl('path')
      path.setAttribute(
        'd',
        `M ${sx.toFixed(1)} ${sy.toFixed(1)} Q ${mx.toFixed(1)} ${my.toFixed(1)} ${ex.toFixed(1)} ${ey.toFixed(1)}`
      )
      path.setAttribute('class', 'bf-office-resonance-arc')
      this.resonanceSvg.appendChild(path)
    }
  }

  private getElementCenterInStage(target: HTMLElement): Point2D | null {
    if (!this.stageEl) return null
    const sr = this.stageEl.getBoundingClientRect()
    const tr = target.getBoundingClientRect()
    if (sr.width <= 0 && sr.height <= 0) return null
    return {
      x: tr.left - sr.left + tr.width / 2,
      y: tr.top - sr.top + tr.height / 2
    }
  }

  private measureBotSeatPoint(botId: string, roomId: string): Point2D | null {
    const activeWalk = this.activeWalks.get(botId)
    if (activeWalk) {
      return { x: activeWalk.currentPt.x, y: activeWalk.currentPt.y }
    }
    if (!this.stageEl) return null
    const escapedBot = escapeAttr(botId)
    const escapedRoom = escapeAttr(roomId)
    const candidate =
      this.stageEl.querySelector<HTMLElement>(
        `[data-office-room="${escapedRoom}"] [data-office-visitor-bot="${escapedBot}"][data-visitor-kind="primary"]`
      ) ??
      this.stageEl.querySelector<HTMLElement>(
        `[data-office-room="${escapedRoom}"] [data-home-desk="${escapedBot}"]`
      ) ??
      this.stageEl.querySelector<HTMLElement>(`[data-office-room="${escapedRoom}"]`)
    return candidate ? this.getElementCenterInStage(candidate) : null
  }

  private buildManhattanWaypoints(
    fromRoomId: string,
    toRoomId: string,
    fromPt: Point2D | null,
    toPt: Point2D | null
  ): Point2D[] {
    const start = fromPt ?? { x: 80, y: 80 }
    const end = toPt ?? { x: 240, y: 160 }
    const corridorCenter = this.corridorEl ? this.getElementCenterInStage(this.corridorEl) : null
    const corridorX = corridorCenter ? corridorCenter.x : (start.x + end.x) / 2

    const fromDoorEl = this.stageEl?.querySelector<HTMLElement>(
      `[data-door-room="${escapeAttr(fromRoomId)}"]`
    )
    const toDoorEl = this.stageEl?.querySelector<HTMLElement>(
      `[data-door-room="${escapeAttr(toRoomId)}"]`
    )
    const startDoor = fromDoorEl ? this.getElementCenterInStage(fromDoorEl) : null
    const endDoor = toDoorEl ? this.getElementCenterInStage(toDoorEl) : null

    const raw: Point2D[] = [start]
    if (startDoor) {
      raw.push({ x: startDoor.x, y: start.y })
      raw.push(startDoor)
      raw.push({ x: corridorX, y: startDoor.y })
    } else {
      raw.push({ x: corridorX, y: start.y })
    }
    if (endDoor) {
      raw.push({ x: corridorX, y: endDoor.y })
      raw.push(endDoor)
      raw.push({ x: end.x, y: endDoor.y })
    } else {
      raw.push({ x: corridorX, y: end.y })
    }
    raw.push(end)

    const clean: Point2D[] = [raw[0]]
    for (let i = 1; i < raw.length; i += 1) {
      const prev = clean[clean.length - 1]
      if (Math.hypot(raw[i].x - prev.x, raw[i].y - prev.y) > 1.5) {
        clean.push(raw[i])
      }
    }
    if (clean.length === 1) {
      clean.push({ x: start.x + 120, y: start.y + 40 })
    }
    return clean
  }

  private startWalk(
    bot: FleetBotNode,
    fromRoomId: string,
    toRoomId: string,
    fromPt: Point2D | null,
    nowTs: number
  ): void {
    this.cancelWalkForBot(bot.id)
    if (!this.walkLayerEl) return

    const toPt = this.measureBotSeatPoint(bot.id, toRoomId)
    const waypoints = this.buildManhattanWaypoints(fromRoomId, toRoomId, fromPt, toPt)
    let totalLen = 0
    for (let i = 1; i < waypoints.length; i += 1) {
      totalLen += Math.hypot(
        waypoints[i].x - waypoints[i - 1].x,
        waypoints[i].y - waypoints[i - 1].y
      )
    }
    const duration = Math.min(860, Math.max(620, (totalLen / 380) * 1000))

    const pawn = el('div', 'bf-office-walk-pawn')
    pawn.dataset.walkingBot = bot.id
    const ring = el('span', 'bf-office-avatar-ring')
    const slot = el('span', 'bf-office-avatar-slot')
    slot.dataset.avatarBot = bot.id
    this.callbacks.populateAvatarSlot(slot, bot)
    ring.appendChild(slot)
    pawn.appendChild(ring)
    pawn.style.transform = `translate3d(${waypoints[0].x.toFixed(1)}px, ${waypoints[0].y.toFixed(1)}px, 0)`
    this.walkLayerEl.appendChild(pawn)

    this.activeWalks.set(bot.id, {
      botId: bot.id,
      waypoints,
      totalLen,
      startTime: nowTs,
      duration,
      targetRoomId: toRoomId,
      currentPt: { x: waypoints[0].x, y: waypoints[0].y },
      pawnEl: pawn
    })
    this.lastWalkStartedAtByBot.set(bot.id, nowTs)

    // Dim destination seat while walking
    const targetSeat = this.findDestinationSeatEl(bot.id, toRoomId)
    targetSeat?.classList.add('is-walking-target')

    if (this.rafId === null && typeof requestAnimationFrame === 'function') {
      this.rafId = requestAnimationFrame(this.boundStepWalks)
    }
  }

  private findDestinationSeatEl(botId: string, roomId: string): HTMLElement | null {
    if (!this.stageEl) return null
    const escapedBot = escapeAttr(botId)
    const escapedRoom = escapeAttr(roomId)
    return (
      this.stageEl.querySelector<HTMLElement>(
        `[data-office-room="${escapedRoom}"] [data-office-visitor-bot="${escapedBot}"][data-visitor-kind="primary"]`
      ) ??
      this.stageEl.querySelector<HTMLElement>(
        `[data-office-room="${escapedRoom}"] [data-home-desk="${escapedBot}"]`
      )
    )
  }

  private stepWalks(ts: number): void {
    this.rafId = null
    if (
      this.disposed ||
      this.hidden ||
      this.isDocumentHidden() ||
      this.callbacks.prefersReducedMotion()
    ) {
      this.stopAllWalksAndCancelRaf()
      return
    }

    const now = Math.max(ts, this.nowMs())
    for (const [botId, walk] of [...this.activeWalks.entries()]) {
      const elapsed = Math.max(0, now - walk.startTime)
      const rawT = Math.min(1, elapsed / walk.duration)
      const dist = walk.totalLen * easeOutCubic(rawT)
      const pt = samplePolyline(walk.waypoints, dist)
      walk.currentPt = pt
      const bob = rawT < 0.98 ? -Math.abs(Math.sin(dist * 0.14)) * 2.2 : 0
      walk.pawnEl.style.transform = `translate3d(${pt.x.toFixed(1)}px, ${(pt.y + bob).toFixed(1)}px, 0)`

      if (rawT >= 1) {
        walk.pawnEl.remove()
        this.findDestinationSeatEl(botId, walk.targetRoomId)?.classList.remove('is-walking-target')
        this.activeWalks.delete(botId)
      }
    }

    if (this.activeWalks.size > 0 && typeof requestAnimationFrame === 'function') {
      this.rafId = requestAnimationFrame(this.boundStepWalks)
    }
  }

  private cancelWalkForBot(botId: string): void {
    const walk = this.activeWalks.get(botId)
    if (!walk) return
    walk.pawnEl.remove()
    this.findDestinationSeatEl(botId, walk.targetRoomId)?.classList.remove('is-walking-target')
    this.activeWalks.delete(botId)
    if (this.activeWalks.size === 0 && this.rafId !== null) {
      if (typeof cancelAnimationFrame === 'function') {
        cancelAnimationFrame(this.rafId)
      }
      this.rafId = null
    }
  }

  private stopAllWalksAndCancelRaf(): void {
    if (this.rafId !== null) {
      if (typeof cancelAnimationFrame === 'function') {
        cancelAnimationFrame(this.rafId)
      }
      this.rafId = null
    }
    for (const [botId, walk] of this.activeWalks.entries()) {
      walk.pawnEl.remove()
      this.findDestinationSeatEl(botId, walk.targetRoomId)?.classList.remove('is-walking-target')
    }
    this.activeWalks.clear()
    this.walkLayerEl?.replaceChildren()
  }
}
