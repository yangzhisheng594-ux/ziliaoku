import { connectCdp } from './cdp.mjs'

const list = await (await fetch('http://127.0.0.1:9223/json/list')).json()
const page = list.find(item => item.description?.includes('"visible":true')) || list[0]
const cdp = await connectCdp(page.webSocketDebuggerUrl)
const ev = async expr => { try { return await cdp.evaluate(expr) } catch (error) { return `ERR ${error.message}` } }
await cdp.send('Runtime.enable')
console.log('页面文本', await ev(`(document.querySelector('.recorder-page')?.innerText || '').slice(0, 260).replace(/\\n/g, ' | ')`))
console.log('录音条数', await ev(`(() => { const t = (document.querySelector('.recorder-page')?.innerText || '').match(/录音记录\\\\s*(\\\\d+)\\\\s*条/); return t ? t[1] : 'n/a' })()`))
console.log('本地库', await ev(`(async () => { const keys = Object.keys(localStorage).filter(k => /record|audio/i.test(k)); const out = []; for (const k of keys) out.push(k + '=' + (localStorage.getItem(k) || '').slice(0, 80)); return out.join(' ;; ') })()`))
console.log('桥', await ev(`JSON.stringify({ asr: Boolean(window.ZlkAsr), subtitle: Boolean(window.ZlkSubtitle), files: Boolean(window.LocalFiles) })`))
cdp.close()
