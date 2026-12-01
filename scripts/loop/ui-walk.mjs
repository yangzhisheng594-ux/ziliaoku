/**
 * 逐控件点击审计（用户视角）：每点一个控件前都重载一次页面，互不污染。
 * 点击用 CDP 真实鼠标事件（带用户激活），能看到文件选择器、hover 等真实行为。
 * 记录：点了什么、点完页面变成什么样、有没有弹窗/报错/文件选择器，并截图。
 * 用法：node scripts/loop/ui-walk.mjs [--desktop] [--only=record,home]
 */
import { spawn, spawnSync } from 'node:child_process'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { launchChrome, waitForPage, connectCdp } from './cdp.mjs'

const root = resolve(import.meta.dirname, '../..')
const config = JSON.parse(readFileSync(join(root, 'scripts/loop/config.json'), 'utf8'))
const outDir = join(root, 'output/audit')
mkdirSync(outDir, { recursive: true })

const WEB_PORT = 4192
const CDP_PORT = 9334
const desktop = process.argv.includes('--desktop')
const onlyArg = process.argv.find(item => item.startsWith('--only='))
const only = onlyArg ? onlyArg.slice(7).split(',').filter(Boolean) : null
const query = desktop ? '' : '?platform=android'
const viewport = desktop ? { width: 1440, height: 900 } : { width: 390, height: 844 }
const url = `http://127.0.0.1:${WEB_PORT}/${query}`

const PAGES = [
  { name: 'record', label: '录音' },
  { name: 'home', label: '书架' },
  { name: 'documents', label: '资料库', via: { tab: '书架', then: '资料库' } },
  { name: 'exam', label: '真题' },
  { name: 'quiz', label: '刷题', via: { tab: '真题', then: '刷题' } },
  { name: 'settings', label: '我' },
].filter(page => !only || only.includes(page.name))

const COLLECTOR = `window.__errs = window.__errs || [];
window.addEventListener('error', e => window.__errs.push('error: ' + (e.message || '') + ' @ ' + (e.filename || '') + ':' + (e.lineno || 0)));
window.addEventListener('unhandledrejection', e => window.__errs.push('reject: ' + String(e.reason && (e.reason.message || e.reason)));
(() => { const orig = console.error; console.error = (...args) => { window.__errs.push('console.error: ' + args.map(String).join(' ').slice(0, 200)); orig.apply(console, args) } })();`

// 只点底部 tabbar，且按文字精确命中，避免点到「我的笔记」之类的侧栏项
const TAB = `(label) => {
  const btns = [...document.querySelectorAll('.mobile-tabbar button')]
  const target = btns.find(b => (b.textContent || '').replace(/\\s+/g, '') === label)
  if (target) target.click()
  return Boolean(target)
}`

// 资料库 / 刷题 已经收进页内入口，走这里统一进入
const CLICK_TEXT = `(txt) => {
  const els = [...document.querySelectorAll('.home-shortcuts button, .exam-head-actions button')]
  const target = els.find(b => (b.textContent || '').replace(/\\s+/g, '').includes(txt))
  if (target) target.click()
  return Boolean(target)
}`

const DISMISS = `(() => {
  const modal = document.querySelector('.update-modal')
  if (!modal) return false
  const btn = modal.querySelector('.button-primary') || modal.querySelector('.icon-button')
  if (btn) btn.click()
  return true
})()`

const LIST = `(() => {
  const visible = el => { const r = el.getBoundingClientRect(); return r.width > 2 && r.height > 2 && r.bottom > 0 && r.top < innerHeight && r.left < innerWidth }
  const els = [...document.querySelectorAll('button, [role="button"], a, input, select, textarea')].filter(visible)
  return els.map((el, i) => {
    const r = el.getBoundingClientRect()
    return {
      i,
      text: (el.getAttribute('aria-label') || el.textContent || el.getAttribute('placeholder') || '').replace(/\\s+/g, ' ').trim().slice(0, 48),
      cls: String(el.className || '').slice(0, 66),
      tag: el.tagName.toLowerCase(),
      disabled: Boolean(el.disabled),
      x: Math.round(r.x + r.width / 2),
      y: Math.round(r.y + r.height / 2),
      w: Math.round(r.width),
      h: Math.round(r.height),
    }
  })
})()`

const STATE = `(() => {
  const text = (document.body.innerText || '').replace(/\\s+/g, ' ').trim()
  let sum = 0
  for (let i = 0; i < text.length; i += 1) sum = (sum * 31 + text.charCodeAt(i)) % 2147483647
  const modals = [...document.querySelectorAll('.modal, .dialog, .update-modal, .import-menu, .note-modal, .context-menu')].filter(m => m.getBoundingClientRect().height > 0)
  return {
    hash: sum + '|' + text.length,
    snippet: text.slice(0, 150),
    tail: text.slice(-110),
    modals: modals.map(m => (m.textContent || '').replace(/\\s+/g, ' ').trim().slice(0, 70)),
    tab: [...document.querySelectorAll('.mobile-tabbar button.active')].map(b => b.textContent.trim()).join(','),
    errs: window.__errs || [],
  }
})()`

const sleep = ms => new Promise(r => setTimeout(r, ms))

