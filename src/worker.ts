import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import type { Disposable, OrcaWorkerApi, PluginEvents } from 'orca/worker'
import { AvatarLoader, type LocalBotMetadata, getDefaultBotsRoot, scanLocalBots } from './avatars.ts'
import {
  type LiveChatStateHint,
  buildBotChatItems,
  classifyBotChatCloseRefusal,
  extractOrcaChatIdFromPaneKey,
  getBotChatStateRank,
  normalizeBotChatOpenTarget
} from './bot-chats.ts'
import {
  type BotCollabSummary,
  type ParsedInboxMessage,
  type SessionLookupEntry,
  buildDispatchOwnerLookup,
  buildSessionLookupFromWorktreePs,
  buildWorkerOwnerLookup,
  deriveWaitingLabel,
  extractMentionedBotFromWaitText,
  matchPeerCollabChatId,
  resolveCollabGraphWithMeta,
  resolveWorktreeWorkerOwnerBot,
  selectPrimaryWorktreeAgent
} from './collab.ts'
import {
  type RecordCompletionInput,
  backfillBlankCompletionSummariesInStore,
  clearAllCompletionsInStore,
  dismissCompletionInStore,
  getNextCompletionExpiryAt,
  markAllCompletionsReadInStore,
  markCompletionReadInStore,
  normalizeCompletionOutcome,
  pruneAndBoundCompletionsStore,
  reconcileRecentCompletionsStore,
  sanitizeCompletionSummary,
  upsertRecentCompletion
} from './completions.ts'
import {
  applyGroupSuggestion,
  createCustomGroup,
  deleteGroup,
  moveBotToGroup,
  recomputeUnlockedBots,
  reconcileGroupsStore,
  renameGroup,
  unlockBot,
  validateGroupSuggestionEntries
} from './grouping.ts'
import {
  normalizeChatSessionId,
  parseBotItemDetail,
  validateAndFormatNeedsYouReply
} from './needs-you-reply.ts'
import {
  STATE_HISTORY_MAX_EVENTS,
  StateTransitionTracker
} from './state-machine-model.ts'
import {
  BoundedCliRunner,
  type CliExecJsonFn,
  DEFAULT_INBOX_LIMIT,
  MAX_ITEM_DISPATCH_REFS,
  type OpenPluginPanelResult,
  type ParsedBotOpenItems,
  type ParsedOrchestrationWorker,
  type ParsedWorktreePsEntry,
  activateWorktreeLocal,
  clampDoneHistoryLimit,
  closeBotChatsLocal,
  detectBotChatsCloseSupport,
  fetchAgentShowLocal,
  fetchAutomationsLocal,
  fetchBotChatsLocal,
  fetchBotDoneItemsLocal,
  fetchBotItemShowRawLocal,
  fetchBotListLocal,
  fetchBotOpenItemsLocal,
  fetchOrchestrationInboxLocal,
  fetchOrchestrationWorkersLocal,
  fetchWorktreePsLocal,
  isPtyTerminalHandle,
  normalizeDoneHistoryCursor,
  openBotChatFocusLocal,
  openPluginPanelLocal,
  resolvePluginKeyLocal,
  sendAgentMessageLocal,
  switchTerminalLocal
} from './orca-cli.ts'
import {
  STATUS_BAR_COMMAND_ID,
  type StatusBarBotInput,
  type StatusBarRenderPayload,
  type StatusBarSyncState,
  type StatusBarView,
  computeStatusBarView,
  isSameStatusBarPayload,
  normalizeStatusBarLocale
} from './status-bar.ts'
import {
  type ApplyGroupSuggestionResult,
  type AvatarPayload,
  type BotChatState,
  type BotState,
  type CompletionOrigin,
  type FleetAutomationItem,
  type FleetAutomationStatus,
  type FleetBotChatsResponse,
  type FleetBotDetail,
  type FleetBotDoneHistoryResponse,
  type FleetBotItem,
  type FleetBotNode,
  type FleetCloseBotChatsResponse,
  type FleetDetailItem,
  type FleetGroupsStoreV1,
  type FleetItemDetailResponse,
  type FleetItemDetailSuccess,
  type FleetItemPendingReply,
  type FleetKanbanBotData,
  type FleetKanbanDataResponse,
  type FleetKanbanDoneItem,
  type FleetKanbanItem,
  type FleetNeedsYouItem,
  type FleetPatch,
  type FleetRecentCompletion,
  type FleetRecentCompletionsStoreV1,
  type FleetReplyNeedsYouInput,
  type FleetReplyNeedsYouResponse,
  type FleetSnapshot,
  type FleetTheme,
  type FleetViewMode,
  type FleetWaitingDetailItem,
  type FleetWorkerNode,
  type FocusResult,
  DEFAULT_FLOW_SPLIT_RATIO,
  FLOW_SPLIT_RATIO_STORAGE_KEY,
  GROUPS_STORAGE_KEY,
  type GroupActionResult,
  JUST_FINISHED_TTL_MS,
  OWNER_AVATAR_STORAGE_KEY,
  RECENT_COMPLETION_UNREAD_TTL_MS,
  RECENT_COMPLETIONS_STORAGE_KEY,
  THEME_STORAGE_KEY,
  VIEW_MODE_STORAGE_KEY,
  type WorkerRunState,
  clampFlowSplitRatio,
  computeSummary,
  normalizeFsPath,
  validateFleetTheme,
  validateFleetViewMode,
  validateOwnerAvatarDataUrl
} from './protocol.ts'

const MAX_TRACKED_HANDOFF_IDS = 300
const MIN_COLLAB_EXPIRY_TIMER_MS = 250
const KANBAN_BUCKET_CAP = 12
const AUTOMATIONS_CACHE_TTL_MS = 60_000
const DONE_HISTORY_CACHE_TTL_MS = 45_000
const DONE_HISTORY_CACHE_MAX_ENTRIES = 60
const ITEM_DETAIL_CACHE_TTL_MS = 15_000
const ITEM_DETAIL_CACHE_MAX_ENTRIES = 30
const PENDING_REPLY_TTL_MS = 180_000
const PENDING_REPLY_COOLDOWN_MS = 60_000
const PENDING_REPLY_UNCERTAIN_COOLDOWN_MS = 30_000
const MAX_LIVE_CHAT_STATES_PER_BOT = 50
const MAX_CHAT_TITLES_PER_BOT = MAX_LIVE_CHAT_STATES_PER_BOT
const HIDDEN_EVENT_DEBOUNCE_MS = 250
const HIDDEN_WAL_DEBOUNCE_MS = 400
const HIDDEN_WAL_COOLDOWN_MS = 15_000
const HIDDEN_WAL_MAX_TARGETS = 5
const HIDDEN_CLI_BACKOFF_STEPS_MS = [15_000, 30_000, 60_000, 120_000] as const
const STATUS_BAR_COLD_SYNC_THRESHOLD_MS = 301
const STATUS_BAR_SYNCING_MIN_DWELL_MS = 350
const STATUS_BAR_URGENT_PRIORITIES = new Set(['P0', 'P1', 'P2'])
const STATUS_BAR_FATAL_ERROR_CODES = new Set([
  'unavailable',
  'not_permitted',
  'unknown_method',
  'capability_denied'
])

interface WorkspaceHostRow {
  id: string
  kind: 'worktree' | 'folder'
  name: string
  project?: string | null
  projectId?: string | null
  path: string
  branch: string | null
  hostId: string | null
  status?: {
    state: 'working' | 'permission' | 'done' | 'active' | 'inactive'
    unread: boolean
    terminalCount: number
    lastActivityAt: number | null
  }
}

interface InternalBotRecord {
  meta: LocalBotMetadata
  workspaceListId: string | null
  hostState: 'working' | 'permission' | 'done' | 'active' | 'inactive'
  agentState: WorkerRunState | null
  activeChatSessionId: string | null
  homeChatId: string | null
  liveChatStates: Map<string, LiveChatStateHint>
  chatTitleById: Map<string, string>
  unread: boolean
  lastActivityAt: number
  justFinishedAt: number | null
  needsYouItems: FleetNeedsYouItem[]
  needsYouFullItems: FleetBotItem[]
  waitingItems: FleetBotItem[]
  plannedItems: FleetBotItem[]
  inProgressItems: FleetBotItem[]
  lastFastEventTs: number
  lastNeedsYouCliStartedAt: number
  lastNeedsYouSyncAt: number
  itemsDirtySeq: number
  syncedItemsSeq: number
  paused: boolean
  openChatsCount: number | null
}

interface InternalWorkerRecord {
  id: string
  path: string
  workspaceListId: string | null
  worktreeId: string | null
  name: string
  repo: string | null
  branch: string | null
  botName: string | null
  agent: string | null
  state: WorkerRunState
  taskTitle: string | null
  terminalId: string | null
  sessionId: string | null
  paneKey: string | null
  dispatchId: string | null
  taskId: string | null
  originChatId: string | null
  prLink: FleetWorkerNode['prLink']
  createdSeq: number
  lastActivityAt: number
  lastFastEventTs: number
}

export interface FleetEngineOptions {
  botsRoot?: string
  appSupportDir?: string
  cliExecFn?: CliExecJsonFn
  maxCliConcurrency?: number
  cliTimeoutMs?: number
  patchDebounceMs?: number
  reconcileIntervalMs?: number
  panelTtlMs?: number
  justFinishedTtlMs?: number
  idleWalSweepCooldownMs?: number
  botListSyncTtlMs?: number
  now?: () => number
  enableWatchers?: boolean
  enableStatusBar?: boolean
  statusBarLocale?: string
  pluginKey?: string
  openPluginPanel?: () => Promise<OpenPluginPanelResult>
}

export function supportsAgentsListWorkspaceId(
  api: { major?: number; minor?: number } | null | undefined
): boolean {
  if (!api || typeof api.major !== 'number' || typeof api.minor !== 'number') return false
  return api.major > 1 || (api.major === 1 && api.minor >= 10)
}

export function getDefaultOrcaAppSupportDir(): string {
  if (process.platform === 'darwin') {
    return path.join(os.homedir(), 'Library', 'Application Support', 'orca')
  }
  if (process.platform === 'win32') {
    const appData = process.env.APPDATA || path.join(os.homedir(), 'AppData', 'Roaming')
    return path.join(appData, 'orca')
  }
  const xdg = process.env.XDG_CONFIG_HOME || path.join(os.homedir(), '.config')
  return path.join(xdg, 'orca')
}

function mapHostStatusToAgentState(
  hostState: WorkspaceHostRow['status'] extends { state: infer S } ? S | undefined : never
): WorkerRunState {
  if (hostState === 'working') return 'working'
  if (hostState === 'permission') return 'blocked'
  if (hostState === 'active') return 'waiting'
  return 'done'
}

function rankOrchestrationWorker(ow: ParsedOrchestrationWorker): number {
  if (ow.outcome === 'in_progress' && ow.liveness === 'live') return 3
  if (ow.outcome === 'in_progress') return 2
  if (ow.liveness === 'live') return 1
  return 0
}

type WorktreePsAgentEntry = ParsedWorktreePsEntry['agents'][number]

interface WorktreeWorkerCandidate {
  orch: ParsedOrchestrationWorker | null
  agent: WorktreePsAgentEntry | null
}

function computeWorkerKey(identity: {
  dispatchId?: string | null
  sessionId?: string | null
  worktreeId?: string | null
  path: string
}): string {
  const dispatch = typeof identity.dispatchId === 'string' ? identity.dispatchId.trim() : ''
  if (dispatch) return dispatch
  const session = typeof identity.sessionId === 'string' ? identity.sessionId.trim() : ''
  if (session) return session
  const worktreeId = typeof identity.worktreeId === 'string' ? identity.worktreeId.trim() : ''
  if (worktreeId) return worktreeId
  return identity.path
}

function isOrchWorkerFailed(
  ow: ParsedOrchestrationWorker,
  agent?: WorktreePsAgentEntry | null
): boolean {
  const outcome = (ow.outcome ?? '').trim().toLowerCase()
  const state = ow.state.trim().toLowerCase()
  const isFailed = outcome === 'failed' || outcome === 'error' || state === 'failed' || state === 'error'
  if (!isFailed) return false
  // Historical released+exited failed dispatches with no matching failed live agent must not linger forever
  if (
    ow.liveness === 'exited' &&
    ow.terminalState === 'released' &&
    agent?.state !== 'failed'
  ) {
    return false
  }
  return true
}

function isOrchWorkerSettledDone(
  ow: ParsedOrchestrationWorker,
  agent?: WorktreePsAgentEntry | null
): boolean {
  if (isOrchWorkerFailed(ow, agent)) return false
  const outcome = (ow.outcome ?? '').trim().toLowerCase()
  const state = ow.state.trim().toLowerCase()
  if (
    outcome === 'succeeded' ||
    outcome === 'cancelled' ||
    outcome === 'canceled' ||
    outcome === 'abandoned' ||
    outcome === 'done' ||
    state === 'succeeded' ||
    state === 'abandoned' ||
    state === 'done'
  ) {
    return true
  }
  return ow.liveness === 'exited'
}

function deriveCandidateWorkerState(
  wt: ParsedWorktreePsEntry,
  orch: ParsedOrchestrationWorker | null,
  agent: WorktreePsAgentEntry | null,
  isSoleInWorktree: boolean
): WorkerRunState {
  if (orch) {
    if (isOrchWorkerFailed(orch, agent)) return 'failed'
    if (isOrchWorkerSettledDone(orch, agent)) return 'done'
    if (agent) {
      if (agent.state === 'working') return 'working'
      if (agent.state === 'blocked') return 'blocked'
      if (agent.state === 'waiting') return 'waiting'
      if (agent.state === 'failed') return 'failed'
    }
    const owState = orch.state.trim().toLowerCase()
    if (owState === 'blocked') return 'blocked'
    if (owState === 'waiting') return 'waiting'
    if (orch.outcome === 'in_progress' && orch.liveness === 'live') return 'working'
    if (isSoleInWorktree) {
      if (wt.status === 'working') return 'working'
      if (wt.status === 'permission') return 'blocked'
      if (wt.status === 'error' || wt.status === 'failed') return 'failed'
    }
    return 'done'
  }

  if (agent) {
    if (agent.state === 'working') return 'working'
    if (agent.state === 'blocked') return 'blocked'
    if (agent.state === 'waiting') return 'waiting'
    if (agent.state === 'failed') return 'failed'
  }
  if (isSoleInWorktree) {
    if (wt.status === 'working') return 'working'
    if (wt.status === 'permission') return 'blocked'
    if (wt.status === 'error' || wt.status === 'failed') return 'failed'
  }
  return 'done'
}

function rankAgentForPairing(agent: WorktreePsAgentEntry): number {
  if (agent.state === 'working') return 3
  if (agent.state === 'blocked' || agent.state === 'waiting') return 2
  if (agent.state === 'failed') return 1
  return 0
}

function pairWorktreeWorkers(
  wt: ParsedWorktreePsEntry,
  orchList: readonly ParsedOrchestrationWorker[]
): WorktreeWorkerCandidate[] {
  if (orchList.length === 0) {
    const activeAgents = wt.agents.filter((a) => a.state !== 'done')
    if (activeAgents.length > 0) {
      const seenSessionIds = new Set<string>()
      const deduped: WorktreeWorkerCandidate[] = []
      for (const agent of activeAgents) {
        const sid = agent.orcaSessionId?.trim() || ''
        if (sid) {
          if (seenSessionIds.has(sid)) continue
          seenSessionIds.add(sid)
        }
        deduped.push({ orch: null, agent })
      }
      return deduped
    }
    return [{ orch: null, agent: selectPrimaryWorktreeAgent(wt.agents) ?? null }]
  }

  const usedAgentIndices = new Set<number>()
  const matchedAgentByOrchIdx = new Map<number, WorktreePsAgentEntry>()

  // Pass 1a: Exact 1-to-1 match by dispatchId across ALL orch workers first
  for (let i = 0; i < orchList.length; i += 1) {
    const owDispatch = orchList[i].dispatchId.trim()
    if (!owDispatch) continue
    const matchIdx = wt.agents.findIndex(
      (a, j) => !usedAgentIndices.has(j) && Boolean(a.dispatchId && a.dispatchId === owDispatch)
    )
    if (matchIdx >= 0) {
      usedAgentIndices.add(matchIdx)
      matchedAgentByOrchIdx.set(i, wt.agents[matchIdx])
    }
  }

  // Pass 1b: Match remaining orch workers by taskId, excluding agents pinned to a different dispatchId
  // and preferring higher-ranked / fresher agents when the same taskId was retried on this worktree.
  for (let i = 0; i < orchList.length; i += 1) {
    if (matchedAgentByOrchIdx.has(i)) continue
    const ow = orchList[i]
    const owDispatch = ow.dispatchId.trim()
    const owTask = ow.taskId.trim()
    if (!owTask) continue

    let bestIdx = -1
    let bestRank = -1
    let bestTs = -1
    for (let j = 0; j < wt.agents.length; j += 1) {
      if (usedAgentIndices.has(j)) continue
      const a = wt.agents[j]
      if (!a.taskId || a.taskId !== owTask) continue
      if (a.dispatchId && owDispatch && a.dispatchId !== owDispatch) continue
      const rank = rankAgentForPairing(a)
      const ts = a.updatedAt ?? 0
      if (bestIdx < 0 || rank > bestRank || (rank === bestRank && ts > bestTs)) {
        bestIdx = j
        bestRank = rank
        bestTs = ts
      }
    }
    if (bestIdx >= 0) {
      usedAgentIndices.add(bestIdx)
      matchedAgentByOrchIdx.set(i, wt.agents[bestIdx])
    }
  }

  // Pass 1c: Match remaining orch workers by exact PTY terminalId/paneKey (never across conflicting dispatchId)
  for (let i = 0; i < orchList.length; i += 1) {
    if (matchedAgentByOrchIdx.has(i)) continue
    const ow = orchList[i]
    const owDispatch = ow.dispatchId.trim()
    const owPty = isPtyTerminalHandle(ow.terminal) ? ow.terminal.trim() : null
    if (!owPty) continue
    const matchIdx = wt.agents.findIndex(
      (a, j) =>
        !usedAgentIndices.has(j) &&
        !(a.dispatchId && owDispatch && a.dispatchId !== owDispatch) &&
        (a.terminalId === owPty || a.paneKey === owPty)
    )
    if (matchIdx >= 0) {
      usedAgentIndices.add(matchIdx)
      matchedAgentByOrchIdx.set(i, wt.agents[matchIdx])
    }
  }

  // Pass 2: Positional fallback ONLY for active (non-settled-done) orch workers against remaining active agents
  const remainingActiveAgentIndices = wt.agents
    .map((a, idx) => ({ a, idx }))
    .filter(({ a, idx }) => !usedAgentIndices.has(idx) && a.state !== 'done')
    .sort((x, y) => rankAgentForPairing(y.a) - rankAgentForPairing(x.a) || (y.a.updatedAt ?? 0) - (x.a.updatedAt ?? 0))

  let nextActiveAgentCursor = 0
  for (let i = 0; i < orchList.length; i += 1) {
    if (matchedAgentByOrchIdx.has(i)) continue
    const ow = orchList[i]
    if (isOrchWorkerSettledDone(ow)) continue
    if (nextActiveAgentCursor < remainingActiveAgentIndices.length) {
      const picked = remainingActiveAgentIndices[nextActiveAgentCursor++]
      usedAgentIndices.add(picked.idx)
      matchedAgentByOrchIdx.set(i, picked.a)
    }
  }

  // Pass 3: Single-dispatch fallback (e.g. justFinished retention when sole orch worker and done agent exist)
  if (orchList.length === 1 && !matchedAgentByOrchIdx.has(0)) {
    const unusedAgents = wt.agents.filter((_, idx) => !usedAgentIndices.has(idx))
    const fallbackAgent = selectPrimaryWorktreeAgent(unusedAgents)
    if (fallbackAgent) {
      matchedAgentByOrchIdx.set(0, fallbackAgent)
      const fallbackIdx = wt.agents.indexOf(fallbackAgent)
      if (fallbackIdx >= 0) usedAgentIndices.add(fallbackIdx)
    }
  }

  const candidates: WorktreeWorkerCandidate[] = orchList.map((ow, i) => ({
    orch: ow,
    agent: matchedAgentByOrchIdx.get(i) ?? null
  }))

  // Pass 4: Retain remaining active non-orchestrated agents with distinct sessionId (dedup against paired & emitted)
  const seenSessionIds = new Set<string>()
  for (const paired of matchedAgentByOrchIdx.values()) {
    const sid = canonicalBotChatId(paired.orcaSessionId)
    if (sid) seenSessionIds.add(sid)
  }
  for (let j = 0; j < wt.agents.length; j += 1) {
    if (usedAgentIndices.has(j)) continue
    const agent = wt.agents[j]
    const sid = canonicalBotChatId(agent.orcaSessionId)
    if (agent.state === 'done' || !sid || seenSessionIds.has(sid)) continue
    seenSessionIds.add(sid)
    candidates.push({ orch: null, agent })
  }

  return candidates
}

function truncateDetailText(raw: string | null | undefined, maxLen: number): string {
  if (!raw || typeof raw !== 'string') return ''
  const clean = raw.replace(/\s+/g, ' ').trim()
  const chars = Array.from(clean)
  if (chars.length <= maxLen) return clean
  return `${chars.slice(0, Math.max(1, maxLen - 1)).join('').trimEnd()}…`
}

function pruneLiveChatStates(map: Map<string, LiveChatStateHint>): void {
  if (map.size <= MAX_LIVE_CHAT_STATES_PER_BOT) return
  const ordered = [...map.entries()].sort((a, b) => (a[1].updatedAt ?? 0) - (b[1].updatedAt ?? 0))
  const excess = map.size - MAX_LIVE_CHAT_STATES_PER_BOT
  for (let i = 0; i < excess; i += 1) {
    map.delete(ordered[i][0])
  }
}

function setBoundedLiveChatState(
  map: Map<string, LiveChatStateHint>,
  chatId: string,
  hint: LiveChatStateHint
): void {
  if (map.has(chatId)) {
    map.delete(chatId)
  }
  map.set(chatId, hint)
  pruneLiveChatStates(map)
}

function canonicalBotChatId(raw: string | null | undefined): string | null {
  const clean = normalizeChatSessionId(raw)
  return clean ? clean.toLowerCase() : null
}

function extractMeaningfulChatTitle(
  activityTitle: string | null | undefined,
  conversationName: string | null | undefined
): string {
  for (const raw of [activityTitle, conversationName]) {
    if (!raw || typeof raw !== 'string') continue
    const trimmed = raw.trim()
    if (!trimmed || trimmed.toLowerCase() === 'home') continue
    const clean = sanitizeCompletionSummary(trimmed)
    if (clean) return clean
  }
  return ''
}

function setBoundedChatTitle(map: Map<string, string>, chatId: string, title: string): void {
  const key = canonicalBotChatId(chatId)
  if (!key || !title) return
  if (map.has(key)) {
    map.delete(key)
  }
  map.set(key, title)
  while (map.size > MAX_CHAT_TITLES_PER_BOT) {
    const oldestKey = map.keys().next().value
    if (oldestKey === undefined) break
    map.delete(oldestKey)
  }
}

export function deriveBotState(
  bot: InternalBotRecord,
  workers: readonly FleetWorkerNode[],
  collab?: BotCollabSummary
): { state: BotState; runningWorkerCount: number; needsYouCount: number } {
  const runningWorkerCount = workers.filter((w) => w.state === 'working').length
  const selfWorking = bot.agentState === 'working' || bot.hostState === 'working'
  const isRunning = selfWorking || runningWorkerCount > 0

  const selfNeedsPermission = bot.hostState === 'permission' || bot.agentState === 'blocked'
  const blockedWorkerCount = workers.filter((w) => w.state === 'blocked').length
  const needsYouCount = bot.needsYouItems.length
  const hasNeedsYou = needsYouCount > 0 || selfNeedsPermission || blockedWorkerCount > 0
  const resolvedNeedsYouCount = Math.max(
    needsYouCount,
    blockedWorkerCount,
    selfNeedsPermission ? 1 : 0
  )

  if (isRunning && hasNeedsYou) {
    return {
      state: 'running_needs_you',
      runningWorkerCount,
      needsYouCount: resolvedNeedsYouCount
    }
  }
  if (hasNeedsYou) {
    return {
      state: 'needs_you',
      runningWorkerCount,
      needsYouCount: resolvedNeedsYouCount
    }
  }
  if (isRunning) {
    return { state: 'running', runningWorkerCount, needsYouCount: 0 }
  }
  const hasError = bot.agentState === 'failed' || workers.some((w) => w.state === 'failed')
  if (hasError) {
    return { state: 'error', runningWorkerCount: 0, needsYouCount: 0 }
  }
  // Waiting strictly overrides just_finished (covers waiting items, outbound pending peer asks, and waiting agent/worker)
  const outboundPendingAsks = collab?.outboundPendingCount ?? 0
  const anyWorkerWaiting = workers.some((w) => w.state === 'waiting')
  const isWaiting =
    bot.waitingItems.length > 0 ||
    outboundPendingAsks > 0 ||
    bot.agentState === 'waiting' ||
    bot.hostState === 'active' ||
    anyWorkerWaiting
  if (isWaiting) {
    return { state: 'waiting', runningWorkerCount: 0, needsYouCount: 0 }
  }
  if (bot.justFinishedAt !== null) {
    return { state: 'just_finished', runningWorkerCount: 0, needsYouCount: 0 }
  }
  if (bot.plannedItems.length > 0) {
    return { state: 'planned', runningWorkerCount: 0, needsYouCount: 0 }
  }
  return { state: 'idle', runningWorkerCount: 0, needsYouCount: 0 }
}

