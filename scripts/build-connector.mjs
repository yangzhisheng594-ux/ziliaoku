#!/usr/bin/env node
/**
 * 构建 yuketang sidecar（PyInstaller）。
 * 以前 package.json 直接写 `python -m PyInstaller`，PATH 上的 python 是谁的完全看运气：
 * 本机 PATH 上的 python 指向豆包沙箱（没有 PyInstaller / requests），`npm run bundle` 第一步就挂。
 * 现在按「谁有 PyInstaller + requests 就用谁」找解释器：ZILIAOKU_PYTHON → .venv-asr → py -3 → python → miniconda。
 */
import { spawnSync } from 'node:child_process'
import { join } from 'node:path'
import { findPython } from './loop/sidecar-unit.mjs'

const ROOT = process.cwd()
const python = findPython({ need: ['PyInstaller', 'requests'] })
if (!python) {
  console.error('找不到同时带 PyInstaller 和 requests 的 Python，无法构建 yuketang sidecar。')
  console.error('任选其一：pip install pyinstaller requests，或设置 ZILIAOKU_PYTHON=<python.exe>')
  process.exit(1)
}
console.log(`[build-connector] 使用 ${[python.command, ...python.args].join(' ')}`)
const args = [
  ...python.args, '-m', 'PyInstaller',
  '--hidden-import', 'build_info', '--onefile', '--noconsole', '--clean',
  '--name', 'yuketang-connector-x86_64-pc-windows-msvc',
  '--distpath', 'src-tauri/binaries',
  '--workpath', 'src-tauri/target/pyinstaller',
  '--specpath', 'src-tauri/target/pyinstaller',
  'src-tauri/connector/yuketang_connector.py',
]
const result = spawnSync(python.command, args, { cwd: ROOT, stdio: 'inherit', windowsHide: true })
process.exit(result.status ?? 1)
