/**
 * 间隔重复（SM-2 变体）。
 *
 * 为什么不用「错几次就考前再看」：错题的正确复习时机不是「你想起它的时候」，
 * 是「你快忘的时候」。这个时间点每个人不同、每道题也不同，只能按做题表现推。
 *
 * 三档评分（对应界面上三个按钮）：
 *   again = 忘了（重新从 1 天开始）
 *   good  = 一般（间隔正常增长）
 *   easy  = 会了（间隔增长更快，并抬高难度系数）
 *
 * 所有函数都是纯的：输入上一次调度 + 这次评分，输出下一次调度。
 * 不读时间、不写存储，所以可以拿属性测试钉死。
 */

export type Grade = 'again' | 'good' | 'easy'

export type Schedule = {
  /** 已连续答对的次数；答错归零 */
  reps: number
  /** 当前间隔（天）。0 表示还没排过（今天就要复习） */
  intervalDays: number
  /** 难度系数，越小说明这题对你越难。下限 1.3 */
  ease: number
  /** 下次该复习的时间戳（毫秒）。0 表示立即可复习 */
  dueAt: number
  /** 错过的次数（用于排序：错得多的先复习） */
  lapses: number
}

export const MIN_EASE = 1.3
export const DEFAULT_EASE = 2.5
/** 一「天」按这个毫秒数算。用固定值而不是本地零点，避免跨时区/夏令时跳变。 */
export const DAY_MS = 24 * 60 * 60 * 1000

export const EMPTY_SCHEDULE: Schedule = {
  reps: 0,
  intervalDays: 0,
  ease: DEFAULT_EASE,
  dueAt: 0,
  lapses: 0,
}

/** 评分换算成 SM-2 的质量分（0–5） */
export const QUALITY: Record<Grade, number> = { again: 2, good: 4, easy: 5 }

export function clampEase(ease: number): number {
  if (!Number.isFinite(ease)) return DEFAULT_EASE
  return Math.max(MIN_EASE, Math.min(3.2, ease))
}

/**
 * 下一次调度。
 * @param previous 上一次调度（新题传 EMPTY_SCHEDULE）
 * @param grade 这次的自我评分
 * @param now 当前时间戳（毫秒）。显式传入，测试才能确定性复现
 */
export function nextSchedule(previous: Schedule, grade: Grade, now: number): Schedule {
  const base = previous ?? EMPTY_SCHEDULE
  const q = QUALITY[grade] ?? 4

  // 难度系数：SM-2 原式，q 低于 3 时会被显著拉低
  const delta = 0.1 - (5 - q) * (0.08 + (5 - q) * 0.02)
  const ease = clampEase(base.ease + delta)

  if (grade === 'again') {
    // 答错：回到起点，明天再来。间隔一定 ≥1 天，不搞「立刻重考」——
    // 立刻重考只会记住这两分钟的短期记忆，不是真会。
    return {
      reps: 0,
      intervalDays: 1,
      ease,
      dueAt: now + DAY_MS,
      lapses: (base.lapses || 0) + 1,
    }
  }

  const reps = (base.reps || 0) + 1
  let intervalDays: number
  if (reps === 1) intervalDays = 1
  else if (reps === 2) intervalDays = 6
  else intervalDays = Math.round(Math.max(base.intervalDays, 1) * ease)

  // 会了：额外乘一个 1.3 的加成，但不超过 180 天（再长就失去复习意义）
  if (grade === 'easy') intervalDays = Math.round(intervalDays * 1.3)

  intervalDays = Math.max(1, Math.min(180, intervalDays))

  return {
    reps,
    intervalDays,
    ease,
    dueAt: now + intervalDays * DAY_MS,
    lapses: base.lapses || 0,
  }
}

/** 只要带 dueAt 就够判到期了；落库的记录是扁平的，不是嵌套一个 schedule */
export type DueFields = { dueAt?: number; lapses?: number; reps?: number; intervalDays?: number; ease?: number }

/** 这道题现在该不该复习：dueAt 已过，或是没排过的新题 */
export function isDue(record: DueFields | undefined, now: number): boolean {
  if (!record) return true
  if (!record.dueAt) return true
  return record.dueAt <= now
}

/** 排序权重：错得越多越靠前，其次到期越久越靠前 */
export function dueScore(record: DueFields | undefined, now: number): number {
  if (!record) return Number.MAX_SAFE_INTEGER
  const overdue = record.dueAt ? now - record.dueAt : Number.MAX_SAFE_INTEGER
  return overdue + (record.lapses || 0) * 3 * DAY_MS
}

/** 今天到期的题数（给「我的」页和复习页显示） */
export function countDue(items: DueFields[], now: number): number {
  let total = 0
  for (const item of items) if (isDue(item, now)) total += 1
  return total
}

/** 交卷时手上那条记录长什么样（只需要排期用得上的字段） */
export type ReviewLike = {
  wrongCount?: number
  favorite?: number
  reps?: number
  intervalDays?: number
  ease?: number
  dueAt?: number
  lapses?: number
} | null | undefined

/**
 * 交完卷，这道题要不要排期？返回 null 表示不排。
 *
 * 规则只有一条：**答错的一定排，答对的不进新队列。**
 * 反过来说，如果这道题本来就在队列里（有 wrongCount / favorite / dueAt），
 * 那答对了也要重排——它是来「续期」的，不是来「入队」的。
 *
 * 不这么卡的话，一套卷子 30 题全答对，30 道全进明天的队列，第二天直接爆仓。
 */
export function scheduleAfterAttempt(current: ReviewLike, wrong: boolean, now: number): Schedule | null {
  const inQueue = Boolean(current?.dueAt) || Boolean(current?.wrongCount) || Boolean(current?.favorite)
  if (!wrong && !inQueue) return null
  const base: Schedule = current?.dueAt ? { ...EMPTY_SCHEDULE, ...current } : EMPTY_SCHEDULE
  return nextSchedule(base, wrong ? 'again' : 'good', now)
}
