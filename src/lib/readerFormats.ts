/**
 * 格式归类（展示层）。
 *
 * 不自己再维护一份清单：类别全部来自 formatCatalog（route.ts 判定用的同一份），
 * 集合来自 filetypes 的 PICKER_EXTENSIONS，所以「设置页说有几种」和
 * 「点开真的能看几种」永远是同一个数。readerFormats.test.ts 把这件事钉死。
 */

import {
  ARCHIVE_EXTENSIONS,
  BINARY_UNREADABLE,
  EPUB_EXTENSIONS,
  OFFICE_EXTERNAL_EXTENSIONS,
  OFFICE_INLINE_EXTENSIONS,
  PLAIN_TEXT_EXTENSIONS,
} from './formatCatalog'
import { IMAGE_EXTENSIONS, PICKER_EXTENSIONS, TEXT_EXTENSIONS, extensionOf } from './filetypes'

export type ReaderKind = 'pdf' | 'epub' | 'office' | 'text' | 'image' | 'archive' | 'external'

export function readerKindOf(extension: string): ReaderKind {
  const ext = extensionOf(`x.${extension}`) || extension.toLowerCase().replace(/^\./, '')
  if (!ext) return 'external'
  if (ext === 'pdf') return 'pdf'
  if (EPUB_EXTENSIONS.includes(ext)) return 'epub'
  if (OFFICE_INLINE_EXTENSIONS.includes(ext)) return 'office'
  if (IMAGE_EXTENSIONS.includes(ext)) return 'image'
  if (TEXT_EXTENSIONS.includes(ext) || PLAIN_TEXT_EXTENSIONS.includes(ext)) return 'text'
  if (ARCHIVE_EXTENSIONS.includes(ext)) return 'archive'
  if (OFFICE_EXTERNAL_EXTENSIONS.includes(ext)) return 'external'
  if (BINARY_UNREADABLE.includes(ext)) return 'external'
  return 'external'
}

export type FormatGroup = {
  id: 'inline' | 'external'
  title: string
  note: string
  items: string[]
}

/** App 内能真正渲染出来的类别：PDF / EPUB / OOXML / 文本 / 图片。 */
const INLINE_KINDS: ReaderKind[] = ['pdf', 'epub', 'office', 'text', 'image']

export function formatGroups(): FormatGroup[] {
  const all = [...PICKER_EXTENSIONS].map(ext => extensionOf(`x.${ext}`) || ext).sort()
  const inline: string[] = []
  const external: string[] = []
  for (const ext of all) {
    if (INLINE_KINDS.includes(readerKindOf(ext))) inline.push(ext)
    else external.push(ext)
  }
  return [
    {
      id: 'inline',
      title: 'App 内直接看',
      note: 'PDF 连续滚动 / 双页翻页都能批注；Word、PPT、Excel、文本、图片全程离线',
      items: inline,
    },
    {
      id: 'external',
      title: '交给系统里的应用打开',
      note: '老二进制 Office 和压缩包不硬解，就不会白屏',
      items: external,
    },
  ]
}

/** 设置页展示用的一句话：App 内 N 种，外部 M 种。 */
export function formatSummary(): { inline: number; external: number; total: number } {
  const groups = formatGroups()
  const inline = groups[0]?.items.length ?? 0
  const external = groups[1]?.items.length ?? 0
  return { inline, external, total: inline + external }
}
