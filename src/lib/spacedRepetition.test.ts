import { describe, expect, it } from 'vitest'
import {
  DAY_MS,
  DEFAULT_EASE,
  EMPTY_SCHEDULE,
  MIN_EASE,
  countDue,
  dueScore,
  isDue,
  nextSchedule,
  type Grade,
  type Schedule,
} from './spacedRepetition'

const T0 = 1_700_000_000_000

describe('间隔重复调度', () => {
  it('新题答「会了」：间隔 1 天，明天到期', () => {
    const next = nextSchedule(EMPTY_SCHEDULE, 'easy', T0)
    expect(next.reps).toBe(1)
    expect(next.intervalDays).toBe(1)
    expect(next.dueAt).toBe(T0 + DAY_MS)
  })

  it('连续答对时间隔单调增长，且不超过 180 天', () => {
    // 属性：不管连对多少次，间隔永远 ≥1 且 ≤180，且不早于上一次
    let schedule: Schedule = EMPTY_SCHEDULE
    let previous = 0
    for (let i = 0; i < 30; i += 1) {
      schedule = nextSchedule(schedule, 'good', T0)
      expect(schedule.intervalDays).toBeGreaterThanOrEqual(1)
      expect(schedule.intervalDays).toBeLessThanOrEqual(180)
      if (i > 0) expect(schedule.intervalDays).toBeGreaterThanOrEqual(previous)
      previous = schedule.intervalDays
    }
  })

  it('答错就回到起点：reps 归零、间隔回 1 天、lapses +1', () => {
    const built = nextSchedule(nextSchedule(nextSchedule(EMPTY_SCHEDULE, 'good', T0), 'good', T0), 'good', T0)
    expect(built.reps).toBe(3)
    const failed = nextSchedule(built, 'again', T0)
    expect(failed.reps).toBe(0)
    expect(failed.intervalDays).toBe(1)
    expect(failed.lapses).toBe(1)
  })

  it('难度系数永远不会低于 1.3，也不会被脏值带崩', () => {
    let schedule: Schedule = EMPTY_SCHEDULE
    for (let i = 0; i < 20; i += 1) schedule = nextSchedule(schedule, 'again', T0)
    expect(schedule.ease).toBeGreaterThanOrEqual(MIN_EASE)
    const dirty = nextSchedule({ ...EMPTY_SCHEDULE, ease: Number.NaN }, 'good', T0)
    expect(dirty.ease).toBeGreaterThanOrEqual(MIN_EASE)
    const huge = nextSchedule({ ...EMPTY_SCHEDULE, ease: 999 }, 'easy', T0)
    expect(huge.ease).toBeLessThanOrEqual(3.2)
  })

  it('「会了」比「一般」推得更远', () => {
    const start: Schedule = { ...EMPTY_SCHEDULE, reps: 2, intervalDays: 6, ease: DEFAULT_EASE }
    const good = nextSchedule(start, 'good', T0)
    const easy = nextSchedule(start, 'easy', T0)
    expect(easy.intervalDays).toBeGreaterThan(good.intervalDays)
  })

  it('到期判定：没排过算到期，不到期不算', () => {
    expect(isDue(undefined, T0)).toBe(true)
    expect(isDue(EMPTY_SCHEDULE, T0)).toBe(true)
    expect(isDue({ ...EMPTY_SCHEDULE, dueAt: T0 + DAY_MS }, T0)).toBe(false)
    expect(isDue({ ...EMPTY_SCHEDULE, dueAt: T0 - 1 }, T0)).toBe(true)
  })

  it('排序：错得多的排在前面', () => {
    const now = T0
    const fresh = dueScore({ ...EMPTY_SCHEDULE, dueAt: now - 1, lapses: 0 }, now)
    const failedBefore = dueScore({ ...EMPTY_SCHEDULE, dueAt: now - 1, lapses: 2 }, now)
    expect(failedBefore).toBeGreaterThan(fresh)
  })

  it('统计今日待复习数量', () => {
    const now = T0
    const items = [
      {},
      { schedule: { ...EMPTY_SCHEDULE, dueAt: now - DAY_MS } },
      { schedule: { ...EMPTY_SCHEDULE, dueAt: now + DAY_MS } },
    ]
    expect(countDue(items, now)).toBe(2)
  })

  it('任何评分都不会产生非法数字', () => {
    const grades: Grade[] = ['again', 'good', 'easy']
    for (const grade of grades) {
      const next = nextSchedule(EMPTY_SCHEDULE, grade, T0)
      expect(Number.isFinite(next.dueAt)).toBe(true)
      expect(Number.isFinite(next.intervalDays)).toBe(true)
      expect(Number.isFinite(next.ease)).toBe(true)
      expect(next.dueAt).toBeGreaterThan(T0)
    }
  })
})
