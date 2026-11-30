// 真实安装版录音诊断：连 WebView2 CDP，检查麦克风 API 与点击开始录音后的状态
const fs = require('fs')
const PORT = 9223
const ROOT = 'D:/MovedFromC/Documents_ChatGPT/资料哭'
const sleep = ms => new Promise(r => setTimeout(r, ms))

;(async () => {
  const targets = await fetch(`http://127.0.0.1:${PORT}/json`).then(r => r.json())
  console.log('targets:', targets.map(t => `${t.type} ${t.url}`).join('\n  '))
  const page = targets.find(t => t.type === 'page' && (t.url.includes('ziliaoku') || t.url.includes('tauri'))) || targets.find(t => t.type === 'page')
  if (!page) { console.log('无 page target'); return }
  const ws = new WebSocket(page.webSocketDebuggerUrl)
  await new Promise(r => { if (ws.readyState === 1) r(); else ws.addEventListener('open', r, { once: true }) })
  let id = 0; const pending = new Map(); const errors = []
  ws.addEventListener('message', ev => {
    const m = JSON.parse(ev.data)
    if (m.id && pending.has(m.id)) { pending.get(m.id)(m.result); pending.delete(m.id) }
    if (m.method === 'Runtime.exceptionThrown') errors.push(m.params?.exceptionDetails?.text || 'exception')
    if (m.method === 'Log.entryAdded' && m.params?.entry?.level === 'error') errors.push(m.params.entry.text)
  })
  const send = (method, params = {}) => new Promise(res => { const i = ++id; pending.set(i, res); ws.send(JSON.stringify({ id: i, method, params })) })
  const ev = async expr => {
    const r = await send('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: true })
    return r.exceptionDetails ? { error: r.exceptionDetails.text, detail: r.exceptionDetails.exception?.description } : r.result?.value
  }
  const shot = async name => {
    const s = await send('Page.captureScreenshot', { format: 'png' })
    fs.writeFileSync(`${ROOT}/output/loop/${name}.png`, Buffer.from(s.data, 'base64'))
  }
  await send('Page.enable'); await send('Runtime.enable'); await send('Log.enable')
  await sleep(1500)

  console.log('\n=== 环境检查 ===')
  console.log(await ev(`JSON.stringify({
    href: location.href,
    isSecureContext: window.isSecureContext,
    hasMediaDevices: !!navigator.mediaDevices,
    hasGetUserMedia: typeof navigator.mediaDevices?.getUserMedia,
    hasMediaRecorder: typeof MediaRecorder,
    hasAudioContext: typeof AudioContext,
    permissionsApi: typeof navigator.permissions?.query,
    recorderPage: !!document.querySelector('.recorder-page')
  })`))

  console.log('\n=== 权限查询 ===')
  console.log(await ev(`(async()=>{
    if (!navigator.permissions?.query) return 'Permissions API 不可用'
    try { const r = await navigator.permissions.query({name:'microphone'}); return r.state } catch(e) { return '查询失败: '+e.name+': '+e.message }
  })()`))

  console.log('\n=== 直接 getUserMedia ===')
  console.log(await ev(`(async()=>{
    try { const s = await navigator.mediaDevices.getUserMedia({audio:true}); const info = s.getAudioTracks().map(t=>({label:t.label,enabled:t.enabled,readyState:t.readyState})); s.getTracks().forEach(t=>t.stop()); return '成功 '+JSON.stringify(info) }
    catch(e) { return '失败 '+e.name+': '+e.message }
  })()`))

  console.log('\n=== 点击开始录音 ===')
  console.log(await ev(`(()=>{const b=document.querySelector('.recorder-main');if(!b)return '无开始按钮';b.click();return '已点击'})()`))
  await sleep(3500)
  console.log('\n=== 点击后状态 ===')
  console.log(await ev(`JSON.stringify({
    error: document.querySelector('[role=alert]')?.textContent||'',
    status: document.querySelector('.recorder-status b')?.textContent||'',
    elapsed: document.querySelector('.recorder-status strong')?.textContent||'',
    buttons: [...document.querySelectorAll('.recorder-actions button')].map(b=>b.textContent.trim()),
    privacy: document.querySelector('.recorder-privacy')?.textContent||''
  })`))
  await shot('r10-record-diag')
  console.log('\n=== 控制台错误 ===', JSON.stringify(errors))
  ws.close()
})().catch(e => { console.error('诊断失败:', e); process.exit(1) })
