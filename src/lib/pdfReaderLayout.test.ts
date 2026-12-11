import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { defaultReaderMode, fitScale, nextPageTarget, prevPageTarget, spreadPagesFor, spreadStartFor } from './pdfReaderLayout'

describe('PDF 阅读器属性：默认连续滚动、双页整屏不重复', () => {
  it('无论上次存了什么版式，打开都回到连续滚动', () => {
    for (const saved of ['single', 'double', 'scroll', null, 'garbage']) {
      try { localStorage.setItem('ziliaoku-reader-mode-v2', String(saved)) } catch { /* jsdom 可能没有 localStorage */ }
      expect(defaultReaderMode()).toBe('scroll')
    }
  })

  it('双页：1-2 直接成对，之后每屏两页，页页覆盖且只出现一次', () => {
    for (let total = 1; total <= 100; total += 1) {
      const starts: number[] = []
      let page = 1
      while (true) {
        starts.push(page)
        const next = nextPageTarget('double', page, total)
        if (next <= page || next > total) break
        expect(next).toBeGreaterThan(page)
        page = next
      }
      const seen: number[] = []
      for (const start of starts) {
        expect(start % 2).toBe(1)
        expect(spreadStartFor(start, total)).toBe(start)
        const pages = spreadPagesFor(start, total)
        expect(pages.length === 1 || pages.length === 2).toBe(true)
        expect(pages[0]).toBe(start)
        seen.push(...pages)
      }
      expect(seen).toEqual(Array.from({ length: total }, (_, index) => index + 1))
      // 第一屏不是封面单页：1 和 2 一起出现
      expect(spreadPagesFor(1, total)).toEqual(total >= 2 ? [1, 2] : [1])
      // 最后一屏之后没有下一页；往回走能一屏一屏退回去
      const lastNext = nextPageTarget('double', starts[starts.length - 1], total)
      expect(lastNext > total || lastNext <= starts[starts.length - 1]).toBe(true)
      for (let index = 1; index < starts.length; index += 1) {
        expect(prevPageTarget('double', starts[index])).toBe(starts[index - 1])
      }
    }
  })

  it('连续滚动容器必须能纵向滚动，不能把内容裁在中间', () => {
    const css = readFileSync(new URL('../WeReadAlign.css', import.meta.url), 'utf8')
    expect(css).toMatch(/\.pdf-reader\.mode-scroll \.pdf-stage\s*\{[^}]*overflow-y:\s*auto/)
    expect(css).toMatch(/\.pdf-reader\.mode-scroll \.pdf-stage\s*\{[^}]*display:\s*block/)
  })

  it('适应窗口：内容永远不超出可用区，且至少一条边贴满', () => {
    for (const usableWidth of [120, 320, 374, 390, 696, 1024]) {
      for (const usableHeight of [240, 600, 722, 844, 1200]) {
        for (const [contentWidth, contentHeight] of [[595, 842], [842, 595], [1280, 720], [100, 3000]]) {
          const scale = fitScale(usableWidth, usableHeight, contentWidth, contentHeight)
          const width = contentWidth * scale
          const height = contentHeight * scale
          expect(width).toBeLessThanOrEqual(usableWidth + 1e-6)
          expect(height).toBeLessThanOrEqual(usableHeight + 1e-6)
          expect(Math.min(usableWidth - width, usableHeight - height)).toBeLessThan(1e-6)
        }
      }
    }
  })

  it('适应窗口：可用区变大，页面只会变大不会变小（padding 不能被扣两次）', () => {
    for (const [contentWidth, contentHeight] of [[595, 842], [1280, 720]]) {
      const small = fitScale(374, 722, contentWidth, contentHeight)
      const large = fitScale(390, 844, contentWidth, contentHeight)
      expect(large).toBeGreaterThanOrEqual(small)
    }
  })
})
