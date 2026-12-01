import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import './theme.css'
import './index.css'
import App from './App.tsx'

// 安卓原生把系统栏高度（dp）通过这个钩子传进来；浏览器里没有桥时用 theme.css 的兜底值。
window.__safeInsets = (top: number, bottom: number) => {
  const root = document.documentElement
  if (top > 0) root.style.setProperty('--safe-top', `${top}px`)
  if (bottom > 0) root.style.setProperty('--safe-bottom', `${bottom}px`)
}

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>,
)
