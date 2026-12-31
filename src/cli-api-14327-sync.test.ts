import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { describe, it } from 'node:test'
import type { OrcaWorkerApi, PluginEventName, PluginEvents } from 'orca/worker'
import * as botChatsMod from './bot-chats.ts'
import * as collabMod from './collab.ts'
import * as needsYouMod from './needs-you-reply.ts'
import * as orcaCliMod from './orca-cli.ts'
import { BoundedCliRunner, type CliExecJsonFn } from './orca-cli.ts'
import {
  CardDetailController,
  type CardDetailCallbacks
} from './panel/card-detail.ts'
import { MESSAGES, SUPPORTED_LOCALES, getMessages } from './panel/i18n.ts'
import { buildSquadGraph } from './panel/squad-graph.ts'
import type {
  FleetBotChatItem,
  FleetBotNode,
  FleetCloseBotChatsResponse,
  FleetItemDetailSuccess,
  FleetSnapshot
} from './protocol.ts'
import { FleetEngine } from './worker.ts'
import * as workerMod from './worker.ts'

const BASE_NOW = 1_767_000_000_000
const REPO_ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..')

interface FakeBotSpec {
  id: string
  dir: string
  name: string
  agent?: string
  specialty?: string
}

function createFakeOrcaEnv(options?: {
  api?: { major: number; minor: number }
  workspaces?: Array<{
    id: string
    kind: 'worktree' | 'folder'
    name: string
    path: string
    branch: string | null
    hostId: string | null
    status?: {
      state: 'working' | 'permission' | 'done' | 'active' | 'inactive'
      unread: boolean
      terminalCount: number
      lastActivityAt: number | null
    }
  }>
  hostCall?: (method: string, params?: unknown) => Promise<unknown>
  supportedMethods?: ReadonlySet<string>
}) {
  const storage = new Map<string, unknown>()
  const handlers = new Map<string, (input: unknown, ctx: { panel: { id: string } }) => unknown>()
  const posts: Array<{ event: string; payload: unknown }> = []
  const hostCalls: Array<{ method: string; params: unknown }> = []
  const supported =
    options?.supportedMethods ??
    new Set(['workspace.list', 'workspace.open', 'terminal.focus', 'agents.list'])

  const api = options?.api ?? { major: 1, minor: 10 }
  const orca = {
    api,
    log: () => {},
    storage: {
      get: async (k: string) => (storage.has(k) ? storage.get(k) : null),
      set: async (k: string, v: unknown) => {
        storage.set(k, v)
      },
      delete: async (k: string) => {
        storage.delete(k)
      },
      keys: async () => [...storage.keys()]
    },
    host: {
      has: (method: string) => supported.has(method),
      call: async (method: string, params?: unknown) => {
        hostCalls.push({ method, params })
        if (options?.hostCall) {
          return await options.hostCall(method, params)
        }
        if (method === 'workspace.list') {
          return { workspaces: options?.workspaces ?? [], truncated: false }
        }
        if (method === 'agents.list') {
          return { agents: [] }
        }
        return { ok: true }
      }
    },
    events: {
      on: (_event: PluginEventName, _cb: (ev: PluginEvents[PluginEventName]) => void) => ({
        dispose: () => {}
      })
    },
    panels: {
      handle: (name: string, fn: (input: unknown, ctx: { panel: { id: string } }) => unknown) => {
        handlers.set(name, fn)
        return { dispose: () => handlers.delete(name) }
      },
      post: (event: string, payload: unknown) => {
        posts.push({ event, payload })
      }
    }
  } as unknown as OrcaWorkerApi

  const request = async <T = unknown>(
    name: string,
    input?: unknown,
    panelId = 'panel-1'
  ): Promise<T> => {
    const fn = handlers.get(name)
    if (!fn) throw new Error(`Missing RPC handler: ${name}`)
    return (await fn(input, { panel: { id: panelId } })) as T
  }

  return { orca, request, posts, hostCalls }
}

async function withTempFleetEngine(
  bots: readonly FakeBotSpec[],
  nowRef: { value: number },
  cliExecFn: CliExecJsonFn,
  run: (ctx: {
    engine: FleetEngine
    botPaths: Map<string, string>
    request: <T = unknown>(name: string, input?: unknown, panelId?: string) => Promise<T>
    hostCalls: Array<{ method: string; params: unknown }>
  }) => Promise<void>,
  orcaOptions?: Parameters<typeof createFakeOrcaEnv>[0]
): Promise<void> {
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'bf-14327-'))
  const botsRoot = path.join(tmpRoot, 'bots')
  const appSupportDir = path.join(tmpRoot, 'support')
  fs.mkdirSync(botsRoot, { recursive: true })
  fs.mkdirSync(appSupportDir, { recursive: true })

  const botPaths = new Map<string, string>()
  for (const spec of bots) {
    const dirPath = path.join(botsRoot, spec.dir)
    fs.mkdirSync(dirPath, { recursive: true })
    fs.writeFileSync(
      path.join(dirPath, 'bot.json'),
      JSON.stringify({
        id: spec.id,
        name: spec.name,
        agent: spec.agent ?? 'antigravity'
      })
    )
    if (spec.specialty) {
      fs.writeFileSync(path.join(dirPath, 'SOUL.md'), `${spec.specialty}\n`)
    }
    botPaths.set(spec.id, fs.realpathSync(dirPath))
  }

  const fake = createFakeOrcaEnv(orcaOptions)
  const engine = new FleetEngine(fake.orca, {
    botsRoot,
    appSupportDir,
    cliExecFn,
    now: () => nowRef.value,
    enableWatchers: false,
    reconcileIntervalMs: 60_000,
    patchDebounceMs: 5
  })
  await engine.start()
  try {
    await run({
      engine,
      botPaths,
      request: fake.request,
      hostCalls: fake.hostCalls
    })
  } finally {
    engine.dispose()
    fs.rmSync(tmpRoot, { recursive: true, force: true })
  }
}

