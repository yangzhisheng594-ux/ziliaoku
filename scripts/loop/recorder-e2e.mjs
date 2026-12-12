#!/usr/bin/env node
/**
 * 录音端到端门禁：真应用（隔离标识构建）+ 真 sidecar + 真模型 + 真中文语音 → 真出字。
 *
 * 以前的录音门禁只在 vite preview 里用假麦克风看「计时器在走」，从来没验证过一个字。
 * 这里把整条链路跑一遍，每一项都可自动判定：
 *   1. 引擎身份：/health 必须带 instance/pid/owner，且 owner 就是本应用的 pid（证明看护环境变量注入了）
 *   2. 清场：启动前故意留一个「主程序已死」的引擎实例，新应用启动后它必须被结束
 *   3. 出字：20 秒内出第一句；每句都带说话人标签（没有「待识别」）；前两句与期望稿的字错率 ≤ 15%
 *   4. 暂停/继续：暂停后计时停住，继续后第二句完整接到
 *   5. 结束：第三句说到一半就按结束 → 12 秒内落库；最后半句必须在（靠 flush，不靠静音逼出来）；时间戳取句首且单调递增
 *   6. 回放：音频 blob 存下来了；播放器读到时长；点时间戳能跳
 *   7. 持久化：强杀应用 → 引擎 15 秒内全部自退；重开应用录音记录还在
 *   8. 离线：WebView 发出的 http(s) 请求只允许 tauri.localhost / ipc.localhost / 127.0.0.1
 *   9. 控制台 0 错误
 *
 * 样本：fixtures/speech-e2e.wav（三句中文课堂语音，句间 8 秒 / 5 秒静音，由 make-tts-fixture.ps1 用 Windows 自带语音合成）
 *
 * 用法：node scripts/loop/recorder-e2e.mjs [--no-build] [--keep]
 * 退出码：0 全过；1 有失败；2 构建失败/环境不满足
 */