export class FleetEngine {
  private readonly orca: OrcaWorkerApi
  private readonly botsRoot: string
  private readonly appSupportDir: string
  private readonly now: () => number
  private readonly patchDebounceMs: number
  private readonly reconcileIntervalMs: number
  private readonly panelTtlMs: number
  private readonly justFinishedTtlMs: number
  private readonly idleWalSweepCooldownMs: number
  private readonly botListSyncTtlMs: number
  private readonly enableWatchers: boolean
  private lastBotListSyncAt = 0

  readonly cliRunner: BoundedCliRunner
  readonly avatarLoader: AvatarLoader
  private readonly hiddenCliRunner: BoundedCliRunner

  private statusBarEnabled: boolean
  private readonly statusBarLocale: string
  private cachedPluginKey: string | null
  private readonly openPluginPanelFn?: () => Promise<OpenPluginPanelResult>
  private statusBarSyncState: StatusBarSyncState = 'syncing'
  private statusBarSyncStartedAt = 0
  private statusBarCanOpenPanel: boolean | null = null
  private lastStatusBarPayload: StatusBarRenderPayload | null = null
  private statusBarSyncThresholdTimer: ReturnType<typeof setTimeout> | null = null
  private statusBarDwellTimer: ReturnType<typeof setTimeout> | null = null
  private statusBarSyncingShownAt: number | null = null
  private statusBarMicrotaskQueued = false
  private statusBarUpdateInFlight = false
  private statusBarUpdateDirty = false
  private hiddenEventDebounceTimer: ReturnType<typeof setTimeout> | null = null
  private hiddenWalDebounceTimer: ReturnType<typeof setTimeout> | null = null
  private hiddenWalCooldownTimer: ReturnType<typeof setTimeout> | null = null
  private readonly hiddenPendingBotIds = new Set<string>()
  private hiddenWalPending = false
  private lastHiddenWalSweepAt = 0
  private hiddenCliFailureCount = 0
  private hiddenCliBackoffUntil = 0

  private readonly disposables: Disposable[] = []
  private readonly botsById = new Map<string, InternalBotRecord>()
  private readonly botIdByPath = new Map<string, string>()
  private readonly botIdByWorkspaceListId = new Map<string, string>()
  private readonly botIdByNameLower = new Map<string, string>()

  private readonly workersByKey = new Map<string, InternalWorkerRecord>()
  private nextWorkerSeq = 1
  private readonly closingBotChatsInFlight = new Set<string>()
  private readonly hostWorkspacesByPath = new Map<string, WorkspaceHostRow>()

  // Cross-bot collaboration state (purely resolved by src/collab.ts)
  private sessionLookup = new Map<string, SessionLookupEntry>()
  private workerOwnerLookup = new Map<string, SessionLookupEntry>()
  private latestInboxMessages: ParsedInboxMessage[] = []
  private collabByBotId = new Map<string, BotCollabSummary>()
  private readonly handoffFirstSeenAt = new Map<string, number>()
  private readonly msgFirstSeenAt = new Map<string, number>()
  private readonly liveHandoffArrivedAt = new Map<string, number>()
  private readonly settledHandoffIds = new Map<string, number>()
  private collabBaselineHydrated = false
  private inboxBaselineLoaded = false
  private idleRotationCursor = 0

  private groupsStore: FleetGroupsStoreV1 = reconcileGroupsStore(null, [])
  private completionsStore: FleetRecentCompletionsStoreV1 = reconcileRecentCompletionsStore(null, 0)
  private ownerAvatarDataUrl: string | null = null
  private theme: FleetTheme = 'follow'
  private viewMode: FleetViewMode = 'deck'
  private flowSplitRatio = DEFAULT_FLOW_SPLIT_RATIO
  private seq = 0
  private readonly dirtyBotIds = new Set<string>()
  private readonly removedBotIds = new Set<string>()
  private groupsDirty = false
  private completionsDirty = false
  private patchTimer: ReturnType<typeof setTimeout> | null = null
  private justFinishedTimer: ReturnType<typeof setTimeout> | null = null
  private collabExpiryTimer: ReturnType<typeof setTimeout> | null = null
  private completionsExpiryTimer: ReturnType<typeof setTimeout> | null = null
  private completionsPersistTimer: ReturnType<typeof setTimeout> | null = null
  private reconcileTimer: ReturnType<typeof setInterval> | null = null
  private walDebounceTimer: ReturnType<typeof setTimeout> | null = null
  private idleWalSweepTimer: ReturnType<typeof setTimeout> | null = null
  private pendingOrchWal = false
  private pendingBotItemsWal = false
  private orchDirtyWhileHidden = false
  private itemsDirtySeq = 0
  private globalBotItemsSeq = 0
  private lastBotItemsWalFingerprint: string | null = null
  private lastIdleWalSweepAt = 0
  private botsDirDebounceTimer: ReturnType<typeof setTimeout> | null = null

  private botsWatcher: fs.FSWatcher | null = null
  private walWatcher: fs.FSWatcher | null = null
  private walWatcherActive = false
  private cliUnavailable = false
  private disposed = false

  // Track open visible panels: panelId -> lastHeartbeatTs
  private readonly activePanels = new Map<string, number>()

  // Kanban automations 60s TTL singleflight cache (never triggers outside explicit fleet.kanbanData)
  private automationsCache: {
    items: FleetAutomationItem[]
    status: FleetAutomationStatus
    fetchedAt: number
  } | null = null
  private automationsInFlight: Promise<{
    automations: FleetAutomationItem[]
    status: FleetAutomationStatus
  }> | null = null
  private automationsWarmupTimer: ReturnType<typeof setTimeout> | null = null

  // Dedicated 1-slot FIFO concurrency gate + 45s TTL cache (cap 60) + singleflight for fleet.botDoneHistory
  private doneHistoryGateActive = false
  private readonly doneHistoryGateWaiters: Array<() => void> = []
  private readonly doneHistoryCache = new Map<
    string,
    {
      botId: string
      items: FleetKanbanDoneItem[]
      nextCursor: string | null
      fetchedAt: number
      globalItemsSeq: number
      botCompletionGen: number
    }
  >()
  private readonly doneHistoryInFlight = new Map<string, Promise<FleetBotDoneHistoryResponse>>()
  private readonly botCompletionGenByBotId = new Map<string, number>()

  // Dedicated 1-slot FIFO gate + 15s TTL LRU cache (cap 30) + singleflight for fleet.itemDetail
  private itemDetailGateActive = false
  private readonly itemDetailGateWaiters: Array<() => void> = []
  private readonly itemDetailCache = new Map<
    string,
    {
      detail: FleetItemDetailSuccess
      fetchedAt: number
      globalItemsSeq: number
    }
  >()
  private readonly itemDetailInFlight = new Map<string, Promise<FleetItemDetailResponse>>()
  private itemDetailInvalidationSeq = 0

  // Per-itemNumber exclusive lock + at-most-once pending reply ledger for fleet.replyNeedsYou
  private readonly replyInFlightByItemNumber = new Map<number, Promise<void>>()
  private readonly pendingRepliesByItemNumber = new Map<
    number,
    {
      botId: string
      askEventId: string
      sentAt: number
      uncertain: boolean
    }
  >()

  // In-memory 200-event ring buffer for on-demand fleet.stateHistory (0 CLI calls, 0 snapshot bloat)
  private readonly stateTransitionTracker: StateTransitionTracker

  constructor(orca: OrcaWorkerApi, options?: FleetEngineOptions) {
    this.orca = orca
    this.botsRoot = options?.botsRoot ?? getDefaultBotsRoot()
    this.appSupportDir = options?.appSupportDir ?? getDefaultOrcaAppSupportDir()
    this.now = options?.now ?? (() => Date.now())
    this.patchDebounceMs = options?.patchDebounceMs ?? 100
    this.reconcileIntervalMs = options?.reconcileIntervalMs ?? 25_000
    this.panelTtlMs = options?.panelTtlMs ?? 35_000
    this.justFinishedTtlMs = options?.justFinishedTtlMs ?? JUST_FINISHED_TTL_MS
    this.idleWalSweepCooldownMs = options?.idleWalSweepCooldownMs ?? 5_000
    this.botListSyncTtlMs = options?.botListSyncTtlMs ?? 60_000
    this.enableWatchers = options?.enableWatchers ?? true

    this.cliRunner = new BoundedCliRunner({
      execFn: options?.cliExecFn,
      maxConcurrency: options?.maxCliConcurrency ?? 3,
      timeoutMs: options?.cliTimeoutMs ?? 4_000
    })
    this.hiddenCliRunner = new BoundedCliRunner({
      execFn: options?.cliExecFn,
      maxConcurrency: 1,
      timeoutMs: options?.cliTimeoutMs ?? 4_000
    })
    this.avatarLoader = new AvatarLoader(this.botsRoot)
    this.stateTransitionTracker = new StateTransitionTracker(STATE_HISTORY_MAX_EVENTS, this.now())

    const hasStatusBarApi = Boolean(this.orca.host?.has?.('statusBar.update'))
    const wantStatusBar = options?.enableStatusBar ?? hasStatusBarApi
    this.statusBarEnabled = Boolean(wantStatusBar) && hasStatusBarApi
    const defaultLocaleTag =
      options?.statusBarLocale ??
      process.env.ORCA_LOCALE ??
      process.env.LC_ALL ??
      process.env.LANG ??
      Intl.DateTimeFormat().resolvedOptions().locale
    this.statusBarLocale = normalizeStatusBarLocale(defaultLocaleTag)
    this.cachedPluginKey = options?.pluginKey?.trim() || null
    this.openPluginPanelFn = options?.openPluginPanel
  }

  async start(): Promise<void> {
    this.lastBotItemsWalFingerprint = this.readBotItemsWalFingerprint()
    this.statusBarSyncStartedAt = this.now()
    this.statusBarSyncState = 'syncing'
    if (this.statusBarEnabled && !this.disposed) {
      // Immediately hide static manifest placeholder on cold start (P8a) to avoid first-frame "Standby" flash.
      void this.flushStatusBarUpdateNow()
      this.statusBarSyncThresholdTimer = setTimeout(() => {
        this.statusBarSyncThresholdTimer = null
        if (this.statusBarSyncState === 'syncing') {
          this.scheduleStatusBarUpdate()
        }
      }, STATUS_BAR_COLD_SYNC_THRESHOLD_MS)
    }
    await this.loadLocalBotsAndGroups()
    await this.syncHostWorkspaces()
    this.syncStateTransitionTracker()
    if (this.statusBarSyncThresholdTimer) {
      clearTimeout(this.statusBarSyncThresholdTimer)
      this.statusBarSyncThresholdTimer = null
    }
    this.registerEventListeners()
    this.registerRpcHandlers()
    this.registerCommandHandlers()
    if (this.enableWatchers) {
      this.startBotsWatcher()
      this.startWalDoorbellWatcher()
    }
    this.scheduleStatusBarUpdate()
  }

  dispose(): void {
    this.disposed = true
    if (this.patchTimer) clearTimeout(this.patchTimer)
    if (this.justFinishedTimer) clearTimeout(this.justFinishedTimer)
    if (this.collabExpiryTimer) clearTimeout(this.collabExpiryTimer)
    if (this.completionsExpiryTimer) clearTimeout(this.completionsExpiryTimer)
    if (this.completionsPersistTimer) clearTimeout(this.completionsPersistTimer)
    if (this.reconcileTimer) clearInterval(this.reconcileTimer)
    if (this.walDebounceTimer) clearTimeout(this.walDebounceTimer)
    if (this.idleWalSweepTimer) clearTimeout(this.idleWalSweepTimer)
    if (this.botsDirDebounceTimer) clearTimeout(this.botsDirDebounceTimer)
    if (this.statusBarSyncThresholdTimer) clearTimeout(this.statusBarSyncThresholdTimer)
    if (this.statusBarDwellTimer) clearTimeout(this.statusBarDwellTimer)
    this.clearHiddenTimers()
    this.patchTimer = null
    this.justFinishedTimer = null
    this.collabExpiryTimer = null
    this.completionsExpiryTimer = null
    this.completionsPersistTimer = null
    this.reconcileTimer = null
    this.walDebounceTimer = null
    this.idleWalSweepTimer = null
    this.botsDirDebounceTimer = null
    this.statusBarSyncThresholdTimer = null
    this.statusBarDwellTimer = null
    this.statusBarSyncingShownAt = null
    this.statusBarMicrotaskQueued = false
    this.statusBarUpdateDirty = false
    this.hiddenPendingBotIds.clear()
    this.hiddenWalPending = false

    try {
      this.botsWatcher?.close()
    } catch {
      // ignore
    }
    try {
      this.walWatcher?.close()
    } catch {
      // ignore
    }
    this.botsWatcher = null
    this.walWatcher = null
    this.walWatcherActive = false
    this.activePanels.clear()
    this.doneHistoryCache.clear()
    this.doneHistoryInFlight.clear()
    this.itemDetailCache.clear()
    this.itemDetailInFlight.clear()
    this.pendingRepliesByItemNumber.clear()
    this.replyInFlightByItemNumber.clear()
    if (this.automationsWarmupTimer) {
      clearTimeout(this.automationsWarmupTimer)
      this.automationsWarmupTimer = null
    }
    this.automationsInFlight = null
    while (this.doneHistoryGateWaiters.length > 0) {
      const wake = this.doneHistoryGateWaiters.shift()
      wake?.()
    }
    while (this.itemDetailGateWaiters.length > 0) {
      const wake = this.itemDetailGateWaiters.shift()
      wake?.()
    }
    this.hiddenCliRunner.dispose()
    this.cliRunner.dispose()
    for (const d of this.disposables) {
      try {
        d.dispose()
      } catch {
        // ignore
      }
    }
    this.disposables.length = 0
  }

  hasActivePanels(): boolean {
    const cutoff = this.now() - this.panelTtlMs
    for (const [panelId, ts] of this.activePanels) {
      if (ts < cutoff) {
        this.activePanels.delete(panelId)
      }
    }
    const active = this.activePanels.size > 0
    if (!active) {
      if (this.reconcileTimer) {
        clearInterval(this.reconcileTimer)
        this.reconcileTimer = null
      }
      if (this.idleWalSweepTimer) {
        clearTimeout(this.idleWalSweepTimer)
        this.idleWalSweepTimer = null
      }
    }
    return active
  }

  getActivePanelCount(): number {
    this.hasActivePanels()
    return this.activePanels.size
  }

  private markPanelActive(panelId: string, visible = true): boolean {
    if (!panelId || panelId === 'orca-cli') return false
    if (!visible) {
      this.activePanels.delete(panelId)
      this.hasActivePanels()
      return false
    }
    const wasEmpty = !this.hasActivePanels()
    this.activePanels.set(panelId, this.now())
    if (wasEmpty && !this.disposed) {
      this.clearHiddenTimers()
      this.hiddenPendingBotIds.clear()
      this.hiddenWalPending = false
      this.hiddenCliFailureCount = 0
      this.hiddenCliBackoffUntil = 0
      this.startReconcileTimer()
    }
    return wasEmpty
  }

  private markPanelDisconnected(panelId: string): void {
    if (!panelId) return
    this.activePanels.delete(panelId)
    this.hasActivePanels()
  }

  private startReconcileTimer(): void {
    if (this.reconcileTimer || this.disposed) return
    this.reconcileTimer = setInterval(() => {
      if (!this.hasActivePanels()) return
      void this.runBackgroundReconcile()
    }, this.reconcileIntervalMs)
  }

  private markBotItemsDirty(bot: InternalBotRecord): void {
    bot.itemsDirtySeq = ++this.itemsDirtySeq
  }

  private markAllBotItemsStale(): void {
    this.globalBotItemsSeq = ++this.itemsDirtySeq
    this.doneHistoryCache.clear()
    this.doneHistoryInFlight.clear()
    this.itemDetailInvalidationSeq += 1
    this.itemDetailCache.clear()
    this.itemDetailInFlight.clear()
  }

  private isBotItemsDirectlyDirty(bot: InternalBotRecord): boolean {
    return bot.syncedItemsSeq < 0 || bot.itemsDirtySeq > bot.syncedItemsSeq
  }

  private isBotItemsWalStale(bot: InternalBotRecord): boolean {
    return this.globalBotItemsSeq > bot.syncedItemsSeq
  }

  private readBotItemsWalFingerprint(): string | null {
    try {
      const dbPath = path.join(this.appSupportDir, 'bot-items.sqlite')
      const walPath = path.join(this.appSupportDir, 'bot-items.sqlite-wal')
      let dbSig = 'none'
      let walSig = 'none'
      try {
        const st = fs.statSync(dbPath)
        dbSig = `${st.mtimeMs}:${st.size}`
      } catch {
        // missing
      }
      try {
        const st = fs.statSync(walPath)
        walSig = `${st.mtimeMs}:${st.size}`
      } catch {
        // missing
      }
      if (dbSig === 'none' && walSig === 'none') return null
      return `${dbSig}|${walSig}`
    } catch {
      return null
    }
  }

  private probeBotItemsWalFingerprint(): boolean {
    const current = this.readBotItemsWalFingerprint()
    if (current === null) return false
    if (this.lastBotItemsWalFingerprint !== null && current !== this.lastBotItemsWalFingerprint) {
      this.lastBotItemsWalFingerprint = current
      this.markAllBotItemsStale()
      return true
    }
    if (this.lastBotItemsWalFingerprint === null) {
      this.lastBotItemsWalFingerprint = current
    }
    return false
  }

  private scheduleStaleOpenItemsRefresh(options?: {
    includeRecentlyInteracted?: boolean
    includeIdleWalStale?: boolean
    respectIdleCooldown?: boolean
  }): void {
    if (!this.hasActivePanels() || this.disposed) return
    const nowTs = this.now()
    const includeRecent = Boolean(options?.includeRecentlyInteracted)
    const includeIdleWalStale = options?.includeIdleWalStale ?? true
    const respectIdleCooldown = options?.respectIdleCooldown ?? false

    const priorityBots: InternalBotRecord[] = []
    const staleIdleBots: InternalBotRecord[] = []
    for (const bot of this.botsById.values()) {
      if (bot.paused && bot.syncedItemsSeq >= 0 && !this.isBotItemsDirectlyDirty(bot)) {
        continue
      }
      const derived = deriveBotState(
        bot,
        this.getWorkersForBot(bot.meta.name),
        this.collabByBotId.get(bot.meta.id)
      )
      const recentlyInteracted =
        includeRecent && bot.lastActivityAt > 0 && nowTs - bot.lastActivityAt < 180_000
      if (
        derived.state !== 'idle' ||
        bot.unread ||
        this.isBotItemsDirectlyDirty(bot) ||
        recentlyInteracted
      ) {
        priorityBots.push(bot)
      } else if (includeIdleWalStale && this.isBotItemsWalStale(bot)) {
        staleIdleBots.push(bot)
      }
    }

    priorityBots.sort((a, b) => b.lastActivityAt - a.lastActivityAt)
    for (const bot of priorityBots) {
      this.scheduleBotNeedsYouRefresh(bot.meta.id)
    }

    if (staleIdleBots.length === 0) return

    const triggerIdleSweep = () => {
      if (!this.hasActivePanels() || this.disposed) return
      this.lastIdleWalSweepAt = this.now()
      const stillStale = [...this.botsById.values()]
        .filter(
          (b) =>
            !(b.paused && b.syncedItemsSeq >= 0 && !this.isBotItemsDirectlyDirty(b)) &&
            (this.isBotItemsWalStale(b) || this.isBotItemsDirectlyDirty(b))
        )
        .sort((a, b) => b.lastActivityAt - a.lastActivityAt)
      for (const bot of stillStale) {
        this.scheduleBotNeedsYouRefresh(bot.meta.id)
      }
    }

    if (respectIdleCooldown && this.lastIdleWalSweepAt > 0) {
      const elapsed = nowTs - this.lastIdleWalSweepAt
      if (elapsed >= 0 && elapsed < this.idleWalSweepCooldownMs) {
        if (!this.idleWalSweepTimer) {
          const remaining = Math.max(10, this.idleWalSweepCooldownMs - elapsed)
          this.idleWalSweepTimer = setTimeout(() => {
            this.idleWalSweepTimer = null
            triggerIdleSweep()
          }, remaining)
        }
        return
      }
    }

    if (this.idleWalSweepTimer) {
      clearTimeout(this.idleWalSweepTimer)
      this.idleWalSweepTimer = null
    }
    this.lastIdleWalSweepAt = nowTs
    staleIdleBots.sort((a, b) => b.lastActivityAt - a.lastActivityAt)
    for (const bot of staleIdleBots) {
      this.scheduleBotNeedsYouRefresh(bot.meta.id)
    }
  }

  private scheduleBotListSync(options?: { force?: boolean }): void {
    if (!this.hasActivePanels() || this.disposed) return
    const force = Boolean(options?.force)
    if (
      !force &&
      this.lastBotListSyncAt > 0 &&
      this.now() - this.lastBotListSyncAt < this.botListSyncTtlMs
    ) {
      return
    }
    this.cliRunner.scheduleLane('bot-list', async () => {
      if (!this.hasActivePanels() || this.disposed) return
      if (
        !force &&
        this.lastBotListSyncAt > 0 &&
        this.now() - this.lastBotListSyncAt < this.botListSyncTtlMs
      ) {
        return
      }
      try {
        const entries = await fetchBotListLocal(this.cliRunner)
        this.lastBotListSyncAt = this.now()
        for (const entry of entries) {
          const botId =
            (entry.id && this.botsById.has(entry.id) ? entry.id : undefined) ??
            (entry.name ? this.botIdByNameLower.get(entry.name.toLowerCase()) : undefined)
          if (!botId) continue
          const bot = this.botsById.get(botId)
          if (!bot) continue
          const wasPaused = bot.paused
          let changed = false
          if (bot.paused !== entry.paused) {
            bot.paused = entry.paused
            changed = true
          }
          if (entry.chatsCount !== null && bot.openChatsCount !== entry.chatsCount) {
            bot.openChatsCount = entry.chatsCount
            changed = true
          }
          if (changed) {
            this.markBotDirty(botId)
          }
          if (wasPaused && !bot.paused) {
            this.markBotItemsDirty(bot)
            this.scheduleBotNeedsYouRefresh(botId)
          }
        }
      } catch {
        // Keep last known paused/chatsCount state on transient CLI failure
      }
    })
  }

  private async runBackgroundReconcile(): Promise<void> {
    if (!this.hasActivePanels() || this.disposed) return
    await this.syncHostWorkspaces()
    this.scheduleWorktreePsRefresh()
    this.scheduleBotListSync()
    this.probeBotItemsWalFingerprint()
    // Refresh open items for active/unread/dirty/WAL-stale bots immediately; rotate other stale idle bots gently
    // Skip periodic polling for paused bots once initial sync has succeeded (preserving existing needs_you cache).
    const staleIdleBotIds: string[] = []
    const walStaleIdleBots: InternalBotRecord[] = []
    for (const bot of this.botsById.values()) {
      if (bot.paused && bot.syncedItemsSeq >= 0 && !this.isBotItemsDirectlyDirty(bot)) {
        continue
      }
      const workers = this.getWorkersForBot(bot.meta.name)
      const derived = deriveBotState(bot, workers, this.collabByBotId.get(bot.meta.id))
      if (derived.state !== 'idle' || bot.unread || this.isBotItemsDirectlyDirty(bot)) {
        this.scheduleBotNeedsYouRefresh(bot.meta.id)
      } else if (this.isBotItemsWalStale(bot)) {
        walStaleIdleBots.push(bot)
      } else if (this.now() - bot.lastNeedsYouSyncAt > 60_000) {
        staleIdleBotIds.push(bot.meta.id)
      }
    }
    if (walStaleIdleBots.length > 0) {
      walStaleIdleBots.sort((a, b) => b.lastActivityAt - a.lastActivityAt)
      for (const bot of walStaleIdleBots) {
        this.scheduleBotNeedsYouRefresh(bot.meta.id)
      }
    } else {
      this.scheduleIdleRotationRefresh(staleIdleBotIds, 4)
    }
  }

  private scheduleIdleRotationRefresh(idleBotIds: readonly string[], maxCount: number): void {
    if (idleBotIds.length === 0 || maxCount <= 0) return
    const count = Math.min(maxCount, idleBotIds.length)
    for (let i = 0; i < count; i += 1) {
      const idx = (this.idleRotationCursor + i) % idleBotIds.length
      this.scheduleBotNeedsYouRefresh(idleBotIds[idx])
    }
    this.idleRotationCursor = (this.idleRotationCursor + count) % Math.max(1, idleBotIds.length)
  }

  private async loadLocalBotsAndGroups(): Promise<void> {
    const localBots = scanLocalBots(this.botsRoot)
    const seenIds = new Set<string>()

    for (const meta of localBots) {
      seenIds.add(meta.id)
      const existing = this.botsById.get(meta.id)
      if (existing) {
        existing.meta = meta
      } else {
        this.botsById.set(meta.id, {
          meta,
          workspaceListId: null,
          hostState: 'inactive',
          agentState: null,
          activeChatSessionId: null,
          homeChatId: null,
          liveChatStates: new Map(),
          chatTitleById: new Map(),
          unread: false,
          lastActivityAt: 0,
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
          syncedItemsSeq: -1,
          paused: false,
          openChatsCount: null
        })
      }
      this.dirtyBotIds.add(meta.id)
    }

    for (const botId of [...this.botsById.keys()]) {
      if (!seenIds.has(botId)) {
        this.botsById.delete(botId)
        this.removedBotIds.add(botId)
      }
    }

    this.rebuildBotLookupMaps()

    let storedRaw: unknown = null
    try {
      storedRaw = await this.orca.storage.get(GROUPS_STORAGE_KEY)
    } catch {
      storedRaw = null
    }
    this.groupsStore = reconcileGroupsStore(
      storedRaw,
      [...this.botsById.values()].map((b) => b.meta)
    )
    try {
      const rawAvatar = await this.orca.storage.get(OWNER_AVATAR_STORAGE_KEY)
      this.ownerAvatarDataUrl = validateOwnerAvatarDataUrl(rawAvatar)
    } catch {
      this.ownerAvatarDataUrl = null
    }
    try {
      const rawTheme = await this.orca.storage.get(THEME_STORAGE_KEY)
      this.theme = validateFleetTheme(rawTheme)
    } catch {
      this.theme = 'follow'
    }
    try {
      const rawViewMode = await this.orca.storage.get(VIEW_MODE_STORAGE_KEY)
      this.viewMode = validateFleetViewMode(rawViewMode)
    } catch {
      this.viewMode = 'deck'
    }
    try {
      const rawSplitRatio = await this.orca.storage.get(FLOW_SPLIT_RATIO_STORAGE_KEY)
      this.flowSplitRatio = clampFlowSplitRatio(rawSplitRatio)
    } catch {
      this.flowSplitRatio = DEFAULT_FLOW_SPLIT_RATIO
    }
    try {
      const rawCompletions = await this.orca.storage.get(RECENT_COMPLETIONS_STORAGE_KEY)
      this.completionsStore = reconcileRecentCompletionsStore(rawCompletions, this.now())
    } catch {
      this.completionsStore = reconcileRecentCompletionsStore(null, this.now())
    }
    this.scheduleCompletionExpiry()
    this.groupsDirty = true
    this.completionsDirty = true
  }

