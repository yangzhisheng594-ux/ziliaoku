import { createServer } from 'node:http'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { requestOutline } from './aiNotes'

/** 真起一个 OpenAI 兼容的小服务，验证请求/回包整条链路（不联网、不碰模型） */
describe('requestOutline 走真 HTTP', () => {
  let port = 0
  let closed = false
  let received = ''
  const server = createServer((req, res) => {
    let body = ''
    req.on('data', chunk => { body += chunk })
    req.on('end', () => {
      received = body
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end(JSON.stringify({
        choices: [{ message: { content: '{"title":"水域生态学","sections":[{"heading":"温跃层","points":[{"text":"水温骤降的水层","refs":[2]}]}]}' } }],
      }))
    })
  })

  beforeAll(async () => {
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', () => resolve()))
    const address = server.address()
    port = typeof address === 'object' && address ? address.port : 0
    closed = false
  })

  afterAll(async () => {
    if (!closed) await new Promise<void>(resolve => server.close(() => resolve()))
    closed = true
  })

  it('发出去的 body 带模型与行号，回来的 JSON 解析成提纲', async () => {
    const lines = [
      { offsetMs: 0, text: '今天讲温跃层', speaker: 'spk-1' },
      { offsetMs: 65_000, text: '温跃层是水温骤降的水层', speaker: 'spk-1' },
    ]
    const outline = await requestOutline({ baseUrl: `http://127.0.0.1:${port}/v1`, model: 'fake-model', apiKey: '' }, lines)
    expect(received).toContain('"model":"fake-model"')
    expect(received).toContain('L2 [1:05]')
    expect(outline.title).toBe('水域生态学')
    expect(outline.sections[0].points[0].refs).toEqual([2])
  })
})
