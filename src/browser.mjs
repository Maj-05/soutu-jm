// 零依赖的 Edge/Chrome CDP 小封装：用真实窗口过 Cloudflare，再在页面里 fetch。
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawn } from 'node:child_process'

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

function exists(file) {
  try { return fs.statSync(file).isFile() } catch { return false }
}

const BROWSER_CANDIDATES = {
  win32: [
    'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
    'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
    'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
    'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
  ],
  darwin: [
    '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge',
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    '/Applications/Chromium.app/Contents/MacOS/Chromium',
  ],
  linux: ['/usr/bin/microsoft-edge', '/usr/bin/google-chrome', '/usr/bin/chromium', '/usr/bin/chromium-browser'],
}

export function findBrowser(explicit) {
  const candidates = [explicit, process.env.SOUTU_JM_BROWSER, ...(BROWSER_CANDIDATES[process.platform] || [])].filter(Boolean)
  for (const candidate of candidates) if (exists(candidate)) return candidate
  throw new Error('没找到 Edge/Chrome。用 --browser 或环境变量 SOUTU_JM_BROWSER 指定浏览器可执行文件路径。')
}

export function defaultProfileDir() {
  return process.env.SOUTU_JM_PROFILE || path.join(os.homedir(), '.soutu-jm', 'browser')
}

function endpoint(port, pathname) {
  return `http://127.0.0.1:${port}${pathname}`
}

async function probe(port) {
  try {
    const res = await fetch(endpoint(port, '/json/version'), { signal: AbortSignal.timeout(1200) })
    if (!res.ok) return null
    return await res.json()
  } catch { return null }
}

class CdpConnection {
  constructor(ws) {
    this.ws = ws
    this.seq = 0
    this.pending = new Map()
    this.closed = false
    ws.addEventListener('message', (event) => {
      let data
      try { data = JSON.parse(event.data) } catch { return }
      if (data.id && this.pending.has(data.id)) {
        const { resolve, reject, timer } = this.pending.get(data.id)
        this.pending.delete(data.id)
        clearTimeout(timer)
        if (data.error) reject(new Error(`CDP ${data.error.message || JSON.stringify(data.error)}`))
        else resolve(data.result)
      }
    })
    ws.addEventListener('error', () => {})
    ws.addEventListener('close', () => {
      this.closed = true
      for (const { reject, timer } of this.pending.values()) {
        clearTimeout(timer)
        reject(new Error('浏览器调试连接已断开'))
      }
      this.pending.clear()
    })
  }

  static async connect(url, timeoutMs = 10000) {
    const ws = new WebSocket(url)
    await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('连接浏览器调试端口超时')), timeoutMs)
      ws.addEventListener('open', () => { clearTimeout(timer); resolve() }, { once: true })
      ws.addEventListener('error', () => { clearTimeout(timer); reject(new Error('连不上浏览器调试端口')) }, { once: true })
    })
    return new CdpConnection(ws)
  }

  send(method, params = {}, timeoutMs = 30000) {
    if (this.closed) return Promise.reject(new Error('浏览器调试连接已关闭'))
    return new Promise((resolve, reject) => {
      const id = ++this.seq
      const timer = setTimeout(() => {
        this.pending.delete(id)
        reject(new Error(`CDP 调用超时: ${method}`))
      }, timeoutMs)
      this.pending.set(id, { resolve, reject, timer })
      this.ws.send(JSON.stringify({ id, method, params }))
    })
  }

  close() {
    try { this.ws.close() } catch {}
  }
}

export class BrowserSession {
  constructor({ connection, port, profileDir, browserPath, launched, child, headless }) {
    Object.assign(this, { connection, port, profileDir, browserPath, launched, child, headless })
  }

