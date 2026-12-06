import { useEffect, useRef, useState } from 'react'
import { FileText } from 'lucide-react'
import { createViewer, fallbackPlugin, officePlugin } from '@open-file-viewer/core'
import '@open-file-viewer/core/style.css'
import { Loading } from './Loading'

/**
 * Word / PPT / Excel 内置预览。
 *
 * 走 @open-file-viewer 的 officePlugin：
 * - docx / docm  → docx-preview（页边距、表格、图片、分页都按原样还原）
 * - pptx / pptm  → @aiden0z/pptx-renderer（逐页还原版式）
 * - xlsx / xlsm  → SheetJS（多工作表、单元格样式）
 *
 * 老二进制格式（doc / ppt / xls）浏览器解不了，不接进来，仍旧走 WPS。
 */
const officePlugins = [officePlugin(), fallbackPlugin()]

/** 超过这个体积就别在手机上硬解析了，容易把 WebView 撑死 */
const MAX_INLINE_BYTES = 60 * 1024 * 1024

export function OfficeReader({ file, extension, onExternal }: { file: Blob; extension: string; onExternal?: () => void }) {
  const host = useRef<HTMLDivElement>(null)
  const [phase, setPhase] = useState<'loading' | 'ready' | 'failed'>('loading')
  const [message, setMessage] = useState('')

  useEffect(() => {
    const el = host.current
    if (!el) return
    el.replaceChildren()
    if (file.size > MAX_INLINE_BYTES) {
      setPhase('failed')
      setMessage('这件文件超过 60 MB，App 内解析会卡住手机，用 WPS 打开更稳。')
      return
    }
    setPhase('loading')
    setMessage('')
    let alive = true
    let viewer: ReturnType<typeof createViewer> | null = null
    let timer = 0
    try {
      viewer = createViewer({
        container: el,
        file,
        fileName: `文档.${extension}`,
        width: '100%',
        height: '100%',
        fit: 'contain',
        toolbar: true,
        theme: 'light',
        locale: 'zh-CN',
        plugins: officePlugins,
        onUnsupported: () => { if (alive) { setPhase('failed'); setMessage('这个文件内部结构不标准，App 内还原不了版式。') } },
        onError: (error) => { if (alive) { setPhase('failed'); setMessage(error.message || '解析时出错') } },
      })
      // 插件渲染是异步的；真正的失败会从 onError / onUnsupported 进来
      timer = window.setTimeout(() => { if (alive) setPhase('ready') }, 400)
    } catch (error) {
      setPhase('failed')
      setMessage(error instanceof Error ? error.message : String(error))
    }
    return () => {
      alive = false
      window.clearTimeout(timer)
      try { viewer?.destroy() } catch { /* 已卸载，忽略 */ }
      el.replaceChildren()
    }
  }, [file, extension])

  return <div className="office-reader">
    {phase === 'loading' && <p className="format-busy" role="status"><Loading size="sm" variant="dots" />正在还原版式…</p>}
    <div ref={host} className="office-host" />
    {phase === 'failed' && <div className="format-external-card">
      <FileText size={30} />
      <b>{extension.toUpperCase()} 文件</b>
      <p>{message || '手机 App 内没有能稳定还原它的引擎，交给 WPS 打开最可靠。'}</p>
      {onExternal && <button type="button" className="button" onClick={onExternal}>用 WPS / 其他应用打开</button>}
    </div>}
  </div>
}
