import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { after, before, describe, it } from 'node:test'
import type { OrcaWorkerApi, PluginEventName, PluginEvents } from 'orca/worker'
import {
  parseOrchestrationWorkersPayload,
  parseWorktreePsPayload
} from './orca-cli.ts'
import { CardDetailController } from './panel/card-detail.ts'
import { getMessages } from './panel/i18n.ts'
import { UnifiedFlowStageController } from './panel/unified-flow-stage.ts'
import type {
  FleetBotDetail,
  FleetBotNode,
  FleetKanbanDataResponse,
  FleetSnapshot,
  FleetStateHistoryResponse,
  FleetWorkerNode,
  FocusResult
} from './protocol.ts'
import { FleetEngine } from './worker.ts'

// ---------------------------------------------------------------------------
// Minimal Mock Orca Host API
// ---------------------------------------------------------------------------

function createMockOrca(options: {
  workspaces?: Array<Record<string, unknown>>
  agentsByWs?: Record<string, Array<Record<string, unknown>>>
  hostHandler?: (method: string, params: unknown) => Promise<unknown>
}) {
  const storageMap = new Map<string, unknown>()
  const rpcHandlers = new Map<string, (input: unknown, ctx: unknown) => unknown>()
  const eventHandlers = new Map<string, Array<(ev: unknown) => void>>()
  const hostCalls: Array<{ method: string; params: unknown }> = []
  const logs: string[] = []
  let workspaces = options.workspaces ?? []
  const agentsByWs = options.agentsByWs ?? {}

  const orca = {
    api: { major: 1, minor: 10 },
    grantedCapabilities: ['workspace:read', 'workspace:write', 'agent:read', 'storage:own'],
    log(msg: string) {
      logs.push(msg)
    },
    commands: { register: () => ({ dispose() {} }) },
    hooks: { on: () => ({ dispose() {} }) },
    events: {
      on(name: PluginEventName, fn: (ev: unknown) => void) {
        const list = eventHandlers.get(name) ?? []
        list.push(fn)
        eventHandlers.set(name, list)
        return { dispose() {} }
      }
    },
    panels: {
      handle(name: string, handler: (input: unknown, ctx: unknown) => unknown) {
        rpcHandlers.set(name, handler)
        return { dispose() {} }
      },
      post() {}
    },
    storage: {
      async get(key: string) {
        return (storageMap.get(key) ?? null) as never
      },
      async set(key: string, value: unknown) {
        storageMap.set(key, value)
      },
      async delete(key: string) {
        storageMap.delete(key)
      },
      async keys() {
        return [...storageMap.keys()]
      },
      onDidChange: () => ({ dispose() {} })
    },
    settings: {
      async get() {
        return {}
      },
      async set() {},
      onDidChange: () => ({ dispose() {} })
    },
    secrets: {
      async get() {
        return null
      },
      async set() {},
      async delete() {}
    },
    host: {
      has: () => true,
      async call(method: string, params?: unknown) {
        hostCalls.push({ method, params })
        if (options.hostHandler) {
          const custom = await options.hostHandler(method, params)
          if (custom !== undefined) return custom
        }
        if (method === 'workspace.list') {
          return { workspaces, truncated: false }
        }
        if (method === 'agents.list') {
          const wsId = (params as { workspaceId?: string } | undefined)?.workspaceId ?? ''
          return { agents: agentsByWs[wsId] ?? [] }
        }
        if (method === 'workspace.open') {
          return { opened: true }
        }
        if (method === 'terminal.focus') {
          return { focused: true }
        }
        return {}
      }
    }
  }

  const callRpc = async <T = unknown>(name: string, input?: unknown): Promise<T> => {
    const h = rpcHandlers.get(name)
    assert.ok(h, `RPC handler ${name} not registered`)
    return (await h(input, {
      panel: { id: 'panel-1', surface: 'panel', contributionId: 'fleet' },
      signal: new AbortController().signal
    })) as T
  }

  const emit = <K extends PluginEventName>(name: K, payload: PluginEvents[K]) => {
    for (const fn of eventHandlers.get(name) ?? []) {
      fn(payload)
    }
  }

  return {
    orca: orca as unknown as OrcaWorkerApi,
    hostCalls,
    logs,
    callRpc,
    emit,
    setWorkspaces(next: Array<Record<string, unknown>>) {
      workspaces = next
    }
  }
}

// ---------------------------------------------------------------------------
// Minimal DOM Shim for UI Alignment Tests (Task List + Detail Drawer)
// ---------------------------------------------------------------------------

class MiniClassList {
  private readonly set = new Set<string>()
  private readonly onChange: () => void
  constructor(onChange: () => void) {
    this.onChange = onChange
  }
  add(...tokens: string[]) {
    for (const t of tokens) if (t) this.set.add(t)
    this.onChange()
  }
  remove(...tokens: string[]) {
    for (const t of tokens) this.set.delete(t)
    this.onChange()
  }
  contains(token: string) {
    return this.set.has(token)
  }
  toggle(token: string, force?: boolean) {
    if (force === undefined) {
      if (this.set.has(token)) this.set.delete(token)
      else this.set.add(token)
    } else if (force) {
      this.set.add(token)
    } else {
      this.set.delete(token)
    }
    this.onChange()
    return this.set.has(token)
  }
  toString() {
    return [...this.set].join(' ')
  }
  resetFromString(val: string) {
    this.set.clear()
    for (const tok of val.split(/\s+/)) if (tok) this.set.add(tok)
  }
}

class MiniEl {
  tagName: string
  children: MiniEl[] = []
  parentElement: MiniEl | null = null
  style: Record<string, unknown> = {
    setProperty(k: string, v: string) {
      this[k] = v
    },
    removeProperty(k: string) {
      delete this[k]
    }
  }
  dataset: Record<string, string> = {}
  attrs = new Map<string, string>()
  listeners = new Map<string, Array<(e: unknown) => void>>()
  type = ''
  title = ''
  tabIndex = -1
  value = ''
  disabled = false
  scrollTop = 0
  offsetWidth = 360
  private _text = ''
  classList: MiniClassList

  constructor(tagName: string) {
    this.tagName = tagName.toUpperCase()
    this.classList = new MiniClassList(() => {})
  }

