import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { describe, it } from 'node:test'
import type { OrcaWorkerApi } from 'orca/worker'
import { BotFleetApp } from './panel/app.ts'
import {
  MESSAGES,
  SUPPORTED_LOCALES,
  type LocaleCode,
  type UiMessages,
  getMessages
} from './panel/i18n.ts'
import * as protocolMod from './protocol.ts'
import type {
  FleetBotDetail,
  FleetBotNode,
  FleetGroup,
  FleetPatch,
  FleetPeerEdge,
  FleetSnapshot,
  FleetWorkerNode
} from './protocol.ts'
import { FleetEngine } from './worker.ts'

const SRC_DIR = path.dirname(new URL(import.meta.url).pathname)
const REPO_ROOT = path.resolve(SRC_DIR, '..')
const PROTOCOL_FILE = path.join(SRC_DIR, 'protocol.ts')
const GANTRY_STAGE_FILE = path.join(SRC_DIR, 'panel', 'gantry-stage.ts')
const GANTRY_STAGE_CSS_FILE = path.join(SRC_DIR, 'panel', 'gantry-stage.css')
const PANEL_INDEX_HTML_FILE = path.join(SRC_DIR, 'panel', 'index.html')
const PANEL_STYLES_CSS_FILE = path.join(SRC_DIR, 'panel', 'styles.css')
const MANIFEST_FILE = path.join(REPO_ROOT, 'orca-plugin.json')

const BASE_NOW = 1_766_800_000_000

const BASELINE_CAPABILITIES = [
  'workspace:read',
  'workspace:write',
  'agent:read',
  'storage:own'
] as const

const REQUIRED_PR_B_I18N_STRING_KEYS = [
  'viewModeToggleToGantry',
  'viewModeGantry',
  'gantryStageAriaLabel',
  'gantryHangarTitle',
  'gantryOrbitBadge'
] as const

const REQUIRED_PR_B_I18N_FN_KEYS = [
  'gantryStageOverflow',
  'gantryHoloBadgeTooltip'
] as const

// ============================================================================
// Locked Item 1006 PR-B Contract Types & Dynamic Loader
// ============================================================================

type ExtendedFleetViewMode = 'deck' | 'office' | 'gantry' | 'kanban'

interface SnapshotWithExtendedViewMode extends Omit<FleetSnapshot, 'viewMode'> {
  viewMode: ExtendedFleetViewMode
}

interface PatchWithExtendedViewMode extends Omit<FleetPatch, 'viewMode'> {
  viewMode?: ExtendedFleetViewMode
}

interface SetViewModeResponse {
  ok: boolean
  viewMode: ExtendedFleetViewMode
  error?: string
}

interface GantryStageCallbacks {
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
  prefersReducedMotion: () => boolean
}

interface GantryStageUpdateInput {
  groups: readonly FleetGroup[]
  bots: readonly FleetBotNode[]
  width: number
  locale: LocaleCode
  msg: UiMessages
  organizeMode?: boolean
}

interface GantryStageControllerInstance {
  update(input: GantryStageUpdateInput): void
  setHidden(hidden: boolean): void
  dispose(): void
}

type GantryStageControllerCtor = new (
  host: HTMLElement,
  callbacks: GantryStageCallbacks
) => GantryStageControllerInstance

interface GantryStageModuleExports {
  GANTRY_MAX_LIVE_CANVASES: number
  GANTRY_MAX_VISIBLE_WORKER_STAGES: number
  GantryStageController: GantryStageControllerCtor
}

function requireExport<T>(mod: Record<string, unknown>, name: string, filePath: string): T {
  assert.ok(
    Object.prototype.hasOwnProperty.call(mod, name) && mod[name] !== undefined,
    `Missing required export "${name}" in ${filePath}`
  )
  return mod[name] as T
}

async function loadGantryStageModule(): Promise<GantryStageModuleExports> {
  assert.ok(
    fs.existsSync(GANTRY_STAGE_FILE),
    'Missing required module src/panel/gantry-stage.ts'
  )
  const moduleUrl = new URL('./panel/gantry-stage.ts', import.meta.url).href
  const mod = (await import(moduleUrl)) as Record<string, unknown>
  return {
    GANTRY_MAX_LIVE_CANVASES: requireExport<number>(
      mod,
      'GANTRY_MAX_LIVE_CANVASES',
      'src/panel/gantry-stage.ts'
    ),
    GANTRY_MAX_VISIBLE_WORKER_STAGES: requireExport<number>(
      mod,
      'GANTRY_MAX_VISIBLE_WORKER_STAGES',
      'src/panel/gantry-stage.ts'
    ),
    GantryStageController: requireExport<GantryStageControllerCtor>(
      mod,
      'GantryStageController',
      'src/panel/gantry-stage.ts'
    )
  }
}

function stripJsComments(source: string): string {
  return source
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/(^|[^:\\])\/\/.*$/gm, '$1')
}

function kebabFromCamel(prop: string): string {
  return `data-${prop.replace(/[A-Z]/g, (ch) => `-${ch.toLowerCase()}`)}`
}

function camelFromDataAttr(attr: string): string {
  return attr.slice(5).replace(/-([a-z])/g, (_, ch: string) => ch.toUpperCase())
}

// ============================================================================
// Test Factories (Non-Default, Distinct Values)
// ============================================================================

function makeGroup(overrides: Partial<FleetGroup> & { id: string; name: string }): FleetGroup {
  return {
    order: 0,
    isCustom: true,
    ...overrides
  }
}

function makeWorker(overrides: Partial<FleetWorkerNode> = {}): FleetWorkerNode {
  return {
    id: overrides.id ?? 'wk-booster-1',
    workspaceListId: overrides.workspaceListId ?? 'ws-wk-booster-1',
    worktreeId: overrides.worktreeId ?? 'wt-wk-booster-1',
    path: overrides.path ?? '/work/repo/feat-gantry',
    name: overrides.name ?? 'worker-booster',
    repo: overrides.repo ?? 'orca-bot-fleet',
    branch: overrides.branch ?? 'feat/gantry-3d-view',
    agent: overrides.agent ?? 'codex',
    state: overrides.state ?? 'working',
    taskTitle: overrides.taskTitle ?? 'Calibrate booster thrust vector',
    terminalId: overrides.terminalId ?? null,
    dispatchId: overrides.dispatchId ?? 'ctx_gantry_201',
    taskId: overrides.taskId ?? 'task_gantry_201',
    originChatId: overrides.originChatId ?? null,
    prLink: overrides.prLink ?? null,
    lastActivityAt: overrides.lastActivityAt ?? BASE_NOW - 12_000
  }
}

function makeBot(overrides: Partial<FleetBotNode> & { id: string; name: string }): FleetBotNode {
  return {
    dirName: overrides.dirName ?? overrides.id,
    agent: overrides.agent ?? 'claude',
    workspaceListId: overrides.workspaceListId ?? `folder:${overrides.id}`,
    path: overrides.path ?? `/tmp/bots/${overrides.id}`,
    avatarKey: overrides.avatarKey ?? null,
    avatarColor: overrides.avatarColor ?? '#2563eb',
    groupId: overrides.groupId ?? 'grp-launch',
    groupLocked: overrides.groupLocked ?? false,
    state: overrides.state ?? 'idle',
    unread: overrides.unread ?? false,
    needsYouCount: overrides.needsYouCount ?? 0,
    needsYouItems: overrides.needsYouItems ?? [],
    waitingCount: overrides.waitingCount ?? 0,
    plannedCount: overrides.plannedCount ?? 0,
    inProgressCount: overrides.inProgressCount ?? 0,
    waitingLabel: overrides.waitingLabel ?? null,
    peerEdges: overrides.peerEdges ?? [],
    runningWorkerCount: overrides.runningWorkerCount ?? 0,
    workers: overrides.workers ?? [],
    lastActivityAt: overrides.lastActivityAt ?? BASE_NOW - 30_000,
    justFinishedAt: overrides.justFinishedAt ?? null,
    specialty: overrides.specialty ?? 'Launch guidance specialist',
    ...overrides
  }
}

function makePeerCollabPair(params: {
  lead: { id: string; name: string }
  helper: { id: string; name: string }
  targetChatId: string
  topicShort: string
  updatedAt: number
  kind?: 'pending' | 'recent'
}): { leadOutbound: FleetPeerEdge; helperInbound: FleetPeerEdge } {
  const kind = params.kind ?? 'pending'
  return {
    leadOutbound: {
      peerBotId: params.helper.id,
      peerBotName: params.helper.name,
      direction: 'outbound',
      kind,
      targetChatId: params.targetChatId,
      topicShort: params.topicShort,
      updatedAt: params.updatedAt
    },
    helperInbound: {
      peerBotId: params.lead.id,
      peerBotName: params.lead.name,
      direction: 'inbound',
      kind,
      targetChatId: params.targetChatId,
      topicShort: params.topicShort,
      updatedAt: params.updatedAt
    }
  }
}

function makeSnapshot(params: {
  groups: FleetGroup[]
  bots: FleetBotNode[]
  viewMode: ExtendedFleetViewMode
  seq?: number
}): SnapshotWithExtendedViewMode {
  return {
    seq: params.seq ?? 1,
    generatedAt: BASE_NOW,
    groups: params.groups,
    bots: params.bots,
    recentCompletions: [],
    summary: protocolMod.computeSummary(params.bots),
    autoBannerVisible: false,
    expandedGroupId: null,
    ownerAvatarDataUrl: null,
    theme: 'follow',
    viewMode: params.viewMode,
    degraded: {
      cliUnavailable: false,
      walWatcherActive: true
    }
  }
}

function makeDetail(bot: FleetBotNode): FleetBotDetail {
  return {
    ok: true,
    botId: bot.id,
    name: bot.name,
    roleSummary: bot.specialty,
    state: bot.state,
    waitingLabel: bot.waitingLabel,
    inProgressItems: [],
    waitingItems: [],
    needsYouItems: bot.needsYouItems,
    plannedItems: [],
    peerEdges: bot.peerEdges,
    recentCompletions: [],
    generatedAt: BASE_NOW
  }
}

// ============================================================================
// Lightweight Worker & DOM/Canvas Harnesses (Zero External Side Effects)
// ============================================================================

async function withFleetEngine(
  options: {
    botNames: string[]
    initialStorage?: Record<string, unknown>
    sharedStorage?: Map<string, unknown>
    storageGetErrorKeys?: ReadonlySet<string>
  },
  run: (ctx: {
    engine: FleetEngine
    storage: Map<string, unknown>
    postedPatches: PatchWithExtendedViewMode[]
    hasRpc: (name: string) => boolean
    request: <T = unknown>(name: string, input?: unknown, panelId?: string) => Promise<T>
  }) => Promise<void>
): Promise<void> {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'orca-fleet-gantry-')))
  const workspaces = options.botNames.map((name, idx) => {
    const slug = name.toLowerCase().replace(/[^a-z0-9]+/g, '-')
    const dir = path.join(root, slug)
    fs.mkdirSync(dir, { recursive: true })
    fs.writeFileSync(path.join(dir, 'bot.json'), JSON.stringify({ name, agent: 'codex' }))
    return {
      id: `folder:${slug}`,
      kind: 'folder',
      name,
      path: dir,
      branch: null,
      hostId: 'local',
      status: {
        state: 'inactive',
        unread: false,
        terminalCount: 0,
        lastActivityAt: BASE_NOW - (idx + 1) * 5_000
      }
    }
  })

  const storage =
    options.sharedStorage ?? new Map<string, unknown>(Object.entries(options.initialStorage ?? {}))
  const rpcs = new Map<string, (input: unknown, ctx: unknown) => unknown>()
  const postedPatches: PatchWithExtendedViewMode[] = []
  const noop = { dispose() {} }

  const orca = {
    api: { major: 1, minor: 10 },
    grantedCapabilities: [...BASELINE_CAPABILITIES],
    log() {},
    commands: { register: () => noop },
    hooks: { on: () => noop },
    events: { on: () => noop },
    panels: {
      handle: (name: string, fn: (input: unknown, ctx: unknown) => unknown) => {
        rpcs.set(name, fn)
        return noop
      },
      post: (eventName: string, payload: unknown) => {
        if (eventName === 'fleet.patch') {
          postedPatches.push(payload as PatchWithExtendedViewMode)
        }
      }
    },
    storage: {
      get: async (key: string) => {
        if (options.storageGetErrorKeys?.has(key)) {
          throw new Error(`Simulated storage read failure for ${key}`)
        }
        return (storage.get(key) ?? null) as never
      },
      set: async (key: string, value: unknown) => {
        storage.set(key, value)
      },
      delete: async (key: string) => {
        storage.delete(key)
      },
      keys: async () => [...storage.keys()],
      onDidChange: () => noop
    },
    settings: { get: async () => ({}), set: async () => {}, onDidChange: () => noop },
    secrets: { get: async () => null, set: async () => {}, delete: async () => {} },
    host: {
      has: (method: string) =>
        ['workspace.list', 'workspace.open', 'agents.list', 'terminal.focus'].includes(method),
      call: async (method: string) =>
        method === 'workspace.list'
          ? { workspaces, truncated: false, statusTruncated: false }
          : method === 'agents.list'
            ? { agents: [] }
            : method === 'workspace.open'
              ? { opened: true }
              : {}
    }
  } as unknown as OrcaWorkerApi

  const engine = new FleetEngine(orca, {
    botsRoot: root,
    enableWatchers: false,
    now: () => BASE_NOW,
    patchDebounceMs: 5,
    reconcileIntervalMs: 60_000,
    cliExecFn: async (args) => {
      if (args[0] === 'worktree') return { ok: true, result: { worktrees: [] } }
      if (args[0] === 'orchestration') return { ok: true, result: { workers: [], messages: [] } }
      return { ok: true, result: { items: [] } }
    }
  })

  try {
    await engine.start()
    await run({
      engine,
      storage,
      postedPatches,
      hasRpc: (name) => rpcs.has(name),
      request: async <T = unknown>(
        name: string,
        input?: unknown,
        panelId = 'panel-gantry-1'
      ): Promise<T> => {
        const fn = rpcs.get(name)
        assert.ok(fn, `Missing RPC handler ${name}`)
        return (await fn(input, {
          panel: { id: panelId, surface: 'panel', contributionId: 'fleet' },
          signal: new AbortController().signal
        })) as T
      }
    })
  } finally {
    engine.dispose()
    fs.rmSync(root, { recursive: true, force: true })
  }
}

