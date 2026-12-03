import { useCallback, useEffect, useMemo, useRef, useState } from 'react'

/**
 * useSpeechRecognition —— 浏览器原生实时语音转写（零成本版）
 *
 * 三个取舍先说清楚，别上线后才发现：
 * 1. 只用浏览器自带的 Web Speech API（Chrome / Edge 的 SpeechRecognition），不接任何付费云。
 *    代价：Chrome 这条链路是把音频交给浏览器厂商的服务去识别，**必须联网**。
 *    断网、代理、校园网拦截时浏览器只回一个 `network` 错误 —— 这时应该回落项目里的本机引擎
 *    （src/lib/asrEngine.ts 的 sherpa-onnx），两条路并存才是稳的。
 * 2. 绝不自动开麦。只有用户点 start() 才会 new + start()，否则浏览器按自动播放策略静默拒绝，
 *    表现成「点了没反应」，很难查。
 * 3. 任何一步失败都只落成一个 error 对象，不往 React 树上抛，不会白屏。
 */

/* ───────────────── 1. Web Speech API 的最小类型声明 ───────────────── */
// TS 官方 lib.dom.d.ts 至今没收录 SpeechRecognition（W3C 草案），只能自己补。
// 只声明本 hook 用得到的成员，够用且不会跟别处冲突。

interface SpeechAlternativeLike {
  readonly transcript: string
  readonly confidence: number
}

interface SpeechResultLike {
  readonly isFinal: boolean
  readonly length: number
  readonly [index: number]: SpeechAlternativeLike
}

interface SpeechResultListLike {
  readonly length: number
  readonly [index: number]: SpeechResultLike
}

interface SpeechResultEventLike extends Event {
  /** 本次新增结果的起始下标，前面的都是已经处理过的 */
  readonly resultIndex: number
  readonly results: SpeechResultListLike
}

interface SpeechErrorEventLike extends Event {
  /** not-allowed / service-not-allowed / audio-capture / network / no-speech / aborted … */
  readonly error: string
  readonly message: string
}

interface SpeechRecognitionLike extends EventTarget {
  lang: string
  continuous: boolean
  interimResults: boolean
  maxAlternatives: number
  start: () => void
  stop: () => void
  abort: () => void
  onstart: ((event: Event) => void) | null
  onresult: ((event: SpeechResultEventLike) => void) | null
  onerror: ((event: SpeechErrorEventLike) => void) | null
  onend: ((event: Event) => void) | null
}

interface SpeechRecognitionCtorLike {
  new (): SpeechRecognitionLike
}

declare global {
  interface Window {
    SpeechRecognition?: SpeechRecognitionCtorLike
    webkitSpeechRecognition?: SpeechRecognitionCtorLike
  }
}

/* ───────────────── 2. 设备能力检测 ───────────────── */

export type SpeechSupport =
  /** 能跑：有 API 且处于安全上下文 */
  | 'supported'
  /** 完全没有这个 API：iOS Safari、安卓 WebView、Tauri 打包后的 WebView2 大多属于这一类 */
  | 'unsupported'
  /** 有 API 但页面不是 https/localhost，浏览器会拒绝开麦 */
  | 'insecure'

export function detectSpeechSupport(): SpeechSupport {
  if (typeof window === 'undefined') return 'unsupported'
  const Ctor = window.SpeechRecognition ?? window.webkitSpeechRecognition
  if (!Ctor) return 'unsupported'
  // 麦克风属于强能力，必须安全上下文：https / localhost / tauri 自定义协议都算
  if (window.isSecureContext === false) return 'insecure'
  return 'supported'
}

/* ───────────────── 3. 错误码翻译成人话 ───────────────── */

export interface SpeechErrorInfo {
  /** 原始错误码，方便埋点和查日志 */
  code: string
  /** 直接能显示给用户的一句话 */
  message: string
  /** true = 换个环境或重试就能好，UI 可以给「重试」；false = 别自动重试，会反复弹权限框 */
  recoverable: boolean
}