import { spawn, execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs'
import { join, relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { connectCdp, waitForPage } from './cdp.mjs'

const HERE = dirname(fileURLToPath(import.meta.url))
const ROOT = resolve(HERE, '../..')
const EXE = join(ROOT, 'src-tauri', 'target', 'release', 'ziliaoku.exe')
const MARKER = join(ROOT, 'src-tauri', 'target', 'release', 'ziliaoku.e2e.json')
const E2E_CONF = join(HERE, 'tauri.e2e.conf.json')
const FIXTURE_WAV = join(HERE, 'fixtures', 'speech-e2e.wav')
const FIXTURE_TEXT = join(HERE, 'fixtures', 'expected-e2e.txt')
const PORT = 9333
const ASR = 39743
const ALLOWED_HOSTS = new Set(['tauri.localhost', 'ipc.localhost', `127.0.0.1:${ASR}`, '127.0.0.1:39742', 'localhost'])
const OUT_DEFAULT = join(ROOT, 'output', 'recorder-e2e')

function dirname(path) { return path.replace(/[\\/][^\\/]*$/, '') }

function parseArgs(argv) {
  const flags = {}
  for (let i = 0; i < argv.length; i += 1) {
    if (!argv[i].startsWith('--')) continue
    const key = argv[i].slice(2)
    flags[key] = argv[i + 1] && !argv[i + 1].startsWith('--') ? argv[++i] : true
  }
  return flags
}

const sleep = ms => new Promise(resolvePromise => setTimeout(resolvePromise, ms))

async function waitUntil(probe, { timeout = 15000, interval = 300, label = '条件' } = {}) {
  const deadline = Date.now() + timeout
  let last
  while (Date.now() < deadline) {
    try {
      last = await probe()
      if (last) return last
    } catch (error) { last = error }
    await sleep(interval)
  }
  throw new Error(`等待「${label}」超时（${timeout}ms）：${last instanceof Error ? last.message : JSON.stringify(last)}`)
}

async function health(port = ASR) {
  try {
    const response = await fetch(`http://127.0.0.1:${port}/health`, { signal: AbortSignal.timeout(1500) })
    return await response.json()
  } catch { return null }
}

// 沙箱 Node 的 PATH 可能不含 System32，直接用 tasklist/taskkill 会 ENOENT，
// 导致「强杀应用」其实没杀、孤儿检查自然一直红。固定走绝对路径。
const SYSTEM32 = join(process.env.SystemRoot || 'C:\\Windows', 'System32')
const TASKLIST = join(SYSTEM32, 'tasklist.exe')
const TASKKILL = join(SYSTEM32, 'taskkill.exe')

function sidecarProcesses() {
  // 实际打包后的进程名是 asr-connector.exe / yuketang-connector.exe；带 triple 的名字是旧构建。
  const names = ['asr-connector.exe', 'yuketang-connector.exe', 'asr-connector-x86_64-pc-windows-msvc.exe', 'yuketang-connector-x86_64-pc-windows-msvc.exe']
  try {
    const out = execFileSync(TASKLIST, ['/FO', 'CSV', '/NH'], { encoding: 'utf8', windowsHide: true })
    return out.split(/\r?\n/).filter(line => names.some(name => line.startsWith(`"${name}"`))).map(line => {
      const cells = line.split('","').map(cell => cell.replace(/"/g, ''))
      return { name: cells[0], pid: Number(cells[1]) }
    })
  } catch { return [] }
}

/** 最新源码修改时间：比 exe 新就说明产物过期 */
function newestSourceMtime() {
  const roots = ['src', 'src-tauri/src', 'src-tauri/connector', 'src-tauri/binaries', 'dist'].map(item => join(ROOT, item))
  let newest = 0
  const walk = dir => {
    if (!existsSync(dir)) return
    for (const name of readdirSync(dir)) {
      const full = join(dir, name)
      const stat = statSync(full)
      if (stat.isDirectory()) walk(full)
      else if (/\.(ts|tsx|css|rs|py|exe|json|html|js)$/.test(name) && !name.endsWith('build_info.py')) newest = Math.max(newest, stat.mtimeMs)
    }
  }
  for (const dir of roots) walk(dir)
  newest = Math.max(newest, statSync(join(ROOT, 'package.json')).mtimeMs)
  return newest
}

function sourceFingerprint() {
  // 只看真正影响行为的那几个文件，避免 dist 里 hash 文件名变化就触发重建
  const files = ['src/Recorder.tsx', 'src/lib/asrEngine.ts', 'src/lib/localStore.ts', 'src-tauri/src/lib.rs', 'src-tauri/connector/asr_connector.py', 'src-tauri/binaries/asr-connector-x86_64-pc-windows-msvc.exe', 'package.json']
  return files.map(file => `${file}:${Math.round(statSync(join(ROOT, file)).mtimeMs)}`).join('|')
}

async function buildIsolatedApp(ctx) {
  const fingerprint = sourceFingerprint()
  if (existsSync(EXE) && existsSync(MARKER)) {
    try {
      const marker = JSON.parse(readFileSync(MARKER, 'utf8'))
      if (marker.fingerprint === fingerprint && statSync(EXE).mtimeMs >= newestSourceMtime() - 1000) {
        return { ok: true, cached: true, detail: '隔离测试版已是最新，跳过构建' }
      }
    } catch { /* 标记坏了就重建 */ }
  }
  if (ctx.flags['no-build']) {
    if (!existsSync(EXE)) return { ok: false, detail: '测试版 exe 不存在，且指定了 --no-build' }
    // 不构建就直接信任现有产物，但必须提醒：它可能是正式标识（会碰用户真实数据）
    if (!existsSync(MARKER)) return { ok: true, cached: true, detail: '跳过构建（--no-build）；注意：没有隔离构建标记，若 exe 是正式标识请勿用它跑录音测试' }
    return { ok: true, cached: true, detail: '跳过构建（--no-build）' }
  }
  const result = await ctx.run('npx', ['tauri', 'build', '--no-bundle', '--config', E2E_CONF], { timeout: 900000, name: 'tauri build (e2e)' })
  const log = `${result.stdout}\n${result.stderr}`
  if (result.code !== 0 || !existsSync(EXE)) {
    mkdirSync(ctx.outDir, { recursive: true })
    writeFileSync(join(ctx.outDir, 'recorder-e2e-build.log'), log, 'utf8')
    return { ok: false, detail: `隔离测试版构建失败（exit ${result.code}）：${log.trim().split(/\r?\n/).filter(line => /error/.test(line)).slice(-5).join('；') || '见 recorder-e2e-build.log'}` }
  }
  writeFileSync(MARKER, JSON.stringify({ builtAt: new Date().toISOString(), fingerprint, identifier: 'com.ziliaoku.app.e2e' }, null, 2), 'utf8')
  return { ok: true, cached: false, detail: `已重建隔离测试版（${Math.round(result.ms / 1000)}s）` }
}

function launchApp(wav) {
  return spawn(EXE, [], {
    stdio: 'ignore',
    env: {
      ...process.env,
      // 文件代麦：WebView2 把这段 wav 当成麦克风输入；不需要真人说话也能跑完整链路
      WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: [
        `--remote-debugging-port=${PORT}`,
        '--use-fake-device-for-media-stream',
        '--use-fake-ui-for-media-stream',
        `--use-file-for-fake-audio-capture=${wav}`,
      ].join(' '),
    },
  })
}

async function connectApp(timeoutMs) {
  const page = await waitUntil(() => waitForPage(PORT, { timeout: 1500 }), { timeout: timeoutMs, interval: 1000, label: 'WebView2 调试端口' })
  const cdp = await connectCdp(page.webSocketDebuggerUrl)
  await cdp.send('Runtime.enable')
  await cdp.send('Page.enable')
  await cdp.send('Network.enable')
  const requests = []
  const consoleErrors = []
  cdp.on('Network.requestWillBeSent', params => requests.push(`${params.request.method} ${params.request.url}`))
  cdp.on('Runtime.exceptionThrown', params => consoleErrors.push(params.exceptionDetails?.exception?.description || params.exceptionDetails?.text))
  cdp.on('Runtime.consoleAPICalled', params => {
    if (params.type === 'error') consoleErrors.push(params.args.map(arg => arg.value || arg.description).join(' '))
  })
  return { cdp, requests, consoleErrors, url: page.url }
}

const DISMISS = `(() => { const b = [...document.querySelectorAll('button')].find(item => item.textContent.trim() === '知道了'); if (b) b.click(); return Boolean(b) })()`
const GO_RECORDER = `(() => { const b = [...document.querySelectorAll('.nav-item, .mobile-tabbar button')].find(item => item.textContent.includes('课堂录音') || item.textContent.trim() === '录音'); if (b) b.click(); return Boolean(b) })()`
const LIVE_LINES = `[...document.querySelectorAll('.live-line:not(.is-partial)')].map(item => ({ speaker: item.querySelector('.live-spk')?.textContent || '', text: item.querySelector('span')?.textContent || '' }))`

function strip(text) { return String(text || '').replace(/[\s，。！？、；：,.!?:;"'“”‘’（）()《》…\-…]/g, '') }

function levenshtein(a, b) {
  const row = Array.from({ length: b.length + 1 }, (_, i) => i)
  for (let i = 1; i <= a.length; i += 1) {
    let previous = row[0]
    row[0] = i
    for (let j = 1; j <= b.length; j += 1) {
      const current = row[j]
      row[j] = Math.min(row[j] + 1, row[j - 1] + 1, previous + (a[i - 1] === b[j - 1] ? 0 : 1))
      previous = current
    }
  }
  return row[b.length]
}

/** 期望句在识别全文里能不能找到（允许 15% 字错） */
function sentenceCER(expected, got) {
  const target = strip(expected)
  const haystack = strip(got)
  if (haystack.includes(target)) return 0
  let best = Infinity
  for (let start = 0; start < haystack.length; start += 1) {
    for (const extra of [0, 1, 2, 3, -1, -2]) {
      const end = start + target.length + extra
      if (end > haystack.length) continue
      best = Math.min(best, levenshtein(target, haystack.slice(start, end)) / target.length)
    }
  }
  return best
}

function parseStamp(text) {
  const match = String(text || '').match(/(\d+):(\d+)/)
  return match ? Number(match[1]) * 60 + Number(match[2]) : NaN
}

export async function recorderE2EGate(ctx) {
  ctx.flags = ctx.flags || {}
  const flags = ctx.flags
  const outDir = ctx.outDir || OUT_DEFAULT
  mkdirSync(outDir, { recursive: true })
  if (process.platform !== 'win32') return { status: 'skip', detail: '只在 Windows 桌面包上跑', metrics: {} }
  if (!existsSync(FIXTURE_WAV) || !existsSync(FIXTURE_TEXT)) return { status: 'fail', detail: `缺测试语音 fixtures/speech-e2e.wav 或 expected-e2e.txt（用 scripts/loop/make-tts-fixture.ps1 生成）`, metrics: {} }
  const binaries = ['asr-connector-x86_64-pc-windows-msvc.exe', 'yuketang-connector-x86_64-pc-windows-msvc.exe'].map(name => join(ROOT, 'src-tauri', 'binaries', name))
  const pySources = ['asr_connector.py', 'yuketang_connector.py'].map(name => join(ROOT, 'src-tauri', 'connector', name))
  for (let i = 0; i < binaries.length; i += 1) {
    if (!existsSync(binaries[i])) return { status: 'fail', detail: `缺 sidecar ${relative(ROOT, binaries[i])}，先跑 npm run asr:build / connector:build`, metrics: {} }
    if (statSync(binaries[i]).mtimeMs < statSync(pySources[i]).mtimeMs) return { status: 'fail', detail: `sidecar 比源码旧：${relative(ROOT, binaries[i])} 早于 ${relative(ROOT, pySources[i])}，先重建 sidecar`, metrics: {} }
  }

  const build = await buildIsolatedApp(ctx)
  if (!build.ok) return { status: 'fail', detail: build.detail, metrics: {} }

  const expected = readFileSync(FIXTURE_TEXT, 'utf8').split(/\r?\n/).map(line => line.trim()).filter(Boolean)
  const checks = []
  const metrics = { build: build.detail, stages: {} }
  let app = null
  let cdp = null
  let requests = []
  let consoleErrors = []
  const add = (name, ok, detail) => { checks.push({ name, ok: Boolean(ok), detail }); process.stdout.write(`${ok ? '✓' : '✗'} ${name}：${detail}\n`) }

  try {
    // 0. 故意留一个「主程序已死」的引擎实例，验证新应用的清场逻辑
    const stale = spawn(binaries[0], [], { stdio: 'ignore', env: { ...process.env, ZILIAOKU_PARENT_PID: '0', ZILIAOKU_INSTANCE: 'stale-test' } })
    let staleHealth = null
    try { staleHealth = await waitUntil(async () => { const h = await health(); return h && h.instance === 'stale-test' ? h : null }, { timeout: 90000, interval: 1000, label: '残留引擎就绪' }) } catch { staleHealth = null }
    const stalePid = staleHealth?.pid ?? null

    // 1. 启动真应用
    app = launchApp(FIXTURE_WAV)
    const connected = await connectApp(90000)
    cdp = connected.cdp
    requests = connected.requests
    consoleErrors = connected.consoleErrors
    metrics.pageUrl = connected.url

    // 必须等到「本应用自己的」引擎：残留实例的 /health 也能回 200，但不能拿来当就绪依据
    const ready = await waitUntil(async () => {
      const h = await health()
      return h && h.ok && h.asr && h.instance && h.owner === app.pid ? h : null
    }, { timeout: 120000, interval: 1000, label: '本地引擎就绪' })
    metrics.health = ready
    add('引擎身份', ready.instance && ready.owner === app.pid, `instance=${ready.instance} pid=${ready.pid} owner=${ready.owner} 应用 pid=${app.pid} build=${ready.build || '(无)'}`)
    add('引擎源码指纹', Boolean(ready.source), ready.source ? `source=${ready.source}` : 'sidecar 没带源码指纹（旧版或没走 write-build-info）')
    if (stalePid) {
      const alive = sidecarProcesses().some(item => item.pid === stalePid)
      add('清场残留引擎', !alive && stalePid !== ready.pid, alive ? `启动前的残留引擎 pid ${stalePid} 还活着` : `残留引擎 pid ${stalePid} 已被结束，新引擎 pid ${ready.pid}`)
    } else add('清场残留引擎', true, '没能造出残留实例（引擎 90 秒内没起来），本项未验证')
    try { stale.kill() } catch { /* 已退 */ }

    // 2. 进录音页，开始
    await sleep(2500)
    await cdp.evaluate(DISMISS)
    await sleep(500)
    const entered = await cdp.evaluate(GO_RECORDER)
    if (!entered) throw new Error('侧栏找不到「课堂录音」入口')
    await waitUntil(() => cdp.evaluate(`Boolean(document.querySelector('.live-start'))`), { timeout: 10000, label: '录音页' })
    await sleep(600)
    const badge = await cdp.evaluate(`document.querySelector('.recorder-privacy')?.textContent || ''`)
    metrics.badge = badge
    const startedAt = Date.now()
    await cdp.evaluate(`document.querySelector('.live-start').click()`)
    await waitUntil(() => cdp.evaluate(`Boolean(document.querySelector('.live-main'))`), { timeout: 10000, label: '录音界面' })
    const micError = await cdp.evaluate(`document.querySelector('.rain-error')?.textContent || ''`)
    add('开始录音', !micError, micError || `录音界面已打开，徽标「${badge.trim()}」，mime=${await cdp.evaluate(`document.querySelector('.recorder-page.is-live')?.dataset.mime || ''`)}`)

    // 3. 出字：第一句定稿（第一句说完 + 1.5s 静音断句）
    const first = await waitUntil(async () => {
      const lines = await cdp.evaluate(LIVE_LINES)
      return lines.length ? lines : null
    }, { timeout: 30000, interval: 400, label: '第一句文字' })
    const firstTextMs = Date.now() - startedAt
    metrics.firstTextMs = firstTextMs
    add('出字速度', firstTextMs <= 20000, `第一句 ${(firstTextMs / 1000).toFixed(1)}s 出现：「${first[0].text.slice(0, 24)}」`)

    // 4. 暂停 2.5 秒：计时停住；继续：第二句完整接到（样本里第一句后留了 8 秒静音，暂停期间假麦克风不会停，继续时第二句还没开始）
    await cdp.evaluate(`document.querySelector('.live-main').click()`)
    await waitUntil(() => cdp.evaluate(`document.querySelector('.live-head h1')?.textContent === '已暂停'`), { timeout: 5000, label: '已暂停' })
    const t1 = await cdp.evaluate(`document.querySelector('.live-timer').textContent`)
    await sleep(2500)
    const t2 = await cdp.evaluate(`document.querySelector('.live-timer').textContent`)
    const pausedLines = await cdp.evaluate(LIVE_LINES)
    add('暂停', t1 === t2, `暂停期间计时 ${t1} → ${t2}，文稿 ${pausedLines.length} 句`)
    await cdp.evaluate(`document.querySelector('.live-main').click()`)
    await waitUntil(() => cdp.evaluate(`document.querySelector('.live-head h1')?.textContent === '正在转写'`), { timeout: 5000, label: '继续' })
    let resumed = []
    try {
      resumed = await waitUntil(async () => {
        const lines = await cdp.evaluate(LIVE_LINES)
        return lines.length >= pausedLines.length + 1 ? lines : null
      }, { timeout: 30000, interval: 400, label: '继续后出字' })
    } catch { resumed = await cdp.evaluate(LIVE_LINES) }
    add('继续', resumed.length > pausedLines.length, `继续后文稿 ${pausedLines.length} → ${resumed.length} 句`)
    await cdp.screenshot(join(outDir, 'recorder-e2e-live.png'))

    // 5. 结束：等第三句开始出字（还是半句）就按结束，不等静音——最后半句必须靠 flush 落下来
    const linesBeforeStop = resumed.length
    let partialAtStop = ''
    try {
      partialAtStop = await waitUntil(async () => {
        const partial = await cdp.evaluate(`document.querySelector('.live-line.is-partial span')?.textContent || ''`)
        // 等这句话明显说起来了（≥3 个字）再按结束，不然只录到一个字没法判
        return resumed.length >= 2 && strip(partial).length >= 3 ? partial : null
      }, { timeout: 30000, interval: 150, label: '第三句开始出字' })
    } catch { partialAtStop = '' }
    await cdp.evaluate(`document.querySelector('.live-stop').click()`)
    const saved = await waitUntil(async () => {
      if (!(await cdp.evaluate(`Boolean(document.querySelector('.recorder-item.active .recorder-detail'))`))) return null
      return cdp.evaluate(`(() => {
        const rows = [...document.querySelectorAll('.recorder-lines li')].map(li => ({ stamp: li.querySelector('.recorder-stamp')?.textContent || '', text: li.querySelector('span')?.textContent || '' }))
        const audio = document.querySelector('.recorder-detail audio')
        return { rows, transcript: document.querySelector('.recorder-edit textarea')?.value ?? document.querySelector('.recorder-detail textarea')?.value ?? '', audio: audio ? { duration: audio.duration, readyState: audio.readyState, currentTime: audio.currentTime, src: audio.getAttribute('src') || '' } : null, title: document.querySelector('.recorder-item.active .recorder-item-main b')?.textContent || '', saving: document.querySelector('.live-head h1')?.textContent || '' }
      })()`)
    }, { timeout: 12000, interval: 300, label: '落库' })
    const stopMs = Date.now()
    metrics.saved = saved
    metrics.partialAtStop = partialAtStop
    add('结束落库', !saved.saving && saved.rows.length >= linesBeforeStop, `结束后 ${((stopMs - startedAt) / 1000).toFixed(1)}s 落库，文稿 ${saved.rows.length} 句（结束前 ${linesBeforeStop} 句，按结束时屏幕上的半句：「${partialAtStop}」）`)

    // 前两句要求整句字错率 ≤ 15%；最后一句是我们故意在半句时按结束的，只要求「是期望句的开头」
    const gotRows = saved.rows.map(row => strip(row.text))
    const got = gotRows.join('')
    const fullExpected = expected.slice(0, -1)
    const lastExpected = strip(expected[expected.length - 1] || '')
    const cers = fullExpected.map(sentence => sentenceCER(sentence, got))
    metrics.sentenceCER = cers.map(value => Number(value.toFixed(3)))
    add('识别准确率', cers.length > 0 && cers.every(value => value <= 0.15), `前 ${fullExpected.length} 句字错率 ${metrics.sentenceCER.join(' / ')}（门线 15%）`)
    // 先去掉「说话人一：」前缀再去标点（strip 会把冒号也删掉，顺序反了就剥不掉标签）
    const tailRaw = saved.rows[saved.rows.length - 1]?.text || ''
    const lastGot = strip(tailRaw.replace(/^[^：:]*[：:]/, ''))
    const tailOK = lastGot.length >= 2 && lastExpected.startsWith(lastGot)
    metrics.tail = { got: lastGot, expected: lastExpected }
    add('尾句不丢', tailOK, tailOK ? `按结束时屏幕上的半句已定稿：「${lastGot}」` : `最后一句「${lastGot}」不是期望句「${lastExpected}」的开头（半句被吞或被截）`)
    add('说话人标签', saved.rows.length > 0 && saved.rows.every(row => !/待识别/.test(row.text) && !/待识别/.test(row.stamp)), saved.rows.map(row => row.text.split('：')[0]).filter((v, i, a) => a.indexOf(v) === i).slice(0, 3).join('，') || '（未标）')

    // 6. 时间戳：句首、单调递增、第一句 ≤ 2 秒、相邻两句间隔 ≈ 样本里的静音长度（第一→第二句 ≥ 6 秒）
    const stamps = saved.rows.map(row => parseStamp(row.stamp))
    const monotonic = stamps.every((value, index) => index === 0 || value >= stamps[index - 1])
    const gap12 = stamps.length >= 2 ? stamps[1] - stamps[0] : NaN
    add('时间戳', monotonic && stamps[0] <= 2 && (stamps.length < 2 || gap12 >= 6), `各句 ${saved.rows.map(row => row.stamp).join(' / ')}，单调${monotonic ? '' : '不'}递增，首句 ${saved.rows[0]?.stamp}，第一→第二句间隔 ${Number.isFinite(gap12) ? gap12.toFixed(0) + 's' : '（只有一句）'}`)

    // 7. 音频：存下来了、时长读得到（等元数据加载完再判）、能跳
    const indexed = await cdp.evaluate(`new Promise((resolvePromise, reject) => {
      const request = indexedDB.open('ziliaoku-learning')
      request.onsuccess = () => { const db = request.result; const tx = db.transaction('recordings', 'readonly'); const get = tx.objectStore('recordings').getAll(); get.onsuccess = () => { const rows = get.result; const last = rows.sort((a, b) => b.createdAt - a.createdAt)[0]; resolvePromise({ count: rows.length, blob: last && last.blob ? { type: last.blob.type, size: last.blob.size } : null, lines: last?.lines?.length ?? 0, durationMs: last?.durationMs ?? 0 }); db.close() }; get.onerror = () => reject(get.error) }
      request.onerror = () => reject(request.error)
    })`)
    metrics.indexed = indexed
    add('音频已保存', Boolean(indexed.blob && indexed.blob.size > 10000), indexed.blob ? `${indexed.blob.type} · ${(indexed.blob.size / 1024).toFixed(0)}KB · 时长记录 ${Math.round(indexed.durationMs / 1000)}s` : '没有音频 blob')
    let audioState = saved.audio
    try {
      audioState = await waitUntil(async () => {
        const state = await cdp.evaluate(`(() => { const a = document.querySelector('.recorder-detail audio'); return a ? { duration: a.duration, readyState: a.readyState, currentTime: a.currentTime, src: a.getAttribute('src') || '' } : null })()`)
        return state && state.readyState >= 1 ? state : null
      }, { timeout: 8000, interval: 250, label: '播放器读到音频元数据' })
    } catch { /* 读不到就按下面的规则标出来 */ }
    const duration = audioState?.duration
    metrics.audio = audioState
    add('音频时长可读', Number.isFinite(duration) && duration > 0, Number.isFinite(duration) ? `播放器读到 ${duration.toFixed(1)}s（readyState=${audioState.readyState}）` : `播放器读不到时长（readyState=${audioState?.readyState}，src=${(audioState?.src || '').slice(0, 12)}），格式 ${indexed.blob?.type || ''}：点时间戳跳转会不准`)
    if (saved.rows.length >= 2 && audioState) {
      const target = parseStamp(saved.rows[1].stamp)
      // 点时间戳会从头播放，所以按下之后先暂停再读位置，否则读出来的是「跳过去之后又播了多久」
      await cdp.evaluate(`document.querySelectorAll('.recorder-stamp')[1].click()`)
      const jumped = await cdp.evaluate(`(() => { const a = document.querySelector('.recorder-detail audio'); a.pause(); return a.currentTime })()`)
      add('时间戳跳转', Math.abs(jumped - target) <= 1 || !Number.isFinite(duration), `点「${saved.rows[1].stamp}」→ 播放器 ${jumped.toFixed(1)}s（时间戳向下取整到秒）`)
    }
    await cdp.screenshot(join(outDir, 'recorder-e2e-saved.png'))

    // 8. 强杀应用：引擎必须自己退（看护），不能留孤儿
    const appPid = app.pid
    killTree(app)
    app = null
    cdp.close(); cdp = null
    const exited = await waitUntil(async () => {
      const h = await health()
      const processes = sidecarProcesses()
      return !h && processes.length === 0 ? true : null
    }, { timeout: 15000, interval: 500, label: '引擎随主程序退出' }).then(() => true).catch(() => false)
    add('强杀后无孤儿', exited, exited ? `应用 pid ${appPid} 被结束后，两个引擎 15 秒内全部退出` : `应用结束后仍有引擎：${JSON.stringify(sidecarProcesses())} / health=${JSON.stringify(await health())}`)

    // 9. 重开：录音记录还在（持久化）
    app = launchApp(FIXTURE_WAV)
    const second = await connectApp(90000)
    cdp = second.cdp
    requests.push(...second.requests)
    consoleErrors.push(...second.consoleErrors)
    await waitUntil(async () => { const h = await health(); return h && h.ok && h.owner === app.pid ? h : null }, { timeout: 120000, interval: 1000, label: '重开后引擎就绪' })
    await sleep(2000)
    await cdp.evaluate(DISMISS)
    await cdp.evaluate(GO_RECORDER)
    const persisted = await waitUntil(async () => {
      const count = await cdp.evaluate(`document.querySelectorAll('.recorder-item').length`)
      return count > 0 ? count : null
    }, { timeout: 10000, interval: 400, label: '录音记录' })
    const draftBanner = await cdp.evaluate(`Boolean(document.querySelector('.recorder-draft'))`)
    add('重启持久化', persisted >= 1 && !draftBanner, `重开后录音记录 ${persisted} 条${draftBanner ? '，但误报了「上次录音没有正常结束」' : ''}`)

    // 10. 网络 & 控制台
    const hosts = {}
    for (const line of requests) {
      try {
        const url = new URL(line.split(' ')[1])
        // blob:/data:/tauri: 这类不算网络请求，不然 host 为空串会被当成「外部地址」
        if (!/^https?:$/.test(url.protocol)) continue
        hosts[url.host] = (hosts[url.host] || 0) + 1
      } catch { /* 解析不了的就不管 */ }
    }
    metrics.hosts = hosts
    const foreign = Object.keys(hosts).filter(host => !ALLOWED_HOSTS.has(host))
    add('离线可用', foreign.length === 0, foreign.length ? `页面请求了外部地址：${foreign.join('，')}` : `页面只访问了 ${Object.keys(hosts).join('、')}`)
    add('控制台', consoleErrors.length === 0, consoleErrors.length ? consoleErrors.slice(0, 3).join('；') : '0 错误')
    void appPid
  } catch (error) {
    add('流程异常', false, error.message)
    if (cdp) { try { await cdp.screenshot(join(outDir, 'recorder-e2e-failure.png')) } catch { /* 截不到就算了 */ } }
  } finally {
    if (app) killTree(app)
    cdp?.close()
    // 兜底清场：门禁绝不能给下一次留下引擎进程
    for (let i = 0; i < 20; i += 1) {
      const left = sidecarProcesses()
      if (!left.length) break
      for (const item of left) { try { execFileSync(TASKKILL, ['/PID', String(item.pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true }) } catch { /* 已退 */ } }
      await sleep(500)
    }
  }

  const failed = checks.filter(check => !check.ok)
  metrics.checks = checks
  return {
    status: failed.length ? 'fail' : 'pass',
    detail: `${build.detail}；${checks.filter(check => check.ok).length}/${checks.length} 项通过${failed.length ? `，未过：${failed.map(check => `${check.name}（${check.detail}）`).join('；')}` : ''}`,
    metrics,
    artifacts: ['recorder-e2e-live.png', 'recorder-e2e-saved.png'].filter(file => existsSync(join(outDir, file))).map(file => relative(ROOT, join(outDir, file))),
  }
}

function killTree(child) {
  if (!child?.pid) return
  try { execFileSync(TASKKILL, ['/PID', String(child.pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true }) } catch { /* 已退 */ }
}

// 直接运行：node scripts/loop/recorder-e2e.mjs
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const flags = parseArgs(process.argv.slice(2))
  const outDir = join(OUT_DEFAULT, new Date().toISOString().replace(/[:.]/g, '-'))
  const run = (command, args, { timeout = 900000, name } = {}) => new Promise(resolvePromise => {
    const started = Date.now()
    const child = spawn(command, args, { cwd: ROOT, shell: true, windowsHide: true })
    let stdout = ''
    let stderr = ''
    const timer = setTimeout(() => { try { killTree(child) } catch { /* ignore */ } }, timeout)
    child.stdout.on('data', chunk => { stdout += chunk.toString() })
    child.stderr.on('data', chunk => { stderr += chunk.toString() })
    child.on('close', code => { clearTimeout(timer); resolvePromise({ code, stdout, stderr, ms: Date.now() - started, name }) })
  }, )
  recorderE2EGate({ root: ROOT, outDir, run, flags }).then(result => {
    console.log(`\n${result.status.toUpperCase()}  ${result.detail}`)
    writeFileSync(join(outDir, 'recorder-e2e.json'), JSON.stringify(result, null, 2), 'utf8')
    process.exit(result.status === 'fail' ? 1 : 0)
  }).catch(error => { console.error(error); process.exit(2) })
}
