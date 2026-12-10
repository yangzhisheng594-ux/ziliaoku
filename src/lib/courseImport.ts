/**
 * 课表导入：把 .ics 日历文件变成 App 里的课程块。
 *
 * 为什么只认 ics：正方教务自己不带 ics 导出，但社区脚本（油猴「导出课程表」、华农老插件）
 * 都是生成 ics；学校的「输出 PDF」是打印排版，解析表格错一行就整天课错位，不敢碰。
 * ics 里本来就写着「每周一 8:00 到 9:40、重复到 12 月 31 日」，这正好是课表要的东西。
 *
 * 这里不引第三方库：ics 的语法就那么几条（折行、转义、RRULE），自己解比装依赖可控。
 */
import {
  DEFAULT_SLOTS, weekdayOf, weekOf, type CourseBlock, type SlotTime, type Term,
} from './timetable'

export type ImportOutcome = {
  blocks: CourseBlock[]
  /** 从 ics 里推出来的「第一周周一」；推不出来就是 null */
  termStart: string | null
  /** 事件总数 / 认出来的课程块数 */
  events: number
  /** 认不出时间、跳过的事件数 */
  skipped: number
  warnings: string[]
}

const ICS_DAY: Record<string, number> = { MO: 1, TU: 2, WE: 3, TH: 4, FR: 5, SA: 6, SU: 7 }

/** ics 的行可能被折成多行（续行以空格或 tab 开头），先接回来 */
export function unfoldIcs(text: string): string[] {
  const raw = (text || '').replace(/\r\n/g, '\n').replace(/\r/g, '\n').split('\n')
  const lines: string[] = []
  for (const line of raw) {
    if (/^[ \t]/.test(line) && lines.length) {
      lines[lines.length - 1] += line.slice(1)
      continue
    }
    lines.push(line)
  }
  return lines
}

/** ics 的值里 \, \; \n \\ 都是转义，读文本前得还原 */
function unescapeText(value: string): string {
  return value
    .replace(/\\n/gi, ' ')
    .replace(/\\,/g, ',')
    .replace(/\\;/g, ';')
    .replace(/\\\\/g, '\\')
    .trim()
}

type Prop = { name: string; params: Record<string, string>; value: string }

function parseProp(line: string): Prop | null {
  const colon = splitAtColon(line)
  if (colon < 0) return null
  const head = line.slice(0, colon)
  const value = line.slice(colon + 1)
  const parts = head.split(';')
  const name = (parts.shift() ?? '').toUpperCase()
  const params: Record<string, string> = {}
  for (const part of parts) {
    const eq = part.indexOf('=')
    if (eq < 0) continue
    params[part.slice(0, eq).toUpperCase()] = part.slice(eq + 1).replace(/^"|"$/g, '')
  }
  return { name, params, value }
}

/** 冒号不能拿 split(':') 找：DESCRIPTION 里也可能有冒号，但属性名和参数里不会有 */
function splitAtColon(line: string): number {
  let quoted = false
  for (let index = 0; index < line.length; index += 1) {
    const char = line[index]
    if (char === '"') quoted = !quoted
    if (char === ':' && !quoted) return index
  }
  return -1
}

/** 20260901T080000Z / 20260901T080000 / 20260901 */
type Stamp = { date: Date; hasTime: boolean; utc: boolean }

function parseStamp(value: string, params: Record<string, string>): Stamp | null {
  const text = (value || '').trim()
  const match = /^(\d{4})(\d{2})(\d{2})(?:T(\d{2})(\d{2})(\d{2})(Z)?)?$/.exec(text)
  if (!match) return null
  const [, y, m, d, hh, mm, ss, z] = match
  const hasTime = Boolean(hh)
  // 带 Z 的是真 UTC：必须按 UTC 造日期，否则和本地时刻比大小会差几个小时，
  // 跨周的课就会少一个月（2026-12-08 就踩过：UNTIL 当本地时间读，16 周变 15 周）
  const date = z
    ? new Date(Date.UTC(Number(y), Number(m) - 1, Number(d), Number(hh || 0), Number(mm || 0), Number(ss || 0)))
    : hasTime
      ? new Date(Number(y), Number(m) - 1, Number(d), Number(hh), Number(mm), Number(ss || 0))
      : new Date(Number(y), Number(m) - 1, Number(d))
  if (Number.isNaN(date.getTime())) return null
  const utc = Boolean(z) || /UTC|GMT|Z/i.test(params.TZID || '')
  return { date, hasTime, utc }
}

