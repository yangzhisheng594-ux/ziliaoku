import { useEffect, useRef, useState } from 'react'
import DOMPurify from 'dompurify'
import JSZip from 'jszip'
import { Eraser, Highlighter, MousePointer2, Pen } from 'lucide-react'
import { AnnotationLayer, AnnotationControls, type AnnotationTool } from './AnnotationLayer'
import { Loading } from './Loading'

/**
 * 非 PDF 格式预览。PPTX 以列表模式纵向铺开，并在内容之上叠加批注层；
 * 批注按 documentId 绑定本机存储，与 PDF 使用同一套笔迹数据结构。
 */
export function FormatReader({ file, extension, url, documentId }: { file: Blob; extension: string; url: string; documentId: string }) {
  const container = useRef<HTMLDivElement>(null)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [tool, setTool] = useState<AnnotationTool>('select')
  const [color, setColor] = useState('#398be8')
  const [width, setWidth] = useState(2)
  const annotatable = extension === 'pptx'

  useEffect(() => {
    let active = true
    const root = container.current
    if (!root) return
    root.replaceChildren(); setError(''); setBusy(false)
    void (async () => {
      const bytes = await file.arrayBuffer()
      if (!active) return
      if (extension === 'docx') {
        // 0.8.15 真机：128KB 的 Word 用 docx-preview 渲染出来是一整片白屏（它按纸张版式绝对定位，
        // Android WebView 里量不到尺寸就全塌成 0 高）。改用 mammoth 抽内容：
        // 标题/段落/表格/图片都保留，版式不还原——手机屏幕本来就放不下 A4，能读到字最重要。
        const { convertToHtml } = await import('mammoth/mammoth.browser')
        const result = await convertToHtml({ arrayBuffer: bytes })
        if (!active) return
        const holder = document.createElement('div')
        holder.className = 'docx-html'
        holder.innerHTML = DOMPurify.sanitize(result.value || '')
        root.append(holder)
        if (!holder.textContent?.trim() && !holder.querySelector('img')) setError('这份 Word 里没有能显示出来的文字（可能是纯文本框或图表排版）')
      } else if (extension === 'pptx') {
        // 注意：给 pptx-preview 传 height 会把容器锁成单页高 + 内部滚动，
        // 表现就是"只能看到第一页"。不传 height、用 list 模式才会把所有页纵向铺开。
        const { init } = await import('pptx-preview')
        const width = Math.max(300, Math.min(root.clientWidth || (window.innerWidth - 40), 1000))
        if (!active) return
        setBusy(true)
        try {
          const viewer = init(root, { width, mode: 'list' })
          await viewer.preview(bytes)
        } finally {
          if (active) setBusy(false)
        }
      } else if (['xlsx','xls','ods','csv','tsv'].includes(extension)) {
        const XLSX = await import('xlsx')
        const book = XLSX.read(bytes)
        if (active) root.innerHTML = DOMPurify.sanitize(book.SheetNames.map(name => `<h2>${DOMPurify.sanitize(name)}</h2>${XLSX.utils.sheet_to_html(book.Sheets[name])}`).join(''))
      } else if (['epub','odt','odp','zip'].includes(extension)) {
        const zip = await JSZip.loadAsync(bytes)
        let names = Object.keys(zip.files)
        if (extension === 'epub') names = names.filter(n => /\.x?html?$/.test(n)).sort()
        else if (extension === 'odt' || extension === 'odp') names = ['content.xml']
        for (const name of names) {
          if (!active) return
          const section = document.createElement('section')
          if (extension === 'zip') section.textContent = name
          else {
            const source = await zip.file(name)!.async('string')
            if (extension === 'epub') section.innerHTML = DOMPurify.sanitize(source, { FORBID_TAGS: ['script','iframe','style'], FORBID_ATTR: ['src','href'] })
            else { const xml = new DOMParser().parseFromString(source, 'application/xml'); section.textContent = Array.from(xml.querySelectorAll('p,h')).map(n => n.textContent).join('\n') }
          }
          if (active) root.append(section)
        }
      } else if (['ppt','doc','pages','key'].includes(extension)) {
        setError('doc / ppt 旧格式不能在线预览')
      } else if (['html','htm','md','markdown','rtf','xml','json','yaml','yml','txt','log','ini','css','js','ts','py','java','c','cpp','sql'].includes(extension)) {
        const text = await file.text()
        if (active) { if (['html','htm'].includes(extension)) root.innerHTML = DOMPurify.sanitize(text, { FORBID_TAGS: ['style','iframe'], FORBID_ATTR: ['src'] }); else root.textContent = text }
      } else if (!['mp3','wav','ogg','m4a','aac','mp4','webm','mov','m4v'].includes(extension)) setError('此格式需使用其他应用打开')
    })().catch(error => { if (active) setError(`打开失败：${error.message}`) })
    return () => { active = false }
  }, [file, extension])

  const content = <div ref={container} />
  return <div className="format-reader">
    {error && <p role="alert">{error}</p>}
    {busy && <p className="format-busy" role="status"><Loading size="sm" variant="dots" />正在渲染幻灯片，文件较大时需要几秒…</p>}
    {['mp3','wav','ogg','m4a','aac'].includes(extension) && <audio controls src={url} />}
    {['mp4','webm','mov','m4v'].includes(extension) && <video controls src={url} style={{maxWidth:'100%'}} />}
    {annotatable && <div className="ppt-annotation-toolbar" role="toolbar" aria-label="幻灯片批注">
      {([['select', '选择', MousePointer2], ['pen', '画笔', Pen], ['highlight', '高亮', Highlighter], ['erase', '橡皮擦', Eraser]] as [AnnotationTool, string, typeof Pen][]).map(([id, label, Icon]) => <button key={id} title={label} aria-label={label} aria-pressed={tool === id} className={tool === id ? 'active' : ''} onClick={() => setTool(id)}><Icon size={16} /></button>)}
      <span className="annotation-toolbar-divider" />
      {['#f5df49', '#f1788f', '#a9d787', '#398be8'].map(value => <button key={value} className={`ppt-color-swatch${color === value ? ' active' : ''}`} style={{ background: value }} title={`颜色 ${value}`} aria-label={`选择颜色 ${value}`} onClick={() => setColor(value)} />)}
      <span className="annotation-toolbar-divider" />
      <input type="range" min="1" max="8" value={width} onChange={event => setWidth(Number(event.target.value))} aria-label="笔迹粗细" title="笔迹粗细" />
      <AnnotationControls documentId={documentId} page={0} />
    </div>}
    {annotatable ? <AnnotationLayer documentId={documentId} page={0} tool={tool} color={color} width={width}>{content}</AnnotationLayer> : content}
  </div>
}
