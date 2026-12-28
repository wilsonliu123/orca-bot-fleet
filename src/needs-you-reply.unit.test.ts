import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { describe, it } from 'node:test'
import type { OrcaWorkerApi } from 'orca/worker'
import { parseBotItemDetail, validateAndFormatNeedsYouReply } from './needs-you-reply.ts'
import { type CliExecJsonFn, parseBotOpenItemsPayload } from './orca-cli.ts'
import type { FleetItemDetailResponse, FleetReplyNeedsYouResponse } from './protocol.ts'
import { FleetEngine } from './worker.ts'

const BASE_NOW = 1_766_900_000_000

function makeShow(itemNumber: number, overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id: `req-${itemNumber}`,
    ok: true,
    result: {
      item: {
        uid: `uid-${itemNumber}`,
        number: itemNumber,
        owner: { botId: 'bot-a', name: 'Bot A' },
        assignee: { kind: 'bot', botId: 'bot-a', name: 'Bot A' },
        title: `Item ${itemNumber}`,
        status: 'needs_you',
        version: 1,
        chat: { id: 'chat-a', kind: 'chat' },
        question: { eventId: `e-${itemNumber}`, text: 'Pick one' },
        lastEventId: `e-${itemNumber}`,
        ...overrides
      },
      events: (overrides.events as unknown[]) ?? [
        {
          id: `e-${itemNumber}`,
          kind: 'commented',
          actor: { kind: 'bot', botId: 'bot-a' },
          data: {
            text: `Context for ${itemNumber}`,
            ask: {
              context: `Context for ${itemNumber}`,
              questions: [
                {
                  prompt: 'Choose option?',
                  multi: false,
                  recommended: 0,
                  options: [
                    { label: 'Option A', detail: 'First' },
                    { label: 'Option B', detail: 'Second' }
                  ]
                }
              ]
            }
          },
          at: BASE_NOW - 1_000
        }
      ]
    }
  }
}

async function withUnitEngine(
  nowRef: { value: number },
  cliExecFn: CliExecJsonFn,
  run: (ctx: {
    engine: FleetEngine
    request: <T = unknown>(name: string, input?: unknown) => Promise<T>
  }) => Promise<void>
): Promise<void> {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'orca-nyr-unit-')))
  const botDir = path.join(root, 'bot-a')
  fs.mkdirSync(botDir, { recursive: true })
  fs.writeFileSync(path.join(botDir, 'bot.json'), JSON.stringify({ id: 'bot-a', name: 'Bot A', agent: 'antigravity' }))
  fs.writeFileSync(path.join(botDir, 'SOUL.md'), '# Bot A')
  const realDir = fs.realpathSync(botDir)

  const rpcs = new Map<string, (input: unknown, ctx: unknown) => unknown>()
  const noop = { dispose() {} }
  const orca = {
    api: { major: 1, minor: 10 },
    grantedCapabilities: ['workspace:read', 'workspace:write', 'agent:read', 'storage:own'],
    log() {},
    commands: { register: () => noop },
    hooks: { on: () => noop },
    events: { on: () => noop },
    panels: {
      handle(name: string, fn: (input: unknown, ctx: unknown) => unknown) {
        rpcs.set(name, fn)
        return noop
      },
      post() {}
    },
    storage: {
      get: async () => null,
      set: async () => {},
      delete: async () => {},
      keys: async () => [],
      onDidChange: () => noop
    },
    settings: { get: async () => ({}), set: async () => {}, onDidChange: () => noop },
    secrets: { get: async () => null, set: async () => {}, delete: async () => {} },
    host: {
      has: (m: string) => ['workspace.list', 'agents.list'].includes(m),
      call: async (m: string) =>
        m === 'workspace.list'
          ? {
              workspaces: [
                {
                  id: 'folder:bot-a',
                  kind: 'folder',
                  name: 'Bot A',
                  path: realDir,
                  branch: null,
                  hostId: 'local',
                  status: { state: 'inactive', unread: false, terminalCount: 0, lastActivityAt: nowRef.value }
                }
              ],
              truncated: false,
              statusTruncated: false
            }
          : { agents: [] }
    }
  } as unknown as OrcaWorkerApi

  const engine = new FleetEngine(orca, {
    botsRoot: root,
    appSupportDir: path.join(root, 'missing-wal'),
    enableWatchers: false,
    now: () => nowRef.value,
    cliExecFn
  })

  try {
    await engine.start()
    await run({
      engine,
      async request<T = unknown>(name: string, input?: unknown): Promise<T> {
        const fn = rpcs.get(name)
        assert.ok(fn, `Missing RPC ${name}`)
        return (await fn(input, {
          panel: { id: 'p-1', surface: 'panel', contributionId: 'fleet' },
          signal: new AbortController().signal
        })) as T
      }
    })
  } finally {
    engine.dispose()
    fs.rmSync(root, { recursive: true, force: true })
  }
}

