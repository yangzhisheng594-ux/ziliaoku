import * as pdfjs from 'pdfjs-dist'
import pdfWorker from 'pdfjs-dist/build/pdf.worker.min.mjs?url'
import { extensionOf, isImageFile, isTextFile } from './filetypes'

pdfjs.GlobalWorkerOptions.workerSrc = pdfWorker

const COVER_WIDTH = 360
const COVER_HEIGHT = 520
const MAX_PARSE_BYTES = 24 * 1024 * 1024
const MAX_TEXT_BYTES = 64 * 1024

const DOCX_EXTENSIONS = new Set(['docx', 'docm', 'dotx'])
const PPTX_EXTENSIONS = new Set(['pptx', 'pptm', 'ppsx'])
const SHEET_EXTENSIONS = new Set(['xlsx', 'xlsm', 'xlsb'])
const EPUB_EXTENSIONS = new Set(['epub'])
const ARCHIVE_EXTENSIONS = new Set(['zip', 'rar', '7z', 'tar', 'gz'])
const LEGACY_EXTENSIONS = new Set([
  'doc', 'dot', 'ppt', 'pps', 'xls', 'wps', 'et', 'dps', 'rtf',
  'odt', 'ods', 'odp', 'pages', 'numbers', 'key',
  'mobi', 'azw', 'azw3', 'fb2', 'caj', 'ofd', 'djvu', 'chm', 'xmind', 'mmap',
])

export type CoverKind = 'image' | 'pdf' | 'docx' | 'pptx' | 'sheet' | 'epub' | 'text' | 'archive' | 'other'

const ACCENTS: Record<CoverKind, string> = {
  image: '#8A6A4B',
  pdf: '#C9553F',
  docx: '#356FA8',
  pptx: '#C26A32',
  sheet: '#2E7D5B',
  epub: '#7960A6',
  text: '#5C6570',
  archive: '#8C713F',
  other: '#4E5A66',
}

function kindLabel(kind: CoverKind, extension: string) {
  if (kind === 'text') return 'TEXT'
  if (kind === 'archive') return '压缩包'
  if (kind === 'other') return '文件'
  return (extension || kind).toUpperCase().slice(0, 5)
}

export function coverKindOf(name: string, type?: string | null): CoverKind {
  const extension = extensionOf(name)
  const mime = (type ?? '').toLowerCase()
  if (isImageFile(name, mime)) return 'image'
  if (extension === 'pdf' || mime === 'application/pdf') return 'pdf'
  if (DOCX_EXTENSIONS.has(extension) || mime.includes('wordprocessingml') || mime === 'application/msword') return 'docx'
  if (PPTX_EXTENSIONS.has(extension) || mime.includes('presentationml') || mime === 'application/vnd.ms-powerpoint') return 'pptx'
  if (SHEET_EXTENSIONS.has(extension) || mime.includes('spreadsheetml') || mime === 'application/vnd.ms-excel') return 'sheet'
  if (EPUB_EXTENSIONS.has(extension) || mime === 'application/epub+zip') return 'epub'
  if (ARCHIVE_EXTENSIONS.has(extension)) return 'archive'
  if (LEGACY_EXTENSIONS.has(extension)) return 'other'
  if (isTextFile(name, mime) || ['txt', 'md', 'markdown', 'csv', 'tsv', 'json', 'yaml', 'yml', 'xml', 'html', 'htm', 'log', 'ini', 'srt', 'vtt', 'ass', 'tex'].includes(extension)) return 'text'
  return 'other'
}

export function documentCanPreview(name: string, type?: string | null) {
  return !['archive', 'other'].includes(coverKindOf(name, type))
}

function canvasToJpeg(canvas: HTMLCanvasElement) {
  return new Promise<Blob | null>(resolve => canvas.toBlob(resolve, 'image/jpeg', 0.84))
}

function createCanvas() {
  const canvas = document.createElement('canvas')
  canvas.width = COVER_WIDTH
  canvas.height = COVER_HEIGHT
  return canvas
}

