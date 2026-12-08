/**
 * 我的复习。
 *
 * 1.0 边界（docs/CURRENT_REQUIREMENTS.md 2.4）：独立入口 + 手动标记三态 + 三类记录列表 + 点击跳转。
 * 三态是「用户自己说了算」，不从阅读进度推——进度 100% 不代表学懂了，90% 也可能只是翻过。
 *
 * 两类资源合并展示：资料来自 SQLite（documents.review_status），录音来自 IndexedDB（Recording.reviewStatus）。
 */
import { useCallback, useEffect, useMemo, useState } from 'react'
import { BookOpen, ChevronRight, Headphones, NotebookPen } from 'lucide-react'
import { getAll, put, type QuizQuestion, type ReviewItem, type Recording } from './lib/localStore'
import { countDue } from './lib/spacedRepetition'
import { REVIEW_LABELS, type DocumentRecord, type ReviewStatus } from './lib/storage'
import './Review.css'

type Filter = 'all' | ReviewStatus

type Entry = {
  key: string
  kind: 'document' | 'recording'
  id: string
  title: string
  status: ReviewStatus | null
  at: number
  meta: string
  document?: DocumentRecord
}

const FILTERS: { id: Filter; label: string }[] = [
  { id: 'all', label: '全部' },
  { id: 'read', label: REVIEW_LABELS.read },
  { id: 'again', label: REVIEW_LABELS.again },
  { id: 'reread', label: REVIEW_LABELS.reread },
]

export function ReviewPage({ documents, onMark, onOpenDocument, onOpenRecording, onNavigate }: {
  documents: DocumentRecord[]
  /** 资料的三态标记交给上层落库：SQLite 那份数据只有 App 持有唯一真源 */
  onMark: (document: DocumentRecord, status: ReviewStatus | null) => void
  onOpenDocument: (document: DocumentRecord) => void
  /** 录音跳转要落到具体那条，不能只把人丢到录音页自己找 */
  onOpenRecording: (id: string) => void
  onNavigate: (page: string) => void
}) {
  const [recordings, setRecordings] = useState<Recording[]>([])
  const [wrongCount, setWrongCount] = useState(0)
  const [dueCount, setDueCount] = useState(0)
  const [filter, setFilter] = useState<Filter>('all')
  const [loading, setLoading] = useState(true)

  const load = useCallback(async () => {
    const [nextRecordings, reviews, questions] = await Promise.all([
      getAll<Recording>('recordings'),
      getAll<ReviewItem>('reviews'),
      getAll<QuizQuestion>('questions'),
    ])
    setRecordings(nextRecordings)
    const wrongIds = new Set(reviews.filter(item => item.wrongCount > 0).map(item => item.questionId))
    setWrongCount(questions.filter(item => wrongIds.has(item.id)).length)
    const known = new Set(questions.map(item => item.id))
    setDueCount(countDue(reviews.filter(item => known.has(item.questionId)), Date.now()))
    setLoading(false)
  }, [])

  useEffect(() => { void load().catch(() => setLoading(false)) }, [load])

  const markRecording = async (recording: Recording, status: ReviewStatus | null) => {
    const next: Recording = { ...recording, reviewStatus: status, reviewedAt: status ? Date.now() : null }
    await put('recordings', next)
    setRecordings(previous => previous.map(item => (item.id === recording.id ? next : item)))
  }

  const entries = useMemo<Entry[]>(() => {
    const fromDocuments: Entry[] = documents
      .filter(document => !document.deletedAt)
      .map(document => ({
        key: `doc-${document.id}`,
        kind: 'document',
        id: document.id,
        title: document.name,
        status: document.reviewStatus ?? null,
        at: document.reviewedAt ?? document.lastReadAt ?? document.importedAt,
        meta: document.course || document.extension.toUpperCase(),
        document,
      }))
    const fromRecordings: Entry[] = recordings.map(recording => ({
      key: `rec-${recording.id}`,
      kind: 'recording',
      id: recording.id,
      title: recording.title,
      status: recording.reviewStatus ?? null,
      at: recording.reviewedAt ?? recording.createdAt,
      meta: `${Math.round(recording.durationMs / 60000)} 分钟 · ${recording.lines?.length ?? 0} 句`,
    }))
    return [...fromDocuments, ...fromRecordings].sort((a, b) => b.at - a.at)
  }, [documents, recordings])

  const visible = filter === 'all' ? entries : entries.filter(entry => entry.status === filter)
  const counts = useMemo(() => ({
    all: entries.length,
    read: entries.filter(entry => entry.status === 'read').length,
    again: entries.filter(entry => entry.status === 'again').length,
    reread: entries.filter(entry => entry.status === 'reread').length,
  }), [entries])

  return <section className="review">
    <header className="review-head">
      <div>
        <h1>我的复习</h1>
        <small>标记完就在这里按状态翻，不用再翻书架</small>
      </div>
    </header>

    <button className="review-wrong" onClick={() => onNavigate('quiz')}>
      <span className="review-wrong-icon"><NotebookPen size={17} /></span>
      <span>
        <b>{dueCount ? `今天该复习 ${dueCount} 道` : (wrongCount ? '错题都复习过了' : '还没有错题')}</b>
        <small>{dueCount
          ? '按你答得怎么样自动排的，答错明天再来，答对就往后推'
          : (wrongCount ? `${wrongCount} 道错题已排进复习计划，到点会提醒你` : '去真题里做一套，答错的会自动进错题本')}</small>
      </span>
      <ChevronRight size={17} />
    </button>

    <div className="review-filters" role="tablist">
      {FILTERS.map(item => <button
        key={item.id}
        role="tab"
        aria-selected={filter === item.id}
        className={filter === item.id ? 'active' : ''}
        onClick={() => setFilter(item.id)}
      >{item.label}{counts[item.id] ? ` ${counts[item.id]}` : ''}</button>)}
    </div>

    {loading ? <div className="review-empty">正在读本机记录…</div> : visible.length ? <ul className="review-list">
      {visible.map(entry => <li className="review-item" key={entry.key}>
        <button className="review-open" onClick={() => {
          if (entry.kind === 'document' && entry.document) onOpenDocument(entry.document)
          else onOpenRecording(entry.id)
        }}>
          <span className="review-icon">{entry.kind === 'document' ? <BookOpen size={16} /> : <Headphones size={16} />}</span>
          <span className="review-main">
            <b>{entry.title}</b>
            <small>{entry.meta}</small>
          </span>
        </button>
        <div className="review-marks">
          {(['read', 'again', 'reread'] as ReviewStatus[]).map(status => <button
            key={status}
            className={entry.status === status ? 'active' : ''}
            aria-pressed={entry.status === status}
            onClick={() => {
              const next = entry.status === status ? null : status
              if (entry.kind === 'document' && entry.document) onMark(entry.document, next)
              else {
                const recording = recordings.find(item => item.id === entry.id)
                if (recording) void markRecording(recording, next)
              }
            }}
          >{REVIEW_LABELS[status]}</button>)}
        </div>
      </li>)}
    </ul> : <div className="review-empty">{filter === 'all' ? '还没有资料或录音' : '这一类还没有'}</div>}
  </section>
}
