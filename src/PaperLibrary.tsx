import { useEffect, useMemo, useState } from 'react'
import { createPortal } from 'react-dom'
import {
  ArrowLeft, ChevronRight, Cloud, FileText, Grid2X2,
  List, MessageCircle, Play, ShieldCheck, SlidersHorizontal, X,
} from 'lucide-react'
import {
  ALL_PAPER_QUESTIONS, PAPER_DOCS, PAPER_SECTIONS, TYPE_LABELS,
  docQuestions, questionText, scoreText, splitQuery,
  type PaperDoc, type PaperQuestion, type PaperType,
} from './lib/paperBank'
import { useGridCols, nextGridCols } from './lib/gridDensity'
import './PaperLibrary.css'

type FilterId = 'all' | 'original' | 'answer' | 'drill' | PaperType
type PaperLayout = 'tian' | 'list'
type View =
  | { kind: 'home' }
  | { kind: 'doc'; doc: PaperDoc }
  | { kind: 'practice'; doc: PaperDoc; questions: PaperQuestion[]; title: string; startAt: number }

const DOC_FILTERS: { id: FilterId; label: string }[] = [
  { id: 'all', label: '全部' },
  { id: 'original', label: '原卷' },
  { id: 'answer', label: '答案' },
  { id: 'drill', label: '专项' },
]

const TYPE_FILTERS: { id: FilterId; label: string }[] = [
  { id: 'choice', label: '单选' },
  { id: 'judge', label: '判断' },
  { id: 'blank', label: '填空' },
  { id: 'term', label: '名词解释' },
  { id: 'essay', label: '简答论述' },
]

function isTypeFilter(filter: FilterId): filter is PaperType {
  return filter !== 'all' && filter !== 'original' && filter !== 'answer' && filter !== 'drill'
}

function docPasses(doc: PaperDoc, filter: FilterId): boolean {
  if (filter === 'all') return true
  if (filter === 'original' || filter === 'answer' || filter === 'drill') return doc.kind === filter
  return doc.kind === 'original' || doc.kind === 'answer' || Boolean(doc.sectionTypes?.includes(filter))
}

function docScore(doc: PaperDoc, query: string): number {
  if (!query.trim()) return 1
  const meta = scoreText(query, [doc.title, doc.subtitle, doc.course, doc.description, ...doc.tags].join(' '))
  const inside = docQuestions(doc).reduce((best, question) => Math.max(best, scoreText(query, questionText(question))), 0)
  return Math.max(meta, inside)
}

/** 资料封面：真题首页的视觉主体，不塞标题、按钮和说明。 */
function DocArt({ doc, withTitle = true, actual = false }: { doc: PaperDoc; withTitle?: boolean; actual?: boolean }) {
  const [broken, setBroken] = useState(false)
  return <div className="paper-doc-art" style={{ '--paper-accent': doc.accent } as React.CSSProperties}>
    {actual && doc.coverImage && !broken
      ? <img src={doc.coverImage} alt="" loading="lazy" onError={() => setBroken(true)} />
      : <div className="paper-doc-art-fallback">
        <span>{doc.coverChar}</span>
        <i />
      </div>}
    <span className="paper-doc-format">{doc.formatLabel}</span>
    {doc.copyright && <span className="paper-doc-badge">网盘</span>}
    {doc.kind === 'drill' && <span className="paper-doc-badge is-drill">专项</span>}
    {withTitle && <div className="paper-doc-art-foot">
      <b>{doc.title}</b>
      <small>{doc.questionCount} 题</small>
    </div>}
  </div>
}

function MiniArt({ doc }: { doc: PaperDoc }) {
  return <div className="paper-doc-mini" style={{ '--paper-accent': doc.accent } as React.CSSProperties}>
    <span>{doc.coverChar}</span>
  </div>
}

function DocCover({ doc, onClick }: { doc: PaperDoc; onClick: () => void }) {
  return <button type="button" className="paper-doc-cover" onClick={onClick} aria-label={`打开${doc.title}`}>
    <DocArt doc={doc} />
  </button>
}

