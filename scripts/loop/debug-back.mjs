import { connectCdp } from './cdp.mjs'

const list = await (await fetch('http://127.0.0.1:9223/json/list')).json()
const page = list.find(item => item.description?.includes('"visible":true')) || list[0]
const cdp = await connectCdp(page.webSocketDebuggerUrl)
const ev = async expression => { try { return await cdp.evaluate(expression) } catch (error) { return `ERR ${error.message}` } }

const state = () => ev(`(() => {
  const root = document.querySelector('#root > *') || document.body.firstElementChild
  return JSON.stringify({
    root: root?.className,
    recorder: Boolean(document.querySelector('.recorder-page')),
    tabbar: Boolean(document.querySelector('.mobile-tabbar')),
    activeTab: [...document.querySelectorAll('.mobile-tabbar button')].find(b => b.className.includes('active'))?.innerText.trim(),
    updateModal: Boolean(document.querySelector('.update-modal')),
    libraryBack: typeof window.libraryBack,
  })
})()`)

console.log('初始', await state())
console.log('点录音前 libraryBack', await ev('window.libraryBack?.()'))
await new Promise(r => setTimeout(r, 800))
console.log('调一次后', await state())
cdp.close()
