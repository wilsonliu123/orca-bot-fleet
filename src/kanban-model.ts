import type {
  BotState,
  FleetAutomationItem,
  FleetBotNode,
  FleetKanbanBotData,
  FleetKanbanDoneItem,
  FleetKanbanItem,
  FleetPeerEdge,
  FleetWorkerNode
} from './protocol.ts'

export type KanbanCardOrigin =
  | 'item'
  | 'automation'
  | 'synthetic_worker'
  | 'synthetic_bot'
  | 'synthetic_peer_wait'
  | 'done_item'

export type KanbanActiveTier = 'needs_you' | 'error' | 'running' | 'waiting'

export interface KanbanCard {
  id: string
  column: 'planned' | 'active' | 'done'
  origin: KanbanCardOrigin
  title: string
  tier?: KanbanActiveTier
  item?: FleetKanbanItem | null
  doneItem?: FleetKanbanDoneItem | null
  automation?: FleetAutomationItem | null
  attachedWorkers: FleetWorkerNode[]
  attachedPeerEdges: FleetPeerEdge[]
  worker?: FleetWorkerNode | null
  peerEdge?: FleetPeerEdge | null
}

export interface BotKanbanColumns {
  botId: string
  planned: KanbanCard[]
  active: KanbanCard[]
  done: KanbanCard[]
  unattributed: KanbanCard[]
}

export interface BuildBotKanbanColumnsInput {
  bot: FleetBotNode
  botData?: FleetKanbanBotData | null
  automations?: readonly FleetAutomationItem[]
  doneItems?: readonly FleetKanbanDoneItem[]
  activeChatSessionId?: string | null
  peerStateByBotId?: ReadonlyMap<string, BotState>
}

function normalizeChatSessionId(raw: string | null | undefined): string | null {
  if (typeof raw !== 'string') return null
  const trimmed = raw.trim()
  if (!trimmed) return null
  const stripped = trimmed.replace(/^chat:/i, '').trim()
  return stripped || null
}

function getActiveTierRank(tier: KanbanActiveTier | undefined): number {
  if (tier === 'needs_you' || tier === 'error') return 0
  if (tier === 'running') return 1
  return 2
}

function getActiveSubRank(card: KanbanCard): number {
  if (card.tier === 'needs_you') return card.origin === 'item' ? 0 : 1
  if (card.tier === 'error') return card.origin === 'item' ? 2 : 3
  if (card.tier === 'running') {
    if (card.origin === 'item') return 0
    if (card.origin === 'synthetic_worker') return 1
    return 2
  }
  if (card.origin === 'item') return 0
  if (card.origin === 'synthetic_worker') return 1
  return 2
}

function mapWorkerStateToTier(state: FleetWorkerNode['state']): KanbanActiveTier {
  if (state === 'failed') return 'error'
  if (state === 'blocked') return 'needs_you'
  if (state === 'waiting') return 'waiting'
  return 'running'
}

function isHomeChatItem(item: FleetKanbanItem): boolean {
  return typeof item.chatKind === 'string' && item.chatKind.trim().toLowerCase() === 'home'
}

function getPeerHolderPriority(state: BotState | undefined): number {
  if (state === 'needs_you' || state === 'running_needs_you') return 0
  if (state === 'error') return 1
  if (state === 'running') return 2
  if (state === 'waiting') return 3
  return 4
}

