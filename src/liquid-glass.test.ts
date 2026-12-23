import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { describe, it } from 'node:test'
import { FLEET_THEMES, type FleetTheme, validateFleetTheme } from './protocol.ts'
import {
  buildThemeMenuElement,
  isChromiumLiquidRefractSupported,
  isLiquidGlassTheme
} from './panel/app.ts'
import { MESSAGES, SUPPORTED_LOCALES } from './panel/i18n.ts'
import { createLiquidGlassDefsSvg, createThemeIconSvg } from './panel/svg-icons.ts'

class FakeEl {
  readonly tagName: string
  className = ''
  type = ''
  textContent = ''
  dataset: Record<string, string> = {}
  attrs = new Map<string, string>()
  children: FakeEl[] = []
  listeners = new Map<string, Array<(ev: unknown) => void>>()
  focused = false

  constructor(tagName: string) {
    this.tagName = tagName.toLowerCase()
  }

  setAttribute(k: string, v: string): void {
    this.attrs.set(k, v)
  }

  getAttribute(k: string): string | null {
    return this.attrs.get(k) ?? null
  }

  appendChild<T extends FakeEl>(child: T): T {
    this.children.push(child)
    return child
  }

  addEventListener(type: string, fn: (ev: unknown) => void): void {
    const arr = this.listeners.get(type) ?? []
    arr.push(fn)
    this.listeners.set(type, arr)
  }

  dispatch(type: string, ev: Record<string, unknown> = {}): void {
    const arr = this.listeners.get(type) ?? []
    for (const fn of arr) {
      fn({
        preventDefault: () => {},
        stopPropagation: () => {},
        ...ev
      })
    }
  }

  focus(): void {
    this.focused = true
  }

  querySelectorAll(selector: string): FakeEl[] {
    const cls = selector.startsWith('.') ? selector.slice(1) : null
    const out: FakeEl[] = []
    const walk = (node: FakeEl) => {
      for (const ch of node.children) {
        if (cls && ch.className.split(/\s+/).includes(cls)) {
          out.push(ch)
        } else if (!cls && ch.tagName === selector.toLowerCase()) {
          out.push(ch)
        }
        walk(ch)
      }
    }
    walk(this)
    return out
  }
}

function withFakeDom<T>(fn: () => T): T {
  const prevDoc = (globalThis as Record<string, unknown>).document
  ;(globalThis as Record<string, unknown>).document = {
    createElement: (tag: string) => new FakeEl(tag),
    createElementNS: (_ns: string, tag: string) => new FakeEl(tag)
  }
  try {
    return fn()
  } finally {
    ;(globalThis as Record<string, unknown>).document = prevDoc
  }
}