  get className(): string {
    return this.classList.toString()
  }
  set className(v: string) {
    this.classList.resetFromString(v)
  }
  get textContent(): string {
    if (this.children.length === 0) return this._text
    return this._text + this.children.map((c) => c.textContent).join('')
  }
  set textContent(v: string) {
    this._text = String(v ?? '')
    this.children = []
  }
  get innerHTML(): string {
    return this.textContent
  }
  set innerHTML(v: string) {
    this._text = String(v ?? '')
    this.children = []
  }
  appendChild(child: MiniEl): MiniEl {
    if (child.tagName === '#FRAGMENT') {
      for (const grand of [...child.children]) {
        this.appendChild(grand)
      }
      return child
    }
    if (child.parentElement) {
      const idx = child.parentElement.children.indexOf(child)
      if (idx >= 0) child.parentElement.children.splice(idx, 1)
    }
    child.parentElement = this
    this.children.push(child)
    return child
  }
  replaceChildren(...nodes: MiniEl[]): void {
    for (const c of this.children) c.parentElement = null
    this.children = []
    this._text = ''
    for (const n of nodes) this.appendChild(n)
  }
  remove(): void {
    if (!this.parentElement) return
    const idx = this.parentElement.children.indexOf(this)
    if (idx >= 0) this.parentElement.children.splice(idx, 1)
    this.parentElement = null
  }
  setAttribute(k: string, v: string): void {
    this.attrs.set(k, String(v))
    if (k.startsWith('data-')) {
      const camel = k
        .slice(5)
        .replace(/-([a-z])/g, (_, ch: string) => ch.toUpperCase())
      this.dataset[camel] = String(v)
    }
  }
  getAttribute(k: string): string | null {
    if (k === 'class') return this.className
    if (this.attrs.has(k)) return this.attrs.get(k) ?? null
    if (k.startsWith('data-')) {
      const camel = k
        .slice(5)
        .replace(/-([a-z])/g, (_, ch: string) => ch.toUpperCase())
      return this.dataset[camel] ?? null
    }
    return null
  }
  removeAttribute(k: string): void {
    this.attrs.delete(k)
  }
  addEventListener(type: string, fn: (e: unknown) => void): void {
    const arr = this.listeners.get(type) ?? []
    arr.push(fn)
    this.listeners.set(type, arr)
  }
  removeEventListener(type: string, fn: (e: unknown) => void): void {
    const arr = this.listeners.get(type)
    if (!arr) return
    const idx = arr.indexOf(fn)
    if (idx >= 0) arr.splice(idx, 1)
  }
  focus(): void {}
  contains(node: MiniEl | null): boolean {
    let cur = node
    while (cur) {
      if (cur === this) return true
      cur = cur.parentElement
    }
    return false
  }
  getBoundingClientRect() {
    return { left: 0, top: 0, width: 640, height: 480, right: 640, bottom: 480 }
  }
  matchesSelector(sel: string): boolean {
    const trimmed = sel.trim()
    if (trimmed.includes(',')) {
      return trimmed.split(',').some((part) => this.matchesSelector(part))
    }
    if (trimmed.startsWith('.')) {
      const cls = trimmed.slice(1)
      return this.classList.contains(cls)
    }
    const attrEq = /^\[([a-zA-Z0-9_-]+)="([^"]*)"\]$/.exec(trimmed)
    if (attrEq) {
      return this.getAttribute(attrEq[1]) === attrEq[2]
    }
    const attrOnly = /^\[([a-zA-Z0-9_-]+)\]$/.exec(trimmed)
    if (attrOnly) {
      return this.getAttribute(attrOnly[1]) !== null
    }
    return this.tagName.toLowerCase() === trimmed.toLowerCase()
  }
  closest(sel: string): MiniEl | null {
    let cur: MiniEl | null = this
    while (cur) {
      if (cur.matchesSelector(sel)) return cur
      cur = cur.parentElement
    }
    return null
  }
  querySelectorAll(sel: string): MiniEl[] {
    const out: MiniEl[] = []
    const walk = (node: MiniEl) => {
      for (const c of node.children) {
        if (c.matchesSelector(sel)) out.push(c)
        walk(c)
      }
    }
    walk(this)
    return out
  }
  querySelector(sel: string): MiniEl | null {
    return this.querySelectorAll(sel)[0] ?? null
  }
  click(): void {
    let stopped = false
    const ev = {
      target: this,
      currentTarget: this,
      stopPropagation() {
        stopped = true
      },
      preventDefault() {}
    }
    let cur: MiniEl | null = this
    while (cur && !stopped) {
      for (const fn of cur.listeners.get('click') ?? []) {
        fn(ev)
      }
      cur = cur.parentElement
    }
  }
}

function installMiniDom() {
  const prevDoc = (globalThis as Record<string, unknown>).document
  const prevWin = (globalThis as Record<string, unknown>).window
  const prevRaf = (globalThis as Record<string, unknown>).requestAnimationFrame
  const prevHtmlEl = (globalThis as Record<string, unknown>).HTMLElement
  const docListeners = new Map<string, Array<(e: unknown) => void>>()

  const body = new MiniEl('body')
  const doc = {
    body,
    documentElement: new MiniEl('html'),
    activeElement: null,
    createElement: (tag: string) => new MiniEl(tag),
    createElementNS: (_ns: string, tag: string) => new MiniEl(tag),
    createDocumentFragment: () => new MiniEl('#fragment'),
    createTextNode: (txt: string) => {
      const n = new MiniEl('#text')
      n.textContent = txt
      return n
    },
    addEventListener(type: string, fn: (e: unknown) => void) {
      const arr = docListeners.get(type) ?? []
      arr.push(fn)
      docListeners.set(type, arr)
    },
    removeEventListener(type: string, fn: (e: unknown) => void) {
      const arr = docListeners.get(type)
      if (!arr) return
      const idx = arr.indexOf(fn)
      if (idx >= 0) arr.splice(idx, 1)
    }
  }

  const win = {
    innerWidth: 960,
    innerHeight: 720,
    getSelection: () => ({ toString: () => '' }),
    matchMedia: () => ({ matches: false }),
    addEventListener() {},
    removeEventListener() {}
  }

  ;(globalThis as Record<string, unknown>).document = doc
  ;(globalThis as Record<string, unknown>).window = win
  ;(globalThis as Record<string, unknown>).HTMLElement = MiniEl
  ;(globalThis as Record<string, unknown>).requestAnimationFrame = (cb: () => void) => {
    cb()
    return 1
  }

  return {
    restore() {
      ;(globalThis as Record<string, unknown>).document = prevDoc
      ;(globalThis as Record<string, unknown>).window = prevWin
      ;(globalThis as Record<string, unknown>).HTMLElement = prevHtmlEl
      ;(globalThis as Record<string, unknown>).requestAnimationFrame = prevRaf
    }
  }
}

async function flushMicrotasks(): Promise<void> {
  await new Promise((r) => setTimeout(r, 15))
}

// ---------------------------------------------------------------------------
// Test Suite: A1 (dispatch-keyed workers) & A2 (Bot Home chat jump fallback)
// ---------------------------------------------------------------------------

