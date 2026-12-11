/**
 * 课程资料夹：把「课件 / 电子教材 / 历年真题 / 课堂录音」挂到某一门课下。
 *
 * 只存引用，不复制文件本体：
 *   - 资料库里的文档用 documentId，录音用 recordingId；
 *   - 课表块按课程名（courseKey）归并，同一门课多点上课也共用一个资料夹。
 * 文件删了/录音删了，列表里会退化成「已失效」，不会连带删课表。
 */
import { courseKey } from './timetable'

export type CourseMaterialKind = 'slide' | 'book' | 'exam' | 'recording' | 'other'

export const MATERIAL_LABELS: Record<CourseMaterialKind, string> = {
  slide: '课件',
  book: '教材',
  exam: '真题',
  recording: '录音',
  other: '其他',
}

export type CourseMaterial = {
  id: string
  kind: CourseMaterialKind
  /** document=资料库文档，recording=录音记录 */
  source: 'document' | 'recording'
  refId: string
  title: string
  size?: number
  addedAt: number
  /** 这份资料在哪几「次课」用过；空/不填=只挂在总课，不归到具体某天 */
  sessionDates?: string[]
}

const KEY = 'ziliaoku-course-materials'

type Shelf = Record<string, CourseMaterial[]>

export function loadAllMaterials(): Shelf {
  try {
    const raw = localStorage.getItem(KEY)
    if (!raw) return {}
    const parsed = JSON.parse(raw) as Shelf
    if (!parsed || typeof parsed !== 'object') return {}
    const clean: Shelf = {}
    for (const [key, list] of Object.entries(parsed)) {
      if (!Array.isArray(list)) continue
      clean[key] = list.filter(isMaterial)
    }
    return clean
  } catch { return {} }
}

export function loadMaterials(course: string): CourseMaterial[] {
  return loadAllMaterials()[courseKey(course)] ?? []
}

export function saveMaterials(course: string, items: CourseMaterial[]) {
  try {
    const all = loadAllMaterials()
    const key = courseKey(course)
    if (!key) return
    if (items.length) all[key] = items
    else delete all[key]
    localStorage.setItem(KEY, JSON.stringify(all))
  } catch { /* 存不下就算了，不拦用户 */ }
}

/** 文件名/录音标题 → 资料类型。宁可落「其他」，也别把真题错塞进课件。 */
export function inferMaterialKind(name: string, source: 'document' | 'recording' = 'document'): CourseMaterialKind {
  if (source === 'recording') return 'recording'
  const text = (name || '').toLowerCase()
  if (/(真题|试题|试卷|考卷|期末|期中|答案|exam|paper|test)/.test(text)) return 'exam'
  if (/(教材|课本|教科书|讲义|电子书|book|textbook)/.test(text)) return 'book'
  if (/(课件|ppt|pptx|slides?|lecture|幻灯片|演示)/.test(text)) return 'slide'
  if (/(录音|audio|record|回放|mp3|m4a|wav)/.test(text)) return 'recording'
  return 'other'
}

export function addMaterial(existing: CourseMaterial[], incoming: CourseMaterial): CourseMaterial[] {
  const same = existing.find(item => item.source === incoming.source && item.refId === incoming.refId)
  if (same) {
    // 同一份文件再挂到另一天：保留原来的课次标签，只做并集，不能把旧标签冲掉
    const sessionDates = [...new Set([...(same.sessionDates ?? []), ...(incoming.sessionDates ?? [])])]
    return existing.map(item => (item === same ? { ...incoming, id: same.id, sessionDates } : item))
  }
  return [...existing, incoming]
}

/** 一次加入多份（资料选择器多选确认）。逐条去重，不能用多次 addMaterial 拼——
 *  每次调用都基于同一份旧数组，最后一次会把前面的覆盖掉。 */
export function addMaterials(existing: CourseMaterial[], incoming: CourseMaterial[]): CourseMaterial[] {
  return incoming.reduce((list, item) => addMaterial(list, item), existing)
}

export function removeMaterial(existing: CourseMaterial[], id: string): CourseMaterial[] {
  return existing.filter(item => item.id !== id)
}

/** 从「本次课」移除：只摘掉这一天的标签，文件仍留在总课目录里。 */
export function removeMaterialFromSession(existing: CourseMaterial[], id: string, sessionDate: string): CourseMaterial[] {
  return existing.map(item => item.id === id
    ? { ...item, sessionDates: (item.sessionDates ?? []).filter(date => date !== sessionDate) }
    : item)
}

export function materialsForSession(existing: CourseMaterial[], sessionDate: string): CourseMaterial[] {
  return existing.filter(item => (item.sessionDates ?? []).includes(sessionDate))
}

export function countByKind(items: CourseMaterial[]): Record<CourseMaterialKind | 'all', number> {
  const counts: Record<CourseMaterialKind | 'all', number> = { all: items.length, slide: 0, book: 0, exam: 0, recording: 0, other: 0 }
  for (const item of items) counts[item.kind] += 1
  return counts
}

export function makeMaterial(source: 'document' | 'recording', refId: string, title: string, kind?: CourseMaterialKind, size?: number): CourseMaterial {
  return {
    id: `m-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
    source,
    refId,
    title,
    kind: kind ?? inferMaterialKind(title, source),
    size,
    addedAt: Date.now(),
  }
}

function isMaterial(value: unknown): value is CourseMaterial {
  const item = value as CourseMaterial
  return Boolean(item)
    && typeof item.id === 'string'
    && typeof item.title === 'string'
    && (item.source === 'document' || item.source === 'recording')
    && typeof item.refId === 'string'
    && ['slide', 'book', 'exam', 'recording', 'other'].includes(item.kind)
}