const ERROR_TABLE: Record<string, { message: string; recoverable: boolean }> = {
  'not-allowed': {
    message: '麦克风权限被拒绝。点地址栏左侧的锁图标 → 麦克风 → 允许，再点开始。',
    recoverable: false,
  },
  'service-not-allowed': {
    message: '浏览器不允许使用语音服务：可能被系统策略禁用了，或页面不是 https / localhost。',
    recoverable: false,
  },
  'audio-capture': {
    message: '没找到麦克风。检查是不是被会议、录音软件占用了，或在系统设置里换一个输入设备。',
    recoverable: true,
  },
  network: {
    message: '浏览器自带识别需要联网，现在连不上语音服务。断网或校园网拦截时会这样，可切到本机引擎。',
    recoverable: true,
  },
  'no-speech': {
    message: '没听到声音。靠近麦克风，或检查系统输入音量。',
    recoverable: true,
  },
  'language-not-supported': {
    message: '当前语言不支持实时转写。',
    recoverable: false,
  },
  aborted: {
    message: '识别被中断了。',
    recoverable: true,
  },
}

/** 纯函数，方便单测。未知错误码也返回结构化结果，不抛异常。 */
export function mapSpeechError(code: string): SpeechErrorInfo {
  const hit = ERROR_TABLE[code]
  if (hit) return { code, ...hit }
  return {
    code,
    message: `识别出错（${code || 'unknown'}）。重试一次；还不行就换成本机引擎。`,
    recoverable: true,
  }
}

/* ───────────────── 4. Hook 本体 ───────────────── */

export interface SpeechChunk {
  id: string
  text: string
  /** 相对「本次开始」的毫秒数，用来点回录音对应位置 */
  atMs: number
  isFinal: boolean
}

export interface UseSpeechRecognitionOptions {
  /** BCP-47，默认普通话 */
  lang?: string
  /** Chrome 静默 5~10 秒会自己 onend；true 表示「用户没点停止就续上」 */
  autoRestart?: boolean
  /** 每出一条最终结果回调一次，上层可以直接落草稿 */
  onFinal?: (chunk: SpeechChunk) => void
}

export interface UseSpeechRecognitionApi {
  support: SpeechSupport
  listening: boolean
  /** 还没定型的那半句，灰字显示 */
  interimText: string
  /** 已定型的句子，按时间顺序 */
  chunks: SpeechChunk[]
  error: SpeechErrorInfo | null
  elapsedMs: number
  start: () => void
  stop: () => void
  clear: () => void
  dismissError: () => void
}