  private rebuildBotLookupMaps(): void {
    this.botIdByPath.clear()
    this.botIdByWorkspaceListId.clear()
    this.botIdByNameLower.clear()
    for (const record of this.botsById.values()) {
      this.botIdByPath.set(record.meta.path, record.meta.id)
      this.botIdByNameLower.set(record.meta.name.toLowerCase(), record.meta.id)
      if (record.workspaceListId) {
        this.botIdByWorkspaceListId.set(record.workspaceListId, record.meta.id)
      }
    }
  }

  private async persistGroupsStore(): Promise<void> {
    try {
      await this.orca.storage.set(
        GROUPS_STORAGE_KEY,
        this.groupsStore as unknown as import('orca/worker').JsonValue
      )
    } catch (err) {
      this.orca.log(
        `orca-bot-fleet: failed to persist ${GROUPS_STORAGE_KEY}: ${err instanceof Error ? err.message : String(err)}`
      )
    }
  }

  private async persistCompletionsStore(): Promise<void> {
    if (this.completionsPersistTimer) {
      clearTimeout(this.completionsPersistTimer)
      this.completionsPersistTimer = null
    }
    try {
      await this.orca.storage.set(
        RECENT_COMPLETIONS_STORAGE_KEY,
        this.completionsStore as unknown as import('orca/worker').JsonValue
      )
    } catch (err) {
      this.orca.log(
        `orca-bot-fleet: failed to persist ${RECENT_COMPLETIONS_STORAGE_KEY}: ${err instanceof Error ? err.message : String(err)}`
      )
    }
  }

  private schedulePersistCompletions(): void {
    if (this.disposed) return
    if (this.completionsPersistTimer) clearTimeout(this.completionsPersistTimer)
    this.completionsPersistTimer = setTimeout(() => {
      this.completionsPersistTimer = null
      if (!this.disposed) {
        void this.persistCompletionsStore()
      }
    }, 250)
  }

  private scheduleCompletionExpiry(): void {
    if (this.completionsExpiryTimer) {
      clearTimeout(this.completionsExpiryTimer)
      this.completionsExpiryTimer = null
    }
    if (this.disposed) return
    const nextAt = getNextCompletionExpiryAt(this.completionsStore)
    if (nextAt === null) return
    // Clamp timer delay to max safe 32-bit signed int (~24.8 days)
    const delayMs = Math.min(2_147_000_000, Math.max(0, nextAt - this.now()))
    this.completionsExpiryTimer = setTimeout(() => {
      this.completionsExpiryTimer = null
      this.expireCompletions()
    }, delayMs)
  }

  private expireCompletions(): void {
    if (this.disposed) return
    const nowTs = this.now()
    const prevCount = this.completionsStore.items.length
    const prevBotIds = new Set(this.completionsStore.items.map((i) => i.botId))
    this.completionsStore = pruneAndBoundCompletionsStore(this.completionsStore, nowTs)
    if (this.completionsStore.items.length !== prevCount) {
      for (const botId of prevBotIds) {
        const bot = this.botsById.get(botId)
        if (bot && bot.unread && bot.justFinishedAt === null && !this.hasUnreadCompletionForBot(botId)) {
          bot.unread = false
          this.markBotDirty(botId)
        }
      }
      this.markCompletionsDirty()
      this.schedulePersistCompletions()
    }
    this.scheduleCompletionExpiry()
  }

  private hasUnreadCompletionForBot(botId: string): boolean {
    return this.completionsStore.items.some((i) => i.botId === botId && i.readAt === null)
  }

  private getCompletionsSnapshot(): FleetRecentCompletion[] {
    const nowTs = this.now()
    const pruned = pruneAndBoundCompletionsStore(this.completionsStore, nowTs)
    if (pruned.items.length !== this.completionsStore.items.length) {
      this.completionsStore = pruned
      this.schedulePersistCompletions()
      this.scheduleCompletionExpiry()
    }
    return this.completionsStore.items.map((i) => ({ ...i }))
  }

  private markCompletionsDirty(): void {
    this.completionsDirty = true
    this.schedulePatchFlush()
    this.scheduleStatusBarUpdate()
  }

  private invalidateBotDoneHistoryCache(botId: string): void {
    this.botCompletionGenByBotId.set(botId, (this.botCompletionGenByBotId.get(botId) ?? 0) + 1)
    for (const [key, entry] of this.doneHistoryCache) {
      if (entry.botId === botId) {
        this.doneHistoryCache.delete(key)
      }
    }
    const prefix = `${botId}\u0000`
    for (const key of this.doneHistoryInFlight.keys()) {
      if (key.startsWith(prefix)) {
        this.doneHistoryInFlight.delete(key)
      }
    }
  }

  private recordCompletion(input: RecordCompletionInput, persistImmediately = false): boolean {
    this.invalidateBotDoneHistoryCache(input.botId)
    const nowTs = this.now()
    const res = upsertRecentCompletion(this.completionsStore, input, nowTs)
    if (!res.changed) return false
    this.completionsStore = res.store
    this.scheduleCompletionExpiry()
    this.markCompletionsDirty()
    if (persistImmediately) {
      void this.persistCompletionsStore()
    } else {
      this.schedulePersistCompletions()
    }
    return true
  }

  private backfillBlankCompletionsForBot(botId: string): boolean {
    const bot = this.botsById.get(botId)
    if (!bot || bot.chatTitleById.size === 0) return false
    const res = backfillBlankCompletionSummariesInStore(
      this.completionsStore,
      botId,
      bot.chatTitleById,
      this.now()
    )
    if (!res.changed) return false
    this.completionsStore = res.store
    this.invalidateBotDoneHistoryCache(botId)
    this.scheduleCompletionExpiry()
    this.markCompletionsDirty()
    this.schedulePersistCompletions()
    return true
  }

  private markBotCompletionsReadInternal(
    botId: string,
    nowTs: number,
    upToTimestamp?: number,
    persistImmediately = false,
    excludeOrigin?: CompletionOrigin
  ): boolean {
    const res = markCompletionReadInStore(
      this.completionsStore,
      { botId, upToTimestamp, excludeOrigin },
      nowTs
    )
    if (!res.changed) return false
    this.completionsStore = res.store
    this.scheduleCompletionExpiry()
    this.markCompletionsDirty()
    if (persistImmediately) {
      void this.persistCompletionsStore()
    } else {
      this.schedulePersistCompletions()
    }
    return true
  }

  getRecentCompletions(): FleetRecentCompletion[] {
    return this.getCompletionsSnapshot()
  }

  async markCompletionRead(target: { id?: string; botId?: string }): Promise<{ ok: boolean }> {
    const nowTs = this.now()
    const res = markCompletionReadInStore(this.completionsStore, target, nowTs)
    this.completionsStore = res.store
    if (res.changed) {
      const affectedBotIds = new Set<string>()
      if (target.botId) affectedBotIds.add(target.botId)
      for (const item of this.completionsStore.items) {
        if (target.id && item.id === target.id) affectedBotIds.add(item.botId)
      }
      for (const botId of affectedBotIds) {
        const bot = this.botsById.get(botId)
        if (bot && !this.hasUnreadCompletionForBot(botId) && bot.unread) {
          bot.unread = false
          this.markBotDirty(botId)
        }
      }
      await this.persistCompletionsStore()
      this.scheduleCompletionExpiry()
      this.markCompletionsDirty()
    }
    return { ok: true }
  }

  async markAllCompletionsRead(): Promise<{ ok: boolean }> {
    const nowTs = this.now()
    const res = markAllCompletionsReadInStore(this.completionsStore, nowTs)
    this.completionsStore = res.store
    if (res.changed) {
      for (const bot of this.botsById.values()) {
        if (bot.unread && bot.justFinishedAt === null) {
          bot.unread = false
          this.markBotDirty(bot.meta.id)
        }
      }
      await this.persistCompletionsStore()
      this.scheduleCompletionExpiry()
      this.markCompletionsDirty()
    }
    return { ok: true }
  }

  async dismissCompletion(id: string): Promise<{ ok: boolean }> {
    const nowTs = this.now()
    const res = dismissCompletionInStore(this.completionsStore, id, nowTs)
    this.completionsStore = res.store
    if (res.changed) {
      if (res.dismissedBotId) {
        const bot = this.botsById.get(res.dismissedBotId)
        if (bot && bot.unread && !this.hasUnreadCompletionForBot(res.dismissedBotId)) {
          bot.unread = false
          this.markBotDirty(res.dismissedBotId)
        }
      }
      await this.persistCompletionsStore()
      this.scheduleCompletionExpiry()
      this.markCompletionsDirty()
    }
    return { ok: true }
  }

  async clearCompletions(): Promise<{
    ok: boolean
    previousStore?: FleetRecentCompletionsStoreV1
  }> {
    const nowTs = this.now()
    const previousStore: FleetRecentCompletionsStoreV1 = {
      version: 1,
      items: this.completionsStore.items.map((item) => ({
        ...item,
        prLink: item.prLink ? { ...item.prLink } : null
      })),
      dismissedAtByBotId: { ...this.completionsStore.dismissedAtByBotId }
    }
    const res = clearAllCompletionsInStore(this.completionsStore, nowTs)
    this.completionsStore = res.store
    if (res.changed) {
      for (const bot of this.botsById.values()) {
        if (bot.unread && bot.justFinishedAt === null) {
          bot.unread = false
          this.markBotDirty(bot.meta.id)
        }
      }
      await this.persistCompletionsStore()
      this.scheduleCompletionExpiry()
      this.markCompletionsDirty()
      return { ok: true, previousStore }
    }
    return { ok: true }
  }

  async restoreCompletionsStore(
    store: FleetRecentCompletionsStoreV1
  ): Promise<{ ok: boolean; recentCompletions?: FleetRecentCompletion[] }> {
    const nowTs = this.now()
    const reconciled = reconcileRecentCompletionsStore(store, nowTs)
    this.completionsStore = reconciled
    for (const bot of this.botsById.values()) {
      const hasUnread = this.hasUnreadCompletionForBot(bot.meta.id)
      if (hasUnread && !bot.unread) {
        bot.unread = true
        this.markBotDirty(bot.meta.id)
      }
    }
    await this.persistCompletionsStore()
    this.scheduleCompletionExpiry()
    this.markCompletionsDirty()
    return { ok: true, recentCompletions: this.getCompletionsSnapshot() }
  }

  async focusCompletion(id: string): Promise<FocusResult> {
    const item = this.completionsStore.items.find((i) => i.id === id)
    if (!item) {
      return { ok: false, method: 'none', error: 'Completion not found' }
    }
    await this.markCompletionRead({ id: item.id })
    const bot = this.botsById.get(item.botId)
    if (!bot) {
      return { ok: false, method: 'none', error: 'Bot not found' }
    }
    if (item.chatId) {
      try {
        const opened = await openBotChatFocusLocal(this.cliRunner, bot.meta.name, item.chatId)
        if (opened) return { ok: true, method: 'bot.chats.open' }
      } catch {
        // Fall back cleanly to Bot Home workspace.open
      }
    }
    return this.focusBotHome(bot.meta.id)
  }

  async syncHostWorkspaces(): Promise<void> {
    let rows: WorkspaceHostRow[] = []
    try {
      const res = await this.orca.host.call('workspace.list', { includeStatus: true })
      rows = (res.workspaces ?? []) as WorkspaceHostRow[]
      this.statusBarSyncState = 'ready'
      if (this.statusBarSyncThresholdTimer) {
        clearTimeout(this.statusBarSyncThresholdTimer)
        this.statusBarSyncThresholdTimer = null
      }
    } catch (err) {
      this.statusBarSyncState = 'error'
      if (this.statusBarSyncThresholdTimer) {
        clearTimeout(this.statusBarSyncThresholdTimer)
        this.statusBarSyncThresholdTimer = null
      }
      this.orca.log(
        `orca-bot-fleet: workspace.list failed: ${err instanceof Error ? err.message : String(err)}`
      )
      this.scheduleStatusBarUpdate()
      return
    }

    this.hostWorkspacesByPath.clear()
    const nowTs = this.now()
    for (const row of rows) {
      // v0.1 red line: local only
      if (row.hostId && row.hostId !== 'local') continue
      const normPath = normalizeFsPath(row.path)
      if (!normPath) continue
      this.hostWorkspacesByPath.set(normPath, row)

      // Check if this is a Bot Home workspace
      const botId = this.botIdByPath.get(normPath)
      if (botId) {
        const bot = this.botsById.get(botId)
        if (bot) {
          let changed = false
          if (bot.workspaceListId !== row.id) {
            bot.workspaceListId = row.id
            changed = true
          }
          this.botIdByWorkspaceListId.set(row.id, botId)
          if (row.status && (bot.lastFastEventTs === 0 || nowTs - bot.lastFastEventTs > 10_000)) {
            const nextAgentState = mapHostStatusToAgentState(row.status.state)
            if (bot.hostState !== row.status.state) {
              bot.hostState = row.status.state
              changed = true
            }
            const preserveFailed = bot.agentState === 'failed' && nextAgentState === 'done'
            if (!preserveFailed && bot.agentState !== nextAgentState) {
              bot.agentState = nextAgentState
              changed = true
            }
            if (!preserveFailed && nextAgentState === 'done' && bot.activeChatSessionId !== null) {
              bot.activeChatSessionId = null
            }
            const nextUnread = Boolean(row.status.unread)
            if (bot.unread !== nextUnread) {
              bot.unread = nextUnread
              changed = true
            }
            if (!nextUnread) {
              // Host workspace.list unread reflects Bot Home; never auto-read worker-origin receipts
              this.markBotCompletionsReadInternal(botId, nowTs, nowTs, false, 'worker')
            }
            if (row.status.lastActivityAt && row.status.lastActivityAt > bot.lastActivityAt) {
              if (bot.syncedItemsSeq >= 0) {
                this.markBotItemsDirty(bot)
              }
              bot.lastActivityAt = row.status.lastActivityAt
              changed = true
            }
          }
          if (changed) this.markBotDirty(botId)
        }
        continue
      }

      // Check if we already know one or more Workers at this path
      const workersAtPath = this.getWorkersAtPath(normPath)
      for (const worker of workersAtPath) {
        let workerChanged = false
        if (worker.workspaceListId !== row.id) {
          worker.workspaceListId = row.id
          workerChanged = true
        }
        // Only apply workspace-level host status when this is the sole worker at normPath;
        // when multiple workers share a worktree, workspace-level status cannot distinguish siblings.
        if (workersAtPath.length === 1 && row.status && nowTs - worker.lastFastEventTs > 5_000) {
          const nextWorkerState = mapHostStatusToAgentState(row.status.state)
          const preserveWorkerFailed = worker.state === 'failed' && nextWorkerState === 'done'
          if (!preserveWorkerFailed && worker.state !== nextWorkerState) {
            worker.state = nextWorkerState
            workerChanged = true
          }
          if (row.status.lastActivityAt && row.status.lastActivityAt > worker.lastActivityAt) {
            worker.lastActivityAt = row.status.lastActivityAt
            workerChanged = true
          }
        }
        if (workerChanged && worker.botName) {
          const ownerId = this.botIdByNameLower.get(worker.botName.toLowerCase())
          if (ownerId) this.markBotDirty(ownerId)
        }
      }
    }

    // Hydrate terminalId/taskTitle via official agents.list for active worker workspaces
    await this.hydrateActiveWorkerAgents()
    this.scheduleStatusBarUpdate()
  }

  private async hydrateWorkerAgentsMeta(worker: InternalWorkerRecord): Promise<boolean> {
    if (!worker.workspaceListId || !this.orca.host.has('agents.list')) return false
    try {
      let candidates: Array<{
        terminalId: string | null
        title: string | null
        agent: string | null
        state: 'working' | 'blocked' | 'waiting' | 'done'
        stateStartedAt: number
        sessionId?: string | null
        task?: { title: string } | null
        workspaceId?: string | null
        workspaceListId?: string | null
      }> = []

      if (supportsAgentsListWorkspaceId(this.orca.api)) {
        const res = await this.orca.host.call('agents.list', {
          workspaceId: worker.workspaceListId
        })
        candidates = res.agents ?? []
      } else {
        // Host API 1.2..1.9 does not accept `{ workspaceId }`; call zero-param `agents.list()`
        // and filter locally by workspaceId (or sessionId / focused workspace fallback).
        const res = await this.orca.host.call('agents.list')
        const rawAgents = (res.agents ?? []) as typeof candidates
        const hasWorkspaceTag = rawAgents.some(
          (a) =>
            (typeof a.workspaceId === 'string' && a.workspaceId.trim().length > 0) ||
            (typeof a.workspaceListId === 'string' && a.workspaceListId.trim().length > 0)
        )
        if (hasWorkspaceTag) {
          candidates = rawAgents.filter(
            (a) => a.workspaceId === worker.workspaceListId || a.workspaceListId === worker.workspaceListId
          )
        } else if (worker.sessionId) {
          candidates = rawAgents.filter((a) => a.sessionId === worker.sessionId)
        } else if (this.orca.host.has('workspace.readContext')) {
          const ctx = await this.orca.host.call('workspace.readContext').catch(() => null)
          if (ctx?.workspaceId && ctx.workspaceId === worker.workspaceListId) {
            candidates = rawAgents
          }
        }
      }

      const siblingsAtPath = this.getWorkersAtPath(worker.path)
      const workerSessionNorm = canonicalBotChatId(worker.sessionId)
      const isCompatibleCandidate = (a: (typeof candidates)[number]): boolean => {
        const candSessionNorm = canonicalBotChatId(a.sessionId)
        if (workerSessionNorm && candSessionNorm && candSessionNorm !== workerSessionNorm) {
          return false
        }
        if (
          isPtyTerminalHandle(worker.terminalId) &&
          isPtyTerminalHandle(a.terminalId) &&
          a.terminalId.trim() !== worker.terminalId.trim()
        ) {
          return false
        }
        return true
      }
      const compatible = candidates.filter(isCompatibleCandidate)

      let primary: (typeof candidates)[number] | undefined
      if (workerSessionNorm) {
        primary = compatible.find((a) => canonicalBotChatId(a.sessionId) === workerSessionNorm)
      }
      if (!primary && worker.terminalId) {
        primary = compatible.find((a) => a.terminalId === worker.terminalId)
      }
      if (!primary && siblingsAtPath.length <= 1) {
        primary =
          compatible.find((a) => a.state === 'working') ??
          compatible.find((a) => a.state === 'blocked' || a.state === 'waiting') ??
          compatible[0]
      } else if (!primary && siblingsAtPath.length > 1) {
        const claimedTerminals = new Set(
          siblingsAtPath.map((s) => s.terminalId).filter((t): t is string => Boolean(t))
        )
        const claimedSessions = new Set(
          siblingsAtPath
            .map((s) => canonicalBotChatId(s.sessionId))
            .filter((s): s is string => Boolean(s))
        )
        const unclaimed = compatible.filter((a) => {
          const candSessionNorm = canonicalBotChatId(a.sessionId)
          return (
            (!a.terminalId || !claimedTerminals.has(a.terminalId)) &&
            (!candSessionNorm || !claimedSessions.has(candSessionNorm))
          )
        })
        if (unclaimed.length === 1) {
          primary = unclaimed[0]
        }
      }
      if (!primary) return false
      let metaChanged = false
      if (
        !worker.terminalId &&
        isPtyTerminalHandle(primary.terminalId) &&
        worker.terminalId !== primary.terminalId
      ) {
        worker.terminalId = primary.terminalId
        metaChanged = true
      }
      if (!worker.sessionId && primary.sessionId && worker.sessionId !== primary.sessionId) {
        worker.sessionId = primary.sessionId
        metaChanged = true
      }
      if (primary.task?.title && worker.taskTitle !== primary.task.title) {
        worker.taskTitle = primary.task.title
        metaChanged = true
      }
      if (primary.agent && worker.agent !== primary.agent) {
        worker.agent = primary.agent
        metaChanged = true
      }
      if (metaChanged && worker.botName) {
        const ownerId = this.botIdByNameLower.get(worker.botName.toLowerCase())
        if (ownerId) this.markBotDirty(ownerId)
      }
      return metaChanged
    } catch {
      return false
    }
  }

  private async hydrateActiveWorkerAgents(): Promise<void> {
    if (!this.orca.host.has('agents.list')) return
    const activeWorkers = [...this.workersByKey.values()].filter(
      (w) => w.workspaceListId && w.state !== 'done'
    )
    await Promise.all(activeWorkers.slice(0, 6).map((worker) => this.hydrateWorkerAgentsMeta(worker)))
  }

  private getWorkersAtPath(normPath: string): InternalWorkerRecord[] {
    const out: InternalWorkerRecord[] = []
    for (const w of this.workersByKey.values()) {
      if (w.path === normPath) out.push(w)
    }
    return out
  }

  private getWorkersByWorkspaceListId(wsId: string): InternalWorkerRecord[] {
    const out: InternalWorkerRecord[] = []
    for (const w of this.workersByKey.values()) {
      if (w.workspaceListId === wsId) out.push(w)
    }
    return out
  }

  private getWorkersByWorktreeId(wtId: string): InternalWorkerRecord[] {
    const out: InternalWorkerRecord[] = []
    for (const w of this.workersByKey.values()) {
      if (w.worktreeId === wtId) out.push(w)
    }
    return out
  }

