/**
 * 入口分派（W3 生产实现）。
 *
 * 事实源：docs/DEV/05-技术储备清单.md 第 7 节 —— W2 小样 13/13 桌面验证通过的
 * 四步顺序：扩展名先验 → 魔数纠偏 → 内置类分派 → 库能力探测。
 *
 * 与 W1 的差别：W1 把所有文件塞给 viewer，靠 onUnsupported 兜底；
 * 这里在进阅读器之前先分流，Office / 压缩包根本不进渲染层，
 * 避免「改名的 docx」因 zip 魔数命中文本插件而白屏或崩溃。
 */
import * as pdfjs from 'pdfjs-dist'
import workerSrc from 'pdfjs-dist/build/pdf.worker.min.mjs?url'
import { isPreviewSupported, pdfPlugin, imagePlugin, textPlugin } from '@open-file-viewer/core'
import { extensionOf, isImageFile, isTextFile, sniffImageMime } from './filetypes'

pdfjs.GlobalWorkerOptions.workerSrc = workerSrc

const plugins = [pdfPlugin({ pdfjs, workerSrc }), imagePlugin(), textPlugin()]

/** 与 src/FormatReader.tsx 的 EXTERNAL_EXTENSIONS 对齐：1.0 不内置渲染 */
export const OFFICE_EXTENSIONS = ['docx', 'doc', 'docm', 'pptx', 'ppt', 'pptm', 'xlsx', 'xls', 'xlsm', 'xlsb', 'rtf', 'odt', 'odp', 'ods', 'pages', 'numbers', 'key', 'wps', 'et', 'dps']
export const ARCHIVE_EXTENSIONS = ['zip', 'rar', '7z', 'gz', 'tar']
export const EPUB_EXTENSIONS = ['epub']

export type Route =
  | { target: 'viewer'; plugin: 'pdf' | 'image' | 'text'; by: string }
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

  // 1) 扩展名明确属于外部类：直接交外部，不进 viewer
  if (OFFICE_EXTENSIONS.includes(ext)) return { target: 'external', reason: `${ext.toUpperCase()} Office/WPS 交外部`, by: 'ext-office' }
  if (ARCHIVE_EXTENSIONS.includes(ext) || EPUB_EXTENSIONS.includes(ext)) return { target: 'external', reason: `${ext.toUpperCase()} 压缩包/电子书交外部`, by: 'ext-archive' }

  // 2) 魔数是 Office 容器但扩展名伪装成内置类：交外部，不冒险渲染
  if (ext === 'pdf' && !magicPdf && (magicZip || magicOle)) return { target: 'external', reason: '扩展名 pdf 但内容是 Office 容器', by: 'magic-conflict' }
  if (isImageFile(name) && !magicImg && (magicZip || magicOle)) return { target: 'external', reason: '图片扩展名但内容是 Office 容器', by: 'magic-conflict' }

  // 3) 内置类扩展名：先按扩展名分派
  let want: 'pdf' | 'image' | 'text' | '' = ''
  if (ext === 'pdf' || magicPdf) want = 'pdf'
  else if (isImageFile(name) || magicImg) want = 'image'
  else if (isTextFile(name)) want = 'text'

  // 4) 不认识的扩展名 + 魔数是文本 → 按文本兜底
  if (!want && head.length > 0 && !magicZip && !magicOle) want = 'text'
  if (!want) return { target: 'external', reason: '无法判定且疑似二进制容器', by: 'fallback' }

  // 5) 库能力探测二次确认：不只看「文件在」，要看「能不能渲染」
  const probeFile = new File([blob], name, { type: blob.type })
  const ok = await isPreviewSupported(probeFile as any, plugins)
  if (!ok) return { target: 'external', reason: `库判定 ${want} 虽匹配但插件无法渲染`, by: 'capability' }

  return { target: 'viewer', plugin: want, by: ext || 'magic' }
}
