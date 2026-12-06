import * as pdfjs from 'pdfjs-dist'
import workerSrc from 'pdfjs-dist/build/pdf.worker.min.mjs?url'
import {
  createViewer,
  isPreviewSupported,
  pdfPlugin,
  imagePlugin,
  textPlugin,
  type FileViewer,
} from '@open-file-viewer/core'
import '@open-file-viewer/core/style.css'
import { extensionOf, isImageFile, isTextFile, sniffImageMime } from '../src/lib/filetypes'

pdfjs.GlobalWorkerOptions.workerSrc = workerSrc

const logEl = document.getElementById('log')!
const boxEl = document.getElementById('box')!
const log = (s: string) => { logEl.textContent += '\n' + s }

const plugins = [pdfPlugin({ pdfjs, workerSrc }), imagePlugin(), textPlugin()]

// 与 src/FormatReader.tsx 的 EXTERNAL_EXTENSIONS 对齐（1.0 不内置渲染）
const OFFICE_EXT = ['docx', 'doc', 'docm', 'pptx', 'ppt', 'pptm', 'xlsx', 'xls', 'xlsm', 'xlsb', 'rtf', 'odt', 'odp', 'ods', 'pages', 'numbers', 'key', 'wps', 'et', 'dps']
const ARCHIVE_EXT = ['zip', 'rar', '7z', 'gz', 'tar']
const EPUB_EXT = ['epub']

export type Route =
  | { target: 'viewer'; plugin: 'pdf' | 'image' | 'text'; by: string }
  | { target: 'external'; reason: string; by: string }

/** W2 核心：入口分派。先判扩展名，再用魔数兜底/纠偏，最后过库能力探测。 */
export async function resolveRoute(file: File): Promise<Route> {
  const ext = extensionOf(file.name)
  const head = new Uint8Array(await file.slice(0, 8192).arrayBuffer())

  const magicPdf = head[0] === 0x25 && head[1] === 0x50 && head[2] === 0x44 && head[3] === 0x46
  const magicImg = sniffImageMime(head) !== null
  const magicZip = head[0] === 0x50 && head[1] === 0x4b           // PK: Office/zip/epub 容器
  const magicOle = head[0] === 0xd0 && head[1] === 0xcf && head[2] === 0x11 && head[3] === 0xe0

  // 1) 扩展名明确属于外部类：直接交外部，不进 viewer
  if (OFFICE_EXT.includes(ext)) return { target: 'external', reason: `${ext.toUpperCase()} Office/WPS 交外部`, by: 'ext-office' }
  if (ARCHIVE_EXT.includes(ext) || EPUB_EXT.includes(ext)) return { target: 'external', reason: `${ext.toUpperCase()} 压缩包/电子书交外部`, by: 'ext-archive' }

  // 2) 魔数是 Office 容器但扩展名伪装成内置类：交外部，不冒险渲染
  if (ext === 'pdf' && !magicPdf && (magicZip || magicOle)) return { target: 'external', reason: '扩展名 pdf 但内容是 Office 容器', by: 'magic-conflict' }
  if (isImageFile(file.name) && !magicImg && (magicZip || magicOle)) return { target: 'external', reason: '图片扩展名但内容是 Office 容器', by: 'magic-conflict' }

  // 3) 内置类扩展名：先按扩展名分派
  let want: 'pdf' | 'image' | 'text' | '' = ''
  if (ext === 'pdf' || magicPdf) want = 'pdf'
  else if (isImageFile(file.name) || magicImg) want = 'image'
  else if (isTextFile(file.name)) want = 'text'

  // 4) 不认识的扩展名 + 魔数是文本 → 按文本兜底
  if (!want && head.length > 0 && !magicZip && !magicOle) want = 'text'

  if (!want) return { target: 'external', reason: '无法判定且疑似二进制容器', by: 'fallback' }

  // 5) 库能力探测二次确认（能力探测原则：不只看"文件在"，看"能不能渲染"）
  const ok = await isPreviewSupported(file as any, plugins)
  if (!ok) return { target: 'external', reason: `库判定 ${want} 虽匹配但插件无法渲染`, by: 'capability' }

  return { target: 'viewer', plugin: want, by: ext || 'magic' }
}

