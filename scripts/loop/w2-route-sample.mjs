#!/usr/bin/env node
/**
 * W2 后缀分派小样验证：脚本自拉 Vite + 真 Chrome，点击「运行全部分派用例」，
 * 读 window.__ROUTE_RESULTS__ 判定每条路由是否符合预期。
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
const URL = `http://127.0.0.1:${PORT}/samples/route.html`
const CHROME = process.env.CHROME_PATH || 'C:/Program Files/Google/Chrome/Application/chrome.exe'
const CDP_PORT = 51992
const OUT = join(ROOT, 'output', 'w2-route')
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
    try { const r = await httpGet(URL); if (r.status === 200) return true } catch { /* 还没起来 */ }
    await sleep(500)
  }
  return false
}

async function main() {
  mkdirSync(OUT, { recursive: true })
  let vite, chromeChild
  try {
    vite = spawn('node', ['node_modules/vite/bin/vite.js', '--port', String(PORT), '--strictPort', '--host', '127.0.0.1'], {
      cwd: ROOT, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true,
    })
    let viteLog = ''
    vite.stdout?.on('data', d => { viteLog += d.toString() })
    vite.stderr?.on('data', d => { viteLog += d.toString() })
    if (!await waitVite()) throw new Error('Vite 未就绪:\n' + viteLog.slice(-1000))
    console.log('VITE_UP=' + URL)
    // 预热：先请求一次模块，触发 Vite 依赖预打包，避免浏览器加载时 full-reload
    try { await httpGet(`http://127.0.0.1:${PORT}/samples/route.ts`) } catch { /* ignore */ }
    await sleep(1500)

    const launched = launchChrome({ chromePath: CHROME, port: CDP_PORT, url: 'about:blank', width: 1100, height: 900 })
    chromeChild = launched.child
    const cdp = await connectCdp((await waitForPage(CDP_PORT)).webSocketDebuggerUrl)
    await cdp.send('Runtime.enable')
    await cdp.send('Log.enable')
    await cdp.send('Page.enable')
    const errors = []
    cdp.on('Runtime.exceptionThrown', p => errors.push('EXC: ' + (p.exceptionDetails?.exception?.description || p.exceptionDetails?.text || 'exception')))
    cdp.on('Log.entryAdded', p => { if (p.entry.level === 'error' && !p.entry.text.includes('favicon')) errors.push('LOG: ' + p.entry.text) })
    cdp.on('Runtime.consoleAPICalled', p => { const t = p.args.map(a => a.value || a.description).join(' '); if (/error|fail|warn/i.test(p.type + t)) errors.push('CONSOLE: ' + t.slice(0, 300)) })
    cdp.on('Page.frameNavigated', () => { /* 页面重载会重置 log，等待循环会重试 */ })
    await cdp.send('Page.navigate', { url: URL })

    try {
      let ready = ''
      for (let i = 0; i < 40; i++) {
        try { ready = String(await cdp.evaluate(`document.getElementById('log')?.textContent || ''`)) } catch { /* 导航中 */ }
        if (ready.includes('ready.')) break
        await sleep(500)
      }
      console.log('INIT_LOG=' + JSON.stringify(ready.slice(-200)))
      if (!ready.includes('ready.')) throw new Error('页面未初始化：' + ready.slice(-200) + ' ERRORS=' + JSON.stringify(errors))

      await cdp.evaluate(`document.getElementById('b-run').click(); true`)
      await sleep(2500)
      const logText = String(await cdp.evaluate(`document.getElementById('log').textContent`))
      console.log('--- 分派日志 ---\n' + logText)

      const raw = await cdp.evaluate(`JSON.stringify(window.__ROUTE_RESULTS__ || [])`)
      let results = []
      try { results = JSON.parse(String(raw)) } catch { /* keep empty */ }
      const verdict = results.length > 0 && results.every(r => r.pass) ? 'PASS' : 'FAIL'
      console.log('RESULT_COUNT=' + results.length)
      console.log('ERRORS=' + JSON.stringify(errors))
      console.log('VERDICT=' + verdict)

      writeFileSync(join(OUT, 'results.json'), JSON.stringify({ url: URL, results, errors, verdict }, null, 2))
      await cdp.screenshot(join(OUT, 'result.png'))
    } finally {
      cdp.close()
    }
  } finally {
    if (chromeChild) killTree(chromeChild)
    if (vite) killTree(vite)
  }
}

main().catch(e => { console.error('W2_FAIL=' + e.message); process.exitCode = 1 })
