/**
 * 本地语音引擎客户端。所有音频只在 127.0.0.1:39743 的 sidecar 内处理，
 * 不经过任何外部服务器；sidecar 不可用时全部接口返回结构化错误，不降级到云端。
 */
import { newId } from './localStore'

const BASE = 'http://127.0.0.1:39743'

export type SpeakerId = 'spk-1' | 'spk-2' | 'spk-3'
export const SPEAKER_IDS: SpeakerId[] = ['spk-1', 'spk-2', 'spk-3']
export const DEFAULT_SPEAKER_NAMES: Record<SpeakerId, string> = { 'spk-1': '说话人一', 'spk-2': '说话人二', 'spk-3': '说话人三' }

export type TranscriptLine = {
  id: string
  speaker: SpeakerId | 'unknown'
  text: string
  offsetMs: number
  final: boolean
}

export type EngineStatus = { ok: boolean; asr: boolean; speaker: boolean; ocr: boolean; speakers: SpeakerId[] }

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
    out[i] = Math.round(filtered[left] * (1 - fraction) + filtered[right] * fraction)
  }
  return out
}

function toBase64(pcm: Int16Array): string {
  const bytes = new Uint8Array(pcm.buffer, pcm.byteOffset, pcm.byteLength)
  let binary = ''
  for (let i = 0; i < bytes.length; i += 4096) binary += String.fromCharCode(...bytes.subarray(i, i + 4096))
  return btoa(binary)
}

export type AsrResult = { text: { text: string }[]; partial: string }

/** 分片按 sid 顺序送：由调用方保证串行（同一时刻只有一个请求在飞）。 */
export function acceptAudio(pcm: Int16Array, sid?: string): Promise<AsrResult> {
  return request<AsrResult>('/asr/accept', sid ? { pcm: toBase64(pcm), sid } : { pcm: toBase64(pcm) })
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

export function newTranscriptLine(speaker: SpeakerId | 'unknown', text: string, offsetMs: number, final = true): TranscriptLine {
  return { id: newId('line'), speaker, text, offsetMs, final }
}
