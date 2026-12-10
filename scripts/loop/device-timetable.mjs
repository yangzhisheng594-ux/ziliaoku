// 真机课表导入：往课表页那个隐藏 file input 塞 .ics（DOM.setFileInputFiles，路径在手机里）
import { connectCdp } from './cdp.mjs'

const list = await (await fetch('http://127.0.0.1:9223/json/list')).json()
const page = list.find(item => item.description?.includes('"visible":true')) || list[0]
const cdp = await connectCdp(page.webSocketDebuggerUrl)
const ev = async expr => { try { return await cdp.evaluate(expr) } catch (error) { return `ERR ${error.message}` } }
await cdp.send('Runtime.enable'); await cdp.send('DOM.enable')

await ev(`(() => { const b = [...document.querySelectorAll('.mobile-tabbar button')].find(x => x.innerText.includes('课表')); b?.click(); return Boolean(b) })()`)
await new Promise(r => setTimeout(r, 800))
console.log('课表页', await ev(`JSON.stringify({ page: document.querySelector('#root > *')?.className, cards: document.querySelectorAll('.tt-block').length, empty: document.querySelector('.tt-empty')?.innerText?.slice(0, 40), importBtn: Boolean(document.querySelector('button[aria-label*="课表"]')), input: Boolean(document.querySelector('input[accept*="ics"]')), week: document.querySelector('.tt-week-title b')?.innerText })`))

const root = await cdp.send('DOM.getDocument')
const node = await cdp.send('DOM.querySelector', { nodeId: root.root.nodeId, selector: 'input[accept*="ics"]' })
console.log('input nodeId', node.nodeId)
await cdp.send('DOM.setFileInputFiles', { nodeId: node.nodeId, files: ['/sdcard/Download/kb.ics'] })
await new Promise(r => setTimeout(r, 1800))
console.log('导入后', await ev(`JSON.stringify({ cards: document.querySelectorAll('.tt-block').length, note: document.querySelector('.tt-import-note')?.innerText, term: document.querySelector('.tt-term')?.innerText?.slice(0, 80), first: document.querySelector('.tt-block')?.innerText?.slice(0, 80), week: document.querySelector('.tt-week-title b')?.innerText })`))
cdp.close()
