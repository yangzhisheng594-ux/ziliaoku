/** 复现：双页放大后页面贴顶 / 被裁。量 stage 滚动、padding、页面框实际尺寸。 */
import { spawn } from 'node:child_process'
import { mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { launchChrome, waitForPage, connectCdp } from './cdp.mjs'

const ROOT = process.cwd()
const outDir = join(ROOT, 'output', 'pdf-double')
mkdirSync(outDir, { recursive: true })
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms))

function makePdf(pages = 4) {
  const objects = []
  const pageIds = []
  const add = body => { objects.push(body); return objects.length }
  const catalog = add('')
  const pagesId = add('')
  const fontId = add('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>')
  for (let index = 1; index <= pages; index += 1) {
    const lines = Array.from({ length: 30 }, (_, i) => `BT /F1 12 Tf 60 ${800 - i * 25} Td (PAGE ${index} LINE ${i + 1} --- --- --- ---) Tj ET`).join('\n')
    const contentId = add(`<< /Length ${Buffer.byteLength(lines)} >>\nstream\n${lines}\nendstream`)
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

const probe = `JSON.stringify((() => {
  const stage = document.querySelector('.pdf-stage')
  const spread = document.querySelector('.pdf-spread')
  const cs = stage ? getComputedStyle(stage) : null
  const box = el => { if (!el) return null; const r = el.getBoundingClientRect(); return { x: Math.round(r.x), y: Math.round(r.y), w: Math.round(r.width), h: Math.round(r.height), sh: el.scrollHeight, oh: el.offsetHeight } }
  return {
    mode: document.querySelector('.pdf-reader')?.className || '',
    stage: stage ? { st: stage.scrollTop, sl: stage.scrollLeft, ch: stage.clientHeight, sh: stage.scrollHeight, cw: stage.clientWidth, sw: stage.scrollWidth, pt: cs.paddingTop, pb: cs.paddingBottom } : null,
    spread: box(spread),
    spreads: spread ? getComputedStyle(spread).alignItems : '',
    pages: [...document.querySelectorAll('.pdf-spread .pdf-page-wrap')].map(box),
    canvases: [...document.querySelectorAll('.pdf-spread canvas')].map(el => ({ box: box(el), attrW: el.width, attrH: el.height, cssW: el.style.width, cssH: el.style.height })),
    zoom: document.querySelector('.pdf-zoom-float-value')?.textContent?.trim() || ''
  }
})())`

const runProbe = async label => {
  const res = await cdp.send('Runtime.evaluate', { expression: probe, returnByValue: true, awaitPromise: true })
  console.log(label, JSON.stringify(res.exceptionDetails ? { error: res.exceptionDetails.exception?.description } : res.result.value))
}

async function main() {
  const port = 4236
  const chromePort = 9386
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
    await cdp.send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 2, mobile: true, screenWidth: 390, screenHeight: 844 })
    await cdp.send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 5 })
    await sleep(1200)
    await cdp.evaluate(`[...document.querySelectorAll('button')].find(b => b.innerText.trim() === '知道了')?.click()`)
    await sleep(600)
    const pdf = makePdf(4)
    await cdp.evaluate(`(() => {
      const input = document.querySelector('input[type=file]')
      const binary = atob(${JSON.stringify(pdf.toString('base64'))})
      const bytes = new Uint8Array(binary.length)
      for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i)
      const transfer = new DataTransfer()
      transfer.items.add(new File([bytes], '双页贴顶测试.pdf', { type: 'application/pdf' }))
      input.files = transfer.files
      input.dispatchEvent(new Event('change', { bubbles: true }))
      return true
    })()`)
    await sleep(2500)
    await cdp.evaluate(`document.querySelector('.import-confirm-modal .button-primary')?.click()`)
    await sleep(3000)
    await cdp.evaluate(`[...document.querySelectorAll('.document-tile')].find(item => /双页贴顶测试/.test(item.innerText))?.click()`)
    await sleep(4500)
    await cdp.evaluate(`[...document.querySelectorAll('.pdf-mode-switch button')].find(b => b.textContent.trim() === '双页')?.click()`)
    await sleep(1500)
    console.log('双页 100%', await cdp.evaluate(probe))
    await cdp.screenshot(join(outDir, 'double-100.png'))

    await cdp.evaluate(`document.querySelector('.pdf-zoom-float button[aria-label="放大"]')?.click()`)
    await sleep(300)
    await cdp.evaluate(`document.querySelector('.pdf-zoom-float button[aria-label="放大"]')?.click()`)
    await sleep(900)
    console.log('双页 120%', await cdp.evaluate(probe))
    await cdp.screenshot(join(outDir, 'double-120.png'))

    await cdp.evaluate(`document.querySelector('.pdf-zoom-float-value')?.click()`)
    await sleep(700)
    await cdp.evaluate(`document.querySelector('.pdf-page-nav .pdf-page-step:last-of-type')?.click()`)
    await sleep(1200)
    console.log('双页第2屏 100%', await cdp.evaluate(probe))
    await cdp.screenshot(join(outDir, 'double-spread.png'))

    await cdp.evaluate(`[...document.querySelectorAll('.pdf-mode-switch button')].find(b => b.textContent.trim() === '单页')?.click()`)
    await sleep(1200)
    console.log('单页 120%', await cdp.evaluate(probe))
    await cdp.screenshot(join(outDir, 'single-120.png'))
  } finally {
    cdp?.close?.()
    try { chrome?.kill() } catch { /* ignore */ }
    try { preview.kill() } catch { /* ignore */ }
  }
}

main().catch(error => { console.error(error); process.exit(1) })
