/**
 * 课堂提纲：把转写文稿交给任意 OpenAI 兼容接口（Ollama / LM Studio / 各家云），
 * 拿回带行号引用的结构提纲，行号再映射成时间戳，保证每条结论都能跳回原话。
 * 这一层不碰界面，纯逻辑，方便单测。
 */

export type AiConfig = { baseUrl: string; model: string; apiKey: string }

export type NoteLine = { offsetMs: number; text: string; speaker?: string }

export type OutlinePoint = { text: string; refs: number[] }

export type OutlineSection = { heading: string; points: OutlinePoint[] }

export type Outline = { title: string; sections: OutlineSection[] }

export const AI_CONFIG_KEY = 'ziliaoku-ai-config'

/** 一次最多送多少句：再多模型也会丢细节，先截断并可提示 */
export const MAX_PROMPT_LINES = 400

const EMPTY_CONFIG: AiConfig = { baseUrl: 'http://127.0.0.1:1234/v1', model: '', apiKey: '' }

export function loadAiConfig(): AiConfig {
  try {
    const raw = localStorage.getItem(AI_CONFIG_KEY)
    if (!raw) return { ...EMPTY_CONFIG }
    const parsed = JSON.parse(raw) as Partial<AiConfig>
    return {
      baseUrl: typeof parsed.baseUrl === 'string' && parsed.baseUrl.trim() ? parsed.baseUrl.trim() : EMPTY_CONFIG.baseUrl,
      model: typeof parsed.model === 'string' ? parsed.model.trim() : '',
      apiKey: typeof parsed.apiKey === 'string' ? parsed.apiKey.trim() : '',
    }
  } catch {
    return { ...EMPTY_CONFIG }
  }
}

export function saveAiConfig(config: AiConfig) {
  localStorage.setItem(AI_CONFIG_KEY, JSON.stringify(config))
}

export function isAiConfigured(config: AiConfig) {
  return Boolean(config.baseUrl.trim() && config.model.trim())
}

/** 01:23 / 1:02:03 */
export function formatStamp(ms: number) {
  const total = Math.max(0, Math.round(ms / 1000))
  const h = Math.floor(total / 3600)
  const m = Math.floor((total % 3600) / 60)
  const s = total % 60
  const mm = h ? String(m).padStart(2, '0') : String(m)
  return `${h ? `${h}:` : ''}${mm}:${String(s).padStart(2, '0')}`
}

const STAMP_PREFIX = /^\[(?:(\d{1,3}):)?(\d{1,3}):(\d{2})\]\s*/

/**
 * 把用户改过的文稿文本还原成带时间点的行。
 * 录音详情里改字改的是整段文本，以前提纲仍用改前的 lines（A09）；
 * 这里按「[00:12] 说话人：内容」重新解析，改完立刻生效。
 */
export function parseTranscriptLines(transcript: string): NoteLine[] {
  const lines: NoteLine[] = []
  for (const row of transcript.split(/\r?\n/)) {
    const text = row.trim()
    if (!text) continue
    const stamp = text.match(STAMP_PREFIX)
    if (!stamp) continue
    const hours = stamp[1] ? Number(stamp[1]) : 0
    const minutes = Number(stamp[2])
    const seconds = Number(stamp[3])
    const offsetMs = ((hours * 60 + minutes) * 60 + seconds) * 1000
    const rest = text.slice(stamp[0].length)
    const colon = rest.indexOf('：')
    const speaker = colon > 0 ? rest.slice(0, colon).trim() : undefined
    const body = colon > 0 ? rest.slice(colon + 1).trim() : rest
    if (!body) continue
    lines.push({ offsetMs, text: body, speaker })
  }
  return lines
}

function promptLines(lines: NoteLine[]) {
  return lines.slice(0, MAX_PROMPT_LINES).map((line, index) => {
    const who = line.speaker && line.speaker !== 'unknown' ? `${line.speaker}：` : ''
    const text = line.text.trim().replace(/\s+/g, ' ').slice(0, 200)
    return `L${index + 1} [${formatStamp(line.offsetMs)}] ${who}${text}`
  })
}

