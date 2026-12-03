import { describe, expect, it } from 'vitest'
import { mapSpeechError } from './useSpeechRecognition'

/**
 * 只测纯函数。hook 本身依赖真实麦克风，交给浏览器人工验证，
 * 这里保证「错误翻译」这一层不会崩、不会给出误导性文案。
 */
describe('mapSpeechError', () => {
  it('权限被拒：给出可操作指引，且标记为不可自动重试', () => {
    const info = mapSpeechError('not-allowed')
    expect(info.recoverable).toBe(false)
    expect(info.message).toContain('麦克风')
  })

  it('网络不通：提示需要联网，并指向本机引擎', () => {
    const info = mapSpeechError('network')
    expect(info.recoverable).toBe(true)
    expect(info.message).toContain('本机引擎')
  })

  it('未知错误码不抛异常，原样带上错误码', () => {
    const info = mapSpeechError('weird-code')
    expect(info.code).toBe('weird-code')
    expect(info.message).toContain('weird-code')
  })

  it('空错误码也能兜住', () => {
    const info = mapSpeechError('')
    expect(info.message.length).toBeGreaterThan(0)
  })
})
