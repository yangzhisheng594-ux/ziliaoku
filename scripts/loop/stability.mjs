#!/usr/bin/env node
/**
 * 真机稳定性门禁：只做「不破坏数据」的动作，专抓崩溃、ANR、启动卡顿。
 *
 * 为什么不用 monkey：随机点击会点到删除、导入、录音，把用户数据搞掉。
 * 这里固定做四件事，全部可重复：
 *   1) 冷启动 3 次，量 WaitTime / TotalTime（卡顿就是这里看）
 *   2) 前台后台来回切 8 次（WebView 恢复最容易崩）
 *   3) 底部三个 tab 各点一遍，每步截图
 *   4) 全程清过日志，最后只读本轮产生的 crash / ANR / FATAL
 *
 * 用法：
 *   node scripts/loop/stability.mjs                 # 跑一轮
 *   node scripts/loop/stability.mjs --rounds 3      # 连跑 3 轮，任一轮出问题都记下来
 *   node scripts/loop/stability.mjs --serial 192.168.1.100:39269
 *
 * 产物：output/loop/stability/report.json、report.md、截图
 */
import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const HERE = dirname(fileURLToPath(import.meta.url))
const ROOT = resolve(HERE, '../..')
const CONFIG = JSON.parse(readFileSync(join(HERE, 'config.json'), 'utf8'))
const ADB = CONFIG.env.ADB
const PACKAGE = 'com.ziliaoku.app'
const ACTIVITY = `${PACKAGE}/.MainActivity`
const OUT = join(ROOT, 'output', 'loop', 'stability')

const sleep = ms => new Promise(done => setTimeout(done, ms))

function parseArgs(argv) {
  const flags = {}
  for (let i = 0; i < argv.length; i += 1) {
    const token = argv[i]
    if (!token.startsWith('--')) continue
    const key = token.slice(2)
    const value = argv[i + 1] && !argv[i + 1].startsWith('--') ? argv[++i] : true
    flags[key] = value
  }
  return flags
}

function adb(serial, ...args) {
  // 加超时：真机上偶发 adb 调用会永久挂起（尤其 am start -W 遇到无响应进程），
  // 没有超时整个门禁就卡死在这里，测不出任何东西。
  const result = spawnSync(ADB, ['-s', serial, ...args], {
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024,
    timeout: 30000,
    killSignal: 'SIGKILL',
  })
  return { code: result.status ?? -1, stdout: result.stdout || '', stderr: result.stderr || '' }
}

function pickDevice(preferred) {
  const listed = spawnSync(ADB, ['devices', '-l'], { encoding: 'utf8' })
  // adb devices -l 的列之间可能是空格也可能是 tab，按空白切最稳
  const devices = (listed.stdout || '')
    .split(/\r?\n/)
    .map(line => line.trim())
    .filter(line => /^\S+\s+device\b/.test(line))
    .map(line => line.split(/\s+/)[0])
  if (preferred && devices.includes(preferred)) return preferred
  return devices[0] || null
}

function screenSize(serial) {
  const size = adb(serial, 'shell', 'wm', 'size').stdout.match(/(\d+)x(\d+)/)
  if (size) return { width: Number(size[1]), height: Number(size[2]) }
  return { width: 1080, height: 2400 }
}

