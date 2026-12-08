export type ReaderMode = 'single' | 'double' | 'scroll'

/** 每次打开 PDF 都从连续滚动开始；用户手动切过的版式不跨次记忆。 */
export function defaultReaderMode(): ReaderMode {
  return 'scroll'
}

/** 双页的一屏：封面单独占一屏；之后 2-3、4-5 这样成对，最后一屏落单就右侧留白。 */
export function spreadStartFor(target: number, total: number) {
  if (target <= 1) return 1
  const start = target - ((target - 2) % 2)
  return Math.max(2, Math.min(total, start))
}

export function spreadPagesFor(start: number, total: number) {
  if (start <= 1) return [1]
  return [start, start + 1].filter(index => index <= total)
}

/** 下一屏 / 下一页的落点；双页按屏走，不是一页一页挪。 */
export function nextPageTarget(mode: ReaderMode, page: number, total: number) {
  if (mode === 'double') return page <= 1 ? Math.min(2, total) : page + 2
  return Math.min(total, page + 1)
}

export function prevPageTarget(mode: ReaderMode, page: number) {
  if (mode === 'double') return page <= 2 ? 1 : page - 2
  return Math.max(1, page - 1)
}
