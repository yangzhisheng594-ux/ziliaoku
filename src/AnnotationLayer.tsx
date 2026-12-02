import { useEffect, useRef, useState, type ReactNode } from 'react'
import { getAll, newId, put, remove, type Annotation, type Point, type Stroke } from './lib/localStore'

export type AnnotationTool = 'select' | 'pen' | 'highlight' | 'erase'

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
    const load = () => void getAll<Annotation>('annotations').then(rows => {
      if (!live) return
      setStrokes(rows.find(item => item.id === key)?.strokes ?? [])
    }).catch(() => { if (live) setStrokes([]) })
    load()
    window.addEventListener('annotation-changed', load)
    return () => { live = false; window.removeEventListener('annotation-changed', load) }
  }, [key])

  const persist = async (next: Stroke[]) => {
    setStrokes(next)
    await put('annotations', { id: key, documentId, page, strokes: next, updatedAt: Date.now() } satisfies Annotation)
  }

  const pointFrom = (event: React.PointerEvent<SVGSVGElement>): Point => {
    const rect = event.currentTarget.getBoundingClientRect()
    return { x: (event.clientX - rect.left) / Math.max(1, rect.width), y: (event.clientY - rect.top) / Math.max(1, rect.height) }
  }

  const onPointerDown = (event: React.PointerEvent<SVGSVGElement>) => {
    if (tool === 'select' || !size.w) return
    event.preventDefault()
    onInteract?.()
    event.currentTarget.setPointerCapture(event.pointerId)
    const point = pointFrom(event)
    if (tool === 'erase') {
      const threshold = 0.022
      const hit = [...strokes].reverse().find(stroke => stroke.points.some(p => Math.hypot(p.x - point.x, p.y - point.y) < threshold))
      if (hit) void persist(strokes.filter(stroke => stroke.id !== hit.id))
      return
    }
    const stroke: Stroke = { id: newId('stroke'), tool, color, width, points: [point] }
    drawingRef.current = stroke
    setDrawing(stroke)
  }

  const onPointerMove = (event: React.PointerEvent<SVGSVGElement>) => {
    const current = drawingRef.current
    if (!current) return
    const point = pointFrom(event)
    const last = current.points[current.points.length - 1]
    if (Math.hypot(point.x - last.x, point.y - last.y) < 0.002) return
    current.points.push(point)
    setDrawing({ ...current, points: [...current.points] })
  }

  const onPointerUp = () => {
    const current = drawingRef.current
    drawingRef.current = null
    setDrawing(null)
    if (current?.points.length) void persist([...strokes, current])
  }

  const renderStroke = (stroke: Stroke, live = false) => {
    const highlight = stroke.tool === 'highlight'
    const points = stroke.points.map(p => `${(p.x * size.w).toFixed(1)},${(p.y * size.h).toFixed(1)}`).join(' ')
    return <polyline key={stroke.id} points={points} fill="none" stroke={stroke.color} strokeWidth={highlight ? stroke.width * 5 : stroke.width}
      strokeOpacity={highlight ? 0.32 : 1} strokeLinecap="round" strokeLinejoin="round" pointerEvents="none" style={live ? { opacity: 0.8 } : undefined} />
  }

  return <div className="annotation-host" ref={host}>
    {children}
    <svg className={`annotation-overlay${tool === 'select' ? ' is-idle' : ''}${tool === 'erase' ? ' is-erase' : ''}`} width={size.w} height={size.h}
      onPointerDown={onPointerDown} onPointerMove={onPointerMove} onPointerUp={onPointerUp} onPointerCancel={onPointerUp} aria-label="批注画布">
      {strokes.map(stroke => renderStroke(stroke))}
      {drawing && renderStroke(drawing, true)}
    </svg>
  </div>
}

export function AnnotationControls({ documentId, page = 0, onClear }: { documentId: string; page?: number; onClear?: () => void }) {
  const key = `${documentId}:${page}`
  const undo = async () => {
    const rows = await getAll<Annotation>('annotations')
    const target = rows.find(item => item.id === key)
    if (!target?.strokes.length) return
    await put('annotations', { ...target, strokes: target.strokes.slice(0, -1), updatedAt: Date.now() })
    window.dispatchEvent(new CustomEvent('annotation-changed', { detail: key }))
  }
  const clear = async () => {
    if (!window.confirm('清空本页所有批注？')) return
    await remove('annotations', key)
    window.dispatchEvent(new CustomEvent('annotation-changed', { detail: key }))
    onClear?.()
  }
  return <div className="annotation-controls">
    <button title="撤销上一笔" aria-label="撤销上一笔" onClick={() => void undo()}>撤销</button>
    <button title="清空本页批注" aria-label="清空本页批注" onClick={() => void clear()}>清空</button>
  </div>
}
