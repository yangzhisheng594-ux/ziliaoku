import { describe, expect, it } from 'vitest'
import { clipPolyline, distanceToSegment, ERASER_RADIUS, ERASER_TOLERANCE, eraserReach, hitsCircle, type Pt } from './eraserGeometry'

/** 确定性随机数，属性测试跑几百组也不飘。 */
function rng(seed: number) {
  let state = seed
  return () => {
    state = (state * 1103515245 + 12345) & 0x7fffffff
    return state / 0x7fffffff
  }
}

/** 一条从 (x0,y0) 到 (x1,y1) 的折线，点数随机，模拟手写那种稀疏采样。 */
function polyline(x0: number, y0: number, x1: number, y1: number, count: number): Pt[] {
  const points: Pt[] = []
  for (let index = 0; index < count; index += 1) {
    const t = index / (count - 1)
    points.push({ x: x0 + (x1 - x0) * t, y: y0 + (y1 - y0) * t })
  }
  return points
}

const length = (points: Pt[]) => points.slice(1).reduce((sum, point, index) => sum + Math.hypot(point.x - points[index].x, point.y - points[index].y), 0)
/** 各段长度相加：段与段之间的跳跃不算长度。 */
const keptLength = (runs: Pt[][]) => runs.reduce((sum, run) => sum + length(run), 0)

describe('橡皮只擦到的地方（GoodNotes 式局部擦除）', () => {
  it('一条 240px 长横线，擦正中间只断成两截，不会整条消失', () => {
    const stroke = polyline(0, 100, 240, 100, 120)
    const runs = clipPolyline(stroke, 120, 100, ERASER_RADIUS)
    expect(runs.length).toBe(2)
    expect(runs[0][0].x).toBeLessThan(5)
    expect(runs[1][runs[1].length - 1].x).toBeGreaterThan(235)
  })

  it('擦在笔迹外面，原样保留，一个点都不少', () => {
    const stroke = polyline(0, 100, 240, 100, 60)
    const runs = clipPolyline(stroke, 120, 240, ERASER_RADIUS)
    expect(runs.length).toBe(1)
    expect(runs[0].length).toBe(stroke.length)
  })

  it('擦在端点，只少掉端点那一小段，另一端完整', () => {
    const stroke = polyline(0, 100, 240, 100, 60)
    const runs = clipPolyline(stroke, 0, 100, ERASER_RADIUS)
    expect(runs.length).toBe(1)
    expect(runs[0][0].x).toBeGreaterThan(ERASER_RADIUS - 1)
  })

  it('整条笔迹都落在圆里时才允许返回空（这时本来就该全没）', () => {
    const stroke = polyline(118, 100, 122, 100, 5)
    expect(clipPolyline(stroke, 120, 100, ERASER_RADIUS)).toEqual([])
  })

  it('属性：擦完之后每个留下来的点都在圆外，圆内不留残渣', () => {
    const random = rng(20261208)
    for (let round = 0; round < 300; round += 1) {
      const stroke = polyline(random() * 200, random() * 200, random() * 400, random() * 400, 5 + Math.floor(random() * 60))
      const cx = random() * 400
      const cy = random() * 400
      const reach = 4 + random() * 30
      const runs = clipPolyline(stroke, cx, cy, reach)
      for (const run of runs) {
        for (const point of run) {
          const distance = Math.hypot(point.x - cx, point.y - cy)
          expect(distance).toBeGreaterThan(reach - 1e-6)
        }
        expect(run.length).toBeGreaterThanOrEqual(2)
      }
    }
  })

  it('属性：只要橡皮没盖满整条笔迹，就一定有东西留下，绝不整条删掉', () => {
    const random = rng(11223344)
    for (let round = 0; round < 300; round += 1) {
      const stroke = polyline(0, 200, 400, 200, 40 + Math.floor(random() * 40))
      // 圆心固定在线的中段之外，保证线头离圆心远超 reach
      const cx = 200
      const cy = 200
      const reach = 4 + random() * 40
      const runs = clipPolyline(stroke, cx, cy, reach)
      expect(runs.length).toBeGreaterThanOrEqual(1)
      const kept = keptLength(runs)
      expect(kept).toBeGreaterThan(0)
      expect(kept).toBeLessThan(length(stroke))
    }
  })

  it('属性：半径越大擦掉得越多（单调不减）', () => {
    const stroke = polyline(0, 200, 400, 200, 80)
    let previous = keptLength(clipPolyline(stroke, 200, 200, 10))
    for (const reach of [12, 16, 20, 28, 40, 60]) {
      const kept = keptLength(clipPolyline(stroke, 200, 200, reach))
      expect(kept).toBeLessThanOrEqual(previous + 1e-6)
      previous = kept
    }
  })

  it('命中判定按中心线算：笔迹从圆心 16px 外经过也算命中', () => {
    const stroke = polyline(0, 116, 240, 116, 40)
    expect(hitsCircle(stroke, 120, 100, ERASER_RADIUS)).toBe(true)
    expect(hitsCircle(stroke, 120, 60, ERASER_RADIUS)).toBe(false)
  })

  it('橡皮够得着的半径比笔宽大，高亮更大', () => {
    expect(eraserReach(2, 'pen')).toBeGreaterThan(ERASER_RADIUS)
    expect(eraserReach(6, 'highlight')).toBeGreaterThan(eraserReach(6, 'pen'))
  })

  it('点到线段的距离：垂直命中，端点外按端点算', () => {
    expect(distanceToSegment(0, 5, -10, 0, 10, 0)).toBeCloseTo(5, 6)
    expect(distanceToSegment(-20, 0, -10, 0, 10, 0)).toBeCloseTo(10, 6)
  })

  it('橡皮大小设置：不传半径等于原来的 18，传了就按档位走', () => {
    // 老行为不能被设置项偷偷改掉
    expect(eraserReach(2, 'pen')).toBe(eraserReach(2, 'pen', ERASER_RADIUS))
    expect(eraserReach(2, 'pen', 12)).toBeLessThan(eraserReach(2, 'pen', 18))
    expect(eraserReach(2, 'pen', 26)).toBeGreaterThan(eraserReach(2, 'pen', 18))
  })

  it('半径脏值夹在 6~48，不会一次擦掉整页', () => {
    const sane = eraserReach(2, 'pen', ERASER_RADIUS)
    expect(eraserReach(2, 'pen', Number.NaN)).toBe(sane)
    expect(eraserReach(2, 'pen', -100)).toBeLessThan(sane)
    expect(eraserReach(2, 'pen', 9999)).toBeLessThanOrEqual(48 + ERASER_TOLERANCE + 1)
  })
})