  /**
   * Layer 0 Fast Path: consume agent.status.changed payload directly (0 CLI spawn).
   */
  handleAgentStatusChanged(ev: PluginEvents['agent.status.changed']): void {
    const eventTs = typeof ev.receivedAt === 'number' && ev.receivedAt > 0 ? ev.receivedAt : this.now()
    const nextState: WorkerRunState = ev.mainAgent?.state ?? ev.state

    // 1. Try matching a Bot Home workspace
    const botId = this.resolveBotIdFromEvent(ev)
    if (botId) {
      const bot = this.botsById.get(botId)
      if (bot) {
        const prevDerived = deriveBotState(
          bot,
          this.getWorkersForBot(bot.meta.name),
          this.collabByBotId.get(bot.meta.id)
        )
        const prevChatSessionId = bot.activeChatSessionId
        const paneChatId = extractOrcaChatIdFromPaneKey(ev.paneKey)
        bot.lastFastEventTs = Math.max(bot.lastFastEventTs, eventTs)
        bot.agentState = nextState
        if (nextState === 'done') {
          bot.activeChatSessionId = null
        } else if (paneChatId) {
          bot.activeChatSessionId = paneChatId
        } else {
          bot.activeChatSessionId = null
        }
        bot.hostState =
          nextState === 'working'
            ? 'working'
            : nextState === 'blocked'
              ? 'permission'
              : nextState === 'waiting'
                ? 'active'
                : 'done'
        bot.lastActivityAt = Math.max(bot.lastActivityAt, eventTs)

        const wasRunning =
          prevDerived.state === 'running' || prevDerived.state === 'running_needs_you'
        if (paneChatId) {
          const liveState: BotChatState =
            nextState === 'blocked'
              ? 'blocked'
              : nextState === 'working'
                ? 'working'
                : nextState === 'waiting'
                  ? 'waiting'
                  : nextState === 'done' && wasRunning
                    ? 'unread'
                    : 'idle'
          setBoundedLiveChatState(bot.liveChatStates, paneChatId, {
            state: liveState,
            updatedAt: eventTs
          })
        }
        if (nextState === 'working') {
          if (bot.justFinishedAt !== null) {
            bot.justFinishedAt = null
            this.pruneDoneWorkersForBot(bot.meta.name)
            this.scheduleJustFinishedExpiry()
          }
        } else if (wasRunning && nextState === 'done') {
          bot.justFinishedAt = eventTs
          bot.unread = true
          this.scheduleJustFinishedExpiry()
          const workers = this.getWorkersForBot(bot.meta.name)
          let summary = ''
          let chatId: string | null = null
          let prLink: FleetWorkerNode['prLink'] = null
          let branch: string | null = null
          if (paneChatId) {
            const normPaneChatId = canonicalBotChatId(paneChatId)
            const matchedWorker = normPaneChatId
              ? workers.find((w) => canonicalBotChatId(w.originChatId) === normPaneChatId) ?? null
              : null
            const matchedItem = normPaneChatId
              ? bot.inProgressItems.find((item) => canonicalBotChatId(item.chatId) === normPaneChatId) ?? null
              : null
            const cachedTitle = normPaneChatId ? bot.chatTitleById.get(normPaneChatId) : undefined
            summary =
              sanitizeCompletionSummary(matchedWorker?.taskTitle) ||
              sanitizeCompletionSummary(matchedItem?.title) ||
              sanitizeCompletionSummary(cachedTitle) ||
              ''
            chatId = paneChatId
            prLink = matchedWorker?.prLink ?? matchedItem?.prLink ?? null
            branch = matchedWorker?.branch ?? null
          } else {
            const latestWorker = workers[0]
            const primaryItem = bot.inProgressItems[0]
            const fallbackChatId = prevChatSessionId ?? primaryItem?.chatId ?? null
            const normFallbackChatId = canonicalBotChatId(fallbackChatId)
            const fallbackCachedTitle = normFallbackChatId
              ? bot.chatTitleById.get(normFallbackChatId)
              : undefined
            summary =
              sanitizeCompletionSummary(latestWorker?.taskTitle) ||
              sanitizeCompletionSummary(primaryItem?.title) ||
              sanitizeCompletionSummary(fallbackCachedTitle) ||
              ''
            chatId = fallbackChatId
            prLink = latestWorker?.prLink ?? primaryItem?.prLink ?? null
            branch = latestWorker?.branch ?? null
          }
          const assignment = this.groupsStore.assignments[bot.meta.id]
          this.recordCompletion({
            botId: bot.meta.id,
            botName: bot.meta.name,
            groupId: assignment?.groupId ?? 'grp-uncategorized',
            completedAt: eventTs,
            summary,
            chatId,
            prLink,
            branch,
            outcome: normalizeCompletionOutcome(ev.mainAgent?.outcome ?? 'success'),
            source: 'event'
          })
        }

        this.markBotDirty(bot.meta.id)
        this.syncStateTransitionTracker(undefined, eventTs)

        // Layer 1 dirty signal: when Bot transitions to done/waiting/blocked, always mark dirty.
        // If panel is active, use foreground refresh; if hidden with status bar enabled, run
        // targeted single-bot hidden refresh (concurrency <= 1).
        if (nextState === 'done' || nextState === 'waiting' || nextState === 'blocked') {
          this.markBotItemsDirty(bot)
          if (this.hasActivePanels()) {
            this.scheduleBotNeedsYouRefresh(bot.meta.id)
          } else if (this.statusBarEnabled && !this.disposed) {
            this.scheduleHiddenBotRefresh(bot.meta.id)
          }
        }
        return
      }
    }

    // 2. Try matching a Worker worktree workspace
    const worker = this.resolveWorkerFromEvent(ev)
    if (worker) {
      const prevWorkerState = worker.state
      worker.lastFastEventTs = Math.max(worker.lastFastEventTs, eventTs)
      worker.state = nextState
      if (isPtyTerminalHandle(ev.terminalId)) worker.terminalId = ev.terminalId
      if (ev.sessionId) worker.sessionId = ev.sessionId
      if (ev.paneKey) worker.paneKey = ev.paneKey
      if (ev.workspaceListId) {
        worker.workspaceListId = ev.workspaceListId
      }
      worker.lastActivityAt = Math.max(worker.lastActivityAt, eventTs)

      if (worker.botName) {
        const ownerId = this.botIdByNameLower.get(worker.botName.toLowerCase())
        if (ownerId) {
          const owner = this.botsById.get(ownerId)
          if (owner) {
            owner.lastActivityAt = Math.max(owner.lastActivityAt, eventTs)
            if (prevWorkerState === 'working' && nextState === 'done') {
              const remainingRunning = this.getWorkersForBot(owner.meta.name).some(
                (w) => w.state === 'working'
              )
              if (!remainingRunning && owner.agentState !== 'working') {
                owner.lastFastEventTs = Math.max(owner.lastFastEventTs, eventTs)
                owner.justFinishedAt = eventTs
                owner.unread = true
                this.scheduleJustFinishedExpiry()
                const primaryItem = owner.inProgressItems[0]
                const summary =
                  sanitizeCompletionSummary(worker.taskTitle) ||
                  sanitizeCompletionSummary(primaryItem?.title) ||
                  sanitizeCompletionSummary(worker.name) ||
                  ''
                const assignment = this.groupsStore.assignments[owner.meta.id]
                this.recordCompletion({
                  botId: owner.meta.id,
                  botName: owner.meta.name,
                  groupId: assignment?.groupId ?? 'grp-uncategorized',
                  completedAt: eventTs,
                  summary,
                  chatId: primaryItem?.chatId ?? null,
                  prLink: worker.prLink ?? primaryItem?.prLink ?? null,
                  branch: worker.branch,
                  outcome: normalizeCompletionOutcome(ev.mainAgent?.outcome ?? 'success'),
                  origin: 'worker',
                  source: 'event'
                })
              }
            } else if (nextState === 'working') {
              if (owner.justFinishedAt !== null) {
                owner.justFinishedAt = null
                this.pruneDoneWorkersForBot(owner.meta.name)
                this.scheduleJustFinishedExpiry()
              }
            }
            this.markBotDirty(ownerId)
            this.syncStateTransitionTracker(undefined, eventTs)
            if (prevWorkerState === 'working' && nextState !== 'working') {
              this.markBotItemsDirty(owner)
              if (this.hasActivePanels()) {
                this.scheduleBotNeedsYouRefresh(ownerId)
              } else if (this.statusBarEnabled && !this.disposed) {
                this.scheduleHiddenBotRefresh(ownerId)
              }
            }
          }
        }
      }
      return
    }

    // Unknown workspace (likely newly spawned worker): refresh host workspaces fast, and if panel open, schedule single-flight worktree ps
    void this.syncHostWorkspaces().then(() => {
      if (this.hasActivePanels()) {
        this.scheduleWorktreePsRefresh()
      }
    })
  }

  private resolveBotIdFromEvent(ev: PluginEvents['agent.status.changed']): string | null {
    if (ev.workspaceListId && this.botIdByWorkspaceListId.has(ev.workspaceListId)) {
      return this.botIdByWorkspaceListId.get(ev.workspaceListId) ?? null
    }
    if (ev.workspaceId && this.botIdByWorkspaceListId.has(ev.workspaceId)) {
      return this.botIdByWorkspaceListId.get(ev.workspaceId) ?? null
    }
    if (ev.workspaceId) {
      const sep = ev.workspaceId.indexOf('::')
      const candidatePath = normalizeFsPath(sep >= 0 ? ev.workspaceId.slice(sep + 2) : ev.workspaceId)
      if (this.botIdByPath.has(candidatePath)) {
        return this.botIdByPath.get(candidatePath) ?? null
      }
    }
    return null
  }

  private resolveWorkerFromEvent(ev: PluginEvents['agent.status.changed']): InternalWorkerRecord | null {
    const evSessionNorm = canonicalBotChatId(ev.sessionId)
    const evPaneSessionNorm = canonicalBotChatId(extractOrcaChatIdFromPaneKey(ev.paneKey))

    // 1. Prefer exact per-worker session / pane / PTY terminal identity so siblings sharing a worktree never collide
    if (evSessionNorm) {
      for (const w of this.workersByKey.values()) {
        if (
          canonicalBotChatId(w.sessionId) === evSessionNorm ||
          canonicalBotChatId(w.id) === evSessionNorm
        ) {
          return w
        }
      }
    }
    if (ev.paneKey) {
      for (const w of this.workersByKey.values()) {
        if (w.paneKey === ev.paneKey) return w
        if (evPaneSessionNorm && w.sessionId && canonicalBotChatId(w.sessionId) === evPaneSessionNorm) {
          return w
        }
      }
    }
    if (isPtyTerminalHandle(ev.terminalId)) {
      const evTerm = ev.terminalId.trim()
      for (const w of this.workersByKey.values()) {
        if (w.terminalId === evTerm) return w
      }
    }

    // 2. Workspace-level fallback ONLY when the workspace holds a single unambiguous worker
    // AND the event carries no explicit session/pane/PTY identity conflicting with that worker.
    let candidates: InternalWorkerRecord[] = []
    if (ev.workspaceListId) {
      candidates = this.getWorkersByWorkspaceListId(ev.workspaceListId)
    }
    if (candidates.length === 0 && ev.workspaceId) {
      candidates = this.getWorkersByWorktreeId(ev.workspaceId)
      if (candidates.length === 0) {
        const sep = ev.workspaceId.indexOf('::')
        const candidatePath = normalizeFsPath(sep >= 0 ? ev.workspaceId.slice(sep + 2) : ev.workspaceId)
        candidates = this.getWorkersAtPath(candidatePath)
      }
    }
    if (candidates.length !== 1) return null

    const sole = candidates[0]
    const soleSessionNorm = canonicalBotChatId(sole.sessionId)
    if (soleSessionNorm && evSessionNorm && evSessionNorm !== soleSessionNorm) return null
    if (soleSessionNorm && evPaneSessionNorm && evPaneSessionNorm !== soleSessionNorm) return null
    if (sole.paneKey && ev.paneKey && ev.paneKey !== sole.paneKey) return null
    if (
      isPtyTerminalHandle(sole.terminalId) &&
      isPtyTerminalHandle(ev.terminalId) &&
      ev.terminalId.trim() !== sole.terminalId.trim()
    ) {
      return null
    }
    return sole
  }

  private async refreshWorktreePsOnce(): Promise<void> {
    if (!this.hasActivePanels() || this.disposed) return
    const cliStartedAt = this.now()
    try {
      let inboxLoaded = false
      const [worktrees, orchWorkers, inboxMessages] = await Promise.all([
        fetchWorktreePsLocal(this.cliRunner),
        fetchOrchestrationWorkersLocal(this.cliRunner).catch(() => [] as ParsedOrchestrationWorker[]),
        fetchOrchestrationInboxLocal(this.cliRunner, DEFAULT_INBOX_LIMIT)
          .then((msgs) => {
            inboxLoaded = true
            return msgs
          })
          .catch(() => this.latestInboxMessages)
      ])
      this.cliUnavailable = false
      if (inboxLoaded) {
        this.inboxBaselineLoaded = true
      }
      this.latestInboxMessages = inboxMessages
      this.applyWorktreePsSnapshot(worktrees, orchWorkers, cliStartedAt)
    } catch (err) {
      this.cliUnavailable = true
      this.orca.log(
        `orca-bot-fleet: worktree-ps refresh failed: ${err instanceof Error ? err.message : String(err)}`
      )
    }
  }

  scheduleWorktreePsRefresh(): void {
    if (!this.hasActivePanels() || this.disposed) return
    this.cliRunner.scheduleLane('worktree-ps', () => this.refreshWorktreePsOnce())
  }

  scheduleBotNeedsYouRefresh(botId: string): void {
    if (!this.hasActivePanels() || this.disposed) return
    const bot = this.botsById.get(botId)
    if (!bot) return
    this.cliRunner.scheduleLane(`needs-you:${botId}`, async () => {
      if (!this.hasActivePanels() || this.disposed) return
      const currentBot = this.botsById.get(botId)
      if (!currentBot) return
      const cliStartedAt = this.now()
      const fetchSeq = this.itemsDirtySeq
      try {
        const parsed = await fetchBotOpenItemsLocal(this.cliRunner, currentBot.meta.name, {
          nowMs: cliStartedAt
        })
        this.cliUnavailable = false
        this.applyOpenItems(botId, parsed, cliStartedAt, fetchSeq)
      } catch {
        // Keep previous open items on transient timeout/error
      }
    })
  }

  /**
   * Merge slow CLI worktree-ps + worker-list snapshot with stale-write-back guard:
   * If a node received a newer native Layer 0 event (`lastFastEventTs > cliStartedAt`),
   * keep the fresher Layer 0 status and only fill non-conflicting static metadata.
   */
  applyWorktreePsSnapshot(
    worktrees: readonly ParsedWorktreePsEntry[],
    orchWorkers: readonly ParsedOrchestrationWorker[],
    cliStartedAt: number
  ): void {
    const orchByPath = new Map<string, ParsedOrchestrationWorker[]>()
    for (const ow of orchWorkers) {
      const list = orchByPath.get(ow.workspacePath)
      if (list) {
        list.push(ow)
      } else {
        orchByPath.set(ow.workspacePath, [ow])
      }
    }
    for (const [wPath, list] of orchByPath) {
      const byDispatch = new Map<string, ParsedOrchestrationWorker>()
      const noDispatch: ParsedOrchestrationWorker[] = []
      for (const ow of list) {
        const did = ow.dispatchId.trim()
        if (!did) {
          noDispatch.push(ow)
          continue
        }
        const prev = byDispatch.get(did)
        if (!prev || rankOrchestrationWorker(ow) > rankOrchestrationWorker(prev)) {
          byDispatch.set(did, ow)
        }
      }
      const deduped = [...byDispatch.values(), ...noDispatch]
      deduped.sort((a, b) => rankOrchestrationWorker(b) - rankOrchestrationWorker(a))
      orchByPath.set(wPath, deduped)
    }

    // Build hot-path session lookup FIRST so shared-worktree worker attribution strictly
    // prioritizes runtime parentPaneKey -> Bot session over static worktree.botName!
    const botNameById = new Map<string, string>()
    for (const [id, rec] of this.botsById) {
      botNameById.set(id, rec.meta.name)
    }
    const nextSessionLookup = buildSessionLookupFromWorktreePs(
      worktrees,
      this.botIdByPath,
      this.botIdByNameLower,
      botNameById
    )
    const dispatchOwnerLookup = buildDispatchOwnerLookup(
      [...this.botsById.values()].map((rec) => ({
        botId: rec.meta.id,
        botName: rec.meta.name,
        inProgressItems: rec.inProgressItems,
        needsYouFullItems: rec.needsYouFullItems,
        waitingItems: rec.waitingItems,
        plannedItems: rec.plannedItems
      }))
    )

    const workingWorkerBotNames = new Set<string>()
    for (const wt of worktrees) {
      if (wt.botHome) continue
      const owList = orchByPath.get(wt.path) ?? []
      const candidates = pairWorktreeWorkers(wt, owList)
      const primaryAgentFallback = selectPrimaryWorktreeAgent(wt.agents)
      const isSoleCandidate = candidates.length === 1
      for (const cand of candidates) {
        const candAgent = cand.agent
        const orch = cand.orch
        const candDispatchId = orch?.dispatchId?.trim() || candAgent?.dispatchId?.trim() || null
        const owner = resolveWorktreeWorkerOwnerBot({
          worktree: wt,
          primaryAgent: candAgent ?? (candDispatchId ? null : primaryAgentFallback),
          dispatchId: candDispatchId,
          originChatId: orch?.originChatId ?? null,
          dispatchOwnerLookup,
          sessionLookup: nextSessionLookup,
          allWorktrees: worktrees,
          botIdByPath: this.botIdByPath,
          botIdByNameLower: this.botIdByNameLower,
          botNameById
        })
        if (!owner) continue
        const isActiveWorker =
          deriveCandidateWorkerState(wt, orch, candAgent, isSoleCandidate) === 'working' ||
          (orch !== null && orch.outcome === 'in_progress' && orch.liveness === 'live')
        if (isActiveWorker) {
          workingWorkerBotNames.add(owner.botName.toLowerCase())
        }
      }
    }

    const activeWorkerKeys = new Set<string>()
    const upgradedFromKeys = new Set<string>()
    const touchedBotIds = new Set<string>()

    for (const wt of worktrees) {
      if (wt.botHome) {
        const botId =
          this.botIdByPath.get(wt.path) ??
          (wt.botName ? this.botIdByNameLower.get(wt.botName.toLowerCase()) : undefined)
        if (!botId) continue
        const bot = this.botsById.get(botId)
        if (!bot) continue
        if (!bot.workspaceListId && wt.worktreeId.startsWith('folder:')) {
          bot.workspaceListId = wt.worktreeId
          this.botIdByWorkspaceListId.set(wt.worktreeId, botId)
        }
        // Passively cache Bot Home chat session id (zero extra CLI calls) for precision Home jump
        const explicitHomeAgent = wt.agents.find((a) => a.activity?.title === 'Home')
        const homeChatCandidate =
          explicitHomeAgent?.orcaSessionId?.trim() ||
          extractOrcaChatIdFromPaneKey(explicitHomeAgent?.paneKey) ||
          null
        if (homeChatCandidate) {
          bot.homeChatId = homeChatCandidate
        }
        // Non-conflicting static metadata: cache per-chat titles from worktree_ps and self-heal blank summaries
        for (const agent of wt.agents) {
          const title = extractMeaningfulChatTitle(agent.activity?.title, agent.conversationName)
          if (!title) continue
          const sessionCid = agent.orcaSessionId?.trim() || null
          const paneCid = extractOrcaChatIdFromPaneKey(agent.paneKey)
          if (sessionCid) setBoundedChatTitle(bot.chatTitleById, sessionCid, title)
          if (paneCid && paneCid !== sessionCid) setBoundedChatTitle(bot.chatTitleById, paneCid, title)
        }
        this.backfillBlankCompletionsForBot(botId)
        // Stale guard: NEVER overwrite status if a faster Layer 0 event arrived after cliStartedAt
        if (bot.lastFastEventTs <= cliStartedAt) {
          const prevAgentState = bot.agentState
          const workingAgent = wt.agents.find((a) => a.state === 'working')
          const blockedAgent = wt.agents.find((a) => a.state === 'blocked')
          const waitingAgent = wt.agents.find((a) => a.state === 'waiting')
          const failedAgent = wt.agents.find((a) => a.state === 'failed')
          const activeAgent = workingAgent ?? blockedAgent ?? waitingAgent ?? failedAgent ?? null
          bot.agentState = workingAgent
            ? 'working'
            : blockedAgent
              ? 'blocked'
              : waitingAgent
                ? 'waiting'
                : failedAgent || wt.status === 'error' || wt.status === 'failed'
                  ? 'failed'
                  : 'done'
          bot.activeChatSessionId =
            activeAgent?.orcaSessionId?.trim() ||
            extractOrcaChatIdFromPaneKey(activeAgent?.paneKey) ||
            null
          const nextLiveStates = new Map<string, LiveChatStateHint>()
          for (const [cid, hint] of bot.liveChatStates) {
            if ((hint.updatedAt ?? 0) > cliStartedAt) {
              nextLiveStates.set(cid, hint)
            }
          }
          for (const agent of wt.agents) {
            const cid = agent.orcaSessionId?.trim() || extractOrcaChatIdFromPaneKey(agent.paneKey)
            if (!cid) continue
            const prev = nextLiveStates.get(cid)
            if (prev && (prev.updatedAt ?? 0) > cliStartedAt) continue
            const mappedState: BotChatState =
              agent.state === 'blocked'
                ? 'blocked'
                : agent.state === 'working'
                  ? 'working'
                  : agent.state === 'waiting'
                    ? 'waiting'
                    : agent.activity?.unread === true
                      ? 'unread'
                      : 'idle'
            const agentTs = Math.max(
              agent.updatedAt ?? 0,
              agent.activity?.sortAt ?? 0,
              wt.lastActivityAt
            )
            if (
              !prev ||
              getBotChatStateRank(mappedState) > getBotChatStateRank(prev.state) ||
              (mappedState === prev.state && agentTs > (prev.updatedAt ?? 0))
            ) {
              nextLiveStates.set(cid, { state: mappedState, updatedAt: agentTs })
            }
          }
          pruneLiveChatStates(nextLiveStates)
          bot.liveChatStates = nextLiveStates
          if (wt.status === 'working' || wt.status === 'permission' || wt.status === 'done' || wt.status === 'active' || wt.status === 'inactive') {
            bot.hostState = wt.status
          }
          if (
            bot.syncedItemsSeq >= 0 &&
            (wt.lastActivityAt > bot.lastActivityAt ||
              (prevAgentState === 'working' && bot.agentState !== 'working'))
          ) {
            this.markBotItemsDirty(bot)
          }
          bot.lastActivityAt = Math.max(bot.lastActivityAt, wt.lastActivityAt)

          const nowTs = this.now()
          const isBotWorking =
            wt.status === 'working' ||
            Boolean(workingAgent) ||
            bot.agentState === 'working' ||
            workingWorkerBotNames.has(bot.meta.name.toLowerCase()) ||
            this.getWorkersForBot(bot.meta.name).some((w) => w.state === 'working')

          if (wt.isActive || !wt.unread) {
            if (bot.unread) {
              bot.unread = false
            }
            if (!isBotWorking) {
              // When the Bot Home is actively viewed (wt.isActive), mark all receipts read;
              // when only !wt.unread, preserve worker-origin receipts until explicitly viewed.
              this.markBotCompletionsReadInternal(
                botId,
                nowTs,
                cliStartedAt,
                false,
                wt.isActive ? undefined : 'worker'
              )
            }
          } else {
            bot.unread = true
            // Step 0 verified owner-facing completion filter:
            // Require wt.unread === true (blocks pure cross-bot Side Chats where wt.unread === false),
            // !wt.isActive, !isBotWorking, and a completed Home session within 24h.
            const homeAgent =
              wt.agents.find((a) => a.activity?.title === 'Home') ??
              (wt.agents.length === 1 &&
              !(wt.agents[0].activity?.title && /^[^:：]{1,40}[:：]\s/.test(wt.agents[0].activity.title))
                ? wt.agents[0]
                : undefined)
            const homeDone =
              homeAgent !== undefined &&
              (homeAgent.state === 'done' || homeAgent.activity?.status === 'done') &&
              homeAgent.activity?.unread !== false
            if (!isBotWorking && homeDone && homeAgent) {
              const completedAt = Math.max(
                homeAgent.activity?.sortAt ?? 0,
                homeAgent.updatedAt ?? 0,
                wt.lastActivityAt
              )
              if (completedAt > 0 && nowTs - completedAt < RECENT_COMPLETION_UNREAD_TTL_MS) {
                const doneWorker = this.getWorkersForBot(bot.meta.name).find(
                  (w) => w.state === 'done'
                )
                const primaryItem = bot.inProgressItems[0]
                const actTitle =
                  homeAgent.activity?.title && homeAgent.activity.title !== 'Home'
                    ? homeAgent.activity.title
                    : null
                const summary =
                  sanitizeCompletionSummary(doneWorker?.taskTitle) ||
                  sanitizeCompletionSummary(primaryItem?.title) ||
                  sanitizeCompletionSummary(actTitle) ||
                  sanitizeCompletionSummary(homeAgent.lastAssistantMessage) ||
                  ''
                const assignment = this.groupsStore.assignments[bot.meta.id]
                this.recordCompletion({
                  botId: bot.meta.id,
                  botName: bot.meta.name,
                  groupId: assignment?.groupId ?? 'grp-uncategorized',
                  completedAt,
                  summary,
                  chatId: homeAgent.orcaSessionId ?? primaryItem?.chatId ?? null,
                  prLink: wt.prLink ?? doneWorker?.prLink ?? primaryItem?.prLink ?? null,
                  branch: wt.branch ?? doneWorker?.branch ?? null,
                  outcome: normalizeCompletionOutcome(homeAgent.outcome ?? 'success'),
                  source: 'worktree_ps'
                })
              }
            }
          }
          touchedBotIds.add(botId)
        }
        continue
      }

      // Worker worktree: pair orchestration workers with worktree ps agents so multiple
      // workers in the SAME worktree remain distinct records keyed by dispatchId / sessionId.
      const orchList = orchByPath.get(wt.path) ?? []
      const candidates = pairWorktreeWorkers(wt, orchList)
      const primaryAgentFallback = selectPrimaryWorktreeAgent(wt.agents)
      const isSoleCandidate = candidates.length === 1
      const stagedForWorktree: Array<{
        key: string
        record: InternalWorkerRecord
        ownerBotId: string
        prevOwnerBotId: string | undefined
        hasExplicitTitle: boolean
      }> = []

      for (const cand of candidates) {
        const candAgent = cand.agent
        const orch = cand.orch
        const dispatchId = orch?.dispatchId?.trim() || candAgent?.dispatchId?.trim() || null
        const owner = resolveWorktreeWorkerOwnerBot({
          worktree: wt,
          primaryAgent: candAgent ?? (dispatchId ? null : primaryAgentFallback),
          dispatchId,
          originChatId: orch?.originChatId ?? null,
          dispatchOwnerLookup,
          sessionLookup: nextSessionLookup,
          allWorktrees: worktrees,
          botIdByPath: this.botIdByPath,
          botIdByNameLower: this.botIdByNameLower,
          botNameById
        })
        if (!owner) continue
        const ownerBotId = owner.botId
        const ownerBotName = owner.botName

        const cliState = deriveCandidateWorkerState(wt, orch, candAgent, isSoleCandidate)

        const sessionId = candAgent?.orcaSessionId?.trim() || null
        const workerKey = computeWorkerKey({
          dispatchId,
          sessionId,
          worktreeId: wt.worktreeId,
          path: wt.path
        })

        let existing = this.workersByKey.get(workerKey)
        let upgradedFromKey: string | null = null
        // Smooth identity upgrade when a worker first arrived without dispatchId (keyed by sessionId/worktreeId)
        if (!existing && dispatchId) {
          const fallbackBySession =
            sessionId && !upgradedFromKeys.has(sessionId)
              ? this.workersByKey.get(sessionId)
              : undefined
          if (fallbackBySession && fallbackBySession.path === wt.path && !fallbackBySession.dispatchId) {
            existing = fallbackBySession
            upgradedFromKey = sessionId
          } else if (!upgradedFromKeys.has(wt.worktreeId)) {
            const fallbackByWt = this.workersByKey.get(wt.worktreeId)
            if (
              fallbackByWt &&
              fallbackByWt.path === wt.path &&
              !fallbackByWt.dispatchId &&
              (!sessionId || !fallbackByWt.sessionId || fallbackByWt.sessionId === sessionId)
            ) {
              existing = fallbackByWt
              upgradedFromKey = wt.worktreeId
            }
          }
        }

        const ownerBot = this.botsById.get(ownerBotId)
        const prevOwnerBotId = existing?.botName
          ? this.botIdByNameLower.get(existing.botName.toLowerCase())
          : undefined
        const retainJustFinishedDoneWorker =
          existing !== undefined &&
          cliState === 'done' &&
          ownerBot?.justFinishedAt !== null

        const isRelevant =
          cliState !== 'done' ||
          retainJustFinishedDoneWorker ||
          (orch !== undefined && orch !== null && orch.liveness === 'live' && orch.outcome === 'in_progress')

        if (!isRelevant && !existing) continue

        if (!isRelevant && existing) {
          // Stale guard: keep worker if a fresher native event marked it active
          if (existing.lastFastEventTs > cliStartedAt && existing.state !== 'done') {
            activeWorkerKeys.add(workerKey)
            continue
          }
          this.workersByKey.delete(workerKey)
          if (prevOwnerBotId) touchedBotIds.add(prevOwnerBotId)
          touchedBotIds.add(ownerBotId)
          continue
        }

        activeWorkerKeys.add(workerKey)
        if (upgradedFromKey && upgradedFromKey !== workerKey) {
          upgradedFromKeys.add(upgradedFromKey)
        }
        const hostRow = this.hostWorkspacesByPath.get(wt.path)
        const workspaceListId = hostRow?.id ?? existing?.workspaceListId ?? null
        const sameWorkerIdentity =
          existing !== undefined &&
          existing.botName?.toLowerCase() === ownerBotName.toLowerCase() &&
          ((sessionId != null && existing.sessionId === sessionId) ||
            (dispatchId != null && existing.dispatchId === dispatchId))
        const originChatId =
          owner.originChatId ??
          orch?.originChatId ??
          (sameWorkerIdentity ? (existing?.originChatId ?? null) : null)
        const explicitTitle =
          candAgent?.taskTitle ??
          candAgent?.conversationName ??
          candAgent?.displayName ??
          null
        const nextWorker: InternalWorkerRecord = {
          id: workerKey,
          path: wt.path,
          workspaceListId,
          worktreeId: wt.worktreeId,
          name: wt.displayName,
          repo: wt.repo ?? hostRow?.project ?? existing?.repo ?? null,
          branch: wt.branch ?? hostRow?.branch ?? existing?.branch ?? null,
          botName: ownerBotName,
          agent: orch?.agent ?? candAgent?.agentType ?? existing?.agent ?? null,
          state:
            existing && existing.lastFastEventTs > cliStartedAt ? existing.state : cliState,
          taskTitle: explicitTitle ?? existing?.taskTitle ?? wt.displayName,
          terminalId: isPtyTerminalHandle(orch?.terminal)
            ? orch.terminal.trim()
            : isPtyTerminalHandle(candAgent?.terminalId)
              ? candAgent.terminalId.trim()
              : isPtyTerminalHandle(existing?.terminalId)
                ? existing.terminalId
                : null,
          sessionId: sessionId ?? existing?.sessionId ?? null,
          paneKey: candAgent?.paneKey ?? existing?.paneKey ?? null,
          dispatchId: dispatchId ?? existing?.dispatchId ?? null,
          taskId: orch?.taskId?.trim() || candAgent?.taskId?.trim() || existing?.taskId || null,
          originChatId,
          prLink: wt.prLink,
          createdSeq: existing?.createdSeq ?? this.nextWorkerSeq++,
          lastActivityAt: Math.max(candAgent?.updatedAt ?? 0, wt.lastActivityAt, existing?.lastActivityAt ?? 0),
          lastFastEventTs: existing?.lastFastEventTs ?? 0
        }

        stagedForWorktree.push({
          key: workerKey,
          record: nextWorker,
          ownerBotId,
          prevOwnerBotId,
          hasExplicitTitle: Boolean(explicitTitle)
        })
      }

      // Disambiguate colliding fallback titles when >1 workers share the same worktree without explicit taskTitle
      if (stagedForWorktree.length > 1) {
        const titleCounts = new Map<string, number>()
        for (const item of stagedForWorktree) {
          const t = (item.record.taskTitle ?? item.record.name).trim().toLowerCase()
          titleCounts.set(t, (titleCounts.get(t) ?? 0) + 1)
        }
        stagedForWorktree.forEach((item, idx) => {
          const base = (item.record.taskTitle ?? item.record.name).trim()
          if ((titleCounts.get(base.toLowerCase()) ?? 0) <= 1) return
          if (item.hasExplicitTitle) return
          const shortKey =
            item.record.dispatchId?.slice(-4) ||
            item.record.taskId?.slice(-4) ||
            item.record.terminalId?.slice(-4) ||
            String(idx + 1)
          const agentTag = item.record.agent ? item.record.agent.split('/')[0] : null
          item.record.taskTitle = agentTag
            ? `${base} · ${agentTag} (${shortKey})`
            : `${base} (${shortKey})`
        })
      }

      for (const item of stagedForWorktree) {
        this.workersByKey.set(item.key, item.record)
        if (item.prevOwnerBotId && item.prevOwnerBotId !== item.ownerBotId) {
          touchedBotIds.add(item.prevOwnerBotId)
        }
        touchedBotIds.add(item.ownerBotId)
      }
    }

    // Remove stale workers that disappeared from worktree ps / worker-list (respecting stale guard)
    for (const [wKey, worker] of [...this.workersByKey.entries()]) {
      if (activeWorkerKeys.has(wKey)) continue
      if (!upgradedFromKeys.has(wKey) && worker.lastFastEventTs > cliStartedAt) continue
      this.workersByKey.delete(wKey)
      if (worker.botName) {
        const ownerId = this.botIdByNameLower.get(worker.botName.toLowerCase())
        if (ownerId) touchedBotIds.add(ownerId)
      }
    }

    this.sessionLookup = nextSessionLookup
    this.workerOwnerLookup = buildWorkerOwnerLookup(
      orchWorkers,
      worktrees,
      this.botIdByPath,
      this.botIdByNameLower,
      botNameById,
      nextSessionLookup,
      dispatchOwnerLookup
    )
    const collabTouched = this.recomputeCollabGraph()
    for (const botId of collabTouched) {
      touchedBotIds.add(botId)
    }

    for (const botId of touchedBotIds) {
      this.markBotDirty(botId)
    }
    if (touchedBotIds.size > 0) {
      this.syncStateTransitionTracker()
    }
  }

