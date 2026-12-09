/**
 * 课表页（1.0 骨架）。
 *
 * 手机竖屏放不下 7 列的格子，所以不画表格，按天往下排：
 * 今天在最上面并高亮，其余六天跟在后面。想找哪天直接往下滑。
 *
 * 每节课都能看到「这门课在资料库里有多少份」，点一下直接跳到资料库并筛好课程。
 * 这是课表在这个 App 里唯一不可替代的价值：不是查几点上课，是从「上什么课」直接走到「看什么资料」。
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { ArrowRight, CalendarDays, ChevronRight, Plus, Upload } from 'lucide-react'
import {
  DEFAULT_SLOTS, WEEKDAY_LABELS, loadBlocks, loadTerm, matchCourseName, saveBlocks, saveTerm,
  slotTime, todayBlocks, weekOf, weekSchedule, weekdayOf,
  type CourseBlock, type Term,
} from './lib/timetable'
import { mergeBlocks, parseIcsBlocks } from './lib/courseImport'
import { loadMaterials } from './lib/courseMaterials'
import { CourseDetail } from './CourseDetail'
import './Timetable.css'

const emptyDraft = (weekday: number) => ({
  name: '', teacher: '', weekday, startSlot: 1, endSlot: 2, room: '', weeks: '1-16',
})

type DocLite = { id: string; name: string; extension: string; size: number; importedAt: number; course: string }

export function TimetablePage({ documents, onOpenCourse, onOpenDocument, onOpenRecording }: {
  documents: DocLite[]
  onOpenCourse: (course: string) => void
  onOpenDocument: (id: string) => void
  onOpenRecording: (id: string) => void
}) {
  const [blocks, setBlocks] = useState<CourseBlock[]>([])
  const [term, setTerm] = useState<Term>(loadTerm)
  const [draft, setDraft] = useState(() => emptyDraft(weekdayOf(new Date())))
  const [adding, setAdding] = useState(false)
  const [editingTerm, setEditingTerm] = useState(false)
  const [importNote, setImportNote] = useState('')
  const [activeBlock, setActiveBlock] = useState<CourseBlock | null>(null)
  const fileRef = useRef<HTMLInputElement>(null)

  useEffect(() => { setBlocks(loadBlocks()) }, [])

  const persist = useCallback((next: CourseBlock[]) => {
    setBlocks(next)
    saveBlocks(next)
  }, [])

  const now = new Date()
  const week = weekOf(term, now)
  const today = weekdayOf(now)
  const groups = useMemo(() => weekSchedule(blocks, week || 1), [blocks, week])

  const countOf = useMemo(() => {
    const map = new Map<string, number>()
    for (const document of documents) {
      if (!document.course) continue
      map.set(document.course, (map.get(document.course) ?? 0) + 1)
    }
    return map
  }, [documents])

  const slots = DEFAULT_SLOTS
  const dayCount = groups.reduce((total, group) => total + group.length, 0)

  const submit = () => {
    const name = draft.name.trim()
    if (!name) return
    const next: CourseBlock = {
      id: `c-${Date.now().toString(36)}`,
      name,
      teacher: draft.teacher.trim(),
      weekday: draft.weekday,
      startSlot: Math.min(draft.startSlot, draft.endSlot),
      endSlot: Math.max(draft.startSlot, draft.endSlot),
      room: draft.room.trim(),
      weeks: draft.weeks.trim(),
    }
    persist([...blocks, next])
    setDraft(emptyDraft(draft.weekday))
    setAdding(false)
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

  const CourseRow = ({ block }: { block: CourseBlock }) => {
    const start = slotTime(block.startSlot, slots)
    const end = slotTime(block.endSlot, slots)
    const matched = matchCourseName(block.name, [...countOf.keys()])
    const count = matched ? countOf.get(matched) ?? 0 : 0
    const folder = loadMaterials(block.name).length
    return <article className="tt-course">
      <button className="tt-course-body" onClick={() => setActiveBlock(block)}>
        <div className="tt-course-time">
          <b>{start?.start ?? '—'}</b>
          <small>{end?.end ?? '—'}</small>
        </div>
        <div className="tt-course-main">
          <b>{block.name}</b>
          <small>{[block.teacher, block.room, `第 ${block.startSlot}-${block.endSlot} 节`].filter(Boolean).join(' · ')}</small>
          <small className="tt-course-none">{folder ? `课程资料夹 ${folder} 份` : count ? `${count} 份资料` : '还没放资料'}</small>
        </div>
        <ChevronRight size={16} className="tt-course-chevron" />
      </button>
      {count > 0 && matched && <button className="tt-course-link" onClick={() => onOpenCourse(matched)}>{count} 份资料 <ArrowRight size={13} /></button>}
    </article>
  }

  return <section className="tt">
    <header className="tt-head">
      <div>
        <h1>课表</h1>
        <small>{week ? `第 ${week} 周 · 本周 ${dayCount} 节课` : '还没设学期开始日，先设一个'}</small>
      </div>
      <div className="tt-head-tools">
        <button className="icon-button" aria-label="导入课表" onClick={() => fileRef.current?.click()}><Upload size={17} /></button>
        <input ref={fileRef} className="tt-file" type="file" accept=".ics,text/calendar,text/plain"
          onChange={event => {
            const file = event.target.files?.[0]
            event.target.value = ''
            if (file) void importIcs(file)
          }} />
        <button className="icon-button" aria-label="设置学期" onClick={() => setEditingTerm(value => !value)}><CalendarDays size={17} /></button>
        <button className="icon-button" aria-label="添加课程" onClick={() => setAdding(value => !value)}><Plus size={17} /></button>
      </div>
    </header>

    {importNote && <p className="tt-import-note">{importNote}</p>}

    {editingTerm && <div className="tt-term">
      <label>
        <span>第一周周一</span>
        <input type="date" value={term.startDate} onChange={event => {
          const next = { ...term, startDate: event.target.value }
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

    {adding && <div className="tt-form">
      <input placeholder="课程名" value={draft.name} onChange={event => setDraft({ ...draft, name: event.target.value })} />
      <input placeholder="老师（可不填）" value={draft.teacher} onChange={event => setDraft({ ...draft, teacher: event.target.value })} />
      <input placeholder="教室（可不填）" value={draft.room} onChange={event => setDraft({ ...draft, room: event.target.value })} />
      <div className="tt-form-row">
        <select value={draft.weekday} onChange={event => setDraft({ ...draft, weekday: Number(event.target.value) })}>
          {WEEKDAY_LABELS.map((label, index) => <option key={label} value={index + 1}>周{label}</option>)}
        </select>
        <select value={draft.startSlot} onChange={event => setDraft({ ...draft, startSlot: Number(event.target.value) })}>
          {slots.map(item => <option key={item.slot} value={item.slot}>第 {item.slot} 节起</option>)}
        </select>
        <select value={draft.endSlot} onChange={event => setDraft({ ...draft, endSlot: Number(event.target.value) })}>
          {slots.map(item => <option key={item.slot} value={item.slot}>到第 {item.slot} 节</option>)}
        </select>
      </div>
      <input placeholder="周次，如 1-16（空着=每周）" value={draft.weeks} onChange={event => setDraft({ ...draft, weeks: event.target.value })} />
      <div className="tt-form-actions">
        <button className="button button-secondary" onClick={() => setAdding(false)}>取消</button>
        <button className="button button-primary" onClick={submit} disabled={!draft.name.trim()}>加进去</button>
      </div>
    </div>}

    {blocks.length === 0 && !adding
      ? <div className="tt-empty">
        <p>课表还是空的</p>
        <small>点右上角加号排课</small>
      </div>
      : <>
        {groups[today - 1]?.length ? <div className="tt-day is-today">
          <div className="tt-day-head"><b>今天</b><small>周{WEEKDAY_LABELS[today - 1]}</small></div>
          {groups[today - 1].map(block => <CourseRow key={block.id} block={block} />)}
        </div> : null}

        {groups.map((group, index) => {
          if (!group.length || index + 1 === today) return null
          return <div className="tt-day" key={index}>
            <div className="tt-day-head"><b>周{WEEKDAY_LABELS[index]}</b><small>{group.length} 节</small></div>
            {group.map(block => <CourseRow key={block.id} block={block} />)}
          </div>
        })}

        {todayBlocks(blocks, week || 1, now).length === 0 && blocks.length > 0 && dayCount === 0 &&
          <p className="tt-hint">这周没课。检查一下学期开始日，或者课程周次填的对不对。</p>}
      </>
    }

    {activeBlock && <CourseDetail
      block={activeBlock}
      documents={documents}
      onClose={() => setActiveBlock(null)}
      onSave={next => { persist(blocks.map(item => item.id === next.id ? next : item)); setActiveBlock(next) }}
      onDelete={id => { remove(id); setActiveBlock(null) }}
      onOpenDocument={onOpenDocument}
      onOpenRecording={onOpenRecording}
    />}
  </section>
}
