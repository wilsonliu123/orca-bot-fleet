import { execFile } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import { posix, win32 } from 'node:path'
import {
  BOT_CHAT_BATCH_CLOSE_CAP,
  normalizeBotChatCloseId,
  normalizeBotChatOpenTarget
} from './bot-chats.ts'
import { normalizeChatSessionId } from './needs-you-reply.ts'
import {
  type ParsedBotChatEntry,
  type ParsedInboxMessage,
  parseBotChatsPayload,
  parseOrchestrationInboxPayload
} from './collab.ts'
import { sanitizeCompletionSummary } from './completions.ts'
import { extractCanonicalOriginChatId } from './collab.ts'
import {
  type BotItemStatus,
  type FleetAutomationItem,
  type FleetAutomationKind,
  type FleetAutomationStatus,
  type FleetBotItem,
  type FleetItemWaitInfo,
  type FleetKanbanDoneItem,
  type FleetNeedsYouItem,
  type WorkerPrLink,
  type WorkerRunState,
  isSafeExternalUrl,
  normalizeFsPath
} from './protocol.ts'

export const OPEN_ITEM_STATUSES_ARG = 'needs-you,waiting,planned,in-progress'

const MAC_ORCA_BIN = '/Applications/Orca.app/Contents/Resources/bin/orca'

export const DEFAULT_MAX_CONCURRENCY = 3
export const DEFAULT_CLI_TIMEOUT_MS = 4_000
export const BOT_CHAT_CLOSE_TIMEOUT_MS = 10_000
export const AGENT_SEND_TIMEOUT_MS = 10_000

export interface CliExecJsonOptions {
  allowNonZeroJson?: boolean
}

export type CliExecJsonFn = (
  args: readonly string[],
  signal: AbortSignal,
  timeoutMs: number,
  options?: CliExecJsonOptions
) => Promise<unknown>

function buildOrcaCliEnv(): Record<string, string | undefined> {
  if (process.platform !== 'win32') return process.env
  const hasUserDataPath = Boolean(process.env.ORCA_USER_DATA_PATH?.trim())
  const hasAppData = Object.entries(process.env).some(
    ([key, value]) => key.toUpperCase() === 'APPDATA' && Boolean(value?.trim())
  )
  if (hasUserDataPath || hasAppData) return process.env
  const home = os.homedir().trim() || process.env.USERPROFILE?.trim() || process.env.HOME?.trim()
  if (!home) return process.env
  return { ...process.env, APPDATA: win32.join(home, 'AppData', 'Roaming') }
}

export function resolveWin32OrcaResourcesDir(execPath: string): string {
  const trimmed = execPath.trim()
  if (!trimmed) return ''
  const normalized = win32.normalize(trimmed)
  const dir = win32.dirname(normalized)
  const match = dir.match(/^(.*\\resources)(?:\\runtime(?:\\.*)?$|$)/i)
  if (match) return match[1]
  return win32.join(dir, 'resources')
}

export function resolveOrcaExecutable(
  override = process.env.ORCA_BIN?.trim() || process.env.ORCA_CLI_COMMAND?.trim(),
  platform = process.platform,
  execPath = process.execPath
): string {
  if (override?.trim()) return override.trim()
  if (platform === 'win32') {
    const resourcesDir = resolveWin32OrcaResourcesDir(execPath)
    return resourcesDir ? win32.join(resourcesDir, 'bin', 'orca.exe') : 'orca.exe'
  }
  return 'orca'
}

const MAX_ANCESTOR_SEARCH_DEPTH = 4
const LINUX_FORBIDDEN_ORCA_BINS = new Set(['/usr/bin/orca', '/bin/orca'])

function getEnvCaseInsensitive(env: Record<string, string | undefined>, name: string): string {
  const direct = env[name]?.trim()
  if (direct) return direct
  const upper = name.toUpperCase()
  for (const [key, value] of Object.entries(env)) {
    if (key.toUpperCase() === upper && value?.trim()) {
      return value.trim()
    }
  }
  return ''
}

export function getOrcaExecutableFallbackCandidates(options?: {
  primary?: string
  platform?: string
  execPath?: string
  env?: Record<string, string | undefined>
  resourcesPath?: string
}): string[] {
  const env = options?.env ?? process.env
  if (env.ORCA_BIN?.trim()) return []

  const platform = options?.platform ?? process.platform
  const execPath = options?.execPath ?? process.execPath
  const resourcesPath =
    options?.resourcesPath ?? (process as { resourcesPath?: string }).resourcesPath
  const primary = options?.primary?.trim() ?? ''

  const candidates: string[] = []
  const seen = new Set<string>()
  const normalizeKey = (value: string): string =>
    platform === 'win32' ? win32.normalize(value).toLowerCase() : posix.normalize(value)

  if (primary) {
    seen.add(normalizeKey(primary))
  }

  const addCandidate = (raw: string | undefined): void => {
    const trimmed = raw?.trim()
    if (!trimmed) return
    const normalized = platform === 'win32' ? win32.normalize(trimmed) : posix.normalize(trimmed)
    const key = normalizeKey(normalized)
    if (seen.has(key)) return
    seen.add(key)
    candidates.push(normalized)
  }

  addCandidate(env.ORCA_CLI_COMMAND)

  if (platform === 'win32') {
    const cliBinDir = env.ORCA_CLI_BIN_DIR?.trim()
    if (cliBinDir) addCandidate(win32.join(cliBinDir, 'orca.exe'))

    if (resourcesPath?.trim()) {
      addCandidate(win32.join(resourcesPath.trim(), 'bin', 'orca.exe'))
    }

    if (execPath.trim()) {
      let current = win32.dirname(win32.normalize(execPath.trim()))
      for (let depth = 0; depth <= MAX_ANCESTOR_SEARCH_DEPTH; depth += 1) {
        addCandidate(win32.join(current, 'bin', 'orca.exe'))
        addCandidate(win32.join(current, 'resources', 'bin', 'orca.exe'))
        const parent = win32.dirname(current)
        if (!parent || parent === current) break
        current = parent
      }
    }

    const localAppData = getEnvCaseInsensitive(env, 'LOCALAPPDATA')
    if (localAppData) {
      addCandidate(win32.join(localAppData, 'Programs', 'orca', 'resources', 'bin', 'orca.exe'))
    }

    const programFiles = getEnvCaseInsensitive(env, 'ProgramFiles')
    if (programFiles) {
      addCandidate(win32.join(programFiles, 'orca', 'resources', 'bin', 'orca.exe'))
    }
    return candidates
  }

  if (platform === 'darwin') {
    if (execPath.trim()) {
      let current = posix.dirname(posix.normalize(execPath.trim()))
      while (current) {
        if (posix.basename(current) === 'Contents') {
          addCandidate(posix.join(current, 'Resources', 'bin', 'orca'))
        }
        const parent = posix.dirname(current)
        if (!parent || parent === current) break
        current = parent
      }
    }
    addCandidate(MAC_ORCA_BIN)
    return candidates
  }

  if (platform === 'linux') {
    if (execPath.trim()) {
      let current = posix.dirname(posix.normalize(execPath.trim()))
      for (let depth = 0; depth <= MAX_ANCESTOR_SEARCH_DEPTH; depth += 1) {
        const directBin = posix.join(current, 'bin', 'orca')
        if (!LINUX_FORBIDDEN_ORCA_BINS.has(posix.normalize(directBin))) {
          addCandidate(directBin)
        }
        const resourcesBin = posix.join(current, 'resources', 'bin', 'orca')
        if (!LINUX_FORBIDDEN_ORCA_BINS.has(posix.normalize(resourcesBin))) {
          addCandidate(resourcesBin)
        }
        const parent = posix.dirname(current)
        if (!parent || parent === current) break
        current = parent
      }
    }
    return candidates
  }

  return candidates
}

function isFatalCliProcessError(err: unknown, signal: AbortSignal): boolean {
  if (signal.aborted) return true
  if (!err || typeof err !== 'object') return false
  const rec = err as { killed?: boolean; code?: string | number; name?: string }
  if (rec.killed) return true
  if (rec.name === 'AbortError') return true
  if (
    rec.code === 'ENOENT' ||
    rec.code === 'EACCES' ||
    rec.code === 'ETIMEDOUT' ||
    rec.code === 'ABORT_ERR'
  ) {
    return true
  }
  return false
}

function tryParseNonZeroCliJson(stdout: string): Record<string, unknown> | null {
  const trimmed = typeof stdout === 'string' ? stdout.trim() : ''
  if (!trimmed) return null
  try {
    const parsed = JSON.parse(trimmed) as unknown
    if (
      parsed &&
      typeof parsed === 'object' &&
      !Array.isArray(parsed) &&
      typeof (parsed as Record<string, unknown>).ok === 'boolean'
    ) {
      return parsed as Record<string, unknown>
    }
  } catch {
    // Non-JSON stdout falls back to rejecting with original process error
  }
  return null
}

function execFileJsonOnce(
  bin: string,
  args: readonly string[],
  signal: AbortSignal,
  timeoutMs: number,
  options?: CliExecJsonOptions
): Promise<unknown> {
  return new Promise((resolve, reject) => {
    execFile(
      bin,
      args,
      {
        timeout: timeoutMs,
        maxBuffer: 8 * 1024 * 1024,
        signal,
        killSignal: 'SIGTERM',
        env: buildOrcaCliEnv()
      },
      (err, stdout) => {
        if (err) {
          if (options?.allowNonZeroJson && !isFatalCliProcessError(err, signal)) {
            const parsed = tryParseNonZeroCliJson(stdout)
            if (parsed !== null) {
              resolve(parsed)
              return
            }
          }
          reject(err)
          return
        }
        try {
          resolve(JSON.parse(stdout))
        } catch (parseErr) {
          reject(
            new Error(
              `Invalid JSON from Orca CLI: ${parseErr instanceof Error ? parseErr.message : String(parseErr)}`
            )
          )
        }
      }
    )
  })
}

export interface ExecOrcaRuntimeDeps {
  platform?: string
  execPath?: string
  env?: Record<string, string | undefined>
  resourcesPath?: string
  existsSync?: (target: string) => boolean
  execFileJson?: (
    bin: string,
    args: readonly string[],
    signal: AbortSignal,
    timeoutMs: number,
    options?: CliExecJsonOptions
  ) => Promise<unknown>
}

