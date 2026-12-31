import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { describe, it } from 'node:test'
import { BotFleetApp } from './panel/app.ts'
import { MESSAGES, SUPPORTED_LOCALES, type LocaleCode } from './panel/i18n.ts'
import {
  FLEET_THEMES,
  computeSummary,
  type FleetBotChatItem,
  type FleetBotChatsResponse,
  type FleetBotDetail,
  type FleetBotNode,
  type FleetGroup,
  type FleetItemDetailResponse,
  type FleetItemDetailSuccess,
  type FleetKanbanBotData,
  type FleetKanbanDataResponse,
  type FleetKanbanItem,
  type FleetNeedsYouItem,
  type FleetPeerEdge,
  type FleetRecentCompletion,
  type FleetReplyNeedsYouInput,
  type FleetReplyNeedsYouResponse,
  type FleetSnapshot,
  type FleetStateHistoryResponse,
  type FleetTheme,
  type FleetWorkerNode
} from './protocol.ts'

// ============================================================================
// B1 Independent Red-to-Green Lock Tests — Item 1226 (`ux-clicks-glass`)
// ============================================================================
// Block A: 4 pure 1-step click-reduction fixes (0 hidden gestures, 0 context menus)
//   A1. Full-row click jump + 4-tier priority + keyboard + text-selection guard +
//       planned item.chatId jump + snug origin link filter + +N holders/workers menus
//   A2. Idle standby row body 1-step opens Home chat; right side keeps ONLY Detail btn
//   A3. Single-bot list bar conditionally shows [data-flow-idle-chats="1"] -> Chats tab
//   A4. Topbar theme icon SVG (no ellipsis) + 5-theme menu; NeedsYouReplyPanel universal
//       Cmd/Ctrl+Enter + unviewed attachment dot; strict negative red lines
// Block B: Glass-Light / Glass-Dark top deck pure CSS light field (0 wallpapers/grids)
//   B1. Multi-source radial-gradient on glass-light/glass-dark deck + solid .bf-list-pane
//   B2. prefers-reduced-transparency: reduce solid fallback (#eef2f7 / #090e1a)
//   B3. Follow Light/Dark, Terminal zero repeating patterns/grids; CVD 3A pure #000000
//   B4. Global red lines (3 light themes >= 0.55 incl. .bf-list-group-hd, CSS/TS craft,
//       11-locale 100% key parity, orca-plugin.json 0 changes)
// ============================================================================

const SRC_DIR = path.dirname(new URL(import.meta.url).pathname)
const REPO_ROOT = path.resolve(SRC_DIR, '..')
const PANEL_DIR = path.join(SRC_DIR, 'panel')
const UNIFIED_STAGE_FILE = path.join(PANEL_DIR, 'unified-flow-stage.ts')
const UNIFIED_STAGE_CSS_FILE = path.join(PANEL_DIR, 'unified-flow-stage.css')
const NEEDS_YOU_REPLY_FILE = path.join(PANEL_DIR, 'needs-you-reply.ts')
const NEEDS_YOU_REPLY_CSS_FILE = path.join(PANEL_DIR, 'needs-you-reply.css')
const APP_FILE = path.join(PANEL_DIR, 'app.ts')
const MANIFEST_FILE = path.join(REPO_ROOT, 'orca-plugin.json')

const BASE_NOW = 1_798_700_000_000

const BASELINE_CAPABILITIES = [
  'workspace:read',
  'workspace:write',
  'agent:read',
  'storage:own'
] as const

const BASELINE_EVENTS = [
  'agent.status.changed',
  'workspace.created',
  'workspace.removed',
  'workspace.changed'
] as const

// ============================================================================
// Pure CSS, Source & Luminance Parsing Helpers
// ============================================================================

function stripJsComments(source: string): string {
  return source
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/(^|[^:\\])\/\/.*$/gm, '$1')
}

function stripCssComments(source: string): string {
  return source.replace(/\/\*[\s\S]*?\*\//g, '')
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
        if (header.startsWith('@')) {
          scan(body, header)
        }
      }
      i = j
    }
  }
  scan(css, null)
  return results
}

function findNonEmptyBlocksForSelector(
  css: string,
  selectorSub: string,
  options?: { topLevelOnly?: boolean; mediaMatch?: RegExp }
): CssRuleBlock[] {
  const target = normSel(selectorSub)
  return parseCssBlocks(css).filter((b) => {
    if (b.header.startsWith('@') || !b.body.replace(/\s+/g, '')) return false
    if (options?.topLevelOnly && b.parentMedia !== null) return false
    if (options?.mediaMatch && (!b.parentMedia || !options.mediaMatch.test(b.parentMedia))) {
      return false
    }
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
    if (ch === '{') {
      depth += 1
      continue
    }
    if (ch === '}') {
      depth = Math.max(0, depth - 1)
      continue
    }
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
  return raw.replace(
    /var\(\s*(--[a-z0-9_-]+)\s*(?:,\s*([^)]+))?\)/gi,
    (m, name: string, fb?: string) => {
      const val = tokenMap.get(name.toLowerCase())
      if (val !== undefined) return resolveCssVars(val, tokenMap, depth + 1)
      return fb !== undefined ? resolveCssVars(fb.trim(), tokenMap, depth + 1) : m
    }
  )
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

  const mixRe =
    /color-mix\(\s*in\s+[a-z0-9-]+\s*,\s*([^,]+?)\s+(\d+(?:\.\d+)?)%\s*,\s*([^)]+)\)/gi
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

  const rgbRe =
    /rgba?\(\s*(\d+(?:\.\d+)?)\s*[,\s]\s*(\d+(?:\.\d+)?)\s*[,\s]\s*(\d+(?:\.\d+)?)(?:\s*[,/]\s*(\d*(?:\.\d+)?))?\s*\)/gi
  let m: RegExpExecArray | null
  while ((m = rgbRe.exec(cleaned)) !== null) {
    const [r, g, b] = [Number(m[1]), Number(m[2]), Number(m[3])]
    const a = m[4] !== undefined ? Number(m[4]) : 1
    if (Number.isFinite(a) && a < 0.9) hasLowAlpha = true
    if ([r, g, b].every(Number.isFinite)) luminances.push(rgbLuminance(r, g, b))
  }

  return { luminances, hasLowAlpha, isTransparentKeyword }
}

function collectNonTestTsFiles(dir: string): string[] {
  const out: string[] = []
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name)
    if (entry.isDirectory()) {
      out.push(...collectNonTestTsFiles(full))
    } else if (
      entry.isFile() &&
      entry.name.endsWith('.ts') &&
      !entry.name.endsWith('.test.ts') &&
      !entry.name.endsWith('.d.ts')
    ) {
      out.push(full)
    }
  }
  return out.sort()
}

function kebabFromCamel(prop: string): string {
  return `data-${prop.replace(/[A-Z]/g, (ch) => `-${ch.toLowerCase()}`)}`
}

function camelFromDataAttr(attr: string): string {
  return attr.slice(5).replace(/-([a-z])/g, (_, ch: string) => ch.toUpperCase())
}

async function flushMicrotasks(turns = 12): Promise<void> {
  for (let i = 0; i < turns; i += 1) {
    await Promise.resolve()
  }
}

// ============================================================================
// Deterministic FakeDOM Harness (Zero Sleep, Full Bubbling/Keyboard/Selection)
// ============================================================================

