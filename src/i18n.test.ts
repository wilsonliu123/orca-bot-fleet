import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import {
  type LocaleCode,
  MESSAGES,
  SUPPORTED_LOCALES,
  detectLocaleFromTag,
  getLocalizedGroupName,
  getMessages,
  normalizeLocale,
  resolveHostLocale
} from './panel/i18n.ts'

describe('i18n: 11-locale completeness, Orca host locale normalization, custom group preservation, and 340px width guards', () => {
  it('supports all 11 built-in Orca UI locales with 100% key parity and non-empty values', () => {
    assert.deepEqual(
      [...SUPPORTED_LOCALES].sort(),
      ['de', 'en', 'es', 'fr', 'ja', 'ko', 'pt', 'ru', 'tr', 'zh-CN', 'zh-TW'].sort()
    )
    assert.equal(SUPPORTED_LOCALES.length, 11)

    const enKeys = Object.keys(MESSAGES.en).sort()
    assert.ok(enKeys.length > 100, 'Expected rich UI message catalog')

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

  it('normalizes all 11 Orca locales, regional subtags, plugin:<id>/<lang> packs, and unknown fallbacks to en', () => {
    // Traditional Chinese variants
    assert.equal(normalizeLocale('zh-Hant'), 'zh-TW')
    assert.equal(normalizeLocale('zh-Hant-TW'), 'zh-TW')
    assert.equal(normalizeLocale('zh-Hant-HK'), 'zh-TW')
    assert.equal(normalizeLocale('zh-TW'), 'zh-TW')
    assert.equal(normalizeLocale('zh-HK'), 'zh-TW')
    assert.equal(normalizeLocale('zh-MO'), 'zh-TW')
    assert.equal(normalizeLocale('zh_TW'), 'zh-TW')

    // Simplified Chinese variants
    assert.equal(normalizeLocale('zh'), 'zh-CN')
    assert.equal(normalizeLocale('zh-Hans'), 'zh-CN')
    assert.equal(normalizeLocale('zh-Hans-CN'), 'zh-CN')
    assert.equal(normalizeLocale('zh-CN'), 'zh-CN')
    assert.equal(normalizeLocale('zh-SG'), 'zh-CN')
    assert.equal(normalizeLocale('zh_CN'), 'zh-CN')

    // All other built-in Orca languages + regional subtags
    assert.equal(normalizeLocale('en'), 'en')
    assert.equal(normalizeLocale('en-US'), 'en')
    assert.equal(normalizeLocale('en-GB'), 'en')
    assert.equal(normalizeLocale('ja'), 'ja')
    assert.equal(normalizeLocale('ja-JP'), 'ja')
    assert.equal(normalizeLocale('ko'), 'ko')
    assert.equal(normalizeLocale('ko-KR'), 'ko')
    assert.equal(normalizeLocale('es'), 'es')
    assert.equal(normalizeLocale('es-419'), 'es')
    assert.equal(normalizeLocale('es-ES'), 'es')
    assert.equal(normalizeLocale('fr'), 'fr')
    assert.equal(normalizeLocale('fr-CA'), 'fr')
    assert.equal(normalizeLocale('fr-FR'), 'fr')
    assert.equal(normalizeLocale('pt'), 'pt')
    assert.equal(normalizeLocale('pt-BR'), 'pt')
    assert.equal(normalizeLocale('pt-PT'), 'pt')
    assert.equal(normalizeLocale('ru'), 'ru')
    assert.equal(normalizeLocale('ru-RU'), 'ru')
    assert.equal(normalizeLocale('tr'), 'tr')
    assert.equal(normalizeLocale('tr-TR'), 'tr')
    assert.equal(normalizeLocale('de'), 'de')
    assert.equal(normalizeLocale('de-DE'), 'de')
    assert.equal(normalizeLocale('de-AT'), 'de')

    // Plugin language packs: strip plugin:<id>/<lang> prefix safely
    assert.equal(normalizeLocale('plugin:acme.i18n/ja'), 'ja')
    assert.equal(normalizeLocale('plugin:acme.i18n/pt-BR'), 'pt')
    assert.equal(normalizeLocale('plugin:community.l10n/zh-Hant'), 'zh-TW')
    assert.equal(normalizeLocale('plugin:community.l10n/zh-Hans'), 'zh-CN')
    assert.equal(normalizeLocale('plugin:community.l10n/de-CH'), 'de')
    assert.equal(normalizeLocale('plugin:community.l10n/es-419'), 'es')
    assert.equal(normalizeLocale('plugin:community.l10n/ru-RU'), 'ru')
    assert.equal(normalizeLocale('plugin:community.l10n/tr'), 'tr')
    assert.equal(normalizeLocale('plugin:community.l10n/ko-KR'), 'ko')
    assert.equal(normalizeLocale('plugin:community.l10n/fr-CA'), 'fr')

    // Unknown third-party language packs, prototype keys & malformed/empty values fall back to en
    assert.equal(normalizeLocale('plugin:community.l10n/vi'), 'en')
    assert.equal(normalizeLocale('plugin:community.l10n/ar-SA'), 'en')
    assert.equal(normalizeLocale('plugin:x/constructor'), 'en')
    assert.equal(normalizeLocale('constructor'), 'en')
    assert.equal(normalizeLocale('toString'), 'en')
    assert.equal(normalizeLocale('__proto__'), 'en')
    assert.equal(normalizeLocale('plugin:malformed/'), 'en')
    assert.equal(normalizeLocale('plugin:a/b/c'), 'en')
    assert.equal(normalizeLocale('vi-VN'), 'en')
    assert.equal(normalizeLocale('ar'), 'en')
    assert.equal(normalizeLocale('system'), 'en')
    assert.equal(normalizeLocale(''), 'en')
    assert.equal(normalizeLocale(null), 'en')
    assert.equal(normalizeLocale(undefined), 'en')

    // Backward-compatible alias
    assert.equal(detectLocaleFromTag('ja-JP'), 'ja')
    assert.equal(detectLocaleFromTag('de-DE'), 'de')

    // Host API orca.locale wins over document.documentElement.lang and navigator.language
    assert.equal(
      resolveHostLocale({
        orcaLocale: 'de-DE',
        documentLang: 'zh-TW',
        navigatorLanguage: 'zh-CN'
      }),
      'de'
    )
    // 'system' sentinel in orcaLocale falls through to documentLang / navigatorLanguage
    assert.equal(
      resolveHostLocale({
        orcaLocale: 'system',
        documentLang: 'ja-JP',
        navigatorLanguage: 'en-US'
      }),
      'ja'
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
        navigatorLanguage: 'pt-BR'
      }),
      'pt'
    )
    assert.equal(resolveHostLocale({}), 'en')
  })

  it('localizes built-in default group names across all 11 locales while preserving custom and renamed group names', () => {
    const builtinSipx = { id: 'grp-sipx', name: 'SIPX 專案線', isCustom: false }
    assert.equal(getLocalizedGroupName(builtinSipx, 'en'), 'SIPX Line')
    assert.equal(getLocalizedGroupName(builtinSipx, 'zh-TW'), 'SIPX 專案線')
    assert.equal(getLocalizedGroupName(builtinSipx, 'zh-CN'), 'SIPX 项目线')
    assert.equal(getLocalizedGroupName(builtinSipx, 'ja'), 'SIPX ライン')
    assert.equal(getLocalizedGroupName(builtinSipx, 'de'), 'SIPX-Linie')

    for (const locale of SUPPORTED_LOCALES) {
      for (const id of [
        'grp-sipx',
        'grp-project',
        'grp-staff',
        'grp-bridge',
        'grp-uncategorized'
      ]) {
        const localized = getLocalizedGroupName({ id, name: 'Fallback', isCustom: false }, locale)
        assert.ok(localized.trim().length > 0, `Missing default group name for ${locale}.${id}`)
      }
    }

    // Custom user-created group must NEVER be overridden in any locale
    const customGrp = { id: 'grp-custom-core', name: 'My Core Squad', isCustom: true }
    for (const locale of SUPPORTED_LOCALES) {
      assert.equal(getLocalizedGroupName(customGrp, locale), 'My Core Squad')
    }

    // Built-in group manually renamed by user (isCustomName: true) must NEVER be overridden
    const renamedBuiltin = {
      id: 'grp-sipx',
      name: 'PBX 戰隊',
      isCustom: false,
      isCustomName: true
    }
    for (const locale of SUPPORTED_LOCALES) {
      assert.equal(getLocalizedGroupName(renamedBuiltin, locale), 'PBX 戰隊')
    }
  })

  it('keeps topbar controls and card/CVD badges compact across all 11 locales for 340px narrow panes', () => {
    for (const locale of SUPPORTED_LOCALES) {
      const m = getMessages(locale)
      assert.ok(
        m.modeFleetOverview.length <= 7,
        `${locale}.modeFleetOverview too long (${m.modeFleetOverview})`
      )
      assert.ok(
        m.modeSquadCollab.length <= 7,
        `${locale}.modeSquadCollab too long (${m.modeSquadCollab})`
      )
      assert.ok(
        m.organize.length <= 6,
        `${locale}.organize too long (${m.organize})`
      )
      assert.ok(
        m.done.length <= 6,
        `${locale}.done too long (${m.done})`
      )
      assert.ok(
        m.recomputeUnlocked.length <= 10,
        `${locale}.recomputeUnlocked too long (${m.recomputeUnlocked})`
      )

      // Badge & CVD short-word guards
      for (const key of [
        'badgeNeedsYou',
        'badgeRunning',
        'badgeJustFinished',
        'badgeWaiting',
        'badgeError',
        'cvdBadgeNeedsYou',
        'cvdBadgeRunning',
        'cvdBadgeWaiting',
        'cvdBadgeDone',
        'cvdBadgePlanned',
        'cvdBadgeError'
      ] as const) {
        assert.ok(
          m[key].length <= 8,
          `${locale}.${key} too long for narrow badge (${m[key]})`
        )
      }
    }
  })

  it('renders plain multi-language running count, waiting target, planned count, and error badges cleanly', () => {
    assert.equal(getMessages('en').badgeRunningCount(1), '1 run')
    assert.equal(getMessages('en').badgeRunningCount(3), '3 runs')
    assert.equal(getMessages('zh-TW').badgeRunningCount(1), '執行 1')
    assert.equal(getMessages('zh-CN').badgeRunningCount(2), '运行 2')
    assert.equal(getMessages('ja').badgeRunningCount(2), '実行 2')
    assert.equal(getMessages('ko').badgeRunningCount(2), '실행 2')

    assert.equal(getMessages('en').badgeWaitingTarget('UI/UX'), 'Wait UI/UX')
    assert.equal(getMessages('zh-TW').badgeWaitingTarget('UI/UX'), '等 UI/UX')
    assert.equal(getMessages('zh-CN').badgeWaitingTarget('UI/UX'), '等 UI/UX')

    for (const locale of SUPPORTED_LOCALES) {
      const m = getMessages(locale)
      assert.ok(m.badgeRunningCount(2).includes('2'), `${locale}.badgeRunningCount missing count`)
      assert.ok(m.badgePlannedCount(3).includes('3'), `${locale}.badgePlannedCount missing count`)
      assert.ok(m.badgeWaitingTarget('PR').includes('PR'), `${locale}.badgeWaitingTarget missing target`)
    }
  })

  it('covers v0.2b segmented mode switcher, 4-theme dropdown, CVD AAA capsules, and 3D detail labels across all 11 locales', () => {
    const expectedModes: Record<LocaleCode, [string, string]> = {
      en: ['Fleet', 'Squad'],
      'zh-TW': ['艦隊', '戰隊'],
      'zh-CN': ['舰队', '战队'],
      ja: ['艦隊', '部隊'],
      ko: ['함대', '분대'],
      es: ['Flota', 'Equipo'],
      fr: ['Flotte', 'Équipe'],
      pt: ['Frota', 'Equipe'],
      ru: ['Флот', 'Отряд'],
      tr: ['Filo', 'Ekip'],
      de: ['Flotte', 'Trupp']
    }

    for (const locale of SUPPORTED_LOCALES) {
      const m = getMessages(locale)
      assert.equal(m.modeFleetOverview, expectedModes[locale][0])
      assert.equal(m.modeSquadCollab, expectedModes[locale][1])
      assert.ok(m.modeSquadCollabCount(3).includes('3'))
      assert.ok(m.themeCvdFull.includes('AAA'), `${locale}.themeCvdFull should keep AAA`)
      assert.equal(m.hubYou, 'YOU')
      // Menu actions must never mix system emojis (monochrome SVGs are rendered instead)
      for (const emoji of ['🔓', '✏️', '🗑']) {
        assert.equal(m.botMenuUnlock.includes(emoji), false, `${locale}.botMenuUnlock must not contain ${emoji}`)
        assert.equal(m.groupMenuRename.includes(emoji), false, `${locale}.groupMenuRename must not contain ${emoji}`)
        assert.equal(m.groupMenuDelete.includes(emoji), false, `${locale}.groupMenuDelete must not contain ${emoji}`)
      }
    }

    // zh-TW terminology consistency: unified 待拍板 + full-width ellipsis …
    const tw = getMessages('zh-TW')
    assert.equal(tw.badgeNeedsYou, '待拍板')
    assert.equal(tw.cvdBadgeNeedsYou, '待拍板')
    assert.ok(tw.standbyNoNeedsYou.includes('待拍板'), 'zh-TW standbyNoNeedsYou must use 待拍板')
    assert.equal(tw.standbyNoNeedsYou.includes('Needs you'), false)
    assert.ok(tw.searchPlaceholder.endsWith('…'), 'zh-TW searchPlaceholder must use full-width ellipsis …')
    assert.equal(tw.searchPlaceholder.includes('...'), false, 'zh-TW searchPlaceholder must not use ASCII ...')
  })
})
