import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { type AvatarPayload, normalizeFsPath } from './protocol.ts'

export const MAX_AVATAR_BYTES = 1_048_576 // 1 MiB
export const SOUL_SNIPPET_BYTES = 2_048

const AVATAR_CANDIDATE_FILES = [
  'avatar.png',
  'avatar.jpg',
  'avatar.jpeg',
  'avatar.webp',
  'avatar.gif'
] as const

const FALLBACK_PALETTE = [
  '#3b82f6',
  '#10b981',
  '#8b5cf6',
  '#f59e0b',
  '#ec4899',
  '#06b6d4',
  '#6366f1',
  '#14b8a6'
] as const

export interface LocalBotMetadata {
  id: string
  dirName: string
  name: string
  agent: string
  path: string
  avatar: string | null
  avatarColor: string | null
  avatarKey: string | null
  soulSnippet: string
  specialty: string
}

export function getDefaultBotsRoot(): string {
  return path.join(os.homedir(), '.orca', 'bots')
}

export function detectImageMime(bytes: Uint8Array): string | null {
  if (bytes.length < 12) return null
  // PNG: 89 50 4E 47 0D 0A 1A 0A
  if (
    bytes[0] === 0x89 &&
    bytes[1] === 0x50 &&
    bytes[2] === 0x4e &&
    bytes[3] === 0x47 &&
    bytes[4] === 0x0d &&
    bytes[5] === 0x0a &&
    bytes[6] === 0x1a &&
    bytes[7] === 0x0a
  ) {
    return 'image/png'
  }
  // JPEG: FF D8 FF
  if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
    return 'image/jpeg'
  }
  // GIF: GIF87a / GIF89a
  if (
    bytes[0] === 0x47 &&
    bytes[1] === 0x49 &&
    bytes[2] === 0x46 &&
    bytes[3] === 0x38 &&
    (bytes[4] === 0x37 || bytes[4] === 0x39) &&
    bytes[5] === 0x61
  ) {
    return 'image/gif'
  }
  // WebP: RIFF....WEBP
  if (
    bytes[0] === 0x52 &&
    bytes[1] === 0x49 &&
    bytes[2] === 0x46 &&
    bytes[3] === 0x46 &&
    bytes[8] === 0x57 &&
    bytes[9] === 0x45 &&
    bytes[10] === 0x42 &&
    bytes[11] === 0x50
  ) {
    return 'image/webp'
  }
  return null
}

export function computeInitials(name: string): string {
  const cleaned = name.trim()
  if (!cleaned) return 'B'
  const parts = cleaned.split(/[\s\-_/]+/).filter(Boolean)
  if (parts.length >= 2) {
    const a = Array.from(parts[0])[0] ?? ''
    const b = Array.from(parts[1])[0] ?? ''
    return (a + b).toUpperCase()
  }
  const chars = Array.from(cleaned)
  if (chars.length === 1) return chars[0].toUpperCase()
  // Keep 1 CJK char or 2 ASCII chars
  if (/[\u4e00-\u9fff]/.test(chars[0])) return chars[0]
  return (chars[0] + chars[1]).toUpperCase()
}

export function pickDeterministicColor(seed: string, preferred?: string | null): string {
  if (preferred && /^#[0-9a-fA-F]{3,8}$/.test(preferred.trim())) {
    return preferred.trim()
  }
  let hash = 2166136261
  for (let i = 0; i < seed.length; i += 1) {
    hash ^= seed.charCodeAt(i)
    hash = Math.imul(hash, 16777619)
  }
  return FALLBACK_PALETTE[Math.abs(hash) % FALLBACK_PALETTE.length]
}

function escapeXml(raw: string): string {
  return raw
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;')
}

