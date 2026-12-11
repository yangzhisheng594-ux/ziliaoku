/**
 * 阅读器交互的纯规则层。
 *
 * 这些函数不碰 DOM、不读 ref，专门给属性测试用：
 * - 横向手势什么时候只平移、什么时候才允许翻页；
 * - 异步打开文档时，哪个请求才算“最新”；
 * - 缩放后滚动位置怎么补，才能让手指下的内容不动。
 *
 * 组件只负责采集坐标和写 scrollLeft，判断全部收在这里，避免同一条规则
 * 在 pointer / touch / cancel 三套事件里各写一遍、各漏一个分支。
 */

export type SwipeEdges = {
  overflow: boolean
  atStart: boolean
  atEnd: boolean
}

export type SwipeInput = {
  dx: number
  dy: number
  elapsed: number
  overflow: boolean
  startAtStart: boolean
  startAtEnd: boolean
  pastStart: boolean
  pastEnd: boolean
  canPrev: boolean
  canNext: boolean
}

export type SwipeAction = 'prev' | 'next' | null

const EDGE_TOLERANCE = 8
const MIN_SWIPE = 42
const FAST_SWIPE = 96
const MIN_VELOCITY = 0.12
const EDGE_PULL = 24

export function swipeEdges(scrollLeft: number, scrollWidth: number, clientWidth: number): SwipeEdges {
  const overflow = scrollWidth > clientWidth + EDGE_TOLERANCE
  return {
    overflow,
    atStart: !overflow || scrollLeft <= EDGE_TOLERANCE,
    atEnd: !overflow || scrollLeft >= scrollWidth - clientWidth - EDGE_TOLERANCE,
  }
}

/** 手指已经顶到边缘后，还要再往外拉这么多，才算“确实想翻页”。 */
export function pastEdge(dx: number, dy: number, edges: SwipeEdges): { pastStart: boolean; pastEnd: boolean } {
  if (!edges.overflow || Math.abs(dx) <= Math.abs(dy) * 1.1) return { pastStart: false, pastEnd: false }
  return {
    pastStart: edges.atStart && dx >= EDGE_PULL,
    pastEnd: edges.atEnd && dx <= -EDGE_PULL,
  }
}

export function decideSwipe(input: SwipeInput): SwipeAction {
  const { dx, dy, elapsed } = input
  const strong = Math.abs(dx) > MIN_SWIPE && Math.abs(dx) > Math.abs(dy) * 1.1
    && (Math.abs(dx) / Math.max(1, elapsed) > MIN_VELOCITY || Math.abs(dx) > FAST_SWIPE)
  if (!strong) return null
  if (input.overflow) {
    // 起手不在边上时，这一下只负责平移；哪怕一次拖到边，也不能同一下又翻页。
    // 用户松手后再从边上滑，才算第二下、才允许翻页。
    if (dx < 0 && !(input.startAtEnd && input.pastEnd)) return null
    if (dx > 0 && !(input.startAtStart && input.pastStart)) return null
  }
  if (dx < 0) return input.canNext ? 'next' : null
  return input.canPrev ? 'prev' : null
}

/**
 * 翻页锁：一次翻页后 lockMs 内不再接受新手势。
 * 安卓 WebView 偶尔把一次快速滑动拆成两套 pointer/touch 事件，
 * 不锁会连翻两屏；正常人手第二次滑动远慢于 320ms，不受影响。
 */
export function flipLocked(lastFlipAt: number, now: number, lockMs = 320): boolean {
  return lastFlipAt > 0 && now < lastFlipAt + lockMs
}

/** 打开文档的请求序号：只有最后发出的那个请求可以写 selectedDocument。 */
export function isLatestRequest(seq: number, current: number): boolean {
  return seq === current
}

/**
 * 缩放锚点：
 * 焦点在旧内容里的相对位置 frac，缩放后内容起点 contentStart、尺寸 contentSize，
 * 要让同一个 frac 仍然落在 focus 下，滚动位置应该是多少。
 */
export function anchoredScroll(contentStart: number, frac: number, contentSize: number, focus: number): number {
  return contentStart + frac * contentSize - focus
}

export function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value))
}
