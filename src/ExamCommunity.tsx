import { useEffect, useMemo, useRef, useState } from 'react'
import { ArrowDownUp, Bell, BookOpen, Check, Download, Heart, Plus, Search, Send, ShieldCheck, Star, Upload, X } from 'lucide-react'
import { ensureSeed, filterSensitive, getAll, getMeta, newId, put, setMeta, type Feedback, type Material } from './lib/localStore'

/** 投稿只存了文件没有名字时，按标题 + 类型补一个能交给阅读器的文件名。 */
function materialFileName(item: Material): string {
  if (item.fileName) return item.fileName
  const base = item.title.replace(/[\\/:*?"<>|]/g, '_').slice(0, 40) || '资料'
  return `${base}.${item.kind === 'image' ? 'png' : 'pdf'}`
}

// 社区服务还没接入：没有服务器、没有审核、没有稿费。文案必须说实话，不能写成已经在运营的样子。
const ANNOUNCEMENTS = [
  { id: 'a1', title: '资料都留在自己电脑上', body: '投稿、点赞和收藏只存在这台设备，不会上传，内容更私密。', at: '2026-12-02' },
  { id: 'a2', title: '投稿暂时只有自己能看', body: '投稿只存在这台设备，不会被别人改动。', at: '2026-12-02' },
  { id: 'a3', title: '没有私信与交易', body: '这里不聊天也不收款，省得踩到私下交易的坑。', at: '2026-12-02' },
]

/** 真题社区（本机演示版）：资料与投稿全部只在本机，没有服务器、审核与稿费；文件跳转网盘。 */
export function ExamCommunity({ onQuiz, onOpenMaterial }: { onQuiz?: () => void; onOpenMaterial?: (name: string, blob: Blob) => void } = {}) {
  const [materials, setMaterials] = useState<Material[]>([])
  const [query, setQuery] = useState('')
  const [sort, setSort] = useState<'latest' | 'hot'>('hot')
  const [favorites, setFavorites] = useState<string[]>([])
  const [liked, setLiked] = useState<string[]>([])
  const [section, setSection] = useState<'feed' | 'announce' | 'favorite' | 'feedback'>('feed')
  const [form, setForm] = useState(false)
  const [title, setTitle] = useState('')
  const [course, setCourse] = useState('')
  const [subject, setSubject] = useState('')
  const [tags, setTags] = useState('')
  const [netdisk, setNetdisk] = useState('')
  const [kind, setKind] = useState<'pdf' | 'image'>('pdf')
  const [file, setFile] = useState<File | null>(null)
  const [message, setMessage] = useState('')
  const [feedbackType, setFeedbackType] = useState<'bug' | 'idea'>('bug')
  const [feedbackBody, setFeedbackBody] = useState('')
  const fileRef = useRef<HTMLInputElement>(null)

  const load = async () => {
    await ensureSeed()
    const [rows, fav, likedRows] = await Promise.all([getAll<Material>('materials'), getMeta<string[]>('favorite-materials', []), getMeta<string[]>('liked-materials', [])])
    setMaterials(rows)
    setFavorites(fav)
    setLiked(likedRows)
  }
  useEffect(() => { void load().catch(e => setMessage(String(e))) }, [])

  const visible = useMemo(() => {
    const q = query.trim().toLowerCase()
    return materials
      .filter(item => item.status === 'approved' && (!q || `${item.title} ${item.course} ${item.subject} ${item.tags.join(' ')}`.toLowerCase().includes(q)))
      .sort((a, b) => sort === 'hot' ? b.likes - a.likes : b.createdAt - a.createdAt)
  }, [materials, query, sort])

  const toggleLike = async (id: string) => {
    const current = materials.find(item => item.id === id)
    if (!current) return
    const isLiked = liked.includes(id)
    const next = isLiked ? liked.filter(item => item !== id) : [...liked, id]
    await setMeta('liked-materials', next)
    setLiked(next)
    await put('materials', { ...current, likes: Math.max(0, current.likes + (isLiked ? -1 : 1)) })
    await load()
  }

  const toggleFavorite = async (id: string) => {
    const next = favorites.includes(id) ? favorites.filter(item => item !== id) : [...favorites, id]
    await setMeta('favorite-materials', next)
    setFavorites(next)
  }

  const download = (item: Material) => {
    if (item.netdiskUrl) { window.open(item.netdiskUrl, '_blank', 'noopener,noreferrer'); return }
    if (item.blob?.size && onOpenMaterial) { openMaterial(item); return }
    setMessage('这份资料还没附文件')
  }

  /** 有附件就在阅读器里打开；投稿只填了网盘链接的，走下载。 */
  const openMaterial = (item: Material) => {
    if (!item.blob?.size || !onOpenMaterial) { setMessage('这份资料还没有附件'); return }
    onOpenMaterial(materialFileName(item), item.blob)
  }

  const submit = async () => {
    setMessage('')
    if (!title.trim()) { setMessage('请填写资料标题'); return }
    if (file && file.size > 40 * 1024 * 1024) { setMessage('单个文件请控制在 40MB 以内'); return }
    const record: Material = {
      id: newId('mat'), title: title.trim(), course: course.trim() || '待补标', subject: subject.trim() || '待补标',
      kind, source: 'user', netdiskUrl: netdisk.trim(), tags: tags.split(/[,，\s]+/).filter(Boolean),
      likes: 0, createdAt: Date.now(), status: 'pending', fileName: file?.name ?? '', blob: file ?? undefined,
    }
    await put('materials', record)
    setForm(false); setTitle(''); setCourse(''); setSubject(''); setTags(''); setNetdisk(''); setFile(null)
    await load()
    setMessage('已存进「我的投稿」')
  }

  const submitFeedback = async () => {
    if (!feedbackBody.trim()) { setMessage('写点内容才能存下这条反馈'); return }
    if (filterSensitive(feedbackBody)) { setMessage('这条反馈有不适宜内容'); return }
    await put('feedbacks', { id: newId('fb'), type: feedbackType, body: feedbackBody.trim(), createdAt: Date.now() } satisfies Feedback)
    setFeedbackBody(''); setMessage('反馈已存好')
  }

  const mine = materials.filter(item => item.source === 'user')

  /** 「我的投稿」里把附件找回来：附了文件就下载原文件，只填了网盘链接就打开链接（A10）。 */
  const openSubmission = (item: Material) => {
    if (item.blob && item.blob.size) {
      const url = URL.createObjectURL(item.blob)
      const link = document.createElement('a')
      link.href = url
      link.download = item.fileName || item.title
      link.click()
      window.setTimeout(() => URL.revokeObjectURL(url), 5000)
      setMessage('已开始导出投稿附件')
      return
    }
    if (item.netdiskUrl) { window.open(item.netdiskUrl, '_blank', 'noopener,noreferrer'); return }
    setMessage('这条投稿没有附文件')
  }

  return <section className="exam-page">
    <header className="exam-head"><div><h1>真题社区</h1><p>历年题目集中一处，资料和投稿都留在自己电脑上</p></div><div className="exam-head-actions">{onQuiz && <button className="button button-secondary" onClick={onQuiz}>刷题</button>}<button className="button button-primary" onClick={() => setForm(!form)}><Plus size={16} />投稿真题</button></div></header>

    {message && <p role="status" className="exam-message">{message}</p>}

    {form && <div className="exam-form">
      <div className="exam-form-title"><b>投稿真题</b><button className="icon-button" aria-label="关闭" onClick={() => setForm(false)}><X size={18} /></button></div>
      <div className="exam-form-grid">
        <label className="field-label">资料标题<input value={title} onChange={e => setTitle(e.target.value)} placeholder="例如：水域生态学 2024 期末 A 卷" /></label>
        <label className="field-label">课程（选填）<input value={course} onChange={e => setCourse(e.target.value)} placeholder="例如：水域生态学" /></label>
        <label className="field-label">科目（选填）<input value={subject} onChange={e => setSubject(e.target.value)} placeholder="留空显示「待补标」" /></label>
        <label className="field-label">标签（选填，逗号分隔）<input value={tags} onChange={e => setTags(e.target.value)} placeholder="期末, 真题" /></label>
        <label className="field-label">网盘链接（选填）<input value={netdisk} onChange={e => setNetdisk(e.target.value)} placeholder="https://…" /></label>
        <label className="field-label">文件类型<select value={kind} onChange={e => setKind(e.target.value as 'pdf' | 'image')}><option value="pdf">PDF</option><option value="image">图片</option></select></label>
      </div>
      <div className="exam-file-row"><input ref={fileRef} className="visually-hidden" type="file" accept={kind === 'pdf' ? '.pdf' : 'image/*'} onChange={e => setFile(e.target.files?.[0] ?? null)} /><button className="button button-secondary" onClick={() => fileRef.current?.click()}><Upload size={16} />选择文件</button><span>{file ? `${file.name} · ${(file.size / 1024).toFixed(0)} KB` : '文件只留在本机，不会上传、不会公开'}</span></div>
      <div className="exam-form-footer"><small>投稿只存在这台设备，不会上传。</small><button className="button button-primary" onClick={() => void submit()}><Send size={15} />保存到本机</button></div>
    </div>}

    <div className="exam-tabs">
      <button className={section === 'feed' ? 'active' : ''} onClick={() => setSection('feed')}>资料</button>
      <button className={section === 'announce' ? 'active' : ''} onClick={() => setSection('announce')}>公告</button>
      <button className={section === 'favorite' ? 'active' : ''} onClick={() => setSection('favorite')}>收藏 <small>{favorites.length}</small></button>
      <button className={section === 'feedback' ? 'active' : ''} onClick={() => setSection('feedback')}>反馈</button>
    </div>

    {section === 'feed' && <>
      <div className="exam-toolbar"><label className="search-box"><Search size={16} /><input value={query} onChange={e => setQuery(e.target.value)} placeholder="搜索课程、科目、标签" /></label><button className="button button-secondary" onClick={() => setSort(sort === 'hot' ? 'latest' : 'hot')}><ArrowDownUp size={15} />{sort === 'hot' ? '按热度' : '按最新'}</button></div>
      <div className="exam-list">{visible.map(item => <article className="exam-card" key={item.id}>
        <div className="exam-card-icon">{item.kind === 'pdf' ? 'PDF' : '图'}</div>
        <div className="exam-card-main"><b>{item.title}</b><small>{item.course} · {item.subject}{item.tags.length ? ` · ${item.tags.join(' / ')}` : ''}</small><span>{new Date(item.createdAt).toLocaleDateString('zh-CN')} · {item.source === 'seed' ? '站内存量' : '用户投稿'}</span></div>
        <div className="exam-card-actions"><button title={liked.includes(item.id) ? '取消点赞' : '点赞'} aria-label={liked.includes(item.id) ? '取消点赞' : '点赞'} aria-pressed={liked.includes(item.id)} className={liked.includes(item.id) ? 'liked' : ''} onClick={() => void toggleLike(item.id)}><Heart size={16} />{item.likes}</button><button title="收藏" aria-label="收藏" className={favorites.includes(item.id) ? 'favorited' : ''} onClick={() => void toggleFavorite(item.id)}><Star size={16} /></button>{item.blob?.size ? <button className="button button-secondary" onClick={() => openMaterial(item)}><BookOpen size={15} />打开</button> : null}{item.netdiskUrl ? <button className="button button-secondary" onClick={() => download(item)}><Download size={15} />免费下载</button> : <button className="button button-secondary" title="这份资料还没附文件，收藏后更新时能看到" onClick={() => download(item)}><Download size={15} />暂无文件</button>}</div>
      </article>)}{!visible.length && <div className="community-empty"><b>没找到相关资料</b></div>}</div>
      {mine.length > 0 && <div className="exam-mine"><div className="recorder-subhead"><b>我的投稿</b><small>{mine.length} 份</small></div>{mine.map(item => <div className="exam-mine-row" key={item.id}><span>{item.title}</span><em className={item.status === 'approved' ? 'approved' : ''}>{item.status === 'approved' ? '本机可见' : '仅存本机'}</em><button className="button button-secondary" onClick={() => openSubmission(item)} disabled={!item.blob?.size && !item.netdiskUrl}>{item.blob?.size ? '打开附件' : item.netdiskUrl ? '打开链接' : '无附件'}</button></div>)}</div>}
    </>}

    {section === 'announce' && <div className="exam-announce">{ANNOUNCEMENTS.map(item => <article key={item.id}><span className="announce-icon"><Bell size={16} /></span><div><b>{item.title}</b><p>{item.body}</p><time>{item.at}</time></div></article>)}</div>}

    {section === 'favorite' && <div className="exam-list">{materials.filter(item => favorites.includes(item.id)).map(item => <article className="exam-card" key={item.id}><div className="exam-card-icon">{item.kind === 'pdf' ? 'PDF' : '图'}</div><div className="exam-card-main"><b>{item.title}</b><small>{item.course} · {item.subject}</small></div><div className="exam-card-actions">{item.blob?.size ? <button className="button button-secondary" onClick={() => openMaterial(item)}><BookOpen size={15} />打开</button> : null}<button className="button button-secondary" onClick={() => void toggleFavorite(item.id)}><Star size={15} />取消收藏</button>{item.netdiskUrl ? <button className="button button-primary" onClick={() => download(item)}><Download size={15} />下载</button> : <button className="button button-primary" title="这份资料还没附文件" onClick={() => download(item)}><Download size={15} />暂无文件</button>}</div></article>)}{!favorites.length && <div className="community-empty"><b>还没有收藏的资料</b></div>}</div>}

    {section === 'feedback' && <div className="exam-feedback"><p>把遇到的问题和建议攒在这里，改进时一条条对着看。</p><div className="exam-feedback-types"><button className={feedbackType === 'bug' ? 'active' : ''} onClick={() => setFeedbackType('bug')}>问题反馈</button><button className={feedbackType === 'idea' ? 'active' : ''} onClick={() => setFeedbackType('idea')}>功能建议</button></div><textarea value={feedbackBody} onChange={e => setFeedbackBody(e.target.value)} rows={5} placeholder="描述遇到的问题或想要的功能…" /><button className="button button-primary" onClick={() => void submitFeedback()}><Send size={15} />保存到本机</button></div>}

    <div className="exam-privacy"><ShieldCheck size={15} /><span>资料、投稿和收藏都留在自己电脑上，不上传、不私信、不交易。</span><Check size={14} /></div>
  </section>
}


