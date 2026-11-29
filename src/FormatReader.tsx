import { useEffect, useRef, useState } from 'react'
import DOMPurify from 'dompurify'
import JSZip from 'jszip'

export function FormatReader({ file, extension, url }: { file: Blob; extension: string; url: string }) {
  const container = useRef<HTMLDivElement>(null)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  useEffect(() => {
    let active = true
    const root = container.current
    if (!root) return
    root.replaceChildren(); setError(''); setBusy(false)
    void (async () => {
      const bytes = await file.arrayBuffer()
      if (!active) return
      if (extension === 'docx') {
        const { renderAsync } = await import('docx-preview')
        if (active) await renderAsync(bytes, root, undefined, { inWrapper: false, ignoreWidth: true, ignoreHeight: true, breakPages: false })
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
        setError('旧版 Office 格式（doc/ppt）暂不支持在线预览，请用上面的「其他应用打开」')
      } else if (['html','htm','md','markdown','rtf','xml','json','yaml','yml','txt','log','ini','css','js','ts','py','java','c','cpp','sql'].includes(extension)) {
        const text = await file.text()
        if (active) { if (['html','htm'].includes(extension)) root.innerHTML = DOMPurify.sanitize(text, { FORBID_TAGS: ['style','iframe'], FORBID_ATTR: ['src'] }); else root.textContent = text }
      } else if (!['mp3','wav','ogg','m4a','aac','mp4','webm','mov','m4v'].includes(extension)) setError('此格式需使用其他应用打开')
    })().catch(error => { if (active) setError(`打开失败：${error.message}`) })
    return () => { active = false }
  }, [file, extension])
  return <div className="format-reader">{error && <p role="alert">{error}</p>}{busy && <p className="format-busy" role="status">正在渲染幻灯片，文件较大时需要几秒…</p>}{['mp3','wav','ogg','m4a','aac'].includes(extension) && <audio controls src={url} />}{['mp4','webm','mov','m4v'].includes(extension) && <video controls src={url} style={{maxWidth:'100%'}} />}<div ref={container} /></div>
}