  applyInboxMessages(messages: readonly ParsedInboxMessage[]): void {
    this.inboxBaselineLoaded = true
    this.latestInboxMessages = [...messages]
    const touched = this.recomputeCollabGraph()
    for (const botId of touched) {
      this.markBotDirty(botId)
    }
  }

  private recordBoundedHandoffEntry(map: Map<string, number>, id: string, ts: number): void {
    if (map.has(id)) return
    map.set(id, ts)
    while (map.size > MAX_TRACKED_HANDOFF_IDS) {
      const oldestKey = map.keys().next().value
      if (oldestKey === undefined) break
      map.delete(oldestKey)
    }
  }

  private scheduleCollabExpiry(nextExpiryAt: number | null): void {
    if (this.collabExpiryTimer) {
      clearTimeout(this.collabExpiryTimer)
      this.collabExpiryTimer = null
    }
    if (this.disposed || nextExpiryAt === null || !Number.isFinite(nextExpiryAt)) return

    const delayMs = Math.min(
      2_147_000_000,
      Math.max(MIN_COLLAB_EXPIRY_TIMER_MS, nextExpiryAt - this.now())
    )
    this.collabExpiryTimer = setTimeout(() => {
      this.collabExpiryTimer = null
      if (this.disposed) return
      const touched = this.recomputeCollabGraph()
      for (const botId of touched) {
        this.markBotDirty(botId)
      }
    }, delayMs)
  }

  private recomputeCollabGraph(): Set<string> {
    const nowMs = this.now()
    for (const msg of this.latestInboxMessages) {
      if ((msg.type === 'handoff' || msg.type === 'question') && msg.createdAt === null) {
        this.recordBoundedHandoffEntry(this.msgFirstSeenAt, msg.id, nowMs)
      }
      if (msg.type === 'handoff' && msg.createdAt === null) {
        const isFirstObservation = !this.handoffFirstSeenAt.has(msg.id)
        if (isFirstObservation) {
          this.recordBoundedHandoffEntry(this.handoffFirstSeenAt, msg.id, nowMs)
          if (this.collabBaselineHydrated) {
            this.recordBoundedHandoffEntry(this.liveHandoffArrivedAt, msg.id, nowMs)
          }
        }
      }
    }

    const prev = this.collabByBotId
    const resolved = resolveCollabGraphWithMeta({
      messages: this.latestInboxMessages,
      sessionLookup: this.sessionLookup,
      workerOwnerLookup: this.workerOwnerLookup,
      nowMs,
      msgFirstSeenAt: this.msgFirstSeenAt,
      handoffFirstSeenAt: this.handoffFirstSeenAt,
      liveHandoffArrivedAt: this.liveHandoffArrivedAt,
      settledHandoffIds: this.settledHandoffIds
    })

    for (const settledId of resolved.settledHandoffIds) {
      this.recordBoundedHandoffEntry(this.settledHandoffIds, settledId, nowMs)
    }

    if (!this.collabBaselineHydrated && this.sessionLookup.size > 0 && this.inboxBaselineLoaded) {
      this.collabBaselineHydrated = true
    }

    this.collabByBotId = resolved.summaries
    this.scheduleCollabExpiry(resolved.nextExpiryAt)

    const changed = new Set<string>()
    const allIds = new Set<string>([...prev.keys(), ...resolved.summaries.keys()])
    for (const id of allIds) {
      const a = prev.get(id)
      const b = resolved.summaries.get(id)
      if (JSON.stringify(a ?? null) !== JSON.stringify(b ?? null)) {
        changed.add(id)
      }
    }
    return changed
  }

  applyOpenItems(
    botId: string,
    parsed: ParsedBotOpenItems,
    cliStartedAt: number,
    fetchSeq?: number
  ): void {
    const bot = this.botsById.get(botId)
    if (!bot) return
    // Guard strictly against out-of-order open-item CLI calls for the same bot
    // (Layer 0 agent.status.changed events never touch open items and must not swallow Layer 1 results).
    if (cliStartedAt < bot.lastNeedsYouCliStartedAt) return
    bot.lastNeedsYouCliStartedAt = cliStartedAt
    bot.needsYouItems = parsed.needsYouItems
    bot.needsYouFullItems = parsed.allItems.filter((item) => item.status === 'needs_you')
    bot.waitingItems = parsed.waitingItems
    bot.plannedItems = parsed.plannedItems
    bot.inProgressItems = parsed.inProgressItems
    bot.lastNeedsYouSyncAt = this.now()
    bot.syncedItemsSeq = Math.max(bot.syncedItemsSeq, fetchSeq ?? this.itemsDirtySeq)
    this.prunePendingRepliesForBot(botId, parsed.needsYouItems, cliStartedAt)
    this.markBotDirty(botId)
    this.syncStateTransitionTracker()
  }

  applyNeedsYouItems(
    botId: string,
    items: FleetNeedsYouItem[],
    cliStartedAt: number,
    fetchSeq?: number
  ): void {
    const bot = this.botsById.get(botId)
    if (!bot) return
    if (cliStartedAt < bot.lastNeedsYouCliStartedAt) return
    bot.lastNeedsYouCliStartedAt = cliStartedAt
    bot.needsYouItems = items
    bot.needsYouFullItems = items.map((item) => ({
      uid: item.uid,
      number: item.number,
      status: 'needs_you',
      title: item.title,
      doneMeans: null,
      question: item.question,
      wait: null,
      chatId: item.chatId,
      chatKind: item.chatKind,
      prLink: item.prLink,
      dispatchRefs: [],
      createdAt: null,
      updatedAt: cliStartedAt
    }))
    bot.lastNeedsYouSyncAt = this.now()
    bot.syncedItemsSeq = Math.max(bot.syncedItemsSeq, fetchSeq ?? this.itemsDirtySeq)
    this.prunePendingRepliesForBot(botId, items, cliStartedAt)
    this.markBotDirty(botId)
    this.syncStateTransitionTracker()
  }

  private getWorkersForBot(botName: string): FleetWorkerNode[] {
    const key = botName.toLowerCase()
    const list: Array<{ node: FleetWorkerNode; createdSeq: number }> = []
    for (const w of this.workersByKey.values()) {
      if (w.botName?.toLowerCase() !== key) continue
      list.push({
        createdSeq: w.createdSeq,
        node: {
          id: w.id,
          workspaceListId: w.workspaceListId,
          worktreeId: w.worktreeId,
          path: w.path,
          name: w.name,
          repo: w.repo,
          branch: w.branch,
          agent: w.agent,
          state: w.state,
          taskTitle: w.taskTitle,
          terminalId: w.terminalId,
          dispatchId: w.dispatchId,
          taskId: w.taskId,
          originChatId: w.originChatId,
          ...(w.sessionId ? { sessionId: w.sessionId } : {}),
          ...(w.paneKey ? { paneKey: w.paneKey } : {}),
          prLink: w.prLink,
          lastActivityAt: w.lastActivityAt
        }
      })
    }
    list.sort((a, b) => {
      const rank = (s: WorkerRunState) =>
        s === 'working' ? 0 : s === 'blocked' ? 1 : s === 'failed' ? 2 : s === 'waiting' ? 3 : 4
      return (
        rank(a.node.state) - rank(b.node.state) ||
        a.createdSeq - b.createdSeq ||
        a.node.id.localeCompare(b.node.id)
      )
    })
    return list.map((entry) => entry.node)
  }

  private enrichPeerEdgesWithLiveState(edges: readonly FleetPeerEdge[]): FleetPeerEdge[] {
    return edges.map((edge) => {
      const peerRec = this.botsById.get(edge.peerBotId)
      if (!peerRec) return edge
      const peerState = deriveBotState(
        peerRec,
        this.getWorkersForBot(peerRec.meta.name),
        this.collabByBotId.get(peerRec.meta.id)
      ).state
      return {
        ...edge,
        peerState,
        peerPaused: Boolean(peerRec.paused)
      }
    })
  }

  private toFleetBotNode(bot: InternalBotRecord): FleetBotNode {
    const workers = this.getWorkersForBot(bot.meta.name)
    const collab = this.collabByBotId.get(bot.meta.id)
    const derived = deriveBotState(bot, workers, collab)
    const assignment = this.groupsStore.assignments[bot.meta.id]
    const waitingCount = bot.waitingItems.length + (collab?.outboundPendingCount ?? 0)
    const waitingLabel = deriveWaitingLabel(collab, bot.waitingItems)
    return {
      id: bot.meta.id,
      dirName: bot.meta.dirName,
      name: bot.meta.name,
      agent: bot.meta.agent,
      workspaceListId: bot.workspaceListId,
      path: bot.meta.path,
      avatarKey: bot.meta.avatarKey,
      avatarColor: bot.meta.avatarColor,
      groupId: assignment?.groupId ?? 'grp-uncategorized',
      groupLocked: Boolean(assignment?.locked),
      state: derived.state,
      unread: bot.unread,
      needsYouCount: derived.needsYouCount,
      needsYouItems: bot.needsYouItems,
      waitingCount,
      plannedCount: bot.plannedItems.length,
      inProgressCount: bot.inProgressItems.length,
      waitingLabel,
      peerEdges: this.enrichPeerEdgesWithLiveState(collab?.peerEdges ?? []),
      runningWorkerCount: derived.runningWorkerCount,
      workers,
      lastActivityAt: bot.lastActivityAt,
      justFinishedAt: bot.justFinishedAt,
      specialty: bot.meta.specialty,
      ...(bot.paused ? { paused: true } : {}),
      ...(typeof bot.openChatsCount === 'number' ? { openChatsCount: bot.openChatsCount } : {})
    }
  }

