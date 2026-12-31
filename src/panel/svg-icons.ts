import type { FleetTheme } from '../protocol.ts'
import type { EdgeLayout, EdgeTone } from './squad-graph.ts'

export function svgEl<K extends keyof SVGElementTagNameMap>(tag: K): SVGElementTagNameMap[K] {
  return document.createElementNS('http://www.w3.org/2000/svg', tag)
}

export function createBellSvg(className: string, includeStaticWaves: boolean): SVGSVGElement {
  const svg = svgEl('svg')
  svg.setAttribute('class', className)
  svg.setAttribute('viewBox', '0 0 24 24')
  svg.setAttribute('fill', 'currentColor')
  svg.setAttribute('aria-hidden', 'true')

  const body = svgEl('path')
  body.setAttribute(
    'd',
    'M12 2.5a1.5 1.5 0 0 0-1.5 1.5v.55A6.5 6.5 0 0 0 5.5 11v4.2l-1.35 1.68A1 1 0 0 0 4.93 18.5h14.14a1 1 0 0 0 .78-1.62L18.5 15.2V11a6.5 6.5 0 0 0-5-6.45V4A1.5 1.5 0 0 0 12 2.5zm-2.2 17a2.4 2.4 0 0 0 4.4 0h-4.4z'
  )
  svg.appendChild(body)

  if (includeStaticWaves) {
    const waves = svgEl('g')
    waves.setAttribute('class', 'bf-bell-waves')
    waves.setAttribute('fill', 'none')
    waves.setAttribute('stroke', 'currentColor')
    waves.setAttribute('stroke-width', '2')
    waves.setAttribute('stroke-linecap', 'round')
    const leftArc = svgEl('path')
    leftArc.setAttribute('d', 'M3.2 7.8a8.8 8.8 0 0 0-1.1 4.2')
    const rightArc = svgEl('path')
    rightArc.setAttribute('d', 'M20.8 7.8a8.8 8.8 0 0 1 1.1 4.2')
    waves.appendChild(leftArc)
    waves.appendChild(rightArc)
    svg.appendChild(waves)
  }
  return svg
}

/**
 * Precision 6-tooth gear icon (12x12px in seals and worker cards).
 * Pure symmetric silhouette for smooth constant rotation (transform only).
 */
export function createGearSvg(className: string): SVGSVGElement {
  const svg = svgEl('svg')
  svg.setAttribute('class', className)
  svg.setAttribute('viewBox', '0 0 24 24')
  svg.setAttribute('fill', 'currentColor')
  svg.setAttribute('aria-hidden', 'true')

  const gear = svgEl('path')
  gear.setAttribute('fill-rule', 'evenodd')
  gear.setAttribute('clip-rule', 'evenodd')
  gear.setAttribute(
    'd',
    'M10.35 2.4h3.3l.52 2.42a7.5 7.5 0 0 1 1.78 1.03l2.36-.76 1.65 2.86-1.84 1.66a7.6 7.6 0 0 1 0 2.06l1.84 1.66-1.65 2.86-2.36-.76a7.5 7.5 0 0 1-1.78 1.03l-.52 2.42h-3.3l-.52-2.42a7.5 7.5 0 0 1-1.78-1.03l-2.36.76-1.65-2.86 1.84-1.66a7.6 7.6 0 0 1 0-2.06L4.04 7.95l1.65-2.86 2.36.76a7.5 7.5 0 0 1 1.78-1.03L10.35 2.4ZM12 8.75a3.25 3.25 0 1 0 0 6.5 3.25 3.25 0 0 0 0-6.5Z'
  )
  svg.appendChild(gear)
  return svg
}

/**
 * Geometric hourglass icon with optional breathing broken arc ring for Agent Waiting seal.
 */
export function createHourglassSvg(className: string, includeBrokenArc: boolean): SVGSVGElement {
  const svg = svgEl('svg')
  svg.setAttribute('class', className)
  svg.setAttribute('viewBox', '0 0 24 24')
  svg.setAttribute('fill', 'none')
  svg.setAttribute('stroke', 'currentColor')
  svg.setAttribute('stroke-width', '2')
  svg.setAttribute('stroke-linecap', 'round')
  svg.setAttribute('stroke-linejoin', 'round')
  svg.setAttribute('aria-hidden', 'true')

  if (includeBrokenArc) {
    const arc = svgEl('circle')
    arc.setAttribute('class', 'bf-wait-arc')
    arc.setAttribute('cx', '12')
    arc.setAttribute('cy', '12')
    arc.setAttribute('r', '10.4')
    arc.setAttribute('stroke-width', '1.4')
    arc.setAttribute('stroke-dasharray', '14 8 10 8')
    svg.appendChild(arc)
  }

  const body = svgEl('g')
  body.setAttribute('class', 'bf-hourglass-body')

  const frame = svgEl('path')
  frame.setAttribute('d', 'M7.5 5.2h9M7.5 18.8h9M8.5 5.2v2.4c0 1.8 1.7 3.2 3.5 4.4 1.8 1.2 3.5 2.6 3.5 4.4v2.4M15.5 5.2v2.4c0 1.8-1.7 3.2-3.5 4.4-1.8 1.2-3.5 2.6-3.5 4.4v2.4')
  body.appendChild(frame)

  const sand = svgEl('path')
  sand.setAttribute('d', 'M10.1 17.3h3.8L12 14.8l-1.9 2.5z')
  sand.setAttribute('fill', 'currentColor')
  sand.setAttribute('stroke', 'none')
  body.appendChild(sand)

  svg.appendChild(body)
  return svg
}

export function createCheckSvg(className: string, animatePath: boolean): SVGSVGElement {
  const svg = svgEl('svg')
  svg.setAttribute('class', className)
  svg.setAttribute('viewBox', '0 0 24 24')
  svg.setAttribute('fill', 'none')
  svg.setAttribute('stroke', 'currentColor')
  svg.setAttribute('stroke-width', '2.8')
  svg.setAttribute('stroke-linecap', 'round')
  svg.setAttribute('stroke-linejoin', 'round')
  svg.setAttribute('aria-hidden', 'true')

  const path = svgEl('path')
  path.setAttribute('d', 'M5 13l4.2 4.2L19 7.5')
  if (animatePath) path.setAttribute('class', 'bf-check-path')
  svg.appendChild(path)
  return svg
}

/**
 * Flat blueprint plan icon (inset 18x18 rounded square on Planned cards, 0 glow, 0 motion).
 */
export function createPlannedSvg(className: string): SVGSVGElement {
  const svg = svgEl('svg')
  svg.setAttribute('class', className)
  svg.setAttribute('viewBox', '0 0 24 24')
  svg.setAttribute('fill', 'none')
  svg.setAttribute('stroke', 'currentColor')
  svg.setAttribute('stroke-width', '2.1')
  svg.setAttribute('stroke-linecap', 'round')
  svg.setAttribute('stroke-linejoin', 'round')
  svg.setAttribute('aria-hidden', 'true')

  const lines = svgEl('path')
  lines.setAttribute('d', 'M8 7h10M8 12h10M8 17h6M4.5 7h.01M4.5 12h.01M4.5 17h.01')
  svg.appendChild(lines)
  return svg
}

/**
 * Static exclamation icon for Failed / Error state (strictly zero blinking).
 */
export function createErrorSvg(className: string): SVGSVGElement {
  const svg = svgEl('svg')
  svg.setAttribute('class', className)
  svg.setAttribute('viewBox', '0 0 24 24')
  svg.setAttribute('fill', 'none')
  svg.setAttribute('stroke', 'currentColor')
  svg.setAttribute('stroke-width', '2.4')
  svg.setAttribute('stroke-linecap', 'round')
  svg.setAttribute('stroke-linejoin', 'round')
  svg.setAttribute('aria-hidden', 'true')

  const stem = svgEl('path')
  stem.setAttribute('class', 'bf-error-bang')
  stem.setAttribute('d', 'M12 6.5v6.5')
  const dot = svgEl('circle')
  dot.setAttribute('class', 'bf-error-bang')
  dot.setAttribute('cx', '12')
  dot.setAttribute('cy', '17.2')
  dot.setAttribute('r', '1.15')
  dot.setAttribute('fill', 'currentColor')
  dot.setAttribute('stroke', 'none')
  const cross = svgEl('path')
  cross.setAttribute('class', 'bf-error-cross')
  cross.setAttribute('d', 'M8 8l8 8M16 8l-8 8')
  svg.appendChild(stem)
  svg.appendChild(dot)
  svg.appendChild(cross)
  return svg
}

/**
 * 14x14 semantic theme switcher icon (zero caret):
 * - follow: sun / half-moon split contrast circle
 * - glass-light: bright faceted crystal prism with top-right specular glint
 * - glass-dark: deep faceted sapphire prism with shaded right half
 * - terminal: >_ prompt frame
 * - cvd: high-contrast eye + pupil badge
 */
