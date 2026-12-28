import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import * as gantryStage from './panel/gantry-stage.ts'
import { getMessages } from './panel/i18n.ts'
import type { FleetBotNode, FleetGroup } from './protocol.ts'

interface TowerCornerProjection {
  id: 'FL' | 'FR' | 'BL' | 'BR'
  x: number
  topY: number
  baseY: number
  z: number
}

interface TowerFaceProjection {
  id: 'front' | 'back' | 'left' | 'right'
  left: TowerCornerProjection
  right: TowerCornerProjection
  avgZ: number
  visible: boolean
}

interface LaunchTowerProjection {
  cx: number
  yaw: number
  towerW: number
  towerD: number
  topY: number
  baseY: number
  corners: {
    fl: TowerCornerProjection
    fr: TowerCornerProjection
    bl: TowerCornerProjection
    br: TowerCornerProjection
  }
  orderedColumns: TowerCornerProjection[]
  faces: TowerFaceProjection[]
  minX: number
  maxX: number
  topCenter: { x: number; y: number }
  baseCenter: { x: number; y: number }
  beacon: { x: number; y: number }
  mastTop: { x: number; y: number }
  boomLeft: number
  boomRight: number
  boomY: number
  umbilicalHingeX: number
}

type ProjectLaunchTowerGeometryFn = (
  towerX: number,
  towerW: number,
  topY: number,
  baseY: number,
  yaw: number,
  rocketCX?: number
) => LaunchTowerProjection

const TEST_YAWS = [-0.58, -0.42, -0.35, 0, 0.35, 0.42, 0.58] as const

function getProjector(): ProjectLaunchTowerGeometryFn {
  const mod = gantryStage as unknown as Record<string, unknown>
  assert.equal(
    typeof mod.projectLaunchTowerGeometry,
    'function',
    'src/panel/gantry-stage.ts must export pure function projectLaunchTowerGeometry'
  )
  return mod.projectLaunchTowerGeometry as ProjectLaunchTowerGeometryFn
}

function assertClose(actual: number, expected: number, eps = 1e-6, label?: string): void {
  assert.ok(
    Math.abs(actual - expected) <= eps,
    `${label ?? 'value'}: expected ${expected}, got ${actual} (diff ${Math.abs(actual - expected)})`
  )
}

