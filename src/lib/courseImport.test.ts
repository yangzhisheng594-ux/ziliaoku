import { describe, expect, it } from 'vitest'
import { mergeBlocks, parseIcsBlocks, unfoldIcs } from './courseImport'
import { DEFAULT_TERM, parseWeeks, type CourseBlock } from './timetable'

/** 一段标准的正方脚本导出的 ics（TZID 本地时间 + 每周重复到 UNTIL） */
const ics = [
  'BEGIN:VCALENDAR',
  'VERSION:2.0',
  'PRODID:-//ZhengFang//Course//CN',
  'BEGIN:VEVENT',
  'SUMMARY:水域生态学',
  'LOCATION:三教A403',
  'DTSTART;TZID=Asia/Shanghai:20260907T080000',
  'DTEND;TZID=Asia/Shanghai:20260907T094000',
  'RRULE:FREQ=WEEKLY;INTERVAL=1;BYDAY=MO;UNTIL=20261220T155959Z',
  'DESCRIPTION:教师：王小明\\n周次：1-16周',
  'END:VEVENT',
  'BEGIN:VEVENT',
  'SUMMARY:动物生理学',
  'LOCATION:二教201',
  'DTSTART;TZID=Asia/Shanghai:20260908T100000',
  'DTEND;TZID=Asia/Shanghai:20260908T114000',
  'RRULE:FREQ=WEEKLY;BYDAY=TU;COUNT=8',
  'END:VEVENT',
  'END:VCALENDAR',
].join('\r\n')

describe('课表导入：ics', () => {
  it('折行会接回去', () => {
    const lines = unfoldIcs('SUMMARY:高等数\r\n 学\r\nDTSTART:20260907T080000')
    expect(lines[0]).toBe('SUMMARY:高等数学')
    expect(lines).toHaveLength(2)
  })

  it('每周一 8:00 的课 → 周一第 1-2 节，周次从学期第一周算到 UNTIL', () => {
    const result = parseIcsBlocks(ics, { startDate: '2026-09-07', totalWeeks: 18 })
    expect(result.events).toBe(2)
    expect(result.skipped).toBe(0)
    const first = result.blocks.find(block => block.name === '水域生态学')
    expect(first).toBeTruthy()
    expect(first?.weekday).toBe(1)
    expect(first?.startSlot).toBe(1)
    expect(first?.endSlot).toBe(2)
    expect(first?.room).toBe('三教A403')
    expect(first?.teacher).toBe('王小明')
    // UNTIL 写在 12-20 15:59Z（本地 12-20 23:59），周一 8:00 的课最后一次落在 12-14，所以是 15 周
    expect(parseWeeks(first?.weeks ?? '')?.size).toBe(15)
  })

  it('UNTIL 只写日期时，最后一天当天的课不会被丢掉', () => {
    const text = [
      'BEGIN:VCALENDAR',
      'BEGIN:VEVENT',
      'SUMMARY:水域生态学',
      'DTSTART:20260907T080000',
      'DTEND:20260907T094000',
      'RRULE:FREQ=WEEKLY;BYDAY=MO;UNTIL=20261214',
      'END:VEVENT',
      'END:VCALENDAR',
    ].join('\n')
    const result = parseIcsBlocks(text, { startDate: '2026-09-07', totalWeeks: 18 })
    const weeks = parseWeeks(result.blocks[0].weeks)
    expect(weeks?.has(15)).toBe(true)
    expect(weeks?.size).toBe(15)
  })

  it('COUNT=8 只排 8 周，周二 10:00 落到第 3-4 节', () => {
    const result = parseIcsBlocks(ics, { startDate: '2026-09-07', totalWeeks: 18 })
    const second = result.blocks.find(block => block.name === '动物生理学')
    expect(second?.weekday).toBe(2)
    expect(second?.startSlot).toBe(3)
    expect(second?.endSlot).toBe(4)
    expect(parseWeeks(second?.weeks ?? '')?.size).toBe(8)
  })

  it('学期开始日空着时，用最早一节课那周的周一补上', () => {
    const result = parseIcsBlocks(ics, DEFAULT_TERM)
    expect(result.termStart).toBe('2026-09-07')
  })

  it('同课同星期同节次的两个事件合并周次', () => {
    const split = [
      'BEGIN:VCALENDAR',
      'BEGIN:VEVENT',
      'SUMMARY:鱼类学实验',
      'DTSTART:20260909T143000',
      'DTEND:20260909T160000',
      'RRULE:FREQ=WEEKLY;BYDAY=WE;UNTIL=20261020T000000',
      'END:VEVENT',
      'BEGIN:VEVENT',
      'SUMMARY:鱼类学实验',
      'DTSTART:20261103T143000',
      'DTEND:20261103T160000',
      'RRULE:FREQ=WEEKLY;BYDAY=WE;COUNT=4',
      'END:VEVENT',
      'END:VCALENDAR',
    ].join('\n')
    const result = parseIcsBlocks(split, { startDate: '2026-09-07', totalWeeks: 18 })
    expect(result.blocks).toHaveLength(1)
    const weeks = parseWeeks(result.blocks[0].weeks)
    expect(weeks?.has(1)).toBe(true)
    expect(weeks?.has(9)).toBe(true)
  })

  it('全天日程（节假日）不当成课程塞进第 1-2 节', () => {
    const holiday = [
      'BEGIN:VCALENDAR',
      'BEGIN:VEVENT',
      'SUMMARY:国庆节',
      'DTSTART;VALUE=DATE:20261001',
      'DTEND;VALUE=DATE:20261002',
      'END:VEVENT',
      'END:VCALENDAR',
    ].join('\n')
    const result = parseIcsBlocks(holiday, { startDate: '2026-08-31', totalWeeks: 18 })
    expect(result.blocks).toHaveLength(0)
    expect(result.skipped).toBe(1)
    expect(result.warnings.join()).toContain('全天日程')
  })

  it('没有开始时间的日程跳过并给提示', () => {
    const bad = ['BEGIN:VCALENDAR', 'BEGIN:VEVENT', 'SUMMARY:全校大会', 'END:VEVENT', 'END:VCALENDAR'].join('\n')
    const result = parseIcsBlocks(bad, DEFAULT_TERM)
    expect(result.blocks).toHaveLength(0)
    expect(result.skipped).toBe(1)
    expect(result.warnings.join()).toContain('全校大会')
  })

  it('空文件不会崩，只报一条提示', () => {
    const result = parseIcsBlocks('', DEFAULT_TERM)
    expect(result.blocks).toHaveLength(0)
    expect(result.warnings).toHaveLength(1)
  })
})

