import { connectCdp } from './cdp.mjs'

const list = await (await fetch('http://127.0.0.1:9223/json/list')).json()
const page = list.find(item => item.description?.includes('"visible":true')) || list[0]
const cdp = await connectCdp(page.webSocketDebuggerUrl)
const ev = async expr => { try { return await cdp.evaluate(expr) } catch (e) { return `ERR ${e.message}` } }
await cdp.send('Runtime.enable')
console.log('页头', await ev(`(document.querySelector('.page-head, .tt-head, header')?.outerHTML || document.querySelector('#root')?.innerHTML.slice(0,200) || '').slice(0, 600)`))
console.log('所有按钮', await ev(`[...document.querySelectorAll('.page-timetable button, .tt-page button, main button')].map(b => (b.innerText||b.getAttribute('aria-label')||'').trim()).slice(0, 20).join(' / ')`))
console.log('文件输入', await ev(`(() => { const i = document.querySelector('input[type=file]'); return JSON.stringify({ accept: i?.accept, cls: i?.className, parent: i?.parentElement?.className }) })()`))
cdp.close()
