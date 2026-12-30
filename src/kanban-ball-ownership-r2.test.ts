import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { describe, it } from 'node:test'
import {
  type ParsedInboxMessage,
  type WorktreePsSessionInput,
  buildSessionLookupFromWorktreePs,
  resolveCollabGraphWithMeta
} from './collab.ts'
import { buildBotKanbanColumns } from './kanban-model.ts'
import { getMessages } from './panel/i18n.ts'
import { KanbanStageController } from './panel/kanban-stage.ts'
import type {
  FleetBotNode,
  FleetKanbanBotData,
  FleetKanbanDataResponse,
  FleetKanbanItem
} from './protocol.ts'

const SRC_DIR = path.dirname(new URL(import.meta.url).pathname)
const KANBAN_STAGE_CSS_FILE = path.join(SRC_DIR, 'panel', 'kanban-stage.css')
const BASE_NOW = 1_768_400_000_000

function makeItem(
  overrides: Partial<FleetKanbanItem> & { uid: string; title: string }
): FleetKanbanItem {
  return {
    number: overrides.number ?? 101,
    status: overrides.status ?? 'in_progress',
    doneMeans: overrides.doneMeans ?? 'Verified',
    question: overrides.question ?? null,
    waitText: overrides.waitText ?? null,
    waitAt: overrides.waitAt ?? null,
    chatId: overrides.chatId ?? `chat-${overrides.uid}`,
    chatKind: overrides.chatKind ?? 'side',
    prLink: overrides.prLink ?? null,
    dispatchRefs: overrides.dispatchRefs ?? [],
    createdAt: overrides.createdAt ?? BASE_NOW - 60_000,
    updatedAt: overrides.updatedAt ?? BASE_NOW - 2_000,
    ...overrides
  }
}

function makeBot(
  overrides: Partial<FleetBotNode> & { id: string; name: string }
): FleetBotNode {
  return {
    dirName: overrides.dirName ?? overrides.id,
    agent: overrides.agent ?? 'codex',
    workspaceListId: overrides.workspaceListId ?? `folder:${overrides.id}`,
    path: overrides.path ?? `/bots/${overrides.id}`,
    avatarKey: overrides.avatarKey ?? null,
    avatarColor: overrides.avatarColor ?? '#38bdf8',
    groupId: overrides.groupId ?? 'grp-r2',
    groupLocked: overrides.groupLocked ?? false,
    state: overrides.state ?? 'running',
    unread: overrides.unread ?? false,
    needsYouCount: overrides.needsYouCount ?? 0,
    needsYouItems: overrides.needsYouItems ?? [],
    waitingCount: overrides.waitingCount ?? 0,
    plannedCount: overrides.plannedCount ?? 0,
    inProgressCount: overrides.inProgressCount ?? 1,
    waitingLabel: overrides.waitingLabel ?? null,
    peerEdges: overrides.peerEdges ?? [],
    runningWorkerCount: overrides.runningWorkerCount ?? 0,
    workers: overrides.workers ?? [],
    lastActivityAt: overrides.lastActivityAt ?? BASE_NOW - 1_000,
    justFinishedAt: overrides.justFinishedAt ?? null,
    specialty: overrides.specialty ?? 'Engineering',
    ...overrides
  }
}

function makeBotData(
  botId: string,
  overrides: Partial<FleetKanbanBotData> = {}
): FleetKanbanBotData {
  return {
    botId,
    plannedItems: overrides.plannedItems ?? [],
    inProgressItems: overrides.inProgressItems ?? [],
    waitingItems: overrides.waitingItems ?? [],
    needsYouItems: overrides.needsYouItems ?? [],
    truncatedCounts: overrides.truncatedCounts ?? {
      planned: 0,
      inProgress: 0,
      waiting: 0,
      needsYou: 0
    }
  }
}

class SimpleClassList {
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

class SimpleElement {
  readonly tagName: string
  type = ''
  value = ''
  title = ''
  placeholder = ''
  disabled = false
  hidden = false
  tabIndex = 0
  scrollTop = 0
  private _text = ''
  readonly classList = new SimpleClassList()
  readonly attrs = new Map<string, string>()
  readonly dataset: Record<string, string>
  children: SimpleElement[] = []
  parentElement: SimpleElement | null = null
  listeners = new Map<string, Array<(ev: unknown) => void>>()

