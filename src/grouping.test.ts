import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import {
  UNCATEGORIZED_GROUP_ID,
  type ClassifiableBot,
  classifyBotDeterministic,
  createCustomGroup,
  createInitialGroupsStore,
  deleteGroup,
  moveBotToGroup,
  recomputeUnlockedBots,
  reconcileGroupsStore,
  renameGroup,
  unlockBot
} from './grouping.ts'

const SAMPLE_BOTS: ClassifiableBot[] = [
  {
    id: 'b-sipx',
    dirName: 'sipx-agent',
    name: 'sipx agent',
    soulSnippet: '# sipx agent\n只负责 ai3-sipx 仓库的问题排查与修复'
  },
  {
    id: 'b-sipx-next',
    dirName: 'sipx-next-agent',
    name: 'sipx-next agent',
    soulSnippet: '# sipx-next agent\n專責下一代 IP-PBX 交換機 sipx-next'
  },
  {
    id: 'b-release',
    dirName: 'release',
    name: 'Release 发布师',
    soulSnippet: '# Release 发布师\n專責 ai3-sipx 集中併版與發版'
  },
  {
    id: 'b-plugin',
    dirName: 'o',
    name: 'orca pluginer',
    soulSnippet: '# 插件开发者\n負責維護 Orca 插件相關倉庫 orca-token-used'
  },
  {
    id: 'b-eval',
    dirName: 'evaluator',
    name: 'Evaluator',
    soulSnippet: '# Evaluator\n跨專案獨立評估者'
  },
  {
    id: 'b-pr',
    dirName: 'pr',
    name: 'PR 审查员',
    soulSnippet: '# PR 审查员\n专门对各种 repo 提交的 PR / MR 进行代码审查'
  },
  {
    id: 'b-loki',
    dirName: 'loki',
    name: 'Loki',
    soulSnippet: '# Loki\n透過 AilePro 橋接服務與 bots 乐园 群組連線的對話機器人'
  },
  {
    id: 'b-team-skill',
    dirName: 'team-skill',
    name: 'team-skill',
    soulSnippet: '# team-skill\n透過 AilePro 橋接服務與 bots 乐园 群組連線的對話機器人'
  },
  {
    id: 'b-mystery',
    dirName: 'mystery',
    name: 'Mystery Bot',
    soulSnippet: 'Just hanging out doing random chores.'
  }
]

