import { useEffect, useState } from 'react'
import {
  ChevronLeft, ChevronRight, BookOpen, PenLine, Mic, HardDrive, Info,
  FileText, ShieldCheck, Trash2, RotateCcw, Download, Languages,
} from 'lucide-react'
import { copyWithStamp, setCopyWithStamp } from './lib/recorderPrefs'
import {
  ERASER_SIZE_OPTIONS, RECORD_MODE_OPTIONS,
  clearReadingSeconds, eraserRadius, eraserSize, fillsContent, recordMode,
  setEraserSize, setFillsContent, setRecordMode, totalReadingSeconds,
  type EraserSize, type RecordModeId,
} from './lib/appPrefs'
import { formatGroups, formatSummary } from './lib/readerFormats'
import { clearWebCache, nativeBuildInfo } from './lib/buildInfo'
import { UpdatePanel } from './UpdatePanel'
import './Settings.css'

/**
 * 设置页：只放「用户会主动想改」的东西。
 * 每个开关都对应一个真在用的键（appPrefs / recorderPrefs），不做装饰性选项。
 */
export function SettingsPage({
  onBack, onNavigate, trashCount,
}: {
  onBack: () => void
  onNavigate: (page: 'trash' | 'privacy') => void
  trashCount: number
}) {
  const [fill, setFill] = useState(fillsContent)
  const [size, setSize] = useState<EraserSize>(eraserSize)
  const [mode, setMode] = useState<RecordModeId>(recordMode)
  const [stamp, setStamp] = useState(copyWithStamp)
  const [seconds, setSeconds] = useState(totalReadingSeconds)
  const [showFormats, setShowFormats] = useState(false)
  const [showUpdate, setShowUpdate] = useState(false)
  const [toast, setToast] = useState('')
  const build = nativeBuildInfo()
  const summary = formatSummary()
  const groups = formatGroups()

  // 安卓实体返回键：先关设置页，而不是退出 App
  useEffect(() => {
    const back = (event: Event) => { event.preventDefault(); onBack() }
    window.addEventListener('library-back', back)
    return () => window.removeEventListener('library-back', back)
  }, [onBack])

  useEffect(() => {
    if (!toast) return
    const timer = window.setTimeout(() => setToast(''), 1800)
    return () => window.clearTimeout(timer)
  }, [toast])

  const minutes = Math.floor(seconds / 60)

  return <section className="settings-page">
    <header className="settings-head">
      <button type="button" className="settings-back" aria-label="返回" onClick={onBack}><ChevronLeft size={22} /></button>
      <h1>设置</h1>
    </header>

    <div className="settings-group">
      <p className="settings-title"><BookOpen size={15} />阅读</p>
      <div className="settings-row">
        <span className="settings-row-text"><b>PDF 内容填满</b><small>按内容裁掉白边再放大；关掉就是整页显示</small></span>
        <button
          type="button" role="switch" aria-checked={fill} aria-label="PDF 内容填满"
          className={`settings-switch${fill ? ' on' : ''}`}
          onClick={() => { const next = !fill; setFill(next); setFillsContent(next) }}
        />
      </div>
      <div className="settings-row settings-row-note">
        <span className="settings-row-text"><b>打开 PDF 默认版式</b><small>连续滚动（固定）；单页 / 双页在阅读器顶部切换，不会记住</small></span>
        <span className="settings-tag">连续滚动</span>
      </div>
    </div>

    <div className="settings-group">
      <p className="settings-title"><PenLine size={15} />批注</p>
      <div className="settings-row settings-row-stack">
        <span className="settings-row-text"><b>橡皮大小</b><small>碰到哪擦哪，只有落进圈里的那段笔迹会消失（{eraserRadius(size)} 像素半径）</small></span>
        <div className="settings-chips" role="radiogroup" aria-label="橡皮大小">
          {ERASER_SIZE_OPTIONS.map(option => <button
            key={option.id} type="button" role="radio" aria-checked={size === option.id}
            className={`settings-chip${size === option.id ? ' active' : ''}`}
            onClick={() => { setSize(option.id); setEraserSize(option.id) }}
          >{option.label}</button>)}
        </div>
      </div>
    </div>

    <div className="settings-group">
      <p className="settings-title"><Mic size={15} />录音</p>
      <div className="settings-row settings-row-stack">
        <span className="settings-row-text"><b>默认录音模式</b><small>下次进录音页自动选中，进去还能临时换</small></span>
        <div className="settings-chips" role="radiogroup" aria-label="默认录音模式">
          {RECORD_MODE_OPTIONS.map(option => <button
            key={option.id} type="button" role="radio" aria-checked={mode === option.id}
            className={`settings-chip${mode === option.id ? ' active' : ''}`}
            onClick={() => { setMode(option.id); setRecordMode(option.id) }}
          >{option.label}</button>)}
        </div>
      </div>
      <div className="settings-row">
        <span className="settings-row-text"><b>复制文稿带时间戳</b><small>{stamp ? '每行开头带 [00:12]' : '只复制正文，粘出去就能用'}</small></span>
        <button
          type="button" role="switch" aria-checked={stamp} aria-label="复制文稿带时间戳"
          className={`settings-switch${stamp ? ' on' : ''}`}
          onClick={() => { const next = !stamp; setStamp(next); setCopyWithStamp(next) }}
        />
      </div>
    </div>

    <div className="settings-group">
      <p className="settings-title"><Languages size={15} />翻译</p>
      <div className="settings-row">
        <span className="settings-row-text"><b>悬浮字幕自动翻译</b><small>尚未开发，敬请期待</small></span>
        <button
          type="button" role="switch" aria-checked={false} aria-label="悬浮字幕自动翻译（尚未开发）"
          className="settings-switch"
          onClick={() => setToast('尚未开发，敬请期待')}
        />
      </div>
    </div>

    <div className="settings-group">
      <p className="settings-title"><HardDrive size={15} />存储与数据</p>
      <div className="settings-row">
        <span className="settings-row-text"><b>阅读时长</b><small>{minutes >= 1 ? `${minutes} 分钟` : seconds > 0 ? `${seconds} 秒` : '还没开始计时'}</small></span>
        <button
          type="button" className="settings-text-button"
          onClick={() => { if (!window.confirm('清空阅读时长统计？书架、笔记、批注都不受影响。')) return; clearReadingSeconds(); setSeconds(0) }}
        ><RotateCcw size={15} />清空</button>
      </div>
      <button type="button" className="settings-row settings-row-button" onClick={() => onNavigate('trash')}>
        <span className="settings-row-text"><b>最近删除</b><small>{trashCount ? `${trashCount} 份，可以恢复或彻底删掉` : '删掉的资料会先放这里'}</small></span>
        <Trash2 size={17} className="settings-row-end" />
      </button>
      {build && <div className="settings-row">
        <span className="settings-row-text"><b>界面缓存</b><small>白屏 / 更新后图标错乱时清一次</small></span>
        <button type="button" className="settings-text-button" onClick={() => clearWebCache()}>清除</button>
      </div>}
    </div>

    <div className="settings-group">
      <p className="settings-title"><Info size={15} />关于</p>
      <div className="settings-row">
        <span className="settings-row-text"><b>资料哭</b><small>{build ? `安装包 ${build.versionName} · ${build.packageName}` : '界面版本'} · {__APP_VERSION__}</small></span>
      </div>
      <button type="button" className="settings-row settings-row-button" onClick={() => setShowUpdate(true)}>
        <span className="settings-row-text"><b>检查更新</b><small>从 GitHub Release 获取新版本，安卓可直接下载安装</small></span>
        <Download size={17} className="settings-row-end" />
      </button>
      <button type="button" className="settings-row settings-row-button" onClick={() => setShowFormats(value => !value)} aria-expanded={showFormats}>
        <span className="settings-row-text"><b>支持的格式</b><small>App 内 {summary.inline} 种 · 交给系统应用 {summary.external} 种，共 {summary.total} 种</small></span>
        <ChevronRight size={17} className={`settings-row-end${showFormats ? ' open' : ''}`} />
      </button>
      {showFormats && <div className="settings-formats">
        {groups.map(group => <div className="settings-format-group" key={group.id}>
          <p><FileText size={14} /><b>{group.title}</b></p>
          <small>{group.note}</small>
          <div className="settings-chips settings-chips-wrap">
            {group.items.map(ext => <span className="settings-ext" key={ext}>{ext}</span>)}
          </div>
        </div>)}
      </div>}
      <button type="button" className="settings-row settings-row-button" onClick={() => onNavigate('privacy')}>
        <span className="settings-row-text"><b>隐私政策与使用说明</b><small>数据只存本机，不上传、不联网</small></span>
        <ShieldCheck size={17} className="settings-row-end" />
      </button>
    </div>

    <p className="settings-foot">资料哭 · 友友校园 · 杨志胜</p>
    {toast && <div className="msg-toast">{toast}</div>}
    {showUpdate && <UpdatePanel onClose={() => setShowUpdate(false)} />}
  </section>
}