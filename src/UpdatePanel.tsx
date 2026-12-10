import { useEffect, useRef, useState } from 'react'
import { X, Download, CheckCircle2, ShieldAlert } from 'lucide-react'
import { checkForUpdate, nativeUpdateBridge, type UpdateCheck } from './lib/updater'
import './UpdatePanel.css'

/**
 * 应用内更新面板。
 * 安卓：GitHub Release → 原生下载 → 系统安装器；桌面：打开 Release 页面。
 * 不在后台静默装，系统要求用户确认，这条路只把确认前的步骤省掉。
 */
export function UpdatePanel({ onClose }: { onClose: () => void }) {
  const [checking, setChecking] = useState(true)
  const [result, setResult] = useState<UpdateCheck | null>(null)
  const [phase, setPhase] = useState<'idle' | 'downloading' | 'verifying' | 'ready' | 'permission'>('idle')
  const [percent, setPercent] = useState(0)
  const [downloadId, setDownloadId] = useState('')
  const [error, setError] = useState('')
  const bridge = nativeUpdateBridge()
  const timer = useRef<number | null>(null)

  const runCheck = async () => {
    setChecking(true)
    setError('')
    const next = await checkForUpdate()
    setResult(next)
    setChecking(false)
  }

  useEffect(() => { void runCheck() }, [])

  useEffect(() => () => {
    if (timer.current !== null) window.clearInterval(timer.current)
  }, [])

  const latest = result?.release
  const canDownload = Boolean(bridge?.download && latest?.apk)

  const startDownload = () => {
    if (!bridge?.download || !latest?.apk) return
    const apk = latest.apk
    const id = bridge.download(apk.url, latest.version)
    if (!id) { setError('下载没有启动，请稍后重试'); return }
    setDownloadId(id)
    setPhase('downloading')
    setPercent(0)
    setError('')
    if (timer.current !== null) window.clearInterval(timer.current)
    timer.current = window.setInterval(() => {
      const raw = bridge.progress?.(id) ?? ''
      try {
        const state = JSON.parse(raw) as { status?: string; bytes?: number; total?: number }
        const total = state.total ?? 0
        if (total > 0) setPercent(Math.min(100, Math.round((state.bytes ?? 0) * 100 / total)))
        if (state.status === 'successful') {
          if (timer.current !== null) { window.clearInterval(timer.current); timer.current = null }
          setPercent(100)
          const verified = bridge.verify?.(id, apk.sha256 ?? '') ?? 'ok'
          if (verified === 'ok') { setPhase('ready'); setError('') }
          else { setPhase('idle'); setError('下载包不完整，重新下载一次') }
        } else if (state.status === 'failed') {
          if (timer.current !== null) { window.clearInterval(timer.current); timer.current = null }
          setPhase('idle')
          setError('网络断开，下载没有完成')
        }
      } catch { /* 原生进度还没准备好，下一轮再读 */ }
    }, 800)
  }

  const install = () => {
    if (!bridge?.install || !downloadId) return
    const resultCode = bridge.install(downloadId)
    if (resultCode === 'ok') { setPhase('ready'); setError('') }
    else if (resultCode === 'permission') { setPhase('permission'); setError('') }
    else { setError('安装包不存在，请重新下载') }
  }

  return <div className="update-mask" role="dialog" aria-modal="true" aria-label="检查更新">
    <div className="update-card">
      <header className="update-head">
        <div>
          <small>资料哭</small>
          <h2>检查更新</h2>
        </div>
        <button type="button" className="update-close" aria-label="关闭" onClick={onClose}><X size={20} /></button>
      </header>

      {checking ? <div className="update-state"><span className="update-spinner" />正在获取最新版本…</div> : <>
        {error && <div className="update-error"><ShieldAlert size={18} /><span>{error}</span></div>}

        <div className="update-versions">
          <div><small>当前</small><b>v{__APP_VERSION__}</b></div>
          <div><small>GitHub 最新</small><b>{latest ? `v${latest.version}` : '获取失败'}</b></div>
        </div>

        {latest && result?.hasUpdate && <>
          <div className="update-badge"><Download size={16} />发现新版本</div>
          {latest.notes && <div className="update-notes">{latest.notes.split(/\r?\n/).filter(Boolean).slice(0, 10).map((line, index) => <p key={`${index}-${line.slice(0, 8)}`}>{line.replace(/^[-*]\s*/, '')}</p>)}</div>}
          {!latest.apk && <div className="update-hint">这个版本还没上传 APK，先到 GitHub Release 下载。</div>}
          {phase === 'downloading' && <div className="update-progress"><div><span>正在下载安装包</span><b>{percent}%</b></div><i><em style={{ width: `${percent}%` }} /></i></div>}
          {phase === 'ready' && <div className="update-success"><CheckCircle2 size={17} />下载完成，可以安装</div>}
          {phase === 'permission' && <div className="update-hint">已打开系统设置。允许「安装未知应用」后，回来再点一次安装。</div>}
          <div className="update-actions">
            {canDownload && phase !== 'downloading' && phase !== 'ready' && <button type="button" className="update-primary" onClick={startDownload}>下载并安装</button>}
            {phase === 'ready' && <button type="button" className="update-primary" onClick={install}>打开安装器</button>}
            {phase === 'permission' && <button type="button" className="update-primary" onClick={install}>再点一次安装</button>}
            {!canDownload && latest.releaseUrl && <a className="update-primary" href={latest.releaseUrl} target="_blank" rel="noreferrer">打开 GitHub 下载</a>}
          </div>
        </>}

        {latest && !result?.hasUpdate && <div className="update-latest"><CheckCircle2 size={20} /><b>已经是最新版</b><small>无需再下载安装包</small></div>}
        {!latest && !error && <div className="update-latest"><b>暂时拿不到版本信息</b><small>可以稍后再试，或到 GitHub Release 查看</small></div>}
      </>}

      <footer className="update-foot">
        <span>只从 GitHub Release 下载</span>
        {latest?.releaseUrl && <a href={latest.releaseUrl} target="_blank" rel="noreferrer">查看发布页</a>}
      </footer>
    </div>
  </div>
}
