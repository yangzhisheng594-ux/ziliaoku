/**
 * 自动巡检（找错机）：真 Chrome 走一遍全部主流程，把「看得见的错」全抓出来。
 *
 * 抓什么：
 *   1) 控制台 error / 未捕获异常 / 未处理的 Promise 拒绝
 *   2) 页面出现 U+FFFD（乱码替换符）、或阅读区把二进制打进 <pre>
 *   3) 各入口白屏：没有可见文字、没有任何按钮
 *   4) 关键控件不见了：底部四个入口、导入入口、录音开始按钮、回收站恢复按钮
 *   5) 导入→打开→删除→回收站→恢复 全链路是否真的能走通
 *
 * 输出：output/patrol/report.json + report.md + 截图。有错退出码 1。
 */
import { spawn } from 'node:child_process'
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { launchChrome, waitForPage, connectCdp } from './cdp.mjs'

const ROOT = process.cwd()
const OUT = join(ROOT, 'output', 'patrol')
mkdirSync(OUT, { recursive: true })

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms))

const PNG_1X1 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=='

const findings = []
const add = (level, area, message, evidence = '') => findings.push({ level, area, message, evidence })

function killTree(child) {
  if (!child) return
  try {
    if (process.platform === 'win32' && child.pid) spawn('taskkill', ['/pid', String(child.pid), '/T', '/F'], { windowsHide: true })
    else child.kill('SIGKILL')
  } catch { /* 已退 */ }
}

async function waitHttp(url, timeout = 30000) {
  const deadline = Date.now() + timeout
  while (Date.now() < deadline) {
    try { const response = await fetch(url); if (response.ok) return true } catch { /* 还没起 */ }
    await sleep(300)
  }
  throw new Error(`预览服务 ${url} 未就绪`)
}

const previewPort = Number(process.env.PATROL_PORT || 4200)
const chromePort = previewPort + 1
// 手机和桌面两套布局差得很多，两边都要能走通
const width = Number(process.env.PATROL_WIDTH || 430)
const height = Number(process.env.PATROL_HEIGHT || (width > 900 ? 900 : 900))
const preview = spawn('npx', ['vite', 'preview', '--host', '127.0.0.1', '--port', String(previewPort), '--strictPort'], { cwd: ROOT, shell: true, stdio: 'ignore' })
let chrome = null
let cdp = null

