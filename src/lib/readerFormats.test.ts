import { describe, expect, it } from 'vitest'
import { PICKER_EXTENSIONS } from './filetypes'
import { formatGroups, formatSummary, readerKindOf } from './readerFormats'

describe('格式归类', () => {
  it('常用格式落在正确的类别', () => {
    expect(readerKindOf('pdf')).toBe('pdf')
    expect(readerKindOf('epub')).toBe('epub')
    expect(readerKindOf('zip')).toBe('archive')
    expect(readerKindOf('md')).toBe('text')
    expect(readerKindOf('csv')).toBe('text')
    expect(readerKindOf('png')).toBe('image')
    expect(readerKindOf('heic')).toBe('image')
    expect(readerKindOf('docx')).toBe('office')
    expect(readerKindOf('xlsx')).toBe('office')
    expect(readerKindOf('wps')).toBe('external')
    expect(readerKindOf('caj')).toBe('external')
  })

  it('大小写与多余的点不影响判定', () => {
    expect(readerKindOf('PDF')).toBe('pdf')
    expect(readerKindOf('.Docx')).toBe('office')
    expect(readerKindOf('Md')).toBe('text')
  })

  it('未知后缀不异常，归到外部', () => {
    expect(readerKindOf('qqq')).toBe('external')
    expect(readerKindOf('')).toBe('external')
  })

  it('选择器里每一个格式都有归属，不会凭空消失', () => {
    // 防复发：以前设置页/选择器各维护一份清单，改一边忘一边，用户就遇到「能选不能开」
    const groups = formatGroups()
    const listed = groups.flatMap(group => group.items)
    const unique = new Set(listed)
    expect(unique.size).toBe(listed.length)
    for (const ext of PICKER_EXTENSIONS) {
      expect(unique.has(ext), `${ext} 没有出现在格式清单里`).toBe(true)
    }
  })

  it('分组数量与汇总自洽', () => {
    const { inline, external, total } = formatSummary()
    const groups = formatGroups()
    expect(inline).toBe(groups[0].items.length)
    expect(external).toBe(groups[1].items.length)
    expect(total).toBe(inline + external)
    expect(total).toBe(PICKER_EXTENSIONS.length)
    expect(inline).toBeGreaterThan(0)
    expect(external).toBeGreaterThan(0)
  })

  it('OOXML 算内置，老二进制和 WPS 私有格式不许混进内置组', () => {
    const inline = formatGroups()[0].items
    for (const ext of ['docx', 'pptx', 'xlsx', 'xlsm', 'ppsx']) expect(inline).toContain(ext)
    for (const ext of ['doc', 'ppt', 'xls', 'wps', 'et', 'dps', 'zip', 'rar']) expect(inline).not.toContain(ext)
  })

  it('内置可读格式不少于 42 种（和手机系统自带的阅读能力对齐）', () => {
    // 防复发：格式清单被误删或分类回退时，这条先红
    const { inline } = formatSummary()
    expect(inline).toBeGreaterThanOrEqual(42)
  })

  it('字幕与 LaTeX 在 App 内直接看，不再外跳', () => {
    const inline = formatGroups()[0].items
    for (const ext of ['srt', 'vtt', 'ass', 'tex', 'epub', 'pdf']) expect(inline).toContain(ext)
  })
})