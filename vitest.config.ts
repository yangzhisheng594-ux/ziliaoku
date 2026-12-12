import { defineConfig } from 'vitest/config'

// 单元测试只跑纯逻辑（不碰浏览器 / IndexedDB / Tauri）；浏览器流程由 scripts/loop 的门禁负责
export default defineConfig({
  test: {
    include: ['src/**/*.test.ts', 'src/**/*.test.tsx'],
    environment: 'node',
    reporters: ['default'],
  },
})