export function createThemeIconSvg(theme: FleetTheme, className: string): SVGSVGElement {
  const svg = svgEl('svg')
  svg.setAttribute('class', className)
  svg.setAttribute('width', '14')
  svg.setAttribute('height', '14')
  svg.setAttribute('viewBox', '0 0 24 24')
  svg.setAttribute('fill', 'none')
  svg.setAttribute('stroke', 'currentColor')
  svg.setAttribute('stroke-width', '2')
  svg.setAttribute('stroke-linecap', 'round')
  svg.setAttribute('stroke-linejoin', 'round')
  svg.setAttribute('aria-hidden', 'true')

  if (theme === 'glass-light') {
    const outer = svgEl('path')
    outer.setAttribute('d', 'M12 2.5L21 12l-9 9.5L3 12 12 2.5Z')
    const facet = svgEl('path')
    facet.setAttribute('d', 'M12 2.5L15.5 12 12 21.5M3 12h18')
    facet.setAttribute('stroke-width', '1.4')
    const glint = svgEl('circle')
    glint.setAttribute('cx', '18.5')
    glint.setAttribute('cy', '5.5')
    glint.setAttribute('r', '1.6')
    glint.setAttribute('fill', 'currentColor')
    glint.setAttribute('stroke', 'none')
    svg.appendChild(outer)
    svg.appendChild(facet)
    svg.appendChild(glint)
    return svg
  }

  if (theme === 'glass-dark') {
    const outer = svgEl('path')
    outer.setAttribute('d', 'M12 2.5L21 12l-9 9.5L3 12 12 2.5Z')
    const shade = svgEl('path')
    shade.setAttribute('d', 'M12 2.5L21 12l-9 9.5L15.5 12 12 2.5Z')
    shade.setAttribute('fill', 'currentColor')
    shade.setAttribute('fill-opacity', '0.32')
    shade.setAttribute('stroke', 'none')
    const facet = svgEl('path')
    facet.setAttribute('d', 'M12 2.5L15.5 12 12 21.5M3 12h18')
    facet.setAttribute('stroke-width', '1.4')
    svg.appendChild(shade)
    svg.appendChild(outer)
    svg.appendChild(facet)
    return svg
  }

  if (theme === 'terminal') {
    const box = svgEl('rect')
    box.setAttribute('x', '3')
    box.setAttribute('y', '4')
    box.setAttribute('width', '18')
    box.setAttribute('height', '16')
    box.setAttribute('rx', '2.5')
    const prompt = svgEl('path')
    prompt.setAttribute('d', 'M7.5 9.5l3 2.5-3 2.5M12.5 15h4')
    svg.appendChild(box)
    svg.appendChild(prompt)
    return svg
  }

  if (theme === 'cvd') {
    const eye = svgEl('path')
    eye.setAttribute('d', 'M2.5 12s3.5-6.5 9.5-6.5 9.5 6.5 9.5 6.5-3.5 6.5-9.5 6.5S2.5 12 2.5 12Z')
    const pupil = svgEl('circle')
    pupil.setAttribute('cx', '12')
    pupil.setAttribute('cy', '12')
    pupil.setAttribute('r', '3')
    pupil.setAttribute('fill', 'currentColor')
    svg.appendChild(eye)
    svg.appendChild(pupil)
    return svg
  }

  // follow: split sun / half-moon contrast disc
  const ring = svgEl('circle')
  ring.setAttribute('cx', '12')
  ring.setAttribute('cy', '12')
  ring.setAttribute('r', '8.5')
  const half = svgEl('path')
  half.setAttribute('d', 'M12 3.5a8.5 8.5 0 0 1 0 17V3.5Z')
  half.setAttribute('fill', 'currentColor')
  half.setAttribute('stroke', 'none')
  svg.appendChild(ring)
  svg.appendChild(half)
  return svg
}

/**
 * Chromium progressive-enhancement edge-only refraction filter (<filter id="lg-edge-refract">).
 * Uses a neutral #808080 central pill mask inside the displacement map so the central text zone
 * has 0px displacement while only the outer rim refracts (scale="6"), with no SVG blur primitives.
 */
const LG_EDGE_DISPLACEMENT_MAP_URI =
  'data:image/svg+xml,' +
  encodeURIComponent(
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 200 48" preserveAspectRatio="none">' +
      '<defs>' +
      '<linearGradient id="rx" x1="0" y1="0" x2="1" y2="0">' +
      '<stop offset="0%" stop-color="#c88080"/>' +
      '<stop offset="12%" stop-color="#808080"/>' +
      '<stop offset="88%" stop-color="#808080"/>' +
      '<stop offset="100%" stop-color="#388080"/>' +
      '</linearGradient>' +
      '<linearGradient id="gy" x1="0" y1="0" x2="0" y2="1">' +
      '<stop offset="0%" stop-color="#80c880"/>' +
      '<stop offset="22%" stop-color="#808080"/>' +
      '<stop offset="78%" stop-color="#808080"/>' +
      '<stop offset="100%" stop-color="#803880"/>' +
      '</linearGradient>' +
      '</defs>' +
      '<rect width="200" height="48" fill="url(#rx)"/>' +
      '<rect width="200" height="48" fill="url(#gy)" opacity="0.5"/>' +
      '<rect x="14" y="8" width="172" height="32" rx="16" fill="#808080"/>' +
      '</svg>'
  )

export function createLiquidGlassDefsSvg(): SVGSVGElement {
  const svg = svgEl('svg')
  svg.setAttribute('class', 'bf-lg-defs')
  svg.setAttribute('width', '0')
  svg.setAttribute('height', '0')
  svg.setAttribute('aria-hidden', 'true')
  svg.setAttribute('focusable', 'false')

  const defs = svgEl('defs')
  const filter = svgEl('filter')
  filter.setAttribute('id', 'lg-edge-refract')
  filter.setAttribute('x', '0%')
  filter.setAttribute('y', '0%')
  filter.setAttribute('width', '100%')
  filter.setAttribute('height', '100%')
  filter.setAttribute('color-interpolation-filters', 'sRGB')

  const feImg = svgEl('feImage')
  feImg.setAttribute('href', LG_EDGE_DISPLACEMENT_MAP_URI)
  feImg.setAttribute('preserveAspectRatio', 'none')
  feImg.setAttribute('result', 'edgeMap')

  const feDisp = svgEl('feDisplacementMap')
  feDisp.setAttribute('in', 'SourceGraphic')
  feDisp.setAttribute('in2', 'edgeMap')
  feDisp.setAttribute('scale', '6')
  feDisp.setAttribute('xChannelSelector', 'R')
  feDisp.setAttribute('yChannelSelector', 'G')

  filter.appendChild(feImg)
  filter.appendChild(feDisp)
  defs.appendChild(filter)
  svg.appendChild(defs)
  return svg
}

/**
 * Quick-chat corner badge icon: crisp speech bubble + north-east arrow (13x13px).
 */
export function createQuickChatSvg(className: string): SVGSVGElement {
  const svg = svgEl('svg')
  svg.setAttribute('class', className)
  svg.setAttribute('viewBox', '0 0 24 24')
  svg.setAttribute('fill', 'none')
  svg.setAttribute('stroke', 'currentColor')
  svg.setAttribute('stroke-width', '2.1')
  svg.setAttribute('stroke-linecap', 'round')
  svg.setAttribute('stroke-linejoin', 'round')
  svg.setAttribute('aria-hidden', 'true')

  const bubble = svgEl('path')
  bubble.setAttribute(
    'd',
    'M19 12.5a6.5 6.5 0 0 1-6.5 6.5H7.2L4 21v-4.2A6.5 6.5 0 0 1 11.5 5'
  )
  const arrow = svgEl('path')
  arrow.setAttribute('d', 'M14.5 4.5H20V10M20 4.5l-6.2 6.2')
  svg.appendChild(bubble)
  svg.appendChild(arrow)
  return svg
}

/**
 * Flip-back icon (↺) for the 3D detail card header.
 */
export function createFlipBackSvg(className: string): SVGSVGElement {
  const svg = svgEl('svg')
  svg.setAttribute('class', className)
  svg.setAttribute('viewBox', '0 0 24 24')
  svg.setAttribute('fill', 'none')
  svg.setAttribute('stroke', 'currentColor')
  svg.setAttribute('stroke-width', '2.2')
  svg.setAttribute('stroke-linecap', 'round')
  svg.setAttribute('stroke-linejoin', 'round')
  svg.setAttribute('aria-hidden', 'true')

  const head = svgEl('path')
  head.setAttribute('d', 'M9 14L4 9l5-5')
  const arc = svgEl('path')
  arc.setAttribute('d', 'M4 9h10.5a5.5 5.5 0 1 1 0 11H11')
  svg.appendChild(head)
  svg.appendChild(arc)
  return svg
}

/**
 * Monochrome currentColor lock icon for group-locked Bot cards in Organize Mode.
 */
export function createLockSvg(className: string): SVGSVGElement {
  const svg = svgEl('svg')
  svg.setAttribute('class', className)
  svg.setAttribute('width', '12')
  svg.setAttribute('height', '12')
  svg.setAttribute('viewBox', '0 0 24 24')
  svg.setAttribute('fill', 'none')
  svg.setAttribute('stroke', 'currentColor')
  svg.setAttribute('stroke-width', '2.1')
  svg.setAttribute('stroke-linecap', 'round')
  svg.setAttribute('stroke-linejoin', 'round')
  svg.setAttribute('aria-hidden', 'true')

  const body = svgEl('rect')
  body.setAttribute('x', '5')
  body.setAttribute('y', '11')
  body.setAttribute('width', '14')
  body.setAttribute('height', '10')
  body.setAttribute('rx', '2')
  const shackle = svgEl('path')
  shackle.setAttribute('d', 'M8 11V7a4 4 0 0 1 8 0v4')
  svg.appendChild(body)
  svg.appendChild(shackle)
  return svg
}

/**
 * Monochrome currentColor unlock icon for Bot menu actions.
 */
