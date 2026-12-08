/**
 * 真机冒烟循环（Phase 1 反馈环）：专打「白屏 / 渲染成字幕 / 返回不了 / 读旧缓存」这四个症状。
 *
 * 用法：node scripts/loop/device-smoke.mjs [serial] [apkPath]
 *   - 给了 apkPath 就先 install -r（覆盖安装，保留数据，正好复现升级路径）
 *   - 不给就只测当前已装的
 *
 * 判定（任一不满足即红）：
 *   1. 根节点不是 sub-root（渲染成透明字幕 = 用户看到的白屏）
 *   2. 实际加载的主 js == 包内 index.html 引用的 js（命中旧缓存 = 修复不生效）
 *   3. 底部四入口 书架/真题/录音/我 都在（主界面真的画出来了）
 *   4. 进录音页后按系统返回键能回到书架（返回键真的有用）
 *
 * 退出码 0=绿 1=红。截图落 output/loop/device-smoke/。
 */
import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

const ADB = 'D:\\Androidsdk\\platform-tools\\adb.exe'
const ROOT = join(import.meta.dirname, '..', '..')
const OUT = join(ROOT, 'output', 'loop', 'device-smoke')
const PORT = 9400
const PKG = 'com.ziliaoku.app'

const args = process.argv.slice(2)
let serial = args[0] && !args[0].endsWith('.apk') ? args[0] : null
const apk = args.find(a => a.endsWith('.apk')) || null

const adb = (...a) => spawnSync(ADB, serial ? ['-s', serial, ...a] : a, { encoding: 'utf8', timeout: 300000 })
const sleep = ms => new Promise(r => setTimeout(r, ms))
const fail = []
const ok = m => console.log('  ✓ ' + m)
const bad = m => { fail.push(m); console.log('  ✗ ' + m) }

// 期望的主 js：从真正会被打进 APK 的 index.html 里读（E 盘打包目录）
// 旧的 src-tauri/gen/android/app/src/main/assets 已被 build.gradle.kts 的 setSrcDirs 换掉，
// 那里躺着的是历史文件，读它只会误判「WebView 命中旧缓存」。
const assetsHtml = readFileSync('E:/zlk-build/android-assets/index.html', 'utf8')
const expectedJs = (assetsHtml.match(/index-[A-Za-z0-9_-]+\.js/) || [])[0]

if (!serial) {
  const list = adb('devices').stdout.split(/\r?\n/).filter(l => /^\S+\s+device\b/.test(l.trim()))
  if (!list.length) { console.log('RED: 没有已连接设备'); process.exit(1) }
  serial = list[0].trim().split(/\s+/)[0]
}
console.log('设备 ' + serial + (apk ? '，覆盖安装 ' + apk.split('\\').pop() : '，测已装版本'))

if (apk) {
  const inst = adb('install', '-r', '-g', apk)
  if (!/Success/.test(inst.stdout + inst.stderr)) { console.log('RED: 安装失败\n' + (inst.stdout + inst.stderr)); process.exit(1) }
  ok('安装成功')
}

// 冷启
adb('shell', 'am', 'force-stop', PKG)
await sleep(800)
adb('shell', 'am', 'start', '-n', PKG + '/.MainActivity')
await sleep(8000)

// 找 pid + devtools socket，重试几次
let pid = null
for (let i = 0; i < 6; i++) {
  pid = (adb('shell', 'pidof', PKG).stdout || '').trim()
  if (pid) break
  await sleep(1500)
}
if (!pid) { console.log('RED: 应用进程没起来'); process.exit(1) }
adb('forward', '--remove-all')
adb('forward', 'tcp:' + PORT, 'localabstract:webview_devtools_remote_' + pid)
await sleep(800)

let pages
try { pages = await (await fetch(`http://127.0.0.1:${PORT}/json`)).json() }
catch { console.log('RED: 连不上 WebView DevTools（socket 没起）'); process.exit(1) }
const page = pages.find(p => p.type === 'page' && p.webSocketDebuggerUrl)
if (!page) { console.log('RED: 没有可调试页面'); process.exit(1) }

