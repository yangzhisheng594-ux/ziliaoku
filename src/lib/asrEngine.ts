/**
 * 本地语音引擎客户端。所有音频只在 127.0.0.1:39743 的 sidecar 内处理，
 * 不经过任何外部服务器；sidecar 不可用时全部接口返回结构化错误，不降级到云端。
 */
import { newId } from './localStore'

const BASE = 'http://127.0.0.1:39743'

/** 引擎一次录音里最多区分 6 个说话人（按音色聚类，名字可改）。 */
export type SpeakerId = 'spk-1' | 'spk-2' | 'spk-3' | 'spk-4' | 'spk-5' | 'spk-6'
export const SPEAKER_IDS: SpeakerId[] = ['spk-1', 'spk-2', 'spk-3', 'spk-4', 'spk-5', 'spk-6']
export const DEFAULT_SPEAKER_NAMES: Record<SpeakerId, string> = {
  'spk-1': '说话人一', 'spk-2': '说话人二', 'spk-3': '说话人三', 'spk-4': '说话人四', 'spk-5': '说话人五', 'spk-6': '说话人六',
}
export function isSpeakerId(value: unknown): value is SpeakerId {
  return typeof value === 'string' && (SPEAKER_IDS as string[]).includes(value)
}

export type TranscriptLine = {
  id: string
  speaker: SpeakerId | 'unknown'
  text: string
  /** 这句话在录音时间轴上的起点（毫秒，已扣除暂停的时间） */
  offsetMs: number
  /** 这句话结束的时间点（毫秒）；旧数据没有 */
  endMs?: number
  final: boolean
}

/** sidecar 单次定稿返回的一句话：文本 + 起止秒 + 说话人 */
export type AsrSegment = { text: string; start?: number; end?: number; speaker?: string }

export type EngineStatus = {
  ok: boolean; asr: boolean; speaker: boolean; ocr: boolean; speakers: string[]
  /** 下面这些是新版 sidecar 才有的身份字段，旧版残留进程不会带 */
  instance?: string; pid?: number; owner?: number; build?: string; source?: string
}