export function buildMascotDataUrl(mascotCode: string, bgColor: string): string {
  const label = escapeXml(mascotCode.replace(/^mascot:/i, '').slice(0, 3) || 'BOT')
  const safeBg = escapeXml(bgColor)
  // Crisp minimalist Orca-inspired mascot badge SVG (no external URLs, CSP-safe)
  const svg =
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64">` +
    `<rect width="64" height="64" rx="14" fill="${safeBg}"/>` +
    `<circle cx="32" cy="27" r="15" fill="#0f172a" fill-opacity="0.82"/>` +
    `<ellipse cx="26" cy="25" rx="3.2" ry="2.2" fill="#f8fafc"/>` +
    `<ellipse cx="38" cy="25" rx="3.2" ry="2.2" fill="#f8fafc"/>` +
    `<circle cx="26.5" cy="25" r="1.2" fill="#0f172a"/>` +
    `<circle cx="38.5" cy="25" r="1.2" fill="#0f172a"/>` +
    `<path d="M26 32 Q32 36 38 32" fill="none" stroke="#f8fafc" stroke-width="2" stroke-linecap="round"/>` +
    `<rect x="17" y="45" width="30" height="13" rx="6.5" fill="#0f172a" fill-opacity="0.72"/>` +
    `<text x="32" y="54.5" text-anchor="middle" font-family="system-ui,sans-serif" font-size="9.5" font-weight="700" fill="#f8fafc">${label}</text>` +
    `</svg>`
  return `data:image/svg+xml;base64,${Buffer.from(svg, 'utf8').toString('base64')}`
}

function readSoulSnippet(botDir: string): string {
  const soulPath = path.join(botDir, 'SOUL.md')
  let fd: number | null = null
  try {
    const lst = fs.lstatSync(soulPath)
    if (!lst.isFile() || lst.isSymbolicLink()) return ''
    fd = fs.openSync(soulPath, 'r')
    const buf = Buffer.alloc(SOUL_SNIPPET_BYTES)
    const bytesRead = fs.readSync(fd, buf, 0, SOUL_SNIPPET_BYTES, 0)
    return buf.subarray(0, bytesRead).toString('utf8')
  } catch {
    return ''
  } finally {
    if (fd !== null) {
      try {
        fs.closeSync(fd)
      } catch {
        // ignore close failure
      }
    }
  }
}