export function createUnlockSvg(className: string): SVGSVGElement {
  const svg = svgEl('svg')
  svg.setAttribute('class', className)
  svg.setAttribute('width', '13')
  svg.setAttribute('height', '13')
  svg.setAttribute('viewBox', '0 0 24 24')
  svg.setAttribute('fill', 'none')
  svg.setAttribute('stroke', 'currentColor')
  svg.setAttribute('stroke-width', '2')
  svg.setAttribute('stroke-linecap', 'round')
  svg.setAttribute('stroke-linejoin', 'round')
  svg.setAttribute('aria-hidden', 'true')

  const body = svgEl('rect')
  body.setAttribute('x', '5')
  body.setAttribute('y', '11')
  body.setAttribute('width', '14')
  body.setAttribute('height', '10')
  body.setAttribute('rx', '2')
  const shackle = svgEl('path')
  shackle.setAttribute('d', 'M8 11V7a4 4 0 0 1 7.6-1.7')
  svg.appendChild(body)
  svg.appendChild(shackle)
  return svg
}

/**
 * Monochrome currentColor pencil icon for group rename action.
 */
export function createPencilSvg(className: string): SVGSVGElement {
  const svg = svgEl('svg')
  svg.setAttribute('class', className)
  svg.setAttribute('width', '13')
  svg.setAttribute('height', '13')
  svg.setAttribute('viewBox', '0 0 24 24')
  svg.setAttribute('fill', 'none')
  svg.setAttribute('stroke', 'currentColor')
  svg.setAttribute('stroke-width', '2')
  svg.setAttribute('stroke-linecap', 'round')
  svg.setAttribute('stroke-linejoin', 'round')
  svg.setAttribute('aria-hidden', 'true')

  const pen = svgEl('path')
  pen.setAttribute('d', 'M16.5 3.5a2.12 2.12 0 0 1 3 3L7 19l-4 1 1-4Z')
  svg.appendChild(pen)
  return svg
}

/**
 * Monochrome currentColor trash icon for group delete action.
 */
export function createTrashSvg(className: string): SVGSVGElement {
  const svg = svgEl('svg')
  svg.setAttribute('class', className)
  svg.setAttribute('width', '13')
  svg.setAttribute('height', '13')
  svg.setAttribute('viewBox', '0 0 24 24')
  svg.setAttribute('fill', 'none')
  svg.setAttribute('stroke', 'currentColor')
  svg.setAttribute('stroke-width', '2')
  svg.setAttribute('stroke-linecap', 'round')
  svg.setAttribute('stroke-linejoin', 'round')
  svg.setAttribute('aria-hidden', 'true')

  const lid = svgEl('path')
  lid.setAttribute('d', 'M3 6h18M8 6V4h8v2')
  const can = svgEl('path')
  can.setAttribute('d', 'M6 6l1 14a1.5 1.5 0 0 0 1.5 1.5h7A1.5 1.5 0 0 0 17 20l1-14')
  const lines = svgEl('path')
  lines.setAttribute('d', 'M10 11v6M14 11v6')
  svg.appendChild(lid)
  svg.appendChild(can)
  svg.appendChild(lines)
  return svg
}

/**
 * Crisp 11x11 disclosure chevron SVG (points up by default; rotates via CSS when tray is open).
 */
export function createChevronUpSvg(className: string): SVGSVGElement {
  const svg = svgEl('svg')
  svg.setAttribute('class', className)
  svg.setAttribute('width', '11')
  svg.setAttribute('height', '11')
  svg.setAttribute('viewBox', '0 0 16 16')
  svg.setAttribute('fill', 'none')
  svg.setAttribute('stroke', 'currentColor')
  svg.setAttribute('stroke-width', '1.85')
  svg.setAttribute('stroke-linecap', 'round')
  svg.setAttribute('stroke-linejoin', 'round')
  svg.setAttribute('aria-hidden', 'true')

  const path = svgEl('path')
  path.setAttribute('d', 'M3.5 10.25 8 5.75l4.5 4.5')
  svg.appendChild(path)
  return svg
}

/**
 * Stacked windows icon (❐): front solid frame + offset rear window frame.
 * Used for card/standby window drawer trigger, drawer Chats tab, and tray detail entry.
 */
export function createWindowsStackSvg(className: string): SVGSVGElement {
  const svg = svgEl('svg')
  svg.setAttribute('class', className)
  svg.setAttribute('viewBox', '0 0 24 24')
  svg.setAttribute('fill', 'none')
  svg.setAttribute('stroke', 'currentColor')
  svg.setAttribute('stroke-width', '1.95')
  svg.setAttribute('stroke-linecap', 'round')
  svg.setAttribute('stroke-linejoin', 'round')
  svg.setAttribute('aria-hidden', 'true')

  const front = svgEl('rect')
  front.setAttribute('x', '4')
  front.setAttribute('y', '8')
  front.setAttribute('width', '12.5')
  front.setAttribute('height', '11.5')
  front.setAttribute('rx', '2.2')
  const back = svgEl('path')
  back.setAttribute('d', 'M8.5 8V6.2A2.2 2.2 0 0 1 10.7 4h7.1A2.2 2.2 0 0 1 20 6.2v7.6a2.2 2.2 0 0 1-2.2 2.2H16.5')
  svg.appendChild(back)
  svg.appendChild(front)
  return svg
}

/**
 * Rounded warning triangle + exclamation mark (⚠) strictly for Error filter & Error status.
 * Distinct silhouette from BellSvg so CVD users separate Error vs Needs-You without color.
 */
export function createAlertTriangleSvg(className: string): SVGSVGElement {
  const svg = svgEl('svg')
  svg.setAttribute('class', className)
  svg.setAttribute('viewBox', '0 0 24 24')
  svg.setAttribute('fill', 'none')
  svg.setAttribute('stroke', 'currentColor')
  svg.setAttribute('stroke-width', '2')
  svg.setAttribute('stroke-linecap', 'round')
  svg.setAttribute('stroke-linejoin', 'round')
  svg.setAttribute('aria-hidden', 'true')

  const tri = svgEl('path')
  tri.setAttribute(
    'd',
    'M10.35 4.2a1.9 1.9 0 0 1 3.3 0l7.15 12.4A1.9 1.9 0 0 1 19.15 19.5H4.85a1.9 1.9 0 0 1-1.65-2.9l7.15-12.4Z'
  )
  const stem = svgEl('path')
  stem.setAttribute('d', 'M12 9.4v4.3')
  const dot = svgEl('circle')
  dot.setAttribute('cx', '12')
  dot.setAttribute('cy', '16.5')
  dot.setAttribute('r', '1')
  dot.setAttribute('fill', 'currentColor')
  dot.setAttribute('stroke', 'none')
  svg.appendChild(tri)
  svg.appendChild(stem)
  svg.appendChild(dot)
  return svg
}

/**
 * Rounded right-turn reply/assist arrow (↳) for Inbound cross-Bot collaboration rows.
 */
export function createReplyAssistSvg(className: string): SVGSVGElement {
  const svg = svgEl('svg')
  svg.setAttribute('class', className)
  svg.setAttribute('viewBox', '0 0 24 24')
  svg.setAttribute('fill', 'none')
  svg.setAttribute('stroke', 'currentColor')
  svg.setAttribute('stroke-width', '2.1')
  svg.setAttribute('stroke-linecap', 'round')
  svg.setAttribute('stroke-linejoin', 'round')
  svg.setAttribute('aria-hidden', 'true')

  const elbow = svgEl('path')
  elbow.setAttribute('d', 'M6 4.5v7.3A3.2 3.2 0 0 0 9.2 15H19')
  const head = svgEl('path')
  head.setAttribute('d', 'M14.8 10.8 19.2 15l-4.4 4.2')
  svg.appendChild(elbow)
  svg.appendChild(head)
  return svg
}

/**
 * Minimalist house-frame icon (⌂) for Home Chat row and drawer Main Chat CTA.
 */
export function createHomeChatSvg(className: string): SVGSVGElement {
  const svg = svgEl('svg')
  svg.setAttribute('class', className)
  svg.setAttribute('viewBox', '0 0 24 24')
  svg.setAttribute('fill', 'none')
  svg.setAttribute('stroke', 'currentColor')
  svg.setAttribute('stroke-width', '2')
  svg.setAttribute('stroke-linecap', 'round')
  svg.setAttribute('stroke-linejoin', 'round')
  svg.setAttribute('aria-hidden', 'true')

  const roof = svgEl('path')
  roof.setAttribute('d', 'M3.5 11.2 12 4.2l8.5 7')
  const walls = svgEl('path')
  walls.setAttribute('d', 'M6.2 9.5v9.2a1.3 1.3 0 0 0 1.3 1.3h9a1.3 1.3 0 0 0 1.3-1.3V9.5')
  const door = svgEl('path')
  door.setAttribute('d', 'M10 20v-5.2a1 1 0 0 1 1-1h2a1 1 0 0 1 1 1V20')
  svg.appendChild(roof)
  svg.appendChild(walls)
  svg.appendChild(door)
  return svg
}

/**
 * Broom cleanup icon for batch-closing idle chat windows in the drawer toolbar.
 */
export function createBroomCleanSvg(className: string): SVGSVGElement {
  const svg = svgEl('svg')
  svg.setAttribute('class', className)
  svg.setAttribute('viewBox', '0 0 24 24')
  svg.setAttribute('fill', 'none')
  svg.setAttribute('stroke', 'currentColor')
  svg.setAttribute('stroke-width', '1.95')
  svg.setAttribute('stroke-linecap', 'round')
  svg.setAttribute('stroke-linejoin', 'round')
  svg.setAttribute('aria-hidden', 'true')

  const handle = svgEl('path')
  handle.setAttribute('d', 'M18.8 3.6 11.4 11')
  const collar = svgEl('path')
  collar.setAttribute('d', 'M9.3 9.3 14.7 14.7')
  const bristles = svgEl('path')
  bristles.setAttribute(
    'd',
    'M9.8 9.8 4.4 13.8a1.4 1.4 0 0 0-.2 2.1l3.9 3.9a1.4 1.4 0 0 0 2.1-.2l4-5.4'
  )
  const sweep = svgEl('path')
  sweep.setAttribute('d', 'M6.4 17.6 9 15')
  svg.appendChild(handle)
  svg.appendChild(collar)
  svg.appendChild(bristles)
  svg.appendChild(sweep)
  return svg
}

