import { useEffect, useRef, useState } from 'react'
import JSZip from 'jszip'
import DOMPurify from 'dompurify'
import { Loading } from './Loading'

/**
 * EPUB 内置阅读。
 *
 * EPUB 就是「zip + 一堆 XHTML」，WebView 本来就能渲染，
 * 以前一律外跳，等于手机上没装阅读器就打不开。
 *
 * 做法：解包 → 读 META-INF/container.xml 找到 OPF → 按 spine 顺序拼章节，
 * 图片从 zip 里取出来转成 blob URL 塞回 <img>，最后统一过 DOMPurify。
 */

const MAX_BYTES = 80 * 1024 * 1024
const MAX_CHAPTERS = 40

type Chapter = { title: string; html: string; ownHeading: boolean }

function dirOf(path: string): string {
  const at = path.lastIndexOf('/')
  return at < 0 ? '' : path.slice(0, at)
}

function joinPath(base: string, href: string): string {
  if (!base) return href.replace(/^\.\//, '')
  const segs = (base + '/' + href).split('/')
  const out: string[] = []
  for (const seg of segs) {
    if (!seg || seg === '.') continue
    if (seg === '..') out.pop()
    else out.push(seg)
  }
  return out.join('/')
}

export function EpubReader({
  file,
  onProgress,
}: {
  file: Blob
  documentId?: string
  onProgress?: (percent: number) => void
}) {
  const [chapters, setChapters] = useState<Chapter[] | null>(null)
  const [message, setMessage] = useState('')
  const [titles, setTitles] = useState<string[]>([])
  const body = useRef<HTMLDivElement>(null)
  const urls = useRef<string[]>([])
  const lastReported = useRef(-1)

  useEffect(() => {
    let alive = true
    const created: string[] = []
    urls.current = created

    const run = async () => {
      if (file.size > MAX_BYTES) {
        setMessage('这本电子书超过 80 MB，App 内解包会卡住手机。')
        return
      }
      try {
        const zip = await JSZip.loadAsync(file)

        // 1) container.xml → OPF 路径
        const containerFile = zip.file('META-INF/container.xml')
        let opfPath = ''
        if (containerFile) {
          const xml = await containerFile.async('string')
          const match = xml.match(/full-path="([^"]+)"/i)
          if (match) opfPath = match[1]
        }
        if (!opfPath) {
          const guess = Object.keys(zip.files).find(name => name.toLowerCase().endsWith('.opf'))
          if (guess) opfPath = guess
        }
        if (!opfPath) { setMessage('这本 EPUB 缺书脊信息，结构不标准。'); return }

        // 2) OPF → manifest + spine
        const opfFile = zip.file(opfPath)
        if (!opfFile) { setMessage('这本 EPUB 的目录文件读不出来。'); return }
        const opf = await opfFile.async('string')
        const opfDir = dirOf(opfPath)
        const manifest = new Map<string, { href: string; type: string }>()
        for (const item of opf.matchAll(/<item\b[^>]*>/gi)) {
          const tag = item[0]
          const id = tag.match(/\bid="([^"]+)"/i)?.[1]
          const href = tag.match(/\bhref="([^"]+)"/i)?.[1]
          const type = tag.match(/\bmedia-type="([^"]+)"/i)?.[1] ?? ''
          if (id && href) manifest.set(id, { href: joinPath(opfDir, decodeURIComponent(href)), type })
        }
        const spineIds = [...opf.matchAll(/<itemref\b[^>]*\bidref="([^"]+)"/gi)].map(m => m[1])
        if (!spineIds.length) { setMessage('这本 EPUB 没有可读的章节顺序。'); return }

        // 3) 逐章渲染
        const result: Chapter[] = []
        for (const id of spineIds.slice(0, MAX_CHAPTERS)) {
          if (!alive) return
          const entry = manifest.get(id)
          if (!entry) continue
          if (entry.type && !/x?html|xml/i.test(entry.type)) continue
          const page = zip.file(entry.href)
          if (!page) continue
          let raw = await page.async('string')

          // 图片换成本地 blob URL，顺手去掉写死的宽高，免得撑破手机屏幕
          const doc = new DOMParser().parseFromString(raw, 'text/html')
          doc.querySelectorAll('img').forEach(img => {
            const src = img.getAttribute('src')
            if (!src) return
            const path = joinPath(dirOf(entry.href), decodeURIComponent(src))
            const asset = zip.file(path) ?? zip.file(joinPath(opfDir, decodeURIComponent(src)))
            if (!asset) { img.remove(); return }
            img.setAttribute('data-epub-src', path)
            img.removeAttribute('width')
            img.removeAttribute('height')
            img.setAttribute('style', 'max-width:100%;height:auto;')
          })
          for (const img of [...doc.querySelectorAll('img')]) {
            const path = img.getAttribute('data-epub-src')
            if (!path) continue
            const asset = zip.file(path)
            if (!asset) { img.remove(); continue }
            const blob = await asset.async('blob')
            const type = /\.png$/i.test(path) ? 'image/png' : /\.gif$/i.test(path) ? 'image/gif' : /\.svg$/i.test(path) ? 'image/svg+xml' : 'image/jpeg'
            const url = URL.createObjectURL(new Blob([blob], { type }))
            created.push(url)
            img.setAttribute('src', url)
            img.removeAttribute('data-epub-src')
          }

          const heading = doc.querySelector('h1,h2,h3')?.textContent?.trim()
          const hasOwnHeading = Boolean(doc.querySelector('h1,h2'))
          const clean = DOMPurify.sanitize(doc.body?.innerHTML ?? raw, {
            FORBID_TAGS: ['script', 'iframe', 'object', 'embed', 'audio', 'video', 'form', 'input'],
            FORBID_ATTR: ['onerror', 'onload', 'onclick'],
          })
          raw = clean
          result.push({ title: heading || `第 ${result.length + 1} 节`, html: clean, ownHeading: hasOwnHeading })
        }

        if (!alive) return
        if (!result.length) { setMessage('这本 EPUB 里没有能显示的正文。'); return }
        setTitles(result.map(c => c.title))
        setChapters(result)
        if (spineIds.length > MAX_CHAPTERS) {
          setMessage(`这本电子书章节较多，先显示前 ${MAX_CHAPTERS} 节。`)
        }
      } catch (error) {
        if (alive) setMessage(error instanceof Error ? error.message : '这本电子书解不开')
      }
    }
    void run()

    return () => {
      alive = false
      created.forEach(url => URL.revokeObjectURL(url))
      urls.current = []
    }
  }, [file])

  useEffect(() => () => { urls.current.forEach(url => URL.revokeObjectURL(url)) }, [])

  const onScroll = () => {
    const el = body.current
    if (!el || !onProgress) return
    const total = el.scrollHeight - el.clientHeight
    const percent = total <= 0 ? 100 : Math.round(el.scrollTop / total * 100)
    if (percent !== lastReported.current) { lastReported.current = percent; onProgress(percent) }
  }

  if (message && !chapters) {
    return <div className="format-container"><div className="format-external-card"><b>EPUB</b><p>{message}</p></div></div>
  }
  if (!chapters) {
    return <div className="format-container"><p className="format-busy" role="status"><Loading size="sm" variant="dots" />正在解包电子书…</p></div>
  }

  return <div className="epub-reader">
    <div className="epub-toc" role="list">
      {titles.map((title, index) => <button key={index} type="button" role="listitem" onClick={() => {
        const el = body.current?.querySelectorAll<HTMLElement>('.epub-chapter')[index]
        el?.scrollIntoView({ block: 'start' })
      }}>{title}</button>)}
    </div>
    <div className="epub-body" ref={body} onScroll={onScroll}>
      {chapters.map((chapter, index) => <article key={index} className="epub-chapter">
        {!chapter.ownHeading && <h3>{chapter.title}</h3>}
        <div dangerouslySetInnerHTML={{ __html: chapter.html }} />
      </article>)}
      {message && <p className="epub-note">{message}</p>}
    </div>
  </div>
}
