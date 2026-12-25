import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { after, before, describe, it } from 'node:test'
import type { OrcaWorkerApi } from 'orca/worker'
import {
  BoundedCliRunner,
  activateWorktreeLocal,
  isPtyTerminalHandle,
  switchTerminalLocal
} from './orca-cli.ts'
import { FleetEngine } from './worker.ts'
import type { FocusResult } from './protocol.ts'

function createMockOrca(options: {
  workspaces?: Array<Record<string, unknown>>
  agentsByWs?: Record<string, Array<Record<string, unknown>>>
  hostHandler?: (method: string, params: unknown) => Promise<unknown>
}) {
  const storageMap = new Map<string, unknown>()
  const rpcHandlers = new Map<string, (input: unknown, ctx: unknown) => unknown>()
  const hostCalls: Array<{ method: string; params: unknown }> = []
  const logs: string[] = []
  let workspaces = options.workspaces ?? []
  const agentsByWs = options.agentsByWs ?? {}

  const orca = {
    api: { major: 1, minor: 10 },
    grantedCapabilities: ['workspace:read', 'workspace:write', 'agent:read', 'storage:own'],
    log(msg: string) {
      logs.push(msg)
    },
    commands: { register: () => ({ dispose() {} }) },
    hooks: { on: () => ({ dispose() {} }) },
    events: { on: () => ({ dispose() {} }) },
    panels: {
      handle(name: string, handler: (input: unknown, ctx: unknown) => unknown) {
        rpcHandlers.set(name, handler)
        return { dispose() {} }
      },
      post() {}
    },
    storage: {
      async get(key: string) {
        return (storageMap.get(key) ?? null) as never
      },
      async set(key: string, value: unknown) {
        storageMap.set(key, value)
      },
      async delete(key: string) {
        storageMap.delete(key)
      },
      async keys() {
        return [...storageMap.keys()]
      },
      onDidChange: () => ({ dispose() {} })
    },
    settings: {
      async get() {
        return {}
      },
      async set() {},
      onDidChange: () => ({ dispose() {} })
    },
    secrets: {
      async get() {
        return null
      },
      async set() {},
      async delete() {}
    },
    host: {
      has: () => true,
      async call(method: string, params?: unknown) {
        hostCalls.push({ method, params })
        if (options.hostHandler) {
          const custom = await options.hostHandler(method, params)
          if (custom !== undefined) return custom
        }
        if (method === 'workspace.list') {
          return { workspaces, truncated: false }
        }
        if (method === 'agents.list') {
          const wsId = (params as { workspaceId?: string } | undefined)?.workspaceId ?? ''
          return { agents: agentsByWs[wsId] ?? [] }
        }
        if (method === 'workspace.open') {
          return { opened: true }
        }
        if (method === 'terminal.focus') {
          return { focused: true }
        }
        return {}
      }
    }
  }

  const callRpc = async <T = unknown>(name: string, input?: unknown): Promise<T> => {
    const h = rpcHandlers.get(name)
    assert.ok(h, `RPC handler ${name} not registered`)
    return (await h(input, {
      panel: { id: 'panel-1', surface: 'panel', contributionId: 'fleet' },
      signal: new AbortController().signal
    })) as T
  }

  return {
    orca: orca as unknown as OrcaWorkerApi,
    hostCalls,
    logs,
    callRpc,
    setWorkspaces(next: Array<Record<string, unknown>>) {
      workspaces = next
    }
  }
}

