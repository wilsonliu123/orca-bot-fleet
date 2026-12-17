import type {} from 'orca/frame'
import {
  type AvatarPayload,
  type FleetBotNode,
  type FleetGroupsStoreV1,
  type FleetPatch,
  type FleetSnapshot,
  isSafeExternalUrl
} from '../protocol.ts'
import {
  type LocaleCode,
  type UiMessages,
  getLocalizedGroupName,
  getMessages,
  resolveHostLocale
} from './i18n.ts'
import {
  type BotLayoutNode,
  type GroupSummaryNode,
  type LayoutResult,
  type LeafLayoutNode,
  type LensMode,
  computeTopologyLayout
} from './layout.ts'

const SKELETON_DELAY_MS = 180
const SKELETON_MIN_HOLD_MS = 300
const HEARTBEAT_MS = 15_000
const UNDO_TOAST_MS = 6_000

interface UndoState {
  message: string
  previousStore: FleetGroupsStoreV1
  timer: ReturnType<typeof setTimeout>
}

interface PopoverState {
  kind: 'bot-menu' | 'group-menu' | 'leaf-stack' | 'new-group'
  anchorX: number
  anchorY: number
  botId?: string
  groupId?: string
  inlineInputOpen?: boolean
  inlineMode?: 'create' | 'rename'
  draftValue?: string
}

const FALLBACK_COLORS = [
  '#3b82f6',
  '#10b981',
  '#8b5cf6',
  '#f59e0b',
  '#ec4899',
  '#06b6d4',
  '#6366f1',
  '#14b8a6'
]

function computeInitials(name: string): string {
  const cleaned = name.trim()
  if (!cleaned) return 'B'
  const parts = cleaned.split(/[\s\-_/]+/).filter(Boolean)
  if (parts.length >= 2) {
    return ((Array.from(parts[0])[0] ?? '') + (Array.from(parts[1])[0] ?? '')).toUpperCase()
  }
  const chars = Array.from(cleaned)
  if (chars.length === 1) return chars[0].toUpperCase()
  if (/[\u4e00-\u9fff]/.test(chars[0])) return chars[0]
  return (chars[0] + chars[1]).toUpperCase()
}

function pickColor(seed: string, preferred?: string | null): string {
  if (preferred && /^#[0-9a-fA-F]{3,8}$/.test(preferred.trim())) return preferred.trim()
  let h = 2166136261
  for (let i = 0; i < seed.length; i += 1) {
    h ^= seed.charCodeAt(i)
    h = Math.imul(h, 16777619)
  }
  return FALLBACK_COLORS[Math.abs(h) % FALLBACK_COLORS.length]
}

function el<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  className?: string,
  text?: string
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag)
  if (className) node.className = className
  if (text !== undefined) node.textContent = text
  return node
}

function svgEl<K extends keyof SVGElementTagNameMap>(tag: K): SVGElementTagNameMap[K] {
  return document.createElementNS('http://www.w3.org/2000/svg', tag)
}

class BotFleetApp {
  private readonly root: HTMLElement
  private snapshot: FleetSnapshot | null = null
  private lens: LensMode = 'overview'
  private selectedGroupId: string | null = null
  private activePage = 0
  private idlePage = 0
  private filterNeedsYouOnly = false
  private organizeMode = false
  private searchOpen = false
  private searchQuery = ''
  private popover: PopoverState | null = null
  private undoState: UndoState | null = null
  private lastFocusedBeforeOverlay: HTMLElement | null = null
  private draggingBotId: string | null = null
  private isComposing = false
  private renderDeferred = false
  private lensTransitionTimer: ReturnType<typeof setTimeout> | null = null
  private inLensTransition = false

  // Anti-flicker loading state
  private loading = true
  private showSkeleton = false
  private skeletonShownAt = 0
  private skeletonDelayTimer: ReturnType<typeof setTimeout> | null = null
  private skeletonHoldTimer: ReturnType<typeof setTimeout> | null = null

  // Dimensions & ResizeObserver
  private width = 340
  private height = 540
  private rafPending = false

  // Lazy avatar cache (botId -> AvatarPayload)
  private readonly avatarCache = new Map<string, AvatarPayload>()
  private readonly avatarPending = new Set<string>()
  private heartbeatTimer: ReturnType<typeof setInterval> | null = null

  constructor(root: HTMLElement) {
    this.root = root
  }

  private getCurrentLocale(): LocaleCode {
    const orcaLocale = typeof orca !== 'undefined' ? orca.locale : null
    const docLang = typeof document !== 'undefined' ? document.documentElement?.lang : null
    const navLang =
      typeof navigator !== 'undefined'
        ? navigator.language || navigator.languages?.[0] || null
        : null
    return resolveHostLocale({
      orcaLocale,
      documentLang: docLang,
      navigatorLanguage: navLang
    })
  }

  private getMsg(): { locale: LocaleCode; msg: UiMessages } {
    const locale = this.getCurrentLocale()
    return { locale, msg: getMessages(locale) }
  }

  init(): void {
    this.measureRoot()
    this.setupResizeObserver()
    this.setupGlobalEvents()
    this.startLoadingSkeletonTimer()
    this.subscribeWorkerEvents()
    void this.connectAndLoad()
    this.startHeartbeat()
  }

  private measureRoot(): void {
    const rect = this.root.getBoundingClientRect()
    if (rect.width >= 200) this.width = Math.floor(rect.width)
    if (rect.height >= 200) this.height = Math.floor(rect.height)
  }

  private setupResizeObserver(): void {
    if (typeof ResizeObserver === 'undefined') return
    const ro = new ResizeObserver((entries) => {
      for (const entry of entries) {
        const nextW = Math.floor(entry.contentRect.width)
        const nextH = Math.floor(entry.contentRect.height)
        if (nextW >= 200 && nextH >= 200 && (nextW !== this.width || nextH !== this.height)) {
          this.width = nextW
          this.height = nextH
          this.scheduleRender()
        }
      }
    })
    ro.observe(this.root)
  }

  private isTextInputActive(): boolean {
    const active = document.activeElement
    if (!(active instanceof HTMLInputElement)) return false
    return active.classList.contains('bf-search-input') || active.classList.contains('bf-inline-input')
  }

  private shouldDeferLiveRender(): boolean {
    return this.draggingBotId !== null || this.isComposing || this.isTextInputActive()
  }

  private flushDeferredRenderIfReady(): void {
    if (this.renderDeferred && !this.shouldDeferLiveRender()) {
      this.renderDeferred = false
      this.scheduleRender()
    }
  }

  private scheduleRender(fromLiveUpdate = false): void {
    if (fromLiveUpdate && this.shouldDeferLiveRender()) {
      this.renderDeferred = true
      return
    }
    if (this.rafPending) return
    this.rafPending = true
    requestAnimationFrame(() => {
      this.rafPending = false
      if (fromLiveUpdate && this.shouldDeferLiveRender()) {
        this.renderDeferred = true
        return
      }
      this.renderDeferred = false
      this.render()
    })
  }

  private startLoadingSkeletonTimer(): void {
    this.skeletonDelayTimer = setTimeout(() => {
      this.skeletonDelayTimer = null
      if (this.loading) {
        this.showSkeleton = true
        this.skeletonShownAt = Date.now()
        this.render()
      }
    }, SKELETON_DELAY_MS)
  }

