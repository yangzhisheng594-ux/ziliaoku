// 生成 src-tauri/connector/build_info.py：构建标签 + 源码哈希，随 sidecar 一起打包。
// 引擎 /health 会回报这两个值，主程序据此分辨「本次构建的引擎」和「上次没退干净的旧引擎」。
// 用法：node scripts/write-build-info.mjs   （npm run asr:build / connector:build 会自动先跑）
import { createHash } from 'node:crypto'
import { execSync } from 'node:child_process'
import { readFileSync, writeFileSync } from 'node:fs'
import { resolve } from 'node:path'

const root = resolve(import.meta.dirname, '..')
const pkg = JSON.parse(readFileSync(resolve(root, 'package.json'), 'utf8'))
let sha = 'nogit'
try {
  sha = execSync('git rev-parse --short HEAD', { cwd: root, stdio: ['ignore', 'pipe', 'ignore'] }).toString().trim()
} catch {
  // 没有 git（或没在 PATH 里）：标签里只留时间
}
const now = new Date()
const pad = value => String(value).padStart(2, '0')
const stamp = `${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}.${pad(now.getHours())}${pad(now.getMinutes())}`
const tag = `${pkg.version}+${sha}.${stamp}`
const hash = file => createHash('sha256').update(readFileSync(resolve(root, file))).digest('hex').slice(0, 16)

const content = [
  '# 由 scripts/write-build-info.mjs 自动生成，不要手改；也不进仓库',
  `BUILD_TAG = ${JSON.stringify(tag)}`,
  `SOURCE_SHA256 = ${JSON.stringify(hash('src-tauri/connector/asr_connector.py'))}`,
  `CONNECTOR_SHA256 = ${JSON.stringify(hash('src-tauri/connector/yuketang_connector.py'))}`,
  '',
].join('\n')
writeFileSync(resolve(root, 'src-tauri/connector/build_info.py'), content)
console.log(content.trim())