/**
 * Double checkmark icon (✓✓) for Mark All Read in the Recent Completions tray.
 */
export function createCheckDoubleSvg(className: string): SVGSVGElement {
  const svg = svgEl('svg')
  svg.setAttribute('class', className)
  svg.setAttribute('viewBox', '0 0 24 24')
  svg.setAttribute('fill', 'none')
  svg.setAttribute('stroke', 'currentColor')
  svg.setAttribute('stroke-width', '2.1')
  svg.setAttribute('stroke-linecap', 'round')
  svg.setAttribute('stroke-linejoin', 'round')
  svg.setAttribute('aria-hidden', 'true')

  const first = svgEl('path')
  first.setAttribute('d', 'M2.8 12.8 7 17l7.5-8.5')
  const second = svgEl('path')
  second.setAttribute('d', 'M10.5 17 12 18.5 21.2 8.5')
  svg.appendChild(first)
  svg.appendChild(second)
  return svg
}

/**
 * Standby pause-bars icon (⏸) for standby section divider and all-standby topbar indicator.
 * Uses crisp solid rounded vertical bars so 11px rendering never looks like "00".
 */
export function createStandbyIconSvg(className: string): SVGSVGElement {
  const svg = svgEl('svg')
  svg.setAttribute('class', className)
  svg.setAttribute('viewBox', '0 0 24 24')
  svg.setAttribute('fill', 'currentColor')
  svg.setAttribute('stroke', 'none')
  svg.setAttribute('aria-hidden', 'true')

  const leftBar = svgEl('rect')
  leftBar.setAttribute('x', '6.5')
  leftBar.setAttribute('y', '4.5')
  leftBar.setAttribute('width', '3.6')
  leftBar.setAttribute('height', '15')
  leftBar.setAttribute('rx', '1.4')
  const rightBar = svgEl('rect')
  rightBar.setAttribute('x', '13.9')
  rightBar.setAttribute('y', '4.5')
  rightBar.setAttribute('width', '3.6')
  rightBar.setAttribute('height', '15')
  rightBar.setAttribute('rx', '1.4')
  svg.appendChild(leftBar)
  svg.appendChild(rightBar)
  return svg
}

/**
 * Low-key info circle icon (ⓘ) beside drawer Bot name carrying role summary tooltip.
 */
export function createInfoCircleSvg(className: string): SVGSVGElement {
  const svg = svgEl('svg')
  svg.setAttribute('class', className)
  svg.setAttribute('viewBox', '0 0 24 24')
  svg.setAttribute('fill', 'none')
  svg.setAttribute('stroke', 'currentColor')
  svg.setAttribute('stroke-width', '1.95')
  svg.setAttribute('stroke-linecap', 'round')
  svg.setAttribute('stroke-linejoin', 'round')
  svg.setAttribute('aria-hidden', 'true')

  const circle = svgEl('circle')
  circle.setAttribute('cx', '12')
  circle.setAttribute('cy', '12')
  circle.setAttribute('r', '9')
  const stem = svgEl('path')
  stem.setAttribute('d', 'M12 11.2v5')
  const dot = svgEl('circle')
  dot.setAttribute('cx', '12')
  dot.setAttribute('cy', '8')
  dot.setAttribute('r', '1')
  dot.setAttribute('fill', 'currentColor')
  dot.setAttribute('stroke', 'none')
  svg.appendChild(circle)
  svg.appendChild(stem)
  svg.appendChild(dot)
  return svg
}

/**
 * Minimalist speech bubble icon for idle non-home chats in the drawer Chats tab.
 */
export function createChatBubbleSvg(className: string): SVGSVGElement {
  const svg = svgEl('svg')
  svg.setAttribute('class', className)
  svg.setAttribute('viewBox', '0 0 24 24')
  svg.setAttribute('fill', 'none')
  svg.setAttribute('stroke', 'currentColor')
  svg.setAttribute('stroke-width', '1.95')
  svg.setAttribute('stroke-linecap', 'round')
  svg.setAttribute('stroke-linejoin', 'round')
  svg.setAttribute('aria-hidden', 'true')

  const bubble = svgEl('path')
  bubble.setAttribute(
    'd',
    'M5 6.5A2.5 2.5 0 0 1 7.5 4h9A2.5 2.5 0 0 1 19 6.5v7a2.5 2.5 0 0 1-2.5 2.5H10l-4.2 3.2A.5.5 0 0 1 5 18.8V6.5Z'
  )
  svg.appendChild(bubble)
  return svg
}

/**
 * History counter-clockwise arrow icon (↺) for collapsed closed-chats disclosure.
 */
export function createHistoryUndoSvg(className: string): SVGSVGElement {
  const svg = svgEl('svg')
  svg.setAttribute('class', className)
  svg.setAttribute('viewBox', '0 0 24 24')
  svg.setAttribute('fill', 'none')
  svg.setAttribute('stroke', 'currentColor')
  svg.setAttribute('stroke-width', '2')
  svg.setAttribute('stroke-linecap', 'round')
  svg.setAttribute('stroke-linejoin', 'round')
  svg.setAttribute('aria-hidden', 'true')

  const head = svgEl('path')
  head.setAttribute('d', 'M4.5 5.5v4.8h4.8')
  const arc = svgEl('path')
  arc.setAttribute('d', 'M5.2 10.3A7.5 7.5 0 1 1 6.7 17.2')
  svg.appendChild(head)
  svg.appendChild(arc)
  return svg
}

/**
 * Minimalist 4-tile grid icon for Organize Groups inside the ⋯ More menu.
 */
export function createOrganizeGridSvg(className: string): SVGSVGElement {
  const svg = svgEl('svg')
  svg.setAttribute('class', className)
  svg.setAttribute('viewBox', '0 0 24 24')
  svg.setAttribute('fill', 'none')
  svg.setAttribute('stroke', 'currentColor')
  svg.setAttribute('stroke-width', '1.95')
  svg.setAttribute('stroke-linecap', 'round')
  svg.setAttribute('stroke-linejoin', 'round')
  svg.setAttribute('aria-hidden', 'true')

  for (const [x, y] of [
    ['4', '4'],
    ['13.5', '4'],
    ['4', '13.5'],
    ['13.5', '13.5']
  ]) {
    const r = svgEl('rect')
    r.setAttribute('x', x)
    r.setAttribute('y', y)
    r.setAttribute('width', '6.5')
    r.setAttribute('height', '6.5')
    r.setAttribute('rx', '1.5')
    svg.appendChild(r)
  }
  return svg
}

/**
 * Item 1006 PR-A: Crisp 14x14 Command Deck view icon (stacked horizontal cards).
 */
export function createDeckViewSvg(className: string): SVGSVGElement {
  const svg = svgEl('svg')
  svg.setAttribute('class', className)
  svg.setAttribute('width', '14')
  svg.setAttribute('height', '14')
  svg.setAttribute('viewBox', '0 0 16 16')
  svg.setAttribute('fill', 'none')
  svg.setAttribute('stroke', 'currentColor')
  svg.setAttribute('stroke-width', '1.5')
  svg.setAttribute('stroke-linecap', 'round')
  svg.setAttribute('stroke-linejoin', 'round')
  svg.setAttribute('aria-hidden', 'true')

  const top = svgEl('rect')
  top.setAttribute('x', '1.75')
  top.setAttribute('y', '2.25')
  top.setAttribute('width', '12.5')
  top.setAttribute('height', '4.5')
  top.setAttribute('rx', '1.3')

  const bottom = svgEl('rect')
  bottom.setAttribute('x', '1.75')
  bottom.setAttribute('y', '9.25')
  bottom.setAttribute('width', '12.5')
  bottom.setAttribute('height', '4.5')
  bottom.setAttribute('rx', '1.3')

  svg.appendChild(top)
  svg.appendChild(bottom)
  return svg
}

/**
 * Item 1006 PR-A: Crisp 14x14 Office floorplan view icon (2x2 glass office rooms + corridor).
 */
export function createOfficeViewSvg(className: string): SVGSVGElement {
  const svg = svgEl('svg')
  svg.setAttribute('class', className)
  svg.setAttribute('width', '14')
  svg.setAttribute('height', '14')
  svg.setAttribute('viewBox', '0 0 16 16')
  svg.setAttribute('fill', 'none')
  svg.setAttribute('stroke', 'currentColor')
  svg.setAttribute('stroke-width', '1.45')
  svg.setAttribute('stroke-linecap', 'round')
  svg.setAttribute('stroke-linejoin', 'round')
  svg.setAttribute('aria-hidden', 'true')

  for (const [x, y] of [
    ['1.75', '1.75'],
    ['9.25', '1.75'],
    ['1.75', '9.25'],
    ['9.25', '9.25']
  ]) {
    const room = svgEl('rect')
    room.setAttribute('x', x)
    room.setAttribute('y', y)
    room.setAttribute('width', '5')
    room.setAttribute('height', '5')
    room.setAttribute('rx', '1.2')
    svg.appendChild(room)
  }
  return svg
}

/**
 * Item 1006 PR-B: Crisp 14x14 3D Rocket Launch Gantry view icon (gantry tower + rocket silhouette).
 */
