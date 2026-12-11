import { useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode, type PointerEvent as ReactPointerEvent } from 'react'
import { createPortal } from 'react-dom'
import { invoke } from '@tauri-apps/api/core'
import { ErrorBoundary } from './ErrorBoundary'
import {
  Archive, ArrowDownUp, BookOpen, CalendarDays, Check, ChevronLeft, ChevronRight,
  FileImage, FilePlus2, FileText, Folder, FolderOpen, GraduationCap, Grid2X2, MessageCircle,
  Home, Info, Library, List, ListChecks, Menu, Mic, MoreHorizontal, NotebookPen, Pencil, Plus, Power, QrCode, Repeat2, Search, Settings2,
  Upload, UserRound, X, Trash2, RotateCcw, Star, StarOff, Pin, PinOff,
} from 'lucide-react'
import {
  deleteDocument, deleteNote, deleteShelf, getDocuments, getNotes, getShelves, hashFile,
  loadDocumentBlob, putDocument, putNote, putShelf, replaceDocumentCover,
} from './lib/storage'
import type { DocumentRecord, NoteRecord, ReviewStatus, ShelfRecord } from './lib/storage'
import { useCoverPreload } from './lib/coverPrefs'
import { addMaterials, loadMaterials, makeMaterial, saveMaterials } from './lib/courseMaterials'
import { QuizPage } from './QuizPage'
import { ShelfTabs } from './ShelfTabs'
import { ReviewPage } from './ReviewPage'
import { TimetablePage } from './TimetablePage'
import { PrivacyPage } from './PrivacyPage'
import { ensureSeed } from './lib/localStore'
import { nativeBuildInfo, clearWebCache } from './lib/buildInfo'
import { createCourseDocumentCover, createDocumentCover } from './lib/covers'
import { PAPER_DOCS } from './lib/paperBank'
import { isImageFile, isTextFile, resolveMime, PICKER_EXTENSIONS } from './lib/filetypes'
import { resolveRoute, type Route } from './lib/route'
import { isLatestRequest } from './lib/readerInteraction'
import { countLocalDocs, filterLocalDocs, localDocExt } from './lib/localDocs'
import { useGridCols, nextGridCols } from './lib/gridDensity'
import { yuketang, describeYuketangError, YuketangError, type RainState } from './services/yuketang'
import { nextRainState, type RainEvent } from './lib/yuketangState'
import { RainProgress } from './RainProgress'
import './RainProgress.css'
import './App.css'
import './Reader.css'
import './ResponsiveFixes.css'
import './ReferenceRefresh.css'
import './LibraryRefresh.css'
import './WeReadAlign.css'
import './Learning.css'
import './WeReadSkin.css'
import './UxMotion.css'
import { Skeleton } from './Skeleton'
import { Loading, OpeningOverlay } from './Loading'
import { PdfReader } from './PdfReader'
import { EpubReader } from './EpubReader'
import { OfficeReader } from './OfficeReader'
import { ReaderZoom } from './ReaderZoom'
import { ProfilePage } from './ProfilePage'
import { Recorder } from './Recorder'

type Page = 'home' | 'shelf' | 'documents' | 'courses' | 'notes' | 'settings' | 'import' | 'trash' | 'record' | 'quiz' | 'review' | 'timetable' | 'privacy'
type ViewMode = 'cover' | 'grid' | 'list'
type ImportedDocLite = { id: string; name: string; size: number }
type ImportOptions = { onImported?: (documents: ImportedDocLite[]) => void }

const navItems: { id: Page; label: string; icon: typeof Home }[] = [
  { id: 'record', label: '课堂录音', icon: Mic },
  { id: 'review', label: '我的复习', icon: Repeat2 },
  { id: 'timetable', label: '课表', icon: CalendarDays },
  { id: 'home', label: '资料', icon: BookOpen },
  { id: 'shelf', label: '分类', icon: Library },
  { id: 'documents', label: '资料库', icon: Archive },
  { id: 'courses', label: '课程中心', icon: GraduationCap },
  { id: 'notes', label: '我的笔记', icon: NotebookPen },
]

/** 1.0.43 是稳定版；之后每个版本都是「待测」，等用户自己真机验过才对外。 */
const RELEASE_STATUS = '待测'

/** 点到还没做的功能时给一句准话，别让用户以为坏了。不依赖 React 状态，哪都能调。 */
function showComingSoon(text = '尚未开发，敬请期待') {
  document.querySelector('.zlk-coming-toast')?.remove()
  const toast = document.createElement('div')
  toast.className = 'zlk-coming-toast'
  toast.setAttribute('role', 'status')
  toast.textContent = text
  document.body.append(toast)
  window.setTimeout(() => toast.remove(), 1800)
}

const RELEASE_NOTES = [
  'Word 纸面按容器宽铺满：100% 从 317px 提到 356px（占屏 91%），右侧文字不再被硬切，50% 也不再是一条细缝',
  'PDF 单页 100% 回到整页可见：不再因为“裁白边放大”把页面撑到 415px、右边切掉一截',
  'PDF 双页每页从 174px 提到 322px（1.9 倍），一页占大半屏、右边露 24px 提示下一页',
  '放大后横向拖动和到边翻页重做锚点：按焦点在页面里的相对位置补滚动，110%/180% 不再甩到别处',
  'PPT/图片/EPUB 缩放落定不再重复 layout，按钮放大后视点稳定在中心',
  '新增视图回归门禁：白屏、断片、内容太小、横向被裁不能平移、缩放标签漂移，出包前自动拦',
]

const coverColors = ['cover-blue', 'cover-green', 'cover-rose', 'cover-ink', 'cover-lilac', 'cover-mint']
const documentCoverJobs = new Map<string, Promise<Blob | null>>()
const coverTasks: Array<() => Promise<unknown>> = []
let coverRunning = 0

/** 封面生成会读文件、解析 Office，不能一屏十几张一起上；最多两张并行，空闲时再跑。 */
function pumpCoverQueue() {
  while (coverRunning < 2 && coverTasks.length) {
    const task = coverTasks.shift()!
    coverRunning += 1
    const start = () => {
      task().finally(() => {
        coverRunning -= 1
        pumpCoverQueue()
      })
    }
    const idle = (window as unknown as { requestIdleCallback?: (callback: () => void) => number }).requestIdleCallback
    if (idle) idle(start)
    else window.setTimeout(start, 240)
  }
}

function scheduleDocumentCover<T>(task: () => Promise<T>) {
  return new Promise<T>((resolve, reject) => {
    coverTasks.push(() => task().then(resolve, reject))
    pumpCoverQueue()
  })
}

// 导航分组：同组换页滑动，跨组换页淡入淡出
function navGroup(target: string) {
  if (['home', 'shelf', 'documents', 'courses', 'import', 'trash', 'review', 'timetable'].includes(target)) return 'library'
  if (['record', 'quiz'].includes(target)) return 'record'
  return 'me'
}

function courseCoverMeta(name: string, course: string) {
  let title = name.replace(/\.[^.]+$/, '').replace(/^\s*课件\s*[-_：:]?\s*/i, '').trim()
  if (course && title.startsWith(course)) title = title.slice(course.length).replace(/^\s*[-_：:]\s*/, '').trim()
  title = title.replace(/[_\s-]*\d{15,}\s*$/, '').replace(/[_\s-]+$/, '').trim()
  const chapter = title.match(/第\s*[0-9一二三四五六七八九十百]+\s*[章节讲]/)?.[0]?.replace(/\s+/g, '') ?? ''
  title = title.replace(/第\s*[0-9一二三四五六七八九十百]+\s*[章节讲]/, '').replace(/^\s*[-_：:、.]\s*/, '').trim()
  return { title: title || '课程课件', chapter }
}

function formatSize(bytes: number) {
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(0)} KB`
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`
}

function formatDate(timestamp: number | null) {
  if (!timestamp) return '尚未阅读'
  return new Intl.DateTimeFormat('zh-CN', { month: 'short', day: 'numeric' }).format(timestamp)
}

