import test from 'node:test'
import assert from 'node:assert/strict'
import {
  extractCoreTitle,
  buildSearchQueries,
  titleMatchScore,
  parseAlbumLinks,
  formatJmLookup,
} from '../src/jmcomic-search.mjs'
import { normalizeJmId, buildTjCommand } from '../src/onebot.mjs'

test('extractCoreTitle 去掉首尾社团/汉化标签，保留主标题', () => {
  assert.equal(
    extractCoreTitle('[おもちフライ屋さん (餅崎パン粉)] 保体の時間～今からカメラの前で×××な補習授業をはじめます～ [中国翻訳]'),
    '保体の時間～今からカメラの前で×××な補習授業をはじめます～',
  )
  assert.equal(extractCoreTitle('(C108) [社团] タイトル [DL版]'), 'タイトル')
})

test('buildSearchQueries 生成从完整主标题到副标题的候选', () => {
  const queries = buildSearchQueries('[おもちフライ屋さん (餅崎パン粉)] 保体の時間～今からカメラの前で×××な補習授業をはじめます～ [中国翻訳]')
  assert.ok(queries.length >= 3)
  assert.ok(queries.includes('保体の時間'))
  assert.ok(queries.includes('保体の時間～今からカメラの前で×××な補習授業をはじめます～'))
  assert.ok(queries.every((query) => !query.includes('中国翻訳')))
})

test('buildSearchQueries 不把短于 2 字的碎片当查询词', () => {
  const queries = buildSearchQueries('A～テスト～B')
  assert.ok(queries.includes('テスト'))
  assert.ok(!queries.includes('A'))
  assert.ok(!queries.includes('B'))
})

test('titleMatchScore 子串和 bigram 容错', () => {
  assert.equal(titleMatchScore('保体の時間', '保体の時間 今からカメラの前で な補習授業をはじめます オリジナル'), 1)
  assert.ok(titleMatchScore('保体の時間 今から', '保体の時間 今からカメラの前で') >= 0.9)
  assert.ok(titleMatchScore('保体の時間', 'リボシカ フェルン 葬送のフリーレン') < 0.2)
  // 中文“芙莉莲”和日文“フリーレン”字面不重合，由 CLI 的短词规则直接信任站点结果。
  assert.ok(titleMatchScore('芙莉莲', 'リボシカ フェルン 葬送のフリーレン') < 0.34)
})

test('parseAlbumLinks 去重、过滤“随便看”随机入口并从 slug 还原标题', () => {
  const rows = parseAlbumLinks([
    '/album/246670',
    '/album/246670',
    '/album/1498814/保体の時間-今からカメラの前で-な補習授業をはじめます-オリジナル',
    '/album/1498814/别的重复链接',
    '/album/1500572/リボシカ-フェルン-葬送のフリーレン-中国翻译-中国翻訳',
  ])
  assert.deepEqual(rows.map((row) => row.id), ['1498814', '1500572'])
  assert.equal(rows[0].title, '保体の時間 今からカメラの前で な補習授業をはじめます オリジナル')
  assert.equal(rows[0].url, 'https://18comic.vip/album/1498814')
})

test('jm 号规范化与 tj 命令', () => {
  assert.equal(normalizeJmId('jm1498814'), '1498814')
  assert.equal(normalizeJmId(' 1498814 '), '1498814')
  assert.equal(buildTjCommand('jm1498814'), 'jm1498814')
  assert.equal(buildTjCommand(1498814), 'jm1498814')
  assert.throws(() => normalizeJmId('jm../etc'), /纯数字/)
})

test('formatJmLookup 输出可读的 jm 号和链接', () => {
  const text = formatJmLookup({ found: true, jmId: '1498814', best: { title: '标题', url: 'https://18comic.vip/album/1498814', score: 1 }, candidates: [] })
  assert.match(text, /jm1498814/)
  assert.match(text, /https:\/\/18comic\.vip\/album\/1498814/)
})
