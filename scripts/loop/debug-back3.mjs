import { connectCdp } from './cdp.mjs'
import { spawnSync } from 'node:child_process'

const ADB = 'D:\\Androidsdk\\platform-tools\\adb.exe'
const list = await (await fetch('http://127.0.0.1:9223/json/list')).json()
const page = list.find(item => item.description?.includes('"visible":true')) || list[0]
const cdp = await connectCdp(page.webSocketDebuggerUrl)
const ev = async expression => { try { return await cdp.evaluate(expression) } catch (error) { return `ERR ${error.message}` } }
const state = () => ev(`(() => {
  const root = document.querySelector('#root > *') || document.body.firstElementChild
  const tab = [...document.querySelectorAll('.mobile-tabbar button')].find(b => b.className.includes('active'))
  return JSON.stringify({ root: root?.className, recorder: Boolean(document.querySelector('.recorder-page')), activeTab: tab?.innerText.trim(), update: Boolean(document.querySelector('.update-modal')), backdrop: document.querySelectorAll('.modal-backdrop').length })
})()`)

const mode = process.argv[2] || 'test'
await ev(`[...document.querySelectorAll('.mobile-tabbar button')].find(b => b.innerText.includes('录音')).click()`)
await new Promise(r => setTimeout(r, 600))
console.log('进录音后', await state())
const res = spawnSync(ADB, ['shell', 'input', 'keyevent', '4'], { encoding: 'utf8' })
console.log('按下返回键后 0.4s', await (new Promise(r => setTimeout(r, 400)), state()))
await new Promise(r => setTimeout(r, 1200))
console.log('1.6s 后', await state())
cdp.close()
