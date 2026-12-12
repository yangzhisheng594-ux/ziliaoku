/** 「手机里的文档」排序与筛选：主流资料优先，再按修改时间新的在前。 */
export type LocalDocFile = { name: string; path: string; size: number; mtime: number; ext: string }
export type LocalDocTab = 'all' | 'pdf' | 'word' | 'sheet' | 'other'

export const localDocExt = (file: Pick<LocalDocFile, 'name' | 'ext'>) =>
  (file.ext || file.name.split('.').pop() || '').toLowerCase()

export function localDocFamily(ext: string): Exclude<LocalDocTab, 'all'> {
  if (ext === 'pdf') return 'pdf'
  if (['doc', 'docx', 'wps'].includes(ext)) return 'word'
  if (['xls', 'xlsx', 'csv', 'ppt', 'pptx'].includes(ext)) return 'sheet'
  return 'other'
}

/** PDF → Word → 表格/PPT → txt/md → 其余；同档按 mtime 倒序。 */
export function sortLocalDocs(files: LocalDocFile[]) {
  const rank = (ext: string) => {
    const family = localDocFamily(ext)
    if (family === 'pdf') return 0
    if (family === 'word') return 1
    if (family === 'sheet') return 2
    if (['txt', 'md'].includes(ext)) return 3
    return 4
  }
  return [...files].sort((a, b) => rank(localDocExt(a)) - rank(localDocExt(b)) || b.mtime - a.mtime)
}

export function filterLocalDocs(files: LocalDocFile[], tab: LocalDocTab, query: string) {
  const needle = query.trim().toLowerCase()
  return sortLocalDocs(files).filter(file => {
    if (tab !== 'all' && localDocFamily(localDocExt(file)) !== tab) return false
    return needle ? file.name.toLowerCase().includes(needle) : true
  })
}

export function countLocalDocs(files: LocalDocFile[]): Record<LocalDocTab, number> {
  const counts: Record<LocalDocTab, number> = { all: files.length, pdf: 0, word: 0, sheet: 0, other: 0 }
  files.forEach(file => { counts[localDocFamily(localDocExt(file))] += 1 })
  return counts
}
