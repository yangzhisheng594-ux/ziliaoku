/**
 * 课表（1.0 骨架）。
 *
 * 这一版不接学校教务系统：真实课表来源每个学校都不一样，硬啃接口的性价比太低。
 * 先把「数据结构 + 周次推算 + 按天展示 + 课程↔资料对应」这层做扎实，
 * 以后不管是导 ics、还是对接教务，都只是往里面灌数据，页面不用重写。
 *
 * 全部存 localStorage：课表很小，几十条，用不着上 IndexedDB。
 */

export type CourseBlock = {
  id: string
  name: string
  teacher: string
  /** 1=周一 … 7=周日 */
  weekday: number
  /** 第几节开始（1 起） */
  startSlot: number
  /** 第几节结束（含） */
  endSlot: number
  room: string
  /** 周次范围，如 "1-16"、"1-8,10-16"；空字符串表示每周都上 */
  weeks: string
}

export type Term = {
  /** 第一周周一，格式 YYYY-MM-DD */
  startDate: string
  /** 一共几周 */
  totalWeeks: number
}

export type SlotTime = { slot: number; start: string; end: string }

/** 默认节次时间。不同学校不同，后面在设置里能改，这里给一份最常见的。 */
export const DEFAULT_SLOTS: SlotTime[] = [
  { slot: 1, start: '08:00', end: '08:45' },
  { slot: 2, start: '08:55', end: '09:40' },
  { slot: 3, start: '10:00', end: '10:45' },
  { slot: 4, start: '10:55', end: '11:40' },
  { slot: 5, start: '14:30', end: '15:15' },
  { slot: 6, start: '15:25', end: '16:10' },
  { slot: 7, start: '16:30', end: '17:15' },
  { slot: 8, start: '17:25', end: '18:10' },
  { slot: 9, start: '19:00', end: '19:45' },
  { slot: 10, start: '19:50', end: '20:35' },
  { slot: 11, start: '20:40', end: '21:25' },
  { slot: 12, start: '21:30', end: '22:15' },
]

export const WEEKDAY_LABELS = ['一', '二', '三', '四', '五', '六', '日']

const KEY_BLOCKS = 'ziliaoku-timetable-blocks'
const KEY_TERM = 'ziliaoku-timetable-term'

export const DEFAULT_TERM: Term = { startDate: '', totalWeeks: 18 }

/** 把用户手写的周次收拾成解析器认的写法。
 *  学校页面常写成「第 3 周」「3周,10周,15周」，直接 Number() 会全变 NaN，
 *  整门课就被当成「每周都上」——这是最隐蔽的一种课表错位。 */
function normalizeWeekChunk(raw: string): string {
  return raw
    .trim()
    .replace(/[０-９]/g, char => String(char.charCodeAt(0) - 0xFF10))
    .replace(/^第\s*/, '')
    .replace(/\s*(?:周次|周)\s*$/, '')
    .replace(/[—–−]/g, '-')
    .replace(/\s+/g, '')
}

/** 把 "1-16" 或 "1-8,10-16" 展开成周次集合；空串表示每周 */
export function parseWeeks(spec: string): Set<number> | null {
  const text = (spec || '').trim()
  if (!text) return null
  const weeks = new Set<number>()
  for (const part of text.split(/[,，、;；]/)) {
    const chunk = normalizeWeekChunk(part)
    if (!chunk) continue
    const range = chunk.match(/^(\d+)[-~到](\d+)$/)
    if (range) {
      const from = Number(range[1])
      const to = Number(range[2])
      if (!Number.isFinite(from) || !Number.isFinite(to)) continue
      for (let week = Math.min(from, to); week <= Math.max(from, to); week += 1) weeks.add(week)
      continue
    }
    const single = Number(chunk)
    if (Number.isFinite(single) && single > 0) weeks.add(single)
  }
  return weeks.size ? weeks : null
}

/** 这门课在第 week 周上不上 */
export function runsInWeek(block: CourseBlock, week: number): boolean {
  const weeks = parseWeeks(block.weeks)
  if (!weeks) return true
  return weeks.has(week)
}

