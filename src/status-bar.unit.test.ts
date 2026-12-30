import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import {
  BoundedCliRunner,
  openPluginPanelLocal,
  resolvePluginKeyLocal
} from './orca-cli.ts'
import { computeStatusBarView, normalizeStatusBarLocale } from './status-bar.ts'

describe('status-bar unit helpers: pluginKey resolution, openPluginPanelLocal, and edge guards', () => {
  it('resolvePluginKeyLocal finds local.bot-fleet when id is null and prefers running plugin', async () => {
    const calls: string[][] = []
    const runner = new BoundedCliRunner({
      execFn: async (args) => {
        calls.push([...args])
        return {
          ok: true,
          result: {
            plugins: [
              { pluginKey: 'stablyai.orca-docx', name: 'Word Document Viewer', status: 'idle', panels: [] },
              { pluginKey: 'wilsonliu123.bot-fleet', name: 'Bot Fleet', status: 'idle', panels: [{ id: 'fleet' }] },
              { pluginKey: 'local.bot-fleet', name: 'Bot Fleet', status: 'running', panels: [{ id: 'fleet' }] }
            ]
          }
        }
      }
    })

    const key = await resolvePluginKeyLocal(runner)
    assert.equal(key, 'local.bot-fleet')
    assert.deepEqual(calls[0], ['plugin', 'list', '--environment', 'local', '--json'])
    runner.dispose()
  })

  it('openPluginPanelLocal auto-resolves pluginKey when omitted and parses no_workspace failure', async () => {
    const calls: string[][] = []
    const runner = new BoundedCliRunner({
      execFn: async (args) => {
        calls.push([...args])
        if (args[0] === 'plugin' && args[1] === 'list') {
          return {
            ok: true,
            result: {
              plugins: [
                { pluginKey: 'local.bot-fleet', name: 'Bot Fleet', status: 'running', panels: [{ id: 'fleet' }] }
              ]
            }
          }
        }
        return {
          ok: false,
          error: { code: 'no_workspace', message: 'No active workspace to show panel' }
        }
      }
    })

    const res = await openPluginPanelLocal(runner, { panelId: 'fleet' })
    assert.equal(res.ok, false)
    assert.equal(res.errorCode, 'no_workspace')
    assert.equal(calls.length, 2)
    assert.deepEqual(calls[1], [
      'plugin',
      'open',
      'local.bot-fleet',
      '--panel',
      'fleet',
      '--environment',
      'local',
      '--json'
    ])
    runner.dispose()
  })

  it('computeStatusBarView handles non-finite maxTextChars, regional indicator flags, and locale normalization', () => {
    assert.equal(normalizeStatusBarLocale('zh_Hant_TW'), 'zh-TW')
    assert.equal(normalizeStatusBarLocale('zh-Hans-CN'), 'zh-CN')
    assert.equal(normalizeStatusBarLocale('plugin:local.bot-fleet/de-DE'), 'de')
    assert.equal(normalizeStatusBarLocale('unknown-XX'), 'en')

    const view = computeStatusBarView({
      bots: [
        {
          id: 'b-flag',
          name: '🇹🇼🚀FlagBot',
          state: 'needs_you',
          needsYouCount: 2
        }
      ],
      syncState: 'ready',
      syncElapsedMs: 400,
      locale: 'zh-TW',
      canOpenPanel: true,
      maxTextChars: Number.NaN
    })
    assert.equal(view.priority, 'P1')
    assert.equal(view.payload.text, '待拍板 2')
    assert.ok(view.payload.tooltip?.includes('FlagBot (2)'))
    assert.equal(/\p{Regional_Indicator}|\p{Extended_Pictographic}/u.test(view.payload.tooltip ?? ''), false)
  })
})
