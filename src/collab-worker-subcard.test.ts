import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { describe, it } from 'node:test'
import type { OrcaWorkerApi } from 'orca/worker'
import { parseOrchestrationWorkersPayload } from './orca-cli.ts'
import type { FleetBotNode, FleetGroup, FleetPeerEdge, FleetWorkerNode } from './protocol.ts'
import { FleetEngine } from './worker.ts'

const SRC_DIR = path.dirname(new URL(import.meta.url).pathname)
const NOW = 1_766_643_600_000
const SAMPLE_PNG_DATA_URL =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII='

function makeWorker(overrides: Partial<FleetWorkerNode> = {}): FleetWorkerNode {
  return {
    id: overrides.id ?? 'w-1',
    workspaceListId: overrides.workspaceListId ?? 'ws-w',
    worktreeId: overrides.worktreeId ?? 'wt-w',
    path: overrides.path ?? '/work/w',
    name: overrides.name ?? 'worker-1',
    repo: overrides.repo ?? 'ai3-sipx',
    branch: overrides.branch ?? 'feat/ut',
    agent: overrides.agent ?? 'antigravity',
    state: overrides.state ?? 'working',
    taskTitle: overrides.taskTitle ?? '[ai3-sipx] Issue #98 UT 補齊',
    terminalId: overrides.terminalId ?? null,
    dispatchId: overrides.dispatchId ?? 'ctx_ut_live',
    taskId: overrides.taskId ?? 'task_ut_live',
    originChatId: overrides.originChatId ?? null,
    prLink: overrides.prLink ?? null,
    lastActivityAt: overrides.lastActivityAt ?? NOW
  }
}

function makeBot(overrides: Partial<FleetBotNode> = {}): FleetBotNode {
  return {
    id: overrides.id ?? 'bot-a',
    dirName: overrides.dirName ?? overrides.id ?? 'bot-a',
    name: overrides.name ?? 'Bot A',
    agent: overrides.agent ?? 'antigravity',
    workspaceListId: overrides.workspaceListId ?? 'ws-a',
    path: overrides.path ?? '/bots/a',
    avatarKey: overrides.avatarKey ?? null,
    avatarColor: overrides.avatarColor ?? '#3b82f6',
    groupId: overrides.groupId ?? UNCATEGORIZED_GROUP_ID,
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
    lastActivityAt: overrides.lastActivityAt ?? NOW,
    justFinishedAt: overrides.justFinishedAt ?? null,
    specialty: overrides.specialty ?? '協作測試專員'
  }
}

function makePairEdges(
  lead: { id: string; name: string },
  helper: { id: string; name: string },
  topicShort: string,
  targetChatId: string,
  kind: 'pending' | 'recent' = 'pending',
  updatedAt = NOW - 10_000
): { outEdge: FleetPeerEdge; inEdge: FleetPeerEdge } {
  return {
    outEdge: {
      peerBotId: helper.id,
      peerBotName: helper.name,
      direction: 'outbound',
      kind,
      targetChatId,
      topicShort,
      updatedAt
    },
    inEdge: {
      peerBotId: lead.id,
      peerBotName: lead.name,
      direction: 'inbound',
      kind,
      targetChatId,
      topicShort,
      updatedAt
    }
  }
}

