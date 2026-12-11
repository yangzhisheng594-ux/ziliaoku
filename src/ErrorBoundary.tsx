import { Component, Fragment, type ErrorInfo, type ReactNode } from 'react'

/**
 * ErrorBoundary —— 第三方组件 / 重模块的兜底。
 *
 * 为什么要有：pdf.js 的 worker 挂了、录音模块拿到畸形数据、某个可选插件在
 * 老 WebView 上初始化失败，都会在 render 阶段直接抛。没有边界就是整页白屏，
 * 用户只会说「打不开」。有了边界，坏掉的只是那一块，其余照常能用。
 *
 * 设计上克制：
 * - 不联网上报，只 console.error，方便你在开发工具里翻
 * - 「重试」只重建子树，不清空页面其他状态（用户没保存的稿子还在）
 * - 「刷新页面」才走 location.reload()
 */

interface ErrorBoundaryProps {
  children: ReactNode
  /** 出错卡片上显示的名字，例如「PDF 阅读器」 */
  label?: string
  /** 完全自定义兜底 UI 时传这个 */
  fallback?: ReactNode
}

interface ErrorBoundaryState {
  error: Error | null
  retryKey: number
}

export class ErrorBoundary extends Component<ErrorBoundaryProps, ErrorBoundaryState> {
  state: ErrorBoundaryState = { error: null, retryKey: 0 }

  static getDerivedStateFromError(error: Error): Partial<ErrorBoundaryState> {
    return { error }
  }

  componentDidCatch(error: Error, info: ErrorInfo) {
    console.error(`[ErrorBoundary] ${this.props.label ?? '组件'} 渲染失败：`, error, info.componentStack)
  }

  private retry = () => {
    // 只清 error 不会重建子树，同一个错误会在下一次 render 立刻再抛。
    this.setState(state => ({ error: null, retryKey: state.retryKey + 1 }))
  }

  private refresh = () => {
    window.location.reload()
  }

  render() {
    const { error, retryKey } = this.state
    if (!error) return <Fragment key={retryKey}>{this.props.children}</Fragment>
    if (this.props.fallback) return this.props.fallback

    const label = this.props.label ?? '这个组件'

    return (
      <div
        role="alert"
        style={{
          display: 'flex',
          flexDirection: 'column',
          alignItems: 'flex-start',
          gap: 10,
          margin: '16px 0',
          padding: '18px 20px',
          borderRadius: 12,
          border: '1px solid #eceff1',
          background: '#fff',
        }}
      >
        <strong style={{ fontSize: 15, color: '#242527' }}>{label}加载失败</strong>
        <p style={{ margin: 0, fontSize: 13, lineHeight: 1.6, color: '#6b7075' }}>
          这一块没能启动，页面其他功能不受影响。先点重试；还不行就刷新页面。
        </p>
        <code
          style={{
            maxWidth: '100%',
            overflow: 'hidden',
            textOverflow: 'ellipsis',
            whiteSpace: 'nowrap',
            fontSize: 11,
            color: '#a0a5aa',
          }}
        >
          {error.message || error.name}
        </code>
        <div style={{ display: 'flex', gap: 8 }}>
          <button
            type="button"
            onClick={this.retry}
            style={{
              padding: '7px 14px', borderRadius: 999, border: 'none', cursor: 'pointer',
              fontSize: 13, color: '#fff', background: '#1f6feb',
            }}
          >
            重试
          </button>
          <button
            type="button"
            onClick={this.refresh}
            style={{
              padding: '7px 14px', borderRadius: 999, cursor: 'pointer',
              fontSize: 13, color: '#3d4247', background: '#f2f4f6', border: '1px solid #e4e8eb',
            }}
          >
            刷新页面
          </button>
        </div>
      </div>
    )
  }
}
