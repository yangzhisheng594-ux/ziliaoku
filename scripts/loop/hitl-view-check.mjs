/**
 * HITL 视图回归：PDF / Word / PPT 在 50–400% 各档缩放下，逐项截图 + 量尺寸 + 断言，
 * 生成可人工勾选的报告；人没确认之前，脚本不算通过。
 *
 * 用法：
 *   node scripts/loop/hitl-view-check.mjs                 跑一轮，起本地报告服务并等人工确认
 *   node scripts/loop/hitl-view-check.mjs --no-wait       只跑自动断言，不等人（CI/本机自检）
 *   node scripts/loop/hitl-view-check.mjs --watch         常驻：src 改动后自动重跑，报告覆盖更新
 *   node scripts/loop/hitl-view-check.mjs --no-open       不自动打开浏览器
 *
 * 人工环节：报告页每项都能标「通过 / 不通过」，点「保存人工结论」写回 verdict.json。
 * 自动断言 + 人工确认都过，退出码才是 0。
 */
import { spawn } from 'node:child_process'
import { createServer } from 'node:http'
import { existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs'
import { extname, join, resolve } from 'node:path'
import { launchChrome, waitForPage, connectCdp } from './cdp.mjs'

const ROOT = process.cwd()
const OUT = join(ROOT, 'output', 'hitl-view')
const SHOTS = join(OUT, 'shots')
const PORT = 4241
const PREVIEW_PORT = 4242
const CHROME_PORT = 9392
const CHROME = 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe'
const sleep = ms => new Promise(r => setTimeout(r, ms))
const args = new Set(process.argv.slice(2))
const WATCH = args.has('--watch')
const NO_WAIT = args.has('--no-wait')
const PDF_ONLY = args.has('--pdf-only')
const NO_OPEN = args.has('--no-open')

/* ---------------- 测试用的 PDF（5 页 A4，每页都有字） ---------------- */
function makePdf(pages = 5) {
  const objects = []
  const pageIds = []
  const add = body => { objects.push(body); return objects.length }
  const catalog = add('')
  const pagesId = add('')
  const fontId = add('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>')
  for (let index = 1; index <= pages; index += 1) {
    const lines = Array.from({ length: 34 }, (_, i) => `BT /F1 11 Tf 48 ${800 - i * 22} Td (PAGE ${index}  LINE ${i + 1}  --- 视图回归---) Tj ET`).join('\n')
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
  offsets.forEach(o => { pdf += `${String(o).padStart(10, '0')} 00000 n \n` })
  pdf += `trailer\n<< /Size ${objects.length + 1} /Root ${catalog} 0 R >>\nstartxref\n${xref}\n%%EOF\n`
  return Buffer.from(pdf, 'latin1')
}

/* ---------------- 页面探针 ---------------- */
const PROBE = `JSON.stringify((() => {
  const vp = { l: 0, t: 0, r: innerWidth, b: innerHeight }
  const box = el => { const r = el.getBoundingClientRect(); return { x: Math.round(r.x), y: Math.round(r.y), w: Math.round(r.width), h: Math.round(r.height) } }
  const overlap = r => {
    const iw = Math.max(0, Math.min(r.right, vp.r) - Math.max(r.left, vp.l))
    const ih = Math.max(0, Math.min(r.bottom, vp.b) - Math.max(r.top, vp.t))
    return iw * ih
  }
  const visible = r => r.width > 0 && r.height > 0 ? +(overlap(r) / (r.width * r.height)).toFixed(3) : 0
  const stage = document.querySelector('.pdf-stage') || document.querySelector('.reader-zoom-viewport')
  const reader = document.querySelector('.pdf-reader') || document.querySelector('.reader-zoom')
  // 只认「用户此刻看到的那一页」：连续滚动里第一页往往早就滚出屏幕，用它判断会误报白屏
  let nodes = []
  if (document.querySelector('.pdf-reader')) {
    nodes = [...document.querySelectorAll('.pdf-spread .pdf-page-wrap, .pdf-page-wrap, .pdf-scroll-page')]
  } else {
    // 优先单页/单张幻灯片；整篇文档容器（.ofv-docx-document）高度是全部页之和，
    // 拿它当「一页」会把正常的 100% 误判成「不在主视野」
    const pages = [...document.querySelectorAll('.ofv-docx-page-frame')]
    const slides = [...document.querySelectorAll('.ofv-pptx-viewer > div[data-slide-index]')]
    const sheets = [...document.querySelectorAll('.ofv-sheet')]
    nodes = pages.length ? pages : slides.length ? slides : sheets.length ? sheets : [...document.querySelectorAll('.ofv-slide, .ofv-docx-document')]
  }
  const ranked = nodes.map(el => ({ el, hit: overlap(el.getBoundingClientRect()) })).sort((a, b) => b.hit - a.hit)
  const first = ranked[0]?.el || null
  const rect = first ? first.getBoundingClientRect() : null
  return {
    reader: reader ? reader.className : '',
    stage: stage ? { cw: stage.clientWidth, ch: stage.clientHeight, sw: stage.scrollWidth, sh: stage.scrollHeight, sl: stage.scrollLeft, st: stage.scrollTop } : null,
    zoomLabel: (document.querySelector('.pdf-zoom-float-value') || document.querySelector('.reader-zoom-value'))?.textContent?.trim() || '',
    count: nodes.length,
    canvases: [...document.querySelectorAll('canvas')].slice(0, 6).map(c => ({ ...box(c), bitmap: [c.width, c.height], css: c.style.width })),
    content: rect ? { tag: first.className || first.tagName, ...box(first), visible: visible(rect) } : null,
    docx: (() => {
      const q = s => document.querySelector(s)
      const wrap = q('.ofv-docx-wrapper'); const doc = q('.ofv-docx-document'); const frame = q('.ofv-docx-page-frame')
      const cs = el => el ? getComputedStyle(el) : null
      return wrap ? { wrap: { ...box(wrap), pad: cs(wrap).padding, width: cs(wrap).width }, doc: doc ? { ...box(doc), ml: cs(doc).marginLeft, cw: doc.clientWidth } : null, frame: frame ? box(frame) : null } : null
    })(),
    spread: (() => { const s = document.querySelector('.pdf-spread'); return s ? box(s) : null })(),
    surface: (() => { const s = document.querySelector('.reader-zoom-surface'); return s ? { ...box(s), transform: getComputedStyle(s).transform } : null })()
  }
})())`

/* ---------------- 自动化断言 ---------------- */
function judge(c, expect) {
  const fails = []
  const notes = []
  if (!c.stage) fails.push('没有找到阅读器舞台')
  if (!c.content) fails.push('没有渲染出页面内容（白屏）')
  else {
    // 缩到 50% 时一页 PPT 只有 ~100px 高，这是比例本身，不算「塌」；只要不是 0
    const minH = expect.zoom < 100 ? 60 : 120
    if (c.content.w < 100 || c.content.h < minH) fails.push(`内容塌了：${c.content.w}×${c.content.h}`)
    // 缩小态（<100%）按比例算；100% 必须铺满可用宽度——这正是用户说的「卡片太小」
    const minWidth = expect.zoom < 100 ? c.stage.cw * 0.38 : c.stage.cw * (expect.mode === 'double' ? 0.8 : 0.9)
    if (c.content.w < minWidth) fails.push(`内容太小：页宽 ${c.content.w}px < 舞台 ${c.stage.cw}px 的 ${Math.round(minWidth / c.stage.cw * 100)}%`)
    if (expect.zoom <= 100 && c.content.visible < 0.3) fails.push(`内容不在主视野：visible=${c.content.visible}`)
    // 双页 100% 第一页必须从左边开始。以前跨页被居中成 -133px，第一页文字整段在屏幕外，
    // 用户看到的是「左边一张白纸、右边半页字」。
    if (expect.mode === 'double' && expect.zoom === 100 && c.content.x < -4) fails.push(`双页第一页被推到屏幕左边外：x=${c.content.x}px`)
    if (c.content.w > c.stage.cw + 4 && c.stage.sw <= c.stage.cw + 4) fails.push(`横向被裁且不能平移：内容 ${c.content.w} > 舞台 ${c.stage.cw}，scrollWidth 没有变大`)
    if (c.content.h > c.stage.ch + 4 && c.stage.sh <= c.stage.ch + 4) fails.push(`纵向被裁且不能滚动：内容 ${c.content.h} > 舞台 ${c.stage.ch}`)
  }
  // 像素级白屏检测：整屏几乎没有任何墨迹就是白屏，和几何无关
  if (typeof c.ink === 'number' && c.ink < 0.004) fails.push(`整屏白屏：可见墨迹只有 ${(c.ink * 100).toFixed(2)}%`)
  if (expect.zoom !== 100) {
    const shown = parseInt(c.zoomLabel, 10)
    if (Number.isFinite(shown) && shown !== expect.zoom) fails.push(`缩放标签对不上：显示 ${c.zoomLabel}，期望 ${expect.zoom}%`)
  }
  if (c.surface && c.surface.transform && c.surface.transform !== 'none') notes.push('surface 使用 transform 缩放')
  return { ok: fails.length === 0, fails, notes }
}

/* ---------------- 打开一份资料 ---------------- */
async function openDocument(cdp, filePath, name, type) {
  const buffer = readFileSync(filePath)
  await cdp.evaluate(`(() => {
    const input = document.querySelector('input[type=file]')
    const binary = atob(${JSON.stringify(buffer.toString('base64'))})
    const bytes = new Uint8Array(binary.length)
    for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i)
    const transfer = new DataTransfer()
    transfer.items.add(new File([bytes], ${JSON.stringify(name)}, { type: ${JSON.stringify(type)} }))
    input.files = transfer.files
    input.dispatchEvent(new Event('change', { bubbles: true }))
    return true
  })()`)
  await sleep(2200)
  await cdp.evaluate(`document.querySelector('.import-confirm-modal .button-primary')?.click()`)
  // 导入是异步的：卡片出现时间随文件大小变，等不到就白测一轮
  const tileQuery = `[...document.querySelectorAll('.document-tile')].find(item => item.innerText.includes(${JSON.stringify(name.replace(/\.[^.]+$/, ''))}))`
  const tileDeadline = Date.now() + 20000
  while (Date.now() < tileDeadline) {
    if (await cdp.evaluate(`Boolean(${tileQuery})`)) break
    await sleep(300)
  }
  await cdp.evaluate(`${tileQuery}?.click()`)
  const openDeadline = Date.now() + 20000
  while (Date.now() < openDeadline) {
    if (await cdp.evaluate(`Boolean(document.querySelector('.pdf-stage, .reader-zoom-viewport'))`)) break
    await sleep(300)
  }
  await sleep(1200)
}

async function setPdfZoom(cdp, target) {
  await cdp.evaluate(`document.querySelector('.pdf-zoom-float-value')?.click()`)
  await sleep(500)
  const steps = Math.abs(target - 100) / 10
  const label = target > 100 ? '放大' : '缩小'
  for (let i = 0; i < steps; i += 1) {
    await cdp.evaluate(`document.querySelector('.pdf-zoom-float button[aria-label="${label}"]')?.click()`)
    await sleep(110)
  }
  await sleep(700)
}

async function setOfficeZoom(cdp, target) {
  await cdp.evaluate(`document.querySelector('.reader-zoom-value')?.click()`)
  await sleep(500)
  const steps = Math.abs(target - 100) / 10
  const label = target > 100 ? '放大' : '缩小'
  for (let i = 0; i < steps; i += 1) {
    await cdp.evaluate(`document.querySelector('.reader-zoom-float button[aria-label="${label}"]')?.click()`)
    await sleep(110)
  }
  await sleep(900)
}

/** 截图后在页面里解码，统计中央内容区有多少「墨迹像素」；纯白/纯底色即白屏。 */
async function measureInk(cdp) {
  const shot = await cdp.send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false })
  const b64 = JSON.stringify(shot.data)
  const raw = await cdp.evaluate(`(async () => {
    const img = new Image()
    img.src = 'data:image/png;base64,' + ${b64}
    await img.decode()
    const canvas = document.createElement('canvas')
    canvas.width = 390; canvas.height = 844
    const ctx = canvas.getContext('2d')
    ctx.drawImage(img, 0, 0, 390, 844)
    const { data } = ctx.getImageData(8, 110, 374, 620)
    let ink = 0, total = 0
    for (let i = 0; i < data.length; i += 4) {
      const r = data[i], g = data[i + 1], b = data[i + 2]
      const max = Math.max(r, g, b), min = Math.min(r, g, b)
      if (max - min > 16 || (r + g + b) / 3 < 225) ink += 1
      total += 1
    }
    return +(ink / total).toFixed(4)
  })()`)
  return Number(raw)
}

