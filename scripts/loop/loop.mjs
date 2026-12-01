#!/usr/bin/env node
/**
 * Loop 运行器：一轮 = 打检查点 → 跑门禁 → 落报告 → 更新问题台账 → 生成下一轮工作单。
 * 用法：
 *   node scripts/loop/loop.mjs                       # 跑全部门禁（没插手机时 device 自动 skip）
 *   node scripts/loop/loop.mjs --gates env,web,mobile-ui
 *   node scripts/loop/loop.mjs --no-checkpoint --note "只跑移动端 UI"
 * 退出码：0 全通过；1 有 fail。
 */
import { spawn } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, writeFileSync, appendFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { gates as gateTable, makeRunner } from './gates.mjs'
import { loadIssues, saveIssues, addIssue, nextIssueId } from './issues.mjs'

const HERE = dirname(fileURLToPath(import.meta.url))
const ROOT = resolve(HERE, '../..')
const CONFIG = JSON.parse(readFileSync(join(HERE, 'config.json'), 'utf8'))
const OUTPUT = join(ROOT, 'output', 'loop')
const STATE_FILE = join(OUTPUT, 'state.json')

const GATE_ORDER = ['env', 'typecheck', 'lint', 'web', 'visual', 'spec', 'mobile-ui', 'android', 'device']
const GATE_TITLES = {
  env: '环境工具链',
  typecheck: 'TypeScript 类型',
  lint: 'oxlint 静态检查',
  web: '前端产物构建',
  visual: '视觉规范（微信读书风）',
  spec: '版本/更新日志/导航/安全区',
  'mobile-ui': '安卓视口 UI',
  android: 'Android APK 构建',
  device: '真机安装启动',
}
const GATE_IMPL = {
  env: gateTable.env,
  typecheck: gateTable.typecheck,
  lint: gateTable.lint,
  web: gateTable.web,
  visual: gateTable.visual,
  spec: gateTable.spec,
  'mobile-ui': gateTable.mobileUi,
  android: gateTable.android,
  device: gateTable.device,
}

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

function readState() {
  if (!existsSync(STATE_FILE)) return { lastRound: 0, history: [] }
  try { return JSON.parse(readFileSync(STATE_FILE, 'utf8')) } catch { return { lastRound: 0, history: [] } }
}

function writeState(state) {
  mkdirSync(OUTPUT, { recursive: true })
  writeFileSync(STATE_FILE, `${JSON.stringify(state, null, 2)}\n`, 'utf8')
}

function runSh(cwd, command, args, { timeout = 60000 } = {}) {
  return new Promise(resolvePromise => {
    const child = spawn(command, args, { cwd, shell: process.platform === 'win32', windowsHide: true })
    let out = ''
    let err = ''
    const timer = setTimeout(() => { try { child.kill() } catch { /* ignore */ } }, timeout)
    child.stdout?.on('data', chunk => { out += chunk.toString() })
    child.stderr?.on('data', chunk => { err += chunk.toString() })
    child.on('close', code => { clearTimeout(timer); resolvePromise({ code, out: (out + err).trim() }) })
    child.on('error', error => { clearTimeout(timer); resolvePromise({ code: -1, out: String(error.message) }) })
  })
}

