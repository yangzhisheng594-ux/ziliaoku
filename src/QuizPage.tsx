import { useEffect, useMemo, useRef, useState } from 'react'
import { BookOpen, Check, ChevronLeft, Clock, Flag, MessageCircle, RotateCcw, Send, ShieldCheck, Star, Timer, X } from 'lucide-react'
import { ensureSeed, filterSensitive, formatDuration, getAll, newId, put, QUESTION_SETS, type Comment, type QuizQuestion, type ReviewItem } from './lib/localStore'

/** 刷题：整套做完统一出答案；收藏与错题本首期只存本机。 */
export function QuizPage() {
  const [setId, setSetId] = useState('')
  const [questions, setQuestions] = useState<QuizQuestion[]>([])
  const [answers, setAnswers] = useState<Record<string, number>>({})
  const [submitted, setSubmitted] = useState(false)
  const [elapsed, setElapsed] = useState(0)
  const [reviews, setReviews] = useState<ReviewItem[]>([])
  const [allQuestions, setAllQuestions] = useState<QuizQuestion[]>([])
  const [comments, setComments] = useState<Comment[]>([])
  const [draft, setDraft] = useState('')
  const [message, setMessage] = useState('')
  const [tab, setTab] = useState<'sets' | 'wrong' | 'favorite'>('sets')
  const startedAt = useRef(0)
  const pausedAt = useRef(0)
  const pausedTotal = useRef(0)

  const loadReviews = async () => setReviews(await getAll<ReviewItem>('reviews'))
  const loadAllQuestions = async () => setAllQuestions(await getAll<QuizQuestion>('questions'))
  useEffect(() => {
    void (async () => {
      await ensureSeed()
      await loadAllQuestions()
      await loadReviews()
      setComments(await getAll<Comment>('comments'))
    })().catch(e => setMessage(String(e)))
  }, [])

  // 错题本/收藏题依赖全量题目：刷新后只靠内存里的当前套题会变成空列表
  useEffect(() => {
    if (tab === 'sets') return
    void loadAllQuestions().catch(() => undefined)
  }, [tab])

  useEffect(() => {
    if (!setId || submitted) return
    const timer = window.setInterval(() => setElapsed(Date.now() - startedAt.current - pausedTotal.current), 500)
    const onVisibility = () => {
      if (document.hidden) pausedAt.current = Date.now()
      else if (pausedAt.current) { pausedTotal.current += Date.now() - pausedAt.current; pausedAt.current = 0 }
    }
    document.addEventListener('visibilitychange', onVisibility)
    return () => { window.clearInterval(timer); document.removeEventListener('visibilitychange', onVisibility) }
  }, [setId, submitted])

  const openSet = async (id: string) => {
    const all = await getAll<QuizQuestion>('questions')
    setQuestions(all.filter(item => item.setId === id))
    setSetId(id); setAnswers({}); setSubmitted(false); setElapsed(0); setMessage('')
    startedAt.current = Date.now(); pausedTotal.current = 0; pausedAt.current = 0
  }

  const submit = async () => {
    if (Object.keys(answers).length < questions.length) { setMessage('还有题目未作答'); return }
    let correct = 0
    for (const question of questions) {
      const right = answers[question.id] === question.answer
      if (right) correct += 1
      const previous = reviews.find(item => item.questionId === question.id)
      await put('reviews', { questionId: question.id, wrongCount: right ? (previous?.wrongCount ?? 0) : (previous?.wrongCount ?? 0) + 1, favorite: previous?.favorite ?? 0, updatedAt: Date.now() } satisfies ReviewItem)
    }
    await put('attempts', { id: newId('att'), setId, answers: questions.map(q => answers[q.id]), elapsedMs: Date.now() - startedAt.current - pausedTotal.current, submittedAt: Date.now(), correct, total: questions.length })
    await loadReviews()
    setSubmitted(true)
  }

  const toggleFavorite = async (id: string) => {
    const previous = reviews.find(item => item.questionId === id)
    await put('reviews', { questionId: id, wrongCount: previous?.wrongCount ?? 0, favorite: previous?.favorite ? 0 : 1, updatedAt: Date.now() } satisfies ReviewItem)
    await loadReviews()
  }

  const sendComment = async () => {
    if (!draft.trim()) return
    if (filterSensitive(draft)) { setMessage('评论包含敏感词，已阻止发布'); return }
    await put('comments', { id: newId('cmt'), targetId: setId, body: draft.trim(), createdAt: Date.now(), status: 'visible' } satisfies Comment)
    setDraft(''); setComments(await getAll<Comment>('comments'))
  }

  const score = useMemo(() => questions.filter(q => answers[q.id] === q.answer).length, [questions, answers])
  const list = useMemo(() => {
    if (tab === 'wrong') return allQuestions.filter(q => (reviews.find(r => r.questionId === q.id)?.wrongCount ?? 0) > 0)
    if (tab === 'favorite') return allQuestions.filter(q => reviews.find(r => r.questionId === q.id)?.favorite)
    return questions
  }, [tab, questions, allQuestions, reviews])
  const hiddenCount = comments.filter(c => c.status === 'hidden').length

  if (setId) return <section className="quiz-page">
    <header className="quiz-head"><button className="icon-button" aria-label="返回套题列表" onClick={() => { setSetId(''); setSubmitted(false) }}><ChevronLeft size={20} /></button><div><h1>{QUESTION_SETS.find(item => item.id === setId)?.title ?? '套题'}</h1><p>{questions.length} 道题 · 做完统一显示答案</p></div><span className="quiz-timer"><Clock size={16} />{formatDuration(elapsed)}</span></header>
    {message && <p role="status" className="exam-message">{message}</p>}
    <div className="quiz-questions">{questions.map((question, index) => <article className={`quiz-question${submitted ? (answers[question.id] === question.answer ? ' is-right' : ' is-wrong') : ''}`} key={question.id}>
      <div className="quiz-question-head"><span>{String(index + 1).padStart(2, '0')}</span><b>{question.stem}</b><button title="收藏本题" aria-label="收藏本题" className={reviews.find(r => r.questionId === question.id)?.favorite ? 'favorited' : ''} onClick={() => void toggleFavorite(question.id)}><Star size={16} /></button></div>
      <div className="quiz-options">{question.options.map((option, i) => <button key={i} disabled={submitted} className={`${answers[question.id] === i ? 'selected' : ''}${submitted && i === question.answer ? ' right' : ''}`} onClick={() => setAnswers(prev => ({ ...prev, [question.id]: i }))}><em>{'ABCD'[i]}</em>{option}</button>)}</div>
      {submitted && <div className="quiz-analysis"><b>{answers[question.id] === question.answer ? <><Check size={15} />回答正确</> : <><X size={15} />回答错误 · 正确答案 {'ABCD'[question.answer]}</>}</b><p>{question.analysis}</p><small>{question.source === 'ai' ? '示例题' : '真题'} · {question.course}</small></div>}
    </article>)}</div>
    {!submitted ? <div className="quiz-submit"><span>已作答 {Object.keys(answers).length} / {questions.length}</span><button className="button button-primary" onClick={() => void submit()}><Flag size={16} />提交整套</button></div> : <div className="quiz-result"><b>得分 {score} / {questions.length}</b><span>用时 {formatDuration(elapsed)}</span><button className="button button-secondary" onClick={() => void openSet(setId)}><RotateCcw size={15} />再做一次</button></div>}
    <div className="quiz-comments"><div className="recorder-subhead"><b>评论区</b><small>解题思路互相看得见</small></div>{comments.filter(c => c.targetId === setId && c.status === 'visible').map(c => <p key={c.id}><MessageCircle size={14} />{c.body}<time>{new Date(c.createdAt).toLocaleDateString('zh-CN')}</time></p>)}{hiddenCount > 0 && <small className="quiz-hidden-note">{hiddenCount} 条评论因敏感词被隐藏</small>}<div className="quiz-comment-input"><input value={draft} onChange={e => setDraft(e.target.value)} onKeyDown={e => { if (e.key === 'Enter') void sendComment() }} placeholder="写下你的想法…" /><button className="button button-secondary" onClick={() => void sendComment()}><Send size={15} />发布</button></div><small className="quiz-no-dm">评论留在自己电脑上，思路随时能翻回来。</small></div>
  </section>

  return <section className="quiz-page">
    <header className="quiz-head"><div><h1>刷题</h1><p>成套练习，错题自动攒成一份考前清单</p></div><span className="quiz-privacy"><Timer size={15} />本机存储</span></header>
    {message && <p role="status" className="exam-message">{message}</p>}
    <div className="exam-tabs"><button className={tab === 'sets' ? 'active' : ''} onClick={() => setTab('sets')}>套题</button><button className={tab === 'wrong' ? 'active' : ''} onClick={() => setTab('wrong')}>错题本 <small>{reviews.filter(r => r.wrongCount > 0).length}</small></button><button className={tab === 'favorite' ? 'active' : ''} onClick={() => setTab('favorite')}>收藏题 <small>{reviews.filter(r => r.favorite).length}</small></button></div>
    {tab === 'sets' ? <div className="quiz-sets">{QUESTION_SETS.map(item => <button className="quiz-set-card" key={item.id} onClick={() => void openSet(item.id)}><span className="quiz-set-icon"><BookOpen size={20} /></span><span><b>{item.title}</b><small>{item.count} 道题 · 统一出答案 · 计时</small></span><ChevronLeft size={16} className="quiz-set-arrow" /></button>)}</div> : <div className="quiz-list">{list.map(question => <article className="quiz-list-row" key={question.id}><span>{question.course}</span><b>{question.stem}</b><small>正确答案 {'ABCD'[question.answer]} · 错 {reviews.find(r => r.questionId === question.id)?.wrongCount ?? 0} 次</small><button className="icon-button" title="取消收藏" aria-label="取消收藏" onClick={() => void toggleFavorite(question.id)}><Star size={16} /></button></article>)}{!list.length && <div className="community-empty"><b>{tab === 'wrong' ? '还没有错题' : '还没有收藏的题目'}</b><small>{tab === 'wrong' ? '做错的题会自动收进来，考前只刷这一份。' : '拿不准的题收藏起来，回头集中攻一遍。'}</small></div>}</div>}
    <div className="exam-privacy"><ShieldCheck size={15} /><span>错题、收藏与做题记录都留在自己电脑上，换设备前先导出更稳妥。</span></div>
  </section>
}