  private finishLoading(snap: FleetSnapshot): void {
    this.snapshot = snap
    if (snap.expandedGroupId && snap.groups.some((g) => g.id === snap.expandedGroupId)) {
      this.selectedGroupId = snap.expandedGroupId
      this.lens = 'group'
    }
    const finalize = () => {
      this.loading = false
      this.showSkeleton = false
      this.render()
    }
    if (this.skeletonDelayTimer) {
      clearTimeout(this.skeletonDelayTimer)
      this.skeletonDelayTimer = null
    }
    if (this.showSkeleton) {
      const elapsed = Date.now() - this.skeletonShownAt
      const remaining = SKELETON_MIN_HOLD_MS - elapsed
      if (remaining > 0) {
        this.skeletonHoldTimer = setTimeout(() => {
          this.skeletonHoldTimer = null
          finalize()
        }, remaining)
        return
      }
    }
    finalize()
  }

  private subscribeWorkerEvents(): void {
    orca.plugin.on('fleet.patch', (patch: FleetPatch) => {
      this.applyPatch(patch)
    })
    orca.on('theme', ({ colorScheme }) => {
      document.documentElement.classList.toggle('light', colorScheme === 'light')
      document.documentElement.classList.toggle('dark', colorScheme === 'dark')
    })
  }

  private async connectAndLoad(): Promise<void> {
    try {
      const snap = await orca.plugin.request('fleet.connect', {
        visible: document.visibilityState !== 'hidden'
      })
      this.finishLoading(snap)
    } catch {
      try {
        const snap = await orca.plugin.request('fleet.snapshot', { forceRefresh: true })
        this.finishLoading(snap)
      } catch {
        this.loading = false
        this.showSkeleton = false
        this.render()
      }
    }
  }

