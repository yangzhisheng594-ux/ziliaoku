/**
 * 课程详情：点课表里的一节课进来。
 *
 * 上半是课程信息（照着学校教务那套字段：课程名/教室/周数/节数/教师），可以改；
 * 下半是这门课的资料夹：课件、电子教材、历年真题、课堂录音都挂在这里，
 * 录音直接引到录音页原记录，文档直接引到资料库原文件，不复制第二份。
 */
import { useEffect, useMemo, useState } from 'react'
import { createPortal } from 'react-dom'
import { BookOpen, Check, ChevronLeft, FileText, Mic, Plus, Search, Trash2, X } from 'lucide-react'
import { DEFAULT_SLOTS, WEEKDAY_LABELS, type CourseBlock } from './lib/timetable'
import { getAll, type Recording } from './lib/localStore'
import {
  MATERIAL_LABELS, addMaterial, countByKind, loadMaterials, makeMaterial, removeMaterial, saveMaterials,
  type CourseMaterial, type CourseMaterialKind,
} from './lib/courseMaterials'

type DocLite = {
  id: string
  name: string
  extension: string
  size: number
  importedAt: number
  course: string
}

const KINDS: CourseMaterialKind[] = ['slide', 'book', 'exam', 'recording', 'other']

export function CourseDetail({ block, documents, onClose, onSave, onDelete, onOpenDocument, onOpenRecording }: {
  block: CourseBlock
  documents: DocLite[]
  onClose: () => void
  onSave: (next: CourseBlock) => void
  onDelete: (id: string) => void
  onOpenDocument: (id: string) => void
  onOpenRecording: (id: string) => void
}) {
  const [editing, setEditing] = useState(false)
  const [draft, setDraft] = useState(block)
  const [materials, setMaterials] = useState<CourseMaterial[]>(() => loadMaterials(block.name))
  const [tab, setTab] = useState<CourseMaterialKind | 'all'>('all')
  const [picking, setPicking] = useState(false)
  const [confirmDelete, setConfirmDelete] = useState(false)
  const [recordings, setRecordings] = useState<Recording[]>([])

  useEffect(() => { setDraft(block); setMaterials(loadMaterials(block.name)) }, [block])

  // 安卓返回键：先收选择器，再收详情，别让返回直接退回书架
  useEffect(() => {
    const handler = (event: Event) => {
      event.preventDefault()
      if (picking) setPicking(false)
      else if (editing) setEditing(false)
      else onClose()
    }
    window.addEventListener('library-back', handler)
    return () => window.removeEventListener('library-back', handler)
  }, [picking, editing, onClose])

  useEffect(() => {
    if (!picking) return
    let live = true
    void getAll<Recording>('recordings').then(rows => { if (live) setRecordings(rows.sort((a, b) => b.createdAt - a.createdAt)) })
    return () => { live = false }
  }, [picking])

  const persist = (next: CourseMaterial[]) => { setMaterials(next); saveMaterials(block.name, next) }
  const counts = useMemo(() => countByKind(materials), [materials])
  const visible = materials.filter(item => tab === 'all' || item.kind === tab)
  const sameCourseDocs = documents.filter(document => document.course && document.course.trim() === block.name.trim()).length

  const saveInfo = () => {
    const name = draft.name.trim()
    if (!name) return
    const next: CourseBlock = {
      ...draft,
      name,
      startSlot: Math.min(draft.startSlot, draft.endSlot),
      endSlot: Math.max(draft.startSlot, draft.endSlot),
    }
    onSave(next)
    if (next.name === block.name) setMaterials(loadMaterials(next.name))
    else {
      // 改课程名时把资料夹跟着搬过去，不然旧名字的资料全成孤儿
      const merged = materials.reduce((list, item) => addMaterial(list, item), loadMaterials(next.name))
      saveMaterials(next.name, merged)
      saveMaterials(block.name, [])
      setMaterials(merged)
    }
    setEditing(false)
  }

  return createPortal(<div className="cd-backdrop" onClick={event => { if (event.target === event.currentTarget) onClose() }}>
    <div className="cd-sheet" role="dialog" aria-modal="true" aria-label="课程详情">
      <header className="cd-head">
        <button className="cd-back" aria-label="返回课表" onClick={onClose}><ChevronLeft size={22} /></button>
        <b>课程详情</b>
        <button className="cd-edit" onClick={() => setEditing(value => !value)}>{editing ? '取消' : '编辑'}</button>
      </header>

      {!editing ? <div className="cd-info">
        {[
          ['课程名', block.name],
          ['教室', block.room || '未填'],
          ['周数', block.weeks || '每周'],
          ['节数', `周${WEEKDAY_LABELS[block.weekday - 1] ?? '?'} ${block.startSlot}-${block.endSlot}节`],
          ['教师', block.teacher || '未填'],
        ].map(([label, value]) => <div className="cd-info-row" key={label}><span>{label}</span><b>{value}</b></div>)}
      </div> : <div className="cd-form">
        <label><span>课程名</span><input value={draft.name} onChange={event => setDraft({ ...draft, name: event.target.value })} /></label>
        <label><span>教室</span><input placeholder="如 水产楼A411" value={draft.room} onChange={event => setDraft({ ...draft, room: event.target.value })} /></label>
        <label><span>周数</span><input placeholder="如 3,10,15 或 1-16" value={draft.weeks} onChange={event => setDraft({ ...draft, weeks: event.target.value })} /></label>
        <label><span>教师</span><input placeholder="可不填" value={draft.teacher} onChange={event => setDraft({ ...draft, teacher: event.target.value })} /></label>
        <div className="cd-form-row">
          <select value={draft.weekday} aria-label="星期" onChange={event => setDraft({ ...draft, weekday: Number(event.target.value) })}>
            {WEEKDAY_LABELS.map((label, index) => <option key={label} value={index + 1}>周{label}</option>)}
          </select>
          <select value={draft.startSlot} aria-label="开始节次" onChange={event => setDraft({ ...draft, startSlot: Number(event.target.value) })}>
            {DEFAULT_SLOTS.map(item => <option key={item.slot} value={item.slot}>第 {item.slot} 节起</option>)}
          </select>
          <select value={draft.endSlot} aria-label="结束节次" onChange={event => setDraft({ ...draft, endSlot: Number(event.target.value) })}>
            {DEFAULT_SLOTS.map(item => <option key={item.slot} value={item.slot}>到第 {item.slot} 节</option>)}
          </select>
        </div>
        <button className="cd-save" disabled={!draft.name.trim()} onClick={saveInfo}><Check size={16} />保存课程信息</button>
      </div>}

      <div className="cd-materials-head">
        <div><b>课程资料</b><small>{materials.length ? `${materials.length} 份` : '课件、教材、真题、录音都放这里'}{sameCourseDocs ? ` · 资料库还有 ${sameCourseDocs} 份同名课程资料` : ''}</small></div>
        <button className="cd-add" onClick={() => setPicking(true)}><Plus size={16} />添加</button>
      </div>

      <div className="cd-tabs" role="tablist" aria-label="资料类型">
        {(['all', ...KINDS] as const).map(kind => <button key={kind} role="tab" aria-selected={tab === kind} className={tab === kind ? 'active' : ''} onClick={() => setTab(kind)}>
          {kind === 'all' ? '全部' : MATERIAL_LABELS[kind]}<small>{counts[kind]}</small>
        </button>)}
      </div>

      {visible.length ? <ul className="cd-list">{visible.map(item => <li key={item.id}>
        <button className="cd-item" onClick={() => item.source === 'recording' ? onOpenRecording(item.refId) : onOpenDocument(item.refId)}>
          <span className={`cd-kind kind-${item.kind}`}>{MATERIAL_LABELS[item.kind].slice(0, 2)}</span>
          <span className="cd-item-text"><b>{item.title}</b><small>{item.source === 'recording' ? '课堂录音 · 点开看文稿' : `${(item.size ?? 0) > 0 ? `${Math.round((item.size ?? 0) / 1024 / 1024 * 10) / 10} MB · ` : ''}资料库文档`}</small></span>
        </button>
        <button className="cd-item-del" aria-label={`从课程移除 ${item.title}`} onClick={() => persist(removeMaterial(materials, item.id))}><X size={16} /></button>
      </li>)}</ul> : <div className="cd-empty"><BookOpen size={26} /><b>{tab === 'all' ? '这门课还没放资料' : `还没有${MATERIAL_LABELS[tab]}`}</b><small>点右上角「添加」，从资料库或录音里挑</small></div>}

      <div className="cd-danger">
        {!confirmDelete ? <button onClick={() => setConfirmDelete(true)}><Trash2 size={15} />删除这门课</button>
          : <div className="cd-confirm"><span>只删课表这一节，资料夹保留</span><button className="danger" onClick={() => { onDelete(block.id); onClose() }}>确认删除</button><button onClick={() => setConfirmDelete(false)}>取消</button></div>}
      </div>

      {picking && <MaterialPicker
        courseDocuments={documents}
        recordings={recordings}
        onClose={() => setPicking(false)}
        onAdd={(source, refId, title, kind, size) => {
          persist(addMaterial(materials, makeMaterial(source, refId, title, kind, size)))
        }} />}
    </div>
  </div>, document.body)
}

