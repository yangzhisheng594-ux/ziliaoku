import { connectCdp } from './cdp.mjs'

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms))
const response = await fetch('http://127.0.0.1:9223/json/list')
const list = await response.json()
const target = list.find(item => item.description?.includes('"visible":true')) || list[0]
const cdp = await connectCdp(target.webSocketDebuggerUrl)
await cdp.send('Runtime.enable')
await cdp.evaluate(`(() => { const button = [...document.querySelectorAll('.mobile-tabbar button')].find(item => item.textContent.trim() === '书架'); button?.click(); return Boolean(button) })()`)
await sleep(800)
console.log(await cdp.evaluate(`document.querySelector('.app-shell')?.className || ''`))
cdp.close()