async function main() {
  const flags = parseArgs(process.argv.slice(2))
  const state = readState()
  const round = Number(flags.round || state.lastRound + 1)
  const roundTag = `r${String(round).padStart(3, '0')}`
  const outDir = join(OUTPUT, roundTag)
  mkdirSync(outDir, { recursive: true })

  let selected = (flags.gates || GATE_ORDER.join(','))
    .split(',').map(item => item.trim()).filter(Boolean)
  const unknown = selected.filter(name => !GATE_IMPL[name])
  if (unknown.length) throw new Error(`未知门禁：${unknown.join(', ')}（可选 ${GATE_ORDER.join('/')}）`)
  selected = GATE_ORDER.filter(name => selected.includes(name))

  const notes = flags.note ? String(flags.note) : ''
  const startedAt = new Date()

  // 1. 检查点
  let checkpoint = null
  if (!flags['no-checkpoint']) {
    const head = await runSh(ROOT, 'git', ['rev-parse', '--short', 'HEAD'])
    if (head.code === 0 && head.out) {
      const tag = `loop-${roundTag}-before`
      const exists = await runSh(ROOT, 'git', ['tag', '-l', tag])
      if (!exists.out) {
        const created = await runSh(ROOT, 'git', ['tag', tag, 'HEAD'])
        checkpoint = created.code === 0 ? tag : null
      } else checkpoint = tag
    }
  }
  const dirty = await runSh(ROOT, 'git', ['status', '--short'])
  writeFileSync(join(outDir, 'git-status-before.txt'), dirty.out || '(clean)\n', 'utf8')

  // 2. 跑门禁
  const runner = makeRunner({ root: ROOT, config: CONFIG, log: line => console.log(`  ${line}`) })
  const spawner = (command, args) => {
    const env = { ...process.env }
    for (const [key, value] of Object.entries(CONFIG.env || {})) if (key !== 'CARGO_BIN' && value) env[key] = value
    const extra = [CONFIG.env.CARGO_BIN, join(CONFIG.env.ANDROID_HOME, 'platform-tools'), join(CONFIG.env.JAVA_HOME, 'bin')].filter(Boolean)
    env.PATH = [...extra, env.PATH || env.Path || ''].join(';')
    if (process.platform === 'win32') { env.Path = env.PATH }
    return spawn(command, args, { cwd: ROOT, env, shell: true, windowsHide: true, stdio: 'ignore' })
  }
  const ctx = { root: ROOT, config: CONFIG, outDir, run: runner, spawn: spawner, round }

  const results = []
  for (const name of selected) {
    const title = GATE_TITLES[name]
    process.stdout.write(`▶ ${name.padEnd(10)} ${title} … `)
    const startedGate = Date.now()
    let result
    try {
      result = await GATE_IMPL[name](ctx)
    } catch (error) {
      result = { status: 'fail', detail: `门禁自身异常：${error.message}`, metrics: {} }
    }
    const gate = { id: name, title, status: result.status, ms: Date.now() - startedGate, detail: result.detail || '', metrics: result.metrics || {}, artifacts: result.artifacts || [] }
    results.push(gate)
    console.log(`${gate.status.toUpperCase()}  ${(gate.ms / 1000).toFixed(1)}s  ${String(gate.detail || '').split('\n')[0].slice(0, 90)}`)
  }

  // 3. 台账同步（增 / 改 / 关）
  const store = loadIssues()
  const issueChanges = []
  for (const gate of results) {
    const existing = store.issues.find(item => item.id === `GATE-${gate.id.toUpperCase()}`)
    if (gate.status === 'fail') {
      if (!existing) {
        const id = `GATE-${gate.id.toUpperCase()}`
        addIssue(store, {
          id, title: `${gate.title}未通过：${String(gate.detail || '').split('\n')[0].slice(0, 60)}`,
          severity: gate.id === 'typecheck' || gate.id === 'web' || gate.id === 'android' ? 'P0' : 'P1',
          area: `gate:${gate.id}`, status: 'open', roundCreated: round,
          evidence: [String(gate.detail || '').slice(0, 800)],
          notes: [`R${round} 首次失败`],
        })
        issueChanges.push(`新增 GATE-${gate.id.toUpperCase()}`)
      } else if (existing.status !== 'open') {
        existing.status = 'open'
        existing.notes = [...(existing.notes || []), `R${round} 回归失败：${String(gate.detail || '').split('\n')[0].slice(0, 120)}`]
        issueChanges.push(`复开 GATE-${gate.id.toUpperCase()}`)
      }
    } else if (gate.status === 'pass' && existing && ['open', 'in-progress', 'fixed'].includes(existing.status)) {
      existing.status = 'verified'
      existing.roundClosed = round
      existing.notes = [...(existing.notes || []), `R${round} 门禁通过自动关闭`]
      issueChanges.push(`关闭 GATE-${gate.id.toUpperCase()}`)
    }
  }
  saveIssues(store)

  // 4. 报告
  const openIssues = store.issues.filter(item => ['open', 'in-progress', 'fixed'].includes(item.status))
  const failed = results.filter(item => item.status === 'fail')
  const report = {
    round, roundTag, startedAt: startedAt.toISOString(), finishedAt: new Date().toISOString(),
    checkpoint, note: notes, gates: results,
    summary: {
      pass: results.filter(item => item.status === 'pass').length,
      fail: failed.length,
      skip: results.filter(item => item.status === 'skip').length,
    },
    issues: { open: openIssues.length, synced: issueChanges },
  }
  writeFileSync(join(outDir, 'report.json'), `${JSON.stringify(report, null, 2)}\n`, 'utf8')

  const markdown = renderMarkdown(report, openIssues)
  writeFileSync(join(outDir, 'report.md'), markdown, 'utf8')
  writeFileSync(join(outDir, 'next.md'), renderNext(report, openIssues), 'utf8')
  appendFileSync(join(OUTPUT, 'history.jsonl'), `${JSON.stringify({ round, at: report.finishedAt, pass: report.summary.pass, fail: report.summary.fail, skip: report.summary.skip, failedGates: failed.map(item => item.id) })}\n`, 'utf8')

  state.lastRound = round
  state.history = [...(state.history || []), { round, at: report.finishedAt, failed: failed.map(item => item.id), checkpoint }].slice(-50)
  writeState(state)

  console.log(`\n轮次 R${round}：通过 ${report.summary.pass} / 失败 ${failed.length} / 跳过 ${report.summary.skip}`)
  if (checkpoint) console.log(`检查点回滚：git reset --hard ${checkpoint}`)
  if (issueChanges.length) console.log(`台账变更：${issueChanges.join('，')}`)
  console.log(`报告：${join('output', 'loop', roundTag, 'report.md')}`)
  if (openIssues.length) console.log(`待办 ${openIssues.length} 条（见 ${join('output', 'loop', roundTag, 'next.md')}）`)
  process.exit(failed.length ? 1 : 0)
}

