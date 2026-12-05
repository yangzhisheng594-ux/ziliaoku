/**
 * 长江雨课堂连接器的唯一入口。
 * 端口、路径、超时、错误分类只在这里出现，UI 不再拼 URL。
 */

export type RainState = 'checking' | 'offline' | 'disconnected' | 'connecting' | 'waiting_scan' | 'connected' | 'error'

export type YuketangErrorKind = 'offline' | 'unauthorized' | 'timeout' | 'http'

export class YuketangError extends Error {
  readonly kind: YuketangErrorKind

  constructor(message: string, kind: YuketangErrorKind) {
    super(message)
    this.name = 'YuketangError'
    this.kind = kind
  }
}

export const RAIN_BASE = 'http://127.0.0.1:39742'

type RequestOptions = { method?: string; timeout?: number; body?: unknown }

async function request(path: string, options: RequestOptions = {}): Promise<Response> {
  const { method = 'GET', timeout = 15000, body } = options
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), timeout)
  try {
    const response = await fetch(`${RAIN_BASE}${path}`, {
      method,
      signal: controller.signal,
      headers: body ? { 'Content-Type': 'application/json' } : undefined,
      body: body ? JSON.stringify(body) : undefined,
    })
    if (response.status === 401) {
      throw new YuketangError('雨课堂登录已失效，请重新扫码登录', 'unauthorized')
    }
    return response
  } catch (error) {
    if (error instanceof YuketangError) throw error
    if (error instanceof DOMException && error.name === 'AbortError') {
      throw new YuketangError('雨课堂引擎没有响应', 'timeout')
    }
    throw new YuketangError('雨课堂引擎没启动或已经退出', 'offline')
  } finally {
    clearTimeout(timer)
  }
}

async function json<T>(path: string, options: RequestOptions = {}): Promise<T> {
  const response = await request(path, options)
  if (!response.ok) {
    const text = await response.text().catch(() => '')
    let message = `雨课堂返回 ${response.status}`
    try {
      const parsed = JSON.parse(text) as { error?: string }
      if (parsed.error) message = parsed.error
    } catch { /* 纯文本响应，沿用状态码文案 */ }
    throw new YuketangError(message, 'http')
  }
  return await response.json() as T
}

export type StatusBody = {
  state: RainState
  name?: string
  message?: string
  instance?: string
  pid?: number
  owner?: number
}

export type RainCourse = {
  classroom_id: string
  course_name: string
  classroom_name: string
  semester_label?: string
  teacher_name?: string
  presentation_count?: number
  courseware_count?: number
  resolution_pending?: boolean
}

export type RainLesson = {
  lesson_id: string
  lesson_name: string
  presentation_ids: string[]
  classroom: { course_name: string; classroom_name: string }
}

export type RainPlanItem = {
  lesson_id: string
  presentation_id: string
  page_count: number
  duplicate_of?: string
  reason?: string
}

export type CoursesBody = {
  courses?: RainCourse[]
  errors?: { course: string; error: string }[]
  error?: string
  state?: RainState
}

export const yuketang = {
  status: () => json<StatusBody>('/status', { timeout: 4000 }),

  qrUrl: (stamp: number | string) => `${RAIN_BASE}/qr?t=${stamp}`,

  /** force=true：二维码过期/看不清时强制重开一轮，不等旧流程自己结束 */
  login: (force = false) => json<{ ok?: boolean }>(`/login${force ? '?force=1' : ''}`, { method: 'POST', timeout: 8000 }),

  logout: () => json<{ ok?: boolean }>('/logout', { method: 'POST', timeout: 8000 }),

  /** 拉课程可能要给雨课堂那边逐门翻页，超时给足 */
  courses: (refresh = false) =>
    json<CoursesBody>(`/courses${refresh ? '?refresh=1' : ''}`, { timeout: 120000 }),

  lessons: (classroomId: string) =>
    json<{ lessons?: RainLesson[]; error?: string }>(
      `/lessons?classroom_id=${encodeURIComponent(classroomId)}`,
      { timeout: 90000 },
    ),

  plan: (classroomId: string) =>
    json<{ items?: RainPlanItem[]; error?: string }>(
      `/plan?classroom_id=${encodeURIComponent(classroomId)}`,
      { timeout: 90000 },
    ),

  /** 返回原始 Response，调用方自己读流算进度 */
  download: (payload: { classroom_id: string; lesson_id: string; presentation_id: string }) =>
    request('/download', { method: 'POST', body: payload, timeout: 300000 }),
}

export function describeYuketangError(error: unknown, fallback = '雨课堂暂时没响应'): string {
  if (error instanceof YuketangError) return error.message
  if (error instanceof Error && error.message) return error.message
  return fallback
}
