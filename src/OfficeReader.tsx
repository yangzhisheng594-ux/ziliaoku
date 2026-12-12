import { useEffect, useRef, useState } from 'react'
import { FileText } from 'lucide-react'
import { createViewer, fallbackPlugin, officePlugin } from '@open-file-viewer/core'
import '@open-file-viewer/core/style.css'
import { OpeningOverlay } from './Loading'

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
const officePlugins = () => [officePlugin(), fallbackPlugin()]

/** 超过这个体积就别在手机上硬解析了，容易把 WebView 撑死 */
const MAX_INLINE_BYTES = 60 * 1024 * 1024

const PPT_EXTENSIONS = new Set(['pptx', 'pptm', 'ppsx', 'ppsm', 'potx', 'potm'])
const EXCEL_EXTENSIONS = new Set(['xlsx', 'xlsm', 'xls'])

/** 插件是异步渲染的：只有 DOM 里真的出现了内容，才允许撤加载遮罩。 */
function hasOfficePaint(el: HTMLElement): boolean {
  const hasText = (node: Element | null) => Boolean(node && (node.textContent || '').trim().length > 8)
  const docPage = el.querySelector('.ofv-docx-page-frame')
  if (docPage && (docPage.querySelector('canvas, img, table') || hasText(docPage))) return true
  const sheet = el.querySelector('.ofv-sheet')
  if (sheet && (sheet.querySelector('table, canvas, img') || hasText(sheet))) return true
  return hasPptPaint(el)
}

function hasPptPaint(el: HTMLElement): boolean {
  const container = el.querySelector('.ofv-pptx-viewer')
  if (!container) return false
  // 容器是 open() 一开始就插进去的，不能拿它当“画好了”。
  if (container.querySelector('canvas, img')) return true
  return [...container.querySelectorAll('[data-slide-index]')].some(slide => (slide.textContent || '').trim().length > 8)
}

/**
 * PPT 单独走渲染器的窗口化列表：先画前 3 页，滚到哪画到哪。
 * core 的 officePlugin 会先把整份 PPT 全量解析+全量渲染，几十页的课件在手机上要等很久；
 * 这里直接用 PptxViewer，lazyMedia/lazySlides 按需解码，打开速度只跟前几页有关。
 */
async function renderPptWindowed(el: HTMLElement, file: Blob, onReady: () => void) {
  const container = document.createElement('div')
  container.className = 'ofv-pptx-viewer'
  el.append(container)
  const { PptxViewer } = await import('@aiden0z/pptx-renderer')
  const buffer = await file.arrayBuffer()
  const scroller = el.closest('.reader-zoom-viewport') as HTMLElement | null
  const viewer = await PptxViewer.open(buffer, container, {
    fitMode: 'none',
    lazyMedia: true,
    lazySlides: true,
    scrollContainer: scroller ?? undefined,
    renderMode: 'list',
    listOptions: { windowed: true, initialSlides: 3, batchSize: 4, overscanViewport: 4 },
    onRenderComplete: onReady,
  })
  return () => { try { viewer.destroy() } catch { /* 已卸载 */ } }
}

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
    let destroyPpt: (() => void) | null = null
    const timers: number[] = []
    const clearTimers = () => { while (timers.length) window.clearTimeout(timers.pop()!) }
    if (PPT_EXTENSIONS.has(extension)) {
      // 3 秒不是“打开完成”，只是检查一次有没有内容。没内容就继续等，
      // 旧代码无条件 ready，大 PPT 会先撤遮罩再露出半张白页。
      timers.push(window.setTimeout(() => {
        if (!alive) return
        if (hasPptPaint(el)) setPhase('ready')
        else setMessage('大文件还在渲染，先别退出…')
      }, 3000))
      // 25 秒还没有任何内容，才认定这条渲染路径失败，给 WPS 兜底。
      timers.push(window.setTimeout(() => {
        if (alive && !hasPptPaint(el)) {
          setPhase('failed')
          setMessage('这个 PPT 在 App 内一直没渲染出来，用 WPS 打开更稳。')
        }
      }, 25000))
      void renderPptWindowed(
        el,
        file,
        () => { if (alive) setPhase('ready') },
      ).then(destroy => {
        if (!alive) { destroy(); return }
        destroyPpt = destroy
      }).catch(error => {
        if (alive) { setPhase('failed'); setMessage(error instanceof Error ? error.message : String(error)) }
      })
      return () => {
        alive = false
        clearTimers()
        destroyPpt?.()
        el.replaceChildren()
      }
    }
    try {
      viewer = createViewer({
        container: el,
        file,
        fileName: `文档.${extension}`,
        width: '100%',
        height: '100%',
        // Word 不能按「原始尺寸」渲染：docx 页宽固定 794px，手机 390 宽只会把右边切掉（用户实测被裁）。
        // 参考 vue-office/docx-preview 的做法：页面按容器宽度等比缩放，再用阅读器自己的 50–400% 缩放看细节。
        fit: extension === 'docx' || extension === 'docm' || EXCEL_EXTENSIONS.has(extension) ? 'width' : 'contain',
        toolbar: true,
        theme: 'light',
        locale: 'zh-CN',
        plugins: officePlugins(),
        onUnsupported: () => {
          if (!alive) return
          el.replaceChildren()
          setPhase('failed')
          setMessage('这个文件内部结构不标准，App 内还原不了版式。')
        },
        onError: (error) => {
          if (!alive) return
          el.replaceChildren()
          setPhase('failed')
          setMessage(error.message || '解析时出错')
        },
      })
      // 轮询真实内容，而不是 400ms 后闭眼 ready。docx 第一页出来就撤遮罩；
      // 20 秒还没有任何节点，说明插件卡住了，给 WPS 兜底。
      const checkPaint = () => {
        if (!alive) return
        if (hasOfficePaint(el)) { setPhase('ready'); return }
        timers.push(window.setTimeout(checkPaint, 120))
      }
      timers.push(window.setTimeout(checkPaint, 0))
      timers.push(window.setTimeout(() => {
        if (alive && !hasOfficePaint(el)) {
          setPhase('failed')
          setMessage('这个文件在 App 内一直没渲染出来，用 WPS 打开更稳。')
        }
      }, 20000))
    } catch (error) {
      setPhase('failed')
      setMessage(error instanceof Error ? error.message : String(error))
    }
    return () => {
      alive = false
      clearTimers()
      try { viewer?.destroy() } catch { /* 已卸载，忽略 */ }
      el.replaceChildren()
    }
  }, [file, extension])

  return <div className="office-reader">
    {phase === 'loading' && <OpeningOverlay />}
    <div ref={host} className="office-host" />
    {phase === 'failed' && <div className="format-external-card">
      <FileText size={30} />
      <b>{extension.toUpperCase()} 文件</b>
      <p>{message || '手机 App 内没有能稳定还原它的引擎，交给 WPS 打开最可靠。'}</p>
      {onExternal && <button type="button" className="button" onClick={onExternal}>用 WPS / 其他应用打开</button>}
    </div>}
  </div>
}