  constructor(tag: string) {
    this.tagName = tag.toUpperCase()
    const attrs = this.attrs
    this.dataset = new Proxy<Record<string, string>>(
      {},
      {
        get(_t, prop) {
          if (typeof prop !== 'string') return undefined
          return attrs.get(`data-${prop.replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`)}`)
        },
        set(_t, prop, val) {
          if (typeof prop === 'string') {
            attrs.set(`data-${prop.replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`)}`, String(val))
          }
          return true
        }
      }
    )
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
  setAttribute(k: string, v: string): void {
    this.attrs.set(k, String(v))
    if (k === 'class') this.className = String(v)
    if (k === 'hidden') this.hidden = true
  }
  getAttribute(k: string): string | null {
    return this.attrs.get(k) ?? null
  }
  appendChild<T extends SimpleElement>(child: T): T {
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
  append(...nodes: Array<SimpleElement | string>): void {
    for (const node of nodes) {
      if (typeof node === 'string') {
        const t = new SimpleElement('#TEXT')
        t.textContent = node
        this.appendChild(t)
      } else {
        this.appendChild(node)
      }
    }
  }
  replaceChildren(...nodes: SimpleElement[]): void {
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
  dispatchClick(): void {
    let stopped = false
    const ev = {
      type: 'click',
      target: this,
      stopPropagation() {
        stopped = true
      },
      preventDefault() {}
    }
    let cur: SimpleElement | null = this
    while (cur && !stopped) {
      for (const fn of [...(cur.listeners.get('click') ?? [])]) fn(ev)
      cur = cur.parentElement
    }
  }
  matches(selector: string): boolean {
    let rest = selector.trim()
    const tagMatch = rest.match(/^[a-zA-Z][a-zA-Z0-9-]*/)
    if (tagMatch) {
      if (this.tagName !== tagMatch[0].toUpperCase()) return false
      rest = rest.slice(tagMatch[0].length)
    }
    const re = /\.([a-zA-Z0-9_-]+)|\[([a-zA-Z0-9_-]+)(?:="([^"]*)")?\]/g
    let consumed = ''
    let m: RegExpExecArray | null
    while ((m = re.exec(rest)) !== null) {
      consumed += m[0]
      if (m[1] !== undefined && !this.classList.contains(m[1])) return false
      if (m[2] !== undefined) {
        const v = this.getAttribute(m[2])
        if (m[3] === undefined ? v === null : v !== m[3]) return false
      }
    }
    return consumed.length === rest.length
  }
  querySelectorAll(selector: string): SimpleElement[] {
    const out: SimpleElement[] = []
    const walk = (n: SimpleElement) => {
      for (const ch of n.children) {
        if (ch.matches(selector)) out.push(ch)
        walk(ch)
      }
    }
    walk(this)
    return out
  }
  querySelector(selector: string): SimpleElement | null {
    return this.querySelectorAll(selector)[0] ?? null
  }
}

describe('PR Reviewer R2 Regression Guards (Kanban v2)', () => {
  it('R2.1 preserves both outbound pending edges when two distinct Side Chats of the same Bot concurrently ask the same Peer Home Chat', () => {
    const botIdByPath = new Map([
      ['/bots/alpha', 'bot-alpha'],
      ['/bots/peer', 'bot-peer']
    ])
    const botIdByNameLower = new Map([
      ['alpha lead', 'bot-alpha'],
      ['peer reviewer', 'bot-peer']
    ])
    const botNameById = new Map([
      ['bot-alpha', 'Alpha Lead'],
      ['bot-peer', 'Peer Reviewer']
    ])

    const worktrees: WorktreePsSessionInput[] = [
      {
        path: '/bots/alpha',
        botName: 'Alpha Lead',
        botHome: true,
        lastActivityAt: BASE_NOW - 1_000,
        agents: [
          { orcaSessionId: 'chat-side-a1', state: 'working', updatedAt: BASE_NOW - 1_000 },
          { orcaSessionId: 'chat-side-a2', state: 'working', updatedAt: BASE_NOW - 900 }
        ]
      },
      {
        path: '/bots/peer',
        botName: 'Peer Reviewer',
        botHome: true,
        lastActivityAt: BASE_NOW - 800,
        agents: [
          { orcaSessionId: 'chat-peer-home', state: 'working', updatedAt: BASE_NOW - 800 }
        ]
      }
    ]

    const sessionLookup = buildSessionLookupFromWorktreePs(
      worktrees,
      botIdByPath,
      botIdByNameLower,
      botNameById
    )

    const messages: ParsedInboxMessage[] = [
      {
        id: 'msg-side-a2',
        type: 'question',
        from: 'orca_session_id:chat-side-a2',
        to: 'orca_session_id:chat-peer-home',
        subject: 'Review task A2 schema',
        handled: false,
        requestId: null,
        createdAt: BASE_NOW - 2_000
      },
      {
        id: 'msg-side-a1',
        type: 'question',
        from: 'orca_session_id:chat-side-a1',
        to: 'orca_session_id:chat-peer-home',
        subject: 'Review task A1 migration',
        handled: false,
        requestId: null,
        createdAt: BASE_NOW - 3_000
      }
    ]

    const resolved = resolveCollabGraphWithMeta({
      messages,
      sessionLookup,
      nowMs: BASE_NOW
    })

    const alphaEdges =
      resolved.summaries
        .get('bot-alpha')
        ?.peerEdges.filter((e) => e.direction === 'outbound' && e.kind === 'pending') ?? []

    assert.equal(
      alphaEdges.length,
      2,
      'Two distinct non-Home sourceChatIds asking the same targetChatId must both survive outbound dedup'
    )
    assert.deepEqual(
      alphaEdges.map((e) => e.sourceChatId).sort(),
      ['chat-side-a1', 'chat-side-a2']
    )

    const botAlpha = makeBot({
      id: 'bot-alpha',
      name: 'Alpha Lead',
      peerEdges: alphaEdges
    })

    const cols = buildBotKanbanColumns({
      bot: botAlpha,
      botData: makeBotData('bot-alpha', {
        inProgressItems: [
          makeItem({ uid: 'task-a1', title: 'Task A1', chatId: 'chat-side-a1', chatKind: 'side' }),
          makeItem({ uid: 'task-a2', title: 'Task A2', chatId: 'chat-side-a2', chatKind: 'side' })
        ]
      })
    })

    const byUid = new Map(cols.active.filter((c) => c.item).map((c) => [c.item!.uid, c]))
    assert.deepEqual(
      byUid.get('task-a1')?.attachedPeerEdges.map((e) => e.peerBotId),
      ['bot-peer']
    )
    assert.deepEqual(
      byUid.get('task-a2')?.attachedPeerEdges.map((e) => e.peerBotId),
      ['bot-peer']
    )
  })

  it('R2.2 gives distinct peer_wait IDs to concurrent unattributed workers targeting the same Peer chat and renders both in UI drawer (overview & Peer Q2=A scope)', async () => {
    const botOrigin = makeBot({
      id: 'bot-r2-origin',
      name: 'Origin Bot',
      peerEdges: [
        {
          peerBotId: 'bot-r2-peer',
          peerBotName: 'PR Reviewer',
          direction: 'outbound',
          kind: 'pending',
          targetChatId: 'chat-peer-home',
          topicShort: 'Worker D1 audit',
          sourceDispatchId: 'ctx_unattr_d1',
          sourceChatId: 'chat-home-origin'
        },
        {
          peerBotId: 'bot-r2-peer',
          peerBotName: 'PR Reviewer',
          direction: 'outbound',
          kind: 'pending',
          targetChatId: 'chat-peer-home',
          topicShort: 'Worker D2 audit',
          sourceDispatchId: 'ctx_unattr_d2',
          sourceChatId: 'chat-home-origin'
        }
      ]
    })
    const botPeer = makeBot({
      id: 'bot-r2-peer',
      name: 'PR Reviewer',
      state: 'idle',
      inProgressCount: 0
    })

    const cols = buildBotKanbanColumns({
      bot: botOrigin,
      botData: makeBotData('bot-r2-origin')
    })

    const peerWaits = cols.unattributed.filter((c) => c.origin === 'synthetic_peer_wait')
    assert.equal(peerWaits.length, 2)
    assert.notEqual(
      peerWaits[0].id,
      peerWaits[1].id,
      'Unattributed synthetic_peer_wait cards from distinct sourceDispatchIds must have distinct IDs'
    )

    // Verify UI drawer renders BOTH rows in 'all' overview AND when selecting Peer Bot (Q2=A)
    const g = globalThis as Record<string, unknown>
    const prevDoc = g.document
    const prevWin = g.window
    const host = new SimpleElement('div')
    g.window = { innerWidth: 920 }
    g.document = {
      createElement: (tag: string) => new SimpleElement(tag),
      createElementNS: (_ns: string, tag: string) => new SimpleElement(tag),
      createDocumentFragment: () => new SimpleElement('#FRAGMENT'),
      addEventListener() {},
      removeEventListener() {}
    }

    const kanbanData: FleetKanbanDataResponse = {
      generatedAt: BASE_NOW,
      seq: 1,
      bots: {
        'bot-r2-origin': makeBotData('bot-r2-origin'),
        'bot-r2-peer': makeBotData('bot-r2-peer')
      },
      automations: [],
      automationsStatus: 'empty'
    }

    const ctrl = new KanbanStageController(host as unknown as HTMLElement, {
      populateAvatarSlot: () => {},
      getOpenChatsCount: () => 1,
      fetchKanbanData: async () => kanbanData,
      fetchBotDoneHistory: async () => ({ ok: true, botId: 'bot-r2-origin', items: [], nextCursor: null }),
      onFocusBot: () => {},
      onOpenBotDetail: () => {},
      onFocusPeerCollab: () => {},
      prefersReducedMotion: () => true
    })

    try {
      ctrl.update({
        groups: [{ id: 'grp-r2', name: 'Core', order: 1, isCustom: true }],
        bots: [botOrigin, botPeer],
        seq: 1,
        width: 920,
        locale: 'en',
        msg: getMessages('en')
      })

      const toggleBtn = host.querySelector('button[data-kanban-unattributed-toggle="1"]')
      assert.ok(toggleBtn, 'Expected unattributed toggle')
      toggleBtn.dispatchClick()

      const rowsAll = host.querySelectorAll('[data-kanban-unattributed-row]')
      assert.equal(rowsAll.length, 2, 'Overview unattributed drawer must show both concurrent peer waits')

      // Select Peer Bot (Q2=A) -> must still show both unattributed peer waits without dedup loss
      const peerNav = host.querySelector('button[data-kanban-bot-nav="bot-r2-peer"]')
      assert.ok(peerNav, 'Expected Peer Bot in active radar via held unattributed waits')
      peerNav.dispatchClick()
      const rowsPeer = host.querySelectorAll('[data-kanban-unattributed-row]')
      assert.equal(rowsPeer.length, 2, 'Peer Bot single-bot scope must show both concurrent unattributed waits')
    } finally {
      ctrl.dispose()
      g.document = prevDoc
      g.window = prevWin
    }
  })

  it('R2.3 left-anchors +N overflow popover inside .bf-kanban-holder-cell on medium/narrow (<740px / <520px) viewports to prevent left clipping', () => {
    const css = fs.readFileSync(KANBAN_STAGE_CSS_FILE, 'utf8').replace(/\/\*[\s\S]*?\*\//g, '')
    assert.match(
      css,
      /\.bf-kanban-holder-overflow-wrap\s*\{[^}]*position\s*:\s*static/,
      'Medium/narrow layout must set .bf-kanban-holder-overflow-wrap { position: static } so popover anchors to .bf-kanban-holder-cell'
    )
    assert.match(
      css,
      /\.bf-kanban-holder-popover\s*\{[^}]*left\s*:\s*0\s*;[^}]*right\s*:\s*auto/,
      'Medium/narrow layout must left-anchor .bf-kanban-holder-popover (left: 0; right: auto)'
    )
    assert.match(
      css,
      /\.bf-kanban-holder-cell\.has-multi\s+\.bf-kanban-holder-popover\s*\{[^}]*left\s*:\s*20px\s*;[^}]*right\s*:\s*auto\s*;[^}]*max-width\s*:\s*calc\(\s*100%\s*-\s*20px\s*\)/,
      'Narrow .has-multi layout must anchor popover at left: 20px with max-width: calc(100% - 20px)'
    )
  })
})