function App() {
  const [page, updatePage] = useState<Page>('home')
  const pageHistory = useRef<Page[]>([])
  const currentPage = useRef<Page>('home')
  const setPage = (next: Page) => { if (next !== currentPage.current) { pageHistory.current.push(currentPage.current); currentPage.current = next; updatePage(next) } }
  // 书架 / 资料库 / 真题 那一行在页面内部渲染，切页靠这个事件回传
  useEffect(() => {
    const jump = (event: Event) => {
      const target = (event as CustomEvent<string>).detail
      if (target === 'home' || target === 'documents' || target === 'quiz') setPage(target)
    }
    window.addEventListener('zlk-goto', jump)
    return () => window.removeEventListener('zlk-goto', jump)
  }, [])
  const [booting, setBooting] = useState(true)
  const [documents, setDocuments] = useState<DocumentRecord[]>([])
  const [shelves, setShelves] = useState<ShelfRecord[]>([])
  const [notes, setNotes] = useState<NoteRecord[]>([])
  const [search, setSearch] = useState('')
  const [selectedShelf, setSelectedShelf] = useState<string | null>(null)
  const [viewMode, setViewMode] = useState<ViewMode>('cover')
  const [selectedDocument, setSelectedDocument] = useState<DocumentRecord | null>(null)
  const [selectedNote, setSelectedNote] = useState<NoteRecord | null>(null)
  const [modal, setModal] = useState<'shelf' | 'collection' | 'course' | 'note' | null>(null)
  const [draftName, setDraftName] = useState('')
  const [draftNoteTitle, setDraftNoteTitle] = useState('')
  const [draftNoteContent, setDraftNoteContent] = useState('')
  const [courseNames, setCourseNames] = useState<string[]>(() => {
    try { return JSON.parse(localStorage.getItem('ziliaoku-courses') ?? '[]') as string[] } catch { return [] }
  })
  const [selectedCourse, setSelectedCourse] = useState('')
  const [toast, setToast] = useState('')
  const [busy, setBusy] = useState(false)
  // 打开文档的预览式加载：点下去立刻转圈，字节读完了再渲染阅读器，避免先空白后弹出
  const [opening, setOpening] = useState(false)
  const openSeq = useRef(0)
  // 进度回写是串行队列，任务真正执行时组件可能已经重渲染好几轮；闭包里的
  // selectedDocument 会过期，必须读 ref 的最新值，否则会把星标/书架盖回去。
  const selectedDocumentRef = useRef(selectedDocument)
  selectedDocumentRef.current = selectedDocument
  const progressQueue = useRef<Promise<void>>(Promise.resolve())
  const [importMenu, setImportMenu] = useState(false)
  // 手机全盘文档（Android 11+ 需「所有文件访问权限」）：开了就能像 WPS 一样直接列手机里的文件
  const [localDocs, setLocalDocs] = useState<{ open: boolean; loading: boolean; denied: boolean; files: { name: string; path: string; size: number; mtime: number; ext: string }[] }>({ open: false, loading: false, denied: false, files: [] })
  const importing = useRef(false)
  /**
   * 导入前授权确认（DEV/04 Must）。用户在系统选择器里点了「打开」不等于同意落库：
   * 这里先攒着，确认后才真正写进资料库；取消就当没选过。
   * 用 ref + state 双份：ref 供 importFiles 判断这一轮是不是已确认，state 驱动弹窗。
   */
  const pendingImportRef = useRef<{ files: File[]; course?: string; options?: ImportOptions } | null>(null)
  const [pendingImport, setPendingImport] = useState<{ files: File[]; course?: string; options?: ImportOptions } | null>(null)
  // 「我的复习」点录音时要展开哪一条；进录音页后由 Recorder 消费一次
  const [recorderOpenId, setRecorderOpenId] = useState('')
  const [importLabel, setImportLabel] = useState('')
  const [trashTarget, setTrashTarget] = useState<DocumentRecord | null>(null)
  const [tileMenu, setTileMenu] = useState<{ document: DocumentRecord; x: number; y: number; at: number } | null>(null)
  const [renameTarget, setRenameTarget] = useState<DocumentRecord | null>(null)
  const [renameDraft, setRenameDraft] = useState('')
  /** 长按菜单点「多选」时把要选中的那份带进当前页；必须带 page，
   *  否则在书架点了多选再切资料库，选择态会跨页漏过去。 */
  const [selectRequest, setSelectRequest] = useState<{ id: string; page: Page } | null>(null)
  // 换页就丢掉还没消费的多选请求，避免书架的多选在资料库页面被误触发。
  useEffect(() => { setSelectRequest(null) }, [page])
  // 侧栏/底栏换页动效：同一组内滑动，跨组淡入淡出
  const prevGroup = useRef(navGroup(page))
  const pageAnim = useMemo(() => {
    const group = navGroup(page)
    const kind = prevGroup.current === group ? 'anim-slide' : 'anim-fade'
    prevGroup.current = group
    return kind
  }, [page])
  const documentsRef = useRef<DocumentRecord[]>([])
  documentsRef.current = documents
  const selectedCourseRef = useRef('')
  selectedCourseRef.current = selectedCourse
  const reloadRef = useRef<() => Promise<void>>(async () => {})
  const [mobileNav, setMobileNav] = useState(false)
  const [showUpdate, setShowUpdate] = useState(false)
  // 安卓上每次换版本都弹一次自检卡：界面版本 vs 安装包版本，直接看出是否在读旧资源
  const build = useMemo(() => nativeBuildInfo(), [])
  const [showSelfCheck, setShowSelfCheck] = useState(() => Boolean(build && localStorage.getItem('zlk-selfcheck') !== build.versionName))
  const fileInput = useRef<HTMLInputElement>(null)

  useEffect(() => {
    if (localStorage.getItem('ziliaoku-last-version') !== __APP_VERSION__) setShowUpdate(true)
  }, [])

  // 更新检查只在用户点「检查更新」时发起，不在启动时联网。
  // 这样离线门禁不会被 api.github.com 打红，也符合「资料哭不主动联网」的承诺。

  // 题库种子只写一次（localStore 里用模块级 Promise 兜 StrictMode 双挂载）。
  // 以前 ensureSeed 从来没被调用过，所以「真题」进去是空的——不是没数据，是根本没种下去。
  useEffect(() => { void ensureSeed().catch(() => undefined) }, [])

  // 悬浮窗点「返回」时原生带过来要落的页面（录音页）
  useEffect(() => {
    const host = window as unknown as { __zlkOpenPage?: (page: string) => void }
    host.__zlkOpenPage = (target: string) => {
      const allowed: Page[] = ['record', 'timetable', 'quiz', 'review', 'settings', 'home']
      if (allowed.includes(target as Page)) { currentPage.current = target as Page; updatePage(target as Page) }
    }
    return () => { delete host.__zlkOpenPage }
  }, [])

  useEffect(() => {
    const back = () => {
      const event = new Event("library-back", { cancelable: true })
      window.dispatchEvent(event)
      if (event.defaultPrevented) return true
      // 一层一层往回退。以前只认导入菜单和加课弹窗，更新说明/版本自检这类浮层按返回键没反应，
      // 再按一次直接退出应用（2026-12-09 真机冒烟就这么红的）。
      if (tileMenu) { setTileMenu(null); return true }
      if (trashTarget) { setTrashTarget(null); return true }
      if (renameTarget) { setRenameTarget(null); return true }
      if (pendingImport) { pendingImportRef.current = null; setPendingImport(null); return true }
      if (localDocs.open) { setLocalDocs(state => ({ ...state, open: false })); return true }
      if (showSelfCheck) { localStorage.setItem('zlk-selfcheck', build?.versionName ?? ''); setShowSelfCheck(false); return true }
      if (showUpdate) { localStorage.setItem('ziliaoku-last-version', __APP_VERSION__); setShowUpdate(false); return true }
      if (importMenu) { setImportMenu(false); return true }
      if (modal) { setModal(null); return true }
      if (selectedDocument) { setSelectedDocument(null); void reload(); return true }
      const previous = pageHistory.current.pop()
      if (previous) { currentPage.current = previous; updatePage(previous); return true }
      if (page !== 'home') { currentPage.current = 'home'; updatePage('home'); return true }
      return false
    }
    ;(window as unknown as { libraryBack: () => boolean }).libraryBack = back
    // Esc 关闭当前浮层（弹窗/导入菜单/长按菜单/阅读器），符合桌面与浏览器通用直觉
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return
      if (tileMenu) { setTileMenu(null); return }
      if (trashTarget) { setTrashTarget(null); return }
      back()
    }
    window.addEventListener('keydown', onKeyDown)
    return () => {
      window.removeEventListener('keydown', onKeyDown)
      delete (window as unknown as { libraryBack?: () => boolean }).libraryBack
    }
  }, [page, modal, importMenu, selectedDocument, tileMenu, trashTarget, renameTarget, pendingImport, localDocs.open, showSelfCheck, showUpdate, build])

  // 原生扫盘结果回到这里（Kotlin 侧扫完调用 window.__localDocs）
  useEffect(() => {
    const host = window as unknown as { __localDocs?: (json: string, denied: boolean) => void }
    host.__localDocs = (json, denied) => {
      let files: { name: string; path: string; size: number; mtime: number; ext: string }[] = []
      try { files = JSON.parse(json) as typeof files } catch { files = [] }
      setLocalDocs({ open: true, loading: false, denied, files })
    }
    return () => { delete host.__localDocs }
  }, [])

  /** 「手机里的文档」：有全盘权限就直接扫，没有就跳系统设置让用户开一次。 */
  const scanLocalDocs = () => {
    const bridge = (window as unknown as { LocalFiles?: { hasAccess: () => boolean; requestAccess: () => void; scan: () => void; importPaths: (paths: string) => void } }).LocalFiles
    if (!bridge) { void pickFiles(); return }
    if (!bridge.hasAccess()) {
      bridge.requestAccess()
      setToast('去设置里打开「所有文件访问权限」，回来再点一次就行')
      return
    }
    setLocalDocs({ open: true, loading: true, denied: false, files: [] })
    bridge.scan()
  }

  /** 选中后交给原生复制，800ms 内的 pending 轮询会自动把它们导进书架。 */
  const importLocalDocs = (paths: string[]) => {
    const bridge = (window as unknown as { LocalFiles?: { importPaths: (paths: string) => void } }).LocalFiles
    if (!bridge || !paths.length) return
    setLocalDocs(state => ({ ...state, open: false }))
    // 点下去立刻转圈，别等 800ms 轮询才有反应；原生落盘+轮询导入期间持续显示
    setBusy(true)
    setImportLabel(paths.length === 1 ? '正在导入…' : `正在导入 ${paths.length} 份…`)
    bridge.importPaths(JSON.stringify(paths))
    // 兜底：若原生侧没产出待导入文件，10 秒后收掉转圈，避免卡死
    window.setTimeout(() => { if (!importing.current) { setBusy(false); setImportLabel('') } }, 10000)
  }

  const pickFiles = async () => {
    const bridge = (window as unknown as { LibraryImport?: { pick: () => void } }).LibraryImport
    if (bridge) { bridge.pick(); return }    if ('__TAURI_INTERNALS__' in window) {
      try {
        const [{ open }, { readFile }] = await Promise.all([
          import('@tauri-apps/plugin-dialog'),
          import('@tauri-apps/plugin-fs'),
        ])
        const selected = await open({ multiple: true, directory: false, filters: [{ name: '课件与资料', extensions: PICKER_EXTENSIONS }] })
        const paths = selected ? (Array.isArray(selected) ? selected : [selected]) : []
        if (!paths.length) return
        const files = await Promise.all(paths.map(async filePath => {
          const bytes = await readFile(filePath)
          const name = filePath.split(/[\\/]/).pop() || '未命名资料'
          // 以前只认 pdf/png/jpg 三种，webp/gif/heic/avif 全被塞成 octet-stream，
          // 打开就变成一屏二进制乱码。这里按扩展名 + 文件头统一判定。
          const type = resolveMime(name, null, new Uint8Array(bytes.slice(0, 16)))
          return new File([bytes], name, { type })
        }))
        await importFiles(files)
      } catch (error) {
        setToast(`选择文件失败：${error instanceof Error ? error.message : String(error)}`)
      }
      return
    }
    fileInput.current?.click()
  }
  const sharedHandler = useRef<(files: File[]) => Promise<boolean>>(async () => false)
  useEffect(() => {
    const bridge = (window as unknown as { LibraryImport?: { pending: () => string; acknowledge: (id: string) => void } }).LibraryImport
    if (!bridge) return
    let running = false
    const timer = window.setInterval(() => {
      if (running || importing.current) return
      // 退到后台别再敲桥：WebView 被回收后 Java 接口会抛
      // 「Java exception was raised during method invocation」，以前会当成导入失败弹到界面上。
      if (document.visibilityState !== 'visible') return
      running = true
      void (async () => {
        let files: { id: string; name: string; size: number; type: string; path: string; hash: string }[] = []
        try {
          files = JSON.parse(bridge.pending()) as typeof files
        } catch {
          // 桥暂时不可用（WebView 重载/Activity 重建）：这一轮当没有待导入文件，不打扰用户
          return
        }
        if (!files.length) return
        importing.current = true
        setBusy(true)
        let added = 0
        let duplicates = 0
        const failures: string[] = []
        try {
          const existing = new Set(documentsRef.current.filter(document => !document.deletedAt).map(document => document.hash))
          for (const file of files) {
            setImportLabel(file.name)
            try {
              if (existing.has(file.hash)) { duplicates += 1; continue }
              // 文件已在原生侧落盘并算好 SHA-256，这里只让 Rust 流式移入资料库并写元数据，JS 不碰字节
              const id = crypto.randomUUID()
              await invoke('import_cached_file', { id, sourcePath: file.path })
              const extension = file.name.includes('.') ? file.name.split('.').pop()!.toLowerCase() : 'file'
              await putDocument({
                id, name: file.name, extension, size: file.size, hash: file.hash,
                importedAt: Date.now(), lastReadAt: null, progress: 0, shelfIds: [],
                course: selectedCourseRef.current, deletedAt: null, starredAt: null, pinnedAt: null, blob: new Blob(), cover: null,
              })
              existing.add(file.hash)
              added += 1
            } catch {
              failures.push(file.name)
            } finally {
              bridge.acknowledge(file.id)
            }
          }
        } finally {
          importing.current = false
          setBusy(false)
          setImportLabel('')
        }
        await reloadRef.current()
        setToast(failures.length ? `导入完成：成功 ${added} 份，失败 ${failures.length} 份（${failures.join('、')}）` : duplicates ? `已导入 ${added} 份资料，跳过 ${duplicates} 个重复文件` : `已导入 ${added} 份资料`)
      })().catch(() => { importing.current = false; setBusy(false); setImportLabel(''); setToast('这次导入没成功，回书架再试一次') }).finally(() => { running = false })
    }, 800)
    return () => clearInterval(timer)
  }, [])

  const reload = async () => {
    const [nextDocuments, nextShelves, nextNotes] = await Promise.all([getDocuments(), getShelves(), getNotes()])
    setDocuments(nextDocuments)
    setShelves(nextShelves)
    setNotes(nextNotes.sort((a, b) => b.updatedAt - a.updatedAt))
  }
  reloadRef.current = reload

  useEffect(() => {
    let mounted = true
    // 兜底：本地库打不开也别让骨架屏一直转，最多等 1.2 秒就放行
    const gate = window.setTimeout(() => { if (mounted) setBooting(false) }, 1200)
    Promise.all([getDocuments(), getShelves(), getNotes()]).then(([nextDocuments, nextShelves, nextNotes]) => {
      if (!mounted) return
      setDocuments(nextDocuments)
      setShelves(nextShelves)
      setNotes(nextNotes.sort((a, b) => b.updatedAt - a.updatedAt))
    }).catch(() => { if (mounted) setToast('本地资料库暂时无法打开') }).finally(() => {
      if (!mounted) return
      window.clearTimeout(gate)
      setBooting(false)
    })
    return () => { mounted = false; window.clearTimeout(gate) }
  }, [])
  useEffect(() => {
    if (!toast) return
    const timer = window.setTimeout(() => setToast(''), 2600)
    return () => window.clearTimeout(timer)
  }, [toast])

  const liveDocuments = useMemo(() => documents.filter(document => !document.deletedAt), [documents])
  const filteredDocuments = useMemo(() => {
    const query = search.trim().toLocaleLowerCase()
    return liveDocuments.filter(document => {
      const matchesShelf = page !== 'shelf' || !selectedShelf || document.shelfIds.includes(selectedShelf)
      const matchesQuery = !query || `${document.name} ${document.extension} ${document.course}`.toLocaleLowerCase().includes(query)
      return matchesShelf && matchesQuery
    }).sort((a, b) => b.importedAt - a.importedAt)
  }, [liveDocuments, page, search, selectedShelf])
  // 搜索框写着「搜索资料、课程或笔记」，以前笔记页根本没按关键词过滤
  const filteredNotes = useMemo(() => {
    const query = search.trim().toLocaleLowerCase()
    if (!query) return notes
    return notes.filter(note => `${note.title} ${note.content}`.toLocaleLowerCase().includes(query))
  }, [notes, search])

  const importFiles = async (files: FileList | File[] | null, courseOverride?: string, options?: ImportOptions) => {
    if (!files?.length || importing.current) return false
    // 确认弹窗还开着时又选了一批：新选择应该替换旧待确认，而不是被 pendingImportRef
    // 直接 return 丢掉。确认按钮传的是同一个数组引用，所以不会误判。
    if (pendingImportRef.current && pendingImportRef.current.files !== files) {
      const payload = { files: Array.from(files), course: courseOverride, options }
      pendingImportRef.current = payload
      setPendingImport(payload)
      return false
    }
    // 第一道：还没确认过就先弹确认单，一个字节都不写库
    if (!pendingImportRef.current) {
      const list = Array.from(files)
      const payload = { files: list, course: courseOverride, options }
      pendingImportRef.current = payload
      setPendingImport(payload)
      return false
    }
    const pending = pendingImportRef.current
    pendingImportRef.current = null
    const resolvedOptions = options ?? pending?.options
    importing.current = true
    setImportMenu(false)
    setBusy(true)
    let added = 0
    let duplicates = 0
    let failed = 0
    const failedNames: string[] = []
    const importedDocs: DocumentRecord[] = []
    try {
      const existingDocs = (await getDocuments()).filter(document => !document.deletedAt)
      const existingHashes = new Set(existingDocs.map(document => document.hash))
      // 单文件容错：try 放在循环内部，一个文件失败只跳过它，不中断整批。
      // 雨课堂批量下载课件走同一条路径，单份课件异常不能拖垮其余课件。
      for (const file of Array.from(files)) {
        try {
          const hash = await hashFile(file)
          if (existingHashes.has(hash)) {
            duplicates += 1
            // 从课程详情直接上传旧文件时，文件虽然早就在资料库，也要挂进这门课，
            // 否则用户看到「重复」但资料夹还是空的。
            const same = existingDocs.find(item => item.hash === hash)
            if (same && courseOverride) {
              // 文件早就在资料库，不代表它已经挂进这门课。以前只 push 进 importedDocs，
              // 不写回 course，课程详情里永远看不到这份资料。
              const linked = { ...same, course: courseOverride }
              await putDocument(linked)
              importedDocs.push(linked)
            }
            continue
          }
          const extension = file.name.includes('.') ? file.name.split('.').pop()!.toLowerCase() : 'file'
          const course = courseOverride ?? selectedCourse
          // 封面只是展示增强，生成失败不能把整份文件判成导入失败。
          const cover = await (course && extension === 'pdf'
            ? createCourseDocumentCover(file)
            : createDocumentCover(file, file.name, course)).catch(() => null)
          const record: DocumentRecord = {
            id: crypto.randomUUID(), name: file.name, extension, size: file.size, hash,
            importedAt: Date.now(), lastReadAt: null, progress: 0, shelfIds: [],
            course, deletedAt: null, starredAt: null, pinnedAt: null, blob: file,
            cover,
          }
          await putDocument(record)
          existingHashes.add(hash)
          importedDocs.push(record)
          added += 1
        } catch (fileError) {
          failed += 1
          failedNames.push(file.name)
        }
      }
      if (courseOverride && !courseNames.includes(courseOverride)) {
        const nextCourses = [...courseNames, courseOverride]
        localStorage.setItem('ziliaoku-courses', JSON.stringify(nextCourses))
        setCourseNames(nextCourses)
      }
      if (courseOverride && importedDocs.length) {
        const incoming = importedDocs.map(document => makeMaterial('document', document.id, document.name, undefined, document.size))
        saveMaterials(courseOverride, addMaterials(loadMaterials(courseOverride), incoming))
        resolvedOptions?.onImported?.(importedDocs)
      }
      await reload()
      if (!courseOverride) setPage('documents')
      const parts = [`已导入 ${added} 份资料`]
      if (duplicates) parts.push(`跳过 ${duplicates} 个重复`)
      if (failed) parts.push(`${failed} 个失败（${failedNames.slice(0, 3).join('、')}${failedNames.length > 3 ? '…' : ''}）`)
      setToast(parts.join('，'))
      return failed === 0
    } catch (error) {
      await reload().catch(() => undefined)
      setToast(`导入失败：${error instanceof Error ? error.message : String(error)}`)
      return false
    } finally {
      importing.current = false
      setBusy(false)
      if (fileInput.current) fileInput.current.value = ''
    }
  }

  sharedHandler.current = files => importFiles(files)

  const openDocument = async (document: DocumentRecord) => {
    const seq = ++openSeq.current
    setOpening(true)
    try {
      const blob = await loadDocumentBlob(document)
      // 快速点 A 再点 B：A 的字节读得慢，不能让它在 B 之后落地。
      if (!isLatestRequest(seq, openSeq.current)) return
      const updated = { ...document, lastReadAt: Date.now(), blob }
      await putDocument(updated)
      if (!isLatestRequest(seq, openSeq.current)) return
      setSelectedDocument(updated)
      await reload()
    } catch (error) {
      if (isLatestRequest(seq, openSeq.current)) setToast(`打开失败：${error instanceof Error ? error.message : String(error)}`)
    } finally {
      if (isLatestRequest(seq, openSeq.current)) setOpening(false)
    }
  }

  const createShelf = async () => {
    const name = draftName.trim()
    if (!name) return
    await putShelf({ id: crypto.randomUUID(), name, createdAt: Date.now() })
    setDraftName('')
    setModal(null)
    await reload()
    setToast('书架已创建')
  }

  // 资料库的「资料集」复用同一张 shelves 表：它本来就是一组资料的名字，
  // 只是资料库把它画成一叠纸，不画文件夹图标。这样旧书架数据不会丢。
  const createCollection = async () => {
    const name = draftName.trim()
    if (!name) return
    await putShelf({ id: crypto.randomUUID(), name, createdAt: Date.now() })
    setDraftName('')
    setModal(null)
    await reload()
    setToast('资料集已创建')
  }

  const removeCollection = async (shelf: ShelfRecord) => {
    if (!window.confirm(`删除资料集「${shelf.name}」？里面的资料不会被删除。`)) return
    await deleteShelf(shelf.id)
    if (selectedShelf === shelf.id) setSelectedShelf(null)
    await reload()
    setToast('资料集已删除')
  }

  const addDocumentsToCollection = async (shelfId: string, ids: string[]) => {
    const targets = documents.filter(document => ids.includes(document.id) && !document.shelfIds.includes(shelfId))
    for (const document of targets) {
      await putDocument({ ...document, shelfIds: [...document.shelfIds, shelfId] })
    }
    await reload()
    if (targets.length) setToast(`已加入 ${targets.length} 份资料`)
  }

  const addCourse = () => {
    const name = draftName.trim()
    if (!name || courseNames.includes(name)) return
    const next = [...courseNames, name]
    localStorage.setItem('ziliaoku-courses', JSON.stringify(next))
    setCourseNames(next)
    setDraftName('')
    setModal(null)
    setToast('课程已添加')
  }

  const saveNote = async () => {
    const title = draftNoteTitle.trim() || '未命名笔记'
    // 阅读页「写笔记」传进来的是 id 为空串的草稿对象；用 ?? 会把它当成有效 id，
    // 于是每条新笔记都写进同一个空 id，后一条覆盖前一条（A01）。
    const record: NoteRecord = {
      id: selectedNote?.id || crypto.randomUUID(), title, content: draftNoteContent,
      updatedAt: Date.now(), documentId: selectedNote?.documentId ?? null,
    }
    await putNote(record)
    setSelectedNote(null)
    setDraftNoteTitle('')
    setDraftNoteContent('')
    setModal(null)
    await reload()
    setToast('笔记已保存')
  }

  const moveToTrash = async (document: DocumentRecord) => {
    await putDocument({ ...document, deletedAt: Date.now() })
    setSelectedDocument(null)
    setTrashTarget(null)
    await reload()
    setToast('已移入最近删除')
  }

  /** 批量移入最近删除。逐份写，单份失败不影响其余，最后如实报数。 */
  const batchMoveToTrash = async (targets: DocumentRecord[]) => {
    const stamp = Date.now()
    let done = 0
    const failed: string[] = []
    for (const document of targets) {
      try { await putDocument({ ...document, deletedAt: stamp }); done += 1 } catch { failed.push(document.name) }
    }
    await reload()
    setToast(failed.length ? `已移入最近删除 ${done} 份，${failed.length} 份没成功` : `已把 ${done} 份资料移入最近删除`)
  }

  const toggleDocumentFlag = async (document: DocumentRecord, flag: 'starredAt' | 'pinnedAt') => {
    const value = document[flag] ? null : Date.now()
    const next = { ...document, [flag]: value }
    // 先改界面再落库：星标动画和金色填充同一帧发生，不等 IndexedDB 回来再整页刷新
    setDocuments(current => current.map(item => item.id === document.id ? next : item))
    try {
      await putDocument(next)
      const message = flag === 'starredAt' ? (value ? '已加星标' : '已取消星标') : (value ? '已置顶' : '已取消置顶')
      // 星标动画 0.62s，提示等它收完再出，避免动画中途整页重渲染抢帧
      if (flag === 'starredAt' && value) window.setTimeout(() => setToast(message), 620)
      else setToast(message)
    } catch {
      setDocuments(current => current.map(item => item.id === document.id ? document : item))
      setToast('没保存成功，再点一次')
    }
  }

  /**
   * 重命名只改显示名，不动后缀：用户把「高数.pdf」改成「高数第一章」也该还是 PDF。
   * 只有他明确敲了新的 .xxx 才按新的来，防止手误会把文件类型改坏。
   */
  const renameDocument = async () => {
    const target = renameTarget
    if (!target) return
    const typed = renameDraft.trim()
    if (!typed) { setToast('名字不能为空'); return }
    const oldExt = target.extension || (target.name.includes('.') ? target.name.split('.').pop() ?? '' : '')
    const hasExt = /\.[^./\\]{1,8}$/.test(typed)
    // 改后缀会让路由和阅读器按错格式走（PDF 改成 .docx 仍按 PDF 渲染）。
    // 这里只允许改主文件名，后缀必须和原文件一致；想转格式请用导出，不要靠改名。
    if (hasExt && oldExt && typed.split('.').pop()!.toLowerCase() !== oldExt.toLowerCase()) {
      setToast('不能改文件后缀，只改前面的名字')
      return
    }
    const name = hasExt || !oldExt ? typed : `${typed}.${oldExt}`
    if (name === target.name) { setRenameTarget(null); return }
    try {
      await putDocument({ ...target, name })
      await reload()
      setToast('已重命名')
      setRenameTarget(null)
    } catch {
      setToast('重命名失败，名字可能已存在')
    }
  }

  /** 我的复习：资料侧三态标记。再点一次同一个状态就是取消，恢复成没标过。 */
  const markDocumentReview = async (document: DocumentRecord, status: ReviewStatus | null) => {
    await putDocument({ ...document, reviewStatus: status, reviewedAt: status ? Date.now() : null })
    await reload()
  }

  const restoreDocument = async (document: DocumentRecord) => {
    await putDocument({ ...document, deletedAt: null })
    await reload()
    setToast('资料已恢复')
  }

  const purgeDocument = async (document: DocumentRecord) => {
    // 彻底删除不可恢复，也不进任何回收站，必须先问一句
    if (!window.confirm(`彻底删除《${document.name}》？删除后无法恢复。`)) return
    await deleteDocument(document)
    await reload()
    setToast('已彻底删除')
  }

  const toggleDocumentShelf = async (shelfId: string) => {
    if (!selectedDocument) return
    // 以列表里的最新记录为准：阅读页里「标记读完」写的是另一份对象，
    // 直接拿 selectedDocument 回写会把进度盖回旧值（A08）。
    const fresh = documents.find(item => item.id === selectedDocument.id) ?? selectedDocument
    const shelfIds = fresh.shelfIds.includes(shelfId)
      ? fresh.shelfIds.filter(id => id !== shelfId)
      : [...fresh.shelfIds, shelfId]
    // blob 必须跟着当前打开的这一份走：列表记录里的 blob 恒为空占位（真身在本机 bin 文件里），
    // 直接用 fresh 会把阅读器已经读出来的二进制换掉，PDF 立刻变成「0 字节」。
    const updated = { ...fresh, shelfIds, blob: selectedDocument.blob.size ? selectedDocument.blob : fresh.blob }
    await putDocument(updated)
    setSelectedDocument(updated)
    await reload()
  }

  /** 阅读进度单独回写：先取最新记录，避免把书架、星标等其它字段覆盖成旧值。 */
  const updateReadingProgress = async (progress: number) => {
    const opened = selectedDocumentRef.current
    if (!opened) return
    const docId = opened.id
    // 翻页会连着触发多次；不排队时后完成的旧请求会把新进度盖回去。
    progressQueue.current = progressQueue.current.then(async () => {
      const fresh = documentsRef.current.find(item => item.id === docId) ?? opened
      const updated = { ...fresh, progress, blob: opened.blob.size ? opened.blob : fresh.blob }
      await putDocument(updated)
      setSelectedDocument(current => (current && current.id === docId ? { ...current, progress } : current))
      setDocuments(current => current.map(item => item.id === docId ? { ...item, progress } : item))
    }).catch(() => { /* 单次进度写失败不阻塞下一次 */ })
    await progressQueue.current
  }

  const exportNote = (note: NoteRecord) => {
    const blob = new Blob([`# ${note.title}\n\n${note.content}`], { type: 'text/markdown;charset=utf-8' })
    const url = URL.createObjectURL(blob)
    const link = document.createElement('a')
    link.href = url
    link.download = `${note.title}.md`
    link.click()
    URL.revokeObjectURL(url)
  }

  const pageTitle = page === 'record' ? '课堂录音' : page === 'home' ? '资料' : page === 'shelf' ? '分类' : page === 'documents' ? '资料库' : page === 'courses' ? '课程中心' : page === 'notes' ? '笔记' : page === 'trash' ? '最近删除' : page === 'import' ? '导入' : page === 'quiz' ? '真题' : page === 'review' ? '我的复习' : page === 'timetable' ? '课表' : page === 'privacy' ? '隐私政策' : '我'

  // 阅读页用的 blob 地址按「当前打开的资料」建一次，换资料时再释放；以前每次渲染都新建一个，从不释放
  const readerUrl = useMemo(() => (selectedDocument ? URL.createObjectURL(selectedDocument.blob) : ''), [selectedDocument?.id, selectedDocument?.blob])
  useEffect(() => () => { if (readerUrl) URL.revokeObjectURL(readerUrl) }, [readerUrl])

  if (selectedDocument) {
    return <Reader document={selectedDocument} shelves={shelves} notes={notes} url={readerUrl} onClose={() => { setSelectedDocument(null); void reload() }} onProgress={progress => void updateReadingProgress(progress)} onTrash={() => void moveToTrash(selectedDocument)} onToggleShelf={shelfId => void toggleDocumentShelf(shelfId)} onNewNote={() => {
      setSelectedNote({ id: '', title: `关于${selectedDocument.name}`, content: '', updatedAt: Date.now(), documentId: selectedDocument.id })
      setDraftNoteTitle(`关于${selectedDocument.name}`)
      setDraftNoteContent('')
      setModal('note')
      setSelectedDocument(null)
    }} />
  }

  return (
    <div className={`app-shell page-${page}`} onDragOver={event => { event.preventDefault() }} onDrop={event => { event.preventDefault(); void importFiles(event.dataTransfer.files) }}>
      <aside className={`sidebar ${mobileNav ? 'sidebar-open' : ''}`}>
        <div className="brand-row"><img src="/app-icon.png" alt="" className="brand-icon" /><span>资料哭</span><button className="icon-button mobile-close" aria-label="关闭导航" onClick={() => setMobileNav(false)}><X size={18} /></button></div>
        
        <nav className="primary-nav">{navItems.map(item => {
          const Icon = item.icon
          return <button key={item.id} className={`nav-item ${page === item.id ? 'active' : ''}`} onClick={() => { setPage(item.id); setMobileNav(false) }}><Icon size={18} strokeWidth={1.8} /><span>{item.label}</span>{item.id === 'documents' && liveDocuments.length > 0 && <small>{liveDocuments.length}</small>}</button>
        })}</nav>
        <div className="nav-caption shelf-caption"><span>我的书架</span><button className="tiny-button" aria-label="新建书架" onClick={() => { setDraftName(''); setModal('shelf') }}><Plus size={15} /></button></div>
        <nav className="shelf-nav">{shelves.map((shelf, index) => <button key={shelf.id} className={`nav-item ${selectedShelf === shelf.id && page === 'shelf' ? 'active' : ''}`} onClick={() => { setSelectedShelf(shelf.id); setPage('shelf'); setMobileNav(false) }}><span className={`shelf-dot shelf-dot-${index % 5}`} /><span>{shelf.name}</span></button>)}{shelves.length === 0 && <div className="sidebar-empty">还没有书架</div>}</nav>
        <div className="sidebar-spacer" />
        <button className={`nav-item settings-link ${page === 'settings' ? 'active' : ''}`} onClick={() => setPage('settings')}><Settings2 size={18} /><span>设置</span></button>
      </aside>
      {mobileNav && <button className="scrim" aria-label="关闭导航" onClick={() => setMobileNav(false)} />}
      <main className="main-area">
        <header className="topbar"><button className="icon-button mobile-menu" aria-label="打开导航" onClick={() => setMobileNav(true)}><Menu size={19} /></button><div className="breadcrumbs"><span>资料哭</span><ChevronRight size={14} /><b>{pageTitle}</b></div><div className="topbar-actions">{page !== 'record' && <label className="search-box"><Search size={16} /><input value={search} onChange={event => setSearch(event.target.value)} placeholder="搜索资料、课程或笔记" /><kbd>⌘ K</kbd></label>}<button className="button button-primary top-import" onClick={() => setImportMenu(true)} disabled={busy}><Plus size={16} />{busy ? '正在导入' : '导入资料'}</button><button className="icon-button" aria-label="新建笔记" title="新建笔记" onClick={() => { setSelectedNote(null); setDraftNoteTitle(''); setDraftNoteContent(''); setModal('note') }}><FilePlus2 size={18} /></button></div></header>
        <input ref={fileInput} className="visually-hidden" type="file" multiple onChange={event => void importFiles(event.target.files)} />
        <div className={`page-content ${pageAnim}`} key={page}>
          {booting ? <Skeleton variant="grid" rows={8} /> : <>
          {page === 'home' && <HomePage documents={filteredDocuments} shelves={shelves} mode={viewMode} onMode={setViewMode} search={search} onSearch={setSearch} onImport={() => setImportMenu(true)} onOpen={document => void openDocument(document)} onToggleStar={document => void toggleDocumentFlag(document, 'starredAt')} onLongPress={(document, x, y) => setTileMenu({ document, x, y, at: Date.now() })} onMenuClose={() => setTileMenu(null)} onBatchTrash={batchMoveToTrash} selectRequest={selectRequest?.page === 'home' ? selectRequest.id : null} onSelectRequestDone={() => setSelectRequest(null)} />}
          {page === 'shelf' && <section><PageHeading title={selectedShelf ? shelves.find(shelf => shelf.id === selectedShelf)?.name ?? '我的书架' : '我的书架'} actions={<button className="button button-secondary" onClick={() => { setDraftName(''); setModal('shelf') }}><Plus size={16} />新建书架</button>} /><div className="shelf-grid">{shelves.map((shelf, index) => <button key={shelf.id} className={`shelf-card ${selectedShelf === shelf.id ? 'selected' : ''}`} onClick={() => setSelectedShelf(selectedShelf === shelf.id ? null : shelf.id)}><div className={`shelf-cover shelf-art-${index % 6}`}><span>{shelf.name.slice(0, 1)}</span><div className="shelf-books"><i /><i /><i /></div></div><b>{shelf.name}</b><small>{liveDocuments.filter(document => document.shelfIds.includes(shelf.id)).length} 份资料</small><button className="shelf-remove" aria-label={`删除${shelf.name}`} onClick={event => { event.stopPropagation(); if (!window.confirm(`删除书架「${shelf.name}」？书架里的资料不会被删除。`)) return; void deleteShelf(shelf.id).then(reload); if (selectedShelf === shelf.id) setSelectedShelf(null) }}><MoreHorizontal size={17} /></button></button>)}</div>{selectedShelf && <div className="shelf-filter-label"><span>书架内资料</span><button onClick={() => setSelectedShelf(null)}>清除筛选 <X size={14} /></button></div>}<DocumentCollection documents={filteredDocuments} mode={viewMode} onMode={setViewMode} onOpen={document => void openDocument(document)} onToggleStar={document => void toggleDocumentFlag(document, 'starredAt')} onLongPress={(document, x, y) => setTileMenu({ document, x, y, at: Date.now() })} emptyTitle={selectedShelf ? '这个书架还没有资料' : '还没有资料'} emptyAction={() => pickFiles()} onBatchTrash={batchMoveToTrash} selectRequest={selectRequest?.page === 'shelf' ? selectRequest.id : null} onSelectRequestDone={() => setSelectRequest(null)} /></section>}
          {page === 'documents' && <DocumentsShelf documents={filteredDocuments} shelves={shelves} mode={viewMode} onMode={setViewMode} onOpen={document => void openDocument(document)} onToggleStar={document => void toggleDocumentFlag(document, 'starredAt')} onLongPress={(document, x, y) => setTileMenu({ document, x, y, at: Date.now() })} onMenuClose={() => setTileMenu(null)} search={search} onSearch={setSearch} onImport={() => pickFiles()} onBatchTrash={batchMoveToTrash} selectRequest={selectRequest?.page === 'documents' ? selectRequest.id : null} onSelectRequestDone={() => setSelectRequest(null)} onCreateCollection={() => { setDraftName(''); setModal('collection') }} onDeleteCollection={shelf => void removeCollection(shelf)} onAddToCollection={addDocumentsToCollection} onOpenQuiz={() => setPage('quiz')} />}
          {page === 'import' && <ImportPage busy={busy} onBack={() => setPage('home')} onLocalImport={() => pickFiles()} onScanDevice={scanLocalDocs} canScanDevice={Boolean((window as unknown as { LocalFiles?: unknown }).LocalFiles)} />}
          {page === 'courses' && <CoursesPage courses={courseNames} documents={liveDocuments} onBack={() => setPage('import')} onCreate={() => { setDraftName(''); setModal('course') }} onSelect={setSelectedCourse} selectedCourse={selectedCourse} onImport={() => pickFiles()} onOpen={document => void openDocument(document)} onRainImport={async (file, course) => { if (!await importFiles([file], course)) throw new Error("保存失败") }} />}
          {page === 'notes' && <NotesPage notes={filteredNotes} documents={liveDocuments} onCreate={() => { setSelectedNote(null); setDraftNoteTitle(''); setDraftNoteContent(''); setModal('note') }} onEdit={note => { setSelectedNote(note); setDraftNoteTitle(note.title); setDraftNoteContent(note.content); setModal('note') }} onDelete={note => { if (window.confirm(`删除笔记「${note.title}」？删除后不能恢复。`)) void deleteNote(note.id).then(reload) }} onExport={exportNote} />}
          {page === 'record' && <ErrorBoundary label="课堂录音"><Recorder initialOpenId={recorderOpenId} onInitialOpen={() => setRecorderOpenId('')} /></ErrorBoundary>}
          {page === 'quiz' && <ErrorBoundary label="真题"><QuizPage /></ErrorBoundary>}
          {page === 'review' && <ErrorBoundary label="我的复习">
            <ReviewPage
              documents={liveDocuments}
              onMark={(document, status) => void markDocumentReview(document, status)}
              onOpenDocument={document => void openDocument(document)}
              onOpenRecording={id => { setRecorderOpenId(id); setPage('record') }}
              onNavigate={target => setPage(target as Page)}
            />
          </ErrorBoundary>}
          {page === 'timetable' && <ErrorBoundary label="课表">
            <TimetablePage
              documents={liveDocuments}
              onOpenDocument={id => { const target = liveDocuments.find(document => document.id === id); if (target) void openDocument(target) }}
              onOpenRecording={id => { setRecorderOpenId(id); setPage('record') }}
              onImport={(files, course, options) => { void importFiles(files, course, options) }}
            />
          </ErrorBoundary>}
          {page === 'privacy' && <ErrorBoundary label="隐私政策"><PrivacyPage onBack={() => setPage('settings')} /></ErrorBoundary>}
          {page === 'trash' && <TrashPage documents={documents.filter(document => document.deletedAt)} onRestore={document => void restoreDocument(document)} onPurge={document => void purgeDocument(document)} onBack={() => setPage('settings')} />}
          </>}
          {page === 'settings' && <ProfilePage documents={liveDocuments} noteCount={notes.length} shelfCount={shelves.length} trashCount={documents.filter(document => document.deletedAt).length} onNavigate={setPage} onOpen={document => void openDocument(document)} />}
        </div>
      </main>
      {importMenu && <div className="import-menu-backdrop" onClick={event => { if (event.target === event.currentTarget) setImportMenu(false) }}><div className="import-menu" role="dialog" aria-modal="true"><div className="import-menu-title"><b>导入资料</b><button className="icon-button" aria-label="关闭导入" onClick={() => setImportMenu(false)}><X size={20} /></button></div>{Boolean((window as unknown as { LocalFiles?: unknown }).LocalFiles) && <button className="import-menu-option" disabled={busy} onClick={() => { setImportMenu(false); scanLocalDocs() }}><FolderOpen size={21} /><span><b>手机里的文档</b></span><ChevronRight size={18} /></button>}<button className="import-menu-option" disabled={busy} onClick={() => pickFiles()}><Upload size={21} /><span><b>选择文件</b></span><ChevronRight size={18} /></button></div></div>}
      {localDocs.open && <LocalDocsDialog docs={localDocs.files} loading={localDocs.loading} denied={localDocs.denied} onClose={() => setLocalDocs(state => ({ ...state, open: false }))} onImport={paths => importLocalDocs(paths)} />}
      {trashTarget && <div className="modal-backdrop" onMouseDown={event => { if (event.target === event.currentTarget) setTrashTarget(null) }}><div className="modal confirm-modal" role="dialog" aria-modal="true"><div className="modal-heading"><div><h2>移入最近删除？</h2><p>《{trashTarget.name}》可在最近删除里找回。</p></div><button className="icon-button" aria-label="取消" onClick={() => setTrashTarget(null)}><X size={18} /></button></div><div className="confirm-actions"><button className="button button-secondary" onClick={() => setTrashTarget(null)}>取消</button><button className="button button-danger" onClick={() => void moveToTrash(trashTarget)}><Trash2 size={15} />移入删除</button></div></div></div>}
      {renameTarget && <div className="modal-backdrop" onMouseDown={event => { if (event.target === event.currentTarget) setRenameTarget(null) }}><div className="modal" role="dialog" aria-modal="true"><div className="modal-heading"><div><h2>重命名</h2></div><button className="icon-button" aria-label="取消" onClick={() => setRenameTarget(null)}><X size={18} /></button></div><label className="field-label">新名字<input autoFocus value={renameDraft} onChange={event => setRenameDraft(event.target.value)} onKeyDown={event => { if (event.key === 'Enter') void renameDocument() }} placeholder="输入新的名字" /></label><div className="modal-footer"><button className="button button-secondary" onClick={() => setRenameTarget(null)}>取消</button><button className="button button-primary" onClick={() => void renameDocument()}><Check size={16} />保存</button></div></div></div>}
      {busy && importLabel && <div className="import-progress-toast" role="status"><Loading size="sm" /><span>正在导入<b>{importLabel}</b></span></div>}
      {opening && <OpeningOverlay />}
      {tileMenu && <><button className="context-scrim" aria-label="关闭菜单" onClick={() => { if (Date.now() - tileMenu.at < 260) return; setTileMenu(null) }} onContextMenu={event => { event.preventDefault(); setTileMenu(null) }} /><div className="context-menu" onClickCapture={event => { if (Date.now() - tileMenu.at < 260) { event.preventDefault(); event.stopPropagation() } }} style={{ left: Math.max(10, Math.min(tileMenu.x - 55, window.innerWidth - 160)), top: Math.max(10, Math.min(tileMenu.y - 20, window.innerHeight - 230)) }}>
        <button onClick={() => { const doc = tileMenu.document; setTileMenu(null); setRenameDraft(doc.name.replace(/\.[^./\\]+$/, '')); setRenameTarget(doc) }}><Pencil size={16} />重命名</button>
        <button onClick={() => { const doc = tileMenu.document; setTileMenu(null); void toggleDocumentFlag(doc, 'starredAt') }}>{tileMenu.document.starredAt ? <><StarOff size={16} />取消收藏</> : <><Star size={16} />收藏</>}</button>
        <button onClick={() => { const doc = tileMenu.document; setTileMenu(null); void toggleDocumentFlag(doc, 'pinnedAt') }}>{tileMenu.document.pinnedAt ? <><PinOff size={16} />取消置顶</> : <><Pin size={16} />置顶</>}</button>
        <button onClick={() => { const doc = tileMenu.document; setTileMenu(null); setSelectRequest({ id: doc.id, page }) }}><ListChecks size={16} />多选</button>
        <button className="danger" onClick={() => { const doc = tileMenu.document; setTileMenu(null); setTrashTarget(doc) }}><Trash2 size={16} />删除</button>
      </div></>}
      {pendingImport && <div className="modal-backdrop" onMouseDown={event => { if (event.target === event.currentTarget) { pendingImportRef.current = null; setPendingImport(null) } }}><div className="modal import-confirm-modal" role="dialog" aria-modal="true">
        <div className="modal-heading"><div><h2>导入这 {pendingImport.files.length} 个文件？</h2></div><button className="icon-button" aria-label="取消" onClick={() => { pendingImportRef.current = null; setPendingImport(null) }}><X size={18} /></button></div>
        <ul className="import-confirm-list">
          {pendingImport.files.slice(0, 5).map(file => <li key={file.name}>{file.name}<small>{Math.round(file.size / 1024)} KB</small></li>)}
          {pendingImport.files.length > 5 && <li className="more">还有 {pendingImport.files.length - 5} 个…</li>}
        </ul>
        <div className="modal-footer">
          <button className="button button-secondary" onClick={() => { pendingImportRef.current = null; setPendingImport(null) }}>取消</button>
          <button className="button button-primary" onClick={() => { const payload = pendingImport; setPendingImport(null); if (payload) void importFiles(payload.files, payload.course, payload.options) }}><Check size={16} />确认导入</button>
        </div>
      </div></div>}
      {modal && <div className="modal-backdrop" onMouseDown={event => { if (event.target === event.currentTarget) setModal(null) }}><div className={`modal ${modal === 'note' ? 'note-modal' : ''}`} role="dialog" aria-modal="true">
        <div className="modal-heading"><div><h2>{modal === 'shelf' ? '新建书架' : modal === 'collection' ? '新建资料集' : modal === 'course' ? '添加课程' : selectedNote?.id ? '编辑笔记' : '新建笔记'}</h2></div><button className="icon-button" aria-label="关闭" onClick={() => setModal(null)}><X size={18} /></button></div>
        {modal === 'note' ? <><input className="note-title-input" autoFocus value={draftNoteTitle} onChange={event => setDraftNoteTitle(event.target.value)} placeholder="笔记标题" /><textarea className="note-content-input" value={draftNoteContent} onChange={event => setDraftNoteContent(event.target.value)} placeholder="记录想法、摘录和待办…" /><div className="modal-footer"><span>本机</span><button className="button button-primary" onClick={() => void saveNote()}><Check size={16} />保存笔记</button></div></> : <><label className="field-label">名称<input autoFocus value={draftName} onChange={event => setDraftName(event.target.value)} onKeyDown={event => event.key === 'Enter' && (modal === 'shelf' ? void createShelf() : modal === 'collection' ? void createCollection() : addCourse())} placeholder={modal === 'shelf' ? '例如：阅读清单' : modal === 'collection' ? '例如：生态学期末' : '例如：现代文学导论'} /></label><div className="modal-footer"><button className="button button-secondary" onClick={() => setModal(null)}>取消</button><button className="button button-primary" onClick={() => modal === 'shelf' ? void createShelf() : modal === 'collection' ? void createCollection() : addCourse()}><Plus size={16} />{modal === 'shelf' ? '创建书架' : modal === 'collection' ? '创建资料集' : '添加课程'}</button></div></>}
      </div></div>}
      {showSelfCheck && build && <div className="modal-backdrop"><div className="modal selfcheck-modal" role="dialog" aria-modal="true"><div className="modal-heading"><div><h2>版本自检</h2><p>先确认你用的是这次装的包</p></div><button className="icon-button" aria-label="关闭" onClick={() => { localStorage.setItem('zlk-selfcheck', build.versionName); setShowSelfCheck(false) }}><X size={18} /></button></div><ul className="update-notes"><li>界面版本：{__APP_VERSION__}</li><li>安装包版本：{build.versionName}</li><li>包名：{build.packageName}</li></ul>{build.versionName !== __APP_VERSION__ ? <p className="selfcheck-bad">安装包已经是 {build.versionName}，界面还停在 {__APP_VERSION__}，说明读的是旧缓存：点「清缓存并重启」即可。</p> : <p className="selfcheck-ok">界面与安装包一致，可以正常使用。</p>}<div className="modal-footer">{build.versionName !== __APP_VERSION__ && <button className="button button-secondary" onClick={() => clearWebCache()}>清缓存并重启</button>}<button className="button button-primary" onClick={() => { localStorage.setItem('zlk-selfcheck', build.versionName); setShowSelfCheck(false) }}><Check size={16} />我知道了</button></div></div></div>}
      {showUpdate && <div className="modal-backdrop"><div className="modal update-modal" role="dialog" aria-modal="true"><div className="modal-heading"><div><h2>更新到 {__APP_VERSION__}（{RELEASE_STATUS}）</h2><p>本次新增功能</p></div><button className="icon-button" aria-label="关闭" onClick={() => { localStorage.setItem('ziliaoku-last-version', __APP_VERSION__); setShowUpdate(false) }}><X size={18} /></button></div><ul className="update-notes">{RELEASE_NOTES.map(note => <li key={note}>{note}</li>)}</ul><div className="modal-footer"><span>音频、笔记、资料只存本机</span><button className="button button-primary" onClick={() => { localStorage.setItem('ziliaoku-last-version', __APP_VERSION__); setShowUpdate(false) }}><Check size={16} />知道了</button></div></div></div>}
      {toast && <div className="toast"><Check size={16} />{toast}</div>}
      <nav className="mobile-tabbar"><button className={['home', 'shelf', 'documents', 'courses', 'import', 'quiz', 'review'].includes(page) ? 'active' : ''} onClick={() => setPage('home')}><BookOpen size={24} strokeWidth={1.7} /><span>书架</span></button><button className={page === 'timetable' ? 'active' : ''} onClick={() => setPage('timetable')}><CalendarDays size={24} strokeWidth={1.7} /><span>课表</span></button><button className={page === 'record' ? 'active' : ''} onClick={() => setPage('record')}><Mic size={24} strokeWidth={1.7} /><span>录音</span></button><button className={['settings', 'notes', 'trash'].includes(page) ? 'active' : ''} onClick={() => setPage('settings')}><UserRound size={24} strokeWidth={1.7} /><span>我</span></button></nav>
    </div>
  )
}

