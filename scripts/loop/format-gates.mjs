/**
 * 格式门禁 + 录音门禁的实现（被 gates.mjs 里 formats / recorder 两个键引用）。
 *
 * 为什么要有这两条：
 *   1) 照片被当文本渲染成一屏乱码，是「只信系统声明的 MIME」导致的，
 *      必须用真文件在真浏览器里跑一遍，才看得出到底渲染成什么样。
 *   2) 录音报「被系统占用」是 WebView 没放行麦克风 + 文案把正常状态说成故障，
 *      用假麦克风把录音页点一遍就能验证。
 */
import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { spawnSync } from 'node:child_process'
import { launchChrome, waitForPage, connectCdp } from './cdp.mjs'

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms))

function killTree(child) {
  if (!child) return
  try {
    if (process.platform === 'win32' && child.pid) spawnSync('taskkill', ['/pid', String(child.pid), '/T', '/F'], { windowsHide: true })
    else child.kill('SIGKILL')
  } catch { /* 已经退了 */ }
}

async function waitHttp(url, timeout) {
  const deadline = Date.now() + timeout
  while (Date.now() < deadline) {
    try { const response = await fetch(url); if (response.ok) return true } catch { /* 还没起 */ }
    await sleep(300)
  }
  throw new Error(`预览服务 ${url} 未就绪`)
}

// 1x1 真图，够判定「解码成功（naturalWidth>0）」，又不占仓库体积
const PNG_1X1 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=='
const GIF_1X1 = 'R0lGODlhAQABAIAAAAAAAP///ywAAAAAAQABAAACAUwAOw=='
const JPEG_1X1 = '/9j/4AAQSkZJRgABAQEAYABgAAD/2wBDAAMCAgMCAgMDAwMEAwMEBQgFBQQEBQoHBwYIDAoMDAsKCwsNDhIQDQ4RDgsLEBYQERMUFRUVDA8XGBYUGBIUFRT/2wBDAQMEBAUEBQkFBQkUDQsNFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBT/wAARCABAAEADASIAAhEBAxEB/8QAHwAAAQUBAQEBAQEAAAAAAAAAAAECAwQFBgcICQoL/8QAtRAAAgEDAwIEAwUFBAQAAAF9AQIDAAQRBRIhMUEGE1FhByJxFDKBkaEII0KxwRVS0fAkM2JyggkKFhcYGRolJicoKSo0NTY3ODk6Q0RFRkdISUpTVFVWV1hZWmNkZWZnaGlqc3R1dnd4eXqDhIWGh4iJipKTlJWWl5iZmqKjpKWmp6ipqrKztLW2t7i5usLDxMXGx8jJytLT1NXW19jZ2uHi4+Tl5ufo6erx8vP09fb3+Pn6/8QAHwEAAwEBAQEBAQEBAQAAAAAAAAECAwQFBgcICQoL/8QAtREAAgECBAQDBAcFBAQAAQJ3AAECAxEEBSExBhJBUQdhcRMiMoEIFEKRobHBCSMzUvAVYnLRChYkNOEl8RcYGRomJygpKjU2Nzg5OkNERUZHSElKU1RVVldYWVpjZGVmZ2hpanN0dXZ3eHl6goOEhYaHiImKkpOUlZaXmJmaoqOkpaanqKmqsrO0tba3uLm6wsPExcbHyMnK0tPU1dbX2Nna4uPk5ebn6Onq8vP09fb3+Pn6/9oADAMBAAIRAxEAPwDuKKKK/no/q0KKKKACiiigAooooAKKK9Yi+B+nwajpuh6p4zstN8V3fll9JNs0iw7z9wzBtvmbOQhxuYqAcMGPVQwtXE39ktrdUt9lq1q+i3ZxYnG0MHb2zte+yb0W7sk9F1ey6nk9Fehad8L9MfWtUs9T8WWunJa6nLpUMUVrJc3lzKrAKwt0yQjc/Nk/MNvOa7rwx8ING8M694osNa1WC5hfw019azXOmP5kMT5D3BjbmOSIp9z7x38EEEDso5XiKrWiSvbdab763Wx5+IznCUE9W3a9uWWq02drPfVLU8Dor0fT/hboy6O2ta14vg0fRbm7lt9LuPsTzS3yRsytL5StujXgdc4JwcZXdy/jjwjN4J8Qzaa9wl7blEntb6EERXULjckiHoQRwcEjIIBOM1y1MJWpQVSa006p77aJ3SfR7Pod1HH4evUdGnJ8yv0aWm9m1ZtN2aTunozAooorjO8K+iTb+GfGHxc0bX7q81fS/E0lxayXHhZ9OczxzJtAbzSAoiCqkhJGSgY8EgL87V3Nv8cPHVtpR09PEd0bcoyb5FR5sNnP71lL55ODuyOMYwK9fL8VRw91XV1dPa+qv/ejbfzXdM8LNMFXxXLLDO0kpK97aStf7MrrRX2emkkej2vjTSdHufH2jt4nfwbq9z4iupX1KLTjctPbkugiDL8ylWy2cgjd8p5OI7j4l+E9X8RpNJrN7BYX3hWbw9Jc30DzXVvJvJEs4Xh9w5yjMSTyF614HRW39sVrKKirL173726taJX9bM5lkGHu5OcrtdOXsl/Lfomk27W00un754N+KOl6V4Oh8N2njWfwvJpN3OkOo/2V9ri1KB5HZX8sqWjYZHBPAP8AET8nmnxU8XDxj4mW4XUrrWEtbdLUX91DHCZ9pYl1jRF2IWYlVbc2Op7DjqK5q+Y1sRRVCXwq3V7LZWba07pX7tnZhspw+FxEsTDWTu9VHd6t3UVLXs20uiWgUUUV5Z7QUUUUAFFFFABRRRQAUUUUAf/Z'

