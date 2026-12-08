// vite 产物出在 E:\zlk-build\dist，但 tauri 和 loop 门禁读的是仓库根 dist。
// 两份 dist 分家就是「改了界面没变 / 白屏」的老根因，这里把镜像固化成构建的一部分。
// 注意：这台机器上 fs.cpSync 拷目录会“返回成功但文件没过去”，所以手写递归拷贝并自检。
import { copyFileSync, existsSync, mkdirSync, readdirSync, rmSync, statSync } from 'node:fs'
import { join } from 'node:path'

const root = process.cwd()
const from = 'E:/zlk-build/dist'
const to = join(root, 'dist')

function copyTree(source, target) {
  mkdirSync(target, { recursive: true })
  for (const name of readdirSync(source)) {
    const sourcePath = join(source, name)
    const targetPath = join(target, name)
    const stat = statSync(sourcePath)
    if (stat.isDirectory()) copyTree(sourcePath, targetPath)
    else copyFileSync(sourcePath, targetPath)
  }
}

if (!existsSync(join(from, 'index.html'))) {
  console.error(`[mirror-dist] 没找到 ${from}/index.html，先跑 vite build`)
  process.exit(1)
}
rmSync(to, { recursive: true, force: true })
copyTree(from, to)
if (!existsSync(join(to, 'index.html'))) {
  console.error('[mirror-dist] 拷贝后没有 index.html，镜像失败')
  process.exit(1)
}
console.log(`[mirror-dist] ${from} → ${to}（顶层 ${readdirSync(to).length} 项）`)