function drawCover(source: CanvasImageSource, sourceWidth: number, sourceHeight: number) {
  const canvas = createCanvas()
  const context = canvas.getContext('2d')
  if (!context) return canvasToJpeg(canvas)
  const scale = Math.max(COVER_WIDTH / sourceWidth, COVER_HEIGHT / sourceHeight)
  const width = sourceWidth * scale
  const height = sourceHeight * scale
  context.fillStyle = '#ffffff'
  context.fillRect(0, 0, COVER_WIDTH, COVER_HEIGHT)
  context.drawImage(source, (COVER_WIDTH - width) / 2, (COVER_HEIGHT - height) / 2, width, height)
  return canvasToJpeg(canvas)
}

function cleanTitle(name: string) {
  const base = (name.split(/[/\\]/).pop() ?? name).replace(/\.[^.]+$/, '').trim()
  return base || '未命名资料'
}

function wrapLines(context: CanvasRenderingContext2D, text: string, maxWidth: number, maxLines: number) {
  const lines: string[] = []
  let current = ''
  for (const char of Array.from(text.replace(/\s+/g, ' ').trim())) {
    const next = current + char
    if (current && context.measureText(next).width > maxWidth) {
      lines.push(current)
      current = char
      if (lines.length >= maxLines) break
    } else current = next
  }
  if (current && lines.length < maxLines) lines.push(current)
  return lines
}

function clipLine(context: CanvasRenderingContext2D, text: string, maxWidth: number) {
  let value = text.replace(/\s+/g, ' ').trim()
  if (context.measureText(value).width <= maxWidth) return value
  while (value.length > 1 && context.measureText(`${value}…`).width > maxWidth) value = value.slice(0, -1)
  return `${value}…`
}

function drawBase(context: CanvasRenderingContext2D, accent: string) {
  context.fillStyle = '#FBF8F3'
  context.fillRect(0, 0, COVER_WIDTH, COVER_HEIGHT)
  context.fillStyle = accent
  context.fillRect(0, 0, COVER_WIDTH, 7)
  context.globalAlpha = 0.055
  context.fillStyle = accent
  context.beginPath()
  context.arc(COVER_WIDTH + 18, 92, 128, 0, Math.PI * 2)
  context.fill()
  context.globalAlpha = 1
}

function drawBadge(context: CanvasRenderingContext2D, accent: string, label: string) {
  context.fillStyle = accent
  context.fillRect(24, 26, Math.max(58, label.length * 8 + 20), 25)
  context.fillStyle = '#fff'
  context.font = '700 10px "Noto Sans SC", "PingFang SC", sans-serif'
  context.textBaseline = 'middle'
  context.fillText(label, 34, 39)
}

function drawTitle(context: CanvasRenderingContext2D, title: string) {
  context.fillStyle = '#2D3035'
  context.font = '600 25px "Noto Sans SC", "PingFang SC", sans-serif'
  context.textBaseline = 'top'
  const lines = wrapLines(context, title, 300, 2)
  lines.forEach((line, index) => context.fillText(line, 24, 76 + index * 34))
}

function drawPaper(context: CanvasRenderingContext2D, top: number, height: number, lines: string[], accent: string) {
  context.fillStyle = '#FFFFFF'
  context.fillRect(24, top, 312, height)
  context.strokeStyle = '#E8E3DA'
  context.lineWidth = 1
  context.strokeRect(24.5, top + 0.5, 311, height - 1)
  context.fillStyle = accent
  context.fillRect(24, top, 4, height)
  context.font = '400 13px "Noto Sans SC", "PingFang SC", sans-serif'
  context.textBaseline = 'top'
  context.fillStyle = '#555B61'
  const visible = lines.slice(0, Math.floor((height - 28) / 24))
  visible.forEach((line, index) => context.fillText(clipLine(context, line, 276), 42, top + 18 + index * 24))
  if (!visible.length) {
    context.fillStyle = '#9A9FA4'
    context.fillText('文件内容为空，打开后可查看', 42, top + 20)
  }
}

