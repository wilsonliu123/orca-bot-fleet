import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { describe, it } from 'node:test'
import { estimateTaskCardWeight } from './panel/app.ts'
import { createCollabElbowSvg } from './panel/svg-icons.ts'
import type { FleetBotNode } from './protocol.ts'

const SRC_DIR = path.dirname(new URL(import.meta.url).pathname)

function withMinimalSvgDom<T>(fn: () => T): T {
  const g = globalThis as Record<string, unknown>
  const prevDoc = g.document
  class SvgNode {
    tag: string
    attrs = new Map<string, string>()
    children: SvgNode[] = []
    constructor(tag: string) {
      this.tag = tag
    }
    setAttribute(k: string, v: string): void {
      this.attrs.set(k, v)
    }
    getAttribute(k: string): string | null {
      return this.attrs.get(k) ?? null
    }
    appendChild(child: SvgNode): SvgNode {
      this.children.push(child)
      return child
    }
  }
  g.document = {
    createElementNS: (_ns: string, tag: string) => new SvgNode(tag)
  }
  try {
    return fn()
  } finally {
    g.document = prevDoc
  }
}

describe('Item 994 (Plan A): Avatar Scale-Up (46px Primary / 34px Subcard / 34px Standby / 50px Drawer) & L-Elbow / Santa Hat Alignment', () => {
  it('1. Enforces Plan A dimensions, concentric inner radii, flex-shrink:0, and 512x512 photo zero-corner-leak clipping', () => {
    const css = fs.readFileSync(path.join(SRC_DIR, 'panel/styles.css'), 'utf8')

    // Primary active card avatar: 46x46px, radius 11px, concentric inner slot 7.5px
    const tcAv = css.match(/(?:^|\n)\.bf-tc-avatar\s*\{[^}]*\}/)?.[0] ?? ''
    assert.match(tcAv, /width:\s*46px/)
    assert.match(tcAv, /height:\s*46px/)
    assert.match(tcAv, /flex:\s*0\s+0\s+46px/)
    assert.match(tcAv, /flex-shrink:\s*0/)
    assert.match(tcAv, /border-radius:\s*11px/)
    assert.match(tcAv, /overflow:\s*hidden/)

    const tcSlot = css.match(/(?:^|\n)\.bf-tc-avatar-slot\s*\{[^}]*\}/)?.[0] ?? ''
    assert.match(tcSlot, /border-radius:\s*7\.5px/)
    assert.match(tcSlot, /overflow:\s*hidden/)

    // Subcard avatar: 34x34px, radius 8.5px (46px > 34px asymmetric hierarchy preserved)
    const subAv = css.match(/(?:^|\n)\.bf-subcard-avatar\s*\{[^}]*\}/)?.[0] ?? ''
    assert.match(subAv, /width:\s*34px/)
    assert.match(subAv, /height:\s*34px/)
    assert.match(subAv, /flex:\s*0\s+0\s+34px/)
    assert.match(subAv, /flex-shrink:\s*0/)
    assert.match(subAv, /border-radius:\s*8\.5px/)
    assert.match(subAv, /overflow:\s*hidden/)

    // Standby row 46px tall + 34x34px avatar (radius 8.5px)
    const sbRow = css.match(/(?:^|\n)\.bf-standby-row\s*\{[^}]*\}/)?.[0] ?? ''
    assert.match(sbRow, /height:\s*46px/)

    const sbAv = css.match(/(?:^|\n)\.bf-standby-av\s*\{[^}]*\}/)?.[0] ?? ''
    assert.match(sbAv, /width:\s*34px/)
    assert.match(sbAv, /height:\s*34px/)
    assert.match(sbAv, /flex:\s*0\s+0\s+34px/)
    assert.match(sbAv, /flex-shrink:\s*0/)
    assert.match(sbAv, /border-radius:\s*8\.5px/)
    assert.match(sbAv, /overflow:\s*hidden/)

    // Detail drawer avatar ring: 50x50px circle + 12px header gap
    const detRing = css.match(/(?:^|\n)\.bf-detail-avatar-ring\s*\{[^}]*\}/)?.[0] ?? ''
    assert.match(detRing, /width:\s*50px/)
    assert.match(detRing, /height:\s*50px/)
    assert.match(detRing, /flex:\s*0\s+0\s+50px/)
    assert.match(detRing, /flex-shrink:\s*0/)
    assert.match(detRing, /border-radius:\s*50%/)
    assert.match(detRing, /overflow:\s*hidden/)

    const detTop = css.match(/(?:^|\n)\.bf-detail-header-top\s*\{[^}]*\}/)?.[0] ?? ''
    assert.match(detTop, /gap:\s*12px/)

    // Global .bf-avatar-img rule enforces object-fit: cover + border-radius: inherit for 512x512 photos
    const globalImg = css.match(/(?:^|\n)\.bf-avatar-img[\s\S]*?\{[^}]*\}/)?.[0] ?? ''
    assert.match(globalImg, /object-fit:\s*cover/)
    assert.match(globalImg, /border-radius:\s*inherit/)
    for (const sel of ['.bf-tc-avatar-slot img', '.bf-subcard-avatar-slot img', '.bf-standby-av img', '.bf-detail-avatar-slot img']) {
      assert.ok(globalImg.includes(sel), `Global .bf-avatar-img must cover ${sel}`)
    }

    // Mini avatars stay compact (20px port pill, 18px fold stack)
    const portAv = css.match(/(?:^|\n)\.bf-port-av\s*\{[^}]*\}/)?.[0] ?? ''
    assert.match(portAv, /width:\s*20px/)
    const foldAv = css.match(/(?:^|\n)\.bf-fold-av\s*\{[^}]*\}/)?.[0] ?? ''
    assert.match(foldAv, /width:\s*18px/)

    // Festive Santa hat scaled proportionally to 17x17px at top:-7px right:-5px
    const hat = css.match(/(?:^|\n)\.bf-festive-hat\s*\{[^}]*\}/)?.[0] ?? ''
    assert.match(hat, /width:\s*17px/)
    assert.match(hat, /height:\s*17px/)
    assert.match(hat, /top:\s*-7px/)
    assert.match(hat, /right:\s*-5px/)
    assert.match(hat, /rotate\(14deg\)/)
  })

  it('2. Aligns L-elbow SVG arrowhead vertically to 29px (4px branch + 8px subcard pad + 17px half of 34px avatar) and updates masonry card weight', () => {
    withMinimalSvgDom(() => {
      const subElbow = createCollabElbowSvg({ kind: 'subcard', depth: 1 }) as unknown as {
        getAttribute: (k: string) => string | null
        children: Array<{ getAttribute: (k: string) => string | null }>
      }
      assert.equal(subElbow.getAttribute('height'), '35')
      assert.equal(subElbow.getAttribute('viewBox'), '0 0 22 35')
      const curveD = subElbow.children[0].getAttribute('d') ?? ''
      const arrowD = subElbow.children[1].getAttribute('d') ?? ''
      assert.ok(curveD.includes('29'), `Subcard elbow curve must land at y=29, got ${curveD}`)
      assert.ok(arrowD.includes('L 22 29'), `Subcard elbow arrow tip must land at y=29, got ${arrowD}`)

      // Port and fold elbows remain compact (20px and 18px)
      const portElbow = createCollabElbowSvg({ kind: 'port', depth: 1 }) as unknown as {
        getAttribute: (k: string) => string | null
      }
      assert.equal(portElbow.getAttribute('height'), '28')
      const foldElbow = createCollabElbowSvg({ kind: 'fold', depth: 1 }) as unknown as {
        getAttribute: (k: string) => string | null
      }
      assert.equal(foldElbow.getAttribute('height'), '26')
    })

    // Masonry base weight increased from 62 to 72 to account for +10px taller 46px primary header
    const minimalBot: FleetBotNode = {
      id: 'b-1',
      dirName: 'b-1',
      name: 'Bot 1',
      agent: 'antigravity',
      workspaceListId: 'ws-1',
      path: '/bots/b-1',
      avatarKey: null,
      avatarColor: null,
      groupId: 'grp-uncategorized',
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
      runningWorkerCount: 0,
      workers: [],
      lastActivityAt: Date.now(),
      justFinishedAt: null,
      specialty: ''
    }
    assert.equal(estimateTaskCardWeight(minimalBot), 72)
  })
})