const FIXTURES = [
  // [文件名, 写进 File 的声明类型, base64 内容, 期望]
  // 期望 image：必须渲染成 <img> 且解码成功；期望 graceful：允许提示，但绝不能把二进制打进 <pre>
  ['门禁-截图.png', 'application/octet-stream', PNG_1X1, 'image'],
  ['门禁-照片.jpg', 'application/octet-stream', JPEG_1X1, 'image'],
  ['门禁-动图.gif', '', GIF_1X1, 'image'],
  // 后缀不明、声明也不明的二进制照片：靠文件头嗅探也得认出是图
  ['门禁-扫描件.bin', 'application/octet-stream', Buffer.concat([Buffer.from(PNG_1X1, 'base64'), Buffer.from([0, 1, 2, 3, 4])]).toString('base64'), 'image'],
  ['门禁-iPhone.heic', 'image/heic', null, 'graceful'],
]

async function waitForExpression(cdp, expression, { timeout = 15000, interval = 300 } = {}) {
  const deadline = Date.now() + timeout
  while (Date.now() < deadline) {
    try { if (await cdp.evaluate(expression)) return true } catch { /* 页面还没挂载 */ }
    await sleep(interval)
  }
  return false
}

function fakeHeic() {
  // ftyp 盒 + heic 品牌：足够让扩展名/文件头判定识别成 HEIC，但浏览器解不了，应走友好提示
  const head = [0, 0, 0, 0x18, ...Buffer.from('ftypheic'), 0, 0, 0, 0, ...Buffer.from('mif1heic')]
  return Buffer.from([...head, ...new Array(64).fill(0)])
}

async function openPreview(ctx, previewPort, chromePort, extraArgs = []) {
  const previewChild = ctx.spawn('npx', ['vite', 'preview', '--host', '127.0.0.1', '--port', String(previewPort), '--strictPort'])
  const { child: chrome } = launchChrome({
    chromePath: ctx.config.env.CHROME,
    port: chromePort,
    url: `http://127.0.0.1:${previewPort}/`,
    width: 430,
    height: 900,
    extraArgs,
  })
  return { previewChild, chrome }
}

