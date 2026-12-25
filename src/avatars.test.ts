import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { after, before, describe, it } from 'node:test'
import {
  AvatarLoader,
  MAX_AVATAR_BYTES,
  detectImageMime,
  getDefaultOrcaMascotDirs,
  isSafeSvgContent,
  scanLocalBots
} from './avatars.ts'

// Minimal valid 1x1 PNG bytes
const VALID_PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',
  'base64'
)

// Minimal valid RIFF/WEBP header bytes
const VALID_WEBP = Buffer.from('524946461a000000574542505650384c0d0000002f0000000000000000000000', 'hex')
const VALID_SVG = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64"><circle cx="32" cy="32" r="24" fill="#3b82f6"/></svg>'
const UNSAFE_SVG = '<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>'

describe('avatars: safe local avatar reading, jail checks, magic bytes, and fallbacks', () => {
  let tmpRoot = ''
  let tmpMascotDir = ''
  let outsideFile = ''
  let outsideMascotFile = ''

  before(() => {
    tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'orca-fleet-avatars-'))
    tmpMascotDir = fs.mkdtempSync(path.join(os.tmpdir(), 'orca-fleet-mascots-'))
    outsideFile = path.join(os.tmpdir(), `outside-secret-${Date.now()}.png`)
    outsideMascotFile = path.join(os.tmpdir(), `outside-mascot-${Date.now()}.webp`)
    fs.writeFileSync(outsideFile, VALID_PNG)
    fs.writeFileSync(outsideMascotFile, VALID_WEBP)

    // Populate simulated Orca renderer assets mascot directory:
    // A1 has both .webp, .svg, and -cut-/.rim- variants -> must pick main .webp
    fs.writeFileSync(path.join(tmpMascotDir, 'A1-DvApH1kv.webp'), VALID_WEBP)
    fs.writeFileSync(path.join(tmpMascotDir, 'A1-C49URgBU.svg'), VALID_SVG)
    fs.writeFileSync(path.join(tmpMascotDir, 'A1-cut-CvGk81fy.webp'), VALID_PNG)
    // O1 has only safe .svg + -rim- variant -> must pick safe .svg (not -rim-)
    fs.writeFileSync(path.join(tmpMascotDir, 'O1-BGtgsd1a.svg'), VALID_SVG)
    fs.writeFileSync(path.join(tmpMascotDir, 'O1-rim-D6SxdFKU.webp'), VALID_WEBP)
    // K2 has unsafe <script> SVG -> must be rejected -> initial fallback
    fs.writeFileSync(path.join(tmpMascotDir, 'K2-CQUjgsCz.svg'), UNSAFE_SVG)
    // B1 is a symlink escaping mascot root -> must be rejected -> initial fallback
    fs.symlinkSync(outsideMascotFile, path.join(tmpMascotDir, 'B1-yyzHHcRb.webp'))

    // 1. Valid PNG avatar bot
    const goodDir = path.join(tmpRoot, 'good-bot')
    fs.mkdirSync(goodDir, { recursive: true })
    fs.writeFileSync(
      path.join(goodDir, 'bot.json'),
      JSON.stringify({ id: 'bot-good', name: 'Good Bot', agent: 'antigravity', avatar: 'upload:abc' })
    )
    fs.writeFileSync(path.join(goodDir, 'avatar.png'), VALID_PNG)
    fs.writeFileSync(path.join(goodDir, 'SOUL.md'), '# Good Bot\nHandles Orca plugin tasks.')

    // 2. Symlink escape attempt
    const symDir = path.join(tmpRoot, 'sym-bot')
    fs.mkdirSync(symDir, { recursive: true })
    fs.writeFileSync(
      path.join(symDir, 'bot.json'),
      JSON.stringify({ id: 'bot-sym', name: 'Sym Bot', agent: 'antigravity' })
    )
    fs.symlinkSync(outsideFile, path.join(symDir, 'avatar.png'))

    // 3. Invalid magic bytes (fake PNG)
    const fakeDir = path.join(tmpRoot, 'fake-bot')
    fs.mkdirSync(fakeDir, { recursive: true })
    fs.writeFileSync(
      path.join(fakeDir, 'bot.json'),
      JSON.stringify({ id: 'bot-fake', name: 'Fake Bot', agent: 'antigravity' })
    )
    fs.writeFileSync(path.join(fakeDir, 'avatar.png'), 'not actually a png file at all!!')

    // 4. Oversized (> 1 MiB) valid PNG (explicitly writes valid PNG header so rejection is strictly size-based)
    const bigDir = path.join(tmpRoot, 'big-bot')
    fs.mkdirSync(bigDir, { recursive: true })
    fs.writeFileSync(
      path.join(bigDir, 'bot.json'),
      JSON.stringify({ id: 'bot-big', name: 'Big Bot', agent: 'antigravity' })
    )
    const oversized = Buffer.alloc(MAX_AVATAR_BYTES + 128)
    oversized.set(VALID_PNG, 0)
    assert.equal(detectImageMime(oversized), 'image/png')
    fs.writeFileSync(path.join(bigDir, 'avatar.png'), oversized)

    // 5. Mascot bot (A1 -> webp)
    const mascotDir = path.join(tmpRoot, 'mascot-bot')
    fs.mkdirSync(mascotDir, { recursive: true })
    fs.writeFileSync(
      path.join(mascotDir, 'bot.json'),
      JSON.stringify({
        id: 'bot-mascot',
        name: 'Loki',
        agent: 'antigravity',
        avatar: 'mascot:A1',
        avatarColor: '#c9b8e8'
      })
    )

    // 6. Mascot bot (O1 -> svg fallback when webp absent)
    const mascotSvgDir = path.join(tmpRoot, 'mascot-svg-bot')
    fs.mkdirSync(mascotSvgDir, { recursive: true })
    fs.writeFileSync(
      path.join(mascotSvgDir, 'bot.json'),
      JSON.stringify({
        id: 'bot-mascot-svg',
        name: 'team-skill',
        agent: 'antigravity',
        avatar: 'mascot:O1'
      })
    )

    // 7. Mascot bot with unsafe SVG (K2)
    const mascotUnsafeDir = path.join(tmpRoot, 'mascot-unsafe-bot')
    fs.mkdirSync(mascotUnsafeDir, { recursive: true })
    fs.writeFileSync(
      path.join(mascotUnsafeDir, 'bot.json'),
      JSON.stringify({
        id: 'bot-mascot-unsafe',
        name: 'Unsafe',
        agent: 'antigravity',
        avatar: 'mascot:K2'
      })
    )

    // 8. Mascot bot with symlinked mascot asset (B1)
    const mascotSymDir = path.join(tmpRoot, 'mascot-sym-bot')
    fs.mkdirSync(mascotSymDir, { recursive: true })
    fs.writeFileSync(
      path.join(mascotSymDir, 'bot.json'),
      JSON.stringify({
        id: 'bot-mascot-sym',
        name: 'SymMascot',
        agent: 'antigravity',
        avatar: 'mascot:B1'
      })
    )
  })

  after(() => {
    fs.rmSync(tmpRoot, { recursive: true, force: true })
    fs.rmSync(tmpMascotDir, { recursive: true, force: true })
    fs.rmSync(outsideFile, { force: true })
    fs.rmSync(outsideMascotFile, { force: true })
  })

  it('validates image magic bytes and SVG safety strictly', () => {
    assert.equal(detectImageMime(VALID_PNG), 'image/png')
    assert.equal(detectImageMime(VALID_WEBP), 'image/webp')
    assert.equal(detectImageMime(Buffer.from('<html>not image</html>', 'utf8')), null)
    assert.equal(isSafeSvgContent(VALID_SVG), true)
    assert.equal(isSafeSvgContent(UNSAFE_SVG), false)
    assert.equal(
      isSafeSvgContent('<svg onload="alert(1)"><rect width="10" height="10"/></svg>'),
      false
    )
    assert.equal(
      isSafeSvgContent('<svg><image href="https://evil.example/x.png"/></svg>'),
      false
    )
  })

  it('loads valid PNG and real Orca WebP/SVG mascots, rejects unsafe/symlink/oversized, and falls back to clean initials without synthetic smiley SVG', () => {
    const bots = scanLocalBots(tmpRoot)
    assert.equal(bots.length, 8)
    const loader = new AvatarLoader(tmpRoot, [tmpMascotDir])

    const good = loader.loadAvatar(bots.find((b) => b.id === 'bot-good')!)
    assert.equal(good.kind, 'image')
    assert.ok(good.dataUrl?.startsWith('data:image/png;base64,'))

    // Symlink must be rejected -> initial fallback
    const sym = loader.loadAvatar(bots.find((b) => b.id === 'bot-sym')!)
    assert.equal(sym.kind, 'initial')
    assert.equal(sym.dataUrl, null)

    // Fake magic bytes -> initial fallback
    const fake = loader.loadAvatar(bots.find((b) => b.id === 'bot-fake')!)
    assert.equal(fake.kind, 'initial')
    assert.equal(fake.dataUrl, null)

    // Oversized (> 1 MiB) -> initial fallback
    const big = loader.loadAvatar(bots.find((b) => b.id === 'bot-big')!)
    assert.equal(big.kind, 'initial')
    assert.equal(big.dataUrl, null)

    // Mascot A1 prefers real Orca illustrated .webp over .svg and ignores -cut-
    const mascotWebp = loader.loadAvatar(bots.find((b) => b.id === 'bot-mascot')!)
    assert.equal(mascotWebp.kind, 'mascot')
    assert.ok(mascotWebp.dataUrl?.startsWith('data:image/webp;base64,'))

    // Mascot O1 loads safe .svg and ignores -rim- .webp
    const mascotSvg = loader.loadAvatar(bots.find((b) => b.id === 'bot-mascot-svg')!)
    assert.equal(mascotSvg.kind, 'mascot')
    assert.ok(mascotSvg.dataUrl?.startsWith('data:image/svg+xml;base64,'))

    // Unsafe SVG mascot (K2) and symlinked mascot (B1) -> clean initial fallback
    const mascotUnsafe = loader.loadAvatar(bots.find((b) => b.id === 'bot-mascot-unsafe')!)
    assert.equal(mascotUnsafe.kind, 'initial')
    assert.equal(mascotUnsafe.dataUrl, null)

    const mascotSym = loader.loadAvatar(bots.find((b) => b.id === 'bot-mascot-sym')!)
    assert.equal(mascotSym.kind, 'initial')
    assert.equal(mascotSym.dataUrl, null)

    // When Orca mascot asset directory does not exist -> clean initial fallback (never synthetic smiley SVG)
    const missingDirLoader = new AvatarLoader(tmpRoot, [path.join(tmpRoot, 'nonexistent-assets')])
    const fallback = missingDirLoader.loadAvatar(bots.find((b) => b.id === 'bot-mascot')!)
    assert.equal(fallback.kind, 'initial')
    assert.equal(fallback.dataUrl, null)
    assert.equal(fallback.initials, 'LO')
  })

  it('getDefaultOrcaMascotDirs resolves Windows bun-aot resources root accurately for portable and ancestor-resources paths', () => {
    assert.deepEqual(
      getDefaultOrcaMascotDirs(
        'win32',
        {},
        undefined,
        'D:\\Portable\\Orca\\resources\\runtime\\bun-aot\\orca-runtime.exe'
      ),
      ['D:\\Portable\\Orca\\resources\\app.asar.unpacked\\out\\renderer\\assets']
    )

    assert.deepEqual(
      getDefaultOrcaMascotDirs(
        'win32',
        {},
        undefined,
        'C:\\Users\\dev\\resources\\orca\\resources\\runtime\\bun-aot\\orca-runtime.exe'
      ),
      ['C:\\Users\\dev\\resources\\orca\\resources\\app.asar.unpacked\\out\\renderer\\assets']
    )

    assert.deepEqual(
      getDefaultOrcaMascotDirs(
        'win32',
        {},
        undefined,
        'C:\\Users\\dev\\resources\\orca\\Orca.exe'
      ),
      ['C:\\Users\\dev\\resources\\orca\\resources\\app.asar.unpacked\\out\\renderer\\assets']
    )

    assert.deepEqual(
      getDefaultOrcaMascotDirs(
        'win32',
        { LOCALAPPDATA: 'C:\\Users\\alice\\AppData\\Local' },
        undefined,
        'C:\\Users\\alice\\AppData\\Local\\Programs\\orca\\resources\\runtime\\bun-aot\\orca-runtime.exe'
      ),
      ['C:\\Users\\alice\\AppData\\Local\\Programs\\orca\\resources\\app.asar.unpacked\\out\\renderer\\assets']
    )

    assert.deepEqual(
      getDefaultOrcaMascotDirs(
        'win32',
        {},
        undefined,
        'D:/Portable/Orca/resources/runtime/bun-aot/orca-runtime.exe'
      ),
      ['D:\\Portable\\Orca\\resources\\app.asar.unpacked\\out\\renderer\\assets']
    )
  })
})
