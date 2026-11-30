import { useCallback, useEffect, useRef, useState } from 'react'
import { ChevronLeft, ChevronRight, Highlighter, List, Maximize, Minus, MousePointer2, Pen, Plus, RotateCcw, Eraser } from 'lucide-react'
import * as pdfjs from 'pdfjs-dist'
import worker from 'pdfjs-dist/build/pdf.worker.min.mjs?url'
import { AnnotationLayer, AnnotationControls, type AnnotationTool } from './AnnotationLayer'
pdfjs.GlobalWorkerOptions.workerSrc = worker

type ReaderMode = 'single' | 'double' | 'scroll'
type Box = { x: number; y: number; w: number; h: number }
const FILL_KEY = 'ziliaoku-reader-fill'
const tools: { id: AnnotationTool; label: string; icon: typeof Pen }[] = [
  { id: 'select', label: '选择', icon: MousePointer2 },
  { id: 'pen', label: '画笔', icon: Pen },
  { id: 'highlight', label: '高亮', icon: Highlighter },
  { id: 'erase', label: '橡皮擦', icon: Eraser },
]

/**
 * 扫描画布像素求「真实内容包围盒」。
 * 论文/课件 PDF 常带着大片页边空白（PPT 导成 A4、扫描页留白、思维导图单页），
 * 只按纸张尺寸做适应窗口，内容就会始终很小。这里按非背景像素的 bounding box
 * 决定放大倍率，再由调用方把包围盒中心滚到舞台正中。
 */
function contentBox(source: HTMLCanvasElement): Box | null {
  const width = source.width
  const height = source.height
  if (!width || !height) return null
  const context = source.getContext('2d', { willReadFrequently: true })
  if (!context) return null
  let pixels: Uint8ClampedArray
  try { pixels = context.getImageData(0, 0, width, height).data }
  catch { return null }
  // 背景色取四角 4×4 的平均色：白底 PDF 是白色，深色主题/扫描件也能自适应
  let bgR = 0, bgG = 0, bgB = 0, samples = 0
  const corners = [[0, 0], [width - 4, 0], [0, height - 4], [width - 4, height - 4]]
  for (const [sx, sy] of corners) {
    for (let y = sy; y < Math.min(sy + 4, height); y += 1) {
      for (let x = sx; x < Math.min(sx + 4, width); x += 1) {
        const i = (y * width + x) * 4
        bgR += pixels[i]; bgG += pixels[i + 1]; bgB += pixels[i + 2]; samples += 1
      }
    }
  }
  bgR /= samples; bgG /= samples; bgB /= samples
  let minX = width, minY = height, maxX = -1, maxY = -1
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const i = (y * width + x) * 4
      if (pixels[i + 3] < 8) continue
      const diff = Math.max(Math.abs(pixels[i] - bgR), Math.abs(pixels[i + 1] - bgG), Math.abs(pixels[i + 2] - bgB))
      if (diff <= 22) continue
      if (x < minX) minX = x
      if (x > maxX) maxX = x
      if (y < minY) minY = y
      if (y > maxY) maxY = y
    }
  }
  if (maxX < 0 || maxY < 0) return null
  const pad = 0.012 // 内容外再留 1.2% 呼吸边，避免贴边
  const x0 = Math.max(0, minX / width - pad)
  const y0 = Math.max(0, minY / height - pad)
  const x1 = Math.min(1, (maxX + 1) / width + pad)
  const y1 = Math.min(1, (maxY + 1) / height + pad)
  return { x: x0, y: y0, w: x1 - x0, h: y1 - y0 }
}

