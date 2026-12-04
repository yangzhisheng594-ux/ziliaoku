import { useEffect, useState } from 'react'
import { createClient, type User } from '@supabase/supabase-js'
import { Heart, MessageCircle, Plus, LogOut } from 'lucide-react'
import { Booklists } from './Booklists'
import { AdminPanel } from './AdminPanel'
import { Skeleton } from './Skeleton'
import { Loading } from './Loading'

const url = import.meta.env.VITE_COMMUNITY_URL
const key = import.meta.env.VITE_COMMUNITY_ANON_KEY
export const communityClient = url && key ? createClient(url, key) : null
type Post = { id: string; author_id: string; body: string; created_at: string; profiles: { display_name: string } | null }
type Comment = { id: string; body: string; profiles: { display_name: string } | null }
export function Community() {
  const [user, setUser] = useState<User | null>(null)
  const [posts, setPosts] = useState<Post[]>([])
  const [likes, setLikes] = useState<{ post_id: string; user_id: string }[]>([])
  const [comments, setComments] = useState<Comment[]>([])
  const [selected, setSelected] = useState('')
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [name, setName] = useState('')
  const [body, setBody] = useState('')
  const [reply, setReply] = useState('')
  const [auth, setAuth] = useState(false)
  const [compose, setCompose] = useState(false)
  const [register, setRegister] = useState(false)
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState('')
  const [more, setMore] = useState(false)
  const [feedLoading, setFeedLoading] = useState(true)
  const [section, setSection] = useState<'feed' | 'booklists' | 'admin'>('feed')
  const [role, setRole] = useState('user')
  const load = async (append = false) => {
    if (!communityClient) { setFeedLoading(false); return }
    try {
    const offset = append ? posts.length : 0
    const result = await communityClient.from('posts').select('id,author_id,body,created_at,profiles(display_name)').order('created_at', { ascending: false }).range(offset, offset + 19)
    if (result.error) throw result.error
    const next = result.data as unknown as Post[]
    const all = append ? [...posts, ...next] : next
    setPosts(all); setMore(next.length === 20)
    if (all.length) {
      const result = await communityClient.from('likes').select('post_id,user_id').in('post_id', all.map(p => p.id))
      if (result.error) throw result.error
      setLikes(result.data)
    }
    } finally { setFeedLoading(false) }
  }
  const run = async (action: () => Promise<void>) => {
    if (busy) return
    setBusy(true); setMessage('')
    try { await action() } catch (error) { setMessage(error instanceof Error ? error.message : String((error as { message?: string }).message || error)) }
    finally { setBusy(false) }
  }
  useEffect(() => {
    if (!communityClient) return
    void communityClient.auth.getUser().then(async ({ data }) => { setUser(data.user); if (data.user) { const profile = await communityClient.from('profiles').select('role').eq('id', data.user.id).maybeSingle(); setRole(profile.data?.role || 'user') } })
    const { data } = communityClient.auth.onAuthStateChange((_event, session) => {
      const nextUser = session?.user ?? null
      setUser(nextUser)
      if (!nextUser) {
        // 换号/退出后必须丢掉上一账号看到的内容：管理员看得到的隐藏帖子，
        // 不退缓存会留在普通账号的屏幕上（A05）。
        setPosts([]); setLikes([]); setComments([]); setSelected(''); setRole('user')
        // 用未登录身份重新拉一遍，服务端的可见性规则这时才生效
        void load().catch(() => undefined)
      }
      if (!nextUser) return
      void communityClient.from('profiles').select('role').eq('id', nextUser.id).maybeSingle().then(({ data: profile }) => setRole(profile?.role || 'user'))
    })
    void load().catch(error => setMessage(error.message))
    return () => data.subscription.unsubscribe()
  }, [])
  const showComments = async (id: string) => {
    const result = await communityClient!.from('comments').select('id,body,profiles(display_name)').eq('post_id', id).order('created_at').limit(100)
    if (result.error) throw result.error
    setComments(result.data as unknown as Comment[]); setSelected(id)
  }
  return <section className="community"><header className="community-heading"><h1>别哭</h1>{communityClient && section === 'feed' && <button className="icon-button" aria-label={user ? '写帖子' : '登录社区'} onClick={() => user ? setCompose(true) : setAuth(true)}><Plus size={23} /></button>}</header>
    {!communityClient ? <div className="community-empty"><b>社区还没开放</b></div> : <>
      <div className="community-account"><span>{user ? user.user_metadata.display_name || '读者' : '阅读，遇见同路人'}</span><div><button className={section === 'feed' ? 'community-nav-active' : ''} onClick={() => setSection('feed')}>动态</button><button className={section === 'booklists' ? 'community-nav-active' : ''} onClick={() => setSection('booklists')}>书单</button>{role === 'admin' && <button onClick={() => setSection('admin')}>管理</button>}<button onClick={() => void run(async () => { if (user) { const r = await communityClient.auth.signOut(); if (r.error) throw r.error } else setAuth(true) })}>{user ? <LogOut size={17} /> : '登录'}</button></div></div>
      {section === 'booklists' ? <Booklists client={communityClient} user={user} /> : section === 'admin' && role === 'admin' ? <AdminPanel client={communityClient} /> : <>
      {message && <p role="status" className="rain-error">{message}</p>}
      {feedLoading && <Skeleton variant="post" rows={6} />}
      {!feedLoading && posts.map(post => <article className="community-post" key={post.id}><div className="community-author"><span>{post.profiles?.display_name?.slice(0, 1) || '读'}</span><b>{post.profiles?.display_name || '读者'}</b><time>{new Date(post.created_at).toLocaleDateString()}</time></div><p>{post.body}</p><footer><button disabled={busy} onClick={() => void run(() => showComments(post.id))}><MessageCircle size={20} />评论</button><button disabled={busy} className={likes.some(l => l.post_id === post.id && l.user_id === user?.id) ? 'liked' : ''} onClick={() => { if (!user) { setAuth(true); return } void run(async () => { const liked = likes.some(l => l.post_id === post.id && l.user_id === user.id); const r = liked ? await communityClient.from('likes').delete().eq('post_id', post.id).eq('user_id', user.id) : await communityClient.from('likes').insert({ post_id: post.id, user_id: user.id }); if (r.error) throw r.error; await load() }) }}><Heart size={20} />{likes.filter(l => l.post_id === post.id).length}</button>{post.author_id === user?.id && <button disabled={busy} onClick={() => { if (window.confirm('删除这条帖子？')) void run(async () => { const r = await communityClient.from('posts').delete().eq('id', post.id); if (r.error) throw r.error; await load() }) }}>删除</button>}</footer></article>)}
      {!feedLoading && !posts.length && <div className="community-empty"><b>还没有动态</b></div>}{more && <button className="button" disabled={busy} onClick={() => void run(() => load(true))}>{busy ? <Loading size="sm" variant="dots" /> : null}加载更多</button>}
      {(auth || compose || selected) && <div className="import-menu-backdrop"><form className="community-form" onSubmit={event => { event.preventDefault(); void run(async () => {
        if (auth) { const r = register ? await communityClient.auth.signUp({ email, password, options: { data: { display_name: name.trim() } } }) : await communityClient.auth.signInWithPassword({ email, password }); if (r.error) throw r.error; if (register && !r.data.session) setMessage('确认邮件已发出'); setAuth(false); setPassword('') }
        else if (compose && user) { const r = await communityClient.from('posts').insert({ author_id: user.id, body: body.trim() }); if (r.error) throw r.error; setCompose(false); setBody(''); await load() }
        else if (selected && user) { const r = await communityClient.from('comments').insert({ author_id: user.id, post_id: selected, body: reply.trim() }); if (r.error) throw r.error; setReply(''); await showComments(selected) }
      }) }}><div className="import-menu-title"><b>{auth ? register ? '注册社区账号' : '登录社区' : compose ? '分享阅读' : '评论'}</b><button type="button" onClick={() => { setAuth(false); setCompose(false); setSelected('') }}>关闭</button></div>
      {auth ? <>{register && <input required minLength={2} maxLength={30} value={name} onChange={e => setName(e.target.value)} placeholder="昵称" />}<input required type="email" value={email} onChange={e => setEmail(e.target.value)} placeholder="邮箱" autoComplete="email" /><input required type="password" minLength={8} value={password} onChange={e => setPassword(e.target.value)} placeholder="密码（至少 8 位）" autoComplete={register ? 'new-password' : 'current-password'} /><button type="button" onClick={() => setRegister(!register)}>{register ? '已有账号，登录' : '没有账号，注册'}</button></> : compose ? <textarea required maxLength={5000} value={body} onChange={e => setBody(e.target.value)} placeholder="分享你的阅读感受…" /> : <><div className="community-comments">{comments.map(c => <p key={c.id}><b>{c.profiles?.display_name || '读者'}</b> {c.body}</p>)}</div>{user ? <textarea required maxLength={1000} value={reply} onChange={e => setReply(e.target.value)} placeholder="写评论…" /> : <button type="button" onClick={() => { setSelected(''); setAuth(true) }}>登录后评论</button>}</>}
      {message && <p role="alert">{message}</p>}{(auth || user) && <button className="button button-primary" disabled={busy} type="submit">{busy ? '提交中…' : auth ? register ? '注册' : '登录' : '发布'}</button>}</form></div>}
      </>}</>}
  </section>
}

