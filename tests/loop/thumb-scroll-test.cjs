// 预览栏滚动回归：30 页 PDF，诊断并验证缩略图栏可滚动浏览全部页面
const { spawn } = require('child_process')
const fs = require('fs')
const CHROME = 'C:/Program Files/Google/Chrome/Application/chrome.exe'
const PORT = 9493
const URL = 'http://localhost:5213/'
const PROFILE = 'C:/Users/yzs/AppData/Local/Temp/ziliaoku-thumb-scroll'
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
    fs.writeFileSync(`${ROOT}/output/loop/r8-${name}.png`, Buffer.from(s.data, 'base64'))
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
  const pdfBase64 = fs.readFileSync(`${ROOT}/tests/loop/fixture-30pages.pdf`).toString('base64')
  await ev(`new Promise(resolve=>{
    const req=indexedDB.open('ziliaoku-library',1)
    req.onupgradeneeded=e=>{const db=e.target.result;for(const s of ['documents','shelves','notes'])if(!db.objectStoreNames.contains(s))db.createObjectStore(s,{keyPath:'id'})}
    req.onsuccess=()=>{
      const bin=atob('${pdfBase64}');const bytes=new Uint8Array(bin.length)
      for(let i=0;i<bin.length;i++)bytes[i]=bin.charCodeAt(i)
      const blob=new Blob([bytes],{type:'application/pdf'})
      const db=req.result;const tx=db.transaction('documents','readwrite');const st=tx.objectStore('documents')
      st.put({id:'loop-thumb-scroll',name:'30页测试.pdf',extension:'pdf',size:blob.size,hash:'loop-thumb-'+Date.now(),
        importedAt:Date.now(),lastReadAt:null,progress:0,shelfIds:[],course:'测试',deletedAt:null,starredAt:null,pinnedAt:null,blob,cover:null})
      tx.oncomplete=()=>resolve(true);tx.onerror=()=>resolve(false)
    }
    req.onerror=()=>resolve(false)
  })`)
  await send('Page.navigate', { url: URL }); await sleep(3000)
  await ev(`(()=>{const b=[...document.querySelectorAll('.nav-item')].find(e=>(e.textContent||'').includes('资料库'));if(b)b.click()})()`)
  await sleep(800)
  await ev(`document.querySelector('.document-tile')?.click()`); await sleep(3000)

  // 诊断快照
  const snap = () => ev(`(()=>{const e=document.querySelector('.pdf-thumbnails');if(!e)return null;const s=getComputedStyle(e);return {clientHeight:e.clientHeight,scrollHeight:e.scrollHeight,scrollTop:e.scrollTop,overflowY:s.overflowY,display:s.display,height:s.height,thumbs:e.querySelectorAll('.pdf-thumb').length,lastThumb:e.querySelector('.pdf-thumb:last-child')?.textContent}})()`)
  console.log('诊断初始:', JSON.stringify(await snap()))
  await shot('initial')

  check('PDF 已打开', await ev(`!!document.querySelector('.pdf-reader')`), true)
  check('总页数为 30', await ev(`document.querySelector('.pdf-page-nav span')?.textContent||''`), s => String(s).includes('30'))
  const before = await snap()
  check('缩略图栏 overflow-y 为 auto/scroll', before.overflowY, v => v === 'auto' || v === 'scroll')
  check('缩略图内容超出可视高度（产生滚动条）', before.scrollHeight > before.clientHeight + 20, true)
  check('渲染了全部 30 页缩略图', before.thumbs, 30)
  await sleep(1200)
  const canvasState = await ev(`(()=>{const cs=[...document.querySelectorAll('.pdf-thumb canvas')];const e=document.querySelector('.pdf-thumbnails');const er=e.getBoundingClientRect();const visible=cs.filter(c=>{const r=c.getBoundingClientRect();return r.top<er.bottom&&r.bottom>er.top});return {total:cs.length,visible:visible.length,rendered:visible.filter(c=>c.width!==300).length}})()`)
  check('可视区缩略图 canvas 已真实渲染', canvasState, v => v && v.visible >= 3 && v.rendered === v.visible)

  // 鼠标滚轮（真实 CDP 输入）在缩略图栏中心向下滚
  const box = await ev(`(()=>{const r=document.querySelector('.pdf-thumbnails').getBoundingClientRect();return {x:Math.round(r.left+r.width/2),y:Math.round(r.top+r.height/2)}})()`)
  await send('Input.dispatchMouseEvent', { type: 'mouseWheel', x: box.x, y: box.y, deltaX: 0, deltaY: 700 })
  await sleep(600)
  const afterWheel = await snap()
  check('鼠标滚轮可滚动缩略图栏', afterWheel.scrollTop > before.scrollTop + 20, true)
  await shot('wheel')

  // 拖滚动条到底部：设置 scrollTop 再看最后一项可见
  await ev(`(()=>{const e=document.querySelector('.pdf-thumbnails');e.scrollTop=e.scrollHeight})()`)
  await sleep(500)
  const atBottom = await snap()
  check('可滚动到底部', atBottom.scrollTop > 0 && atBottom.scrollTop + atBottom.clientHeight >= atBottom.scrollHeight - 2, true)
  await shot('bottom')

  // 触控板式连续小步滚动
  await ev(`(()=>{const e=document.querySelector('.pdf-thumbnails');e.scrollTop=0})()`)
  await sleep(200)
  for (let i = 0; i < 6; i += 1) {
    await send('Input.dispatchMouseEvent', { type: 'mouseWheel', x: box.x, y: box.y, deltaX: 0, deltaY: 120 })
    await sleep(80)
  }
  await sleep(400)
  check('触控板连续滚动可累积', (await snap()).scrollTop > 200, true)

  // 当前页缩略图自动滚入可视区：跳到第 25 页后，active 项在可视区内
  await ev(`(()=>{const i=document.querySelector('.pdf-page-nav input');const s=Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set;s.call(i,'25');i.dispatchEvent(new Event('change',{bubbles:true}))})()`)
  await sleep(1800)
  const inView = await ev(`(()=>{const e=document.querySelector('.pdf-thumbnails');const a=e.querySelector('.pdf-thumb.active');if(!a)return null;const er=e.getBoundingClientRect(),ar=a.getBoundingClientRect();return {label:a.textContent,visible:ar.top>=er.top-2&&ar.bottom<=er.bottom+2}})()`)
  check('跳页后当前缩略图自动滚入可视区', inView, v => v && v.visible && v.label === '25')

  // 点击最后一页缩略图应跳到 30 页
  await ev(`(()=>{const items=document.querySelectorAll('.pdf-thumb');items[items.length-1]?.click()})()`)
  await sleep(1800)
  check('点击末页缩略图跳到第 30 页', await ev(`document.querySelector('.pdf-page-nav input')?.value`), '30')

  // 当前页变化后，缩略图栏仍渲染全部 30 页且不丢滚动能力
  const afterPage = await snap()
  check('翻页后仍渲染全部缩略图', afterPage.thumbs, 30)
  check('翻页后仍可滚动', afterPage.scrollHeight > afterPage.clientHeight + 20, true)

  check('无控制台错误', errors.length, 0)
  if (errors.length) console.log(errors.slice(0, 5))
  console.log(failures.length ? `FAILED: ${failures.join(', ')}` : 'ALL PASS')
  ws.close(); proc.kill('SIGKILL')
  process.exit(failures.length ? 1 : 0)
})().catch(e => { console.error(e); process.exit(1) })
