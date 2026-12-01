import { spawn, spawnSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { launchChrome, waitForPage, connectCdp } from './cdp.mjs'

const root = resolve(import.meta.dirname, '../..')
const config = JSON.parse(readFileSync(join(root, 'scripts/loop/config.json'), 'utf8'))
const WEB_PORT = 4198
const CDP_PORT = 9340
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
  await cdp.send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 2, mobile: true })
  await cdp.send('Page.navigate', { url })
  await sleep(2000)
  await cdp.evaluate(`(() => { const m = document.querySelector('.update-modal'); if (m) (m.querySelector('.button-primary')||m.querySelector('.icon-button')).click(); return true })()`)
  await cdp.evaluate(`(() => { const b = [...document.querySelectorAll('.mobile-tabbar button')].find(x => x.textContent.includes('资料')); b && b.click(); return true })()`)
  await sleep(800)
  console.log('shelf-add 存在:', await cdp.evaluate(`Boolean(document.querySelector('.shelf-add'))`))
  const rect = await cdp.evaluate(`(() => { const el = document.querySelector('.shelf-add'); el.scrollIntoView({block:'center'}); const r = el.getBoundingClientRect(); return { x: r.x + r.width/2, y: r.y + r.height/2, w: r.width, h: r.height, top: r.top } })()`)
  console.log('shelf-add 位置:', JSON.stringify(rect))
  await cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: rect.x, y: rect.y })
  await cdp.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: rect.x, y: rect.y, button: 'left', clickCount: 1 })
  await cdp.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: rect.x, y: rect.y, button: 'left', clickCount: 1 })
  await sleep(600)
  console.log('真实点击后 菜单存在:', await cdp.evaluate(`Boolean(document.querySelector('.import-menu'))`))
  console.log('elementFromPoint:', await cdp.evaluate(`(() => { const el = document.elementFromPoint(${rect.x}, ${rect.y}); return el ? el.className + ' / ' + el.tagName : 'none' })()`))
  console.log('选项数:', await cdp.evaluate(`document.querySelectorAll('.import-menu-option').length`))
  console.log('页面片段:', (await cdp.evaluate(`(document.body.innerText||'').replace(/\\s+/g,' ').slice(0,160)`)))
  await cdp.screenshot(join(root, 'output/audit/probe-importmenu.png'))
  cdp.close()
} finally {
  if (chrome?.child) try { spawnSync('taskkill', ['/pid', String(chrome.child.pid), '/T', '/F'], { windowsHide: true }) } catch { /* */ }
  try { spawnSync('taskkill', ['/pid', String(preview.pid), '/T', '/F'], { windowsHide: true }) } catch { /* */ }
}
