/**
 * 安卓本机语音识别桥的 JS 端（对应 NativeAsr.kt）。
 *
 * 只在 Tauri 安卓包里存在：WebView 没有 Web Speech API，桌面版也没有这个对象，
 * 所以调用方必须先判断 nativeAsrAvailable()。
 */
export type NativeAsrEvent =
  | { type: 'partial'; text: string }
  | { type: 'final'; text: string }
  | { type: 'error'; code: number; message: string }
  | { type: 'state'; listening?: boolean; speaking?: boolean }
  | { type: 'rms'; rms: number }
  | { type: 'permission-needed'; granted?: boolean }
  | { type: 'permission'; granted: boolean }

type NativeAsrBridge = {
  isAvailable: () => boolean
  requestPermission: () => boolean
  start: () => void
  stop: () => void
  cancel: () => void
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

/** 系统里有可用的 RecognitionService（部分精简 ROM 没有）。 */
export function nativeAsrAvailable(): boolean {
  try { return Boolean(window.NativeAsr?.isAvailable()) } catch { return false }
}

export function subscribeNativeAsr(handler: (event: NativeAsrEvent) => void): () => void {
  window.__nativeAsrEvent = handler
  return () => { if (window.__nativeAsrEvent === handler) delete window.__nativeAsrEvent }
}

export function startNativeAsr(): boolean {
  if (!window.NativeAsr) return false
  try { window.NativeAsr.start(); return true } catch { return false }
}

export function stopNativeAsr() {
  try { window.NativeAsr?.stop() } catch { /* 桥已卸载 */ }
}

export function cancelNativeAsr() {
  try { window.NativeAsr?.cancel() } catch { /* 桥已卸载 */ }
}
