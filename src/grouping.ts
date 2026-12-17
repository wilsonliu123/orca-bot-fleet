import type { FleetGroup, FleetGroupAssignment, FleetGroupsStoreV1 } from './protocol.ts'

export const UNCATEGORIZED_GROUP_ID = 'grp-uncategorized'

export const DEFAULT_GROUPS: readonly FleetGroup[] = [
  { id: 'grp-sipx', name: 'SIPX 專案線', order: 0, isCustom: false },
  { id: 'grp-project', name: '專案維護', order: 1, isCustom: false },
  { id: 'grp-staff', name: '跨專案幕僚', order: 2, isCustom: false },
  { id: 'grp-bridge', name: '群組橋接', order: 3, isCustom: false },
  { id: UNCATEGORIZED_GROUP_ID, name: '未分類', order: 99, isCustom: false, isSystemDefault: true }
]

export interface ClassifiableBot {
  id: string
  dirName: string
  name: string
  soulSnippet: string
  specialty?: string
}

interface ClassificationRule {
  groupId: string
  patterns: readonly RegExp[]
}

const CLASSIFICATION_RULES: readonly ClassificationRule[] = [
  {
    groupId: 'grp-bridge',
    patterns: [
      /ailepro\s*橋接/i,
      /ailepro\s*桥接/i,
      /bots\s*乐园/i,
      /bots\s*樂園/i,
      /群組連線/i,
      /群组连线/i,
      /對話機器人/i,
      /对话机器人/i
    ]
  },
  {
    groupId: 'grp-sipx',
    patterns: [
      /\bsipx\b/i,
      /ai3-sipx/i,
      /origin-sipx/i,
      /sipx-next/i,
      /original-sipxer/i,
      /ip-pbx/i,
      /hackcoder/i
    ]
  },
  {
    groupId: 'grp-staff',
    patterns: [
      /\bevaluator\b/i,
      /pr\s*审查/i,
      /pr\s*審查/i,
      /ui\/ux/i,
      /ut\s*developer/i,
      /單元測試/i,
      /单元测试/i,
      /bot\s*训练师/i,
      /bot\s*訓練師/i,
      /hacker-test/i,
      /安全審計/i,
      /安全审计/i,
      /appsec/i,
      /chief\s*of\s*staff/i,
      /艦隊運維/i,
      /舰队运维/i,
      /跨專案/i,
      /跨项目/i,
      /workflow\s*skill/i,
      /team-skills/i,
      /個人助理/i,
      /个人助理/i
    ]
  },
  {
    groupId: 'grp-project',
    patterns: [
      /orca-token-used/i,
      /orca-bot-fleet/i,
      /orca\s*插件/i,
      /pluginer/i,
      /插件开发/i,
      /插件開發/i,
      /qbibotlive/i,
      /qbiagent/i,
      /sonamesh/i,
      /monitor-agent/i,
      /ailepro-rn/i,
      /gitlab\s*專案/i,
      /gitlab\s*项目/i,
      /只负责\s*`?[a-z0-9_-]+`?\s*仓库/i,
      /維護.*專案/i,
      /维护.*项目/i
    ]
  }
]

export function classifyBotDeterministic(
  bot: ClassifiableBot,
  availableGroupIds?: ReadonlySet<string>
): string {
  // Prioritize identity & opening role definition before later collaboration notes (e.g. mentions of @Evaluator / @PR)
  const primaryHaystack = `${bot.name}\n${bot.dirName}\n${bot.specialty ?? ''}\n${bot.soulSnippet.slice(0, 280)}`
  for (const rule of CLASSIFICATION_RULES) {
    if (availableGroupIds && !availableGroupIds.has(rule.groupId)) continue
    if (rule.patterns.some((pattern) => pattern.test(primaryHaystack))) {
      return rule.groupId
    }
  }
  const fullHaystack = `${primaryHaystack}\n${bot.soulSnippet}`
  for (const rule of CLASSIFICATION_RULES) {
    if (availableGroupIds && !availableGroupIds.has(rule.groupId)) continue
    if (rule.patterns.some((pattern) => pattern.test(fullHaystack))) {
      return rule.groupId
    }
  }
  return UNCATEGORIZED_GROUP_ID
}