export async function defaultExecOrcaJson(
  args: readonly string[],
  signal: AbortSignal,
  timeoutMs: number,
  options?: CliExecJsonOptions,
  runtimeDeps?: ExecOrcaRuntimeDeps
): Promise<unknown> {
  const env = runtimeDeps?.env ?? process.env
  const platform = runtimeDeps?.platform ?? process.platform
  const execPath = runtimeDeps?.execPath ?? process.execPath
  const resourcesPath =
    runtimeDeps?.resourcesPath ?? (process as { resourcesPath?: string }).resourcesPath
  const existsSync = runtimeDeps?.existsSync ?? fs.existsSync
  const execFileJson = runtimeDeps?.execFileJson ?? execFileJsonOnce

  const primary = resolveOrcaExecutable(
    env.ORCA_BIN?.trim() || env.ORCA_CLI_COMMAND?.trim() || '',
    platform,
    execPath
  )
  try {
    return await execFileJson(primary, args, signal, timeoutMs, options)
  } catch (err) {
    const code = (err as { code?: string } | null)?.code
    if (code === 'ENOENT' && !env.ORCA_BIN?.trim()) {
      const candidates = getOrcaExecutableFallbackCandidates({
        primary,
        platform,
        execPath,
        env,
        resourcesPath
      })
      const fallback = candidates.find((candidate) => existsSync(candidate))
      if (fallback) {
        return await execFileJson(fallback, args, signal, timeoutMs, options)
      }
    }
    throw err
  }
}

interface LaneState {
  inFlight: boolean
  pendingDirty: boolean
}

export class BoundedCliRunner {
  private readonly execFn: CliExecJsonFn
  private readonly maxConcurrency: number
  private readonly defaultTimeoutMs: number
  private activeCount = 0
  private peakConcurrency = 0
  private totalCalls = 0
  private readonly waiters: Array<() => void> = []
  private readonly lanes = new Map<string, LaneState>()
  private readonly activeControllers = new Set<AbortController>()
  private disposed = false

  constructor(options?: {
    execFn?: CliExecJsonFn
    maxConcurrency?: number
    timeoutMs?: number
  }) {
    this.execFn = options?.execFn ?? defaultExecOrcaJson
    this.maxConcurrency = Math.max(1, Math.min(3, options?.maxConcurrency ?? DEFAULT_MAX_CONCURRENCY))
    this.defaultTimeoutMs = options?.timeoutMs ?? DEFAULT_CLI_TIMEOUT_MS
  }

  getStats(): { activeCount: number; peakConcurrency: number; totalCalls: number } {
    return {
      activeCount: this.activeCount,
      peakConcurrency: this.peakConcurrency,
      totalCalls: this.totalCalls
    }
  }

  dispose(): void {
    this.disposed = true
    for (const ctrl of this.activeControllers) {
      ctrl.abort()
    }
    this.activeControllers.clear()
    this.lanes.clear()
    while (this.waiters.length > 0) {
      const wake = this.waiters.shift()
      wake?.()
    }
  }

  private async acquire(): Promise<boolean> {
    while (!this.disposed && this.activeCount >= this.maxConcurrency) {
      await new Promise<void>((resolve) => {
        this.waiters.push(resolve)
      })
    }
    if (this.disposed) return false
    this.activeCount += 1
    if (this.activeCount > this.peakConcurrency) this.peakConcurrency = this.activeCount
    return true
  }

  private release(): void {
    this.activeCount = Math.max(0, this.activeCount - 1)
    const next = this.waiters.shift()
    next?.()
  }

  async runJson(
    args: readonly string[],
    timeoutMs = this.defaultTimeoutMs,
    options?: CliExecJsonOptions
  ): Promise<unknown> {
    if (this.disposed) throw new Error('CLI runner disposed')
    const acquired = await this.acquire()
    if (!acquired) throw new Error('CLI runner disposed')

    const controller = new AbortController()
    this.activeControllers.add(controller)
    const timer = setTimeout(() => controller.abort(), timeoutMs)
    this.totalCalls += 1
    try {
      return await this.execFn(args, controller.signal, timeoutMs, options)
    } finally {
      clearTimeout(timer)
      this.activeControllers.delete(controller)
      this.release()
    }
  }

  /**
   * Single-flight coalescing per lane:
   * If a lane is already in-flight, mark `pendingDirty = true` and return immediately.
   * When the current run completes, if `pendingDirty` is set, re-run exactly once.
   */
  scheduleLane(laneKey: string, job: () => Promise<void>): void {
    if (this.disposed) return
    let state = this.lanes.get(laneKey)
    if (!state) {
      state = { inFlight: false, pendingDirty: false }
      this.lanes.set(laneKey, state)
    }
    if (state.inFlight) {
      state.pendingDirty = true
      return
    }
    state.inFlight = true
    state.pendingDirty = false

    const pump = async (): Promise<void> => {
      try {
        await job()
      } catch {
        // Callers handle/log domain errors inside job; pump must never drop pendingDirty.
      } finally {
        if (this.disposed) {
          this.lanes.delete(laneKey)
          return
        }
        const cur = this.lanes.get(laneKey)
        if (cur && cur.pendingDirty) {
          cur.pendingDirty = false
          void pump()
        } else {
          this.lanes.delete(laneKey)
        }
      }
    }
    void pump()
  }
}

export interface ParsedWorktreePsAgentActivity {
  status: string | null
  unread: boolean | null
  title: string | null
  sortAt: number
}

export interface ParsedWorktreePsEntry {
  worktreeId: string
  path: string
  displayName: string
  repo: string | null
  branch: string | null
  botName: string | null
  botHome: boolean
  status: string
  unread: boolean
  isActive?: boolean
  lastActivityAt: number
  prLink: WorkerPrLink | null
  agents: Array<{
    state: WorkerRunState
    outcome?: string | null
    agentType: string | null
    taskTitle: string | null
    displayName: string | null
    conversationName: string | null
    paneKey: string | null
    parentPaneKey?: string | null
    orcaSessionId: string | null
    taskId?: string | null
    dispatchId?: string | null
    terminalId?: string | null
    updatedAt?: number
    activity?: ParsedWorktreePsAgentActivity | null
    lastAssistantMessage?: string | null
  }>
}

export interface ParsedOrchestrationWorker {
  dispatchId: string
  taskId: string
  state: string
  outcome: string | null
  liveness: string | null
  agent: string | null
  terminal: string | null
  terminalState: string | null
  workspaceId: string
  workspacePath: string
  originChatId?: string | null
}

function normalizeWorkerState(raw: unknown, outcome?: unknown): WorkerRunState {
  if (raw === 'working') return 'working'
  if (raw === 'blocked') return 'blocked'
  if (raw === 'waiting') return 'waiting'
  if (raw === 'failed' || raw === 'error' || outcome === 'failed' || outcome === 'error') {
    return 'failed'
  }
  return 'done'
}

interface PrLinkCandidate {
  link: WorkerPrLink
  kind: 'pr' | 'mr'
  number: number | null
  source: 'explicit' | 'linkedItem'
  originSessionIds: Set<string>
}

