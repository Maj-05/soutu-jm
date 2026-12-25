#!/usr/bin/env node
// soutu-jm：以图搜本 → 禁漫查 jm 号 → 有人喊下再下。
import { BrowserSession } from '../src/browser.mjs'
import { searchByImage, formatSoutubotResult } from '../src/soutubot.mjs'
import { searchJmComic, lookupJmByTitle, formatJmSearch, formatJmLookup, normalizeForMatch, titleMatchScore } from '../src/jmcomic-search.mjs'
import { resolveFromImage, formatResolveResult } from '../src/workflow.mjs'
import { downloadJm, formatDownloadResult } from '../src/download.mjs'

const VERSION = '0.1.0'
const BOOLEAN_FLAGS = new Set(['help', 'version', 'json', 'strict', 'download', 'dry-run', 'quiet'])
const VALUE_FLAGS = new Set(['top', 'browser', 'profile', 'port', 'timeout', 'min-score', 'via', 'group', 'onebot', 'onebot-token', 'out', 'bin', 'option', 'prefix', 'proxy'])

const HELP = `soutu-jm ${VERSION} · 以图搜本 → 禁漫查号 → 下载

用法：
  soutu-jm search <图片路径|URL> [--top 3] [--strict] [--json]
      用 soutubot 以图搜本，打印最可能的标题、作者/社团和原帖。

  soutu-jm jm <关键词或本名...> [--json]
      直接去 18comic.vip 搜，打印 jm 号列表。标题太长可以用双引号括起来。

  soutu-jm resolve <图片路径|URL> [--top 3] [--strict] [--json]
      一条龙：图片 → soutubot 本名 → 自动去禁漫搜 jm 号。
      默认只查不下；只有加了 --download 且确实命中了才下载。

  soutu-jm download <jm号> [--via auto|tj|local|print] [--group 群号] [--out 目录] [--dry-run]
      明确要下时才用：
        --via tj     往群里发“jm<号>”，让 Yunzai 的 TomyJan(tj) 插件下载（需 ONEBOT_WS_URL + ONEBOT_GROUP_ID 或 --onebot/--group）
        --via local  直接跑本机 jmcomic CLI，把图片下到 --out
        --via print  只打印要发给 tj 的群命令
        --via auto   配了 OneBot 就走 tj，否则走 local

通用选项：
  --browser <路径>     Edge/Chrome 可执行文件（默认自动找，或 SOUTU_JM_BROWSER）
  --profile <目录>     浏览器资料目录，保留 Cloudflare 通过状态（默认 ~/.soutu-jm/browser）
  --proxy <URL>        浏览器代理（默认 SOUTU_JM_PROXY 或 HTTPS_PROXY/HTTP_PROXY）
  --json               机器可读输出
  -h, --help           显示帮助

环境变量：
  ONEBOT_WS_URL / ONEBOT_GROUP_ID / ONEBOT_ACCESS_TOKEN   触发 tj 用
  JMCOMIC_BIN                                             jmcomic 可执行文件（local 模式）
  SOUTU_JM_PROXY / SOUTU_JM_BROWSER / SOUTU_JM_PROFILE
  SOUTU_JM_HOME                                           配置缓存目录（默认 ~/.soutu-jm）
`

function parseArgs(argv) {
  const opts = { _: [] }
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]
    if (arg === '-h') { opts.help = true; continue }
    if (arg === '--') { opts._.push(...argv.slice(i + 1)); break }
    if (!arg.startsWith('--')) { opts._.push(arg); continue }
    const eq = arg.indexOf('=')
    const name = (eq === -1 ? arg.slice(2) : arg.slice(2, eq)).toLowerCase()
    const inline = eq === -1 ? undefined : arg.slice(eq + 1)
    if (BOOLEAN_FLAGS.has(name)) {
      opts[name] = true
      continue
    }
    if (!VALUE_FLAGS.has(name)) throw new Error(`不认识的选项：--${name}`)
    if (inline !== undefined) { opts[name] = inline; continue }
    if (i + 1 >= argv.length) throw new Error(`--${name} 后面缺少值`)
    opts[name] = argv[++i]
  }
  return opts
}

function num(value, fallback) {
  if (value === undefined || value === '') return fallback
  const n = Number(value)
  if (!Number.isFinite(n)) throw new Error(`不是数字：${value}`)
  return n
}

function printJson(value) {
  console.log(JSON.stringify(value, null, 2))
}

