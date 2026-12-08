import { connectCdp } from './cdp.mjs'

const list = await (await fetch('http://127.0.0.1:9223/json/list')).json()
const page = list.find(item => item.description?.includes('"visible":true')) || list[0]
const cdp = await connectCdp(page.webSocketDebuggerUrl)
const ev = async expression => { try { return await cdp.evaluate(expression) } catch (error) { return `ERR ${error.message}` } }
const state = () => ev(`(() => {
  const root = document.querySelector('#root > *') || document.body.firstElementChild
  const tab = [...document.querySelectorAll('.mobile-tabbar button')].find(b => b.className.includes('active'))
  return JSON.stringify({ root: root?.className, recorder: Boolean(document.querySelector('.recorder-page')), activeTab: tab?.innerText.trim() })
})()`)

await ev(`[...document.querySelectorAll('.mobile-tabbar button')].find(b => b.innerText.includes('录音')).click()`)
await new Promise(r => setTimeout(r, 600))
console.log('进录音后', await state())
console.log('libraryBack 返回值：', await ev('window.libraryBack?.()'))
await new Promise(r => setTimeout(r, 800))
console.log('返回一次后', await state())
cdp.close()
