/** 真触摸横滑：单页/双页都必须能翻屏；不许只靠按钮和键盘。 */
import { spawn } from 'node:child_process'
import { mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { launchChrome, waitForPage, connectCdp } from './cdp.mjs'

const ROOT = process.cwd()
const outDir = join(ROOT, 'output', 'pdf-swipe')
mkdirSync(outDir, { recursive: true })
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms))

function makePdf(pages = 8) {
  const objects = []
  const pageIds = []
  const add = body => { objects.push(body); return objects.length }
  const catalog = add('')
  const pagesId = add('')
  const fontId = add('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>')
  for (let index = 1; index <= pages; index += 1) {
    const stream = `BT /F1 64 Tf 90 700 Td (PAGE ${index} / ${pages}) Tj ET\n`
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
  const port = 4233
  const chromePort = 9383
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
    await cdp.send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 1 })
    await sleep(1200)
    await cdp.evaluate(`[...document.querySelectorAll('button')].find(b => b.innerText.trim() === '知道了')?.click()`)
    await sleep(500)
    for (let i = 0; i < 40; i += 1) {
      if (await cdp.evaluate(`Boolean(document.querySelector('input[type=file]'))`)) break
      await sleep(250)
    }
    if (!await cdp.evaluate(`Boolean(document.querySelector('input[type=file]'))`)) throw new Error(`页面没加载出文件输入：${(await cdp.evaluate(`document.body.innerText.slice(0,200)`))}`)

    const pdf = makePdf(3)
    await cdp.evaluate(`(() => {
      const input = document.querySelector('input[type=file]')
      const binary = atob(${JSON.stringify(pdf.toString('base64'))})
      const bytes = new Uint8Array(binary.length)
      for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i)
      const transfer = new DataTransfer()
      transfer.items.add(new File([bytes], '横滑测试-3页.pdf', { type: 'application/pdf' }))
      input.files = transfer.files
      input.dispatchEvent(new Event('change', { bubbles: true }))
      return true
    })()`)
    await sleep(2500)
    await cdp.evaluate(`document.querySelector('.import-confirm-modal .button-primary')?.click()`)
    await sleep(3000)
    await cdp.evaluate(`[...document.querySelectorAll('.document-tile')].find(item => /横滑测试/.test(item.innerText))?.click()`)
    await sleep(4500)

    const read = () => cdp.evaluate(`JSON.stringify({
      mode: document.querySelector('.pdf-reader')?.className || '',
      page: document.querySelector('.pdf-page-count input')?.value || '',
      zoom: document.querySelector('.pdf-zoom-float-value')?.textContent || '',
      stage: (() => { const s = document.querySelector('.pdf-stage'); if (!s) return null; const cs = getComputedStyle(s); const r = s.getBoundingClientRect(); return { rect: [Math.round(r.left), Math.round(r.width)], clientWidth: s.clientWidth, scrollWidth: s.scrollWidth, scrollLeft: Math.round(s.scrollLeft), padding: [cs.paddingLeft, cs.paddingRight], boxSizing: cs.boxSizing, touchAction: cs.touchAction, overflowX: cs.overflowX } })(),
      canvases: document.querySelectorAll('.pdf-stage canvas').length,
      wraps: [...document.querySelectorAll('.pdf-page-wrap')].map(w => Math.round(w.getBoundingClientRect().width)),
      canvasCss: [...document.querySelectorAll('.pdf-stage canvas')].map(c => Math.round(c.getBoundingClientRect().width)),
      spread: (() => { const s = document.querySelector('.pdf-spread'); return s ? { w: Math.round(s.getBoundingClientRect().width), gap: getComputedStyle(s).gap } : null })()
    })`)

    const swipe = async (fromX, toX, y) => {
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: fromX, y, id: 1, radiusX: 6, radiusY: 6, force: 1 }] })
      const steps = 8
      for (let i = 1; i <= steps; i += 1) {
        await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: fromX + (toX - fromX) * i / steps, y, id: 1, radiusX: 6, radiusY: 6, force: 1 }] })
        await sleep(16)
      }
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
      await sleep(500)
    }

    const mode = async label => {
      await cdp.evaluate(`[...document.querySelectorAll('.pdf-mode-switch button')].find(b => b.textContent.trim() === '${label}')?.click()`)
      await sleep(900)
    }

    await mode('单页')
    const singleBefore = await read()
    await swipe(310, 80, 420)
    const singleAfter = await read()
    await cdp.screenshot(join(outDir, '01-single-after.png'))
    if (JSON.parse(singleBefore).page === JSON.parse(singleAfter).page) throw new Error(`单页左滑没翻页：${singleBefore} -> ${singleAfter}`)

    // 单页 180%：同样必须先平移，顶到边缘才翻页；用户报的「放大后不能左右翻」不只双页。
    for (let i = 0; i < 8; i += 1) {
      await cdp.evaluate(`[...document.querySelectorAll('.pdf-zoom-float button')].find(x=>x.getAttribute('aria-label')==='放大')?.click()`)
      await sleep(120)
    }
    await sleep(1200)
    const singleZoom180 = JSON.parse(await read())
    if (singleZoom180.stage.scrollWidth <= singleZoom180.stage.clientWidth + 8) throw new Error(`单页 180% 没有横向平移空间：${JSON.stringify(singleZoom180.stage)}`)
    await cdp.evaluate(`(()=>{const s=document.querySelector('.pdf-stage'); s.scrollLeft=0; return s.scrollLeft})()`)
    const singlePanStart = JSON.parse(await read())
    await swipe(310, 80, 420)
    const singlePan = JSON.parse(await read())
    if (singlePan.page !== singleZoom180.page) throw new Error(`单页 180% 左滑直接翻页了：${singleZoom180.page} -> ${singlePan.page}`)
    if (singlePan.stage.scrollLeft <= singlePanStart.stage.scrollLeft) throw new Error(`单页 180% 左滑没平移：${JSON.stringify(singlePanStart.stage)} -> ${JSON.stringify(singlePan.stage)}`)
    await cdp.evaluate(`(()=>{const s=document.querySelector('.pdf-stage'); s.scrollLeft=s.scrollWidth; return s.scrollLeft})()`)
    await swipe(310, 80, 420)
    const singleNext = JSON.parse(await read())
    if (singleNext.page === singleZoom180.page) throw new Error(`单页 180% 顶到右边缘左滑没翻页：${JSON.stringify(singleNext)}`)
    await cdp.evaluate(`(()=>{const s=document.querySelector('.pdf-stage'); s.scrollLeft=0; return s.scrollLeft})()`)
    await swipe(80, 310, 420)
    const singleBack = JSON.parse(await read())
    if (singleBack.page !== singleZoom180.page) throw new Error(`单页 180% 左边缘右滑没翻回去：${singleNext.page} -> ${singleBack.page}`)
    await cdp.evaluate(`[...document.querySelectorAll('.pdf-zoom-float button')].find(x=>x.getAttribute('aria-label')==='恢复 100%')?.click()`)
    await sleep(900)

    await mode('双页')
    const doubleBefore = await read()
    const doubleBeforeObj = JSON.parse(doubleBefore)
    // 一次长滑从左边一直拖到右边缘：这一下只准平移，不准顺手翻页。
    // 真机 1080px 手指从右划到左就会走到这个路径，旧逻辑在这里必翻。
    await cdp.evaluate(`(()=>{const s=document.querySelector('.pdf-stage'); s.scrollLeft=0; return s.scrollLeft})()`)
    await swipe(380, 20, 420)
    const doubleLongPan = JSON.parse(await read())
    if (doubleLongPan.page !== doubleBeforeObj.page) throw new Error(`双页 100% 长滑到边后误翻页：${doubleBefore} -> ${JSON.stringify(doubleLongPan)}`)
    if (doubleLongPan.stage.scrollLeft <= doubleBeforeObj.stage.scrollLeft) throw new Error(`双页 100% 长滑没产生横向位移：${doubleBefore} -> ${JSON.stringify(doubleLongPan)}`)
    // 回到左边，再做一次普通平移
    await cdp.evaluate(`(()=>{const s=document.querySelector('.pdf-stage'); s.scrollLeft=0; return s.scrollLeft})()`)
    const doubleBeforePan = JSON.parse(await read())
    // 双页 100% 就是两页并排，超过舞台宽：第一下左滑必须平移看右页，不能直接翻页
    await swipe(310, 80, 420)
    const doublePanned = await read()
    if (JSON.parse(doublePanned).page !== doubleBeforePan.page) throw new Error(`双页 100% 左滑应平移，不该直接翻页：${JSON.stringify(doubleBeforePan)} -> ${doublePanned}`)
    if (JSON.parse(doublePanned).stage.scrollLeft <= doubleBeforePan.stage.scrollLeft) throw new Error(`双页 100% 左滑没产生横向位移：${JSON.stringify(doubleBeforePan)} -> ${doublePanned}`)
    await cdp.screenshot(join(outDir, '02-double-panned.png'))
    // 顶到右边缘后再左滑，才允许翻到下一屏
    await cdp.evaluate(`(()=>{const s=document.querySelector('.pdf-stage'); s.scrollLeft=s.scrollWidth; return s.scrollLeft})()`)
    await swipe(310, 80, 420)
    const doubleNext = await read()
    if (JSON.parse(doubleNext).page === doubleBeforeObj.page) throw new Error(`双页顶到右边缘左滑没翻屏：${doublePanned} -> ${doubleNext}`)
    // 回到左边缘右滑，翻回上一屏
    await cdp.evaluate(`(()=>{const s=document.querySelector('.pdf-stage'); s.scrollLeft=0; return s.scrollLeft})()`)
    await swipe(80, 310, 420)
    const doubleBack = await read()
    if (JSON.parse(doubleBack).page !== doubleBeforeObj.page) throw new Error(`双页左边缘右滑没回屏：${doubleNext} -> ${doubleBack}`)
    await cdp.screenshot(join(outDir, '03-double-back.png'))

    // 180%：用户明确报过「放大后不能左右翻页」。必须先能平移，顶到边缘才翻屏。
    for (let i = 0; i < 8; i += 1) {
      await cdp.evaluate(`[...document.querySelectorAll('.pdf-zoom-float button')].find(x=>x.getAttribute('aria-label')==='放大')?.click()`)
      await sleep(120)
    }
    await sleep(1200)
    const zoom180 = JSON.parse(await read())
    if (zoom180.stage.scrollWidth <= zoom180.stage.clientWidth + 8) throw new Error(`180% 没有横向平移空间：${JSON.stringify(zoom180.stage)}`)
    await cdp.evaluate(`(()=>{const s=document.querySelector('.pdf-stage'); s.scrollLeft=0; return s.scrollLeft})()`)
    const panStart180 = JSON.parse(await read())
    await swipe(310, 80, 420)
    const pan180 = JSON.parse(await read())
    if (pan180.page !== zoom180.page) throw new Error(`180% 左滑直接翻页了，应该先平移：${zoom180.page} -> ${pan180.page}`)
    if (pan180.stage.scrollLeft <= panStart180.stage.scrollLeft) throw new Error(`180% 左滑没平移：${JSON.stringify(panStart180.stage)} -> ${JSON.stringify(pan180.stage)}`)
    await cdp.evaluate(`(()=>{const s=document.querySelector('.pdf-stage'); s.scrollLeft=s.scrollWidth; return s.scrollLeft})()`)
    await swipe(310, 80, 420)
    const next180 = JSON.parse(await read())
    if (next180.page === zoom180.page) throw new Error(`180% 顶到右边缘左滑没翻屏：${JSON.stringify(next180)}`)
    // 翻页不许把缩放打回 100%；真机报过 140% 快滑后变 100% 的问题。
    if (next180.zoom !== zoom180.zoom) throw new Error(`180% 翻页后缩放被重置：${zoom180.zoom} -> ${next180.zoom}`)
    await cdp.evaluate(`(()=>{const s=document.querySelector('.pdf-stage'); s.scrollLeft=0; return s.scrollLeft})()`)
    await swipe(80, 310, 420)
    const back180 = JSON.parse(await read())
    if (back180.page !== zoom180.page) throw new Error(`180% 顶到左边缘右滑没回屏：${next180.page} -> ${back180.page}`)
    if (back180.zoom !== zoom180.zoom) throw new Error(`180% 回翻后缩放被重置：${zoom180.zoom} -> ${back180.zoom}`)
    await cdp.screenshot(join(outDir, '04-double-180.png'))

    // 去最后一屏（3 页只有第 3 页）；后面放大测左边缘右滑回翻要用到 canPrev
    await cdp.evaluate(`document.querySelector('.pdf-page-step[aria-label="下一页"]')?.click()`)
    await sleep(900)
    const doubleEnd = await read()
    if (JSON.parse(doubleEnd).page !== '3') throw new Error(`双页没到最后一屏：${doubleBack} -> ${doubleEnd}`)

    // 放大后（300%）：横滑先平移，顶到左边缘再右滑才回上一屏
    for (let i = 0; i < 24; i += 1) {
      await cdp.evaluate(`[...document.querySelectorAll('.pdf-zoom-float button')].find(x=>x.getAttribute('aria-label')==='放大')?.click()`)
      await sleep(120)
    }
    await sleep(1400)
    const zoomed = JSON.parse(await read())
    if (zoomed.stage.scrollWidth <= zoomed.stage.clientWidth + 8) throw new Error(`放大后没产生横向平移空间：${JSON.stringify(zoomed.stage)}`)
    await cdp.evaluate(`(()=>{const s=document.querySelector('.pdf-stage'); s.scrollLeft=0; return s.scrollLeft})()`)
    await swipe(80, 310, 420)
    const edgeBack = await read()
    const swipeProbe = await cdp.evaluate(`JSON.stringify(window.__zlkSwipe || null)`)
    if (JSON.parse(edgeBack).page !== '1') throw new Error(`放大后顶到左边缘右滑没翻回上一屏：${doubleEnd} -> ${edgeBack} probe=${swipeProbe}`)

    console.log('PASS 单页/双页触摸横滑：双页 100% 先平移、到边再翻', JSON.stringify({ singleBefore: JSON.parse(singleBefore), singleAfter: JSON.parse(singleAfter), doubleBefore: doubleBeforeObj, doublePanned: JSON.parse(doublePanned), doubleNext: JSON.parse(doubleNext), doubleBack: JSON.parse(doubleBack), doubleEnd: JSON.parse(doubleEnd), errors: errors.slice(0, 5) }))
  } finally {
    cdp?.close?.()
    try { chrome?.kill() } catch { /* ignore */ }
    try { preview.kill() } catch { /* ignore */ }
  }
}

main().catch(error => { console.error(error); process.exit(1) })
