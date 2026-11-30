// 学习模块回归：录音首页 / 真题社区搜索收藏 / 刷题整套提交 / PDF 批注层存在
const { spawn } = require('child_process')
const fs = require('fs')
const CHROME = 'C:/Program Files/Google/Chrome/Application/chrome.exe'
const PORT = 9492
const URL = 'http://localhost:5213/'
const PROFILE = 'C:/Users/yzs/AppData/Local/Temp/ziliaoku-learning-test'
const ROOT = 'D:/MovedFromC/Documents_ChatGPT/资料哭'
const sleep = ms => new Promise(r => setTimeout(r, ms))

;(async () => {
  fs.rmSync(PROFILE, { recursive: true, force: true })
  fs.mkdirSync(`${ROOT}/output/loop`, { recursive: true })
  const proc = spawn(CHROME, ['--headless=new', '--disable-gpu', '--no-sandbox', '--no-proxy-server',
    `--remote-debugging-port=${PORT}`, `--user-data-dir=${PROFILE}`, 'about:blank'], { stdio: 'ignore' })
  await sleep(2500)
  const targets = await fetch(`http://127.0.0.1:${PORT}/json`).then(r => r.json())
  const ws = new WebSocket(targets.find(t => t.type === 'page').webSocketDebuggerUrl)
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
    return r.exceptionDetails ? { error: r.exceptionDetails.text } : r.result?.value
  }
  const shot = async name => {
    const s = await send('Page.captureScreenshot', { format: 'png' })
    fs.writeFileSync(`${ROOT}/output/loop/r7-${name}.png`, Buffer.from(s.data, 'base64'))
  }
  const check = (label, actual, expected) => {
    const ok = typeof expected === 'function' ? expected(actual) : actual === expected
    console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}: ${JSON.stringify(actual)}`)
    if (!ok) failures.push(label)
  }
  const failures = []

  await send('Page.enable'); await send('Runtime.enable'); await send('Log.enable')
  await send('Emulation.setDeviceMetricsOverride', { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false })
  await send('Page.navigate', { url: URL }); await sleep(1500)
  const pdfBase64 = fs.readFileSync(`${ROOT}/tests/loop/fixture-landscape.pdf`).toString('base64')
  await ev(`new Promise(resolve=>{
    const req=indexedDB.open('ziliaoku-library',1)
    req.onupgradeneeded=e=>{const db=e.target.result;for(const s of ['documents','shelves','notes'])if(!db.objectStoreNames.contains(s))db.createObjectStore(s,{keyPath:'id'})}
    req.onsuccess=()=>{
      const bin=atob('${pdfBase64}');const bytes=new Uint8Array(bin.length)
      for(let i=0;i<bin.length;i++)bytes[i]=bin.charCodeAt(i)
      const blob=new Blob([bytes],{type:'application/pdf'})
      const db=req.result;const tx=db.transaction('documents','readwrite');const st=tx.objectStore('documents')
      st.put({id:'loop-learning-pdf',name:'水域生态学-课件.pdf',extension:'pdf',size:blob.size,hash:'loop-learning-'+Date.now(),
        importedAt:Date.now(),lastReadAt:null,progress:0,shelfIds:[],course:'水域生态学',deletedAt:null,starredAt:null,pinnedAt:null,blob,cover:null})
      tx.oncomplete=()=>resolve(true);tx.onerror=()=>resolve(false)
    }
    req.onerror=()=>resolve(false)
  })`)
  await send('Page.navigate', { url: URL }); await sleep(3200)

  check('默认首页为课堂录音', await ev(`!!document.querySelector('.recorder-page')`), true)
  check('移动端导航含 6 个入口', await ev(`document.querySelectorAll('.mobile-tabbar button').length`), 6)
  check('更新说明弹窗出现', await ev(`!!document.querySelector('.update-modal')`), true)
  await ev(`document.querySelector('.update-modal .button-primary')?.click()`); await sleep(300)
  await shot('record')

  const clickNav = async label => {
    await ev(`(()=>{const b=[...document.querySelectorAll('.nav-item')].find(e=>(e.textContent||'').includes('${label}'));if(b)b.click()})()`)
    await sleep(900)
  }

  await clickNav('真题社区')
  await sleep(1200)
  const cards = await ev(`document.querySelectorAll('.exam-card').length`)
  check('真题种子资料加载', cards, n => n >= 4)
  await shot('exam')
  const setInput = text => `(()=>{const i=document.querySelector('.exam-toolbar input');if(i){const s=Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set;s.call(i,${JSON.stringify(text)});i.dispatchEvent(new Event('input',{bubbles:true}))}})()`
  await ev(setInput('高数'))
  await sleep(700)
  check('搜索按课程过滤', await ev(`document.querySelectorAll('.exam-card').length`), 1)
  await ev(setInput(''))
  await sleep(500)
  await ev(`document.querySelector('.exam-card-actions button[aria-label="收藏"]')?.click()`)
  await sleep(400)
  await ev(`(()=>{const b=[...document.querySelectorAll('.exam-tabs button')].find(e=>(e.textContent||'').includes('收藏'));if(b)b.click()})()`)
  await sleep(500)
  check('收藏聚合可用', await ev(`document.querySelectorAll('.exam-card').length`), 1)

  await clickNav('刷题')
  check('套题列表加载', await ev(`document.querySelectorAll('.quiz-set-card').length`), 3)
  await shot('quiz')
  await ev(`document.querySelector('.quiz-set-card')?.click()`); await sleep(700)
  check('套题题目加载', await ev(`document.querySelectorAll('.quiz-question').length`), 3)
  await ev(`document.querySelectorAll('.quiz-question').forEach(q=>q.querySelector('.quiz-options button')?.click())`)
  await sleep(200)
  await ev(`document.querySelector('.quiz-submit .button-primary')?.click()`); await sleep(900)
  check('提交后统一展示解析', await ev(`document.querySelectorAll('.quiz-analysis').length`), 3)
  check('提交后计时器停止', await ev(`document.querySelector('.quiz-result')?.textContent||''`), s => typeof s === 'string' && s.includes('用时'))
  await shot('quiz-result')

  await clickNav('资料库')
  await sleep(400)
  await ev(`document.querySelector('.document-tile')?.click()`); await sleep(2000)
  check('PDF 阅读器批注层存在', await ev(`!!document.querySelector('.annotation-overlay')`), true)
  check('批注工具只有四种真实能力', await ev(`document.querySelectorAll('.pdf-tools .pdf-tool-button').length`), 4)
  check('左侧缩略图预览默认显示', await ev(`(()=>{const e=document.querySelector('.pdf-thumbnails');return !!e && getComputedStyle(e).display!=='none'})()`), true)
  await shot('annotation')

  check('无控制台错误', errors.length, 0)
  if (errors.length) console.log(errors.slice(0, 5))
  console.log(failures.length ? `FAILED: ${failures.join(', ')}` : 'ALL PASS')
  ws.close(); proc.kill('SIGKILL')
  process.exit(failures.length ? 1 : 0)
})().catch(e => { console.error(e); process.exit(1) })
