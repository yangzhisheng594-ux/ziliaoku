/**
 * 文件类型判定（全端单一来源）。
 *
 * 乱码问题的根因：只信任「声明类型」。
 * 安卓的 ContentProvider 对不少文件返回 null / application/octet-stream，
 * Tauri 桌面端也只按扩展名硬编码了 pdf/png/jpg 三种，
 * 于是照片被当成二进制文本塞进 <pre>，屏幕上就是一屏乱码。
 *
 * 规则（顺序固定）：
 *   1. 扩展名优先（用户看到的后缀才是他心里的类型）
 *   2. 扩展名不认识时，嗅探文件头（PNG/JPEG/GIF/WEBP/BMP/HEIC/AVIF/TIFF）
 *   3. 都不行才退回声明类型
 */

export const MIME_BY_EXTENSION: Record<string, string> = {
  pdf: 'application/pdf',
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  jfif: 'image/jpeg',
  pjpeg: 'image/jpeg',
  webp: 'image/webp',
  gif: 'image/gif',
  bmp: 'image/bmp',
  avif: 'image/avif',
  heic: 'image/heic',
  heif: 'image/heif',
  tif: 'image/tiff',
  tiff: 'image/tiff',
  svg: 'image/svg+xml',
  txt: 'text/plain',
  md: 'text/markdown',
  markdown: 'text/markdown',
  csv: 'text/csv',
  tsv: 'text/tab-separated-values',
  json: 'application/json',
  xml: 'application/xml',
  yaml: 'text/yaml',
  yml: 'text/yaml',
  log: 'text/plain',
  doc: 'application/msword',
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  docm: 'application/vnd.ms-word.document.macroEnabled.12',
  dot: 'application/msword',
  dotx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.template',
  ppt: 'application/vnd.ms-powerpoint',
  pptx: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  pptm: 'application/vnd.ms-powerpoint.presentation.macroEnabled.12',
  pps: 'application/vnd.ms-powerpoint',
  ppsx: 'application/vnd.openxmlformats-officedocument.presentationml.slideshow',
  xls: 'application/vnd.ms-excel',
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  xlsm: 'application/vnd.ms-excel.sheet.macroEnabled.12',
  xlsb: 'application/vnd.ms-excel.sheet.binary.macroEnabled.12',
  wps: 'application/vnd.ms-works',
  et: 'application/vnd.ms-excel',
  dps: 'application/vnd.ms-powerpoint',
  rtf: 'application/rtf',
  odt: 'application/vnd.oasis.opendocument.text',
  ods: 'application/vnd.oasis.opendocument.spreadsheet',
  odp: 'application/vnd.oasis.opendocument.presentation',
  pages: 'application/vnd.apple.pages',
  numbers: 'application/vnd.apple.numbers',
  key: 'application/vnd.apple.keynote',
  epub: 'application/epub+zip',
  mobi: 'application/x-mobipocket-ebook',
  azw: 'application/vnd.amazon.ebook',
  azw3: 'application/vnd.amazon.ebook',
  fb2: 'application/x-fictionbook+xml',
  caj: 'application/caj',
  ofd: 'application/ofd',
  djvu: 'image/vnd.djvu',
  chm: 'application/vnd.ms-htmlhelp',
  xmind: 'application/x-xmind',
  mmap: 'application/octet-stream',
  tex: 'application/x-latex',
  srt: 'application/x-subrip',
  vtt: 'text/vtt',
  ass: 'text/x-ass',
  zip: 'application/zip',
  rar: 'application/vnd.rar',
  '7z': 'application/x-7z-compressed',
  tar: 'application/x-tar',
  gz: 'application/gzip',
  mp3: 'audio/mpeg',
  wav: 'audio/wav',
  m4a: 'audio/mp4',
  aac: 'audio/aac',
  ogg: 'audio/ogg',
  mp4: 'video/mp4',
  mov: 'video/quicktime',
  webm: 'video/webm',
}

export const IMAGE_EXTENSIONS = [
  'png', 'jpg', 'jpeg', 'jfif', 'pjpeg', 'webp', 'gif', 'bmp', 'avif', 'heic', 'heif', 'tif', 'tiff', 'svg',
]

/** 能当纯文本直出的扩展名。字幕（srt/vtt/ass）和 LaTeX（tex）本来就是一本文本，
 *  不引任何依赖就能读，所以不再外跳。 */
export const TEXT_EXTENSIONS = ['txt', 'md', 'markdown', 'csv', 'tsv', 'log', 'json', 'yaml', 'yml', 'ini', 'xml', 'html', 'htm', 'srt', 'vtt', 'ass', 'tex']

/** 系统文件选择器能选的扩展名 = 阅读器真的能显示的全部格式（与 route 的判定一致）。
 *  以前这里只列了 10 种，csv/json/yaml/webp/gif/xlsx/epub 这些明明能读却选不进来。 */
