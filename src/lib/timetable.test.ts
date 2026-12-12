import { describe, expect, it } from 'vitest'
import {
  DEFAULT_TERM,
  courseKey,
  matchCourseName,
  parseWeeks,
  runsInWeek,
  todayBlocks,
  weekOf,
  weekSchedule,
  weekdayOf,
  type CourseBlock,
} from './timetable'

const block = (patch: Partial<CourseBlock>): CourseBlock => ({
  id: 'b1', name: '高等数学', teacher: '张老师', weekday: 1, startSlot: 1, endSlot: 2, room: 'A101', weeks: '1-16',
  ...patch,
})

describe('课表骨架', () => {
  it('周次解析："1-16" 展开 16 周，"1-8,10-16" 跳过第 9 周', () => {
    expect(parseWeeks('1-16')?.size).toBe(16)
    expect(parseWeeks('1-8,10-16')?.has(9)).toBe(false)
    expect(parseWeeks('1-8，10-16')?.has(9)).toBe(false)
    expect(parseWeeks('')?.size ?? 0).toBe(0)
    expect(parseWeeks('5')?.has(5)).toBe(true)
    expect(parseWeeks('乱写')).toBeNull()
  })

  it('手写的「第3周」「3周,10周」和全角破折号也能认', () => {
    expect(parseWeeks('3周,10周,15周')).toEqual(new Set([3, 10, 15]))
    expect(parseWeeks('第1-16周')?.size).toBe(16)
    expect(parseWeeks('1—16')?.size).toBe(16)
    expect(parseWeeks('第 3 周')?.has(3)).toBe(true)
    expect(parseWeeks('１-８')?.size).toBe(8)
  })

  it('周次区间反着写也认', () => {
    expect(parseWeeks('16-1')?.size).toBe(16)
  })

  it('没有周次限制的课每周都上', () => {
    const every = block({ weeks: '' })
    expect(runsInWeek(every, 1)).toBe(true)
    expect(runsInWeek(every, 20)).toBe(true)
    expect(runsInWeek(block({}), 17)).toBe(false)
  })

  it('第几周推算：第一周周一开学的当天算第 1 周', () => {
    const term = { startDate: '2026-09-07', totalWeeks: 18 }
    expect(weekOf(term, new Date(2026, 8, 7))).toBe(1)
    expect(weekOf(term, new Date(2026, 8, 13))).toBe(1)   // 周日还在第 1 周
    expect(weekOf(term, new Date(2026, 8, 14))).toBe(2)   // 下周一
    expect(weekOf(term, new Date(2026, 8, 28))).toBe(4)
    expect(weekOf(term, new Date(2026, 7, 1))).toBe(0)    // 开学前算不出来
  })

  it('开学日期没填时不算出错，返回 0', () => {
    expect(weekOf(DEFAULT_TERM, new Date())).toBe(0)
    expect(weekOf({ startDate: '瞎写', totalWeeks: 18 }, new Date())).toBe(0)
  })

  it('周一=1、周日=7', () => {
    expect(weekdayOf(new Date(2026, 11, 7))).toBe(1)
    expect(weekdayOf(new Date(2026, 11, 13))).toBe(7)
  })

  it('按周分组：这一天没课就是空数组，同一天内按节次排', () => {
    const blocks = [
      block({ id: 'a', weekday: 1, startSlot: 5 }),
      block({ id: 'b', weekday: 1, startSlot: 1 }),
      block({ id: 'c', weekday: 3, startSlot: 2 }),
    ]
    const groups = weekSchedule(blocks, 1)
    expect(groups).toHaveLength(7)
    expect(groups[0].map(item => item.id)).toEqual(['b', 'a'])
    expect(groups[1]).toEqual([])
    expect(groups[2].map(item => item.id)).toEqual(['c'])
  })

  it('不在这周上的课不会出现在分组里', () => {
    const blocks = [block({ id: 'late', weeks: '10-16' })]
    expect(weekSchedule(blocks, 5)[0]).toEqual([])
    expect(weekSchedule(blocks, 12)[0]).toHaveLength(1)
  })

  it('取今天的课', () => {
    const blocks = [block({ id: 'mon', weekday: 1 }), block({ id: 'wed', weekday: 3 })]
    expect(todayBlocks(blocks, 1, new Date(2026, 11, 7)).map(item => item.id)).toEqual(['mon'])
    expect(todayBlocks(blocks, 1, new Date(2026, 11, 9)).map(item => item.id)).toEqual(['wed'])
  })

  it('课程名比对容忍括号和空格', () => {
    expect(courseKey('高等数学（上）')).toBe('高等数学')
    expect(courseKey(' 大学 英语 ')).toBe('大学英语')
  })

  it('课表课程能对上资料库的课程分类', () => {
    const courses = ['高等数学（上）', '大学英语', '普通化学']
    expect(matchCourseName('高等数学', courses)).toBe('高等数学（上）')
    expect(matchCourseName('普通化学实验', courses)).toBe('普通化学')
    expect(matchCourseName('水产养殖学', courses)).toBeNull()
    expect(matchCourseName('', courses)).toBeNull()
  })
})
