import { useEffect, useRef, useState } from 'react'
import { ChevronLeft, ChevronRight, Highlighter, List, Minus, MousePointer2, Pen, Plus, RotateCcw, Eraser } from 'lucide-react'
import * as pdfjs from 'pdfjs-dist'
import worker from 'pdfjs-dist/build/pdf.worker.min.mjs?url'
import { AnnotationLayer, AnnotationControls, type AnnotationTool } from './AnnotationLayer'
pdfjs.GlobalWorkerOptions.workerSrc = worker

type ReaderMode = 'single' | 'double' | 'scroll'
const tools: { id: AnnotationTool; label: string; icon: typeof Pen }[] = [
  { id: 'select', label: '选择', icon: MousePointer2 },
  { id: 'pen', label: '画笔', icon: Pen },
  { id: 'highlight', label: '高亮', icon: Highlighter },
  { id: 'erase', label: '橡皮擦', icon: Eraser },
]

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
  // Loop R6: 舞台可用尺寸（已扣除 padding）。窗口缩放、全屏切换、侧栏收放都会触发重算。
  const [box, setBox] = useState({ w: 0, h: 0 })
  const go = (next: number) => setPage(Math.max(1, Math.min(pdf?.numPages ?? 1, next)))

  useEffect(() => {
    let live = true
    let task: pdfjs.PDFDocumentLoadingTask | undefined
    setError(''); setPage(1); setPdf(null); setLoading(true)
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

  useEffect(() => {
    if (!pdf || !box.w) return
    let live = true
    let render: pdfjs.RenderTask | undefined
    void pdf.getPage(page).then(p => {
      if (!live || !canvas.current) return
      const element = canvas.current
      const base = p.getViewport({ scale: 1 })
      // Loop R6: 100% 即「适应窗口」——整页完整显示且尽可能大，不再写死 1400px。
      // 缩放倍率是相对适应尺寸的倍率；放大后由 stage 的 safe center 提供滚动。
      // 留 4px 余量：容器边框与浏览器滚动条不能把 content 挤出可用区，否则 100% 时会多一条滚动条。
      const fit = Math.min((box.w - 4) / base.width, (box.h - 4) / base.height)
      const cssWidth = Math.max(240, Math.round(base.width * fit * zoom / 100))
      const dpr = Math.min(devicePixelRatio, 2)
      const viewport = p.getViewport({ scale: (cssWidth / base.width) * dpr })
      element.width = viewport.width
      element.height = viewport.height
      element.style.width = `${cssWidth}px`
      element.style.height = 'auto'
      render = p.render({ canvas: element, viewport })
      return render.promise
    }).catch(error => { if (live && error.name !== 'RenderingCancelledException') setError(String(error)) })
    return () => { live = false; render?.cancel() }
  }, [pdf, page, zoom, box.w, box.h])

  // 缩略图栏：渲染全部页面占位，canvas 进入可视区才真正渲染（IntersectionObserver 懒加载）。
  // 旧逻辑只渲染当前页附近 9 页，导致多页课件无法滚动浏览全部缩略图。
  useEffect(() => {
    if (!pdf || !thumbs.current || !showThumbs) return
    let live = true
    const container = thumbs.current
    container.replaceChildren()
    const rendered = new Set<number>()
    const renderThumb = (index: number, canvas: HTMLCanvasElement) => {
      if (rendered.has(index)) return
      rendered.add(index)
      void pdf.getPage(index).then(p => {
        if (!live) return
        const viewport = p.getViewport({ scale: 94 / p.getViewport({ scale: 1 }).width })
        canvas.width = viewport.width; canvas.height = viewport.height
        return p.render({ canvas, viewport }).promise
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
        const canvas = item.querySelector('canvas')
        if (canvas) renderThumb(index, canvas)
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
    const onKey = (event: KeyboardEvent) => { if (event.key === 'ArrowLeft') go(page - 1); if (event.key === 'ArrowRight' || event.key === ' ') { event.preventDefault(); go(page + 1) } }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [page, pdf])

  if (error) return <div className="pdf-reader"><p role="alert">无法预览 PDF：{error}</p></div>
  return <div className={`pdf-reader mode-${mode}${showThumbs ? '' : ' thumbs-hidden'}`}>
    {loading && <div className="pdf-loading"><span className="book-loader">⌁</span><b>正在打开课件</b><small>正在准备页面</small></div>}
    <aside className="pdf-thumbnails" ref={thumbs} aria-label="页面预览" />
    <div className="pdf-workspace">
      <header className="pdf-toolbar">
        <div className="pdf-page-nav"><button aria-label="上一页" disabled={!pdf || page === 1} onClick={() => go(page - 1)}><ChevronLeft size={17} /></button><input aria-label="当前页码" type="number" min="1" max={pdf?.numPages ?? 1} value={page} disabled={!pdf} onChange={event => go(Number(event.target.value))} /><span>/ {pdf?.numPages ?? '—'}</span><button aria-label="下一页" disabled={!pdf || page === pdf?.numPages} onClick={() => go(page + 1)}><ChevronRight size={17} /></button></div>
        <div className="pdf-mode-switch" role="tablist" aria-label="页面布局">{([['single', '单页'], ['double', '双页'], ['scroll', '连续滚动']] as [ReaderMode, string][]).map(([id, label]) => <button key={id} role="tab" aria-selected={mode === id} className={mode === id ? 'active' : ''} onClick={() => setMode(id)}>{label}</button>)}</div>
        <div className="pdf-zoom"><button aria-label="缩小" onClick={() => setZoom(value => Math.max(50, value - 10))}><Minus size={15} /></button><span title="100% = 适应窗口">{zoom === 100 ? '适应' : `${zoom}%`}</span><button aria-label="放大" onClick={() => setZoom(value => Math.min(180, value + 10))}><Plus size={15} /></button><button aria-label="适应窗口" title="适应窗口" onClick={() => setZoom(100)}><RotateCcw size={15} /></button></div>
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
