/**
 * 桌面端悬浮字幕窗口。
 *
 * 这是「资料的第二个窗口」，只在 label === 'subtitle' 时渲染；
 * 主窗口录音时把每一句通过 Tauri 事件广播过来，这里不碰音频、不碰数据库。
 *
 * 视觉取微信读书的克制路线：无渐变、无阴影、单一强调色；
 * 但压在别人的 PPT 上必须深色半透明，纯白会像一块补丁。
 */
import { useEffect, useRef, useState } from 'react'
import { getCurrentWindow } from '@tauri-apps/api/window'
import { listen } from '@tauri-apps/api/event'
import { X, GripHorizontal } from 'lucide-react'
import './SubtitleOverlay.css'

type LinePayload = {
  /** 已经定稿的上一句（可以为空） */
  prev?: string
  /** 正在说的这一句 */
  text?: string
  /** 这一句是否已经定稿 */
  done?: boolean
}

type StatePayload = {
  recording: boolean
  /** 引擎没就绪时明确告诉用户「在录但没在识别」，别让他干等 */
  engineReady: boolean
}

export function SubtitleOverlay() {
  const [prev, setPrev] = useState('')
  const [text, setText] = useState('')
  const [done, setDone] = useState(false)
  const [recording, setRecording] = useState(false)
  const [engineReady, setEngineReady] = useState(false)
  // 只保留最近一次渲染，字幕来得比帧快时不要排队堆积
  const frameRef = useRef(0)

  useEffect(() => {
    // 这个窗口是透明的：body 默认可能有底色，必须显式清掉
    const html = document.documentElement
    const previous = { background: document.body.style.background, overflow: document.body.style.overflow }
    document.body.style.background = 'transparent'
    document.body.style.overflow = 'hidden'
    html.style.background = 'transparent'
    return () => {
      document.body.style.background = previous.background
      document.body.style.overflow = previous.overflow
    }
  }, [])

  useEffect(() => {
    const stopLine = listen<LinePayload>('subtitle:line', event => {
      const payload = event.payload ?? {}
      cancelAnimationFrame(frameRef.current)
      frameRef.current = requestAnimationFrame(() => {
        if (typeof payload.prev === 'string') setPrev(payload.prev)
        if (typeof payload.text === 'string') setText(payload.text)
        setDone(Boolean(payload.done))
      })
    })
    const stopState = listen<StatePayload>('subtitle:state', event => {
      setRecording(Boolean(event.payload?.recording))
      setEngineReady(Boolean(event.payload?.engineReady))
    })
    return () => {
      cancelAnimationFrame(frameRef.current)
      void stopLine.then(off => off())
      void stopState.then(off => off())
    }
  }, [])

  const stateText = !recording
    ? '未在录音'
    : engineReady
      ? '正在识别'
      : '在录，引擎未就绪'

  return (
    <div className="sub-root">
      <div className={`sub-card${done ? ' is-done' : ''}`}>
        <div className="sub-head" data-tauri-drag-region>
          <span className={`sub-dot${recording ? ' is-live' : ''}`} aria-hidden />
          <span className="sub-state" data-tauri-drag-region>{stateText}</span>
          <GripHorizontal size={14} className="sub-grip" aria-hidden />
          <button
            type="button"
            className="sub-close"
            title="关闭悬浮字幕（录音不受影响）"
            onClick={() => void getCurrentWindow().hide()}
          >
            <X size={15} />
          </button>
        </div>
        {prev && <p className="sub-prev">{prev}</p>}
        <p className={`sub-text${text ? '' : ' is-empty'}`}>
          {text || (recording ? '听着呢…' : '打开「录课」并开启悬浮字幕后，这里会实时出现老师说的话')}
        </p>
      </div>
    </div>
  )
}