describe('3D Launch Tower Projection (Item 1064)', () => {
  it('maintains closed rigid 3D 4-column prism geometry across yaw in [-0.58, +0.58]', () => {
    const project = getProjector()
    const layouts = [
      { name: 'wide', towerX: 15, towerW: 22, topY: 30, baseY: 330, rocketCX: 168 },
      { name: 'narrow', towerX: 8, towerW: 18, topY: 30, baseY: 310, rocketCX: 132 }
    ]

    for (const layout of layouts) {
      const expectedCx = layout.towerX + layout.towerW / 2
      for (const yaw of TEST_YAWS) {
        const proj = project(
          layout.towerX,
          layout.towerW,
          layout.topY,
          layout.baseY,
          yaw,
          layout.rocketCX
        )
        const cols = [proj.corners.fl, proj.corners.fr, proj.corners.bl, proj.corners.br]
        const cosY = Math.cos(yaw)
        const sinY = Math.sin(yaw)

        assertClose(proj.cx, expectedCx, 1e-6, `${layout.name} yaw=${yaw} cx`)
        assert.ok(proj.towerD > 0 && proj.towerD <= layout.towerW, 'towerD must be positive and proportionate')

        // Consistent rigid 3D rotation around cx: front/back spans equal towerW*cos(yaw), side spans equal towerD*|sin(yaw)|
        assertClose(
          proj.corners.fr.x - proj.corners.fl.x,
          layout.towerW * cosY,
          1e-5,
          `${layout.name} yaw=${yaw} front width`
        )
        assertClose(
          proj.corners.br.x - proj.corners.bl.x,
          layout.towerW * cosY,
          1e-5,
          `${layout.name} yaw=${yaw} back width`
        )
        assertClose(
          proj.corners.fl.x - proj.corners.bl.x,
          proj.towerD * sinY,
          1e-5,
          `${layout.name} yaw=${yaw} left depth projection`
        )
        assertClose(
          proj.corners.fr.x - proj.corners.br.x,
          proj.towerD * sinY,
          1e-5,
          `${layout.name} yaw=${yaw} right depth projection`
        )

        // All 4 columns stay within [minX, maxX] and within canvas x >= 0
        const actualMinX = Math.min(...cols.map((c) => c.x))
        const actualMaxX = Math.max(...cols.map((c) => c.x))
        assertClose(proj.minX, actualMinX, 1e-6, `${layout.name} yaw=${yaw} minX`)
        assertClose(proj.maxX, actualMaxX, 1e-6, `${layout.name} yaw=${yaw} maxX`)
        assert.ok(proj.minX > 0, `${layout.name} yaw=${yaw} minX must stay inside canvas`)

        // Depth sorting back-to-front (ascending z)
        assert.equal(proj.orderedColumns.length, 4)
        for (let i = 1; i < proj.orderedColumns.length; i += 1) {
          assert.ok(
            proj.orderedColumns[i - 1].z <= proj.orderedColumns[i].z,
            `${layout.name} yaw=${yaw} orderedColumns must be sorted back-to-front`
          )
        }

        // All 4 prism faces form a closed 4-cycle with zero isolated columns
        assert.equal(proj.faces.length, 4)
        for (let i = 1; i < proj.faces.length; i += 1) {
          assert.ok(
            proj.faces[i - 1].avgZ <= proj.faces[i].avgZ,
            `${layout.name} yaw=${yaw} faces must be sorted back-to-front`
          )
        }
        const degree = new Map<string, number>()
        for (const face of proj.faces) {
          assert.notEqual(face.left.id, face.right.id, 'face endpoints must be distinct columns')
          degree.set(face.left.id, (degree.get(face.left.id) ?? 0) + 1)
          degree.set(face.right.id, (degree.get(face.right.id) ?? 0) + 1)
        }
        for (const id of ['FL', 'FR', 'BL', 'BR']) {
          assert.equal(degree.get(id), 2, `${layout.name} yaw=${yaw} column ${id} must connect to 2 faces`)
        }

        // Visible side face flips cleanly with yaw sign
        const faceById = new Map(proj.faces.map((f) => [f.id, f]))
        assert.equal(faceById.get('front')?.visible, true)
        assert.equal(faceById.get('back')?.visible, false)
        if (yaw > 0.05) {
          assert.equal(faceById.get('left')?.visible, true, `${layout.name} yaw=${yaw} left side visible`)
          assert.equal(faceById.get('right')?.visible, false, `${layout.name} yaw=${yaw} right side hidden`)
        } else if (yaw < -0.05) {
          assert.equal(faceById.get('right')?.visible, true, `${layout.name} yaw=${yaw} right side visible`)
          assert.equal(faceById.get('left')?.visible, false, `${layout.name} yaw=${yaw} left side hidden`)
        }
      }
    }
  })

  it('keeps all 4 columns under the overhead boom, centers the beacon on top face, and binds umbilical hingeX >= maxX', () => {
    const project = getProjector()
    const layouts = [
      { name: 'wide', towerX: 15, towerW: 22, topY: 30, baseY: 330, rocketCX: 168 },
      { name: 'narrow', towerX: 8, towerW: 18, topY: 30, baseY: 310, rocketCX: 132 }
    ]

    for (const layout of layouts) {
      for (const yaw of TEST_YAWS) {
        const proj = project(
          layout.towerX,
          layout.towerW,
          layout.topY,
          layout.baseY,
          yaw,
          layout.rocketCX
        )
        const cols = [proj.corners.fl, proj.corners.fr, proj.corners.bl, proj.corners.br]

        // 1) Overhead crane boom always covers all 4 columns (no overhanging column at yaw = -0.58)
        assert.ok(
          proj.boomLeft >= 0,
          `${layout.name} yaw=${yaw} boomLeft (${proj.boomLeft}) must not clip past left canvas edge`
        )
        for (const col of cols) {
          assert.ok(
            col.x >= proj.boomLeft && col.x <= proj.boomRight,
            `${layout.name} yaw=${yaw} column ${col.id} (x=${col.x}) must lie within boom [${proj.boomLeft}, ${proj.boomRight}]`
          )
        }
        assert.ok(
          proj.boomLeft < proj.minX,
          `${layout.name} yaw=${yaw} boomLeft must extend past leftmost projected column`
        )

        // 2) Lightning mast and aviation red beacon anchored to 4-column top-face geometric center
        const avgTopX = cols.reduce((sum, c) => sum + c.x, 0) / 4
        const avgTopY = cols.reduce((sum, c) => sum + c.topY, 0) / 4
        const avgBaseY = cols.reduce((sum, c) => sum + c.baseY, 0) / 4
        assertClose(proj.topCenter.x, avgTopX, 1e-6, `${layout.name} yaw=${yaw} topCenter.x`)
        assertClose(proj.topCenter.y, avgTopY, 1e-6, `${layout.name} yaw=${yaw} topCenter.y`)
        assertClose(proj.baseCenter.y, avgBaseY, 1e-6, `${layout.name} yaw=${yaw} baseCenter.y`)
        assertClose(proj.beacon.x, proj.topCenter.x, 1e-6, `${layout.name} yaw=${yaw} beacon.x`)
        assertClose(proj.mastTop.x, proj.topCenter.x, 1e-6, `${layout.name} yaw=${yaw} mastTop.x`)
        assert.ok(
          proj.beacon.y < proj.mastTop.y && proj.mastTop.y < proj.topCenter.y,
          `${layout.name} yaw=${yaw} beacon must sit above mastTop above topCenter`
        )

        // 3) Umbilical hingeX >= rightmost projected column (no column cuts across umbilical arm at yaw = +0.58)
        for (const col of cols) {
          assert.ok(
            proj.umbilicalHingeX >= col.x - 1e-9,
            `${layout.name} yaw=${yaw} umbilicalHingeX (${proj.umbilicalHingeX}) must be >= ${col.id}.x (${col.x})`
          )
        }
        assertClose(
          proj.umbilicalHingeX,
          proj.maxX,
          1e-6,
          `${layout.name} yaw=${yaw} umbilicalHingeX aligns with tower rightmost outer edge`
        )
      }
    }
  })

  it('preserves exact frontal geometry compatibility at yaw = 0 and handles non-finite yaw safely', () => {
    const project = getProjector()
    const towerX = 14
    const towerW = 22
    const topY = 30
    const baseY = 330
    const rocketCX = 160

    const zero = project(towerX, towerW, topY, baseY, 0, rocketCX)
    assertClose(zero.corners.fl.x, towerX)
    assertClose(zero.corners.bl.x, towerX)
    assertClose(zero.corners.fr.x, towerX + towerW)
    assertClose(zero.corners.br.x, towerX + towerW)
    assertClose(zero.minX, towerX)
    assertClose(zero.maxX, towerX + towerW)
    assertClose(zero.umbilicalHingeX, towerX + towerW)
    assertClose(zero.topCenter.x, towerX + towerW / 2)
    assertClose(zero.topCenter.y, topY)
    assertClose(zero.beacon.x, towerX + towerW / 2)
    assertClose(zero.beacon.y, topY - 16)
    assertClose(zero.boomLeft, towerX - 5)

    // Subtle perspective Y depth: front slightly lower (+y), back slightly higher (-y)
    assert.ok(zero.corners.fl.topY > zero.corners.bl.topY)
    assert.ok(zero.corners.fl.baseY > zero.corners.bl.baseY)

    // Non-finite yaw degrades safely to yaw = 0
    const nanProj = project(towerX, towerW, topY, baseY, Number.NaN, rocketCX)
    assertClose(nanProj.minX, zero.minX)
    assertClose(nanProj.maxX, zero.maxX)
    assertClose(nanProj.umbilicalHingeX, zero.umbilicalHingeX)
  })

  it('updates umbilical arm HUD anchor and canvas stroke bounds live during drag yaw changes', () => {
    const project = getProjector()

    interface StrokeSegment {
      x0: number
      y0: number
      x1: number
      y1: number
    }
    const strokes: StrokeSegment[] = []
    let pendingPath: StrokeSegment[] = []
    let curX = 0
    let curY = 0
    let tx = 0
    let ty = 0

    const mockCtx = {
      fillStyle: '#000',
      strokeStyle: '#000',
      lineWidth: 1,
      globalAlpha: 1,
      font: '10px monospace',
      textAlign: 'start',
      save() {},
      restore() {
        tx = 0
        ty = 0
      },
      setTransform() {
        tx = 0
        ty = 0
      },
      translate(x: number, y: number) {
        tx += x
        ty += y
      },
      rotate() {},
      clearRect() {},
      fillRect() {},
      strokeRect() {},
      beginPath() {
        pendingPath = []
      },
      closePath() {},
      moveTo(x: number, y: number) {
        curX = x + tx
        curY = y + ty
      },
      lineTo(x: number, y: number) {
        const nx = x + tx
        const ny = y + ty
        pendingPath.push({ x0: curX, y0: curY, x1: nx, y1: ny })
        curX = nx
        curY = ny
      },
      bezierCurveTo() {},
      quadraticCurveTo() {},
      arc() {},
      ellipse() {},
      fill() {},
      stroke() {
        strokes.push(...pendingPath)
      },
      fillText() {},
      setLineDash() {},
      createLinearGradient: () => ({ addColorStop() {} }),
      createRadialGradient: () => ({ addColorStop() {} })
    }

    const listenersByEl = new WeakMap<object, Map<string, Array<(ev: unknown) => void>>>()
    class MiniEl {
      tagName: string
      className = ''
      type = ''
      title = ''
      textContent = ''
      width = 380
      height = 360
      clientWidth = 380
      clientHeight = 360
      hidden = false
      children: MiniEl[] = []
      parentElement: MiniEl | null = null
      attrs = new Map<string, string>()
      style: Record<string, string> = {}
      dataset: Record<string, string>
      classList = {
        add: (...tokens: string[]) => {
          const s = new Set(this.className.split(/\s+/).filter(Boolean))
          for (const t of tokens) s.add(t)
          this.className = [...s].join(' ')
        },
        remove: (...tokens: string[]) => {
          const s = new Set(this.className.split(/\s+/).filter(Boolean))
          for (const t of tokens) s.delete(t)
          this.className = [...s].join(' ')
        },
        toggle: (t: string, force?: boolean) => {
          const s = new Set(this.className.split(/\s+/).filter(Boolean))
          const next = force ?? !s.has(t)
          if (next) s.add(t)
          else s.delete(t)
          this.className = [...s].join(' ')
          return next
        },
        contains: (t: string) => this.className.split(/\s+/).includes(t)
      }
      constructor(tag: string) {
        this.tagName = tag.toUpperCase()
        const attrs = this.attrs
        this.dataset = new Proxy<Record<string, string>>(
          {},
          {
            get: (_t, p) =>
              typeof p === 'string'
                ? attrs.get(`data-${p.replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`)}`)
                : undefined,
            set: (_t, p, v) => {
              if (typeof p === 'string') {
                attrs.set(`data-${p.replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`)}`, String(v))
              }
              return true
            }
          }
        )
      }
      setAttribute(k: string, v: string) {
        this.attrs.set(k, String(v))
        if (k === 'hidden') this.hidden = true
      }
      getAttribute(k: string) {
        return this.attrs.get(k) ?? null
      }
      hasAttribute(k: string) {
        return this.attrs.has(k)
      }
      removeAttribute(k: string) {
        this.attrs.delete(k)
        if (k === 'hidden') this.hidden = false
      }
      appendChild<T extends MiniEl>(child: T): T {
        if (child.tagName === '#FRAGMENT') {
          for (const g of child.children) {
            g.parentElement = this
            this.children.push(g)
          }
          child.children = []
          return child
        }
        child.parentElement = this
        this.children.push(child)
        return child
      }
      replaceChildren(...nodes: MiniEl[]) {
        this.children = []
        for (const n of nodes) this.appendChild(n)
      }
      remove() {
        if (this.parentElement) {
          this.parentElement.children = this.parentElement.children.filter((c) => c !== this)
          this.parentElement = null
        }
      }
      addEventListener(type: string, fn: (ev: unknown) => void) {
        let map = listenersByEl.get(this)
        if (!map) {
          map = new Map()
          listenersByEl.set(this, map)
        }
        const list = map.get(type) ?? []
        list.push(fn)
        map.set(type, list)
      }
      dispatch(type: string, ev: Record<string, unknown>) {
        const list = listenersByEl.get(this)?.get(type) ?? []
        for (const fn of list) fn(ev)
      }
      getContext() {
        return mockCtx
      }
      getBoundingClientRect() {
        return { left: 0, top: 0, width: this.clientWidth, height: this.clientHeight }
      }
      querySelector(selector: string): MiniEl | null {
        const all = this.querySelectorAll(selector)
        return all[0] ?? null
      }
      querySelectorAll(selector: string): MiniEl[] {
        const out: MiniEl[] = []
        const attrMatch = /^\[([a-z0-9-]+)(?:="([^"]*)")?\]$/i.exec(selector.trim())
        const classMatch = /^\.([a-z0-9_-]+)$/i.exec(selector.trim())
        const visit = (node: MiniEl) => {
          for (const c of node.children) {
            let matched = false
            if (attrMatch) {
              const val = c.getAttribute(attrMatch[1])
              matched = attrMatch[2] === undefined ? val !== null : val === attrMatch[2]
            } else if (classMatch) {
              matched = c.classList.contains(classMatch[1])
            }
            if (matched) out.push(c)
            visit(c)
          }
        }
        visit(this)
        return out
      }
    }

    const prevDoc = (globalThis as Record<string, unknown>).document
    const prevWin = (globalThis as Record<string, unknown>).window
    const prevIO = (globalThis as Record<string, unknown>).IntersectionObserver

    const fakeDoc = {
      hidden: false,
      documentElement: { dataset: { bfTheme: 'glass-light' }, classList: { contains: () => false } },
      createElement: (tag: string) => new MiniEl(tag),
      createElementNS: (_ns: string, tag: string) => new MiniEl(tag),
      createDocumentFragment: () => new MiniEl('#FRAGMENT'),
      addEventListener() {},
      removeEventListener() {}
    }
    const fakeWin = {
      devicePixelRatio: 1,
      addEventListener() {},
      removeEventListener() {}
    }

    ;(globalThis as Record<string, unknown>).document = fakeDoc
    ;(globalThis as Record<string, unknown>).window = fakeWin
    ;(globalThis as Record<string, unknown>).IntersectionObserver = undefined

    try {
      const host = new MiniEl('div')
      const controller = new gantryStage.GantryStageController(
        host as unknown as HTMLElement,
        {
          populateAvatarSlot() {},
          getOpenChatsCount: () => 1,
          onFocusBot() {},
          onFocusPeerCollab() {},
          onOpenBotDetail() {},
          onOpenBotMenu() {},
          prefersReducedMotion: () => true
        }
      )

      const groups: FleetGroup[] = [{ id: 'g1', name: 'Launch', order: 0, isCustom: true }]
      const now = 1_766_800_000_000
      const leadBot: FleetBotNode = {
        id: 'bot-lead',
        dirName: 'bot-lead',
        name: 'sipx agent',
        agent: 'codex',
        workspaceListId: 'folder:bot-lead',
        path: '/tmp/bot-lead',
        avatarKey: null,
        avatarColor: '#38bdf8',
        groupId: 'g1',
        groupLocked: false,
        state: 'running',
        unread: false,
        needsYouCount: 0,
        needsYouItems: [],
        waitingCount: 0,
        plannedCount: 0,
        inProgressCount: 1,
        waitingLabel: null,
        peerEdges: [
          {
            peerBotId: 'bot-helper',
            peerBotName: 'PR 审查员',
            direction: 'outbound',
            kind: 'pending',
            targetChatId: 'chat-1',
            topicShort: 'PR review',
            updatedAt: now - 1_000
          }
        ],
        runningWorkerCount: 1,
        workers: [
          {
            id: 'wk-1',
            workspaceListId: 'ws-1',
            worktreeId: 'wt-1',
            path: '/tmp/wk-1',
            name: 'S1',
            repo: 'orca-bot-fleet',
            branch: 'fix/tower',
            agent: 'codex',
            state: 'working',
            taskTitle: 'Issue #147',
            terminalId: null,
            dispatchId: 'd1',
            taskId: 't1',
            originChatId: null,
            prLink: null,
            lastActivityAt: now - 500
          }
        ],
        lastActivityAt: now - 500,
        justFinishedAt: null,
        specialty: 'Lead'
      }
      const helperBot: FleetBotNode = {
        ...leadBot,
        id: 'bot-helper',
        dirName: 'bot-helper',
        name: 'PR 审查员',
        state: 'idle',
        inProgressCount: 0,
        runningWorkerCount: 0,
        workers: [],
        peerEdges: [
          {
            peerBotId: 'bot-lead',
            peerBotName: 'sipx agent',
            direction: 'inbound',
            kind: 'pending',
            targetChatId: 'chat-1',
            topicShort: 'PR review',
            updatedAt: now - 1_000
          }
        ]
      }

      controller.update({
        groups,
        bots: [leadBot, helperBot],
        width: 800,
        locale: 'en',
        msg: getMessages('en')
      })

      const leadPad = host.querySelector('[data-gantry-pad="bot-lead"]')!
      const wrap = leadPad.querySelector('.bf-gantry-canvas-wrap')!
      const pod = leadPad.querySelector('[data-gantry-arm-bot="bot-helper"]')!
      assert.ok(wrap && pod, 'pad canvas wrap and umbilical arm pod must exist')
      const zeroLeft = Number.parseFloat(pod.style.left)

      // Drag right to reach yaw = +0.58 (dx = 120 -> deltaYaw = 0.78 clamped to +0.58)
      strokes.length = 0
      wrap.dispatch('pointerdown', { button: 0, clientX: 100, pointerId: 1, target: wrap })
      wrap.dispatch('pointermove', { clientX: 220, pointerId: 1 })
      wrap.dispatch('pointerup', { pointerId: 1 })

      const posLeft = Number.parseFloat(pod.style.left)
      // At W=380, H=360: rocketCX=Math.round(380*0.44)=167, towerX=Math.max(10, Math.min(73, Math.round(380*0.04)))=15, towerW=22
      const posProj = project(15, 22, 30, 330, 0.58, 167)
      assert.ok(
        posLeft >= posProj.umbilicalHingeX + 8,
        `At yaw=+0.58, arm pod left (${posLeft}) must clear projected umbilicalHingeX (${posProj.umbilicalHingeX}) by >= 8px`
      )
      assert.ok(
        posLeft > zeroLeft,
        `Arm pod left must shift right when projected tower widens at yaw=+0.58 (zero=${zeroLeft}, pos=${posLeft})`
      )

      // Verify no vertical tower column stroke extends past projected umbilicalHingeX or boomLeft
      const checkVerticalColumns = (proj: LaunchTowerProjection, label: string) => {
        const verticalTowerStrokes = strokes.filter(
          (s) =>
            Math.abs(s.x0 - s.x1) < 0.05 &&
            Math.abs(s.y1 - s.y0) > 200 &&
            s.x0 < 80
        )
        assert.equal(
          verticalTowerStrokes.length,
          4,
          `${label}: exactly 4 full-height vertical tower columns should be drawn`
        )
        for (const colStroke of verticalTowerStrokes) {
          assert.ok(
            colStroke.x0 <= proj.umbilicalHingeX + 0.05,
            `${label}: tower column at x=${colStroke.x0} must never protrude right of umbilicalHingeX (${proj.umbilicalHingeX})`
          )
          assert.ok(
            colStroke.x0 >= proj.boomLeft,
            `${label}: tower column at x=${colStroke.x0} must stay inside boomLeft (${proj.boomLeft})`
          )
        }
      }
      checkVerticalColumns(posProj, 'yaw=+0.58')

      // Drag left to reach yaw = -0.58 (dx = -240 -> deltaYaw = -1.56 clamped to -0.58)
      strokes.length = 0
      wrap.dispatch('pointerdown', { button: 0, clientX: 300, pointerId: 2, target: wrap })
      wrap.dispatch('pointermove', { clientX: 60, pointerId: 2 })
      wrap.dispatch('pointerup', { pointerId: 2 })

      const negLeft = Number.parseFloat(pod.style.left)
      const negProj = project(15, 22, 30, 330, -0.58, 167)
      assert.ok(
        negLeft >= negProj.umbilicalHingeX + 8,
        `At yaw=-0.58, arm pod left (${negLeft}) must clear projected umbilicalHingeX (${negProj.umbilicalHingeX}) by >= 8px`
      )
      checkVerticalColumns(negProj, 'yaw=-0.58')

      controller.dispose()
    } finally {
      ;(globalThis as Record<string, unknown>).document = prevDoc
      ;(globalThis as Record<string, unknown>).window = prevWin
      ;(globalThis as Record<string, unknown>).IntersectionObserver = prevIO
    }
  })
})