function PageHeading({ title, subtitle, actions }: { title: string; subtitle?: string; actions?: ReactNode }) {
  return <div className="page-heading"><div><h1>{title}</h1>{subtitle && <p>{subtitle}</p>}</div>{actions}</div>
}

// 书架/资料库共用：第一段长按弹菜单，继续按住才进拖拽；浮层跟手，其余卡片按静态槽位让位（手机桌面同款）
const MENU_HOLD_MS = 380

function useGridReorder(enabled: boolean, opts?: { onMenu?: (id: string, x: number, y: number) => void; onMenuClose?: () => void }) {
  const [order, setOrder] = useState<string[]>(() => { try { const v = JSON.parse(localStorage.getItem('ziliaoku-shelf-order') || '[]'); return Array.isArray(v) ? v : [] } catch { return [] } })
  const [dragId, setDragId] = useState<string | null>(null)
  const press = useRef<{ id: string; x: number; y: number; pointerId: number; menuTimer: number; dragTimer: number; stage: 0 | 1 | 2 } | null>(null)
  const ghostRef = useRef<HTMLElement | null>(null)
  const ghostStart = useRef({ x: 0, y: 0 })
  const ghostTo = useRef({ x: 0, y: 0 })
  const ghostRaf = useRef(0)
  const targetRef = useRef<string | null>(null)
  const suppressClick = useRef(false)
  const gridRef = useRef<HTMLDivElement | null>(null)
  const slots = useRef<{ left: number; top: number }[]>([])
  const visualOrder = useRef<string[]>([])
  const shiftMap = useRef<Map<string, { dx: number; dy: number }>>(new Map())
  const dragIdRef = useRef<string | null>(null)
  const optsRef = useRef(opts)
  optsRef.current = opts

  const orderIndex = useMemo(() => (id: string) => { const i = order.indexOf(id); return i < 0 ? Number.MAX_SAFE_INTEGER : i }, [order])

  const tileOf = (id: string) => gridRef.current?.querySelector<HTMLElement>(`[data-doc-id="${id}"]`) ?? null

  // 滚动原则：没在拖拽的时候，一根手指都不许拦，页面必须能自由滑。
  // 以前是 pointerdown 就全局锁 touchmove、等 pointerup 解锁，结果抬手事件一旦被系统手势（小布识屏）吃掉，
  // 锁就永久挂在 document 上，整个 App 所有页面全滑不动——书架、隐私政策、真题全中招。
  // 现在只认一件事：真的进了拖拽（dragIdRef 有值）才拦 touchmove，避免拖卡片时页面跟着滚。
  useEffect(() => {
    const guard = (event: TouchEvent) => {
      if (!dragIdRef.current) return
      if (event.cancelable) event.preventDefault()
    }
    document.addEventListener('touchmove', guard, { passive: false })
    return () => document.removeEventListener('touchmove', guard)
  }, [])

  const clearGhost = () => {
    if (ghostRaf.current) { cancelAnimationFrame(ghostRaf.current); ghostRaf.current = 0 }
    ghostRef.current?.remove()
    ghostRef.current = null
    targetRef.current = null
    dragIdRef.current = null
    if (gridRef.current) gridRef.current.style.touchAction = ''
    setDragId(null)
  }

  const stopPress = () => {
    const p = press.current
    if (p) { window.clearTimeout(p.menuTimer); window.clearTimeout(p.dragTimer) }
    press.current = null
  }

  /** 让位位移只用「按下瞬间抓的静态槽位表」计算，绝不读动画中的实时 rect——那是上下拖时左右乱晃的根因。 */
  const applyShift = () => {
    const grid = gridRef.current
    const shift = shiftMap.current
    if (!grid || shift.size === 0) return
    shiftMap.current = new Map()
    shift.forEach(({ dx, dy }, id) => {
      if (id === dragIdRef.current) return
      const el = tileOf(id)
      if (!el) return
      el.style.transition = 'none'
      el.style.transform = `translate3d(${dx}px, ${dy}px, 0)`
      void el.offsetWidth
      el.style.transition = 'transform 180ms cubic-bezier(.2, .9, .2, 1)'
      el.style.transform = ''
    })
  }

  useLayoutEffect(() => { applyShift() }, [order])

  const commitReorder = (fromId: string, toId: string) => {
    const from = visualOrder.current.indexOf(fromId)
    const to = visualOrder.current.indexOf(toId)
    if (from < 0 || to < 0 || from === to) return
    const a = slots.current[from]
    const b = slots.current[to]
    if (!a || !b) return
    const next = visualOrder.current.slice()
    const shift = new Map<string, { dx: number; dy: number }>()
    // 同一列里上下换位就用交换，不做整排插队——插队会把左右两列全推着横移，看着就是"晃"
    if (Math.abs(a.left - b.left) < 1) {
      next[from] = toId
      next[to] = fromId
      shift.set(fromId, { dx: 0, dy: a.top - b.top })
      shift.set(toId, { dx: 0, dy: b.top - a.top })
    } else {
      next.splice(from, 1)
      next.splice(to, 0, fromId)
      next.forEach((id, newIdx) => {
        const oldIdx = visualOrder.current.indexOf(id)
        const oa = slots.current[oldIdx]
        const ob = slots.current[newIdx]
        if (oldIdx < 0 || oldIdx === newIdx || !oa || !ob) return
        shift.set(id, { dx: oa.left - ob.left, dy: oa.top - ob.top })
      })
    }
    shiftMap.current = shift
    visualOrder.current = next
    setOrder(next)
    try { localStorage.setItem('ziliaoku-shelf-order', JSON.stringify(next)) } catch { /* 存不下就只留内存顺序 */ }
  }

  /** 克隆整卡做浮层：手指按在卡面哪一点，浮层就一直保持那个相对位置，移动只改 translate。 */
  const armDrag = (id: string) => {
    const el = tileOf(id)
    const grid = gridRef.current
    const p = press.current
    if (!el || !grid || !p) return
    const tiles = [...grid.querySelectorAll<HTMLElement>('[data-doc-id]')]
    // 槽位用 offsetLeft/Top 抓：布局坐标不含 transform，不会被上一次没跑完的动画污染（左右乱晃就是这么来的）
    tiles.forEach(tile => { tile.style.transition = 'none'; tile.style.transform = '' })
    slots.current = tiles.map(tile => ({ left: tile.offsetLeft, top: tile.offsetTop }))
    visualOrder.current = tiles.map(tile => tile.dataset.docId || '')
    const rect = el.getBoundingClientRect()
    const ghost = el.cloneNode(true) as HTMLElement
    ghost.classList.add('zlk-drag-ghost')
    ghost.removeAttribute('data-doc-id')
    ghost.style.left = `${rect.left}px`
    ghost.style.top = `${rect.top}px`
    ghost.style.width = `${rect.width}px`
    ghost.style.height = `${rect.height}px`
    ghost.style.transition = 'none'
    document.body.appendChild(ghost)
    grid.style.touchAction = 'none'
    ghostRef.current = ghost
    ghostStart.current = { x: p.x, y: p.y }
    ghostTo.current = { x: p.x, y: p.y }
    dragIdRef.current = id
    setDragId(id)
    optsRef.current?.onMenuClose?.()
    if (navigator.vibrate) navigator.vibrate(12)
  }

  const flushGhost = () => {
    ghostRaf.current = 0
    const ghost = ghostRef.current
    if (!ghost) return
    ghost.style.transform = `translate3d(${ghostTo.current.x - ghostStart.current.x}px, ${ghostTo.current.y - ghostStart.current.y}px, 0) scale(1.06)`
  }

  const gridDown = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (!enabled || event.button > 0) return
    const tile = (event.target as HTMLElement).closest<HTMLElement>('[data-doc-id]')
    if (!tile || !gridRef.current?.contains(tile)) return
    const id = tile.dataset.docId
    if (!id) return
    stopPress()
    clearGhost()
    suppressClick.current = false
    const p = { id, x: event.clientX, y: event.clientY, pointerId: event.pointerId, stage: 0 as 0 | 1 | 2, menuTimer: 0, dragTimer: 0 }
    // 长按只有一个用途：拖拽排序。功能菜单走卡片右上角的「⋯」，不再抢长按手势。
    // 以前是两段（380ms 弹菜单、再 520ms 进拖拽），手指一动就被判成滑走，长按到底能不能拖全看运气。
    p.dragTimer = window.setTimeout(() => {
      if (press.current !== p) return
      p.stage = 2
      suppressClick.current = true
      armDrag(id)
    }, MENU_HOLD_MS)
    press.current = p
  }

  const gridMove = (event: ReactPointerEvent<HTMLDivElement>) => {
    const p = press.current
    if (!p) return
    if (p.stage < 2) {
      // 进拖拽前容一点手指漂移：真机按住不动也会有 3~8px 抖动
      if (Math.hypot(event.clientX - p.x, event.clientY - p.y) > 14) stopPress()
      return
    }
    ghostTo.current = { x: event.clientX, y: event.clientY }
    if (!ghostRaf.current) ghostRaf.current = requestAnimationFrame(flushGhost)
    const hit = document.elementFromPoint(event.clientX, event.clientY)?.closest<HTMLElement>('[data-doc-id]')
    if (!hit || hit.dataset.docId === p.id) return
    const overId = hit.dataset.docId
    if (!overId || overId === targetRef.current) return
    // 滞回：指针要进到卡片里侧 10px 的区域才换位，卡在两格缝上不会来回反复
    const r = hit.getBoundingClientRect()
    if (event.clientX < r.left + 10 || event.clientX > r.right - 10) return
    if (event.clientY < r.top + 10 || event.clientY > r.bottom - 10) return
    targetRef.current = overId
    commitReorder(p.id, overId)
  }

  const gridUp = () => {
    const held = press.current
    const dragged = held?.stage === 2
    if (held) { try { gridRef.current?.releasePointerCapture(held.pointerId) } catch { /* 已经释放过 */ } }
    stopPress()
    if (!ghostRef.current) return
    const ghost = ghostRef.current
    const base = ghost.style.transform || ''
    ghost.style.transition = 'transform 200ms cubic-bezier(.22, .9, .24, 1), opacity 200ms ease'
    ghost.style.transform = `${base} scale(.96)`
    ghost.style.opacity = '0'
    window.setTimeout(() => { if (ghostRef.current === ghost) clearGhost(); else ghost.remove() }, 210)
    dragIdRef.current = null
    setDragId(null)
    if (dragged) {
      suppressClick.current = true
      window.setTimeout(() => { suppressClick.current = false }, 320)
    }
  }

  const handleOpen = (document: DocumentRecord, open: (document: DocumentRecord) => void) => {
    if (suppressClick.current) { suppressClick.current = false; return }
    open(document)
  }

  useEffect(() => () => { stopPress(); clearGhost() }, [])

  return { orderIndex, dragId, gridRef, handleOpen, gridProps: { onPointerDown: gridDown, onPointerMove: gridMove, onPointerUp: gridUp, onPointerCancel: gridUp } }
}

