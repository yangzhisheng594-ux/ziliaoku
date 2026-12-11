import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
// MiSans：小米发布、免费商用，字面圆润。必须本地内嵌，
// 否则 Windows 上会一路回退到微软雅黑，界面质感全丢。
import 'misans/lib/Normal/MiSans-Regular.min.css'
import 'misans/lib/Normal/MiSans-Medium.min.css'
import 'misans/lib/Normal/MiSans-Semibold.min.css'
import './theme.css'
import './index.css'
import App from './App.tsx'
import { SubtitleOverlay } from './SubtitleOverlay.tsx'
// 手机端专用层：必须最后加载，前面十几个历史样式文件一律不动
import './Mobile.css'
// 1.0.59 覆盖层：列数密度、顶部留白、三段切换，必须压在 Mobile.css 之后
import './Zlk1059.css'
// 资料库总目录 / 资料集：压在历史覆盖层之后，避免被旧的资料库网格规则压回文件夹感
import './Collections.css'
import './ReaderCompact.css'
import './CoverPolish.css'
import { clearWebCache, nativeBuildInfo } from './lib/buildInfo'
import { currentWindowLabel } from './lib/subtitleBridge'

// 安卓原生把系统栏高度（dp）通过这个钩子传进来；浏览器里没有桥时用 theme.css 的兜底值。
window.__safeInsets = (top: number, bottom: number) => {
  const root = document.documentElement
  if (top > 0) root.style.setProperty('--safe-top', `${top}px`)
  if (bottom > 0) root.style.setProperty('--safe-bottom', `${bottom}px`)
}

// 键盘弹出时把被遮住的高度告诉 CSS：底部弹窗和悬浮提示据此上移，输入框不被盖。
// 安卓 WebView 不给 env(keyboard)，只能用 visualViewport 自己量。
const syncKeyboardInset = () => {
  const viewport = window.visualViewport
  if (!viewport) return
  const covered = Math.max(0, window.innerHeight - viewport.height - viewport.offsetTop)
  document.documentElement.style.setProperty('--kb-inset', `${Math.round(covered)}px`)
}
window.visualViewport?.addEventListener('resize', syncKeyboardInset)
window.visualViewport?.addEventListener('scroll', syncKeyboardInset)
syncKeyboardInset()

// 悬浮字幕是同一份前端资源的第二个窗口。它不是「又一个主界面」：
// 不初始化数据库、不加载整套 App，只画一条字幕，省显存也省启动时间。
const overlayOnly = currentWindowLabel() === 'subtitle'

// 覆盖安装后的自检：安装包已经是新版，但界面还停在旧版本 = WebView 缓存了旧 index.html。
// 只自动清一次（带 localStorage 标记），清完重载即恢复；仍不一致就由「我」页的诊断行暴露。
const installed = nativeBuildInfo()
if (!overlayOnly && installed && installed.versionName && installed.versionName !== __APP_VERSION__) {
  const key = `zlk-cache-reset-${installed.versionName}-${__APP_VERSION__}`
  if (!localStorage.getItem(key)) {
    localStorage.setItem(key, '1')
    clearWebCache()
  }
}

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    {overlayOnly ? <SubtitleOverlay /> : <App />}
  </StrictMode>,
)

// React 已经画出来，把启动兜底那层布撤掉
requestAnimationFrame(() => document.getElementById('boot-fallback')?.remove())
