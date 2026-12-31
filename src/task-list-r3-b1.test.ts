import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { describe, it } from 'node:test'
import { MESSAGES, SUPPORTED_LOCALES, type LocaleCode } from './panel/i18n.ts'
import { UnifiedFlowStageController } from './panel/unified-flow-stage.ts'
import type {
  FleetAutomationItem,
  FleetBotNode,
  FleetKanbanBotData,
  FleetKanbanDataResponse,
  FleetKanbanItem,
  FleetNeedsYouItem,
  FleetPeerEdge,
  FleetRecentCompletion,
  FleetStateHistoryResponse,
  FleetWorkerNode
} from './protocol.ts'

// ============================================================================
// B1 Locked Red-Phase Acceptance Tests — Task List R3 Essential Minimalism
// Blocks:
//   A. Pure single-layer 5-entity badges (.bf-entity-badge), 6 entity branches,
//      all 9 visual states, single-layer 1 <svg> / 0 .bf-entity-micro on
//      active/waiting/error/needs_you/planned/automation rows, 0 .bf-t-glyph,
//      Done outcome='failed' anti-masquerading (done_failed + CSS error styling)
//   B. Sticky group headers (.bf-list-group-hd), strict order
//      error -> running -> waiting -> planned_item -> automation,
//      4-case show/hide anti-error matrix, single heartbeat in running header,
//      sticky opaque CSS
//   C. Top CNC station geometric isomorphism (running/waiting/error/needs_you/done
//      inline <svg>, 0 bare Unicode, consistent with bottom group headers)
//   D. Humanized subtitles (worker branch refs/heads/ strip + repo fallback,
//      webhook:call localized + raw title preserved, cron 15 * * * * /
//      25 9,13,17,21 * * * / Once 2026-12-31 18:00Z localized, tabular-nums CSS)
//   E. R3 negative red lines (0 legend bar / 0 [i] quick-ref / 0 150ms hover
//      popover), project static hygiene red lines, 3 light-theme selectors
//      luminance >= 0.55 incl. .bf-list-group-hd, reduced-motion / .fleet-paused /
//      CVD animation disable, 11-locale 100% key parity & live i18n switching
// ============================================================================

const SRC_DIR = path.dirname(new URL(import.meta.url).pathname)
const PANEL_DIR = path.join(SRC_DIR, 'panel')
const LOCALES_DIR = path.join(PANEL_DIR, 'locales')
const UNIFIED_STAGE_FILE = path.join(PANEL_DIR, 'unified-flow-stage.ts')
const UNIFIED_STAGE_CSS_FILE = path.join(PANEL_DIR, 'unified-flow-stage.css')
const STYLES_CSS_FILE = path.join(PANEL_DIR, 'styles.css')
const BASE_NOW = 1_798_700_000_000

const BASELINE_REDUCED_MOTION_SELECTORS = new Set([
  '.cnc-packet-tail',
  '.cnc-packet-head',
  '.bf-jf-prog',
  '.bf-station.is-echo'
])

// ============================================================================
// Pure CSS & Source Parsing Helpers (aligned with unified-flow-ui-b1.test.ts)
// ============================================================================

function stripJsComments(src: string): string {
  return src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:\\])\/\/.*$/gm, '$1')
}

