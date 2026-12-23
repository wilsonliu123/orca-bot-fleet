import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { describe, it } from 'node:test'
import type { BotState, FleetBotNode, FleetGroup } from './protocol.ts'
import {
  MAX_ANIMATED_EDGES,
  assignHubBusLaneDeltas,
  assignSubBusLaneDeltas,
  buildRoundedBusPath,
  computeTopologyLayout,
  getBusCornerRadius
} from './panel/layout.ts'
import { createFiberEdgesSvg } from './panel/svg-icons.ts'
import { createAmbientCollabArcsSvg } from './panel/squad-stage.ts'
import { MESSAGES } from './panel/i18n.ts'

const GROUPS: FleetGroup[] = [
  { id: 'g-sipx', name: 'SIPX Line', order: 0, isCustom: true },
  { id: 'g-projects', name: 'Projects', order: 1, isCustom: true },
  { id: 'g-staff', name: 'Staff Ops', order: 2, isCustom: true },
  { id: 'g-bridges', name: 'Bridges', order: 3, isCustom: true }
]

function makeBot(id: string, groupId: string, state: BotState, withWorker = false): FleetBotNode {
  return {
    id,
    dirName: id,
    name: id,
    agent: 'codex',
    workspaceListId: `ws-${id}`,
    path: `/tmp/${id}`,
    avatarKey: null,
    avatarColor: null,
    groupId,
    groupLocked: false,
    state,
    unread: false,
    needsYouCount: state === 'needs_you' || state === 'running_needs_you' ? 1 : 0,
    needsYouItems:
      state === 'needs_you' || state === 'running_needs_you'
        ? [
            {
              uid: `ny-${id}`,
              number: 1,
              title: `Review ${id}`,
              question: 'Approve?',
              chatId: `chat-${id}`,
              chatKind: 'home',
              prLink: null
            }
          ]
        : [],
    waitingCount: state === 'waiting' ? 1 : 0,
    plannedCount: state === 'planned' ? 1 : 0,
    inProgressCount: state === 'running' || state === 'running_needs_you' ? 1 : 0,
    waitingLabel: state === 'waiting' ? 'peer' : null,
    peerEdges: [],
    runningWorkerCount: withWorker ? 1 : 0,
    workers: withWorker
      ? [
          {
            id: `wk-${id}`,
            workspaceListId: `wswk-${id}`,
            worktreeId: `wt-${id}`,
            path: `/tmp/wk-${id}`,
            name: `wk-${id}`,
            repo: 'orca-bot-fleet',
            branch: `feat/${id}`,
            agent: 'codex',
            state: 'working',
            taskTitle: `Task for ${id}`,
            terminalId: null,
            dispatchId: null,
            taskId: null,
            prLink: null,
            lastActivityAt: 10_000
          }
        ]
      : [],
    lastActivityAt: 10_000,
    justFinishedAt: state === 'just_finished' ? 9_900 : null,
    specialty: ''
  }
}

class MiniSvgNode {
  readonly tag: string
  attrs = new Map<string, string>()
  children: MiniSvgNode[] = []
  textContent = ''
  constructor(tag: string) {
    this.tag = tag.toLowerCase()
  }
  setAttribute(k: string, v: string): void {
    this.attrs.set(k, v)
  }
  getAttribute(k: string): string | null {
    return this.attrs.get(k) ?? null
  }
  appendChild<T extends MiniSvgNode>(child: T): T {
    this.children.push(child)
    return child
  }
  addEventListener(_type: string, _fn: unknown): void {}
  walk(pred: (n: MiniSvgNode) => boolean): MiniSvgNode[] {
    const out: MiniSvgNode[] = []
    const visit = (node: MiniSvgNode) => {
      if (pred(node)) out.push(node)
      for (const ch of node.children) visit(ch)
    }
    visit(this)
    return out
  }
}

function withFakeSvgDoc<T>(fn: () => T): T {
  const prevDoc = (globalThis as Record<string, unknown>).document
  ;(globalThis as Record<string, unknown>).document = {
    createElement: (tag: string) => new MiniSvgNode(tag),
    createElementNS: (_ns: string, tag: string) => new MiniSvgNode(tag)
  }
  try {
    return fn()
  } finally {
    ;(globalThis as Record<string, unknown>).document = prevDoc
  }
}