export function buildBotKanbanColumns(input: BuildBotKanbanColumnsInput): BotKanbanColumns {
  const {
    bot,
    botData,
    automations = [],
    doneItems = [],
    activeChatSessionId = null,
    peerStateByBotId
  } = input

  // 1. Planned column: planned items + enabled automations for this bot
  const planned: KanbanCard[] = []
  for (const item of botData?.plannedItems ?? []) {
    planned.push({
      id: `item:${item.uid}`,
      column: 'planned',
      origin: 'item',
      title: item.title,
      item,
      attachedWorkers: [],
      attachedPeerEdges: []
    })
  }
  for (const auto of automations) {
    if (auto.botId !== bot.id) continue
    planned.push({
      id: `automation:${auto.id}`,
      column: 'planned',
      origin: 'automation',
      title: auto.name,
      automation: auto,
      attachedWorkers: [],
      attachedPeerEdges: []
    })
  }

  // 2. Done column: fetched done history items
  const done: KanbanCard[] = []
  for (const doneItem of doneItems) {
    done.push({
      id: `done:${doneItem.uid}`,
      column: 'done',
      origin: 'done_item',
      title: doneItem.title,
      doneItem,
      attachedWorkers: [],
      attachedPeerEdges: []
    })
  }

  // 3. Active column: needs_you, in_progress, waiting items + conservative worker & peerEdge assembly
  const activeItemCards: KanbanCard[] = []
  const seenItemUids = new Set<string>()
  let inProgressItemCount = 0

  const addActiveItemCard = (item: FleetKanbanItem, tier: KanbanActiveTier): void => {
    if (seenItemUids.has(item.uid)) return
    seenItemUids.add(item.uid)
    const card: KanbanCard = {
      id: `item:${item.uid}`,
      column: 'active',
      origin: 'item',
      title: item.title,
      tier,
      item,
      attachedWorkers: [],
      attachedPeerEdges: []
    }
    activeItemCards.push(card)
    if (item.status === 'in_progress') {
      inProgressItemCount += 1
    }
  }

  for (const item of botData?.needsYouItems ?? []) {
    addActiveItemCard(item, 'needs_you')
  }
  for (const item of botData?.inProgressItems ?? []) {
    addActiveItemCard(item, 'running')
  }
  for (const item of botData?.waitingItems ?? []) {
    addActiveItemCard(item, 'waiting')
  }

  // Index dispatchRefs across the ENTIRE dispatchRefs array (prefer in_progress > needs_you > waiting)
  const itemByDispatchRef = new Map<string, KanbanCard>()
  const dispatchPriorityOrder = [
    ...activeItemCards.filter((c) => c.item?.status === 'in_progress'),
    ...activeItemCards.filter((c) => c.item?.status === 'needs_you'),
    ...activeItemCards.filter((c) => c.item?.status === 'waiting')
  ]
  for (const card of dispatchPriorityOrder) {
    const refs = card.item?.dispatchRefs ?? []
    for (const rawRef of refs) {
      const ref = typeof rawRef === 'string' ? rawRef.trim() : ''
      if (ref && !itemByDispatchRef.has(ref)) {
        itemByDispatchRef.set(ref, card)
      }
    }
  }

  // Index unique non-Home chatIds strictly (Home items excluded; shared non-Home chatIds marked null/ambiguous)
  const uniqueNonHomeByChatId = new Map<string, KanbanCard | null>()
  for (const card of activeItemCards) {
    if (!card.item || isHomeChatItem(card.item)) continue
    const normChatId = normalizeChatSessionId(card.item.chatId)
    if (!normChatId) continue
    if (!uniqueNonHomeByChatId.has(normChatId)) {
      uniqueNonHomeByChatId.set(normChatId, card)
    } else {
      uniqueNonHomeByChatId.set(normChatId, null)
    }
  }

  // Attach workers by exact dispatchId or unique non-Home originChatId; route unmatched workers exclusively to unattributed
  const syntheticBotCards: KanbanCard[] = []
  const unattributedCards: KanbanCard[] = []
  const activeWorkers = bot.workers.filter((w) => w.state !== 'done')

  for (const worker of activeWorkers) {
    const dispatchId = typeof worker.dispatchId === 'string' ? worker.dispatchId.trim() : ''
    let matchedCard: KanbanCard | null = null

    if (dispatchId) {
      matchedCard = itemByDispatchRef.get(dispatchId) ?? null
    }

    if (!matchedCard && worker.originChatId != null) {
      const normOrigin = normalizeChatSessionId(worker.originChatId)
      if (normOrigin) {
        const uniqueCandidate = uniqueNonHomeByChatId.get(normOrigin)
        if (uniqueCandidate) {
          matchedCard = uniqueCandidate
        }
      }
    }

    if (matchedCard) {
      matchedCard.attachedWorkers.push(worker)
    } else {
      unattributedCards.push({
        id: `worker:${worker.id}`,
        column: 'active',
        origin: 'synthetic_worker',
        title: worker.taskTitle || worker.name || worker.id,
        tier: mapWorkerStateToTier(worker.state),
        attachedWorkers: [],
        attachedPeerEdges: [],
        worker
      })
    }
  }

  // 100% strong-evidence outbound pending peerEdge attribution (zero guessing across in_progress / needs_you / waiting):
  // 1. Exact sourceDispatchId hitting any item.dispatchRefs[]
  // 2. Normalized sourceChatId hitting uniqueNonHomeByChatId (Home & ambiguous non-Home excluded)
  // Unmatched edges go exclusively to unattributed (never mixed into active)
  for (const edge of bot.peerEdges) {
    if (edge.direction !== 'outbound' || edge.kind !== 'pending') continue

    const srcDispatch =
      typeof edge.sourceDispatchId === 'string' ? edge.sourceDispatchId.trim() : ''
    let matchedCard: KanbanCard | null = null

    if (srcDispatch) {
      matchedCard = itemByDispatchRef.get(srcDispatch) ?? null
    }

    if (!matchedCard) {
      const normSrcChat = normalizeChatSessionId(edge.sourceChatId)
      if (normSrcChat) {
        const uniqueCandidate = uniqueNonHomeByChatId.get(normSrcChat)
        if (uniqueCandidate) {
          matchedCard = uniqueCandidate
        }
      }
    }

    if (matchedCard) {
      matchedCard.attachedPeerEdges.push(edge)
    } else {
      const normTargetChat = normalizeChatSessionId(edge.targetChatId)
      const srcKey = srcDispatch || normalizeChatSessionId(edge.sourceChatId)
      unattributedCards.push({
        id: srcKey
          ? `peer_wait:${edge.peerBotId}:${normTargetChat ?? edge.topicShort}:${srcKey}`
          : `peer_wait:${edge.peerBotId}:${normTargetChat ?? edge.topicShort}`,
        column: 'active',
        origin: 'synthetic_peer_wait',
        title: edge.topicShort ? `${edge.peerBotName}: ${edge.topicShort}` : edge.peerBotName,
        tier: 'waiting',
        attachedWorkers: [],
        attachedPeerEdges: [],
        peerEdge: edge
      })
    }
  }

  // Prioritize all retained concurrent outbound peer holders by peer state (needs_you > error > running > waiting)
  for (const card of activeItemCards) {
    if (card.attachedPeerEdges.length > 1) {
      card.attachedPeerEdges.sort(
        (a, b) =>
          getPeerHolderPriority(peerStateByBotId?.get(a.peerBotId)) -
          getPeerHolderPriority(peerStateByBotId?.get(b.peerBotId))
      )
    }
  }

  // Bot self-active conservative synthetic_bot card rule:
  // Only when bot itself is running with 0 running workers:
  // - If activeChatSessionId is known and NOT covered by any active item chatId -> emit synthetic_bot
  // - If activeChatSessionId is null and there are NO in_progress items -> emit synthetic_bot
  // - If activeChatSessionId is null and an in_progress item already exists -> do NOT fabricate synthetic_bot
  const isBotSelfRunning = bot.state === 'running' || bot.state === 'running_needs_you'
  const hasRunningWorkers =
    bot.runningWorkerCount > 0 || activeWorkers.some((w) => w.state === 'working')

  if (isBotSelfRunning && !hasRunningWorkers) {
    const normActiveChat = normalizeChatSessionId(activeChatSessionId)
    let shouldEmitSyntheticBot = false

    if (normActiveChat !== null) {
      const coveredByItem = activeItemCards.some(
        (c) =>
          c.item != null &&
          normalizeChatSessionId(c.item.chatId) === normActiveChat &&
          (!isHomeChatItem(c.item) || c.item.status === 'in_progress')
      )
      shouldEmitSyntheticBot = !coveredByItem
    } else {
      shouldEmitSyntheticBot = inProgressItemCount === 0
    }

    if (shouldEmitSyntheticBot) {
      syntheticBotCards.push({
        id: `bot:${bot.id}`,
        column: 'active',
        origin: 'synthetic_bot',
        title: bot.name,
        tier: 'running',
        attachedWorkers: [],
        attachedPeerEdges: []
      })
    }
  }

  // Strict 3-tier active sorting: needs_you/error (0) -> running/synth (1) -> waiting (2)
  const sortActiveCards = (a: KanbanCard, b: KanbanCard): number =>
    getActiveTierRank(a.tier) - getActiveTierRank(b.tier) ||
    getActiveSubRank(a) - getActiveSubRank(b)

  const active = [...activeItemCards, ...syntheticBotCards].sort(sortActiveCards)
  const unattributed = [...unattributedCards].sort(sortActiveCards)

  return {
    botId: bot.id,
    planned,
    active,
    done,
    unattributed
  }
}