class FakeClassList {
  private set = new Set<string>()
  add(...tokens: string[]): void {
    for (const t of tokens) if (t) this.set.add(t)
  }
  remove(...tokens: string[]): void {
    for (const t of tokens) this.set.delete(t)
  }
  toggle(token: string, force?: boolean): boolean {
    const next = force ?? !this.set.has(token)
    if (next) this.set.add(token)
    else this.set.delete(token)
    return next
  }
  contains(token: string): boolean {
    return this.set.has(token)
  }
  toArray(): string[] {
    return [...this.set]
  }
  setFromString(raw: string): void {
    this.set = new Set(raw.split(/\s+/).filter(Boolean))
  }
}

function createMockCanvas2DContext(canvas: FakeCanvasElement): Record<string, unknown> {
  let lineDash: number[] = []
  const makeGradient = () => ({ addColorStop() {} })
  return {
    canvas,
    fillStyle: '#000000',
    strokeStyle: '#000000',
    lineWidth: 1,
    lineCap: 'butt',
    lineJoin: 'miter',
    miterLimit: 10,
    globalAlpha: 1,
    globalCompositeOperation: 'source-over',
    font: '12px sans-serif',
    textAlign: 'start',
    textBaseline: 'alphabetic',
    shadowColor: 'rgba(0,0,0,0)',
    shadowBlur: 0,
    shadowOffsetX: 0,
    shadowOffsetY: 0,
    lineDashOffset: 0,
    save() {},
    restore() {},
    scale() {},
    rotate() {},
    translate() {},
    transform() {},
    setTransform() {},
    resetTransform() {},
    clearRect() {},
    fillRect() {},
    strokeRect() {},
    beginPath() {},
    closePath() {},
    moveTo() {},
    lineTo() {},
    bezierCurveTo() {},
    quadraticCurveTo() {},
    arc() {},
    arcTo() {},
    ellipse() {},
    rect() {},
    roundRect() {},
    fill() {},
    stroke() {},
    clip() {},
    fillText() {},
    strokeText() {},
    measureText(text: string) {
      return { width: String(text).length * 7 }
    },
    setLineDash(segments: number[]) {
      lineDash = [...segments]
    },
    getLineDash() {
      return [...lineDash]
    },
    createLinearGradient: makeGradient,
    createRadialGradient: makeGradient,
    createConicGradient: makeGradient,
    createPattern: () => ({}),
    drawImage() {},
    getImageData: (_x: number, _y: number, w: number, h: number) => ({
      width: w,
      height: h,
      data: new Uint8ClampedArray(Math.max(0, w * h * 4))
    }),
    putImageData() {},
    createImageData: (w: number, h: number) => ({
      width: w,
      height: h,
      data: new Uint8ClampedArray(Math.max(0, w * h * 4))
    })
  }
}

class FakeElement {
  readonly tagName: string
  id = ''
  type = ''
  value = ''
  title = ''
  placeholder = ''
  disabled = false
  hidden = false
  tabIndex = 0
  scrollTop = 0
  scrollHeight = 480
  clientWidth = 220
  clientHeight = 240
  offsetWidth = 220
  offsetHeight = 240
  focused = false
  private _text = ''
  readonly classList = new FakeClassList()
  readonly style: Record<string, string> = {
    setProperty: ((k: string, v: string) => {
      ;(this.style as Record<string, string>)[k] = v
    }) as unknown as string
  }
  readonly attrs = new Map<string, string>()
  readonly dataset: Record<string, string>
  children: FakeElement[] = []
  parentElement: FakeElement | null = null
  listeners = new Map<string, Array<(ev: unknown) => void>>()
  rect = { left: 16, top: 64, width: 220, height: 240, right: 236, bottom: 304, x: 16, y: 64 }

  constructor(tag: string) {
    this.tagName = tag.toUpperCase()
    const attrs = this.attrs
    this.dataset = new Proxy<Record<string, string>>(
      {},
      {
        get(_target, prop) {
          if (typeof prop !== 'string') return undefined
          return attrs.get(kebabFromCamel(prop))
        },
        set(_target, prop, value) {
          if (typeof prop === 'string') {
            attrs.set(kebabFromCamel(prop), String(value))
          }
          return true
        },
        deleteProperty(_target, prop) {
          if (typeof prop === 'string') {
            attrs.delete(kebabFromCamel(prop))
          }
          return true
        },
        has(_target, prop) {
          return typeof prop === 'string' && attrs.has(kebabFromCamel(prop))
        },
        ownKeys() {
          const keys: string[] = []
          for (const k of attrs.keys()) {
            if (k.startsWith('data-')) keys.push(camelFromDataAttr(k))
          }
          return keys
        },
        getOwnPropertyDescriptor(_target, prop) {
          if (typeof prop === 'string' && attrs.has(kebabFromCamel(prop))) {
            return { enumerable: true, configurable: true, value: attrs.get(kebabFromCamel(prop)) }
          }
          return undefined
        }
      }
    )
  }

  get isConnected(): boolean {
    return true
  }
  get parentNode(): FakeElement | null {
    return this.parentElement
  }
  get offsetParent(): FakeElement | null {
    return this.hidden ? null : this
  }
  get className(): string {
    return this.classList.toArray().join(' ')
  }
  set className(val: string) {
    this.classList.setFromString(val)
  }
  get textContent(): string {
    if (this.children.length === 0) return this._text
    return this._text + this.children.map((c) => c.textContent).join('')
  }
  set textContent(val: string) {
    this._text = String(val ?? '')
    this.children = []
  }

  // Runtime XSS Red Line trap: any attempt to inject HTML fails loudly
  get innerHTML(): string {
    return ''
  }
  set innerHTML(_val: string) {
    throw new Error('Security Red Line: innerHTML assignment is forbidden')
  }
  get outerHTML(): string {
    return ''
  }
  set outerHTML(_val: string) {
    throw new Error('Security Red Line: outerHTML assignment is forbidden')
  }
  insertAdjacentHTML(): never {
    throw new Error('Security Red Line: insertAdjacentHTML is forbidden')
  }

  setPointerCapture(): void {}
  releasePointerCapture(): void {}
  hasPointerCapture(): boolean {
    return false
  }

  setAttribute(k: string, v: string): void {
    const str = String(v)
    this.attrs.set(k, str)
    if (k === 'id') this.id = str
    if (k === 'class') this.className = str
    if (k === 'title') this.title = str
    if (k === 'hidden') this.hidden = true
  }
  getAttribute(k: string): string | null {
    if (k === 'id' && this.id) return this.id
    if (k === 'title' && this.title && !this.attrs.has('title')) return this.title
    return this.attrs.get(k) ?? null
  }
  hasAttribute(k: string): boolean {
    return this.attrs.has(k)
  }
  removeAttribute(k: string): void {
    this.attrs.delete(k)
    if (k === 'hidden') this.hidden = false
  }
  appendChild<T extends FakeElement>(child: T): T {
    if (child.tagName === '#FRAGMENT') {
      for (const grand of child.children) {
        grand.parentElement = this
        this.children.push(grand)
      }
      child.children = []
      return child
    }
    if (child.parentElement && child.parentElement !== this) {
      child.parentElement.children = child.parentElement.children.filter((c) => c !== child)
    }
    child.parentElement = this
    this.children.push(child)
    return child
  }
  append(...nodes: Array<FakeElement | string>): void {
    for (const node of nodes) {
      if (typeof node === 'string') {
        const textNode = new FakeElement('#TEXT')
        textNode.textContent = node
        this.appendChild(textNode)
      } else {
        this.appendChild(node)
      }
    }
  }
  replaceChildren(...nodes: FakeElement[]): void {
    for (const old of this.children) old.parentElement = null
    this.children = []
    this._text = ''
    for (const n of nodes) this.appendChild(n)
  }
  remove(): void {
    if (!this.parentElement) return
    this.parentElement.children = this.parentElement.children.filter((c) => c !== this)
    this.parentElement = null
  }
  addEventListener(type: string, fn: (ev: unknown) => void): void {
    const arr = this.listeners.get(type) ?? []
    arr.push(fn)
    this.listeners.set(type, arr)
  }
  removeEventListener(type: string, fn: (ev: unknown) => void): void {
    const arr = this.listeners.get(type)
    if (!arr) return
    this.listeners.set(
      type,
      arr.filter((f) => f !== fn)
    )
  }
  dispatchEventWithBubble(
    type: string,
    extra: Record<string, unknown> = {},
    docListeners?: Map<string, Array<(ev: unknown) => void>>,
    winListeners?: Map<string, Array<(ev: unknown) => void>>
  ): void {
    let stopped = false
    const ev = {
      type,
      target: this as FakeElement,
      currentTarget: this as FakeElement,
      preventDefault() {},
      stopPropagation() {
        stopped = true
      },
      ...extra
    }
    let cur: FakeElement | null = this
    while (cur && !stopped) {
      ev.currentTarget = cur
      for (const fn of [...(cur.listeners.get(type) ?? [])]) {
        fn(ev)
      }
      cur = cur.parentElement
    }
    if (!stopped && docListeners) {
      for (const fn of [...(docListeners.get(type) ?? [])]) {
        fn(ev)
      }
    }
    if (!stopped && winListeners) {
      for (const fn of [...(winListeners.get(type) ?? [])]) {
        fn(ev)
      }
    }
  }
  dispatchClick(docListeners?: Map<string, Array<(ev: unknown) => void>>): void {
    this.dispatchEventWithBubble('click', {}, docListeners)
  }
  focus(): void {
    this.focused = true
    ;(globalThis as Record<string, unknown>).__fakeActiveElement = this
  }
  contains(node: unknown): boolean {
    if (node === this) return true
    return this.children.some((c) => c.contains(node))
  }
  getBoundingClientRect(): DOMRect {
    return { ...this.rect, toJSON: () => ({}) } as DOMRect
  }
  getClientRects(): DOMRect[] {
    return this.hidden ? [] : [this.getBoundingClientRect()]
  }
  closest(selector: string): FakeElement | null {
    let cur: FakeElement | null = this
    while (cur) {
      if (cur.matches(selector)) return cur
      cur = cur.parentElement
    }
    return null
  }
  private matchesSimple(rawSelector: string): boolean {
    let sel = rawSelector.trim()
    if (!sel) return false
    if (sel.includes(':not([disabled])')) {
      if (this.disabled) return false
      sel = sel.replace(/:not\(\[disabled\]\)/g, '')
    }
    const tagMatch = sel.match(/^[a-zA-Z][a-zA-Z0-9-]*/)
    if (tagMatch) {
      if (this.tagName !== tagMatch[0].toUpperCase()) return false
      sel = sel.slice(tagMatch[0].length)
    }
    const tokenRe = /#([a-zA-Z0-9_-]+)|\.([a-zA-Z0-9_-]+)|\[([a-zA-Z0-9_-]+)(?:="([^"]*)")?\]/g
    let consumed = ''
    let m: RegExpExecArray | null
    while ((m = tokenRe.exec(sel)) !== null) {
      consumed += m[0]
      if (m[1] !== undefined && this.id !== m[1]) return false
      if (m[2] !== undefined && !this.classList.contains(m[2])) return false
      if (m[3] !== undefined) {
        const attrName = m[3]
        const attrVal = this.getAttribute(attrName)
        if (m[4] === undefined) {
          if (attrVal === null) return false
        } else if (attrVal !== m[4]) {
          return false
        }
      }
    }
    return consumed.length === sel.length
  }
  matches(selector: string): boolean {
    const groups = selector.split(',').map((s) => s.trim()).filter(Boolean)
    return groups.some((group) => {
      const tokens = group.replace(/\s*>\s*/g, ' > ').split(/\s+/).filter(Boolean)
      const last = tokens[tokens.length - 1]
      if (!this.matchesSimple(last)) return false
      let cur: FakeElement | null = this
      let idx = tokens.length - 2
      while (idx >= 0) {
        if (tokens[idx] === '>') {
          const parentSel = tokens[idx - 1]
          cur = cur?.parentElement ?? null
          if (!cur || !cur.matchesSimple(parentSel)) return false
          idx -= 2
        } else {
          const ancSel = tokens[idx]
          let anc: FakeElement | null = cur?.parentElement ?? null
          while (anc && !anc.matchesSimple(ancSel)) anc = anc.parentElement
          if (!anc) return false
          cur = anc
          idx -= 1
        }
      }
      return true
    })
  }
  walk(pred: (el: FakeElement) => boolean): FakeElement[] {
    const out: FakeElement[] = []
    const visit = (node: FakeElement) => {
      if (pred(node)) out.push(node)
      for (const ch of node.children) visit(ch)
    }
    visit(this)
    return out
  }
  querySelector(selector: string): FakeElement | null {
    return this.querySelectorAll(selector)[0] ?? null
  }
  querySelectorAll(selector: string): FakeElement[] {
    const out: FakeElement[] = []
    const visit = (node: FakeElement) => {
      for (const ch of node.children) {
        if (ch.matches(selector)) out.push(ch)
        visit(ch)
      }
    }
    visit(this)
    return out
  }
}

class FakeCanvasElement extends FakeElement {
  width = 300
  height = 150
  private readonly ctx2d: Record<string, unknown>

  constructor() {
    super('canvas')
    this.ctx2d = createMockCanvas2DContext(this)
  }

  override setAttribute(k: string, v: string): void {
    super.setAttribute(k, v)
    if (k === 'width') {
      const parsed = Number(v)
      if (Number.isFinite(parsed) && parsed >= 0) this.width = parsed
    } else if (k === 'height') {
      const parsed = Number(v)
      if (Number.isFinite(parsed) && parsed >= 0) this.height = parsed
    }
  }

  getContext(kind: string): Record<string, unknown> | null {
    if (kind === '2d') return this.ctx2d
    return null
  }
}

function createFakeElement(tag: string): FakeElement {
  return tag.toLowerCase() === 'canvas' ? new FakeCanvasElement() : new FakeElement(tag)
}

function mockGetComputedStyle(): Record<string, unknown> {
  return {
    getPropertyValue: () => ''
  }
}

interface MountedAppHarness {
  root: FakeElement
  app: BotFleetApp
  docListeners: Map<string, Array<(ev: unknown) => void>>
  winListeners: Map<string, Array<(ev: unknown) => void>>
  requests: Array<{ method: string; input: unknown }>
  emitPatch: (patch: PatchWithExtendedViewMode) => void
  setWidth: (width: number) => void
  setDocumentHidden: (hidden: boolean) => void
  cleanup: () => void
}

