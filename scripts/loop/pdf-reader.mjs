#!/usr/bin/env node
/**
 * PDF 阅读器门禁：双页 / 连续滚动 / 阅读进度 / 键盘翻页，以前都是「有按钮没实现」，现在必须真的动。
 *
 * 用真 Chrome 导入一本 12 页的 PDF，逐项判定：
 *   1. 单页模式：只渲染 1 页，页码 1 / 12，缩略图 12 个
 *   2. 连续滚动：12 个页面槽都在；滚到底后第 12 页真的渲染出来、页码跟着变到 12；离屏页面被卸掉（canvas 数 < 12）
 *   3. 双页：一屏两页，点「下一页」翻到 3-4
 *   4. 阅读进度：滚到第 7 页 → 返回 → 再打开，停在第一页且不自动滚动，上次进度仍保留
 *   5. 键盘：空格在页面正文上翻页；焦点在笔记文本框里时敲空格不翻页
 *   6. 全程控制台 0 错误
 *
 * 用法：node scripts/loop/pdf-reader.mjs   （需要先 npm run build）
 */
import { spawn, execFileSync } from 'node:child_process'
import { mkdirSync, writeFileSync } from 'node:fs'
import { join, relative } from 'node:path'
import { launchChrome, waitForPage, connectCdp } from './cdp.mjs'

const ROOT = process.cwd()
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms))

