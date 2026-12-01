import { describe, expect, it, vi, afterEach } from 'vitest'
import { acceptAudio, flushAsr, isSpeakerId, newTranscriptLine, resampleTo16k, toPcm16 } from './asrEngine'

afterEach(() => { vi.unstubAllGlobals() })

describe('toPcm16', () => {
  it('把 -1..1 的浮点样本映射到 int16 并夹住边界', () => {
    const pcm = toPcm16(new Float32Array([1, -1, 0, 0.5, 2, -2]))
    expect(Array.from(pcm)).toEqual([32767, -32768, 0, 16384, 32767, -32768])
  })
})

describe('resampleTo16k', () => {
  it('本来就是 16k 就直接转，长度不变', () => {
    const out = resampleTo16k(new Float32Array(160).fill(0.25), 16000)
    expect(out.length).toBe(160)
    expect(out[0]).toBe(8192)
  })

  it('48k → 16k：长度变成三分之一，恒定信号保持恒定', () => {
    const out = resampleTo16k(new Float32Array(4800).fill(0.5), 48000)
    expect(out.length).toBe(1600)
    expect(out[100]).toBeGreaterThan(16000)
    expect(out[100]).toBeLessThan(16500)
  })
})

describe('isSpeakerId', () => {
  it('只认 spk-1..spk-6', () => {
    expect(isSpeakerId('spk-1')).toBe(true)
    expect(isSpeakerId('spk-6')).toBe(true)
    expect(isSpeakerId('spk-7')).toBe(false)
    expect(isSpeakerId('unknown')).toBe(false)
    expect(isSpeakerId(null)).toBe(false)
  })
})

describe('newTranscriptLine', () => {
  it('没有 endMs 就不带这个键（旧数据兼容）', () => {
    const line = newTranscriptLine('spk-1', '你好', 1200)
    expect(line.text).toBe('你好')
    expect(line.offsetMs).toBe(1200)
    expect(line.final).toBe(true)
    expect('endMs' in line).toBe(false)
    expect(line.id.startsWith('line-')).toBe(true)
  })

  it('带 endMs 时保留', () => {
    expect(newTranscriptLine('unknown', 'x', 0, true, 900).endMs).toBe(900)
  })
})

describe('acceptAudio', () => {
  it('请求体带 base64 PCM、sid 和录音时间轴 t', async () => {
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({ text: [], partial: '你' }), { status: 200 }))
    vi.stubGlobal('fetch', fetchMock)
    await acceptAudio(new Int16Array([1, -1]), 'sid-1', 12.5)
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit]
    expect(url).toBe('http://127.0.0.1:39743/asr/accept')
    const body = JSON.parse(String(init.body)) as { pcm: string; sid?: string; t?: number }
    expect(body.sid).toBe('sid-1')
    expect(body.t).toBe(12.5)
    const bytes = Uint8Array.from(atob(body.pcm), char => char.charCodeAt(0))
    expect(bytes.length).toBe(4) // 两个 int16
  })

  it('t 不是合法数字就不带（引擎会用自己的时间轴）', async () => {
    const fetchMock = vi.fn(async () => new Response('{}', { status: 200 }))
    vi.stubGlobal('fetch', fetchMock)
    await acceptAudio(new Int16Array([0]), 'sid-2', Number.NaN)
    const body = JSON.parse(String((fetchMock.mock.calls[0] as unknown as [string, RequestInit])[1].body)) as Record<string, unknown>
    expect('t' in body).toBe(false)
  })
})

describe('flushAsr', () => {
  it('打 /asr/flush 并带 sid', async () => {
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({ text: [{ text: '尾句' }] }), { status: 200 }))
    vi.stubGlobal('fetch', fetchMock)
    const result = await flushAsr('sid-3')
    expect(result.text[0].text).toBe('尾句')
    expect((fetchMock.mock.calls[0] as unknown as [string])[0]).toBe('http://127.0.0.1:39743/asr/flush')
  })
})
