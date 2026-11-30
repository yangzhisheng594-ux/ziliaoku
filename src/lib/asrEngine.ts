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

/** AudioContext 输出通常是 44.1k/48k，降采样到引擎要求的 16k PCM16。 */
export function resampleTo16k(input: Float32Array, sampleRate: number): Int16Array {
  const ratio = sampleRate / 16000
  const outLength = Math.floor(input.length / ratio)
  const out = new Int16Array(outLength)
  for (let i = 0; i < outLength; i += 1) {
    const position = i * ratio
    const left = Math.floor(position)
    const right = Math.min(left + 1, input.length - 1)
    const fraction = position - left
    const value = input[left] * (1 - fraction) + input[right] * fraction
    out[i] = Math.max(-32768, Math.min(32767, Math.round(value * 32767)))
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

export function acceptAudio(pcm: Int16Array): Promise<AsrResult> {
  return request<AsrResult>('/asr/accept', { pcm: toBase64(pcm) })
}

export function resetAsr(): Promise<{ ok: boolean }> {
  return request<{ ok: boolean }>('/asr/reset', {})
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
