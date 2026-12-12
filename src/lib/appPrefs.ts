/**
 * 全局设置项读写（单一来源）。
 *
 * 为什么单独一个文件：设置页只负责界面，键名和默认值都在这里，
 * 阅读器 / 批注层 / 录音页读的是同一套函数，避免「设置页改了、别处不认」。
 * 全部只存本机 localStorage，不联网、不上传。
 */

/** PDF「内容填满」（按非白像素放大居中）。存 'page' 表示关掉。 */
export const FILL_KEY = 'ziliaoku-reader-fill'
/** 录音默认模式：note / meeting / class / device */
export const RECORD_MODE_KEY = 'ziliaoku-record-mode'
/** 橡皮大小：s / m / l */
export const ERASER_KEY = 'ziliaoku-eraser-size'
/** 阅读时长（按天 / 按资料） */
export const READING_SECONDS_KEY = 'reading-seconds'
export const READING_SECONDS_BY_DOC_KEY = 'reading-seconds-by-doc'

export type EraserSize = 's' | 'm' | 'l'
export type RecordModeId = 'note' | 'meeting' | 'class' | 'device'

/** 三档橡皮半径（CSS px）。中档 18 是原来写死的值，手感不变。 */
export const ERASER_RADII: Record<EraserSize, number> = { s: 12, m: 18, l: 26 }

export const ERASER_SIZE_OPTIONS: { id: EraserSize; label: string; hint: string }[] = [
  { id: 's', label: '小', hint: '细笔修正，12' },
  { id: 'm', label: '中', hint: '默认，18' },
  { id: 'l', label: '大', hint: '大面积擦，26' },
]

export const RECORD_MODE_OPTIONS: { id: RecordModeId; label: string }[] = [
  { id: 'note', label: '语音速记' },
  { id: 'meeting', label: '多人会议' },
  { id: 'class', label: '课堂录音' },
  { id: 'device', label: '手机内录' },
]

function read(key: string): string | null {
  try { return localStorage.getItem(key) } catch { return null }
}

function write(key: string, value: string) {
  try { localStorage.setItem(key, value) } catch { /* 隐私模式忽略 */ }
}

/** 默认开启填满内容：和老版本 `!== 'page'` 的判定保持一致，老用户不会被改设置。 */
export function fillsContent(): boolean {
  return read(FILL_KEY) !== 'page'
}

export function setFillsContent(on: boolean) {
  write(FILL_KEY, on ? 'fit' : 'page')
}

export function eraserSize(): EraserSize {
  const saved = read(ERASER_KEY)
  return saved === 's' || saved === 'l' ? saved : 'm'
}

export function setEraserSize(size: EraserSize) {
  write(ERASER_KEY, size)
}

/** 橡皮实际半径。非法值一律回落到中档。 */
export function eraserRadius(size: EraserSize = eraserSize()): number {
  return ERASER_RADII[size] ?? ERASER_RADII.m
}

export function recordMode(): RecordModeId {
  const saved = read(RECORD_MODE_KEY)
  return RECORD_MODE_OPTIONS.some(option => option.id === saved) ? (saved as RecordModeId) : 'class'
}

export function setRecordMode(id: RecordModeId) {
  write(RECORD_MODE_KEY, id)
}

function parseSeconds(raw: string | null): Record<string, number> {
  if (!raw) return {}
  try {
    const parsed: unknown = JSON.parse(raw)
    if (!parsed || typeof parsed !== 'object') return {}
    const out: Record<string, number> = {}
    for (const [key, value] of Object.entries(parsed as Record<string, unknown>)) {
      if (typeof value === 'number' && Number.isFinite(value) && value > 0) out[key] = value
    }
    return out
  } catch {
    return {}
  }
}

/** 本机累计阅读秒数（两张表加起来，只认正数，脏数据不会算出 NaN）。 */
export function totalReadingSeconds(): number {
  const sum = (table: Record<string, number>) => Object.values(table).reduce((left, right) => left + right, 0)
  return Math.round(sum(parseSeconds(read(READING_SECONDS_KEY))) + sum(parseSeconds(read(READING_SECONDS_BY_DOC_KEY))))
}

/** 清空阅读时长统计（书架、笔记、批注都不受影响）。 */
export function clearReadingSeconds() {
  write(READING_SECONDS_KEY, '{}')
  write(READING_SECONDS_BY_DOC_KEY, '{}')
}