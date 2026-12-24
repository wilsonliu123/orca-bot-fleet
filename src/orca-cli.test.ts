import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { describe, it } from 'node:test'
import {
  BoundedCliRunner,
  type CliExecJsonFn,
  closeBotChatsLocal,
  detectBotChatsCloseSupport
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
    process.env.PATH = '/usr/bin:/bin'
    delete process.env.ORCA_BIN
    const runner = new BoundedCliRunner({ timeoutMs: 10_000 })
    try {
      assert.equal(await detectBotChatsCloseSupport(runner), true)
    } finally {
      runner.dispose()
      if (prevPath === undefined) delete process.env.PATH
      else process.env.PATH = prevPath
      if (prevOrcaBin === undefined) delete process.env.ORCA_BIN
      else process.env.ORCA_BIN = prevOrcaBin
    }
  })
})
