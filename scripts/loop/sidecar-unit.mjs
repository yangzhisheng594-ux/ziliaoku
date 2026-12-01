#!/usr/bin/env node
/**
 * sidecar 单元测试门禁：不加载模型、不开端口，只跑两个 Python 连接器的纯逻辑测试。
 *   - asr_connector：PCM 解码、会话时间轴、噪声底、句首兜底、说话人兜底
 *   - yuketang_connector：课堂推荐排序、课件版本、状态接口（仓库里原有 14 条）
 *
 * 找 Python 的顺序：ZILIAOKU_PYTHON 环境变量 → .venv-asr → py -3 → python → miniconda。
 * yuketang 的测试要 import requests，asr 的测试要 numpy，谁有依赖就用谁。
 *
 * 用法：node scripts/loop/sidecar-unit.mjs
 */
import { spawnSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import { join } from 'node:path'

const ROOT = process.cwd()
const CONNECTOR = join(ROOT, 'src-tauri', 'connector')
const VENV = join(ROOT, '.venv-asr', 'Scripts', 'python.exe')

export function findPython({ need = [] } = {}) {
  const candidates = [
    process.env.ZILIAOKU_PYTHON,
    existsSync(VENV) ? VENV : null,
    'py -3',
    'python',
    join(process.env.USERPROFILE || '', 'miniconda3', 'python.exe'),
  ].filter(Boolean)
  const code = need.length ? `import ${need.join(', ')}` : 'import sys'
  for (const candidate of candidates) {
    const [command, ...args] = candidate.split(' ')
    const probe = spawnSync(command, [...args, '-c', code], { encoding: 'utf8', windowsHide: true })
    if (probe.status === 0) return { command, args }
  }
  return null
}

function runTests(python, modules) {
  const result = spawnSync(python.command, [...python.args, '-m', 'unittest', '-q', ...modules], { cwd: CONNECTOR, encoding: 'utf8', windowsHide: true })
  const output = `${result.stdout || ''}\n${result.stderr || ''}`
  const ran = Number((output.match(/Ran (\d+) tests?/) || [])[1] || 0)
  return { ok: result.status === 0 && ran > 0, ran, output }
}

export async function sidecarUnitGate() {
  const asrPython = findPython({ need: ['numpy'] })
  const yktPython = findPython({ need: ['requests'] })
  const problems = []
  let ran = 0
  if (!asrPython) problems.push('找不到带 numpy 的 Python（asr_connector 测试跑不了）')
  else {
    const result = runTests(asrPython, ['test_asr_connector'])
    ran += result.ran
    if (!result.ok) problems.push(`asr_connector 测试失败：\n${result.output.trim().split(/\r?\n/).slice(-6).join('；')}`)
  }
  if (!yktPython) problems.push('找不到带 requests 的 Python（yuketang_connector 测试跑不了）')
  else {
    const result = runTests(yktPython, ['test_yuketang_connector', 'test_courseware_versions'])
    ran += result.ran
    if (!result.ok) problems.push(`yuketang_connector 测试失败：\n${result.output.trim().split(/\r?\n/).slice(-6).join('；')}`)
  }
  return {
    status: problems.length ? 'fail' : 'pass',
    detail: problems.length ? problems.join('；') : `${ran} 条 Python 单元测试通过（asr_connector + yuketang_connector）`,
    metrics: { ran, asrPython: asrPython ? [asrPython.command, ...asrPython.args].join(' ') : '', yktPython: yktPython ? [yktPython.command, ...yktPython.args].join(' ') : '' },
  }
}

if (process.argv[1] && /sidecar-unit\.mjs$/.test(process.argv[1])) {
  sidecarUnitGate().then(result => { console.log(`${result.status.toUpperCase()}  ${result.detail}`); process.exit(result.status === 'fail' ? 1 : 0) })
}
