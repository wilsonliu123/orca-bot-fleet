import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { describe, it } from 'node:test'
import type { FleetBotNode, FleetPeerEdge } from './protocol.ts'
import { rectsOverlap } from './panel/layout.ts'
import {
  MAX_SQUAD_ANIMATED_FLOWS,
  MAX_VISIBLE_SATELLITES,
  OverviewSpotlightController,
  SPOTLIGHT_CLEAR_GRACE_MS,
  SQUAD_PALETTE_DARK,
  SQUAD_PALETTE_LIGHT,
  buildSquadGraph,
  computeOrbitalPivotDeltas,
  computeSatelliteAngles,
  computeSplitRingArcs,
  computeSpotlightGeometry,
  computeSquadOrbitLayout,
  deriveSquadFlowKind
} from './panel/squad-stage.ts'

function makeBot(id: string, name: string, overrides: Partial<FleetBotNode> = {}): FleetBotNode {
  return {
    id,
    dirName: id,
    name,
    agent: 'codex',
    workspaceListId: `ws-${id}`,
    path: `/tmp/bots/${id}`,
    avatarKey: null,
    avatarColor: null,
    groupId: 'grp-sipx',
    groupLocked: false,
    state: 'running',
    unread: false,
    needsYouCount: 0,
    needsYouItems: [],
    waitingCount: 0,
    plannedCount: 0,
    inProgressCount: 0,
    waitingLabel: null,
    peerEdges: [],
    runningWorkerCount: 1,
    workers: [],
    lastActivityAt: 1_700_000_000_000,
    justFinishedAt: null,
    specialty: '',
    ...overrides
  }
}

function makeEdge(
  peerBotId: string,
  peerBotName: string,
  direction: 'outbound' | 'inbound',
  kind: 'pending' | 'recent',
  topicShort: string,
  targetChatId = `chat-${peerBotId}`
): FleetPeerEdge {
  return {
    peerBotId,
    peerBotName,
    direction,
    kind,
    targetChatId,
    topicShort
  }
}

