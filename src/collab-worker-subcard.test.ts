import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { describe, it } from 'node:test'
import type { OrcaWorkerApi } from 'orca/worker'
import { UNCATEGORIZED_GROUP_ID } from './grouping.ts'
import { parseOrchestrationWorkersPayload } from './orca-cli.ts'
import { BotFleetApp } from './panel/app.ts'
import {
  buildDeckClusters,
  createStickyDeckLayoutState,
  isDedicatedAbsorbedHelper
} from './panel/collab-cluster.ts'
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

      // End-to-end backend -> topology check: if UT Developer only runs the collab-derived worker,
      // buildDeckClusters docks UT Developer directly under sipx agent as a Mode 1 subcard!
      const sipxBot = snap.bots.find((b) => b.name === 'sipx agent')!
      assert.ok(sipxBot)
      const utCollabOnlyBot: FleetBotNode = {
        ...utBot,
        workers: [collabWorker],
        runningWorkerCount: 1
      }
      const e2eClusters = buildDeckClusters([sipxBot, utCollabOnlyBot], {
        selectedGroupFilter: null,
        statusFilter: 'all',
        nowMs: NOW
      })
      assert.equal(e2eClusters.clusters.length, 1, 'End-to-end snapshot with collab-derived worker must dock under sipx agent')
      assert.equal(e2eClusters.clusters[0].lead.id, sipxBot.id)
      assert.equal(e2eClusters.clusters[0].branches[0]?.kind, 'subcard')
      assert.equal(e2eClusters.clusters[0].branches[0]?.peerBot.id, utBot.id)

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

  it('2. Topology: single-lead collab-derived worker docks as Mode 1 subcard, while Home-Chat worker / missing origin / multi-lead stay Mode 2 port + top-level card', () => {
    const sideChatId = '7a21bb5b-b9e8-4666-af7d-d871f204f4e5'
    const homeChatId = '11111111-2222-4333-8444-555555555555'

    const edgeSingle = makePairEdges(
      { id: 'sipx', name: 'sipx agent' },
      { id: 'ut', name: 'UT Developer' },
      'Issue #98 UT 補齊',
      sideChatId,
      'pending',
      NOW - 5_000
    )

    const sipx = makeBot({
      id: 'sipx',
      name: 'sipx agent',
      state: 'waiting',
      peerEdges: [edgeSingle.outEdge]
    })

    // 2a. Collab-derived worker (dispatchId is ctx_..., originChatId matches targetChatId case-insensitively) -> Mode 1 subcard!
    const utCollabDerived = makeBot({
      id: 'ut',
      name: 'UT Developer',
      state: 'running',
      runningWorkerCount: 1,
      workers: [
        makeWorker({
          id: 'w-ut-1',
          dispatchId: 'ctx_ut_live',
          originChatId: `  ${sideChatId.toUpperCase()}  `,
          state: 'working'
        })
      ],
      peerEdges: [edgeSingle.inEdge]
    })

    const visibleAll = new Set(['sipx', 'ut'])
    assert.equal(
      isDedicatedAbsorbedHelper(utCollabDerived, sipx, [sipx, utCollabDerived], visibleAll, NOW),
      true,
      'Helper whose active worker has originChatId matching collab targetChatId must dock as Mode 1 subcard'
    )
    const dockedRes = buildDeckClusters([sipx, utCollabDerived], {
      selectedGroupFilter: null,
      statusFilter: 'all',
      nowMs: NOW
    })
    assert.equal(dockedRes.clusters.length, 1, 'UT Developer must be absorbed under sipx agent instead of splitting into a 2nd top-level card')
    assert.equal(dockedRes.absorbedBotIds.has('ut'), true)
    assert.equal(dockedRes.clusters[0].lead.id, 'sipx')
    assert.equal(dockedRes.clusters[0].branches.length, 1)
    assert.equal(dockedRes.clusters[0].branches[0].kind, 'subcard')
    assert.equal(dockedRes.clusters[0].branches[0].peerBot.id, 'ut')

    // 2b. Mixed: 1 collab-derived worker + 1 independent Home-Chat worker -> Mode 2 (top-level card + dashed port)!
    const utMixedHome = makeBot({
      id: 'ut',
      name: 'UT Developer',
      state: 'running',
      runningWorkerCount: 2,
      workers: [
        makeWorker({ id: 'w-ut-1', dispatchId: 'ctx_1', originChatId: sideChatId, state: 'working' }),
        makeWorker({ id: 'w-ut-home', dispatchId: 'ctx_2', originChatId: homeChatId, state: 'working' })
      ],
      peerEdges: [edgeSingle.inEdge]
    })
    const mixedRes = buildDeckClusters([sipx, utMixedHome], {
      selectedGroupFilter: null,
      statusFilter: 'all',
      nowMs: NOW
    })
    assert.equal(mixedRes.clusters.length, 2, 'Helper with an independent Home-Chat worker must remain a separate top-level card')
    assert.equal(mixedRes.absorbedBotIds.has('ut'), false)
    assert.equal(mixedRes.clusters.find((c) => c.lead.id === 'sipx')!.branches[0].kind, 'port')

    // 2c. Missing originChatId (null) + non-matching ctx_ dispatchId -> conservative Mode 2!
    const utNullOrigin = makeBot({
      id: 'ut',
      name: 'UT Developer',
      state: 'running',
      runningWorkerCount: 1,
      workers: [makeWorker({ id: 'w-ut-null', dispatchId: 'ctx_unknown', originChatId: null, state: 'working' })],
      peerEdges: [edgeSingle.inEdge]
    })
    const nullRes = buildDeckClusters([sipx, utNullOrigin], {
      selectedGroupFilter: null,
      statusFilter: 'all',
      nowMs: NOW
    })
    assert.equal(nullRes.clusters.length, 2, 'Worker with null originChatId must conservatively remain Mode 2')
    assert.equal(nullRes.clusters.find((c) => c.lead.id === 'sipx')!.branches[0].kind, 'port')

    // 2d. Multi-lead (>= 2 active leads) -> Mode 2 even when worker originChatId matches one lead!
    const edgeLead2 = makePairEdges(
      { id: 'lead-2', name: 'orca pluginer' },
      { id: 'ut', name: 'UT Developer' },
      '第二條協作',
      'chat-other-collab',
      'pending',
      NOW - 4_000
    )
    const lead2 = makeBot({
      id: 'lead-2',
      name: 'orca pluginer',
      state: 'waiting',
      peerEdges: [edgeLead2.outEdge]
    })
    const utMultiLead = makeBot({
      id: 'ut',
      name: 'UT Developer',
      state: 'running',
      runningWorkerCount: 1,
      workers: [makeWorker({ id: 'w-ut-1', originChatId: sideChatId, state: 'working' })],
      peerEdges: [edgeSingle.inEdge, edgeLead2.inEdge]
    })
    const multiRes = buildDeckClusters([sipx, lead2, utMultiLead], {
      selectedGroupFilter: null,
      statusFilter: 'all',
      nowMs: NOW
    })
    assert.equal(multiRes.absorbedBotIds.has('ut'), false, 'Multi-lead helper must never be absorbed into a single lead')
    assert.equal(multiRes.clusters.find((c) => c.lead.id === 'sipx')!.branches[0].kind, 'port')

    // 2e. Backward compatibility: legacy synthetic fixture using dispatchId === targetChatId (originChatId omitted) still docks
    const utLegacyFixture = makeBot({
      id: 'ut',
      name: 'UT Developer',
      state: 'running',
      runningWorkerCount: 1,
      workers: [makeWorker({ id: 'w-legacy', dispatchId: sideChatId, originChatId: undefined, state: 'working' })],
      peerEdges: [edgeSingle.inEdge]
    })
    assert.equal(
      isDedicatedAbsorbedHelper(utLegacyFixture, sipx, [sipx, utLegacyFixture], visibleAll, NOW),
      true,
      'Legacy synthetic fixture with dispatchId === targetChatId must stay compatible'
    )

    // 2f. Done worker outside collab does not block absorption; sticky layout state stays stable
    const stickyState = createStickyDeckLayoutState()
    const utWithDoneOld = makeBot({
      id: 'ut',
      name: 'UT Developer',
      state: 'running',
      runningWorkerCount: 1,
      workers: [
        makeWorker({ id: 'w-ut-1', originChatId: sideChatId, state: 'working' }),
        makeWorker({ id: 'w-old-done', originChatId: homeChatId, state: 'done' })
      ],
      peerEdges: [edgeSingle.inEdge]
    })
    const stickyRes = buildDeckClusters([sipx, utWithDoneOld], {
      selectedGroupFilter: null,
      statusFilter: 'all',
      nowMs: NOW,
      stickyState
    })
    assert.equal(stickyRes.clusters.length, 1)
    assert.equal(stickyRes.clusters[0].branches[0].kind, 'subcard')
  })

  it('3. Plan A DOM rendering: subcard embeds compact blue-gear worker rows (max 2 + "+N" fold to Tasks drawer), replaces duplicate topic row, keeps worker-less subcard unchanged, and click focuses worker without bubbling', async () => {
    const restore = installFakeDom(760, 720)
    const requests: Array<{ method: string; input: unknown }> = []

    const sideChatUt = '7a21bb5b-b9e8-4666-af7d-d871f204f4e5'
    const sideChatUiux = '8b21bb5b-b9e8-4666-af7d-d871f204f4e6'
    const sideChatQa = '9c21bb5b-b9e8-4666-af7d-d871f204f4e7'

    const eUt = makePairEdges({ id: 'sipx', name: 'sipx agent' }, { id: 'ut', name: 'UT Developer' }, 'Issue #98 UT 補齊', sideChatUt, 'pending', NOW - 1_000)
    const eUiux = makePairEdges({ id: 'sipx', name: 'sipx agent' }, { id: 'uiux', name: 'UI/UX 设计师' }, '介面排版走查', sideChatUiux, 'pending', NOW - 2_000)
    const eQa = makePairEdges({ id: 'sipx', name: 'sipx agent' }, { id: 'qa', name: 'QA 测试员' }, '自動化回歸套件', sideChatQa, 'pending', NOW - 3_000)

    const groups: FleetGroup[] = [
      { id: UNCATEGORIZED_GROUP_ID, name: '未分類', order: 99, isCustom: false, isSystemDefault: true }
    ]

    const snap = {
      seq: 1,
      generatedAt: NOW,
      groups,
      bots: [
        makeBot({
          id: 'sipx',
          name: 'sipx agent',
          avatarKey: 'sipx.png',
          state: 'waiting',
          peerEdges: [eUt.outEdge, eUiux.outEdge, eQa.outEdge],
          lastActivityAt: NOW - 1_000
        }),
        // UT Developer: 1 collab-derived active worker -> subcard embeds 1 blue-gear worker row, NO duplicate topic row
        makeBot({
          id: 'ut',
          name: 'UT Developer',
          avatarKey: 'ut.png',
          state: 'running',
          runningWorkerCount: 1,
          workers: [
            makeWorker({
              id: 'w-ut-1',
              taskTitle: '[ai3-sipx] Issue #98 UT 補齊',
              state: 'working',
              originChatId: sideChatUt
            })
          ],
          peerEdges: [eUt.inEdge],
          lastActivityAt: NOW - 1_000
        }),
        // UI/UX 设计师: 0 active workers -> keeps exact 1-line .bf-subcard-topic-btn unchanged
        makeBot({
          id: 'uiux',
          name: 'UI/UX 设计师',
          avatarKey: 'uiux.png',
          state: 'running',
          runningWorkerCount: 0,
          workers: [],
          peerEdges: [eUiux.inEdge],
          lastActivityAt: NOW - 2_000
        }),
        // QA 测试员: 3 collab-derived active workers + 1 needsYouItem -> needsYou first, max 2 worker rows + "+1" fold opening Tasks drawer
        makeBot({
          id: 'qa',
          name: 'QA 测试员',
          avatarKey: 'qa.png',
          state: 'running_needs_you',
          needsYouCount: 1,
          needsYouItems: [
            {
              uid: 'ny-qa-1',
              number: 101,
              title: '確認測試環境',
              question: '用 Staging 跑 E2E？',
              chatId: sideChatQa,
              chatKind: 'collab',
              prLink: null
            }
          ],
          runningWorkerCount: 3,
          workers: [
            makeWorker({ id: 'w-qa-1', taskTitle: 'E2E 登入驗證', state: 'working', originChatId: sideChatQa }),
            makeWorker({ id: 'w-qa-2', taskTitle: '效能壓力回歸', state: 'working', originChatId: sideChatQa }),
            makeWorker({ id: 'w-qa-3', taskTitle: '弱網重連測試', state: 'waiting', originChatId: sideChatQa }),
            makeWorker({ id: 'w-qa-done', taskTitle: '已完成舊任務', state: 'done', originChatId: sideChatQa })
          ],
          peerEdges: [eQa.inEdge],
          lastActivityAt: NOW - 3_000
        })
      ],
      recentCompletions: [],
      summary: {
        totalBots: 4,
        needsYouBots: 1,
        needsYouItems: 1,
        runningBots: 3,
        runningWorkers: 4,
        waitingBots: 1,
        justFinishedBots: 0,
        plannedBots: 0,
        errorBots: 0
      },
      autoBannerVisible: false,
      expandedGroupId: null,
      ownerAvatarDataUrl: null,
      theme: 'glass-dark' as const,
      degraded: { cliUnavailable: false, walWatcherActive: true }
    }

    ;(globalThis as Record<string, unknown>).orca = {
      locale: 'zh-TW',
      on() {},
      shell: { openExternal: async () => {} },
      plugin: {
        on() {},
        request: async (method: string, input: unknown) => {
          requests.push({ method, input })
          if (method === 'fleet.connect' || method === 'fleet.snapshot') return structuredClone(snap)
          if (method === 'fleet.avatar') {
            return {
              botId: (input as { botId?: string })?.botId ?? 'sipx',
              avatarKey: 'v.png',
              dataUrl: SAMPLE_PNG_DATA_URL,
              kind: 'image',
              initials: 'UT',
              bgColor: '#3b82f6'
            }
          }
          if (method === 'fleet.botDetail') {
            return {
              ok: true,
              botId: (input as { botId?: string })?.botId ?? 'qa',
              name: 'QA 测试员',
              roleSummary: '',
              state: 'running_needs_you',
              waitingLabel: null,
              inProgressItems: [],
              waitingItems: [],
              needsYouItems: [],
              plannedItems: [],
              peerEdges: [],
              generatedAt: NOW
            }
          }
          return { ok: true }
        }
      }
    }

    try {
      const root = new FakeElement('main')
      root.customRect = { left: 0, top: 0, right: 760, bottom: 720, width: 760, height: 720 }
      const app = new BotFleetApp(root as unknown as HTMLElement)
      app.init()
      await new Promise((r) => setTimeout(r, 35))

      const clusterEl = root.querySelector('[data-collab-cluster="sipx"]')!
      assert.ok(clusterEl, 'sipx agent must be the sole top-level cluster')
      assert.equal(root.querySelectorAll('.bf-collab-port-pill').length, 0, 'No dashed Mode 2 port pills when all helpers dock')
      assert.equal(clusterEl.querySelectorAll('.bf-collab-subcard').length, 3, 'All 3 helpers dock as magnetic subcards')

      // 3a. UT Developer subcard: embeds 1 compact blue-gear worker row, omits duplicate .bf-subcard-topic-btn
      const utSub = clusterEl.querySelector('[data-bot-card="ut"]')!
      assert.ok(utSub)
      assert.equal(utSub.querySelector('.bf-subcard-topic-btn'), null, 'Subcard with active workers must NOT render duplicate topic row')
      const utWorkerBtns = utSub.querySelectorAll('.bf-subcard-worker-btn')
      assert.equal(utWorkerBtns.length, 1, 'UT subcard must embed 1 compact worker row')
      assert.equal(utWorkerBtns[0].dataset.workerId, 'w-ut-1')
      assert.ok(utWorkerBtns[0].querySelector('.bf-tc-svg--blue'), 'Working worker row must display blue gear icon')
      assert.ok(utWorkerBtns[0].textContent.includes('[ai3-sipx] Issue #98 UT 補齊'))

      // Clicking worker row calls fleet.focusWorker with stopPropagation() and does NOT fire focusBot / focusPeerCollab
      requests.length = 0
      const clickResult = utWorkerBtns[0].dispatchClick()
      assert.equal(clickResult.stopped, true, 'Worker row click must call stopPropagation()')
      assert.deepEqual(
        requests.map((r) => r.method),
        ['fleet.focusWorker'],
        'Clicking subcard worker row must invoke only fleet.focusWorker'
      )
      assert.deepEqual(requests[0].input, { botId: 'ut', workerId: 'w-ut-1' })

      // Clicking UT subcard header jumps directly to collab chat (fleet.focusPeerCollab)
      requests.length = 0
      utSub.querySelector('.bf-subcard-identity')!.dispatchClick()
      assert.equal(requests[0]?.method, 'fleet.focusPeerCollab')
      assert.deepEqual(requests[0]?.input, {
        helperBotId: 'ut',
        targetChatId: sideChatUt,
        topicShort: 'Issue #98 UT 補齊'
      })

      // 3b. UI/UX 设计师 subcard (0 active workers): keeps exact 1-line .bf-subcard-topic-btn unchanged
      const uiuxSub = clusterEl.querySelector('[data-bot-card="uiux"]')!
      assert.ok(uiuxSub)
      assert.equal(uiuxSub.querySelectorAll('.bf-subcard-worker-btn').length, 0)
      assert.ok(uiuxSub.querySelector('.bf-subcard-topic-btn'), 'Worker-less subcard must keep 1-line topic row unchanged')

      // 3c. QA 测试员 subcard (needsYou + 3 active workers + 1 done worker):
      // needsYou appears BEFORE worker list; max 2 active worker rows shown; "+1" fold opens Tasks drawer
      const qaSub = clusterEl.querySelector('[data-bot-card="qa"]')!
      assert.ok(qaSub)
      const qaChildren = qaSub.children
      const nyIdx = qaChildren.findIndex((c) => c.classList.contains('bf-subcard-ny-body'))
      const wkIdx = qaChildren.findIndex((c) => c.classList.contains('bf-subcard-workers'))
      assert.ok(nyIdx > 0 && wkIdx > nyIdx, 'Needs-you block must render before embedded worker rows')
      assert.equal(qaSub.querySelector('.bf-subcard-topic-btn'), null)

      const qaWorkerBtns = qaSub.querySelectorAll('.bf-subcard-worker-btn')
      assert.equal(qaWorkerBtns.length, 2, 'Subcard must cap embedded worker rows at 2')
      assert.deepEqual(
        qaWorkerBtns.map((b) => b.dataset.workerId),
        ['w-qa-1', 'w-qa-2']
      )
      const moreBtn = qaSub.querySelector('.bf-subcard-worker-more')!
      assert.ok(moreBtn, 'Exceeding 2 active workers must render compact +N fold button')
      assert.ok(moreBtn.textContent.includes('+1'), `Expected +1 fold button, got "${moreBtn.textContent}"`)

      // Clicking +1 fold opens detail drawer on Tasks tab without bubbling
      const moreClick = moreBtn.dispatchClick()
      assert.equal(moreClick.stopped, true, '+N fold button must call stopPropagation()')
      await new Promise((r) => setTimeout(r, 25))
      const tasksTab = root.querySelector('#bf-detail-tab-tasks')
      assert.ok(tasksTab, 'Clicking +N fold must open Detail Drawer with Tasks tab')
      assert.equal(
        tasksTab!.classList.contains('is-active'),
        true,
        'Clicking +N fold must activate the Tasks tab in Detail Drawer'
      )
      assert.equal(
        requests.some((r) => r.method === 'fleet.botDetail' && (r.input as { botId?: string })?.botId === 'qa'),
        true,
        'Opening Detail Drawer from +N fold must load detail for QA bot'
      )
    } finally {
      restore()
    }
  })

  it('4. CSS & manifest guardrails: 5-theme tokens, reduced-transparency, ellipsis truncation, 0 new backdrop-filter/animations, 0 new permissions', () => {
    const css = fs.readFileSync(path.join(SRC_DIR, 'panel/styles.css'), 'utf8')
    const manifest = JSON.parse(fs.readFileSync(path.join(SRC_DIR, '../orca-plugin.json'), 'utf8'))

    assert.match(css, /\.bf-subcard-workers\s*\{/)
    assert.match(css, /\.bf-subcard-worker-btn\s*\{/)
    assert.match(css, /\.bf-subcard-worker-title\s*\{[^}]*text-overflow:\s*ellipsis/)

    // 5-theme coverage + prefers-reduced-transparency
    assert.ok(css.includes('html.light[data-bf-theme="follow"] .bf-subcard-worker-btn'))
    assert.ok(css.includes('html[data-bf-theme="glass-light"] .bf-subcard-worker-btn'))
    assert.ok(css.includes('html[data-bf-theme="glass-dark"] .bf-subcard-worker-btn'))
    assert.ok(css.includes('html[data-bf-theme="terminal"] .bf-subcard-worker-btn'))
    assert.ok(css.includes('html[data-bf-theme="cvd"] .bf-subcard-worker-btn'))
    assert.match(css, /@media\s*\(prefers-reduced-transparency:\s*reduce\)[\s\S]*\.bf-subcard-worker-btn/)

    // Item 985+ section remains 0 backdrop-filter and 0 animations
    const idx985 = css.indexOf('Item 985:')
    assert.ok(idx985 > 0)
    const css985 = css.slice(idx985)
    assert.equal(/backdrop-filter\s*:/.test(css985), false, 'Must add 0 backdrop-filter layers')
    assert.equal(/@keyframes|animation\s*:/.test(css985), false, 'Must add 0 keyframe animations')

    // Zero new capabilities in orca-plugin.json
    assert.deepEqual(
      manifest.capabilities.map((c: { kind: string }) => c.kind),
      ['workspace:read', 'workspace:write', 'agent:read', 'storage:own']
    )
  })
})
