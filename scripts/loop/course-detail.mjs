#!/usr/bin/env node
/**
 * 课程详情门禁：课表块 → 课程详情 → 改信息 → 资料夹加/删资料。
 * 用户 2026-12-09 要求：点课程能设置信息，并且把课件/教材/真题/录音归到这门课。
 * 用法：node scripts/loop/course-detail.mjs（需要先 npm run build）
 */
import { spawn } from 'node:child_process'
import { mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { launchChrome, waitForPage, connectCdp } from './cdp.mjs'

const ROOT = process.cwd()
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms))
const outDir = join(ROOT, 'output', 'course-detail')

async function waitHttp(url, timeout = 20000) {
  const deadline = Date.now() + timeout
  while (Date.now() < deadline) {
    try { const response = await fetch(url); if (response.ok) return true } catch {}
    await sleep(500)
  }
  throw new Error('预览服务没起来')
}

async function waitUntil(probe, { timeout = 12000, interval = 250, label = '条件' } = {}) {
  const deadline = Date.now() + timeout
  let last
  while (Date.now() < deadline) {
    try { last = await probe(); if (last) return last } catch (error) { last = error }
    await sleep(interval)
  }
  throw new Error(`等待「${label}」超时：${last instanceof Error ? last.message : JSON.stringify(last)}`)
}

