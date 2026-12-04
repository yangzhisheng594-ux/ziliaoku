import { useState } from 'react'
import { Settings2, Sparkles } from 'lucide-react'
import { Loading } from './Loading'
import {
  type NoteLine,
  type Outline,
  formatStamp,
  isAiConfigured,
  loadAiConfig,
  requestOutline,
} from './lib/aiNotes'

type Props = {
  lines: NoteLine[]
  jump: (offsetMs: number) => void
  /** 去「我 → 设置 → 课堂提纲模型」填地址和密钥。主界面不暴露这些。 */
  onOpenSettings?: () => void
}

/** 一条结论点回原话：把行号换成时间戳按钮 */
export function AiOutline({ lines, jump, onOpenSettings }: Props) {
  const [busy, setBusy] = useState(false)
  const [outline, setOutline] = useState<Outline | null>(null)
  const [error, setError] = useState('')

  // 每次渲染现读：用户刚在设置里填完地址，切回来就能用，不用重启
  const config = loadAiConfig()
  const configured = isAiConfigured(config)

  const generate = async () => {
    setBusy(true)
    setError('')
    try {
      setOutline(await requestOutline(config, lines))
    } catch (err) {
      const message = err instanceof Error ? err.message : ''
      setError(message === '模型没配好' ? '模型没配好' : '生成失败')
    } finally {
      setBusy(false)
    }
  }

  return (
    <section className="ai-outline" aria-label="课堂提纲">
      <div className="ai-outline-head">
        <b>课堂提纲</b>
        {configured && (
          <span className="ai-outline-actions">
            <button className="button button-secondary" onClick={() => void generate()} disabled={busy}>
              {busy ? <Loading size="sm" /> : <Sparkles size={14} />}
              {busy ? '正在生成' : outline ? '重新生成' : '生成提纲'}
            </button>
          </span>
        )}
      </div>

      {!configured && (
        <div className="ai-outline-setup-hint">
          <p>把文稿整理成带时间点的提纲，需要先接一个模型。地址和密钥只填在设置里，这里不显示。</p>
          {onOpenSettings && (
            <button className="button button-secondary" onClick={onOpenSettings}>
              <Settings2 size={14} />去设置里接模型
            </button>
          )}
        </div>
      )}

      {error && <p role="alert" className="rain-error">{error}</p>}

      {!outline && !busy && configured && <p className="ai-outline-empty">还没有提纲</p>}

      {outline && (
        <div className="ai-outline-body">
          <h3>{outline.title}</h3>
          {outline.sections.map((section, index) => (
            <div className="ai-outline-section" key={`${section.heading}-${index}`}>
              <h4>{section.heading}</h4>
              <ul>
                {section.points.map((point, pointIndex) => (
                  <li key={pointIndex}>
                    <span>{point.text}</span>
                    {point.refs.length > 0 && (
                      <span className="ai-outline-refs">
                        {point.refs.map(ref => (
                          <button key={ref} className="recorder-stamp" onClick={() => jump(lines[ref - 1]?.offsetMs ?? 0)}>{formatStamp(lines[ref - 1]?.offsetMs ?? 0)}</button>
                        ))}
                      </span>
                    )}
                  </li>
                ))}
              </ul>
            </div>
          ))}
        </div>
      )}
    </section>
  )
}