function HomePage({ documents, shelves, mode, onMode, search, onSearch, onImport, onOpen, onToggleStar, onLongPress, onMenuClose, onBatchTrash, selectRequest, onSelectRequestDone }: {
  documents: DocumentRecord[]; shelves: ShelfRecord[]; mode: ViewMode; onMode: (mode: ViewMode) => void; search: string; onSearch: (value: string) => void; onImport: () => void; onOpen: (document: DocumentRecord) => void; onToggleStar: (document: DocumentRecord) => void; onLongPress: (document: DocumentRecord, x: number, y: number) => void; onMenuClose: () => void; onBatchTrash: (documents: DocumentRecord[]) => Promise<void>; selectRequest?: string | null; onSelectRequestDone?: () => void
}) {
  const [sort, setSort] = useState<'default' | 'progress' | 'name' | 'category'>('default')
  const [gridCols, setGridCols] = useGridCols()
  const [activeShelf, setActiveShelf] = useState<string | null>(null)
  const selection = useDocumentSelection({ onBatchTrash, selectRequest, onSelectRequestDone })
  const docRef = useRef(documents)
  docRef.current = documents
  const drag = useGridReorder(sort === 'default' && !selection.selectMode, {
    onMenu: (id, x, y) => { const found = docRef.current.find(document => document.id === id); if (found) onLongPress(found, x, y) },
    onMenuClose,
  })
  const visible = documents.filter(document => !activeShelf || document.shelfIds.includes(activeShelf)).sort((a, b) => {
    if (sort === 'progress') return b.progress - a.progress || b.importedAt - a.importedAt
    if (sort === 'name') return a.name.localeCompare(b.name, 'zh-CN')
    if (sort === 'category') return (a.course || '个人资料').localeCompare(b.course || '个人资料', 'zh-CN') || a.name.localeCompare(b.name, 'zh-CN')
    // 只有「置顶」会排到最前；收藏只是打个星标，不动位置。
    return (flagOrder(b) - flagOrder(a)) || drag.orderIndex(a.id) - drag.orderIndex(b.id) || b.importedAt - a.importedAt
  })
  const sortOptions: { id: typeof sort; label: string }[] = [
    { id: 'default', label: '默认' }, { id: 'progress', label: '进度' }, { id: 'name', label: '书名' }, { id: 'category', label: '分类' },
  ]
  return <section className="home-page weread-home">
    <div className="mobile-home-search"><Search size={18} /><input value={search} onChange={event => onSearch(event.target.value)} placeholder="搜索书名、作者或笔记" aria-label="搜索资料" /><button type="button" className="home-search-add" aria-label="导入资料" onClick={onImport}><Plus size={22} strokeWidth={1.6} /></button></div>
    {!selection.selectMode && <ShelfTabs current="home" />}
    <div className="shelf-home-heading"><div><h1>书架</h1><p>{documents.length} 份资料 · {shelves.length} 个分类</p></div><button className="icon-button shelf-add" aria-label="导入资料" title="导入资料" onClick={onImport}><Plus size={22} /></button></div>
    <div className="book-sort-row">
      <div className="book-sort-tabs" role="tablist" aria-label="书架排序">{sortOptions.map(option => <button key={option.id} className={sort === option.id ? 'active' : ''} role="tab" aria-selected={sort === option.id} onClick={() => setSort(option.id)}>{option.label}</button>)}</div>
      <div className="home-view-switch" role="group" aria-label="书架排列">
        <button type="button" title="封面视图" aria-label="封面视图" className={mode === 'cover' ? 'active' : ''} onClick={() => onMode('cover')}><BookOpen size={16} /></button>
        <button type="button" title="网格视图" aria-label="网格视图" className={mode === 'grid' ? 'active' : ''} onClick={() => onMode('grid')}><Grid2X2 size={16} /></button>
        <button type="button" title="列表视图" aria-label="列表视图" className={mode === 'list' ? 'active' : ''} onClick={() => onMode('list')}><List size={16} /></button>
        <button type="button" title="多选" aria-label="多选" onClick={() => selection.setSelectMode(true)}><Check size={16} /></button>
        <button type="button" className="grid-cols-chip" aria-label={`每行 ${gridCols} 个，点一下换一档`} onClick={() => setGridCols(nextGridCols(gridCols))}>{gridCols} 列</button>
      </div>
    </div>
    {sort === 'category' && shelves.length > 0 && <div className="home-shelf-tabs"><button className={!activeShelf ? 'active' : ''} onClick={() => setActiveShelf(null)}>全部</button>{shelves.map(shelf => <button key={shelf.id} className={activeShelf === shelf.id ? 'active' : ''} onClick={() => setActiveShelf(activeShelf === shelf.id ? null : shelf.id)}>{shelf.name}</button>)}</div>}
    {selection.selectMode && <DocumentSelectionBar visible={visible} selection={selection} />}
    {visible.length > 0 ? <div ref={drag.gridRef} className={`weread-book-grid mode-${mode}${drag.dragId ? ' is-dragging' : ''}${selection.selectMode ? ' is-selecting' : ''}`} style={mode === 'list' ? undefined : { gridTemplateColumns: `repeat(${gridCols}, minmax(0, 1fr))` }} {...drag.gridProps}>{visible.map((document, index) => <DocumentTile key={document.id} document={document} index={index} onOpen={selection.selectMode ? selection.togglePick : d => drag.handleOpen(d, onOpen)} onToggleStar={onToggleStar} onLongPress={selection.selectMode ? undefined : onLongPress} selectMode={selection.selectMode} selected={selection.picked.includes(document.id)} dragManaged={sort === 'default' && !selection.selectMode} isDragging={drag.dragId === document.id} />)}{!selection.selectMode && <button className="book-add-tile" onClick={onImport} aria-label="添加资料"><Plus size={42} strokeWidth={1.2} /></button>}</div> : <div className="weread-empty"><BookOpen size={34} strokeWidth={1.3} /><b>{search ? '没找到相关资料' : '书架还没有书'}</b><button onClick={onImport}><Plus size={17} />添加资料</button></div>}
  </section>
}