type Rule = { freq: string; interval: number; byDay: number[]; until: Date | null; count: number }

function parseRule(value: string): Rule | null {
  const rule: Rule = { freq: 'WEEKLY', interval: 1, byDay: [], until: null, count: 0 }
  for (const part of value.split(';')) {
    const [key, raw] = part.split('=')
    if (!key || raw === undefined) continue
    const name = key.toUpperCase()
    if (name === 'FREQ') rule.freq = raw.toUpperCase()
    if (name === 'INTERVAL') rule.interval = Math.max(1, Number(raw) || 1)
    if (name === 'BYDAY') {
      rule.byDay = raw.split(',')
        .map(item => ICS_DAY[item.trim().toUpperCase().slice(-2)])
        .filter((day): day is number => Boolean(day))
    }
    if (name === 'UNTIL') {
      const stamp = parseStamp(raw, {})
      if (!stamp) { rule.until = null; continue }
      // UNTIL 只写日期（20261214）时表示「这一整天都算」，不是当天 00:00 截止。
      // 按 00:00 比会把当天的课当成超界，最后一整周的课被悄悄丢掉。
      rule.until = stamp.hasTime
        ? stamp.date
        : new Date(stamp.date.getFullYear(), stamp.date.getMonth(), stamp.date.getDate(), 23, 59, 59, 999)
    }
    if (name === 'COUNT') rule.count = Math.max(0, Number(raw) || 0)
  }
  return rule
}

function hhmm(date: Date): string {
  return `${String(date.getHours()).padStart(2, '0')}:${String(date.getMinutes()).padStart(2, '0')}`
}

/** 时刻 → 第几节：找开始时间最接近的那一节（差 35 分钟以内算命中；上下课时间各校会差半小时） */
function slotFromTime(time: string, slots: SlotTime[]): number | null {
  const minutes = toMinutes(time)
  let best: { slot: number; diff: number } | null = null
  for (const item of slots) {
    const diff = Math.abs(toMinutes(item.start) - minutes)
    if (!best || diff < best.diff) best = { slot: item.slot, diff }
  }
  return best && best.diff <= 35 ? best.slot : null
}

function endSlotFromTime(time: string, slots: SlotTime[]): number | null {
  const minutes = toMinutes(time)
  let best: number | null = null
  for (const item of slots) {
    if (toMinutes(item.start) < minutes + 5) best = item.slot
  }
  return best
}

function toMinutes(time: string): number {
  const [h, m] = time.split(':').map(Number)
  return (Number.isFinite(h) ? h : 0) * 60 + (Number.isFinite(m) ? m : 0)
}

/** 周次集合 → "1-16" 这种紧凑写法 */
function compressWeeks(weeks: Set<number>): string {
  const sorted = [...weeks].sort((a, b) => a - b)
  if (!sorted.length) return ''
  const parts: string[] = []
  let start = sorted[0]
  let prev = sorted[0]
  for (const week of sorted.slice(1)) {
    if (week === prev + 1) { prev = week; continue }
    parts.push(start === prev ? `${start}` : `${start}-${prev}`)
    start = week
    prev = week
  }
  parts.push(start === prev ? `${start}` : `${start}-${prev}`)
  return parts.join(',')
}

function mondayOf(date: Date): Date {
  const copy = new Date(date.getFullYear(), date.getMonth(), date.getDate())
  const weekday = weekdayOf(copy)
  copy.setDate(copy.getDate() - (weekday - 1))
  return copy
}