export async function formatsGate(ctx) {
  const previewPort = 4182
  const chromePort = 4183
  const { outDir } = ctx
  const { previewChild, chrome } = await openPreview(ctx, previewPort, chromePort)
  let cdp = null
  try {
    await waitHttp(`http://127.0.0.1:${previewPort}/`, 20000)
    const page = await waitForPage(chromePort, { timeout: 20000 })
    cdp = await connectCdp(page.webSocketDebuggerUrl)
    await cdp.send('Runtime.enable')
    await cdp.send('Page.enable')
    // React 挂载有先后，页面 DOM 里还没 input 就开始注入会直接判成「导入链路坏了」。
    // 只等导入入口，不等资料列表：空书架时列表容器本来就不渲染。
    const mounted = await waitForExpression(cdp, `Boolean(document.querySelector('input[type=file]'))`, { timeout: 20000 })
    if (!mounted) return { status: 'fail', detail: '页面 20 秒内没挂载出导入入口', metrics: {} }

    const fixtures = FIXTURES.map(([name, type, b64, expect]) => ({
      name, type, expect,
      b64: b64 ?? fakeHeic().toString('base64'),
    }))

    // 一次性把五个文件塞进隐藏的 file input，走的就是用户「导入」那条真实路径
    const injected = await cdp.evaluate(`(() => {
      const fixtures = ${JSON.stringify(fixtures)}
      const input = document.querySelector('input[type=file]')
      if (!input) return 'NO_INPUT'
      const transfer = new DataTransfer()
      for (const item of fixtures) {
        const binary = atob(item.b64)
        const bytes = new Uint8Array(binary.length)
        for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i)
        transfer.items.add(new File([bytes], item.name, { type: item.type }))
      }
      input.files = transfer.files
      input.dispatchEvent(new Event('change', { bubbles: true }))
      return transfer.files.length
    })()`)
    if (injected === 'NO_INPUT') return { status: 'fail', detail: '页面上找不到导入用的 file input，无法验证导入链路', metrics: {} }

    // 1.0 起导入要先过「授权确认」：真人也得点一次，自动化不能绕过，否则验的不是用户的路径
    const confirmed = await cdp.evaluate(`(async () => {
      for (let i = 0; i < 60; i += 1) {
        const button = [...document.querySelectorAll('.import-confirm-modal button')].find(item => item.textContent.includes('确认导入'))
        if (button) { button.click(); return 'CONFIRMED' }
        await new Promise(resolve => setTimeout(resolve, 100))
      }
      return 'NO_MODAL'
    })()`)
    if (confirmed === 'NO_MODAL') return { status: 'fail', detail: '导入确认弹窗没出现，导入链路断了', metrics: {} }

    // 等 IndexedDB 落库 + 列表重绘
    let listed = 0
    for (let attempt = 0; attempt < 40; attempt += 1) {
      listed = await cdp.evaluate(`document.querySelectorAll('.document-tile').length`)
      if (listed >= fixtures.length) break
      await sleep(500)
    }
    if (listed < fixtures.length) {
      await cdp.screenshot(join(outDir, 'formats-list.png'))
      return { status: 'fail', detail: `导入后只看到 ${listed}/${fixtures.length} 个文件，导入链路有问题`, metrics: { listed } }
    }

    const results = []
    for (const fixture of fixtures) {
      const opened = await cdp.evaluate(`(() => {
        const tiles = [...document.querySelectorAll('.document-tile')]
        const tile = tiles.find(item => item.querySelector('b')?.getAttribute('title') === ${JSON.stringify(fixture.name)})
        if (!tile) return false
        tile.click()
        return true
      })()`)
      if (!opened) { results.push({ name: fixture.name, ok: false, reason: '列表里找不到这个文件' }); continue }
      await sleep(900)
      const view = await cdp.evaluate(`(() => {
        const content = document.querySelector('.reader-content')
        const image = content?.querySelector('img')
        const pre = content?.querySelector('pre')
        const text = content?.innerText || ''
        const bad = (text.match(/\\uFFFD/g) || []).length
        return { image: Boolean(image), width: image?.naturalWidth || 0, pre: Boolean(pre), bad, sample: text.slice(0, 80) }
      })()`)
      const ok = fixture.expect === 'image'
        ? (view.image && view.width > 0 && !view.pre)
        : (!view.pre && view.bad === 0)
      if (!ok) await cdp.screenshot(join(outDir, `formats-${fixture.name.replace(/[^\w.-]/g, '_')}.png`))
      results.push({ name: fixture.name, expect: fixture.expect, ok, ...view })
      // 退回书架，准备看下一个
      await cdp.evaluate(`document.querySelector('.reader-topbar button[aria-label="返回"]')?.click()`)
      await sleep(600)
    }

    const failed = results.filter(item => !item.ok)
    const artifacts = results.filter(item => !item.ok).map(item => `formats-${item.name.replace(/[^\w.-]/g, '_')}.png`)
    return {
      status: failed.length ? 'fail' : 'pass',
      detail: failed.length
        ? failed.map(item => `${item.name}：期望 ${item.expect}，实际 img=${item.image}(${item.width}) pre=${item.pre} 乱码字符=${item.bad}`).join('；')
        : `${results.length} 种格式全部按「图片 / 友好提示」渲染，未出现二进制文本`,
      metrics: { results },
      artifacts,
    }
  } finally {
    cdp?.close()
    try { killTree(chrome) } catch { /* ignore */ }
    try { killTree(previewChild) } catch { /* ignore */ }
  }
}

