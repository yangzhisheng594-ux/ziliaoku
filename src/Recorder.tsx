import { useCallback, useEffect, useRef, useState } from 'react'
import { BookmarkCheck, Check, Flag, ImagePlus, Mic, Pause, Play, RefreshCw, Sparkles, Square, Trash2, UserRound, X } from 'lucide-react'
import {
  acceptAudio, DEFAULT_SPEAKER_NAMES, enrollSpeaker, getEngineStatus, getSpeakers, identifySpeaker,
  newTranscriptLine, recognizeImage, resampleTo16k, resetAsr, SPEAKER_IDS,
  type EngineStatus, type OcrLine, type SpeakerId, type TranscriptLine,
} from './lib/asrEngine'
import { formatDuration, getAll, newId, put, remove, type Mark, type Recording } from './lib/localStore'

/** 课堂录音：音频、转写、说话人数据全部本机处理。 */
export function Recorder() {
  const [recordings, setRecordings] = useState<Recording[]>([])
  const [recording, setRecording] = useState(false)
  const [paused, setPaused] = useState(false)
  const [elapsed, setElapsed] = useState(0)
  const [error, setError] = useState('')
  const [engine, setEngine] = useState<EngineStatus | null>(null)
  const [statusLoading, setStatusLoading] = useState(false)
  const [speakerNames, setSpeakerNames] = useState<Record<SpeakerId, string>>(() => {
    try { return { ...DEFAULT_SPEAKER_NAMES, ...JSON.parse(localStorage.getItem('ziliaoku-speaker-names') ?? '{}') } }
    catch { return DEFAULT_SPEAKER_NAMES }
  })
  const [enrolled, setEnrolled] = useState<SpeakerId[]>([])
  const [calibrating, setCalibrating] = useState<SpeakerId | null>(null)
  const [editingSpeaker, setEditingSpeaker] = useState<SpeakerId | null>(null)
  const [draftSpeakerName, setDraftSpeakerName] = useState('')
  const [lines, setLines] = useState<TranscriptLine[]>([])
  const [partial, setPartial] = useState('')
  const [currentSpeaker, setCurrentSpeaker] = useState<SpeakerId | 'unknown'>('unknown')
  const [marks, setMarks] = useState<Mark[]>([])
  const [markLabel, setMarkLabel] = useState('')
  const [openId, setOpenId] = useState('')
  const [draftTitle, setDraftTitle] = useState('')
  const [draftTranscript, setDraftTranscript] = useState('')
  const [ocrLines, setOcrLines] = useState<OcrLine[]>([])
  const [ocrError, setOcrError] = useState('')
  const [ocrBusy, setOcrBusy] = useState(false)
  const [, refreshMarks] = useState(0)

  const recorderRef = useRef<MediaRecorder | null>(null)
  const streamRef = useRef<MediaStream | null>(null)
  const chunksRef = useRef<Blob[]>([])
  const audioContextRef = useRef<AudioContext | null>(null)
  const processorRef = useRef<ScriptProcessorNode | null>(null)
  const sourceRef = useRef<MediaStreamAudioSourceNode | null>(null)
  const silentGainRef = useRef<GainNode | null>(null)
  const startedAt = useRef(0)
  const pausedAt = useRef(0)
  const pausedTotal = useRef(0)
  const marksRef = useRef<Mark[]>([])
  const linesRef = useRef<TranscriptLine[]>([])
  const speakerRef = useRef<SpeakerId | 'unknown'>('unknown')
  const lastIdentifyAt = useRef(0)
  const elapsedRef = useRef(0)
  const audioRef = useRef<HTMLAudioElement>(null)
  const [audioUrl, setAudioUrl] = useState('')
  const imageRef = useRef<HTMLInputElement>(null)

  const load = useCallback(async () => {
    const rows = await getAll<Recording>('recordings')
    setRecordings(rows.sort((a, b) => b.createdAt - a.createdAt))
  }, [])

  const refreshEngine = useCallback(async () => {
    setStatusLoading(true)
    try {
      const [status, speakerStatus] = await Promise.all([getEngineStatus(), getSpeakers()])
      setEngine(status)
      setEnrolled(speakerStatus.speakers)
    } catch {
      // 引擎 sidecar（385MB onefile）解压可能慢于应用启动，首次检测失败属正常，
      // 顶部状态会显示「引擎未就绪」，不占用错误提示栏。
      setEngine(null)
    } finally { setStatusLoading(false) }
  }, [])

  useEffect(() => {
    void load().catch(e => setError(String(e)))
    void refreshEngine()
    // sidecar 首次解压较慢，前 60 秒每 5 秒重试一次直到三引擎就绪
    let tries = 0
    const timer = window.setInterval(() => {
      tries += 1
      if (tries > 12) { window.clearInterval(timer); return }
      void getEngineStatus().then(status => {
        if (status.ok && status.asr && status.speaker && status.ocr) {
          setEngine(status)
          window.clearInterval(timer)
        }
      }).catch(() => undefined)
    }, 5000)
    return () => window.clearInterval(timer)
  }, [load, refreshEngine])
  useEffect(() => () => { if (audioUrl) URL.revokeObjectURL(audioUrl) }, [audioUrl])

  useEffect(() => {
    if (!recording || paused) return
    const timer = window.setInterval(() => {
      elapsedRef.current = Date.now() - startedAt.current - pausedTotal.current
      setElapsed(elapsedRef.current)
    }, 200)
    return () => window.clearInterval(timer)
  }, [recording, paused])

  // 实时分片：每 100ms 送一次 16k PCM16 到本地引擎；识别结果立即上屏。
  const pushAudio = useCallback((pcm: Int16Array) => {
    const offset = elapsedRef.current
    void acceptAudio(pcm).then(result => {
      for (const item of result.text) {
        if (!item.text.trim()) continue
        const line = newTranscriptLine(speakerRef.current, item.text, offset, true)
        linesRef.current = [...linesRef.current, line]
        setLines(linesRef.current)
      }
      setPartial(result.partial || '')
    }).catch(() => undefined)
  }, [])

  const start = async () => {
    setError('')
    if (!navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === 'undefined') {
      setError('当前环境不支持录音，请使用 Windows 桌面版。'); return
    }
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true })
      streamRef.current = stream
      chunksRef.current = []
      marksRef.current = []
      linesRef.current = []
      setMarks([]); setLines([]); setPartial('')
      const recorder = new MediaRecorder(stream)
      recorder.ondataavailable = event => { if (event.data.size) chunksRef.current.push(event.data) }
      recorder.onstop = () => {
        const blob = new Blob(chunksRef.current, { type: recorder.mimeType || 'audio/webm' })
        const now = Date.now()
        const transcript = linesRef.current.map(line => `[${formatDuration(line.offsetMs)}] ${speakerNames[line.speaker as SpeakerId] ?? line.speaker}：${line.text}`).join('\n')
        const record: Recording = {
          id: newId('rec'), title: `课堂录音 ${new Date(now).toLocaleString('zh-CN', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' })}`,
          createdAt: now, durationMs: Math.max(0, now - startedAt.current - pausedTotal.current),
          blob, marks: marksRef.current, transcript,
        }
        void put('recordings', record).then(() => { void load(); setDraftTitle(record.title) }).catch(e => setError(String(e)))
        void resetAsr().catch(() => undefined)
      }
      recorder.start(1000)
      recorderRef.current = recorder

      const context = new AudioContext()
      await context.resume()
      audioContextRef.current = context
      const source = context.createMediaStreamSource(stream)
      sourceRef.current = source
      // bufferSize 必须是 256~16384 之间的 2 的幂；1600 会被 WebView2 抛 IndexSizeError
      const processor = context.createScriptProcessor(2048, 1, 1)
      processorRef.current = processor
      processor.onaudioprocess = event => {
        const pcm = resampleTo16k(event.inputBuffer.getChannelData(0), context.sampleRate)
        pushAudio(pcm)
        // 每 5 秒做一次说话人判定，避免每帧都调用
        const now = Date.now()
        if (speakerRef.current === 'unknown' || now - lastIdentifyAt.current > 5000) {
          lastIdentifyAt.current = now
          void identifySpeaker(pcm).then(result => {
            if (result.speaker !== 'unknown') {
              speakerRef.current = result.speaker
              setCurrentSpeaker(result.speaker)
            }
          }).catch(() => undefined)
        }
      }
      // 经静音 gain 连输出：ScriptProcessor 必须有下游才会触发 onaudioprocess，
      // 但直连 destination 会把麦克风声音回放出来造成啸叫。
      const silent = context.createGain()
      silent.gain.value = 0
      silentGainRef.current = silent
      source.connect(processor)
      processor.connect(silent)
      silent.connect(context.destination)

      startedAt.current = Date.now()
      pausedTotal.current = 0
      elapsedRef.current = 0
      speakerRef.current = 'unknown'
      setCurrentSpeaker('unknown')
      setElapsed(0)
      setRecording(true)
      setPaused(false)
      refreshMarks(v => v + 1)
    } catch (cause) {
      setError(`无法访问麦克风：${String(cause)}`)
    }
  }

  const stopAudioGraph = () => {
    processorRef.current?.disconnect()
    sourceRef.current?.disconnect()
    silentGainRef.current?.disconnect()
    silentGainRef.current = null
    void audioContextRef.current?.close()
    processorRef.current = null
    sourceRef.current = null
    audioContextRef.current = null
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
    stopAudioGraph()
    recorderRef.current = null
    streamRef.current = null
    setRecording(false)
    setPaused(false)
  }

  const addMark = () => {
    const offset = Math.max(0, Date.now() - startedAt.current - pausedTotal.current)
    marksRef.current = [...marksRef.current, { id: newId('mark'), offsetMs: offset, label: markLabel.trim() || `重点 ${marksRef.current.length + 1}` }]
    setMarks(marksRef.current)
    setMarkLabel('')
    refreshMarks(v => v + 1)
  }

  // 重点知识点提取：优先手动标记；无标记时按信号词规则从转写中抽取候选。
  const KEYPOINT_SIGNALS = ['重点', '考点', '期末', '考试', '结论', '注意', '记住', '定义', '重要']
  const keyPoints = lines.filter(line => marks.some(mark => Math.abs(mark.offsetMs - line.offsetMs) < 5000) || KEYPOINT_SIGNALS.some(word => line.text.includes(word)))

  const startCalibration = async (id: SpeakerId) => {
    setCalibrating(id); setError('')
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true })
      const context = new AudioContext()
      await context.resume()
      const source = context.createMediaStreamSource(stream)
      const processor = context.createScriptProcessor(2048, 1, 1)
      const chunks: Int16Array[] = []
      let count = 0
      processor.onaudioprocess = event => {
        chunks.push(resampleTo16k(event.inputBuffer.getChannelData(0), context.sampleRate))
        count += 1
        if (count >= 30) {
          processor.disconnect(); source.disconnect(); void context.close()
          stream.getTracks().forEach(track => track.stop())
          const total = chunks.reduce((sum, item) => sum + item.length, 0)
          const merged = new Int16Array(total)
          let offset = 0
          for (const item of chunks) { merged.set(item, offset); offset += item.length }
          void enrollSpeaker(id, merged).then(() => { void refreshEngine(); setCalibrating(null) })
            .catch(cause => { setError(`校准失败：${String(cause)}`); setCalibrating(null) })
        }
      }
      const silent = context.createGain(); silent.gain.value = 0
      source.connect(processor); processor.connect(silent); silent.connect(context.destination)
    } catch (cause) { setError(`无法校准：${String(cause)}`); setCalibrating(null) }
  }

  const saveSpeakerName = () => {
    if (!editingSpeaker) return
    const next = { ...speakerNames, [editingSpeaker]: draftSpeakerName.trim() || DEFAULT_SPEAKER_NAMES[editingSpeaker] }
    setSpeakerNames(next)
    localStorage.setItem('ziliaoku-speaker-names', JSON.stringify(next))
    setEditingSpeaker(null)
  }

  const handleOcr = async (file: File) => {
    setOcrBusy(true); setOcrError('')
    try {
      const result = await recognizeImage(file)
      setOcrLines(result.lines)
      if (!result.lines.length) setOcrError('没有识别到文字')
    } catch (cause) { setOcrError(String(cause)) }
    finally { setOcrBusy(false) }
  }

  const open = (record: Recording) => {
    setOpenId(record.id); setDraftTitle(record.title); setDraftTranscript(record.transcript)
    if (audioUrl) URL.revokeObjectURL(audioUrl)
    setAudioUrl(URL.createObjectURL(record.blob))
  }

  const saveMeta = async () => {
    const current = recordings.find(item => item.id === openId)
    if (!current) return
    await put('recordings', { ...current, title: draftTitle.trim() || current.title, transcript: draftTranscript })
    await load()
  }

  const jump = (offsetMs: number) => {
    const audio = audioRef.current
    if (!audio) return
    audio.currentTime = offsetMs / 1000
    void audio.play()
  }

  const speakerLabel = (id: TranscriptLine['speaker']) => id === 'unknown' ? '待识别' : speakerNames[id]

  return <section className="recorder-page">
    <header className="recorder-head">
      <div><h1>课堂录音</h1><p>本地实时转写 · 说话人区分 · 重点提取；音频不上传服务器</p></div>
      <button className={`recorder-privacy${engine?.asr && engine?.speaker && engine?.ocr ? ' ready' : ''}`} onClick={() => void refreshEngine()} disabled={statusLoading} title="点击重新检测引擎">
        <RefreshCw size={14} />{statusLoading ? '检测中' : engine?.asr && engine?.speaker && engine?.ocr ? '本地引擎就绪' : '引擎未就绪'}
      </button>
    </header>

    {error && <p role="alert" className="rain-error">{error}</p>}

    <div className={`recorder-panel${recording ? ' is-recording' : ''}`}>
      <div className="recorder-status"><span className={`recorder-dot${recording && !paused ? ' live' : ''}`} /><b>{recording ? paused ? '已暂停' : '正在录音' : '准备录音'}</b><strong>{formatDuration(elapsed)}</strong></div>
      <div className="recorder-wave" aria-hidden="true">{Array.from({ length: 24 }, (_, i) => <i key={i} style={{ height: recording && !paused ? `${8 + ((i * 13 + Math.floor(elapsed / 200)) % 26)}px` : '8px' }} />)}</div>
      <div className="recorder-actions">
        {!recording ? <button className="button button-primary recorder-main" onClick={() => void start()}><Mic size={18} />开始录音</button> : <>
          <button className="button button-secondary" onClick={pause}>{paused ? <Play size={17} /> : <Pause size={17} />}{paused ? '继续' : '暂停'}</button>
          <button className="button button-secondary" onClick={addMark}><Flag size={17} />标记重点</button>
          <button className="button button-danger" onClick={stop}><Square size={15} />结束</button>
        </>}
      </div>
      {recording && <div className="recorder-mark-input"><input value={markLabel} onChange={e => setMarkLabel(e.target.value)} onKeyDown={e => { if (e.key === 'Enter') addMark() }} placeholder="重点说明（可留空）" /><small>{marks.length} 个标记</small></div>}
    </div>

    <div className="speaker-panel">
      <div className="recorder-subhead"><b><UserRound size={15} />说话人</b><small>点击名称可改名；校准后自动区分</small></div>
      <div className="speaker-grid">{SPEAKER_IDS.map(id => <div className="speaker-item" key={id}>
        {editingSpeaker === id ? <div className="speaker-edit"><input autoFocus value={draftSpeakerName} onChange={e => setDraftSpeakerName(e.target.value)} onKeyDown={e => { if (e.key === 'Enter') saveSpeakerName() }} /><button aria-label="保存名称" onClick={saveSpeakerName}><Check size={14} /></button><button aria-label="取消" onClick={() => setEditingSpeaker(null)}><X size={14} /></button></div> : <>
          <button className="speaker-name" onClick={() => { setEditingSpeaker(id); setDraftSpeakerName(speakerNames[id]) }} title="点击重命名">{speakerNames[id]}<span>{enrolled.includes(id) ? '已校准' : '未校准'}</span></button>
          <button className="speaker-calibrate" disabled={calibrating !== null || recording} onClick={() => void startCalibration(id)}>{calibrating === id ? '校准中…' : '校准'}</button>
        </>}
      </div>)}</div>
      <p className="speaker-hint">校准时对着麦克风说 3 秒（例如"我是老师"）。未校准时用静音间隔粗略分段。</p>
    </div>

    <div className="transcript-panel">
      <div className="recorder-subhead"><b>实时转写</b><small>{lines.length} 句 · {currentSpeaker === 'unknown' ? '说话人待识别' : speakerLabel(currentSpeaker)}</small></div>
      <div className="transcript-list" aria-live="polite">
        {lines.map(line => <div className="transcript-line" key={line.id}><button className="transcript-time" onClick={() => jump(line.offsetMs)}>{formatDuration(line.offsetMs)}</button><b>{speakerLabel(line.speaker)}</b><span>{line.text}</span></div>)}
        {partial && <div className="transcript-line is-partial"><span className="transcript-time">{formatDuration(elapsed)}</span><b>{speakerLabel(currentSpeaker)}</b><span>{partial}…</span></div>}
        {!lines.length && !partial && <div className="community-empty">开始录音后，转写文字会实时显示在这里。</div>}
      </div>
    </div>

    {keyPoints.length > 0 && <div className="keypoint-panel"><div className="recorder-subhead"><b><Sparkles size={15} />重点知识点</b><small>{keyPoints.length} 条（手动标记 + 关键词提取）</small></div>{keyPoints.map(line => <button className="keypoint-row" key={line.id} onClick={() => jump(line.offsetMs)}><BookmarkCheck size={14} /><span>{formatDuration(line.offsetMs)}</span>{line.text}</button>)}</div>}

    <div className="ocr-panel">
      <div className="recorder-subhead"><b><ImagePlus size={15} />图片转文字</b><small>本地 OCR，识别结果可编辑</small></div>
      <input ref={imageRef} className="visually-hidden" type="file" accept="image/*" onChange={e => { const file = e.target.files?.[0]; if (file) void handleOcr(file) }} />
      <button className="button button-secondary" onClick={() => imageRef.current?.click()} disabled={ocrBusy}>{ocrBusy ? '识别中…' : '选择图片'}</button>
      {ocrError && <p role="alert" className="rain-error">{ocrError}</p>}
      {ocrLines.length > 0 && <div className="ocr-result">{ocrLines.map((line, i) => <label key={i}><input defaultValue={line.text} aria-label={`OCR 第 ${i + 1} 行`} /><small>{Math.round(line.score * 100)}%</small></label>)}</div>}
    </div>

    <div className="recorder-list"><div className="recorder-subhead"><b>录音记录</b><small>{recordings.length} 条</small></div>
      {recordings.length ? recordings.map(record => <article className={`recorder-item${openId === record.id ? ' active' : ''}`} key={record.id}>
        <button className="recorder-item-main" onClick={() => open(record)}><span className="recorder-item-icon"><Mic size={17} /></span><span><b>{record.title}</b><small>{new Date(record.createdAt).toLocaleString('zh-CN')} · {formatDuration(record.durationMs)} · {record.marks.length} 个标记</small></span></button>
        <button className="icon-button" aria-label="删除录音" onClick={() => { if (window.confirm('删除这条录音？')) void remove('recordings', record.id).then(() => { if (openId === record.id) setOpenId(''); void load() }) }}><Trash2 size={16} /></button>
        {openId === record.id && <div className="recorder-detail">
          <audio ref={audioRef} src={audioUrl} controls preload="metadata" />
          <label className="field-label">标题<input value={draftTitle} onChange={e => setDraftTitle(e.target.value)} /></label>
          <label className="field-label">转写文稿（可修改）<textarea value={draftTranscript} onChange={e => setDraftTranscript(e.target.value)} rows={5} /></label>
          {record.marks.length > 0 && <div className="recorder-detail-marks">{record.marks.map(mark => <button key={mark.id} onClick={() => jump(mark.offsetMs)}>{formatDuration(mark.offsetMs)} · {mark.label}</button>)}</div>}
          <div className="modal-footer"><span>音频与文稿仅存本机</span><button className="button button-primary" onClick={() => void saveMeta()}><Check size={15} />保存</button><button className="button button-secondary" onClick={() => setOpenId('')}><X size={15} />收起</button></div>
        </div>}
      </article>) : <div className="community-empty">还没有录音。点「开始录音」记录一节课。</div>}
    </div>
  </section>
}
