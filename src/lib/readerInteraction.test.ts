import { describe, expect, it } from 'vitest'
import { anchoredScroll, clamp, decideSwipe, flipLocked, isLatestRequest, pastEdge, swipeEdges } from './readerInteraction'

/**
 * 这些不是“照着某一次 bug 写的示例测试”，而是把同一类 bug 变成不变量：
 * 只要属性被破坏，任意坐标组合都会被抓出来。
 */

describe('PDF 横滑属性：平移和翻页必须分开', () => {
  it('任意滚动位置上，overflow / atStart / atEnd 三者不矛盾', () => {
    for (const clientWidth of [120, 320, 390, 768, 1120]) {
      for (const scrollWidth of [clientWidth, clientWidth + 8, clientWidth + 9, clientWidth * 2, clientWidth * 4]) {
        for (const scrollLeft of [-100, 0, 1, 7, 8, 9, clientWidth / 2, scrollWidth - clientWidth - 9, scrollWidth - clientWidth - 8, scrollWidth - clientWidth, scrollWidth]) {
          const edges = swipeEdges(scrollLeft, scrollWidth, clientWidth)
          expect(edges.overflow).toBe(scrollWidth > clientWidth + 8)
          if (!edges.overflow) {
            expect(edges.atStart).toBe(true)
            expect(edges.atEnd).toBe(true)
          } else {
            if (edges.atStart) expect(scrollLeft).toBeLessThanOrEqual(8)
            if (edges.atEnd) expect(scrollLeft).toBeGreaterThanOrEqual(scrollWidth - clientWidth - 8)
          }
        }
      }
    }
  })

  it('内容可横移且起手/续拖都没顶到边时，任何滑动都不准翻页', () => {
    for (const dx of [-400, -200, -97, -96, -43, -42, -10, 10, 42, 43, 96, 97, 200, 400]) {
      for (const dy of [-200, -60, -10, 0, 10, 60, 200]) {
        for (const elapsed of [1, 16, 80, 300]) {
          const action = decideSwipe({
            dx, dy, elapsed, overflow: true,
            startAtStart: false, startAtEnd: false,
            pastStart: false, pastEnd: false,
            canPrev: true, canNext: true,
          })
          expect(action).toBeNull()
        }
      }
    }
  })

  it('只有起手就顶在右边缘继续左划才 next；起手在左边缘继续右划才 prev', () => {
    for (const dx of [-400, -200, -97, -96, -43]) {
      expect(decideSwipe({
        dx, dy: 0, elapsed: 16, overflow: true,
        startAtStart: false, startAtEnd: true,
        pastStart: false, pastEnd: true,
        canPrev: true, canNext: true,
      })).toBe('next')
    }
    for (const dx of [43, 96, 97, 200, 400]) {
      expect(decideSwipe({
        dx, dy: 0, elapsed: 16, overflow: true,
        startAtStart: true, startAtEnd: false,
        pastStart: true, pastEnd: false,
        canPrev: true, canNext: true,
      })).toBe('prev')
    }
  })

  it('起手不在边上、只是这一次拖到了边，仍然只算平移，不准翻页', () => {
    for (const dx of [-400, -200, -97, -96, -43, 43, 96, 97, 200, 400]) {
      expect(decideSwipe({
        dx, dy: 0, elapsed: 16, overflow: true,
        startAtStart: false, startAtEnd: false,
        pastStart: dx > 0, pastEnd: dx < 0,
        canPrev: true, canNext: true,
      })).toBeNull()
    }
  })

  it('没有上一页/下一页时，手势永远不能越界', () => {
    for (const dx of [-400, -96, 96, 400]) {
      expect(decideSwipe({
        dx, dy: 0, elapsed: 16, overflow: false,
        startAtStart: true, startAtEnd: true,
        pastStart: true, pastEnd: true,
        canPrev: false, canNext: false,
      })).toBeNull()
    }
  })

  it('竖向为主或位移太小时，不抢翻页', () => {
    for (const dx of [-100, -50, 50, 100]) {
      expect(decideSwipe({
        dx, dy: dx * 1.2, elapsed: 16, overflow: false,
        startAtStart: true, startAtEnd: true,
        pastStart: true, pastEnd: true,
        canPrev: true, canNext: true,
      })).toBeNull()
    }
    for (const dx of [-41, -20, 20, 41]) {
      expect(decideSwipe({
        dx, dy: 0, elapsed: 16, overflow: false,
        startAtStart: true, startAtEnd: true,
        pastStart: true, pastEnd: true,
        canPrev: true, canNext: true,
      })).toBeNull()
    }
  })

  it('到边后必须再外拉 24px 才算“确实想翻”，不是一碰边就翻', () => {
    const edges = swipeEdges(1010, 1400, 390)
    expect(edges.atEnd).toBe(true)
    expect(pastEdge(-10, 0, edges).pastEnd).toBe(false)
    expect(pastEdge(-24, 0, edges).pastEnd).toBe(true)
    expect(pastEdge(-100, 120, edges).pastEnd).toBe(false)
    expect(pastEdge(100, 0, swipeEdges(0, 1400, 390)).pastStart).toBe(true)
    expect(pastEdge(100, 0, swipeEdges(500, 1400, 390)).pastStart).toBe(false)
  })

  it('一次翻页后的锁窗口内，任何新手势都不准再翻', () => {
    for (const last of [0, 1, 100, 1000, 99999]) {
      for (const ago of [-100, 0, 1, 100, 319, 320, 321, 1000]) {
        const locked = flipLocked(last, last + ago, 320)
        if (last <= 0) expect(locked).toBe(false)
        else expect(locked).toBe(ago < 320)
      }
    }
  })
})

describe('打开文档属性：只有最新请求能落地', () => {
  it('任意请求序号，只有等于当前序号才算最新', () => {
    for (let current = 0; current <= 200; current += 1) {
      for (let seq = 0; seq <= 200; seq += 1) {
        expect(isLatestRequest(seq, current)).toBe(seq === current)
      }
    }
  })
})

describe('缩放锚点属性：手指下的相对位置不能漂', () => {
  it('任意内容尺寸/焦点/比例，补完滚动后同一相对位置仍在焦点下', () => {
    for (const contentStart of [-200, 0, 8, 60]) {
      for (const contentSize of [120, 322, 644, 1288, 4000]) {
        for (const frac of [0, 0.1, 0.25, 0.5, 0.75, 0.9, 1]) {
          for (const focus of [0, 1, 40, 195, 390, 767]) {
            const scroll = anchoredScroll(contentStart, frac, contentSize, focus)
            const actual = (scroll + focus - contentStart) / contentSize
            expect(actual).toBeCloseTo(frac, 10)
          }
        }
      }
    }
  })

  it('clamp 对任意上下界都不越界', () => {
    for (const value of [-1000, -1, 0, 1, 49, 50, 51, 100, 299, 300, 301, 1000]) {
      for (const [min, max] of [[50, 300], [1, 400], [0, 1]]) {
        const next = clamp(value, min, max)
        expect(next).toBeGreaterThanOrEqual(min)
        expect(next).toBeLessThanOrEqual(max)
      }
    }
  })
})
