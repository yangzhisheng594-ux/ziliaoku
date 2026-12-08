// 录音开始后 8 秒内到底发生了什么：抓 console / 页面提示 / 原生桥事件
import { connectCdp } from './cdp.mjs'

const list = await (await fetch('http://127.0.0.1:9223/json/list')).json()
const page = list.find(item => item.description?.includes('"visible":true')) || list[0]
const cdp = await connectCdp(page.webSocketDebuggerUrl)
const ev = async expr => { try { return await cdp.evaluate(expr) } catch (error) { return `ERR ${error.message}` } }
const sleep = ms => new Promise(r => setTimeout(r, ms))
await cdp.send('Runtime.enable'); await cdp.send('Log.enable')
const logs = []
cdp.on('Runtime.consoleAPICalled', p => logs.push(`[${p.type}] ${(p.args || []).map(a => a.value ?? a.description ?? '').join(' ').slice(0, 160)}`))
cdp.on('Runtime.exceptionThrown', p => logs.push(`[throw] ${String(p.exceptionDetails?.exception?.description || p.exceptionDetails?.text).slice(0, 160)}`))
cdp.on('Log.entryAdded', p => logs.push(`[${p.entry?.level}] ${(p.entry?.text || '').slice(0, 160)}`))

await ev(`(() => { const b = [...document.querySelectorAll('.mobile-tabbar button')].find(x => x.innerText.includes('录音')); b?.click() })()`)
await sleep(600)
await ev(`(() => { const b = document.querySelector('.live-start'); b?.click(); return Boolean(b) })()`)
for (let i = 0; i < 8; i += 1) {
  await sleep(1000)
  const s = await ev(`JSON.stringify({ t: ${i + 1}, hint: document.querySelector('.rec-hint, .live-hint, .hint')?.innerText, timer: document.querySelector('.rec-timer, .live-timer, .timer')?.innerText, start: Boolean(document.querySelector('.live-start')), stop: Boolean(document.querySelector('.live-stop, .stop-button')) })`)
  console.log(s)
}
console.log('日志', JSON.stringify(logs.slice(0, 12), null, 1))
cdp.close()
