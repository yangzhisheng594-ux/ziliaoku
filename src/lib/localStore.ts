/**
 * 学习模块本地存储层。
 * 浏览器预览与 Tauri WebView 都走 IndexedDB；音频、批注、错题、投稿只存本机，不上云。
 * 与资料库原有的 ziliaoku-library 库隔离，避免升级时破坏已有数据。
 */

const DATABASE = 'ziliaoku-learning'
// v2：新增 recorder-drafts（录音中的草稿，应用崩溃/断电能找回文稿与音频）
const VERSION = 2

export type Mark = { id: string; offsetMs: number; label: string }
/** 录音文稿里的一句话：说话人、文本、起点（毫秒）。点时间戳能跳回音频对应位置。 */
export type TranscriptEntry = { speaker: string; text: string; offsetMs: number; endMs?: number }
export type Recording = {
  id: string
  title: string
  createdAt: number
  durationMs: number
  /** 手机端系统语音与录音抢麦克风时只存文稿，没有音频文件 */
  blob?: Blob
  marks: Mark[]
  transcript: string
  /** 结构化文稿（旧记录没有）；有了它才能点时间戳跳转 */
  lines?: TranscriptEntry[]
  /** 这条录音里说话人显示名（spk-1 → 老师），旧记录没有 */
  speakerNames?: Record<string, string>
  /**
   * 采集时顺手落盘的裸 PCM 路径（16k/16bit/mono）。
   * 只有安卓本机录音才有；分说话人时拿它跑聚类，跑完由原生侧删掉。
   */
  pcmPath?: string
  /** 我的复习标记：已读 / 再看 / 再读。可选，旧记录没有就是没标过。 */
  reviewStatus?: 'read' | 'again' | 'reread' | null
  reviewedAt?: number | null
}

/** 录音中定期落盘的草稿：正常结束会删掉，只有崩溃/断电时它才会留下来。
 *  id 按会话区分（draft-<startedAt>）：固定成 'draft' 时，新录音的第一个 tick 就会覆盖上次崩溃的草稿。 */
export type RecordingDraft = {
  id: string
  mode: string
  startedAt: number
  elapsedMs: number
  savedAt: number
  marks: Mark[]
  lines: TranscriptEntry[]
  blob?: Blob
}

export type Point = { x: number; y: number }
export type Stroke = {
  id: string
  tool: 'pen' | 'highlight'
  color: string
  width: number
  points: Point[]
}
export type Annotation = {
  id: string
  documentId: string
  page: number
  strokes: Stroke[]
  updatedAt: number
}

export type Material = {
  id: string
  title: string
  course: string
  subject: string
  kind: 'pdf' | 'image'
  source: 'seed' | 'user'
  netdiskUrl: string
  tags: string[]
  likes: number
  createdAt: number
  status: 'approved' | 'pending'
  fileName: string
  blob?: Blob
}

export type QuizQuestion = {
  id: string
  setId: string
  source: 'real' | 'ai'
  course: string
  stem: string
  options: string[]
  answer: number
  analysis: string
}

export type QuizAttempt = {
  id: string
  setId: string
  answers: number[]
  elapsedMs: number
  submittedAt: number
  correct: number
  total: number
}

export type ReviewItem = {
  questionId: string
  wrongCount: number
  favorite: number
  updatedAt: number
  /** 间隔重复的调度状态；旧数据没有这三个字段，读的时候按「今天到期」处理 */
  reps?: number
  intervalDays?: number
  ease?: number
  dueAt?: number
  lapses?: number
}

export type Comment = {
  id: string
  targetId: string
  body: string
  createdAt: number
  status: 'visible' | 'hidden'
}

export type Feedback = {
  id: string
  type: 'bug' | 'idea'
  body: string
  createdAt: number
}

type StoreName = 'recordings' | 'recorder-drafts' | 'annotations' | 'materials' | 'questions' | 'attempts' | 'reviews' | 'comments' | 'feedbacks' | 'meta'