try {
  await waitHttp(`http://127.0.0.1:${previewPort}/`)
  const launched = launchChrome({
    chromePath: 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
    port: chromePort,
    url: `http://127.0.0.1:${previewPort}/`,
    width,
    height,
    extraArgs: ['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream', '--autoplay-policy=no-user-gesture-required'],
  })
  chrome = launched.child
  const page = await waitForPage(chromePort, { timeout: 20000 })
  cdp = await connectCdp(page.webSocketDebuggerUrl)
  await cdp.send('Runtime.enable')
  await cdp.send('Log.enable')
  await cdp.send('Page.enable')

  // 控制台与异常，一律记成证据；页面自身允许的噪音（如 sidecar 未启动）单独过滤
  const noise = /127\.0\.0\.1:39743|ERR_CONNECTION_REFUSED|favicon|Download the React DevTools|preload/i
  cdp.on('Runtime.consoleAPICalled', params => {
    if (params.type !== 'error' && params.type !== 'assert') return
    const text = (params.args || []).map(arg => arg.value ?? arg.description ?? '').join(' ')
    if (noise.test(text)) return
    add('error', 'console', text.slice(0, 300))
  })
  cdp.on('Runtime.exceptionThrown', params => {
    const detail = params.exceptionDetails
    const text = `${detail.text || ''} ${detail.exception?.description || ''}`.trim()
    if (noise.test(text)) return
    add('error', 'exception', text.slice(0, 400))
  })

  const snapshot = async label => {
    const state = await cdp.evaluate(`(() => {
      const body = document.body.innerText || ''
      const root = document.querySelector('#root')
      const buttons = document.querySelectorAll('button').length
      const bad = (body.match(/\\uFFFD/g) || []).length
      return { textLength: body.trim().length, buttons, rootChildren: root ? root.children.length : 0, bad, head: body.slice(0, 120) }
    })()`)
    if (state.rootChildren === 0) add('error', label, '页面白屏：根节点没有内容')
    if (state.textLength < 20) add('error', label, `页面几乎没有文字（${state.textLength} 字）`)
    if (state.buttons === 0) add('error', label, '页面没有任何按钮，交互可能挂了')
    if (state.bad > 0) add('error', label, `页面出现 ${state.bad} 个乱码替换符`)
    return state
  }

  // 文案常是「最近删除 + 小字说明」，也可能只有 aria-label（纯图标按钮），三种都认
  const clickText = async text => cdp.evaluate(`(() => {
    const all = [...document.querySelectorAll('button, a')]
    const exact = all.find(item => item.textContent.trim() === ${JSON.stringify(text)})
    if (exact) { exact.click(); return true }
    const aria = all.find(item => item.getAttribute('aria-label') === ${JSON.stringify(text)})
    if (aria) { aria.click(); return true }
    const loose = all.find(item => item.textContent.includes(${JSON.stringify(text)}))
    if (loose) { loose.click(); return true }
    return false
  })()`)

  const mounted = await (async () => {
    for (let i = 0; i < 60; i += 1) {
      if (await cdp.evaluate(`Boolean(document.querySelector('input[type=file]'))`)) return true
      await sleep(300)
    }
    return false
  })()
  if (!mounted) add('error', '启动', '20 秒内没挂载出导入入口')
  await sleep(800)
  await cdp.screenshot(join(OUT, '01-书架.png'))
  await snapshot('书架')

  // 首次启动的更新日志弹窗，必须能关掉
  if (await clickText('知道了')) await sleep(600)
  else add('warn', '更新日志', '首启没有看到「知道了」按钮（可能已关过）')

  // 1) 导入：三份文件（故意都报成 octet-stream，模拟安卓相册）
  const files = [
    { name: '巡检-照片.png', type: 'application/octet-stream', b64: PNG_1X1 },
    { name: '巡检-笔记.txt', type: 'text/plain', b64: Buffer.from('第一行\n第二行：这是巡检用的纯文本。\n').toString('base64') },
    { name: '巡检-数据.csv', type: 'application/octet-stream', b64: Buffer.from('名称,数量\n苹果,3\n香蕉,5\n').toString('base64') },
  ]
  const injected = await cdp.evaluate(`(() => {
    const input = document.querySelector('input[type=file]')
    if (!input) return 'NO_INPUT'
    const transfer = new DataTransfer()
    for (const item of ${JSON.stringify(files)}) {
      const binary = atob(item.b64)
      const bytes = new Uint8Array(binary.length)
      for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i)
      transfer.items.add(new File([bytes], item.name, { type: item.type }))
    }
    input.files = transfer.files
    input.dispatchEvent(new Event('change', { bubbles: true }))
    return transfer.files.length
  })()`)
  if (injected === 'NO_INPUT') add('error', '导入', '找不到 file input，导入入口不可用')

  // 1.0 起多一步「导入前授权确认」，脚本也得像真人一样点掉
  const confirmed = await cdp.evaluate(`(async () => {
    for (let i = 0; i < 60; i += 1) {
      const button = [...document.querySelectorAll('.import-confirm-modal button')].find(item => item.textContent.includes('确认导入'))
      if (button) { button.click(); return 'CONFIRMED' }
      await new Promise(resolve => setTimeout(resolve, 100))
    }
    return 'NO_MODAL'
  })()`)
  if (confirmed === 'NO_MODAL') add('error', '导入', '导入确认弹窗没出现')

  let tiles = 0
  for (let i = 0; i < 40; i += 1) {
    tiles = await cdp.evaluate(`document.querySelectorAll('.document-tile').length`)
    if (tiles >= files.length) break
    await sleep(400)
  }
  if (tiles < files.length) add('error', '导入', `只导入成功 ${tiles}/${files.length} 份`, '检查 hash 去重/写入是否把不同文件当成重复')
  await cdp.screenshot(join(OUT, '02-导入后.png'))

  // 2) 逐个打开：每条都要能进阅读页并且有内容
  const views = ['巡检-照片.png', '巡检-笔记.txt', '巡检-数据.csv']
  for (const name of views) {
    const opened = await cdp.evaluate(`(() => {
      const tile = [...document.querySelectorAll('.document-tile')].find(item => item.querySelector('b')?.getAttribute('title') === ${JSON.stringify(name)})
      if (!tile) return false
      tile.click()
      return true
    })()`)
    if (!opened) { add('error', '阅读', `${name} 在书架里找不到，打不开`); continue }
    await sleep(1000)
    const view = await cdp.evaluate(`(() => {
      const content = document.querySelector('.reader-content')
      const image = content?.querySelector('img')
      const pre = content?.querySelector('pre')
      const text = content?.innerText || ''
      return { hasImage: Boolean(image), width: image?.naturalWidth || 0, hasPre: Boolean(pre), text: text.slice(0, 100), bad: (text.match(/\\uFFFD/g) || []).length, length: text.trim().length }
    })()`)
    const isImage = name.endsWith('.png')
    if (isImage && !(view.hasImage && view.width > 0)) add('error', '阅读', `${name} 没有渲染成图片（宽 ${view.width}），用户会看到空白或乱码`)
    if (!isImage && view.length < 2) add('error', '阅读', `${name} 打开后没有文字`)
    if (view.bad > 0) add('error', '阅读', `${name} 出现乱码字符 ${view.bad} 个`)
    if (!isImage && view.hasPre && /[\u0000-\u0008\u000e-\u001f]/.test(view.text)) add('error', '阅读', `${name} 把二进制打进了文本区`)
    await cdp.screenshot(join(OUT, `03-阅读-${name.replace(/[^\w.]/g, '_')}.png`))
    await cdp.evaluate(`document.querySelector('.reader-topbar button[aria-label="返回"]')?.click()`)
    await sleep(700)
  }

  // 3) 长按菜单 / 星标：收藏按钮必须能点且状态会变
  const starred = await cdp.evaluate(`(() => {
    const star = document.querySelector('.document-star')
    if (!star) return 'NO_STAR'
    star.click()
    return 'ok'
  })()`)
  if (starred === 'NO_STAR') add('error', '书架', '资料卡片上没有收藏按钮')
  await sleep(600)
  const starState = await cdp.evaluate(`Boolean(document.querySelector('.document-star.is-starred'))`)
  if (starred === 'ok' && !starState) add('error', '书架', '点了收藏按钮，状态没变成已收藏')

  // 4) 删除 → 回收站 → 恢复
  const target = '巡检-笔记.txt'
  await cdp.evaluate(`(() => {
    const tile = [...document.querySelectorAll('.document-tile')].find(item => item.querySelector('b')?.getAttribute('title') === ${JSON.stringify(target)})
    tile?.click()
  })()`)
  await sleep(900)
  const trashed = await cdp.evaluate(`(() => {
    const button = document.querySelector('.reader-topbar button[aria-label="移入最近删除"]')
    if (!button) return false
    button.click()
    return true
  })()`)
  if (!trashed) add('error', '删除', '阅读页找不到「移入最近删除」按钮')
  await sleep(800)
  // 删除有二次确认，必须真的点掉，否则等于没删
  const deleteConfirmed = await cdp.evaluate(`(() => {
    const button = [...document.querySelectorAll('.confirm-modal button')].find(item => item.textContent.includes('移入删除'))
    if (!button) return false
    button.click()
    return true
  })()`)
  if (trashed && !deleteConfirmed) add('error', '删除', '点删除后没有出现二次确认，删除链路中断')
  await sleep(1400)
  const stillListed = await cdp.evaluate(`[...document.querySelectorAll('.document-tile b')].some(item => item.getAttribute('title') === ${JSON.stringify(target)})`)
  if (trashed && stillListed) add('error', '删除', `${target} 移入回收站后仍在书架上显示`)

  if (await clickText('我')) await sleep(900)
  const trashEntry = await clickText('最近删除')
  if (!trashEntry) add('warn', '回收站', '「我」页没找到最近删除入口')
  await sleep(900)
  const restored = await cdp.evaluate(`(() => {
    const button = [...document.querySelectorAll('button')].find(item => item.textContent.includes('恢复'))
    if (!button) return false
    button.click()
    return true
  })()`)
  if (trashEntry && !restored) add('error', '回收站', '回收站里没有「恢复」按钮，删掉的资料救不回来')
  await sleep(1200)
  await cdp.screenshot(join(OUT, '04-回收站.png'))
  if (await clickText('书架')) await sleep(900)
  const backOnShelf = await cdp.evaluate(`[...document.querySelectorAll('.document-tile b')].some(item => item.getAttribute('title') === ${JSON.stringify(target)})`)
  if (trashEntry && restored && !backOnShelf) add('error', '回收站', '恢复后资料没有回到书架')

  // 5) 第二轮：搜索 / 视图切换 / 新建书架并归入 / 写笔记 / 长按菜单
  const uiDump = async () => cdp.evaluate(`(() => ({
    labels: [...document.querySelectorAll('button')].map(item => item.getAttribute('aria-label') || item.textContent.trim()).filter(Boolean).slice(0, 40),
    head: (document.body.innerText || '').slice(0, 80),
  }))()`)
  const searchWorked = await cdp.evaluate(`(() => {
    const input = [...document.querySelectorAll('input')].find(item => /搜索/.test(item.placeholder || ''))
    if (!input) return 'NO_SEARCH'
    input.value = '巡检'
    input.dispatchEvent(new Event('input', { bubbles: true }))
    return 'ok'
  })()`)
  if (searchWorked === 'NO_SEARCH') add('error', '搜索', '顶部找不到搜索框')
  await sleep(900)
  const searchCount = await cdp.evaluate(`document.querySelectorAll('.document-tile').length`)
  if (searchWorked === 'ok' && searchCount === 0) add('error', '搜索', '搜索「巡检」一条都搜不到，明明有三份同名资料')
  await cdp.evaluate(`(() => {
    const input = [...document.querySelectorAll('input')].find(item => /搜索/.test(item.placeholder || ''))
    if (input) { input.value = ''; input.dispatchEvent(new Event('input', { bubbles: true })) }
  })()`)
  await sleep(700)

  // 资料工具栏在「资料库 / 分类」页才有，首页是另一种排版，先切过去再验视图切换
  let hasToolbar = await cdp.evaluate(`Boolean(document.querySelector('.collection-toolbar'))`)
  if (!hasToolbar) { await clickText('资料库'); await sleep(900); hasToolbar = await cdp.evaluate(`Boolean(document.querySelector('.collection-toolbar'))`) }
  if (!hasToolbar) { await clickText('分类'); await sleep(900); hasToolbar = await cdp.evaluate(`Boolean(document.querySelector('.collection-toolbar'))`) }
  if (!hasToolbar) add('error', '视图', '资料库/分类页都没有资料工具栏，视图切换整块不见了')
  for (const mode of hasToolbar ? ['网格视图', '列表视图', '封面视图'] : []) {
    const ok = await cdp.evaluate(`(() => {
      const button = document.querySelector('button[aria-label="' + ${JSON.stringify(mode)} + '"]')
      if (!button) return false
      button.click()
      return true
    })()`)
    if (!ok) {
      const dump = await uiDump()
      add('error', '视图', `找不到「${mode}」切换按钮`, `当前按钮：${dump.labels.join('|').slice(0, 240)}；正文：${dump.head}`)
    }
    await sleep(500)
    const visible = await cdp.evaluate(`document.querySelectorAll('.document-tile').length`)
    if (ok && visible === 0) add('error', '视图', `切到「${mode}」后资料全不见了`)
  }

  // 新建书架 → 加入资料 → 书架里能看到
  const createdShelf = await clickText('新建书架')
  if (!createdShelf) {
    const dump = await uiDump()
    add('error', '书架', '找不到「新建书架」按钮', `当前按钮：${dump.labels.join('|').slice(0, 240)}；正文：${dump.head}`)
  }
  await sleep(700)
  const named = await cdp.evaluate(`(() => {
    const input = document.querySelector('.modal input')
    if (!input) return false
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set
    setter.call(input, '巡检书架')
    input.dispatchEvent(new Event('input', { bubbles: true }))
    const submit = [...document.querySelectorAll('.modal button')].find(item => /创建书架|添加/.test(item.textContent))
    if (!submit) return false
    submit.click()
    return true
  })()`)
  if (createdShelf && !named) add('error', '书架', '新建书架弹窗里没有名称输入或确认按钮')
  await sleep(1200)
  const shelfExists = await cdp.evaluate(`[...document.querySelectorAll('button')].some(item => item.textContent.includes('巡检书架'))`)
  if (createdShelf && named && !shelfExists) add('error', '书架', '新建的书架没有出现在列表里')

  // 写笔记：打开资料 → 写笔记 → 保存 → 侧栏能看到
  await cdp.evaluate(`(() => {
    const tile = document.querySelector('.document-tile')
    tile?.click()
  })()`)
  await sleep(900)
  const noteOpened = await cdp.evaluate(`(() => {
    const button = [...document.querySelectorAll('button')].find(item => /写笔记/.test(item.textContent))
    if (!button) return false
    button.click()
    return true
  })()`)
  if (!noteOpened) add('error', '笔记', '阅读页找不到「写笔记」')
  await sleep(700)
  const noteSaved = await cdp.evaluate(`(() => {
    const title = document.querySelector('.note-title-input')
    const body = document.querySelector('.note-content-input')
    if (!title || !body) return false
    const setTitle = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set
    const setBody = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set
    setTitle.call(title, '巡检笔记')
    title.dispatchEvent(new Event('input', { bubbles: true }))
    setBody.call(body, '这是一条巡检写入的笔记。')
    body.dispatchEvent(new Event('input', { bubbles: true }))
    const save = [...document.querySelectorAll('.modal-footer button')].find(item => /保存/.test(item.textContent))
    if (!save) return false
    save.click()
    return true
  })()`)
  if (noteOpened && !noteSaved) add('error', '笔记', '笔记弹窗缺少标题/正文/保存按钮')
  await sleep(1200)
  // 笔记要能在「我 → 我的笔记」里查到，也要能在这个资料的阅读侧栏里看到
  await clickText('我')
  await sleep(800)
  const notesPage = await clickText('我的笔记')
  if (!notesPage) add('error', '笔记', '「我」页找不到我的笔记入口')
  await sleep(900)
  const noteVisible = await cdp.evaluate(`(document.body.innerText || '').includes('巡检笔记')`)
  if (noteSaved && !noteVisible) add('error', '笔记', '保存的笔记在「我的笔记」里看不到')
  await clickText('书架')
  await sleep(700)
  // 侧栏：打开这份资料，侧栏必须列出刚写的笔记
  await cdp.evaluate(`(() => {
    const tile = document.querySelector('.document-tile')
    tile?.click()
  })()`)
  await sleep(900)
  const sidebarNote = await cdp.evaluate(`(document.querySelector('.reader-inspector')?.textContent || '').includes('巡检笔记') || (document.querySelector('.reader-note-list')?.textContent || '').includes('巡检笔记')`)
  if (noteSaved && !sidebarNote) add('error', '笔记', '阅读页侧栏没有显示这份资料的笔记')
  await cdp.evaluate(`document.querySelector('.reader-topbar button[aria-label="返回"]')?.click()`)
  await sleep(800)

  // 长按菜单：右键（桌面等价长按）必须弹菜单
  await cdp.evaluate(`(() => {
    const tile = document.querySelector('.document-tile')
    if (!tile) return false
    const rect = tile.getBoundingClientRect()
    tile.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, clientX: rect.left + 20, clientY: rect.top + 20 }))
    return true
  })()`)
  await sleep(700)
  const menuShown = await cdp.evaluate(`Boolean(document.querySelector('.tile-menu, .context-menu, [class*="menu"]'))`)
  if (!menuShown) add('error', '书架', '长按资料没有弹出操作菜单')
  await cdp.evaluate(`document.body.dispatchEvent(new MouseEvent('mousedown', { bubbles: true })); document.body.click()`)
  await sleep(500)

  // 6) 四个入口逐个点，任何一页白屏都算错
  for (const [label, shot] of [['真题', '05-真题.png'], ['录音', '06-录音.png'], ['我', '07-我.png'], ['书架', '08-书架.png']]) {
    const ok = await clickText(label)
    if (!ok) { add('error', '导航', `底部入口「${label}」点不到`); continue }
    await sleep(1000)
    await snapshot(`导航-${label}`)
    await cdp.screenshot(join(OUT, shot))
  }

  // 6) 录音必须真的能开始
  if (await clickText('录音')) {
    await sleep(900)
    const started = await cdp.evaluate(`(() => {
      const button = [...document.querySelectorAll('button')].find(item => item.textContent.includes('开始录音'))
      if (!button) return false
      button.click()
      return true
    })()`)
    if (!started) add('error', '录音', '录音页没有「开始录音」按钮')
    await sleep(3500)
    const live = await cdp.evaluate(`(() => ({
      timer: document.querySelector('.live-timer')?.textContent || '',
      occupying: /占用|被其他应用/.test(document.body.innerText),
      error: document.querySelector('.rain-error')?.textContent || '',
    }))()`)
    if (started && !/00:0[1-9]|00:[1-5][0-9]|0[1-9]:/.test(live.timer)) add('error', '录音', `录音没有开始计时（${live.timer || '无计时'}）`)
    if (live.occupying) add('error', '录音', '录音页仍出现「占用」字样，用户会以为坏了')
    if (live.error) add('error', '录音', `录音页报错：${live.error}`)
    await cdp.screenshot(join(OUT, '09-录音中.png'))
  }
} finally {
  cdp?.close()
  killTree(chrome)
  killTree(preview)
}

const errors = findings.filter(item => item.level === 'error')
const warns = findings.filter(item => item.level === 'warn')
const report = { at: new Date().toISOString(), errors: errors.length, warnings: warns.length, findings }
writeFileSync(join(OUT, 'report.json'), `${JSON.stringify(report, null, 2)}\n`, 'utf8')
const lines = [
  `# 巡检报告 ${report.at}`,
  '',
  `- 错误：${errors.length}`,
  `- 警告：${warns.length}`,
  '',
  '## 错误',
  errors.length ? errors.map(item => `- [${item.area}] ${item.message}${item.evidence ? `（${item.evidence}）` : ''}`).join('\n') : '- 无',
  '',
  '## 警告',
  warns.length ? warns.map(item => `- [${item.area}] ${item.message}`).join('\n') : '- 无',
  '',
]
writeFileSync(join(OUT, 'report.md'), lines.join('\n'), 'utf8')
console.log(lines.join('\n'))
process.exit(errors.length ? 1 : 0)
