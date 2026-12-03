// 真模型课堂提纲测试：连真实安装版 WebView2，用本地 Ollama 生成提纲
// 前置：应用带 --remote-debugging-port=9223 启动，Ollama 在 11434 且已拉 qwen3:4b
const fs = require('fs')
const PORT = 9223
const ROOT = 'D:/MovedFromC/Documents_ChatGPT/资料哭'
const sleep = ms => new Promise(r => setTimeout(r, ms))

;(async () => {
  const targets = await fetch(`http://127.0.0.1:${PORT}/json`).then(r => r.json())
  const page = targets.find(t => t.type === 'page' && t.url.includes('tauri'))
  if (!page) throw new Error('未找到应用页面')
  const ws = new WebSocket(page.webSocketDebuggerUrl)
  await new Promise(r => { if (ws.readyState === 1) r(); else ws.addEventListener('open', r, { once: true }) })
  let id = 0; const pending = new Map(); const consoleErrors = []
  ws.addEventListener('message', ev => {
    const m = JSON.parse(ev.data)
    if (m.id && pending.has(m.id)) { pending.get(m.id)(m.result); pending.delete(m.id) }
    if (m.method === 'Runtime.exceptionThrown') consoleErrors.push(m.params?.exceptionDetails?.text || 'exception')
    if (m.method === 'Log.entryAdded' && m.params?.entry?.level === 'error' && !m.params.entry.text.includes('ERR_CONNECTION_REFUSED')) consoleErrors.push(m.params.entry.text)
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
  const failures = []
  const check = (label, actual, expected) => {
    const ok = typeof expected === 'function' ? expected(actual) : actual === expected
    console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}: ${JSON.stringify(actual)}`)
    if (!ok) failures.push(label)
  }
  await send('Page.enable'); await send('Runtime.enable'); await send('Log.enable')
  await sleep(1000)

  // 1. 建一条带时间戳的测试录音（直接写 IndexedDB，绕过录音硬件）
  const seeded = await ev(`(async()=>{
    const req = indexedDB.open('ziliaoku-learning')
    const db = await new Promise((res,rej)=>{req.onsuccess=()=>res(req.result);req.onerror=()=>rej(req.error)})
    const tx = db.transaction('recordings','readwrite')
    const store = tx.objectStore('recordings')
    const id = 'rec-ai-test-' + Date.now()
    const lines = [
      {id:'l1',speaker:'spk-1',text:'同学们好，今天我们讲第七章血液。',offsetMs:0,final:true},
      {id:'l2',speaker:'spk-1',text:'血液由血浆和血细胞组成，这是期末考试的重点。',offsetMs:12000,final:true},
      {id:'l3',speaker:'spk-1',text:'血浆的主要功能是运输血细胞和营养物质。',offsetMs:25000,final:true},
      {id:'l4',speaker:'spk-1',text:'血细胞分为红细胞、白细胞和血小板，记住这个分类。',offsetMs:38000,final:true},
    ]
    const transcript = lines.map(l=>'[00:'+String(Math.round(l.offsetMs/1000)).padStart(2,'0')+'] 老师：'+l.text).join('\\n')
    const record = {id, title:'AI提纲测试课', createdAt:Date.now(), durationMs:50000,
      blob:new Blob([new Uint8Array(100)],{type:'audio/webm'}), marks:[], transcript, lines}
    await new Promise((res,rej)=>{const r=store.put(record);r.onsuccess=res;r.onerror=()=>rej(r.error)})
    await new Promise(res=>{tx.oncomplete=res})
    db.close()
    return id
  })()`)
  console.log('测试录音 id:', seeded)

  // 2. 切到录音页（导航）
  await ev(`(()=>{const b=[...document.querySelectorAll('.nav-item')].find(e=>(e.textContent||'').includes('录音'));if(b)b.click();return !!b})()`)
  await sleep(1200)
  // 刷新录音列表：可能要重新进页面
  await ev(`location.reload()`)
  await sleep(3000)
  await ev(`(()=>{const b=[...document.querySelectorAll('.nav-item')].find(e=>(e.textContent||'').includes('录音'));if(b)b.click();return !!b})()`)
  await sleep(1200)

  // 3. 打开这条录音
  const opened = await ev(`(()=>{
    const items=[...document.querySelectorAll('.recorder-item-main')]
    const target=items.find(b=>(b.textContent||'').includes('AI提纲测试课'))
    if(!target) return '未找到测试录音'
    target.click(); return '已打开'
  })()`)
  console.log('打开录音:', opened)
  await sleep(1000)
  check('录音详情打开', await ev(`!!document.querySelector('.recorder-detail')`), true)
  check('课堂提纲区块存在', await ev(`!!document.querySelector('.ai-outline')`), true)

  // 4. 配置本地 Ollama（直接写 localStorage 再 reload，确保 React 状态加载）
  await ev(`localStorage.setItem('ziliaoku-ai-config', JSON.stringify({baseUrl:'http://127.0.0.1:11434/v1',model:'qwen3:4b',apiKey:''}))`)
  await ev(`location.reload()`)
  await sleep(3000)
  await ev(`(()=>{const b=[...document.querySelectorAll('.nav-item')].find(e=>(e.textContent||'').includes('录音'));if(b)b.click();return !!b})()`)
  await sleep(1000)
  await ev(`(()=>{const b=[...document.querySelectorAll('.recorder-item-main')].find(x=>(x.textContent||'').includes('AI提纲测试课'));if(b)b.click();return !!b})()`)
  await sleep(1000)
  const setup = await ev(`JSON.stringify({
    configured: !!document.querySelector('.ai-outline-actions'),
    setupVisible: !!document.querySelector('.ai-outline-setup'),
    genBtn: [...document.querySelectorAll('.ai-outline button')].map(b=>b.textContent.trim())
  })`)
  console.log('配置状态:', setup)
  check('模型配置已生效', JSON.parse(setup).configured, true)

  // 5. 点生成提纲，真模型跑
  const t0 = Date.now()
  await ev(`(()=>{const b=[...document.querySelectorAll('.ai-outline button')].find(x=>(x.textContent||'').includes('生成提纲'));if(!b)return '无按钮';b.click();return '已点击'})()`)
  // 轮询等待结果（4b 模型约 10~60 秒）
  let body = null
  for (let i = 0; i < 60; i += 1) {
    await sleep(2000)
    body = await ev(`(()=>{const b=document.querySelector('.ai-outline-body');const e=document.querySelector('.ai-outline [role=alert]');const busy=document.querySelector('.ai-spin');return JSON.stringify({hasBody:!!b, title:b?.querySelector('h3')?.textContent||'', sections:b?.querySelectorAll('.ai-outline-section').length||0, points:b?.querySelectorAll('.ai-outline li').length||0, refs:b?.querySelectorAll('.recorder-stamp').length||0, error:e?.textContent||'', busy:!!busy})})()`)
    const s = JSON.parse(body)
    if (s.hasBody || s.error) break
  }
  const elapsed = ((Date.now() - t0) / 1000).toFixed(1)
  console.log(`生成耗时 ${elapsed}s:`, body)
  const result = JSON.parse(body)
  check('无生成错误', result.error, '')
  check('提纲标题存在', result.title, v => typeof v === 'string' && v.length > 0)
  check('有分节', result.sections, v => v >= 1)
  check('有要点', result.points, v => v >= 2)
  check('要点带时间戳引用', result.refs, v => v >= 1)
  // 关掉版本更新提示卡，避免遮挡截图
  await ev(`(()=>{const b=[...document.querySelectorAll('button')].find(x=>(x.textContent||'').includes('知道了'));if(b)b.click();return !!b})()`)
  await sleep(400)
  await ev(`document.querySelector('.ai-outline')?.scrollIntoView({block:'center'})`)
  await sleep(400)
  await shot('r12-ai-outline')

  // 6. 验证时间戳按钮能跳回原话
  const stamps = await ev(`[...document.querySelectorAll('.ai-outline .recorder-stamp')].slice(0,5).map(b=>b.textContent.trim())`)
  console.log('时间戳按钮:', stamps)
  check('时间戳格式正确', stamps, v => Array.isArray(v) && v.length > 0 && v.every(s => /^\d{1,2}:\d{2}$/.test(s)))

  // 7. 导出 Markdown（如果有导出按钮）
  const exportBtn = await ev(`(()=>{const b=[...document.querySelectorAll('button')].find(x=>(x.textContent||'').includes('导出'));if(!b)return '无导出按钮';b.click();return '已点击'})()`)
  console.log('导出:', exportBtn)

  check('无控制台错误', consoleErrors.length, 0)
  if (consoleErrors.length) console.log('错误:', JSON.stringify(consoleErrors))
  console.log(failures.length ? `\n${failures.length} 项失败: ${failures.join(', ')}` : '\nALL PASS')
  ws.close()
  process.exit(failures.length ? 1 : 0)
})().catch(e => { console.error('测试失败:', e); process.exit(1) })