  /**
   * On-demand detail payload assembled strictly from in-memory state (< 5ms, 0 CLI spawns, < 8 KiB).
   * Prepares backend contract for v0.2b 3D flip detail card without bloating fleet.snapshot.
   */
  buildBotDetail(botId: string): FleetBotDetail {
    const bot = this.botsById.get(botId)
    const nowTs = this.now()
    if (!bot) {
      return {
        ok: false,
        botId,
        name: '',
        roleSummary: '',
        state: 'idle',
        waitingLabel: null,
        inProgressItems: [],
        waitingItems: [],
        needsYouItems: [],
        plannedItems: [],
        peerEdges: [],
        recentCompletions: [],
        automations: [],
        generatedAt: nowTs,
        error: 'Bot not found'
      }
    }

    const workers = this.getWorkersForBot(bot.meta.name)
    const collab = this.collabByBotId.get(botId)
    const derived = deriveBotState(bot, workers, collab)
    const waitingLabel = deriveWaitingLabel(collab, bot.waitingItems)

    const rawRole =
      bot.meta.specialty ||
      bot.meta.soulSnippet
        .split('\n')
        .map((line) => line.replace(/^#+\s*/, '').trim())
        .filter(Boolean)
        .slice(0, 3)
        .join(' · ')
    const roleSummary = truncateDetailText(rawRole, 320)

    const toDetailItem = (item: FleetBotItem): FleetDetailItem => ({
      uid: item.uid,
      number: item.number,
      title: truncateDetailText(item.title, 120),
      question: item.question ? truncateDetailText(item.question, 160) : null,
      chatId: item.chatId,
      prLink: item.prLink
    })

    const waitingItems: FleetWaitingDetailItem[] = bot.waitingItems.slice(0, 10).map((item) => {
      const mentionedName = extractMentionedBotFromWaitText(item.wait?.text)
      let peerBotId: string | null = mentionedName
        ? (this.botIdByNameLower.get(mentionedName.toLowerCase()) ?? null)
        : null
      if (!peerBotId && mentionedName) {
        const needle = mentionedName.toLowerCase()
        for (const [nameLower, id] of this.botIdByNameLower) {
          if (nameLower.startsWith(needle) || needle.startsWith(nameLower)) {
            peerBotId = id
            break
          }
        }
      }
      if (!peerBotId && collab?.primaryWaitingPeerBotId) {
        peerBotId = collab.primaryWaitingPeerBotId
      }
      const peerRec = peerBotId ? this.botsById.get(peerBotId) : undefined
      const peerState = peerRec
        ? deriveBotState(
            peerRec,
            this.getWorkersForBot(peerRec.meta.name),
            this.collabByBotId.get(peerRec.meta.id)
          ).state
        : null

      return {
        uid: item.uid,
        number: item.number,
        title: truncateDetailText(item.title, 120),
        waitText: item.wait?.text ? truncateDetailText(item.wait.text, 200) : null,
        waitAt: item.wait?.at ?? item.snoozedUntil ?? null,
        chatId: item.chatId,
        prLink: item.prLink,
        targetPeerBotId: peerRec ? peerRec.meta.id : null,
        targetPeerBotName: peerRec ? peerRec.meta.name : mentionedName,
        targetPeerState: peerState
      }
    })

    let automations: FleetAutomationItem[] = []
    if (this.automationsCache) {
      if (this.automationsCache.status !== 'unsupported') {
        automations = this.automationsCache.items
          .filter((a) => a.botId === bot.meta.id)
          .map((a) => ({ ...a }))
      }
    } else if (!this.disposed && !this.automationsInFlight && !this.automationsWarmupTimer) {
      this.automationsWarmupTimer = setTimeout(() => {
        this.automationsWarmupTimer = null
        if (this.disposed || this.automationsCache) return
        void this.getAutomationsCached()
          .then((res) => {
            if (this.disposed) return
            const touched = new Set<string>()
            for (const auto of res.automations) {
              touched.add(auto.botId)
            }
            for (const id of touched) {
              this.markBotDirty(id)
            }
          })
          .catch(() => {})
      }, 0)
    }

    const pendingPeerEdges = this.enrichPeerEdgesWithLiveState(
      (collab?.allPeerEdges ?? []).filter((e) => e.kind === 'pending')
    )

    return {
      ok: true,
      botId: bot.meta.id,
      name: bot.meta.name,
      roleSummary,
      state: derived.state,
      waitingLabel,
      inProgressItems: bot.inProgressItems.slice(0, 10).map(toDetailItem),
      waitingItems,
      needsYouItems: bot.needsYouItems.slice(0, 10).map((item) => ({
        ...item,
        title: truncateDetailText(item.title, 120),
        question: item.question ? truncateDetailText(item.question, 160) : null
      })),
      plannedItems: bot.plannedItems.slice(0, 10).map(toDetailItem),
      peerEdges: pendingPeerEdges,
      recentCompletions: this.getCompletionsSnapshot()
        .filter((c) => c.botId === bot.meta.id)
        .slice(0, 10),
      automations,
      generatedAt: nowTs
    }
  }

  private toKanbanItem(item: FleetBotItem): FleetKanbanItem {
    const title = truncateDetailText(item.title, 120) || 'Untitled item'
    const doneMeans = item.doneMeans ? truncateDetailText(item.doneMeans, 120) || null : null
    const question = item.question ? truncateDetailText(item.question, 160) || null : null
    const waitText = item.wait?.text ? truncateDetailText(item.wait.text, 140) || null : null
    const waitAt =
      item.wait && typeof item.wait.at === 'number' && Number.isFinite(item.wait.at)
        ? item.wait.at
        : typeof item.snoozedUntil === 'number' && Number.isFinite(item.snoozedUntil)
          ? item.snoozedUntil
          : null
    const dispatchRefs = Array.isArray(item.dispatchRefs)
      ? item.dispatchRefs.slice(0, MAX_ITEM_DISPATCH_REFS)
      : []
    const createdAt =
      typeof item.createdAt === 'number' && Number.isFinite(item.createdAt) ? item.createdAt : null
    const updatedAt =
      typeof item.updatedAt === 'number' && Number.isFinite(item.updatedAt) ? item.updatedAt : 0
    return {
      uid: item.uid,
      number: item.number,
      status: item.status,
      title,
      doneMeans,
      question,
      waitText,
      waitAt,
      chatId: item.chatId,
      chatKind: item.chatKind,
      prLink: item.prLink ? { label: item.prLink.label, url: item.prLink.url } : null,
      dispatchRefs,
      createdAt,
      updatedAt
    }
  }

  private async getAutomationsCached(): Promise<{
    automations: FleetAutomationItem[]
    status: FleetAutomationStatus
  }> {
    const filterLive = (items: readonly FleetAutomationItem[]): FleetAutomationItem[] =>
      items.filter((a) => this.botsById.has(a.botId)).map((a) => ({ ...a }))

    const nowTs = this.now()
    if (this.automationsCache) {
      if (this.automationsCache.status === 'unsupported') {
        return { automations: [], status: 'unsupported' }
      }
      const age = nowTs - this.automationsCache.fetchedAt
      if (age >= 0 && age < AUTOMATIONS_CACHE_TTL_MS) {
        const live = filterLive(this.automationsCache.items)
        return { automations: live, status: live.length > 0 ? 'ok' : 'empty' }
      }
    }

    if (this.automationsInFlight) {
      const res = await this.automationsInFlight
      if (res.status === 'unsupported') return { automations: [], status: 'unsupported' }
      const live = filterLive(res.automations)
      if (res.status === 'stale') return { automations: live, status: 'stale' }
      return { automations: live, status: live.length > 0 ? 'ok' : 'empty' }
    }

    const task = (async () => {
      const res = await fetchAutomationsLocal(this.cliRunner)
      if (res.status === 'unsupported') {
        this.automationsCache = { items: [], status: 'unsupported', fetchedAt: this.now() }
        return { automations: [] as FleetAutomationItem[], status: 'unsupported' as FleetAutomationStatus }
      }
      if (res.status === 'stale') {
        return {
          automations: this.automationsCache?.items ?? ([] as FleetAutomationItem[]),
          status: 'stale' as FleetAutomationStatus
        }
      }
      this.automationsCache = {
        items: res.automations,
        status: res.status,
        fetchedAt: this.now()
      }
      return { automations: res.automations, status: res.status }
    })()

    this.automationsInFlight = task
    try {
      const res = await task
      if (res.status === 'unsupported') return { automations: [], status: 'unsupported' }
      const live = filterLive(res.automations)
      if (res.status === 'stale') return { automations: live, status: 'stale' }
      return { automations: live, status: live.length > 0 ? 'ok' : 'empty' }
    } finally {
      if (this.automationsInFlight === task) {
        this.automationsInFlight = null
      }
    }
  }

  async getKanbanData(input?: { includeAutomations?: boolean }): Promise<FleetKanbanDataResponse> {
    const includeAutomations = input?.includeAutomations !== false
    const autoRes = includeAutomations
      ? await this.getAutomationsCached()
      : { automations: [] as FleetAutomationItem[], status: 'empty' as FleetAutomationStatus }

    // Snapshot bots, seq, and generatedAt in the same synchronous turn after any await
    // so returned bots never lag behind seq or drift from live-filtered automations.
    const bots: Record<string, FleetKanbanBotData> = {}

    for (const bot of this.botsById.values()) {
      const plannedItems = bot.plannedItems.slice(0, KANBAN_BUCKET_CAP).map((i) => this.toKanbanItem(i))
      const inProgressItems = bot.inProgressItems
        .slice(0, KANBAN_BUCKET_CAP)
        .map((i) => this.toKanbanItem(i))
      const waitingItems = bot.waitingItems.slice(0, KANBAN_BUCKET_CAP).map((i) => this.toKanbanItem(i))
      const needsYouItems = bot.needsYouFullItems
        .slice(0, KANBAN_BUCKET_CAP)
        .map((i) => this.toKanbanItem(i))
      bots[bot.meta.id] = {
        botId: bot.meta.id,
        plannedItems,
        inProgressItems,
        waitingItems,
        needsYouItems,
        truncatedCounts: {
          planned: Math.max(0, bot.plannedItems.length - plannedItems.length),
          inProgress: Math.max(0, bot.inProgressItems.length - inProgressItems.length),
          waiting: Math.max(0, bot.waitingItems.length - waitingItems.length),
          needsYou: Math.max(0, bot.needsYouFullItems.length - needsYouItems.length)
        }
      }
    }

    return {
      generatedAt: this.now(),
      seq: this.seq,
      bots,
      automations: autoRes.automations,
      automationsStatus: autoRes.status
    }
  }

  private async runWithDoneHistoryGate<T>(fn: () => Promise<T>): Promise<T> {
    while (this.doneHistoryGateActive && !this.disposed) {
      await new Promise<void>((resolve) => {
        this.doneHistoryGateWaiters.push(resolve)
      })
    }
    if (this.disposed) {
      throw new Error('Fleet engine disposed')
    }
    this.doneHistoryGateActive = true
    try {
      return await fn()
    } finally {
      this.doneHistoryGateActive = false
      const next = this.doneHistoryGateWaiters.shift()
      next?.()
    }
  }

  async getBotDoneHistory(input: {
    botId: string
    limit?: number
    cursor?: string
  }): Promise<FleetBotDoneHistoryResponse> {
    const botId = typeof input?.botId === 'string' ? input.botId.trim() : ''
    const cursorCheck = normalizeDoneHistoryCursor(input?.cursor)
    if (!cursorCheck.ok) {
      return {
        ok: false,
        botId,
        items: [],
        nextCursor: null,
        error: cursorCheck.error
      }
    }
    const bot = this.botsById.get(botId)
    if (!bot) {
      return {
        ok: false,
        botId,
        items: [],
        nextCursor: null,
        error: 'Bot not found'
      }
    }

    const clampedLimit = clampDoneHistoryLimit(input?.limit)
    const normalizedCursor = cursorCheck.cursor
    const cacheKey = `${botId}\u0000${normalizedCursor ?? ''}\u0000${clampedLimit}`
    const nowTs = this.now()
    const currentGlobalSeq = this.globalBotItemsSeq
    const currentBotGen = this.botCompletionGenByBotId.get(botId) ?? 0

    const cloneDoneItem = (item: FleetKanbanDoneItem): FleetKanbanDoneItem => ({
      ...item,
      prLink: item.prLink ? { label: item.prLink.label, url: item.prLink.url } : null,
      dispatchRefs: [...item.dispatchRefs]
    })

    const cached = this.doneHistoryCache.get(cacheKey)
    if (cached) {
      const age = nowTs - cached.fetchedAt
      if (
        cached.globalItemsSeq === currentGlobalSeq &&
        cached.botCompletionGen === currentBotGen &&
        age >= 0 &&
        age < DONE_HISTORY_CACHE_TTL_MS
      ) {
        return {
          ok: true,
          botId,
          items: cached.items.map(cloneDoneItem),
          nextCursor: cached.nextCursor,
          fromCache: true
        }
      }
      this.doneHistoryCache.delete(cacheKey)
    }

    const existingInFlight = this.doneHistoryInFlight.get(cacheKey)
    if (existingInFlight) {
      const shared = await existingInFlight
      return {
        ...shared,
        items: shared.items.map(cloneDoneItem)
      }
    }

    const startGlobalSeq = currentGlobalSeq
    const startBotGen = currentBotGen

    const task = (async (): Promise<FleetBotDoneHistoryResponse> => {
      try {
        const page = await this.runWithDoneHistoryGate(() =>
          fetchBotDoneItemsLocal(this.cliRunner, bot.meta.name, {
            limit: clampedLimit,
            ...(normalizedCursor !== undefined ? { cursor: normalizedCursor } : {})
          })
        )
        if (
          !this.disposed &&
          this.globalBotItemsSeq === startGlobalSeq &&
          (this.botCompletionGenByBotId.get(botId) ?? 0) === startBotGen
        ) {
          this.doneHistoryCache.delete(cacheKey)
          this.doneHistoryCache.set(cacheKey, {
            botId,
            items: page.items.map(cloneDoneItem),
            nextCursor: page.nextCursor,
            fetchedAt: this.now(),
            globalItemsSeq: startGlobalSeq,
            botCompletionGen: startBotGen
          })
          while (this.doneHistoryCache.size > DONE_HISTORY_CACHE_MAX_ENTRIES) {
            const oldestKey = this.doneHistoryCache.keys().next().value
            if (oldestKey === undefined) break
            this.doneHistoryCache.delete(oldestKey)
          }
        }
        return {
          ok: true,
          botId,
          items: page.items.map(cloneDoneItem),
          nextCursor: page.nextCursor,
          fromCache: false
        }
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err)
        return {
          ok: false,
          botId,
          items: [],
          nextCursor: null,
          error: message
        }
      }
    })()

    this.doneHistoryInFlight.set(cacheKey, task)
    try {
      const res = await task
      return {
        ...res,
        items: res.items.map(cloneDoneItem)
      }
    } finally {
      if (this.doneHistoryInFlight.get(cacheKey) === task) {
        this.doneHistoryInFlight.delete(cacheKey)
      }
    }
  }

  private async runWithItemDetailGate<T>(fn: () => Promise<T>): Promise<T> {
    while (!this.disposed && this.itemDetailGateActive) {
      await new Promise<void>((resolve) => {
        this.itemDetailGateWaiters.push(resolve)
      })
    }
    if (this.disposed) {
      throw new Error('FleetEngine disposed')
    }
    this.itemDetailGateActive = true
    try {
      return await fn()
    } finally {
      this.itemDetailGateActive = false
      const next = this.itemDetailGateWaiters.shift()
      next?.()
    }
  }

  private async runWithItemReplyLock<T>(itemNumber: number, fn: () => Promise<T>): Promise<T> {
    const prev = this.replyInFlightByItemNumber.get(itemNumber) ?? Promise.resolve()
    let release!: () => void
    const next = new Promise<void>((resolve) => {
      release = resolve
    })
    const tail = prev.then(() => next)
    this.replyInFlightByItemNumber.set(itemNumber, tail)
    await prev
    try {
      return await fn()
    } finally {
      release()
      if (this.replyInFlightByItemNumber.get(itemNumber) === tail) {
        this.replyInFlightByItemNumber.delete(itemNumber)
      }
    }
  }

  private pruneExpiredPendingReplies(nowTs: number): void {
    for (const [itemNumber, entry] of this.pendingRepliesByItemNumber) {
      const age = nowTs - entry.sentAt
      const ttlMs = entry.uncertain ? PENDING_REPLY_UNCERTAIN_COOLDOWN_MS : PENDING_REPLY_TTL_MS
      if (age < 0 || age >= ttlMs) {
        this.pendingRepliesByItemNumber.delete(itemNumber)
      }
    }
  }

  private prunePendingRepliesForBot(
    botId: string,
    activeNeedsYouItems: readonly FleetNeedsYouItem[],
    cliStartedAt: number
  ): void {
    const activeNumbers = new Set<number>()
    for (const item of activeNeedsYouItems) {
      if (typeof item.number === 'number' && Number.isInteger(item.number) && item.number > 0) {
        activeNumbers.add(item.number)
      }
    }
    for (const [itemNumber, entry] of this.pendingRepliesByItemNumber) {
      if (
        entry.botId === botId &&
        cliStartedAt > entry.sentAt &&
        !activeNumbers.has(itemNumber)
      ) {
        this.pendingRepliesByItemNumber.delete(itemNumber)
      }
    }
  }

  private resolvePendingReplyForDetail(
    itemNumber: number,
    status: string,
    askEventId: string | null
  ): FleetItemPendingReply | null {
    const entry = this.pendingRepliesByItemNumber.get(itemNumber)
    if (!entry) return null
    const age = this.now() - entry.sentAt
    const ttlMs = entry.uncertain ? PENDING_REPLY_UNCERTAIN_COOLDOWN_MS : PENDING_REPLY_TTL_MS
    if (age < 0 || age >= ttlMs) {
      this.pendingRepliesByItemNumber.delete(itemNumber)
      return null
    }
    if (status !== 'needs_you' || (askEventId !== null && askEventId !== entry.askEventId)) {
      this.pendingRepliesByItemNumber.delete(itemNumber)
      return null
    }
    return {
      askEventId: entry.askEventId,
      sentAt: entry.sentAt,
      ...(entry.uncertain ? { uncertain: true } : {})
    }
  }

  private invalidateItemDetailCacheForItem(itemNumber: number): void {
    this.itemDetailInvalidationSeq += 1
    const suffix = `\u0000${itemNumber}`
    for (const key of this.itemDetailCache.keys()) {
      if (key.endsWith(suffix)) {
        this.itemDetailCache.delete(key)
      }
    }
    for (const key of this.itemDetailInFlight.keys()) {
      if (key.endsWith(suffix)) {
        this.itemDetailInFlight.delete(key)
      }
    }
  }

  private cloneItemDetail(
    detail: FleetItemDetailSuccess,
    overrides?: { pendingReply?: FleetItemPendingReply | null; fromCache?: boolean }
  ): FleetItemDetailSuccess {
    const pendingReply =
      overrides && 'pendingReply' in overrides
        ? overrides.pendingReply ?? null
        : detail.pendingReply
          ? {
              askEventId: detail.pendingReply.askEventId,
              sentAt: detail.pendingReply.sentAt,
              ...(detail.pendingReply.uncertain ? { uncertain: true } : {})
            }
          : null
    return {
      ok: true,
      botId: detail.botId,
      itemNumber: detail.itemNumber,
      status: detail.status,
      version: detail.version,
      askEventId: detail.askEventId,
      mode: detail.mode,
      title: detail.title,
      context: detail.context,
      questions: detail.questions.map((q) => ({
        prompt: q.prompt,
        multi: q.multi,
        recommended: q.recommended,
        options: q.options.map((opt) => ({ label: opt.label, detail: opt.detail }))
      })),
      attachments: {
        imageCount: detail.attachments.imageCount,
        fileCount: detail.attachments.fileCount,
        htmlRefCount: detail.attachments.htmlRefCount,
        names: [...detail.attachments.names]
      },
      chatId: detail.chatId,
      pendingReply,
      ...(overrides?.fromCache !== undefined
        ? { fromCache: overrides.fromCache }
        : detail.fromCache !== undefined
          ? { fromCache: detail.fromCache }
          : {})
    }
  }

  async getItemDetail(input: {
    botId: string
    itemNumber: number
    forceRefresh?: boolean
  }): Promise<FleetItemDetailResponse> {
    const botId = typeof input?.botId === 'string' ? input.botId.trim() : ''
    const itemNumber = input?.itemNumber
    const forceRefresh = Boolean(input?.forceRefresh)

    if (
      !botId ||
      /[\x00-\x1f\x7f]/.test(botId) ||
      typeof itemNumber !== 'number' ||
      !Number.isSafeInteger(itemNumber) ||
      itemNumber <= 0
    ) {
      return { ok: false, code: 'invalid_input', error: 'Invalid botId or itemNumber' }
    }

    const cacheKey = `${botId}\u0000${itemNumber}`
    const currentGlobalSeq = this.globalBotItemsSeq
    const nowTs = this.now()

    if (!forceRefresh) {
      const cached = this.itemDetailCache.get(cacheKey)
      if (cached) {
        const age = nowTs - cached.fetchedAt
        if (
          cached.globalItemsSeq === currentGlobalSeq &&
          age >= 0 &&
          age < ITEM_DETAIL_CACHE_TTL_MS
        ) {
          // LRU refresh on hit
          this.itemDetailCache.delete(cacheKey)
          this.itemDetailCache.set(cacheKey, cached)
          const pendingReply = this.resolvePendingReplyForDetail(
            cached.detail.itemNumber,
            cached.detail.status,
            cached.detail.askEventId
          )
          return this.cloneItemDetail(cached.detail, { pendingReply, fromCache: true })
        }
        this.itemDetailCache.delete(cacheKey)
      }

      const existingInFlight = this.itemDetailInFlight.get(cacheKey)
      if (existingInFlight) {
        const shared = await existingInFlight
        if (!shared.ok) return { ...shared }
        const pendingReply = this.resolvePendingReplyForDetail(
          shared.itemNumber,
          shared.status,
          shared.askEventId
        )
        return this.cloneItemDetail(shared, { pendingReply, fromCache: false })
      }
    }

    const startGlobalSeq = currentGlobalSeq
    const startInvalidationSeq = this.itemDetailInvalidationSeq
    const task = (async (): Promise<FleetItemDetailResponse> => {
      try {
        const raw = await this.runWithItemDetailGate(() =>
          fetchBotItemShowRawLocal(this.cliRunner, itemNumber)
        )
        const parsed = parseBotItemDetail(raw, botId, itemNumber)
        if (!parsed.ok) {
          return parsed
        }
        const pendingReply = this.resolvePendingReplyForDetail(
          parsed.itemNumber,
          parsed.status,
          parsed.askEventId
        )
        const hydrated = this.cloneItemDetail(parsed, { pendingReply, fromCache: false })
        if (
          !this.disposed &&
          this.globalBotItemsSeq === startGlobalSeq &&
          this.itemDetailInvalidationSeq === startInvalidationSeq
        ) {
          this.itemDetailCache.delete(cacheKey)
          this.itemDetailCache.set(cacheKey, {
            detail: this.cloneItemDetail(hydrated, { fromCache: false }),
            fetchedAt: this.now(),
            globalItemsSeq: startGlobalSeq
          })
          while (this.itemDetailCache.size > ITEM_DETAIL_CACHE_MAX_ENTRIES) {
            const oldestKey = this.itemDetailCache.keys().next().value
            if (oldestKey === undefined) break
            this.itemDetailCache.delete(oldestKey)
          }
        }
        return hydrated
      } catch (err) {
        return {
          ok: false,
          code: 'cli_error',
          error: err instanceof Error ? err.message : String(err)
        }
      }
    })()

    if (!forceRefresh) {
      this.itemDetailInFlight.set(cacheKey, task)
    }
    try {
      const res = await task
      if (!res.ok) return { ...res }
      const pendingReply = this.resolvePendingReplyForDetail(
        res.itemNumber,
        res.status,
        res.askEventId
      )
      return this.cloneItemDetail(res, { pendingReply, fromCache: false })
    } finally {
      if (!forceRefresh && this.itemDetailInFlight.get(cacheKey) === task) {
        this.itemDetailInFlight.delete(cacheKey)
      }
    }
  }

  async replyNeedsYou(input: FleetReplyNeedsYouInput): Promise<FleetReplyNeedsYouResponse> {
    const botId = typeof input?.botId === 'string' ? input.botId.trim() : ''
    const itemNumber = input?.itemNumber
    const expectedVersion = input?.expectedVersion
    const expectedAskEventId =
      typeof input?.expectedAskEventId === 'string' ? input.expectedAskEventId.trim() : ''
    const mode = input?.mode

    if (
      !botId ||
      /[\x00-\x1f\x7f]/.test(botId) ||
      typeof itemNumber !== 'number' ||
      !Number.isSafeInteger(itemNumber) ||
      itemNumber <= 0 ||
      typeof expectedVersion !== 'number' ||
      !Number.isInteger(expectedVersion) ||
      expectedVersion < 0 ||
      !expectedAskEventId ||
      (mode !== 'structured' && mode !== 'free_text')
    ) {
      return { ok: false, code: 'invalid_input', error: 'Invalid replyNeedsYou parameters' }
    }

    return await this.runWithItemReplyLock(itemNumber, async (): Promise<FleetReplyNeedsYouResponse> => {
      if (this.disposed) {
        return { ok: false, code: 'cli_error', error: 'FleetEngine disposed' }
      }

      // 1. Worker-level at-most-once pending reply ledger check (0 CLI calls)
      const existingPending = this.pendingRepliesByItemNumber.get(itemNumber)
      if (existingPending) {
        const age = this.now() - existingPending.sentAt
        const ttlMs = existingPending.uncertain
          ? PENDING_REPLY_UNCERTAIN_COOLDOWN_MS
          : PENDING_REPLY_TTL_MS
        if (age < 0 || age >= ttlMs) {
          this.pendingRepliesByItemNumber.delete(itemNumber)
        } else if (existingPending.askEventId === expectedAskEventId) {
          const cooldownMs = existingPending.uncertain
            ? PENDING_REPLY_UNCERTAIN_COOLDOWN_MS
            : PENDING_REPLY_COOLDOWN_MS
          if (age < cooldownMs) {
            return {
              ok: false,
              code: 'already_sent',
              error: 'Reply was already sent for this question'
            }
          }
        }
      }

      // 2. Bypass cache and re-query fresh item detail
      this.invalidateItemDetailCacheForItem(itemNumber)
      let rawPayload: unknown
      try {
        rawPayload = await fetchBotItemShowRawLocal(this.cliRunner, itemNumber)
      } catch (err) {
        return {
          ok: false,
          code: 'cli_error',
          error: err instanceof Error ? err.message : String(err)
        }
      }

      const freshParsed = parseBotItemDetail(rawPayload, botId, itemNumber)
      if (!freshParsed.ok) {
        return {
          ok: false,
          code: freshParsed.code,
          error: freshParsed.error
        }
      }

      const freshPending = this.resolvePendingReplyForDetail(
        freshParsed.itemNumber,
        freshParsed.status,
        freshParsed.askEventId
      )
      const freshDetail = this.cloneItemDetail(freshParsed, {
        pendingReply: freshPending,
        fromCache: false
      })

      // 3. Freshness guards in strict priority order:
      // ownership_mismatch (above) -> not_needs_you -> stale_ask -> strict stale_version
      if (freshDetail.status !== 'needs_you') {
        return {
          ok: false,
          code: 'not_needs_you',
          refreshedDetail: freshDetail,
          error: 'Item is no longer waiting in needs_you state'
        }
      }
      if (freshDetail.askEventId !== expectedAskEventId) {
        return {
          ok: false,
          code: 'stale_ask',
          refreshedDetail: freshDetail,
          error: 'Item question round has changed'
        }
      }
      if (freshDetail.version !== expectedVersion) {
        return {
          ok: false,
          code: 'stale_version',
          refreshedDetail: freshDetail,
          error: 'Item version has changed'
        }
      }

      // 4. Validate user input & reconstruct reply text server-side from freshDetail
      const formatted = validateAndFormatNeedsYouReply(freshDetail, {
        mode,
        answers: input.answers,
        customText: input.customText
      })
      if (!formatted.ok) {
        return {
          ok: false,
          code: 'invalid_input',
          error: formatted.error
        }
      }

      // 5. Verify target chat is mounted via `agent show` (0 bot chats open, 0 agent send if unmounted)
      if (!freshDetail.chatId) {
        return {
          ok: false,
          code: 'chat_unmounted',
          error: 'Item has no linked chat session'
        }
      }
      const showRes = await fetchAgentShowLocal(this.cliRunner, freshDetail.chatId)
      if (!showRes.ok) {
        return {
          ok: false,
          code: 'cli_error',
          error: showRes.error
        }
      }
      if (!showRes.mounted) {
        return {
          ok: false,
          code: 'chat_unmounted',
          error: 'Target bot chat is not mounted'
        }
      }

      // 6. Send reply at-most-once via `agent send` (0 auto-retries)
      const sendRes = await sendAgentMessageLocal(
        this.cliRunner,
        freshDetail.chatId,
        formatted.text
      )
      this.invalidateItemDetailCacheForItem(itemNumber)

      if (sendRes.ok) {
        const sentAt = this.now()
        this.pruneExpiredPendingReplies(sentAt)
        this.pendingRepliesByItemNumber.set(itemNumber, {
          botId,
          askEventId: expectedAskEventId,
          sentAt,
          uncertain: false
        })
        return {
          ok: true,
          code: 'sent',
          sentAt,
          requestId: sendRes.requestId
        }
      }

      const sentAt = this.now()
      this.pruneExpiredPendingReplies(sentAt)
      this.pendingRepliesByItemNumber.set(itemNumber, {
        botId,
        askEventId: expectedAskEventId,
        sentAt,
        uncertain: true
      })
      return {
        ok: false,
        code: 'send_uncertain',
        error: sendRes.error
      }
    })
  }

  private syncStateTransitionTracker(
    bots?: ReadonlyArray<Pick<FleetBotNode, 'id' | 'name' | 'state'>>,
    nowMs = this.now()
  ): void {
    const list =
      bots ??
      [...this.botsById.values()].map((b) => {
        const workers = this.getWorkersForBot(b.meta.name)
        const collab = this.collabByBotId.get(b.meta.id)
        const derived = deriveBotState(b, workers, collab)
        return { id: b.meta.id, name: b.meta.name, state: derived.state }
      })
    this.stateTransitionTracker.syncBots(list, nowMs)
  }

  buildSnapshot(): FleetSnapshot {
    const bots = [...this.botsById.values()].map((b) => this.toFleetBotNode(b))
    this.syncStateTransitionTracker(bots)
    const summary = computeSummary(bots)
    return {
      seq: this.seq,
      generatedAt: this.now(),
      groups: this.groupsStore.groups.map((g) => {
        const copy = {
          id: g.id,
          name: g.name,
          order: g.order,
          isCustom: g.isCustom
        } as FleetSnapshot['groups'][number]
        if (g.isCustomName) copy.isCustomName = true
        if (g.isSystemDefault) copy.isSystemDefault = true
        return copy
      }),
      bots,
      recentCompletions: this.getCompletionsSnapshot(),
      summary,
      autoBannerVisible: false,
      expandedGroupId: this.groupsStore.expandedGroupId,
      ownerAvatarDataUrl: this.ownerAvatarDataUrl,
      theme: this.theme,
      viewMode: this.viewMode,
      degraded: {
        cliUnavailable: this.cliUnavailable,
        walWatcherActive: this.walWatcherActive
      }
    }
  }

  /**
   * Authoritative single-timer expiry scheduler for `just_finished` bots (zero polling!).
   * Schedules exactly 1 timeout for the earliest expiring bot; clears stale `justFinishedAt`
   * even if the bot entered `waiting` or `needs_you` so it never resurrects later.
   */
  private scheduleJustFinishedExpiry(): void {
    if (this.justFinishedTimer) {
      clearTimeout(this.justFinishedTimer)
      this.justFinishedTimer = null
    }
    if (this.disposed) return

    let earliestExpiry = Infinity
    for (const bot of this.botsById.values()) {
      if (bot.justFinishedAt === null) continue
      const expiryAt = bot.justFinishedAt + this.justFinishedTtlMs
      if (expiryAt < earliestExpiry) earliestExpiry = expiryAt
    }
    if (!Number.isFinite(earliestExpiry)) return

    const delayMs = Math.max(0, earliestExpiry - this.now())
    this.justFinishedTimer = setTimeout(() => {
      this.justFinishedTimer = null
      this.expireJustFinishedBots()
    }, delayMs)
  }

  private pruneDoneWorkersForBot(botName: string): void {
    const botNameLower = botName.toLowerCase()
    for (const [wkKey, wk] of [...this.workersByKey.entries()]) {
      if (wk.state === 'done' && wk.botName?.toLowerCase() === botNameLower) {
        this.workersByKey.delete(wkKey)
      }
    }
  }

  private expireJustFinishedBots(): void {
    if (this.disposed) return
    const nowTs = this.now()
    let expiredAny = false
    for (const bot of this.botsById.values()) {
      if (bot.justFinishedAt === null) continue
      if (nowTs - bot.justFinishedAt < this.justFinishedTtlMs) continue

      bot.justFinishedAt = null
      bot.unread = false
      this.pruneDoneWorkersForBot(bot.meta.name)
      this.markBotDirty(bot.meta.id)
      this.completionsDirty = true
      expiredAny = true
    }
    if (expiredAny) {
      this.syncStateTransitionTracker(undefined, nowTs)
    }
    this.scheduleJustFinishedExpiry()
  }

  private markBotDirty(botId: string): void {
    this.dirtyBotIds.add(botId)
    this.schedulePatchFlush()
    this.scheduleStatusBarUpdate()
  }

  private markGroupsDirty(): void {
    this.groupsDirty = true
    this.schedulePatchFlush()
    this.scheduleStatusBarUpdate()
  }

  private schedulePatchFlush(): void {
    if (this.disposed) return
    if (this.patchTimer) return
    this.patchTimer = setTimeout(() => {
      this.patchTimer = null
      this.flushPatchNow()
    }, this.patchDebounceMs)
  }

  flushPatchNow(): void {
    if (this.disposed) return
    if (
      this.dirtyBotIds.size === 0 &&
      this.removedBotIds.size === 0 &&
      !this.groupsDirty &&
      !this.completionsDirty
    ) {
      return
    }

    const updatedBots: FleetBotNode[] = []
    if (this.groupsDirty) {
      for (const b of this.botsById.values()) {
        updatedBots.push(this.toFleetBotNode(b))
      }
    } else {
      for (const id of this.dirtyBotIds) {
        const b = this.botsById.get(id)
        if (b) updatedBots.push(this.toFleetBotNode(b))
      }
    }
    const removedBotIds = [...this.removedBotIds]
    const includeGroups = this.groupsDirty
    const includeCompletions = this.completionsDirty || this.groupsDirty

    this.dirtyBotIds.clear()
    this.removedBotIds.clear()
    this.groupsDirty = false
    this.completionsDirty = false

    if (!this.hasActivePanels()) {
      this.syncStateTransitionTracker()
      return
    }

    this.seq += 1
    const allBots = [...this.botsById.values()].map((b) => this.toFleetBotNode(b))
    this.syncStateTransitionTracker(allBots)
    const patch: FleetPatch = {
      seq: this.seq,
      generatedAt: this.now(),
      updatedBots,
      removedBotIds,
      summary: computeSummary(allBots),
      ...(includeCompletions ? { recentCompletions: this.getCompletionsSnapshot() } : {}),
      ...(includeGroups
        ? {
            groups: this.groupsStore.groups.map((g) => {
              const copy = {
                id: g.id,
                name: g.name,
                order: g.order,
                isCustom: g.isCustom
              } as FleetSnapshot['groups'][number]
              if (g.isCustomName) copy.isCustomName = true
              if (g.isSystemDefault) copy.isSystemDefault = true
              return copy
            }),
            autoBannerVisible: false,
            expandedGroupId: this.groupsStore.expandedGroupId,
            ownerAvatarDataUrl: this.ownerAvatarDataUrl,
            theme: this.theme,
            viewMode: this.viewMode
          }
        : {})
    }
    this.orca.panels.post('fleet.patch', patch)
  }

  private startBotsWatcher(): void {
    try {
      if (!fs.existsSync(this.botsRoot)) return
      this.botsWatcher = fs.watch(this.botsRoot, { persistent: false }, () => {
        if (this.botsDirDebounceTimer) clearTimeout(this.botsDirDebounceTimer)
        this.botsDirDebounceTimer = setTimeout(() => {
          this.botsDirDebounceTimer = null
          this.avatarLoader.clear()
          void this.loadLocalBotsAndGroups().then(() => this.syncHostWorkspaces()).then(() => {
            this.markGroupsDirty()
          })
        }, 500)
      })
      this.botsWatcher.on('error', () => {
        // Safe degradation
      })
    } catch {
      this.botsWatcher = null
    }
  }

  handleWalDoorbellEvent(filename: string | null, debounceMs = 400): void {
    if (!filename) return
    const isBotItemsWal = filename === 'bot-items.sqlite-wal' || filename === 'bot-items.sqlite'
    const isOrchWal = filename === 'orchestration.db-wal' || filename === 'orchestration.db'
    if (!isBotItemsWal && !isOrchWal) return

    // Always record dirty generations even when panel is hidden (0 CLI calls while hidden),
    // so reconnecting catches every item/orchestration change immediately.
    if (isBotItemsWal) {
      this.markAllBotItemsStale()
      const fp = this.readBotItemsWalFingerprint()
      if (fp !== null) this.lastBotItemsWalFingerprint = fp
    }
    if (isOrchWal) {
      this.orchDirtyWhileHidden = true
    }

    if (!this.hasActivePanels()) {
      if (isBotItemsWal && this.statusBarEnabled && !this.disposed) {
        this.scheduleHiddenWalRefresh(debounceMs)
      }
      return
    }

    if (isBotItemsWal) {
      this.pendingBotItemsWal = true
    }
    if (isOrchWal) {
      this.pendingOrchWal = true
    }

    if (this.walDebounceTimer) clearTimeout(this.walDebounceTimer)
    this.walDebounceTimer = setTimeout(() => {
      this.walDebounceTimer = null
      const triggerOrch = this.pendingOrchWal
      const triggerBotItems = this.pendingBotItemsWal
      this.pendingOrchWal = false
      this.pendingBotItemsWal = false
      if (!this.hasActivePanels()) return
      if (triggerOrch) {
        this.orchDirtyWhileHidden = false
        this.scheduleWorktreePsRefresh()
      }
      if (triggerBotItems) {
        this.scheduleStaleOpenItemsRefresh({
          includeRecentlyInteracted: true,
          includeIdleWalStale: true,
          respectIdleCooldown: true
        })
      }
    }, debounceMs)
  }

  /**
   * Zero-coupling WAL doorbell: ONLY observes filename notifications for
   * `bot-items.sqlite-wal` and `orchestration.db-wal`. NEVER opens or reads SQLite files.
   * Safely degrades with walWatcherActive = false if directory is missing or fs.watch fails.
   */
  private startWalDoorbellWatcher(): void {
    try {
      if (!fs.existsSync(this.appSupportDir)) {
        this.walWatcherActive = false
        return
      }
      this.walWatcher = fs.watch(this.appSupportDir, { persistent: false }, (_eventType, filename) => {
        this.handleWalDoorbellEvent(filename)
      })
      this.walWatcher.on('error', () => {
        this.walWatcherActive = false
      })
      this.walWatcherActive = true
    } catch {
      this.walWatcher = null
      this.walWatcherActive = false
    }
  }

  private registerEventListeners(): void {
    this.disposables.push(
      this.orca.events.on('agent.status.changed', (ev) => {
        this.handleAgentStatusChanged(ev)
      })
    )
    this.disposables.push(
      this.orca.events.on('workspace.created', () => {
        void this.syncHostWorkspaces().then(() => {
          if (this.hasActivePanels()) this.scheduleWorktreePsRefresh()
        })
      })
    )
    this.disposables.push(
      this.orca.events.on('workspace.removed', (ev) => {
        const normPath = normalizeFsPath(ev.path)
        const touchedOwners = new Set<string>()
        for (const [wkKey, worker] of [...this.workersByKey.entries()]) {
          if (worker.path !== normPath) continue
          this.workersByKey.delete(wkKey)
          if (worker.botName) {
            const ownerId = this.botIdByNameLower.get(worker.botName.toLowerCase())
            if (ownerId) touchedOwners.add(ownerId)
          }
        }
        for (const ownerId of touchedOwners) {
          this.markBotDirty(ownerId)
        }
      })
    )
    this.disposables.push(
      this.orca.events.on('workspace.changed', (ev) => {
        // When the user focuses a Bot's Home workspace directly in Orca, clear its just_finished highlight
        // and mark any unread completion receipts as read (entering 2h cool-gray retention)
        const wsId = ev.context?.workspaceId
        if (wsId && this.botIdByWorkspaceListId.has(wsId)) {
          const botId = this.botIdByWorkspaceListId.get(wsId)!
          const bot = this.botsById.get(botId)
          if (bot) {
            let botChanged = false
            if (bot.justFinishedAt !== null) {
              bot.justFinishedAt = null
              this.pruneDoneWorkersForBot(bot.meta.name)
              this.scheduleJustFinishedExpiry()
              botChanged = true
            }
            if (bot.unread) {
              bot.unread = false
              botChanged = true
            }
            if (botChanged) this.markBotDirty(botId)
            this.markBotCompletionsReadInternal(botId, this.now(), undefined, true)
          }
        }
      })
    )
  }

  private async focusBotHome(botId: string): Promise<FocusResult> {
    const bot = this.botsById.get(botId)
    if (!bot) return { ok: false, method: 'none', error: 'Bot not found' }

    // Clear just_finished state and mark unread receipts read immediately on click
    if (bot.justFinishedAt !== null || bot.unread) {
      bot.justFinishedAt = null
      bot.unread = false
      this.pruneDoneWorkersForBot(bot.meta.name)
      this.scheduleJustFinishedExpiry()
      this.markBotDirty(botId)
    }
    this.markBotCompletionsReadInternal(botId, this.now(), undefined, true)

    // If the Bot itself is actively working/waiting/blocked in a specific Home/Side Chat session,
    // focus that exact chat tab first via `orca bot chats open --focus`, then try the Bot Home
    // chat tab (`orca bot chats open <homeChatId> --focus`), falling back to workspace.open on failure.
    let triedChatId: string | null = null
    if (
      bot.activeChatSessionId &&
      (bot.agentState === 'working' || bot.agentState === 'blocked' || bot.agentState === 'waiting')
    ) {
      triedChatId = bot.activeChatSessionId
      try {
        const opened = await openBotChatFocusLocal(
          this.cliRunner,
          bot.meta.name,
          bot.activeChatSessionId
        )
        if (opened) return { ok: true, method: 'bot.chats.open' }
      } catch (err) {
        this.orca.log(
          `orca-bot-fleet: focusBotHome bot.chats.open fallback (${bot.meta.name}): ${err instanceof Error ? err.message : String(err)}`
        )
      }
    }

    if (
      bot.homeChatId &&
      canonicalBotChatId(bot.homeChatId) !== canonicalBotChatId(triedChatId)
    ) {
      try {
        const opened = await openBotChatFocusLocal(
          this.cliRunner,
          bot.meta.name,
          bot.homeChatId
        )
        if (opened) return { ok: true, method: 'bot.chats.open' }
      } catch (err) {
        this.orca.log(
          `orca-bot-fleet: focusBotHome home chat open fallback (${bot.meta.name}): ${err instanceof Error ? err.message : String(err)}`
        )
      }
    }

    if (!bot.workspaceListId) {
      await this.syncHostWorkspaces()
    }
    if (bot.workspaceListId && this.orca.host.has('workspace.open')) {
      try {
        await this.orca.host.call('workspace.open', { workspaceId: bot.workspaceListId })
        return { ok: true, method: 'workspace.open' }
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err)
        this.orca.log(`orca-bot-fleet: focusBotHome workspace.open failed (${bot.meta.name}): ${msg}`)
        return {
          ok: false,
          method: 'workspace.open',
          error: msg
        }
      }
    }
    return { ok: false, method: 'none', error: 'Bot Home workspace id unavailable' }
  }