describe('Plan A Architectural Rounded Bus + P0/P1 Craft Upgrade', () => {
  it('1. buildRoundedBusPath: straight vertical drop (|dx|<1.5), rounded elbows (10/6/2px), 2px breathing end gaps, and adaptive radius convergence without fold-back', () => {
    // Corner radius by viewport width and theme
    assert.equal(getBusCornerRadius(840, 'glass-light'), 10)
    assert.equal(getBusCornerRadius(420, 'glass-dark'), 10)
    assert.equal(getBusCornerRadius(340, 'glass-light'), 6)
    assert.equal(getBusCornerRadius(840, 'terminal'), 2)

    // Straight vertical drop (|dx| < 1.5) -> zero Q curves, exact 2px start/end clearance
    const straight = buildRoundedBusPath(420, 48, 421, 90, 67, 10, 2)
    assert.equal(straight, 'M 420 50 L 421 88')
    assert.equal(straight.includes('Q'), false)

    // Wide horizontal span -> M ... L ... Q ... L ... Q ... L ... with r=10 and 2px end gaps
    const wideLeft = buildRoundedBusPath(420, 48, 180, 90, 68, 10, 2)
    assert.match(
      wideLeft,
      /^M 420 50 L 420 58 Q 420 68 410 68 L 190 68 Q 180 68 180 78 L 180 88$/
    )

    // Right branch symmetry
    const wideRight = buildRoundedBusPath(420, 48, 660, 90, 68, 10, 2)
    assert.match(
      wideRight,
      /^M 420 50 L 420 58 Q 420 68 430 68 L 650 68 Q 660 68 660 78 L 660 88$/
    )

    // Narrow horizontal spacing (|dx| = 8 < 2*10) -> r automatically converges to 4, never reverses x!
    const narrowGap = buildRoundedBusPath(100, 48, 108, 90, 68, 10, 2)
    assert.match(narrowGap, /^M 100 50 L 100 64 Q 100 68 104 68 L 104 68 Q 108 68 108 72 L 108 88$/)

    // Tight vertical spacing (dy1 = 5 < 10) -> r converges to 5, never folds vertically
    const tightVert = buildRoundedBusPath(420, 48, 220, 70, 55, 10, 2)
    assert.match(tightVert, /^M 420 50 L 420 50 Q 420 55 415 55 L 225 55 Q 220 55 220 60 L 220 68$/)

    // Sharp right-angle (maxR = 0)
    const sharp = buildRoundedBusPath(420, 48, 220, 90, 68, 0, 2)
    assert.equal(sharp, 'M 420 50 L 420 68 L 220 68 L 220 88')
  })

  it('2. Multi-active-group sub-bus laneDelta (0, -4, +4) prevents overlap and enforces idle-before-active Z-Order', () => {
    // Pure interval coloring check: 3 mutually overlapping horizontal intervals receive distinct deltas from {0, -4, +4}
    const deltas = assignSubBusLaneDeltas([
      { groupId: 'g-1', minX: 100, maxX: 400 },
      { groupId: 'g-2', minX: 180, maxX: 520 },
      { groupId: 'g-3', minX: 220, maxX: 600 }
    ])
    assert.deepEqual(
      [deltas.get('g-1'), deltas.get('g-2'), deltas.get('g-3')],
      [0, -4, 4]
    )

    // Non-overlapping intervals both stay on primary lane 0
    const nonOverlapping = assignSubBusLaneDeltas([
      { groupId: 'g-left', minX: 80, maxX: 200 },
      { groupId: 'g-right', minX: 300, maxX: 440 }
    ])
    assert.equal(nonOverlapping.get('g-left'), 0)
    assert.equal(nonOverlapping.get('g-right'), 0)

    // End-to-end overview layout with 1 active group + 3 idle groups:
    // idle hub->group edges MUST come strictly BEFORE active edges in layout.edges & SVG DOM
    const bots = [
      makeBot('b-run', 'g-sipx', 'running', true),
      makeBot('b-idle-p', 'g-projects', 'idle'),
      makeBot('b-idle-s', 'g-staff', 'idle'),
      makeBot('b-idle-b', 'g-bridges', 'idle')
    ]
    const layout = computeTopologyLayout({
      width: 840,
      height: 460,
      lens: 'overview',
      selectedGroupId: null,
      groups: GROUPS,
      bots,
      activePage: 0,
      idlePage: 0,
      filterNeedsYouOnly: false,
      organizeMode: false,
      showAutoBanner: false,
      theme: 'glass-light'
    })

    const lastIdleIdx = layout.edges.reduce(
      (acc, e, idx) => (e.tone === 'idle' ? idx : acc),
      -1
    )
    const firstActiveIdx = layout.edges.findIndex((e) => e.tone !== 'idle')
    assert.ok(lastIdleIdx >= 0 && firstActiveIdx > lastIdleIdx, 'All idle edges must precede active edges for Z-Order trunk override')

    // All hub-group edges must use rounded bus paths (no cubic 'C')
    const hubEdges = layout.edges.filter((e) => e.id.startsWith('edge-hub-'))
    assert.equal(hubEdges.length, 4)
    for (const e of hubEdges) {
      assert.equal(e.d.includes(' C '), false, `Edge ${e.id} must use rounded bus path, not cubic Bezier`)
    }

    // Leaf stem must be straight minimal anchor stem with 2px end gaps
    const leafEdge = layout.edges.find((e) => e.id.startsWith('edge-bot-leaf-'))
    assert.ok(leafEdge)
    assert.equal(leafEdge!.tier, 'bot-leaf')
    assert.match(leafEdge!.d, /^M [\d.]+ [\d.]+ L [\d.]+ [\d.]+$/)

    // Animated edge cap strictly respected
    assert.ok(layout.edges.filter((e) => e.animated).length <= MAX_ANIMATED_EDGES)
  })

  it('3. Endpoint complete clearance: 0 SVG port-halo/port-ring, 0 CSS protruding group lugs, inset top-edge cap glow & CVD arrows', () => {
    const srcDir = path.dirname(new URL(import.meta.url).pathname)
    const css = fs.readFileSync(path.join(srcDir, 'panel/styles.css'), 'utf8')
    const appSrc = fs.readFileSync(path.join(srcDir, 'panel/app.ts'), 'utf8')

    // Render SVG edges directly and verify 0 bf-port-halo / bf-port-ring + Z-Order idle before active
    const bots = [
      makeBot('b-run', 'g-sipx', 'running', true),
      makeBot('b-ny', 'g-projects', 'needs_you', false),
      makeBot('b-idle', 'g-staff', 'idle')
    ]
    const layout = computeTopologyLayout({
      width: 840,
      height: 460,
      lens: 'overview',
      selectedGroupId: null,
      groups: GROUPS,
      bots,
      activePage: 0,
      idlePage: 0,
      filterNeedsYouOnly: false,
      organizeMode: false,
      showAutoBanner: false,
      theme: 'glass-light'
    })

    withFakeSvgDoc(() => {
      const svg = createFiberEdgesSvg(
        layout.edges,
        layout.canvasWidth,
        layout.canvasHeight
      ) as unknown as MiniSvgNode

      const halos = svg.walk((n) => (n.getAttribute('class') ?? '').includes('bf-port-halo'))
      const rings = svg.walk((n) => (n.getAttribute('class') ?? '').includes('bf-port-ring'))
      assert.equal(halos.length, 0, 'Must have ZERO .bf-port-halo circles')
      assert.equal(rings.length, 0, 'Must have ZERO .bf-port-ring circles')

      // Idle edge groups must appear in SVG DOM before non-idle edge groups
      const edgeGroups = svg.walk((n) => (n.getAttribute('class') ?? '').includes('bf-edge-group'))
      assert.ok(edgeGroups.length >= 3)
      let seenActive = false
      for (const g of edgeGroups) {
        const cls = g.getAttribute('class') ?? ''
        const isIdle = cls.includes('bf-edge-group--idle')
        if (isIdle) {
          assert.equal(seenActive, false, 'Idle edge group must not render after active edge group')
        } else {
          seenActive = true
        }
      }

      // CVD endpoint triangle markers must be present for non-idle edges (revealed under cvd theme CSS)
      const cvdArrows = svg.walk((n) => (n.getAttribute('class') ?? '').includes('bf-cvd-arrow'))
      assert.ok(cvdArrows.length > 0, 'Expected .bf-cvd-arrow endpoint triangles for CVD AAA mode')
    })

    // CSS must not retain old solder port rules or protruding .bf-group-card::before/::after lugs
    assert.equal(/\.bf-port-halo\b/.test(css), false, 'styles.css must remove .bf-port-halo')
    assert.equal(/\.bf-port-ring\b/.test(css), false, 'styles.css must remove .bf-port-ring')
    assert.equal(
      /\.bf-group-card(?:\.[a-z0-9_-]+)?::(?:before|after)\b/i.test(css),
      false,
      'styles.css must remove protruding .bf-group-card::before/::after lugs'
    )

    // Inset top-edge cap glow (22px x 2px, border-radius: 0 0 2px 2px) on active group & bot cards
    const groupRailMatch = css.match(/(?:^|\n)\.bf-group-rail\s*\{[^}]*\}/)
    assert.ok(groupRailMatch, 'Expected .bf-group-rail rule')
    assert.match(groupRailMatch![0], /width:\s*22px/)
    assert.match(groupRailMatch![0], /height:\s*2px/)
    assert.match(groupRailMatch![0], /border-radius:\s*0 0 2px 2px/)

    assert.ok(appSrc.includes('bf-card-cap-glow'), 'Active Bot cards must mount .bf-card-cap-glow')
    const cardCapMatch = css.match(/(?:^|\n)\.bf-card-cap-glow\s*\{[^}]*\}/)
    assert.ok(cardCapMatch, 'Expected .bf-card-cap-glow rule')
    assert.match(cardCapMatch![0], /width:\s*22px/)
    assert.match(cardCapMatch![0], /height:\s*2px/)
  })

  it('4. P0 & P1 CSS/DOM guardrails: non-mono status labels, de-noised glass-light canvas & pure-white rim, frameless blue badge, gear-free leaf with >=1.35 line-height, hover chain & collab r=1.5', () => {
    const srcDir = path.dirname(new URL(import.meta.url).pathname)
    const css = fs.readFileSync(path.join(srcDir, 'panel/styles.css'), 'utf8')
    const appSrc = fs.readFileSync(path.join(srcDir, 'panel/app.ts'), 'utf8')

    // P0.1: Status labels use --bf-font-sans + tabular-nums (not --bf-font-mono) outside Terminal
    for (const sel of ['.bf-group-count', '.bf-group-meta', '.bf-badge', '.bf-seal-count']) {
      const m = css.match(new RegExp(`(?:^|\\n)${sel.replace('.', '\\.')}\\s*\\{[^}]*\\}`))
      assert.ok(m, `Missing rule for ${sel}`)
      assert.match(m![0], /font-family:\s*var\(--bf-font-sans\)/, `${sel} must use --bf-font-sans`)
      assert.match(m![0], /font-variant-numeric:\s*tabular-nums/, `${sel} must set tabular-nums`)
      assert.equal(m![0].includes('var(--bf-font-mono)'), false, `${sel} must not hardcode --bf-font-mono`)
    }

    // P0.2: glass-light removes 128deg diagonal stripes, purifies base to #eef3fa, relaxes dot grid to 20px
    assert.equal(css.includes('128deg'), false, 'glass-light must remove 128deg diagonal stripes')
    const glassLightShell = css.match(/html\[data-bf-theme="glass-light"\]\s+\.bf-shell\s*\{[^}]*\}/)
    assert.ok(glassLightShell && glassLightShell[0].includes('#eef3fa'), 'glass-light .bf-shell must use #eef3fa base')
    assert.match(
      css,
      /html\[data-bf-theme="glass-light"\]\s+\.bf-stage\s*\{[^}]*background-size:\s*20px 20px/
    )

    // P0.3: glass-light card prism rim switches from rainbow conic-gradient to unidirectional white linear-gradient(160deg, ...)
    const glassLightRoot = css.match(/html\[data-bf-theme="glass-light"\]\s*\{([\s\S]*?)\n\}/)
    assert.ok(glassLightRoot)
    assert.equal(
      glassLightRoot![1].includes('conic-gradient('),
      false,
      'glass-light must remove rainbow mint-green conic-gradient rim'
    )
    assert.match(
      glassLightRoot![1],
      /--bf-lg-prism-rim:\s*linear-gradient\(\s*160deg/,
      'glass-light must use unidirectional white linear-gradient(160deg, ...) optical rim'
    )

    // P0.5: .bf-badge--blue is frameless tinted pill (no 1px solid border)
    const blueBadge = css.match(/(?:^|\n)\.bf-badge--blue\s*\{[^}]*\}/)
    assert.ok(blueBadge, 'Expected .bf-badge--blue rule')
    assert.equal(/border:\s*1px\s+solid/i.test(blueBadge![0]), false, '.bf-badge--blue must be frameless (no box-in-box border)')

    // P0.6: Running leaf must NOT mount a second spinning gear & .bf-leaf-title line-height >= 1.35
    const buildLeafSection = appSrc.slice(
      appSrc.indexOf('private buildLeafCard('),
      appSrc.indexOf('private openBotContextMenu(')
    )
    assert.equal(
      buildLeafSection.includes('createGearSvg'),
      false,
      'Running Leaf must NOT render a second spinning gear'
    )
    assert.ok(
      buildLeafSection.includes('bf-leaf-dot'),
      'Running Leaf must render static 6px semantic dot (.bf-leaf-dot)'
    )
    const leafTitle = css.match(/(?:^|\n)\.bf-leaf-title\s*\{[^}]*\}/)
    assert.ok(leafTitle, 'Expected .bf-leaf-title rule')
    const lhMatch = leafTitle![0].match(/line-height:\s*([\d.]+)/)
    assert.ok(lhMatch && Number(lhMatch[1]) >= 1.35, `.bf-leaf-title line-height must be >= 1.35, got ${lhMatch?.[1]}`)

    // Light-theme clean lines: glass-light disables .bf-fiber-base & .bf-fiber-prism
    assert.match(
      css,
      /html\[data-bf-theme="glass-light"\]\s+\.bf-fiber-base[\s\S]*?display:\s*none/
    )

    // P1.7: YOU capsule vertical divider
    assert.ok(appSrc.includes('bf-hub-divider'), 'YOU hub must include .bf-hub-divider')

    // P1.8: Hover full-chain path highlight without conflicting with spotlight
    assert.ok(css.includes('.bf-stage.is-chain-hover:not(.is-spotlight-active)'), 'Expected chain hover selector gated by :not(.is-spotlight-active)')
    assert.ok(css.includes('opacity: 0.42'), 'Non-related branches must dim to 0.42 on chain hover')

    // P1.9: Collab arc endpoint circle micro-dot r="1.5"
    withFakeSvgDoc(() => {
      const collabSvg = createAmbientCollabArcsSvg({
        collabRail: {
          arcs: [
            {
              id: 'a1',
              leadBotId: 'b1',
              leadBotName: 'Bot 1',
              helperBotId: 'b2',
              helperBotName: 'Bot 2',
              colorSlot: 0,
              isHelperNeedsYou: false,
              pendingCount: 1,
              primaryTopic: 'Review',
              singleTargetChatId: 'c1',
              lane: 0,
              laneY: 220,
              x1: 100,
              y1: 204,
              x2: 260,
              y2: 204,
              span: 160,
              direction: 1,
              d: 'M 100 204 C 100 220, 260 220, 260 204',
              midX: 180,
              midY: 216,
              orthogonalD: 'M 100 204 L 100 220 L 260 220 L 260 204',
              orthogonalMidY: 220,
              ambient: true
            }
          ],
          overflowArcs: [],
          overflowCount: 0,
          overflowPillRect: null,
          offpageChips: [],
          laneCount: 1,
          corridorHeight: 24,
          downgradedUltraShort: false,
          collapsedAllToOverflow: false
        },
        width: 840,
        height: 460,
        theme: 'glass-light',
        msg: MESSAGES.en,
        onHoverArc: () => {},
        onLeaveArc: () => {},
        onActivateArc: () => {}
      }) as unknown as MiniSvgNode
      const dots = collabSvg.walk(
        (n) => n.tag === 'circle' && n.getAttribute('class') === 'bf-collab-arc-endpoint'
      )
      assert.equal(dots.length, 2)
      for (const dot of dots) {
        assert.equal(dot.getAttribute('r'), '1.5')
      }
    })
  })

  it('5. UX audit Major regressions: Tier 1->2 same-side ±3px bus lane splitting, CVD upward stem arrow clearance above leaf, & distinct CVD collab dash patterns', () => {
    // Major 1: 2 active groups on left side of YOU (hubX=420) -> outer gets -3, inner gets +3; single right & idle stay 0
    const deltas = assignHubBusLaneDeltas(420, [
      { groupId: 'g-outer-left', cx: 180, active: true },
      { groupId: 'g-inner-left', cx: 340, active: true },
      { groupId: 'g-right-single', cx: 540, active: true },
      { groupId: 'g-idle', cx: 680, active: false }
    ])
    assert.equal(deltas.get('g-outer-left'), -3)
    assert.equal(deltas.get('g-inner-left'), 3)
    assert.equal(deltas.get('g-right-single'), 0)
    assert.equal(deltas.get('g-idle'), 0)

    // Major 2: CVD upward leaf stem arrow must sit above leaf top edge (y2 - 8.5 .. y2 - 3.3), NOT at y1 + 2.2
    withFakeSvgDoc(() => {
      const svg = createFiberEdgesSvg(
        [
          {
            id: 'edge-bot-leaf-ny1',
            d: 'M 200 322 L 200 358',
            x1: 200,
            y1: 320,
            x2: 200,
            y2: 360,
            tone: 'amber',
            direction: 'up',
            style: 'dashed',
            priority: 10,
            animated: true,
            tier: 'bot-leaf',
            groupId: 'g-projects',
            botId: 'bot-ux',
            leafId: 'leaf-ny1'
          }
        ],
        840,
        460
      ) as unknown as MiniSvgNode
      const arrow = svg.walk((n) => (n.getAttribute('class') ?? '').includes('bf-cvd-arrow'))[0]
      assert.ok(arrow)
      const pts = arrow.getAttribute('points') ?? ''
      assert.equal(pts, '200,351.5 196.8,356.7 203.2,356.7')
      const grp = svg.walk((n) => (n.getAttribute('class') ?? '').includes('bf-edge-group'))[0]
      assert.equal(grp.getAttribute('data-z-index'), '0')
    })

    // Distinct CVD collab arc dash patterns & PR review stem 1.5px / minimal DOM restore guardrails
    const srcDir = path.dirname(new URL(import.meta.url).pathname)
    const css = fs.readFileSync(path.join(srcDir, 'panel/styles.css'), 'utf8')
    const appSrc = fs.readFileSync(path.join(srcDir, 'panel/app.ts'), 'utf8')
    assert.match(css, /html\[data-bf-theme="cvd"\]\s+\.bf-collab-arc--slot-1\s+\.bf-collab-arc-line\s*\{[^}]*stroke-dasharray:\s*2 3/)
    assert.match(css, /html\[data-bf-theme="terminal"\]\s+\.bf-leaf-scan-track\s*\{[^}]*display:\s*none/)
    assert.match(
      css,
      /html:not\(\[data-bf-theme="cvd"\]\)\s+\.bf-edge-group--stem\s+\.bf-fiber-core\s*\{[^}]*stroke-width:\s*1\.5/
    )
    assert.ok(appSrc.includes('edgesSvg.insertBefore(eg, anchor)'), 'Chain hover restore must only re-insert moved groups via insertBefore')
  })
})
