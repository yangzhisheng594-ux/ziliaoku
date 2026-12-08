import { spawn } from 'node:child_process'
import { launchChrome, waitForPage, connectCdp } from './cdp.mjs'

const ROOT = process.cwd()
const sleep = ms => new Promise(r => setTimeout(r, ms))
const previewPort = 4199
const chromePort = 9340
const chromePath = 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe'

const preview = spawn('npx', ['vite', 'preview', '--host', '127.0.0.1', '--port', String(previewPort), '--strictPort'], { cwd: ROOT, shell: true, stdio: 'ignore' })
const deadline = Date.now() + 20000
while (Date.now() < deadline) { try { await fetch(`http://127.0.0.1:${previewPort}/`); break } catch { await sleep(300) } }
const launched = launchChrome({ chromePath, port: chromePort, url: `http://127.0.0.1:${previewPort}/`, width: 1280, height: 800 })
const page = await waitForPage(chromePort)
const cdp = await connectCdp(page.webSocketDebuggerUrl)
const ev = expr => cdp.evaluate(expr)
await sleep(1500)
await ev(`[...document.querySelectorAll('button')].find(b => b.innerText.trim() === '知道了')?.click()`)
await sleep(300)
const html = await ev(`(document.querySelector('.pdf-reader')?.outerHTML || 'NONE').slice(0, 1200)`)
console.log(html)
// 直接看看有没有已导入过 PDF（书架空时无）
await ev(`(() => { const tile = document.querySelector('.document-tile'); tile?.click() })()`)
await sleep(1500)
const classes = await ev(`[...new Set([...document.querySelectorAll('.pdf-reader *')].map(e => e.className).filter(c => typeof c === 'string'))].slice(0, 40)`)
console.log('类名', JSON.stringify(classes))
cdp.close(); launched.child.kill(); preview.kill()