async function mountBotFleetApp(options: {
  snapshot: SnapshotWithExtendedViewMode
  width?: number
  height?: number
  locale?: LocaleCode
  reducedMotion?: boolean
  openChatsTotalByBotId?: Record<string, number>
}): Promise<MountedAppHarness> {
  const g = globalThis as Record<string, unknown>
  const prev = {
    doc: g.document,
    win: g.window,
    raf: g.requestAnimationFrame,
    craf: g.cancelAnimationFrame,
    el: g.HTMLElement,
    canvasEl: g.HTMLCanvasElement,
    inputEl: g.HTMLInputElement,
    ro: g.ResizeObserver,
    io: g.IntersectionObserver,
    gcs: g.getComputedStyle,
    orca: g.orca,
    active: g.__fakeActiveElement
  }

  let width = options.width ?? 640
  const height = options.height ?? 720
  let docHidden = false
  let currentSnap = structuredClone(options.snapshot)

  const docListeners = new Map<string, Array<(ev: unknown) => void>>()
  const winListeners = new Map<string, Array<(ev: unknown) => void>>()
  const pluginListeners = new Map<string, Array<(payload: unknown) => void>>()
  const resizeCallbacks: Array<() => void> = []
  const requests: Array<{ method: string; input: unknown }> = []

  const docEl = new FakeElement('html')
  ;(docEl as unknown as { lang: string }).lang = options.locale ?? 'zh-TW'
  const bodyEl = new FakeElement('body')

  g.HTMLElement = FakeElement
  g.HTMLCanvasElement = FakeCanvasElement
  g.HTMLInputElement = class FakeHtmlInputElement {}
  g.getComputedStyle = mockGetComputedStyle
  g.requestAnimationFrame = (cb: (ts: number) => void) => {
    cb(0)
    return 1
  }
  g.cancelAnimationFrame = () => {}
  g.ResizeObserver = class {
    private readonly cb: () => void
    constructor(cb: () => void) {
      this.cb = cb
      resizeCallbacks.push(cb)
    }
    observe(): void {}
    disconnect(): void {}
  }
  g.IntersectionObserver = class {
    observe(): void {}
    unobserve(): void {}
    disconnect(): void {}
  }
  g.window = {
    devicePixelRatio: 1,
    get innerWidth() {
      return width
    },
    get innerHeight() {
      return height
    },
    getComputedStyle: mockGetComputedStyle,
    addEventListener(type: string, fn: (ev: unknown) => void) {
      const arr = winListeners.get(type) ?? []
      arr.push(fn)
      winListeners.set(type, arr)
    },
    removeEventListener(type: string, fn: (ev: unknown) => void) {
      winListeners.set(
        type,
        (winListeners.get(type) ?? []).filter((f) => f !== fn)
      )
    },
    matchMedia: (query: string) => ({
      matches:
        query.includes('prefers-reduced-motion')
          ? Boolean(options.reducedMotion ?? true)
          : false,
      addEventListener() {}
    }),
    getSelection: () => ({ toString: () => '' })
  }
  g.document = {
    documentElement: docEl,
    body: bodyEl,
    get hidden() {
      return docHidden
    },
    get visibilityState() {
      return docHidden ? 'hidden' : 'visible'
    },
    createElement: (tag: string) => createFakeElement(tag),
    createElementNS: (_ns: string, tag: string) => createFakeElement(tag),
    createDocumentFragment: () => new FakeElement('#FRAGMENT'),
    createTextNode: (t: string) => {
      const n = new FakeElement('#TEXT')
      n.textContent = t
      return n
    },
    addEventListener(type: string, fn: (ev: unknown) => void) {
      const arr = docListeners.get(type) ?? []
      arr.push(fn)
      docListeners.set(type, arr)
    },
    removeEventListener(type: string, fn: (ev: unknown) => void) {
      docListeners.set(
        type,
        (docListeners.get(type) ?? []).filter((f) => f !== fn)
      )
    },
    get activeElement() {
      return g.__fakeActiveElement ?? null
    }
  }
  g.orca = {
    locale: options.locale ?? 'zh-TW',
    on() {},
    shell: { openExternal: async () => {} },
    plugin: {
      on(ev: string, fn: (payload: unknown) => void) {
        const arr = pluginListeners.get(ev) ?? []
        arr.push(fn)
        pluginListeners.set(ev, arr)
      },
      request: async (method: string, input?: unknown) => {
        requests.push({ method, input })
        if (method === 'fleet.connect' || method === 'fleet.snapshot') {
          return structuredClone(currentSnap)
        }
        if (method === 'fleet.setViewMode') {
          const requested = (input as { viewMode?: string } | undefined)?.viewMode
          const nextMode: ExtendedFleetViewMode =
            requested === 'office' || requested === 'gantry' || requested === 'kanban'
              ? requested
              : 'deck'
          currentSnap = { ...currentSnap, viewMode: nextMode }
          return { ok: true, viewMode: nextMode }
        }
        if (method === 'fleet.botDetail') {
          const botId = (input as { botId: string }).botId
          const bot = currentSnap.bots.find((b) => b.id === botId) ?? currentSnap.bots[0]
          return makeDetail(bot)
        }
        if (method === 'fleet.botChats') {
          const botId = (input as { botId: string }).botId
          const total = options.openChatsTotalByBotId?.[botId] ?? 1
          return {
            ok: true,
            botId,
            canCloseChats: true,
            openChats: [],
            closedChats: [],
            openTotal: total,
            closedTotal: 0,
            fetchedAt: BASE_NOW
          }
        }
        return { ok: true, method: 'bot.chats.open' }
      }
    }
  }

  const root = new FakeElement('main')
  root.getBoundingClientRect = () =>
    ({
      left: 0,
      top: 0,
      width,
      height,
      right: width,
      bottom: height,
      x: 0,
      y: 0,
      toJSON: () => ({})
    }) as DOMRect

  const app = new BotFleetApp(root as unknown as HTMLElement)
  app.init()
  await new Promise((r) => setTimeout(r, 30))

  return {
    root,
    app,
    docListeners,
    winListeners,
    requests,
    emitPatch(patch: PatchWithExtendedViewMode) {
      const botMap = new Map(currentSnap.bots.map((b) => [b.id, b]))
      for (const removed of patch.removedBotIds) botMap.delete(removed)
      for (const updated of patch.updatedBots) botMap.set(updated.id, updated)
      currentSnap = {
        ...currentSnap,
        seq: patch.seq,
        generatedAt: patch.generatedAt,
        groups: patch.groups ?? currentSnap.groups,
        bots: [...botMap.values()],
        summary: patch.summary,
        viewMode: patch.viewMode ?? currentSnap.viewMode
      }
      for (const fn of pluginListeners.get('fleet.patch') ?? []) {
        fn(patch)
      }
    },
    setWidth(nextWidth: number) {
      width = nextWidth
      for (const cb of resizeCallbacks) cb()
    },
    setDocumentHidden(hidden: boolean) {
      docHidden = hidden
      for (const fn of docListeners.get('visibilitychange') ?? []) fn({})
    },
    cleanup() {
      for (const fn of [...(winListeners.get('pagehide') ?? [])]) fn({})
      g.document = prev.doc
      g.window = prev.win
      g.requestAnimationFrame = prev.raf
      g.cancelAnimationFrame = prev.craf
      g.HTMLElement = prev.el
      g.HTMLCanvasElement = prev.canvasEl
      g.HTMLInputElement = prev.inputEl
      g.ResizeObserver = prev.ro
      g.IntersectionObserver = prev.io
      g.getComputedStyle = prev.gcs
      g.orca = prev.orca
      g.__fakeActiveElement = prev.active
    }
  }
}

async function withIsolatedGantryDom<T>(
  options: { hidden?: boolean; reducedMotion?: boolean },
  run: (ctx: {
    host: FakeElement
    docListeners: Map<string, Array<(ev: unknown) => void>>
    winListeners: Map<string, Array<(ev: unknown) => void>>
    setHidden: (hidden: boolean) => void
    rafQueue: Array<{ id: number; cb: (ts: number) => void }>
    getScheduledRafCount: () => number
    getCancelledRafCount: () => number
    advanceClockMs: (deltaMs: number) => void
    stepRaf: (deltaMs: number) => void
  }) => Promise<T>
): Promise<T> {
  const g = globalThis as Record<string, unknown>
  const prev = {
    doc: g.document,
    win: g.window,
    raf: g.requestAnimationFrame,
    craf: g.cancelAnimationFrame,
    el: g.HTMLElement,
    canvasEl: g.HTMLCanvasElement,
    io: g.IntersectionObserver,
    gcs: g.getComputedStyle,
    perfNow: globalThis.performance?.now
  }

  let docHidden = Boolean(options.hidden)
  let fakeNowMs = 20_000
  let nextRafId = 1
  let scheduledCount = 0
  let cancelledCount = 0
  const rafQueue: Array<{ id: number; cb: (ts: number) => void }> = []
  const docListeners = new Map<string, Array<(ev: unknown) => void>>()
  const winListeners = new Map<string, Array<(ev: unknown) => void>>()
  const docEl = new FakeElement('html')
  docEl.dataset.bfTheme = 'follow'
  const bodyEl = new FakeElement('body')

  if (globalThis.performance) {
    globalThis.performance.now = () => fakeNowMs
  }
  g.HTMLElement = FakeElement
  g.HTMLCanvasElement = FakeCanvasElement
  g.getComputedStyle = mockGetComputedStyle
  g.IntersectionObserver = class {
    observe(): void {}
    unobserve(): void {}
    disconnect(): void {}
  }
  g.requestAnimationFrame = (cb: (ts: number) => void) => {
    scheduledCount += 1
    const id = nextRafId++
    rafQueue.push({ id, cb })
    return id
  }
  g.cancelAnimationFrame = (id: number) => {
    const idx = rafQueue.findIndex((item) => item.id === id)
    if (idx >= 0) {
      rafQueue.splice(idx, 1)
      cancelledCount += 1
    }
  }
  g.window = {
    devicePixelRatio: 1,
    innerWidth: 680,
    innerHeight: 720,
    getComputedStyle: mockGetComputedStyle,
    addEventListener(type: string, fn: (ev: unknown) => void) {
      const arr = winListeners.get(type) ?? []
      arr.push(fn)
      winListeners.set(type, arr)
    },
    removeEventListener(type: string, fn: (ev: unknown) => void) {
      winListeners.set(
        type,
        (winListeners.get(type) ?? []).filter((f) => f !== fn)
      )
    },
    matchMedia: (q: string) => ({
      matches: q.includes('prefers-reduced-motion') ? Boolean(options.reducedMotion) : false,
      addEventListener() {}
    })
  }
  g.document = {
    documentElement: docEl,
    body: bodyEl,
    get hidden() {
      return docHidden
    },
    get visibilityState() {
      return docHidden ? 'hidden' : 'visible'
    },
    createElement: (tag: string) => createFakeElement(tag),
    createElementNS: (_ns: string, tag: string) => createFakeElement(tag),
    createDocumentFragment: () => new FakeElement('#FRAGMENT'),
    createTextNode: (t: string) => {
      const n = new FakeElement('#TEXT')
      n.textContent = t
      return n
    },
    addEventListener(type: string, fn: (ev: unknown) => void) {
      const arr = docListeners.get(type) ?? []
      arr.push(fn)
      docListeners.set(type, arr)
    },
    removeEventListener(type: string, fn: (ev: unknown) => void) {
      docListeners.set(
        type,
        (docListeners.get(type) ?? []).filter((f) => f !== fn)
      )
    }
  }

  const host = new FakeElement('div')
  try {
    return await run({
      host,
      docListeners,
      winListeners,
      setHidden(next: boolean) {
        docHidden = next
        for (const fn of [...(docListeners.get('visibilitychange') ?? [])]) fn({})
      },
      rafQueue,
      getScheduledRafCount: () => scheduledCount,
      getCancelledRafCount: () => cancelledCount,
      advanceClockMs(deltaMs: number) {
        fakeNowMs += deltaMs
      },
      stepRaf(deltaMs: number) {
        fakeNowMs += deltaMs
        const batch = rafQueue.splice(0, rafQueue.length)
        for (const entry of batch) entry.cb(fakeNowMs)
      }
    })
  } finally {
    if (globalThis.performance && prev.perfNow) {
      globalThis.performance.now = prev.perfNow
    }
    g.document = prev.doc
    g.window = prev.win
    g.requestAnimationFrame = prev.raf
    g.cancelAnimationFrame = prev.craf
    g.HTMLElement = prev.el
    g.HTMLCanvasElement = prev.canvasEl
    g.IntersectionObserver = prev.io
    g.getComputedStyle = prev.gcs
  }
}

function getAllCanvases(root: FakeElement): FakeCanvasElement[] {
  return root.walk((n) => n.tagName === 'CANVAS') as FakeCanvasElement[]
}

function countLiveCanvases(canvases: readonly FakeCanvasElement[]): number {
  return canvases.filter((c) => c.width > 0 && c.height > 0).length
}

// ============================================================================
// Module 1: Protocol, Three-View Persistence & Zero New Permissions
// ============================================================================

