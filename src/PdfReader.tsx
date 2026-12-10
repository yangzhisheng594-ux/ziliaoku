import { useCallback, useEffect, useRef, useState } from 'react'
import { ChevronLeft, ChevronRight, Highlighter, List, Maximize, Minus, MousePointer2, Pen, Plus, RotateCcw, Eraser } from 'lucide-react'
import * as pdfjs from 'pdfjs-dist'
import worker from 'pdfjs-dist/build/pdf.worker.min.mjs?url'
import { AnnotationLayer, AnnotationControls, type AnnotationTool } from './AnnotationLayer'
import { Loading } from './Loading'
import { defaultReaderMode, nextPageTarget, prevPageTarget, spreadPagesFor, spreadStartFor, type ReaderMode } from './lib/pdfReaderLayout'
pdfjs.GlobalWorkerOptions.workerSrc = worker

/**
 * 把 pdf.js 的英文异常翻成人话。
 * 起因：资料库里混进了 0 字节的 PDF，阅读页直接把 "InvalidPDFException: The PDF file is empty"
 * 甩在脸上，用户不知道是自己文件坏了还是 App 坏了。
 */
function pdfErrorText(raw: string) {
  const name = raw.match(/\b([A-Za-z]*Exception)\b/)?.[1] ?? ''
  if (name === 'InvalidPDFException') {
    if (/empty|zero bytes/i.test(raw)) return '这个 PDF 是空文件（0 字节）。多半是下载或拷贝时没写完，回到原始位置重新导一次。'
    return '这个 PDF 打不开，文件可能已经损坏。试试用 WPS 打开确认。'
  }
  if (name === 'PasswordException') return '这份 PDF 设了打开密码。'
  if (name === 'MissingPDFException') return '找不到这个 PDF 文件，可能已经被删掉或移走了。'
  if (/Worker|fetch|NetworkError/i.test(raw)) return 'PDF 解析线程没起来，重启一下 App 再打开。'
  return `这个 PDF 打不开：${raw}`
}
type Box = { x: number; y: number; w: number; h: number }
const FILL_KEY = 'ziliaoku-reader-fill'
const MODES: ReaderMode[] = ['single', 'double', 'scroll']

const tools: { id: AnnotationTool; label: string; icon: typeof Pen }[] = [
  { id: 'select', label: '选择', icon: MousePointer2 },
  { id: 'pen', label: '画笔', icon: Pen },
  { id: 'highlight', label: '高亮', icon: Highlighter },
  { id: 'erase', label: '橡皮擦', icon: Eraser },
]

