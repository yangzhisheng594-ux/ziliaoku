/**
 * UX 巡检（布局）：真 Chrome 手机视口量底部导航。
 *   1 底部导航必须为系统安全区留出空间（模拟 iPhone home indicator 34px）
 *   2 每个入口触控区 ≥ 44×44，图标与文字不能挤在一起
 * 用法：node scripts/loop/ux-layout.mjs
 */
import { spawn } from 'node:child_process'
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { launchChrome, waitForPage, connectCdp } from './cdp.mjs'

const ROOT = process.cwd()
const OUT = join(ROOT, 'output', 'ux-patrol')
mkdirSync(OUT, { recursive: true })
const sleep = ms => new Promise(r => setTimeout(r, ms))
const port = Number(process.env.UX_PORT || 4260)
const chromePort = port + 1
const SAFE_BOTTOM = 34

const preview = spawn('npx', ['vite', 'preview', '--host', '127.0.0.1', '--port', String(port), '--strictPort'], { cwd: ROOT, shell: true, stdio: 'ignore' })
let chrome = null, cdp = null
const killTree = child => { try { if (child?.pid) spawn('taskkill', ['/pid', String(child.pid), '/T', '/F'], { windowsHide: true }) } catch { /* 已退 */ } }

try {
  for (let i = 0; i < 100; i++) { try { const r = await fetch(`http://127.0.0.1:${port}/`); if (r.ok) break } catch { /* 还没起 */ } await sleep(300) }
  chrome = launchChrome({ chromePath: 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe', port: chromePort, url: `http://127.0.0.1:${port}/?t=${Date.now()}`, width: 430, height: 932 })
  const page = await waitForPage(chromePort)
  cdp = await connectCdp(page.webSocketDebuggerUrl)
  await cdp.send('Page.enable')
  await cdp.send('Emulation.setDeviceMetricsOverride', { width: 430, height: 932, deviceScaleFactor: 2, mobile: true })
  await sleep(2500)
  // 先量真实声明值：--safe-bottom 必须跟着系统安全区走，不能写死 0
  const declared = await cdp.evaluate(`(() => {
    const bar = document.querySelector('.mobile-tabbar')
    return {
      rootSafe: getComputedStyle(document.documentElement).getPropertyValue('--safe-bottom').trim(),
      paddingBottom: bar ? parseFloat(getComputedStyle(bar).paddingBottom) : null,
    }
  })()`)
  const usesEnv = await cdp.evaluate(`(() => {
    for (const sheet of document.styleSheets) {
      let rules
      try { rules = sheet.cssRules } catch { continue }
      const walk = list => {
        for (const r of list) {
          if (r.cssRules && walk(r.cssRules)) return true
          if (r.style && /--safe-bottom/.test(r.cssText) && /env\\(\\s*safe-area-inset-bottom/.test(r.cssText)) return true
        }
        return false
      }
      if (walk(rules)) return true
    }
    return false
  })()`)
  // 模拟带 home indicator 的机型：把安全区变量顶到 34px，看导航是否真的避让
  await cdp.evaluate(`(() => {
    const s = document.createElement('style'); s.id = 'ux-safe-probe';
    s.textContent = ':root{--safe-bottom:${SAFE_BOTTOM}px !important;}';
    document.head.appendChild(s);
    return true
  })()`)
  await sleep(400)

  const measured = await cdp.evaluate(`(() => {
    const bar = document.querySelector('.mobile-tabbar')
    if (!bar) return { found: false }
    const cs = getComputedStyle(bar)
    const rect = bar.getBoundingClientRect()
    const rootSafe = getComputedStyle(document.documentElement).getPropertyValue('--safe-bottom').trim()
    const buttons = [...bar.querySelectorAll('button')].map(b => {
      const r = b.getBoundingClientRect()
      const s = getComputedStyle(b)
      const svg = b.querySelector('svg')
      const label = b.querySelector('span')
      const gap = parseFloat(s.rowGap || s.gap || '0')
      return {
        label: label ? label.textContent : '',
        w: Math.round(r.width), h: Math.round(r.height),
        gap, fontSize: parseFloat(s.fontSize),
        iconSize: svg ? Math.round(svg.getBoundingClientRect().height) : 0,
        bottom: Math.round(r.bottom),
      }
    })
    return {
      found: true, rootSafe,
      paddingBottom: parseFloat(cs.paddingBottom),
      height: Math.round(rect.height),
      barBottom: Math.round(rect.bottom),
      viewportH: window.innerHeight,
      buttons,
    }
  })()`)

  const findings = []
  if (!usesEnv) findings.push({ rule: '安全区写死', detail: `--safe-bottom 未使用 env(safe-area-inset-bottom)，实测声明值 ${declared.rootSafe || '(未定义)'}` })
  if (!measured.found) findings.push({ rule: '底部导航缺失', detail: '手机视口下找不到 .mobile-tabbar' })
  else {
    if (measured.paddingBottom < SAFE_BOTTOM) findings.push({ rule: '底部导航未避让安全区', detail: `padding-bottom=${measured.paddingBottom}px，安全区=${SAFE_BOTTOM}px（--safe-bottom=${measured.rootSafe}）` })
    const contentBottom = measured.barBottom - measured.paddingBottom
    if (measured.viewportH - contentBottom < SAFE_BOTTOM) findings.push({ rule: '导航内容紧贴屏幕底边', detail: `内容底边距屏幕底 ${measured.viewportH - contentBottom}px，应 ≥ ${SAFE_BOTTOM}px` })
    for (const b of measured.buttons) {
      if (b.h < 44 || b.w < 44) findings.push({ rule: '触控区小于 44px', detail: `${b.label} ${b.w}×${b.h}` })
      if (b.gap < 3) findings.push({ rule: '图标文字拥挤', detail: `${b.label} 间距 ${b.gap}px` })
      if (b.fontSize < 10) findings.push({ rule: '导航文字过小', detail: `${b.label} ${b.fontSize}px` })
    }
  }
  await cdp.screenshot(join(OUT, 'mobile-tabbar.png'))
  writeFileSync(join(OUT, 'layout-findings.json'), JSON.stringify({ measured, findings }, null, 2))
  console.log(JSON.stringify({ measured, findings }, null, 2))
  process.exitCode = findings.length ? 1 : 0
} finally {
  cdp?.close()
  killTree(chrome?.child)
  killTree(preview)
}