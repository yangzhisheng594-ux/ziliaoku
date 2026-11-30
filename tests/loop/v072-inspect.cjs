// 探索当前界面结构
const fs = require('fs')
const PORT = 9223
const OUT = 'D:/MovedFromC/Documents_ChatGPT/资料哭/output/loop'
const sleep = ms => new Promise(r => setTimeout(r, ms))

;(async () => {
  const targets = await fetch(`http://127.0.0.1:${PORT}/json`).then(r => r.json())
  const page = targets.find(t => t.type === 'page')
  const ws = new WebSocket(page.webSocketDebuggerUrl)
  await new Promise(r => { if (ws.readyState === 1) r(); else ws.addEventListener('open', r, { once: true }) })
  let id = 0; const pending = new Map()
  ws.addEventListener('message', ev => { const m = JSON.parse(ev.data); if (m.id && pending.has(m.id)) { pending.get(m.id)(m.result); pending.delete(m.id) } })
  const send = (method, params = {}) => new Promise(res => { const i = ++id; pending.set(i, res); ws.send(JSON.stringify({ id: i, method, params })) })
  const ev = async expr => (await send('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: true })).result?.value
  await send('Page.enable')
  const info = await ev(`JSON.stringify({
    page: document.querySelector('.app-shell')?.className||'',
    nav: [...document.querySelectorAll('.nav-item')].map(b=>b.textContent.trim()),
    heading: document.querySelector('h1')?.textContent||'',
    tiles: [...document.querySelectorAll('.page-content *')].filter(e=>e.className && String(e.className).includes('tile')).slice(0,6).map(e=>e.className+' | '+e.textContent.trim().slice(0,30)),
    classes: [...new Set([...document.querySelectorAll('.page-content > *')].map(e=>e.className))].slice(0,12)
  })`)
  console.log(info)
  const s = await send('Page.captureScreenshot', { format: 'png' })
  fs.writeFileSync(`${OUT}/v072-home.png`, Buffer.from(s.data, 'base64'))
  ws.close()
})().catch(e => { console.error(e); process.exit(1) })
