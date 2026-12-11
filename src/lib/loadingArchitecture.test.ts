import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

/**
 * 加载层架构守卫。
 *
 * 约定：全站只有一份「正在打开」等待层，即 Loading.tsx 的 <OpeningOverlay />。
 * 任何格式（PDF / Word / PPT / Excel / EPUB / 图片 / 纯文本 / 格式识别）都必须复用它，
 * 不许自己再写一段加载 UI，否则颜色、动画、文案就会各走各的——这正是之前
 * 「PPT 是灰的、别的格式是绿的」「PPT 有一条白底长条」的根源。
 *
 * 谁违反，这里直接挂掉，比人肉 review 靠谱。
 */
const read = (name: string) => readFileSync(new URL(`../${name}`, import.meta.url), 'utf8')

const FORMAT_ENTRY_FILES = ['App.tsx', 'OfficeReader.tsx', 'EpubReader.tsx', 'PdfReader.tsx']

describe('加载层：一份实现，全格式复用', () => {
  it('所有格式入口都复用 OpeningOverlay，没有各写一套', () => {
    for (const file of FORMAT_ENTRY_FILES) {
      const source = read(file)
      expect(source, `${file} 必须复用统一的 OpeningOverlay`).toContain('OpeningOverlay')
    }
  })

  it('不允许再出现按格式各写一版的加载标记与文案', () => {
    const banned = ['format-busy', 'pdf-loading', 'opening-card', 'opening-overlay', '正在还原版式', '正在解包电子书', '正在准备页面', '正在识别文件格式']
    for (const file of FORMAT_ENTRY_FILES) {
      const source = read(file)
      for (const token of banned) {
        expect(source, `${file} 里不该再出现 ${token}`).not.toContain(token)
      }
    }
  })

  it('资料加载不再用转圈/三点波浪，统一翻书', () => {
    for (const file of FORMAT_ENTRY_FILES) {
      const source = read(file)
      expect(source).not.toContain('variant="dots"')
      expect(source).not.toContain('variant="ring"')
    }
  })
})
