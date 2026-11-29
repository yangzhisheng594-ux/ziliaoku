// Loop R6：PDF 专注阅读布局回归测试
// 断言：默认收起左右旁支面板；100% 适应窗口且整页可见；缩放等比；窗口变化自动重算；侧栏可切换。
const { spawn } = require('child_process')
const fs = require('fs')
const CHROME = 'C:/Program Files/Google/Chrome/Application/chrome.exe'
const PORT = 9491
const URL = 'http://127.0.0.1:5213/'
const PROFILE = 'C:/Users/yzs/AppData/Local/Temp/ziliaoku-pdf-fit'
const ROOT = 'D:/MovedFromC/Documents_ChatGPT/资料哭'
const sleep = ms => new Promise(r => setTimeout(r, ms))

;(async () => {
  fs.rmSync(PROFILE, { recursive: true, force: true })
  fs.mkdirSync(`${ROOT}/output/loop`, { recursive: true })
  const proc = spawn(CHROME, ['--headless=new','--disable-gpu','--no-sandbox','--no-proxy-server',
    `--remote-debugging-port=${PORT}`,`--user-data-dir=${PROFILE}`,'about:blank'],{stdio:'ignore'})
  await sleep(2500)
  const targets = await fetch(`http://127.0.0.1:${PORT}/json`).then(r=>r.json())
  const ws = new WebSocket(targets.find(t=>t.type==='page').webSocketDebuggerUrl)
  await new Promise(r=>{if(ws.readyState===1)r();else ws.addEventListener('open',r,{once:true})})
  let id=0; const pending=new Map(); const errors=[]
  ws.addEventListener('message',ev=>{
    const m=JSON.parse(ev.data)
    if(m.id&&pending.has(m.id)){pending.get(m.id)(m.result);pending.delete(m.id)}
    if(m.method==='Runtime.exceptionThrown')errors.push(m.params?.exceptionDetails?.text||'exception')
    if(m.method==='Log.entryAdded'&&m.params?.entry?.level==='error')errors.push(m.params.entry.text)
  })
  const send=(method,params={})=>new Promise(res=>{const i=++id;pending.set(i,res);ws.send(JSON.stringify({id:i,method,params}))})
  const ev=async expr=>{const r=await send('Runtime.evaluate',{expression:expr,returnByValue:true,awaitPromise:true});return r.exceptionDetails?{error:r.exceptionDetails.text}:r.result?.value}
  const shot=async n=>{const s=await send('Page.captureScreenshot',{format:'png'});fs.writeFileSync(`${ROOT}/output/loop/r6-${n}.png`,Buffer.from(s.data,'base64'))}

  await send('Page.enable'); await send('Runtime.enable'); await send('Log.enable')
  await send('Emulation.setDeviceMetricsOverride',{width:1920,height:1080,deviceScaleFactor:1,mobile:false})
  await send('Page.navigate',{url:URL}); await sleep(3200)

  const pdfBase64 = fs.readFileSync(`${ROOT}/tests/loop/fixture-landscape.pdf`).toString('base64')
  await ev(`new Promise(resolve=>{
    const req=indexedDB.open('ziliaoku-library',1)
    req.onupgradeneeded=e=>{const db=e.target.result;for(const s of ['documents','shelves','notes'])if(!db.objectStoreNames.contains(s))db.createObjectStore(s,{keyPath:'id'})}
    req.onsuccess=()=>{
      const bin=atob('${pdfBase64}');const bytes=new Uint8Array(bin.length)
      for(let i=0;i<bin.length;i++)bytes[i]=bin.charCodeAt(i)
      const blob=new Blob([bytes],{type:'application/pdf'})
      const db=req.result;const tx=db.transaction('documents','readwrite');const st=tx.objectStore('documents')
      st.put({id:'loop-pdf-fit',name:'水域生态学-课件.pdf',extension:'pdf',size:blob.size,hash:'loop-fit-'+Date.now(),
        importedAt:Date.now(),lastReadAt:null,progress:0,shelfIds:[],course:'水域生态学',deletedAt:null,starredAt:null,pinnedAt:null,blob,cover:null})
      tx.oncomplete=()=>resolve(true);tx.onerror=()=>resolve(false)
    }
    req.onerror=()=>resolve(false)
  })`)
  await send('Page.navigate',{url:URL}); await sleep(2800)
  await ev(`(()=>{const b=[...document.querySelectorAll('.nav-item')].find(e=>(e.textContent||'').trim()==='资料库');if(b)b.click()})()`)
  await sleep(900)
  const tiles = await ev(`document.querySelectorAll('.document-tile').length`)
  console.log('文档卡片数', tiles)
  if (!tiles) { console.log('注入失败，终止'); ws.close(); proc.kill('SIGKILL'); process.exit(1) }
  await ev(`document.querySelector('.document-tile')?.click()`)
  await sleep(3500)

  const measure = () => ev(`(()=>{
    const c=document.querySelector('.pdf-page-wrap canvas');
    const s=document.querySelector('.pdf-stage');
    if(!c||!s)return null;
    const r=c.getBoundingClientRect(), cs=getComputedStyle(s)
    const insp=document.querySelector('.reader-inspector')
    const rail=document.querySelector('.reader-rail')
    const th=document.querySelector('.pdf-thumbnails')
    return {
      cssW:Math.round(r.width), cssH:Math.round(r.height),
      stageW:s.clientWidth, stageH:s.clientHeight,
      availW:Math.round(s.clientWidth-parseFloat(cs.paddingLeft)-parseFloat(cs.paddingRight)),
      availH:Math.round(s.clientHeight-parseFloat(cs.paddingTop)-parseFloat(cs.paddingBottom)),
      scrollH:s.scrollHeight, clientH:s.clientHeight, scrollW:s.scrollWidth, clientW:s.clientWidth,
      inspector:insp?getComputedStyle(insp).display:'missing',
      rail:rail?getComputedStyle(rail).display:'missing',
      thumbs:th?getComputedStyle(th).display:'missing',
      zoom:document.querySelector('.pdf-zoom span')?.textContent||''
    }
  })()`)

  const fit = await measure()
  console.log('默认（适应窗口）', JSON.stringify(fit))
  await shot('1920-fit')

  // 放大三次 → 130%
  for(let i=0;i<3;i++){ await ev(`[...document.querySelectorAll('.pdf-zoom button')].find(b=>b.getAttribute('aria-label')==='放大')?.click()`); await sleep(650) }
  const z130 = await measure()
  await shot('1920-130')
  console.log('130%', JSON.stringify(z130))

  // 适应窗口按钮 → 回到 100%
  await ev(`[...document.querySelectorAll('.pdf-zoom button')].find(b=>b.getAttribute('aria-label')==='适应窗口')?.click()`)
  await sleep(800)
  const back = await measure()

  // 窗口缩到 1366×768 → ResizeObserver 自动重算
  await send('Emulation.setDeviceMetricsOverride',{width:1366,height:768,deviceScaleFactor:1,mobile:false})
  await sleep(1200)
  const small = await measure()
  await shot('1366-fit')
  console.log('1366', JSON.stringify(small))

  // 恢复 1920 并展开右侧笔记栏 → 舞台变窄，页面应重新适应
  await send('Emulation.setDeviceMetricsOverride',{width:1920,height:1080,deviceScaleFactor:1,mobile:false})
  await sleep(900)
  await ev(`document.querySelector('.inspector-toggle')?.click()`)
  await sleep(1000)
  const withInspector = await measure()
  await shot('1920-inspector')
  console.log('展开笔记栏', JSON.stringify(withInspector))
  await ev(`document.querySelector('.inspector-toggle')?.click()`)
  await sleep(700)

  // 展开缩略图
  await ev(`document.querySelector('.pdf-thumbs-toggle')?.click()`)
  await sleep(900)
  const withThumbs = await measure()
  await shot('1920-thumbs')
  console.log('展开缩略图', JSON.stringify(withThumbs))

  const checks = {
    '默认收起笔记栏': fit && fit.inspector === 'none',
    '默认收起图标栏': fit && fit.rail === 'none',
    '默认收起缩略图': fit && fit.thumbs === 'none',
    '页面占满可用宽度(>0.8)': fit && fit.cssW / fit.availW > 0.8,
    '整页可见不需滚动': fit && fit.cssH <= fit.availH + 3 && fit.scrollH <= fit.clientH && fit.scrollW <= fit.clientW,
    '放大130%等比': fit && z130 && Math.abs(z130.cssW / fit.cssW - 1.3) < 0.04,
    '适应窗口可复位': back && Math.abs(back.cssW - fit.cssW) < 3,
    '窗口变小自动重算': small && fit && small.cssW < fit.cssW * 0.85,
    '展开笔记栏可切换': withInspector && withInspector.inspector === 'block',
    '展开笔记栏后重新适应': withInspector && fit && withInspector.cssW < fit.cssW,
    '展开缩略图可切换': withThumbs && withThumbs.thumbs !== 'none',
    '无控制台错误': errors.length === 0,
  }
  let ok = true
  for (const [k,v] of Object.entries(checks)) { console.log(`${v?'PASS':'FAIL'}  ${k}`); if(!v) ok=false }
  if (errors.length) console.log('错误', errors.slice(0,5))
  console.log(`\n=== PDF FIT R6 === ${ok?'PASS':'FAIL'}`)
  fs.writeFileSync(`${ROOT}/output/loop/r6-fit-report.json`,JSON.stringify({fit,z130,back,small,withInspector,withThumbs,checks,errors,ok},null,2))
  ws.close();proc.kill('SIGKILL');process.exit(ok?0:1)
})().catch(e=>{console.error('FATAL',e.message);process.exit(1)})