function normalizeBranchName(raw: unknown): string {
  if (typeof raw !== 'string') return ''
  return raw.trim().replace(/^refs\/heads\//i, '').toLowerCase()
}

function isMainOrDefaultWorktree(wt: Record<string, unknown>): boolean {
  if (wt.isMainWorktree === true || wt.defaultBranch === true) return true
  const norm = normalizeBranchName(wt.branch)
  return norm === 'main' || norm === 'master'
}

function isInactivePrReference(obj: Record<string, unknown>): boolean {
  if (obj.merged === true || obj.closed === true) return true
  const rawState =
    typeof obj.state === 'string'
      ? obj.state
      : typeof obj.status === 'string'
        ? obj.status
        : ''
  return /^(merged|closed|declined|superseded)$/i.test(rawState.trim())
}

function extractSessionToken(raw: unknown): string | null {
  if (typeof raw !== 'string') return null
  const trimmed = raw.trim()
  if (!trimmed) return null
  const uuidMatch = trimmed.match(
    /([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})/i
  )
  return uuidMatch ? uuidMatch[1].toLowerCase() : trimmed.toLowerCase()
}

function collectOriginSessionIds(rawOrigins: unknown): Set<string> {
  const ids = new Set<string>()
  if (!Array.isArray(rawOrigins)) return ids
  for (const origin of rawOrigins) {
    if (!origin || typeof origin !== 'object') continue
    const rec = origin as Record<string, unknown>
    const sid = extractSessionToken(rec.sessionId)
    if (sid) ids.add(sid)
    const tid = extractSessionToken(rec.tabId)
    if (tid) ids.add(tid)
  }
  return ids
}

function textContainsUrlWithDigitBoundary(textLower: string, urlLower: string): boolean {
  let start = 0
  while (start <= textLower.length - urlLower.length) {
    const idx = textLower.indexOf(urlLower, start)
    if (idx < 0) return false
    const nextChar = textLower[idx + urlLower.length]
    if (!nextChar || !/[0-9]/.test(nextChar)) {
      return true
    }
    start = idx + 1
  }
  return false
}

function doesCandidateMatchTaskContext(
  cand: PrLinkCandidate,
  activeSessionIds: ReadonlySet<string>,
  activeTaskTexts: readonly string[]
): boolean {
  for (const sid of cand.originSessionIds) {
    if (activeSessionIds.has(sid)) return true
  }
  if (activeTaskTexts.length === 0) return false

  const urlLower = cand.link.url.toLowerCase()
  const hasValidNum =
    typeof cand.number === 'number' && Number.isInteger(cand.number) && cand.number > 0
  const numPattern = hasValidNum
    ? cand.kind === 'pr'
      ? new RegExp(
          `(?:^|[^a-z0-9_])(?:pr|pull\\s+request)\\s*#?${cand.number}(?=$|[^0-9])|/pull/${cand.number}(?=$|[^0-9])`,
          'i'
        )
      : new RegExp(
          `(?:^|[^a-z0-9_])(?:mr|merge\\s+request)\\s*!?${cand.number}(?=$|[^0-9])|/merge_requests/${cand.number}(?=$|[^0-9])`,
          'i'
        )
    : null

  for (const text of activeTaskTexts) {
    if (textContainsUrlWithDigitBoundary(text.toLowerCase(), urlLower)) return true
    if (numPattern && numPattern.test(text)) return true
  }
  return false
}

function extractPrLinkFromWorktree(
  wt: Record<string, unknown>,
  agents: readonly ParsedWorktreePsEntry['agents'][number][]
): WorkerPrLink | null {
  const candidates: PrLinkCandidate[] = []

  const linkedPr = wt.linkedPR
  if (linkedPr && typeof linkedPr === 'object') {
    const prObj = linkedPr as Record<string, unknown>
    if (!isInactivePrReference(prObj)) {
      const url = typeof prObj.url === 'string' && isSafeExternalUrl(prObj.url) ? prObj.url : null
      const num = typeof prObj.number === 'number' ? prObj.number : null
      if (url) {
        candidates.push({
          link: { label: num ? `PR #${num}` : 'PR', url },
          kind: 'pr',
          number: num,
          source: 'explicit',
          originSessionIds: collectOriginSessionIds(prObj.origins)
        })
      }
    }
  }

  const linkedMr = wt.linkedGitLabMR
  if (linkedMr && typeof linkedMr === 'object') {
    const mrObj = linkedMr as Record<string, unknown>
    if (!isInactivePrReference(mrObj)) {
      const url = typeof mrObj.url === 'string' && isSafeExternalUrl(mrObj.url) ? mrObj.url : null
      const num =
        typeof mrObj.number === 'number' || typeof mrObj.iid === 'number'
          ? Number(mrObj.number ?? mrObj.iid)
          : null
      if (url) {
        candidates.push({
          link: { label: num ? `MR !${num}` : 'MR', url },
          kind: 'mr',
          number: num,
          source: 'explicit',
          originSessionIds: collectOriginSessionIds(mrObj.origins)
        })
      }
    }
  }

  const linkedItems = Array.isArray(wt.linkedItems) ? wt.linkedItems : []
  for (const item of linkedItems) {
    if (!item || typeof item !== 'object') continue
    const rec = item as Record<string, unknown>
    if (isInactivePrReference(rec)) continue
    const url = typeof rec.url === 'string' && isSafeExternalUrl(rec.url) ? rec.url : null
    if (!url) continue
    const pullMatch = url.match(/\/pull\/(\d+)/)
    if (pullMatch) {
      const num = Number(pullMatch[1])
      candidates.push({
        link: { label: `PR #${num}`, url },
        kind: 'pr',
        number: num,
        source: 'linkedItem',
        originSessionIds: collectOriginSessionIds(rec.origins)
      })
      continue
    }
    const mrMatch = url.match(/\/merge_requests\/(\d+)/)
    if (mrMatch) {
      const num = Number(mrMatch[1])
      candidates.push({
        link: { label: `MR !${num}`, url },
        kind: 'mr',
        number: num,
        source: 'linkedItem',
        originSessionIds: collectOriginSessionIds(rec.origins)
      })
    }
  }

  if (candidates.length === 0) return null

  const activeAgents = agents.filter((a) => a.state !== 'done')
  const activeSessionIds = new Set<string>()
  const activeTaskTexts: string[] = []
  for (const agent of activeAgents) {
    const sid = extractSessionToken(agent.orcaSessionId)
    if (sid) activeSessionIds.add(sid)
    const pk = extractSessionToken(agent.paneKey)
    if (pk) activeSessionIds.add(pk)
    if (agent.taskTitle) activeTaskTexts.push(agent.taskTitle)
    if (agent.conversationName) activeTaskTexts.push(agent.conversationName)
    if (agent.displayName) activeTaskTexts.push(agent.displayName)
    if (agent.activity?.title) activeTaskTexts.push(agent.activity.title)
  }

  const taskMatched = candidates.find((c) =>
    doesCandidateMatchTaskContext(c, activeSessionIds, activeTaskTexts)
  )
  if (taskMatched) return taskMatched.link

  // On main/master/default-branch main worktrees, never blindly inherit historical
  // workspace-level PR references onto unrelated tasks.
  if (isMainOrDefaultWorktree(wt)) {
    return null
  }

  return candidates[0].link
}

export function parseWorktreePsPayload(payload: unknown): ParsedWorktreePsEntry[] {
  const root = payload as { ok?: boolean; result?: { worktrees?: unknown[] } } | null
  if (!root?.ok || !Array.isArray(root.result?.worktrees)) return []
  const out: ParsedWorktreePsEntry[] = []

  for (const raw of root.result.worktrees) {
    if (!raw || typeof raw !== 'object') continue
    const wt = raw as Record<string, unknown>
    const rawPath = typeof wt.path === 'string' ? normalizeFsPath(wt.path) : ''
    if (!rawPath) continue
    const worktreeId = typeof wt.worktreeId === 'string' ? wt.worktreeId : rawPath
    const botName = typeof wt.bot === 'string' && wt.bot.trim() ? wt.bot.trim() : null
    const wtLastActivityAt = typeof wt.lastActivityAt === 'number' ? wt.lastActivityAt : 0
    const agentsRaw = Array.isArray(wt.agents) ? wt.agents : []
    const agents = agentsRaw
      .filter((a): a is Record<string, unknown> => Boolean(a && typeof a === 'object'))
      .map((a) => {
        const mainAgent =
          a.mainAgent && typeof a.mainAgent === 'object'
            ? (a.mainAgent as Record<string, unknown>)
            : null
        const outcome = typeof mainAgent?.outcome === 'string' ? mainAgent.outcome : null
        const updatedAt =
          typeof a.updatedAt === 'number' && a.updatedAt > 0
            ? a.updatedAt
            : typeof a.stateStartedAt === 'number' && a.stateStartedAt > 0
              ? a.stateStartedAt
              : wtLastActivityAt
        const rawActivity =
          a.activity && typeof a.activity === 'object'
            ? (a.activity as Record<string, unknown>)
            : null
        const activity: ParsedWorktreePsAgentActivity | null = rawActivity
          ? {
              status: typeof rawActivity.status === 'string' ? rawActivity.status : null,
              unread: typeof rawActivity.unread === 'boolean' ? rawActivity.unread : null,
              title:
                typeof rawActivity.title === 'string' && rawActivity.title.trim()
                  ? rawActivity.title.trim()
                  : null,
              sortAt:
                typeof rawActivity.sortAt === 'number' && Number.isFinite(rawActivity.sortAt)
                  ? rawActivity.sortAt
                  : 0
            }
          : null
        const sanitizedLastMsg =
          typeof a.lastAssistantMessage === 'string'
            ? sanitizeCompletionSummary(a.lastAssistantMessage)
            : ''
        const parentPaneKey =
          typeof a.parentPaneKey === 'string' && a.parentPaneKey.trim()
            ? a.parentPaneKey.trim()
            : typeof a.parent_pane_key === 'string' && a.parent_pane_key.trim()
              ? a.parent_pane_key.trim()
              : null
        const promptText = typeof a.prompt === 'string' ? a.prompt : ''
        const taskId =
          typeof a.taskId === 'string' && a.taskId.trim()
            ? a.taskId.trim()
            : promptText.match(/Your task ID is:\s*(task_[a-zA-Z0-9_-]+)/i)?.[1] ?? null
        const dispatchId =
          typeof a.dispatchId === 'string' && a.dispatchId.trim()
            ? a.dispatchId.trim()
            : promptText.match(/--dispatch-id\s+(ctx_[a-zA-Z0-9_-]+)/i)?.[1] ?? null
        const terminalId =
          typeof a.terminalId === 'string' && a.terminalId.trim() ? a.terminalId.trim() : null
        return {
          state: normalizeWorkerState(a.state, outcome),
          outcome,
          agentType: typeof a.agentType === 'string' ? a.agentType : null,
          taskTitle: typeof a.taskTitle === 'string' && a.taskTitle.trim() ? a.taskTitle.trim() : null,
          displayName:
            typeof a.displayName === 'string' && a.displayName.trim() ? a.displayName.trim() : null,
          conversationName:
            typeof a.conversationName === 'string' && a.conversationName.trim()
              ? a.conversationName.trim()
              : null,
          paneKey: typeof a.paneKey === 'string' ? a.paneKey : null,
          parentPaneKey,
          orcaSessionId: typeof a.orcaSessionId === 'string' ? a.orcaSessionId : null,
          ...(taskId ? { taskId } : {}),
          ...(dispatchId ? { dispatchId } : {}),
          ...(terminalId ? { terminalId } : {}),
          updatedAt,
          activity,
          lastAssistantMessage: sanitizedLastMsg || null
        }
      })

    out.push({
      worktreeId,
      path: rawPath,
      displayName:
        typeof wt.displayName === 'string' && wt.displayName.trim()
          ? wt.displayName.trim()
          : rawPath.split('/').pop() || worktreeId,
      repo: typeof wt.repo === 'string' && wt.repo.trim() ? wt.repo.trim() : null,
      branch: typeof wt.branch === 'string' && wt.branch.trim() ? wt.branch.trim() : null,
      botName,
      botHome: Boolean(wt.botHome),
      status: typeof wt.status === 'string' ? wt.status : 'inactive',
      unread: Boolean(wt.unread),
      isActive: Boolean(wt.isActive),
      lastActivityAt: wtLastActivityAt,
      prLink: extractPrLinkFromWorktree(wt, agents),
      agents
    })
  }
  return out
}

function extractOriginChatIdFromOrchWorker(w: Record<string, unknown>): string | null {
  const directCandidates = [
    w.originChatId,
    w.origin_chat_id,
    w.parentChatId,
    w.parent_chat_id,
    w.originSessionId,
    w.origin_session_id,
    w.parentSessionId,
    w.parent_session_id,
    w.coordinatorSessionId,
    w.coordinator_session_id
  ]
  for (const cand of directCandidates) {
    const id = extractCanonicalOriginChatId(cand, true)
    if (id) return id
  }
  const prefixedCandidates = [w.parentPaneKey, w.parent_pane_key, w.coordinator, w.from]
  for (const cand of prefixedCandidates) {
    const id = extractCanonicalOriginChatId(cand, false)
    if (id) return id
  }
  return null
}

export function parseOrchestrationWorkersPayload(payload: unknown): ParsedOrchestrationWorker[] {
  const root = payload as { ok?: boolean; result?: { workers?: unknown[] } } | null
  if (!root?.ok || !Array.isArray(root.result?.workers)) return []
  const out: ParsedOrchestrationWorker[] = []

  for (const raw of root.result.workers) {
    if (!raw || typeof raw !== 'object') continue
    const w = raw as Record<string, unknown>
    if (w.host && w.host !== 'local') continue
    const workspaceId = typeof w.workspace === 'string' ? w.workspace : ''
    const sepIdx = workspaceId.indexOf('::')
    const workspacePath = normalizeFsPath(sepIdx >= 0 ? workspaceId.slice(sepIdx + 2) : workspaceId)
    if (!workspacePath) continue
    const originChatId = extractOriginChatIdFromOrchWorker(w)
    out.push({
      dispatchId: typeof w.dispatchId === 'string' ? w.dispatchId : '',
      taskId: typeof w.taskId === 'string' ? w.taskId : '',
      state: typeof w.state === 'string' ? w.state : '',
      outcome: typeof w.outcome === 'string' ? w.outcome : null,
      liveness: typeof w.liveness === 'string' ? w.liveness : null,
      agent: typeof w.agent === 'string' ? w.agent : null,
      terminal: typeof w.terminal === 'string' ? w.terminal : null,
      terminalState: typeof w.terminalState === 'string' ? w.terminalState : null,
      workspaceId,
      workspacePath,
      ...(originChatId ? { originChatId } : {})
    })
  }
  return out
}

export interface ParsedBotOpenItems {
  needsYouItems: FleetNeedsYouItem[]
  waitingItems: FleetBotItem[]
  plannedItems: FleetBotItem[]
  inProgressItems: FleetBotItem[]
  allItems: FleetBotItem[]
}

function normalizeBotItemStatus(raw: unknown): BotItemStatus | null {
  if (raw === undefined || raw === null) return 'needs_you'
  if (raw === 'needs_you' || raw === 'needs-you') return 'needs_you'
  if (raw === 'waiting') return 'waiting'
  if (raw === 'planned') return 'planned'
  if (raw === 'in_progress' || raw === 'in-progress') return 'in_progress'
  return null
}

export const MAX_ITEM_DISPATCH_REFS = 8
export const MAX_ITEM_TITLE_CHARS = 120
export const MAX_ITEM_DONE_MEANS_CHARS = 120
export const MAX_AUTOMATION_NAME_CHARS = 80
export const MAX_AUTOMATION_SCHEDULE_LABEL_CHARS = 48
export const DEFAULT_DONE_HISTORY_LIMIT = 5
export const MIN_DONE_HISTORY_LIMIT = 1
export const MAX_DONE_HISTORY_LIMIT = 10

function truncateCliText(raw: unknown, maxLen: number): string {
  if (typeof raw !== 'string') return ''
  const clean = raw.replace(/\s+/g, ' ').trim()
  if (!clean) return ''
  const chars = Array.from(clean)
  if (chars.length <= maxLen) return clean
  return `${chars.slice(0, Math.max(1, maxLen - 1)).join('').trimEnd()}…`
}

function extractDispatchRefsFromItemLinks(links: unknown[]): string[] {
  const refs: string[] = []
  const seen = new Set<string>()
  for (const l of links) {
    if (!l || typeof l !== 'object') continue
    const linkObj = l as Record<string, unknown>
    if (linkObj.kind !== 'dispatch') continue
    const ref = typeof linkObj.ref === 'string' ? linkObj.ref.trim() : ''
    if (!ref || seen.has(ref)) continue
    seen.add(ref)
    refs.push(ref)
    if (refs.length >= MAX_ITEM_DISPATCH_REFS) break
  }
  return refs
}

const SHORT_PR_REF_RE = /^([A-Za-z0-9](?:[A-Za-z0-9._-]*[A-Za-z0-9])?)\/([A-Za-z0-9._-]+)#([1-9]\d*)$/

function parseShortPrRef(ref: string): WorkerPrLink | null {
  const trimmed = ref.trim()
  if (!trimmed || trimmed.length > 200) return null
  const match = SHORT_PR_REF_RE.exec(trimmed)
  if (!match) return null
  const [, owner, repo, num] = match
  if (
    owner.includes('..') ||
    repo.includes('..') ||
    owner === '.' ||
    repo === '.' ||
    repo === '..'
  ) {
    return null
  }
  const url = `https://github.com/${owner}/${repo}/pull/${num}`
  if (!isSafeExternalUrl(url)) return null
  return { label: `PR #${num}`, url }
}

function extractPrLinkFromItemLinks(links: unknown[]): WorkerPrLink | null {
  for (const l of links) {
    if (!l || typeof l !== 'object') continue
    const linkObj = l as Record<string, unknown>
    const ref = typeof linkObj.ref === 'string' ? linkObj.ref : ''
    if (isSafeExternalUrl(ref)) {
      const prMatch = ref.match(/\/pull\/(\d+)/)
      const mrMatch = ref.match(/\/merge_requests\/(\d+)/)
      if (prMatch) return { label: `PR #${prMatch[1]}`, url: ref }
      if (mrMatch) return { label: `MR !${mrMatch[1]}`, url: ref }
    }
    if (linkObj.kind === 'pr') {
      const shortLink = parseShortPrRef(ref)
      if (shortLink) return shortLink
    }
  }
  return null
}

function parseWaitInfo(raw: unknown): FleetItemWaitInfo | null {
  if (!raw || typeof raw !== 'object') return null
  const rec = raw as Record<string, unknown>
  const text = typeof rec.text === 'string' && rec.text.trim() ? rec.text.trim() : ''
  if (!text) return null
  const at = typeof rec.at === 'number' && Number.isFinite(rec.at) ? rec.at : null
  return { text, at }
}

const MAX_ITEM_QUESTION_CHARS = 200

function parseItemQuestion(raw: unknown): string | null {
  let rawText: string | null = null
  if (typeof raw === 'string') {
    rawText = raw
  } else if (raw && typeof raw === 'object') {
    const rec = raw as Record<string, unknown>
    if (typeof rec.text === 'string') {
      rawText = rec.text
    }
  }
  if (!rawText) return null
  const clean = rawText.replace(/\s+/g, ' ').trim()
  if (!clean) return null
  const chars = Array.from(clean)
  if (chars.length <= MAX_ITEM_QUESTION_CHARS) return clean
  return `${chars.slice(0, MAX_ITEM_QUESTION_CHARS - 1).join('').trimEnd()}…`
}

export const WORKTREE_PS_MAX_LIMIT = 500
export const ORCH_WORKERS_MAX_PAGES = 5
export const BOT_OPEN_ITEMS_PAGE_LIMIT = 100
export const BOT_OPEN_ITEMS_MAX_PAGES = 5
export const BOT_ITEM_SHOW_MAX_EXTRA_PAGES = 10

function normalizeSafeCliCursor(raw: unknown): string | null {
  if (typeof raw !== 'string') return null
  const trimmed = raw.trim()
  if (!trimmed || trimmed.startsWith('-') || /[\s\x00-\x1f\x7f]/.test(trimmed)) return null
  return trimmed
}

function parseOptionalEpochMs(raw: unknown): number | null {
  if (typeof raw === 'number' && Number.isFinite(raw) && raw > 0) {
    return raw
  }
  if (typeof raw === 'string') {
    const trimmed = raw.trim()
    if (!trimmed) return null
    if (/^\d+(?:\.\d+)?$/.test(trimmed)) {
      const n = Number(trimmed)
      if (Number.isFinite(n) && n > 0) return n
    }
    const parsed = Date.parse(trimmed)
    if (Number.isFinite(parsed) && parsed > 0) return parsed
  }
  return null
}

export function parseBotOpenItemsPayload(
  payload: unknown,
  nowMs = Date.now()
): ParsedBotOpenItems {
  const root = payload as { ok?: boolean; result?: { items?: unknown[] } } | null
  const needsYouItems: FleetNeedsYouItem[] = []
  const waitingItems: FleetBotItem[] = []
  const plannedItems: FleetBotItem[] = []
  const inProgressItems: FleetBotItem[] = []
  const allItems: FleetBotItem[] = []
  if (!root?.ok || !Array.isArray(root.result?.items)) {
    return { needsYouItems, waitingItems, plannedItems, inProgressItems, allItems }
  }

  for (const raw of root.result.items) {
    if (!raw || typeof raw !== 'object') continue
    const item = raw as Record<string, unknown>
    const uid = typeof item.uid === 'string' && item.uid.trim() ? item.uid.trim() : ''
    if (!uid) continue
    const rawStatus = normalizeBotItemStatus(item.status)
    if (!rawStatus) continue
    const snoozedUntil = parseOptionalEpochMs(item.snoozedUntil)
    const isActiveSnooze = snoozedUntil !== null && snoozedUntil > nowMs
    // Future-snoozed needs_you items stay visible in calm waiting state without lighting urgent bells.
    const status: BotItemStatus =
      rawStatus === 'needs_you' && isActiveSnooze ? 'waiting' : rawStatus
    const chat =
      item.chat && typeof item.chat === 'object' ? (item.chat as Record<string, unknown>) : null
    const links = Array.isArray(item.links) ? item.links : []
    const prLink = extractPrLinkFromItemLinks(links)
    const dispatchRefs = extractDispatchRefsFromItemLinks(links)
    const number = typeof item.number === 'number' ? item.number : null
    const title =
      typeof item.title === 'string' && item.title.trim() ? item.title.trim() : 'Untitled item'
    const doneMeans = truncateCliText(item.doneMeans, MAX_ITEM_DONE_MEANS_CHARS) || null
    const question = parseItemQuestion(item.question)
    const chatId = typeof chat?.id === 'string' && chat.id.trim() ? chat.id.trim() : null
    const chatKind = typeof chat?.kind === 'string' && chat.kind.trim() ? chat.kind.trim() : null
    const wait = parseWaitInfo(item.wait)
    const createdAt =
      typeof item.createdAt === 'number' && Number.isFinite(item.createdAt) ? item.createdAt : null
    const updatedAt =
      typeof item.updatedAt === 'number' && Number.isFinite(item.updatedAt)
        ? item.updatedAt
        : typeof item.lastActivityAt === 'number' && Number.isFinite(item.lastActivityAt)
          ? item.lastActivityAt
          : 0

    const botItem: FleetBotItem = {
      uid,
      number,
      status,
      title,
      doneMeans,
      question,
      wait,
      ...(snoozedUntil !== null ? { snoozedUntil } : {}),
      chatId,
      chatKind,
      prLink,
      dispatchRefs,
      createdAt,
      updatedAt
    }
    allItems.push(botItem)

    if (status === 'needs_you') {
      needsYouItems.push({
        uid,
        number,
        title: title || 'Needs you',
        question,
        chatId,
        chatKind,
        prLink
      })
    } else if (status === 'waiting') {
      waitingItems.push(botItem)
    } else if (status === 'planned') {
      plannedItems.push(botItem)
    } else if (status === 'in_progress') {
      inProgressItems.push(botItem)
    }
  }

  return { needsYouItems, waitingItems, plannedItems, inProgressItems, allItems }
}

export interface ParsedBotDoneItemsPage {
  items: FleetKanbanDoneItem[]
  nextCursor: string | null
}

export function clampDoneHistoryLimit(raw: unknown): number {
  if (typeof raw !== 'number' || !Number.isFinite(raw)) {
    return DEFAULT_DONE_HISTORY_LIMIT
  }
  const intVal = Math.trunc(raw)
  return Math.max(MIN_DONE_HISTORY_LIMIT, Math.min(MAX_DONE_HISTORY_LIMIT, intVal))
}

export function normalizeDoneHistoryCursor(
  raw: unknown
): { ok: true; cursor: string | undefined } | { ok: false; error: string } {
  if (raw === undefined) {
    return { ok: true, cursor: undefined }
  }
  if (typeof raw !== 'string') {
    return { ok: false, error: 'Invalid cursor: expected string' }
  }
  if (/[\x00-\x1f\x7f]/.test(raw)) {
    return { ok: false, error: 'Invalid cursor: control characters are not allowed' }
  }
  const trimmed = raw.trim()
  if (trimmed.length === 0) {
    return { ok: false, error: 'Invalid cursor: cannot be empty' }
  }
  if (trimmed.startsWith('-')) {
    return { ok: false, error: 'Invalid cursor: cannot start with "-"' }
  }
  return { ok: true, cursor: trimmed }
}

export function parseBotDoneItemsPayload(payload: unknown): ParsedBotDoneItemsPage {
  const root = payload as {
    ok?: boolean
    result?: { items?: unknown[]; nextCursor?: unknown }
  } | null
  if (!root?.ok || !Array.isArray(root.result?.items)) {
    return { items: [], nextCursor: null }
  }

  const rawCursor = root.result.nextCursor
  const nextCursor = typeof rawCursor === 'string' && rawCursor.trim() ? rawCursor.trim() : null
  const items: FleetKanbanDoneItem[] = []

  for (const raw of root.result.items) {
    if (!raw || typeof raw !== 'object') continue
    const item = raw as Record<string, unknown>
    const uid = typeof item.uid === 'string' && item.uid.trim() ? item.uid.trim() : ''
    if (!uid) continue
    const chat =
      item.chat && typeof item.chat === 'object' ? (item.chat as Record<string, unknown>) : null
    const links = Array.isArray(item.links) ? item.links : []
    const prLink = extractPrLinkFromItemLinks(links)
    const dispatchRefs = extractDispatchRefsFromItemLinks(links)
    const number = typeof item.number === 'number' && Number.isFinite(item.number) ? item.number : null
    const title = truncateCliText(item.title, MAX_ITEM_TITLE_CHARS) || 'Untitled item'
    const doneMeans = truncateCliText(item.doneMeans, MAX_ITEM_DONE_MEANS_CHARS) || null
    const chatId = typeof chat?.id === 'string' && chat.id.trim() ? chat.id.trim() : null
    const chatKind = typeof chat?.kind === 'string' && chat.kind.trim() ? chat.kind.trim() : null
    const createdAt =
      typeof item.createdAt === 'number' && Number.isFinite(item.createdAt) ? item.createdAt : null
    const closedAt =
      typeof item.closedAt === 'number' && Number.isFinite(item.closedAt) ? item.closedAt : null
    const updatedAt =
      typeof item.updatedAt === 'number' && Number.isFinite(item.updatedAt)
        ? item.updatedAt
        : closedAt ?? createdAt ?? 0

    items.push({
      uid,
      number,
      title,
      doneMeans,
      chatId,
      chatKind,
      prLink,
      dispatchRefs,
      createdAt,
      updatedAt,
      closedAt
    })
  }

  return { items, nextCursor }
}

export async function fetchBotDoneItemsLocal(
  runner: BoundedCliRunner,
  botName: string,
  options?: { limit?: number; cursor?: string }
): Promise<ParsedBotDoneItemsPage> {
  const cursorCheck = normalizeDoneHistoryCursor(options?.cursor)
  if (!cursorCheck.ok) {
    throw new Error(cursorCheck.error)
  }
  const limit = clampDoneHistoryLimit(options?.limit)
  const args = [
    'bot',
    'item',
    'list',
    '--bot',
    botName,
    '--status',
    'done',
    '--limit',
    String(limit)
  ]
  if (cursorCheck.cursor !== undefined) {
    args.push('--cursor', cursorCheck.cursor)
  }
  args.push('--environment', 'local', '--json')
  const payload = (await runner.runJson(args)) as { ok?: unknown; error?: unknown } | null
  if (payload && typeof payload === 'object' && payload.ok === false) {
    throw new Error(extractCliErrorMessage(payload.error) || 'Failed to fetch bot done items')
  }
  return parseBotDoneItemsPayload(payload)
}

function buildEventScheduleLabel(rawTriggers: unknown[]): string {
  for (const raw of rawTriggers) {
    if (!raw || typeof raw !== 'object') continue
    const rec = raw as Record<string, unknown>
    const source = typeof rec.source === 'string' ? rec.source.trim() : ''
    const event = typeof rec.event === 'string' ? rec.event.trim() : ''
    if (source && event) {
      return truncateCliText(`${source}:${event}`, MAX_AUTOMATION_SCHEDULE_LABEL_CHARS) || 'event'
    }
    if (event || source) {
      return truncateCliText(event || source, MAX_AUTOMATION_SCHEDULE_LABEL_CHARS) || 'event'
    }
  }
  return 'event'
}

function buildOnceScheduleLabel(onceRaw: unknown, nextRunAt: number | null): string {
  let targetTs = nextRunAt
  if (targetTs === null && onceRaw && typeof onceRaw === 'object') {
    const by = (onceRaw as Record<string, unknown>).by
    if (typeof by === 'number' && Number.isFinite(by)) {
      targetTs = by
    }
  }
  if (targetTs !== null) {
    const iso = new Date(targetTs).toISOString()
    return truncateCliText(`Once ${iso.slice(0, 16).replace('T', ' ')}Z`, MAX_AUTOMATION_SCHEDULE_LABEL_CHARS) || 'Once'
  }
  return 'Once'
}

export function parseAutomationsPayload(
  payload: unknown,
  knownBotIds?: ReadonlySet<string>
): FleetAutomationItem[] {
  const root = payload as {
    ok?: boolean
    result?: { automations?: unknown[]; items?: unknown[] }
  } | null
  const rawList = Array.isArray(root?.result?.automations)
    ? root!.result!.automations
    : Array.isArray(root?.result?.items)
      ? root!.result!.items
      : null
  if (!root?.ok || !rawList) return []

  const out: FleetAutomationItem[] = []
  for (const raw of rawList) {
    if (!raw || typeof raw !== 'object') continue
    const rec = raw as Record<string, unknown>
    if (rec.enabled !== true) continue

    const id = typeof rec.id === 'string' && rec.id.trim() ? rec.id.trim() : ''
    if (!id) continue

    const botObj =
      rec.bot && typeof rec.bot === 'object' ? (rec.bot as Record<string, unknown>) : null
    const botId =
      typeof botObj?.botId === 'string' && botObj.botId.trim() ? botObj.botId.trim() : ''
    if (!botId) continue
    if (knownBotIds && !knownBotIds.has(botId)) continue

    const name = truncateCliText(rec.name, MAX_AUTOMATION_NAME_CHARS) || 'Automation'
    const nextRunAt =
      typeof rec.nextRunAt === 'number' && Number.isFinite(rec.nextRunAt) ? rec.nextRunAt : null

    const rrule = typeof rec.rrule === 'string' ? rec.rrule.trim() : ''
    const onList = Array.isArray(rec.on) ? rec.on : []
    const hasOnce = rec.once !== undefined && rec.once !== null

    let kind: FleetAutomationKind
    let scheduleLabel: string
    if (rrule) {
      kind = 'schedule'
      scheduleLabel = truncateCliText(rrule, MAX_AUTOMATION_SCHEDULE_LABEL_CHARS) || 'Scheduled'
    } else if (onList.length > 0) {
      kind = 'event'
      scheduleLabel = buildEventScheduleLabel(onList)
    } else if (hasOnce) {
      kind = 'once'
      scheduleLabel = buildOnceScheduleLabel(rec.once, nextRunAt)
    } else {
      kind = 'schedule'
      scheduleLabel = 'Scheduled'
    }

    out.push({
      id,
      botId,
      name,
      kind,
      scheduleLabel,
      nextRunAt
    })
  }
  return out
}

export interface FetchAutomationsResult {
  automations: FleetAutomationItem[]
  status: FleetAutomationStatus
}

const automationsUnsupportedCache = new WeakMap<BoundedCliRunner, boolean>()
const AUTOMATIONS_UNSUPPORTED_RE = /unknown\s+command|unknown\s+option/i

export async function fetchAutomationsLocal(
  runner: BoundedCliRunner,
  knownBotIds?: ReadonlySet<string>
): Promise<FetchAutomationsResult> {
  if (automationsUnsupportedCache.get(runner) === true) {
    return { automations: [], status: 'unsupported' }
  }

  try {
    const payload = (await runner.runJson(
      ['automations', 'list', '--environment', 'local', '--json'],
      DEFAULT_CLI_TIMEOUT_MS,
      { allowNonZeroJson: true }
    )) as { ok?: unknown; error?: unknown } | null

    if (!payload || typeof payload !== 'object') {
      return { automations: [], status: 'stale' }
    }
    if (payload.ok !== true) {
      const errMsg = extractCliErrorMessage(payload.error)
      if (AUTOMATIONS_UNSUPPORTED_RE.test(errMsg)) {
        automationsUnsupportedCache.set(runner, true)
        return { automations: [], status: 'unsupported' }
      }
      return { automations: [], status: 'stale' }
    }

    const automations = parseAutomationsPayload(payload, knownBotIds)
    return {
      automations,
      status: automations.length > 0 ? 'ok' : 'empty'
    }
  } catch (err) {
    const errMsg = extractCliErrorMessage(err)
    const stderr =
      err && typeof err === 'object' && typeof (err as { stderr?: unknown }).stderr === 'string'
        ? (err as { stderr: string }).stderr
        : ''
    if (AUTOMATIONS_UNSUPPORTED_RE.test(errMsg) || AUTOMATIONS_UNSUPPORTED_RE.test(stderr)) {
      automationsUnsupportedCache.set(runner, true)
      return { automations: [], status: 'unsupported' }
    }
    return { automations: [], status: 'stale' }
  }
}

export function parseBotNeedsYouItemsPayload(payload: unknown): FleetNeedsYouItem[] {
  return parseBotOpenItemsPayload(payload).needsYouItems
}

export interface ParsedBotListEntry {
  id: string
  name: string
  paused: boolean
  chatsCount: number | null
}

export function parseBotListPayload(payload: unknown): ParsedBotListEntry[] {
  const root = payload as { ok?: boolean; result?: { bots?: unknown[] } } | null
  if (!root?.ok || !Array.isArray(root.result?.bots)) return []
  const out: ParsedBotListEntry[] = []
  for (const raw of root.result.bots) {
    if (!raw || typeof raw !== 'object') continue
    const rec = raw as Record<string, unknown>
    const id = typeof rec.id === 'string' && rec.id.trim() ? rec.id.trim() : ''
    const name = typeof rec.name === 'string' && rec.name.trim() ? rec.name.trim() : ''
    if (!id && !name) continue
    const chatsObj =
      rec.chats && typeof rec.chats === 'object' ? (rec.chats as Record<string, unknown>) : null
    const rawCount = chatsObj?.count
    const chatsCount =
      typeof rawCount === 'number' && Number.isFinite(rawCount) && rawCount >= 0
        ? Math.trunc(rawCount)
        : null
    out.push({
      id,
      name,
      paused: Boolean(rec.paused),
      chatsCount
    })
  }
  return out
}

export async function fetchBotListLocal(runner: BoundedCliRunner): Promise<ParsedBotListEntry[]> {
  const payload = await runner.runJson(['bot', 'list', '--environment', 'local', '--json'])
  return parseBotListPayload(payload)
}

export async function fetchWorktreePsLocal(
  runner: BoundedCliRunner
): Promise<ParsedWorktreePsEntry[]> {
  const payload = (await runner.runJson([
    'worktree',
    'ps',
    '--environment',
    'local',
    '--json'
  ])) as {
    ok?: boolean
    result?: { worktrees?: unknown[]; truncated?: unknown; totalCount?: unknown }
  } | null

  const firstList = Array.isArray(payload?.result?.worktrees) ? payload!.result!.worktrees : null
  const totalCount =
    typeof payload?.result?.totalCount === 'number' && Number.isFinite(payload.result.totalCount)
      ? Math.trunc(payload.result.totalCount)
      : 0

  if (
    payload?.ok === true &&
    payload.result?.truncated === true &&
    firstList !== null &&
    totalCount > firstList.length
  ) {
    const boundedLimit = Math.min(
      WORKTREE_PS_MAX_LIMIT,
      Math.max(firstList.length + 1, totalCount)
    )
    try {
      const fullPayload = (await runner.runJson([
        'worktree',
        'ps',
        '--limit',
        String(boundedLimit),
        '--environment',
        'local',
        '--json'
      ])) as { ok?: boolean; result?: { worktrees?: unknown[] } } | null
      if (fullPayload?.ok === true && Array.isArray(fullPayload.result?.worktrees)) {
        return parseWorktreePsPayload(fullPayload)
      }
    } catch {
      // Fall back safely to the initial page on transient error
    }
  }

  return parseWorktreePsPayload(payload)
}

export async function fetchOrchestrationWorkersLocal(
  runner: BoundedCliRunner
): Promise<ParsedOrchestrationWorker[]> {
  const merged: ParsedOrchestrationWorker[] = []
  const seenKeys = new Set<string>()
  const seenCursors = new Set<string>()
  let cursor: string | null = null

  for (let page = 0; page < ORCH_WORKERS_MAX_PAGES; page += 1) {
    const args = ['orchestration', 'worker-list', '--terminal-state', 'active']
    if (cursor) {
      args.push('--cursor', cursor)
    }
    args.push('--environment', 'local', '--json')

    let payload: unknown
    try {
      payload = await runner.runJson(args)
    } catch (err) {
      if (page === 0) throw err
      break
    }

    const parsed = parseOrchestrationWorkersPayload(payload)
    for (const w of parsed) {
      const dedupeKey = w.dispatchId || `${w.workspacePath}::${w.terminal ?? ''}`
      if (seenKeys.has(dedupeKey)) continue
      seenKeys.add(dedupeKey)
      merged.push(w)
    }

    const root = payload as { ok?: boolean; result?: { nextCursor?: unknown } } | null
    const nextCursor = root?.ok === true ? normalizeSafeCliCursor(root.result?.nextCursor) : null
    if (!nextCursor || seenCursors.has(nextCursor)) break
    seenCursors.add(nextCursor)
    cursor = nextCursor
  }

  return merged
}

export const DEFAULT_INBOX_LIMIT = 150
export const MAX_INBOX_LIMIT = 150

export async function fetchOrchestrationInboxLocal(
  runner: BoundedCliRunner,
  limit = DEFAULT_INBOX_LIMIT
): Promise<ParsedInboxMessage[]> {
  // NEVER pass --full! Keep global inbox lightweight under WAL doorbell & reconcile throttling.
  const payload = await runner.runJson([
    'orchestration',
    'inbox',
    '--limit',
    String(Math.max(1, Math.min(MAX_INBOX_LIMIT, limit))),
    '--environment',
    'local',
    '--json'
  ])
  return parseOrchestrationInboxPayload(payload)
}

export async function fetchBotOpenItemsLocal(
  runner: BoundedCliRunner,
  botName: string,
  options?: { nowMs?: number }
): Promise<ParsedBotOpenItems> {
  const mergedRawItems: unknown[] = []
  const seenUids = new Set<string>()
  const seenCursors = new Set<string>()
  let cursor: string | null = null
  let ok = false

  for (let page = 0; page < BOT_OPEN_ITEMS_MAX_PAGES; page += 1) {
    const args = [
      'bot',
      'item',
      'list',
      '--bot',
      botName,
      '--status',
      OPEN_ITEM_STATUSES_ARG,
      '--limit',
      String(BOT_OPEN_ITEMS_PAGE_LIMIT)
    ]
    if (cursor) {
      args.push('--cursor', cursor)
    }
    args.push('--environment', 'local', '--json')

    let payload: unknown
    try {
      payload = await runner.runJson(args)
    } catch (err) {
      if (page === 0) throw err
      break
    }

    const root = payload as {
      ok?: boolean
      result?: { items?: unknown[]; nextCursor?: unknown }
    } | null
    if (!root?.ok || !Array.isArray(root.result?.items)) {
      if (page === 0) {
        return parseBotOpenItemsPayload(payload, options?.nowMs)
      }
      break
    }

    ok = true
    for (const raw of root.result.items) {
      if (!raw || typeof raw !== 'object') continue
      const uid =
        typeof (raw as Record<string, unknown>).uid === 'string'
          ? ((raw as Record<string, unknown>).uid as string).trim()
          : ''
      if (!uid || seenUids.has(uid)) continue
      seenUids.add(uid)
      mergedRawItems.push(raw)
    }

    const nextCursor = normalizeSafeCliCursor(root.result.nextCursor)
    if (!nextCursor || seenCursors.has(nextCursor)) break
    seenCursors.add(nextCursor)
    cursor = nextCursor
  }

  return parseBotOpenItemsPayload(
    ok ? { ok: true, result: { items: mergedRawItems } } : null,
    options?.nowMs
  )
}

export async function fetchBotNeedsYouItemsLocal(
  runner: BoundedCliRunner,
  botName: string
): Promise<FleetNeedsYouItem[]> {
  const parsed = await fetchBotOpenItemsLocal(runner, botName)
  return parsed.needsYouItems
}

export async function fetchBotChatsLocal(
  runner: BoundedCliRunner,
  botName: string,
  includeClosed = true
): Promise<ParsedBotChatEntry[]> {
  // On-demand ONLY (never called on background polling hot path).
  const args = ['bot', 'chats', '--bot', botName]
  if (includeClosed) {
    args.push('--all')
  }
  args.push('--environment', 'local', '--json')
  const payload = await runner.runJson(args)
  return parseBotChatsPayload(payload)
}

export async function openBotChatFocusLocal(
  runner: BoundedCliRunner,
  botName: string,
  chatId: string,
  options?: { focus?: boolean }
): Promise<boolean> {
  const normalizedChatId = normalizeBotChatOpenTarget(chatId)
  if (!normalizedChatId) return false
  const args = ['bot', 'chats', 'open', normalizedChatId, '--bot', botName]
  if (options?.focus !== false) {
    args.push('--focus')
  }
  args.push('--environment', 'local', '--json')
  const payload = (await runner.runJson(args)) as { ok?: boolean } | null
  return Boolean(payload?.ok)
}

/**
 * Returns true for real PTY terminal handles (e.g. `term_...` or host-issued PTY IDs),
 * strictly rejecting structured chat worker handles (`structworker_...`), empty values,
 * flags, whitespace, and control characters.
 */
export function isPtyTerminalHandle(handle: string | null | undefined): handle is string {
  if (typeof handle !== 'string') return false
  const trimmed = handle.trim()
  if (!trimmed || /^structworker_/i.test(trimmed)) return false
  return /^[a-zA-Z0-9][a-zA-Z0-9._:-]*$/.test(trimmed)
}

/**
 * Switches Orca's active terminal tab to a real PTY `term_...` handle via CLI fallback.
 * Never invokes CLI for `structworker_...` handles (which are structured chat sessions, not PTYs).
 */
export async function switchTerminalLocal(
  runner: BoundedCliRunner,
  terminalHandle: string
): Promise<boolean> {
  if (!isPtyTerminalHandle(terminalHandle)) return false
  const trimmed = terminalHandle.trim()
  const payload = (await runner.runJson([
    'terminal',
    'switch',
    '--terminal',
    trimmed,
    '--environment',
    'local',
    '--json'
  ])) as {
    ok?: boolean
    result?: { focus?: { navigated?: boolean } }
  } | null
  if (!payload?.ok) return false
  if (payload.result?.focus && payload.result.focus.navigated === false) return false
  return true
}

/**
 * Asks Orca to open/activate a Git worktree workspace via `orca worktree activate`.
 * Safe fallback when Host API `workspace.open` fails or is unavailable.
 * Distinguishes real worktree IDs from fallback filesystem paths and falls back to `path:` when `id:` fails.
 */
export async function activateWorktreeLocal(
  runner: BoundedCliRunner,
  target: { worktreeId?: string | null; path?: string | null }
): Promise<boolean> {
  const rawWtId = typeof target.worktreeId === 'string' ? target.worktreeId.trim() : ''
  const rawPath = typeof target.path === 'string' ? target.path.trim() : ''
  const isSafe = (val: string) =>
    val.length > 0 && !val.startsWith('-') && !/[\x00-\x1f\x7f]/.test(val)
  const looksLikeFsPath = (val: string) =>
    val === rawPath || val.startsWith('/') || /^[a-zA-Z]:[\\/]/.test(val)

  const selectors: string[] = []
  const pushUnique = (sel: string) => {
    if (sel && !selectors.includes(sel)) selectors.push(sel)
  }

  if (isSafe(rawWtId) && !rawWtId.startsWith('folder:')) {
    if (looksLikeFsPath(rawWtId)) {
      pushUnique(`path:${rawWtId}`)
    } else if (rawWtId.startsWith('id:') || rawWtId.startsWith('identity:') || rawWtId.startsWith('path:')) {
      pushUnique(rawWtId)
    } else {
      pushUnique(`id:${rawWtId}`)
    }
  }
  if (isSafe(rawPath)) {
    pushUnique(`path:${rawPath}`)
  }
  if (selectors.length === 0) return false

  for (const selector of selectors) {
    try {
      const payload = (await runner.runJson([
        'worktree',
        'activate',
        '--worktree',
        selector,
        '--environment',
        'local',
        '--json'
      ])) as {
        ok?: boolean
        result?: { activated?: boolean }
      } | null
      if (payload?.ok && payload.result?.activated !== false) {
        return true
      }
    } catch {
      // Try next deduplicated selector candidate (e.g. path:<rawPath>)
    }
  }
  return false
}

export interface CloseBotChatsLocalResult {
  ok: boolean
  closedIds: string[]
  tabClosedIds: string[]
  refused: Array<{ id: string; reason: string }>
  error?: string
}

const botChatsCloseSupportCache = new WeakMap<BoundedCliRunner, boolean>()

function extractCliErrorMessage(error: unknown): string {
  if (typeof error === 'string') return error.trim()
  if (error && typeof error === 'object') {
    const rec = error as { message?: unknown; error?: unknown; code?: unknown }
    if (typeof rec.message === 'string' && rec.message.trim()) {
      return rec.message.trim()
    }
    if (typeof rec.error === 'string' && rec.error.trim()) {
      return rec.error.trim()
    }
    if (typeof rec.code === 'string' && rec.code.trim()) {
      return rec.code.trim()
    }
  }
  return ''
}

/**
 * Zero-arg capability probe for `orca bot chats close`.
 * Caches definitive CLI answers (`Missing <chat-id>` => true, `Unknown command` => false)
 * per runner instance, while NEVER caching transient spawn/abort/timeout failures.
 */
export async function detectBotChatsCloseSupport(runner: BoundedCliRunner): Promise<boolean> {
  const cached = botChatsCloseSupportCache.get(runner)
  if (cached !== undefined) return cached

  try {
    const payload = (await runner.runJson(
      ['bot', 'chats', 'close', '--json'],
      DEFAULT_CLI_TIMEOUT_MS,
      { allowNonZeroJson: true }
    )) as { ok?: unknown; error?: unknown } | null

    if (payload && typeof payload === 'object') {
      const errMsg = extractCliErrorMessage(payload.error)
      if (/missing\s*<chat-id>|missing.*chat/i.test(errMsg)) {
        botChatsCloseSupportCache.set(runner, true)
        return true
      }
      if (/unknown\s+command/i.test(errMsg)) {
        botChatsCloseSupportCache.set(runner, false)
        return false
      }
      if (payload.ok === true) {
        botChatsCloseSupportCache.set(runner, true)
        return true
      }
    }
    return false
  } catch {
    return false
  }
}

/**
 * Closes up to 100 validated local Bot Chat IDs using repeatable `--chat <id>` flags (no `--`).
 * Parses non-zero stdout JSON safely and only treats explicit `status === 'closed'` as closed.
 */
export async function closeBotChatsLocal(
  runner: BoundedCliRunner,
  botName: string,
  chatIds: readonly string[]
): Promise<CloseBotChatsLocalResult> {
  const seen = new Set<string>()
  const normalizedIds: string[] = []
  for (const rawId of chatIds) {
    const clean = normalizeBotChatCloseId(rawId)
    if (!clean || seen.has(clean)) continue
    seen.add(clean)
    normalizedIds.push(clean)
    if (normalizedIds.length >= BOT_CHAT_BATCH_CLOSE_CAP) break
  }

  if (normalizedIds.length === 0) {
    return { ok: false, closedIds: [], tabClosedIds: [], refused: [] }
  }

  const args = [
    'bot',
    'chats',
    'close',
    ...normalizedIds.flatMap((id) => ['--chat', id]),
    '--bot',
    botName,
    '--environment',
    'local',
    '--json'
  ]

  const payload = (await runner.runJson(args, BOT_CHAT_CLOSE_TIMEOUT_MS, {
    allowNonZeroJson: true
  })) as {
    ok?: boolean
    error?: unknown
    result?: { chats?: unknown[] }
  } | null

  const errMsg = extractCliErrorMessage(payload?.error)
  if (errMsg && /unknown\s+command/i.test(errMsg)) {
    botChatsCloseSupportCache.set(runner, false)
    return { ok: false, closedIds: [], tabClosedIds: [], refused: [], error: errMsg }
  }

  const rawChats = Array.isArray(payload?.result?.chats) ? payload!.result!.chats : null
  if (!rawChats) {
    return {
      ok: false,
      closedIds: [],
      tabClosedIds: [],
      refused: [],
      error: errMsg || 'Invalid close response'
    }
  }

  const closedIds: string[] = []
  const tabClosedIds: string[] = []
  const refused: Array<{ id: string; reason: string }> = []
  for (const entry of rawChats) {
    if (!entry || typeof entry !== 'object') continue
    const rec = entry as Record<string, unknown>
    const id =
      typeof rec.chatId === 'string' && rec.chatId.trim()
        ? rec.chatId.trim()
        : typeof rec.id === 'string' && rec.id.trim()
          ? rec.id.trim()
          : typeof rec.chat_id === 'string' && rec.chat_id.trim()
            ? rec.chat_id.trim()
            : ''
    if (!id) continue
    const status = typeof rec.status === 'string' ? rec.status.trim() : ''
    const reason = typeof rec.reason === 'string' ? rec.reason.trim() : ''
    if (status === 'closed') {
      closedIds.push(id)
    } else if (status === 'tab-closed') {
      tabClosedIds.push(id)
    } else {
      refused.push({ id, reason: reason || status || 'refused' })
    }
  }

  const ok =
    Boolean(payload?.ok) ||
    closedIds.length > 0 ||
    tabClosedIds.length > 0 ||
    refused.length > 0
  return {
    ok,
    closedIds,
    tabClosedIds,
    refused,
    ...(errMsg && !ok ? { error: errMsg } : {})
  }
}

const NUMERIC_EVENT_ID_RE = /^e(\d+)$/

function getRawEventId(ev: unknown): string {
  if (!ev || typeof ev !== 'object') return ''
  const id = (ev as Record<string, unknown>).id
  return typeof id === 'string' ? id.trim() : ''
}

function appendUniqueRawEvents(
  target: unknown[],
  incoming: readonly unknown[],
  seenIds: Set<string>
): void {
  for (const ev of incoming) {
    const id = getRawEventId(ev)
    if (id) {
      if (seenIds.has(id)) continue
      seenIds.add(id)
    }
    target.push(ev)
  }
}

/**
 * On-demand single-item inspection via `orca bot item show <n> [--after <eventId>] --environment local --json`.
 * Never called on background polling hot paths.
 * Handles Orca's 50-event ascending pagination safely:
 * - Single-jumps via `--after e<n-1>` when `item.question.eventId` is beyond page 1.
 * - Falls back to bounded `nextCursor` pagination with cycle & flag-injection guards.
 * - When `question.eventId` is absent and `nextCursor` exists, paginates to the tail so
 *   reverse scanning never picks stale page-1 events.
 */
export async function fetchBotItemShowRawLocal(
  runner: BoundedCliRunner,
  itemNumber: number
): Promise<unknown> {
  if (!Number.isSafeInteger(itemNumber) || itemNumber <= 0) {
    throw new Error('Invalid itemNumber')
  }

  const runShow = (afterEventId?: string) => {
    const args = ['bot', 'item', 'show', String(itemNumber)]
    if (afterEventId) {
      args.push('--after', afterEventId)
    }
    args.push('--environment', 'local', '--json')
    return runner.runJson(args, DEFAULT_CLI_TIMEOUT_MS, { allowNonZeroJson: true })
  }

  const page1 = (await runShow()) as {
    ok?: unknown
    result?: {
      item?: Record<string, unknown>
      events?: unknown[]
      nextCursor?: unknown
    }
  } | null

  if (
    !page1 ||
    typeof page1 !== 'object' ||
    page1.ok !== true ||
    !page1.result ||
    typeof page1.result !== 'object' ||
    !page1.result.item ||
    typeof page1.result.item !== 'object'
  ) {
    return page1
  }

  const item = page1.result.item
  const rawStatus = typeof item.status === 'string' ? item.status.trim().toLowerCase() : ''
  if (rawStatus !== 'needs_you' && rawStatus !== 'needs-you') {
    return page1
  }

  const firstCursor = normalizeSafeCliCursor(page1.result.nextCursor)
  if (!firstCursor) {
    return page1
  }

  const page1Events = Array.isArray(page1.result.events) ? page1.result.events : []
  const mergedEvents: unknown[] = []
  const seenEventIds = new Set<string>()
  appendUniqueRawEvents(mergedEvents, page1Events, seenEventIds)

  const questionObj =
    item.question && typeof item.question === 'object'
      ? (item.question as Record<string, unknown>)
      : null
  const questionEventId =
    typeof questionObj?.eventId === 'string' && questionObj.eventId.trim()
      ? questionObj.eventId.trim()
      : null

  let latestItem: Record<string, unknown> = item
  const seenCursors = new Set<string>()

  // Fast path A: explicit question.eventId
  if (questionEventId) {
    if (seenEventIds.has(questionEventId)) {
      return page1
    }

    const numMatch = NUMERIC_EVENT_ID_RE.exec(questionEventId)
    if (numMatch) {
      const targetNum = Number(numMatch[1])
      if (Number.isSafeInteger(targetNum) && targetNum >= 2) {
        const jumpAfter = `e${targetNum - 1}`
        try {
          const jumped = (await runShow(jumpAfter)) as {
            ok?: unknown
            result?: { item?: Record<string, unknown>; events?: unknown[] }
          } | null
          if (jumped?.ok === true && jumped.result && Array.isArray(jumped.result.events)) {
            if (jumped.result.item && typeof jumped.result.item === 'object') {
              latestItem = jumped.result.item
            }
            const jumpedIds = new Set<string>()
            for (const ev of jumped.result.events) {
              const id = getRawEventId(ev)
              if (id) jumpedIds.add(id)
            }
            if (jumpedIds.has(questionEventId)) {
              appendUniqueRawEvents(mergedEvents, jumped.result.events, seenEventIds)
              return {
                ...page1,
                result: {
                  ...page1.result,
                  item: latestItem,
                  events: mergedEvents
                }
              }
            }
          }
        } catch {
          // Fall through to bounded nextCursor pagination below
        }
      }
    }

    // Fallback bounded pagination along nextCursor until questionEventId is found
    let cursor: string | null = firstCursor
    for (let page = 0; page < BOT_ITEM_SHOW_MAX_EXTRA_PAGES && cursor; page += 1) {
      if (seenCursors.has(cursor)) break
      seenCursors.add(cursor)
      let nextPayload: {
        ok?: unknown
        result?: { item?: Record<string, unknown>; events?: unknown[]; nextCursor?: unknown }
      } | null
      try {
        nextPayload = (await runShow(cursor)) as typeof nextPayload
      } catch {
        break
      }
      if (!nextPayload || nextPayload.ok !== true || !nextPayload.result) break
      if (nextPayload.result.item && typeof nextPayload.result.item === 'object') {
        latestItem = nextPayload.result.item
      }
      const nextEvents = Array.isArray(nextPayload.result.events) ? nextPayload.result.events : []
      appendUniqueRawEvents(mergedEvents, nextEvents, seenEventIds)
      if (seenEventIds.has(questionEventId)) {
        break
      }
      cursor = normalizeSafeCliCursor(nextPayload.result.nextCursor)
    }

    return {
      ...page1,
      result: {
        ...page1.result,
        item: latestItem,
        events: mergedEvents
      }
    }
  }

  // Path B: no explicit question.eventId — paginate along nextCursor to the tail
  let cursor: string | null = firstCursor
  let truncatedAtCap = false

  for (let page = 0; page < BOT_ITEM_SHOW_MAX_EXTRA_PAGES && cursor; page += 1) {
    if (seenCursors.has(cursor)) {
      cursor = null
      break
    }
    seenCursors.add(cursor)
    let nextPayload: {
      ok?: unknown
      error?: unknown
      result?: { item?: Record<string, unknown>; events?: unknown[]; nextCursor?: unknown }
    } | null
    try {
      nextPayload = (await runShow(cursor)) as typeof nextPayload
    } catch (err) {
      // Fail-closed: never return an incomplete prefix that could resurrect an ancient page-1 ask.
      return {
        ok: false,
        error: extractCliErrorMessage(err) || 'Failed to paginate bot item show events'
      }
    }
    if (
      !nextPayload ||
      nextPayload.ok !== true ||
      !nextPayload.result ||
      !Array.isArray(nextPayload.result.events)
    ) {
      return {
        ok: false,
        error: extractCliErrorMessage(nextPayload?.error) || 'Incomplete bot item show page'
      }
    }
    if (nextPayload.result.item && typeof nextPayload.result.item === 'object') {
      latestItem = nextPayload.result.item
    }
    const nextEvents = nextPayload.result.events
    appendUniqueRawEvents(mergedEvents, nextEvents, seenEventIds)
    cursor = normalizeSafeCliCursor(nextPayload.result.nextCursor)
    if (page === BOT_ITEM_SHOW_MAX_EXTRA_PAGES - 1 && cursor && !seenCursors.has(cursor)) {
      truncatedAtCap = true
    }
  }

  // If more pages remain beyond the cap, attempt one tail jump via lastEventId and return ONLY
  // tail events so reverse-scan never crosses an unfetched gap into ancient page-1 events.
  // If tail-jump is unavailable or fails, return `events: []` (safe fallback to item.question.text).
  if (truncatedAtCap) {
    const rawLastEventId =
      typeof latestItem.lastEventId === 'string' ? latestItem.lastEventId.trim() : ''
    const lastNumMatch = NUMERIC_EVENT_ID_RE.exec(rawLastEventId)
    if (lastNumMatch) {
      const lastNum = Number(lastNumMatch[1])
      if (Number.isSafeInteger(lastNum) && lastNum > 50) {
        const tailAfter = `e${Math.max(1, lastNum - 50)}`
        try {
          const tailPayload = (await runShow(tailAfter)) as {
            ok?: unknown
            result?: { item?: Record<string, unknown>; events?: unknown[] }
          } | null
          if (
            tailPayload?.ok === true &&
            tailPayload.result &&
            Array.isArray(tailPayload.result.events) &&
            tailPayload.result.events.length > 0
          ) {
            if (tailPayload.result.item && typeof tailPayload.result.item === 'object') {
              latestItem = tailPayload.result.item
            }
            return {
              ...page1,
              result: {
                ...page1.result,
                item: latestItem,
                events: tailPayload.result.events
              }
            }
          }
        } catch {
          // Fall through to empty events below (never return middle-page events)
        }
      }
    }
    return {
      ...page1,
      result: {
        ...page1.result,
        item: latestItem,
        events: []
      }
    }
  }

  return {
    ...page1,
    result: {
      ...page1.result,
      item: latestItem,
      events: mergedEvents
    }
  }
}

export type FetchAgentShowResult =
  | { ok: true; mounted: boolean }
  | { ok: false; error: string }

const AGENT_SESSION_NOT_FOUND_RE = /not\s+found|no\s+such|unknown\s+session|unmounted/i

/**
 * Checks whether a bot chat session is currently mounted via `orca agent show --id orca_session_id:<id>`.
 * Uses named `--id` flag only; never spawns `bot chats open`.
 */
export async function fetchAgentShowLocal(
  runner: BoundedCliRunner,
  chatId: string
): Promise<FetchAgentShowResult> {
  const cleanId = normalizeChatSessionId(chatId)
  if (!cleanId) {
    return { ok: true, mounted: false }
  }
  try {
    const payload = (await runner.runJson(
      [
        'agent',
        'show',
        '--id',
        `orca_session_id:${cleanId}`,
        '--environment',
        'local',
        '--json'
      ],
      DEFAULT_CLI_TIMEOUT_MS,
      { allowNonZeroJson: true }
    )) as {
      ok?: unknown
      error?: unknown
      result?: { places?: unknown }
    } | null

    if (!payload || typeof payload !== 'object') {
      return { ok: false, error: 'Invalid agent show response' }
    }
    if (payload.ok !== true) {
      const errMsg = extractCliErrorMessage(payload.error)
      if (errMsg && AGENT_SESSION_NOT_FOUND_RE.test(errMsg)) {
        return { ok: true, mounted: false }
      }
      return { ok: false, error: errMsg || 'agent show failed' }
    }
    const places = Array.isArray(payload.result?.places) ? payload.result!.places : []
    return { ok: true, mounted: places.length > 0 }
  } catch (err) {
    return {
      ok: false,
      error: extractCliErrorMessage(err) || 'Failed to execute agent show'
    }
  }
}

export type SendAgentMessageResult =
  | { ok: true; requestId: string }
  | { ok: false; uncertain: true; error: string }

/**
 * Sends a sanitized reply into a mounted Orca bot chat via named `--id` and `--text` flags ONLY.
 * Strictly forbids positional args, `--retry-request`, and `--now`. Zero auto-retries.
 */
export async function sendAgentMessageLocal(
  runner: BoundedCliRunner,
  chatId: string,
  text: string
): Promise<SendAgentMessageResult> {
  const cleanId = normalizeChatSessionId(chatId)
  if (!cleanId) {
    return { ok: false, uncertain: true, error: 'Invalid target chatId' }
  }
  try {
    const payload = (await runner.runJson(
      [
        'agent',
        'send',
        '--id',
        `orca_session_id:${cleanId}`,
        '--text',
        text,
        '--environment',
        'local',
        '--json'
      ],
      AGENT_SEND_TIMEOUT_MS,
      { allowNonZeroJson: true }
    )) as {
      id?: unknown
      ok?: unknown
      error?: unknown
      result?: { requestId?: unknown; accepted?: unknown }
    } | null

    if (payload && typeof payload === 'object' && payload.ok === true) {
      if (payload.result && payload.result.accepted === false) {
        return { ok: false, uncertain: true, error: 'Agent send was not accepted' }
      }
      const rawReqId =
        typeof payload.result?.requestId === 'string' && payload.result.requestId.trim()
          ? payload.result.requestId.trim()
          : typeof payload.id === 'string' && payload.id.trim()
            ? payload.id.trim()
            : 'sent'
      return { ok: true, requestId: rawReqId }
    }
    const errMsg = extractCliErrorMessage(payload?.error)
    return {
      ok: false,
      uncertain: true,
      error: errMsg || 'Uncertain agent send response'
    }
  } catch (err) {
    return {
      ok: false,
      uncertain: true,
      error: extractCliErrorMessage(err) || 'Agent send failed or timed out'
    }
  }
}

export interface OpenPluginPanelResult {
  ok: boolean
  errorCode?: string
  error?: string
}

function extractCliErrorCode(raw: unknown): string | undefined {
  if (!raw || typeof raw !== 'object') return undefined
  const rec = raw as Record<string, unknown>
  if (typeof rec.code === 'string' && rec.code.trim()) return rec.code.trim()
  if (typeof rec.errorCode === 'string' && rec.errorCode.trim()) return rec.errorCode.trim()
  return undefined
}

/**
 * Resolves this plugin's local `pluginKey` via `orca plugin list --environment local --json`.
 * Matches `id === pluginId`, `pluginKey === pluginId`, `pluginKey.endsWith('.' + pluginId)`,
 * or panel id `'fleet'` under Bot Fleet, preferring a running instance when multiple exist.
 */
export async function resolvePluginKeyLocal(
  runner: BoundedCliRunner,
  pluginId = 'bot-fleet'
): Promise<string | null> {
  try {
    const payload = (await runner.runJson(
      ['plugin', 'list', '--environment', 'local', '--json'],
      DEFAULT_CLI_TIMEOUT_MS,
      { allowNonZeroJson: true }
    )) as {
      ok?: unknown
      result?: { plugins?: unknown[] }
    } | null

    const rawPlugins = Array.isArray(payload?.result?.plugins) ? payload!.result!.plugins : []
    const suffix = `.${pluginId}`
    const matches: Array<{ key: string; rank: number }> = []

    for (const entry of rawPlugins) {
      if (!entry || typeof entry !== 'object') continue
      const rec = entry as Record<string, unknown>
      const pluginKey = typeof rec.pluginKey === 'string' ? rec.pluginKey.trim() : ''
      if (!pluginKey) continue

      const id = typeof rec.id === 'string' ? rec.id.trim() : ''
      const status = typeof rec.status === 'string' ? rec.status.trim() : ''
      const panels = Array.isArray(rec.panels) ? rec.panels : []
      const hasFleetPanel = panels.some(
        (p) => Boolean(p && typeof p === 'object' && (p as Record<string, unknown>).id === 'fleet')
      )

      const matched =
        id === pluginId ||
        pluginKey === pluginId ||
        pluginKey.endsWith(suffix) ||
        (hasFleetPanel && typeof rec.name === 'string' && rec.name.trim().toLowerCase() === 'bot fleet')

      if (!matched) continue
      const rank = (status === 'running' ? 4 : 0) + (id === pluginId || pluginKey.endsWith(suffix) ? 2 : 0) + (hasFleetPanel ? 1 : 0)
      matches.push({ key: pluginKey, rank })
    }

    if (matches.length === 0) return null
    matches.sort((a, b) => b.rank - a.rank)
    return matches[0].key
  } catch {
    return null
  }
}

/**
 * Opens a plugin panel idempotently in Orca's right sidebar via
 * `orca plugin open <pluginKey> --panel <panelId> --environment local --json`.
 * Never uses `sidebar.right.toggle`.
 */
export async function openPluginPanelLocal(
  runner: BoundedCliRunner,
  options?: {
    pluginKey?: string | null
    panelId?: string
    pluginId?: string
  }
): Promise<OpenPluginPanelResult> {
  const panelId = options?.panelId?.trim() || 'fleet'
  const pluginKey =
    options?.pluginKey?.trim() || (await resolvePluginKeyLocal(runner, options?.pluginId ?? 'bot-fleet'))

  if (!pluginKey) {
    return {
      ok: false,
      errorCode: 'plugin_not_found',
      error: 'Unable to resolve Bot Fleet pluginKey'
    }
  }

  try {
    const payload = (await runner.runJson(
      ['plugin', 'open', pluginKey, '--panel', panelId, '--environment', 'local', '--json'],
      DEFAULT_CLI_TIMEOUT_MS,
      { allowNonZeroJson: true }
    )) as {
      ok?: unknown
      code?: unknown
      errorCode?: unknown
      error?: unknown
    } | null

    if (payload && typeof payload === 'object' && payload.ok === true) {
      return { ok: true }
    }

    const errMsg = extractCliErrorMessage(payload?.error)
    const rawCode =
      extractCliErrorCode(payload?.error) ??
      extractCliErrorCode(payload) ??
      (errMsg && /no_workspace/i.test(errMsg) ? 'no_workspace' : undefined)

    return {
      ok: false,
      ...(rawCode ? { errorCode: rawCode } : {}),
      ...(errMsg ? { error: errMsg } : { error: 'plugin open failed' })
    }
  } catch (err) {
    const errMsg = extractCliErrorMessage(err) || 'Failed to execute plugin open'
    const rawCode =
      extractCliErrorCode(err) ?? (/no_workspace/i.test(errMsg) ? 'no_workspace' : undefined)
    return {
      ok: false,
      ...(rawCode ? { errorCode: rawCode } : {}),
      error: errMsg
    }
  }
}
