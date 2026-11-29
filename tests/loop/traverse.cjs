// Loop Coding 全路径遍历器 v2
// 用法: node output/loop/traverse.cjs <round> <mode:desktop|mobile|both>
// 输出: output/loop/r<round>-<mode>-report.json + 截图
const { spawn } = require('child_process')
const fs = require('fs')
const path = require('path')

const ROUND = process.argv[2] || '1'
const MODE = process.argv[3] || 'both'
const CHROME = 'C:/Program Files/Google/Chrome/Application/chrome.exe'
const PORT = 9470 + Number(ROUND)
const URL = 'http://127.0.0.1:5213/'
const ROOT = 'D:/MovedFromC/Documents_ChatGPT/资料哭'
const OUT = path.join(ROOT, 'output', 'loop')
const PROFILE = `C:/Users/yzs/AppData/Local/Temp/ziliaoku-loop-r${ROUND}`
const sleep = ms => new Promise(r => setTimeout(r, ms))
fs.mkdirSync(OUT, { recursive: true })

const issues = []
const paths = []
let consoleErrors = []
const timings = []

function log(severity, category, p, detail) {
  issues.push({ severity, category, path: p, detail, round: ROUND })
  console.log(`[${severity.toUpperCase()}] ${category} @ ${p}: ${detail}`)
}
async function timed(label, fn) {
  const t = Date.now()
  try { const r = await fn(); timings.push({ label, ms: Date.now() - t }); if (Date.now() - t > 2000) log('warn', '性能', label, `耗时 ${Date.now() - t}ms`); return r }
  catch (e) { log('error', '异常', label, e.message); return null }
}

