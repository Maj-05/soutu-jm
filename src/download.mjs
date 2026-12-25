// 下 jm：两种适配器
//   tj    —— 往群里发 jm<号>，由 Yunzai 的 TomyJan(tj) 插件下载并转 PDF/发送。
//   local —— 直接调用本机 jmcomic CLI 把图片下到 --out 目录（不转 PDF、不发群）。
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawn } from 'node:child_process'
import { normalizeJmId, triggerTjDownload } from './onebot.mjs'

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
const IMAGE_EXT = new Set(['.jpg', '.jpeg', '.png', '.webp', '.gif', '.bmp'])

export function defaultStateDir() {
  return process.env.SOUTU_JM_HOME || path.join(os.homedir(), '.soutu-jm')
}

function runProcess(bin, args, { timeoutMs = 10 * 60 * 1000, cwd } = {}) {
  return new Promise((resolve) => {
    const child = spawn(bin, args, { cwd, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] })
    let stdout = ''
    let stderr = ''
    let finished = false
    const timer = setTimeout(() => {
      if (!finished) {
        try { child.kill() } catch {}
        finish(-1, new Error(`命令超时（${Math.round(timeoutMs / 1000)} 秒）`))
      }
    }, timeoutMs)
    const finish = (code, error) => {
      if (finished) return
      finished = true
      clearTimeout(timer)
      resolve({ code, stdout, stderr, error })
    }
    child.stdout.on('data', (chunk) => { stdout = (stdout + chunk.toString()).slice(-30000) })
    child.stderr.on('data', (chunk) => { stderr = (stderr + chunk.toString()).slice(-30000) })
    child.on('error', (error) => finish(-1, error))
    child.on('close', (code) => finish(code ?? -1, null))
  })
}

function findJmcomicCandidates(explicit) {
  const values = [explicit, process.env.JMCOMIC_BIN, process.platform === 'win32' ? 'jmcomic.exe' : 'jmcomic', 'jmcomic'].filter(Boolean)
  return [...new Set(values)]
}

function writeJmcomicOption(outDir) {
  const stateDir = defaultStateDir()
  fs.mkdirSync(stateDir, { recursive: true })
  const optionPath = path.join(stateDir, 'jmcomic.option.yml')
  const baseDir = path.resolve(outDir).replace(/\\/g, '/')
  const yaml = [
    'download:',
    '  image:',
    '    suffix: .jpg',
    'dir_rule:',
    '  rule: Bd_Aid',
    `  base_dir: ${JSON.stringify(baseDir)}`,
    'client:',
    '  postman:',
    '    meta_data: {}',
    '',
  ].join('\n')
  fs.writeFileSync(optionPath, yaml, 'utf8')
  return optionPath
}

function walkImages(root, sinceMs) {
  const found = []
  const visit = (dir) => {
    let entries
    try { entries = fs.readdirSync(dir, { withFileTypes: true }) } catch { return }
    for (const entry of entries) {
      const full = path.join(dir, entry.name)
      if (entry.isDirectory()) visit(full)
      else if (IMAGE_EXT.has(path.extname(entry.name).toLowerCase())) {
        try {
          const st = fs.statSync(full)
          if (st.mtimeMs >= sinceMs) found.push({ path: full, size: st.size })
        } catch {}
      }
    }
  }
  visit(root)
  return found
}

export async function downloadWithJmcomic(jmId, options = {}) {
  const id = normalizeJmId(jmId)
  const outDir = path.resolve(options.outDir || options.out || path.join(process.cwd(), 'downloads', `jm${id}`))
  fs.mkdirSync(outDir, { recursive: true })
  const optionPath = options.optionPath ? path.resolve(options.optionPath) : writeJmcomicOption(outDir)
  if (options.optionPath && !fs.existsSync(optionPath)) throw new Error(`jmcomic option 文件不存在：${optionPath}`)
	const args = [id, `--option=${optionPath}`]
	args.push('--no-progress')
	const command = `jmcomic ${args.join(' ')}`
	if (options.dryRun) {
		return { ok: true, via: 'local', jmId: id, outDir, optionPath, command, dryRun: true, imageCount: 0, files: [] }
	}
	const startedAt = Date.now()
  let result = null
  let usedBin = ''
  for (const bin of findJmcomicCandidates(options.bin)) {
    result = await runProcess(bin, args, { timeoutMs: Number(options.timeoutMs || 10 * 60 * 1000) })
    if (!(result.error && result.error.code === 'ENOENT')) { usedBin = bin; break }
  }
  const executed = `${usedBin || 'jmcomic'} ${args.join(' ')}`
  if (result?.error) {
    if (result.error.code === 'ENOENT') throw new Error('没找到 jmcomic 命令。先安装（pip install jmcomic），或用 --bin / JMCOMIC_BIN 指定可执行文件。')
    throw new Error(`jmcomic 执行失败：${result.error.message}`)
  }
  if (result.code !== 0) {
    const tail = (result.stderr || result.stdout || '').trim().split(/\r?\n/).slice(-8).join('\n')
    throw new Error(`jmcomic 退出码 ${result.code}${tail ? `\n${tail}` : ''}`)
  }
  const images = options.dryRun ? [] : walkImages(outDir, startedAt - 1000)
  return {
    ok: true, via: 'local', jmId: id, outDir, optionPath, command: executed, dryRun: false,
    imageCount: images.length, files: images.slice(0, 20).map((x) => x.path),
    stdout: result.stdout.slice(-2000), stderr: result.stderr.slice(-2000),
  }
}

/** 下 jm 的统一入口；download 只在用户明确要求时才会调用。 */
export async function downloadJm(jmId, options = {}) {
  const id = normalizeJmId(jmId)
  const via = options.via || 'auto'
  if (via === 'print') {
    return { ok: true, via: 'print', jmId: id, text: `${options.prefix || process.env.JM_COMMAND_PREFIX || 'jm'}${id}` }
  }
  if (via === 'tj' || (via === 'auto' && (options.onebotUrl || process.env.ONEBOT_WS_URL) && (options.groupId || process.env.ONEBOT_GROUP_ID))) {
    return await triggerTjDownload({
      jmId: id,
      groupId: options.groupId,
      onebotUrl: options.onebotUrl || process.env.ONEBOT_WS_URL,
      onebotToken: options.onebotToken || process.env.ONEBOT_ACCESS_TOKEN || '',
      prefix: options.prefix || process.env.JM_COMMAND_PREFIX || 'jm',
    })
  }
  if (via === 'tj') throw new Error('tj 模式需要 OneBot WS 地址和群号：设 ONEBOT_WS_URL + ONEBOT_GROUP_ID，或传 --onebot 和 --group')
  if (via !== 'auto' && via !== 'local') throw new Error(`不认识的下载方式：${via}（可用 tj / local / print / auto）`)
  return await downloadWithJmcomic(id, options)
}

export function formatDownloadResult(result) {
  if (result.via === 'tj') return `已发 ${result.text} 到群 ${result.groupId}，等 tj 插件下载。消息 ID：${result.messageId ?? '未知'}`
  if (result.via === 'print') return `调用 tj 的群命令：${result.text}`
  if (result.dryRun) return `jmcomic dry-run 通过：${result.command}`
  return `jmcomic 下载完成：${result.imageCount} 张图片 → ${result.outDir}`
}

export { sleep }