async function request<T>(path: string, body?: unknown): Promise<T> {
  const response = await fetch(`${BASE}${path}`, {
    method: body === undefined ? 'GET' : 'POST',
    headers: body === undefined ? undefined : { 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  })
  if (!response.ok) {
    const detail = await response.json().catch(() => ({})) as { error?: string }
    throw new Error(detail.error || `引擎请求失败（${response.status}）`)
  }
  return response.json() as Promise<T>
}

export function getEngineStatus(): Promise<EngineStatus> {
  return request<EngineStatus>('/health')
}

/** 会话 id：sidecar 按它隔离流式识别状态，避免并发请求互相打乱分片顺序。 */
export function newSessionId(): string {
  const cryptoObject = globalThis.crypto as Crypto | undefined
  if (cryptoObject?.randomUUID) return cryptoObject.randomUUID()
  return `s-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`
}

/** Float32（-1..1）→ PCM16，不引入任何重采样。 */
export function toPcm16(input: Float32Array): Int16Array {
  const out = new Int16Array(input.length)
  for (let i = 0; i < input.length; i += 1) {
    const value = input[i]
    out[i] = value >= 1 ? 32767 : value <= -1 ? -32768 : Math.round(value * 32767)
  }
  return out
}

/**
 * 降采样兜底（只在 AudioContext 拿不到 16k 时使用）。
 * 先做滑窗均值抗混叠再线性插值：旧的纯线性插值会把 8k 以上高频折返进语音带，
 * 直接拉低识别准确率。
 */
export function resampleTo16k(input: Float32Array, sampleRate: number): Int16Array {
  if (sampleRate === 16000) return toPcm16(input)
  const ratio = sampleRate / 16000
  if (ratio <= 1) return toPcm16(input)
  const window = Math.max(1, Math.round(ratio))
  const filtered = new Float32Array(input.length)
  let sum = 0
  for (let i = 0; i < input.length; i += 1) {
    sum += input[i]
    if (i >= window) sum -= input[i - window]
    filtered[i] = sum / Math.min(i + 1, window)
  }
  const outLength = Math.floor(input.length / ratio)
  const out = new Int16Array(outLength)
  for (let i = 0; i < outLength; i += 1) {
    const position = i * ratio
    const left = Math.floor(position)
    const right = Math.min(left + 1, input.length - 1)
    const fraction = position - left
    const value = filtered[left] * (1 - fraction) + filtered[right] * fraction
    // 以前这里直接 Math.round(-1..1 的浮点) → 只剩 0 / ±1，等于把音频变成了静音；
    // 音频上下文给不出 16k 的设备走这条路时，引擎收到的全是空白
    out[i] = value >= 1 ? 32767 : value <= -1 ? -32768 : Math.round(value * 32767)
  }
  return out
}

function toBase64(pcm: Int16Array): string {
  const bytes = new Uint8Array(pcm.buffer, pcm.byteOffset, pcm.byteLength)
  let binary = ''
  for (let i = 0; i < bytes.length; i += 4096) binary += String.fromCharCode(...bytes.subarray(i, i + 4096))
  return btoa(binary)
}

export type AsrResult = { text: AsrSegment[]; partial: string }

/**
 * 分片按 sid 顺序送：由调用方保证串行（同一时刻只有一个请求在飞）。
 * t 是这片音频在录音时间轴上的起点（秒），引擎用它给每句话标起止时间，暂停后依然连续。
 */
export function acceptAudio(pcm: Int16Array, sid?: string, t?: number): Promise<AsrResult> {
  const payload: Record<string, unknown> = { pcm: toBase64(pcm) }
  if (sid) payload.sid = sid
  if (typeof t === 'number' && Number.isFinite(t) && t >= 0) payload.t = t
  return request<AsrResult>('/asr/accept', payload)
}

/** 把还含在嘴里的半句立刻定稿：暂停/结束时调用，否则最后一句要等 1.5 秒静音才出来。 */
export function flushAsr(sid?: string): Promise<{ text: AsrSegment[] }> {
  return request<{ text: AsrSegment[] }>('/asr/flush', sid ? { sid } : {})
}

export function resetAsr(sid?: string): Promise<{ ok: boolean }> {
  return request<{ ok: boolean }>('/asr/reset', sid ? { sid } : {})
}

export function enrollSpeaker(name: SpeakerId, pcm: Int16Array): Promise<{ ok: boolean; name: SpeakerId }> {
  return request<{ ok: boolean; name: SpeakerId }>('/speaker/enroll', { name, pcm: toBase64(pcm) })
}

export function identifySpeaker(pcm: Int16Array): Promise<{ speaker: SpeakerId | 'unknown' }> {
  return request<{ speaker: SpeakerId | 'unknown' }>('/speaker/identify', { pcm: toBase64(pcm) })
}

export function getSpeakers(): Promise<{ speakers: SpeakerId[] }> {
  return request<{ speakers: SpeakerId[] }>('/speakers')
}

export type OcrLine = { text: string; score: number }

export function recognizeImage(image: Blob): Promise<{ lines: OcrLine[] }> {
  return image.arrayBuffer().then(buffer => {
    const bytes = new Uint8Array(buffer)
    let binary = ''
    for (let i = 0; i < bytes.length; i += 4096) binary += String.fromCharCode(...bytes.subarray(i, i + 4096))
    return request<{ lines: OcrLine[] }>('/ocr', { image: btoa(binary) })
  })
}

export function newTranscriptLine(speaker: SpeakerId | 'unknown', text: string, offsetMs: number, final = true, endMs?: number): TranscriptLine {
  return { id: newId('line'), speaker, text, offsetMs, final, ...(endMs === undefined ? {} : { endMs }) }
}
