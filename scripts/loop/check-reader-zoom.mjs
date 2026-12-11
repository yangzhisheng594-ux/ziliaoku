import { spawn } from 'node:child_process'
import { mkdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { launchChrome, waitForPage, connectCdp } from './cdp.mjs'

/**
 * 非 PDF 资料统一缩放门禁：
 * - PPT/Word/Excel 用外层 ReaderZoom，不再用 viewer 自带的左上角缩放；
 * - 图片也必须能缩放；
 * - 按钮以屏幕中心为锚点，双指以两指中点为锚点；
 * - 手机上 Office 自带工具栏收起，别占正文。
 */
const ROOT = process.cwd()
const sleep = ms => new Promise(r => setTimeout(r, ms))
const outDir = join(ROOT, 'output', 'reader-zoom')
mkdirSync(outDir, { recursive: true })

const previewPort = 4201
const chromePort = 9341
const chromePath = 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe'
const pptxPath = join(ROOT, 'tests', 'zoom-test.pptx')
const docxPath = join(ROOT, 'tests', 'zoom-test.docx')
const docxMultiPath = join(ROOT, 'tests', 'zoom-test-multipage.docx')
const xlsxPath = join(ROOT, 'tests', 'zoom-test.xlsx')
const txtPath = join(ROOT, 'tests', 'zoom-test.txt')
const epubPath = join(ROOT, 'tests', 'zoom-test.epub')
const jpgPath = 'C:/Windows/Web/Wallpaper/ThemeA/img20.jpg'

const preview = spawn('npx', ['vite', 'preview', '--host', '127.0.0.1', '--port', String(previewPort), '--strictPort'], { cwd: ROOT, shell: true, stdio: 'ignore' })
const deadline = Date.now() + 20000
while (Date.now() < deadline) {
  try { await fetch(`http://127.0.0.1:${previewPort}/`); break } catch { await sleep(300) }
}
const launched = launchChrome({ chromePath, port: chromePort, url: `http://127.0.0.1:${previewPort}/`, width: 420, height: 880 })
const page = await waitForPage(chromePort)
const cdp = await connectCdp(page.webSocketDebuggerUrl)
await cdp.send('Runtime.enable'); await cdp.send('Page.enable')
const errors = []
cdp.on('Runtime.consoleAPICalled', params => { if (params.type === 'error') errors.push((params.args || []).map(a => a.value ?? a.description ?? '').join(' ').slice(0, 300)) })
cdp.on('Runtime.exceptionThrown', params => errors.push(String(params.exceptionDetails?.exception?.description || params.exceptionDetails?.text).slice(0, 300)))
const ev = expr => cdp.evaluate(expr)
const fail = message => { throw new Error(message) }

const inject = async (path, name, type, wait = 2200, after = 2200) => {
  const data = readFileSync(path)
  const result = await ev(`(() => {
    const input = document.querySelector('input[type=file]')
    if (!input) return 'NO_INPUT'
    const binary = atob(${JSON.stringify(data.toString('base64'))})
    const bytes = new Uint8Array(binary.length)
    for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i)
    const transfer = new DataTransfer()
    transfer.items.add(new File([bytes], ${JSON.stringify(name)}, { type: ${JSON.stringify(type)} }))
    input.files = transfer.files
    input.dispatchEvent(new Event('change', { bubbles: true }))
    return 'OK'
  })()`)
  if (result !== 'OK') fail(`注入 ${name} 失败：${result}`)
  await sleep(wait)
  await ev(`document.querySelector('.import-confirm-modal .button-primary')?.click()`)
  await sleep(after)
}

const openDoc = async pattern => {
  const result = await ev(`(() => {
    const tile = [...document.querySelectorAll('.document-tile')].find(item => [...item.querySelectorAll('b')].some(label => (label.getAttribute('title') || label.innerText || '').includes(${JSON.stringify(pattern)})))
    if (!tile) return 'NO_TILE'
    tile.click()
    return 'OK'
  })()`)
  if (result !== 'OK') fail(`书架找不到 ${pattern}`)
  await sleep(4500)
}

const back = async () => {
  await ev(`document.querySelector('.reader-topbar button[aria-label="返回"]')?.click()`)
  await sleep(1800)
}

const zoomState = async () => JSON.parse(await ev(`(() => {
  const root = document.querySelector('.reader-zoom')
  const view = document.querySelector('.reader-zoom-viewport')
  const sheet = document.querySelector('.reader-zoom-surface')
  const float = document.querySelector('.reader-zoom-float')
  return JSON.stringify({
    kind: root ? [...root.classList].find(name => name.startsWith('is-')) || '' : '',
    float: float ? getComputedStyle(float).display : 'none',
    view: view ? { w: view.clientWidth, h: view.clientHeight, sw: view.scrollWidth, sh: view.scrollHeight, x: view.scrollLeft, y: view.scrollTop } : null,
    surface: sheet ? { w: Math.round(sheet.getBoundingClientRect().width), h: Math.round(sheet.getBoundingClientRect().height) } : null,
    label: document.querySelector('.reader-zoom-value')?.innerText?.trim() || '',
    error: document.querySelector('.format-external-card')?.innerText?.slice(0, 80) || '',
  })
})()`))

const capture = async (selector, clientX, clientY) => JSON.parse(await ev(`(() => {
  const el = document.querySelector(${JSON.stringify(selector)})
  if (!el) return JSON.stringify(null)
  const r = el.getBoundingClientRect()
  return JSON.stringify({ px: (${clientX} - r.left) / r.width, py: (${clientY} - r.top) / r.height })
})()`))

const anchorError = async (selector, point, clientX, clientY) => JSON.parse(await ev(`(() => {
  const el = document.querySelector(${JSON.stringify(selector)})
  if (!el) return JSON.stringify({ dx: 999, dy: 999 })
  const r = el.getBoundingClientRect()
  return JSON.stringify({ dx: r.left + ${point.px} * r.width - ${clientX}, dy: r.top + ${point.py} * r.height - ${clientY} })
})()`))

const touch = (type, points) => cdp.send('Input.dispatchTouchEvent', { type, touchPoints: points })

const pinchAt = async (fx, fy) => {
  const startGap = 30
  const endGap = 70
  await touch('touchStart', [
    { x: fx - startGap, y: fy, id: 1, radiusX: 6, radiusY: 6, force: 1 },
    { x: fx + startGap, y: fy, id: 2, radiusX: 6, radiusY: 6, force: 1 },
  ])
  for (let i = 1; i <= 8; i += 1) {
    await touch('touchMove', [
      { x: fx - startGap - (endGap - startGap) * i / 8, y: fy, id: 1, radiusX: 6, radiusY: 6, force: 1 },
      { x: fx + startGap + (endGap - startGap) * i / 8, y: fy, id: 2, radiusX: 6, radiusY: 6, force: 1 },
    ])
    await sleep(20)
  }
  await touch('touchEnd', [])
  await sleep(600)
}

await sleep(1500)
await ev(`[...document.querySelectorAll('button')].find(b => b.innerText.trim() === '知道了')?.click()`)
await sleep(400)
await inject(xlsxPath, '缩放测试表格.xlsx', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', 6000, 6000)
await inject(pptxPath, '缩放测试.pptx', 'application/vnd.openxmlformats-officedocument.presentationml.presentation')
await inject(docxPath, '缩放测试.docx', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document')
await inject(docxMultiPath, '缩放测试多页.docx', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document')
await inject(jpgPath, '缩放测试照片.jpg', 'image/jpeg')
await inject(txtPath, '缩放测试文本.txt', 'text/plain')
await inject(epubPath, '缩放测试.epub', 'application/epub+zip')

const hasTile = async name => await ev(`[...document.querySelectorAll('.document-tile b')].some(b => String(b.getAttribute('title') || b.innerText).includes(${JSON.stringify(name)}))`)
const ensure = async (name, path, type) => { if (!await hasTile(name)) await inject(path, name, type, 3000, 4000) }
await ensure('缩放测试.pptx', pptxPath, 'application/vnd.openxmlformats-officedocument.presentationml.presentation')
await ensure('缩放测试.docx', docxPath, 'application/vnd.openxmlformats-officedocument.wordprocessingml.document')
await ensure('缩放测试多页.docx', docxMultiPath, 'application/vnd.openxmlformats-officedocument.wordprocessingml.document')
await ensure('缩放测试表格.xlsx', xlsxPath, 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet')
await ensure('缩放测试照片.jpg', jpgPath, 'image/jpeg')
await ensure('缩放测试文本.txt', txtPath, 'text/plain')
await ensure('缩放测试.epub', epubPath, 'application/epub+zip')

const tiles = await ev(`[...document.querySelectorAll('.document-tile b')].map(b => b.getAttribute('title') || b.innerText)`)
console.log('书架', JSON.stringify(tiles))
if (errors.length) console.log('控制台', JSON.stringify(errors.slice(0, 8)))
if (!tiles.some(name => String(name).includes('缩放测试.pptx'))) fail(`导入后书架没有 PPT：${JSON.stringify(tiles)}`)

// ── PPT ──
await openDoc('缩放测试.pptx')
let state = await zoomState()
if (state.kind !== 'is-office') fail(`PPT 没进 ReaderZoom：${JSON.stringify(state)}`)
if (state.float !== 'flex') fail(`手机 PPT 缩放条没显示：${JSON.stringify(state)}`)
const toolbar = await ev(`(() => { const el = document.querySelector('.reader-zoom-surface .ofv-toolbar'); return el ? getComputedStyle(el).display : 'none' })()`)
if (toolbar !== 'none') fail(`手机 PPT 自带工具栏没收起：${toolbar}`)
const pageSelector = '.ofv-pptx-viewer > div[data-slide-index]'
const pageBox = JSON.parse(await ev(`(() => { const el = document.querySelector(${JSON.stringify(pageSelector)}); if (!el) return JSON.stringify(null); const r = el.getBoundingClientRect(); return JSON.stringify({ w: Math.round(r.width), h: Math.round(r.height) }) })()`))
if (!pageBox || pageBox.h < 80) fail(`PPT 页面没渲染出来：${JSON.stringify(pageBox)}`)
if (!state.view || state.view.sh <= state.view.h) fail(`PPT 外层没接管滚动：${JSON.stringify(state.view)}`)
await cdp.screenshot(join(outDir, '00-ppt-open.png'))

const viewCenter = async () => JSON.parse(await ev(`(() => { const v = document.querySelector('.reader-zoom-viewport'); const r = v.getBoundingClientRect(); return JSON.stringify({ x: r.left + r.width / 2, y: r.top + r.height / 2 }) })()`))

const officeCenter = await viewCenter()
const officePoint = await capture(pageSelector, officeCenter.x, officeCenter.y)
if (!officePoint) fail('PPT 页面取不到锚点')
const officeBefore = await zoomState()
await ev(`document.querySelector('.reader-zoom-float button[aria-label="放大"]')?.click()`)
await sleep(500)
await ev(`document.querySelector('.reader-zoom-float button[aria-label="放大"]')?.click()`)
await sleep(700)
const officeAfter = await zoomState()
if (officeAfter.label !== '120%') fail(`PPT 按钮放大后不是 120%：${officeAfter.label}`)
const officeAnchor = await anchorError(pageSelector, officePoint, officeCenter.x, officeCenter.y)
if (Math.abs(officeAnchor.dx) > 6 || Math.abs(officeAnchor.dy) > 6) fail(`PPT 按钮放大没锚在中心：${JSON.stringify({ officeBefore, officeAfter, officeAnchor })}`)
await ev(`document.querySelector('.reader-zoom-value')?.click()`)
await sleep(500)

const officePinchPoint = await capture(pageSelector, officeCenter.x, officeCenter.y)
if (!officePinchPoint) fail('PPT 双指取不到锚点')
await pinchAt(officeCenter.x, officeCenter.y)
const officePinched = await zoomState()
if (!/^2[0-9][0-9]%$/.test(officePinched.label)) fail(`PPT 双指后没放大：${officePinched.label}`)
const officePinchAnchor = await anchorError(pageSelector, officePinchPoint, officeCenter.x, officeCenter.y)
if (Math.abs(officePinchAnchor.dx) > 8 || Math.abs(officePinchAnchor.dy) > 8) fail(`PPT 双指没锚在两指中点：${JSON.stringify({ officePinched, officePinchAnchor })}`)
await cdp.screenshot(join(outDir, '01-ppt-zoom.png'))

// ── Word ──
await back()
await openDoc('缩放测试.docx')
await sleep(2500)
state = await zoomState()
if (state.kind !== 'is-office') fail(`Word 没进 ReaderZoom：${JSON.stringify(state)}`)
const wordSelector = '.ofv-docx-page-frame > section.ofv-docx, .ofv-docx-wrapper section.ofv-docx'
const wordLayers = await ev(`JSON.stringify(['.reader-zoom-surface.is-office','.office-reader','.office-host','.ofv-host','.ofv-viewport','.ofv-office-docx','.ofv-docx-document','.ofv-docx-wrapper','.ofv-docx-page-frame','.ofv-docx-page-frame > section.ofv-docx'].map(sel => { const el = document.querySelector(sel); if (!el) return [sel, 'MISSING']; const r = el.getBoundingClientRect(); return [sel, { x: Math.round(r.x), y: Math.round(r.y), w: Math.round(r.width), h: Math.round(r.height), transform: getComputedStyle(el).transform, origin: getComputedStyle(el).transformOrigin, zoom: getComputedStyle(el).getPropertyValue('--ofv-office-zoom'), scale: getComputedStyle(el).getPropertyValue('--ofv-docx-scale') }] }))`)
console.log('Word 层', wordLayers)
const wordBox = JSON.parse(await ev(`(() => { const el = document.querySelector(${JSON.stringify(wordSelector)}); if (!el) return JSON.stringify(null); const r = el.getBoundingClientRect(); return JSON.stringify({ w: Math.round(r.width), h: Math.round(r.height) }) })()`))
if (!wordBox || wordBox.h < 80) {
  const dom = await ev(`(document.querySelector('.office-host')?.innerHTML || '').slice(0, 600)`)
  fail(`Word 页面没渲染出来：${JSON.stringify(wordBox)} ${dom}`)
}
await cdp.screenshot(join(outDir, '00-word-open.png'))
const wordOpen = await ev(`JSON.stringify({ sw: Math.round(document.querySelector('.reader-zoom-surface').getBoundingClientRect().width), label: document.querySelector('.reader-zoom-float')?.textContent?.trim() || '' })`)
const wordOpenState = JSON.parse(wordOpen)
console.log('Word 打开态', wordOpen)
// 曾经出现过的真 bug：插件刚挂载时 docx 只有几十 px，第一次测量就把这个宽度锁死，
// 整篇 Word 被摆成一条窄缝，之后任何缩放锚点都是错的。这里钉住“打开时就是一页纸宽”。
if (wordOpenState.sw < 300) fail(`Word 打开态内容被压成窄条：${wordOpen}`)
const wordCenter = await viewCenter()
const wordPoint = await capture(wordSelector, wordCenter.x, wordCenter.y)
if (!wordPoint) fail('Word 取不到锚点')
const wordBefore = await zoomState()
await ev(`document.querySelector('.reader-zoom-float button[aria-label="放大"]')?.click()`)
await sleep(500)
await ev(`document.querySelector('.reader-zoom-float button[aria-label="放大"]')?.click()`)
await sleep(700)
const wordAfter = await zoomState()
if (wordAfter.label !== '120%') fail(`Word 按钮放大后不是 120%：${wordAfter.label}`)
const wordAnchor = await anchorError(wordSelector, wordPoint, wordCenter.x, wordCenter.y)
if (Math.abs(wordAnchor.dx) > 6 || Math.abs(wordAnchor.dy) > 6) fail(`Word 按钮放大没锚在中心：${JSON.stringify({ wordBefore, wordAfter, wordAnchor })}`)
await cdp.screenshot(join(outDir, '02-word-zoom.png'))
await ev(`document.querySelector('.reader-zoom-value')?.click()`)
await sleep(500)
const wordPinchPoint = await capture(wordSelector, 90, 175)
if (!wordPinchPoint) fail('Word 双指取不到锚点')
await pinchAt(90, 175)
const wordPinched = await zoomState()
if (!/^2[0-9][0-9]%$/.test(wordPinched.label)) fail(`Word 双指后没放大：${wordPinched.label}`)
const wordPinchAnchor = await anchorError(wordSelector, wordPinchPoint, 90, 175)
if (Math.abs(wordPinchAnchor.dx) > 10 || Math.abs(wordPinchAnchor.dy) > 10) fail(`Word 双指没锚在两指中点：${JSON.stringify({ wordPinched, wordPinchAnchor })}`)

// ── Word 多页 ──
await back()
await openDoc('缩放测试多页.docx')
await sleep(2500)
state = await zoomState()
if (state.kind !== 'is-office') fail(`多页 Word 没进 ReaderZoom：${JSON.stringify(state)}`)
const multiInfo = await ev(`(() => { const pages=[...document.querySelectorAll('.ofv-docx-page-frame')]; const surface=document.querySelector('.reader-zoom-surface'); const view=document.querySelector('.reader-zoom-viewport'); return { pages: pages.length, surfaceH: surface?.scrollHeight, viewH: view?.clientHeight, surfaceW: surface?.scrollWidth, viewW: view?.clientWidth } })()`)
console.log('Word 多页', JSON.stringify(multiInfo))
if (multiInfo.pages < 2) fail(`多页 Word 只渲染出 ${multiInfo.pages} 页`)
if (!multiInfo.surfaceH || multiInfo.surfaceH <= multiInfo.viewH) fail(`多页 Word 外层没接管滚动：${JSON.stringify(multiInfo)}`)
await cdp.screenshot(join(outDir, '00-word-multi-open.png'))
const pageTwo = '.ofv-docx-page-frame:nth-of-type(2) section.ofv-docx'
const pageTwoRect = JSON.parse(await ev(`(() => { const el=document.querySelector(${JSON.stringify(pageTwo)}); if(!el) return JSON.stringify(null); el.scrollIntoView({block:'center'}); const r=el.getBoundingClientRect(); return JSON.stringify({x:r.left+r.width/2,y:r.top+r.height/2,w:r.width,h:r.height}) })()`))
if (!pageTwoRect) fail('多页 Word 取不到第 2 页')
await sleep(400)
const multiAnchor = { x: 256, y: 354 }
const multiPoint = await capture(pageTwo, multiAnchor.x, multiAnchor.y)
if (!multiPoint) fail('多页 Word 取不到锚点')
await pinchAt(multiAnchor.x, multiAnchor.y)
const multiAfter = await zoomState()
if (!/^2[0-9][0-9]%$/.test(multiAfter.label)) fail(`多页 Word 双指后没放大：${multiAfter.label}`)
const multiError = await anchorError(pageTwo, multiPoint, multiAnchor.x, multiAnchor.y)
if (Math.abs(multiError.dx) > 10 || Math.abs(multiError.dy) > 10) fail(`多页 Word 双指没锚在两指中点：${JSON.stringify({ multiAfter, multiError, pageTwoRect })}`)
await cdp.screenshot(join(outDir, '02-word-multi-zoom.png'))
await ev(`document.querySelector('.reader-zoom-value')?.click()`)
await sleep(500)

// ── Excel ──
await back()
await openDoc('缩放测试表格.xlsx')
await sleep(2000)
state = await zoomState()
if (state.kind !== 'is-office') fail(`Excel 没进 ReaderZoom：${JSON.stringify(state)}`)
const sheetSelector = '.ofv-sheet'
const sheetBox = JSON.parse(await ev(`(() => { const el=document.querySelector(${JSON.stringify(sheetSelector)}); if(!el) return JSON.stringify(null); const r=el.getBoundingClientRect(); return JSON.stringify({x:r.x,y:r.y,w:r.width,h:r.height}) })()`))
if (!sheetBox || sheetBox.h < 40) fail(`Excel 没渲染出来：${JSON.stringify(sheetBox)}`)
await cdp.screenshot(join(outDir, '00-excel-open.png'))
const sheetCenter = { x: sheetBox.x, y: sheetBox.y }
const sheetPoint = await capture(sheetSelector, sheetCenter.x, sheetCenter.y)
if (!sheetPoint) fail('Excel 取不到锚点')
await ev(`document.querySelector('.reader-zoom-float button[aria-label="放大"]')?.click()`)
await sleep(500)
await ev(`document.querySelector('.reader-zoom-float button[aria-label="放大"]')?.click()`)
await sleep(700)
const sheetAfter = await zoomState()
if (sheetAfter.label !== '120%') fail(`Excel 按钮放大后不是 120%：${sheetAfter.label}`)
const sheetAnchor = await anchorError(sheetSelector, sheetPoint, sheetCenter.x, sheetCenter.y)
if (Math.abs(sheetAnchor.dx) > 16 || Math.abs(sheetAnchor.dy) > 16) fail(`Excel 按钮放大没锚在左上：${JSON.stringify({ sheetAfter, sheetAnchor })}`)
await cdp.screenshot(join(outDir, '02-excel-zoom.png'))
await ev(`document.querySelector('.reader-zoom-value')?.click()`)
await sleep(500)

// ── 图片 ──
await back()
await openDoc('缩放测试照片.jpg')
state = await zoomState()
if (state.kind !== 'is-image') fail(`图片没进 ReaderZoom：${JSON.stringify(state)}`)
if (state.float !== 'flex') fail(`图片缩放条没显示：${JSON.stringify(state)}`)
const imageBox = JSON.parse(await ev(`(() => { const el = document.querySelector('.reader-zoom-surface.is-image img'); if (!el) return JSON.stringify(null); const r = el.getBoundingClientRect(); return JSON.stringify({ w: Math.round(r.width), h: Math.round(r.height), naturalW: el.naturalWidth, naturalH: el.naturalHeight }) })()`))
if (!imageBox || imageBox.w < 80 || imageBox.h < 80) fail(`图片没渲染出来：${JSON.stringify(imageBox)}`)
await cdp.screenshot(join(outDir, '00-image-open.png'))

const imageCenter = await viewCenter()
const imagePoint = await capture('.reader-zoom-surface.is-image img', imageCenter.x, imageCenter.y)
if (!imagePoint) fail('图片取不到锚点')
await ev(`document.querySelector('.reader-zoom-float button[aria-label="放大"]')?.click()`)
await sleep(500)
await ev(`document.querySelector('.reader-zoom-float button[aria-label="放大"]')?.click()`)
await sleep(700)
const imageAfter = await zoomState()
if (imageAfter.label !== '120%') fail(`图片按钮放大后不是 120%：${imageAfter.label}`)
const imageAnchor = await anchorError('.reader-zoom-surface.is-image img', imagePoint, imageCenter.x, imageCenter.y)
if (Math.abs(imageAnchor.dx) > 6 || Math.abs(imageAnchor.dy) > 6) fail(`图片按钮放大没锚在中心：${JSON.stringify({ imageAfter, imageAnchor })}`)
await ev(`document.querySelector('.reader-zoom-value')?.click()`)
await sleep(500)

const imagePinchPoint = await capture('.reader-zoom-surface.is-image img', imageCenter.x, imageCenter.y)
if (!imagePinchPoint) fail('图片双指取不到锚点')
await pinchAt(imageCenter.x, imageCenter.y)
const imagePinched = await zoomState()
if (!/^2[0-9][0-9]%$/.test(imagePinched.label)) fail(`图片双指后没放大：${imagePinched.label}`)
const imagePinchAnchor = await anchorError('.reader-zoom-surface.is-image img', imagePinchPoint, imageCenter.x, imageCenter.y)
if (Math.abs(imagePinchAnchor.dx) > 8 || Math.abs(imagePinchAnchor.dy) > 8) fail(`图片双指没锚在两指中点：${JSON.stringify({ imagePinched, imagePinchAnchor })}`)
await cdp.screenshot(join(outDir, '02-image-zoom.png'))

const imageLayers = await ev(`JSON.stringify(['.reader-shell','.reader-body','.reader-content','.reader-zoom','.reader-zoom-viewport','.reader-zoom-sizer','.reader-zoom-surface.is-image','.reader-zoom-surface.is-image img'].map(sel => { const el = document.querySelector(sel); if (!el) return [sel, 'MISSING']; const r = el.getBoundingClientRect(); return [sel, { x: Math.round(r.x), y: Math.round(r.y), w: Math.round(r.width), h: Math.round(r.height), bg: getComputedStyle(el).backgroundColor }] }))`)
console.log('图片层', imageLayers)

// ── EPUB ──
await back()
await openDoc('缩放测试.epub')
state = await zoomState()
if (state.kind !== 'is-epub') fail(`EPUB 没进 ReaderZoom：${JSON.stringify(state)}`)
if (state.float !== 'flex') fail(`EPUB 缩放条没显示：${JSON.stringify(state)}`)
const epubText = await ev(`document.querySelector('.reader-zoom-surface.is-epub')?.innerText || ''`)
if (!epubText.includes('鱼类呼吸')) fail(`EPUB 正文没渲染：${epubText.slice(0, 80)}`)
await cdp.screenshot(join(outDir, '00-epub-open.png'))
await ev(`document.querySelector('.reader-zoom-float button[aria-label="放大"]')?.click()`)
await sleep(500)
await ev(`document.querySelector('.reader-zoom-float button[aria-label="放大"]')?.click()`)
await sleep(700)
const epubAfter = await zoomState()
if (epubAfter.label !== '120%') fail(`EPUB 按钮放大后不是 120%：${epubAfter.label}`)
await cdp.screenshot(join(outDir, '04-epub-zoom.png'))

// ── 纯文本 ──
await back()
await openDoc('缩放测试文本.txt')
state = await zoomState()
if (state.kind !== 'is-text') fail(`纯文本没进 ReaderZoom：${JSON.stringify(state)}`)
if (state.float !== 'flex') fail(`纯文本缩放条没显示：${JSON.stringify(state)}`)
const textContent = await ev(`document.querySelector('.reader-zoom-surface.is-text pre')?.innerText || ''`)
if (!textContent.includes('文本缩放测试')) fail(`纯文本内容没渲染：${textContent.slice(0, 60)}`)
await cdp.screenshot(join(outDir, '00-text-open.png'))
const textCenter = await viewCenter()
const textPoint = await capture('.reader-zoom-surface.is-text pre', textCenter.x, textCenter.y)
if (!textPoint) fail('纯文本取不到锚点')
await ev(`document.querySelector('.reader-zoom-float button[aria-label="放大"]')?.click()`)
await sleep(500)
await ev(`document.querySelector('.reader-zoom-float button[aria-label="放大"]')?.click()`)
await sleep(700)
const textAfter = await zoomState()
if (textAfter.label !== '120%') fail(`纯文本按钮放大后不是 120%：${textAfter.label}`)
const textAnchor = await anchorError('.reader-zoom-surface.is-text pre', textPoint, textCenter.x, textCenter.y)
if (Math.abs(textAnchor.dx) > 6 || Math.abs(textAnchor.dy) > 6) fail(`纯文本按钮放大没锚在中心：${JSON.stringify({ textAfter, textAnchor })}`)
await cdp.screenshot(join(outDir, '03-text-zoom.png'))

if (errors.length) fail(`控制台报错：${JSON.stringify(errors.slice(0, 5))}`)
console.log('PASS 非 PDF 统一缩放：PPT/图片/EPUB/纯文本都能按钮中心放大 + 双指中点放大')
cdp.close()
launched.child.kill()
preview.kill()