function DocRow({ doc, onClick }: { doc: PaperDoc; onClick: () => void }) {
  return <button type="button" className="paper-doc-row" onClick={onClick}>
    <MiniArt doc={doc} />
    <div className="paper-doc-row-main">
      <b>{doc.title}</b>
      <small>{doc.subtitle}</small>
      <div className="paper-doc-row-meta">
        <span>{doc.course}</span>
        <span>{doc.formatLabel}</span>
        <span>{doc.questionCount} 题</span>
      </div>
    </div>
    <ChevronRight size={17} />
  </button>
}

/** 点进资料后先看这一页：封面、简介、直接做题入口、按题型练。 */
function PaperDocPage({ doc, onBack, onStart }: {
  doc: PaperDoc
  onBack: () => void
  onStart: (type?: PaperType) => void
}) {
  const [sourceOpen, setSourceOpen] = useState(false)
  const questions = docQuestions(doc)
  const sections = PAPER_SECTIONS.filter(section => doc.sectionTypes?.length ? doc.sectionTypes.includes(section.type) : true)
  const objective = questions.filter(question => question.type === 'choice' || question.type === 'judge')
  const primary = objective.length ? objective : questions
  const action = doc.kind === 'answer' ? '开始复习' : objective.length ? '直接做题' : '开始背题'

  return <div className="paper-doc-page">
    <header className="paper-doc-head">
      <button type="button" className="paper-icon-button" aria-label="返回真题资料" onClick={onBack}><ArrowLeft size={20} /></button>
      <div><small>{doc.course}</small><b>{doc.title}</b></div>
    </header>

    <section className="paper-doc-hero">
      <div className="paper-doc-hero-cover"><DocArt doc={doc} withTitle={false} /></div>
      <div className="paper-doc-hero-copy">
        <b>{doc.subtitle}</b>
        <p>{doc.description}</p>
        <div className="paper-doc-facts">
          <span>{doc.formatLabel}</span>
          <span>{doc.questionCount} 题</span>
          <span>{doc.updatedAt}</span>
        </div>
      </div>
    </section>

    <div className="paper-doc-actions">
      <button type="button" className="paper-primary" onClick={() => onStart()}>
        <Play size={17} />{action}<small>{primary.length} 题</small>
      </button>
      {doc.copyright && <button type="button" className="paper-secondary" onClick={() => setSourceOpen(true)}>
        <Cloud size={16} />原卷在网盘
      </button>}
    </div>

    <section className="paper-doc-sections">
      <header><b>按题型练</b><small>点一行直接开始</small></header>
      {sections.map(section => <button type="button" className="paper-doc-section-row" key={section.type} onClick={() => onStart(section.type)}>
        <span className="paper-doc-section-label">{section.label}</span>
        <small>{section.questions.length} 题 · 每题 {section.points} 分</small>
        <ChevronRight size={17} />
      </button>)}
    </section>

    {doc.copyright && <p className="paper-doc-note"><ShieldCheck size={14} />版权原卷只放在网盘，资料哭只保留封面和题目索引。</p>}
    {sourceOpen && <SourceSheet doc={doc} onClose={() => setSourceOpen(false)} onPreview={() => setSourceOpen(false)} />}
  </div>
}

type PaperNote = { id: string; text: string; at: number }
const NOTE_KEY = 'zlk.paper-notes-v1'

function notesFor(docId: string, questionKey: string): PaperNote[] {
  try {
    const all = JSON.parse(localStorage.getItem(NOTE_KEY) || '{}') as Record<string, PaperNote[]>
    return all[`${docId}:${questionKey}`] ?? []
  } catch { return [] }
}

function saveNotes(docId: string, questionKey: string, notes: PaperNote[]) {
  try {
    const all = JSON.parse(localStorage.getItem(NOTE_KEY) || '{}') as Record<string, PaperNote[]>
    all[`${docId}:${questionKey}`] = notes
    localStorage.setItem(NOTE_KEY, JSON.stringify(all))
  } catch { /* 本机存不下也不挡做题 */ }
}