async function runRound(cdp, cases) {
  const results = []
  const modeLabel = { single: '单页', double: '双页', scroll: '连续滚动' }
  for (const item of cases) {
    try {
      if (item.mode) {
        await cdp.evaluate(`[...document.querySelectorAll('.pdf-mode-switch button')].find(b => b.textContent.trim() === ${JSON.stringify(modeLabel[item.mode])})?.click()`)
        await sleep(1200)
      }
      if (item.kind === 'pdf') await setPdfZoom(cdp, item.zoom)
      else await setOfficeZoom(cdp, item.zoom)
      // 高倍率下 pdf.js 要重画整页，多等一会儿再判白屏，避免把「还在画」当「永远白」
      if (item.kind === 'pdf' && item.zoom >= 300) await sleep(1200)
      // 放大后统一回到页面起点再截图：用户也是从第一页开始看，
      // 停在页边空白处截图会被误判成白屏
      if (item.zoom > 100) {
        await cdp.evaluate(`(() => { const s = document.querySelector('.pdf-stage, .reader-zoom-viewport'); if (s) { s.scrollLeft = 0; s.scrollTop = 0 } })()`)
        await sleep(600)
      }
      const raw = await cdp.evaluate(PROBE)
      const c = JSON.parse(raw)
      c.ink = await measureInk(cdp)
      const verdict = judge(c, item)
      const shot = join(SHOTS, `${item.id}.png`)
      await cdp.screenshot(shot)
      results.push({ ...item, metrics: c, ...verdict, shot: `shots/${item.id}.png` })
      console.log(`${verdict.ok ? 'PASS' : 'FAIL'} ${item.id} ${verdict.ok ? '' : verdict.fails.join('；')}`)
    } catch (error) {
      results.push({ ...item, ok: false, fails: [`执行失败：${error.message}`], metrics: null })
      console.log(`FAIL ${item.id} 执行失败：${error.message}`)
    }
  }
  const passCount = results.filter(r => r.ok).length
  console.log(`\n本轮自动断言：${passCount}/${results.length} 通过`)
  return { results }
}

