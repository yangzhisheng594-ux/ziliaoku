// Loop Coding 第2轮：深挖课程中心、长按菜单、弹窗关闭、极端视口
const { spawn } = require('child_process')
const fs = require('fs')
const CHROME = 'C:/Program Files/Google/Chrome/Application/chrome.exe'
const PORT = 9490
const URL = 'http://127.0.0.1:5213/'
const PROFILE = 'C:/Users/yzs/AppData/Local/Temp/ziliaoku-loop-r2'
const ROOT = 'D:/MovedFromC/Documents_ChatGPT/资料哭'
const sleep = ms => new Promise(r => setTimeout(r, ms))
const ROUND = 2

;(async () => {
  fs.rmSync(PROFILE, { recursive: true, force: true })
  const proc = spawn(CHROME, ['--headless=new','--disable-gpu','--no-sandbox','--no-proxy-server',
    `--remote-debugging-port=${PORT}`,`--user-data-dir=${PROFILE}`,'about:blank'],{stdio:'ignore'})
  await sleep(2500)
  const targets = await fetch(`http://127.0.0.1:${PORT}/json`).then(r=>r.json())
  const ws = new WebSocket(targets.find(t=>t.type==='page').webSocketDebuggerUrl)
  await new Promise(r=>{if(ws.readyState===1)r();else ws.addEventListener('open',r,{once:true})})
  let id=0;const pending=new Map();const errs=[]
  ws.addEventListener('message',ev=>{const m=JSON.parse(ev.data)
    if(m.id&&pending.has(m.id)){pending.get(m.id)(m.result);pending.delete(m.id)}
    if(m.method==='Runtime.consoleAPICalled'&&m.params.type==='error')errs.push(m.params.args.map(a=>a.value||a.description||'').join(' '))
    if(m.method==='Runtime.exceptionThrown')errs.push('EX: '+m.params.exceptionDetails.text)})
  const send=(method,params={})=>new Promise(res=>{const i=++id;pending.set(i,res);ws.send(JSON.stringify({id:i,method,params}))})
  const ev=async expr=>{const r=await send('Runtime.evaluate',{expression:expr,returnByValue:true,awaitPromise:true});return r.exceptionDetails?{error:r.exceptionDetails.text}:r.result?.value}
  const shot=async n=>{const s=await send('Page.captureScreenshot',{format:'png'});fs.writeFileSync(`${ROOT}/output/loop/r2-${n}.png`,Buffer.from(s.data,'base64'))}
  const issues=[],paths=[]
  const log=(sev,cat,p,d)=>{issues.push({severity:sev,category:cat,path:p,detail:d});console.log(`[${sev}] ${cat} @ ${p}: ${d}`)}
  const clickText=(t,sel='button,a,[role=button]')=>ev(`(()=>{const e=[...document.querySelectorAll('${sel}')].find(x=>(x.textContent||'').trim().includes(${JSON.stringify(t)}));if(!e)return false;e.click();return true})()`)

  const setup=async()=>{await send('Page.navigate',{url:URL});await sleep(3000)
    for(let i=0;i<20&&!(await ev(`!!document.querySelector('.sidebar')`));i++)await sleep(400)}

  await send('Page.enable');await send('Runtime.enable')

  // 1. 课程中心深挖（桌面 1440）
  await send('Emulation.setDeviceMetricsOverride',{width:1440,height:900,deviceScaleFactor:1,mobile:false})
  await setup()
  await ev(`document.querySelector('.settings-link')?.click();'ok'`);await sleep(300)
  const navOk=await clickText('课程中心','.nav-item')
  if(!navOk)log('error','导航','课程中心','第1轮新增的入口未找到')
  else{await sleep(1000);paths.push('课程中心/进入')
    const state=await ev(`JSON.stringify({title:document.querySelector('.breadcrumbs b')?.textContent,heading:document.querySelector('h2')?.textContent,buttons:document.querySelectorAll('button').length,text:(document.body.innerText||'').slice(0,300)})`)
    console.log('课程中心状态',state)
    await shot('courses')
    // 课程中心内可点击元素
    const btns=await ev(`JSON.stringify([...document.querySelectorAll('button')].map(b=>(b.textContent||'').trim()).filter(Boolean).slice(0,20))`)
    console.log('课程中心按钮',btns)
    // 尝试点「新建课程」
    if(await clickText('添加课程')){await sleep(500);const m=await ev(`!!document.querySelector('.modal')`)
      if(m){paths.push('课程中心/添加课程弹窗');await shot('course-modal')
        // Esc 关闭测试
        await send('Input.dispatchKeyEvent',{type:'keyDown',key:'Escape',code:'Escape',windowsVirtualKeyCode:27})
        await sleep(300)
        const closed=await ev(`!document.querySelector('.modal')`)
        if(!closed){log('warn','交互','课程中心/Esc关闭','Esc 未关闭弹窗');await ev(`document.querySelector('.modal .icon-button')?.click();'ok'`)}
        else paths.push('课程中心/Esc关闭')
      }else log('warn','功能','课程中心/添加课程','点击后弹窗未出现')
    }
  }

  // 2. 注入文档测长按菜单各项
  await ev(`new Promise(resolve=>{const req=indexedDB.open('ziliaoku-library',1)
    req.onupgradeneeded=e=>{const db=e.target.result;['documents','shelves','notes'].forEach(s=>{if(!db.objectStoreNames.contains(s))db.createObjectStore(s,{keyPath:'id'})})}
    req.onsuccess=()=>{const tx=req.result.transaction('documents','readwrite');const st=tx.objectStore('documents')
      st.put({id:'r2-doc',name:'R2测试.pdf',extension:'pdf',size:1024,hash:'r2hash'+Date.now(),importedAt:Date.now(),lastReadAt:null,progress:0,shelfIds:[],course:'动物学',deletedAt:null,starredAt:null,pinnedAt:null,blob:new Blob(['x'],{type:'application/pdf'}),cover:null})
      tx.oncomplete=()=>resolve(true);tx.onerror=()=>resolve(false)}}})`)
  await setup()
  await ev(`(()=>{const b=[...document.querySelectorAll('.nav-item')].find(e=>(e.textContent||'').trim()==='资料库');if(b)b.click()})()`);await sleep(700)
  const tileCount = await ev(`document.querySelectorAll('.document-tile').length`)
  console.log('注入后文档卡片数', tileCount)
  await ev(`(()=>{const t=document.querySelector('.document-tile');if(!t)return false;const r=t.getBoundingClientRect();t.dispatchEvent(new MouseEvent('contextmenu',{bubbles:true,clientX:r.left+40,clientY:r.top+40}));return true})()`)
  await sleep(500)
  const menuItems=await ev(`JSON.stringify([...document.querySelectorAll('.context-menu button')].map(b=>(b.textContent||'').trim()))`)
  console.log('右键菜单项',menuItems)
  if(!menuItems||menuItems==='[]')log('error','交互','文档/右键菜单','菜单未出现')
  else{paths.push('文档/右键菜单')
    for(const label of ['收藏','置顶']){
      await ev(`(()=>{const t=document.querySelector('.document-tile');if(!t)return;const r=t.getBoundingClientRect();t.dispatchEvent(new MouseEvent('contextmenu',{bubbles:true,clientX:r.left+40,clientY:r.top+40}))})()`);await sleep(400)
      const ok=await clickText(label,'.context-menu button')
      if(ok){await sleep(400);paths.push('右键菜单/'+label)}else log('warn','交互','右键菜单/'+label,'未找到')
    }
    // 删除确认
    await ev(`(()=>{const t=document.querySelector('.document-tile');if(!t)return;const r=t.getBoundingClientRect();t.dispatchEvent(new MouseEvent('contextmenu',{bubbles:true,clientX:r.left+40,clientY:r.top+40}))})()`);await sleep(400)
    const delOk=await clickText('删除','.context-menu button')
    if(delOk){await sleep(400);const confirm=await ev(`!!document.querySelector('.confirm-modal')`)
      if(confirm){paths.push('文档/删除确认');await shot('delete-confirm')
        // 点取消，确保不破坏数据
        await clickText('取消','.confirm-modal button');await sleep(300)
      }else log('warn','功能','文档/删除确认','确认弹窗未出现')
    }
  }

  // 3. 极端视口：窄桌面 1024x600
  await send('Emulation.setDeviceMetricsOverride',{width:1024,height:600,deviceScaleFactor:1,mobile:false})
  await setup();await sleep(500)
  const narrow=await ev(`JSON.stringify((()=>{const out=[],vw=innerWidth,vh=innerHeight
    document.querySelectorAll('button,input').forEach(el=>{const r=el.getBoundingClientRect(),st=getComputedStyle(el)
      if(st.display==='none'||r.width===0)return
      const t=(el.textContent||el.placeholder||'').trim().slice(0,16)
      if(r.right>vw+2||r.left<-2)out.push({t,r:Math.round(r.right),l:Math.round(r.left)})})
    return {count:out.length,sample:out.slice(0,6),vw,vh}})())`)
  console.log('窄桌面溢出',narrow)
  if(JSON.parse(narrow).count>0){log('warn','布局','窄桌面1024',JSON.parse(narrow).count+' 个元素横向溢出');await shot('narrow-1024')}

  // 4. 横屏移动 844x390
  await send('Emulation.setDeviceMetricsOverride',{width:844,height:390,deviceScaleFactor:1,mobile:true})
  await setup();await sleep(500)
  const land=await ev(`JSON.stringify((()=>{const out=[],vw=innerWidth,vh=innerHeight
    document.querySelectorAll('button,input').forEach(el=>{const r=el.getBoundingClientRect(),st=getComputedStyle(el)
      if(st.display==='none'||r.width===0)return
      const t=(el.textContent||el.placeholder||'').trim().slice(0,16)
      if(r.right>vw+2||r.left<-2||r.bottom>vh+100)out.push({t,r:Math.round(r.right),b:Math.round(r.bottom)})})
    return {count:out.length,sample:out.slice(0,6),vw,vh}})())`)
  console.log('横屏溢出',land)
  await shot('landscape')

  const realErrs=errs.filter(e=>!/favicon|DevTools|WebSocket|ERR_/i.test(e))
  realErrs.slice(0,8).forEach(e=>log('error','控制台','global',e.slice(0,180)))
  const bySev=issues.reduce((a,i)=>{a[i.severity]=(a[i.severity]||0)+1;return a},{})
  const report={round:ROUND,timestamp:new Date().toISOString(),paths,pathCount:paths.length,issues,issueCount:issues.length,bySeverity:bySev,consoleErrors:realErrs.length}
  fs.writeFileSync(`${ROOT}/output/loop/r2-deep-report.json`,JSON.stringify(report,null,2))
  console.log(`\n=== ROUND 2 === paths=${paths.length} issues=${issues.length} ${JSON.stringify(bySev)}`)
  ws.close();proc.kill('SIGKILL');process.exit(0)
})().catch(e=>{console.error('FATAL',e.message);process.exit(1)})
