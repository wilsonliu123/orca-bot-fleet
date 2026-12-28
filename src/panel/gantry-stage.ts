import {
  type FleetBotNode,
  type FleetGroup,
  type FleetWorkerNode,
  getBotStatePriority
} from '../protocol.ts'
import { type LocaleCode, type UiMessages, getLocalizedGroupName } from './i18n.ts'
import {
  type NeedsYouReplyItemRef,
  type NeedsYouReplyStore,
  createNeedsYouReceiptElement
} from './needs-you-reply.ts'
import { createWindowsStackSvg, svgEl } from './svg-icons.ts'

export const GANTRY_MAX_LIVE_CANVASES = 6
export const GANTRY_MAX_VISIBLE_WORKER_STAGES = 4

const GANTRY_WIDE_BREAKPOINT_PX = 560
const LIFTOFF_DURATION_MS = 1_600
const HOIST_DURATION_MS = 850
const MAX_INERTIA_DURATION_MS = 2_200
const MAX_YAW_RAD = 0.58

const PAD_ACCENT_PALETTE = [
  '#38bdf8',
  '#10b981',
  '#a78bfa',
  '#f59e0b',
  '#fb7185',
  '#22d3ee'
] as const

export interface GantryStageCallbacks {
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

export interface GantryStageUpdateInput {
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

interface CrossPadCollab {
  helper: FleetBotNode
  lead: FleetBotNode
  targetChatId: string | null
  topicShort: string | null
  updatedAt: number
}

interface ResolvedUmbilicalArm extends CrossPadCollab {
  kind: 'primary' | 'holo'
  totalPresence: number
}

interface StarDot {
  x: number
  y: number
  r: number
  a: number
}

interface SmokePuff {
  x: number
  y: number
  vx: number
  vy: number
  r: number
  a: number
  warm: boolean
}

interface PadSimulation {
  yaw: number
  yawVel: number
  dragging: boolean
  lastDragX: number
  lastDragMs: number
  inertiaActive: boolean
  inertiaStartMs: number
  phase: 'assembled' | 'liftoff' | 'orbit'
  liftoffStartMs: number
  liftY: number
  ignitionAmt: number
  armOpenAmt: number
  hoistStartMs: number | null
  hoistWorkerId: string | null
  craneDrop: number
  lockFlash: number
  stars: StarDot[]
  smokes: SmokePuff[]
}

interface PadDomEntry {
  botId: string
  cardEl: HTMLElement
  dotEl: HTMLElement
  codeEl: HTMLElement
  nameEl: HTMLElement
  beaconEl: HTMLButtonElement
  menuBtn: HTMLButtonElement
  chatsBtn: HTMLButtonElement
  wrapEl: HTMLElement
  consoleEl: HTMLElement
  canvasEl: HTMLCanvasElement
  ctx: CanvasRenderingContext2D | null
  hudEl: HTMLElement
  orbitOverlayEl: HTMLElement
  orbitBadgeEl: HTMLElement
  orbitSubEl: HTMLElement
  sim: PadSimulation
  bot: FleetBotNode
  visibleWorkers: FleetWorkerNode[]
  overflowCount: number
  arms: ResolvedUmbilicalArm[]
  padAlert: 'hold' | 'fault' | 'none'
  padCode: string
  projectLabel: string
  accentColor: string
  hudSig: string
  isLiveCanvas: boolean
  lastLocale: LocaleCode
  lastMsg: UiMessages
}

interface RenderThemePalette {
  mode: 'dark' | 'light' | 'terminal' | 'cvd'
  skyTop: string
  skyMid: string
  skyBot: string
  groundTop: string
  groundBot: string
  trenchFill: string
  hullDark: string
  hullMid: string
  hullLight: string
  hullRim: string
  hullLockedMid: string
  interstageDark: string
  interstageMid: string
  interstageSpec: string
  towerSteel: string
  towerLit: string
  floodColor: string
  vaporColor: string
  holdColor: string
  faultColor: string
  holoColor: string
  waitColor: string
  lockedRing: string
  workingRing: string
  leaderLine: string
  racewayBody: string
  stencilInk: string
}

interface HudAnchors {
  lead: Point2D
  stages: Array<{ worker: FleetWorkerNode; idx: number; x: number; y: number; maxW: number }>
  overflow: { x: number; y: number } | null
  arms: Array<{ arm: ResolvedUmbilicalArm; x: number; y: number; maxW: number }>
}

interface PadLayoutMetrics {
  isNarrow: boolean
  padBaseY: number
  rocketCX: number
  towerX: number
  towerW: number
  rocketR: number
  visibleCount: number
  stageH: number
  interstageH: number
  noseH: number
  engineY: number
  totalStagesH: number
  noseBaseY: number
  towerTopY: number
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

function escapeAttr(value: string): string {
  return value.replace(/\\/g, '\\\\').replace(/"/g, '\\"')
}

function clamp(val: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, val))
}

function easeOutCubic(t: number): number {
  const u = 1 - clamp(t, 0, 1)
  return 1 - u * u * u
}

function hashSeed(input: string): number {
  let h = 2166136261
  for (let i = 0; i < input.length; i += 1) {
    h ^= input.charCodeAt(i)
    h = Math.imul(h, 16777619)
  }
  return Math.abs(h) || 1337
}

function createStarfield(botId: string): StarDot[] {
  let seed = hashSeed(botId)
  const rand = (): number => {
    seed = (seed * 16807) % 2147483647
    return (seed - 1) / 2147483646
  }
  const stars: StarDot[] = []
  for (let i = 0; i < 38; i += 1) {
    stars.push({
      x: rand(),
      y: rand() * 0.62,
      r: 0.55 + rand() * 1.15,
      a: 0.28 + rand() * 0.62
    })
  }
  return stars
}

function createPadSim(botId: string): PadSimulation {
  return {
    yaw: 0,
    yawVel: 0,
    dragging: false,
    lastDragX: 0,
    lastDragMs: 0,
    inertiaActive: false,
    inertiaStartMs: 0,
    phase: 'assembled',
    liftoffStartMs: 0,
    liftY: 0,
    ignitionAmt: 0,
    armOpenAmt: 0,
    hoistStartMs: null,
    hoistWorkerId: null,
    craneDrop: 0,
    lockFlash: 0,
    stars: createStarfield(botId),
    smokes: []
  }
}

function pickPadAccent(bot: FleetBotNode, idx: number): string {
  if (bot.avatarColor && /^#[0-9a-fA-F]{3,8}$/.test(bot.avatarColor.trim())) {
    return bot.avatarColor.trim()
  }
  return PAD_ACCENT_PALETTE[Math.abs(hashSeed(bot.id) + idx) % PAD_ACCENT_PALETTE.length]
}

function isNeedsYouState(state: FleetBotNode['state']): boolean {
  return state === 'needs_you' || state === 'running_needs_you'
}

function collabLeadUrgencyRank(lead: FleetBotNode): number {
  if (isNeedsYouState(lead.state)) return 0
  if (lead.state === 'error') return 1
  return 2
}

function workerStagePriority(state: FleetWorkerNode['state']): number {
  switch (state) {
    case 'blocked':
      return 0
    case 'failed':
      return 1
    case 'working':
      return 2
    case 'waiting':
      return 3
    case 'done':
      return 4
  }
}

function sortAndFoldWorkers(workers: readonly FleetWorkerNode[]): {
  visible: FleetWorkerNode[]
  overflowCount: number
} {
  const ordered = workers.map((w, idx) => ({ w, idx }))
  ordered.sort(
    (a, b) =>
      workerStagePriority(a.w.state) - workerStagePriority(b.w.state) ||
      a.idx - b.idx
  )
  const visible = ordered.slice(0, GANTRY_MAX_VISIBLE_WORKER_STAGES).map((entry) => entry.w)
  const overflowCount = Math.max(0, workers.length - GANTRY_MAX_VISIBLE_WORKER_STAGES)
  return { visible, overflowCount }
}

function resolvePadAlert(bot: FleetBotNode): 'hold' | 'fault' | 'none' {
  if (isNeedsYouState(bot.state)) return 'hold'
  if (bot.state === 'error') return 'fault'
  if (bot.workers.some((w) => w.state === 'blocked')) return 'hold'
  if (bot.workers.some((w) => w.state === 'failed')) return 'fault'
  return 'none'
}

function resolveCrossPadCollabs(bots: readonly FleetBotNode[]): {
  armsByLeadId: Map<string, ResolvedUmbilicalArm[]>
  activeCollabBotIds: Set<string>
} {
  const botById = new Map<string, FleetBotNode>()
  for (const bot of bots) botById.set(bot.id, bot)

  const pairMap = new Map<string, CrossPadCollab>()
  const activeCollabBotIds = new Set<string>()

  const upsert = (candidate: CrossPadCollab): void => {
    if (candidate.helper.id === candidate.lead.id) return
    activeCollabBotIds.add(candidate.helper.id)
    activeCollabBotIds.add(candidate.lead.id)
    const key = `${candidate.helper.id}::${candidate.lead.id}`
    const prev = pairMap.get(key)
    if (!prev) {
      pairMap.set(key, candidate)
      return
    }
    const prevRank = collabLeadUrgencyRank(prev.lead)
    const nextRank = collabLeadUrgencyRank(candidate.lead)
    const better =
      nextRank < prevRank ||
      (nextRank === prevRank && candidate.updatedAt < prev.updatedAt) ||
      (nextRank === prevRank &&
        candidate.updatedAt === prev.updatedAt &&
        !prev.targetChatId &&
        Boolean(candidate.targetChatId))
    if (better) {
      pairMap.set(key, {
        ...candidate,
        targetChatId: candidate.targetChatId ?? prev.targetChatId,
        topicShort: candidate.topicShort || prev.topicShort
      })
    } else if (!prev.targetChatId && candidate.targetChatId) {
      pairMap.set(key, {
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
        if (!lead) continue
        upsert({
          helper: bot,
          lead,
          targetChatId: edge.targetChatId ?? null,
          topicShort: edge.topicShort || null,
          updatedAt: typeof edge.updatedAt === 'number' ? edge.updatedAt : Number.MAX_SAFE_INTEGER
        })
      } else if (edge.direction === 'outbound') {
        const helper = botById.get(edge.peerBotId)
        if (!helper) continue
        upsert({
          helper,
          lead: bot,
          targetChatId: edge.targetChatId ?? null,
          topicShort: edge.topicShort || null,
          updatedAt: typeof edge.updatedAt === 'number' ? edge.updatedAt : Number.MAX_SAFE_INTEGER
        })
      }
    }
  }

  const byHelper = new Map<string, CrossPadCollab[]>()
  for (const item of pairMap.values()) {
    const arr = byHelper.get(item.helper.id) ?? []
    arr.push(item)
    byHelper.set(item.helper.id, arr)
  }

  const armsByLeadId = new Map<string, ResolvedUmbilicalArm[]>()
  for (const list of byHelper.values()) {
    list.sort(
      (a, b) =>
        collabLeadUrgencyRank(a.lead) - collabLeadUrgencyRank(b.lead) ||
        a.updatedAt - b.updatedAt ||
        a.lead.id.localeCompare(b.lead.id)
    )
    const totalPresence = list.length
    list.forEach((item, idx) => {
      const resolved: ResolvedUmbilicalArm = {
        ...item,
        kind: idx === 0 ? 'primary' : 'holo',
        totalPresence
      }
      const leadArms = armsByLeadId.get(item.lead.id) ?? []
      leadArms.push(resolved)
      armsByLeadId.set(item.lead.id, leadArms)
    })
  }

  for (const leadArms of armsByLeadId.values()) {
    leadArms.sort(
      (a, b) =>
        (a.kind === 'primary' ? 0 : 1) - (b.kind === 'primary' ? 0 : 1) ||
        a.updatedAt - b.updatedAt ||
        a.helper.id.localeCompare(b.helper.id)
    )
  }

  return { armsByLeadId, activeCollabBotIds }
}

function isPureIdleForHangar(
  bot: FleetBotNode,
  activeCollabBotIds: ReadonlySet<string>
): boolean {
  if (bot.state !== 'idle') return false
  if (bot.workers.length > 0 || bot.runningWorkerCount > 0) return false
  if (activeCollabBotIds.has(bot.id)) return false
  return true
}

function detectRenderThemePalette(): RenderThemePalette {
  const docEl = typeof document !== 'undefined' ? document.documentElement : null
  const themeAttr = docEl?.dataset?.bfTheme ?? 'follow'
  const isLightFollow =
    (themeAttr === 'follow' || !themeAttr) && Boolean(docEl?.classList?.contains('light'))

  if (themeAttr === 'cvd') {
    return {
      mode: 'cvd',
      skyTop: '#000000',
      skyMid: '#050608',
      skyBot: '#0c0d12',
      groundTop: '#1c1f26',
      groundBot: '#090a0d',
      trenchFill: '#000000',
      hullDark: '#475569',
      hullMid: '#cbd5e1',
      hullLight: '#ffffff',
      hullRim: '#56b4e9',
      hullLockedMid: '#e2e8f0',
      interstageDark: '#0f172a',
      interstageMid: '#1e293b',
      interstageSpec: '#94a3b8',
      towerSteel: '#94a3b8',
      towerLit: '#ffffff',
      floodColor: 'rgba(0, 0, 0, 0)',
      vaporColor: '255, 255, 255',
      holdColor: '#fde047',
      faultColor: '#ff7b72',
      holoColor: '#56b4e9',
      waitColor: '#d8b4fe',
      lockedRing: '#56b4e9',
      workingRing: '#ffffff',
      leaderLine: '#cbd5e1',
      racewayBody: '#64748b',
      stencilInk: '#000000'
    }
  }

  if (themeAttr === 'terminal') {
    return {
      mode: 'terminal',
      skyTop: '#020705',
      skyMid: '#05110b',
      skyBot: '#091f14',
      groundTop: '#0a2317',
      groundBot: '#040e09',
      trenchFill: '#020905',
      hullDark: '#062b1c',
      hullMid: '#0f5c3d',
      hullLight: '#5eead4',
      hullRim: '#34d399',
      hullLockedMid: '#147a52',
      interstageDark: '#03150e',
      interstageMid: '#072a1c',
      interstageSpec: '#10b981',
      towerSteel: '#15803d',
      towerLit: '#34d399',
      floodColor: 'rgba(52, 211, 153, 0.12)',
      vaporColor: '110, 231, 183',
      holdColor: '#fbbf24',
      faultColor: '#fb7185',
      holoColor: '#22d3ee',
      waitColor: '#c084fc',
      lockedRing: '#34d399',
      workingRing: '#38bdf8',
      leaderLine: 'rgba(52, 211, 153, 0.56)',
      racewayBody: '#065f46',
      stencilInk: 'rgba(3, 17, 9, 0.78)'
    }
  }

  if (themeAttr === 'glass-light' || isLightFollow) {
    return {
      mode: 'light',
      skyTop: '#2e74b8',
      skyMid: '#7cb8e8',
      skyBot: '#d9eaf8',
      groundTop: '#b0c2d6',
      groundBot: '#869ab2',
      trenchFill: '#475569',
      hullDark: '#6b7f97',
      hullMid: '#dde7f2',
      hullLight: '#ffffff',
      hullRim: '#0284c7',
      hullLockedMid: '#e8f4ff',
      interstageDark: '#1b2432',
      interstageMid: '#283548',
      interstageSpec: '#64748b',
      towerSteel: '#475b73',
      towerLit: '#7c92ad',
      floodColor: 'rgba(255, 255, 255, 0.14)',
      vaporColor: '255, 255, 255',
      holdColor: '#d97706',
      faultColor: '#e11d48',
      holoColor: '#0891b2',
      waitColor: '#7c3aed',
      lockedRing: '#0284c7',
      workingRing: '#0369a1',
      leaderLine: 'rgba(30, 41, 59, 0.45)',
      racewayBody: '#64748b',
      stencilInk: 'rgba(15, 23, 42, 0.72)'
    }
  }

  // Cape Canaveral night launchpad (glass-dark & follow dark)
  return {
    mode: 'dark',
    skyTop: '#040814',
    skyMid: '#0a162c',
    skyBot: '#132744',
    groundTop: '#1a273d',
    groundBot: '#080d18',
    trenchFill: '#070b14',
    hullDark: '#2c3d57',
    hullMid: '#a9bed6',
    hullLight: '#f4f8ff',
    hullRim: '#38bdf8',
    hullLockedMid: '#c6def6',
    interstageDark: '#0d1422',
    interstageMid: '#1c2638',
    interstageSpec: '#4b6182',
    towerSteel: '#394b66',
    towerLit: '#86a2c7',
    floodColor: 'rgba(125, 211, 252, 0.12)',
    vaporColor: '205, 230, 255',
    holdColor: '#f59e0b',
    faultColor: '#fb7185',
    holoColor: '#22d3ee',
    waitColor: '#a78bfa',
    lockedRing: '#34d399',
    workingRing: '#38bdf8',
    leaderLine: 'rgba(148, 186, 255, 0.5)',
    racewayBody: '#475569',
    stencilInk: 'rgba(15, 23, 42, 0.72)'
  }
}

function makeCylinderGrad(
  ctx: CanvasRenderingContext2D,
  cx: number,
  r: number,
  yaw: number,
  pal: RenderThemePalette,
  tint: 'base' | 'carbon' | 'locked' | 'hold' | 'fault',
  ignitionGlow: number
): CanvasGradient {
  const g = ctx.createLinearGradient(cx - r, 0, cx + r, 0)
  const specPos = clamp(0.36 - yaw * 0.42, 0.18, 0.82)
  const darkCol = tint === 'carbon' ? pal.interstageDark : pal.hullDark
  const midCol =
    tint === 'carbon'
      ? pal.interstageMid
      : tint === 'locked'
        ? pal.hullLockedMid
        : pal.hullMid
  const hiCol = tint === 'carbon' ? pal.interstageSpec : pal.hullLight
  const rimCol =
    ignitionGlow > 0.05
      ? '#fbbf24'
      : tint === 'hold'
        ? pal.holdColor
        : tint === 'fault'
          ? pal.faultColor
          : pal.hullRim

  g.addColorStop(0.0, darkCol)
  g.addColorStop(Math.max(0.05, specPos - 0.22), midCol)
  g.addColorStop(specPos, hiCol)
  g.addColorStop(Math.min(0.92, specPos + 0.24), midCol)
  g.addColorStop(0.92, darkCol)
  g.addColorStop(1.0, rimCol)
  return g
}

function draw3DCylinderStage(
  ctx: CanvasRenderingContext2D,
  cx: number,
  topY: number,
  h: number,
  r: number,
  yaw: number,
  pal: RenderThemePalette,
  opts: {
    isLocked?: boolean
    isHold?: boolean
    isFault?: boolean
    isWaiting?: boolean
    isCarbon?: boolean
    ignitionGlow: number
    stageIdx?: number
  }
): void {
  const { isLocked, isHold, isFault, isWaiting, isCarbon, ignitionGlow, stageIdx } = opts
  const ellH = r * 0.22
  const tint: 'base' | 'carbon' | 'locked' | 'hold' | 'fault' = isCarbon
    ? 'carbon'
    : isFault
      ? 'fault'
      : isHold
        ? 'hold'
        : isLocked
          ? 'locked'
          : 'base'

  ctx.save()
  ctx.beginPath()
  ctx.moveTo(cx - r, topY)
  ctx.lineTo(cx - r, topY + h)
  ctx.ellipse(cx, topY + h, r, ellH, 0, Math.PI, 0, true)
  ctx.lineTo(cx + r, topY)
  ctx.ellipse(cx, topY, r, ellH, 0, 0, Math.PI, false)
  ctx.closePath()

  ctx.fillStyle = makeCylinderGrad(ctx, cx, r, yaw, pal, tint, ignitionGlow)
  ctx.fill()

  // Crisp silhouette outline in daylight light themes to separate metallic hull from coastal sky
  if (pal.mode === 'light') {
    ctx.strokeStyle = 'rgba(30, 41, 59, 0.42)'
    ctx.lineWidth = 1
    ctx.stroke()
  }

  if (ignitionGlow > 0.02) {
    const fireBounce = ctx.createLinearGradient(0, topY + h, 0, topY)
    fireBounce.addColorStop(0, `rgba(255, 160, 48, ${(ignitionGlow * 0.44).toFixed(3)})`)
    fireBounce.addColorStop(1, 'rgba(255, 120, 20, 0)')
    ctx.fillStyle = fireBounce
    ctx.fill()
  }

  if (isHold) {
    ctx.fillStyle = pal.mode === 'cvd' ? 'rgba(253, 224, 71, 0.24)' : 'rgba(245, 158, 11, 0.22)'
    ctx.fill()
  } else if (isFault) {
    ctx.fillStyle = pal.mode === 'cvd' ? 'rgba(255, 123, 114, 0.24)' : 'rgba(244, 63, 94, 0.22)'
    ctx.fill()
  }

  // Cosine-projected longitudinal stringer ribs
  ctx.strokeStyle = isCarbon ? 'rgba(255,255,255,0.09)' : 'rgba(15,23,42,0.16)'
  ctx.lineWidth = 0.8
  for (let k = -2; k <= 2; k += 1) {
    const ang = k * 0.42 + yaw * 0.9
    if (Math.abs(ang) < 1.38) {
      const sx = cx + Math.sin(ang) * r
      ctx.beginPath()
      ctx.moveTo(sx, topY + ellH * 0.35)
      ctx.lineTo(sx, topY + h + Math.cos(ang) * ellH * 0.85)
      ctx.stroke()
    }
  }

  // Rotating external LOX raceway tunnel
  const raceAng = 0.55 + yaw * 1.1
  if (Math.cos(raceAng) > 0.1) {
    const rx = cx + Math.sin(raceAng) * (r * 0.86)
    ctx.fillStyle = pal.racewayBody
    ctx.fillRect(rx - 2, topY + 2, 4, Math.max(0, h - 2))
    ctx.fillStyle = 'rgba(255,255,255,0.34)'
    ctx.fillRect(rx - 1.2, topY + 2, 1.2, Math.max(0, h - 2))
  }

  // Top seam ring: airtight solid lock vs dashed working/waiting
  ctx.beginPath()
  ctx.ellipse(cx, topY, r, ellH, 0, 0, Math.PI, false)
  if (isFault) {
    ctx.strokeStyle = pal.faultColor
    ctx.lineWidth = 2.4
    ctx.setLineDash([])
  } else if (isHold) {
    ctx.strokeStyle = pal.holdColor
    ctx.lineWidth = 2.4
    ctx.setLineDash([])
  } else if (isWaiting) {
    ctx.strokeStyle = pal.waitColor
    ctx.lineWidth = 1.8
    ctx.setLineDash([4, 3])
  } else if (isLocked) {
    ctx.strokeStyle = pal.lockedRing
    ctx.lineWidth = 2.2
    ctx.setLineDash([])
  } else if (!isCarbon) {
    ctx.strokeStyle = pal.workingRing
    ctx.lineWidth = 1.8
    ctx.setLineDash([5, 3])
  } else {
    ctx.strokeStyle = 'rgba(255,255,255,0.18)'
    ctx.lineWidth = 1
    ctx.setLineDash([])
  }
  ctx.stroke()
  ctx.setLineDash([])

  // Subtle flange ellipse cap
  ctx.beginPath()
  ctx.ellipse(cx, topY, r, ellH, 0, 0, Math.PI * 2)
  ctx.fillStyle = isCarbon ? '#1e293b' : pal.mode === 'light' ? '#cbd5e1' : '#334155'
  ctx.globalAlpha = 0.42
  ctx.fill()
  ctx.globalAlpha = 1

  // Rotating aerospace stage stencil ("S1", "S2"...)
  if (!isCarbon && typeof stageIdx === 'number') {
    const stAng = -0.18 + yaw * 0.9
    if (Math.cos(stAng) > 0.35) {
      const tx = cx + Math.sin(stAng) * r * 0.68
      ctx.fillStyle = pal.stencilInk
      ctx.font = '800 9px ui-monospace, Menlo, monospace'
      ctx.textAlign = 'center'
      ctx.fillText(`S${stageIdx + 1}`, tx, topY + h * 0.62)
    }
  }

  // Static physical "REMOVE BEFORE FLIGHT" ribbon for T-HOLD stages (offset cleanly clear of S1 chip)
  if (isHold) {
    const flagX = cx - r - 17
    const flagY = topY + h * 0.72
    ctx.beginPath()
    ctx.moveTo(flagX + 15, flagY)
    ctx.lineTo(flagX, flagY - 2.5)
    ctx.lineTo(flagX + 1.5, flagY + 4.5)
    ctx.lineTo(flagX + 15, flagY + 2.5)
    ctx.closePath()
    ctx.fillStyle = pal.holdColor
    ctx.fill()
    ctx.strokeStyle = pal.mode === 'cvd' ? '#000000' : '#ffffff'
    ctx.lineWidth = 1
    ctx.stroke()
  }

  ctx.restore()
}

function draw3DNosecone(
  ctx: CanvasRenderingContext2D,
  cx: number,
  baseY: number,
  h: number,
  r: number,
  yaw: number,
  pal: RenderThemePalette,
  ignitionGlow: number
): void {
  const ellH = r * 0.22
  ctx.save()
  ctx.beginPath()
  ctx.moveTo(cx - r, baseY)
  ctx.bezierCurveTo(cx - r, baseY - h * 0.56, cx - r * 0.38, baseY - h * 0.92, cx, baseY - h)
  ctx.bezierCurveTo(cx + r * 0.38, baseY - h * 0.92, cx + r, baseY - h * 0.56, cx + r, baseY)
  ctx.ellipse(cx, baseY, r, ellH, 0, 0, Math.PI, false)
  ctx.closePath()

  ctx.fillStyle = makeCylinderGrad(ctx, cx, r, yaw, pal, 'base', ignitionGlow)
  ctx.fill()

  if (pal.mode === 'light') {
    ctx.strokeStyle = 'rgba(30, 41, 59, 0.42)'
    ctx.lineWidth = 1
    ctx.stroke()
  }

  // Fairing split seam rotating with yaw
  const seamX = cx + Math.sin(yaw * 0.9) * r * 0.65
  ctx.beginPath()
  ctx.moveTo(cx, baseY - h)
  ctx.quadraticCurveTo(seamX, baseY - h * 0.45, seamX, baseY + ellH * 0.6)
  ctx.strokeStyle = 'rgba(15,23,42,0.22)'
  ctx.lineWidth = 1
  ctx.stroke()

  // Nose tip cap + escape telemetry needle
  ctx.beginPath()
  ctx.arc(cx, baseY - h + 3.5, 3, 0, Math.PI * 2)
  ctx.fillStyle = pal.interstageSpec
  ctx.fill()

  ctx.beginPath()
  ctx.moveTo(cx, baseY - h)
  ctx.lineTo(cx, baseY - h - 11)
  ctx.strokeStyle = pal.hullLight
  ctx.lineWidth = 1.5
  ctx.stroke()
  ctx.restore()
}

function draw3DEngineSection(
  ctx: CanvasRenderingContext2D,
  cx: number,
  topY: number,
  r: number,
  yaw: number,
  pal: RenderThemePalette,
  ignitionGlow: number,
  phaseTimeSec: number
): void {
  ctx.save()
  // Carbon-fiber booster skirt
  draw3DCylinderStage(ctx, cx, topY, 20, r, yaw, pal, { isCarbon: true, ignitionGlow })

  // 4 folded landing legs rotating with yaw
  const legAngles = [-1.15, -0.35, 0.45, 1.25]
  for (const baseA of legAngles) {
    const a = baseA + yaw * 0.9
    if (Math.cos(a) > -0.15) {
      const lx = cx + Math.sin(a) * (r + 1.5)
      const w = 4.2 * Math.max(0.4, Math.cos(a))
      ctx.fillStyle = pal.interstageDark
      ctx.strokeStyle = pal.mode === 'cvd' ? '#cbd5e1' : 'rgba(148,186,255,0.34)'
      ctx.lineWidth = 0.85
      ctx.beginPath()
      ctx.moveTo(lx - w * 0.6, topY - 10)
      ctx.lineTo(lx + w * 0.6, topY - 10)
      ctx.lineTo(lx + w * 1.12, topY + 22)
      ctx.lineTo(lx - w * 1.12, topY + 22)
      ctx.closePath()
      ctx.fill()
      ctx.stroke()
    }
  }

  // 3 sculpted metallic bell nozzles
  const nozzleOffsets = [-0.5, 0, 0.5]
  for (const off of nozzleOffsets) {
    const nx = cx + off * r + Math.sin(yaw) * 3.5
    const ny = topY + 21
    const ng = ctx.createLinearGradient(nx - 7, ny, nx + 7, ny)
    ng.addColorStop(0, '#1e293b')
    ng.addColorStop(0.42, '#94a3b8')
    ng.addColorStop(0.75, '#334155')
    ng.addColorStop(1, ignitionGlow > 0.1 ? '#fbbf24' : '#475569')
    ctx.beginPath()
    ctx.moveTo(nx - 4, ny)
    ctx.lineTo(nx + 4, ny)
    ctx.lineTo(nx + 6.8, ny + 12)
    ctx.lineTo(nx - 6.8, ny + 12)
    ctx.closePath()
    ctx.fillStyle = ng
    ctx.fill()

    ctx.beginPath()
    ctx.ellipse(nx, ny + 12, 6.5, 2, 0, 0, Math.PI * 2)
    ctx.fillStyle =
      ignitionGlow > 0.05
        ? `rgba(255, 245, 190, ${Math.min(1, ignitionGlow * 1.2).toFixed(2)})`
        : '#090d16'
    ctx.fill()
  }

  // Supersonic exhaust plume + Mach shock diamonds (during liftoff only)
  if (ignitionGlow > 0.04) {
    const flicker = Math.sin(phaseTimeSec * 42) * 7
    const plumeLen = 54 + ignitionGlow * 74 + flicker
    const baseFlameY = topY + 33

    const outerG = ctx.createRadialGradient(
      cx,
      baseFlameY + 10,
      4,
      cx,
      baseFlameY + plumeLen * 0.45,
      plumeLen * 0.72
    )
    outerG.addColorStop(0, `rgba(255, 252, 225, ${(ignitionGlow * 0.96).toFixed(2)})`)
    outerG.addColorStop(0.32, `rgba(255, 175, 45, ${(ignitionGlow * 0.82).toFixed(2)})`)
    outerG.addColorStop(0.68, `rgba(234, 88, 12, ${(ignitionGlow * 0.42).toFixed(2)})`)
    outerG.addColorStop(1, 'rgba(234, 88, 12, 0)')
    ctx.fillStyle = outerG
    ctx.beginPath()
    ctx.moveTo(cx - r * 0.76, baseFlameY)
    ctx.quadraticCurveTo(cx - r * 1.04, baseFlameY + plumeLen * 0.55, cx, baseFlameY + plumeLen)
    ctx.quadraticCurveTo(cx + r * 1.04, baseFlameY + plumeLen * 0.55, cx + r * 0.76, baseFlameY)
    ctx.closePath()
    ctx.fill()

    // 4 Mach shock diamonds
    for (let d = 0; d < 4; d += 1) {
      const dy = baseFlameY + 9 + d * 14
      const dw = Math.max(2.5, 9.5 - d * 1.9)
      ctx.fillStyle = `rgba(255, 255, 255, ${(ignitionGlow * (0.9 - d * 0.18)).toFixed(2)})`
      ctx.beginPath()
      ctx.moveTo(cx, dy - 4.5)
      ctx.lineTo(cx + dw, dy)
      ctx.lineTo(cx, dy + 5.5)
      ctx.lineTo(cx - dw, dy)
      ctx.closePath()
      ctx.fill()
    }
  }

  ctx.restore()
}

export interface TowerCornerProjection {
  id: 'FL' | 'FR' | 'BL' | 'BR'
  x: number
  topY: number
  baseY: number
  z: number
}

export interface TowerFaceProjection {
  id: 'front' | 'back' | 'left' | 'right'
  left: TowerCornerProjection
  right: TowerCornerProjection
  avgZ: number
  visible: boolean
}

export interface LaunchTowerProjection {
  cx: number
  yaw: number
  towerW: number
  towerD: number
  topY: number
  baseY: number
  corners: {
    fl: TowerCornerProjection
    fr: TowerCornerProjection
    bl: TowerCornerProjection
    br: TowerCornerProjection
  }
  orderedColumns: TowerCornerProjection[]
  faces: TowerFaceProjection[]
  minX: number
  maxX: number
  topCenter: Point2D
  baseCenter: Point2D
  beacon: Point2D
  mastTop: Point2D
  boomLeft: number
  boomRight: number
  boomY: number
  umbilicalHingeX: number
}

export function projectLaunchTowerGeometry(
  towerX: number,
  towerW: number,
  topY: number,
  baseY: number,
  yaw: number,
  rocketCX?: number
): LaunchTowerProjection {
  const angle = Number.isFinite(yaw) ? yaw : 0
  const cx = towerX + towerW / 2
  const halfW = towerW / 2
  const towerD = towerW * 0.78
  const halfD = towerD / 2
  const cosY = Math.cos(angle)
  const sinY = Math.sin(angle)
  const depthYTilt = 0.18

  const projectCorner = (
    id: TowerCornerProjection['id'],
    localX: number,
    localZ: number
  ): TowerCornerProjection => {
    const rx = localX * cosY + localZ * sinY
    const rz = -localX * sinY + localZ * cosY
    const yOff = rz * depthYTilt
    return {
      id,
      x: cx + rx,
      topY: topY + yOff,
      baseY: baseY + yOff,
      z: rz
    }
  }

  const fl = projectCorner('FL', -halfW, halfD)
  const fr = projectCorner('FR', halfW, halfD)
  const bl = projectCorner('BL', -halfW, -halfD)
  const br = projectCorner('BR', halfW, -halfD)

  const orderedColumns = [fl, fr, bl, br].sort((a, b) => a.z - b.z)

  const faces: TowerFaceProjection[] = [
    {
      id: 'back',
      left: bl,
      right: br,
      avgZ: (bl.z + br.z) / 2,
      visible: -cosY > 0.02
    },
    {
      id: 'left',
      left: bl,
      right: fl,
      avgZ: (bl.z + fl.z) / 2,
      visible: sinY > 0.02
    },
    {
      id: 'right',
      left: fr,
      right: br,
      avgZ: (fr.z + br.z) / 2,
      visible: -sinY > 0.02
    },
    {
      id: 'front',
      left: fl,
      right: fr,
      avgZ: (fl.z + fr.z) / 2,
      visible: cosY > 0.02
    }
  ].sort((a, b) => a.avgZ - b.avgZ)

  const minX = Math.min(fl.x, fr.x, bl.x, br.x)
  const maxX = Math.max(fl.x, fr.x, bl.x, br.x)

  const topCenter: Point2D = {
    x: (fl.x + fr.x + bl.x + br.x) / 4,
    y: (fl.topY + fr.topY + bl.topY + br.topY) / 4
  }
  const baseCenter: Point2D = {
    x: (fl.x + fr.x + bl.x + br.x) / 4,
    y: (fl.baseY + fr.baseY + bl.baseY + br.baseY) / 4
  }
  const mastTop: Point2D = { x: topCenter.x, y: topCenter.y - 15 }
  const beacon: Point2D = { x: topCenter.x, y: topCenter.y - 16 }

  const boomLeft = minX - 5
  const boomRight =
    rocketCX !== undefined
      ? Math.max(maxX + 8, boomLeft + 72, rocketCX + 19)
      : Math.max(maxX + 8, boomLeft + 72)
  const boomY = topCenter.y + 2

  return {
    cx,
    yaw: angle,
    towerW,
    towerD,
    topY,
    baseY,
    corners: { fl, fr, bl, br },
    orderedColumns,
    faces,
    minX,
    maxX,
    topCenter,
    baseCenter,
    beacon,
    mastTop,
    boomLeft,
    boomRight,
    boomY,
    umbilicalHingeX: maxX
  }
}

function draw3DLaunchTower(
  ctx: CanvasRenderingContext2D,
  proj: LaunchTowerProjection,
  rocketCX: number,
  pal: RenderThemePalette,
  ignitionGlow: number,
  padAlert: 'hold' | 'fault' | 'none',
  craneDrop: number
): void {
  const { fl, fr, bl, br } = proj.corners
  const bays = Math.max(1, Math.floor((proj.baseY - proj.topY) / 22))
  const isCvd = pal.mode === 'cvd'

  const drawFaceTruss = (
    face: TowerFaceProjection,
    alpha: number,
    lineWidth: number,
    withDiagonals: boolean,
    fillShadeAlpha: number
  ): void => {
    if (Math.abs(face.right.x - face.left.x) < 0.8) return
    const { left, right } = face

    if (fillShadeAlpha > 0 && !isCvd) {
      ctx.save()
      ctx.globalAlpha = fillShadeAlpha
      ctx.fillStyle = pal.towerSteel
      ctx.beginPath()
      ctx.moveTo(left.x, left.topY)
      ctx.lineTo(right.x, right.topY)
      ctx.lineTo(right.x, right.baseY)
      ctx.lineTo(left.x, left.baseY)
      ctx.closePath()
      ctx.fill()
      ctx.restore()
    }

    ctx.save()
    ctx.globalAlpha = alpha
    ctx.strokeStyle = pal.towerSteel
    ctx.lineWidth = lineWidth
    ctx.beginPath()
    for (let i = 0; i < bays; i += 1) {
      const t0 = i / bays
      const t1 = (i + 1) / bays
      const ly0 = left.topY + (left.baseY - left.topY) * t0
      const ly1 = left.topY + (left.baseY - left.topY) * t1
      const ry0 = right.topY + (right.baseY - right.topY) * t0
      const ry1 = right.topY + (right.baseY - right.topY) * t1
      ctx.moveTo(left.x, ly0)
      ctx.lineTo(right.x, ry0)
      if (withDiagonals) {
        ctx.moveTo(left.x, ly0)
        ctx.lineTo(right.x, ry1)
        ctx.moveTo(right.x, ry0)
        ctx.lineTo(left.x, ly1)
      }
    }
    ctx.stroke()
    ctx.restore()
  }

  ctx.save()

  // 1) Grounded 3D concrete plinth pedestal anchored beneath all 4 corners
  const plinthPt = (c: TowerCornerProjection): Point2D => ({
    x: proj.baseCenter.x + (c.x - proj.baseCenter.x) * 1.32,
    y: proj.baseCenter.y + (c.baseY - proj.baseCenter.y) * 1.15
  })
  const pBL = plinthPt(bl)
  const pBR = plinthPt(br)
  const pFR = plinthPt(fr)
  const pFL = plinthPt(fl)
  const plinthH = 4

  const drawPlinthSkirt = (a: Point2D, b: Point2D): void => {
    ctx.fillStyle = pal.trenchFill
    ctx.beginPath()
    ctx.moveTo(a.x, a.y)
    ctx.lineTo(b.x, b.y)
    ctx.lineTo(b.x, b.y + plinthH)
    ctx.lineTo(a.x, a.y + plinthH)
    ctx.closePath()
    ctx.fill()
  }
  const leftFace = proj.faces.find((f) => f.id === 'left')
  const rightFace = proj.faces.find((f) => f.id === 'right')
  if (leftFace?.visible) drawPlinthSkirt(pBL, pFL)
  if (rightFace?.visible) drawPlinthSkirt(pFR, pBR)
  drawPlinthSkirt(pFL, pFR)

  ctx.fillStyle = pal.groundTop
  ctx.strokeStyle = pal.towerSteel
  ctx.lineWidth = 1.1
  ctx.beginPath()
  ctx.moveTo(pBL.x, pBL.y)
  ctx.lineTo(pBR.x, pBR.y)
  ctx.lineTo(pFR.x, pFR.y)
  ctx.lineTo(pFL.x, pFL.y)
  ctx.closePath()
  ctx.fill()
  ctx.stroke()

  // 2) Back face & occluded side face depth ties (drawn behind columns)
  for (const face of proj.faces) {
    if (face.id === 'back') {
      drawFaceTruss(face, isCvd ? 0.52 : 0.42, 0.85, true, 0)
    } else if ((face.id === 'left' || face.id === 'right') && !face.visible) {
      drawFaceTruss(face, isCvd ? 0.42 : 0.32, 0.8, false, 0)
    }
  }

  // 3) Back vertical steel columns (z < 0, occluded by front truss)
  ctx.save()
  ctx.strokeStyle = pal.towerSteel
  ctx.lineWidth = 1.35
  ctx.globalAlpha = isCvd ? 0.82 : 0.72
  ctx.beginPath()
  for (const col of proj.orderedColumns) {
    if (col.z < 0) {
      ctx.moveTo(col.x, col.topY)
      ctx.lineTo(col.x, col.baseY)
    }
  }
  ctx.stroke()
  ctx.restore()

  // 4) Visible side face & front face X-lattice trusses
  for (const face of proj.faces) {
    if ((face.id === 'left' || face.id === 'right') && face.visible) {
      drawFaceTruss(face, isCvd ? 0.9 : 0.84, 0.95, true, 0.12)
    } else if (face.id === 'front') {
      drawFaceTruss(face, 1, 1.05, true, 0)
    }
  }

  // 5) Closed bottom perimeter sill beam
  ctx.save()
  ctx.strokeStyle = pal.towerSteel
  ctx.lineWidth = 1.3
  ctx.globalAlpha = 0.9
  ctx.beginPath()
  ctx.moveTo(bl.x, bl.baseY)
  ctx.lineTo(br.x, br.baseY)
  ctx.lineTo(fr.x, fr.baseY)
  ctx.lineTo(fl.x, fl.baseY)
  ctx.closePath()
  ctx.stroke()
  ctx.restore()

  // 6) Front vertical steel columns (z >= 0)
  ctx.strokeStyle = ignitionGlow > 0.1 ? '#fdba74' : pal.towerLit
  ctx.lineWidth = 1.9
  ctx.beginPath()
  for (const col of proj.orderedColumns) {
    if (col.z >= 0) {
      ctx.moveTo(col.x, col.topY)
      ctx.lineTo(col.x, col.baseY)
    }
  }
  ctx.stroke()

  // 7) Closed top perimeter crown deck
  ctx.save()
  ctx.beginPath()
  ctx.moveTo(bl.x, bl.topY)
  ctx.lineTo(br.x, br.topY)
  ctx.lineTo(fr.x, fr.topY)
  ctx.lineTo(fl.x, fl.topY)
  ctx.closePath()
  ctx.globalAlpha = isCvd ? 0.4 : 0.28
  ctx.fillStyle = pal.towerSteel
  ctx.fill()
  ctx.globalAlpha = 1
  ctx.strokeStyle = pal.towerLit
  ctx.lineWidth = 1.35
  ctx.stroke()
  ctx.restore()

  // 8) Lightning mast + static aviation beacon anchored at 4-column top-face center
  ctx.strokeStyle = pal.towerLit
  ctx.lineWidth = 1.5
  ctx.beginPath()
  ctx.moveTo(proj.topCenter.x, proj.topCenter.y)
  ctx.lineTo(proj.mastTop.x, proj.mastTop.y)
  ctx.stroke()

  ctx.beginPath()
  ctx.arc(proj.beacon.x, proj.beacon.y, 2.8, 0, Math.PI * 2)
  ctx.fillStyle =
    padAlert === 'hold' ? pal.holdColor : padAlert === 'fault' ? pal.faultColor : '#f43f5e'
  ctx.fill()

  // 9) Overhead hammerhead crane boom spanning past leftmost projected column to rocket centerline
  const boomLen = Math.max(72, proj.boomRight - proj.boomLeft)
  ctx.fillStyle = pal.towerLit
  ctx.fillRect(proj.boomLeft, proj.boomY, boomLen, 4.5)
  ctx.fillStyle = pal.towerSteel
  ctx.fillRect(proj.boomLeft, proj.boomY + 4.5, boomLen, 2)

  // Crane hoist cables during finite new-worker docking transition
  if (craneDrop > 0.01) {
    ctx.strokeStyle = pal.workingRing
    ctx.lineWidth = 1.25
    ctx.beginPath()
    ctx.moveTo(rocketCX - 9, proj.boomY + 6.5)
    ctx.lineTo(rocketCX - 9, proj.boomY + 6.5 + craneDrop * 82)
    ctx.moveTo(rocketCX + 9, proj.boomY + 6.5)
    ctx.lineTo(rocketCX + 9, proj.boomY + 6.5 + craneDrop * 82)
    ctx.stroke()
  }

  ctx.restore()
}

export class GantryStageController {
  private readonly host: HTMLElement
  private readonly callbacks: GantryStageCallbacks

  private stageEl: HTMLElement | null = null
  private padsGridEl: HTMLElement | null = null
  private resonanceSvg: SVGSVGElement | null = null
  private hangarEl: HTMLElement | null = null

  private padsById = new Map<string, PadDomEntry>()
  private padOrder: string[] = []
  private intersectingPadIds = new Set<string>()
  private io: IntersectionObserver | null = null

  private hasInitialized = false
  private prevWorkerIdsByBot = new Map<string, Set<string>>()
  private playedLiftoffAtByBot = new Map<string, number>()

  private hoveredHelperId: string | null = null
  private hidden = false
  private disposed = false
  private lastWidth = 640

  private rafId: number | null = null
  private lastRafMs = 0

  private readonly boundStepAnimation: (ts: number) => void
  private readonly boundVisibilityChange: () => void
  private readonly boundWindowResize: () => void
  private unsubscribeNyStore: (() => void) | null = null
  private lastNySurfaceSig = ''

  constructor(host: HTMLElement, callbacks: GantryStageCallbacks) {
    this.host = host
    this.callbacks = callbacks
    this.boundStepAnimation = (ts) => this.stepAnimation(ts)
    this.boundVisibilityChange = () => {
      if (this.isDocumentHidden()) {
        this.pauseAndReleaseCanvases()
      } else if (!this.hidden && !this.disposed) {
        this.reconcileLiveCanvasesAndPaint()
      }
    }
    this.boundWindowResize = () => {
      if (this.hoveredHelperId) {
        this.drawResonanceBeams()
      }
      if (!this.hidden && !this.disposed && !this.isDocumentHidden()) {
        this.reconcileLiveCanvasesAndPaint()
      }
    }

    if (typeof document !== 'undefined' && typeof document.addEventListener === 'function') {
      document.addEventListener('visibilitychange', this.boundVisibilityChange)
    }
    if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
      window.addEventListener('resize', this.boundWindowResize)
    }
    if (callbacks.nyReplyStore) {
      this.unsubscribeNyStore = callbacks.nyReplyStore.subscribe(() => {
        if (this.disposed || this.hidden) return
        const sig = callbacks.nyReplyStore!.getSurfaceRenderSig('gantry')
        if (sig === this.lastNySurfaceSig) return
        this.lastNySurfaceSig = sig
        for (const entry of this.padsById.values()) {
          this.syncPadHeaderAndChrome(entry, entry.lastMsg)
          this.syncHoldConsole(entry)
          if (entry.isLiveCanvas && !this.isDocumentHidden()) {
            this.paintPadFrame(entry, this.nowMs())
          }
        }
      })
    }
    this.initIntersectionObserver()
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

  private initIntersectionObserver(): void {
    if (typeof IntersectionObserver !== 'function') return
    try {
      this.io = new IntersectionObserver(
        (entries) => {
          let changed = false
          for (const entry of entries) {
            const target = entry.target as HTMLElement
            const padId = target?.dataset?.gantryPad
            if (!padId) continue
            if (entry.isIntersecting) {
              if (!this.intersectingPadIds.has(padId)) {
                this.intersectingPadIds.add(padId)
                changed = true
              }
            } else if (this.intersectingPadIds.delete(padId)) {
              changed = true
            }
          }
          if (changed && !this.hidden && !this.disposed && !this.isDocumentHidden()) {
            this.reconcileLiveCanvasesAndPaint()
          }
        },
        { rootMargin: '80px 0px' }
      )
    } catch {
      this.io = null
    }
  }

  private ensureStageScaffold(msg: UiMessages): HTMLElement {
    if (this.stageEl && this.stageEl.parentElement === this.host) {
      this.stageEl.setAttribute('aria-label', msg.gantryStageAriaLabel)
      return this.stageEl
    }

    if (!this.stageEl) {
      const stage = el('section', 'bf-gantry-stage')
      stage.setAttribute('role', 'region')
      stage.setAttribute('aria-label', msg.gantryStageAriaLabel)

      const padsGrid = el('div', 'bf-gantry-pads-grid')

      const resonance = svgEl('svg')
      resonance.setAttribute('class', 'bf-gantry-resonance-layer')
      resonance.setAttribute('aria-hidden', 'true')

      const hangar = el('section', 'bf-gantry-hangar')
      hangar.dataset.gantryHangar = '1'
      hangar.hidden = true

      stage.appendChild(padsGrid)
      stage.appendChild(resonance)
      stage.appendChild(hangar)
      stage.addEventListener('pointerleave', () => this.setHoveredHelper(null))
      stage.addEventListener('mouseleave', () => this.setHoveredHelper(null))

      this.stageEl = stage
      this.padsGridEl = padsGrid
      this.resonanceSvg = resonance
      this.hangarEl = hangar
    } else {
      this.stageEl.setAttribute('aria-label', msg.gantryStageAriaLabel)
    }

    this.host.replaceChildren(this.stageEl)
    return this.stageEl
  }

  update(input: GantryStageUpdateInput): void {
    if (this.disposed) return

    const { groups, bots, width, locale, msg } = input
    this.lastWidth = width
    const stage = this.ensureStageScaffold(msg)
    const layoutMode = width >= GANTRY_WIDE_BREAKPOINT_PX ? 'wide' : 'narrow'
    stage.dataset.gantryLayout = layoutMode

    // Clear stale hover resonance beams on topology refresh
    if (this.hoveredHelperId) {
      this.hoveredHelperId = null
      this.clearResonanceBeams()
    }

    const groupOrderById = new Map<string, number>()
    const groupNameById = new Map<string, string>()
    groups.forEach((grp, idx) => {
      groupOrderById.set(grp.id, grp.order ?? idx)
      groupNameById.set(grp.id, getLocalizedGroupName(grp, locale))
    })

    const { armsByLeadId, activeCollabBotIds } = resolveCrossPadCollabs(bots)

    const activeBots: FleetBotNode[] = []
    const hangarBots: FleetBotNode[] = []

    for (const bot of bots) {
      if (isPureIdleForHangar(bot, activeCollabBotIds)) {
        hangarBots.push(bot)
      } else {
        activeBots.push(bot)
      }
    }

    activeBots.sort(
      (a, b) =>
        getBotStatePriority(a.state) - getBotStatePriority(b.state) ||
        (groupOrderById.get(a.groupId) ?? 999) - (groupOrderById.get(b.groupId) ?? 999) ||
        a.name.localeCompare(b.name)
    )
    hangarBots.sort((a, b) => a.name.localeCompare(b.name))

    // Remove pads for bots that disappeared or moved to Standby Hangar
    const activeIdSet = new Set(activeBots.map((b) => b.id))
    for (const [staleId, entry] of [...this.padsById.entries()]) {
      if (!activeIdSet.has(staleId)) {
        this.zeroCanvas(entry)
        this.io?.unobserve(entry.cardEl)
        entry.cardEl.remove()
        this.padsById.delete(staleId)
        this.intersectingPadIds.delete(staleId)
      }
    }

    const allBotIdSet = new Set(bots.map((b) => b.id))
    for (const staleBotId of [...this.prevWorkerIdsByBot.keys()]) {
      if (!allBotIdSet.has(staleBotId)) {
        this.prevWorkerIdsByBot.delete(staleBotId)
        this.playedLiftoffAtByBot.delete(staleBotId)
      }
    }

    const canAnimate =
      !this.hidden && !this.isDocumentHidden() && !this.callbacks.prefersReducedMotion()
    const nowTs = this.nowMs()
    let needsRaf = false

    this.padOrder = activeBots.map((b) => b.id)

    const activeGroupCounts = new Map<string, number>()
    for (const bot of activeBots) {
      activeGroupCounts.set(bot.groupId, (activeGroupCounts.get(bot.groupId) ?? 0) + 1)
    }

    activeBots.forEach((bot, idx) => {
      let entry = this.padsById.get(bot.id)
      if (!entry) {
        entry = this.createPadEntry(bot, locale, msg)
        this.padsById.set(bot.id, entry)
        this.io?.observe(entry.cardEl)
      }

      const { visible: visibleWorkers, overflowCount } = sortAndFoldWorkers(bot.workers)
      const arms = armsByLeadId.get(bot.id) ?? []
      const padAlert = resolvePadAlert(bot)
      const padCode = `PAD-${String(idx + 1).padStart(2, '0')}`
      const rawGroupName = groupNameById.get(bot.groupId) ?? bot.name
      const projectLabel =
        (activeGroupCounts.get(bot.groupId) ?? 0) >= 2 && rawGroupName !== bot.name
          ? `${rawGroupName} · ${bot.name}`
          : rawGroupName
      const accentColor = pickPadAccent(bot, idx)

      entry.bot = bot
      entry.visibleWorkers = visibleWorkers
      entry.overflowCount = overflowCount
      entry.arms = arms
      entry.padAlert = padAlert
      entry.padCode = padCode
      entry.projectLabel = projectLabel
      entry.accentColor = accentColor
      entry.lastLocale = locale
      entry.lastMsg = msg

      // Track newly added workers for finite <=1.0s hoist flash
      const prevWorkers = this.prevWorkerIdsByBot.get(bot.id)
      const nextWorkerSet = new Set(bot.workers.map((w) => w.id))
      if (this.hasInitialized && prevWorkers) {
        const newlyAdded = visibleWorkers.find((w) => !prevWorkers.has(w.id))
        if (newlyAdded && canAnimate && bot.state !== 'just_finished') {
          entry.sim.hoistStartMs = nowTs
          entry.sim.hoistWorkerId = newlyAdded.id
          entry.sim.craneDrop = 1
          entry.sim.lockFlash = 0
          needsRaf = true
        }
      }
      this.prevWorkerIdsByBot.set(bot.id, nextWorkerSet)

      // Owner Q3: Auto-ignition liftoff on new justFinishedAt (with dedup + reduced-motion skip)
      if (bot.state === 'just_finished') {
        const tsKey = bot.justFinishedAt ?? -1
        const alreadyPlayed = this.playedLiftoffAtByBot.get(bot.id) === tsKey
        if (!alreadyPlayed) {
          this.playedLiftoffAtByBot.set(bot.id, tsKey)
          if (!this.hasInitialized || !canAnimate) {
            entry.sim.phase = 'orbit'
            entry.sim.liftY = 0
            entry.sim.ignitionAmt = 0
            entry.sim.armOpenAmt = 1
            entry.sim.smokes = []
          } else {
            entry.sim.phase = 'liftoff'
            entry.sim.liftoffStartMs = nowTs
            entry.sim.liftY = 0
            entry.sim.ignitionAmt = 0.2
            entry.sim.armOpenAmt = 0
            entry.sim.smokes = []
            needsRaf = true
          }
        } else if (entry.sim.phase === 'liftoff') {
          needsRaf = true
        } else {
          entry.sim.phase = 'orbit'
        }
      } else if (entry.sim.phase !== 'assembled') {
        entry.sim.phase = 'assembled'
        entry.sim.liftY = 0
        entry.sim.ignitionAmt = 0
        entry.sim.armOpenAmt = 0
        entry.sim.smokes = []
      }

      if (entry.sim.inertiaActive || entry.sim.hoistStartMs !== null) {
        needsRaf = true
      }

      this.syncPadHeaderAndChrome(entry, msg)
      this.syncHoldConsole(entry)
    })

    // Keep persistent pad DOM nodes in sorted order without destroying canvases
    if (this.padsGridEl) {
      this.padsGridEl.dataset.padCount = String(activeBots.length)
      const desiredNodes = activeBots
        .map((b) => this.padsById.get(b.id)?.cardEl)
        .filter((node): node is HTMLElement => Boolean(node))
      const orderMatches =
        this.padsGridEl.children.length === desiredNodes.length &&
        desiredNodes.every((node, idx) => this.padsGridEl!.children[idx] === node)
      if (!orderMatches) {
        this.padsGridEl.replaceChildren(...desiredNodes)
      }
    }

    this.renderHangar(hangarBots, msg)
    this.hasInitialized = true

    if (this.hidden || this.isDocumentHidden()) {
      this.pauseAndReleaseCanvases()
      return
    }

    this.reconcileLiveCanvasesAndPaint()

    if (needsRaf && canAnimate) {
      this.ensureRafScheduled()
    } else if (!this.hasAnyActiveAnimation()) {
      this.cancelRafOnly()
    }
  }

  setHidden(hidden: boolean): void {
    this.hidden = hidden
    if (hidden) {
      this.hoveredHelperId = null
      this.clearResonanceBeams()
      this.pauseAndReleaseCanvases()
    } else if (!this.disposed && !this.isDocumentHidden()) {
      this.reconcileLiveCanvasesAndPaint()
    }
  }

  dispose(): void {
    this.disposed = true
    this.unsubscribeNyStore?.()
    this.unsubscribeNyStore = null
    this.hoveredHelperId = null
    this.clearResonanceBeams()
    this.pauseAndReleaseCanvases()
    this.io?.disconnect()
    this.io = null
    this.intersectingPadIds.clear()
    this.padsById.clear()
    this.padOrder = []
    this.prevWorkerIdsByBot.clear()
    this.playedLiftoffAtByBot.clear()
    if (typeof document !== 'undefined' && typeof document.removeEventListener === 'function') {
      document.removeEventListener('visibilitychange', this.boundVisibilityChange)
    }
    if (typeof window !== 'undefined' && typeof window.removeEventListener === 'function') {
      window.removeEventListener('resize', this.boundWindowResize)
    }
  }

  private createPadEntry(bot: FleetBotNode, locale: LocaleCode, msg: UiMessages): PadDomEntry {
    const cardEl = el('article', 'bf-gantry-pad bf-gantry-pad-card')
    cardEl.dataset.gantryPad = bot.id

    // Top beam header: project dot + code + name | alert beacon + menu + chats button
    const header = el('header', 'bf-gantry-pad-header')
    const titleWrap = el('div', 'bf-gantry-pad-title-wrap')
    const dotEl = el('span', 'bf-gantry-pad-dot')
    dotEl.setAttribute('aria-hidden', 'true')
    const codeEl = el('span', 'bf-gantry-pad-code bf-tabular-nums')
    const nameEl = el('span', 'bf-gantry-pad-name')
    titleWrap.appendChild(dotEl)
    titleWrap.appendChild(codeEl)
    titleWrap.appendChild(nameEl)

    const rightWrap = el('div', 'bf-gantry-pad-header-right')
    const beaconEl = el('button', 'bf-gantry-pad-beacon bf-tabular-nums')
    beaconEl.type = 'button'

    const menuBtn = el('button', 'bf-gantry-menu-btn', '⋯')
    menuBtn.type = 'button'
    menuBtn.dataset.gantryBotMenu = bot.id
    menuBtn.setAttribute('aria-haspopup', 'menu')

    const chatsBtn = el('button', 'bf-gantry-chats-btn bf-tabular-nums')
    chatsBtn.type = 'button'
    chatsBtn.dataset.gantryChatsBtn = bot.id

    rightWrap.appendChild(beaconEl)
    rightWrap.appendChild(menuBtn)
    rightWrap.appendChild(chatsBtn)

    header.appendChild(titleWrap)
    header.appendChild(rightWrap)
    cardEl.appendChild(header)

    // 3D viewport stage wrap
    const wrapEl = el('div', 'bf-gantry-canvas-wrap')
    const canvasEl = document.createElement('canvas')
    canvasEl.className = 'bf-gantry-canvas'
    canvasEl.setAttribute('aria-hidden', 'true')
    const ctx =
      typeof canvasEl.getContext === 'function' ? canvasEl.getContext('2d') : null

    const hudEl = el('div', 'bf-gantry-hud')

    const orbitOverlayEl = el('div', 'bf-gantry-orbit-overlay')
    orbitOverlayEl.hidden = true
    const orbitBadgeEl = el('span', 'bf-gantry-orbit-badge')
    orbitBadgeEl.dataset.gantryOrbit = '1'
    const orbitSubEl = el('span', 'bf-gantry-orbit-sub')
    orbitOverlayEl.appendChild(orbitBadgeEl)
    orbitOverlayEl.appendChild(orbitSubEl)

    wrapEl.appendChild(canvasEl)
    wrapEl.appendChild(hudEl)
    wrapEl.appendChild(orbitOverlayEl)
    cardEl.appendChild(wrapEl)

    // Pad Hold-Clearance Console mounted strictly below .bf-gantry-canvas-wrap (never covers canvas)
    const consoleEl = el('div', 'bf-gantry-hold-console')
    consoleEl.hidden = true
    cardEl.appendChild(consoleEl)

    const entry: PadDomEntry = {
      botId: bot.id,
      cardEl,
      dotEl,
      codeEl,
      nameEl,
      beaconEl,
      menuBtn,
      chatsBtn,
      wrapEl,
      consoleEl,
      canvasEl,
      ctx,
      hudEl,
      orbitOverlayEl,
      orbitBadgeEl,
      orbitSubEl,
      sim: createPadSim(bot.id),
      bot,
      visibleWorkers: [],
      overflowCount: 0,
      arms: [],
      padAlert: 'none',
      padCode: 'PAD-01',
      projectLabel: bot.name,
      accentColor: PAD_ACCENT_PALETTE[0],
      hudSig: '',
      isLiveCanvas: false,
      lastLocale: locale,
      lastMsg: msg
    }

    menuBtn.addEventListener('click', (e) => {
      e.stopPropagation()
      this.callbacks.onOpenBotMenu(entry.bot, menuBtn)
    })

    beaconEl.addEventListener('click', (e) => {
      e.stopPropagation()
      this.handlePadHoldToggle(entry)
    })

    chatsBtn.addEventListener('click', (e) => {
      e.stopPropagation()
      this.callbacks.onOpenBotDetail(entry.bot, chatsBtn, { initialTab: 'chats' })
    })

    // Interactive 3D horizontal drag rotation with finite inertial damping (0-rAF at rest)
    wrapEl.addEventListener('pointerdown', (ev) => {
      const e = ev as PointerEvent
      const target = e.target as HTMLElement | null
      if (target && typeof target.closest === 'function' && target.closest('button')) return
      if (typeof e.button === 'number' && e.button !== 0) return
      entry.sim.dragging = true
      entry.sim.inertiaActive = false
      entry.sim.yawVel = 0
      entry.sim.lastDragX = typeof e.clientX === 'number' ? e.clientX : 0
      entry.sim.lastDragMs = this.nowMs()
      if (typeof wrapEl.setPointerCapture === 'function' && typeof e.pointerId === 'number') {
        try {
          wrapEl.setPointerCapture(e.pointerId)
        } catch {
          // Ignore synthetic pointer ids
        }
      }
    })

    wrapEl.addEventListener('pointermove', (ev) => {
      if (!entry.sim.dragging) return
      const e = ev as PointerEvent
      const clientX = typeof e.clientX === 'number' ? e.clientX : entry.sim.lastDragX
      const now = this.nowMs()
      const dx = clientX - entry.sim.lastDragX
      const dtSec = Math.max(0.008, (now - entry.sim.lastDragMs) / 1000)
      const deltaYaw = dx * 0.0065
      entry.sim.yaw = clamp(entry.sim.yaw + deltaYaw, -MAX_YAW_RAD, MAX_YAW_RAD)
      entry.sim.yawVel = clamp(deltaYaw / dtSec, -4.2, 4.2)
      entry.sim.lastDragX = clientX
      entry.sim.lastDragMs = now
      if (entry.isLiveCanvas && !this.hidden && !this.isDocumentHidden()) {
        this.paintPadFrame(entry, now)
      }
    })

    const finishDrag = (ev: Event): void => {
      if (!entry.sim.dragging) return
      const e = ev as PointerEvent
      entry.sim.dragging = false
      if (typeof wrapEl.releasePointerCapture === 'function' && typeof e.pointerId === 'number') {
        try {
          wrapEl.releasePointerCapture(e.pointerId)
        } catch {
          // Ignore synthetic pointer ids
        }
      }
      if (
        !this.hidden &&
        !this.isDocumentHidden() &&
        !this.callbacks.prefersReducedMotion() &&
        Math.abs(entry.sim.yawVel) > 0.02
      ) {
        entry.sim.inertiaActive = true
        entry.sim.inertiaStartMs = this.nowMs()
        this.ensureRafScheduled()
      } else {
        entry.sim.yawVel = 0
        entry.sim.inertiaActive = false
      }
    }

    wrapEl.addEventListener('pointerup', finishDrag)
    wrapEl.addEventListener('pointercancel', finishDrag)

    return entry
  }

  private handlePadHoldToggle(entry: PadDomEntry): void {
    const nyStore = this.callbacks.nyReplyStore
    if (entry.padAlert !== 'hold') return
    const firstItem = nyStore?.getFirstOpenableItem(entry.bot) ?? null
    if (nyStore && firstItem && firstItem.number !== null) {
      const ref: NeedsYouReplyItemRef = {
        botId: entry.bot.id,
        itemNumber: firstItem.number,
        itemUid: firstItem.uid,
        title: firstItem.title,
        question: firstItem.question,
        chatId: firstItem.chatId
      }
      nyStore.toggle('gantry', ref)
      return
    }
    const fallback = entry.bot.needsYouItems[0]
    if (fallback && this.callbacks.onFocusNeedsYou) {
      this.callbacks.onFocusNeedsYou(entry.bot.id, fallback.uid, fallback.chatId)
    }
  }

  private syncHoldConsole(entry: PadDomEntry): void {
    const nyStore = this.callbacks.nyReplyStore
    const consoleEl = entry.consoleEl
    if (!nyStore) {
      consoleEl.hidden = true
      consoleEl.replaceChildren()
      return
    }

    // 1. If a numbered needsYouItem of this bot is currently expanded in gantry -> mount persistent panel
    for (const item of entry.bot.needsYouItems) {
      if (item.number === null) continue
      if (nyStore.isOpen('gantry', entry.bot.id, item.number)) {
        const ref: NeedsYouReplyItemRef = {
          botId: entry.bot.id,
          itemNumber: item.number,
          itemUid: item.uid,
          title: item.title,
          question: item.question,
          chatId: item.chatId
        }
        const panel = nyStore.getOrCreatePanel('gantry', ref, entry.lastMsg, {
          showHeader: true,
          showNativeJumpInFooter: false,
          onClose: () => nyStore.collapseSurface('gantry')
        })
        consoleEl.hidden = false
        if (panel.el.parentElement !== consoleEl) {
          consoleEl.replaceChildren(panel.el)
        }
        return
      }
    }

    // 2. If any item of this bot is in dispatched_waiting -> converge to compact single-line telemetry receipt
    for (const item of entry.bot.needsYouItems) {
      if (item.number === null) continue
      const nyEntry = nyStore.getEntry(entry.bot.id, item.number)
      if (nyEntry && nyEntry.phase === 'dispatched_waiting') {
        consoleEl.hidden = false
        consoleEl.replaceChildren(
          createNeedsYouReceiptElement({
            entry: nyEntry,
            msg: entry.lastMsg,
            compact: true,
            prefixNumber: true,
            onFocusNative: () =>
              this.callbacks.onFocusNeedsYou?.(
                entry.bot.id,
                item.uid,
                nyEntry.detail?.chatId ?? item.chatId
              ),
            onToggleRefresh: () =>
              nyStore.toggle('gantry', {
                botId: entry.bot.id,
                itemNumber: item.number!,
                itemUid: item.uid,
                title: item.title,
                question: item.question,
                chatId: item.chatId
              })
          })
        )
        return
      }
    }

    consoleEl.hidden = true
    consoleEl.replaceChildren()
  }

  private syncPadHeaderAndChrome(entry: PadDomEntry, msg: UiMessages): void {
    const { bot, padAlert, sim } = entry
    const nyStore = this.callbacks.nyReplyStore
    const isResuming = Boolean(
      padAlert === 'hold' && nyStore && nyStore.areAllBotItemsDispatched(bot)
    )
    const firstHoldItem = nyStore?.getFirstOpenableItem(bot) ?? null

    entry.cardEl.classList.toggle('is-hold', padAlert === 'hold' && !isResuming)
    entry.cardEl.classList.toggle('is-resuming', isResuming)
    entry.cardEl.classList.toggle('is-fault', padAlert === 'fault')
    entry.cardEl.classList.toggle('is-orbit', sim.phase === 'orbit')

    if (padAlert === 'hold' && !isResuming) {
      entry.cardEl.setAttribute('data-pad-alert', 'hold')
    } else if (padAlert === 'fault') {
      entry.cardEl.setAttribute('data-pad-alert', 'fault')
    } else {
      entry.cardEl.removeAttribute('data-pad-alert')
    }

    entry.dotEl.style.background = entry.accentColor
    entry.codeEl.textContent = entry.padCode
    entry.nameEl.textContent = entry.projectLabel
    entry.nameEl.title = `${entry.projectLabel} — ${bot.name}`

    entry.menuBtn.title = msg.botMenuTooltip
    entry.menuBtn.setAttribute('aria-label', msg.botMenuLabel(bot.name))

    // Top-beam Chats button: reads openChatsCountCache ONLY (0 IPC)
    const cachedChats = this.callbacks.getOpenChatsCount(bot.id)
    const showChatsNum = cachedChats !== null && cachedChats >= 2
    entry.chatsBtn.className = `bf-gantry-chats-btn bf-tabular-nums${showChatsNum ? ' has-multi' : ' is-single'}`
    const chatsLabel = msg.cardDrawerButton(cachedChats)
    entry.chatsBtn.title = `${bot.name} — ${chatsLabel}`
    entry.chatsBtn.setAttribute('aria-label', `${bot.name} — ${chatsLabel}`)
    const chatsChildren: HTMLElement[] = [createWindowsStackSvg('bf-gantry-chats-svg') as unknown as HTMLElement]
    if (showChatsNum) {
      chatsChildren.push(el('span', 'bf-gantry-chats-count', String(cachedChats)))
    }
    entry.chatsBtn.replaceChildren(...chatsChildren)

    // Beacon text & interactivity
    let beaconClass = 'bf-gantry-pad-beacon bf-tabular-nums '
    entry.beaconEl.removeAttribute('data-ny-toggle')
    if (sim.phase === 'orbit') {
      beaconClass += 'is-orbit'
      entry.beaconEl.textContent = msg.gantryOrbitBadge
    } else if (sim.phase === 'liftoff') {
      beaconClass += 'is-liftoff'
      entry.beaconEl.textContent = 'LIFTOFF'
    } else if (isResuming) {
      beaconClass += 'is-resuming'
      entry.beaconEl.textContent = 'RESUMING'
    } else if (padAlert === 'hold') {
      beaconClass += 'is-hold'
      entry.beaconEl.textContent = firstHoldItem ? 'T-HOLD ▾' : 'T-HOLD'
      if (firstHoldItem && firstHoldItem.number !== null) {
        entry.beaconEl.setAttribute('data-ny-toggle', String(firstHoldItem.number))
      }
    } else if (padAlert === 'fault') {
      beaconClass += 'is-fault'
      entry.beaconEl.textContent = 'FAULT'
    } else if (bot.state === 'waiting') {
      beaconClass += 'is-waiting'
      entry.beaconEl.textContent = 'WAIT'
    } else {
      beaconClass += 'is-ready'
      entry.beaconEl.textContent = '3D READY'
    }
    entry.beaconEl.className = beaconClass

    // Orbit overlay visibility (only shown when converged to orbit!)
    if (sim.phase === 'orbit') {
      entry.orbitOverlayEl.hidden = false
      entry.orbitBadgeEl.setAttribute('data-gantry-orbit', '1')
      entry.orbitBadgeEl.textContent = msg.gantryOrbitBadge
      entry.orbitSubEl.textContent = entry.projectLabel.includes(bot.name)
        ? entry.projectLabel
        : `${bot.name} · ${entry.projectLabel}`
    } else {
      entry.orbitOverlayEl.hidden = true
      entry.orbitBadgeEl.removeAttribute('data-gantry-orbit')
    }
  }

  private renderHangar(hangarBots: readonly FleetBotNode[], msg: UiMessages): void {
    if (!this.hangarEl) return
    if (hangarBots.length === 0) {
      this.hangarEl.hidden = true
      this.hangarEl.replaceChildren()
      return
    }

    this.hangarEl.hidden = false
    const frag = document.createDocumentFragment()
    const title = el('span', 'bf-gantry-hangar-title', msg.gantryHangarTitle)
    frag.appendChild(title)

    const list = el('div', 'bf-gantry-hangar-list')
    for (const bot of hangarBots) {
      const btn = el('button', 'bf-gantry-hangar-berth')
      btn.type = 'button'
      btn.dataset.gantryHangarBot = bot.id
      btn.dataset.stageBotId = bot.id
      btn.dataset.botId = bot.id
      btn.title = bot.specialty ? `${bot.name} — ${bot.specialty}` : bot.name
      btn.setAttribute('aria-label', msg.botCardAriaLabel(bot.name))

      const av = el('span', 'bf-gantry-hangar-av')
      av.dataset.avatarBot = bot.id
      this.callbacks.populateAvatarSlot(av, bot)
      btn.appendChild(av)
      btn.appendChild(el('span', 'bf-gantry-hangar-name', bot.name))

      btn.addEventListener('click', (e) => {
        e.stopPropagation()
        this.callbacks.onFocusBot(bot)
      })
      list.appendChild(btn)
    }

    frag.appendChild(list)
    this.hangarEl.replaceChildren(frag)
  }

  private selectLiveCanvasPadIds(): Set<string> {
    const live = new Set<string>()
    if (this.hidden || this.isDocumentHidden() || this.disposed) return live

    // Prioritize intersecting pads in DOM order up to GANTRY_MAX_LIVE_CANVASES
    for (const id of this.padOrder) {
      if (live.size >= GANTRY_MAX_LIVE_CANVASES) break
      if (this.intersectingPadIds.has(id)) {
        live.add(id)
      }
    }
    // Fill remaining slots (or handle test environments where IO hasn't fired)
    for (const id of this.padOrder) {
      if (live.size >= GANTRY_MAX_LIVE_CANVASES) break
      live.add(id)
    }
    return live
  }

  private reconcileLiveCanvasesAndPaint(): void {
    const liveIds = this.selectLiveCanvasPadIds()
    const now = this.nowMs()
    for (const id of this.padOrder) {
      const entry = this.padsById.get(id)
      if (!entry) continue
      if (liveIds.has(id)) {
        entry.isLiveCanvas = true
        entry.cardEl.dataset.canvasLive = '1'
        this.paintPadFrame(entry, now)
      } else {
        this.zeroCanvas(entry)
        // Still keep interactive HUD anchors laid out cleanly for scrolled-out pads
        const dims = this.measureCanvasLogicalSize(entry)
        const anchors = this.computeGeometryAnchors(entry, dims.w, dims.h)
        this.syncPadHud(entry, anchors)
      }
    }
  }

  private measureCanvasLogicalSize(entry: PadDomEntry): { w: number; h: number } {
    const isNarrow = this.lastWidth < GANTRY_WIDE_BREAKPOINT_PX
    const fallbackW = isNarrow ? Math.max(280, this.lastWidth - 24) : Math.max(280, Math.floor((this.lastWidth - 34) / 2))
    const fallbackH = isNarrow ? 340 : 360
    const rawW = entry.wrapEl.clientWidth
    const rawH = entry.wrapEl.clientHeight
    // FakeElement defaults clientWidth=220, clientHeight=240; ensure sensible layout width
    const w = rawW > 0 ? rawW : fallbackW
    const h = rawH > 0 ? rawH : fallbackH
    return { w, h }
  }

  private computePadLayout(entry: PadDomEntry, W: number, H: number): PadLayoutMetrics {
    const isNarrow = W < 360 || this.lastWidth < GANTRY_WIDE_BREAKPOINT_PX
    const padBaseY = H - 44
    const hasArms = entry.arms.length > 0
    const rocketCX = Math.round(W * (hasArms ? 0.44 : 0.42))
    const towerW = isNarrow ? 18 : 22
    const towerX = isNarrow ? 8 : Math.max(10, Math.min(rocketCX - 94, Math.round(W * 0.04)))
    const rocketR = W < 320 ? 20 : isNarrow ? 22 : 25
    const visibleCount = entry.visibleWorkers.length
    const stageH = visibleCount >= 4 ? 32 : 38
    const interstageH = visibleCount >= 4 ? 7 : 8
    const noseH = W < 320 ? 48 : 54
    const engineY = padBaseY - 22 - entry.sim.liftY
    const totalStagesH = visibleCount > 0 ? visibleCount * (stageH + interstageH) : 46
    const noseBaseY = engineY - totalStagesH
    const towerTopY = 30
    return {
      isNarrow,
      padBaseY,
      rocketCX,
      towerX,
      towerW,
      rocketR,
      visibleCount,
      stageH,
      interstageH,
      noseH,
      engineY,
      totalStagesH,
      noseBaseY,
      towerTopY
    }
  }

  private computeGeometryAnchors(entry: PadDomEntry, W: number, H: number): HudAnchors {
    const layout = this.computePadLayout(entry, W, H)
    const {
      isNarrow,
      padBaseY,
      rocketCX,
      towerX,
      towerW,
      rocketR,
      visibleCount,
      stageH,
      interstageH,
      noseH,
      engineY,
      noseBaseY,
      towerTopY
    } = layout

    // For 0-worker short rockets, place lead pin cleanly above the nosecone tip so fairing stays unobstructed
    const leadY =
      visibleCount === 0
        ? clamp(noseBaseY - noseH - 22, 24, H - 56)
        : clamp(noseBaseY - noseH * 0.44, 24, H - 56)
    const chipX = Math.min(W - 112, rocketCX + rocketR + 18)
    const maxChipW = Math.max(96, W - chipX - 8)

    const stages: HudAnchors['stages'] = []
    for (let i = 0; i < visibleCount; i += 1) {
      const slotFromBottom = visibleCount - 1 - i
      let topY = engineY - (slotFromBottom + 1) * (stageH + interstageH) + interstageH
      if (entry.sim.craneDrop > 0 && entry.visibleWorkers[i].id === entry.sim.hoistWorkerId) {
        topY -= entry.sim.craneDrop * 44
      }
      stages.push({
        worker: entry.visibleWorkers[i],
        idx: i,
        x: chipX,
        y: clamp(topY + stageH * 0.5, 44, padBaseY - 12),
        maxW: maxChipW
      })
    }

    const lastStageY = stages.length > 0 ? stages[stages.length - 1].y : engineY
    const overflow =
      entry.overflowCount > 0
        ? {
            x: chipX,
            y: clamp(Math.max(engineY + 18, lastStageY + 34), 56, padBaseY + 20)
          }
        : null

    const towerProj = projectLaunchTowerGeometry(
      towerX,
      towerW,
      towerTopY,
      padBaseY + 14,
      entry.sim.yaw,
      rocketCX
    )
    const towerRight = towerProj.umbilicalHingeX
    const hingeX = towerRight
    const targetX = rocketCX - rocketR - 2
    const armLen = Math.max(24, targetX - hingeX)
    const swingAngle = -entry.sim.armOpenAmt * 0.72
    const arms: HudAnchors['arms'] = []
    entry.arms.forEach((arm, idx) => {
      const armY = clamp(Math.max(towerTopY + 38, noseBaseY + 18 + idx * 46), 54, padBaseY - 22)
      const minLeft = towerRight + (isNarrow ? 8 : 10)
      const rightBound = rocketCX - rocketR - (arm.kind === 'holo' ? 12 : 8)
      const availW = Math.max(66, rightBound - minLeft)
      const podMaxW = Math.min(isNarrow ? 92 : 112, availW)
      const podLeft = minLeft + Math.max(0, Math.round((availW - podMaxW) * 0.45))
      const podY = clamp(armY + Math.sin(swingAngle) * (armLen * 0.44), 42, padBaseY - 16)
      arms.push({ arm, x: podLeft, y: podY, maxW: podMaxW })
    })

    return {
      lead: { x: rocketCX, y: leadY },
      stages,
      overflow,
      arms
    }
  }

  private paintPadFrame(entry: PadDomEntry, now: number): void {
    const { w: W, h: H } = this.measureCanvasLogicalSize(entry)
    const dpr =
      typeof window !== 'undefined' && typeof window.devicePixelRatio === 'number'
        ? Math.min(2, Math.max(1, window.devicePixelRatio))
        : 1
    const targetW = Math.max(1, Math.round(W * dpr))
    const targetH = Math.max(1, Math.round(H * dpr))

    if (entry.canvasEl.width !== targetW) entry.canvasEl.width = targetW
    if (entry.canvasEl.height !== targetH) entry.canvasEl.height = targetH

    const anchors = this.computeGeometryAnchors(entry, W, H)
    const ctx = entry.ctx
    if (!ctx) {
      this.syncPadHud(entry, anchors)
      return
    }

    const pal = detectRenderThemePalette()
    const sim = entry.sim
    const {
      padBaseY,
      rocketCX,
      towerX,
      towerW,
      rocketR,
      visibleCount,
      stageH,
      interstageH,
      noseH,
      engineY,
      noseBaseY,
      towerTopY
    } = this.computePadLayout(entry, W, H)
    const phaseTimeSec = sim.phase === 'liftoff' ? (now - sim.liftoffStartMs) / 1000 : 0

    ctx.save()
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0)

    // 1) Sky atmosphere gradient
    const skyG = ctx.createLinearGradient(0, 0, 0, H)
    skyG.addColorStop(0, pal.skyTop)
    skyG.addColorStop(0.62, pal.skyMid)
    skyG.addColorStop(1, pal.skyBot)
    ctx.fillStyle = skyG
    ctx.fillRect(0, 0, W, H)

    // Starfield (night) or Aerospace CAD grid (terminal)
    if (pal.mode === 'dark') {
      for (const s of sim.stars) {
        ctx.fillStyle = `rgba(220, 236, 255, ${s.a.toFixed(2)})`
        ctx.beginPath()
        ctx.arc(s.x * W - sim.yaw * 16, s.y * H, s.r, 0, Math.PI * 2)
        ctx.fill()
      }
    } else if (pal.mode === 'terminal') {
      ctx.strokeStyle = 'rgba(52, 211, 153, 0.12)'
      ctx.lineWidth = 1
      for (let gx = 0; gx < W; gx += 24) {
        ctx.beginPath()
        ctx.moveTo(gx, 0)
        ctx.lineTo(gx, H)
        ctx.stroke()
      }
      for (let gy = 0; gy < H; gy += 24) {
        ctx.beginPath()
        ctx.moveTo(0, gy)
        ctx.lineTo(W, gy)
        ctx.stroke()
      }
    }

    // Ignition sky glow during liftoff
    if (sim.ignitionAmt > 0.02) {
      const glowR = ctx.createRadialGradient(rocketCX, padBaseY, 8, rocketCX, padBaseY - 12, W * 0.78)
      glowR.addColorStop(0, `rgba(255, 196, 86, ${(sim.ignitionAmt * 0.48).toFixed(3)})`)
      glowR.addColorStop(0.5, `rgba(234, 88, 12, ${(sim.ignitionAmt * 0.22).toFixed(3)})`)
      glowR.addColorStop(1, 'rgba(234, 88, 12, 0)')
      ctx.fillStyle = glowR
      ctx.fillRect(0, 0, W, H)
    }

    // 2) Perspective concrete launch apron & flame trench
    const deckG = ctx.createLinearGradient(0, padBaseY - 8, 0, H)
    deckG.addColorStop(0, pal.groundTop)
    deckG.addColorStop(1, pal.groundBot)
    ctx.fillStyle = deckG
    ctx.fillRect(0, padBaseY + 4, W, H - padBaseY)

    ctx.fillStyle = pal.trenchFill
    ctx.beginPath()
    ctx.moveTo(rocketCX - 42, padBaseY + 10)
    ctx.lineTo(rocketCX + 42, padBaseY + 10)
    ctx.lineTo(rocketCX + 56, padBaseY + 28)
    ctx.lineTo(rocketCX - 56, padBaseY + 28)
    ctx.closePath()
    ctx.fill()
    ctx.strokeStyle =
      entry.padAlert === 'hold'
        ? pal.holdColor
        : entry.padAlert === 'fault'
          ? pal.faultColor
          : sim.ignitionAmt > 0.1
            ? '#fbbf24'
            : pal.leaderLine
    ctx.lineWidth = pal.mode === 'cvd' ? 1.8 : 1.3
    ctx.stroke()

    // Volumetric searchlight cones (omitted in CVD for zero-haze clarity)
    if (pal.mode !== 'cvd') {
      const coneCol =
        entry.padAlert === 'hold'
          ? 'rgba(245, 158, 11, 0.14)'
          : entry.padAlert === 'fault'
            ? 'rgba(244, 63, 94, 0.14)'
            : pal.floodColor
      ctx.fillStyle = coneCol
      ctx.beginPath()
      ctx.moveTo(rocketCX - 82, padBaseY + 16)
      ctx.lineTo(rocketCX - 30, 44)
      ctx.lineTo(rocketCX + 28, 44)
      ctx.lineTo(rocketCX - 66, padBaseY + 16)
      ctx.closePath()
      ctx.fill()

      ctx.beginPath()
      ctx.moveTo(rocketCX + 86, padBaseY + 16)
      ctx.lineTo(rocketCX - 20, 56)
      ctx.lineTo(rocketCX + 36, 56)
      ctx.lineTo(rocketCX + 70, padBaseY + 16)
      ctx.closePath()
      ctx.fill()
    }

    // 3) 3D Steel Lattice Launch Tower + Hammerhead Crane
    const towerProj = projectLaunchTowerGeometry(
      towerX,
      towerW,
      towerTopY,
      padBaseY + 14,
      sim.yaw,
      rocketCX
    )
    draw3DLaunchTower(
      ctx,
      towerProj,
      rocketCX,
      pal,
      sim.ignitionAmt,
      entry.padAlert,
      sim.craneDrop
    )

    // 4) 3D Rocket (unless converged to orbit)
    if (sim.phase !== 'orbit') {
      draw3DEngineSection(ctx, rocketCX, engineY, rocketR, sim.yaw, pal, sim.ignitionAmt, phaseTimeSec)

      // Stack visible worker stages bottom-up
      for (let i = visibleCount - 1; i >= 0; i -= 1) {
        const w = entry.visibleWorkers[i]
        const slotFromBottom = visibleCount - 1 - i
        let topY = engineY - (slotFromBottom + 1) * (stageH + interstageH) + interstageH
        if (sim.craneDrop > 0 && w.id === sim.hoistWorkerId) {
          topY -= sim.craneDrop * 44
        }

        // Carbon-fiber interstage ring
        draw3DCylinderStage(ctx, rocketCX, topY + stageH, interstageH, rocketR * 0.99, sim.yaw, pal, {
          isCarbon: true,
          ignitionGlow: sim.ignitionAmt
        })

        // Worker propulsion stage cylinder (retract REMOVE BEFORE FLIGHT ribbon once dispatched!)
        const holdRetracted = Boolean(
          this.callbacks.nyReplyStore &&
            this.callbacks.nyReplyStore.areAllBotItemsDispatched(entry.bot)
        )
        draw3DCylinderStage(ctx, rocketCX, topY, stageH, rocketR, sim.yaw, pal, {
          isLocked: w.prLink !== null,
          isHold: w.state === 'blocked' && !holdRetracted,
          isFault: w.state === 'failed',
          isWaiting: w.state === 'waiting',
          isCarbon: false,
          ignitionGlow: sim.ignitionAmt,
          stageIdx: i
        })

        // Finite optical lock ring flash during hoist completion
        if (sim.lockFlash > 0.02 && w.id === sim.hoistWorkerId) {
          ctx.strokeStyle = `rgba(56, 189, 248, ${sim.lockFlash.toFixed(2)})`
          ctx.lineWidth = 2.8
          ctx.beginPath()
          ctx.ellipse(rocketCX, topY, rocketR + 6, rocketR * 0.28, 0, 0, Math.PI * 2)
          ctx.stroke()
        }

        // Callout leader line from 3D hull to telemetry chip
        if (sim.phase === 'assembled') {
          const chipAnchor = anchors.stages[i]
          if (chipAnchor) {
            ctx.strokeStyle =
              w.state === 'blocked'
                ? pal.holdColor
                : w.state === 'failed'
                  ? pal.faultColor
                  : w.prLink !== null
                    ? pal.lockedRing
                    : pal.leaderLine
            ctx.lineWidth = 1.15
            ctx.beginPath()
            ctx.moveTo(rocketCX + rocketR + 2, chipAnchor.y)
            ctx.lineTo(chipAnchor.x - 2, chipAnchor.y)
            ctx.stroke()
            ctx.beginPath()
            ctx.arc(rocketCX + rocketR + 2, chipAnchor.y, 2.2, 0, Math.PI * 2)
            ctx.fillStyle = ctx.strokeStyle
            ctx.fill()
          }
        }
      }

      // If 0 workers, render a sleek core booster barrel beneath nosecone
      if (visibleCount === 0) {
        const holdRetracted = Boolean(
          this.callbacks.nyReplyStore &&
            this.callbacks.nyReplyStore.areAllBotItemsDispatched(entry.bot)
        )
        draw3DCylinderStage(ctx, rocketCX, engineY - 46, 46, rocketR, sim.yaw, pal, {
          isHold: entry.padAlert === 'hold' && !holdRetracted,
          isFault: entry.padAlert === 'fault',
          isWaiting: entry.bot.state === 'waiting',
          ignitionGlow: sim.ignitionAmt
        })
        draw3DNosecone(ctx, rocketCX, engineY - 46, noseH, rocketR, sim.yaw, pal, sim.ignitionAmt)
      } else {
        draw3DNosecone(ctx, rocketCX, noseBaseY, noseH, rocketR, sim.yaw, pal, sim.ignitionAmt)
      }

      // Subtle static cryo venting mist off chilled tank (non-CVD, assembled)
      if (pal.mode !== 'cvd' && sim.phase === 'assembled') {
        const mistY = Math.max(70, noseBaseY + 18)
        for (let m = 0; m < 3; m += 1) {
          const mx = rocketCX - rocketR - 5 - m * 8
          const my = mistY + m * 12
          const mr = 9 + m * 4
          const vg = ctx.createRadialGradient(mx, my, 1, mx, my, mr)
          vg.addColorStop(0, `rgba(${pal.vaporColor}, 0.16)`)
          vg.addColorStop(1, `rgba(${pal.vaporColor}, 0)`)
          ctx.fillStyle = vg
          ctx.beginPath()
          ctx.arc(mx, my, mr, 0, Math.PI * 2)
          ctx.fill()
        }
      }
    }

    // 5) 3D Articulated Umbilical Swing Arms (Collaborating Helper Bots)
    const hingeX = towerProj.umbilicalHingeX
    const targetX = rocketCX - rocketR - 2
    const armLen = Math.max(24, targetX - hingeX)
    const swingAngle = -sim.armOpenAmt * 0.72

    entry.arms.forEach((arm, idx) => {
      const armY = clamp(Math.max(towerTopY + 38, noseBaseY + 18 + idx * 46), 54, padBaseY - 22)
      ctx.save()
      ctx.translate(hingeX, armY)
      ctx.rotate(swingAngle)

      if (arm.kind === 'holo') {
        if (pal.mode !== 'cvd') {
          const hg = ctx.createLinearGradient(0, 0, armLen, 0)
          hg.addColorStop(0, 'rgba(34, 211, 238, 0.34)')
          hg.addColorStop(1, 'rgba(34, 211, 238, 0.06)')
          ctx.fillStyle = hg
          ctx.beginPath()
          ctx.moveTo(0, -3)
          ctx.lineTo(armLen, -9)
          ctx.lineTo(armLen, 9)
          ctx.lineTo(0, 3)
          ctx.closePath()
          ctx.fill()
        }
        ctx.strokeStyle = pal.holoColor
        ctx.lineWidth = pal.mode === 'cvd' ? 2.2 : 1.7
        ctx.setLineDash([4, 3])
        ctx.beginPath()
        ctx.moveTo(0, 0)
        ctx.lineTo(armLen, 0)
        ctx.stroke()
        ctx.setLineDash([])
      } else {
        ctx.fillStyle = pal.towerSteel
        ctx.fillRect(-2, -4, 4, 8)
        ctx.fillStyle = pal.towerLit
        ctx.fillRect(0, -3, armLen, 3.6)
        ctx.fillStyle = pal.towerSteel
        ctx.fillRect(0, 0.6, armLen, 2.2)
        // Hanging cryogenic fuel hose catenary
        ctx.strokeStyle = pal.mode === 'light' ? '#475569' : '#94a3b8'
        ctx.lineWidth = 1.3
        ctx.beginPath()
        ctx.moveTo(4, 2.8)
        ctx.quadraticCurveTo(armLen * 0.5, 14, armLen - 3, 2.8)
        ctx.stroke()
      }
      ctx.restore()
    })

    // 6) Liftoff exhaust smoke clouds (finite liftoff only)
    for (const sm of sim.smokes) {
      const sg = ctx.createRadialGradient(sm.x, sm.y, 2, sm.x, sm.y, sm.r)
      const col = sm.warm && sim.ignitionAmt > 0.2 ? '255, 224, 175' : '226, 232, 240'
      sg.addColorStop(0, `rgba(${col}, ${clamp(sm.a, 0, 1).toFixed(3)})`)
      sg.addColorStop(1, `rgba(${col}, 0)`)
      ctx.fillStyle = sg
      ctx.beginPath()
      ctx.arc(sm.x, sm.y, sm.r, 0, Math.PI * 2)
      ctx.fill()
    }

    ctx.restore()
    this.syncPadHud(entry, anchors)
  }

  private syncPadHud(entry: PadDomEntry, anchors: HudAnchors): void {
    const { bot, sim, lastMsg: msg } = entry
    const hideStageChips = sim.phase === 'liftoff'
    const isResuming = Boolean(
      entry.padAlert === 'hold' &&
        this.callbacks.nyReplyStore &&
        this.callbacks.nyReplyStore.areAllBotItemsDispatched(bot)
    )

    const sig = [
      entry.lastLocale,
      bot.id,
      bot.name,
      bot.avatarKey ?? '',
      bot.state,
      entry.padAlert,
      isResuming ? 'R' : 'H0',
      sim.phase,
      hideStageChips ? 'H' : 'V',
      String(entry.overflowCount),
      ...entry.visibleWorkers.map(
        (w) => `${w.id}:${w.state}:${w.prLink?.label ?? ''}:${w.taskTitle ?? w.name}`
      ),
      ...entry.arms.map(
        (a) => `${a.helper.id}:${a.kind}:${a.totalPresence}:${a.targetChatId ?? ''}:${a.topicShort ?? ''}`
      )
    ].join('|')

    if (entry.hudSig !== sig) {
      entry.hudSig = sig
      const frag = document.createDocumentFragment()

      // Lead Nosecone Pin (always present in DOM so findOriginCardElement & focus restore always resolve!)
      const leadBtn = el('button', 'bf-gantry-lead-pin')
      leadBtn.type = 'button'
      leadBtn.dataset.stageBotId = bot.id
      leadBtn.dataset.gantryLeadFocus = bot.id
      leadBtn.dataset.botId = bot.id
      leadBtn.title = bot.specialty ? `${bot.name} — ${bot.specialty}` : bot.name
      leadBtn.setAttribute('aria-label', msg.botCardAriaLabel(bot.name))

      const leadAv = el('span', 'bf-gantry-lead-av')
      leadAv.dataset.avatarBot = bot.id
      this.callbacks.populateAvatarSlot(leadAv, bot)
      leadBtn.appendChild(leadAv)
      leadBtn.appendChild(el('span', 'bf-gantry-lead-name', bot.name))

      leadBtn.addEventListener('click', (e) => {
        e.stopPropagation()
        this.callbacks.onFocusBot(entry.bot)
      })
      frag.appendChild(leadBtn)

      if (!hideStageChips) {
        // Worker 1:1 Propulsion Stage Chips (max 4)
        for (const s of anchors.stages) {
          const w = s.worker
          const status =
            w.state === 'blocked'
              ? isResuming
                ? 'resuming'
                : 'hold'
              : w.state === 'failed'
                ? 'fault'
                : w.state === 'waiting'
                  ? 'waiting'
                  : w.state === 'done'
                    ? 'done'
                    : 'working'
          const classes = ['bf-gantry-stage-chip', `is-${status}`]
          if (w.prLink !== null) classes.push('is-locked')

          const chipBtn = el('button', classes.join(' '))
          chipBtn.type = 'button'
          chipBtn.dataset.gantryStageWorker = w.id
          chipBtn.dataset.stageStatus = status
          if (w.prLink !== null) {
            chipBtn.dataset.stageLocked = '1'
          }
          const stageLabel = w.taskTitle || w.name
          const visibleStatusToken =
            status === 'resuming'
              ? 'RESUMING'
              : status === 'hold'
                ? 'T-HOLD'
                : status === 'fault'
                  ? 'FAULT'
                  : w.prLink !== null
                    ? w.prLink.label
                    : status === 'waiting'
                      ? msg.badgeWaiting
                      : status === 'done'
                        ? msg.badgeJustFinished
                        : msg.badgeRunning
          const accessibleLabel = `S${s.idx + 1} ${stageLabel} · ${visibleStatusToken}`
          chipBtn.title = accessibleLabel
          chipBtn.setAttribute('aria-label', accessibleLabel)

          const dot = el('span', 'bf-gantry-stage-dot')
          dot.setAttribute('aria-hidden', 'true')
          chipBtn.appendChild(dot)

          chipBtn.appendChild(el('span', 'bf-gantry-stage-text', `S${s.idx + 1} ${stageLabel}`))

          if (status === 'resuming') {
            chipBtn.appendChild(el('span', 'bf-gantry-stage-tag is-resuming', 'RESUMING'))
          } else if (status === 'hold') {
            chipBtn.appendChild(el('span', 'bf-gantry-stage-tag is-hold', 'T-HOLD'))
          } else if (status === 'fault') {
            chipBtn.appendChild(el('span', 'bf-gantry-stage-tag is-fault', 'FAULT'))
          } else if (w.prLink !== null) {
            chipBtn.appendChild(
              el('span', 'bf-gantry-stage-tag is-pr', w.prLink.label)
            )
          }

          chipBtn.addEventListener('click', (e) => {
            e.stopPropagation()
            if (status === 'hold' && this.callbacks.nyReplyStore) {
              const firstItem = this.callbacks.nyReplyStore.getFirstOpenableItem(entry.bot)
              if (firstItem && firstItem.number !== null) {
                this.handlePadHoldToggle(entry)
                return
              }
            }
            this.callbacks.onOpenBotDetail(entry.bot, chipBtn, { initialTab: 'tasks' })
          })
          frag.appendChild(chipBtn)
        }

        // Overflow pill (+N) when > 4 workers
        if (entry.overflowCount > 0) {
          const overBtn = el(
            'button',
            'bf-gantry-stage-overflow bf-tabular-nums',
            `+${entry.overflowCount}`
          )
          overBtn.type = 'button'
          overBtn.dataset.gantryStageOverflow = '1'
          overBtn.dataset.overflowCount = String(entry.overflowCount)
          const tip = msg.gantryStageOverflow(entry.overflowCount)
          overBtn.title = tip
          overBtn.setAttribute('aria-label', tip)
          overBtn.addEventListener('click', (e) => {
            e.stopPropagation()
            this.callbacks.onOpenBotDetail(entry.bot, overBtn, { initialTab: 'tasks' })
          })
          frag.appendChild(overBtn)
        }

        // Cross-pad Umbilical Arm Helper Pods (1 primary + N-1 holo with ×N badge)
        for (const a of anchors.arms) {
          const { arm } = a
          const isHolo = arm.kind === 'holo'
          const podBtn = el(
            'button',
            `bf-gantry-arm-pod${isHolo ? ' is-holo' : ' is-primary'}`
          )
          podBtn.type = 'button'
          podBtn.dataset.gantryArmBot = arm.helper.id
          podBtn.dataset.armKind = arm.kind
          podBtn.dataset.botId = arm.helper.id

          const topicSuffix = arm.topicShort ? ` · ${arm.topicShort}` : ''
          const holoTip = isHolo ? ` (${msg.gantryHoloBadgeTooltip(arm.totalPresence)})` : ''
          podBtn.title = `${arm.helper.name}${topicSuffix}${holoTip}`
          podBtn.setAttribute('aria-label', podBtn.title)

          const av = el('span', 'bf-gantry-arm-av')
          av.dataset.avatarBot = arm.helper.id
          this.callbacks.populateAvatarSlot(av, arm.helper)
          podBtn.appendChild(av)
          podBtn.appendChild(el('span', 'bf-gantry-arm-name', arm.helper.name))

          if (isHolo && arm.totalPresence >= 2) {
            const mult = el(
              'span',
              'bf-gantry-holo-badge bf-tabular-nums',
              `×${arm.totalPresence}`
            )
            mult.dataset.gantryHoloBadge = '1'
            mult.title = msg.gantryHoloBadgeTooltip(arm.totalPresence)
            podBtn.appendChild(mult)
          }

          const helperId = arm.helper.id
          const targetChatId = arm.targetChatId
          const topicShort = arm.topicShort
          podBtn.addEventListener('click', (e) => {
            e.stopPropagation()
            this.callbacks.onFocusPeerCollab(helperId, targetChatId, topicShort)
          })
          podBtn.addEventListener('pointerenter', () => this.setHoveredHelper(helperId))
          podBtn.addEventListener('pointerleave', () => this.setHoveredHelper(null))
          podBtn.addEventListener('focus', () => this.setHoveredHelper(helperId))
          podBtn.addEventListener('blur', () => this.setHoveredHelper(null))
          frag.appendChild(podBtn)
        }
      }

      entry.hudEl.replaceChildren(frag)
    }

    // Position HUD buttons cleanly over projected 3D anchor coordinates
    const leadBtn = entry.hudEl.querySelector<HTMLElement>('[data-gantry-lead-focus]')
    if (leadBtn) {
      leadBtn.style.left = `${anchors.lead.x.toFixed(1)}px`
      leadBtn.style.top = `${anchors.lead.y.toFixed(1)}px`
    }

    for (const s of anchors.stages) {
      const chip = entry.hudEl.querySelector<HTMLElement>(
        `[data-gantry-stage-worker="${escapeAttr(s.worker.id)}"]`
      )
      if (chip) {
        chip.style.left = `${s.x.toFixed(1)}px`
        chip.style.top = `${s.y.toFixed(1)}px`
        chip.style.maxWidth = `${s.maxW.toFixed(0)}px`
      }
    }

    if (anchors.overflow) {
      const overBtn = entry.hudEl.querySelector<HTMLElement>('[data-gantry-stage-overflow]')
      if (overBtn) {
        overBtn.style.left = `${anchors.overflow.x.toFixed(1)}px`
        overBtn.style.top = `${anchors.overflow.y.toFixed(1)}px`
      }
    }

    for (const a of anchors.arms) {
      const pod = entry.hudEl.querySelector<HTMLElement>(
        `[data-gantry-arm-bot="${escapeAttr(a.arm.helper.id)}"]`
      )
      if (pod) {
        pod.style.left = `${a.x.toFixed(1)}px`
        pod.style.top = `${a.y.toFixed(1)}px`
        pod.style.maxWidth = `${a.maxW.toFixed(0)}px`
      }
    }
  }

  private setHoveredHelper(helperId: string | null): void {
    this.hoveredHelperId = helperId
    if (!this.stageEl) return
    const armNodes = this.stageEl.querySelectorAll<HTMLElement>(
      '[data-gantry-arm-bot], [data-gantry-hangar-bot]'
    )
    for (const node of Array.from(armNodes)) {
      const id =
        node.getAttribute('data-gantry-arm-bot') ?? node.getAttribute('data-gantry-hangar-bot')
      node.classList.toggle('is-resonating', Boolean(helperId && id === helperId))
    }
    this.drawResonanceBeams()
  }

  private clearResonanceBeams(): void {
    this.resonanceSvg?.replaceChildren()
  }

  private drawResonanceBeams(): void {
    if (!this.resonanceSvg || !this.stageEl) return
    this.resonanceSvg.replaceChildren()
    const helperId = this.hoveredHelperId
    if (!helperId) return

    const stageRect = this.stageEl.getBoundingClientRect()
    if (stageRect.width <= 0 && stageRect.height <= 0) return

    const escaped = escapeAttr(helperId)
    const nodes = Array.from(
      this.stageEl.querySelectorAll<HTMLElement>(
        `[data-gantry-arm-bot="${escaped}"], [data-gantry-hangar-bot="${escaped}"]`
      )
    )
    if (nodes.length < 2) return

    const pts = nodes.map((node) => {
      const r = node.getBoundingClientRect()
      return {
        x: r.left - stageRect.left + r.width / 2,
        y: r.top - stageRect.top + r.height / 2
      }
    })

    for (let i = 1; i < pts.length; i += 1) {
      const p0 = pts[0]
      const p1 = pts[i]
      const mx = (p0.x + p1.x) / 2
      const my = Math.min(p0.y, p1.y) - 24
      const path = svgEl('path')
      path.setAttribute(
        'd',
        `M ${p0.x.toFixed(1)} ${p0.y.toFixed(1)} Q ${mx.toFixed(1)} ${my.toFixed(1)} ${p1.x.toFixed(1)} ${p1.y.toFixed(1)}`
      )
      path.setAttribute('class', 'bf-gantry-resonance-arc')
      this.resonanceSvg.appendChild(path)
    }
  }

  private hasAnyActiveAnimation(): boolean {
    for (const entry of this.padsById.values()) {
      const sim = entry.sim
      if (sim.phase === 'liftoff' || sim.hoistStartMs !== null || sim.inertiaActive) {
        return true
      }
    }
    return false
  }

  private ensureRafScheduled(): void {
    if (this.rafId !== null) return
    if (this.disposed || this.hidden || this.isDocumentHidden()) return
    if (typeof requestAnimationFrame !== 'function') return
    this.lastRafMs = this.nowMs()
    this.rafId = requestAnimationFrame(this.boundStepAnimation)
  }

  private cancelRafOnly(): void {
    if (this.rafId !== null) {
      if (typeof cancelAnimationFrame === 'function') {
        cancelAnimationFrame(this.rafId)
      }
      this.rafId = null
    }
  }

  private zeroCanvas(entry: PadDomEntry): void {
    entry.isLiveCanvas = false
    entry.cardEl.dataset.canvasLive = '0'
    entry.canvasEl.width = 0
    entry.canvasEl.height = 0
  }

  private pauseAndReleaseCanvases(): void {
    this.cancelRafOnly()
    for (const entry of this.padsById.values()) {
      entry.sim.dragging = false
      entry.sim.inertiaActive = false
      entry.sim.yawVel = 0
      if (entry.sim.hoistStartMs !== null) {
        entry.sim.hoistStartMs = null
        entry.sim.craneDrop = 0
        entry.sim.lockFlash = 0
      }
      this.zeroCanvas(entry)
    }
  }

  private stepAnimation(ts: number): void {
    this.rafId = null
    if (this.disposed || this.hidden || this.isDocumentHidden()) {
      this.pauseAndReleaseCanvases()
      return
    }

    const now = Math.max(ts, this.nowMs())
    const dt = clamp((now - this.lastRafMs) / 1000, 0.004, 0.064)
    this.lastRafMs = now

    let anyStillActive = false

    for (const entry of this.padsById.values()) {
      const sim = entry.sim
      let padDirty = false

      // 1) Finite drag inertia damping
      if (sim.inertiaActive) {
        const elapsed = now - sim.inertiaStartMs
        sim.yaw = clamp(sim.yaw + sim.yawVel * dt, -MAX_YAW_RAD, MAX_YAW_RAD)
        sim.yawVel *= Math.exp(-5.4 * dt)
        padDirty = true
        if (elapsed >= MAX_INERTIA_DURATION_MS || Math.abs(sim.yawVel) < 0.015) {
          sim.yawVel = 0
          sim.inertiaActive = false
        } else {
          anyStillActive = true
        }
      }

      // 2) Finite new-worker hoist flash (<= 1.0s)
      if (sim.hoistStartMs !== null) {
        const elapsed = Math.max(0, now - sim.hoistStartMs)
        const t = clamp(elapsed / HOIST_DURATION_MS, 0, 1)
        padDirty = true
        if (t < 0.65) {
          sim.craneDrop = 1 - easeOutCubic(t / 0.65)
          sim.lockFlash = 0
        } else {
          sim.craneDrop = 0
          sim.lockFlash = clamp(1 - (t - 0.65) / 0.35, 0, 1)
        }
        if (t >= 1) {
          sim.hoistStartMs = null
          sim.hoistWorkerId = null
          sim.craneDrop = 0
          sim.lockFlash = 0
        } else {
          anyStillActive = true
        }
      }

      // 3) Finite Owner Q3 liftoff sequence (<= 1.8s -> orbit + 0 rAF)
      if (sim.phase === 'liftoff') {
        const elapsed = Math.max(0, now - sim.liftoffStartMs)
        const t = clamp(elapsed / LIFTOFF_DURATION_MS, 0, 1)
        const { w: W, h: H } = this.measureCanvasLogicalSize(entry)
        const { padBaseY, rocketCX } = this.computePadLayout(entry, W, H)
        padDirty = true

        sim.armOpenAmt = clamp(t / 0.24, 0, 1)
        sim.ignitionAmt = t < 0.22 ? clamp(t / 0.22, 0.2, 1) : 1

        if (t >= 0.22) {
          const climbT = (t - 0.22) / 0.78
          sim.liftY = Math.pow(climbT, 2.3) * (H + 140)
        }

        // Emit bounded exhaust smoke puffs during ignition & climb
        if (sim.smokes.length < 18) {
          const dir = sim.smokes.length % 2 === 0 ? -1 : 1
          sim.smokes.push({
            x: rocketCX + dir * (4 + (sim.smokes.length % 5) * 3),
            y: padBaseY + 12,
            vx: dir * (44 + (sim.smokes.length % 4) * 20),
            vy: -16 - (sim.smokes.length % 3) * 10,
            r: 10 + (sim.smokes.length % 4) * 4,
            a: 0.56 * sim.ignitionAmt,
            warm: sim.smokes.length % 3 !== 0
          })
        }

        for (let i = sim.smokes.length - 1; i >= 0; i -= 1) {
          const sm = sim.smokes[i]
          sm.x += sm.vx * dt
          sm.y += sm.vy * dt
          sm.vx *= 0.95
          sm.r += 24 * dt
          sm.a -= 0.48 * dt
          if (sm.a <= 0.01) sim.smokes.splice(i, 1)
        }

        if (t >= 1) {
          sim.phase = 'orbit'
          sim.ignitionAmt = 0
          sim.smokes = []
          this.syncPadHeaderAndChrome(entry, entry.lastMsg)
        } else {
          anyStillActive = true
        }
      }

      if (padDirty && entry.isLiveCanvas) {
        this.paintPadFrame(entry, now)
      }
    }

    if (anyStillActive) {
      this.ensureRafScheduled()
    }
  }
}
