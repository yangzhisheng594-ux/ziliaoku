import { useEffect, useRef, useState } from 'react'
import DOMPurify from 'dompurify'
import JSZip from 'jszip'
import { FileText } from 'lucide-react'
import { Loading } from './Loading'
import { decodeTextBuffer, describeProbe, probeFile } from './lib/documentProbe'

/** 能直接在 App 内按文本渲染的格式 */
const TEXT_EXTENSIONS = ['html', 'htm', 'md', 'markdown', 'txt', 'log', 'ini', 'conf', 'css', 'js', 'ts', 'jsx', 'tsx', 'py', 'java', 'c', 'cpp', 'h', 'sql', 'json', 'yaml', 'yml', 'xml', 'csv', 'tsv']

/**
 * 这些格式手机 App 内没有能稳定还原的引擎。
 * 微信、QQ、钉钉打开 Word 也是直接交给 WPS，这里照做——不再自己硬解，也就不存在白屏。
 */
const EXTERNAL_EXTENSIONS = ['docx', 'doc', 'docm', 'pptx', 'ppt', 'pptm', 'xlsx', 'xls', 'xlsm', 'xlsb', 'rtf', 'odt', 'odp', 'ods', 'pages', 'numbers', 'key', 'wps', 'et', 'dps']

/**
 * 非 PDF 格式预览。
 * 打开前先体检（认魔数、查加密、查损坏、看体积），再决定：
 * 文本自己渲染；Office 全系交给 WPS；剩下没把握的一律给明确入口，不停在白屏。
 */
export function FormatReader({ file, extension, url, onExternal }: { file: Blob; extension: string; url: string; documentId?: string; onExternal?: () => void }) {
  const container = useRef<HTMLDivElement>(null)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(true)
  const [needsExternal, setNeedsExternal] = useState(false)

  useEffect(() => {
    let active = true
    const root = container.current
    if (!root) return
    root.replaceChildren()
    setError('')
    setBusy(true)
    setNeedsExternal(false)
    void (async () => {
      try {
        const probe = await probeFile(file, extension)
        if (!active) return
        if (probe.kind === 'empty' || probe.encrypted || probe.damaged || probe.externalReason) {
          setError(describeProbe(probe))
          return
        }
        const kind = probe.office ?? extension

        // Office 全系不再自研渲染，直接交给 WPS —— 这是微信 / QQ / 钉钉的同款做法
        if (probe.office || EXTERNAL_EXTENSIONS.includes(kind)) {
          setNeedsExternal(true)
          return
        }

        if (TEXT_EXTENSIONS.includes(kind)) {
          const text = decodeTextBuffer(await file.arrayBuffer())
          if (!active) return
          if (['html', 'htm'].includes(kind)) {
            root.innerHTML = DOMPurify.sanitize(text, { FORBID_TAGS: ['style', 'iframe'], FORBID_ATTR: ['src'] })
          } else {
            const pre = document.createElement('pre')
            pre.className = 'format-text'
            pre.textContent = text
            root.append(pre)
          }
          return
        }

        if (['zip', 'epub'].includes(kind)) {
          const zip = await JSZip.loadAsync(await file.arrayBuffer())
          let names = Object.keys(zip.files)
          if (kind === 'epub') names = names.filter(name => /\.x?html?$/.test(name)).sort()
          for (const name of names) {
            if (!active) return
            const section = document.createElement('section')
            if (kind === 'zip') {
              section.textContent = name
            } else {
              const entry = zip.file(name)
              if (!entry) continue
              section.innerHTML = DOMPurify.sanitize(await entry.async('string'), { FORBID_TAGS: ['script', 'iframe', 'style'], FORBID_ATTR: ['src', 'href'] })
            }
            if (active) root.append(section)
          }
          return
        }

        // 认不出、也没把握的，同样走外部，不冒险渲染
        setNeedsExternal(true)
      } catch (caught) {
        if (active) setError(`打开失败：${caught instanceof Error ? caught.message : String(caught)}`)
      } finally {
        if (active) setBusy(false)
      }
    })()
    return () => { active = false }
  }, [file, extension])

  return <div className="format-reader">
    {busy && <p className="format-busy" role="status"><Loading size="sm" variant="dots" />正在打开这件资料…</p>}
    {error && <div className="format-error" role="alert">
      <p>{error}</p>
      {onExternal && <button type="button" className="button button-secondary" onClick={onExternal}>用其他应用打开</button>}
    </div>}
    {needsExternal && <div className="format-external-card">
      <FileText size={30} />
      <b>{extension.toUpperCase()} 文件</b>
      <p>手机 App 内没有能稳定还原它的引擎，交给 WPS 打开最可靠。微信打开 Word 也是这个做法。</p>
      {onExternal && <button type="button" className="button" onClick={onExternal}>用 WPS / 其他应用打开</button>}
    </div>}
    {['mp3', 'wav', 'ogg', 'm4a', 'aac'].includes(extension) && <audio controls src={url} />}
    {['mp4', 'webm', 'mov', 'm4v'].includes(extension) && <video controls src={url} style={{ maxWidth: '100%' }} />}
    <div ref={container} />
  </div>
}
