/** 复现：PPT 缩到 50% 后上下滑白屏 / 70% 断片。量幻灯片矩形与滚动位置。 */
import { spawn } from 'node:child_process'
import { mkdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { launchChrome, waitForPage, connectCdp } from './cdp.mjs'

const ROOT = process.cwd()
const outDir = join(ROOT, 'output', 'ppt-zoom-out')
mkdirSync(outDir, { recursive: true })
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms))
const pptx = join(ROOT, 'tests', 'ppt-real-169.pptx')

const probe = `JSON.stringify((() => {
  const view = document.querySelector('.reader-zoom-viewport')
  const sheet = document.querySelector('.reader-zoom-surface')
  const slide = document.querySelector('.ofv-pptx-viewer > div[data-slide-index]')
  const box = el => { if (!el) return null; const r = el.getBoundingClientRect(); return { x: Math.round(r.x), y: Math.round(r.y), w: Math.round(r.width), h: Math.round(r.height) } }
  return {
    label: document.querySelector('.reader-zoom-value')?.innerText?.trim() || '',
    view: view ? { w: view.clientWidth, h: view.clientHeight, sw: view.scrollWidth, sh: view.scrollHeight, x: view.scrollLeft, y: view.scrollTop } : null,
    sheet: sheet ? { ...box(sheet), transform: getComputedStyle(sheet).transform, wCss: sheet.style.width, hCss: sheet.style.height } : null,
    slide: box(slide),
    slides: [...document.querySelectorAll('.ofv-pptx-viewer > div[data-slide-index]')].map(box),
    viewer: box(document.querySelector('.ofv-pptx-viewer')),
    host: box(document.querySelector('.reader-zoom-surface .office-host'))
  }
})())`

const assertSane = (label, state) => {
  const s = JSON.parse(state)
  const slides = s.slides.filter(b => b && b.w > 20 && b.h > 20)
  if (!slides.length) throw new Error(`${label}：一张幻灯片都没渲染（白屏） ${state}`)
  const onScreen = slides.some(b => b.y < s.view.h && b.y + b.h > 0 && b.x < s.view.w && b.x + b.w > 0)
  if (!onScreen) throw new Error(`${label}：幻灯片全在屏幕外（白屏） ${state}`)
  if (s.sheet.w > 2400) throw new Error(`${label}：surface 宽度失控 ${state}`)
  if (s.slide && s.slide.w > s.view.w * 1.6) throw new Error(`${label}：70%/50% 时幻灯片反而比屏幕宽太多（断片） ${state}`)
}

async function main() {
  const port = 4238
  const chromePort = 9388
  const preview = spawn('npx', ['vite', 'preview', '--host', '127.0.0.1', '--port', String(port), '--strictPort'], { cwd: ROOT, shell: true, stdio: 'ignore' })
  let chrome = null
  let cdp = null
  try {
    const deadline = Date.now() + 30000
    while (Date.now() < deadline) { try { if ((await fetch(`http://127.0.0.1:${port}/`)).ok) break } catch { /* 启动中 */ } await sleep(500) }
    chrome = launchChrome({ chromePath: 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe', port: chromePort, url: `http://127.0.0.1:${port}/?platform=android`, width: 390, height: 844 }).child
    const page = await waitForPage(chromePort, { timeout: 20000 })
    cdp = await connectCdp(page.webSocketDebuggerUrl)
    await cdp.send('Runtime.enable')
    await cdp.send('Page.enable')
    await cdp.send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 2, mobile: true, screenWidth: 390, screenHeight: 844 })
    await cdp.send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 5 })
    const ev = expression => cdp.evaluate(expression)
    await sleep(1500)
    await ev(`[...document.querySelectorAll('button')].find(b => b.innerText.trim() === '知道了')?.click()`)
    await sleep(400)
    const b64 = readFileSync(pptx).toString('base64')
    await ev(`(() => {
      const input = document.querySelector('input[type=file]')
      const binary = atob(${JSON.stringify(b64)})
      const bytes = new Uint8Array(binary.length)
      for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i)
      const transfer = new DataTransfer()
      transfer.items.add(new File([bytes], 'PPT缩放测试.pptx', { type: 'application/vnd.openxmlformats-officedocument.presentationml.presentation' }))
      input.files = transfer.files
      input.dispatchEvent(new Event('change', { bubbles: true }))
      return true
    })()`)
    await sleep(2500)
    await ev(`document.querySelector('.import-confirm-modal .button-primary')?.click()`)
    await sleep(7000)
    await ev(`[...document.querySelectorAll('.document-tile')].find(item => item.innerText.includes('PPT缩放测试'))?.click()`)
    await sleep(6000)

    console.log('打开 100%', await ev(probe))
    await cdp.screenshot(join(outDir, '00-100.png'))

    // 先滚到文档中间再缩小：用户真实操作顺序就是这样
    for (let round = 0; round < 2; round += 1) {
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: 200, y: 700, id: 1, radiusX: 8, radiusY: 8, force: 1 }] })
      for (let i = 1; i <= 10; i += 1) {
        await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: 200, y: 700 - 55 * i, id: 1, radiusX: 8, radiusY: 8, force: 1 }] })
        await sleep(16)
      }
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
      await sleep(500)
    }
    console.log('滚到中间', await ev(probe))

    for (let i = 0; i < 5; i += 1) { await ev(`document.querySelector('.reader-zoom-float button[aria-label="缩小"]')?.click()`); await sleep(450) }
    await sleep(800)
    const at50 = await ev(probe); assertSane('50%', at50); console.log('缩到 50%', at50)
    await cdp.screenshot(join(outDir, '01-50.png'))

    // 上滑（手指往上拖 = 内容往下滚）
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: 200, y: 600, id: 1, radiusX: 8, radiusY: 8, force: 1 }] })
    for (let i = 1; i <= 10; i += 1) {
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: 200, y: 600 - 30 * i, id: 1, radiusX: 8, radiusY: 8, force: 1 }] })
      await sleep(16)
    }
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
    await sleep(600)
    console.log('50% 上滑后', await ev(probe))
    await cdp.screenshot(join(outDir, '02-50-swiped.png'))

    for (let i = 0; i < 2; i += 1) { await ev(`document.querySelector('.reader-zoom-float button[aria-label="放大"]')?.click()`); await sleep(450) }
    await sleep(800)
    const at70 = await ev(probe); assertSane('70%', at70); console.log('到 70%', at70)
    await cdp.screenshot(join(outDir, '03-70.png'))
  } finally {
    cdp?.close?.()
    try { chrome?.kill() } catch { /* ignore */ }
    try { preview.kill() } catch { /* ignore */ }
  }
}

main().catch(error => { console.error(error); process.exit(1) })