export function cloneGroupsStore(store: FleetGroupsStoreV1): FleetGroupsStoreV1 {
  const assignments: Record<string, FleetGroupAssignment> = {}
  for (const [botId, entry] of Object.entries(store.assignments)) {
    assignments[botId] = { groupId: entry.groupId, locked: Boolean(entry.locked) }
  }
  return {
    version: 1,
    groups: store.groups.map((g) => {
      const copy: FleetGroup = {
        id: g.id,
        name: g.name,
        order: g.order,
        isCustom: Boolean(g.isCustom)
      }
      if (g.isCustomName) copy.isCustomName = true
      if (g.isSystemDefault) copy.isSystemDefault = true
      return copy
    }),
    assignments,
    autoBannerDismissed: Boolean(store.autoBannerDismissed),
    expandedGroupId: store.expandedGroupId ?? null
  }
}

function ensureSystemDefaultGroup(groups: FleetGroup[]): FleetGroup[] {
  const seen = new Set<string>()
  const cleaned: FleetGroup[] = []
  for (const g of groups) {
    if (!g || typeof g.id !== 'string' || !g.id.trim() || seen.has(g.id)) continue
    seen.add(g.id)
    const id = g.id.trim()
    const item: FleetGroup = {
      id,
      name: typeof g.name === 'string' && g.name.trim() ? g.name.trim() : id,
      order: typeof g.order === 'number' && Number.isFinite(g.order) ? g.order : cleaned.length,
      isCustom: Boolean(g.isCustom)
    }
    if (g.isCustomName) item.isCustomName = true
    if (id === UNCATEGORIZED_GROUP_ID) {
      item.isSystemDefault = true
    }
    cleaned.push(item)
  }
  if (!seen.has(UNCATEGORIZED_GROUP_ID)) {
    cleaned.push({
      id: UNCATEGORIZED_GROUP_ID,
      name: '未分類',
      order: 99,
      isCustom: false,
      isSystemDefault: true
    })
  }
  cleaned.sort((a, b) => a.order - b.order || a.name.localeCompare(b.name))
  return cleaned
}

export function createInitialGroupsStore(bots: readonly ClassifiableBot[]): FleetGroupsStoreV1 {
  const groups = DEFAULT_GROUPS.map((g) => ({ ...g }))
  const validIds = new Set(groups.map((g) => g.id))
  const assignments: Record<string, FleetGroupAssignment> = {}
  for (const bot of bots) {
    assignments[bot.id] = {
      groupId: classifyBotDeterministic(bot, validIds),
      locked: false
    }
  }
  return {
    version: 1,
    groups,
    assignments,
    autoBannerDismissed: false,
    expandedGroupId: null
  }
}