function renderMarkdown(report, openIssues) {
  const rows = report.gates.map(gate => `| ${gate.id} | ${statusIcon(gate.status)} ${gate.status} | ${(gate.ms / 1000).toFixed(1)}s | ${oneLine(gate.detail)} |`)
  return `# Loop 第 ${report.round} 轮报告

- 开始：${report.startedAt}
- 结束：${report.finishedAt}
- 检查点：${report.checkpoint ? `\`${report.checkpoint}\`` : '（无）'}
- 备注：${report.note || '—'}

## 门禁

| 门禁 | 结果 | 耗时 | 说明 |
|---|---|---|---|
${rows.join('\n')}

## 台账（待处理 ${openIssues.length} 条）

${openIssues.length ? openIssues.map(item => `- **${item.id}** ${item.severity} ${item.status} · ${item.title}`).join('\n') : '（无）'}

## 证据

${report.gates.filter(gate => gate.artifacts?.length).map(gate => `- ${gate.id}：${gate.artifacts.map(file => `\`${file}\``).join('，')}`).join('\n') || '（本轮无截图/产物）'}

---
回滚：\`git reset --hard ${report.checkpoint || '<checkpoint-tag>'}\`
`
}

function renderNext(report, openIssues) {
  const rank = { P0: 0, P1: 1, P2: 2, P3: 3 }
  const sorted = [...openIssues].sort((a, b) => rank[a.severity] - rank[b.severity] || String(a.id).localeCompare(String(b.id)))
  const failed = report.gates.filter(gate => gate.status === 'fail')
  return `# R${report.round} 之后的下一轮工作单

## 必须先修（门禁红的）
${failed.length ? failed.map(gate => `- [ ] **${gate.id}** ${gate.title}：${oneLine(gate.detail)}`).join('\n') : '- （无，门禁全绿）'}

## 台账待办
${sorted.length ? sorted.map(item => `- [ ] ${item.id}（${item.severity}/${item.status}）${item.title}`).join('\n') : '- （无）'}

## 收尾判定
- 全部门禁 pass 且台账无 open → 本轮收敛，可以出包/提交。
`
}

function statusIcon(status) { return { pass: '✅', fail: '❌', skip: '⏭' }[status] || '•' }
function oneLine(text) { return String(text || '').replace(/\s+/g, ' ').slice(0, 160) }

main().catch(error => { console.error(`✗ ${error.message}`); process.exit(1) })