function MaterialPicker({ courseDocuments, recordings, onClose, onAdd }: {
  courseDocuments: DocLite[]
  recordings: Recording[]
  onClose: () => void
  onAdd: (source: 'document' | 'recording', refId: string, title: string, kind: CourseMaterialKind, size?: number) => void
}) {
  const [source, setSource] = useState<'document' | 'recording'>('document')
  const [query, setQuery] = useState('')
  const [kind, setKind] = useState<CourseMaterialKind>('slide')
  const [selected, setSelected] = useState<Set<string>>(() => new Set())

  const rows = source === 'document'
    ? courseDocuments.filter(document => query.trim() ? document.name.toLowerCase().includes(query.trim().toLowerCase()) : true)
    : recordings.filter(record => query.trim() ? record.title.toLowerCase().includes(query.trim().toLowerCase()) : true)

  const toggle = (id: string) => setSelected(existing => {
    const next = new Set(existing)
    if (next.has(id)) next.delete(id); else next.add(id)
    return next
  })

  const confirm = () => {
    if (!selected.size) return
    for (const id of selected) {
      if (source === 'document') {
        const document = courseDocuments.find(item => item.id === id)
        if (document) onAdd('document', document.id, document.name, kind, document.size)
      } else {
        const record = recordings.find(item => item.id === id)
        if (record) onAdd('recording', record.id, record.title, 'recording')
      }
    }
    onClose()
  }

  return <div className="cd-picker-backdrop" onClick={event => { if (event.target === event.currentTarget) onClose() }}>
    <div className="cd-picker" role="dialog" aria-modal="true" aria-label="添加课程资料">
      <header className="cd-picker-head"><b>添加资料</b><button aria-label="关闭" onClick={onClose}><X size={18} /></button></header>
      <div className="cd-tabs">
        <button className={source === 'document' ? 'active' : ''} onClick={() => { setSource('document'); setSelected(new Set()) }}><FileText size={14} />资料库<small>{courseDocuments.length}</small></button>
        <button className={source === 'recording' ? 'active' : ''} onClick={() => { setSource('recording'); setSelected(new Set()) }}><Mic size={14} />课堂录音<small>{recordings.length}</small></button>
      </div>
      <div className="cd-search"><Search size={16} /><input value={query} onChange={event => setQuery(event.target.value)} placeholder={source === 'document' ? '搜文件名' : '搜录音标题'} aria-label="搜索要加入的资料" /></div>
      {source === 'document' && <div className="cd-kind-pick">
        <small>加入后归到：</small>
        {(['slide', 'book', 'exam', 'other'] as CourseMaterialKind[]).map(item => <button key={item} className={kind === item ? 'active' : ''} onClick={() => setKind(item)}>{MATERIAL_LABELS[item]}</button>)}
      </div>}
      {rows.length ? <ul className="cd-list">{rows.map(row => {
        const title = source === 'document' ? (row as DocLite).name : (row as Recording).title
        const on = selected.has(row.id)
        return <li key={row.id}><button className={`cd-item ${on ? 'on' : ''}`} onClick={() => toggle(row.id)}>
          <span className="cd-item-text"><b>{title}</b><small>{source === 'document' ? ((row as DocLite).extension || '').toUpperCase() : new Date((row as Recording).createdAt).toLocaleDateString('zh-CN')}</small></span>
          {on ? <Check size={17} className="cd-item-check" /> : <Plus size={17} />}
        </button></li>
      })}</ul> : <div className="cd-empty"><b>{source === 'document' ? '资料库里没有匹配的文件' : '还没有录音记录'}</b><small>{source === 'document' ? '先去书架导入，再回这里添加' : '去录音页录一节课，再回这里添加'}</small></div>}
      <footer className="cd-picker-foot"><span>已选 {selected.size}</span><button disabled={!selected.size} onClick={confirm}>加入课程</button></footer>
    </div>
  </div>
}