export function createGantryViewSvg(className: string): SVGSVGElement {
  const svg = svgEl('svg')
  svg.setAttribute('class', className)
  svg.setAttribute('width', '14')
  svg.setAttribute('height', '14')
  svg.setAttribute('viewBox', '0 0 16 16')
  svg.setAttribute('fill', 'none')
  svg.setAttribute('stroke', 'currentColor')
  svg.setAttribute('stroke-width', '1.4')
  svg.setAttribute('stroke-linecap', 'round')
  svg.setAttribute('stroke-linejoin', 'round')
  svg.setAttribute('aria-hidden', 'true')

  // Left launch gantry mast + umbilical arm
  const mast = svgEl('path')
  mast.setAttribute('d', 'M3.2 14V2.6M3.2 4.6H6.8M3.2 8.2H6.4')
  svg.appendChild(mast)

  // Right vertical rocket body + nosecone
  const body = svgEl('path')
  body.setAttribute('d', 'M10.2 1.8C11.7 3.3 12.4 5.2 12.4 7.5V11.8H8V7.5C8 5.2 8.7 3.3 10.2 1.8Z')
  svg.appendChild(body)

  // Left/right fins + pad base line
  const fins = svgEl('path')
  fins.setAttribute('d', 'M8 10.2L6.6 12.2M12.4 10.2L13.8 12.2M1.8 14H14.2')
  svg.appendChild(fins)

  return svg
}

/**
 * Item 1046 PR-B: Crisp 14x14 Bot Task Kanban view icon (3 vertical board columns).
 */
export function createKanbanViewSvg(className: string): SVGSVGElement {
  const svg = svgEl('svg')
  svg.setAttribute('class', className)
  svg.setAttribute('width', '14')
  svg.setAttribute('height', '14')
  svg.setAttribute('viewBox', '0 0 16 16')
  svg.setAttribute('fill', 'none')
  svg.setAttribute('stroke', 'currentColor')
  svg.setAttribute('stroke-width', '1.45')
  svg.setAttribute('stroke-linecap', 'round')
  svg.setAttribute('stroke-linejoin', 'round')
  svg.setAttribute('aria-hidden', 'true')

  const col1 = svgEl('rect')
  col1.setAttribute('x', '1.75')
  col1.setAttribute('y', '2.25')
  col1.setAttribute('width', '3.2')
  col1.setAttribute('height', '8.2')
  col1.setAttribute('rx', '0.9')

  const col2 = svgEl('rect')
  col2.setAttribute('x', '6.4')
  col2.setAttribute('y', '2.25')
  col2.setAttribute('width', '3.2')
  col2.setAttribute('height', '11.5')
  col2.setAttribute('rx', '0.9')

  const col3 = svgEl('rect')
  col3.setAttribute('x', '11.05')
  col3.setAttribute('y', '2.25')
  col3.setAttribute('width', '3.2')
  col3.setAttribute('height', '6.2')
  col3.setAttribute('rx', '0.9')

  svg.appendChild(col1)
  svg.appendChild(col2)
  svg.appendChild(col3)
  return svg
}

/**
 * Item 1174: Crisp 14x14 State Machine view icon (3 circular nodes + 2 directional links).
 */
export function createStateMachineViewSvg(className: string): SVGSVGElement {
  const svg = svgEl('svg')
  svg.setAttribute('class', className)
  svg.setAttribute('width', '14')
  svg.setAttribute('height', '14')
  svg.setAttribute('viewBox', '0 0 24 24')
  svg.setAttribute('fill', 'none')
  svg.setAttribute('stroke', 'currentColor')
  svg.setAttribute('stroke-width', '2')
  svg.setAttribute('stroke-linecap', 'round')
  svg.setAttribute('stroke-linejoin', 'round')
  svg.setAttribute('aria-hidden', 'true')

  for (const [cx, cy] of [
    ['6', '6'],
    ['18', '6'],
    ['12', '18']
  ]) {
    const node = svgEl('circle')
    node.setAttribute('cx', cx)
    node.setAttribute('cy', cy)
    node.setAttribute('r', '3')
    svg.appendChild(node)
  }

  const linkTop = svgEl('path')
  linkTop.setAttribute('d', 'M9 6h6')
  const linkDiag = svgEl('path')
  linkDiag.setAttribute('d', 'M16.5 8.6L13.5 15.4')
  svg.appendChild(linkTop)
  svg.appendChild(linkDiag)
  return svg
}

/**
 * Item 1046 PR-B: Crisp plus icon (+) for Kanban lane quick-assign/focus button.
 */
export function createPlusSvg(className: string): SVGSVGElement {
  const svg = svgEl('svg')
  svg.setAttribute('class', className)
  svg.setAttribute('width', '12')
  svg.setAttribute('height', '12')
  svg.setAttribute('viewBox', '0 0 16 16')
  svg.setAttribute('fill', 'none')
  svg.setAttribute('stroke', 'currentColor')
  svg.setAttribute('stroke-width', '2')
  svg.setAttribute('stroke-linecap', 'round')
  svg.setAttribute('aria-hidden', 'true')

  const cross = svgEl('path')
  cross.setAttribute('d', 'M8 3.2V12.8M3.2 8H12.8')
  svg.appendChild(cross)
  return svg
}

/**
 * Item 1046 PR-B: Compact clock/schedule icon for Kanban planned automation cards.
 */
export function createScheduleSvg(className: string): SVGSVGElement {
  const svg = svgEl('svg')
  svg.setAttribute('class', className)
  svg.setAttribute('width', '12')
  svg.setAttribute('height', '12')
  svg.setAttribute('viewBox', '0 0 16 16')
  svg.setAttribute('fill', 'none')
  svg.setAttribute('stroke', 'currentColor')
  svg.setAttribute('stroke-width', '1.6')
  svg.setAttribute('stroke-linecap', 'round')
  svg.setAttribute('stroke-linejoin', 'round')
  svg.setAttribute('aria-hidden', 'true')

  const dial = svgEl('circle')
  dial.setAttribute('cx', '8')
  dial.setAttribute('cy', '8')
  dial.setAttribute('r', '5.75')
  const hands = svgEl('path')
  hands.setAttribute('d', 'M8 4.8V8.2L10.4 9.6')
  svg.appendChild(dial)
  svg.appendChild(hands)
  return svg
}

/**
 * Item 1051 V1: Crisp sidebar panel toggle icon ([◧]) for Kanban 21-Bot Radar collapse/expand.
 */
export function createSidebarToggleSvg(className: string): SVGSVGElement {
  const svg = svgEl('svg')
  svg.setAttribute('class', className)
  svg.setAttribute('width', '14')
  svg.setAttribute('height', '14')
  svg.setAttribute('viewBox', '0 0 16 16')
  svg.setAttribute('fill', 'none')
  svg.setAttribute('stroke', 'currentColor')
  svg.setAttribute('stroke-width', '1.45')
  svg.setAttribute('stroke-linecap', 'round')
  svg.setAttribute('stroke-linejoin', 'round')
  svg.setAttribute('aria-hidden', 'true')

  const frame = svgEl('rect')
  frame.setAttribute('x', '1.75')
  frame.setAttribute('y', '2.25')
  frame.setAttribute('width', '12.5')
  frame.setAttribute('height', '11.5')
  frame.setAttribute('rx', '1.8')

  const rail = svgEl('path')
  rail.setAttribute('d', 'M5.75 2.5V13.5')

  svg.appendChild(frame)
  svg.appendChild(rail)
  return svg
}

/**
 * Item 1051 V1: Compact 12x12 search magnifier icon for Kanban inline task filter input.
 */
export function createFilterSearchSvg(className: string): SVGSVGElement {
  const svg = svgEl('svg')
  svg.setAttribute('class', className)
  svg.setAttribute('width', '12')
  svg.setAttribute('height', '12')
  svg.setAttribute('viewBox', '0 0 16 16')
  svg.setAttribute('fill', 'none')
  svg.setAttribute('stroke', 'currentColor')
  svg.setAttribute('stroke-width', '1.65')
  svg.setAttribute('stroke-linecap', 'round')
  svg.setAttribute('stroke-linejoin', 'round')
  svg.setAttribute('aria-hidden', 'true')

  const lens = svgEl('circle')
  lens.setAttribute('cx', '7.2')
  lens.setAttribute('cy', '7.2')
  lens.setAttribute('r', '4.6')
  const handle = svgEl('path')
  handle.setAttribute('d', 'M10.8 10.8L13.8 13.8')
  svg.appendChild(lens)
  svg.appendChild(handle)
  return svg
}

/**
 * Item 1051 V1: Monochrome 11x11 lightning bolt icon for quiet webhook schedule metadata.
 */
export function createWebhookBoltSvg(className: string): SVGSVGElement {
  const svg = svgEl('svg')
  svg.setAttribute('class', className)
  svg.setAttribute('width', '11')
  svg.setAttribute('height', '11')
  svg.setAttribute('viewBox', '0 0 16 16')
  svg.setAttribute('fill', 'none')
  svg.setAttribute('stroke', 'currentColor')
  svg.setAttribute('stroke-width', '1.6')
  svg.setAttribute('stroke-linecap', 'round')
  svg.setAttribute('stroke-linejoin', 'round')
  svg.setAttribute('aria-hidden', 'true')

  const bolt = svgEl('path')
  bolt.setAttribute('d', 'M9 1.8L3.8 8.8H8L7 14.2L12.2 7.2H8L9 1.8Z')
  svg.appendChild(bolt)
  return svg
}

