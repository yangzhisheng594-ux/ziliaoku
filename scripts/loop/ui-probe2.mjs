import { spawn, spawnSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { launchChrome, waitForPage, connectCdp } from './cdp.mjs'

const root = resolve(import.meta.dirname, '../..')
const config = JSON.parse(readFileSync(join(root, 'scripts/loop/config.json'), 'utf8'))
const WEB_PORT = 4196
const CDP_PORT = 9338
const url = `http://127.0.0.1:${WEB_PORT}/?platform=android`
const sleep = ms => new Promise(r => setTimeout(r, ms))

const preview = spawn('npx', ['vite', 'preview', '--host', '127.0.0.1', '--port', String(WEB_PORT)], { cwd: root, shell: true, windowsHide: true })
let chrome
try {
  const deadline = Date.now() + 30000
  while (Date.now() < deadline) { try { const r = await fetch(`http://127.0.0.1:${WEB_PORT}/`); if (r.ok) break } catch { /* */ } await sleep(300) }
  chrome = launchChrome({ chromePath: config.env.CHROME, port: CDP_PORT, url, width: 390, height: 844, extraArgs: ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream'] })
  const info = await waitForPage(CDP_PORT)
  const cdp = await connectCdp(info.webSocketDebuggerUrl)
  await cdp.send('Page.enable')
  await cdp.send('Runtime.enable')
  await cdp.send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 2, mobile: true })
  await cdp.send('Page.navigate', { url })
  await sleep(2000)
  await cdp.evaluate(`(() => { const m = document.querySelector('.update-modal'); if (m) (m.querySelector('.button-primary')||m.querySelector('.icon-button')).click(); return true })()`)

  const tab = async label => { await cdp.evaluate(`(() => { const b = [...document.querySelectorAll('.mobile-tabbar button')].find(x => x.textContent.replace(/\\s+/g,'') === ${JSON.stringify(label)}); b && b.click(); return true })()`); await sleep(700) }
  const box = async sel => cdp.evaluate(`(() => { const el = document.querySelector(${JSON.stringify(sel)}); if (!el) return 'none'; const r = el.getBoundingClientRect(); const st = getComputedStyle(el); return { w: Math.round(r.width), h: Math.round(r.height), display: st.display, fs: st.fontSize } })()`)

  await tab('真题')
  console.log('真题页触控尺寸:')
  for (const sel of ['.exam-tabs button', '.exam-card-actions button[aria-label="点赞"]', '.exam-card-actions button[aria-label="收藏"]', '.exam-head .button-primary', '.exam-toolbar .button']) {
    console.log(`  ${sel}`, JSON.stringify(await box(sel)))
  }
  await tab('刷题')
  for (const sel of ['.exam-tabs button', '.quiz-set-card', '.quiz-privacy']) console.log(`  ${sel}`, JSON.stringify(await box(sel)))
  await tab('资料')
  const menu = await cdp.evaluate(`(() => { const b = document.querySelector('.shelf-add') || [...document.querySelectorAll('button')].find(x => x.textContent.includes('添加资料')); b && b.click(); return true })()`)
  void menu
  await sleep(500)
  console.log('导入菜单项:', JSON.stringify(await cdp.evaluate(`(() => [...document.querySelectorAll('.import-menu-option')].map(el => ({ text: el.textContent.replace(/\\s+/g,' ').trim().slice(0, 20), display: getComputedStyle(el).display, h: Math.round(el.getBoundingClientRect().height) })))()`)))
  await cdp.evaluate(`(() => { const back = document.querySelector('.import-menu-backdrop'); if (back) back.click(); return true })()`)

  // 空标题保存笔记
  await tab('我')
  await cdp.evaluate(`(() => { const b = [...document.querySelectorAll('.personal-page .me-list button')][1]; b && b.click(); return true })()`)
  await sleep(700)
  await cdp.evaluate(`(() => { const b = document.querySelector('.empty-state button'); b && b.click(); return true })()`)
  await sleep(500)
  const saveEmpty = await cdp.evaluate(`(() => { const b = document.querySelector('.note-modal .button-primary'); if (!b) return 'no-modal'; b.click(); return true })()`)
  await sleep(600)
  console.log('空标题保存笔记:', saveEmpty, '| 页面:', (await cdp.evaluate(`(document.body.innerText||'').replace(/\\s+/g,' ').slice(0,120)`)))
  await cdp.screenshot(join(root, 'output/audit/probe-note-empty.png'))
  cdp.close()
} finally {
  if (chrome?.child) try { spawnSync('taskkill', ['/pid', String(chrome.child.pid), '/T', '/F'], { windowsHide: true }) } catch { /* */ }
  try { spawnSync('taskkill', ['/pid', String(preview.pid), '/T', '/F'], { windowsHide: true }) } catch { /* */ }
}
