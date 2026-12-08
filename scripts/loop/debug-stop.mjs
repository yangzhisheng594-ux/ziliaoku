import { connectCdp } from './cdp.mjs'

const list = await (await fetch('http://127.0.0.1:9223/json/list')).json()
const page = list.find(item => item.description?.includes('"visible":true')) || list[0]
const cdp = await connectCdp(page.webSocketDebuggerUrl)
const ev = async expr => { try { return await cdp.evaluate(expr) } catch (error) { return `ERR ${error.message}` } }
const sleep = ms => new Promise(r => setTimeout(r, ms))
await cdp.send('Runtime.enable')

console.log('停止前', await ev(`JSON.stringify({ timer: document.querySelector('.rec-timer, .live-timer, .timer')?.innerText?.replace(/\\s/g,''), recording: Boolean(document.querySelector('.live-stop')) })`))
await ev(`(() => { const b = document.querySelector('.live-stop') || [...document.querySelectorAll('button')].find(x => /结束/.test(x.innerText)); b?.click(); return Boolean(b) })()`)
await sleep(3000)
console.log('停止后', await ev(`JSON.stringify({ hint: document.querySelector('.rec-hint, .live-hint, .hint')?.innerText, records: [...document.querySelectorAll('.rec-item, .record-item')].slice(0, 2).map(e => e.innerText.split('\\n').slice(0, 4).join(' | ')) })`))
await sleep(1500)
console.log('文稿', await ev(`(document.querySelector('.rec-transcript, .transcript, textarea')?.value || document.querySelector('.rec-detail')?.innerText || '').slice(0, 120)`))
cdp.close()
