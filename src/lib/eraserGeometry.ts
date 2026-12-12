/**
 * 局部橡皮的几何计算（纯函数，便于属性测试）。
 * 参考 GoodNotes：橡皮覆盖到哪一段就只擦那一段，长笔迹会断成前后两截，而不是整条消失。
 */

export type Pt = { x: number; y: number }

/** 橡皮半径（CSS px）。18 大致是手指点上去那一小圈。 */
export const ERASER_RADIUS = 18
/** 手指抖动 / 归一化取整带来的容差。 */
export const ERASER_TOLERANCE = 3

/** 设置页给的橡皮档位落在合法区间外时的兜底半径。 */
const MIN_RADIUS = 6
const MAX_RADIUS = 48

/**
 * 橡皮真正够得着的半径：圆半径 + 容差 + 半个笔宽（高亮是 2.5 倍笔宽）。
 * radius 由设置页传入（小 12 / 中 18 / 大 26）；不传就是原来的 18，老行为不变。
 * 非法半径（NaN / 负数 / 离谱大值）夹到 6~48，避免一次擦掉整页。
 */
export function eraserReach(strokeWidth: number, tool: 'pen' | 'highlight', radius: number = ERASER_RADIUS): number {
  const base = Number.isFinite(radius) ? Math.min(MAX_RADIUS, Math.max(MIN_RADIUS, radius)) : ERASER_RADIUS
  return base + ERASER_TOLERANCE + (tool === 'highlight' ? strokeWidth * 2.5 : strokeWidth / 2)
}

/** 点到线段的距离：按「中心线距圆心」判定，不要求把整条笔迹盖住。 */
export function distanceToSegment(px: number, py: number, ax: number, ay: number, bx: number, by: number): number {
  const dx = bx - ax
  const dy = by - ay
  if (!dx && !dy) return Math.hypot(px - ax, py - ay)
  const t = Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / (dx * dx + dy * dy)))
  return Math.hypot(px - (ax + t * dx), py - (ay + t * dy))
}

/** 笔迹中心线是否进了橡皮圆。 */
export function hitsCircle(points: Pt[], cx: number, cy: number, reach: number): boolean {
  if (!points.length) return false
  if (Math.hypot(points[0].x - cx, points[0].y - cy) <= reach) return true
  for (let index = 1; index < points.length; index += 1) {
    const a = points[index - 1]
    const b = points[index]
    if (distanceToSegment(cx, cy, a.x, a.y, b.x, b.y) <= reach) return true
  }
  return false
}

/** 线段与圆的交点参数 t（只留 0~1 之间的）。 */
export function circleCut(a: Pt, b: Pt, cx: number, cy: number, radius: number): number[] {
  const dx = b.x - a.x
  const dy = b.y - a.y
  const aa = dx * dx + dy * dy
  if (aa < 1e-9) return []
  const bx = 2 * (dx * (a.x - cx) + dy * (a.y - cy))
  const cc = (a.x - cx) ** 2 + (a.y - cy) ** 2 - radius ** 2
  const disc = bx * bx - 4 * aa * cc
  if (disc <= 0) return []
  const root = Math.sqrt(disc)
  return [(-bx - root) / (2 * aa), (-bx + root) / (2 * aa)].filter(t => t > 0 && t < 1)
}

/**
 * 按圆切开一条折线，返回保留下来的若干段（像素坐标）。
 * 整条笔迹都落在圆里时返回空数组；只有一部分落在圆里时返回 1~n 段残段。
 */
export function clipPolyline(points: Pt[], cx: number, cy: number, reach: number): Pt[][] {
  if (points.length < 2) return []
  const runs: Pt[][] = []
  let run: Pt[] | null = null
  const push = (item: Pt) => {
    if (!run) { run = [item]; return }
    const last = run[run.length - 1]
    if (Math.hypot(item.x - last.x, item.y - last.y) > 0.01) run.push(item)
  }
  const close = () => {
    if (run && run.length >= 2) runs.push(run)
    run = null
  }
  for (let index = 1; index < points.length; index += 1) {
    const a = points[index - 1]
    const b = points[index]
    const cuts = [0, ...circleCut(a, b, cx, cy, reach), 1].sort((left, right) => left - right)
    for (let part = 1; part < cuts.length; part += 1) {
      const t0 = cuts[part - 1]
      const t1 = cuts[part]
      if (t1 - t0 < 1e-6) continue
      const p0 = { x: a.x + (b.x - a.x) * t0, y: a.y + (b.y - a.y) * t0 }
      const p1 = { x: a.x + (b.x - a.x) * t1, y: a.y + (b.y - a.y) * t1 }
      const mid = { x: (p0.x + p1.x) / 2, y: (p0.y + p1.y) / 2 }
      if (Math.hypot(mid.x - cx, mid.y - cy) > reach) {
        if (!run) push(p0)
        push(p1)
      } else {
        close()
      }
    }
  }
  close()
  return runs
}