/** 一次动作全部做完，最后统一读日志：中途读会把上一轮的旧账混进来 */
async function collectRound(serial, size) {
  const stamp = new Date().toISOString().replace(/[:.]/g, '-')
  const shotDir = join(OUT, stamp)
  mkdirSync(shotDir, { recursive: true })

  // 清账：先记本机当前时间，再清。
  // `logcat -c` 在 Android 11+ 非 root 机器上对 events 账本常常清不掉（返回 0 但内容还在），
  // 结果上一轮的旧崩溃会被算进这一轮（2026-12-08 重装包时的 Native crash 就反复被误报成 ANR）。
  // 所以清完之后再按时间戳过滤一道，只认本轮开始之后的行。
  const startStampRaw = adb(serial, 'shell', 'date', '+%m-%d %H:%M:%S').stdout.trim()
  const startStamp = startStampRaw.length >= 14 ? startStampRaw.slice(0, 14) : ''
  adb(serial, 'logcat', '-b', 'all', '-c')
  await sleep(400)

  const coldStarts = []
  for (let index = 1; index <= 3; index += 1) {
    adb(serial, 'shell', 'am', 'force-stop', PACKAGE)
    await sleep(1300)
    const started = adb(serial, 'shell', 'am', 'start', '-W', '-n', ACTIVITY)
    const wait = Number((started.stdout.match(/WaitTime:\s*(\d+)/) || [])[1] || 0)
    const total = Number((started.stdout.match(/TotalTime:\s*(\d+)/) || [])[1] || 0)
    const cold = /LaunchState:\s*COLD/i.test(started.stdout) || index === 1
    coldStarts.push({ run: index, wait, total, cold })
    await sleep(2600)
  }

  // 前后台切换：WebView 从后台恢复是崩溃高发区
  let switchFailures = 0
  for (let index = 1; index <= 8; index += 1) {
    adb(serial, 'shell', 'input', 'keyevent', '3')
    await sleep(650)
    const back = adb(serial, 'shell', 'am', 'start', '-n', ACTIVITY)
    if (back.code !== 0 && !/Warning/.test(back.stdout + back.stderr)) switchFailures += 1
    await sleep(650)
  }

  // 底部三个 tab：坐标按屏宽百分比算，换了手机也不会偏
  const tabY = Math.round(size.height * 0.937)
  const tabs = [
    { name: '书架', x: Math.round(size.width * 0.1) },
    { name: '课表', x: Math.round(size.width * 0.5) },
    { name: '录音', x: Math.round(size.width * 0.7) },
    { name: '我', x: Math.round(size.width * 0.9) },
    { name: '回书架', x: Math.round(size.width * 0.1) },
  ]
  const tabShots = []
  for (const tab of tabs) {
    adb(serial, 'shell', 'input', 'tap', String(tab.x), String(tabY))
    await sleep(1400)
    const remote = `/sdcard/stability-${tab.name}.png`
    adb(serial, 'shell', 'screencap', '-p', remote)
    const local = join(shotDir, `tab-${tab.name}.png`)
    adb(serial, 'pull', remote, local)
    adb(serial, 'shell', 'rm', '-f', remote)
    tabShots.push({ tab: tab.name, screenshot: local })
  }

  // 读本轮账
  const crashLog = adb(serial, 'logcat', '-d', '-b', 'crash').stdout
  const eventLog = adb(serial, 'logcat', '-d', '-b', 'events').stdout
  const mainLog = adb(serial, 'logcat', '-d', '-t', '3000').stdout

  // 只认本轮之后的行：logcat 行首就是 "MM-DD HH:MM:SS.mmm"，前 14 位直接字典序比较即可
  const sinceStart = line => !startStamp || line.slice(0, 14) >= startStamp
  const crashes = crashLog.split('\n').filter(line => line.includes(PACKAGE) && sinceStart(line))
  const anrs = eventLog.split('\n').filter(line => /am_anr|am_crash/.test(line) && line.includes(PACKAGE) && sinceStart(line))
  const fatals = mainLog.split('\n').filter(line => /FATAL EXCEPTION|AndroidRuntime: FATAL/.test(line) && line.includes(PACKAGE))
  const uncaught = mainLog.split('\n').filter(line => /chromium/i.test(line) && /Uncaught|TypeError|ReferenceError/.test(line))

  const waits = coldStarts.map(item => item.wait).filter(Boolean)
  const medianWait = waits.length ? waits.sort((a, b) => a - b)[Math.floor(waits.length / 2)] : 0

  const problems = []
  if (crashes.length || fatals.length) problems.push(`崩溃 ${crashes.length + fatals.length} 条`)
  if (anrs.length) problems.push(`ANR ${anrs.length} 条`)
  if (uncaught.length) problems.push(`前端未捕获异常 ${uncaught.length} 条`)
  if (switchFailures > 0) problems.push(`前后台切换失败 ${switchFailures} 次`)
  if (medianWait > 3500) problems.push(`冷启动中位数 ${medianWait}ms，偏慢`)
  if (!waits.length) problems.push('没拿到启动耗时，可能包名或 Activity 不对')

  return {
    stamp,
    device: serial,
    screen: size,
    coldStarts,
    medianWait,
    switchFailures,
    tabs: tabShots,
    crashes: [...crashes, ...fatals].slice(0, 20),
    anrs: anrs.slice(0, 20),
    uncaught: uncaught.slice(0, 20),
    problems,
    verdict: crashes.length || fatals.length || anrs.length ? 'fail' : (problems.length ? 'warn' : 'pass'),
  }
}

