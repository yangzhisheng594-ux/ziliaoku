import { resolveMime } from './filetypes'

/** 我的复习：资料侧三态标记。read=已读、again=再看一遍、reread=再读一遍。 */
export type ReviewStatus = 'read' | 'again' | 'reread'
export const REVIEW_LABELS: Record<ReviewStatus, string> = { read: '已读', again: '再看', reread: '再读' }

export type DocumentRecord = {
  id: string
  name: string
  extension: string
  size: number
  hash: string
  importedAt: number
  lastReadAt: number | null
  progress: number
  shelfIds: string[]
  course: string
  deletedAt: number | null
  starredAt: number | null
  pinnedAt: number | null
  /** 我的复习里的手动标记；没标过是 null，不要用 progress 推 */
  reviewStatus?: ReviewStatus | null
  reviewedAt?: number | null
  blob: Blob
  cover: Blob | null
}

export type ShelfRecord = { id: string; name: string; createdAt: number }
export type NoteRecord = { id: string; title: string; content: string; updatedAt: number; documentId: string | null }

const DATABASE = 'ziliaoku-library'
const VERSION = 1
// Tauri 注入 __TAURI_INTERNALS__ 可能晚于本模块被 import。
// 在模块顶层求值一次，会把整个 App 永久钉死在 IndexedDB 分支上 —— 表现就是书架突然变空。
// 改成每次调用时判断，注入晚一点也能自动走回 SQLite。
const isNative = () => typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window
type NativeDocumentRow = Omit<DocumentRecord, 'blob' | 'shelfIds' | 'importedAt' | 'lastReadAt' | 'deletedAt' | 'starredAt' | 'pinnedAt' | 'reviewStatus' | 'reviewedAt'> & {
  imported_at: number; last_read_at: number | null; deleted_at: number | null; starred_at: number | null; pinned_at: number | null
  review_status: string | null; reviewed_at: number | null; blob_path: string; cover_path: string | null
}
type NativeShelfRow = { id: string; name: string; created_at: number }
type NativeNoteRow = { id: string; title: string; content: string; updated_at: number; document_id: string | null }

let nativeDatabase: Promise<import('@tauri-apps/plugin-sql').default> | null = null
async function getNativeDatabase() {
  nativeDatabase ??= import('@tauri-apps/plugin-sql').then(({ default: Database }) => Database.load('sqlite:ziliaoku.db'))
  return nativeDatabase
}

function openDatabase(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(DATABASE, VERSION)
    request.onupgradeneeded = () => {
      const db = request.result
      db.createObjectStore('documents', { keyPath: 'id' })
      db.createObjectStore('shelves', { keyPath: 'id' })
      db.createObjectStore('notes', { keyPath: 'id' })
    }
    request.onsuccess = () => resolve(request.result)
    request.onerror = () => reject(request.error)
    // 另一个旧版本连接占着库时，open 会一直 pending；没有 onblocked 就是永远转圈。
    request.onblocked = () => reject(new Error('资料库被另一个窗口占用，关掉其他窗口再试。'))
  })
}

async function requestResult<T>(storeName: string, mode: IDBTransactionMode, operation: (store: IDBObjectStore) => IDBRequest<T>) {
  const db = await openDatabase()
  return new Promise<T>((resolve, reject) => {
    const tx = db.transaction(storeName, mode)
    const request = operation(tx.objectStore(storeName))
    let result: T
    request.onsuccess = () => { result = request.result }
    request.onerror = () => reject(request.error)
    tx.oncomplete = () => { db.close(); resolve(result) }
    tx.onabort = () => { db.close(); reject(tx.error ?? new Error('保存事务已取消')) }
    tx.onerror = () => { db.close(); reject(tx.error ?? new Error('保存事务失败')) }
  })
}

// 类型判定统一走 filetypes.ts：桌面端只按 pdf/png/jpg 硬编码，
// 安卓 ContentProvider 又常返回 octet-stream，导致照片被当文本渲染成乱码。

