import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { AiOutline } from './AiOutline'

/** 组件至少要能在没有 localStorage 的环境下渲染出来（首屏不炸） */
describe('AiOutline', () => {
  it('没配模型时只给引导，不在主界面暴露地址和密钥', () => {
    const html = renderToStaticMarkup(createElement(AiOutline, {
      lines: [{ offsetMs: 0, text: '今天讲温跃层', speaker: 'spk-1' as const }],
      jump: () => undefined,
      // App.tsx 里就是这么传的，测试要对齐真实调用
      onOpenSettings: () => undefined,
    }))
    expect(html).toContain('课堂提纲')
    expect(html).toContain('去设置里接模型')
    // 开发者参数必须收进设置页，录音详情里一个字都不能出现
    expect(html).not.toContain('服务器地址')
    expect(html).not.toContain('模型名')
    expect(html).not.toContain('127.0.0.1')
  })
})