describe('v2 Apple Liquid Glass: 5-theme menu, legacy migration, optical CSS guardrails & Chromium edge refract', () => {
  it('validates all 5 FleetTheme values, silently migrates legacy "glass" -> "glass-dark", and falls back unknowns to "follow"', () => {
    assert.deepEqual([...FLEET_THEMES], ['follow', 'glass-light', 'glass-dark', 'terminal', 'cvd'])
    assert.equal(validateFleetTheme('follow'), 'follow')
    assert.equal(validateFleetTheme('glass-light'), 'glass-light')
    assert.equal(validateFleetTheme('glass-dark'), 'glass-dark')
    assert.equal(validateFleetTheme('glass'), 'glass-dark')
    assert.equal(validateFleetTheme('terminal'), 'terminal')
    assert.equal(validateFleetTheme('cvd'), 'cvd')

    for (const bad of ['', 'light', 'dark', 'GLASS', 'glass-auto', null, undefined, 0, {}]) {
      assert.equal(validateFleetTheme(bad), 'follow')
    }

    assert.equal(isLiquidGlassTheme('glass-light'), true)
    assert.equal(isLiquidGlassTheme('glass-dark'), true)
    assert.equal(isLiquidGlassTheme('follow'), false)
    assert.equal(isLiquidGlassTheme('terminal'), false)
    assert.equal(isLiquidGlassTheme('cvd'), false)
  })

  it('renders unified 5-item flat theme menu with ARIA role="menu"/menuitemradio, independent swatches, keyboard nav, and 11-locale parity', () => {
    // 11-locale parity for themeGlassLight & themeGlassDark
    assert.equal(SUPPORTED_LOCALES.length, 11)
    for (const loc of SUPPORTED_LOCALES) {
      const m = MESSAGES[loc]
      assert.ok(m.themeGlassLight.trim().length > 0, `Missing ${loc}.themeGlassLight`)
      assert.ok(m.themeGlassDark.trim().length > 0, `Missing ${loc}.themeGlassDark`)
      assert.notEqual(
        m.themeGlassLight,
        m.themeGlassDark,
        `${loc} glass-light and glass-dark labels must be distinct`
      )
    }

    withFakeDom(() => {
      const selected: FleetTheme[] = []
      let escaped = false
      const focusIndices: number[] = []
      const menu = buildThemeMenuElement({
        activeTheme: 'glass-light',
        msg: MESSAGES['zh-TW'],
        onSelect: (t) => selected.push(t),
        onFocusIndexChange: (i) => focusIndices.push(i),
        onEscape: () => {
          escaped = true
        }
      }) as unknown as FakeEl

      assert.equal(menu.getAttribute('role'), 'menu')
      assert.equal(menu.getAttribute('aria-label'), MESSAGES['zh-TW'].themeMenuAriaLabel)

      const items = menu.querySelectorAll('.bf-theme-item')
      assert.equal(items.length, 5)
      assert.deepEqual(
        items.map((el) => el.dataset.themeOption),
        ['follow', 'glass-light', 'glass-dark', 'terminal', 'cvd']
      )

      for (const item of items) {
        assert.equal(item.getAttribute('role'), 'menuitemradio')
        const opt = item.dataset.themeOption
        assert.equal(item.getAttribute('aria-checked'), opt === 'glass-light' ? 'true' : 'false')
        const swatch = item.querySelectorAll(`.bf-theme-swatch--${opt}`)
        assert.equal(swatch.length, 1, `Missing independent swatch for ${opt}`)
      }

      // Labels in zh-TW match spec
      const labels = items.map((el) => el.querySelectorAll('.bf-theme-label')[0]?.textContent)
      assert.equal(labels[0], '跟隨 Orca')
      assert.equal(labels[1], '液態玻璃・亮')
      assert.equal(labels[2], '液態玻璃・暗')

      // Click & keyboard navigation
      items[2].dispatch('click')
      assert.deepEqual(selected, ['glass-dark'])

      items[1].dispatch('keydown', { key: 'ArrowDown' })
      assert.equal(focusIndices[0], 2)
      assert.equal(items[2].focused, true)

      items[0].dispatch('keydown', { key: 'ArrowUp' })
      assert.equal(focusIndices[1], 4)
      assert.equal(items[4].focused, true)

      items[2].dispatch('keydown', { key: 'Escape' })
      assert.equal(escaped, true)

      // All 5 themes produce valid theme switcher icons
      for (const theme of FLEET_THEMES) {
        const icon = createThemeIconSvg(theme, 'bf-theme-icon') as unknown as FakeEl
        assert.equal(icon.tagName, 'svg')
        assert.ok(icon.children.length >= 2, `Expected SVG primitives for theme ${theme}`)
      }

      // Chromium progressive-enhancement filter has id="lg-edge-refract", scale="6", 0 feGaussianBlur
      const defsSvg = createLiquidGlassDefsSvg() as unknown as FakeEl
      assert.equal(defsSvg.getAttribute('class'), 'bf-lg-defs')
      const filterEl = defsSvg.querySelectorAll('filter')[0]
      assert.ok(filterEl, 'Expected <filter> element')
      assert.equal(filterEl.getAttribute('id'), 'lg-edge-refract')
      const disp = filterEl.querySelectorAll('feDisplacementMap')[0]
      assert.ok(disp, 'Expected <feDisplacementMap> element')
      assert.equal(disp.getAttribute('scale'), '6')
      assert.equal(filterEl.querySelectorAll('feGaussianBlur').length, 0)
    })
  })

  it('safely detects Chromium-only edge refraction support and excludes Safari/WKWebView/Firefox', () => {
    const allowAll = () => true
    const denyFilter = () => false

    assert.equal(
      isChromiumLiquidRefractSupported(
        'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
        allowAll
      ),
      true
    )
    assert.equal(
      isChromiumLiquidRefractSupported(
        'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Orca/1.4.259 Chrome/130.0.0.0 Electron/33.0.0 Safari/537.36',
        allowAll
      ),
      true
    )
    // Pure Safari / WKWebView must return false
    assert.equal(
      isChromiumLiquidRefractSupported(
        'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Safari/605.1.15',
        allowAll
      ),
      false
    )
    assert.equal(
      isChromiumLiquidRefractSupported(
        'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148',
        allowAll
      ),
      false
    )
    // Firefox must return false
    assert.equal(
      isChromiumLiquidRefractSupported(
        'Mozilla/5.0 (Macintosh; Intel Mac OS X 10.15; rv:132.0) Gecko/20100101 Firefox/132.0',
        allowAll
      ),
      false
    )
    // Even Chromium returns false if CSS.supports denies url(#lg-edge-refract)
    assert.equal(
      isChromiumLiquidRefractSupported(
        'Mozilla/5.0 AppleWebKit/537.36 Chrome/131.0.0.0 Safari/537.36',
        denyFilter
      ),
      false
    )
  })

  it('enforces dual-mode v2 Apple Liquid Glass CSS tokens, <=3 backdrop-filter budget, prism rims, collab rail & reduced fallbacks', () => {
    const srcDir = path.dirname(new URL(import.meta.url).pathname)
    const css = fs.readFileSync(path.join(srcDir, 'panel/styles.css'), 'utf8')

    // 1. Positive host light selector everywhere (0 legacy negative chains)
    assert.equal(css.includes('html.light:not([data-bf-theme="glass"])'), false)
    assert.ok(css.includes('html.light[data-bf-theme="follow"],\nhtml.light:not([data-bf-theme])'))

    // 2. color-scheme locks for glass-light (light) and glass-dark (dark)
    const lightBlock = css.match(/html\[data-bf-theme="glass-light"\]\s*\{([\s\S]*?)\n\}/)
    const darkBlock = css.match(/html\[data-bf-theme="glass-dark"\]\s*\{([\s\S]*?)\n\}/)
    assert.ok(lightBlock && darkBlock, 'Expected glass-light and glass-dark root token blocks')
    assert.match(lightBlock[1], /color-scheme:\s*light;/)
    assert.match(darkBlock[1], /color-scheme:\s*dark;/)

    // Scheme A WCAG 2.2 AA exact tokens
    for (const token of ['#081226', '#2f405c', '#025c8f', '#944006', '#5e21c4', '#036045', '#b00f36', '#3b4b63', '#1d4ed8', '#0f172a']) {
      assert.ok(lightBlock[1].includes(token), `glass-light missing Scheme A token ${token}`)
    }
    for (const token of ['#f6f9ff', '#b6c8e6', '#7dd3fc', '#fdba74', '#d0c2ff', '#6ee7b7', '#fda4af', '#bfd0e8']) {
      assert.ok(darkBlock[1].includes(token), `glass-dark missing Scheme A token ${token}`)
    }

    // 3. Luminance-bounded sculpted light-field canvases (zero background animation, de-noised #eef3fa light canvas)
    assert.match(css, /html\[data-bf-theme="glass-light"\]\s+\.bf-shell\s*\{[^}]*#eef3fa/)
    assert.match(css, /html\[data-bf-theme="glass-dark"\]\s+\.bf-shell\s*\{[^}]*#050914/)
    assert.equal(css.includes('repeating-linear-gradient(128deg, rgba(15, 40, 80, 0.032)'), false)

    // 4. Hard backdrop-filter <= 3 guardrail: ZERO blur() on Tier 2 elements or scrim or flight-phase back face
    const forbiddenBlurRe =
      /\.(bf-bot-card|bf-group-card|bf-idle-tile|bf-leaf|bf-standby|bf-receipt-dock|bf-summary-pill|bf-spotlight-topic-pill|bf-collab-offpage-chip|bf-collab-overflow-pill|bf-detail-scrim)\b/
    for (const block of css.split('}')) {
      const [selector = '', body = ''] = block.split('{')
      const cleanSel = selector.replace(/\/\*[\s\S]*?\*\//g, '').trim()
      if (!cleanSel) continue
      // Only check glass-light / glass-dark rules for scrim (follow-mode scrim has legacy blur)
      if (cleanSel.includes('.bf-detail-scrim') && !cleanSel.includes('glass-')) continue
      if (forbiddenBlurRe.test(cleanSel)) {
        assert.equal(
          /backdrop-filter\s*:\s*blur\(/i.test(body),
          false,
          `Forbidden backdrop-filter: blur(...) in selector "${cleanSel}"`
        )
      }
    }

    // Explicit scrim & flight-phase blur-free declarations
    assert.match(
      css,
      /html\[data-bf-theme="glass-light"\]\s+\.bf-detail-scrim,\s*html\[data-bf-theme="glass-dark"\]\s+\.bf-detail-scrim\s*\{[^}]*backdrop-filter:\s*none/
    )
    assert.match(
      css,
      /html\[data-bf-theme="glass-light"\]\s+\.bf-detail-face--back\s*\{[^}]*backdrop-filter:\s*none/
    )
    assert.match(
      css,
      /html\[data-bf-theme="glass-dark"\]\s+\.bf-detail-face--back\s*\{[^}]*backdrop-filter:\s*none/
    )

    // 5. 360° conic-gradient prism rim + mask-composite: exclude + pointer sheen gated by fine hover
    assert.ok(css.includes('conic-gradient('))
    assert.ok(css.includes('mask-composite: exclude;'))
    assert.ok(css.includes('@media (hover: hover) and (pointer: fine)'))
    assert.ok(css.includes('var(--mx, 50%) var(--my, 50%)'))

    // 6. Chromium edge-only refract strictly scoped to html.bf-chromium-refract .bf-hub-refract
    //    and auto-disabled when any Tier 3 overlay is open (guarantees <= 3 concurrent backdrop-filter layers)
    assert.match(
      css,
      /html\.bf-chromium-refract\[data-bf-theme="glass-light"\]\s+\.bf-hub-refract,\s*html\.bf-chromium-refract\[data-bf-theme="glass-dark"\]\s+\.bf-hub-refract\s*\{[^}]*backdrop-filter:\s*url\(#lg-edge-refract\)/
    )
    assert.match(
      css,
      /html\.bf-chromium-refract\s+\.bf-shell:has\(\.bf-theme-menu,\s*\.bf-search-overlay,\s*\.bf-popover,\s*\.bf-detail-overlay\.is-open\)\s+\.bf-hub-refract\s*\{[^}]*display:\s*none;/
    )

    // 6b. glass-light topbar segmented control uses live .bf-mode-seg / .bf-mode-tab.is-active selectors
    assert.ok(css.includes('html[data-bf-theme="glass-light"] .bf-mode-seg,'))
    assert.ok(css.includes('html[data-bf-theme="glass-light"] .bf-mode-tab.is-active {'))
    assert.equal(css.includes('html[data-bf-theme="glass-light"] .bf-seg,'), false)
    assert.equal(css.includes('html[data-bf-theme="glass-light"] .bf-seg-btn.is-active'), false)

    // 7. Reduced-transparency solid fallbacks (#eef2f7 / #ffffff & #090e1a / #141f35) + fiber prism hidden
    assert.ok(css.includes('background-color: #eef2f7 !important;'))
    assert.ok(css.includes('background-color: #090e1a !important;'))
    assert.ok(css.includes('background: #ffffff !important;'))
    assert.ok(css.includes('background: #141f35 !important;'))
    assert.ok(css.includes('rgba(15, 30, 58, 0.28)'))
    assert.ok(css.includes('rgba(196, 222, 255, 0.4)'))
    assert.ok(css.includes('html[data-bf-theme="glass-light"] .bf-fiber-prism,'))
    assert.ok(css.includes('rgba(252, 254, 255, 0.84)'))
    assert.ok(css.includes('blur(20px) saturate(150%)'))
    assert.ok(css.includes('--bf-seal-error-bg: #9f1239;'))
  })
})
