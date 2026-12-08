import { describe, expect, it } from 'vitest'
import {
  DAY_MS, EMPTY_SCHEDULE, countDue, isDue, nextSchedule, scheduleAfterAttempt,
  type Grade,
} from './spacedRepetition'

/**
 * 真题的「可交互表」。
 *
 * 不是点像素，是把用户真会做的每个动作写成一行：动作 → 界面该显示成什么。
 * 表里的 now 一律用固定时间，所以「明天再来」到底是不是明天，是可算的，不是感觉。
 *
 * 界面上的三档按钮就是这里的 Grade：忘了 / 一般 / 会了。
 */

const T0 = 1_700_000_000_000
const TOMORROW = T0 + DAY_MS

type Row = {
  /** 用户做了什么 */
  action: string
  /** 做完之后，这道题今天还该不该出现在「今日」里 */
  dueToday: boolean
  /** 做完之后，下次是哪天（天数，从今天算） */
  nextInDays: number | null
  /** 做完之后，连对次数 */
  reps: number
}

describe('今日复习：用户动作表', () => {
  // 每行独立从零开始：一道没人碰过的新题
  const rows: Array<{ grade: Grade; label: string; days: number; reps: number }> = [
    { grade: 'again', label: '点「忘了」', days: 1, reps: 0 },
    { grade: 'good', label: '点「一般」', days: 1, reps: 1 },
    { grade: 'easy', label: '点「会了」', days: 1, reps: 1 },
  ]

  for (const row of rows) {
    it(`新题${row.label} → 明天再来，今日列表里消失`, () => {
      const after = nextSchedule(EMPTY_SCHEDULE, row.grade, T0)
      expect(after.dueAt).toBe(T0 + row.days * DAY_MS)
      expect(after.reps).toBe(row.reps)
      expect(isDue(after, T0)).toBe(false)
      expect(isDue(after, TOMORROW)).toBe(true)
    })
  }

  it('连对三次之后，「会了」推得比「一般」远', () => {
    const built = nextSchedule(nextSchedule(nextSchedule(EMPTY_SCHEDULE, 'good', T0), 'good', T0), 'good', T0)
    expect(built.reps).toBe(3)
    const good = nextSchedule(built, 'good', T0)
    const easy = nextSchedule(built, 'easy', T0)
    expect(easy.intervalDays).toBeGreaterThan(good.intervalDays)
  })

  it('一道题从头到尾走一遍，间隔只会越来越长，不会往回缩', () => {
    // 模拟一个学生连着两周每天都点「一般」：前两次是 1 天、6 天，之后按系数放大
    let schedule = EMPTY_SCHEDULE
    const intervals: number[] = []
    for (let i = 0; i < 6; i += 1) {
      schedule = nextSchedule(schedule, 'good', T0)
      intervals.push(schedule.intervalDays)
    }
    expect(intervals[0]).toBe(1)
    expect(intervals[1]).toBe(6)
    for (let i = 1; i < intervals.length; i += 1) {
      expect(intervals[i]).toBeGreaterThanOrEqual(intervals[i - 1])
    }
  })
})

describe('交卷那一刻：哪些题进队列', () => {
  /**
   * 这张表是「我交完卷，错题本长什么样」的全部规则。
   * 三列：这道题以前在不在队列里 / 这次答得对不对 / 结果进不进。
   */
  const cases: Array<{
    scene: string
    current: Parameters<typeof scheduleAfterAttempt>[0]
    wrong: boolean
    scheduled: boolean
    grade: Grade | null
  }> = [
    { scene: '新题，答对', current: undefined, wrong: false, scheduled: false, grade: null },
    { scene: '新题，答错', current: undefined, wrong: true, scheduled: true, grade: 'again' },
    { scene: '旧错题，这次答对', current: { wrongCount: 2 }, wrong: false, scheduled: true, grade: 'good' },
    { scene: '旧错题，又错一次', current: { wrongCount: 2 }, wrong: true, scheduled: true, grade: 'again' },
    { scene: '只是收藏，这次答对', current: { favorite: 1 }, wrong: false, scheduled: true, grade: 'good' },
    { scene: '已排过期，这次答对', current: { dueAt: T0, reps: 2, intervalDays: 6, ease: 2.5 }, wrong: false, scheduled: true, grade: 'good' },
  ]

  for (const item of cases) {
    it(item.scene, () => {
      const schedule = scheduleAfterAttempt(item.current, item.wrong, T0)
      if (!item.scheduled) {
        expect(schedule).toBeNull()
        return
      }
      expect(schedule).not.toBeNull()
      expect(schedule!.dueAt).toBeGreaterThan(T0)
      // 答错的必然是「回到起点」，答对的必然续期
      if (item.grade === 'again') expect(schedule!.reps).toBe(0)
      else expect(schedule!.reps).toBeGreaterThan(0)
    })
  }

  it('一套 30 题全答对：队列里一道都不加，第二天不会爆仓', () => {
    const now = T0
    const fresh = new Array(30).fill(undefined)
    const scheduled = fresh.filter(current => scheduleAfterAttempt(current, false, now) !== null)
    expect(scheduled).toHaveLength(0)
    expect(countDue(scheduled.map(() => ({})), now)).toBe(0)
  })

  it('一套 30 题错 7 道：只有那 7 道进队列', () => {
    const now = T0
    let queued = 0
    for (let i = 0; i < 30; i += 1) {
      if (scheduleAfterAttempt(undefined, i < 7, now)) queued += 1
    }
    expect(queued).toBe(7)
  })
})
