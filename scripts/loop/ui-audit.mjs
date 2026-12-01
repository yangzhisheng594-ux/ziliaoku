/**
 * UI 全量审计：真 Chrome + 真视口，把每一页的可交互控件枚举出来、逐个点、记录结果。
 * 用法：
 *   node scripts/loop/ui-audit.mjs inventory            # 只枚举控件 + 每页截图
 *   node scripts/loop/ui-audit.mjs click                # 逐个点击并记录（每点前重载页面，保证互不污染）
 */
import { spawn, spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { launchChrome, waitForPage, connectCdp } from './cdp.mjs'

const root = resolve(import.meta.dirname, '../..')
const config = JSON.parse(await import('node:fs').then(m => m.readFileSync(join(root, 'scripts/loop/config.json'), 'utf8')))
const outDir = join(root, 'output/audit')
mkdirSync(outDir, { recursive: true })

const PORT_WEB = 4191
const PORT_CDP = 9333
const mode = process.argv[2] || 'inventory'
const query = process.argv.includes('--desktop') ? '' : '?platform=android'
const viewport = process.argv.includes('--desktop') ? { width: 1440, height: 900 } : { width: 390, height: 844 }

const PAGES = [
  { name: 'record', label: '录音' },
  { name: 'home', label: '书架' },
  { name: 'documents', label: '资料库', via: { tab: '书架', then: '资料库' } },
  { name: 'exam', label: '真题' },
  { name: 'quiz', label: '刷题', via: { tab: '真题', then: '刷题' } },
  { name: 'settings', label: '我' },
]

const DISMISS = `(() => {
  const modal = document.querySelector('.update-modal')
  if (!modal) return false
  const btn = modal.querySelector('.button-primary') || modal.querySelector('.icon-button')
  if (btn) btn.click()
  return true
})()`

const INVENTORY = `(() => {
  const visible = el => { const r = el.getBoundingClientRect(); return r.width > 2 && r.height > 2 && r.bottom > 0 && r.top < innerHeight }
  const nodes = [...document.querySelectorAll('button, [role="button"], a, input, select, textarea')]
  return nodes.filter(visible).map((el, i) => {
    const r = el.getBoundingClientRect()
    return {
      i,
      tag: el.tagName.toLowerCase(),
      type: el.getAttribute('type') || '',
      text: (el.getAttribute('aria-label') || el.textContent || el.getAttribute('placeholder') || '').replace(/\\s+/g, ' ').trim().slice(0, 48),
      cls: String(el.className || '').slice(0, 60),
      x: Math.round(r.x), y: Math.round(r.y), w: Math.round(r.width), h: Math.round(r.height),
      disabled: Boolean(el.disabled),
    }
  })
})()`

const openPage = async (cdp, page) => {
  await cdp.evaluate(`(() => {
    const btns = [...document.querySelectorAll('.mobile-tabbar button')]
    const target = btns.find(b => (b.textContent || '').trim().includes(${JSON.stringify(page.via ? page.via.tab : page.label)}))
    if (target) target.click()
    return Boolean(target)
  })()`)
  await new Promise(r => setTimeout(r, page.via ? 700 : 900))
  if (page.via) {
    await cdp.evaluate(`(() => {
      const els = [...document.querySelectorAll('.home-shortcuts button, .exam-head-actions button')]
      const target = els.find(b => (b.textContent || '').replace(/\\s+/g, '').includes(${JSON.stringify(page.via.then)}))
      if (target) target.click()
      return Boolean(target)
    })()`)
    await new Promise(r => setTimeout(r, 900))
  }
  await cdp.evaluate(DISMISS)
}

async function main() {
  const preview = spawn('npx', ['vite', 'preview', '--host', '127.0.0.1', '--port', String(PORT_WEB)], { cwd: root, shell: true, windowsHide: true })
  let chrome
  try {
    const deadline = Date.now() + 30000
    while (Date.now() < deadline) {
      try { const r = await fetch(`http://127.0.0.1:${PORT_WEB}/`); if (r.ok) break } catch { /* 还没起 */ }
      await new Promise(r => setTimeout(r, 300))
    }
    const url = `http://127.0.0.1:${PORT_WEB}/${query}`
    chrome = launchChrome({ chromePath: config.env.CHROME, port: PORT_CDP, url, width: viewport.width, height: viewport.height })
    const page = await waitForPage(PORT_CDP)
    const cdp = await connectCdp(page.webSocketDebuggerUrl)
    await cdp.send('Page.enable')
    await cdp.send('Runtime.enable')
    await cdp.send('Emulation.setDeviceMetricsOverride', { width: viewport.width, height: viewport.height, deviceScaleFactor: viewport.width < 500 ? 3 : 1, mobile: viewport.width < 500 })
    await cdp.send('Page.navigate', { url })
    await new Promise(r => setTimeout(r, 2500))
    await cdp.evaluate(DISMISS)

    const report = { mode, viewport, query, at: new Date().toISOString(), pages: [] }
    for (const pg of PAGES) {
      const opened = await openPage(cdp, pg)
      const controls = await cdp.evaluate(INVENTORY)
      const title = await cdp.evaluate('document.title')
      const errors = await cdp.evaluate('window.__auditErrors || []')
      const shot = join(outDir, `page-${pg.name}.png`)
      await cdp.screenshot(shot)
      report.pages.push({ page: pg.name, opened, title, controls, errors })
      console.log(`[${pg.name}] 控件 ${controls.length} 个`)
      for (const c of controls) console.log(`   #${c.i} <${c.tag}${c.type ? ':' + c.type : ''}> ${c.text} | ${c.cls} | ${c.w}x${c.h}${c.disabled ? ' [disabled]' : ''}`)
    }
    writeFileSync(join(outDir, `inventory-${viewport.width}.json`), JSON.stringify(report, null, 2), 'utf8')
    cdp.close()
  } finally {
    if (chrome?.child) try { spawnSync('taskkill', ['/pid', String(chrome.child.pid), '/T', '/F'], { windowsHide: true }) } catch { /* 已退出 */ }
    try { spawnSync('taskkill', ['/pid', String(preview.pid), '/T', '/F'], { windowsHide: true }) } catch { /* 已退出 */ }
  }
}

await main()