export function buildMessages(lines: NoteLine[]) {
  const body = promptLines(lines).join('\n')
  const truncated = lines.length > MAX_PROMPT_LINES
  const system = [
    '你是帮大学生整理课堂笔记的助手。只输出 JSON，不要解释。',
    '输出结构：{"title":"课程主题","sections":[{"heading":"小节标题","points":[{"text":"要点","refs":[3,4]}]}]}',
    '规则：',
    '1. refs 填支撑该要点的行号（L 后面的数字），一条要点 1~3 个行号，必须是真实存在的行号；',
    '2. 只依据给出的文稿，不要补充文稿里没有的知识；',
    '3. 要点写成短句，一条只讲一件事；',
    '4. 老师反复强调、给了定义、给了例题的内容必须进提纲。',
  ].join('\n')
  const user = `下面是课堂转写文稿，每行格式为「行号 [时间] 说话人：内容」${truncated ? `（只包含前 ${MAX_PROMPT_LINES} 行）` : ''}：\n\n${body}\n\n请输出 JSON。`
  return [
    { role: 'system' as const, content: system },
    { role: 'user' as const, content: user },
  ]
}

export function parseOutline(raw: string, lineCount: number): Outline {
  const text = raw.trim().replace(/^```(?:json)?/i, '').replace(/```$/, '').trim()
  let data: unknown
  try {
    data = JSON.parse(text)
  } catch {
    throw new Error('模型没返回 JSON')
  }
  const record = data as { title?: unknown; sections?: unknown }
  if (typeof record.title !== 'string' || !Array.isArray(record.sections)) throw new Error('提纲结构不对')
  const sections: OutlineSection[] = []
  for (const section of record.sections) {
    const item = section as { heading?: unknown; points?: unknown }
    if (typeof item.heading !== 'string' || !Array.isArray(item.points)) continue
    const points: OutlinePoint[] = []
    for (const point of item.points) {
      const value = point as { text?: unknown; refs?: unknown }
      if (typeof value.text !== 'string' || !value.text.trim()) continue
      const refs = Array.isArray(value.refs)
        ? value.refs
            .map(ref => (typeof ref === 'number' ? ref : Number(ref)))
            .filter(ref => Number.isInteger(ref) && ref >= 1 && ref <= lineCount)
            .slice(0, 3)
        : []
      points.push({ text: value.text.trim(), refs })
    }
    if (points.length) sections.push({ heading: item.heading.trim(), points })
  }
  if (!sections.length) throw new Error('提纲是空的')
  return { title: record.title.trim(), sections }
}

export function outlineToText(outline: Outline, lines: NoteLine[]) {
  const rows = [`# ${outline.title}`, '']
  for (const section of outline.sections) {
    rows.push(`## ${section.heading}`)
    for (const point of section.points) {
      const stamps = point.refs.map(ref => formatStamp(lines[ref - 1]?.offsetMs ?? 0)).join(' ')
      rows.push(`- ${point.text}${stamps ? `（${stamps}）` : ''}`)
    }
    rows.push('')
  }
  return rows.join('\n').trim()
}

export async function requestOutline(
  config: AiConfig,
  lines: NoteLine[],
  fetchImpl: typeof fetch = fetch,
): Promise<Outline> {
  if (!isAiConfigured(config)) throw new Error('模型没配好')
  if (!lines.length) throw new Error('没有文稿')
  const url = `${config.baseUrl.replace(/\/+$/, '')}/chat/completions`
  const response = await fetchImpl(url, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      ...(config.apiKey ? { authorization: `Bearer ${config.apiKey}` } : {}),
    },
    body: JSON.stringify({ model: config.model, messages: buildMessages(lines), temperature: 0.2, stream: false }),
  })
  if (!response.ok) throw new Error(`接口返回 ${response.status}`)
  const payload = (await response.json()) as { choices?: { message?: { content?: unknown } }[] }
  const content = payload.choices?.[0]?.message?.content
  if (typeof content !== 'string') throw new Error('接口没返回内容')
  return parseOutline(content, Math.min(lines.length, MAX_PROMPT_LINES))
}
