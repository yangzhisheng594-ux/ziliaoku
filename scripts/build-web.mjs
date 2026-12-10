/**
 * 前端构建入口：本机默认把产物放到 E:\zlk-build\dist（D 盘空间不够的临时布局），
 * 其他机器/CI 直接落到仓库 dist。构建完再镜像到仓库根 dist，避免两处产物分家。
 */
import { spawnSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import { resolve } from 'node:path'

const isWindows = process.platform === 'win32'
const outDir = process.env.ZLK_DIST_DIR || (isWindows ? 'E:/zlk-build/dist' : 'dist')
const result = spawnSync('npx', ['vite', 'build', '--outDir', outDir, '--emptyOutDir'], {
  stdio: 'inherit',
  shell: true,
  env: process.env,
})
if (result.error || result.status !== 0) {
  console.error(`[build-web] vite build 失败：${result.error?.message || `exit ${result.status}`}`)
  process.exit(result.status || 1)
}
if (existsSync(resolve(outDir, 'index.html')) && resolve(outDir) !== resolve('dist')) {
  const mirror = spawnSync(process.execPath, ['scripts/mirror-dist.mjs'], { stdio: 'inherit', env: { ...process.env, ZLK_DIST_DIR: outDir } })
  if (mirror.error || mirror.status !== 0) process.exit(mirror.status || 1)
}
