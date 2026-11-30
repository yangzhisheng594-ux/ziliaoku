// 0.7.2 验收 v2：进资料库 → 打开 PDF → 量内容覆盖度 → 切整页对比
const fs = require('fs')
const PORT = 9223
const OUT = 'D:/MovedFromC/Documents_ChatGPT/资料哭/output/loop'
const sleep = ms => new Promise(r => setTimeout(r, ms))

;(async () => {
  const targets = await fetch(`http://127.0.0.1:${PORT}/json`).then(r => r.json())
  const page = targets.find(t => t.type === 'page')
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
    return r.exceptionDetails ? { error: r.exceptionDetails.text } : r.result?.value
  }
  const shot = async name => {
    const s = await send('Page.captureScreenshot', { format: 'png' })
    fs.writeFileSync(`${OUT}/${name}.png`, Buffer.from(s.data, 'base64'))
  }
  await send('Page.enable'); await send('Runtime.enable'); await send('Log.enable')
  await sleep(600)

  const nav = await ev(`(()=>{const b=[...document.querySelectorAll('.nav-item')].find(x=>x.textContent.includes('资料库'));if(!b)return 'no-nav';b.click();return b.textContent.trim()})()`)
  console.log('点击导航:', nav)
  await sleep(1500)
  const tiles = await ev(`(()=>{
    const nodes=[...document.querySelectorAll('.page-content *')].filter(e=>/pdf/i.test(e.textContent||'') && e.children.length===0);
    const host=nodes.map(n=>n.closest('button, article, [role=button]')).filter(Boolean);
    return JSON.stringify({leaf:nodes.length, hosts:hosts.length, sample:hosts.slice(0,3).map(h=>h.textContent.trim().slice(0,40))});
  })()`)
  console.log('文档条目:', tiles)

  const opened = await ev(`(()=>{
    const nodes=[...document.querySelectorAll('.page-content *')].filter(e=>/pdf/i.test(e.textContent||'') && e.children.length===0);
    const host=nodes.map(n=>n.closest('button, article, [role=button]')).filter(Boolean)[0];
    if(!host) return 'none';
    host.click();
    return host.textContent.trim().slice(0,40);
  })()`)
  console.log('打开:', opened)
  await sleep(5000)

  const measure = `(()=>{
    const stage=document.querySelector('.pdf-stage');
    const canvas=document.querySelector('.pdf-page-wrap canvas');
    if(!stage||!canvas) return JSON.stringify({ready:false, hasStage:!!stage});
    const sr=stage.getBoundingClientRect(), cr=canvas.getBoundingClientRect();
    const probe=document.createElement('canvas');
    const w=200, h=Math.max(1,Math.round(canvas.height/canvas.width*w));
    probe.width=w; probe.height=h;
    const ctx=probe.getContext('2d'); ctx.drawImage(canvas,0,0,w,h);
    const d=ctx.getImageData(0,0,w,h).data;
    let minX=w,minY=h,maxX=0,maxY=0,found=false;
    for(let y=0;y<h;y++){for(let x=0;x<w;x++){const i=(y*w+x)*4;if(d[i]<235||d[i+1]<235||d[i+2]<235){found=true;if(x<minX)minX=x;if(x>maxX)maxX=x;if(y<minY)minY=y;if(y>maxY)maxY=y;}}}
    const bw=found?(maxX-minX+1):0, bh=found?(maxY-minY+1):0;
    const contentPxW=cr.width*bw/w, contentPxH=cr.height*bh/h;
    return JSON.stringify({
      ready:true,
      stage:{w:Math.round(sr.width),h:Math.round(sr.height)},
      canvas:{w:Math.round(cr.width),h:Math.round(cr.height)},
      content:{w:Math.round(contentPxW),h:Math.round(contentPxH)},
      coverW:+(contentPxW/sr.width).toFixed(3),
      coverH:+(contentPxH/sr.height).toFixed(3),
      zoomLabel:document.querySelector('.pdf-zoom span')?.textContent||''
    });
  })()`
  const fill = await ev(measure)
  console.log('填满模式:', fill)
  await shot('v072-reader-fill')

  await ev(`(()=>{const b=[...document.querySelectorAll('.pdf-toolbar button')].find(x=>x.getAttribute('aria-label')==='内容填满');if(b)b.click();})()`)
  await sleep(2500)
  const whole = await ev(measure)
  console.log('整页模式:', whole)
  await shot('v072-reader-whole')

  await ev(`(()=>{const b=[...document.querySelectorAll('.pdf-toolbar button')].find(x=>x.getAttribute('aria-label')==='内容填满');if(b)b.click();})()`)
  await sleep(1500)

  console.log(errors.length ? `控制台错误 ${errors.length}: ${JSON.stringify(errors.slice(0,4))}` : '控制台 0 错误')
  ws.close()
})().catch(e => { console.error('失败', e); process.exit(1) })
