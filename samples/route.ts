import * as pdfjs from 'pdfjs-dist'
import workerSrc from 'pdfjs-dist/build/pdf.worker.min.mjs?url'
import { createViewer, pdfPlugin, imagePlugin, textPlugin, type FileViewer } from '@open-file-viewer/core'
import '@open-file-viewer/core/style.css'
import { resolveRoute, type Route } from '../src/lib/route'

export { resolveRoute, type Route }

pdfjs.GlobalWorkerOptions.workerSrc = workerSrc

const logEl = document.getElementById('log')!
const boxEl = document.getElementById('box')!
const log = (s: string) => { logEl.textContent += '\n' + s }

const plugins = [pdfPlugin({ pdfjs, workerSrc }), imagePlugin(), textPlugin()]

// 分派实现已提升为生产模块 src/lib/route.ts；小样只保留样本与渲染预览。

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
    const route = await resolveRoute(file, file.name)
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
