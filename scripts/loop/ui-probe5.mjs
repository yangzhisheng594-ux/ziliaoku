import { spawn, spawnSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { launchChrome, waitForPage, connectCdp } from './cdp.mjs'

const root = resolve(import.meta.dirname, '../..')
const config = JSON.parse(readFileSync(join(root, 'scripts/loop/config.json'), 'utf8'))
const WEB_PORT = 4199
const CDP_PORT = 9341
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
  await sleep(800)
  const tapSel = async sel => {
    await cdp.evaluate(`(() => { const el = document.querySelector(${JSON.stringify(sel)}); el && el.scrollIntoView({block:'center'}); return true })()`)
    await sleep(300)
    const pos = await cdp.evaluate(`(() => { const el = document.querySelector(${JSON.stringify(sel)}); if (!el) return null; const r = el.getBoundingClientRect(); return { x: r.x + r.width/2, y: r.y + r.height/2 } })()`)
    if (!pos) return false
    await cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: pos.x, y: pos.y })
    await cdp.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: pos.x, y: pos.y, button: 'left', clickCount: 1 })
    await cdp.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: pos.x, y: pos.y, button: 'left', clickCount: 1 })
    await sleep(700)
    return true
  }
  await tapSel('.shelf-home-heading, .empty-state button')
  await cdp.evaluate(`(() => { const b = [...document.querySelectorAll('button')].find(x => x.textContent.includes('添加资料')); b && b.click(); return true })()`)
  await sleep(600)
  const chooser = cdp.once('Page.fileChooserOpened', 8000)
  await tapSel('.import-menu-option')
  const ev = await chooser.catch(() => null)
  if (ev) await cdp.send('DOM.setFileInputFiles', { files: [join(root, 'output/audit/page-home.png')], backendNodeId: ev.backendNodeId })
  await sleep(2500)
  console.log('导入后:', (await cdp.evaluate(`(document.body.innerText||'').replace(/\\s+/g,' ').slice(0,100)`)))
  await cdp.evaluate(`document.querySelector('.document-tile').click()`)
  await sleep(2000)
  console.log('打开后页面:', (await cdp.evaluate(`(document.body.innerText||'').replace(/\\s+/g,' ').slice(0,160)`)))
  const layers = await cdp.evaluate(`(() => {
    const info = sel => { const els = [...document.querySelectorAll(sel)]; return els.map(el => { const r = el.getBoundingClientRect(); return { cls: String(el.className).slice(0,60), top: Math.round(r.top), h: Math.round(r.height), w: Math.round(r.width), z: getComputedStyle(el).zIndex, pos: getComputedStyle(el).position, display: getComputedStyle(el).display } }) }
    return { reader: info('.reader-shell, .reader, .pdf-reader, .image-reader, .format-reader, .reader-page'), overlay: info('.reader-overlay'), direct: info('.page-content') }
  })()`)
  console.log('层级:', JSON.stringify(layers, null, 1))
  console.log('canvas/img 尺寸:', JSON.stringify(await cdp.evaluate(`(() => [...document.querySelectorAll('canvas, img')].map(el => { const r = el.getBoundingClientRect(); return { tag: el.tagName, top: Math.round(r.top), h: Math.round(r.height), w: Math.round(r.width), z: getComputedStyle(el).zIndex } }))()`)))
  await cdp.screenshot(join(root, 'output/audit/probe-reader.png'))
  cdp.close()
} finally {
  if (chrome?.child) try { spawnSync('taskkill', ['/pid', String(chrome.child.pid), '/T', '/F'], { windowsHide: true }) } catch { /* */ }
  try { spawnSync('taskkill', ['/pid', String(preview.pid), '/T', '/F'], { windowsHide: true }) } catch { /* */ }
}