/** 题目下面的留言区：先做出来，再让后来人补一句。 */
function PaperComments({ docId, questionKey }: { docId: string; questionKey: string }) {
  const [notes, setNotes] = useState<PaperNote[]>(() => notesFor(docId, questionKey))
  const [draft, setDraft] = useState('')
  const post = () => {
    const text = draft.trim()
    if (!text) return
    const next = [...notes, { id: Date.now().toString(36), text, at: Date.now() }]
    setNotes(next)
    saveNotes(docId, questionKey, next)
    setDraft('')
  }

  return <section className="paper-comments">
    <header><MessageCircle size={15} /><b>学长学姐的留言</b><small>{notes.length ? `${notes.length} 条` : '来说一句'}</small></header>
    {notes.length
      ? <div className="paper-comment-list">{notes.map(note => <div className="paper-comment" key={note.id}>
        <span>我</span><p>{note.text}</p>
      </div>)}</div>
      : <p className="paper-comments-empty">还没有留言</p>}
    <form className="paper-comment-form" onSubmit={event => { event.preventDefault(); post() }}>
      <input value={draft} onChange={event => setDraft(event.target.value)} placeholder="写一句提醒…" maxLength={80} />
      <button type="submit" disabled={!draft.trim()}>发布</button>
    </form>
  </section>
}

