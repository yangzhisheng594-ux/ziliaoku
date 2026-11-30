// 语音引擎回归：本地 sidecar 三引擎就绪 + 录音页 UI（说话人/转写/OCR/重点）
const { spawn } = require('child_process')
const fs = require('fs')
const CHROME = 'C:/Program Files/Google/Chrome/Application/chrome.exe'
const PORT = 9494
const URL = 'http://localhost:5213/'
const PROFILE = 'C:/Users/yzs/AppData/Local/Temp/ziliaoku-asr-test'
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
    fs.writeFileSync(`${ROOT}/output/loop/r9-${name}.png`, Buffer.from(s.data, 'base64'))
  }
  const failures = []
  const check = (label, actual, expected) => {
    const ok = typeof expected === 'function' ? expected(actual) : actual === expected
    console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}: ${JSON.stringify(actual)}`)
    if (!ok) failures.push(label)
  }

  await send('Page.enable'); await send('Runtime.enable'); await send('Log.enable')
  await send('Emulation.setDeviceMetricsOverride', { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false })
  await send('Page.navigate', { url: URL }); await sleep(3000)
  await ev(`document.querySelector('.update-modal .button-primary')?.click()`); await sleep(300)

  check('录音页默认显示', await ev(`!!document.querySelector('.recorder-page')`), true)
  check('三个说话人位', await ev(`document.querySelectorAll('.speaker-item').length`), 3)
  check('默认名称正确', await ev(`[...document.querySelectorAll('.speaker-name')].map(e=>e.textContent)`), v => JSON.stringify(v).includes('说话人一') && JSON.stringify(v).includes('说话人二') && JSON.stringify(v).includes('说话人三'))
  check('实时转写区存在', await ev(`!!document.querySelector('.transcript-list')`), true)
  check('OCR 入口存在', await ev(`!!document.querySelector('.ocr-panel')`), true)
  check('引擎状态显示就绪', await ev(`document.querySelector('.recorder-privacy')?.textContent||''`), s => String(s).includes('就绪'))
  await shot('initial')

  // 点击说话人名进入编辑，改为「老师」
  await ev(`document.querySelector('.speaker-name')?.click()`); await sleep(300)
  check('重命名输入框出现', await ev(`!!document.querySelector('.speaker-edit input')`), true)
  await ev(`(()=>{const i=document.querySelector('.speaker-edit input');const s=Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set;s.call(i,'老师');i.dispatchEvent(new Event('input',{bubbles:true}))})()`)
  await sleep(200)
  await ev(`document.querySelector('.speaker-edit button[aria-label="保存名称"]')?.click()`); await sleep(400)
  check('重命名生效并持久化', await ev(`document.querySelector('.speaker-name')?.textContent||''`), s => String(s).includes('老师'))
  check('localStorage 保存名称', await ev(`localStorage.getItem('ziliaoku-speaker-names')||''`), s => String(s).includes('老师'))
  await shot('renamed')

  // 直接验证 sidecar 引擎（浏览器 fetch 受同源策略影响，用 Node fetch）
  const health = await fetch('http://127.0.0.1:39743/health').then(r => r.json())
  check('本地 ASR 引擎就绪', health.asr, true)
  check('本地说话人引擎就绪', health.speaker, true)
  check('本地 OCR 引擎就绪', health.ocr, true)

  check('无控制台错误', errors.length, 0)
  if (errors.length) console.log(errors.slice(0, 4))
  console.log(failures.length ? `FAILED: ${failures.join(', ')}` : 'ALL PASS')
  ws.close(); proc.kill('SIGKILL')
  process.exit(failures.length ? 1 : 0)
})().catch(e => { console.error(e); process.exit(1) })
