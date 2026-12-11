/** 手机 PDF 缩放：悬浮按钮和双指捏合都必须真的改变比例。 */
import { spawn } from 'node:child_process'
import { mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { launchChrome, waitForPage, connectCdp } from './cdp.mjs'

const ROOT = process.cwd()
const outDir = join(ROOT, 'output', 'pdf-zoom')
mkdirSync(outDir, { recursive: true })
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms))

function makePdf(pages = 3) {
  const objects = []
  const pageIds = []
  const add = body => { objects.push(body); return objects.length }
  const catalog = add('')
  const pagesId = add('')
  const fontId = add('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>')
  for (let index = 1; index <= pages; index += 1) {
    const stream = `BT /F1 56 Tf 70 720 Td (PAGE ${index} / ${pages}) Tj ET\n`
    const contentId = add(`<< /Length ${Buffer.byteLength(stream)} >>\nstream\n${stream}endstream`)
    pageIds.push(add(`<< /Type /Page /Parent ${pagesId} 0 R /MediaBox [0 0 595 842] /Resources << /Font << /F1 ${fontId} 0 R >> >> /Contents ${contentId} 0 R >>`))
  }
  objects[catalog - 1] = `<< /Type /Catalog /Pages ${pagesId} 0 R >>`
  objects[pagesId - 1] = `<< /Type /Pages /Kids [${pageIds.map(id => `${id} 0 R`).join(' ')}] /Count ${pages} >>`
  let pdf = '%PDF-1.4\n'
  const offsets = []
  objects.forEach((body, index) => { offsets.push(Buffer.byteLength(pdf)); pdf += `${index + 1} 0 obj\n${body}\nendobj\n` })
  const xref = Buffer.byteLength(pdf)
  pdf += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`
  offsets.forEach(offset => { pdf += `${String(offset).padStart(10, '0')} 00000 n \n` })
  pdf += `trailer\n<< /Size ${objects.length + 1} /Root ${catalog} 0 R >>\nstartxref\n${xref}\n%%EOF\n`
  return Buffer.from(pdf, 'latin1')
}

async function main() {
  const port = 4234
  const chromePort = 9384
  const preview = spawn('npx', ['vite', 'preview', '--host', '127.0.0.1', '--port', String(port), '--strictPort'], { cwd: ROOT, shell: true, stdio: 'ignore' })
  let chrome = null
  let cdp = null
  try {
    const deadline = Date.now() + 30000
    while (Date.now() < deadline) {
      try { if ((await fetch(`http://127.0.0.1:${port}/`)).ok) break } catch { /* 启动中 */ }
      await sleep(500)
    }
    chrome = launchChrome({ chromePath: 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe', port: chromePort, url: `http://127.0.0.1:${port}/?platform=android`, width: 390, height: 844 }).child
    const page = await waitForPage(chromePort, { timeout: 20000 })
    cdp = await connectCdp(page.webSocketDebuggerUrl)
    await cdp.send('Runtime.enable')
    await cdp.send('Page.enable')
    cdp.on('Page.javascriptDialogOpening', () => { void cdp.send('Page.handleJavaScriptDialog', { accept: true }) })
    const errors = []
    cdp.on('Runtime.exceptionThrown', params => errors.push(String(params.exceptionDetails?.exception?.description || params.exceptionDetails?.text).slice(0, 200)))
    await cdp.send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 2, mobile: true, screenWidth: 390, screenHeight: 844 })
    await cdp.send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 5 })
    await sleep(1200)
    await cdp.evaluate(`[...document.querySelectorAll('button')].find(b => b.innerText.trim() === '知道了')?.click()`)
    await sleep(500)
    for (let i = 0; i < 40; i += 1) {
      if (await cdp.evaluate(`Boolean(document.querySelector('input[type=file]'))`)) break
      await sleep(250)
    }
    if (!await cdp.evaluate(`Boolean(document.querySelector('input[type=file]'))`)) throw new Error('页面没加载出文件输入')

    const pdf = makePdf(3)
    await cdp.evaluate(`(() => {
      const input = document.querySelector('input[type=file]')
      const binary = atob(${JSON.stringify(pdf.toString('base64'))})
      const bytes = new Uint8Array(binary.length)
      for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i)
      const transfer = new DataTransfer()
      transfer.items.add(new File([bytes], '缩放测试-4页.pdf', { type: 'application/pdf' }))
      input.files = transfer.files
      input.dispatchEvent(new Event('change', { bubbles: true }))
      return true
    })()`)
    await sleep(2500)
    await cdp.evaluate(`document.querySelector('.import-confirm-modal .button-primary')?.click()`)
    await sleep(3000)
    await cdp.evaluate(`[...document.querySelectorAll('.document-tile')].find(item => /缩放测试/.test(item.innerText))?.click()`)
    await sleep(4500)
    await cdp.evaluate(`[...document.querySelectorAll('.pdf-mode-switch button')].find(b => b.textContent.trim() === '单页')?.click()`)
    await sleep(1000)

    const read = () => cdp.evaluate(`JSON.stringify({
      float: (() => { const el = document.querySelector('.pdf-zoom-float'); if (!el) return null; return { display: getComputedStyle(el).display, label: el.querySelector('.pdf-zoom-float-value')?.textContent?.trim() || '', fitPressed: el.querySelector('.pdf-zoom-fit')?.getAttribute('aria-pressed') || '' } })(),
      fillfit: Boolean(document.querySelector('.pdf-reader.is-fillfit')),
      thumb: (() => {
        const btn = document.querySelector('.pdf-thumb-toggle')
        const panel = document.querySelector('.pdf-thumbnails')
        return {
          button: btn ? getComputedStyle(btn).display : 'missing',
          panel: panel ? getComputedStyle(panel).display : 'missing',
          panelHeight: panel ? Math.round(panel.getBoundingClientRect().height) : 0
        }
      })(),
      stroke: (() => { const el = document.querySelector('.pdf-stroke-width'); return el ? { display: getComputedStyle(el).display, width: Math.round(el.getBoundingClientRect().width) } : null })(),
      canvas: Math.round(document.querySelector('.pdf-stage canvas')?.getBoundingClientRect().width || 0),
      stage: (() => { const el = document.querySelector('.pdf-stage'); return el ? { clientWidth: el.clientWidth, scrollWidth: el.scrollWidth, scrollLeft: el.scrollLeft } : null })()
    })`)

    const before = JSON.parse(await read())
    if (before.float?.display !== 'flex') throw new Error(`手机上看不到缩放条：${JSON.stringify(before)}`)
    if (before.stroke?.display !== 'flex') throw new Error(`手机上看不到笔迹粗细：${JSON.stringify(before)}`)
    if (before.thumb.button !== 'grid') throw new Error(`手机上看不到缩略图按钮：${JSON.stringify(before)}`)
    if (before.thumb.panel !== 'none') throw new Error(`缩略图默认不该占位：${JSON.stringify(before)}`)

    await cdp.evaluate(`document.querySelector('.pdf-thumb-toggle')?.click()`)
    await sleep(900)
    const thumbsOn = JSON.parse(await read())
    if (thumbsOn.thumb.panel !== 'flex' || thumbsOn.thumb.panelHeight < 80) throw new Error(`点缩略图没打开面板：${JSON.stringify(thumbsOn)}`)
    await cdp.screenshot(join(outDir, '03-thumbs.png'))
    await cdp.evaluate(`document.querySelector('.pdf-thumb-toggle')?.click()`)
    await sleep(600)
    const thumbsOff = JSON.parse(await read())
    if (thumbsOff.thumb.panel !== 'none') throw new Error(`再点缩略图没收起：${JSON.stringify(thumbsOff)}`)

    // 「填满 / 整页」在手机上必须还能切，不能只留桌面按钮
    await cdp.evaluate(`document.querySelector('.pdf-zoom-fit')?.click()`)
    await sleep(900)
    const fitOff = JSON.parse(await read())
    if (fitOff.fillfit === before.fillfit) throw new Error(`点整页/填满没有切换：${JSON.stringify({ before, fitOff })}`)
    await cdp.evaluate(`document.querySelector('.pdf-zoom-fit')?.click()`)
    await sleep(900)
    const fitOn = JSON.parse(await read())
    if (fitOn.fillfit !== before.fillfit) throw new Error(`再点一次没切回来：${JSON.stringify({ before, fitOn })}`)

    await cdp.evaluate(`document.querySelector('.pdf-zoom-float button[aria-label="放大"]')?.click()`)
    await sleep(300)
    await cdp.evaluate(`document.querySelector('.pdf-zoom-float button[aria-label="放大"]')?.click()`)
    await sleep(700)
    const plus = JSON.parse(await read())
    if (plus.float.label !== '120%') throw new Error(`点两次放大没有到 120%：${JSON.stringify(plus)}`)
    if (plus.canvas <= before.canvas) throw new Error(`放大后页面没变宽：${before.canvas} -> ${plus.canvas}`)
    await cdp.screenshot(join(outDir, '01-buttons-120.png'))

    await cdp.evaluate(`document.querySelector('.pdf-zoom-float-value')?.click()`)
    await sleep(600)
    const reset = JSON.parse(await read())
    if (reset.float.label !== '100%') throw new Error(`点百分比没回到 100%：${JSON.stringify(reset)}`)

    // 双指从 130/260 拉开到 80/310，比例约 1.77，应该放大到 170% 左右
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [
      { x: 130, y: 430, id: 1, radiusX: 6, radiusY: 6, force: 1 },
      { x: 260, y: 430, id: 2, radiusX: 6, radiusY: 6, force: 1 },
    ] })
    const steps = 10
    for (let i = 1; i <= steps; i += 1) {
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [
        { x: 130 - 50 * i / steps, y: 430, id: 1, radiusX: 6, radiusY: 6, force: 1 },
        { x: 260 + 50 * i / steps, y: 430, id: 2, radiusX: 6, radiusY: 6, force: 1 },
      ] })
      await sleep(18)
    }
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
    await sleep(800)
    const pinched = JSON.parse(await read())
    const pinchedValue = Number(pinched.float.label.replace('%', ''))
    if (!(pinchedValue > 120)) throw new Error(`双指捏合没有放大：${JSON.stringify(pinched)}`)
    if (pinched.canvas <= reset.canvas) throw new Error(`双指放大后页面没变宽：${reset.canvas} -> ${pinched.canvas}`)
    await cdp.screenshot(join(outDir, '02-pinch.png'))

    // 连续滚动里滚到页面中间再放大：屏幕中心对应的那段内容必须留在中心，不能跳回左上角
    await cdp.evaluate(`[...document.querySelectorAll('.pdf-mode-switch button')].find(b => b.textContent.trim() === '连续滚动')?.click()`)
    await sleep(1000)
    await cdp.evaluate(`(() => { const s = document.querySelector('.pdf-stage'); s.scrollTop = 600 })()`)
    await sleep(300)
    const anchorBefore = JSON.parse(await cdp.evaluate(`(() => {
      const s = document.querySelector('.pdf-stage'); const c = document.querySelector('.pdf-scroll')
      const sr = s.getBoundingClientRect(); const cr = c.getBoundingClientRect()
      const cx = sr.left + s.clientWidth / 2; const cy = sr.top + s.clientHeight / 2
      return JSON.stringify({ px: (cx - cr.left) / cr.width, py: (cy - cr.top) / cr.height, cx, cy })
    })()`))
    await cdp.evaluate(`document.querySelector('.pdf-zoom-float button[aria-label="放大"]')?.click()`)
    await sleep(1000)
    const anchorAfter = JSON.parse(await cdp.evaluate(`(() => {
      const s = document.querySelector('.pdf-stage'); const c = document.querySelector('.pdf-scroll')
      const sr = s.getBoundingClientRect(); const cr = c.getBoundingClientRect()
      const cx = sr.left + s.clientWidth / 2; const cy = sr.top + s.clientHeight / 2
      return JSON.stringify({
        dx: cr.left + ${JSON.stringify(anchorBefore.px)} * cr.width - cx,
        dy: cr.top + ${JSON.stringify(anchorBefore.py)} * cr.height - cy,
        zoom: document.querySelector('.pdf-zoom-float-value')?.textContent?.trim() || ''
      })
    })()`))
    // 双页放大到 150%+ 后内容比屏幕高，页面只能顶到上内边距，纵向再想居中就得上负滚动；
    // 这里横向必须严格锚住（用户要的左右翻），纵向允许这个顶边带来的偏移。
    const dyLimit = Number(String(anchorAfter.zoom).replace('%', '')) >= 150 ? 70 : 6
    if (Math.abs(anchorAfter.dx) > 6 || Math.abs(anchorAfter.dy) > dyLimit) throw new Error(`放大没锚在屏幕中心：${JSON.stringify({ anchorBefore, anchorAfter })}`)
    await cdp.screenshot(join(outDir, '04-center-anchor.png'))

    // 单页同样从内容中间放大，不能因为「自动居中内容」把视点拽走
    await cdp.evaluate(`document.querySelector('.pdf-zoom-float-value')?.click()`)
    await sleep(700)
    await cdp.evaluate(`[...document.querySelectorAll('.pdf-mode-switch button')].find(b => b.textContent.trim() === '单页')?.click()`)
    await sleep(900)
    await cdp.evaluate(`(() => { const s = document.querySelector('.pdf-stage'); s.scrollLeft = 0; s.scrollTop = 220 })()`)
    await sleep(300)
    const singleAnchorBefore = JSON.parse(await cdp.evaluate(`(() => {
      const s = document.querySelector('.pdf-stage'); const c = document.querySelector('.pdf-page-wrap')
      const sr = s.getBoundingClientRect(); const cr = c.getBoundingClientRect()
      const cx = sr.left + s.clientWidth / 2; const cy = sr.top + s.clientHeight / 2
      return JSON.stringify({ px: (cx - cr.left) / cr.width, py: (cy - cr.top) / cr.height, box: { l: cr.left, t: cr.top, w: cr.width, h: cr.height }, st: s.scrollTop, sh: s.scrollHeight })
    })()`))
    await cdp.evaluate(`document.querySelector('.pdf-zoom-float button[aria-label="放大"]')?.click()`)
    await sleep(1000)
    const singleAnchorAfter = JSON.parse(await cdp.evaluate(`(() => {
      const s = document.querySelector('.pdf-stage'); const c = document.querySelector('.pdf-page-wrap')
      const sr = s.getBoundingClientRect(); const cr = c.getBoundingClientRect()
      const cx = sr.left + s.clientWidth / 2; const cy = sr.top + s.clientHeight / 2
      return JSON.stringify({
        dx: cr.left + ${JSON.stringify(singleAnchorBefore.px)} * cr.width - cx,
        dy: cr.top + ${JSON.stringify(singleAnchorBefore.py)} * cr.height - cy,
        zoom: document.querySelector('.pdf-zoom-float-value')?.textContent?.trim() || '',
        box: { l: cr.left, t: cr.top, w: cr.width, h: cr.height },
        scroll: { sl: s.scrollLeft, st: s.scrollTop, sw: s.scrollWidth, sh: s.scrollHeight }
      })
    })()`))
    if (Math.abs(singleAnchorAfter.dx) > 6 || Math.abs(singleAnchorAfter.dy) > 6) throw new Error(`单页放大没锚在屏幕中心：${JSON.stringify({ singleAnchorBefore, singleAnchorAfter })}`)

    // 双指不在屏幕中心时，放大也必须锚在两指中点
    await cdp.evaluate(`document.querySelector('.pdf-zoom-float-value')?.click()`)
    await sleep(700)
    const pinchFocalBefore = JSON.parse(await cdp.evaluate(`(() => {
      const c = document.querySelector('.pdf-page-wrap'); const cr = c.getBoundingClientRect()
      return JSON.stringify({ px: (110 - cr.left) / cr.width, py: (300 - cr.top) / cr.height })
    })()`))
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [
      { x: 80, y: 300, id: 1, radiusX: 6, radiusY: 6, force: 1 },
      { x: 140, y: 300, id: 2, radiusX: 6, radiusY: 6, force: 1 },
    ] })
    for (let i = 1; i <= steps; i += 1) {
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [
        { x: 80 - 40 * i / steps, y: 300, id: 1, radiusX: 6, radiusY: 6, force: 1 },
        { x: 140 + 40 * i / steps, y: 300, id: 2, radiusX: 6, radiusY: 6, force: 1 },
      ] })
      await sleep(18)
    }
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
    await sleep(1000)
    const pinchFocalAfter = JSON.parse(await cdp.evaluate(`(() => {
      const c = document.querySelector('.pdf-page-wrap'); const cr = c.getBoundingClientRect()
      return JSON.stringify({
        dx: cr.left + ${JSON.stringify(pinchFocalBefore.px)} * cr.width - 110,
        dy: cr.top + ${JSON.stringify(pinchFocalBefore.py)} * cr.height - 300,
        zoom: document.querySelector('.pdf-zoom-float-value')?.textContent?.trim() || ''
      })
    })()`))
    if (Math.abs(pinchFocalAfter.dx) > 8 || Math.abs(pinchFocalAfter.dy) > 8) throw new Error(`双指没锚在两指中点：${JSON.stringify({ pinchFocalBefore, pinchFocalAfter })}`)


    if (errors.length) throw new Error(`控制台异常：${errors.slice(0, 3).join(' | ')}`)
    console.log('PASS 手机 PDF 缩放：悬浮按钮 100→120→100，双指捏合到 ' + pinched.float.label, JSON.stringify({ before, plus, reset, pinched }))
  } finally {
    cdp?.close?.()
    try { chrome?.kill() } catch { /* ignore */ }
    try { preview.kill() } catch { /* ignore */ }
  }
}

main().catch(error => { console.error(error); process.exit(1) })
