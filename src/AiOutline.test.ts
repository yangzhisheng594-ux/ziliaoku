import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { AiOutline } from './AiOutline'

/** 组件至少要能在没有 localStorage 的环境下渲染出来（首屏不炸） */
describe('AiOutline', () => {
  it('没配模型时渲染出提纲区和三栏设置', () => {
    const html = renderToStaticMarkup(createElement(AiOutline, {
      lines: [{ offsetMs: 0, text: '今天讲温跃层', speaker: 'spk-1' as const }],
      jump: () => undefined,
    }))
    expect(html).toContain('课堂提纲')
    expect(html).toContain('服务器地址')
    expect(html).toContain('模型名')
    expect(html).toContain('密钥只存本机')
  })
})
