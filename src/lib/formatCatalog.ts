/**
 * 格式清单的唯一事实源（route 判定与设置页展示都从这里取）。
 *
 * 为什么单独拆一个文件：route.ts 会 import pdfjs / @open-file-viewer，
 * 设置页如果直接 import 它，会把整个 PDF 引擎打进设置页 bundle。
 * 这里只有字符串数组，谁都能安全引用，也就不会再出现「设置页说能开、
 * 点开是白屏」的两份清单打架。
 */

/** OOXML 家族：zip + XML，App 内直接还原版式（docx-preview / pptx-renderer / SheetJS）。 */
export const OFFICE_INLINE_EXTENSIONS = [
  'docx', 'docm', 'dotx',
  'pptx', 'pptm', 'ppsx',
  'xlsx', 'xlsm', 'xlsb',
]

/** 老二进制 Office + WPS/苹果办公套件私有格式：浏览器解不了，交给系统里的应用。 */
export const OFFICE_EXTERNAL_EXTENSIONS = [
  'doc', 'dot', 'ppt', 'pps', 'xls',
  'rtf', 'odt', 'ods', 'odp',
  'pages', 'numbers', 'key', 'wps', 'et', 'dps',
]

export const ARCHIVE_EXTENSIONS = ['zip', 'rar', '7z', 'gz', 'tar']
export const EPUB_EXTENSIONS = ['epub']

/** 本机没有解码器的二进制阅读格式：不做文本兜底，直接说明打不开，免得一屏乱码。 */
export const BINARY_UNREADABLE = ['mobi', 'azw', 'azw3', 'fb2', 'caj', 'ofd', 'djvu', 'chm', 'xmind', 'mmap']

/** 本身就是纯文本、只是扩展名冷门的格式：按文本直出即可，不额外引依赖。 */
export const PLAIN_TEXT_EXTENSIONS = ['srt', 'vtt', 'ass', 'tex']