/** 二级页的刷题流程：一道一道做，做完看解析和留言。 */
function PaperPractice({ doc, questions, title, startAt, onBack }: {
  doc: PaperDoc
  questions: PaperQuestion[]
  title: string
  startAt: number
  onBack: () => void
}) {
  const [index, setIndex] = useState(Math.min(Math.max(0, startAt), Math.max(0, questions.length - 1)))
  const [selected, setSelected] = useState<number | null>(null)
  const [revealed, setRevealed] = useState(false)
  const [finished, setFinished] = useState(false)
  const [correctCount, setCorrectCount] = useState(0)

  // 做题时按返回：第 11 题退到第 10 题，只有第 1 题才退出去
  useEffect(() => {
    const handle = (event: Event) => {
      event.preventDefault()
      if (finished) { setFinished(false); return }
      if (index > 0) {
        setIndex(value => Math.max(0, value - 1))
        setSelected(null)
        setRevealed(false)
        return
      }
      onBack()
    }
    window.addEventListener('library-back', handle)
    return () => window.removeEventListener('library-back', handle)
  }, [index, finished, onBack])

  const question = questions[index]
  const section = PAPER_SECTIONS.find(item => item.type === question?.type)
  const objective = question?.type === 'choice' || question?.type === 'judge'
  const correctIndex = question
    ? question.type === 'choice'
      ? question.options.findIndex(option => option.trim().toUpperCase().startsWith(question.answer.trim().charAt(0).toUpperCase()))
      : question.answer.includes('√') || question.answer.includes('对') ? 0 : 1
    : -1

  const choose = (choice: number) => {
    if (revealed) return
    setSelected(choice)
    setRevealed(true)
    if (choice === correctIndex) setCorrectCount(value => value + 1)
  }

  const reveal = () => setRevealed(true)

  const next = () => {
    if (index + 1 >= questions.length) { setFinished(true); return }
    setIndex(value => value + 1)
    setSelected(null)
    setRevealed(false)
  }

  const restart = () => {
    setIndex(0)
    setSelected(null)
    setRevealed(false)
    setFinished(false)
    setCorrectCount(0)
  }

  if (!question) return <div className="paper-practice"><p className="paper-empty">这份资料还没有题目。</p></div>

  if (finished) {
    const objectiveCount = questions.filter(item => item.type === 'choice' || item.type === 'judge').length
    return <div className="paper-practice paper-practice-result">
      <header className="paper-doc-head">
        <button type="button" className="paper-icon-button" aria-label="返回资料" onClick={onBack}><ArrowLeft size={20} /></button>
        <div><small>{title}</small><b>做完了</b></div>
      </header>
      <div className="paper-result-card">
        <span className="paper-result-mark">✓</span>
        <h2>{objectiveCount ? `答对 ${correctCount} / ${objectiveCount} 题` : `完成了 ${questions.length} 题`}</h2>
        <p>{objectiveCount ? '错的题再回去看一眼解析，比重新刷一遍更有用。' : '主观题看完答案，试着合上屏幕复述一遍。'}</p>
        <button type="button" className="paper-primary" onClick={restart}><Play size={16} />再刷一遍</button>
        <button type="button" className="paper-secondary" onClick={onBack}>返回资料</button>
      </div>
    </div>
  }

  return <div className="paper-practice">
    <header className="paper-practice-head">
      <button type="button" className="paper-icon-button" aria-label="退出做题" onClick={onBack}><ArrowLeft size={20} /></button>
      <div><small>{title}</small><b>{index + 1} / {questions.length}</b></div>
      <span className="paper-practice-spacer" aria-hidden="true" />
    </header>
    <div className="paper-practice-progress"><i style={{ width: `${((index + 1) / questions.length) * 100}%` }} /></div>

    <main className="paper-practice-card">
      <div className="paper-practice-meta">
        <span>{section?.label ?? TYPE_LABELS[question.type]}</span>
        <span>第 {question.no} 题</span>
        {section && <span>{section.points} 分</span>}
      </div>
      <p className="paper-practice-stem">{question.stem}</p>

      {question.type === 'choice' && <div className="paper-options">
        {question.options.map((option, optionIndex) => <button
          type="button"
          key={option}
          disabled={revealed}
          className={`paper-option${revealed && optionIndex === correctIndex ? ' is-correct' : ''}${revealed && optionIndex === selected && optionIndex !== correctIndex ? ' is-wrong' : ''}`}
          onClick={() => choose(optionIndex)}
        >{option}</button>)}
      </div>}

      {question.type === 'judge' && <div className="paper-options paper-judge-options">
        {['正确', '错误'].map((label, optionIndex) => <button
          type="button"
          key={label}
          disabled={revealed}
          className={`paper-option${revealed && optionIndex === correctIndex ? ' is-correct' : ''}${revealed && optionIndex === selected && optionIndex !== correctIndex ? ' is-wrong' : ''}`}
          onClick={() => choose(optionIndex)}
        >{label}</button>)}
      </div>}

      {!objective && !revealed && <div className="paper-reveal">
        <button type="button" className="paper-primary" onClick={reveal}><FileText size={16} />看答案</button>
        <small>先自己写一遍，再看参考答案。</small>
      </div>}

      {revealed && <div className="paper-practice-answer">
        <div className={`paper-result-pill${objective && selected !== correctIndex ? ' is-bad' : ''}`}>
          {objective ? selected === correctIndex ? '答对了' : '答错了' : '参考答案'}
        </div>
        <b>答案</b><p>{question.answer || '暂无答案'}</p>
        {question.analysis && <small>{question.analysis}</small>}
      </div>}

      {revealed && <PaperComments key={`${doc.id}:${question.type}:${question.no}`} docId={doc.id} questionKey={`${question.type}:${question.no}`} />}
    </main>

    <footer className="paper-practice-foot">
      {!revealed && !objective
        ? <button type="button" className="paper-primary" onClick={reveal}>看答案</button>
        : !revealed
          ? <button type="button" className="paper-primary" disabled>选一个答案</button>
          : <button type="button" className="paper-primary" onClick={next}>{index + 1 >= questions.length ? '看结果' : '下一题'}</button>}
    </footer>
  </div>
}