export function useSpeechRecognition(options: UseSpeechRecognitionOptions = {}): UseSpeechRecognitionApi {
  const { lang = 'zh-CN', autoRestart = true, onFinal } = options

  const support = useMemo(() => detectSpeechSupport(), [])

  const [listening, setListening] = useState(false)
  const [interimText, setInterimText] = useState('')
  const [chunks, setChunks] = useState<SpeechChunk[]>([])
  const [error, setError] = useState<SpeechErrorInfo | null>(null)
  const [elapsedMs, setElapsedMs] = useState(0)

  const recRef = useRef<SpeechRecognitionLike | null>(null)
  /** 用户「想不想听」：唯一允许自动续接的依据，stop() 置 false */
  const wantRef = useRef(false)
  const startedAtRef = useRef(0)
  const seqRef = useRef(0)
  const restartTimerRef = useRef<number | null>(null)

  // 用 ref 存回调，避免 onFinal 每次变化都把识别器重建一遍
  const onFinalRef = useRef(onFinal)
  useEffect(() => {
    onFinalRef.current = onFinal
  }, [onFinal])

  /** 计时器：只在真正听的时候跑，200ms 一次够显示到秒 */
  useEffect(() => {
    if (!listening) return
    const timer = window.setInterval(() => {
      setElapsedMs(Date.now() - startedAtRef.current)
    }, 200)
    return () => window.clearInterval(timer)
  }, [listening])

  /** 拆掉当前识别器。所有清理走这一个出口，避免野回调 */
  const teardown = useCallback(() => {
    if (restartTimerRef.current !== null) {
      window.clearTimeout(restartTimerRef.current)
      restartTimerRef.current = null
    }
    const rec = recRef.current
    recRef.current = null
    if (!rec) return
    rec.onstart = null
    rec.onresult = null
    rec.onerror = null
    rec.onend = null
    try {
      rec.abort()
    } catch {
      // 已经停了，abort 抛 InvalidStateError，忽略
    }
  }, [])

  /** 起点用一个 ref 桥接：onend 里要重新调它，直接引用自己会踩 TDZ */
  const beginRef = useRef<() => void>(() => {})

  const begin = useCallback(() => {
    const Ctor = window.SpeechRecognition ?? window.webkitSpeechRecognition
    if (!Ctor) return

    // 上一个还没释放就再来一个，Chrome 会抛 InvalidStateError，先拆干净
    teardown()

    let rec: SpeechRecognitionLike
    try {
      rec = new Ctor()
    } catch (err) {
      wantRef.current = false
      setError({
        code: 'construct-failed',
        message: `识别器创建失败：${err instanceof Error ? err.message : '浏览器拒绝'}。`,
        recoverable: true,
      })
      return
    }

    rec.lang = lang
    rec.continuous = true // 连续识别：说完一句不要断
    rec.interimResults = true // 边说边出字，这是「实时」的观感来源
    rec.maxAlternatives = 1

    rec.onstart = () => {
      setListening(true)
      setError(null)
    }

    rec.onresult = (event) => {
      let interim = ''
      // resultIndex 之前的结果早就处理过了，只从新增的读，否则会重复入稿
      for (let i = event.resultIndex; i < event.results.length; i += 1) {
        const result = event.results[i]
        const text = result[0]?.transcript ?? ''
        if (!text) continue
        if (result.isFinal) {
          const trimmed = text.trim()
          if (!trimmed) continue
          seqRef.current += 1
          const chunk: SpeechChunk = {
            id: `speech-${startedAtRef.current}-${seqRef.current}`,
            text: trimmed,
            atMs: Date.now() - startedAtRef.current,
            isFinal: true,
          }
          // 函数式更新，避免闭包里 chunks 是旧值
          setChunks((prev) => [...prev, chunk])
          try {
            onFinalRef.current?.(chunk)
          } catch {
            // 上层回调炸了不能连累识别器
          }
        } else {
          interim += text
        }
      }
      setInterimText(interim)
    }

    rec.onerror = (event) => {
      // no-speech 是停顿，不是故障，交给 onend 续接就行
      if (event.error === 'no-speech') return
      // 我们主动 stop() 会报 aborted，不该弹给用户
      if (event.error === 'aborted' && !wantRef.current) return

      const info = mapSpeechError(event.error)
      setError(info)
      // 权限类不自动重试，否则会一直弹权限框骚扰用户
      if (!info.recoverable) {
        wantRef.current = false
      }
    }

    rec.onend = () => {
      setListening(false)
      setInterimText('')
      recRef.current = null
      // 不是用户点停的（wantRef 还是 true）→ 静默超时，300ms 后自己接上
      if (wantRef.current && autoRestart) {
        restartTimerRef.current = window.setTimeout(() => {
          restartTimerRef.current = null
          if (wantRef.current) beginRef.current()
        }, 300)
      }
    }

    recRef.current = rec
    startedAtRef.current = Date.now()
    setElapsedMs(0)
    setInterimText('')

    // 真正触发权限申请的就是这一句，必须在用户的点击调用栈里
    try {
      rec.start()
    } catch (err) {
      teardown()
      wantRef.current = false
      setError({
        code: 'start-failed',
        message: `启动失败：${err instanceof Error ? err.message : '浏览器拒绝启动'}。`,
        recoverable: true,
      })
    }
  }, [autoRestart, lang, teardown])

  // begin 每次重建就刷新桥接，onend 永远调到最新那份
  useEffect(() => {
    beginRef.current = begin
  }, [begin])

  const start = useCallback(() => {
    if (support !== 'supported') {
      setError(
        mapSpeechError(support === 'insecure' ? 'service-not-allowed' : 'not-allowed'),
      )
      return
    }
    wantRef.current = true
    beginRef.current()
  }, [support])

  const stop = useCallback(() => {
    wantRef.current = false
    if (restartTimerRef.current !== null) {
      window.clearTimeout(restartTimerRef.current)
      restartTimerRef.current = null
    }
    const rec = recRef.current
    if (!rec) {
      setListening(false)
      return
    }
    try {
      rec.stop() // 收尾走 onend，这里不拆，让最后一条结果有机会落袋
    } catch {
      teardown()
      setListening(false)
    }
  }, [teardown])

  const clear = useCallback(() => {
    setChunks([])
    setInterimText('')
    setElapsedMs(listening ? Date.now() - startedAtRef.current : 0)
    setError(null)
  }, [listening])

  const dismissError = useCallback(() => setError(null), [])

  // 组件卸载：停掉意愿 + 拆干净，避免路由切走后麦克风还亮着
  useEffect(() => () => {
    wantRef.current = false
    teardown()
  }, [teardown])

  return {
    support,
    listening,
    interimText,
    chunks,
    error,
    elapsedMs,
    start,
    stop,
    clear,
    dismissError,
  }
}