function drawFooter(context: CanvasRenderingContext2D, course?: string) {
  context.fillStyle = '#98958D'
  context.font = '400 10px "Noto Sans SC", "PingFang SC", sans-serif'
  context.textBaseline = 'alphabetic'
  context.fillText('资料哭 · 本地预览', 24, 490)
  if (course) context.fillText(clipLine(context, course, 190), 170, 490)
}

function drawTextCover(title: string, extension: string, kind: CoverKind, lines: string[], course?: string) {
  const canvas = createCanvas()
  const context = canvas.getContext('2d')
  if (!context) return canvasToJpeg(canvas)
  const accent = ACCENTS[kind]
  drawBase(context, accent)
  drawBadge(context, accent, kindLabel(kind, extension))
  drawTitle(context, title)
  drawPaper(context, 158, 282, lines, accent)
  drawFooter(context, course)
  return canvasToJpeg(canvas)
}

function drawSlideCover(title: string, extension: string, lines: string[], course?: string) {
  const canvas = createCanvas()
  const context = canvas.getContext('2d')
  if (!context) return canvasToJpeg(canvas)
  const accent = ACCENTS.pptx
  drawBase(context, accent)
  drawBadge(context, accent, (extension || 'pptx').toUpperCase())
  drawTitle(context, title)
  context.fillStyle = '#E9EDF2'
  context.fillRect(18, 158, 324, 244)
  context.fillStyle = '#FFFFFF'
  context.fillRect(24, 164, 312, 230)
  context.fillStyle = accent
  context.fillRect(24, 164, 312, 7)
  context.fillStyle = '#2D3035'
  context.font = '600 17px "Noto Sans SC", "PingFang SC", sans-serif'
  const slideLines = lines.length ? lines : ['（这一页没有文字，打开可看版式）']
  context.fillText(clipLine(context, slideLines[0], 276), 42, 190)
  context.fillStyle = '#555B61'
  context.font = '400 12px "Noto Sans SC", "PingFang SC", sans-serif'
  slideLines.slice(1, 7).forEach((line, index) => {
    context.fillText(`• ${clipLine(context, line, 264)}`, 42, 224 + index * 23)
  })
  drawFooter(context, course)
  return canvasToJpeg(canvas)
}

function drawSheetCover(title: string, extension: string, rows: unknown[][], course?: string) {
  const canvas = createCanvas()
  const context = canvas.getContext('2d')
  if (!context) return canvasToJpeg(canvas)
  const accent = ACCENTS.sheet
  drawBase(context, accent)
  drawBadge(context, accent, (extension || 'xlsx').toUpperCase())
  drawTitle(context, title)
  const bodyTop = 158
  const cellWidth = 74
  const tableWidth = cellWidth * 4
  context.fillStyle = '#FFFFFF'
  context.fillRect(24, bodyTop, tableWidth, 260)
  const visibleRows = rows.slice(0, 9)
  context.font = '400 9px "Noto Sans SC", "PingFang SC", sans-serif'
  context.textBaseline = 'middle'
  visibleRows.forEach((row, rowIndex) => {
    const y = bodyTop + rowIndex * 28
    context.fillStyle = rowIndex === 0 ? '#EAF3EE' : '#FFFFFF'
    context.fillRect(24, y, tableWidth, 28)
    context.strokeStyle = '#E3E9E4'
    context.strokeRect(24.5, y + 0.5, tableWidth - 1, 27)
    for (let column = 0; column < 4; column += 1) {
      const value = String(row?.[column] ?? '')
      context.fillStyle = rowIndex === 0 ? '#2E7D5B' : '#555B61'
      context.fillText(clipLine(context, value, cellWidth - 12), 30 + column * cellWidth, y + 14)
    }
  })
  if (!visibleRows.length) {
    context.fillStyle = '#9A9FA4'
    context.font = '400 12px "Noto Sans SC", sans-serif'
    context.fillText('这个工作表没有可预览的内容', 40, 210)
  }
  drawFooter(context, course)
  return canvasToJpeg(canvas)
}

