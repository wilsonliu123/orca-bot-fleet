import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { describe, it } from 'node:test'
import type { OrcaWorkerApi, PluginEventName, PluginEvents } from 'orca/worker'
import {
  DEFAULT_INACTIVE_ASK_GRACE_MS,
  RECENT_SQUAD_TTL_MS,
  buildSessionLookupFromWorktreePs,
  isRecentEdgeFreshForSquad,
  parseOrchestrationInboxPayload,
  resolveCollabGraph,
  type WorktreePsSessionInput
} from './collab.ts'
import { BotFleetApp } from './panel/app.ts'
import * as cardDetailMod from './panel/card-detail.ts'
import { CardDetailController, computeDetailCardRect } from './panel/card-detail.ts'
import { MESSAGES, SUPPORTED_LOCALES, getMessages, type LocaleCode } from './panel/i18n.ts'
import { NeedsYouReplyStore } from './panel/needs-you-reply.ts'
import { buildSquadGraph } from './panel/squad-graph.ts'
import {
  computeSummary,
  type FleetAutomationItem,
  type FleetBotChatItem,
  type FleetBotChatsResponse,
  type FleetBotDetail,
  type FleetBotNode,
  type FleetGroup,
  type FleetItemDetailResponse,
  type FleetItemDetailSuccess,
  type FleetNeedsYouItem,
  type FleetPatch,
  type FleetPeerEdge,
  type FleetRecentCompletion,
  type FleetSnapshot,
  type FleetWaitingDetailItem,
  type FleetWorkerNode
} from './protocol.ts'
import { FleetEngine } from './worker.ts'

// ============================================================================
// B1 Locked Red-Phase Acceptance Tests — Item 1227 Detail Drawer R3
//
// Blocks:
//   A. Residual hourglass & collab truth root-cause fixes
//      (A1 detail zero recent edges + isRecentEdgeFreshForSquad missing updatedAt,
//       A2 fleet.botDetail 0 CLI blocking warm/cold automationsCache,
//       A3 collab.ts short TTL / no-resurrection / loose reply / anti-false-kill /
//          live peerState+peerPaused / no fake green dot,
//       A4 app.ts unrelated patch isolation + card-detail.ts fingerprint excluding generatedAt)
//   B. Tasks tab 100% aligned with main list R3
//      (B1 0 hourglass/legacy dots + single-layer .bf-entity-badge,
//       B2 .bf-detail-group-hd strict order & geometry, worker 4-state routing &
//          dedup, inbound pending -> running, waiting+outbound merge & 0 nested
//          <button>, planned_item + automation humanized subtitles, done_failed
//          honest red .bf-fail-badge)
//   C. Chats tab 100% aligned with R3 + CVD 3A + zero swallowed states
//      (C1 single-layer .bf-entity-badge home 16x16/1.55 & honest state tokens,
//       C2 collab peer avatar on right side,
//       C3 .bf-chat-meta leading R3 geometric marks + interruption ◌ never ❚❚,
//       C4 getChatsTabPriorityIndicator & getChatStateCvdGlyph locked to R3)
//   D. Detail Drawer UX reduction, IME anti-interruption & static red lines
//      (D1 0 .bf-detail-footer, header main-chat CTA, 0 .bf-detail-info-icon,
//          dual tab text + exact total count incl. planned & automations when waiting>0,
//       D2 Needs You auto-expand 1st non-dispatched, manual collapse sticky,
//          defer silent refresh inside [data-ny-reply-panel] & IME isComposing,
//       D3 active group never truncated, low-priority <=6 all / >=7 -> 5 + expand,
//          autoLandTab idle+old completions -> chats, planned/automation/active -> tasks,
//       D4 narrow viewport width formula, .bf-detail-group-hd position:static,
//          CVD .bf-detail-scrim backdrop-filter:none, static hygiene, 3 light
//          luminance >= 0.55, 11-locale parity, orca-plugin.json baseline)
// ============================================================================

const SRC_DIR = path.dirname(new URL(import.meta.url).pathname)
const REPO_ROOT = path.resolve(SRC_DIR, '..')
const PANEL_DIR = path.join(SRC_DIR, 'panel')
const LOCALES_DIR = path.join(PANEL_DIR, 'locales')
const CARD_DETAIL_FILE = path.join(PANEL_DIR, 'card-detail.ts')
const APP_FILE = path.join(PANEL_DIR, 'app.ts')
const UNIFIED_STAGE_FILE = path.join(PANEL_DIR, 'unified-flow-stage.ts')
const STYLES_CSS_FILE = path.join(PANEL_DIR, 'styles.css')
const UNIFIED_STAGE_CSS_FILE = path.join(PANEL_DIR, 'unified-flow-stage.css')
const NEEDS_YOU_CSS_FILE = path.join(PANEL_DIR, 'needs-you-reply.css')
const MANIFEST_FILE = path.join(REPO_ROOT, 'orca-plugin.json')

const BASE_NOW = 1_798_800_000_000

const BASELINE_CAPABILITIES = [
  'workspace:read',
  'workspace:write',
  'agent:read',
  'storage:own'
] as const

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms))

interface Deferred<T> {
  promise: Promise<T>
  resolve: (value: T) => void
  reject: (err: unknown) => void
}

