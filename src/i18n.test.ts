import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import {
  MESSAGES,
  SUPPORTED_LOCALES,
  detectLocaleFromTag,
  getLocalizedGroupName,
  getMessages,
  resolveHostLocale
} from './panel/i18n.ts'

describe('i18n: tri-locale completeness, Orca host locale detection, custom group preservation, running badge phrasing', () => {
  it('has 100% key parity and non-empty values across en, zh-TW, and zh-CN', () => {
    const enKeys = Object.keys(MESSAGES.en).sort()
    assert.ok(enKeys.length > 40, 'Expected rich UI message catalog')

    for (const locale of SUPPORTED_LOCALES) {
      const bundle = MESSAGES[locale]
      assert.deepEqual(
        Object.keys(bundle).sort(),
        enKeys,
        `Key mismatch between en and ${locale}`
      )
      for (const key of enKeys) {
        const val = (bundle as unknown as Record<string, unknown>)[key]
        if (typeof val === 'string') {
          assert.ok(val.trim().length > 0, `Empty string for ${locale}.${key}`)
        } else if (typeof val === 'function') {
          const sample = (val as (...args: unknown[]) => string)('Sample', 2)
          assert.equal(typeof sample, 'string')
          assert.ok(sample.trim().length > 0, `Empty formatted string for ${locale}.${key}`)
        } else {
          assert.fail(`Unexpected value type for ${locale}.${key}`)
        }
      }
    }
  })

  it('auto-detects zh-TW, zh-CN, and en fallback with official orca.locale precedence', () => {
    assert.equal(detectLocaleFromTag('zh-Hant'), 'zh-TW')
    assert.equal(detectLocaleFromTag('zh-Hant-TW'), 'zh-TW')
    assert.equal(detectLocaleFromTag('zh-TW'), 'zh-TW')
    assert.equal(detectLocaleFromTag('zh-HK'), 'zh-TW')
    assert.equal(detectLocaleFromTag('zh-MO'), 'zh-TW')

    assert.equal(detectLocaleFromTag('zh-Hans'), 'zh-CN')
    assert.equal(detectLocaleFromTag('zh-CN'), 'zh-CN')
    assert.equal(detectLocaleFromTag('zh-SG'), 'zh-CN')
    assert.equal(detectLocaleFromTag('zh'), 'zh-CN')

    assert.equal(detectLocaleFromTag('en'), 'en')
    assert.equal(detectLocaleFromTag('en-US'), 'en')
    assert.equal(detectLocaleFromTag('ja-JP'), 'en')
    assert.equal(detectLocaleFromTag(''), 'en')
    assert.equal(detectLocaleFromTag(null), 'en')

    // Host API orca.locale wins over document.documentElement.lang and navigator.language
    assert.equal(
      resolveHostLocale({
        orcaLocale: 'en-US',
        documentLang: 'zh-TW',
        navigatorLanguage: 'zh-CN'
      }),
      'en'
    )
    assert.equal(
      resolveHostLocale({
        orcaLocale: '',
        documentLang: 'zh-Hant',
        navigatorLanguage: 'en-US'
      }),
      'zh-TW'
    )
    assert.equal(
      resolveHostLocale({
        orcaLocale: null,
        documentLang: '',
        navigatorLanguage: 'zh-CN'
      }),
      'zh-CN'
    )
    assert.equal(resolveHostLocale({}), 'en')
  })

  it('localizes built-in default group names dynamically while preserving custom and renamed group names', () => {
    const builtinSipx = { id: 'grp-sipx', name: 'SIPX 專案線', isCustom: false }
    assert.equal(getLocalizedGroupName(builtinSipx, 'en'), 'SIPX Line')
    assert.equal(getLocalizedGroupName(builtinSipx, 'zh-TW'), 'SIPX 專案線')
    assert.equal(getLocalizedGroupName(builtinSipx, 'zh-CN'), 'SIPX 项目线')

    const builtinUncat = { id: 'grp-uncategorized', name: '未分類', isCustom: false }
    assert.equal(getLocalizedGroupName(builtinUncat, 'en'), 'Other')
    assert.equal(getLocalizedGroupName(builtinUncat, 'zh-TW'), '未分類')
    assert.equal(getLocalizedGroupName(builtinUncat, 'zh-CN'), '未分类')

    // Custom user-created group must NEVER be overridden
    const customGrp = { id: 'grp-custom-core', name: 'My Core Squad', isCustom: true }
    assert.equal(getLocalizedGroupName(customGrp, 'en'), 'My Core Squad')
    assert.equal(getLocalizedGroupName(customGrp, 'zh-TW'), 'My Core Squad')
    assert.equal(getLocalizedGroupName(customGrp, 'zh-CN'), 'My Core Squad')

    // Built-in group manually renamed by user (isCustomName: true) must NEVER be overridden
    const renamedBuiltin = {
      id: 'grp-sipx',
      name: 'PBX 戰隊',
      isCustom: false,
      isCustomName: true
    }
    assert.equal(getLocalizedGroupName(renamedBuiltin, 'en'), 'PBX 戰隊')
    assert.equal(getLocalizedGroupName(renamedBuiltin, 'zh-CN'), 'PBX 戰隊')
  })

  it('renders plain multi-language running count badges instead of ambiguous Nw suffix', () => {
    assert.equal(getMessages('en').badgeRunningCount(1), '1 run')
    assert.equal(getMessages('en').badgeRunningCount(3), '3 runs')
    assert.equal(getMessages('zh-TW').badgeRunningCount(1), '執行 1')
    assert.equal(getMessages('zh-TW').badgeRunningCount(2), '執行 2')
    assert.equal(getMessages('zh-CN').badgeRunningCount(1), '运行 1')
    assert.equal(getMessages('zh-CN').badgeRunningCount(2), '运行 2')
  })

  it('renders tri-locale Waiting target, Planned count, and Error badges concisely', () => {
    assert.equal(getMessages('en').badgeWaitingTarget('UI/UX'), 'Wait UI/UX')
    assert.equal(getMessages('zh-TW').badgeWaitingTarget('UI/UX'), '等 UI/UX')
    assert.equal(getMessages('zh-CN').badgeWaitingTarget('UI/UX'), '等 UI/UX')

    assert.equal(getMessages('en').badgePlannedCount(2), '2 plan')
    assert.equal(getMessages('zh-TW').badgePlannedCount(2), '計劃 2')
    assert.equal(getMessages('zh-CN').badgePlannedCount(2), '计划 2')

    assert.equal(getMessages('en').badgeError, 'Error')
    assert.equal(getMessages('zh-TW').badgeError, '異常')
    assert.equal(getMessages('zh-CN').badgeError, '异常')
  })

  it('covers v0.2b segmented mode switcher, 4-theme dropdown, CVD AAA capsules, and 3D detail labels across all 3 locales', () => {
    assert.equal(getMessages('en').modeFleetOverview, 'Fleet')
    assert.equal(getMessages('en').modeSquadCollab, 'Squad')
    assert.equal(getMessages('en').modeSquadCollabCount(3), 'Squad 3')

    assert.equal(getMessages('zh-TW').modeFleetOverview, '艦隊')
    assert.equal(getMessages('zh-TW').modeSquadCollab, '戰隊')
    assert.equal(getMessages('zh-TW').modeSquadCollabCount(3), '戰隊 3')

    assert.equal(getMessages('zh-CN').modeFleetOverview, '舰队')
    assert.equal(getMessages('zh-CN').modeSquadCollab, '战队')
    assert.equal(getMessages('zh-CN').modeSquadCollabCount(3), '战队 3')

    // 4-theme labels across en / zh-TW / zh-CN
    assert.equal(getMessages('en').themeGlass, 'Liquid Glass')
    assert.equal(getMessages('zh-TW').themeGlass, '液態玻璃')
    assert.equal(getMessages('zh-CN').themeGlass, '液态玻璃')
    assert.equal(getMessages('en').themeCvdFull, 'Color-Safe AAA')
    assert.equal(getMessages('zh-TW').themeCvdFull, '色弱友善 AAA')
    assert.equal(getMessages('zh-CN').themeCvdFull, '色弱友善 AAA')

    // CVD explicit text capsules
    assert.equal(getMessages('en').cvdBadgeNeedsYou, 'ACTION')
    assert.equal(getMessages('zh-TW').cvdBadgeNeedsYou, '待處理')
    assert.equal(getMessages('zh-CN').cvdBadgeNeedsYou, '待处理')
    assert.equal(getMessages('en').cvdBadgeError, 'ERR')
    assert.equal(getMessages('zh-TW').cvdBadgeError, '錯誤')
    assert.equal(getMessages('zh-CN').cvdBadgeError, '错误')

    assert.equal(getMessages('en').detailEmptyStandby, 'Standing by')
    assert.equal(getMessages('zh-TW').detailEmptyStandby, '目前待命')
    assert.equal(getMessages('zh-CN').detailEmptyStandby, '目前待命')

    assert.equal(getMessages('en').detailCtaHomeChat, 'Open Home Chat ↗')
    assert.equal(getMessages('zh-TW').detailCtaHomeChat, '進入 Home Chat ↗')
    assert.equal(getMessages('zh-CN').detailCtaHomeChat, '进入 Home Chat ↗')
  })
})
