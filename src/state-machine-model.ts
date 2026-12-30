import type {
  BotState,
  FleetBotNode,
  FleetStateHistoryResponse,
  FleetStateTransitionEvent,
  StateMachineNodeId
} from './protocol.ts'

export const STATE_MACHINE_NODE_IDS: readonly StateMachineNodeId[] = [
  'needs_you',
  'error',
  'running',
  'waiting',
  'just_finished',
  'planned',
  'idle'
] as const

export const STATE_HISTORY_MAX_EVENTS = 200

export function mapBotStateToNodeId(state: BotState): StateMachineNodeId {
  if (state === 'running_needs_you') return 'needs_you'
  return state
}

export type StateTrackerBotInput = Pick<FleetBotNode, 'id' | 'name' | 'state'> &
  Partial<FleetBotNode>

export class StateTransitionTracker {
  private readonly maxEvents: number
  private readonly lastNodeByBotId = new Map<string, StateMachineNodeId>()
  private readonly observedStateSinceByBotId = new Map<string, number>()
  private readonly transitions: FleetStateTransitionEvent[] = []
  private initialized = false
  private trackingSinceAt: number
  private capped = false
  private seq = 0

  constructor(maxEvents = STATE_HISTORY_MAX_EVENTS, initialNowMs = Date.now()) {
    this.maxEvents =
      Number.isFinite(maxEvents) && maxEvents >= 1
        ? Math.floor(maxEvents)
        : STATE_HISTORY_MAX_EVENTS
    this.trackingSinceAt = Number.isFinite(initialNowMs) && initialNowMs > 0 ? initialNowMs : Date.now()
  }

  syncBots(bots: ReadonlyArray<StateTrackerBotInput>, nowMs = Date.now()): FleetStateTransitionEvent[] {
    const ts = Number.isFinite(nowMs) && nowMs > 0 ? nowMs : Date.now()

    if (!this.initialized) {
      this.initialized = true
      this.trackingSinceAt = ts
      this.lastNodeByBotId.clear()
      for (const bot of bots) {
        this.lastNodeByBotId.set(bot.id, mapBotStateToNodeId(bot.state))
      }
      return []
    }

    const seenIds = new Set<string>()
    const emitted: FleetStateTransitionEvent[] = []

    for (const bot of bots) {
      seenIds.add(bot.id)
      const nextNode = mapBotStateToNodeId(bot.state)
      const prevNode = this.lastNodeByBotId.get(bot.id)
      if (prevNode === undefined) {
        // Late-joining bot establishes baseline only; zero synthetic transitions
        this.lastNodeByBotId.set(bot.id, nextNode)
        continue
      }
      if (prevNode !== nextNode) {
        this.lastNodeByBotId.set(bot.id, nextNode)
        this.observedStateSinceByBotId.set(bot.id, ts)
        this.seq += 1
        const event: FleetStateTransitionEvent = {
          id: `sm-tr-${ts}-${this.seq}`,
          botId: bot.id,
          botName: bot.name,
          from: prevNode,
          to: nextNode,
          at: ts
        }
        this.transitions.unshift(event)
        emitted.push(event)
        if (this.transitions.length > this.maxEvents) {
          this.transitions.length = this.maxEvents
          this.capped = true
        }
      }
    }

    for (const botId of [...this.lastNodeByBotId.keys()]) {
      if (!seenIds.has(botId)) {
        this.lastNodeByBotId.delete(botId)
        this.observedStateSinceByBotId.delete(botId)
      }
    }

    return emitted
  }

  getHistory(): FleetStateHistoryResponse {
    const observed: Record<string, number> = {}
    for (const [botId, at] of this.observedStateSinceByBotId.entries()) {
      observed[botId] = at
    }
    return {
      transitions: this.transitions.map((ev) => ({ ...ev })),
      observedStateSinceByBotId: observed,
      trackingSinceAt: this.trackingSinceAt,
      capped: this.capped
    }
  }
}

export function createStateTransitionTracker(
  maxEvents = STATE_HISTORY_MAX_EVENTS
): StateTransitionTracker {
  return new StateTransitionTracker(maxEvents)
}