function createDeferred<T>(): Deferred<T> {
  let resolve!: (value: T) => void
  let reject!: (err: unknown) => void
  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

// ============================================================================
// Pure CSS & Source Parsing Helpers (same-source algorithm as task-list-r3-b1)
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

function kebabFromCamel(prop: string): string {
  return `data-${prop.replace(/[A-Z]/g, (ch) => `-${ch.toLowerCase()}`)}`
}

function camelFromDataAttr(attr: string): string {
  return attr.slice(5).replace(/-([a-z])/g, (_, ch: string) => ch.toUpperCase())
}

// ============================================================================
// Deterministic FakeDOM Harness (Runtime XSS Traps, Full Attr/Dataset/Events)
// ============================================================================

class FakeClassList {
  private set = new Set<string>()
  constructor(private readonly onChange: () => void) {}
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
  lang = 'en'
  checked = false
  disabled = false
  hidden = false
  readOnly = false
  rows = 3
  maxLength = -1
  tabIndex = 0
  scrollTop = 0
  scrollHeight = 480
  clientWidth = 420
  clientHeight = 620
  offsetWidth = 420
  offsetHeight = 620
  focused = false
  selectionStart: number | null = 0
  selectionEnd: number | null = 0
  private _text = ''
  readonly classList: FakeClassList
  readonly styleProps = new Map<string, string>()
  readonly style: Record<string, unknown>
  readonly attrs = new Map<string, string>()
  readonly dataset: Record<string, string>
  children: FakeElement[] = []
  parentElement: FakeElement | null = null
  listeners = new Map<string, Array<(ev: unknown) => void>>()
  rect = { left: 20, top: 64, width: 380, height: 520, right: 400, bottom: 584, x: 20, y: 64 }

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
  get lastElementChild(): FakeElement | null {
    for (let i = this.children.length - 1; i >= 0; i -= 1) {
      if (!this.children[i].tagName.startsWith('#')) return this.children[i]
    }
    return null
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
    return this.children.length === 0
      ? this._text
      : this._text + this.children.map((c) => c.textContent).join('')
  }
  set textContent(val: string) {
    this._text = String(val ?? '')
    this.children = []
  }

  // Runtime XSS Red-Line Traps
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

  setAttribute(k: string, v: string): void {
    const str = String(v)
    this.attrs.set(k, str)
    if (k === 'id') this.id = str
    if (k === 'class') this.classList.setFromString(str)
    if (k === 'type') this.type = str
    if (k === 'name') this.name = str
    if (k === 'value') this.value = str
    if (k === 'placeholder') this.placeholder = str
    if (k === 'hidden') this.hidden = true
    if (k === 'disabled') this.disabled = true
    if (k === 'checked') this.checked = true
    if (k === 'tabindex') this.tabIndex = Number.parseInt(str, 10) || 0
  }
  getAttribute(k: string): string | null {
    if (k === 'id' && this.id) return this.id
    if (k === 'type' && this.type && !this.attrs.has('type')) return this.type
    if (k === 'placeholder' && this.placeholder && !this.attrs.has('placeholder')) {
      return this.placeholder
    }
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
    if (child.tagName === '#FRAGMENT') {
      const items = [...child.children]
      child.children = []
      for (const it of items) this.insertBefore(it, ref)
      return child
    }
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
  scrollIntoView(): void {}
  setSelectionRange(start: number, end: number): void {
    this.selectionStart = start
    this.selectionEnd = end
  }
  setPointerCapture(): void {}
  releasePointerCapture(): void {}
  focus(): void {
    const prev = (globalThis as Record<string, unknown>).__fakeActiveElement as FakeElement | null
    if (prev && prev !== this) {
      prev.focused = false
    }
    this.focused = true
    ;(globalThis as Record<string, unknown>).__fakeActiveElement = this
    const docListeners = (globalThis as Record<string, unknown>).__fakeDocListeners as
      | Map<string, Array<(ev: unknown) => void>>
      | undefined
    this.dispatchEventWithBubble('focusin', { relatedTarget: prev }, docListeners)
  }
  blur(): void {
    this.focused = false
    if ((globalThis as Record<string, unknown>).__fakeActiveElement === this) {
      ;(globalThis as Record<string, unknown>).__fakeActiveElement = null
    }
    const docListeners = (globalThis as Record<string, unknown>).__fakeDocListeners as
      | Map<string, Array<(ev: unknown) => void>>
      | undefined
    this.dispatchEventWithBubble('focusout', { relatedTarget: null }, docListeners)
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
  dispatchEventWithBubble(
    type: string,
    extra: Record<string, unknown> = {},
    docListeners?: Map<string, Array<(ev: unknown) => void>>
  ): void {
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
      for (const fn of [...(cur.listeners.get(type) ?? [])]) fn(ev)
      cur = cur.parentElement
    }
    if (!stopped && docListeners) {
      for (const fn of [...(docListeners.get(type) ?? [])]) fn(ev)
    }
  }
  dispatchClick(docListeners?: Map<string, Array<(ev: unknown) => void>>): void {
    if (this.disabled) return
    this.dispatchEventWithBubble('click', {}, docListeners)
  }
  contains(node: unknown): boolean {
    return node === this || this.children.some((c) => c.contains(node))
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
    const tokenRe =
      /#([a-zA-Z0-9_-]+)|\.([a-zA-Z0-9_-]+)|\[([a-zA-Z0-9_-]+)(?:([\^$*]?=)["']([^"']*)["'])?\]/g
    let consumed = ''
    let m: RegExpExecArray | null
    while ((m = tokenRe.exec(sel)) !== null) {
      consumed += m[0]
      if (m[1] !== undefined && this.id !== m[1]) return false
      if (m[2] !== undefined && !this.classList.contains(m[2])) return false
      if (m[3] !== undefined) {
        const attrVal = this.getAttribute(m[3])
        if (m[4] === undefined) {
          if (attrVal === null && !this.hasAttribute(m[3])) return false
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

interface DomEnv {
  docListeners: Map<string, Array<(ev: unknown) => void>>
  winListeners: Map<string, Array<(ev: unknown) => void>>
  docEl: FakeElement
  getPendingRafCount: () => number
  flushRaf: () => void
  cleanup: () => void
}

function installFakeDom(options: { width?: number; height?: number; syncRaf?: boolean } = {}): DomEnv {
  const g = globalThis as Record<string, unknown>
  const prev = {
    doc: g.document,
    win: g.window,
    raf: g.requestAnimationFrame,
    craf: g.cancelAnimationFrame,
    el: g.HTMLElement,
    input: g.HTMLInputElement,
    textarea: g.HTMLTextAreaElement,
    ro: g.ResizeObserver,
    active: g.__fakeActiveElement,
    docListeners: g.__fakeDocListeners
  }

  const width = options.width ?? 420
  const height = options.height ?? 620
  const syncRaf = options.syncRaf ?? true
  const docListeners = new Map<string, Array<(ev: unknown) => void>>()
  const winListeners = new Map<string, Array<(ev: unknown) => void>>()
  const docEl = new FakeElement('html')
  docEl.lang = 'en'
  const pendingRafs = new Map<number, () => void>()
  let nextRafId = 1

  g.__fakeActiveElement = null
  g.__fakeDocListeners = docListeners
  g.HTMLElement = FakeElement
  g.HTMLInputElement = FakeElement
  g.HTMLTextAreaElement = FakeElement
  g.ResizeObserver = class {
    observe(): void {}
    disconnect(): void {}
  }
  g.requestAnimationFrame = (cb: () => void) => {
    if (syncRaf) {
      cb()
      return nextRafId++
    }
    const id = nextRafId++
    pendingRafs.set(id, cb)
    return id
  }
  g.cancelAnimationFrame = (id: number) => {
    pendingRafs.delete(id)
  }
  g.window = {
    innerWidth: width,
    innerHeight: height,
    devicePixelRatio: 1,
    getSelection: () => ({ toString: () => '' }),
    matchMedia: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }),
    addEventListener(type: string, fn: (ev: unknown) => void) {
      winListeners.set(type, [...(winListeners.get(type) ?? []), fn])
    },
    removeEventListener(type: string, fn: (ev: unknown) => void) {
      winListeners.set(type, (winListeners.get(type) ?? []).filter((f) => f !== fn))
    }
  }
  g.document = {
    documentElement: docEl,
    visibilityState: 'visible',
    createElement: (tag: string) => new FakeElement(tag),
    createElementNS: (ns: string, tag: string) => new FakeElement(tag, ns),
    createDocumentFragment: () => new FakeElement('#FRAGMENT'),
    createTextNode: (t: string) => {
      const n = new FakeElement('#TEXT')
      n.textContent = t
      return n
    },
    get activeElement() {
      return g.__fakeActiveElement ?? null
    },
    addEventListener(type: string, fn: (ev: unknown) => void) {
      docListeners.set(type, [...(docListeners.get(type) ?? []), fn])
    },
    removeEventListener(type: string, fn: (ev: unknown) => void) {
      docListeners.set(type, (docListeners.get(type) ?? []).filter((f) => f !== fn))
    }
  }

  return {
    docListeners,
    winListeners,
    docEl,
    getPendingRafCount: () => pendingRafs.size,
    flushRaf: () => {
      const batch = [...pendingRafs.entries()]
      pendingRafs.clear()
      for (const [, cb] of batch) cb()
    },
    cleanup: () => {
      pendingRafs.clear()
      g.document = prev.doc
      g.window = prev.win
      g.requestAnimationFrame = prev.raf
      g.cancelAnimationFrame = prev.craf
      g.HTMLElement = prev.el
      g.HTMLInputElement = prev.input
      g.HTMLTextAreaElement = prev.textarea
      g.ResizeObserver = prev.ro
      g.__fakeActiveElement = prev.active
      g.__fakeDocListeners = prev.docListeners
    }
  }
}

// ============================================================================
// Worker Harness (FleetEngine with deterministic clock & CLI mock)
// ============================================================================

interface EngineBotSpec {
  id: string
  dir: string
  name: string
  specialty?: string
}

async function withFleetEngine(
  botSpecs: readonly EngineBotSpec[],
  nowRef: { value: number },
  cliExecFn: (args: readonly string[]) => Promise<unknown>,
  run: (ctx: {
    engine: FleetEngine
    botPaths: Map<string, string>
    request: <T = unknown>(name: string, input?: unknown) => Promise<T>
    emit: <K extends PluginEventName>(ev: K, payload: PluginEvents[K]) => void
  }) => Promise<void>
): Promise<void> {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'orca-fleet-dd-r3-')))
  const botPaths = new Map<string, string>()
  const workspaces = botSpecs.map((spec, idx) => {
    const dir = path.join(root, spec.dir)
    fs.mkdirSync(dir, { recursive: true })
    fs.writeFileSync(
      path.join(dir, 'bot.json'),
      JSON.stringify({ id: spec.id, name: spec.name, agent: 'codex' })
    )
    fs.writeFileSync(
      path.join(dir, 'SOUL.md'),
      `# ${spec.name}\n${spec.specialty ?? `Owns ${spec.name} workflows`}`
    )
    botPaths.set(spec.id, dir)
    return {
      id: `folder:${spec.id}`,
      kind: 'folder' as const,
      name: spec.name,
      path: dir,
      branch: null,
      hostId: 'local',
      status: {
        state: 'inactive' as const,
        unread: false,
        terminalCount: 0,
        lastActivityAt: nowRef.value - (idx + 1) * 5_000
      }
    }
  })

  const storage = new Map<string, unknown>()
  const events = new Map<string, Array<(p: unknown) => void>>()
  const rpcs = new Map<string, (input: unknown, ctx: unknown) => unknown>()
  const noop = { dispose() {} }

  const orca = {
    api: { major: 1, minor: 10 },
    grantedCapabilities: [...BASELINE_CAPABILITIES],
    log() {},
    commands: { register: () => noop },
    hooks: { on: () => noop },
    events: {
      on: (ev: string, fn: (p: unknown) => void) => {
        events.set(ev, [...(events.get(ev) ?? []), fn])
        return noop
      }
    },
    panels: {
      handle: (name: string, fn: (input: unknown, ctx: unknown) => unknown) => {
        rpcs.set(name, fn)
        return noop
      },
      post() {}
    },
    storage: {
      get: async (k: string) => (storage.get(k) ?? null) as never,
      set: async (k: string, v: unknown) => {
        storage.set(k, v)
      },
      delete: async (k: string) => {
        storage.delete(k)
      },
      keys: async () => [...storage.keys()],
      onDidChange: () => noop
    },
    settings: { get: async () => ({}), set: async () => {}, onDidChange: () => noop },
    secrets: { get: async () => null, set: async () => {}, delete: async () => {} },
    host: {
      has: (m: string) =>
        ['workspace.list', 'workspace.open', 'agents.list', 'terminal.focus'].includes(m),
      call: async (m: string) =>
        m === 'workspace.list'
          ? { workspaces, truncated: false, statusTruncated: false }
          : m === 'agents.list'
            ? { agents: [] }
            : m === 'workspace.open'
              ? { opened: true }
              : {}
    }
  } as unknown as OrcaWorkerApi

  const engine = new FleetEngine(orca, {
    botsRoot: root,
    enableWatchers: false,
    now: () => nowRef.value,
    patchDebounceMs: 5,
    reconcileIntervalMs: 60_000,
    cliExecFn: (args) => cliExecFn(args)
  })
  try {
    await engine.start()
    await run({
      engine,
      botPaths,
      emit: (ev, payload) => {
        for (const fn of events.get(ev) ?? []) fn(payload)
      },
      request: async <T = unknown>(name: string, input?: unknown): Promise<T> => {
        const fn = rpcs.get(name)
        assert.ok(fn, `Missing RPC handler ${name}`)
        return (await fn(input, {
          panel: { id: 'panel-dd-r3', surface: 'panel', contributionId: 'fleet' },
          signal: new AbortController().signal
        })) as T
      }
    })
  } finally {
    engine.dispose()
    fs.rmSync(root, { recursive: true, force: true })
  }
}

// ============================================================================
// Domain Factories (Distinct Non-Default Fixtures)
// ============================================================================

type DetailWithAutomations = FleetBotDetail & {
  automations?: FleetAutomationItem[]
}

function makeWorker(
  overrides: Partial<FleetWorkerNode> & { id: string; name: string }
): FleetWorkerNode {
  return {
    workspaceListId: `ws-${overrides.id}`,
    worktreeId: `wt-${overrides.id}`,
    path: `/worktrees/${overrides.id}`,
    repo: 'acme/telemetry-core',
    branch: 'refs/heads/feat/telemetry-sync',
    agent: 'codex',
    state: 'working',
    taskTitle: `Execute ${overrides.name}`,
    terminalId: null,
    dispatchId: null,
    taskId: `task_${overrides.id}`,
    originChatId: null,
    prLink: null,
    lastActivityAt: BASE_NOW - 11_000,
    ...overrides
  }
}

function makeBot(
  overrides: Partial<FleetBotNode> & { id: string; name: string }
): FleetBotNode {
  const nyItems = overrides.needsYouItems ?? []
  return {
    dirName: overrides.dirName ?? overrides.id,
    agent: overrides.agent ?? 'codex',
    workspaceListId: overrides.workspaceListId ?? `folder:${overrides.id}`,
    path: overrides.path ?? `/bots/${overrides.id}`,
    avatarKey: overrides.avatarKey ?? null,
    avatarColor: overrides.avatarColor ?? '#0284c7',
    groupId: overrides.groupId ?? 'grp-core',
    groupLocked: overrides.groupLocked ?? false,
    state: overrides.state ?? 'idle',
    unread: overrides.unread ?? false,
    needsYouCount: overrides.needsYouCount ?? nyItems.length,
    needsYouItems: nyItems,
    waitingCount: overrides.waitingCount ?? 0,
    plannedCount: overrides.plannedCount ?? 0,
    inProgressCount: overrides.inProgressCount ?? 0,
    waitingLabel: overrides.waitingLabel ?? null,
    peerEdges: overrides.peerEdges ?? [],
    runningWorkerCount: overrides.runningWorkerCount ?? 0,
    workers: overrides.workers ?? [],
    lastActivityAt: overrides.lastActivityAt ?? BASE_NOW - 15_000,
    justFinishedAt: overrides.justFinishedAt ?? null,
    specialty: overrides.specialty ?? 'Distributed systems coordinator',
    ...overrides
  }
}

function makeDetail(
  overrides: Partial<DetailWithAutomations> & { botId: string; name: string }
): DetailWithAutomations {
  return {
    ok: true,
    roleSummary: 'Distributed systems coordinator',
    state: 'idle',
    waitingLabel: null,
    inProgressItems: [],
    waitingItems: [],
    needsYouItems: [],
    plannedItems: [],
    peerEdges: [],
    recentCompletions: [],
    automations: [],
    generatedAt: BASE_NOW,
    ...overrides
  }
}

function makeWaitingItem(
  overrides: Partial<FleetWaitingDetailItem> & { uid: string; title: string }
): FleetWaitingDetailItem {
  return {
    number: null,
    waitText: null,
    waitAt: BASE_NOW - 240_000,
    chatId: `chat-${overrides.uid}`,
    prLink: null,
    targetPeerBotId: null,
    targetPeerBotName: null,
    targetPeerState: null,
    ...overrides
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

function makeCompletion(
  overrides: Partial<FleetRecentCompletion> & {
    id: string
    botId: string
    botName: string
    summary: string
  }
): FleetRecentCompletion {
  return {
    groupId: 'grp-core',
    completedAt: BASE_NOW - 18_000,
    chatId: `chat-${overrides.id}`,
    prLink: null,
    branch: 'feat/release-cut',
    outcome: 'success',
    origin: 'worker',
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
    lastActivityAt: BASE_NOW - 60_000,
    ...overrides
  }
}

function makeItemDetailSuccess(
  botId: string,
  itemNumber: number,
  overrides: Partial<FleetItemDetailSuccess> = {}
): FleetItemDetailSuccess {
  return {
    ok: true,
    botId,
    itemNumber,
    status: 'needs_you',
    version: 3,
    askEventId: `evt-ask-${botId}-${itemNumber}`,
    mode: 'free_text',
    title: `Decision #${itemNumber}`,
    context: 'Provide rollout confirmation note.',
    questions: [],
    attachments: { imageCount: 0, fileCount: 0, htmlRefCount: 0, names: [] },
    chatId: `chat-ny-${itemNumber}`,
    pendingReply: null,
    ...overrides
  }
}

type DetailGroupKey =
  | 'needs_you'
  | 'error'
  | 'running'
  | 'waiting'
  | 'planned_item'
  | 'automation'
  | 'done'

// Geometric status mark verification helper: accepts either R3 inline SVG shape or exact R3 glyph
function hasExpectedGeoMark(
  container: FakeElement,
  kind: DetailGroupKey | 'interruption'
): boolean {
  const txt = container.textContent
  const svgs = container.querySelectorAll('svg')
  if (kind === 'needs_you') {
    if (txt.includes('◆')) return true
    return svgs.some(
      (s) =>
        s.querySelectorAll('path').some((p) => (p.getAttribute('d') ?? '').includes('10.45')) ||
        s.querySelectorAll('polygon').some((p) => (p.getAttribute('points') ?? '').trim().split(/\s+/).length === 4)
    )
  }
  if (kind === 'error') {
    if (txt.includes('▲')) return true
    return svgs.some(
      (s) =>
        s.querySelectorAll('path').some((p) => (p.getAttribute('d') ?? '').includes('6.65')) ||
        s.querySelectorAll('polygon').some((p) => (p.getAttribute('points') ?? '').trim().split(/\s+/).length === 3)
    )
  }
  if (kind === 'running') {
    if (txt.includes('●')) return true
    return svgs.some((s) =>
      s.querySelectorAll('circle').some((c) => {
        const fill = (c.getAttribute('fill') ?? '').trim().toLowerCase()
        return fill !== 'none' && !c.getAttribute('stroke-dasharray')
      })
    )
  }
  if (kind === 'waiting') {
    if (txt.includes('❚❚')) return true
    return svgs.some((s) => s.querySelectorAll('rect').length >= 2)
  }
  if (kind === 'planned_item') {
    if (txt.includes('○')) return true
    return svgs.some((s) =>
      s.querySelectorAll('circle').some(
        (c) => (c.getAttribute('fill') ?? '').trim().toLowerCase() === 'none' && !c.getAttribute('stroke-dasharray')
      )
    )
  }
  if (kind === 'automation') {
    if (txt.includes('⚡')) return true
    return svgs.some((s) =>
      s.querySelectorAll('path').some((p) => (p.getAttribute('d') ?? '').includes('6.55'))
    )
  }
  if (kind === 'done') {
    if (txt.includes('✓')) return true
    return svgs.some((s) =>
      s.querySelectorAll('path').some((p) => (p.getAttribute('d') ?? '').includes('8.85'))
    )
  }
  // interruption: MUST be ◌ (or dashed/dotted circle SVG), strictly NOT ❚❚ / pause bars
  if (txt.includes('❚❚')) return false
  if (svgs.some((s) => s.querySelectorAll('rect').length >= 2)) return false
  if (txt.includes('◌')) return true
  return svgs.some((s) =>
    s.querySelectorAll('circle').some((c) => Boolean(c.getAttribute('stroke-dasharray')))
  )
}

const ALL_DETAIL_GROUP_KEYS: readonly DetailGroupKey[] = [
  'needs_you',
  'error',
  'running',
  'waiting',
  'planned_item',
  'automation',
  'done'
]

function classifyDetailGroupHeader(hd: FakeElement): DetailGroupKey | null {
  const attr = hd.getAttribute('data-group') ?? hd.getAttribute('data-detail-group')
  if (attr && (ALL_DETAIL_GROUP_KEYS as readonly string[]).includes(attr)) {
    return attr as DetailGroupKey
  }
  for (const key of ALL_DETAIL_GROUP_KEYS) {
    if (hasExpectedGeoMark(hd, key)) return key
  }
  return null
}

function findDetailGroupHeader(body: FakeElement, key: DetailGroupKey): FakeElement | null {
  return (
    body
      .querySelectorAll('.bf-detail-group-hd')
      .find((hd) => classifyDetailGroupHeader(hd) === key) ?? null
  )
}

interface MountedDrawerHarness {
  host: FakeElement
  ctrl: CardDetailController
  env: DomEnv
  nyStore: NeedsYouReplyStore
  focusBotCalls: FleetBotNode[]
  focusBotChatCalls: Array<{ botId: string; chatId: string }>
  focusWorkerCalls: Array<{ botId: string; workerId: string }>
  focusNeedsYouCalls: Array<{ botId: string; itemUid?: string; chatId?: string | null }>
  focusPeerCollabCalls: Array<{ helperBotId: string; targetChatId?: string | null; topicShort?: string | null }>
  setDetail: (next: DetailWithAutomations) => void
  setBots: (next: FleetBotNode[]) => void
  cleanup: () => void
}

async function mountDrawer(options: {
  bot: FleetBotNode
  peers?: FleetBotNode[]
  detail: DetailWithAutomations
  chats?: FleetBotChatsResponse
  locale?: LocaleCode
  isCvd?: boolean
  initialTab?: 'tasks' | 'chats'
  withNyStore?: boolean
  itemDetailByNum?: Record<number, FleetItemDetailResponse>
  width?: number
  height?: number
  syncRaf?: boolean
}): Promise<MountedDrawerHarness> {
  const env = installFakeDom({
    width: options.width ?? 420,
    height: options.height ?? 620,
    syncRaf: options.syncRaf ?? true
  })
  const host = new FakeElement('div')
  const origin = new FakeElement('button')
  let activeBots: FleetBotNode[] = [options.bot, ...(options.peers ?? [])]
  let currentDetail: DetailWithAutomations = options.detail
  const locale: LocaleCode = options.locale ?? 'zh-TW'

  const focusBotCalls: FleetBotNode[] = []
  const focusBotChatCalls: Array<{ botId: string; chatId: string }> = []
  const focusWorkerCalls: Array<{ botId: string; workerId: string }> = []
  const focusNeedsYouCalls: Array<{ botId: string; itemUid?: string; chatId?: string | null }> = []
  const focusPeerCollabCalls: Array<{
    helperBotId: string
    targetChatId?: string | null
    topicShort?: string | null
  }> = []

  const nyStore = new NeedsYouReplyStore({
    fetchItemDetail: async (input) =>
      options.itemDetailByNum?.[input.itemNumber] ??
      makeItemDetailSuccess(input.botId, input.itemNumber),
    replyNeedsYou: async () => ({ ok: true, code: 'sent', sentAt: BASE_NOW, requestId: 'req-1' }),
    onFocusNeedsYou: (botId, itemUid, chatId) => {
      focusNeedsYouCalls.push({ botId, itemUid, chatId })
      return { ok: true, method: 'bot.chats.open' }
    }
  })

  const ctrl = new CardDetailController(host as unknown as HTMLElement, {
    getViewportSize: () => ({ width: options.width ?? 420, height: options.height ?? 620 }),
    getShellRect: () =>
      ({
        left: 0,
        top: 0,
        width: options.width ?? 420,
        height: options.height ?? 620,
        right: options.width ?? 420,
        bottom: options.height ?? 620
      }) as DOMRect,
    getLocaleAndMsg: () => ({ locale, msg: getMessages(locale) }),
    getBotById: (id) => activeBots.find((b) => b.id === id),
    getGroupById: () => ({ id: 'grp-core', name: '核心平台', order: 1, isCustom: true }),
    getSquadGraph: () => buildSquadGraph(activeBots),
    fetchBotDetail: async () => structuredClone(currentDetail),
    fetchBotChats: options.chats ? async () => structuredClone(options.chats!) : undefined,
    populateAvatarSlot: (slot, b) => {
      slot.textContent = b.name.slice(0, 2).toUpperCase()
    },
    onFocusBot: (b) => {
      focusBotCalls.push(b)
      return { ok: true, method: 'workspace.open' }
    },
    onFocusBotChat: async (botId, chatId) => {
      focusBotChatCalls.push({ botId, chatId })
      return { ok: true, method: 'bot.chats.open' }
    },
    onFocusWorker: (botId, workerId) => {
      focusWorkerCalls.push({ botId, workerId })
      return { ok: true, method: 'terminal.focus' }
    },
    onFocusNeedsYou: (botId, itemUid, chatId) => {
      focusNeedsYouCalls.push({ botId, itemUid, chatId })
      return { ok: true, method: 'bot.chats.open' }
    },
    onFocusPeerCollab: (helperBotId, targetChatId, topicShort) => {
      focusPeerCollabCalls.push({ helperBotId, targetChatId, topicShort })
      return { ok: true, method: 'bot.chats.open' }
    },
    onFocusCompletion: () => ({ ok: true, method: 'bot.chats.open' }),
    onOpenExternalPr: () => {},
    findOriginCardElement: () => origin as unknown as HTMLElement,
    nyReplyStore: options.withNyStore ? nyStore : undefined,
    prefersReducedMotion: () => true,
    isCvdTheme: () => Boolean(options.isCvd)
  })

  ctrl.open(
    options.bot,
    origin as unknown as HTMLElement,
    options.initialTab ? { initialTab: options.initialTab } : undefined
  )
  await sleep(30)

  return {
    host,
    ctrl,
    env,
    nyStore,
    focusBotCalls,
    focusBotChatCalls,
    focusWorkerCalls,
    focusNeedsYouCalls,
    focusPeerCollabCalls,
    setDetail: (next) => {
      currentDetail = next
    },
    setBots: (next) => {
      activeBots = next
    },
    cleanup: () => {
      ctrl.dispose()
      nyStore.dispose()
      env.cleanup()
    }
  }
}

// ============================================================================
// Block A: Residual Hourglass & Collab Truth Root-Cause Fixes
// ============================================================================

describe('Block A: Collab truth, zero historical recent edges, 0-CLI automations & patch/diff hygiene', () => {
  it('A1.1 buildBotDetail() / fleet.botDetail keeps ONLY kind="pending" in detail.peerEdges (0 historical recent edges)', async () => {
    const nowRef = { value: BASE_NOW }
    const leadBot = { id: 'bot-a1-lead', dir: 'a1-lead', name: 'A1 Lead' }
    const helperPending = { id: 'bot-a1-helper-p', dir: 'a1-helper-p', name: 'A1 Helper Pending' }
    const helperRecent = { id: 'bot-a1-helper-r', dir: 'a1-helper-r', name: 'A1 Helper Recent' }

    let includePending = true
    let botPathsRef = new Map<string, string>()

    await withFleetEngine(
      [leadBot, helperPending, helperRecent],
      nowRef,
      async (args) => {
        if (args[0] === 'worktree') {
          return {
            ok: true,
            result: {
              worktrees: [
                {
                  worktreeId: 'folder:bot-a1-lead',
                  path: botPathsRef.get(leadBot.id),
                  displayName: leadBot.name,
                  bot: leadBot.name,
                  botHome: true,
                  status: 'done',
                  lastActivityAt: nowRef.value - 8_000,
                  agents: [
                    { orcaSessionId: 'sess-a1-lead', state: 'done', updatedAt: nowRef.value - 8_000 }
                  ]
                },
                {
                  worktreeId: 'folder:bot-a1-helper-p',
                  path: botPathsRef.get(helperPending.id),
                  displayName: helperPending.name,
                  bot: helperPending.name,
                  botHome: true,
                  status: 'working',
                  lastActivityAt: nowRef.value - 3_000,
                  agents: [
                    {
                      orcaSessionId: 'sess-a1-helper-p',
                      state: 'working',
                      updatedAt: nowRef.value - 3_000
                    }
                  ]
                },
                {
                  worktreeId: 'folder:bot-a1-helper-r',
                  path: botPathsRef.get(helperRecent.id),
                  displayName: helperRecent.name,
                  bot: helperRecent.name,
                  botHome: true,
                  status: 'done',
                  lastActivityAt: nowRef.value - 12_000,
                  agents: [
                    {
                      orcaSessionId: 'sess-a1-helper-r',
                      state: 'done',
                      updatedAt: nowRef.value - 12_000
                    }
                  ]
                }
              ]
            }
          }
        }
        if (args[0] === 'orchestration' && args[1] === 'inbox') {
          const messages: Array<Record<string, unknown>> = [
            {
              id: 'msg_a1_reply_r',
              type: 'status',
              from: 'orca_session_id:sess-a1-helper-r',
              to: 'orca_session_id:sess-a1-lead',
              subject: 'Re: Verify archival checksum',
              createdAt: nowRef.value - 10_000,
              handled: true,
              payload: { requestId: 'msg_a1_ask_r' }
            },
            {
              id: 'msg_a1_ask_r',
              type: 'question',
              from: 'orca_session_id:sess-a1-lead',
              to: 'orca_session_id:sess-a1-helper-r',
              subject: 'Verify archival checksum',
              createdAt: nowRef.value - 30_000,
              handled: true,
              payload: {}
            }
          ]
          if (includePending) {
            messages.unshift({
              id: 'msg_a1_ask_p',
              type: 'question',
              from: 'orca_session_id:sess-a1-lead',
              to: 'orca_session_id:sess-a1-helper-p',
              subject: 'Audit live failover shard',
              createdAt: nowRef.value - 6_000,
              handled: true,
              payload: {}
            })
          }
          return { ok: true, result: { messages } }
        }
        return { ok: true, result: { items: [], workers: [] } }
      },
      async ({ engine, botPaths, request }) => {
        botPathsRef = botPaths
        await request('fleet.connect', { visible: true })
        await request('fleet.snapshot', { forceRefresh: true })

        // Mixed pending + recent -> detail.peerEdges MUST contain ONLY pending
        const detailMixed = await request<FleetBotDetail>('fleet.botDetail', { botId: leadBot.id })
        assert.equal(detailMixed.ok, true)
        assert.equal(
          detailMixed.peerEdges.some((e) => e.kind === 'recent'),
          false,
          `detail.peerEdges must NEVER include historical kind="recent" edges (got kinds: ${detailMixed.peerEdges.map((e) => e.kind).join(',')})`
        )
        assert.equal(detailMixed.peerEdges.length, 1, 'Expected strictly 1 live pending edge')
        assert.equal(detailMixed.peerEdges[0].kind, 'pending')
        assert.equal(detailMixed.peerEdges[0].peerBotId, helperPending.id)

        // Only recent edges exist -> detail.peerEdges MUST be empty []
        includePending = false
        nowRef.value += 10_000
        await request('fleet.snapshot', { forceRefresh: true })
        const detailRecentOnly = engine.buildBotDetail(leadBot.id)
        assert.equal(detailRecentOnly.ok, true)
        assert.deepEqual(
          detailRecentOnly.peerEdges,
          [],
          'When only replied recent edges exist, buildBotDetail().peerEdges must be []'
        )
      }
    )
  })

  it('A1.2 isRecentEdgeFreshForSquad() returns false whenever updatedAt is missing (undefined / null / empty string / 0 / NaN)', () => {
    assert.equal(
      isRecentEdgeFreshForSquad({ kind: 'recent', updatedAt: undefined }, BASE_NOW),
      false,
      'recent edge with updatedAt=undefined must return false'
    )
    assert.equal(
      isRecentEdgeFreshForSquad({ kind: 'recent', updatedAt: null }, BASE_NOW),
      false,
      'recent edge with updatedAt=null must return false'
    )
    assert.equal(
      isRecentEdgeFreshForSquad(
        { kind: 'recent', updatedAt: '' as unknown as number },
        BASE_NOW
      ),
      false,
      'recent edge with updatedAt="" must return false'
    )
    assert.equal(
      isRecentEdgeFreshForSquad({ kind: 'recent', updatedAt: 0 }, BASE_NOW),
      false,
      'recent edge with updatedAt=0 must return false'
    )
    assert.equal(
      isRecentEdgeFreshForSquad({ kind: 'recent', updatedAt: Number.NaN }, BASE_NOW),
      false,
      'recent edge with updatedAt=NaN must return false'
    )

    // Positive & TTL boundary checks
    assert.equal(
      isRecentEdgeFreshForSquad({ kind: 'recent', updatedAt: BASE_NOW - 10_000 }, BASE_NOW),
      true,
      'Fresh recent edge within TTL must remain true'
    )
    assert.equal(
      isRecentEdgeFreshForSquad(
        { kind: 'recent', updatedAt: BASE_NOW - RECENT_SQUAD_TTL_MS - 1_000 },
        BASE_NOW
      ),
      false,
      'Expired recent edge past TTL must return false'
    )
    assert.equal(
      isRecentEdgeFreshForSquad({ kind: 'pending', updatedAt: undefined }, BASE_NOW),
      true,
      'Pending edge without updatedAt stays true'
    )
  })

  it('A2 fleet.botDetail / buildBotDetail() maintains 0 CLI blocking on warm cache and triggers non-blocking background warm-up on cold cache', async () => {
    const nowRef = { value: BASE_NOW }
    const aurora = { id: 'bot-a2-aurora', dir: 'a2-aurora', name: 'Aurora Ops' }
    const borealis = { id: 'bot-a2-borealis', dir: 'a2-borealis', name: 'Borealis QA' }
    const cliCalls: string[][] = []

    const rawAutomationsPayload = {
      ok: true,
      result: {
        automations: [
          {
            id: 'auto-aurora-cron',
            name: 'Aurora Hourly Ledger Probe',
            enabled: true,
            bot: { botId: aurora.id },
            rrule: '15 * * * *',
            nextRunAt: BASE_NOW + 600_000
          },
          {
            id: 'auto-aurora-hook',
            name: 'Aurora Release Webhook',
            enabled: true,
            bot: { botId: aurora.id },
            on: [{ source: 'webhook', event: 'call' }],
            nextRunAt: null
          },
          {
            id: 'auto-borealis-only',
            name: 'Borealis Nightly Sweep',
            enabled: true,
            bot: { botId: borealis.id },
            rrule: '25 9,13,17,21 * * *',
            nextRunAt: BASE_NOW + 1_200_000
          }
        ]
      }
    }

    // Sub-case 1: Cold start (automationsCache === null) must NOT block on slow CLI,
    // returns automations: [], triggers background getAutomationsCached(), then warm cache serves with 0 CLI calls.
    const autoGate = createDeferred<unknown>()
    let autoCliCount = 0

    await withFleetEngine(
      [aurora, borealis],
      nowRef,
      async (args) => {
        cliCalls.push([...args])
        if (args[0] === 'automations' && args[1] === 'list') {
          autoCliCount += 1
          return autoGate.promise
        }
        return { ok: true, result: { worktrees: [], workers: [], items: [], messages: [] } }
      },
      async ({ engine, request }) => {
        await request('fleet.connect', { visible: true })
        assert.equal(autoCliCount, 0, 'Precondition: automationsCache must start cold before botDetail')

        // Cold call MUST return synchronously without waiting on autoGate!
        const coldDetail = engine.buildBotDetail(aurora.id) as DetailWithAutomations
        assert.equal(coldDetail.ok, true)
        assert.deepEqual(
          coldDetail.automations,
          [],
          'Cold buildBotDetail() must immediately return automations: [] without blocking on CLI'
        )

        // Allow microtasks to kick off background getAutomationsCached()
        await sleep(15)
        assert.equal(
          autoCliCount,
          1,
          'Cold buildBotDetail() must asynchronously trigger background automations warm-up'
        )

        // Resolve background CLI warm-up
        autoGate.resolve(rawAutomationsPayload)
        await sleep(25)

        // Warm call: MUST return ONLY aurora's 2 automations and trigger 0 extra CLI spawns!
        const callsBeforeWarm = cliCalls.length
        const warmDetail = await request<DetailWithAutomations>('fleet.botDetail', {
          botId: aurora.id
        })
        assert.equal(
          cliCalls.length,
          callsBeforeWarm,
          'Warm fleet.botDetail must trigger strictly 0 extra CLI calls'
        )
        assert.ok(
          Array.isArray(warmDetail.automations),
          'Warm fleet.botDetail must attach detail.automations array'
        )
        assert.deepEqual(
          warmDetail.automations!.map((a) => a.id).sort(),
          ['auto-aurora-cron', 'auto-aurora-hook'],
          'Warm detail.automations must include strictly this Bot automations and filter out other Bots'
        )

        // Cross-check other Bot gets its own single automation with 0 extra CLI spawns
        const borealisDetail = engine.buildBotDetail(borealis.id) as DetailWithAutomations
        assert.equal(cliCalls.length, callsBeforeWarm, 'Second Bot warm detail must trigger 0 CLI calls')
        assert.deepEqual(
          (borealisDetail.automations ?? []).map((a) => a.id),
          ['auto-borealis-only']
        )
      }
    )
  })

  it('A3.1 collab.ts enforces short TTL (<=30m) for createdAt===null questions and NEVER resurrects via toEntry.updatedAt when !isTargetActive', async () => {
    const botIdByPath = new Map([
      ['/bots/a3-lead', 'bot-a3-lead'],
      ['/bots/a3-helper', 'bot-a3-helper']
    ])
    const botIdByNameLower = new Map([
      ['a3 lead', 'bot-a3-lead'],
      ['a3 helper', 'bot-a3-helper']
    ])
    const botNameById = new Map([
      ['bot-a3-lead', 'A3 Lead'],
      ['bot-a3-helper', 'A3 Helper']
    ])

    // Part 1 (Anti-resurrection): createdAt === null & !isTargetActive MUST converge immediately
    // even when toEntry.updatedAt was refreshed 2 seconds ago!
    const inactiveFreshLookup = buildSessionLookupFromWorktreePs(
      [
        {
          path: '/bots/a3-lead',
          botName: 'A3 Lead',
          botHome: true,
          lastActivityAt: BASE_NOW - 10_000,
          agents: [{ orcaSessionId: 'sess-a3-lead', state: 'done', updatedAt: BASE_NOW - 10_000 }]
        },
        {
          path: '/bots/a3-helper',
          botName: 'A3 Helper',
          botHome: true,
          lastActivityAt: BASE_NOW - 2_000,
          agents: [
            {
              orcaSessionId: 'sess-a3-helper-idle',
              state: 'done',
              updatedAt: BASE_NOW - 2_000 // Adversarial: freshly updated inactive session!
            }
          ]
        }
      ],
      botIdByPath,
      botIdByNameLower,
      botNameById
    )
    const nullCreatedMessages = parseOrchestrationInboxPayload({
      ok: true,
      result: {
        messages: [
          {
            id: 'msg_a3_null_created_zombie',
            type: 'question',
            from: 'orca_session_id:sess-a3-lead',
            to: 'orca_session_id:sess-a3-helper-idle',
            subject: 'Old question lacking createdAt',
            handled: true
            // createdAt intentionally omitted -> null
          }
        ]
      }
    })
    assert.equal(nullCreatedMessages[0].createdAt, null)

    const graphInactive = resolveCollabGraph({
      messages: nullCreatedMessages,
      sessionLookup: inactiveFreshLookup,
      nowMs: BASE_NOW
    })
    assert.equal(
      graphInactive.get('bot-a3-lead')?.outboundPendingCount ?? 0,
      0,
      'createdAt===null question with !isTargetActive must converge immediately and NEVER resurrect using toEntry.updatedAt as graceAnchor'
    )

    // Part 2 (Anti-immortality short TTL <= 30m): Even when target session stays active (working),
    // a createdAt===null question MUST converge once elapsed time exceeds 30 minutes!
    const nowRef = { value: BASE_NOW }
    const leadSpec = { id: 'bot-a3-ttl-lead', dir: 'a3-ttl-lead', name: 'A3 TTL Lead' }
    const helperSpec = { id: 'bot-a3-ttl-helper', dir: 'a3-ttl-helper', name: 'A3 TTL Helper' }
    let botPathsRef = new Map<string, string>()

    await withFleetEngine(
      [leadSpec, helperSpec],
      nowRef,
      async (args) => {
        if (args[0] === 'worktree') {
          return {
            ok: true,
            result: {
              worktrees: [
                {
                  worktreeId: 'folder:bot-a3-ttl-lead',
                  path: botPathsRef.get(leadSpec.id),
                  displayName: leadSpec.name,
                  bot: leadSpec.name,
                  botHome: true,
                  status: 'done',
                  lastActivityAt: nowRef.value - 5_000,
                  agents: [
                    { orcaSessionId: 'sess-ttl-lead', state: 'done', updatedAt: nowRef.value - 5_000 }
                  ]
                },
                {
                  worktreeId: 'folder:bot-a3-ttl-helper',
                  path: botPathsRef.get(helperSpec.id),
                  displayName: helperSpec.name,
                  bot: helperSpec.name,
                  botHome: true,
                  status: 'working',
                  lastActivityAt: nowRef.value - 2_000,
                  agents: [
                    {
                      orcaSessionId: 'sess-ttl-helper',
                      state: 'working',
                      updatedAt: nowRef.value - 2_000
                    }
                  ]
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
                  id: 'msg_a3_ttl_null_q',
                  type: 'question',
                  from: 'orca_session_id:sess-ttl-lead',
                  to: 'orca_session_id:sess-ttl-helper',
                  subject: 'Question without timestamp must not live forever',
                  handled: true
                }
              ]
            }
          }
        }
        return { ok: true, result: { items: [], workers: [] } }
      },
      async ({ engine, botPaths, request }) => {
        botPathsRef = botPaths
        await request('fleet.connect', { visible: true })
        await request('fleet.snapshot', { forceRefresh: true })

        // Initially observed at BASE_NOW -> active pending
        const initialDetail = engine.buildBotDetail(leadSpec.id)
        assert.equal(
          initialDetail.peerEdges.some((e) => e.kind === 'pending'),
          true,
          'Initial observation of active createdAt===null question should be pending'
        )

        // Advance clock by 30 minutes + 5 seconds while helper still reports working
        nowRef.value += 30 * 60 * 1000 + 5_000
        await request('fleet.snapshot', { forceRefresh: true })
        const expiredDetail = engine.buildBotDetail(leadSpec.id)
        assert.equal(
          expiredDetail.peerEdges.filter((e) => e.kind === 'pending').length,
          0,
          'createdAt===null question must converge after <= 30 min TTL even if target session stays working'
        )
      }
    )
  })

  it('A3.2 collab.ts converges loose no-requestId status/worker_done replies without false-killing concurrent parallel questions on the same Helper Bot', () => {
    const botIdByPath = new Map([
      ['/bots/lead-x', 'bot-lead-x'],
      ['/bots/helper-y', 'bot-helper-y']
    ])
    const botIdByNameLower = new Map([
      ['lead x', 'bot-lead-x'],
      ['helper y', 'bot-helper-y']
    ])
    const botNameById = new Map([
      ['bot-lead-x', 'Lead X'],
      ['bot-helper-y', 'Helper Y']
    ])

    const worktrees: WorktreePsSessionInput[] = [
      {
        path: '/bots/lead-x',
        botName: 'Lead X',
        botHome: true,
        lastActivityAt: BASE_NOW - 10_000,
        agents: [{ orcaSessionId: 'sess-lead-x', state: 'done', updatedAt: BASE_NOW - 10_000 }]
      },
      {
        path: '/bots/helper-y',
        botName: 'Helper Y',
        botHome: true,
        lastActivityAt: BASE_NOW - 3_000,
        agents: [
          // Chat 1: inactive (done), within normal 3m grace window if createdAt is recent
          { orcaSessionId: 'sess-helper-chat-1', state: 'done', updatedAt: BASE_NOW - 4_000 },
          // Chat 2: inactive (done), replied via worker_done with Re: + whitespace diff
          { orcaSessionId: 'sess-helper-chat-2', state: 'done', updatedAt: BASE_NOW - 4_000 },
          // Chat 3: concurrent parallel conversation on SAME Helper Bot -> MUST NOT be killed!
          { orcaSessionId: 'sess-helper-chat-3', state: 'done', updatedAt: BASE_NOW - 4_000 }
        ]
      }
    ]
    const lookup = buildSessionLookupFromWorktreePs(
      worktrees,
      botIdByPath,
      botIdByNameLower,
      botNameById
    )

    // Inbox is newest-first. All 3 questions have fresh createdAt (< 3m inactive grace),
    // so only loose reply convergence can settle Chat 1 & Chat 2 while leaving Chat 3 pending!
    const askTs = BASE_NOW - Math.min(20_000, DEFAULT_INACTIVE_ASK_GRACE_MS - 10_000)
    const messages = parseOrchestrationInboxPayload({
      ok: true,
      result: {
        messages: [
          // Loose status reply for Chat 1 (same targetChatId, NO requestId)
          {
            id: 'msg_loose_status_1',
            type: 'status',
            from: 'orca_session_id:sess-helper-chat-1',
            to: 'orca_session_id:sess-lead-x',
            subject: 'Completed audit summary',
            createdAt: askTs + 6_000,
            handled: true,
            body: 'Audit complete, all checks green.',
            payload: {}
          },
          // Loose worker_done reply for Chat 2 (normalized subject with Re: + extra spaces, NO requestId)
          {
            id: 'msg_loose_done_2',
            type: 'worker_done',
            from: 'orca_session_id:sess-helper-chat-2',
            to: 'orca_session_id:sess-lead-x',
            subject: '  Re:   [ledger]   Reconcile   Q4   Invoices  ',
            createdAt: askTs + 8_000,
            handled: true,
            body: 'Finished ledger reconciliation.',
            payload: {}
          },
          // Original Q1 (Chat 1 -> settled by msg_loose_status_1)
          {
            id: 'msg_q_chat_1',
            type: 'question',
            from: 'orca_session_id:sess-lead-x',
            to: 'orca_session_id:sess-helper-chat-1',
            subject: '[audit] Verify webhook signature',
            createdAt: askTs,
            handled: true,
            payload: {}
          },
          // Original Q2 (Chat 2 -> settled by msg_loose_done_2)
          {
            id: 'msg_q_chat_2',
            type: 'question',
            from: 'orca_session_id:sess-lead-x',
            to: 'orca_session_id:sess-helper-chat-2',
            subject: '[ledger] Reconcile Q4 Invoices',
            createdAt: askTs,
            handled: true,
            payload: {}
          },
          // Concurrent parallel Q3 on Chat 3 (different targetChatId AND different subject -> MUST stay pending!)
          {
            id: 'msg_q_chat_3_parallel',
            type: 'question',
            from: 'orca_session_id:sess-lead-x',
            to: 'orca_session_id:sess-helper-chat-3',
            subject: '[storage] Migrate shard snapshots',
            createdAt: askTs,
            handled: true,
            payload: {}
          }
        ]
      }
    })

    const graph = resolveCollabGraph({ messages, sessionLookup: lookup, nowMs: BASE_NOW })
    const leadSummary = graph.get('bot-lead-x')
    assert.ok(leadSummary, 'Expected summary for bot-lead-x with remaining parallel pending edge')
    const pendingEdges = leadSummary.peerEdges.filter(
      (e) => e.direction === 'outbound' && e.kind === 'pending'
    )
    assert.deepEqual(
      pendingEdges.map((e) => e.targetChatId),
      ['sess-helper-chat-3'],
      `Chat 1 & Chat 2 must converge via loose no-requestId replies, while concurrent Chat 3 MUST stay pending (got ${pendingEdges.map((e) => e.targetChatId).join(',')})`
    )
  })

  it('A3.3a backend FleetPeerEdge carries live peerState and peerPaused for paused/active peer Bots', async () => {
    const nowRef = { value: BASE_NOW }
    const leadSpec = { id: 'bot-a33-lead', dir: 'a33-lead', name: 'Lead Monitor' }
    const helperSpec = { id: 'bot-a33-helper', dir: 'a33-helper', name: 'Paused Helper' }
    let botPathsRef = new Map<string, string>()

    await withFleetEngine(
      [leadSpec, helperSpec],
      nowRef,
      async (args) => {
        if (args[0] === 'bot' && args[1] === 'list') {
          return {
            ok: true,
            result: {
              bots: [
                { id: leadSpec.id, name: leadSpec.name, paused: false },
                { id: helperSpec.id, name: helperSpec.name, paused: true }
              ]
            }
          }
        }
        if (args[0] === 'worktree') {
          return {
            ok: true,
            result: {
              worktrees: [
                {
                  worktreeId: 'folder:bot-a33-lead',
                  path: botPathsRef.get(leadSpec.id),
                  displayName: leadSpec.name,
                  bot: leadSpec.name,
                  botHome: true,
                  status: 'done',
                  lastActivityAt: nowRef.value - 5_000,
                  agents: [
                    { orcaSessionId: 'sess-a33-lead', state: 'done', updatedAt: nowRef.value - 5_000 }
                  ]
                },
                {
                  worktreeId: 'folder:bot-a33-helper',
                  path: botPathsRef.get(helperSpec.id),
                  displayName: helperSpec.name,
                  bot: helperSpec.name,
                  botHome: true,
                  status: 'working',
                  lastActivityAt: nowRef.value - 3_000,
                  agents: [
                    {
                      orcaSessionId: 'sess-a33-helper',
                      state: 'working',
                      updatedAt: nowRef.value - 3_000
                    }
                  ]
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
                  id: 'msg_a33_ask',
                  type: 'question',
                  from: 'orca_session_id:sess-a33-lead',
                  to: 'orca_session_id:sess-a33-helper',
                  subject: 'Check paused helper live state',
                  createdAt: nowRef.value - 5_000,
                  handled: true,
                  payload: {}
                }
              ]
            }
          }
        }
        return { ok: true, result: { items: [], workers: [] } }
      },
      async ({ engine, botPaths, request }) => {
        botPathsRef = botPaths
        await request('fleet.connect', { visible: true })
        await request('fleet.snapshot', { forceRefresh: true })
        const detail = engine.buildBotDetail(leadSpec.id)
        assert.equal(detail.peerEdges.length, 1, 'Expected 1 pending peer edge')
        const edge = detail.peerEdges[0] as FleetPeerEdge & {
          peerState?: string | null
          peerPaused?: boolean
        }
        assert.equal(
          typeof edge.peerState === 'string' && edge.peerState.length > 0,
          true,
          `FleetPeerEdge must carry live peerState, got ${String(edge.peerState)}`
        )
        assert.equal(
          edge.peerPaused,
          true,
          `FleetPeerEdge must carry live peerPaused=true for paused peer Bot, got ${String(edge.peerPaused)}`
        )
      }
    )
  })

  it('A3.3b detail drawer waitingItems targeting idle/done/paused peers never paints green .bf-detail-peer-dot--emerald and shows honest neutral standby/paused text', async () => {
    const idlePeer = makeBot({ id: 'bot-peer-idle', name: 'IdleHelper', state: 'idle' })
    const pausedPeer = makeBot({
      id: 'bot-peer-paused',
      name: 'PausedHelper',
      state: 'idle',
      paused: true
    })
    const mainBot = makeBot({ id: 'bot-waiter', name: 'WaiterLead', state: 'waiting', waitingCount: 2 })
    const detail = makeDetail({
      botId: mainBot.id,
      name: mainBot.name,
      state: 'waiting',
      waitingItems: [
        makeWaitingItem({
          uid: 'w-idle-peer',
          title: 'Awaiting idle helper report',
          targetPeerBotId: idlePeer.id,
          targetPeerBotName: idlePeer.name,
          targetPeerState: 'idle'
        }),
        makeWaitingItem({
          uid: 'w-paused-peer',
          title: 'Awaiting paused helper review',
          targetPeerBotId: pausedPeer.id,
          targetPeerBotName: pausedPeer.name,
          targetPeerState: 'idle'
        })
      ]
    })

    const drawer = await mountDrawer({
      bot: mainBot,
      peers: [idlePeer, pausedPeer],
      detail,
      locale: 'zh-TW',
      initialTab: 'tasks'
    })
    try {
      assert.equal(
        drawer.host.querySelectorAll('.bf-detail-peer-dot--emerald').length,
        0,
        'Waiting row targeting idle/done/paused peer must NEVER render green .bf-detail-peer-dot--emerald'
      )
      assert.equal(
        drawer.host.querySelectorAll('.bf-detail-peer-dot').length,
        0,
        'Legacy .bf-detail-peer-dot must not be rendered on waiting rows'
      )
      const bodyText = drawer.host.querySelector('.bf-detail-body')?.textContent ?? ''
      assert.ok(
        /待機|已待機|閒置|standby|idle/i.test(bodyText),
        `Waiting row targeting idle peer must display honest neutral standby status text, got "${bodyText}"`
      )
      assert.ok(
        /暫停|已暫停|paused/i.test(bodyText),
        `Waiting row targeting paused peer must display honest paused status text, got "${bodyText}"`
      )
    } finally {
      drawer.cleanup()
    }
  })

  it('A4.1 BotFleetApp.applyPatch() does NOT call cardDetail.onBotPatched() for unrelated Bot patches, and DOES call it for the open Bot', async () => {
    const env = installFakeDom({ width: 960, height: 680, syncRaf: true })
    const g = globalThis as Record<string, unknown>
    const prevOrca = g.orca

    const alpha = makeBot({ id: 'bot-a4-alpha', name: 'AlphaOpen', state: 'running', inProgressCount: 1 })
    const beta = makeBot({ id: 'bot-a4-beta', name: 'BetaOther', state: 'idle' })
    const groups: FleetGroup[] = [{ id: 'grp-core', name: 'Core', order: 0, isCustom: true }]
    const initialSnap: FleetSnapshot = {
      seq: 1,
      generatedAt: BASE_NOW,
      groups,
      bots: [alpha, beta],
      recentCompletions: [],
      summary: computeSummary([alpha, beta]),
      autoBannerVisible: false,
      expandedGroupId: null,
      ownerAvatarDataUrl: null,
      theme: 'follow',
      viewMode: 'deck',
      degraded: { cliUnavailable: false, walWatcherActive: true }
    }

    const pluginListeners = new Map<string, Array<(payload: unknown) => void>>()
    const detailFetchCalls: string[] = []

    g.orca = {
      locale: 'en',
      on: () => ({ dispose() {} }),
      plugin: {
        on: (ev: string, fn: (payload: unknown) => void) => {
          pluginListeners.set(ev, [...(pluginListeners.get(ev) ?? []), fn])
          return { dispose() {} }
        },
        request: async (method: string, input?: Record<string, unknown>) => {
          if (method === 'fleet.connect' || method === 'fleet.snapshot') return structuredClone(initialSnap)
          if (method === 'fleet.ping') return { ok: true, activePanels: 1 }
          if (method === 'fleet.stateHistory') {
            return {
              transitions: [],
              observedStateSinceByBotId: {},
              trackingSinceAt: BASE_NOW,
              capped: false
            }
          }
          if (method === 'fleet.kanbanData') {
            return { generatedAt: BASE_NOW, seq: 1, bots: {}, automations: [], automationsStatus: 'empty' }
          }
          if (method === 'fleet.getFlowSplitRatio') return { ok: true, ratio: 0.38 }
          if (method === 'fleet.botDetail') {
            const bid = String(input?.botId ?? '')
            detailFetchCalls.push(bid)
            return makeDetail({
              botId: bid,
              name: bid === alpha.id ? alpha.name : beta.name,
              state: 'running',
              inProgressItems: [
                { uid: 'ip-a4-1', number: 1, title: 'Active job', question: null, chatId: 'c1', prLink: null }
              ]
            })
          }
          if (method === 'fleet.botChats') {
            return {
              ok: true,
              botId: String(input?.botId ?? ''),
              openChats: [],
              closedChats: [],
              openTotal: 0,
              closedTotal: 0,
              fetchedAt: BASE_NOW
            }
          }
          return { ok: true }
        }
      }
    }

    const root = new FakeElement('main')
    const app = new BotFleetApp(root as unknown as HTMLElement)
    try {
      await app.mount()
      await sleep(25)

      const appInternal = app as unknown as {
        cardDetail: CardDetailController
        openBotDetail: (bot: FleetBotNode, originEl: HTMLElement | null) => void
      }
      appInternal.openBotDetail(alpha, null)
      await sleep(25)
      assert.equal(appInternal.cardDetail.getOpenBotId(), alpha.id)

      // Spy on cardDetail.onBotPatched
      const origOnBotPatched = appInternal.cardDetail.onBotPatched.bind(appInternal.cardDetail)
      const patchedCalls: Array<FleetBotNode | null> = []
      appInternal.cardDetail.onBotPatched = (b: FleetBotNode | null) => {
        patchedCalls.push(b)
        origOnBotPatched(b)
      }
      const fetchesBefore = detailFetchCalls.length

      // Emit unrelated patch updating ONLY BetaOther
      const betaUpdated = makeBot({
        id: beta.id,
        name: beta.name,
        state: 'running',
        inProgressCount: 1,
        lastActivityAt: BASE_NOW + 5_000
      })
      const unrelatedPatch: FleetPatch = {
        seq: 2,
        generatedAt: BASE_NOW + 5_000,
        updatedBots: [betaUpdated],
        removedBotIds: [],
        summary: computeSummary([alpha, betaUpdated])
      }
      for (const fn of pluginListeners.get('fleet.patch') ?? []) fn(unrelatedPatch)
      await sleep(25)

      assert.equal(
        patchedCalls.length,
        0,
        `applyPatch() must NOT call cardDetail.onBotPatched() for unrelated Bot patch, called ${patchedCalls.length} time(s)`
      )
      assert.equal(detailFetchCalls.length, fetchesBefore, 'Unrelated patch must trigger 0 botDetail fetches')

      // Now emit patch updating AlphaOpen (the open detail Bot) -> MUST call onBotPatched
      const alphaUpdated = makeBot({
        id: alpha.id,
        name: alpha.name,
        state: 'waiting',
        waitingCount: 1,
        lastActivityAt: BASE_NOW + 9_000
      })
      const relatedPatch: FleetPatch = {
        seq: 3,
        generatedAt: BASE_NOW + 9_000,
        updatedBots: [alphaUpdated],
        removedBotIds: [],
        summary: computeSummary([alphaUpdated, betaUpdated])
      }
      for (const fn of pluginListeners.get('fleet.patch') ?? []) fn(relatedPatch)
      await sleep(25)

      assert.equal(
        patchedCalls.length,
        1,
        'applyPatch() MUST call cardDetail.onBotPatched() when the open detail Bot is updated'
      )
      assert.equal(patchedCalls[0]?.id, alpha.id)
    } finally {
      app.dispose()
      g.orca = prevOrca
      env.cleanup()
    }
  })

  it('A4.2 card-detail.ts diff fingerprint excludes generatedAt (0 body.replaceChildren on timestamp-only refresh; updates on real change)', async () => {
    const bot = makeBot({
      id: 'bot-a42-fp',
      name: 'FingerprintBot',
      state: 'running',
      runningWorkerCount: 1,
      workers: [
        makeWorker({
          id: 'wk-fp-1',
          name: 'fp-worker',
          branch: 'refs/heads/feat/fp-guard',
          taskTitle: 'Stabilize detail diffing'
        })
      ]
    })
    const baseDetail = makeDetail({
      botId: bot.id,
      name: bot.name,
      state: 'running',
      inProgressItems: [
        {
          uid: 'ip-fp-1',
          number: 12,
          title: 'Stabilize detail diffing',
          question: null,
          chatId: 'chat-fp-1',
          prLink: null
        }
      ],
      generatedAt: BASE_NOW
    })

    const drawer = await mountDrawer({ bot, detail: baseDetail, initialTab: 'tasks' })
    try {
      const bodyEl = drawer.host.querySelector('.bf-detail-body')
      assert.ok(bodyEl, 'Expected .bf-detail-body')
      const originalChild = bodyEl.firstElementChild
      assert.ok(originalChild, 'Expected rendered child inside .bf-detail-body')

      // Spy on bodyEl.replaceChildren
      let replaceCount = 0
      const origReplace = bodyEl.replaceChildren.bind(bodyEl)
      bodyEl.replaceChildren = (...nodes: Array<FakeElement | string>) => {
        replaceCount += 1
        origReplace(...nodes)
      }

      // Silent refresh with ONLY generatedAt changed -> MUST NOT rebuild body DOM!
      drawer.setDetail({ ...baseDetail, generatedAt: BASE_NOW + 45_000 })
      drawer.ctrl.onBotPatched(bot)
      await sleep(30)

      assert.equal(
        replaceCount,
        0,
        `Timestamp-only generatedAt change must NOT trigger body.replaceChildren(), called ${replaceCount} time(s)`
      )
      assert.equal(
        bodyEl.firstElementChild,
        originalChild,
        'Existing DOM node inside .bf-detail-body must remain untouched on generatedAt-only refresh'
      )

      // Silent refresh with substantive change -> MUST trigger DOM update
      drawer.setDetail({
        ...baseDetail,
        generatedAt: BASE_NOW + 90_000,
        plannedItems: [
          {
            uid: 'plan-fp-new',
            number: 13,
            title: 'Newly queued verification task',
            question: null,
            chatId: 'chat-fp-new',
            prLink: null
          }
        ]
      })
      drawer.ctrl.onBotPatched(bot)
      await sleep(30)

      assert.ok(replaceCount >= 1, 'Substantive detail change must trigger body update')
      assert.ok(
        bodyEl.textContent.includes('Newly queued verification task'),
        'Updated detail content must render after substantive change'
      )
    } finally {
      drawer.cleanup()
    }
  })
})

// ============================================================================
// Block B: Tasks Tab 100% Aligned with Main List R3
// ============================================================================

describe('Block B: Tasks tab 100% aligned with main list R3 (zero hourglass, groups, dedup, automations, done_failed)', () => {
  it('B1 abolishes legacy hourglass & peer/recent dots in source and DOM, using single-layer .bf-entity-badge (1 <svg> each)', async () => {
    const cardDetailSrc = stripJsComments(fs.readFileSync(CARD_DETAIL_FILE, 'utf8'))
    assert.equal(
      /\bcreateHourglassSvg\b/.test(cardDetailSrc),
      false,
      'card-detail.ts must have 0 references to createHourglassSvg'
    )
    assert.equal(
      /bf-hourglass-body/.test(cardDetailSrc),
      false,
      'card-detail.ts must have 0 references to bf-hourglass-body'
    )
    assert.equal(
      /bf-detail-peer-dot|bf-detail-recent-dot/.test(cardDetailSrc),
      false,
      'card-detail.ts must have 0 references to legacy .bf-detail-peer-dot or .bf-detail-recent-dot'
    )

    const peerBot = makeBot({ id: 'bot-b1-peer', name: 'B1 Peer', state: 'running', runningWorkerCount: 1 })
    const bot = makeBot({
      id: 'bot-b1-main',
      name: 'B1 Main',
      state: 'running_needs_you',
      needsYouCount: 1,
      waitingCount: 1,
      inProgressCount: 1,
      plannedCount: 1,
      runningWorkerCount: 2,
      workers: [
        makeWorker({ id: 'wk-b1-run', name: 'b1-run', state: 'working', branch: 'refs/heads/feat/b1-run' }),
        makeWorker({ id: 'wk-b1-wait', name: 'b1-wait', state: 'waiting', branch: 'refs/heads/feat/b1-wait' })
      ]
    })
    const detail = makeDetail({
      botId: bot.id,
      name: bot.name,
      state: 'running_needs_you',
      needsYouItems: [makeNeedsYouItem({ uid: 'ny-b1-1', number: 201, title: 'Confirm rollout window' })],
      waitingItems: [
        makeWaitingItem({
          uid: 'w-b1-1',
          title: 'Wait for QA signoff',
          targetPeerBotId: peerBot.id,
          targetPeerBotName: peerBot.name,
          targetPeerState: 'running'
        })
      ],
      plannedItems: [
        { uid: 'p-b1-1', number: 202, title: 'Clean deprecated flags', question: null, chatId: 'c-p1', prLink: null }
      ],
      automations: [
        makeAutomation({ id: 'a-b1-1', botId: bot.id, name: 'Hourly check', kind: 'schedule', scheduleLabel: '15 * * * *' })
      ],
      recentCompletions: [
        makeCompletion({ id: 'c-b1-1', botId: bot.id, botName: bot.name, summary: 'Shipped R3 migration' })
      ]
    })
    const chats: FleetBotChatsResponse = {
      ok: true,
      botId: bot.id,
      openChats: [
        makeChatItem({ id: 'ch-b1-home', title: 'Main Console', home: true, source: 'home', state: 'working' }),
        makeChatItem({ id: 'ch-b1-wait', title: 'Peer Sync', source: 'collab', state: 'waiting' }),
        makeChatItem({ id: 'ch-b1-side', title: 'Side Check', source: 'side', state: 'idle' })
      ],
      closedChats: [],
      openTotal: 3,
      closedTotal: 0,
      fetchedAt: BASE_NOW
    }

    const drawer = await mountDrawer({ bot, peers: [peerBot], detail, chats, initialTab: 'tasks' })
    try {
      const allowedEntities = new Set(['worker', 'item', 'chat', 'event', 'schedule', 'home'])

      const auditCurrentTab = (tabName: string) => {
        const body = drawer.host.querySelector('.bf-detail-body')!
        assert.equal(body.querySelectorAll('.bf-hourglass-body').length, 0, `${tabName}: 0 .bf-hourglass-body`)
        assert.equal(body.querySelectorAll('.bf-detail-peer-dot').length, 0, `${tabName}: 0 .bf-detail-peer-dot`)
        assert.equal(body.querySelectorAll('.bf-detail-recent-dot').length, 0, `${tabName}: 0 .bf-detail-recent-dot`)

        const badges = body.querySelectorAll('.bf-entity-badge')
        assert.ok(badges.length >= 3, `${tabName}: expected R3 .bf-entity-badge elements, found ${badges.length}`)
        for (const badge of badges) {
          const entity = badge.getAttribute('data-entity') ?? ''
          assert.equal(
            allowedEntities.has(entity),
            true,
            `${tabName}: .bf-entity-badge has unexpected data-entity="${entity}"`
          )
          assert.equal(
            badge.querySelectorAll('svg').length,
            1,
            `${tabName}: .bf-entity-badge[data-entity="${entity}"] must contain strictly 1 <svg>`
          )
        }
      }

      auditCurrentTab('Tasks')

      // Switch to Chats tab and verify zero hourglass/dots + single-layer .bf-entity-badge
      const chatsTab = drawer.host.querySelector('[data-detail-tab="chats"]')
      assert.ok(chatsTab, 'Expected Chats tab')
      chatsTab.dispatchClick(drawer.env.docListeners)
      await sleep(15)
      auditCurrentTab('Chats')
    } finally {
      drawer.cleanup()
    }
  })

  it('B2.1 renders non-empty .bf-detail-group-hd in strict order needs_you -> error -> running (single heartbeat) -> waiting -> planned_item -> automation -> done, omitting empty groups', async () => {
    const leadPeer = makeBot({ id: 'bot-b21-lead', name: 'LeadOrbit', state: 'waiting' })
    const bot = makeBot({
      id: 'bot-b21-all',
      name: 'AllSevenBot',
      state: 'running_needs_you',
      needsYouCount: 1,
      waitingCount: 1,
      inProgressCount: 1,
      plannedCount: 1,
      runningWorkerCount: 2,
      workers: [
        makeWorker({ id: 'wk-b21-err', name: 'err-wk', state: 'failed', branch: 'refs/heads/fix/crash' }),
        makeWorker({ id: 'wk-b21-run', name: 'run-wk', state: 'working', branch: 'refs/heads/feat/stream' })
      ]
    })
    const detailAll = makeDetail({
      botId: bot.id,
      name: bot.name,
      state: 'running_needs_you',
      needsYouItems: [makeNeedsYouItem({ uid: 'ny-b21', number: 301, title: 'Approve schema cutover' })],
      waitingItems: [makeWaitingItem({ uid: 'w-b21', title: 'Wait for CI matrix' })],
      plannedItems: [
        { uid: 'p-b21', number: 302, title: 'Archive telemetry logs', question: null, chatId: 'c-p21', prLink: null }
      ],
      automations: [
        makeAutomation({ id: 'auto-b21', botId: bot.id, name: 'Daily digest', kind: 'schedule', scheduleLabel: '25 9,13,17,21 * * *' })
      ],
      recentCompletions: [
        makeCompletion({ id: 'done-b21', botId: bot.id, botName: bot.name, summary: 'Merged PR #88' })
      ],
      peerEdges: [
        {
          peerBotId: leadPeer.id,
          peerBotName: leadPeer.name,
          direction: 'inbound',
          kind: 'pending',
          targetChatId: 'ch-in-21',
          topicShort: 'Help verify auth token'
        }
      ]
    })

    const drawer = await mountDrawer({ bot, peers: [leadPeer], detail: detailAll, initialTab: 'tasks' })
    try {
      const headers = drawer.host.querySelectorAll('.bf-detail-body .bf-detail-group-hd')
      const expectedOrder: readonly DetailGroupKey[] = [
        'needs_you',
        'error',
        'running',
        'waiting',
        'planned_item',
        'automation',
        'done'
      ]
      assert.equal(
        headers.length,
        expectedOrder.length,
        `Expected all 7 non-empty .bf-detail-group-hd headers, got ${headers.length}`
      )
      assert.deepEqual(
        headers.map((h) => classifyDetailGroupHeader(h)),
        [...expectedOrder],
        'All 7 non-empty .bf-detail-group-hd groups must render in exact order needs_you -> error -> running -> waiting -> planned_item -> automation -> done'
      )

      for (let i = 0; i < headers.length; i += 1) {
        const gKey = expectedOrder[i]
        assert.equal(
          hasExpectedGeoMark(headers[i], gKey),
          true,
          `.bf-detail-group-hd #${i} (${gKey}) must display R3 geometric mark`
        )
      }

      // Running header carries single heartbeat indicator; other group headers do NOT
      const runningHd = headers[2]
      const hasHeartbeatIn = (el: FakeElement): boolean =>
        /heartbeat/i.test(el.className) ||
        el.querySelectorAll('*').some((ch) => /heartbeat/i.test(ch.className))
      assert.equal(
        hasHeartbeatIn(runningHd),
        true,
        'running group header must carry single heartbeat indicator (e.g. .is-heartbeat)'
      )
      for (let i = 0; i < headers.length; i += 1) {
        if (i !== 2) {
          assert.equal(
            hasHeartbeatIn(headers[i]),
            false,
            `Non-running header "${expectedOrder[i]}" must not carry heartbeat`
          )
        }
      }
    } finally {
      drawer.cleanup()
    }

    // Empty groups MUST NOT render
    const sparseBot = makeBot({
      id: 'bot-b21-sparse',
      name: 'SparseBot',
      state: 'running',
      runningWorkerCount: 1,
      workers: [makeWorker({ id: 'wk-sp-1', name: 'sp-wk', state: 'working' })]
    })
    const sparseDrawer = await mountDrawer({
      bot: sparseBot,
      detail: makeDetail({
        botId: sparseBot.id,
        name: sparseBot.name,
        state: 'running',
        recentCompletions: [
          makeCompletion({ id: 'sp-done-1', botId: sparseBot.id, botName: sparseBot.name, summary: 'Done step' })
        ]
      }),
      initialTab: 'tasks'
    })
    try {
      const sparseHeaders = sparseDrawer.host.querySelectorAll('.bf-detail-body .bf-detail-group-hd')
      assert.deepEqual(
        sparseHeaders.map((h) => classifyDetailGroupHeader(h)),
        ['running', 'done'],
        'Empty groups must be omitted from .bf-detail-group-hd'
      )
    } finally {
      sparseDrawer.cleanup()
    }
  })

  it('B2.2 routes worker 4 states (failed->error, blocked->needs_you deduped with needsYouItems, working->running, waiting->waiting) with unified "⎇ <branch>" subtitle', async () => {
    const bot = makeBot({
      id: 'bot-b22-wk4',
      name: 'FourStateBot',
      state: 'running_needs_you',
      needsYouCount: 1,
      runningWorkerCount: 3,
      workers: [
        makeWorker({
          id: 'wk-4-fail',
          name: 'worker-fail',
          state: 'failed',
          branch: 'refs/heads/fix/oom-guard',
          taskTitle: 'Recover OOM worker'
        }),
        makeWorker({
          id: 'wk-4-blocked-dup',
          name: 'worker-blk-dup',
          state: 'blocked',
          branch: 'refs/heads/feat/schema-lock',
          taskTitle: 'Approve schema lock',
          originChatId: 'chat-ny-dup'
        }),
        makeWorker({
          id: 'wk-4-blocked-solo',
          name: 'worker-blk-solo',
          state: 'blocked',
          branch: 'refs/heads/feat/solo-gate',
          taskTitle: 'Unblock staging gate'
        }),
        makeWorker({
          id: 'wk-4-work',
          name: 'worker-work',
          state: 'working',
          branch: 'refs/heads/feat/stream-v2',
          taskTitle: 'Build stream v2'
        }),
        makeWorker({
          id: 'wk-4-wait',
          name: 'worker-wait',
          state: 'waiting',
          branch: 'refs/heads/feat/ci-hold',
          taskTitle: 'Wait for runner slot'
        })
      ]
    })
    const detail = makeDetail({
      botId: bot.id,
      name: bot.name,
      state: 'running_needs_you',
      needsYouItems: [
        makeNeedsYouItem({
          uid: 'ny-dup-401',
          number: 401,
          title: 'Approve schema lock',
          chatId: 'chat-ny-dup'
        })
      ]
    })

    const drawer = await mountDrawer({ bot, detail, initialTab: 'tasks' })
    try {
      const body = drawer.host.querySelector('.bf-detail-body')!
      const headers = body.querySelectorAll('.bf-detail-group-hd')
      assert.deepEqual(
        headers.map((h) => classifyDetailGroupHeader(h)),
        ['needs_you', 'error', 'running', 'waiting'],
        'Worker 4 states must populate needs_you, error, running, and waiting groups in order'
      )

      // Helper to gather text belonging to each group section/container
      const groupSectionText = (groupKey: DetailGroupKey): string => {
        const hd = findDetailGroupHeader(body, groupKey)
        assert.ok(hd, `Missing .bf-detail-group-hd for ${groupKey}`)
        const sec = hd.closest('section, .bf-detail-group, .bf-detail-section')
        if (sec && sec !== body) return sec.textContent
        // Flat sibling structure: collect siblings until next .bf-detail-group-hd
        const parent = hd.parentElement!
        const idx = parent.children.indexOf(hd)
        let acc = ''
        for (let i = idx + 1; i < parent.children.length; i += 1) {
          if (parent.children[i].classList.contains('bf-detail-group-hd')) break
          acc += ' ' + parent.children[i].textContent
        }
        return acc
      }

      const nyText = groupSectionText('needs_you')
      const errText = groupSectionText('error')
      const runText = groupSectionText('running')
      const waitText = groupSectionText('waiting')

      assert.ok(errText.includes('Recover OOM worker') && errText.includes('⎇ fix/oom-guard'), `error group mismatch: "${errText}"`)
      assert.ok(runText.includes('Build stream v2') && runText.includes('⎇ feat/stream-v2'), `running group mismatch: "${runText}"`)
      assert.ok(waitText.includes('Wait for runner slot') && waitText.includes('⎇ feat/ci-hold'), `waiting group mismatch: "${waitText}"`)
      assert.ok(nyText.includes('Approve schema lock'), `needs_you group missing item: "${nyText}"`)
      assert.ok(nyText.includes('Unblock staging gate') && nyText.includes('⎇ feat/solo-gate'), `needs_you missing solo blocked worker: "${nyText}"`)

      // Deduplication check: "Approve schema lock" MUST NOT appear twice in needs_you!
      const dupMatches = nyText.match(/Approve schema lock/g) ?? []
      assert.equal(
        dupMatches.length,
        1,
        `Blocked worker matching Needs You item must be deduplicated (expected 1 occurrence, got ${dupMatches.length})`
      )
      assert.equal(body.textContent.includes('refs/heads/'), false, 'refs/heads/ prefix must be stripped')
    } finally {
      drawer.cleanup()
    }
  })

  it('B2.3 routes inbound pending edge to end of running (data-entity="chat") with assisted Lead Bot subtitle, NEVER into waiting', async () => {
    const leadBot = makeBot({ id: 'bot-b23-lead', name: 'NimbusCommander', state: 'waiting' })
    const helperBot = makeBot({
      id: 'bot-b23-helper',
      name: 'PrismHelper',
      state: 'running',
      runningWorkerCount: 1,
      workers: [
        makeWorker({
          id: 'wk-b23-own',
          name: 'own-worker',
          state: 'working',
          branch: 'refs/heads/feat/local-task',
          taskTitle: 'Own local worker task'
        })
      ]
    })
    const detail = makeDetail({
      botId: helperBot.id,
      name: helperBot.name,
      state: 'running',
      peerEdges: [
        {
          peerBotId: leadBot.id,
          peerBotName: leadBot.name,
          direction: 'inbound',
          kind: 'pending',
          targetChatId: 'chat-inbound-777',
          topicShort: 'Inspect TLS handshake logs'
        }
      ]
    })

    const drawer = await mountDrawer({
      bot: helperBot,
      peers: [leadBot],
      detail,
      initialTab: 'tasks'
    })
    try {
      const body = drawer.host.querySelector('.bf-detail-body')!
      // No waitingItems/waiting workers/outbound pending -> waiting header MUST NOT exist!
      assert.equal(
        findDetailGroupHeader(body, 'waiting'),
        null,
        'Inbound pending edge must NEVER create or appear inside waiting group'
      )
      assert.ok(
        findDetailGroupHeader(body, 'running'),
        'Inbound pending edge must route into running group'
      )

      const fullText = body.textContent
      const ownPos = fullText.indexOf('Own local worker task')
      const inboundPos = fullText.indexOf('Inspect TLS handshake logs')
      assert.ok(ownPos >= 0 && inboundPos > ownPos, 'Inbound pending row must appear at the end of running after own workers')
      assert.ok(
        fullText.includes('NimbusCommander'),
        'Inbound pending row subtitle must name the assisted Lead Bot'
      )

      const chatRunningBadges = body.querySelectorAll(
        '.bf-entity-badge[data-entity="chat"][data-visual-state="running"]'
      )
      assert.ok(
        chatRunningBadges.length >= 1,
        'Inbound pending row must render blue-framed .bf-entity-badge[data-entity="chat"][data-visual-state="running"]'
      )
    } finally {
      drawer.cleanup()
    }
  })

  it('B2.4 merges & deduplicates waitingItems + outbound pending by (peerBotId, chatId) without swallowing uncovered edges, with 0 nested <button>', async () => {
    const peerA = makeBot({ id: 'bot-b24-peer-a', name: 'AmberReviewer', state: 'running' })
    const peerB = makeBot({ id: 'bot-b24-peer-b', name: 'CobaltAuditor', state: 'running' })
    const mainBot = makeBot({
      id: 'bot-b24-lead',
      name: 'MainLead',
      state: 'running_needs_you',
      needsYouCount: 1,
      waitingCount: 3
    })
    const detail = makeDetail({
      botId: mainBot.id,
      name: mainBot.name,
      state: 'running_needs_you',
      needsYouItems: [makeNeedsYouItem({ uid: 'ny-b24-1', number: 501, title: 'Confirm budget cap' })],
      waitingItems: [
        makeWaitingItem({
          uid: 'w-b24-overlap',
          title: 'Review API contract',
          chatId: 'chat-overlap-101',
          targetPeerBotId: peerA.id,
          targetPeerBotName: peerA.name,
          targetPeerState: 'running'
        })
      ],
      peerEdges: [
        // 1. Overlapping (same peerA + same chatId) -> MUST deduplicate!
        {
          peerBotId: peerA.id,
          peerBotName: peerA.name,
          direction: 'outbound',
          kind: 'pending',
          targetChatId: 'chat-overlap-101',
          topicShort: 'Review API contract'
        },
        // 2. Uncovered edge on peerB -> MUST NOT be swallowed!
        {
          peerBotId: peerB.id,
          peerBotName: peerB.name,
          direction: 'outbound',
          kind: 'pending',
          targetChatId: 'chat-distinct-202',
          topicShort: 'Verify failover runbook'
        },
        // 3. Uncovered second parallel thread on same peerA (different chatId) -> MUST NOT be swallowed!
        {
          peerBotId: peerA.id,
          peerBotName: peerA.name,
          direction: 'outbound',
          kind: 'pending',
          targetChatId: 'chat-distinct-303',
          topicShort: 'Audit second schema branch'
        }
      ],
      recentCompletions: [
        makeCompletion({
          id: 'comp-b24-pr',
          botId: mainBot.id,
          botName: mainBot.name,
          summary: 'Merged PR #91',
          prLink: { label: 'PR #91', url: 'https://github.com/acme/repo/pull/91' }
        })
      ]
    })

    const drawer = await mountDrawer({
      bot: mainBot,
      peers: [peerA, peerB],
      detail,
      withNyStore: true,
      initialTab: 'tasks'
    })
    try {
      const body = drawer.host.querySelector('.bf-detail-body')!
      const text = body.textContent

      // All 3 unique waiting entries must appear; overlapping one appears only once
      assert.equal(
        (text.match(/Review API contract/g) ?? []).length,
        1,
        'Overlapping (peerBotId, chatId) outbound pending edge must be deduplicated against waitingItems'
      )
      assert.ok(
        text.includes('Verify failover runbook'),
        'Uncovered outbound pending edge on another peer MUST NOT be swallowed when waitingItems is non-empty'
      )
      assert.ok(
        text.includes('Audit second schema branch'),
        'Uncovered outbound pending edge with distinct chatId on same peer MUST NOT be swallowed'
      )

      // Strict HTML5 validity red line: 0 nested <button> anywhere in the entire detail drawer!
      assert.equal(
        drawer.host.querySelectorAll('button button').length,
        0,
        'Detail drawer DOM must contain strictly 0 nested <button> elements'
      )
    } finally {
      drawer.cleanup()
    }
  })

  it('B2.5 renders planned_item (clicking prioritizes item.chatId) AND automation (event/schedule badges + localized humanized subtitles)', async () => {
    const bot = makeBot({ id: 'bot-b25-plan', name: 'ChronosPlanner', state: 'planned', plannedCount: 1 })
    const detail = makeDetail({
      botId: bot.id,
      name: bot.name,
      state: 'planned',
      plannedItems: [
        {
          uid: 'plan-b25-1',
          number: 601,
          title: 'Backfill archival indexes',
          question: null,
          chatId: 'chat-planned-priority-601',
          prLink: null
        }
      ],
      automations: [
        makeAutomation({
          id: 'auto-b25-evt',
          botId: bot.id,
          name: 'Release webhook hook',
          kind: 'event',
          scheduleLabel: 'webhook:call'
        }),
        makeAutomation({
          id: 'auto-b25-sched',
          botId: bot.id,
          name: 'Hourly drift monitor',
          kind: 'schedule',
          scheduleLabel: '15 * * * *'
        })
      ]
    })

    const zhDrawer = await mountDrawer({ bot, detail, locale: 'zh-TW', initialTab: 'tasks' })
    const enDrawer = await mountDrawer({ bot, detail, locale: 'en', initialTab: 'tasks' })
    try {
      const zhBody = zhDrawer.host.querySelector('.bf-detail-body')!
      const enBody = enDrawer.host.querySelector('.bf-detail-body')!

      assert.ok(findDetailGroupHeader(zhBody, 'planned_item'), 'Expected planned_item .bf-detail-group-hd (○)')
      assert.ok(findDetailGroupHeader(zhBody, 'automation'), 'Expected automation .bf-detail-group-hd (⚡)')
      assert.ok(zhBody.querySelector('.bf-entity-badge[data-entity="event"]'), 'Expected event entity badge')
      assert.ok(zhBody.querySelector('.bf-entity-badge[data-entity="schedule"]'), 'Expected schedule entity badge')

      // Must humanize raw webhook:call and 15 * * * * (and localize between en & zh-TW)
      assert.equal(zhBody.textContent.includes('webhook:call'), false, 'webhook:call must be humanized')
      assert.equal(zhBody.textContent.includes('15 * * * *'), false, '15 * * * * must be humanized')
      assert.notEqual(
        zhBody.textContent,
        enBody.textContent,
        'Planned & automation subtitles/headers must localize across locales (en vs zh-TW)'
      )

      // Clicking planned item prioritizes item.chatId (does NOT fall back to onFocusBot)
      const plannedRow =
        zhBody.querySelector('[data-item-uid="plan-b25-1"]') ??
        zhBody.querySelectorAll('button').find((b) => b.textContent.includes('Backfill archival indexes'))
      assert.ok(plannedRow, 'Expected clickable planned item row')
      plannedRow.dispatchClick(zhDrawer.env.docListeners)
      await sleep(15)
      const jumpedToChat =
        zhDrawer.focusNeedsYouCalls.some((c) => c.chatId === 'chat-planned-priority-601') ||
        zhDrawer.focusBotChatCalls.some((c) => c.chatId === 'chat-planned-priority-601')
      assert.equal(
        jumpedToChat,
        true,
        'Clicking planned item with chatId must prioritize jumping to item.chatId'
      )
      assert.equal(zhDrawer.focusBotCalls.length, 0, 'Must not fall back to onFocusBot when item.chatId is set')
    } finally {
      zhDrawer.cleanup()
      enDrawer.cleanup()
    }
  })

  it('B2.6 flags failed recentCompletions with data-visual-state="done_failed" and .bf-fail-badge (▲), while success rows have 0 .bf-fail-badge', async () => {
    const bot = makeBot({ id: 'bot-b26-done', name: 'VerifierBot', state: 'running', runningWorkerCount: 1 })
    const detail = makeDetail({
      botId: bot.id,
      name: bot.name,
      state: 'running',
      inProgressItems: [
        { uid: 'ip-b26', number: 1, title: 'Active task', question: null, chatId: 'c-ip', prLink: null }
      ],
      recentCompletions: [
        makeCompletion({
          id: 'comp-b26-fail',
          botId: bot.id,
          botName: bot.name,
          summary: 'E2E checkout suite crashed',
          outcome: 'failed',
          readAt: null
        }),
        makeCompletion({
          id: 'comp-b26-ok',
          botId: bot.id,
          botName: bot.name,
          summary: 'Published SDK v1.4',
          outcome: 'success',
          readAt: null
        })
      ]
    })

    const drawer = await mountDrawer({ bot, detail, isCvd: true, initialTab: 'tasks' })
    try {
      const body = drawer.host.querySelector('.bf-detail-body')!
      const failBadge = body.querySelector('.bf-entity-badge[data-visual-state="done_failed"]')
      assert.ok(failBadge, 'Failed completion must render .bf-entity-badge[data-visual-state="done_failed"]')

      const failPills = body.querySelectorAll('.bf-fail-badge')
      assert.equal(
        failPills.length,
        1,
        `Expected strictly 1 .bf-fail-badge (only on failed completion, NOT on success), got ${failPills.length}`
      )
      assert.equal(
        hasExpectedGeoMark(failPills[0], 'error'),
        true,
        '.bf-fail-badge must contain ▲ error geometry'
      )

      // Failed row itself must NOT carry CVD ✓ success glyph
      const failRow = failPills[0].closest('.bf-detail-recent-item, .bf-detail-row, button, div')
      assert.ok(failRow)
      assert.equal(
        failRow.textContent.includes('✓'),
        false,
        'Failed completion row must NEVER display success checkmark ✓'
      )

      // Success completion row must use done_unread / done_read
      assert.ok(
        body.querySelector('.bf-entity-badge[data-visual-state="done_unread"], .bf-entity-badge[data-visual-state="done_read"]'),
        'Success completion must render done_unread/done_read entity badge'
      )
    } finally {
      drawer.cleanup()
    }
  })
})

// ============================================================================
// Block C: Chats Tab 100% Aligned with R3 + CVD 3A + Zero Swallowed States
// ============================================================================

describe('Block C: Chats tab 100% aligned with R3 + CVD 3A + zero swallowed states', () => {
  it('C1 & C2 render single-layer .bf-entity-badge (home 16x16/1.55 wireframe), preserve honest states on home/collab, and place collab peer avatar on the right', async () => {
    const peerBot = makeBot({ id: 'bot-c1-peer', name: 'KestrelReviewer', state: 'running' })
    const bot = makeBot({
      id: 'bot-c1-main',
      name: 'ChatMainBot',
      state: 'running',
      peerEdges: [
        {
          peerBotId: peerBot.id,
          peerBotName: peerBot.name,
          direction: 'outbound',
          kind: 'pending',
          targetChatId: 'chat-c1-collab-blk',
          topicShort: 'Approve API change'
        },
        {
          peerBotId: peerBot.id,
          peerBotName: peerBot.name,
          direction: 'outbound',
          kind: 'pending',
          targetChatId: 'chat-c1-collab-wait',
          topicShort: 'Wait for QA check'
        }
      ]
    })

    const chats: FleetBotChatsResponse = {
      ok: true,
      botId: bot.id,
      openChats: [
        makeChatItem({
          id: 'chat-c1-home-work',
          title: 'Primary Home Working',
          home: true,
          source: 'home',
          state: 'working',
          summary: 'Compiling telemetry patch'
        }),
        makeChatItem({
          id: 'chat-c1-home-fail',
          title: 'Primary Home Failed Turn',
          home: true,
          source: 'home',
          state: 'idle',
          summary: 'Deploy aborted',
          lastTurn: { state: 'settled', at: BASE_NOW - 10_000, outcome: 'failure' }
        }),
        makeChatItem({
          id: 'chat-c1-collab-blk',
          title: 'Collab Blocked Thread',
          source: 'collab',
          state: 'blocked',
          summary: 'KestrelReviewer'
        }),
        makeChatItem({
          id: 'chat-c1-collab-wait',
          title: 'Collab Waiting Thread',
          source: 'collab',
          state: 'waiting',
          summary: 'KestrelReviewer'
        }),
        makeChatItem({
          id: 'chat-c1-side-unread',
          title: 'Side Unread Report',
          source: 'side',
          state: 'unread',
          summary: 'Summary ready'
        })
      ],
      closedChats: [],
      openTotal: 5,
      closedTotal: 0,
      fetchedAt: BASE_NOW
    }

    const drawer = await mountDrawer({
      bot,
      peers: [peerBot],
      detail: makeDetail({ botId: bot.id, name: bot.name, state: 'running', peerEdges: bot.peerEdges }),
      chats,
      initialTab: 'chats'
    })
    try {
      const findRow = (chatId: string): FakeElement => {
        const r = drawer.host.querySelector(`[data-chat-id="${chatId}"]`)
        assert.ok(r, `Expected chat row [data-chat-id="${chatId}"]`)
        return r
      }

      // 1. Home + working: data-entity="home", 16x16 / stroke-width=1.55 wireframe, honest working/running visual state
      const homeWorkRow = findRow('chat-c1-home-work')
      const homeWorkBadge = homeWorkRow.querySelector('.bf-entity-badge')
      assert.ok(homeWorkBadge, 'home chat row must use .bf-entity-badge')
      assert.equal(homeWorkBadge.getAttribute('data-entity'), 'home', 'home chat must set data-entity="home"')
      const homeWorkVs = homeWorkBadge.getAttribute('data-visual-state')
      assert.equal(
        homeWorkVs === 'running' || homeWorkVs === 'working',
        true,
        `home chat must NOT swallow working state (expected data-visual-state="running", got "${homeWorkVs}")`
      )
      const homeSvg = homeWorkBadge.querySelector('svg')
      assert.ok(homeSvg, 'home badge must contain inline <svg>')
      assert.equal(homeWorkBadge.querySelectorAll('svg').length, 1, 'home badge must have strictly 1 <svg>')
      const is16x16 =
        homeSvg.getAttribute('viewBox') === '0 0 16 16' ||
        (homeSvg.getAttribute('width') === '16' && homeSvg.getAttribute('height') === '16')
      assert.equal(
        is16x16,
        true,
        `home wireframe svg must use 16x16 viewBox or width/height="16" (got viewBox="${homeSvg.getAttribute('viewBox')}")`
      )
      const hasStroke155 =
        homeSvg.getAttribute('stroke-width') === '1.55' ||
        homeSvg.querySelectorAll('*').some((child) => child.getAttribute('stroke-width') === '1.55')
      assert.equal(
        hasStroke155,
        true,
        'home wireframe svg (or its geometric child element) must declare stroke-width="1.55"'
      )

      // 2. Home + idle + failure: must NOT swallow failure state
      const homeFailBadge = findRow('chat-c1-home-fail').querySelector('.bf-entity-badge')
      assert.ok(homeFailBadge)
      assert.equal(homeFailBadge.getAttribute('data-entity'), 'home')
      const failVs = homeFailBadge.getAttribute('data-visual-state')
      assert.equal(
        failVs === 'error' || failVs === 'done_failed',
        true,
        `home chat with failure outcome must NOT swallow failure state, got data-visual-state="${failVs}"`
      )

      // 3. Collab + blocked: data-entity="chat", honest needs_you/blocked visual state, peer avatar placed on RIGHT (after .bf-chat-mid)
      const collabBlkRow = findRow('chat-c1-collab-blk')
      const collabMain = collabBlkRow.querySelector('.bf-chat-main')!
      const collabBadge = collabMain.querySelector('.bf-entity-badge')
      assert.ok(collabBadge, 'collab chat row must retain left .bf-entity-badge (never replaced by peer avatar)')
      assert.equal(collabBadge.getAttribute('data-entity'), 'chat')
      const collabBlkVs = collabBadge.getAttribute('data-visual-state')
      assert.equal(
        collabBlkVs === 'needs_you' || collabBlkVs === 'blocked',
        true,
        `collab chat must NOT swallow blocked state, got data-visual-state="${collabBlkVs}"`
      )

      const peerAvatar = collabBlkRow.querySelector(`[data-avatar-bot="${peerBot.id}"]`)
      const midEl = collabMain.querySelector('.bf-chat-mid')!
      assert.ok(peerAvatar, 'collab chat row must still render peer Bot avatar')
      assert.equal(collabBadge.contains(peerAvatar), false, 'peer avatar must NOT be nested inside left .bf-entity-badge')

      // Verify DOM order inside .bf-chat-main: left badge < .bf-chat-mid < peer avatar
      const mainTopChildren = collabMain.children
      const badgeIdx = mainTopChildren.findIndex((c) => c === collabBadge || c.contains(collabBadge))
      const midIdx = mainTopChildren.findIndex((c) => c === midEl || c.contains(midEl))
      const avatarIdx = mainTopChildren.findIndex((c) => c === peerAvatar || c.contains(peerAvatar))
      assert.ok(
        badgeIdx >= 0 && midIdx > badgeIdx && avatarIdx > midIdx,
        `Expected left badge (${badgeIdx}) -> .bf-chat-mid (${midIdx}) -> right peer avatar (${avatarIdx})`
      )

      // 4. Collab + waiting: honest waiting state
      const collabWaitBadge = findRow('chat-c1-collab-wait').querySelector('.bf-entity-badge')
      assert.ok(collabWaitBadge)
      assert.equal(collabWaitBadge.getAttribute('data-entity'), 'chat')
      assert.equal(
        collabWaitBadge.getAttribute('data-visual-state'),
        'waiting',
        'collab chat must NOT swallow waiting state'
      )

      // 5. Side + unread: data-entity="chat", done_unread / unread
      const sideUnreadBadge = findRow('chat-c1-side-unread').querySelector('.bf-entity-badge')
      assert.ok(sideUnreadBadge)
      assert.equal(sideUnreadBadge.getAttribute('data-entity'), 'chat')
      const sideUnreadVs = sideUnreadBadge.getAttribute('data-visual-state')
      assert.equal(
        sideUnreadVs === 'done_unread' || sideUnreadVs === 'unread',
        true,
        `side unread chat must reflect unread state, got data-visual-state="${sideUnreadVs}"`
      )
    } finally {
      drawer.cleanup()
    }
  })

  it('C3 renders R3 isomorphic geometric status marks at start of .bf-chat-meta (blocked=◆, working=●, waiting=❚❚, unread=✓, idle+failure=▲ .bf-fail-badge, idle+interruption=◌ never ❚❚, pure idle=none)', async () => {
    const bot = makeBot({ id: 'bot-c3-meta', name: 'MetaGeoBot', state: 'running' })
    const chats: FleetBotChatsResponse = {
      ok: true,
      botId: bot.id,
      openChats: [
        makeChatItem({ id: 'c3-blk', title: 'Blocked Chat', state: 'blocked', summary: 'Waiting owner' }),
        makeChatItem({ id: 'c3-wrk', title: 'Working Chat', state: 'working', summary: 'Building bundle' }),
        makeChatItem({ id: 'c3-wat', title: 'Waiting Chat', state: 'waiting', summary: 'Waiting peer' }),
        makeChatItem({ id: 'c3-unr', title: 'Unread Chat', state: 'unread', summary: 'Report ready' }),
        makeChatItem({
          id: 'c3-fail',
          title: 'Failed Turn Chat',
          state: 'idle',
          summary: 'Step failed',
          lastTurn: { state: 'settled', at: BASE_NOW - 8_000, outcome: 'failure' }
        }),
        makeChatItem({
          id: 'c3-int',
          title: 'Interrupted Turn Chat',
          state: 'idle',
          summary: 'Stopped midway',
          lastTurn: { state: 'settled', at: BASE_NOW - 9_000, outcome: 'interruption' }
        }),
        makeChatItem({
          id: 'c3-idle',
          title: 'Pure Idle Chat',
          state: 'idle',
          summary: 'All quiet'
        })
      ],
      closedChats: [],
      openTotal: 7,
      closedTotal: 0,
      fetchedAt: BASE_NOW
    }

    const drawer = await mountDrawer({
      bot,
      detail: makeDetail({ botId: bot.id, name: bot.name, state: 'running' }),
      chats,
      initialTab: 'chats'
    })
    try {
      const getMetaLead = (chatId: string): { meta: FakeElement; lead: FakeElement } => {
        const meta = drawer.host.querySelector(`[data-chat-id="${chatId}"] .bf-chat-meta`)
        assert.ok(meta, `Expected .bf-chat-meta for ${chatId}`)
        const lead = meta.children[0] ?? meta
        return { meta, lead }
      }

      const blk = getMetaLead('c3-blk')
      assert.ok(hasExpectedGeoMark(blk.lead, 'needs_you'), `blocked .bf-chat-meta start must have ◆ geometry, got "${blk.meta.textContent}"`)

      const wrk = getMetaLead('c3-wrk')
      assert.ok(hasExpectedGeoMark(wrk.lead, 'running'), `working .bf-chat-meta start must have ● geometry, got "${wrk.meta.textContent}"`)

      const wat = getMetaLead('c3-wat')
      assert.ok(hasExpectedGeoMark(wat.lead, 'waiting'), `waiting .bf-chat-meta start must have ❚❚ geometry, got "${wat.meta.textContent}"`)

      const unr = getMetaLead('c3-unr')
      assert.ok(hasExpectedGeoMark(unr.lead, 'done'), `unread .bf-chat-meta start must have ✓ geometry, got "${unr.meta.textContent}"`)

      const fail = getMetaLead('c3-fail')
      const failBadge = fail.meta.querySelector('.bf-fail-badge')
      assert.ok(failBadge, 'idle+failure .bf-chat-meta must render .bf-fail-badge')
      assert.equal(fail.lead === failBadge || fail.lead.contains(failBadge), true, 'idle+failure .bf-fail-badge must be at start of .bf-chat-meta')
      assert.equal(hasExpectedGeoMark(failBadge, 'error'), true, 'idle+failure .bf-fail-badge must render ▲ geometry')

      const intr = getMetaLead('c3-int')
      assert.equal(intr.meta.textContent.includes('❚❚'), false, 'idle+interruption MUST NEVER reuse ❚❚')
      assert.equal(
        hasExpectedGeoMark(intr.lead, 'interruption'),
        true,
        `idle+interruption must render ◌ geometry, got "${intr.meta.textContent}"`
      )

      // Pure idle must NOT prepend an extra state status badge before .bf-chat-summary
      const idle = getMetaLead('c3-idle')
      assert.equal(
        idle.lead.classList.contains('bf-chat-summary') || idle.lead.classList.contains('bf-chat-time'),
        true,
        `Pure idle .bf-chat-meta must not prepend an extra status mark, got first child "${idle.lead.className}"`
      )
      assert.equal(/[◆●❚❚✓▲◌]/.test(idle.meta.textContent), false, 'Pure idle .bf-chat-meta must contain no status glyph')
    } finally {
      drawer.cleanup()
    }
  })

  it('C4 locks getChatsTabPriorityIndicator and getChatStateCvdGlyph to R3 geometry (error/failure=▲, blocked=◆, working=●, waiting=❚❚, unread=✓)', async () => {
    const bot = makeBot({
      id: 'bot-c4-cvd',
      name: 'CvdGeoBot',
      state: 'running',
      runningWorkerCount: 1,
      workers: [makeWorker({ id: 'wk-c4', name: 'c4-wk', state: 'working' })]
    })

    // Verify getChatStateCvdGlyph directly (exported function or controller method)
    const testGlyphs = (fn: (state: string) => string) => {
      assert.equal(fn('blocked'), '◆', 'getChatStateCvdGlyph("blocked") must be ◆ (not old ▲)')
      assert.equal(fn('working'), '●', 'getChatStateCvdGlyph("working") must be ●')
      assert.equal(fn('waiting'), '❚❚', 'getChatStateCvdGlyph("waiting") must be ❚❚ (not old ◆)')
      assert.equal(fn('unread'), '✓', 'getChatStateCvdGlyph("unread") must be ✓ (not old ■)')
    }

    const scenarios: Array<{ label: string; chat: FleetBotChatItem; expectedGlyph: string }> = [
      {
        label: 'failure/error',
        chat: makeChatItem({
          id: 'c4-fail',
          title: 'Failed chat',
          state: 'idle',
          lastTurn: { state: 'settled', at: BASE_NOW - 5_000, outcome: 'failure' }
        }),
        expectedGlyph: '▲'
      },
      {
        label: 'blocked',
        chat: makeChatItem({ id: 'c4-blk', title: 'Blocked chat', state: 'blocked' }),
        expectedGlyph: '◆'
      },
      {
        label: 'working',
        chat: makeChatItem({ id: 'c4-wrk', title: 'Working chat', state: 'working' }),
        expectedGlyph: '●'
      },
      {
        label: 'waiting',
        chat: makeChatItem({ id: 'c4-wat', title: 'Waiting chat', state: 'waiting' }),
        expectedGlyph: '❚❚'
      },
      {
        label: 'unread',
        chat: makeChatItem({ id: 'c4-unr', title: 'Unread chat', state: 'unread' }),
        expectedGlyph: '✓'
      }
    ]

    for (const sc of scenarios) {
      const drawer = await mountDrawer({
        bot,
        detail: makeDetail({ botId: bot.id, name: bot.name, state: 'running' }),
        chats: {
          ok: true,
          botId: bot.id,
          openChats: [sc.chat],
          closedChats: [],
          openTotal: 1,
          closedTotal: 0,
          fetchedAt: BASE_NOW
        },
        isCvd: true,
        initialTab: 'tasks'
      })
      try {
        const ctrlAny = drawer.ctrl as unknown as Record<string, unknown>
        if (sc.label === 'failure/error') {
          const exportedGlyphFn = (cardDetailMod as Record<string, unknown>).getChatStateCvdGlyph
          const glyphFn =
            typeof exportedGlyphFn === 'function'
              ? (exportedGlyphFn as (s: string) => string)
              : typeof ctrlAny.getChatStateCvdGlyph === 'function'
                ? (s: string) => (ctrlAny.getChatStateCvdGlyph as (x: string) => string).call(drawer.ctrl, s)
                : null
          assert.ok(glyphFn, 'Expected getChatStateCvdGlyph helper or method')
          testGlyphs(glyphFn)
        }

        if (typeof ctrlAny.getChatsTabPriorityIndicator === 'function') {
          const ind = (
            ctrlAny.getChatsTabPriorityIndicator as () => { tone: string; cvdGlyph: string } | null
          ).call(drawer.ctrl)
          assert.ok(ind, `getChatsTabPriorityIndicator() must return indicator for ${sc.label}`)
          assert.equal(
            ind.cvdGlyph,
            sc.expectedGlyph,
            `getChatsTabPriorityIndicator() for ${sc.label} must return cvdGlyph="${sc.expectedGlyph}", got "${ind.cvdGlyph}"`
          )
        }

        // Also assert rendered CVD indicator on Chats tab button
        const chatsTab = drawer.host.querySelector('[data-detail-tab="chats"]')!
        const cvdEl = chatsTab.querySelector('.bf-detail-tab-cvd')
        assert.ok(cvdEl, `Expected .bf-detail-tab-cvd on Chats tab for ${sc.label}`)
        assert.equal(
          cvdEl.textContent.trim(),
          sc.expectedGlyph,
          `Rendered CVD tab indicator for ${sc.label} must be "${sc.expectedGlyph}", got "${cvdEl.textContent}"`
        )
      } finally {
        drawer.cleanup()
      }
    }
  })
})

// ============================================================================
// Block D: Detail Drawer UX Reduction, IME Protection & Static Red Lines
// ============================================================================

describe('Block D: UX reduction, IME anti-interruption, truncation/autoLandTab & static red lines', () => {
  it('D1 removes .bf-detail-footer & .bf-detail-info-icon, places main-chat CTA in header, shows clear tab text & exact total count when waiting>0 && planned>0 + automations', async () => {
    const bot = makeBot({
      id: 'bot-d1-hdr',
      name: 'HeaderSlimBot',
      state: 'waiting',
      waitingCount: 1,
      plannedCount: 2,
      runningWorkerCount: 1,
      specialty: 'Payment settlement and reconciliation specialist',
      workers: [makeWorker({ id: 'wk-d1-1', name: 'd1-wk', state: 'working' })]
    })
    const detail = makeDetail({
      botId: bot.id,
      name: bot.name,
      roleSummary: 'Payment settlement and reconciliation specialist',
      state: 'waiting',
      waitingItems: [makeWaitingItem({ uid: 'w-d1-1', title: 'Wait for audit sign-off' })],
      plannedItems: [
        { uid: 'p-d1-1', number: 1, title: 'Plan task A', question: null, chatId: null, prLink: null },
        { uid: 'p-d1-2', number: 2, title: 'Plan task B', question: null, chatId: null, prLink: null }
      ],
      automations: [
        makeAutomation({ id: 'a-d1-1', botId: bot.id, name: 'Hook A', kind: 'event', scheduleLabel: 'webhook:call' }),
        makeAutomation({ id: 'a-d1-2', botId: bot.id, name: 'Cron B', kind: 'schedule', scheduleLabel: '15 * * * *' })
      ]
    })
    const chats: FleetBotChatsResponse = {
      ok: true,
      botId: bot.id,
      openChats: [makeChatItem({ id: 'c-d1-1', title: 'Home', home: true, source: 'home' })],
      closedChats: [],
      openTotal: 4,
      closedTotal: 0,
      fetchedAt: BASE_NOW
    }

    const drawer = await mountDrawer({ bot, detail, chats, locale: 'zh-TW', initialTab: 'tasks' })
    try {
      // 1. 0 .bf-detail-footer
      assert.equal(
        drawer.host.querySelectorAll('.bf-detail-footer').length,
        0,
        'Bottom 48px .bf-detail-footer must be completely removed'
      )

      // 2. 0 dead .bf-detail-info-icon
      assert.equal(
        drawer.host.querySelectorAll('.bf-detail-info-icon').length,
        0,
        'Non-interactive .bf-detail-info-icon must be removed'
      )

      // 3. Dual tabs display clear localized text + exact total count (1 working + 1 waiting + 2 planned + 2 automations = 6)
      const tasksTab = drawer.host.querySelector('[data-detail-tab="tasks"]')!
      const chatsTab = drawer.host.querySelector('[data-detail-tab="chats"]')!
      assert.ok(tasksTab.textContent.includes('任務'), `Tasks tab must show clear text label "任務", got "${tasksTab.textContent}"`)
      assert.match(
        tasksTab.textContent,
        /(?<!\d)6(?!\d)/,
        `Tasks tab count must include working(1)+waiting(1)+planned(2)+automations(2)=6 even when waiting>0, got "${tasksTab.textContent}"`
      )
      assert.ok(chatsTab.textContent.includes('視窗'), `Chats tab must show clear text label "視窗", got "${chatsTab.textContent}"`)
      assert.match(chatsTab.textContent, /(?<!\d)4(?!\d)/, `Chats tab must display openTotal=4, got "${chatsTab.textContent}"`)

      // 4. Header top-right Main Chat ("主對話 ↗") button navigates to Home Chat & closes drawer
      const header = drawer.host.querySelector('.bf-detail-header')!
      const homeBtn = header
        .querySelectorAll('button')
        .find(
          (b) =>
            !b.hasAttribute('data-detail-tab') &&
            (b.textContent.includes('主對話') || (b.getAttribute('aria-label') ?? '').includes('主對話'))
        )
      assert.ok(homeBtn, `Expected clickable "主對話 ↗" button inside .bf-detail-header, header text: "${header.textContent}"`)
      homeBtn.dispatchClick(drawer.env.docListeners)
      await sleep(20)
      assert.equal(drawer.focusBotCalls.length, 1, 'Header main-chat CTA must invoke onFocusBot')
      assert.equal(drawer.focusBotCalls[0].id, bot.id)
    } finally {
      drawer.cleanup()
    }
  })

  it('D2 auto-expands 1st non-dispatched Needs You item, respects manual collapse on silent refresh, and defers silent refresh while focus is inside [data-ny-reply-panel] or IME isComposing', async () => {
    const bot = makeBot({
      id: 'bot-d2-ny',
      name: 'NeedsYouBot',
      state: 'needs_you',
      needsYouCount: 2,
      needsYouItems: [
        makeNeedsYouItem({ uid: 'ny-d2-1', number: 701, title: 'Approve shard migration' }),
        makeNeedsYouItem({ uid: 'ny-d2-2', number: 702, title: 'Confirm rollback window' })
      ]
    })
    const detail = makeDetail({
      botId: bot.id,
      name: bot.name,
      state: 'needs_you',
      needsYouItems: bot.needsYouItems
    })

    const drawer = await mountDrawer({
      bot,
      detail,
      withNyStore: true,
      initialTab: 'tasks'
    })
    try {
      await sleep(30)
      // 1. First non-dispatched item (#701) auto-expands on initial open
      assert.equal(
        drawer.nyStore.isOpen('drawer', bot.id, 701),
        true,
        'Initial drawer open must auto-expand 1st non-dispatched Needs You item (#701)'
      )
      assert.equal(drawer.nyStore.isOpen('drawer', bot.id, 702), false, '2nd item (#702) stays collapsed')
      const panelEl = drawer.host.querySelector('[data-ny-reply-panel="701"]')
      assert.ok(panelEl, 'Auto-expanded item #701 must render [data-ny-reply-panel="701"]')

      // 2. Focus inside [data-ny-reply-panel] -> silent refresh MUST defer without replacing panel or blurring textarea!
      const textarea = panelEl.querySelector('textarea')
      assert.ok(textarea, 'Expected <textarea> inside free_text [data-ny-reply-panel="701"]')
      textarea.focus()
      assert.equal(document.activeElement, textarea)

      drawer.setDetail({
        ...detail,
        plannedItems: [
          { uid: 'p-d2-deferred', number: 799, title: 'Deferred planned arrival', question: null, chatId: null, prLink: null }
        ]
      })
      drawer.ctrl.onBotPatched(bot)
      await sleep(30)

      assert.equal(
        drawer.host.querySelector('[data-ny-reply-panel="701"]'),
        panelEl,
        'Silent refresh while focus is inside [data-ny-reply-panel] must defer and NOT rebuild panel DOM'
      )
      assert.equal(
        drawer.host.querySelector('[data-ny-reply-panel="701"] textarea'),
        textarea,
        'Silent refresh must preserve exact <textarea> node while focused'
      )
      assert.equal(textarea.focused, true, 'Silent refresh must NOT blur focused <textarea>')
      assert.equal(
        drawer.host.textContent.includes('Deferred planned arrival'),
        false,
        'Deferred silent update must wait until user leaves reply panel'
      )

      // 3. IME compositionstart while inside panel/drawer -> still deferred until compositionend + blur
      textarea.dispatchEventWithBubble('compositionstart', {}, drawer.env.docListeners)
      drawer.setDetail({
        ...detail,
        plannedItems: [
          { uid: 'p-d2-ime', number: 800, title: 'IME deferred item', question: null, chatId: null, prLink: null }
        ]
      })
      drawer.ctrl.onBotPatched(bot)
      await sleep(30)
      assert.equal(
        drawer.host.querySelector('[data-ny-reply-panel="701"] textarea'),
        textarea,
        'Silent refresh during IME composition must NEVER destroy <textarea>'
      )
      assert.equal(drawer.host.textContent.includes('IME deferred item'), false)

      // Exit IME + leave reply panel -> deferred silent refresh flushes cleanly
      textarea.dispatchEventWithBubble('compositionend', {}, drawer.env.docListeners)
      textarea.blur()
      await sleep(80)
      assert.ok(
        drawer.host.textContent.includes('IME deferred item'),
        'Deferred silent refresh must flush after compositionend and focusout'
      )

      // 4. Manual collapse -> subsequent silent refresh MUST NOT auto-reopen #701!
      const toggleBtn = drawer.host.querySelector('[data-ny-toggle="701"]')
      assert.ok(toggleBtn, 'Expected toggle button for #701')
      toggleBtn.dispatchClick(drawer.env.docListeners)
      await sleep(20)
      assert.equal(drawer.nyStore.isOpen('drawer', bot.id, 701), false, 'Manual click collapses #701')

      drawer.setDetail({
        ...detail,
        plannedItems: [
          { uid: 'p-d2-after-collapse', number: 801, title: 'After manual collapse item', question: null, chatId: null, prLink: null }
        ]
      })
      drawer.ctrl.onBotPatched(bot)
      await sleep(30)
      assert.equal(
        drawer.nyStore.isOpen('drawer', bot.id, 701),
        false,
        'After manual collapse, silent refresh MUST NOT auto-reopen Needs You item #701'
      )
    } finally {
      drawer.cleanup()
    }

    // 5. When 1st item (#701) is already dispatched_waiting, initial open skips it and auto-expands #702!
    const drawerSkipDispatched = await mountDrawer({
      bot,
      detail,
      withNyStore: true,
      itemDetailByNum: {
        701: makeItemDetailSuccess(bot.id, 701, {
          pendingReply: { askEventId: `evt-ask-${bot.id}-701`, sentAt: BASE_NOW - 5_000 }
        }),
        702: makeItemDetailSuccess(bot.id, 702)
      },
      initialTab: 'tasks'
    })
    try {
      // Mark #701 dispatched_waiting before reopening drawer
      drawerSkipDispatched.ctrl.close()
      await sleep(180)
      drawerSkipDispatched.nyStore.toggle('drawer', {
        botId: bot.id,
        itemNumber: 701,
        itemUid: 'ny-d2-1',
        title: 'Approve shard migration',
        question: null,
        chatId: 'chat-ny-d2-1'
      })
      await sleep(30)
      assert.equal(
        drawerSkipDispatched.nyStore.getEntry(bot.id, 701)?.phase,
        'dispatched_waiting',
        'Precondition: #701 must be dispatched_waiting'
      )
      // Collapse any open panel and re-open drawer cleanly
      if (drawerSkipDispatched.nyStore.isOpen('drawer', bot.id, 701)) {
        drawerSkipDispatched.nyStore.toggle('drawer', {
          botId: bot.id,
          itemNumber: 701,
          itemUid: 'ny-d2-1',
          title: 'Approve shard migration',
          question: null,
          chatId: 'chat-ny-d2-1'
        })
      }
      drawerSkipDispatched.ctrl.open(bot, null, { initialTab: 'tasks' })
      await sleep(35)

      assert.equal(
        drawerSkipDispatched.nyStore.isOpen('drawer', bot.id, 701),
        false,
        'Already dispatched_waiting item #701 must NOT be auto-expanded'
      )
      assert.equal(
        drawerSkipDispatched.nyStore.isOpen('drawer', bot.id, 702),
        true,
        'Initial open must skip dispatched_waiting #701 and auto-expand next eligible item #702'
      )
    } finally {
      drawerSkipDispatched.cleanup()
    }
  })

  it('D3 enforces truncation rules (active groups never truncated; low-priority <=6 show all without +1 orphan; >=7 show 5 + expand) and autoLandTab rules', async () => {
    // Part 1: Active groups (>5 items each) MUST render ALL items with 0 expand button
    const activeBot = makeBot({
      id: 'bot-d3-active',
      name: 'BusyBot',
      state: 'running_needs_you',
      needsYouCount: 6,
      waitingCount: 6,
      runningWorkerCount: 7,
      workers: Array.from({ length: 7 }, (_, i) =>
        makeWorker({
          id: `wk-d3-${i + 1}`,
          name: `busy-wk-${i + 1}`,
          state: 'working',
          branch: `refs/heads/feat/busy-${i + 1}`,
          taskTitle: `ActiveWorkerTask_${i + 1}`
        })
      )
    })
    const activeDetail = makeDetail({
      botId: activeBot.id,
      name: activeBot.name,
      state: 'running_needs_you',
      needsYouItems: Array.from({ length: 6 }, (_, i) =>
        makeNeedsYouItem({ uid: `ny-d3-${i + 1}`, number: 900 + i, title: `ActiveNyItem_${i + 1}` })
      ),
      waitingItems: Array.from({ length: 6 }, (_, i) =>
        makeWaitingItem({ uid: `w-d3-${i + 1}`, title: `ActiveWaitItem_${i + 1}` })
      )
    })

    const activeDrawer = await mountDrawer({ bot: activeBot, detail: activeDetail, initialTab: 'tasks' })
    try {
      const body = activeDrawer.host.querySelector('.bf-detail-body')!
      for (let i = 1; i <= 7; i += 1) {
        assert.ok(body.textContent.includes(`ActiveWorkerTask_${i}`), `Missing ActiveWorkerTask_${i}`)
      }
      for (let i = 1; i <= 6; i += 1) {
        assert.ok(body.textContent.includes(`ActiveNyItem_${i}`), `Missing ActiveNyItem_${i}`)
        assert.ok(body.textContent.includes(`ActiveWaitItem_${i}`), `Missing ActiveWaitItem_${i}`)
      }
      assert.equal(
        body.querySelectorAll('.bf-detail-expand-btn, .bf-detail-ny-expand-more').length,
        0,
        'Active groups (needs_you/error/running/waiting) must NEVER truncate or render expand buttons'
      )
    } finally {
      activeDrawer.cleanup()
    }

    // Part 2A: Low-priority groups with EXACTLY 6 items -> show ALL 6, ZERO "▾ +1" orphan button!
    const lowBot = makeBot({ id: 'bot-d3-low', name: 'LowPrioBot', state: 'planned', plannedCount: 6 })
    const detailSix = makeDetail({
      botId: lowBot.id,
      name: lowBot.name,
      state: 'planned',
      plannedItems: Array.from({ length: 6 }, (_, i) => ({
        uid: `p6-${i + 1}`,
        number: i + 1,
        title: `PlanSix_${i + 1}`,
        question: null,
        chatId: null,
        prLink: null
      })),
      automations: Array.from({ length: 6 }, (_, i) =>
        makeAutomation({
          id: `a6-${i + 1}`,
          botId: lowBot.id,
          name: `AutoSix_${i + 1}`,
          kind: 'schedule',
          scheduleLabel: '15 * * * *'
        })
      ),
      recentCompletions: Array.from({ length: 6 }, (_, i) =>
        makeCompletion({
          id: `d6-${i + 1}`,
          botId: lowBot.id,
          botName: lowBot.name,
          summary: `DoneSix_${i + 1}`
        })
      )
    })

    const sixDrawer = await mountDrawer({ bot: lowBot, detail: detailSix, initialTab: 'tasks' })
    try {
      const body = sixDrawer.host.querySelector('.bf-detail-body')!
      for (let i = 1; i <= 6; i += 1) {
        assert.ok(body.textContent.includes(`PlanSix_${i}`), `6-item planned group must show PlanSix_${i}`)
        assert.ok(body.textContent.includes(`AutoSix_${i}`), `6-item automation group must show AutoSix_${i}`)
        assert.ok(body.textContent.includes(`DoneSix_${i}`), `6-item done group must show DoneSix_${i}`)
      }
      assert.equal(
        body.textContent.includes('+1'),
        false,
        '6-item low-priority groups must NEVER render a "▾ +1" orphan expand button'
      )
      assert.equal(body.querySelectorAll('.bf-detail-expand-btn').length, 0, 'Expected 0 expand buttons at count=6')
    } finally {
      sixDrawer.cleanup()
    }

    // Part 2B: Low-priority groups with 7 items -> show 5 initially + expand button (+2)
    const detailSeven = makeDetail({
      botId: lowBot.id,
      name: lowBot.name,
      state: 'planned',
      plannedItems: Array.from({ length: 7 }, (_, i) => ({
        uid: `p7-${i + 1}`,
        number: i + 1,
        title: `PlanSeven_${i + 1}`,
        question: null,
        chatId: null,
        prLink: null
      })),
      automations: Array.from({ length: 7 }, (_, i) =>
        makeAutomation({
          id: `a7-${i + 1}`,
          botId: lowBot.id,
          name: `AutoSeven_${i + 1}`,
          kind: 'schedule',
          scheduleLabel: '15 * * * *'
        })
      ),
      recentCompletions: Array.from({ length: 7 }, (_, i) =>
        makeCompletion({
          id: `d7-${i + 1}`,
          botId: lowBot.id,
          botName: lowBot.name,
          summary: `DoneSeven_${i + 1}`
        })
      )
    })

    const sevenDrawer = await mountDrawer({ bot: lowBot, detail: detailSeven, initialTab: 'tasks' })
    try {
      const body = sevenDrawer.host.querySelector('.bf-detail-body')!
      assert.ok(body.textContent.includes('PlanSeven_5'), 'Expected 5th planned item visible initially')
      assert.equal(body.textContent.includes('PlanSeven_6'), false, '6th planned item must be collapsed when total=7')
      assert.ok(body.textContent.includes('AutoSeven_5'), 'Expected 5th automation visible initially')
      assert.equal(body.textContent.includes('AutoSeven_6'), false, '6th automation must be collapsed when total=7')
      assert.ok(body.textContent.includes('DoneSeven_5'), 'Expected 5th done item visible initially')
      assert.equal(body.textContent.includes('DoneSeven_6'), false, '6th done item must be collapsed when total=7')

      const expandBtns = body
        .querySelectorAll('button')
        .filter((b) => b.classList.contains('bf-detail-expand-btn') || /\+\s*2\b/.test(b.textContent))
      assert.equal(expandBtns.length, 3, `Expected 3 expand buttons (planned/automation/done), got ${expandBtns.length}`)
      assert.equal(
        expandBtns.every((b) => b.textContent.includes('+2')),
        true,
        'Each 7-item group expand button must indicate +2 remaining'
      )
    } finally {
      sevenDrawer.cleanup()
    }

    // Part 3: autoLandTab rules (no explicit initialTab!)
    // 3a. Idle Bot with ONLY old recentCompletions -> MUST auto-land on "chats"!
    const idleWithCompletionsBot = makeBot({ id: 'bot-d3-idle-old', name: 'IdleOldDone', state: 'idle' })
    const idleDrawer = await mountDrawer({
      bot: idleWithCompletionsBot,
      detail: makeDetail({
        botId: idleWithCompletionsBot.id,
        name: idleWithCompletionsBot.name,
        state: 'idle',
        recentCompletions: [
          makeCompletion({
            id: 'old-comp-1',
            botId: idleWithCompletionsBot.id,
            botName: idleWithCompletionsBot.name,
            summary: 'Yesterday finished job',
            completedAt: BASE_NOW - 3_600_000,
            readAt: BASE_NOW - 3_000_000
          })
        ]
      }),
      chats: {
        ok: true,
        botId: idleWithCompletionsBot.id,
        openChats: [makeChatItem({ id: 'ch-idle-home', title: 'Home', home: true, source: 'home' })],
        closedChats: [],
        openTotal: 1,
        closedTotal: 0,
        fetchedAt: BASE_NOW
      }
    })
    try {
      assert.equal(
        idleDrawer.ctrl.getState().activeTab,
        'chats',
        'Idle Bot with only old recentCompletions (0 active/planned/automations) must auto-land on "chats" tab'
      )
      assert.equal(
        idleDrawer.host.querySelector('[data-detail-tab="chats"]')?.getAttribute('aria-selected'),
        'true'
      )
    } finally {
      idleDrawer.cleanup()
    }

    // 3b. Idle Bot with 1 automation (0 active, 0 planned) -> MUST auto-land on "tasks"!
    const idleWithAutoBot = makeBot({ id: 'bot-d3-idle-auto', name: 'ScheduledIdle', state: 'idle' })
    const autoDrawer = await mountDrawer({
      bot: idleWithAutoBot,
      detail: makeDetail({
        botId: idleWithAutoBot.id,
        name: idleWithAutoBot.name,
        state: 'idle',
        automations: [
          makeAutomation({
            id: 'auto-land-1',
            botId: idleWithAutoBot.id,
            name: 'Nightly probe',
            kind: 'schedule',
            scheduleLabel: '15 * * * *'
          })
        ]
      })
    })
    try {
      assert.equal(
        autoDrawer.ctrl.getState().activeTab,
        'tasks',
        'Bot with scheduled automation must auto-land on "tasks" tab'
      )
    } finally {
      autoDrawer.cleanup()
    }
  })

  it('D4.1 locks narrow viewport width formula, static .bf-detail-group-hd (no top:36px) & CVD .bf-detail-scrim backdrop-filter:none', () => {
    // 1. Drawer width formula: Math.min(380, Math.max(280, safeW - 24)) (<=360px uses safeW - 16)
    // Exact boundary values where Math.max(280, safeW - 16) and pure safeW - 16 agree 100%:
    const exactWidthCases: Array<[number, number]> = [
      [296, 280],
      [320, 304],
      [360, 344],
      [361, 337],
      [400, 376],
      [500, 380]
    ]
    for (const [vpW, expectedW] of exactWidthCases) {
      const rect = computeDetailCardRect(vpW, 640)
      assert.equal(
        rect.w,
        expectedW,
        `computeDetailCardRect(${vpW}, 640).w expected ${expectedW}, got ${rect.w}`
      )
      assert.ok(
        vpW - rect.w >= 16,
        `computeDetailCardRect(${vpW}, 640) must leave >=16px scrim visible, left ${vpW - rect.w}px`
      )
    }
    // Ultra-narrow 290px viewport: accept both pure safeW-16 (274) and 280px min-clamp (280) while leaving scrim >= 10px
    const rect290 = computeDetailCardRect(290, 640)
    assert.ok(
      rect290.w >= 274 && rect290.w <= 280 && 290 - rect290.w >= 10,
      `computeDetailCardRect(290, 640).w must be in [274, 280] with >=10px scrim, got ${rect290.w}`
    )

    // 2. CSS checks: .bf-detail-group-hd position: static (no sticky/floating top: 36px) & CVD .bf-detail-scrim backdrop-filter: none
    const stylesCss = stripCssComments(fs.readFileSync(STYLES_CSS_FILE, 'utf8'))
    const unifiedCss = stripCssComments(fs.readFileSync(UNIFIED_STAGE_CSS_FILE, 'utf8'))
    const combinedCss = `${stylesCss}\n${unifiedCss}`
    const cardDetailSrc = stripJsComments(fs.readFileSync(CARD_DETAIL_FILE, 'utf8'))

    const groupHdBlocks = findNonEmptyBlocksForSelector(combinedCss, '.bf-detail-group-hd')
    assert.ok(
      groupHdBlocks.length > 0,
      'CSS must define non-empty rule(s) for .bf-detail-group-hd'
    )
    const groupHdDecls = groupHdBlocks.flatMap((b) => parseCssDeclarations(b.body))
    assert.equal(
      groupHdDecls.some((d) => d.prop === 'position' && /\b(?:sticky|fixed|absolute)\b/i.test(d.value)),
      false,
      '.bf-detail-group-hd must NOT use sticky/fixed/absolute positioning'
    )
    assert.equal(
      groupHdDecls.some((d) => d.prop === 'top' && /36px/i.test(d.value)),
      false,
      '.bf-detail-group-hd must NOT declare floating top: 36px'
    )
    const composesStickyListHd = /bf-list-group-hd/.test(cardDetailSrc)
    if (composesStickyListHd) {
      assert.equal(
        groupHdDecls.some((d) => d.prop === 'position' && /\bstatic\b/i.test(d.value)),
        true,
        '.bf-detail-group-hd must explicitly override position: static when composed with .bf-list-group-hd'
      )
    }

    const cvdScrimBlocks = parseCssBlocks(combinedCss).filter(
      (b) =>
        !b.header.startsWith('@') &&
        b.header.split(',').some((s) => {
          const ns = normSel(s)
          return ns.includes('data-bf-theme="cvd"') && ns.includes('.bf-detail-scrim')
        })
    )
    assert.ok(cvdScrimBlocks.length > 0, 'CSS must define CVD rule for html[data-bf-theme="cvd"] .bf-detail-scrim')
    assert.equal(
      cvdScrimBlocks
        .flatMap((b) => parseCssDeclarations(b.body))
        .some((d) => d.prop === 'backdrop-filter' && /\bnone\b/i.test(d.value)),
      true,
      'CVD .bf-detail-scrim must declare backdrop-filter: none'
    )
  })

  it('D4.2 preserves static hygiene (0 innerHTML/rAF/transition:all/feGaussianBlur), 3 light-theme luminance >= 0.55, 11-locale 100% key parity & orca-plugin.json baseline', async () => {
    const stylesCss = stripCssComments(fs.readFileSync(STYLES_CSS_FILE, 'utf8'))
    const unifiedCss = stripCssComments(fs.readFileSync(UNIFIED_STAGE_CSS_FILE, 'utf8'))
    const nyCss = stripCssComments(fs.readFileSync(NEEDS_YOU_CSS_FILE, 'utf8'))
    const combinedCss = `${stylesCss}\n${unifiedCss}`
    const groupHdBlocks = findNonEmptyBlocksForSelector(combinedCss, '.bf-detail-group-hd')
    const groupHdDecls = groupHdBlocks.flatMap((b) => parseCssDeclarations(b.body))

    // 1. Static hygiene: 0 innerHTML, 0 rAF in unified-flow-stage.ts & 0 persistent rAF loop in drawer,
    //    0 transition: all, 0 feGaussianBlur
    for (const file of [CARD_DETAIL_FILE, APP_FILE, UNIFIED_STAGE_FILE]) {
      const code = stripJsComments(fs.readFileSync(file, 'utf8'))
      assert.equal(
        /\.(?:innerHTML|outerHTML)\b|insertAdjacentHTML\s*\(/.test(code),
        false,
        `0 innerHTML/outerHTML/insertAdjacentHTML allowed in ${path.basename(file)}`
      )
      assert.equal(
        /feGaussianBlur/i.test(code),
        false,
        `0 feGaussianBlur allowed in ${path.basename(file)}`
      )
    }
    assert.equal(
      /\brequestAnimationFrame\s*\(/.test(stripJsComments(fs.readFileSync(UNIFIED_STAGE_FILE, 'utf8'))),
      false,
      '0 requestAnimationFrame allowed in unified-flow-stage.ts'
    )
    for (const [name, css] of [
      ['styles.css', stylesCss],
      ['unified-flow-stage.css', unifiedCss],
      ['needs-you-reply.css', nyCss]
    ] as const) {
      assert.equal(
        /\btransition(?:-property)?\s*:\s*[^;{}]*\ball\b/i.test(css),
        false,
        `0 transition: all allowed in ${name}`
      )
      assert.equal(/feGaussianBlur/i.test(css), false, `0 feGaussianBlur allowed in ${name}`)
    }

    // Runtime 0 persistent rAF loop check on open detail drawer
    const rafBot = makeBot({ id: 'bot-d4-raf', name: 'ZeroRafBot', state: 'running' })
    const rafDrawer = await mountDrawer({
      bot: rafBot,
      detail: makeDetail({ botId: rafBot.id, name: rafBot.name, state: 'running' }),
      initialTab: 'tasks',
      syncRaf: false
    })
    try {
      rafDrawer.env.flushRaf()
      rafDrawer.env.flushRaf()
      assert.equal(
        rafDrawer.env.getPendingRafCount(),
        0,
        'Open detail drawer must NOT schedule any persistent requestAnimationFrame loop'
      )
    } finally {
      rafDrawer.cleanup()
    }

    // 4. 3 light-theme selectors luminance >= 0.55 (same-source algorithm as task-list-r3-b1.test.ts)
    const lightSelectors = [
      'html.light[data-bf-theme="follow"]',
      'html.light:not([data-bf-theme])',
      'html[data-bf-theme="glass-light"]'
    ]
    const allStylesBlocks = parseCssBlocks(combinedCss)
    const rootTokens = extractCssCustomProperties(findNonEmptyBlocksForSelector(combinedCss, ':root'))
    const backFaceBgDecls = allStylesBlocks
      .filter(
        (b) =>
          !b.header.startsWith('@') &&
          b.header.split(',').some((raw) => normSel(raw) === '.bf-detail-face--back')
      )
      .flatMap((b) => parseCssDeclarations(b.body))
      .filter((d) => d.prop === 'background' || d.prop === 'background-color')

    for (const selector of lightSelectors) {
      const themeBlocks = findNonEmptyBlocksForSelector(combinedCss, selector)
      assert.ok(themeBlocks.length > 0, `Expected non-empty light-theme block for "${selector}"`)
      const themeTokens = new Map<string, string>(rootTokens)
      for (const [k, v] of extractCssCustomProperties(themeBlocks)) themeTokens.set(k, v)

      // Check .bf-detail-face--back resolved luminance >= 0.55
      const backOverrides = allStylesBlocks
        .filter(
          (b) =>
            !b.header.startsWith('@') &&
            b.header.split(',').some((s) => {
              const ns = normSel(s)
              return ns.includes(selector) && ns.includes('.bf-detail-face--back')
            })
        )
        .flatMap((b) => parseCssDeclarations(b.body))
        .filter((d) => d.prop === 'background' || d.prop === 'background-color')
      const effBackDecls = backOverrides.length > 0 ? backOverrides : backFaceBgDecls
      assert.ok(effBackDecls.length > 0, `Light theme "${selector}": .bf-detail-face--back must resolve background`)
      const resolvedBack = resolveCssVars(effBackDecls[effBackDecls.length - 1].value, themeTokens)
      const backLum = extractColorLuminances(resolvedBack)
      assert.ok(backLum.luminances.length > 0, `Light theme "${selector}": could not resolve concrete color for "${resolvedBack}"`)
      for (const lum of backLum.luminances) {
        assert.ok(lum >= 0.55, `Light theme "${selector}": .bf-detail-face--back luminance=${lum.toFixed(2)} (< 0.55)`)
      }

      // If .bf-detail-group-hd declares an explicit non-transparent background, verify luminance >= 0.55 too
      const groupOverrides = allStylesBlocks
        .filter(
          (b) =>
            !b.header.startsWith('@') &&
            b.header.split(',').some((s) => {
              const ns = normSel(s)
              return ns.includes(selector) && ns.includes('.bf-detail-group-hd')
            })
        )
        .flatMap((b) => parseCssDeclarations(b.body))
        .filter((d) => d.prop === 'background' || d.prop === 'background-color')
      const baseGroupBgs = groupHdDecls.filter((d) => d.prop === 'background' || d.prop === 'background-color')
      const effGroupBgs = groupOverrides.length > 0 ? groupOverrides : baseGroupBgs
      if (effGroupBgs.length > 0) {
        const resolvedHd = resolveCssVars(effGroupBgs[effGroupBgs.length - 1].value, themeTokens)
        const hdLum = extractColorLuminances(resolvedHd)
        if (!hdLum.isTransparentKeyword && hdLum.luminances.length > 0) {
          for (const lum of hdLum.luminances) {
            assert.ok(lum >= 0.55, `Light theme "${selector}": .bf-detail-group-hd luminance=${lum.toFixed(2)} (< 0.55)`)
          }
        }
      }
    }

    // 5. Exact 11 locales with 100% key parity vs en.ts
    const localeFiles = fs.readdirSync(LOCALES_DIR).filter((f) => f.endsWith('.ts')).sort()
    assert.equal(localeFiles.length, 11, `Expected 11 locale files, got ${localeFiles.length}`)
    assert.equal(SUPPORTED_LOCALES.length, 11)
    const enKeys = Object.keys(MESSAGES.en).sort()
    for (const locale of SUPPORTED_LOCALES) {
      const bundle = MESSAGES[locale]
      assert.deepEqual(
        Object.keys(bundle).sort(),
        enKeys,
        `11-locale 100% key parity mismatch between en.ts and ${locale}.ts`
      )
    }

    // 6. orca-plugin.json baseline invariants (0 capability/contribution drift, resilient to version bumps)
    const manifest = JSON.parse(fs.readFileSync(MANIFEST_FILE, 'utf8')) as {
      manifestVersion: number
      execution: string
      pluginApi: number
      capabilities: Array<{ kind: string }>
      contributes: {
        panels: Array<{ id: string }>
        commands: Array<{ id: string }>
        statusBarItems: Array<{ id: string }>
        events: Array<{ on: string }>
      }
    }
    assert.equal(manifest.manifestVersion, 2)
    assert.equal(manifest.execution, 'trusted-worker')
    assert.equal(manifest.pluginApi, 1)
    assert.deepEqual(
      manifest.capabilities.map((c) => c.kind),
      [...BASELINE_CAPABILITIES],
      'orca-plugin.json capabilities must remain exact 4 baseline entries'
    )
    assert.deepEqual(
      manifest.contributes.events.map((e) => e.on),
      ['agent.status.changed', 'workspace.created', 'workspace.removed', 'workspace.changed']
    )
    assert.deepEqual(
      manifest.contributes.panels.map((p) => p.id),
      ['fleet']
    )
  })
})