export const PICKER_EXTENSIONS = Array.from(new Set([
  // 能内嵌还原版式的
  'pdf', 'pptx', 'pptm', 'ppsx', 'docx', 'docm', 'dotx', 'xlsx', 'xlsm', 'xlsb', 'epub',
  // 只能外跳，但必须先能选进来、存进书架
  'doc', 'dot', 'ppt', 'pps', 'xls', 'wps', 'et', 'dps', 'rtf',
  'odt', 'ods', 'odp', 'pages', 'numbers', 'key',
  'mobi', 'azw', 'azw3', 'fb2', 'caj', 'ofd', 'djvu', 'chm',
  'xmind', 'mmap', 'zip', 'rar', '7z', 'tar', 'gz',
  'tex', 'srt', 'vtt', 'ass',
  ...TEXT_EXTENSIONS, ...IMAGE_EXTENSIONS,
])).sort()

/** <input type="file" accept="..."> 用的扩展名清单；图片也算课件，别再只给 PDF。 */
export const PICKER_ACCEPT = PICKER_EXTENSIONS.map(extension => `.${extension}`).join(',')

export function extensionOf(name: string): string {
  const dot = name.lastIndexOf('.')
  if (dot <= 0 || dot === name.length - 1) return ''
  return name.slice(dot + 1).toLowerCase()
}

export function mimeFromExtension(extension: string): string {
  return MIME_BY_EXTENSION[extension.toLowerCase()] ?? ''
}

/** 只认文件头，不猜内容。返回 null 表示不是已知图片。 */
export function sniffImageMime(bytes: Uint8Array): string | null {
  const at = (index: number) => bytes[index] ?? -1
  if (bytes.length >= 8 && at(0) === 0x89 && at(1) === 0x50 && at(2) === 0x4e && at(3) === 0x47) return 'image/png'
  if (bytes.length >= 3 && at(0) === 0xff && at(1) === 0xd8 && at(2) === 0xff) return 'image/jpeg'
  if (bytes.length >= 6 && at(0) === 0x47 && at(1) === 0x49 && at(2) === 0x46 && at(3) === 0x38) return 'image/gif'
  if (bytes.length >= 12 && at(0) === 0x52 && at(1) === 0x49 && at(2) === 0x46 && at(3) === 0x46
    && at(8) === 0x57 && at(9) === 0x45 && at(10) === 0x42 && at(11) === 0x50) return 'image/webp'
  if (bytes.length >= 2 && at(0) === 0x42 && at(1) === 0x4d) return 'image/bmp'
  if (bytes.length >= 4 && ((at(0) === 0x49 && at(1) === 0x49 && at(2) === 0x2a) || (at(0) === 0x4d && at(1) === 0x4d && at(2) === 0x00))) return 'image/tiff'
  const brand = bytes.length >= 12 && at(4) === 0x66 && at(5) === 0x74 && at(6) === 0x79 && at(7) === 0x70 // 'ftyp'
  if (brand) {
    const box = String.fromCharCode(at(8), at(9), at(10), at(11))
    if (['heic', 'heix', 'hevc', 'heim', 'heis', 'mif1', 'msf1'].includes(box)) return 'image/heic'
    if (['avif', 'avis'].includes(box)) return 'image/avif'
  }
  return null
}

/**
 * 解析真实 MIME。
 * @param name 文件名（用户可读名字）
 * @param declared 系统声明的类型，可能是 null / octet-stream
 * @param head 可选的文件头若干字节，用于扩展名缺失或未知时兜底
 */
export function resolveMime(name: string, declared?: string | null, head?: Uint8Array): string {
  const extension = extensionOf(name)
  const byExtension = mimeFromExtension(extension)
  if (byExtension) return byExtension
  if (head && head.length) {
    const sniffed = sniffImageMime(head)
    if (sniffed) return sniffed
  }
  const declaredClean = (declared ?? '').trim().toLowerCase()
  if (declaredClean && declaredClean !== 'application/octet-stream' && declaredClean !== 'binary/octet-stream') return declaredClean
  return 'application/octet-stream'
}

export function isImageFile(name: string, declared?: string | null): boolean {
  const extension = extensionOf(name)
  if (IMAGE_EXTENSIONS.includes(extension)) return true
  return (declared ?? '').toLowerCase().startsWith('image/')
}

/** 文本类才允许 <pre> 直出；其它一律走对应渲染器或提示，绝不把二进制当文本打印。 */
export function isTextFile(name: string, declared?: string | null): boolean {
  const extension = extensionOf(name)
  if (TEXT_EXTENSIONS.includes(extension)) return true
  if (extension) return false
  const declaredClean = (declared ?? '').toLowerCase()
  return declaredClean.startsWith('text/')
}

/** 看起来是二进制（含大量 NUL / 控制字符），用来兜住「未知后缀却是文本」和反过来两种情况。 */
export function looksBinary(bytes: Uint8Array): boolean {
  const limit = Math.min(bytes.length, 4096)
  let control = 0
  for (let index = 0; index < limit; index += 1) {
    const value = bytes[index]
    if (value === 0) return true
    if (value < 9 || (value > 13 && value < 32)) control += 1
  }
  return limit > 0 && control / limit > 0.1
}