function renderMarkdown(rounds, meta) {
  const lines = [
    '# 真机稳定性报告',
    '',
    `- 设备：${meta.device}`,
    `- 分辨率：${meta.screen.width}x${meta.screen.height}`,
    `- 轮次：${rounds.length}`,
    `- 时间：${new Date().toLocaleString('zh-CN')}`,
    '',
  ]
  rounds.forEach((round, index) => {
    lines.push(`## 第 ${index + 1} 轮 · ${round.verdict.toUpperCase()}`)
    lines.push('')
    lines.push(`- 冷启动：${round.coldStarts.map(item => `${item.wait}ms`).join(' / ')}（中位数 ${round.medianWait}ms）`)
    lines.push(`- 前后台切换失败：${round.switchFailures} 次`)
    if (round.problems.length) lines.push(`- 问题：${round.problems.join('；')}`)
    if (round.crashes.length) {
      lines.push('')
      lines.push('```')
      lines.push(...round.crashes.slice(0, 10))
      lines.push('```')
    }
    if (round.anrs.length) {
      lines.push('')
      lines.push('```')
      lines.push(...round.anrs.slice(0, 10))
      lines.push('```')
    }
    if (round.uncaught.length) {
      lines.push('')
      lines.push('```')
      lines.push(...round.uncaught.slice(0, 10))
      lines.push('```')
    }
    lines.push('')
    lines.push(`截图目录：${round.tabs[0]?.screenshot ? dirname(round.tabs[0].screenshot) : '-'}`)
    lines.push('')
  })
  return lines.join('\n')
}

async function main() {
  const flags = parseArgs(process.argv.slice(2))
  const rounds = Math.max(1, Number(flags.rounds || 1))
  let serial = pickDevice(flags.serial)
  const waitSeconds = Number(flags.wait || 0)
  if (!serial && waitSeconds > 0) {
    // 无线调试被路由器隔离时，用户插上 USB 就能连；这里等它出现，不用来回问端口
    console.log(`等待设备接入（最多 ${waitSeconds} 秒），插 USB 或连上无线调试即可…`)
    const deadline = Date.now() + waitSeconds * 1000
    while (!serial && Date.now() < deadline) {
      await sleep(2000)
      serial = pickDevice(flags.serial)
      process.stdout.write('.')
    }
    console.log('')
  }
  if (!serial) {
    console.error('没找到已连接的安卓设备。先 adb connect <ip:port> 或插 USB。')
    process.exit(2)
  }
  mkdirSync(OUT, { recursive: true })
  const size = screenSize(serial)
  console.log(`设备 ${serial} · ${size.width}x${size.height} · 跑 ${rounds} 轮`)

  const collected = []
  for (let index = 1; index <= rounds; index += 1) {
    process.stdout.write(`第 ${index}/${rounds} 轮 … `)
    const round = await collectRound(serial, size)
    collected.push(round)
    console.log(`${round.verdict.toUpperCase()} · 冷启动中位数 ${round.medianWait}ms${round.problems.length ? ` · ${round.problems.join('；')}` : ''}`)
  }

  const summary = {
    meta: { device: serial, screen: size, rounds: collected.length, at: new Date().toISOString() },
    rounds: collected,
    verdict: collected.some(item => item.verdict === 'fail') ? 'fail' : (collected.some(item => item.verdict === 'warn') ? 'warn' : 'pass'),
  }
  writeFileSync(join(OUT, 'report.json'), JSON.stringify(summary, null, 2))
  writeFileSync(join(OUT, 'report.md'), renderMarkdown(collected, summary.meta))
  console.log(`\n总判定：${summary.verdict.toUpperCase()}`)
  console.log(`报告：${join(OUT, 'report.md')}`)
  process.exit(summary.verdict === 'fail' ? 1 : 0)
}

main()
