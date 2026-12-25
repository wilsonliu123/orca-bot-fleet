import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { describe, it } from 'node:test'
import { UNCATEGORIZED_GROUP_ID } from './grouping.ts'
import { parseWorktreePsPayload } from './orca-cli.ts'
import { BotFleetApp } from './panel/app.ts'
import {
  FANOUT_COLLAPSE_THRESHOLD,
  FANOUT_DEFAULT_VISIBLE,
  MAX_INDENT_DEPTH,
  buildDeckClusters,
  createStickyDeckLayoutState,
  distributeClustersIntoColumns,
  estimateClusterWeight,
  isDedicatedAbsorbedHelper
} from './panel/collab-cluster.ts'
import type { FleetBotNode, FleetGroup, FleetPeerEdge, FleetWorkerNode } from './protocol.ts'

const SRC_DIR = path.dirname(new URL(import.meta.url).pathname)
const SAMPLE_PNG_DATA_URL =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII='

function makeWorker(overrides: Partial<FleetWorkerNode> = {}): FleetWorkerNode {
  return {
    id: overrides.id ?? 'w-1',
    workspaceListId: overrides.workspaceListId ?? 'ws-w',
    worktreeId: overrides.worktreeId ?? 'wt-w',
    path: overrides.path ?? '/work/w',
    name: overrides.name ?? 'worker-1',
    repo: overrides.repo ?? 'repo',
    branch: overrides.branch ?? 'feat/work',
    agent: overrides.agent ?? 'antigravity',
    state: overrides.state ?? 'working',
    taskTitle: overrides.taskTitle ?? '執行獨立任務',
    terminalId: overrides.terminalId ?? 't-1',
    dispatchId: overrides.dispatchId ?? 'd-1',
    taskId: overrides.taskId ?? 'tk-1',
    prLink: overrides.prLink ?? null,
    lastActivityAt: overrides.lastActivityAt ?? 1_766_643_600_000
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
    lastActivityAt: overrides.lastActivityAt ?? 1_766_643_600_000,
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
  updatedAt = 1_766_643_590_000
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
  dispatchEventWithBubble(type: string, extra: Record<string, unknown> = {}): void {
    let stopped = false
    const ev = {
      target: this,
      currentTarget: this,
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
  }
  dispatchClick(): void {
    this.dispatchEventWithBubble('click')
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

function installFakeDom(viewportWidth = 380, viewportHeight = 720) {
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

describe('Item 985: Magnetic Nested Collab Cluster (No-Pod-Box Persistent Hierarchy)', () => {
  it('1. Mode 1 dedicated absorption vs Mode 2 multi-lead / independent-worker / independent-needsYou split', () => {
    const now = 1_766_643_600_000
    const ePlugUiux = makePairEdges({ id: 'lead-1', name: 'orca pluginer' }, { id: 'h-uiux', name: 'UI/UX 设计师' }, '版面設計', 'chat-uiux', 'pending', now - 10_000)
    const ePlugStandby = makePairEdges({ id: 'lead-1', name: 'orca pluginer' }, { id: 'h-recent', name: '剛回傳助手' }, '字體檢查', 'chat-recent', 'recent', now - 12_000)
    const ePlugShared = makePairEdges({ id: 'lead-1', name: 'orca pluginer' }, { id: 'h-shared', name: 'PR 审查员' }, '安全審查', 'chat-pr-1', 'pending', now - 15_000)
    const eLead2Shared = makePairEdges({ id: 'lead-2', name: 'sipx agent' }, { id: 'h-shared', name: 'PR 审查员' }, '錄音審查', 'chat-pr-2', 'pending', now - 14_000)
    const ePlugIndepWorker = makePairEdges({ id: 'lead-1', name: 'orca pluginer' }, { id: 'h-wk', name: '獨立工單員' }, '順手看規格', 'chat-wk', 'pending', now - 16_000)
    const ePlugIndepNy = makePairEdges({ id: 'lead-1', name: 'orca pluginer' }, { id: 'h-ny', name: '他線拍板員' }, '評估方向', 'chat-ny-col', 'pending', now - 17_000)

    const lead1 = makeBot({
      id: 'lead-1',
      name: 'orca pluginer',
      state: 'running',
      workers: [makeWorker({ id: 'w-lead1' })],
      runningWorkerCount: 1,
      peerEdges: [ePlugUiux.outEdge, ePlugStandby.outEdge, ePlugShared.outEdge, ePlugIndepWorker.outEdge, ePlugIndepNy.outEdge],
      lastActivityAt: now - 30_000
    })
    const lead2 = makeBot({
      id: 'lead-2',
      name: 'sipx agent',
      state: 'running',
      workers: [makeWorker({ id: 'w-lead2' })],
      runningWorkerCount: 1,
      peerEdges: [eLead2Shared.outEdge],
      lastActivityAt: now - 5_000
    })
    // Dedicated with collab-scoped needsYou -> Mode 1 (amber subcard + urgency bubbling!)
    const hUiux = makeBot({
      id: 'h-uiux',
      name: 'UI/UX 设计师',
      state: 'running_needs_you',
      needsYouCount: 1,
      needsYouItems: [{ uid: 'ny-1', number: 985, title: '確認縮排', question: '22px OK?', chatId: 'chat-uiux', chatKind: 'collab', prLink: null }],
      peerEdges: [ePlugUiux.inEdge],
      lastActivityAt: now - 8_000
    })
    // Dedicated just_finished (<= 30s) helper with fresh recent inbound edge while lead is active -> stays docked in Mode 1 during 30s completion trace!
    const hRecent = makeBot({
      id: 'h-recent',
      name: '剛回傳助手',
      state: 'just_finished',
      justFinishedAt: now - 12_000,
      peerEdges: [ePlugStandby.inEdge],
      lastActivityAt: now - 12_000
    })
    // Shared across 2 leads -> Mode 2
    const hShared = makeBot({
      id: 'h-shared',
      name: 'PR 审查员',
      state: 'running',
      peerEdges: [ePlugShared.inEdge, eLead2Shared.inEdge],
      lastActivityAt: now - 14_000
    })
    // Has own active worker -> Mode 2
    const hWk = makeBot({
      id: 'h-wk',
      name: '獨立工單員',
      state: 'running',
      workers: [makeWorker({ id: 'w-indep', state: 'working' })],
      runningWorkerCount: 1,
      peerEdges: [ePlugIndepWorker.inEdge],
      lastActivityAt: now - 16_000
    })
    // Has needsYouItem in a DIFFERENT chat -> Mode 2
    const hNy = makeBot({
      id: 'h-ny',
      name: '他線拍板員',
      state: 'needs_you',
      needsYouCount: 1,
      needsYouItems: [{ uid: 'ny-other', number: 12, title: '他案拍板', question: '要發版嗎？', chatId: 'chat-completely-other', chatKind: 'home', prLink: null }],
      peerEdges: [ePlugIndepNy.inEdge],
      lastActivityAt: now - 17_000
    })

    const all = [lead1, lead2, hUiux, hRecent, hShared, hWk, hNy]
    const visibleLeads = new Set(['lead-1', 'lead-2', 'h-uiux', 'h-shared', 'h-wk', 'h-ny'])

    assert.equal(isDedicatedAbsorbedHelper(hUiux, lead1, all, visibleLeads, now), true)
    assert.equal(isDedicatedAbsorbedHelper(hRecent, lead1, all, visibleLeads, now), true)
    assert.equal(isDedicatedAbsorbedHelper(hShared, lead1, all, visibleLeads, now), false)
    assert.equal(isDedicatedAbsorbedHelper(hWk, lead1, all, visibleLeads, now), false)
    assert.equal(isDedicatedAbsorbedHelper(hNy, lead1, all, visibleLeads, now), false)

    const res = buildDeckClusters(all, { selectedGroupFilter: null, statusFilter: 'all', nowMs: now })
    // h-uiux and h-recent are absorbed out of top-level active & standby!
    assert.equal(res.absorbedBotIds.has('h-uiux'), true)
    assert.equal(res.absorbedBotIds.has('h-recent'), true)
    assert.equal(res.standbyBots.some((b) => b.id === 'h-recent'), false, 'Absorbed idle helper must be lifted from standby')
    assert.equal(res.clusters.some((c) => c.lead.id === 'h-uiux'), false)

    // Urgency bubbling: lead-1 inherits h-uiux running_needs_you priority and floats to #1 ahead of lead-2!
    assert.equal(res.clusters[0].lead.id, 'lead-1', 'Cluster with needs_you subcard must bubble to top')
    const lead1Cluster = res.clusters[0]
    const uiuxBranch = lead1Cluster.branches.find((b) => b.peerBot.id === 'h-uiux')!
    assert.equal(uiuxBranch.kind, 'subcard')
    assert.equal(uiuxBranch.tone, 'amber')
    assert.equal(lead1Cluster.branches.find((b) => b.peerBot.id === 'h-recent')?.kind, 'subcard')
    assert.equal(lead1Cluster.branches.find((b) => b.peerBot.id === 'h-shared')?.kind, 'port')
    assert.equal(lead1Cluster.branches.find((b) => b.peerBot.id === 'h-wk')?.kind, 'port')
    assert.equal(lead1Cluster.branches.find((b) => b.peerBot.id === 'h-ny')?.kind, 'port')
  })

  it('2. Cycle protection (A <-> B mutual edges) and MAX_INDENT_DEPTH = 2 relay chain (A -> B -> C -> D)', () => {
    const now = 1_766_643_600_000
    assert.equal(MAX_INDENT_DEPTH, 2)

    // 2a. Mutual A <-> B: neither infinite recursion nor both disappearing!
    const ab = makePairEdges({ id: 'bot-a', name: 'Bot A' }, { id: 'bot-b', name: 'Bot B' }, '問 B', 'c-ab', 'pending', now - 1_000)
    const ba = makePairEdges({ id: 'bot-b', name: 'Bot B' }, { id: 'bot-a', name: 'Bot A' }, '反問 A', 'c-ba', 'pending', now - 2_000)
    const botA = makeBot({ id: 'bot-a', name: 'Bot A', state: 'running_needs_you', needsYouCount: 1, peerEdges: [ab.outEdge, ba.inEdge], lastActivityAt: now - 1_000 })
    const botB = makeBot({ id: 'bot-b', name: 'Bot B', state: 'running', peerEdges: [ba.outEdge, ab.inEdge], lastActivityAt: now - 2_000 })

    const cycleRes = buildDeckClusters([botA, botB], { selectedGroupFilter: null, statusFilter: 'all', nowMs: now })
    assert.equal(cycleRes.clusters.length, 1, 'Mutual cycle must elect exactly one lead instead of both vanishing')
    assert.equal(cycleRes.clusters[0].lead.id, 'bot-a', 'Higher-urgency Bot A wins lead election')
    assert.equal(cycleRes.clusters[0].branches.length, 1)
    assert.equal(cycleRes.clusters[0].branches[0].kind, 'subcard')
    assert.equal(cycleRes.clusters[0].branches[0].peerBot.id, 'bot-b')
    assert.equal(
      cycleRes.clusters[0].branches[0].kind === 'subcard' ? cycleRes.clusters[0].branches[0].children.length : 0,
      0,
      'Docked Bot B must NOT re-attach its own ancestor Bot A'
    )

    // 2b. Relay chain A -> B -> C -> D: B at depth 1, C at depth 2, D exceeds MAX_INDENT_DEPTH and falls back to Mode 2 port + top-level card
    const eAB = makePairEdges({ id: 'a', name: 'A' }, { id: 'b', name: 'B' }, 'Step 1', 'c-1', 'pending', now - 1_000)
    const eBC = makePairEdges({ id: 'b', name: 'B' }, { id: 'c', name: 'C' }, 'Step 2', 'c-2', 'pending', now - 2_000)
    const eCD = makePairEdges({ id: 'c', name: 'C' }, { id: 'd', name: 'D' }, 'Step 3', 'c-3', 'pending', now - 3_000)
    const a = makeBot({ id: 'a', name: 'A', state: 'waiting', peerEdges: [eAB.outEdge] })
    const b = makeBot({ id: 'b', name: 'B', state: 'waiting', peerEdges: [eAB.inEdge, eBC.outEdge] })
    const c = makeBot({ id: 'c', name: 'C', state: 'waiting', peerEdges: [eBC.inEdge, eCD.outEdge] })
    const d = makeBot({ id: 'd', name: 'D', state: 'running', peerEdges: [eCD.inEdge] })

    const chainRes = buildDeckClusters([a, b, c, d], { selectedGroupFilter: null, statusFilter: 'all', nowMs: now })
    const topIds = chainRes.clusters.map((cl) => cl.lead.id)
    assert.deepEqual(new Set(topIds), new Set(['a', 'd']), 'A is root lead, B & C absorbed (depth 1 & 2), D stays top-level')
    const clusterA = chainRes.clusters.find((cl) => cl.lead.id === 'a')!
    const branchB = clusterA.branches[0]
    assert.equal(branchB.kind, 'subcard')
    assert.equal(branchB.depth, 1)
    assert.equal(branchB.peerBot.id, 'b')
    assert.equal(branchB.children.length, 1)
    const branchC = branchB.children[0]
    assert.equal(branchC.kind, 'subcard')
    assert.equal(branchC.depth, 2)
    assert.equal(branchC.peerBot.id, 'c')
    assert.equal(branchC.children.length, 1)
    assert.equal(branchC.children[0].kind, 'port', 'Depth 3 target D must downgrade to Mode 2 coupling port')
    assert.equal(branchC.children[0].peerBot.id, 'd')

    // 2c. 5-node relay chain A -> B -> C -> D -> E is 100% invariant under forward vs reversed allBots order
    const eDE = makePairEdges({ id: 'd', name: 'D' }, { id: 'e', name: 'E' }, 'Step 4', 'c-4', 'pending', now - 4_000)
    const dRelay = makeBot({ id: 'd', name: 'D', state: 'waiting', peerEdges: [eCD.inEdge, eDE.outEdge] })
    const eLeaf = makeBot({ id: 'e', name: 'E', state: 'running', peerEdges: [eDE.inEdge] })
    const forward5 = buildDeckClusters([a, b, c, dRelay, eLeaf], { selectedGroupFilter: null, statusFilter: 'all', nowMs: now })
    const reverse5 = buildDeckClusters([eLeaf, dRelay, c, b, a], { selectedGroupFilter: null, statusFilter: 'all', nowMs: now })

    const serializeTopology = (res: ReturnType<typeof buildDeckClusters>) =>
      res.clusters
        .map((cl) => ({
          lead: cl.lead.id,
          branches: cl.branches.map((br) => ({
            id: br.peerBot.id,
            kind: br.kind,
            depth: br.depth,
            children:
              br.kind === 'subcard'
                ? br.children.map((ch) => ({
                    id: ch.peerBot.id,
                    kind: ch.kind,
                    depth: ch.depth,
                    children: ch.kind === 'subcard' ? ch.children.map((gc) => `${gc.kind}:${gc.peerBot.id}`) : []
                  }))
                : []
          }))
        }))
        .sort((x, y) => x.lead.localeCompare(y.lead))

    assert.deepEqual(
      serializeTopology(forward5),
      serializeTopology(reverse5),
      '5-node relay chain topology must be identical regardless of allBots input order'
    )
    const clusterD = reverse5.clusters.find((cl) => cl.lead.id === 'd')!
    assert.ok(clusterD, 'Detached depth-3 node D becomes its own lead cluster')
    assert.equal(clusterD.branches.length, 1)
    assert.equal(clusterD.branches[0].kind, 'subcard')
    assert.equal(clusterD.branches[0].peerBot.id, 'e', 'E docks as depth-1 subcard under D even in reversed input order')
  })

  it('3. Cross-group filter consistency, [🔔]/[⚠] parent-preserving filter, and atomic 2-column masonry distribution', () => {
    const now = 1_766_643_600_000
    const eAB = makePairEdges({ id: 'lead-a', name: 'Lead A' }, { id: 'helper-b', name: 'Helper B' }, '跨組協作', 'c-cross', 'pending', now - 1_000)
    const leadA = makeBot({ id: 'lead-a', name: 'Lead A', groupId: 'grp-alpha', state: 'running', peerEdges: [eAB.outEdge] })
    const helperB = makeBot({
      id: 'helper-b',
      name: 'Helper B',
      groupId: 'grp-beta',
      state: 'needs_you',
      needsYouCount: 1,
      needsYouItems: [{ uid: 'ny-b', number: 1, title: '審核通過？', question: '同意合併？', chatId: 'c-cross', chatKind: 'collab', prLink: null }],
      peerEdges: [eAB.inEdge]
    })
    const soloC = makeBot({ id: 'solo-c', name: 'Solo C', groupId: 'grp-alpha', state: 'running' })

    // 3a. Viewing Lead A's group (grp-alpha): Helper B from grp-beta docks magnetically under Lead A
    const alphaRes = buildDeckClusters([leadA, helperB, soloC], { selectedGroupFilter: 'grp-alpha', statusFilter: 'all', nowMs: now })
    const clA = alphaRes.clusters.find((c) => c.lead.id === 'lead-a')!
    assert.equal(clA.branches.length, 1)
    assert.equal(clA.branches[0].kind, 'subcard')
    assert.equal(clA.branches[0].peerBot.id, 'helper-b')

    // 3b. Viewing Helper B's group (grp-beta, where Lead A is absent): Helper B falls back to independent card!
    const betaRes = buildDeckClusters([leadA, helperB, soloC], { selectedGroupFilter: 'grp-beta', statusFilter: 'all', nowMs: now })
    assert.equal(betaRes.clusters.length, 1)
    assert.equal(betaRes.clusters[0].lead.id, 'helper-b')
    assert.equal(betaRes.absorbedBotIds.has('helper-b'), false)

    // 3c. Topbar [🔔] filter: Helper B matches needs_you -> Lead A is retained with Helper B as intact mini-cluster (never orphan!)
    const nyRes = buildDeckClusters([leadA, helperB, soloC], { selectedGroupFilter: null, statusFilter: 'needs_you', nowMs: now })
    assert.equal(nyRes.clusters.length, 1)
    assert.equal(nyRes.clusters[0].lead.id, 'lead-a')
    assert.equal(nyRes.clusters[0].branches[0].peerBot.id, 'helper-b')

    // 3d. Atomic 2-column distribution never splits a cluster and accounts for branch heights
    const allRes = buildDeckClusters([leadA, helperB, soloC], { selectedGroupFilter: null, statusFilter: 'all', nowMs: now })
    const [left, right] = distributeClustersIntoColumns(allRes.clusters)
    assert.equal(left.length, 1)
    assert.equal(right.length, 1)
    assert.equal(left[0].lead.id, 'lead-a', 'Urgent cluster stays top-left as an indivisible unit')
    assert.equal(left[0].branches[0].peerBot.id, 'helper-b', 'Helper B remains glued inside left column cluster')
    assert.ok(estimateClusterWeight(left[0]) > estimateClusterWeight(right[0]))
  })

  it('4. Full DOM integration: Mode 1 subcard, Mode 2 port pill + Hover Spotlight, Fan-out >= 4 collapse/expand, organizeMode ⋯, 2-col atomic grid & zero prose', async () => {
    const restore = installFakeDom(760, 720)
    const now = 1_766_643_600_000
    const requests: Array<{ method: string; input: unknown }> = []

    const e1 = makePairEdges({ id: 'lead', name: 'orca pluginer' }, { id: 'h-1', name: 'UI/UX 设计师' }, '介面規格', 'c-1', 'pending', now - 1_000)
    const e2 = makePairEdges({ id: 'lead', name: 'orca pluginer' }, { id: 'h-2', name: 'QA 测试员' }, '自動化回歸', 'c-2', 'pending', now - 2_000)
    const e3 = makePairEdges({ id: 'lead', name: 'orca pluginer' }, { id: 'h-3', name: '文案專員' }, '語系潤飾', 'c-3', 'pending', now - 3_000)
    const e4 = makePairEdges({ id: 'lead', name: 'orca pluginer' }, { id: 'h-4', name: '效能工程師' }, '幀率量測', 'c-4', 'pending', now - 4_000)
    const ePort1 = makePairEdges({ id: 'lead', name: 'orca pluginer' }, { id: 'shared-pr', name: 'PR 审查员' }, '安全審查', 'c-pr1', 'pending', now - 5_000)
    const ePort2 = makePairEdges({ id: 'sipx', name: 'sipx agent' }, { id: 'shared-pr', name: 'PR 审查员' }, '錄音審查', 'c-pr2', 'pending', now - 6_000)

    const groups: FleetGroup[] = [
      { id: 'grp-core', name: '核心組', order: 0, isCustom: true },
      { id: UNCATEGORIZED_GROUP_ID, name: '未分類', order: 99, isCustom: false, isSystemDefault: true }
    ]

    const snap = {
      seq: 1,
      generatedAt: now,
      groups,
      bots: [
        makeBot({
          id: 'lead',
          name: 'orca pluginer',
          avatarKey: 'lead.png',
          groupId: 'grp-core',
          state: 'running',
          workers: [makeWorker({ id: 'w-lead', taskTitle: '磁吸母子樹簇開發' })],
          runningWorkerCount: 1,
          peerEdges: [e1.outEdge, e2.outEdge, e3.outEdge, e4.outEdge, ePort1.outEdge],
          lastActivityAt: now - 10_000
        }),
        makeBot({
          id: 'h-1',
          name: 'UI/UX 设计师',
          avatarKey: 'h1.png',
          groupId: 'grp-core',
          state: 'running_needs_you',
          needsYouCount: 1,
          needsYouItems: [{ uid: 'ny-h1', number: 985, title: '核准軌道對比', question: '採用 22px L 軌？', chatId: 'c-1', chatKind: 'collab', prLink: null }],
          peerEdges: [e1.inEdge],
          lastActivityAt: now - 1_000
        }),
        makeBot({ id: 'h-2', name: 'QA 测试员', avatarKey: 'h2.png', groupId: 'grp-core', state: 'error', peerEdges: [e2.inEdge], lastActivityAt: now - 2_000 }),
        makeBot({ id: 'h-3', name: '文案專員', avatarKey: 'h3.png', groupId: 'grp-core', state: 'running', peerEdges: [e3.inEdge], lastActivityAt: now - 3_000 }),
        makeBot({ id: 'h-4', name: '效能工程師', avatarKey: 'h4.png', groupId: 'grp-core', state: 'waiting', peerEdges: [e4.inEdge], lastActivityAt: now - 4_000 }),
        makeBot({
          id: 'shared-pr',
          name: 'PR 审查员',
          avatarKey: 'pr.png',
          groupId: UNCATEGORIZED_GROUP_ID,
          state: 'running',
          workers: [makeWorker({ id: 'w-pr', taskTitle: 'PR 審查任務' })],
          runningWorkerCount: 1,
          peerEdges: [ePort1.inEdge, ePort2.inEdge],
          lastActivityAt: now - 5_000
        }),
        makeBot({
          id: 'sipx',
          name: 'sipx agent',
          avatarKey: 'sipx.png',
          groupId: UNCATEGORIZED_GROUP_ID,
          state: 'running',
          workers: [makeWorker({ id: 'w-sipx', taskTitle: '通話錄音同步' })],
          runningWorkerCount: 1,
          peerEdges: [ePort2.outEdge],
          lastActivityAt: now - 6_000
        })
      ],
      recentCompletions: [],
      summary: { totalBots: 7, needsYouBots: 1, needsYouItems: 1, runningBots: 4, runningWorkers: 3, waitingBots: 1, justFinishedBots: 0, plannedBots: 0, errorBots: 1 },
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
            return { botId: (input as { botId?: string })?.botId ?? 'lead', avatarKey: 'v.png', dataUrl: SAMPLE_PNG_DATA_URL, kind: 'image', initials: 'OP', bgColor: '#3b82f6' }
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

      // 4a. Wide 2-col grid renders atomic .bf-collab-cluster groups
      assert.equal(root.querySelector('.bf-active-grid')?.dataset.cols, '2')
      const leadClusterEl = root.querySelector('[data-collab-cluster="lead"]')!
      assert.ok(leadClusterEl, 'Lead must be wrapped in .bf-collab-cluster[role="group"]')
      assert.equal(leadClusterEl.getAttribute('role'), 'group')

      // 4b. Lead card removes duplicate internal .bf-tc-collab-btn and displays origin port
      const leadCard = leadClusterEl.querySelector('[data-bot-card="lead"]')!
      assert.equal(leadCard.classList.contains('bf-task-card--is-lead'), true)
      assert.ok(leadCard.querySelector('.bf-collab-origin-port'), 'Lead card must mount origin port')
      assert.equal(leadCard.querySelector('.bf-tc-collab-btn'), null, 'Lead card must remove duplicate .bf-tc-collab-btn for docked peers')

      // 4c. Fan-out >= 4 (5 branches total) collapses by default to top 2 urgent (h-1 amber + h-2 error) + fold pill (+3)
      assert.equal(FANOUT_COLLAPSE_THRESHOLD, 4)
      assert.equal(FANOUT_DEFAULT_VISIBLE, 2)
      assert.equal(leadClusterEl.querySelectorAll('.bf-collab-subcard').length, 2)
      const foldPill = leadClusterEl.querySelector('.bf-collab-fold-pill')!
      assert.ok(foldPill, 'Fan-out >= 4 must render collapse pill')
      assert.ok(foldPill.textContent.includes('+3'), `Expected +3 in fold pill, got "${foldPill.textContent}"`)
      assert.equal(foldPill.querySelectorAll('.bf-fold-av').length, 2, 'Fold pill shows 2 stacked 18px avatars')
      assert.ok(foldPill.querySelector('.bf-fold-av')?.querySelector('.bf-avatar-img'), 'Fold avatars use .bf-avatar-img')

      // Check h-1 subcard: 26px avatar .bf-avatar-img, status badge, [❐], amber needs_you callout, zero prose labels
      const h1Subcard = leadClusterEl.querySelector('[data-bot-card="h-1"]')!
      assert.ok(h1Subcard.querySelector('.bf-subcard-avatar-slot')?.querySelector('.bf-avatar-img'))
      assert.ok(h1Subcard.querySelector('[data-open-drawer="h-1"]'), 'Subcard must keep independent [❐] drawer button')
      assert.ok(h1Subcard.querySelector('.bf-tc-ny-btn'), 'Needs-you subcard expands amber decision callout in-place')
      assert.equal(h1Subcard.textContent.includes('協作者') || h1Subcard.textContent.includes('副手') || h1Subcard.textContent.includes('主導者'), false)

      // Expand Fan-out fold pill -> reveals remaining 2 subcards + 1 Mode 2 port pill (shared-pr)!
      foldPill.dispatchClick()
      const expandedClusterEl = root.querySelector('[data-collab-cluster="lead"]')!
      assert.equal(expandedClusterEl.querySelectorAll('.bf-collab-subcard').length, 4)
      const portPill = expandedClusterEl.querySelector('.bf-collab-port-pill')!
      assert.ok(portPill, 'Expanded fan-out must show Mode 2 dashed coupling port pill for shared-pr')
      assert.ok(portPill.querySelector('.bf-port-av')?.querySelector('.bf-avatar-img'), 'Port pill renders 20px .bf-avatar-img')
      assert.equal(portPill.querySelector('[data-open-drawer]'), null, 'Port pill must NOT duplicate [❐] drawer button')

      // Clicking subcard topic button calls focusPeerCollab
      const h3TopicBtn = expandedClusterEl.querySelector('[data-bot-card="h-3"]')?.querySelector('.bf-subcard-topic-btn')
      assert.ok(h3TopicBtn)
      h3TopicBtn!.dispatchClick()
      assert.equal(
        requests.some((r) => r.method === 'fleet.focusPeerCollab' && (r.input as { helperBotId: string }).helperBotId === 'h-3'),
        true
      )

      // Hovering Mode 2 port pill triggers bidirectional Peer Spotlight on distant full shared-pr card!
      const prFullCard = root.querySelector('[data-bot-card="shared-pr"]')!
      assert.ok(prFullCard, 'Shared helper keeps its own full top-level card')
      portPill.dispatchEventWithBubble('pointerover', { pointerType: 'mouse' })
      assert.equal(root.querySelector('.bf-deck-body')?.classList.contains('has-peer-spotlight'), true)
      assert.equal(prFullCard.classList.contains('is-peer-spotlight'), true, 'Hovering port pill must spotlight distant shared-pr card')
      portPill.dispatchEventWithBubble('pointerout', { relatedTarget: null })
      assert.equal(prFullCard.classList.contains('is-peer-spotlight'), false)

      // Reverse Peer Spotlight: hovering/focusing shared-pr inbound .bf-tc-collab-btn lights up sibling .bf-collab-port-pill!
      const prInboundBtn = prFullCard.querySelector('.bf-tc-collab-btn')!
      assert.ok(prInboundBtn)
      prInboundBtn.dispatchEventWithBubble('pointerover', { pointerType: 'mouse' })
      assert.equal(
        portPill.classList.contains('is-peer-collab-match'),
        true,
        'Reverse Peer Spotlight from shared-pr card must illuminate lead Mode 2 .bf-collab-port-pill'
      )
      prInboundBtn.dispatchEventWithBubble('pointerout', { relatedTarget: null })
      assert.equal(portPill.classList.contains('is-peer-collab-match'), false)
      prInboundBtn.dispatchEventWithBubble('focusin')
      assert.equal(portPill.classList.contains('is-peer-collab-match'), true)
      prInboundBtn.dispatchEventWithBubble('focusout', { relatedTarget: null })
      assert.equal(portPill.classList.contains('is-peer-collab-match'), false)

      // Organize mode: subcards render ⋯ move button in-place without dismantling cluster!
      root.querySelector('[data-more-menu="1"]')?.dispatchClick()
      root.querySelector('[data-more-organize="1"]')?.dispatchClick()
      const h1SubcardOrg = root.querySelector('[data-collab-cluster="lead"]')?.querySelector('[data-bot-card="h-1"]')
      assert.ok(h1SubcardOrg?.querySelector('.bf-tc-org-btn'), 'Organize mode must show ⋯ button on subcards in-place')
    } finally {
      restore()
    }
  })

  it('5. CSS & manifest guardrails: zero pod-box border, 4px vs 12px 1:3 rhythm, zero rail animation, 0 new backdrop-filter, global .bf-avatar-img covers 26px/20px/18px slots, 0 new permissions', () => {
    const css = fs.readFileSync(path.join(SRC_DIR, 'panel/styles.css'), 'utf8')
    const manifest = JSON.parse(fs.readFileSync(path.join(SRC_DIR, '../orca-plugin.json'), 'utf8'))

    // Global .bf-avatar-img covers subcard 26px, port 20px, and fold 18px slots
    const globalAvatarRule = css.match(/(?:^|\n)\.bf-avatar-img[\s\S]*?\{[^}]*\}/)
    assert.ok(globalAvatarRule)
    for (const sel of ['.bf-subcard-avatar-slot img', '.bf-port-av img', '.bf-fold-av img']) {
      assert.ok(globalAvatarRule![0].includes(sel), `Global .bf-avatar-img cover rule must include ${sel}`)
    }

    // Inter-cluster gap is 12px while intra-cluster branch padding-top is 4px (3:1 Gestalt rhythm)
    assert.match(css, /\.bf-active-grid--cols-2\s*\{[^}]*gap:\s*12px/)
    assert.match(css, /\.bf-active-col\s*\{[^}]*gap:\s*12px/)
    assert.match(css, /\.bf-collab-branch\s*\{[^}]*padding-left:\s*22px[^}]*padding-top:\s*4px/)

    // Cluster container has NO pod box border or background
    const clusterRule = css.match(/(?:^|\n)\.bf-collab-cluster\s*\{[^}]*\}/)
    assert.ok(clusterRule, 'Expected .bf-collab-cluster rule')
    assert.equal(/border\s*:/.test(clusterRule![0]), false, 'Cluster container must NOT draw a pod-box border')
    assert.equal(/background\s*:/.test(clusterRule![0]), false, 'Cluster container must NOT draw a pod-box background')

    // Zero marquee/dash animation on L-rail or elbow SVG, zero new backdrop-filter in Item 985 section
    const idx985 = css.indexOf('Item 985:')
    assert.ok(idx985 > 0, 'Expected Item 985 CSS section marker')
    const css985 = css.slice(idx985)
    assert.equal(/backdrop-filter\s*:/.test(css985), false, 'Item 985 styles must add 0 backdrop-filter layers')
    assert.equal(/@keyframes|animation\s*:/.test(css985), false, 'L-rails and elbows must have zero marquee/flow animation')

    // UX audit Major-1 + Polish-1/2/3 guardrails:
    // Light amber rail uses high-contrast #92400e (>= 6:1 on #EEF2F6 & #DBECFB), distinct CVD slot-1 dash 9 3 2 3, and pretty CJK wrapping
    assert.ok(css985.includes('--bf-collab-rail-amber: #92400e;'), 'Light themes must use >= 3.0:1 high-contrast amber rail token (#92400e)')
    assert.ok(css985.includes('stroke-dasharray: 9 3 2 3;'), 'CVD slot 1 must use distinct dash-dot pattern 9 3 2 3')
    assert.match(css, /\.bf-tc-ny-question\s*\{[^}]*text-wrap:\s*pretty;/)

    // Zero new permissions in orca-plugin.json
    assert.deepEqual(
      manifest.capabilities.map((c: { kind: string }) => c.kind),
      ['workspace:read', 'workspace:write', 'agent:read', 'storage:own']
    )
  })

  it('6. Regression Bug #1: settled recent collab helpers (idle / planned / unrelated active / >30s just_finished) NEVER resurrect under newly running lead, while pending & <=30s just_finished still dock', async () => {
    const now = 1_766_643_600_000
    const twentyEightMinAgo = now - 28 * 60_000
    const tenSecAgo = now - 10_000

    const eIdleOld = makePairEdges(
      { id: 'lead', name: 'orca pluginer' },
      { id: 'pr-idle', name: 'PR 审查员' },
      '[orca-bot-fleet] Item 985 無外框磁吸母子樹簇 PR 審查',
      'chat-pr-old',
      'recent',
      twentyEightMinAgo
    )
    const eIdleFresh = makePairEdges(
      { id: 'lead', name: 'orca pluginer' },
      { id: 'helper-idle-fresh', name: '剛休息助手' },
      '剛回傳但已待機',
      'chat-idle-fresh',
      'recent',
      tenSecAgo
    )
    const ePlannedOld = makePairEdges(
      { id: 'lead', name: 'orca pluginer' },
      { id: 'pr-planned', name: 'PR 审查员(有待辦)' },
      '[orca-bot-fleet] Item 985 無外框磁吸母子樹簇 PR 審查',
      'chat-pr-planned',
      'recent',
      twentyEightMinAgo
    )
    const eBusyOld = makePairEdges(
      { id: 'lead', name: 'orca pluginer' },
      { id: 'helper-busy-other', name: '他案忙碌助手' },
      '半小時前舊協作',
      'chat-busy-old',
      'recent',
      twentyEightMinAgo
    )
    const eJustFinOldEdge = makePairEdges(
      { id: 'lead', name: 'orca pluginer' },
      { id: 'helper-jf-unrelated', name: '他案剛完成助手' },
      '28分鐘前舊邊',
      'chat-jf-old',
      'recent',
      twentyEightMinAgo
    )
    const ePendingLive = makePairEdges(
      { id: 'lead', name: 'orca pluginer' },
      { id: 'uiux-live', name: 'UI/UX 设计师' },
      '[雙外掛聖誕企劃] 視覺微元素',
      'chat-uiux-live',
      'pending',
      tenSecAgo
    )
    const eJustFinFresh = makePairEdges(
      { id: 'lead', name: 'orca pluginer' },
      { id: 'helper-jf-fresh', name: '剛交卷助手' },
      '剛完成回覆 <= 30s',
      'chat-jf-fresh',
      'recent',
      tenSecAgo
    )

    const lead = makeBot({
      id: 'lead',
      name: 'orca pluginer',
      state: 'running',
      workers: [makeWorker({ id: 'w-new', taskTitle: '全新無關問題' })],
      runningWorkerCount: 1,
      peerEdges: [
        eIdleOld.outEdge,
        eIdleFresh.outEdge,
        ePlannedOld.outEdge,
        eBusyOld.outEdge,
        eJustFinOldEdge.outEdge,
        ePendingLive.outEdge,
        eJustFinFresh.outEdge
      ],
      lastActivityAt: now
    })
    const prIdle = makeBot({
      id: 'pr-idle',
      name: 'PR 审查员',
      state: 'idle',
      peerEdges: [eIdleOld.inEdge],
      lastActivityAt: twentyEightMinAgo
    })
    const helperIdleFresh = makeBot({
      id: 'helper-idle-fresh',
      name: '剛休息助手',
      state: 'idle',
      peerEdges: [eIdleFresh.inEdge],
      lastActivityAt: tenSecAgo
    })
    const prPlanned = makeBot({
      id: 'pr-planned',
      name: 'PR 审查员(有待辦)',
      state: 'planned',
      plannedCount: 1,
      peerEdges: [ePlannedOld.inEdge],
      lastActivityAt: twentyEightMinAgo
    })
    const helperBusyOther = makeBot({
      id: 'helper-busy-other',
      name: '他案忙碌助手',
      state: 'running',
      peerEdges: [eBusyOld.inEdge],
      lastActivityAt: now - 1_000
    })
    const helperJfUnrelated = makeBot({
      id: 'helper-jf-unrelated',
      name: '他案剛完成助手',
      state: 'just_finished',
      justFinishedAt: now - 5_000,
      peerEdges: [eJustFinOldEdge.inEdge],
      lastActivityAt: now - 5_000
    })
    const uiuxLive = makeBot({
      id: 'uiux-live',
      name: 'UI/UX 设计师',
      state: 'running',
      peerEdges: [ePendingLive.inEdge],
      lastActivityAt: now - 2_000
    })
    const helperJfFresh = makeBot({
      id: 'helper-jf-fresh',
      name: '剛交卷助手',
      state: 'just_finished',
      justFinishedAt: tenSecAgo,
      peerEdges: [eJustFinFresh.inEdge],
      lastActivityAt: tenSecAgo
    })

    const all = [
      lead,
      prIdle,
      helperIdleFresh,
      prPlanned,
      helperBusyOther,
      helperJfUnrelated,
      uiuxLive,
      helperJfFresh
    ]
    const visibleLeads = new Set(['lead', 'pr-planned', 'helper-busy-other', 'helper-jf-unrelated', 'uiux-live', 'helper-jf-fresh'])

    // Stale/idle/planned/unrelated recent helpers MUST NOT be absorbed
    assert.equal(isDedicatedAbsorbedHelper(prIdle, lead, all, visibleLeads, now), false)
    assert.equal(isDedicatedAbsorbedHelper(helperIdleFresh, lead, all, visibleLeads, now), false)
    assert.equal(isDedicatedAbsorbedHelper(prPlanned, lead, all, visibleLeads, now), false)
    assert.equal(isDedicatedAbsorbedHelper(helperBusyOther, lead, all, visibleLeads, now), false)
    assert.equal(isDedicatedAbsorbedHelper(helperJfUnrelated, lead, all, visibleLeads, now), false)

    // Paired positive controls: live pending & fresh <=30s just_finished DO dock
    assert.equal(isDedicatedAbsorbedHelper(uiuxLive, lead, all, visibleLeads, now), true)
    assert.equal(isDedicatedAbsorbedHelper(helperJfFresh, lead, all, visibleLeads, now), true)

    const res = buildDeckClusters(all, { selectedGroupFilter: null, statusFilter: 'all', nowMs: now })
    const leadCluster = res.clusters.find((c) => c.lead.id === 'lead')!
    assert.ok(leadCluster)
    const branchIds = leadCluster.branches.map((b) => b.peerBot.id)
    assert.deepEqual(new Set(branchIds), new Set(['uiux-live', 'helper-jf-fresh']))

    // Idle settled helpers stay peacefully in Standby
    assert.equal(res.standbyBots.some((b) => b.id === 'pr-idle'), true, '28m-old idle PR reviewer must stay in Standby')
    assert.equal(res.standbyBots.some((b) => b.id === 'helper-idle-fresh'), true, 'Already-idle recent helper must stay in Standby')
    // Planned/busy/unrelated helpers stay independent top-level clusters (never absorbed or ported!)
    assert.equal(res.clusters.some((c) => c.lead.id === 'pr-planned'), true)
    assert.equal(res.clusters.some((c) => c.lead.id === 'helper-busy-other'), true)
    assert.equal(res.clusters.some((c) => c.lead.id === 'helper-jf-unrelated'), true)

    // After 30s TTL elapses (now + 31_000), helperJfFresh ALSO detaches cleanly!
    const afterTtl = buildDeckClusters(all, {
      selectedGroupFilter: null,
      statusFilter: 'all',
      nowMs: now + 31_000
    })
    const leadClusterAfter = afterTtl.clusters.find((c) => c.lead.id === 'lead')!
    assert.deepEqual(
      leadClusterAfter.branches.map((b) => b.peerBot.id),
      ['uiux-live'],
      'Fresh just_finished recent helper must detach once > 30s'
    )

    // DOM verification: no zombie subcard, no zombie port pill, no zombie collab row
    const restore = installFakeDom(760, 720)
    try {
      const snap = {
        seq: 1,
        generatedAt: now,
        groups: [{ id: UNCATEGORIZED_GROUP_ID, name: '未分類', order: 99, isCustom: false, isSystemDefault: true }],
        bots: [lead, prIdle, prPlanned, uiuxLive],
        recentCompletions: [],
        summary: { totalBots: 4, needsYouBots: 0, needsYouItems: 0, runningBots: 2, runningWorkers: 1, waitingBots: 0, justFinishedBots: 0, plannedBots: 1, errorBots: 0 },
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
          request: async (method: string) => {
            if (method === 'fleet.connect' || method === 'fleet.snapshot') return structuredClone(snap)
            return { ok: true }
          }
        }
      }
      const root = new FakeElement('main')
      const app = new BotFleetApp(root as unknown as HTMLElement)
      app.init()
      await new Promise((r) => setTimeout(r, 30))

      const clusterEl = root.querySelector('[data-collab-cluster="lead"]')!
      assert.ok(clusterEl)
      assert.equal(clusterEl.querySelector('[data-bot-card="pr-idle"]'), null)
      assert.equal(clusterEl.querySelector('[data-bot-card="pr-planned"]'), null)
      assert.equal(clusterEl.querySelectorAll('.bf-collab-port-pill').length, 0)
      assert.equal(clusterEl.querySelector('[data-bot-card="lead"]')?.querySelector('.bf-tc-collab-btn'), null)
      assert.ok(clusterEl.querySelector('[data-bot-card="uiux-live"]'), 'Live pending UI/UX helper remains docked')
      assert.ok(root.querySelector('.bf-standby-section')?.querySelector('[data-bot-id="pr-idle"]'), 'Settled idle PR reviewer stays in Standby')
    } finally {
      restore()
    }
  })

  it('7. Regression Bug #2: main/master worktree never inherits stale historical linkedItems PR onto unrelated tasks, while explicit PR mention & dedicated feature worktrees still show [PR #N]', () => {
    // 7a. Exact real-world repro: main worktree with month-old linkedItems pull/2, pull/4, pull/9 + unrelated v0.4.2 task
    const mainUnrelated = parseWorktreePsPayload({
      ok: true,
      result: {
        worktrees: [
          {
            worktreeId: 'repo::/Users/wilsonliu/orca/orca-token-used',
            path: '/Users/wilsonliu/orca/orca-token-used',
            displayName: 'main',
            repo: 'orca-token-used',
            branch: 'refs/heads/main',
            isMainWorktree: true,
            defaultBranch: true,
            status: 'working',
            lastActivityAt: 1_798_182_868_240,
            linkedPR: null,
            linkedItems: [
              {
                provider: 'github',
                type: 'pr',
                number: 2,
                url: 'https://github.com/wilsonliu123/orca-token-used/pull/2',
                origins: [{ kind: 'observed', sessionId: '1518f7f8-b6c2-4bd2-a253-cfb5e624579c', label: '#orca debug' }]
              },
              {
                provider: 'github',
                type: 'pr',
                number: 4,
                url: 'https://github.com/wilsonliu123/orca-token-used/pull/4',
                origins: [{ kind: 'observed', sessionId: '8a1bba02-76be-493e-a0c6-53228da0aafb' }]
              }
            ],
            agents: [
              {
                state: 'working',
                agentType: 'antigravity',
                taskTitle: '唯讀盤點 Token Pulse v0.4.2 聖誕節視覺微元素掛載點',
                orcaSessionId: '99999999-aaaa-bbbb-cccc-dddddddddddd',
                updatedAt: 1_798_182_868_240
              }
            ]
          }
        ]
      }
    })
    assert.equal(mainUnrelated.length, 1)
    assert.equal(mainUnrelated[0].prLink, null, 'Unrelated task on main worktree MUST NOT inherit stale PR #2 (and v0.4.2 must not match #2)')

    // 7b. Master branch without explicit isMainWorktree flag + empty agents (terminal task) -> also null
    const masterTerminal = parseWorktreePsPayload({
      ok: true,
      result: {
        worktrees: [
          {
            worktreeId: 'repo::/work/master',
            path: '/work/master',
            displayName: 'master',
            branch: 'master',
            status: 'working',
            linkedItems: [{ provider: 'github', type: 'pr', number: 5, url: 'https://github.com/org/repo/pull/5' }],
            agents: []
          }
        ]
      }
    })
    assert.equal(masterTerminal[0].prLink, null, 'master branch worktree without explicit task match must not inherit worktree-level linkedItems')

    // 7c. Paired positive on main: task explicitly mentions PR #4 in title -> resolves PR #4
    const mainExplicitMention = parseWorktreePsPayload({
      ok: true,
      result: {
        worktrees: [
          {
            worktreeId: 'repo::/Users/wilsonliu/orca/orca-token-used',
            path: '/Users/wilsonliu/orca/orca-token-used',
            displayName: 'main',
            branch: 'refs/heads/main',
            isMainWorktree: true,
            defaultBranch: true,
            status: 'working',
            linkedItems: [
              { provider: 'github', type: 'pr', number: 2, url: 'https://github.com/wilsonliu123/orca-token-used/pull/2' },
              { provider: 'github', type: 'pr', number: 4, url: 'https://github.com/wilsonliu123/orca-token-used/pull/4' }
            ],
            agents: [
              {
                state: 'working',
                taskTitle: '複查 PR #4 合併後回歸問題',
                orcaSessionId: 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee'
              }
            ]
          }
        ]
      }
    })
    assert.deepEqual(mainExplicitMention[0].prLink, {
      label: 'PR #4',
      url: 'https://github.com/wilsonliu123/orca-token-used/pull/4'
    })

    // 7d. Paired positive on main: active agent session matches linkedItem origin sessionId -> resolves that PR
    const mainOriginMatch = parseWorktreePsPayload({
      ok: true,
      result: {
        worktrees: [
          {
            worktreeId: 'repo::/Users/wilsonliu/orca/orca-token-used',
            path: '/Users/wilsonliu/orca/orca-token-used',
            displayName: 'main',
            branch: 'refs/heads/main',
            isMainWorktree: true,
            status: 'working',
            linkedItems: [
              {
                provider: 'github',
                type: 'pr',
                number: 9,
                url: 'https://github.com/wilsonliu123/orca-token-used/pull/9',
                origins: [{ kind: 'observed', sessionId: '610920ef-03a8-4a1c-840e-72fdd5ee6622' }]
              }
            ],
            agents: [
              {
                state: 'working',
                taskTitle: 'Release Token Pulse',
                orcaSessionId: '610920ef-03a8-4a1c-840e-72fdd5ee6622'
              }
            ]
          }
        ]
      }
    })
    assert.deepEqual(mainOriginMatch[0].prLink, {
      label: 'PR #9',
      url: 'https://github.com/wilsonliu123/orca-token-used/pull/9'
    })

    // 7e. Dedicated feature branch worktree: skips merged/closed PRs and keeps active PR
    const featureBranch = parseWorktreePsPayload({
      ok: true,
      result: {
        worktrees: [
          {
            worktreeId: 'repo::/work/feat-deck',
            path: '/work/feat-deck',
            displayName: 'feat-deck',
            branch: 'refs/heads/feat/task-first-command-deck',
            isMainWorktree: false,
            defaultBranch: false,
            status: 'working',
            linkedItems: [
              { provider: 'github', type: 'pr', number: 7, state: 'merged', url: 'https://github.com/org/repo/pull/7' },
              { provider: 'github', type: 'pr', number: 15, state: 'open', url: 'https://github.com/org/repo/pull/15' }
            ],
            agents: [{ state: 'working', taskTitle: 'Implement feature' }]
          }
        ]
      }
    })
    assert.deepEqual(featureBranch[0].prLink, {
      label: 'PR #15',
      url: 'https://github.com/org/repo/pull/15'
    })

    // 7f. PR review boundary fixes on main:
    // - Bare "Bug #2" / "Issue #2" MUST NOT false-match pull/2
    // - URL prefix ".../pull/20" MUST NOT false-match ".../pull/2"
    // - CJK-adjacent "審查PR #4" DOES match pull/4
    const mainBoundaryFalsePositives = parseWorktreePsPayload({
      ok: true,
      result: {
        worktrees: [
          {
            worktreeId: 'repo::/Users/wilsonliu/orca/orca-token-used',
            path: '/Users/wilsonliu/orca/orca-token-used',
            displayName: 'main',
            branch: 'refs/heads/main',
            isMainWorktree: true,
            status: 'working',
            linkedItems: [
              { provider: 'github', type: 'pr', number: 2, url: 'https://github.com/wilsonliu123/orca-token-used/pull/2' }
            ],
            agents: [
              {
                state: 'working',
                taskTitle: '修復 Bug #2 與檢查 https://github.com/wilsonliu123/orca-token-used/pull/20',
                orcaSessionId: 'cccccccc-dddd-eeee-ffff-000000000000'
              }
            ]
          },
          {
            worktreeId: 'repo::/Users/wilsonliu/orca/orca-token-used-cjk',
            path: '/Users/wilsonliu/orca/orca-token-used-cjk',
            displayName: 'main',
            branch: 'refs/heads/main',
            isMainWorktree: true,
            status: 'working',
            linkedItems: [
              { provider: 'github', type: 'pr', number: 4, url: 'https://github.com/wilsonliu123/orca-token-used/pull/4' }
            ],
            agents: [
              {
                state: 'working',
                taskTitle: '審查PR #4 安全性',
                orcaSessionId: 'dddddddd-eeee-ffff-0000-111111111111'
              }
            ]
          }
        ]
      }
    })
    assert.equal(
      mainBoundaryFalsePositives[0].prLink,
      null,
      'Bare "Bug #2" and URL ".../pull/20" MUST NOT falsely match historical pull/2 on main'
    )
    assert.deepEqual(mainBoundaryFalsePositives[1].prLink, {
      label: 'PR #4',
      url: 'https://github.com/wilsonliu123/orca-token-used/pull/4'
    })
  })

  it('8. Regression Bug #3: Zero-Jump sticky anchoring locks in-card worker order, top-level cluster order, 2-col left/right pinning, and preserves deck scrollTop across live fleet.patch updates', async () => {
    const restore = installFakeDom(760, 720)
    const now = 1_766_643_600_000
    const patchListeners: Array<(patch: unknown) => void> = []

    const baseSnap = {
      seq: 1,
      generatedAt: now,
      groups: [{ id: UNCATEGORIZED_GROUP_ID, name: '未分類', order: 99, isCustom: false, isSystemDefault: true }],
      bots: [
        makeBot({
          id: 'bot-plug',
          name: 'orca pluginer',
          state: 'running',
          runningWorkerCount: 2,
          workers: [
            makeWorker({ id: 'w-fix', taskTitle: '修復主 Bot 新一輪啟動 Bug', state: 'working', lastActivityAt: now - 1_000 }),
            makeWorker({ id: 'w-audit', taskTitle: '唯讀盤點 Token Pulse 掛載點', state: 'working', lastActivityAt: now - 5_000 })
          ],
          lastActivityAt: now - 1_000
        }),
        makeBot({
          id: 'bot-sipx',
          name: 'sipx agent',
          state: 'running',
          runningWorkerCount: 1,
          workers: [makeWorker({ id: 'w-sipx', taskTitle: '/china-software-provenance-audit', state: 'working', lastActivityAt: now - 3_000 })],
          lastActivityAt: now - 3_000
        }),
        makeBot({
          id: 'bot-sipx-next',
          name: 'sipx-next agent',
          state: 'running',
          runningWorkerCount: 0,
          workers: [],
          lastActivityAt: now - 4_000
        })
      ],
      recentCompletions: [],
      summary: { totalBots: 3, needsYouBots: 0, needsYouItems: 0, runningBots: 3, runningWorkers: 3, waitingBots: 0, justFinishedBots: 0, plannedBots: 0, errorBots: 0 },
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
        on(event: string, fn: (payload: unknown) => void) {
          if (event === 'fleet.patch') patchListeners.push(fn)
        },
        request: async (method: string) => {
          if (method === 'fleet.connect' || method === 'fleet.snapshot') return structuredClone(baseSnap)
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
      assert.ok(patchListeners.length > 0, 'App must subscribe to fleet.patch')
      const emitPatch = (patch: unknown) => {
        for (const fn of patchListeners) fn(patch)
      }

      const readTaskOrder = (botId: string) =>
        root
          .querySelector(`[data-bot-card="${botId}"]`)!
          .querySelectorAll('.bf-tc-task-btn')
          .map((b) => b.dataset.workerId)

      const readColBotIds = () => {
        const cols = root.querySelectorAll('.bf-active-col')
        assert.equal(cols.length, 2)
        return cols.map((col) =>
          col.querySelectorAll('[data-bot-card]').map((c) => c.dataset.botCard)
        )
      }

      // Initial render snapshot
      assert.deepEqual(readTaskOrder('bot-plug'), ['w-fix', 'w-audit'])
      const [initLeft, initRight] = readColBotIds()
      assert.deepEqual(initLeft, ['bot-plug'])
      assert.deepEqual(initRight, ['bot-sipx', 'bot-sipx-next'])

      // Scroll down inside .bf-deck-body before patch
      const deckBodyBefore = root.querySelector('.bf-deck-body')!
      deckBodyBefore.scrollTop = 185

      // Live patch 1 (37s later): w-audit & bot-sipx-next get MUCH newer lastActivityAt, AND bot-plug shrinks while bot-sipx grows!
      emitPatch({
        seq: 2,
        generatedAt: now + 37_000,
        removedBotIds: [],
        summary: { ...baseSnap.summary, runningWorkers: 5 },
        updatedBots: [
          makeBot({
            id: 'bot-plug',
            name: 'orca pluginer',
            state: 'running',
            runningWorkerCount: 2,
            workers: [
              // Notice worker array arrives with w-audit first and newer lastActivityAt!
              makeWorker({ id: 'w-audit', taskTitle: '唯讀盤點 Token Pulse 掛載點', state: 'working', lastActivityAt: now + 37_000 }),
              makeWorker({ id: 'w-fix', taskTitle: '修復主 Bot 新一輪啟動 Bug', state: 'working', lastActivityAt: now - 1_000 })
            ],
            lastActivityAt: now + 1_000
          }),
          makeBot({
            id: 'bot-sipx',
            name: 'sipx agent',
            state: 'running',
            runningWorkerCount: 2,
            workers: [
              makeWorker({ id: 'w-sipx', taskTitle: '/china-software-provenance-audit', state: 'working', lastActivityAt: now + 10_000 }),
              makeWorker({ id: 'w-sipx-2', taskTitle: '第二條任務拉高右欄', state: 'working', lastActivityAt: now + 20_000 })
            ],
            lastActivityAt: now + 20_000
          }),
          makeBot({
            id: 'bot-sipx-next',
            name: 'sipx-next agent',
            state: 'running',
            runningWorkerCount: 1,
            workers: [makeWorker({ id: 'w-next', taskTitle: '最新活動', state: 'working', lastActivityAt: now + 37_000 })],
            lastActivityAt: now + 37_000
          })
        ]
      })

      // 8a. In-card concurrent working tasks MUST NOT flip order
      assert.deepEqual(
        readTaskOrder('bot-plug'),
        ['w-fix', 'w-audit'],
        'Concurrent working tasks must stay pinned to first-seen order despite lastActivityAt updates'
      )

      // 8b. Top-level clusters & 2-column left/right pins MUST NOT jump or swap
      const [afterLeft, afterRight] = readColBotIds()
      assert.deepEqual(afterLeft, initLeft, 'Left column cards must stay pinned in place')
      assert.deepEqual(afterRight, initRight, 'Right column cards must stay pinned in place without swapping or crossing columns')

      // 8c. Scroll position preserved across patch
      assert.equal(root.querySelector('.bf-deck-body')!.scrollTop, 185, 'Deck scrollTop must be preserved across live patches')

      // 8d. Urgent escalation: bot-sipx-next upgrades to needs_you -> floats above normal running bot-sipx!
      emitPatch({
        seq: 3,
        generatedAt: now + 40_000,
        removedBotIds: [],
        summary: { ...baseSnap.summary, needsYouBots: 1, needsYouItems: 1, runningBots: 2 },
        updatedBots: [
          makeBot({
            id: 'bot-sipx-next',
            name: 'sipx-next agent',
            state: 'needs_you',
            needsYouCount: 1,
            needsYouItems: [{ uid: 'ny-urgent', number: 99, title: '急需拍板', question: '立即核准？', chatId: 'c-ny', chatKind: 'home', prLink: null }],
            lastActivityAt: now + 40_000
          })
        ]
      })
      const [escLeft, escRight] = readColBotIds()
      assert.deepEqual(escLeft, ['bot-plug'])
      assert.deepEqual(escRight, ['bot-sipx-next', 'bot-sipx'], 'Escalated needs_you card must bubble ahead of normal running card in its column')

      // 8e. Idle pruning & empty-column rebalance: when left-column bot-plug returns to idle,
      // it moves to Standby and the 2 remaining active bots cleanly populate both columns.
      emitPatch({
        seq: 4,
        generatedAt: now + 45_000,
        removedBotIds: [],
        summary: { ...baseSnap.summary, needsYouBots: 1, needsYouItems: 1, runningBots: 1, runningWorkers: 2 },
        updatedBots: [
          makeBot({
            id: 'bot-plug',
            name: 'orca pluginer',
            state: 'idle',
            runningWorkerCount: 0,
            workers: [],
            lastActivityAt: now + 45_000
          })
        ]
      })
      const [rebalLeft, rebalRight] = readColBotIds()
      assert.deepEqual(rebalLeft, ['bot-sipx-next'])
      assert.deepEqual(rebalRight, ['bot-sipx'])
      assert.ok(root.querySelector('.bf-standby-section')?.querySelector('[data-bot-id="bot-plug"]'))

      // 8f. Pure sticky subcard order: 2 running subcards under 1 lead never swap when lastActivityAt flips
      const stickyState = createStickyDeckLayoutState()
      const eS1 = makePairEdges({ id: 'l', name: 'Lead' }, { id: 's1', name: 'Sub 1' }, 'Task 1', 'c-s1', 'pending', now)
      const eS2 = makePairEdges({ id: 'l', name: 'Lead' }, { id: 's2', name: 'Sub 2' }, 'Task 2', 'c-s2', 'pending', now)
      const leadSub = makeBot({ id: 'l', name: 'Lead', state: 'running', peerEdges: [eS1.outEdge, eS2.outEdge], lastActivityAt: now })
      const sub1 = makeBot({ id: 's1', name: 'Sub 1', state: 'running', peerEdges: [eS1.inEdge], lastActivityAt: now - 1_000 })
      const sub2 = makeBot({ id: 's2', name: 'Sub 2', state: 'running', peerEdges: [eS2.inEdge], lastActivityAt: now - 5_000 })

      const firstSubRes = buildDeckClusters([leadSub, sub1, sub2], { selectedGroupFilter: null, statusFilter: 'all', nowMs: now, stickyState })
      assert.deepEqual(firstSubRes.clusters[0].branches.map((b) => b.peerBot.id), ['s1', 's2'])

      const sub2Newer = { ...sub2, lastActivityAt: now + 30_000 }
      const secondSubRes = buildDeckClusters([leadSub, sub1, sub2Newer], { selectedGroupFilter: null, statusFilter: 'all', nowMs: now + 30_000, stickyState })
      assert.deepEqual(
        secondSubRes.clusters[0].branches.map((b) => b.peerBot.id),
        ['s1', 's2'],
        'Concurrent running subcards under the same lead must keep sticky order despite lastActivityAt updates'
      )
    } finally {
      restore()
    }
  })
})
