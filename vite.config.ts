import { readFileSync } from 'node:fs'
import react from '@vitejs/plugin-react'
import { defineConfig } from 'vite'

const pkg = JSON.parse(readFileSync(new URL('./package.json', import.meta.url), 'utf8')) as { version: string }

// https://vite.dev/config/
export default defineConfig({
  plugins: [react()],
  // 版本号唯一真源 = package.json，前端只读 __APP_VERSION__，避免页面里再手写一次
  define: { __APP_VERSION__: JSON.stringify(pkg.version) },
})
