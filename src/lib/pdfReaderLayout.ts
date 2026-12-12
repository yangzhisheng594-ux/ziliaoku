export type ReaderMode = 'single' | 'double' | 'scroll'

/** 每次打开 PDF 都从连续滚动开始；用户手动切过的版式不跨次记忆。 */
export function defaultReaderMode(): ReaderMode {
  return 'scroll'
}

/** 双页一屏：资料库的 PDF 多是试卷/讲义，第一页就是正文，所以 1-2 直接成对，
 *  不再把首页当封面单独占一屏（那样 5 页的资料第一屏只有一张小卡片，右半屏全空）。 */
export function spreadStartFor(target: number, total: number) {
  if (total <= 2 || target <= 2) return 1
  const start = target - ((target - 1) % 2)
  return Math.max(3, Math.min(total, start))
}

export function spreadPagesFor(start: number, total: number) {
  return [start, start + 1].filter(index => index <= total)
}

/** 下一屏 / 下一页的落点；双页按屏走，不是一页一页挪。 */
export function nextPageTarget(mode: ReaderMode, page: number, total: number) {
  if (mode === 'double') {
    // 起始页永远是 1、3、5…；上一屏 1 之后直接到 3
    const next = page <= 2 ? 3 : page + 2
    return next <= total ? next : total + 1
  }
  return Math.min(total, page + 1)
}

export function prevPageTarget(mode: ReaderMode, page: number) {
  if (mode === 'double') return page <= 1 ? 1 : Math.max(1, page - 2)
  return Math.max(1, page - 1)
}

/** 整页适应窗口：usable 必须是「已经扣过舞台 padding」的可用区。
 *  返回值保证内容不超出可用区，且至少一条边刚好贴满，避免二次扣 padding 把页面越算越小。 */
export function fitScale(usableWidth: number, usableHeight: number, contentWidth: number, contentHeight: number) {
  if (!(usableWidth > 0) || !(usableHeight > 0) || !(contentWidth > 0) || !(contentHeight > 0)) return 0
  return Math.min(usableWidth / contentWidth, usableHeight / contentHeight)
}
