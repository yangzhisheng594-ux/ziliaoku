// 课堂录音真实链路验收：刷新回主页 → 课堂录音 → 开始 → 播放 TTS → 读转写
const fs = require('fs')
const { execFileSync } = require('child_process')
const PORT = 9223
const OUT = 'D:/MovedFromC/Documents_ChatGPT/资料哭/output/loop'
const sleep = ms => new Promise(r => setTimeout(r, ms))

;(async () => {
  const targets = await fetch(`http://127.0.0.1:${PORT}/json`).then(r => r.json())
  const page = targets.find(t => t.type === 'page')
  const ws = new WebSocket(page.webSocketDebuggerUrl)
  await new Promise(r => { if (ws.readyState === 1) r(); else ws.addEventListener('open', r, { once: true }) })
  let id = 0; const pending = new Map(); const errors = []
  ws.addEventListener('message', e => {
    const m = JSON.parse(e.data)
    if (m.id && pending.has(m.id)) { pending.get(m.id)(m.result); pending.delete(m.id) }
    if (m.method === 'Runtime.exceptionThrown') errors.push(m.params?.exceptionDetails?.text || 'exception')
    if (m.method === 'Log.entryAdded' && m.params?.entry?.level === 'error' && !m.params.entry.text.includes('ERR_CONNECTION_REFUSED')) errors.push(m.params.entry.text)
  })
  const send = (method, params = {}) => new Promise(res => { const i = ++id; pending.set(i, res); ws.send(JSON.stringify({ id: i, method, params })) })
  const ev = async expr => {
    const r = await send('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: true })
    return r.exceptionDetails ? ('ERR ' + JSON.stringify(r.exceptionDetails).slice(0, 160)) : r.result?.value
  }
  const shot = async n => { const s = await send('Page.captureScreenshot', { format: 'png' }); fs.writeFileSync(`${OUT}/${n}.png`, Buffer.from(s.data, 'base64')) }
  await send('Page.enable'); await send('Runtime.enable'); await send('Log.enable')
  await send('Page.reload', { ignoreCache: true })
  await sleep(6000)

  console.log('page:', await ev(`document.querySelector('.app-shell')?.className||'none'`))
  console.log('导航:', await ev(`(()=>{const b=[...document.querySelectorAll('.nav-item')].find(x=>x.textContent.includes('课堂录音'));if(!b)return 'none';b.click();return 'ok'})()`))
  await sleep(1500)
  console.log('开始录音按钮:', await ev(`(()=>{const b=document.querySelector('.recorder-main');if(!b)return 'none';b.click();return 'clicked'})()`))
  await sleep(3000)
  console.log('录音状态:', await ev(`document.querySelector('.recorder-status b')?.textContent||''`))
  console.log('报警:', await ev(`document.querySelector('[role=alert]')?.textContent||''`))
  console.log('引擎:', await ev(`document.querySelector('.recorder-privacy')?.textContent||''`))

  try { execFileSync('C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', 'D:\\资料哭-备份\\play.ps1'], { timeout: 60000 }) }
  catch (e) { console.log('播放失败', e.message) }
  await sleep(5000)
  const transcript = await ev(`JSON.stringify({
    lines:[...document.querySelectorAll('.transcript-line:not(.is-partial)')].map(e=>e.textContent),
    partial:document.querySelector('.transcript-line.is-partial span:last-child')?.textContent||'',
    count:document.querySelector('.transcript-panel small')?.textContent||''})`)
  console.log('转写:', transcript)
  await shot('v072-recorder')
  await ev(`(()=>{const b=[...document.querySelectorAll('.recorder-actions button')].find(x=>x.textContent.includes('结束'));if(b)b.click()})()`)
  await sleep(3000)
  console.log('结束后状态:', await ev(`document.querySelector('.recorder-status b')?.textContent||''`))
  console.log(errors.length ? ('控制台错误: ' + JSON.stringify(errors.slice(0, 4))) : '控制台 0 错误')
  ws.close()
})().catch(e => { console.error('失败', e); process.exit(1) })