describe('squad-stage: solar orbit geometry (k=1..8), Split-Ring arcs, Orbital Pivot, in-viewport spotlight & 60fps guardrails', () => {
  it('computes exact angle distribution and guarantees 0 overlap & in-bounds layout across k=1..8 at 340px and 480px', () => {
    assert.deepEqual(computeSatelliteAngles(1), [0])
    assert.deepEqual(computeSatelliteAngles(2), [-20, 200])
    assert.deepEqual(computeSatelliteAngles(3), [-30, 90, 210])
    assert.deepEqual(computeSatelliteAngles(6), [-30, 30, 90, 150, 210, 270])

    for (const stageW of [340, 480]) {
      for (const stageH of [280, 296, 336]) {
        for (let k = 1; k <= 8; k += 1) {
          const helpers = Array.from({ length: k }, (_, i) =>
            makeBot(`h-${i}`, `Helper ${i + 1}`, { state: 'running' })
          )
          const lead = makeBot('lead-1', 'Lead One', {
            state: 'running',
            peerEdges: helpers.map((h) =>
              makeEdge(h.id, h.name, 'outbound', 'pending', `Task ${h.name}`)
            )
          })
          const graph = buildSquadGraph([lead, ...helpers])
          const squad = graph.squadByLeadId.get('lead-1')!
          const layout = computeSquadOrbitLayout(stageW, stageH, squad)

          assert.ok(
            layout.nodes.length <= MAX_VISIBLE_SATELLITES,
            `k=${k} must cap visible satellites to <= ${MAX_VISIBLE_SATELLITES}`
          )
          assert.ok(
            layout.animatedFlowCount <= MAX_SQUAD_ANIMATED_FLOWS,
            `animated flows (${layout.animatedFlowCount}) must be <= ${MAX_SQUAD_ANIMATED_FLOWS}`
          )

          if (k > MAX_VISIBLE_SATELLITES) {
            const last = layout.nodes[MAX_VISIBLE_SATELLITES - 1]
            assert.equal(last.kind, 'overflow', `k=${k} slot 6 must be fixed +N overflow node`)
            assert.equal(last.overflowCount, k - (MAX_VISIBLE_SATELLITES - 1))
          }

          // Strict geometry check using real rendered 56x74px satellite bounds (button 56px + name 18px)
          for (let i = 0; i < layout.nodes.length; i += 1) {
            const a = layout.nodes[i].hitRect
            assert.equal(a.h, 74, 'Satellite hitRect must account for 56px button + 18px name height')
            assert.equal(
              rectsOverlap(a, layout.coreHitRect),
              false,
              `k=${k} @ ${stageW}x${stageH}: satellite ${i} overlapped lead core`
            )
            assert.ok(
              a.x >= 0 && a.y >= 0 && a.x + a.w <= stageW && a.y + a.h <= stageH,
              `k=${k} @ ${stageW}x${stageH}: satellite ${i} (${JSON.stringify(a)}) clipped outside bounds`
            )
            for (let j = i + 1; j < layout.nodes.length; j += 1) {
              const b = layout.nodes[j].hitRect
              assert.equal(
                rectsOverlap(a, b),
                false,
                `k=${k} @ ${stageW}x${stageH}: satellite ${i} overlapped satellite ${j}`
              )
            }
          }
        }
      }
    }
  })

  it('builds many-to-many Lead<->Helper squads, Split-Ring arcs, and distinct non-violet WCAG AA palette slots', () => {
    // Palette must avoid Waiting soft indigo-violet (#a78bfa / #7c3aed)
    for (const hex of [...SQUAD_PALETTE_DARK, ...SQUAD_PALETTE_LIGHT]) {
      assert.notEqual(hex.toLowerCase(), '#a78bfa')
      assert.notEqual(hex.toLowerCase(), '#7c3aed')
    }

    const helperShared = makeBot('bot-ux', 'UI/UX 设计师', { state: 'running' })
    const leadA = makeBot('lead-a', 'sipx-next', {
      state: 'waiting',
      peerEdges: [makeEdge('bot-ux', 'UI/UX 设计师', 'outbound', 'pending', 'Review v0.2b', 'c-a')]
    })
    const leadB = makeBot('lead-b', 'orca-fleet', {
      state: 'running',
      peerEdges: [
        makeEdge('bot-ux', 'UI/UX 设计师', 'outbound', 'pending', 'Card flip motion', 'c-b1'),
        makeEdge('bot-ux', 'UI/UX 设计师', 'outbound', 'pending', 'Squad split ring', 'c-b2')
      ]
    })

    const graph = buildSquadGraph([leadA, leadB, helperShared])
    assert.equal(graph.squads.length, 2)
    assert.equal(graph.activeCollabEdgeCount, 3)

    const squadA = graph.squadByLeadId.get('lead-a')!
    const squadB = graph.squadByLeadId.get('lead-b')!
    assert.notEqual(squadA.colorSlot, squadB.colorSlot, 'Two leads must get distinct color slots')

    const sharedInA = squadA.satellites[0]
    assert.equal(sharedInA.flowKind, 'helper_to_lead', 'Waiting lead + running helper flows helper->lead')
    assert.equal(sharedInA.otherLeadRefs.length, 1)
    assert.equal(sharedInA.otherLeadRefs[0].leadBotId, 'lead-b')
    assert.equal(sharedInA.allLeadSlots.length, 2)

    const sharedInB = squadB.satellites[0]
    assert.equal(sharedInB.edges.length, 2, 'Multiple threads on same pair preserved for topic picker')
    assert.equal(sharedInB.flowKind, 'lead_to_helper')

    // Overview indicators: Lead gets active helpers, Helper gets both Lead color dots
    const indLeadA = graph.overviewIndicatorsByBotId.get('lead-a')!
    assert.equal(indLeadA.activeHelpers.length, 1)
    const indHelper = graph.overviewIndicatorsByBotId.get('bot-ux')!
    assert.equal(indHelper.supportedLeads.length, 2)

    // Split-Ring arc math
    const singleArc = computeSplitRingArcs([0], 25.5)
    assert.equal(singleArc.length, 1)
    assert.ok(singleArc[0].dashArray.endsWith(' 0'))

    const dualArcs = computeSplitRingArcs([0, 1], 25.5)
    assert.equal(dualArcs.length, 2)
    assert.equal(dualArcs[0].colorSlot, 0)
    assert.equal(dualArcs[1].colorSlot, 1)
    assert.notEqual(dualArcs[0].dashOffset, dualArcs[1].dashOffset)

    // Energy flow state grammar
    assert.equal(deriveSquadFlowKind('running', 'needs_you', true), 'needs_you')
    assert.equal(deriveSquadFlowKind('waiting', 'running', true), 'helper_to_lead')
    assert.equal(deriveSquadFlowKind('running', 'running', true), 'lead_to_helper')
    assert.equal(deriveSquadFlowKind('running', 'running', false), 'static')
  })

  it('computes exact Orbital Pivot FLIP deltas so shared satellites smoothly glide to new positions', () => {
    const prev = new Map([
      ['lead-a', { x: 170, y: 148 }],
      ['bot-ux', { x: 270, y: 148 }]
    ])
    const next = new Map([
      ['lead-b', { x: 170, y: 148 }],
      ['bot-ux', { x: 256, y: 112 }]
    ])

    const deltas = computeOrbitalPivotDeltas(prev, next)
    assert.equal(deltas.size, 1)
    assert.deepEqual(deltas.get('bot-ux'), { dx: 14, dy: 36 })
  })

  it('restricts Layer 0 spotlight beams strictly to in-viewport peers and converts off-viewport peers to directional capsules', () => {
    const cardRects = new Map([
      ['lead-a', { x: 20, y: 180, w: 80, h: 110 }],
      ['helper-in', { x: 200, y: 180, w: 80, h: 110 }],
      ['helper-off-top', { x: 120, y: -140, w: 80, h: 110 }]
      // 'helper-paged-away' intentionally missing from DOM cardRects
    ])
    const peerNames = new Map([
      ['helper-in', 'PR 审查员'],
      ['helper-off-top', 'sipx-next'],
      ['helper-paged-away', 'QA 专家']
    ])

    const geom = computeSpotlightGeometry({
      sourceBotId: 'lead-a',
      peerBotIds: ['helper-in', 'helper-off-top', 'helper-paged-away'],
      cardRects,
      peerNames,
      viewportRect: { x: 0, y: 0, w: 340, h: 500 }
    })

    // Only in-viewport peer gets a quadratic Bézier beam
    assert.equal(geom.beams.length, 1)
    assert.equal(geom.beams[0].peerBotId, 'helper-in')
    assert.ok(geom.beams[0].d.includes(' Q '), 'Spotlight beam must use quadratic Bézier Q path')
    assert.equal(geom.animatedCount, 1)

    // Both off-viewport & paged-away peers convert to directional micro-capsules (never broken stub lines!)
    assert.equal(geom.offscreenCapsules.length, 2)
    assert.equal(geom.offscreenCapsules[0].peerBotId, 'helper-off-top')
    assert.equal(geom.offscreenCapsules[0].arrow, '↑')
    assert.equal(geom.offscreenCapsules[1].peerBotId, 'helper-paged-away')
  })

  it('enforces 60fps static guardrails across all v0.2b panel modules (0 animateMotion, 0 feGaussianBlur, 0 drop-shadow)', () => {
    const srcDir = path.dirname(new URL(import.meta.url).pathname)
    const files = [
      'panel/card-detail.ts',
      'panel/squad-stage.ts',
      'panel/app.ts',
      'panel/svg-icons.ts',
      'panel/styles.css'
    ]
    for (const rel of files) {
      const content = fs.readFileSync(path.join(srcDir, rel), 'utf8')
      assert.equal(content.includes('animateMotion'), false, `${rel} must NOT contain <animateMotion>`)
      assert.equal(content.includes('feGaussianBlur'), false, `${rel} must NOT contain feGaussianBlur`)
      assert.equal(content.includes('drop-shadow'), false, `${rel} must NOT contain drop-shadow`)
    }
    const css = fs.readFileSync(path.join(srcDir, 'panel/styles.css'), 'utf8')
    assert.ok(css.includes('@media (prefers-reduced-motion: reduce)'), 'Reduced motion media query required')
    assert.ok(css.includes('.bf-squad-ring') && css.includes('.bf-detail-flight'), 'v0.2b reduced motion hooks required')
    assert.ok(css.includes('max-height: calc(100% - 16px)'), 'Squad popover must clamp height with scroll')
  })

  it('keeps off-viewport spotlight capsule interactive during grace window and cancels clear when hovered', async () => {
    const prevDoc = (globalThis as Record<string, unknown>).document
    const createdCapsules: Array<{ listeners: Map<string, Array<(e: unknown) => void>>; removed: boolean }> = []

    class MiniNode {
      className = ''
      dataset: Record<string, string> = {}
      style: Record<string, string> = {}
      textContent = ''
      type = ''
      removed = false
      children: MiniNode[] = []
      listeners = new Map<string, Array<(e: unknown) => void>>()
      classList = {
        set: new Set<string>(),
        add(...ts: string[]) {
          for (const t of ts) this.set.add(t)
        },
        remove(...ts: string[]) {
          for (const t of ts) this.set.delete(t)
        }
      }
      get isConnected() {
        return true
      }
      setAttribute() {}
      appendChild(c: MiniNode) {
        this.children.push(c)
        return c
      }
      remove() {
        this.removed = true
      }
      contains(target: unknown) {
        return target === this || this.children.includes(target as MiniNode)
      }
      addEventListener(type: string, fn: (e: unknown) => void) {
        const arr = this.listeners.get(type) ?? []
        arr.push(fn)
        this.listeners.set(type, arr)
      }
      fire(type: string, ev: unknown = { stopPropagation() {} }) {
        for (const fn of this.listeners.get(type) ?? []) fn(ev)
      }
      getBoundingClientRect() {
        return { left: 0, top: 0, width: 340, height: 500 }
      }
      querySelectorAll(sel: string) {
        if (sel === '[data-bot-id]') return this.children.filter((c) => Boolean(c.dataset.botId))
        return []
      }
    }

    ;(globalThis as Record<string, unknown>).document = {
      createElement: () => {
        const n = new MiniNode()
        createdCapsules.push(n)
        return n
      },
      createElementNS: () => new MiniNode()
    }

    try {
      const stage = new MiniNode()
      const srcCard = new MiniNode()
      srcCard.dataset.botId = 'lead-a'
      srcCard.getBoundingClientRect = () => ({ left: 20, top: 180, width: 80, height: 110 })
      stage.appendChild(srcCard)

      const ctrl = new OverviewSpotlightController()
      let openedSquadLead: string | null = null
      ctrl.scheduleSpotlight({
        stageEl: stage as unknown as HTMLElement,
        sourceBotId: 'lead-a',
        indicator: {
          botId: 'lead-a',
          activeHelpers: [{ helperBotId: 'offscreen-h', helperBotName: 'sipx-next' }],
          activeHelperOverflow: 0,
          supportedLeads: [],
          connectedPeerIds: ['offscreen-h'],
          primarySquadLeadId: 'lead-a'
        },
        allBots: [makeBot('lead-a', 'Lead A'), makeBot('offscreen-h', 'sipx-next')],
        onOpenSquad: (leadId) => {
          openedSquadLead = leadId
        }
      })

      // Wait for 160ms hover activation
      await new Promise((r) => setTimeout(r, 200))
      assert.equal(ctrl.getActiveSourceBotId(), 'lead-a')
      const capsuleBox = createdCapsules.find((n) => (n as unknown as MiniNode).className === 'bf-spotlight-offscreen') as unknown as MiniNode
      assert.ok(capsuleBox, 'Off-viewport directional capsule container must mount')

      // Pointer leaves badge -> scheduleClear uses grace window (not immediate!)
      ctrl.scheduleClear(null, SPOTLIGHT_CLEAR_GRACE_MS)
      await new Promise((r) => setTimeout(r, 60))
      assert.equal(ctrl.getActiveSourceBotId(), 'lead-a', 'Capsule must remain alive during grace window')

      // Pointer enters capsuleBox -> cancels scheduled clear so user can click capsule!
      capsuleBox.fire('pointerenter')
      await new Promise((r) => setTimeout(r, SPOTLIGHT_CLEAR_GRACE_MS + 40))
      assert.equal(ctrl.getActiveSourceBotId(), 'lead-a', 'Hovering capsule must keep spotlight open')

      const capsuleBtn = capsuleBox.children[0]
      capsuleBtn.fire('click')
      assert.equal(openedSquadLead, 'lead-a', 'Clicking off-viewport capsule must jump to squad view')
      assert.equal(ctrl.getActiveSourceBotId(), null)
    } finally {
      ;(globalThis as Record<string, unknown>).document = prevDoc
    }
  })
})
