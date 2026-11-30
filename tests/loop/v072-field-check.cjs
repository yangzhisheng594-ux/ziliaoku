// 0.7.2 现场验收：阅读器填满 + 课堂录音真实链路（用系统语音合成播放，让麦克风"听到"）
const fs = require('fs')
const { execFileSync } = require('child_process')
const PORT = 9223
const OUT = 'D:/MovedFromC/Documents_ChatGPT/资料哭/output/loop'
const sleep = ms => new Promise(r => setTimeout(r, ms))

;(async () => {
  const targets = await fetch(`http://127.0.0.1:${PORT}/json`).then(r => r.json())
  const page = targets.find(t => t.type === 'page')
  const ws = new WebSocket(page.webSocketDebuggerUrl)
  await new Promise(r => { if (ws.readyState === 1) r(); else ws.addEventListener('open', r, { once: true }) })
  let id = 0; const pending = new Map(); const errors = []
  ws.addEventListener('message', e => {
    const m = JSON.parse(e.data)
    if (m.id && pending.has(m.id)) { pending.get(m.id)(m.result); pending.delete(m.id) }
    if (m.method === 'Runtime.exceptionThrown') errors.push(m.params?.exceptionDetails?.text || 'exception')
    if (m.method === 'Log.entryAdded' && m.params?.entry?.level === 'error' && !m.params.entry.text.includes('ERR_CONNECTION_REFUSED')) errors.push(m.params.entry.text)
  })
  const send = (method, params = {}) => new Promise(res => { const i = ++id; pending.set(i, res); ws.send(JSON.stringify({ id: i, method, params })) })
  const ev = async expr => {
    const r = await send('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: true })
    return r.exceptionDetails ? ('ERR ' + JSON.stringify(r.exceptionDetails).slice(0, 160)) : r.result?.value
  }
  const shot = async n => { const s = await send('Page.captureScreenshot', { format: 'png' }); fs.writeFileSync(`${OUT}/${n}.png`, Buffer.from(s.data, 'base64')) }
  const nav = async label => ev(`(()=>{const b=[...document.querySelectorAll('.nav-item')].find(x=>x.textContent.includes('${label}'));if(!b)return 'none';b.click();return 'ok'})()`)
  await send('Page.enable'); await send('Runtime.enable'); await send('Log.enable')
  await sleep(600)

  // ---------- 1. 阅读器 ----------
  await nav('资料库')
  await sleep(1200)
  console.log('打开文档:', await ev(`(()=>{const b=document.querySelector('.document-tile');if(!b)return 'none';b.click();return b.textContent.trim().slice(0,26)})()`))
  await sleep(5000)
  const measure = `(()=>{
    const stage=document.querySelector('.pdf-stage'), canvas=document.querySelector('.pdf-page-wrap canvas');
    if(!stage||!canvas) return JSON.stringify({ready:false});
    const sr=stage.getBoundingClientRect(),cr=canvas.getBoundingClientRect();
    const probe=document.createElement('canvas'); const w=200,h=Math.max(1,Math.round(canvas.height/canvas.width*w));
    probe.width=w;probe.height=h; const ctx=probe.getContext('2d'); ctx.drawImage(canvas,0,0,w,h);
    const d=ctx.getImageData(0,0,w,h).data; let minX=w,minY=h,maxX=0,maxY=0,found=false;
    for(let y=0;y<h;y++){for(let x=0;x<w;x++){const i=(y*w+x)*4;if(d[i]<235||d[i+1]<235||d[i+2]<235){found=true;if(x<minX)minX=x;if(x>maxX)maxX=x;if(y<minY)minY=y;if(y>maxY)maxY=y;}}}
    const bw=found?maxX-minX+1:0,bh=found?maxY-minY+1:0; const cw=cr.width*bw/w,ch=cr.height*bh/h;
    return JSON.stringify({ready:true,coverW:+(cw/sr.width).toFixed(3),coverH:+(ch/sr.height).toFixed(3),
      zoom:document.querySelector('.pdf-zoom span')?.textContent||'', stageOverflow:getComputedStyle(stage).overflow,
      scale:+(cr.width/ (cr.width)).toFixed(2), canvas:{w:Math.round(cr.width),h:Math.round(cr.height)}})
  })()`
  console.log('阅读器（填满）:', await ev(measure))
  await shot('v072-reader-fill2')

  // ---------- 2. 课堂录音 ----------
  await nav('课堂录音')
  await sleep(1200)
  console.log('点击开始录音:', await ev(`(()=>{const b=document.querySelector('.recorder-main');if(!b)return 'none';b.click();return 'clicked'})()`))
  await sleep(2500)
  console.log('录音状态:', await ev(`document.querySelector('.recorder-status b')?.textContent||''`))
  console.log('错误提示:', await ev(`document.querySelector('[role=alert]')?.textContent||''`))

  // 用系统语音合成播放 9 秒中文，让麦克风采集
  const ps = `Add-Type -AssemblyName System.Media; (New-Object System.Media.SoundPlayer 'D:\\资料哭-备份\\tts-test.wav').PlaySync()`
  try { execFileSync('C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe', ['-NoProfile', '-Command', ps], { timeout: 60000 }) } catch (e) { console.log('播放失败', e.message) }
  await sleep(4000)
  const transcript = await ev(`JSON.stringify({lines:[...document.querySelectorAll('.transcript-line:not(.is-partial) span:last-child')].map(e=>e.textContent), partial:document.querySelector('.transcript-line.is-partial span:last-child')?.textContent||'', count:document.querySelector('.transcript-panel small')?.textContent||''})`)
  console.log('转写结果:', transcript)
  await shot('v072-recorder')

  await ev(`(()=>{const b=[...document.querySelectorAll('.recorder-actions button')].find(x=>x.textContent.includes('结束'));if(b)b.click()})()`)
  await sleep(2500)
  console.log(errors.length ? ('控制台错误: ' + JSON.stringify(errors.slice(0, 4))) : '控制台 0 错误')
  ws.close()
})().catch(e => { console.error('失败', e); process.exit(1) })
