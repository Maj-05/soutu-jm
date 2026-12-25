// 整合流程：图片 → soutubot 本名 → 禁漫查 jm 号。下载严格单独触发，不在 resolve 里偷偷下。
import { searchByImage } from './soutubot.mjs'
import { lookupJmByTitle } from './jmcomic-search.mjs'

export async function resolveFromImage(browser, imageInput, options = {}) {
  const search = await searchByImage(browser, imageInput, options)
  const top = search.top
  if (!top) return { search, top: null, lookup: null }
  // nhentai 的标题一般就是日文原名；直接拿去禁漫搜。
  const lookup = await lookupJmByTitle(browser, top.title, options)
  return { search, top, lookup }
}

export function formatResolveResult(result) {
  const lines = []
  const top = result.top
  if (!top) return 'soutubot 没搜到匹配结果，没法接禁漫。'
  lines.push(`搜本命中：${top.score.toFixed(1)} 分 · ${top.source} #${top.sourceId}${top.page != null ? ` · 第 ${top.page} 页` : ''}`)
  lines.push(`标题：${top.title}`)
  if (top.creators.length || top.groups.length) {
    const who = []
    if (top.creators.length) who.push(`作者 ${top.creators.join(' / ')}`)
    if (top.groups.length) who.push(`社团 ${top.groups.join(' / ')}`)
    lines.push(who.join('；'))
  }
  if (top.score < 50) lines.push('警告：搜本分数低于 50，出处本身就不确定，下面的 jm 号只能当参考。')
  else if (top.score < 70) lines.push('提示：搜本分数中等，只有近似图；jm 号记得再核对。')
  const lookup = result.lookup
  if (!lookup) return lines.join('\n')
  if (lookup.found) {
    lines.push(`禁漫命中：jm${lookup.jmId}`)
    lines.push(`禁漫标题：${lookup.best.title}`)
    lines.push(`链接：${lookup.best.url}`)
    if (lookup.best.score < 0.6) lines.push('提示：禁漫这条只是部分词匹配，最好核对后再报号。')
    if (lookup.candidates.length > 1) {
      const others = lookup.candidates.slice(1, 5).map((row) => `jm${row.id}（${row.title}）`).join('；')
      lines.push(`其他候选：${others}`)
    }
  } else {
    lines.push('禁漫没找到足够匹配的条目，先别报 jm 号。')
    const tried = [...new Set(lookup.attempts.map((a) => a.query))].slice(0, 4)
    if (tried.length) lines.push(`试过：${tried.join(' / ')}`)
  }
  return lines.join('\n')
}
