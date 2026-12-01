import { spawn, spawnSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { launchChrome, waitForPage, connectCdp } from './cdp.mjs'

const root = resolve(import.meta.dirname, '../..')
const config = JSON.parse(readFileSync(join(root, 'scripts/loop/config.json'), 'utf8'))
const WEB_PORT = 4200
const CDP_PORT = 9342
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
  await cdp.send('DOM.enable')
  await cdp.send('Runtime.enable')
  await cdp.send('Page.setInterceptFileChooserDialog', { enabled: true })
  await cdp.send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 2, mobile: true })
  await cdp.send('Page.navigate', { url })
  await sleep(2000)
  await cdp.evaluate(`(() => { const m = document.querySelector('.update-modal'); if (m) (m.querySelector('.button-primary')||m.querySelector('.icon-button')).click(); return true })()`)
  await cdp.evaluate(`(() => { const b = [...document.querySelectorAll('.mobile-tabbar button')].find(x => x.textContent.includes('资料')); b && b.click(); return true })()`)
  await sleep(700)
  await cdp.evaluate(`(() => { const b = [...document.querySelectorAll('button')].find(x => x.textContent.includes('添加资料')); b && b.click(); return true })()`)
  await sleep(500)
  const chooser = cdp.once('Page.fileChooserOpened', 8000)
  const tapSel = async sel => {
    await cdp.evaluate(`(() => { const el = document.querySelector(${JSON.stringify(sel)}); el && el.scrollIntoView({block:'center'}); return true })()`)
    await sleep(250)
    const pos = await cdp.evaluate(`(() => { const el = document.querySelector(${JSON.stringify(sel)}); if (!el) return null; const r = el.getBoundingClientRect(); return { x: r.x + r.width/2, y: r.y + r.height/2 } })()`)
    if (!pos) return false
    await cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: pos.x, y: pos.y })
    await cdp.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: pos.x, y: pos.y, button: 'left', clickCount: 1 })
    await cdp.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: pos.x, y: pos.y, button: 'left', clickCount: 1 })
    await sleep(600)
    return true
  }
  await tapSel('.import-menu-option')
  const ev = await chooser.catch(() => null)
  if (ev) await cdp.send('DOM.setFileInputFiles', { files: [join(root, 'output/audit/flow-quiz-result.png')], backendNodeId: ev.backendNodeId })
  await sleep(2500)
  await tapSel('.document-tile')
  await sleep(1200)
  const header = await cdp.evaluate(`(() => [...document.querySelectorAll('.reader-shell button')].map(el => { const r = el.getBoundingClientRect(); return { t: (el.getAttribute('aria-label')||el.textContent||'').trim().slice(0,16), x: Math.round(r.x), w: Math.round(r.width), h: Math.round(r.height), cls: String(el.className).slice(0,24) } }) )()`)
  console.log('阅读器按钮:', JSON.stringify(header))
  console.log('页面:', (await cdp.evaluate(`(document.body.innerText||'').replace(/\\s+/g,' ').slice(0,120)`)))
  // 点标记读完
  const clicked = await cdp.evaluate(`(() => { const b = [...document.querySelectorAll('.reader-shell button')].find(x => (x.textContent||'').includes('标记读完')); if (!b) return 'none'; b.setAttribute('data-audit','fin'); return 'found' })()`)
  console.log('标记读完按钮:', clicked)
  const pos = await cdp.evaluate(`(() => { const el = document.querySelector('[data-audit="fin"]'); if (!el) return null; el.removeAttribute('data-audit'); const r = el.getBoundingClientRect(); return { x: r.x + r.width/2, y: r.y + r.height/2 } })()`)
  if (pos) {
    await cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: pos.x, y: pos.y })
    await cdp.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: pos.x, y: pos.y, button: 'left', clickCount: 1 })
    await cdp.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: pos.x, y: pos.y, button: 'left', clickCount: 1 })
    await sleep(900)
  }
  console.log('点击后页面:', (await cdp.evaluate(`(document.body.innerText||'').replace(/\\s+/g,' ').slice(0,140)`)))
  await cdp.screenshot(join(root, 'output/audit/probe-reader-finished.png'))
  cdp.close()
} finally {
  if (chrome?.child) try { spawnSync('taskkill', ['/pid', String(chrome.child.pid), '/T', '/F'], { windowsHide: true }) } catch { /* */ }
  try { spawnSync('taskkill', ['/pid', String(preview.pid), '/T', '/F'], { windowsHide: true }) } catch { /* */ }
}