export function reconcileGroupsStore(
  raw: unknown,
  bots: readonly ClassifiableBot[]
): FleetGroupsStoreV1 {
  if (!raw || typeof raw !== 'object' || (raw as { version?: unknown }).version !== 1) {
    return createInitialGroupsStore(bots)
  }

  const candidate = raw as Partial<FleetGroupsStoreV1>
  const groups = ensureSystemDefaultGroup(
    Array.isArray(candidate.groups) && candidate.groups.length > 0
      ? candidate.groups
      : DEFAULT_GROUPS.map((g) => ({ ...g }))
  )
  const validGroupIds = new Set(groups.map((g) => g.id))

  const rawAssignments =
    candidate.assignments && typeof candidate.assignments === 'object' ? candidate.assignments : {}
  const assignments: Record<string, FleetGroupAssignment> = {}
  const liveBotIds = new Set(bots.map((b) => b.id))

  // Preserve assignments for offline bots (clamping invalid groupIds to uncategorized)
  for (const [botId, rawEntry] of Object.entries(rawAssignments)) {
    if (!rawEntry || typeof rawEntry !== 'object') continue
    if (liveBotIds.has(botId)) continue
    const entry = rawEntry as Partial<FleetGroupAssignment>
    const groupId =
      typeof entry.groupId === 'string' && validGroupIds.has(entry.groupId)
        ? entry.groupId
        : UNCATEGORIZED_GROUP_ID
    assignments[botId] = {
      groupId,
      locked: Boolean(entry.locked)
    }
  }

  // Reconcile live bots: preserve valid groupIds, safely move locked bots with missing groups
  // to uncategorized, and deterministically reclassify unlocked bots with missing/absent groups
  for (const bot of bots) {
    const rawEntry = rawAssignments[bot.id] as Partial<FleetGroupAssignment> | undefined
    if (!rawEntry || typeof rawEntry !== 'object') {
      assignments[bot.id] = {
        groupId: classifyBotDeterministic(bot, validGroupIds),
        locked: false
      }
      continue
    }
    const locked = Boolean(rawEntry.locked)
    const hasValidGroup = typeof rawEntry.groupId === 'string' && validGroupIds.has(rawEntry.groupId)
    if (hasValidGroup) {
      assignments[bot.id] = { groupId: rawEntry.groupId as string, locked }
    } else if (locked) {
      assignments[bot.id] = { groupId: UNCATEGORIZED_GROUP_ID, locked: true }
    } else {
      assignments[bot.id] = {
        groupId: classifyBotDeterministic(bot, validGroupIds),
        locked: false
      }
    }
  }

  const expandedGroupId =
    typeof candidate.expandedGroupId === 'string' && validGroupIds.has(candidate.expandedGroupId)
      ? candidate.expandedGroupId
      : null

  return {
    version: 1,
    groups,
    assignments,
    autoBannerDismissed: Boolean(candidate.autoBannerDismissed),
    expandedGroupId
  }
}

export function moveBotToGroup(
  store: FleetGroupsStoreV1,
  botId: string,
  targetGroupId: string,
  lock = true
): { nextStore: FleetGroupsStoreV1; previousStore: FleetGroupsStoreV1; changed: boolean } {
  const previousStore = cloneGroupsStore(store)
  const nextStore = cloneGroupsStore(store)
  const groupExists = nextStore.groups.some((g) => g.id === targetGroupId)
  if (!groupExists) {
    return { nextStore: previousStore, previousStore, changed: false }
  }
  const cur = nextStore.assignments[botId]
  if (cur && cur.groupId === targetGroupId && cur.locked === lock) {
    return { nextStore, previousStore, changed: false }
  }
  nextStore.assignments[botId] = { groupId: targetGroupId, locked: lock }
  return { nextStore, previousStore, changed: true }
}

export function unlockBot(
  store: FleetGroupsStoreV1,
  botId: string,
  bots: readonly ClassifiableBot[]
): { nextStore: FleetGroupsStoreV1; previousStore: FleetGroupsStoreV1 } {
  const previousStore = cloneGroupsStore(store)
  const nextStore = cloneGroupsStore(store)
  const validIds = new Set(nextStore.groups.map((g) => g.id))
  const bot = bots.find((b) => b.id === botId)
  const targetGroupId = bot ? classifyBotDeterministic(bot, validIds) : UNCATEGORIZED_GROUP_ID
  nextStore.assignments[botId] = {
    groupId: validIds.has(targetGroupId) ? targetGroupId : UNCATEGORIZED_GROUP_ID,
    locked: false
  }
  return { nextStore, previousStore }
}

export function createCustomGroup(
  store: FleetGroupsStoreV1,
  rawName: string,
  moveBotId?: string
): { nextStore: FleetGroupsStoreV1; previousStore: FleetGroupsStoreV1; groupId: string | null } {
  const previousStore = cloneGroupsStore(store)
  const name = rawName.trim().slice(0, 32)
  if (!name) {
    return { nextStore: previousStore, previousStore, groupId: null }
  }
  const nextStore = cloneGroupsStore(store)
  const nonDefaultOrders = nextStore.groups
    .filter((g) => g.id !== UNCATEGORIZED_GROUP_ID)
    .map((g) => g.order)
  const maxOrder = nonDefaultOrders.length > 0 ? Math.max(...nonDefaultOrders) : -1
  const baseSlug =
    name
      .toLowerCase()
      .replace(/[^a-z0-9\u4e00-\u9fff]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 18) || 'group'
  let groupId = `grp-custom-${baseSlug}`
  let suffix = 2
  while (nextStore.groups.some((g) => g.id === groupId)) {
    groupId = `grp-custom-${baseSlug}-${suffix}`
    suffix += 1
  }

  nextStore.groups.push({
    id: groupId,
    name,
    order: maxOrder + 1,
    isCustom: true
  })
  nextStore.groups = ensureSystemDefaultGroup(nextStore.groups)

  if (moveBotId) {
    nextStore.assignments[moveBotId] = { groupId, locked: true }
  }
  return { nextStore, previousStore, groupId }
}