/* ---------------- 报告 ---------------- */
const escapeHtml = s => String(s).replace(/[&<>"]/g, ch => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[ch]))

function buildReport(results, stamp) {
  const autoPass = results.filter(r => r.ok).length
  const cards = results.map((r, index) => `
  <section class="case ${r.ok ? 'ok' : 'bad'}" data-id="${escapeHtml(r.id)}">
    <header><b>${escapeHtml(r.id)}</b><span class="pill">${r.ok ? '自动通过' : '自动失败'}</span></header>
    <img src="${r.shot || ''}" alt="${escapeHtml(r.id)}" />
    <dl>
      <dt>缩放</dt><dd>${r.zoom}%${r.mode ? ` · ${escapeHtml(r.mode)}` : ''}</dd>
      <dt>内容</dt><dd>${r.metrics?.content ? `${r.metrics.content.w}×${r.metrics.content.h}px，可见 ${Math.round((r.metrics.content.visible || 0) * 100)}%` : '无'}</dd>
      <dt>舞台</dt><dd>${r.metrics?.stage ? `${r.metrics.stage.cw}×${r.metrics.stage.ch}，scroll ${r.metrics.stage.sw}×${r.metrics.stage.sh}` : '无'}</dd>
      <dt>墨迹</dt><dd>${typeof r.metrics?.ink === 'number' ? `${(r.metrics.ink * 100).toFixed(2)}%` : '未测'}</dd>
    </dl>
    ${r.fails?.length ? `<p class="fails">${r.fails.map(escapeHtml).join('<br>')}</p>` : ''}
    <div class="human">
      <label><input type="radio" name="h-${index}" value="pass" /> 人工通过</label>
      <label><input type="radio" name="h-${index}" value="fail" /> 人工不通过</label>
      <textarea placeholder="备注（可不填）" rows="2"></textarea>
    </div>
  </section>`).join('')

  return `<!doctype html><html lang="zh-CN"><meta charset="utf-8" /><title>资料哭 · 视图 HITL 回归</title>
<style>
 body{font:14px/1.6 -apple-system,"PingFang SC","Microsoft YaHei",sans-serif;background:#f4f5f7;color:#1f2328;margin:0;padding:24px}
 h1{font-size:20px;margin:0 0 6px} .sub{color:#6b7280;margin-bottom:18px}
 .bar{position:sticky;top:0;background:#fff;border:1px solid #e5e8ec;border-radius:12px;padding:10px 14px;display:flex;gap:14px;align-items:center;z-index:5}
 .grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(280px,1fr));gap:14px;margin-top:16px}
 .case{background:#fff;border:1px solid #e5e8ec;border-radius:14px;padding:12px;overflow:hidden}
 .case.bad{border-color:#e0a3a3} .case header{display:flex;justify-content:space-between;gap:8px;align-items:center}
 .pill{font-size:12px;padding:2px 8px;border-radius:999px;background:#e8f5ec;color:#2f7a46}
 .case.bad .pill{background:#fdecec;color:#a52a2a}
 img{width:100%;margin-top:8px;border:1px solid #eef0f3;border-radius:8px}
 dl{display:grid;grid-template-columns:56px 1fr;gap:2px 8px;margin:8px 0 0;font-size:12px;color:#4b5563}
 dt{color:#8b9198} dd{margin:0}
 .fails{color:#a52a2a;font-size:12px;margin:6px 0 0}
 .human{display:flex;flex-wrap:wrap;gap:10px;align-items:center;margin-top:8px;font-size:12px}
 textarea{flex:1;min-width:120px;border:1px solid #e3e6ea;border-radius:8px;padding:6px}
 button{background:#5b7462;color:#fff;border:0;border-radius:10px;padding:8px 16px;font-size:14px;cursor:pointer}
 .tip{color:#6b7280;font-size:12px}
</style>
<h1>资料哭 · 视图 HITL 回归</h1>
<div class="sub">${stamp} · 自动断言 ${autoPass}/${results.length} 通过 · 人工确认前不算通过</div>
<div class="bar"><button id="save">保存人工结论</button><span class="tip" id="state"></span></div>
<div class="grid">${cards}</div>
<script>
 const KEY = 'zlk-hitl-verdict'
 const saved = JSON.parse(localStorage.getItem(KEY) || '{}')
 document.querySelectorAll('.case').forEach((el, i) => {
   const id = el.dataset.id
   const v = saved[id]
   if (v) {
     const radio = el.querySelector('input[value="' + v.verdict + '"]')
     if (radio) radio.checked = true
     el.querySelector('textarea').value = v.note || ''
   }
 })
 document.getElementById('save').onclick = async () => {
   const verdicts = {}
   document.querySelectorAll('.case').forEach(el => {
     const id = el.dataset.id
     const picked = el.querySelector('input[type=radio]:checked')
     if (picked) verdicts[id] = { verdict: picked.value, note: el.querySelector('textarea').value.trim() }
   })
   localStorage.setItem(KEY, JSON.stringify(verdicts))
   try {
     const res = await fetch('/__verdict', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(verdicts) })
     document.getElementById('state').textContent = res.ok ? '已写回 verdict.json，可以回终端了' : '写回失败'
   } catch (e) {
     document.getElementById('state').textContent = '本地已保存，但写回服务不在线（--no-open 模式）'
   }
 }
</script></html>`
}

/* ---------------- 报告服务 + 等人工 ---------------- */
function startReportServer() {
  let resolveVerdict
  const verdictPromise = new Promise(resolve => { resolveVerdict = resolve })
  const server = createServer((req, res) => {
    if (req.method === 'POST' && req.url === '/__verdict') {
      let body = ''
      req.on('data', chunk => { body += chunk })
      req.on('end', () => {
        try {
          const data = JSON.parse(body || '{}')
          writeFileSync(join(OUT, 'verdict.json'), JSON.stringify(data, null, 2))
          res.writeHead(200, { 'content-type': 'application/json' })
          res.end('{"ok":true}')
          resolveVerdict(data)
        } catch {
          res.writeHead(400); res.end('bad json')
        }
      })
      return
    }
    const file = resolve(OUT, '.' + (req.url === '/' ? '/report.html' : req.url.split('?')[0]))
    if (!file.startsWith(OUT) || !existsSync(file)) { res.writeHead(404); res.end('not found'); return }
    const ext = extname(file)
    const type = ext === '.html' ? 'text/html; charset=utf-8' : ext === '.png' ? 'image/png' : ext === '.json' ? 'application/json' : 'text/plain; charset=utf-8'
    res.writeHead(200, { 'content-type': type })
    res.end(readFileSync(file))
  })
  return { server, verdictPromise }
}

/* ---------------- 一轮 ---------------- */
async function runOnce() {
  mkdirSync(SHOTS, { recursive: true })
  const preview = spawn('npx', ['vite', 'preview', '--host', '127.0.0.1', '--port', String(PREVIEW_PORT), '--strictPort'], { cwd: ROOT, shell: true, stdio: 'ignore' })
  let chrome = null
  let cdp = null
  try {
    const deadline = Date.now() + 30000
    while (Date.now() < deadline) {
      try { if ((await fetch(`http://127.0.0.1:${PREVIEW_PORT}/`)).ok) break } catch { /* 启动中 */ }
      await sleep(400)
    }
    chrome = launchChrome({ chromePath: CHROME, port: CHROME_PORT, url: `http://127.0.0.1:${PREVIEW_PORT}/?platform=android`, width: 390, height: 844 }).child
    const page = await waitForPage(CHROME_PORT, { timeout: 20000 })
    cdp = await connectCdp(page.webSocketDebuggerUrl)
    await cdp.send('Runtime.enable')
    await cdp.send('Page.enable')
    await cdp.send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 2, mobile: true, screenWidth: 390, screenHeight: 844 })
    await cdp.send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 5 })
    await sleep(1200)
    await cdp.evaluate(`[...document.querySelectorAll('button')].find(b => b.innerText.trim() === '知道了')?.click()`)
    await sleep(500)

    const results = []
    // PDF：三种版式 × 四档缩放
    const pdfPath = join(OUT, 'fixture-view.pdf')
    writeFileSync(pdfPath, makePdf(5))
    await openDocument(cdp, pdfPath, '视图回归PDF.pdf', 'application/pdf')
    const pdfCases = []
    for (const mode of ['single', 'double', 'scroll']) {
      for (const zoom of [50, 100, 180, 200, 400]) pdfCases.push({ id: `pdf-${mode}-${zoom}`, kind: 'pdf', mode, zoom })
    }
    const pdfRound = await runRound(cdp, pdfCases)
    results.push(...pdfRound.results)
    await cdp.evaluate(`document.querySelector('.reader-topbar button[aria-label="返回"]')?.click()`)
    await sleep(1500)

    // Word
    if (!PDF_ONLY) {
    await openDocument(cdp, join(ROOT, 'tests', 'zoom-test-multipage.docx'), '视图回归Word.docx', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document')
    const wordCases = [50, 100, 200, 300].map(zoom => ({ id: `word-${zoom}`, kind: 'office', zoom }))
    const wordRound = await runRound(cdp, wordCases)
    results.push(...wordRound.results)
    await cdp.evaluate(`document.querySelector('.reader-topbar button[aria-label="返回"]')?.click()`)
    await sleep(1500)

    // PPT
    await openDocument(cdp, join(ROOT, 'tests', 'ppt-real-169.pptx'), '视图回归PPT.pptx', 'application/vnd.openxmlformats-officedocument.presentationml.presentation')
    const pptCases = [50, 100, 200, 300].map(zoom => ({ id: `ppt-${zoom}`, kind: 'office', zoom }))
    const pptRound = await runRound(cdp, pptCases)
    results.push(...pptRound.results)
    }

    const stamp = new Date().toLocaleString('zh-CN', { hour12: false })
    const autoPass = results.filter(r => r.ok).length
    writeFileSync(join(OUT, 'report.json'), JSON.stringify({ stamp, autoPass, total: results.length, results }, null, 2))
    writeFileSync(join(OUT, 'report.html'), buildReport(results, stamp))

    console.log(`\n报告：${join(OUT, 'report.html')}`)
    console.log(`自动断言总计：${autoPass}/${results.length} 通过`)
    const autoOk = autoPass === results.length
    if (!autoOk) {
      const bad = results.filter(r => !r.ok)
      console.error(`自动断言失败 ${bad.length} 项：${bad.map(r => `${r.id}(${r.fails.join('、')})`).join('；')}`)
      return { ok: false, results, stamp }
    }

    if (NO_WAIT) return { ok: true, results, stamp, human: null }

    // 人工环节
    const { server, verdictPromise } = startReportServer()
    await new Promise(r => server.listen(PORT, '127.0.0.1', r))
    const url = `http://127.0.0.1:${PORT}/report.html`
    console.log(`请人工逐项确认（通过/不通过）：${url}`)
    if (!NO_OPEN) spawn('cmd', ['/c', 'start', '', url], { stdio: 'ignore', windowsHide: true })
    const timer = setTimeout(() => { server.close(); verdictPromise.then(() => {}) }, 10 * 60 * 1000)
    const verdicts = await Promise.race([
      verdictPromise,
      sleep(10 * 60 * 1000).then(() => null),
    ])
    clearTimeout(timer)
    server.close()
    if (!verdicts) {
      console.error('10 分钟内没有收到人工结论，按未通过处理（报告页点「保存人工结论」）')
      return { ok: false, results, stamp, human: null }
    }
    const rejected = Object.entries(verdicts).filter(([, v]) => v?.verdict === 'fail')
    const missing = results.filter(r => !verdicts[r.id])
    if (rejected.length || missing.length) {
      console.error(`人工确认未通过：${rejected.map(([id]) => id).join('、') || '无'}；未确认：${missing.map(r => r.id).join('、') || '无'}`)
      return { ok: false, results, stamp, human: verdicts }
    }
    console.log(`人工确认通过 ${Object.keys(verdicts).length} 项`)
    return { ok: true, results, stamp, human: verdicts }
  } finally {
    cdp?.close?.()
    try { chrome?.kill() } catch { /* ignore */ }
    try { preview.kill() } catch { /* ignore */ }
  }
}

/* ---------------- watch ---------------- */
async function watchLoop() {
  const watchDirs = ['src']
  const snapshot = () => watchDirs.flatMap(dir => {
    try { return readdirSync(join(ROOT, dir)).filter(f => /\.(tsx?|css)$/.test(f)).map(f => `${dir}/${f}:${statSync(join(ROOT, dir, f)).mtimeMs}`) } catch { return [] }
  }).join('|')
  let last = snapshot()
  let running = false
  console.log('watch 模式：改 src 下任意 tsx/css 后自动重跑（Ctrl+C 结束）')
  while (true) {
    await sleep(3000)
    const next = snapshot()
    if (next === last || running) { last = next; continue }
    last = next
    running = true
    console.log('\n检测到改动，重跑…')
    try { await runOnce() } catch (error) { console.error(error) }
    running = false
  }
}

if (existsSync(join(ROOT, 'dist', 'index.html')) === false) {
  console.error('dist 不存在，先跑 npx vite build 再执行本脚本')
  process.exit(1)
}

if (WATCH) await watchLoop()
else {
  const result = await runOnce()
  process.exit(result.ok ? 0 : 1)
}