function createFakeOrcaHost() {
  const storage = new Map<string, unknown>()
  const rpcHandlers = new Map<string, (input: unknown, ctx: { panel: { id: string } }) => unknown>()
  const orca = {
    log: () => {},
    host: {
      has: () => false
    },
    storage: {
      get: async (k: string) => storage.get(k),
      set: async (k: string, v: unknown) => {
        storage.set(k, v)
      },
      delete: async (k: string) => {
        storage.delete(k)
      }
    },
    workspaces: {
      list: async () => [],
      open: async () => {}
    },
    terminals: {
      focus: async () => {}
    },
    events: {
      on: () => ({ dispose: () => {} })
    },
    panels: {
      handle: (method: string, fn: (input: unknown, ctx: { panel: { id: string } }) => unknown) => {
        rpcHandlers.set(method, fn)
        return { dispose: () => rpcHandlers.delete(method) }
      },
      emit: () => {}
    }
  } as unknown as OrcaWorkerApi

  return {
    orca,
    request: async (method: string, input?: unknown, panelId = 'panel-1') => {
      const handler = rpcHandlers.get(method)
      assert.ok(handler, `Missing RPC handler ${method}`)
      return await handler(input, { panel: { id: panelId } })
    }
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
    if (force === undefined) {
      if (this.set.has(token)) {
        this.set.delete(token)
        return false
      }
      this.set.add(token)
      return true
    }
    if (force) this.set.add(token)
    else this.set.delete(token)
    return force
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
  scrollHeight = 200
  clientHeight = 200
  isConnected = true
  private _text = ''
  readonly classList = new FakeClassList()
  readonly style: Record<string, string> = {
    setProperty: ((k: string, v: string) => {
      ;(this.style as Record<string, string>)[k] = v
    }) as unknown as string
  }
  readonly dataset: Record<string, string> = {}
  readonly attrs = new Map<string, string>()
  children: FakeElement[] = []
  parentElement: FakeElement | null = null
  listeners = new Map<string, Array<(ev: unknown) => void>>()
  customRect: { left: number; top: number; right: number; bottom: number; width: number; height: number } | null = null

  constructor(tag: string) {
    this.tagName = tag.toUpperCase()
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
    this._text = val
    this.children = []
  }

  setAttribute(k: string, v: string): void {
    this.attrs.set(k, v)
    if (k === 'id') this.id = v
    if (k === 'class') this.className = v
  }
  getAttribute(k: string): string | null {
    return this.attrs.get(k) ?? null
  }
  removeAttribute(k: string): void {
    this.attrs.delete(k)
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
    child.parentElement = this
    this.children.push(child)
    return child
  }
  replaceChildren(...nodes: FakeElement[]): void {
    this.children = []
    this._text = ''
    for (const n of nodes) this.appendChild(n)
  }
  remove(): void {
    if (!this.parentElement) return
    this.parentElement.children = this.parentElement.children.filter((c) => c !== this)
    this.parentElement = null
  }
  contains(node: FakeElement | null): boolean {
    if (!node) return false
    let cur: FakeElement | null = node
    while (cur) {
      if (cur === this) return true
      cur = cur.parentElement
    }
    return false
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
  closest(selector: string): FakeElement | null {
    const parts = selector.split(',').map((s) => s.trim())
    let cur: FakeElement | null = this
    while (cur) {
      if (parts.some((p) => cur!.matches(p))) return cur
      cur = cur.parentElement
    }
    return null
  }
  dispatchEventWithBubble(type: string, extra: Record<string, unknown> = {}): { stopped: boolean } {
    let stopped = false
    const ev: Record<string, unknown> = {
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
      for (const fn of cur.listeners.get(type) ?? []) {
        fn(ev)
      }
      cur = cur.parentElement
    }
    return { stopped }
  }
  dispatchClick(): { stopped: boolean } {
    return this.dispatchEventWithBubble('click')
  }
  focus(): void {
    ;(globalThis as Record<string, unknown>).__fakeActiveElement = this
  }
  getBoundingClientRect(): DOMRect {
    const r = this.customRect ?? { left: 0, top: 0, right: 380, bottom: 720, width: 380, height: 720 }
    return { ...r, x: r.left, y: r.top, toJSON: () => ({}) } as DOMRect
  }
  matches(selector: string): boolean {
    const cleaned = selector.replace(/:not\(\[disabled\]\)/g, '')
    if (cleaned !== selector && this.disabled) return false
    if (cleaned.startsWith('#')) return this.id === cleaned.slice(1)
    if (cleaned.startsWith('.')) return this.classList.contains(cleaned.slice(1))
    const attrMatch = cleaned.match(/^\[([^=\]]+)(?:="([^"]*)")?\]$/)
    if (attrMatch) {
      const attrName = attrMatch[1]
      let val = this.getAttribute(attrName)
      if (val === null && attrName.startsWith('data-')) {
        const camel = attrName.slice(5).replace(/-([a-z])/g, (_, ch: string) => ch.toUpperCase())
        if (camel in this.dataset) val = this.dataset[camel]
      }
      return attrMatch[2] === undefined ? val !== null : val === attrMatch[2]
    }
    return this.tagName === cleaned.toUpperCase()
  }
  querySelector(selector: string): FakeElement | null {
    return this.querySelectorAll(selector)[0] ?? null
  }
  querySelectorAll(selector: string): FakeElement[] {
    const parts = selector.split(',').map((s) => s.trim())
    const out: FakeElement[] = []
    const walk = (node: FakeElement) => {
      for (const ch of node.children) {
        if (parts.some((p) => ch.matches(p))) out.push(ch)
        walk(ch)
      }
    }
    walk(this)
    return out
  }
}

function installFakeDom(viewportWidth = 760, viewportHeight = 720) {
  const g = globalThis as Record<string, unknown>
  const prev = {
    doc: g.document,
    win: g.window,
    raf: g.requestAnimationFrame,
    craf: g.cancelAnimationFrame,
    el: g.HTMLElement,
    inputEl: g.HTMLInputElement,
    ro: g.ResizeObserver,
    orca: g.orca,
    active: g.__fakeActiveElement
  }
  const docEl = new FakeElement('html')
  ;(docEl as unknown as { lang: string }).lang = 'zh-TW'
  g.HTMLElement = FakeElement
  g.HTMLInputElement = class FakeHtmlInputElement {}
  g.requestAnimationFrame = (cb: () => void) => {
    cb()
    return 1
  }
  g.cancelAnimationFrame = () => {}
  g.ResizeObserver = class {
    observe(): void {}
    disconnect(): void {}
  }
  g.window = {
    innerWidth: viewportWidth,
    innerHeight: viewportHeight,
    addEventListener() {},
    removeEventListener() {},
    matchMedia: () => ({ matches: true, addEventListener() {} }),
    getSelection: () => ({ toString: () => '' })
  }
  g.document = {
    documentElement: docEl,
    visibilityState: 'visible',
    createElement: (tag: string) => new FakeElement(tag),
    createElementNS: (_ns: string, tag: string) => new FakeElement(tag),
    createDocumentFragment: () => new FakeElement('#FRAGMENT'),
    createTextNode: (t: string) => {
      const n = new FakeElement('#TEXT')
      n.textContent = t
      return n
    },
    addEventListener() {},
    removeEventListener() {},
    get activeElement() {
      return g.__fakeActiveElement ?? null
    }
  }
  return () => {
    g.document = prev.doc
    g.window = prev.win
    g.requestAnimationFrame = prev.raf
    g.cancelAnimationFrame = prev.craf
    g.HTMLElement = prev.el
    g.HTMLInputElement = prev.inputEl
    g.ResizeObserver = prev.ro
    g.orca = prev.orca
    g.__fakeActiveElement = prev.active
  }
}

describe('Collab-derived worker magnetic subcard (Plan A)', () => {
  it('1. Backend: propagates normalized originChatId from primaryAgent.parentPaneKey and orchestration worker metadata, keeping missing/Home-Chat workers conservative', async () => {
    const tmpBots = fs.mkdtempSync(path.join(os.tmpdir(), 'bf-origin-chat-'))
    let engine: FleetEngine | null = null
    try {
      for (const [dir, name] of [
        ['sipx-agent', 'sipx agent'],
        ['ut-developer', 'UT Developer']
      ] as const) {
        const d = path.join(tmpBots, dir)
        fs.mkdirSync(d, { recursive: true })
        fs.writeFileSync(path.join(d, 'bot.json'), JSON.stringify({ name, agent: 'antigravity' }))
        fs.writeFileSync(path.join(d, 'SOUL.md'), `# ${name}\n`)
      }

      const sipxPath = fs.realpathSync(path.join(tmpBots, 'sipx-agent'))
      const utPath = fs.realpathSync(path.join(tmpBots, 'ut-developer'))
      const sideChatUuidUpper = '7A21BB5B-B9E8-4666-AF7D-D871F204F4E5'
      const sideChatUuidLower = sideChatUuidUpper.toLowerCase()
      const utHomeUuid = '11111111-2222-4333-8444-555555555555'
      const wtCollabPath = '/tmp/ai3-sipx/fix-issue-98-ut'
      const wtHomePath = '/tmp/ai3-sipx/independent-home-task'
      const wtNoOriginPath = '/tmp/ai3-sipx/no-parent-pane-task'
      const wtOrchOnlyPath = '/tmp/ai3-sipx/orch-origin-task'

      const fake = createFakeOrcaHost()
      engine = new FleetEngine(fake.orca, {
        botsRoot: tmpBots,
        enableWatchers: false,
        now: () => NOW,
        cliExecFn: async (args) => {
          if (args[0] === 'worktree' && args[1] === 'ps') {
            return {
              ok: true,
              result: {
                worktrees: [
                  {
                    worktreeId: 'folder:sipx',
                    path: sipxPath,
                    displayName: 'sipx agent',
                    bot: 'sipx agent',
                    botHome: true,
                    status: 'done',
                    lastActivityAt: NOW - 10_000,
                    agents: [
                      {
                        state: 'done',
                        orcaSessionId: '99487fed-4d8b-41fc-88b3-b3f380221fcb',
                        paneKey: 'structured-agent-session-99487fed-4d8b-41fc-88b3-b3f380221fcb:2c7c',
                        updatedAt: NOW - 10_000
                      }
                    ]
                  },
                  {
                    worktreeId: 'folder:ut',
                    path: utPath,
                    displayName: 'UT Developer',
                    bot: 'UT Developer',
                    botHome: true,
                    status: 'done',
                    lastActivityAt: NOW - 8_000,
                    agents: [
                      {
                        state: 'done',
                        orcaSessionId: sideChatUuidLower,
                        paneKey: `structured-agent-session-${sideChatUuidLower}:533c`,
                        updatedAt: NOW - 8_000
                      },
                      {
                        state: 'done',
                        orcaSessionId: utHomeUuid,
                        paneKey: `structured-agent-session-${utHomeUuid}:home1`,
                        updatedAt: NOW - 20_000
                      }
                    ]
                  },
                  {
                    worktreeId: `repo::${wtCollabPath}`,
                    path: wtCollabPath,
                    displayName: 'fix-issue-98-ut',
                    repo: 'ai3-sipx',
                    branch: 'feat/issue-98-ut',
                    bot: 'sipx agent',
                    botHome: false,
                    status: 'working',
                    lastActivityAt: NOW - 2_000,
                    agents: [
                      {
                        state: 'working',
                        orcaSessionId: '2a5f88a8-049b-4e08-a65d-62398a27f2a3',
                        paneKey: 'structured-agent-session-2a5f88a8-049b-4e08-a65d-62398a27f2a3:5f78',
                        parentPaneKey: `structured-agent-session-${sideChatUuidUpper}:533c`,
                        taskTitle: '[ai3-sipx] Issue #98 UT 補齊',
                        updatedAt: NOW - 2_000
                      }
                    ]
                  },
                  {
                    worktreeId: `repo::${wtHomePath}`,
                    path: wtHomePath,
                    displayName: 'independent-home-task',
                    repo: 'ai3-sipx',
                    branch: 'feat/home-ut',
                    bot: 'UT Developer',
                    botHome: false,
                    status: 'working',
                    lastActivityAt: NOW - 3_000,
                    agents: [
                      {
                        state: 'working',
                        orcaSessionId: '3b5f88a8-049b-4e08-a65d-62398a27f2a3',
                        paneKey: 'structured-agent-session-3b5f88a8-049b-4e08-a65d-62398a27f2a3:6a11',
                        parentPaneKey: `structured-agent-session-${utHomeUuid}:home1`,
                        taskTitle: '獨立主線 UT 重構',
                        updatedAt: NOW - 3_000
                      }
                    ]
                  },
                  {
                    worktreeId: `repo::${wtNoOriginPath}`,
                    path: wtNoOriginPath,
                    displayName: 'no-parent-pane-task',
                    repo: 'ai3-sipx',
                    branch: 'feat/no-parent',
                    bot: 'UT Developer',
                    botHome: false,
                    status: 'working',
                    lastActivityAt: NOW - 4_000,
                    agents: [
                      {
                        state: 'working',
                        orcaSessionId: '4c5f88a8-049b-4e08-a65d-62398a27f2a3',
                        paneKey: 'structured-agent-session-4c5f88a8-049b-4e08-a65d-62398a27f2a3:7b22',
                        parentPaneKey: null,
                        taskTitle: '無 parentPaneKey 的未知來源 Worker',
                        updatedAt: NOW - 4_000
                      }
                    ]
                  },
                  {
                    worktreeId: `repo::${wtOrchOnlyPath}`,
                    path: wtOrchOnlyPath,
                    displayName: 'orch-origin-task',
                    repo: 'ai3-sipx',
                    branch: 'feat/orch-origin',
                    bot: 'UT Developer',
                    botHome: false,
                    status: 'working',
                    lastActivityAt: NOW - 5_000,
                    agents: []
                  }
                ]
              }
            }
          }
          if (args[0] === 'orchestration' && args[1] === 'worker-list') {
            return {
              ok: true,
              result: {
                workers: [
                  {
                    dispatchId: 'ctx_ut_live',
                    taskId: 'task_ut_live',
                    state: 'ready',
                    outcome: 'in_progress',
                    liveness: 'live',
                    agent: 'antigravity',
                    terminal: 'structworker_ut-live-999',
                    workspace: `repo::${wtCollabPath}`
                  },
                  {
                    dispatchId: 'ctx_orch_only',
                    taskId: 'task_orch_only',
                    state: 'working',
                    outcome: 'in_progress',
                    liveness: 'live',
                    agent: 'antigravity',
                    terminal: 'term_pty_123',
                    coordinator: `orca_session_id:${sideChatUuidUpper}`,
                    workspace: `repo::${wtOrchOnlyPath}`
                  }
                ]
              }
            }
          }
          if (args[0] === 'orchestration' && args[1] === 'inbox') {
            return {
              ok: true,
              result: {
                messages: [
                  {
                    id: 'msg_ut_ask',
                    type: 'question',
                    from: 'orca_session_id:99487fed-4d8b-41fc-88b3-b3f380221fcb',
                    to: `orca_session_id:${sideChatUuidLower}`,
                    subject: '[ai3-sipx] Issue #98 UT 補齊',
                    handled: true
                  }
                ]
              }
            }
          }
          return { ok: true, result: { items: [] } }
        }
      })

      await engine.start()
      await fake.request('fleet.connect', { visible: true })
      await new Promise((r) => setTimeout(r, 80))

      const snap = engine.buildSnapshot()
      const utBot = snap.bots.find((b) => b.name === 'UT Developer')!
      assert.ok(utBot)

      const collabWorker = utBot.workers.find((w) => w.path === wtCollabPath)!
      const homeWorker = utBot.workers.find((w) => w.path === wtHomePath)!
      const noOriginWorker = utBot.workers.find((w) => w.path === wtNoOriginPath)!
      const orchOnlyWorker = utBot.workers.find((w) => w.path === wtOrchOnlyPath)!

      assert.equal(
        collabWorker.originChatId,
        sideChatUuidLower,
        'Collab-derived worker must propagate normalized lowercase originChatId from parentPaneKey'
      )
      assert.equal(
        homeWorker.originChatId,
        utHomeUuid,
        'Home-Chat worker must retain its true Home Chat UUID (never fabricated as Side Chat)'
      )
      assert.equal(
        noOriginWorker.originChatId,
        null,
        'Worker without parentPaneKey or orchestration origin metadata must conservatively report null'
      )
      assert.equal(
        orchOnlyWorker.originChatId,
        sideChatUuidLower,
        'Pure orchestration worker record with coordinator/parent session info must extract normalized originChatId'
      )

      // Direct unit check for parseOrchestrationWorkersPayload conservative extraction
      const parsedOrch = parseOrchestrationWorkersPayload({
        ok: true,
        result: {
          workers: [
            {
              dispatchId: 'ctx_1',
              taskId: 't_1',
              state: 'working',
              workspace: 'repo::/tmp/w1',
              parentSessionId: `orca_session_id:${sideChatUuidUpper}`
            },
            {
              dispatchId: 'ctx_2',
              taskId: 't_2',
              state: 'working',
              workspace: 'repo::/tmp/w2',
              coordinator: 'bot:UT Developer'
            }
          ]
        }
      })
      assert.equal(parsedOrch[0].originChatId, sideChatUuidLower)
      assert.equal(parsedOrch[1].originChatId ?? null, null, 'Non-session coordinator address like bot:... must not produce fake originChatId')

      const sipxBot = snap.bots.find((b) => b.name === 'sipx agent')!
      assert.ok(sipxBot)
      assert.equal(collabWorker.originChatId, sideChatUuidLower)

      // Shared-worktree session rollover: when a different session replaces a worker on the same path
      // without parentPaneKey, stale originChatId from the prior collab session MUST NOT leak!
      engine.applyWorktreePsSnapshot(
        [
          {
            worktreeId: 'folder:ut',
            path: utPath,
            displayName: 'UT Developer',
            repo: null,
            branch: null,
            botName: 'UT Developer',
            botHome: true,
            status: 'done',
            unread: false,
            lastActivityAt: NOW + 1_000,
            prLink: null,
            agents: [
              {
                state: 'done',
                agentType: 'antigravity',
                taskTitle: null,
                displayName: null,
                conversationName: null,
                paneKey: `structured-agent-session-${sideChatUuidLower}:533c`,
                orcaSessionId: sideChatUuidLower,
                updatedAt: NOW + 1_000
              }
            ]
          },
          {
            worktreeId: `repo::${wtCollabPath}`,
            path: wtCollabPath,
            displayName: 'fix-issue-98-ut',
            repo: 'ai3-sipx',
            branch: 'feat/issue-98-ut',
            botName: 'UT Developer',
            botHome: false,
            status: 'working',
            unread: false,
            lastActivityAt: NOW + 2_000,
            prLink: null,
            agents: [
              {
                state: 'working',
                agentType: 'antigravity',
                taskTitle: '全新獨立任務（無 parentPaneKey）',
                displayName: null,
                conversationName: null,
                paneKey: 'structured-agent-session-eeeeeeee-1111-4222-8333-444444444444:9a9a',
                parentPaneKey: null,
                orcaSessionId: 'eeeeeeee-1111-4222-8333-444444444444',
                updatedAt: NOW + 2_000
              }
            ]
          }
        ],
        [],
        NOW + 2_000
      )
      const afterRollover = engine.buildSnapshot().bots.find((b) => b.name === 'UT Developer')!
      const rolledWorker = afterRollover.workers.find((w) => w.path === wtCollabPath)!
      assert.equal(
        rolledWorker.originChatId,
        null,
        'New worker session on shared worktree without parentPaneKey must NOT inherit stale originChatId'
      )
    } finally {
      engine?.dispose()
      fs.rmSync(tmpBots, { recursive: true, force: true })
    }
  })

})
