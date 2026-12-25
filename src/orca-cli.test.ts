import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { describe, it } from 'node:test'
import {
  BoundedCliRunner,
  type CliExecJsonFn,
  closeBotChatsLocal,
  defaultExecOrcaJson,
  detectBotChatsCloseSupport,
  getOrcaExecutableFallbackCandidates,
  resolveOrcaExecutable,
  resolveWin32OrcaResourcesDir
} from './orca-cli.ts'

const MAC_ORCA_BIN = '/Applications/Orca.app/Contents/Resources/bin/orca'

describe('orca-cli real Orca JSON envelope compatibility', () => {
  it('detectBotChatsCloseSupport parses structured error object { code, message } for Missing <chat-id> and caches true', async () => {
    let calls = 0
    const runner = new BoundedCliRunner({
      execFn: (async () => {
        calls += 1
        return {
          id: 'local',
          ok: false,
          error: {
            code: 'invalid_argument',
            message: 'Missing <chat-id>'
          },
          _meta: { runtimeId: null }
        }
      }) as CliExecJsonFn
    })

    assert.equal(await detectBotChatsCloseSupport(runner), true)
    assert.equal(await detectBotChatsCloseSupport(runner), true)
    assert.equal(calls, 1, 'Definitive Missing <chat-id> probe result must be cached')
  })

  it('detectBotChatsCloseSupport parses structured error object for Unknown command and caches false', async () => {
    let calls = 0
    const runner = new BoundedCliRunner({
      execFn: (async () => {
        calls += 1
        return {
          id: 'local',
          ok: false,
          error: {
            code: 'invalid_argument',
            message: 'Unknown command: bot chats close',
            data: { suggestions: [], nextSteps: [] }
          },
          _meta: { runtimeId: null }
        }
      }) as CliExecJsonFn
    })

    assert.equal(await detectBotChatsCloseSupport(runner), false)
    assert.equal(await detectBotChatsCloseSupport(runner), false)
    assert.equal(calls, 1, 'Definitive Unknown command probe result must be cached as false')
  })

  it('detectBotChatsCloseSupport does not cache unrecognized structured error objects as false', async () => {
    let calls = 0
    const runner = new BoundedCliRunner({
      execFn: (async () => {
        calls += 1
        if (calls === 1) {
          return {
            id: 'local',
            ok: false,
            error: {
              code: 'runtime_unavailable',
              message: 'Orca runtime is starting up'
            }
          }
        }
        return {
          id: 'local',
          ok: false,
          error: {
            code: 'invalid_argument',
            message: 'Missing <chat-id>'
          }
        }
      }) as CliExecJsonFn
    })

    assert.equal(await detectBotChatsCloseSupport(runner), false)
    assert.equal(await detectBotChatsCloseSupport(runner), true)
    assert.equal(calls, 2)
  })

  it('closeBotChatsLocal parses chatId entries (real Orca CLI schema) and structured error messages', async () => {
    const runner = new BoundedCliRunner({
      execFn: (async () => ({
        id: 'req-1',
        ok: true,
        result: {
          bot: 'Alpha Ops',
          chats: [
            { chatId: 'chat-closed-1', title: 'Done task', status: 'closed' },
            {
              chatId: '00000000-0000-0000-0000-000000000000',
              title: null,
              status: 'refused',
              reason: 'Alpha Ops has no such chat here.'
            },
            {
              chatId: 'chat-unknown-1',
              title: 'Edge',
              status: 'skipped',
              reason: 'already closed'
            }
          ]
        }
      })) as CliExecJsonFn
    })

    const res = await closeBotChatsLocal(runner, 'Alpha Ops', [
      'chat-closed-1',
      '00000000-0000-0000-0000-000000000000',
      'chat-unknown-1'
    ])
    assert.equal(res.ok, true)
    assert.deepEqual(res.closedIds, ['chat-closed-1'])
    assert.deepEqual(res.refused, [
      {
        id: '00000000-0000-0000-0000-000000000000',
        reason: 'Alpha Ops has no such chat here.'
      },
      {
        id: 'chat-unknown-1',
        reason: 'already closed'
      }
    ])

    // Structured error on invalid bot name preserves real message
    const errRunner = new BoundedCliRunner({
      execFn: (async () => ({
        id: 'req-2',
        ok: false,
        error: {
          code: 'invalid_argument',
          message: 'No bot named Ghost'
        }
      })) as CliExecJsonFn
    })
    const errRes = await closeBotChatsLocal(errRunner, 'Ghost', ['chat-1'])
    assert.equal(errRes.ok, false)
    assert.equal(errRes.error, 'No bot named Ghost')

    // Structured Unknown command error invalidates close support cache
    let probeCalls = 0
    const legacyCloseRunner = new BoundedCliRunner({
      execFn: (async (args: readonly string[]) => {
        if (!args.includes('--chat')) {
          probeCalls += 1
          return {
            ok: false,
            error: { code: 'invalid_argument', message: 'Missing <chat-id>' }
          }
        }
        return {
          ok: false,
          error: {
            code: 'invalid_argument',
            message: 'Unknown command: bot chats close'
          }
        }
      }) as CliExecJsonFn
    })
    assert.equal(await detectBotChatsCloseSupport(legacyCloseRunner), true)
    const legacyClose = await closeBotChatsLocal(legacyCloseRunner, 'Alpha Ops', ['chat-1'])
    assert.equal(legacyClose.ok, false)
    assert.equal(legacyClose.error, 'Unknown command: bot chats close')
    assert.equal(await detectBotChatsCloseSupport(legacyCloseRunner), false)
    assert.equal(probeCalls, 1)
  })

  it('execFileJsonOnce + allowNonZeroJson parses non-zero exit structured JSON for both probe and close', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'orca-cli-probe-obj-'))
    const fakeOrcaBin = path.join(tmpDir, 'fake-orca.mjs')
    const script = `#!${process.execPath}
const args = process.argv.slice(2);
if (args[0] === 'bot' && args[1] === 'chats' && args[2] === 'close' && !args.includes('--chat')) {
  process.stdout.write(JSON.stringify({
    id: 'local',
    ok: false,
    error: { code: 'invalid_argument', message: 'Missing <chat-id>' },
    _meta: { runtimeId: null }
  }));
  process.exit(1);
}
process.stdout.write(JSON.stringify({
  id: 'req-fake',
  ok: true,
  result: {
    bot: 'Alpha Ops',
    chats: [
      {
        chatId: '00000000-0000-0000-0000-000000000000',
        title: null,
        status: 'refused',
        reason: 'Alpha Ops has no such chat here.'
      }
    ]
  }
}));
process.exit(1);
`
    fs.writeFileSync(fakeOrcaBin, script, { mode: 0o755 })

    const prevOrcaBin = process.env.ORCA_BIN
    process.env.ORCA_BIN = fakeOrcaBin
    const runner = new BoundedCliRunner({ timeoutMs: 10_000 })
    try {
      assert.equal(await detectBotChatsCloseSupport(runner), true)
      const closeRes = await closeBotChatsLocal(runner, 'Alpha Ops', [
        '00000000-0000-0000-0000-000000000000'
      ])
      assert.equal(closeRes.ok, true)
      assert.deepEqual(closeRes.closedIds, [])
      assert.deepEqual(closeRes.refused, [
        {
          id: '00000000-0000-0000-0000-000000000000',
          reason: 'Alpha Ops has no such chat here.'
        }
      ])
    } finally {
      runner.dispose()
      if (prevOrcaBin === undefined) delete process.env.ORCA_BIN
      else process.env.ORCA_BIN = prevOrcaBin
      fs.rmSync(tmpDir, { recursive: true, force: true })
    }
  })

  it('macOS ENOENT fallback to MAC_ORCA_BIN preserves allowNonZeroJson under stripped PATH', async (t) => {
    if (process.platform !== 'darwin' || !fs.existsSync(MAC_ORCA_BIN)) {
      t.skip('macOS Orca.app binary not present in this environment')
      return
    }
    const prevPath = process.env.PATH
    const prevOrcaBin = process.env.ORCA_BIN
    const prevOrcaCliCommand = process.env.ORCA_CLI_COMMAND
    process.env.PATH = '/usr/bin:/bin'
    delete process.env.ORCA_BIN
    delete process.env.ORCA_CLI_COMMAND
    const runner = new BoundedCliRunner({ timeoutMs: 10_000 })
    try {
      assert.equal(await detectBotChatsCloseSupport(runner), true)
    } finally {
      runner.dispose()
      if (prevPath === undefined) delete process.env.PATH
      else process.env.PATH = prevPath
      if (prevOrcaBin === undefined) delete process.env.ORCA_BIN
      else process.env.ORCA_BIN = prevOrcaBin
      if (prevOrcaCliCommand === undefined) delete process.env.ORCA_CLI_COMMAND
      else process.env.ORCA_CLI_COMMAND = prevOrcaCliCommand
    }
  })
})

