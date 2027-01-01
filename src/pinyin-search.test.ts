import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import type { FleetBotNode, FleetNeedsYouItem, FleetWorkerNode } from './protocol.ts'
import { filterSearchBots } from './panel/app.ts'
import { getPinyinIndex, pinyinMatch } from './panel/pinyin.ts'

function bot(id: string, name: string, extra: Partial<FleetBotNode> = {}): FleetBotNode {
  return {
    id,
    dirName: id,
    name,
    agent: 'claude',
    workspaceListId: null,
    path: `/bots/${id}`,
    avatarKey: null,
    avatarColor: null,
    groupId: 'g',
    groupLocked: false,
    state: 'idle',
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
    lastActivityAt: 0,
    justFinishedAt: null,
    specialty: '',
    ...extra
  }
}

function worker(taskTitle: string, name = 'w'): FleetWorkerNode {
  return {
    id: `w-${taskTitle}`,
    workspaceListId: null,
    worktreeId: null,
    path: '/w',
    name,
    repo: null,
    branch: null,
    agent: null,
    state: 'working',
    taskTitle,
    terminalId: null,
    dispatchId: null,
    taskId: null,
    prLink: null,
    lastActivityAt: 0
  } as FleetWorkerNode
}

function ny(title: string, question: string | null = null): FleetNeedsYouItem {
  return { uid: `ny-${title}`, number: 1, title, question, chatId: null, chatKind: null, prLink: null }
}

const BOTS: FleetBotNode[] = [
  bot('assistant', '项目助理'),
  bot('trainer', 'Bot 训练师'),
  bot('trainer-tw', '訓練師'),
  bot('reviewer', 'Code Reviewer', { specialty: 'PR review' })
]

const ids = (q: string, bots: readonly FleetBotNode[] = BOTS) => filterSearchBots(bots, q).map((b) => b.id)

describe('pinyin search: filterSearchBots', () => {
  it('S1 full pinyin, case-insensitive, spaces optional', () => {
    for (const q of ['zhuli', 'ZhuLi', 'zhu li', ' ZHU  LI ']) assert.deepEqual(ids(q), ['assistant'], q)
    for (const q of ['xunlianshi', 'XunLianShi', 'xun lian shi']) {
      assert.deepEqual(ids(q), ['trainer', 'trainer-tw'], q)
    }
  })

  it('S2 initials', () => {
    assert.deepEqual(ids('zl'), ['assistant'])
    assert.deepEqual(ids('xls'), ['trainer', 'trainer-tw'])
  })

  it('S3 Traditional characters hit the same pinyin', () => {
    const tw = [bot('tw', '訓練師'), bot('tw2', '專案助理')]
    assert.deepEqual(ids('xunlianshi', tw), ['tw'])
    assert.deepEqual(ids('xls', tw), ['tw'])
    assert.deepEqual(ids('zhuanan', tw), ['tw2'])
    assert.deepEqual(ids('zl', tw), ['tw2'])
  })

  it('S4 mixed Chinese/English names and unchanged plain searches', () => {
    assert.deepEqual(ids('Bot xunlian'), ['trainer'])
    assert.deepEqual(ids('botxls'), ['trainer'])
    assert.deepEqual(ids('训练'), ['trainer'])
    assert.deepEqual(ids('訓練'), ['trainer-tw'])
    assert.deepEqual(ids('bot'), ['trainer'])
    assert.deepEqual(ids('review'), ['reviewer'])
    assert.deepEqual(ids(''), BOTS.map((b) => b.id))
    assert.deepEqual(ids('   '), BOTS.map((b) => b.id))
  })

  it('S4n pinyin path never widens pure-Latin text matches', () => {
    assert.deepEqual(ids('coderev'), [])
    assert.deepEqual(ids('prreview'), [])
    assert.equal(pinyinMatch('Code Reviewer', 'coderev'), false)
    assert.equal(pinyinMatch('Code Reviewer 助理', 'coderev'), false)
    assert.equal(pinyinMatch('Code Reviewer 助理', 'reviewerzl'), true)
  })

  it('S5 applies to every searched field', () => {
    const bots = [
      bot('task', 'Alpha', { workers: [worker('修复登录问题')] }),
      bot('nyTitle', 'Beta', { needsYouItems: [ny('是否发布新版')] }),
      bot('nyQuestion', 'Gamma', { needsYouItems: [ny('x', '要不要合并')] }),
      bot('spec', 'Delta', { specialty: '前端设计' }),
      bot('wname', 'Epsilon', { workers: [worker('t', '小王')] })
    ]
    assert.deepEqual(ids('xiufu', bots), ['task'])
    assert.deepEqual(ids('fabu', bots), ['nyTitle'])
    assert.deepEqual(ids('hebing', bots), ['nyQuestion'])
    assert.deepEqual(ids('qdsj', bots), ['spec'])
    assert.deepEqual(ids('xiaowang', bots), ['wname'])
  })

  it('S5c pinyin tokens are cached per text (not recomputed per keystroke)', () => {
    const a = getPinyinIndex('Bot 训练师')
    assert.equal(getPinyinIndex('Bot 训练师'), a)
    for (const q of ['x', 'xu', 'xun', 'xunl']) pinyinMatch('Bot 训练师', q)
    assert.equal(getPinyinIndex('Bot 训练师'), a)
  })

  it('S6 polyphones match loosely (never miss a reading)', () => {
    const cases: Array<[string, string[]]> = [
      ['银行', ['yinhang', 'yinxing', 'yh', 'yx']],
      ['重要', ['zhongyao', 'chongyao']],
      ['队长', ['duizhang', 'duichang']],
      ['隊長', ['duizhang', 'duichang']],
      ['待拍板', ['daipaiban', 'dpb']],
      ['绿色', ['lvse', 'luse']],
      ['旅行', ['lvxing', 'luxing', 'lvhang']]
    ]
    for (const [text, qs] of cases) for (const q of qs) assert.equal(pinyinMatch(text, q), true, `${text} ~ ${q}`)
  })

  it('negative: unrelated pinyin does not match', () => {
    assert.equal(pinyinMatch('项目助理', 'xls'), false)
    assert.equal(pinyinMatch('Bot 训练师', 'zhuli'), false)
    assert.equal(pinyinMatch('训练师', 'xunlianshix'), false)
  })
})