describe('Bot Fleet Jump Precision: A1 (dispatch-keyed multi-worker same worktree) & A2 (Bot Home chat fallback)', () => {
  let tmpDir = ''
  let botPath = ''

  before(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'bf-jump-prec-'))
    botPath = fs.realpathSync(fs.mkdtempSync(path.join(tmpDir, 'ut-dev-')))
    fs.writeFileSync(
      path.join(botPath, 'bot.json'),
      JSON.stringify({
        id: 'bot-ut-dev',
        name: 'UT Developer',
        agent: 'antigravity'
      })
    )
  })

  after(() => {
    if (tmpDir) fs.rmSync(tmpDir, { recursive: true, force: true })
  })

  it('A1.1 keeps all 4 active chat workers in the SAME worktree as 4 distinct FleetWorkerNodes (excluding exited ones) with exact taskTitle, sessionId, and paneKey', async () => {
    const sharedPath = '/Users/test/orca/workspaces/ai3-sipx/cachalot'
    const sharedWtId = `5e1c::${sharedPath}`
    const nowTs = 1_798_768_921_000

    const mock = createMockOrca({
      workspaces: [
        { id: 'folder:bot-ut-dev', kind: 'folder', name: 'UT Developer', path: botPath, branch: null, hostId: 'local' },
        { id: 'identity:wt2:local:cachalot', kind: 'worktree', name: 'cachalot', path: sharedPath, branch: 'feat/ut-pack', hostId: 'local' }
      ]
    })
    const engine = new FleetEngine(mock.orca, {
      botsRoot: tmpDir,
      enableWatchers: false,
      now: () => nowTs
    })
    await engine.start()
    try {
      const worktrees = parseWorktreePsPayload({
        ok: true,
        result: {
          worktrees: [
            {
              worktreeId: 'folder:bot-ut-dev',
              path: botPath,
              displayName: 'UT Developer',
              repo: 'Bots',
              branch: '',
              bot: 'UT Developer',
              botHome: true,
              status: 'inactive',
              unread: false,
              isActive: false,
              lastActivityAt: nowTs - 5000,
              agents: [
                {
                  state: 'done',
                  agentType: 'antigravity',
                  orcaSessionId: 'af0fbd74-2b96-4b29-8849-97df59dff0bc',
                  paneKey: 'structured-agent-session-af0fbd74-2b96-4b29-8849-97df59dff0bc:5d22004e',
                  activity: { status: 'done', unread: false, title: 'Home', sortAt: nowTs - 5000 }
                }
              ]
            },
            {
              worktreeId: sharedWtId,
              path: sharedPath,
              displayName: 'cachalot',
              repo: 'ai3-sipx',
              branch: 'refs/heads/feat/ut-pack',
              bot: 'UT Developer',
              botHome: false,
              status: 'working',
              unread: false,
              isActive: false,
              lastActivityAt: nowTs,
              agents: [
                {
                  state: 'done',
                  agentType: 'antigravity',
                  orcaSessionId: '33f7f87e-old',
                  paneKey: 'structured-agent-session-33f7f87e-old:pane0',
                  parentPaneKey: 'structured-agent-session-af0fbd74-2b96-4b29-8849-97df59dff0bc:5d22004e',
                  taskTitle: null,
                  conversationName: 'Old inventory',
                  prompt: 'You are working inside Orca. Your task ID is: task_old_0 === TASK === Old',
                  updatedAt: nowTs - 60_000
                },
                {
                  state: 'working',
                  agentType: 'antigravity',
                  orcaSessionId: 'sess-pack-1',
                  paneKey: 'structured-agent-session-sess-pack-1:pane1',
                  parentPaneKey: 'structured-agent-session-af0fbd74-2b96-4b29-8849-97df59dff0bc:5d22004e',
                  taskTitle: 'Stage 2 Pack 1: ACD + ACDWeb',
                  conversationName: 'Stage 2 Pack 1: ACD + ACDWeb',
                  prompt: 'You are working inside Orca. Your task ID is: task_pack_1 === TASK === Pack 1',
                  updatedAt: nowTs - 1000
                },
                {
                  state: 'working',
                  agentType: 'antigravity',
                  orcaSessionId: 'sess-pack-2',
                  paneKey: 'structured-agent-session-sess-pack-2:pane2',
                  parentPaneKey: 'structured-agent-session-af0fbd74-2b96-4b29-8849-97df59dff0bc:5d22004e',
                  taskTitle: 'Stage 2 Pack 2: CTI + Media',
                  conversationName: 'Stage 2 Pack 2: CTI + Media',
                  prompt: 'You are working inside Orca. Your task ID is: task_pack_2 === TASK === Pack 2',
                  updatedAt: nowTs - 900
                },
                {
                  state: 'working',
                  agentType: 'antigravity',
                  orcaSessionId: 'sess-pack-3',
                  paneKey: 'structured-agent-session-sess-pack-3:pane3',
                  parentPaneKey: 'structured-agent-session-af0fbd74-2b96-4b29-8849-97df59dff0bc:5d22004e',
                  taskTitle: 'Stage 2 Pack 3: MRCP + SBC',
                  conversationName: 'Stage 2 Pack 3: MRCP + SBC',
                  prompt: 'You are working inside Orca. Your task ID is: task_pack_3 === TASK === Pack 3',
                  updatedAt: nowTs - 800
                },
                {
                  state: 'working',
                  agentType: 'antigravity',
                  orcaSessionId: 'sess-pack-4',
                  paneKey: 'structured-agent-session-sess-pack-4:pane4',
                  parentPaneKey: 'structured-agent-session-af0fbd74-2b96-4b29-8849-97df59dff0bc:5d22004e',
                  taskTitle: 'Stage 2 Pack 4: MS',
                  conversationName: 'Stage 2 Pack 4: MS',
                  prompt: 'You are working inside Orca. Your task ID is: task_pack_4 === TASK === Pack 4',
                  updatedAt: nowTs - 700
                }
              ]
            }
          ]
        }
      })

      const orchWorkers = parseOrchestrationWorkersPayload({
        ok: true,
        result: {
          workers: [
            {
              dispatchId: 'ctx_pack_1',
              taskId: 'task_pack_1',
              state: 'ready',
              outcome: 'in_progress',
              liveness: 'live',
              agent: 'antigravity/gemini-4-neon',
              terminal: 'structworker_1111',
              terminalState: 'active',
              workspace: sharedWtId,
              host: 'local'
            },
            {
              dispatchId: 'ctx_pack_2',
              taskId: 'task_pack_2',
              state: 'ready',
              outcome: 'in_progress',
              liveness: 'live',
              agent: 'antigravity/gemini-4-neon',
              terminal: 'structworker_2222',
              terminalState: 'active',
              workspace: sharedWtId,
              host: 'local'
            },
            {
              dispatchId: 'ctx_pack_3',
              taskId: 'task_pack_3',
              state: 'ready',
              outcome: 'in_progress',
              liveness: 'live',
              agent: 'antigravity/gemini-4-neon',
              terminal: 'structworker_3333',
              terminalState: 'active',
              workspace: sharedWtId,
              host: 'local'
            },
            {
              dispatchId: 'ctx_pack_4',
              taskId: 'task_pack_4',
              state: 'ready',
              outcome: 'in_progress',
              liveness: 'live',
              agent: 'antigravity/gemini-4-neon',
              terminal: 'structworker_4444',
              terminalState: 'active',
              workspace: sharedWtId,
              host: 'local'
            },
            {
              dispatchId: 'ctx_old_0',
              taskId: 'task_old_0',
              state: 'succeeded',
              outcome: 'succeeded',
              liveness: 'exited',
              agent: 'antigravity/gemini-4-neon',
              terminal: 'structworker_0000',
              terminalState: 'released',
              workspace: sharedWtId,
              host: 'local'
            }
          ]
        }
      })

      engine.applyWorktreePsSnapshot(worktrees, orchWorkers, nowTs)
      const bot = engine.buildSnapshot().bots.find((b) => b.id === 'bot-ut-dev')!
      assert.equal(bot.workers.length, 4, 'All 4 active workers in same worktree must be preserved')
      assert.equal(bot.runningWorkerCount, 4, 'runningWorkerCount must equal 4')

      const byId = new Map(bot.workers.map((w) => [w.id, w]))
      assert.deepEqual(
        [...byId.keys()].sort(),
        ['ctx_pack_1', 'ctx_pack_2', 'ctx_pack_3', 'ctx_pack_4'],
        'Each worker id must equal its own dispatchId'
      )
      assert.equal(byId.get('ctx_pack_1')!.taskTitle, 'Stage 2 Pack 1: ACD + ACDWeb')
      assert.equal(byId.get('ctx_pack_2')!.taskTitle, 'Stage 2 Pack 2: CTI + Media')
      assert.equal(byId.get('ctx_pack_3')!.taskTitle, 'Stage 2 Pack 3: MRCP + SBC')
      assert.equal(byId.get('ctx_pack_4')!.taskTitle, 'Stage 2 Pack 4: MS')

      assert.equal(byId.get('ctx_pack_1')!.sessionId, 'sess-pack-1')
      assert.equal(byId.get('ctx_pack_1')!.paneKey, 'structured-agent-session-sess-pack-1:pane1')
      assert.equal(byId.get('ctx_pack_4')!.sessionId, 'sess-pack-4')
      assert.equal(byId.get('ctx_pack_4')!.paneKey, 'structured-agent-session-sess-pack-4:pane4')
    } finally {
      engine.dispose()
    }
  })

  it('A1.2 focuses each of 4 PTY workers in the SAME worktree to its own exact terminalId without sibling cross-contamination', async () => {
    const sharedPath = '/Users/test/orca/workspaces/ai3-sipx/pty-shared'
    const sharedWtId = `5e1c::${sharedPath}`
    let nowTs = 20_000

    const mock = createMockOrca({
      workspaces: [
        { id: 'folder:bot-ut-dev', kind: 'folder', name: 'UT Developer', path: botPath, branch: null, hostId: 'local' },
        {
          id: 'identity:wt2:local:pty-shared',
          kind: 'worktree',
          name: 'pty-shared',
          path: sharedPath,
          branch: 'feat/pty-shared',
          hostId: 'local',
          status: { state: 'working', unread: false, terminalCount: 4, lastActivityAt: nowTs }
        }
      ],
      agentsByWs: {
        'identity:wt2:local:pty-shared': [
          { terminalId: 'term_pty_1', title: 'codex', agent: 'codex', state: 'working', stateStartedAt: nowTs },
          { terminalId: 'term_pty_2', title: 'codex', agent: 'codex', state: 'working', stateStartedAt: nowTs },
          { terminalId: 'term_pty_3', title: 'claude', agent: 'claude', state: 'working', stateStartedAt: nowTs },
          { terminalId: 'term_pty_4', title: 'claude', agent: 'claude', state: 'waiting', stateStartedAt: nowTs }
        ]
      }
    })
    const engine = new FleetEngine(mock.orca, {
      botsRoot: tmpDir,
      enableWatchers: false,
      now: () => nowTs
    })
    await engine.start()
    try {
      engine.applyWorktreePsSnapshot(
        [
          {
            worktreeId: sharedWtId,
            path: sharedPath,
            displayName: 'pty-shared',
            repo: 'ai3-sipx',
            branch: 'refs/heads/feat/pty-shared',
            botName: 'UT Developer',
            botHome: false,
            status: 'working',
            unread: false,
            lastActivityAt: nowTs,
            prLink: null,
            agents: []
          }
        ],
        [
          { dispatchId: 'ctx_pty_1', taskId: 't1', state: 'ready', outcome: 'in_progress', liveness: 'live', agent: 'codex', terminal: 'term_pty_1', terminalState: 'active', workspaceId: sharedWtId, workspacePath: sharedPath },
          { dispatchId: 'ctx_pty_2', taskId: 't2', state: 'ready', outcome: 'in_progress', liveness: 'live', agent: 'codex', terminal: 'term_pty_2', terminalState: 'active', workspaceId: sharedWtId, workspacePath: sharedPath },
          { dispatchId: 'ctx_pty_3', taskId: 't3', state: 'ready', outcome: 'in_progress', liveness: 'live', agent: 'claude', terminal: 'term_pty_3', terminalState: 'active', workspaceId: sharedWtId, workspacePath: sharedPath },
          { dispatchId: 'ctx_pty_4', taskId: 't4', state: 'waiting', outcome: 'in_progress', liveness: 'live', agent: 'claude', terminal: 'term_pty_4', terminalState: 'active', workspaceId: sharedWtId, workspacePath: sharedPath }
        ],
        nowTs
      )

      // Host sync must NOT overwrite individual states or cross-contaminate terminalIds
      nowTs += 10_000
      await engine.syncHostWorkspaces()

      const bot = engine.buildSnapshot().bots.find((b) => b.id === 'bot-ut-dev')!
      assert.equal(bot.workers.length, 4)
      const titles = bot.workers.map((w) => w.taskTitle)
      assert.equal(new Set(titles).size, 4, `Fallback titles for 4 PTY workers must be distinct, got ${JSON.stringify(titles)}`)

      for (const idx of [1, 2, 3, 4]) {
        mock.hostCalls.length = 0
        const res = await mock.callRpc<FocusResult>('fleet.focusWorker', {
          botId: 'bot-ut-dev',
          workerId: `ctx_pty_${idx}`
        })
        assert.equal(res.ok, true)
        assert.equal(res.method, 'terminal.focus')
        assert.deepEqual(
          mock.hostCalls.find((c) => c.method === 'terminal.focus'),
          { method: 'terminal.focus', params: { terminalId: `term_pty_${idx}` } },
          `Clicking ctx_pty_${idx} must focus exact terminal term_pty_${idx}`
        )
      }
    } finally {
      engine.dispose()
    }
  })

  it('A1.3 renders 4 separate rows in BOTH Task List and Bot Detail Drawer Tasks tab, and clicking each passes its own dispatchId', async () => {
    const dom = installMiniDom()
    try {
      const workers: FleetWorkerNode[] = [1, 2, 3, 4].map((n) => ({
        id: `ctx_ui_${n}`,
        workspaceListId: 'identity:wt2:local:cachalot',
        worktreeId: '5e1c::/work/ai3-sipx/cachalot',
        path: '/work/ai3-sipx/cachalot',
        name: 'cachalot',
        repo: 'ai3-sipx',
        branch: 'refs/heads/feat/ut-pack',
        agent: 'antigravity',
        state: 'working',
        taskTitle: `Stage 2 Pack ${n}: Module ${n}`,
        terminalId: null,
        dispatchId: `ctx_ui_${n}`,
        taskId: `task_ui_${n}`,
        originChatId: null,
        sessionId: `sess-ui-${n}`,
        paneKey: `structured-agent-session-sess-ui-${n}:p${n}`,
        prLink: null,
        lastActivityAt: 1_798_768_900_000 + n * 100
      }))

      const bot: FleetBotNode = {
        id: 'bot-ut-dev',
        dirName: 'ut-dev',
        name: 'UT Developer',
        agent: 'antigravity',
        workspaceListId: 'folder:bot-ut-dev',
        path: botPath,
        avatarKey: null,
        avatarColor: '#38bdf8',
        groupId: 'grp-default',
        groupLocked: false,
        state: 'running',
        unread: false,
        needsYouCount: 0,
        needsYouItems: [],
        waitingCount: 0,
        plannedCount: 0,
        inProgressCount: 0,
        waitingLabel: null,
        peerEdges: [],
        runningWorkerCount: 4,
        workers,
        lastActivityAt: 1_798_768_900_500,
        justFinishedAt: null,
        specialty: 'UT'
      }

      // 1. Task List (UnifiedFlowStageController)
      const flowHost = document.createElement('div')
      const flowFocusCalls: Array<{ botId: string; workerId: string }> = []
      const emptyHistory: FleetStateHistoryResponse = {
        transitions: [],
        observedStateSinceByBotId: {},
        trackingSinceAt: 0,
        capped: false
      }
      const emptyKanban: FleetKanbanDataResponse = {
        seq: 1,
        bots: {},
        automations: [],
        automationsStatus: 'ok',
        generatedAt: 1_798_768_900_500
      }
      const stage = new UnifiedFlowStageController(flowHost, {
        populateAvatarSlot: () => {},
        fetchStateHistory: async () => emptyHistory,
        fetchKanbanData: async () => emptyKanban,
        fetchFlowSplitRatio: async () => ({ ok: true, ratio: 0.38 }),
        persistFlowSplitRatio: async (ratio) => ({ ok: true, ratio }),
        onFocusBot: () => {},
        onFocusWorker: (botId, workerId) => {
          flowFocusCalls.push({ botId, workerId })
        },
        onFocusNeedsYou: () => {},
        onFocusPeerCollab: () => {},
        onFocusCompletion: () => {},
        onMarkAllCompletionsRead: () => {},
        onOpenBotDetail: () => {}
      })
      stage.update({
        bots: [bot],
        recentCompletions: [],
        generatedAt: 1_798_768_900_500,
        seq: 1,
        width: 800,
        height: 600,
        locale: 'en',
        msg: getMessages('en')
      })
      await flushMicrotasks()

      const flowRows = (flowHost as unknown as MiniEl).querySelectorAll('.bf-t-row')
      assert.equal(flowRows.length, 4, 'Task List must render 4 separate rows for 4 same-worktree workers')
      const flowTitles = flowRows.map((r) => r.querySelector('.bf-t-name')?.textContent ?? '')
      assert.deepEqual(flowTitles, [
        'Stage 2 Pack 1: Module 1',
        'Stage 2 Pack 2: Module 2',
        'Stage 2 Pack 3: Module 3',
        'Stage 2 Pack 4: Module 4'
      ])
      for (const row of flowRows) {
        row.click()
      }
      assert.deepEqual(
        flowFocusCalls,
        [1, 2, 3, 4].map((n) => ({ botId: 'bot-ut-dev', workerId: `ctx_ui_${n}` })),
        'Clicking each Task List row must pass its exact dispatchId'
      )

      // Also verify overflow menu disambiguation when 4 same-worktree workers attach to 1 item
      const itemKanban: FleetKanbanDataResponse = {
        seq: 2,
        bots: {
          'bot-ut-dev': {
            botId: 'bot-ut-dev',
            plannedItems: [],
            inProgressItems: [
              {
                uid: 'item-shared-wt',
                number: 77,
                status: 'in_progress',
                title: 'Parallel Stage 2 UT Pack',
                doneMeans: null,
                question: null,
                waitText: null,
                waitAt: null,
                chatId: null,
                chatKind: null,
                prLink: null,
                dispatchRefs: ['ctx_ui_1', 'ctx_ui_2', 'ctx_ui_3', 'ctx_ui_4'],
                createdAt: null,
                updatedAt: 1_798_768_900_500
              }
            ],
            waitingItems: [],
            needsYouItems: [],
            truncatedCounts: { planned: 0, inProgress: 0, waiting: 0, needsYou: 0 }
          }
        },
        automations: [],
        automationsStatus: 'ok',
        generatedAt: 1_798_768_900_600
      }
      const flowHost2 = document.createElement('div')
      const stage2 = new UnifiedFlowStageController(flowHost2, {
        populateAvatarSlot: () => {},
        fetchStateHistory: async () => emptyHistory,
        fetchKanbanData: async () => itemKanban,
        fetchFlowSplitRatio: async () => ({ ok: true, ratio: 0.38 }),
        persistFlowSplitRatio: async (ratio) => ({ ok: true, ratio }),
        onFocusBot: () => {},
        onFocusWorker: () => {},
        onFocusNeedsYou: () => {},
        onFocusPeerCollab: () => {},
        onFocusCompletion: () => {},
        onMarkAllCompletionsRead: () => {},
        onOpenBotDetail: () => {}
      })
      stage2.update({
        bots: [bot],
        recentCompletions: [],
        generatedAt: 1_798_768_900_600,
        seq: 2,
        width: 800,
        height: 600,
        locale: 'en',
        msg: getMessages('en')
      })
      await flushMicrotasks()
      const moreBtn = (flowHost2 as unknown as MiniEl).querySelector('[data-flow-workers-more="1"]')
      assert.ok(moreBtn, 'Expected overflow button for 4 workers attached to 1 item')
      moreBtn.click()
      const menuLabels = (flowHost2 as unknown as MiniEl)
        .querySelectorAll('.bf-ball-more-item')
        .map((el) => el.textContent)
      assert.equal(
        new Set(menuLabels).size,
        3,
        `Overflow menu labels for same-worktree workers must be distinct, got ${JSON.stringify(menuLabels)}`
      )
      stage.dispose()
      stage2.dispose()

      // 2. Bot Detail Drawer Tasks Tab (CardDetailController)
      const detailFocusCalls: Array<{ botId: string; workerId: string }> = []
      const detailPayload: FleetBotDetail = {
        ok: true,
        botId: 'bot-ut-dev',
        name: 'UT Developer',
        roleSummary: 'UT specialist',
        state: 'running',
        waitingLabel: null,
        inProgressItems: [],
        waitingItems: [],
        needsYouItems: [],
        plannedItems: [],
        peerEdges: [],
        recentCompletions: [],
        automations: [],
        generatedAt: 1_798_768_900_500
      }
      const detailHost = document.createElement('div')
      const drawer = new CardDetailController(detailHost, {
        getViewportSize: () => ({ width: 800, height: 600 }),
        getShellRect: () => ({ left: 0, top: 0, width: 800, height: 600, right: 800, bottom: 600, x: 0, y: 0, toJSON: () => ({}) }) as DOMRect,
        getLocaleAndMsg: () => ({ locale: 'en', msg: getMessages('en') }),
        getBotById: (id) => (id === bot.id ? bot : undefined),
        getGroupById: () => undefined,
        getSquadGraph: () => ({
          squads: [],
          activeCollabEdgeCount: 0,
          recentCollabEdgeCount: 0,
          leadColorSlotById: new Map(),
          squadByLeadId: new Map(),
          primaryLeadByHelperId: new Map(),
          overviewIndicatorsByBotId: new Map()
        }),
        fetchBotDetail: async () => detailPayload,
        populateAvatarSlot: () => {},
        onFocusBot: () => {},
        onFocusWorker: (botId, workerId) => {
          detailFocusCalls.push({ botId, workerId })
          return { ok: true, method: 'workspace.open' }
        },
        onFocusNeedsYou: () => {},
        onFocusPeerCollab: () => {},
        onFocusCompletion: () => {},
        findOriginCardElement: () => null,
        prefersReducedMotion: () => true
      })
      drawer.open(bot, null, { initialTab: 'tasks' })
      await flushMicrotasks()

      const workerRows = (detailHost as unknown as MiniEl).querySelectorAll('[data-worker-id]')
      assert.equal(workerRows.length, 4, 'Detail Drawer Tasks tab must render 4 separate rows for 4 same-worktree workers')
      assert.deepEqual(
        workerRows.map((r) => r.dataset.workerId),
        ['ctx_ui_1', 'ctx_ui_2', 'ctx_ui_3', 'ctx_ui_4']
      )
      for (const row of workerRows) {
        row.click()
      }
      assert.deepEqual(
        detailFocusCalls,
        [1, 2, 3, 4].map((n) => ({ botId: 'bot-ut-dev', workerId: `ctx_ui_${n}` })),
        'Clicking each Detail Drawer worker row must pass its exact dispatchId'
      )
      drawer.dispose()
    } finally {
      dom.restore()
    }
  })

  it('A1.4 routes agent.status.changed to exact sibling worker by sessionId/paneKey, prunes only settled workers, and cleans up all on workspace.removed', async () => {
    const sharedPath = '/Users/test/orca/workspaces/ai3-sipx/event-shared'
    const sharedWtId = `5e1c::${sharedPath}`
    const nowTs = 50_000

    const mock = createMockOrca({
      workspaces: [
        { id: 'folder:bot-ut-dev', kind: 'folder', name: 'UT Developer', path: botPath, branch: null, hostId: 'local' },
        { id: 'identity:wt2:local:ev-shared', kind: 'worktree', name: 'event-shared', path: sharedPath, branch: 'feat/ev', hostId: 'local' }
      ]
    })
    const engine = new FleetEngine(mock.orca, {
      botsRoot: tmpDir,
      enableWatchers: false,
      now: () => nowTs
    })
    await engine.start()
    try {
      const makeEntry = (activeIndices: number[]) => [
        {
          worktreeId: sharedWtId,
          path: sharedPath,
          displayName: 'event-shared',
          repo: 'ai3-sipx',
          branch: 'feat/ev',
          botName: 'UT Developer',
          botHome: false,
          status: activeIndices.length > 0 ? 'working' : 'done',
          unread: false,
          lastActivityAt: nowTs,
          prLink: null,
          agents: [1, 2, 3, 4].map((n) => ({
            state: activeIndices.includes(n) ? ('working' as const) : ('done' as const),
            agentType: 'antigravity',
            taskTitle: `Pack ${n}`,
            displayName: `Pack ${n}`,
            conversationName: `Pack ${n}`,
            paneKey: `structured-agent-session-sess-ev-${n}:p${n}`,
            orcaSessionId: `sess-ev-${n}`,
            taskId: `task_ev_${n}`
          }))
        }
      ]
      const makeOrch = (activeIndices: number[]) =>
        [1, 2, 3, 4].map((n) => ({
          dispatchId: `ctx_ev_${n}`,
          taskId: `task_ev_${n}`,
          state: activeIndices.includes(n) ? 'ready' : 'succeeded',
          outcome: activeIndices.includes(n) ? 'in_progress' : 'succeeded',
          liveness: activeIndices.includes(n) ? 'live' : 'exited',
          agent: 'antigravity',
          terminal: `structworker_ev_${n}`,
          terminalState: activeIndices.includes(n) ? 'active' : 'released',
          workspaceId: sharedWtId,
          workspacePath: sharedPath
        }))

      engine.applyWorktreePsSnapshot(makeEntry([1, 2, 3, 4]), makeOrch([1, 2, 3, 4]), nowTs)
      assert.equal(engine.buildSnapshot().bots.find((b) => b.id === 'bot-ut-dev')!.workers.length, 4)

      // 1. agent.status.changed targeting sess-ev-2 marks ONLY ctx_ev_2 as waiting, others stay working
      mock.emit('agent.status.changed', {
        workspaceId: sharedWtId,
        workspaceListId: 'identity:wt2:local:ev-shared',
        sessionId: 'sess-ev-2',
        paneKey: 'structured-agent-session-sess-ev-2:p2',
        state: 'waiting',
        receivedAt: nowTs + 100
      })
      const afterEv = engine.buildSnapshot().bots.find((b) => b.id === 'bot-ut-dev')!.workers
      const stateById = Object.fromEntries(afterEv.map((w) => [w.id, w.state]))
      assert.deepEqual(stateById, {
        ctx_ev_1: 'working',
        ctx_ev_2: 'waiting',
        ctx_ev_3: 'working',
        ctx_ev_4: 'working'
      })

      // 2. When ctx_ev_2 settles in next worktree ps, ONLY ctx_ev_2 is pruned (3 remain)
      engine.applyWorktreePsSnapshot(makeEntry([1, 3, 4]), makeOrch([1, 3, 4]), nowTs + 500)
      const afterSettle = engine.buildSnapshot().bots.find((b) => b.id === 'bot-ut-dev')!.workers
      assert.deepEqual(
        afterSettle.map((w) => w.id).sort(),
        ['ctx_ev_1', 'ctx_ev_3', 'ctx_ev_4']
      )

      // 3. workspace.removed removes ALL remaining workers on sharedPath
      mock.emit('workspace.removed', { path: sharedPath } as PluginEvents['workspace.removed'])
      const afterRemoved = engine.buildSnapshot().bots.find((b) => b.id === 'bot-ut-dev')!.workers
      assert.equal(afterRemoved.length, 0, 'workspace.removed must clear all workers at that worktree path')
    } finally {
      engine.dispose()
    }
  })

  it('A2.1 focuses Bot Home via orca bot chats open <homeChatId> --focus and falls back to workspace.open only on failure (and for workers inside Bot Home)', async () => {
    const cliCalls: string[][] = []
    let failHomeChatOpen = false
    let failWorkerSessionOpen = false

    const mock = createMockOrca({
      workspaces: [
        { id: 'folder:bot-ut-dev', kind: 'folder', name: 'UT Developer', path: botPath, branch: null, hostId: 'local' }
      ]
    })

    const engine = new FleetEngine(mock.orca, {
      botsRoot: tmpDir,
      enableWatchers: false,
      cliExecFn: async (args) => {
        cliCalls.push([...args])
        if (args[0] === 'bot' && args[1] === 'chats' && args[2] === 'open') {
          if (args[3] === 'chat:home-chat-uuid-42') {
            if (failHomeChatOpen) return { ok: false, error: { message: 'chat closed' } }
            return { ok: true, result: { focused: true } }
          }
          if (args[3] === 'chat:worker-in-home-sess') {
            if (failWorkerSessionOpen) return { ok: false, error: { message: 'not a bot chat' } }
            return { ok: true, result: { focused: true } }
          }
        }
        return { ok: true, result: {} }
      }
    })
    await engine.start()
    try {
      // 0. Before homeChatId is known, idle focusBot makes 0 CLI calls and goes straight to workspace.open
      const resBefore = await mock.callRpc<FocusResult>('fleet.focusBot', { botId: 'bot-ut-dev' })
      assert.equal(resBefore.ok, true)
      assert.equal(resBefore.method, 'workspace.open')
      assert.equal(cliCalls.length, 0)

      // 1. Seed Bot Home chat id passively from worktree ps (botHome: true, activity.title === 'Home')
      engine.applyWorktreePsSnapshot(
        [
          {
            worktreeId: 'folder:bot-ut-dev',
            path: botPath,
            displayName: 'UT Developer',
            repo: 'Bots',
            branch: null,
            botName: 'UT Developer',
            botHome: true,
            status: 'done',
            unread: false,
            isActive: false,
            lastActivityAt: 1000,
            prLink: null,
            agents: [
              {
                state: 'done',
                agentType: 'antigravity',
                taskTitle: null,
                displayName: null,
                conversationName: 'UT Developer',
                paneKey: 'structured-agent-session-home-chat-uuid-42:pane-home',
                orcaSessionId: 'home-chat-uuid-42',
                updatedAt: 1000,
                activity: { status: 'done', unread: false, title: 'Home', sortAt: 1000 }
              }
            ]
          }
        ],
        [],
        1000
      )

      // 2. Bot Home fallback now uses `orca bot chats open chat:home-chat-uuid-42 --bot "UT Developer" --focus`
      mock.hostCalls.length = 0
      cliCalls.length = 0
      const resHomeChat = await mock.callRpc<FocusResult>('fleet.focusBot', { botId: 'bot-ut-dev' })
      assert.equal(resHomeChat.ok, true)
      assert.equal(resHomeChat.method, 'bot.chats.open')
      assert.deepEqual(cliCalls[0], [
        'bot',
        'chats',
        'open',
        'chat:home-chat-uuid-42',
        '--bot',
        'UT Developer',
        '--focus',
        '--environment',
        'local',
        '--json'
      ])
      assert.equal(
        mock.hostCalls.some((c) => c.method === 'workspace.open'),
        false,
        'Must not call workspace.open when bot chats open succeeds'
      )

      // 3. When bot chats open fails -> seamlessly falls back to workspace.open
      failHomeChatOpen = true
      mock.hostCalls.length = 0
      cliCalls.length = 0
      const resFallback = await mock.callRpc<FocusResult>('fleet.focusBot', { botId: 'bot-ut-dev' })
      assert.equal(resFallback.ok, true)
      assert.equal(resFallback.method, 'workspace.open')
      assert.equal(cliCalls.length, 1, 'Must attempt bot chats open once before falling back')
      assert.deepEqual(
        mock.hostCalls.find((c) => c.method === 'workspace.open'),
        { method: 'workspace.open', params: { workspaceId: 'folder:bot-ut-dev' } }
      )

      // 4. Worker running directly inside Bot Home path whose own sessionId fails bot chats open -> falls back to Home chat open before workspace.open
      failHomeChatOpen = false
      failWorkerSessionOpen = true
      engine.applyWorktreePsSnapshot(
        [
          {
            worktreeId: 'folder:bot-ut-dev',
            path: botPath,
            displayName: 'UT Developer',
            repo: 'Bots',
            branch: null,
            botName: 'UT Developer',
            botHome: false,
            status: 'working',
            unread: false,
            isActive: false,
            lastActivityAt: 2000,
            prLink: null,
            agents: [
              {
                state: 'working',
                agentType: 'antigravity',
                taskTitle: 'Home worker',
                displayName: 'Home worker',
                conversationName: 'Home worker',
                paneKey: 'structured-agent-session-worker-in-home-sess:p',
                orcaSessionId: 'worker-in-home-sess',
                taskId: 'task_in_home'
              }
            ]
          }
        ],
        [
          {
            dispatchId: 'ctx_in_home',
            taskId: 'task_in_home',
            state: 'ready',
            outcome: 'in_progress',
            liveness: 'live',
            agent: 'antigravity',
            terminal: 'structworker_in_home',
            terminalState: 'active',
            workspaceId: 'folder:bot-ut-dev',
            workspacePath: botPath
          }
        ],
        2000
      )
      mock.hostCalls.length = 0
      cliCalls.length = 0
      const resHomeWorker = await mock.callRpc<FocusResult>('fleet.focusWorker', {
        botId: 'bot-ut-dev',
        workerId: 'ctx_in_home'
      })
      assert.equal(resHomeWorker.ok, true)
      assert.equal(resHomeWorker.method, 'bot.chats.open')
      assert.ok(
        cliCalls.some((c) => c[0] === 'bot' && c[1] === 'chats' && c[2] === 'open' && c[3] === 'chat:home-chat-uuid-42'),
        'Worker in Bot Home must try bot chats open <homeChatId> --focus when its own sessionId cannot be opened directly'
      )
      assert.equal(
        mock.hostCalls.some((c) => c.method === 'workspace.open'),
        false,
        'Must not fall back to workspace.open when Home chat open succeeds'
      )
    } finally {
      engine.dispose()
    }
  })

  it('Guardrail: 30-Bot FleetSnapshot with multi-worker same-worktree nodes stays < 48 KiB and orca-plugin.json capabilities stay unchanged', async () => {
    const manifest = JSON.parse(
      fs.readFileSync(path.resolve('orca-plugin.json'), 'utf8')
    ) as { capabilities: Array<{ kind: string }> }
    assert.deepEqual(
      manifest.capabilities.map((c) => c.kind).sort(),
      ['agent:read', 'storage:own', 'workspace:read', 'workspace:write']
    )

    const scaleRoot = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'bf-scale-jump-')))
    try {
      const workspaces: Array<Record<string, unknown>> = []
      for (let i = 0; i < 30; i += 1) {
        const dir = path.join(scaleRoot, `bot-${i}`)
        fs.mkdirSync(dir, { recursive: true })
        fs.writeFileSync(
          path.join(dir, 'bot.json'),
          JSON.stringify({ id: `bot-s-${i}`, name: `Scale Bot ${i}`, agent: 'antigravity' })
        )
        workspaces.push({
          id: `folder:bot-s-${i}`,
          kind: 'folder',
          name: `Scale Bot ${i}`,
          path: dir,
          branch: null,
          hostId: 'local'
        })
      }
      const mock = createMockOrca({ workspaces })
      const engine = new FleetEngine(mock.orca, {
        botsRoot: scaleRoot,
        enableWatchers: false
      })
      await engine.start()
      try {
        // Give Bot 0 four concurrent workers in the SAME worktree (realistic multi-worker load)
        const sharedPath = '/work/ai3-sipx/cachalot'
        engine.applyWorktreePsSnapshot(
          [
            {
              worktreeId: `repo::${sharedPath}`,
              path: sharedPath,
              displayName: 'cachalot',
              repo: 'ai3-sipx',
              branch: 'refs/heads/feat/ut',
              botName: 'Scale Bot 0',
              botHome: false,
              status: 'working',
              unread: false,
              lastActivityAt: 1000,
              prLink: null,
              agents: [1, 2, 3, 4].map((n) => ({
                state: 'working' as const,
                agentType: 'antigravity',
                taskTitle: `Pack ${n}`,
                displayName: `Pack ${n}`,
                conversationName: `Pack ${n}`,
                paneKey: `structured-agent-session-sess-${n}:p${n}`,
                orcaSessionId: `sess-${n}`,
                taskId: `task_${n}`
              }))
            }
          ],
          [1, 2, 3, 4].map((n) => ({
            dispatchId: `ctx_s_${n}`,
            taskId: `task_${n}`,
            state: 'ready',
            outcome: 'in_progress',
            liveness: 'live',
            agent: 'antigravity',
            terminal: `structworker_${n}`,
            terminalState: 'active',
            workspaceId: `repo::${sharedPath}`,
            workspacePath: sharedPath
          })),
          1000
        )
        const snap: FleetSnapshot = engine.buildSnapshot()
        assert.equal(snap.bots.length, 30)
        assert.equal(snap.bots.find((b) => b.id === 'bot-s-0')!.workers.length, 4)
        const bytes = Buffer.byteLength(JSON.stringify(snap), 'utf8')
        assert.ok(bytes < 48 * 1024, `30-Bot FleetSnapshot exceeded 48 KiB: ${bytes} B`)
      } finally {
        engine.dispose()
      }
    } finally {
      fs.rmSync(scaleRoot, { recursive: true, force: true })
    }
  })

  it('R2.1 prevents Layer 0 event from newly spawned sibling worker on same worktree from polluting existing sole worker and triggers discovery refresh', async () => {
    const sharedPath = '/Users/test/orca/workspaces/ai3-sipx/r2-layer0-iso'
    const sharedWtId = `5e1c::${sharedPath}`
    const nowTs = 70_000
    const cliCalls: string[][] = []

    const mock = createMockOrca({
      workspaces: [
        { id: 'folder:bot-ut-dev', kind: 'folder', name: 'UT Developer', path: botPath, branch: null, hostId: 'local' },
        { id: 'identity:wt2:local:r2-l0', kind: 'worktree', name: 'r2-layer0-iso', path: sharedPath, branch: 'feat/r2', hostId: 'local' }
      ]
    })
    const engine = new FleetEngine(mock.orca, {
      botsRoot: tmpDir,
      enableWatchers: false,
      now: () => nowTs,
      cliExecFn: async (args) => {
        cliCalls.push([...args])
        return { ok: true, result: { worktrees: [], workers: [], messages: [], items: [] } }
      }
    })
    await engine.start()
    try {
      await mock.callRpc('fleet.connect', { visible: true })
      cliCalls.length = 0

      // Worktree initially has 1 known worker w1 (sess-1, term_1, pane-1)
      engine.applyWorktreePsSnapshot(
        [
          {
            worktreeId: sharedWtId,
            path: sharedPath,
            displayName: 'r2-layer0-iso',
            repo: 'ai3-sipx',
            branch: 'feat/r2',
            botName: 'UT Developer',
            botHome: false,
            status: 'working',
            unread: false,
            lastActivityAt: nowTs,
            prLink: null,
            agents: [
              {
                state: 'working',
                agentType: 'codex',
                taskTitle: 'Worker One',
                displayName: 'Worker One',
                conversationName: 'Worker One',
                paneKey: 'structured-agent-session-sess-1:pane-1',
                orcaSessionId: 'sess-1',
                taskId: 'task_w1'
              }
            ]
          }
        ],
        [
          {
            dispatchId: 'ctx_w1',
            taskId: 'task_w1',
            state: 'ready',
            outcome: 'in_progress',
            liveness: 'live',
            agent: 'codex',
            terminal: 'term_1',
            terminalState: 'active',
            workspaceId: sharedWtId,
            workspacePath: sharedPath
          }
        ],
        nowTs
      )

      // Before slow poll discovers w2, Layer 0 emits agent.status.changed for w2 (sess-2, term_2, pane-2) on the SAME worktree
      mock.emit('agent.status.changed', {
        workspaceId: sharedWtId,
        workspaceListId: 'identity:wt2:local:r2-l0',
        sessionId: 'sess-2',
        paneKey: 'structured-agent-session-sess-2:pane-2',
        terminalId: 'term_2',
        state: 'waiting',
        receivedAt: nowTs + 100
      })

      const w1 = engine.buildSnapshot().bots.find((b) => b.id === 'bot-ut-dev')!.workers[0]
      assert.equal(w1.id, 'ctx_w1')
      assert.equal(w1.state, 'working', 'w2 event must NOT overwrite w1 state')
      assert.equal(w1.terminalId, 'term_1', 'w2 event must NOT overwrite w1 terminalId')
      assert.equal(w1.sessionId, 'sess-1', 'w2 event must NOT overwrite w1 sessionId')
      assert.equal(w1.paneKey, 'structured-agent-session-sess-1:pane-1', 'w2 event must NOT overwrite w1 paneKey')

      // Must fall through to trigger worktree ps discovery refresh for w2
      await flushMicrotasks()
      assert.ok(
        cliCalls.some((c) => c[0] === 'worktree' && c[1] === 'ps'),
        'Unmatched sibling event must trigger worktree ps refresh to discover new worker'
      )
    } finally {
      engine.dispose()
    }
  })

  it('R2.2 prevents hydrateWorkerAgentsMeta from hijacking structured worker terminalId with a conflicting PTY session on the same worktree', async () => {
    const sharedPath = '/Users/test/orca/workspaces/ai3-sipx/r2-hydrate-iso'
    const sharedWtId = `5e1c::${sharedPath}`
    const nowTs = 80_000

    const mock = createMockOrca({
      workspaces: [
        { id: 'folder:bot-ut-dev', kind: 'folder', name: 'UT Developer', path: botPath, branch: null, hostId: 'local' },
        { id: 'identity:wt2:local:r2-hyd', kind: 'worktree', name: 'r2-hydrate-iso', path: sharedPath, branch: 'feat/r2-hyd', hostId: 'local' }
      ],
      agentsByWs: {
        'identity:wt2:local:r2-hyd': [
          {
            terminalId: 'term_unrelated_9',
            sessionId: 'sess-pty-9',
            title: 'Independent PTY',
            agent: 'codex',
            state: 'working',
            stateStartedAt: nowTs
          }
        ]
      }
    })
    const engine = new FleetEngine(mock.orca, {
      botsRoot: tmpDir,
      enableWatchers: false,
      now: () => nowTs
    })
    await engine.start()
    try {
      // Case A: sole structured chat worker (siblingsAtPath.length === 1) + unrelated PTY session in agents.list
      engine.applyWorktreePsSnapshot(
        [
          {
            worktreeId: sharedWtId,
            path: sharedPath,
            displayName: 'r2-hydrate-iso',
            repo: 'ai3-sipx',
            branch: 'feat/r2-hyd',
            botName: 'UT Developer',
            botHome: false,
            status: 'working',
            unread: false,
            lastActivityAt: nowTs,
            prLink: null,
            agents: [
              {
                state: 'working',
                agentType: 'antigravity',
                taskTitle: 'Structured Chat Task',
                displayName: 'Structured Chat Task',
                conversationName: 'Structured Chat Task',
                paneKey: 'structured-agent-session-sess-chat-1:p1',
                orcaSessionId: 'sess-chat-1',
                taskId: 'task_chat_1'
              }
            ]
          }
        ],
        [
          {
            dispatchId: 'ctx_chat_1',
            taskId: 'task_chat_1',
            state: 'ready',
            outcome: 'in_progress',
            liveness: 'live',
            agent: 'antigravity',
            terminal: 'structworker_chat_1',
            terminalState: 'active',
            workspaceId: sharedWtId,
            workspacePath: sharedPath
          }
        ],
        nowTs
      )

      await engine.syncHostWorkspaces()
      mock.hostCalls.length = 0
      const resA = await mock.callRpc<FocusResult>('fleet.focusWorker', {
        botId: 'bot-ut-dev',
        workerId: 'ctx_chat_1'
      })
      assert.equal(resA.ok, true)
      assert.equal(resA.method, 'workspace.open', 'Structured chat worker must NOT be hijacked to unrelated PTY term_unrelated_9')
      assert.equal(
        mock.hostCalls.some((c) => c.method === 'terminal.focus'),
        false,
        'terminal.focus must NEVER be called with unrelated PTY handle'
      )
      assert.equal(
        engine.buildSnapshot().bots.find((b) => b.id === 'bot-ut-dev')!.workers[0].terminalId,
        null
      )

      // Case B: 2 structured chat workers on same worktree (unclaimed.length === 1 branch) + unrelated PTY session
      engine.applyWorktreePsSnapshot(
        [
          {
            worktreeId: sharedWtId,
            path: sharedPath,
            displayName: 'r2-hydrate-iso',
            repo: 'ai3-sipx',
            branch: 'feat/r2-hyd',
            botName: 'UT Developer',
            botHome: false,
            status: 'working',
            unread: false,
            lastActivityAt: nowTs + 100,
            prLink: null,
            agents: [
              {
                state: 'working',
                agentType: 'antigravity',
                taskTitle: 'Structured Chat Task 1',
                displayName: 'Structured Chat Task 1',
                conversationName: 'Structured Chat Task 1',
                paneKey: 'structured-agent-session-sess-chat-1:p1',
                orcaSessionId: 'sess-chat-1',
                taskId: 'task_chat_1'
              },
              {
                state: 'working',
                agentType: 'antigravity',
                taskTitle: 'Structured Chat Task 2',
                displayName: 'Structured Chat Task 2',
                conversationName: 'Structured Chat Task 2',
                paneKey: 'structured-agent-session-sess-chat-2:p2',
                orcaSessionId: 'sess-chat-2',
                taskId: 'task_chat_2'
              }
            ]
          }
        ],
        [
          {
            dispatchId: 'ctx_chat_1',
            taskId: 'task_chat_1',
            state: 'ready',
            outcome: 'in_progress',
            liveness: 'live',
            agent: 'antigravity',
            terminal: 'structworker_chat_1',
            terminalState: 'active',
            workspaceId: sharedWtId,
            workspacePath: sharedPath
          },
          {
            dispatchId: 'ctx_chat_2',
            taskId: 'task_chat_2',
            state: 'ready',
            outcome: 'in_progress',
            liveness: 'live',
            agent: 'antigravity',
            terminal: 'structworker_chat_2',
            terminalState: 'active',
            workspaceId: sharedWtId,
            workspacePath: sharedPath
          }
        ],
        nowTs + 100
      )

      mock.hostCalls.length = 0
      const resB = await mock.callRpc<FocusResult>('fleet.focusWorker', {
        botId: 'bot-ut-dev',
        workerId: 'ctx_chat_2'
      })
      assert.equal(resB.ok, true)
      assert.equal(resB.method, 'workspace.open', 'Multi-worker unclaimed fallback must also reject conflicting sessionId PTY')
      assert.equal(mock.hostCalls.some((c) => c.method === 'terminal.focus'), false)
    } finally {
      engine.dispose()
    }
  })

  it('R2.3 pairs repeated taskId dispatches without stealing old dispatchId agent, deduplicates Pass 4 sessions, and prevents double legacy worktreeId upgrade', async () => {
    const sharedPath = '/Users/test/orca/workspaces/ai3-sipx/r2-pairing'
    const sharedWtId = `5e1c::${sharedPath}`
    const nowTs = 90_000

    const mock = createMockOrca({
      workspaces: [
        { id: 'folder:bot-ut-dev', kind: 'folder', name: 'UT Developer', path: botPath, branch: null, hostId: 'local' },
        { id: 'identity:wt2:local:r2-pair', kind: 'worktree', name: 'r2-pairing', path: sharedPath, branch: 'feat/r2-pair', hostId: 'local' }
      ]
    })
    const engine = new FleetEngine(mock.orca, {
      botsRoot: tmpDir,
      enableWatchers: false,
      now: () => nowTs
    })
    await engine.start()
    try {
      // 1. Seed a legacy worktreeId-keyed worker (no dispatchId, no sessionId, has PTY term_legacy)
      engine.applyWorktreePsSnapshot(
        [
          {
            worktreeId: sharedWtId,
            path: sharedPath,
            displayName: 'r2-pairing',
            repo: 'ai3-sipx',
            branch: 'feat/r2-pair',
            botName: 'UT Developer',
            botHome: false,
            status: 'working',
            unread: false,
            lastActivityAt: nowTs,
            prLink: null,
            agents: []
          }
        ],
        [],
        nowTs
      )
      mock.emit('agent.status.changed', {
        workspaceId: sharedWtId,
        workspaceListId: 'identity:wt2:local:r2-pair',
        paneKey: 'pane-legacy',
        terminalId: 'term_legacy',
        state: 'working',
        receivedAt: nowTs + 10
      })
      assert.equal(engine.buildSnapshot().bots.find((b) => b.id === 'bot-ut-dev')!.workers[0].terminalId, 'term_legacy')

      // Two new dispatches arrive simultaneously on the same worktree without terminal handles:
      // At most ONE may inherit legacy worktreeId's terminalId (never both!)
      engine.applyWorktreePsSnapshot(
        [
          {
            worktreeId: sharedWtId,
            path: sharedPath,
            displayName: 'r2-pairing',
            repo: 'ai3-sipx',
            branch: 'feat/r2-pair',
            botName: 'UT Developer',
            botHome: false,
            status: 'working',
            unread: false,
            lastActivityAt: nowTs + 20,
            prLink: null,
            agents: []
          }
        ],
        [
          {
            dispatchId: 'ctx_upg_1',
            taskId: 'task_u1',
            state: 'ready',
            outcome: 'in_progress',
            liveness: 'live',
            agent: 'codex',
            terminal: null,
            terminalState: 'active',
            workspaceId: sharedWtId,
            workspacePath: sharedPath
          },
          {
            dispatchId: 'ctx_upg_2',
            taskId: 'task_u2',
            state: 'ready',
            outcome: 'in_progress',
            liveness: 'live',
            agent: 'codex',
            terminal: null,
            terminalState: 'active',
            workspaceId: sharedWtId,
            workspacePath: sharedPath
          }
        ],
        nowTs + 20
      )
      const upgraded = engine.buildSnapshot().bots.find((b) => b.id === 'bot-ut-dev')!.workers
      assert.equal(upgraded.length, 2)
      const legacyHolders = upgraded.filter((w) => w.terminalId === 'term_legacy')
      assert.ok(
        legacyHolders.length <= 1,
        `Legacy worktreeId record must be upgraded at most once, but ${legacyHolders.length} workers inherited term_legacy`
      )

      // 2. Repeated taskId across ctx_old (exited, agents[0] has dispatchId='ctx_old', state='done')
      // and ctx_new (active, agents[1] has taskId only, state='working') + duplicate session entry in agents[2]
      engine.applyWorktreePsSnapshot(
        [
          {
            worktreeId: sharedWtId,
            path: sharedPath,
            displayName: 'r2-pairing',
            repo: 'ai3-sipx',
            branch: 'feat/r2-pair',
            botName: 'UT Developer',
            botHome: false,
            status: 'working',
            unread: false,
            lastActivityAt: nowTs + 500,
            prLink: null,
            agents: [
              {
                state: 'done',
                agentType: 'antigravity',
                taskTitle: 'Old attempt',
                displayName: 'Old attempt',
                conversationName: 'Old attempt',
                paneKey: 'structured-agent-session-sess-old:p0',
                orcaSessionId: 'sess-old',
                taskId: 'task_retry_99',
                dispatchId: 'ctx_old_attempt',
                updatedAt: nowTs + 100
              },
              {
                state: 'working',
                agentType: 'antigravity',
                taskTitle: 'New retry attempt',
                displayName: 'New retry attempt',
                conversationName: 'New retry attempt',
                paneKey: 'structured-agent-session-sess-new:p1',
                orcaSessionId: 'sess-new',
                taskId: 'task_retry_99',
                updatedAt: nowTs + 500
              },
              {
                // Duplicate entry for the already-paired sess-new (Pass 4 must deduplicate!)
                state: 'working',
                agentType: 'antigravity',
                taskTitle: 'New retry attempt',
                displayName: 'New retry attempt',
                conversationName: 'New retry attempt',
                paneKey: 'structured-agent-session-sess-new:p1-dup',
                orcaSessionId: 'sess-new',
                updatedAt: nowTs + 450
              }
            ]
          }
        ],
        [
          {
            dispatchId: 'ctx_new_attempt',
            taskId: 'task_retry_99',
            state: 'ready',
            outcome: 'in_progress',
            liveness: 'live',
            agent: 'antigravity',
            terminal: 'structworker_new_retry',
            terminalState: 'active',
            workspaceId: sharedWtId,
            workspacePath: sharedPath
          },
          {
            dispatchId: 'ctx_old_attempt',
            taskId: 'task_retry_99',
            state: 'succeeded',
            outcome: 'succeeded',
            liveness: 'exited',
            agent: 'antigravity',
            terminal: 'structworker_old_retry',
            terminalState: 'released',
            workspaceId: sharedWtId,
            workspacePath: sharedPath
          }
        ],
        nowTs + 500
      )

      const afterRetry = engine.buildSnapshot().bots.find((b) => b.id === 'bot-ut-dev')!.workers
      assert.equal(afterRetry.length, 1, 'Expected exactly 1 active worker (no Pass 4 duplicate and no exited old attempt)')
      assert.equal(afterRetry[0].id, 'ctx_new_attempt')
      assert.equal(afterRetry[0].sessionId, 'sess-new', 'ctx_new_attempt must pair with working sess-new, NOT steal ctx_old_attempt done agent')
      assert.equal(afterRetry[0].taskTitle, 'New retry attempt')
    } finally {
      engine.dispose()
    }
  })
})