describe('PR-A Orca 1.4.327 API/CLI zero-permission robustness & speed optimizations', () => {
  // ==========================================================================
  // 1. bot item show pagination & single-jump to latest ask
  // ==========================================================================
  describe('1. bot item show pagination & single-jump (--after)', () => {
    it('single-jumps via --after e<n-1> when item.question.eventId is beyond page 1 and preserves structured ask + basename attachments', async () => {
      const seenArgs: string[][] = []
      const runner = new BoundedCliRunner({
        execFn: async (args) => {
          seenArgs.push([...args])
          const afterIdx = args.indexOf('--after')
          if (afterIdx < 0) {
            return {
              ok: true,
              result: {
                item: {
                  number: 1144,
                  status: 'needs_you',
                  version: 12,
                  title: 'Long-lived release item',
                  owner: { botId: 'bot-a' },
                  chat: { id: 'chat:11111111-2222-3333-4444-555555555555' },
                  question: { eventId: 'e15302', text: 'Fallback prompt' },
                  lastEventId: 'e15302'
                },
                events: [
                  {
                    id: 'e14997',
                    kind: 'commented',
                    actor: { kind: 'bot' },
                    data: { text: 'Ancient page 1 event' }
                  }
                ],
                nextCursor: 'e15130'
              }
            }
          }
          assert.equal(args[afterIdx + 1], 'e15301')
          return {
            ok: true,
            result: {
              item: {
                number: 1144,
                status: 'needs_you',
                version: 12,
                title: 'Long-lived release item',
                owner: { botId: 'bot-a' },
                chat: { id: 'chat:11111111-2222-3333-4444-555555555555' },
                question: { eventId: 'e15302', text: 'Fallback prompt' },
                lastEventId: 'e15302'
              },
              events: [
                {
                  id: 'e15302',
                  kind: 'asked',
                  actor: { kind: 'bot' },
                  data: {
                    files: [{ path: '/Users/alice/secret/release-checklist.md' }],
                    ask: {
                      context: 'See @"/Users/alice/secret/diff.html" for summary',
                      questions: [
                        {
                          prompt: 'Ship PR-A?',
                          multi: false,
                          recommended: 0,
                          options: [
                            { label: 'Approve', detail: 'Proceed with release' },
                            { label: 'Hold', detail: 'Wait for QA' }
                          ]
                        }
                      ]
                    }
                  }
                }
              ],
              nextCursor: null
            }
          }
        }
      })

      try {
        const raw = await orcaCliMod.fetchBotItemShowRawLocal(runner, 1144)
        assert.equal(seenArgs.length, 2, 'Should single-jump in exactly 2 CLI calls')
        assert.equal(seenArgs[1].includes('--cursor'), false, 'Must NEVER pass unknown --cursor flag')
        assert.deepEqual(seenArgs[1], [
          'bot',
          'item',
          'show',
          '1144',
          '--after',
          'e15301',
          '--environment',
          'local',
          '--json'
        ])

        const detail = needsYouMod.parseBotItemDetail(raw, 'bot-a', 1144)
        assert.equal(detail.ok, true)
        if (!detail.ok) return
        assert.equal(detail.mode, 'structured')
        assert.equal(detail.askEventId, 'e15302')
        assert.equal(detail.questions.length, 1)
        assert.equal(detail.questions[0].prompt, 'Ship PR-A?')
        assert.deepEqual(detail.attachments.names, ['release-checklist.md', 'diff.html'])
        assert.equal(detail.context.includes('/Users/alice'), false)

        // Cross-bot ownership guard still enforced
        const mismatch = needsYouMod.parseBotItemDetail(raw, 'bot-other', 1144)
        assert.equal(mismatch.ok, false)
        if (!mismatch.ok) assert.equal(mismatch.code, 'ownership_mismatch')
      } finally {
        runner.dispose()
      }
    })

    it('falls back to bounded nextCursor pagination with cycle guard when single-jump misses, and paginates to tail when question.eventId is absent', async () => {
      const seenArgs: string[][] = []
      const runner = new BoundedCliRunner({
        execFn: async (args) => {
          seenArgs.push([...args])
          const afterIdx = args.indexOf('--after')
          const after = afterIdx >= 0 ? args[afterIdx + 1] : null
          // Case without question.eventId: page 1 has old ask, page 2 has owner reply + fresh ask
          if (after === null) {
            return {
              ok: true,
              result: {
                item: {
                  number: 2001,
                  status: 'needs_you',
                  version: 5,
                  title: 'No explicit eventId',
                  owner: { botId: 'bot-a' },
                  question: { text: 'Latest question' },
                  lastEventId: 'e120'
                },
                events: [
                  {
                    id: 'e10',
                    kind: 'asked',
                    actor: { kind: 'bot' },
                    data: {
                      ask: {
                        questions: [
                          {
                            prompt: 'STALE PAGE 1 QUESTION',
                            multi: false,
                            options: [{ label: 'Old', detail: '' }]
                          }
                        ]
                      }
                    }
                  }
                ],
                nextCursor: 'e50'
              }
            }
          }
          if (after === 'e50') {
            return {
              ok: true,
              result: {
                item: {
                  number: 2001,
                  status: 'needs_you',
                  version: 5,
                  title: 'No explicit eventId',
                  owner: { botId: 'bot-a' },
                  question: { text: 'Latest question' },
                  lastEventId: 'e120'
                },
                events: [
                  { id: 'e80', kind: 'commented', actor: { kind: 'owner' }, data: { text: 'Old answer' } },
                  { id: 'e90', kind: 'status', actor: { kind: 'bot' }, data: { to: 'in_progress' } },
                  { id: 'e100', kind: 'status', actor: { kind: 'bot' }, data: { to: 'needs_you' } },
                  {
                    id: 'e120',
                    kind: 'commented',
                    actor: { kind: 'bot' },
                    data: { text: 'Latest free-text follow-up' }
                  }
                ],
                // Deliberate cyclic cursor to test loop guard
                nextCursor: 'e50'
              }
            }
          }
          throw new Error(`Unexpected --after ${after}`)
        }
      })

      try {
        const raw = await orcaCliMod.fetchBotItemShowRawLocal(runner, 2001)
        assert.equal(seenArgs.length, 2, 'Cyclic nextCursor must stop immediately without infinite loop')
        const detail = needsYouMod.parseBotItemDetail(raw, 'bot-a', 2001) as FleetItemDetailSuccess
        assert.equal(detail.ok, true)
        assert.equal(detail.mode, 'free_text', 'Must NOT resurrect stale page-1 structured ask across owner/in_progress boundary')
        assert.equal(detail.askEventId, 'e120')
        assert.equal(detail.context, 'Latest free-text follow-up')
      } finally {
        runner.dispose()
      }
    })
  })

  // ==========================================================================
  // 2. orchestration worker-list --terminal-state active + bounded pagination
  // ==========================================================================
  describe('2. orchestration worker-list --terminal-state active', () => {
    it('passes --terminal-state active and follows bounded nextCursor pages with deduplication', async () => {
      const seenArgs: string[][] = []
      const runner = new BoundedCliRunner({
        execFn: async (args) => {
          seenArgs.push([...args])
          const cursorIdx = args.indexOf('--cursor')
          if (cursorIdx < 0) {
            return {
              ok: true,
              result: {
                workers: [
                  {
                    dispatchId: 'ctx_1',
                    taskId: 'task_1',
                    state: 'working',
                    outcome: 'in_progress',
                    liveness: 'live',
                    agent: 'codex',
                    terminal: 'term_1',
                    terminalState: 'active',
                    workspace: 'wt::/tmp/w1',
                    host: 'local'
                  }
                ],
                nextCursor: 'cur_page_2'
              }
            }
          }
          assert.equal(args[cursorIdx + 1], 'cur_page_2')
          return {
            ok: true,
            result: {
              workers: [
                {
                  dispatchId: 'ctx_1',
                  taskId: 'task_1',
                  state: 'working',
                  outcome: 'in_progress',
                  liveness: 'live',
                  agent: 'codex',
                  terminal: 'term_1',
                  terminalState: 'active',
                  workspace: 'wt::/tmp/w1',
                  host: 'local'
                },
                {
                  dispatchId: 'ctx_2',
                  taskId: 'task_2',
                  state: 'working',
                  outcome: 'in_progress',
                  liveness: 'live',
                  agent: 'claude',
                  terminal: 'term_2',
                  terminalState: 'active',
                  workspace: 'wt::/tmp/w2',
                  host: 'local'
                }
              ],
              nextCursor: null
            }
          }
        }
      })

      try {
        const workers = await orcaCliMod.fetchOrchestrationWorkersLocal(runner)
        assert.equal(seenArgs.length, 2)
        assert.deepEqual(seenArgs[0], [
          'orchestration',
          'worker-list',
          '--terminal-state',
          'active',
          '--environment',
          'local',
          '--json'
        ])
        assert.deepEqual(seenArgs[1], [
          'orchestration',
          'worker-list',
          '--terminal-state',
          'active',
          '--cursor',
          'cur_page_2',
          '--environment',
          'local',
          '--json'
        ])
        assert.equal(workers.length, 2, 'Must deduplicate overlapping dispatchId across pages')
        assert.deepEqual(
          workers.map((w) => w.dispatchId),
          ['ctx_1', 'ctx_2']
        )
      } finally {
        runner.dispose()
      }
    })
  })

  // ==========================================================================
  // 3. agents.list({ workspaceId }) Host API minor >= 10 version gate
  // ==========================================================================
  describe('3. agents.list({ workspaceId }) orca.api.minor >= 10 gate', () => {
    it('exports supportsAgentsListWorkspaceId and gates workspaceId param on major/minor version', () => {
      const fn = (workerMod as Record<string, unknown>).supportsAgentsListWorkspaceId as
        | ((api: { major?: number; minor?: number } | null | undefined) => boolean)
        | undefined
      assert.equal(typeof fn, 'function', 'Expected supportsAgentsListWorkspaceId export in worker.ts')
      assert.equal(fn!({ major: 1, minor: 10 }), true)
      assert.equal(fn!({ major: 1, minor: 11 }), true)
      assert.equal(fn!({ major: 2, minor: 0 }), true)
      assert.equal(fn!({ major: 1, minor: 9 }), false)
      assert.equal(fn!({ major: 1, minor: 2 }), false)
      assert.equal(fn!(undefined), false)
    })

    it('falls back to no-param agents.list() on Host API 1.9 and filters locally by workspaceId without invalid_params', async () => {
      const nowRef = { value: BASE_NOW }
      const workerPath = '/tmp/worktrees/worker-19'
      const agentsListCalls: Array<{ params: unknown }> = []

      await withTempFleetEngine(
        [{ id: 'bot-a', dir: 'a', name: 'Alpha Bot' }],
        nowRef,
        async (args) => {
          if (args[0] === 'worktree' && args[1] === 'ps') {
            return {
              ok: true,
              result: {
                worktrees: [
                  {
                    worktreeId: 'wt-19',
                    path: workerPath,
                    displayName: 'worker-19',
                    bot: 'Alpha Bot',
                    botHome: false,
                    status: 'working',
                    lastActivityAt: nowRef.value,
                    agents: [
                      {
                        state: 'working',
                        agentType: 'codex',
                        orcaSessionId: 'sess-target-19',
                        updatedAt: nowRef.value
                      }
                    ]
                  }
                ]
              }
            }
          }
          return { ok: true, result: { workers: [], items: [], messages: [], bots: [] } }
        },
        async ({ request }) => {
          const snap = await request<FleetSnapshot>('fleet.connect', { visible: true })
          assert.ok(agentsListCalls.length >= 1, 'Expected fallback agents.list() call on API 1.9')
          for (const call of agentsListCalls) {
            assert.equal(
              call.params,
              undefined,
              'Host API 1.9 must call agents.list() with NO workspaceId params'
            )
          }
          const bot = snap.bots.find((b) => b.id === 'bot-a')
          assert.ok(bot)
          assert.equal(bot.workers.length, 1)
          assert.equal(bot.workers[0].terminalId, 'term_19_match')
          assert.equal(bot.workers[0].taskTitle, 'Matched on API 1.9')
        },
        {
          api: { major: 1, minor: 9 },
          workspaces: [
            {
              id: 'ws-worker-19',
              kind: 'worktree',
              name: 'worker-19',
              path: workerPath,
              branch: 'feat/test',
              hostId: 'local',
              status: { state: 'working', unread: false, terminalCount: 1, lastActivityAt: BASE_NOW }
            }
          ],
          hostCall: async (method, params) => {
            if (method === 'workspace.list') {
              return {
                workspaces: [
                  {
                    id: 'ws-worker-19',
                    kind: 'worktree',
                    name: 'worker-19',
                    path: workerPath,
                    branch: 'feat/test',
                    hostId: 'local',
                    status: {
                      state: 'working',
                      unread: false,
                      terminalCount: 1,
                      lastActivityAt: BASE_NOW
                    }
                  }
                ],
                truncated: false
              }
            }
            if (method === 'agents.list') {
              agentsListCalls.push({ params })
              if (params !== undefined) {
                throw Object.assign(new Error('invalid_params'), { code: 'invalid_params' })
              }
              return {
                agents: [
                  {
                    workspaceId: 'ws-other',
                    terminalId: 'term_wrong',
                    agent: 'claude',
                    state: 'working',
                    stateStartedAt: BASE_NOW,
                    sessionId: 'sess-other',
                    task: { title: 'Wrong workspace' }
                  },
                  {
                    workspaceId: 'ws-worker-19',
                    terminalId: 'term_19_match',
                    agent: 'codex',
                    state: 'working',
                    stateStartedAt: BASE_NOW,
                    sessionId: 'sess-target-19',
                    task: { title: 'Matched on API 1.9' }
                  }
                ]
              }
            }
            return { ok: true }
          }
        }
      )
    })
  })

  // ==========================================================================
  // 4. bot chats close status: "tab-closed"
  // ==========================================================================
  describe('4. bot chats close status: tab-closed', () => {
    it('closeBotChatsLocal treats status:"tab-closed" as success in tabClosedIds (never refused/other)', async () => {
      const runner = new BoundedCliRunner({
        execFn: async () => ({
          ok: true,
          result: {
            chats: [
              { chatId: 'c-slack', status: 'tab-closed' },
              { chatId: 'c-local', status: 'closed' },
              { chatId: 'c-busy', status: 'refused', reason: 'chat is running' }
            ]
          }
        })
      })

      try {
        const res = await orcaCliMod.closeBotChatsLocal(runner, 'Bridge Bot', [
          'c-slack',
          'c-local',
          'c-busy'
        ])
        assert.equal(res.ok, true)
        assert.deepEqual(res.closedIds, ['c-local'])
        assert.deepEqual(
          (res as { tabClosedIds?: string[] }).tabClosedIds,
          ['c-slack'],
          'tab-closed external bridge chats must be returned in tabClosedIds'
        )
        assert.equal(res.refused.length, 1)
        assert.equal(res.refused[0].id, 'c-busy')
      } finally {
        runner.dispose()
      }
    })

    it('fleet.closeBotChats propagates tabClosedIds and keeps 11-locale tab-closed messages complete', async () => {
      const nowRef = { value: BASE_NOW }
      await withTempFleetEngine(
        [{ id: 'bot-bridge', dir: 'bridge', name: 'Bridge Bot' }],
        nowRef,
        async (args) => {
          if (args[0] === 'bot' && args[1] === 'chats' && args[2] === 'close') {
            return {
              ok: true,
              result: {
                chats: [{ chatId: 'c-feishu-1', status: 'tab-closed' }]
              }
            }
          }
          if (args[0] === 'bot' && args[1] === 'chats') {
            return {
              ok: true,
              result: {
                chats: [
                  {
                    id: 'c-feishu-1',
                    title: 'Feishu Bridge',
                    home: false,
                    closed: false,
                    lastActivityAt: BASE_NOW
                  }
                ]
              }
            }
          }
          return { ok: true, result: { worktrees: [], workers: [], items: [], messages: [], bots: [] } }
        },
        async ({ request }) => {
          const res = await request<FleetCloseBotChatsResponse & { tabClosedIds?: string[] }>(
            'fleet.closeBotChats',
            { botId: 'bot-bridge', chatIds: ['c-feishu-1'] }
          )
          assert.equal(res.ok, true)
          assert.deepEqual(res.closedIds, [])
          assert.deepEqual(res.tabClosedIds, ['c-feishu-1'])
          assert.deepEqual(res.refused, [])
        }
      )

      // 11-locale parity check for new tab-closed / paused / lastTurn keys
      for (const locale of SUPPORTED_LOCALES) {
        const msg = MESSAGES[locale] as unknown as Record<string, unknown>
        assert.equal(typeof msg.detailChatsTabClosedSingle, 'function', `Missing detailChatsTabClosedSingle in ${locale}`)
        assert.equal(typeof msg.detailChatsTabClosedBatch, 'function', `Missing detailChatsTabClosedBatch in ${locale}`)
        assert.equal(typeof msg.badgePaused, 'string', `Missing badgePaused in ${locale}`)
        assert.equal(typeof msg.detailChatsLastTurnFailed, 'string', `Missing detailChatsLastTurnFailed in ${locale}`)
        assert.equal(typeof msg.detailChatsLastTurnInterrupted, 'string', `Missing detailChatsLastTurnInterrupted in ${locale}`)
      }
    })
  })

  // ==========================================================================
  // 5. CLI robustness trio: bot item list --limit 100 + snoozedUntil, inbox --environment local, worktree ps truncated
  // ==========================================================================
  describe('5. CLI robustness trio', () => {
    it('fetchBotOpenItemsLocal passes --limit 100, paginates nextCursor, and demotes future snoozedUntil needs_you items out of needsYouItems', async () => {
      const seenArgs: string[][] = []
      const nowMs = BASE_NOW
      const runner = new BoundedCliRunner({
        execFn: async (args) => {
          seenArgs.push([...args])
          if (!args.includes('--cursor')) {
            return {
              ok: true,
              result: {
                items: [
                  {
                    uid: 'ny-snoozed',
                    number: 501,
                    status: 'needs_you',
                    title: 'Snoozed question',
                    snoozedUntil: nowMs + 3_600_000,
                    updatedAt: nowMs - 1000
                  },
                  {
                    uid: 'ny-expired-snooze',
                    number: 502,
                    status: 'needs_you',
                    title: 'Expired snooze wakes up',
                    snoozedUntil: nowMs - 1_000,
                    updatedAt: nowMs - 500
                  }
                ],
                nextCursor: 'page2_cur'
              }
            }
          }
          return {
            ok: true,
            result: {
              items: [
                {
                  uid: 'ny-active',
                  number: 503,
                  status: 'needs_you',
                  title: 'Urgent active item',
                  snoozedUntil: null,
                  updatedAt: nowMs
                }
              ],
              nextCursor: null
            }
          }
        }
      })

      try {
        const parsed = await (
          orcaCliMod.fetchBotOpenItemsLocal as (
            r: BoundedCliRunner,
            botName: string,
            opts?: { nowMs?: number }
          ) => Promise<orcaCliMod.ParsedBotOpenItems>
        )(runner, 'Alpha Bot', { nowMs })
        assert.equal(seenArgs.length, 2)
        assert.equal(seenArgs[0].includes('--limit'), true, 'Must pass --limit 100')
        assert.equal(seenArgs[0][seenArgs[0].indexOf('--limit') + 1], '100')
        assert.equal(seenArgs[1][seenArgs[1].indexOf('--cursor') + 1], 'page2_cur')

        // Snoozed item MUST NOT be in needsYouItems; expired snooze & active MUST be in needsYouItems
        assert.deepEqual(
          parsed.needsYouItems.map((i) => i.uid),
          ['ny-expired-snooze', 'ny-active']
        )
        // Snoozed item is preserved calmly in waitingItems
        assert.equal(
          parsed.waitingItems.some((i) => i.uid === 'ny-snoozed'),
          true,
          'Future snoozedUntil needs_you item should be preserved calmly in waitingItems'
        )
      } finally {
        runner.dispose()
      }
    })

    it('fetchOrchestrationInboxLocal always passes --environment local and never --full', async () => {
      const seenArgs: string[][] = []
      const runner = new BoundedCliRunner({
        execFn: async (args) => {
          seenArgs.push([...args])
          return { ok: true, result: { messages: [] } }
        }
      })
      try {
        await orcaCliMod.fetchOrchestrationInboxLocal(runner, 150)
        assert.deepEqual(seenArgs[0], [
          'orchestration',
          'inbox',
          '--limit',
          '150',
          '--environment',
          'local',
          '--json'
        ])
        assert.equal(seenArgs[0].includes('--full'), false)
      } finally {
        runner.dispose()
      }
    })

    it('fetchWorktreePsLocal re-fetches once with bounded --limit when truncated === true && totalCount > worktrees.length', async () => {
      const seenArgs: string[][] = []
      const runner = new BoundedCliRunner({
        execFn: async (args) => {
          seenArgs.push([...args])
          if (!args.includes('--limit')) {
            return {
              ok: true,
              result: {
                truncated: true,
                totalCount: 140,
                worktrees: [
                  { worktreeId: 'wt-1', path: '/tmp/wt-1', displayName: 'wt-1', agents: [] }
                ]
              }
            }
          }
          return {
            ok: true,
            result: {
              truncated: false,
              totalCount: 140,
              worktrees: [
                { worktreeId: 'wt-1', path: '/tmp/wt-1', displayName: 'wt-1', agents: [] },
                { worktreeId: 'wt-2', path: '/tmp/wt-2', displayName: 'wt-2', agents: [] }
              ]
            }
          }
        }
      })
      try {
        const res = await orcaCliMod.fetchWorktreePsLocal(runner)
        assert.equal(seenArgs.length, 2, 'Should re-fetch once on truncated worktree ps')
        assert.deepEqual(seenArgs[1], [
          'worktree',
          'ps',
          '--limit',
          '140',
          '--environment',
          'local',
          '--json'
        ])
        assert.equal(res.length, 2)
      } finally {
        runner.dispose()
      }
    })
  })

  // ==========================================================================
  // 6. Zero-permission upgrades: bot chats lastTurn + low-freq bot list paused/chats.count
  // ==========================================================================
  describe('6. bot chats lastTurn & low-freq bot list paused/chats.count', () => {
    it('parses lastTurn { state, at, outcome } in collab + bot-chats, infers cold-start live state, and keeps settled chats closable', () => {
      const parsed = collabMod.parseBotChatsPayload({
        ok: true,
        result: {
          chats: [
            {
              id: 'chat-fail',
              title: 'Failed Turn',
              home: false,
              closed: false,
              lastActivityAt: BASE_NOW - 1000,
              lastTurn: { state: 'settled', at: BASE_NOW - 1000, outcome: 'failure' }
            },
            {
              id: 'chat-int',
              title: 'Interrupted Turn',
              home: false,
              closed: false,
              lastActivityAt: BASE_NOW - 2000,
              lastTurn: { state: 'settled', at: BASE_NOW - 2000, outcome: 'interruption' }
            },
            {
              id: 'chat-run',
              title: 'Cold Start Running',
              home: false,
              closed: false,
              lastActivityAt: BASE_NOW,
              lastTurn: { state: 'running', at: BASE_NOW, outcome: null }
            }
          ]
        }
      })

      const built = botChatsMod.buildBotChatItems({ chats: parsed })
      const runChat = built.openChats.find((c) => c.id === 'chat-run')
      const failChat = built.openChats.find((c) => c.id === 'chat-fail') as FleetBotChatItem & {
        lastTurn?: { state: string; at: number | null; outcome: string | null }
      }
      const intChat = built.openChats.find((c) => c.id === 'chat-int') as FleetBotChatItem & {
        lastTurn?: { state: string; at: number | null; outcome: string | null }
      }

      assert.equal(runChat?.state, 'working', 'Cold-start running lastTurn should map to working')
      assert.equal(failChat?.state, 'idle', 'Settled failure chat remains idle & closable')
      assert.equal(failChat?.lastTurn?.outcome, 'failure')
      assert.equal(intChat?.lastTurn?.outcome, 'interruption')
      assert.equal(botChatsMod.isBotChatClosable(failChat), true)
    })

    it('low-freq bot list sync updates paused/openChatsCount with 60s TTL, skips hidden CLI, skips periodic item polling for paused bots while preserving existing needs_you', async () => {
      const nowRef = { value: BASE_NOW }
      const cliLog: string[][] = []
      let pausedFlag = true

      await withTempFleetEngine(
        [
          { id: 'bot-paused', dir: 'paused', name: 'Paused Bot' },
          { id: 'bot-live', dir: 'live', name: 'Live Bot' }
        ],
        nowRef,
        async (args) => {
          cliLog.push([...args])
          if (args[0] === 'bot' && args[1] === 'list') {
            return {
              ok: true,
              result: {
                bots: [
                  {
                    id: 'bot-paused',
                    name: 'Paused Bot',
                    agent: 'antigravity',
                    paused: pausedFlag,
                    chats: { count: 4, home: true }
                  },
                  {
                    id: 'bot-live',
                    name: 'Live Bot',
                    agent: 'antigravity',
                    paused: false,
                    chats: { count: 2, home: true }
                  }
                ]
              }
            }
          }
          if (args[0] === 'bot' && args[1] === 'item' && args[2] === 'list') {
            const botArg = args[args.indexOf('--bot') + 1]
            if (botArg === 'Paused Bot') {
              return {
                ok: true,
                result: {
                  items: [
                    {
                      uid: 'ny-preexisting',
                      number: 77,
                      status: 'needs_you',
                      title: 'Pre-existing decision before pause',
                      updatedAt: nowRef.value
                    }
                  ]
                }
              }
            }
            return { ok: true, result: { items: [] } }
          }
          return { ok: true, result: { worktrees: [], workers: [], items: [], messages: [] } }
        },
        async ({ engine, request }) => {
          // 1. Hidden connect -> 0 bot list CLI calls
          await request<FleetSnapshot>('fleet.connect', { visible: false })
          assert.equal(
            cliLog.filter((c) => c[0] === 'bot' && c[1] === 'list').length,
            0,
            'Hidden panel must spawn 0 bot list CLI calls'
          )

          // 2. Visible connect -> syncs bot list once and performs initial open-items sync
          await request<FleetSnapshot>('fleet.connect', { visible: true })
          await new Promise((r) => setTimeout(r, 40))

          const snap1 = engine.buildSnapshot()
          const pausedBot = snap1.bots.find((b) => b.id === 'bot-paused') as FleetBotNode & {
            paused?: boolean
            openChatsCount?: number
          }
          const liveBot = snap1.bots.find((b) => b.id === 'bot-live') as FleetBotNode & {
            paused?: boolean
            openChatsCount?: number
          }
          assert.equal(pausedBot.paused, true)
          assert.equal(pausedBot.openChatsCount, 4)
          assert.equal(liveBot.paused, undefined)
          assert.equal(liveBot.openChatsCount, 2)
          // Pre-existing needs_you preserved on paused bot!
          assert.equal(pausedBot.needsYouItems.length, 1)
          assert.equal(pausedBot.needsYouItems[0].uid, 'ny-preexisting')

          const botListCallsBeforeTtl = cliLog.filter((c) => c[0] === 'bot' && c[1] === 'list').length
          assert.equal(botListCallsBeforeTtl, 1)

          // 3. Within 60s TTL, reconcile must NOT re-call bot list AND must skip periodic item polling for paused bot
          const pausedItemCallsBefore = cliLog.filter(
            (c) =>
              c[0] === 'bot' &&
              c[1] === 'item' &&
              c[2] === 'list' &&
              c[c.indexOf('--bot') + 1] === 'Paused Bot'
          ).length
          nowRef.value += 30_000
          await request('fleet.ping', { visible: true })
          await (engine as unknown as { runBackgroundReconcile: () => Promise<void> }).runBackgroundReconcile()
          await new Promise((r) => setTimeout(r, 40))

          assert.equal(
            cliLog.filter((c) => c[0] === 'bot' && c[1] === 'list').length,
            1,
            '60s TTL must throttle bot list'
          )
          const pausedItemCallsAfter = cliLog.filter(
            (c) =>
              c[0] === 'bot' &&
              c[1] === 'item' &&
              c[2] === 'list' &&
              c[c.indexOf('--bot') + 1] === 'Paused Bot'
          ).length
          assert.equal(
            pausedItemCallsAfter,
            pausedItemCallsBefore,
            'Paused bot must skip periodic bot item list polling after initial sync'
          )

          // 4. After 60s TTL and bot unpauses -> bot list refreshes and clears paused flag
          pausedFlag = false
          nowRef.value += 35_000
          await request('fleet.ping', { visible: true })
          await (engine as unknown as { runBackgroundReconcile: () => Promise<void> }).runBackgroundReconcile()
          await new Promise((r) => setTimeout(r, 40))
          assert.equal(
            cliLog.filter((c) => c[0] === 'bot' && c[1] === 'list').length,
            2,
            'bot list should refresh once TTL expires'
          )
          const snap2 = engine.buildSnapshot()
          const unpausedBot = snap2.bots.find((b) => b.id === 'bot-paused') as FleetBotNode & {
            paused?: boolean
          }
          assert.equal(unpausedBot.paused, undefined)
        }
      )
    })

    it('handles bot item show non-needs_you early exit, single-jump miss fallback, and tail-jump gap isolation', async () => {
      // A: Non-needs_you item with nextCursor makes strictly 1 CLI call
      let nonNyCalls = 0
      const r1 = new BoundedCliRunner({
        execFn: async () => {
          nonNyCalls += 1
          return {
            ok: true,
            result: {
              item: { number: 301, status: 'in_progress', owner: { botId: 'b1' } },
              events: [{ id: 'e1', kind: 'created' }],
              nextCursor: 'e50'
            }
          }
        }
      })
      try {
        await orcaCliMod.fetchBotItemShowRawLocal(r1, 301)
        assert.equal(nonNyCalls, 1)
      } finally {
        r1.dispose()
      }

      // B: Single-jump miss falls back cleanly to bounded nextCursor pagination
      const seenFallback: string[][] = []
      const r2 = new BoundedCliRunner({
        execFn: async (args) => {
          seenFallback.push([...args])
          const after = args.includes('--after') ? args[args.indexOf('--after') + 1] : null
          if (after === null) {
            return {
              ok: true,
              result: {
                item: {
                  number: 302,
                  status: 'needs_you',
                  version: 2,
                  owner: { botId: 'b1' },
                  question: { eventId: 'e100', text: 'Fallback' }
                },
                events: [{ id: 'e1', kind: 'created' }],
                nextCursor: 'e50'
              }
            }
          }
          if (after === 'e99') {
            // Simulate single-jump miss
            return { ok: true, result: { item: { number: 302, status: 'needs_you', owner: { botId: 'b1' } }, events: [] } }
          }
          return {
            ok: true,
            result: {
              item: {
                number: 302,
                status: 'needs_you',
                version: 2,
                owner: { botId: 'b1' },
                question: { eventId: 'e100', text: 'Fallback' }
              },
              events: [
                {
                  id: 'e100',
                  kind: 'asked',
                  actor: { kind: 'bot' },
                  data: {
                    ask: {
                      questions: [
                        { prompt: 'Confirm fallback?', multi: false, options: [{ label: 'Yes', detail: '' }] }
                      ]
                    }
                  }
                }
              ],
              nextCursor: null
            }
          }
        }
      })
      try {
        const raw = await orcaCliMod.fetchBotItemShowRawLocal(r2, 302)
        assert.equal(seenFallback.length, 3, 'Page 1 + missed single-jump + nextCursor page')
        const parsed = needsYouMod.parseBotItemDetail(raw, 'b1', 302) as FleetItemDetailSuccess
        assert.equal(parsed.ok, true)
        assert.equal(parsed.mode, 'structured')
        assert.equal(parsed.askEventId, 'e100')
      } finally {
        r2.dispose()
      }

      // C: >10 pages without question.eventId performs tail jump via lastEventId without bridging ancient page-1 ask
      let pageCounter = 0
      const r3 = new BoundedCliRunner({
        execFn: async (args) => {
          pageCounter += 1
          const after = args.includes('--after') ? args[args.indexOf('--after') + 1] : null
          if (after === 'e950') {
            return {
              ok: true,
              result: {
                item: {
                  number: 303,
                  status: 'needs_you',
                  version: 9,
                  owner: { botId: 'b1' },
                  lastEventId: 'e1000'
                },
                events: [
                  { id: 'e1000', kind: 'commented', actor: { kind: 'bot' }, data: { text: 'Tail question' } }
                ],
                nextCursor: null
              }
            }
          }
          return {
            ok: true,
            result: {
              item: {
                number: 303,
                status: 'needs_you',
                version: 9,
                owner: { botId: 'b1' },
                lastEventId: 'e1000'
              },
              events:
                after === null
                  ? [
                      {
                        id: 'e1',
                        kind: 'asked',
                        actor: { kind: 'bot' },
                        data: {
                          ask: {
                            questions: [{ prompt: 'ANCIENT', multi: false, options: [{ label: 'Bad', detail: '' }] }]
                          }
                        }
                      }
                    ]
                  : [{ id: `e${pageCounter * 10}`, kind: 'commented', actor: { kind: 'bot' }, data: { text: 'mid' } }],
              nextCursor: `e${pageCounter * 50}`
            }
          }
        }
      })
      try {
        const raw = await orcaCliMod.fetchBotItemShowRawLocal(r3, 303)
        const parsed = needsYouMod.parseBotItemDetail(raw, 'b1', 303) as FleetItemDetailSuccess
        assert.equal(parsed.ok, true)
        assert.equal(parsed.mode, 'free_text', 'Tail jump must NOT cross gap back into ancient page-1 ask')
        assert.equal(parsed.context, 'Tail question')
      } finally {
        r3.dispose()
      }
    })

    it('bounds worktree ps retry limit and falls back gracefully on retry failure', async () => {
      const seenLimits: string[] = []
      const r1 = new BoundedCliRunner({
        execFn: async (args) => {
          if (args.includes('--limit')) {
            seenLimits.push(args[args.indexOf('--limit') + 1])
            throw new Error('simulated timeout')
          }
          return {
            ok: true,
            result: {
              truncated: true,
              totalCount: 99_999,
              worktrees: [{ worktreeId: 'wt-1', path: '/tmp/wt-1', displayName: 'wt-1', agents: [] }]
            }
          }
        }
      })
      try {
        const res = await orcaCliMod.fetchWorktreePsLocal(r1)
        assert.deepEqual(seenLimits, ['500'], 'Extreme totalCount must be capped at WORKTREE_PS_MAX_LIMIT=500')
        assert.equal(res.length, 1, 'Retry failure must fall back cleanly to page 1')
      } finally {
        r1.dispose()
      }
    })

    it('keeps 30-Bot FleetSnapshot with paused + openChatsCount strictly < 48 KiB and satisfies CSS/DOM/manifest guardrails', async () => {
      const nowRef = { value: BASE_NOW }
      const bots30: FakeBotSpec[] = Array.from({ length: 30 }, (_, i) => ({
        id: `bot-sz-${i + 1}`,
        dir: `sz-${i + 1}`,
        name: `Fleet Bot ${i + 1}`,
        specialty: `Domain specialist ${i + 1}`
      }))
      await withTempFleetEngine(
        bots30,
        nowRef,
        async (args) => {
          if (args[0] === 'bot' && args[1] === 'list') {
            return {
              ok: true,
              result: {
                bots: bots30.map((b, idx) => ({
                  id: b.id,
                  name: b.name,
                  paused: idx % 3 === 0,
                  chats: { count: (idx % 5) + 1, home: true }
                }))
              }
            }
          }
          return { ok: true, result: { worktrees: [], workers: [], items: [], messages: [] } }
        },
        async ({ engine, request }) => {
          await request<FleetSnapshot>('fleet.connect', { visible: true })
          await new Promise((r) => setTimeout(r, 40))
          const snap = engine.buildSnapshot()
          const bytes = Buffer.byteLength(JSON.stringify(snap), 'utf8')
          assert.ok(bytes < 48 * 1024, `30-Bot FleetSnapshot exceeded 48 KiB: ${bytes} B`)
        }
      )

      const manifest = JSON.parse(
        fs.readFileSync(path.join(REPO_ROOT, 'orca-plugin.json'), 'utf8')
      ) as {
        engines?: { orca?: string }
        capabilities?: Array<{ kind: string }>
        contributes?: { events?: Array<{ on: string }>; panels?: unknown[] }
      }
      assert.equal(manifest.engines?.orca, '>=1.4.259')
      assert.deepEqual(
        (manifest.capabilities ?? []).map((c) => c.kind),
        ['workspace:read', 'workspace:write', 'agent:read', 'storage:own']
      )
      assert.equal(manifest.contributes?.events?.length, 4)
      assert.equal(manifest.contributes?.panels?.length, 1)

      const cardDetailSrc = fs.readFileSync(path.join(REPO_ROOT, 'src/panel/card-detail.ts'), 'utf8')
      const appSrc = fs.readFileSync(path.join(REPO_ROOT, 'src/panel/app.ts'), 'utf8')
      const cssSrc = fs.readFileSync(path.join(REPO_ROOT, 'src/panel/styles.css'), 'utf8')
      assert.equal(/\binnerHTML\b/.test(cardDetailSrc), false)
      assert.equal(/\binnerHTML\b/.test(appSrc), false)
      assert.equal(/transition\s*:\s*all\b/i.test(cssSrc), false)
    })

    it('renders tab-closed success feedback (no refusal flash) and lastTurn semantic icons in CardDetailController', async () => {
      class MiniEl {
        tagName: string
        className = ''
        textContent = ''
        title = ''
        type = ''
        disabled = false
        hidden = false
        value = ''
        scrollTop = 0
        scrollHeight = 100
        clientHeight = 100
        isConnected = true
        dataset: Record<string, string> = {}
        style: Record<string, string> = {}
        attrs = new Map<string, string>()
        children: MiniEl[] = []
        parentElement: MiniEl | null = null
        listeners = new Map<string, Array<(ev: unknown) => void>>()
        classList = {
          add: (...cls: string[]) => {
            const set = new Set(this.className.split(/\s+/).filter(Boolean))
            for (const c of cls) set.add(c)
            this.className = [...set].join(' ')
          },
          remove: (...cls: string[]) => {
            const set = new Set(this.className.split(/\s+/).filter(Boolean))
            for (const c of cls) set.delete(c)
            this.className = [...set].join(' ')
          },
          contains: (c: string) => this.className.split(/\s+/).includes(c),
          toggle: (c: string, force?: boolean) => {
            const has = this.classList.contains(c)
            const next = force ?? !has
            if (next) this.classList.add(c)
            else this.classList.remove(c)
            return next
          }
        }
        constructor(tag: string) {
          this.tagName = tag.toUpperCase()
        }
        setAttribute(k: string, v: string) {
          this.attrs.set(k, v)
          if (k === 'class') this.className = v
        }
        getAttribute(k: string) {
          return this.attrs.get(k) ?? null
        }
        removeAttribute(k: string) {
          this.attrs.delete(k)
        }
        appendChild(child: MiniEl) {
          if (child.tagName === '#FRAGMENT') {
            for (const c of child.children) this.appendChild(c)
            child.children = []
            return child
          }
          child.parentElement = this
          this.children.push(child)
          return child
        }
        replaceChildren(...nodes: MiniEl[]) {
          this.children = []
          for (const n of nodes) this.appendChild(n)
        }
        remove() {
          if (!this.parentElement) return
          const idx = this.parentElement.children.indexOf(this)
          if (idx >= 0) this.parentElement.children.splice(idx, 1)
          this.parentElement = null
        }
        contains(target: unknown): boolean {
          if (target === this) return true
          return this.children.some((c) => c.contains(target))
        }
        addEventListener(type: string, fn: (ev: unknown) => void) {
          const list = this.listeners.get(type) ?? []
          list.push(fn)
          this.listeners.set(type, list)
        }
        removeEventListener(type: string, fn: (ev: unknown) => void) {
          const list = this.listeners.get(type)
          if (!list) return
          this.listeners.set(type, list.filter((f) => f !== fn))
        }
        click() {
          for (const fn of this.listeners.get('click') ?? []) {
            fn({ stopPropagation: () => {}, preventDefault: () => {}, detail: 1 })
          }
        }
        focus() {}
        scrollIntoView() {}
        getBoundingClientRect() {
          return { left: 0, top: 0, width: 320, height: 480, right: 320, bottom: 480 }
        }
        querySelectorAll(sel: string): MiniEl[] {
          const out: MiniEl[] = []
          const cls = sel.startsWith('.') ? sel.slice(1) : null
          const walk = (node: MiniEl) => {
            for (const ch of node.children) {
              if (cls && ch.className.split(/\s+/).includes(cls)) out.push(ch)
              walk(ch)
            }
          }
          walk(this)
          return out
        }
        querySelector(sel: string): MiniEl | null {
          return this.querySelectorAll(sel)[0] ?? null
        }
      }

      const g = globalThis as Record<string, unknown>
      const prev = {
        doc: g.document,
        win: g.window,
        raf: g.requestAnimationFrame,
        craf: g.cancelAnimationFrame,
        el: g.HTMLElement
      }
      g.HTMLElement = MiniEl
      g.requestAnimationFrame = (cb: () => void) => {
        cb()
        return 1
      }
      g.cancelAnimationFrame = () => {}
      g.window = { getSelection: () => ({ toString: () => '' }) }
      g.document = {
        createElement: (t: string) => new MiniEl(t),
        createElementNS: (_ns: string, t: string) => new MiniEl(t),
        createDocumentFragment: () => new MiniEl('#FRAGMENT'),
        createTextNode: (txt: string) => Object.assign(new MiniEl('#TEXT'), { textContent: txt }),
        activeElement: null
      }

      const bot: FleetBotNode = {
        id: 'bot-ui-1',
        dirName: 'ui-1',
        name: 'UI Bridge Bot',
        agent: 'antigravity',
        workspaceListId: 'ws-1',
        path: '/bots/ui-1',
        avatarKey: null,
        avatarColor: '#3b82f6',
        groupId: 'grp-project',
        groupLocked: false,
        state: 'idle',
        unread: false,
        needsYouCount: 0,
        needsYouItems: [],
        waitingCount: 0,
        plannedCount: 0,
        inProgressCount: 0,
        waitingLabel: null,
        peerEdges: [],
        runningWorkerCount: 0,
        workers: [],
        lastActivityAt: BASE_NOW,
        justFinishedAt: null,
        specialty: 'Bridge',
        paused: true,
        openChatsCount: 3
      }

      const host = new MiniEl('div')
      const origin = new MiniEl('div')
      const chatsResp = {
        ok: true,
        botId: bot.id,
        canCloseChats: true,
        openChats: [
          {
            id: 'c-slack-1',
            title: 'Slack Thread',
            summary: '',
            isFallbackTitle: false,
            state: 'idle' as const,
            home: false,
            homeOf: null,
            closed: false,
            source: 'side' as const,
            lastActivityAt: BASE_NOW - 1_000,
            lastTurn: { state: 'settled', at: BASE_NOW - 1_000, outcome: 'failure' as const }
          },
          {
            id: 'c-int-1',
            title: 'Interrupted Thread',
            summary: '',
            isFallbackTitle: false,
            state: 'idle' as const,
            home: false,
            homeOf: null,
            closed: false,
            source: 'side' as const,
            lastActivityAt: BASE_NOW - 2_000,
            lastTurn: { state: 'settled', at: BASE_NOW - 2_000, outcome: 'interruption' as const }
          }
        ],
        closedChats: [],
        openTotal: 2,
        closedTotal: 0,
        fetchedAt: BASE_NOW
      }

      const ctrl = new CardDetailController(host as unknown as HTMLElement, {
        getViewportSize: () => ({ width: 380, height: 560 }),
        getShellRect: () => ({ left: 0, top: 0, width: 380, height: 560, right: 380, bottom: 560 }) as DOMRect,
        getLocaleAndMsg: () => ({ locale: 'en' as const, msg: getMessages('en') }),
        getBotById: (id: string) => (id === bot.id ? bot : undefined),
        getGroupById: () => ({ id: 'grp-project', name: 'Project', order: 0, isCustom: false }),
        getSquadGraph: () => buildSquadGraph([bot]),
        fetchBotDetail: async () => ({
          ok: true,
          botId: bot.id,
          name: bot.name,
          roleSummary: 'Bridge',
          state: 'idle',
          waitingLabel: null,
          inProgressItems: [],
          waitingItems: [],
          needsYouItems: [],
          plannedItems: [],
          peerEdges: [],
          recentCompletions: [],
          generatedAt: BASE_NOW
        }),
        fetchBotChats: async () => chatsResp,
        onCloseBotChats: async () => ({
          ok: true,
          botId: bot.id,
          closedIds: [],
          tabClosedIds: ['c-slack-1'],
          refused: [],
          chats: chatsResp
        }),
        populateAvatarSlot: () => {},
        onFocusBot: () => {},
        onFocusWorker: () => {},
        onFocusNeedsYou: () => {},
        onFocusPeerCollab: () => {},
        onOpenSquadView: () => {},
        findOriginCardElement: () => origin as unknown as HTMLElement,
        prefersReducedMotion: () => true
      } as unknown as CardDetailCallbacks)

      try {
        ctrl.open(bot, origin as unknown as HTMLElement, { initialTab: 'chats' })
        await new Promise((r) => setTimeout(r, 25))

        // Verify lastTurn cold-start R3 semantic badges & data attributes
        const rows = host.querySelectorAll('.bf-chat-row')
        assert.equal(rows.length, 2)
        assert.equal(rows[0].dataset.lastTurnOutcome, 'failure')
        assert.ok(rows[0].querySelector('.bf-chat-fail-badge'), 'Expected R3 failure badge class')
        assert.equal(rows[1].dataset.lastTurnOutcome, 'interruption')
        assert.ok(
          rows[1].querySelector('.bf-chat-state-tag--interruption'),
          'Expected R3 interruption tag class'
        )

        // Click close on external Slack bridge chat -> tab-closed success feedback, NO refused flash
        const closeBtn = rows[0].querySelector('.bf-chat-close-btn')
        assert.ok(closeBtn, 'Expected close button on idle external chat')
        closeBtn!.click()
        await new Promise((r) => setTimeout(r, 25))

        assert.equal(
          host.querySelectorAll('.is-refused-flash').length,
          0,
          'tab-closed must NOT trigger refused flash'
        )
        const feedback = host.querySelector('.bf-detail-feedback')
        assert.ok(feedback, 'Expected success feedback banner for tab-closed')
        assert.ok(
          feedback!.className.includes('bf-detail-feedback--success'),
          `Expected bf-detail-feedback--success, got: ${feedback!.className}`
        )
        assert.ok(
          feedback!.querySelector('.bf-detail-feedback-text')?.textContent.includes('Closed tab'),
          'Expected tab-closed copy'
        )
      } finally {
        ctrl.dispose()
        g.document = prev.doc
        g.window = prev.win
        g.requestAnimationFrame = prev.raf
        g.cancelAnimationFrame = prev.craf
        g.HTMLElement = prev.el
      }
    })

    it('Path B fails closed on page-2 error and falls back to empty events on tail-jump failure (never resurrecting old ask)', async () => {
      // Case 1: Page 2 throws -> fail-closed (ok: false, cli_error), never resurrects page-1 ask
      const rErr = new BoundedCliRunner({
        execFn: async (args) => {
          if (!args.includes('--after')) {
            return {
              ok: true,
              result: {
                item: {
                  number: 401,
                  status: 'needs_you',
                  version: 3,
                  owner: { botId: 'b1' },
                  question: { text: 'Latest fallback' }
                },
                events: [
                  {
                    id: 'e1',
                    kind: 'asked',
                    actor: { kind: 'bot' },
                    data: {
                      ask: {
                        questions: [{ prompt: 'STALE PAGE 1', multi: false, options: [{ label: 'Bad', detail: '' }] }]
                      }
                    }
                  }
                ],
                nextCursor: 'e50'
              }
            }
          }
          throw new Error('page 2 timeout')
        }
      })
      try {
        const raw = await orcaCliMod.fetchBotItemShowRawLocal(rErr, 401)
        const parsed = needsYouMod.parseBotItemDetail(raw, 'b1', 401)
        assert.equal(parsed.ok, false, 'Mid-pagination failure must fail closed')
        if (!parsed.ok) assert.equal(parsed.code, 'cli_error')
      } finally {
        rErr.dispose()
      }

      // Case 2: Hits cap (>10 pages) and tail-jump throws -> returns events:[] -> safe free_text fallback (never middle-page ask)
      let page = 0
      const rCapFail = new BoundedCliRunner({
        execFn: async (args) => {
          page += 1
          const after = args.includes('--after') ? args[args.indexOf('--after') + 1] : null
          if (after === 'e950') {
            throw new Error('tail jump failed')
          }
          return {
            ok: true,
            result: {
              item: {
                number: 402,
                status: 'needs_you',
                version: 7,
                owner: { botId: 'b1' },
                question: { text: 'Fallback question text' },
                lastEventId: 'e1000'
              },
              events: [
                {
                  id: `e${page * 10}`,
                  kind: 'asked',
                  actor: { kind: 'bot' },
                  data: {
                    ask: {
                      questions: [{ prompt: `MIDDLE PAGE ${page}`, multi: false, options: [{ label: 'Stale', detail: '' }] }]
                    }
                  }
                }
              ],
              nextCursor: `e${page * 50}`
            }
          }
        }
      })
      try {
        const raw = await orcaCliMod.fetchBotItemShowRawLocal(rCapFail, 402)
        const parsed = needsYouMod.parseBotItemDetail(raw, 'b1', 402) as FleetItemDetailSuccess
        assert.equal(parsed.ok, true)
        assert.equal(parsed.mode, 'free_text', 'Failed tail-jump must NOT expose middle-page structured ask')
        assert.equal(parsed.context, 'Fallback question text')
      } finally {
        rCapFail.dispose()
      }
    })

    it('syncs openChatsCount in getBotChats and refreshes openChatsCountCache on subsequent fleet.patch', async () => {
      // 1. Worker side: getBotChats writes openChats.length back to bot.openChatsCount
      const nowRef = { value: BASE_NOW }
      await withTempFleetEngine(
        [{ id: 'bot-cnt', dir: 'cnt', name: 'Count Bot' }],
        nowRef,
        async (args) => {
          if (args[0] === 'bot' && args[1] === 'chats' && args[2] !== 'close') {
            return {
              ok: true,
              result: {
                chats: [
                  { id: 'c-home', title: 'Home', home: true, closed: false, lastActivityAt: BASE_NOW },
                  { id: 'c-side-1', title: 'Side 1', home: false, closed: false, lastActivityAt: BASE_NOW },
                  { id: 'c-side-2', title: 'Side 2', home: false, closed: false, lastActivityAt: BASE_NOW }
                ]
              }
            }
          }
          return { ok: true, result: { worktrees: [], workers: [], items: [], messages: [], bots: [] } }
        },
        async ({ engine, request }) => {
          await request('fleet.connect', { visible: true })
          await request('fleet.botChats', { botId: 'bot-cnt' })
          const snap = engine.buildSnapshot()
          const bot = snap.bots.find((b) => b.id === 'bot-cnt')
          assert.equal(bot?.openChatsCount, 3, 'getBotChats must sync bot.openChatsCount')
        }
      )

      // 2. Panel side: drawer sets openChatsCountCache=1, then fleet.patch updates openChatsCount=4 -> cache refreshes to 4
      const appMod = await import('./panel/app.ts')
      const BotFleetAppCtor = (appMod as unknown as { BotFleetApp?: new (root: HTMLElement) => unknown })
        .BotFleetApp
      assert.ok(BotFleetAppCtor, 'Expected BotFleetApp export from src/panel/app.ts')
      {
        const fakeCache = new Map<string, number>([['bot-cnt', 1]])
        const fakeApp = Object.create(BotFleetAppCtor!.prototype) as {
          snapshot: FleetSnapshot | null
          openChatsCountCache: Map<string, number>
          avatarCache: Map<string, unknown>
          selectedGroupFilter: string | null
          theme: string
          viewMode: string
          cardDetail: {
            isOpen: () => boolean
            getOpenBotId: () => string | null
            updateBotData: () => void
          }
          nyReplyStore: { syncWithBots: () => void }
          shouldDeferLiveRender: () => boolean
          scheduleRender: () => void
          scheduleJustFinishedFades: () => void
          applyPatch: (patch: unknown) => void
        }
        const baseBot: FleetBotNode = {
          id: 'bot-cnt',
          dirName: 'cnt',
          name: 'Count Bot',
          agent: 'antigravity',
          workspaceListId: 'ws-cnt',
          path: '/bots/cnt',
          avatarKey: null,
          avatarColor: '#3b82f6',
          groupId: 'grp-project',
          groupLocked: false,
          state: 'idle',
          unread: false,
          needsYouCount: 0,
          needsYouItems: [],
          waitingCount: 0,
          plannedCount: 0,
          inProgressCount: 0,
          waitingLabel: null,
          peerEdges: [],
          runningWorkerCount: 0,
          workers: [],
          lastActivityAt: BASE_NOW,
          justFinishedAt: null,
          specialty: '',
          openChatsCount: 1
        }
        fakeApp.snapshot = {
          seq: 1,
          generatedAt: BASE_NOW,
          groups: [{ id: 'grp-project', name: 'Project', order: 0, isCustom: false }],
          bots: [baseBot],
          recentCompletions: [],
          summary: {
            totalBots: 1,
            needsYouBots: 0,
            needsYouItems: 0,
            runningBots: 0,
            runningWorkers: 0,
            waitingBots: 0,
            justFinishedBots: 0,
            plannedBots: 0,
            errorBots: 0
          },
          autoBannerVisible: false,
          expandedGroupId: null,
          ownerAvatarDataUrl: null,
          theme: 'follow',
          viewMode: 'deck',
          degraded: { cliUnavailable: false, walWatcherActive: true }
        }
        fakeApp.openChatsCountCache = fakeCache
        fakeApp.avatarCache = new Map()
        fakeApp.selectedGroupFilter = null
        fakeApp.theme = 'follow'
        fakeApp.viewMode = 'deck'
        fakeApp.cardDetail = {
          isOpen: () => false,
          getOpenBotId: () => null,
          updateBotData: () => {}
        }
        fakeApp.nyReplyStore = { syncWithBots: () => {} }
        fakeApp.shouldDeferLiveRender = () => false
        fakeApp.scheduleRender = () => {}
        fakeApp.scheduleJustFinishedFades = () => {}

        fakeApp.applyPatch({
          seq: 2,
          generatedAt: BASE_NOW + 60_000,
          updatedBots: [{ ...baseBot, openChatsCount: 4 }],
          removedBotIds: [],
          summary: fakeApp.snapshot.summary
        })

        assert.equal(
          fakeApp.openChatsCountCache.get('bot-cnt'),
          4,
          'fleet.patch with changed openChatsCount must refresh cached count instead of staying locked at 1'
        )
      }
    })
  })
})
