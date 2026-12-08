/**
 * 离线真题题库。
 *
 * 1.0 的边界（见 docs/CURRENT_REQUIREMENTS.md 2.3）：
 * - 套题、计时、整套交卷后统一出答案、错题本、收藏、本机评论
 * - 不做投稿 / 审核 / 点赞 / 社区排序（2.0）
 *
 * 数据全在本机 IndexedDB：questions（题目）、attempts（作答记录）、reviews（错题与收藏）。
 * 交卷前不给任何对错反馈——这是需求里写死的，考场感就靠这一点。
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { ArrowLeft, BookmarkCheck, Bookmark, Check, Clock3, RotateCcw, X } from 'lucide-react'
import {
  QUESTION_SETS, formatDuration, getAll, newId, put,
  type Comment, type QuizAttempt, type QuizQuestion, type ReviewItem,
} from './lib/localStore'
import { EMPTY_SCHEDULE, dueScore, nextSchedule, type Grade, type Schedule } from './lib/spacedRepetition'
import './Quiz.css'

type Paper = {
  setId: string
  title: string
  questions: QuizQuestion[]
}

type AttemptView = { attempt: QuizAttempt; answers: number[] }

const LETTERS = ['A', 'B', 'C', 'D', 'E', 'F']

export function QuizPage() {
  const [questions, setQuestions] = useState<QuizQuestion[]>([])
  const [attempts, setAttempts] = useState<QuizAttempt[]>([])
  const [reviews, setReviews] = useState<ReviewItem[]>([])
  const [comments, setComments] = useState<Comment[]>([])
  const [tab, setTab] = useState<'sets' | 'due' | 'wrong' | 'star'>('sets')
  const [paper, setPaper] = useState<Paper | null>(null)
  const [answers, setAnswers] = useState<number[]>([])
  const [submitted, setSubmitted] = useState<AttemptView | null>(null)
  const [elapsed, setElapsed] = useState(0)
  const [loading, setLoading] = useState(true)
  const [hint, setHint] = useState('')
  const startedAt = useRef(0)
  const tickTimer = useRef(0)
  const submittedRef = useRef(false)

  const load = useCallback(async () => {
    const [nextQuestions, nextAttempts, nextReviews, nextComments] = await Promise.all([
      getAll<QuizQuestion>('questions'),
      getAll<QuizAttempt>('attempts'),
      getAll<ReviewItem>('reviews'),
      getAll<Comment>('comments'),
    ])
    setQuestions(nextQuestions)
    setAttempts(nextAttempts)
    setReviews(nextReviews)
    setComments(nextComments)
    setLoading(false)
  }, [])

  useEffect(() => { void load().catch(() => setLoading(false)) }, [load])

  // 计时只在「答题中且还没交卷」时走，交卷后立刻停，避免成绩单上的用时一直涨
  useEffect(() => {
    if (!paper || submitted) return
    startedAt.current = Date.now()
    setElapsed(0)
    tickTimer.current = window.setInterval(() => setElapsed(Date.now() - startedAt.current), 1000)
    return () => window.clearInterval(tickTimer.current)
  }, [paper, submitted])

  const reviewOf = (questionId: string) => reviews.find(item => item.questionId === questionId)

  const openSet = (setId: string) => {
    const meta = QUESTION_SETS.find(item => item.id === setId)
    const list = questions.filter(item => item.setId === setId)
    if (!list.length) { setHint('这套题还没导进来'); return }
    setPaper({ setId, title: meta?.title ?? '套题', questions: list })
    setAnswers(new Array(list.length).fill(-1))
    setSubmitted(null)
    submittedRef.current = false
    setHint('')
  }

  const pick = (index: number, choice: number) => {
    if (submitted) return
    setAnswers(previous => {
      const next = [...previous]
      next[index] = choice
      return next
    })
  }

  const correctCount = useMemo(() => {
    if (!paper) return 0
    return paper.questions.reduce((total, question, index) => total + (answers[index] === question.answer ? 1 : 0), 0)
  }, [paper, answers])

  /** 交卷：写作答记录 + 逐题更新错题本，然后进入复盘态。只允许交一次。 */
  const submit = async () => {
    if (!paper || submittedRef.current) return
    if (answers.every(value => value < 0)) { setHint('还一道题都没答'); return }
    submittedRef.current = true
    window.clearInterval(tickTimer.current)
    const attempt: QuizAttempt = {
      id: newId('attempt'),
      setId: paper.setId,
      answers: [...answers],
      elapsedMs: Date.now() - startedAt.current,
      submittedAt: Date.now(),
      correct: correctCount,
      total: paper.questions.length,
    }
    const nextReviews = [...reviews]
    for (const [index, question] of paper.questions.entries()) {
      const wrong = answers[index] !== question.answer
      const current = nextReviews.find(item => item.questionId === question.id)
      // 只有答错、或本来就在复习队列里的题才排期，否则整套卷子答对也全进队列，明天直接爆仓
      const shouldSchedule = wrong || Boolean(current?.dueAt) || Boolean(current?.wrongCount)
      const schedule: Schedule = nextSchedule(
        current?.dueAt ? { ...EMPTY_SCHEDULE, ...current } : EMPTY_SCHEDULE,
        shouldSchedule ? (wrong ? 'again' : 'good') : 'good',
        Date.now(),
      )
      const merged: ReviewItem = {
        questionId: question.id,
        wrongCount: (current?.wrongCount ?? 0) + (wrong ? 1 : 0),
        favorite: current?.favorite ?? 0,
        updatedAt: Date.now(),
        ...(shouldSchedule ? {
          reps: schedule.reps,
          intervalDays: schedule.intervalDays,
          ease: schedule.ease,
          dueAt: schedule.dueAt,
          lapses: schedule.lapses,
        } : {}),
      }
      if (current) Object.assign(current, merged)
      else nextReviews.push(merged)
      await put('reviews', merged)
    }
    await put('attempts', attempt)
    setReviews(nextReviews)
    setAttempts(previous => [...previous, attempt])
    setSubmitted({ attempt, answers: [...answers] })
    setHint('')
  }

  const toggleStar = async (questionId: string) => {
    const current = reviews.find(item => item.questionId === questionId)
    const next: ReviewItem = {
      questionId,
      wrongCount: current?.wrongCount ?? 0,
      favorite: current?.favorite ? 0 : 1,
      updatedAt: Date.now(),
    }
    await put('reviews', next)
    setReviews(previous => previous.some(item => item.questionId === questionId)
      ? previous.map(item => (item.questionId === questionId ? next : item))
      : [...previous, next])
  }

  const addComment = async (questionId: string, body: string) => {
    const text = body.trim()
    if (!text) return
    const comment: Comment = { id: newId('cmt'), targetId: questionId, body: text, createdAt: Date.now(), status: 'visible' }
    await put('comments', comment)
    setComments(previous => [...previous, comment])
  }

  const lastAttemptOf = (setId: string) => attempts
    .filter(item => item.setId === setId)
    .sort((a, b) => b.submittedAt - a.submittedAt)[0]

  const wrongList = questions.filter(question => (reviewOf(question.id)?.wrongCount ?? 0) > 0)
  const starList = questions.filter(question => reviewOf(question.id)?.favorite)

  /** 今日该复习的题：没排期的新错题 + 到期题，错得多的排前面 */
  const dueList = useMemo(() => {
    const now = Date.now()
    return questions
      .filter(question => {
        const item = reviews.find(entry => entry.questionId === question.id)
        if (!item) return false
        if (!item.dueAt) return item.wrongCount > 0 || item.favorite > 0
        return item.dueAt <= now
      })
      .sort((a, b) => {
        const left = reviews.find(item => item.questionId === a.id) ?? EMPTY_SCHEDULE
        const right = reviews.find(item => item.questionId === b.id) ?? EMPTY_SCHEDULE
        return dueScore({ ...EMPTY_SCHEDULE, ...right }, now) - dueScore({ ...EMPTY_SCHEDULE, ...left }, now)
      })
  }, [questions, reviews])

  /** 三档自评：只改排期，不动对错统计（对错已经被交卷那一刻定了） */
  const gradeReview = async (questionId: string, grade: Grade) => {
    const current = reviews.find(item => item.questionId === questionId)
    const schedule = nextSchedule({ ...EMPTY_SCHEDULE, ...current }, grade, Date.now())
    const next: ReviewItem = {
      questionId,
      wrongCount: current?.wrongCount ?? 0,
      favorite: current?.favorite ?? 0,
      updatedAt: Date.now(),
      reps: schedule.reps,
      intervalDays: schedule.intervalDays,
      ease: schedule.ease,
      dueAt: schedule.dueAt,
      lapses: schedule.lapses,
    }
    await put('reviews', next)
    setReviews(previous => previous.some(item => item.questionId === questionId)
      ? previous.map(item => (item.questionId === questionId ? next : item))
      : [...previous, next])
  }

  /* ───── 答题 / 复盘 ───── */
  if (paper) {
    const reviewing = Boolean(submitted)
    return <section className="quiz">
      <header className="quiz-head">
        <button className="icon-button" aria-label="返回套题列表" onClick={() => { setPaper(null); setSubmitted(null); window.clearInterval(tickTimer.current) }}><ArrowLeft size={20} /></button>
        <div className="quiz-head-main">
          <b>{paper.title}</b>
          <small>{paper.questions.length} 题{reviewing ? ` · 答对 ${submitted!.attempt.correct}` : ' · 交卷后统一出答案'}</small>
        </div>
        <span className={`quiz-timer${reviewing ? ' is-done' : ''}`}>
          <Clock3 size={14} />{formatDuration((reviewing ? submitted!.attempt.elapsedMs : elapsed))}
        </span>
      </header>

      {reviewing && <div className={`quiz-score${correctCount === paper.questions.length ? ' is-full' : ''}`}>
        <strong>{submitted!.attempt.correct}<span>/{submitted!.attempt.total}</span></strong>
        <p>{correctCount === paper.questions.length ? '全对' : `${paper.questions.length - submitted!.attempt.correct} 道进了错题本`}</p>
      </div>}

      <ol className="quiz-list">
        {paper.questions.map((question, index) => {
          const chosen = reviewing ? submitted!.answers[index] : answers[index]
          const right = chosen === question.answer
          const starred = Boolean(reviewOf(question.id)?.favorite)
          const notes = comments.filter(item => item.targetId === question.id && item.status === 'visible')
          return <li className={`quiz-item${reviewing ? (right ? ' is-right' : ' is-wrong') : ''}`} key={question.id}>
            <div className="quiz-stem">
              <span className="quiz-index">{index + 1}</span>
              <p>{question.stem}</p>
              <button className="quiz-star" aria-label={starred ? '取消收藏' : '收藏这道题'} onClick={() => void toggleStar(question.id)}>
                {starred ? <BookmarkCheck size={17} /> : <Bookmark size={17} />}
              </button>
            </div>
            <div className="quiz-options">
              {question.options.map((option, optionIndex) => {
                const picked = chosen === optionIndex
                const isAnswer = reviewing && optionIndex === question.answer
                return <button
                  key={optionIndex}
                  className={`quiz-option${picked ? ' is-picked' : ''}${isAnswer ? ' is-answer' : ''}`}
                  onClick={() => pick(index, optionIndex)}
                  disabled={reviewing}
                  aria-pressed={picked}
                >
                  <span className="quiz-letter">{LETTERS[optionIndex] ?? optionIndex + 1}</span>
                  <span>{option}</span>
                  {isAnswer && <Check size={15} className="quiz-option-check" />}
                  {picked && !isAnswer && reviewing && <X size={15} className="quiz-option-cross" />}
                </button>
              })}
            </div>
            {reviewing && <div className="quiz-analysis">
              <b>{right ? '答对' : `答错，正确答案 ${LETTERS[question.answer] ?? question.answer}`}</b>
              <p>{question.analysis || '这道题还没有解析。'}</p>
            </div>}
            {reviewing && <CommentBox notes={notes} onSend={body => void addComment(question.id, body)} />}
          </li>
        })}
      </ol>

      <footer className="quiz-foot">
        {hint && <p className="quiz-hint">{hint}</p>}
        {reviewing
          ? <div className="quiz-foot-actions">
            <button className="button button-secondary" onClick={() => { setSubmitted(null); setAnswers(new Array(paper.questions.length).fill(-1)); submittedRef.current = false }}><RotateCcw size={15} />再做一遍</button>
            <button className="button button-primary" onClick={() => { setPaper(null); setSubmitted(null) }}>回到套题</button>
          </div>
          : <button className="button button-primary quiz-submit" onClick={() => void submit()} disabled={answers.every(value => value < 0)}>
            交卷{answers.filter(value => value >= 0).length < paper.questions.length ? `（还有 ${paper.questions.length - answers.filter(value => value >= 0).length} 题没答）` : ''}
          </button>}
      </footer>
    </section>
  }

  /* ───── 列表 ───── */
  const list = tab === 'wrong' ? wrongList : tab === 'star' ? starList : null
  return <section className="quiz">
    <header className="quiz-head">
      <div className="quiz-head-main">
        <h1>真题</h1>
        <small>全离线，作答记录只存本机</small>
      </div>
    </header>

    <div className="quiz-tabs" role="tablist">
      {([['sets', '套题'], ['due', `今日${dueList.length ? ` ${dueList.length}` : ''}`], ['wrong', `错题本${wrongList.length ? ` ${wrongList.length}` : ''}`], ['star', `收藏${starList.length ? ` ${starList.length}` : ''}`]] as const).map(([id, label]) =>
        <button key={id} role="tab" aria-selected={tab === id} className={tab === id ? 'active' : ''} onClick={() => setTab(id)}>{label}</button>)}
    </div>

    {loading ? <div className="quiz-empty">正在读取题库…</div> : tab === 'sets' ? <>
      <div className="quiz-sets">
        {QUESTION_SETS.map(meta => {
          const count = questions.filter(item => item.setId === meta.id).length
          const last = lastAttemptOf(meta.id)
          return <button className="quiz-set" key={meta.id} onClick={() => openSet(meta.id)} disabled={!count}>
            <span>
              <b>{meta.title}</b>
              <small>{count ? `${count} 题` : '暂无题目'}{last ? ` · 上次 ${last.correct}/${last.total} · ${formatDuration(last.elapsedMs)}` : ''}</small>
            </span>
            <span className="quiz-set-go">开始</span>
          </button>
        })}
      </div>
      {hint && <p className="quiz-hint">{hint}</p>}
    </> : tab === 'due' ? <div className="quiz-bank">
      {dueList.length ? <>
        <p className="quiz-hint">答不上来点「忘了」，明天再来；答得顺点「会了」，下次隔更久。</p>
        {dueList.map(question => <article className="quiz-bank-item" key={question.id}>
          <p>{question.stem}</p>
          <small>{question.course} · 已连对 {reviewOf(question.id)?.reps ?? 0} 次 · 错过 {reviewOf(question.id)?.lapses ?? 0} 次</small>
          <details><summary>看答案与解析</summary>
            <p className="quiz-bank-answer">{LETTERS[question.answer] ?? question.answer}. {question.options[question.answer]}</p>
            <p>{question.analysis || '暂无解析。'}</p>
          </details>
          <div className="quiz-grade">
            {([['again', '忘了'], ['good', '一般'], ['easy', '会了']] as const).map(([grade, label]) =>
              <button key={grade} className={`quiz-grade-${grade}`} onClick={() => void gradeReview(question.id, grade)}>{label}</button>)}
          </div>
        </article>)}
      </> : <div className="quiz-empty">今天没有要复习的题</div>}
    </div> : <div className="quiz-bank">
      {list?.length ? list.map(question => <article className="quiz-bank-item" key={question.id}>
        <p>{question.stem}</p>
        <small>{question.course} · {reviewOf(question.id)?.wrongCount ? `错 ${reviewOf(question.id)!.wrongCount} 次` : '收藏'}</small>
        <details><summary>看答案与解析</summary>
          <p className="quiz-bank-answer">{LETTERS[question.answer] ?? question.answer}. {question.options[question.answer]}</p>
          <p>{question.analysis || '暂无解析。'}</p>
        </details>
      </article>) : <div className="quiz-empty">{tab === 'wrong' ? '还没有错题，做完一套就有了' : '还没有收藏的题'}</div>}
    </div>}
  </section>
}

function CommentBox({ notes, onSend }: { notes: Comment[]; onSend: (body: string) => void }) {
  const [value, setValue] = useState('')
  return <div className="quiz-comments">
    {notes.map(note => <p className="quiz-comment" key={note.id}>{note.body}</p>)}
    <input
      value={value}
      placeholder="给这道题记一句（只存本机）"
      onChange={event => setValue(event.target.value)}
      onKeyDown={event => { if (event.key === 'Enter' && value.trim()) { onSend(value); setValue('') } }}
    />
  </div>
}
