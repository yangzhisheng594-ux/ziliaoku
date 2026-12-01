// 由 vite.config.ts 的 define 注入，值取自 package.json 的 version
declare const __APP_VERSION__: string

// 安卓原生通过 WebView 注入的安全区高度（dp）
interface Window {
  __safeInsets?: (top: number, bottom: number) => void
  __errs?: string[]
}
