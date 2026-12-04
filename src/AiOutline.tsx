import { useState } from 'react'
import { Sparkles } from 'lucide-react'
import { Loading } from './Loading'
import {
  type AiConfig,
  type NoteLine,
  type Outline,
  formatStamp,
  isAiConfigured,
  loadAiConfig,
  requestOutline,
  saveAiConfig,
} from './lib/aiNotes'

type Props = {
  lines: NoteLine[]
  jump: (offsetMs: number) => void
}

/** 一条结论点回原话：把行号换成时间戳按钮 */
export function AiOutline({ lines, jump }: Props) {
  const [config, setConfig] = useState<AiConfig>(() => loadAiConfig())
  const [editing, setEditing] = useState(() => !isAiConfigured(loadAiConfig()))
  const [busy, setBusy] = useState(false)
  const [outline, setOutline] = useState<Outline | null>(null)
  const [error, setError] = useState('')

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

  const commitConfig = () => {
    const next = { ...config, baseUrl: config.baseUrl.trim(), model: config.model.trim(), apiKey: config.apiKey.trim() }
    setConfig(next)
    saveAiConfig(next)
    setEditing(!isAiConfigured(next))
  }

  return (
    <section className="ai-outline" aria-label="课堂提纲">
      <div className="ai-outline-head">
        <b>课堂提纲</b>
        {configured && !editing && (
          <span className="ai-outline-actions">
            <button className="button button-secondary" onClick={() => void generate()} disabled={busy}>
              {busy ? <Loading size="sm" /> : <Sparkles size={14} />}
              {busy ? '正在生成' : outline ? '重新生成' : '生成提纲'}
            </button>
            <button className="ai-link" onClick={() => setEditing(true)}>换模型</button>
          </span>
        )}
      </div>

      {editing && (
        <div className="ai-outline-setup">
          <label className="field-label">服务器地址<input value={config.baseUrl} onChange={e => setConfig({ ...config, baseUrl: e.target.value })} placeholder="http://127.0.0.1:1234/v1" /></label>
          <label className="field-label">模型名<input value={config.model} onChange={e => setConfig({ ...config, model: e.target.value })} placeholder="qwen2.5-7b-instruct" /></label>
          <label className="field-label">密钥（可空）<input value={config.apiKey} onChange={e => setConfig({ ...config, apiKey: e.target.value })} type="password" /></label>
          <div className="ai-outline-setup-foot">
            <small>密钥只存本机</small>
            <button className="button button-primary" onClick={commitConfig} disabled={!configured}>保存</button>
          </div>
        </div>
      )}

      {error && <p role="alert" className="rain-error">{error}</p>}

      {!outline && !busy && configured && !editing && <p className="ai-outline-empty">还没有提纲</p>}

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