function ymd(date: Date): string {
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`
}

/**
 * 解析 ics 文本。
 * term 传进来是为了算周次：学期开始日为空时，用最早一节课所在那周的周一当第一周。
 */
export function parseIcsBlocks(text: string, term: Term, slots: SlotTime[] = DEFAULT_SLOTS): ImportOutcome {
  const lines = unfoldIcs(text)
  const warnings: string[] = []
  // 有些学期第一周不上课（入学教育周），最早那节课已经是第二周，
  // 光靠"最早一节课"倒推就会把整张表算早一周。所以允许 ics 自带学期起点。
  const hintLine = lines.find(item => /^X-ZLK-TERM-START[:;]/i.test(item.trim()))
  const hintStart = hintLine ? parseStamp(hintLine.slice(hintLine.indexOf(':') + 1), {})?.date ?? null : null
  const drafts: { name: string; teacher: string; room: string; weekday: number; startSlot: number; endSlot: number; weeks: Set<number>; firstDate: Date }[] = []
  const excluded = new Map<string, Set<string>>() // `${name}|${weekday}` → "yyyy-mm-dd"

  let events = 0
  let skipped = 0
  let inside = false
  let current: { summary: string; teacher: string; room: string; start: Stamp | null; end: Stamp | null; rule: Rule | null; exdates: string[] } | null = null

  const flush = () => {
    if (!current) return
    events += 1
    const { summary, start, end, rule } = current
    if (!summary) { skipped += 1; current = null; return }
    if (!start) { skipped += 1; warnings.push(`${summary}：没有开始时间，跳过`); current = null; return }
    // 全天日程（节假日、校历事件）不是课：没有具体上课时间，硬塞进第 1-2 节会变成假课
    if (!start.hasTime) { skipped += 1; warnings.push(`${summary}：全天日程不是课程，跳过`); current = null; return }

    const days = rule?.byDay.length ? rule.byDay : [weekdayOf(start.date)]
    const startTime = start.hasTime ? hhmm(start.date) : ''
    const startSlot = startTime ? slotFromTime(startTime, slots) : 1
    const endSlot = (end?.hasTime ? endSlotFromTime(hhmm(end.date), slots) : null) ?? (startSlot ? startSlot + 1 : 2)
    if (startSlot === null) {
      skipped += 1
      warnings.push(`${summary}：开始时间 ${startTime} 对不上任何节次，跳过`)
      current = null
      return
    }

    const termMonday = parseYmd(term.startDate) ?? hintStart
    for (const weekday of days) {
      // 这一天的第一次课：从 start 往后的第一个该星期几
      const first = new Date(start.date.getFullYear(), start.date.getMonth(), start.date.getDate())
      first.setDate(first.getDate() + ((weekday - weekdayOf(first) + 7) % 7))
      const baseMonday = termMonday ?? mondayOf(first)
      const weeks = new Set<number>()
      const step = rule?.freq === 'WEEKLY' ? Math.max(1, rule.interval) : 0
      const count = rule?.count ?? 0
      if (!rule || step === 0) {
        const week = weekOf({ startDate: ymd(baseMonday), totalWeeks: term.totalWeeks }, first)
        if (week > 0) weeks.add(week)
      } else {
        let seen = 0
        for (let index = 0; index < 400; index += 1) {
          const occurrence = new Date(first)
          occurrence.setDate(occurrence.getDate() + index * 7 * step)
          if (rule.until && occurrence > rule.until) break
          if (count && seen >= count) break
          const key = `${summary}|${weekday}`
          const skip = excluded.get(key)
          seen += 1
          if (skip?.has(ymd(occurrence))) continue
          const week = weekOf({ startDate: ymd(baseMonday), totalWeeks: term.totalWeeks }, occurrence)
          if (week > 0) weeks.add(week)
        }
      }
      if (!weeks.size) continue
      drafts.push({
        name: summary, teacher: current.teacher, room: current.room,
        weekday, startSlot, endSlot, weeks, firstDate: first,
      })
    }
    current = null
  }

  for (const line of lines) {
    const upper = line.toUpperCase()
    if (upper === 'BEGIN:VEVENT') {
      inside = true
      current = { summary: '', teacher: '', room: '', start: null, end: null, rule: null, exdates: [] }
      continue
    }
    if (upper === 'END:VEVENT') { inside = false; flush(); continue }
    if (!inside || !current) continue
    const prop = parseProp(line)
    if (!prop) continue
    if (prop.name === 'SUMMARY') current.summary = unescapeText(prop.value)
    else if (prop.name === 'LOCATION') current.room = unescapeText(prop.value)
    else if (prop.name === 'DESCRIPTION') {
      const description = unescapeText(prop.value)
      const teacher = description.match(/教师[：:]\s*([^\s,，;；]+)/)?.[1] ?? ''
      if (teacher) current.teacher = teacher
    } else if (prop.name === 'DTSTART') current.start = parseStamp(prop.value, prop.params)
    else if (prop.name === 'DTEND') current.end = parseStamp(prop.value, prop.params)
    else if (prop.name === 'RRULE') current.rule = parseRule(prop.value)
    else if (prop.name === 'EXDATE') {
      for (const part of prop.value.split(',')) {
        const stamp = parseStamp(part, prop.params)
        if (stamp) current.exdates.push(ymd(stamp.date))
      }
    }
  }

  // EXDATE 要在知道课程名之后才能归到具体课程上，所以第二轮再记
  for (const line of lines) {
    const upper = line.toUpperCase()
    if (upper === 'BEGIN:VEVENT') { inside = true; current = { summary: '', teacher: '', room: '', start: null, end: null, rule: null, exdates: [] }; continue }
    if (upper === 'END:VEVENT') { inside = false; continue }
    if (!inside || !current) continue
    const prop = parseProp(line)
    if (!prop) continue
    if (prop.name === 'SUMMARY') current.summary = unescapeText(prop.value)
    else if (prop.name === 'EXDATE' && current.summary && current.start) {
      const weekday = weekdayOf(current.start.date)
      const key = `${current.summary}|${weekday}`
      const set = excluded.get(key) ?? new Set<string>()
      for (const part of prop.value.split(',')) {
        const stamp = parseStamp(part, prop.params)
        if (stamp) set.add(ymd(stamp.date))
      }
      excluded.set(key, set)
    }
  }

  // 同名同星期同节次合并（一门课分两段周次时会各占一个事件）
  const merged = new Map<string, { block: { name: string; teacher: string; room: string; weekday: number; startSlot: number; endSlot: number }; weeks: Set<number> }>()
  for (const draft of drafts) {
    const key = `${draft.name}|${draft.weekday}|${draft.startSlot}|${draft.endSlot}`
    const hit = merged.get(key)
    if (hit) { for (const week of draft.weeks) hit.weeks.add(week); continue }
    merged.set(key, {
      block: { name: draft.name, teacher: draft.teacher, room: draft.room, weekday: draft.weekday, startSlot: draft.startSlot, endSlot: draft.endSlot },
      weeks: new Set(draft.weeks),
    })
  }

  const blocks: CourseBlock[] = [...merged.values()].map((item, index) => ({
    id: `ics-${Date.now().toString(36)}-${index}`,
    name: item.block.name,
    teacher: item.block.teacher,
    room: item.block.room,
    weekday: item.block.weekday,
    startSlot: item.block.startSlot,
    endSlot: item.block.endSlot,
    weeks: compressWeeks(item.weeks),
  }))

  const earliest = drafts.map(item => item.firstDate.getTime()).sort((a, b) => a - b)[0]
  const termStart = term.startDate
    ? null
    : hintStart
      ? ymd(hintStart)
      : (earliest ? ymd(mondayOf(new Date(earliest))) : null)
  if (!blocks.length) warnings.push('一个课程块都没认出来：确认文件是课表 ics，不是别的日历')

  return { blocks, termStart, events, skipped, warnings }
}

function parseYmd(value: string): Date | null {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec((value || '').trim())
  if (!match) return null
  return new Date(Number(match[1]), Number(match[2]) - 1, Number(match[3]))
}

/** 导入的课怎么并进现有课表：同名同星期同节次就替换（周次更新），其余追加 */
export function mergeBlocks(existing: CourseBlock[], incoming: CourseBlock[]): CourseBlock[] {
  const key = (block: CourseBlock) => `${block.name}|${block.weekday}|${block.startSlot}|${block.endSlot}`
  const map = new Map<string, CourseBlock>()
  for (const block of existing) map.set(key(block), block)
  for (const block of incoming) map.set(key(block), block)
  return [...map.values()].sort((a, b) => a.weekday - b.weekday || a.startSlot - b.startSlot)
}
