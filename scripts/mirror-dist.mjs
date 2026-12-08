// vite 产物出在 E:\zlk-build\dist，但 tauri 和 loop 门禁读的是仓库根 dist。
// 两份 dist 分家就是「改了界面没变 / 白屏」的老根因，这里把镜像固化成构建的一部分。
import { cpSync, existsSync, mkdirSync, rmSync } from 'node:fs'
import { join } from 'node:path'

const root = process.cwd()
const from = 'E:/zlk-build/dist'
const to = join(root, 'dist')

if (!existsSync(join(from, 'index.html'))) {
  console.error(`[mirror-dist] 没找到 ${from}/index.html，先跑 vite build`)
  process.exit(1)
}
rmSync(to, { recursive: true, force: true })
mkdirSync(to, { recursive: true })
cpSync(from, to, { recursive: true })
console.log(`[mirror-dist] ${from} → ${to}`)