  private async focusWorkerChat(botId: string, workerId: string): Promise<FocusResult> {
    const bot = this.botsById.get(botId)
    const worker =
      this.workersByKey.get(workerId) ??
      [...this.workersByKey.values()].find(
        (w) =>
          w.id === workerId ||
          w.dispatchId === workerId ||
          w.sessionId === workerId ||
          w.worktreeId === workerId ||
          w.workspaceListId === workerId
      )
    if (!worker) {
      return { ok: false, method: 'none', error: 'Worker not found' }
    }

    // Ensure workspaceListId and PTY terminalId are freshly hydrated before focusing
    if (!worker.workspaceListId) {
      await this.syncHostWorkspaces()
      const row = this.hostWorkspacesByPath.get(worker.path)
      if (row) worker.workspaceListId = row.id
    }
    if (!worker.terminalId && worker.workspaceListId && this.orca.host.has('agents.list')) {
      await this.hydrateWorkerAgentsMeta(worker)
    }

    // 1. Prefer official terminal.focus (and CLI terminal switch fallback) strictly for real PTY `term_*` handles
    if (isPtyTerminalHandle(worker.terminalId)) {
      if (this.orca.host.has('terminal.focus')) {
        try {
          const res = await this.orca.host.call('terminal.focus', { terminalId: worker.terminalId })
          if (res.focused) return { ok: true, method: 'terminal.focus' }
        } catch (err) {
          this.orca.log(
            `orca-bot-fleet: focusWorkerChat terminal.focus fallback (${worker.name}): ${err instanceof Error ? err.message : String(err)}`
          )
        }
      }
      try {
        const switched = await switchTerminalLocal(this.cliRunner, worker.terminalId)
        if (switched) return { ok: true, method: 'terminal.switch' }
      } catch (err) {
        this.orca.log(
          `orca-bot-fleet: focusWorkerChat terminal.switch fallback (${worker.name}): ${err instanceof Error ? err.message : String(err)}`
        )
      }
    }

    // 2. If the structured worker session lives directly inside its owner Bot's Home workspace,
    // focus that exact chat tab (or the Bot's Home chat tab) via `orca bot chats open --focus`.
    if (bot && normalizeFsPath(worker.path) === normalizeFsPath(bot.meta.path)) {
      let triedHomeTarget: string | null = null
      if (worker.sessionId) {
        triedHomeTarget = worker.sessionId
        try {
          const opened = await openBotChatFocusLocal(this.cliRunner, bot.meta.name, worker.sessionId)
          if (opened) return { ok: true, method: 'bot.chats.open' }
        } catch (err) {
          this.orca.log(
            `orca-bot-fleet: focusWorkerChat bot.chats.open fallback (${worker.name}): ${err instanceof Error ? err.message : String(err)}`
          )
        }
      }
      if (
        bot.homeChatId &&
        canonicalBotChatId(bot.homeChatId) !== canonicalBotChatId(triedHomeTarget)
      ) {
        try {
          const opened = await openBotChatFocusLocal(this.cliRunner, bot.meta.name, bot.homeChatId)
          if (opened) return { ok: true, method: 'bot.chats.open' }
        } catch (err) {
          this.orca.log(
            `orca-bot-fleet: focusWorkerChat home chat open fallback (${worker.name}): ${err instanceof Error ? err.message : String(err)}`
          )
        }
      }
    }

    // 3. Structured chat workers (`structworker_*`, terminalId = null) live inside their child worktree:
    // open it via official `workspace.open` (re-syncing host workspaces once if cached id is stale),
    // then fall back to `orca worktree activate` if `workspace.open` fails or is unavailable.
    let firstError: string | null = null
    if (this.orca.host.has('workspace.open')) {
      const tried = new Set<string>()
      const tryOpenCandidates = async (candidates: Array<string | null | undefined>): Promise<boolean> => {
        for (const workspaceId of candidates) {
          if (!workspaceId || tried.has(workspaceId)) continue
          tried.add(workspaceId)
          try {
            await this.orca.host.call('workspace.open', { workspaceId })
            return true
          } catch (err) {
            if (firstError === null) {
              firstError = err instanceof Error ? err.message : String(err)
            }
          }
        }
        return false
      }

      if (await tryOpenCandidates([worker.workspaceListId, worker.worktreeId])) {
        return { ok: true, method: 'workspace.open' }
      }

      // Refresh host workspace list once in case cached workspaceListId became stale
      await this.syncHostWorkspaces()
      const freshRow = this.hostWorkspacesByPath.get(worker.path)
      if (freshRow && freshRow.id !== worker.workspaceListId) {
        worker.workspaceListId = freshRow.id
      }
      if (await tryOpenCandidates([freshRow?.id, worker.workspaceListId, worker.worktreeId])) {
        return { ok: true, method: 'workspace.open' }
      }
    }

    try {
      const activated = await activateWorktreeLocal(this.cliRunner, {
        worktreeId: worker.worktreeId,
        path: worker.path
      })
      if (activated) return { ok: true, method: 'worktree.activate' }
    } catch (err) {
      if (firstError === null) {
        firstError = err instanceof Error ? err.message : String(err)
      }
    }

    if (firstError !== null) {
      this.orca.log(
        `orca-bot-fleet: focusWorkerChat workspace.open/activate failed (${worker.name}): ${firstError}`
      )
      return {
        ok: false,
        method: 'workspace.open',
        error: firstError
      }
    }

    // Last resort: open owner Bot Home if worker worktree no longer exists
    if (bot) return this.focusBotHome(bot.meta.id)
    return { ok: false, method: 'none', error: 'Worker workspace unavailable' }
  }

  private async focusNeedsYouItem(
    botId: string,
    chatId?: string | null
  ): Promise<FocusResult> {
    const bot = this.botsById.get(botId)
    if (!bot) return { ok: false, method: 'none', error: 'Bot not found' }

    if (chatId) {
      try {
        const opened = await openBotChatFocusLocal(this.cliRunner, bot.meta.name, chatId)
        if (opened) return { ok: true, method: 'bot.chats.open' }
      } catch {
        // Fall back cleanly to Bot Home workspace.open
      }
    }
    return this.focusBotHome(botId)
  }

  private async focusPeerCollab(
    helperBotId: string,
    targetChatId?: string | null,
    topicShort?: string | null
  ): Promise<FocusResult> {
    const helperBot = this.botsById.get(helperBotId)
    if (!helperBot) return { ok: false, method: 'none', error: 'Helper bot not found' }

    // Fast path: 0 extra CLI queries — open targetChatId directly!
    if (targetChatId) {
      try {
        const opened = await openBotChatFocusLocal(this.cliRunner, helperBot.meta.name, targetChatId)
        if (opened) return { ok: true, method: 'bot.chats.open' }
      } catch {
        // Proceed to single on-demand bot chats fallback below
      }
    }

    // On-demand fallback ONLY when targetChatId is missing or direct chats open failed:
    // call `orca bot chats --bot <helper> --all --json` at most ONCE.
    try {
      const chats = await fetchBotChatsLocal(this.cliRunner, helperBot.meta.name)
      const matchedId = matchPeerCollabChatId(chats, targetChatId, topicShort)
      const normMatched = matchedId?.replace(/^chat:/, '') ?? ''
      const normTarget = targetChatId?.replace(/^chat:/, '') ?? ''
      if (matchedId && normMatched !== normTarget) {
        const opened = await openBotChatFocusLocal(this.cliRunner, helperBot.meta.name, matchedId)
        if (opened) return { ok: true, method: 'bot.chats.open' }
      }
    } catch {
      // Fall back safely to Bot Home workspace.open
    }

    return this.focusBotHome(helperBotId)
  }

