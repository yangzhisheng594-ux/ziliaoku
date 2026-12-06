import * as pdfjs from 'pdfjs-dist'
import workerSrc from 'pdfjs-dist/build/pdf.worker.min.mjs?url'
import {
  createViewer,
  pdfPlugin,
  imagePlugin,
  textPlugin,
  type PreviewInstance,
  type PreviewContext,
  type FileViewer,
} from '@open-file-viewer/core'
import '@open-file-viewer/core/style.css'

pdfjs.GlobalWorkerOptions.workerSrc = workerSrc

const logEl = document.getElementById('log')!
const boxEl = document.getElementById('box')!
const log = (s: string) => { logEl.textContent += '\n' + s }

const plugins = [
  pdfPlugin({ pdfjs, workerSrc }),
  imagePlugin(),
  textPlugin(),
]

let viewer: FileViewer | null = null

const mkText = (name: string, body: string, type = 'text/plain') =>
  new File([body], name, { type })

const mkPng = async () => {
  const c = document.createElement('canvas')
  c.width = 600; c.height = 400
  const ctx = c.getContext('2d')!
  ctx.fillStyle = '#ffffff'; ctx.fillRect(0, 0, 600, 400)
  ctx.fillStyle = '#2e7be9'; ctx.font = '40px sans-serif'
  ctx.fillText('W1 PNG sample', 60, 120)
  const blob = await new Promise<Blob>(r => c.toBlob(b => r(b!), 'image/png'))
  return new File([blob], 'sample.png', { type: 'image/png' })
}

// 最小合法 PDF（1 页空白），只验证 pdfPlugin 能渲染
const mkPdf = () => {
  const s = '%PDF-1.4\n1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj\n2 0 obj<</Type/Pages/Kids[3 0 R]/Count 1>>endobj\n3 0 obj<</Type/Page/Parent 2 0 R/MediaBox[0 0 300 200]>>endobj\ntrailer<</Root 1 0 R>>\n%%EOF'
  return new File([s], 'sample.pdf', { type: 'application/pdf' })
}

const render = async (label: string, file: File) => {
  log(`\n[${label}] start name=${file.name} size=${file.size} type=${file.type}`)
  boxEl.innerHTML = ''
  viewer = null
  try {
    viewer = createViewer({
      container: boxEl,
      file,
      fileName: file.name,
      mimeType: file.type,
      width: '100%',
      height: 560,
      toolbar: true,
      plugins,
      onLoad: (f: PreviewFile) => log(`[${label}] onLoad ok: ${JSON.stringify(f).slice(0, 160)}`),
      onError: (e: Error) => log(`[${label}] onError: ${e.message}`),
      onUnsupported: (f: PreviewFile) => log(`[${label}] onUnsupported: ${f.name}`),
    }) as FileViewer
    log(`[${label}] viewer created`)
  } catch (e) {
    log(`[${label}] THROW: ${(e as Error).message}`)
  }
}

const bind = (id: string, label: string, make: () => File | Promise<File>) => {
  document.getElementById(id)!.addEventListener('click', async () => {
    document.querySelectorAll('button').forEach(b => b.classList.remove('on'))
    ;(document.getElementById(id) as HTMLElement).classList.add('on')
    render(label, await make())
  })
}

bind('b-pdf', 'PDF', mkPdf)
bind('b-png', 'PNG', mkPng)
bind('b-txt', 'TXT', () => mkText('sample.txt', 'W1 小样\n中文测试 ABC 123'))
bind('b-md', 'MD', () => mkText('sample.md', '# W1 小样\n\n- 中文\n- Markdown', 'text/markdown'))
bind('b-csv', 'CSV', () => mkText('sample.csv', '课程,分数\n数学,90\n英语,85', 'text/csv'))
bind('b-docx', 'DOCX', () => mkText('sample.docx', 'not a real docx', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'))

log('ready. plugins=' + plugins.map(p => p.name).join(','))