function LocalDocsDialog({ docs, loading, denied, onClose, onImport }: {
  docs: { name: string; path: string; size: number; mtime: number; ext: string }[]
  loading: boolean
  denied: boolean
  onClose: () => void
  onImport: (paths: string[]) => void
}) {
  const [tab, setTab] = useState<'all' | 'pdf' | 'word' | 'sheet' | 'other'>('all')
  const [query, setQuery] = useState('')
  const [selected, setSelected] = useState<Set<string>>(() => new Set())
  const extOf = localDocExt
  const counts = countLocalDocs(docs)
  const visible = filterLocalDocs(docs, tab, query)
  const toggle = (path: string) => setSelected(existing => {
    const next = new Set(existing)
    if (next.has(path)) next.delete(path); else next.add(path)
    return next
  })
  const tabs: { id: typeof tab; label: string }[] = [
    { id: 'all', label: '全部' }, { id: 'pdf', label: 'PDF' }, { id: 'word', label: 'Word' }, { id: 'sheet', label: '表格/PPT' }, { id: 'other', label: '其他' },
  ]
  return <div className="import-menu-backdrop local-docs-backdrop" onClick={event => { if (event.target === event.currentTarget) onClose() }}><div className="import-menu local-docs-menu" role="dialog" aria-modal="true">
    <div className="import-menu-title"><b>手机里的文档</b><button className="icon-button" aria-label="关闭" onClick={onClose}><X size={20} /></button></div>
    {loading && <p className="local-docs-note">正在扫描手机存储…</p>}
    {denied && <div className="local-docs-note"><p>系统还没给「所有文件访问权限」，给了才能直接列文件。</p><button className="button button-primary" onClick={() => (window as unknown as { LocalFiles?: { requestAccess: () => void } }).LocalFiles?.requestAccess()}>去设置里打开</button></div>}
    {!loading && !denied && docs.length === 0 && <p className="local-docs-note">没扫到文档。照片、PDF、Word、Excel、PPT、txt 都在扫描范围里。</p>}
    {!loading && !denied && docs.length > 0 && <>
      <div className="local-docs-tabs" role="tablist" aria-label="按格式筛选">{tabs.map(item => <button key={item.id} role="tab" aria-selected={tab === item.id} className={tab === item.id ? 'active' : ''} onClick={() => setTab(item.id)}>{item.label}<small>{counts[item.id]}</small></button>)}</div>
      <div className="local-docs-search"><Search size={16} /><input value={query} onChange={event => setQuery(event.target.value)} placeholder="搜文件名" aria-label="搜索文件名" />{query && <button aria-label="清空搜索" onClick={() => setQuery('')}><X size={15} /></button>}</div>
      <div className="local-docs-bar"><span>共 {visible.length} 个{selected.size ? ` · 已选 ${selected.size}` : ''}</span>{visible.length > 0 && <button onClick={() => setSelected(existing => { const next = new Set(existing); const allOn = visible.every(file => next.has(file.path)); visible.forEach(file => { if (allOn) next.delete(file.path); else next.add(file.path) }); return next })}>{visible.every(file => selected.has(file.path)) ? '取消全选' : '全选这些'}</button>}</div>
      {visible.length === 0 && <p className="local-docs-note">这个筛选下没有文件。</p>}
      {visible.length > 0 && <ul className="local-docs-list">{visible.map(file => {
        const ext = extOf(file)
        const on = selected.has(file.path)
        return <li key={file.path} className={on ? 'on' : ''}><button onClick={() => toggle(file.path)}><span className={`local-doc-icon kind-${docKind(ext)}`}>{(ext || 'file').slice(0, 4).toUpperCase()}</span><span className="local-doc-meta"><b>{file.name}</b><small>{humanSize(file.size)} · {new Date(file.mtime).toLocaleDateString('zh-CN')}</small></span>{on ? <Check size={18} className="local-doc-check" /> : <Plus size={18} className="local-doc-chevron" />}</button></li>
      })}</ul>}
      <div className="local-docs-footer"><button className="button button-secondary" onClick={onClose}>取消</button><button className="button button-primary" disabled={!selected.size} onClick={() => onImport([...selected])}>导入选中{selected.size ? `（${selected.size}）` : ''}</button></div>
    </>}
  </div></div>
}

function ImportPage({ busy, onBack, onLocalImport, onScanDevice, canScanDevice }: { busy: boolean; onBack: () => void; onLocalImport: () => void; onScanDevice: () => void; canScanDevice: boolean }) {
  return <section className="import-page"><button className="back-link" onClick={onBack}><ChevronLeft size={17} />返回书架</button><PageHeading title="导入资料" /><div className="import-options">
    {canScanDevice && <button className="import-option" onClick={onScanDevice} disabled={busy}><span className="import-option-icon blue"><FolderOpen size={22} /></span><span><b>手机里的文档</b></span><ChevronRight size={19} /></button>}
    <button className="import-option" onClick={onLocalImport} disabled={busy}><span className="import-option-icon blue"><Upload size={22} /></span><span><b>从设备选择</b>{busy && <small>正在导入…</small>}</span><ChevronRight size={19} /></button>
  </div></section>
}

/** 排序权重只看置顶。收藏是「标记」，不是「排序」，点了不搬家。 */
function flagOrder(document: DocumentRecord) { return document.pinnedAt ? 1 : 0 }

/** 文件类型归类，用于「手机里的文档」列表的彩色类型图标。 */
function docKind(ext: string): string {
  if (ext === 'pdf') return 'pdf'
  if (['doc', 'docx', 'wps'].includes(ext)) return 'word'
  if (['xls', 'xlsx', 'csv'].includes(ext)) return 'sheet'
  if (['ppt', 'pptx'].includes(ext)) return 'slide'
  if (['png', 'jpg', 'jpeg', 'webp', 'gif', 'heic', 'avif', 'bmp'].includes(ext)) return 'image'
  if (['txt', 'md', 'log'].includes(ext)) return 'text'
  return 'other'
}

function humanSize(bytes: number) {
  if (bytes >= 1048576) return `${(bytes / 1048576).toFixed(1)} MB`
  return `${Math.max(1, Math.round(bytes / 1024))} KB`
}

function useDocumentSelection({ onBatchTrash, selectRequest, onSelectRequestDone }: {
  onBatchTrash: (documents: DocumentRecord[]) => Promise<void>
  selectRequest?: string | null
  onSelectRequestDone?: () => void
}) {
  const [selectMode, setSelectMode] = useState(false)
  const [picked, setPicked] = useState<string[]>([])
  const [batchBusy, setBatchBusy] = useState(false)
  // 长按菜单里的「多选」只把目标 id 交给当前页，不再跨页跳转
  useEffect(() => {
    if (!selectRequest) return
    setSelectMode(true)
    setPicked([selectRequest])
    onSelectRequestDone?.()
  }, [selectRequest, onSelectRequestDone])
  const exitSelect = () => { setSelectMode(false); setPicked([]) }
  const togglePick = (document: DocumentRecord) => setPicked(previous => previous.includes(document.id) ? previous.filter(id => id !== document.id) : [...previous, document.id])
  const runBatchTrash = async (targets: DocumentRecord[]) => {
    if (!targets.length || batchBusy) return
    if (!window.confirm(`把选中的 ${targets.length} 份资料移入最近删除？可以在「最近删除」里恢复。`)) return
    setBatchBusy(true)
    try { await onBatchTrash(targets); exitSelect() } finally { setBatchBusy(false) }
  }
  return { selectMode, setSelectMode, picked, setPicked, batchBusy, exitSelect, togglePick, runBatchTrash }
}

function DocumentSelectionBar({ visible, selection }: { visible: DocumentRecord[]; selection: ReturnType<typeof useDocumentSelection> }) {
  return createPortal(<div className="select-action-bar">
    <button className="text-button" onClick={() => selection.setPicked(selection.picked.length === visible.length ? [] : visible.map(document => document.id))}>{selection.picked.length === visible.length ? '取消全选' : '全选'}</button>
    <span>已选 {selection.picked.length} 份</span>
    <button className="button button-secondary" onClick={selection.exitSelect}>退出</button>
    <button className="button button-danger" disabled={!selection.picked.length || selection.batchBusy} onClick={() => void selection.runBatchTrash(visible.filter(document => selection.picked.includes(document.id)))}><Trash2 size={15} />{selection.batchBusy ? '处理中…' : '删除'}</button>
  </div>, document.body)
}

function DocumentsShelf({ documents, shelves, mode, onMode, onOpen, onToggleStar, onLongPress, onMenuClose, search, onSearch, onImport, onBatchTrash, selectRequest, onSelectRequestDone, onCreateCollection, onDeleteCollection, onAddToCollection, onOpenQuiz }: { documents: DocumentRecord[]; shelves: ShelfRecord[]; mode: ViewMode; onMode: (mode: ViewMode) => void; onOpen: (document: DocumentRecord) => void; onToggleStar: (document: DocumentRecord) => void; onLongPress: (document: DocumentRecord, x: number, y: number) => void; onMenuClose: () => void; search: string; onSearch: (value: string) => void; onImport: () => void; onBatchTrash: (documents: DocumentRecord[]) => Promise<void>; selectRequest?: string | null; onSelectRequestDone?: () => void; onCreateCollection: () => void; onDeleteCollection: (shelf: ShelfRecord) => void; onAddToCollection: (shelfId: string, ids: string[]) => Promise<void>; onOpenQuiz: () => void }) {
  const [activeCourse, setActiveCourse] = useState('全部')
  const [activeCollection, setActiveCollection] = useState<string | null>(null)
  const [pickerOpen, setPickerOpen] = useState(false)
  const [pickerQuery, setPickerQuery] = useState('')
  const [pickerPicked, setPickerPicked] = useState<string[]>([])
  const [pickerBusy, setPickerBusy] = useState(false)
  // 资料库和书架共用同一档列数
  const [gridCols, setGridCols] = useGridCols()
  // 多选删除：只走「移入最近删除」，不给永久删除开后门
  const [selectMode, setSelectMode] = useState(false)
  const [picked, setPicked] = useState<string[]>([])
  const [batchBusy, setBatchBusy] = useState(false)
  // 长按菜单里的「多选」把目标 id 带进来，进页面就选中那一份
  useEffect(() => {
    if (!selectRequest) return
    setSelectMode(true)
    setPicked([selectRequest])
    onSelectRequestDone?.()
  }, [selectRequest, onSelectRequestDone])
  const currentCollection = shelves.find(shelf => shelf.id === activeCollection) ?? null
  // 进入资料集后，课程分类、拖拽、空状态都只针对这一叠资料。
  const collectionDocuments = useMemo(() => activeCollection ? documents.filter(document => document.shelfIds.includes(activeCollection)) : documents, [documents, activeCollection])
  const courses = useMemo(() => [...new Set(collectionDocuments.map(document => document.course).filter(Boolean))].sort((a, b) => a.localeCompare(b, 'zh-CN')), [collectionDocuments])
  useEffect(() => { if (activeCourse !== '全部' && !courses.includes(activeCourse)) setActiveCourse('全部') }, [activeCourse, courses])
  // 资料集被删掉时，别把页面卡在一个不存在的分组里。
  useEffect(() => { if (activeCollection && !shelves.some(shelf => shelf.id === activeCollection)) setActiveCollection(null) }, [activeCollection, shelves])
  const docRef = useRef(documents)
  docRef.current = documents
  const drag = useGridReorder(!selectMode, {
    onMenu: (id, x, y) => { const found = docRef.current.find(document => document.id === id); if (found) onLongPress(found, x, y) },
    onMenuClose,
  })
  const visible = useMemo(() => [...collectionDocuments].sort((a, b) => {
    const manual = drag.orderIndex(a.id) - drag.orderIndex(b.id)
    const flag = flagOrder(b) - flagOrder(a)
    // 只有置顶压过手动顺序；收藏不参与排序。
    return flag || manual || (a.course || '个人资料').localeCompare(b.course || '个人资料', 'zh-CN') || b.importedAt - a.importedAt
  }).filter(document => activeCourse === '全部' || document.course === activeCourse), [collectionDocuments, activeCourse, drag.orderIndex])
  const exitSelect = () => { setSelectMode(false); setPicked([]) }
  const togglePick = (document: DocumentRecord) => setPicked(previous => previous.includes(document.id) ? previous.filter(id => id !== document.id) : [...previous, document.id])
  const collectionCount = (shelf: ShelfRecord) => documents.filter(document => document.shelfIds.includes(shelf.id)).length
  const openPicker = () => { setPickerQuery(''); setPickerPicked([]); setPickerOpen(true) }
  const pickerDocuments = useMemo(() => {
    const keyword = pickerQuery.trim().toLowerCase()
    return documents.filter(document => !activeCollection || !document.shelfIds.includes(activeCollection)).filter(document => !keyword || document.name.toLowerCase().includes(keyword) || document.course.toLowerCase().includes(keyword))
  }, [documents, activeCollection, pickerQuery])
  const confirmPicker = async () => {
    if (!activeCollection || !pickerPicked.length || pickerBusy) return
    setPickerBusy(true)
    try {
      await onAddToCollection(activeCollection, pickerPicked)
      setPickerOpen(false)
      setPickerPicked([])
    } finally {
      setPickerBusy(false)
    }
  }
  const openCollection = (shelf: ShelfRecord | null) => {
    setActiveCollection(shelf?.id ?? null)
    setActiveCourse('全部')
  }
  const runBatchTrash = async () => {
    const targets = visible.filter(document => picked.includes(document.id))
    if (!targets.length || batchBusy) return
    if (!window.confirm(`把选中的 ${targets.length} 份资料移入最近删除？可以在「最近删除」里恢复。`)) return
    setBatchBusy(true)
    try { await onBatchTrash(targets); exitSelect() } finally { setBatchBusy(false) }
  }
  return <section className={`documents-shelf reference-library${selectMode ? ' is-selecting' : ''}`}>
    <div className="mobile-home-search"><Search size={18} /><input value={search} onChange={event => onSearch(event.target.value)} placeholder="搜索资料" aria-label="搜索资料" /><button type="button" className="home-search-add" aria-label="导入资料" onClick={onImport}><Plus size={22} strokeWidth={1.6} /></button></div>
    <div className="reference-library-heading"><div><h1>资料库</h1></div><span className="reference-library-count">{documents.length} 份资料</span></div>
    {!selectMode && <ShelfTabs current="documents" />}
    <div className="library-collections">
      <button type="button" className={`library-collections-master${activeCollection ? '' : ' is-current'}`} onClick={() => openCollection(null)} aria-label="查看全部资料">
        <span className="library-collections-art" aria-hidden="true"><i /><i /><i /><u /></span>
        <span className="library-collections-copy"><strong>全部资料</strong><em>{documents.length} 份资料 · {PAPER_DOCS.length} 套真题 · {shelves.length} 个资料集</em></span>
        <ChevronRight size={18} />
      </button>
      {activeCollection ? <div className="library-collections-inside">
        <button type="button" className="library-collections-back" onClick={() => openCollection(null)}><ChevronLeft size={13} />全部资料</button>
        <div className="library-collections-inside-title"><span>{currentCollection?.name}</span><button type="button" className="library-collections-add" onClick={openPicker}><Plus size={13} />添加资料</button></div>
      </div> : <div className="library-collections-branches">
        <div className="library-collections-branch-head"><span>资料集</span><button type="button" onClick={onCreateCollection}><Plus size={13} />新建</button></div>
        <div className="library-collections-branch-row">
          <div className="library-collections-branch-wrap library-collections-fixed">
            <button type="button" className="library-collections-branch" onClick={onOpenQuiz}>
              <span className="library-collections-branch-art" data-tone="3" aria-hidden="true"><i /><b>真</b><u /></span>
              <strong>真题</strong>
              <small>{PAPER_DOCS.length} 套真题</small>
            </button>
          </div>
          {shelves.map((shelf, index) => <div className="library-collections-branch-wrap" key={shelf.id}>
            <button type="button" className="library-collections-branch" onClick={() => openCollection(shelf)}>
              <span className="library-collections-branch-art" data-tone={index % 6} aria-hidden="true"><i /><b>{shelf.name.slice(0, 1)}</b><u /></span>
              <strong>{shelf.name}</strong>
              <small>{collectionCount(shelf)} 份资料</small>
            </button>
            <button type="button" className="library-collections-branch-more" aria-label={`删除${shelf.name}`} onClick={() => onDeleteCollection(shelf)}><MoreHorizontal size={14} /></button>
          </div>)}
          <button type="button" className="library-collections-new" onClick={onCreateCollection}><span><Plus size={17} /></span><b>新建资料集</b></button>
        </div>
      </div>}
    </div>
    {courses.length > 0 && <div className="reference-category-tabs" role="tablist" aria-label="课程分类"><button className={activeCourse === '全部' ? 'active' : ''} role="tab" aria-selected={activeCourse === '全部'} onClick={() => setActiveCourse('全部')}>全部</button>{courses.map(course => <button key={course} className={activeCourse === course ? 'active' : ''} role="tab" aria-selected={activeCourse === course} onClick={() => setActiveCourse(course)}>{course}</button>)}</div>}
    {selectMode && createPortal(<div className="select-action-bar">
      <button className="text-button" onClick={() => setPicked(picked.length === visible.length ? [] : visible.map(document => document.id))}>{picked.length === visible.length ? '取消全选' : '全选'}</button>
      <span>已选 {picked.length} 份</span>
      <button className="button button-secondary" onClick={exitSelect}>退出</button>
      <button className="button button-danger" disabled={!picked.length || batchBusy} onClick={() => void runBatchTrash()}><Trash2 size={15} />{batchBusy ? '处理中…' : '删除'}</button>
    </div>, document.body)}
    {selectMode ? null : <div className="reference-library-tools"><span>{activeCourse === '全部' ? (activeCollection ? `资料集 · ${currentCollection?.name ?? ''}` : '全部课程') : activeCourse}</span><div className="view-switch"><button title="封面视图" aria-label="封面视图" className={mode === 'cover' ? 'active' : ''} onClick={() => onMode('cover')}><BookOpen size={16} /></button><button title="网格视图" aria-label="网格视图" className={mode === 'grid' ? 'active' : ''} onClick={() => onMode('grid')}><Grid2X2 size={16} /></button><button title="列表视图" aria-label="列表视图" className={mode === 'list' ? 'active' : ''} onClick={() => onMode('list')}><List size={16} /></button><button title="多选" aria-label="多选" onClick={() => setSelectMode(true)}><Check size={16} /></button></div><button type="button" className="grid-cols-chip" aria-label={`每行 ${gridCols} 个，点一下换一档`} onClick={() => setGridCols(nextGridCols(gridCols))}>{gridCols} 列</button></div>}
    {visible.length ? <div ref={drag.gridRef} className={`document-grid mode-${mode} reference-book-grid${drag.dragId ? ' is-dragging' : ''}`} style={mode === 'list' ? undefined : { gridTemplateColumns: `repeat(${gridCols}, minmax(0, 1fr))` }} {...drag.gridProps}>{visible.map((document, index) => <DocumentTile key={document.id} document={document} index={index} onOpen={selectMode ? togglePick : d => drag.handleOpen(d, onOpen)} onToggleStar={onToggleStar} onLongPress={selectMode ? () => undefined : onLongPress} selectMode={selectMode} selected={picked.includes(document.id)} dragManaged={!selectMode} isDragging={drag.dragId === document.id} />)}{!selectMode && <button className="reference-add-book" onClick={activeCollection ? openPicker : onImport} aria-label={activeCollection ? '添加已有资料' : '添加资料'}><Plus size={30} strokeWidth={1.3} /><span>{activeCollection ? '添加已有资料' : '添加资料'}</span></button>}</div> : <EmptyState title={search ? '没找到相关资料' : activeCollection ? '这个资料集还没有资料' : activeCourse === '全部' ? '还没有资料' : '这门课还没有课件'} action={activeCollection ? openPicker : onImport} />}
    {pickerOpen && activeCollection && createPortal(<div className="library-collection-picker-backdrop" onMouseDown={event => { if (event.target === event.currentTarget) setPickerOpen(false) }}>
      <div className="library-collection-picker" role="dialog" aria-modal="true" aria-label="添加资料到资料集">
        <div className="library-collection-picker-head"><div><b>添加到「{currentCollection?.name}」</b></div><button type="button" aria-label="关闭" onClick={() => setPickerOpen(false)}><X size={17} /></button></div>
        <label className="library-collection-picker-search"><Search size={15} /><input value={pickerQuery} onChange={event => setPickerQuery(event.target.value)} placeholder="搜索资料名或课程" /></label>
        <div className="library-collection-picker-list">{pickerDocuments.length ? pickerDocuments.map(document => {
          const picked = pickerPicked.includes(document.id)
          return <button type="button" key={document.id} className={`library-collection-pick${picked ? ' is-picked' : ''}`} onClick={() => setPickerPicked(previous => previous.includes(document.id) ? previous.filter(id => id !== document.id) : [...previous, document.id])}>
            <span className="library-collection-pick-mark" aria-hidden="true">{document.extension.slice(0, 4).toUpperCase() || 'FILE'}</span>
            <span className="library-collection-pick-main"><b>{document.name}</b><small>{document.course || '未分类'} · {formatSize(document.size)}</small></span>
            <span className="library-collection-pick-check" aria-hidden="true"><Check size={12} /></span>
          </button>
        }) : <div className="library-collection-picker-empty">{pickerQuery ? '没找到资料' : '资料库里的文件都在这了'}</div>}</div>
        <div className="library-collection-picker-foot"><button type="button" className="button button-secondary" onClick={() => setPickerOpen(false)}>取消</button><button type="button" className="button button-primary" disabled={!pickerPicked.length || pickerBusy} onClick={() => void confirmPicker()}>{pickerBusy ? '加入中…' : `加入 ${pickerPicked.length} 份`}</button></div>
      </div>
    </div>, document.body)}
  </section>
}

