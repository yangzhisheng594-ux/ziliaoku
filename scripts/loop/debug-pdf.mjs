import { spawn } from 'node:child_process'
import { mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { launchChrome, waitForPage, connectCdp } from './cdp.mjs'

const ROOT = process.cwd()
const sleep = ms => new Promise(r => setTimeout(r, ms))
const outDir = join(ROOT, 'output', 'loop', 'pdf-debug')
mkdirSync(outDir, { recursive: true })

const previewPort = 4199
const chromePort = 9339
const chromePath = 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe'

function makePdf(pages = 6) {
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

const preview = spawn('npx', ['vite', 'preview', '--host', '127.0.0.1', '--port', String(previewPort), '--strictPort'], { cwd: ROOT, shell: true, stdio: 'ignore' })
const deadline = Date.now() + 20000
while (Date.now() < deadline) {
  try { await fetch(`http://127.0.0.1:${previewPort}/`); break } catch { await sleep(300) }
}
const launched = launchChrome({ chromePath, port: chromePort, url: `http://127.0.0.1:${previewPort}/`, width: 1280, height: 800 })
const page = await waitForPage(chromePort)
const cdp = await connectCdp(page.webSocketDebuggerUrl)
await cdp.send('Runtime.enable'); await cdp.send('Page.enable')
const errors = []
cdp.on('Runtime.consoleAPICalled', params => { if (params.type === 'error') errors.push((params.args || []).map(a => a.value ?? a.description ?? '').join(' ').slice(0, 300)) })
cdp.on('Runtime.exceptionThrown', params => errors.push(String(params.exceptionDetails?.exception?.description || params.exceptionDetails?.text).slice(0, 300)))
const ev = expr => cdp.evaluate(expr)

await sleep(1500)
await ev(`[...document.querySelectorAll('button')].find(b => b.innerText.trim() === '知道了')?.click()`)
await sleep(500)
const pdf = makePdf(6)
const injected = await ev(`(() => {
  const input = document.querySelector('input[type=file]')
  if (!input) return 'NO_INPUT'
  const binary = atob(${JSON.stringify(pdf.toString('base64'))})
  const bytes = new Uint8Array(binary.length)
  for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i)
  const transfer = new DataTransfer()
  transfer.items.add(new File([bytes], '门禁-6页.pdf', { type: 'application/pdf' }))
  input.files = transfer.files
  input.dispatchEvent(new Event('change', { bubbles: true }))
  return 'OK'
})()`)
console.log('注入', injected)
await sleep(2500)
await ev(`document.querySelector('.import-confirm-modal .button-primary')?.click()`)
await sleep(3000)
const tiles = await ev(`[...document.querySelectorAll('.document-tile b')].map(b => b.getAttribute('title') || b.innerText)`)
console.log('书架', JSON.stringify(tiles))
const opened = await ev(`(() => { const tile = [...document.querySelectorAll('.document-tile')].find(item => /门禁/.test(item.innerText)); if (!tile) return 'NO_TILE'; tile.click(); return 'CLICKED' })()`)
console.log('点开', opened)
await sleep(4000)
const snap = await ev(`JSON.stringify({
  reader: Boolean(document.querySelector('.reader-shell')),
  pdfRoot: Boolean(document.querySelector('.pdf-reader')),
  loading: Boolean(document.querySelector('.pdf-loading')),
  canvases: document.querySelectorAll('.pdf-page-wrap canvas').length,
  canvasW: document.querySelector('.pdf-page-wrap canvas')?.width ?? 0,
  slots: document.querySelectorAll('.pdf-page-slot').length,
  thumbs: document.querySelectorAll('.pdf-thumb').length,
  text: (document.querySelector('.reader-content')?.innerText || '').slice(0, 200),
  html: (document.querySelector('.reader-content')?.innerHTML || '').slice(0, 400),
})`)
console.log('页面', snap)
const classes = await ev(`[...new Set([...document.querySelectorAll('.pdf-reader *')].map(e => (typeof e.className === 'string' ? e.className : '')).filter(Boolean))].slice(0, 50)`)
console.log('类名', JSON.stringify(classes))
const w = await ev(`document.querySelectorAll('.pdf-page-wrap').length + '|' + document.querySelectorAll('.pdf-page-slot').length + '|' + document.querySelectorAll('canvas').length`)
console.log('计数', w)
const stage = await ev(`(document.querySelector('.pdf-stage')?.outerHTML || 'NONE').slice(0, 700)`)
console.log('stage', stage)
const mainCanvas = await ev(`(() => { const c = [...document.querySelectorAll('.pdf-stage canvas')]; return JSON.stringify({ n: c.length, w: c[0]?.width ?? 0, h: c[0]?.height ?? 0 }) })()`)
const nav = await ev(`(document.querySelector('.pdf-page-nav')?.outerHTML || 'NONE').slice(0, 500)`)
console.log('nav', nav)
const mode = await ev(`[...document.querySelectorAll('.pdf-mode-switch button')].map(b => b.innerText.trim() + ':' + b.className).join(' | ')`)
console.log('mode', mode)
console.log('控制台错误', JSON.stringify(errors.slice(0, 8), null, 1))
await cdp.screenshot(join(outDir, 'pdf.png'))
cdp.close()
launched.child.kill()
preview.kill()
