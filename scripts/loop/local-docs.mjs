#!/usr/bin/env node
/**
 * 「手机里的文档」弹层门禁：多选 / 主流格式优先 / 格式筛选 / 搜索 / 导入落点。
 * 2026-12-09 用户报：只能单选、第一个是小众格式、没有 PDF/Word 分类、没有搜索。
 * 用法：node scripts/loop/local-docs.mjs（需要先 npm run build，读仓库根 dist）
 */
import { spawn } from 'node:child_process'
import { mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { launchChrome, waitForPage, connectCdp } from './cdp.mjs'

const ROOT = process.cwd()
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms))
const outDir = join(ROOT, 'output', 'local-docs')

async function waitHttp(url, timeout = 20000) {
  const deadline = Date.now() + timeout
  while (Date.now() < deadline) {
    try { const response = await fetch(url); if (response.ok) return true } catch {}
    await sleep(500)
  }
  throw new Error('预览服务没起来')
}

async function main() {
  mkdirSync(outDir, { recursive: true })
  const checks = []
  const add = (name, ok, detail) => { checks.push({ name, ok: Boolean(ok), detail }); process.stdout.write(`${ok ? '✓' : '✗'} ${name}：${detail}\n`) }
  const port = 4203
  const chromePort = 9351
  const preview = spawn('npx', ['vite', 'preview', '--host', '127.0.0.1', '--port', String(port), '--strictPort'], { cwd: ROOT, shell: true, stdio: 'ignore' })
  let chrome = null
  let cdp = null
  try {
    await waitHttp(`http://127.0.0.1:${port}/`)
    const launched = launchChrome({ chromePath: process.env.CHROME || 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe', port: chromePort, url: `http://127.0.0.1:${port}/`, width: 420, height: 860 })
    chrome = launched.child
    const page = await waitForPage(chromePort, { timeout: 20000 })
    cdp = await connectCdp(page.webSocketDebuggerUrl)
    await cdp.send('Runtime.enable')
    await sleep(1200)
    const clickText = text => cdp.evaluate(`(() => { const b = [...document.querySelectorAll('button')].find(x => x.textContent.trim() === ${JSON.stringify(text)} || x.getAttribute('aria-label') === ${JSON.stringify(text)}); if (b) b.click(); return Boolean(b) })()`)
    await clickText('知道了').catch(() => false)

    // 假文件集：故意让 snb.db 排在最后但扫盘顺序在最前，验证「主流格式优先」
    await cdp.evaluate(`(() => {
      const now = Date.now()
      window.__importedPaths = null
      window.LocalFiles = {
        hasAccess: () => true,
        requestAccess: () => {},
        scan: () => window.__localDocs(JSON.stringify([
          { name: 'snb.db', path: '/sdcard/snb.db', size: 1024, mtime: now - 9000, ext: 'db' },
          { name: '随手记.txt', path: '/sdcard/随手记.txt', size: 2048, mtime: now - 8000, ext: 'txt' },
          { name: '实验报告.docx', path: '/sdcard/实验报告.docx', size: 3072, mtime: now - 7000, ext: 'docx' },
          { name: '成绩单.xlsx', path: '/sdcard/成绩单.xlsx', size: 4096, mtime: now - 6000, ext: 'xlsx' },
          { name: '课表.pdf', path: '/sdcard/课表.pdf', size: 5120, mtime: now - 5000, ext: 'pdf' },
          { name: '旧讲义.PDF', path: '/sdcard/旧讲义.PDF', size: 6144, mtime: now - 4000, ext: 'PDF' },
          { name: '照片.jpg', path: '/sdcard/照片.jpg', size: 7168, mtime: now - 3000, ext: 'jpg' },
        ]), false),
        importPaths: paths => { window.__importedPaths = paths },
      }
      return true
    })()`)
    await clickText('导入资料')
    await sleep(500)
    if (!(await clickText('手机里的文档'))) throw new Error('导入菜单里没有「手机里的文档」')
    await sleep(400)
    const opened = await cdp.evaluate(`Boolean(document.querySelector('.local-docs-menu'))`)
    add('弹层打开', opened, opened ? '点「手机里的文档」直接出列表' : '没出现弹层')

    const firstRow = await cdp.evaluate(`document.querySelector('.local-docs-list b')?.textContent || ''`)
    add('主流格式排第一', /\.pdf$/i.test(firstRow), `列表第一个：${firstRow || '(空)'}`)

    const tabNames = await cdp.evaluate(`[...document.querySelectorAll('.local-docs-tabs button')].map(b => b.textContent)`)
    add('格式分栏齐全', ['全部', 'PDF', 'Word', '表格/PPT', '其他'].every(name => tabNames.some(text => text.startsWith(name))), `分栏：${tabNames.join(' / ')}`)

    await cdp.evaluate(`[...document.querySelectorAll('.local-docs-tabs button')].find(b => b.textContent.startsWith('PDF'))?.click()`)
    await sleep(300)
    const pdfRows = await cdp.evaluate(`[...document.querySelectorAll('.local-docs-list b')].map(b => b.textContent)`)
    add('只看 PDF', pdfRows.length === 2 && pdfRows.every(name => /\.pdf$/i.test(name)), `${pdfRows.length} 个：${pdfRows.join(', ')}`)

    await cdp.evaluate(`[...document.querySelectorAll('.local-docs-tabs button')].find(b => b.textContent.startsWith('全部'))?.click()`)
    await sleep(200)
    await cdp.evaluate(`(() => { const input = document.querySelector('.local-docs-search input'); const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set; setter.call(input, '报告'); input.dispatchEvent(new Event('input', { bubbles: true })); return true })()`)
    await sleep(300)
    const searched = await cdp.evaluate(`[...document.querySelectorAll('.local-docs-list b')].map(b => b.textContent)`)
    add('搜索文件名', searched.length === 1 && searched[0].includes('报告'), `${searched.length} 个：${searched.join(', ')}`)
    await cdp.evaluate(`document.querySelector('.local-docs-search button')?.click()`)
    await sleep(200)

    await cdp.evaluate(`(() => { const rows = [...document.querySelectorAll('.local-docs-list button')].slice(0, 2); rows.forEach(row => row.click()); return rows.length })()`)
    await sleep(300)
    const footer = await cdp.evaluate(`document.querySelector('.local-docs-footer .button-primary')?.textContent || ''`)
    add('支持多选', /（2）/.test(footer), `底部按钮：${footer.trim() || '(空)'}`)

    await cdp.evaluate(`document.querySelector('.local-docs-footer .button-primary')?.click()`)
    await sleep(400)
    const imported = await cdp.evaluate(`window.__importedPaths ? JSON.parse(window.__importedPaths) : null`)
    add('导入选中两项', Array.isArray(imported) && imported.length === 2, `原生收到：${JSON.stringify(imported)}`)
    const closed = await cdp.evaluate(`Boolean(document.querySelector('.local-docs-menu'))`)
    add('导入后关弹层', !closed, closed ? '弹层还开着' : '已关闭')
  } finally {
    try { cdp?.close?.() } catch {}
    try { chrome?.kill() } catch {}
    try { preview.kill() } catch {}
  }
  const passed = checks.filter(item => item.ok).length
  process.stdout.write(`\n${passed === checks.length ? 'PASS' : 'FAIL'}  ${passed}/${checks.length} 项通过\n`)
  if (passed !== checks.length) process.exitCode = 1
}

await main()
