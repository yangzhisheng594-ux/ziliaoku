import { connectCdp } from './cdp.mjs'

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms))
let list = []
for (let attempt = 0; attempt < 40; attempt += 1) {
  try {
    const response = await fetch('http://127.0.0.1:9223/json/list')
    list = await response.json()
    if (list.length) break
  } catch {}
  await sleep(500)
}
const target = list.find(item => item.description?.includes('"visible":true')) || list[0]
if (!target) throw new Error('没有 WebView 调试目标')
const cdp = await connectCdp(target.webSocketDebuggerUrl)
await cdp.send('Runtime.enable')
await sleep(1200)
const snapshot = await cdp.evaluate(`({ root: document.querySelector('.app-shell')?.className || '', hasRecord: Boolean(document.querySelector('.recorder-page')), tabs: [...document.querySelectorAll('.mobile-tabbar button')].map(b => b.textContent.trim()) })`)
console.log(JSON.stringify(snapshot))
cdp.close()