const STORES: StoreName[] = ['recordings', 'recorder-drafts', 'annotations', 'materials', 'questions', 'attempts', 'reviews', 'comments', 'feedbacks', 'meta']

function openDatabase(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(DATABASE, VERSION)
    request.onupgradeneeded = () => {
      const db = request.result
      for (const store of STORES) if (!db.objectStoreNames.contains(store)) db.createObjectStore(store, { keyPath: store === 'reviews' ? 'questionId' : 'id' })
    }
    request.onsuccess = () => resolve(request.result)
    request.onerror = () => reject(request.error)
  })
}

async function requestResult<T>(storeName: StoreName, mode: IDBTransactionMode, operation: (store: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  const db = await openDatabase()
  return new Promise<T>((resolve, reject) => {
    const tx = db.transaction(storeName, mode)
    const request = operation(tx.objectStore(storeName))
    let result: T
    request.onsuccess = () => { result = request.result }
    request.onerror = () => reject(request.error)
    tx.oncomplete = () => { db.close(); resolve(result) }
    tx.onabort = () => { db.close(); reject(tx.error ?? new Error('本地存储事务已取消')) }
    tx.onerror = () => { db.close(); reject(tx.error ?? new Error('本地存储事务失败')) }
  })
}

export function getAll<T>(store: StoreName): Promise<T[]> {
  return requestResult<T[]>(store, 'readonly', s => s.getAll())
}

/** 按主键取单条：连续滚动里一页挂一个批注层，用 getAll 全表扫会把主线程拖住。 */
export function get<T>(store: StoreName, id: string): Promise<T | undefined> {
  return requestResult<T | undefined>(store, 'readonly', s => s.get(id) as IDBRequest<T | undefined>)
}

/** 只要主键：判断资料夹里的引用还存不存在，不必把整段录音/批注读进内存。 */
export function getAllKeys(store: StoreName): Promise<IDBValidKey[]> {
  return requestResult<IDBValidKey[]>(store, 'readonly', s => s.getAllKeys())
}

export function put(store: StoreName, record: unknown): Promise<IDBValidKey> {
  return requestResult<IDBValidKey>(store, 'readwrite', s => s.put(record as Record<string, unknown>))
}

export function remove(store: StoreName, id: string): Promise<undefined> {
  return requestResult<undefined>(store, 'readwrite', s => s.delete(id))
}

export function clear(store: StoreName): Promise<undefined> {
  return requestResult<undefined>(store, 'readwrite', s => s.clear())
}

export function newId(prefix: string) {
  return `${prefix}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`
}

export async function getMeta<T>(id: string, fallback: T): Promise<T> {
  const row = await requestResult<{ id: string; value: string } | undefined>('meta', 'readonly', s => s.get(id))
  if (!row) return fallback
  try { return JSON.parse(row.value) as T } catch { return fallback }
}

export async function setMeta(id: string, value: unknown) {
  await put('meta', { id, value: JSON.stringify(value) })
}

const SENSITIVE = ['加微信', '加V信', '私下交易', '代考', '代写', '作弊', '答案出售', 'vx:', 'QQ群']

export function filterSensitive(text: string) {
  return SENSITIVE.some(word => text.toLowerCase().includes(word.toLowerCase()))
}

export const BAD_WORDS = SENSITIVE

const seedMaterials: Omit<Material, 'id'>[] = [
  { title: '水域生态学 · 期末复习提纲', course: '水域生态学', subject: '专业课', kind: 'pdf', source: 'seed', netdiskUrl: '', tags: ['期末', '提纲'], likes: 0, createdAt: Date.now() - 86400000 * 2, status: 'approved', fileName: '' },
  { title: '高等数学（下）· 历年真题合集', course: '高等数学', subject: '公共课', kind: 'pdf', source: 'seed', netdiskUrl: '', tags: ['真题', '高数'], likes: 0, createdAt: Date.now() - 86400000 * 5, status: 'approved', fileName: '' },
  { title: '大学英语四级 · 写作模板', course: '大学英语', subject: '公共课', kind: 'image', source: 'seed', netdiskUrl: '', tags: ['四级', '写作'], likes: 0, createdAt: Date.now() - 86400000 * 8, status: 'approved', fileName: '' },
  { title: '普通生物学 · 章节思维导图', course: '普通生物学', subject: '专业课', kind: 'image', source: 'seed', netdiskUrl: '', tags: ['导图'], likes: 0, createdAt: Date.now() - 86400000 * 12, status: 'approved', fileName: '' },
]

const seedQuestions: Omit<QuizQuestion, 'id'>[] = [
  { setId: 'set-water', source: 'ai', course: '水域生态学', stem: '水体富营养化的主要限制因子通常是下列哪一项？', options: ['溶解氧', '氮、磷', '水温', '光照强度'], answer: 1, analysis: '淡水水体中氮、磷输入增加是富营养化的主要成因，其中磷常为限制因子。' },
  { setId: 'set-water', source: 'ai', course: '水域生态学', stem: '下列哪一项最能反映水体生态系统的初级生产力？', options: ['鱼类生物量', '浮游植物光合速率', '底泥有机质含量', '水体透明度'], answer: 1, analysis: '初级生产力指自养生物固定太阳能的速率，浮游植物光合速率是直接指标。' },
  { setId: 'set-water', source: 'ai', course: '水域生态学', stem: '溶解氧垂直分层中，表水层与深水层之间的过渡带称为？', options: ['温跃层', '补偿深度', '真光层', '底栖层'], answer: 0, analysis: '温跃层是水温随深度急剧变化的水层，常伴随溶氧梯度。' },
  { setId: 'set-math', source: 'ai', course: '高等数学', stem: '设 f(x)=x³-3x，则 f(x) 的极小值点为？', options: ['x=-1', 'x=0', 'x=1', '不存在'], answer: 2, analysis: "f'(x)=3x²-3，驻点 x=±1；f''=6x，x=1 时二阶导为正，为极小值点。" },
  { setId: 'set-math', source: 'ai', course: '高等数学', stem: '∫₀¹ 2x dx 的值为？', options: ['0', '1', '2', '1/2'], answer: 1, analysis: '原函数为 x²，代入上下限得 1-0=1。' },
  { setId: 'set-english', source: 'ai', course: '大学英语', stem: 'The report suggests that the policy ___ effective since 2020.', options: ['is', 'was', 'has been', 'had been'], answer: 2, analysis: 'since 2020 与现在完成时连用，主语 policy 为单数，用 has been。' },
]

let seedPromise: Promise<void> | null = null

export function ensureSeed(): Promise<void> {
  // React StrictMode 会重复挂载 effect；用模块级 Promise 保证种子只写一次。
  seedPromise ??= (async () => {
    const seeded = await requestResult<{ id: string; value: string } | undefined>('meta', 'readonly', s => s.get('seeded'))
    if (seeded) return
    await Promise.all([
      ...seedMaterials.map(item => put('materials', { ...item, id: newId('mat') })),
      ...seedQuestions.map((item, index) => put('questions', { ...item, id: `q-seed-${index + 1}` })),
    ])
    await put('meta', { id: 'seeded', value: String(Date.now()) })
  })().catch(error => { seedPromise = null; throw error })
  return seedPromise
}

export const QUESTION_SETS = [
  { id: 'set-water', title: '水域生态学 · 模拟套题', count: 3 },
  { id: 'set-math', title: '高等数学 · 模拟套题', count: 2 },
  { id: 'set-english', title: '大学英语 · 模拟套题', count: 1 },
]

export function formatDuration(ms: number) {
  const total = Math.max(0, Math.floor(ms / 1000))
  const mm = String(Math.floor(total / 60)).padStart(2, '0')
  const ss = String(total % 60).padStart(2, '0')
  return `${mm}:${ss}`
}