/** 阅读进度（页码 / 布局 / 缩放）按资料记在本机，下次打开接着读 */
type Progress = { page: number; mode: ReaderMode; zoom: number }
const progressKey = (documentId: string) => `ziliaoku-reader-progress:${documentId}`
function loadProgress(documentId: string): Progress | null {
  try {
    const raw = localStorage.getItem(progressKey(documentId))
    if (!raw) return null
    const parsed = JSON.parse(raw) as Partial<Progress>
    if (!parsed || typeof parsed.page !== 'number') return null
    const zoom = typeof parsed.zoom === 'number' && parsed.zoom >= 50 && parsed.zoom <= 180 ? parsed.zoom : 100
    return { page: parsed.page, mode: MODES.includes(parsed.mode as ReaderMode) ? (parsed.mode as ReaderMode) : 'single', zoom }
  } catch { return null }
}
function saveProgress(documentId: string, progress: Progress) {
  try { localStorage.setItem(progressKey(documentId), JSON.stringify(progress)) } catch { /* 隐私模式忽略 */ }
}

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
  // 手机上的 canvas 动辄几百万像素，逐像素扫会把主线程卡住几百毫秒；
  // 按长边约 700 采样，定位内容框足够准，速度却快一个量级。
  const step = Math.max(1, Math.round(Math.min(width, height) / 700))
  for (let y = 0; y < height; y += step) {
    for (let x = 0; x < width; x += step) {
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

type PageProps = { pdf: pdfjs.PDFDocumentProxy; documentId: string; tool: AnnotationTool; color: string; strokeWidth: number; onInteract?: () => void }

/** 一页 PDF：按给定 CSS 宽度渲染到自己的 canvas，并盖一层批注。单页 / 双页 / 连续滚动都复用它。 */
function PageCanvas({ pdf, index, width, documentId, tool, color, strokeWidth, onInteract }: PageProps & { index: number; width: number }) {
  const canvas = useRef<HTMLCanvasElement>(null)
  useEffect(() => {
    let live = true
    let render: pdfjs.RenderTask | undefined
    void (async () => {
      const target = await pdf.getPage(index)
      if (!live || !canvas.current) return
      const element = canvas.current
      const base = target.getViewport({ scale: 1 })
      const cssWidth = Math.max(240, Math.round(width))
      const dpr = Math.min(devicePixelRatio, 2)
      const viewport = target.getViewport({ scale: (cssWidth / base.width) * dpr })
      element.width = viewport.width
      element.height = viewport.height
      element.style.width = `${cssWidth}px`
      element.style.height = 'auto'
      render = target.render({ canvas: element, viewport })
      await render.promise
    })().catch(error => {
      const name = (error as { name?: string } | null)?.name
      if (live && name !== 'RenderingCancelledException') console.error('PDF 页面渲染失败', index, String(error))
    })
    return () => { live = false; render?.cancel() }
  }, [pdf, index, width])
  return <AnnotationLayer documentId={documentId} page={index} tool={tool} color={color} width={strokeWidth} onInteract={onInteract}><canvas ref={canvas} /></AnnotationLayer>
}

/**
 * 连续滚动里的一页：离视口 800px 以内才真正渲染（并保留），滚远了就卸掉 canvas 释放内存，
 * 否则一本 200 页的课件滚到底会攒下上百张全尺寸位图。
 */
function ScrollPage({ index, ratio, width, ...rest }: PageProps & { index: number; ratio: number; width: number }) {
  const host = useRef<HTMLDivElement>(null)
  const [near, setNear] = useState(index <= 3)
  useEffect(() => {
    const element = host.current
    const root = element?.closest('.pdf-stage')
    if (!element || !root) return
    const observer = new IntersectionObserver(entries => { for (const entry of entries) setNear(entry.isIntersecting) }, { root, rootMargin: '800px 0px' })
    observer.observe(element)
    return () => observer.disconnect()
  }, [])
  return <div className="pdf-scroll-page" ref={host} data-page={index} style={{ width }}>
    {near ? <PageCanvas index={index} width={width} {...rest} /> : <div className="pdf-page-placeholder" style={{ height: Math.round(width * ratio) }}>{index}</div>}
  </div>
}

export function PdfReader({ blob, documentId, onProgress }: { blob: Blob; documentId: string; onProgress?: (percent: number) => void }) {
  const thumbs = useRef<HTMLDivElement>(null)
  const stage = useRef<HTMLDivElement>(null)
  const [pdf, setPdf] = useState<pdfjs.PDFDocumentProxy | null>(null)
  const [page, setPage] = useState(1)
  const [pageInput, setPageInput] = useState('1')
  const [error, setError] = useState('')
  const [loading, setLoading] = useState(true)
  const [zoom, setZoom] = useState(100)
  const reportedProgress = useRef(-1)
  // 每次打开都默认连续滚动；单页只能看到一屏，翻页还得点按钮。
  // 以前把上次的版式存在 localStorage，结果用户切过一次单页，之后每次打开都回不到连续滚动。
  const [mode, setModeState] = useState<ReaderMode>(defaultReaderMode)
  const setMode = useCallback((next: ReaderMode) => {
    interacted.current = true
    setModeState(next)
  }, [])
  const [activeTool, setActiveTool] = useState<AnnotationTool>('select')
  // 最后一笔落在哪一页：双页模式撤销/清空都作用于这一页，不能再拿左页页码顶替（A02）
  const [annotPage, setAnnotPage] = useState(1)
  const [color, setColor] = useState('#398be8')
  const [strokeWidth, setStrokeWidth] = useState(2)
  // 手机上缩略图默认收起（常驻会吃掉 1/5 屏宽），桌面默认展开
  const [showThumbs, setShowThumbs] = useState(() => typeof window === 'undefined' || window.innerWidth > 760)
  // 「填满内容」默认开启：按非白像素包围盒放大并居中。切回「整页」即传统适应窗口。
  const [contentFit, setContentFit] = useState(() => {
    try { return localStorage.getItem(FILL_KEY) !== 'page' } catch { return true }
  })
  // 加密 PDF：pdfjs 用 onPassword 回调要密码。不接住这个回调，用户只会看到一句英文 PasswordException。
  const [needPassword, setNeedPassword] = useState(false)
  const [passwordWrong, setPasswordWrong] = useState(false)
  const [passwordInput, setPasswordInput] = useState('')
  const passwordCallback = useRef<((password: string) => void) | null>(null)
  const boxCache = useRef(new Map<number, Box | null>())
  // 舞台可用尺寸（已扣除 padding）。窗口缩放、全屏切换、侧栏收放都会触发重算。
  const [box, setBox] = useState({ w: 0, h: 0 })
  // 每页的高宽比：连续滚动模式用它先占位，免得页面滚到跟前才撑开
  const [ratios, setRatios] = useState<number[]>([])
  // 单页模式下当前页的 CSS 宽度（含「填满内容」放大）
  const [singleWidth, setSingleWidth] = useState(0)
  const centerBounds = useRef<Box | null>(null)
  const scrollLock = useRef(0)
  // 打开时不自动跳上次页码：以前 pendingScroll 会用 smooth 滚动一路滑到底，
  // 用户以为阅读器抽风。现在先停在第一页，用户自己滚/翻才更新进度。
  // 为避免“刚打开还没看就把旧进度清零”，进度写回要等第一次真实操作。
  const interacted = useRef(false)
  const interactionReadyAt = useRef(0)
  const total = pdf?.numPages ?? 1
  const clampPage = (next: number) => Math.max(1, Math.min(total, next))
  const go = useCallback((next: number) => {
    interacted.current = true
    const target = clampPage(next)
    if (mode === 'scroll') scrollToPage(target)
    setPage(mode === 'double' ? spreadStartFor(target, total) : target)
  }, [total, mode])
  // 双页的一屏两页：上一屏 / 下一屏都按「屏」走，不再一页一页挪
  const nextTarget = nextPageTarget(mode, page, total)
  const prevTarget = prevPageTarget(mode, page)
  const canNext = Boolean(pdf) && nextTarget > page && nextTarget <= total
  const canPrev = Boolean(pdf) && page > 1

  // 输入框允许先敲字，回车 / 失焦才跳，避免输入 "1" 的瞬间就翻到第一页
  useEffect(() => { setPageInput(String(page)) }, [page])
  const commitPageInput = () => {
    if (!pageInput.trim()) { setPageInput(String(page)); return }
    const parsed = Number(pageInput)
    if (!Number.isFinite(parsed)) { setPageInput(String(page)); return }
    go(parsed)
  }
  useEffect(() => {
    if (mode === 'double' && pdf) setPage(current => spreadStartFor(current, pdf.numPages))
  }, [mode, pdf])

  /** 单页 / 双页：猛力横滑整屏翻页。双页一次两页，连续滚动不抢手势。
   *  手指往左划 = 下一屏（跟微信读书、GoodNotes 一致），往右划 = 上一屏。 */
  const swipeStart = useRef<{ x: number; y: number; lastX: number; lastY: number; time: number } | null>(null)
  const onStagePointerDown = (event: React.PointerEvent<HTMLDivElement>) => {
    interacted.current = true
    if (mode === 'scroll' || !pdf) return
    const target = event.target as HTMLElement
    if (target.closest('button, input, textarea, .annotation-overlay:not(.is-idle)')) return
    event.currentTarget.setPointerCapture(event.pointerId)
    swipeStart.current = { x: event.clientX, y: event.clientY, lastX: event.clientX, lastY: event.clientY, time: performance.now() }
  }
  const onStagePointerMove = (event: React.PointerEvent<HTMLDivElement>) => {
    const start = swipeStart.current
    if (!start) return
    start.lastX = event.clientX
    start.lastY = event.clientY
  }
  const finishSwipe = () => {
    const start = swipeStart.current
    swipeStart.current = null
    if (!start || mode === 'scroll') return
    // 用最后一次移动的坐标：浏览器中途把手指信号收走（pointercancel）时，事件坐标可能是 0
    const dx = start.lastX - start.x
    const dy = start.lastY - start.y
    const elapsed = Math.max(1, performance.now() - start.time)
    const stageElement = stage.current
    // 放大后页面本身比屏幕宽，横滑优先用来平移，不抢翻页。
    // 只认「真的放大了」：双页模式一屏两页天生比舞台宽，以前这条把双页的滑动整段吞掉了
    if (zoom > 100 && stageElement && stageElement.scrollWidth > stageElement.clientWidth + 8) return
    const strong = Math.abs(dx) > 64 && Math.abs(dx) > Math.abs(dy) * 1.4 && Math.abs(dx) / elapsed > 0.22
    if (!strong) return
    if (dx < 0 && canNext) go(nextTarget)
    else if (dx > 0 && canPrev) go(prevTarget)
  }

  /** 提交 PDF 密码：对了 pdfjs 继续解析；错了它会再回调 onPassword 并把错误提示打开 */
  const submitPassword = () => {
    if (!passwordInput) return
    passwordCallback.current?.(passwordInput)
    setPasswordInput('')
    setNeedPassword(false)
  }

  /** 连续滚动：把某页滚到舞台顶部（随后 600ms 内不反向用滚动位置更新页码） */
  function scrollToPage(target: number) {
    const element = stage.current?.querySelector<HTMLElement>(`.pdf-scroll-page[data-page="${target}"]`)
    if (!element || !stage.current) return
    scrollLock.current = Date.now() + 600
    element.scrollIntoView({ block: 'start', behavior: 'smooth' })
  }

  /** 连续滚动：滚停下来后，把「最靠近舞台顶部的那一页」当作当前页（缩略图 / 页码跟着变） */
  function syncPageFromScroll() {
    const element = stage.current
    if (!element || Date.now() < scrollLock.current) return
    const stageRect = element.getBoundingClientRect()
    const anchor = stageRect.top + 28
    let best = page
    let bestDistance = Number.POSITIVE_INFINITY
    element.querySelectorAll<HTMLElement>('.pdf-scroll-page').forEach(item => {
      const rect = item.getBoundingClientRect()
      if (rect.bottom < stageRect.top || rect.top > stageRect.bottom) return
      const distance = Math.abs(rect.top - anchor)
      if (distance < bestDistance) { bestDistance = distance; best = Number(item.dataset.page) }
    })
    if (best !== page) setPage(best)
  }

  /** 滚动手势每秒能来上百个事件，每帧只量一次：逐事件量全部页面会把滚动拖成幻灯片 */
  const scrollFrame = useRef(0)
  function onStageScroll() {
    if (Date.now() > interactionReadyAt.current) interacted.current = true
    if (scrollFrame.current) return
    scrollFrame.current = requestAnimationFrame(() => {
      scrollFrame.current = 0
      syncPageFromScroll()
    })
  }
  useEffect(() => () => { if (scrollFrame.current) cancelAnimationFrame(scrollFrame.current) }, [])

  useEffect(() => {
    try { localStorage.setItem(FILL_KEY, contentFit ? 'content' : 'page') } catch { /* 隐私模式忽略 */ }
    if (contentFit) boxCache.current.clear()
  }, [contentFit])

  useEffect(() => {
    let live = true
    let task: pdfjs.PDFDocumentLoadingTask | undefined
    setError(''); setPage(1); setPdf(null); setLoading(true); setRatios([])
    setNeedPassword(false); setPasswordWrong(false); setPasswordInput('')
    interacted.current = false
    interactionReadyAt.current = Date.now() + 900
    boxCache.current.clear()
    const saved = loadProgress(documentId)
    void blob.arrayBuffer().then(data => {
      if (!live) return
      task = pdfjs.getDocument({ data })
      // 加密 PDF 在这里被 pdfjs 要密码；reason 2 = 上次密码输错
      task.onPassword = (callback: (password: string) => void, reason: number) => {
        if (!live) return
        passwordCallback.current = callback
        setNeedPassword(true)
        if (reason === 2) setPasswordWrong(true)
      }
      return task.promise.then(result => {
        if (!live) return
        setPdf(result); setLoading(false)
        if (saved) {
          // 只恢复缩放比例；页码和版式不恢复，统一从第 1 页连续滚动开始。
          setZoom(saved.zoom)
        }
        setPage(1)
        if (stage.current) {
          stage.current.scrollTop = 0
          stage.current.scrollLeft = 0
        }
        // 预取每页高宽比（pdf.js 会缓存页对象，后面真正渲染不用再解析）
        void Promise.all(Array.from({ length: result.numPages }, (_, index) => result.getPage(index + 1).then(item => {
          const viewport = item.getViewport({ scale: 1 })
          return viewport.height / viewport.width
        }))).then(list => { if (live) setRatios(list) }).catch(() => { /* 拿不到就按 A4 占位 */ })
      })
    }).catch(error => { if (live) { setError(String(error)); setLoading(false) } })
    return () => { live = false; void task?.destroy() }
  }, [blob, documentId])

  // 阅读进度：只有用户真的翻过/滚过才写，避免一打开就把旧进度冲成第 1 页
  useEffect(() => {
    if (!pdf || loading || !interacted.current) return
    saveProgress(documentId, { page, mode, zoom })
  }, [pdf, loading, page, mode, zoom, documentId])

  // 页码还要回写到资料库记录上：只存 reader-progress 的话，封面进度条和「按进度排序」永远是 0
  useEffect(() => {
    if (!pdf || loading || !interacted.current || !onProgress) return
    const total = pdf.numPages || 1
    const percent = Math.max(0, Math.min(100, Math.round((page / total) * 100)))
    if (percent === reportedProgress.current) return
    reportedProgress.current = percent
    onProgress(percent)
  }, [pdf, loading, page, onProgress])

  // 翻页后撤销默认作用于新页，避免上一页留下的「最后落笔页」把撤销带偏
  useEffect(() => { setAnnotPage(page) }, [page])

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
    const element = stageElement?.querySelector('canvas')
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

  // 单页模式的宽度：100% 即「适应」，先把整页塞进窗口，再按内容包围盒二次放大（最多 2.6 倍）
  useEffect(() => {
    if (!pdf || !box.w) return
    let live = true
    void (async () => {
      const target = await pdf.getPage(page)
      const base = target.getViewport({ scale: 1 })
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
      centerBounds.current = bounds
      if (live) setSingleWidth(Math.max(120, Math.round(base.width * fit * magnify * zoom / 100)))
    })().catch(error => { if (live) setError(String(error)) })
    return () => { live = false }
  }, [pdf, page, zoom, box.w, box.h, contentFit, measureContent])

  useEffect(() => {
    if (mode === 'single' && singleWidth) centerOnContent(centerBounds.current)
  }, [singleWidth, page, mode, centerOnContent])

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
      item.onclick = () => go(index)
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
  }, [pdf, showThumbs, go])

  // 翻页只更新 active 态并将当前缩略图滚入可视区，不重建 DOM（保留用户滚动位置）
  useEffect(() => {
    if (!showThumbs || !thumbs.current) return
    const container = thumbs.current
    const items = Array.from(container.querySelectorAll<HTMLElement>('.pdf-thumb'))
    const activePages = mode === 'double' && pdf ? spreadPagesFor(page, pdf.numPages) : [page]
    items.forEach((item, i) => item.classList.toggle('active', activePages.includes(i + 1)))
    const current = items[page - 1]
    if (!current) return
    const top = current.offsetTop
    const bottom = top + current.offsetHeight
    if (top < container.scrollTop) container.scrollTop = Math.max(0, top - 8)
    else if (bottom > container.scrollTop + container.clientHeight) container.scrollTop = bottom - container.clientHeight + 8
  }, [page, showThumbs, pdf, mode])

  // 键盘翻页：光标在输入框 / 文本域里时不抢按键（以前在笔记里敲空格会翻页）
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement | null
      const tag = target?.tagName
      if ((tag && ['INPUT', 'TEXTAREA', 'SELECT'].includes(tag)) || target?.isContentEditable) return
      if (event.ctrlKey || event.metaKey || event.altKey) return
      if (event.key === 'ArrowLeft' && canPrev) go(prevTarget)
      if (event.key === 'ArrowRight' && canNext) { event.preventDefault(); go(nextTarget) }
      // 空格翻页（Shift+空格往回），桌面读 PDF 的习惯；输入框里的空格上面已经放过了
      if (event.key === ' ' && !event.repeat) {
        const step = event.shiftKey ? prevTarget : nextTarget
        if (event.shiftKey ? canPrev : canNext) { event.preventDefault(); go(step) }
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [canPrev, canNext, prevTarget, nextTarget, go])

  if (error) return <div className="pdf-reader"><p role="alert">{pdfErrorText(error)}</p></div>
  const pageProps: PageProps | null = pdf ? { pdf, documentId, tool: activeTool, color, strokeWidth } : null
  const spread = mode === 'double' && pdf ? spreadPagesFor(page, pdf.numPages) : []
  const doubleWidth = Math.round(((box.w - 4) / 2 - 6) * zoom / 100)
  const scrollWidth = Math.round((box.w - 4) * zoom / 100)
  return <div className={`pdf-reader mode-${mode}${showThumbs ? '' : ' thumbs-hidden'}${contentFit && zoom === 100 && mode === 'single' ? ' is-fillfit' : ''}`}>
    {needPassword && <div className="pdf-password-gate" role="dialog" aria-modal="true" aria-label="输入 PDF 密码">
      <div className="pdf-password-card">
        <b>这份 PDF 设了打开密码</b>
        <p>输入密码后才能查看内容</p>
        <input type="password" value={passwordInput} placeholder="输入密码" autoFocus onChange={event => setPasswordInput(event.target.value)} onKeyDown={event => { if (event.key === 'Enter') submitPassword() }} />
        {passwordWrong && <small role="alert">密码不对，再试一次</small>}
        <button className="button" disabled={!passwordInput} onClick={submitPassword}>打开</button>
      </div>
    </div>}
    {loading && !needPassword && <div className="pdf-loading"><Loading variant="book" size="lg" label="正在打开课件" /><b>正在打开课件</b><small>正在准备页面</small></div>}
    <aside className="pdf-thumbnails" ref={thumbs} aria-label="页面预览" />
    <div className="pdf-workspace">
      <header className="pdf-toolbar">
        <div className="pdf-page-nav" role="group" aria-label="翻页">
          <button className="pdf-page-step" aria-label="上一页" disabled={!canPrev} onClick={() => go(prevTarget)}><ChevronLeft size={18} /></button>
          <label className="pdf-page-count">
            <input aria-label="当前页码" inputMode="numeric" value={pageInput} disabled={!pdf}
              onFocus={event => event.currentTarget.select()}
              onChange={event => setPageInput(event.target.value.replace(/[^\d]/g, ''))}
              onKeyDown={event => {
                if (event.key === 'Enter') { event.preventDefault(); commitPageInput(); event.currentTarget.blur() }
                if (event.key === 'Escape') { setPageInput(String(page)); event.currentTarget.blur() }
              }}
              onBlur={commitPageInput} />
            <span className="pdf-page-sep">/</span>
            <span className="pdf-page-total">{pdf?.numPages ?? '—'}</span>
          </label>
          <button className="pdf-page-step" aria-label="下一页" disabled={!canNext} onClick={() => go(nextTarget)}><ChevronRight size={18} /></button>
        </div>
        <div className="pdf-mode-switch" role="tablist" aria-label="页面布局">{([['single', '单页'], ['double', '双页'], ['scroll', '连续滚动']] as [ReaderMode, string][]).map(([id, label]) => <button key={id} role="tab" aria-selected={mode === id} className={mode === id ? 'active' : ''} onClick={() => setMode(id)}>{label}</button>)}</div>
        <div className="pdf-zoom"><button aria-label="缩小" onClick={() => setZoom(value => Math.max(50, value - 10))}><Minus size={15} /></button><span title={mode === 'single' ? '100% = 填满内容' : '100% = 页宽等于舞台宽'}>{zoom === 100 ? (mode === 'single' ? (contentFit ? '填满' : '整页') : '页宽') : `${zoom}%`}</span><button aria-label="放大" onClick={() => setZoom(value => Math.min(180, value + 10))}><Plus size={15} /></button><button aria-label="适应窗口" title="回到 100%" onClick={() => setZoom(100)}><RotateCcw size={15} /></button></div>
        <button className="pdf-thumbs-toggle" aria-label="内容填满" aria-pressed={contentFit} title={contentFit ? '按内容填满' : '整页显示'} onClick={() => setContentFit(value => !value)}><Maximize size={15} /></button>
        <button className="pdf-thumbs-toggle" aria-label="页面缩略图" aria-pressed={showThumbs} title="页面缩略图" onClick={() => setShowThumbs(value => !value)}><List size={15} /></button>
      </header>
      <div className="pdf-stage" ref={stage} onScroll={mode === 'scroll' ? onStageScroll : undefined}
        onWheel={() => { interacted.current = true }}
        onPointerDown={onStagePointerDown} onPointerMove={onStagePointerMove} onPointerUp={finishSwipe} onPointerCancel={finishSwipe}>
        {mode !== 'scroll' && <button className="pdf-side-button left" aria-label="上一页" disabled={!canPrev} onClick={() => go(prevTarget)}><ChevronLeft size={23} /></button>}
        {pdf && pageProps && mode === 'single' && singleWidth > 0 && <div className="pdf-page-wrap"><PageCanvas key={page} index={page} width={singleWidth} {...pageProps} onInteract={() => setAnnotPage(page)} /></div>}
        {pdf && pageProps && mode === 'double' && box.w > 0 && <div className="pdf-spread" data-pages={spread.join(',')}>{spread.map(index => <div className="pdf-page-wrap" key={index}><PageCanvas index={index} width={doubleWidth} {...pageProps} onInteract={() => setAnnotPage(index)} /></div>)}</div>}
        {pdf && pageProps && mode === 'scroll' && box.w > 0 && <div className="pdf-scroll" data-count={pdf.numPages}>{Array.from({ length: pdf.numPages }, (_, index) => <ScrollPage key={index + 1} index={index + 1} ratio={ratios[index] ?? 0.707} width={scrollWidth} {...pageProps} onInteract={() => setAnnotPage(index + 1)} />)}</div>}
        {mode !== 'scroll' && <button className="pdf-side-button right" aria-label="下一页" disabled={!canNext} onClick={() => go(nextTarget)}><ChevronRight size={23} /></button>}
      </div>
      <div className="pdf-bottom-controls">
        <div className="pdf-tools" role="toolbar" aria-label="批注工具">{tools.map(({ id, label, icon: Icon }) => <button key={id} title={label} aria-label={label} aria-pressed={activeTool === id} className={`pdf-tool-button${activeTool === id ? ' active' : ''}`} onClick={() => setActiveTool(id)}><Icon size={17} /></button>)}</div>
        <span className="pdf-tool-separator" />
        <div className="pdf-colors">{['#f5df49', '#f1788f', '#a9d787', '#398be8'].map(value => <button key={value} className={`pdf-color-swatch${color === value ? ' active' : ''}`} style={{ '--swatch': value } as React.CSSProperties} title={`颜色 ${value}`} aria-label={`选择颜色 ${value}`} aria-pressed={color === value} onClick={() => setColor(value)} />)}</div>
        <span className="pdf-tool-separator" />
        <label className="pdf-stroke-width" title="笔迹粗细">粗细<input type="range" min={1} max={8} value={strokeWidth} onChange={event => setStrokeWidth(Number(event.target.value))} aria-label="笔迹粗细" /><span>{strokeWidth}</span></label>
        <AnnotationControls documentId={documentId} page={mode === 'double' || mode === 'scroll' ? annotPage : page} />
        <span className="pdf-tool-separator" />
        <div className="pdf-pager"><button disabled={!canPrev} onClick={() => go(1)}>首页</button><input aria-label="快速翻页" type="range" min={1} max={pdf?.numPages ?? 1} value={page} disabled={!pdf} onChange={event => go(Number(event.target.value))} /><span>{pdf ? `${page} / ${pdf.numPages}` : '正在打开…'}</span><button disabled={!canNext} onClick={() => go(nextTarget)}>下一页</button></div>
      </div>
    </div>
  </div>
}