describe('needs-you-reply pure logic & worker edge cases', () => {
  it('enforces 1-slot FIFO concurrency gate across distinct fleet.itemDetail requests', async () => {
    const nowRef = { value: BASE_NOW }
    let inFlight = 0
    let maxInFlight = 0
    const started: number[] = []
    const gates = new Map<number, () => void>()

    await withUnitEngine(
      nowRef,
      async (args) => {
        const itemNum = Number(args[3])
        started.push(itemNum)
        inFlight += 1
        maxInFlight = Math.max(maxInFlight, inFlight)
        await new Promise<void>((resolve) => {
          gates.set(itemNum, resolve)
        })
        inFlight -= 1
        return makeShow(itemNum)
      },
      async ({ request }) => {
        const p1 = request<FleetItemDetailResponse>('fleet.itemDetail', { botId: 'bot-a', itemNumber: 101 })
        const p2 = request<FleetItemDetailResponse>('fleet.itemDetail', { botId: 'bot-a', itemNumber: 102 })
        const p3 = request<FleetItemDetailResponse>('fleet.itemDetail', { botId: 'bot-a', itemNumber: 103 })

        for (let i = 0; i < 10; i += 1) await Promise.resolve()
        assert.deepEqual(started, [101], 'Only 1 itemDetail CLI call may be active at a time')
        assert.equal(maxInFlight, 1)

        gates.get(101)?.()
        await p1
        for (let i = 0; i < 10; i += 1) await Promise.resolve()
        assert.deepEqual(started, [101, 102], 'Gate must drain in FIFO order')
        assert.equal(maxInFlight, 1)

        gates.get(102)?.()
        await p2
        for (let i = 0; i < 10; i += 1) await Promise.resolve()
        assert.deepEqual(started, [101, 102, 103])
        assert.equal(maxInFlight, 1)

        gates.get(103)?.()
        const r3 = await p3
        assert.equal(r3.ok, true)
      }
    )
  })

  it('maintains 30-entry LRU cache cap with touch-on-hit recency refresh', async () => {
    const nowRef = { value: BASE_NOW }
    const fetched: number[] = []

    await withUnitEngine(
      nowRef,
      async (args) => {
        const n = Number(args[3])
        fetched.push(n)
        return makeShow(n)
      },
      async ({ request }) => {
        // Fill 30 entries: items 1..30
        for (let i = 1; i <= 30; i += 1) {
          const r = await request<FleetItemDetailResponse>('fleet.itemDetail', { botId: 'bot-a', itemNumber: i })
          assert.equal(r.ok, true)
        }
        assert.equal(fetched.length, 30)

        // Touch item 1 so item 2 becomes the least-recently-used entry
        const hit1 = await request<FleetItemDetailResponse>('fleet.itemDetail', { botId: 'bot-a', itemNumber: 1 })
        assert.equal(hit1.ok, true)
        assert.equal(hit1.fromCache, true)
        assert.equal(fetched.length, 30)

        // Fetch item 31 -> must evict item 2 (not item 1!)
        await request<FleetItemDetailResponse>('fleet.itemDetail', { botId: 'bot-a', itemNumber: 31 })
        assert.equal(fetched.length, 31)

        // Item 1 must still be cached
        const stillCached1 = await request<FleetItemDetailResponse>('fleet.itemDetail', { botId: 'bot-a', itemNumber: 1 })
        assert.equal(stillCached1.ok, true)
        assert.equal(stillCached1.fromCache, true)
        assert.equal(fetched.length, 31)

        // Item 2 was evicted -> must re-fetch
        const evicted2 = await request<FleetItemDetailResponse>('fleet.itemDetail', { botId: 'bot-a', itemNumber: 2 })
        assert.equal(evicted2.ok, true)
        assert.notEqual(evicted2.fromCache, true)
        assert.equal(fetched.length, 32)
      }
    )
  })

  it('clears pendingReply early when polling shows item left needs_you and expires cooldowns at 60s / 30s boundaries', async () => {
    const nowRef = { value: BASE_NOW }
    let failSend = false
    let sendCount = 0

    await withUnitEngine(
      nowRef,
      async (args) => {
        if (args[0] === 'bot' && args[1] === 'item' && args[2] === 'show') {
          return makeShow(Number(args[3]))
        }
        if (args[0] === 'agent' && args[1] === 'show') {
          return { ok: true, result: { places: [{ orcaSessionId: 'chat-a' }] } }
        }
        if (args[0] === 'agent' && args[1] === 'send') {
          sendCount += 1
          if (failSend) throw Object.assign(new Error('timeout'), { code: 'ETIMEDOUT' })
          return { ok: true, result: { requestId: `req-${sendCount}`, accepted: true } }
        }
        return { ok: true, result: {} }
      },
      async ({ engine, request }) => {
        // 1. Confirmed send on item 201 -> cleared early when applyOpenItems drops item 201
        const r1 = await request<FleetReplyNeedsYouResponse>('fleet.replyNeedsYou', {
          botId: 'bot-a',
          itemNumber: 201,
          expectedVersion: 1,
          expectedAskEventId: 'e-201',
          mode: 'structured',
          answers: [{ questionIndex: 0, optionIndices: [0] }]
        })
        assert.equal(r1.ok, true)

        engine.applyOpenItems(
          'bot-a',
          parseBotOpenItemsPayload({ ok: true, result: { items: [] } }),
          nowRef.value + 1_000
        )

        const detailAfterLeave = await request<FleetItemDetailResponse>('fleet.itemDetail', {
          botId: 'bot-a',
          itemNumber: 201
        })
        assert.equal(detailAfterLeave.ok, true)
        assert.equal(detailAfterLeave.pendingReply, null, 'pendingReply must clear early once item leaves needs_you')

        // 2. Uncertain send on item 202 -> blocked at +29s, allowed at +30s
        failSend = true
        const rUncertain = await request<FleetReplyNeedsYouResponse>('fleet.replyNeedsYou', {
          botId: 'bot-a',
          itemNumber: 202,
          expectedVersion: 1,
          expectedAskEventId: 'e-202',
          mode: 'structured',
          answers: [{ questionIndex: 0, optionIndices: [0] }]
        })
        assert.equal(rUncertain.ok, false)
        assert.equal(rUncertain.code, 'send_uncertain')

        nowRef.value += 29_000
        const blocked = await request<FleetReplyNeedsYouResponse>('fleet.replyNeedsYou', {
          botId: 'bot-a',
          itemNumber: 202,
          expectedVersion: 1,
          expectedAskEventId: 'e-202',
          mode: 'structured',
          answers: [{ questionIndex: 0, optionIndices: [0] }]
        })
        assert.equal(blocked.ok, false)
        assert.equal(blocked.code, 'already_sent')

        failSend = false
        nowRef.value += 1_000
        const retried = await request<FleetReplyNeedsYouResponse>('fleet.replyNeedsYou', {
          botId: 'bot-a',
          itemNumber: 202,
          expectedVersion: 1,
          expectedAskEventId: 'e-202',
          mode: 'structured',
          answers: [{ questionIndex: 0, optionIndices: [0] }]
        })
        assert.equal(retried.ok, true)
        assert.equal(retried.code, 'sent')
      }
    )
  })

  it('rejects duplicate questionIndex / optionIndices and handles missing explicit question.eventId without resurrection', () => {
    const parsed = parseBotItemDetail(
      makeShow(301, {
        status: 'needs-you',
        question: { eventId: 'e-missing', text: 'Fallback question text' },
        events: [
          {
            id: 'e-old',
            kind: 'commented',
            actor: { kind: 'bot', botId: 'bot-a' },
            data: {
              text: 'Old round',
              ask: {
                context: 'Old round',
                questions: [{ prompt: 'Old?', options: [{ label: 'ZOMBIE', detail: '' }] }]
              }
            },
            at: BASE_NOW - 10_000
          }
        ]
      }),
      'bot-a',
      301
    )
    assert.equal(parsed.ok, true)
    assert.equal(parsed.status, 'needs_you')
    assert.equal(parsed.mode, 'free_text')
    assert.equal(parsed.askEventId, 'e-missing')
    assert.deepEqual(parsed.questions, [])
    assert.equal(JSON.stringify(parsed).includes('ZOMBIE'), false)

    const structured = parseBotItemDetail(makeShow(302), 'bot-a', 302)
    assert.equal(structured.ok, true)

    const dupQ = validateAndFormatNeedsYouReply(structured, {
      mode: 'structured',
      answers: [
        { questionIndex: 0, optionIndices: [0] },
        { questionIndex: 0, optionIndices: [1] }
      ]
    })
    assert.equal(dupQ.ok, false)
    assert.equal(dupQ.code, 'invalid_input')

    const dupOpt = validateAndFormatNeedsYouReply(
      {
        ...structured,
        questions: [{ ...structured.questions[0], multi: true }]
      },
      {
        mode: 'structured',
        answers: [{ questionIndex: 0, optionIndices: [0, 0] }]
      }
    )
    assert.equal(dupOpt.ok, false)
    assert.equal(dupOpt.code, 'invalid_input')
  })

  it('keeps extreme 4-byte emoji 10x20 payload + hydrated pendingReply strictly under 16 KiB', () => {
    const emojiQuestions = Array.from({ length: 10 }, (_, qi) => ({
      prompt: `🚀${qi}`.repeat(100),
      multi: false,
      recommended: 0,
      options: Array.from({ length: 20 }, (_, oi) => ({
        label: `🎯${oi}`.repeat(100),
        detail: `🧪${oi}`.repeat(150)
      }))
    }))

    const parsed = parseBotItemDetail(
      makeShow(303, {
        events: [
          {
            id: 'e-303',
            kind: 'commented',
            actor: { kind: 'bot', botId: 'bot-a' },
            data: {
              text: '🔥'.repeat(3_000),
              ask: { context: '🔥'.repeat(3_000), questions: emojiQuestions }
            },
            at: BASE_NOW - 1_000
          }
        ]
      }),
      'bot-a',
      303
    )
    assert.equal(parsed.ok, true)
    const hydrated = {
      ...parsed,
      fromCache: false,
      pendingReply: { askEventId: 'e-303', sentAt: BASE_NOW, uncertain: true }
    }
    const bytes = Buffer.byteLength(JSON.stringify(hydrated), 'utf8')
    assert.ok(bytes < 16 * 1024, `Hydrated 4-byte emoji payload exceeded 16 KiB: ${bytes} bytes`)
  })

  it('does not let stale open-items poll (cliStartedAt <= sentAt) clear pendingReply cooldown', async () => {
    const nowRef = { value: BASE_NOW + 1_200 }
    let sendCount = 0

    await withUnitEngine(
      nowRef,
      async (args) => {
        if (args[0] === 'bot' && args[1] === 'item' && args[2] === 'show') {
          return makeShow(Number(args[3]))
        }
        if (args[0] === 'agent' && args[1] === 'show') {
          return { ok: true, result: { places: [{ orcaSessionId: 'chat-a' }] } }
        }
        if (args[0] === 'agent' && args[1] === 'send') {
          sendCount += 1
          return { ok: true, result: { requestId: `req-stale-${sendCount}`, accepted: true } }
        }
        return { ok: true, result: {} }
      },
      async ({ engine, request }) => {
        const sent = await request<FleetReplyNeedsYouResponse>('fleet.replyNeedsYou', {
          botId: 'bot-a',
          itemNumber: 401,
          expectedVersion: 1,
          expectedAskEventId: 'e-401',
          mode: 'structured',
          answers: [{ questionIndex: 0, optionIndices: [0] }]
        })
        assert.equal(sent.ok, true)
        assert.equal(sendCount, 1)

        // Older poll started at t=1000 (< sentAt=1200) returns empty needs_you list -> MUST NOT clear pendingReply
        engine.applyOpenItems(
          'bot-a',
          parseBotOpenItemsPayload({ ok: true, result: { items: [] } }),
          BASE_NOW + 1_000
        )
        // Equal timestamp (cliStartedAt === sentAt) -> MUST NOT clear pendingReply
        engine.applyOpenItems(
          'bot-a',
          parseBotOpenItemsPayload({ ok: true, result: { items: [] } }),
          sent.sentAt
        )

        const dup = await request<FleetReplyNeedsYouResponse>('fleet.replyNeedsYou', {
          botId: 'bot-a',
          itemNumber: 401,
          expectedVersion: 1,
          expectedAskEventId: 'e-401',
          mode: 'structured',
          answers: [{ questionIndex: 0, optionIndices: [0] }]
        })
        assert.equal(dup.ok, false)
        assert.equal(dup.code, 'already_sent')
        assert.equal(sendCount, 1, 'Stale poll must never break 60s at-most-once cooldown')

        const detail = await request<FleetItemDetailResponse>('fleet.itemDetail', {
          botId: 'bot-a',
          itemNumber: 401
        })
        assert.equal(detail.ok, true)
        assert.equal(detail.pendingReply?.askEventId, 'e-401')
      }
    )
  })

  it('prevents an in-flight pre-reply getItemDetail from repopulating cache after replyNeedsYou invalidation', async () => {
    const nowRef = { value: BASE_NOW }
    let showCalls = 0
    let releaseFirstDetail!: () => void
    const firstDetailGate = new Promise<void>((resolve) => {
      releaseFirstDetail = resolve
    })

    await withUnitEngine(
      nowRef,
      async (args) => {
        if (args[0] === 'bot' && args[1] === 'item' && args[2] === 'show') {
          showCalls += 1
          const callNum = showCalls
          if (callNum === 1) {
            await firstDetailGate
            return makeShow(402, { version: 1, title: 'STALE_PRE_REPLY_TITLE' })
          }
          if (callNum === 2) {
            // Fresh show called inside replyNeedsYou
            return makeShow(402, { version: 1, title: 'FRESH_REPLY_SHOW_TITLE' })
          }
          // Subsequent itemDetail after reply
          return makeShow(402, { version: 2, title: 'POST_REPLY_FRESH_TITLE' })
        }
        if (args[0] === 'agent' && args[1] === 'show') {
          return { ok: true, result: { places: [{ orcaSessionId: 'chat-a' }] } }
        }
        if (args[0] === 'agent' && args[1] === 'send') {
          return { ok: true, result: { requestId: 'req-402', accepted: true } }
        }
        return { ok: true, result: {} }
      },
      async ({ request }) => {
        // 1. Start getItemDetail (in-flight before reply)
        const preReplyDetailPromise = request<FleetItemDetailResponse>('fleet.itemDetail', {
          botId: 'bot-a',
          itemNumber: 402
        })
        for (let i = 0; i < 10; i += 1) await Promise.resolve()
        assert.equal(showCalls, 1)

        // 2. While detail #1 is in-flight, replyNeedsYou completes and invalidates itemDetailCache
        const replyRes = await request<FleetReplyNeedsYouResponse>('fleet.replyNeedsYou', {
          botId: 'bot-a',
          itemNumber: 402,
          expectedVersion: 1,
          expectedAskEventId: 'e-402',
          mode: 'structured',
          answers: [{ questionIndex: 0, optionIndices: [0] }]
        })
        assert.equal(replyRes.ok, true)
        assert.equal(showCalls, 2)

        // 3. Now release pre-reply detail #1 -> must NOT repopulate itemDetailCache!
        releaseFirstDetail()
        await preReplyDetailPromise

        // 4. Subsequent getItemDetail must bypass cache and fetch fresh POST_REPLY_FRESH_TITLE
        const postDetail = await request<FleetItemDetailResponse>('fleet.itemDetail', {
          botId: 'bot-a',
          itemNumber: 402
        })
        assert.equal(postDetail.ok, true)
        assert.notEqual(postDetail.fromCache, true)
        assert.equal(postDetail.title, 'POST_REPLY_FRESH_TITLE')
        assert.equal(showCalls, 3)
      }
    )
  })
})
