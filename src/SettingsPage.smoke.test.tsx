import { beforeAll, describe, expect, it, vi } from 'vitest'
import { renderToString } from 'react-dom/server'
import { SettingsPage } from './SettingsPage'
import { ProfilePage } from './ProfilePage'

/**
 * 设置页冒烟：真的把它渲染一遍。
 * 目的不是比像素，而是「打开设置就崩 / 白屏」这一类问题在这里就红掉——
 * 渲染期任何 undefined、Hook 顺序、缺 import 都会抛出。
 */

beforeAll(() => {
  const store = new Map<string, string>()
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => store.get(key) ?? null,
    setItem: (key: string, value: string) => void store.set(key, value),
    removeItem: (key: string) => void store.delete(key),
  })
  // buildInfo 会去摸 window.BuildInfo；桌面/浏览器里没有，这里也给一个空壳
  vi.stubGlobal('window', { addEventListener: () => {}, removeEventListener: () => {} })
  vi.stubGlobal('__APP_VERSION__', '1.0.44')
})

describe('设置页渲染', () => {
  const html = () => renderToString(<SettingsPage onBack={() => {}} onNavigate={() => {}} trashCount={3} />)

  it('能渲染出全部设置分组，不抛异常', () => {
    const markup = html()
    for (const label of ['阅读', '批注', '录音', '存储与数据', '关于']) {
      expect(markup).toContain(label)
    }
  })

  it('开关用 role=switch + aria-checked，读屏和自动化都能认', () => {
    const markup = html()
    expect(markup).toContain('role="switch"')
    expect(markup).toContain('aria-checked="true"')
    expect(markup).toContain('aria-label="PDF 内容填满"')
    expect(markup).toContain('aria-label="复制文稿带时间戳"')
  })

  it('橡皮大小与录音模式都是单选组，默认档位有且只有一个选中', () => {
    const markup = html()
    expect(markup.match(/role="radiogroup"/g)?.length).toBe(2)
    expect(markup).toContain('aria-checked="true"')
    for (const label of ['小', '中', '大', '课堂录音', '多人会议']) expect(markup).toContain(label)
  })

  it('最近删除与隐私政策都有真实入口文案', () => {
    const markup = html()
    expect(markup).toContain('最近删除')
    expect(markup).toContain('隐私政策与使用说明')
    expect(markup).toContain('3 份')
  })

  it('格式清单默认收起，只给一句汇总数字', () => {
    const markup = html()
    expect(markup).toContain('支持的格式')
    expect(markup).toContain('aria-expanded="false"')
    expect(markup).not.toContain('class="settings-ext"')
  })

  it('不出现 AI 味的空话与占位符（门禁同款词表）', () => {
    const markup = html()
    for (const banned of ['敬请期待', '即将上线', 'TODO', 'Lorem', '功能开发中']) {
      expect(markup).not.toContain(banned)
    }
  })
})

describe('「我」页设置入口', () => {
  it('右上角有设置按钮，点开就是设置页（入口存在，不是藏着的）', () => {
    const markup = renderToString(<ProfilePage
      documents={[]} noteCount={0} shelfCount={0} trashCount={0}
      onNavigate={() => {}} onOpen={() => {}}
    />)
    expect(markup).toContain('aria-label="设置"')
    expect(markup).toContain('class="me-gear"')
    // 复制时间戳开关已经搬进设置页，这里不该再出现第二处开关
    expect(markup).not.toContain('复制文稿带时间戳')
  })
})
