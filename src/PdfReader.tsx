import { useEffect, useRef, useState } from 'react'
import { ChevronLeft, ChevronRight, Highlighter, Minus, MousePointer2, Pen, Plus, RotateCcw, Shapes, StickyNote, Type, Eraser } from 'lucide-react'
import * as pdfjs from 'pdfjs-dist'
import worker from 'pdfjs-dist/build/pdf.worker.min.mjs?url'
pdfjs.GlobalWorkerOptions.workerSrc = worker

type ReaderMode = 'single' | 'double' | 'scroll'
const tools = [
  { id: 'select', label: '选择', icon: MousePointer2 },
  { id: 'pen', label: '画笔', icon: Pen },
  { id: 'highlight', label: '高亮', icon: Highlighter },
  { id: 'text', label: '文字', icon: Type },
  { id: 'note', label: '便签', icon: StickyNote },
  { id: 'shape', label: '形状', icon: Shapes },
  { id: 'erase', label: '橡皮擦', icon: Eraser },
]

export function PdfReader({ blob }: { blob: Blob }) {
  const canvas = useRef<HTMLCanvasElement>(null)
  const thumbs = useRef<HTMLDivElement>(null)
  const [pdf, setPdf] = useState<pdfjs.PDFDocumentProxy | null>(null)
  const [page, setPage] = useState(1)
  const [error, setError] = useState('')
  const [loading, setLoading] = useState(true)
  const [zoom, setZoom] = useState(100)
  const [mode, setMode] = useState<ReaderMode>('single')
  const [activeTool, setActiveTool] = useState('select')
  const [color, setColor] = useState('#398be8')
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
    if (!pdf) return
    let live = true
    let render: pdfjs.RenderTask | undefined
    void pdf.getPage(page).then(p => {
      if (!live || !canvas.current) return
      const element = canvas.current
      // Loop R5: 原来只放大 canvas 位图，CSS width:100% 把显示尺寸锁死，导致 zoom 无效。
      // 现在按 zoom 计算 CSS 宽度并显式写入，位图再按 DPR 放大保证清晰度。
      const stage = element.closest('.pdf-stage') as HTMLElement | null
      // 减去左右 padding(96) 和 24px 余量：纵向滚动条出现时 clientWidth 会缩水，
      // 不留余量会在 100% 时多出一条横向滚动条。
      const available = Math.max(320, (stage?.clientWidth || 912) - 96 - 24)
      // 以宽度贴合为准（主流 PDF 阅读器行为）：PPT 和文档都尽量撑满工作区，
      // 超出高度时纵向滚动，而不是把页面缩小到两侧大片留白。
      const baseWidth = Math.min(available, 1400)
      const cssWidth = Math.round(baseWidth * zoom / 100)
      const dpr = Math.min(devicePixelRatio, 2)
      const viewport = p.getViewport({ scale: (cssWidth / p.getViewport({ scale: 1 }).width) * dpr })
      element.width = viewport.width
      element.height = viewport.height
      element.style.width = `${cssWidth}px`
      element.style.height = 'auto'
      render = p.render({ canvas: element, viewport })
      return render.promise
    }).catch(error => { if (live && error.name !== 'RenderingCancelledException') setError(String(error)) })
    return () => { live = false; render?.cancel() }
  }, [pdf, page, zoom])

  useEffect(() => {
    if (!pdf || !thumbs.current) return
    let live = true
    const container = thumbs.current
    container.replaceChildren()
    const first = Math.max(1, Math.min(page - 4, pdf.numPages - 8))
    const last = Math.min(pdf.numPages, first + 8)
    for (let index = first; index <= last; index += 1) {
      const item = document.createElement('button')
      item.className = `pdf-thumb${index === page ? ' active' : ''}`
      item.title = `第 ${index} 页`
      item.setAttribute('aria-label', `第 ${index} 页`)
      item.onclick = () => setPage(index)
      const thumb = document.createElement('canvas')
      const label = document.createElement('span'); label.textContent = String(index)
      item.append(thumb, label); container.append(item)
      void pdf.getPage(index).then(p => {
        if (!live) return
        const viewport = p.getViewport({ scale: 94 / p.getViewport({ scale: 1 }).width })
        thumb.width = viewport.width; thumb.height = viewport.height
        return p.render({ canvas: thumb, viewport }).promise
      }).catch(() => undefined)
    }
    return () => { live = false }
  }, [pdf, page])

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => { if (event.key === 'ArrowLeft') go(page - 1); if (event.key === 'ArrowRight' || event.key === ' ') { event.preventDefault(); go(page + 1) } }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [page, pdf])

  if (error) return <div className="pdf-reader"><p role="alert">无法预览 PDF：{error}</p></div>
  return <div className={`pdf-reader mode-${mode}`}>
    {loading && <div className="pdf-loading"><span className="book-loader">⌁</span><b>正在打开课件</b><small>正在准备页面</small></div>}
    <aside className="pdf-thumbnails" ref={thumbs} aria-label="页面预览" />
    <div className="pdf-workspace">
      <header className="pdf-toolbar">
        <div className="pdf-page-nav"><button aria-label="上一页" disabled={!pdf || page === 1} onClick={() => go(page - 1)}><ChevronLeft size={17} /></button><input aria-label="当前页码" type="number" min="1" max={pdf?.numPages ?? 1} value={page} disabled={!pdf} onChange={event => go(Number(event.target.value))} /><span>/ {pdf?.numPages ?? '—'}</span><button aria-label="下一页" disabled={!pdf || page === pdf?.numPages} onClick={() => go(page + 1)}><ChevronRight size={17} /></button></div>
        <div className="pdf-mode-switch" role="tablist" aria-label="页面布局">{([['single', '单页'], ['double', '双页'], ['scroll', '连续滚动']] as [ReaderMode, string][]).map(([id, label]) => <button key={id} role="tab" aria-selected={mode === id} className={mode === id ? 'active' : ''} onClick={() => setMode(id)}>{label}</button>)}</div>
        <div className="pdf-zoom"><button aria-label="缩小" onClick={() => setZoom(value => Math.max(50, value - 10))}><Minus size={15} /></button><span>{zoom}%</span><button aria-label="放大" onClick={() => setZoom(value => Math.min(180, value + 10))}><Plus size={15} /></button><button aria-label="重置缩放" onClick={() => setZoom(100)}><RotateCcw size={15} /></button></div>
      </header>
      <div className="pdf-stage"><button className="pdf-side-button left" aria-label="上一页" disabled={!pdf || page === 1} onClick={() => go(page - 1)}><ChevronLeft size={23} /></button><div className="pdf-page-wrap"><canvas ref={canvas} /></div><button className="pdf-side-button right" aria-label="下一页" disabled={!pdf || page === pdf?.numPages} onClick={() => go(page + 1)}><ChevronRight size={23} /></button></div>
      <div className="pdf-bottom-controls">
        <div className="pdf-tools" role="toolbar" aria-label="批注工具">{tools.map(({ id, label, icon: Icon }) => <button key={id} title={label} aria-label={label} aria-pressed={activeTool === id} className={`pdf-tool-button${activeTool === id ? ' active' : ''}`} onClick={() => setActiveTool(id)}><Icon size={17} /></button>)}</div>
        <span className="pdf-tool-separator" />
        <div className="pdf-colors">{['#f5df49', '#f1788f', '#a9d787', '#398be8'].map(value => <button key={value} className={`pdf-color-swatch${color === value ? ' active' : ''}`} style={{ '--swatch': value } as React.CSSProperties} title={`颜色 ${value}`} aria-label={`选择颜色 ${value}`} aria-pressed={color === value} onClick={() => setColor(value)} />)}</div>
        <span className="pdf-tool-separator" />
        <div className="pdf-pager"><button disabled={!pdf || page === 1} onClick={() => go(1)}>首页</button><input aria-label="快速翻页" type="range" min="1" max={pdf?.numPages ?? 1} value={page} disabled={!pdf} onChange={event => go(Number(event.target.value))} /><span>{pdf ? `${page} / ${pdf.numPages}` : '正在打开…'}</span><button disabled={!pdf || page === pdf.numPages} onClick={() => go(page + 1)}>下一页</button></div>
      </div>
    </div>
  </div>
}
