// 由 vite.config.ts 的 define 注入，值取自 package.json 的 version
declare const __APP_VERSION__: string

// mammoth 只给 Node 入口配了类型；浏览器入口是同一份 UMD 包，签名一致
declare module 'mammoth/mammoth.browser' {
  export function convertToHtml(input: { arrayBuffer: ArrayBuffer }): Promise<{ value: string; messages: unknown[] }>
}

// 安卓原生通过 WebView 注入的安全区高度（dp）
interface Window {
  __safeInsets?: (top: number, bottom: number) => void
  __errs?: string[]
}
