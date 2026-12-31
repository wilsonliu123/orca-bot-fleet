import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import {
  DEFAULT_INACTIVE_HANDOFF_GRACE_MS,
  DEFAULT_STALE_ASK_MS,
  MAX_PEER_EDGES_PER_BOT,
  MAX_TOPIC_SHORT_LEN,
  RECENT_SQUAD_TTL_MS,
  type WorktreePsSessionInput,
  buildSessionLookupFromWorktreePs,
  deriveWaitingLabel,
  extractMentionedBotFromWaitText,
  extractOrcaSessionUuid,
  matchPeerCollabChatId,
  parseBotChatsPayload,
  parseOrchestrationInboxPayload,
  resolveCollabGraph,
  resolveCollabGraphWithMeta,
  shortenPeerBotName,
  shortenTopic
} from './collab.ts'
import { parseWorktreePsPayload } from './orca-cli.ts'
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
      topicShort: '[orca-bot-fleet v0.2] 視覺走查請求',
      sourceChatId: 'sess-pluginer-home'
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

  it('keeps unreplied handoff pending when target session is done within handoff grace window, and formats multi-peer waitingLabel as "N Bots"', () => {
    const lookup = makeLookup()
    const messages = parseOrchestrationInboxPayload({
      ok: true,
      result: {
        messages: [
          {
            id: 'msg_handoff_rev',
            type: 'handoff',
            from: 'orca_session_id:sess-pluginer-home',
            to: 'orca_session_id:sess-rev-fresh', // state: done; sent 10s ago (< 15s handoff grace)
            createdAt: NOW - 10_000,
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

  it('Fix 1 (original-sipxer 3-question reproduction): newer formal reply settles older unreplied asks on same Side Chat and never overwrites recent back to pending', () => {
    const botIdByPath = new Map([
      ['/bots/sipx', 'bot-sipx'],
      ['/bots/orig', 'bot-orig']
    ])
    const botIdByNameLower = new Map([
      ['sipx agent', 'bot-sipx'],
      ['original-sipxer', 'bot-orig']
    ])
    const botNameById = new Map([
      ['bot-sipx', 'sipx agent'],
      ['bot-orig', 'original-sipxer']
    ])

    const lookup = buildSessionLookupFromWorktreePs(
      [
        {
          path: '/bots/sipx',
          botName: 'sipx agent',
          botHome: true,
          lastActivityAt: NOW - 10 * 60_000,
          agents: [{ orcaSessionId: 'sess-sipx-home', state: 'done', updatedAt: NOW - 10 * 60_000 }]
        },
        {
          path: '/bots/orig',
          botName: 'original-sipxer',
          botHome: true,
          lastActivityAt: NOW - 17 * 60_000,
          agents: [
            {
              orcaSessionId: 'fea35687-212e-4ae4-8c8b-62f1af4863a6',
              state: 'done',
              updatedAt: NOW - 17 * 60_000
            }
          ]
        }
      ],
      botIdByPath,
      botIdByNameLower,
      botNameById
    )

    // Exact newest-first inbox order from live original-sipxer trace:
    // Q3 has formal status reply with payload.requestId; Q2 & Q1 only got ended-without-answering status (no requestId)
    const messages = parseOrchestrationInboxPayload({
      ok: true,
      result: {
        messages: [
          {
            id: 'msg_ended_q2',
            type: 'status',
            from: 'orca_session_id:fea35687-212e-4ae4-8c8b-62f1af4863a6',
            to: 'run:run_e0605fc8af3e',
            subject: 'Re: [ai3-sipx] 續查：Issue #98 Clean-Room 規格查詢',
            body: "original-sipxer ended its turn without answering your question, so do it yourself or tell your owner that original-sipxer couldn't take it.",
            handled: true
          },
          {
            id: 'msg_reply_q3',
            type: 'status',
            from: 'orca_session_id:fea35687-212e-4ae4-8c8b-62f1af4863a6',
            to: 'run:run_e0605fc8af3e',
            subject: 'Re: [ai3-sipx] 補充 3 點：Issue #98 核對',
            body: '已完成全部 3 點核對與結案報告。',
            handled: true,
            payload: { requestId: 'msg_q3' }
          },
          {
            id: 'msg_q3',
            type: 'question',
            from: 'orca_session_id:sess-sipx-home',
            to: 'orca_session_id:fea35687-212e-4ae4-8c8b-62f1af4863a6',
            subject: '[ai3-sipx] 補充 3 點：Issue #98 核對',
            handled: true
          },
          {
            id: 'msg_q2',
            type: 'question',
            from: 'orca_session_id:sess-sipx-home',
            to: 'orca_session_id:fea35687-212e-4ae4-8c8b-62f1af4863a6',
            subject: '[ai3-sipx] 續查：Issue #98 Clean-Room 規格查詢',
            handled: true
          },
          {
            id: 'msg_ended_q1',
            type: 'status',
            from: 'orca_session_id:fea35687-212e-4ae4-8c8b-62f1af4863a6',
            to: 'run:run_e0605fc8af3e',
            subject: 'Re: [ai3-sipx] Issue #98 Clean-Room 規格查詢',
            body: "original-sipxer ended its turn without answering your question, so do it yourself or tell your owner that original-sipxer couldn't take it.",
            handled: true
          },
          {
            id: 'msg_q1',
            type: 'question',
            from: 'orca_session_id:sess-sipx-home',
            to: 'orca_session_id:fea35687-212e-4ae4-8c8b-62f1af4863a6',
            subject: '[ai3-sipx] Issue #98 Clean-Room 規格查詢',
            handled: true
          }
        ]
      }
    })

    const graph = resolveCollabGraph({ messages, sessionLookup: lookup, nowMs: NOW })
    const sipx = graph.get('bot-sipx')
    assert.ok(sipx)
    assert.equal(sipx.outboundPendingCount, 0, 'Older unreplied questions must not flip newer settled reply back to pending')
    assert.equal(sipx.waitingLabel, null)
    assert.equal(sipx.peerEdges.length, 1)
    assert.equal(sipx.peerEdges[0].kind, 'recent')
    assert.equal(sipx.peerEdges[0].updatedAt, NOW - 17 * 60_000)

    // Also verify pure Fix 1 settledPeerChats even when target is fresh (30s ago) and older Q has NO ended-turn notice
    const freshLookup = buildSessionLookupFromWorktreePs(
      [
        {
          path: '/bots/sipx',
          botName: 'sipx agent',
          botHome: true,
          lastActivityAt: NOW - 30_000,
          agents: [{ orcaSessionId: 'sess-sipx-home', state: 'done', updatedAt: NOW - 30_000 }]
        },
        {
          path: '/bots/orig',
          botName: 'original-sipxer',
          botHome: true,
          lastActivityAt: NOW - 30_000,
          agents: [{ orcaSessionId: 'fea35687-212e-4ae4-8c8b-62f1af4863a6', state: 'done', updatedAt: NOW - 30_000 }]
        }
      ],
      botIdByPath,
      botIdByNameLower,
      botNameById
    )
    const pureFix1Msgs = parseOrchestrationInboxPayload({
      ok: true,
      result: {
        messages: [
          {
            id: 'reply_newer',
            type: 'status',
            from: 'orca_session_id:fea35687-212e-4ae4-8c8b-62f1af4863a6',
            to: 'orca_session_id:sess-sipx-home',
            subject: 'Re: Newer Q',
            handled: true,
            payload: { requestId: 'q_newer' }
          },
          {
            id: 'q_newer',
            type: 'question',
            from: 'orca_session_id:sess-sipx-home',
            to: 'orca_session_id:fea35687-212e-4ae4-8c8b-62f1af4863a6',
            subject: 'Newer Q',
            handled: true
          },
          {
            id: 'q_older_no_notice',
            type: 'question',
            from: 'orca_session_id:sess-sipx-home',
            to: 'orca_session_id:fea35687-212e-4ae4-8c8b-62f1af4863a6',
            subject: 'Older Q without ended notice',
            handled: true
          }
        ]
      }
    })
    const pureGraph = resolveCollabGraph({ messages: pureFix1Msgs, sessionLookup: freshLookup, nowMs: NOW })
    assert.equal(pureGraph.get('bot-sipx')?.outboundPendingCount, 0)
    assert.equal(pureGraph.get('bot-sipx')?.peerEdges[0]?.kind, 'recent')
  })

  it('Fix 1 reverse check: newer unreplied follow-up question after an older formal reply on same Side Chat stays pending', () => {
    const lookup = makeLookup()
    const messages = parseOrchestrationInboxPayload({
      ok: true,
      result: {
        messages: [
          {
            id: 'msg_followup_new',
            type: 'question',
            from: 'orca_session_id:sess-pluginer-home',
            to: 'orca_session_id:sess-uiux-active',
            subject: 'Follow-up question after earlier reply',
            handled: true
          },
          {
            id: 'msg_reply_old',
            type: 'status',
            from: 'orca_session_id:sess-uiux-active',
            to: 'orca_session_id:sess-pluginer-home',
            subject: 'Re: Initial review',
            handled: true,
            payload: { requestId: 'msg_old_ask' }
          },
          {
            id: 'msg_old_ask',
            type: 'question',
            from: 'orca_session_id:sess-pluginer-home',
            to: 'orca_session_id:sess-uiux-active',
            subject: 'Initial review',
            handled: true
          }
        ]
      }
    })

    const graph = resolveCollabGraph({ messages, sessionLookup: lookup, nowMs: NOW })
    const pluginer = graph.get('bot-pluginer')
    assert.ok(pluginer)
    assert.equal(pluginer.outboundPendingCount, 1, 'Newer follow-up question must remain pending')
    assert.equal(pluginer.peerEdges[0].kind, 'pending')
    assert.equal(pluginer.peerEdges[0].topicShort, 'Follow-up question after earlier reply')
  })

  it('Fix 2 (UT Developer child-worker protection): keeps pending when Side Chat is done with ended-turn notice but has active parentPaneKey child worker, then converges once child worker finishes', () => {
    const botIdByPath = new Map([
      ['/bots/sipx', 'bot-sipx'],
      ['/bots/ut', 'bot-ut']
    ])
    const botIdByNameLower = new Map([
      ['sipx agent', 'bot-sipx'],
      ['ut developer', 'bot-ut']
    ])
    const botNameById = new Map([
      ['bot-sipx', 'sipx agent'],
      ['bot-ut', 'UT Developer']
    ])

    const makeWorktreePs = (childState: 'working' | 'done') =>
      parseWorktreePsPayload({
        ok: true,
        result: {
          worktrees: [
            {
              worktreeId: 'folder:sipx',
              path: '/bots/sipx',
              displayName: 'sipx agent',
              bot: 'sipx agent',
              botHome: true,
              status: 'done',
              lastActivityAt: NOW - 10 * 60_000,
              agents: [
                {
                  orcaSessionId: '99487fed-4d8b-41fc-88b3-b3f380221fcb',
                  paneKey: 'structured-agent-session-99487fed-4d8b-41fc-88b3-b3f380221fcb:2c7c',
                  state: 'done',
                  updatedAt: NOW - 10 * 60_000
                }
              ]
            },
            {
              worktreeId: 'folder:ut',
              path: '/bots/ut',
              displayName: 'UT Developer',
              bot: 'UT Developer',
              botHome: true,
              status: 'done',
              lastActivityAt: NOW - 10 * 60_000,
              agents: [
                {
                  orcaSessionId: '7a21bb5b-b9e8-4666-af7d-d871f204f4e5',
                  paneKey: 'structured-agent-session-7a21bb5b-b9e8-4666-af7d-d871f204f4e5:533c',
                  state: 'done',
                  updatedAt: NOW - 10 * 60_000
                }
              ]
            },
            {
              worktreeId: 'repo::/worktrees/fix-issue-98',
              path: '/worktrees/fix-issue-98',
              displayName: 'fix-issue-98-consult-cancel',
              bot: 'sipx agent',
              botHome: false,
              status: childState,
              lastActivityAt: NOW - 5_000,
              agents: [
                {
                  orcaSessionId: '2a5f88a8-049b-4e08-a65d-62398a27f2a3',
                  paneKey: 'structured-agent-session-2a5f88a8-049b-4e08-a65d-62398a27f2a3:5f78',
                  parentPaneKey: 'structured-agent-session-7a21bb5b-b9e8-4666-af7d-d871f204f4e5:533c',
                  state: childState,
                  updatedAt: NOW - 5_000
                }
              ]
            }
          ]
        }
      })

    const messages = parseOrchestrationInboxPayload({
      ok: true,
      result: {
        messages: [
          {
            id: 'msg_ut_ended',
            type: 'status',
            from: 'orca_session_id:7a21bb5b-b9e8-4666-af7d-d871f204f4e5',
            to: 'run:run_e0605fc8af3e',
            subject: 'Re: [ai3-sipx] Issue #98：同分支隔離單元測試補齊',
            body: "UT Developer ended its turn without answering your question, so do it yourself or tell your owner that UT Developer couldn't take it.",
            handled: true
          },
          {
            id: 'msg_ut_ask',
            type: 'question',
            from: 'orca_session_id:99487fed-4d8b-41fc-88b3-b3f380221fcb',
            to: 'orca_session_id:7a21bb5b-b9e8-4666-af7d-d871f204f4e5',
            subject: '[ai3-sipx] Issue #98：同分支隔離單元測試補齊',
            handled: true
          }
        ]
      }
    })

    // Phase 1: Child worker is working -> MUST stay pending!
    const workingLookup = buildSessionLookupFromWorktreePs(
      makeWorktreePs('working'),
      botIdByPath,
      botIdByNameLower,
      botNameById
    )
    const graphActive = resolveCollabGraph({ messages, sessionLookup: workingLookup, nowMs: NOW })
    const sipxActive = graphActive.get('bot-sipx')
    assert.ok(sipxActive, 'Expected active collab while UT Developer child worker is running')
    assert.equal(sipxActive.outboundPendingCount, 1)
    assert.equal(sipxActive.peerEdges[0].kind, 'pending')
    assert.equal(sipxActive.peerEdges[0].peerBotId, 'bot-ut')

    // Phase 2: Child worker finishes (done) -> MUST converge out of pending!
    const doneLookup = buildSessionLookupFromWorktreePs(
      makeWorktreePs('done'),
      botIdByPath,
      botIdByNameLower,
      botNameById
    )
    const graphDone = resolveCollabGraph({ messages, sessionLookup: doneLookup, nowMs: NOW })
    assert.equal(graphDone.get('bot-sipx')?.outboundPendingCount ?? 0, 0)
  })

  it('Fix 2 (single ended-without-answer ask & no child worker): converges immediately even when target updatedAt was just refreshed', () => {
    const lookup = makeLookup()
    // sess-rev-fresh is state: 'done', updatedAt: NOW - 60_000 (1m ago, inside debounce window)
    const messages = parseOrchestrationInboxPayload({
      ok: true,
      result: {
        messages: [
          {
            id: 'msg_status_ended',
            type: 'status',
            from: 'orca_session_id:sess-rev-fresh',
            to: 'run:run_xyz',
            subject: 'Re：  [orca-bot-fleet]   Single Ask Subject ',
            body: "PR 审查员 ENDED ITS TURN WITHOUT ANSWERING your question, so do it yourself.",
            handled: true
          },
          {
            id: 'msg_single_ask',
            type: 'question',
            from: 'orca_session_id:sess-pluginer-home',
            to: 'orca_session_id:sess-rev-fresh',
            subject: '[orca-bot-fleet] Single Ask Subject',
            handled: true
          }
        ]
      }
    })

    const graph = resolveCollabGraph({ messages, sessionLookup: lookup, nowMs: NOW })
    assert.equal(
      graph.get('bot-pluginer')?.outboundPendingCount ?? 0,
      0,
      'Ended-without-answer ask with no active child worker must not be propped up as pending'
    )

    // Re-ask guard: a brand-new question with the exact same subject appearing BEFORE (newer than)
    // an older ended-without-answer status must NOT be killed by the older status!
    const reaskMessages = parseOrchestrationInboxPayload({
      ok: true,
      result: {
        messages: [
          {
            id: 'msg_reask_new',
            type: 'question',
            from: 'orca_session_id:sess-pluginer-home',
            to: 'orca_session_id:sess-rev-fresh',
            subject: '[orca-bot-fleet] Single Ask Subject',
            createdAt: NOW - 30_000,
            handled: true
          },
          {
            id: 'msg_status_ended_old',
            type: 'status',
            from: 'orca_session_id:sess-rev-fresh',
            to: 'run:run_xyz',
            subject: 'Re: [orca-bot-fleet] Single Ask Subject',
            body: 'PR 审查员 ended its turn without answering your question.',
            createdAt: NOW - 60_000,
            handled: true
          },
          {
            id: 'msg_single_ask_old',
            type: 'question',
            from: 'orca_session_id:sess-pluginer-home',
            to: 'orca_session_id:sess-rev-fresh',
            subject: '[orca-bot-fleet] Single Ask Subject',
            createdAt: NOW - 90_000,
            handled: true
          }
        ]
      }
    })
    const reaskGraph = resolveCollabGraph({ messages: reaskMessages, sessionLookup: lookup, nowMs: NOW })
    assert.equal(
      reaskGraph.get('bot-pluginer')?.outboundPendingCount,
      1,
      'Newer re-ask with same subject must not be killed by older ended-without-answer notice'
    )

    // Also verify snake_case parent_pane_key is parsed by parseWorktreePsPayload
    const snakeParsed = parseWorktreePsPayload({
      ok: true,
      result: {
        worktrees: [
          {
            worktreeId: 'repo::/tmp/snake',
            path: '/tmp/snake',
            displayName: 'snake',
            bot: 'sipx agent',
            botHome: false,
            status: 'working',
            lastActivityAt: NOW,
            agents: [
              {
                state: 'working',
                orcaSessionId: 'child-snake',
                parent_pane_key: 'structured-agent-session-sess-parent:pane1'
              }
            ]
          }
        ]
      }
    })
    assert.equal(snakeParsed[0].agents[0].parentPaneKey, 'structured-agent-session-sess-parent:pane1')
  })

  it('Fix 2 (short inactive debounce window): keeps freshly sent 1m ask pending, expires 5m ask when target remains done with no child worker', () => {
    const botIdByPath = new Map([
      ['/bots/a', 'bot-a'],
      ['/bots/b', 'bot-b']
    ])
    const botIdByNameLower = new Map([
      ['bot a', 'bot-a'],
      ['bot b', 'bot-b']
    ])
    const botNameById = new Map([
      ['bot-a', 'Bot A'],
      ['bot-b', 'Bot B']
    ])

    const makeDoneLookup = (targetUpdatedAgoMs: number) =>
      buildSessionLookupFromWorktreePs(
        [
          {
            path: '/bots/a',
            botName: 'Bot A',
            botHome: true,
            lastActivityAt: NOW - 10_000,
            agents: [{ orcaSessionId: 'sess-a', state: 'done', updatedAt: NOW - 10_000 }]
          },
          {
            path: '/bots/b',
            botName: 'Bot B',
            botHome: true,
            lastActivityAt: NOW - targetUpdatedAgoMs,
            agents: [{ orcaSessionId: 'sess-b', state: 'done', updatedAt: NOW - targetUpdatedAgoMs }]
          }
        ],
        botIdByPath,
        botIdByNameLower,
        botNameById
      )

    const makeQuestionMsg = (createdAgoMs: number) =>
      parseOrchestrationInboxPayload({
        ok: true,
        result: {
          messages: [
            {
              id: 'msg_1m',
              type: 'question',
              from: 'orca_session_id:sess-a',
              to: 'orca_session_id:sess-b',
              subject: 'Just sent 1m ago',
              createdAt: NOW - createdAgoMs,
              handled: true
            }
          ]
        }
      })

    // 1 minute ago -> inside 3-minute debounce window -> pending
    const g1m = resolveCollabGraph({
      messages: makeQuestionMsg(60_000),
      sessionLookup: makeDoneLookup(60_000),
      nowMs: NOW
    })
    assert.equal(g1m.get('bot-a')?.outboundPendingCount, 1)

    // 5 minutes ago -> past 3-minute debounce window, target still done -> dropped
    const g5m = resolveCollabGraph({
      messages: makeQuestionMsg(5 * 60_000),
      sessionLookup: makeDoneLookup(5 * 60_000),
      nowMs: NOW
    })
    assert.equal(
      g5m.get('bot-a')?.outboundPendingCount ?? 0,
      0,
      'Unreplied ask older than 3m debounce window against done target with no child worker must expire'
    )
  })

  it('Fix 3 (30m recent TTL in resolveCollabGraph): keeps 15m recent edge in peerEdges, expires 35m and 16h recent edges from peerEdges while preserving detail history in allPeerEdges', () => {
    const botIdByPath = new Map([
      ['/bots/lead', 'bot-lead'],
      ['/bots/fresh', 'bot-fresh'],
      ['/bots/stale35', 'bot-stale35'],
      ['/bots/stale16h', 'bot-stale16h']
    ])
    const botIdByNameLower = new Map([
      ['lead', 'bot-lead'],
      ['fresh helper', 'bot-fresh'],
      ['release', 'bot-stale35'],
      ['evaluator', 'bot-stale16h']
    ])
    const botNameById = new Map([
      ['bot-lead', 'Lead'],
      ['bot-fresh', 'Fresh Helper'],
      ['bot-stale35', 'Release'],
      ['bot-stale16h', 'Evaluator']
    ])

    const lookup = buildSessionLookupFromWorktreePs(
      [
        {
          path: '/bots/lead',
          botName: 'Lead',
          botHome: true,
          lastActivityAt: NOW - 5 * 60_000,
          agents: [{ orcaSessionId: 'sess-lead', state: 'done', updatedAt: NOW - 5 * 60_000 }]
        },
        {
          path: '/bots/fresh',
          botName: 'Fresh Helper',
          botHome: true,
          lastActivityAt: NOW - 15 * 60_000,
          agents: [{ orcaSessionId: 'sess-fresh', state: 'done', updatedAt: NOW - 15 * 60_000 }]
        },
        {
          path: '/bots/stale35',
          botName: 'Release',
          botHome: true,
          lastActivityAt: NOW - 35 * 60_000,
          agents: [{ orcaSessionId: 'sess-35m', state: 'done', updatedAt: NOW - 35 * 60_000 }]
        },
        {
          path: '/bots/stale16h',
          botName: 'Evaluator',
          botHome: true,
          lastActivityAt: NOW - 16 * 60 * 60_000,
          agents: [{ orcaSessionId: 'sess-16h', state: 'done', updatedAt: NOW - 16 * 60 * 60_000 }]
        }
      ],
      botIdByPath,
      botIdByNameLower,
      botNameById
    )

    const messages = parseOrchestrationInboxPayload({
      ok: true,
      result: {
        messages: [
          { id: 'r1', type: 'status', from: 'orca_session_id:sess-fresh', to: 'orca_session_id:sess-lead', subject: 'Re: 15m', handled: true, payload: { requestId: 'q1' } },
          { id: 'q1', type: 'question', from: 'orca_session_id:sess-lead', to: 'orca_session_id:sess-fresh', subject: '15m recent collab', handled: true },
          { id: 'r2', type: 'status', from: 'orca_session_id:sess-35m', to: 'orca_session_id:sess-lead', subject: 'Re: 35m', handled: true, payload: { requestId: 'q2' } },
          { id: 'q2', type: 'question', from: 'orca_session_id:sess-lead', to: 'orca_session_id:sess-35m', subject: '35m expired collab', handled: true },
          { id: 'r3', type: 'status', from: 'orca_session_id:sess-16h', to: 'orca_session_id:sess-lead', subject: 'Re: 16h', handled: true, payload: { requestId: 'q3' } },
          { id: 'q3', type: 'question', from: 'orca_session_id:sess-lead', to: 'orca_session_id:sess-16h', subject: '16h expired collab', handled: true }
        ]
      }
    })

    const graph = resolveCollabGraph({ messages, sessionLookup: lookup, nowMs: NOW })
    const lead = graph.get('bot-lead')
    assert.ok(lead)
    assert.equal(lead.peerEdges.length, 1, 'Only 15m recent edge may remain in solar-system peerEdges')
    assert.equal(lead.peerEdges[0].peerBotId, 'bot-fresh')
    assert.equal(lead.peerEdges[0].updatedAt, NOW - 15 * 60_000)
    assert.equal(lead.allPeerEdges.length, 3, '3D detail card history allPeerEdges may retain older recent edges')
  })

  it('Fix 3 (out-of-order replies on same Side Chat): upsertEdge keeps the newest recent.updatedAt so a freshly replied older ask is not prematurely expired', () => {
    const lookup = makeLookup()
    // Inbox is newest-first:
    // Q_newer was asked later (45m ago) and replied 40m ago (expired > 30m).
    // Q_older was asked earlier (50m ago) but received its formal reply only 5m ago (fresh <= 30m)!
    const messages = parseOrchestrationInboxPayload({
      ok: true,
      result: {
        messages: [
          {
            id: 'reply_older_late',
            type: 'status',
            from: 'orca_session_id:sess-uiux-active',
            to: 'orca_session_id:sess-pluginer-home',
            subject: 'Re: Older Q replied late',
            handled: true,
            createdAt: NOW - 5 * 60_000,
            payload: { requestId: 'q_older' }
          },
          {
            id: 'reply_newer_early',
            type: 'status',
            from: 'orca_session_id:sess-uiux-active',
            to: 'orca_session_id:sess-pluginer-home',
            subject: 'Re: Newer Q replied early',
            handled: true,
            createdAt: NOW - 40 * 60_000,
            payload: { requestId: 'q_newer' }
          },
          {
            id: 'q_newer',
            type: 'question',
            from: 'orca_session_id:sess-pluginer-home',
            to: 'orca_session_id:sess-uiux-active',
            subject: 'Newer Q replied early',
            handled: true,
            createdAt: NOW - 45 * 60_000
          },
          {
            id: 'q_older',
            type: 'question',
            from: 'orca_session_id:sess-pluginer-home',
            to: 'orca_session_id:sess-uiux-active',
            subject: 'Older Q replied late',
            handled: true,
            createdAt: NOW - 50 * 60_000
          }
        ]
      }
    })

    const graph = resolveCollabGraph({ messages, sessionLookup: lookup, nowMs: NOW })
    const pluginer = graph.get('bot-pluginer')
    assert.ok(pluginer)
    assert.equal(pluginer.peerEdges.length, 1, 'Edge with a 5m-ago formal reply must remain in peerEdges')
    assert.equal(pluginer.peerEdges[0].kind, 'recent')
    assert.equal(pluginer.peerEdges[0].updatedAt, NOW - 5 * 60_000)
  })

  it('Handoff 15s grace window: expires NO_REPLY handoff after 20s inactive, keeps pending within 10s', () => {
    const botIdByPath = new Map([
      ['/bots/a', 'bot-a'],
      ['/bots/b', 'bot-b']
    ])
    const botIdByNameLower = new Map([
      ['bot a', 'bot-a'],
      ['bot b', 'bot-b']
    ])
    const botNameById = new Map([
      ['bot-a', 'Bot A'],
      ['bot-b', 'Bot B']
    ])

    const makeDoneLookup = (targetUpdatedAgoMs: number) =>
      buildSessionLookupFromWorktreePs(
        [
          {
            path: '/bots/a',
            botName: 'Bot A',
            botHome: true,
            lastActivityAt: NOW - 5_000,
            agents: [{ orcaSessionId: 'sess-a', state: 'done', updatedAt: NOW - 5_000 }]
          },
          {
            path: '/bots/b',
            botName: 'Bot B',
            botHome: true,
            lastActivityAt: NOW - targetUpdatedAgoMs,
            agents: [{ orcaSessionId: 'sess-b', state: 'done', updatedAt: NOW - targetUpdatedAgoMs }]
          }
        ],
        botIdByPath,
        botIdByNameLower,
        botNameById
      )

    const handoffMsgs = parseOrchestrationInboxPayload({
      ok: true,
      result: {
        messages: [
          {
            id: 'msg_handoff_noreply',
            type: 'handoff',
            from: 'orca_session_id:sess-a',
            to: 'orca_session_id:sess-b',
            subject: 'One-way handoff (NO_REPLY)',
            handled: true
          }
        ]
      }
    })

    // 10s ago (< 15s) -> still inside short handoff debounce window -> pending
    const g10s = resolveCollabGraph({
      messages: handoffMsgs,
      sessionLookup: makeDoneLookup(10_000),
      nowMs: NOW
    })
    assert.equal(g10s.get('bot-a')?.outboundPendingCount, 1, 'Handoff within 10s (< 15s grace) must remain pending')

    // 20s ago (> 15s, < 3m) -> must converge out of pending
    const g20s = resolveCollabGraph({
      messages: handoffMsgs,
      sessionLookup: makeDoneLookup(20_000),
      nowMs: NOW
    })
    assert.equal(
      g20s.get('bot-a')?.outboundPendingCount ?? 0,
      0,
      'Completed NO_REPLY handoff older than 15s against done target with no child worker must converge'
    )
  })

  it('Handoff protection: never kills pending handoff when target is working or has active parentPaneKey child worker (>15s and >3m)', () => {
    const botIdByPath = new Map([
      ['/bots/a', 'bot-a'],
      ['/bots/b', 'bot-b']
    ])
    const botIdByNameLower = new Map([
      ['bot a', 'bot-a'],
      ['bot b', 'bot-b']
    ])
    const botNameById = new Map([
      ['bot-a', 'Bot A'],
      ['bot-b', 'Bot B']
    ])

    const handoffMsgs = parseOrchestrationInboxPayload({
      ok: true,
      result: {
        messages: [
          {
            id: 'msg_handoff_active',
            type: 'handoff',
            from: 'orca_session_id:sess-a',
            to: 'orca_session_id:sess-b',
            subject: 'Long-running handoff task',
            handled: true
          }
        ]
      }
    })

    // Case 1: Target itself is working (updated 5m ago, > 15s and > 3m)
    const workingLookup = buildSessionLookupFromWorktreePs(
      [
        {
          path: '/bots/a',
          botName: 'Bot A',
          botHome: true,
          lastActivityAt: NOW - 5 * 60_000,
          agents: [{ orcaSessionId: 'sess-a', state: 'done', updatedAt: NOW - 5 * 60_000 }]
        },
        {
          path: '/bots/b',
          botName: 'Bot B',
          botHome: true,
          lastActivityAt: NOW - 5 * 60_000,
          agents: [{ orcaSessionId: 'sess-b', state: 'working', updatedAt: NOW - 5 * 60_000 }]
        }
      ],
      botIdByPath,
      botIdByNameLower,
      botNameById
    )
    assert.equal(
      resolveCollabGraph({ messages: handoffMsgs, sessionLookup: workingLookup, nowMs: NOW }).get('bot-a')
        ?.outboundPendingCount,
      1,
      'Working target must keep handoff pending beyond 15s and 3m'
    )

    // Case 2: Target is done (updated 5m ago) but owns an active parentPaneKey child worker
    const childWorkerLookup = buildSessionLookupFromWorktreePs(
      [
        {
          path: '/bots/a',
          botName: 'Bot A',
          botHome: true,
          lastActivityAt: NOW - 5 * 60_000,
          agents: [{ orcaSessionId: 'sess-a', state: 'done', updatedAt: NOW - 5 * 60_000 }]
        },
        {
          path: '/bots/b',
          botName: 'Bot B',
          botHome: true,
          lastActivityAt: NOW - 5 * 60_000,
          agents: [
            {
              orcaSessionId: 'sess-b',
              paneKey: 'structured-agent-session-sess-b:p1',
              state: 'done',
              updatedAt: NOW - 5 * 60_000
            }
          ]
        },
        {
          path: '/worktrees/child-job',
          botName: 'Bot B',
          botHome: false,
          lastActivityAt: NOW - 30_000,
          agents: [
            {
              orcaSessionId: 'sess-child',
              paneKey: 'structured-agent-session-sess-child:p2',
              parentPaneKey: 'structured-agent-session-sess-b:p1',
              state: 'working',
              updatedAt: NOW - 30_000
            }
          ]
        }
      ],
      botIdByPath,
      botIdByNameLower,
      botNameById
    )
    assert.equal(
      resolveCollabGraph({ messages: handoffMsgs, sessionLookup: childWorkerLookup, nowMs: NOW }).get('bot-a')
        ?.outboundPendingCount,
      1,
      'Active parentPaneKey child worker must protect handoff from expiring beyond 15s and 3m'
    )
  })

  it('parses snake_case created_at and delivered_at (ISO strings and numeric timestamps) alongside camelCase', () => {
    const isoCreated = new Date(NOW - 120_000).toISOString()
    const isoDelivered = new Date(NOW - 90_000).toISOString()
    const numCreated = NOW - 60_000
    const numDelivered = NOW - 45_000

    const parsed = parseOrchestrationInboxPayload({
      ok: true,
      result: {
        messages: [
          {
            id: 'm_snake_created_iso',
            type: 'handoff',
            from: 'orca_session_id:a',
            to: 'orca_session_id:b',
            subject: 'snake created ISO',
            handled: true,
            created_at: isoCreated
          },
          {
            id: 'm_snake_created_num',
            type: 'handoff',
            from: 'orca_session_id:a',
            to: 'orca_session_id:b',
            subject: 'snake created num',
            handled: true,
            created_at: numCreated
          },
          {
            id: 'm_snake_delivered_iso',
            type: 'handoff',
            from: 'orca_session_id:a',
            to: 'orca_session_id:b',
            subject: 'snake delivered ISO',
            handled: true,
            delivered_at: isoDelivered
          },
          {
            id: 'm_snake_delivered_num',
            type: 'handoff',
            from: 'orca_session_id:a',
            to: 'orca_session_id:b',
            subject: 'snake delivered num',
            handled: true,
            delivered_at: numDelivered
          },
          {
            id: 'm_camel_precedence',
            type: 'handoff',
            from: 'orca_session_id:a',
            to: 'orca_session_id:b',
            subject: 'camel precedence',
            handled: true,
            createdAt: NOW - 10_000,
            delivered_at: isoDelivered
          }
        ]
      }
    })

    assert.equal(parsed[0].createdAt, NOW - 120_000, 'created_at ISO string must parse to epoch ms')
    assert.equal(parsed[1].createdAt, numCreated, 'created_at numeric timestamp must parse to epoch ms')
    assert.equal(parsed[2].createdAt, NOW - 90_000, 'delivered_at ISO string must parse to epoch ms')
    assert.equal(parsed[3].createdAt, numDelivered, 'delivered_at numeric timestamp must parse to epoch ms')
    assert.equal(parsed[4].createdAt, NOW - 10_000, 'createdAt must keep precedence over delivered_at')
  })

  it('Question regression guard: question without ended-turn notice retains 3m debounce window unaffected by handoff 15s window', () => {
    const botIdByPath = new Map([
      ['/bots/a', 'bot-a'],
      ['/bots/b', 'bot-b']
    ])
    const botIdByNameLower = new Map([
      ['bot a', 'bot-a'],
      ['bot b', 'bot-b']
    ])
    const botNameById = new Map([
      ['bot-a', 'Bot A'],
      ['bot-b', 'Bot B']
    ])

    const makeDoneLookup = (targetUpdatedAgoMs: number) =>
      buildSessionLookupFromWorktreePs(
        [
          {
            path: '/bots/a',
            botName: 'Bot A',
            botHome: true,
            lastActivityAt: NOW - 5_000,
            agents: [{ orcaSessionId: 'sess-a', state: 'done', updatedAt: NOW - 5_000 }]
          },
          {
            path: '/bots/b',
            botName: 'Bot B',
            botHome: true,
            lastActivityAt: NOW - targetUpdatedAgoMs,
            agents: [{ orcaSessionId: 'sess-b', state: 'done', updatedAt: NOW - targetUpdatedAgoMs }]
          }
        ],
        botIdByPath,
        botIdByNameLower,
        botNameById
      )

    const makeQMsgs = (createdAgoMs: number) =>
      parseOrchestrationInboxPayload({
        ok: true,
        result: {
          messages: [
            {
              id: 'msg_q_keep_3m',
              type: 'question',
              from: 'orca_session_id:sess-a',
              to: 'orca_session_id:sess-b',
              subject: 'Normal question without ended-turn notice',
              createdAt: NOW - createdAgoMs,
              handled: true
            }
          ]
        }
      })

    // 60s ago (> 15s handoff grace, < 3m question grace) -> MUST still be pending
    assert.equal(
      resolveCollabGraph({ messages: makeQMsgs(60_000), sessionLookup: makeDoneLookup(60_000), nowMs: NOW }).get('bot-a')
        ?.outboundPendingCount,
      1,
      'Question at 60s must retain 3m debounce window'
    )
    // 4m ago (> 3m question grace) -> converges out of pending
    assert.equal(
      resolveCollabGraph({ messages: makeQMsgs(4 * 60_000), sessionLookup: makeDoneLookup(4 * 60_000), nowMs: NOW }).get('bot-a')
        ?.outboundPendingCount ?? 0,
      0,
      'Question at 4m (> 3m grace) must expire'
    )
  })

  it('computes earliest nextGraceExpiryAt, nextExpiryAt, and settledHandoffIds cleanly without premature settlement', () => {
    assert.equal(DEFAULT_INACTIVE_HANDOFF_GRACE_MS, 15_000)

    const botIdByPath = new Map([
      ['/bots/a', 'bot-a'],
      ['/bots/b', 'bot-b'],
      ['/bots/c', 'bot-c']
    ])
    const botIdByNameLower = new Map([
      ['bot a', 'bot-a'],
      ['bot b', 'bot-b'],
      ['bot c', 'bot-c']
    ])
    const botNameById = new Map([
      ['bot-a', 'Bot A'],
      ['bot-b', 'Bot B'],
      ['bot-c', 'Bot C']
    ])

    const lookup = buildSessionLookupFromWorktreePs(
      [
        {
          path: '/bots/a',
          botName: 'Bot A',
          botHome: true,
          lastActivityAt: NOW - 5_000,
          agents: [{ orcaSessionId: 'sess-a', state: 'done', updatedAt: NOW - 5_000 }]
        },
        {
          path: '/bots/b',
          botName: 'Bot B',
          botHome: true,
          lastActivityAt: NOW - 10_000,
          agents: [{ orcaSessionId: 'sess-b', state: 'done', updatedAt: NOW - 10_000 }]
        },
        {
          path: '/bots/c',
          botName: 'Bot C',
          botHome: true,
          lastActivityAt: NOW - 60_000,
          agents: [{ orcaSessionId: 'sess-c', state: 'done', updatedAt: NOW - 60_000 }]
        }
      ],
      botIdByPath,
      botIdByNameLower,
      botNameById
    )

    const messages = parseOrchestrationInboxPayload({
      ok: true,
      result: {
        messages: [
          {
            id: 'h_10s',
            type: 'handoff',
            from: 'orca_session_id:sess-a',
            to: 'orca_session_id:sess-b',
            subject: 'Handoff 10s ago',
            handled: true
          },
          {
            id: 'q_60s',
            type: 'question',
            from: 'orca_session_id:sess-a',
            to: 'orca_session_id:sess-c',
            subject: 'Question 60s ago',
            createdAt: NOW - 60_000,
            handled: true
          }
        ]
      }
    })

    // At NOW: handoff expires at NOW + 5_000 (earliest), question expires at NOW + 120_000; neither settled yet!
    const r1 = resolveCollabGraphWithMeta({ messages, sessionLookup: lookup, nowMs: NOW })
    assert.equal(r1.nextGraceExpiryAt, NOW + 5_000)
    assert.equal(r1.nextExpiryAt, NOW + 5_000)
    assert.deepEqual(r1.settledHandoffIds, [])

    // At NOW + 5_000: handoff settles into settledHandoffIds, nextGraceExpiryAt moves to question's NOW + 120_000
    const r2 = resolveCollabGraphWithMeta({ messages, sessionLookup: lookup, nowMs: NOW + 5_000 })
    assert.deepEqual(r2.settledHandoffIds, ['h_10s'])
    assert.equal(r2.nextGraceExpiryAt, NOW + 120_000)
    assert.equal(r2.nextExpiryAt, NOW + 120_000)

    // Recent edge 30m TTL expiry is included in nextExpiryAt (while nextGraceExpiryAt stays null)
    const recentMsgs = parseOrchestrationInboxPayload({
      ok: true,
      result: {
        messages: [
          {
            id: 'rep_recent',
            type: 'status',
            from: 'orca_session_id:sess-b',
            to: 'orca_session_id:sess-a',
            subject: 'Re: Done',
            handled: true,
            created_at: NOW - 15 * 60_000,
            payload: { requestId: 'q_recent' }
          },
          {
            id: 'q_recent',
            type: 'question',
            from: 'orca_session_id:sess-a',
            to: 'orca_session_id:sess-b',
            subject: 'Done',
            handled: true,
            created_at: NOW - 16 * 60_000
          }
        ]
      }
    })
    const rRecent = resolveCollabGraphWithMeta({ messages: recentMsgs, sessionLookup: lookup, nowMs: NOW })
    assert.equal(rRecent.nextGraceExpiryAt, null)
    assert.equal(rRecent.nextExpiryAt, NOW - 15 * 60_000 + RECENT_SQUAD_TTL_MS + 1)

    // handoffFirstSeenAt caps continuously working untimestamped handoff at staleAskMs and settles it
    const workingLookup = buildSessionLookupFromWorktreePs(
      [
        {
          path: '/bots/a',
          botName: 'Bot A',
          botHome: true,
          lastActivityAt: NOW,
          agents: [{ orcaSessionId: 'sess-a', state: 'done', updatedAt: NOW }]
        },
        {
          path: '/bots/b',
          botName: 'Bot B',
          botHome: true,
          lastActivityAt: NOW,
          agents: [{ orcaSessionId: 'sess-b', state: 'working', updatedAt: NOW }]
        }
      ],
      botIdByPath,
      botIdByNameLower,
      botNameById
    )
    const firstSeen = new Map<string, number>([['h_10s', NOW - DEFAULT_STALE_ASK_MS - 1_000]])
    const rStale = resolveCollabGraphWithMeta({
      messages: [messages[0]],
      sessionLookup: workingLookup,
      nowMs: NOW,
      handoffFirstSeenAt: firstSeen
    })
    assert.equal(rStale.summaries.get('bot-a')?.outboundPendingCount ?? 0, 0)
    assert.deepEqual(rStale.settledHandoffIds, ['h_10s'])
  })

  it('protects newly arrived live handoffs via liveHandoffArrivedAt and never permanently settles undelivered (!handled) handoffs', () => {
    const botIdByPath = new Map([
      ['/bots/a', 'bot-a'],
      ['/bots/b', 'bot-b']
    ])
    const botIdByNameLower = new Map([
      ['bot a', 'bot-a'],
      ['bot b', 'bot-b']
    ])
    const botNameById = new Map([
      ['bot-a', 'Bot A'],
      ['bot-b', 'Bot B']
    ])

    // Target has been idle (done) for 10 minutes
    const idle10mLookup = buildSessionLookupFromWorktreePs(
      [
        {
          path: '/bots/a',
          botName: 'Bot A',
          botHome: true,
          lastActivityAt: NOW - 5_000,
          agents: [{ orcaSessionId: 'sess-a', state: 'done', updatedAt: NOW - 5_000 }]
        },
        {
          path: '/bots/b',
          botName: 'Bot B',
          botHome: true,
          lastActivityAt: NOW - 10 * 60_000,
          agents: [{ orcaSessionId: 'sess-b', state: 'done', updatedAt: NOW - 10 * 60_000 }]
        }
      ],
      botIdByPath,
      botIdByNameLower,
      botNameById
    )

    const liveMsg = parseOrchestrationInboxPayload({
      ok: true,
      result: {
        messages: [
          {
            id: 'h_live_race',
            type: 'handoff',
            from: 'orca_session_id:sess-a',
            to: 'orca_session_id:sess-b',
            subject: 'Just sent to 10m-idle target',
            handled: true
          }
        ]
      }
    })

    // 1. Steady-state live arrival 1s ago -> anchor uses liveHandoffArrivedAt, stays pending, NOT settled!
    const liveArrived = new Map([['h_live_race', NOW - 1_000]])
    const rLive = resolveCollabGraphWithMeta({
      messages: liveMsg,
      sessionLookup: idle10mLookup,
      nowMs: NOW,
      liveHandoffArrivedAt: liveArrived
    })
    assert.equal(rLive.summaries.get('bot-a')?.outboundPendingCount, 1)
    assert.deepEqual(rLive.settledHandoffIds, [])
    assert.equal(rLive.nextGraceExpiryAt, NOW + 14_000)

    // 2. After 15s from live arrival while target still idle -> now settles into settledHandoffIds
    const rLiveExpired = resolveCollabGraphWithMeta({
      messages: liveMsg,
      sessionLookup: idle10mLookup,
      nowMs: NOW + 14_000,
      liveHandoffArrivedAt: liveArrived
    })
    assert.equal(rLiveExpired.summaries.get('bot-a')?.outboundPendingCount ?? 0, 0)
    assert.deepEqual(rLiveExpired.settledHandoffIds, ['h_live_race'])

    // 3. Undelivered (!handled) handoff: stays pending within effectiveCreatedAt grace,
    // and even past 15s while still undelivered MUST NOT be written into settledHandoffIds!
    const undeliveredMsg = parseOrchestrationInboxPayload({
      ok: true,
      result: {
        messages: [
          {
            id: 'h_undelivered',
            type: 'handoff',
            from: 'orca_session_id:sess-a',
            to: 'orca_session_id:sess-b',
            subject: 'Queued before delivery',
            handled: false
          }
        ]
      }
    })
    const firstSeenUndelivered = new Map([['h_undelivered', NOW - 2_000]])
    const rUndelivFresh = resolveCollabGraphWithMeta({
      messages: undeliveredMsg,
      sessionLookup: idle10mLookup,
      nowMs: NOW,
      handoffFirstSeenAt: firstSeenUndelivered
    })
    assert.equal(rUndelivFresh.summaries.get('bot-a')?.outboundPendingCount, 1)
    assert.deepEqual(rUndelivFresh.settledHandoffIds, [])

    const rUndelivPastGrace = resolveCollabGraphWithMeta({
      messages: undeliveredMsg,
      sessionLookup: idle10mLookup,
      nowMs: NOW + 20_000,
      handoffFirstSeenAt: firstSeenUndelivered
    })
    assert.equal(rUndelivPastGrace.summaries.get('bot-a')?.outboundPendingCount ?? 0, 0)
    assert.deepEqual(
      rUndelivPastGrace.settledHandoffIds,
      [],
      'Undelivered (!handled) handoff must never be permanently added to settledHandoffIds'
    )
  })
})
