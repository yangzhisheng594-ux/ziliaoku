// 真实安装版录音全链路测试：连 WebView2 CDP，麦克风 → 开始/暂停/标记/结束 → 落盘 → 回放
const fs = require('fs')
const PORT = 9223
const ROOT = 'D:/MovedFromC/Documents_ChatGPT/资料哭'
const sleep = ms => new Promise(r => setTimeout(r, ms))

;(async () => {
  const targets = await fetch(`http://127.0.0.1:${PORT}/json`).then(r => r.json())
  const page = targets.find(t => t.type === 'page' && (t.url.includes('tauri') || t.url.includes('localhost')))
  if (!page) throw new Error('无 page target')
  const ws = new WebSocket(page.webSocketDebuggerUrl)
  await new Promise(r => { if (ws.readyState === 1) r(); else ws.addEventListener('open', r, { once: true }) })
  let id = 0; const pending = new Map(); const errors = []
  ws.addEventListener('message', ev => {
    const m = JSON.parse(ev.data)
    if (m.id && pending.has(m.id)) { pending.get(m.id)(m.result); pending.delete(m.id) }
    if (m.method === 'Runtime.exceptionThrown') errors.push(m.params?.exceptionDetails?.text || 'exception')
    if (m.method === 'Log.entryAdded' && m.params?.entry?.level === 'error' && !m.params.entry.text.includes('ERR_CONNECTION_REFUSED')) errors.push(m.params.entry.text)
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
  await sleep(1200)

  const state = () => ev(`JSON.stringify({
    error: document.querySelector('[role=alert]')?.textContent||'',
    status: document.querySelector('.recorder-status b')?.textContent||'',
    elapsed: document.querySelector('.recorder-status strong')?.textContent||'',
    buttons: [...document.querySelectorAll('.recorder-actions button')].map(b=>b.textContent.trim()),
    marks: document.querySelector('.recorder-mark-input small')?.textContent||'',
    count: document.querySelector('.recorder-list .recorder-subhead small')?.textContent||''
  })`).then(JSON.parse)

  const initial = await state()
  console.log('=== 初始 ===', JSON.stringify(initial))
  const initialCount = parseInt(initial.count, 10) || 0
  await ev(`document.querySelector('.recorder-main')?.click()`)
  await sleep(2500)
  let s = await state()
  console.log('=== 开始后 ===', JSON.stringify(s))
  check('点击后无错误', s.error, '')
  check('状态为正在录音', s.status, '正在录音')
  check('计时器在走', s.elapsed, v => v && v !== '00:00')
  check('出现暂停/标记/结束按钮', s.buttons.length, 3)
  check('录音中红点激活', await ev(`!!document.querySelector('.recorder-dot.live')`), true)
  await shot('r11-recording')

  await ev(`[...document.querySelectorAll('.recorder-actions button')].find(b=>b.textContent.includes('暂停'))?.click()`)
  await sleep(800)
  s = await state()
  check('暂停生效', s.status, '已暂停')
  const pausedAt = s.elapsed
  await sleep(1200)
  s = await state()
  check('暂停后计时不走', s.elapsed, pausedAt)

  await ev(`[...document.querySelectorAll('.recorder-actions button')].find(b=>b.textContent.includes('继续'))?.click()`)
  await ev(`[...document.querySelectorAll('.recorder-actions button')].find(b=>b.textContent.includes('标记重点'))?.click()`)
  await sleep(900)
  s = await state()
  check('继续后恢复录音', s.status, '正在录音')
  check('标记已添加', s.marks, v => String(v).includes('1'))

  await ev(`[...document.querySelectorAll('.recorder-actions button')].find(b=>b.textContent.includes('结束'))?.click()`)
  await sleep(2000)
  s = await state()
  console.log('=== 结束后 ===', JSON.stringify(s))
  check('回到准备录音', s.status, '准备录音')
  check('录音记录增加', parseInt(s.count, 10), initialCount + 1)

  // 检查 IndexedDB 里录音 blob 非空
  const db = await ev(`(async()=>{
    const req = indexedDB.open('ziliaoku-learning');
    const db = await new Promise((res,rej)=>{req.onsuccess=()=>res(req.result);req.onerror=()=>rej(req.error)});
    const tx = db.transaction('recordings','readonly');
    const rows = await new Promise((res,rej)=>{const r=tx.objectStore('recordings').getAll();r.onsuccess=()=>res(r.result);r.onerror=()=>rej(r.error)});
    return JSON.stringify({count:rows.length, size:rows[0]?.blob?.size||0, duration:rows[0]?.durationMs||0, marks:rows[0]?.marks?.length||0});
  })()`)
  console.log('=== IndexedDB ===', db)
  check('录音 blob 非空', JSON.parse(db).size, v => v > 0)
  check('录音时长 > 0', JSON.parse(db).duration, v => v > 1000)

  await ev(`document.querySelector('.recorder-item-main')?.click()`)
  await sleep(700)
  check('可打开回放', await ev(`!!document.querySelector('.recorder-detail audio')`), true)
  const audio = await ev(`(()=>{const a=document.querySelector('.recorder-detail audio');return a?JSON.stringify({src:!!a.src,duration:a.duration}):'无'})()`)
  console.log('=== 回放 ===', audio)
  await shot('r11-record-detail')

  check('无控制台错误', errors.length, 0)
  if (errors.length) console.log('错误:', JSON.stringify(errors))
  console.log(failures.length ? `\n${failures.length} 项失败: ${failures.join(', ')}` : '\nALL PASS')
  ws.close()
  process.exit(failures.length ? 1 : 0)
})().catch(e => { console.error('测试失败:', e); process.exit(1) })
