/**
 * 课程详情：点课表里的一节课进来。
 *
 * 上半是课程信息（照着学校教务那套字段：课程名/教室/周数/节数/教师），可以改；
 * 下半是这门课的资料夹：课件、电子教材、历年真题、课堂录音都挂在这里，
 * 录音直接引到录音页原记录，文档直接引到资料库原文件，不复制第二份。
 */
import { useEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { Check, ChevronLeft, FileText, Mic, Plus, Search, Trash2, Upload, X } from 'lucide-react'
import { DEFAULT_SLOTS, WEEKDAY_LABELS, courseKey, parseWeeks, type CourseBlock } from './lib/timetable'
import { getAll, getAllKeys, type Recording } from './lib/localStore'
import {
  MATERIAL_LABELS, addMaterials, countByKind, loadMaterials, makeMaterial, materialsForSession,
  removeMaterial, removeMaterialFromSession, saveMaterials,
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

type ImportedDoc = { id: string; name: string; size: number }
type ImportOptions = { onImported?: (documents: ImportedDoc[]) => void }
type MaterialScope = 'course' | 'session'

const COURSEWARE_ACCEPT = '.pdf,.ppt,.pptx,.doc,.docx,.txt,.md,.epub,.zip,application/pdf,application/vnd.ms-powerpoint,application/vnd.openxmlformats-officedocument.presentationml.presentation,application/msword,application/vnd.openxmlformats-officedocument.wordprocessingml.document,text/plain,application/epub+zip,application/zip'

const KINDS: CourseMaterialKind[] = ['slide', 'book', 'exam', 'recording', 'other']

export function CourseDetail({ block, sessionKey, sessionLabel, documents, onClose, onSave, onDelete, onOpenDocument, onOpenRecording, onImport }: {
  block: CourseBlock
  sessionKey: string
  sessionLabel: string
  documents: DocLite[]
  onClose: () => void
  onSave: (next: CourseBlock) => void
  onDelete: (id: string) => void
  onOpenDocument: (id: string) => void
  onOpenRecording: (id: string) => void
  onImport: (files: File[], options?: ImportOptions) => void
}) {
  const [editing, setEditing] = useState(false)
  const [draft, setDraft] = useState(block)
  const [materials, setMaterials] = useState<CourseMaterial[]>(() => loadMaterials(block.name))
  const [tab, setTab] = useState<CourseMaterialKind | 'all'>('all')
  const [scope, setScope] = useState<MaterialScope>('course')
  const [picking, setPicking] = useState(false)
  const [confirmDelete, setConfirmDelete] = useState(false)
  const [recordings, setRecordings] = useState<Recording[]>([])
  // 只取录音主键，不把整段音频读进内存；用来判断资料夹里引用的录音还在不在
  const [recordingIds, setRecordingIds] = useState<Set<string> | null>(null)
  const uploadRef = useRef<HTMLInputElement>(null)
  const uploadWatchRef = useRef<number | null>(null)

  useEffect(() => { setDraft(block); setMaterials(loadMaterials(block.name)); setScope('course'); setTab('all') }, [block, sessionKey])

  // 直传是异步落库的：点完文件选择器先盯着这门课的资料夹，落库了立刻换上。
  // 不靠父组件广播，导入确认、写入、刷新谁先谁后都不影响。
  const watchUpload = () => {
    const before = JSON.stringify(loadMaterials(block.name))
    const startedAt = Date.now()
    if (uploadWatchRef.current) window.clearInterval(uploadWatchRef.current)
    uploadWatchRef.current = window.setInterval(() => {
      const next = loadMaterials(block.name)
      if (JSON.stringify(next) !== before || Date.now() - startedAt > 60000) {
        setMaterials(next)
        if (uploadWatchRef.current) window.clearInterval(uploadWatchRef.current)
        uploadWatchRef.current = null
      }
    }, 300)
  }
  useEffect(() => () => {
    if (uploadWatchRef.current) window.clearInterval(uploadWatchRef.current)
  }, [])

  useEffect(() => {
    let live = true
    void getAllKeys('recordings')
      .then(keys => { if (live) setRecordingIds(new Set(keys.map(key => String(key)))) })
      .catch(() => undefined)
    return () => { live = false }
  }, [])

  // 安卓返回键：先收选择器，再收详情，别让返回直接退回书架
  useEffect(() => {
    const handler = (event: Event) => {
      event.preventDefault()
      if (picking) setPicking(false)
      else if (editing) { setEditing(false); setDraft(block) }
      else onClose()
    }
    window.addEventListener('library-back', handler)
    return () => window.removeEventListener('library-back', handler)
  }, [picking, editing, block, onClose])

  useEffect(() => {
    if (!picking) return
    let live = true
    void getAll<Recording>('recordings').then(rows => { if (live) setRecordings(rows.sort((a, b) => b.createdAt - a.createdAt)) })
    return () => { live = false }
  }, [picking])

  // 总课 = 这门课的全部资料；本次课 = 只在当前这一天的课里出现的资料
  const sessionMaterials = useMemo(() => materialsForSession(materials, sessionKey), [materials, sessionKey])
  const activeMaterials = scope === 'session' ? sessionMaterials : materials

  // 多选确认一次加一批：用函数式更新，避免同一轮里每份都基于旧 materials 覆盖前一份
  const persistAdd = (items: CourseMaterial[]) => setMaterials(previous => {
    const tagged = scope === 'session'
      ? items.map(item => ({ ...item, sessionDates: [...new Set([...(item.sessionDates ?? []), sessionKey])] }))
      : items
    const next = addMaterials(previous, tagged)
    saveMaterials(block.name, next)
    return next
  })
  const persistRemove = (id: string) => setMaterials(previous => {
    // 在「本次课」删除只摘当天标签，总课里那份不动
    const next = scope === 'session'
      ? removeMaterialFromSession(previous, id, sessionKey)
      : removeMaterial(previous, id)
    saveMaterials(block.name, next)
    return next
  })
  const addImportedDocs = (docs: ImportedDoc[], targetScope: MaterialScope) => {
    if (!docs.length) return
    const items = docs.map(document => ({
      ...makeMaterial('document', document.id, document.name, undefined, document.size),
      sessionDates: targetScope === 'session' ? [sessionKey] : [],
    }))
    // 重新读一遍总课：导入器已经先把文件挂进总课了，不能拿旧 state 覆盖它
    const next = addMaterials(loadMaterials(block.name), items)
    saveMaterials(block.name, next)
    setMaterials(next)
  }
  const importIntoScope = (files: File[]) => {
    const targetScope = scope
    onImport(files, { onImported: docs => addImportedDocs(docs, targetScope) })
  }
  const counts = useMemo(() => countByKind(activeMaterials), [activeMaterials])
  const visible = activeMaterials.filter(item => tab === 'all' || item.kind === tab)
  // 资料夹按 courseKey 归并（忽略空格/括号），这里也得用同一套口径，不然提示的数对不上
  const addedDocIds = new Set(materials.filter(item => item.source === 'document').map(item => item.refId))
  const sameCourseDocs = documents.filter(document => document.course
    && courseKey(document.course) === courseKey(block.name)
    && !addedDocIds.has(document.id)).length
  const weeksInvalid = Boolean(draft.weeks.trim()) && !parseWeeks(draft.weeks)
  const isMissing = (item: CourseMaterial) => item.source === 'recording'
    ? Boolean(recordingIds && !recordingIds.has(item.refId))
    : !documents.some(document => document.id === item.refId)
  const toggleEdit = () => {
    if (editing) setDraft(block)
    setEditing(value => !value)
  }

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
    if (courseKey(next.name) === courseKey(block.name)) {
      // 只改了空格/括号这类写法，资料夹 key 没变，重新读一遍就行；
      // 不能走下面的「搬到新 key 再清空旧 key」，否则两个写法算出同一个 key 会把资料全删掉。
      setMaterials(loadMaterials(next.name))
    } else {
      // 改课程名时把资料夹跟着搬过去，不然旧名字的资料全成孤儿
      const merged = addMaterials(loadMaterials(next.name), materials)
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
        <button className="cd-edit" onClick={toggleEdit}>{editing ? '取消' : '编辑'}</button>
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
        {weeksInvalid && <small className="cd-warn">周次看不懂，保存后会按「每周都上」处理。用 1-16 或 3,10,15 这种写法。</small>}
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

      <div className="cd-scope" role="tablist" aria-label="资料目录">
        <button type="button" role="tab" aria-selected={scope === 'course'} className={scope === 'course' ? 'active' : ''}
          onClick={() => { setScope('course'); setTab('all') }}>
          <b>总课</b><small>{materials.length} 份</small>
        </button>
        <button type="button" role="tab" aria-selected={scope === 'session'} className={scope === 'session' ? 'active' : ''}
          onClick={() => { setScope('session'); setTab('all') }}>
          <b>本次课</b><small>{sessionMaterials.length} 份</small>
        </button>
      </div>
      <p className="cd-scope-note">{scope === 'course'
        ? '总课目录：这门课所有课件都放这里，翻到哪一周都看得到。'
        : `分课目录：只放 ${sessionLabel} 这一节要用的课件，文件仍然留在总课里。`}</p>

      <div className="cd-materials-head">
        <div><b>{scope === 'course' ? '总课目录' : '分课目录'}</b><small>{activeMaterials.length ? `${activeMaterials.length} 份` : scope === 'course' ? '课件、教材、真题、录音都放这里' : '这一节还没有单独添加的资料'}{sameCourseDocs ? ` · 资料库还有 ${sameCourseDocs} 份同名课程资料` : ''}</small></div>
        <button className="cd-add" onClick={() => setPicking(true)}><Plus size={16} />添加</button>
      </div>

      <div className="cd-tabs" role="tablist" aria-label="资料类型">
        {(['all', ...KINDS] as const).map(kind => <button key={kind} role="tab" aria-selected={tab === kind} className={tab === kind ? 'active' : ''} onClick={() => setTab(kind)}>
          {kind === 'all' ? '全部' : MATERIAL_LABELS[kind]}<small>{counts[kind]}</small>
        </button>)}
      </div>

      {visible.length ? <ul className="cd-list">{visible.map(item => {
        const missing = isMissing(item)
        return <li key={item.id}>
          <button className={`cd-item${missing ? ' is-missing' : ''}`} disabled={missing}
            onClick={() => !missing && (item.source === 'recording' ? onOpenRecording(item.refId) : onOpenDocument(item.refId))}>
            <span className={`cd-kind kind-${item.kind}`}>{MATERIAL_LABELS[item.kind].slice(0, 2)}</span>
            <span className="cd-item-text"><b>{item.title}</b><small>{missing ? (item.source === 'recording' ? '录音已删除 · 点右侧移除' : '原文件已删除或移入最近删除') : item.source === 'recording' ? '课堂录音 · 点开看文稿' : `${(item.size ?? 0) > 0 ? `${Math.round((item.size ?? 0) / 1024 / 1024 * 10) / 10} MB · ` : ''}资料库文档`}</small></span>
          </button>
          <button className="cd-item-del" aria-label={scope === 'session' ? `从本次课移除 ${item.title}` : `从总课移除 ${item.title}`} onClick={() => persistRemove(item.id)}><X size={16} /></button>
        </li>
      })}</ul> : <div className="cd-empty cd-empty-import">
        <p className="cd-empty-state">{scope === 'course' ? '这门课还没有资料' : `${sessionLabel} 这节课还没有单独资料`}</p>
        <button type="button" className="cd-empty-drop" aria-label={scope === 'course' ? '上传文件放进这门课' : '上传文件放进本次课'} onClick={() => uploadRef.current?.click()}>
          <span className="cd-empty-plus"><Plus size={24} /></span>
          <b>从手机选课件</b>
          <small>PDF / PPT / Word / EPUB / TXT / ZIP</small>
        </button>
        <input ref={uploadRef} className="visually-hidden" type="file" multiple
          accept={COURSEWARE_ACCEPT}
          onChange={event => {
            const files = Array.from(event.target.files ?? [])
            event.target.value = ''
            if (files.length) { watchUpload(); importIntoScope(files) }
          }} />
      </div>}

      <div className="cd-danger">
        {!confirmDelete ? <button onClick={() => setConfirmDelete(true)}><Trash2 size={15} />删除这门课</button>
          : <div className="cd-confirm"><span>只删课表这一节，资料夹保留</span><button className="danger" onClick={() => { onDelete(block.id); onClose() }}>确认删除</button><button onClick={() => setConfirmDelete(false)}>取消</button></div>}
      </div>

      {picking && <MaterialPicker
        courseDocuments={documents}
        recordings={recordings}
        scope={scope}
        sessionLabel={sessionLabel}
        onImport={files => { importIntoScope(files) }}
        onClose={() => setPicking(false)}
        onAddMany={items => persistAdd(items)} />}
    </div>
  </div>, document.body)
}

function MaterialPicker({ courseDocuments, recordings, scope, sessionLabel, onImport, onClose, onAddMany }: {
  courseDocuments: DocLite[]
  recordings: Recording[]
  scope: MaterialScope
  sessionLabel: string
  onImport: (files: File[]) => void
  onClose: () => void
  onAddMany: (items: CourseMaterial[]) => void
}) {
  const [source, setSource] = useState<'document' | 'recording'>('document')
  const [query, setQuery] = useState('')
  const [kind, setKind] = useState<CourseMaterialKind>('slide')
  const [selected, setSelected] = useState<Set<string>>(() => new Set())
  const uploadRef = useRef<HTMLInputElement>(null)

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
    const items: CourseMaterial[] = []
    for (const id of selected) {
      if (source === 'document') {
        const document = courseDocuments.find(item => item.id === id)
        if (document) items.push(makeMaterial('document', document.id, document.name, kind, document.size))
      } else {
        const record = recordings.find(item => item.id === id)
        if (record) items.push(makeMaterial('recording', record.id, record.title, 'recording'))
      }
    }
    onAddMany(items)
    onClose()
  }

  return <div className="cd-picker-backdrop" onClick={event => { if (event.target === event.currentTarget) onClose() }}>
    <div className="cd-picker" role="dialog" aria-modal="true" aria-label="添加课程资料">
      <header className="cd-picker-head"><b>{scope === 'course' ? '添加到总课' : '添加到本次课'}</b><button aria-label="关闭" onClick={onClose}><X size={18} /></button></header>
      <button type="button" className="cd-picker-import" onClick={() => uploadRef.current?.click()}>
        <span className="cd-picker-import-icon"><Upload size={19} /></span>
        <span><b>从手机选课件</b><small>PDF / PPT / Word / EPUB / TXT / ZIP</small></span>
        <Plus size={17} />
      </button>
      <input ref={uploadRef} className="visually-hidden" type="file" multiple accept={COURSEWARE_ACCEPT}
        onChange={event => {
          const files = Array.from(event.target.files ?? [])
          event.target.value = ''
          if (files.length) { onImport(files); onClose() }
        }} />
      <p className="cd-picker-hint">{scope === 'course' ? '新文件会同时进资料库和总课目录。' : `新文件会同时进资料库和总课，并放进 ${sessionLabel} 这次课。`}</p>
      <p className="cd-picker-or">或者从已有资料里选</p>
      <div className="cd-tabs">
        <button className={source === 'document' ? 'active' : ''} onClick={() => { setSource('document'); setQuery(''); setSelected(new Set()) }}><FileText size={14} />资料库<small>{courseDocuments.length}</small></button>
        <button className={source === 'recording' ? 'active' : ''} onClick={() => { setSource('recording'); setQuery(''); setSelected(new Set()) }}><Mic size={14} />课堂录音<small>{recordings.length}</small></button>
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
      })}</ul> : <div className="cd-empty"><b>{source === 'document' ? '资料库里没有匹配的文件' : '还没有录音记录'}</b><small>{source === 'document' ? '上面可以直接从手机选课件' : '去录音页录一节课，再回这里添加'}</small></div>}
      <footer className="cd-picker-foot"><span>已选 {selected.size}</span><button disabled={!selected.size} onClick={confirm}>{scope === 'course' ? '加入总课' : '加入本次课'}</button></footer>
    </div>
  </div>
}
