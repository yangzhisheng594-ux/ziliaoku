import { readFileSync } from 'node:fs'
import react from '@vitejs/plugin-react'
import { defineConfig } from 'vite'

const pkg = JSON.parse(readFileSync(new URL('./package.json', import.meta.url), 'utf8')) as { version: string }

// https://vite.dev/config/
export default defineConfig({
  plugins: [react()],
  // 安卓 WebView 版本参差（国产 ROM 常年不更新），默认 chrome107 太激进：
  // 语法不支持就是整页白屏，连报错都看不到。压到 chrome87 让老机器也能跑起来。
  build: { target: ['chrome87', 'safari14'] },
  // 防止 pdf.js 之类第三方包把 react 打成第二份实例（hooks 报错 / 白屏的常见根因）
  // preserveSymlinks：src 下部分文件实体在 E 盘、D 盘是符号链接（D 盘已满无法落盘），
  // 不保留链接路径的话，相对 import 会跑到 E 盘目录里找不到文件。
  resolve: { dedupe: ['react', 'react-dom'], preserveSymlinks: true },
  // 版本号唯一真源 = package.json，前端只读 __APP_VERSION__，避免页面里再手写一次
  define: { __APP_VERSION__: JSON.stringify(pkg.version) },
  // 本地冒烟页要读 E 盘的样本文件（D 盘已满，样本只能放 E 盘）
  server: { fs: { allow: ['E:/zlk-build', '.'] } },
})
