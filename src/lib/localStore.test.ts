import { describe, expect, it } from 'vitest'
import { BAD_WORDS, QUESTION_SETS, filterSensitive, formatDuration, newId } from './localStore'

describe('newId', () => {
  it('带前缀且两次不同', () => {
    const a = newId('rec')
    const b = newId('rec')
    expect(a.startsWith('rec-')).toBe(true)
    expect(a).not.toBe(b)
  })
})

describe('filterSensitive', () => {
  it('命中词表任意一项（不区分大小写）', () => {
    expect(filterSensitive('需要的话加微信')).toBe(true)
    expect(filterSensitive('VX: abc')).toBe(true)
    expect(filterSensitive('这道题选 B，因为温跃层下面溶氧低')).toBe(false)
    expect(BAD_WORDS.length).toBeGreaterThan(0)
  })
})

describe('formatDuration', () => {
  it('向下取整到秒，分秒两位', () => {
    expect(formatDuration(0)).toBe('00:00')
    expect(formatDuration(61_999)).toBe('01:01')
    expect(formatDuration(3_661_000)).toBe('61:01')
    expect(formatDuration(-5)).toBe('00:00')
  })
})

describe('QUESTION_SETS', () => {
  it('套题数量与种子题一致（count 不是写死的假数）', () => {
    // 种子题：水域 3 / 高数 2 / 英语 1
    expect(QUESTION_SETS.map(set => [set.id, set.count])).toEqual([['set-water', 3], ['set-math', 2], ['set-english', 1]])
  })
})