export function renameGroup(
  store: FleetGroupsStoreV1,
  groupId: string,
  rawName: string
): { nextStore: FleetGroupsStoreV1; previousStore: FleetGroupsStoreV1; ok: boolean } {
  const previousStore = cloneGroupsStore(store)
  const name = rawName.trim().slice(0, 32)
  if (!name || groupId === UNCATEGORIZED_GROUP_ID) {
    return { nextStore: previousStore, previousStore, ok: false }
  }
  const nextStore = cloneGroupsStore(store)
  const target = nextStore.groups.find((g) => g.id === groupId)
  if (!target) return { nextStore: previousStore, previousStore, ok: false }
  target.name = name
  target.isCustomName = true
  return { nextStore, previousStore, ok: true }
}

export function deleteGroup(
  store: FleetGroupsStoreV1,
  groupId: string,
  bots: readonly ClassifiableBot[]
): { nextStore: FleetGroupsStoreV1; previousStore: FleetGroupsStoreV1; ok: boolean } {
  const previousStore = cloneGroupsStore(store)
  if (groupId === UNCATEGORIZED_GROUP_ID) {
    return { nextStore: previousStore, previousStore, ok: false }
  }
  const nextStore = cloneGroupsStore(store)
  const existed = nextStore.groups.some((g) => g.id === groupId)
  if (!existed) return { nextStore: previousStore, previousStore, ok: false }

  nextStore.groups = ensureSystemDefaultGroup(nextStore.groups.filter((g) => g.id !== groupId))
  const validIds = new Set(nextStore.groups.map((g) => g.id))
  const botById = new Map(bots.map((b) => [b.id, b]))

  for (const [botId, entry] of Object.entries(nextStore.assignments)) {
    if (entry.groupId !== groupId) continue
    if (entry.locked) {
      // Locked bots safely move to Uncategorized and keep lock so recompute won't override them
      nextStore.assignments[botId] = { groupId: UNCATEGORIZED_GROUP_ID, locked: true }
    } else {
      const bot = botById.get(botId)
      const reclassified = bot ? classifyBotDeterministic(bot, validIds) : UNCATEGORIZED_GROUP_ID
      nextStore.assignments[botId] = {
        groupId: validIds.has(reclassified) ? reclassified : UNCATEGORIZED_GROUP_ID,
        locked: false
      }
    }
  }

  // Ensure every live bot still has a valid assignment (0 bot loss invariant)
  for (const bot of bots) {
    if (!nextStore.assignments[bot.id]) {
      nextStore.assignments[bot.id] = {
        groupId: classifyBotDeterministic(bot, validIds),
        locked: false
      }
    }
  }

  if (nextStore.expandedGroupId === groupId) {
    nextStore.expandedGroupId = null
  }
  return { nextStore, previousStore, ok: true }
}

export function recomputeUnlockedBots(
  store: FleetGroupsStoreV1,
  bots: readonly ClassifiableBot[]
): { nextStore: FleetGroupsStoreV1; previousStore: FleetGroupsStoreV1 } {
  const previousStore = cloneGroupsStore(store)
  const nextStore = cloneGroupsStore(store)
  const validIds = new Set(nextStore.groups.map((g) => g.id))

  for (const bot of bots) {
    const existing = nextStore.assignments[bot.id]
    if (existing?.locked) {
      // 100% skip locked bots
      continue
    }
    nextStore.assignments[bot.id] = {
      groupId: classifyBotDeterministic(bot, validIds),
      locked: false
    }
  }
  return { nextStore, previousStore }
}