export function PdfReader({ blob, documentId }: { blob: Blob; documentId: string }) {
  const canvas = useRef<HTMLCanvasElement>(null)
  const thumbs = useRef<HTMLDivElement>(null)
  const stage = useRef<HTMLDivElement>(null)
  const [pdf, setPdf] = useState<pdfjs.PDFDocumentProxy | null>(null)
  const [page, setPage] = useState(1)
  const [error, setError] = useState('')
  const [loading, setLoading] = useState(true)
  const [zoom, setZoom] = useState(100)
  const [mode, setMode] = useState<ReaderMode>('single')
  const [activeTool, setActiveTool] = useState<AnnotationTool>('select')
  const [color, setColor] = useState('#398be8')
  const [strokeWidth, setStrokeWidth] = useState(2)
  const [showThumbs, setShowThumbs] = useState(true)
  // 「填满内容」默认开启：按非白像素包围盒放大并居中。切回「整页」即传统适应窗口。
  const [contentFit, setContentFit] = useState(() => {
    try { return localStorage.getItem(FILL_KEY) !== 'page' } catch { return true }
  })
  const boxCache = useRef(new Map<number, Box | null>())
  // 舞台可用尺寸（已扣除 padding）。窗口缩放、全屏切换、侧栏收放都会触发重算。
  const [box, setBox] = useState({ w: 0, h: 0 })
  const go = (next: number) => setPage(Math.max(1, Math.min(pdf?.numPages ?? 1, next)))

  useEffect(() => {
    try { localStorage.setItem(FILL_KEY, contentFit ? 'content' : 'page') } catch { /* 隐私模式忽略 */ }
    if (contentFit) boxCache.current.clear()
  }, [contentFit])

  useEffect(() => {
    let live = true
    let task: pdfjs.PDFDocumentLoadingTask | undefined
    setError(''); setPage(1); setPdf(null); setLoading(true)
    boxCache.current.clear()
    void blob.arrayBuffer().then(data => {
      if (!live) return
      task = pdfjs.getDocument({ data })
      return task.promise.then(result => { if (live) { setPdf(result); setLoading(false) } })
    }).catch(error => { if (live) { setError(String(error)); setLoading(false) } })
    return () => { live = false; void task?.destroy() }
  }, [blob])

  useEffect(() => {
    const element = stage.current
    if (!element) return
    const measure = () => {
      const style = getComputedStyle(element)
      const width = element.clientWidth - parseFloat(style.paddingLeft || '0') - parseFloat(style.paddingRight || '0')
      const height = element.clientHeight - parseFloat(style.paddingTop || '0') - parseFloat(style.paddingBottom || '0')
      setBox({ w: Math.max(320, Math.round(width)), h: Math.max(240, Math.round(height)) })
    }
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(element)
    window.addEventListener('resize', measure)
    return () => { observer.disconnect(); window.removeEventListener('resize', measure) }
  }, [])

  // 用低分辨率探针页算内容包围盒，再按它决定实际放大倍率；结果按页码缓存。
  const measureContent = useCallback(async (doc: pdfjs.PDFDocumentProxy, index: number): Promise<Box | null> => {
    if (boxCache.current.has(index)) return boxCache.current.get(index) ?? null
    const target = await doc.getPage(index)
    const base = target.getViewport({ scale: 1 })
    const probe = window.document.createElement('canvas')
    const viewport = target.getViewport({ scale: Math.min(1, 420 / Math.max(1, base.width)) })
    probe.width = Math.max(1, Math.round(viewport.width))
    probe.height = Math.max(1, Math.round(viewport.height))
    await target.render({ canvas: probe, viewport }).promise
    const result = contentBox(probe)
    boxCache.current.set(index, result)
    return result
  }, [])

  // 把包围盒中心滚到舞台正中（仅在内容被放大、页面超出舞台时有实际效果）
  const centerOnContent = useCallback((bounds: Box | null) => {
    const stageElement = stage.current
    const element = canvas.current
    if (!stageElement || !element) return
    requestAnimationFrame(() => {
      const canvasRect = element.getBoundingClientRect()
      const stageRect = stageElement.getBoundingClientRect()
      const centerX = canvasRect.left + (bounds ? (bounds.x + bounds.w / 2) : 0.5) * canvasRect.width
      const centerY = canvasRect.top + (bounds ? (bounds.y + bounds.h / 2) : 0.5) * canvasRect.height
      stageElement.scrollLeft += centerX - (stageRect.left + stageElement.clientWidth / 2)
      stageElement.scrollTop += centerY - (stageRect.top + stageElement.clientHeight / 2)
    })
  }, [])

  useEffect(() => {
    if (!pdf || !box.w) return
    let live = true
    let render: pdfjs.RenderTask | undefined
    void (async () => {
      const target = await pdf.getPage(page)
      if (!live || !canvas.current) return
      const element = canvas.current
      const base = target.getViewport({ scale: 1 })
      // 100% 即「适应」：先把整页塞进窗口，再按内容包围盒二次放大（最多 2.6 倍）。
      const fit = Math.min((box.w - 4) / base.width, (box.h - 4) / base.height)
      const bounds = contentFit ? await measureContent(pdf, page) : null
      if (!live) return
      let magnify = 1
      if (bounds && bounds.w > 0.05 && bounds.h > 0.05) {
        const pageW = fit * base.width
        const pageH = fit * base.height
        const widthRatio = (box.w - 10) / Math.max(1, pageW * bounds.w)
        const heightRatio = (box.h - 10) / Math.max(1, pageH * bounds.h)
        magnify = Math.max(1, Math.min(2.6, Math.min(widthRatio, heightRatio)))
      }
      const cssWidth = Math.max(240, Math.round(base.width * fit * magnify * zoom / 100))
      const dpr = Math.min(devicePixelRatio, 2)
      const viewport = target.getViewport({ scale: (cssWidth / base.width) * dpr })
      element.width = viewport.width
      element.height = viewport.height
      element.style.width = `${cssWidth}px`
      element.style.height = 'auto'
      render = target.render({ canvas: element, viewport })
      await render.promise
      if (live) centerOnContent(bounds)
    })().catch(error => {
      const name = (error as { name?: string } | null)?.name
      if (live && name !== 'RenderingCancelledException') setError(String(error))
    })
    return () => { live = false; render?.cancel() }
  }, [pdf, page, zoom, box.w, box.h, contentFit, measureContent, centerOnContent])

  // 缩略图栏：渲染全部页面占位，canvas 进入可视区才真正渲染（IntersectionObserver 懒加载）。
  // 旧逻辑只渲染当前页附近 9 页，导致多页课件无法滚动浏览全部缩略图。
  useEffect(() => {
    if (!pdf || !thumbs.current || !showThumbs) return
    let live = true
    const container = thumbs.current
    container.replaceChildren()
    const rendered = new Set<number>()
    const renderThumb = (index: number, target: HTMLCanvasElement) => {
      if (rendered.has(index)) return
      rendered.add(index)
      void pdf.getPage(index).then(p => {
        if (!live) return
        const viewport = p.getViewport({ scale: 94 / p.getViewport({ scale: 1 }).width })
        target.width = viewport.width; target.height = viewport.height
        return p.render({ canvas: target, viewport }).promise
      }).catch(error => { rendered.delete(index); console.error('缩略图渲染失败', index, String(error)) })
    }
    const items: HTMLElement[] = []
    for (let index = 1; index <= pdf.numPages; index += 1) {
      const item = document.createElement('button')
      item.className = 'pdf-thumb'
      item.dataset.index = String(index)
      item.title = `第 ${index} 页`
      item.setAttribute('aria-label', `第 ${index} 页`)
      item.onclick = () => setPage(index)
      item.append(document.createElement('canvas'))
      const label = document.createElement('span'); label.textContent = String(index)
      item.append(label); container.append(item); items.push(item)
    }
    // 按可视区渲染：首屏先渲染，滚动时补渲染进入视口的页，避免一次性渲染上百页卡住。
    const renderVisible = () => {
      if (!live) return
      const top = container.scrollTop
      const bottom = top + container.clientHeight + 160
      for (const item of items) {
        const index = Number(item.dataset.index)
        if (rendered.has(index)) continue
        if (item.offsetTop > bottom || item.offsetTop + item.offsetHeight < top - 160) continue
        const target = item.querySelector('canvas')
        if (target) renderThumb(index, target)
      }
    }
    renderVisible()
    container.addEventListener('scroll', renderVisible, { passive: true })
    return () => { live = false; container.removeEventListener('scroll', renderVisible) }
  }, [pdf, showThumbs])

  // 翻页只更新 active 态并将当前缩略图滚入可视区，不重建 DOM（保留用户滚动位置）
  useEffect(() => {
    if (!showThumbs || !thumbs.current) return
    const container = thumbs.current
    const items = Array.from(container.querySelectorAll<HTMLElement>('.pdf-thumb'))
    items.forEach((item, i) => item.classList.toggle('active', i + 1 === page))
    const current = items[page - 1]
    if (!current) return
    const top = current.offsetTop
    const bottom = top + current.offsetHeight
    if (top < container.scrollTop) container.scrollTop = Math.max(0, top - 8)
    else if (bottom > container.scrollTop + container.clientHeight) container.scrollTop = bottom - container.clientHeight + 8
  }, [page, showThumbs, pdf])

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'ArrowLeft') go(page - 1)
      if (event.key === 'ArrowRight' || event.key === ' ') { event.preventDefault(); go(page + 1) }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [page, pdf])

  if (error) return <div className="pdf-reader"><p role="alert">无法预览 PDF：{error}</p></div>
  return <div className={`pdf-reader mode-${mode}${showThumbs ? '' : ' thumbs-hidden'}${contentFit && zoom === 100 ? ' is-fillfit' : ''}`}>
    {loading && <div className="pdf-loading"><span className="book-loader">⌁</span><b>正在打开课件</b><small>正在准备页面</small></div>}
    <aside className="pdf-thumbnails" ref={thumbs} aria-label="页面预览" />
    <div className="pdf-workspace">
      <header className="pdf-toolbar">
        <div className="pdf-page-nav"><button aria-label="上一页" disabled={!pdf || page === 1} onClick={() => go(page - 1)}><ChevronLeft size={17} /></button><input aria-label="当前页码" type="number" min="1" max={pdf?.numPages ?? 1} value={page} disabled={!pdf} onChange={event => go(Number(event.target.value))} /><span>/ {pdf?.numPages ?? '—'}</span><button aria-label="下一页" disabled={!pdf || page === pdf?.numPages} onClick={() => go(page + 1)}><ChevronRight size={17} /></button></div>
        <div className="pdf-mode-switch" role="tablist" aria-label="页面布局">{([['single', '单页'], ['double', '双页'], ['scroll', '连续滚动']] as [ReaderMode, string][]).map(([id, label]) => <button key={id} role="tab" aria-selected={mode === id} className={mode === id ? 'active' : ''} onClick={() => setMode(id)}>{label}</button>)}</div>
        <div className="pdf-zoom"><button aria-label="缩小" onClick={() => setZoom(value => Math.max(50, value - 10))}><Minus size={15} /></button><span title="100% = 填满内容">{zoom === 100 ? (contentFit ? '填满' : '整页') : `${zoom}%`}</span><button aria-label="放大" onClick={() => setZoom(value => Math.min(180, value + 10))}><Plus size={15} /></button><button aria-label="适应窗口" title="回到 100%（填满内容）" onClick={() => setZoom(100)}><RotateCcw size={15} /></button></div>
        <button className="pdf-thumbs-toggle" aria-label="内容填满" aria-pressed={contentFit} title={contentFit ? '当前：按内容填满（点击切成整页）' : '当前：整页（点击切成按内容填满）'} onClick={() => setContentFit(value => !value)}><Maximize size={15} /></button>
        <button className="pdf-thumbs-toggle" aria-label="页面缩略图" aria-pressed={showThumbs} title="页面缩略图" onClick={() => setShowThumbs(value => !value)}><List size={15} /></button>
      </header>
      <div className="pdf-stage" ref={stage}><button className="pdf-side-button left" aria-label="上一页" disabled={!pdf || page === 1} onClick={() => go(page - 1)}><ChevronLeft size={23} /></button><div className="pdf-page-wrap"><AnnotationLayer documentId={documentId} page={page} tool={activeTool} color={color} width={strokeWidth}><canvas ref={canvas} /></AnnotationLayer></div><button className="pdf-side-button right" aria-label="下一页" disabled={!pdf || page === pdf?.numPages} onClick={() => go(page + 1)}><ChevronRight size={23} /></button></div>
      <div className="pdf-bottom-controls">
        <div className="pdf-tools" role="toolbar" aria-label="批注工具">{tools.map(({ id, label, icon: Icon }) => <button key={id} title={label} aria-label={label} aria-pressed={activeTool === id} className={`pdf-tool-button${activeTool === id ? ' active' : ''}`} onClick={() => setActiveTool(id)}><Icon size={17} /></button>)}</div>
        <span className="pdf-tool-separator" />
        <div className="pdf-colors">{['#f5df49', '#f1788f', '#a9d787', '#398be8'].map(value => <button key={value} className={`pdf-color-swatch${color === value ? ' active' : ''}`} style={{ '--swatch': value } as React.CSSProperties} title={`颜色 ${value}`} aria-label={`选择颜色 ${value}`} aria-pressed={color === value} onClick={() => setColor(value)} />)}</div>
        <span className="pdf-tool-separator" />
        <label className="pdf-stroke-width" title="笔迹粗细">粗细<input type="range" min="1" max="8" value={strokeWidth} onChange={event => setStrokeWidth(Number(event.target.value))} aria-label="笔迹粗细" /><span>{strokeWidth}</span></label>
        <AnnotationControls documentId={documentId} page={page} />
        <span className="pdf-tool-separator" />
        <div className="pdf-pager"><button disabled={!pdf || page === 1} onClick={() => go(1)}>首页</button><input aria-label="快速翻页" type="range" min="1" max={pdf?.numPages ?? 1} value={page} disabled={!pdf} onChange={event => go(Number(event.target.value))} /><span>{pdf ? `${page} / ${pdf.numPages}` : '正在打开…'}</span><button disabled={!pdf || page === pdf.numPages} onClick={() => go(page + 1)}>下一页</button></div>
      </div>
    </div>
  </div>
}
