import { beforeEach, describe, expect, it, vi } from 'vitest'
import {
  DEFAULT_TERM, courseKey, loadBlocks, loadTerm, matchCourseName, parseWeeks, runsInWeek,
  saveBlocks, saveTerm, weekOf, weekSchedule, type CourseBlock,
} from './timetable'

/**
 * 课表的「可交互表」。
 *
 * 这里用的是真的 loadBlocks / saveBlocks，只把 localStorage 换成内存版——
 * 所以它测的是「我加了一门课，关掉 App 再打开还在不在」这种真事，不是假流程。
 */

const store = new Map<string, string>()

beforeEach(() => {
  store.clear()
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => store.get(key) ?? null,
    setItem: (key: string, value: string) => void store.set(key, value),
    removeItem: (key: string) => void store.delete(key),
  })
})

const make = (patch: Partial<CourseBlock>): CourseBlock => ({
  id: 'c1', name: '水产养殖学', teacher: '李老师', weekday: 3, startSlot: 1, endSlot: 2, room: '水产楼 201', weeks: '1-16',
  ...patch,
})

describe('课表：用户动作表', () => {
  it('加一门课 → 存下来 → 重开 App 还在', () => {
    saveBlocks([make({})])
    const reloaded = loadBlocks()
    expect(reloaded).toHaveLength(1)
    expect(reloaded[0].name).toBe('水产养殖学')
  })

  it('删一门课 → 存下来 → 重开 App 就没了', () => {
    saveBlocks([make({}), make({ id: 'c2', name: '普通化学', weekday: 5 })])
    saveBlocks(loadBlocks().filter(block => block.id !== 'c2'))
    expect(loadBlocks().map(block => block.name)).toEqual(['水产养殖学'])
  })

  it('设了学期开始日 → 算得出今天第几周', () => {
    saveTerm({ startDate: '2026-09-07', totalWeeks: 18 })
    const term = loadTerm()
    expect(weekOf(term, new Date(2026, 8, 7))).toBe(1)
    expect(weekOf(term, new Date(2026, 8, 21))).toBe(3)
  })

  it('没设学期开始日 → 不算错，只是显示不出来', () => {
    expect(loadTerm()).toEqual(DEFAULT_TERM)
    expect(weekOf(DEFAULT_TERM, new Date())).toBe(0)
  })

  it('学期设置没被写坏：非法周数回落 18 周', () => {
    saveTerm({ startDate: '2026-09-07', totalWeeks: 0 })
    expect(loadTerm().totalWeeks).toBe(18)
  })

  it('存进去的东西被写坏了，读的时候会自己过滤掉，而不是整页崩', () => {
    store.set('ziliaoku-timetable-blocks', JSON.stringify([{ name: 123 }, make({}), null]))
    expect(loadBlocks()).toHaveLength(1)
    store.set('ziliaoku-timetable-blocks', '不是 JSON')
    expect(loadBlocks()).toEqual([])
  })
})

describe('课表：真实数据长什么样', () => {
  it('华农常见的周次写法都认：1-16 / 1-8,10-16 / 单周 / 空着=每周', () => {
    expect(parseWeeks('1-16')?.size).toBe(16)
    expect(parseWeeks('1-8,10-16')?.has(9)).toBe(false)
    expect(parseWeeks('3')?.has(3)).toBe(true)
    expect(parseWeeks('')?.size ?? 0).toBe(0)
  })

  it('一门 1-16 周的课，第 17 周就不该出现在课表上', () => {
    const block = make({ weeks: '1-16' })
    expect(runsInWeek(block, 16)).toBe(true)
    expect(runsInWeek(block, 17)).toBe(false)
  })

  it('一周里排满三天课，分组后每天各归各位，同一天按节次排', () => {
    const blocks = [
      make({ id: 'a', weekday: 3, startSlot: 5 }),
      make({ id: 'b', weekday: 3, startSlot: 1 }),
      make({ id: 'c', weekday: 1, startSlot: 3 }),
    ]
    const groups = weekSchedule(blocks, 1)
    expect(groups[0].map(item => item.id)).toEqual(['c'])
    expect(groups[2].map(item => item.id)).toEqual(['b', 'a'])
    expect(groups[1]).toEqual([])
  })

  it('课表里的「水产养殖学」能对上资料库里存成「水产养殖学（上）」的那批资料', () => {
    const courses = ['水产养殖学（上）', '普通化学', '大学英语']
    expect(matchCourseName('水产养殖学', courses)).toBe('水产养殖学（上）')
    expect(courseKey('水产养殖学（上）')).toBe('水产养殖学')
  })

  it('对不上就是没有，不硬凑——课表不会把资料张冠李戴', () => {
    expect(matchCourseName('马克思主义基本原理', ['水产养殖学', '普通化学'])).toBeNull()
  })
})
