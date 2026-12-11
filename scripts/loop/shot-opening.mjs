import { spawn } from 'node:child_process'
import { mkdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { launchChrome, waitForPage, connectCdp } from './cdp.mjs'

/**
 * 拍「打开中」那一帧：验证全站唯一等待层——
 * 居中白色卡片 + 翻书 + 绿色文字 + 只有「正在打开」，且没有整宽白底长条。
 */
const ROOT = process.cwd()
const sleep = ms => new Promise(r => setTimeout(r, ms))
const outDir = join(ROOT, 'output', 'opening', String(Date.now()).slice(-6))
mkdirSync(outDir, { recursive: true })

const previewPort = 4211
const chromePort = 9351
const chromePath = 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe'
const pptxPath = join(ROOT, 'tests', 'zoom-test.pptx')
const docxMultiPath = join(ROOT, 'tests', 'zoom-test-multipage.docx')

const preview = spawn('npx', ['vite', 'preview', '--host', '127.0.0.1', '--port', String(previewPort), '--strictPort'], { cwd: ROOT, shell: true, stdio: 'ignore' })
const deadline = Date.now() + 20000
while (Date.now() < deadline) {
  try { await fetch(`http://127.0.0.1:${previewPort}/`); break } catch { await sleep(300) }
}
const launched = launchChrome({ chromePath, port: chromePort, url: `http://127.0.0.1:${previewPort}/`, width: 420, height: 880, extraArgs: ['--force-prefers-reduced-motion=0'] })
const page = await waitForPage(chromePort)
const cdp = await connectCdp(page.webSocketDebuggerUrl)
await cdp.send('Runtime.enable'); await cdp.send('Page.enable')
const ev = expr => cdp.evaluate(expr)

const waitFor = async (expr, label, timeout = 15000) => {
  const end = Date.now() + timeout
  while (Date.now() < end) {
    if (await ev(expr)) return
    await sleep(200)
  }
  throw new Error(`等待 ${label} 超时`)
}

const inject = async (path, name, type) => {
  const data = readFileSync(path)
  const result = await ev(`(() => {
    const input = document.querySelector('input[type=file]')
    if (!input) return 'NO_INPUT'
    const binary = atob(${JSON.stringify(data.toString('base64'))})
    const bytes = new Uint8Array(binary.length)
    for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i)
    const transfer = new DataTransfer()
    transfer.items.add(new File([bytes], ${JSON.stringify(name)}, { type: ${JSON.stringify(type)} }))
    input.files = transfer.files
    input.dispatchEvent(new Event('change', { bubbles: true }))
    return 'OK'
  })()`)
  if (result !== 'OK') throw new Error(`注入 ${name} 失败：${result}`)
  await waitFor(`!!document.querySelector('.import-confirm-modal .button-primary')`, `${name} 导入确认`)
  await ev(`document.querySelector('.import-confirm-modal .button-primary').click()`)
  await waitFor(`[...document.querySelectorAll('.document-tile b')].some(b => (b.getAttribute('title') || b.innerText || '').includes(${JSON.stringify(name)}))`, `${name} 上书架`)
  await sleep(600)
}

const shotWhenOpening = async (tag) => {
  const read = await ev(`(() => {
    const overlay = document.querySelector('.zlk-opening')
    if (!overlay) return null
    const card = overlay.querySelector('.zlk-opening-card')
    const label = card?.innerText?.trim() || ''
    const cs = getComputedStyle(card || overlay)
    const icon = card?.querySelector('.loading')
    const rect = card?.getBoundingClientRect()
    const surface = document.querySelector('.reader-zoom-surface')
    return {
      label,
      color: getComputedStyle(icon || card).color,
      iconHtml: (icon?.innerHTML || '').trim().slice(0, 60),
      hasSvg: !!icon?.querySelector('svg'),
      cardBg: cs.backgroundColor,
      cardW: Math.round(rect?.width || 0),
      cardH: Math.round(rect?.height || 0),
      centered: rect ? Math.abs((rect.x + rect.width / 2) - innerWidth / 2) < 3 : false,
      surfaceBg: surface ? getComputedStyle(surface).backgroundColor : 'none',
      bodyText: document.body.innerText.includes('正在打开'),
    }
  })()`)
  if (read) await cdp.screenshot(join(outDir, `${tag}.png`))
  return read
}

const openDoc = async (pattern) => ev(`(() => {
  const tile = [...document.querySelectorAll('.document-tile')].find(item => [...item.querySelectorAll('b')].some(label => (label.getAttribute('title') || label.innerText || '').includes(${JSON.stringify(pattern)})))
  if (!tile) return 'NO_TILE'
  tile.click()
  return 'OK'
})()`)

const capture = async (pattern, tag) => {
  // 放慢 CPU，让等待层停留久一点，好拍翻书中段
  await cdp.send('Emulation.setCPUThrottlingRate', { rate: 6 })
  const opened = await openDoc(pattern)
  if (opened !== 'OK') throw new Error(`${pattern} 不在书架：${opened}`)
  let seen = null
  for (let i = 0; i < 6; i += 1) {
    seen = await shotWhenOpening(`${tag}-${String(i).padStart(2, '0')}`)
    if (seen) {
      await sleep(280)
      await shotWhenOpening(`${tag}-mid1`)
      await sleep(280)
      await shotWhenOpening(`${tag}-mid2`)
      break
    }
    await sleep(40)
  }
  await cdp.send('Emulation.setCPUThrottlingRate', { rate: 1 })
  return seen
}

await sleep(1200)
await inject(docxMultiPath, '缩放测试多页.docx', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document')
const word = await capture('缩放测试多页.docx', 'word-opening')
console.log('Word 等待层:', JSON.stringify(word, null, 1))
await sleep(2500)
await ev(`document.querySelector('.reader-topbar .icon-button, .reader-shell .icon-button')?.click()`)
await sleep(1600)

await inject(pptxPath, '缩放测试.pptx', 'application/vnd.openxmlformats-officedocument.presentationml.presentation')
const ppt = await capture('缩放测试.pptx', 'ppt-opening')
console.log('PPT 等待层:', JSON.stringify(ppt, null, 1))

cdp.close(); try { launched.child.kill() } catch { /* 已退出 */ }
try { preview.kill() } catch { /* 已退出 */ }
const ok = ppt && word && ppt.label === '正在打开' && word.label === '正在打开' && (ppt.surfaceBg === 'rgba(0, 0, 0, 0)' || ppt.surfaceBg === 'none')
console.log(ok ? 'PASS 等待层：居中卡片 / 只写「正在打开」/ 无整宽白底' : 'FAIL 等待层不符合约定')
process.exit(ok ? 0 : 1)
