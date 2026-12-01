/**
 * 零依赖 Chrome DevTools Protocol 客户端（只用 Node 22 内置 WebSocket）。
 * 用途：Loop 的移动端 UI 门禁——真浏览器、真像素、真截图。
 */
import { spawn } from 'node:child_process'
import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

export function launchChrome({ chromePath, port, url, width = 430, height = 900, extraArgs = [] }) {
  const profile = mkdtempSync(join(tmpdir(), 'loop-chrome-'))
  const args = [
    `--remote-debugging-port=${port}`,
    `--user-data-dir=${profile}`,
    '--headless=new',
    '--no-first-run',
    '--no-default-browser-check',
    '--disable-extensions',
    '--disable-background-networking',
    '--disable-sync',
    '--hide-scrollbars',
    `--window-size=${width},${height}`,
    ...extraArgs,
    url,
  ]
  const child = spawn(chromePath, args, { stdio: 'ignore', windowsHide: true })
  return { child, profile }
}

export async function waitForPage(port, { timeout = 15000 } = {}) {
  const deadline = Date.now() + timeout
  while (Date.now() < deadline) {
    try {
      const response = await fetch(`http://127.0.0.1:${port}/json/list`)
      const list = await response.json()
      const page = list.find(item => item.type === 'page' && item.webSocketDebuggerUrl)
      if (page) return page
    } catch { /* chrome 还没起 */ }
    await new Promise(resolve => setTimeout(resolve, 250))
  }
  throw new Error(`Chrome 调试端口 ${port} 在 ${timeout}ms 内没就绪`)
}

export async function connectCdp(wsUrl) {
  const ws = new WebSocket(wsUrl)
  let seq = 0
  const pending = new Map()
  const listeners = new Map()
  await new Promise((resolve, reject) => {
    ws.addEventListener('open', resolve, { once: true })
    ws.addEventListener('error', () => reject(new Error('CDP WebSocket 连接失败')), { once: true })
  })
  ws.addEventListener('message', event => {
    const message = JSON.parse(event.data)
    if (message.id && pending.has(message.id)) {
      const { resolve, reject } = pending.get(message.id)
      pending.delete(message.id)
      if (message.error) reject(new Error(`${message.error.message || 'CDP 错误'}：${JSON.stringify(message.error)}`))
      else resolve(message.result)
      return
    }
    if (message.method) (listeners.get(message.method) || []).forEach(fn => fn(message.params))
  })
  const send = (method, params = {}) => new Promise((resolve, reject) => {
    const id = ++seq
    pending.set(id, { resolve, reject })
    ws.send(JSON.stringify({ id, method, params }))
  })
  const once = (method, timeout = 10000) => new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`等待 ${method} 超时`)), timeout)
    const fn = params => { clearTimeout(timer); resolve(params) }
    const bucket = listeners.get(method) || []
    bucket.push(fn)
    listeners.set(method, bucket)
  })
  const on = (method, fn) => {
    const bucket = listeners.get(method) || []
    bucket.push(fn)
    listeners.set(method, bucket)
  }
  return {
    send,
    once,
    on,
    async evaluate(expression) {
      const result = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true })
      if (result.exceptionDetails) throw new Error(`页面执行异常：${result.exceptionDetails.text}`)
      return result.result.value
    },
    async screenshot(filePath) {
      const shot = await send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false })
      writeFileSync(filePath, Buffer.from(shot.data, 'base64'))
    },
    close() { try { ws.close() } catch { /* 已断开 */ } },
  }
}
