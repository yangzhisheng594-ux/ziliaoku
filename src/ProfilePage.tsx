import { useEffect, useState } from 'react'
import { Clock, Check, BookOpen, NotebookPen, Library, History, ChevronLeft, ChevronRight, Trash2, Sparkles, Eye, EyeOff } from 'lucide-react'
import type { DocumentRecord } from './lib/storage'
import { nativeBuildInfo, clearWebCache } from './lib/buildInfo'
import { isAiConfigured, loadAiConfig, saveAiConfig, type AiConfig } from './lib/aiNotes'

/** 课堂提纲模型：开发者参数收在这里，主界面（录音详情）不出现地址和密钥。 */
function AiSettings({ onBack }: { onBack: () => void }) {
  const [config, setConfig] = useState<AiConfig>(() => loadAiConfig())
  const [showKey, setShowKey] = useState(false)
  const [saved, setSaved] = useState(false)
  const commit = () => {
    const next = { ...config, baseUrl: config.baseUrl.trim(), model: config.model.trim(), apiKey: config.apiKey.trim() }
    setConfig(next); saveAiConfig(next); setSaved(true)
  }
  return <section className="personal-page">
    <button className="back-link" onClick={onBack}><ChevronLeft />返回</button>
    <h2>课堂提纲模型</h2>
    <p className="me-settings-note">把录音文稿整理成提纲用的接口。兼容 OpenAI 格式：本机 Ollama / LM Studio，或各家云端都行。<b>密钥只存这台设备，不上传。</b></p>
    <div className="me-settings-form">
      <label className="field-label">服务器地址<input value={config.baseUrl} onChange={e => { setConfig({ ...config, baseUrl: e.target.value }); setSaved(false) }} placeholder="http://127.0.0.1:1234/v1" inputMode="url" autoCapitalize="off" autoCorrect="off" spellCheck={false} /></label>
      <label className="field-label">模型名<input value={config.model} onChange={e => { setConfig({ ...config, model: e.target.value }); setSaved(false) }} placeholder="qwen2.5-7b-instruct" autoCapitalize="off" autoCorrect="off" spellCheck={false} /></label>
      <label className="field-label">密钥（可空）
        <span className="me-key-row">
          <input value={config.apiKey} onChange={e => { setConfig({ ...config, apiKey: e.target.value }); setSaved(false) }} type={showKey ? 'text' : 'password'} autoCapitalize="off" autoCorrect="off" spellCheck={false} />
          <button className="icon-button" aria-label={showKey ? '隐藏密钥' : '显示密钥'} onClick={() => setShowKey(!showKey)}>{showKey ? <EyeOff size={16} /> : <Eye size={16} />}</button>
        </span>
      </label>
      <div className="me-settings-foot">
        <small>{saved ? '已保存' : isAiConfigured(config) ? '填好点保存' : '地址和模型名都要填'}</small>
        <button className="button button-primary" onClick={commit} disabled={!isAiConfigured({ ...config, baseUrl: config.baseUrl.trim(), model: config.model.trim() })}>保存</button>
      </div>
    </div>
  </section>
}
export function ProfilePage({ documents, noteCount, shelfCount, trashCount, onNavigate, onOpen }: { documents: DocumentRecord[]; noteCount:number; shelfCount:number; trashCount:number; onNavigate:(page:'notes'|'shelf'|'trash')=>void; onOpen:(doc:DocumentRecord)=>void }) {
  const [filter,setFilter] = useState<'reading'|'finished'|'history'|'time'|'ai'|null>(null)
  useEffect(() => {
    const back = (event: Event) => { if (filter) { event.preventDefault(); setFilter(null) } }
    window.addEventListener('library-back', back)
    return () => window.removeEventListener('library-back', back)
  }, [filter])
  const build = nativeBuildInfo()
  const seconds = JSON.parse(localStorage.getItem('reading-seconds') || '{}') as Record<string,number>
  const total = Object.values(seconds).reduce((a,b)=>a+b,0)
  const reading = documents.filter(d=>d.lastReadAt && d.progress<100)
  const finished = documents.filter(d=>d.progress>=100)
  const history = documents.filter(d=>d.lastReadAt).sort((a,b)=>(b.lastReadAt||0)-(a.lastReadAt||0))
  if(filter==='ai') return <AiSettings onBack={()=>setFilter(null)} />
  if(filter) return <section><button className="back-link" onClick={()=>setFilter(null)}><ChevronLeft />返回</button><h2>{{reading:'在读',finished:'读完',history:'浏览记录',time:'阅读时长'}[filter]}</h2>{filter==='time' ? Object.entries(seconds).sort().reverse().map(([day,value])=><p key={day}>{day} · {Math.floor(value/60)} 分钟</p>) : (filter==='reading'?reading:filter==='finished'?finished:history).map(d=><button className="profile-document" key={d.id} onClick={()=>onOpen(d)}><BookOpen size={20}/>{d.name}</button>)}</section>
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
    </div>
    <div className="me-group me-review">
      <div className="me-review-head"><b>复习进度</b><small>{documents.length ? Math.round(documents.reduce((sum,d)=>sum+(d.progress||0),0)/documents.length) : 0}%</small></div>
      <div className="me-review-track"><i style={{ width: `${documents.length ? documents.reduce((sum,d)=>sum+(d.progress||0),0)/documents.length : 0}%` }} /></div>
      <div className="me-review-note">{reading.length} 本在读 · {finished.length} 本读完</div>
    </div>
    <div className="me-group me-duo">
      <button onClick={()=>onNavigate('shelf')}><span className="personal-symbol teal"><Library/></span><span className="me-duo-text"><b>书架</b><small>{shelfCount} 个书架</small></span></button>
      <button onClick={()=>setFilter('history')}><span className="personal-symbol blue"><History/></span><span className="me-duo-text"><b>浏览记录</b><small>{history.length} 本</small></span></button>
    </div>
    <div className="me-group me-list">
      <button onClick={()=>onNavigate('trash')}><span className="personal-symbol grey"><Trash2/></span><span className="me-list-text"><b>最近删除</b><small>{trashCount ? `${trashCount} 份，可恢复或彻底删除` : '删除的资料会保留在这里'}</small></span><ChevronRight size={18}/></button>
      <button onClick={()=>setFilter('ai')}><span className="personal-symbol violet"><Sparkles/></span><span className="me-list-text"><b>课堂提纲模型</b><small>{isAiConfigured(loadAiConfig()) ? '已接好，录音详情里能生成提纲' : '没接，提纲暂时用不了'}</small></span><ChevronRight size={18}/></button>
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


