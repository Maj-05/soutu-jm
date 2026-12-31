// 18comic.vip（禁漫）搜索：真实浏览器过 Cloudflare，从搜索结果卡片里取 jm 号。
import { isChallengeTitle } from './browser.mjs'

const SEARCH_BASE = 'https://18comic.vip/search/photos'

export function normalizeForMatch(value) {
  return String(value || '').normalize('NFKC').toLowerCase().replace(/[\s\p{P}\p{S}]+/gu, '')
}

function bigrams(text) {
  const result = []
  for (let i = 0; i < text.length - 1; i++) result.push(text.slice(i, i + 2))
  return result
}

/** 0~1，越大越像。标题本身是日文/中文时，用字符 bigram 容错。 */
export function titleMatchScore(query, resultTitle) {
  const q = normalizeForMatch(query)
  const t = normalizeForMatch(resultTitle)
  if (!q || !t) return 0
  if (t.includes(q)) return 1
  if (q.includes(t)) return 0.92
  const qb = bigrams(q)
  const tb = bigrams(t)
  if (!qb.length || !tb.length) return q === t ? 1 : 0
  const bank = new Map()
  for (const g of qb) bank.set(g, (bank.get(g) || 0) + 1)
  let common = 0
  for (const g of tb) {
    const n = bank.get(g) || 0
    if (n > 0) { common++; bank.set(g, n - 1) }
  }
  return (2 * common) / (qb.length + tb.length)
}

function stripLeadingGroups(input) {
  let out = input.trim()
  for (let i = 0; i < 8; i++) {
    const m = /^(?:\[[^\]]*\]|【[^】]*】|（[^）]*）|\([^)]*\))\s*/.exec(out)
    if (!m) break
    out = out.slice(m[0].length).trim()
  }
  return out
}

function stripTrailingGroups(input) {
  let out = input.trim()
  for (let i = 0; i < 8; i++) {
    const m = /(?:\[[^\]]*\]|【[^】]*】|（[^）]*）|\([^)]*\))\s*$/.exec(out)
    if (!m) break
    out = out.slice(0, m.index).trim()
  }
  return out
}

export function extractCoreTitle(title) {
  const raw = String(title || '').replace(/\s+/g, ' ').trim()
  if (!raw) return ''
  const core = stripTrailingGroups(stripLeadingGroups(raw))
  return core || raw
}

/** 从本名生成由精确到宽松的候选搜索词。 */
export function buildSearchQueries(title) {
  const raw = String(title || '').replace(/\s+/g, ' ').trim()
  const core = extractCoreTitle(raw)
  const queries = []
  const add = (value) => {
    const q = String(value || '').replace(/\s+/g, ' ').trim()
    if (normalizeForMatch(q).length >= 2 && !queries.some((x) => normalizeForMatch(x) === normalizeForMatch(q))) queries.push(q)
  }
  add(core)
  add(core.replace(/[×✕]{2,}/g, ' ').replace(/\s+/g, ' ').trim())
  const parts = core.split(/\s*(?:[～~〜|｜/／:：—–]|\s-\s)\s*/).map((s) => s.trim()).filter((s) => normalizeForMatch(s).length >= 2)
  parts.sort((a, b) => normalizeForMatch(b).length - normalizeForMatch(a).length)
  for (const part of parts) add(part)
  for (const part of parts) add(part.replace(/[×✕]{2,}/g, ' ').replace(/\s+/g, ' ').trim())
  add(core.replace(/\[[^\]]*\]|【[^】]*】|（[^）]*）|\([^)]*\)/g, ' ').replace(/\s+/g, ' ').trim())
  // 最后才试社团/作者前缀，作为日文标题完全对不上时的兜底；汉化/版本标签不拿来搜。
  const TAG_RE = /^(?:中国翻訳|中国翻译|漢化|汉化|DL版|無修正|无修正|R-?18|English|中文|日本語|韩文|全彩|中国語|Chinese|Translated|UNCENSORED)/i
  let prefix = raw
  for (let i = 0; i < 8; i++) {
    const m = /^\s*(?:\[([^\]]*)\]|【([^】]*)】|（([^）]*)）|\(([^)]*)\))/.exec(prefix)
    if (!m) break
    prefix = prefix.slice(m[0].length)
    const content = (m[1] ?? m[2] ?? m[3] ?? m[4] ?? '').trim()
    if (content && !TAG_RE.test(content)) add(content)
  }
  return queries
}

function parseAlbumTitle(slug) {
  if (!slug) return ''
  try { return decodeURIComponent(slug).replace(/-/g, ' ').replace(/\s+/g, ' ').trim() } catch { return slug }
}