function DocumentCollection({ documents, mode, onMode, onOpen, onToggleStar, onLongPress, emptyTitle, emptyHint, emptyAction, onBatchTrash, selectRequest, onSelectRequestDone }: { documents: DocumentRecord[]; mode: ViewMode; onMode: (mode: ViewMode) => void; onOpen: (document: DocumentRecord) => void; onToggleStar: (document: DocumentRecord) => void; onLongPress: (document: DocumentRecord, x: number, y: number) => void; emptyTitle: string; emptyHint?: string; emptyAction: () => void; onBatchTrash: (documents: DocumentRecord[]) => Promise<void>; selectRequest?: string | null; onSelectRequestDone?: () => void }) {
  const selection = useDocumentSelection({ onBatchTrash, selectRequest, onSelectRequestDone })
  return <div className={`document-collection${selection.selectMode ? ' is-selecting' : ''}`}>
    <div className="collection-toolbar"><span>{documents.length ? `${documents.length} 份资料` : '资料列表'}</span><div className="view-switch"><button title="封面视图" aria-label="封面视图" className={mode === 'cover' ? 'active' : ''} onClick={() => onMode('cover')}><BookOpen size={16} /></button><button title="网格视图" aria-label="网格视图" className={mode === 'grid' ? 'active' : ''} onClick={() => onMode('grid')}><Grid2X2 size={16} /></button><button title="列表视图" aria-label="列表视图" className={mode === 'list' ? 'active' : ''} onClick={() => onMode('list')}><List size={16} /></button><button title="多选" aria-label="多选" onClick={() => selection.setSelectMode(true)}><Check size={16} /></button></div></div>
    {selection.selectMode && <DocumentSelectionBar visible={documents} selection={selection} />}
    {documents.length ? <div className={`document-grid mode-${mode}`}>{documents.map((document, index) => <DocumentTile key={document.id} document={document} index={index} onOpen={selection.selectMode ? selection.togglePick : onOpen} onToggleStar={onToggleStar} onLongPress={selection.selectMode ? undefined : onLongPress} selectMode={selection.selectMode} selected={selection.picked.includes(document.id)} dragManaged={selection.selectMode} />)}</div> : <EmptyState title={emptyTitle} hint={emptyHint} action={emptyAction} />}
  </div>
}

const STAR_POP_FRAMES: Keyframe[] = [
  { offset: 0, transform: 'scale(.82) rotate(-10deg)' },
  { offset: .10, transform: 'scale(1.08) rotate(-7deg)' },
  { offset: .22, transform: 'scale(1.24) rotate(-2deg)' },
  { offset: .34, transform: 'scale(1.3) rotate(3deg)' },
  { offset: .46, transform: 'scale(1.18) rotate(6deg)' },
  { offset: .58, transform: 'scale(.97) rotate(3deg)' },
  { offset: .70, transform: 'scale(1.06) rotate(-1.5deg)' },
  { offset: .82, transform: 'scale(.99) rotate(.8deg)' },
  { offset: .91, transform: 'scale(1.015) rotate(-.3deg)' },
  { offset: 1, transform: 'scale(1) rotate(0deg)' },
]

function DocumentTile({ document, index, onOpen, onToggleStar, onLongPress, selectMode, selected, dragManaged, isDragging }: { document: DocumentRecord; index: number; onOpen: (document: DocumentRecord) => void; onToggleStar?: (document: DocumentRecord) => void; onLongPress?: (document: DocumentRecord, x: number, y: number) => void; selectMode?: boolean; selected?: boolean; dragManaged?: boolean; isDragging?: boolean }) {
  const preloadCovers = useCoverPreload()
  const [coverUrl, setCoverUrl] = useState(() => document.cover ? URL.createObjectURL(document.cover) : '')
  // 收藏的「弹一下 + 甩一颗小星」：星形节点不重挂载，直接在当前合成层上重播，避免点下去先掉一帧
  const [starBurst, setStarBurst] = useState(0)
  const starGlyph = useRef<HTMLSpanElement | null>(null)
  const playStarBurst = () => {
    const glyph = starGlyph.current
    if (!glyph || window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) return
    glyph.getAnimations().forEach(animation => animation.cancel())
    glyph.animate(STAR_POP_FRAMES, { duration: 560, easing: 'linear', fill: 'both' })
  }
  const coursePdf = Boolean(document.course) && document.extension.toLowerCase() === 'pdf'
  const courseMeta = courseCoverMeta(document.name, document.course)
  const pressTimer = useRef(0)
  const pressStart = useRef({ x: 0, y: 0 })
  const startPress = (x: number, y: number) => {
    if (!onLongPress || dragManaged) return
    pressStart.current = { x, y }
    window.clearTimeout(pressTimer.current)
    pressTimer.current = window.setTimeout(() => {
      ;(navigator as unknown as { vibrate?: (ms: number) => void }).vibrate?.(12)
      onLongPress(document, x, y)
    }, 480)
  }
  const cancelPress = (x: number, y: number) => {
    if (Math.abs(x - pressStart.current.x) > 12 || Math.abs(y - pressStart.current.y) > 12) window.clearTimeout(pressTimer.current)
  }
  useEffect(() => () => { window.clearTimeout(pressTimer.current) }, [])
  const colorClass = coverColors[index % coverColors.length]
  const icon = ['png', 'jpg', 'jpeg', 'webp', 'gif'].includes(document.extension) ? <FileImage /> : <FileText />
  useEffect(() => () => { if (coverUrl) URL.revokeObjectURL(coverUrl) }, [coverUrl])
  useEffect(() => {
    if (!coursePdf || !preloadCovers) return
    let cancelled = false
    const currentUrl = coverUrl
    void (async () => {
      let needsRefresh = !document.cover
      if (document.cover) {
        try {
          const bitmap = await createImageBitmap(document.cover)
          needsRefresh = bitmap.width < bitmap.height
          bitmap.close()
        } catch { needsRefresh = true }
      }
      if (!needsRefresh) return
      if (cancelled) return
      const source = await loadDocumentBlob(document)
      const cover = await createCourseDocumentCover(source) ?? await createDocumentCover(source, document.name, document.course)
      if (!cover || cancelled) return
      await replaceDocumentCover(document, cover)
      if (cancelled) return
      const nextUrl = URL.createObjectURL(cover)
      setCoverUrl(nextUrl)
      if (currentUrl) URL.revokeObjectURL(currentUrl)
    })().catch(() => undefined)
    return () => { cancelled = true }
  }, [coursePdf, preloadCovers, document.id])
  // 老资料/Word/PPT/Excel/文本没有封面时补一张：能解析就画第一页/第一段真实内容，
  // 实在解析不了（压缩包、旧版 Office）也画一张有类型、有标题的设计封面，不再只剩白卡。
  useEffect(() => {
    if (!preloadCovers || coursePdf || coverUrl || !document.id) return
    let cancelled = false
    const showCover = (cover: Blob | null) => {
      if (!cover || cancelled) return
      const nextUrl = URL.createObjectURL(cover)
      setCoverUrl(previous => {
        if (previous) URL.revokeObjectURL(previous)
        return nextUrl
      })
    }
    // 首页和资料库可能同时挂同一份资料；共用一条生成任务，
    // 后挂载的卡片直接等结果，不会因为「已经生成过」而一直白着。
    const existing = documentCoverJobs.get(document.id)
    if (existing) {
      void existing.then(showCover).catch(() => undefined)
      return () => { cancelled = true }
    }
    const job = scheduleDocumentCover(async () => {
      const source = await loadDocumentBlob(document)
      const cover = await createDocumentCover(source, document.name, document.course)
      if (!cover) return null
      await replaceDocumentCover(document, cover)
      return cover
    })
    documentCoverJobs.set(document.id, job)
    void job.then(showCover).catch(() => undefined).finally(() => {
      if (documentCoverJobs.get(document.id) === job) documentCoverJobs.delete(document.id)
    })
    return () => { cancelled = true }
  }, [coursePdf, coverUrl, preloadCovers, document.id, document.name, document.course])
  const showRealCover = preloadCovers && Boolean(coverUrl)
  return <div className={`document-tile-wrap${coursePdf ? ' course-pdf-tile' : ''}${selectMode ? ' is-selecting' : ''}${selected ? ' is-selected' : ''}${isDragging ? ' is-dragging' : ''}`} data-doc-id={document.id}>{selectMode && <span className="tile-check" aria-hidden="true">{selected ? <Check size={14} /> : null}</span>}<button className="document-tile" onClick={() => onOpen(document)}
    onPointerDown={event => startPress(event.clientX, event.clientY)}
    onPointerMove={event => cancelPress(event.clientX, event.clientY)}
    onPointerUp={() => window.clearTimeout(pressTimer.current)}
    onPointerCancel={() => window.clearTimeout(pressTimer.current)}
    onContextMenu={event => { event.preventDefault(); if (dragManaged) return; onLongPress?.(document, event.clientX, event.clientY) }}
    onDragStart={event => event.preventDefault()}><div className={`document-cover ${colorClass} ${showRealCover ? 'has-real-cover' : ''}`}>{showRealCover ? <><img className="real-document-cover" src={coverUrl} alt="" />{coursePdf && <div className="course-cover-title"><span>{courseMeta.chapter || '课件'}</span><strong>{courseMeta.title}</strong></div>}</> : <><div className="cover-topline"><span>{document.extension.toUpperCase()}</span></div><div className="cover-decoration">{icon}</div><div className="designed-cover-mark">{Array.from(document.name.trim().replace(/\.[^.]+$/, ''))[0] || document.extension.slice(0, 1).toUpperCase()}</div><div className="cover-title">{document.name.replace(/\.[^.]+$/, '').slice(0, 30)}</div><div className="cover-footer"><span>{document.course || '个人资料'}</span><span className="cover-rule" /></div></>}{document.progress > 0 && <div className="reading-progress"><i style={{ width: `${document.progress}%` }} /></div>}</div><div className="document-info"><b title={document.name}>{coursePdf ? courseMeta.title : document.name.replace(/\.[^.]+$/, '')}</b><span>{coursePdf ? `${courseMeta.chapter || '课件'} · ${document.course}` : document.course || formatDate(document.lastReadAt ?? document.importedAt)}</span></div></button>{onToggleStar && <button type="button" className={`document-star${document.starredAt ? ' is-starred' : ''}`} aria-label={document.starredAt ? `取消收藏${document.name}` : `收藏${document.name}`} aria-pressed={Boolean(document.starredAt)} title={document.starredAt ? '取消收藏' : '收藏'} onClick={event => { event.stopPropagation(); if (!document.starredAt) { setStarBurst(value => value + 1); playStarBurst() } onToggleStar(document) }}><span ref={starGlyph} className="star-glyph"><Star size={18} fill={document.starredAt ? 'currentColor' : 'none'} /></span>{starBurst > 0 && <span key={`spark-${starBurst}`} className="star-spark" aria-hidden="true"><Star size={6} fill="currentColor" strokeWidth={1.4} /></span>}</button>}{onLongPress && !selectMode && <button type="button" className="tile-more" aria-label={`${document.name} 更多操作`} title="更多" onClick={event => { event.stopPropagation(); const rect = event.currentTarget.getBoundingClientRect(); onLongPress(document, rect.left + rect.width / 2, rect.top + rect.height / 2) }}><MoreHorizontal size={18} /></button>}</div>
}

function TrashPage({ documents, onRestore, onPurge, onBack }: { documents: DocumentRecord[]; onRestore: (document: DocumentRecord) => void; onPurge: (document: DocumentRecord) => void; onBack: () => void }) {
  return <section className="trash-page">
    <button className="back-link" onClick={onBack}><ChevronLeft size={17} />返回</button>
    <PageHeading title="最近删除" subtitle={documents.length ? `${documents.length} 份资料` : undefined} />
    {documents.length ? <div className="trash-list">{documents.map(document => <div className="trash-row" key={document.id}>
      <span className="file-type-icon">{document.extension.toUpperCase().slice(0, 4)}</span>
      <span className="trash-info"><b>{document.name}</b><small>{formatSize(document.size)} · 删除于 {formatDate(document.deletedAt)}</small></span>
      <button className="button button-secondary" onClick={() => onRestore(document)}><RotateCcw size={15} />恢复</button>
      <button className="button button-danger" onClick={() => onPurge(document)}><Trash2 size={15} />彻底删除</button>
    </div>)}</div> : <div className="empty-state"><span className="empty-icon"><Trash2 size={23} /></span><b>最近删除是空的</b><button className="button button-secondary" onClick={onBack}><ChevronLeft size={15} />返回</button></div>}
  </section>
}