/**
 * Item 1051 V1: Monochrome 11x11 repeat cycle icon for quiet recurring schedule metadata.
 */
export function createRepeatCycleSvg(className: string): SVGSVGElement {
  const svg = svgEl('svg')
  svg.setAttribute('class', className)
  svg.setAttribute('width', '11')
  svg.setAttribute('height', '11')
  svg.setAttribute('viewBox', '0 0 16 16')
  svg.setAttribute('fill', 'none')
  svg.setAttribute('stroke', 'currentColor')
  svg.setAttribute('stroke-width', '1.55')
  svg.setAttribute('stroke-linecap', 'round')
  svg.setAttribute('stroke-linejoin', 'round')
  svg.setAttribute('aria-hidden', 'true')

  const top = svgEl('path')
  top.setAttribute('d', 'M12.5 5.6A4.9 4.9 0 0 0 4 4.6M4 2.4V4.8H6.4')
  const bot = svgEl('path')
  bot.setAttribute('d', 'M3.5 10.4A4.9 4.9 0 0 0 12 11.4M12 13.6V11.2H9.6')
  svg.appendChild(top)
  svg.appendChild(bot)
  return svg
}

/**
 * Item 993: Crisp 4-point sparkle + companion micro-star for Organize Mode AI Grouping trigger.
 */
export function createSparkleSvg(className: string): SVGSVGElement {
  const svg = svgEl('svg')
  svg.setAttribute('class', className)
  svg.setAttribute('viewBox', '0 0 24 24')
  svg.setAttribute('fill', 'none')
  svg.setAttribute('stroke', 'currentColor')
  svg.setAttribute('stroke-width', '1.9')
  svg.setAttribute('stroke-linecap', 'round')
  svg.setAttribute('stroke-linejoin', 'round')
  svg.setAttribute('aria-hidden', 'true')

  const mainStar = svgEl('path')
  mainStar.setAttribute(
    'd',
    'M10.5 3.2L12.3 8.7L17.8 10.5L12.3 12.3L10.5 17.8L8.7 12.3L3.2 10.5L8.7 8.7Z'
  )
  const miniStar = svgEl('path')
  miniStar.setAttribute('d', 'M18.2 14.4L19 16.8L21.4 17.6L19 18.4L18.2 20.8L17.4 18.4L15 17.6L17.4 16.8Z')
  svg.appendChild(mainStar)
  svg.appendChild(miniStar)
  return svg
}

/**
 * Item 993: Minimal overlapping-sheets copy icon for copying the safe AI grouping prompt.
 */
export function createCopySvg(className: string): SVGSVGElement {
  const svg = svgEl('svg')
  svg.setAttribute('class', className)
  svg.setAttribute('viewBox', '0 0 24 24')
  svg.setAttribute('fill', 'none')
  svg.setAttribute('stroke', 'currentColor')
  svg.setAttribute('stroke-width', '1.95')
  svg.setAttribute('stroke-linecap', 'round')
  svg.setAttribute('stroke-linejoin', 'round')
  svg.setAttribute('aria-hidden', 'true')

  const front = svgEl('rect')
  front.setAttribute('x', '9')
  front.setAttribute('y', '9')
  front.setAttribute('width', '11')
  front.setAttribute('height', '11')
  front.setAttribute('rx', '2')
  const back = svgEl('path')
  back.setAttribute('d', 'M5 15H4.8A1.8 1.8 0 0 1 3 13.2V4.8A1.8 1.8 0 0 1 4.8 3h8.4A1.8 1.8 0 0 1 15 4.8V5')
  svg.appendChild(back)
  svg.appendChild(front)
  return svg
}

/**
 * Item 987 (Plan A): Tilted enamel mini Santa hat for top-level non-error active card avatars.
 * Strictly zero blur / zero animation; theme tokens drive solid enamel, terminal wireframe, and CVD AAA black/white/ice-cyan.
 */
export function createFestiveHatSvg(className = 'bf-festive-hat'): SVGSVGElement {
  const svg = svgEl('svg')
  svg.setAttribute('class', className)
  svg.setAttribute('viewBox', '0 0 16 16')
  svg.setAttribute('fill', 'none')
  svg.setAttribute('aria-hidden', 'true')

  const body = svgEl('path')
  body.setAttribute('class', 'bf-festive-hat-body')
  body.setAttribute('d', 'M2.8 11.4 C3.5 4.9 7.9 2.1 12.8 4.6 C11.1 6.3 10.6 8.4 11.5 11.4 Z')
  body.setAttribute('fill', 'var(--bf-festive-hat)')
  body.setAttribute('stroke', 'var(--bf-festive-outline)')
  body.setAttribute('stroke-width', 'var(--bf-festive-hat-stroke-w, 1.15)')
  body.setAttribute('stroke-linejoin', 'round')

  const trim = svgEl('rect')
  trim.setAttribute('class', 'bf-festive-hat-trim')
  trim.setAttribute('x', '1.9')
  trim.setAttribute('y', '10.2')
  trim.setAttribute('width', '10.6')
  trim.setAttribute('height', '2.9')
  trim.setAttribute('rx', '1.45')
  trim.setAttribute('fill', 'var(--bf-festive-trim)')
  trim.setAttribute('stroke', 'var(--bf-festive-outline)')
  trim.setAttribute('stroke-width', 'var(--bf-festive-trim-stroke-w, 0.95)')

  const pom = svgEl('circle')
  pom.setAttribute('class', 'bf-festive-hat-pom')
  pom.setAttribute('cx', '13.1')
  pom.setAttribute('cy', '4.8')
  pom.setAttribute('r', '1.85')
  pom.setAttribute('fill', 'var(--bf-festive-trim)')
  pom.setAttribute('stroke', 'var(--bf-festive-outline)')
  pom.setAttribute('stroke-width', 'var(--bf-festive-trim-stroke-w, 0.95)')

  svg.appendChild(body)
  svg.appendChild(trim)
  svg.appendChild(pom)
  return svg
}

/**
 * Item 987 (Plan A): Monochrome 6-point hexagonal frost crystal for waist standby divider & all-standby topbar.
 */
export function createFestiveFlakeSvg(className = 'bf-festive-flake'): SVGSVGElement {
  const svg = svgEl('svg')
  svg.setAttribute('class', className)
  svg.setAttribute('viewBox', '0 0 12 12')
  svg.setAttribute('fill', 'none')
  svg.setAttribute('stroke', 'currentColor')
  svg.setAttribute('stroke-width', '1.15')
  svg.setAttribute('stroke-linecap', 'round')
  svg.setAttribute('stroke-linejoin', 'round')
  svg.setAttribute('aria-hidden', 'true')

  const axes = svgEl('path')
  axes.setAttribute('d', 'M6 1.2V10.8M1.85 3.6L10.15 8.4M10.15 3.6L1.85 8.4')
  const ticks = svgEl('path')
  ticks.setAttribute('d', 'M4.75 2.45L6 3.55L7.25 2.45M4.75 9.55L6 8.45L7.25 9.55')
  svg.appendChild(axes)
  svg.appendChild(ticks)
  return svg
}

/**
 * Item 987 (Plan A): Champagne-gold wireframe ribbon gift box for unread bottom receipt dock.
 */
export function createFestiveGiftSvg(className = 'bf-festive-gift-svg'): SVGSVGElement {
  const svg = svgEl('svg')
  svg.setAttribute('class', className)
  svg.setAttribute('viewBox', '0 0 16 16')
  svg.setAttribute('fill', 'none')
  svg.setAttribute('stroke', 'var(--bf-festive-gold)')
  svg.setAttribute('stroke-width', '1.45')
  svg.setAttribute('stroke-linecap', 'round')
  svg.setAttribute('stroke-linejoin', 'round')
  svg.setAttribute('aria-hidden', 'true')

  const base = svgEl('rect')
  base.setAttribute('x', '2.5')
  base.setAttribute('y', '7')
  base.setAttribute('width', '11')
  base.setAttribute('height', '6.8')
  base.setAttribute('rx', '1.2')

  const lid = svgEl('rect')
  lid.setAttribute('x', '1.8')
  lid.setAttribute('y', '4.8')
  lid.setAttribute('width', '12.4')
  lid.setAttribute('height', '2.4')
  lid.setAttribute('rx', '0.8')

  const ribbon = svgEl('path')
  ribbon.setAttribute('d', 'M8 4.8v9')

  const bow = svgEl('path')
  bow.setAttribute(
    'd',
    'M8 4.8C6.6 4.8 4.8 4.3 4.8 3.1c0-.9.8-1.4 1.6-1.1 1 .3 1.4 1.6 1.6 2.8Zm0 0c1.4 0 3.2-.5 3.2-1.7 0-.9-.8-1.4-1.6-1.1-1 .3-1.4 1.6-1.6 2.8Z'
  )

  svg.appendChild(base)
  svg.appendChild(lid)
  svg.appendChild(ribbon)
  svg.appendChild(bow)
  return svg
}

/**
 * Item 985: Zero-measurement static L-elbow + solid arrow port SVG for Magnetic Nested Collab Clusters.
 * Strictly zero SMIL / marquee animation (single-motion rule).
 */