/** 手搓一本 N 页的 PDF：每页一个大边框 + 页码文字，pdf.js 能正常渲染 */
function makePdf(pages = 12) {
  const objects = []
  const pageIds = []
  const add = body => { objects.push(body); return objects.length } // 1-based
  const catalog = add('')
  const pagesId = add('')
  const fontId = add('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>')
  for (let index = 1; index <= pages; index += 1) {
    const stream = `BT /F1 64 Tf 90 700 Td (PAGE ${index} / ${pages}) Tj ET\n0 0 0 RG 6 w 40 40 m 40 800 l 555 800 l 555 40 l h S\nBT /F1 22 Tf 90 60 Td (ZILIAOKU reader gate) Tj ET\n`
    const contentId = add(`<< /Length ${Buffer.byteLength(stream)} >>\nstream\n${stream}endstream`)
    pageIds.push(add(`<< /Type /Page /Parent ${pagesId} 0 R /MediaBox [0 0 595 842] /Resources << /Font << /F1 ${fontId} 0 R >> >> /Contents ${contentId} 0 R >>`))
  }
  objects[catalog - 1] = `<< /Type /Catalog /Pages ${pagesId} 0 R >>`
  objects[pagesId - 1] = `<< /Type /Pages /Kids [${pageIds.map(id => `${id} 0 R`).join(' ')}] /Count ${pages} >>`
  let pdf = '%PDF-1.4\n'
  const offsets = []
  objects.forEach((body, index) => { offsets.push(Buffer.byteLength(pdf)); pdf += `${index + 1} 0 obj\n${body}\nendobj\n` })
  const xref = Buffer.byteLength(pdf)
  pdf += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n${offsets.map(offset => `${String(offset).padStart(10, '0')} 00000 n \n`).join('')}trailer\n<< /Size ${objects.length + 1} /Root ${catalog} 0 R >>\nstartxref\n${xref}\n%%EOF\n`
  return Buffer.from(pdf, 'latin1')
}

function killTree(child) {
  if (!child) return
  try {
    if (process.platform === 'win32' && child.pid) execFileSync('taskkill', ['/pid', String(child.pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true })
    else child.kill('SIGKILL')
  } catch { /* 已退 */ }
}

async function waitHttp(url, timeout = 30000) {
  const deadline = Date.now() + timeout
  while (Date.now() < deadline) {
    try { const response = await fetch(url); if (response.ok) return true } catch { /* 还没起 */ }
    await sleep(300)
  }
  throw new Error(`预览服务 ${url} 未就绪`)
}

async function waitUntil(probe, { timeout = 15000, interval = 250, label = '条件' } = {}) {
  const deadline = Date.now() + timeout
  let last
  while (Date.now() < deadline) {
    try { last = await probe(); if (last) return last } catch (error) { last = error }
    await sleep(interval)
  }
  throw new Error(`等待「${label}」超时（${timeout}ms）：${last instanceof Error ? last.message : JSON.stringify(last)}`)
}

export async function pdfReaderGate(ctx = {}) {
  const outDir = ctx.outDir || join(ROOT, 'output', 'pdf-reader')
  mkdirSync(outDir, { recursive: true })
  const chromePath = ctx.config?.env?.CHROME || 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe'
  const previewPort = 4199
  const chromePort = 9347
  const checks = []
  const metrics = {}
  const add = (name, ok, detail) => { checks.push({ name, ok: Boolean(ok), detail }); process.stdout.write(`${ok ? '✓' : '✗'} ${name}：${detail}\n`) }
  const consoleErrors = []
  const preview = spawn('npx', ['vite', 'preview', '--host', '127.0.0.1', '--port', String(previewPort), '--strictPort'], { cwd: ROOT, shell: true, stdio: 'ignore' })
  let chrome = null
  let cdp = null
  const currentPage = () => cdp.evaluate(`Number(document.querySelector('.pdf-page-nav input')?.value || 0)`)
  const clickTab = label => cdp.evaluate(`(() => { const b = [...document.querySelectorAll('.pdf-mode-switch button')].find(x => x.textContent.trim() === ${JSON.stringify(label)}); if (b) b.click(); return Boolean(b) })()`)
  const clickText = text => cdp.evaluate(`(() => { const b = [...document.querySelectorAll('button')].find(x => x.textContent.trim() === ${JSON.stringify(text)} || x.getAttribute('aria-label') === ${JSON.stringify(text)}); if (b) b.click(); return Boolean(b) })()`)
  // 用 CDP 鼠标事件凑一次真实横滑（touch 不可用；mousedown/move/up 会合成 pointer 事件）
  const swipeStage = async (dx, dy = 0) => {
    const box = await cdp.evaluate(`(() => { const r = document.querySelector('.pdf-stage')?.getBoundingClientRect(); return r ? { x: r.left + r.width / 2, y: r.top + r.height / 2 } : null })()`)
    if (!box) throw new Error('找不到 .pdf-stage')
    await cdp.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: box.x, y: box.y, button: 'left', buttons: 1, clickCount: 1 })
    for (let step = 1; step <= 6; step += 1) {
      await cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: box.x + (dx * step) / 6, y: box.y + (dy * step) / 6, button: 'left', buttons: 1 })
      await sleep(16)
    }
    await cdp.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: box.x + dx, y: box.y + dy, button: 'left', buttons: 0, clickCount: 1 })
  }
  // 真触摸：CDP 的 touch 事件走 WebView 同一条 pointer/touch 路径，能抓到 mouse 测不出的 touch-action 吞手势
  const touchSwipeStage = async (dx, dy = 0) => {
    const box = await cdp.evaluate(`(() => { const r = document.querySelector('.pdf-stage')?.getBoundingClientRect(); return r ? { x: r.left + r.width / 2, y: r.top + r.height / 2 } : null })()`)
    if (!box) throw new Error('找不到 .pdf-stage')
    const point = (x, y) => ({ x, y, id: 1, radiusX: 12, radiusY: 12, force: 1 })
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [point(box.x, box.y)] })
    for (let step = 1; step <= 6; step += 1) {
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [point(box.x + (dx * step) / 6, box.y + (dy * step) / 6)] })
      await sleep(16)
    }
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
  }
  try {
    await waitHttp(`http://127.0.0.1:${previewPort}/`)
    const launched = launchChrome({ chromePath, port: chromePort, url: `http://127.0.0.1:${previewPort}/`, width: 1280, height: 800 })
    chrome = launched.child
    const page = await waitForPage(chromePort, { timeout: 20000 })
    cdp = await connectCdp(page.webSocketDebuggerUrl)
    await cdp.send('Runtime.enable')
    await cdp.send('Page.enable')
    cdp.on('Runtime.consoleAPICalled', params => { if (params.type === 'error') consoleErrors.push((params.args || []).map(arg => arg.value ?? arg.description ?? '').join(' ').slice(0, 200)) })
    cdp.on('Runtime.exceptionThrown', params => consoleErrors.push(`${params.exceptionDetails?.text || ''} ${params.exceptionDetails?.exception?.description || ''}`.slice(0, 200)))
    await waitUntil(() => cdp.evaluate(`Boolean(document.querySelector('input[type=file]'))`), { timeout: 20000, label: '应用挂载' })
    await sleep(600)
    await clickText('知道了')
    await sleep(300)

    // 导入 12 页 PDF
    const pdf = makePdf(12)
    writeFileSync(join(outDir, 'reader-12p.pdf'), pdf)
    const injected = await cdp.evaluate(`(() => {
      const input = document.querySelector('input[type=file]')
      if (!input) return 'NO_INPUT'
      const binary = atob(${JSON.stringify(pdf.toString('base64'))})
      const bytes = new Uint8Array(binary.length)
      for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i)
      const transfer = new DataTransfer()
      transfer.items.add(new File([bytes], '门禁-12页.pdf', { type: 'application/pdf' }))
      input.files = transfer.files
      input.dispatchEvent(new Event('change', { bubbles: true }))
      return transfer.files.length
    })()`)
    if (injected !== 1) throw new Error(`导入入口不可用（${injected}）`)
    // 1.0 的导入前授权确认：自动化同样要点这一下，不能绕过
    const confirmed = await cdp.evaluate(`(async () => {
      for (let i = 0; i < 60; i += 1) {
        const button = [...document.querySelectorAll('.import-confirm-modal button')].find(item => item.textContent.includes('确认导入'))
        if (button) { button.click(); return 'CONFIRMED' }
        await new Promise(resolve => setTimeout(resolve, 100))
      }
      return 'NO_MODAL'
    })()`)
    if (confirmed === 'NO_MODAL') throw new Error('导入确认弹窗没出现')
    await waitUntil(() => cdp.evaluate(`[...document.querySelectorAll('.document-tile b')].some(item => item.getAttribute('title') === '门禁-12页.pdf')`), { timeout: 15000, label: 'PDF 出现在书架' })
    await cdp.evaluate(`[...document.querySelectorAll('.document-tile')].find(item => item.querySelector('b')?.getAttribute('title') === '门禁-12页.pdf').click()`)
    // 阅读器默认进「连续滚动」，先切回单页再验单页模式
    await clickTab('单页')
    const ready = await waitUntil(() => cdp.evaluate(`(() => { const c = document.querySelector('.pdf-stage canvas'); return c && c.width > 0 && !document.querySelector('.pdf-loading') ? { canvases: document.querySelectorAll('.pdf-stage canvas').length, page: Number(document.querySelector('.pdf-page-nav input')?.value || 0), total: document.querySelector('.pdf-page-total')?.textContent.trim(), thumbs: document.querySelectorAll('.pdf-thumb').length, active: document.querySelector('.pdf-thumb.active span')?.textContent } : null })()`), { timeout: 20000, label: 'PDF 单页渲染' })
    metrics.single = ready
    add('单页模式', ready.canvases === 1 && ready.page === 1 && ready.total === '12', `渲染 ${ready.canvases} 页，页码输入 ${ready.page}，总数 ${ready.total}，缩略图 ${ready.thumbs} 个（当前高亮 ${ready.active}）`)
    await cdp.screenshot(join(outDir, 'pdf-single.png'))

    // 连续滚动
    await clickTab('连续滚动')
    const slots = await waitUntil(async () => {
      const state = await cdp.evaluate(`({ slots: document.querySelectorAll('.pdf-scroll-page').length, canvases: document.querySelectorAll('.pdf-scroll-page canvas').length, placeholders: document.querySelectorAll('.pdf-page-placeholder').length })`)
      return state.slots === 12 && state.canvases >= 1 ? state : null
    }, { timeout: 20000, label: '连续滚动布局' })
    metrics.scroll = { ...slots }
    add('连续滚动布局', slots.slots === 12 && slots.canvases < 12 && slots.placeholders >= 1, `12 个页面槽，视口附近渲染 ${slots.canvases} 页，其余 ${slots.placeholders} 页占位（离屏卸载，不攒内存）`)
    await cdp.evaluate(`(() => { const stage = document.querySelector('.pdf-stage'); stage.scrollTop = stage.scrollHeight; return true })()`)
    const bottom = await waitUntil(async () => {
      const state = await cdp.evaluate(`(() => { const last = document.querySelector('.pdf-scroll-page[data-page="12"] canvas'); return { last: Boolean(last), page: Number(document.querySelector('.pdf-page-nav input')?.value || 0), canvases: document.querySelectorAll('.pdf-scroll-page canvas').length, active: document.querySelector('.pdf-thumb.active span')?.textContent } })()`)
      return state.last && state.page === 12 ? state : null
    }, { timeout: 20000, label: '滚到底渲染第 12 页' })
    metrics.scrollBottom = bottom
    add('滚动同步页码', bottom.page === 12 && bottom.active === '12', `滚到底：第 12 页已渲染，页码 ${bottom.page}，缩略图高亮 ${bottom.active}，当前渲染 ${bottom.canvases} 页`)
    await cdp.screenshot(join(outDir, 'pdf-scroll-bottom.png'))

    // 滚到第 7 页，记下进度后返回再打开
    await cdp.evaluate(`document.querySelector('.pdf-scroll-page[data-page="7"]').scrollIntoView({ block: 'start' })`)
    await waitUntil(async () => (await currentPage()) === 7, { timeout: 10000, label: '页码变到 7' })
    await sleep(400)
    await clickText('返回')
    await sleep(800)
    await cdp.evaluate(`[...document.querySelectorAll('.document-tile')].find(item => item.querySelector('b')?.getAttribute('title') === '门禁-12页.pdf').click()`)
    const restored = await waitUntil(async () => {
      const state = await cdp.evaluate(`(() => {
        const stage = document.querySelector('.pdf-stage')
        const reading = Object.keys(localStorage).find(key => key.startsWith('ziliaoku-reader-progress:'))
        const saved = reading ? JSON.parse(localStorage.getItem(reading) || '{}') : {}
        return { mode: document.querySelector('.pdf-reader')?.className || '', page: Number(document.querySelector('.pdf-page-nav input')?.value || 0), scrollTop: Math.round(stage?.scrollTop || 0), savedPage: Number(saved.page || 0) }
      })()`)
      return state.page === 1 && state.scrollTop === 0 ? state : null
    }, { timeout: 20000, label: '重新打开停在第一页' })
    metrics.restored = restored
    add('打开不自动跳页', restored.page === 1 && restored.scrollTop === 0 && restored.savedPage === 7, `重新打开：页码 ${restored.page}、滚动 ${restored.scrollTop}px，上次进度仍记在第 ${restored.savedPage} 页`)

    // 双页
    await clickTab('双页')
    const spread = await waitUntil(async () => {
      const state = await cdp.evaluate(`({ pages: document.querySelector('.pdf-spread')?.dataset.pages || '', canvases: document.querySelectorAll('.pdf-spread canvas').length, page: Number(document.querySelector('.pdf-page-nav input')?.value || 0) })`)
      return state.pages && state.canvases >= 1 ? state : null
    }, { timeout: 20000, label: '双页布局' }).catch(async error => {
      const state = await cdp.evaluate(`({ mode: document.querySelector('.pdf-reader')?.className || '', active: document.querySelector('.pdf-mode-switch button.active')?.textContent || '', pdf: Boolean(document.querySelector('.pdf-stage canvas')), box: document.querySelector('.pdf-spread')?.getBoundingClientRect().width || 0, page: Number(document.querySelector('.pdf-page-nav input')?.value || 0), spreads: document.querySelectorAll('.pdf-spread').length })`)
      throw new Error(`${error.message}；现场 ${JSON.stringify(state)}`)
    })
    await clickText('下一页')
    const spreadNext = await waitUntil(async () => {
      const state = await cdp.evaluate(`({ pages: document.querySelector('.pdf-spread')?.dataset.pages || '', canvases: document.querySelectorAll('.pdf-spread canvas').length, active: [...document.querySelectorAll('.pdf-thumb.active span')].map(item => item.textContent).join(',') })`)
      return state.canvases === 2 && state.pages !== spread.pages ? state : null
    }, { timeout: 20000, label: '双页翻页' })
    metrics.spread = { ...spread, ...spreadNext }
    add('双页模式', spread.canvases >= 1 && spreadNext.canvases === 2, `封面 ${spread.pages}（${spread.canvases} 页），点「下一页」→ ${spreadNext.pages}（2 页），缩略图高亮 ${spreadNext.active}`)
    await cdp.screenshot(join(outDir, 'pdf-double.png'))

    // 双页左右滑：先平移、顶到边缘再翻屏。手机上「一横滑就翻页」是 2026-12 用户报的，
    // 不能再用「左滑必须立刻换页」的老断言，否则修好的平移会被判成失败。
    const swipeBackTo = await cdp.evaluate(`document.querySelector('.pdf-spread')?.dataset.pages || ''`)
    const beforePan = await cdp.evaluate(`(() => { const s = document.querySelector('.pdf-stage'); return { left: Math.round(s.scrollLeft), width: s.scrollWidth, client: s.clientWidth } })()`)
    await swipeStage(-320)
    const panned = await cdp.evaluate(`(() => { const s = document.querySelector('.pdf-stage'); return { pages: document.querySelector('.pdf-spread')?.dataset.pages || '', left: Math.round(s.scrollLeft) } })()`)
    add('双页横滑先平移', beforePan.width > beforePan.client + 8 ? panned.pages === swipeBackTo && panned.left > beforePan.left : panned.pages !== swipeBackTo, `横滑前 ${beforePan.left}px → 后 ${panned.left}px，页组 ${swipeBackTo} → ${panned.pages}`)
    await cdp.evaluate(`(() => { const s = document.querySelector('.pdf-stage'); s.scrollLeft = s.scrollWidth; return true })()`)
    await swipeStage(-320)
    const spreadSwipe = await waitUntil(async () => {
      const state = await cdp.evaluate(`({ pages: document.querySelector('.pdf-spread')?.dataset.pages || '', canvases: document.querySelectorAll('.pdf-spread canvas').length })`)
      return state.canvases === 2 && state.pages && state.pages !== swipeBackTo ? state : null
    }, { timeout: 12000, label: '双页滑动翻页' }).catch(error => ({ error }))
    add('双页滑动翻页', !spreadSwipe.error, spreadSwipe.error ? `到右边缘左滑没换屏：${spreadSwipe.error.message.slice(0, 120)}` : `左滑 ${swipeBackTo} → ${spreadSwipe.pages}`)
    await cdp.evaluate(`(() => { const s = document.querySelector('.pdf-stage'); s.scrollLeft = 0; return true })()`)
    await swipeStage(320)
    const spreadBack = await waitUntil(async () => {
      const pages = await cdp.evaluate(`document.querySelector('.pdf-spread')?.dataset.pages || ''`)
      return pages && pages === swipeBackTo ? pages : null
    }, { timeout: 12000, label: '双页右滑回退' }).catch(error => ({ error }))
    add('双页右滑回退', !spreadBack.error, spreadBack.error ? `左边缘右滑没回去：${spreadBack.error.message.slice(0, 120)}` : `右滑回到 ${swipeBackTo}`)

    // 键盘：正文上空格翻页；文本框里空格不翻页
    await clickTab('单页')
    await waitUntil(async () => (await cdp.evaluate(`document.querySelectorAll('.pdf-stage canvas').length`)) === 1, { timeout: 15000, label: '回到单页' })
    await cdp.evaluate(`document.activeElement?.blur?.()`)
    const before = await currentPage()
    await cdp.send('Input.dispatchKeyEvent', { type: 'keyDown', key: ' ', code: 'Space', windowsVirtualKeyCode: 32 })
    await cdp.send('Input.dispatchKeyEvent', { type: 'keyUp', key: ' ', code: 'Space', windowsVirtualKeyCode: 32 })
    await sleep(600)
    const afterSpace = await currentPage()
    add('空格翻页', afterSpace === before + 1, `页面正文上按空格：${before} → ${afterSpace}`)
    // 焦点在文本框里时空格必须是空格（以前在笔记里敲空格会翻页）。
    // 阅读页自己没有常驻文本框（写笔记会先关掉阅读页），所以临时塞一个 textarea 到页面里模拟。
    await cdp.evaluate(`(() => { const ta = document.createElement('textarea'); ta.id = 'gate-typing'; ta.style.cssText = 'position:fixed;left:8px;top:8px;width:200px;height:40px;z-index:9999'; document.body.append(ta); ta.focus(); return true })()`)
    const beforeTyping = await currentPage()
    await cdp.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'a', code: 'KeyA', windowsVirtualKeyCode: 65, text: 'a' })
    await cdp.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'a', code: 'KeyA', windowsVirtualKeyCode: 65 })
    await cdp.send('Input.dispatchKeyEvent', { type: 'keyDown', key: ' ', code: 'Space', windowsVirtualKeyCode: 32, text: ' ' })
    await cdp.send('Input.dispatchKeyEvent', { type: 'keyUp', key: ' ', code: 'Space', windowsVirtualKeyCode: 32 })
    await sleep(500)
    const typed = await cdp.evaluate(`document.querySelector('#gate-typing').value`)
    const afterTyping = await currentPage()
    await cdp.evaluate(`document.querySelector('#gate-typing')?.remove()`)
    add('文本框里空格不翻页', typed === 'a ' && afterTyping === beforeTyping, `文本框输入「${typed}」，页码 ${beforeTyping} → ${afterTyping}`)

    // 真触摸横滑：手机上报的「单页/双页左滑右滑翻不动」必须在这里能复现并守住
    await cdp.send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 1, mobile: true })
    await cdp.send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 1 })
    await sleep(800)
    const touchSingleBefore = await currentPage()
    await touchSwipeStage(-240)
    const touchSingleAfter = await waitUntil(async () => { const value = await currentPage(); return value === touchSingleBefore + 1 ? value : null }, { timeout: 8000, label: '单页触摸左滑' }).catch(error => ({ error }))
    add('单页触摸左滑', !touchSingleAfter.error, touchSingleAfter.error ? `没翻页：${touchSingleAfter.error.message.slice(0, 120)}` : `${touchSingleBefore} → ${touchSingleAfter}`)
    await touchSwipeStage(240)
    const touchSingleBack = await waitUntil(async () => { const value = await currentPage(); return value === touchSingleBefore ? value : null }, { timeout: 8000, label: '单页触摸右滑' }).catch(error => ({ error }))
    add('单页触摸右滑', !touchSingleBack.error, touchSingleBack.error ? `没翻回去：${touchSingleBack.error.message.slice(0, 120)}` : `回到 ${touchSingleBack}`)

    await clickTab('双页')
    const touchSpread = await waitUntil(async () => {
      const value = await cdp.evaluate(`document.querySelector('.pdf-spread')?.dataset.pages || ''`)
      const first = Number(value.split(',')[0] || 0)
      return value && first % 2 === 1 ? value : null
    }, { timeout: 12000, label: '触摸测试双页布局' })
    await sleep(300)
    await touchSwipeStage(-240)
    const touchPan = await cdp.evaluate(`(() => { const s = document.querySelector('.pdf-stage'); return { pages: document.querySelector('.pdf-spread')?.dataset.pages || '', left: Math.round(s.scrollLeft) } })()`)
    add('双页触摸先平移', touchPan.pages === touchSpread && touchPan.left > 0, `左滑后页组 ${touchSpread} → ${touchPan.pages}，scrollLeft=${touchPan.left}px`)
    await cdp.evaluate(`(() => { const s = document.querySelector('.pdf-stage'); s.scrollLeft = s.scrollWidth; return true })()`)
    await touchSwipeStage(-240)
    const touchSpreadNext = await waitUntil(async () => {
      const value = await cdp.evaluate(`document.querySelector('.pdf-spread')?.dataset.pages || ''`)
      return value && value !== touchSpread ? value : null
    }, { timeout: 8000, label: '双页触摸左滑' }).catch(error => ({ error }))
    add('双页触摸左滑', !touchSpreadNext.error, touchSpreadNext.error ? `到右边缘没换屏：${touchSpreadNext.error.message.slice(0, 120)}` : `${touchSpread} → ${touchSpreadNext}`)
    await cdp.evaluate(`(() => { const s = document.querySelector('.pdf-stage'); s.scrollLeft = 0; return true })()`)
    await touchSwipeStage(240)
    const touchSpreadBack = await waitUntil(async () => {
      const value = await cdp.evaluate(`document.querySelector('.pdf-spread')?.dataset.pages || ''`)
      return value === touchSpread ? value : null
    }, { timeout: 8000, label: '双页触摸右滑' }).catch(error => ({ error }))
    add('双页触摸右滑', !touchSpreadBack.error, touchSpreadBack.error ? `左边缘没翻回去：${touchSpreadBack.error.message.slice(0, 120)}` : `回到 ${touchSpread}`)
    await cdp.screenshot(join(outDir, 'pdf-touch-mobile.png'))

    add('控制台', consoleErrors.length === 0, consoleErrors.length ? consoleErrors.slice(0, 3).join('；') : '0 错误')
  } catch (error) {
    add('流程异常', false, error.message)
    if (cdp) { try { await cdp.screenshot(join(outDir, 'pdf-failure.png')) } catch { /* 截不到就算了 */ } }
  } finally {
    cdp?.close()
    killTree(chrome)
    killTree(preview)
  }
  const failed = checks.filter(check => !check.ok)
  return {
    status: failed.length ? 'fail' : 'pass',
    detail: `${checks.filter(check => check.ok).length}/${checks.length} 项通过${failed.length ? `，未过：${failed.map(check => `${check.name}（${check.detail}）`).join('；')}` : ''}`,
    metrics: { ...metrics, checks },
    artifacts: ['pdf-single.png', 'pdf-scroll-bottom.png', 'pdf-double.png', 'pdf-touch-mobile.png'].filter(file => !failed.length || file !== 'pdf-double.png').map(file => relative(ROOT, join(outDir, file))),
  }
}

if (process.argv[1] && /pdf-reader\.mjs$/.test(process.argv[1])) {
  pdfReaderGate().then(result => {
    console.log(`\n${result.status.toUpperCase()}  ${result.detail}`)
    writeFileSync(join(ROOT, 'output', 'pdf-reader', 'pdf-reader.json'), JSON.stringify(result, null, 2), 'utf8')
    process.exit(result.status === 'fail' ? 1 : 0)
  }).catch(error => { console.error(error); process.exit(2) })
}
