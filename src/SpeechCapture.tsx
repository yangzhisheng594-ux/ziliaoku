import { Mic, Square, Trash2, X } from 'lucide-react'
import type { CSSProperties } from 'react'
import { useSpeechRecognition, type SpeechChunk } from './useSpeechRecognition'

/**
 * SpeechCapture —— 任务一的参考 UI。
 *
 * 这个文件是「能直接跑的样板」，样式我全部写成内联，不依赖项目 CSS 变量，
 * 因为 UI 你正在改，我不去抢你的类名。等版式定了，把 style 换成 className 就行。
 *
 * 三条硬规则落在 UI 上：
 * 1. 不支持就把按钮藏掉，只留一句人话（iOS Safari / 安卓 WebView / Tauri 打包版都会走到这里）
 * 2. 点一下才开麦，再点一下停，绝不自动开始
 * 3. 出错必须说清是什么错，不能只显示「失败了」
 */

export interface SpeechCaptureProps {
  /** BCP-47，默认普通话 */
  lang?: string
  /** 每出一条最终结果回调，方便上层直接存稿 */
  onFinalChunk?: (chunk: SpeechChunk) => void
}

/** 毫秒 → 00:00，和录音条目上的时间戳格式保持一致 */
function formatClock(ms: number): string {
  const total = Math.max(0, Math.floor(ms / 1000))
  const mm = String(Math.floor(total / 60)).padStart(2, '0')
  const ss = String(total % 60).padStart(2, '0')
  return `${mm}:${ss}`
}

const wrapStyle: CSSProperties = {
  display: 'flex',
  flexDirection: 'column',
  gap: 12,
  padding: 16,
  borderRadius: 12,
  border: '1px solid rgba(0,0,0,.08)',
  background: '#fff',
}

const barStyle: CSSProperties = {
  display: 'flex',
  alignItems: 'center',
  gap: 12,
}

const buttonStyle = (active: boolean): CSSProperties => ({
  display: 'inline-flex',
  alignItems: 'center',
  gap: 6,
  padding: '8px 14px',
  borderRadius: 999,
  border: 'none',
  cursor: 'pointer',
  fontSize: 14,
  lineHeight: 1,
  color: '#fff',
  background: active ? '#c0392b' : '#1f6feb',
})

const dotStyle = (active: boolean): CSSProperties => ({
  width: 8,
  height: 8,
  borderRadius: '50%',
  background: active ? '#e74c3c' : '#c9c9c9',
  boxShadow: active ? '0 0 0 4px rgba(231,76,60,.16)' : 'none',
})

export function SpeechCapture({ lang = 'zh-CN', onFinalChunk }: SpeechCaptureProps) {
  const speech = useSpeechRecognition({ lang, onFinal: onFinalChunk })

  /* ── 降级分支：没有 API 就一句提示，按钮完全不渲染 ── */
  if (speech.support !== 'supported') {
    return (
      <div style={wrapStyle}>
        <strong style={{ fontSize: 14 }}>实时转写</strong>
        <p style={{ margin: 0, fontSize: 13, lineHeight: 1.6, color: '#666' }}>
          {speech.support === 'insecure'
            ? '当前页面不是安全连接，浏览器会拒绝使用麦克风。请用 https 或 localhost 打开再试。'
            : '当前浏览器不支持实时转写，请使用电脑端 Chrome 浏览器体验完整功能。'}
        </p>
      </div>
    )
  }

  return (
    <div style={wrapStyle}>
      <div style={barStyle}>
        <button
          type="button"
          style={buttonStyle(speech.listening)}
          onClick={speech.listening ? speech.stop : speech.start}
        >
          {speech.listening ? <Square size={14} /> : <Mic size={14} />}
          {speech.listening ? '停止转写' : '开始实时转写'}
        </button>

        <span style={{ display: 'inline-flex', alignItems: 'center', gap: 8, fontSize: 13, color: '#666' }}>
          <i style={dotStyle(speech.listening)} />
          {speech.listening ? `录音中 ${formatClock(speech.elapsedMs)}` : '未开始'}
        </span>

        <button
          type="button"
          onClick={speech.clear}
          title="清空本次文稿"
          style={{
            marginLeft: 'auto', display: 'inline-flex', alignItems: 'center', gap: 4,
            border: 'none', background: 'transparent', cursor: 'pointer', fontSize: 13, color: '#888',
          }}
        >
          <Trash2 size={14} />
          清空
        </button>
      </div>

      {/* 错误条：能恢复的给「重试」，权限类只给操作指引，不反复弹权限框 */}
      {speech.error && (
        <div
          role="alert"
          style={{
            display: 'flex', alignItems: 'flex-start', gap: 8,
            padding: '10px 12px', borderRadius: 8,
            background: 'rgba(231,76,60,.06)', borderLeft: '3px solid #e74c3c',
            fontSize: 13, lineHeight: 1.55, color: '#8e2b20',
          }}
        >
          <span style={{ flex: 1 }}>{speech.error.message}</span>
          {speech.error.recoverable && !speech.listening && (
            <button
              type="button"
              onClick={speech.start}
              style={{ border: 'none', background: 'transparent', cursor: 'pointer', color: '#1f6feb', fontSize: 13 }}
            >
              重试
            </button>
          )}
          <button
            type="button"
            onClick={speech.dismissError}
            aria-label="关闭提示"
            style={{ border: 'none', background: 'transparent', cursor: 'pointer', color: 'inherit', padding: 0 }}
          >
            <X size={14} />
          </button>
        </div>
      )}

      {/* 文稿区：定型的句子带时间戳，未定型的半句用灰字垫在最后 */}
      <div style={{ display: 'flex', flexDirection: 'column', gap: 6, minHeight: 60 }}>
        {speech.chunks.length === 0 && !speech.interimText && (
          <p style={{ margin: 0, fontSize: 13, color: '#aaa' }}>点上面开始，说的话会一句一句落在这里。</p>
        )}

        {speech.chunks.map((chunk) => (
          <p key={chunk.id} style={{ margin: 0, fontSize: 14, lineHeight: 1.7, color: '#222' }}>
            <span
              style={{
                display: 'inline-block', minWidth: 42, marginRight: 8,
                fontSize: 12, color: '#999', fontVariantNumeric: 'tabular-nums',
              }}
            >
              {formatClock(chunk.atMs)}
            </span>
            {chunk.text}
          </p>
        ))}

        {speech.interimText && (
          <p style={{ margin: 0, fontSize: 14, lineHeight: 1.7, color: '#9a9a9a' }}>
            <span style={{ display: 'inline-block', minWidth: 42, marginRight: 8 }} />
            {speech.interimText}
          </p>
        )}
      </div>
    </div>
  )
}
