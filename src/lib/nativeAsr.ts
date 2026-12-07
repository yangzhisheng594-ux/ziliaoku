/**
 * 安卓本机语音识别桥的 JS 端（对应 LocalAsr.kt / NativeAsr.kt）。
 *
 * 只在 Tauri 安卓包里存在：WebView 没有 Web Speech API，桌面版也没有这个对象，
 * 所以调用方必须先判断 nativeAsrAvailable()。
 *
 * 包里带了离线模型时走 LocalAsr（不依赖系统语音服务，同时录下 m4a）；
 * 没有模型才退回系统 SpeechRecognizer。
 */
export type NativeAsrEvent =
  | { type: 'partial'; text: string }
  | { type: 'final'; text: string }
  | { type: 'error'; code: number; message: string }
  | { type: 'state'; listening?: boolean; speaking?: boolean }
  | { type: 'rms'; rms: number }
  | { type: 'permission-needed'; granted?: boolean }
  | { type: 'permission'; granted: boolean }
  | { type: 'engine'; state: 'loading' | 'ready' | 'failed' }
  | { type: 'audio'; path: string; size: number; mime: string; pcmPath?: string }

type NativeAsrBridge = {
  isAvailable: () => boolean
  requestPermission: () => boolean
  start: () => void
  /** 1.0.39 起：手机内录（抓别的 App 的播放声音），Android 10+ 才有 */
  isCaptureSupported?: () => boolean
  isCaptureReady?: () => boolean
  requestCapture?: () => boolean
  startSystem?: () => void
  stop: () => void
  cancel: () => void
  engineName?: () => string
  pause?: () => void
  resume?: () => void
  audioChunk?: (path: string, offset: number, length: number) => string
  audioDelete?: (path: string) => void
  /** 0.8.14 起：进录音页就预加载模型，别等点开始再干等 */
  warmup?: () => void
  isEngineReady?: () => boolean
}

declare global {
  interface Window {
    NativeAsr?: NativeAsrBridge
    __nativeAsrEvent?: (event: NativeAsrEvent) => void
  }
}

/** 桥对象存在 = 跑在安卓原生壳里（浏览器预览没有）。 */
export function hasNativeAsrBridge(): boolean {
  return typeof window !== 'undefined' && Boolean(window.NativeAsr)
}

/** 包里有离线模型，或系统里有可用的 RecognitionService。 */
export function nativeAsrAvailable(): boolean {
  try { return Boolean(window.NativeAsr?.isAvailable()) } catch { return false }
}

/** 当前用的是哪套引擎，界面如实标出来。 */
export function nativeAsrEngineName(): string {
  try { return window.NativeAsr?.engineName?.() || '系统语音识别' } catch { return '系统语音识别' }
}

/** 本机引擎支持暂停/继续（系统 SpeechRecognizer 只能停了再开）。 */
export function nativeAsrCanPause(): boolean {
  return typeof window.NativeAsr?.pause === 'function'
}

export function pauseNativeAsr() {
  try { window.NativeAsr?.pause?.() } catch { /* 桥已卸载 */ }
}

export function resumeNativeAsr() {
  try { window.NativeAsr?.resume?.() } catch { /* 桥已卸载 */ }
}

/** 原生录好的音频按块取回来拼成 Blob；取完就删掉原生那份，避免占两份空间。 */
export async function readNativeAudio(path: string, size: number, mime: string): Promise<Blob | undefined> {
  const bridge = window.NativeAsr
  if (!bridge?.audioChunk || !path || size <= 0) return undefined
  const CHUNK = 512 * 1024
  const parts: BlobPart[] = []
  try {
    for (let offset = 0; offset < size; offset += CHUNK) {
      const base64 = bridge.audioChunk(path, offset, Math.min(CHUNK, size - offset))
      if (!base64) break
      const binary = atob(base64)
      const bytes = new Uint8Array(binary.length)
      for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index)
      parts.push(bytes)
    }
  } catch { return undefined }
  try { bridge.audioDelete?.(path) } catch { /* 删不掉不影响保存 */ }
  if (!parts.length) return undefined
  return new Blob(parts, { type: mime || 'audio/mp4' })
}

export function subscribeNativeAsr(handler: (event: NativeAsrEvent) => void): () => void {
  window.__nativeAsrEvent = handler
  return () => { if (window.__nativeAsrEvent === handler) delete window.__nativeAsrEvent }
}

/** 这台手机能不能内录（Android 10 起才支持播放捕获）。 */
export function nativeCaptureSupported(): boolean {
  try { return Boolean(window.NativeAsr?.isCaptureSupported?.()) } catch { return false }
}

/** 内录授权拿到没有。Android 每次会话都要重新授权。 */
export function nativeCaptureReady(): boolean {
  try { return Boolean(window.NativeAsr?.isCaptureReady?.()) } catch { return false }
}

/** 拉起系统授权窗，返回是否真的发出了请求。 */
export function requestNativeCapture(): boolean {
  try { return Boolean(window.NativeAsr?.requestCapture?.()) } catch { return false }
}

/**
 * system=true 走手机内录（需先 requestNativeCapture 并等 nativeCaptureReady），
 * 否则走麦克风。
 */
export function startNativeAsr(system = false): boolean {
  const bridge = window.NativeAsr
  if (!bridge) return false
  try {
    if (system) bridge.startSystem?.()
    else bridge.start()
    return true
  } catch { return false }
}

/** 进录音页就调用：模型有两百多 MB，手机上加载要好几秒，先读进内存，点开始时才不用等。 */
export function warmupNativeAsr() {
  try { window.NativeAsr?.warmup?.() } catch { /* 桥已卸载 */ }
}

/** 模型是否已经读进内存（加载中算没就绪）。 */
export function nativeAsrEngineReady(): boolean {
  try { return Boolean(window.NativeAsr?.isEngineReady?.()) } catch { return false }
}

export function stopNativeAsr() {
  try { window.NativeAsr?.stop() } catch { /* 桥已卸载 */ }
}

/** 删掉原生侧留下的文件（录音的 m4a 或分轨用的 pcm）。删不动不影响界面。 */
export function deleteNativeAudio(path?: string) {
  if (!path) return
  try { window.NativeAsr?.audioDelete?.(path) } catch { /* 桥已卸载 */ }
}

export function cancelNativeAsr() {
  try { window.NativeAsr?.cancel() } catch { /* 桥已卸载 */ }
}