;(async () => {
  fs.rmSync(PROFILE, { recursive: true, force: true })
  const proc = spawn(CHROME, ['--headless=new', '--disable-gpu', '--no-sandbox', '--no-proxy-server',
    `--remote-debugging-port=${PORT}`, `--user-data-dir=${PROFILE}`, 'about:blank'], { stdio: 'ignore' })
  await sleep(2500)
  const targets = await fetch(`http://127.0.0.1:${PORT}/json`).then(r => r.json())
  const ws = new WebSocket(targets.find(t => t.type === 'page').webSocketDebuggerUrl)
  let id = 0
  const pending = new Map()
  ws.addEventListener('message', ev => {
    const m = JSON.parse(ev.data)
    if (m.id && pending.has(m.id)) { pending.get(m.id)(m.result); pending.delete(m.id) }
    if (m.method === 'Runtime.consoleAPICalled' && m.params.type === 'error')
      consoleErrors.push(m.params.args.map(a => a.value || a.description || '').join(' '))
    if (m.method === 'Runtime.exceptionThrown')
      consoleErrors.push('EXCEPTION: ' + (m.params.exceptionDetails.text || ''))
  })
  const send = (method, params = {}) => new Promise(resolve => {
    const i = ++id; pending.set(i, resolve); ws.send(JSON.stringify({ id: i, method, params }))
  })
  const ev = async expr => {
    const r = await send('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: true })
    if (r.exceptionDetails) return null
    return r.result?.value
  }
  const shot = async name => {
    const s = await send('Page.captureScreenshot', { format: 'png' })
    fs.writeFileSync(path.join(OUT, name), Buffer.from(s.data, 'base64'))
  }
  const clickText = async (text, scope = '') => ev(`(() => {
    const els=[...document.querySelectorAll('${scope || 'button,a,[role=button]'}')]
    const el=els.find(e=>(e.textContent||'').trim().includes(${JSON.stringify(text)}))
    if(!el) return false; el.click(); return true
  })()`)
  const clearSearch = () => ev(`(() => { const i=[...document.querySelectorAll('input')].find(x=>(x.placeholder||'').includes('搜索')); if(i){const s=Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set;s.call(i,'');i.dispatchEvent(new Event('input',{bubbles:true}))} })()`)

  await new Promise(r => { if (ws.readyState === 1) r(); else ws.addEventListener('open', r, { once: true }) })

  const runMode = async (mode, width, height, mobile) => {
    await send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile })
    await send('Page.navigate', { url: URL })
    await sleep(3500)
    for (let i = 0; i < 20 && !(await ev(`!!document.querySelector('.sidebar,.mobile-tabbar')`)); i++) await sleep(500)

    // 移动端：打开抽屉侧边栏
    if (mobile) {
      await timed(`${mode}/打开抽屉`, () => ev(`document.querySelector('.mobile-menu')?.click();'ok'`))
      await sleep(600)
      const drawer = await ev(`(() => { const s=document.querySelector('.sidebar'); return {open:s?.classList.contains('sidebar-open'), left:Math.round(s?.getBoundingClientRect().left||0)} })()`)
      if (!drawer?.open) log('error', '功能', `${mode}/抽屉`, '点击菜单后侧边栏未打开')
      paths.push(`${mode}/抽屉`)
      await shot(`r${ROUND}-${mode}-drawer.png`)
      await ev(`document.querySelector('.mobile-close')?.click();'ok'`)
      await sleep(400)
    }

    const navs = mobile ? ['资料', '库', '别哭', '我'] : ['资料', '分类', '资料库', '我的笔记', '别哭', '设置']
    for (const nav of navs) {
      await clearSearch()
      const clicked = await timed(`${mode}/${nav}`, () => ev(`(() => {
        const els=[...document.querySelectorAll('button,a,[role=button]')]
        const el=els.find(e=>(e.textContent||'').trim()===${JSON.stringify(nav)}||(e.getAttribute('aria-label')||'')===${JSON.stringify(nav)})
        if(!el) return false; el.click(); return true
      })()`))
      if (!clicked) { log('error', '导航', `${mode}/${nav}`, '入口未找到'); continue }
      await sleep(700)
      paths.push(`${mode}/${nav}`)
      const s = JSON.parse(await ev(`JSON.stringify({title:document.querySelector('.breadcrumbs b')?.textContent||'',heading:document.querySelector('h1,h2')?.textContent||'',buttons:document.querySelectorAll('button').length,inputs:document.querySelectorAll('input').length})`) || '{}')
      console.log(`  ${mode}/${nav}: "${s.title}" buttons=${s.buttons} inputs=${s.inputs}`)

      const overflows = await ev(`JSON.stringify((() => {
        const out=[],vw=innerWidth,vh=innerHeight
        document.querySelectorAll('button,input').forEach(el=>{const r=el.getBoundingClientRect(),st=getComputedStyle(el)
          if(st.display==='none'||st.visibility==='hidden'||r.width===0)return
          const txt=(el.textContent||el.placeholder||el.getAttribute('aria-label')||'').trim().slice(0,20)
          if(r.right>vw+2||r.left<-2) out.push({txt,right:Math.round(r.right),left:Math.round(r.left),vw})})
        return out.slice(0,5)
      })())`)
      if (overflows) for (const o of JSON.parse(overflows)) log('warn', '布局溢出', `${mode}/${nav}`, `"${o.txt}" 左${o.left}/右${o.right} 视口${o.vw}`)
    }

    // 导入菜单（桌面端完整，移动端仅本地）
    await clearSearch()
    await ev(`(() => { const b=[...document.querySelectorAll('button')].find(e=>(e.textContent||'').includes('导入资料')); if(b)b.click() })()`)
    await sleep(500)
    const menuOk = await ev(`!!document.querySelector('.import-menu')`)
    if (menuOk) {
      paths.push(`${mode}/导入菜单`)
      const opts = await ev(`JSON.stringify([...document.querySelectorAll('.import-menu-option')].map(e=>({text:e.textContent.trim().slice(0,20),disabled:e.disabled,visible:getComputedStyle(e).display!=='none'})))`)
      console.log(`  导入菜单: ${opts}`)
      await shot(`r${ROUND}-${mode}-import-menu.png`)
      // 桌面端进入雨课堂
      if (!mobile) {
        const rainClicked = await clickText('长江雨课堂')
        if (rainClicked) {
          await sleep(1200)
          const onCourses = await ev(`!!document.querySelector('.breadcrumbs b') && document.querySelector('.breadcrumbs b').textContent.includes('课程')`)
          paths.push(`${mode}/导入菜单/长江雨课堂`)
          console.log(`  进入课程中心: ${onCourses}`)
          await shot(`r${ROUND}-${mode}-courses.png`)
          if (!onCourses) log('error', '功能', `${mode}/雨课堂入口`, '点击后未进入课程中心')
        } else log('error', '功能', `${mode}/雨课堂入口`, '导入菜单中未找到长江雨课堂')
      }
      await ev(`document.querySelector('.import-menu .icon-button')?.click();'ok'`)
      await sleep(300)
    } else log('error', '功能', `${mode}/导入菜单`, '点击导入资料后菜单未出现')

    // 搜索输入 + 清空
    await clearSearch()
    const searchTest = await ev(`(() => {
      const inp=[...document.querySelectorAll('input')].find(i=>(i.placeholder||'').includes('搜索'))
      if(!inp) return {ok:false}
      const s=Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set
      s.call(inp,'动物学'); inp.dispatchEvent(new Event('input',{bubbles:true}))
      return {ok:true,value:inp.value}
    })()`)
    if (searchTest?.ok) { await sleep(600); paths.push(`${mode}/搜索`); await clearSearch(); await sleep(300) }
    else log('error', '交互', `${mode}/搜索`, '未找到搜索输入框')

    // 新建书架弹窗
    await ev(`(() => { const b=[...document.querySelectorAll('button')].find(e=>(e.getAttribute('aria-label')||'')==='新建书架'); if(b)b.click() })()`)
    await sleep(500)
    const shelfModal = await ev(`!!document.querySelector('.modal')`)
    if (shelfModal) { paths.push(`${mode}/新建书架弹窗`); await shot(`r${ROUND}-${mode}-shelf-modal.png`); await ev(`document.querySelector('.modal .icon-button')?.click();'ok'`); await sleep(300) }

    // 设置页子入口（我 → 各项）
    if (mobile) await ev(`document.querySelector('.mobile-tabbar button:last-child')?.click();'ok'`)
    else await ev(`document.querySelector('.settings-link')?.click();'ok'`)
    await sleep(500)
    for (const label of ['阅读时长', '在读', '读完', '笔记', '书单', '浏览记录', '最近删除']) {
      // 每项测试前强制回到「我」主页，避免上一项的 filter 子页导致级联失败
      await ev(`window.dispatchEvent(new Event('library-back'));'ok'`)
      if (mobile) await ev(`document.querySelector('.mobile-tabbar button:last-child')?.click();'ok'`)
      else await ev(`document.querySelector('.settings-link')?.click();'ok'`)
      await sleep(400)
      await clearSearch()
      const ok = await clickText(label)
      if (ok) { await sleep(450); paths.push(`${mode}/我/${label}`) }
      else log('warn', '导航', `${mode}/我/${label}`, '入口未找到')
    }
    await ev(`window.dispatchEvent(new Event('library-back'));'ok'`)
    await sleep(300)
    await shot(`r${ROUND}-${mode}-profile-done.png`)
  }

  if (MODE === 'desktop' || MODE === 'both') await timed('desktop-full', () => runMode('desktop', 1440, 900, false))
  if (MODE === 'mobile' || MODE === 'both') await timed('mobile-full', () => runMode('mobile', 390, 844, true))

  const realErrors = consoleErrors.filter(e => !/favicon|DevTools|WebSocket|ERR_/i.test(e))
  realErrors.slice(0, 10).forEach(e => log('error', '控制台', 'global', e.slice(0, 200)))

  const bySeverity = issues.reduce((a, i) => { a[i.severity] = (a[i.severity] || 0) + 1; return a }, {})
  const report = { round: ROUND, mode: MODE, timestamp: new Date().toISOString(),
    pathsTraversed: paths, pathCount: paths.length, issues, issueCount: issues.length,
    bySeverity, timings, consoleErrorCount: realErrors.length }
  fs.writeFileSync(path.join(OUT, `r${ROUND}-${MODE}-report.json`), JSON.stringify(report, null, 2))
  console.log(`\n=== ROUND ${ROUND} ${MODE} === paths=${paths.length} issues=${issues.length} ${JSON.stringify(bySeverity)} consoleErrors=${realErrors.length}`)
  ws.close(); proc.kill('SIGKILL'); process.exit(0)
}
)().catch(e => { console.error('FATAL', e.message); process.exit(1) })