function SourceSheet({ doc, onClose, onPreview }: { doc: PaperDoc; onClose: () => void; onPreview: () => void }) {
  const [url, setUrl] = useState(() => {
    try { return localStorage.getItem(`zlk.netdisk.${doc.id}`) || doc.netdiskUrl } catch { return doc.netdiskUrl }
  })
  const [editing, setEditing] = useState(!url)
  const save = () => {
    try { localStorage.setItem(`zlk.netdisk.${doc.id}`, url.trim()) } catch { /* 存不了也不挡预览 */ }
    setEditing(false)
  }

  return createPortal(<div className="paper-sheet-wrap" role="dialog" aria-modal="true" aria-label={`${doc.title} 来源`}>
    <button className="paper-sheet-mask" aria-label="关闭" onClick={onClose} />
    <section className="paper-sheet">
      <header className="paper-sheet-head">
        <button type="button" className="paper-icon-button" aria-label="返回" onClick={onClose}><ArrowLeft size={20} /></button>
        <div><b>{doc.title}</b><small>{doc.course} · {doc.formatLabel}</small></div>
        <button type="button" className="paper-icon-button" aria-label="关闭" onClick={onClose}><X size={20} /></button>
      </header>

      <div className="paper-sheet-cover">
        {doc.coverImage
          ? <img src={doc.coverImage} alt={`${doc.title} 封面`} />
          : <div className="paper-cover-art" style={{ '--paper-accent': doc.accent } as React.CSSProperties}>
            <span className="paper-cover-watermark">{doc.coverChar}</span><b>{doc.title}</b>
          </div>}
        <div className="paper-sheet-cover-copy">
          <span className="paper-format paper-format-pdf">{doc.formatLabel}</span>
          <h3>{doc.subtitle}</h3>
          <p>{doc.description}</p>
          <div className="paper-sheet-facts"><span>{doc.sizeLabel}</span><span>{doc.questionCount} 题</span><span>{doc.updatedAt}</span></div>
        </div>
      </div>

      <div className="paper-why">
        <ShieldCheck size={18} />
        <div>
          <b>为什么不直接放文件？</b>
          <p>这套原卷和答案有版权，平台不做公开托管，避免被投诉下架。这里只放封面和可搜索的题目索引，原件走网盘，分享链接由上传者维护。</p>
        </div>
      </div>

      {editing ? <div className="paper-link-editor">
        <label>网盘分享链接</label>
        <div><input value={url} onChange={event => setUrl(event.target.value)} placeholder="粘贴百度网盘 / 夸克 / 阿里云盘链接" inputMode="url" /><button type="button" onClick={save} disabled={!url.trim()}>保存</button></div>
        <small>分享链接由上传者维护，失效后需要对方更新。</small>
      </div> : <div className="paper-link-ready">
        <span>网盘链接已就绪</span>
        <button type="button" className="paper-link-edit" onClick={() => setEditing(true)}>改链接</button>
      </div>}

      <div className="paper-sheet-actions">
        <a className="paper-primary" href={url || '#'} target="_blank" rel="noopener noreferrer" aria-disabled={!url} onClick={event => { if (!url) event.preventDefault() }}>
          <Cloud size={17} />打开网盘{doc.netdiskDemo ? '（演示）' : ''}
        </a>
        <button type="button" className="paper-secondary" onClick={onPreview}><ArrowLeft size={17} />返回资料</button>
      </div>
    </section>
  </div>, document.body)
}

function Highlight({ text, query }: { text: string; query: string }) {
  const terms = splitQuery(query)
  if (!terms.length) return <>{text}</>
  const escaped = terms.map(term => term.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).filter(Boolean)
  if (!escaped.length) return <>{text}</>
  const pattern = new RegExp(`(${escaped.join('|')})`, 'gi')
  return <>{text.split(pattern).map((part, index) => terms.some(term => part.toLowerCase() === term.toLowerCase())
    ? <mark key={index}>{part}</mark>
    : <span key={index}>{part}</span>)}</>
}

function truncate(value: string, length: number): string {
  const text = value.replace(/\s+/g, ' ').trim()
  return text.length > length ? `${text.slice(0, length)}…` : text
}

