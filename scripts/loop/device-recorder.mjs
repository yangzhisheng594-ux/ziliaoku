// 真机录音页：模式卡 / 开始 / 计时 / 停止落库
import { connectCdp } from './cdp.mjs'

const list = await (await fetch('http://127.0.0.1:9223/json/list')).json()
const page = list.find(item => item.description?.includes('"visible":true')) || list[0]
const cdp = await connectCdp(page.webSocketDebuggerUrl)
const ev = async expr => { try { return await cdp.evaluate(expr) } catch (error) { return `ERR ${error.message}` } }
const sleep = ms => new Promise(r => setTimeout(r, ms))
await cdp.send('Runtime.enable')
const errors = []
cdp.on('Runtime.exceptionThrown', p => errors.push(String(p.exceptionDetails?.exception?.description || p.exceptionDetails?.text).slice(0, 200)))

await ev(`(() => { const b = [...document.querySelectorAll('.mobile-tabbar button')].find(x => x.innerText.includes('录音')); b?.click(); return Boolean(b) })()`)
await sleep(900)
console.log('录音页', await ev(`JSON.stringify({
  root: document.querySelector('#root > *')?.className,
  modes: [...document.querySelectorAll('.mode-card, .rec-mode, .mode-option')].map(e => e.innerText.split('\\n')[0]).slice(0, 5),
  start: document.querySelector('.live-start')?.innerText,
  texts: (document.querySelector('.recorder-page')?.innerText || '').slice(0, 120).replace(/\\n/g, ' | ')
})`))

const clicked = await ev(`(() => { const b = document.querySelector('.live-start'); if (!b) return 'NO_BUTTON'; b.click(); return 'CLICKED' })()`)
console.log('点开始', clicked)
await sleep(4000)
console.log('4s 后', await ev(`JSON.stringify({ timer: document.querySelector('.rec-timer, .live-timer, .timer')?.innerText, recording: Boolean(document.querySelector('.recording, .is-recording')), texts: (document.querySelector('.recorder-page')?.innerText || '').slice(0, 160).replace(/\\n/g, ' | ') })`))
const stop = await ev(`(() => { const b = [...document.querySelectorAll('button')].find(x => /结束|停止/.test(x.innerText)); if (!b) return 'NO_STOP'; b.click(); return 'STOPPED' })()`)
console.log('点结束', stop)
await sleep(3500)
console.log('结束后', await ev(`JSON.stringify({ texts: (document.querySelector('.recorder-page')?.innerText || '').slice(0, 200).replace(/\\n/g, ' | ') })`))
console.log('异常', JSON.stringify(errors.slice(0, 5)))
cdp.close()
