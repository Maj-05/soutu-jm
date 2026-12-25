// soutubot.moe 以图搜本。通过真实浏览器页面里的 fetch 走 Cloudflare，
// 不依赖 puppeteer，也不把 cookie 写到仓库里。
import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { isChallengeTitle } from './browser.mjs'

const BASE = 'https://soutubot.moe'
const MAX_UPLOAD_BYTES = 25 * 1024 * 1024
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

const LANG_LABEL = { zh: '中文', chinese: '中文', ja: '日文', japanese: '日文', en: '英文', english: '英文', ko: '韩文', korean: '韩文' }
const KIND_LABEL = { doujinshi: '同人志', manga: '漫画', artistcg: '画集', gamecg: '游戏CG', western: '欧美', non_h: '非H', imageset: '图集', cosplay: 'Cosplay' }

function sniffMime(bytes, fallback = 'application/octet-stream') {
  if (bytes.length >= 8 && bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47) return 'image/png'
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return 'image/jpeg'
  if (bytes.length >= 6 && bytes.subarray(0, 4).toString('ascii') === 'GIF8') return 'image/gif'
  if (bytes.length >= 12 && bytes.subarray(0, 4).toString('ascii') === 'RIFF' && bytes.subarray(8, 12).toString('ascii') === 'WEBP') return 'image/webp'
  if (bytes.length >= 2 && bytes[0] === 0x42 && bytes[1] === 0x4d) return 'image/bmp'
  return fallback
}

export async function loadImageInput(input) {
  const value = String(input || '').trim()
  if (!value) throw new Error('要给一张图片：本地路径、http(s) 链接或 data URL')
  if (/^data:/i.test(value)) {
    const m = /^data:([^;,]*)(;base64)?,([\s\S]*)$/.exec(value)
    if (!m) throw new Error('data URL 格式不对')
    const bytes = m[2] ? Buffer.from(m[3], 'base64') : Buffer.from(decodeURIComponent(m[3]))
    if (!bytes.length) throw new Error('data URL 里没有图片数据')
    if (bytes.length > MAX_UPLOAD_BYTES) throw new Error(`图片太大（${(bytes.length / 1024 / 1024).toFixed(1)}MB），上限 25MB`)
    return { bytes, mime: m[1] || sniffMime(bytes), name: 'image', source: 'data-url' }
  }
  if (/^https?:\/\//i.test(value)) {
    const res = await fetch(value, { signal: AbortSignal.timeout(30000), headers: { 'User-Agent': 'Mozilla/5.0' } })
    if (!res.ok) throw new Error(`下载图片失败：HTTP ${res.status}`)
    const bytes = Buffer.from(await res.arrayBuffer())
    if (bytes.length > MAX_UPLOAD_BYTES) throw new Error(`图片太大（${(bytes.length / 1024 / 1024).toFixed(1)}MB），上限 25MB`)
    const urlName = path.basename(new URL(value).pathname) || 'image'
    return { bytes, mime: sniffMime(bytes, res.headers.get('content-type') || 'image/jpeg'), name: urlName, source: value }
  }
  const local = value.startsWith('file://') ? new URL(value) : value
  const abs = path.resolve(local instanceof URL ? decodeURIComponent(local.pathname.replace(/^\/([A-Za-z]:)/, '$1')) : local)
  let stat
  try { stat = fs.statSync(abs) } catch { throw new Error(`图片文件不存在：${abs}`) }
  if (!stat.isFile()) throw new Error(`不是文件：${abs}`)
  if (stat.size > MAX_UPLOAD_BYTES) throw new Error(`图片太大（${(stat.size / 1024 / 1024).toFixed(1)}MB），上限 25MB`)
  const bytes = fs.readFileSync(abs)
  return { bytes, mime: sniffMime(bytes, 'image/jpeg'), name: path.basename(abs), source: abs }
}

function uniqueKey(seg, title, language) {
  return [seg.source_key || '', seg.external_id || '', seg.page_no ?? '', seg.page_url || seg.source_url || '', title, language || ''].join('|')
}

export function rankSoutubotResults(payload) {
  const raw = Array.isArray(payload?.results) ? payload.results : []
  const seen = new Set()
  const ranked = []
  for (const item of raw) {
    const seg = item.path_segments && item.path_segments[0]
    if (!seg) continue
    const meta = seg.metadata || {}
    const titleObj = meta.title || {}
    const title = String(titleObj.japanese_or_alias || titleObj.primary || titleObj.romanized || '').trim()
    if (!title) continue
    const key = uniqueKey(seg, title, seg.language)
    if (seen.has(key)) continue
    seen.add(key)
    const creators = Array.isArray(meta.creators) ? meta.creators.map((c) => c?.name).filter(Boolean) : []
    const groups = Array.isArray(meta.tags?.other)
      ? meta.tags.other.filter((t) => typeof t === 'string' && t.startsWith('group:')).map((t) => t.slice(6))
      : []
    ranked.push({
      score: Number(item.score || 0),
      title,
      titleAlias: String(titleObj.primary || titleObj.romanized || '').trim(),
      source: seg.source_key || meta.source?.name || '未知来源',
      sourceId: seg.external_id || meta.source?.id || '',
      page: seg.page_no ?? null,
      language: seg.language || '',
      languageLabel: LANG_LABEL[seg.language] || seg.language || '',
      kind: meta.display_kind || '',
      kindLabel: KIND_LABEL[meta.display_kind] || meta.display_kind || '',
      creators,
      groups,
      pageUrl: seg.page_url || '',
      sourceUrl: seg.source_url || meta.source?.url || '',
    })
  }
  ranked.sort((a, b) => b.score - a.score)
  return ranked
}

