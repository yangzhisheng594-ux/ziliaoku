import { spawn, spawnSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { launchChrome, waitForPage, connectCdp } from './cdp.mjs'

const root = resolve(import.meta.dirname, '../..')
const config = JSON.parse(readFileSync(join(root, 'scripts/loop/config.json'), 'utf8'))
const WEB_PORT = 4197
const CDP_PORT = 9339
const url = `http://127.0.0.1:${WEB_PORT}/?platform=android`
const sleep = ms => new Promise(r => setTimeout(r, ms))
const FAKE = `window.NativeAsr = { isAvailable: () => true, requestPermission: () => true, start: () => { let n = 0; window.__t && clearInterval(window.__t); window.__t = setInterval(() => { window.__nativeAsrEvent && window.__nativeAsrEvent({ type: 'final', text: '第' + (++n) + '句转写内容测试' }) }, 1200) }, stop: () => clearInterval(window.__t), cancel: () => clearInterval(window.__t) };`

const preview = spawn('npx', ['vite', 'preview', '--host', '127.0.0.1', '--port', String(WEB_PORT)], { cwd: root, shell: true, windowsHide: true })
let chrome
try {
  const deadline = Date.now() + 30000
  while (Date.now() < deadline) { try { const r = await fetch(`http://127.0.0.1:${WEB_PORT}/`); if (r.ok) break } catch { /* */ } await sleep(300) }
  chrome = launchChrome({ chromePath: config.env.CHROME, port: CDP_PORT, url, width: 390, height: 844, extraArgs: ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream'] })
  const info = await waitForPage(CDP_PORT)
  const cdp = await connectCdp(info.webSocketDebuggerUrl)
  await cdp.send('Page.enable')
  await cdp.send('Page.addScriptToEvaluateOnNewDocument', { source: FAKE })
  await cdp.send('Runtime.enable')
  await cdp.send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 2, mobile: true })
  await cdp.send('Page.navigate', { url })
  await sleep(2000)
  await cdp.evaluate(`(() => { const m = document.querySelector('.update-modal'); if (m) (m.querySelector('.button-primary')||m.querySelector('.icon-button')).click(); return true })()`)

  const click = async sel => { await cdp.evaluate(`(() => { const el = document.querySelector(${JSON.stringify(sel)}); el && el.click(); return true })()`); await sleep(600) }
  await click('.recorder-main')
  await sleep(3000)
  await click('.recorder-actions button:nth-child(3)')
  await sleep(2000)
  const t = await cdp.evaluate(`(() => ({ status: document.querySelector('.recorder-status b')?.textContent, time: document.querySelector('.recorder-status strong')?.textContent, lines: document.querySelector('.recorder-panel .recorder-status') ? (document.body.innerText.match(/(\\d+) 句/)||[])[1] : '?' })())`)
  console.log('录音结束后的状态条:', JSON.stringify(t))
  const geo = await cdp.evaluate(`(() => {
    const tabbar = document.querySelector('.mobile-tabbar').getBoundingClientRect()
    const del = document.querySelector('.recorder-list [aria-label="删除录音"]')
    const rec = document.querySelector('.recorder-list').getBoundingClientRect()
    const last = document.querySelector('.recorder-item').getBoundingClientRect()
    return {
      tabbarTop: Math.round(tabbar.top), tabbarH: Math.round(tabbar.height),
      listBottom: Math.round(rec.bottom), itemBottom: Math.round(last.bottom),
      delRect: del ? { top: Math.round(del.getBoundingClientRect().top), bottom: Math.round(del.getBoundingClientRect().bottom), h: Math.round(del.getBoundingClientRect().height) } : 'none',
      contentPadBottom: getComputedStyle(document.querySelector('.page-content')).paddingBottom,
    }
  })()`)
  console.log('录音页底部几何:', JSON.stringify(geo))
  await cdp.screenshot(join(root, 'output/audit/probe-record-bottom.png'))
  cdp.close()
} finally {
  if (chrome?.child) try { spawnSync('taskkill', ['/pid', String(chrome.child.pid), '/T', '/F'], { windowsHide: true }) } catch { /* */ }
  try { spawnSync('taskkill', ['/pid', String(preview.pid), '/T', '/F'], { windowsHide: true }) } catch { /* */ }
}
