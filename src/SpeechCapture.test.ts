import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { SpeechCapture } from './SpeechCapture'

/**
 * 降级红线：跑在没有 Web Speech API 的环境里（node 就是这种环境，
 * iOS Safari / 安卓 WebView 也是这样），必须只出一句提示，
 * 绝不能再渲染录音按钮，更不能抛异常。
 *
 * 注意：vitest 只收集 src/**\/*.test.ts，所以这里用 createElement 而不是 JSX。
 */
describe('SpeechCapture 不支持设备时的表现', () => {
  it('只渲染提示文案，不渲染录音按钮', () => {
    const html = renderToStaticMarkup(createElement(SpeechCapture))
    expect(html).toContain('当前浏览器不支持实时转写')
    expect(html).not.toContain('<button')
  })

  it('渲染不抛异常（不白屏的最低要求）', () => {
    expect(() => renderToStaticMarkup(createElement(SpeechCapture))).not.toThrow()
  })
})
