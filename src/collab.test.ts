import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import {
  DEFAULT_STALE_ASK_MS,
  MAX_PEER_EDGES_PER_BOT,
  MAX_TOPIC_SHORT_LEN,
  type WorktreePsSessionInput,
  buildSessionLookupFromWorktreePs,
  deriveWaitingLabel,
  extractMentionedBotFromWaitText,
  extractOrcaSessionUuid,
  matchPeerCollabChatId,
  parseBotChatsPayload,
  parseOrchestrationInboxPayload,
  resolveCollabGraph,
  shortenPeerBotName,
  shortenTopic
} from './collab.ts'
import type { FleetBotItem } from './protocol.ts'

describe('collab: pure cross-bot collaboration graph & pending peer ask detection', () => {
  const NOW = 1_800_000_000_000

  function makeLookup() {
    const botIdByPath = new Map([
      ['/bots/pluginer', 'bot-pluginer'],
      ['/bots/uiux', 'bot-uiux'],
      ['/bots/reviewer', 'bot-reviewer'],
      ['/bots/eval', 'bot-eval']
    ])
    const botIdByNameLower = new Map([
      ['orca pluginer', 'bot-pluginer'],
      ['ui/ux 设计师', 'bot-uiux'],
      ['pr 审查员', 'bot-reviewer'],
      ['evaluator', 'bot-eval']
    ])
    const botNameById = new Map([
      ['bot-pluginer', 'orca pluginer'],
      ['bot-uiux', 'UI/UX 设计师'],
      ['bot-reviewer', 'PR 审查员'],
      ['bot-eval', 'Evaluator']
    ])
    return buildSessionLookupFromWorktreePs(
      [
        {
          path: '/bots/pluginer',
          botName: 'orca pluginer',
          botHome: true,
          lastActivityAt: NOW - 10_000,
          agents: [
            { orcaSessionId: 'sess-pluginer-home', state: 'done', updatedAt: NOW - 10_000 }
          ]
        },
        {
          path: '/bots/uiux',
          botName: 'UI/UX 设计师',
          botHome: true,
          lastActivityAt: NOW - 5_000,
          agents: [
            { orcaSessionId: 'sess-uiux-active', state: 'working', updatedAt: NOW - 5_000 },
            {
              orcaSessionId: 'sess-uiux-stale',
              state: 'done',
              updatedAt: NOW - DEFAULT_STALE_ASK_MS - 60_000
            }
          ]
        },
        {
          path: '/bots/reviewer',
          botName: 'PR 审查员',
          botHome: true,
          lastActivityAt: NOW - 60_000,
          agents: [
            { orcaSessionId: 'sess-rev-fresh', state: 'done', updatedAt: NOW - 60_000 }
          ]
        },
        {
          path: '/bots/eval',
          botName: 'Evaluator',
          botHome: true,
          lastActivityAt: NOW - 15_000,
          agents: [
            { orcaSessionId: 'sess-eval-wait', state: 'waiting', updatedAt: NOW - 15_000 }
          ]
        },
        {
          // Non-botHome worker worktree must NOT pollute bot session lookup
          path: '/worktrees/feat-1',
          botName: 'orca pluginer',
          botHome: false,
          lastActivityAt: NOW,
          agents: [
            { orcaSessionId: 'sess-worker-only', state: 'working', updatedAt: NOW }
          ]
        }
      ],
      botIdByPath,
      botIdByNameLower,
      botNameById
    )
  }

  it('extracts strictly orca_session_id: UUIDs and rejects structworker_*, run:*, and orca:items', () => {
    assert.equal(
      extractOrcaSessionUuid('orca_session_id:2b707b22-8240-4b7a-aa88-2e28f510b750'),
      '2b707b22-8240-4b7a-aa88-2e28f510b750'
    )
    assert.equal(extractOrcaSessionUuid('structworker_19a9c34b-9373-4898-8ae4-849ebe8f3e54'), null)
    assert.equal(extractOrcaSessionUuid('run:run_ff0c4bad0653'), null)
    assert.equal(extractOrcaSessionUuid('orca:items'), null)
    assert.equal(extractOrcaSessionUuid('orca_session_id:   '), null)
    assert.equal(extractOrcaSessionUuid(null), null)
  })

  it('marks delivered-but-unreplied question (handled: true, no status reply) as pending when target session is active', () => {
    const lookup = makeLookup()
    const messages = parseOrchestrationInboxPayload({
      ok: true,
      result: {
        messages: [
          {
            id: 'msg_ask_1',
            type: 'question',
            from: 'orca_session_id:sess-pluginer-home',
            to: 'orca_session_id:sess-uiux-active',
            subject: '[orca-bot-fleet v0.2] 視覺走查請求',
            handled: true, // Trap: delivered asks ALSO have handled: true!
            body: 'ignored',
            payload: {}
          }
        ]
      }
    })

    const graph = resolveCollabGraph({ messages, sessionLookup: lookup, nowMs: NOW })
    const pluginer = graph.get('bot-pluginer')
    const uiux = graph.get('bot-uiux')

    assert.ok(pluginer, 'Expected collab summary for sender bot')
    assert.equal(pluginer.outboundPendingCount, 1)
    assert.equal(pluginer.waitingLabel, 'UI/UX')
    assert.equal(pluginer.peerEdges.length, 1)
    assert.deepEqual(pluginer.peerEdges[0], {
      peerBotId: 'bot-uiux',
      peerBotName: 'UI/UX 设计师',
      direction: 'outbound',
      kind: 'pending',
      targetChatId: 'sess-uiux-active',
      topicShort: '[orca-bot-fleet v0.2] 視覺走查請求'
    })

    assert.ok(uiux, 'Expected inbound edge on target bot')
    assert.equal(uiux.inboundPendingCount, 1)
    assert.equal(uiux.outboundPendingCount, 0)
    assert.equal(uiux.peerEdges[0].direction, 'inbound')
    assert.equal(uiux.peerEdges[0].kind, 'pending')
    assert.equal(uiux.peerEdges[0].targetChatId, 'sess-uiux-active')
  })

  it('clears pending into recent as soon as a status message carries payload.requestId matching msg.id', () => {
    const lookup = makeLookup()
    const messages = parseOrchestrationInboxPayload({
      ok: true,
      result: {
        messages: [
          {
            id: 'msg_reply_1',
            type: 'status',
            from: 'orca_session_id:sess-uiux-active',
            to: 'run:run_ff0c4bad0653',
            subject: 'Re: [orca-bot-fleet v0.2] 視覺走查請求',
            handled: true,
            payload: { requestId: 'msg_ask_1' }
          },
          {
            id: 'msg_ask_1',
            type: 'question',
            from: 'orca_session_id:sess-pluginer-home',
            to: 'orca_session_id:sess-uiux-active',
            subject: '[orca-bot-fleet v0.2] 視覺走查請求',
            handled: true,
            payload: {}
          }
        ]
      }
    })

    const graph = resolveCollabGraph({ messages, sessionLookup: lookup, nowMs: NOW })
    const pluginer = graph.get('bot-pluginer')
    assert.ok(pluginer)
    assert.equal(pluginer.outboundPendingCount, 0)
    assert.equal(pluginer.waitingLabel, null)
    assert.equal(pluginer.peerEdges.length, 1)
    assert.equal(pluginer.peerEdges[0].kind, 'recent')
    assert.equal(pluginer.peerEdges[0].targetChatId, 'sess-uiux-active')
  })

  it('filters out structworker_*, run:*, worker_done, and prunes stale/abandoned asks older than STALE_ASK_MS', () => {
    const lookup = makeLookup()
    assert.equal(lookup.has('sess-worker-only'), false, 'Non-botHome worker sessions must not enter bot lookup')

    const messages = parseOrchestrationInboxPayload({
      ok: true,
      result: {
        messages: [
          {
            id: 'msg_struct_fake',
            type: 'question',
            from: 'structworker_abc',
            to: 'orca_session_id:sess-uiux-active',
            subject: 'Worker asking bot directly',
            handled: true
          },
          {
            id: 'msg_run_fake',
            type: 'handoff',
            from: 'orca_session_id:sess-pluginer-home',
            to: 'run:run_9999',
            subject: 'Run target',
            handled: true
          },
          {
            id: 'msg_worker_done',
            type: 'worker_done',
            from: 'orca_session_id:sess-uiux-active',
            to: 'orca_session_id:sess-pluginer-home',
            subject: 'Not a question or handoff',
            handled: true
          },
          {
            // Abandoned ask targeting an inactive session updated > 45min ago -> MUST NOT lock sender in waiting
            id: 'msg_zombie_ask',
            type: 'question',
            from: 'orca_session_id:sess-pluginer-home',
            to: 'orca_session_id:sess-uiux-stale',
            subject: 'Abandoned ask from 3 days ago',
            handled: true
          }
        ]
      }
    })

    const graph = resolveCollabGraph({ messages, sessionLookup: lookup, nowMs: NOW })
    assert.equal(graph.size, 0, 'All non-bot messages and stale zombie asks must produce 0 edges')
  })

  it('keeps unreplied handoff pending when target session is done but updated within STALE_ASK_MS, and formats multi-peer waitingLabel as "N Bots"', () => {
    const lookup = makeLookup()
    const messages = parseOrchestrationInboxPayload({
      ok: true,
      result: {
        messages: [
          {
            id: 'msg_handoff_rev',
            type: 'handoff',
            from: 'orca_session_id:sess-pluginer-home',
            to: 'orca_session_id:sess-rev-fresh', // state: done, updated 1 min ago (< 45m)
            subject: 'Please review PR #2 with a very long title that should be safely truncated to forty eight characters maximum',
            handled: true
          },
          {
            id: 'msg_ask_eval',
            type: 'question',
            from: 'orca_session_id:sess-pluginer-home',
            to: 'orca_session_id:sess-eval-wait', // state: waiting
            subject: 'Evaluate architecture',
            handled: true
          }
        ]
      }
    })

    const graph = resolveCollabGraph({ messages, sessionLookup: lookup, nowMs: NOW })
    const pluginer = graph.get('bot-pluginer')
    assert.ok(pluginer)
    assert.equal(pluginer.outboundPendingCount, 2)
    assert.equal(pluginer.waitingLabel, '2 Bots')
    assert.equal(pluginer.peerEdges.length, 2)
    for (const edge of pluginer.peerEdges) {
      assert.ok(
        Array.from(edge.topicShort).length <= MAX_TOPIC_SHORT_LEN,
        `topicShort exceeded ${MAX_TOPIC_SHORT_LEN} chars: ${edge.topicShort}`
      )
    }
  })

  it('caps peerEdges per bot to <= 8 on FleetBotNode and sorts pending outbound first', () => {
    const botIdByPath = new Map<string, string>([['/bots/main', 'bot-main']])
    const botIdByNameLower = new Map<string, string>([['main', 'bot-main']])
    const botNameById = new Map<string, string>([['bot-main', 'Main']])
    const worktrees: WorktreePsSessionInput[] = [
      {
        path: '/bots/main',
        botName: 'Main',
        botHome: true,
        lastActivityAt: NOW,
        agents: [{ orcaSessionId: 'sess-main', state: 'done', updatedAt: NOW }]
      }
    ]
    const rawMessages: Array<Record<string, unknown>> = []
    for (let i = 0; i < 12; i += 1) {
      botIdByPath.set(`/bots/p${i}`, `bot-p${i}`)
      botIdByNameLower.set(`peer ${i}`, `bot-p${i}`)
      botNameById.set(`bot-p${i}`, `Peer ${i}`)
      worktrees.push({
        path: `/bots/p${i}`,
        botName: `Peer ${i}`,
        botHome: true,
        lastActivityAt: NOW,
        agents: [{ orcaSessionId: `sess-p${i}`, state: 'working' as const, updatedAt: NOW }]
      })
      rawMessages.push({
        id: `msg_${i}`,
        type: 'question',
        from: 'orca_session_id:sess-main',
        to: `orca_session_id:sess-p${i}`,
        subject: `Topic ${i}`,
        handled: true
      })
      if (i < 6) {
        rawMessages.push({
          id: `reply_${i}`,
          type: 'status',
          from: `orca_session_id:sess-p${i}`,
          to: 'orca_session_id:sess-main',
          subject: `Re: Topic ${i}`,
          handled: true,
          payload: { requestId: `msg_${i}` }
        })
      }
    }

    const lookup = buildSessionLookupFromWorktreePs(worktrees, botIdByPath, botIdByNameLower, botNameById)
    const messages = parseOrchestrationInboxPayload({ ok: true, result: { messages: rawMessages } })
    const graph = resolveCollabGraph({ messages, sessionLookup: lookup, nowMs: NOW })
    const main = graph.get('bot-main')
    assert.ok(main)
    assert.equal(main.peerEdges.length, MAX_PEER_EDGES_PER_BOT)
    // First 6 must be the pending edges (i=6..11), followed by 2 recent edges
    assert.equal(main.peerEdges.slice(0, 6).every((e) => e.kind === 'pending'), true)
    assert.equal(main.peerEdges.slice(6).every((e) => e.kind === 'recent'), true)
    assert.equal(main.allPeerEdges.length, 12)
  })

  it('derives waitingLabel cleanly from peer short names, wait.text bot mentions, or external conditions', () => {
    assert.equal(shortenPeerBotName('UI/UX 设计师'), 'UI/UX')
    assert.equal(shortenPeerBotName('Evaluator'), 'Evaluator')
    assert.equal(shortenTopic('Re:   Hello   World  ', 48), 'Hello World')

    assert.equal(
      extractMentionedBotFromWaitText('等待 bot:UT Developer（Wave 7 新窗）回報'),
      'UT Developer'
    )

    const waitingItemWithBot: FleetBotItem = {
      uid: 'w1',
      number: 577,
      status: 'waiting',
      title: 'Slice 7A',
      question: null,
      wait: { text: '等待 bot:UI/UX 设计师 完成走查', at: NOW },
      chatId: null,
      chatKind: null,
      prLink: null,
      updatedAt: NOW
    }
    assert.equal(deriveWaitingLabel(undefined, [waitingItemWithBot]), 'UI/UX')

    const waitingItemExternal: FleetBotItem = {
      uid: 'w2',
      number: 578,
      status: 'waiting',
      title: 'Deploy',
      question: null,
      wait: { text: '等待 CI 跑完綠燈', at: NOW },
      chatId: null,
      chatKind: null,
      prLink: null,
      updatedAt: NOW
    }
    assert.equal(deriveWaitingLabel(undefined, [waitingItemExternal]), 'CI 跑完綠燈')
  })

  it('matches fallback chat IDs accurately from bot chats payload', () => {
    const chats = parseBotChatsPayload({
      ok: true,
      result: {
        chats: [
          { id: 'home-1', title: 'Home', closed: false, home: true, lastActivityAt: NOW },
          {
            id: 'chat-newer-other',
            title: 'Unrelated newer chat',
            closed: false,
            home: false,
            lastActivityAt: NOW - 50
          },
          {
            id: 'chat-review-2',
            title: 'orca pluginer: [orca-bot-fleet] v0.2a — 多狀態與協作管線＋光纖雙軌連線＋5態封印章與Worker微動效審查',
            closed: false,
            home: false,
            lastActivityAt: NOW - 100
          }
        ]
      }
    })
    assert.equal(matchPeerCollabChatId(chats, 'chat-review-2', null), 'chat-review-2')
    assert.equal(matchPeerCollabChatId(chats, 'missing-id', 'v0.2a'), 'chat-review-2')
    // Truncated topicShort with trailing ellipsis '…' must still match full chat title!
    const truncatedTopic = shortenTopic(
      '[orca-bot-fleet] v0.2a — 多狀態與協作管線＋光纖雙軌連線＋5態封印章與Worker微動效審查'
    )
    assert.ok(truncatedTopic.endsWith('…'))
    assert.equal(matchPeerCollabChatId(chats, 'missing-id', truncatedTopic), 'chat-review-2')
    assert.equal(matchPeerCollabChatId(chats, null, 'completely-unrelated'), 'chat-newer-other')
  })
})
