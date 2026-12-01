/**
 * 端到端流程测试 v2（用户视角，真 Chrome + 真鼠标 + CSS 选择器精确定位）。
 * 覆盖：录音全流程 / 刷题全流程与错题本 / 真题点赞收藏投稿反馈 / 笔记 / 我的页 / 搜索。
 * 用法：node scripts/loop/ui-flow.mjs [--only=record,quiz,exam,notes,profile,search]
 */
import { spawn, spawnSync } from 'node:child_process'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { launchChrome, waitForPage, connectCdp } from './cdp.mjs'

const root = resolve(import.meta.dirname, '../..')
const config = JSON.parse(readFileSync(join(root, 'scripts/loop/config.json'), 'utf8'))
const outDir = join(root, 'output/audit')
mkdirSync(outDir, { recursive: true })

const WEB_PORT = 4195
const CDP_PORT = 9337
const viewport = { width: 390, height: 844 }
const url = `http://127.0.0.1:${WEB_PORT}/?platform=android`
const onlyArg = process.argv.find(item => item.startsWith('--only='))
const only = onlyArg ? onlyArg.slice(7).split(',').filter(Boolean) : null
const want = name => !only || only.includes(name)

const ERRORS = `window.__errs = window.__errs || [];
window.addEventListener('error', e => window.__errs.push('error: ' + (e.message || '')));
window.addEventListener('unhandledrejection', e => window.__errs.push('reject: ' + String(e.reason && (e.reason.message || e.reason)));
(() => { const orig = console.error; console.error = (...a) => { window.__errs.push('console.error: ' + a.map(String).join(' ').slice(0, 200)); orig.apply(console, a) } })();`

const FAKE_BRIDGE = `window.NativeAsr = {
  isAvailable: () => true,
  requestPermission: () => true,
  start: () => {
    window.__asrTimer && clearInterval(window.__asrTimer)
    const phrases = ['今天我们讲水体富营养化', '限制因子主要是氮和磷', '期末会重点考这一章']
    let seq = 0
    window.__asrTimer = setInterval(() => {
      window.__nativeAsrEvent && window.__nativeAsrEvent({ type: 'state', listening: true })
      window.__nativeAsrEvent && window.__nativeAsrEvent({ type: 'rms', rms: 0.4 })
      if (seq < phrases.length) {
        const text = phrases[seq]
        window.__nativeAsrEvent && window.__nativeAsrEvent({ type: 'partial', text: text.slice(0, 5) })
        setTimeout(() => { window.__nativeAsrEvent && window.__nativeAsrEvent({ type: 'final', text }) }, 600)
        seq += 1
      }
    }, 1600)
  },
  stop: () => { window.__asrTimer && clearInterval(window.__asrTimer) },
  cancel: () => { window.__asrTimer && clearInterval(window.__asrTimer) },
};`

const sleep = ms => new Promise(r => setTimeout(r, ms))