function drawArchiveCover(title: string, extension: string, course?: string) {
  const canvas = createCanvas()
  const context = canvas.getContext('2d')
  if (!context) return canvasToJpeg(canvas)
  const accent = ACCENTS.archive
  drawBase(context, accent)
  drawBadge(context, accent, '压缩包')
  drawTitle(context, title)
  context.fillStyle = '#E6DDCB'
  context.fillRect(74, 230, 170, 142)
  context.fillStyle = '#F4EFE5'
  context.fillRect(82, 238, 170, 142)
  context.fillStyle = '#FFFFFF'
  context.fillRect(90, 246, 170, 142)
  context.fillStyle = accent
  context.fillRect(90, 246, 170, 6)
  context.fillStyle = '#7B6846'
  context.font = '700 38px "Noto Sans SC", sans-serif'
  context.textAlign = 'center'
  context.fillText((extension || 'FILE').toUpperCase().slice(0, 4), 175, 320)
  context.textAlign = 'left'
  context.fillStyle = '#8D816C'
  context.font = '400 11px "Noto Sans SC", sans-serif'
  context.fillText('打开后可查看包内文件', 104, 356)
  drawFooter(context, course)
  return canvasToJpeg(canvas)
}

function drawGenericCover(title: string, extension: string, course?: string) {
  const canvas = createCanvas()
  const context = canvas.getContext('2d')
  if (!context) return canvasToJpeg(canvas)
  const accent = ACCENTS.other
  drawBase(context, accent)
  drawBadge(context, accent, (extension || 'FILE').toUpperCase().slice(0, 5))
  drawTitle(context, title)
  context.globalAlpha = 0.12
  context.fillStyle = accent
  context.beginPath()
  context.arc(180, 310, 86, 0, Math.PI * 2)
  context.fill()
  context.globalAlpha = 1
  context.fillStyle = accent
  context.font = '700 46px "Noto Sans SC", sans-serif'
  context.textAlign = 'center'
  context.fillText((extension || 'FILE').toUpperCase().slice(0, 4), 180, 326)
  context.textAlign = 'left'
  context.fillStyle = '#8D816C'
  context.font = '400 11px "Noto Sans SC", sans-serif'
  context.fillText('打开后查看资料', 136, 366)
  drawFooter(context, course)
  return canvasToJpeg(canvas)
}

function textLines(text: string) {
  return text.replace(/\r/g, '').split('\n')
    .map(line => line.replace(/[ \t]+/g, ' ').trim())
    .filter(Boolean)
    .slice(0, 14)
}

async function drawPdfCover(file: Blob) {
  try {
    const pdf = await pdfjs.getDocument({ data: new Uint8Array(await file.arrayBuffer()) }).promise
    const page = await pdf.getPage(1)
    const base = page.getViewport({ scale: 1 })
    const viewport = page.getViewport({ scale: Math.min(COVER_WIDTH / base.width, COVER_HEIGHT / base.height) })
    const canvas = document.createElement('canvas')
    canvas.width = Math.ceil(viewport.width)
    canvas.height = Math.ceil(viewport.height)
    const context = canvas.getContext('2d')
    if (!context) return null
    await page.render({ canvas, canvasContext: context, viewport }).promise
    const cover = await drawCover(canvas, canvas.width, canvas.height)
    await pdf.destroy()
    return cover
  } catch { return null }
}