  private startHeartbeat(): void {
    this.heartbeatTimer = setInterval(() => {
      const visible = document.visibilityState !== 'hidden'
      void orca.plugin.request('fleet.ping', { visible }).catch(() => {})
    }, HEARTBEAT_MS)

    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'hidden') {
        void orca.plugin.request('fleet.ping', { visible: false }).catch(() => {})
      } else {
        void orca.plugin
          .request('fleet.connect', { visible: true })
          .then((snap) => {
            this.snapshot = snap
            this.render()
          })
          .catch(() => {})
      }
    })

    const onUnload = () => {
      if (this.heartbeatTimer) clearInterval(this.heartbeatTimer)
      void orca.plugin.request('fleet.disconnect', undefined).catch(() => {})
    }
    window.addEventListener('pagehide', onUnload)
    window.addEventListener('beforeunload', onUnload)
  }

  private applyPatch(patch: FleetPatch): void {
    if (!this.snapshot) return
    if (patch.seq <= this.snapshot.seq) return

    const byId = new Map<string, FleetBotNode>()
    for (const bot of this.snapshot.bots) byId.set(bot.id, bot)
    for (const id of patch.removedBotIds) byId.delete(id)
    for (const updated of patch.updatedBots) byId.set(updated.id, updated)

    const nextGroups = patch.groups ?? this.snapshot.groups
    this.snapshot = {
      ...this.snapshot,
      seq: patch.seq,
      generatedAt: patch.generatedAt,
      groups: nextGroups,
      bots: [...byId.values()],
      summary: patch.summary,
      autoBannerVisible:
        patch.autoBannerVisible !== undefined
          ? patch.autoBannerVisible
          : this.snapshot.autoBannerVisible,
      expandedGroupId:
        patch.expandedGroupId !== undefined ? patch.expandedGroupId : this.snapshot.expandedGroupId
    }

    if (patch.expandedGroupId !== undefined) {
      if (
        patch.expandedGroupId &&
        this.snapshot.groups.some((g) => g.id === patch.expandedGroupId)
      ) {
        this.lens = 'group'
        this.selectedGroupId = patch.expandedGroupId
      } else if (patch.expandedGroupId === null) {
        this.lens = 'overview'
        this.selectedGroupId = null
      }
    }

    if (
      this.lens === 'group' &&
      this.selectedGroupId &&
      !this.snapshot.groups.some((g) => g.id === this.selectedGroupId)
    ) {
      this.lens = 'overview'
      this.selectedGroupId = null
    }
    this.scheduleRender(true)
  }

  private restoreOverlayFocus(): void {
    const target = this.lastFocusedBeforeOverlay
    this.lastFocusedBeforeOverlay = null
    if (target && target.isConnected) {
      requestAnimationFrame(() => target.focus())
    }
  }

  private captureOverlayFocus(): void {
    if (!this.lastFocusedBeforeOverlay && document.activeElement instanceof HTMLElement) {
      this.lastFocusedBeforeOverlay = document.activeElement
    }
  }

  private setupGlobalEvents(): void {
    document.addEventListener('compositionstart', () => {
      this.isComposing = true
    })
    document.addEventListener('compositionend', () => {
      this.isComposing = false
      this.flushDeferredRenderIfReady()
    })
    document.addEventListener('focusout', () => {
      queueMicrotask(() => this.flushDeferredRenderIfReady())
    })

    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') {
        if (this.popover) {
          this.popover = null
          this.render()
          this.restoreOverlayFocus()
          return
        }
        if (this.searchOpen) {
          this.searchOpen = false
          this.searchQuery = ''
          this.render()
          this.restoreOverlayFocus()
          return
        }
        if (this.lens === 'group') {
          this.exitGroupLens()
        }
      }
    })

    document.addEventListener('pointerdown', (e) => {
      const target = e.target as HTMLElement | null
      if (
        this.popover &&
        target &&
        !target.closest('.bf-popover') &&
        !target.closest('.bf-bot-more') &&
        !target.closest('.bf-stack-btn') &&
        !target.closest('[data-group-more="1"]') &&
        !target.closest('.bf-group-card--new')
      ) {
        this.popover = null
        this.render()
      }
      if (
        this.searchOpen &&
        target &&
        !target.closest('.bf-search-overlay') &&
        !target.closest('[data-search-toggle="1"]')
      ) {
        this.searchOpen = false
        this.searchQuery = ''
        this.render()
      }
    })
  }

  private triggerLensFade(): void {
    this.inLensTransition = true
    if (this.lensTransitionTimer) clearTimeout(this.lensTransitionTimer)
    this.lensTransitionTimer = setTimeout(() => {
      this.inLensTransition = false
      const stage = this.root.querySelector('.bf-stage')
      stage?.classList.remove('is-lens-transition')
    }, 30)
  }

  private enterGroupLens(groupId: string): void {
    this.lens = 'group'
    this.selectedGroupId = groupId
    this.activePage = 0
    this.idlePage = 0
    this.popover = null
    this.triggerLensFade()
    this.render()
    void orca.plugin.request('fleet.setExpandedGroup', { groupId }).catch(() => {})
  }

  private exitGroupLens(): void {
    this.lens = 'overview'
    this.selectedGroupId = null
    this.activePage = 0
    this.idlePage = 0
    this.popover = null
    this.triggerLensFade()
    this.render()
    void orca.plugin.request('fleet.setExpandedGroup', { groupId: null }).catch(() => {})
  }

  private showUndoToast(message: string, previousStore?: FleetGroupsStoreV1): void {
    if (this.undoState) clearTimeout(this.undoState.timer)
    if (!previousStore) {
      this.undoState = null
      this.render()
      return
    }
    const timer = setTimeout(() => {
      this.undoState = null
      this.render()
    }, UNDO_TOAST_MS)
    this.undoState = { message, previousStore, timer }
    this.render()
  }

  private async runUndo(): Promise<void> {
    if (!this.undoState) return
    const prev = this.undoState.previousStore
    clearTimeout(this.undoState.timer)
    this.undoState = null
    try {
      const res = await orca.plugin.request('fleet.restoreGroupsStore', { store: prev })
      if (res.ok) this.snapshot = res.snapshot
    } catch {
      // ignore
    }
    this.render()
  }

  private requestAvatarLazy(bot: FleetBotNode): void {
    const cacheKey = `${bot.id}:${bot.avatarKey ?? 'none'}`
    const cached = this.avatarCache.get(bot.id)
    if (cached && `${cached.botId}:${cached.avatarKey ?? 'none'}` === cacheKey) return
    if (this.avatarPending.has(cacheKey)) return
    this.avatarPending.add(cacheKey)

    void orca.plugin
      .request('fleet.avatar', { botId: bot.id })
      .then((payload) => {
        this.avatarCache.set(bot.id, payload)
        this.avatarPending.delete(cacheKey)
        this.updateAvatarElementInPlace(bot.id, payload)
      })
      .catch(() => {
        this.avatarPending.delete(cacheKey)
      })
  }

  private updateAvatarElementInPlace(botId: string, payload: AvatarPayload): void {
    const nodes = this.root.querySelectorAll<HTMLElement>(
      `[data-avatar-bot="${CSS.escape(botId)}"]`
    )
    for (const node of Array.from(nodes)) {
      if (payload.dataUrl) {
        node.style.background = ''
        const img = document.createElement('img')
        img.className = 'bf-avatar'
        img.src = payload.dataUrl
        img.alt = ''
        img.decoding = 'async'
        node.replaceChildren(img)
      } else {
        node.style.background = payload.bgColor
        node.replaceChildren(document.createTextNode(payload.initials))
      }
    }
  }

  private renderAvatarWrap(bot: FleetBotNode, showBeacon: boolean, sizePx: number): HTMLElement {
    const wrap = el('div', 'bf-avatar-wrap')
    wrap.style.width = `${sizePx}px`
    wrap.style.height = `${sizePx}px`
    const slot = el('div', 'bf-avatar')
    slot.setAttribute('data-avatar-bot', bot.id)

    const cached = this.avatarCache.get(bot.id)
    if (!bot.avatarKey) {
      if (cached) this.avatarCache.delete(bot.id)
      slot.style.background = pickColor(bot.id, bot.avatarColor)
      slot.textContent = computeInitials(bot.name)
    } else if (cached && cached.avatarKey === bot.avatarKey && cached.dataUrl) {
      const img = document.createElement('img')
      img.className = 'bf-avatar'
      img.src = cached.dataUrl
      img.alt = ''
      img.decoding = 'async'
      slot.appendChild(img)
    } else {
      slot.style.background = pickColor(bot.id, bot.avatarColor)
      slot.textContent = computeInitials(bot.name)
      this.requestAvatarLazy(bot)
    }
    wrap.appendChild(slot)

    if (showBeacon && bot.state !== 'idle') {
      const beacon = el('span', `bf-beacon bf-beacon--${bot.state}`)
      beacon.setAttribute('aria-hidden', 'true')
      wrap.appendChild(beacon)
    }
    return wrap
  }

  private async focusBot(bot: FleetBotNode): Promise<void> {
    if (bot.state === 'just_finished') {
      bot.state = 'idle'
      bot.justFinishedAt = null
      bot.unread = false
      this.render()
    }
    try {
      await orca.plugin.request('fleet.focusBot', { botId: bot.id })
    } catch {
      // ignore
    }
  }

  private async focusWorker(botId: string, workerId: string): Promise<void> {
    try {
      await orca.plugin.request('fleet.focusWorker', { botId, workerId })
    } catch {
      // ignore
    }
  }

  private async focusNeedsYou(
    botId: string,
    itemUid?: string,
    chatId?: string | null
  ): Promise<void> {
    try {
      await orca.plugin.request('fleet.focusNeedsYou', { botId, itemUid, chatId })
    } catch {
      // ignore
    }
  }

  private openExternalPr(url: string): void {
    if (!isSafeExternalUrl(url)) return
    void orca.shell?.openExternal(url).catch(() => {})
  }

  private async moveBot(botId: string, targetGroupId: string): Promise<void> {
    this.popover = null
    const { locale, msg } = this.getMsg()
    try {
      const res = await orca.plugin.request('fleet.moveBot', {
        botId,
        targetGroupId,
        lock: true
      })
      if (res.ok) {
        this.snapshot = res.snapshot
        const grp = res.snapshot.groups.find((g) => g.id === targetGroupId)
        const name = grp ? getLocalizedGroupName(grp, locale) : targetGroupId
        this.showUndoToast(msg.toastMovedAndLocked(name), res.undoToken)
      }
    } catch {
      // ignore
    }
  }

  private async unlockBot(botId: string): Promise<void> {
    this.popover = null
    const { msg } = this.getMsg()
    try {
      const res = await orca.plugin.request('fleet.unlockBot', { botId })
      if (res.ok) {
        this.snapshot = res.snapshot
        this.showUndoToast(msg.toastUnlocked, res.undoToken)
      }
    } catch {
      // ignore
    }
  }

  private async createGroup(name: string, moveBotId?: string): Promise<void> {
    this.popover = null
    const { msg } = this.getMsg()
    const clean = name.trim()
    try {
      const res = await orca.plugin.request('fleet.createGroup', { name: clean, moveBotId })
      if (res.ok) {
        this.snapshot = res.snapshot
        this.showUndoToast(
          moveBotId ? msg.toastCreatedAndMoved(clean) : msg.toastCreatedGroup(clean),
          res.undoToken
        )
      }
    } catch {
      // ignore
    }
  }

  private async renameCurrentGroup(groupId: string, name: string): Promise<void> {
    this.popover = null
    const { msg } = this.getMsg()
    const clean = name.trim()
    try {
      const res = await orca.plugin.request('fleet.renameGroup', { groupId, name: clean })
      if (res.ok) {
        this.snapshot = res.snapshot
        this.showUndoToast(msg.toastRenamedGroup(clean), res.undoToken)
      }
    } catch {
      // ignore
    }
  }

  private async deleteCurrentGroup(groupId: string): Promise<void> {
    this.popover = null
    const { locale, msg } = this.getMsg()
    const oldGrp = this.snapshot?.groups.find((g) => g.id === groupId)
    const oldName = oldGrp ? getLocalizedGroupName(oldGrp, locale) : ''
    try {
      const res = await orca.plugin.request('fleet.deleteGroup', { groupId })
      if (res.ok) {
        this.snapshot = res.snapshot
        if (this.selectedGroupId === groupId) {
          this.lens = 'overview'
          this.selectedGroupId = null
        }
        this.showUndoToast(msg.toastDeletedGroup(oldName), res.undoToken)
      }
    } catch {
      // ignore
    }
  }

  private async recomputeUnlocked(): Promise<void> {
    const { msg } = this.getMsg()
    try {
      const res = await orca.plugin.request('fleet.recomputeUnlocked', undefined)
      if (res.ok) {
        this.snapshot = res.snapshot
        this.showUndoToast(msg.toastRecomputed, res.undoToken)
      }
    } catch {
      // ignore
    }
  }

  private async dismissAutoBanner(enterOrganize: boolean): Promise<void> {
    if (enterOrganize) this.organizeMode = true
    try {
      const res = await orca.plugin.request('fleet.dismissAutoBanner', undefined)
      if (res.ok) this.snapshot = res.snapshot
    } catch {
      // ignore
    }
    this.render()
  }

  render(): void {
    const { locale, msg } = this.getMsg()
    this.root.classList.toggle('is-organize', this.organizeMode)
    this.root.setAttribute('aria-label', msg.appAriaLabel)

    if (this.loading) {
      if (this.showSkeleton) {
        this.renderSkeleton()
      }
      return
    }

    if (!this.snapshot) {
      const errBox = el('div', 'bf-error-state')
      errBox.setAttribute('role', 'alert')
      errBox.appendChild(el('div', '', msg.errorLoadFailed))
      const retryBtn = el('button', 'bf-btn is-active', msg.errorReconnect)
      retryBtn.type = 'button'
      retryBtn.addEventListener('click', () => {
        this.loading = true
        this.render()
        void this.connectAndLoad()
      })
      errBox.appendChild(retryBtn)
      this.root.replaceChildren(errBox)
      return
    }

    const snap = this.snapshot
    const showBanner = snap.autoBannerVisible && !this.organizeMode && this.lens === 'overview'
    const layout = computeTopologyLayout({
      width: this.width,
      height: this.height,
      lens: this.lens,
      selectedGroupId: this.selectedGroupId,
      groups: snap.groups,
      bots: snap.bots,
      activePage: this.activePage,
      idlePage: this.idlePage,
      filterNeedsYouOnly: this.filterNeedsYouOnly,
      organizeMode: this.organizeMode,
      showAutoBanner: showBanner,
      locale
    })

    // Sync clamped pages back
    this.activePage = layout.activePage
    this.idlePage = layout.idlePage

    const frag = document.createDocumentFragment()
    frag.appendChild(this.buildTopbar(snap, layout, locale, msg))

    if (this.lens === 'group' && this.organizeMode) {
      frag.appendChild(this.buildOrganizeDock(snap, locale, msg))
    }

    frag.appendChild(this.buildStage(snap, layout, locale, msg))

    if (showBanner) {
      frag.appendChild(this.buildAutoBanner(snap, msg))
    }

    if (this.searchOpen) {
      frag.appendChild(this.buildSearchOverlay(snap, locale, msg))
    }

    if (this.popover) {
      const popEl = this.buildPopover(snap, locale, msg)
      if (popEl) frag.appendChild(popEl)
    }

    if (this.undoState) {
      frag.appendChild(this.buildUndoToast(this.undoState, msg))
    }

    this.root.replaceChildren(frag)

    if (this.searchOpen) {
      const input = this.root.querySelector<HTMLInputElement>('.bf-search-input')
      input?.focus()
    } else if (this.popover?.inlineInputOpen) {
      const input = this.root.querySelector<HTMLInputElement>('.bf-inline-input')
      input?.focus()
    }
  }

  private renderSkeleton(): void {
    const skel = el('div', 'bf-skeleton')
    skel.setAttribute('aria-busy', 'true')
    skel.appendChild(el('div', 'bf-skel-bar'))
    const row = el('div', 'bf-skel-row')
    for (let i = 0; i < 4; i += 1) row.appendChild(el('div', 'bf-skel-card'))
    skel.appendChild(row)
    this.root.replaceChildren(skel)
  }

  private buildTopbar(
    snap: FleetSnapshot,
    layout: LayoutResult,
    locale: LocaleCode,
    msg: UiMessages
  ): HTMLElement {
    const bar = el('header', 'bf-topbar')
    const left = el('div', 'bf-topbar-left')
    const right = el('div', 'bf-topbar-right')

    if (layout.lens === 'group' && this.selectedGroupId) {
      const grp = snap.groups.find((g) => g.id === this.selectedGroupId)
      const grpLabel = grp ? getLocalizedGroupName(grp, locale) : ''
      const count = snap.bots.filter((b) => b.groupId === this.selectedGroupId).length
      const backBtn = el(
        'button',
        'bf-back-btn',
        `${msg.backToOverviewPrefix} / ${grpLabel} (${count})`
      )
      backBtn.type = 'button'
      backBtn.title = msg.backToOverviewTooltip
      backBtn.addEventListener('click', () => this.exitGroupLens())
      left.appendChild(backBtn)
    } else {
      left.appendChild(el('span', 'bf-title', msg.overviewTitle))
      const pill = el('span', 'bf-summary-pill')
      pill.setAttribute(
        'aria-label',
        msg.summaryAriaLabel(snap.summary.needsYouBots, snap.summary.runningBots)
      )
      const nySpan = el('span', 'bf-summary-ny')
      nySpan.appendChild(el('span', 'bf-dot bf-dot--amber'))
      nySpan.appendChild(document.createTextNode(String(snap.summary.needsYouBots)))
      const runSpan = el('span', 'bf-summary-run')
      runSpan.appendChild(el('span', 'bf-dot bf-dot--blue'))
      runSpan.appendChild(document.createTextNode(String(snap.summary.runningBots)))
      pill.appendChild(nySpan)
      pill.appendChild(el('span', 'bf-summary-sep', '·'))
      pill.appendChild(runSpan)
      left.appendChild(pill)
    }

    if (this.organizeMode) {
      const recomputeBtn = el('button', 'bf-btn', msg.recomputeUnlocked)
      recomputeBtn.type = 'button'
      recomputeBtn.title = msg.recomputeUnlockedTooltip
      recomputeBtn.addEventListener('click', () => void this.recomputeUnlocked())
      right.appendChild(recomputeBtn)
    }

    if (layout.lens === 'overview') {
      const searchBtn = el('button', 'bf-btn bf-btn-icon')
      searchBtn.type = 'button'
      searchBtn.title = msg.searchLabel
      searchBtn.setAttribute('aria-label', msg.searchLabel)
      searchBtn.setAttribute('data-search-toggle', '1')
      const iconSvg = svgEl('svg')
      iconSvg.setAttribute('width', '14')
      iconSvg.setAttribute('height', '14')
      iconSvg.setAttribute('viewBox', '0 0 24 24')
      iconSvg.setAttribute('fill', 'none')
      iconSvg.setAttribute('stroke', 'currentColor')
      iconSvg.setAttribute('stroke-width', '2')
      iconSvg.setAttribute('stroke-linecap', 'round')
      iconSvg.setAttribute('stroke-linejoin', 'round')
      const circle = svgEl('circle')
      circle.setAttribute('cx', '11')
      circle.setAttribute('cy', '11')
      circle.setAttribute('r', '7')
      const line = svgEl('line')
      line.setAttribute('x1', '20')
      line.setAttribute('y1', '20')
      line.setAttribute('x2', '16.2')
      line.setAttribute('y2', '16.2')
      iconSvg.appendChild(circle)
      iconSvg.appendChild(line)
      searchBtn.appendChild(iconSvg)
      if (this.searchOpen) searchBtn.classList.add('is-active')
      searchBtn.addEventListener('click', () => {
        if (!this.searchOpen) this.captureOverlayFocus()
        this.searchOpen = !this.searchOpen
        this.searchQuery = ''
        this.popover = null
        this.render()
        if (!this.searchOpen) this.restoreOverlayFocus()
      })
      right.appendChild(searchBtn)
    }

    const orgBtn = el('button', 'bf-btn', this.organizeMode ? msg.done : msg.organize)
    orgBtn.type = 'button'
    if (this.organizeMode) orgBtn.classList.add('is-active')
    orgBtn.addEventListener('click', () => {
      this.organizeMode = !this.organizeMode
      this.popover = null
      this.render()
    })
    right.appendChild(orgBtn)

    if (layout.lens === 'group' && this.selectedGroupId) {
      const grpMore = el('button', 'bf-btn bf-btn-icon', '⋯')
      grpMore.type = 'button'
      grpMore.title = msg.groupActionsLabel
      grpMore.setAttribute('aria-label', msg.groupActionsLabel)
      grpMore.setAttribute('data-group-more', '1')
      grpMore.addEventListener('click', (e) => {
        e.stopPropagation()
        this.captureOverlayFocus()
        this.popover = {
          kind: 'group-menu',
          anchorX: Math.max(8, this.width - 200),
          anchorY: 40,
          groupId: this.selectedGroupId ?? undefined
        }
        this.render()
      })
      right.appendChild(grpMore)
    }

    bar.appendChild(left)
    bar.appendChild(right)
    return bar
  }

  private buildOrganizeDock(snap: FleetSnapshot, locale: LocaleCode, msg: UiMessages): HTMLElement {
    const dock = el('div', 'bf-dock')
    dock.setAttribute('aria-label', msg.dockAriaLabel)
    dock.appendChild(el('span', 'bf-dock-label', msg.dockDragPrefix))

    for (const grp of snap.groups) {
      if (grp.id === this.selectedGroupId) continue
      const chip = el('button', 'bf-dock-chip', getLocalizedGroupName(grp, locale))
      chip.type = 'button'
      chip.addEventListener('dragover', (e) => {
        e.preventDefault()
        chip.classList.add('is-drag-over')
      })
      chip.addEventListener('dragleave', () => chip.classList.remove('is-drag-over'))
      chip.addEventListener('drop', (e) => {
        e.preventDefault()
        chip.classList.remove('is-drag-over')
        const botId = e.dataTransfer?.getData('text/plain') || this.draggingBotId
        if (botId) void this.moveBot(botId, grp.id)
      })
      dock.appendChild(chip)
    }

    const addChip = el('button', 'bf-dock-chip', msg.newGroupShort)
    addChip.type = 'button'
    addChip.addEventListener('click', () => {
      this.captureOverlayFocus()
      this.popover = {
        kind: 'new-group',
        anchorX: Math.max(8, this.width - 210),
        anchorY: 72,
        inlineInputOpen: true,
        inlineMode: 'create'
      }
      this.render()
    })
    dock.appendChild(addChip)
    return dock
  }

  private buildStage(
    snap: FleetSnapshot,
    layout: LayoutResult,
    locale: LocaleCode,
    msg: UiMessages
  ): HTMLElement {
    const stage = el('main', 'bf-stage')
    if (this.inLensTransition) stage.classList.add('is-lens-transition')
    stage.style.height = `${layout.canvasHeight}px`

    // SVG edge layer
    const svg = svgEl('svg')
    svg.setAttribute('class', 'bf-svg')
    svg.setAttribute('viewBox', `0 0 ${layout.canvasWidth} ${layout.canvasHeight}`)
    svg.setAttribute('aria-hidden', 'true')

    for (const edge of layout.edges) {
      const pathEl = svgEl('path')
      const classes = ['bf-edge', `bf-edge--${edge.tone}`]
      if (edge.direction === 'down') classes.push('bf-edge--flow-down')
      if (edge.direction === 'up') classes.push('bf-edge--flow-up')
      pathEl.setAttribute('class', classes.join(' '))
      pathEl.setAttribute('d', edge.d)
      if (edge.opacity !== undefined) pathEl.setAttribute('opacity', String(edge.opacity))
      svg.appendChild(pathEl)
    }
    stage.appendChild(svg)

    // HTML card layer
    const nodesLayer = el('div', 'bf-nodes')

    // Tier 1 Hub
    const hub = el('button', 'bf-hub')
    hub.type = 'button'
    hub.style.left = `${layout.hubRect.x}px`
    hub.style.top = `${layout.hubRect.y}px`
    hub.style.width = `${layout.hubRect.w}px`
    hub.style.height = `${layout.hubRect.h}px`
    if (layout.lens === 'overview' && this.filterNeedsYouOnly) {
      hub.classList.add('is-filter-ny')
    }
    hub.appendChild(el('span', '', layout.hubLabel))
    hub.appendChild(el('span', 'bf-hub-sub', layout.hubSublabel))
    if (layout.lens === 'overview') {
      hub.title = this.filterNeedsYouOnly ? msg.hubTooltipShowAll : msg.hubTooltipFilterNy
      hub.addEventListener('click', () => {
        this.filterNeedsYouOnly = !this.filterNeedsYouOnly
        this.activePage = 0
        this.render()
      })
    } else {
      hub.title = msg.hubTooltipBackOverview
      hub.addEventListener('click', () => this.exitGroupLens())
    }
    nodesLayer.appendChild(hub)

    // Tier 2 Group Bus (Overview)
    if (layout.lens === 'overview' && layout.groupNodes.length > 0) {
      this.appendGroupBus(nodesLayer, layout, locale, msg)
    }

    // Tier 3 Active Bots (enlarged crisp circular avatars)
    for (const item of layout.activeBots) {
      nodesLayer.appendChild(
        this.buildBotCard(item, layout.fontSizePx, layout.activeAvatarSizePx, msg)
      )
    }

    // Inline active row pager (+N ›)
    if (layout.activePageCount > 1 && layout.activeBots.length > 0) {
      const lastBot = layout.activeBots[layout.activeBots.length - 1]
      const pager = el('div', 'bf-pager')
      pager.style.left = `${Math.min(layout.canvasWidth - 32, lastBot.rect.x + lastBot.rect.w + 4)}px`
      pager.style.top = `${lastBot.rect.y + Math.max(0, Math.round((lastBot.rect.h - 60) / 2))}px`

      if (layout.activePage > 0) {
        const prevBtn = el('button', 'bf-pager-btn', '‹')
        prevBtn.type = 'button'
        prevBtn.title = msg.pagerPrevTooltip
        prevBtn.addEventListener('click', () => {
          this.activePage = Math.max(0, this.activePage - 1)
          this.render()
        })
        pager.appendChild(prevBtn)
      }
      const nextBtn = el(
        'button',
        'bf-pager-btn',
        layout.activePage < layout.activePageCount - 1 ? `+${layout.activeHiddenCount}›` : '1'
      )
      nextBtn.type = 'button'
      nextBtn.title = msg.pagerNextTooltip
      nextBtn.addEventListener('click', () => {
        this.activePage = (this.activePage + 1) % layout.activePageCount
        this.render()
      })
      pager.appendChild(nextBtn)
      nodesLayer.appendChild(pager)
    }

    // Tier 4 Leaf Chips (Workers / Needs-you)
    for (const leaf of layout.leafNodes) {
      nodesLayer.appendChild(this.buildLeafCard(leaf, msg))
    }

    // Standby Capsule (0 active bots)
    if (layout.standbyCapsuleRect) {
      const text =
        layout.lens === 'group'
          ? msg.standbyEmptyGroup
          : this.filterNeedsYouOnly
            ? msg.standbyNoNeedsYou
            : msg.standbyAllIdle(snap.summary.totalBots)
      const cap = el('div', 'bf-standby', text)
      cap.style.left = `${layout.standbyCapsuleRect.x}px`
      cap.style.top = `${layout.standbyCapsuleRect.y}px`
      cap.style.width = `${layout.standbyCapsuleRect.w}px`
      cap.style.height = `${layout.standbyCapsuleRect.h}px`
      nodesLayer.appendChild(cap)
    }

    // Drill-Down Idle Mini-Avatar Matrix (enlarged 32px-36px circular avatars)
    if (layout.idleSectionRect) {
      const box = el('section', 'bf-idle-box')
      box.setAttribute('aria-label', msg.idleMatrixAriaLabel)
      box.style.left = `${layout.idleSectionRect.x}px`
      box.style.top = `${layout.idleSectionRect.y}px`
      box.style.width = `${layout.idleSectionRect.w}px`
      box.style.height = `${layout.idleSectionRect.h}px`

      const hdr = el('div', 'bf-idle-header')
      hdr.appendChild(el('span', '', msg.idleMatrixHeader(layout.idleTotalCount)))
      if (layout.idlePageCount > 1) {
        const pager = el('div', 'bf-idle-pager')
        const prev = el('button', '', '‹')
        prev.type = 'button'
        prev.addEventListener('click', () => {
          this.idlePage = (this.idlePage - 1 + layout.idlePageCount) % layout.idlePageCount
          this.render()
        })
        const next = el('button', '', `${layout.idlePage + 1}/${layout.idlePageCount} ›`)
        next.type = 'button'
        next.addEventListener('click', () => {
          this.idlePage = (this.idlePage + 1) % layout.idlePageCount
          this.render()
        })
        pager.appendChild(prev)
        pager.appendChild(next)
        hdr.appendChild(pager)
      }
      box.appendChild(hdr)
      nodesLayer.appendChild(box)

      for (const idleItem of layout.idleBots) {
        nodesLayer.appendChild(this.buildIdleTile(idleItem, layout.idleAvatarSizePx, msg))
      }
    }

    stage.appendChild(nodesLayer)
    return stage
  }

  private appendGroupBus(
    container: HTMLElement,
    layout: LayoutResult,
    locale: LocaleCode,
    msg: UiMessages
  ): void {
    const first = layout.groupNodes[0]
    const strip = el('div', 'bf-group-strip')
    strip.style.top = `${first.rect.y - 2}px`
    strip.style.height = `${first.rect.h + 4}px`

    const inner = el('div')
    inner.style.position = 'relative'
    inner.style.height = `${first.rect.h + 4}px`
    inner.style.width = `${Math.max(layout.canvasWidth, layout.groupStripContentWidth + 20)}px`

    for (const gn of layout.groupNodes) {
      inner.appendChild(this.buildGroupCard(gn, first.rect.y - 2, locale, msg))
    }

    if (layout.newGroupCardRect) {
      const r = layout.newGroupCardRect
      const addCard = el('button', 'bf-group-card bf-group-card--new', msg.newGroupShort)
      addCard.type = 'button'
      addCard.style.left = `${r.x}px`
      addCard.style.top = '2px'
      addCard.style.width = `${r.w}px`
      addCard.style.height = `${r.h}px`
      addCard.addEventListener('click', (e) => {
        e.stopPropagation()
        this.captureOverlayFocus()
        this.popover = {
          kind: 'new-group',
          anchorX: Math.min(this.width - 210, Math.max(8, r.x - 60)),
          anchorY: r.y + r.h + 42,
          inlineInputOpen: true,
          inlineMode: 'create'
        }
        this.render()
      })
      inner.appendChild(addCard)
    }

    strip.appendChild(inner)
    container.appendChild(strip)
  }

  private buildGroupCard(
    gn: GroupSummaryNode,
    stripTopY: number,
    locale: LocaleCode,
    msg: UiMessages
  ): HTMLElement {
    const displayName = getLocalizedGroupName(gn.group, locale)
    const card = el('button', `bf-group-card bf-group-card--${gn.dominantState}`)
    card.type = 'button'
    card.style.left = `${gn.rect.x}px`
    card.style.top = `${gn.rect.y - stripTopY}px`
    card.style.width = `${gn.rect.w}px`
    card.style.height = `${gn.rect.h}px`
    card.title = msg.groupCardTooltip(displayName, gn.botCount)

    card.appendChild(el('div', 'bf-group-name', displayName))
    const meta = el('div', 'bf-group-meta')
    meta.appendChild(el('span', '', String(gn.botCount)))

    const dots = el('span', 'bf-group-dots')
    if (gn.needsYouCount > 0) {
      dots.appendChild(el('span', 'bf-group-stat bf-group-stat--amber', `?${gn.needsYouCount}`))
    }
    if (gn.runningCount > 0) {
      const compactRun = gn.needsYouCount > 0 && gn.rect.w < 92
      const runStat = el('span', 'bf-group-stat bf-group-stat--blue')
      if (compactRun) {
        runStat.appendChild(el('span', 'bf-dot bf-dot--blue'))
        runStat.appendChild(document.createTextNode(String(gn.runningCount)))
      } else {
        runStat.textContent = msg.badgeRunningCount(gn.runningCount)
      }
      dots.appendChild(runStat)
    }
    if (gn.justFinishedCount > 0 && gn.needsYouCount === 0 && gn.runningCount === 0) {
      const finStat = el('span', 'bf-group-stat bf-group-stat--emerald')
      finStat.appendChild(el('span', 'bf-dot bf-dot--emerald'))
      finStat.appendChild(document.createTextNode(String(gn.justFinishedCount)))
      dots.appendChild(finStat)
    }
    meta.appendChild(dots)
    card.appendChild(meta)

    card.addEventListener('click', () => this.enterGroupLens(gn.group.id))

    // Drop target in organize mode
    card.addEventListener('dragover', (e) => {
      if (!this.organizeMode) return
      e.preventDefault()
      card.classList.add('is-drag-over')
    })
    card.addEventListener('dragleave', () => card.classList.remove('is-drag-over'))
    card.addEventListener('drop', (e) => {
      if (!this.organizeMode) return
      e.preventDefault()
      card.classList.remove('is-drag-over')
      const botId = e.dataTransfer?.getData('text/plain') || this.draggingBotId
      if (botId) void this.moveBot(botId, gn.group.id)
    })

    return card
  }

  private buildBotCard(
    item: BotLayoutNode,
    fontSizePx: number,
    avatarSizePx: number,
    msg: UiMessages
  ): HTMLElement {
    const { bot, rect, compact } = item
    const card = el(
      'div',
      `bf-bot-card bf-bot-card--${bot.state}${compact ? ' is-compact' : ''}`
    )
    card.tabIndex = 0
    card.setAttribute('role', 'button')
    card.setAttribute('aria-label', msg.botCardAriaLabel(bot.name))
    card.style.left = `${rect.x}px`
    card.style.top = `${rect.y}px`
    card.style.width = `${rect.w}px`
    card.style.height = `${rect.h}px`
    card.title = bot.specialty ? `${bot.name} — ${bot.specialty}` : bot.name

    if (this.organizeMode && bot.groupLocked) {
      const lockBtn = el('button', 'bf-lock-btn', '🔒')
      lockBtn.type = 'button'
      lockBtn.title = msg.unlockButtonTooltip
      lockBtn.setAttribute('aria-label', msg.unlockButtonAriaLabel(bot.name))
      lockBtn.addEventListener('click', (e) => {
        e.stopPropagation()
        void this.unlockBot(bot.id)
      })
      card.appendChild(lockBtn)
    }

    const moreBtn = el('button', 'bf-bot-more', '⋯')
    moreBtn.type = 'button'
    moreBtn.title = msg.botMenuTooltip
    moreBtn.setAttribute('aria-label', msg.botMenuLabel(bot.name))
    moreBtn.addEventListener('click', (e) => {
      e.stopPropagation()
      this.openBotContextMenu(bot.id, rect.x, rect.y + 36)
    })
    card.appendChild(moreBtn)

    card.appendChild(this.renderAvatarWrap(bot, true, avatarSizePx))

    const nameEl = el('div', 'bf-bot-name', bot.name)
    nameEl.style.fontSize = `${fontSizePx}px`
    card.appendChild(nameEl)

    // Badges (for composite running_needs_you: amber [?N] on left, blue [執行 M / 运行 M / M run] on right)
    const badges = el('div', 'bf-bot-badges')
    if (bot.state === 'running_needs_you') {
      badges.appendChild(el('span', 'bf-badge bf-badge--amber', `?${bot.needsYouCount}`))
      badges.appendChild(
        el(
          'span',
          'bf-badge bf-badge--blue',
          msg.badgeRunningCount(Math.max(1, bot.runningWorkerCount))
        )
      )
    } else if (bot.state === 'needs_you') {
      badges.appendChild(el('span', 'bf-badge bf-badge--amber', `?${bot.needsYouCount}`))
    } else if (bot.state === 'running') {
      badges.appendChild(
        el(
          'span',
          'bf-badge bf-badge--blue',
          bot.runningWorkerCount > 0
            ? msg.badgeRunningCount(bot.runningWorkerCount)
            : msg.badgeRunning
        )
      )
    } else if (bot.state === 'just_finished') {
      badges.appendChild(el('span', 'bf-badge bf-badge--emerald', msg.badgeJustFinished))
    } else if (bot.state === 'waiting') {
      badges.appendChild(el('span', 'bf-badge bf-badge--waiting', msg.badgeWaiting))
    }
    card.appendChild(badges)

    card.addEventListener('click', () => void this.focusBot(bot))
    card.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault()
        void this.focusBot(bot)
      }
    })
    card.addEventListener('contextmenu', (e) => {
      e.preventDefault()
      this.openBotContextMenu(bot.id, e.clientX, e.clientY)
    })

    if (this.organizeMode) {
      card.draggable = true
      card.addEventListener('dragstart', (e) => {
        this.draggingBotId = bot.id
        card.classList.add('is-dragging')
        e.dataTransfer?.setData('text/plain', bot.id)
      })
      card.addEventListener('dragend', () => {
        this.draggingBotId = null
        card.classList.remove('is-dragging')
        this.flushDeferredRenderIfReady()
      })
    }

    return card
  }

  private buildIdleTile(item: BotLayoutNode, avatarSizePx: number, msg: UiMessages): HTMLElement {
    const { bot, rect } = item
    const tile = el('div', 'bf-idle-tile')
    tile.tabIndex = 0
    tile.setAttribute('role', 'button')
    tile.setAttribute('aria-label', msg.idleTileAriaLabel(bot.name))
    tile.style.left = `${rect.x}px`
    tile.style.top = `${rect.y}px`
    tile.style.width = `${rect.w}px`
    tile.style.height = `${rect.h}px`
    tile.title = bot.specialty ? `${bot.name} — ${bot.specialty}` : bot.name

    tile.appendChild(this.renderAvatarWrap(bot, false, avatarSizePx))
    tile.appendChild(el('div', 'bf-bot-name', bot.name))

    tile.addEventListener('click', () => void this.focusBot(bot))
    tile.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault()
        void this.focusBot(bot)
      }
    })
    tile.addEventListener('contextmenu', (e) => {
      e.preventDefault()
      this.openBotContextMenu(bot.id, e.clientX, e.clientY)
    })

    if (this.organizeMode) {
      tile.draggable = true
      tile.addEventListener('dragstart', (e) => {
        this.draggingBotId = bot.id
        e.dataTransfer?.setData('text/plain', bot.id)
      })
      tile.addEventListener('dragend', () => {
        this.draggingBotId = null
        this.flushDeferredRenderIfReady()
      })
    }
    return tile
  }

  private buildLeafCard(leaf: LeafLayoutNode, msg: UiMessages): HTMLElement {
    const card = el('div', `bf-leaf bf-leaf--${leaf.kind}`)
    card.tabIndex = 0
    card.setAttribute('role', 'button')
    card.style.left = `${leaf.rect.x}px`
    card.style.top = `${leaf.rect.y}px`
    card.style.width = `${leaf.rect.w}px`
    card.style.height = `${leaf.rect.h}px`
    card.title =
      leaf.kind === 'worker'
        ? msg.leafWorkerTooltip(leaf.label)
        : msg.leafNeedsYouTooltip(leaf.label)

    const topRow = el('div', 'bf-leaf-row')
    const dotClass =
      leaf.kind === 'needs_you'
        ? 'bf-leaf-dot bf-dot--amber'
        : leaf.state === 'working'
          ? 'bf-leaf-dot bf-dot--blue'
          : 'bf-leaf-dot bf-dot--emerald'
    topRow.appendChild(el('span', dotClass))
    topRow.appendChild(el('span', 'bf-leaf-title', leaf.label))
    card.appendChild(topRow)

    if (leaf.prLink || leaf.overflowCount > 0) {
      const footer = el('div', 'bf-leaf-footer')
      if (leaf.prLink) {
        const prUrl = leaf.prLink.url
        const prBtn = el('button', 'bf-pr-chip', `${leaf.prLink.label} ↗`)
        prBtn.type = 'button'
        prBtn.addEventListener('click', (e) => {
          e.stopPropagation()
          this.openExternalPr(prUrl)
        })
        footer.appendChild(prBtn)
      } else {
        footer.appendChild(el('span'))
      }

      if (leaf.overflowCount > 0) {
        const stackBtn = el('button', 'bf-stack-btn', `+${leaf.overflowCount}`)
        stackBtn.type = 'button'
        stackBtn.title = msg.leafStackTooltip
        stackBtn.addEventListener('click', (e) => {
          e.stopPropagation()
          this.captureOverlayFocus()
          this.popover = {
            kind: 'leaf-stack',
            anchorX: leaf.rect.x,
            anchorY: leaf.rect.y + 36,
            botId: leaf.botId
          }
          this.render()
        })
        footer.appendChild(stackBtn)
      }
      card.appendChild(footer)
    }

    const activate = () => {
      if (leaf.kind === 'worker' && leaf.workerId) {
        void this.focusWorker(leaf.botId, leaf.workerId)
      } else {
        void this.focusNeedsYou(leaf.botId, leaf.itemUid, leaf.chatId)
      }
    }
    card.addEventListener('click', activate)
    card.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault()
        activate()
      }
    })
    return card
  }

  private openBotContextMenu(botId: string, rawX: number, rawY: number): void {
    this.captureOverlayFocus()
    this.popover = {
      kind: 'bot-menu',
      anchorX: Math.min(this.width - 205, Math.max(8, rawX)),
      anchorY: Math.min(this.height - 210, Math.max(40, rawY)),
      botId
    }
    this.render()
  }

  private buildAutoBanner(snap: FleetSnapshot, msg: UiMessages): HTMLElement {
    const activeGroupsCount = snap.groups.filter((g) =>
      snap.bots.some((b) => b.groupId === g.id)
    ).length
    const bar = el('div', 'bf-banner')
    bar.appendChild(el('span', '', msg.autoBannerText(activeGroupsCount)))

    const actions = el('div', 'bf-banner-actions')
    const applyBtn = el('button', 'bf-banner-btn bf-banner-btn--primary', msg.autoBannerApply)
    applyBtn.type = 'button'
    applyBtn.addEventListener('click', () => void this.dismissAutoBanner(false))
    const editBtn = el('button', 'bf-banner-btn', msg.autoBannerEdit)
    editBtn.type = 'button'
    editBtn.addEventListener('click', () => void this.dismissAutoBanner(true))

    actions.appendChild(applyBtn)
    actions.appendChild(editBtn)
    bar.appendChild(actions)
    return bar
  }

  private buildSearchOverlay(
    snap: FleetSnapshot,
    locale: LocaleCode,
    msg: UiMessages
  ): HTMLElement {
    const overlay = el('div', 'bf-search-overlay')
    const input = el('input', 'bf-search-input')
    input.type = 'search'
    input.placeholder = msg.searchPlaceholder
    input.value = this.searchQuery
    input.addEventListener('input', () => {
      this.searchQuery = input.value
      const listEl = overlay.querySelector('.bf-search-results')
      if (listEl) this.populateSearchResults(listEl as HTMLElement, snap, locale, msg)
    })
    overlay.appendChild(input)

    const results = el('div', 'bf-search-results')
    this.populateSearchResults(results, snap, locale, msg)
    overlay.appendChild(results)
    return overlay
  }

  private populateSearchResults(
    container: HTMLElement,
    snap: FleetSnapshot,
    locale: LocaleCode,
    msg: UiMessages
  ): void {
    const q = this.searchQuery.trim().toLowerCase()
    const matches = snap.bots.filter((b) => {
      if (!q) return true
      if (b.name.toLowerCase().includes(q)) return true
      if (b.specialty.toLowerCase().includes(q)) return true
      return b.workers.some(
        (w) =>
          w.name.toLowerCase().includes(q) ||
          (w.taskTitle?.toLowerCase().includes(q) ?? false)
      )
    })

    const frag = document.createDocumentFragment()
    if (matches.length === 0) {
      frag.appendChild(el('div', 'bf-popover-title', msg.searchEmpty))
    } else {
      const grpName = new Map(snap.groups.map((g) => [g.id, getLocalizedGroupName(g, locale)]))
      for (const bot of matches.slice(0, 12)) {
        const row = el('button', 'bf-search-item')
        row.type = 'button'
        row.appendChild(el('span', '', bot.name))
        row.appendChild(el('span', 'bf-hub-sub', grpName.get(bot.groupId) ?? ''))
        row.addEventListener('click', () => {
          this.searchOpen = false
          this.searchQuery = ''
          this.render()
          void this.focusBot(bot)
        })
        frag.appendChild(row)
      }
    }
    container.replaceChildren(frag)
  }

  private buildPopover(
    snap: FleetSnapshot,
    locale: LocaleCode,
    msg: UiMessages
  ): HTMLElement | null {
    const pop = this.popover
    if (!pop) return null
    const box = el('div', 'bf-popover')
    box.style.left = `${Math.min(this.width - 200, Math.max(8, pop.anchorX))}px`
    box.style.top = `${Math.min(this.height - 200, Math.max(40, pop.anchorY))}px`

    if (pop.kind === 'bot-menu' && pop.botId) {
      const bot = snap.bots.find((b) => b.id === pop.botId)
      if (!bot) return null
      const lockLabel = bot.groupLocked ? msg.lockStateManual : msg.lockStateAuto
      box.appendChild(el('div', 'bf-popover-title', msg.botMenuHeader(bot.name, lockLabel)))

      for (const grp of snap.groups) {
        const label = getLocalizedGroupName(grp, locale)
        const item = el('button', 'bf-menu-item', grp.id === bot.groupId ? `✓ ${label}` : label)
        item.type = 'button'
        item.addEventListener('click', () => void this.moveBot(bot.id, grp.id))
        box.appendChild(item)
      }

      if (pop.inlineInputOpen) {
        box.appendChild(
          this.buildInlineNameForm(
            msg.inlineNewGroupPlaceholder,
            msg.inlineSubmit,
            (name) => void this.createGroup(name, bot.id)
          )
        )
      } else {
        const newBtn = el('button', 'bf-menu-item', msg.botMenuCreateAndMove)
        newBtn.type = 'button'
        newBtn.addEventListener('click', (e) => {
          e.stopPropagation()
          pop.inlineInputOpen = true
          this.render()
        })
        box.appendChild(newBtn)
      }

      if (bot.groupLocked) {
        const unlockBtn = el('button', 'bf-menu-item', msg.botMenuUnlock)
        unlockBtn.type = 'button'
        unlockBtn.addEventListener('click', () => void this.unlockBot(bot.id))
        box.appendChild(unlockBtn)
      }
      return box
    }

    if (pop.kind === 'group-menu' && pop.groupId) {
      const grp = snap.groups.find((g) => g.id === pop.groupId)
      if (!grp) return null
      const grpLabel = getLocalizedGroupName(grp, locale)
      box.appendChild(el('div', 'bf-popover-title', msg.groupMenuHeader(grpLabel)))

      if (grp.isSystemDefault) {
        box.appendChild(el('div', 'bf-popover-title', msg.groupMenuSystemReadonly))
        return box
      }

      if (pop.inlineInputOpen && pop.inlineMode === 'rename') {
        box.appendChild(
          this.buildInlineNameForm(
            msg.inlineRenamePlaceholder,
            msg.inlineSubmit,
            (name) => void this.renameCurrentGroup(grp.id, name),
            grpLabel
          )
        )
      } else {
        const renameBtn = el('button', 'bf-menu-item', msg.groupMenuRename)
        renameBtn.type = 'button'
        renameBtn.addEventListener('click', (e) => {
          e.stopPropagation()
          pop.inlineInputOpen = true
          pop.inlineMode = 'rename'
          this.render()
        })
        box.appendChild(renameBtn)
      }

      const delBtn = el('button', 'bf-menu-item bf-menu-item--danger', msg.groupMenuDelete)
      delBtn.type = 'button'
      delBtn.addEventListener('click', () => void this.deleteCurrentGroup(grp.id))
      box.appendChild(delBtn)
      return box
    }

    if (pop.kind === 'new-group') {
      box.appendChild(el('div', 'bf-popover-title', msg.newGroupTitle))
      box.appendChild(
        this.buildInlineNameForm(
          msg.inlineNewGroupPlaceholder,
          msg.inlineSubmit,
          (name) => void this.createGroup(name)
        )
      )
      return box
    }

    if (pop.kind === 'leaf-stack' && pop.botId) {
      const bot = snap.bots.find((b) => b.id === pop.botId)
      if (!bot) return null
      box.appendChild(el('div', 'bf-popover-title', msg.leafStackHeader(bot.name)))

      for (const ny of bot.needsYouItems) {
        const btn = el('button', 'bf-menu-item', `🟡 ${ny.title}`)
        btn.type = 'button'
        btn.addEventListener('click', () => {
          this.popover = null
          this.render()
          void this.focusNeedsYou(bot.id, ny.uid, ny.chatId)
        })
        box.appendChild(btn)
      }

      for (const wk of bot.workers.filter((w) => w.state !== 'done')) {
        const btn = el('button', 'bf-menu-item', `⚡ ${wk.taskTitle || wk.name}`)
        btn.type = 'button'
        btn.addEventListener('click', () => {
          this.popover = null
          this.render()
          void this.focusWorker(bot.id, wk.id)
        })
        box.appendChild(btn)
      }
      return box
    }

    return null
  }

  private buildInlineNameForm(
    placeholder: string,
    submitLabel: string,
    onSubmit: (value: string) => void,
    initialValue = ''
  ): HTMLElement {
    const form = el('form', 'bf-inline-form')
    const input = el('input', 'bf-inline-input')
    input.type = 'text'
    input.placeholder = placeholder
    input.value = this.popover?.draftValue ?? initialValue
    input.maxLength = 32
    input.addEventListener('input', () => {
      if (this.popover) this.popover.draftValue = input.value
    })

    const okBtn = el('button', 'bf-btn', submitLabel)
    okBtn.type = 'submit'
    form.addEventListener('submit', (e) => {
      e.preventDefault()
      const val = input.value.trim()
      if (val) onSubmit(val)
    })
    form.appendChild(input)
    form.appendChild(okBtn)
    return form
  }

  private buildUndoToast(undo: UndoState, msg: UiMessages): HTMLElement {
    const toast = el('div', 'bf-toast')
    toast.setAttribute('role', 'status')
    toast.appendChild(el('span', '', undo.message))
    const btn = el('button', 'bf-toast-undo', msg.toastUndo)
    btn.type = 'button'
    btn.addEventListener('click', () => void this.runUndo())
    toast.appendChild(btn)
    return toast
  }
}

if (typeof document !== 'undefined') {
  const root = document.getElementById('app')
  if (root) {
    const app = new BotFleetApp(root)
    app.init()
  }
}