function extractSpecialty(soulSnippet: string): string {
  if (!soulSnippet) return ''
  const lines = soulSnippet
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0 && !line.startsWith('#') && !line.startsWith('---'))
  const first = lines[0] ?? ''
  return first.replace(/[*`]/g, '').slice(0, 120)
}

function isPathInsideRoot(resolvedRoot: string, resolvedTarget: string): boolean {
  const rel = path.relative(resolvedRoot, resolvedTarget)
  return rel !== '' && !rel.startsWith('..') && !path.isAbsolute(rel)
}

function findSafeAvatarFile(
  resolvedBotsRoot: string,
  botDir: string
): { filePath: string; mtimeMs: number; size: number } | null {
  for (const candidate of AVATAR_CANDIDATE_FILES) {
    const filePath = path.join(botDir, candidate)
    try {
      const lst = fs.lstatSync(filePath)
      if (lst.isSymbolicLink() || !lst.isFile()) continue
      if (lst.size <= 0 || lst.size > MAX_AVATAR_BYTES) continue
      const real = fs.realpathSync(filePath)
      if (!isPathInsideRoot(resolvedBotsRoot, real)) continue
      return { filePath: real, mtimeMs: Math.trunc(lst.mtimeMs), size: lst.size }
    } catch {
      continue
    }
  }
  return null
}

export function scanLocalBots(botsRoot = getDefaultBotsRoot()): LocalBotMetadata[] {
  const results: LocalBotMetadata[] = []
  let resolvedRoot: string
  try {
    resolvedRoot = fs.realpathSync(botsRoot)
  } catch {
    return results
  }

  let entries: fs.Dirent[]
  try {
    entries = fs.readdirSync(resolvedRoot, { withFileTypes: true })
  } catch {
    return results
  }

  for (const entry of entries) {
    if (entry.name.startsWith('.') || entry.isSymbolicLink() || !entry.isDirectory()) continue
    const botDir = path.join(resolvedRoot, entry.name)
    let realBotDir: string
    try {
      realBotDir = fs.realpathSync(botDir)
      if (!isPathInsideRoot(resolvedRoot, realBotDir)) continue
    } catch {
      continue
    }

    const botJsonPath = path.join(realBotDir, 'bot.json')
    let parsed: Record<string, unknown> | null = null
    try {
      const lst = fs.lstatSync(botJsonPath)
      if (lst.isSymbolicLink() || !lst.isFile() || lst.size > 262_144) continue
      parsed = JSON.parse(fs.readFileSync(botJsonPath, 'utf8')) as Record<string, unknown>
    } catch {
      continue
    }

    const id = typeof parsed?.id === 'string' && parsed.id.trim() ? parsed.id.trim() : `dir:${entry.name}`
    const name = typeof parsed?.name === 'string' && parsed.name.trim() ? parsed.name.trim() : entry.name
    const agent = typeof parsed?.agent === 'string' && parsed.agent.trim() ? parsed.agent.trim() : 'antigravity'
    const avatar = typeof parsed?.avatar === 'string' && parsed.avatar.trim() ? parsed.avatar.trim() : null
    const avatarColor =
      typeof parsed?.avatarColor === 'string' && parsed.avatarColor.trim() ? parsed.avatarColor.trim() : null

    const avatarFile = findSafeAvatarFile(resolvedRoot, realBotDir)
    let avatarKey: string | null = null
    if (avatarFile) {
      avatarKey = `file:${entry.name}:${avatarFile.mtimeMs}:${avatarFile.size}`
    } else if (avatar && avatar.startsWith('mascot:')) {
      avatarKey = `${avatar}:${avatarColor ?? ''}`
    }

    const soulSnippet = readSoulSnippet(realBotDir)
    results.push({
      id,
      dirName: entry.name,
      name,
      agent,
      path: normalizeFsPath(realBotDir),
      avatar,
      avatarColor,
      avatarKey,
      soulSnippet,
      specialty: extractSpecialty(soulSnippet)
    })
  }

  results.sort((a, b) => a.name.localeCompare(b.name))
  return results
}

export class AvatarLoader {
  private readonly botsRoot: string
  private readonly cache = new Map<string, AvatarPayload>()

  constructor(botsRoot = getDefaultBotsRoot()) {
    this.botsRoot = botsRoot
  }

  clear(): void {
    this.cache.clear()
  }

  loadAvatar(meta: Pick<LocalBotMetadata, 'id' | 'dirName' | 'name' | 'avatar' | 'avatarColor'>): AvatarPayload {
    const initials = computeInitials(meta.name)
    const bgColor = pickDeterministicColor(meta.id || meta.name, meta.avatarColor)

    let resolvedRoot: string | null = null
    try {
      resolvedRoot = fs.realpathSync(this.botsRoot)
    } catch {
      resolvedRoot = null
    }

    if (resolvedRoot) {
      const botDir = path.join(resolvedRoot, meta.dirName)
      let realBotDir: string | null = null
      try {
        const lst = fs.lstatSync(botDir)
        if (!lst.isSymbolicLink() && lst.isDirectory()) {
          const real = fs.realpathSync(botDir)
          if (isPathInsideRoot(resolvedRoot, real)) realBotDir = real
        }
      } catch {
        realBotDir = null
      }

      if (realBotDir) {
        const fileInfo = findSafeAvatarFile(resolvedRoot, realBotDir)
        if (fileInfo) {
          const cacheKey = `${fileInfo.filePath}:${fileInfo.mtimeMs}:${fileInfo.size}`
          const cached = this.cache.get(cacheKey)
          if (cached && cached.botId === meta.id) return cached

          try {
            const bytes = fs.readFileSync(fileInfo.filePath)
            if (bytes.length > 0 && bytes.length <= MAX_AVATAR_BYTES) {
              const mime = detectImageMime(bytes)
              if (mime) {
                const payload: AvatarPayload = {
                  botId: meta.id,
                  avatarKey: `file:${meta.dirName}:${fileInfo.mtimeMs}:${fileInfo.size}`,
                  dataUrl: `data:${mime};base64,${bytes.toString('base64')}`,
                  kind: 'image',
                  initials,
                  bgColor
                }
                this.cache.set(cacheKey, payload)
                return payload
              }
            }
          } catch {
            // fall through to mascot/initial
          }
        }
      }
    }

    if (meta.avatar && meta.avatar.startsWith('mascot:')) {
      const mascotKey = `${meta.id}:${meta.avatar}:${bgColor}`
      const cached = this.cache.get(mascotKey)
      if (cached) return cached
      const payload: AvatarPayload = {
        botId: meta.id,
        avatarKey: `${meta.avatar}:${meta.avatarColor ?? ''}`,
        dataUrl: buildMascotDataUrl(meta.avatar, bgColor),
        kind: 'mascot',
        initials,
        bgColor
      }
      this.cache.set(mascotKey, payload)
      return payload
    }

    return {
      botId: meta.id,
      avatarKey: null,
      dataUrl: null,
      kind: 'initial',
      initials,
      bgColor
    }
  }
}
