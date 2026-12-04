import { useEffect, useState, type FormEvent } from 'react'
import { Bookmark, Plus, BookOpen } from 'lucide-react'
import { Skeleton } from './Skeleton'
import type { SupabaseClient, User } from '@supabase/supabase-js'

type Booklist = { id: string; owner_id: string; title: string; description: string; type: string; visibility: string; updated_at: string }
const labels: Record<string, string> = { personal: '个人书单', course: '课程配套', exam: '考研书单', textbook: '教材书单', custom: '自定义' }

export function Booklists({ client, user }: { client: SupabaseClient; user: User | null }) {
  const [tab, setTab] = useState<'mine' | 'saved' | 'public'>('mine')
  const [lists, setLists] = useState<Booklist[]>([])
  const [saved, setSaved] = useState<string[]>([])
  const [open, setOpen] = useState(false)
  const [title, setTitle] = useState('')
  const [description, setDescription] = useState('')
  const [type, setType] = useState('personal')
  const [visibility, setVisibility] = useState('private')
  const [message, setMessage] = useState('')
  const [loading, setLoading] = useState(true)
  const load = async () => {
    const query = tab === 'mine' && user ? client.from('booklists').select('*').eq('owner_id', user.id).neq('status', 'deleted') : client.from('booklists').select('*').eq('visibility', 'public').eq('status', 'published')
    const result = await query.order('updated_at', { ascending: false })
    if (result.error) throw result.error
    let next = result.data as Booklist[]
    // 收藏列表以前只在「我收藏的」页签里查，切回「公开书单」就显示成未收藏（A13）。
    // 登录后每次加载都取一次收藏，收藏态与页签无关。
    if (user) {
      const fav = await client.from('booklist_favorites').select('booklist_id').eq('user_id', user.id)
      if (fav.error) throw fav.error
      const ids = fav.data.map(item => item.booklist_id)
      setSaved(ids)
      if (tab === 'saved') next = next.filter(item => ids.includes(item.id))
    } else {
      setSaved([])
    }
    setLists(next)
  }
  useEffect(() => { setLoading(true); void load().catch(error => setMessage(error.message)).finally(() => setLoading(false)) }, [tab, user?.id])
  const create = async (event: FormEvent) => {
    event.preventDefault(); if (!user) { setMessage('登录后才能创建书单'); return }
    const result = await client.from('booklists').insert({ owner_id: user.id, title: title.trim(), description: description.trim(), type, visibility }).select().single()
    if (result.error) { setMessage(result.error.message); return }
    setOpen(false); setTitle(''); setDescription(''); await load()
  }
  const toggle = async (list: Booklist) => {
    if (!user) { setMessage('登录后才能收藏书单'); return }
    const has = saved.includes(list.id)
    const result = has ? await client.from('booklist_favorites').delete().eq('booklist_id', list.id).eq('user_id', user.id) : await client.from('booklist_favorites').insert({ booklist_id: list.id, user_id: user.id })
    if (result.error) setMessage(result.error.message); else { setSaved(has ? saved.filter(id => id !== list.id) : [...saved, list.id]); if (tab === 'saved') await load() }
  }
  return <section className="booklists"><header className="booklists-heading"><div><span className="section-eyebrow">我的阅读清单</span><h2>书单</h2><p>整理课程、教材和备考资料，也可以收藏别人公开的书单。</p></div><button className="button button-primary" onClick={() => setOpen(true)}><Plus size={16} />新建书单</button></header>
    <nav className="booklist-tabs"><button className={tab === 'mine' ? 'active' : ''} onClick={() => setTab('mine')}>我创建的</button><button className={tab === 'saved' ? 'active' : ''} onClick={() => setTab('saved')}>我收藏的</button><button className={tab === 'public' ? 'active' : ''} onClick={() => setTab('public')}>公开书单</button></nav>
    {message && <p className="rain-error">{message}</p>}{loading ? <Skeleton variant="list" rows={4} /> : lists.length ? <div className="booklist-grid">{lists.map(list => <article className="booklist-card" key={list.id}><div className="booklist-cover"><BookOpen size={25} /></div><div className="booklist-card-body"><span>{labels[list.type] || '书单'}</span><h3>{list.title}</h3><p>{list.description || '这份书单还没写简介'}</p><small>更新于 {new Date(list.updated_at).toLocaleDateString()}</small></div>{tab !== 'mine' && <button className={`booklist-save ${saved.includes(list.id) ? 'saved' : ''}`} onClick={() => void toggle(list)} title={saved.includes(list.id) ? '取消收藏' : '收藏书单'}><Bookmark size={16} fill={saved.includes(list.id) ? 'currentColor' : 'none'} /></button>}</article>)}</div> : <div className="community-empty"><b>{tab === 'mine' ? '还没有书单' : tab === 'saved' ? '还没有收藏书单' : '还没有公开书单'}</b></div>}
    {open && <div className="import-menu-backdrop"><form className="community-form" onSubmit={event => void create(event)}><div className="import-menu-title"><b>新建书单</b><button type="button" onClick={() => setOpen(false)}>关闭</button></div><input required maxLength={80} value={title} onChange={event => setTitle(event.target.value)} placeholder="例如：2026 秋季生物学教材" /><textarea maxLength={500} value={description} onChange={event => setDescription(event.target.value)} placeholder="书单简介" /><select value={type} onChange={event => setType(event.target.value)}>{Object.entries(labels).map(([key, label]) => <option key={key} value={key}>{label}</option>)}</select><label className="booklist-visibility"><input type="checkbox" checked={visibility === 'public'} onChange={event => setVisibility(event.target.checked ? 'public' : 'private')} />公开这个书单，允许其他人收藏</label><button className="button button-primary" type="submit">创建书单</button></form></div>}
  </section>
}
