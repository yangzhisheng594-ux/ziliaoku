import { memo, useEffect, useRef, useState, type ReactNode } from 'react'
import { get, newId, put, remove, type Annotation, type Point, type Stroke } from './lib/localStore'
import { clipPolyline, eraserReach, hitsCircle } from './lib/eraserGeometry'
import { eraserRadius } from './lib/appPrefs'

export type AnnotationTool = 'select' | 'pen' | 'highlight' | 'erase'

type Snapshot = Stroke[]
const histories = new Map<string, { past: Snapshot[]; future: Snapshot[] }>()

const cloneStrokes = (strokes: Stroke[]): Stroke[] => strokes.map(stroke => ({ ...stroke, points: stroke.points.map(point => ({ ...point })) }))
function historyFor(key: string) {
  let entry = histories.get(key)
  if (!entry) { entry = { past: [], future: [] }; histories.set(key, entry) }
  return entry
}
function remember(key: string, before: Snapshot) {
  const entry = historyFor(key)
  entry.past.push(cloneStrokes(before))
  if (entry.past.length > 40) entry.past.shift()
  entry.future = []
}
function annotationKeyParts(key: string) {
  const split = key.lastIndexOf(':')
  return { documentId: key.slice(0, split), page: Number(key.slice(split + 1)) || 0 }
}
async function writeStrokes(key: string, strokes: Stroke[], existing?: Annotation) {
  const parts = existing ?? annotationKeyParts(key)
  await put('annotations', {
    id: key, documentId: parts.documentId, page: parts.page,
    strokes: cloneStrokes(strokes), updatedAt: Date.now(),
  } satisfies Annotation)
  window.dispatchEvent(new CustomEvent('annotation-changed', { detail: key }))
}

/** 撤销：优先用本次会话的快照，连橡皮擦掉的内容也能原样回来。 */
export async function undoAnnotation(key: string) {
  const target = await get<Annotation>('annotations', key)
  const current = target?.strokes ?? []
  const entry = historyFor(key)
  if (entry.past.length) {
    const previous = entry.past.pop()!
    entry.future.push(cloneStrokes(current))
    if (entry.future.length > 40) entry.future.shift()
    await writeStrokes(key, previous, target)
  } else if (current.length) {
    // 冷启动没有快照时，至少还能撤销最后一笔
    entry.future.push(cloneStrokes(current))
    await writeStrokes(key, current.slice(0, -1), target)
  }
}

/** 重做：把刚撤销 / 擦掉的内容再放回来。 */
export async function redoAnnotation(key: string) {
  const target = await get<Annotation>('annotations', key)
  const current = target?.strokes ?? []
  const entry = historyFor(key)
  if (!entry.future.length) return
  const next = entry.future.pop()!
  entry.past.push(cloneStrokes(current))
  if (entry.past.length > 40) entry.past.shift()
  await writeStrokes(key, next, target)
}

/** 同一条笔迹在两次擦除之间反复算像素坐标很浪费：按对象缓存，尺码变了才重算。 */
const scaledCache = new WeakMap<Stroke, { w: number; h: number; points: Point[] }>()
function scaledPoints(stroke: Stroke, size: { w: number; h: number }) {
  const cached = scaledCache.get(stroke)
  if (cached && cached.w === size.w && cached.h === size.h) return cached.points
  const points = stroke.points.map(item => ({ x: item.x * size.w, y: item.y * size.h }))
  scaledCache.set(stroke, { w: size.w, h: size.h, points })
  return points
}

/** 一条笔迹：memo 之后，没被碰过的笔迹不会因为别的笔迹变化而重新拼 points 字符串。 */
const StrokeLine = memo(function StrokeLine({ stroke, w, h, live = false }: { stroke: Stroke; w: number; h: number; live?: boolean }) {
  const highlight = stroke.tool === 'highlight'
  const points = stroke.points.map(p => `${(p.x * w).toFixed(1)},${(p.y * h).toFixed(1)}`).join(' ')
  return <polyline points={points} fill="none" stroke={stroke.color} strokeWidth={highlight ? stroke.width * 5 : stroke.width}
    strokeOpacity={highlight ? 0.32 : 1} strokeLinecap="round" strokeLinejoin="round" pointerEvents="none" style={live ? { opacity: 0.8 } : undefined} />
})

