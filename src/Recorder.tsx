import { useEffect, useRef, useState } from 'react'
import { Check, Flag, Mic, Pause, Play, Square, Trash2, X } from 'lucide-react'
import { formatDuration, getAll, newId, put, remove, type Mark, type Recording } from './lib/localStore'

/**
 * 课堂录音：全部在本机完成。
 * 音频 Blob 与时间戳标记写入 IndexedDB，不发起任何网络请求。
 */
export function Recorder() {
  const [recordings, setRecordings] = useState<Recording[]>([])
  const [recording, setRecording] = useState(false)
  const [paused, setPaused] = useState(false)
  const [elapsed, setElapsed] = useState(0)
  const [error, setError] = useState('')
  const [openId, setOpenId] = useState('')
  const [draftTitle, setDraftTitle] = useState('')
  const [draftTranscript, setDraftTranscript] = useState('')
  const [markLabel, setMarkLabel] = useState('')
  const [, refreshMarks] = useState(0)
  const recorderRef = useRef<MediaRecorder | null>(null)
  const streamRef = useRef<MediaStream | null>(null)
  const chunksRef = useRef<Blob[]>([])
  const startedAt = useRef(0)
  const pausedAt = useRef(0)
  const pausedTotal = useRef(0)
  const marksRef = useRef<Mark[]>([])
  const audioRef = useRef<HTMLAudioElement>(null)
  const [audioUrl, setAudioUrl] = useState('')

  const load = async () => {
    const rows = await getAll<Recording>('recordings')
    setRecordings(rows.sort((a, b) => b.createdAt - a.createdAt))
  }
  useEffect(() => { void load().catch(e => setError(String(e))) }, [])

  useEffect(() => {
    if (!recording || paused) return
    const timer = window.setInterval(() => setElapsed(Date.now() - startedAt.current - pausedTotal.current), 250)
    return () => window.clearInterval(timer)
  }, [recording, paused])

  useEffect(() => () => { if (audioUrl) URL.revokeObjectURL(audioUrl) }, [audioUrl])

  const start = async () => {
    setError('')
    if (!navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === 'undefined') {
      setError('当前环境不支持录音，请使用 Windows 桌面版或 Android 端。')
      return
    }
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true })
      streamRef.current = stream
      chunksRef.current = []
      marksRef.current = []
      const recorder = new MediaRecorder(stream)
      recorder.ondataavailable = event => { if (event.data.size) chunksRef.current.push(event.data) }
      recorder.onstop = () => {
        const blob = new Blob(chunksRef.current, { type: recorder.mimeType || 'audio/webm' })
        const now = Date.now()
        const record: Recording = {
          id: newId('rec'), title: `课堂录音 ${new Date(now).toLocaleString('zh-CN', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' })}`,
          createdAt: now, durationMs: Math.max(0, now - startedAt.current - pausedTotal.current),
          blob, marks: marksRef.current, transcript: '',
        }
        void put('recordings', record).then(() => { void load(); setDraftTitle(record.title) }).catch(e => setError(String(e)))
      }
      recorder.start(1000)
      recorderRef.current = recorder
      startedAt.current = Date.now()
      pausedTotal.current = 0
      setElapsed(0)
      setRecording(true)
      setPaused(false)
      refreshMarks(value => value + 1)
    } catch (e) {
      setError(`无法访问麦克风：${String(e)}`)
    }
  }

  const pause = () => {
    const recorder = recorderRef.current
    if (!recorder) return
    if (paused) { recorder.resume(); pausedTotal.current += Date.now() - pausedAt.current; setPaused(false) }
    else { recorder.pause(); pausedAt.current = Date.now(); setPaused(true) }
  }

  const stop = () => {
    recorderRef.current?.stop()
    streamRef.current?.getTracks().forEach(track => track.stop())
    recorderRef.current = null
    streamRef.current = null
    setRecording(false)
    setPaused(false)
  }

  const addMark = () => {
    const offset = Math.max(0, Date.now() - startedAt.current - pausedTotal.current)
    marksRef.current = [...marksRef.current, { id: newId('mark'), offsetMs: offset, label: markLabel.trim() || `标记 ${marksRef.current.length + 1}` }]
    setMarkLabel('')
    refreshMarks(value => value + 1)
  }

  const open = (record: Recording) => {
    setOpenId(record.id)
    setDraftTitle(record.title)
    setDraftTranscript(record.transcript)
    setMarkLabel('')
    if (audioUrl) URL.revokeObjectURL(audioUrl)
    setAudioUrl(URL.createObjectURL(record.blob))
  }

  const saveMeta = async () => {
    const current = recordings.find(item => item.id === openId)
    if (!current) return
    await put('recordings', { ...current, title: draftTitle.trim() || current.title, transcript: draftTranscript })
    await load()
  }

  const jump = (mark: Mark) => {
    const audio = audioRef.current
    if (!audio) return
    audio.currentTime = mark.offsetMs / 1000
    void audio.play()
  }

  const current = recordings.find(item => item.id === openId)
  const activeMarks = recording ? marksRef.current : current?.marks ?? []

  return <section className="recorder-page">
    <header className="recorder-head"><div><h1>课堂录音</h1><p>录音与转写文稿只保存在本机，不上传服务器</p></div><span className="recorder-privacy">本地存储</span></header>

    <div className={`recorder-panel${recording ? ' is-recording' : ''}`}>
      <div className="recorder-status"><span className={`recorder-dot${recording && !paused ? ' live' : ''}`} /><b>{recording ? paused ? '已暂停' : '正在录音' : '准备录音'}</b><strong>{formatDuration(elapsed)}</strong></div>
      <div className="recorder-wave" aria-hidden="true">{Array.from({ length: 24 }, (_, i) => <i key={i} style={{ height: recording && !paused ? `${8 + ((i * 13 + Math.floor(elapsed / 200)) % 26)}px` : '8px' }} />)}</div>
      <div className="recorder-actions">
        {!recording ? <button className="button button-primary recorder-main" onClick={() => void start()}><Mic size={18} />开始录音</button> : <>
          <button className="button button-secondary" onClick={pause}>{paused ? <Play size={17} /> : <Pause size={17} />}{paused ? '继续' : '暂停'}</button>
          <button className="button button-secondary" onClick={addMark}><Flag size={17} />标记时间点</button>
          <button className="button button-danger" onClick={stop}><Square size={15} />结束</button>
        </>}
      </div>
      {recording && <div className="recorder-mark-input"><input value={markLabel} onChange={event => setMarkLabel(event.target.value)} onKeyDown={event => { if (event.key === 'Enter') addMark() }} placeholder="给这个标记写点说明（可留空）" /><small>已标记 {marksRef.current.length} 个时间点</small></div>}
      {error && <p role="alert" className="rain-error">{error}</p>}
    </div>

    {activeMarks.length > 0 && <div className="recorder-marks"><div className="recorder-subhead"><b>时间点标记</b><small>{activeMarks.length} 个</small></div>{activeMarks.map((mark, index) => <div className="recorder-mark-row" key={mark.id}><span>{index + 1}</span><button onClick={() => jump(mark)} disabled={!current}>{formatDuration(mark.offsetMs)}</button><b>{mark.label}</b></div>)}</div>}

    <div className="recorder-list"><div className="recorder-subhead"><b>录音记录</b><small>{recordings.length} 条</small></div>
      {recordings.length ? recordings.map(record => <article className={`recorder-item${openId === record.id ? ' active' : ''}`} key={record.id}>
        <button className="recorder-item-main" onClick={() => open(record)}><span className="recorder-item-icon"><Mic size={17} /></span><span><b>{record.title}</b><small>{new Date(record.createdAt).toLocaleString('zh-CN')} · {formatDuration(record.durationMs)} · {record.marks.length} 个标记</small></span></button>
        <button className="icon-button" aria-label="删除录音" title="删除录音" onClick={() => { if (window.confirm('删除这条录音？')) void remove('recordings', record.id).then(() => { if (openId === record.id) setOpenId(''); void load() }) }}><Trash2 size={16} /></button>
        {openId === record.id && <div className="recorder-detail">
          <audio ref={audioRef} src={audioUrl} controls preload="metadata" />
          <label className="field-label">标题<input value={draftTitle} onChange={event => setDraftTitle(event.target.value)} /></label>
          <label className="field-label">转写文稿（可手动修改）<textarea value={draftTranscript} onChange={event => setDraftTranscript(event.target.value)} placeholder="本地转写引擎接入前，可在这里整理课堂内容…" rows={4} /></label>
          {record.marks.length > 0 && <div className="recorder-detail-marks">{record.marks.map(mark => <button key={mark.id} onClick={() => jump(mark)}>{formatDuration(mark.offsetMs)} · {mark.label}</button>)}</div>}
          <div className="modal-footer"><span>音频与文稿仅存本机</span><button className="button button-primary" onClick={() => void saveMeta()}><Check size={15} />保存</button><button className="button button-secondary" onClick={() => setOpenId('')}><X size={15} />收起</button></div>
        </div>}
      </article>) : <div className="community-empty">还没有录音。点「开始录音」记录一节课。</div>}
    </div>
  </section>
}