function EmptyState({ title, action, label = '导入资料', icon = 'upload', hint }: { title: string; action: () => void; label?: string; icon?: 'upload' | 'note'; hint?: string }) {
  return <div className="empty-state"><span className="empty-icon"><Folder size={23} /></span><b>{title}</b>{hint && <p>{hint}</p>}<button className="button button-secondary" onClick={action}>{icon === 'upload' ? <Upload size={15} /> : <FilePlus2 size={15} />}{label}</button></div>
}

/**
 * 本学期课表占位。
 *
 * 教务系统的课表接口还没接通（各校用强智/青果/正方，一家一套加密），
 * 与其空着，不如把接上之后能给什么写清楚：用户看到的是路线图，不是一个「暂无数据」。
 * 真实课表上线后整块替换成周视图，别在这个组件里堆逻辑。
 */
function TimetablePreview() {
  return <section className="timetable-soon">
    <div className="timetable-soon-head">
      <span className="timetable-soon-tag">敬请期待</span>
      <h3>本学期课表</h3>
      <p>课表还没接进来。接上后，这一周的课会按天排在这里。</p>
    </div>
    <ul className="timetable-soon-list">
      <li><b>课前提醒</b><span>第几节、哪个教室，到点前提醒一次</span></li>
      <li><b>到点开录</b><span>点一下就录，录完自动挂到这门课，不用每次手选课程</span></li>
      <li><b>缺勤自己算</b><span>请假、调课记一笔，期末直接看还差几次</span></li>
    </ul>
  </section>
}

export function CoursesPage({ courses, documents, onBack, onCreate, onSelect, selectedCourse, onImport, onOpen, onRainImport }: { courses: string[]; documents: DocumentRecord[]; onBack: () => void; onCreate: () => void; onSelect: (course: string) => void; selectedCourse: string; onImport: () => void; onOpen: (document: DocumentRecord) => void; onRainImport: (file: File, course: string) => Promise<void> }) {
  const [supported, setSupported] = useState<boolean | null>(null)
  const [connectionState, setConnectionState] = useState<RainState>('checking')
  const [profileName, setProfileName] = useState('')
  const [rainCourses, setRainCourses] = useState<{ classroom_id: string; course_name: string; classroom_name: string; semester_label?: string; teacher_name?: string; presentation_count?: number; courseware_count?: number; resolution_pending?: boolean }[]>([])
  const [selectedClassroom, setSelectedClassroom] = useState('')
  const [lessons, setLessons] = useState<{ lesson_id: string; lesson_name: string; presentation_ids: string[]; classroom: { course_name: string; classroom_name: string } }[]>([])
  const [busyItem, setBusyItem] = useState('')
  const [selectedPpts, setSelectedPpts] = useState<string[]>([])
  const [pptStates, setPptStates] = useState<Record<string, string>>({})
  const [batchRunning, setBatchRunning] = useState(false)
  const batchLock = useRef(false)
  const [batchSummary, setBatchSummary] = useState('')
  const [plan, setPlan] = useState<Record<string, { page_count: number; duplicate_of?: string; reason?: string }>>({})
  const [checkingVersions, setCheckingVersions] = useState(false)
  const courseRequest = useRef(0)
  const [loadingCourses, setLoadingCourses] = useState(false)
  const [loadSeconds, setLoadSeconds] = useState(0)
  const [jobSeconds, setJobSeconds] = useState(0)
  const [batchDetail, setBatchDetail] = useState('')
  const lastPaint = useRef(0)
  const [connectorError, setConnectorError] = useState('')
  const [engineAlive, setEngineAlive] = useState<boolean | null>(null)
  const loginStartedAt = useRef(0)
  const courseDocs = documents.filter(document => document.course)

  const loadRainCourses = async (refresh = false) => {
    setLoadingCourses(true)
    setConnectorError('')
    const startedAt = Date.now()
    const timer = window.setInterval(() => setLoadSeconds(Math.floor((Date.now() - startedAt) / 1000)), 500)
    try {
      const result = await yuketang.courses(refresh)
      if (result.state === 'disconnected') {
        setConnectionState('disconnected')
        setProfileName('')
        setRainCourses([])
        setSelectedClassroom('')
        setLessons([])
        setConnectorError(result.error || '雨课堂登录已失效，请重新扫码登录')
      } else if (result.error) setConnectorError(result.error)
      else {
        setRainCourses(result.courses ?? [])
        setConnectorError(result.errors?.[0]?.error ?? '')
      }
    } catch (error) {
      if (error instanceof YuketangError && error.kind === 'unauthorized') {
        setConnectionState('disconnected')
        setProfileName('')
        setRainCourses([])
        setSelectedClassroom('')
        setLessons([])
      }
      setConnectorError(describeYuketangError(error, '课程课件没取到'))
    }
    finally { window.clearInterval(timer); setLoadSeconds(Math.floor((Date.now() - startedAt) / 1000)); setLoadingCourses(false) }
  }

  useEffect(() => { void invoke<boolean>('rain_import_supported').then(setSupported).catch(() => setSupported(false)) }, [])
  useEffect(() => {
    if (!supported) return
    let live = true
    let didLoadCourses = false
    const dispatch = (event: RainEvent) => setConnectionState(current => nextRainState(current, event, loginStartedAt.current))
    const updateStatus = async () => {
      try {
        const data = await yuketang.status()
        if (!live) return
        setEngineAlive(true)
        dispatch({ type: 'probe', state: data.state })
        if (data.name) setProfileName(data.name)
        if (data.message) setConnectorError(data.message)
        if (data.state === 'connected' && !didLoadCourses) {
          didLoadCourses = true
          await loadRainCourses()
        }
      } catch {
        if (!live) return
        const alive = await invoke<boolean>('rain_connector_alive').catch(() => false)
        if (!live) return
        setEngineAlive(alive)
        dispatch({ type: 'probe_failed' })
      }
    }
    void updateStatus()
    const timer = window.setInterval(() => void updateStatus(), 450)
    return () => { live = false; window.clearInterval(timer) }
  }, [supported])

  const startLogin = async (force = false) => {
    setConnectorError('')
    loginStartedAt.current = Date.now()
    setConnectionState('connecting')
    try {
      // force：二维码过期或看不清时重开一轮，不受"正在等待扫码"限制
      await yuketang.login(force)
    } catch (error) {
      setConnectorError(describeYuketangError(error, '雨课堂连不上'))
      setConnectionState(current => nextRainState(current, { type: 'probe_failed' }))
    }
  }

  const restartEngine = async () => {
    setBusyItem('engine')
    setConnectorError('')
    try {
      const ok = await invoke<boolean>('rain_connector_restart')
      if (ok) {
        setEngineAlive(true)
        loginStartedAt.current = 0
        setConnectionState('checking')
      } else {
        setEngineAlive(false)
        setConnectorError('引擎没起来，再点一次；还不行就重启应用')
      }
    } catch (error) {
      setConnectorError(describeYuketangError(error, '引擎没起来'))
    } finally {
      setBusyItem('')
    }
  }

  const switchAccount = async () => {
    setBusyItem('account')
    setConnectorError('')
    try {
      await yuketang.logout()
      loginStartedAt.current = 0
      setConnectionState('disconnected')
      setProfileName('')
      setRainCourses([])
      setSelectedClassroom('')
      setLessons([])
    } catch (error) { setConnectorError(describeYuketangError(error, '切换账号失败')) }
    finally { setBusyItem('') }
  }

  const selectCourse = async (classroomId: string) => {
    if (batchLock.current) return
    const requestId = ++courseRequest.current
    setSelectedClassroom(classroomId)
    setSelectedPpts([]); setPptStates({}); setPlan({}); setBatchSummary('')
    setLessons([])
    setConnectorError('')
    setBusyItem(`course:${classroomId}`)
    try {
      const result = await yuketang.lessons(classroomId)
      if (requestId !== courseRequest.current) return
      if (result.error) setConnectorError(result.error)
      else setLessons(result.lessons ?? [])
    } catch (error) { setConnectorError(describeYuketangError(error, '课堂课件没取到')) }
    finally { if (requestId === courseRequest.current) setBusyItem('') }
  }

  const checkVersions = async () => {
    const classroom = selectedClassroom
    const requestId = courseRequest.current
    setCheckingVersions(true); setConnectorError('')
    try {
      const result = await yuketang.plan(classroom)
      if (requestId !== courseRequest.current) return
      const next = Object.fromEntries((result.items || []).map(item => [`${item.lesson_id}:${item.presentation_id}`, item]))
      setPlan(next)
      setSelectedPpts(ids => ids.filter(id => !next[id]?.duplicate_of))
      return next
    } catch (error) { if (requestId === courseRequest.current) setConnectorError(describeYuketangError(error, '版本暂时核对不上')) }
    finally { setCheckingVersions(false) }
  }

  const pptItems = lessons.flatMap(lesson => lesson.presentation_ids.map(presentationId => ({ lesson, presentationId, id: `${lesson.lesson_id}:${presentationId}` })))
  const alreadySaved = (lesson: typeof lessons[number], pid: string) => documents.some(document => document.course === (lesson.classroom.course_name || lesson.classroom.classroom_name) && document.name.endsWith(`_${pid}.pdf`))
  const selectableItems = pptItems.filter(item => !plan[item.id]?.duplicate_of && pptStates[item.id] !== '已保存' && !alreadySaved(item.lesson, item.presentationId))
  const runDownloads = async (ids: string[]) => {
    if (batchLock.current || !ids.length) return
    batchLock.current = true; setBatchRunning(true); setConnectorError(''); setBatchSummary(''); setBatchDetail('')
    const jobStartedAt = Date.now()
    const jobTimer = window.setInterval(() => setJobSeconds(Math.floor((Date.now() - jobStartedAt) / 1000)), 500)
    const classroomId = selectedClassroom
    const latestPlan = ids.length > 1 ? await checkVersions() : plan
    if (ids.length > 1 && !latestPlan) { window.clearInterval(jobTimer); batchLock.current = false; setBatchRunning(false); return }
    const requested = new Set(ids)
    for (const id of ids) {
      let replacement = latestPlan?.[id]?.duplicate_of
      const visited = new Set<string>()
      while (replacement && !visited.has(replacement)) {
        visited.add(replacement); requested.add(replacement)
        replacement = latestPlan?.[replacement]?.duplicate_of
      }
    }
    const jobs = pptItems.filter(item => requested.has(item.id) && !latestPlan?.[item.id]?.duplicate_of && pptStates[item.id] !== '已保存' && !alreadySaved(item.lesson, item.presentationId))
    let cursor = 0, completed = 0, failed = 0
    let saveQueue: Promise<void> = Promise.resolve()
    const update = (id: string, status: string) => setPptStates(previous => ({ ...previous, [id]: status }))
    jobs.forEach(item => update(item.id, '等待下载'))
    const worker = async () => {
      while (cursor < jobs.length) {
        const { lesson, presentationId, id } = jobs[cursor++]
        try {
          update(id, '下载中…')
      const response = await yuketang.download({ classroom_id: classroomId, lesson_id: lesson.lesson_id, presentation_id: presentationId })
      setBatchDetail(`已完成 ${completed} / ${jobs.length} 份 · ${lesson.lesson_name}`)
      const blob = await readWithProgress(response, bytes => {
        const nowMs = Date.now()
        if (nowMs - lastPaint.current < 160) return
        lastPaint.current = nowMs
        setBatchDetail(`已完成 ${completed} / ${jobs.length} 份 · ${lesson.lesson_name} ${(bytes / 1048576).toFixed(1)} MB`)
      })
      const disposition = response.headers.get('Content-Disposition') ?? ''
      const encodedName = disposition.match(/filename\*=UTF-8''([^;]+)/i)?.[1]
      const filename = encodedName ? decodeURIComponent(encodedName) : `${lesson.lesson_name}.pdf`
      const course = lesson.classroom.course_name || lesson.classroom.classroom_name
      update(id, '等待保存…')
      const saving = saveQueue.then(() => onRainImport(new File([blob], filename, { type: 'application/pdf' }), course))
      saveQueue = saving.catch(() => undefined)
      await saving
      update(id, '已保存'); completed++
      setSelectedPpts(previous => previous.filter(value => value !== id))
        } catch (error) { failed++; update(id, `失败：${error instanceof Error ? error.message : '下载失败'}`) }
        setBatchSummary(`已保存 ${completed} / ${jobs.length} 份，失败 ${failed} 份`)
      }
    }
    try { await Promise.all([worker(), worker()]) }
    finally { window.clearInterval(jobTimer); setBatchRunning(false); setJobSeconds(Math.floor((Date.now() - jobStartedAt) / 1000)); batchLock.current = false }
  }

  const semesterGroups = rainCourses.reduce<Record<string, typeof rainCourses>>((groups, course) => { const key = course.semester_label || '未注明学期'; (groups[key] ??= []).push(course); return groups }, {})
  return <section><button className="back-link" onClick={onBack}><ChevronLeft size={17} />返回导入</button><PageHeading title="课程中心" actions={<button className="button button-secondary" onClick={onImport}><Upload size={16} />导入本地课件</button>} />
    <TimetablePreview />
    <div className="rain-panel">
      <div className="rain-panel-head"><div className="rain-brand"><span className="rain-brand-icon"><GraduationCap size={19} /></span><span><b>长江雨课堂</b><small>微信确认即完成电脑端授权</small></span></div>{supported === false ? <span className="rain-status">Windows 桌面端</span> : connectionState === 'connected' ? <span className="rain-account-actions"><span className="rain-status online">已连接{profileName ? ` · ${profileName}` : ''}</span><button className="text-button" onClick={() => void switchAccount()} disabled={busyItem === 'account' || batchRunning || checkingVersions}>{busyItem === 'account' ? '切换中…' : '切换账号'}</button></span> : <span className={`rain-status ${connectionState === 'offline' ? 'offline' : ''}`}>{connectionState === 'waiting_scan' ? '等待微信确认' : connectionState === 'connecting' ? '正在获取二维码' : connectionState === 'error' ? '连接失败' : connectionState === 'offline' ? '雨课堂未连接' : connectionState === 'disconnected' ? '未登录' : '检查连接中'}</span>}</div>
      {supported === false ? <div className="rain-unavailable"><QrCode size={22} /><span><b>扫码导入在电脑版可用</b><small>电脑上存好的课件，手机也能接着读。</small></span></div> : supported === null ? <RainProgress stage={0} detail="正在唤醒雨课堂连接" /> : connectionState === 'connected' ? <div className="rain-picker">
        <div className="rain-course-list"><div className="rain-list-title">有课件的课程 {rainCourses.length > 0 && <span>{rainCourses.length}</span>}{loadingCourses && <small> · 已用时 {loadSeconds} 秒</small>}<button className="text-button" onClick={() => void loadRainCourses(true)} disabled={loadingCourses}>刷新</button></div>{loadingCourses ? <RainProgress stage={1} seconds={loadSeconds} detail={rainCourses.length ? `已读到 ${rainCourses.length} 门课，还在往后翻` : '正在按学期拉取课堂和课件'} /> : rainCourses.length ? Object.entries(semesterGroups).map(([semester, group]) => <div className="rain-semester-group" key={semester}><div className="rain-semester-label">{semester}</div>{group.map(course => <button key={course.classroom_id} className={`rain-course ${selectedClassroom === course.classroom_id ? 'active' : ''}`} disabled={batchRunning || checkingVersions} onClick={() => void selectCourse(course.classroom_id)}><span><b>{course.course_name || course.classroom_name}</b><small>{course.presentation_count ?? 0} 份课件 · {course.classroom_name}{course.teacher_name ? ` · ${course.teacher_name}` : ''}</small></span>{busyItem === `course:${course.classroom_id}` ? <Loading size="sm" /> : <ChevronRight size={16} />}</button>)}</div>) : connectorError ? <p className="rain-error">{connectorError}</p> : <div className="rain-empty">这门课没有课件</div>}</div>
        <div className="rain-lesson-list">
          <div className="rain-list-title">{selectedClassroom ? '本课程课件' : '课程课件'}</div>
          {lessons.length > 0 && <div className="rain-batch-toolbar">
            <label><input type="checkbox" aria-label="全选可下载课件" checked={selectableItems.length > 0 && selectableItems.every(item => selectedPpts.includes(item.id))} disabled={batchRunning || checkingVersions || !selectableItems.length} onChange={event => setSelectedPpts(event.target.checked ? selectableItems.map(item => item.id) : [])} />全选</label>
            <span>已选 {selectedPpts.length} / {selectableItems.length} 份</span>
            <button className="button button-secondary" disabled={batchRunning || checkingVersions} onClick={() => void checkVersions()}>{checkingVersions ? '正在对比课件页…' : '检查重复版本'}</button>
            <button className="button button-primary" disabled={batchRunning || checkingVersions || !selectedPpts.length} onClick={() => void runDownloads(selectedPpts)}>{batchRunning ? '批量保存中…' : `保存所选（${selectedPpts.length}）`}</button>
          </div>}
          {batchRunning && <RainProgress stage={3} detail={batchDetail || '正在准备下载'} seconds={jobSeconds} />}
          {batchSummary && <p role="status" className="rain-batch-summary">{batchSummary}</p>}
          {busyItem.startsWith('course:') ? <RainProgress stage={2} detail={lessons.length ? `已找到 ${lessons.length} 节课的课件` : '正在读取这节课的课件'} /> : lessons.length ? lessons.map(lesson => <article key={lesson.lesson_id} className="rain-lesson">
            <div className="rain-lesson-title"><b>{lesson.lesson_name}</b><small>{lesson.presentation_ids.length} 个 PPT 课件</small></div>
            {lesson.presentation_ids.map((presentationId, index) => {
              const itemId = `${lesson.lesson_id}:${presentationId}`
              const info = plan[itemId]
              const duplicate = info?.duplicate_of
              const source = duplicate && pptItems.find(item => item.id === duplicate)
              const status = pptStates[itemId] || (alreadySaved(lesson, presentationId) ? '已保存' : '')
              return <div key={presentationId} className={`rain-presentation-row ${duplicate ? 'rain-duplicate' : ''}`}>
                <label className="rain-presentation-select"><input type="checkbox" aria-label={`选择 ${lesson.lesson_name} 第 ${index + 1} 份`} checked={selectedPpts.includes(itemId)} disabled={batchRunning || checkingVersions || !!duplicate || status === '已保存'} onChange={event => setSelectedPpts(previous => event.target.checked ? [...previous, itemId] : previous.filter(id => id !== itemId))} /><FileText size={15} /><span>{lesson.lesson_name}{lesson.presentation_ids.length > 1 ? ` · 第 ${index + 1} 份` : ''}{info && <small>{info.page_count ? `${info.page_count} 页` : '页数暂时无法确认，不自动排除'}</small>}</span></label>
                <button className="text-button" disabled={batchRunning || checkingVersions || !!duplicate || status === '已保存'} onClick={() => void runDownloads([itemId])}>{status || (duplicate ? '批量保存时跳过' : '下载保存')}</button>
                {status?.startsWith('失败') && <small className="rain-error">{status}</small>}
                {duplicate && <small className="rain-duplicate-reason">{info.reason}，保留「{source ? source.lesson.lesson_name : duplicate}」（编号 {duplicate.split(':').pop()}）。</small>}
              </div>
            })}
          </article>) : connectorError ? <p className="rain-error">{connectorError}</p> : <div className="rain-empty">{selectedClassroom ? '这门课没有课件' : '未选课程'}</div>}
        </div>
      </div> : <div className="rain-connect-body">{connectionState === 'waiting_scan' ? <div className="rain-qr"><img src={yuketang.qrUrl(connectionState)} alt="长江雨课堂微信登录二维码" /><span>使用微信扫一扫并确认登录</span></div> : <div className="rain-qr-placeholder"><QrCode size={35} /><span>{connectionState === 'connecting' ? '正在连接雨课堂并获取实时二维码…' : connectionState === 'offline' ? (engineAlive === false ? '雨课堂引擎没在运行' : '雨课堂引擎没响应') : connectionState === 'error' ? '二维码已过期，点下面按钮重新获取' : '使用微信扫码登录雨课堂'}</span></div>}<div className="rain-connect-copy"><b>{connectionState === 'waiting_scan' ? '微信扫码以读取你的课堂' : connectionState === 'offline' ? '雨课堂引擎没连上' : '连接你的雨课堂账号'}</b><p>仅保存在本机</p>{connectorError && <p className="rain-error">{connectorError}</p>}{connectionState === 'offline' && engineAlive !== true ? <button className="button button-primary" onClick={() => void restartEngine()} disabled={busyItem === 'engine'}><Power size={16} />{busyItem === 'engine' ? '正在启动引擎…' : '启动雨课堂引擎'}</button> : <button className="button button-primary" onClick={() => void startLogin(connectionState === 'waiting_scan' || connectionState === 'error')} disabled={connectionState === 'connecting'}><QrCode size={16} />{connectionState === 'waiting_scan' ? '刷新二维码' : connectionState === 'connecting' ? '正在连接…' : connectionState === 'error' ? '重新获取二维码' : '微信扫码登录'}</button>}</div></div>}
      {supported && connectorError && connectionState === 'connected' && <p className="rain-error rain-error-bottom">{connectorError}</p>}
    </div>
    <div className="course-saved-heading"><div><h2>已保存的课程资料</h2></div><button className="text-button" onClick={onCreate}><Plus size={15} />添加课程</button></div>
    <div className="course-layout"><div className="course-list">{courses.length ? courses.map((course, index) => <button key={course} className={`course-row ${selectedCourse === course ? 'active' : ''}`} onClick={() => onSelect(selectedCourse === course ? '' : course)}><span className={`course-avatar course-avatar-${index % 4}`}><GraduationCap size={19} /></span><span><b>{course}</b><small>{courseDocs.filter(document => document.course === course).length} 份资料</small></span><ChevronRight size={16} /></button>) : <button className="create-shelf-link" onClick={onCreate}><Plus size={16} />添加课程分类</button>}</div><div className="course-content"><div className="course-content-head"><div><h2>{selectedCourse || '全部课程'}</h2></div></div>{courseDocs.filter(document => !selectedCourse || document.course === selectedCourse).length ? courseDocs.filter(document => !selectedCourse || document.course === selectedCourse).map(document => <button key={document.id} className="course-doc-row" onClick={() => onOpen(document)}><span className="file-type-icon">{document.extension.toUpperCase().slice(0, 4)}</span><span><b>{document.name}</b><small>{formatSize(document.size)} · {formatDate(document.importedAt)}</small></span><ChevronRight size={16} /></button>) : <div className="course-empty"><BookOpen size={24} /><b>还没有课件</b></div>}</div></div>
  </section>
}