/** 给定「第一周周一」和某个时间，算出是第几周（1 起）。算不出来返回 0 */
export function weekOf(term: Term, now: Date): number {
  const start = parseDate(term.startDate)
  if (!start) return 0
  const days = Math.floor((startOfDay(now).getTime() - start.getTime()) / 86_400_000)
  if (days < 0) return 0
  return Math.floor(days / 7) + 1
}

function parseDate(text: string): Date | null {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec((text || '').trim())
  if (!match) return null
  const date = new Date(Number(match[1]), Number(match[2]) - 1, Number(match[3]))
  return Number.isNaN(date.getTime()) ? null : startOfDay(date)
}

function startOfDay(date: Date): Date {
  return new Date(date.getFullYear(), date.getMonth(), date.getDate())
}

/** 周一是 1，周日是 7（JS 的 getDay() 里周日是 0，这里转一下省得到处打补丁） */
export function weekdayOf(date: Date): number {
  const day = date.getDay()
  return day === 0 ? 7 : day
}

/** 某节课的起止时刻文本；找不到节次就返回空 */
export function slotTime(slot: number, slots: SlotTime[] = DEFAULT_SLOTS): SlotTime | undefined {
  return slots.find(item => item.slot === slot)
}

/** 一周里按天分组，只保留这一周真正要上的课 */
export function weekSchedule(blocks: CourseBlock[], week: number): CourseBlock[][] {
  const groups: CourseBlock[][] = [[], [], [], [], [], [], []]
  for (const block of blocks) {
    if (!runsInWeek(block, week)) continue
    if (block.weekday < 1 || block.weekday > 7) continue
    groups[block.weekday - 1].push(block)
  }
  for (const group of groups) group.sort((a, b) => a.startSlot - b.startSlot)
  return groups
}

/** 今天还剩几节课没上完（用于首页提示） */
export function todayBlocks(blocks: CourseBlock[], week: number, now: Date): CourseBlock[] {
  const today = weekdayOf(now)
  return weekSchedule(blocks, week)[today - 1] ?? []
}

export function loadBlocks(): CourseBlock[] {
  try {
    const raw = localStorage.getItem(KEY_BLOCKS)
    if (!raw) return []
    const parsed = JSON.parse(raw) as CourseBlock[]
    return Array.isArray(parsed) ? parsed.filter(isBlock) : []
  } catch { return [] }
}

export function saveBlocks(blocks: CourseBlock[]): boolean {
  try {
    localStorage.setItem(KEY_BLOCKS, JSON.stringify(blocks))
    return true
  } catch {
    // 存不下必须让界面知道，否则用户以为保存成功，刷新后全丢。
    return false
  }
}

export function loadTerm(): Term {
  try {
    const raw = localStorage.getItem(KEY_TERM)
    if (!raw) return DEFAULT_TERM
    const parsed = JSON.parse(raw) as Term
    return {
      startDate: typeof parsed?.startDate === 'string' ? parsed.startDate : '',
      totalWeeks: Number.isFinite(parsed?.totalWeeks) && parsed.totalWeeks > 0 ? parsed.totalWeeks : 18,
    }
  } catch { return DEFAULT_TERM }
}

export function saveTerm(term: Term) {
  try { localStorage.setItem(KEY_TERM, JSON.stringify(term)) } catch { /* 同上 */ }
}

function isBlock(value: unknown): value is CourseBlock {
  const block = value as CourseBlock
  return Boolean(block)
    && typeof block.id === 'string'
    && typeof block.name === 'string'
    && Number.isInteger(block.weekday)
    && Number.isInteger(block.startSlot)
}

/** 课程名比对：忽略空格、括号里的内容（"高等数学（上）" 和 "高等数学" 算同一门） */
export function courseKey(name: string): string {
  return (name || '')
    .replace(/[（(][^）)]*[）)]/g, '')
    .replace(/\s+/g, '')
    .replace(/[·・.|/-]/g, '')
    .toLowerCase()
}

/** 课表里的课 → 资料库里的课程分类，找得到就返回资料里那个原始写法 */
export function matchCourseName(blockName: string, courseNames: string[]): string | null {
  const key = courseKey(blockName)
  if (!key) return null
  const exact = courseNames.find(name => courseKey(name) === key)
  if (exact) return exact
  const contains = courseNames.find(name => courseKey(name).includes(key) || key.includes(courseKey(name)))
  return contains ?? null
}
