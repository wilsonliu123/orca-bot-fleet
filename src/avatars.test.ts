import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { after, before, describe, it } from 'node:test'
import { AvatarLoader, MAX_AVATAR_BYTES, detectImageMime, scanLocalBots } from './avatars.ts'

// Minimal valid 1x1 PNG bytes
const VALID_PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',
  'base64'
)

describe('avatars: safe local avatar reading, jail checks, magic bytes, and fallbacks', () => {
  let tmpRoot = ''
  let outsideFile = ''

  before(() => {
    tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'orca-fleet-avatars-'))
    outsideFile = path.join(os.tmpdir(), `outside-secret-${Date.now()}.png`)
    fs.writeFileSync(outsideFile, VALID_PNG)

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

    // 5. Mascot bot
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
  })

  after(() => {
    fs.rmSync(tmpRoot, { recursive: true, force: true })
    fs.rmSync(outsideFile, { force: true })
  })

  it('validates image magic bytes strictly', () => {
    assert.equal(detectImageMime(VALID_PNG), 'image/png')
    assert.equal(detectImageMime(Buffer.from('<html>not image</html>', 'utf8')), null)
  })

  it('loads valid PNG, rejects symlink/fake/oversized, renders mascot SVG, and falls back to initials', () => {
    const bots = scanLocalBots(tmpRoot)
    assert.equal(bots.length, 5)
    const loader = new AvatarLoader(tmpRoot)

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

    // Mascot SVG
    const mascot = loader.loadAvatar(bots.find((b) => b.id === 'bot-mascot')!)
    assert.equal(mascot.kind, 'mascot')
    assert.ok(mascot.dataUrl?.startsWith('data:image/svg+xml;base64,'))
  })
})