async function main() {
  const preview = spawn('npx', ['vite', 'preview', '--host', '127.0.0.1', '--port', String(WEB_PORT)], { cwd: root, shell: true, windowsHide: true })
  let chrome
  try {
    const deadline = Date.now() + 30000
    while (Date.now() < deadline) {
      try { const r = await fetch(`http://127.0.0.1:${WEB_PORT}/`); if (r.ok) break } catch { /* 未就绪 */ }
      await sleep(300)
    }
    chrome = launchChrome({
      chromePath: config.env.CHROME, port: CDP_PORT, url, width: viewport.width, height: viewport.height,
      extraArgs: ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream', '--autoplay-policy=no-user-gesture-required', '--mute-audio'],
    })
    const pageInfo = await waitForPage(CDP_PORT)
    const cdp = await connectCdp(pageInfo.webSocketDebuggerUrl)
    await cdp.send('Page.enable')
    await cdp.send('Runtime.enable')
    await cdp.send('Emulation.setDeviceMetricsOverride', { width: viewport.width, height: viewport.height, deviceScaleFactor: desktop ? 1 : 2, mobile: !desktop })
    await cdp.send('Page.addScriptToEvaluateOnNewDocument', { source: COLLECTOR })
    await cdp.send('Page.setInterceptFileChooserDialog', { enabled: true })

    const dialogs = []
    const choosers = []
    cdp.on('Page.javascriptDialogOpening', params => {
      dialogs.push({ type: params.type, message: String(params.message || '').slice(0, 120), at: Date.now() })
      cdp.send('Page.handleJavaScriptDialog', { accept: true }).catch(() => {})
    })
    cdp.on('Page.fileChooserOpened', params => choosers.push({ at: Date.now(), mode: params.mode || 'selectSingle' }))

    const tap = async (x, y) => {
      await cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y })
      await cdp.send('Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button: 'left', clickCount: 1 })
      await cdp.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x, y, button: 'left', clickCount: 1 })
    }

    const results = []
    for (const pg of PAGES) {
      await cdp.send('Page.navigate', { url })
      await sleep(1800)
      await cdp.evaluate(DISMISS)
      await cdp.evaluate(`(${TAB})(${JSON.stringify(pg.via ? pg.via.tab : pg.label)})`)
      if (pg.via) { await sleep(700); await cdp.evaluate(`(${CLICK_TEXT})(${JSON.stringify(pg.via.then)})`) }
      await sleep(800)
      const controls = await cdp.evaluate(LIST)
      console.log(`\n== ${pg.name}：${controls.length} 个控件`)
      for (let i = 0; i < controls.length; i += 1) {
        await cdp.send('Page.navigate', { url })
        await sleep(1200)
        await cdp.evaluate(DISMISS)
        await cdp.evaluate(`(${TAB})(${JSON.stringify(pg.via ? pg.via.tab : pg.label)})`)
        if (pg.via) { await sleep(600); await cdp.evaluate(`(${CLICK_TEXT})(${JSON.stringify(pg.via.then)})`) }
        await sleep(600)
        const before = await cdp.evaluate(STATE)
        const target = (await cdp.evaluate(LIST))[i]
        if (!target) { console.log(`  #${i} 不存在，跳过`); continue }
        const mark = dialogs.length
        const chooserMark = choosers.length
        let clickResult = 'ok'
        if (target.disabled) clickResult = 'disabled'
        else await tap(target.x, target.y)
        await sleep(1100)
        const after = await cdp.evaluate(STATE)
        const file = join(outDir, `click-${pg.name}-${String(i).padStart(2, '0')}.png`)
        await cdp.screenshot(file)
        const changed = before.hash !== after.hash
        const item = {
          page: pg.name, index: i, label: target.text, cls: target.cls, tag: target.tag,
          disabled: target.disabled, size: `${target.w}x${target.h}`, clickResult, changed,
          beforeTail: before.tail, afterSnippet: after.snippet, afterModals: after.modals,
          tab: after.tab, errors: after.errs, dialogs: dialogs.slice(mark), choosers: choosers.slice(chooserMark),
          screenshot: file.replace(root + '\\', ''),
        }
        results.push(item)
        const flags = [changed ? '页面变化' : '无变化', item.dialogs.length ? `弹窗:${item.dialogs.map(d => d.message).join('/').slice(0, 40)}` : '', item.choosers.length ? '文件选择器' : '', item.errors.length ? `报错:${item.errors.slice(-1)[0].slice(0, 80)}` : ''].filter(Boolean).join(' · ')
        console.log(`  #${i} [${item.size}] ${target.text.slice(0, 26)} → ${flags}`)
      }
    }
    writeFileSync(join(outDir, `walk-${viewport.width}.json`), JSON.stringify({ at: new Date().toISOString(), viewport, url, results }, null, 2), 'utf8')
    cdp.close()
  } finally {
    if (chrome?.child) try { spawnSync('taskkill', ['/pid', String(chrome.child.pid), '/T', '/F'], { windowsHide: true }) } catch { /* */ }
    try { spawnSync('taskkill', ['/pid', String(preview.pid), '/T', '/F'], { windowsHide: true }) } catch { /* */ }
  }
}

await main()

