import { describe, expect, it, beforeEach, vi } from 'vitest'
import {
  ERASER_RADII,
  clearReadingSeconds,
  eraserRadius,
  eraserSize,
  fillsContent,
  recordMode,
  setEraserSize,
  setFillsContent,
  setRecordMode,
  totalReadingSeconds,
} from './appPrefs'

function fakeStorage() {
  const store = new Map<string, string>()
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => store.get(key) ?? null,
    setItem: (key: string, value: string) => void store.set(key, value),
    removeItem: (key: string) => void store.delete(key),
  })
  return store
}

describe('设置项读写', () => {
  beforeEach(() => {
    fakeStorage()
  })

  it('未设置时给出和旧版本一致的默认值', () => {
    // 填满内容默认开、橡皮中档、录音课堂模式：老用户升级后手感不变
    expect(fillsContent()).toBe(true)
    expect(eraserSize()).toBe('m')
    expect(eraserRadius()).toBe(ERASER_RADII.m)
    expect(recordMode()).toBe('class')
  })

  it('写进去能读回来（往返一致）', () => {
    for (const size of ['s', 'm', 'l'] as const) {
      setEraserSize(size)
      expect(eraserSize()).toBe(size)
      expect(eraserRadius()).toBe(ERASER_RADII[size])
    }
    setFillsContent(false)
    expect(fillsContent()).toBe(false)
    setFillsContent(true)
    expect(fillsContent()).toBe(true)
    expect(recordMode()).toBe('class')
    setRecordMode('meeting')
    expect(recordMode()).toBe('meeting')
    setRecordMode('note')
    expect(recordMode()).toBe('note')
  })

  it('脏值一律回落到默认档，不抛异常', () => {
    const store = fakeStorage()
    store.set('ziliaoku-eraser-size', 'huge')
    store.set('ziliaoku-record-mode', '不知道什么模式')
    expect(eraserSize()).toBe('m')
    expect(recordMode()).toBe('class')
  })

  it('橡皮半径随档位单调递增', () => {
    expect(ERASER_RADII.s).toBeLessThan(ERASER_RADII.m)
    expect(ERASER_RADII.m).toBeLessThan(ERASER_RADII.l)
    expect(eraserRadius('s')).toBeLessThan(eraserRadius('l'))
  })

  it('阅读时长：两家表相加，负数和脏数据不计入', () => {
    const store = fakeStorage()
    store.set('reading-seconds', JSON.stringify({ '2026-12-01': 60, '2026-12-02': 120 }))
    store.set('reading-seconds-by-doc', JSON.stringify({ a: 30, b: -999, c: 'x' }))
    expect(totalReadingSeconds()).toBe(210)
    store.set('reading-seconds', '不是 JSON')
    expect(totalReadingSeconds()).toBe(30)
    expect(Number.isFinite(totalReadingSeconds())).toBe(true)
  })

  it('清空阅读时长后归零，其它键不动', () => {
    const store = fakeStorage()
    store.set('reading-seconds', JSON.stringify({ a: 100 }))
    store.set('reading-seconds-by-doc', JSON.stringify({ b: 50 }))
    setEraserSize('l')
    clearReadingSeconds()
    expect(totalReadingSeconds()).toBe(0)
    expect(eraserSize()).toBe('l')
  })

  it('localStorage 不可用（隐私模式）时也不崩，返回默认值', () => {
    vi.stubGlobal('localStorage', {
      getItem: () => { throw new Error('blocked') },
      setItem: () => { throw new Error('blocked') },
      removeItem: () => { throw new Error('blocked') },
    })
    expect(() => setEraserSize('l')).not.toThrow()
    expect(eraserSize()).toBe('m')
    expect(fillsContent()).toBe(true)
    expect(totalReadingSeconds()).toBe(0)
  })
})