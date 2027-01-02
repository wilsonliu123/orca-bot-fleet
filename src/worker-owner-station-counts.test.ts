import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { describe, it } from 'node:test'
import type { OrcaWorkerApi, PluginEventName, PluginEvents } from 'orca/worker'
import {
  buildDispatchOwnerLookup,
  buildWorkerOwnerLookup,
  resolveWorktreeWorkerOwnerBot
} from './collab.ts'
import { MESSAGES } from './panel/i18n.ts'
import { UnifiedFlowStageController } from './panel/unified-flow-stage.ts'
import type {
  FleetBotItem,
  FleetBotNode,
  FleetKanbanDataResponse,
  FleetKanbanItem,
  FleetNeedsYouItem,
  FleetRecentCompletion,
  FleetSnapshot,
  FleetStateHistoryResponse,
  FleetWorkerNode
} from './protocol.ts'
import { FleetEngine, deriveBotState } from './worker.ts'

const BASE_NOW = 1_798_890_000_000

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

function makeBotDir(root: string, dirName: string, name: string): string {
  const dir = path.join(root, dirName)
  fs.mkdirSync(dir, { recursive: true })
  fs.writeFileSync(path.join(dir, 'bot.json'), JSON.stringify({ name, agent: 'codex' }), 'utf8')
  fs.writeFileSync(path.join(dir, 'SOUL.md'), `# ${name}\n\nTest bot ${name}.\n`, 'utf8')
  return fs.realpathSync(dir)
}

function createFakeOrca() {
  const storageMap = new Map<string, unknown>()
  const rpcHandlers = new Map<string, (input: unknown, ctx: unknown) => unknown>()
  const eventHandlers = new Map<string, Array<(ev: unknown) => void>>()
  const statusBarUpdates: unknown[] = []

  const orca = {
    api: { major: 1, minor: 10 },
    grantedCapabilities: ['workspace:read', 'workspace:write', 'agent:read', 'storage:own'],
    log() {},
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
    statusBar: {
      set(payload: unknown) {
        statusBarUpdates.push(payload)
      }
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
      async call(method: string) {
        if (method === 'workspace.list') return { workspaces: [], truncated: false }
        if (method === 'agents.list') return { agents: [] }
        return {}
      }
    }
  }

  return {
    orca: orca as unknown as OrcaWorkerApi,
    statusBarUpdates,
    async request<T = unknown>(name: string, input?: unknown): Promise<T> {
      const h = rpcHandlers.get(name)
      assert.ok(h, `Missing RPC handler: ${name}`)
      return (await h(input, {
        panel: { id: 'p-1', surface: 'panel', contributionId: 'fleet' },
        signal: new AbortController().signal
      })) as T
    },
    emit<K extends PluginEventName>(name: K, payload: PluginEvents[K]) {
      for (const fn of eventHandlers.get(name) ?? []) fn(payload)
    }
  }
}

function makeBotItem(overrides: Partial<FleetBotItem> = {}): FleetBotItem {
  return {
    uid: overrides.uid ?? 'item-uid-1',
    number: overrides.number ?? 1254,
    status: overrides.status ?? 'in_progress',
    title: overrides.title ?? 'Fix MR !345 CI gate',
    doneMeans: overrides.doneMeans ?? null,
    question: overrides.question ?? null,
    wait: overrides.wait ?? null,
    chatId: overrides.chatId ?? '706699b4-1111-4000-8000-000000000001',
    chatKind: overrides.chatKind ?? 'home',
    prLink: overrides.prLink ?? null,
    dispatchRefs: overrides.dispatchRefs ?? [],
    createdAt: overrides.createdAt ?? BASE_NOW - 60_000,
    updatedAt: overrides.updatedAt ?? BASE_NOW - 10_000
  }
}

function makeKanbanItem(overrides: Partial<FleetKanbanItem> = {}): FleetKanbanItem {
  return {
    uid: overrides.uid ?? 'k-item-1',
    number: overrides.number ?? 1,
    status: overrides.status ?? 'in_progress',
    title: overrides.title ?? 'Task item',
    doneMeans: overrides.doneMeans ?? null,
    question: overrides.question ?? null,
    waitText: overrides.waitText ?? null,
    waitAt: overrides.waitAt ?? null,
    chatId: overrides.chatId ?? 'chat-home-1',
    chatKind: overrides.chatKind ?? 'home',
    prLink: overrides.prLink ?? null,
    dispatchRefs: overrides.dispatchRefs ?? [],
    createdAt: overrides.createdAt ?? BASE_NOW - 30_000,
    updatedAt: overrides.updatedAt ?? BASE_NOW - 5_000
  }
}

function makeWorkerNode(overrides: Partial<FleetWorkerNode> = {}): FleetWorkerNode {
  return {
    id: overrides.id ?? 'wk-1',
    workspaceListId: overrides.workspaceListId ?? null,
    worktreeId: overrides.worktreeId ?? 'wt-1',
    path: overrides.path ?? '/tmp/wt-1',
    name: overrides.name ?? 'wt-1',
    repo: overrides.repo ?? 'repo',
    branch: overrides.branch ?? 'feat/test',
    agent: overrides.agent ?? 'codex',
    state: overrides.state ?? 'working',
    taskTitle: overrides.taskTitle ?? 'Worker task',
    terminalId: overrides.terminalId ?? null,
    sessionId: overrides.sessionId ?? null,
    paneKey: overrides.paneKey ?? null,
    dispatchId: overrides.dispatchId ?? null,
    taskId: overrides.taskId ?? null,
    originChatId: overrides.originChatId ?? null,
    prLink: overrides.prLink ?? null,
    lastActivityAt: overrides.lastActivityAt ?? BASE_NOW - 2_000
  }
}

function makeFleetBotNode(overrides: Partial<FleetBotNode> = {}): FleetBotNode {
  const needsYouItems: FleetNeedsYouItem[] = overrides.needsYouItems ?? []
  const workers: FleetWorkerNode[] = overrides.workers ?? []
  return {
    id: overrides.id ?? 'bot-1',
    dirName: overrides.dirName ?? 'bot-1',
    name: overrides.name ?? 'Bot 1',
    agent: overrides.agent ?? 'codex',
    workspaceListId: overrides.workspaceListId ?? null,
    path: overrides.path ?? '/tmp/bots/bot-1',
    avatarKey: overrides.avatarKey ?? null,
    avatarColor: overrides.avatarColor ?? '#3b82f6',
    groupId: overrides.groupId ?? 'grp-uncategorized',
    groupLocked: overrides.groupLocked ?? false,
    state: overrides.state ?? 'idle',
    unread: overrides.unread ?? false,
    needsYouCount: overrides.needsYouCount ?? needsYouItems.length,
    needsYouItems,
    waitingCount: overrides.waitingCount ?? 0,
    plannedCount: overrides.plannedCount ?? 0,
    inProgressCount: overrides.inProgressCount ?? 0,
    waitingLabel: overrides.waitingLabel ?? null,
    peerEdges: overrides.peerEdges ?? [],
    runningWorkerCount:
      overrides.runningWorkerCount ?? workers.filter((w) => w.state === 'working').length,
    workers,
    lastActivityAt: overrides.lastActivityAt ?? BASE_NOW - 10_000,
    justFinishedAt: overrides.justFinishedAt ?? null,
    specialty: overrides.specialty ?? ''
  }
}

// ============================================================================
// Minimal Isolated Fake DOM for UnifiedFlowStageController Tests
// ============================================================================

class MiniClassList {
  private readonly set = new Set<string>()
  private readonly onSync: () => void
  constructor(onSync: () => void) {
    this.onSync = onSync
  }
  setFromString(raw: string): void {
    this.set.clear()
    for (const part of raw.split(/\s+/)) {
      if (part) this.set.add(part)
    }
  }
  toString(): string {
    return [...this.set].join(' ')
  }
  add(...tokens: string[]): void {
    for (const t of tokens) if (t) this.set.add(t)
    this.onSync()
  }
  remove(...tokens: string[]): void {
    for (const t of tokens) this.set.delete(t)
    this.onSync()
  }
  contains(token: string): boolean {
    return this.set.has(token)
  }
  toggle(token: string, force?: boolean): boolean {
    const next = force !== undefined ? Boolean(force) : !this.set.has(token)
    if (next) this.set.add(token)
    else this.set.delete(token)
    this.onSync()
    return next
  }
}

