import { useEffect, useState } from 'react'
import { Clock, Check, BookOpen, NotebookPen, Library, History, ChevronLeft, ChevronRight, Trash2, Repeat2, ShieldCheck, ClipboardCopy } from 'lucide-react'
import type { DocumentRecord } from './lib/storage'
import { nativeBuildInfo, clearWebCache } from './lib/buildInfo'
import { copyWithStamp, setCopyWithStamp } from './lib/recorderPrefs'
export function ProfilePage({ documents, noteCount, shelfCount, trashCount, onNavigate, onOpen }: { documents: DocumentRecord[]; noteCount:number; shelfCount:number; trashCount:number; onNavigate:(page:'notes'|'shelf'|'trash'|'review'|'privacy')=>void; onOpen:(doc:DocumentRecord)=>void }) {
  const [filter,setFilter] = useState<'reading'|'finished'|'history'|'time'|null>(null)
  // 复制文稿带不带 [00:12] 时间戳：存本机，录音页每次复制时现读
  const [copyStamp,setCopyStamp] = useState(copyWithStamp)
  useEffect(() => {
    const back = (event: Event) => { if (filter) { event.preventDefault(); setFilter(null) } }
    window.addEventListener('library-back', back)
    return () => window.removeEventListener('library-back', back)
  }, [filter])
  const build = nativeBuildInfo()
  const seconds = JSON.parse(localStorage.getItem('reading-seconds') || '{}') as Record<string,number>
  const byDoc = JSON.parse(localStorage.getItem('reading-seconds-by-doc') || '{}') as Record<string,number>
  const total = Object.values(seconds).reduce((a,b)=>a+b,0)
  const readDocs = documents.filter(d => (byDoc[d.id] || 0) > 0 || d.lastReadAt).sort((a,b)=>(byDoc[b.id]||0)-(byDoc[a.id]||0))
  const reading = documents.filter(d=>d.lastReadAt && d.progress<100)
  const finished = documents.filter(d=>d.progress>=100)
  const history = documents.filter(d=>d.lastReadAt).sort((a,b)=>(b.lastReadAt||0)-(a.lastReadAt||0))
  if(filter) return <section><button className="back-link" onClick={()=>setFilter(null)}><ChevronLeft />返回</button><h2>{{reading:'在读',finished:'读完',history:'浏览记录',time:'阅读时长'}[filter]}</h2>{filter==='time' ? (readDocs.length ? <div className="reading-time-list">{readDocs.map(d => {
    const sec = Math.max(0, Math.round(byDoc[d.id] || 0))
    const mins = Math.floor(sec / 60)
    const label = mins >= 1 ? `${mins} 分钟` : sec > 0 ? `${sec} 秒` : '还没计时'
    return <button className="reading-time-row" key={d.id} onClick={()=>onOpen(d)}>
      <span className="reading-time-icon"><BookOpen size={18} /></span>
      <span className="reading-time-main"><b>{d.name.replace(/\.[^.]+$/, '')}</b><small>{label} · 已读 {Math.round(d.progress||0)}%</small></span>
      <ChevronRight size={17} />
    </button>
  })}</div> : <p className="reading-time-empty">还没有阅读记录</p>) : (filter==='reading'?reading:filter==='finished'?finished:history).map(d=><button className="profile-document" key={d.id} onClick={()=>onOpen(d)}><BookOpen size={20}/>{d.name}</button>)}</section>
  return <section className="personal-page weread-me">
    <header className="me-header">
      <img src="/app-icon.png" alt=""/>
      <div className="me-name-row"><h1>我</h1><span className="me-badge">{__APP_VERSION__}</span></div>
    </header>
    <div className="me-group me-duo">
      <button onClick={()=>setFilter('time')}><span className="personal-symbol orange"><Clock/></span><span className="me-duo-text"><b>阅读时长</b><small>{Math.floor(total/60)} 分钟</small></span></button>
      <button onClick={()=>setFilter('reading')}><span className="personal-symbol green"><BookOpen/></span><span className="me-duo-text"><b>在读</b><small>{reading.length} 本</small></span></button>
    </div>
    <div className="me-group me-list">
      <button onClick={()=>setFilter('finished')}><span className="personal-symbol coral"><Check/></span><span className="me-list-text"><b>读完</b><small>{finished.length} 本</small></span><ChevronRight size={18}/></button>
      <button onClick={()=>onNavigate('notes')}><span className="personal-symbol pink"><NotebookPen/></span><span className="me-list-text"><b>笔记</b><small>{noteCount} 条</small></span><ChevronRight size={18}/></button>
      <button role="switch" aria-checked={copyStamp} aria-label="复制文稿带时间戳" onClick={()=>{ const next = !copyStamp; setCopyStamp(next); setCopyWithStamp(next) }}>
        <span className="personal-symbol orange"><ClipboardCopy/></span>
        <span className="me-list-text"><b>复制文稿带时间戳</b><small>{copyStamp ? '每行开头带 [00:12]' : '只复制正文，不带时间戳'}</small></span>
        <span className={`me-switch${copyStamp ? ' on' : ''}`} aria-hidden="true" />
      </button>
    </div>
    <div className="me-group me-review">
      <div className="me-review-head"><b>复习进度</b><small>{documents.length ? Math.round(documents.reduce((sum,d)=>sum+(d.progress||0),0)/documents.length) : 0}%</small></div>
      <div className="me-review-track"><i style={{ width: `${documents.length ? documents.reduce((sum,d)=>sum+(d.progress||0),0)/documents.length : 0}%` }} /></div>
      <div className="me-review-note">{reading.length} 本在读 · {finished.length} 本读完</div>
      <button className="me-review-go" onClick={()=>onNavigate('review')}><Repeat2 size={16}/><span>我的复习</span><ChevronRight size={17}/></button>
    </div>
    <div className="me-group me-duo">
      <button onClick={()=>onNavigate('shelf')}><span className="personal-symbol teal"><Library/></span><span className="me-duo-text"><b>书架</b><small>{shelfCount} 个书架</small></span></button>
      <button onClick={()=>setFilter('history')}><span className="personal-symbol blue"><History/></span><span className="me-duo-text"><b>浏览记录</b><small>{history.length} 本</small></span></button>
    </div>
    <div className="me-group me-list">
      <button onClick={()=>onNavigate('trash')}><span className="personal-symbol grey"><Trash2/></span><span className="me-list-text"><b>最近删除</b><small>{trashCount ? `${trashCount} 份，可恢复或彻底删除` : '删除的资料会保留在这里'}</small></span><ChevronRight size={18}/></button>
      <button onClick={()=>onNavigate('privacy')}><span className="personal-symbol grey"><ShieldCheck/></span><span className="me-list-text"><b>隐私政策与使用说明</b><small>数据只存本机；不会用就点这里</small></span><ChevronRight size={18}/></button>
    </div>
    <div className={`personal-version${build && build.versionName !== __APP_VERSION__ ? ' stale' : ''}`}>
      资料哭 · 界面 {__APP_VERSION__}
      {build ? ` · 安装包 ${build.versionName}（${build.packageName}）` : ''}
      {build && build.versionName !== __APP_VERSION__ ? ' · 版本不一致，点下方按钮清缓存' : ''}
    </div>
    {build && build.versionName !== __APP_VERSION__ && (
      <button
        className="button button-primary"
        onClick={() => {
          localStorage.removeItem(`zlk-cache-reset-${build.versionName}-${__APP_VERSION__}`)
          clearWebCache()
        }}
      >
        清除旧缓存并重启界面
      </button>
    )}
  </section>
}


