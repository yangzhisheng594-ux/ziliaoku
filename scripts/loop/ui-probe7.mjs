import { spawn, spawnSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { launchChrome, waitForPage, connectCdp } from './cdp.mjs'

const root = resolve(import.meta.dirname, '../..')
const config = JSON.parse(readFileSync(join(root, 'scripts/loop/config.json'), 'utf8'))
const WEB_PORT = 4201
const CDP_PORT = 9343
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
  await sleep(900)
  const read = async () => cdp.evaluate(`(() => { const b = document.querySelector('.exam-card-actions button[aria-pressed]'); return { aria: b.getAttribute('aria-label'), pressed: b.getAttribute('aria-pressed'), likes: b.textContent.trim(), cls: b.className } })()`)
  const tap = async () => {
    const pos = await cdp.evaluate(`(() => { const b = document.querySelector('.exam-card-actions button[aria-pressed]'); b.scrollIntoView({block:'center'}); const r = b.getBoundingClientRect(); return { x: r.x + r.width/2, y: r.y + r.height/2 } })()`)
    await cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: pos.x, y: pos.y })
    await cdp.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: pos.x, y: pos.y, button: 'left', clickCount: 1 })
    await cdp.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: pos.x, y: pos.y, button: 'left', clickCount: 1 })
    await sleep(800)
    return read()
  }
  console.log('初始:', JSON.stringify(await read()))
  console.log('第一次:', JSON.stringify(await tap()))
  console.log('第二次:', JSON.stringify(await tap()))
  console.log('第三次:', JSON.stringify(await tap()))
  // 下载空链接提示
  await cdp.evaluate(`(() => { const b = [...document.querySelectorAll('.exam-card-actions .button')].find(x => x.textContent.includes('暂无文件')); b && b.click(); return true })()`)
  await sleep(600)
  console.log('下载提示:', (await cdp.evaluate(`(document.querySelector('.exam-message')?.textContent || 'none')`)))
  cdp.close()
} finally {
  if (chrome?.child) try { spawnSync('taskkill', ['/pid', String(chrome.child.pid), '/T', '/F'], { windowsHide: true }) } catch { /* */ }
  try { spawnSync('taskkill', ['/pid', String(preview.pid), '/T', '/F'], { windowsHide: true }) } catch { /* */ }
}