/** 第一层只放资料：封面是视觉主体，题目不在这里出现。 */
export function PaperLibrary({ onActiveChange, query: queryProp, onQuery }: { onActiveChange?: (open: boolean) => void; query?: string; onQuery?: (value: string) => void }) {
  const [view, setView] = useState<View>({ kind: 'home' })
  const [queryLocal, setQueryLocal] = useState('')
  // 搜索框放在页面最顶端（和书架一致），状态由外面托管；单独用组件时也还能自己管
  const query = queryProp ?? queryLocal
  const setQuery = onQuery ?? setQueryLocal
  const [filter, setFilter] = useState<FilterId>('all')
  const [layout, setLayout] = useState<PaperLayout>('tian')
  const [filterOpen, setFilterOpen] = useState(false)
  const [gridCols, setGridCols] = useGridCols()
  // 工具行挪到上面和「资料/今日/错题本/收藏」同一行，右侧那块空白不再留着
  const [toolsSlot, setToolsSlot] = useState<HTMLElement | null>(null)
  useEffect(() => {
    setToolsSlot(document.getElementById('quiz-tools-slot'))
  }, [view.kind])

  useEffect(() => {
    window.scrollTo(0, 0)
  }, [view])

  // 进到资料详情/做题时，页顶三段切换让位给这一层自己的返回头
  useEffect(() => {
    const root = document.documentElement
    root.classList.toggle('zlk-quiz-sub', view.kind !== 'home')
    return () => root.classList.remove('zlk-quiz-sub')
  }, [view])

  // 安卓实体返回键走 window.libraryBack：先退一层，不要一按就回书架首页
  useEffect(() => {
    const onBack = (event: Event) => {
      if (view.kind !== 'doc') return
      event.preventDefault()
      go({ kind: 'home' })
    }
    window.addEventListener('library-back', onBack)
    return () => window.removeEventListener('library-back', onBack)
  }, [view])

  const go = (next: View) => {
    setView(next)
    onActiveChange?.(next.kind !== 'home')
  }

  const startPractice = (doc: PaperDoc, type?: PaperType, focusNo?: number) => {
    const source = docQuestions(doc)
    const scoped = type
      ? source.filter(question => question.type === type)
      : source.some(question => question.type === 'choice' || question.type === 'judge')
        ? source.filter(question => question.type === 'choice' || question.type === 'judge')
        : source
    const focusIndex = focusNo ? scoped.findIndex(question => question.no === focusNo) : 0
    go({
      kind: 'practice', doc, questions: scoped,
      title: type ? `${doc.title} · ${TYPE_LABELS[type]}` : doc.title,
      startAt: focusIndex < 0 ? 0 : focusIndex,
    })
  }

  const filteredDocs = PAPER_DOCS.filter(doc => docPasses(doc, filter))
  const docHits = filteredDocs
    .map(doc => ({ doc, score: docScore(doc, query) }))
    .filter(item => !query.trim() || item.score > 0)
    .sort((a, b) => b.score - a.score)
    .map(item => item.doc)

  const questionHits = query.trim()
    ? ALL_PAPER_QUESTIONS
      .filter(question => !isTypeFilter(filter) || question.type === filter)
      .map(question => ({ question, score: scoreText(query, questionText(question)) }))
      .filter(item => item.score > 0)
      .sort((a, b) => b.score - a.score)
      .slice(0, 12)
    : []

  const tianPages = useMemo(() => [docHits], [docHits])

  if (view.kind === 'doc') {
    return <PaperDocPage
      doc={view.doc}
      onBack={() => go({ kind: 'home' })}
      onStart={type => startPractice(view.doc, type)}
    />
  }

  if (view.kind === 'practice') {
    return <PaperPractice
      doc={view.doc}
      questions={view.questions}
      title={view.title}
      startAt={view.startAt}
      onBack={() => go({ kind: 'doc', doc: view.doc })}
    />
  }

  const original = PAPER_DOCS.find(doc => doc.kind === 'original') ?? PAPER_DOCS[0]

  const tools = <div className="paper-home-tools">
    <button type="button" className={`paper-tool-icon${filter !== 'all' ? ' is-on' : ''}`} aria-label="筛选" onClick={() => setFilterOpen(true)}>
      <SlidersHorizontal size={18} />
    </button>
    <div className="paper-view-toggle" role="group" aria-label="资料排列">
      <button type="button" className={layout === 'tian' ? 'is-on' : ''} aria-label="封面排列" onClick={() => setLayout('tian')}><Grid2X2 size={17} /></button>
      <button type="button" className={layout === 'list' ? 'is-on' : ''} aria-label="列表排列" onClick={() => setLayout('list')}><List size={17} /></button>
    </div>
    <button type="button" className="paper-cols-chip" aria-label={`每行 ${gridCols} 个，点一下换一档`} onClick={() => setGridCols(nextGridCols(gridCols))}>{gridCols} 列</button>
  </div>

  return <div className="paper-home">
    {toolsSlot ? createPortal(tools, toolsSlot) : tools}

    {layout === 'tian'
      ? <div className={`paper-doc-tian-scroll${docHits.length ? '' : ' is-empty'}`}>
        {tianPages.map((page, pageIndex) => <section className="paper-doc-tian-page" key={pageIndex}>
          <div className="paper-doc-tian-grid" style={{ gridTemplateColumns: `repeat(${gridCols}, minmax(0, 1fr))` }}>
            {page.map(doc => <DocCover key={doc.id} doc={doc} onClick={() => go({ kind: 'doc', doc })} />)}
          </div>
        </section>)}
        {!docHits.length && !query.trim() && <div className="paper-empty">没有匹配的资料</div>}
      </div>
      : <div className="paper-doc-list">
        {docHits.map(doc => <DocRow key={doc.id} doc={doc} onClick={() => go({ kind: 'doc', doc })} />)}
        {!docHits.length && !query.trim() && <div className="paper-empty">没有匹配的资料</div>}
      </div>}

    {query.trim() && <section className="paper-search-result">
      <header><SlidersHorizontal size={15} /><b>题目命中 {questionHits.length ? `${questionHits.length}${questionHits.length === 12 ? '+' : ''}` : '0'}</b><small>点一条直接做这题</small></header>
      {questionHits.length
        ? <div className="paper-hit-list">
          {questionHits.map(item => <button
            type="button"
            className="paper-hit"
            key={`${item.question.type}-${item.question.no}`}
            onClick={() => startPractice(original, item.question.type, item.question.no)}
          >
            <span className="paper-hit-type">{TYPE_LABELS[item.question.type]}</span>
            <span className="paper-hit-body">
              <Highlight text={item.question.stem} query={query} />
              <small>{item.question.answer ? `答案：${truncate(item.question.answer, 60)}` : '暂无答案'}</small>
            </span>
          </button>)}
        </div>
        : <p className="paper-no-hit">题目里没搜到，换个词试试。</p>}
    </section>}

    {filterOpen && createPortal(<div className="paper-filter-layer" role="dialog" aria-modal="true" aria-label="筛选资料">
      <button className="paper-filter-mask" aria-label="关闭筛选" onClick={() => setFilterOpen(false)} />
      <section className="paper-filter-sheet">
        <header><div><b>筛选</b><small>资料和题型各选一个</small></div><button type="button" className="paper-icon-button" aria-label="关闭" onClick={() => setFilterOpen(false)}><X size={20} /></button></header>
        <label>资料类型</label>
        <div className="paper-filter-options">{DOC_FILTERS.map(item => <button
          type="button"
          key={item.id}
          className={filter === item.id ? 'is-on' : ''}
          onClick={() => { setFilter(item.id); setQuery(''); setFilterOpen(false) }}
        >{item.label}</button>)}</div>
        <label>题型</label>
        <div className="paper-filter-options">{TYPE_FILTERS.map(item => <button
          type="button"
          key={item.id}
          className={filter === item.id ? 'is-on' : ''}
          onClick={() => { setFilter(item.id); setQuery(''); setFilterOpen(false) }}
        >{item.label}</button>)}</div>
        {filter !== 'all' && <button type="button" className="paper-filter-clear" onClick={() => { setFilter('all'); setFilterOpen(false) }}>清除筛选</button>}
      </section>
    </div>, document.body)}
  </div>
}
