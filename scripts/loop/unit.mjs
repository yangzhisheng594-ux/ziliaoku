#!/usr/bin/env node
/**
 * 单元测试门禁：两段纯逻辑测试，不开浏览器、不加载模型、秒级。
 *   1. vitest：src/lib/*.test.ts（PCM 转换 / 重采样 / MIME 嗅探 / 本地存储工具）
 *   2. sidecar-unit：两个 Python 连接器的 unittest
 * 意义：录音链路里「重采样把音频变成静音」这种 bug，端到端门禁在 16k 设备上看不出来，只有单测能钉死。
 *
 * 用法：node scripts/loop/unit.mjs
 */
import { spawnSync } from 'node:child_process'
import { join } from 'node:path'
import { sidecarUnitGate } from './sidecar-unit.mjs'

const ROOT = process.cwd()
// vitest 的 bin 入口就是这个文件（package exports 不暴露它，所以不走 createRequire）
const vitestBin = join(ROOT, 'node_modules', 'vitest', 'vitest.mjs')

function runVitest() {
  const result = spawnSync(process.execPath, [vitestBin, 'run'], { cwd: ROOT, encoding: 'utf8', windowsHide: true })
  const output = `${result.stdout || ''}\n${result.stderr || ''}`.replace(/\u001b\[[0-9;]*m/g, '')
  const tests = Number((output.match(/Tests\s+(\d+) passed/) || [])[1] || 0)
  return { ok: result.status === 0 && tests > 0, tests, output: output.trim().split(/\r?\n/).slice(-6).join('；') }
}

export async function unitGate() {
  const problems = []
  let tests = 0
  let detail = []
  const vitest = runVitest()
  tests += vitest.tests
  if (!vitest.ok) problems.push(`vitest 失败：${vitest.output}`)
  else detail.push(`vitest ${vitest.tests} 条`)
  const sidecar = await sidecarUnitGate()
  tests += sidecar.metrics?.ran || 0
  if (sidecar.status !== 'pass') problems.push(sidecar.detail)
  else detail.push(sidecar.detail)
  return { status: problems.length ? 'fail' : 'pass', detail: problems.length ? problems.join('；') : detail.join(' + '), metrics: { tests } }
}

if (process.argv[1] && /unit\.mjs$/.test(process.argv[1])) {
  unitGate().then(result => { console.log(`${result.status.toUpperCase()}  ${result.detail}`); process.exit(result.status === 'fail' ? 1 : 0) })
}
