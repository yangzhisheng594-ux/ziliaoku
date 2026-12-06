#!/usr/bin/env node
/**
 * W1 小样验证：脚本自己拉起 Vite dev server + 真 Chrome，
 * 逐个点击格式按钮，读日志区判定 Open File Viewer 的渲染结果。
 *
 * 关键：Vite 与 Chrome 都是本 Node 进程的子进程，共享网络命名空间，
 * 规避「bash 沙箱里的 Chrome 连不上独立后台任务里的 Vite」问题。
 *
 * 这是验证工具，不属于 1.0 业务代码。
 */
import { execFileSync, spawn } from 'node:child_process'
import http from 'node:http'
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { launchChrome, waitForPage, connectCdp } from './cdp.mjs'

const ROOT = process.cwd()
const PORT = 5199
const URL = `http://127.0.0.1:${PORT}/samples/viewer.html`
const CHROME = process.env.CHROME_PATH || 'C:/Program Files/Google/Chrome/Application/chrome.exe'
const CDP_PORT = 51991
const OUT = join(ROOT, 'output', 'w1-viewer')
const sleep = ms => new Promise(r => setTimeout(r, ms))

function killTree(child) {
  if (!child?.pid) return
  try { execFileSync('taskkill', ['/pid', String(child.pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true }) } catch { /* 已退 */ }
}

function httpGet(url) {
  return new Promise((resolve, reject) => {
    const req = http.get(url, res => {
      let d = ''
      res.on('data', c => { d += c })
      res.on('end', () => resolve({ status: res.statusCode, body: d }))
    })
    req.on('error', reject)
    req.setTimeout(2000, () => req.destroy(new Error('timeout')))
  })
}

async function waitVite() {
  for (let i = 0; i < 60; i++) {
    try {
      const r = await httpGet(URL)
      if (r.status === 200) return true
    } catch { /* 还没起来 */ }
    await sleep(500)
  }
  return false
}

async function main() {
  mkdirSync(OUT, { recursive: true })
  let vite, chromeChild
  try {
    // 1) 拉起 Vite（直接调 node 入口，进程树干净，可整树 kill）
    vite = spawn('node', ['node_modules/vite/bin/vite.js', '--port', String(PORT), '--strictPort', '--host', '127.0.0.1'], {
      cwd: ROOT, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true,
    })
    let viteLog = ''
    vite.stdout?.on('data', d => { viteLog += d.toString() })
    vite.stderr?.on('data', d => { viteLog += d.toString() })
    const up = await waitVite()
    if (!up) throw new Error('Vite 未就绪:\n' + viteLog.slice(-1000))
    console.log('VITE_UP=' + URL)

    // 2) 真 Chrome + CDP：先开空白页，启用监听后再导航，捕获加载期异常
    const launched = launchChrome({ chromePath: CHROME, port: CDP_PORT, url: 'about:blank', width: 1100, height: 900 })
    chromeChild = launched.child
    const cdp = await connectCdp((await waitForPage(CDP_PORT)).webSocketDebuggerUrl)
    await cdp.send('Runtime.enable')
    await cdp.send('Log.enable')
    await cdp.send('Page.enable')
    await cdp.send('Network.enable')
    const errors = []
    const reqUrls = new Map()
    cdp.on('Runtime.exceptionThrown', p => errors.push('EXC: ' + (p.exceptionDetails?.exception?.description || p.exceptionDetails?.text || 'exception')))
    cdp.on('Log.entryAdded', p => { if (p.entry.level === 'error') errors.push('LOG: ' + p.entry.text) })
    cdp.on('Network.requestWillBeSent', p => reqUrls.set(p.requestId, p.request.url))
    cdp.on('Network.loadingFailed', p => errors.push('NET_FAIL: ' + p.errorText + ' ' + (reqUrls.get(p.requestId) || '')))
    await cdp.send('Page.navigate', { url: URL })

    try {
      // 等页面脚本初始化（最多 8 秒）
      let ready = ''
      for (let i = 0; i < 16; i++) {
        try { ready = String(await cdp.evaluate(`document.getElementById('log')?.textContent || ''`)) } catch { /* 导航中 */ }
        if (ready.includes('ready.')) break
        await sleep(500)
      }
      console.log('INIT_LOG=' + JSON.stringify(ready.slice(-300)))
      if (errors.length) console.log('LOAD_ERRORS=' + JSON.stringify(errors).slice(0, 2000))
      if (!ready.includes('ready.')) throw new Error('小样页面未初始化（模块可能未加载）：' + ready.slice(-300))

      const cases = [
        ['b-pdf', 'PDF'],
        ['b-png', 'PNG'],
        ['b-txt', 'TXT'],
        ['b-md', 'MD'],
        ['b-csv', 'CSV'],
        ['b-docx', 'DOCX'],
      ]
      const results = []
      for (const [id, label] of cases) {
        await cdp.evaluate(`document.getElementById('${id}').click(); true`)
        await sleep(1000)
        const log = String(await cdp.evaluate(`document.getElementById('log').textContent`))
        const tail = log.split('\n').filter(l => l.includes(`[${label}]`)).join(' | ')
        const boxHtml = String(await cdp.evaluate(`document.getElementById('box').innerHTML.slice(0,200)`))
        const hasCanvas = await cdp.evaluate(`document.querySelectorAll('#box canvas').length`)
        const hasText = await cdp.evaluate(`document.getElementById('box').innerText.length`)
        results.push({ label, tail, hasCanvas, hasText, boxStart: boxHtml.slice(0, 80) })
        console.log(`CASE ${label}: canvas=${hasCanvas} textLen=${hasText} log=${tail}`)
      }
      await cdp.screenshot(join(OUT, 'last-case.png'))
      writeFileSync(join(OUT, 'results.json'), JSON.stringify({ url: URL, results, errors }, null, 2))
      console.log('ERRORS=' + JSON.stringify(errors))
      const fail = results.filter(r => /THROW|onError/.test(r.tail))
      console.log('VERDICT=' + (fail.length === 0 ? 'PASS' : 'FAIL: ' + fail.map(f => f.label).join(',')))
    } finally {
      cdp.close()
    }
  } finally {
    if (chromeChild) killTree(chromeChild)
    if (vite) killTree(vite)
  }
}

main().catch(e => { console.error('W1_FAIL=' + e.message); process.exitCode = 1 })