describe('grouping: deterministic auto-classification, manual locks, and zero-loss deletion', () => {
  it('deterministically classifies bots from SOUL.md & bot metadata into expected groups', () => {
    assert.equal(classifyBotDeterministic(SAMPLE_BOTS[0]), 'grp-sipx')
    assert.equal(classifyBotDeterministic(SAMPLE_BOTS[1]), 'grp-sipx')
    assert.equal(classifyBotDeterministic(SAMPLE_BOTS[2]), 'grp-sipx')
    assert.equal(classifyBotDeterministic(SAMPLE_BOTS[3]), 'grp-project')
    assert.equal(classifyBotDeterministic(SAMPLE_BOTS[4]), 'grp-staff')
    assert.equal(classifyBotDeterministic(SAMPLE_BOTS[5]), 'grp-staff')
    assert.equal(classifyBotDeterministic(SAMPLE_BOTS[6]), 'grp-bridge')
    assert.equal(classifyBotDeterministic(SAMPLE_BOTS[7]), 'grp-bridge')
    assert.equal(classifyBotDeterministic(SAMPLE_BOTS[8]), UNCATEGORIZED_GROUP_ID)

    // Deterministic across repeated runs
    const run1 = createInitialGroupsStore(SAMPLE_BOTS)
    const run2 = createInitialGroupsStore(SAMPLE_BOTS)
    assert.deepEqual(run1.assignments, run2.assignments)
  })

  it('preserves manual locks across recomputeUnlockedBots and restart reconciliation', () => {
    const initial = createInitialGroupsStore(SAMPLE_BOTS)
    // Manually move sipx agent into 跨專案幕僚 (auto-locks)
    const moved = moveBotToGroup(initial, 'b-sipx', 'grp-staff', true)
    assert.equal(moved.changed, true)
    assert.equal(moved.nextStore.assignments['b-sipx'].groupId, 'grp-staff')
    assert.equal(moved.nextStore.assignments['b-sipx'].locked, true)

    // Unlocked bot manually tampered without lock should be fixed by recompute
    moved.nextStore.assignments['b-eval'] = { groupId: 'grp-project', locked: false }

    // Recompute unlocked must 100% skip locked b-sipx and fix unlocked b-eval
    const recomputed = recomputeUnlockedBots(moved.nextStore, SAMPLE_BOTS)
    assert.equal(recomputed.nextStore.assignments['b-sipx'].groupId, 'grp-staff')
    assert.equal(recomputed.nextStore.assignments['b-sipx'].locked, true)
    assert.equal(recomputed.nextStore.assignments['b-eval'].groupId, 'grp-staff')
    assert.equal(recomputed.nextStore.assignments['b-eval'].locked, false)

    // Simulate plugin restart (JSON round-trip + reconcileGroupsStore)
    const persisted = JSON.parse(JSON.stringify(recomputed.nextStore))
    const reloaded = reconcileGroupsStore(persisted, SAMPLE_BOTS)
    assert.equal(reloaded.assignments['b-sipx'].groupId, 'grp-staff')
    assert.equal(reloaded.assignments['b-sipx'].locked, true)

    // Unlocking restores automatic rule
    const unlocked = unlockBot(reloaded, 'b-sipx', SAMPLE_BOTS)
    assert.equal(unlocked.nextStore.assignments['b-sipx'].groupId, 'grp-sipx')
    assert.equal(unlocked.nextStore.assignments['b-sipx'].locked, false)
  })

  it('deletes a group with 0 bot loss: auto bots recompute, locked bots safely move to 未分類, and undo restores cleanly', () => {
    const initial = createInitialGroupsStore(SAMPLE_BOTS)
    const created = createCustomGroup(initial, '核心專案', 'b-plugin')
    assert.ok(created.groupId)
    // b-plugin is locked in custom group; put b-sipx unlocked in the same custom group
    created.nextStore.assignments['b-sipx'] = { groupId: created.groupId!, locked: false }

    const deleted = deleteGroup(created.nextStore, created.groupId!, SAMPLE_BOTS)
    assert.equal(deleted.ok, true)

    // 0 bots lost: every sample bot still has a valid group
    const validGroupIds = new Set(deleted.nextStore.groups.map((g) => g.id))
    for (const bot of SAMPLE_BOTS) {
      const a = deleted.nextStore.assignments[bot.id]
      assert.ok(a, `Missing assignment for ${bot.id}`)
      assert.ok(validGroupIds.has(a.groupId), `Invalid groupId ${a.groupId} for ${bot.id}`)
    }

    // Locked bot safely moves to 未分類 and stays locked
    assert.equal(deleted.nextStore.assignments['b-plugin'].groupId, UNCATEGORIZED_GROUP_ID)
    assert.equal(deleted.nextStore.assignments['b-plugin'].locked, true)
    // Auto bot recomputes back to its deterministic rule (grp-sipx)
    assert.equal(deleted.nextStore.assignments['b-sipx'].groupId, 'grp-sipx')
    assert.equal(deleted.nextStore.assignments['b-sipx'].locked, false)

    // Undo token restores exact pre-delete state
    assert.equal(deleted.previousStore.assignments['b-plugin'].groupId, created.groupId)

    // Cannot delete or rename system default 未分類
    const denyDel = deleteGroup(deleted.nextStore, UNCATEGORIZED_GROUP_ID, SAMPLE_BOTS)
    assert.equal(denyDel.ok, false)
    const denyRen = renameGroup(deleted.nextStore, UNCATEGORIZED_GROUP_ID, '其他')
    assert.equal(denyRen.ok, false)

    // Strict JSON invariant: Orca storage/RPC rejects any object property whose value is `undefined`
    const assertStrictJson = (val: unknown, trail = 'root'): void => {
      assert.notEqual(val, undefined, `Found non-JSON undefined at ${trail}`)
      if (Array.isArray(val)) {
        val.forEach((item, idx) => assertStrictJson(item, `${trail}[${idx}]`))
      } else if (val && typeof val === 'object') {
        for (const [k, v] of Object.entries(val)) {
          assertStrictJson(v, `${trail}.${k}`)
        }
      }
    }
    assertStrictJson(deleted.nextStore)
    assertStrictJson(reconcileGroupsStore(deleted.nextStore, SAMPLE_BOTS))
  })

  it('reconciles bots referencing missing persisted groups: unlocked bots reclassify deterministically, locked bots stay in 未分類', () => {
    const base = createInitialGroupsStore(SAMPLE_BOTS)
    const corrupted = {
      ...base,
      assignments: {
        ...base.assignments,
        'b-sipx': { groupId: 'grp-vanished-custom', locked: false },
        'b-plugin': { groupId: 'grp-vanished-custom', locked: true }
      }
    }
    const reconciled = reconcileGroupsStore(corrupted, SAMPLE_BOTS)
    assert.equal(reconciled.assignments['b-sipx'].groupId, 'grp-sipx')
    assert.equal(reconciled.assignments['b-sipx'].locked, false)
    assert.equal(reconciled.assignments['b-plugin'].groupId, UNCATEGORIZED_GROUP_ID)
    assert.equal(reconciled.assignments['b-plugin'].locked, true)

    // Renaming a built-in group sets isCustomName=true and preserves it across reconciliation
    const renamed = renameGroup(reconciled, 'grp-sipx', 'My Custom SIPX')
    assert.equal(renamed.ok, true)
    const grp = renamed.nextStore.groups.find((g) => g.id === 'grp-sipx')!
    assert.equal(grp.isCustomName, true)
    assert.equal(grp.name, 'My Custom SIPX')
    const afterRestart = reconcileGroupsStore(JSON.parse(JSON.stringify(renamed.nextStore)), SAMPLE_BOTS)
    assert.equal(afterRestart.groups.find((g) => g.id === 'grp-sipx')?.isCustomName, true)
  })
})