export function createCollabElbowSvg(options: {
  kind: 'subcard' | 'port' | 'fold'
  depth: 1 | 2
  narrow?: boolean
}): SVGSVGElement {
  const { kind, depth, narrow = false } = options
  const isDepth2 = depth === 2
  const w = isDepth2 ? (narrow ? 14 : 16) : narrow ? 18 : 22
  const trunkX = isDepth2 ? (narrow ? 7 : 8) : narrow ? 9 : 11
  const radius = isDepth2 ? (narrow ? 4 : 5) : narrow ? 5 : 6
  const targetY = kind === 'port' ? 20 : kind === 'fold' ? 18 : 29
  const h = kind === 'port' ? 28 : kind === 'fold' ? 26 : 35

  const svg = svgEl('svg')
  svg.setAttribute(
    'class',
    `bf-collab-elbow-svg bf-collab-elbow-svg--${kind}${isDepth2 ? ' bf-collab-elbow-svg--depth-2' : ''}`
  )
  svg.setAttribute('viewBox', `0 0 ${w} ${h}`)
  svg.setAttribute('width', String(w))
  svg.setAttribute('height', String(h))
  svg.setAttribute('fill', 'none')
  svg.setAttribute('aria-hidden', 'true')

  const curve = svgEl('path')
  curve.setAttribute(
    'class',
    `bf-collab-elbow-path${kind === 'port' ? ' bf-collab-elbow-path--dashed' : ''}`
  )
  const vEnd = targetY - radius
  const arcEndX = trunkX + radius
  const hEnd = w - 1.5
  curve.setAttribute(
    'd',
    `M ${trunkX} 0 V ${vEnd} A ${radius} ${radius} 0 0 0 ${arcEndX} ${targetY} H ${hEnd}`
  )
  curve.setAttribute('stroke', 'currentColor')
  curve.setAttribute('stroke-width', '1.85')
  curve.setAttribute('stroke-linecap', 'round')
  if (kind === 'port') {
    curve.setAttribute('stroke-dasharray', '3.5 2.5')
  }
  svg.appendChild(curve)

  const arrow = svgEl('path')
  arrow.setAttribute('class', 'bf-collab-elbow-arrow')
  const tipX = w
  const baseX = Math.max(arcEndX, w - 4)
  arrow.setAttribute(
    'd',
    `M ${baseX} ${targetY - 2.8} L ${tipX} ${targetY} L ${baseX} ${targetY + 2.8} Z`
  )
  arrow.setAttribute('fill', 'currentColor')
  svg.appendChild(arrow)

  return svg
}

const SVG_Z_ORDER_RANK: Record<EdgeTone, number> = {
  idle: 0,
  planned: 1,
  waiting: 2,
  emerald: 3,
  error: 4,
  blue: 5,
  amber: 6
}

/**
 * Plan A Architectural Shared-Trunk Rounded Bus SVG Renderer:
 * - Zero SMIL motion tags, zero SVG blur filters, zero endpoint solder spheres (.bf-port-halo/.bf-port-ring).
 * - Enforces strict Z-Order: all idle paths render first, then active branches overwrite the shared trunk cleanly.
 * - Tier 3->4 leaf stems render as minimal 1.5px vertical lines with a delicate r=1.4px bottom micro-pin.
 * - Includes CSS-gated .bf-cvd-arrow directional endpoint triangles revealed exclusively in CVD AAA mode.
 */
export function createFiberEdgesSvg(
  edges: readonly EdgeLayout[],
  width: number,
  height: number
): SVGSVGElement {
  const svg = svgEl('svg')
  svg.setAttribute('class', 'bf-svg')
  svg.setAttribute('viewBox', `0 0 ${width} ${height}`)
  svg.setAttribute('aria-hidden', 'true')

  const defs = svgEl('defs')
  const tones: Array<{ id: string; a: string; b: string }> = [
    { id: 'bf-grad-blue', a: 'var(--bf-fiber-blue-a)', b: 'var(--bf-fiber-blue-b)' },
    { id: 'bf-grad-amber', a: 'var(--bf-fiber-amber-a)', b: 'var(--bf-fiber-amber-b)' },
    { id: 'bf-grad-waiting', a: 'var(--bf-fiber-waiting-a)', b: 'var(--bf-fiber-waiting-b)' },
    { id: 'bf-grad-emerald', a: 'var(--bf-fiber-emerald-a)', b: 'var(--bf-fiber-emerald-b)' },
    { id: 'bf-grad-planned', a: 'var(--bf-fiber-planned-a)', b: 'var(--bf-fiber-planned-b)' },
    { id: 'bf-grad-error', a: 'var(--bf-fiber-error-a)', b: 'var(--bf-fiber-error-b)' }
  ]
  for (const t of tones) {
    const grad = svgEl('linearGradient')
    grad.setAttribute('id', t.id)
    // userSpaceOnUse guarantees perfectly vertical paths (x1 === x2, zero bbox width) render cleanly!
    grad.setAttribute('gradientUnits', 'userSpaceOnUse')
    grad.setAttribute('x1', '0')
    grad.setAttribute('y1', '0')
    grad.setAttribute('x2', '0')
    grad.setAttribute('y2', String(Math.max(1, height)))
    const s1 = svgEl('stop')
    s1.setAttribute('offset', '0%')
    s1.setAttribute('stop-color', t.a)
    const s2 = svgEl('stop')
    s2.setAttribute('offset', '100%')
    s2.setAttribute('stop-color', t.b)
    grad.appendChild(s1)
    grad.appendChild(s2)
    defs.appendChild(grad)
  }
  svg.appendChild(defs)

  const orderedEdges = edges
    .map((edge, idx) => ({ edge, idx }))
    .sort((a, b) => {
      const diff = SVG_Z_ORDER_RANK[a.edge.tone] - SVG_Z_ORDER_RANK[b.edge.tone]
      return diff !== 0 ? diff : a.idx - b.idx
    })
    .map(({ edge }) => edge)

  for (let zIdx = 0; zIdx < orderedEdges.length; zIdx += 1) {
    const edge = orderedEdges[zIdx]
    const isStem = edge.tier === 'bot-leaf'
    const grp = svgEl('g')
    const grpClasses = ['bf-edge-group', `bf-edge-group--${edge.tone}`]
    if (isStem) grpClasses.push('bf-edge-group--stem')
    grp.setAttribute('class', grpClasses.join(' '))
    grp.setAttribute('data-edge-id', edge.id)
    grp.setAttribute('data-z-index', String(zIdx))
    if (edge.tier) grp.setAttribute('data-edge-tier', edge.tier)
    if (edge.groupId) grp.setAttribute('data-edge-group', edge.groupId)
    if (edge.botId) grp.setAttribute('data-edge-bot', edge.botId)
    if (edge.leafId) grp.setAttribute('data-edge-leaf', edge.leafId)

    if (edge.tone === 'idle') {
      const idlePath = svgEl('path')
      idlePath.setAttribute('class', 'bf-edge bf-edge--idle')
      idlePath.setAttribute('d', edge.d)
      if (edge.opacity !== undefined) idlePath.setAttribute('opacity', String(edge.opacity))
      grp.appendChild(idlePath)
      svg.appendChild(grp)
      continue
    }

    const isActiveFlow = edge.tone === 'blue' || edge.tone === 'amber'

    // Layer 1: Soft base rail (disabled in glass-light/follow-light & non-CVD stems; 4.4px #000 outline in CVD)
    const basePath = svgEl('path')
    basePath.setAttribute('class', `bf-fiber-base bf-fiber-base--${edge.tone}`)
    basePath.setAttribute('d', edge.d)
    grp.appendChild(basePath)

    // Layer 2: Crisp gradient core filament
    const corePath = svgEl('path')
    const coreClasses = ['bf-fiber-core', `bf-fiber-core--${edge.tone}`]
    if (edge.style === 'dotted') coreClasses.push('bf-fiber-core--dotted')
    if (edge.style === 'dashed' && !isActiveFlow) coreClasses.push('bf-fiber-core--dashed')
    corePath.setAttribute('class', coreClasses.join(' '))
    corePath.setAttribute('d', edge.d)
    corePath.setAttribute('stroke', `url(#bf-grad-${edge.tone})`)
    grp.appendChild(corePath)

    // Layer 2b: Restrained 0.5px specular prism hairline (revealed exclusively under glass-dark via CSS)
    if (!isStem) {
      const prismPath = svgEl('path')
      prismPath.setAttribute('class', `bf-fiber-prism bf-fiber-prism--${edge.tone}`)
      prismPath.setAttribute('d', edge.d)
      grp.appendChild(prismPath)
    }

    // Layer 3: Capped round-cap slender comet pulse (<=12 animated edges total)
    if (isActiveFlow && edge.animated) {
      const cometPath = svgEl('path')
      const flowCls = edge.direction === 'up' ? 'bf-fiber-comet--up' : 'bf-fiber-comet--down'
      cometPath.setAttribute('class', `bf-fiber-comet bf-fiber-comet--${edge.tone} ${flowCls}`)
      cometPath.setAttribute('d', edge.d)
      grp.appendChild(cometPath)
    }

    // Tier 3->4 leaf stem micro-pin (r=1.4px solid needle at leaf top edge)
    if (isStem) {
      const pin = svgEl('circle')
      pin.setAttribute('class', `bf-stem-pin bf-stem-pin--${edge.tone}`)
      pin.setAttribute('cx', String(edge.x2))
      pin.setAttribute('cy', String(Math.round((edge.y2 - 2) * 10) / 10))
      pin.setAttribute('r', '1.4')
      grp.appendChild(pin)
    }

    // CVD AAA endpoint directional triangle (hidden outside cvd theme via CSS)
    const arrow = svgEl('polygon')
    arrow.setAttribute('class', `bf-cvd-arrow bf-cvd-arrow--${edge.tone}`)
    if (edge.direction === 'up') {
      if (isStem) {
        // Place upward stem arrow safely above Leaf top edge (clear of botBottom+4..24 under-card collab arcs)
        const tipX = edge.x2
        const tipY = Math.round((edge.y2 - 8.5) * 10) / 10
        const baseY = Math.round((edge.y2 - 3.3) * 10) / 10
        arrow.setAttribute(
          'points',
          `${tipX},${tipY} ${Math.round((tipX - 3.2) * 10) / 10},${baseY} ${Math.round((tipX + 3.2) * 10) / 10},${baseY}`
        )
      } else {
        const tipX = edge.x1
        const tipY = Math.round((edge.y1 + 2.2) * 10) / 10
        const baseY = Math.round((tipY + 5.2) * 10) / 10
        arrow.setAttribute(
          'points',
          `${tipX},${tipY} ${Math.round((tipX - 3.2) * 10) / 10},${baseY} ${Math.round((tipX + 3.2) * 10) / 10},${baseY}`
        )
      }
    } else {
      const tipX = edge.x2
      const tipY = Math.round((edge.y2 - 2.2) * 10) / 10
      const baseY = Math.round((tipY - 5.2) * 10) / 10
      arrow.setAttribute(
        'points',
        `${tipX},${tipY} ${Math.round((tipX - 3.2) * 10) / 10},${baseY} ${Math.round((tipX + 3.2) * 10) / 10},${baseY}`
      )
    }
    grp.appendChild(arrow)

    svg.appendChild(grp)
  }

  return svg
}