async function main() {
  const preview = spawn('npx', ['vite', 'preview', '--host', '127.0.0.1', '--port', String(WEB_PORT)], { cwd: root, shell: true, windowsHide: true })
  let chrome
  const report = []
  try {
    const deadline = Date.now() + 30000
    while (Date.now() < deadline) { try { const r = await fetch(`http://127.0.0.1:${WEB_PORT}/`); if (r.ok) break } catch { /* */ } await sleep(300) }
    chrome = launchChrome({
      chromePath: config.env.CHROME, port: CDP_PORT, url, width: viewport.width, height: viewport.height,
      extraArgs: ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream', '--autoplay-policy=no-user-gesture-required', '--mute-audio'],
    })
    const info = await waitForPage(CDP_PORT)
    const cdp = await connectCdp(info.webSocketDebuggerUrl)
    cdp.on('Page.javascriptDialogOpening', params => {
      console.log(`     [原生弹窗] ${params.type}: ${String(params.message || '').slice(0, 60)}`)
      cdp.send('Page.handleJavaScriptDialog', { accept: true }).catch(() => {})
    })

    const errs = () => cdp.evaluate('window.__errs || []')
    const text = async () => (await cdp.evaluate('(document.body.innerText||"").replace(/\\s+/g," ").trim()'))

    async function boot({ bridge = false } = {}) {
      await cdp.send('Page.enable')
      await cdp.send('Runtime.enable')
      await cdp.send('Emulation.setDeviceMetricsOverride', { width: viewport.width, height: viewport.height, deviceScaleFactor: 2, mobile: true })
      await cdp.send('Page.setInterceptFileChooserDialog', { enabled: true })
      await cdp.send('Page.addScriptToEvaluateOnNewDocument', { source: ERRORS })
      if (bridge) await cdp.send('Page.addScriptToEvaluateOnNewDocument', { source: FAKE_BRIDGE })
      await cdp.send('Page.navigate', { url })
      await sleep(2000)
      await cdp.evaluate(`(() => { const m = document.querySelector('.update-modal'); if (m) (m.querySelector('.button-primary')||m.querySelector('.icon-button')).click(); return Boolean(m) })()`)
    }

    async function tab(label) {
      await cdp.evaluate(`(() => { const b = [...document.querySelectorAll('.mobile-tabbar button')].find(x => x.textContent.replace(/\\s+/g,'') === ${JSON.stringify(label)}); if (b) b.click(); return Boolean(b) })()`)
      await sleep(800)
    }

    // 4 入口之后，资料库和刷题都改成页内入口，脚本统一从这里进
    async function gotoDocs() { await tab('书架'); await clickText('资料库') }
    async function gotoQuiz() { await tab('真题'); await clickText('刷题') }
    async function click(selector, nth = 0) {
      const label = await cdp.evaluate(`(() => {
        const el = [...document.querySelectorAll(${JSON.stringify(selector)})][${nth}]
        if (!el) return null
        el.setAttribute('data-audit', 'hit')
        el.scrollIntoView({ block: 'center', inline: 'center' })
        return ((el.getAttribute('aria-label') || el.textContent || '').replace(/\\s+/g,' ').trim().slice(0, 44)) || '(icon)'
      })()`)
      if (label === null) { console.log(`     ✗ 无匹配元素 ${selector}[${nth}]`); return false }
      await sleep(350)
      const pos = await cdp.evaluate(`(() => { const el = document.querySelector('[data-audit="hit"]'); if (!el) return null; el.removeAttribute('data-audit'); const r = el.getBoundingClientRect(); return { x: r.x + r.width/2, y: r.y + r.height/2 } })()`)
      if (!pos) return false
      await cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: pos.x, y: pos.y })
      await cdp.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: pos.x, y: pos.y, button: 'left', clickCount: 1 })
      await cdp.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: pos.x, y: pos.y, button: 'left', clickCount: 1 })
      await sleep(750)
      console.log(`     · 点击 ${selector}${nth ? `[${nth}]` : ''} →「${label}」`)
      return true
    }

    async function fill(selector, value) {
      const ok = await cdp.evaluate(`(() => {
        const el = document.querySelector(${JSON.stringify(selector)})
        if (!el) return false
        const proto = el.tagName === 'TEXTAREA' ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype
        Object.getOwnPropertyDescriptor(proto, 'value').set.call(el, ${JSON.stringify(value)})
        el.dispatchEvent(new Event('input', { bubbles: true }))
        return true
      })()`)
      await sleep(350)
      console.log(`     · 填写 ${selector} = ${value}`)
      return ok
    }

    async function clickText(textNeedle, nth = 0) {
      const sel = await cdp.evaluate(`(() => {
        const els = [...document.querySelectorAll('button, [role="button"], a')].filter(el => { const r = el.getBoundingClientRect(); return r.width > 2 && r.height > 2 })
        const hit = els.filter(el => ((el.getAttribute('aria-label') || el.textContent || '').replace(/\\s+/g,' ').includes(${JSON.stringify(textNeedle)})))[${nth}]
        if (!hit) return null
        hit.setAttribute('data-audit', 'hit')
        hit.scrollIntoView({ block: 'center' })
        return (hit.textContent || '').replace(/\\s+/g,' ').trim().slice(0, 40)
      })()`)
      if (sel === null) { console.log(`     ✗ 没有文字含「${textNeedle}」的控件`); return false }
      await sleep(300)
      const pos = await cdp.evaluate(`(() => { const el = document.querySelector('[data-audit="hit"]'); if (!el) return null; el.removeAttribute('data-audit'); const r = el.getBoundingClientRect(); return { x: r.x + r.width/2, y: r.y + r.height/2 } })()`)
      await cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: pos.x, y: pos.y })
      await cdp.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: pos.x, y: pos.y, button: 'left', clickCount: 1 })
      await cdp.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: pos.x, y: pos.y, button: 'left', clickCount: 1 })
      await sleep(750)
      console.log(`     · 点击「${sel}」`)
      return true
    }

    async function shot(name) { await cdp.screenshot(join(outDir, `flow-${name}.png`)) }

    const scenarios = {
      async record() {
        console.log('\n=== 录音全流程（模拟安卓原生桥）')
        await boot({ bridge: true })
        await tab('录音')
        let t = await text()
        const modes = await cdp.evaluate(`[...document.querySelectorAll('.mode-card b')].map(e => e.textContent)`)
        const activeBefore = await cdp.evaluate(`document.querySelector('.mode-card.active b')?.textContent || ''`)
        console.log(`     模式卡 ${modes.length} 个「${modes.join('/')}」| 默认选中「${activeBefore}」`)
        await clickText('多人会议')
        const activeAfter = await cdp.evaluate(`document.querySelector('.mode-card.active b')?.textContent || ''`)
        const savedMode = await cdp.evaluate(`localStorage.getItem('ziliaoku-record-mode')`)
        console.log(`     ${activeAfter === '多人会议' ? '✓' : '✗'} 切换到「${activeAfter}」| localStorage=${savedMode}`)
        await shot('record-modes')
        await click('.live-start')
        await sleep(2200)
        t = await text()
        const liveGeo = await cdp.evaluate(`(() => {
          const p = document.querySelector('.recorder-page.is-live'); if (!p) return null
          const r = p.getBoundingClientRect(); const bar = document.querySelector('.live-bar').getBoundingClientRect()
          const lines = document.querySelectorAll('.live-line:not(.is-partial)').length
          const spk = [...document.querySelectorAll('.live-line:not(.is-partial) b')].map(e => e.textContent)
          return { fixed: getComputedStyle(p).position, top: Math.round(r.top), bottom: Math.round(r.bottom), vh: innerHeight, barBottom: Math.round(bar.bottom), lines, spk, tabbarVisible: (() => { const tb = document.querySelector('.mobile-tabbar'); if (!tb) return false; const tr = tb.getBoundingClientRect(); const el = document.elementFromPoint(tr.left + 20, tr.top + 10); return Boolean(el && el.closest('.mobile-tabbar')) })() }
        })()`)
        console.log(`     ${liveGeo && liveGeo.fixed === 'fixed' && liveGeo.top === 0 ? '✓ 整屏' : '✗ 非整屏'} | 底栏 ${liveGeo?.barBottom}/${liveGeo?.vh} | tabbar 被盖住=${liveGeo?.tabbarVisible === false ? '✓' : '✗'} | ${liveGeo?.lines} 句 ${liveGeo?.spk.length ? '「' + liveGeo.spk.join(',') + '」' : ''} | ${liveGeo?.spk[0] === '说话人一' ? '✓ 首句说话人一' : '✗ 首句应为说话人一'} | 模式标签「${t.match(/语音速记|多人会议|课堂录音|手机内录/)?.[0] || '无'}」`)
        await shot('record-live')
        // 模拟停顿后另一人说话：间隔 ≥ meeting 阈值 1.2s 应切到下一个说话人
        await sleep(1400)
        await cdp.evaluate(`window.__nativeAsrEvent({ type: 'final', text: '这一段是第二个人接上的话' })`)
        await sleep(500)
        const spkAfter = await cdp.evaluate(`[...document.querySelectorAll('.live-line:not(.is-partial) b')].map(e => e.textContent)`)
        const uniq = [...new Set(spkAfter)]
        console.log(`     ${uniq.length >= 2 && uniq[1] === '说话人二' ? '✓' : '✗'} 说话人分段：${uniq.length} 人「${uniq.join('/')}」`)
        const scrolled = await cdp.evaluate(`(() => { const b = document.querySelector('.live-transcript'); return b ? Math.abs(b.scrollHeight - b.clientHeight - b.scrollTop) < 4 : null })()`)
        console.log(`     自动滚到底=${scrolled}`)
        await click('.live-tool', 0)
        await click('.live-tool', 0)
        t = await text()
        console.log(`     ${/标记 2/.test(t) ? '✓' : '✗'} 标记按钮计数「${t.match(/标记 \d+/)?.[0] || '标记'}」`)
        await click('.live-main')
        t = await text()
        console.log(`     ${t.includes('已暂停') ? '✓ 暂停生效' : '✗ 暂停无效果'} | 暂停时标记禁用=${await cdp.evaluate(`document.querySelector('.live-tool').disabled`)}`)
        await shot('record-paused')
        await click('.live-main')
        await sleep(400)
        await click('.live-stop')
        await sleep(1800)
        t = await text()
        const backIdle = await cdp.evaluate(`!document.querySelector('.recorder-page.is-live') && Boolean(document.querySelector('.mode-grid'))`)
        console.log(`     结束后：${backIdle ? '✓ 回到模式选择' : '✗ 未回到待机态'} | 录音记录 ${(t.match(/录音记录 (\d+) 条/) || [])[1]} 条 | 提示「${t.match(/已保存到录音记录|系统语音引擎占用麦克风[^ ]*/) ? '有' : '无'}」`)
        await shot('record-saved')
        if ((t.match(/录音记录 (\d+) 条/) || [])[1] === '0') return
        await click('.recorder-item-main')
        const saved = await cdp.evaluate(`(() => { const ta = document.querySelector('.recorder-detail textarea'); const b = document.querySelector('.recorder-item-main b'); return { title: b ? b.textContent : '', transcript: ta ? ta.value : '' } })()`)
        const hasSpkPrefix = /^\[\d+:\d+\] 说话人[一二三]：/m.test(saved.transcript)
        console.log(`     ${saved.title.startsWith('多人会议') ? '✓' : '✗'} 标题带模式「${saved.title}」| ${hasSpkPrefix ? '✓' : '✗'} 文稿带说话人前缀`)
        console.log(`     文稿首行：${saved.transcript.split('\n')[0]}`)
        await shot('record-detail')
        await click('.recorder-detail .button-primary')
        await click('[aria-label="删除录音"]')
        await sleep(900)
        t = await text()
        console.log(`     删除后：录音记录 ${(t.match(/录音记录 (\d+) 条/) || [])[1]} 条`)
        await shot('record-deleted')
        report.push({ scenario: 'record', text: t.slice(0, 200) })
      },

      async quiz() {
        console.log('\n=== 刷题全流程 + 错题本持久化')
        await boot({})
        await gotoQuiz()
        await click('.quiz-set-card', 0)
        for (let q = 0; q < 3; q += 1) await click(`.quiz-question:nth-of-type(${q + 1}) .quiz-options button`, 1)
        let t = await text()
        console.log(`     作答进度: ${(t.match(/已作答 (\d+) \/ (\d+)/) || []).join(' ')}`)
        await click('.quiz-submit button')
        t = await text()
        console.log(`     结果: ${(t.match(/得分 (\d+) \/ (\d+)/) || []).join(' ')} | 解析 ${t.includes('回答错误') ? '✓' : '✗'}`)
        await shot('quiz-result')
        await click('[aria-label="返回套题列表"]')
        await click('.exam-tabs button', 1)
        t = await text()
        console.log(`     本会话错题本: ${t.includes('还没有错题') ? '空' : '有错题'} | 徽标 ${(t.match(/错题本 (\d+)/) || [])[1]}`)
        await shot('quiz-wrong-session')
        console.log('     —— 重启应用（刷新页面）后看错题本')
        await cdp.send('Page.navigate', { url })
        await sleep(1800)
        await gotoQuiz()
        await click('.exam-tabs button', 1)
        t = await text()
        console.log(`     刷新后错题本: ${t.includes('还没有错题') ? '空 ✗（数据在、列表不显示）' : '有错题 ✓'} | 徽标 ${(t.match(/错题本 (\d+)/) || [])[1]}`)
        await shot('quiz-wrong-reload')
        report.push({ scenario: 'quiz', text: t.slice(0, 200) })
      },

      async exam() {
        console.log('\n=== 真题社区：点赞 / 收藏 / 投稿 / 反馈')
        await boot({})
        await tab('真题')
        const like = () => cdp.evaluate(`(() => { const b = document.querySelector('.exam-card-actions button[aria-label="点赞"]'); return b ? b.textContent.trim() : 'x' })()`)
        const fav = () => cdp.evaluate(`(() => { const b = [...document.querySelectorAll('.exam-tabs button')].find(x => x.textContent.includes('收藏')); return b ? b.textContent.replace(/\\s+/g,'') : 'x' })()`)
        console.log(`     初始: 点赞 ${await like()} · ${await fav()}`)
        await click('.exam-card-actions button[aria-label="点赞"]')
        console.log(`     点赞一次: ${await like()}`)
        await click('.exam-card-actions button[aria-label="点赞"]')
        console.log(`     点赞两次: ${await like()}（用户预期第二次应取消）`)
        await click('.exam-card-actions button[aria-label="收藏"]')
        console.log(`     收藏一次: ${await fav()}`)
        await click('.exam-card-actions button[aria-label="收藏"]')
        console.log(`     收藏两次: ${await fav()}（应为 0）`)
        await click('.exam-card-actions button.button-secondary')
        let t = await text()
        console.log(`     免费下载（空链接）: ${t.includes('演示用的站内资料') ? '提示 ✓' : '无提示'} 「${t.match(/这份资料[^。]*。/)?.[0] || ''}」`)
        await shot('exam-download')
        await click('.exam-head .button-primary')
        await click('.exam-form .button-primary')
        t = await text()
        console.log(`     空标题提交: ${t.includes('请填写资料标题') ? '✓ 拦截' : '✗ 未拦截'}`)
        await fill('.exam-form input[placeholder^="例如：水域生态学 2024"]', '水域生态学 2024 期末 A 卷')
        await click('.exam-form .button-primary')
        await sleep(600)
        t = await text()
        console.log(`     正常提交: 提示「${t.match(/投稿已提交[^ ]*/)?.[0] || '无'}」 | 我的投稿 ${t.includes('我的投稿') ? '出现' : '未出现'} | 表单 ${t.includes('资料标题') ? '仍打开 ✗' : '已关闭'}`)
        await shot('exam-submitted')
        await click('.exam-tabs button', 3)
        await click('.exam-feedback .button-primary')
        t = await text()
        console.log(`     空反馈: ${t.includes('请填写反馈内容') ? '✓ 拦截' : '✗ 未拦截'}`)
        await fill('.exam-feedback textarea', '有人加微信卖答案')
        await click('.exam-feedback .button-primary')
        t = await text()
        console.log(`     敏感词反馈: ${t.includes('不适宜内容') ? '✓ 拦截' : '✗ 未拦截'}`)
        await shot('exam-feedback')
        report.push({ scenario: 'exam', text: t.slice(0, 200) })
      },

      async notes() {
        console.log('\n=== 我的 → 笔记')
        await boot({})
        await tab('我')
        await shot('profile')
        await click('.personal-page .me-list button', 1)
        let t = await text()
        const emptyLabel = await cdp.evaluate(`(() => { const b = document.querySelector('.empty-state button'); return b ? b.textContent.trim() : 'none' })()`)
        console.log(`     笔记空态按钮文案: 「${emptyLabel}」`)
        await click('.empty-state button')
        t = await text()
        console.log(`     点空态按钮后: ${t.includes('保存笔记') ? '打开新建笔记弹窗' : '无反应'}`)
        await shot('notes-empty')
        if (!t.includes('保存笔记')) return
        await fill('.note-title-input', '水域生态学第一讲')
        await fill('.note-content-input', '富营养化 = 氮磷输入过多，磷常为限制因子。')
        await click('.note-modal .button-primary')
        await sleep(600)
        t = await text()
        console.log(`     保存后列表: ${t.includes('水域生态学第一讲') ? '✓ 出现' : '✗ 未出现'} | 空标题允许保存: 待查`)
        await shot('notes-saved')
        await click('.mobile-tabbar button', 3)
        t = await text()
        console.log(`     我的页笔记计数: ${(t.match(/笔记 (\d+) 条/) || [])[1]} 条`)
        report.push({ scenario: 'notes', text: t.slice(0, 200) })
      },

      async profile() {
        console.log('\n=== 我的页各入口')
        await boot({})
        await tab('我')
        const targets = [
          ['.personal-page .me-duo button', 0, '阅读时长'],
          ['.personal-page .me-duo button', 1, '在读'],
          ['.personal-page .me-list button', 0, '读完'],
          ['.personal-page .me-duo button', 2, '书单'],
          ['.personal-page .me-duo button', 3, '浏览记录'],
          ['.personal-page .me-list button', 2, '最近删除'],
        ]
        for (const [sel, nth, name] of targets) {
          await cdp.send('Page.navigate', { url })
          await sleep(1500)
          await tab('我')
          await click(sel, nth)
          const t = await text()
          console.log(`     ${name} → ${t.slice(0, 58)}`)
          await shot(`profile-${name}`)
        }
        report.push({ scenario: 'profile' })
      },

      async library() {
        console.log('\n=== 书架：导入 → 打开 → 长按菜单 → 删除 → 恢复')
        await boot({})
        await cdp.send('DOM.enable')
        await tab('资料')
        await clickText('添加资料')
        await sleep(400)
        console.log(`     导入菜单: ${(await cdp.evaluate(`Boolean(document.querySelector('.import-menu'))`)) ? '已展开' : '没有展开'}`)
        const chooser = cdp.once('Page.fileChooserOpened', 6000)
        await click('.import-menu-option', 0)
        const ev = await chooser.catch(() => null)
        if (!ev) { console.log('     ✗ 没有弹出文件选择器'); return }
        await cdp.send('DOM.setFileInputFiles', { files: [join(root, 'output/audit/page-home.png')], backendNodeId: ev.backendNodeId })
        await sleep(2500)
        let t = await text()
        console.log(`     导入后: ${t.slice(0, 100)}`)
        await shot('library-imported')
        if (!/份资料/.test(t)) return
        await click('.document-tile')
        await sleep(1000)
        t = await text()
        console.log(`     打开资料: ${t.slice(0, 90)}`)
        await shot('library-open')
        const backSel = await cdp.evaluate(`(() => { const b = [...document.querySelectorAll('button')].find(x => (x.getAttribute('aria-label')||x.textContent||'').includes('返回')); return b ? (b.getAttribute('aria-label')||b.textContent).trim() : 'none' })()`)
        console.log(`     返回控件: ${backSel}`)
        await click('[aria-label*="返回"]')
        await sleep(600)
        // 长按出菜单
        const pos = await cdp.evaluate(`(() => { const el = document.querySelector('.document-tile'); if (!el) return null; el.scrollIntoView({block:'center'}); const r = el.getBoundingClientRect(); return { x: r.x + r.width/2, y: r.y + r.height/2 } })()`)
        if (pos) {
          await cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: pos.x, y: pos.y })
          await cdp.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: pos.x, y: pos.y, button: 'left', clickCount: 1 })
          await sleep(700)
          await cdp.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: pos.x, y: pos.y, button: 'left', clickCount: 1 })
          await sleep(500)
        }
        const menu = await cdp.evaluate(`(() => { const m = document.querySelector('.context-menu'); return m ? m.innerText.replace(/\\s+/g,' ').trim() : 'none' })()`)
        console.log(`     长按菜单: ${menu}`)
        await shot('library-longpress')
        if (menu !== 'none') {
          await click('.context-menu button', 3)
          await sleep(400)
          const confirm = await cdp.evaluate(`(() => { const m = document.querySelector('.confirm-modal'); return m ? m.innerText.replace(/\\s+/g,' ').trim() : 'none' })()`)
          console.log(`     删除确认弹窗: ${confirm}`)
          await click('.confirm-modal .button-danger')
          await sleep(800)
          t = await text()
          console.log(`     删除后书架: ${t.slice(0, 80)}`)
          await tab('我')
          await click('.personal-page .me-list button', 2)
          t = await text()
          console.log(`     最近删除: ${t.slice(0, 90)}`)
          await shot('library-trash')
          await click('.trash-row .button-secondary')
          await sleep(700)
          t = await text()
          console.log(`     恢复后: ${t.slice(0, 80)}`)
        }
        report.push({ scenario: 'library', text: t.slice(0, 200) })
      },

      async reader() {
        console.log('\n=== 阅读器顶部按钮')
        await boot({})
        await cdp.send('DOM.enable')
        await tab('资料')
        await clickText('添加资料')
        const chooser = cdp.once('Page.fileChooserOpened', 6000)
        await click('.import-menu-option', 0)
        const ev = await chooser.catch(() => null)
        if (!ev) return
        await cdp.send('DOM.setFileInputFiles', { files: [join(root, 'output/audit/flow-record-saved.png')], backendNodeId: ev.backendNodeId })
        await sleep(2500)
        await click('.document-tile')
        await sleep(1500)
        await shot('reader-open')
        const controls = await cdp.evaluate(`(() => [...document.querySelectorAll('.reader-shell button')].map(el => { const r = el.getBoundingClientRect(); return { t: (el.getAttribute('aria-label')||el.textContent||'').replace(/\\s+/g,' ').trim().slice(0,20), w: Math.round(r.width), h: Math.round(r.height), y: Math.round(r.y) } }).filter(x => x.w > 0) )()`)
        console.log(`     阅读器控件: ${JSON.stringify(controls)}`)
        await clickText('标记读完')
        await sleep(700)
        let t = await text()
        console.log(`     标记读完: ${t.includes('已读完') ? '有反馈' : '无变化'} | 按钮「${t.match(/已?读完/)?.[0] || '无'}」`)
        await shot('reader-finished')
        await clickText('写笔记')
        await sleep(500)
        t = await text()
        const noteName = await cdp.evaluate(`(() => document.querySelector('.note-title-input')?.value || 'none')()`)
        console.log(`     写笔记: ${t.includes('保存笔记') ? '打开笔记弹窗' : '无反应'} | 预填标题「${noteName}」`)
        await shot('reader-note')
        report.push({ scenario: 'reader', text: t.slice(0, 200), noteName })
      },

      async shelf() {
        console.log('\n=== 分类页：新建书架 / 删除书架')
        await boot({})
        await cdp.send('DOM.enable')
        await tab('资料')
        await click('.home-shortcuts button', 0)
        await sleep(600)
        await clickText('新建书架')
        let t = await text()
        console.log(`     新建书架弹窗: ${t.includes('创建书架') ? '✓' : '✗'}`)
        await fill('.modal input', '期末复习')
        await click('.modal .button-primary')
        await sleep(700)
        t = await text()
        console.log(`     创建后: ${t.slice(0, 90)}`)
        await shot('shelf-created')
        const remove = await cdp.evaluate(`(() => { const b = document.querySelector('.shelf-remove'); return b ? (b.getAttribute('aria-label') || 'yes') : 'none' })()`)
        console.log(`     删除书架按钮: ${remove}`)
        if (remove !== 'none') { await click('.shelf-remove'); await sleep(600); t = await text(); console.log(`     删除后: ${t.slice(0, 70)}`) }
        report.push({ scenario: 'shelf', text: t.slice(0, 200) })
      },

      async quizExtra() {
        console.log('\n=== 刷题：收藏本题 / 收藏题列表 / 评论')
        await boot({})
        await gotoQuiz()
        await click('.quiz-set-card', 0)
        await click('.quiz-question .quiz-question-head button')
        await sleep(400)
        const favState = await cdp.evaluate(`(() => { const b = document.querySelector('.quiz-question .quiz-question-head button'); return b ? b.className : 'none' })()`)
        console.log(`     收藏本题按钮状态: ${favState}`)
        await click('[aria-label="返回套题列表"]')
        await click('.exam-tabs button', 2)
        let t = await text()
        console.log(`     收藏题列表: ${t.slice(0, 90)}`)
        await shot('quiz-favorite')
        await click('.exam-tabs button', 0)
        await click('.quiz-set-card', 0)
        await fill('.quiz-comment-input input', '这题讲得清楚')
        await click('.quiz-comment-input button')
        t = await text()
        console.log(`     发评论: ${t.includes('这题讲得清楚') ? '✓ 已显示' : '✗ 未显示'}`)
        await fill('.quiz-comment-input input', '答案出售加微信')
        await click('.quiz-comment-input button')
        t = await text()
        console.log(`     敏感词评论: ${t.includes('敏感词') ? '✓ 拦截' : '✗ 未拦截' } | ${t.includes('因敏感词被隐藏') ? '有隐藏计数' : '无隐藏计数'}`)
        await shot('quiz-comment')
        report.push({ scenario: 'quizExtra', text: t.slice(0, 200) })
      },

      async search() {
        console.log('\n=== 搜索')
        await boot({})
        await gotoDocs()
        await fill('input[placeholder^="搜索资料"]', '高数')
        let t = await text()
        console.log(`     资料库搜「高数」: ${t.slice(0, 80)}`)
        await shot('search-documents')
        await fill('input[placeholder^="搜索资料"]', '')
        await tab('真题')
        await fill('.exam-toolbar input', '高数')
        t = await text()
        console.log(`     真题搜「高数」: ${t.includes('高等数学') ? '命中 ✓' : '未命中 ✗'} | 条数 ${(t.match(/PDF/g) || []).length}`)
        await fill('.exam-toolbar input', '量子力学')
        t = await text()
        console.log(`     真题搜「量子力学」: ${t.includes('没有找到匹配的资料') ? '空态 ✓' : '无空态 ✗'}`)
        await shot('search-exam-empty')
        report.push({ scenario: 'search', text: t.slice(0, 200) })
      },
    }

    for (const [name, run] of Object.entries(scenarios)) {
      if (!want(name)) continue
      await run()
    }
    writeFileSync(join(outDir, 'flow.json'), JSON.stringify({ at: new Date().toISOString(), viewport, report }, null, 2), 'utf8')
    cdp.close()
  } finally {
    if (chrome?.child) try { spawnSync('taskkill', ['/pid', String(chrome.child.pid), '/T', '/F'], { windowsHide: true }) } catch { /* */ }
    try { spawnSync('taskkill', ['/pid', String(preview.pid), '/T', '/F'], { windowsHide: true }) } catch { /* */ }
  }
}

await main()