export async function getDocuments(): Promise<DocumentRecord[]> {
  if (!isNative()) return requestResult<DocumentRecord[]>('documents', 'readonly', store => store.getAll())
  const [db, fs, path] = await Promise.all([getNativeDatabase(), import('@tauri-apps/plugin-fs'), import('@tauri-apps/api/path')])
  const rows = await db.select<NativeDocumentRow[]>('SELECT * FROM documents ORDER BY imported_at DESC')
  const shelves = await db.select<{ shelf_id: string; document_id: string }[]>('SELECT shelf_id, document_id FROM shelf_documents')
  // 文件字节按需加载：列表页只读元数据和封面，避免启动时把整个库读进内存
  return Promise.all(rows.map(async row => ({
    ...row, importedAt: row.imported_at, lastReadAt: row.last_read_at, deletedAt: row.deleted_at,
    starredAt: row.starred_at ?? null, pinnedAt: row.pinned_at ?? null,
    reviewStatus: (row.review_status as ReviewStatus | null) ?? null, reviewedAt: row.reviewed_at ?? null,
    shelfIds: shelves.filter(item => item.document_id === row.id).map(item => item.shelf_id),
    blob: new Blob([], { type: resolveMime(row.name, null) }),
    cover: row.cover_path ? await fs.readFile(row.cover_path, { baseDir: path.BaseDirectory.AppLocalData }).then(bytes => new Blob([bytes.slice().buffer as ArrayBuffer])).catch(() => null) : null,
  })))
}

export async function loadDocumentBlob(document: DocumentRecord): Promise<Blob> {
  let blob = document.blob
  if (isNative() && blob.size === 0) {
    const [fs, path] = await Promise.all([import('@tauri-apps/plugin-fs'), import('@tauri-apps/api/path')])
    const bytes = await fs.readFile(`documents/${document.id}.bin`, { baseDir: path.BaseDirectory.AppLocalData })
    blob = new Blob([bytes.slice().buffer as ArrayBuffer], { type: 'application/octet-stream' })
  }
  if (!blob.size) return blob
  // 每次读都复核一次真实类型：扩展名 + 文件头。安卓分享进来的照片经常挂着 octet-stream，
  // 只看声明类型就会把照片当二进制文本打印出来（那屏乱码）。
  const head = new Uint8Array(await blob.slice(0, 16).arrayBuffer())
  const type = resolveMime(document.name, blob.type, head)
  return type === blob.type ? blob : new Blob([blob], { type })
}

export async function getShelves(): Promise<ShelfRecord[]> {
  if (!isNative()) return requestResult<ShelfRecord[]>('shelves', 'readonly', store => store.getAll())
  const db = await getNativeDatabase()
  return (await db.select<NativeShelfRow[]>('SELECT * FROM shelves ORDER BY created_at')).map(row => ({ id: row.id, name: row.name, createdAt: row.created_at }))
}

export async function getNotes(): Promise<NoteRecord[]> {
  if (!isNative()) return requestResult<NoteRecord[]>('notes', 'readonly', store => store.getAll())
  const db = await getNativeDatabase()
  return (await db.select<NativeNoteRow[]>('SELECT * FROM notes')).map(row => ({ id: row.id, title: row.title, content: row.content, updatedAt: row.updated_at, documentId: row.document_id }))
}

export async function putDocument(record: DocumentRecord) {
  if (!isNative()) return requestResult<IDBValidKey>('documents', 'readwrite', store => store.put(record))
  const [db, fs, path] = await Promise.all([getNativeDatabase(), import('@tauri-apps/plugin-fs'), import('@tauri-apps/api/path')])
  const filePath = `documents/${record.id}.bin`
  const coverPath = record.cover ? `covers/${record.id}.jpg` : null
  // 只有首次写入才落盘；打开/改进度/移入回收站等元数据更新不再重写整个文件
  if (record.blob.size > 0 && !(await fs.exists(filePath, { baseDir: path.BaseDirectory.AppLocalData }))) {
    await fs.mkdir('documents', { baseDir: path.BaseDirectory.AppLocalData, recursive: true })
    await fs.writeFile(filePath, new Uint8Array(await record.blob.arrayBuffer()), { baseDir: path.BaseDirectory.AppLocalData })
  }
  if (coverPath && record.cover && !(await fs.exists(coverPath, { baseDir: path.BaseDirectory.AppLocalData }))) {
    await fs.mkdir('covers', { baseDir: path.BaseDirectory.AppLocalData, recursive: true })
    await fs.writeFile(coverPath, new Uint8Array(await record.cover.arrayBuffer()), { baseDir: path.BaseDirectory.AppLocalData })
  }
  await db.execute(
    `INSERT INTO documents (id, name, extension, size, hash, imported_at, last_read_at, progress, course, blob_path, deleted_at, cover_path, starred_at, pinned_at, review_status, reviewed_at)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16)
     ON CONFLICT(id) DO UPDATE SET name=$2, extension=$3, size=$4, hash=$5, imported_at=$6, last_read_at=$7, progress=$8, course=$9, blob_path=$10, deleted_at=$11, cover_path=$12, starred_at=$13, pinned_at=$14, review_status=$15, reviewed_at=$16`,
    [record.id, record.name, record.extension, record.size, record.hash, record.importedAt, record.lastReadAt, record.progress, record.course, filePath, record.deletedAt, coverPath, record.starredAt ?? null, record.pinnedAt ?? null, record.reviewStatus ?? null, record.reviewedAt ?? null],
  )
  // 先记旧关系：逐条 INSERT 中途失败时，至少把书架恢复，不让一份资料突然从所有资料集消失。
  const oldShelves = await db.select<{ shelf_id: string }[]>('SELECT shelf_id FROM shelf_documents WHERE document_id=$1', [record.id]).catch(() => [])
  await db.execute('DELETE FROM shelf_documents WHERE document_id=$1', [record.id])
  try {
    for (const shelfId of record.shelfIds) await db.execute('INSERT OR IGNORE INTO shelf_documents (shelf_id, document_id) VALUES ($1,$2)', [shelfId, record.id])
  } catch (error) {
    await db.execute('DELETE FROM shelf_documents WHERE document_id=$1', [record.id]).catch(() => undefined)
    for (const row of oldShelves) {
      await db.execute('INSERT OR IGNORE INTO shelf_documents (shelf_id, document_id) VALUES ($1,$2)', [row.shelf_id, record.id]).catch(() => undefined)
    }
    throw error
  }
}

