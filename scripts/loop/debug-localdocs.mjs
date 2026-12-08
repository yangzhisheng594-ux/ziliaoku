import { connectCdp } from './cdp.mjs'

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms))
const response = await fetch('http://127.0.0.1:9223/json/list')
const list = await response.json()
const target = list.find(item => item.description?.includes('"visible":true')) || list[0]
const cdp = await connectCdp(target.webSocketDebuggerUrl)
await cdp.send('Runtime.enable')
const evaluate = expression => cdp.evaluate(expression)
await evaluate(`(() => { const button = [...document.querySelectorAll('button')].find(item => item.textContent.trim() === '书架'); button?.click(); return true })()`)
await sleep(700)
await evaluate(`(() => { const button = [...document.querySelectorAll('button')].find(item => item.getAttribute('aria-label') === '导入资料' || item.textContent.trim() === '导入资料'); button?.click(); return true })()`)
await sleep(600)
const menu = await evaluate(`[...document.querySelectorAll('.import-menu-option b')].map(item => item.textContent)`)
console.log('导入菜单', JSON.stringify(menu))
await evaluate(`(() => { const button = [...document.querySelectorAll('.import-menu-option')].find(item => item.textContent.includes('手机里的文档')); button?.click(); return Boolean(button) })()`)
let opened = { dialog: false, total: 0 }
for (let attempt = 0; attempt < 40; attempt += 1) {
  await sleep(500)
  opened = await evaluate(`({ dialog: Boolean(document.querySelector('.local-docs-menu')), note: document.querySelector('.local-docs-note')?.textContent || '', tabs: [...document.querySelectorAll('.local-docs-tabs button')].map(b => b.textContent), first: [...document.querySelectorAll('.local-docs-list b')].slice(0, 3).map(b => b.textContent), total: document.querySelectorAll('.local-docs-list li').length })`)
  if (opened.total > 0 || opened.note.includes('权限')) break
}
console.log('弹层', JSON.stringify(opened))
if (opened.dialog && opened.total > 0) {
  await evaluate(`(() => { const rows = [...document.querySelectorAll('.local-docs-list button')].slice(0, 2); rows.forEach(row => row.click()); const input = document.querySelector('.local-docs-search input'); if (input) { const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set; setter.call(input, '表'); input.dispatchEvent(new Event('input', { bubbles: true })); } return rows.length })()`)
  await sleep(500)
  console.log('搜索后', JSON.stringify(await evaluate(`({ first: [...document.querySelectorAll('.local-docs-list b')].slice(0, 2).map(b => b.textContent), footer: document.querySelector('.local-docs-footer .button-primary')?.textContent || '' })`)))
}
await evaluate(`document.querySelector('.local-docs-menu .icon-button')?.click()`)
cdp.close()
