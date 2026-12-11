import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react'
import { Minus, Plus } from 'lucide-react'

/**
 * 非 PDF 资料的统一缩放层。
 *
 * 以前图片是裸 <img>，PPT/Word 用 @open-file-viewer 自带缩放：
 * - 自带缩放只瞄着页面顶边，放大时内容从左上角长出去；
 * - 图片和纯文本根本没有缩放；
 * - 每点一次按钮整块重排，手指捏合时一顿一顿。
 *
 * 这里统一用「外层滚动 + transform 缩放」：
 * - 100% 时按内容真实大小铺开，图片完整显示并居中；
 * - 双指缩放锚定两指中点，按钮缩放锚定屏幕中心；
 * - 手势期间只改 transform 和滚动位置，不触发 React 重渲染，所以跟手。
 *
 * PDF 不用这一层，它有自己的 canvas 分页缩放。
 */
type Kind = 'image' | 'office' | 'epub' | 'text'

const MIN = 50
const MAX = 400
const clamp = (value: number, min = MIN, max = MAX) => Math.max(min, Math.min(max, value))
const easeOut = (t: number) => 1 - Math.pow(1 - t, 3)

export function ReaderZoom({ children, kind, resetKey }: { children: ReactNode; kind: Kind; resetKey?: string }) {
  const root = useRef<HTMLDivElement>(null)
  const viewport = useRef<HTMLDivElement>(null)
  const sizer = useRef<HTMLDivElement>(null)
  const surface = useRef<HTMLDivElement>(null)
  const label = useRef<HTMLSpanElement>(null)
  const scaleRef = useRef(1)
  const fitRef = useRef(1)
  // 用户「想要」的比例。以前每点一次 +10 都是从动画中途的实际比例再 +10，
  // 连点十下就漂成 196%；窗口一 resize 还会把漂移当成新基准。目标值单独记就不漂。
  const goalRef = useRef(100)
  const baseWidth = useRef(1)
  const baseHeight = useRef(1)
  const officeSize = useRef<{ width: number; height: number } | null>(null)
  // 已经量到的「页 / 幻灯片」块数：只有块数变多（懒加载出新页）才允许更新高度，
  // 防止测量的高度和 surface 高度互相喂着长。
  const officeBlocks = useRef(0)
  const surfaceX = useRef(0)
  const surfaceY = useRef(0)
  const anim = useRef(0)
  const centerPending = useRef(true)
  const hotTimer = useRef(0)
  const hotOn = useRef(false)
  /** 手指还按在屏幕上：这段时间禁止任何“重新测量/重新布局”，否则会把变换重置成左上角 */
  const gestureOn = useRef(false)
  const [percent, setPercent] = useState(100)

  /** 只在缩放/动画期间开 GPU 合成层，结束后立刻关掉，避免长文档常驻超大纹理。 */
  const setHot = (on: boolean) => {
    const sheet = surface.current
    if (!sheet) return
    const host = root.current
    if (on) {
      if (host) host.classList.add('is-gesturing')
      if (hotOn.current) return
      hotOn.current = true
      window.clearTimeout(hotTimer.current)
      sheet.style.willChange = 'transform'
      return
    }
    if (!hotOn.current) return
    hotOn.current = false
    window.clearTimeout(hotTimer.current)
    hotTimer.current = window.setTimeout(() => {
      if (sheet) sheet.style.willChange = ''
      if (host) host.classList.remove('is-gesturing')
    }, 120)
  }

  const paintLabel = (next: number) => {
    const value = Math.round(next)
    if (label.current) label.current.textContent = `${value}%`
  }

  /** 量出 100% 时内容本身的尺寸；图片按比例完整装进屏幕，Office 按原始版式量。 */
  const measure = useCallback(() => {
    const view = viewport.current
    const sheet = surface.current
    if (!view || !sheet) return null
    const width = view.clientWidth
    const height = view.clientHeight
    if (!width || !height) return null
    if (kind === 'image') {
      const image = sheet.querySelector('img')
      const naturalWidth = image?.naturalWidth || 0
      const naturalHeight = image?.naturalHeight || 0
      if (naturalWidth > 0 && naturalHeight > 0) {
        const fit = Math.min(width / naturalWidth, height / naturalHeight)
        baseWidth.current = Math.max(1, naturalWidth * fit)
        baseHeight.current = Math.max(1, naturalHeight * fit)
      } else {
        baseWidth.current = width
        baseHeight.current = height
      }
      fitRef.current = 1
      sheet.style.width = `${baseWidth.current}px`
      sheet.style.height = `${baseHeight.current}px`
    } else if (kind === 'office') {
      // Word 走 core 的 fit:'width'：插件自己按容器宽算完纸面宽度了，
      // 外层再套一次 fit 只会越缩越小（390 的屏最后纸面只剩 317）。
      // 这里外层固定 100%，宽高交给插件和文档自然撑开，缩放只由用户百分比控制。
      const isDocx = !!sheet.querySelector('.ofv-docx-document')
      if (isDocx) {
        fitRef.current = 1
        sheet.style.width = `${width}px`
        sheet.style.height = 'auto'
        baseWidth.current = width
        baseHeight.current = Math.max(1, sheet.scrollHeight)
      } else {
      // fit:'actual' 下页面是原始尺寸（A4 通常 794×1123）。以前让 viewer 自己按宽度缩，
      // 它会在页面里塞一层 transform: scale(0.54) + origin 0 0，外层再缩放就变成双重左上角放大。
      const wide = sheet.querySelector('.ofv-docx-document, .ofv-pptx-viewer > div[data-slide-index], .ofv-sheet') as HTMLElement | null
      const tall = sheet.querySelector('.ofv-docx-document, .ofv-pptx-viewer, .ofv-sheet') as HTMLElement | null
      // 老 .doc/.ppt/.xls 走的是 core 的兼容渲染，没有上面那些熟悉的类名。
      // 这时退回量 surface 自己的滚动尺寸，否则会按“屏幕宽度”当内容宽度，
      // 一放大就算错锚点，看起来就是缩着缩着贴到左上角。
      // 只用「布局尺寸」（offsetWidth/offsetHeight，不受祖传 transform 影响）。
      // 以前把 scrollWidth 也取进 Math.max，而 surface 自己带 scale()，缩放后量到的
      // 是「缩放后的视觉宽度」，一放大就把 baseWidth 越改越大，fit 越算越小：
      // 50% 时内容被缩到屏幕外（白屏）、70% 时反而比 100% 还大（断片）就是这么来的。
      const contentWidth = wide ? wide.offsetWidth : sheet.scrollWidth || 0
      const contentHeight = Math.max(
        wide?.offsetHeight || 0,
        tall?.offsetHeight || 0,
        wide || tall ? 0 : sheet.offsetHeight || 0,
      )
      const blockCount = sheet.querySelectorAll('.ofv-docx-page-frame, .ofv-pptx-viewer > div[data-slide-index], .ofv-sheet').length
      if (!officeSize.current && contentWidth >= 200 && contentHeight > 1) {
        // 只在量到“像一页纸”的宽度时才锁定。插件刚挂载时 docx 有时只有几十 px，
        // 一旦这时锁死，之后整篇 Word 都被摆成一条 98px 的窄缝，锚点怎么算都是错的。
        officeSize.current = { width: contentWidth, height: contentHeight }
        officeBlocks.current = blockCount
      } else if (officeSize.current && blockCount > officeBlocks.current) {
        // 只有「真的多了新的一页/一张幻灯片」才更新高度。
        // 旧写法按量到的 contentHeight 增长就改，而 surface 高度又会反过来影响插件量出来的高度，
        // 两边互相喂：baseHeight 越滚越大 → 缩小时内容跑到视野外（白屏）、70% 时反而巨大（断片）。
        officeBlocks.current = blockCount
        if (contentHeight > officeSize.current.height) officeSize.current.height = Math.min(contentHeight, 200000)
      }
      if (officeSize.current) {
        baseWidth.current = officeSize.current.width + 48
        baseHeight.current = officeSize.current.height + 48
        fitRef.current = Math.min(1, width / baseWidth.current)
        if (sheet.style.width !== `${baseWidth.current}px`) sheet.style.width = `${baseWidth.current}px`
        if (sheet.style.height !== `${baseHeight.current}px`) sheet.style.height = `${baseHeight.current}px`
      } else {
        // 插件还没渲染完：先让 surface 高度自适应，等内容长出来后同步一次
        baseWidth.current = width
        sheet.style.width = `${width}px`
        sheet.style.height = 'auto'
        baseHeight.current = Math.max(1, sheet.scrollHeight)
        fitRef.current = 1
      }
      }
    } else {
      fitRef.current = 1
      baseWidth.current = width
      sheet.style.width = `${width}px`
      sheet.style.height = 'auto'
      baseHeight.current = Math.max(1, sheet.scrollHeight)
    }
    return { width, height }
  }, [kind])

  /** 按当前比例摆好内容：比屏幕小的方向居中，比屏幕大的方向从 0 开始滚。 */
  const layout = useCallback((scale: number) => {
    const view = viewport.current
    const sheet = surface.current
    const box = sizer.current
    if (!view || !sheet || !box) return
    const width = view.clientWidth
    const height = view.clientHeight
    if (!width || !height) return
    const contentWidth = baseWidth.current * scale
    const contentHeight = baseHeight.current * scale
    const offsetX = Math.max(0, (width - contentWidth) / 2)
    // 表格通常只有几行，竖着居中会顶出一大片空白；表格靠上，文档/幻灯片保持居中
    const topAlign = !!sheet.querySelector('.ofv-sheet')
    const offsetY = topAlign ? 0 : Math.max(0, (height - contentHeight) / 2)
    surfaceX.current = offsetX
    surfaceY.current = offsetY
    sheet.style.transform = `translate3d(${offsetX}px, ${offsetY}px, 0) scale(${scale})`
    box.style.width = `${Math.round(Math.max(width, contentWidth))}px`
    box.style.height = `${Math.round(Math.max(height, contentHeight))}px`
  }, [])

  const syncSize = useCallback((keepAnchor = false) => {
    const view = viewport.current
    if (!view) return
    // 捏合中不做任何重排：Word/EPUB 的内容是异步长出来的，
    // 一旦在手指按着时重排，surface 变换会被重置回原点，看起来就是“啪”地跳到左上角。
    if (gestureOn.current) return
    const width = view.clientWidth
    const height = view.clientHeight
    if (!width || !height) return
    const oldScale = scaleRef.current
    const zoomPercent = goalRef.current
    const beforeX = (view.scrollLeft + width / 2 - surfaceX.current) / oldScale
    const beforeY = (view.scrollTop + height / 2 - surfaceY.current) / oldScale
    if (!measure()) return
    const scale = Math.max(.01, zoomPercent / 100 * fitRef.current)
    scaleRef.current = scale
    layout(scale)
    if (keepAnchor) {
      view.scrollLeft = surfaceX.current + beforeX * scale - width / 2
      view.scrollTop = surfaceY.current + beforeY * scale - height / 2
    } else if (centerPending.current) {
      // 100% 时内容比屏幕宽（Word/PPT 原始页面），从中间开始看，而不是死贴左上角。
      // 内容比屏幕窄也要把 pending 关掉，否则之后每次 resize 都会重新横向居中，
      // 用户手动拖到的位置会被反复重置。
      if (view.scrollWidth > width + 2) view.scrollLeft = (view.scrollWidth - width) / 2
      view.scrollTop = 0
      centerPending.current = false
    }
    paintLabel(zoomPercent)
  }, [layout, measure])

  /**
   * 手势/动画期间只改 transform，不动滚动容器尺寸、不写 scrollLeft。
   *
   * 以前每帧都 layout()：改 sizer 宽高 → 一篇十几页的 Word 整篇重排 → 再强制读
   * scrollWidth 同步回流，手机上必然一顿一顿。现在帧内只有一次合成层变换，
   * 松手时再 commit() 一次性落定布局。
   */
  const transformTo = useCallback((next: number, focalX: number, focalY: number) => {
    const view = viewport.current
    const sheet = surface.current
    if (!view || !sheet) return
    const prev = scaleRef.current || .01
    const px = clamp(focalX, 0, view.clientWidth)
    const py = clamp(focalY, 0, view.clientHeight)
    // 锚点下的内容局部坐标（用当前这一帧的偏移和比例算，天然可递归）
    const localX = (view.scrollLeft + px - surfaceX.current) / prev
    const localY = (view.scrollTop + py - surfaceY.current) / prev
    scaleRef.current = next
    surfaceX.current = view.scrollLeft + px - localX * next
    surfaceY.current = view.scrollTop + py - localY * next
    sheet.style.transform = `translate3d(${surfaceX.current}px, ${surfaceY.current}px, 0) scale(${next})`
  }, [])

  /** 松手/动画结束：这里才写 sizer 尺寸（一次重排），并把锚点挪回手指位置。 */
  const commit = useCallback((focalX?: number, focalY?: number) => {
    const view = viewport.current
    if (!view) return
    const scale = scaleRef.current || .01
    const px = clamp(focalX ?? view.clientWidth / 2, 0, view.clientWidth)
    const py = clamp(focalY ?? view.clientHeight / 2, 0, view.clientHeight)
    const localX = (view.scrollLeft + px - surfaceX.current) / scale
    const localY = (view.scrollTop + py - surfaceY.current) / scale
    layout(scale)
    void view.scrollWidth
    view.scrollLeft = surfaceX.current + localX * scale - px
    view.scrollTop = surfaceY.current + localY * scale - py
    // 兜底：缩放落定后如果整块内容都不在视野里（曾经出现过 50% 一片白、上下滑都白），
    // 直接把滚动归零再摆一次，宁可跳一下也不能留白屏。
    requestAnimationFrame(() => {
      const sheet = surface.current
      if (!sheet) return
      const r = sheet.getBoundingClientRect()
      const v = view.getBoundingClientRect()
      const visible = r.right > v.left && r.left < v.right && r.bottom > v.top && r.top < v.bottom
      if (visible) return
      view.scrollLeft = 0
      view.scrollTop = 0
      layout(scale)
    })
  }, [layout])

  const applyScale = useCallback((value: number, focalX: number, focalY: number) => {
    const percent = clamp(value)
    goalRef.current = percent
    const next = percent / 100 * fitRef.current
    if (Math.abs(next - scaleRef.current) < 0.0005) return
    setHot(true)
    transformTo(next, focalX, focalY)
    paintLabel(percent)
  }, [transformTo])

  const stopAnimation = () => {
    if (anim.current) cancelAnimationFrame(anim.current)
    anim.current = 0
    setHot(false)
  }

  const animateTo = useCallback((target: number, focalX?: number, focalY?: number) => {
    const view = viewport.current
    if (!view) return
    stopAnimation()
    const fit = fitRef.current
    const from = fit ? scaleRef.current / fit * 100 : 100
    const to = clamp(target)
    goalRef.current = to
    const point = { x: focalX ?? view.clientWidth / 2, y: focalY ?? view.clientHeight / 2 }
    if (focalY == null && surface.current?.querySelector('.ofv-sheet')) {
      // 表格靠上显示，按钮缩放锚表格左上角，别让内容往屏幕中间飘
      const table = surface.current.querySelector('.ofv-sheet') as HTMLElement
      const tableRect = table.getBoundingClientRect()
      const viewRect = view.getBoundingClientRect()
      point.x = Math.min(view.clientWidth - 1, Math.max(0, tableRect.left - viewRect.left))
      point.y = Math.min(view.clientHeight - 1, Math.max(0, tableRect.top - viewRect.top))
    }
    const start = performance.now()
    const duration = 180
    setHot(true)
    const tick = (now: number) => {
      const t = Math.min(1, (now - start) / duration)
      const value = from + (to - from) * easeOut(t)
      transformTo(value / 100 * fit, point.x, point.y)
      paintLabel(value)
      if (t < 1) anim.current = requestAnimationFrame(tick)
      else {
        anim.current = 0
        // 落定这一帧按目标比例重算一次，抹掉动画期间量出来的一点点漂移，
        // 否则连点十次 100%→200% 会显示 196%，用户一眼就看出不对
        scaleRef.current = to / 100 * fitRef.current
        commit(point.x, point.y)
        setPercent(Math.round(to))
        setHot(false)
      }
    }
    anim.current = requestAnimationFrame(tick)
  }, [commit, transformTo])

  useEffect(() => {
    const view = viewport.current
    const sheet = surface.current
    if (!view || !sheet) return
    syncSize()
    const observer = new ResizeObserver(() => syncSize(true))
    observer.observe(view)
    // Office 的 surface 尺寸是我们自己按原始页面算的，再观察它会自己触发自己，形成死循环
    if (kind !== 'office') observer.observe(sheet)
    return () => observer.disconnect()
  }, [kind, syncSize])

  // Word/PPT 是异步渲染的，插件挂载时还量不到原始页面；多补几次测量，等它画完
  useEffect(() => {
    if (kind !== 'office') return
    const timers = [0, 120, 360, 800, 1600].map(ms => window.setTimeout(() => syncSize(true), ms))
    return () => timers.forEach(window.clearTimeout)
  }, [kind, resetKey, syncSize])

  // 图片是异步解码的：挂载时 naturalWidth 还是 0，等 load 完重新按真实比例量一次
  useEffect(() => {
    if (kind !== 'image') return
    const image = surface.current?.querySelector('img')
    if (!image) return
    const onLoad = () => syncSize(true)
    image.addEventListener('load', onLoad)
    if (image.complete && image.naturalWidth > 0) syncSize(true)
    return () => image.removeEventListener('load', onLoad)
  }, [kind, resetKey, syncSize])

  // 换资料时回到 100%，别把上一份的缩放带过去
  useEffect(() => {
    stopAnimation()
    officeSize.current = null
    officeBlocks.current = 0
    // 换资料从 100% 起：fit 也重置，否则旧文档的 fit 会把 100% 算成 170%+
    fitRef.current = 1
    scaleRef.current = 1
    goalRef.current = 100
    centerPending.current = true
    if (viewport.current) { viewport.current.scrollLeft = 0; viewport.current.scrollTop = 0 }
    if (surface.current) surface.current.style.willChange = ''
    hotOn.current = false
    setPercent(100)
    paintLabel(100)
    syncSize()
  }, [resetKey, syncSize])

  // 双指缩放：原生监听，手势期间只改 DOM，保证跟手
  useEffect(() => {
    const view = viewport.current
    if (!view) return
    let pinch: { distance: number; scale: number } | null = null
    let pending: { value: number; x: number; y: number } | null = null
    let lastPoint = { x: 0, y: 0 }
    let raf = 0
    let startGoal = goalRef.current

    const distance = (touches: TouchList) => {
      const a = touches[0]
      const b = touches[1]
      return Math.max(1, Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY))
    }
    const midpoint = (touches: TouchList) => {
      const rect = view.getBoundingClientRect()
      return {
        x: (touches[0].clientX + touches[1].clientX) / 2 - rect.left,
        y: (touches[0].clientY + touches[1].clientY) / 2 - rect.top,
      }
    }
    const flush = () => {
      raf = 0
      if (!pending) return
      const next = pending
      pending = null
      applyScale(next.value, next.x, next.y)
    }
    const onStart = (event: TouchEvent) => {
      if (event.touches.length !== 2) return
      stopAnimation()
      startGoal = goalRef.current
      // 拦住内层 Office/EPUB 阅读器自己的捏合：它只会用 origin 0 0 放大，
      // 两层一起动就是“缩着缩着跑到左上角”。这里只让外层 ReaderZoom 处理。
      event.preventDefault()
      event.stopPropagation()
      gestureOn.current = true
      pinch = { distance: distance(event.touches), scale: scaleRef.current / fitRef.current * 100 }
    }
    const onMove = (event: TouchEvent) => {
      if (!pinch || event.touches.length < 2) return
      event.preventDefault()
      event.stopPropagation()
      const point = midpoint(event.touches)
      lastPoint = point
      pending = {
        value: pinch.scale * distance(event.touches) / pinch.distance,
        x: point.x,
        y: point.y,
      }
      if (!raf) raf = requestAnimationFrame(flush)
    }
    const onEnd = (event: TouchEvent) => {
      if (!pinch || event.touches.length >= 2) return
      pinch = null
      if (raf) { cancelAnimationFrame(raf); raf = 0 }
      flush()
      // 松手才提交布局：手指在屏幕上时只走 GPU 变换，这才是「跟手」的关键
      commit(lastPoint.x, lastPoint.y)
      gestureOn.current = false
      // 手指离开后再补一次测量，把异步长出来的页高算进去（此时提交不会跳）
      syncSize(true)
      goalRef.current = scaleRef.current / fitRef.current * 100
      setPercent(Math.round(goalRef.current))
      setHot(false)
    }
    const onCancel = () => {
      // 来电/系统手势打断捏合，不能当成正常松手提交半缩放。
      // 回到手势开始前的比例，避免用户回来看到内容被卡在 137%。
      pinch = null
      pending = null
      if (raf) { cancelAnimationFrame(raf); raf = 0 }
      gestureOn.current = false
      setHot(false)
      animateTo(startGoal)
    }
    const onWheel = (event: WheelEvent) => {
      if (!event.ctrlKey && !event.metaKey) return
      event.preventDefault()
      event.stopPropagation()
      stopAnimation()
      const rect = view.getBoundingClientRect()
      animateTo(scaleRef.current / fitRef.current * 100 - event.deltaY * 0.45, event.clientX - rect.left, event.clientY - rect.top)
    }
    view.addEventListener('touchstart', onStart, { passive: false, capture: true })
    view.addEventListener('touchmove', onMove, { passive: false, capture: true })
    view.addEventListener('touchend', onEnd, true)
    view.addEventListener('touchcancel', onCancel, true)
    view.addEventListener('wheel', onWheel, { passive: false })
    return () => {
      if (raf) cancelAnimationFrame(raf)
      view.removeEventListener('touchstart', onStart, true)
      view.removeEventListener('touchmove', onMove, true)
      view.removeEventListener('touchend', onEnd, true)
      view.removeEventListener('touchcancel', onCancel, true)
      view.removeEventListener('wheel', onWheel)
    }
  }, [animateTo, applyScale, commit])

  const step = (delta: number) => {
    stopAnimation()
    animateTo(goalRef.current + delta)
  }

  return <div className={`reader-zoom is-${kind}`} ref={root}>
    <div className="reader-zoom-viewport" ref={viewport}>
      <div className="reader-zoom-sizer" ref={sizer}>
        <div className={`reader-zoom-surface is-${kind}`} ref={surface}>{children}</div>
      </div>
    </div>
    <div className="reader-zoom-float" role="group" aria-label="页面缩放">
      <button type="button" aria-label="放大" title="放大" onClick={() => step(10)}><Plus size={16} /></button>
      <button type="button" className="reader-zoom-value" aria-label="恢复 100%" title="点一下回到 100%" onClick={() => animateTo(100)}><span ref={label}>{percent}%</span></button>
      <button type="button" aria-label="缩小" title="缩小" onClick={() => step(-10)}><Minus size={16} /></button>
    </div>
  </div>
}
