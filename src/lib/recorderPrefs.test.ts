import { describe, expect, it, vi } from 'vitest'
import { COPY_STAMP_KEY, copyWithStamp, setCopyWithStamp, stripTimestamps } from './recorderPrefs'

describe('复制文稿偏好', () => {
  it('默认只复制正文（不带时间戳）', () => {
    const store = new Map<string, string>()
    vi.stubGlobal('localStorage', {
      getItem: (key: string) => store.get(key) ?? null,
      setItem: (key: string, value: string) => void store.set(key, value),
      removeItem: (key: string) => void store.delete(key),
    })
    expect(copyWithStamp()).toBe(false)
    setCopyWithStamp(true)
    expect(store.get(COPY_STAMP_KEY)).toBe('1')
    expect(copyWithStamp()).toBe(true)
    setCopyWithStamp(false)
    expect(copyWithStamp()).toBe(false)
    vi.unstubAllGlobals()
  })

  it('去掉行首时间戳，正文与说话人保留', () => {
    const text = '[00:12] 老师：今天我们讲水体富营养化\n[01:35] 学生：磷是限制因子吗？'
    expect(stripTimestamps(text)).toBe('老师：今天我们讲水体富营养化\n学生：磷是限制因子吗？')
  })

  it('超过一小时的时间戳（75:30）也能去掉', () => {
    expect(stripTimestamps('[75:30] 老师：后半段')).toBe('老师：后半段')
  })

  it('正文里的方括号不动：引用编号、化学式这类要留', () => {
    const text = '[1] 参考文献\n[00:05] 老师说 [2] 也算'
    expect(stripTimestamps(text)).toBe('[1] 参考文献\n老师说 [2] 也算')
  })

  it('时间戳不在行首时不动，避免误删正文', () => {
    expect(stripTimestamps('见 [00:12] 那一段')).toBe('见 [00:12] 那一段')
  })

  it('空文稿原样返回', () => {
    expect(stripTimestamps('')).toBe('')
  })
})
