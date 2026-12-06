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
  resolve: { dedupe: ['react', 'react-dom'] },
  // 版本号唯一真源 = package.json，前端只读 __APP_VERSION__，避免页面里再手写一次
  define: { __APP_VERSION__: JSON.stringify(pkg.version) },
})
