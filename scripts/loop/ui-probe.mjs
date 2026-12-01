import { spawn, spawnSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { launchChrome, waitForPage, connectCdp } from './cdp.mjs'

const root = resolve(import.meta.dirname, '../..')
const config = JSON.parse(readFileSync(join(root, 'scripts/loop/config.json'), 'utf8'))
const WEB_PORT = 4194
const CDP_PORT = 9336
const url = `http://127.0.0.1:${WEB_PORT}/?platform=android`
const sleep = ms => new Promise(r => setTimeout(r, ms))

const preview = spawn('npx', ['vite', 'preview', '--host', '127.0.0.1', '--port', String(WEB_PORT)], { cwd: root, shell: true, windowsHide: true })
let chrome
try {
  const deadline = Date.now() + 30000
  while (Date.now() < deadline) { try { const r = await fetch(`http://127.0.0.1:${WEB_PORT}/`); if (r.ok) break } catch { /* */ } await sleep(300) }
  chrome = launchChrome({ chromePath: config.env.CHROME, port: CDP_PORT, url, width: 390, height: 844 })
  const info = await waitForPage(CDP_PORT)
  const cdp = await connectCdp(info.webSocketDebuggerUrl)
  await cdp.send('Page.enable')
  await cdp.send('Runtime.enable')
  await cdp.send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 2, mobile: true })
  await cdp.send('Page.navigate', { url })
  await sleep(2000)
  await cdp.evaluate(`(() => { const m = document.querySelector('.update-modal'); if (m) (m.querySelector('.button-primary')||m.querySelector('.icon-button')).click(); return true })()`)
  await cdp.evaluate(`(() => { const b = [...document.querySelectorAll('.mobile-tabbar button')].find(x => x.textContent.includes('真题')); b && b.click(); return true })()`)
  await sleep(800)

  const inputs = await cdp.evaluate(`(() => [...document.querySelectorAll('input, textarea')].map(el => ({ ph: el.getAttribute('placeholder'), cls: String(el.className).slice(0, 40), val: el.value, w: Math.round(el.getBoundingClientRect().width), h: Math.round(el.getBoundingClientRect().height), y: Math.round(el.getBoundingClientRect().y) })))()`)
  console.log('输入框清单:', JSON.stringify(inputs, null, 1))

  const typed = await cdp.evaluate(`(() => {
    const el = [...document.querySelectorAll('input')].find(x => (x.getAttribute('placeholder')||'').includes('搜索课程'))
    if (!el) return 'no-input'
    const proto = HTMLInputElement.prototype
    Object.getOwnPropertyDescriptor(proto, 'value').set.call(el, '量子力学')
    el.dispatchEvent(new Event('input', { bubbles: true }))
    return 'typed value=' + el.value
  })()`)
  console.log(typed)
  await sleep(600)
  const val = await cdp.evaluate(`(() => { const el = [...document.querySelectorAll('input')].find(x => (x.getAttribute('placeholder')||'').includes('搜索课程')); return el ? el.value : 'gone' })()`)
  console.log('输入后 value =', val)
  console.log('页面片段 =', (await cdp.evaluate(`(document.body.innerText||'').replace(/\\s+/g,' ').slice(0, 400)`)))
  await cdp.screenshot(join(root, 'output/audit/probe-search.png'))
  cdp.close()
} finally {
  if (chrome?.child) try { spawnSync('taskkill', ['/pid', String(chrome.child.pid), '/T', '/F'], { windowsHide: true }) } catch { /* */ }
  try { spawnSync('taskkill', ['/pid', String(preview.pid), '/T', '/F'], { windowsHide: true }) } catch { /* */ }
}
