import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { ChevronLeft, ChevronRight, Highlighter, List, Maximize, Minus, MousePointer2, Pen, Plus, RotateCcw, Eraser } from 'lucide-react'
import * as pdfjs from 'pdfjs-dist'
import worker from 'pdfjs-dist/build/pdf.worker.min.mjs?url'
import { AnnotationLayer, AnnotationControls, type AnnotationTool } from './AnnotationLayer'
import { OpeningOverlay } from './Loading'
import { defaultReaderMode, fitScale, nextPageTarget, prevPageTarget, spreadPagesFor, spreadStartFor, type ReaderMode } from './lib/pdfReaderLayout'
import { decideSwipe, flipLocked, pastEdge, swipeEdges } from './lib/readerInteraction'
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
/* 舞台内边距的唯一口径（和 WeReadAlign.css 里的 .pdf-reader .pdf-stage 一致）：
   上 52 = 悬浮工具栏 42 + 10 呼吸；下 70 = 缩放竖条；左右 8。
   box.w / box.h 已在 measure 里扣掉这些 padding，所以算页面尺寸时直接用可用区，
   不能再减一次，否则单页少 16px、横向页（PPT）还会再少 122px 高。 */
const STAGE_PAD_TOP = 52
const SPREAD_GAP = 12
const STAGE_FIT_W = (stageWidth: number) => Math.max(120, stageWidth)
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
    const zoom = typeof parsed.zoom === 'number' && parsed.zoom >= 50 && parsed.zoom <= 400 ? parsed.zoom : 100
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
  const [failed, setFailed] = useState(false)
  const [attempt, setAttempt] = useState(0)
  useEffect(() => {
    let live = true
    let render: pdfjs.RenderTask | undefined
    let timer: ReturnType<typeof setTimeout> | undefined
    let paintSeq = 0
    setFailed(false)
    void (async () => {
      const target = await pdf.getPage(index)
      if (!live || !canvas.current) return
      const element = canvas.current
      const base = target.getViewport({ scale: 1 })
      // 双页在手机上每页只有 150 多 CSS px；以前这里硬卡 240，
      // 两页加起来 492 一定比 390 的屏幕宽，右页被裁掉、横滑又翻不动。
      const cssWidth = Math.max(120, Math.round(width))
      // 捏合时宽度每帧都在变：先把已有位图按新宽度拉伸（CSS 改尺寸，不重画），
      // 画面立刻跟手；停手 110ms 后才真正按新分辨率重渲染一次。
      // 老写法是每个 move 都 pdf.js 重画整页，双页就是每帧两次全页栅格化 → 卡。
      element.style.width = `${cssWidth}px`
      element.style.height = 'auto'
      const paint = () => {
        if (!live) return
        // 放大到 300%+ 时一页 CSS 宽就上千，再乘 2 倍 DPR 是两千多像素的位图，
        // pdf.js 重画一次要等很久，屏幕中间就空着。超过 1440 物理像素后压低 DPR：
        // 肉眼看不出差别，但渲染量少一半以上。
        const dpr = Math.min(devicePixelRatio, 2, 1440 / Math.max(1, cssWidth))
        const viewport = target.getViewport({ scale: (cssWidth / base.width) * dpr })
        // 先画在离屏画布上，画完再一次性贴到可见 canvas。
        // 旧写法直接改 element.width：那一刻旧位图被清空，放大到 300%+ 时
        // pdf.js 要重画几百毫秒，屏幕中间就是一整块白 —— 用户说的「往上一滑就白屏」。
        const buffer = document.createElement('canvas')
        buffer.width = Math.round(viewport.width)
        buffer.height = Math.round(viewport.height)
        const seq = ++paintSeq
        const trace = (window as unknown as { __ZLK_PDF_TRACE?: unknown[] }).__ZLK_PDF_TRACE
        if (trace) trace.push({ index, cssWidth, seq, buffer: [buffer.width, buffer.height] })
        // 同一页可能有多次重画在排队：旧的必须取消，否则慢的那次最后落地，
        // 会把已经放大的页面覆盖成小尺寸画面（双页 200% 只剩左边一条就是这个）。
        render?.cancel()
        render = target.render({ canvas: buffer, viewport } as Parameters<typeof target.render>[0])
        void render.promise.then(() => {
          if (!live || seq !== paintSeq) return
          if (trace) {
            try {
              const data = buffer.getContext('2d')!.getImageData(0, 0, buffer.width, buffer.height).data
              let maxX = -1
              for (let y = 0; y < buffer.height; y += 4) for (let x = 0; x < buffer.width; x += 4) {
                const at = (y * buffer.width + x) * 4
                if (data[at] < 240 || data[at + 1] < 240 || data[at + 2] < 240) { if (x > maxX) maxX = x }
              }
              trace.push({ index, cssWidth, seq, bufferMaxX: maxX })
            } catch { /* 忽略 */ }
          }
          element.width = buffer.width
          element.height = buffer.height
          element.style.height = 'auto'
          element.getContext('2d')?.drawImage(buffer, 0, 0)
          // 只有真正画上屏才算 painted。旧代码在 render.promise 前就置 true，
          // 首次失败后同宽度不再重试，用户看到的就是永久白页。
          element.dataset.painted = '1'
          setFailed(false)
          if (trace) trace.push({ index, cssWidth, seq, drawn: [element.width, element.height] })
        }).catch(error => {
          const name = (error as { name?: string } | null)?.name
          if (live && seq === paintSeq && name !== 'RenderingCancelledException') {
            setFailed(true)
            console.error('PDF 页面渲染失败', index, String(error))
          }
        })
      }
      // 有旧位图才防抖；第一次必须立刻画，否则遮罩撤掉会看到 110ms 空白。
      if (element.dataset.painted === '1') timer = setTimeout(paint, 110)
      else paint()
    })().catch(error => {
      const name = (error as { name?: string } | null)?.name
      if (live && name !== 'RenderingCancelledException') {
        setFailed(true)
        console.error('PDF 页面渲染失败', index, String(error))
      }
    })
    return () => { live = false; if (timer) clearTimeout(timer); render?.cancel() }
  }, [pdf, index, width, attempt])
  return <AnnotationLayer documentId={documentId} page={index} tool={tool} color={color} width={strokeWidth} onInteract={onInteract}>
    <canvas ref={canvas} />
    {failed && <div className="pdf-page-error" role="alert">
      <b>这一页没渲染出来</b>
      <small>文件可能损坏，或者刚才内存不够。</small>
      <button type="button" onClick={event => { event.stopPropagation(); setAttempt(value => value + 1) }}>重试这一页</button>
    </div>}
  </AnnotationLayer>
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
  const pageInputFocused = useRef(false)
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
    // 从单页第 4 页切双页时，先同步归到 3-4 这一屏，别先渲染 4-5 再被 effect 改回来：
    // 那一帧的空档会让用户/门禁量到错误的页组，也真的会闪一下。
    if (next === 'double' && pdf) setPage(current => spreadStartFor(current, pdf.numPages))
    // 换版式后页面的宽高都变了，旧 scrollTop 会落在新布局的中间（双页尤其明显：
    // 一进双页就直接是半页，上面一截看不到）。版式切换一律回到当前页顶部。
    requestAnimationFrame(() => {
      const element = stage.current
      if (!element) return
      element.scrollTop = 0
      // 横向前后由 [mode,page] 的 layout effect 归零；这里再写一次会在用户刚切版式
      // 就横滑时把位移抢回 0，表现是「第一下怎么滑都不动」。
    })
  }, [pdf])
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
  const go = useCallback((next: number) => {
    interacted.current = true
    // 页码只接受整数：输入 1.5 或 NaN 不能把 page 状态写坏。
    const target = Math.max(1, Math.min(total, Math.floor(Number(next) || 1)))
    const applied = mode === 'double' ? spreadStartFor(target, total) : target
    if (mode === 'scroll') scrollToPage(target)
    setPage(applied)
    return applied
  }, [total, mode])
  /**
   * 缩放锚点：只有一份实现——比例锚。
   *
   * 页面宽度和 zoom 成正比，所以「放大后该滚到哪」不用等重排完再补：
   *   scroll' = (scroll + 手指 - 内容起点) × 比例 + 内容起点' - 手指
   * 在 useLayoutEffect 里、浏览器绘制之前写一次就位。
   *
   * 以前是「先 setZoom 画一帧，再用 rAF + 定时器一点点把滚动拉回去」：
   * 用户先看到内容跳到左上角，再被拽回来——双页最明显，因为 flex 安全居中
   * 在内容超过舞台的瞬间会从居中切成顶对齐，那一段位移增量法永远补不回来。
   */
  const ratioAnchor = useRef<{ fx: number; fy: number; scrollLeft: number; scrollTop: number; startX: number; startY: number; r: number; w: number; fw: number; fh: number } | null>(null)
  /** 缩放刚发生、页面宽度还在异步重算的这段时间：禁止「自动居中内容」插一脚，否则会把锚点拽走 */
  const zoomSettling = useRef(false)
  const zoomSettleTimer = useRef(0)
  useLayoutEffect(() => {
    const anchor = ratioAnchor.current
    const stageElement = stage.current
    if (!anchor || !stageElement) return
    const selector = mode === 'double' ? '.pdf-spread' : mode === 'scroll' ? '.pdf-scroll' : '.pdf-page-wrap'
    const target = stageElement.querySelector<HTMLElement>(selector)
    if (!target) { ratioAnchor.current = null; return }
    const stageRect = stageElement.getBoundingClientRect()
    // 单页的宽度是异步算出来的，且状态更新那一帧 getBoundingClientRect 还可能拿到旧值。
    // 不停一小会儿：等真实新宽度出现后再补锚点，最多等 12 帧，超时就放弃。
    let tries = 12
    const applyAnchor = () => {
      if (ratioAnchor.current !== anchor) return
      const rect = target.getBoundingClientRect()
      if (Math.abs(rect.width - anchor.w) < 0.5) {
        tries -= 1
        if (tries > 0) { requestAnimationFrame(applyAnchor); return }
      }
      // 新布局下内容在滚动坐标系里的起点（居中时 > 0，超出时就是内边距）
      const startX = rect.left - stageRect.left + stageElement.scrollLeft
      const startY = rect.top - stageRect.top + stageElement.scrollTop
      // 用「焦点在页面里的相对位置」补，而不是乘缩放倍率：
      // 单页 100%→110% 时内容包围盒会同时放大，宽度变化不等于 1.1，乘倍率必偏。
      stageElement.scrollLeft = startX + anchor.fw * rect.width - anchor.fx
      stageElement.scrollTop = startY + anchor.fh * rect.height - anchor.fy
      // 留到下一帧再清：同一批 effect 里的其它逻辑还要靠它判断「这次是缩放，别居中」
      requestAnimationFrame(() => { if (ratioAnchor.current === anchor) ratioAnchor.current = null })
    }
    applyAnchor()
  }, [zoom, mode, singleWidth])
  /**
   * 兜底：缩放或换版式后，如果当前页整个被滚出舞台（连续滚动落在页缝里最典型），
   * 直接把最近的一页拉回左上角。宁可贴边，也不能让用户对着一屏白。
   */
  useEffect(() => {
    const stageElement = stage.current
    if (!stageElement) return
    const frame = requestAnimationFrame(() => {
      if (ratioAnchor.current) return
      const stageRect = stageElement.getBoundingClientRect()
      const pages = mode === 'scroll'
        ? Array.from(stageElement.querySelectorAll<HTMLElement>('.pdf-scroll-page'))
        : Array.from(stageElement.querySelectorAll<HTMLElement>(mode === 'double' ? '.pdf-spread' : '.pdf-page-wrap'))
      if (!pages.length) return
      const visible = pages.some(page => {
        const rect = page.getBoundingClientRect()
        return rect.right > stageRect.left + 4 && rect.left < stageRect.right - 4 && rect.bottom > stageRect.top + 4 && rect.top < stageRect.bottom - 4
      })
      if (visible) return
      const nearest = pages
        .map(page => ({ page, distance: Math.abs(page.getBoundingClientRect().top - stageRect.top) }))
        .sort((a, b) => a.distance - b.distance)[0].page
      const rect = nearest.getBoundingClientRect()
      stageElement.scrollLeft += rect.left - stageRect.left - 8
      stageElement.scrollTop += rect.top - stageRect.top - 8
    })
    return () => cancelAnimationFrame(frame)
  }, [zoom, mode, page])
  const zoomTo = (next: number, clientX?: number, clientY?: number) => {
    const value = Math.max(50, Math.min(400, next))
    if (value === zoom) {
      // 已经在 100% 时再点「页宽/适应窗口」也要能回到第一页左边，不能因为状态没变就什么都不做。
      if (mode === 'double' && value === 100 && stage.current) stage.current.scrollLeft = 0
      return
    }
    // 双页回到 100% 时直接展示左边第一页，不再按上一帧的焦点补锚点（会停在中缝）。
    if (mode === 'double' && value === 100) ratioAnchor.current = null
    const stageElement = stage.current
    const selector = mode === 'double' ? '.pdf-spread' : mode === 'scroll' ? '.pdf-scroll' : '.pdf-page-wrap'
    const target = stageElement?.querySelector<HTMLElement>(selector)
    if (stageElement && target) {
      const stageRect = stageElement.getBoundingClientRect()
      const rect = target.getBoundingClientRect()
      if (rect.width > 1 && rect.height > 1) {
        const startX = rect.left - stageRect.left + stageElement.scrollLeft
        const startY = rect.top - stageRect.top + stageElement.scrollTop
        const fx = (typeof clientX === 'number' ? clientX : stageRect.left + stageElement.clientWidth / 2) - stageRect.left
        const fy = (typeof clientY === 'number' ? clientY : stageRect.top + stageElement.clientHeight / 2) - stageRect.top
        ratioAnchor.current = {
          fx,
          fy,
          scrollLeft: stageElement.scrollLeft,
          scrollTop: stageElement.scrollTop,
          startX,
          startY,
          r: value / zoom,
          w: rect.width,
          fw: (stageElement.scrollLeft + fx - startX) / rect.width,
          fh: (stageElement.scrollTop + fy - startY) / rect.height,
        }
      }
    }
    zoomSettling.current = true
    if (zoomSettleTimer.current) window.clearTimeout(zoomSettleTimer.current)
    zoomSettleTimer.current = window.setTimeout(() => { zoomSettling.current = false }, 1200)
    setZoom(value)
  }
  // 翻页 / 换版式时丢掉旧锚点，别把新页面硬拽回上一屏的位置
  useEffect(() => {
    ratioAnchor.current = null
  }, [page, mode])
  // 双页的一屏两页：上一屏 / 下一屏都按「屏」走，不再一页一页挪
  const nextTarget = nextPageTarget(mode, page, total)
  const prevTarget = prevPageTarget(mode, page)
  const canNext = Boolean(pdf) && nextTarget > page && nextTarget <= total
  const canPrev = Boolean(pdf) && page > 1

  // 输入框允许先敲字，回车 / 失焦才跳，避免输入 "1" 的瞬间就翻到第一页
  useEffect(() => { if (!pageInputFocused.current) setPageInput(String(page)) }, [page])
  const commitPageInput = () => {
    if (!pageInput.trim()) { setPageInput(String(page)); return }
    const parsed = Number(pageInput)
    if (!Number.isFinite(parsed)) { setPageInput(String(page)); return }
    // 输 0、999 或 1.5 时 go() 会夹到合法页；输入框必须跟着显示真正落地的页码，
    // 否则当前页没变化时（比如已经第 1 页又输 0）会一直停在错误数字上。
    setPageInput(String(go(parsed)))
  }
  useEffect(() => {
    if (mode === 'double' && pdf) setPage(current => spreadStartFor(current, pdf.numPages))
  }, [mode, pdf])
  // 换屏后双页的 scrollLeft 可能还停在上一次平移的中间位置，第一页文字会跑到屏幕外。
  // 每到一个新 spread 都先回到最左，用户再自己横滑看第二页；不能延迟重置，
  // 否则用户刚滑到第二页就被 220ms 后的定时器拽回左边。
  useLayoutEffect(() => {
    if (mode !== 'double') return
    const stageElement = stage.current
    if (stageElement) stageElement.scrollLeft = 0
  }, [mode, page])

  // 从放大退回 100% 时，缩放锚点最多补 12 帧；等它补完再落一次左对齐。
  // 只跟 zoom 走，不跟 page，避免换页后把用户刚平移的位置抢回去。
  useLayoutEffect(() => {
    if (mode !== 'double' || zoom !== 100) return
    const stageElement = stage.current
    if (!stageElement) return
    stageElement.scrollLeft = 0
    const timer = window.setTimeout(() => { stageElement.scrollLeft = 0 }, 220)
    return () => window.clearTimeout(timer)
  }, [mode, zoom])

  /** 单页 / 双页：猛力横滑整屏翻页。双页一次两页，连续滚动不抢手势。
   *  手指往左划 = 下一屏（跟微信读书、GoodNotes 一致），往右划 = 上一屏。 */
  const swipeStart = useRef<{ x: number; y: number; lastX: number; lastY: number; time: number; atLeft: boolean; atRight: boolean; pastLeft: boolean; pastRight: boolean } | null>(null)
  // 一次翻页后短暂上锁：安卓 WebView 偶尔会把一次快速滑动拆成两套事件，
  // 不锁就会连翻两屏；320ms 比人手第二次滑动短，不影响正常连翻。
  const lastFlipAt = useRef(0)
  const FLIP_LOCK_MS = 320
  // 双指缩放：记录起手两指距离和当时比例，移动时按比例跟手。
  const pinchStart = useRef<{ distance: number; zoom: number } | null>(null)
  const touchDistance = (touches: React.TouchList) => {
    const first = touches[0]
    const second = touches[1]
    if (!first || !second) return 0
    return Math.hypot(second.clientX - first.clientX, second.clientY - first.clientY)
  }
  const beginSwipe = (x: number, y: number) => {
    if (flipLocked(lastFlipAt.current, performance.now(), FLIP_LOCK_MS)) return
    const stageElement = stage.current
    const edges = stageElement
      ? swipeEdges(stageElement.scrollLeft, stageElement.scrollWidth, stageElement.clientWidth)
      : { overflow: false, atStart: true, atEnd: true }
    swipeStart.current = {
      x, y, lastX: x, lastY: y, time: performance.now(),
      // 起手时是否已经顶在某一边：只有「在边上还继续往外划」才算翻页，不然平移到边就会误翻
      atLeft: edges.atStart,
      atRight: edges.atEnd,
      pastLeft: false,
      pastRight: false,
    }
  }
  const moveSwipe = (x: number, y: number) => {
    const start = swipeStart.current
    if (!start) return
    start.lastX = x
    start.lastY = y
  }
  /** 拖到边缘后继续外拉，记下“这次确实想翻”；不能只看起手，否则一次长拖永远翻不了。 */
  const markPastEdge = (x: number, y: number) => {
    const start = swipeStart.current
    const stageElement = stage.current
    if (!start || !stageElement) return
    const edges = swipeEdges(stageElement.scrollLeft, stageElement.scrollWidth, stageElement.clientWidth)
    const past = pastEdge(x - start.x, y - start.y, edges)
    if (past.pastStart) start.pastLeft = true
    if (past.pastEnd) start.pastRight = true
  }
  const finishSwipe = (endX?: number, endY?: number) => {
    const start = swipeStart.current
    swipeStart.current = null
    if (!start || mode === 'scroll') return
    // 用最后一次移动的坐标：浏览器中途把手指信号收走（pointercancel）时，事件坐标可能是 0
    const dx = (typeof endX === 'number' ? endX : start.lastX) - start.x
    const dy = (typeof endY === 'number' ? endY : start.lastY) - start.y
    const elapsed = Math.max(1, performance.now() - start.time)
    const stageElement = stage.current
    const edges = stageElement
      ? swipeEdges(stageElement.scrollLeft, stageElement.scrollWidth, stageElement.clientWidth)
      : { overflow: false, atStart: true, atEnd: true }
    const action = decideSwipe({
      dx, dy, elapsed,
      overflow: edges.overflow,
      startAtStart: start.atLeft,
      startAtEnd: start.atRight,
      pastStart: start.pastLeft,
      pastEnd: start.pastRight,
      canPrev,
      canNext,
    })
    if (action === 'next') {
      lastFlipAt.current = performance.now()
      go(nextTarget)
    } else if (action === 'prev') {
      lastFlipAt.current = performance.now()
      go(prevTarget)
    }
  }
  /** 系统把手势收走（来电、通知栏、浏览器判定为纵向滚动）：只清理，不翻页。 */
  const cancelSwipe = () => {
    pinchStart.current = null
    swipeStart.current = null
  }
  const canStartSwipe = (target: EventTarget | null) => {
    if (!pdf || mode === 'scroll') return false
    return !(target as HTMLElement | null)?.closest('button, input, textarea, .annotation-overlay:not(.is-idle)')
  }
  const onStagePointerDown = (event: React.PointerEvent<HTMLDivElement>) => {
    interacted.current = true
    // 触摸交给下面的 touch 事件；pointerType 在部分 WebView 会是空串，
    // 所以这里只放行明确的鼠标/触控笔，不能只排除 'touch'。
    if (event.pointerType !== 'mouse' && event.pointerType !== 'pen') return
    if (!canStartSwipe(event.target)) return
    event.currentTarget.setPointerCapture(event.pointerId)
    beginSwipe(event.clientX, event.clientY)
  }
  const onStagePointerMove = (event: React.PointerEvent<HTMLDivElement>) => {
    if (event.pointerType !== 'mouse' && event.pointerType !== 'pen') return
    const start = swipeStart.current
    const stageElement = stage.current
    if (start && stageElement && stageElement.scrollWidth > stageElement.clientWidth + 8) {
      stageElement.scrollLeft -= event.clientX - start.lastX
    }
    moveSwipe(event.clientX, event.clientY)
    markPastEdge(event.clientX, event.clientY)
  }
  const onStageTouchStart = (event: React.TouchEvent<HTMLDivElement>) => {
    interacted.current = true
    // 两指按下先进入缩放，别再当横滑翻页
    if (event.touches.length >= 2) {
      pinchStart.current = { distance: Math.max(1, touchDistance(event.touches)), zoom }
      swipeStart.current = null
      return
    }
    if (!canStartSwipe(event.target)) {
      swipeStart.current = null
      return
    }
    const touch = event.touches[0]
    if (touch) beginSwipe(touch.clientX, touch.clientY)
  }
  const onStageTouchMove = (event: React.TouchEvent<HTMLDivElement>) => {
    // 双指缩放：按两指距离相对起手距离换比例，50%–180% 与按钮同一区间
    if (event.touches.length >= 2 && pinchStart.current) {
      const distance = touchDistance(event.touches)
      if (distance > 0) {
        const next = Math.max(50, Math.min(400, Math.round(pinchStart.current.zoom * distance / pinchStart.current.distance)))
        const first = event.touches[0]
        const second = event.touches[1]
        if (next !== zoom && first && second) zoomTo(next, (first.clientX + second.clientX) / 2, (first.clientY + second.clientY) / 2)
      }
      return
    }
    const touch = event.touches[0]
    if (touch) {
      const start = swipeStart.current
      const stageElement = stage.current
      // 页面比舞台宽就自己管横移：浏览器只负责竖向滚动，横向由手指直接推 scrollLeft，松手才不会 touchcancel
      if (start && stageElement && stageElement.scrollWidth > stageElement.clientWidth + 8) {
        stageElement.scrollLeft -= touch.clientX - start.lastX
      }
      moveSwipe(touch.clientX, touch.clientY)
      markPastEdge(touch.clientX, touch.clientY)
    }
  }
  const onStageTouchEnd = (event: React.TouchEvent<HTMLDivElement>) => {
    // 缩放收尾：两指里抬起一根时不要顺手触发翻页
    if (pinchStart.current) {
      if (event.touches.length < 2) pinchStart.current = null
      return
    }
    const touch = event.changedTouches[0]
    finishSwipe(touch?.clientX, touch?.clientY)
  }
  const cancelStageTouch = () => {
    // 浏览器判定成纵向滚动时也会发 touchcancel；这里如果调 finishSwipe，
    // 用户只是上下滑，却被最后一帧的横向位移带翻页。取消就是取消。
    cancelSwipe()
  }

  /** 提交 PDF 密码：对了 pdfjs 继续解析；错了它会再回调 onPassword 并把错误提示打开 */
  const submitPassword = () => {
    if (!passwordInput) return
    passwordCallback.current?.(passwordInput)
    setPasswordInput('')
    setNeedPassword(false)
  }

  /** 连续滚动：把某页滚到舞台顶部（随后 900ms 内不反向用滚动位置更新页码） */
  function scrollToPage(target: number) {
    const stageElement = stage.current
    const element = stageElement?.querySelector<HTMLElement>(`.pdf-scroll-page[data-page="${target}"]`)
    if (!element || !stageElement) return
    scrollLock.current = Date.now() + 900
    // 不能 scrollIntoView：它会把页面顶到舞台 padding 外面，页顶钻到悬浮工具栏下面，
    // 还可能连带滚动外层祖先。只滚 .pdf-stage，并手动扣掉顶部 52px。
    const stageRect = stageElement.getBoundingClientRect()
    const top = element.getBoundingClientRect().top - stageRect.top + stageElement.scrollTop - STAGE_PAD_TOP
    stageElement.scrollTo({ top: Math.max(0, top), behavior: 'smooth' })
  }

  /** 连续滚动：滚停下来后，把「最靠近舞台顶部的那一页」当作当前页（缩略图 / 页码跟着变） */
  function syncPageFromScroll() {
    const element = stage.current
    if (!element || Date.now() < scrollLock.current) return
    const stageRect = element.getBoundingClientRect()
    const anchor = stageRect.top + STAGE_PAD_TOP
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
  useEffect(() => () => { if (zoomSettleTimer.current) window.clearTimeout(zoomSettleTimer.current) }, [])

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
          // localStorage 可能被旧版本/手改写成 0、NaN、999，必须先夹到 50–400。
          const savedZoom = Number(saved.zoom)
          if (Number.isFinite(savedZoom)) setZoom(Math.max(50, Math.min(400, savedZoom)))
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
    if (!stageElement) return
    // 连续滚动时舞台里有很多 canvas；以前取 querySelector('canvas') 永远拿第 1 页，
    // 滚到第 20 页再缩放会按第 1 页坐标居中，画面直接飞走。现在取离视口中心最近的那张。
    requestAnimationFrame(() => {
      const stageRect = stageElement.getBoundingClientRect()
      const centerX0 = stageRect.left + stageElement.clientWidth / 2
      const centerY0 = stageRect.top + stageElement.clientHeight / 2
      const canvases = Array.from(stageElement.querySelectorAll<HTMLCanvasElement>('canvas'))
      const element = canvases.sort((a, b) => {
        const ar = a.getBoundingClientRect()
        const br = b.getBoundingClientRect()
        const ad = Math.hypot(ar.left + ar.width / 2 - centerX0, ar.top + ar.height / 2 - centerY0)
        const bd = Math.hypot(br.left + br.width / 2 - centerX0, br.top + br.height / 2 - centerY0)
        return ad - bd
      })[0]
      if (!element) return
      const canvasRect = element.getBoundingClientRect()
      const centerX = canvasRect.left + (bounds ? (bounds.x + bounds.w / 2) : 0.5) * canvasRect.width
      const centerY = canvasRect.top + (bounds ? (bounds.y + bounds.h / 2) : 0.5) * canvasRect.height
      stageElement.scrollLeft += centerX - centerX0
      stageElement.scrollTop += centerY - centerY0
    })
  }, [])

  // 单页模式的宽度：100% 即「适应」，先把整页塞进窗口，再按内容包围盒二次放大（最多 2.6 倍）
  useEffect(() => {
    if (!pdf || !box.w) return
    let live = true
    void (async () => {
      const target = await pdf.getPage(page)
      const base = target.getViewport({ scale: 1 })
      // 舞台有内边距（上 56 给悬浮工具栏、下 76 给缩放条、左右 12）。以前按 clientWidth/Height
      // 直接算「适应窗口」，页面实际比可视区还大一圈，一打开就贴顶、左右被切。
      const fit = fitScale(STAGE_FIT_W(box.w), box.h, base.width, base.height)
      const bounds = contentFit ? await measureContent(pdf, page) : null
      if (!live) return
      let magnify = 1
      // 100% 就是「整页可见」，不再按内容包围盒二次放大：以前 100% 会把页面撑到 415px，
      // 比 390 的屏幕还宽，右边文字被切掉一截，用户看到的就是「还没放大就被裁」。
      // 100%→120% 之间把「裁白边放大」平滑接进来，避免 100% 和 110% 之间尺寸突然跳变、缩放锚点漂走。
      if (bounds && bounds.w > 0.05 && bounds.h > 0.05) {
        const pageW = fit * base.width
        const pageH = fit * base.height
        const widthRatio = STAGE_FIT_W(box.w) / Math.max(1, pageW * bounds.w)
        const heightRatio = box.h / Math.max(1, pageH * bounds.h)
        const raw = Math.max(1, Math.min(2.6, Math.min(widthRatio, heightRatio)))
        const ramp = Math.min(1, Math.max(0, (zoom - 100) / 20))
        magnify = 1 + (raw - 1) * ramp
      }
      centerBounds.current = bounds
      if (live) setSingleWidth(Math.max(120, Math.round(base.width * fit * magnify * zoom / 100)))
    })().catch(error => { if (live) setError(String(error)) })
    return () => { live = false }
  }, [pdf, page, zoom, box.w, box.h, contentFit, measureContent])

  useEffect(() => {
    // 缩放有自己的锚点校正；再让「居中内容」插一脚会把用户正在看的位置拽走
    if (mode === 'single' && singleWidth && !ratioAnchor.current && !zoomSettling.current) centerOnContent(centerBounds.current)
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
      if (event.key === 'ArrowLeft' && canPrev) { event.preventDefault(); go(prevTarget) }
      if (event.key === 'ArrowRight' && canNext) { event.preventDefault(); go(nextTarget) }
      // 空格翻页（Shift+空格往回），桌面读 PDF 的习惯；输入框里的空格上面已经放过了
      if (event.key === ' ' && !event.repeat) {
        // 焦点在按钮/链接上时空格是「按下这个按钮」，不能再抢成翻页。
        if (target?.closest('button, a[href], [role="button"]')) return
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
  // 双页在竖屏手机上不再硬塞两页 174px：一页按整条可用宽铺满，右边露出 8px 的下一页当提示，
  // 横滑平移、顶到边缘再滑翻屏。要两页同时看全的只有横屏/平板，竖屏那样必然小到看不清。
  const DOUBLE_PEEK = 8
  const doubleWidth = Math.round(Math.max(120, STAGE_FIT_W(box.w) - SPREAD_GAP - DOUBLE_PEEK) * zoom / 100)
  const scrollWidth = Math.round(STAGE_FIT_W(box.w) * zoom / 100)
  const doubleOverflow = mode === 'double' && box.w > 0 && doubleWidth * 2 + SPREAD_GAP > STAGE_FIT_W(box.w) + 8
  const pagerMax = mode === 'double' && pdf ? spreadStartFor(pdf.numPages, pdf.numPages) : (pdf?.numPages ?? 1)
  return <div className={`pdf-reader mode-${mode}${showThumbs ? '' : ' thumbs-hidden'}${contentFit && zoom === 100 && mode === 'single' ? ' is-fillfit' : ''}${zoom > 100 || doubleOverflow ? ' is-zoomed' : ''}`}>
    {needPassword && <div className="pdf-password-gate" role="dialog" aria-modal="true" aria-label="输入 PDF 密码">
      <div className="pdf-password-card">
        <b>这份 PDF 设了打开密码</b>
        <p>输入密码后才能查看内容</p>
        <input type="password" value={passwordInput} placeholder="输入密码" autoFocus onChange={event => setPasswordInput(event.target.value)} onKeyDown={event => { if (event.key === 'Enter') submitPassword() }} />
        {passwordWrong && <small role="alert">密码不对，再试一次</small>}
        <button className="button" disabled={!passwordInput} onClick={submitPassword}>打开</button>
      </div>
    </div>}
    {loading && !needPassword && <OpeningOverlay />}
    <aside className="pdf-thumbnails" ref={thumbs} aria-label="页面预览" />
    <div className="pdf-workspace">
      <header className="pdf-toolbar">
        <div className="pdf-page-nav" role="group" aria-label="翻页">
          <button className="pdf-page-step" aria-label="上一页" disabled={!canPrev} onClick={() => go(prevTarget)}><ChevronLeft size={18} /></button>
          <label className="pdf-page-count">
            <input aria-label="当前页码" inputMode="numeric" value={pageInput} disabled={!pdf}
              onFocus={event => { pageInputFocused.current = true; event.currentTarget.select() }}
              onChange={event => setPageInput(event.target.value.replace(/[^\d]/g, ''))}
              onKeyDown={event => {
                if (event.key === 'Enter') { event.preventDefault(); commitPageInput(); event.currentTarget.blur() }
                if (event.key === 'Escape') { setPageInput(String(page)); event.currentTarget.blur() }
              }}
              onBlur={() => { pageInputFocused.current = false; commitPageInput() }} />
            <span className="pdf-page-sep">/</span>
            <span className="pdf-page-total">{pdf?.numPages ?? '—'}</span>
          </label>
          <button className="pdf-page-step" aria-label="下一页" disabled={!canNext} onClick={() => go(nextTarget)}><ChevronRight size={18} /></button>
        </div>
        <div className="pdf-mode-switch" role="tablist" aria-label="页面布局">{([['single', '单页'], ['double', '双页'], ['scroll', '连续滚动']] as [ReaderMode, string][]).map(([id, label]) => <button key={id} role="tab" aria-selected={mode === id} className={mode === id ? 'active' : ''} onClick={() => setMode(id)}>{label}</button>)}</div>
        <div className="pdf-zoom"><button aria-label="缩小" onClick={() => zoomTo(zoom - 10)}><Minus size={15} /></button><span title={mode === 'single' ? '100% = 填满内容' : '100% = 页宽等于舞台宽'}>{zoom === 100 ? (mode === 'single' ? (contentFit ? '填满' : '整页') : '页宽') : `${zoom}%`}</span><button aria-label="放大" onClick={() => zoomTo(zoom + 10)}><Plus size={15} /></button><button aria-label="适应窗口" title="回到 100%" onClick={() => zoomTo(100)}><RotateCcw size={15} /></button></div>
        <button className="pdf-thumbs-toggle pdf-fit-toggle" aria-label="内容填满" aria-pressed={contentFit} title={contentFit ? '按内容填满' : '整页显示'} onClick={() => setContentFit(value => !value)}><Maximize size={15} /></button>
        <button className="pdf-thumbs-toggle pdf-thumb-toggle" aria-label="页面缩略图" aria-pressed={showThumbs} title="页面缩略图" onClick={() => setShowThumbs(value => !value)}><List size={15} /></button>
      </header>
      <div className="pdf-stage" ref={stage} onScroll={mode === 'scroll' ? onStageScroll : undefined}
        onWheel={() => { interacted.current = true }}
        onPointerDown={onStagePointerDown} onPointerMove={onStagePointerMove} onPointerUp={event => { if (event.pointerType === 'mouse' || event.pointerType === 'pen') finishSwipe() }} onPointerCancel={cancelSwipe}
        onTouchStart={onStageTouchStart} onTouchMove={onStageTouchMove} onTouchEnd={onStageTouchEnd} onTouchCancel={cancelStageTouch}>
        {mode !== 'scroll' && <button className="pdf-side-button left" aria-label="上一页" disabled={!canPrev} onClick={() => go(prevTarget)}><ChevronLeft size={23} /></button>}
        {pdf && pageProps && mode === 'single' && singleWidth > 0 && <div className="pdf-page-wrap"><PageCanvas key={page} index={page} width={singleWidth} {...pageProps} onInteract={() => setAnnotPage(page)} /></div>}
        {pdf && pageProps && mode === 'double' && box.w > 0 && <div className="pdf-spread" data-pages={spread.join(',')}>{spread.map(index => <div className="pdf-page-wrap" key={index}><PageCanvas index={index} width={spread.length === 1 ? scrollWidth : doubleWidth} {...pageProps} onInteract={() => setAnnotPage(index)} /></div>)}</div>}
        {pdf && pageProps && mode === 'scroll' && box.w > 0 && <div className="pdf-scroll" data-count={pdf.numPages}>{Array.from({ length: pdf.numPages }, (_, index) => <ScrollPage key={index + 1} index={index + 1} ratio={ratios[index] ?? 0.707} width={scrollWidth} {...pageProps} onInteract={() => setAnnotPage(index + 1)} />)}</div>}
        {mode !== 'scroll' && <button className="pdf-side-button right" aria-label="下一页" disabled={!canNext} onClick={() => go(nextTarget)}><ChevronRight size={23} /></button>}
      </div>
      <div className="pdf-zoom-float" role="group" aria-label="页面缩放">
        <button type="button" aria-label="放大" title="放大" onClick={() => zoomTo(zoom + 10)}><Plus size={16} /></button>
        <button type="button" className="pdf-zoom-float-value" aria-label="恢复 100%" title="点一下回到 100%" onClick={() => zoomTo(100)}>{zoom}%</button>
        <button type="button" aria-label="缩小" title="缩小" onClick={() => zoomTo(zoom - 10)}><Minus size={16} /></button>
        <button type="button" className={`pdf-zoom-fit${contentFit ? ' active' : ''}`} aria-label={contentFit ? '切换为整页显示' : '切换为内容填满'} aria-pressed={contentFit} title={contentFit ? '当前按内容填满，点按显示整页' : '当前整页显示，点按填满内容'} onClick={() => setContentFit(value => !value)}><Maximize size={15} /></button>
      </div>
      <div className="pdf-bottom-controls">
        <div className="pdf-tools" role="toolbar" aria-label="批注工具">{tools.map(({ id, label, icon: Icon }) => <button key={id} title={label} aria-label={label} aria-pressed={activeTool === id} className={`pdf-tool-button${activeTool === id ? ' active' : ''}`} onClick={() => setActiveTool(id)}><Icon size={17} /></button>)}</div>
        <span className="pdf-tool-separator" />
        <div className="pdf-colors">{['#f5df49', '#f1788f', '#a9d787', '#398be8'].map(value => <button key={value} className={`pdf-color-swatch${color === value ? ' active' : ''}`} style={{ '--swatch': value } as React.CSSProperties} title={`颜色 ${value}`} aria-label={`选择颜色 ${value}`} aria-pressed={color === value} onClick={() => setColor(value)} />)}</div>
        <span className="pdf-tool-separator" />
        <label className="pdf-stroke-width" title="笔迹粗细">粗细<input type="range" min={1} max={8} value={strokeWidth} onChange={event => setStrokeWidth(Number(event.target.value))} aria-label="笔迹粗细" /><span>{strokeWidth}</span></label>
        <AnnotationControls documentId={documentId} page={mode === 'double' || mode === 'scroll' ? annotPage : page} />
        <span className="pdf-tool-separator" />
        <div className="pdf-pager"><button disabled={!canPrev} onClick={() => go(1)}>首页</button><input aria-label="快速翻页" type="range" min={1} max={pagerMax} step={mode === 'double' ? 2 : 1} value={page} disabled={!pdf} onChange={event => go(Number(event.target.value))} /><span>{pdf ? `${page} / ${pdf.numPages}` : '正在打开…'}</span><button disabled={!canNext} onClick={() => go(nextTarget)}>下一页</button></div>
      </div>
    </div>
  </div>
}
