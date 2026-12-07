/**
 * 入口分派（W3 生产实现）。
 *
 * 事实源：docs/DEV/05-技术储备清单.md 第 7 节 —— W2 小样 13/13 桌面验证通过的
 * 四步顺序：扩展名先验 → 魔数纠偏 → 内置类分派 → 库能力探测。
 *
 * 与 W1 的差别：W1 把所有文件塞给 viewer，靠 onUnsupported 兜底；
 * 这里在进阅读器之前先分流，避免「改名的 docx」因 zip 魔数命中文本插件而白屏或崩溃。
 *
 * 1.0.10 起：OOXML 家族（docx/pptx/xlsx 及其宏版本）改走内置 office 渲染，
 * 不再外跳 WPS；只有老二进制格式（doc/ppt/xls）和 WPS 私有格式继续外跳。
 */
import * as pdfjs from 'pdfjs-dist'
import workerSrc from 'pdfjs-dist/build/pdf.worker.min.mjs?url'
import { isPreviewSupported, pdfPlugin, imagePlugin, textPlugin } from '@open-file-viewer/core'
import { extensionOf, isImageFile, isTextFile, sniffImageMime } from './filetypes'

pdfjs.GlobalWorkerOptions.workerSrc = workerSrc

const plugins = [pdfPlugin({ pdfjs, workerSrc }), imagePlugin(), textPlugin()]

/**
 * OOXML 家族：zip + XML，浏览器能完整解包，App 内直接还原版式。
 * docx/docm → docx-preview；pptx/pptm → pptx-renderer；xlsx/xlsm/xlsb → SheetJS。
 */
export const OFFICE_INLINE_EXTENSIONS = ['docx', 'docm', 'pptx', 'pptm', 'xlsx', 'xlsm', 'xlsb', 'ppsx', 'dotx']
/** 老二进制 Office 和其他办公套件私有格式：纯浏览器解不了，交给 WPS */
export const OFFICE_EXTENSIONS = ['doc', 'dot', 'ppt', 'pps', 'xls', 'rtf', 'odt', 'odp', 'ods', 'pages', 'numbers', 'key', 'wps', 'et', 'dps']
export const ARCHIVE_EXTENSIONS = ['zip', 'rar', '7z', 'gz', 'tar']
export const EPUB_EXTENSIONS = ['epub']
/** 本机解不了的二进制阅读器格式：不给文本兜底，直接说明打不开，免得出现一屏乱码 */
export const BINARY_UNREADABLE = ['mobi', 'azw', 'azw3', 'fb2', 'caj', 'ofd', 'djvu', 'chm', 'xmind', 'mmap']

export type Route =
  | { target: 'viewer'; plugin: 'pdf' | 'image' | 'text' | 'office' | 'epub'; by: string }
  | { target: 'external'; reason: string; by: string }

/**
 * @param blob 文件本体（DocumentRecord.blob 或小样的 File 均可）
 * @param name 文件名，扩展名判定的唯一依据
 */
export async function resolveRoute(blob: Blob, name: string): Promise<Route> {
  const ext = extensionOf(name)
  const head = new Uint8Array(await blob.slice(0, 8192).arrayBuffer())

  const magicPdf = head[0] === 0x25 && head[1] === 0x50 && head[2] === 0x44 && head[3] === 0x46
  const magicImg = sniffImageMime(head) !== null
  const magicZip = head[0] === 0x50 && head[1] === 0x4b           // PK：Office / zip / epub 容器
  const magicOle = head[0] === 0xd0 && head[1] === 0xcf && head[2] === 0x11 && head[3] === 0xe0

  // 1) OOXML：App 内还原版式。必须是 zip 容器；被 OLE 伪装的（老 Word 存出的怪 docx）交外部
  if (OFFICE_INLINE_EXTENSIONS.includes(ext)) {
    if (!magicZip) return { target: 'external', reason: `${ext.toUpperCase()} 不是标准 OOXML 容器`, by: 'office-not-zip' }
    return { target: 'viewer', plugin: 'office', by: 'ext-office' }
  }

  // 2) 老 Office / WPS 私有格式：直接交外部，不进 viewer
  if (OFFICE_EXTENSIONS.includes(ext)) return { target: 'external', reason: `${ext.toUpperCase()} Office/WPS 交外部`, by: 'ext-office' }
  // EPUB 是 zip+html 容器，App 内可直接解包还原，不再外跳
  if (EPUB_EXTENSIONS.includes(ext)) {
    if (!magicZip) return { target: 'external', reason: 'EPUB 不是标准 zip 容器', by: 'epub-not-zip' }
    return { target: 'viewer', plugin: 'epub', by: 'ext-epub' }
  }
  if (BINARY_UNREADABLE.includes(ext)) return { target: 'external', reason: `${ext.toUpperCase()} 本机无解码器`, by: 'ext-unreadable' }
  if (ARCHIVE_EXTENSIONS.includes(ext)) return { target: 'external', reason: `${ext.toUpperCase()} 压缩包交外部`, by: 'ext-archive' }

  // 3) 魔数是 Office 容器但扩展名伪装成内置类：交外部，不冒险渲染
  if (ext === 'pdf' && !magicPdf && (magicZip || magicOle)) return { target: 'external', reason: '扩展名 pdf 但内容是 Office 容器', by: 'magic-conflict' }
  if (isImageFile(name) && !magicImg && (magicZip || magicOle)) return { target: 'external', reason: '图片扩展名但内容是 Office 容器', by: 'magic-conflict' }

  // 4) 内置类扩展名：先按扩展名分派
  let want: 'pdf' | 'image' | 'text' | '' = ''
  if (ext === 'pdf' || magicPdf) want = 'pdf'
  else if (isImageFile(name) || magicImg) want = 'image'
  else if (isTextFile(name)) want = 'text'

  // 5) 不认识的扩展名 + 魔数是文本 → 按文本兜底
  if (!want && head.length > 0 && !magicZip && !magicOle) want = 'text'
  if (!want) return { target: 'external', reason: '无法判定且疑似二进制容器', by: 'fallback' }

  // 6) 库能力探测二次确认：不只看「文件在」，要看「能不能渲染」
  const probeFile = new File([blob], name, { type: blob.type })
  const ok = await isPreviewSupported(probeFile as any, plugins)
  if (!ok) return { target: 'external', reason: `库判定 ${want} 虽匹配但插件无法渲染`, by: 'capability' }

  return { target: 'viewer', plugin: want, by: ext || 'magic' }
}