function camelToKebab(k: string): string {
  return k.replace(/[A-Z]/g, (m) => `-${m.toLowerCase()}`)
}

class MiniDomElement {
  readonly tagName: string
  children: MiniDomElement[] = []
  parentElement: MiniDomElement | null = null
  attrs = new Map<string, string>()
  listeners = new Map<string, Array<(ev: unknown) => void>>()
  styleProps = new Map<string, string>()
  style: Record<string, unknown>
  dataset: Record<string, string>
  classList: MiniClassList
  private _text = ''
  title = ''
  tabIndex = -1
  type = ''
  disabled = false

  constructor(tag: string) {
    this.tagName = tag.toUpperCase()
    this.classList = new MiniClassList(() => {
      const s = this.classList.toString()
      if (s) this.attrs.set('class', s)
      else this.attrs.delete('class')
    })
    this.style = new Proxy(
      {
        setProperty: (k: string, v: string) => {
          this.styleProps.set(k, v)
        },
        getPropertyValue: (k: string) => this.styleProps.get(k) ?? ''
      },
      {
        get: (t, p) => {
          if (typeof p === 'string' && p in t) return (t as Record<string, unknown>)[p]
          return typeof p === 'string' ? this.styleProps.get(p) ?? '' : ''
        },
        set: (_t, p, v) => {
          if (typeof p === 'string') this.styleProps.set(p, String(v))
          return true
        }
      }
    )
    this.dataset = new Proxy({} as Record<string, string>, {
      get: (_t, p) => {
        if (typeof p !== 'string') return undefined
        return this.attrs.get(`data-${camelToKebab(p)}`)
      },
      set: (_t, p, v) => {
        if (typeof p === 'string') this.attrs.set(`data-${camelToKebab(p)}`, String(v))
        return true
      },
      deleteProperty: (_t, p) => {
        if (typeof p === 'string') this.attrs.delete(`data-${camelToKebab(p)}`)
        return true
      }
    })
  }

