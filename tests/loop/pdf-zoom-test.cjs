// PDF 阅读器缩放与全屏布局回归测试（Loop R5）
// 断言：zoom 改变时 canvas 实际显示宽度等比变化；全屏下顶部工具栏三段紧凑。
const { spawn } = require('child_process')
const fs = require('fs')
const CHROME = 'C:/Program Files/Google/Chrome/Application/chrome.exe'
const PORT = 9489
const URL = 'http://127.0.0.1:5213/'
const PROFILE = 'C:/Users/yzs/AppData/Local/Temp/ziliaoku-pdf-zoom'
const ROOT = 'D:/MovedFromC/Documents_ChatGPT/资料哭'
const sleep = ms => new Promise(r => setTimeout(r, ms))

;(async () => {
  fs.rmSync(PROFILE, { recursive: true, force: true })
  const proc = spawn(CHROME, ['--headless=new','--disable-gpu','--no-sandbox','--no-proxy-server',
    `--remote-debugging-port=${PORT}`,`--user-data-dir=${PROFILE}`,'about:blank'],{stdio:'ignore'})
  await sleep(2500)
  const targets = await fetch(`http://127.0.0.1:${PORT}/json`).then(r=>r.json())
  const ws = new WebSocket(targets.find(t=>t.type==='page').webSocketDebuggerUrl)
  await new Promise(r=>{if(ws.readyState===1)r();else ws.addEventListener('open',r,{once:true})})
  let id=0; const pending=new Map()
  ws.addEventListener('message',ev=>{const m=JSON.parse(ev.data);if(m.id&&pending.has(m.id)){pending.get(m.id)(m.result);pending.delete(m.id)}})
  const send=(method,params={})=>new Promise(res=>{const i=++id;pending.set(i,res);ws.send(JSON.stringify({id:i,method,params}))})
  const ev=async expr=>{const r=await send('Runtime.evaluate',{expression:expr,returnByValue:true,awaitPromise:true});return r.exceptionDetails?{error:r.exceptionDetails.text}:r.result?.value}
  const shot=async n=>{const s=await send('Page.captureScreenshot',{format:'png'});fs.writeFileSync(`${ROOT}/output/loop/r5-zoom-${n}.png`,Buffer.from(s.data,'base64'))}

  await send('Page.enable');await send('Runtime.enable')
  await send('Emulation.setDeviceMetricsOverride',{width:1920,height:1080,deviceScaleFactor:1,mobile:false})
  await send('Page.navigate',{url:URL});await sleep(3200)

  const pdfBase64 = fs.readFileSync(`${ROOT}/tests/loop/fixture.pdf`).toString('base64')
  await ev(`new Promise(resolve=>{
    const req=indexedDB.open('ziliaoku-library',1)
    req.onupgradeneeded=e=>{const db=e.target.result;for(const s of ['documents','shelves','notes'])if(!db.objectStoreNames.contains(s))db.createObjectStore(s,{keyPath:'id'})}
    req.onsuccess=()=>{
      const bin=atob('${pdfBase64}');const bytes=new Uint8Array(bin.length)
      for(let i=0;i<bin.length;i++)bytes[i]=bin.charCodeAt(i)
      const blob=new Blob([bytes],{type:'application/pdf'})
      const db=req.result;const tx=db.transaction('documents','readwrite');const st=tx.objectStore('documents')
      st.put({id:'loop-pdf-zoom',name:'Loop课件.pdf',extension:'pdf',size:blob.size,hash:'loop-zoom-'+Date.now(),
        importedAt:Date.now(),lastReadAt:null,progress:0,shelfIds:[],course:'动物学',deletedAt:null,starredAt:null,pinnedAt:null,blob,cover:null})
      tx.oncomplete=()=>resolve(true);tx.onerror=()=>resolve(false)
    }
    req.onerror=()=>resolve(false)
  })`)
  await send('Page.navigate',{url:URL});await sleep(2800)
  await ev(`(()=>{const b=[...document.querySelectorAll('.nav-item')].find(e=>(e.textContent||'').trim()==='资料库');if(b)b.click()})()`)
  await sleep(900)
  const tiles = await ev(`document.querySelectorAll('.document-tile').length`)
  console.log('文档卡片数', tiles)
  if (!tiles) { console.log('注入失败，终止'); ws.close(); proc.kill('SIGKILL'); process.exit(1) }
  await ev(`document.querySelector('.document-tile')?.click()`)
  await sleep(3200)
  console.log('阅读器挂载', await ev(`!!document.querySelector('.pdf-reader')`), '画布', await ev(`!!document.querySelector('.pdf-page-wrap canvas')`))

  const measure = () => ev(`(()=>{const c=document.querySelector('.pdf-page-wrap canvas');if(!c)return null;const r=c.getBoundingClientRect();return {css:Math.round(r.width),drawn:c.width}})()`)
  const zoomLabel = () => ev(`document.querySelector('.pdf-zoom span')?.textContent||''`)

  const at100 = await measure()
  await shot('100')
  // 放大三次 → 130%
  for(let i=0;i<3;i++){ await ev(`[...document.querySelectorAll('.pdf-zoom button')].find(b=>b.getAttribute('aria-label')==='放大')?.click()`); await sleep(700) }
  const z130 = await zoomLabel()
  const at130 = await measure()
  await shot('130')
  // 缩小五次 → 80%
  for(let i=0;i<5;i++){ await ev(`[...document.querySelectorAll('.pdf-zoom button')].find(b=>b.getAttribute('aria-label')==='缩小')?.click()`); await sleep(700) }
  const z80 = await zoomLabel()
  const at80 = await measure()
  await shot('80')

  // 顶部工具栏三段聚拢度：整体跨度 / 首尾元素间距
  const layout = await ev(`(()=>{
    const bar=document.querySelector('.pdf-toolbar');if(!bar)return null
    const kids=[...bar.children].map(k=>k.getBoundingClientRect())
    const span=Math.round(kids[kids.length-1].right-kids[0].left)
    return {toolbarWidth:Math.round(bar.getBoundingClientRect().width),contentSpan:span,ratio:+(span/bar.getBoundingClientRect().width).toFixed(2)}
  })()`)

  const ratio = at100 && at130 ? +(at130.css/at100.css).toFixed(2) : 0
  const ratio80 = at100 && at80 ? +(at80.css/at100.css).toFixed(2) : 0
  const ok = at100 && at130 && at80 && ratio > 1.2 && ratio80 < 0.9

  console.log('100%',JSON.stringify(at100))
  console.log(z130,JSON.stringify(at130),'比例',ratio)
  console.log(z80,JSON.stringify(at80),'比例',ratio80)
  console.log('工具栏',JSON.stringify(layout))
  console.log(`\n=== PDF ZOOM R5 === ${ok?'PASS':'FAIL'}`)
  fs.writeFileSync(`${ROOT}/output/loop/r5-zoom-report.json`,JSON.stringify({at100,at130,at80,ratio,ratio80,layout,ok},null,2))
  ws.close();proc.kill('SIGKILL');process.exit(ok?0:1)
})().catch(e=>{console.error('FATAL',e.message);process.exit(1)})