  static async start(options = {}) {
    const port = Number(options.port || process.env.SOUTU_JM_BROWSER_PORT || 9333)
    const profileDir = path.resolve(options.profileDir || defaultProfileDir())
    const browserPath = findBrowser(options.browser)
    let version = await probe(port)
    let launched = false
    let child = null
    if (!version) {
      fs.mkdirSync(profileDir, { recursive: true })
      const args = [
        `--remote-debugging-port=${port}`,
        `--user-data-dir=${profileDir}`,
        '--no-first-run',
        '--no-default-browser-check',
        '--window-size=1200,860',
        'about:blank',
      ]
      const proxy = options.proxy || process.env.SOUTU_JM_PROXY
      if (proxy) args.unshift(`--proxy-server=${proxy}`)
      if (options.headless) args.unshift('--headless=new')
      child = spawn(browserPath, args, { detached: true, stdio: 'ignore', windowsHide: !!options.headless })
      child.unref()
      launched = true
      const deadline = Date.now() + Number(options.startupTimeoutMs || 25000)
      while (Date.now() < deadline) {
        await sleep(400)
        version = await probe(port)
        if (version) break
      }
      if (!version) throw new Error(`浏览器调试端口 ${port} 没起来。检查浏览器路径或端口是否被占用。`)
    }
    let list = []
    try {
      const res = await fetch(endpoint(port, '/json/list'), { signal: AbortSignal.timeout(3000) })
      list = await res.json()
    } catch {}
    let page = list.find((item) => item.type === 'page' && item.webSocketDebuggerUrl)
    if (!page) {
      try {
        const res = await fetch(endpoint(port, '/json/new?about:blank'), { method: 'PUT', signal: AbortSignal.timeout(5000) })
        if (res.ok) page = await res.json()
      } catch {}
    }
    if (!page?.webSocketDebuggerUrl) throw new Error('浏览器里没有可用的页面')
    const connection = await CdpConnection.connect(page.webSocketDebuggerUrl)
    await connection.send('Page.enable')
    await connection.send('Runtime.enable')
    return new BrowserSession({ connection, port, profileDir, browserPath, launched, child, headless: !!options.headless })
  }

  async navigate(url) {
    await this.connection.send('Page.navigate', { url })
  }

  async evaluate(expression, { awaitPromise = true, timeoutMs = 30000 } = {}) {
    const result = await this.connection.send('Runtime.evaluate', { expression, awaitPromise, returnByValue: true, userGesture: true }, timeoutMs)
    if (result.exceptionDetails) {
      const detail = result.exceptionDetails.exception?.description || result.exceptionDetails.text || '页面脚本执行失败'
      throw new Error(detail)
    }
    return result.result?.value
  }

  async info() {
    try {
      const raw = await this.evaluate('JSON.stringify({title:document.title,url:location.href,ready:document.readyState,cards:document.querySelectorAll(\'.list-col a[href*="/album/"]\').length,body:(document.body?.innerText||"").slice(0,5000)})', { timeoutMs: 5000 })
      return JSON.parse(raw)
    } catch { return { title: '', url: '', ready: 'loading', cards: 0, body: '' } }
  }

  /** 轮询直到 predicate 返回 true；Cloudflare 验证期间页面跳转导致的 evaluate 失败会被忽略。 */
  async waitFor(predicate, { timeoutMs = 60000, intervalMs = 1500, label = '页面' } = {}) {
    const deadline = Date.now() + timeoutMs
    let last = null
    while (Date.now() < deadline) {
      last = await this.info()
      if (await predicate(last)) return last
      await sleep(intervalMs)
    }
    throw new Error(`${label}没有在 ${Math.round(timeoutMs / 1000)} 秒内加载好（当前标题：${last?.title || '空'}）`)
  }

  async close() {
    try { this.connection?.close() } catch {}
    if (this.launched) {
      try {
        const version = await probe(this.port)
        if (version?.webSocketDebuggerUrl) {
          const browserWs = new WebSocket(version.webSocketDebuggerUrl)
          await new Promise((resolve) => {
            browserWs.addEventListener('open', resolve, { once: true })
            browserWs.addEventListener('error', resolve, { once: true })
            setTimeout(resolve, 2000)
          })
          browserWs.send(JSON.stringify({ id: 1, method: 'Browser.close' }))
          await sleep(500)
        }
      } catch {}
    }
  }
}

export function isChallengeTitle(title = '') {
  return /just a moment|attention required|请稍候|正在验证|checking your browser/i.test(title)
}