export async function replaceDocumentCover(document: DocumentRecord, cover: Blob) {
  if (!isNative()) return requestResult<IDBValidKey>('documents', 'readwrite', store => store.put({ ...document, cover }))
  const [db, fs, path] = await Promise.all([getNativeDatabase(), import('@tauri-apps/plugin-fs'), import('@tauri-apps/api/path')])
  await fs.mkdir('covers', { baseDir: path.BaseDirectory.AppLocalData, recursive: true })
  const coverPath = `covers/${document.id}.jpg`
  await fs.writeFile(coverPath, new Uint8Array(await cover.arrayBuffer()), { baseDir: path.BaseDirectory.AppLocalData })
  await db.execute('UPDATE documents SET cover_path=$1 WHERE id=$2', [coverPath, document.id])
}

export async function putShelf(record: ShelfRecord) {
  if (!isNative()) return requestResult<IDBValidKey>('shelves', 'readwrite', store => store.put(record))
  const db = await getNativeDatabase()
  return db.execute('INSERT INTO shelves (id, name, created_at) VALUES ($1,$2,$3) ON CONFLICT(id) DO UPDATE SET name=$2', [record.id, record.name, record.createdAt])
}

export async function putNote(record: NoteRecord) {
  if (!isNative()) return requestResult<IDBValidKey>('notes', 'readwrite', store => store.put(record))
  const db = await getNativeDatabase()
  return db.execute(
    'INSERT INTO notes (id, title, content, document_id, created_at, updated_at) VALUES ($1,$2,$3,$4,$5,$6) ON CONFLICT(id) DO UPDATE SET title=$2, content=$3, document_id=$4, updated_at=$6',
    [record.id, record.title, record.content, record.documentId, record.updatedAt, record.updatedAt],
  )
}

export async function deleteDocument(document: DocumentRecord) {
  if (!isNative()) return requestResult<undefined>('documents', 'readwrite', store => store.delete(document.id))
  const [db, fs, path] = await Promise.all([getNativeDatabase(), import('@tauri-apps/plugin-fs'), import('@tauri-apps/api/path')])
  await db.execute('DELETE FROM shelf_documents WHERE document_id=$1', [document.id])
  await db.execute('DELETE FROM documents WHERE id=$1', [document.id])
  await fs.remove(`documents/${document.id}.bin`, { baseDir: path.BaseDirectory.AppLocalData }).catch(() => undefined)
  await fs.remove(`covers/${document.id}.jpg`, { baseDir: path.BaseDirectory.AppLocalData }).catch(() => undefined)
}

export async function deleteShelf(id: string) {
  if (!isNative()) return requestResult<undefined>('shelves', 'readwrite', store => store.delete(id))
  const db = await getNativeDatabase()
  // 只删 shelves 会留下 shelf_documents 里的孤儿行，文档永久带着一个不存在的书架 id
  await db.execute('DELETE FROM shelf_documents WHERE shelf_id=$1', [id])
  return db.execute('DELETE FROM shelves WHERE id=$1', [id])
}

export async function deleteNote(id: string) {
  if (!isNative()) return requestResult<undefined>('notes', 'readwrite', store => store.delete(id))
  return (await getNativeDatabase()).execute('DELETE FROM notes WHERE id=$1', [id])
}

export async function hashFile(file: File) {
  const digest = await crypto.subtle.digest('SHA-256', await file.arrayBuffer())
  return [...new Uint8Array(digest)].map(byte => byte.toString(16).padStart(2, '0')).join('')
}
