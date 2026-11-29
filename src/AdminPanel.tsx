import { useEffect, useState } from 'react'
import type { SupabaseClient } from '@supabase/supabase-js'

type Row = { id: string; body?: string; title?: string; status?: string; created_at?: string }
export function AdminPanel({ client }: { client: SupabaseClient }) {
  const [posts, setPosts] = useState<Row[]>([]); const [lists, setLists] = useState<Row[]>([]); const [message, setMessage] = useState('')
  const load = async () => { const [p, b] = await Promise.all([client.from('posts').select('id,body,created_at').order('created_at', { ascending: false }).limit(50), client.from('booklists').select('id,title,status,created_at').order('created_at', { ascending: false }).limit(50)]); if (p.error) throw p.error; if (b.error) throw b.error; setPosts(p.data); setLists(b.data) }
  useEffect(() => { void load().catch(error => setMessage(error.message)) }, [])
  const hide = async (table: string, id: string) => { const result = await client.from(table).update({ status: 'hidden' }).eq('id', id); if (result.error) setMessage(result.error.message); else await load() }
  return <section className="admin-panel"><h2>管理后台</h2><p>审核公开内容，管理员权限由数据库角色控制。</p>{message && <p className="rain-error">{message}</p>}<h3>公开书单</h3>{lists.map(item => <div className="admin-row" key={item.id}><span>{item.title}</span><small>{item.status}</small><button onClick={() => void hide('booklists', item.id)}>隐藏</button></div>)}<h3>动态</h3>{posts.map(item => <div className="admin-row" key={item.id}><span>{item.body}</span><button onClick={() => void hide('posts', item.id)}>隐藏</button></div>)}</section>
}
