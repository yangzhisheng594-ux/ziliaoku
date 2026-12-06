#!/usr/bin/env node
/**
 * W2 后缀分派小样验证：先用 Vite 把小样静态构建出来，再用极简静态服务器喂给真 Chrome，
 * 点击「运行全部分派用例」，读 window.__ROUTE_RESULTS__ 判定每条路由是否符合预期。
 *
 * 为什么不用 Vite dev server：dev 的依赖预打包 + HMR full-reload 时机不确定，
 * 冷启动能让浏览器端 8~20s 都等不到模块执行。静态构建没有开发服务器这一层，
 * 加载耗时稳定在百毫秒级（实测 READY_MS < 1s，构建一次 ~3s）。
 *
 * 这是验证工具，不属于 1.0 业务代码。
 */
import { execFileSync } from 'node:child_process'
import http from 'node:http'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { extname, join, resolve, sep } from 'node:path'
import { build } from 'vite'
import { launchChrome, waitForPage, connectCdp } from './cdp.mjs'

const ROOT = process.cwd()
const PORT = 5199
const URL = `http://127.0.0.1:${PORT}/samples/route.html`
const CHROME = process.env.CHROME_PATH || 'C:/Program Files/Google/Chrome/Application/chrome.exe'
const CDP_PORT = 51992
const OUT = join(ROOT, 'output', 'w2-route')
const STATIC = join(OUT, 'static')
const sleep = ms => new Promise(r => setTimeout(r, ms))

const MIME = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.json': 'application/json', '.svg': 'image/svg+xml', '.png': 'image/png',
  '.woff2': 'font/woff2', '.map': 'application/json',
}

function killTree(child) {
  if (!child?.pid) return
  try { execFileSync('taskkill', ['/pid', String(child.pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true }) } catch { /* 已退 */ }
}

function startStaticServer() {
  const server = http.createServer((req, res) => {
    let pathname = decodeURIComponent((req.url || '/').split('?')[0])
    if (pathname === '/') pathname = '/samples/route.html'
    const file = resolve(STATIC, '.' + pathname)
    if (!file.startsWith(STATIC + sep) || !existsSync(file)) {
      res.writeHead(404); res.end('not found'); return
    }
    res.writeHead(200, { 'Content-Type': MIME[extname(file).toLowerCase()] || 'application/octet-stream' })
    res.end(readFileSync(file))
  })
  return new Promise((resolveReady, reject) => {
    server.once('error', reject)
    server.listen(PORT, '127.0.0.1', () => resolveReady(server))
  })
}

async function main() {
  mkdirSync(OUT, { recursive: true })
  let chromeChild, server
  try {
    const tBuild = Date.now()
    await build({
      root: ROOT,
      configFile: false,
      logLevel: 'warn',
      build: {
        outDir: STATIC,
        emptyOutDir: true,
        rollupOptions: { input: 'samples/route.html' },
      },
    })
    console.log('BUILD_MS=' + (Date.now() - tBuild))

    server = await startStaticServer()
    console.log('STATIC_UP=' + URL)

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
    await cdp.send('Page.navigate', { url: URL })

    try {
      const tNav = Date.now()
      let ready = ''
      for (let i = 0; i < 40; i++) {
        try { ready = String(await cdp.evaluate(`document.getElementById('log')?.textContent || ''`)) } catch { /* 导航中 */ }
        if (ready.includes('ready.')) break
        await sleep(500)
      }
      console.log('READY_MS=' + (Date.now() - tNav))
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
    if (server) server.close()
  }
}

main().catch(e => { console.error('W2_FAIL=' + e.message); process.exitCode = 1 })
