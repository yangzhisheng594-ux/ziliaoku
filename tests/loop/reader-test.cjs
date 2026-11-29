// 注入测试文档到 IndexedDB，遍历阅读器交互路径
const { spawn } = require('child_process')
const fs = require('fs')
const CHROME = 'C:/Program Files/Google/Chrome/Application/chrome.exe'
const PORT = 9485
const URL = 'http://127.0.0.1:5213/'
const PROFILE = 'C:/Users/yzs/AppData/Local/Temp/ziliaoku-loop-reader'
const ROOT = 'D:/MovedFromC/Documents_ChatGPT/资料哭'
const sleep = ms => new Promise(r => setTimeout(r, ms))
const ROUND = process.argv[2] || '1'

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
  const shot=async n=>{const s=await send('Page.captureScreenshot',{format:'png'});fs.writeFileSync(`${ROOT}/output/loop/r${ROUND}-reader-${n}.png`,Buffer.from(s.data,'base64'))}

  const issues=[]; const paths=[]
  const log=(sev,cat,detail)=>{issues.push({severity:sev,category:cat,detail,round:ROUND});console.log(`[${sev}] ${cat}: ${detail}`)}

  await send('Page.enable');await send('Runtime.enable')
  await send('Emulation.setDeviceMetricsOverride',{width:1440,height:900,deviceScaleFactor:1,mobile:false})
  await send('Page.navigate',{url:URL});await sleep(3500)

  // 注入测试文档（IndexedDB documents store）
  const inject = await ev(`new Promise(resolve=>{
    const req=indexedDB.open('ziliaoku-library',1)
    req.onupgradeneeded=e=>{const db=e.target.result;if(!db.objectStoreNames.contains('documents'))db.createObjectStore('documents',{keyPath:'id'})}
    req.onsuccess=()=>{
      const db=req.result
      const tx=db.transaction('documents','readwrite')
      const store=tx.objectStore('documents')
      const blob=new Blob(['这是一份 Loop Coding 测试文档。\\n第一章 水域生态学\\n水体物理化学环境。'],{type:'text/plain'})
      store.put({id:'loop-test-doc',name:'Loop测试文档.txt',extension:'txt',size:blob.size,hash:'loop-hash-'+Date.now(),
        importedAt:Date.now(),lastReadAt:null,progress:0,shelfIds:[],course:'动物学',deletedAt:null,starredAt:null,pinnedAt:null,blob,cover:null})
      tx.oncomplete=()=>resolve({ok:true});tx.onerror=()=>resolve({ok:false,error:'tx failed'})
    }
    req.onerror=()=>resolve({ok:false,error:req.error?.message})
  })`)
  console.log('注入文档',JSON.stringify(inject))
  if(!inject?.ok){log('error','注入',JSON.stringify(inject));process.exit(0)}

  await send('Page.navigate',{url:URL});await sleep(3000)
  // 切到资料库页
  await ev(`(()=>{const b=[...document.querySelectorAll('.nav-item')].find(e=>(e.textContent||'').trim()==='资料库');if(b)b.click()})()`)
  await sleep(800)
  const tileCount=await ev(`document.querySelectorAll('.document-tile').length`)
  console.log('文档卡片数',tileCount)
  if(!tileCount){log('error','文档','注入后仍无卡片');process.exit(0)}
  paths.push('资料库/文档卡片')

  // 点击卡片打开阅读器
  await ev(`document.querySelector('.document-tile')?.click()`)
  await sleep(1500)
  const reader=await ev(`!!document.querySelector('.reader-shell')`)
  if(!reader){log('error','阅读器','点击卡片后未打开');process.exit(0)}
  paths.push('阅读器/打开')
  await shot('open')

  // 阅读器交互
  const checks=[
    ['标记读完',()=>ev(`(()=>{const b=[...document.querySelectorAll('button')].find(e=>(e.textContent||'').includes('标记读完'));if(!b)return false;b.click();return true})()`)],
    ['目录tab',()=>ev(`(()=>{const b=[...document.querySelectorAll('button')].find(e=>(e.textContent||'').trim()==='目录');if(!b)return false;b.click();return true})()`)],
    ['全部笔记tab',()=>ev(`(()=>{const b=[...document.querySelectorAll('button')].find(e=>(e.textContent||'').trim()==='全部笔记');if(!b)return false;b.click();return true})()`)],
    ['收起侧栏',()=>ev(`(()=>{const b=document.querySelector('.reader-panel-collapse');if(!b)return false;b.click();return true})()`)],
    ['写笔记',async()=>{const ok=await ev(`(()=>{const b=[...document.querySelectorAll('button')].find(e=>(e.textContent||'').includes('写笔记'));if(!b)return false;b.click();return true})()`);if(ok){await sleep(400);await ev(`document.querySelector('.modal .icon-button')?.click();'ok'`);await sleep(300)}return ok}],
  ]
  for(const [label,fn] of checks){
    const ok=await fn();await sleep(500)
    if(ok){paths.push('阅读器/'+label);console.log('  OK',label)}
    else log('warn','阅读器交互',label+' 未找到')
  }
  await shot('interactions')
  // 笔记弹窗（写笔记后应弹出 modal）
  const modal=await ev(`!!document.querySelector('.modal')`)
  console.log('笔记弹窗',modal)
  if(modal){paths.push('阅读器/笔记弹窗');await shot('note-modal');await ev(`document.querySelector('.modal .icon-button')?.click();'ok'`);await sleep(300)}

  // 返回
  await ev(`document.querySelector('.reader-topbar button')?.click()`)
  await sleep(800)
  const backOk=await ev(`!document.querySelector('.reader-shell')`)
  if(!backOk)log('error','阅读器','返回按钮无效')
  else paths.push('阅读器/返回')

  // 星标 + 长按菜单
  await ev(`document.querySelector('.document-star')?.click()`)
  await sleep(500)
  const starred=await ev(`!!document.querySelector('.document-star.is-starred')`)
  if(starred)paths.push('文档/星标');else log('error','文档','星标点击未生效')
  await ev(`(()=>{const t=document.querySelector('.document-tile');if(!t)return false;const r=t.getBoundingClientRect();t.dispatchEvent(new MouseEvent('contextmenu',{bubbles:true,clientX:r.left+50,clientY:r.top+50}));return true})()`)
  await sleep(500)
  const ctxMenu=await ev(`!!document.querySelector('.context-menu')`)
  if(ctxMenu){paths.push('文档/右键菜单');await shot('context-menu')}
  else log('error','文档','右键菜单未出现')

  const report={round:ROUND,scenario:'reader',timestamp:new Date().toISOString(),paths,issues,pathCount:paths.length,issueCount:issues.length}
  fs.writeFileSync(`${ROOT}/output/loop/r${ROUND}-reader-report.json`,JSON.stringify(report,null,2))
  console.log(`\n=== READER ROUND ${ROUND} === paths=${paths.length} issues=${issues.length}`)
  ws.close();proc.kill('SIGKILL');process.exit(0)
})().catch(e=>{console.error('FATAL',e.message);process.exit(1)})