export async function recorderGate(ctx) {
  const previewPort = 4184
  const chromePort = 4185
  const fakeMicDir = mkdtempSync(join(tmpdir(), 'loop-mic-'))
  // 录一段 3 秒 440Hz 的静音占位文件不必要：假设备本身会持续吐音频
  writeFileSync(join(fakeMicDir, 'note.txt'), 'fake device, no file needed\n', 'utf8')
  const { previewChild, chrome } = await openPreview(ctx, previewPort, chromePort, [
    '--use-fake-device-for-media-stream',
    '--use-fake-ui-for-media-stream',
    '--autoplay-policy=no-user-gesture-required',
  ])
  let cdp = null
  try {
    await waitHttp(`http://127.0.0.1:${previewPort}/`, 20000)
    const page = await waitForPage(chromePort, { timeout: 20000 })
    cdp = await connectCdp(page.webSocketDebuggerUrl)
    await cdp.send('Runtime.enable')
    const mounted = await waitForExpression(cdp, `[...document.querySelectorAll('button')].some(item => item.textContent.trim() === '录音')`, { timeout: 20000 })
    if (!mounted) return { status: 'fail', detail: '底部导航 20 秒内没出现「录音」入口', metrics: {} }

    const entered = await cdp.evaluate(`(() => {
      // 首启会弹更新日志，先点掉，避免挡在录音页上面
      const dismiss = [...document.querySelectorAll('button')].find(item => item.textContent.trim() === '知道了')
      if (dismiss) dismiss.click()
      const nav = [...document.querySelectorAll('button')].find(item => item.textContent.trim() === '录音')
      if (!nav) return false
      nav.click()
      return true
    })()`)
    if (!entered) return { status: 'fail', detail: '底部导航里找不到「录音」入口', metrics: {} }
    await sleep(1200)

    const started = await cdp.evaluate(`(() => {
      const button = [...document.querySelectorAll('button')].find(item => item.textContent.includes('开始录音'))
      if (!button) return false
      button.click()
      return true
    })()`)
    if (!started) return { status: 'fail', detail: '录音页找不到「开始录音」按钮', metrics: {} }

    await sleep(3500)
    const state = await cdp.evaluate(`(() => {
      const text = document.body.innerText
      const timer = document.querySelector('.live-timer')?.textContent || ''
      const hint = document.querySelector('.recorder-hint')?.textContent || ''
      return {
        timer,
        hint,
        recording: Boolean(document.querySelector('.live-main')),
        occupying: /占用|被其他应用/.test(text),
        error: document.querySelector('.rain-error')?.textContent || '',
      }
    })()`)
    const timerAdvanced = /00:0[1-9]|00:[1-5][0-9]|0[1-9]:/.test(state.timer)
    const ok = state.recording && !state.occupying && !state.error && timerAdvanced
    await cdp.screenshot(join(ctx.outDir, 'recorder-live.png'))
    return {
      status: ok ? 'pass' : 'fail',
      detail: ok
        ? `录音真的跑起来了：计时 ${state.timer}`
        : `录音没跑通：计时=${state.timer || '无'} 占位提示=${state.occupying} 错误=${state.error || '无'} 提示=${state.hint || '无'}`,
      metrics: state,
      artifacts: ['recorder-live.png'],
    }
  } finally {
    cdp?.close()
    try { killTree(chrome) } catch { /* ignore */ }
    try { killTree(previewChild) } catch { /* ignore */ }
  }
}
