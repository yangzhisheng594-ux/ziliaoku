import { useEffect, useRef, useState } from 'react'
import DOMPurify from 'dompurify'
import JSZip from 'jszip'
import { Eraser, Highlighter, MousePointer2, Pen } from 'lucide-react'
import { AnnotationLayer, AnnotationControls, type AnnotationTool } from './AnnotationLayer'
import { Loading } from './Loading'

/**
 * 从 OOXML（docx/pptx 都是 zip + xml）里抽纯文字。
 * 只认 <w:t> / <a:t> 这类文本节点，按段落 <w:p> 断行；不还原任何版式。
 * 目的只有一个：几十毫秒内先让字出现，绝不留白屏。
 */
async function extractOoxmlText(bytes: ArrayBuffer, part: 'word' | 'slides'): Promise<string[]> {
  const zip = await JSZip.loadAsync(bytes)
  const names = part === 'slides'
    ? Object.keys(zip.files)
        .filter(name => /^ppt\/slides\/slide\d+\.xml$/.test(name))
        .sort((a, b) => Number(a.match(/(\d+)/)?.[1] ?? 0) - Number(b.match(/(\d+)/)?.[1] ?? 0))
    : ['word/document.xml']
  const paragraphs: string[] = []
  for (const name of names) {
    const entry = zip.file(name)
    if (!entry) continue
    const xml = await entry.async('string')
    const doc = new DOMParser().parseFromString(xml, 'application/xml')
    const all = doc.getElementsByTagName('*')
    let current = ''
    for (let i = 0; i < all.length; i++) {
      const element = all[i]
      const tag = element.localName
      if (tag === 'p') {
        if (current.trim()) paragraphs.push(current.trim())
        current = ''
      } else if (tag === 't') {
        current += element.textContent ?? ''
      }
    }
    if (current.trim()) paragraphs.push(current.trim())
  }
  return paragraphs
}

/**
 * 非 PDF 格式预览。
 * 策略：先出能出的内容（docx/pptx 先抽纯文字），再尝试富文本渲染；任何一步失败都给出明确原因，
 * 绝不停在纯白界面。PPTX 额外叠批注层，数据结构与 PDF 一致。
 */