  private async getBotChats(botId: string, includeClosed = false): Promise<FleetBotChatsResponse> {
    const fetchedAt = this.now()
    const bot = this.botsById.get(botId)
    if (!bot) {
      return {
        ok: false,
        botId,
        openChats: [],
        closedChats: [],
        openTotal: 0,
        closedTotal: 0,
        fetchedAt,
        error: 'Bot not found'
      }
    }

    try {
      const [rawChats, canCloseChats] = await Promise.all([
        fetchBotChatsLocal(this.cliRunner, bot.meta.name, includeClosed),
        detectBotChatsCloseSupport(this.cliRunner).catch(() => false)
      ])
      const liveByChatId = new Map<string, LiveChatStateHint>(bot.liveChatStates)

      const promoteLive = (rawId: string | null | undefined, state: BotChatState) => {
        if (!rawId) return
        const norm = normalizeBotChatOpenTarget(rawId).replace(/^chat:/, '')
        if (!norm) return
        const existing = liveByChatId.get(norm)
        if (!existing || getBotChatStateRank(state) > getBotChatStateRank(existing.state)) {
          liveByChatId.set(norm, { state, updatedAt: fetchedAt })
        }
      }

      for (const item of bot.needsYouItems) {
        promoteLive(item.chatId, 'blocked')
      }
      for (const item of bot.waitingItems) {
        promoteLive(item.chatId, 'waiting')
      }

      const collabChatIds = new Set<string>()
      const collab = this.collabByBotId.get(botId)
      if (collab) {
        for (const edge of collab.allPeerEdges) {
          if (!edge.targetChatId) continue
          const norm = normalizeBotChatOpenTarget(edge.targetChatId).replace(/^chat:/, '')
          if (norm) collabChatIds.add(norm)
        }
      }

      const { openChats, closedChats } = buildBotChatItems({
        chats: rawChats,
        liveByChatId,
        collabChatIds
      })

      const homeChatEntry = rawChats.find((c) => !c.closed && (c.home || Boolean(c.homeOf)))
      if (homeChatEntry?.id) {
        bot.homeChatId = homeChatEntry.id
      }

      if (bot.openChatsCount !== openChats.length) {
        bot.openChatsCount = openChats.length
        this.markBotDirty(botId)
      }

      return {
        ok: true,
        botId,
        canCloseChats,
        openChats,
        closedChats,
        openTotal: openChats.length,
        closedTotal: closedChats.length,
        fetchedAt
      }
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err)
      this.orca.log(`orca-bot-fleet: getBotChats failed (${bot.meta.name}): ${message}`)
      return {
        ok: false,
        botId,
        canCloseChats: false,
        openChats: [],
        closedChats: [],
        openTotal: 0,
        closedTotal: 0,
        fetchedAt,
        error: message
      }
    }
  }

  private async closeBotChats(
    botId: string,
    chatIds: readonly string[],
    includeClosed = false
  ): Promise<FleetCloseBotChatsResponse> {
    const bot = this.botsById.get(botId)
    if (!bot) {
      return {
        ok: false,
        botId,
        closedIds: [],
        refused: [],
        error: 'Bot not found'
      }
    }

    if (this.closingBotChatsInFlight.has(botId)) {
      return {
        ok: false,
        botId,
        closedIds: [],
        refused: [],
        error: 'close_in_progress'
      }
    }

    this.closingBotChatsInFlight.add(botId)
    try {
      const result = await closeBotChatsLocal(this.cliRunner, bot.meta.name, chatIds)
      const categorizedRefused = result.refused.map((r) => ({
        id: r.id,
        reason: r.reason,
        category: classifyBotChatCloseRefusal(r.reason)
      }))

      if (!result.ok) {
        return {
          ok: false,
          botId,
          closedIds: result.closedIds,
          ...(result.tabClosedIds.length > 0 ? { tabClosedIds: result.tabClosedIds } : {}),
          refused: categorizedRefused,
          ...(result.error ? { error: result.error } : {})
        }
      }

      for (const cid of result.closedIds) {
        bot.liveChatStates.delete(cid)
        if (bot.activeChatSessionId === cid) {
          bot.activeChatSessionId = null
        }
      }

      let chats: FleetBotChatsResponse | undefined
      try {
        const refreshed = await this.getBotChats(botId, includeClosed)
        if (refreshed.ok) {
          chats = refreshed
        }
      } catch {
        chats = undefined
      }

      return {
        ok: true,
        botId,
        closedIds: result.closedIds,
        ...(result.tabClosedIds.length > 0 ? { tabClosedIds: result.tabClosedIds } : {}),
        refused: categorizedRefused,
        chats
      }
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err)
      this.orca.log(`orca-bot-fleet: closeBotChats failed (${bot.meta.name}): ${message}`)
      return {
        ok: false,
        botId,
        closedIds: [],
        refused: [],
        error: message
      }
    } finally {
      this.closingBotChatsInFlight.delete(botId)
    }
  }

  private async focusBotChat(
    botId: string,
    chatId: string,
    options?: { focus?: boolean }
  ): Promise<FocusResult> {
    const bot = this.botsById.get(botId)
    if (!bot) return { ok: false, method: 'none', error: 'Bot not found' }

    const target = normalizeBotChatOpenTarget(chatId)
    const bareId = target.replace(/^chat:/, '')
    if (target) {
      try {
        const opened = await openBotChatFocusLocal(this.cliRunner, bot.meta.name, target, options)
        if (opened) {
          const prevLive = bot.liveChatStates.get(bareId)
          if (prevLive?.state === 'unread') {
            bot.liveChatStates.set(bareId, { state: 'idle', updatedAt: this.now() })
          }
          return { ok: true, method: 'bot.chats.open' }
        }
      } catch (err) {
        this.orca.log(
          `orca-bot-fleet: focusBotChat bot.chats.open fallback (${bot.meta.name}): ${err instanceof Error ? err.message : String(err)}`
        )
      }
    }

    if (options?.focus === false) {
      return { ok: false, method: 'bot.chats.open', error: 'Unable to reopen chat in background' }
    }

    if (!bot.workspaceListId) {
      await this.syncHostWorkspaces()
    }
    if (bot.workspaceListId && this.orca.host.has('workspace.open')) {
      try {
        await this.orca.host.call('workspace.open', { workspaceId: bot.workspaceListId })
        return { ok: true, method: 'workspace.open', fallbackToHome: true }
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err)
        this.orca.log(
          `orca-bot-fleet: focusBotChat workspace.open failed (${bot.meta.name}): ${msg}`
        )
        return { ok: false, method: 'workspace.open', error: msg }
      }
    }
    return { ok: false, method: 'none', error: 'Target chat and Bot Home workspace unavailable' }
  }

  private registerRpcHandlers(): void {
    this.disposables.push(
      this.orca.panels.handle('fleet.connect', async (input, ctx) => {
        this.markPanelActive(ctx.panel.id, input?.visible !== false)
        await this.syncHostWorkspaces()
        if (this.hasActivePanels()) {
          this.orchDirtyWhileHidden = false
          if (this.workersByKey.size === 0) {
            await this.refreshWorktreePsOnce()
            if (this.workersByKey.size > 0) {
              await this.hydrateActiveWorkerAgents()
            }
          } else {
            this.scheduleWorktreePsRefresh()
          }
          this.scheduleBotListSync()
          this.probeBotItemsWalFingerprint()
          this.scheduleStaleOpenItemsRefresh({
            includeIdleWalStale: true,
            respectIdleCooldown: false
          })
        }
        return this.buildSnapshot()
      })
    )

    this.disposables.push(
      this.orca.panels.handle('fleet.disconnect', (_input, ctx) => {
        this.markPanelDisconnected(ctx.panel.id)
        return { ok: true as const }
      })
    )

    this.disposables.push(
      this.orca.panels.handle('fleet.ping', (input, ctx) => {
        const wokeFromEmpty = this.markPanelActive(ctx.panel.id, input?.visible !== false)
        if (wokeFromEmpty && this.hasActivePanels()) {
          if (this.orchDirtyWhileHidden) {
            this.orchDirtyWhileHidden = false
            this.scheduleWorktreePsRefresh()
            this.scheduleBotListSync()
          }
          this.probeBotItemsWalFingerprint()
          this.scheduleStaleOpenItemsRefresh({
            includeIdleWalStale: true,
            respectIdleCooldown: false
          })
        }
        if (this.hasActivePanels() && this.latestInboxMessages.length > 0 && this.collabByBotId.size > 0) {
          // Pure in-memory TTL expiry pass (0 CLI calls) so >30m recent satellites & short-debounce asks retire naturally on heartbeat
          const collabTouched = this.recomputeCollabGraph()
          for (const botId of collabTouched) {
            this.markBotDirty(botId)
          }
        }
        return { ok: true as const, activePanels: this.getActivePanelCount() }
      })
    )

    this.disposables.push(
      this.orca.panels.handle('fleet.snapshot', async (input) => {
        if (input?.forceRefresh) {
          await this.loadLocalBotsAndGroups()
          await this.syncHostWorkspaces()
          this.markAllBotItemsStale()
          if (this.hasActivePanels()) {
            await this.refreshWorktreePsOnce()
            this.scheduleBotListSync({ force: true })
            this.scheduleStaleOpenItemsRefresh({
              includeIdleWalStale: true,
              respectIdleCooldown: false
            })
          } else {
            this.recomputeCollabGraph()
          }
        }
        return this.buildSnapshot()
      })
    )

    this.disposables.push(
      this.orca.panels.handle('fleet.avatar', (input): AvatarPayload => {
        const bot = this.botsById.get(input.botId)
        if (!bot) {
          return {
            botId: input.botId,
            avatarKey: null,
            dataUrl: null,
            kind: 'initial',
            initials: 'B',
            bgColor: '#3b82f6'
          }
        }
        return this.avatarLoader.loadAvatar(bot.meta)
      })
    )

    this.disposables.push(
      this.orca.panels.handle('fleet.botDetail', (input): FleetBotDetail =>
        this.buildBotDetail(input.botId)
      )
    )

    this.disposables.push(
      this.orca.panels.handle('fleet.botChats', (input) =>
        this.getBotChats(input.botId, Boolean(input?.includeClosed))
      )
    )

    this.disposables.push(
      this.orca.panels.handle('fleet.focusBotChat', (input) =>
        this.focusBotChat(
          input.botId,
          input.chatId,
          input.focus === undefined ? undefined : { focus: input.focus }
        )
      )
    )

    this.disposables.push(
      this.orca.panels.handle('fleet.closeBotChats', (input) =>
        this.closeBotChats(
          input.botId,
          Array.isArray(input?.chatIds) ? input.chatIds : [],
          Boolean(input?.includeClosed)
        )
      )
    )

    this.disposables.push(
      this.orca.panels.handle('fleet.focusBot', (input) => this.focusBotHome(input.botId))
    )

    this.disposables.push(
      this.orca.panels.handle('fleet.focusPeerCollab', (input) =>
        this.focusPeerCollab(input.helperBotId, input.targetChatId, input.topicShort)
      )
    )

    this.disposables.push(
      this.orca.panels.handle('fleet.focusWorker', (input) =>
        this.focusWorkerChat(input.botId, input.workerId)
      )
    )

    this.disposables.push(
      this.orca.panels.handle('fleet.focusNeedsYou', (input) =>
        this.focusNeedsYouItem(input.botId, input.chatId)
      )
    )

    this.disposables.push(
      this.orca.panels.handle('fleet.moveBot', async (input): Promise<GroupActionResult> => {
        const { nextStore, previousStore, changed } = moveBotToGroup(
          this.groupsStore,
          input.botId,
          input.targetGroupId,
          input.lock ?? true
        )
        if (!changed) {
          return { ok: false, snapshot: this.buildSnapshot(), error: 'Target group not found or unchanged' }
        }
        this.groupsStore = nextStore
        await this.persistGroupsStore()
        this.markGroupsDirty()
        return { ok: true, snapshot: this.buildSnapshot(), undoToken: previousStore }
      })
    )

    this.disposables.push(
      this.orca.panels.handle('fleet.unlockBot', async (input): Promise<GroupActionResult> => {
        const { nextStore, previousStore } = unlockBot(
          this.groupsStore,
          input.botId,
          [...this.botsById.values()].map((b) => b.meta)
        )
        this.groupsStore = nextStore
        await this.persistGroupsStore()
        this.markGroupsDirty()
        return { ok: true, snapshot: this.buildSnapshot(), undoToken: previousStore }
      })
    )

    this.disposables.push(
      this.orca.panels.handle('fleet.createGroup', async (input): Promise<GroupActionResult> => {
        const { nextStore, previousStore, groupId } = createCustomGroup(
          this.groupsStore,
          input.name,
          input.moveBotId
        )
        if (!groupId) {
          return { ok: false, snapshot: this.buildSnapshot(), error: 'Group name cannot be empty' }
        }
        this.groupsStore = nextStore
        await this.persistGroupsStore()
        this.markGroupsDirty()
        return { ok: true, snapshot: this.buildSnapshot(), undoToken: previousStore }
      })
    )

    this.disposables.push(
      this.orca.panels.handle('fleet.renameGroup', async (input): Promise<GroupActionResult> => {
        const { nextStore, previousStore, ok } = renameGroup(
          this.groupsStore,
          input.groupId,
          input.name
        )
        if (!ok) {
          return { ok: false, snapshot: this.buildSnapshot(), error: 'Cannot rename group' }
        }
        this.groupsStore = nextStore
        await this.persistGroupsStore()
        this.markGroupsDirty()
        return { ok: true, snapshot: this.buildSnapshot(), undoToken: previousStore }
      })
    )

    this.disposables.push(
      this.orca.panels.handle('fleet.deleteGroup', async (input): Promise<GroupActionResult> => {
        const { nextStore, previousStore, ok } = deleteGroup(
          this.groupsStore,
          input.groupId,
          [...this.botsById.values()].map((b) => b.meta)
        )
        if (!ok) {
          return { ok: false, snapshot: this.buildSnapshot(), error: 'Cannot delete group' }
        }
        this.groupsStore = nextStore
        await this.persistGroupsStore()
        this.markGroupsDirty()
        return { ok: true, snapshot: this.buildSnapshot(), undoToken: previousStore }
      })
    )

    this.disposables.push(
      this.orca.panels.handle('fleet.recomputeUnlocked', async (): Promise<GroupActionResult> => {
        const { nextStore, previousStore } = recomputeUnlockedBots(
          this.groupsStore,
          [...this.botsById.values()].map((b) => b.meta)
        )
        this.groupsStore = nextStore
        await this.persistGroupsStore()
        this.markGroupsDirty()
        return { ok: true, snapshot: this.buildSnapshot(), undoToken: previousStore }
      })
    )

    this.disposables.push(
      this.orca.panels.handle(
        'fleet.applyGroupSuggestion',
        async (input): Promise<ApplyGroupSuggestionResult> => {
          const liveBots = [...this.botsById.values()].map((b) => b.meta)
          const respectLocked = input?.respectLocked ?? true
          const validated = validateGroupSuggestionEntries(
            input?.groups,
            liveBots,
            this.groupsStore,
            { respectLocked }
          )
          if (!validated.ok) {
            return {
              ok: false,
              snapshot: this.buildSnapshot(),
              error: `Invalid group suggestion: ${validated.errorCode}`,
              errorCode: validated.errorCode
            }
          }
          const { nextStore, previousStore, stats } = applyGroupSuggestion(
            this.groupsStore,
            validated.suggestion,
            liveBots,
            { respectLocked }
          )
          this.groupsStore = nextStore
          await this.persistGroupsStore()
          this.markGroupsDirty()
          return {
            ok: true,
            snapshot: this.buildSnapshot(),
            undoToken: previousStore,
            stats
          }
        }
      )
    )

    this.disposables.push(
      this.orca.panels.handle('fleet.restoreGroupsStore', async (input): Promise<GroupActionResult> => {
        this.groupsStore = reconcileGroupsStore(
          input.store,
          [...this.botsById.values()].map((b) => b.meta)
        )
        await this.persistGroupsStore()
        this.markGroupsDirty()
        return { ok: true, snapshot: this.buildSnapshot() }
      })
    )

    this.disposables.push(
      this.orca.panels.handle('fleet.dismissAutoBanner', async (): Promise<GroupActionResult> => {
        this.groupsStore = { ...this.groupsStore, autoBannerDismissed: true }
        await this.persistGroupsStore()
        this.markGroupsDirty()
        return { ok: true, snapshot: this.buildSnapshot() }
      })
    )

    this.disposables.push(
      this.orca.panels.handle('fleet.setExpandedGroup', async (input) => {
        this.groupsStore = { ...this.groupsStore, expandedGroupId: input.groupId }
        await this.persistGroupsStore()
        this.markGroupsDirty()
        return { ok: true as const }
      })
    )

    this.disposables.push(
      this.orca.panels.handle('fleet.setOwnerAvatar', async (input) => {
        if (input?.dataUrl === null) {
          try {
            await this.orca.storage.delete(OWNER_AVATAR_STORAGE_KEY)
          } catch (err) {
            this.orca.log(
              `orca-bot-fleet: failed to clear owner avatar: ${err instanceof Error ? err.message : String(err)}`
            )
            return {
              ok: false,
              ownerAvatarDataUrl: this.ownerAvatarDataUrl,
              error: err instanceof Error ? err.message : String(err)
            }
          }
          this.ownerAvatarDataUrl = null
          this.markGroupsDirty()
          return { ok: true, ownerAvatarDataUrl: null }
        }
        const validated = validateOwnerAvatarDataUrl(input?.dataUrl)
        if (!validated) {
          return {
            ok: false,
            ownerAvatarDataUrl: this.ownerAvatarDataUrl,
            error: 'Invalid or oversized owner avatar (max 64 KiB PNG/JPEG/WebP)'
          }
        }
        try {
          await this.orca.storage.set(OWNER_AVATAR_STORAGE_KEY, validated)
        } catch (err) {
          this.orca.log(
            `orca-bot-fleet: failed to persist owner avatar: ${err instanceof Error ? err.message : String(err)}`
          )
          return {
            ok: false,
            ownerAvatarDataUrl: this.ownerAvatarDataUrl,
            error: err instanceof Error ? err.message : String(err)
          }
        }
        this.ownerAvatarDataUrl = validated
        this.markGroupsDirty()
        return { ok: true, ownerAvatarDataUrl: validated }
      })
    )

    this.disposables.push(
      this.orca.panels.handle('fleet.setTheme', async (input) => {
        const validated = validateFleetTheme(input?.theme)
        try {
          await this.orca.storage.set(THEME_STORAGE_KEY, validated)
        } catch (err) {
          this.orca.log(
            `orca-bot-fleet: failed to persist theme: ${err instanceof Error ? err.message : String(err)}`
          )
          return {
            ok: false,
            theme: this.theme,
            error: err instanceof Error ? err.message : String(err)
          }
        }
        this.theme = validated
        this.markGroupsDirty()
        return { ok: true, theme: validated }
      })
    )

    this.disposables.push(
      this.orca.panels.handle('fleet.setViewMode', () => ({
        ok: true,
        viewMode: this.viewMode
      }))
    )

    this.disposables.push(
      this.orca.panels.handle('fleet.getFlowSplitRatio', () => ({
        ok: true as const,
        ratio: this.flowSplitRatio
      }))
    )

    this.disposables.push(
      this.orca.panels.handle('fleet.setFlowSplitRatio', async (input) => {
        const clamped = clampFlowSplitRatio((input as { ratio?: unknown } | undefined)?.ratio)
        try {
          await this.orca.storage.set(FLOW_SPLIT_RATIO_STORAGE_KEY, clamped)
        } catch (err) {
          this.orca.log(
            `orca-bot-fleet: failed to persist flowSplitRatio: ${err instanceof Error ? err.message : String(err)}`
          )
          return {
            ok: false,
            ratio: this.flowSplitRatio,
            error: err instanceof Error ? err.message : String(err)
          }
        }
        this.flowSplitRatio = clamped
        return { ok: true, ratio: clamped }
      })
    )

    this.disposables.push(
      this.orca.panels.handle('fleet.markCompletionRead', (input) =>
        this.markCompletionRead(input ?? {})
      )
    )

    this.disposables.push(
      this.orca.panels.handle('fleet.markAllCompletionsRead', () =>
        this.markAllCompletionsRead()
      )
    )

    this.disposables.push(
      this.orca.panels.handle('fleet.dismissCompletion', (input) =>
        this.dismissCompletion(input.id)
      )
    )

    this.disposables.push(
      this.orca.panels.handle('fleet.clearCompletions', () => this.clearCompletions())
    )

    this.disposables.push(
      this.orca.panels.handle('fleet.restoreCompletionsStore', (input) =>
        this.restoreCompletionsStore(input.store)
      )
    )

    this.disposables.push(
      this.orca.panels.handle('fleet.focusCompletion', (input) => this.focusCompletion(input.id))
    )

    this.disposables.push(
      this.orca.panels.handle('fleet.kanbanData', (input) => this.getKanbanData(input))
    )

    this.disposables.push(
      this.orca.panels.handle('fleet.botDoneHistory', (input) => this.getBotDoneHistory(input))
    )

    this.disposables.push(
      this.orca.panels.handle('fleet.itemDetail', (input) => this.getItemDetail(input))
    )

    this.disposables.push(
      this.orca.panels.handle('fleet.replyNeedsYou', (input) => this.replyNeedsYou(input))
    )

    this.disposables.push(
      this.orca.panels.handle('fleet.stateHistory', () => this.stateTransitionTracker.getHistory())
    )
  }

  private clearHiddenTimers(): void {
    if (this.hiddenEventDebounceTimer) {
      clearTimeout(this.hiddenEventDebounceTimer)
      this.hiddenEventDebounceTimer = null
    }
    if (this.hiddenWalDebounceTimer) {
      clearTimeout(this.hiddenWalDebounceTimer)
      this.hiddenWalDebounceTimer = null
    }
    if (this.hiddenWalCooldownTimer) {
      clearTimeout(this.hiddenWalCooldownTimer)
      this.hiddenWalCooldownTimer = null
    }
  }

  private computeCurrentStatusBarView(): StatusBarView {
    const nowTs = this.now()
    const prunedStore = pruneAndBoundCompletionsStore(this.completionsStore, nowTs)
    const unreadByBot = new Map<string, number>()
    let totalUnreadCompletions = 0
    for (const item of prunedStore.items) {
      if (item.readAt === null) {
        totalUnreadCompletions += 1
        unreadByBot.set(item.botId, (unreadByBot.get(item.botId) ?? 0) + 1)
      }
    }

    const botInputs: StatusBarBotInput[] = []
    for (const bot of this.botsById.values()) {
      const workers = this.getWorkersForBot(bot.meta.name)
      const collab = this.collabByBotId.get(bot.meta.id)
      const derived = deriveBotState(bot, workers, collab)
      botInputs.push({
        id: bot.meta.id,
        name: bot.meta.name,
        state: derived.state,
        needsYouCount: derived.needsYouCount,
        needsYouItems: bot.needsYouItems.map((item) => ({
          uid: item.uid,
          chatId: item.chatId,
          title: item.title
        })),
        runningWorkerCount: derived.runningWorkerCount,
        waitingCount: bot.waitingItems.length + (collab?.outboundPendingCount ?? 0),
        unreadCompletionCount: unreadByBot.get(bot.meta.id) ?? 0,
        lastActivityAt: bot.lastActivityAt,
        paused: bot.paused
      })
    }

    return computeStatusBarView({
      bots: this.statusBarSyncState === 'syncing' ? [] : botInputs,
      syncState: this.statusBarSyncState,
      syncElapsedMs: Math.max(0, nowTs - this.statusBarSyncStartedAt),
      locale: this.statusBarLocale,
      canOpenPanel: this.statusBarCanOpenPanel,
      unreadCompletionsCount: totalUnreadCompletions
    })
  }

  private scheduleStatusBarUpdate(): void {
    if (!this.statusBarEnabled || this.disposed) return
    if (this.statusBarMicrotaskQueued) return
    this.statusBarMicrotaskQueued = true
    queueMicrotask(() => {
      this.statusBarMicrotaskQueued = false
      if (!this.statusBarEnabled || this.disposed) return
      void this.flushStatusBarUpdateNow()
    })
  }

  private async flushStatusBarUpdateNow(): Promise<void> {
    if (!this.statusBarEnabled || this.disposed) return
    if (!this.orca.host.has('statusBar.update')) {
      this.statusBarEnabled = false
      return
    }
    if (this.statusBarUpdateInFlight) {
      this.statusBarUpdateDirty = true
      return
    }

    const view = this.computeCurrentStatusBarView()
    const payload = view.payload
    if (isSameStatusBarPayload(this.lastStatusBarPayload, payload)) {
      return
    }

    // Once P8b (Syncing) has actually appeared, enforce a minimum dwell window (>=350ms)
    // before transitioning to non-urgent states so slow cold starts never flicker for a single frame.
    // Urgent states (P0/P1/P2) always preempt immediately with zero delay.
    if (this.statusBarSyncingShownAt !== null && view.priority !== 'P8b') {
      if (STATUS_BAR_URGENT_PRIORITIES.has(view.priority)) {
        this.statusBarSyncingShownAt = null
        if (this.statusBarDwellTimer) {
          clearTimeout(this.statusBarDwellTimer)
          this.statusBarDwellTimer = null
        }
      } else {
        const elapsed = this.now() - this.statusBarSyncingShownAt
        if (elapsed >= 0 && elapsed < STATUS_BAR_SYNCING_MIN_DWELL_MS) {
          const remaining = STATUS_BAR_SYNCING_MIN_DWELL_MS - elapsed
          if (!this.statusBarDwellTimer) {
            this.statusBarDwellTimer = setTimeout(() => {
              this.statusBarDwellTimer = null
              this.statusBarSyncingShownAt = null
              this.scheduleStatusBarUpdate()
            }, remaining)
          }
          return
        }
        this.statusBarSyncingShownAt = null
        if (this.statusBarDwellTimer) {
          clearTimeout(this.statusBarDwellTimer)
          this.statusBarDwellTimer = null
        }
      }
    }

    this.statusBarUpdateInFlight = true
    this.statusBarUpdateDirty = false
    try {
      await this.orca.host.call('statusBar.update', payload)
      this.lastStatusBarPayload = payload
      if (view.priority === 'P8b') {
        this.statusBarSyncingShownAt = this.now()
      }
    } catch (err) {
      const code = (err as { code?: string } | null)?.code
      if (typeof code === 'string' && STATUS_BAR_FATAL_ERROR_CODES.has(code)) {
        this.statusBarEnabled = false
        if (this.statusBarDwellTimer) {
          clearTimeout(this.statusBarDwellTimer)
          this.statusBarDwellTimer = null
        }
        this.clearHiddenTimers()
        this.hiddenPendingBotIds.clear()
        this.hiddenWalPending = false
      }
      this.orca.log(
        `orca-bot-fleet: statusBar.update failed${code ? ` (${code})` : ''}: ${err instanceof Error ? err.message : String(err)}`
      )
    } finally {
      this.statusBarUpdateInFlight = false
      if (this.statusBarUpdateDirty && this.statusBarEnabled && !this.disposed) {
        this.statusBarUpdateDirty = false
        void this.flushStatusBarUpdateNow()
      }
    }
  }

  private scheduleHiddenBotRefresh(botId: string): void {
    if (this.hasActivePanels() || !this.statusBarEnabled || this.disposed) return
    if (this.now() < this.hiddenCliBackoffUntil) return
    this.hiddenPendingBotIds.add(botId)
    if (this.hiddenEventDebounceTimer) clearTimeout(this.hiddenEventDebounceTimer)
    this.hiddenEventDebounceTimer = setTimeout(() => {
      this.hiddenEventDebounceTimer = null
      if (this.hasActivePanels() || !this.statusBarEnabled || this.disposed) {
        this.hiddenPendingBotIds.clear()
        return
      }
      const ids = [...this.hiddenPendingBotIds]
      this.hiddenPendingBotIds.clear()
      for (const id of ids) {
        this.enqueueHiddenBotOpenItems(id)
      }
    }, HIDDEN_EVENT_DEBOUNCE_MS)
  }

  private scheduleHiddenWalRefresh(debounceMs = HIDDEN_WAL_DEBOUNCE_MS): void {
    if (this.hasActivePanels() || !this.statusBarEnabled || this.disposed) return
    this.hiddenWalPending = true
    if (this.hiddenWalDebounceTimer) clearTimeout(this.hiddenWalDebounceTimer)
    const delayMs = Math.max(HIDDEN_WAL_DEBOUNCE_MS, debounceMs)
    this.hiddenWalDebounceTimer = setTimeout(() => {
      this.hiddenWalDebounceTimer = null
      if (this.hasActivePanels() || !this.statusBarEnabled || this.disposed) {
        this.hiddenWalPending = false
        return
      }
      const nowTs = this.now()
      if (nowTs < this.hiddenCliBackoffUntil) {
        this.hiddenWalPending = false
        return
      }
      if (this.lastHiddenWalSweepAt > 0) {
        const elapsed = nowTs - this.lastHiddenWalSweepAt
        if (elapsed >= 0 && elapsed < HIDDEN_WAL_COOLDOWN_MS) {
          if (!this.hiddenWalCooldownTimer) {
            const remaining = Math.max(10, HIDDEN_WAL_COOLDOWN_MS - elapsed)
            this.hiddenWalCooldownTimer = setTimeout(() => {
              this.hiddenWalCooldownTimer = null
              if (!this.hiddenWalPending) return
              this.runHiddenWalPrioritySweep()
            }, remaining)
          }
          return
        }
      }
      this.runHiddenWalPrioritySweep()
    }, delayMs)
  }

  private runHiddenWalPrioritySweep(): void {
    this.hiddenWalPending = false
    if (this.hasActivePanels() || !this.statusBarEnabled || this.disposed) return
    const nowTs = this.now()
    if (nowTs < this.hiddenCliBackoffUntil) return
    this.lastHiddenWalSweepAt = nowTs

    const candidates: Array<{ id: string; tier: number; lastActivityAt: number }> = []
    for (const bot of this.botsById.values()) {
      const derived = deriveBotState(
        bot,
        this.getWorkersForBot(bot.meta.name),
        this.collabByBotId.get(bot.meta.id)
      )
      const hasDirectDirty = bot.itemsDirtySeq > 0 && bot.itemsDirtySeq > bot.syncedItemsSeq
      const hasRecentFastEvent =
        bot.lastFastEventTs > 0 && nowTs - bot.lastFastEventTs < 180_000

      let tier = 99
      if (bot.needsYouItems.length > 0) {
        tier = 0
      } else if (hasDirectDirty) {
        tier = 1
      } else if (derived.state !== 'idle' || bot.unread || hasRecentFastEvent) {
        tier = 2
      }
      if (tier < 99) {
        candidates.push({ id: bot.meta.id, tier, lastActivityAt: bot.lastActivityAt })
      }
    }

    candidates.sort(
      (a, b) => a.tier - b.tier || b.lastActivityAt - a.lastActivityAt || a.id.localeCompare(b.id)
    )

    let targetIds = candidates.slice(0, HIDDEN_WAL_MAX_TARGETS).map((c) => c.id)
    if (targetIds.length === 0 && this.botsById.size > 0) {
      const fallbackCap = this.botsById.size > 1 ? Math.min(2, this.botsById.size - 1) : 1
      targetIds = [...this.botsById.values()]
        .sort((a, b) => b.lastActivityAt - a.lastActivityAt || a.meta.id.localeCompare(b.meta.id))
        .slice(0, fallbackCap)
        .map((b) => b.meta.id)
    }

    for (const id of targetIds) {
      this.enqueueHiddenBotOpenItems(id)
    }
  }

  private enqueueHiddenBotOpenItems(botId: string): void {
    if (this.hasActivePanels() || !this.statusBarEnabled || this.disposed) return
    if (!this.botsById.has(botId)) return
    this.hiddenCliRunner.scheduleLane(`hidden-open-items:${botId}`, async () => {
      if (this.hasActivePanels() || !this.statusBarEnabled || this.disposed) return
      if (this.now() < this.hiddenCliBackoffUntil) return
      const currentBot = this.botsById.get(botId)
      if (!currentBot) return
      const cliStartedAt = this.now()
      const fetchSeq = this.itemsDirtySeq
      try {
        const parsed = await fetchBotOpenItemsLocal(this.hiddenCliRunner, currentBot.meta.name)
        this.hiddenCliFailureCount = 0
        this.hiddenCliBackoffUntil = 0
        this.cliUnavailable = false
        this.applyOpenItems(botId, parsed, cliStartedAt, fetchSeq)
      } catch {
        this.hiddenCliFailureCount += 1
        const stepIdx = Math.min(
          this.hiddenCliFailureCount - 1,
          HIDDEN_CLI_BACKOFF_STEPS_MS.length - 1
        )
        this.hiddenCliBackoffUntil = this.now() + HIDDEN_CLI_BACKOFF_STEPS_MS[stepIdx]
      }
    })
  }

  private registerCommandHandlers(): void {
    if (!this.orca.commands?.register) return
    this.disposables.push(
      this.orca.commands.register(STATUS_BAR_COMMAND_ID, () => this.handleStatusBarClick())
    )
  }

  private async tryOpenPluginPanel(): Promise<OpenPluginPanelResult> {
    if (this.openPluginPanelFn) {
      return await this.openPluginPanelFn()
    }
    if (!this.cachedPluginKey) {
      this.cachedPluginKey = await resolvePluginKeyLocal(this.cliRunner, 'bot-fleet')
      if (!this.cachedPluginKey) {
        return {
          ok: false,
          errorCode: 'plugin_not_found',
          error: 'Unable to resolve Bot Fleet pluginKey'
        }
      }
    }
    return await openPluginPanelLocal(this.cliRunner, {
      pluginKey: this.cachedPluginKey,
      panelId: 'fleet'
    })
  }

  private findTopRunningBotId(): string | null {
    const running: Array<{ id: string; lastActivityAt: number }> = []
    for (const bot of this.botsById.values()) {
      const derived = deriveBotState(
        bot,
        this.getWorkersForBot(bot.meta.name),
        this.collabByBotId.get(bot.meta.id)
      )
      if (derived.state === 'running' || derived.state === 'running_needs_you') {
        running.push({ id: bot.meta.id, lastActivityAt: bot.lastActivityAt })
      }
    }
    if (running.length === 0) return null
    running.sort((a, b) => b.lastActivityAt - a.lastActivityAt || a.id.localeCompare(b.id))
    return running[0].id
  }

  private async handleStatusBarClick(): Promise<string | undefined> {
    if (this.disposed) return undefined
    const view = this.computeCurrentStatusBarView()

    // P0: Sync failure -> trigger resync
    if (view.priority === 'P0') {
      await this.syncHostWorkspaces()
      await this.flushStatusBarUpdateNow()
      if (this.statusBarSyncState === 'error') {
        return this.computeCurrentStatusBarView().summaryLine
      }
      return undefined
    }

    // P1: Needs you > 0 -> jump directly to most urgent needs-you chat (never open panel / toggle sidebar)
    if (view.clickTarget.kind === 'focus-needs-you') {
      await this.focusNeedsYouItem(view.clickTarget.botId, view.clickTarget.chatId)
      return undefined
    }

    // needsYou === 0 -> attempt idempotent panel open via official CLI
    const openRes = await this.tryOpenPluginPanel()
    if (openRes.ok) {
      if (this.statusBarCanOpenPanel !== true) {
        this.statusBarCanOpenPanel = true
        this.scheduleStatusBarUpdate()
      }
      return undefined
    }

    if (this.statusBarCanOpenPanel !== false) {
      this.statusBarCanOpenPanel = false
      this.scheduleStatusBarUpdate()
    }

    // Panel open failed: degrade to top running bot if any, else return honest single-line summary
    const topRunningId = this.findTopRunningBotId()
    if (topRunningId) {
      await this.focusBotHome(topRunningId)
      return undefined
    }

    return view.summaryLine
  }
}

let activeEngine: FleetEngine | null = null

export default async function activate(orca: OrcaWorkerApi): Promise<void> {
  if (activeEngine) {
    activeEngine.dispose()
    activeEngine = null
  }
  const engine = new FleetEngine(orca)
  activeEngine = engine
  await engine.start()
}

export function deactivate(): void {
  activeEngine?.dispose()
  activeEngine = null
}