export function formatSoutubotResult(result, limit = 1) {
  const rows = result.results.slice(0, Math.max(1, limit))
  if (!rows.length) return 'soutubot 没搜到匹配结果。可能没收录，或者截图裁得太狠；不要瞎猜出处。'
  const lines = ['soutubot 以图搜本']
  rows.forEach((row, i) => {
    const bits = [row.page != null ? `第 ${row.page} 页` : '', row.languageLabel, row.kindLabel].filter(Boolean)
    lines.push(`${i + 1}. ${row.score.toFixed(1)} 分 · ${row.source} #${row.sourceId}${bits.length ? ` · ${bits.join(' · ')}` : ''}`)
    lines.push(`   标题：${row.title}`)
    const who = []
    if (row.creators.length) who.push(`作者 ${row.creators.join(' / ')}`)
    if (row.groups.length) who.push(`社团 ${row.groups.join(' / ')}`)
    if (who.length) lines.push(`   ${who.join('；')}`)
    const link = row.pageUrl || row.sourceUrl
    if (link) lines.push(`   链接：${link}`)
  })
  const top = rows[0].score
  if (top < 50) lines.push('提示：最高分低于 50，基本是误配或没收录，别当确定出处；换干净裁图或 --strict 再试。')
  else if (top < 70) lines.push('提示：50~70 分可能是近似图，需要核对标题、人物和画风。')
  else lines.push('提示：高分命中，优先核对这条的标题、人物和画面。')
  return lines.join('\n')
}

function jsonOrNull(text) {
  try { return JSON.parse(text) } catch { return null }
}

function apiErrorText(payload, fallback = '') {
  if (!payload) return fallback || '未知响应'
  if (typeof payload === 'string') return payload.slice(0, 300)
  return String(payload.message || payload.error || payload.detail || JSON.stringify(payload)).slice(0, 300)
}

/** 需要调用方先启动 BrowserSession；返回结构化结果，不直接 print。 */
export async function searchByImage(browser, imageInput, options = {}) {
  const img = await loadImageInput(imageInput)
  const strict = options.strict === true
  const challengeTimeoutMs = Number(options.challengeTimeoutMs || 70000)
  await browser.navigate(`${BASE}/`)
  await browser.waitFor(
    (page) => page.ready === 'complete' && page.title && !isChallengeTitle(page.title),
    { timeoutMs: challengeTimeoutMs, label: 'soutubot (Cloudflare 验证；首次可以手动点一下)' },
  )

  const jobId = crypto.randomUUID()
  const b64 = img.bytes.toString('base64')
  const filename = 'soutu-jm.' + (img.mime.split('/')[1] || 'jpg').replace('jpeg', 'jpg')
  const upload = await browser.evaluate(`(async () => {
    const bin = atob(${JSON.stringify(b64)});
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    const fd = new FormData();
    fd.append('factor', ${JSON.stringify(strict ? '1.4' : '1.2')});
    fd.append('image_processing_enabled', 'true');
    fd.append('metadata_mode', 'display');
    fd.append('top_k', '25');
    fd.append('file', new Blob([bytes], { type: ${JSON.stringify(img.mime)} }), ${JSON.stringify(filename)});
    const r = await fetch(${JSON.stringify('/api/search/jobs/' + jobId)}, { method: 'POST', body: fd, headers: { Accept: 'application/json', 'Accept-Language': 'zh-CN' } });
    return JSON.stringify({ status: r.status, text: await r.text() });
  })()`, { timeoutMs: 60000 })
  const up = JSON.parse(upload)
  const upJson = jsonOrNull(up.text)
  if (up.status < 200 || up.status >= 300) throw new Error(`上传搜图失败（HTTP ${up.status}）：${apiErrorText(upJson, up.text)}`)
  if (!upJson || !upJson.job_id) throw new Error('soutubot 上传后没返回任务 ID')

  const deadline = Date.now() + Number(options.searchTimeoutMs || 90000)
  let state = upJson
  while (Date.now() < deadline) {
    if (state.state === 'completed') {
      let payload = state.result
      if (!payload && state.result_id) {
        const raw = await browser.evaluate(`(async () => {
          const r = await fetch(${JSON.stringify('/api/results/')} + encodeURIComponent(${JSON.stringify(state.result_id)}), { headers: { Accept: 'application/json' } });
          return JSON.stringify({ status: r.status, text: await r.text() });
        })()`)
        const rr = JSON.parse(raw)
        if (rr.status < 200 || rr.status >= 300) throw new Error(`读取搜索结果失败（HTTP ${rr.status}）`)
        payload = jsonOrNull(rr.text)
      }
      if (!payload) throw new Error('soutubot 显示搜索完成，但没拿到结果数据')
      const results = rankSoutubotResults(payload)
      return { query: { bytes: img.bytes.length, mime: img.mime, strict }, results, top: results[0] || null }
    }
    if (state.state === 'failed') throw new Error(`soutubot 搜索失败：${apiErrorText(state.error || state)}`)
    await sleep(state.state === 'queued' ? 1200 : 900)
    const raw = await browser.evaluate(`(async () => {
      const r = await fetch(${JSON.stringify('/api/search/jobs/' + jobId)}, { headers: { Accept: 'application/json' } });
      return JSON.stringify({ status: r.status, text: await r.text() });
    })()`)
    const poll = JSON.parse(raw)
    if (poll.status === 404) throw new Error('soutubot 搜索任务丢失了（404）')
    if (poll.status < 200 || poll.status >= 300) throw new Error(`查询搜索进度失败（HTTP ${poll.status}）`)
    const next = jsonOrNull(poll.text)
    if (!next) throw new Error('soutubot 返回了无法解析的进度响应')
    state = next
  }
  throw new Error('soutubot 搜索超时，稍后再试或换小一点的图')
}