export type EntityBadgeKind = 'worker' | 'item' | 'chat' | 'event' | 'schedule' | 'home'

/**
 * Pure single-layer 16x16 rounded wireframe entity icon for R3 task list & detail drawer badges.
 * Uniform stroke-width 1.55 with round caps and joins for instant type recognition.
 */
export function createEntityBadgeSvg(kind: EntityBadgeKind, className = 'bf-entity-svg'): SVGSVGElement {
  const svg = svgEl('svg')
  svg.setAttribute('class', className)
  svg.setAttribute('viewBox', '0 0 16 16')
  svg.setAttribute('fill', 'none')
  svg.setAttribute('stroke', 'currentColor')
  svg.setAttribute('stroke-width', '1.55')
  svg.setAttribute('stroke-linecap', 'round')
  svg.setAttribute('stroke-linejoin', 'round')
  svg.setAttribute('aria-hidden', 'true')

  if (kind === 'home') {
    const roof = svgEl('path')
    roof.setAttribute('d', 'M2.2 7.6 8 2.6l5.8 5')
    const body = svgEl('path')
    body.setAttribute('d', 'M3.8 6.8v5.8a1.2 1.2 0 0 0 1.2 1.2h6a1.2 1.2 0 0 0 1.2-1.2V6.8')
    const door = svgEl('path')
    door.setAttribute('d', 'M6.6 13.8V9.9a1.4 1.4 0 0 1 2.8 0v3.9')
    svg.appendChild(roof)
    svg.appendChild(body)
    svg.appendChild(door)
    return svg
  }

  if (kind === 'worker') {
    const frame = svgEl('rect')
    frame.setAttribute('x', '1.8')
    frame.setAttribute('y', '2.6')
    frame.setAttribute('width', '12.4')
    frame.setAttribute('height', '10.8')
    frame.setAttribute('rx', '2.2')
    const prompt = svgEl('path')
    prompt.setAttribute('d', 'M4.8 6.3 7.1 8.1 4.8 9.9M8.5 10.1h2.7')
    svg.appendChild(frame)
    svg.appendChild(prompt)
    return svg
  }

  if (kind === 'item') {
    const card = svgEl('rect')
    card.setAttribute('x', '2.6')
    card.setAttribute('y', '1.8')
    card.setAttribute('width', '10.8')
    card.setAttribute('height', '12.4')
    card.setAttribute('rx', '2.1')
    const lines = svgEl('path')
    lines.setAttribute('d', 'M5.4 5.5h5.2M5.4 8.2h5.2M5.4 10.9h3.2')
    svg.appendChild(card)
    svg.appendChild(lines)
    return svg
  }

  if (kind === 'chat') {
    const bubble = svgEl('path')
    bubble.setAttribute(
      'd',
      'M2.6 4.4A2.2 2.2 0 0 1 4.8 2.2h6.4a2.2 2.2 0 0 1 2.2 2.2v4.6a2.2 2.2 0 0 1-2.2 2.2H6.9l-2.9 2.3a.45.45 0 0 1-.73-.35v-2.06A2.2 2.2 0 0 1 2.6 9V4.4Z'
    )
    svg.appendChild(bubble)
    return svg
  }

  if (kind === 'event') {
    const bolt = svgEl('path')
    bolt.setAttribute('d', 'M8.85 1.5 3.0 8.85h4.55l-.75 5.65 6.2-7.35H8.45l.4-5.65Z')
    svg.appendChild(bolt)
    return svg
  }

  // schedule: rounded clock wireframe
  const dial = svgEl('circle')
  dial.setAttribute('cx', '8')
  dial.setAttribute('cy', '8')
  dial.setAttribute('r', '5.75')
  const hands = svgEl('path')
  hands.setAttribute('d', 'M8 4.8V8l2.3 1.45')
  svg.appendChild(dial)
  svg.appendChild(hands)
  return svg
}

export type FlowStatusGeoKind =
  | 'running'
  | 'waiting'
  | 'error'
  | 'needs_you'
  | 'done'
  | 'planned'
  | 'planned_item'
  | 'automation'
  | 'interruption'
  | 'idle'

/**
 * Geometric status mark shared between top CNC stations and bottom sticky group headers
 * for shape isomorphism and CVD 3A color-independent recognition.
 */
export function createFlowStatusGeoSvg(kind: FlowStatusGeoKind, className = 'bf-geo-svg'): SVGSVGElement {
  const svg = svgEl('svg')
  svg.setAttribute('class', className)
  svg.setAttribute('viewBox', '0 0 12 12')
  svg.setAttribute('aria-hidden', 'true')

  if (kind === 'running') {
    const dot = svgEl('circle')
    dot.setAttribute('cx', '6')
    dot.setAttribute('cy', '6')
    dot.setAttribute('r', '3.8')
    dot.setAttribute('fill', 'currentColor')
    svg.appendChild(dot)
    return svg
  }

  if (kind === 'waiting') {
    const left = svgEl('rect')
    left.setAttribute('x', '2.5')
    left.setAttribute('y', '2.1')
    left.setAttribute('width', '2.4')
    left.setAttribute('height', '7.8')
    left.setAttribute('rx', '0.85')
    left.setAttribute('fill', 'currentColor')
    const right = svgEl('rect')
    right.setAttribute('x', '7.1')
    right.setAttribute('y', '2.1')
    right.setAttribute('width', '2.4')
    right.setAttribute('height', '7.8')
    right.setAttribute('rx', '0.85')
    right.setAttribute('fill', 'currentColor')
    svg.appendChild(left)
    svg.appendChild(right)
    return svg
  }

  if (kind === 'error') {
    const tri = svgEl('path')
    tri.setAttribute(
      'd',
      'M5.28 2.15a.82.82 0 0 1 1.44 0l3.7 6.65a.82.82 0 0 1-.72 1.22H2.3a.82.82 0 0 1-.72-1.22l3.7-6.65Z'
    )
    tri.setAttribute('fill', 'currentColor')
    svg.appendChild(tri)
    return svg
  }

  if (kind === 'needs_you') {
    const dia = svgEl('path')
    dia.setAttribute('d', 'M6 1.55 10.45 6 6 10.45 1.55 6 6 1.55Z')
    dia.setAttribute('fill', 'currentColor')
    svg.appendChild(dia)
    return svg
  }

  if (kind === 'done') {
    const chk = svgEl('path')
    chk.setAttribute('d', 'M2.3 6.3 4.8 8.85 9.8 3.5')
    chk.setAttribute('fill', 'none')
    chk.setAttribute('stroke', 'currentColor')
    chk.setAttribute('stroke-width', '1.85')
    chk.setAttribute('stroke-linecap', 'round')
    chk.setAttribute('stroke-linejoin', 'round')
    svg.appendChild(chk)
    return svg
  }

  if (kind === 'automation') {
    const bolt = svgEl('path')
    bolt.setAttribute('d', 'M6.85 1.4 2.75 6.55h3.1l-.55 4.05 4.1-5.15H6.3l.55-4.05Z')
    bolt.setAttribute('fill', 'currentColor')
    svg.appendChild(bolt)
    return svg
  }

  if (kind === 'idle') {
    const moon = svgEl('path')
    moon.setAttribute('d', 'M9.1 7.6A3.95 3.95 0 0 1 4.4 2.9a4.05 4.05 0 1 0 4.7 4.7Z')
    moon.setAttribute('fill', 'currentColor')
    svg.appendChild(moon)
    return svg
  }

  if (kind === 'interruption') {
    const dashed = svgEl('circle')
    dashed.setAttribute('cx', '6')
    dashed.setAttribute('cy', '6')
    dashed.setAttribute('r', '3.75')
    dashed.setAttribute('fill', 'none')
    dashed.setAttribute('stroke', 'currentColor')
    dashed.setAttribute('stroke-width', '1.65')
    dashed.setAttribute('stroke-dasharray', '2.1 2.1')
    svg.appendChild(dashed)
    return svg
  }

  // planned / planned_item: hollow geometric ring
  const ring = svgEl('circle')
  ring.setAttribute('cx', '6')
  ring.setAttribute('cy', '6')
  ring.setAttribute('r', '3.75')
  ring.setAttribute('fill', 'none')
  ring.setAttribute('stroke', 'currentColor')
  ring.setAttribute('stroke-width', '1.65')
  svg.appendChild(ring)
  return svg
}
