/**
 * 课表页：周课表网格。
 *
 * 上面一行是「第 N 周 + 周一到周日的日期」，左边一列是节次和时间，
 * 中间按星期几 × 节次铺格子，一门课按它占的节次跨行显示，点一下进课程详情。
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import type { MouseEvent as ReactMouseEvent, TouchEvent as ReactTouchEvent } from 'react'
import { CalendarDays, ChevronLeft, ChevronRight, Minus, Plus, Upload } from 'lucide-react'
import {
  DEFAULT_SLOTS, WEEKDAY_LABELS, courseKey, loadBlocks, loadTerm, saveBlocks, saveTerm,
  weekOf, weekSchedule, weekdayOf,
  type CourseBlock, type Term,
} from './lib/timetable'
import { mergeBlocks, parseIcsBlocks } from './lib/courseImport'
import { CourseDetail } from './CourseDetail'
import { AddCoursePage, type AddCourseValues, type CourseSegment } from './AddCoursePage'
import './Timetable.css'

const TOTAL_ROWS = 12
const COURSE_COLORS = ['#9c7a5b', '#8fae4e', '#5b9bd5', '#a983c9', '#df8a5f', '#57b2a3', '#c8797f', '#7d8ccb']

const ICS_PROMPT = `请把华中农业大学的课表整理成可导入的 .ics 日历文件。
要求：
1. 一周从周一到周日，按真实节次时间写开始/结束时间；
2. 同一门课一周上多次就写多个时间段，注明教室和教师；
3. 每门课写清楚课程名、上课周次；
4. 如果知道第一周周一，在文件开头写一行 X-ZLK-TERM-START:20260831（换成真实日期，YYYYMMDD）；不知道就按第一节课所在周倒推；
5. 每个事件在 DESCRIPTION 里写「教师：姓名」，方便资料哭识别；
6. 只输出 .ics 文件，不要截图，不要网页链接。
如果我发的是课表截图，请先识别截图里的课程、星期、节次、教室和周次，再生成 ICS。`

function colorOf(name: string): string {
  let hash = 0
  for (let index = 0; index < name.length; index += 1) hash = (hash * 31 + name.charCodeAt(index)) >>> 0
  return COURSE_COLORS[hash % COURSE_COLORS.length]
}

type DocLite = { id: string; name: string; extension: string; size: number; importedAt: number; course: string }
type ImportOptions = { onImported?: (documents: { id: string; name: string; size: number }[]) => void }

export function TimetablePage({ documents, onOpenDocument, onOpenRecording, onImport }: {
  documents: DocLite[]
  onOpenDocument: (id: string) => void
  onOpenRecording: (id: string) => void
  onImport: (files: File[], course: string, options?: ImportOptions) => void
}) {
  const [blocks, setBlocks] = useState<CourseBlock[]>([])
  const [term, setTerm] = useState<Term>(loadTerm)
  // preview 是空白格点出来的灰色加号；再点这个加号才进「手动添课」整页。
  const [preview, setPreview] = useState<CourseSegment | null>(null)
  const [previewRun, setPreviewRun] = useState<{ weekday: number; slot: number; low: number; high: number } | null>(null)
  const [previewCount, setPreviewCount] = useState(2)
  const [rangeSheet, setRangeSheet] = useState(false)
  const [adding, setAdding] = useState<CourseSegment | null>(null)
  const [editingTerm, setEditingTerm] = useState(false)
  const [importNote, setImportNote] = useState('')
  const [saveHint, setSaveHint] = useState('')
  const [importGuide, setImportGuide] = useState(false)
  const [activeBlock, setActiveBlock] = useState<CourseBlock | null>(null)
  const [viewWeek, setViewWeek] = useState(() => weekOf(loadTerm(), new Date()) || 1)
  const fileRef = useRef<HTMLInputElement>(null)
  const touchRef = useRef<{ x: number; y: number } | null>(null)
  // 横滑过程实时的位移和方向：让手指一划就有反馈，不用等松手才知道切没切
  const [dragX, setDragX] = useState(0)
  const [settling, setSettling] = useState(false)
  const draggingRef = useRef(false)
  const axisRef = useRef<'h' | 'v' | null>(null)
  const lastMoveRef = useRef({ x: 0, t: 0 })
  const velocityRef = useRef(0)
  const settleTimerRef = useRef<number | null>(null)
  const boardWidthRef = useRef(360)
  const committedRef = useRef(false)
  const suppressTapRef = useRef(0)

  useEffect(() => () => {
    if (settleTimerRef.current) window.clearTimeout(settleTimerRef.current)
  }, [])

  useEffect(() => { setBlocks(loadBlocks()) }, [])

  const persist = useCallback((next: CourseBlock[]) => {
    setBlocks(next)
    // 先别急着显示成功：localStorage 满了/隐私模式会写失败，必须告诉用户。
    setSaveHint(saveBlocks(next) ? '' : '没保存上，手机存储空间可能满了')
  }, [])

  const now = new Date()
  const currentWeek = weekOf(term, now)
  const today = weekdayOf(now)
  const maxWeek = term.totalWeeks || 18
  const safeWeek = Math.min(Math.max(viewWeek, 1), maxWeek)

  // 当前点开的那节课：用真实日期当「分课」目录的键；学期没设开始日就退回第几周+星期几
  const activeSession = useMemo(() => {
    if (!activeBlock) return null
    const weekdayLabel = WEEKDAY_LABELS[activeBlock.weekday - 1] ?? '?'
    if (term.startDate) {
      const base = new Date(`${term.startDate}T00:00:00`)
      if (!Number.isNaN(base.getTime())) {
        const date = new Date(base)
        date.setDate(base.getDate() + (safeWeek - 1) * 7 + (activeBlock.weekday - 1))
        const ymd = `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`
        return { key: ymd, label: `${date.getMonth() + 1}/${date.getDate()} 周${weekdayLabel}` }
      }
    }
    return { key: `w${safeWeek}-d${activeBlock.weekday}`, label: `第 ${safeWeek} 周 周${weekdayLabel}` }
  }, [activeBlock, safeWeek, term.startDate])

  useEffect(() => {
    if (currentWeek) setViewWeek(currentWeek)
  }, [currentWeek])

  const dates = useMemo(() => {
    if (!term.startDate) return [] as string[]
    const base = new Date(`${term.startDate}T00:00:00`)
    if (Number.isNaN(base.getTime())) return [] as string[]
    const monday = new Date(base)
    monday.setDate(base.getDate() + (safeWeek - 1) * 7)
    return Array.from({ length: 7 }, (_, index) => {
      const day = new Date(monday)
      day.setDate(monday.getDate() + index)
      return `${day.getMonth() + 1}/${day.getDate()}`
    })
  }, [term.startDate, safeWeek])

  const lanes = useMemo(() => weekSchedule(blocks, safeWeek), [blocks, safeWeek])
  const dayCount = lanes.reduce((total, lane) => total + lane.length, 0)
  const slots = DEFAULT_SLOTS

  // 点空白格时，先算出这一格上下能连到多少空闲节次；默认给 2 块，弹层里可以改成 1 块或全部。
  const freeRunAt = (weekday: number, slot: number) => {
    const lane = lanes[weekday - 1] ?? []
    const used = new Set<number>()
    for (const block of lane) {
      const from = Math.max(1, Math.min(block.startSlot, TOTAL_ROWS))
      const to = Math.max(from, Math.min(block.endSlot, TOTAL_ROWS))
      for (let item = from; item <= to; item += 1) used.add(item)
    }
    const free = (value: number) => value >= 1 && value <= TOTAL_ROWS && !used.has(value)
    if (!free(slot)) return null
    let low = slot
    let high = slot
    while (free(low - 1)) low -= 1
    while (free(high + 1)) high += 1
    return { weekday, slot, low, high }
  }

  const rangeForCount = (run: { weekday: number; slot: number; low: number; high: number }, count: number): CourseSegment => {
    const total = run.high - run.low + 1
    const safeCount = Math.min(Math.max(1, count), total)
    // 让选区尽量从手指点的这一节往下长；下方不够时整体往上挪，始终包含起点格。
    const start = Math.max(run.low, Math.min(run.slot, run.high - safeCount + 1))
    return { weekday: run.weekday, startSlot: start, endSlot: start + safeCount - 1 }
  }

  const openAddPage = (spot: CourseSegment) => {
    setPreview(null)
    setPreviewRun(null)
    setRangeSheet(false)
    setAdding({ ...spot })
    setEditingTerm(false)
  }

  // 第一次点空白格：只把灰色加号放上去，不进表单。
  // 再点这个加号，才进「手动添课」整页；点课程块不触发。
  const handleLaneClick = (event: ReactMouseEvent<HTMLDivElement>, laneIndex: number) => {
    if (Date.now() < suppressTapRef.current) return
    const target = event.target as HTMLElement
    if (target.closest('.tt-block') || target.closest('.tt-add-slot')) return
    const rect = event.currentTarget.getBoundingClientRect()
    if (!rect.height) return
    const slot = Math.min(TOTAL_ROWS, Math.max(1, Math.floor(((event.clientY - rect.top) / rect.height) * TOTAL_ROWS) + 1))
    const run = freeRunAt(laneIndex + 1, slot)
    if (!run) return
    const count = Math.min(2, run.high - run.low + 1)
    setPreviewRun(run)
    setPreviewCount(count)
    setPreview(rangeForCount(run, count))
    setRangeSheet(false)
  }

  // 左右滑切周：先锁方向再加阻力。竖向滚动一旦占了上风，本次手势就不再劫持。
  const handleBoardTouchStart = (event: ReactTouchEvent<HTMLDivElement>) => {
    if (settling) return
    if (settleTimerRef.current) {
      window.clearTimeout(settleTimerRef.current)
      settleTimerRef.current = null
    }
    const touch = event.touches[0]
    if (touch) touchRef.current = { x: touch.clientX, y: touch.clientY }
    boardWidthRef.current = event.currentTarget.clientWidth || 360
    draggingRef.current = false
    axisRef.current = null
    velocityRef.current = 0
    committedRef.current = false
    lastMoveRef.current = { x: touch?.clientX ?? 0, t: performance.now() }
    setDragX(0)
  }

  /** 手指还在屏上就跟着走：横向明确占优才接管，位移按阻尼曲线走，越滑越沉。 */
  const handleBoardTouchMove = (event: ReactTouchEvent<HTMLDivElement>) => {
    const start = touchRef.current
    const touch = event.touches[0]
    if (!start || !touch) return
    const dx = touch.clientX - start.x
    const dy = touch.clientY - start.y
    const nowMs = performance.now()

    if (!axisRef.current) {
      if (Math.abs(dx) < 12 && Math.abs(dy) < 12) return
      // 竖向优先：上下滑列表时永远不切周，避免误触
      if (Math.abs(dy) >= Math.abs(dx) * 0.9) {
        axisRef.current = 'v'
        return
      }
      if (Math.abs(dx) < 16 || Math.abs(dx) < Math.abs(dy) * 1.45) return
      // 锁定横滑，从锁定点重新计位移，手指不用先走一段空路
      axisRef.current = 'h'
      draggingRef.current = true
      touchRef.current = { x: touch.clientX, y: touch.clientY }
      lastMoveRef.current = { x: touch.clientX, t: nowMs }
      velocityRef.current = 0
      suppressTapRef.current = Date.now() + 400
      return
    }
    if (axisRef.current === 'v') return
    if (event.cancelable) event.preventDefault()

    const dt = Math.max(8, nowMs - lastMoveRef.current.t)
    const instant = (touch.clientX - lastMoveRef.current.x) / dt
    velocityRef.current = velocityRef.current * 0.65 + instant * 0.35
    lastMoveRef.current = { x: touch.clientX, t: nowMs }

    // 苹果式橡皮筋：拉得越远越沉，松手回弹；到头再翻倍变硬
    const width = boardWidthRef.current || 360
    const travel = Math.abs(dx)
    const atEdge = (dx > 0 && safeWeek <= 1) || (dx < 0 && safeWeek >= maxWeek)
    const rubber = atEdge ? 1.15 : 0.58
    const damped = (1 - 1 / (travel * rubber / width + 1)) * width / rubber
    setDragX(Math.sign(dx) * damped)
  }

  const handleBoardTouchEnd = (event: ReactTouchEvent<HTMLDivElement>) => {
    const start = touchRef.current
    touchRef.current = null
    if (!start) return
    const touch = event.changedTouches[0]
    if (!touch) return
    if (committedRef.current) return
    const dx = touch.clientX - start.x
    const dy = touch.clientY - start.y
    const wasDragging = draggingRef.current
    const speed = Math.abs(velocityRef.current)
    const width = boardWidthRef.current || 360
    draggingRef.current = false
    axisRef.current = null

    if (!wasDragging) {
      setDragX(0)
      return
    }

    suppressTapRef.current = Date.now() + 380
    setPreview(null)
    setRangeSheet(false)
    const goingNext = dx < 0
    const canMove = goingNext ? safeWeek < maxWeek : safeWeek > 1
    // 要么滑够远，要么快速一甩；斜着滑、轻轻蹭一下都不切
    const far = Math.abs(dx) > 84 && Math.abs(dx) > Math.abs(dy) * 1.15
    const flick = Math.abs(dx) > 38 && Math.abs(dx) > Math.abs(dy) * 1.35 && speed > 0.55
    const commit = canMove && !adding && (far || flick)

    if (!commit) {
      setDragX(0)
      return
    }
    // 松手后先把这一页顺滑地送出去，再换周，避免瞬间跳页
    committedRef.current = true
    setSettling(true)
    setDragX(goingNext ? -width : width)
    settleTimerRef.current = window.setTimeout(() => {
      settleTimerRef.current = null
      setViewWeek(current => Math.max(1, Math.min(maxWeek, current + (goingNext ? 1 : -1))))
      setDragX(0)
      setSettling(false)
      suppressTapRef.current = Date.now() + 220
    }, 260)
  }

  const saveCourse = (values: AddCourseValues) => {
    const stamp = Date.now().toString(36)
    const next = values.segments.map((segment, index): CourseBlock => ({
      id: `c-${stamp}-${index}`,
      name: values.name,
      teacher: values.teacher.trim(),
      weekday: Math.min(7, Math.max(1, segment.weekday)),
      startSlot: Math.min(segment.startSlot, segment.endSlot),
      endSlot: Math.min(TOTAL_ROWS, Math.max(segment.startSlot, segment.endSlot)),
      room: values.room.trim(),
      weeks: values.weeks.trim(),
    }))
    persist([...blocks, ...next])
    if (values.files.length) onImport(values.files, values.name)
    setPreview(null)
    setAdding(null)
  }

  const remove = (id: string) => persist(blocks.filter(block => block.id !== id))

  /** 导 ics：学校/脚本导出来的课表文件，读文本直接灌进来，不用一条条手敲 */
  const importIcs = async (file: File) => {
    try {
      const text = await file.text()
      const outcome = parseIcsBlocks(text, term)
      if (!outcome.blocks.length) {
        setImportNote(outcome.warnings[0] ?? '这个文件里没有课表')
        return
      }
      const merged = mergeBlocks(blocks, outcome.blocks)
      persist(merged)
      if (outcome.termStart && !term.startDate) {
        const next = { ...term, startDate: outcome.termStart }
        setTerm(next)
        saveTerm(next)
      }
      const skipped = outcome.skipped ? `，跳过 ${outcome.skipped} 条` : ''
      setImportNote(`导入 ${outcome.blocks.length} 门课${skipped}${outcome.warnings.length ? `｜${outcome.warnings[0]}` : ''}`)
    } catch {
      setImportNote('文件读不出来，确认是 .ics 课表文件')
    }
  }

  const copyPrompt = async () => {
    try {
      await navigator.clipboard.writeText(ICS_PROMPT)
      setImportNote('提示词已复制，去豆包粘贴就行')
    } catch {
      const area = document.createElement('textarea')
      area.value = ICS_PROMPT
      area.style.position = 'fixed'
      area.style.opacity = '0'
      document.body.appendChild(area)
      area.select()
      document.execCommand('copy')
      area.remove()
      setImportNote('提示词已复制，去豆包粘贴就行')
    }
  }

  const rangeText = dates.length ? `${dates[0]} - ${dates[6]}${dayCount ? ` · ${dayCount} 节` : ''}` : currentWeek ? '' : '先设学期开始日'

  /** 任意一周的周一到周日日期，预览隔壁那周用。 */
  const datesFor = (week: number) => {
    if (!term.startDate) return [] as string[]
    const base = new Date(`${term.startDate}T00:00:00`)
    if (Number.isNaN(base.getTime())) return [] as string[]
    const monday = new Date(base)
    monday.setDate(base.getDate() + (week - 1) * 7)
    return Array.from({ length: 7 }, (_, index) => {
      const day = new Date(monday)
      day.setDate(monday.getDate() + index)
      return `${day.getMonth() + 1}/${day.getDate()}`
    })
  }

  /** 滑到边上的那一周（没有就 null，不给空白页）。 */
  const ghostWeek = dragX < 0
    ? (safeWeek < maxWeek ? safeWeek + 1 : null)
    : dragX > 0
      ? (safeWeek > 1 ? safeWeek - 1 : null)
      : null

  /** 一周的网格：当前页可点，隔壁页只用来做滑动预览，不接事件。 */
  const renderWeekPanel = (week: number, interactive: boolean) => {
    const panelLanes = interactive ? lanes : weekSchedule(blocks, week)
    const panelDates = week === safeWeek ? dates : datesFor(week)
    const panelSpot = interactive ? preview : null
    return <>
      <div className="tt-days">
        <div className="tt-days-corner" />
        {WEEKDAY_LABELS.map((label, index) => {
          const isToday = currentWeek === week && today === index + 1
          return <div className={`tt-day-cell${isToday ? ' is-today' : ''}`} key={label}>
            <b>周{label}</b>
            <small>{panelDates[index] ?? ''}</small>
          </div>
        })}
      </div>

      <div className="tt-board"
        onClickCapture={interactive ? event => {
          // 刚刚横滑切周，别再把这个 click 当成点课程/点空白
          if (Date.now() < suppressTapRef.current) { event.preventDefault(); event.stopPropagation() }
        } : undefined}
      >
        <div className="tt-times">
          {slots.map(item => <div className="tt-time-cell" key={item.slot}>
            <b>{item.slot}</b>
            <small>{item.start}</small>
            <small>{item.end}</small>
          </div>)}
        </div>
        <div className="tt-lanes">
          {panelLanes.map((lane, index) => {
            const spot = panelSpot?.weekday === index + 1 ? panelSpot : null
            return <div className="tt-lane" key={index} onClick={interactive ? event => handleLaneClick(event, index) : undefined}>
              {lane.map(block => {
                const from = Math.max(1, Math.min(block.startSlot, TOTAL_ROWS))
                const to = Math.max(from, Math.min(block.endSlot, TOTAL_ROWS))
                const top = ((from - 1) / TOTAL_ROWS) * 100
                const height = ((to - from + 1) / TOTAL_ROWS) * 100
                return <button
                  className={`tt-block${to === from ? ' is-short' : ''}`}
                  key={block.id}
                  tabIndex={interactive ? 0 : -1}
                  aria-label={`${block.name} ${block.room}`}
                  style={{ top: `calc(${top}% + 1px)`, height: `calc(${height}% - 2px)`, background: colorOf(block.name) }}
                  onClick={interactive ? () => setActiveBlock(block) : undefined}
                >
                  <b>{block.name}</b>
                  {block.room && to > from && <small>@{block.room}</small>}
                </button>
              })}
              {spot && <button
                className="tt-add-slot"
                aria-label={`在周${WEEKDAY_LABELS[index]}第 ${spot.startSlot} 节添课`}
                style={{
                  top: `calc(${((spot.startSlot - 1) / TOTAL_ROWS) * 100}% + 2px)`,
                  height: `calc(${((spot.endSlot - spot.startSlot + 1) / TOTAL_ROWS) * 100}% - 4px)`,
                }}
                onClick={event => { event.stopPropagation(); setRangeSheet(true) }}
              >
                <Plus size={20} />
              </button>}
            </div>
          })}
        </div>
      </div>
    </>
  }

  return <section className="tt">
    <header className="tt-head">
      <div className="tt-week-nav">
        <button aria-label="上一周" onClick={() => { setPreview(null); setViewWeek(Math.max(1, safeWeek - 1)) }} disabled={safeWeek <= 1}>
          <ChevronLeft size={20} />
        </button>
        <div className="tt-week-title">
          <b>第 {safeWeek} 周{safeWeek !== currentWeek ? '（非本周）' : ''}</b>
          <small>{rangeText}</small>
        </div>
        <button aria-label="下一周" onClick={() => { setPreview(null); setViewWeek(Math.min(maxWeek, safeWeek + 1)) }} disabled={safeWeek >= maxWeek}>
          <ChevronRight size={20} />
        </button>
      </div>
      <div className="tt-head-tools">
        <button className="icon-button" aria-label="导入课表" onClick={() => setImportGuide(true)}><Upload size={17} /></button>
        <input ref={fileRef} className="tt-file" type="file" accept=".ics,text/calendar,text/plain"
          onChange={event => {
            const file = event.target.files?.[0]
            event.target.value = ''
            setImportGuide(false)
            if (file) void importIcs(file)
          }} />
        <button className="icon-button" aria-label="设置学期" onClick={() => setEditingTerm(value => !value)}><CalendarDays size={17} /></button>
        <button className="icon-button" aria-label="添加课程" onClick={() => openAddPage({ weekday: today, startSlot: 1, endSlot: 2 })}><Plus size={17} /></button>
      </div>
    </header>

    {importNote && <p className="tt-import-note">{importNote}</p>}
    {saveHint && <p className="tt-import-note" role="alert">{saveHint}</p>}

    {importGuide && createPortal(<div className="tt-import-layer">
      <button className="tt-import-mask" aria-label="关闭导入说明" onClick={() => setImportGuide(false)} />
      <section className="tt-import-guide" role="dialog" aria-modal="true" aria-label="导入课表说明">
        <header>
          <div><b>导入课表</b><small>不爬教务系统，用 ICS 文件导进来</small></div>
          <button className="tt-range-close" aria-label="关闭" onClick={() => setImportGuide(false)}>×</button>
        </header>
        <p>学校课表暂不支持直接导入。资料哭不会登录你的教务账号；可以从豆包整理出的 .ics 文件导入。</p>
        <ol>
          <li><b>复制下面这段提示词</b>，连同课表截图一起发给豆包。</li>
          <li>豆包会输出一个 <b>.ics 日历文件</b>，保存到手机。</li>
          <li>回到这里点「选择 ICS 文件」，课表就进来了。</li>
        </ol>
        <div className="tt-import-prompt">
          <pre>{ICS_PROMPT}</pre>
          <button type="button" onClick={() => void copyPrompt()}>复制提示词</button>
        </div>
        <a className="tt-import-doubao" href="https://www.doubao.com/chat/" target="_blank" rel="noopener noreferrer">打开豆包网页版 ↗</a>
        <footer>
          <button type="button" className="button button-secondary" onClick={() => setImportGuide(false)}>先手动添课</button>
          <button type="button" className="button button-primary" onClick={() => fileRef.current?.click()}>选择 ICS 文件</button>
        </footer>
      </section>
    </div>, document.body)}

    {editingTerm && <div className="tt-term">
      <label>
        <span>第一周周一</span>
        <input type="date" value={term.startDate} onChange={event => {
          // 周课表按「周一到周日」铺格子，第一周起点必须落在周一；
          // 用户在日期选择器里点到周二/周日时自动归到那一周的周一，不然整张课表会错位。
          if (!event.target.value) {
            const cleared = { ...term, startDate: '' }
            setTerm(cleared); saveTerm(cleared)
            return
          }
          const picked = new Date(`${event.target.value}T00:00:00`)
          if (Number.isNaN(picked.getTime())) return
          picked.setDate(picked.getDate() - (weekdayOf(picked) - 1))
          const startDate = `${picked.getFullYear()}-${String(picked.getMonth() + 1).padStart(2, '0')}-${String(picked.getDate()).padStart(2, '0')}`
          const next = { ...term, startDate }
          setTerm(next); saveTerm(next)
        }} />
      </label>
      <label>
        <span>一共几周</span>
        <input type="number" min={1} max={30} value={term.totalWeeks} onChange={event => {
          const next = { ...term, totalWeeks: Number(event.target.value) || 18 }
          setTerm(next); saveTerm(next)
        }} />
      </label>
    </div>}

    {blocks.length === 0 && !adding
      ? <div className="tt-empty">
        <p>课表还是空的</p>
        <small>还没有课程</small>
      </div>
      : <>
        <div className="tt-swipe-viewport">
          {ghostWeek !== null && <div
            className={`tt-week tt-week-ghost ${dragX < 0 ? 'is-next' : 'is-prev'}`}
            aria-hidden="true"
            key={`ghost-${ghostWeek}`}
            style={{
              transform: `translate3d(${dragX}px, 0, 0)`,
              opacity: 0.72 + 0.28 * Math.min(1, Math.abs(dragX) / ((boardWidthRef.current || 360) * 0.5)),
              transition: draggingRef.current ? 'none' : settling ? 'transform .26s cubic-bezier(.32,.72,0,1), opacity .2s ease' : 'transform .42s cubic-bezier(.16,1,.3,1)',
            }}
          >{renderWeekPanel(ghostWeek, false)}</div>}
          <div className="tt-week" key={safeWeek}
            onTouchStart={handleBoardTouchStart}
            onTouchMove={handleBoardTouchMove}
            onTouchEnd={handleBoardTouchEnd}
            onTouchCancel={() => {
              if (settleTimerRef.current) { window.clearTimeout(settleTimerRef.current); settleTimerRef.current = null }
              touchRef.current = null; draggingRef.current = false; axisRef.current = null; committedRef.current = false; setSettling(false); setDragX(0)
            }}
            style={{
              transform: dragX ? `translate3d(${dragX}px, 0, 0)` : undefined,
              transition: draggingRef.current ? 'none' : settling ? 'transform .26s cubic-bezier(.32,.72,0,1)' : 'transform .42s cubic-bezier(.16,1,.3,1)',
              touchAction: 'pan-y',
            }}
          >
            {renderWeekPanel(safeWeek, true)}
          </div>
        </div>

        {dayCount === 0 && blocks.length > 0 &&
          <p className="tt-hint">这周没课。检查一下学期开始日，或者课程周次填的对不对。</p>}
        {/* 正常有课时不占底部一行：周数 + 节数已经写在标题下面，网格要一直铺到 tabbar */}
      </>
    }

    {Boolean(currentWeek) && currentWeek! <= maxWeek && safeWeek !== currentWeek && <button
      className="tt-back-week"
      onClick={() => { setPreview(null); setViewWeek(currentWeek) }}
    >切回本周</button>}

    {rangeSheet && previewRun && preview && (() => {
      const maxCount = previewRun.high - previewRun.low + 1
      const adjust = (delta: number) => {
        const nextCount = Math.min(maxCount, Math.max(1, previewCount + delta))
        setPreviewCount(nextCount)
        setPreview(rangeForCount(previewRun, nextCount))
      }
      return createPortal(<div className="tt-range-layer">
        <button className="tt-range-mask" aria-label="取消添课" onClick={() => setRangeSheet(false)} />
        <section className="tt-range-sheet" role="dialog" aria-modal="true" aria-label="选择添课节数">
          <header>
            <div><b>添几节？</b><small>周{WEEKDAY_LABELS[previewRun.weekday - 1]} · 第 {preview.startSlot}{preview.endSlot > preview.startSlot ? `–${preview.endSlot}` : ''} 节</small></div>
            <button className="tt-range-close" aria-label="关闭" onClick={() => setRangeSheet(false)}>×</button>
          </header>
          <p>默认 2 节；可以减到 1 节，也可以加到这天连续空着的全部 {maxCount} 节。</p>
          <div className="tt-range-stepper">
            <button type="button" aria-label="减少一节" disabled={previewCount <= 1} onClick={() => adjust(-1)}><Minus size={18} /></button>
            <div><b>{previewCount}</b><small>节</small></div>
            <button type="button" aria-label="增加一节" disabled={previewCount >= maxCount} onClick={() => adjust(1)}><Plus size={18} /></button>
          </div>
          <div className="tt-range-shortcuts">
            {[1, 2, 3].filter(value => value <= maxCount).map(value =>
              <button type="button" key={value} className={previewCount === value ? 'is-on' : ''} onClick={() => {
                setPreviewCount(value); setPreview(rangeForCount(previewRun, value))
              }}>{value} 节</button>)}
            <button type="button" className={previewCount === maxCount ? 'is-on' : ''} onClick={() => {
              setPreviewCount(maxCount); setPreview(rangeForCount(previewRun, maxCount))
            }}>全部 {maxCount} 节</button>
          </div>
          <footer>
            <button type="button" className="button button-secondary" onClick={() => setRangeSheet(false)}>取消</button>
            <button type="button" className="button button-primary" onClick={() => openAddPage(preview)}>下一步</button>
          </footer>
        </section>
      </div>, document.body)
    })()}

    {activeBlock && activeSession && <CourseDetail
      block={activeBlock}
      sessionKey={activeSession.key}
      sessionLabel={activeSession.label}
      documents={documents}
      onClose={() => setActiveBlock(null)}
      onSave={next => {
        const previousKey = courseKey(activeBlock?.name ?? '')
        const nextKey = courseKey(next.name)
        // 同一门课可能在一周里排了好几节；改课名要把同 courseKey 的块一起改，
        // 否则资料夹搬到新名字后，旧名字那几节就看不到资料了。
        const renamed = Boolean(previousKey) && previousKey !== nextKey
        persist(blocks.map(item => {
          if (item.id === next.id) return next
          if (renamed && courseKey(item.name) === previousKey) return { ...item, name: next.name }
          return item
        }))
        setActiveBlock(next)
      }}
      onDelete={id => { remove(id); setActiveBlock(null) }}
      onOpenDocument={onOpenDocument}
      onOpenRecording={onOpenRecording}
      onImport={(files, options) => onImport(files, activeBlock.name, options)}
    />}

    {adding && <AddCoursePage
      initial={adding}
      week={safeWeek}
      onBack={() => setAdding(null)}
      onSave={saveCourse}
    />}
  </section>
}