describe('Module 1: Protocol, Three-View Persistence & Zero New Permissions', () => {
  it('1.1 exports FLEET_VIEW_MODES=["deck","office","gantry"] and validates gantry while falling back invalid inputs to deck', () => {
    const mod = protocolMod as unknown as Record<string, unknown>
    const key = requireExport<string>(mod, 'VIEW_MODE_STORAGE_KEY', 'src/protocol.ts')
    const modes = requireExport<readonly string[]>(mod, 'FLEET_VIEW_MODES', 'src/protocol.ts')
    const validate = requireExport<(raw: unknown) => ExtendedFleetViewMode>(
      mod,
      'validateFleetViewMode',
      'src/protocol.ts'
    )

    assert.equal(key, 'fleet.viewMode.v1')
    assert.deepEqual([...modes], ['deck', 'office', 'gantry', 'kanban', 'state'])

    assert.equal(validate('deck'), 'deck')
    assert.equal(validate('office'), 'office')
    assert.equal(validate('gantry'), 'gantry')

    const invalidInputs: unknown[] = [
      'rocket',
      'GANTRY',
      ' gantry ',
      null,
      undefined,
      123,
      '',
      '__proto__',
      {},
      [],
      true
    ]
    for (const raw of invalidInputs) {
      assert.equal(
        validate(raw),
        'deck',
        `Expected fallback 'deck' for invalid viewMode ${JSON.stringify(raw)}`
      )
    }
  })

  it('1.2 restores "gantry" on cold start from storage:own and falls back safely to "deck" on corrupt or unreadable values', async () => {
    const storageKey = requireExport<string>(
      protocolMod as unknown as Record<string, unknown>,
      'VIEW_MODE_STORAGE_KEY',
      'src/protocol.ts'
    )

    await withFleetEngine(
      { botNames: ['Apollo Lead'], initialStorage: { [storageKey]: 'gantry' } },
      async ({ request }) => {
        const snap = await request<SnapshotWithExtendedViewMode>('fleet.connect', { visible: true })
        assert.equal(snap.viewMode, 'gantry')
      }
    )

    for (const corrupt of ['rocket', 'GANTRY', 123, '', {}]) {
      await withFleetEngine(
        { botNames: ['Apollo Lead'], initialStorage: { [storageKey]: corrupt } },
        async ({ request }) => {
          const snap = await request<SnapshotWithExtendedViewMode>('fleet.connect', {
            visible: true
          })
          assert.equal(
            snap.viewMode,
            'deck',
            `Corrupt stored viewMode ${JSON.stringify(corrupt)} must fall back to deck`
          )
        }
      )
    }

    await withFleetEngine(
      { botNames: ['Apollo Lead'], storageGetErrorKeys: new Set([storageKey]) },
      async ({ request }) => {
        const snap = await request<SnapshotWithExtendedViewMode>('fleet.connect', { visible: true })
        assert.equal(snap.viewMode, 'deck')
      }
    )
  })

  it('1.3 persists "gantry" via fleet.setViewMode, broadcasts multi-panel sync, survives reload, and never persists invalid values', async () => {
    const storageKey = requireExport<string>(
      protocolMod as unknown as Record<string, unknown>,
      'VIEW_MODE_STORAGE_KEY',
      'src/protocol.ts'
    )
    const sharedStorage = new Map<string, unknown>()

    await withFleetEngine(
      { botNames: ['Apollo Lead', 'Booster QA'], sharedStorage },
      async ({ engine, postedPatches, request }) => {
        await request<SnapshotWithExtendedViewMode>('fleet.connect', { visible: true }, 'panel-1')
        await request<SnapshotWithExtendedViewMode>('fleet.connect', { visible: true }, 'panel-2')

        const res = await request<SetViewModeResponse>(
          'fleet.setViewMode',
          { viewMode: 'gantry' },
          'panel-1'
        )
        assert.deepEqual(res, { ok: true, viewMode: 'gantry' })
        assert.equal(sharedStorage.get(storageKey), 'gantry')
        assert.equal((engine.buildSnapshot() as SnapshotWithExtendedViewMode).viewMode, 'gantry')

        engine.flushPatchNow()
        const gantryPatch = postedPatches.at(-1)
        assert.ok(gantryPatch, 'Expected fleet.patch broadcast for multi-panel viewMode sync')
        assert.equal(gantryPatch!.viewMode, 'gantry')
      }
    )

    // Cold reload with the same persistent storage must restore 'gantry'
    await withFleetEngine(
      { botNames: ['Apollo Lead', 'Booster QA'], sharedStorage },
      async ({ request }) => {
        const reloaded = await request<SnapshotWithExtendedViewMode>('fleet.connect', {
          visible: true
        })
        assert.equal(reloaded.viewMode, 'gantry', 'Cold reload must restore persisted gantry mode')

        const badRes = await request<SetViewModeResponse>('fleet.setViewMode', {
          viewMode: 'rocket'
        })
        assert.equal(badRes.ok, true)
        assert.equal(badRes.viewMode, 'deck')
        assert.equal(sharedStorage.get(storageKey), 'deck')
        assert.notEqual(sharedStorage.get(storageKey), 'rocket')
      }
    )
  })

  it('1.4 declares "gantry" in FleetViewMode inside src/protocol.ts and adds 0 new permissions to orca-plugin.json', () => {
    const protocolCode = stripJsComments(fs.readFileSync(PROTOCOL_FILE, 'utf8'))
    const viewModeUnionMatch = protocolCode.match(
      /export\s+type\s+FleetViewMode\s*=\s*(?:\|?\s*['"][a-zA-Z0-9_-]+['"]\s*)+/
    )
    assert.ok(
      viewModeUnionMatch !== null && /['"]gantry['"]/.test(viewModeUnionMatch[0]),
      'src/protocol.ts must include "gantry" in FleetViewMode union type'
    )

    const manifest = JSON.parse(fs.readFileSync(MANIFEST_FILE, 'utf8')) as {
      capabilities: Array<{ kind: string }>
    }
    assert.deepEqual(
      manifest.capabilities.map((c) => c.kind),
      [...BASELINE_CAPABILITIES],
      'PR-B must add 0 new permissions to orca-plugin.json'
    )
  })
})

// ============================================================================
// Module 2: Topbar, More Menu & Persistent stageHost Integration
// ============================================================================

describe('Module 2: Topbar, More Menu & Persistent stageHost Integration (app.ts)', () => {
  it('2.1 keeps 28x28 icon-only topbar toggle, 3 right icon buttons, 0 tablist/radiogroup, and cycles deck -> office -> gantry -> deck', async () => {
    const grp = makeGroup({ id: 'grp-launch', name: 'Launch Control', order: 0 })
    const bot = makeBot({
      id: 'bot-flight',
      name: 'Flight Lead',
      groupId: 'grp-launch',
      state: 'running',
      runningWorkerCount: 1,
      workers: [makeWorker({ id: 'wk-flight-1' })]
    })

    const harness = await mountBotFleetApp({
      snapshot: makeSnapshot({ groups: [grp], bots: [bot], viewMode: 'deck' }),
      width: 320
    })

    try {
      const topbar = harness.root.querySelector('.bf-topbar')
      const topbarRight = harness.root.querySelector('.bf-topbar-right')
      assert.ok(topbar && topbarRight, 'Expected .bf-topbar and .bf-topbar-right')

      const toggleBtn = topbarRight!.querySelector('[data-view-mode-toggle="1"]')
      const searchBtn = topbarRight!.querySelector('[data-search-toggle="1"]')
      const moreBtn = topbarRight!.querySelector('[data-more-menu="1"]')
      assert.ok(toggleBtn && searchBtn && moreBtn, 'Expected ViewToggle, Search, More buttons')

      assert.equal(
        topbarRight!.children.length,
        3,
        '.bf-topbar-right must retain strictly 3 icon-only buttons'
      )
      assert.equal(toggleBtn!.classList.contains('bf-btn-icon'), true)
      assert.equal(toggleBtn!.textContent.trim(), '')
      assert.equal(
        topbar!.querySelectorAll('[role="tablist"], [role="radiogroup"], [role="tab"], [role="radio"]')
          .length,
        0,
        'Topbar must contain 0 tablist/radiogroup/tab/radio elements'
      )

      // Quick-pick 1: deck -> office
      harness.requests.length = 0
      harness.root.querySelector('[data-view-mode-toggle="1"]')?.dispatchClick(harness.docListeners)
      harness.root.querySelector('[data-view-mode-option="office"]')?.dispatchClick(harness.docListeners)
      await new Promise((r) => setTimeout(r, 20))
      assert.equal(
        harness.requests.some(
          (r) =>
            r.method === 'fleet.setViewMode' &&
            (r.input as { viewMode?: string })?.viewMode === 'office'
        ),
        true,
        'Quick-pick 1 must switch deck -> office'
      )

      // Quick-pick 2: office -> gantry
      harness.requests.length = 0
      harness.root.querySelector('[data-view-mode-toggle="1"]')?.dispatchClick(harness.docListeners)
      harness.root.querySelector('[data-view-mode-option="gantry"]')?.dispatchClick(harness.docListeners)
      await new Promise((r) => setTimeout(r, 20))
      assert.equal(
        harness.requests.some(
          (r) =>
            r.method === 'fleet.setViewMode' &&
            (r.input as { viewMode?: string })?.viewMode === 'gantry'
        ),
        true,
        'Quick-pick 2 must switch office -> gantry'
      )

      // Quick-pick 3: gantry -> kanban
      harness.requests.length = 0
      harness.root.querySelector('[data-view-mode-toggle="1"]')?.dispatchClick(harness.docListeners)
      harness.root.querySelector('[data-view-mode-option="kanban"]')?.dispatchClick(harness.docListeners)
      await new Promise((r) => setTimeout(r, 20))
      assert.equal(
        harness.requests.some(
          (r) =>
            r.method === 'fleet.setViewMode' &&
            (r.input as { viewMode?: string })?.viewMode === 'kanban'
        ),
        true,
        'Quick-pick 3 must switch gantry -> kanban'
      )

      // Quick-pick 4: kanban -> deck
      harness.requests.length = 0
      harness.root.querySelector('[data-view-mode-toggle="1"]')?.dispatchClick(harness.docListeners)
      harness.root.querySelector('[data-view-mode-option="deck"]')?.dispatchClick(harness.docListeners)
      await new Promise((r) => setTimeout(r, 20))
      assert.equal(
        harness.requests.some(
          (r) =>
            r.method === 'fleet.setViewMode' &&
            (r.input as { viewMode?: string })?.viewMode === 'deck'
        ),
        true,
        'Quick-pick 4 must switch kanban -> deck'
      )
    } finally {
      harness.cleanup()
    }
  })

  it('2.2 adds [data-view-mode-option="gantry"] menuitemradio to More menu and preserves full ArrowDown/ArrowUp/Home/End keyboard navigation', async () => {
    const grp = makeGroup({ id: 'grp-launch', name: 'Launch Control', order: 0 })
    const bot = makeBot({
      id: 'bot-nav',
      name: 'Nav Bot',
      groupId: 'grp-launch',
      state: 'running',
      runningWorkerCount: 1
    })

    const harness = await mountBotFleetApp({
      snapshot: makeSnapshot({ groups: [grp], bots: [bot], viewMode: 'deck' }),
      width: 420
    })

    try {
      const g = globalThis as Record<string, unknown>

      // Open More menu in deck mode
      harness.root.querySelector('[data-more-menu="1"]')?.dispatchClick(harness.docListeners)
      const popover = harness.root.querySelector('.bf-more-menu')
      assert.ok(popover, 'Expected .bf-more-menu popover')

      const deckRadio = popover!.querySelector('[data-view-mode-option="deck"]')
      const officeRadio = popover!.querySelector('[data-view-mode-option="office"]')
      const gantryRadio = popover!.querySelector('[data-view-mode-option="gantry"]')
      assert.ok(deckRadio && officeRadio && gantryRadio, 'More menu must render deck, office, and gantry radio options')

      for (const radio of [deckRadio!, officeRadio!, gantryRadio!]) {
        assert.equal(radio.classList.contains('bf-view-mode-item'), true)
        assert.equal(radio.getAttribute('role'), 'menuitemradio')
      }
      assert.equal(deckRadio!.getAttribute('aria-checked'), 'true')
      assert.equal(officeRadio!.getAttribute('aria-checked'), 'false')
      assert.equal(gantryRadio!.getAttribute('aria-checked'), 'false')

      // Traverse entire More menu 1-by-1 with ArrowDown, verifying wrap and Home/End/ArrowUp
      const allFocusable = popover!.querySelectorAll(
        '.bf-theme-item:not([disabled]), .bf-menu-item:not([disabled]), .bf-view-mode-item:not([disabled])'
      )
      assert.equal(allFocusable.length, 11, 'Expected 5 themes + Organize + 5 view mode radios')
      allFocusable[0].focus()

      const visited: string[] = []
      const labelOf = (el: FakeElement): string =>
        el.dataset.themeOption ??
        (el.dataset.moreOrganize ? 'organize' : null) ??
        (el.dataset.viewModeOption ? `view:${el.dataset.viewModeOption}` : 'other')

      visited.push(labelOf(allFocusable[0]))
      for (let step = 0; step < 11; step += 1) {
        const cur = g.__fakeActiveElement as FakeElement
        cur.dispatchEventWithBubble('keydown', { key: 'ArrowDown' }, harness.docListeners)
        visited.push(labelOf(g.__fakeActiveElement as FakeElement))
      }
      assert.deepEqual(visited, [
        'follow',
        'glass-light',
        'glass-dark',
        'terminal',
        'cvd',
        'organize',
        'view:deck',
        'view:office',
        'view:gantry',
        'view:kanban',
        'view:state',
        'follow'
      ])

      ;(g.__fakeActiveElement as FakeElement).dispatchEventWithBubble(
        'keydown',
        { key: 'ArrowUp' },
        harness.docListeners
      )
      assert.equal(labelOf(g.__fakeActiveElement as FakeElement), 'view:state')

      ;(g.__fakeActiveElement as FakeElement).dispatchEventWithBubble(
        'keydown',
        { key: 'Home' },
        harness.docListeners
      )
      assert.equal(labelOf(g.__fakeActiveElement as FakeElement), 'follow')

      ;(g.__fakeActiveElement as FakeElement).dispatchEventWithBubble(
        'keydown',
        { key: 'End' },
        harness.docListeners
      )
      assert.equal(labelOf(g.__fakeActiveElement as FakeElement), 'view:state')

      // Select gantry radio -> calls fleet.setViewMode({ viewMode: 'gantry' }) and updates aria-checked
      harness.requests.length = 0
      gantryRadio!.dispatchClick(harness.docListeners)
      await new Promise((r) => setTimeout(r, 25))
      assert.equal(
        harness.requests.some(
          (r) =>
            r.method === 'fleet.setViewMode' &&
            (r.input as { viewMode?: string })?.viewMode === 'gantry'
        ),
        true,
        'Clicking gantry menuitemradio must invoke fleet.setViewMode({ viewMode: "gantry" })'
      )

      // Reopen More menu -> gantry must now be checked
      harness.root.querySelector('[data-more-menu="1"]')?.dispatchClick(harness.docListeners)
      assert.equal(
        harness.root.querySelector('[data-view-mode-option="gantry"]')?.getAttribute('aria-checked'),
        'true'
      )
      assert.equal(
        harness.root.querySelector('[data-view-mode-option="deck"]')?.getAttribute('aria-checked'),
        'false'
      )
      assert.equal(
        harness.root.querySelector('[data-view-mode-option="office"]')?.getAttribute('aria-checked'),
        'false'
      )
    } finally {
      harness.cleanup()
    }
  })

  it('2.3 keeps persistent [data-fleet-slot="stage"] DOM node identity (===) and preserves scrollTop across 3+ fleet.patch broadcasts in gantry mode', async () => {
    const grp = makeGroup({ id: 'grp-launch', name: 'Launch Control', order: 0 })
    const botA = makeBot({
      id: 'bot-pad-a',
      name: 'Saturn Core',
      groupId: 'grp-launch',
      state: 'running',
      runningWorkerCount: 1,
      workers: [makeWorker({ id: 'wk-s1', taskTitle: 'Stage 1 ignition check' })]
    })
    const botB = makeBot({
      id: 'bot-pad-b',
      name: 'Orbital Backup',
      groupId: 'grp-launch',
      state: 'idle'
    })

    const harness = await mountBotFleetApp({
      snapshot: makeSnapshot({ groups: [grp], bots: [botA, botB], viewMode: 'gantry' }),
      width: 680
    })

    try {
      const contentHost = harness.root.querySelector('.bf-content-host')
      assert.ok(contentHost, 'Expected .bf-content-host')
      const stageHost = contentHost!.querySelector('[data-fleet-slot="stage"]')
      const deckHost = contentHost!.querySelector('[data-fleet-slot="deck"]')
      assert.ok(stageHost && deckHost, 'Expected persistent stageHost and deckHost')
      assert.equal(stageHost!.hidden, false, 'stageHost must be visible in gantry mode')
      assert.equal(deckHost!.hidden, true, 'deckHost must be hidden in gantry mode')
      assert.ok(
        stageHost!.querySelector('[data-gantry-pad="bot-pad-a"]'),
        'Active bot must render [data-gantry-pad="bot-pad-a"] inside stageHost'
      )

      stageHost!.scrollTop = 215

      // Patch 2: botA adds a 2nd worker
      const botA2 = makeBot({
        ...botA,
        runningWorkerCount: 2,
        workers: [
          makeWorker({ id: 'wk-s1', taskTitle: 'Stage 1 ignition check' }),
          makeWorker({ id: 'wk-s2', taskTitle: 'Fairing telemetry lock' })
        ]
      })
      harness.emitPatch({
        seq: 2,
        generatedAt: BASE_NOW + 1_000,
        updatedBots: [botA2],
        removedBotIds: [],
        summary: protocolMod.computeSummary([botA2, botB])
      })

      // Patch 3: botB becomes active with a worker
      const botB3 = makeBot({
        ...botB,
        state: 'running',
        runningWorkerCount: 1,
        workers: [makeWorker({ id: 'wk-b1', taskTitle: 'Rollout to Pad B' })]
      })
      harness.emitPatch({
        seq: 3,
        generatedAt: BASE_NOW + 2_000,
        updatedBots: [botB3],
        removedBotIds: [],
        summary: protocolMod.computeSummary([botA2, botB3])
      })

      // Patch 4: botA enters needs_you
      const botA4 = makeBot({
        ...botA2,
        state: 'needs_you',
        needsYouCount: 1
      })
      harness.emitPatch({
        seq: 4,
        generatedAt: BASE_NOW + 3_000,
        updatedBots: [botA4],
        removedBotIds: [],
        summary: protocolMod.computeSummary([botA4, botB3])
      })

      assert.equal(
        contentHost!.querySelector('[data-fleet-slot="stage"]'),
        stageHost,
        'stageHost DOM reference must stay strictly === across fleet.patch broadcasts'
      )
      assert.equal(
        stageHost!.scrollTop,
        215,
        'stageHost.scrollTop must NOT reset to 0 after fleet.patch broadcasts'
      )
      assert.ok(
        stageHost!.querySelector('[data-gantry-stage-worker="wk-s2"]'),
        'stageHost must update in place with new worker stage wk-s2'
      )
      assert.ok(
        stageHost!.querySelector('[data-gantry-pad="bot-pad-b"]'),
        'stageHost must promote newly active bot-pad-b to a launch pad in place'
      )
    } finally {
      harness.cleanup()
    }
  })

  it('2.4 pauses and releases Canvas backing store (width===0 && height===0) when entering organizeMode or switching to deck/office', async () => {
    const grp = makeGroup({ id: 'grp-launch', name: 'Launch Control', order: 0 })
    const bot = makeBot({
      id: 'bot-vram',
      name: 'Artemis Core',
      groupId: 'grp-launch',
      state: 'running',
      runningWorkerCount: 1,
      workers: [makeWorker({ id: 'wk-vram-1' })]
    })

    const harness = await mountBotFleetApp({
      snapshot: makeSnapshot({ groups: [grp], bots: [bot], viewMode: 'gantry' }),
      width: 680
    })

    try {
      const stageHost = harness.root.querySelector('[data-fleet-slot="stage"]')
      const deckHost = harness.root.querySelector('[data-fleet-slot="deck"]')
      assert.ok(stageHost && deckHost)

      const assertAllCanvasesZeroed = (tracked: readonly FakeCanvasElement[], label: string) => {
        for (const c of tracked) {
          assert.equal(c.width, 0, `${label}: tracked gantry canvas width must be 0`)
          assert.equal(c.height, 0, `${label}: tracked gantry canvas height must be 0`)
        }
        for (const c of getAllCanvases(stageHost!)) {
          assert.equal(c.width, 0, `${label}: remaining stage canvas width must be 0`)
          assert.equal(c.height, 0, `${label}: remaining stage canvas height must be 0`)
        }
      }

      // Active gantry mode must allocate at least one live canvas
      const canvasesBeforeOrganize = getAllCanvases(stageHost!)
      assert.ok(
        countLiveCanvases(canvasesBeforeOrganize) >= 1,
        'Active gantry pad must allocate a live <canvas> with width>0 && height>0'
      )

      // 1. Enter Organize Mode -> hides stageHost and zeros all gantry canvases
      harness.root.querySelector('[data-more-menu="1"]')?.dispatchClick(harness.docListeners)
      harness.root.querySelector('[data-more-organize="1"]')?.dispatchClick(harness.docListeners)
      assert.equal(harness.root.classList.contains('is-organize'), true)
      assert.equal(stageHost!.hidden, true)
      assert.equal(deckHost!.hidden, false)
      assertAllCanvasesZeroed(canvasesBeforeOrganize, 'organizeMode')

      // Exit Organize Mode -> restores gantry with live canvas again
      harness.root.querySelector('.bf-btn-done')?.dispatchClick(harness.docListeners)
      assert.equal(stageHost!.hidden, false)
      const canvasesBeforeDeck = getAllCanvases(stageHost!)
      assert.ok(
        countLiveCanvases(canvasesBeforeDeck) >= 1,
        'Exiting organizeMode must restore live gantry canvas'
      )

      // 2. Switch gantry -> deck -> hides stageHost and zeros all gantry canvases
      harness.root.querySelector('[data-more-menu="1"]')?.dispatchClick(harness.docListeners)
      harness.root.querySelector('[data-view-mode-option="deck"]')?.dispatchClick(harness.docListeners)
      await new Promise((r) => setTimeout(r, 25))
      assert.equal(stageHost!.hidden, true)
      assert.equal(deckHost!.hidden, false)
      assertAllCanvasesZeroed(canvasesBeforeDeck, 'switch to deck')

      // Return to gantry
      harness.root.querySelector('[data-more-menu="1"]')?.dispatchClick(harness.docListeners)
      harness.root.querySelector('[data-view-mode-option="gantry"]')?.dispatchClick(harness.docListeners)
      await new Promise((r) => setTimeout(r, 25))
      const canvasesBeforeOffice = getAllCanvases(stageHost!)
      assert.ok(
        countLiveCanvases(canvasesBeforeOffice) >= 1,
        'Returning to gantry must allocate live canvas again'
      )

      // 3. Switch gantry -> office -> zeros all gantry canvases while office renders
      harness.root.querySelector('[data-more-menu="1"]')?.dispatchClick(harness.docListeners)
      harness.root.querySelector('[data-view-mode-option="office"]')?.dispatchClick(harness.docListeners)
      await new Promise((r) => setTimeout(r, 25))
      assert.equal(stageHost!.hidden, false)
      assertAllCanvasesZeroed(canvasesBeforeOffice, 'switch to office')
    } finally {
      harness.cleanup()
    }
  })

  it('2.5 resolves findOriginCardElement to [data-stage-bot-id] in gantry mode, preserves 2-tab CardDetailController, and restores focus', async () => {
    const grp = makeGroup({ id: 'grp-launch', name: 'Launch Control', order: 0 })
    const bot = makeBot({
      id: 'bot-nosecone-7',
      name: 'Orion Lead',
      groupId: 'grp-launch',
      state: 'running',
      runningWorkerCount: 1,
      workers: [makeWorker({ id: 'wk-orion-1', taskTitle: 'Verify fairing bolts' })]
    })

    const harness = await mountBotFleetApp({
      snapshot: makeSnapshot({ groups: [grp], bots: [bot], viewMode: 'gantry' }),
      width: 680,
      reducedMotion: true
    })

    try {
      const stageHost = harness.root.querySelector('[data-fleet-slot="stage"]')
      const deckHost = harness.root.querySelector('[data-fleet-slot="deck"]')
      assert.ok(stageHost && deckHost)

      const noseOrigin = stageHost!.querySelector('[data-stage-bot-id="bot-nosecone-7"]')
      assert.ok(noseOrigin, 'Gantry pad must expose [data-stage-bot-id="bot-nosecone-7"]')

      // Open drawer on Chats tab via gantry top-beam ❐ button
      const chatsBtn = stageHost!.querySelector('[data-gantry-chats-btn="bot-nosecone-7"]')
      assert.ok(chatsBtn, 'Gantry pad must expose [data-gantry-chats-btn="bot-nosecone-7"]')
      chatsBtn!.dispatchClick(harness.docListeners)
      await new Promise((r) => setTimeout(r, 25))

      const tabs = harness.root.querySelectorAll('[role="tab"]')
      assert.equal(tabs.length, 2, 'Detail drawer must keep strictly 2 tabs (tasks | chats)')
      assert.equal(
        harness.root.querySelector('#bf-detail-tab-chats')?.getAttribute('aria-selected'),
        'true'
      )
      assert.equal(
        harness.root.querySelector('#bf-detail-tab-tasks')?.getAttribute('aria-selected'),
        'false'
      )

      // Close drawer -> focus must restore inside stageHost on bot-nosecone-7 origin
      harness.root.querySelector('.bf-detail-flip-btn')?.dispatchClick(harness.docListeners)
      await new Promise((r) => setTimeout(r, 240))

      const activeEl = (globalThis as Record<string, unknown>).__fakeActiveElement as FakeElement | null
      assert.ok(activeEl, 'Closing drawer must restore focus')
      assert.equal(
        stageHost!.contains(activeEl),
        true,
        'In gantry mode, findOriginCardElement must restore focus inside stageHost'
      )
      assert.equal(
        activeEl!.closest('[data-stage-bot-id="bot-nosecone-7"]') !== null ||
          activeEl!.getAttribute('data-stage-bot-id') === 'bot-nosecone-7' ||
          activeEl!.getAttribute('data-gantry-lead-focus') === 'bot-nosecone-7',
        true,
        'Restored focus element must resolve to bot-nosecone-7 inside stageHost'
      )
      assert.equal(deckHost!.contains(activeEl), false)
    } finally {
      harness.cleanup()
    }
  })

  it('2.6 triggers 0 batch fleet.botChats RPC calls on gantry mount/patches and reads only openChatsCountCache', async () => {
    const grp = makeGroup({ id: 'grp-launch', name: 'Launch Control', order: 0 })
    const botCached = makeBot({
      id: 'bot-g-cached',
      name: 'Telemetry Lead',
      groupId: 'grp-launch',
      state: 'running',
      runningWorkerCount: 1,
      workers: [makeWorker({ id: 'wk-gc-1' })]
    })
    const botUncached = makeBot({
      id: 'bot-g-miss',
      name: 'Booster Two',
      groupId: 'grp-launch',
      state: 'waiting',
      workers: [makeWorker({ id: 'wk-gm-1', state: 'waiting' })]
    })

    const harness = await mountBotFleetApp({
      snapshot: makeSnapshot({
        groups: [grp],
        bots: [botCached, botUncached],
        viewMode: 'deck'
      }),
      width: 680,
      openChatsTotalByBotId: { 'bot-g-cached': 4, 'bot-g-miss': 9 }
    })

    try {
      // Warm openChatsCountCache ONLY for bot-g-cached in deck view
      harness.root.querySelector('[data-open-drawer="bot-g-cached"]')?.dispatchClick(harness.docListeners)
      await new Promise((r) => setTimeout(r, 30))
      harness.root.querySelector('.bf-detail-flip-btn')?.dispatchClick(harness.docListeners)
      await new Promise((r) => setTimeout(r, 220))

      harness.requests.length = 0

      // Switch directly to gantry via More menu
      harness.root.querySelector('[data-more-menu="1"]')?.dispatchClick(harness.docListeners)
      harness.root.querySelector('[data-view-mode-option="gantry"]')?.dispatchClick(harness.docListeners)
      await new Promise((r) => setTimeout(r, 25))

      // Push 2 live patches
      const updatedUncached = { ...botUncached, state: 'running' as const, runningWorkerCount: 1 }
      harness.emitPatch({
        seq: 2,
        generatedAt: BASE_NOW + 1_000,
        updatedBots: [updatedUncached],
        removedBotIds: [],
        summary: protocolMod.computeSummary([botCached, updatedUncached])
      })
      harness.emitPatch({
        seq: 3,
        generatedAt: BASE_NOW + 2_000,
        updatedBots: [{ ...botCached, state: 'needs_you' as const, needsYouCount: 1 }],
        removedBotIds: [],
        summary: protocolMod.computeSummary([
          { ...botCached, state: 'needs_you', needsYouCount: 1 },
          updatedUncached
        ])
      })
      await new Promise((r) => setTimeout(r, 25))

      const botChatsCalls = harness.requests.filter((r) => r.method === 'fleet.botChats')
      assert.equal(
        botChatsCalls.length,
        0,
        `Gantry mount/patches must trigger 0 batch fleet.botChats RPC calls, got ${botChatsCalls.length}`
      )

      const stageHost = harness.root.querySelector('[data-fleet-slot="stage"]')!
      const cachedBtn = stageHost.querySelector('[data-gantry-chats-btn="bot-g-cached"]')
      const missBtn = stageHost.querySelector('[data-gantry-chats-btn="bot-g-miss"]')
      assert.ok(cachedBtn && missBtn, 'Expected top-beam chats buttons on both active gantry pads')
      assert.ok(
        cachedBtn!.textContent.includes('4'),
        `Cached bot top-beam chats button must display 4, got "${cachedBtn!.textContent}"`
      )
      assert.equal(
        /\d/.test(missBtn!.textContent),
        false,
        `Cache-miss bot top-beam chats button must render icon only without digits, got "${missBtn!.textContent}"`
      )
    } finally {
      harness.cleanup()
    }
  })
})

// ============================================================================
// Module 3: 3D Rocket Gantry Semantics, Extreme Data & Owner Q3
// ============================================================================

describe('Module 3: 3D Rocket Gantry Semantics, Extreme Data & Owner Q3 (gantry-stage.ts)', () => {
  it('3.1 routes active/idle-with-workers/just_finished/active-collab bots to [data-gantry-pad] and pure idle bots to [data-gantry-hangar="1"] with 0 hangar canvases', async () => {
    const mod = await loadGantryStageModule()

    await withIsolatedGantryDom({ reducedMotion: true }, async ({ host }) => {
      const grp = makeGroup({ id: 'grp-fleet', name: 'Launch Fleet', order: 0 })

      const activeBot = makeBot({
        id: 'bot-active-run',
        name: 'Falcon Lead',
        groupId: 'grp-fleet',
        state: 'running',
        runningWorkerCount: 1,
        workers: [makeWorker({ id: 'wk-active-1' })]
      })
      const idleWithWorkers = makeBot({
        id: 'bot-idle-workers',
        name: 'Payload Carrier',
        groupId: 'grp-fleet',
        state: 'idle',
        workers: [makeWorker({ id: 'wk-carry-1', state: 'waiting', taskTitle: 'Hold fairing' })]
      })
      const justFinishedBot = makeBot({
        id: 'bot-just-done',
        name: 'Orbit Climber',
        groupId: 'grp-fleet',
        state: 'just_finished',
        justFinishedAt: BASE_NOW - 1_000,
        workers: []
      })
      const collabPair = makePeerCollabPair({
        lead: { id: 'bot-active-run', name: 'Falcon Lead' },
        helper: { id: 'bot-idle-collab', name: 'Booster Telemetry' },
        targetChatId: 'chat-collab-idle-helper',
        topicShort: 'Range safety check',
        updatedAt: BASE_NOW - 5_000
      })
      const activeWithEdge = { ...activeBot, peerEdges: [collabPair.leadOutbound] }
      const idleWithActiveCollab = makeBot({
        id: 'bot-idle-collab',
        name: 'Booster Telemetry',
        groupId: 'grp-fleet',
        state: 'idle',
        workers: [],
        peerEdges: [collabPair.helperInbound]
      })
      const pureIdleA = makeBot({
        id: 'bot-hangar-1',
        name: 'Reserve Alpha',
        groupId: 'grp-fleet',
        state: 'idle',
        workers: [],
        peerEdges: []
      })
      const pureIdleB = makeBot({
        id: 'bot-hangar-2',
        name: 'Reserve Beta',
        groupId: 'grp-fleet',
        state: 'idle',
        workers: [],
        peerEdges: []
      })

      const ctrl = new mod.GantryStageController(host as unknown as HTMLElement, {
        populateAvatarSlot: () => {},
        getOpenChatsCount: () => null,
        onFocusBot: () => {},
        onFocusPeerCollab: () => {},
        onOpenBotDetail: () => {},
        onOpenBotMenu: () => {},
        prefersReducedMotion: () => true
      })

      try {
        ctrl.update({
          groups: [grp],
          bots: [
            activeWithEdge,
            idleWithWorkers,
            justFinishedBot,
            idleWithActiveCollab,
            pureIdleA,
            pureIdleB
          ],
          width: 680,
          locale: 'en',
          msg: getMessages('en')
        })

        // Active & boundary bots must have launch pads
        assert.ok(host.querySelector('[data-gantry-pad="bot-active-run"]'))
        assert.ok(
          host.querySelector('[data-gantry-pad="bot-idle-workers"]'),
          'Idle bot with workers.length > 0 must remain on a launch pad'
        )
        assert.ok(
          host.querySelector('[data-gantry-pad="bot-just-done"]'),
          'just_finished bot must remain on a launch pad'
        )
        assert.ok(
          host.querySelector('[data-gantry-pad="bot-idle-collab"]'),
          'Idle bot participating in active cross-pad collab must remain on a launch pad'
        )

        // Pure idle bots must go to Standby Hangar (NO pad, 0 canvas in hangar)
        assert.equal(host.querySelector('[data-gantry-pad="bot-hangar-1"]'), null)
        assert.equal(host.querySelector('[data-gantry-pad="bot-hangar-2"]'), null)

        const hangar = host.querySelector('[data-gantry-hangar="1"]')
        assert.ok(hangar, 'Expected bottom Standby Hangar [data-gantry-hangar="1"]')
        assert.ok(hangar!.querySelector('[data-gantry-hangar-bot="bot-hangar-1"]'))
        assert.ok(hangar!.querySelector('[data-gantry-hangar-bot="bot-hangar-2"]'))
        assert.equal(hangar!.querySelector('[data-gantry-hangar-bot="bot-idle-workers"]'), null)
        assert.equal(hangar!.querySelector('[data-gantry-hangar-bot="bot-just-done"]'), null)
        assert.equal(
          getAllCanvases(hangar!).length,
          0,
          'Standby Hangar must contain strictly 0 <canvas> elements'
        )
      } finally {
        ctrl.dispose()
      }
    })
  })

  it('3.2 maps Workers 1:1 to propulsion stages with PR lock, T-HOLD/FAULT semantics, Q1 clicks, and 0 fake progress bars', async () => {
    const mod = await loadGantryStageModule()

    await withIsolatedGantryDom({ reducedMotion: true }, async ({ host }) => {
      const grp = makeGroup({ id: 'grp-launch', name: 'Launch Control', order: 0 })
      const wkPrLocked = makeWorker({
        id: 'wk-pr-locked',
        state: 'working',
        taskTitle: 'Dock PR payload',
        prLink: { label: '#34', url: 'https://github.com/org/repo/pull/34' }
      })
      const wkBlocked = makeWorker({
        id: 'wk-hold-block',
        state: 'blocked',
        taskTitle: 'Await range clearance',
        prLink: null
      })
      const wkFailed = makeWorker({
        id: 'wk-fault-fail',
        state: 'failed',
        taskTitle: 'Turbopump sensor fault',
        prLink: null
      })

      const leadNeedsYou = makeBot({
        id: 'bot-saturn',
        name: 'Saturn Lead',
        groupId: 'grp-launch',
        state: 'running_needs_you',
        needsYouCount: 1,
        runningWorkerCount: 1,
        workers: [wkPrLocked, wkBlocked, wkFailed]
      })
      const leadError = makeBot({
        id: 'bot-abort',
        name: 'Abort Watch',
        groupId: 'grp-launch',
        state: 'error',
        workers: []
      })

      const focusedBots: FleetBotNode[] = []
      const openedDetails: Array<{ botId: string; initialTab?: 'tasks' | 'chats' }> = []

      const ctrl = new mod.GantryStageController(host as unknown as HTMLElement, {
        populateAvatarSlot: () => {},
        getOpenChatsCount: (id) => (id === 'bot-saturn' ? 3 : null),
        onFocusBot: (bot) => focusedBots.push(bot),
        onFocusPeerCollab: () => {},
        onOpenBotDetail: (bot, _origin, options) =>
          openedDetails.push({ botId: bot.id, initialTab: options?.initialTab }),
        onOpenBotMenu: () => {},
        prefersReducedMotion: () => true
      })

      try {
        ctrl.update({
          groups: [grp],
          bots: [leadNeedsYou, leadError],
          width: 680,
          locale: 'en',
          msg: getMessages('en')
        })

        // Zero fake progress bars anywhere on stage
        assert.equal(host.querySelectorAll('progress').length, 0, 'Must contain 0 <progress> elements')
        assert.equal(
          host.querySelectorAll('[role="progressbar"]').length,
          0,
          'Must contain 0 [role="progressbar"] elements'
        )

        const saturnPad = host.querySelector('[data-gantry-pad="bot-saturn"]')!
        const abortPad = host.querySelector('[data-gantry-pad="bot-abort"]')!
        assert.ok(saturnPad && abortPad)

        // Lead nose-cone origin & alert semantics
        assert.ok(saturnPad.querySelector('[data-stage-bot-id="bot-saturn"]'))
        assert.equal(saturnPad.getAttribute('data-pad-alert'), 'hold')
        assert.ok(saturnPad.textContent.includes('T-HOLD'), 'needs_you pad must show T-HOLD semantics')
        assert.equal(abortPad.getAttribute('data-pad-alert'), 'fault')
        assert.ok(abortPad.textContent.includes('FAULT'), 'error pad must show FAULT semantics')

        // Worker 1:1 stage mapping, PR lock, T-HOLD & FAULT
        const stagePr = saturnPad.querySelector('[data-gantry-stage-worker="wk-pr-locked"]')!
        const stageBlocked = saturnPad.querySelector('[data-gantry-stage-worker="wk-hold-block"]')!
        const stageFailed = saturnPad.querySelector('[data-gantry-stage-worker="wk-fault-fail"]')!
        assert.ok(stagePr && stageBlocked && stageFailed, 'All 3 workers must map 1:1 to stages')

        assert.equal(stagePr.getAttribute('data-stage-locked'), '1')
        assert.notEqual(stageBlocked.getAttribute('data-stage-locked'), '1')
        assert.notEqual(stageFailed.getAttribute('data-stage-locked'), '1')

        assert.equal(stageBlocked.getAttribute('data-stage-status'), 'hold')
        assert.ok(stageBlocked.textContent.includes('T-HOLD'))
        assert.equal(stageFailed.getAttribute('data-stage-status'), 'fault')
        assert.ok(stageFailed.textContent.includes('FAULT'))

        // Click nose-cone lead focus -> onFocusBot ONLY
        const leadFocusBtn = saturnPad.querySelector('[data-gantry-lead-focus="bot-saturn"]')
        assert.ok(leadFocusBtn, 'Expected [data-gantry-lead-focus="bot-saturn"]')
        leadFocusBtn!.dispatchClick()
        assert.equal(focusedBots.length, 1)
        assert.equal(focusedBots[0].id, 'bot-saturn')
        assert.equal(openedDetails.length, 0)

        // Click top-beam chats button -> onOpenBotDetail(..., { initialTab: 'chats' }) ONLY
        const chatsBtn = saturnPad.querySelector('[data-gantry-chats-btn="bot-saturn"]')
        assert.ok(chatsBtn)
        chatsBtn!.dispatchClick()
        assert.equal(focusedBots.length, 1, 'Chats click must not trigger onFocusBot')
        assert.deepEqual(openedDetails.at(-1), { botId: 'bot-saturn', initialTab: 'chats' })

        // Click worker stage -> onOpenBotDetail(..., { initialTab: 'tasks' }) ONLY
        stagePr.dispatchClick()
        assert.equal(focusedBots.length, 1, 'Stage click must not trigger onFocusBot')
        assert.deepEqual(openedDetails.at(-1), { botId: 'bot-saturn', initialTab: 'tasks' })
      } finally {
        ctrl.dispose()
      }
    })
  })

  it('3.3 folds 7 mixed-state Workers by priority (blocked/failed -> working -> waiting) to 4 stages + overflow=3, plus 4/5 boundaries', async () => {
    const mod = await loadGantryStageModule()
    assert.equal(mod.GANTRY_MAX_VISIBLE_WORKER_STAGES, 4)

    await withIsolatedGantryDom({ reducedMotion: true }, async ({ host }) => {
      const grp = makeGroup({ id: 'grp-heavy', name: 'Heavy Lift', order: 0 })
      const openedDetails: Array<{ botId: string; initialTab?: 'tasks' | 'chats' }> = []

      const ctrl = new mod.GantryStageController(host as unknown as HTMLElement, {
        populateAvatarSlot: () => {},
        getOpenChatsCount: () => null,
        onFocusBot: () => {},
        onFocusPeerCollab: () => {},
        onOpenBotDetail: (bot, _origin, options) =>
          openedDetails.push({ botId: bot.id, initialTab: options?.initialTab }),
        onOpenBotMenu: () => {},
        prefersReducedMotion: () => true
      })

      try {
        // 7 workers intentionally shuffled (waiting first, working middle, blocked/failed last)
        const sevenWorkers: FleetWorkerNode[] = [
          makeWorker({ id: 'wk-wait-a', state: 'waiting', taskTitle: 'Wait fueling telemetry' }),
          makeWorker({ id: 'wk-wait-b', state: 'waiting', taskTitle: 'Wait weather balloon' }),
          makeWorker({ id: 'wk-work-a', state: 'working', taskTitle: 'Compile flight guidance' }),
          makeWorker({ id: 'wk-wait-c', state: 'waiting', taskTitle: 'Wait range clearance' }),
          makeWorker({ id: 'wk-work-b', state: 'working', taskTitle: 'Verify avionics bus' }),
          makeWorker({ id: 'wk-block-a', state: 'blocked', taskTitle: 'Hold LOX valve approval' }),
          makeWorker({ id: 'wk-fail-a', state: 'failed', taskTitle: 'Cryo sensor CRC fault' })
        ]
        const heavyBot7 = makeBot({
          id: 'bot-heavy',
          name: 'Starship Heavy',
          groupId: 'grp-heavy',
          state: 'running',
          runningWorkerCount: 2,
          workers: sevenWorkers
        })

        ctrl.update({
          groups: [grp],
          bots: [heavyBot7],
          width: 680,
          locale: 'en',
          msg: getMessages('en')
        })

        const pad7 = host.querySelector('[data-gantry-pad="bot-heavy"]')!
        assert.ok(pad7)
        const renderedStages7 = pad7.querySelectorAll('[data-gantry-stage-worker]')
        assert.equal(renderedStages7.length, 4, '7 workers must render strictly 4 primary stages')

        const renderedIds7 = renderedStages7.map((el) => el.getAttribute('data-gantry-stage-worker'))
        assert.deepEqual(
          new Set(renderedIds7),
          new Set(['wk-block-a', 'wk-fail-a', 'wk-work-a', 'wk-work-b']),
          'Top 4 stages must prioritize blocked/failed -> working over waiting'
        )
        const firstTwoSet = new Set(renderedIds7.slice(0, 2))
        assert.deepEqual(
          firstTwoSet,
          new Set(['wk-block-a', 'wk-fail-a']),
          'blocked/failed stages must appear ahead of working stages'
        )

        const overflow7 = pad7.querySelectorAll('[data-gantry-stage-overflow]')
        assert.equal(overflow7.length, 1, '7 workers must fold remaining 3 into 1 overflow pill')
        assert.equal(overflow7[0].getAttribute('data-overflow-count'), '3')
        overflow7[0].dispatchClick()
        assert.deepEqual(openedDetails.at(-1), { botId: 'bot-heavy', initialTab: 'tasks' })

        // Boundary: exactly 4 workers -> 4 stages, 0 overflow pills
        ctrl.update({
          groups: [grp],
          bots: [{ ...heavyBot7, workers: sevenWorkers.slice(0, 4) }],
          width: 680,
          locale: 'en',
          msg: getMessages('en')
        })
        const pad4 = host.querySelector('[data-gantry-pad="bot-heavy"]')!
        assert.equal(pad4.querySelectorAll('[data-gantry-stage-worker]').length, 4)
        assert.equal(
          pad4.querySelectorAll('[data-gantry-stage-overflow]').length,
          0,
          'Exactly 4 workers must render 0 overflow pills'
        )

        // Boundary: 5 workers -> 4 stages + 1 overflow pill with data-overflow-count="1"
        ctrl.update({
          groups: [grp],
          bots: [{ ...heavyBot7, workers: sevenWorkers.slice(0, 5) }],
          width: 680,
          locale: 'en',
          msg: getMessages('en')
        })
        const pad5 = host.querySelector('[data-gantry-pad="bot-heavy"]')!
        assert.equal(pad5.querySelectorAll('[data-gantry-stage-worker]').length, 4)
        const overflow5 = pad5.querySelector('[data-gantry-stage-overflow]')
        assert.ok(overflow5, '5 workers must render 1 overflow pill')
        assert.equal(overflow5!.getAttribute('data-overflow-count'), '1')
      } finally {
        ctrl.dispose()
      }
    })
  })

  it('3.4 anchors cross-pad collab arms (1 primary + N-1 holo with ×N badge) by needs_you/error then earliest updatedAt and dispatches distinct targetChatId', async () => {
    const mod = await loadGantryStageModule()

    await withIsolatedGantryDom({ reducedMotion: true }, async ({ host }) => {
      const grpA = makeGroup({ id: 'grp-pad-a', name: 'Pad Alpha', order: 0 })
      const grpB = makeGroup({ id: 'grp-pad-b', name: 'Pad Beta', order: 1 })
      const grpC = makeGroup({ id: 'grp-pad-c', name: 'Pad Gamma', order: 2 })
      const grpD = makeGroup({ id: 'grp-pad-d', name: 'Pad Delta', order: 3 })

      const collabCalls: Array<{
        helperBotId: string
        targetChatId: string | null | undefined
        topicShort: string | null | undefined
      }> = []

      const ctrl = new mod.GantryStageController(host as unknown as HTMLElement, {
        populateAvatarSlot: () => {},
        getOpenChatsCount: () => null,
        onFocusBot: () => {},
        onFocusPeerCollab: (helperBotId, targetChatId, topicShort) =>
          collabCalls.push({ helperBotId, targetChatId, topicShort }),
        onOpenBotDetail: () => {},
        onOpenBotMenu: () => {},
        prefersReducedMotion: () => true
      })

      try {
        // Rule (a): N=3 where Pad C is LATER but needs_you (beats earlier normal Pad B & Pad D)
        const pB = makePeerCollabPair({
          lead: { id: 'lead-b', name: 'Lead Beta' },
          helper: { id: 'helper-umb', name: 'Umbilical Ops' },
          targetChatId: 'chat-umb-b-101',
          topicShort: 'Fuel pressure check',
          updatedAt: BASE_NOW - 80_000
        })
        const pD = makePeerCollabPair({
          lead: { id: 'lead-d', name: 'Lead Delta' },
          helper: { id: 'helper-umb', name: 'Umbilical Ops' },
          targetChatId: 'chat-umb-d-202',
          topicShort: 'Wind shear scan',
          updatedAt: BASE_NOW - 45_000
        })
        const pC = makePeerCollabPair({
          lead: { id: 'lead-c', name: 'Lead Gamma' },
          helper: { id: 'helper-umb', name: 'Umbilical Ops' },
          targetChatId: 'chat-umb-c-303',
          topicShort: 'Abort gate sign-off',
          updatedAt: BASE_NOW - 5_000
        })

        const helper3 = makeBot({
          id: 'helper-umb',
          name: 'Umbilical Ops',
          groupId: 'grp-pad-a',
          state: 'running',
          peerEdges: [pB.helperInbound, pD.helperInbound, pC.helperInbound]
        })
        const leadB = makeBot({
          id: 'lead-b',
          name: 'Lead Beta',
          groupId: 'grp-pad-b',
          state: 'running',
          peerEdges: [pB.leadOutbound]
        })
        const leadC = makeBot({
          id: 'lead-c',
          name: 'Lead Gamma',
          groupId: 'grp-pad-c',
          state: 'needs_you',
          needsYouCount: 1,
          peerEdges: [pC.leadOutbound]
        })
        const leadD = makeBot({
          id: 'lead-d',
          name: 'Lead Delta',
          groupId: 'grp-pad-d',
          state: 'waiting',
          peerEdges: [pD.leadOutbound]
        })

        ctrl.update({
          groups: [grpA, grpB, grpC, grpD],
          bots: [helper3, leadB, leadC, leadD],
          width: 680,
          locale: 'en',
          msg: getMessages('en')
        })

        const padB = host.querySelector('[data-gantry-pad="lead-b"]')!
        const padC = host.querySelector('[data-gantry-pad="lead-c"]')!
        const padD = host.querySelector('[data-gantry-pad="lead-d"]')!
        assert.ok(padB && padC && padD)

        const primaryInC = padC.querySelector(
          '[data-gantry-arm-bot="helper-umb"][data-arm-kind="primary"]'
        )
        const holoInB = padB.querySelector(
          '[data-gantry-arm-bot="helper-umb"][data-arm-kind="holo"]'
        )
        const holoInD = padD.querySelector(
          '[data-gantry-arm-bot="helper-umb"][data-arm-kind="holo"]'
        )
        assert.ok(primaryInC, 'needs_you Pad C must anchor the 1 physical primary umbilical arm')
        assert.ok(holoInB && holoInD, 'Pads B and D must render holographic telemetry arms')
        assert.equal(
          host.querySelectorAll('[data-gantry-arm-bot="helper-umb"][data-arm-kind="primary"]').length,
          1
        )
        assert.equal(
          host.querySelectorAll('[data-gantry-arm-bot="helper-umb"][data-arm-kind="holo"]').length,
          2
        )
        assert.equal(holoInB!.querySelector('[data-gantry-holo-badge]')?.textContent.trim(), '×3')
        assert.equal(holoInD!.querySelector('[data-gantry-holo-badge]')?.textContent.trim(), '×3')

        // Click each arm -> must dispatch each arm's distinct targetChatId
        primaryInC!.dispatchClick()
        holoInB!.dispatchClick()
        holoInD!.dispatchClick()
        assert.deepEqual(
          collabCalls.map((c) => [c.helperBotId, c.targetChatId]),
          [
            ['helper-umb', 'chat-umb-c-303'],
            ['helper-umb', 'chat-umb-b-101'],
            ['helper-umb', 'chat-umb-d-202']
          ]
        )

        // Rule (b): N=2 with both normal working/waiting -> earliest updatedAt (Pad B) wins primary
        const helper2 = makeBot({
          ...helper3,
          peerEdges: [pD.helperInbound, pB.helperInbound]
        })
        ctrl.update({
          groups: [grpA, grpB, grpD],
          bots: [helper2, leadB, leadD],
          width: 680,
          locale: 'en',
          msg: getMessages('en')
        })

        const padB2 = host.querySelector('[data-gantry-pad="lead-b"]')!
        const padD2 = host.querySelector('[data-gantry-pad="lead-d"]')!
        assert.equal(
          padB2.querySelectorAll('[data-gantry-arm-bot="helper-umb"][data-arm-kind="primary"]')
            .length,
          1,
          'Among normal states, earliest updatedAt (Pad B) must anchor primary arm'
        )
        const holoD2 = padD2.querySelector(
          '[data-gantry-arm-bot="helper-umb"][data-arm-kind="holo"]'
        )
        assert.ok(holoD2, 'Later normal Pad D must render holo arm')
        assert.equal(holoD2!.querySelector('[data-gantry-holo-badge]')?.textContent.trim(), '×2')

        // Boundary N=1: single collab -> 1 primary, 0 holo, 0 holo badge, no ×1 text
        const helper1 = makeBot({ ...helper3, peerEdges: [pB.helperInbound] })
        ctrl.update({
          groups: [grpA, grpB],
          bots: [helper1, leadB],
          width: 680,
          locale: 'en',
          msg: getMessages('en')
        })
        assert.equal(
          host.querySelectorAll('[data-gantry-arm-bot="helper-umb"][data-arm-kind="primary"]').length,
          1
        )
        assert.equal(
          host.querySelectorAll('[data-gantry-arm-bot="helper-umb"][data-arm-kind="holo"]').length,
          0
        )
        assert.equal(host.querySelectorAll('[data-gantry-holo-badge]').length, 0)
        assert.equal(host.textContent.includes('×1'), false)
      } finally {
        ctrl.dispose()
      }
    })
  })

  it('3.5 implements Owner Q3: auto-ignites just_finished liftoff once (<=1800ms -> orbit badge + 0 rAF), deduplicates same justFinishedAt, and skips rAF in reduced motion', async () => {
    const mod = await loadGantryStageModule()
    const grp = makeGroup({ id: 'grp-launch', name: 'Launch Control', order: 0 })
    const botRunning = makeBot({
      id: 'bot-liftoff',
      name: 'Apollo 11',
      groupId: 'grp-launch',
      state: 'running',
      runningWorkerCount: 1,
      workers: [makeWorker({ id: 'wk-apollo-1' })]
    })
    const finishedTs = BASE_NOW + 500
    const botFinished = makeBot({
      id: 'bot-liftoff',
      name: 'Apollo 11',
      groupId: 'grp-launch',
      state: 'just_finished',
      justFinishedAt: finishedTs,
      runningWorkerCount: 0,
      workers: []
    })

    // 1. Standard motion: auto-ignition triggers rAF, converges <= 1800ms to [data-gantry-orbit="1"] + 0 rAF, deduplicates same justFinishedAt
    await withIsolatedGantryDom({ hidden: false, reducedMotion: false }, async ({
      host,
      rafQueue,
      getScheduledRafCount,
      stepRaf
    }) => {
      const ctrl = new mod.GantryStageController(host as unknown as HTMLElement, {
        populateAvatarSlot: () => {},
        getOpenChatsCount: () => null,
        onFocusBot: () => {},
        onFocusPeerCollab: () => {},
        onOpenBotDetail: () => {},
        onOpenBotMenu: () => {},
        prefersReducedMotion: () => false
      })

      try {
        ctrl.update({
          groups: [grp],
          bots: [botRunning],
          width: 680,
          locale: 'en',
          msg: getMessages('en')
        })
        assert.equal(
          host.querySelector('[data-gantry-pad="bot-liftoff"] [data-gantry-orbit="1"]'),
          null
        )

        const rafBeforeLiftoff = getScheduledRafCount()
        ctrl.update({
          groups: [grp],
          bots: [botFinished],
          width: 680,
          locale: 'en',
          msg: getMessages('en')
        })

        assert.ok(
          getScheduledRafCount() > rafBeforeLiftoff,
          'Entering just_finished with new justFinishedAt must trigger liftoff rAF'
        )

        // Advance <= 1800ms after first rAF frame across deterministic frames
        for (const dt of [16, 200, 400, 600, 600]) {
          stepRaf(dt)
        }
        assert.equal(
          rafQueue.length,
          0,
          'Liftoff must converge within <= 1800ms and stop scheduling new rAF'
        )
        assert.ok(
          host.querySelector('[data-gantry-pad="bot-liftoff"] [data-gantry-orbit="1"]'),
          'Completed liftoff must display orbit badge [data-gantry-orbit="1"]'
        )

        // Deduplication: repeated update() with SAME justFinishedAt must schedule 0 new rAF
        const rafAfterConverged = getScheduledRafCount()
        ctrl.update({
          groups: [grp],
          bots: [{ ...botFinished }],
          width: 680,
          locale: 'en',
          msg: getMessages('en')
        })
        ctrl.update({
          groups: [grp],
          bots: [{ ...botFinished }],
          width: 680,
          locale: 'en',
          msg: getMessages('en')
        })
        assert.equal(
          getScheduledRafCount(),
          rafAfterConverged,
          'Repeated updates with identical justFinishedAt must NOT re-ignite or schedule new rAF'
        )
        assert.equal(rafQueue.length, 0)
        assert.ok(
          host.querySelector('[data-gantry-pad="bot-liftoff"] [data-gantry-orbit="1"]'),
          'Orbit badge must remain visible across duplicate updates'
        )
      } finally {
        ctrl.dispose()
      }
    })

    // 2. Reduced motion: 0 liftoff rAF, immediate [data-gantry-orbit="1"]
    await withIsolatedGantryDom({ hidden: false, reducedMotion: true }, async ({
      host,
      rafQueue,
      getScheduledRafCount
    }) => {
      const ctrl = new mod.GantryStageController(host as unknown as HTMLElement, {
        populateAvatarSlot: () => {},
        getOpenChatsCount: () => null,
        onFocusBot: () => {},
        onFocusPeerCollab: () => {},
        onOpenBotDetail: () => {},
        onOpenBotMenu: () => {},
        prefersReducedMotion: () => true
      })

      try {
        ctrl.update({
          groups: [grp],
          bots: [botRunning],
          width: 680,
          locale: 'en',
          msg: getMessages('en')
        })
        ctrl.update({
          groups: [grp],
          bots: [botFinished],
          width: 680,
          locale: 'en',
          msg: getMessages('en')
        })
        assert.equal(
          getScheduledRafCount(),
          0,
          'prefersReducedMotion() === true must skip liftoff rAF (0 scheduled)'
        )
        assert.equal(rafQueue.length, 0)
        assert.ok(
          host.querySelector('[data-gantry-pad="bot-liftoff"] [data-gantry-orbit="1"]'),
          'Reduced motion must immediately display [data-gantry-orbit="1"]'
        )
      } finally {
        ctrl.dispose()
      }
    })
  })
})

// ============================================================================
// Module 4: Static-First 0-rAF, VRAM Cap, Security, CSS & 11-Locale Red Lines
// ============================================================================

describe('Module 4: Static-First 0-rAF, VRAM Cap, Security, CSS & 11-Locale Red Lines', () => {
  it('4.1 maintains 0-rAF steady state over >2s / 10 frames and converges finite transitions (drag inertia & <=1.0s worker hoist flash) back to 0 rAF', async () => {
    const mod = await loadGantryStageModule()

    await withIsolatedGantryDom({ hidden: false, reducedMotion: false }, async ({
      host,
      docListeners,
      winListeners,
      rafQueue,
      getScheduledRafCount,
      advanceClockMs,
      stepRaf
    }) => {
      const grp = makeGroup({ id: 'grp-launch', name: 'Launch Control', order: 0 })
      const wk1 = makeWorker({ id: 'wk-steady-1', taskTitle: 'Static preflight check' })
      const botSteady = makeBot({
        id: 'bot-steady',
        name: 'Atlas V',
        groupId: 'grp-launch',
        state: 'running',
        runningWorkerCount: 1,
        workers: [wk1]
      })

      const ctrl = new mod.GantryStageController(host as unknown as HTMLElement, {
        populateAvatarSlot: () => {},
        getOpenChatsCount: () => null,
        onFocusBot: () => {},
        onFocusPeerCollab: () => {},
        onOpenBotDetail: () => {},
        onOpenBotMenu: () => {},
        prefersReducedMotion: () => false
      })

      try {
        // 1. Static assembly steady state: 0 rAF across 10 frame intervals (>2.5s)
        ctrl.update({
          groups: [grp],
          bots: [botSteady],
          width: 680,
          locale: 'en',
          msg: getMessages('en')
        })
        assert.equal(getScheduledRafCount(), 0, 'Static assembly initial render must schedule 0 rAF')

        for (let i = 0; i < 10; i += 1) {
          stepRaf(250)
        }
        assert.equal(
          getScheduledRafCount(),
          0,
          'Static assembly must schedule 0 extra rAF across 10 frames (>2.5s)'
        )
        assert.equal(rafQueue.length, 0)

        // 2. Finite transition A: New worker hoist flash (<= 1.0s) starts rAF and converges to 0
        const wk2 = makeWorker({ id: 'wk-hoist-new', taskTitle: 'Hoist upper stage' })
        const rafBeforeHoist = getScheduledRafCount()
        ctrl.update({
          groups: [grp],
          bots: [{ ...botSteady, runningWorkerCount: 2, workers: [wk1, wk2] }],
          width: 680,
          locale: 'en',
          msg: getMessages('en')
        })
        assert.ok(
          getScheduledRafCount() > rafBeforeHoist,
          'Adding a new worker must trigger finite hoist flash rAF'
        )
        for (const dt of [16, 200, 300, 300, 200]) {
          stepRaf(dt)
        }
        assert.equal(
          rafQueue.length,
          0,
          'New worker hoist flash must converge within <= 1.0s and stop scheduling rAF'
        )
        const rafAfterHoist = getScheduledRafCount()
        stepRaf(500)
        assert.equal(getScheduledRafCount(), rafAfterHoist)

        // 3. Finite transition B: 3D drag rotation inertia starts rAF and converges to 0
        const padCanvas = host.querySelector('[data-gantry-pad="bot-steady"] canvas')
        assert.ok(padCanvas, 'Expected <canvas> inside active gantry pad')

        const rafBeforeDrag = getScheduledRafCount()
        padCanvas!.dispatchEventWithBubble(
          'pointerdown',
          { pointerId: 1, button: 0, clientX: 100, clientY: 120 },
          docListeners,
          winListeners
        )
        advanceClockMs(16)
        padCanvas!.dispatchEventWithBubble(
          'pointermove',
          { pointerId: 1, button: 0, clientX: 190, clientY: 120 },
          docListeners,
          winListeners
        )
        advanceClockMs(16)
        padCanvas!.dispatchEventWithBubble(
          'pointerup',
          { pointerId: 1, button: 0, clientX: 190, clientY: 120 },
          docListeners,
          winListeners
        )
        assert.ok(
          getScheduledRafCount() > rafBeforeDrag,
          '3D drag rotation release must schedule inertia rAF'
        )
        for (let frame = 0; frame < 90 && rafQueue.length > 0; frame += 1) {
          stepRaf(32)
        }
        assert.equal(
          rafQueue.length,
          0,
          '3D drag rotation inertia must damp to rest and stop scheduling new rAF'
        )
        const rafAfterDrag = getScheduledRafCount()
        stepRaf(500)
        assert.equal(getScheduledRafCount(), rafAfterDrag)
      } finally {
        ctrl.dispose()
      }
    })
  })

  it('4.2 enforces GANTRY_MAX_LIVE_CANVASES===6 across 10 active pads and zeros all canvases + cancels rAF on setHidden(true), visibilitychange, and dispose()', async () => {
    const mod = await loadGantryStageModule()
    assert.equal(mod.GANTRY_MAX_LIVE_CANVASES, 6)

    await withIsolatedGantryDom({ hidden: false, reducedMotion: false }, async ({
      host,
      rafQueue,
      setHidden,
      getCancelledRafCount
    }) => {
      const grp = makeGroup({ id: 'grp-mega', name: 'Mega Launch Complex', order: 0 })
      const tenActiveBots: FleetBotNode[] = Array.from({ length: 10 }, (_, idx) =>
        makeBot({
          id: `bot-pad-${idx + 1}`,
          name: `Launcher ${idx + 1}`,
          groupId: 'grp-mega',
          state: idx === 0 ? 'needs_you' : 'running',
          needsYouCount: idx === 0 ? 1 : 0,
          runningWorkerCount: 1,
          workers: [makeWorker({ id: `wk-pad-${idx + 1}`, taskTitle: `Booster ${idx + 1}` })]
        })
      )

      const ctrl = new mod.GantryStageController(host as unknown as HTMLElement, {
        populateAvatarSlot: () => {},
        getOpenChatsCount: () => null,
        onFocusBot: () => {},
        onFocusPeerCollab: () => {},
        onOpenBotDetail: () => {},
        onOpenBotMenu: () => {},
        prefersReducedMotion: () => false
      })

      try {
        ctrl.update({
          groups: [grp],
          bots: tenActiveBots,
          width: 720,
          locale: 'en',
          msg: getMessages('en')
        })

        assert.equal(
          host.querySelectorAll('[data-gantry-pad]').length,
          10,
          'All 10 active bots must render launch pad shells'
        )
        const canvases10 = getAllCanvases(host)
        const liveCount = countLiveCanvases(canvases10)
        assert.ok(
          liveCount >= 1 && liveCount <= 6,
          `Expected 1..6 live canvases across 10 active pads (hard cap ${mod.GANTRY_MAX_LIVE_CANVASES}), got ${liveCount}`
        )

        // Start a liftoff rAF so we can verify cancelAnimationFrame on hide
        const botsWithLiftoff = tenActiveBots.map((b, idx) =>
          idx === 1
            ? { ...b, state: 'just_finished' as const, justFinishedAt: BASE_NOW + 999, workers: [] }
            : b
        )
        ctrl.update({
          groups: [grp],
          bots: botsWithLiftoff,
          width: 720,
          locale: 'en',
          msg: getMessages('en')
        })
        assert.ok(rafQueue.length >= 1, 'Expected active rAF before hiding')

        // Hide via document.hidden + visibilitychange and setHidden(true)
        const trackedBeforeHide = getAllCanvases(host)
        const cancelBeforeHide = getCancelledRafCount()
        setHidden(true)
        ctrl.setHidden(true)

        assert.ok(
          getCancelledRafCount() > cancelBeforeHide,
          'Hiding gantry stage must call cancelAnimationFrame'
        )
        assert.equal(rafQueue.length, 0)
        for (const c of trackedBeforeHide) {
          assert.equal(c.width, 0, 'Hidden gantry canvas width must be 0')
          assert.equal(c.height, 0, 'Hidden gantry canvas height must be 0')
        }

        // Unhide, restore live canvases, trigger new hoist rAF, then verify dispose()
        setHidden(false)
        ctrl.setHidden(false)
        const botsWithNewWorker = botsWithLiftoff.map((b, idx) =>
          idx === 2
            ? {
                ...b,
                workers: [
                  ...b.workers,
                  makeWorker({ id: 'wk-dispose-check', taskTitle: 'Dispose test hoist' })
                ]
              }
            : b
        )
        ctrl.update({
          groups: [grp],
          bots: botsWithNewWorker,
          width: 720,
          locale: 'en',
          msg: getMessages('en')
        })
        const trackedBeforeDispose = getAllCanvases(host)
        assert.ok(
          countLiveCanvases(trackedBeforeDispose) >= 1,
          'Unhiding gantry stage must restore live canvas backing store'
        )
        assert.ok(rafQueue.length >= 1, 'Expected active rAF before dispose')

        const cancelBeforeDispose = getCancelledRafCount()
        ctrl.dispose()
        assert.ok(
          getCancelledRafCount() > cancelBeforeDispose,
          'dispose() must call cancelAnimationFrame'
        )
        assert.equal(rafQueue.length, 0)
        for (const c of trackedBeforeDispose) {
          assert.equal(c.width, 0, 'Disposed gantry canvas width must be 0')
          assert.equal(c.height, 0, 'Disposed gantry canvas height must be 0')
        }
      } finally {
        ctrl.dispose()
      }
    })
  })

  it('4.3 enforces Security Red Line: 0 innerHTML/outerHTML/insertAdjacentHTML in gantry-stage.ts and safe textContent XSS rendering', async () => {
    assert.ok(
      fs.existsSync(GANTRY_STAGE_FILE),
      'Security scan requires src/panel/gantry-stage.ts to exist'
    )
    const codeOnly = stripJsComments(fs.readFileSync(GANTRY_STAGE_FILE, 'utf8'))
    assert.equal(
      /\b(?:innerHTML|outerHTML|insertAdjacentHTML)\b/.test(codeOnly),
      false,
      'src/panel/gantry-stage.ts must contain 0 innerHTML / outerHTML / insertAdjacentHTML calls'
    )

    const mod = await loadGantryStageModule()
    await withIsolatedGantryDom({ reducedMotion: true }, async ({ host }) => {
      const maliciousBotName = '<img src=x onerror=alert(1)>'
      const maliciousTaskTitle = '<script>alert(1)</script>'

      const grp = makeGroup({ id: 'grp-xss', name: 'Security Pad', order: 0 })
      const bot = makeBot({
        id: 'bot-xss-gantry',
        name: maliciousBotName,
        groupId: 'grp-xss',
        state: 'running',
        runningWorkerCount: 1,
        workers: [makeWorker({ id: 'wk-xss-1', taskTitle: maliciousTaskTitle })]
      })

      const ctrl = new mod.GantryStageController(host as unknown as HTMLElement, {
        populateAvatarSlot: () => {},
        getOpenChatsCount: () => 2,
        onFocusBot: () => {},
        onFocusPeerCollab: () => {},
        onOpenBotDetail: () => {},
        onOpenBotMenu: () => {},
        prefersReducedMotion: () => true
      })

      try {
        ctrl.update({
          groups: [grp],
          bots: [bot],
          width: 680,
          locale: 'en',
          msg: getMessages('en')
        })

        assert.equal(host.walk((n) => n.tagName === 'SCRIPT').length, 0, 'Must inject 0 <script> nodes')
        assert.equal(
          host.walk((n) => n.tagName === 'IMG' && n.hasAttribute('onerror')).length,
          0,
          'Must inject 0 <img onerror> nodes'
        )
        assert.ok(
          host.textContent.includes(maliciousBotName),
          'Malicious bot name must be rendered verbatim via safe textContent'
        )
        assert.ok(
          host.textContent.includes(maliciousTaskTitle),
          'Malicious worker taskTitle must be rendered verbatim via safe textContent'
        )
      } finally {
        ctrl.dispose()
      }
    })
  })

  it('4.4 enforces CSS Red Line: gantry-stage.css exists, is linked in src/panel/index.html, has 0 backdrop-filter and 0 transition: all, and preserves styles.css budget', () => {
    assert.ok(
      fs.existsSync(GANTRY_STAGE_CSS_FILE),
      'Missing required stylesheet src/panel/gantry-stage.css'
    )
    const rawGantryCss = fs.readFileSync(GANTRY_STAGE_CSS_FILE, 'utf8')
    assert.ok(rawGantryCss.trim().length > 0, 'src/panel/gantry-stage.css must be non-empty')

    const indexHtml = fs.readFileSync(PANEL_INDEX_HTML_FILE, 'utf8')
    const hasGantryLink =
      /<link\b[^>]*rel=["']stylesheet["'][^>]*href=["'](?:\.\/)?gantry-stage\.css["'][^>]*>/i.test(
        indexHtml
      ) ||
      /<link\b[^>]*href=["'](?:\.\/)?gantry-stage\.css["'][^>]*rel=["']stylesheet["'][^>]*>/i.test(
        indexHtml
      )
    assert.ok(
      hasGantryLink,
      'src/panel/index.html must link ./gantry-stage.css (mirroring ./office-stage.css)'
    )

    const cleanGantryCss = rawGantryCss.replace(/\/\*[\s\S]*?\*\//g, '')
    assert.equal(
      /(?:-webkit-)?backdrop-filter\s*:/i.test(cleanGantryCss),
      false,
      'CSS Red Line: gantry-stage.css must contain 0 backdrop-filter / -webkit-backdrop-filter declarations'
    )
    assert.equal(
      /\btransition(?:-property)?\s*:\s*[^;{}]*\ball\b/i.test(cleanGantryCss),
      false,
      'CSS Red Line: gantry-stage.css must contain 0 transition: all declarations'
    )

    // Preserve styles.css Liquid Glass budget
    const mainCssClean = fs
      .readFileSync(PANEL_STYLES_CSS_FILE, 'utf8')
      .replace(/\/\*[\s\S]*?\*\//g, '')
    let mainStandardBackdrop = 0
    let mainTotalBackdrop = 0
    for (const match of mainCssClean.matchAll(
      /(?:^|[;\s])(-webkit-)?backdrop-filter\s*:\s*([^;!}]+)/gi
    )) {
      if (match[2].trim().toLowerCase() === 'none') continue
      mainTotalBackdrop += 1
      if (!match[1]) mainStandardBackdrop += 1
    }
    assert.ok(
      mainStandardBackdrop <= 8 && mainTotalBackdrop <= 14,
      `styles.css Liquid Glass budget exceeded: standard=${mainStandardBackdrop}, total=${mainTotalBackdrop}`
    )
  })

  it('4.5 enforces 11-locale parity and non-empty values for all PR-B gantry i18n keys', () => {
    assert.equal(SUPPORTED_LOCALES.length, 11)
    const enRecord = MESSAGES.en as unknown as Record<string, unknown>

    for (const key of REQUIRED_PR_B_I18N_STRING_KEYS) {
      assert.ok(
        Object.prototype.hasOwnProperty.call(enRecord, key),
        `Missing required PR-B i18n string key "${key}" in en locale`
      )
    }
    for (const key of REQUIRED_PR_B_I18N_FN_KEYS) {
      assert.ok(
        Object.prototype.hasOwnProperty.call(enRecord, key),
        `Missing required PR-B i18n function key "${key}" in en locale`
      )
    }

    const enKeys = Object.keys(MESSAGES.en).sort()
    for (const locale of SUPPORTED_LOCALES) {
      const bundle = MESSAGES[locale] as unknown as Record<string, unknown>
      assert.deepEqual(
        Object.keys(bundle).sort(),
        enKeys,
        `11-locale key parity mismatch for ${locale}`
      )

      for (const key of REQUIRED_PR_B_I18N_STRING_KEYS) {
        const val = bundle[key]
        assert.equal(typeof val, 'string', `${locale}.${key} must be a string`)
        assert.ok((val as string).trim().length > 0, `${locale}.${key} must be non-empty`)
      }

      for (const key of REQUIRED_PR_B_I18N_FN_KEYS) {
        const fn = bundle[key]
        assert.equal(typeof fn, 'function', `${locale}.${key} must be a function`)
        const rendered = (fn as (count: number) => string)(3)
        assert.equal(typeof rendered, 'string', `${locale}.${key} must return a string`)
        assert.ok(rendered.trim().length > 0, `${locale}.${key} returned empty string`)
        assert.ok(
          rendered.includes('3'),
          `${locale}.${key} output "${rendered}" must include count "3"`
        )
      }
    }
  })
})