export function FormatReader({ file, extension, url, documentId }: { file: Blob; extension: string; url: string; documentId: string }) {
  const container = useRef<HTMLDivElement>(null)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(true)
  const [tool, setTool] = useState<AnnotationTool>('select')
  const [color, setColor] = useState('#398be8')
  const [width, setWidth] = useState(2)
  const annotatable = extension === 'pptx'

  useEffect(() => {
    let active = true
    const root = container.current
    if (!root) return
    root.replaceChildren()
    setError('')
    setBusy(true)
    const timeout = window.setTimeout(() => {
      if (active && !root.childElementCount) {
        setBusy(false)
        setError('这个文件解析超过 12 秒还没结果，先用其他应用打开更快')
      }
    }, 12000)
    void (async () => {
      try {
        const bytes = await file.arrayBuffer()
        if (!active) return
        if (!bytes.byteLength) { setError('这个文件是空的（0 字节），可能没下载完整'); return }

        if (extension === 'docx') {
          // 第一层：纯文字先出，保证立刻有东西看
          try {
            const paragraphs = await extractOoxmlText(bytes, 'word')
            if (paragraphs.length && active) {
              const plain = document.createElement('div')
              plain.className = 'docx-html docx-plain'
              plain.textContent = paragraphs.join('\n')
              root.append(plain)
            }
          } catch { /* 结构异常就交给下一层 */ }
          // 第二层：mammoth 还原标题、表格、图片，成功就整体替换
          try {
            const { convertToHtml } = await import('mammoth/mammoth.browser')
            const result = await convertToHtml({ arrayBuffer: bytes })
            const html = DOMPurify.sanitize(result.value || '')
            const hasVisible = html.replace(/<[^>]+>/g, '').trim().length > 0 || html.includes('<img')
            if (active && hasVisible) {
              const rich = document.createElement('div')
              rich.className = 'docx-html'
              rich.innerHTML = html
              root.replaceChildren(rich)
            }
          } catch { /* 富文本失败就保留纯文字 */ }
          if (active && !root.textContent?.trim() && !root.querySelector('img')) {
            setError('这份 Word 里没有能显示的文字或图片（可能是加密文档或纯图表排版）')
          }
        } else if (extension === 'pptx') {
          // 先渲染到临时容器，成功才替换；失败时保留已有内容，不会把界面清空
          setBusy(true)
          try {
            const { init } = await import('pptx-preview')
            const stage = document.createElement('div')
            const w = Math.max(300, Math.min(root.clientWidth || (window.innerWidth - 40), 1000))
            const viewer = init(stage, { width: w, mode: 'list' })
            await viewer.preview(bytes)
            if (active) {
              root.replaceChildren(stage)
              setBusy(false)
            }
          } catch (error) {
            if (!active) return
            setBusy(false)
            const message = error instanceof Error ? error.message : String(error)
            setError(`幻灯片渲染失败：${message}`)
          }
        } else if (['xlsx', 'xls', 'ods', 'csv', 'tsv'].includes(extension)) {
          const XLSX = await import('xlsx')
          const book = XLSX.read(bytes)
          if (active) {
            const html = book.SheetNames.map(name => `<h2>${DOMPurify.sanitize(name)}</h2>${XLSX.utils.sheet_to_html(book.Sheets[name])}`).join('')
            root.innerHTML = DOMPurify.sanitize(html)
          }
        } else if (['epub', 'odt', 'odp', 'zip'].includes(extension)) {
          const zip = await JSZip.loadAsync(bytes)
          let names = Object.keys(zip.files)
          if (extension === 'epub') names = names.filter(name => /\.x?html?$/.test(name)).sort()
          else if (extension === 'odt' || extension === 'odp') names = ['content.xml']
          for (const name of names) {
            if (!active) return
            const section = document.createElement('section')
            if (extension === 'zip') {
              section.textContent = name
            } else {
              const entry = zip.file(name)
              if (!entry) continue
              const source = await entry.async('string')
              if (extension === 'epub') {
                section.innerHTML = DOMPurify.sanitize(source, { FORBID_TAGS: ['script', 'iframe', 'style'], FORBID_ATTR: ['src', 'href'] })
              } else {
                const xml = new DOMParser().parseFromString(source, 'application/xml')
                section.textContent = Array.from(xml.querySelectorAll('p,h')).map(node => node.textContent).join('\n')
              }
            }
            if (active) root.append(section)
          }
        } else if (['ppt', 'doc', 'pages', 'key'].includes(extension)) {
          setError(`${extension.toUpperCase()} 旧格式不能在这里打开，用其他应用更稳`)
        } else if (['html', 'htm', 'md', 'markdown', 'rtf', 'xml', 'json', 'yaml', 'yml', 'txt', 'log', 'ini', 'css', 'js', 'ts', 'py', 'java', 'c', 'cpp', 'sql'].includes(extension)) {
          const text = await file.text()
          if (active) {
            if (['html', 'htm'].includes(extension)) root.innerHTML = DOMPurify.sanitize(text, { FORBID_TAGS: ['style', 'iframe'], FORBID_ATTR: ['src'] })
            else root.textContent = text
          }
        } else if (!['mp3', 'wav', 'ogg', 'm4a', 'aac', 'mp4', 'webm', 'mov', 'm4v'].includes(extension)) {
          setError('这个格式需要其他应用打开')
        }
      } catch (error) {
        if (active) setError(`打开失败：${error instanceof Error ? error.message : String(error)}`)
      } finally {
        if (active) {
          window.clearTimeout(timeout)
          setBusy(false)
        }
      }
    })()
    return () => {
      active = false
      window.clearTimeout(timeout)
    }
  }, [file, extension])

  const content = <div ref={container} />
  return <div className="format-reader">
    {busy && <p className="format-busy" role="status"><Loading size="sm" variant="dots" />正在打开这件资料…</p>}
    {error && <p className="format-error" role="alert">{error}</p>}
    {['mp3', 'wav', 'ogg', 'm4a', 'aac'].includes(extension) && <audio controls src={url} />}
    {['mp4', 'webm', 'mov', 'm4v'].includes(extension) && <video controls src={url} style={{ maxWidth: '100%' }} />}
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