function NotesPage({ notes, documents, onCreate, onEdit, onDelete, onExport }: { notes: NoteRecord[]; documents: DocumentRecord[]; onCreate: () => void; onEdit: (note: NoteRecord) => void; onDelete: (note: NoteRecord) => void; onExport: (note: NoteRecord) => void }) {
  const [query, setQuery] = useState('')
  const filtered = notes.filter(note => `${note.title} ${note.content}`.toLowerCase().includes(query.toLowerCase()))
  return <section><PageHeading title="我的笔记" actions={<button className="button button-primary" onClick={onCreate}><Plus size={16} />新建笔记</button>} /><label className="notes-search"><Search size={16} /><input value={query} onChange={event => setQuery(event.target.value)} placeholder="搜索笔记内容" /></label>{filtered.length ? <div className="notes-list">{filtered.map(note => { const document = documents.find(item => item.id === note.documentId); return <article className="note-row" key={note.id}><button className="note-row-main" onClick={() => onEdit(note)}><span className="note-row-icon"><FileText size={17} /></span><span><b>{note.title}</b><small>{note.content ? note.content.slice(0, 120) : '正文还没写'}{document && ` · 关联 ${document.name}`}</small></span></button><time>{formatDate(note.updatedAt)}</time><button className="icon-button note-export" title="导出 Markdown" aria-label="导出 Markdown" onClick={() => onExport(note)}><ArrowDownUp size={16} /></button><button className="icon-button note-delete" title="删除笔记" aria-label="删除笔记" onClick={() => onDelete(note)}><X size={16} /></button></article> })}</div> : <EmptyState title={query ? '没找到相关笔记' : '还没有笔记'} action={onCreate} label="新建笔记" icon="note" />}</section>
}

function Reader({ document, shelves, notes, url, onClose, onTrash, onToggleShelf, onNewNote, onProgress }: { document: DocumentRecord; shelves: ShelfRecord[]; notes: NoteRecord[]; url: string; onClose: () => void; onTrash: () => void; onToggleShelf: (shelfId: string) => void; onNewNote: () => void; onProgress: (progress: number) => void }) {
  const [text, setText] = useState('')
  const [imageFailed, setImageFailed] = useState(false)
  const [confirmTrash, setConfirmTrash] = useState(false)
  const [inspectorOpen, setInspectorOpen] = useState(false)
  const [readerPanelTab, setReaderPanelTab] = useState<'page' | 'all' | 'outline'>('page')
  // W3 入口分派：Office/压缩包不进阅读器，改名的 Office 按魔数纠偏
  const [route, setRoute] = useState<Route | null>(null)
  useEffect(() => {
    let alive = true
    setRoute(null)
    void resolveRoute(document.blob, document.name)
      .then(next => { if (alive) setRoute(next) })
      .catch(() => { if (alive) setRoute({ target: 'external', reason: '分派失败', by: 'error' }) })
    return () => { alive = false }
  }, [document.blob, document.name])
  // 侧栏以前写死「还没有笔记」，写完笔记也看不见，这里按当前资料过滤真实笔记
  const documentNotes = notes.filter(note => note.documentId === document.id)
  const [finished, setFinished] = useState(document.progress >= 100)
  useEffect(() => { if (document.progress >= 100) setFinished(true) }, [document.progress])
  useEffect(() => {
    let last = Date.now()
    const timer = window.setInterval(() => {
      const now = Date.now()
      if (globalThis.document.visibilityState === 'visible' && globalThis.document.hasFocus()) {
        const delta = Math.min(5, (now - last) / 1000)
        // 按书累计：每本单独记时长，「阅读时长」页才能一本书一行。
        const readSeconds = (key: string): Record<string, number> => {
          try {
            const parsed = JSON.parse(localStorage.getItem(key) || '{}')
            return parsed && typeof parsed === 'object' ? parsed as Record<string, number> : {}
          } catch { return {} }
        }
        const byDoc = readSeconds('reading-seconds-by-doc')
        byDoc[document.id] = (byDoc[document.id] || 0) + delta
        try { localStorage.setItem('reading-seconds-by-doc', JSON.stringify(byDoc)) } catch { /* 隐私模式忽略 */ }
        // 原有按天统计保留，用于首页/我的总时长。
        const date = new Date().toLocaleDateString('sv-SE')
        const stored = readSeconds('reading-seconds')
        stored[date] = (stored[date] || 0) + delta
        try { localStorage.setItem('reading-seconds', JSON.stringify(stored)) } catch { /* 隐私模式忽略 */ }
      }
      last = now
    }, 5000)
    return () => clearInterval(timer)
  }, [document.id])
  // 纯文本/图片阅读器没有分页，靠 reader-content 自己连续向下滚。
  // 以前这里会把上次 scrollTop 直接赋值，打开就跳到底部；已去掉自动跳转，
  // 只保留手动滚动，打开永远从开头看。
  const openExternal = async () => {
    try {
      const bridge = (window as unknown as { LibraryImport?: { beginExport: (name: string) => string; exportChunk: (id: string, data: string) => void; openExport: (id: string) => void } }).LibraryImport
      if (bridge) {
        const id = bridge.beginExport(document.name)
        // 分块读、分块 base64：不要一次性 arrayBuffer 整个文件，几百 MB 的课件会直接把 WebView 内存打爆。
        // 24576 是 3 的倍数，每块 base64 不会出现中间 padding。
        const CHUNK = 24576
        for (let offset = 0; offset < document.blob.size; offset += CHUNK) {
          const bytes = new Uint8Array(await document.blob.slice(offset, offset + CHUNK).arrayBuffer())
          bridge.exportChunk(id, btoa(String.fromCharCode(...bytes)))
        }
        bridge.openExport(id)
      } else {
        const anchor = globalThis.document.createElement('a'); anchor.href = url; anchor.download = document.name; anchor.click()
      }
    } catch (error) { window.alert(`无法打开：${String(error)}`) }
  }
  // 判定只看文件名 + 实际类型两条线，任何一个说「这是图」就当图渲染，
  // 避免安卓端 octet-stream 把照片打到文本分支变成乱码。
  const imageType = isImageFile(document.name, document.blob.type)
  // 不能只看扩展名：无扩展名/改名文件会被 resolveRoute 按文件头识别成 PDF，
  // 这里若还按 extension 判断，PDF 专属 padding/overflow 样式就不会挂上。
  const pdfType = (route?.target === 'viewer' && route.plugin === 'pdf') || (!route && document.extension === 'pdf')
  const textType = !imageType && !pdfType && isTextFile(document.name, document.blob.type)
  const textMode = textType || (route?.target === 'viewer' && route.plugin === 'text')
  useEffect(() => () => URL.revokeObjectURL(url), [url])
  useEffect(() => {
    if (!textMode) return
    void document.blob.text().then(setText).catch(() => setText('此格式暂不支持预览，请在设备上使用对应应用打开。'))
  }, [document.id, document.blob, textMode])

  return <div className={`reader-shell${pdfType ? ' is-pdf' : ''}${textMode ? ' is-text' : ''}${route?.target === 'viewer' && route.plugin === 'office' ? ' is-office' : ''}${route && 'plugin' in route && route.plugin === 'image' ? ' is-image' : ''}`}><header className="reader-topbar"><button className="icon-button" aria-label="返回" onClick={onClose}><ChevronLeft size={21} /></button><span className="reader-title"><b>{document.name}</b><small>{document.extension.toUpperCase()} · {formatSize(document.size)}</small></span><button className="button button-secondary reader-note" aria-label="写笔记" onClick={onNewNote}><NotebookPen size={16} />写笔记</button><button className="button button-secondary reader-finish" onClick={() => { const next = !finished; setFinished(next); onProgress(next ? 100 : 0) }}>{finished ? "已读完" : "标记读完"}</button><button className="icon-button inspector-toggle" aria-label="显示笔记与目录" onClick={() => setInspectorOpen(!inspectorOpen)}><Info size={20} /></button><button className="icon-button" aria-label="移入最近删除" title="移入最近删除" onClick={() => setConfirmTrash(true)}><MoreHorizontal size={20} /></button></header><div className="reader-body"><aside className="reader-rail"><button className="active" title="笔记" onClick={() => { setInspectorOpen(true); setReaderPanelTab('page') }}><FileText size={18} /></button><button title="阅读目录" onClick={() => { setInspectorOpen(true); setReaderPanelTab('outline') }}><List size={18} /></button></aside><div className="reader-content">{!route ? <OpeningOverlay /> : route.target === 'external' ? <div className="format-container"><div className="reader-panel-empty">{document.extension.toUpperCase()} 用系统应用打开</div><button className="button button-secondary" onClick={() => void openExternal()}>用其他应用打开</button></div> : route.plugin === 'pdf' ? <ErrorBoundary label="PDF 阅读器"><PdfReader blob={document.blob} documentId={document.id} onProgress={onProgress} /></ErrorBoundary> : <ReaderZoom key={document.id} resetKey={document.id} kind={route.plugin === 'epub' ? 'epub' : route.plugin === 'office' ? 'office' : route.plugin === 'image' ? 'image' : 'text'}>{route.plugin === 'epub' ? <ErrorBoundary label="EPUB 阅读器"><EpubReader file={document.blob} documentId={document.id} onProgress={onProgress} /></ErrorBoundary> : route.plugin === 'office' ? <ErrorBoundary label="Office 预览"><OfficeReader file={document.blob} extension={document.extension} onExternal={() => void openExternal()} /></ErrorBoundary> : route.plugin === 'image' ? (imageFailed ? <div className="format-container"><div className="reader-panel-empty">这张图片本机打不开</div><button className="button button-secondary" onClick={() => void openExternal()}>其他应用打开</button></div> : <img src={url} alt={document.name} draggable={false} onError={() => setImageFailed(true)} />) : <><pre>{text}</pre>{!text && <OpeningOverlay />}</>}</ReaderZoom>}</div><aside className={`reader-inspector ${inspectorOpen ? 'inspector-open' : ''}`}><div className="reader-panel-tabs" role="tablist" aria-label="阅读侧栏">{([['page', '本页笔记'], ['all', '全部笔记'], ['outline', '目录']] as const).map(([id, label]) => <button key={id} role="tab" aria-selected={readerPanelTab === id} className={readerPanelTab === id ? 'active' : ''} onClick={() => setReaderPanelTab(id)}>{label}</button>)}<button className="reader-panel-collapse" aria-label="收起侧栏" onClick={() => setInspectorOpen(false)}>‹‹</button></div>{readerPanelTab === 'outline' ? <div className="reader-panel-content"><div className="reader-outline-current"><span>当前阅读</span><b>{document.name.replace(/\.[^.]+$/, '')}</b></div><div className="reader-panel-empty">这份课件没有目录</div></div> : <div className="reader-panel-content"><div className="reader-note-page">阅读进度 {Math.round(document.progress || 0)}%</div><button className="reader-note-card" onClick={onNewNote}><span className="reader-note-mark" /><b>为这一页添加笔记</b></button><div className="reader-note-empty">{documentNotes.length ? '' : (readerPanelTab === 'page' ? '这一页还没有笔记' : '还没有笔记')}</div>{documentNotes.length > 0 && <div className="reader-note-list">{documentNotes.map(note => <div className="reader-note-item" key={note.id}><b>{note.title || '未命名笔记'}</b><small>{note.content.slice(0, 80)}</small></div>)}</div>}<button className="reader-note-compose" onClick={onNewNote}>写下你的疑问或经验…<span>➤</span></button><button className="reader-panel-info" onClick={() => setReaderPanelTab('all')}>{document.name}<small>{formatSize(document.size)} · {formatDate(document.importedAt)}</small></button><div className="reader-shelf-controls"><span>所属资料集</span><div>{document.shelfIds.map(id => { const shelf = shelves.find(item => item.id === id); return shelf ? <button key={id} onClick={() => onToggleShelf(id)}>{shelf.name} <X size={11} /></button> : null })}</div>{shelves.some(shelf => !document.shelfIds.includes(shelf.id)) && <select value="" aria-label="加入资料集" onChange={event => event.target.value && onToggleShelf(event.target.value)}><option value="" disabled>加入资料集…</option>{shelves.filter(shelf => !document.shelfIds.includes(shelf.id)).map(shelf => <option key={shelf.id} value={shelf.id}>{shelf.name}</option>)}</select>}</div><button className="inspector-action comment-placeholder" onClick={() => showComingSoon()}><MessageCircle size={16} />课程评论区<small>尚未开发</small></button></div>}</aside></div>{confirmTrash && <div className="modal-backdrop" onMouseDown={event => { if (event.target === event.currentTarget) setConfirmTrash(false) }}><div className="modal confirm-modal" role="dialog" aria-modal="true"><div className="modal-heading"><div><h2>移入最近删除？</h2><p>《{document.name}》会从书架移除，最近删除里还能找回。</p></div><button className="icon-button" aria-label="取消" onClick={() => setConfirmTrash(false)}><X size={18} /></button></div><div className="confirm-actions"><button className="button button-secondary" onClick={() => setConfirmTrash(false)}>取消</button><button className="button button-danger" onClick={() => { setConfirmTrash(false); onTrash() }}><Trash2 size={15} />移入删除</button></div></div></div>}</div>
}

export default App

/** 边下边报字节，供雨课堂批量下载显示真实进度。 */
async function readWithProgress(response: Response, onBytes: (bytes: number) => void) {
  if (!response.body) {
    const whole = await response.blob()
    onBytes(whole.size)
    return whole
  }
  const reader = response.body.getReader()
  const chunks: Uint8Array[] = []
  let received = 0
  for (;;) {
    const { done, value } = await reader.read()
    if (done) break
    if (value) {
      chunks.push(value)
      received += value.byteLength
      onBytes(received)
    }
  }
  return new Blob(chunks as unknown as BlobPart[], { type: 'application/pdf' })
}