function stripCssComments(src: string): string {
  return src.replace(/\/\*[\s\S]*?\*\//g, '')
}

function normSel(sel: string): string {
  return sel.replace(/'/g, '"').replace(/\s+/g, ' ').trim()
}

interface CssRuleBlock {
  header: string
  body: string
  parentMedia: string | null
}

function parseCssBlocks(css: string): CssRuleBlock[] {
  const results: CssRuleBlock[] = []
  const scan = (chunk: string, parentMedia: string | null) => {
    let i = 0
    while (i < chunk.length) {
      const open = chunk.indexOf('{', i)
      if (open < 0) break
      const header = chunk.slice(i, open).trim()
      let depth = 1
      let j = open + 1
      while (j < chunk.length && depth > 0) {
        if (chunk[j] === '{') depth += 1
        else if (chunk[j] === '}') depth -= 1
        j += 1
      }
      const body = chunk.slice(open + 1, j - 1)
      if (header) {
        results.push({ header, body, parentMedia })
        if (header.startsWith('@')) scan(body, header)
      }
      i = j
    }
  }
  scan(css, null)
  return results
}

function findNonEmptyBlocksForSelector(css: string, selectorSub: string): CssRuleBlock[] {
  const target = normSel(selectorSub)
  return parseCssBlocks(css).filter((b) => {
    if (b.header.startsWith('@') || !b.body.replace(/\s+/g, '')) return false
    return b.header.split(',').some((s) => normSel(s).includes(target))
  })
}

function parseCssDeclarations(body: string): Array<{ prop: string; value: string }> {
  const out: Array<{ prop: string; value: string }> = []
  let depth = 0
  let cur = ''
  const flush = () => {
    const colon = cur.indexOf(':')
    if (colon > 0) {
      const prop = cur.slice(0, colon).trim().toLowerCase()
      const value = cur.slice(colon + 1).trim()
      if (prop && value) out.push({ prop, value })
    }
    cur = ''
  }
  for (const ch of body) {
    if (ch === '{') { depth += 1; continue }
    if (ch === '}') { depth = Math.max(0, depth - 1); continue }
    if (depth > 0) continue
    if (ch === ';') flush()
    else cur += ch
  }
  if (depth === 0) flush()
  return out
}

function extractCssCustomProperties(blocks: readonly CssRuleBlock[]): Map<string, string> {
  const map = new Map<string, string>()
  for (const b of blocks) {
    for (const d of parseCssDeclarations(b.body)) {
      if (d.prop.startsWith('--')) map.set(d.prop, d.value)
    }
  }
  return map
}

function resolveCssVars(raw: string, tokenMap: ReadonlyMap<string, string>, depth = 0): string {
  if (depth > 8) return raw
  return raw.replace(/var\(\s*(--[a-z0-9_-]+)\s*(?:,\s*([^)]+))?\)/gi, (m, name: string, fb?: string) => {
    const val = tokenMap.get(name.toLowerCase())
    if (val !== undefined) return resolveCssVars(val, tokenMap, depth + 1)
    return fb !== undefined ? resolveCssVars(fb.trim(), tokenMap, depth + 1) : m
  })
}

function parseHexRgb(hex: string): [number, number, number] | null {
  const c = hex.replace(/^#/, '')
  const parts =
    c.length === 3
      ? [c[0] + c[0], c[1] + c[1], c[2] + c[2]]
      : c.length === 6
        ? [c.slice(0, 2), c.slice(2, 4), c.slice(4, 6)]
        : null
  if (!parts) return null
  const rgb = parts.map((p) => Number.parseInt(p, 16)) as [number, number, number]
  return rgb.some((v) => Number.isNaN(v)) ? null : rgb
}

function rgbLuminance(r: number, g: number, b: number): number {
  return (0.2126 * r + 0.7152 * g + 0.0722 * b) / 255
}

function hexRelativeLuminance(hex: string): number | null {
  const rgb = parseHexRgb(hex)
  return rgb ? rgbLuminance(rgb[0], rgb[1], rgb[2]) : null
}

function extractColorLuminances(resolvedValue: string): {
  luminances: number[]
  hasLowAlpha: boolean
  isTransparentKeyword: boolean
} {
  const isTransparentKeyword = /\b(?:transparent|none)\b/i.test(resolvedValue)
  const luminances: number[] = []
  let hasLowAlpha = false

  // Support color-mix(in srgb, <color1> <pct>%, <color2>) weighted blend
  const mixRe = /color-mix\(\s*in\s+[a-z0-9-]+\s*,\s*([^,]+?)\s+(\d+(?:\.\d+)?)%\s*,\s*([^)]+)\)/gi
  let cleaned = resolvedValue
  let mm: RegExpExecArray | null
  while ((mm = mixRe.exec(resolvedValue)) !== null) {
    const c1 = extractColorLuminances(mm[1]).luminances[0]
    const p1 = Math.max(0, Math.min(100, Number(mm[2]))) / 100
    const c2 = extractColorLuminances(mm[3]).luminances[0]
    if (c1 !== undefined && c2 !== undefined) {
      luminances.push(c1 * p1 + c2 * (1 - p1))
      cleaned = cleaned.replace(mm[0], '')
    }
  }

  for (const hex of cleaned.match(/#[0-9a-f]{3,6}\b/gi) ?? []) {
    const lum = hexRelativeLuminance(hex)
    if (lum !== null) luminances.push(lum)
  }

  const rgbRe = /rgba?\(\s*(\d+(?:\.\d+)?)\s*[,\s]\s*(\d+(?:\.\d+)?)\s*[,\s]\s*(\d+(?:\.\d+)?)(?:\s*[,/]\s*(\d*(?:\.\d+)?))?\s*\)/gi
  let m: RegExpExecArray | null
  while ((m = rgbRe.exec(cleaned)) !== null) {
    const [r, g, b] = [Number(m[1]), Number(m[2]), Number(m[3])]
    const a = m[4] !== undefined ? Number(m[4]) : 1
    if (Number.isFinite(a) && a < 0.9) hasLowAlpha = true
    if ([r, g, b].every(Number.isFinite)) luminances.push(rgbLuminance(r, g, b))
  }

  return { luminances, hasLowAlpha, isTransparentKeyword }
}

function hasRedDominantColor(cssBody: string): boolean {
  for (const hex of cssBody.match(/#[0-9a-f]{3,6}\b/gi) ?? []) {
    const rgb = parseHexRgb(hex)
    if (rgb && rgb[0] >= 140 && rgb[0] > rgb[1] * 1.35 && rgb[0] > rgb[2] * 1.1) return true
  }
  const rgbRe = /rgba?\(\s*(\d+(?:\.\d+)?)\s*[,\s]\s*(\d+(?:\.\d+)?)\s*[,\s]\s*(\d+(?:\.\d+)?)/gi
  let m: RegExpExecArray | null
  while ((m = rgbRe.exec(cssBody)) !== null) {
    const [r, g, b] = [Number(m[1]), Number(m[2]), Number(m[3])]
    if (r >= 140 && r > g * 1.35 && r > b * 1.1) return true
  }
  return /\b(?:red|crimson|firebrick|indianred|rose)\b/i.test(cssBody)
}

function kebabFromCamel(prop: string): string {
  return `data-${prop.replace(/[A-Z]/g, (ch) => `-${ch.toLowerCase()}`)}`
}

function camelFromDataAttr(attr: string): string {
  return attr.slice(5).replace(/-([a-z])/g, (_, ch: string) => ch.toUpperCase())
}

const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms))

async function waitForCondition(predicate: () => boolean, timeoutMs = 500): Promise<boolean> {
  const deadline = Date.now() + timeoutMs
  while (Date.now() <= deadline) {
    if (predicate()) return true
    await sleep(10)
  }
  return predicate()
}

// ============================================================================
// Deterministic FakeDOM Harness (with Runtime XSS Traps & Full SVG/Attr Sync)
// ============================================================================

class FakeClassList {
  private set = new Set<string>()
  constructor(private readonly onChange: () => void) {}
  add(...tokens: string[]): void { for (const t of tokens) if (t) this.set.add(t); this.onChange() }
  remove(...tokens: string[]): void { for (const t of tokens) this.set.delete(t); this.onChange() }
  toggle(token: string, force?: boolean): boolean {
    const next = force ?? !this.set.has(token)
    if (next) this.set.add(token)
    else this.set.delete(token)
    this.onChange()
    return next
  }
  contains(token: string): boolean { return this.set.has(token) }
  toArray(): string[] { return [...this.set] }
  setFromString(raw: string): void { this.set = new Set(raw.split(/\s+/).filter(Boolean)) }
}

class FakeElement {
  readonly tagName: string
  readonly namespaceURI: string
  id = ''
  type = ''
  value = ''
  disabled = false
  hidden = false
  tabIndex = 0
  clientWidth = 960
  clientHeight = 680
  private _text = ''
  readonly classList: FakeClassList
  readonly styleProps = new Map<string, string>()
  readonly style: Record<string, unknown>
  readonly attrs = new Map<string, string>()
  readonly dataset: Record<string, string>
  children: FakeElement[] = []
  parentElement: FakeElement | null = null
  listeners = new Map<string, Array<(ev: unknown) => void>>()
  rect = { left: 0, top: 0, width: 960, height: 240, right: 960, bottom: 240, x: 0, y: 0 }

  constructor(tag: string, namespaceURI = 'http://www.w3.org/1999/xhtml') {
    this.tagName = tag.toUpperCase()
    this.namespaceURI = namespaceURI
    this.classList = new FakeClassList(() => {
      const joined = this.classList.toArray().join(' ')
      if (joined) this.attrs.set('class', joined)
      else this.attrs.delete('class')
    })
    this.style = new Proxy(
      {
        setProperty: (k: string, v: string) => { this.styleProps.set(k, v) },
        getPropertyValue: (k: string) => this.styleProps.get(k) ?? ''
      },
      {
        get: (t, p) => (typeof p === 'string' && p in t ? (t as Record<string, unknown>)[p] : typeof p === 'string' ? this.styleProps.get(p) ?? '' : ''),
        set: (_t, p, v) => { if (typeof p === 'string') this.styleProps.set(p, String(v)); return true }
      }
    )
    const attrs = this.attrs
    this.dataset = new Proxy<Record<string, string>>({}, {
      get: (_t, p) => (typeof p === 'string' ? attrs.get(kebabFromCamel(p)) : undefined),
      set: (_t, p, v) => { if (typeof p === 'string') attrs.set(kebabFromCamel(p), String(v)); return true },
      deleteProperty: (_t, p) => { if (typeof p === 'string') attrs.delete(kebabFromCamel(p)); return true },
      has: (_t, p) => typeof p === 'string' && attrs.has(kebabFromCamel(p)),
      ownKeys: () => [...attrs.keys()].filter((k) => k.startsWith('data-')).map(camelFromDataAttr),
      getOwnPropertyDescriptor: (_t, p) =>
        typeof p === 'string' && attrs.has(kebabFromCamel(p))
          ? { enumerable: true, configurable: true, value: attrs.get(kebabFromCamel(p)) }
          : undefined
    })
  }

  get isConnected(): boolean { return true }
  get parentNode(): FakeElement | null { return this.parentElement }
  get title(): string { return this.attrs.get('title') ?? '' }
  set title(val: string) { if (val) this.attrs.set('title', String(val)); else this.attrs.delete('title') }
  get role(): string { return this.attrs.get('role') ?? '' }
  set role(val: string) { if (val) this.attrs.set('role', String(val)); else this.attrs.delete('role') }
  get className(): string { return this.classList.toArray().join(' ') }
  set className(val: string) {
    this.classList.setFromString(val)
    if (val) this.attrs.set('class', this.classList.toArray().join(' '))
    else this.attrs.delete('class')
  }
  get textContent(): string {
    return this.children.length === 0 ? this._text : this._text + this.children.map((c) => c.textContent).join('')
  }
  set textContent(val: string) { this._text = String(val ?? ''); this.children = [] }

  // Runtime XSS red-line traps
  get innerHTML(): string { return '' }
  set innerHTML(_v: string) { throw new Error('Security Red Line: innerHTML assignment is forbidden') }
  get outerHTML(): string { return '' }
  set outerHTML(_v: string) { throw new Error('Security Red Line: outerHTML assignment is forbidden') }
  insertAdjacentHTML(): never { throw new Error('Security Red Line: insertAdjacentHTML is forbidden') }

  setPointerCapture(): void {}
  releasePointerCapture(): void {}
  focus(): void {}

  setAttribute(k: string, v: string): void {
    const str = String(v)
    this.attrs.set(k, str)
    if (k === 'id') this.id = str
    if (k === 'class') this.classList.setFromString(str)
    if (k === 'type') this.type = str
    if (k === 'value') this.value = str
    if (k === 'hidden') this.hidden = true
    if (k === 'disabled') this.disabled = true
    if (k === 'tabindex') this.tabIndex = Number.parseInt(str, 10) || 0
  }
  getAttribute(k: string): string | null { return k === 'id' && this.id ? this.id : (this.attrs.get(k) ?? null) }
  hasAttribute(k: string): boolean { return this.attrs.has(k) }
  removeAttribute(k: string): void {
    this.attrs.delete(k)
    if (k === 'class') this.classList.setFromString('')
    if (k === 'hidden') this.hidden = false
    if (k === 'disabled') this.disabled = false
  }
  appendChild<T extends FakeElement>(child: T): T {
    if (child.tagName === '#FRAGMENT') {
      for (const g of [...child.children]) this.appendChild(g)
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
  insertBefore<T extends FakeElement>(child: T, ref: FakeElement | null): T {
    if (!ref) return this.appendChild(child)
    if (child.parentElement && child.parentElement !== this) {
      child.parentElement.children = child.parentElement.children.filter((c) => c !== child)
    }
    const idx = this.children.indexOf(ref)
    child.parentElement = this
    if (idx < 0) this.children.push(child)
    else this.children.splice(idx, 0, child)
    return child
  }
  append(...nodes: Array<FakeElement | string>): void {
    for (const node of nodes) {
      if (typeof node === 'string') {
        const t = new FakeElement('#TEXT')
        t.textContent = node
        this.appendChild(t)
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
    if (arr) this.listeners.set(type, arr.filter((f) => f !== fn))
  }
  dispatchClick(docListeners?: Map<string, Array<(ev: unknown) => void>>): void {
    let stopped = false
    const ev = {
      type: 'click',
      target: this as FakeElement,
      currentTarget: this as FakeElement,
      preventDefault() {},
      stopPropagation() { stopped = true }
    }
    let cur: FakeElement | null = this
    while (cur && !stopped) {
      ev.currentTarget = cur
      for (const fn of [...(cur.listeners.get('click') ?? [])]) fn(ev)
      cur = cur.parentElement
    }
    if (!stopped && docListeners) {
      for (const fn of [...(docListeners.get('click') ?? [])]) fn(ev)
    }
  }
  contains(node: unknown): boolean { return node === this || this.children.some((c) => c.contains(node)) }
  getBoundingClientRect(): DOMRect { return { ...this.rect, toJSON: () => ({}) } as DOMRect }
  closest(selector: string): FakeElement | null {
    let cur: FakeElement | null = this
    while (cur) {
      if (cur.matches(selector)) return cur
      cur = cur.parentElement
    }
    return null
  }
  private matchesSimple(raw: string): boolean {
    let sel = raw.trim()
    if (!sel) return false
    if (sel === '*') return !this.tagName.startsWith('#')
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
        const attrVal = this.getAttribute(m[3])
        if (m[4] === undefined ? attrVal === null : attrVal !== m[4]) return false
      }
    }
    return consumed.length === sel.length
  }
  matches(selector: string): boolean {
    return selector.split(',').map((s) => s.trim()).filter(Boolean).some((group) => {
      const tokens = group.replace(/\s*>\s*/g, ' > ').split(/\s+/).filter(Boolean)
      if (!this.matchesSimple(tokens[tokens.length - 1])) return false
      let cur: FakeElement | null = this
      let idx = tokens.length - 2
      while (idx >= 0) {
        if (tokens[idx] === '>') {
          cur = cur?.parentElement ?? null
          if (!cur || !cur.matchesSimple(tokens[idx - 1])) return false
          idx -= 2
        } else {
          let anc: FakeElement | null = cur?.parentElement ?? null
          while (anc && !anc.matchesSimple(tokens[idx])) anc = anc.parentElement
          if (!anc) return false
          cur = anc
          idx -= 1
        }
      }
      return true
    })
  }
  querySelector(selector: string): FakeElement | null { return this.querySelectorAll(selector)[0] ?? null }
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

// ============================================================================
// Data Factories (non-default, distinct IDs / titles / repos)
// ============================================================================

function makeWorker(overrides: Partial<FleetWorkerNode> & { id: string; name: string }): FleetWorkerNode {
  return {
    workspaceListId: `ws-${overrides.id}`,
    worktreeId: `wt-${overrides.id}`,
    path: `/work/${overrides.id}`,
    repo: 'helix/core-runtime',
    branch: 'refs/heads/feat/default-branch',
    agent: 'codex',
    state: 'working',
    taskTitle: `Task for ${overrides.name}`,
    terminalId: null,
    dispatchId: null,
    taskId: `task_${overrides.id}`,
    originChatId: null,
    prLink: null,
    lastActivityAt: BASE_NOW - 12_000,
    ...overrides
  }
}

function makeKanbanItem(
  overrides: Partial<FleetKanbanItem> & { uid: string; status: FleetKanbanItem['status']; title: string }
): FleetKanbanItem {
  return {
    number: null,
    doneMeans: null,
    question: null,
    waitText: null,
    waitAt: null,
    chatId: `chat-${overrides.uid}`,
    chatKind: 'side',
    prLink: null,
    dispatchRefs: [],
    createdAt: BASE_NOW - 120_000,
    updatedAt: BASE_NOW - 15_000,
    ...overrides
  }
}

function makeBotData(botId: string, partial: Partial<Omit<FleetKanbanBotData, 'botId'>> = {}): FleetKanbanBotData {
  return {
    botId,
    plannedItems: [],
    inProgressItems: [],
    waitingItems: [],
    needsYouItems: [],
    truncatedCounts: { planned: 0, inProgress: 0, waiting: 0, needsYou: 0 },
    ...partial
  }
}

function makeKanbanData(
  bots: Record<string, FleetKanbanBotData> = {},
  automations: FleetAutomationItem[] = []
): FleetKanbanDataResponse {
  return {
    generatedAt: BASE_NOW,
    seq: 1,
    bots,
    automations,
    automationsStatus: automations.length > 0 ? 'ok' : 'empty'
  }
}

function makeNeedsYouItem(
  overrides: Partial<FleetNeedsYouItem> & { uid: string; number: number; title: string }
): FleetNeedsYouItem {
  return {
    question: `Confirm decision for ${overrides.title}?`,
    chatId: `chat-${overrides.uid}`,
    chatKind: 'side',
    prLink: null,
    ...overrides
  }
}

function makeBot(
  overrides: Partial<FleetBotNode> & { id: string; name: string; state: FleetBotNode['state'] }
): FleetBotNode {
  const needsYouItems = overrides.needsYouItems ?? []
  const isNy = overrides.state === 'needs_you' || overrides.state === 'running_needs_you'
  return {
    dirName: overrides.id,
    agent: 'codex',
    workspaceListId: `folder:${overrides.id}`,
    path: `/bots/${overrides.id}`,
    avatarKey: null,
    avatarColor: '#0284c7',
    groupId: 'grp-r3',
    groupLocked: false,
    unread: false,
    needsYouCount: isNy ? Math.max(1, needsYouItems.length) : 0,
    needsYouItems,
    waitingCount: overrides.state === 'waiting' ? 1 : 0,
    plannedCount: overrides.state === 'planned' ? 1 : 0,
    inProgressCount: overrides.state === 'running' || overrides.state === 'running_needs_you' ? 1 : 0,
    waitingLabel: null,
    peerEdges: [],
    runningWorkerCount: 0,
    workers: [],
    lastActivityAt: BASE_NOW - 10_000,
    justFinishedAt: null,
    specialty: 'Systems Engineering',
    ...overrides
  }
}

function makeCompletion(
  overrides: Partial<FleetRecentCompletion> & { id: string; botId: string; botName: string; summary: string }
): FleetRecentCompletion {
  return {
    groupId: 'grp-r3',
    completedAt: BASE_NOW - 9_000,
    chatId: `chat-${overrides.id}`,
    prLink: null,
    branch: 'main',
    outcome: 'success',
    origin: 'bot_home',
    readAt: null,
    ...overrides
  }
}

function makeAutomation(
  overrides: Partial<FleetAutomationItem> & {
    id: string
    botId: string
    name: string
    kind: FleetAutomationItem['kind']
    scheduleLabel: string
  }
): FleetAutomationItem {
  return { nextRunAt: null, ...overrides }
}

// ============================================================================
// Mounted UnifiedFlowStageController Harness
// ============================================================================

interface MountedStageHarness {
  host: FakeElement
  docListeners: Map<string, Array<(ev: unknown) => void>>
  clickStation: (stationKey: string) => void
  cleanup: () => void
}

async function mountUnifiedFlowStage(options: {
  bots: readonly FleetBotNode[]
  recentCompletions?: readonly FleetRecentCompletion[]
  kanbanData?: FleetKanbanDataResponse
  stateHistory?: FleetStateHistoryResponse
  locale?: LocaleCode
  width?: number
  height?: number
}): Promise<MountedStageHarness> {
  const g = globalThis as Record<string, unknown>
  const prev = { doc: g.document, win: g.window, el: g.HTMLElement, ro: g.ResizeObserver }
  const width = options.width ?? 960
  const height = options.height ?? 680
  const locale: LocaleCode = options.locale ?? 'en'
  let kanbanFetched = false

  const docListeners = new Map<string, Array<(ev: unknown) => void>>()
  const host = new FakeElement('div')
  host.clientWidth = width
  host.clientHeight = height
  host.rect = { left: 0, top: 0, width, height, right: width, bottom: height, x: 0, y: 0 }

  g.HTMLElement = FakeElement
  g.ResizeObserver = class { observe(): void {} disconnect(): void {} }
  g.window = { innerWidth: width, innerHeight: height, devicePixelRatio: 1 }
  g.document = {
    createElement: (tag: string) => new FakeElement(tag),
    createElementNS: (ns: string, tag: string) => new FakeElement(tag, ns),
    createDocumentFragment: () => new FakeElement('#FRAGMENT'),
    createTextNode: (t: string) => { const n = new FakeElement('#TEXT'); n.textContent = t; return n },
    addEventListener(type: string, fn: (ev: unknown) => void) {
      const arr = docListeners.get(type) ?? []
      arr.push(fn)
      docListeners.set(type, arr)
    },
    removeEventListener(type: string, fn: (ev: unknown) => void) {
      docListeners.set(type, (docListeners.get(type) ?? []).filter((f) => f !== fn))
    }
  }

  const kanbanPayload = options.kanbanData ?? makeKanbanData()
  const historyPayload: FleetStateHistoryResponse = options.stateHistory ?? {
    transitions: [],
    observedStateSinceByBotId: {},
    trackingSinceAt: BASE_NOW,
    capped: false
  }

  const controller = new UnifiedFlowStageController(host as unknown as HTMLElement, {
    populateAvatarSlot: (slot, bot) => { slot.textContent = bot.name.slice(0, 2).toUpperCase() },
    fetchStateHistory: async () => structuredClone(historyPayload),
    fetchKanbanData: async () => { kanbanFetched = true; return structuredClone(kanbanPayload) },
    fetchFlowSplitRatio: async () => ({ ok: true, ratio: 0.38 }),
    persistFlowSplitRatio: async (ratio) => ({ ok: true, ratio }),
    onFocusBot: () => {},
    onFocusWorker: () => {},
    onFocusNeedsYou: () => {},
    onFocusPeerCollab: () => {},
    onFocusCompletion: () => {},
    onMarkAllCompletionsRead: () => {},
    onOpenBotDetail: () => {},
    now: () => BASE_NOW
  })

  controller.update({
    bots: options.bots,
    recentCompletions: options.recentCompletions ?? [],
    generatedAt: BASE_NOW,
    seq: 1,
    width,
    height,
    locale,
    msg: MESSAGES[locale]
  })
  await waitForCondition(() => kanbanFetched)
  await sleep(15)

  return {
    host,
    docListeners,
    clickStation: (stationKey: string) => {
      const station = host.querySelector(`[data-flow-wide="1"] [data-flow-station="${stationKey}"]`)
      assert.ok(station, `Expected top wide station [data-flow-station="${stationKey}"]`)
      station.dispatchClick(docListeners)
    },
    cleanup: () => {
      controller.dispose()
      g.document = prev.doc
      g.window = prev.win
      g.HTMLElement = prev.el
      g.ResizeObserver = prev.ro
    }
  }
}

// ============================================================================
// Shared Assertion Helpers
// ============================================================================

type EntityKind = 'worker' | 'item' | 'chat' | 'event' | 'schedule'
type VisualState =
  | 'running'
  | 'waiting'
  | 'error'
  | 'needs_you'
  | 'armed'
  | 'planned'
  | 'done_unread'
  | 'done_read'
  | 'done_failed'

function assertCleanLocalizedLabel(value: string | null | undefined, context: string): string {
  assert.equal(typeof value, 'string', `${context} must be a string`)
  const trimmed = (value as string).trim()
  assert.ok(trimmed.length > 0, `${context} must be non-empty after trim`)
  assert.equal(/\b(?:undefined|null|NaN)\b/.test(trimmed), false, `${context} must not contain undefined/null/NaN, got "${trimmed}"`)
  return trimmed
}

function assertEntityBadgeBase(
  badge: FakeElement | null,
  expectedEntity: EntityKind,
  expectedVisualState: VisualState,
  context: string
): FakeElement {
  assert.ok(badge, `${context}: expected .bf-entity-badge element`)
  assert.equal(badge.getAttribute('data-entity'), expectedEntity, `${context}: expected data-entity="${expectedEntity}", got "${badge.getAttribute('data-entity')}"`)
  assert.equal(badge.getAttribute('data-visual-state'), expectedVisualState, `${context}: expected data-visual-state="${expectedVisualState}", got "${badge.getAttribute('data-visual-state')}"`)
  assert.equal(badge.getAttribute('role'), 'img', `${context}: .bf-entity-badge must set role="img"`)
  assertCleanLocalizedLabel(badge.getAttribute('aria-label'), `${context} aria-label`)
  assertCleanLocalizedLabel(badge.getAttribute('title') ?? badge.title, `${context} title`)
  assert.ok(badge.querySelectorAll('svg').length >= 1, `${context}: .bf-entity-badge must render inline <svg>`)
  return badge
}

function assertPureSingleLayerBadge(
  badge: FakeElement | null,
  expectedEntity: EntityKind,
  expectedVisualState: VisualState,
  context: string
): FakeElement {
  const el = assertEntityBadgeBase(badge, expectedEntity, expectedVisualState, context)
  assert.equal(el.querySelectorAll('svg').length, 1, `${context}: R3 single-layer red line requires strictly 1 <svg> inside .bf-entity-badge`)
  assert.equal(el.querySelectorAll('.bf-entity-micro').length, 0, `${context}: R3 single-layer red line forbids .bf-entity-micro`)
  return el
}

function assertRowHasNoLegacyGlyph(rowEl: FakeElement, context: string, checkNoMicro: boolean): void {
  assert.equal(rowEl.querySelectorAll('.bf-t-glyph').length, 0, `${context}: main task row must not retain legacy .bf-t-glyph`)
  if (checkNoMicro) {
    assert.equal(rowEl.querySelectorAll('.bf-entity-micro').length, 0, `${context}: row must have 0 .bf-entity-micro`)
  }
  const taskCol = rowEl.querySelector('.bf-t-task') ?? rowEl
  assert.equal(/[◉○⏸]|▲!/.test(taskCol.textContent), false, `${context}: must not render bare Unicode ◉/○/⏸/▲!, got "${taskCol.textContent}"`)
}

function hasEffectiveTitleContaining(subEl: FakeElement, rowEl: FakeElement, needle: string): boolean {
  const nodes: FakeElement[] = [...subEl.querySelectorAll('*')]
  let cur: FakeElement | null = subEl
  while (cur) {
    nodes.push(cur)
    if (cur === rowEl) break
    cur = cur.parentElement
  }
  return nodes.some((n) => (n.getAttribute('title') ?? n.title ?? '').includes(needle))
}

// ============================================================================
// Block A: Pure Single-Layer 5-Entity Badges (.bf-entity-badge)
// ============================================================================

describe('Block A: Pure single-layer 5-entity badges (.bf-entity-badge)', () => {
  it('A.1 classifies all 6 entity branches (worker / item / chat / event / schedule) with role="img", localized aria-label & title', async () => {
    const workerAttached = makeWorker({
      id: 'wk-dispatch-901', name: 'anvil-runner', repo: 'nimbus/payment-ledger',
      branch: 'refs/heads/feat/ledger-reconcile', state: 'working', dispatchId: 'ctx_disp_901',
      taskTitle: 'Reconcile multi-currency ledger batches'
    })
    const workerSynthetic = makeWorker({
      id: 'wk-synth-902', name: 'cobalt-worker', repo: 'quartz/index-builder',
      branch: 'refs/heads/fix/inverted-index', state: 'working', dispatchId: null,
      taskTitle: 'Rebuild shard inverted index'
    })
    const peerHelperBot = makeBot({ id: 'bot-peer-999', name: 'KestrelReviewer', state: 'running', runningWorkerCount: 1 })
    const crossBotWaitEdge: FleetPeerEdge = {
      peerBotId: 'bot-peer-999', peerBotName: 'KestrelReviewer', direction: 'outbound', kind: 'pending',
      sourceChatId: 'chat-wait-item-903', targetChatId: 'chat-peer-target-903',
      topicShort: 'Verify schema migration rollback', updatedAt: BASE_NOW - 7_000
    }
    const orphanPeerWaitEdge: FleetPeerEdge = {
      peerBotId: 'bot-peer-999', peerBotName: 'KestrelReviewer', direction: 'outbound', kind: 'pending',
      sourceChatId: null, targetChatId: 'chat-peer-orphan-905',
      topicShort: 'Awaiting staging DNS cutover', updatedAt: BASE_NOW - 6_000
    }

    const bots = [
      makeBot({ id: 'bot-a-wk-item', name: 'ArgonLead', state: 'running', runningWorkerCount: 1, workers: [workerAttached] }),
      makeBot({ id: 'bot-a-synth-wk', name: 'BerylRunner', state: 'running', runningWorkerCount: 1, workers: [workerSynthetic] }),
      makeBot({ id: 'bot-a-item-wait', name: 'CedarPlanner', state: 'waiting', peerEdges: [crossBotWaitEdge] }),
      makeBot({ id: 'bot-a-synth-bot', name: 'DuneOperator', state: 'running', runningWorkerCount: 0 }),
      makeBot({ id: 'bot-a-peer-wait', name: 'EmberLiaison', state: 'waiting', peerEdges: [orphanPeerWaitEdge] }),
      makeBot({ id: 'bot-a-err-null', name: 'FlintSentinel', state: 'error', waitingLabel: 'Gateway socket closed', specialty: 'Edge Proxy' }),
      makeBot({ id: 'bot-a-planned', name: 'GarnetScheduler', state: 'planned' }),
      makeBot({ id: 'bot-a-jf', name: 'HarborFinisher', state: 'just_finished', justFinishedAt: BASE_NOW - 5_000 }),
      peerHelperBot
    ]

    const kanbanData = makeKanbanData(
      {
        'bot-a-wk-item': makeBotData('bot-a-wk-item', {
          inProgressItems: [makeKanbanItem({ uid: 'item-with-wk-901', number: 901, status: 'in_progress', title: 'Ship ledger reconciliation service', dispatchRefs: ['ctx_disp_901'] })]
        }),
        'bot-a-item-wait': makeBotData('bot-a-item-wait', {
          waitingItems: [makeKanbanItem({ uid: 'item-wait-903', number: 903, status: 'waiting', title: 'Approve Postgres 17 schema cutover', chatId: 'chat-wait-item-903', waitText: 'Waiting on KestrelReviewer' })]
        }),
        'bot-a-planned': makeBotData('bot-a-planned', {
          plannedItems: [makeKanbanItem({ uid: 'item-plan-906', number: 906, status: 'planned', title: 'Backfill telemetry retention policy' })]
        })
      },
      [
        makeAutomation({ id: 'auto-evt-907', botId: 'bot-a-planned', name: 'Incoming release webhook dispatcher', kind: 'event', scheduleLabel: 'webhook:call' }),
        makeAutomation({ id: 'auto-sched-908', botId: 'bot-a-planned', name: 'Hourly dependency freshness scan', kind: 'schedule', scheduleLabel: '15 * * * *' }),
        makeAutomation({ id: 'auto-once-909', botId: 'bot-a-planned', name: 'Year-end archive snapshot trigger', kind: 'once', scheduleLabel: 'Once 2026-12-31 18:00Z' })
      ]
    )

    const completions = [
      makeCompletion({ id: 'comp-home-910', botId: 'bot-a-synth-bot', botName: 'DuneOperator', summary: 'Summarized Q4 latency findings', origin: 'bot_home', outcome: 'success', readAt: null }),
      makeCompletion({ id: 'comp-wk-911', botId: 'bot-a-wk-item', botName: 'ArgonLead', summary: 'Merged PR #412 settlement worker', origin: 'worker', outcome: 'success', readAt: BASE_NOW - 3_000 })
    ]

    const harness = await mountUnifiedFlowStage({ bots, recentCompletions: completions, kanbanData, locale: 'en' })
    try {
      // Active ("all") view: Branches 1, 2, 3 (cross-bot wait), 4 (synthetic_bot, synthetic_peer_wait, card===null)
      const activeExpectations: Array<[string, EntityKind, VisualState, string]> = [
        ['bot-a-wk-item:item:item-with-wk-901', 'worker', 'running', 'Branch 1 (origin=item && workers.length>0)'],
        ['bot-a-synth-wk:worker:wk-synth-902', 'worker', 'running', 'Branch 2 (origin=synthetic_worker)'],
        ['bot-a-item-wait:item:item-wait-903', 'item', 'waiting', 'Branch 3 (origin=item && workers.length===0 cross-bot waiting)'],
        ['bot-a-synth-bot:bot:bot-a-synth-bot', 'chat', 'running', 'Branch 4a (origin=synthetic_bot)'],
        ['bot-a-peer-wait:peer_wait:bot-peer-999:chat-peer-orphan-905', 'chat', 'waiting', 'Branch 4b (origin=synthetic_peer_wait)'],
        ['bot-a-err-null:state:error', 'chat', 'error', 'Branch 4c (card===null fallback)']
      ]
      for (const [rowId, entity, vs, label] of activeExpectations) {
        const row = harness.host.querySelector(`[data-flow-task-row="${rowId}"]`)
        assert.ok(row, `${label}: expected row [data-flow-task-row="${rowId}"]`)
        assertPureSingleLayerBadge(row.querySelector('.bf-entity-badge'), entity, vs, label)
      }

      // Planned station: Branch 3 (planned item), Branch 5 (event), Branch 6 (schedule & once)
      harness.clickStation('planned')
      const plannedExpectations: Array<[string, EntityKind, VisualState, string]> = [
        ['bot-a-planned:item:item-plan-906', 'item', 'planned', 'Branch 3 (planned item with 0 workers)'],
        ['bot-a-planned:automation:auto-evt-907', 'event', 'armed', 'Branch 5 (automation.kind=event)'],
        ['bot-a-planned:automation:auto-sched-908', 'schedule', 'armed', 'Branch 6a (automation.kind=schedule)'],
        ['bot-a-planned:automation:auto-once-909', 'schedule', 'armed', 'Branch 6b (automation.kind=once)']
      ]
      for (const [rowId, entity, vs, label] of plannedExpectations) {
        const row = harness.host.querySelector(`[data-flow-task-row="${rowId}"]`)
        assert.ok(row, `${label}: expected row [data-flow-task-row="${rowId}"]`)
        assertPureSingleLayerBadge(row.querySelector('.bf-entity-badge'), entity, vs, label)
      }

      // Done station: Branch 4d (bot_home), 4e (jf:*), and Done worker
      harness.clickStation('done')
      const doneExpectations: Array<[string, EntityKind, VisualState, string]> = [
        ['comp-home-910', 'chat', 'done_unread', 'Branch 4d (Done origin=bot_home unread)'],
        ['comp-wk-911', 'worker', 'done_read', 'Branch 4f (Done origin=worker read)'],
        ['jf:bot-a-jf', 'chat', 'done_unread', 'Branch 4e (Done synthetic jf:*)']
      ]
      for (const [doneId, entity, vs, label] of doneExpectations) {
        const row = harness.host.querySelector(`[data-flow-done-row="${doneId}"]`)
        assert.ok(row, `${label}: expected Done row [data-flow-done-row="${doneId}"]`)
        assertEntityBadgeBase(row.querySelector('.bf-entity-badge'), entity, vs, label)
        assertRowHasNoLegacyGlyph(row, label, false)
      }
    } finally {
      harness.cleanup()
    }
  })

  it('A.2 covers all 9 data-visual-state values (incl. needs_you) and enforces R3 single-layer red line on active/waiting/error/planned/automation rows', async () => {
    const bots = [
      makeBot({
        id: 'bot-vs-ny', name: 'IvoryGate', state: 'needs_you',
        needsYouItems: [makeNeedsYouItem({ uid: 'ny-vs-1', number: 811, title: 'Authorize production certificate rotation', question: 'Rotate TLS leaf certificate now?' })]
      }),
      makeBot({
        id: 'bot-vs-run', name: 'JadeEngine', state: 'running', runningWorkerCount: 1,
        workers: [makeWorker({ id: 'wk-vs-run', name: 'jade-wk', branch: 'refs/heads/feat/cert-rotator', state: 'working' })]
      }),
      makeBot({ id: 'bot-vs-wait', name: 'KiloWaiter', state: 'waiting', waitingLabel: 'Pending CI approval' }),
      makeBot({ id: 'bot-vs-err', name: 'LumenFault', state: 'error', waitingLabel: 'Build container exited with code 137' }),
      makeBot({ id: 'bot-vs-plan', name: 'MicaPlanner', state: 'planned' })
    ]
    const kanbanData = makeKanbanData(
      {
        'bot-vs-ny': makeBotData('bot-vs-ny', {
          needsYouItems: [makeKanbanItem({ uid: 'ny-vs-1', number: 811, status: 'needs_you', title: 'Authorize production certificate rotation', question: 'Rotate TLS leaf certificate now?' })]
        }),
        'bot-vs-plan': makeBotData('bot-vs-plan', {
          plannedItems: [makeKanbanItem({ uid: 'plan-vs-2', number: 812, status: 'planned', title: 'Migrate archival buckets to cold tier' })]
        })
      },
      [makeAutomation({ id: 'auto-vs-3', botId: 'bot-vs-plan', name: 'Nightly integrity probe', kind: 'schedule', scheduleLabel: '15 * * * *' })]
    )
    const completions = [
      makeCompletion({ id: 'comp-vs-unread', botId: 'bot-vs-run', botName: 'JadeEngine', summary: 'Verified canary traffic split', origin: 'worker', outcome: 'success', readAt: null }),
      makeCompletion({ id: 'comp-vs-read', botId: 'bot-vs-wait', botName: 'KiloWaiter', summary: 'Published SDK changelog', origin: 'bot_home', outcome: 'success', readAt: BASE_NOW - 2_000 }),
      makeCompletion({ id: 'comp-vs-failed', botId: 'bot-vs-err', botName: 'LumenFault', summary: 'Integration suite aborted on shard 3', origin: 'worker', outcome: 'failed', readAt: null })
    ]

    const harness = await mountUnifiedFlowStage({ bots, recentCompletions: completions, kanbanData, locale: 'en' })
    try {
      const observedStates = new Set<string>()
      const auditNonDoneScope = (scopeLabel: string) => {
        const listPane = harness.host.querySelector('[data-flow-list-pane="1"]')!
        assert.equal(listPane.querySelectorAll('.bf-entity-micro').length, 0, `${scopeLabel}: must contain strictly 0 .bf-entity-micro`)
        for (const row of listPane.querySelectorAll('[data-flow-task-row]')) {
          assertRowHasNoLegacyGlyph(row, `${scopeLabel} task row`, true)
        }
        for (const badge of listPane.querySelectorAll('.bf-entity-badge')) {
          const vs = badge.getAttribute('data-visual-state')
          assert.ok(vs, `${scopeLabel}: badge missing data-visual-state`)
          observedStates.add(vs)
          assert.equal(badge.querySelectorAll('svg').length, 1, `${scopeLabel} (${vs}): strictly 1 <svg>`)
          assert.equal(badge.querySelectorAll('.bf-entity-micro').length, 0, `${scopeLabel} (${vs}): strictly 0 .bf-entity-micro`)
        }
      }

      // Active ("all") scope -> needs_you (urgent card inside list pane or stage), error, running, waiting
      auditNonDoneScope('all')
      const nyBadge = harness.host.querySelector('[data-unified-flow-stage="1"] .bf-entity-badge[data-visual-state="needs_you"]')
      assertPureSingleLayerBadge(nyBadge, 'item', 'needs_you', 'needs_you urgent badge')
      observedStates.add('needs_you')

      // Planned scope -> planned, armed
      harness.clickStation('planned')
      auditNonDoneScope('planned')

      // Done scope -> done_unread, done_read, done_failed
      harness.clickStation('done')
      const listPane = harness.host.querySelector('[data-flow-list-pane="1"]')!
      for (const row of listPane.querySelectorAll('[data-flow-done-row]')) {
        assertRowHasNoLegacyGlyph(row, 'done row', false)
      }
      for (const badge of listPane.querySelectorAll('.bf-entity-badge')) {
        const vs = badge.getAttribute('data-visual-state')
        assert.ok(vs, 'done: badge missing data-visual-state')
        observedStates.add(vs)
        assert.ok(badge.querySelectorAll('svg').length >= 1, `done (${vs}): must render inline <svg>`)
      }

      for (const st of ['running', 'waiting', 'error', 'needs_you', 'armed', 'planned', 'done_unread', 'done_read', 'done_failed'] as const) {
        assert.equal(observedStates.has(st), true, `Missing required data-visual-state="${st}"; observed: ${[...observedStates].join(', ')}`)
      }
    } finally {
      harness.cleanup()
    }
  })

  it('A.3 prevents Done outcome="failed" masquerading as done_unread/done_read and locks error-semantic CSS for done_failed', async () => {
    const botDoneErr = makeBot({ id: 'bot-done-fail', name: 'NyxVerifier', state: 'idle' })
    const completions = [
      makeCompletion({ id: 'comp-fail-unread', botId: 'bot-done-fail', botName: 'NyxVerifier', summary: 'Nightly e2e failed on auth handshake', origin: 'worker', outcome: 'failed', readAt: null }),
      makeCompletion({ id: 'comp-fail-read', botId: 'bot-done-fail', botName: 'NyxVerifier', summary: 'Deploy rollback check failed', origin: 'bot_home', outcome: 'failed', readAt: BASE_NOW - 4_000 }),
      makeCompletion({ id: 'comp-ok-unread', botId: 'bot-done-fail', botName: 'NyxVerifier', summary: 'Smoke suite succeeded', origin: 'worker', outcome: 'success', readAt: null })
    ]

    const harness = await mountUnifiedFlowStage({ bots: [botDoneErr], recentCompletions: completions, locale: 'en' })
    try {
      harness.clickStation('done')
      assertEntityBadgeBase(
        harness.host.querySelector('[data-flow-done-row="comp-fail-unread"] .bf-entity-badge'),
        'worker', 'done_failed', 'Unread outcome="failed" must never masquerade as done_unread'
      )
      assertEntityBadgeBase(
        harness.host.querySelector('[data-flow-done-row="comp-fail-read"] .bf-entity-badge'),
        'chat', 'done_failed', 'Read outcome="failed" must never masquerade as done_read'
      )
      assertEntityBadgeBase(
        harness.host.querySelector('[data-flow-done-row="comp-ok-unread"] .bf-entity-badge'),
        'worker', 'done_unread', 'Success unread completion renders done_unread'
      )
    } finally {
      harness.cleanup()
    }

    // Static CSS: done_failed must have explicit error-semantic styling (flexible variable/color naming, strictly never --uf-done)
    const cssCode = stripCssComments(fs.readFileSync(UNIFIED_STAGE_CSS_FILE, 'utf8'))
    const failBlocks = findNonEmptyBlocksForSelector(cssCode, 'done_failed')
    assert.ok(failBlocks.length > 0, 'unified-flow-stage.css must define explicit styling rules for data-visual-state="done_failed"')
    const failCssBody = failBlocks.map((b) => b.body).join('\n')
    const hasErrorSemantics = /--[a-z0-9_-]*(?:err|fail|danger)[a-z0-9_-]*/i.test(failCssBody) || hasRedDominantColor(failCssBody)
    assert.equal(hasErrorSemantics, true, 'done_failed CSS rule must apply explicit error semantic token or red/rose color')
    assert.equal(/--uf-done(?:-(?:fg|bg))?\b/i.test(failCssBody), false, 'done_failed CSS rule must not reuse success --uf-done token')
  })
})

// ============================================================================
// Block B: Sticky Group Headers (.bf-list-group-hd) Carrying State & Heartbeat
// ============================================================================

describe('Block B: Sticky group headers (.bf-list-group-hd) carrying state & single heartbeat', () => {
  it('B.1 renders all non-empty groups in strict DOM order error -> running -> waiting -> planned_item -> automation with localized names, exact counts & 0 empty groups', async () => {
    const botAllFive = makeBot({
      id: 'bot-b-all5', name: 'OrionOrchestrator', state: 'running', runningWorkerCount: 2,
      workers: [makeWorker({ id: 'wk-b-fail-1', name: 'orion-err', branch: 'refs/heads/fix/crash-loop', state: 'failed', taskTitle: 'Recover crashed migration job' })]
    })
    const kanbanData = makeKanbanData(
      {
        'bot-b-all5': makeBotData('bot-b-all5', {
          inProgressItems: [
            makeKanbanItem({ uid: 'b-run-1', number: 701, status: 'in_progress', title: 'Stream telemetry pipeline v2' }),
            makeKanbanItem({ uid: 'b-run-2', number: 702, status: 'in_progress', title: 'Optimize cache eviction worker' })
          ],
          waitingItems: [
            makeKanbanItem({ uid: 'b-wait-1', number: 703, status: 'waiting', title: 'Wait for security sign-off', waitText: 'Security team review' })
          ],
          plannedItems: [
            makeKanbanItem({ uid: 'b-plan-1', number: 704, status: 'planned', title: 'Draft v3 API deprecation notes' }),
            makeKanbanItem({ uid: 'b-plan-2', number: 705, status: 'planned', title: 'Archive Q3 benchmark traces' }),
            makeKanbanItem({ uid: 'b-plan-3', number: 706, status: 'planned', title: 'Clean legacy staging fixtures' })
          ]
        })
      },
      [
        makeAutomation({ id: 'b-auto-1', botId: 'bot-b-all5', name: 'Hourly health digest', kind: 'schedule', scheduleLabel: '15 * * * *' }),
        makeAutomation({ id: 'b-auto-2', botId: 'bot-b-all5', name: 'Webhook incident relay', kind: 'event', scheduleLabel: 'webhook:call' })
      ]
    )

    const harness = await mountUnifiedFlowStage({ bots: [botAllFive], kanbanData, locale: 'en' })
    try {
      const allHeaders = harness.host.querySelectorAll('[data-flow-list-pane="1"] .bf-list-group-hd')
      assert.deepEqual(
        allHeaders.map((h) => h.getAttribute('data-group')),
        ['error', 'running', 'waiting'],
        'In "all" scope, non-empty active groups must render in strict order error -> running -> waiting'
      )

      // Focus bot-b-all5 so ALL 5 groups appear together in one list
      const botToken = harness.host.querySelector('[data-flow-wide="1"] [data-flow-bot-id="bot-b-all5"]')
      assert.ok(botToken, 'Expected bot token for bot-b-all5')
      botToken.dispatchClick(harness.docListeners)

      const fullHeaders = harness.host.querySelectorAll('[data-flow-list-pane="1"] .bf-list-group-hd')
      assert.deepEqual(
        fullHeaders.map((h) => h.getAttribute('data-group')),
        ['error', 'running', 'waiting', 'planned_item', 'automation'],
        'All 5 non-empty groups must render in strict DOM order error -> running -> waiting -> planned_item -> automation'
      )

      const expectedCounts: Record<string, number> = { error: 1, running: 2, waiting: 1, planned_item: 3, automation: 2 }
      for (const hd of fullHeaders) {
        const groupKey = hd.getAttribute('data-group')!
        const labelText = assertCleanLocalizedLabel(hd.textContent, `.bf-list-group-hd[data-group="${groupKey}"]`)
        assert.ok(labelText.replace(/[\d\s·•()[\]:/-]+/g, '').length > 0, `Group header "${groupKey}" must contain non-empty localized name, got "${labelText}"`)
        assert.match(labelText, new RegExp(`(?<!\\d)${expectedCounts[groupKey]}(?!\\d)`), `Group header "${groupKey}" must display exact count ${expectedCounts[groupKey]}, got "${labelText}"`)
      }
    } finally {
      harness.cleanup()
    }
  })

  it('B.2 enforces 4-case show/hide anti-error matrix (all multi, all single STILL shown for CVD 3A, single-status station hidden, planned multi shown)', async () => {
    // Case 2: "all" scope with ONLY 1 non-empty group MUST still show .bf-list-group-hd
    const singleHarness = await mountUnifiedFlowStage({
      bots: [makeBot({ id: 'bot-b2-only-run', name: 'PolarisRunner', state: 'running' })],
      kanbanData: makeKanbanData({
        'bot-b2-only-run': makeBotData('bot-b2-only-run', {
          inProgressItems: [makeKanbanItem({ uid: 'b2-only-run-1', number: 710, status: 'in_progress', title: 'Compile release artifacts' })]
        })
      }),
      locale: 'en'
    })
    try {
      assert.deepEqual(
        singleHarness.host.querySelectorAll('[data-flow-list-pane="1"] .bf-list-group-hd').map((h) => h.getAttribute('data-group')),
        ['running'],
        'Case 2: "all" scope with only 1 non-empty group MUST still show .bf-list-group-hd[data-group="running"] (CVD 3A)'
      )
      assert.equal(singleHarness.host.querySelector('[data-flow-list-pane="1"] .bf-list-group-hd[data-group="error"]'), null, 'Empty group "error" must not render')
      assert.equal(singleHarness.host.querySelector('[data-flow-list-pane="1"] .bf-list-group-hd[data-group="waiting"]'), null, 'Empty group "waiting" must not render')
    } finally {
      singleHarness.cleanup()
    }

    // Cases 1, 3, 4: Multi-group snapshot
    const multiHarness = await mountUnifiedFlowStage({
      bots: [
        makeBot({ id: 'bot-b2-err', name: 'QuasarErr', state: 'error', waitingLabel: 'Upstream registry 503' }),
        makeBot({ id: 'bot-b2-run', name: 'RigelRun', state: 'running' }),
        makeBot({ id: 'bot-b2-wait', name: 'SiriusWait', state: 'waiting', waitingLabel: 'Awaiting QA gate' }),
        makeBot({ id: 'bot-b2-plan', name: 'VegaPlan', state: 'planned' })
      ],
      kanbanData: makeKanbanData(
        {
          'bot-b2-run': makeBotData('bot-b2-run', {
            inProgressItems: [makeKanbanItem({ uid: 'b2-m-run', number: 711, status: 'in_progress', title: 'Run benchmark matrix' })]
          }),
          'bot-b2-plan': makeBotData('bot-b2-plan', {
            plannedItems: [makeKanbanItem({ uid: 'b2-m-plan', number: 712, status: 'planned', title: 'Draft observability dashboard' })]
          })
        },
        [makeAutomation({ id: 'b2-m-auto', botId: 'bot-b2-plan', name: 'Daily metrics rollup', kind: 'schedule', scheduleLabel: '25 9,13,17,21 * * *' })]
      ),
      locale: 'en'
    })
    try {
      // Case 1: "all" multi-group
      assert.deepEqual(
        multiHarness.host.querySelectorAll('[data-flow-list-pane="1"] .bf-list-group-hd').map((h) => h.getAttribute('data-group')),
        ['error', 'running', 'waiting'],
        'Case 1: "all" scope with multiple non-empty groups must show all headers'
      )
      // Case 3: Single-status station filter (running / waiting / error) -> 0 duplicate headers
      for (const stationKey of ['running', 'waiting', 'error'] as const) {
        multiHarness.clickStation(stationKey)
        assert.ok(multiHarness.host.querySelectorAll('[data-flow-list-pane="1"] [data-flow-task-row]').length >= 1, `Case 3 (${stationKey}): filtered view must render matching row(s)`)
        assert.equal(multiHarness.host.querySelectorAll('[data-flow-list-pane="1"] .bf-list-group-hd').length, 0, `Case 3 (${stationKey}): single-status filter must hide duplicate .bf-list-group-hd`)
      }
      // Case 4: Planned station filter with both planned_item and automation -> show BOTH headers in order
      multiHarness.clickStation('planned')
      assert.deepEqual(
        multiHarness.host.querySelectorAll('[data-flow-list-pane="1"] .bf-list-group-hd').map((h) => h.getAttribute('data-group')),
        ['planned_item', 'automation'],
        'Case 4: planned station filter with >=2 groups must show both planned_item and automation headers in order'
      )
    } finally {
      multiHarness.cleanup()
    }
  })

  it('B.3 keeps single geometric heartbeat <svg> in data-group="running" header, forbids per-row infinite badge pulse (allowing hover transition), and enforces sticky opaque CSS', async () => {
    const botRun = makeBot({
      id: 'bot-b3-run', name: 'AltairEngine', state: 'running', runningWorkerCount: 2,
      workers: [
        makeWorker({ id: 'wk-b3-1', name: 'altair-w1', branch: 'refs/heads/feat/stream-a', state: 'working' }),
        makeWorker({ id: 'wk-b3-2', name: 'altair-w2', branch: 'refs/heads/feat/stream-b', state: 'working' })
      ]
    })
    const harness = await mountUnifiedFlowStage({ bots: [botRun], locale: 'en' })
    try {
      const runningHd = harness.host.querySelector('[data-flow-list-pane="1"] .bf-list-group-hd[data-group="running"]')
      assert.ok(runningHd, 'Expected running group header .bf-list-group-hd[data-group="running"]')
      assert.equal(runningHd.querySelectorAll('svg').length, 1, 'data-group="running" header must contain strictly 1 geometric status <svg>')
      assert.equal(/[◉○⏸]|▲!/.test(runningHd.textContent), false, 'data-group="running" header must not use bare Unicode glyph')

      const runningRows = harness.host.querySelectorAll('[data-flow-list-pane="1"] [data-flow-task-row]')
      assert.equal(runningRows.length, 2, 'Expected 2 running worker rows')
      for (const row of runningRows) {
        assertPureSingleLayerBadge(row.querySelector('.bf-entity-badge'), 'worker', 'running', 'Running row under running group header')
      }
    } finally {
      harness.cleanup()
    }

    const cssCode = stripCssComments(fs.readFileSync(UNIFIED_STAGE_CSS_FILE, 'utf8'))
    const hdBlocks = findNonEmptyBlocksForSelector(cssCode, '.bf-list-group-hd')
    assert.ok(hdBlocks.length > 0, 'unified-flow-stage.css must define .bf-list-group-hd rule(s)')
    const hdDecls = hdBlocks.flatMap((b) => parseCssDeclarations(b.body))
    assert.equal(hdDecls.some((d) => d.prop === 'position' && /\bsticky\b/i.test(d.value)), true, '.bf-list-group-hd must declare position: sticky')
    const bgDecls = hdDecls.filter((d) => d.prop === 'background' || d.prop === 'background-color')
    assert.ok(bgDecls.length > 0, '.bf-list-group-hd must declare an explicit solid background/background-color')
    assert.equal(bgDecls.some((d) => /\b(?:transparent|none)\b/i.test(d.value)), false, '.bf-list-group-hd must not use transparent/none background')

    // Forbid per-row infinite heartbeat animation on .bf-entity-badge (never blocks normal hover transition)
    const badgeBlocks = findNonEmptyBlocksForSelector(cssCode, '.bf-entity-badge')
    const badgeHasInfiniteAnim = badgeBlocks
      .flatMap((b) => parseCssDeclarations(b.body))
      .some((d) => (d.prop === 'animation' || d.prop === 'animation-iteration-count') && /\binfinite\b/i.test(d.value))
    assert.equal(badgeHasInfiniteAnim, false, 'Per-row .bf-entity-badge must not declare infinite pulse/heartbeat animation (single heartbeat belongs in group header only)')
  })
})

// ============================================================================
// Block C: Top CNC Station Geometric Isomorphism
// ============================================================================

describe('Block C: Top CNC station geometric isomorphism', () => {
  it('C.1 renders inline <svg> status marks on running/waiting/error/needs_you/done CNC stations with 0 bare Unicode and consistent bottom group header geometry', async () => {
    const bots = [
      makeBot({ id: 'bot-c-ny', name: 'CygnusNY', state: 'needs_you', needsYouItems: [makeNeedsYouItem({ uid: 'c-ny-1', number: 611, title: 'Approve canary cutover' })] }),
      makeBot({ id: 'bot-c-run', name: 'DenebRun', state: 'running' }),
      makeBot({ id: 'bot-c-wait', name: 'ElectraWait', state: 'waiting', waitingLabel: 'Waiting for hardware runner' }),
      makeBot({ id: 'bot-c-err', name: 'FomalhautErr', state: 'error', waitingLabel: 'Artifact upload checksum mismatch' }),
      makeBot({ id: 'bot-c-done', name: 'GemmaDone', state: 'just_finished', justFinishedAt: BASE_NOW - 6_000 })
    ]
    const completions = [
      makeCompletion({ id: 'c-done-1', botId: 'bot-c-done', botName: 'GemmaDone', summary: 'Published container image v2.4' })
    ]

    const harness = await mountUnifiedFlowStage({ bots, recentCompletions: completions, locale: 'en' })
    try {
      for (const key of ['running', 'waiting', 'error', 'needs_you', 'done'] as const) {
        const station = harness.host.querySelector(`[data-flow-wide="1"] [data-flow-station="${key}"]`)
        assert.ok(station, `Expected non-empty wide CNC station [data-flow-station="${key}"]`)
        const head = station.querySelector('.bf-st-head')
        assert.ok(head, `Expected .bf-st-head inside CNC station "${key}"`)
        assert.ok(head.querySelectorAll('svg').length >= 1, `Top CNC station "${key}" must render an inline <svg> status mark in .bf-st-head`)
        assert.equal(/[◉⏸]|▲!|◆\?/.test(head.textContent), false, `Top CNC station "${key}" must not contain bare Unicode ◉/⏸/▲!/◆?, got "${head.textContent}"`)
        const stIc = head.querySelector('.bf-st-ic')
        if (stIc) {
          assert.equal(/[◉⏸✓]|▲!|◆\?/.test(stIc.textContent), false, `Top CNC station "${key}" .bf-st-ic must not contain bare Unicode glyph`)
        }
      }

      // Consistent inline <svg> geometric vocabulary in bottom active group headers (allows size/class differences)
      for (const groupKey of ['error', 'running', 'waiting'] as const) {
        const hd = harness.host.querySelector(`[data-flow-list-pane="1"] .bf-list-group-hd[data-group="${groupKey}"]`)
        assert.ok(hd, `Expected group header .bf-list-group-hd[data-group="${groupKey}"]`)
        assert.ok(hd.querySelectorAll('svg').length >= 1, `Group header "${groupKey}" must render inline <svg> matching top CNC geometric vocabulary`)
        assert.equal(/[◉⏸]|▲!|◆\?/.test(hd.textContent), false, `Group header "${groupKey}" must not contain bare Unicode ◉/⏸/▲!/◆?, got "${hd.textContent}"`)
      }
    } finally {
      harness.cleanup()
    }
  })
})

// ============================================================================
// Block D: Humanized Subtitles (Reconnecting Existing Capabilities)
// ============================================================================

describe('Block D: Humanized subtitles (branch stripping, repo fallback, automation labels, tabular-nums)', () => {
  it('D.1 strips refs/heads/ from dispatched-worker item and synthetic_worker branches, and falls back to worker.repo when branch is absent', async () => {
    const bot = makeBot({
      id: 'bot-d-workers', name: 'LyraBuilder', state: 'running', runningWorkerCount: 3,
      workers: [
        makeWorker({ id: 'wk-d-188', name: 'delta-dispatched', repo: 'acme/dispatch-service', branch: 'refs/heads/feat/issue-188-demo', state: 'working', dispatchId: 'ctx_d_188', taskTitle: 'Implement issue 188 demo' }),
        makeWorker({ id: 'wk-d-r3', name: 'delta-branched', repo: 'acme/badge-kit', branch: 'refs/heads/fix/r3-badge-check', state: 'working', dispatchId: null, taskTitle: 'Audit R3 badge alignment' }),
        makeWorker({ id: 'wk-d-nobranch', name: 'delta-repo-fallback', repo: 'acme/widget-engine', branch: null, state: 'working', dispatchId: null, taskTitle: 'Benchmark widget engine startup' })
      ]
    })
    const kanbanData = makeKanbanData({
      'bot-d-workers': makeBotData('bot-d-workers', {
        inProgressItems: [makeKanbanItem({ uid: 'item-d-188', number: 188, status: 'in_progress', title: 'Deliver issue 188 badge demo', dispatchRefs: ['ctx_d_188'] })]
      })
    })

    const harness = await mountUnifiedFlowStage({ bots: [bot], kanbanData, locale: 'en' })
    try {
      const itemSub = harness.host.querySelector('[data-flow-task-row="bot-d-workers:item:item-d-188"] .bf-t-sub')
      assert.ok(itemSub, 'Dispatched-worker item must render .bf-t-sub')
      assert.equal(itemSub.textContent.includes('feat/issue-188-demo'), true, `Expected "feat/issue-188-demo", got "${itemSub.textContent}"`)
      assert.equal(itemSub.textContent.includes('refs/heads/'), false, `Must strip "refs/heads/", got "${itemSub.textContent}"`)

      const synthBranchedSub = harness.host.querySelector('[data-flow-task-row="bot-d-workers:worker:wk-d-r3"] .bf-t-sub')
      assert.ok(synthBranchedSub, 'synthetic_worker with branch must render .bf-t-sub')
      assert.equal(synthBranchedSub.textContent.includes('fix/r3-badge-check'), true, `Expected "fix/r3-badge-check", got "${synthBranchedSub.textContent}"`)
      assert.equal(synthBranchedSub.textContent.includes('refs/heads/'), false, `Must strip "refs/heads/", got "${synthBranchedSub.textContent}"`)

      const synthFallbackSub = harness.host.querySelector('[data-flow-task-row="bot-d-workers:worker:wk-d-nobranch"] .bf-t-sub')
      assert.ok(synthFallbackSub, 'Branchless synthetic_worker must render .bf-t-sub with repo fallback')
      assert.equal(synthFallbackSub.textContent.includes('acme/widget-engine'), true, `Expected repo fallback "acme/widget-engine", got "${synthFallbackSub.textContent}"`)
    } finally {
      harness.cleanup()
    }
  })

  it('D.2 humanizes webhook:call (preserving raw title), cron 15 * * * *, cron 25 9,13,17,21 * * * & Once 2026-12-31 18:00Z', async () => {
    const bot = makeBot({ id: 'bot-d-auto', name: 'MiraChronos', state: 'planned' })
    const kanbanData = makeKanbanData(
      { 'bot-d-auto': makeBotData('bot-d-auto') },
      [
        makeAutomation({ id: 'auto-d-webhook', botId: 'bot-d-auto', name: 'Deploy hook listener', kind: 'event', scheduleLabel: 'webhook:call' }),
        makeAutomation({ id: 'auto-d-hourly', botId: 'bot-d-auto', name: 'Hourly latency collector', kind: 'schedule', scheduleLabel: '15 * * * *' }),
        makeAutomation({ id: 'auto-d-daily-multi', botId: 'bot-d-auto', name: 'Four-slot status digest', kind: 'schedule', scheduleLabel: '25 9,13,17,21 * * *' }),
        makeAutomation({ id: 'auto-d-once', botId: 'bot-d-auto', name: 'End-of-year billing freeze', kind: 'once', scheduleLabel: 'Once 2026-12-31 18:00Z' })
      ]
    )

    const harness = await mountUnifiedFlowStage({ bots: [bot], kanbanData, locale: 'en' })
    try {
      harness.clickStation('planned')

      const whRow = harness.host.querySelector('[data-flow-task-row="bot-d-auto:automation:auto-d-webhook"]')!
      const whSub = whRow.querySelector('.bf-t-sub')!
      assert.ok(whRow && whSub, 'Expected row and .bf-t-sub for webhook:call')
      const whText = assertCleanLocalizedLabel(whSub.textContent, 'webhook:call subtitle')
      assert.equal(whText.toLowerCase().includes('webhook:call'), false, `webhook:call must be humanized, got "${whText}"`)
      assert.equal(hasEffectiveTitleContaining(whSub, whRow, 'webhook:call'), true, 'webhook:call subtitle or host container must preserve raw "webhook:call" in title')

      const hrSub = harness.host.querySelector('[data-flow-task-row="bot-d-auto:automation:auto-d-hourly"] .bf-t-sub')!
      assert.ok(hrSub, 'Expected .bf-t-sub for 15 * * * *')
      const hrText = assertCleanLocalizedLabel(hrSub.textContent, '15 * * * * subtitle')
      assert.equal(hrText.includes('15 * * * *') || hrText.includes('* * *'), false, `Must not expose raw cron, got "${hrText}"`)
      assert.match(hrText, /(?::15|(?<!\d)15(?!\d))/, `15 * * * * must convey :15 / 15 minute semantics, got "${hrText}"`)

      const dmSub = harness.host.querySelector('[data-flow-task-row="bot-d-auto:automation:auto-d-daily-multi"] .bf-t-sub')!
      assert.ok(dmSub, 'Expected .bf-t-sub for 25 9,13,17,21 * * *')
      const dmText = assertCleanLocalizedLabel(dmSub.textContent, '25 9,13,17,21 * * * subtitle')
      assert.equal(dmText.includes('25 9,13,17,21 * * *') || dmText.includes('* * *'), false, `Must not expose raw cron, got "${dmText}"`)
      for (const re of [/0?9:25/, /13:25/, /17:25/, /21:25/]) {
        assert.match(dmText, re, `Daily multi-slot subtitle missing ${re}, got "${dmText}"`)
      }

      const onceSub = harness.host.querySelector('[data-flow-task-row="bot-d-auto:automation:auto-d-once"] .bf-t-sub')!
      assert.ok(onceSub, 'Expected .bf-t-sub for Once 2026-12-31 18:00Z')
      const onceText = assertCleanLocalizedLabel(onceSub.textContent, 'Once 2026-12-31 18:00Z subtitle')
      assert.equal(onceText.includes('Once 2026-12-31 18:00Z') || /\bOnce\b.*\d{2}:\d{2}Z\b/.test(onceText), false, `Must not expose raw "Once ...Z", got "${onceText}"`)
      assert.match(onceText, /\d{1,2}:\d{2}/, `Once subtitle must preserve human-readable time, got "${onceText}"`)
    } finally {
      harness.cleanup()
    }
  })

  it('D.3 locks font-variant-numeric: tabular-nums on subtitle (.bf-t-sub) and group-header count rules in CSS', () => {
    const cssCode = stripCssComments(fs.readFileSync(UNIFIED_STAGE_CSS_FILE, 'utf8'))
    const hasTabular = (blocks: readonly CssRuleBlock[]) =>
      blocks.flatMap((b) => parseCssDeclarations(b.body)).some((d) => d.prop === 'font-variant-numeric' && /\btabular-nums\b/i.test(d.value))

    const subBlocks = findNonEmptyBlocksForSelector(cssCode, '.bf-t-sub')
    assert.ok(subBlocks.length > 0, 'Expected .bf-t-sub rule in unified-flow-stage.css')
    assert.equal(hasTabular(subBlocks), true, '.bf-t-sub (or its group selector) must apply font-variant-numeric: tabular-nums')

    const groupBlocks = parseCssBlocks(cssCode).filter(
      (b) => !b.header.startsWith('@') && b.header.split(',').some((s) => /\.bf-list-group/.test(s))
    )
    assert.ok(groupBlocks.length > 0, 'Expected .bf-list-group-hd (or descendant count) rules in unified-flow-stage.css')
    assert.equal(hasTabular(groupBlocks), true, '.bf-list-group-hd (or its child count selector) must apply font-variant-numeric: tabular-nums')
  })
})

// ============================================================================
// Block E: R3 Negative Red Lines, Static Hygiene, Light Luminance & 11 Locales
// ============================================================================

describe('Block E: R3 negative red lines, static hygiene, light luminance & 11-locale parity', () => {
  it('E.1 enforces 0 legend bar / 0 [i] quick-ref / 0 custom 150ms hover popover and project static hygiene red lines', async () => {
    const tsCode = stripJsComments(fs.readFileSync(UNIFIED_STAGE_FILE, 'utf8'))
    const cssCode = stripCssComments(fs.readFileSync(UNIFIED_STAGE_CSS_FILE, 'utf8'))

    assert.equal(/createInfoCircleSvg|ⓘ|bf-entity-legend|bf-badge-legend|bf-legend-bar|bf-legend-pop|bf-badge-popover|bf-hover-popover|data-flow-legend|data-badge-legend|data-badge-popover/i.test(tsCode), false, 'R3 Red Line: 0 legend bar, 0 [i] quick-ref, 0 custom hover popover in TS')
    assert.equal(/bf-entity-legend|bf-badge-legend|bf-legend-bar|bf-legend-pop|bf-badge-popover|bf-hover-popover/i.test(cssCode), false, 'R3 Red Line: 0 legend bar / popover styles in CSS')
    assert.equal(/setTimeout\s*\([^)]*,\s*150\s*\)/.test(tsCode), false, 'R3 Red Line: 0 custom 150ms hover popover timer in TS')

    assert.equal(/\.(?:innerHTML|outerHTML)\b|insertAdjacentHTML\s*\(/.test(tsCode), false, '0 innerHTML / outerHTML / insertAdjacentHTML in unified-flow-stage.ts')
    assert.equal(/\brequestAnimationFrame\s*\(/.test(tsCode), false, '0 requestAnimationFrame in unified-flow-stage.ts')
    assert.equal(/(?:-webkit-)?backdrop-filter\s*:/i.test(cssCode), false, '0 backdrop-filter in unified-flow-stage.css')
    assert.equal(/\btransition(?:-property)?\s*:\s*[^;{}]*\ball\b/i.test(cssCode), false, '0 transition: all in unified-flow-stage.css')
    assert.equal(/feGaussianBlur/i.test(tsCode) || /feGaussianBlur/i.test(cssCode), false, '0 feGaussianBlur in unified-flow-stage.ts / .css')
    assert.equal(/\bborder(?:-style|-top|-right|-bottom|-left)?\s*:[^;{}]*\bdashed\b/i.test(cssCode), false, '0 border-style: dashed in unified-flow-stage.css')

    const harness = await mountUnifiedFlowStage({
      bots: [makeBot({ id: 'bot-e1-run', name: 'NovaHygiene', state: 'running', runningWorkerCount: 1, workers: [makeWorker({ id: 'wk-e1-1', name: 'nova-wk', branch: 'refs/heads/feat/hygiene' })] })],
      locale: 'en'
    })
    try {
      const stage = harness.host.querySelector('[data-unified-flow-stage="1"]')!
      assert.equal(
        stage.querySelectorAll('.bf-entity-legend, .bf-badge-legend, .bf-legend-bar, .bf-legend-pop, .bf-badge-popover, .bf-hover-popover, [data-flow-legend], [data-badge-legend], [data-badge-popover]').length,
        0,
        'Rendered DOM must contain 0 legend bar, 0 [i] popover, and 0 custom hover popover'
      )
      assert.equal(stage.textContent.includes('ⓘ'), false, 'Rendered DOM must not contain [ⓘ] quick-reference trigger')
    } finally {
      harness.cleanup()
    }
  })

  it('E.2 verifies 3 light-theme selectors surface & .bf-list-group-hd luminance >= 0.55 and reduced-motion / .fleet-paused / CVD animation disabling', () => {
    const cssCode = stripCssComments(fs.readFileSync(UNIFIED_STAGE_CSS_FILE, 'utf8'))
    const stylesCssCode = stripCssComments(fs.readFileSync(STYLES_CSS_FILE, 'utf8'))
    const allBlocks = parseCssBlocks(cssCode)
    const rootTokens = extractCssCustomProperties(findNonEmptyBlocksForSelector(cssCode, ':root'))

    const lightSelectors = [
      'html.light[data-bf-theme="follow"]',
      'html.light:not([data-bf-theme])',
      'html[data-bf-theme="glass-light"]'
    ]
    const baseGroupHdBlocks = allBlocks.filter(
      (b) =>
        !b.header.startsWith('@') &&
        b.header.split(',').some((raw) => {
          const s = normSel(raw)
          return s === '.bf-list-group-hd' || (s.endsWith('.bf-list-group-hd') && !/html|\[data-bf-theme/.test(s))
        })
    )
    assert.ok(baseGroupHdBlocks.length > 0, 'unified-flow-stage.css must define base .bf-list-group-hd rule')
    const baseGroupBgDecls = baseGroupHdBlocks
      .flatMap((b) => parseCssDeclarations(b.body))
      .filter((d) => d.prop === 'background' || d.prop === 'background-color')

    const surfaceVarRe = /(--[a-z0-9_-]*(?:l0|l1|l2|deck|chassis|well|dimple|surface|bg|cutout|groove-lip|group-hd)[a-z0-9_-]*)\s*:\s*([^;]+);/gi

    for (const selector of lightSelectors) {
      const themeBlocks = findNonEmptyBlocksForSelector(cssCode, selector)
      assert.ok(themeBlocks.length > 0, `unified-flow-stage.css must define non-empty light-theme block for "${selector}"`)

      let surfaceCount = 0
      let match: RegExpExecArray | null
      const combined = themeBlocks.map((b) => b.body).join('\n')
      surfaceVarRe.lastIndex = 0
      while ((match = surfaceVarRe.exec(combined)) !== null) {
        if (/(?:fg|text|ink|muted|border|shadow|accent)/i.test(match[1])) continue
        for (const hex of match[2].match(/#[0-9a-f]{3,6}\b/gi) ?? []) {
          const lum = hexRelativeLuminance(hex)
          if (lum !== null) {
            surfaceCount += 1
            assert.ok(lum >= 0.55, `Light theme "${selector}" surface token ${match[1]} has dark color ${hex} (luminance=${lum.toFixed(2)})`)
          }
        }
      }
      assert.ok(surfaceCount > 0, `Light theme "${selector}" must declare light surface hex tokens`)

      // Resolve .bf-list-group-hd background (explicit override or base var(...) resolved against this light theme)
      const themeTokens = new Map<string, string>(rootTokens)
      for (const [k, v] of extractCssCustomProperties(themeBlocks)) themeTokens.set(k, v)
      const overrideBgDecls = allBlocks
        .filter((b) => !b.header.startsWith('@') && b.header.split(',').some((s) => {
          const ns = normSel(s)
          return ns.includes(selector) && ns.includes('.bf-list-group-hd')
        }))
        .flatMap((b) => parseCssDeclarations(b.body))
        .filter((d) => d.prop === 'background' || d.prop === 'background-color')

      const effectiveBgDecls = overrideBgDecls.length > 0 ? overrideBgDecls : baseGroupBgDecls
      assert.ok(effectiveBgDecls.length > 0, `Light theme "${selector}": .bf-list-group-hd must resolve explicit background`)
      const lastBg = effectiveBgDecls[effectiveBgDecls.length - 1]
      const resolvedBg = resolveCssVars(lastBg.value, themeTokens)
      const { luminances, hasLowAlpha, isTransparentKeyword } = extractColorLuminances(resolvedBg)
      assert.equal(isTransparentKeyword, false, `Light theme "${selector}": .bf-list-group-hd background must be solid, got "${resolvedBg}"`)
      assert.equal(hasLowAlpha, false, `Light theme "${selector}": .bf-list-group-hd background must be opaque (alpha >= 0.9), got "${resolvedBg}"`)
      assert.ok(luminances.length > 0, `Light theme "${selector}": could not resolve concrete color for "${lastBg.value}" -> "${resolvedBg}"`)
      for (const lum of luminances) {
        assert.ok(lum >= 0.55, `Light theme "${selector}": .bf-list-group-hd background "${resolvedBg}" luminance=${lum.toFixed(2)} (< 0.55)`)
      }
    }

    // Animation disabling: prefers-reduced-motion: reduce, .fleet-paused *, and [data-bf-theme="cvd"]
    const disableAnimRe = /(?:animation\s*:\s*none|animation-play-state\s*:\s*paused)/i
    const reducedMotionCoversR3 = allBlocks.some((b) => {
      if (!b.parentMedia || !/prefers-reduced-motion\s*:\s*reduce/i.test(b.parentMedia)) return false
      if (!disableAnimRe.test(b.body)) return false
      return b.header.split(',').some((raw) => {
        const s = normSel(raw)
        return s === '*' || s.includes(' *') || !BASELINE_REDUCED_MOTION_SELECTORS.has(s)
      })
    })
    assert.equal(reducedMotionCoversR3, true, '@media (prefers-reduced-motion: reduce) must disable R3 heartbeat/pulse animation (beyond baseline 4 selectors)')

    const fleetPausedDisables = parseCssBlocks(`${stylesCssCode}\n${cssCode}`).some(
      (b) => !b.header.startsWith('@') && /\.fleet-paused\b[^,{]*\*/.test(b.header) && disableAnimRe.test(b.body)
    )
    assert.equal(fleetPausedDisables, true, 'CSS must disable/pause animations under .fleet-paused *')

    const cvdDisables = allBlocks.some(
      (b) => !b.header.startsWith('@') && /data-bf-theme=["']cvd["']/i.test(normSel(b.header)) && disableAnimRe.test(b.body)
    )
    assert.equal(cvdDisables, true, 'unified-flow-stage.css [data-bf-theme="cvd"] must disable/pause heartbeat/pulse animations')
  })

  it('E.3 verifies exact 11 locale files with 100% key parity vs en.ts and proves live locale switching (en vs zh-TW) for badges, group headers & humanized schedules', async () => {
    const localeFiles = fs.readdirSync(LOCALES_DIR).filter((f) => f.endsWith('.ts')).sort()
    assert.equal(localeFiles.length, 11, `src/panel/locales/ must contain strictly 11 locale files, got ${localeFiles.length}`)
    assert.equal(SUPPORTED_LOCALES.length, 11, 'SUPPORTED_LOCALES must have 11 entries')

    const enKeys = Object.keys(MESSAGES.en).sort()
    for (const locale of SUPPORTED_LOCALES) {
      const bundle = MESSAGES[locale]
      assert.deepEqual(Object.keys(bundle).sort(), enKeys, `11-locale 100% key parity mismatch between en.ts and ${locale}.ts`)
      for (const key of enKeys) {
        const val = (bundle as unknown as Record<string, unknown>)[key]
        if (typeof val === 'string') {
          assertCleanLocalizedLabel(val, `${locale}.${key}`)
        } else if (typeof val === 'function') {
          const rendered = (val as (...args: unknown[]) => string)('Sample', 2, 3, 1)
          assert.equal(typeof rendered, 'string', `${locale}.${key}() must return a string`)
          assert.ok(rendered.trim().length > 0, `${locale}.${key}() must return non-empty string`)
        }
      }
    }

    const bots = [
      makeBot({ id: 'bot-e3-run', name: 'VegaLocale', state: 'running', runningWorkerCount: 1, workers: [makeWorker({ id: 'wk-e3-1', name: 'vega-wk', branch: 'refs/heads/feat/i18n-check' })] }),
      makeBot({ id: 'bot-e3-err', name: 'WrenLocale', state: 'error', waitingLabel: 'TLS handshake timeout' }),
      makeBot({ id: 'bot-e3-wait', name: 'XenoLocale', state: 'waiting', waitingLabel: 'Waiting on review' }),
      makeBot({ id: 'bot-e3-plan', name: 'YaraLocale', state: 'planned' })
    ]
    const kanbanData = makeKanbanData(
      { 'bot-e3-plan': makeBotData('bot-e3-plan', { plannedItems: [makeKanbanItem({ uid: 'e3-plan-1', number: 951, status: 'planned', title: 'Prepare localization audit' })] }) },
      [
        makeAutomation({ id: 'e3-auto-wh', botId: 'bot-e3-plan', name: 'Release webhook hook', kind: 'event', scheduleLabel: 'webhook:call' }),
        makeAutomation({ id: 'e3-auto-hr', botId: 'bot-e3-plan', name: 'Hourly check', kind: 'schedule', scheduleLabel: '15 * * * *' }),
        makeAutomation({ id: 'e3-auto-once', botId: 'bot-e3-plan', name: 'One-off migration', kind: 'once', scheduleLabel: 'Once 2026-12-31 18:00Z' })
      ]
    )

    const captureLocale = async (locale: LocaleCode) => {
      const harness = await mountUnifiedFlowStage({ bots, kanbanData, locale })
      try {
        const active = {
          workerAria: assertCleanLocalizedLabel(harness.host.querySelector('[data-flow-task-row="bot-e3-run:worker:wk-e3-1"] .bf-entity-badge')?.getAttribute('aria-label'), `[${locale}] worker aria-label`),
          chatAria: assertCleanLocalizedLabel(harness.host.querySelector('[data-flow-task-row="bot-e3-err:state:error"] .bf-entity-badge')?.getAttribute('aria-label'), `[${locale}] chat aria-label`),
          runHd: assertCleanLocalizedLabel(harness.host.querySelector('.bf-list-group-hd[data-group="running"]')?.textContent, `[${locale}] running header`),
          errHd: assertCleanLocalizedLabel(harness.host.querySelector('.bf-list-group-hd[data-group="error"]')?.textContent, `[${locale}] error header`),
          waitHd: assertCleanLocalizedLabel(harness.host.querySelector('.bf-list-group-hd[data-group="waiting"]')?.textContent, `[${locale}] waiting header`)
        }
        harness.clickStation('planned')
        return {
          ...active,
          itemAria: assertCleanLocalizedLabel(harness.host.querySelector('[data-flow-task-row="bot-e3-plan:item:e3-plan-1"] .bf-entity-badge')?.getAttribute('aria-label'), `[${locale}] item aria-label`),
          eventAria: assertCleanLocalizedLabel(harness.host.querySelector('[data-flow-task-row="bot-e3-plan:automation:e3-auto-wh"] .bf-entity-badge')?.getAttribute('aria-label'), `[${locale}] event aria-label`),
          schedAria: assertCleanLocalizedLabel(harness.host.querySelector('[data-flow-task-row="bot-e3-plan:automation:e3-auto-hr"] .bf-entity-badge')?.getAttribute('aria-label'), `[${locale}] schedule aria-label`),
          planHd: assertCleanLocalizedLabel(harness.host.querySelector('.bf-list-group-hd[data-group="planned_item"]')?.textContent, `[${locale}] planned_item header`),
          autoHd: assertCleanLocalizedLabel(harness.host.querySelector('.bf-list-group-hd[data-group="automation"]')?.textContent, `[${locale}] automation header`),
          whSub: assertCleanLocalizedLabel(harness.host.querySelector('[data-flow-task-row="bot-e3-plan:automation:e3-auto-wh"] .bf-t-sub')?.textContent, `[${locale}] webhook subtitle`),
          hrSub: assertCleanLocalizedLabel(harness.host.querySelector('[data-flow-task-row="bot-e3-plan:automation:e3-auto-hr"] .bf-t-sub')?.textContent, `[${locale}] hourly subtitle`),
          onceSub: assertCleanLocalizedLabel(harness.host.querySelector('[data-flow-task-row="bot-e3-plan:automation:e3-auto-once"] .bf-t-sub')?.textContent, `[${locale}] once subtitle`)
        }
      } finally {
        harness.cleanup()
      }
    }

    const enSnap = await captureLocale('en')
    const zhSnap = await captureLocale('zh-TW')
    for (const k of Object.keys(enSnap) as Array<keyof typeof enSnap>) {
      assert.notEqual(enSnap[k], zhSnap[k], `Live i18n check failed: "${k}" did not change between en and zh-TW`)
    }
  })
})