function browserOptions(opts) {
  return {
    browser: opts.browser,
    profileDir: opts.profile,
    port: opts.port,
    // 不强行覆盖系统/浏览器代理；需要时显式 --proxy 或 SOUTU_JM_PROXY。
    proxy: opts.proxy || process.env.SOUTU_JM_PROXY || '',
  }
}

function shouldTryTitleFallback(query, direct) {
  const best = Math.max(0, ...direct.results.map((row) => titleMatchScore(query, row.title)))
  if (best >= 0.34) return false
  // “芙莉莲”这种中文短词在禁漫能搜到日文标题，但字面不重合，直接信站点结果。
  // 整串日文标题/超长串没字面命中，多半是被站点当成宽泛词退回了“最新 80 本”，改用拆词重搜。
  return /[\u3040-\u30ff]/.test(query) || normalizeForMatch(query).length > 12 || direct.totalText === '10000+'
}

async function withBrowser(opts, fn) {
  const browser = await BrowserSession.start(browserOptions(opts))
  try { return await fn(browser) } finally { await browser.close() }
}

async function downloadOptions(opts) {
  return {
    via: opts.via || 'auto',
    groupId: opts.group,
    onebotUrl: opts.onebot,
    onebotToken: opts['onebot-token'],
    prefix: opts.prefix,
    outDir: opts.out,
    bin: opts.bin,
    optionPath: opts.option,
    dryRun: !!opts['dry-run'],
    timeoutMs: num(opts.timeout, undefined),
  }
}

async function main() {
  const opts = parseArgs(process.argv.slice(2))
  if (opts.version) { console.log(VERSION); return }
  if (opts.help || !opts._.length) { console.log(HELP); return }
  const command = opts._[0]
  const positional = opts._.slice(1)

  if (command === 'search') {
    const image = positional[0]
    if (!image) throw new Error('用法：soutu-jm search <图片路径|URL>')
    const result = await withBrowser(opts, (browser) => searchByImage(browser, image, {
      strict: !!opts.strict,
      challengeTimeoutMs: num(opts.timeout, 70000),
    }))
    if (opts.json) printJson(result)
    else console.log(formatSoutubotResult(result, num(opts.top, 3)))
    return
  }

  if (command === 'jm') {
    const query = positional.join(' ').trim()
    if (!query) throw new Error('用法：soutu-jm jm <关键词或本名>')
    const result = await withBrowser(opts, async (browser) => {
      const direct = await searchJmComic(browser, query, { challengeTimeoutMs: num(opts.timeout, 70000) })
      if (direct.results.length > 0 && !shouldTryTitleFallback(query, direct)) return { mode: 'direct', ...direct }
      // 完整标题没搜到，按“去社团/去码/取副标题”自动再试一轮。
      const lookup = await lookupJmByTitle(browser, query, {
        strict: !!opts.strict,
        minScore: num(opts['min-score'], 0.34),
        challengeTimeoutMs: num(opts.timeout, 70000),
      })
      return { mode: 'lookup', ...direct, lookup }
    })
    if (opts.json) printJson(result)
    else if (result.mode === 'lookup') console.log(formatJmLookup(result.lookup))
    else console.log(formatJmSearch(result))
    return
  }

  if (command === 'resolve') {
    const image = positional[0]
    if (!image) throw new Error('用法：soutu-jm resolve <图片路径|URL> [--download]')
    const { result, dl } = await withBrowser(opts, async (browser) => {
      const result = await resolveFromImage(browser, image, {
        strict: !!opts.strict,
        minScore: num(opts['min-score'], 0.34),
        challengeTimeoutMs: num(opts.timeout, 70000),
      })
      let dl = null
      if (opts.download && result.lookup?.found) dl = await downloadJm(result.lookup.jmId, await downloadOptions(opts))
      return { result, dl }
    })
    if (opts.json) {
      printJson({ ...result, download: dl })
      if (opts.download && !dl) process.exitCode = 1
      return
    }
    console.log(formatResolveResult(result))
    if (opts.download) {
      if (dl) console.log(formatDownloadResult(dl))
      else if (!result.lookup?.found) console.log('没查到 jm 号，所以没有下载。')
    }
    return
  }

  if (command === 'download') {
    const id = positional[0]
    if (!id) throw new Error('用法：soutu-jm download <jm号> [--via auto|tj|local|print]')
    const result = await downloadJm(id, await downloadOptions(opts))
    if (opts.json) printJson(result)
    else console.log(formatDownloadResult(result))
    return
  }

  throw new Error(`不认识的命令：${command}\n\n${HELP}`)
}

main().catch((error) => {
  console.error(`出错：${error?.message || error}`)
  process.exitCode = 1
})
