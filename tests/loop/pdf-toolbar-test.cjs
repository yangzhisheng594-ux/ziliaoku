// PDF 阅读器底部双工具栏回归测试（Loop R3）
// 检查批注工具栏与翻页工具栏在桌面/移动端均不重叠。
const { spawn } = require('child_process')
const fs = require('fs')
const CHROME = 'C:/Program Files/Google/Chrome/Application/chrome.exe'
const PORT = 9487
const URL = 'http://127.0.0.1:5213/'
const PROFILE = 'C:/Users/yzs/AppData/Local/Temp/ziliaoku-pdf-toolbar'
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
  const shot=async n=>{const s=await send('Page.captureScreenshot',{format:'png'});fs.writeFileSync(`${ROOT}/output/loop/r3-pdf-${n}.png`,Buffer.from(s.data,'base64'))}

  await send('Page.enable');await send('Runtime.enable')
  const pdfBase64 = fs.readFileSync(`${ROOT}/tests/loop/fixture.pdf`).toString('base64')

  const results=[]
  async function run(label,width,height,mobile){
    await send('Emulation.setDeviceMetricsOverride',{width,height,deviceScaleFactor:1,mobile})
    await send('Page.navigate',{url:URL});await sleep(3200)
    // 注入 PDF 文档
    const inject=await ev(`new Promise(resolve=>{
      const req=indexedDB.open('ziliaoku-library',1)
      req.onupgradeneeded=e=>{const db=e.target.result;for(const s of ['documents','shelves','notes'])if(!db.objectStoreNames.contains(s))db.createObjectStore(s,{keyPath:'id'})}
      req.onsuccess=()=>{
        const bin=atob('${pdfBase64}');const bytes=new Uint8Array(bin.length)
        for(let i=0;i<bin.length;i++)bytes[i]=bin.charCodeAt(i)
        const blob=new Blob([bytes],{type:'application/pdf'})
        const db=req.result;const tx=db.transaction('documents','readwrite');const st=tx.objectStore('documents')
        st.put({id:'loop-pdf-doc',name:'Loop课件.pdf',extension:'pdf',size:blob.size,hash:'loop-pdf-'+Date.now(),
          importedAt:Date.now(),lastReadAt:null,progress:0,shelfIds:[],course:'动物学',deletedAt:null,starredAt:null,pinnedAt:null,blob,cover:null})
        tx.oncomplete=()=>resolve({ok:true});tx.onerror=()=>resolve({ok:false})
      }
      req.onerror=()=>resolve({ok:false})
    })`)
    if(!inject?.ok) return results.push({label,error:'注入失败'})
    await send('Page.navigate',{url:URL});await sleep(2800)
    // 资料库 → 点第一张卡片（移动端需先开抽屉）
    if(mobile) await ev(`document.querySelector('.mobile-menu')?.click()`)
    await sleep(500)
    await ev(`(()=>{const b=[...document.querySelectorAll('.nav-item')].find(e=>(e.textContent||'').trim()==='资料库');if(b)b.click()})()`)
    await sleep(900)
    if(mobile) await ev(`document.querySelector('.scrim')?.click()`)
    await sleep(400)
    await ev(`document.querySelector('.document-tile')?.click()`)
    await sleep(3000)
    const state=await ev(`(()=>{
      const bar=document.querySelector('.pdf-bottom-controls')
      const legacy=document.querySelector('.pdf-annotation-toolbar')
      if(!bar)return {error:'工具栏未出现',bar:false}
      const r=bar.getBoundingClientRect()
      const cs=getComputedStyle(bar)
      const groups={tools:!!bar.querySelector('.pdf-tools'),colors:!!bar.querySelector('.pdf-colors'),pager:!!bar.querySelector('.pdf-pager')}
      return {bar:{top:Math.round(r.top),bottom:Math.round(r.bottom),left:Math.round(r.left),right:Math.round(r.right),height:Math.round(r.height)},
              single:!legacy, groups, shadow:cs.boxShadow,
              overflow: r.left < -1 || r.right > innerWidth + 1,
              overlap: !!legacy || !groups.tools || !groups.colors || !groups.pager}
    })()`)
    await shot(label.replace(/\W/g,'-'))
    results.push({label,...state})
    console.log(label,JSON.stringify(state))
    await ev(`document.querySelector('.reader-topbar button')?.click()`);await sleep(600)
  }

  await run('桌面 1440x900',1440,900,false)
  await run('窄桌面 1024x600',1024,600,false)
  await run('移动 390x844',390,844,true)

  const failed=results.filter(r=>r.error||r.overlap||r.overflow)
  console.log(`\n=== PDF TOOLBAR R3 === cases=${results.length} failed=${failed.length}`)
  fs.writeFileSync(`${ROOT}/output/loop/r3-pdf-toolbar-report.json`,JSON.stringify(results,null,2))
  ws.close();proc.kill('SIGKILL');process.exit(failed.length?1:0)
})().catch(e=>{console.error('FATAL',e.message);process.exit(1)})