  get className(): string {
    return this.classList.toString()
  }
  set className(v: string) {
    this.classList.setFromString(v)
    if (v) this.attrs.set('class', v)
    else this.attrs.delete('class')
  }
  get textContent(): string {
    if (this.children.length === 0) return this._text
    return this._text + this.children.map((c) => c.textContent).join('')
  }
  set textContent(v: string) {
    this._text = String(v ?? '')
    this.children = []
  }
  setAttribute(name: string, value: string): void {
    this.attrs.set(name, String(value))
    if (name === 'class') this.classList.setFromString(String(value))
  }
  getAttribute(name: string): string | null {
    return this.attrs.get(name) ?? null
  }
  removeAttribute(name: string): void {
    this.attrs.delete(name)
  }
  appendChild(child: MiniDomElement): MiniDomElement {
    if (child.tagName === '#FRAGMENT') {
      for (const grand of [...child.children]) this.appendChild(grand)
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
  replaceChildren(...nodes: MiniDomElement[]): void {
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
  addEventListener(type: string, fn: (ev: unknown) => void): void {
    const arr = this.listeners.get(type) ?? []
    arr.push(fn)
    this.listeners.set(type, arr)
  }
  removeEventListener(type: string, fn: (ev: unknown) => void): void {
    const arr = this.listeners.get(type)
    if (!arr) return
    const idx = arr.indexOf(fn)
    if (idx >= 0) arr.splice(idx, 1)
  }
  click(): void {
    const ev = {
      target: this,
      stopPropagation() {},
      preventDefault() {}
    }
    for (const fn of this.listeners.get('click') ?? []) fn(ev)
  }
  getBoundingClientRect() {
    return { left: 0, top: 0, right: 100, bottom: 40, width: 100, height: 40 }
  }
  matchesSimple(sel: string): boolean {
    const parts = sel.match(/(\.[A-Za-z0-9_-]+|\[[^\]]+\]|[A-Za-z0-9_-]+)/g)
    if (!parts) return false
    for (const part of parts) {
      if (part.startsWith('.')) {
        if (!this.classList.contains(part.slice(1))) return false
      } else if (part.startsWith('[')) {
        const m = /^\[([^=\]]+)(?:="([^"]*)")?\]$/.exec(part)
        if (!m) return false
        const val = this.attrs.get(m[1])
        if (m[2] === undefined) {
          if (val === undefined) return false
        } else if (val !== m[2]) {
          return false
        }
      } else if (this.tagName !== part.toUpperCase()) {
        return false
      }
    }
    return true
  }
  matchesSelector(selector: string): boolean {
    const groups = selector.split(',').map((s) => s.trim())
    for (const group of groups) {
      const tokens = group.split(/\s+/).filter(Boolean)
      if (tokens.length === 0) continue
      if (!this.matchesSimple(tokens[tokens.length - 1])) continue
      if (tokens.length === 1) return true
      let cur: MiniDomElement | null = this.parentElement
      let ti = tokens.length - 2
      while (cur && ti >= 0) {
        if (cur.matchesSimple(tokens[ti])) ti -= 1
        cur = cur.parentElement
      }
      if (ti < 0) return true
    }
    return false
  }
  closest(selector: string): MiniDomElement | null {
    let cur: MiniDomElement | null = this
    while (cur) {
      if (cur.matchesSelector(selector)) return cur
      cur = cur.parentElement
    }
    return null
  }
  querySelectorAll(selector: string): MiniDomElement[] {
    const out: MiniDomElement[] = []
    const walk = (node: MiniDomElement) => {
      for (const ch of node.children) {
        if (ch.matchesSelector(selector)) out.push(ch)
        walk(ch)
      }
    }
    walk(this)
    return out
  }
  querySelector(selector: string): MiniDomElement | null {
    return this.querySelectorAll(selector)[0] ?? null
  }
}

function installFakeDom() {
  const prevDoc = (globalThis as Record<string, unknown>).document
  const prevWin = (globalThis as Record<string, unknown>).window
  const docListeners = new Map<string, Array<(ev: unknown) => void>>()
  const fakeDoc = {
    createElement(tag: string) {
      return new MiniDomElement(tag)
    },
    createElementNS(_ns: string, tag: string) {
      return new MiniDomElement(tag)
    },
    createDocumentFragment() {
      return new MiniDomElement('#FRAGMENT')
    },
    createTextNode(text: string) {
      const node = new MiniDomElement('#TEXT')
      node.textContent = text
      return node
    },
    addEventListener(type: string, fn: (ev: unknown) => void) {
      const arr = docListeners.get(type) ?? []
      arr.push(fn)
      docListeners.set(type, arr)
    },
    removeEventListener(type: string, fn: (ev: unknown) => void) {
      const arr = docListeners.get(type)
      if (!arr) return
      const idx = arr.indexOf(fn)
      if (idx >= 0) arr.splice(idx, 1)
    }
  }
  ;(globalThis as Record<string, unknown>).document = fakeDoc
  ;(globalThis as Record<string, unknown>).window = {
    getSelection: () => null,
    matchMedia: () => ({ matches: false })
  }
  const host = new MiniDomElement('div')
  return {
    host,
    cleanup() {
      if (prevDoc === undefined) delete (globalThis as Record<string, unknown>).document
      else (globalThis as Record<string, unknown>).document = prevDoc
      if (prevWin === undefined) delete (globalThis as Record<string, unknown>).window
      else (globalThis as Record<string, unknown>).window = prevWin
    }
  }
}

function readStationCount(el: MiniDomElement): number {
  const direct = el.getAttribute('data-flow-count')
  if (direct !== null && /^\d+$/.test(direct.trim())) {
    return Number(direct.trim())
  }
  const cnt = el.querySelector('[data-flow-station-count]')
  assert.ok(cnt, `Missing count on station ${el.getAttribute('data-flow-station')}`)
  return Number(cnt.textContent.trim())
}

// ============================================================================
// 1. Fix A: Live Worker Ownership via item.dispatchRefs Reverse Lookup
// ============================================================================

describe('Fix A: Live worker attribution via in-memory item.dispatchRefs reverse lookup', () => {
  it('A1. attributes live worker to owning bot when Side Chat settled and worktree has no botName (plain ctx_ and prefixed dispatch:ctx_)', async () => {
    const tmpBots = fs.mkdtempSync(path.join(os.tmpdir(), 'bf-fix-a1-'))
    let engine: FleetEngine | null = null
    try {
      const sipxDir = makeBotDir(tmpBots, 'sipx-agent', 'sipx agent')
      const otherDir = makeBotDir(tmpBots, 'other-bot', 'Other Bot')
      const workerWtPath = '/tmp/ai3-sipx-ops-phase1'
      const settledSideChatId = '25438ecf-7b11-400a-a675-1f043f7788b2'
      const homeChatId = '706699b4-1111-4000-8000-000000000001'
      const fake = createFakeOrca()

      engine = new FleetEngine(fake.orca, {
        botsRoot: tmpBots,
        enableWatchers: false,
        now: () => BASE_NOW,
        cliExecFn: async () => ({ ok: true, result: { items: [], worktrees: [], workers: [], messages: [] } })
      })

      await engine.start()
      const initialSnap = engine.buildSnapshot()
      const sipxBot = initialSnap.bots.find((b) => b.name === 'sipx agent')!
      const otherBot = initialSnap.bots.find((b) => b.name === 'Other Bot')!
      assert.ok(sipxBot && otherBot)

      // Sync sipx agent's open in_progress item referencing ctx_4a273c88da1f
      engine.applyOpenItems(
        sipxBot.id,
        {
          needsYouItems: [],
          waitingItems: [],
          plannedItems: [],
          inProgressItems: [
            makeBotItem({
              uid: 'item-1254',
              number: 1254,
              status: 'in_progress',
              title: 'SIPX Ops Phase 1 MR !345 CI',
              chatId: homeChatId,
              chatKind: 'home',
              dispatchRefs: ['ctx_4a273c88da1f']
            })
          ],
          allItems: [
            makeBotItem({
              uid: 'item-1254',
              number: 1254,
              status: 'in_progress',
              title: 'SIPX Ops Phase 1 MR !345 CI',
              chatId: homeChatId,
              chatKind: 'home',
              dispatchRefs: ['ctx_4a273c88da1f']
            })
          ]
        },
        BASE_NOW - 5_000
      )

      // worktree ps only sees sipx Home chat (done); settled Side Chat 25438ecf is ABSENT;
      // worker worktree has botName: null and parentPaneKey pointing to the settled Side Chat.
      engine.applyWorktreePsSnapshot(
        [
          {
            worktreeId: 'folder:sipx',
            path: sipxDir,
            displayName: 'sipx agent',
            repo: null,
            branch: null,
            botName: 'sipx agent',
            botHome: true,
            status: 'inactive',
            unread: false,
            lastActivityAt: BASE_NOW - 20_000,
            prLink: null,
            agents: [
              {
                state: 'done',
                agentType: 'codex',
                taskTitle: 'Home',
                displayName: 'Home',
                conversationName: 'Home',
                paneKey: `structured-agent-session-${homeChatId}:main`,
                orcaSessionId: homeChatId,
                updatedAt: BASE_NOW - 20_000,
                activity: { status: 'done', unread: false, title: 'Home', sortAt: BASE_NOW - 20_000 }
              }
            ]
          },
          {
            worktreeId: 'folder:other',
            path: otherDir,
            displayName: 'Other Bot',
            repo: null,
            branch: null,
            botName: 'Other Bot',
            botHome: true,
            status: 'inactive',
            unread: false,
            lastActivityAt: BASE_NOW - 30_000,
            prLink: null,
            agents: []
          },
          {
            worktreeId: 'wt:sipx-ops',
            path: workerWtPath,
            displayName: 'ai3-sipx-ops-phase1',
            repo: 'ai3-sipx',
            branch: 'feat/sipx-ops-phase1',
            botName: null,
            botHome: false,
            status: 'working',
            unread: false,
            lastActivityAt: BASE_NOW - 1_000,
            prLink: null,
            agents: [
              {
                state: 'working',
                agentType: 'codex',
                taskTitle: 'Fix MR !345 verify_source_gates',
                displayName: null,
                conversationName: null,
                paneKey: 'structured-agent-session-worker-1:pane',
                parentPaneKey: `structured-agent-session-${settledSideChatId}:pane`,
                orcaSessionId: 'worker-sess-1',
                updatedAt: BASE_NOW - 1_000
              }
            ]
          }
        ],
        [
          {
            dispatchId: 'ctx_4a273c88da1f',
            taskId: 'task_bb098ed600f2',
            state: 'ready',
            outcome: 'in_progress',
            liveness: 'live',
            agent: 'codex',
            terminal: 'structworker_aaa111',
            terminalState: 'active',
            workspaceId: 'wt:sipx-ops',
            workspacePath: workerWtPath
          }
        ],
        BASE_NOW
      )

      const snap1 = engine.buildSnapshot()
      const sipx1 = snap1.bots.find((b) => b.id === sipxBot.id)!
      assert.equal(sipx1.state, 'running', 'sipx agent must recover state === running via item.dispatchRefs')
      assert.equal(sipx1.runningWorkerCount, 1, 'sipx agent must have runningWorkerCount === 1')
      assert.equal(sipx1.workers.length, 1)
      assert.equal(sipx1.workers[0].dispatchId, 'ctx_4a273c88da1f')
      assert.equal(sipx1.workers[0].originChatId, settledSideChatId)

      // Variant: prefixed & mixed-case/whitespace `  DISPATCH:CTX_4A273C88DA1F  ` in item.dispatchRefs
      engine.applyOpenItems(
        sipxBot.id,
        {
          needsYouItems: [],
          waitingItems: [],
          plannedItems: [],
          inProgressItems: [
            makeBotItem({
              uid: 'item-1254',
              number: 1254,
              status: 'in_progress',
              title: 'SIPX Ops Phase 1 MR !345 CI',
              chatId: homeChatId,
              chatKind: 'home',
              dispatchRefs: ['  DISPATCH:CTX_4A273C88DA1F  ']
            })
          ],
          allItems: []
        },
        BASE_NOW + 1_000
      )

      engine.applyWorktreePsSnapshot(
        [
          {
            worktreeId: 'wt:sipx-ops',
            path: workerWtPath,
            displayName: 'ai3-sipx-ops-phase1',
            repo: 'ai3-sipx',
            branch: 'feat/sipx-ops-phase1',
            botName: null,
            botHome: false,
            status: 'working',
            unread: false,
            lastActivityAt: BASE_NOW + 2_000,
            prLink: null,
            agents: [
              {
                state: 'working',
                agentType: 'codex',
                taskTitle: 'Fix MR !345 verify_source_gates',
                displayName: null,
                conversationName: null,
                paneKey: 'structured-agent-session-worker-1:pane',
                parentPaneKey: null,
                orcaSessionId: 'worker-sess-1',
                dispatchId: 'dispatch:ctx_4a273c88da1f',
                updatedAt: BASE_NOW + 2_000
              }
            ]
          }
        ],
        [
          {
            dispatchId: 'ctx_4a273c88da1f',
            taskId: 'task_bb098ed600f2',
            state: 'ready',
            outcome: 'in_progress',
            liveness: 'live',
            agent: 'codex',
            terminal: 'structworker_aaa111',
            terminalState: 'active',
            workspaceId: 'wt:sipx-ops',
            workspacePath: workerWtPath
          }
        ],
        BASE_NOW + 2_000
      )

      const snap2 = engine.buildSnapshot()
      const sipx2 = snap2.bots.find((b) => b.id === sipxBot.id)!
      assert.equal(sipx2.state, 'running', 'Normalized dispatch: prefix must also attribute live worker')
      assert.equal(sipx2.runningWorkerCount, 1)
      assert.equal(
        sipx2.workers[0].originChatId,
        homeChatId,
        'When parentPaneKey is absent, originChatId should fall back to item chatId'
      )
    } finally {
      engine?.dispose()
      fs.rmSync(tmpBots, { recursive: true, force: true })
    }
  })

  it('A2. defends conservatively against cross-bot duplicate dispatchRef collisions and respects live session > dispatchRef > static priority', async () => {
    const tmpBots = fs.mkdtempSync(path.join(os.tmpdir(), 'bf-fix-a2-'))
    let engine: FleetEngine | null = null
    try {
      const botADir = makeBotDir(tmpBots, 'bot-a', 'Bot Alpha')
      const botBDir = makeBotDir(tmpBots, 'bot-b', 'Bot Beta')
      const fake = createFakeOrca()

      engine = new FleetEngine(fake.orca, {
        botsRoot: tmpBots,
        enableWatchers: false,
        now: () => BASE_NOW,
        cliExecFn: async () => ({ ok: true, result: { items: [], worktrees: [], workers: [], messages: [] } })
      })

      await engine.start()
      const snap0 = engine.buildSnapshot()
      const botA = snap0.bots.find((b) => b.name === 'Bot Alpha')!
      const botB = snap0.bots.find((b) => b.name === 'Bot Beta')!

      // Both Bot A and Bot B claim the SAME dispatchRef (one with dispatch: prefix) -> MUST be treated as ambiguous!
      engine.applyOpenItems(
        botA.id,
        {
          needsYouItems: [],
          waitingItems: [],
          plannedItems: [],
          inProgressItems: [
            makeBotItem({ uid: 'a-dup', dispatchRefs: ['ctx_ambiguous_1', 'ctx_unique_a'] })
          ],
          allItems: []
        },
        BASE_NOW - 2_000
      )
      engine.applyOpenItems(
        botB.id,
        {
          needsYouItems: [],
          waitingItems: [],
          plannedItems: [],
          inProgressItems: [
            makeBotItem({ uid: 'b-dup', dispatchRefs: ['dispatch:CTX_AMBIGUOUS_1'] })
          ],
          allItems: []
        },
        BASE_NOW - 2_000
      )

      const ambigWtPath = '/tmp/wt-ambig'
      const priorityWtPath = '/tmp/wt-priority'
      const liveBSessionId = 'bbbbbbbb-1111-4000-8000-000000000002'

      engine.applyWorktreePsSnapshot(
        [
          {
            worktreeId: 'folder:a',
            path: botADir,
            displayName: 'Bot Alpha',
            repo: null,
            branch: null,
            botName: 'Bot Alpha',
            botHome: true,
            status: 'inactive',
            unread: false,
            lastActivityAt: BASE_NOW - 5_000,
            prLink: null,
            agents: []
          },
          {
            worktreeId: 'folder:b',
            path: botBDir,
            displayName: 'Bot Beta',
            repo: null,
            branch: null,
            botName: 'Bot Beta',
            botHome: true,
            status: 'inactive',
            unread: false,
            lastActivityAt: BASE_NOW - 5_000,
            prLink: null,
            agents: [
              {
                state: 'done',
                agentType: 'codex',
                taskTitle: 'Live Side Chat B',
                displayName: null,
                conversationName: null,
                paneKey: `structured-agent-session-${liveBSessionId}:pane`,
                orcaSessionId: liveBSessionId,
                updatedAt: BASE_NOW - 5_000
              }
            ]
          },
          // Ambiguous dispatchRef with no botName & no live session -> MUST NOT be assigned to either bot
          {
            worktreeId: 'wt:ambig',
            path: ambigWtPath,
            displayName: 'wt-ambig',
            repo: 'repo',
            branch: 'feat/ambig',
            botName: null,
            botHome: false,
            status: 'working',
            unread: false,
            lastActivityAt: BASE_NOW,
            prLink: null,
            agents: [
              {
                state: 'working',
                agentType: 'codex',
                taskTitle: 'Ambiguous worker',
                displayName: null,
                conversationName: null,
                paneKey: 'pane-ambig',
                parentPaneKey: null,
                orcaSessionId: 'sess-ambig',
                updatedAt: BASE_NOW
              }
            ]
          },
          // Shared worktree with static botName = Bot Beta, hosting 2 workers:
          // - worker 1: settled Side Chat + dispatchId ctx_unique_a -> MUST go to Bot Alpha (dispatchRef > static botName, NOT hijacked by sibling worker 2!)
          // - worker 2: live parentPaneKey -> Bot Beta -> MUST go to Bot Beta (live session > dispatchRef)
          {
            worktreeId: 'wt:priority',
            path: priorityWtPath,
            displayName: 'wt-priority',
            repo: 'repo',
            branch: 'feat/shared',
            botName: 'Bot Beta',
            botHome: false,
            status: 'working',
            unread: false,
            lastActivityAt: BASE_NOW,
            prLink: null,
            agents: [
              {
                state: 'working',
                agentType: 'codex',
                taskTitle: 'Alpha dispatch worker',
                displayName: null,
                conversationName: null,
                paneKey: 'pane-w1',
                parentPaneKey: 'structured-agent-session-aaaaaaaa-0000-4000-8000-000000000099:pane',
                orcaSessionId: 'sess-w1',
                dispatchId: 'ctx_unique_a',
                updatedAt: BASE_NOW
              },
              {
                state: 'working',
                agentType: 'codex',
                taskTitle: 'Beta live-parent worker',
                displayName: null,
                conversationName: null,
                paneKey: 'pane-w2',
                parentPaneKey: `structured-agent-session-${liveBSessionId}:pane`,
                orcaSessionId: 'sess-w2',
                dispatchId: 'ctx_unique_a',
                updatedAt: BASE_NOW
              }
            ]
          }
        ],
        [
          {
            dispatchId: 'ctx_ambiguous_1',
            taskId: 't-ambig',
            state: 'ready',
            outcome: 'in_progress',
            liveness: 'live',
            agent: 'codex',
            terminal: 'structworker_ambig',
            terminalState: 'active',
            workspaceId: 'wt:ambig',
            workspacePath: ambigWtPath
          },
          {
            dispatchId: 'ctx_unique_a',
            taskId: 't-w1',
            state: 'ready',
            outcome: 'in_progress',
            liveness: 'live',
            agent: 'codex',
            terminal: 'structworker_w1',
            terminalState: 'active',
            workspaceId: 'wt:priority',
            workspacePath: priorityWtPath
          },
          {
            dispatchId: 'ctx_live_b',
            taskId: 't-w2',
            state: 'ready',
            outcome: 'in_progress',
            liveness: 'live',
            agent: 'codex',
            terminal: 'structworker_w2',
            terminalState: 'active',
            workspaceId: 'wt:priority',
            workspacePath: priorityWtPath
          }
        ],
        BASE_NOW
      )

      const snap1 = engine.buildSnapshot()
      const a1 = snap1.bots.find((b) => b.id === botA.id)!
      const b1 = snap1.bots.find((b) => b.id === botB.id)!

      assert.equal(
        a1.workers.some((w) => w.dispatchId === 'ctx_ambiguous_1'),
        false,
        'Ambiguous dispatchRef must NOT be assigned to Bot Alpha'
      )
      assert.equal(
        b1.workers.some((w) => w.dispatchId === 'ctx_ambiguous_1'),
        false,
        'Ambiguous dispatchRef must NOT be assigned to Bot Beta'
      )
      assert.equal(
        a1.workers.some((w) => w.dispatchId === 'ctx_unique_a'),
        true,
        'Worker 1 must attribute to Bot Alpha via dispatchRef over static worktree.botName and sibling live session'
      )
      assert.equal(
        b1.workers.some((w) => w.sessionId === 'sess-w2'),
        true,
        'Worker 2 must attribute to Bot Beta via live parentPaneKey even if agent carried conflicting dispatchId'
      )
    } finally {
      engine?.dispose()
      fs.rmSync(tmpBots, { recursive: true, force: true })
    }
  })

  it('A3. direct unit check: resolveWorktreeWorkerOwnerBot uses dispatchOwnerLookup strictly between live sessionLookup and static botName', () => {
    const owner = resolveWorktreeWorkerOwnerBot({
      worktree: {
        path: '/tmp/wt-direct',
        botName: 'Static Bot',
        botHome: false,
        lastActivityAt: BASE_NOW,
        agents: [
          {
            orcaSessionId: 'sess-direct',
            state: 'working',
            parentPaneKey: 'structured-agent-session-11111111-2222-4333-8444-555555555555:pane',
            updatedAt: BASE_NOW
          }
        ]
      },
      dispatchId: '  dispatch:CTX_DIRECT_1  ',
      dispatchOwnerLookup: new Map([
        [
          'ctx_direct_1',
          {
            botId: 'bot-dispatch',
            botName: 'Dispatch Bot',
            originChatId: 'home-chat-fallback'
          }
        ]
      ]),
      sessionLookup: new Map(),
      botIdByPath: new Map(),
      botIdByNameLower: new Map([
        ['static bot', 'bot-static'],
        ['dispatch bot', 'bot-dispatch']
      ]),
      botNameById: new Map([
        ['bot-static', 'Static Bot'],
        ['bot-dispatch', 'Dispatch Bot']
      ])
    } as Parameters<typeof resolveWorktreeWorkerOwnerBot>[0])

    assert.ok(owner)
    assert.equal(owner.botId, 'bot-dispatch')
    assert.equal(owner.botName, 'Dispatch Bot')
    assert.equal(owner.originChatId, '11111111-2222-4333-8444-555555555555')
  })

  it('A4. buildDispatchOwnerLookup keeps same-bot duplicate refs across buckets and buildWorkerOwnerLookup resolves structworker via dispatchOwnerLookup', () => {
    const dispatchLookup = buildDispatchOwnerLookup([
      {
        botId: 'bot-sipx',
        botName: 'sipx agent',
        inProgressItems: [
          makeBotItem({ uid: 'ip-1', chatId: 'chat-home-1', dispatchRefs: ['ctx_same_bot'] })
        ],
        waitingItems: [
          makeBotItem({ uid: 'w-1', status: 'waiting', chatId: 'chat-side-2', dispatchRefs: ['DISPATCH:ctx_same_bot'] })
        ]
      }
    ])
    assert.equal(dispatchLookup.get('ctx_same_bot')?.botId, 'bot-sipx')
    assert.equal(dispatchLookup.get('ctx_same_bot')?.originChatId, 'chat-home-1')

    const workerLookup = buildWorkerOwnerLookup(
      [
        {
          terminal: 'structworker_sipx-live-42',
          workspacePath: '/tmp/no-bot-wt',
          dispatchId: 'ctx_same_bot',
          state: 'ready',
          outcome: 'in_progress',
          liveness: 'live'
        }
      ],
      [
        {
          path: '/tmp/no-bot-wt',
          botName: null,
          botHome: false,
          lastActivityAt: BASE_NOW,
          agents: [
            {
              orcaSessionId: 'sess-w-42',
              state: 'working',
              parentPaneKey: 'structured-agent-session-aaaaaaaa-1111-4000-8000-000000000042:pane',
              updatedAt: BASE_NOW
            }
          ]
        }
      ],
      new Map(),
      new Map([['sipx agent', 'bot-sipx']]),
      new Map([['bot-sipx', 'sipx agent']]),
      new Map(),
      dispatchLookup
    )
    const entry = workerLookup.get('structworker_sipx-live-42')
    assert.ok(entry, 'buildWorkerOwnerLookup must resolve structworker via dispatchOwnerLookup')
    assert.equal(entry.botId, 'bot-sipx')
    assert.equal(entry.originChatId, 'aaaaaaaa-1111-4000-8000-000000000042')
  })

  it('A5. shared worktree with paired live sibling agent (Bot A) and unpaired orch worker carrying dispatchId (Bot B) attributes Bot B cleanly in both applyWorktreePsSnapshot and buildWorkerOwnerLookup', async () => {
    const tmpBots = fs.mkdtempSync(path.join(os.tmpdir(), 'bf-fix-a5-'))
    let engine: FleetEngine | null = null
    try {
      const botADir = makeBotDir(tmpBots, 'bot-a', 'Bot Alpha')
      const botBDir = makeBotDir(tmpBots, 'bot-b', 'Bot Beta')
      const sharedWtPath = '/tmp/wt-shared-unpaired'
      const liveASessionId = 'aaaaaaaa-1111-4000-8000-000000000001'
      const betaItemChatId = 'bbbbbbbb-2222-4000-8000-000000000002'
      const fake = createFakeOrca()

      engine = new FleetEngine(fake.orca, {
        botsRoot: tmpBots,
        enableWatchers: false,
        now: () => BASE_NOW,
        cliExecFn: async () => ({ ok: true, result: { items: [], worktrees: [], workers: [], messages: [] } })
      })

      await engine.start()
      const snap0 = engine.buildSnapshot()
      const botA = snap0.bots.find((b) => b.name === 'Bot Alpha')!
      const botB = snap0.bots.find((b) => b.name === 'Bot Beta')!

      engine.applyOpenItems(
        botB.id,
        {
          needsYouItems: [],
          waitingItems: [],
          plannedItems: [],
          inProgressItems: [
            makeBotItem({
              uid: 'item-b-unpaired',
              number: 901,
              title: 'Beta unpaired worker job',
              chatId: betaItemChatId,
              dispatchRefs: ['ctx_b_unpaired']
            })
          ],
          allItems: []
        },
        BASE_NOW - 1_000
      )

      const worktrees = [
        {
          worktreeId: 'folder:a',
          path: botADir,
          displayName: 'Bot Alpha',
          repo: null,
          branch: null,
          botName: 'Bot Alpha',
          botHome: true,
          status: 'inactive',
          unread: false,
          lastActivityAt: BASE_NOW - 5_000,
          prLink: null,
          agents: [
            {
              state: 'done' as const,
              agentType: 'codex',
              taskTitle: 'Alpha live session',
              displayName: null,
              conversationName: null,
              paneKey: `structured-agent-session-${liveASessionId}:pane`,
              orcaSessionId: liveASessionId,
              updatedAt: BASE_NOW - 5_000
            }
          ]
        },
        {
          worktreeId: 'folder:b',
          path: botBDir,
          displayName: 'Bot Beta',
          repo: null,
          branch: null,
          botName: 'Bot Beta',
          botHome: true,
          status: 'inactive',
          unread: false,
          lastActivityAt: BASE_NOW - 5_000,
          prLink: null,
          agents: []
        },
        {
          worktreeId: 'wt:shared',
          path: sharedWtPath,
          displayName: 'wt-shared',
          repo: 'repo',
          branch: 'feat/shared',
          botName: null,
          botHome: false,
          status: 'working',
          unread: false,
          lastActivityAt: BASE_NOW,
          prLink: null,
          // Only Bot A's worker is currently visible in worktree ps; Bot B's second worker is unpaired (candAgent === null)
          agents: [
            {
              state: 'working' as const,
              agentType: 'codex',
              taskTitle: 'Alpha paired worker',
              displayName: null,
              conversationName: null,
              paneKey: 'pane-a-1',
              parentPaneKey: `structured-agent-session-${liveASessionId}:pane`,
              orcaSessionId: 'sess-a-1',
              dispatchId: 'ctx_a_paired',
              updatedAt: BASE_NOW
            }
          ]
        }
      ]

      const orchWorkers = [
        {
          dispatchId: 'ctx_a_paired',
          taskId: 'task-a-1',
          state: 'ready',
          outcome: 'in_progress',
          liveness: 'live',
          agent: 'codex',
          terminal: 'structworker_a_paired',
          terminalState: 'active',
          workspaceId: 'wt:shared',
          workspacePath: sharedWtPath
        },
        {
          dispatchId: 'ctx_b_unpaired',
          taskId: 'task-b-2',
          state: 'ready',
          outcome: 'in_progress',
          liveness: 'live',
          agent: 'codex',
          terminal: 'structworker_b_unpaired',
          terminalState: 'active',
          workspaceId: 'wt:shared',
          workspacePath: sharedWtPath
        }
      ]

      engine.applyWorktreePsSnapshot(worktrees, orchWorkers, BASE_NOW)

      const snap1 = engine.buildSnapshot()
      const a1 = snap1.bots.find((b) => b.id === botA.id)!
      const b1 = snap1.bots.find((b) => b.id === botB.id)!

      assert.equal(a1.workers.length, 1, 'Bot Alpha must own only its paired worker, never hijack Bot Beta unpaired worker')
      assert.equal(a1.workers[0].dispatchId, 'ctx_a_paired')
      assert.equal(b1.state, 'running', 'Bot Beta must recover state === running for its unpaired dispatchId worker')
      assert.equal(b1.runningWorkerCount, 1)
      assert.equal(b1.workers.length, 1)
      assert.equal(b1.workers[0].dispatchId, 'ctx_b_unpaired')
      assert.equal(
        b1.workers[0].originChatId,
        betaItemChatId,
        'Unpaired Bot Beta worker must not inherit Bot Alpha sibling parentPaneKey as originChatId'
      )

      // Also verify buildWorkerOwnerLookup directly
      const dispatchLookup = buildDispatchOwnerLookup([
        {
          botId: botB.id,
          botName: botB.name,
          inProgressItems: [
            makeBotItem({ uid: 'item-b-unpaired', chatId: betaItemChatId, dispatchRefs: ['ctx_b_unpaired'] })
          ]
        }
      ])
      const workerLookup = buildWorkerOwnerLookup(
        orchWorkers,
        worktrees,
        new Map([
          [botADir, botA.id],
          [botBDir, botB.id]
        ]),
        new Map([
          ['bot alpha', botA.id],
          ['bot beta', botB.id]
        ]),
        new Map([
          [botA.id, botA.name],
          [botB.id, botB.name]
        ]),
        undefined,
        dispatchLookup
      )
      assert.equal(
        workerLookup.get('structworker_a_paired')?.botId,
        botA.id,
        'buildWorkerOwnerLookup must keep paired worker on Bot Alpha'
      )
      assert.equal(
        workerLookup.get('structworker_b_unpaired')?.botId,
        botB.id,
        'buildWorkerOwnerLookup must attribute unpaired dispatchId worker to Bot Beta, not sibling Bot Alpha'
      )
      assert.equal(
        workerLookup.get('structworker_b_unpaired')?.originChatId,
        betaItemChatId
      )
    } finally {
      engine?.dispose()
      fs.rmSync(tmpBots, { recursive: true, force: true })
    }
  })
})

// ============================================================================
// 2. Fix B1: Top 6 Workflow Station Counts === Bottom List Counts + Calm Guard
// ============================================================================

describe('Fix B1: Top workflow station counts match list rows 1:1 while preserving 1 Bot = 1 Token and calm guard', () => {
  it('B1.1 aligns all 7 station counts (wide + narrow) with exact rendered list rows, preserves 1 Bot = 1 Token, and adds zero extra subtitles', async () => {
    const dom = installFakeDom()
    const bots: FleetBotNode[] = [
      // Idle bot with an orphan in_progress item (e.g. unclosed item) -> 1 running row, bot token in idle
      makeFleetBotNode({
        id: 'bot-orphan',
        name: 'OrphanIdle',
        state: 'idle',
        inProgressCount: 1
      }),
      // Single running bot with 2 in_progress items AND 1 waiting item (waiting hidden behind running state)
      makeFleetBotNode({
        id: 'bot-multi',
        name: 'MultiRun',
        state: 'running',
        inProgressCount: 2,
        waitingCount: 1,
        runningWorkerCount: 1,
        workers: [makeWorkerNode({ id: 'wk-multi-1', dispatchId: 'ctx-multi-1', state: 'working' })]
      }),
      // running_needs_you bot with 2 needs_you items + 1 working worker -> token ONLY in needs_you, counts in BOTH needs_you (2) and running (1)
      makeFleetBotNode({
        id: 'bot-rny',
        name: 'DualGate',
        state: 'running_needs_you',
        needsYouCount: 2,
        needsYouItems: [
          { uid: 'ny-1', number: 101, title: 'Approve PR 1', question: 'Ship 1?', chatId: 'c1', chatKind: 'side', prLink: null },
          { uid: 'ny-2', number: 102, title: 'Approve PR 2', question: 'Ship 2?', chatId: 'c2', chatKind: 'side', prLink: null }
        ],
        runningWorkerCount: 1,
        workers: [makeWorkerNode({ id: 'wk-rny-1', state: 'working' })]
      }),
      // Running bot that also has 1 failed worker -> token in running, counts in running (1) AND error (1)
      makeFleetBotNode({
        id: 'bot-run-err',
        name: 'RunWithErr',
        state: 'running',
        runningWorkerCount: 1,
        workers: [
          makeWorkerNode({ id: 'wk-ok', state: 'working', taskTitle: 'Active job' }),
          makeWorkerNode({ id: 'wk-fail', state: 'failed', taskTitle: 'Failed job' })
        ]
      }),
      // Planned bot with 1 planned item + 2 automations -> planned count = 3
      makeFleetBotNode({
        id: 'bot-plan',
        name: 'Planner',
        state: 'planned',
        plannedCount: 1
      }),
      // Two just_finished bots: one has a recentCompletion, one does NOT -> done rows = 2 completions + 1 unmatched jf = 3
      makeFleetBotNode({
        id: 'bot-jf-matched',
        name: 'DoneMatched',
        state: 'just_finished',
        justFinishedAt: BASE_NOW - 5_000
      }),
      makeFleetBotNode({
        id: 'bot-jf-unmatched',
        name: 'DoneUnmatched',
        state: 'just_finished',
        justFinishedAt: BASE_NOW - 4_000
      })
    ]

    const recentCompletions: FleetRecentCompletion[] = [
      {
        id: 'comp-1',
        botId: 'bot-jf-matched',
        botName: 'DoneMatched',
        groupId: 'grp-uncategorized',
        completedAt: BASE_NOW - 5_000,
        summary: 'Shipped matched release',
        chatId: 'c-done-1',
        prLink: null,
        branch: null,
        outcome: 'success',
        readAt: null
      },
      {
        id: 'comp-2',
        botId: 'bot-orphan',
        botName: 'OrphanIdle',
        groupId: 'grp-uncategorized',
        completedAt: BASE_NOW - 120_000,
        summary: 'Earlier delivery',
        chatId: 'c-done-2',
        prLink: null,
        branch: null,
        outcome: 'success',
        readAt: BASE_NOW - 60_000
      }
    ]

    const kanbanData: FleetKanbanDataResponse = {
      generatedAt: BASE_NOW,
      seq: 1,
      bots: {
        'bot-orphan': {
          botId: 'bot-orphan',
          plannedItems: [],
          inProgressItems: [
            makeKanbanItem({ uid: 'orphan-ip-1', number: 1254, title: 'Orphan in-progress item' })
          ],
          waitingItems: [],
          needsYouItems: [],
          truncatedCounts: { planned: 0, inProgress: 0, waiting: 0, needsYou: 0 }
        },
        'bot-multi': {
          botId: 'bot-multi',
          plannedItems: [],
          inProgressItems: [
            makeKanbanItem({ uid: 'm-ip-1', number: 201, title: 'Multi task 1', dispatchRefs: ['ctx-multi-1'] }),
            makeKanbanItem({ uid: 'm-ip-2', number: 202, title: 'Multi task 2' })
          ],
          waitingItems: [
            makeKanbanItem({ uid: 'm-wait-1', number: 203, status: 'waiting', title: 'Waiting on review', waitText: 'Waiting review' })
          ],
          needsYouItems: [],
          truncatedCounts: { planned: 0, inProgress: 0, waiting: 0, needsYou: 0 }
        },
        'bot-rny': {
          botId: 'bot-rny',
          plannedItems: [],
          inProgressItems: [],
          waitingItems: [],
          needsYouItems: [
            makeKanbanItem({ uid: 'ny-1', number: 101, status: 'needs_you', title: 'Approve PR 1', question: 'Ship 1?' }),
            makeKanbanItem({ uid: 'ny-2', number: 102, status: 'needs_you', title: 'Approve PR 2', question: 'Ship 2?' })
          ],
          truncatedCounts: { planned: 0, inProgress: 0, waiting: 0, needsYou: 0 }
        },
        'bot-plan': {
          botId: 'bot-plan',
          plannedItems: [makeKanbanItem({ uid: 'p-1', number: 301, status: 'planned', title: 'Planned work' })],
          inProgressItems: [],
          waitingItems: [],
          needsYouItems: [],
          truncatedCounts: { planned: 0, inProgress: 0, waiting: 0, needsYou: 0 }
        }
      },
      automations: [
        { id: 'auto-1', name: 'Nightly audit', botId: 'bot-plan', kind: 'schedule', scheduleLabel: '0 2 * * *', nextRunAt: null },
        { id: 'auto-2', name: 'PR watcher', botId: 'bot-plan', kind: 'event', scheduleLabel: 'pr.opened', nextRunAt: null }
      ],
      automationsStatus: 'ok'
    }

    const stage = new UnifiedFlowStageController(dom.host as unknown as HTMLElement, {
      populateAvatarSlot: (slot, b) => {
        slot.textContent = b.name.slice(0, 2)
      },
      fetchFlowSplitRatio: async () => ({ ok: true, ratio: 0.38 }),
      persistFlowSplitRatio: async (r) => ({ ok: true, ratio: r }),
      fetchStateHistory: async () =>
        ({
          transitions: [],
          observedStateSinceByBotId: {},
          trackingSinceAt: BASE_NOW,
          capped: false
        }) as FleetStateHistoryResponse,
      fetchKanbanData: async () => kanbanData,
      onFocusBot: () => {},
      onFocusNeedsYou: () => {},
      onFocusWorker: () => {},
      onFocusPeerCollab: () => {},
      onFocusCompletion: () => {},
      onOpenBotDetail: () => {},
      onMarkAllCompletionsRead: () => {},
      now: () => BASE_NOW
    })

    try {
      stage.update({
        bots,
        recentCompletions,
        seq: 1,
        generatedAt: BASE_NOW,
        width: 960,
        height: 680,
        locale: 'en',
        msg: MESSAGES.en
      })
      await sleep(30)

      const wide = dom.host.querySelector('[data-flow-wide="1"]')!
      const narrow = dom.host.querySelector('[data-flow-narrow="1"]')!

      // Expected exact counts matching list rows:
      // planned: 1 item + 2 automations = 3
      // running: 1 (orphan item) + 2 (multi items) + 1 (rny worker) + 1 (run-err ok worker) = 5
      // needs_you: 2 (rny items)
      // waiting: 1 (multi waiting item, even though buckets.waiting.length === 0)
      // error: 1 (run-err failed worker, even though buckets.error.length === 0)
      // done: 2 recentCompletions + 1 unmatched just_finished bot = 3
      // idle: 1 (bot-orphan)
      const expectedCounts: Record<string, number> = {
        planned: 3,
        running: 5,
        needs_you: 2,
        waiting: 1,
        error: 1,
        done: 3,
        idle: 1
      }

      for (const [key, expected] of Object.entries(expectedCounts)) {
        const wideSt = wide.querySelector(`[data-flow-station="${key}"]`)!
        assert.ok(wideSt, `Expected wide station ${key}`)
        assert.equal(readStationCount(wideSt), expected, `Wide station "${key}" count must equal ${expected}`)

        const narrowSt = narrow.querySelector(`[data-flow-station="${key}"]`)!
        assert.ok(narrowSt, `Expected narrow pill ${key}`)
        assert.equal(readStationCount(narrowSt), expected, `Narrow pill "${key}" count must equal ${expected}`)

        // Click station and verify actual rendered list items === station count 1:1
        wideSt.click()
        const listPane = dom.host.querySelector('[data-flow-list-pane="1"]')!
        let renderedCount = 0
        if (key === 'needs_you') {
          renderedCount = listPane.querySelectorAll('[data-flow-urgent-card]').length
        } else if (key === 'done') {
          renderedCount = listPane.querySelectorAll('[data-flow-done-row]').length
        } else if (key === 'idle') {
          renderedCount = listPane.querySelectorAll('[data-flow-idle-bot]').length
        } else {
          renderedCount = listPane.querySelectorAll('[data-flow-task-row]').length
        }
        assert.equal(
          renderedCount,
          expected,
          `Clicking station "${key}" must render exact ${expected} rows matching station count`
        )

        // Verify R3 minimalism: orphan in_progress row must NOT gain an extra explanatory subtitle
        if (key === 'running') {
          const orphanRow = listPane.querySelector('[data-flow-task-row="bot-orphan:item:orphan-ip-1"]')!
          assert.ok(orphanRow, 'Expected orphan running row')
          assert.equal(
            orphanRow.querySelector('.bf-t-sub'),
            null,
            'Orphan in_progress row must NOT add explanatory subtitle (R3 minimalism)'
          )
        }
      }

      // Strict 1 Bot = 1 Token invariant across wide flow
      const wideTokens = wide
        .querySelectorAll('[data-flow-bot-id]')
        .map((t) => t.getAttribute('data-flow-bot-id'))
      assert.equal(
        new Set(wideTokens).size,
        bots.length,
        `Every bot must appear strictly once as a token (got ${JSON.stringify(wideTokens)})`
      )
      assert.equal(wideTokens.length, bots.length, 'No duplicate bot tokens across stations')
    } finally {
      stage.dispose()
      dom.cleanup()
    }
  })

  it('B1.2 prevents allDetoursCalm from collapsing when a running bot owns a waiting or error task row', async () => {
    const dom = installFakeDom()
    const bots: FleetBotNode[] = [
      makeFleetBotNode({
        id: 'bot-busy',
        name: 'BusyBot',
        state: 'running',
        runningWorkerCount: 1,
        waitingCount: 1,
        workers: [makeWorkerNode({ id: 'wk-busy', state: 'working' })]
      }),
      makeFleetBotNode({
        id: 'bot-idle',
        name: 'IdleBot',
        state: 'idle'
      })
    ]

    let currentKanban: FleetKanbanDataResponse = {
      generatedAt: BASE_NOW,
      seq: 1,
      bots: {
        'bot-busy': {
          botId: 'bot-busy',
          plannedItems: [],
          inProgressItems: [],
          waitingItems: [
            makeKanbanItem({ uid: 'w-hidden', number: 501, status: 'waiting', title: 'Hidden wait task', waitText: 'Waiting CI' })
          ],
          needsYouItems: [],
          truncatedCounts: { planned: 0, inProgress: 0, waiting: 0, needsYou: 0 }
        }
      },
      automations: [],
      automationsStatus: 'empty'
    }

    const stage = new UnifiedFlowStageController(dom.host as unknown as HTMLElement, {
      populateAvatarSlot: (slot, b) => {
        slot.textContent = b.name.slice(0, 2)
      },
      fetchFlowSplitRatio: async () => ({ ok: true, ratio: 0.38 }),
      persistFlowSplitRatio: async (r) => ({ ok: true, ratio: r }),
      fetchStateHistory: async () =>
        ({
          transitions: [],
          observedStateSinceByBotId: {},
          trackingSinceAt: BASE_NOW,
          capped: false
        }) as FleetStateHistoryResponse,
      fetchKanbanData: async () => currentKanban,
      onFocusBot: () => {},
      onFocusNeedsYou: () => {},
      onFocusWorker: () => {},
      onFocusPeerCollab: () => {},
      onFocusCompletion: () => {},
      onOpenBotDetail: () => {},
      onMarkAllCompletionsRead: () => {},
      now: () => BASE_NOW
    })

    try {
      stage.update({
        bots,
        recentCompletions: [],
        seq: 1,
        generatedAt: BASE_NOW,
        width: 960,
        height: 680,
        locale: 'en',
        msg: MESSAGES.en
      })
      await sleep(30)

      const deck = dom.host.querySelector('[data-flow-deck="1"]')!
      assert.equal(
        deck.getAttribute('data-flow-calm'),
        'false',
        'Deck must NOT collapse into calm dimples when waiting task row exists under a running bot'
      )
      assert.ok(
        deck.querySelector('[data-flow-row="detour"]'),
        'Detour row must stay expanded when waiting task row count > 0'
      )
      const waitStation = deck.querySelector('[data-flow-row="detour"] [data-flow-station="waiting"]')!
      assert.equal(readStationCount(waitStation), 1)
      assert.equal(waitStation.classList.contains('is-dimple'), false)

      // Clear waiting item -> both bot buckets and task rows are 0 -> now collapses to calm
      currentKanban = {
        generatedAt: BASE_NOW + 5_000,
        seq: 2,
        bots: {
          'bot-busy': {
            botId: 'bot-busy',
            plannedItems: [],
            inProgressItems: [],
            waitingItems: [],
            needsYouItems: [],
            truncatedCounts: { planned: 0, inProgress: 0, waiting: 0, needsYou: 0 }
          }
        },
        automations: [],
        automationsStatus: 'empty'
      }
      stage.update({
        bots: [
          makeFleetBotNode({
            id: 'bot-busy',
            name: 'BusyBot',
            state: 'running',
            runningWorkerCount: 1,
            workers: [makeWorkerNode({ id: 'wk-busy', state: 'working' })]
          }),
          bots[1]
        ],
        recentCompletions: [],
        seq: 2,
        generatedAt: BASE_NOW + 5_000,
        width: 960,
        height: 680,
        locale: 'en',
        msg: MESSAGES.en
      })
      await sleep(30)

      assert.equal(
        deck.getAttribute('data-flow-calm'),
        'true',
        'Deck must converge to calm dimple row once both detour bot buckets and detour task rows are 0'
      )

      // Permission-only needs_you bot with 0 needsYouItems (displayCount === 0, botsList.length === 1)
      // MUST still stay expanded and render its avatar token (1 Bot = 1 Token preserved)
      const permBot = makeFleetBotNode({
        id: 'bot-perm',
        name: 'PermBot',
        state: 'needs_you',
        needsYouCount: 1,
        needsYouItems: []
      })
      stage.update({
        bots: [permBot, bots[1]],
        recentCompletions: [],
        seq: 3,
        generatedAt: BASE_NOW + 10_000,
        width: 960,
        height: 680,
        locale: 'en',
        msg: MESSAGES.en
      })
      await sleep(30)

      assert.equal(deck.getAttribute('data-flow-calm'), 'false')
      const nyStation = deck.querySelector('[data-flow-row="detour"] [data-flow-station="needs_you"]')!
      assert.ok(nyStation, 'Expected expanded needs_you station for permission-only bot')
      assert.equal(nyStation.classList.contains('is-dimple'), false)
      assert.ok(
        nyStation.querySelector('[data-flow-bot-id="bot-perm"]'),
        'Permission-only needs_you bot must still render its avatar token even when task row count is 0'
      )
    } finally {
      stage.dispose()
      dom.cleanup()
    }
  })
})

// ============================================================================
// 3. deriveBotState Hidden Variants (blocked & failed workers + priority)
// ============================================================================

describe('deriveBotState: blocked & failed worker mapping and priority alignment', () => {
  function makeInternalBot(overrides: Record<string, unknown> = {}) {
    return {
      meta: {
        id: 'bot-x',
        dirName: 'bot-x',
        name: 'Bot X',
        path: '/tmp/bot-x',
        agent: 'codex',
        avatarKey: null,
        avatarColor: '#3b82f6',
        specialty: ''
      },
      workspaceListId: null,
      hostState: 'inactive',
      agentState: 'done',
      activeChatSessionId: null,
      homeChatId: null,
      liveChatStates: new Map(),
      chatTitleById: new Map(),
      unread: false,
      lastActivityAt: BASE_NOW,
      justFinishedAt: null,
      needsYouItems: [],
      needsYouFullItems: [],
      waitingItems: [],
      plannedItems: [],
      inProgressItems: [],
      lastFastEventTs: 0,
      lastNeedsYouCliStartedAt: 0,
      lastNeedsYouSyncAt: 0,
      itemsDirtySeq: 0,
      syncedItemsSeq: 0,
      paused: false,
      openChatsCount: null,
      ...overrides
    } as unknown as Parameters<typeof deriveBotState>[0]
  }

  it('C1. maps blocked worker to needs_you (and running_needs_you when paired with working worker)', () => {
    const blockedOnly = deriveBotState(makeInternalBot(), [
      makeWorkerNode({ id: 'wk-blk', state: 'blocked' })
    ])
    assert.equal(blockedOnly.state, 'needs_you', 'blocked worker must derive needs_you (matching kanban-model)')
    assert.equal(blockedOnly.needsYouCount, 1)

    const runningAndBlocked = deriveBotState(makeInternalBot(), [
      makeWorkerNode({ id: 'wk-run', state: 'working' }),
      makeWorkerNode({ id: 'wk-blk', state: 'blocked' })
    ])
    assert.equal(runningAndBlocked.state, 'running_needs_you')
    assert.equal(runningAndBlocked.runningWorkerCount, 1)
    assert.equal(runningAndBlocked.needsYouCount, 1)

    const twoBlocked = deriveBotState(makeInternalBot(), [
      makeWorkerNode({ id: 'wk-blk-1', state: 'blocked' }),
      makeWorkerNode({ id: 'wk-blk-2', state: 'blocked' })
    ])
    assert.equal(twoBlocked.state, 'needs_you')
    assert.equal(twoBlocked.needsYouCount, 2)
  })

  it('C2. maps failed worker to error and ensures error beats waiting, just_finished, and planned without overriding running or waiting+inProgress', () => {
    const failedWorkerOnly = deriveBotState(makeInternalBot(), [
      makeWorkerNode({ id: 'wk-fail', state: 'failed' })
    ])
    assert.equal(failedWorkerOnly.state, 'error', 'failed worker must derive state === error')

    const failedBeatsAllLower = deriveBotState(
      makeInternalBot({
        waitingItems: [makeBotItem({ status: 'waiting' })],
        justFinishedAt: BASE_NOW - 2_000,
        plannedItems: [makeBotItem({ status: 'planned' })]
      }),
      [makeWorkerNode({ id: 'wk-fail', state: 'failed' })]
    )
    assert.equal(
      failedBeatsAllLower.state,
      'error',
      'error must take precedence over waiting, just_finished, and planned'
    )

    const agentFailedBeatsWaiting = deriveBotState(
      makeInternalBot({
        agentState: 'failed',
        waitingItems: [makeBotItem({ status: 'waiting' })],
        justFinishedAt: BASE_NOW - 2_000,
        plannedItems: [makeBotItem({ status: 'planned' })]
      }),
      []
    )
    assert.equal(agentFailedBeatsWaiting.state, 'error')

    const runningBeatsFailedWorker = deriveBotState(makeInternalBot(), [
      makeWorkerNode({ id: 'wk-run', state: 'working' }),
      makeWorkerNode({ id: 'wk-fail', state: 'failed' })
    ])
    assert.equal(runningBeatsFailedWorker.state, 'running')
    assert.equal(runningBeatsFailedWorker.runningWorkerCount, 1)

    // Preserve pipeline.test.ts:1353 contract: waiting bot with in_progress item stays waiting
    const waitingWithInProgress = deriveBotState(
      makeInternalBot({
        waitingItems: [makeBotItem({ status: 'waiting' })],
        inProgressItems: [makeBotItem({ status: 'in_progress' })],
        justFinishedAt: BASE_NOW - 2_000
      }),
      []
    )
    assert.equal(waitingWithInProgress.state, 'waiting')
  })
})