export async function createDocumentCover(file: Blob, name?: string, course?: string): Promise<Blob | null> {
  const fileName = name || (file as File).name || '未命名资料'
  const extension = extensionOf(fileName)
  const kind = coverKindOf(fileName, file.type)
  const fallback = () => kind === 'archive'
    ? drawArchiveCover(cleanTitle(fileName), extension, course)
    : kind === 'other'
      ? drawGenericCover(cleanTitle(fileName), extension, course)
      : drawTextCover(cleanTitle(fileName), extension, kind, [], course)

  // 图片和 PDF 直接截第一页/第一张，和相册里的照片保持一致。
  if (kind === 'image') {
    try {
      const image = await createImageBitmap(file)
      const cover = await drawCover(image, image.width, image.height)
      image.close()
      return cover
    } catch { return fallback() }
  }
  if (kind === 'pdf') return await drawPdfCover(file) ?? fallback()
  if (kind === 'archive' || kind === 'other') return fallback()
  if (file.size > MAX_PARSE_BYTES) return fallback()

  try {
    if (kind === 'text') {
      return drawTextCover(cleanTitle(fileName), extension, kind, textLines(await file.slice(0, MAX_TEXT_BYTES).text()), course)
    }
    if (kind === 'docx') {
      const mammoth = await import('mammoth/mammoth.browser')
      const html = await mammoth.convertToHtml({ arrayBuffer: await file.arrayBuffer() })
      const document = new DOMParser().parseFromString(html.value, 'text/html')
      return drawTextCover(cleanTitle(fileName), extension, kind, textLines(document.body.textContent ?? ''), course)
    }
    if (kind === 'pptx') {
      const JSZip = (await import('jszip')).default
      const zip = await JSZip.loadAsync(await file.arrayBuffer())
      const slide = zip.file('ppt/slides/slide1.xml')
      const xml = slide ? await slide.async('text') : ''
      const text = [...xml.matchAll(/<a:t>([\s\S]*?)<\/a:t>/g)]
        .map(match => match[1].replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'"))
        .filter(Boolean)
      return drawSlideCover(cleanTitle(fileName), extension, textLines(text.join('\n')), course)
    }
    if (kind === 'sheet') {
      const XLSX = await import('xlsx')
      const workbook = XLSX.read(await file.arrayBuffer(), { type: 'array' })
      const sheet = workbook.Sheets[workbook.SheetNames[0]]
      const rows = sheet ? XLSX.utils.sheet_to_json<unknown[]>(sheet, { header: 1, raw: false, defval: '' }) : []
      return drawSheetCover(cleanTitle(fileName), extension, rows, course)
    }
    if (kind === 'epub') {
      const JSZip = (await import('jszip')).default
      const zip = await JSZip.loadAsync(await file.arrayBuffer())
      const entry = Object.keys(zip.files).find(path => /\.(xhtml|html|htm)$/i.test(path) && !/(nav|toc|cover)/i.test(path))
      const html = entry ? await zip.file(entry)?.async('text') : ''
      const document = new DOMParser().parseFromString(html ?? '', 'text/html')
      document.querySelectorAll('script,style').forEach(node => node.remove())
      return drawTextCover(cleanTitle(fileName), extension, kind, textLines(document.body.textContent ?? ''), course)
    }
  } catch { /* 解析失败就退回设计封面 */ }
  return fallback()
}

export async function createCourseDocumentCover(file: Blob): Promise<Blob | null> {
  try {
    const pdf = await pdfjs.getDocument({ data: new Uint8Array(await file.arrayBuffer()) }).promise
    const page = await pdf.getPage(1)
    const base = page.getViewport({ scale: 1 })
    const scale = Math.min(960 / base.width, 540 / base.height)
    const viewport = page.getViewport({ scale })
    const canvas = document.createElement('canvas')
    canvas.width = Math.ceil(viewport.width)
    canvas.height = Math.ceil(viewport.height)
    const context = canvas.getContext('2d')
    if (!context) return null
    context.fillStyle = '#ffffff'
    context.fillRect(0, 0, canvas.width, canvas.height)
    await page.render({ canvas, canvasContext: context, viewport }).promise
    const cover = await canvasToJpeg(canvas)
    await pdf.destroy()
    return cover
  } catch { return null }
}