export function parseAlbumLinks(links = []) {
  const seen = new Map()
  for (const href of links) {
    const m = /^\/album\/(\d+)(?:\/([^/?#]+))?/.exec(href || '')
    if (!m) continue
    const id = m[1]
    const title = parseAlbumTitle(m[2] || '')
    // “隨便看”是站点的随机入口，不是搜索结果。
    if (id === '246670' && (!title || /随便看|隨便看/.test(title))) continue
    if (!seen.has(id)) seen.set(id, { id, title, url: `https://18comic.vip/album/${id}` })
  }
  return [...seen.values()]
}

/** 按用户给的查询词原样搜一页，只返回结果卡片（不含侧边栏/推荐位）。 */
export async function searchJmComic(browser, query, options = {}) {
  const url = `${SEARCH_BASE}?search_query=${encodeURIComponent(query)}&main_tag=0`
  await browser.navigate(url)
  const page = await browser.waitFor(
    // 搜索结果页常有广告/统计脚本一直不结束，readyState 会卡在 interactive；
    // 标题已经是禁漫搜索页，且结果卡片已出现（或页面明确写了没结果）就算加载好。
    (p) => p.url.includes('/search/photos') && p.title && !isChallengeTitle(p.title) && (
      p.ready === 'complete'
      || Number(p.cards) > 0
      || /搜索結果|搜尋結果|搜索结果|沒有找到|没有找到|no results|not found/i.test(p.body || '')
    ),
    { timeoutMs: Number(options.challengeTimeoutMs || 70000), label: '18comic 搜索页（Cloudflare 验证）' },
  )
  const raw = await browser.evaluate(`JSON.stringify({
    links: [...document.querySelectorAll('.list-col a[href*="/album/"]')].map(a => a.getAttribute('href')),
    bodyText: (document.body?.innerText || '').slice(0, 30000)
  })`)
  const info = JSON.parse(raw)
  const results = parseAlbumLinks(info.links || [])
  const noResult = /沒有找到|没有找到|no results|not found/i.test(info.bodyText || '')
  // 没搜到时禁漫会退回“最新 80 本”，并显示 10000+ 搜索结果；把总数带出来给调用方判断。
  const countMatch = /(\d[\d,]*|10000\+)\s*(?:搜索結果|搜尋結果|搜索结果|搜尋結果)/.exec(info.bodyText || '')
  return { query, url: page.url, results, noResult, totalText: countMatch?.[1] || '' }
}

/**
 * 用本名自动找 jm 号：先试完整标题，没命中再拆副标题/去码/社团名。
 * requireMatch=true 时只接受标题字符重合度够高的卡片，避免把“无结果时页面上的推荐”当命中。
 */
export async function lookupJmByTitle(browser, title, options = {}) {
  const requireMatch = options.requireMatch !== false
  const minScore = Number(options.minScore ?? 0.34)
  const queries = buildSearchQueries(title)
  const attempts = []
  for (const query of queries) {
    let page
    try {
      page = await searchJmComic(browser, query, options)
    } catch (error) {
      attempts.push({ query, error: String(error?.message || error) })
      continue
    }
    const scored = page.results.map((row, index) => ({ ...row, index, score: titleMatchScore(query, row.title) }))
    const confident = scored
      .filter((row) => !requireMatch || row.score >= minScore)
      .sort((a, b) => b.score - a.score || a.index - b.index)
    attempts.push({ query, resultCount: page.results.length, bestScore: confident[0]?.score ?? 0 })
    if (confident.length) {
      return { found: true, jmId: confident[0].id, query, best: confident[0], candidates: confident.slice(0, 8), attempts, title }
    }
  }
  return { found: false, jmId: null, candidates: [], attempts, title }
}

export function formatJmSearch(result) {
  if (!result?.results?.length) return '禁漫没搜到结果。'
  const lines = [`禁漫搜索：${result.query}`, ...result.results.slice(0, 10).map((row) => `jm${row.id}  ${row.title || '（无标题）'}`)]
  return lines.join('\n')
}

export function formatJmLookup(result) {
  const lines = []
  if (result.found) {
    lines.push(`禁漫命中：jm${result.jmId}`)
    lines.push(`标题：${result.best.title}`)
    lines.push(`链接：${result.best.url}`)
    if (result.best.score < 0.6) lines.push('提示：只算部分匹配，最好核对一下标题/作者再报号。')
    if (result.candidates.length > 1) {
      lines.push('其他候选：')
      for (const row of result.candidates.slice(1, 5)) lines.push(`- jm${row.id}  ${row.title}`)
    }
  } else {
    lines.push(`禁漫没找到和「${result.title}」足够匹配的条目。`)
    const tried = [...new Set(result.attempts.map((a) => a.query))].slice(0, 5)
    if (tried.length) lines.push(`试过：${tried.join(' / ')}`)
    lines.push('可以换个更短的关键词自己搜，或者确认这本是不是没被禁漫收录。')
  }
  return lines.join('\n')
}