const ws = new WebSocket(page.webSocketDebuggerUrl)
let mid = 0
const pending = new Map()
const exceptions = []
ws.addEventListener('message', ev => {
  const m = JSON.parse(ev.data)
  if (m.id && pending.has(m.id)) { pending.get(m.id)(m); pending.delete(m.id); return }
  if (m.method === 'Runtime.exceptionThrown') exceptions.push((m.params.exceptionDetails.exception?.description || m.params.exceptionDetails.text || '').slice(0, 200))
})
const send = (method, params = {}) => new Promise(res => { const id = ++mid; pending.set(id, res); ws.send(JSON.stringify({ id, method, params })) })
const ev = async expr => (await send('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: true })).result?.result?.value
await new Promise(r => ws.addEventListener('open', r))
await send('Runtime.enable')
await sleep(400)

// 关掉版本自检 / 更新弹窗，别挡着断言
await ev(`(() => { for (const sel of ['.selfcheck-modal .button-primary', '.update-modal .button-primary']) { const b = document.querySelector(sel); if (b) b.click() } return true })()`)
await sleep(600)

mkdirSync(OUT, { recursive: true })
const shot = name => {
  adb('shell', 'screencap', '-p', '/sdcard/zlk-smoke.png')
  const r = adb('exec-out', 'cat', '/sdcard/zlk-smoke.png')
  // exec-out 在 windows 上可能掺 \\r，用 shell+pull 更稳
  adb('pull', '/sdcard/zlk-smoke.png', join(OUT, name))
}

// —— 断言 1/2/3：渲染 + 缓存 + 四入口 ——
const state = await ev(`JSON.stringify({
  rootClass: document.querySelector('#root > div')?.className || null,
  js: (document.scripts[0]?.src || '').split('/').pop(),
  tabs: [...document.querySelectorAll('.mobile-tabbar button, .mobile-tabbar a')].map(b => b.textContent.trim()),
  textLen: document.body.innerText.trim().length
})`)
const s = JSON.parse(state)
console.log('现场：', state)
shot('01-home.png')

if (s.rootClass === 'sub-root') bad('根节点是 sub-root：整个 App 被渲染成透明字幕（白屏根因）')
else ok('根节点是主界面 ' + s.rootClass)

if (expectedJs && s.js !== expectedJs) bad(`加载的是旧 js ${s.js}，包内应为 ${expectedJs}（WebView 命中旧缓存）`)
else ok('主 js 与包内一致 ' + s.js)

const want = ['书架', '真题', '录音', '我']
const gotTabs = want.every(t => s.tabs.some(x => x.includes(t)))
if (!gotTabs) bad('底部四入口不全：' + JSON.stringify(s.tabs))
else ok('四入口齐全 ' + s.tabs.join('/'))

if (s.textLen < 20) bad('页面几乎没有文字（疑似白屏），textLen=' + s.textLen)
else ok('页面有内容 textLen=' + s.textLen)

// —— 断言 4：返回键 ——
await ev(`(() => { const b = [...document.querySelectorAll('.mobile-tabbar button, .mobile-tabbar a')].find(x => x.textContent.includes('录音')); if (b) b.click(); return Boolean(b) })()`)
await sleep(1500)
const inRecorder = await ev(`Boolean(document.querySelector('.recorder-page'))`)
if (!inRecorder) bad('点录音没进录音页（导航本身有问题）')
else {
  ok('进了录音页')
  shot('02-recorder.png')
  adb('shell', 'input', 'keyevent', '4')
  await sleep(1500)
  const backHome = await ev(`!document.querySelector('.recorder-page') && Boolean(document.querySelector('.mobile-tabbar'))`)
  if (!backHome) bad('按返回键没从录音页回到书架（返回失效）')
  else { ok('返回键有效：录音页 → 书架'); shot('03-back.png') }
}

if (exceptions.length) console.log('页面异常（参考）：\n' + exceptions.join('\n'))
ws.close()
console.log(fail.length ? `\nRED：${fail.length} 项不达标` : '\nGREEN：启动 / 渲染 / 缓存 / 返回 全部通过')
process.exit(fail.length ? 1 : 0)
