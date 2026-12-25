// OneBot 11 最小客户端：把 jm 号以群消息发给 tj 插件触发下载。
// 说明：如果发消息的账号就是 Yunzai 自己，且 NapCat 没开 reportSelfMessage，
// 这条自发消息不会被 Yunzai 当成用户指令；那种情况用 --via local 调 jmcomic 更稳。

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

export function normalizeJmId(value) {
  const id = String(value || '').trim().replace(/^jm/i, '')
  if (!/^\d+$/.test(id)) throw new Error(`jm 号应该是纯数字（或 jm123456 这种），收到的是：${value}`)
  return id
}

export function buildTjCommand(jmId, prefix = 'jm') {
  return `${prefix}${normalizeJmId(jmId)}`
}

export async function sendGroupText({ url, token = '', groupId, text, timeoutMs = 15000 }) {
  if (!url) throw new Error('没有配置 OneBot WebSocket 地址（ONEBOT_WS_URL 或 --onebot）')
  if (!/^wss?:\/\//i.test(url)) throw new Error('OneBot WS 地址要以 ws:// 或 wss:// 开头')
  if (!groupId) throw new Error('没有指定群号（ONEBOT_GROUP_ID 或 --group）')
  let target
  try {
    target = new URL(url)
    if (token) target.searchParams.set('access_token', token)
  } catch { throw new Error('OneBot WS 地址格式不对') }

  const ws = new WebSocket(target.toString())
  await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('连接 OneBot WebSocket 超时')), timeoutMs)
    ws.addEventListener('open', () => { clearTimeout(timer); resolve() }, { once: true })
    ws.addEventListener('error', () => { clearTimeout(timer); reject(new Error('连不上 OneBot WebSocket')) }, { once: true })
  })
  try {
    const numericGroup = /^\d+$/.test(String(groupId)) ? Number(groupId) : groupId
    const echo = `soutu-jm-${Date.now()}-${Math.random().toString(16).slice(2)}`
    const reply = await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('OneBot 没在超时前返回发送结果')), timeoutMs)
      const onMessage = (event) => {
        try {
          const data = JSON.parse(event.data)
          if (data.echo !== echo) return
          clearTimeout(timer)
          ws.removeEventListener('message', onMessage)
          resolve(data)
        } catch {}
      }
      ws.addEventListener('message', onMessage)
      ws.send(JSON.stringify({
        action: 'send_group_msg',
        params: { group_id: numericGroup, message: [{ type: 'text', data: { text } }] },
        echo,
      }))
    })
    if (reply.status === 'failed' || (reply.retcode !== undefined && reply.retcode !== 0)) {
      throw new Error(`OneBot 发送失败：${reply.message || reply.wording || JSON.stringify(reply)}`)
    }
    return { ok: true, text, messageId: reply.data?.message_id ?? null, raw: reply }
  } finally {
    try { ws.close() } catch {}
    await sleep(50)
  }
}

/** 发一条 jm<号> 到群里，让 Yunzai 的 tj 插件下载。 */
export async function triggerTjDownload({
  jmId,
  groupId,
  onebotUrl = process.env.ONEBOT_WS_URL,
  onebotToken = process.env.ONEBOT_ACCESS_TOKEN || '',
  prefix = process.env.JM_COMMAND_PREFIX || 'jm',
}) {
  const id = normalizeJmId(jmId)
  const text = buildTjCommand(id, prefix)
  const sent = await sendGroupText({ url: onebotUrl, token: onebotToken, groupId: groupId || process.env.ONEBOT_GROUP_ID, text })
  return { ok: true, via: 'tj', jmId: id, text, groupId: groupId || process.env.ONEBOT_GROUP_ID, messageId: sent.messageId }
}
