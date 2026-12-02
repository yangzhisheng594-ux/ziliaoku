import { describe, expect, it, vi } from 'vitest'
import {
  MAX_PROMPT_LINES,
  buildMessages,
  formatStamp,
  isAiConfigured,
  outlineToText,
  parseOutline,
  parseTranscriptLines,
  requestOutline,
} from './aiNotes'

const lines = [
  { offsetMs: 0, text: '今天讲温跃层', speaker: 'spk-1' },
  { offsetMs: 65_000, text: '温跃层指水温骤降的水层', speaker: 'spk-1' },
  { offsetMs: 125_000, text: '考试会考这个定义', speaker: 'spk-2' },
]

describe('formatStamp', () => {
  it('分秒两位，超过一小时才带小时', () => {
    expect(formatStamp(0)).toBe('0:00')
    expect(formatStamp(65_000)).toBe('1:05')
    expect(formatStamp(3_725_000)).toBe('1:02:05')
  })
})

describe('buildMessages', () => {
  it('每句带行号与时间，说话人前缀保留', () => {
    const [system, user] = buildMessages(lines)
    expect(system.role).toBe('system')
    expect(user.content).toContain('L1 [0:00] spk-1：今天讲温跃层')
    expect(user.content).toContain('L3 [2:05] spk-2：考试会考这个定义')
    expect(system.content).toContain('refs')
  })

  it('超过上限只送前 400 行，并写明截断', () => {
    const many = Array.from({ length: MAX_PROMPT_LINES + 5 }, (_, i) => ({ offsetMs: i * 1000, text: `第${i + 1}句` }))
    const [, user] = buildMessages(many)
    expect(user.content).toContain(`L${MAX_PROMPT_LINES} `)
    expect(user.content).not.toContain(`L${MAX_PROMPT_LINES + 1} `)
    expect(user.content).toContain('只包含前 400 行')
  })
})

describe('parseOutline', () => {
  it('去掉代码围栏也能解析，越界引用被丢掉', () => {
    const raw = '```json\n{"title":"水域生态学","sections":[{"heading":"温跃层","points":[{"text":"水温骤降","refs":[2,9,"2"]},{"text":"  ","refs":[1]}]}]}\n```'
    const outline = parseOutline(raw, 3)
    expect(outline.title).toBe('水域生态学')
    expect(outline.sections).toHaveLength(1)
    expect(outline.sections[0].points).toEqual([{ text: '水温骤降', refs: [2, 2] }])
  })

  it('不是 JSON 或没有要点就报错', () => {
    expect(() => parseOutline('讲完了', 3)).toThrow('模型没返回 JSON')
    expect(() => parseOutline('{"title":"x","sections":[]}', 3)).toThrow('提纲是空的')
    expect(() => parseOutline('{"sections":[]}', 3)).toThrow('提纲结构不对')
  })
})

describe('requestOutline', () => {
  it('拼对地址与鉴权头，回包解析成提纲', async () => {
    const fetchImpl = vi.fn(async () => ({
      ok: true,
      json: async () => ({ choices: [{ message: { content: '{"title":"水域","sections":[{"heading":"定义","points":[{"text":"水温骤降","refs":[2]}]}]}' } }] }),
    })) as unknown as typeof fetch
    const outline = await requestOutline({ baseUrl: 'http://127.0.0.1:1234/v1/', model: 'qwen2.5', apiKey: 'k' }, lines, fetchImpl)
    expect(outline.sections[0].heading).toBe('定义')
    const [url, init] = (fetchImpl as unknown as { mock: { calls: [string, RequestInit][] } }).mock.calls[0]
    expect(url).toBe('http://127.0.0.1:1234/v1/chat/completions')
    expect((init.headers as Record<string, string>).authorization).toBe('Bearer k')
    expect(String(init.body)).toContain('"model":"qwen2.5"')
  })

  it('没配模型、接口报错、回包没内容都抛错', async () => {
    await expect(requestOutline({ baseUrl: '', model: '', apiKey: '' }, lines)).rejects.toThrow('模型没配好')
    const bad = (async () => ({ ok: false, status: 401, json: async () => ({}) })) as unknown as typeof fetch
    await expect(requestOutline({ baseUrl: 'http://x/v1', model: 'm', apiKey: '' }, lines, bad)).rejects.toThrow('接口返回 401')
    const empty = (async () => ({ ok: true, json: async () => ({ choices: [] }) })) as unknown as typeof fetch
    await expect(requestOutline({ baseUrl: 'http://x/v1', model: 'm', apiKey: '' }, lines, empty)).rejects.toThrow('接口没返回内容')
  })
})

describe('parseTranscriptLines', () => {
  it('把改过的文稿按时间戳还原成行', () => {
    const rows = parseTranscriptLines('[0:05] spk-1：温跃层\n[1:05] spk-1：水温骤降\n[2:05] spk-2：会考')
    expect(rows).toEqual([
      { offsetMs: 5_000, text: '温跃层', speaker: 'spk-1' },
      { offsetMs: 65_000, text: '水温骤降', speaker: 'spk-1' },
      { offsetMs: 125_000, text: '会考', speaker: 'spk-2' },
    ])
  })

  it('超过一小时、超过 59 分钟都算对', () => {
    expect(parseTranscriptLines('[1:02:05] 老师说：接上页')[0].offsetMs).toBe(3_725_000)
    expect(parseTranscriptLines('[75:30] 接上页')[0].offsetMs).toBe(4_530_000)
  })

  it('说话人后面的冒号不再切开，没时间戳的空行丢掉', () => {
    const rows = parseTranscriptLines('随便写的一句话\n\n[0:01] 张三：他说：好的')
    expect(rows).toEqual([{ offsetMs: 1_000, text: '他说：好的', speaker: '张三' }])
  })

  it('没写说话人也能解析，空内容丢掉', () => {
    expect(parseTranscriptLines('[0:03] 只有内容\n[0:04] spk-1：')).toEqual([{ offsetMs: 3_000, text: '只有内容', speaker: undefined }])
  })
})

describe('outlineToText', () => {
  it('导出 Markdown 时把行号换成时间戳', () => {
    const text = outlineToText({ title: '水域', sections: [{ heading: '定义', points: [{ text: '水温骤降', refs: [2] }] }] }, lines)
    expect(text).toBe('# 水域\n\n## 定义\n- 水温骤降（1:05）')
  })
})

describe('isAiConfigured', () => {
  it('地址和模型都要有', () => {
    expect(isAiConfigured({ baseUrl: 'http://x/v1', model: 'm', apiKey: '' })).toBe(true)
    expect(isAiConfigured({ baseUrl: 'http://x/v1', model: ' ', apiKey: '' })).toBe(false)
  })
})