async function main() {
  mkdirSync(outDir, { recursive: true })
  const checks = []
  const add = (name, ok, detail) => { checks.push({ name, ok: Boolean(ok), detail }); process.stdout.write(`${ok ? '✓' : '✗'} ${name}：${detail}\n`) }
  const port = 4205
  const chromePort = 9353
  const preview = spawn('npx', ['vite', 'preview', '--host', '127.0.0.1', '--port', String(port), '--strictPort'], { cwd: ROOT, shell: true, stdio: 'ignore' })
  let chrome = null
  let cdp = null
  try {
    await waitHttp(`http://127.0.0.1:${port}/`)
    const launched = launchChrome({ chromePath: process.env.CHROME || 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe', port: chromePort, url: `http://127.0.0.1:${port}/`, width: 420, height: 880 })
    chrome = launched.child
    const page = await waitForPage(chromePort, { timeout: 20000 })
    cdp = await connectCdp(page.webSocketDebuggerUrl)
    await cdp.send('Runtime.enable')
    await cdp.send('Page.enable')
    const errors = []
    cdp.on('Runtime.consoleAPICalled', params => { if (params.type === 'error') errors.push((params.args || []).map(item => item.value ?? item.description ?? '').join(' ')) })
    await sleep(1500)
    const clickText = text => cdp.evaluate(`(() => { const b = [...document.querySelectorAll('button')].find(x => x.textContent.trim() === ${JSON.stringify(text)} || x.getAttribute('aria-label') === ${JSON.stringify(text)}); if (b) b.click(); return Boolean(b) })()`)

    // 造两节课，保证不依赖真机上已有的课表
    await cdp.evaluate(`(() => {
      localStorage.setItem('ziliaoku-timetable-blocks', JSON.stringify([
        { id: 'c-demo-1', name: '动物生理学实验', teacher: '呼光富', weekday: 3, startSlot: 5, endSlot: 8, room: '水产楼A411', weeks: '' },
        { id: 'c-demo-2', name: '鱼类学实验', teacher: '张三', weekday: 4, startSlot: 5, endSlot: 7, room: '水产楼A403', weeks: '1-16' },
      ]))
      localStorage.setItem('ziliaoku-timetable-term', JSON.stringify({ startDate: '2026-08-31', totalWeeks: 18 }))
      return true
    })()`)
    // 浏览器预览没有原生书架的种子数据，直接往 IndexedDB 里塞一份真记录给选择器用
    await cdp.evaluate(`(async () => {
      const db = await new Promise((resolve, reject) => { const request = indexedDB.open('ziliaoku-library', 1); request.onupgradeneeded = () => { const db = request.result; ['documents', 'shelves', 'notes'].forEach(name => { if (!db.objectStoreNames.contains(name)) db.createObjectStore(name, { keyPath: 'id' }) }) }; request.onsuccess = () => resolve(request.result); request.onerror = () => reject(request.error) })
      await new Promise((resolve, reject) => {
        const tx = db.transaction('documents', 'readwrite')
        tx.objectStore('documents').put({ id: 'doc-demo-1', name: '第3章 血液循环.pptx', extension: 'pptx', size: 5242880, hash: 'demo', importedAt: Date.now(), lastReadAt: null, progress: 0, shelfIds: [], course: '', deletedAt: null, starredAt: null, pinnedAt: null, blob: new Blob(['demo'], { type: 'text/plain' }), cover: null })
        tx.objectStore('documents').put({ id: 'doc-demo-2', name: '水产动物生理学 电子教材.pdf', extension: 'pdf', size: 8388608, hash: 'demo2', importedAt: Date.now(), lastReadAt: null, progress: 0, shelfIds: [], course: '', deletedAt: null, starredAt: null, pinnedAt: null, blob: new Blob(['demo2'], { type: 'text/plain' }), cover: null })
        tx.oncomplete = resolve; tx.onerror = () => reject(tx.error)
      })
      return true
    })()`)
    await cdp.send('Page.reload')
    await sleep(1800)
    await clickText('知道了').catch(() => false)
    await sleep(300)
    await clickText('课表')
    await sleep(900)
    const rows = await cdp.evaluate(`document.querySelectorAll('.tt-block').length`)
    add('课表块可点', rows > 0, `渲染 ${rows} 节课`)
    await cdp.screenshot(join(outDir, 'timetable.png'))

    await cdp.evaluate(`document.querySelector('.tt-block')?.click()`)
    await sleep(500)
    const detail = await cdp.evaluate(`({ open: Boolean(document.querySelector('.cd-sheet')), rows: [...document.querySelectorAll('.cd-info-row span')].map(item => item.textContent), values: [...document.querySelectorAll('.cd-info-row b')].map(item => item.textContent) })`)
    await cdp.screenshot(join(outDir, 'course-detail.png'))
    add('课程详情打开', detail.open && detail.rows.length === 5, detail.open ? `信息行：${detail.rows.join('/')} → ${detail.values.join(' | ')}` : '没打开')

    await evaluateText(cdp, '编辑')
    await sleep(300)
    await cdp.evaluate(`(() => { const input = document.querySelectorAll('.cd-form input')[1]; const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set; setter.call(input, '水产楼A410'); input.dispatchEvent(new Event('input', { bubbles: true })); return true })()`)
    await clickText('保存课程信息')
    await sleep(400)
    const saved = await cdp.evaluate(`({ room: [...document.querySelectorAll('.cd-info-row b')][1]?.textContent || '', stored: JSON.parse(localStorage.getItem('ziliaoku-timetable-blocks')).find(item => item.id === 'c-demo-1')?.room })`)
    add('课程信息可修改', saved.room === '水产楼A410' && saved.stored === '水产楼A410', `详情与本地存储都是 ${saved.room}`)

    await clickText('添加')
    await sleep(400)
    const picker = await cdp.evaluate(`({ open: Boolean(document.querySelector('.cd-picker')), docs: document.querySelectorAll('.cd-picker .cd-item').length })`)
    await cdp.screenshot(join(outDir, 'course-picker.png'))
    add('资料选择器打开', picker.open, `可选资料 ${picker.docs} 条`)
    await cdp.evaluate(`document.querySelectorAll('.cd-picker .cd-item')[0]?.click()`)
    await cdp.evaluate(`document.querySelectorAll('.cd-picker .cd-item')[1]?.click()`)
    await sleep(200)
    const picked = await cdp.evaluate(`({ selected: document.querySelector('.cd-picker-foot span')?.textContent || '', disabled: document.querySelector('.cd-picker-foot button')?.disabled, kindActive: [...document.querySelectorAll('.cd-kind-pick button.active')].map(b => b.textContent).join(',') })`)
    process.stdout.write(`  选择器状态：${JSON.stringify(picked)}\n`)
    await cdp.evaluate(`(() => { const buttons = [...document.querySelectorAll('.cd-kind-pick button')]; const exam = buttons.find(b => b.textContent.trim() === '真题'); exam?.click(); return Boolean(exam) })()`)
    await sleep(200)
    await clickText('加入总课')
    await sleep(400)
    const storedMaterials = await cdp.evaluate(`localStorage.getItem('ziliaoku-course-materials')`)
    process.stdout.write(`  资料夹存储：${storedMaterials}\n`)
    const added = await cdp.evaluate(`({ tabs: [...document.querySelectorAll('.cd-materials-head .cd-materials-head')].length, count: document.querySelectorAll('.cd-list .cd-item').length, kind: document.querySelector('.cd-kind')?.textContent || '' })`)
    add('资料能加入课程', added.count >= 2, `多选加入后资料夹 ${added.count} 条，分类角标：${added.kind}`)

    await evaluateText(cdp, '真题', '.cd-sheet .cd-tabs')
    await sleep(300)
    const examTab = await cdp.evaluate(`({ items: document.querySelectorAll('.cd-list .cd-item').length, empty: document.querySelector('.cd-empty b')?.textContent || '' })`)
    add('分类筛选生效', examTab.items === 2, `真题分栏 ${examTab.items} 条`)
    await evaluateText(cdp, '全部', '.cd-sheet .cd-tabs')
    await sleep(200)

    await cdp.evaluate(`(() => { document.querySelectorAll('.cd-item-del').forEach(button => button.click()); return true })()`)
    await sleep(300)
    const removed = await cdp.evaluate(`({ items: document.querySelectorAll('.cd-list .cd-item').length, empty: document.querySelector('.cd-empty b')?.textContent || '' })`)
    add('资料能移除', removed.items === 0, `移除后 ${removed.items} 条（${removed.empty}）`)

    // 录音也要能挂到课程里
    await cdp.evaluate(`(async () => {
      const db = await new Promise((resolve, reject) => { const request = indexedDB.open('ziliaoku-learning', 2); request.onupgradeneeded = () => { const result = request.result; ['recordings'].forEach(name => { if (!result.objectStoreNames.contains(name)) result.createObjectStore(name, { keyPath: 'id' }) }) }; request.onsuccess = () => resolve(request.result); request.onerror = () => reject(request.error) })
      await new Promise((resolve, reject) => {
        const tx = db.transaction('recordings', 'readwrite')
        tx.objectStore('recordings').put({ id: 'rec-demo-1', title: '第15周 动物生理学实验', createdAt: Date.now(), durationMs: 5400000, marks: [], transcript: '课堂录音示例', lines: [] })
        tx.oncomplete = resolve; tx.onerror = () => reject(tx.error)
      })
      return true
    })()`)
    await clickText('添加')
    await sleep(400)
    await evaluateText(cdp, '课堂录音', '.cd-picker .cd-tabs')
    await sleep(300)
    await cdp.evaluate(`document.querySelector('.cd-picker .cd-item')?.click()`)
    await sleep(200)
    await clickText('加入总课')
    await sleep(400)
    const withRecording = await cdp.evaluate(`({ items: document.querySelectorAll('.cd-list .cd-item').length, kinds: [...document.querySelectorAll('.cd-kind')].map(item => item.textContent) })`)
    add('录音能挂到课程', withRecording.items === 1 && withRecording.kinds.includes('录音'), `资料夹 ${withRecording.items} 条，分类：${withRecording.kinds.join('/')}`)

    await cdp.evaluate(`document.querySelector('.cd-back')?.click()`)
    await sleep(300)
    add('返回课表', !(await cdp.evaluate(`Boolean(document.querySelector('.cd-sheet'))`)), '详情已关闭')

    // 空资料夹直接上传：不是跳资料库挑，而是点「可导入」→ 文件选择器 → 确认后自动挂到这门课
    await cdp.evaluate(`document.querySelectorAll('.tt-block')[1]?.click()`)
    await sleep(500)
    const emptyImport = await cdp.evaluate(`({ label: document.querySelector('.cd-empty-drop b')?.textContent || '', input: Boolean(document.querySelector('.cd-empty-import input[type=file]')) })`)
    add('空资料夹可导入', emptyImport.label === '从手机里面导入文件' && emptyImport.input, `空状态按钮「${emptyImport.label}」，文件输入 ${emptyImport.input ? '在' : '缺失'}`)
    await cdp.evaluate(`(() => {
      const input = document.querySelector('.cd-empty-import input[type=file]')
      const transfer = new DataTransfer()
      transfer.items.add(new File(['课程资料直传测试'], '鱼类学实验-课件.txt', { type: 'text/plain' }))
      input.files = transfer.files
      input.dispatchEvent(new Event('change', { bubbles: true }))
      return true
    })()`)
    const uploadConfirm = await cdp.evaluate(`(async () => {
      for (let i = 0; i < 80; i += 1) {
        const button = [...document.querySelectorAll('.import-confirm-modal button')].find(item => item.textContent.includes('确认导入'))
        if (button) { button.click(); return 'CONFIRMED' }
        await new Promise(resolve => setTimeout(resolve, 100))
      }
      return 'NO_MODAL'
    })()`)
    const uploaded = await waitUntil(async () => {
      const state = await cdp.evaluate(`({ items: document.querySelectorAll('.cd-list .cd-item').length, title: document.querySelector('.cd-list .cd-item b')?.textContent || '' })`)
      return state.items > 0 ? state : null
    }, { timeout: 12000, label: '直传后资料夹落库' }).catch(error => ({ error }))
    add('直传后自动进资料夹', !uploaded.error && uploaded.items === 1 && uploaded.title.includes('鱼类学实验-课件'), uploaded.error ? uploaded.error.message.slice(0, 120) : `确认 ${uploadConfirm}，资料夹 ${uploaded.items} 条：${uploaded.title}`)
    await cdp.evaluate(`document.querySelector('.cd-back')?.click()`)
    await sleep(300)

    add('控制台无错误', errors.length === 0, errors.slice(0, 2).join(' | ') || '0 errors')
  } finally {
    try { cdp?.close?.() } catch {}
    try { chrome?.kill() } catch {}
    try { preview.kill() } catch {}
  }
  const passed = checks.filter(item => item.ok).length
  process.stdout.write(`\n${passed === checks.length ? 'PASS' : 'FAIL'}  ${passed}/${checks.length} 项通过\n`)
  if (passed !== checks.length) process.exitCode = 1
}

async function evaluateText(cdp, text, scope = '') {
  await cdp.evaluate(`(() => { const root = ${scope ? `document.querySelector(${JSON.stringify(scope)})` : 'document'}; const b = [...(root?.querySelectorAll('button') || [])].find(x => x.textContent.trim().startsWith(${JSON.stringify(text)})); if (b) b.click(); return Boolean(b) })()`)
}

await main()