describe('导入后合并', () => {
  it('同名同星期同节次替换周次，别的保留', () => {
    const existing: CourseBlock[] = [
      { id: 'a', name: '水域生态学', teacher: '', weekday: 1, startSlot: 1, endSlot: 2, room: '', weeks: '1-8' },
      { id: 'b', name: '游泳D', teacher: '', weekday: 6, startSlot: 5, endSlot: 6, room: '', weeks: '' },
    ]
    const incoming: CourseBlock[] = [
      { id: 'c', name: '水域生态学', teacher: '王小明', weekday: 1, startSlot: 1, endSlot: 2, room: '三教A403', weeks: '1-16' },
    ]
    const merged = mergeBlocks(existing, incoming)
    expect(merged).toHaveLength(2)
    expect(merged.find(block => block.name === '水域生态学')?.weeks).toBe('1-16')
    expect(merged.find(block => block.name === '水域生态学')?.id).toBe('c')
    expect(merged.find(block => block.name === '游泳D')?.id).toBe('b')
    expect(merged[0].weekday).toBeLessThanOrEqual(merged[1].weekday)
  })

  it('ics 自带学期起点时按它算周次（第一周没课也不会错一周）', () => {
    // 第一周是入学教育周，最早一节课在 09-07（第 2 周）
    const text = [
      'BEGIN:VCALENDAR',
      'VERSION:2.0',
      'X-ZLK-TERM-START:20260831',
      'BEGIN:VEVENT',
      'SUMMARY:水域生态学',
      'DTSTART;TZID=Asia/Shanghai:20260907T080000',
      'DTEND;TZID=Asia/Shanghai:20260907T094000',
      'END:VEVENT',
      'END:VCALENDAR',
    ].join('\r\n')
    const outcome = parseIcsBlocks(text, { startDate: '', totalWeeks: 19 })
    expect(outcome.termStart).toBe('2026-08-31')
    expect(outcome.blocks[0].weeks).toBe('2')
    expect(outcome.blocks[0].weekday).toBe(1)
    expect(outcome.blocks[0].startSlot).toBe(1)
  })
})