describe('orca-cli Windows bun-aot executable & resources root resolution', () => {
  it('resolveWin32OrcaResourcesDir resolves bun-aot, nested resources ancestors, legacy Electron, mixed slashes, and direct resources paths', () => {

    assert.equal(
      resolveWin32OrcaResourcesDir(
        'C:\\Users\\alice\\AppData\\Local\\Programs\\orca\\resources\\runtime\\bun-aot\\orca-runtime.exe'
      ),
      'C:\\Users\\alice\\AppData\\Local\\Programs\\orca\\resources'
    )
    assert.equal(
      resolveWin32OrcaResourcesDir(
        'C:\\Users\\dev\\resources\\orca\\resources\\runtime\\bun-aot\\orca-runtime.exe'
      ),
      'C:\\Users\\dev\\resources\\orca\\resources'
    )
    assert.equal(
      resolveWin32OrcaResourcesDir(
        'C:\\Users\\dev\\resources\\runtime\\orca\\resources\\runtime\\bun-aot\\orca-runtime.exe'
      ),
      'C:\\Users\\dev\\resources\\runtime\\orca\\resources'
    )
    assert.equal(
      resolveWin32OrcaResourcesDir('C:\\Users\\dev\\resources\\orca\\Orca.exe'),
      'C:\\Users\\dev\\resources\\orca\\resources'
    )
    assert.equal(
      resolveWin32OrcaResourcesDir('D:\\Orca Preview\\Orca.exe'),
      'D:\\Orca Preview\\resources'
    )
    assert.equal(
      resolveWin32OrcaResourcesDir('D:/Portable/Orca/resources/runtime/bun-aot/orca-runtime.exe'),
      'D:\\Portable\\Orca\\resources'
    )
    assert.equal(
      resolveWin32OrcaResourcesDir('D:\\Portable\\Orca\\resources\\orca-runtime.exe'),
      'D:\\Portable\\Orca\\resources'
    )
    assert.equal(
      resolveWin32OrcaResourcesDir('D:\\Portable\\Orca\\resources\\runtime\\orca-runtime.exe'),
      'D:\\Portable\\Orca\\resources'
    )
    assert.equal(
      resolveWin32OrcaResourcesDir('D:\\Orca\\Resources\\Runtime\\Bun-AOT\\orca-runtime.exe'),
      'D:\\Orca\\Resources'
    )
    assert.equal(resolveWin32OrcaResourcesDir('   '), '')
  })

  it('resolveOrcaExecutable handles win32 bun-aot/legacy paths, ORCA_BIN > ORCA_CLI_COMMAND priority, and override="" isolation', () => {
    assert.equal(
      resolveOrcaExecutable(
        '',
        'win32',
        'C:\\Users\\alice\\AppData\\Local\\Programs\\orca\\resources\\runtime\\bun-aot\\orca-runtime.exe'
      ),
      'C:\\Users\\alice\\AppData\\Local\\Programs\\orca\\resources\\bin\\orca.exe'
    )
    assert.equal(
      resolveOrcaExecutable(
        '',
        'win32',
        'C:\\Users\\dev\\resources\\orca\\resources\\runtime\\bun-aot\\orca-runtime.exe'
      ),
      'C:\\Users\\dev\\resources\\orca\\resources\\bin\\orca.exe'
    )
    assert.equal(
      resolveOrcaExecutable('', 'win32', 'C:\\Users\\dev\\resources\\orca\\Orca.exe'),
      'C:\\Users\\dev\\resources\\orca\\resources\\bin\\orca.exe'
    )
    assert.equal(
      resolveOrcaExecutable(
        '',
        'win32',
        'D:/Portable/Orca/resources/runtime/bun-aot/orca-runtime.exe'
      ),
      'D:\\Portable\\Orca\\resources\\bin\\orca.exe'
    )
    assert.equal(
      resolveOrcaExecutable('', 'win32', 'D:\\Portable\\Orca\\resources\\orca-runtime.exe'),
      'D:\\Portable\\Orca\\resources\\bin\\orca.exe'
    )
    assert.equal(resolveOrcaExecutable('', 'darwin', '/Applications/Orca.app/Contents/MacOS/Orca'), 'orca')
    assert.equal(resolveOrcaExecutable('', 'linux', '/opt/orca/resources/runtime/bun-aot/orca-runtime'), 'orca')

    const prevOrcaBin = process.env.ORCA_BIN
    const prevOrcaCliCommand = process.env.ORCA_CLI_COMMAND
    try {
      process.env.ORCA_BIN = '  /custom/orca-bin  '
      process.env.ORCA_CLI_COMMAND = '/custom/orca-cli-cmd'
      assert.equal(resolveOrcaExecutable(), '/custom/orca-bin')
      // Explicit empty override must stay isolated from process.env
      assert.equal(
        resolveOrcaExecutable(
          '',
          'win32',
          'D:\\Portable\\Orca\\resources\\runtime\\bun-aot\\orca-runtime.exe'
        ),
        'D:\\Portable\\Orca\\resources\\bin\\orca.exe'
      )

      delete process.env.ORCA_BIN
      assert.equal(resolveOrcaExecutable(), '/custom/orca-cli-cmd')

      process.env.ORCA_BIN = '   '
      assert.equal(resolveOrcaExecutable(), '/custom/orca-cli-cmd')
    } finally {
      if (prevOrcaBin === undefined) delete process.env.ORCA_BIN
      else process.env.ORCA_BIN = prevOrcaBin
      if (prevOrcaCliCommand === undefined) delete process.env.ORCA_CLI_COMMAND
      else process.env.ORCA_CLI_COMMAND = prevOrcaCliCommand
    }
  })

  it('defaultExecOrcaJson falls back across deduplicated existing win32 candidates on ENOENT unless ORCA_BIN is set', async () => {
    const controller = new AbortController()
    const execCalls: string[] = []
    const existing = new Set<string>([
      'C:\\Users\\alice\\AppData\\Local\\Programs\\orca\\resources\\bin\\orca.exe'
    ])

    const result = await defaultExecOrcaJson(
      ['worktree', 'ps', '--json'],
      controller.signal,
      4_000,
      undefined,
      {
        platform: 'win32',
        execPath: 'D:\\Temp\\unpacked-runtime\\bun-aot\\orca-runtime.exe',
        env: {
          ORCA_CLI_BIN_DIR: 'Z:\\Missing\\bin',
          LOCALAPPDATA: 'C:\\Users\\alice\\AppData\\Local',
          ProgramFiles: 'C:\\Program Files'
        },
        resourcesPath: 'Z:\\Missing\\resources',
        existsSync: (target) => existing.has(target),
        execFileJson: async (bin) => {
          execCalls.push(bin)
          if (execCalls.length === 1) {
            const err = new Error(`spawn ${bin} ENOENT`) as Error & { code?: string }
            err.code = 'ENOENT'
            throw err
          }
          return { ok: true, bin }
        }
      }
    )

    assert.deepEqual(execCalls, [
      'D:\\Temp\\unpacked-runtime\\bun-aot\\resources\\bin\\orca.exe',
      'C:\\Users\\alice\\AppData\\Local\\Programs\\orca\\resources\\bin\\orca.exe'
    ])
    assert.deepEqual(result, {
      ok: true,
      bin: 'C:\\Users\\alice\\AppData\\Local\\Programs\\orca\\resources\\bin\\orca.exe'
    })

    // When ORCA_BIN is explicitly set, ENOENT must NOT silently fall back
    const explicitCalls: string[] = []
    await assert.rejects(
      async () =>
        await defaultExecOrcaJson(
          ['worktree', 'ps', '--json'],
          controller.signal,
          4_000,
          undefined,
          {
            platform: 'win32',
            execPath: 'D:\\Temp\\unpacked-runtime\\bun-aot\\orca-runtime.exe',
            env: {
              ORCA_BIN: 'C:\\Missing\\explicit-orca.exe',
              LOCALAPPDATA: 'C:\\Users\\alice\\AppData\\Local'
            },
            existsSync: () => true,
            execFileJson: async (bin) => {
              explicitCalls.push(bin)
              const err = new Error(`spawn ${bin} ENOENT`) as Error & { code?: string }
              err.code = 'ENOENT'
              throw err
            }
          }
        ),
      /ENOENT/
    )
    assert.deepEqual(explicitCalls, ['C:\\Missing\\explicit-orca.exe'])

    // Non-ENOENT errors (e.g. EACCES) must NOT trigger fallback
    const eaccesCalls: string[] = []
    await assert.rejects(
      async () =>
        await defaultExecOrcaJson(
          ['worktree', 'ps', '--json'],
          controller.signal,
          4_000,
          undefined,
          {
            platform: 'win32',
            execPath: 'D:\\Temp\\unpacked-runtime\\bun-aot\\orca-runtime.exe',
            env: {
              LOCALAPPDATA: 'C:\\Users\\alice\\AppData\\Local'
            },
            existsSync: () => true,
            execFileJson: async (bin) => {
              eaccesCalls.push(bin)
              const err = new Error(`spawn ${bin} EACCES`) as Error & { code?: string }
              err.code = 'EACCES'
              throw err
            }
          }
        ),
      /EACCES/
    )
    assert.deepEqual(eaccesCalls, [
      'D:\\Temp\\unpacked-runtime\\bun-aot\\resources\\bin\\orca.exe'
    ])

    // On Linux with /usr/bin/bun execPath, even if /usr/bin/orca exists (GNOME screen reader), never fall back to it
    const linuxCalls: string[] = []
    await assert.rejects(
      async () =>
        await defaultExecOrcaJson(
          ['worktree', 'ps', '--json'],
          controller.signal,
          4_000,
          undefined,
          {
            platform: 'linux',
            execPath: '/usr/bin/bun',
            env: {},
            existsSync: (target) => target === '/usr/bin/orca' || target === '/bin/orca',
            execFileJson: async (bin) => {
              linuxCalls.push(bin)
              const err = new Error(`spawn ${bin} ENOENT`) as Error & { code?: string }
              err.code = 'ENOENT'
              throw err
            }
          }
        ),
      /ENOENT/
    )
    assert.deepEqual(linuxCalls, ['orca'])
  })

  it('getOrcaExecutableFallbackCandidates orders win32/darwin/linux candidates and blocks Linux /usr/bin/orca screen reader', () => {
    const getCandidates = getOrcaExecutableFallbackCandidates

    // win32 candidate ordering and deduplication
    const winCandidates = getCandidates({
      primary: 'D:\\Other\\resources\\bin\\orca.exe',
      platform: 'win32',
      execPath: 'C:\\Custom\\orca\\resources\\runtime\\bun-aot\\orca-runtime.exe',
      resourcesPath: 'C:\\ResPath',
      env: {
        ORCA_CLI_COMMAND: 'C:\\CliCmd\\orca.exe',
        ORCA_CLI_BIN_DIR: 'C:\\CliBinDir',
        LOCALAPPDATA: 'C:\\Users\\alice\\AppData\\Local',
        ProgramFiles: 'C:\\Program Files'
      }
    })
    assert.equal(winCandidates[0], 'C:\\CliCmd\\orca.exe')
    assert.equal(winCandidates[1], 'C:\\CliBinDir\\orca.exe')
    assert.equal(winCandidates[2], 'C:\\ResPath\\bin\\orca.exe')
    assert.ok(winCandidates.includes('C:\\Custom\\orca\\resources\\bin\\orca.exe'))
    assert.ok(
      winCandidates.includes('C:\\Users\\alice\\AppData\\Local\\Programs\\orca\\resources\\bin\\orca.exe')
    )
    assert.ok(winCandidates.includes('C:\\Program Files\\orca\\resources\\bin\\orca.exe'))
    assert.equal(new Set(winCandidates.map((c) => c.toLowerCase())).size, winCandidates.length)

    // darwin candidate ordering from custom .app bundle execPath
    const macCandidates = getCandidates({
      primary: 'orca',
      platform: 'darwin',
      execPath: '/Users/dev/Apps/Orca.app/Contents/Resources/runtime/bun-aot/orca-runtime',
      env: { ORCA_CLI_COMMAND: '/opt/orca/bin/orca' }
    })
    assert.deepEqual(macCandidates, [
      '/opt/orca/bin/orca',
      '/Users/dev/Apps/Orca.app/Contents/Resources/bin/orca',
      MAC_ORCA_BIN
    ])

    // linux candidate search up to 4 ancestors, strictly excluding /usr/bin/orca and /bin/orca
    const linuxCustom = getCandidates({
      primary: 'orca',
      platform: 'linux',
      execPath: '/opt/orca/resources/runtime/bun-aot/orca-runtime',
      env: {}
    })
    assert.ok(linuxCustom.includes('/opt/orca/resources/bin/orca'))
    assert.ok(linuxCustom.includes('/opt/orca/bin/orca'))
    assert.ok(!linuxCustom.includes('/usr/bin/orca'))

    const linuxSystemRuntime = getCandidates({
      primary: 'orca',
      platform: 'linux',
      execPath: '/usr/bin/bun',
      env: {}
    })
    assert.ok(!linuxSystemRuntime.includes('/usr/bin/orca'))
    assert.ok(!linuxSystemRuntime.includes('/bin/orca'))
  })
})