// ---- 小样样本 ----
const mkText = (name: string, body: string, type = 'text/plain') => new File([body], name, { type })
const mkPdf = () => new File(['%PDF-1.4\n1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj\n2 0 obj<</Type/Pages/Kids[3 0 R]/Count 1>>endobj\n3 0 obj<</Type/Page/Parent 2 0 R/MediaBox[0 0 300 200]>>endobj\ntrailer<</Root 1 0 R>>\n%%EOF'], 'sample.pdf', { type: 'application/pdf' })

const samples: Array<[string, () => File, 'viewer' | 'external']> = [
  ['pdf', mkPdf, 'viewer'],
  ['图片', () => { const c = document.createElement('canvas'); c.width = 8; c.height = 8; return new File([''], 'sample.png', { type: 'image/png' }) }, 'viewer'],
  ['txt', () => mkText('sample.txt', '中文 ABC'), 'viewer'],
  ['md', () => mkText('sample.md', '# 标题', 'text/markdown'), 'viewer'],
  ['csv', () => mkText('sample.csv', '课程,分数', 'text/csv'), 'viewer'],
  ['docx', () => new File(['PK\x03\x04fake'], 'sample.docx', { type: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' }), 'external'],
  ['xlsx', () => new File(['PK\x03\x04fake'], 'sample.xlsx', { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' }), 'external'],
  ['pptx', () => new File(['PK\x03\x04fake'], 'sample.pptx', { type: 'application/vnd.openxmlformats-officedocument.presentationml.presentation' }), 'external'],
  ['wps', () => new File(['\xd0\xcf\x11\xe0fake'], 'sample.wps', { type: 'application/octet-stream' }), 'external'],
  ['rar', () => new File(['Rar!\x1a\x07'], 'sample.rar', { type: 'application/vnd.rar' }), 'external'],
  ['zip', () => new File(['PK\x03\x04fake'], 'sample.zip', { type: 'application/zip' }), 'external'],
  ['epub', () => new File(['PK\x03\x04fake'], 'sample.epub', { type: 'application/epub+zip' }), 'external'],
  ['伪装docx为pdf', () => new File(['PK\x03\x04fake'], 'fake.pdf', { type: 'application/pdf' }), 'external'],
]

let viewer: FileViewer | null = null

async function runAll() {
  logEl.textContent = ''
  log('running...')
  const results: Array<{ label: string; route: Route; expect: string; pass: boolean }> = []
  for (const [label, make, expect] of samples) {
    const file = make()
    const route = await resolveRoute(file)
    const pass = route.target === expect
    results.push({ label, route, expect, pass })
    log(`CASE ${label}: expect=${expect} got=${route.target} via=${route.by} reason=${route.reason || route.plugin || ''} ${pass ? 'PASS' : 'FAIL'}`)
  }
  const allPass = results.every(r => r.pass)
  log('VERDICT=' + (allPass ? 'PASS' : 'FAIL'))
  ;(window as any).__ROUTE_RESULTS__ = results
}

async function previewPdf() {
  const file = mkPdf()
  const route = await resolveRoute(file)
  log(`PREVIEW route=${route.target}/${'plugin' in route ? route.plugin : route.reason}`)
  if (route.target !== 'viewer') return
  boxEl.innerHTML = ''
  viewer = createViewer({ container: boxEl, file, fileName: file.name, mimeType: file.type, width: '100%', height: 480, toolbar: true, plugins }) as FileViewer
}

document.getElementById('b-run')!.addEventListener('click', () => { void runAll() })
document.getElementById('b-pdf')!.addEventListener('click', () => { void previewPdf() })
log('ready.')