/**
 * GoodNotes 风格批注层：覆盖在 PDF 页面或 PPT 内容之上。
 * 笔迹使用归一化坐标保存，窗口缩放、翻页、切换全屏都不会错位；
 * 数据与 documentId + page 绑定，写在本机 IndexedDB。
 */
export function AnnotationLayer({ documentId, page = 0, tool, color, width, children, onInteract }: {
  documentId: string
  page?: number
  tool: AnnotationTool
  color: string
  width: number
  children: ReactNode
  /** 这一页上真的落了笔/擦了一笔：双页模式靠它知道撤销该撤哪一页（A02） */
  onInteract?: () => void
}) {
  const host = useRef<HTMLDivElement>(null)
  const [size, setSize] = useState({ w: 0, h: 0 })
  const [strokes, setStrokes] = useState<Stroke[]>([])
  const [drawing, setDrawing] = useState<Stroke | null>(null)
  const key = `${documentId}:${page}`
  const drawingRef = useRef<Stroke | null>(null)
  const drawingBefore = useRef<Stroke[]>([])
  const strokesRef = useRef<Stroke[]>([])
  strokesRef.current = strokes
  const eraseRef = useRef<{ before: Stroke[]; changed: boolean } | null>(null)
  // 橡皮拖动时把每帧的落点合并成一次裁剪：pointermove 一次就 setState 会明显掉帧
  const eraseFrame = useRef(0)
  const erasePending = useRef<Point | null>(null)

  useEffect(() => {
    const element = host.current
    if (!element) return
    const measure = () => setSize({ w: element.clientWidth, h: element.clientHeight })
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(element)
    return () => observer.disconnect()
  }, [])

  useEffect(() => {
    let live = true
    const load = () => void get<Annotation>('annotations', key).then(row => {
      if (!live) return
      const next = row?.strokes ?? []
      strokesRef.current = next
      setStrokes(next)
    }).catch(() => { if (live) { strokesRef.current = []; setStrokes([]) } })
    load()
    const onChange = (event: Event) => {
      // 只刷新自己这一页：连续滚动里几十个批注层同时全表扫会卡
      const detail = (event as CustomEvent<string>).detail
      if (detail && detail !== key) return
      load()
    }
    window.addEventListener('annotation-changed', onChange)
    return () => { live = false; window.removeEventListener('annotation-changed', onChange) }
  }, [key])

  useEffect(() => () => { if (eraseFrame.current) cancelAnimationFrame(eraseFrame.current) }, [])

  const persist = async (next: Stroke[], before: Stroke[]) => {
    strokesRef.current = next
    setStrokes(next)
    remember(key, before)
    await put('annotations', { id: key, documentId, page, strokes: next, updatedAt: Date.now() } satisfies Annotation)
  }

  const pointFrom = (event: React.PointerEvent<SVGSVGElement>): Point => {
    const rect = event.currentTarget.getBoundingClientRect()
    return { x: (event.clientX - rect.left) / Math.max(1, rect.width), y: (event.clientY - rect.top) / Math.max(1, rect.height) }
  }

  /** 只剪圆覆盖到的一段：一条长笔迹断成前后两截，而不是一碰就整条消失。 */
  const clipStroke = (stroke: Stroke, point: Point): Stroke[] => {
    const source = scaledPoints(stroke, size)
    const reach = eraserReach(stroke.width, stroke.tool, eraserRadius())
    return clipPolyline(source, point.x * size.w, point.y * size.h, reach).map(items => ({
      ...stroke,
      id: newId('stroke'),
      points: items.map(item => ({ x: item.x / Math.max(1, size.w), y: item.y / Math.max(1, size.h) })),
    }))
  }

  const eraseAt = (point: Point) => {
    const session = eraseRef.current
    if (!session || !size.w) return
    let changed = false
    const next = strokesRef.current.flatMap(stroke => {
      const reach = eraserReach(stroke.width, stroke.tool, eraserRadius())
      const source = scaledPoints(stroke, size)
      if (!hitsCircle(source, point.x * size.w, point.y * size.h, reach)) return [stroke]
      const clipped = clipStroke(stroke, point)
      if (clipped.length !== 1 || clipped[0].points.length !== stroke.points.length) changed = true
      return clipped
    })
    if (!changed) return
    session.changed = true
    strokesRef.current = next
    setStrokes(next)
  }

  const scheduleErase = (point: Point) => {
    erasePending.current = point
    if (eraseFrame.current) return
    eraseFrame.current = requestAnimationFrame(() => {
      eraseFrame.current = 0
      const pending = erasePending.current
      erasePending.current = null
      if (pending) eraseAt(pending)
    })
  }

  const flushErase = () => {
    if (eraseFrame.current) { cancelAnimationFrame(eraseFrame.current); eraseFrame.current = 0 }
    const pending = erasePending.current
    erasePending.current = null
    if (pending) eraseAt(pending)
  }

  const onPointerDown = (event: React.PointerEvent<SVGSVGElement>) => {
    if (tool === 'select' || !size.w) return
    event.preventDefault()
    onInteract?.()
    event.currentTarget.setPointerCapture(event.pointerId)
    const point = pointFrom(event)
    if (tool === 'erase') {
      eraseRef.current = { before: cloneStrokes(strokesRef.current), changed: false }
      eraseAt(point)
      return
    }
    const stroke: Stroke = { id: newId('stroke'), tool, color, width, points: [point] }
    drawingBefore.current = cloneStrokes(strokesRef.current)
    drawingRef.current = stroke
    setDrawing(stroke)
  }

  const onPointerMove = (event: React.PointerEvent<SVGSVGElement>) => {
    if (eraseRef.current) { scheduleErase(pointFrom(event)); return }
    const current = drawingRef.current
    if (!current) return
    const point = pointFrom(event)
    const last = current.points[current.points.length - 1]
    if (Math.hypot(point.x - last.x, point.y - last.y) < 0.002) return
    current.points.push(point)
    setDrawing({ ...current, points: [...current.points] })
  }

  const onPointerUp = () => {
    const erasing = eraseRef.current
    eraseRef.current = null
    if (erasing) {
      flushErase()
      if (erasing.changed) void persist(strokesRef.current, erasing.before)
      return
    }
    const current = drawingRef.current
    drawingRef.current = null
    setDrawing(null)
    if (current?.points.length) void persist([...strokesRef.current, current], drawingBefore.current)
  }

  return <div className="annotation-host" ref={host}>
    {children}
    <svg className={`annotation-overlay${tool === 'select' ? ' is-idle' : ''}${tool === 'erase' ? ' is-erase' : ''}`} width={size.w} height={size.h}
      onPointerDown={onPointerDown} onPointerMove={onPointerMove} onPointerUp={onPointerUp} onPointerCancel={onPointerUp} aria-label="批注画布">
      {strokes.map(stroke => <StrokeLine key={stroke.id} stroke={stroke} w={size.w} h={size.h} />)}
      {drawing && <StrokeLine stroke={drawing} w={size.w} h={size.h} live />}
    </svg>
  </div>
}

export function AnnotationControls({ documentId, page = 0, onClear }: { documentId: string; page?: number; onClear?: () => void }) {
  const key = `${documentId}:${page}`
  const undo = () => void undoAnnotation(key)
  const redo = () => void redoAnnotation(key)
  const clear = async () => {
    if (!window.confirm('清空本页所有批注？')) return
    const target = await get<Annotation>('annotations', key)
    if (target?.strokes.length) remember(key, target.strokes)
    await remove('annotations', key)
    window.dispatchEvent(new CustomEvent('annotation-changed', { detail: key }))
    onClear?.()
  }
  return <div className="annotation-controls">
    <button title="撤销上一步" aria-label="撤销上一步" onClick={undo}>撤销</button>
    <button title="重做刚撤销的内容" aria-label="重做刚撤销的内容" onClick={redo}>重做</button>
    <button title="清空本页批注" aria-label="清空本页批注" onClick={() => void clear()}>清空</button>
  </div>
}