describe('Item 991: Worker Jump (PTY + Structured Worktree) & Independent Chat Window Jump Verification', () => {
  let tmpDir = ''
  let botPath = ''

  before(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'bf-991-'))
    botPath = path.join(tmpDir, 'orca-pluginer')
    fs.mkdirSync(botPath, { recursive: true })
    fs.writeFileSync(
      path.join(botPath, 'bot.json'),
      JSON.stringify({
        id: 'bot-pluginer',
        name: 'orca pluginer',
        agent: 'antigravity'
      })
    )
  })

  after(() => {
    if (tmpDir) fs.rmSync(tmpDir, { recursive: true, force: true })
  })

  it('1. isPtyTerminalHandle accepts real PTY handles and strictly rejects structworker_* and unsafe inputs', () => {
    assert.equal(isPtyTerminalHandle('term_abc123-def'), true)
    assert.equal(isPtyTerminalHandle('pty-term-77'), true)
    assert.equal(isPtyTerminalHandle('structworker_9b8594e8-7b1f-40e0-84a6-1c9d96b5cdf6'), false)
    assert.equal(isPtyTerminalHandle(''), false)
    assert.equal(isPtyTerminalHandle(null), false)
    assert.equal(isPtyTerminalHandle('term_bad\nflag'), false)
    assert.equal(isPtyTerminalHandle('--inject'), false)
  })

  it('2. switchTerminalLocal & activateWorktreeLocal invoke sanitized local CLI commands', async () => {
    const cliCalls: string[][] = []
    const runner = new BoundedCliRunner({
      execFn: async (args) => {
        cliCalls.push([...args])
        if (args[0] === 'terminal' && args[1] === 'switch') {
          return { ok: true, result: { focus: { navigated: true } } }
        }
        if (args[0] === 'worktree' && args[1] === 'activate') {
          return { ok: true, result: { activated: true, hostWindow: 'requested' } }
        }
        return { ok: false }
      }
    })

    // Rejects structworker_ without spawning CLI
    const sw = await switchTerminalLocal(runner, 'structworker_1234')
    assert.equal(sw, false)
    assert.equal(cliCalls.length, 0)

    // Accepts real PTY term_ handle
    const pty = await switchTerminalLocal(runner, 'term_abc123')
    assert.equal(pty, true)
    assert.deepEqual(cliCalls[0], [
      'terminal',
      'switch',
      '--terminal',
      'term_abc123',
      '--environment',
      'local',
      '--json'
    ])

    // Activates git worktree cleanly
    const act = await activateWorktreeLocal(runner, {
      worktreeId: 'repo1::/work/feat-xmas',
      path: '/work/feat-xmas'
    })
    assert.equal(act, true)
    assert.deepEqual(cliCalls[1], [
      'worktree',
      'activate',
      '--worktree',
      'id:repo1::/work/feat-xmas',
      '--environment',
      'local',
      '--json'
    ])

    // When worktreeId fell back to an absolute path, MUST use path: selector (never id:/abs/path)
    const pathOnlyAct = await activateWorktreeLocal(runner, {
      worktreeId: '/work/fallback-only',
      path: '/work/fallback-only'
    })
    assert.equal(pathOnlyAct, true)
    assert.deepEqual(cliCalls[2], [
      'worktree',
      'activate',
      '--worktree',
      'path:/work/fallback-only',
      '--environment',
      'local',
      '--json'
    ])

    // When id: selector fails, falls back sequentially to path: selector
    const fallbackCalls: string[][] = []
    const fallbackRunner = new BoundedCliRunner({
      execFn: async (args) => {
        fallbackCalls.push([...args])
        if (args[3]?.startsWith('id:')) {
          return { ok: false, error: { message: 'worktree id drifted' } }
        }
        return { ok: true, result: { activated: true } }
      }
    })
    const recovered = await activateWorktreeLocal(fallbackRunner, {
      worktreeId: 'stale-repo::/work/feat-drifted',
      path: '/work/feat-drifted'
    })
    assert.equal(recovered, true)
    assert.deepEqual(
      fallbackCalls.map((c) => c[3]),
      ['id:stale-repo::/work/feat-drifted', 'path:/work/feat-drifted']
    )
  })

  it('3. focusWorkerChat on structured worker (structworker_*) skips terminal.focus, re-syncs stale workspaceListId on open failure, and falls back to orca worktree activate', async () => {
    const workerPath = '/work/orca-bot-fleet/feat-xmas'
    const workerWtId = `75ed::${workerPath}`
    const cliCalls: string[][] = []

    const cliExecFn = async (args: readonly string[]) => {
      cliCalls.push([...args])
      if (args[0] === 'worktree' && args[1] === 'activate') {
        return { ok: true, result: { activated: true, hostWindow: 'requested' } }
      }
      return { ok: true, result: {} }
    }

    let failWorkspaceOpen = true
    const mock = createMockOrca({
      workspaces: [
        { id: 'folder:bot-pluginer', kind: 'folder', name: 'orca pluginer', path: botPath, branch: null, hostId: 'local' },
        { id: 'identity:wt2:local:stale-id', kind: 'worktree', name: 'feat-xmas', path: workerPath, branch: 'feat-xmas', hostId: 'local' }
      ],
      hostHandler: async (method, params) => {
        if (method === 'workspace.open') {
          const wsId = (params as { workspaceId?: string })?.workspaceId
          if (failWorkspaceOpen) {
            throw new Error(`workspace not found: ${wsId}`)
          }
          if (wsId === 'identity:wt2:local:fresh-id') {
            return { opened: true }
          }
          throw new Error(`stale id: ${wsId}`)
        }
        return undefined
      }
    })

    const engine = new FleetEngine(mock.orca, {
      botsRoot: tmpDir,
      cliExecFn,
      enableWatchers: false
    })
    await engine.start()
    try {
      engine.applyWorktreePsSnapshot(
        [
          {
            worktreeId: 'folder:bot-pluginer',
            path: botPath,
            displayName: 'orca pluginer',
            repo: 'Bots',
            branch: null,
            botName: 'orca pluginer',
            botHome: true,
            status: 'inactive',
            unread: false,
            isActive: false,
            lastActivityAt: Date.now(),
            prLink: null,
            agents: []
          },
          {
            worktreeId: workerWtId,
            path: workerPath,
            displayName: 'feat-xmas',
            repo: 'orca-bot-fleet',
            branch: 'refs/heads/feat-xmas',
            botName: 'orca pluginer',
            botHome: false,
            status: 'working',
            unread: false,
            isActive: false,
            lastActivityAt: Date.now(),
            prLink: null,
            agents: [
              {
                state: 'working',
                outcome: null,
                agentType: 'antigravity',
                taskTitle: '實作聖誕微元素',
                displayName: null,
                conversationName: '實作聖誕微元素',
                paneKey: 'structured-agent-session-914c7a69:abc',
                parentPaneKey: null,
                orcaSessionId: '914c7a69-93fc-4dee-9177-a8eda3c5f5bd',
                updatedAt: Date.now(),
                activity: null,
                lastAssistantMessage: null
              }
            ]
          }
        ],
        [
          {
            dispatchId: 'ctx_struct_1',
            taskId: 'task_1',
            state: 'ready',
            outcome: 'in_progress',
            liveness: 'live',
            agent: 'antigravity',
            terminal: 'structworker_9b8594e8-7b1f-40e0-84a6-1c9d96b5cdf6',
            terminalState: 'active',
            workspaceId: workerWtId,
            workspacePath: workerPath
          }
        ],
        Date.now()
      )

      // 3a. When workspace.open fails on all candidates, falls back cleanly to orca worktree activate (and NEVER calls terminal.focus for structworker_*)
      const resActivate = await mock.callRpc<FocusResult>('fleet.focusWorker', {
        botId: 'bot-pluginer',
        workerId: 'ctx_struct_1'
      })
      assert.equal(resActivate.ok, true)
      assert.equal(resActivate.method, 'worktree.activate')
      assert.equal(
        mock.hostCalls.some((c) => c.method === 'terminal.focus'),
        false,
        'Must NEVER pass structworker_* to terminal.focus'
      )
      assert.ok(
        cliCalls.some((c) => c[0] === 'worktree' && c[1] === 'activate'),
        'Must fall back to orca worktree activate when workspace.open fails'
      )

      // 3b. When workspaceListId was stale but syncHostWorkspaces returns a fresh ID, re-sync recovers via workspace.open
      failWorkspaceOpen = false
      mock.setWorkspaces([
        { id: 'folder:bot-pluginer', kind: 'folder', name: 'orca pluginer', path: botPath, branch: null, hostId: 'local' },
        { id: 'identity:wt2:local:fresh-id', kind: 'worktree', name: 'feat-xmas', path: workerPath, branch: 'feat-xmas', hostId: 'local' }
      ])
      const resResync = await mock.callRpc<FocusResult>('fleet.focusWorker', {
        botId: 'bot-pluginer',
        workerId: 'ctx_struct_1'
      })
      assert.equal(resResync.ok, true)
      assert.equal(resResync.method, 'workspace.open')
    } finally {
      engine.dispose()
    }
  })

  it('4. focusWorkerChat on real PTY worker (term_*) seeds terminalId from orchestration worker-list and falls back to orca terminal switch', async () => {
    const workerPath = '/work/orca-bot-fleet/pty-worker'
    const workerWtId = `75ed::${workerPath}`
    const cliCalls: string[][] = []
    const cliExecFn = async (args: readonly string[]) => {
      cliCalls.push([...args])
      if (args[0] === 'terminal' && args[1] === 'switch') {
        return { ok: true, result: { focus: { navigated: true } } }
      }
      return { ok: true, result: {} }
    }

    const mock = createMockOrca({
      workspaces: [
        { id: 'folder:bot-pluginer', kind: 'folder', name: 'orca pluginer', path: botPath, branch: null, hostId: 'local' },
        { id: 'identity:wt2:local:pty-ws', kind: 'worktree', name: 'pty-worker', path: workerPath, branch: 'pty-worker', hostId: 'local' }
      ],
      hostHandler: async (method) => {
        if (method === 'terminal.focus') {
          return { focused: false }
        }
        return undefined
      }
    })

    const engine = new FleetEngine(mock.orca, {
      botsRoot: tmpDir,
      cliExecFn,
      enableWatchers: false
    })
    await engine.start()
    try {
      engine.applyWorktreePsSnapshot(
        [
          {
            worktreeId: workerWtId,
            path: workerPath,
            displayName: 'pty-worker',
            repo: 'orca-bot-fleet',
            branch: 'refs/heads/pty-worker',
            botName: 'orca pluginer',
            botHome: false,
            status: 'working',
            unread: false,
            isActive: false,
            lastActivityAt: Date.now(),
            prLink: null,
            agents: []
          }
        ],
        [
          {
            dispatchId: 'ctx_pty_1',
            taskId: 'task_pty',
            state: 'ready',
            outcome: 'in_progress',
            liveness: 'live',
            agent: 'codex',
            terminal: 'term_real_pty_777',
            terminalState: 'active',
            workspaceId: workerWtId,
            workspacePath: workerPath
          }
        ],
        Date.now()
      )

      const res = await mock.callRpc<FocusResult>('fleet.focusWorker', {
        botId: 'bot-pluginer',
        workerId: 'ctx_pty_1'
      })
      assert.equal(res.ok, true)
      assert.equal(res.method, 'terminal.switch')
      assert.ok(
        mock.hostCalls.some(
          (c) => c.method === 'terminal.focus' && (c.params as { terminalId?: string })?.terminalId === 'term_real_pty_777'
        ),
        'Must attempt terminal.focus with seeded PTY term_* handle'
      )
      assert.ok(
        cliCalls.some((c) => c[0] === 'terminal' && c[1] === 'switch' && c[3] === 'term_real_pty_777'),
        'Must fall back to orca terminal switch when terminal.focus returns focused:false'
      )
    } finally {
      engine.dispose()
    }
  })

  it('5. Independent Side Chat, Peer Collab, and Needs-You jump entries all invoke orca bot chats open --focus with exact chatId', async () => {
    const cliCalls: string[][] = []
    const cliExecFn = async (args: readonly string[]) => {
      cliCalls.push([...args])
      return { ok: true, result: { focused: true } }
    }

    const mock = createMockOrca({
      workspaces: [
        { id: 'folder:bot-pluginer', kind: 'folder', name: 'orca pluginer', path: botPath, branch: null, hostId: 'local' }
      ]
    })
    const engine = new FleetEngine(mock.orca, {
      botsRoot: tmpDir,
      cliExecFn,
      enableWatchers: false
    })
    await engine.start()
    try {
      const sideRes = await mock.callRpc<FocusResult>('fleet.focusBotChat', {
        botId: 'bot-pluginer',
        chatId: '20df2728-dea9-469b-a20c-f901ec0b9241'
      })
      assert.equal(sideRes.ok, true)
      assert.equal(sideRes.method, 'bot.chats.open')

      const nyRes = await mock.callRpc<FocusResult>('fleet.focusNeedsYou', {
        botId: 'bot-pluginer',
        chatId: 'd5051f1d-277d-4e8a-b2f2-62cd314bc342'
      })
      assert.equal(nyRes.ok, true)
      assert.equal(nyRes.method, 'bot.chats.open')

      const collabRes = await mock.callRpc<FocusResult>('fleet.focusPeerCollab', {
        helperBotId: 'bot-pluginer',
        targetChatId: 'chat:8ae22ec6-ff1a-4cdb-a839-06419d148167',
        topicShort: '審查 PR'
      })
      assert.equal(collabRes.ok, true)
      assert.equal(collabRes.method, 'bot.chats.open')

      assert.equal(cliCalls.length, 3)
      for (const call of cliCalls) {
        assert.equal(call[0], 'bot')
        assert.equal(call[1], 'chats')
        assert.equal(call[2], 'open')
        assert.ok(call.includes('--focus'), 'Every interactive chat jump must pass --focus')
      }
    } finally {
      engine.dispose()
    }
  })
})