class FakeClassList {
  private set = new Set<string>()
  private readonly onChange: () => void
  constructor(onChange: () => void) {
    this.onChange = onChange
  }
  add(...tokens: string[]): void {
    for (const t of tokens) if (t) this.set.add(t)
    this.onChange()
  }
  remove(...tokens: string[]): void {
    for (const t of tokens) this.set.delete(t)
    this.onChange()
  }
  toggle(token: string, force?: boolean): boolean {
    const next = force ?? !this.set.has(token)
    if (next) this.set.add(token)
    else this.set.delete(token)
    this.onChange()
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

class FakeElement {
  readonly tagName: string
  readonly namespaceURI: string
  id = ''
  type = ''
  name = ''
  value = ''
  placeholder = ''
  checked = false
  disabled = false
  hidden = false
  readOnly = false
  rows = 3
  maxLength = -1
  tabIndex = 0
  scrollTop = 0
  scrollHeight = 680
  clientWidth = 960
  clientHeight = 680
  offsetWidth = 960
  offsetHeight = 680
  focused = false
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
        setProperty: (k: string, v: string) => {
          this.styleProps.set(k, v)
        },
        getPropertyValue: (k: string) => this.styleProps.get(k) ?? '',
        removeProperty: (k: string) => {
          this.styleProps.delete(k)
        }
      },
      {
        get: (t, p) =>
          typeof p === 'string' && p in t
            ? (t as Record<string, unknown>)[p]
            : typeof p === 'string'
              ? (this.styleProps.get(p) ?? '')
              : '',
        set: (_t, p, v) => {
          if (typeof p === 'string') this.styleProps.set(p, String(v))
          return true
        }
      }
    )
    const attrs = this.attrs
    this.dataset = new Proxy<Record<string, string>>(
      {},
      {
        get: (_t, p) => (typeof p === 'string' ? attrs.get(kebabFromCamel(p)) : undefined),
        set: (_t, p, v) => {
          if (typeof p === 'string') attrs.set(kebabFromCamel(p), String(v))
          return true
        },
        deleteProperty: (_t, p) => {
          if (typeof p === 'string') attrs.delete(kebabFromCamel(p))
          return true
        },
        has: (_t, p) => typeof p === 'string' && attrs.has(kebabFromCamel(p)),
        ownKeys: () =>
          [...attrs.keys()].filter((k) => k.startsWith('data-')).map(camelFromDataAttr),
        getOwnPropertyDescriptor: (_t, p) =>
          typeof p === 'string' && attrs.has(kebabFromCamel(p))
            ? { enumerable: true, configurable: true, value: attrs.get(kebabFromCamel(p)) }
            : undefined
      }
    )
  }

  get isConnected(): boolean {
    return true
  }
  get parentNode(): FakeElement | null {
    return this.parentElement
  }
  get childNodes(): FakeElement[] {
    return this.children
  }
  get firstElementChild(): FakeElement | null {
    return this.children.find((c) => !c.tagName.startsWith('#')) ?? null
  }
  get offsetParent(): FakeElement | null {
    return this.hidden ? null : this
  }
  get title(): string {
    return this.attrs.get('title') ?? ''
  }
  set title(val: string) {
    if (val) this.attrs.set('title', String(val))
    else this.attrs.delete('title')
  }
  get role(): string {
    return this.attrs.get('role') ?? ''
  }
  set role(val: string) {
    if (val) this.attrs.set('role', String(val))
    else this.attrs.delete('role')
  }
  get className(): string {
    return this.classList.toArray().join(' ')
  }
  set className(val: string) {
    this.classList.setFromString(val)
    if (val) this.attrs.set('class', this.classList.toArray().join(' '))
    else this.attrs.delete('class')
  }
  get textContent(): string {
    if (this.children.length === 0) return this._text
    return this._text + this.children.map((c) => c.textContent).join('')
  }
  set textContent(val: string) {
    this._text = String(val ?? '')
    this.children = []
  }

  // Runtime XSS Red Line Traps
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
  scrollIntoView(): void {}
  setSelectionRange(): void {}

  setAttribute(k: string, v: string): void {
    const str = String(v)
    this.attrs.set(k, str)
    if (k === 'id') this.id = str
    if (k === 'class') this.classList.setFromString(str)
    if (k === 'placeholder') this.placeholder = str
    if (k === 'type') this.type = str
    if (k === 'name') this.name = str
    if (k === 'value') this.value = str
    if (k === 'hidden') this.hidden = true
    if (k === 'disabled') this.disabled = true
    if (k === 'checked') this.checked = true
    if (k === 'tabindex') this.tabIndex = Number.parseInt(str, 10) || 0
  }
  getAttribute(k: string): string | null {
    if (k === 'id' && this.id) return this.id
    if (k === 'placeholder' && this.placeholder && !this.attrs.has('placeholder')) {
      return this.placeholder
    }
    if (k === 'type' && this.type && !this.attrs.has('type')) return this.type
    return this.attrs.get(k) ?? null
  }
  hasAttribute(k: string): boolean {
    if (k === 'disabled' && this.disabled) return true
    if (k === 'hidden' && this.hidden) return true
    if (k === 'checked' && this.checked) return true
    return this.attrs.has(k)
  }
  removeAttribute(k: string): void {
    this.attrs.delete(k)
    if (k === 'class') this.classList.setFromString('')
    if (k === 'hidden') this.hidden = false
    if (k === 'disabled') this.disabled = false
    if (k === 'checked') this.checked = false
  }
  appendChild<T extends FakeElement>(child: T): T {
    if (child.tagName === '#FRAGMENT') {
      for (const grand of [...child.children]) this.appendChild(grand)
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
    const idx = this.children.indexOf(ref)
    if (idx < 0) return this.appendChild(child)
    if (child.tagName === '#FRAGMENT') {
      const items = [...child.children]
      child.children = []
      for (let i = 0; i < items.length; i += 1) {
        items[i].parentElement = this
        this.children.splice(idx + i, 0, items[i])
      }
      return child
    }
    if (child.parentElement && child.parentElement !== this) {
      child.parentElement.children = child.parentElement.children.filter((c) => c !== child)
    }
    child.parentElement = this
    this.children.splice(idx, 0, child)
    return child
  }
  replaceChild<T extends FakeElement>(newChild: FakeElement, oldChild: T): T {
    const idx = this.children.indexOf(oldChild)
    if (idx < 0) {
      this.appendChild(newChild)
      return oldChild
    }
    oldChild.parentElement = null
    newChild.parentElement = this
    this.children[idx] = newChild
    return oldChild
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
  replaceChildren(...nodes: Array<FakeElement | string>): void {
    for (const old of this.children) old.parentElement = null
    this.children = []
    this._text = ''
    this.append(...nodes)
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
    if (arr) {
      this.listeners.set(
        type,
        arr.filter((f) => f !== fn)
      )
    }
  }
  dispatchEventWithBubble(
    type: string,
    extra: Record<string, unknown> = {},
    docListeners?: Map<string, Array<(ev: unknown) => void>>
  ): { stopped: boolean; defaultPrevented: boolean } {
    let stopped = false
    let defaultPrevented = false
    const ev = {
      type,
      target: this as FakeElement,
      currentTarget: this as FakeElement,
      get defaultPrevented() {
        return defaultPrevented
      },
      preventDefault() {
        defaultPrevented = true
      },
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
    return { stopped, defaultPrevented }
  }
  dispatchClick(
    docListeners?: Map<string, Array<(ev: unknown) => void>>
  ): { stopped: boolean; defaultPrevented: boolean } {
    if (this.disabled) return { stopped: false, defaultPrevented: false }
    return this.dispatchEventWithBubble('click', {}, docListeners)
  }
  dispatchKeyDown(
    key: string,
    extra: Record<string, unknown> = {},
    docListeners?: Map<string, Array<(ev: unknown) => void>>
  ): { stopped: boolean; defaultPrevented: boolean } {
    return this.dispatchEventWithBubble(
      'keydown',
      { key, metaKey: false, ctrlKey: false, shiftKey: false, altKey: false, ...extra },
      docListeners
    )
  }
  focus(): void {
    this.focused = true
    ;(globalThis as Record<string, unknown>).__fakeActiveElement = this
  }
  blur(): void {
    this.focused = false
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
    const tokenRe =
      /#([a-zA-Z0-9_-]+)|\.([a-zA-Z0-9_-]+)|\[([a-zA-Z0-9_-]+)(?:([\^$*]?=)["']([^"']*)["'])?\]/g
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
          if (attrVal === null && !this.hasAttribute(attrName)) return false
        } else {
          if (attrVal === null) return false
          const op = m[4]
          const expected = m[5]
          if (op === '=' && attrVal !== expected) return false
          if (op === '^=' && !attrVal.startsWith(expected)) return false
          if (op === '$=' && !attrVal.endsWith(expected)) return false
          if (op === '*=' && !attrVal.includes(expected)) return false
        }
      }
    }
    return consumed.length === sel.length
  }
  matches(selector: string): boolean {
    return selector
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean)
      .some((group) => {
        const tokens = group.replace(/\s*>\s*/g, ' > ').split(/\s+/).filter(Boolean)
        const last = tokens[tokens.length - 1]
        if (!this.matchesSimple(last)) return false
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

class FakeInputElement extends FakeElement {
  constructor() {
    super('input')
  }
}

class FakeTextAreaElement extends FakeElement {
  constructor() {
    super('textarea')
  }
}

function createFakeEl(tag: string, ns?: string): FakeElement {
  const lower = tag.toLowerCase()
  if (lower === 'input') return new FakeInputElement()
  if (lower === 'textarea') return new FakeTextAreaElement()
  return new FakeElement(tag, ns)
}

// ============================================================================
// Distinct Non-Default Domain Factories
// ============================================================================

function makeGroup(overrides: Partial<FleetGroup> & { id: string; name: string }): FleetGroup {
  return { order: 0, isCustom: true, ...overrides }
}

function makeWorker(
  overrides: Partial<FleetWorkerNode> & { id: string; name: string }
): FleetWorkerNode {
  return {
    workspaceListId: `ws-${overrides.id}`,
    worktreeId: `wt-${overrides.id}`,
    path: `/work/${overrides.id}`,
    repo: 'orca/fleet-engine',
    branch: 'refs/heads/feat/ux-clicks-glass',
    agent: 'codex',
    state: 'working',
    taskTitle: `Execute ${overrides.name}`,
    terminalId: null,
    dispatchId: null,
    taskId: `task_${overrides.id}`,
    originChatId: null,
    prLink: null,
    lastActivityAt: BASE_NOW - 9_000,
    ...overrides
  }
}

function makeKanbanItem(
  overrides: Partial<FleetKanbanItem> & {
    uid: string
    status: FleetKanbanItem['status']
    title: string
  }
): FleetKanbanItem {
  return {
    number: null,
    doneMeans: null,
    question: null,
    waitText: null,
    waitAt: null,
    chatId: null,
    chatKind: 'side',
    prLink: null,
    dispatchRefs: [],
    createdAt: BASE_NOW - 90_000,
    updatedAt: BASE_NOW - 12_000,
    ...overrides
  }
}

function makeBotData(
  botId: string,
  partial: Partial<Omit<FleetKanbanBotData, 'botId'>> = {}
): FleetKanbanBotData {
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

function makeKanbanData(bots: Record<string, FleetKanbanBotData> = {}): FleetKanbanDataResponse {
  return {
    generatedAt: BASE_NOW,
    seq: 1,
    bots,
    automations: [],
    automationsStatus: 'empty'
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
    groupId: 'grp-ux',
    groupLocked: false,
    unread: false,
    needsYouCount: isNy ? Math.max(1, needsYouItems.length) : 0,
    needsYouItems,
    waitingCount: overrides.state === 'waiting' ? 1 : 0,
    plannedCount: overrides.state === 'planned' ? 1 : 0,
    inProgressCount:
      overrides.state === 'running' || overrides.state === 'running_needs_you' ? 1 : 0,
    waitingLabel: null,
    peerEdges: [],
    runningWorkerCount: 0,
    workers: [],
    lastActivityAt: BASE_NOW - 10_000,
    justFinishedAt: null,
    specialty: 'Platform Engineering',
    ...overrides
  }
}

function makeCompletion(
  overrides: Partial<FleetRecentCompletion> & {
    id: string
    botId: string
    botName: string
    summary: string
  }
): FleetRecentCompletion {
  return {
    groupId: 'grp-ux',
    completedAt: BASE_NOW - 8_000,
    chatId: `chat-${overrides.id}`,
    prLink: null,
    branch: 'feat/ux-clicks-glass',
    outcome: 'success',
    origin: 'worker',
    readAt: null,
    ...overrides
  }
}

function makeChatItem(
  overrides: Partial<FleetBotChatItem> & { id: string; title: string }
): FleetBotChatItem {
  return {
    summary: '',
    isFallbackTitle: false,
    state: 'idle',
    home: false,
    homeOf: null,
    closed: false,
    source: 'side',
    lastActivityAt: BASE_NOW - 30_000,
    ...overrides
  }
}

function makeSnapshot(params: {
  bots: FleetBotNode[]
  recentCompletions?: FleetRecentCompletion[]
  theme?: FleetTheme
  seq?: number
}): FleetSnapshot {
  return {
    seq: params.seq ?? 1,
    generatedAt: BASE_NOW,
    groups: [makeGroup({ id: 'grp-ux', name: 'UX Core', order: 0 })],
    bots: params.bots,
    recentCompletions: params.recentCompletions ?? [],
    summary: computeSummary(params.bots),
    autoBannerVisible: false,
    expandedGroupId: null,
    ownerAvatarDataUrl: null,
    theme: params.theme ?? 'follow',
    viewMode: 'deck',
    degraded: { cliUnavailable: false, walWatcherActive: true }
  }
}

function makeItemDetailSuccess(
  overrides: Partial<FleetItemDetailSuccess> & { botId: string; itemNumber: number }
): FleetItemDetailSuccess {
  return {
    ok: true,
    status: 'needs_you',
    version: 5,
    askEventId: `ask-evt-${overrides.itemNumber}`,
    mode: 'structured',
    title: `Decision #${overrides.itemNumber}`,
    context: 'Review rollout choices',
    questions: [
      {
        prompt: 'Select release path',
        multi: false,
        recommended: 0,
        options: [
          { label: 'Ship to canary', detail: '10% traffic slice first' },
          { label: 'Promote globally', detail: '100% traffic immediately' }
        ]
      }
    ],
    attachments: { imageCount: 0, fileCount: 0, htmlRefCount: 0, names: [] },
    chatId: `chat-ny-${overrides.itemNumber}`,
    pendingReply: null,
    ...overrides
  }
}

function makeBotDetail(bot: FleetBotNode): FleetBotDetail {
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
// Mounted BotFleetApp Harness
// ============================================================================

interface MountedAppHarness {
  root: FakeElement
  bodyEl: FakeElement
  docEl: FakeElement
  docListeners: Map<string, Array<(ev: unknown) => void>>
  focusBotRequests: string[]
  focusBotChatRequests: Array<{ botId: string; chatId: string; focus?: boolean }>
  focusWorkerRequests: Array<{ botId: string; workerId: string }>
  focusPeerRequests: Array<{
    helperBotId: string
    targetChatId?: string | null
    topicShort?: string | null
  }>
  focusNeedsYouRequests: Array<{ botId: string; itemUid?: string; chatId?: string | null }>
  botDetailRequests: string[]
  botChatsRequests: Array<{ botId: string; includeClosed?: boolean }>
  setThemeRequests: FleetTheme[]
  replyRequests: FleetReplyNeedsYouInput[]
  setSelectionText: (text: string | null) => void
  dispatchDocKeyDown: (key: string, extra?: Record<string, unknown>) => void
  resetJumpLogs: () => void
  cleanup: () => void
}

async function mountBotFleetApp(options: {
  snapshot: FleetSnapshot
  kanbanData?: FleetKanbanDataResponse
  botChatsByBotId?: Record<string, FleetBotChatsResponse>
  itemDetailHandler?: (input: { botId: string; itemNumber: number }) => FleetItemDetailResponse
  replyNeedsYouHandler?: (input: FleetReplyNeedsYouInput) => FleetReplyNeedsYouResponse
  locale?: LocaleCode
  width?: number
  height?: number
}): Promise<MountedAppHarness> {
  const g = globalThis as Record<string, unknown>
  const prev = {
    doc: g.document,
    win: g.window,
    raf: g.requestAnimationFrame,
    craf: g.cancelAnimationFrame,
    el: g.HTMLElement,
    inputEl: g.HTMLInputElement,
    taEl: g.HTMLTextAreaElement,
    ro: g.ResizeObserver,
    io: g.IntersectionObserver,
    gcs: g.getComputedStyle,
    orca: g.orca,
    active: g.__fakeActiveElement
  }

  const width = options.width ?? 960
  const height = options.height ?? 680
  let selectionText: string | null = ''

  const docListeners = new Map<string, Array<(ev: unknown) => void>>()
  const winListeners = new Map<string, Array<(ev: unknown) => void>>()
  const focusBotRequests: string[] = []
  const focusBotChatRequests: Array<{ botId: string; chatId: string; focus?: boolean }> = []
  const focusWorkerRequests: Array<{ botId: string; workerId: string }> = []
  const focusPeerRequests: Array<{
    helperBotId: string
    targetChatId?: string | null
    topicShort?: string | null
  }> = []
  const focusNeedsYouRequests: Array<{
    botId: string
    itemUid?: string
    chatId?: string | null
  }> = []
  const botDetailRequests: string[] = []
  const botChatsRequests: Array<{ botId: string; includeClosed?: boolean }> = []
  const setThemeRequests: FleetTheme[] = []
  const replyRequests: FleetReplyNeedsYouInput[] = []

  const docEl = new FakeElement('html')
  ;(docEl as unknown as { lang: string }).lang = options.locale ?? 'en'
  const bodyEl = new FakeElement('body')
  const root = new FakeElement('main')
  root.id = 'app'
  root.className = 'bf-shell'
  root.clientWidth = width
  root.clientHeight = height
  root.rect = { left: 0, top: 0, width, height, right: width, bottom: height, x: 0, y: 0 }
  bodyEl.appendChild(root)

  const mockGetComputedStyle = () => ({ getPropertyValue: () => '' })

  g.HTMLElement = FakeElement
  g.HTMLInputElement = FakeInputElement
  g.HTMLTextAreaElement = FakeTextAreaElement
  g.getComputedStyle = mockGetComputedStyle
  g.requestAnimationFrame = (cb: (ts: number) => void) => {
    cb(0)
    return 1
  }
  g.cancelAnimationFrame = () => {}
  g.ResizeObserver = class {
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
    innerWidth: width,
    innerHeight: height,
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
      matches: q.includes('prefers-reduced-motion'),
      addEventListener() {}
    }),
    getSelection: () => (selectionText === null ? null : { toString: () => selectionText ?? '' })
  }
  g.document = {
    documentElement: docEl,
    body: bodyEl,
    hidden: false,
    visibilityState: 'visible',
    createElement: (tag: string) => createFakeEl(tag),
    createElementNS: (ns: string, tag: string) => createFakeEl(tag, ns),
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

  const snap = structuredClone(options.snapshot)
  const kanbanPayload = options.kanbanData ?? makeKanbanData()
  const historyPayload: FleetStateHistoryResponse = {
    transitions: [],
    observedStateSinceByBotId: {},
    trackingSinceAt: BASE_NOW,
    capped: false
  }

  g.orca = {
    locale: options.locale ?? 'en',
    on() {},
    shell: { openExternal: async () => {} },
    plugin: {
      on() {},
      request: async (method: string, input?: unknown) => {
        if (method === 'fleet.connect' || method === 'fleet.snapshot') {
          return structuredClone(snap)
        }
        if (method === 'fleet.ping') return { ok: true, activePanels: 1 }
        if (method === 'fleet.getFlowSplitRatio') return { ok: true, ratio: 0.38 }
        if (method === 'fleet.setFlowSplitRatio') return { ok: true, ratio: 0.38 }
        if (method === 'fleet.stateHistory') return structuredClone(historyPayload)
        if (method === 'fleet.kanbanData') return structuredClone(kanbanPayload)
        if (method === 'fleet.setTheme') {
          const next = (input as { theme: FleetTheme }).theme
          setThemeRequests.push(next)
          return { ok: true, theme: next }
        }
        if (method === 'fleet.focusBot') {
          const botId = (input as { botId: string }).botId
          focusBotRequests.push(botId)
          return { ok: true, method: 'workspace.open' }
        }
        if (method === 'fleet.focusBotChat') {
          const req = input as { botId: string; chatId: string; focus?: boolean }
          focusBotChatRequests.push(structuredClone(req))
          return { ok: true, method: 'bot.chats.open' }
        }
        if (method === 'fleet.focusWorker') {
          const req = input as { botId: string; workerId: string }
          focusWorkerRequests.push(structuredClone(req))
          return { ok: true, method: 'worktree.activate' }
        }
        if (method === 'fleet.focusPeerCollab') {
          const req = input as {
            helperBotId: string
            targetChatId?: string | null
            topicShort?: string | null
          }
          focusPeerRequests.push(structuredClone(req))
          return { ok: true, method: 'bot.chats.open' }
        }
        if (method === 'fleet.focusNeedsYou') {
          const req = input as { botId: string; itemUid?: string; chatId?: string | null }
          focusNeedsYouRequests.push(structuredClone(req))
          return { ok: true, method: 'bot.chats.open' }
        }
        if (method === 'fleet.botDetail') {
          const botId = (input as { botId: string }).botId
          botDetailRequests.push(botId)
          const bot = snap.bots.find((b) => b.id === botId) ?? snap.bots[0]
          return makeBotDetail(bot)
        }
        if (method === 'fleet.botChats') {
          const req = input as { botId: string; includeClosed?: boolean }
          botChatsRequests.push(structuredClone(req))
          const custom = options.botChatsByBotId?.[req.botId]
          if (custom) return structuredClone(custom)
          return {
            ok: true,
            botId: req.botId,
            canCloseChats: true,
            openChats: [makeChatItem({ id: `home-${req.botId}`, title: 'Home', home: true, source: 'home' })],
            closedChats: [],
            openTotal: 1,
            closedTotal: 0,
            fetchedAt: BASE_NOW
          }
        }
        if (method === 'fleet.itemDetail') {
          const req = input as { botId: string; itemNumber: number }
          if (options.itemDetailHandler) return options.itemDetailHandler(req)
          return makeItemDetailSuccess(req)
        }
        if (method === 'fleet.replyNeedsYou') {
          const req = input as FleetReplyNeedsYouInput
          replyRequests.push(structuredClone(req))
          if (options.replyNeedsYouHandler) return options.replyNeedsYouHandler(req)
          return {
            ok: true,
            code: 'sent',
            sentAt: BASE_NOW + 500,
            requestId: `req-${req.itemNumber}`
          }
        }
        if (method === 'fleet.avatar') {
          const botId = (input as { botId: string }).botId
          return {
            botId,
            avatarKey: null,
            dataUrl: null,
            kind: 'initial',
            initials: 'BT',
            bgColor: '#0284c7'
          }
        }
        return { ok: true }
      }
    }
  }

  const app = new BotFleetApp(root as unknown as HTMLElement, { now: () => new Date(BASE_NOW) })
  app.init()
  await flushMicrotasks(16)

  const cleanup = () => {
    for (const fn of [...(winListeners.get('pagehide') ?? [])]) fn({})
    app.destroy()
    g.document = prev.doc
    g.window = prev.win
    g.requestAnimationFrame = prev.raf
    g.cancelAnimationFrame = prev.craf
    g.HTMLElement = prev.el
    g.HTMLInputElement = prev.inputEl
    g.HTMLTextAreaElement = prev.taEl
    g.ResizeObserver = prev.ro
    g.IntersectionObserver = prev.io
    g.getComputedStyle = prev.gcs
    g.orca = prev.orca
    g.__fakeActiveElement = prev.active
  }

  return {
    root,
    bodyEl,
    docEl,
    docListeners,
    focusBotRequests,
    focusBotChatRequests,
    focusWorkerRequests,
    focusPeerRequests,
    focusNeedsYouRequests,
    botDetailRequests,
    botChatsRequests,
    setThemeRequests,
    replyRequests,
    setSelectionText: (text: string | null) => {
      selectionText = text
    },
    dispatchDocKeyDown: (key: string, extra: Record<string, unknown> = {}) => {
      const ev = {
        type: 'keydown',
        key,
        metaKey: false,
        ctrlKey: false,
        shiftKey: false,
        altKey: false,
        target: bodyEl,
        preventDefault() {},
        stopPropagation() {},
        ...extra
      }
      for (const fn of [...(docListeners.get('keydown') ?? [])]) fn(ev)
    },
    resetJumpLogs: () => {
      focusBotRequests.length = 0
      focusBotChatRequests.length = 0
      focusWorkerRequests.length = 0
      focusPeerRequests.length = 0
      focusNeedsYouRequests.length = 0
    },
    cleanup
  }
}

// Helper to detect visible mini-menu item buttons without coupling to private class names
function isElementVisibleInTree(
  node: FakeElement,
  ownerTrigger?: FakeElement | null
): boolean {
  let cur: FakeElement | null = node
  while (cur) {
    if (cur.hidden) return false
    if (cur.getAttribute('aria-hidden') === 'true') return false
    if (cur.classList.contains('bf-plus-pop') && !cur.classList.contains('is-open')) return false
    if (cur.styleProps.get('display') === 'none') return false
    if (
      cur.getAttribute('role') === 'menu' &&
      ownerTrigger &&
      ownerTrigger.getAttribute('aria-expanded') === 'false'
    ) {
      return false
    }
    cur = cur.parentElement
  }
  return true
}

function findVisibleMenuItemByText(
  root: FakeElement,
  needle: string,
  ownerTrigger?: FakeElement | null
): FakeElement | null {
  const candidates = root.querySelectorAll('[role="menu"] button, [role="menuitem"]')
  return (
    candidates.find(
      (btn) => isElementVisibleInTree(btn, ownerTrigger) && btn.textContent.includes(needle)
    ) ?? null
  )
}

function hasOrthogonalRepeatingLinearGrid(cssText: string): boolean {
  const re = /repeating-linear-gradient\s*\(\s*([^,)]+)/gi
  let hasHorizontalAxis = false
  let hasVerticalAxis = false
  let m: RegExpExecArray | null
  while ((m = re.exec(cssText)) !== null) {
    const dir = m[1].trim().toLowerCase()
    if (/^(?:90deg|270deg|-90deg|to\s+(?:left|right))\b/.test(dir)) {
      hasVerticalAxis = true
    } else if (/^(?:0deg|180deg|to\s+(?:top|bottom))\b/.test(dir) || !/deg\b|^to\s+/.test(dir)) {
      hasHorizontalAxis = true
    }
  }
  return hasHorizontalAxis && hasVerticalAxis
}

function isEllipsisThreeDotSvg(svg: FakeElement): boolean {
  const circles = svg.querySelectorAll('circle')
  const nonCircles = svg.querySelectorAll('path, rect, polygon, line, polyline, ellipse')
  if (circles.length !== 3 || nonCircles.length > 0) return false
  const cys = new Set(circles.map((c) => c.getAttribute('cy')))
  return cys.size === 1
}

// ============================================================================
// Block A1: Full-Row Click Jump, Selection Guard, Planned chatId, Origin & +N Menus
// ============================================================================

describe('Block A1: Task row full-row jump, selection guard, planned chatId, origin link & +N menus', () => {
  it('A1.1 triggers 1-step primary jump from .bf-t-row (incl. child bubbling), enforces 4-tier priority, and supports Enter/Space without child-button double-fire', async () => {
    const peerP1Bot = makeBot({ id: 'bot-peer-p1', name: 'PeerOne', state: 'running' })
    const peerP2Bot = makeBot({ id: 'bot-peer-p2', name: 'CobaltPeer', state: 'running' })

    const botP1 = makeBot({
      id: 'bot-p1',
      name: 'ArgonLead',
      state: 'running',
      runningWorkerCount: 1,
      workers: [
        makeWorker({
          id: 'wk-p1-alpha',
          name: 'alpha-runner',
          dispatchId: 'ctx_p1_wk',
          branch: 'refs/heads/feat/priority-one',
          state: 'working'
        })
      ],
      peerEdges: [
        {
          peerBotId: 'bot-peer-p1',
          peerBotName: 'PeerOne',
          direction: 'outbound',
          kind: 'pending',
          sourceDispatchId: 'ctx_p1_peer',
          targetChatId: 'chat_peer_p1',
          topicShort: 'Secondary peer handoff',
          updatedAt: BASE_NOW - 6_000
        }
      ]
    })

    const botP2 = makeBot({
      id: 'bot-p2',
      name: 'BerylLead',
      state: 'waiting',
      peerEdges: [
        {
          peerBotId: 'bot-peer-p2',
          peerBotName: 'CobaltPeer',
          direction: 'outbound',
          kind: 'pending',
          sourceDispatchId: 'ctx_p2_peer',
          targetChatId: 'chat_peer_p2',
          topicShort: 'Verify schema rollback',
          updatedAt: BASE_NOW - 5_000
        }
      ]
    })

    const botP3 = makeBot({
      id: 'bot-p3',
      name: 'CedarLead',
      state: 'running'
    })

    const botP4 = makeBot({
      id: 'bot-p4',
      name: 'DuneLead',
      state: 'running'
    })

    const kanbanData = makeKanbanData({
      'bot-p1': makeBotData('bot-p1', {
        inProgressItems: [
          makeKanbanItem({
            uid: 'item-p1',
            number: 101,
            status: 'in_progress',
            title: 'Priority 1 active worker task',
            chatId: 'chat_p1_dedicated',
            dispatchRefs: ['ctx_p1_wk', 'ctx_p1_peer']
          })
        ]
      }),
      'bot-p2': makeBotData('bot-p2', {
        waitingItems: [
          makeKanbanItem({
            uid: 'item-p2',
            number: 102,
            status: 'waiting',
            title: 'Priority 2 cross-bot peer task',
            chatId: 'chat_p2_dedicated',
            waitText: 'Waiting on CobaltPeer',
            dispatchRefs: ['ctx_p2_peer']
          })
        ]
      }),
      'bot-p3': makeBotData('bot-p3', {
        inProgressItems: [
          makeKanbanItem({
            uid: 'item-p3',
            number: 103,
            status: 'in_progress',
            title: 'Priority 3 dedicated chatId task',
            chatId: 'chat_p3_dedicated_88'
          })
        ]
      }),
      'bot-p4': makeBotData('bot-p4', {
        inProgressItems: [
          makeKanbanItem({
            uid: 'item-p4',
            number: 104,
            status: 'in_progress',
            title: 'Priority 4 Home fallback task',
            chatId: null
          })
        ]
      })
    })

    const harness = await mountBotFleetApp({
      snapshot: makeSnapshot({ bots: [botP1, botP2, botP3, botP4, peerP1Bot, peerP2Bot] }),
      kanbanData,
      locale: 'en'
    })

    try {
      // Priority 1: Active Worker beats Peer, item.chatId, and Home — verify bubbling from title, badge & subtitle
      const rowP1 = harness.root.querySelector('[data-flow-task-row="bot-p1:item:item-p1"]')
      assert.ok(rowP1, 'Expected row P1 [data-flow-task-row="bot-p1:item:item-p1"]')

      rowP1.querySelector('.bf-t-name')!.dispatchClick(harness.docListeners)
      await flushMicrotasks()
      assert.deepEqual(
        harness.focusWorkerRequests,
        [{ botId: 'bot-p1', workerId: 'wk-p1-alpha' }],
        'Priority 1: clicking title inside .bf-t-row must jump to first active worker'
      )
      assert.equal(harness.focusPeerRequests.length, 0)
      assert.equal(harness.focusBotChatRequests.length, 0)
      assert.equal(harness.focusBotRequests.length, 0)

      harness.resetJumpLogs()
      rowP1.querySelector('.bf-entity-badge')!.dispatchClick(harness.docListeners)
      rowP1.querySelector('.bf-t-sub')!.dispatchClick(harness.docListeners)
      await flushMicrotasks()
      assert.equal(
        harness.focusWorkerRequests.length,
        2,
        'Clicks on .bf-entity-badge and .bf-t-sub must bubble to .bf-t-row primary jump'
      )

      // Priority 2: Cross-Bot Peer beats item.chatId and Home when 0 active workers
      harness.resetJumpLogs()
      const rowP2 = harness.root.querySelector('[data-flow-task-row="bot-p2:item:item-p2"]')
      assert.ok(rowP2, 'Expected row P2 [data-flow-task-row="bot-p2:item:item-p2"]')
      rowP2.dispatchClick(harness.docListeners)
      await flushMicrotasks()
      assert.deepEqual(
        harness.focusPeerRequests,
        [
          {
            helperBotId: 'bot-peer-p2',
            targetChatId: 'chat_peer_p2',
            topicShort: 'Verify schema rollback'
          }
        ],
        'Priority 2: clicking .bf-t-row with no worker must jump to first cross-bot peer'
      )
      assert.equal(harness.focusBotChatRequests.length, 0)
      assert.equal(harness.focusBotRequests.length, 0)

      // Priority 3: Dedicated card.item.chatId beats originBot Home
      harness.resetJumpLogs()
      const rowP3 = harness.root.querySelector('[data-flow-task-row="bot-p3:item:item-p3"]')
      assert.ok(rowP3, 'Expected row P3 [data-flow-task-row="bot-p3:item:item-p3"]')
      rowP3.dispatchClick(harness.docListeners)
      await flushMicrotasks()
      assert.deepEqual(
        harness.focusBotChatRequests,
        [{ botId: 'bot-p3', chatId: 'chat_p3_dedicated_88' }],
        'Priority 3: clicking .bf-t-row with item.chatId must jump to dedicated chat via fleet.focusBotChat'
      )
      assert.equal(harness.focusBotRequests.length, 0)

      // Priority 4: Fallback to originBot Home when no worker, peer, or item.chatId
      harness.resetJumpLogs()
      const rowP4 = harness.root.querySelector('[data-flow-task-row="bot-p4:item:item-p4"]')
      assert.ok(rowP4, 'Expected row P4 [data-flow-task-row="bot-p4:item:item-p4"]')
      rowP4.dispatchClick(harness.docListeners)
      await flushMicrotasks()
      assert.deepEqual(
        harness.focusBotRequests,
        ['bot-p4'],
        'Priority 4: clicking .bf-t-row with no worker/peer/chatId must fall back to originBot Home'
      )

      // Keyboard accessibility: Enter on row P3, Space on row P4
      harness.resetJumpLogs()
      const enterRes = rowP3.dispatchKeyDown('Enter', {}, harness.docListeners)
      await flushMicrotasks()
      assert.equal(enterRes.defaultPrevented, true, 'Enter on .bf-t-row must call preventDefault()')
      assert.deepEqual(
        harness.focusBotChatRequests,
        [{ botId: 'bot-p3', chatId: 'chat_p3_dedicated_88' }],
        'Enter key on .bf-t-row must trigger primary jump'
      )

      harness.resetJumpLogs()
      const spaceRes = rowP4.dispatchKeyDown(' ', {}, harness.docListeners)
      await flushMicrotasks()
      assert.equal(spaceRes.defaultPrevented, true, 'Space on .bf-t-row must call preventDefault()')
      assert.deepEqual(
        harness.focusBotRequests,
        ['bot-p4'],
        'Space key on .bf-t-row must trigger primary jump'
      )

      // Child <button> keydown bubbling must NOT double-trigger row jump
      harness.resetJumpLogs()
      const childBtn = rowP3.querySelector('.bf-t-ball button')
      assert.ok(childBtn, 'Expected child <button> inside .bf-t-ball of row P3')
      childBtn.dispatchKeyDown('Enter', {}, harness.docListeners)
      childBtn.dispatchKeyDown(' ', {}, harness.docListeners)
      await flushMicrotasks()
      assert.equal(
        harness.focusBotChatRequests.length + harness.focusBotRequests.length,
        0,
        'Enter/Space bubbling from child <button> inside .bf-t-row must NOT fire row-level jump'
      )
    } finally {
      harness.cleanup()
    }
  })

  it('A1.2 blocks row jump when text selection is non-empty and allows row jump when selection is empty or null', async () => {
    const botSel = makeBot({ id: 'bot-sel-guard', name: 'SelectionGuard', state: 'running' })
    const kanbanData = makeKanbanData({
      'bot-sel-guard': makeBotData('bot-sel-guard', {
        inProgressItems: [
          makeKanbanItem({
            uid: 'item-sel-99',
            number: 199,
            status: 'in_progress',
            title: 'Copy branch feat/ux-clicks-glass safely',
            chatId: 'chat_sel_guard_99'
          })
        ]
      })
    })

    const harness = await mountBotFleetApp({
      snapshot: makeSnapshot({ bots: [botSel] }),
      kanbanData,
      locale: 'en'
    })

    try {
      const row = harness.root.querySelector('[data-flow-task-row="bot-sel-guard:item:item-sel-99"]')
      assert.ok(row, 'Expected task row for selection guard test')

      // Non-empty text selection -> 0 jumps
      harness.setSelectionText('feat/ux-clicks-glass')
      row.dispatchClick(harness.docListeners)
      await flushMicrotasks()
      assert.equal(
        harness.focusBotChatRequests.length +
          harness.focusBotRequests.length +
          harness.focusWorkerRequests.length +
          harness.focusPeerRequests.length,
        0,
        'Non-empty window.getSelection() must block .bf-t-row jump (0 calls)'
      )

      // Empty string selection -> triggers jump normally
      harness.setSelectionText('')
      row.dispatchClick(harness.docListeners)
      await flushMicrotasks()
      assert.deepEqual(
        harness.focusBotChatRequests,
        [{ botId: 'bot-sel-guard', chatId: 'chat_sel_guard_99' }],
        'Empty selection string "" must allow .bf-t-row jump'
      )

      // Null selection -> triggers jump normally
      harness.resetJumpLogs()
      harness.setSelectionText(null)
      row.dispatchClick(harness.docListeners)
      await flushMicrotasks()
      assert.deepEqual(
        harness.focusBotChatRequests,
        [{ botId: 'bot-sel-guard', chatId: 'chat_sel_guard_99' }],
        'Null getSelection() return value must allow .bf-t-row jump'
      )
    } finally {
      harness.cleanup()
    }
  })

  it('A1.3 jumps directly to item.chatId on planned cards (both row click & right action button) and falls back to Home when chatId is absent', async () => {
    const botPlan = makeBot({ id: 'bot-plan-42', name: 'GarnetScheduler', state: 'planned' })
    const kanbanData = makeKanbanData({
      'bot-plan-42': makeBotData('bot-plan-42', {
        plannedItems: [
          makeKanbanItem({
            uid: 'plan-with-chat',
            number: 242,
            status: 'planned',
            title: 'Ship planned telemetry schema',
            chatId: 'chat_planned_42',
            chatKind: 'side'
          }),
          makeKanbanItem({
            uid: 'plan-no-chat',
            number: 243,
            status: 'planned',
            title: 'Review quarterly storage quota',
            chatId: null,
            chatKind: null
          })
        ]
      })
    })

    const harness = await mountBotFleetApp({
      snapshot: makeSnapshot({ bots: [botPlan] }),
      kanbanData,
      locale: 'en'
    })

    try {
      const plannedStation = harness.root.querySelector('[data-flow-wide="1"] [data-flow-station="planned"]')
      assert.ok(plannedStation, 'Expected top planned station')
      plannedStation.dispatchClick(harness.docListeners)
      await flushMicrotasks()

      const rowWithChat = harness.root.querySelector(
        '[data-flow-task-row="bot-plan-42:item:plan-with-chat"]'
      )
      assert.ok(rowWithChat, 'Expected planned row with chatId')

      // 1. Row body click -> dedicated chat_planned_42
      rowWithChat.dispatchClick(harness.docListeners)
      await flushMicrotasks()
      assert.deepEqual(
        harness.focusBotChatRequests,
        [{ botId: 'bot-plan-42', chatId: 'chat_planned_42' }],
        'Clicking planned .bf-t-row with item.chatId must jump to chat_planned_42'
      )
      assert.equal(
        harness.focusBotRequests.length,
        0,
        'Planned row with item.chatId must NOT dump user to originBot Home'
      )

      // 2. Right-side primary action button click -> ALSO dedicated chat_planned_42
      harness.resetJumpLogs()
      const rightBtnWithChat = rowWithChat.querySelector('.bf-t-ball button')
      assert.ok(rightBtnWithChat, 'Expected right-side action button on planned row')
      rightBtnWithChat.dispatchClick(harness.docListeners)
      await flushMicrotasks()
      assert.deepEqual(
        harness.focusBotChatRequests,
        [{ botId: 'bot-plan-42', chatId: 'chat_planned_42' }],
        'Clicking right-side button on planned row with item.chatId must jump to chat_planned_42'
      )
      assert.equal(harness.focusBotRequests.length, 0)

      // 3. Reverse boundary: planned card without item.chatId -> originBot Home fallback
      harness.resetJumpLogs()
      const rowNoChat = harness.root.querySelector(
        '[data-flow-task-row="bot-plan-42:item:plan-no-chat"]'
      )
      assert.ok(rowNoChat, 'Expected planned row without chatId')
      rowNoChat.dispatchClick(harness.docListeners)
      await flushMicrotasks()
      assert.deepEqual(
        harness.focusBotRequests,
        ['bot-plan-42'],
        'Planned row without item.chatId must fall back to originBot Home'
      )
      assert.equal(harness.focusBotChatRequests.length, 0)

      harness.resetJumpLogs()
      const rightBtnNoChat = rowNoChat.querySelector('.bf-t-ball button')
      assert.ok(rightBtnNoChat, 'Expected right-side action button on planned row without chatId')
      rightBtnNoChat.dispatchClick(harness.docListeners)
      await flushMicrotasks()
      assert.deepEqual(
        harness.focusBotRequests,
        ['bot-plan-42'],
        'Right-side button on planned row without item.chatId must fall back to originBot Home'
      )
    } finally {
      harness.cleanup()
    }
  })

  it('A1.4 renders snug button.bf-origin-link in .bf-t-origin that stopPropagates to scope="bot" and forbids full-width stretch in CSS', async () => {
    const botA = makeBot({ id: 'bot-orig-a', name: 'HeliosOrigin', state: 'running' })
    const botB = makeBot({ id: 'bot-orig-b', name: 'IrisOther', state: 'running' })
    const kanbanData = makeKanbanData({
      'bot-orig-a': makeBotData('bot-orig-a', {
        inProgressItems: [
          makeKanbanItem({
            uid: 'item-orig-a',
            number: 301,
            status: 'in_progress',
            title: 'Task owned by HeliosOrigin',
            chatId: 'chat_orig_a'
          })
        ]
      }),
      'bot-orig-b': makeBotData('bot-orig-b', {
        inProgressItems: [
          makeKanbanItem({
            uid: 'item-orig-b',
            number: 302,
            status: 'in_progress',
            title: 'Task owned by IrisOther',
            chatId: 'chat_orig_b'
          })
        ]
      })
    })

    const harness = await mountBotFleetApp({
      snapshot: makeSnapshot({ bots: [botA, botB] }),
      kanbanData,
      locale: 'en'
    })

    try {
      const rowA = harness.root.querySelector('[data-flow-task-row="bot-orig-a:item:item-orig-a"]')
      assert.ok(rowA, 'Expected row for bot-orig-a')
      const originLink = rowA.querySelector('.bf-t-origin button.bf-origin-link')
      assert.ok(
        originLink,
        'Expected button.bf-origin-link inside .bf-t-origin for 1-step bot scope filter'
      )
      assert.equal(originLink.tagName, 'BUTTON')
      assert.ok(
        originLink.textContent.includes('HeliosOrigin'),
        `Expected .bf-origin-link text to include "HeliosOrigin", got "${originLink.textContent}"`
      )

      const clickRes = originLink.dispatchClick(harness.docListeners)
      await flushMicrotasks()
      assert.equal(clickRes.stopped, true, 'Clicking button.bf-origin-link must call stopPropagation()')
      assert.equal(
        harness.focusBotChatRequests.length + harness.focusBotRequests.length,
        0,
        'Clicking button.bf-origin-link must NOT trigger row-level chat/home jump'
      )

      const listBar = harness.root.querySelector('[data-flow-list-bar="1"]')!
      assert.ok(
        listBar.querySelector('.bf-scope-pill')?.textContent.includes('HeliosOrigin'),
        'Clicking button.bf-origin-link must switch scope to bot "HeliosOrigin"'
      )
      assert.ok(
        listBar.querySelector('[data-flow-open-detail="bot-orig-a"]'),
        'Bot scope bar must expose [data-flow-open-detail="bot-orig-a"]'
      )
      assert.equal(
        harness.root.querySelector('[data-flow-task-row="bot-orig-b:item:item-orig-b"]'),
        null,
        'Unrelated bot-orig-b task row must be filtered out after switching to scope="bot"'
      )
    } finally {
      harness.cleanup()
    }

    // CSS guardrail: .bf-origin-link must hug text (never width: 100% or flex: 1)
    const cssCode = stripCssComments(fs.readFileSync(UNIFIED_STAGE_CSS_FILE, 'utf8'))
    const originLinkBlocks = findNonEmptyBlocksForSelector(cssCode, '.bf-origin-link')
    assert.ok(
      originLinkBlocks.length > 0,
      'unified-flow-stage.css must define .bf-origin-link styling'
    )
    const decls = originLinkBlocks.flatMap((b) => parseCssDeclarations(b.body))
    assert.equal(
      decls.some((d) => d.prop === 'width' && /\b100%\b/.test(d.value)),
      false,
      '.bf-origin-link must NOT set width: 100% (must hug text so empty cell area stays row-clickable)'
    )
    assert.equal(
      decls.some(
        (d) =>
          (d.prop === 'flex' && /^1(?:\s|$)/.test(d.value)) ||
          (d.prop === 'flex-grow' && Number(d.value) > 0)
      ),
      false,
      '.bf-origin-link must NOT set flex: 1 / flex-grow > 0'
    )
  })

  it('A1.5a turns +N overflow peer holders (>2) into clickable mini-menu with Escape/outside-close & enforces <=2 boundary', async () => {
    const peerBots = [
      makeBot({ id: 'peer-h-1', name: 'PeerAlpha', state: 'running' }),
      makeBot({ id: 'peer-h-2', name: 'PeerBeta', state: 'running' }),
      makeBot({ id: 'peer-h-3', name: 'PeerGamma', state: 'running' }),
      makeBot({ id: 'peer-h-4', name: 'PeerDelta', state: 'running' })
    ]

    const makeEdge = (idx: number, peerId: string, peerName: string, dispatchId: string): FleetPeerEdge => ({
      peerBotId: peerId,
      peerBotName: peerName,
      direction: 'outbound',
      kind: 'pending',
      sourceDispatchId: dispatchId,
      targetChatId: `chat-${peerId}-${idx}`,
      topicShort: `Collab topic ${idx}`,
      updatedAt: BASE_NOW - idx * 1_000
    })

    const botMultiH = makeBot({
      id: 'bot-multi-h',
      name: 'KestrelLead',
      state: 'running',
      peerEdges: [
        makeEdge(1, 'peer-h-1', 'PeerAlpha', 'ctx_mh_1'),
        makeEdge(2, 'peer-h-2', 'PeerBeta', 'ctx_mh_2'),
        makeEdge(3, 'peer-h-3', 'PeerGamma', 'ctx_mh_3'),
        makeEdge(4, 'peer-h-4', 'PeerDelta', 'ctx_mh_4')
      ]
    })

    const botTwoH = makeBot({
      id: 'bot-two-h',
      name: 'LarkBoundary',
      state: 'running',
      peerEdges: [
        makeEdge(11, 'peer-h-1', 'PeerAlpha', 'ctx_2h_1'),
        makeEdge(12, 'peer-h-2', 'PeerBeta', 'ctx_2h_2')
      ]
    })

    const kanbanData = makeKanbanData({
      'bot-multi-h': makeBotData('bot-multi-h', {
        inProgressItems: [
          makeKanbanItem({
            uid: 'item-mh',
            number: 401,
            status: 'in_progress',
            title: 'Four-peer coordination task',
            dispatchRefs: ['ctx_mh_1', 'ctx_mh_2', 'ctx_mh_3', 'ctx_mh_4']
          })
        ]
      }),
      'bot-two-h': makeBotData('bot-two-h', {
        inProgressItems: [
          makeKanbanItem({
            uid: 'item-2h',
            number: 402,
            status: 'in_progress',
            title: 'Two-peer boundary task',
            dispatchRefs: ['ctx_2h_1', 'ctx_2h_2']
          })
        ]
      })
    })

    const harness = await mountBotFleetApp({
      snapshot: makeSnapshot({ bots: [botMultiH, botTwoH, ...peerBots] }),
      kanbanData,
      locale: 'en'
    })

    try {
      const rowMH = harness.root.querySelector('[data-flow-task-row="bot-multi-h:item:item-mh"]')!
      assert.ok(rowMH, 'Expected multi-holder row')
      const holdersMoreBtn = rowMH.querySelector('[data-flow-holders-more="1"]')
      assert.ok(holdersMoreBtn, 'Expected clickable [data-flow-holders-more="1"] for >2 peer holders')
      assert.equal(holdersMoreBtn.tagName, 'BUTTON', '[data-flow-holders-more="1"] must be a <button>, not static <span>')
      assert.match(holdersMoreBtn.textContent, /\+2/)

      const hClick = holdersMoreBtn.dispatchClick(harness.docListeners)
      await flushMicrotasks()
      assert.equal(hClick.stopped, true, '[data-flow-holders-more="1"] click must call stopPropagation()')
      assert.equal(harness.focusPeerRequests.length + harness.focusBotRequests.length, 0)

      const gammaItem = findVisibleMenuItemByText(harness.root, 'PeerGamma', holdersMoreBtn)
      const deltaItem = findVisibleMenuItemByText(harness.root, 'PeerDelta', holdersMoreBtn)
      assert.ok(gammaItem && deltaItem, 'Holders mini-menu must list remaining holders 3..N (PeerGamma, PeerDelta)')

      deltaItem.dispatchClick(harness.docListeners)
      await flushMicrotasks()
      assert.deepEqual(
        harness.focusPeerRequests,
        [{ helperBotId: 'peer-h-4', targetChatId: 'chat-peer-h-4-4', topicShort: 'Collab topic 4' }],
        'Clicking an item in holders mini-menu must 1-step jump to that peer holder'
      )

      // Escape closes holders mini-menu
      const getHoldersBtn = () =>
        harness.root.querySelector('[data-flow-task-row="bot-multi-h:item:item-mh"] [data-flow-holders-more="1"]')!
      getHoldersBtn().dispatchClick(harness.docListeners)
      await flushMicrotasks()
      assert.ok(findVisibleMenuItemByText(harness.root, 'PeerDelta', getHoldersBtn()), 'Holders menu should reopen')
      harness.dispatchDocKeyDown('Escape')
      await flushMicrotasks()
      assert.equal(findVisibleMenuItemByText(harness.root, 'PeerDelta', getHoldersBtn()), null, 'Escape must close holders mini-menu')

      // Outside click closes holders mini-menu
      getHoldersBtn().dispatchClick(harness.docListeners)
      await flushMicrotasks()
      assert.ok(findVisibleMenuItemByText(harness.root, 'PeerDelta', getHoldersBtn()), 'Holders menu should reopen before outside click')
      harness.root.querySelector('[data-flow-list-bar="1"]')!.dispatchClick(harness.docListeners)
      await flushMicrotasks()
      assert.equal(findVisibleMenuItemByText(harness.root, 'PeerDelta', getHoldersBtn()), null, 'Outside click must close holders mini-menu')

      // Reverse boundary: <= 2 holders
      const row2H = harness.root.querySelector('[data-flow-task-row="bot-two-h:item:item-2h"]')!
      assert.ok(row2H, 'Expected 2-holder boundary row')
      assert.equal(
        row2H.querySelector('[data-flow-holders-more="1"]'),
        null,
        'Task with <= 2 peer holders must NOT render [data-flow-holders-more="1"]'
      )
    } finally {
      harness.cleanup()
    }
  })

  it('A1.5b turns multi-workers (>1) into clickable mini-menu with Escape/outside-close & enforces <=1 boundary', async () => {
    const botMultiW = makeBot({
      id: 'bot-multi-w',
      name: 'LyraLead',
      state: 'running',
      runningWorkerCount: 3,
      workers: [
        makeWorker({ id: 'wk-mw-1', name: 'WorkerOne', dispatchId: 'ctx_mw_1' }),
        makeWorker({ id: 'wk-mw-2', name: 'WorkerTwo', dispatchId: 'ctx_mw_2' }),
        makeWorker({ id: 'wk-mw-3', name: 'WorkerThree', dispatchId: 'ctx_mw_3' })
      ]
    })

    const botOneW = makeBot({
      id: 'bot-one-w',
      name: 'MicaBoundary',
      state: 'running',
      runningWorkerCount: 1,
      workers: [makeWorker({ id: 'wk-1w-1', name: 'SoloWorker', dispatchId: 'ctx_1w_1' })]
    })

    const kanbanData = makeKanbanData({
      'bot-multi-w': makeBotData('bot-multi-w', {
        inProgressItems: [
          makeKanbanItem({
            uid: 'item-mw',
            number: 403,
            status: 'in_progress',
            title: 'Three-worker parallel build',
            dispatchRefs: ['ctx_mw_1', 'ctx_mw_2', 'ctx_mw_3']
          })
        ]
      }),
      'bot-one-w': makeBotData('bot-one-w', {
        inProgressItems: [
          makeKanbanItem({
            uid: 'item-1w',
            number: 404,
            status: 'in_progress',
            title: 'Single-worker boundary task',
            dispatchRefs: ['ctx_1w_1']
          })
        ]
      })
    })

    const harness = await mountBotFleetApp({
      snapshot: makeSnapshot({ bots: [botMultiW, botOneW] }),
      kanbanData,
      locale: 'en'
    })

    try {
      const rowMW = harness.root.querySelector('[data-flow-task-row="bot-multi-w:item:item-mw"]')!
      assert.ok(rowMW, 'Expected multi-worker row')
      const workersMoreBtn = rowMW.querySelector('[data-flow-workers-more="1"]')
      assert.ok(workersMoreBtn, 'Expected clickable [data-flow-workers-more="1"] for workers.length > 1')
      assert.equal(workersMoreBtn.tagName, 'BUTTON', '[data-flow-workers-more="1"] must be a <button>, not static <span>')
      assert.match(workersMoreBtn.textContent, /\+2/)

      const wClick = workersMoreBtn.dispatchClick(harness.docListeners)
      await flushMicrotasks()
      assert.equal(wClick.stopped, true, '[data-flow-workers-more="1"] click must call stopPropagation()')
      assert.equal(harness.focusWorkerRequests.length + harness.focusBotRequests.length, 0)

      const wkTwoItem = findVisibleMenuItemByText(harness.root, 'WorkerTwo', workersMoreBtn)
      const wkThreeItem = findVisibleMenuItemByText(harness.root, 'WorkerThree', workersMoreBtn)
      assert.ok(wkTwoItem && wkThreeItem, 'Workers mini-menu must list remaining workers 2..N (WorkerTwo, WorkerThree)')

      wkThreeItem.dispatchClick(harness.docListeners)
      await flushMicrotasks()
      assert.deepEqual(
        harness.focusWorkerRequests,
        [{ botId: 'bot-multi-w', workerId: 'wk-mw-3' }],
        'Clicking an item in workers mini-menu must 1-step jump to that worker'
      )

      // Escape closes workers mini-menu
      const getWorkersBtn = () =>
        harness.root.querySelector('[data-flow-task-row="bot-multi-w:item:item-mw"] [data-flow-workers-more="1"]')!
      getWorkersBtn().dispatchClick(harness.docListeners)
      await flushMicrotasks()
      assert.ok(findVisibleMenuItemByText(harness.root, 'WorkerThree', getWorkersBtn()), 'Workers menu should reopen')
      harness.dispatchDocKeyDown('Escape')
      await flushMicrotasks()
      assert.equal(findVisibleMenuItemByText(harness.root, 'WorkerThree', getWorkersBtn()), null, 'Escape must close workers mini-menu')

      // Outside click closes workers mini-menu
      getWorkersBtn().dispatchClick(harness.docListeners)
      await flushMicrotasks()
      assert.ok(findVisibleMenuItemByText(harness.root, 'WorkerThree', getWorkersBtn()), 'Workers menu should reopen before outside click')
      harness.root.querySelector('[data-flow-list-bar="1"]')!.dispatchClick(harness.docListeners)
      await flushMicrotasks()
      assert.equal(findVisibleMenuItemByText(harness.root, 'WorkerThree', getWorkersBtn()), null, 'Outside click must close workers mini-menu')

      // Reverse boundary: <= 1 worker
      const row1W = harness.root.querySelector('[data-flow-task-row="bot-one-w:item:item-1w"]')!
      assert.ok(row1W, 'Expected 1-worker boundary row')
      assert.equal(
        row1W.querySelector('[data-flow-workers-more="1"]'),
        null,
        'Task with <= 1 worker must NOT render [data-flow-workers-more="1"]'
      )
    } finally {
      harness.cleanup()
    }
  })
})

// ============================================================================
// Block A2: Idle Standby Row 1-Step Direct Home Chat & Single Detail Button
// ============================================================================

describe('Block A2: Idle standby row body 1-step opens Home chat with single Detail button', () => {
  it('A2.1 clicks standby row body to directly focusBot (no empty bot scope), keeps strictly 1 Detail button, and removes duplicate Chat button', async () => {
    const idleAlpha = makeBot({ id: 'bot-idle-alpha', name: 'NyxStandby', state: 'idle' })
    const idleBeta = makeBot({ id: 'bot-idle-beta', name: 'OrionStandby', state: 'idle' })

    const harness = await mountBotFleetApp({
      snapshot: makeSnapshot({ bots: [idleAlpha, idleBeta] }),
      locale: 'en'
    })

    try {
      const idleStation = harness.root.querySelector('[data-flow-wide="1"] [data-flow-station="idle"]')
      assert.ok(idleStation, 'Expected top idle station')
      idleStation.dispatchClick(harness.docListeners)
      await flushMicrotasks()

      const alphaRow = harness.root.querySelector('[data-flow-idle-bot="bot-idle-alpha"]')
      assert.ok(alphaRow, 'Expected standby row [data-flow-idle-bot="bot-idle-alpha"]')

      // Right side keeps ONLY Detail button; zero duplicate Chat button
      const rowButtons = alphaRow.querySelectorAll('button')
      assert.equal(
        rowButtons.length,
        1,
        `Standby row must keep strictly 1 button (Detail only), found ${rowButtons.length}`
      )
      assert.equal(
        alphaRow.querySelector('[data-flow-open-chat]'),
        null,
        'Standby row must NOT render redundant [data-flow-open-chat] button'
      )
      const detailBtn = alphaRow.querySelector('[data-flow-open-detail="bot-idle-alpha"]')
      assert.ok(detailBtn, 'Standby row must keep [data-flow-open-detail="bot-idle-alpha"]')

      // Clicking standby row body 1-step calls focusBot and stays in idle list (never switches to empty bot scope)
      alphaRow.querySelector('.bf-t-name')!.dispatchClick(harness.docListeners)
      await flushMicrotasks()
      assert.deepEqual(
        harness.focusBotRequests,
        ['bot-idle-alpha'],
        'Clicking standby row body must 1-step call fleet.focusBot for bot-idle-alpha'
      )
      assert.ok(
        harness.root.querySelector('[data-flow-idle-bot="bot-idle-alpha"]'),
        'Clicking standby row must NOT switch into empty scope="bot" list'
      )
      assert.equal(
        harness.root.querySelector('[data-flow-list-bar="1"] [data-flow-open-detail="bot-idle-alpha"]'),
        null,
        'List bar must NOT switch to bot-scoped header after clicking standby row'
      )

      // Keyboard Enter on standby row also opens Home chat directly
      harness.resetJumpLogs()
      alphaRow.dispatchKeyDown('Enter', {}, harness.docListeners)
      await flushMicrotasks()
      assert.deepEqual(
        harness.focusBotRequests,
        ['bot-idle-alpha'],
        'Enter on standby row must 1-step call fleet.focusBot'
      )

      // Clicking Detail button stops propagation: opens detail ONLY, 0 focusBot calls
      harness.resetJumpLogs()
      const detClick = detailBtn.dispatchClick(harness.docListeners)
      await flushMicrotasks()
      assert.equal(detClick.stopped, true, 'Detail button in standby row must call stopPropagation()')
      assert.equal(
        harness.focusBotRequests.length,
        0,
        'Clicking Detail button in standby row must NOT trigger fleet.focusBot'
      )
      assert.deepEqual(
        harness.botDetailRequests,
        ['bot-idle-alpha'],
        'Clicking Detail button in standby row must invoke fleet.botDetail'
      )
    } finally {
      harness.cleanup()
    }
  })
})

// ============================================================================
// Block A3: Single-Bot List Bar Conditional "Idle Chats N" -> Chats Tab
// ============================================================================

describe('Block A3: Single-bot list bar conditional idle chats chip -> direct Chats tab', () => {
  it('A3.1 renders [data-flow-idle-chats="1"] with count 3 only in scope="bot" when N=3, opens detail on Chats tab, and hides for N=0 or scope="all"', async () => {
    const botWithIdle3 = makeBot({
      id: 'bot-chats-3',
      name: 'VegaThreeIdle',
      state: 'running',
      openChatsCount: 4
    })
    const botWithIdle0 = makeBot({
      id: 'bot-chats-0',
      name: 'SiriusZeroIdle',
      state: 'running',
      openChatsCount: 1
    })

    const botChatsByBotId: Record<string, FleetBotChatsResponse> = {
      'bot-chats-3': {
        ok: true,
        botId: 'bot-chats-3',
        canCloseChats: true,
        openChats: [
          makeChatItem({ id: 'c3-home', title: 'Home', home: true, source: 'home', state: 'idle' }),
          makeChatItem({ id: 'c3-idle-1', title: 'Old PR #101', home: false, state: 'idle' }),
          makeChatItem({ id: 'c3-idle-2', title: 'Old PR #102', home: false, state: 'idle' }),
          makeChatItem({ id: 'c3-idle-3', title: 'Old PR #103', home: false, state: 'idle' })
        ],
        closedChats: [],
        openTotal: 4,
        closedTotal: 0,
        fetchedAt: BASE_NOW
      },
      'bot-chats-0': {
        ok: true,
        botId: 'bot-chats-0',
        canCloseChats: true,
        openChats: [
          makeChatItem({ id: 'c0-home', title: 'Home', home: true, source: 'home', state: 'idle' })
        ],
        closedChats: [],
        openTotal: 1,
        closedTotal: 0,
        fetchedAt: BASE_NOW
      }
    }

    const harness = await mountBotFleetApp({
      snapshot: makeSnapshot({ bots: [botWithIdle3, botWithIdle0] }),
      botChatsByBotId,
      locale: 'en'
    })

    try {
      // 1. scope === 'all' -> [data-flow-idle-chats="1"] MUST NOT render
      assert.equal(
        harness.root.querySelector('[data-flow-idle-chats="1"]'),
        null,
        'scope="all" must NOT render [data-flow-idle-chats="1"]'
      )

      // 2. Switch to scope === 'bot' for bot-chats-0 (N = 0) -> MUST NOT render
      const tok0 = harness.root.querySelector('[data-flow-wide="1"] [data-flow-bot-id="bot-chats-0"]')
      assert.ok(tok0, 'Expected top token for bot-chats-0')
      tok0.dispatchClick(harness.docListeners)
      await flushMicrotasks()
      assert.equal(
        harness.root.querySelector('[data-flow-list-bar="1"] [data-flow-idle-chats="1"]'),
        null,
        'scope="bot" with 0 idle closable chats must NOT render [data-flow-idle-chats="1"]'
      )

      // 3. Switch to scope === 'bot' for bot-chats-3 (N = 3) -> MUST render beside Detail button with count 3
      const tok3 = harness.root.querySelector('[data-flow-wide="1"] [data-flow-bot-id="bot-chats-3"]')
      assert.ok(tok3, 'Expected top token for bot-chats-3')
      tok3.dispatchClick(harness.docListeners)
      await flushMicrotasks()

      const listBar = harness.root.querySelector('[data-flow-list-bar="1"]')!
      const idleChatsBtn = listBar.querySelector('[data-flow-idle-chats="1"]')
      assert.ok(
        idleChatsBtn,
        'scope="bot" with 3 idle chats must render [data-flow-idle-chats="1"] in .bf-list-bar'
      )
      assert.match(
        idleChatsBtn.textContent,
        /(?<!\d)3(?!\d)/,
        `[data-flow-idle-chats="1"] must include count 3, got "${idleChatsBtn.textContent}"`
      )
      assert.ok(
        idleChatsBtn.parentElement?.querySelector('[data-flow-open-detail="bot-chats-3"]'),
        '[data-flow-idle-chats="1"] must render alongside [data-flow-open-detail="bot-chats-3"]'
      )

      // Clicking [data-flow-idle-chats="1"] 1-step opens detail modal directly on initialTab: 'chats'
      idleChatsBtn.dispatchClick(harness.docListeners)
      await flushMicrotasks()
      assert.ok(
        harness.botDetailRequests.includes('bot-chats-3'),
        'Clicking [data-flow-idle-chats="1"] must open detail for bot-chats-3'
      )
      const chatsTab = harness.root.querySelector('[data-detail-tab="chats"]')
      const tasksTab = harness.root.querySelector('[data-detail-tab="tasks"]')
      assert.ok(chatsTab && tasksTab, 'Detail modal must render tasks & chats tabs')
      assert.equal(
        chatsTab.getAttribute('aria-selected'),
        'true',
        'Clicking [data-flow-idle-chats="1"] must open detail with { initialTab: "chats" } selected'
      )
      assert.equal(
        tasksTab.getAttribute('aria-selected'),
        'false',
        'Tasks tab must NOT be selected when opened via [data-flow-idle-chats="1"]'
      )
    } finally {
      harness.cleanup()
    }
  })
})

// ============================================================================
// Block A4: Topbar Theme Icon, NeedsYouReplyPanel Keyboard/Dot & Negative Red Lines
// ============================================================================

describe('Block A4: Topbar explicit theme icon, NeedsYouReplyPanel keyboard/dot & strict negative red lines', () => {
  it('A4.1 keeps strictly 2 topbar-right buttons, replaces ellipsis with explicit theme <svg> icon & localized aria-label/title, and opens 5-theme switcher', async () => {
    const bot = makeBot({ id: 'bot-top-1', name: 'PolarisTop', state: 'running' })
    const harness = await mountBotFleetApp({
      snapshot: makeSnapshot({ bots: [bot], theme: 'follow' }),
      locale: 'en'
    })

    try {
      const topbarRight = harness.root.querySelector('.bf-topbar-right')
      assert.ok(topbarRight, 'Expected .bf-topbar-right')
      const buttons = topbarRight.querySelectorAll('button')
      assert.equal(buttons.length, 2, '.bf-topbar-right must strictly contain 2 buttons (Search + Theme)')

      const themeBtn = buttons.find((b) => b.getAttribute('data-search-toggle') !== '1')
      assert.ok(themeBtn, 'Expected second topbar-right button for theme menu')

      // Must NOT be ellipsis text
      const trimmedText = themeBtn.textContent.trim()
      assert.equal(
        trimmedText === '⋯' || trimmedText === '...' || trimmedText.includes('⋯') || trimmedText.includes('...'),
        false,
        `Topbar theme button must replace ellipsis "⋯"/"..." with an explicit theme icon, got text "${trimmedText}"`
      )

      // Must render explicit non-ellipsis inline <svg>
      const svg = themeBtn.querySelector('svg')
      assert.ok(svg, 'Topbar theme button must render an inline <svg> theme icon')
      assert.equal(
        isEllipsisThreeDotSvg(svg),
        false,
        'Topbar theme button <svg> must be an explicit theme icon, not a 3-dot ellipsis'
      )

      // Non-empty localized aria-label & title containing current theme name
      const ariaLabel = (themeBtn.getAttribute('aria-label') ?? '').trim()
      const title = (themeBtn.getAttribute('title') ?? themeBtn.title ?? '').trim()
      assert.ok(ariaLabel.length > 0 && !/\b(?:undefined|null)\b/.test(ariaLabel), 'Theme button needs non-empty localized aria-label')
      assert.ok(
        title.includes(MESSAGES.en.themeFollow),
        `Theme button title must include active theme name "${MESSAGES.en.themeFollow}", got "${title}"`
      )

      // Clicking opens 5-theme flat menu & switching updates active theme + button title
      themeBtn.dispatchClick(harness.docListeners)
      await flushMicrotasks()
      for (const themeId of FLEET_THEMES) {
        assert.ok(
          harness.root.querySelector(`[data-theme-option="${themeId}"]`),
          `Theme menu must list option [data-theme-option="${themeId}"]`
        )
      }

      harness.root.querySelector('[data-theme-option="glass-dark"]')!.dispatchClick(harness.docListeners)
      await flushMicrotasks()
      assert.equal(harness.docEl.getAttribute('data-bf-theme'), 'glass-dark')
      assert.deepEqual(harness.setThemeRequests, ['glass-dark'])

      const updatedThemeBtn = harness.root
        .querySelector('.bf-topbar-right')!
        .querySelectorAll('button')
        .find((b) => b.getAttribute('data-search-toggle') !== '1')!
      const updatedTitle = (updatedThemeBtn.getAttribute('title') ?? updatedThemeBtn.title ?? '').trim()
      assert.ok(
        updatedTitle.includes(MESSAGES.en.themeGlassDark),
        `Updated theme button title must include "${MESSAGES.en.themeGlassDark}", got "${updatedTitle}"`
      )
    } finally {
      harness.cleanup()
    }
  })

  it('A4.2a preserves 2-step anti-misclick, supports universal Meta+Enter & Ctrl+Enter submit, and blocks plain Enter or incomplete/empty selections', async () => {
    const nyBot = makeBot({
      id: 'bot-ny-kb',
      name: 'RigelReview',
      state: 'needs_you',
      needsYouItems: [
        makeNeedsYouItem({ uid: 'ny-kb-501', number: 501, title: 'Approve Meta+Enter ship' }),
        makeNeedsYouItem({ uid: 'ny-kb-502', number: 502, title: 'Approve Ctrl+Enter ship' }),
        makeNeedsYouItem({ uid: 'ny-kb-504', number: 504, title: 'Incomplete multi-question check' })
      ]
    })

    const harness = await mountBotFleetApp({
      snapshot: makeSnapshot({ bots: [nyBot] }),
      itemDetailHandler: ({ botId, itemNumber }) => {
        if (itemNumber === 504) {
          return makeItemDetailSuccess({
            botId,
            itemNumber,
            questions: [
              {
                prompt: 'Pick region',
                multi: false,
                recommended: null,
                options: [
                  { label: 'US-East', detail: '' },
                  { label: 'EU-Central', detail: '' }
                ]
              },
              {
                prompt: 'Pick window',
                multi: false,
                recommended: null,
                options: [
                  { label: 'Now', detail: '' },
                  { label: 'Midnight', detail: '' }
                ]
              }
            ]
          })
        }
        return makeItemDetailSuccess({ botId, itemNumber })
      },
      locale: 'en'
    })

    try {
      const panel501 = harness.root.querySelector('[data-ny-reply-panel="501"]')!
      const panel502 = harness.root.querySelector('[data-ny-reply-panel="502"]')!
      const panel504 = harness.root.querySelector('[data-ny-reply-panel="504"]')!
      assert.ok(panel501 && panel502 && panel504, 'Expected all 3 inline NeedsYouReplyPanel instances')

      // 1. Negative guardrail: Meta+Enter and Ctrl+Enter when NO option is selected -> 0 submits
      const opt501First = panel501.querySelector('[data-ny-opt-q="0"][data-ny-opt-idx="0"]')!
      opt501First.dispatchKeyDown('Enter', { metaKey: true }, harness.docListeners)
      opt501First.dispatchKeyDown('Enter', { ctrlKey: true }, harness.docListeners)
      await flushMicrotasks()
      assert.equal(harness.replyRequests.length, 0, 'Cmd/Ctrl+Enter with 0 selections must NOT submit')

      // 2. Negative guardrail: multi-question with Q2 still unanswered -> 0 submits
      const opt504Q1 = panel504.querySelector('[data-ny-opt-q="0"][data-ny-opt-idx="0"]')!
      opt504Q1.dispatchClick(harness.docListeners)
      await flushMicrotasks()
      opt504Q1.dispatchKeyDown('Enter', { metaKey: true }, harness.docListeners)
      opt504Q1.dispatchKeyDown('Enter', { ctrlKey: true }, harness.docListeners)
      await flushMicrotasks()
      assert.equal(
        harness.replyRequests.length,
        0,
        'Cmd/Ctrl+Enter when required question Q2 is unanswered must NOT submit'
      )

      // 3. 2-step anti-misclick: single click selects option only, 0 submits
      const opt501Second = panel501.querySelector('[data-ny-opt-q="0"][data-ny-opt-idx="1"]')!
      opt501Second.dispatchClick(harness.docListeners)
      await flushMicrotasks()
      assert.equal(opt501Second.getAttribute('aria-checked'), 'true')
      assert.equal(harness.replyRequests.length, 0, 'Single-clicking an option must NOT auto-submit')

      // 4. Negative guardrail: plain Enter (no Meta/Ctrl) with option selected -> 0 submits
      opt501Second.dispatchKeyDown('Enter', { metaKey: false, ctrlKey: false }, harness.docListeners)
      await flushMicrotasks()
      assert.equal(harness.replyRequests.length, 0, 'Plain Enter without Meta/Ctrl modifier must NOT submit')

      // 5. Positive Meta+Enter (macOS Cmd+Enter) submits selected answer without opening textarea
      opt501Second.dispatchKeyDown('Enter', { metaKey: true, ctrlKey: false }, harness.docListeners)
      await flushMicrotasks()
      assert.equal(harness.replyRequests.length, 1, 'Meta+Enter must submit selected structured answer')
      assert.equal(harness.replyRequests[0].itemNumber, 501)
      assert.deepEqual(harness.replyRequests[0].answers, [{ questionIndex: 0, optionIndices: [1] }])

      // 6. Positive Ctrl+Enter (Win/Linux) submits selected answer on panel 502
      const opt502First = panel502.querySelector('[data-ny-opt-q="0"][data-ny-opt-idx="0"]')!
      opt502First.dispatchClick(harness.docListeners)
      await flushMicrotasks()
      opt502First.dispatchKeyDown('Enter', { ctrlKey: true, metaKey: false }, harness.docListeners)
      await flushMicrotasks()
      assert.equal(harness.replyRequests.length, 2, 'Ctrl+Enter must submit selected structured answer')
      assert.equal(harness.replyRequests[1].itemNumber, 502)
      assert.deepEqual(harness.replyRequests[1].answers, [{ questionIndex: 0, optionIndices: [0] }])
    } finally {
      harness.cleanup()
    }
  })

  it('A4.2b renders a visual unread dot on unviewed attachment capsule and removes/hides it after viewing', async () => {
    const nyBot = makeBot({
      id: 'bot-ny-att',
      name: 'SpicaAttachments',
      state: 'needs_you',
      needsYouItems: [
        makeNeedsYouItem({ uid: 'ny-att-503', number: 503, title: 'Inspect attached diff' })
      ]
    })

    const harness = await mountBotFleetApp({
      snapshot: makeSnapshot({ bots: [nyBot] }),
      itemDetailHandler: ({ botId, itemNumber }) =>
        makeItemDetailSuccess({
          botId,
          itemNumber,
          attachments: { imageCount: 1, fileCount: 1, htmlRefCount: 0, names: ['before.png', 'diff.html'] }
        }),
      locale: 'en'
    })

    try {
      const panel503 = harness.root.querySelector('[data-ny-reply-panel="503"]')!
      assert.ok(panel503, 'Expected NeedsYouReplyPanel for item 503')

      const attBtnBefore = panel503.querySelector('[data-ny-attachment-jump="1"]')!
      assert.ok(attBtnBefore, 'Expected attachment capsule [data-ny-attachment-jump="1"]')
      assert.equal(attBtnBefore.classList.contains('is-viewed'), false)

      const hasDomUnreadDot = (btn: FakeElement): boolean =>
        btn.children.some(
          (ch) =>
            !ch.hidden &&
            !ch.tagName.startsWith('#') &&
            !ch.classList.contains('bf-ny-att-svg') &&
            !ch.classList.contains('bf-ny-att-label')
        )

      const nyCss = stripCssComments(fs.readFileSync(NEEDS_YOU_REPLY_CSS_FILE, 'utf8'))
      const cssHasPseudoDotForUnviewed = parseCssBlocks(nyCss).some(
        (b) =>
          !b.header.startsWith('@') &&
          b.body.replace(/\s+/g, '').length > 0 &&
          /\.bf-ny-att-capsule(?::not\(\.is-viewed\))?::(?:before|after)/i.test(b.header) &&
          !/\.bf-ny-att-capsule\.is-viewed::(?:before|after)/i.test(b.header)
      )

      const domDotBefore = hasDomUnreadDot(attBtnBefore)
      assert.equal(
        domDotBefore || cssHasPseudoDotForUnviewed,
        true,
        'Unviewed attachment capsule must render a visible unread dot indicator (DOM dot element or unviewed CSS pseudo-element)'
      )

      // Click attachment capsule to view -> enters is-viewed and dot disappears
      attBtnBefore.dispatchClick(harness.docListeners)
      await flushMicrotasks()
      const attBtnAfter = panel503.querySelector('[data-ny-attachment-jump="1"]')!
      assert.equal(attBtnAfter.classList.contains('is-viewed'), true, 'Attachment capsule must gain .is-viewed after clicking')

      if (domDotBefore) {
        assert.equal(
          hasDomUnreadDot(attBtnAfter),
          false,
          'Unviewed attachment dot element must disappear once attachment is viewed'
        )
      } else {
        const hidesViewedPseudo = parseCssBlocks(nyCss).some(
          (b) =>
            !b.header.startsWith('@') &&
            (/\.bf-ny-att-capsule:not\(\.is-viewed\)::(?:before|after)/i.test(b.header) ||
              (/\.bf-ny-att-capsule\.is-viewed::(?:before|after)/i.test(b.header) &&
                /(?:display\s*:\s*none|content\s*:\s*none|opacity\s*:\s*0)/i.test(b.body)))
        )
        assert.equal(
          hidesViewedPseudo,
          true,
          'CSS pseudo-element unread dot must hide when .bf-ny-att-capsule has .is-viewed'
        )
      }
    } finally {
      harness.cleanup()
    }
  })

  it('A4.3 enforces strict negative red lines: 0 custom contextmenu, 0 Alt+Click avatar secret, 0 Shift+Click theme secret, and 0 Done hover ghost check button', async () => {
    const prodFiles = collectNonTestTsFiles(SRC_DIR)
    assert.ok(prodFiles.length > 0, 'Expected production TS files under src/')

    for (const file of prodFiles) {
      const rel = path.relative(REPO_ROOT, file)
      const code = stripJsComments(fs.readFileSync(file, 'utf8'))
      assert.equal(
        /\bcontextmenu\b|\bonContextMenu\b/i.test(code),
        false,
        `Negative Red Line: 0 custom contextmenu / onContextMenu in ${rel}`
      )
      assert.equal(
        /\.altKey\b/.test(code),
        false,
        `Negative Red Line: 0 Alt+Click secret gesture (.altKey) in ${rel}`
      )
    }

    // 0 Shift+Click theme switch secret in app.ts / unified-flow-stage.ts
    const appCode = stripJsComments(fs.readFileSync(APP_FILE, 'utf8'))
    const stageCode = stripJsComments(fs.readFileSync(UNIFIED_STAGE_FILE, 'utf8'))
    const stageCss = stripCssComments(fs.readFileSync(UNIFIED_STAGE_CSS_FILE, 'utf8'))
    assert.equal(/\.shiftKey\b/.test(appCode), false, 'Negative Red Line: 0 Shift+Click theme shortcut in app.ts')
    assert.equal(/\.shiftKey\b/.test(stageCode), false, 'Negative Red Line: 0 Shift+Click gesture in unified-flow-stage.ts')

    // 0 Done hover ghost ✓ mark-read button in source/CSS & rendered DOM
    const ghostDoneRe = /bf-done-read-btn|bf-done-check-btn|bf-done-ghost|data-flow-done-read|data-mark-done-read/i
    assert.equal(ghostDoneRe.test(stageCode), false, 'Negative Red Line: 0 Done hover ghost ✓ button in unified-flow-stage.ts')
    assert.equal(ghostDoneRe.test(stageCss), false, 'Negative Red Line: 0 Done hover ghost ✓ button styles in unified-flow-stage.css')

    const doneBot = makeBot({ id: 'bot-done-clean', name: 'CleanDone', state: 'idle' })
    const completions = [
      makeCompletion({
        id: 'comp-ghost-unread',
        botId: 'bot-done-clean',
        botName: 'CleanDone',
        summary: 'Shipped clean done row',
        readAt: null
      }),
      makeCompletion({
        id: 'comp-ghost-read',
        botId: 'bot-done-clean',
        botName: 'CleanDone',
        summary: 'Previously read done row',
        readAt: BASE_NOW - 4_000
      })
    ]

    const harness = await mountBotFleetApp({
      snapshot: makeSnapshot({ bots: [doneBot], recentCompletions: completions }),
      locale: 'en'
    })

    try {
      harness.root.querySelector('[data-flow-wide="1"] [data-flow-station="done"]')!.dispatchClick(harness.docListeners)
      await flushMicrotasks()

      const doneRows = harness.root.querySelectorAll('[data-flow-done-row]')
      assert.equal(doneRows.length, 2, 'Expected 2 rendered Done rows')
      for (const row of doneRows) {
        assert.equal(
          row.querySelectorAll('button').length,
          0,
          `Done row ${row.getAttribute('data-flow-done-row')} must contain 0 ghost hover ✓ buttons`
        )
      }
    } finally {
      harness.cleanup()
    }
  })
})

// ============================================================================
// Block B: Glass-Light / Glass-Dark Pure CSS Light Field & Global Red Lines
// ============================================================================

describe('Block B: Glass light field, reduced-transparency solid fallback, zero patterns & global red lines', () => {
  it('B1.1 defines multi-source radial-gradient (>=2) on glass-light & glass-dark --uf-deck-chassis while keeping .bf-list-pane 100% solid var(--uf-l1)', () => {
    const cssCode = stripCssComments(fs.readFileSync(UNIFIED_STAGE_CSS_FILE, 'utf8'))

    for (const themeSel of ['html[data-bf-theme="glass-light"]', 'html[data-bf-theme="glass-dark"]']) {
      const blocks = findNonEmptyBlocksForSelector(cssCode, themeSel, { topLevelOnly: true })
      assert.ok(blocks.length > 0, `Expected top-level theme block for ${themeSel}`)
      const props = extractCssCustomProperties(blocks)
      const chassis = props.get('--uf-deck-chassis') ?? ''
      const radialMatches = chassis.match(/radial-gradient\s*\(/gi) ?? []
      assert.ok(
        radialMatches.length >= 2,
        `${themeSel} --uf-deck-chassis must include >= 2 radial-gradient() light sources, found ${radialMatches.length} in "${chassis}"`
      )

      const l1 = props.get('--uf-l1') ?? ''
      assert.ok(l1.length > 0, `${themeSel} must declare solid --uf-l1`)
      assert.equal(/gradient|rgba|transparent|url\(/i.test(l1), false, `${themeSel} --uf-l1 must remain 100% solid color, got "${l1}"`)
    }

    const listPaneBlocks = findNonEmptyBlocksForSelector(cssCode, '.bf-list-pane')
    assert.ok(listPaneBlocks.length > 0, 'Expected .bf-list-pane rule in unified-flow-stage.css')
    const listBgDecls = listPaneBlocks
      .flatMap((b) => parseCssDeclarations(b.body))
      .filter((d) => d.prop === 'background' || d.prop === 'background-color' || d.prop === 'background-image')
    assert.ok(listBgDecls.length > 0, '.bf-list-pane must declare explicit background')
    assert.equal(
      listBgDecls.every((d) => d.prop === 'background' && d.value.trim() === 'var(--uf-l1)'),
      true,
      `.bf-list-pane must remain strictly solid var(--uf-l1) with zero gradients/wallpapers, got ${JSON.stringify(listBgDecls)}`
    )
  })

  it('B2.1 degrades glass-light (--uf-deck-chassis: #eef2f7) and glass-dark (--uf-deck-chassis: #090e1a) to solid colors under prefers-reduced-transparency: reduce', () => {
    const cssCode = stripCssComments(fs.readFileSync(UNIFIED_STAGE_CSS_FILE, 'utf8'))
    const rtRe = /prefers-reduced-transparency\s*:\s*reduce/i

    const rtLightBlocks = findNonEmptyBlocksForSelector(cssCode, 'html[data-bf-theme="glass-light"]', {
      mediaMatch: rtRe
    })
    assert.ok(
      rtLightBlocks.length > 0,
      'unified-flow-stage.css must define html[data-bf-theme="glass-light"] inside @media (prefers-reduced-transparency: reduce)'
    )
    const lightChassis = (extractCssCustomProperties(rtLightBlocks).get('--uf-deck-chassis') ?? '').trim().toLowerCase()
    assert.equal(
      lightChassis,
      '#eef2f7',
      `prefers-reduced-transparency glass-light --uf-deck-chassis must degrade to solid #eef2f7 (0 gradient), got "${lightChassis}"`
    )

    const rtDarkBlocks = findNonEmptyBlocksForSelector(cssCode, 'html[data-bf-theme="glass-dark"]', {
      mediaMatch: rtRe
    })
    assert.ok(
      rtDarkBlocks.length > 0,
      'unified-flow-stage.css must define html[data-bf-theme="glass-dark"] inside @media (prefers-reduced-transparency: reduce)'
    )
    const darkChassis = (extractCssCustomProperties(rtDarkBlocks).get('--uf-deck-chassis') ?? '').trim().toLowerCase()
    assert.equal(
      darkChassis,
      '#090e1a',
      `prefers-reduced-transparency glass-dark --uf-deck-chassis must degrade to solid #090e1a (0 gradient), got "${darkChassis}"`
    )
  })

  it('B3.1 preserves Follow single-axis brushed aluminum & Terminal single-axis scanlines while forbidding extra dot/cross-grid overlays, and keeps CVD 3A pure #000000', () => {
    const cssCode = stripCssComments(fs.readFileSync(UNIFIED_STAGE_CSS_FILE, 'utf8'))

    const nonGlassGuardSelectors = [
      ':root',
      'html.light[data-bf-theme="follow"]',
      'html.light:not([data-bf-theme])',
      'html[data-bf-theme="terminal"]',
      '.bf-flow-deck',
      '.bf-list-pane'
    ]

    for (const sel of nonGlassGuardSelectors) {
      const blocks = findNonEmptyBlocksForSelector(cssCode, sel)
      assert.ok(blocks.length > 0, `Expected CSS block for "${sel}"`)
      for (const block of blocks) {
        const decls = parseCssDeclarations(block.body)
        // 0 repeating-radial-gradient (dot-matrix wallpaper)
        assert.equal(
          /repeating-radial-gradient\s*\(/i.test(block.body),
          false,
          `"${sel}" (${block.header}) must have 0 repeating-radial-gradient`
        )
        // 0 background-size tiled dot/grid overlays on Follow/Terminal/deck/list
        assert.equal(
          decls.some((d) => d.prop === 'background-size'),
          false,
          `"${sel}" (${block.header}) must not apply tiled background-size dot/grid pattern`
        )
        // 0 extra background-image dot/grid overlay
        assert.equal(
          decls.some((d) => d.prop === 'background-image'),
          false,
          `"${sel}" (${block.header}) must not layer dot/grid background-image overlays`
        )
        // 0 orthogonal 2-axis cross-hatch grid (preserves Follow single-axis 90deg & Terminal single-axis 0deg)
        for (const d of decls) {
          assert.equal(
            hasOrthogonalRepeatingLinearGrid(d.value),
            false,
            `"${sel}" declaration ${d.prop} must not stack orthogonal cross-hatch repeating-linear-gradient grid`
          )
        }
      }
    }

    // Also guard any theme-scoped .bf-flow-deck / .bf-list-pane override for Follow, Terminal, or CVD
    const allBlocks = parseCssBlocks(cssCode)
    for (const block of allBlocks) {
      if (block.header.startsWith('@')) continue
      const h = normSel(block.header)
      const isNonGlassSurfaceOverride =
        (/\b(?:follow|terminal|cvd)\b/i.test(h) && /(?:\.bf-flow-deck|\.bf-list-pane)/.test(h)) ||
        (/\bfollow-(?:light|dark)\b/i.test(h))
      if (!isNonGlassSurfaceOverride) continue
      assert.equal(
        /repeating-radial-gradient\s*\(/i.test(block.body),
        false,
        `Non-glass override "${block.header}" must have 0 repeating-radial-gradient`
      )
      assert.equal(
        hasOrthogonalRepeatingLinearGrid(block.body),
        false,
        `Non-glass override "${block.header}" must have 0 orthogonal cross-hatch grid`
      )
      const decls = parseCssDeclarations(block.body)
      assert.equal(
        decls.some((d) => d.prop === 'background-size' || d.prop === 'background-image'),
        false,
        `Non-glass override "${block.header}" must not add tiled background-size or background-image patterns`
      )
    }

    // CVD 3A: pure black #000000 / #000, zero textures, zero gradients on theme surface tokens
    const cvdBlocks = parseCssBlocks(cssCode).filter(
      (b) =>
        b.parentMedia === null &&
        !b.header.startsWith('@') &&
        b.header.split(',').some((s) => normSel(s) === 'html[data-bf-theme="cvd"]')
    )
    assert.ok(cvdBlocks.length > 0, 'Expected top-level html[data-bf-theme="cvd"] theme block')
    const cvdProps = extractCssCustomProperties(cvdBlocks)
    for (const token of ['--uf-l0', '--uf-deck-chassis', '--uf-l1'] as const) {
      const val = (cvdProps.get(token) ?? '').trim().toLowerCase()
      assert.ok(
        val === '#000000' || val === '#000',
        `CVD 3A ${token} must remain pure black #000000/#000, got "${val}"`
      )
    }
    const cvdCombined = cvdBlocks.map((b) => b.body).join('\n')
    assert.equal(
      /gradient\s*\(|repeating-|url\(|background-image|background-size/i.test(cvdCombined),
      false,
      'CVD 3A theme block must have 0 gradients/textures/urls'
    )
  })

  it('B4.1 enforces global red lines: 3 light themes >= 0.55 luminance (incl. .bf-list-group-hd), CSS/TS craft, 11-locale parity & 0 orca-plugin.json changes', () => {
    const stageCss = stripCssComments(fs.readFileSync(UNIFIED_STAGE_CSS_FILE, 'utf8'))
    const nyCss = stripCssComments(fs.readFileSync(NEEDS_YOU_REPLY_CSS_FILE, 'utf8'))
    const allStageBlocks = parseCssBlocks(stageCss)
    const rootTokens = extractCssCustomProperties(
      findNonEmptyBlocksForSelector(stageCss, ':root', { topLevelOnly: true })
    )

    // 1. 3 light-theme selectors: all surface hex colors >= 0.55 & opaque solid .bf-list-group-hd >= 0.55
    const lightSelectors = [
      'html.light[data-bf-theme="follow"]',
      'html.light:not([data-bf-theme])',
      'html[data-bf-theme="glass-light"]'
    ]
    const surfaceVarRe =
      /(--[a-z0-9_-]*(?:l0|l1|l2|deck|chassis|well|dimple|surface|bg|cutout|groove-lip|group-hd)[a-z0-9_-]*)\s*:\s*([^;]+);/gi

    const baseGroupHdBlocks = allStageBlocks.filter(
      (b) =>
        !b.header.startsWith('@') &&
        b.header
          .split(',')
          .some((raw) => normSel(raw) === '.bf-list-group-hd')
    )
    assert.ok(baseGroupHdBlocks.length > 0, 'Expected .bf-list-group-hd base rule')
    const baseGroupBgDecls = baseGroupHdBlocks
      .flatMap((b) => parseCssDeclarations(b.body))
      .filter((d) => d.prop === 'background' || d.prop === 'background-color')

    for (const selector of lightSelectors) {
      const themeBlocks = findNonEmptyBlocksForSelector(stageCss, selector, { topLevelOnly: true })
      assert.ok(themeBlocks.length > 0, `Expected light-theme block for "${selector}"`)
      const combined = themeBlocks.map((b) => b.body).join('\n')

      let surfaceHexCount = 0
      surfaceVarRe.lastIndex = 0
      let match: RegExpExecArray | null
      while ((match = surfaceVarRe.exec(combined)) !== null) {
        if (/(?:fg|text|ink|muted|border|shadow|accent)/i.test(match[1])) continue
        for (const hex of match[2].match(/#[0-9a-f]{3,6}\b/gi) ?? []) {
          const lum = hexRelativeLuminance(hex)
          if (lum !== null) {
            surfaceHexCount += 1
            assert.ok(
              lum >= 0.55,
              `Light theme "${selector}" surface token ${match[1]} has dark color ${hex} (luminance=${lum.toFixed(2)} < 0.55)`
            )
          }
        }
      }
      assert.ok(surfaceHexCount > 0, `Light theme "${selector}" must declare light surface hex tokens`)

      // .bf-list-group-hd opaque solid + luminance >= 0.55
      const themeTokens = new Map<string, string>(rootTokens)
      for (const [k, v] of extractCssCustomProperties(themeBlocks)) themeTokens.set(k, v)
      const lastBg = baseGroupBgDecls[baseGroupBgDecls.length - 1]
      assert.ok(lastBg, '.bf-list-group-hd must declare explicit background')
      const resolvedBg = resolveCssVars(lastBg.value, themeTokens)
      assert.equal(/gradient\s*\(/i.test(resolvedBg), false, `.bf-list-group-hd must not use gradient, got "${resolvedBg}"`)
      const { luminances, hasLowAlpha, isTransparentKeyword } = extractColorLuminances(resolvedBg)
      assert.equal(isTransparentKeyword, false, `.bf-list-group-hd must be solid, got "${resolvedBg}"`)
      assert.equal(hasLowAlpha, false, `.bf-list-group-hd must be opaque (no rgba transparency), got "${resolvedBg}"`)
      assert.ok(luminances.length > 0, `Could not resolve .bf-list-group-hd color "${resolvedBg}"`)
      for (const lum of luminances) {
        assert.ok(
          lum >= 0.55,
          `Light theme "${selector}" .bf-list-group-hd "${resolvedBg}" luminance=${lum.toFixed(2)} (< 0.55)`
        )
      }
    }

    // 2. CSS performance & craft red lines
    for (const [label, css] of [
      ['unified-flow-stage.css', stageCss],
      ['needs-you-reply.css', nyCss]
    ] as const) {
      assert.equal(/(?:-webkit-)?backdrop-filter\s*:/i.test(css), false, `0 backdrop-filter in ${label}`)
      assert.equal(/\btransition(?:-property)?\s*:\s*[^;{}]*\ball\b/i.test(css), false, `0 transition: all in ${label}`)
      assert.equal(/feGaussianBlur/i.test(css), false, `0 feGaussianBlur in ${label}`)
      assert.equal(/https?:\/\/|@import\b/i.test(css), false, `0 external URLs / @import in ${label}`)
    }
    assert.equal(
      /\bborder(?:-style|-top|-right|-bottom|-left)?\s*:[^;{}]*\bdashed\b/i.test(stageCss),
      false,
      '0 dashed borders in unified-flow-stage.css'
    )
    // In needs-you-reply.css, only pre-existing Item 1092 dispatched/receipt rules may use dashed borders; all other rules must have 0 dashed borders
    const allowedLegacyNyDashedSelectorRe =
      /\.bf-ny-receipt|\.is-dispatched|--dispatched|\.is-ny-dispatched|\.is-resuming/
    for (const block of parseCssBlocks(nyCss)) {
      if (block.header.startsWith('@')) continue
      const hasDashed = /\bborder(?:-style|-top|-right|-bottom|-left)?\s*:[^;{}]*\bdashed\b/i.test(
        block.body
      )
      if (!hasDashed) continue
      const allSelectorsAllowed = block.header
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean)
        .every((sel) => allowedLegacyNyDashedSelectorRe.test(sel))
      assert.equal(
        allSelectorsAllowed,
        true,
        `needs-you-reply.css must not introduce dashed borders outside existing dispatched/receipt rules; found in "${block.header}"`
      )
    }

    // 3. Production TS craft & security red lines
    for (const file of collectNonTestTsFiles(SRC_DIR)) {
      const rel = path.relative(REPO_ROOT, file)
      const code = stripJsComments(fs.readFileSync(file, 'utf8'))
      assert.equal(
        /\.(?:innerHTML|outerHTML)\b|insertAdjacentHTML\s*\(|\bdangerouslySetInnerHTML\b/.test(code),
        false,
        `0 innerHTML/dangerouslySetInnerHTML in ${rel}`
      )
      assert.equal(/feGaussianBlur/i.test(code), false, `0 feGaussianBlur in ${rel}`)
    }
    for (const file of [UNIFIED_STAGE_FILE, NEEDS_YOU_REPLY_FILE]) {
      const rel = path.relative(REPO_ROOT, file)
      const code = stripJsComments(fs.readFileSync(file, 'utf8'))
      assert.equal(/\brequestAnimationFrame\s*\(/.test(code), false, `0 requestAnimationFrame in ${rel}`)
    }

    // 4. 11-locale 100% key parity & zero empty values
    assert.equal(SUPPORTED_LOCALES.length, 11)
    const enKeys = Object.keys(MESSAGES.en).sort()
    for (const locale of SUPPORTED_LOCALES) {
      const bundle = MESSAGES[locale]
      assert.deepEqual(
        Object.keys(bundle).sort(),
        enKeys,
        `11-locale key parity mismatch between en and ${locale}`
      )
      for (const key of enKeys) {
        const val = (bundle as unknown as Record<string, unknown>)[key]
        if (typeof val === 'string') {
          assert.ok(val.trim().length > 0, `Empty i18n string at ${locale}.${key}`)
        } else if (typeof val === 'function') {
          const out = (val as (...args: unknown[]) => string)('Sample', 3)
          assert.equal(typeof out, 'string')
          assert.ok(out.trim().length > 0, `Empty i18n formatted string at ${locale}.${key}`)
        }
      }
    }

    // 5. orca-plugin.json 0 changes (baseline manifest contract lock)
    const manifest = JSON.parse(fs.readFileSync(MANIFEST_FILE, 'utf8')) as {
      manifestVersion: number
      pluginApi: number
      id: string
      version: string
      main: string
      capabilities: Array<{ kind: string }>
      contributes: {
        panels: Array<{ id: string; entry: string }>
        commands: Array<{ id: string }>
        statusBarItems: Array<{ id: string; command: string }>
        events: Array<{ on: string }>
      }
    }
    assert.equal(manifest.manifestVersion, 2)
    assert.equal(manifest.pluginApi, 1)
    assert.equal(manifest.id, 'bot-fleet')
    assert.match(manifest.version, /^\d+\.\d+\.\d+$/)
    assert.equal(manifest.main, 'src/worker.ts')
    assert.deepEqual(
      manifest.capabilities.map((c) => c.kind),
      [...BASELINE_CAPABILITIES],
      'orca-plugin.json must keep strictly the 4 baseline capabilities'
    )
    assert.deepEqual(
      manifest.contributes.panels.map((p) => p.id),
      ['fleet']
    )
    assert.deepEqual(
      manifest.contributes.commands.map((c) => c.id),
      ['bot-fleet.statusBarClick']
    )
    assert.deepEqual(
      manifest.contributes.statusBarItems.map((s) => s.id),
      ['fleet-status']
    )
    assert.deepEqual(
      manifest.contributes.events.map((e) => e.on),
      [...BASELINE_EVENTS]
    )
  })
})
