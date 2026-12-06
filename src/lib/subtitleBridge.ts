/**
 * 悬浮字幕桥：桌面和安卓走两条完全不同的实现，前端只认这一层。
 *
 * - 桌面（Tauri）：字幕画在第二个无边框置顶窗口里，用事件广播过去。
 * - 安卓：字幕画在系统级悬浮窗（WindowManager）里，用一个 JavascriptInterface 桥推送。
 *   必须走原生：WebView 里的任何 DOM 都出不了自己的窗口，压不到雨课堂/微信上面。
 *
 * 任何一步失败都不抛给调用方：录课是主线，字幕是增强，字幕坏了不许拖垮录音。
 */

type SubtitlePayload = {
  /** 已经定稿的上一句 */
  prev?: string
  /** 正在说的这一句 */
  text?: string
  /** 这一句是否已经定稿 */
  done?: boolean
}

type SubtitleState = {
  recording: boolean
  engineReady: boolean
}

type AndroidSubtitleBridge = {
  supported?: () => string
  canDraw?: () => string
  requestPermission?: () => void
  /** 入参是一整串 JSON：{ state, prev, text, done } */
  update?: (payload: string) => void
  close?: () => void
}

function androidBridge(): AndroidSubtitleBridge | undefined {
  return (window as unknown as { ZlkSubtitle?: AndroidSubtitleBridge }).ZlkSubtitle
}

function inTauri(): boolean {
  return typeof (window as unknown as { __TAURI_INTERNALS__?: unknown }).__TAURI_INTERNALS__ !== 'undefined'
}

/** 当前 WebView 是不是那个悬浮字幕窗口。main.tsx 靠它决定渲染整个 App 还是一条字幕。 */
export function currentWindowLabel(): string {
  // 安卓只有一个 WebView，没有第二个字幕窗口（系统级字幕走原生 WindowManager）。
  // Tauri 在安卓上 metadata.currentWindow.label 会带出桌面配置里的旧值，
  // 一旦被判成 'subtitle'，整个 App 就退化成一条透明字幕 —— 白屏 + 返回不了就是这么来的。
  if (typeof navigator !== 'undefined' && /Android/i.test(navigator.userAgent)) return 'main'
  if (!inTauri()) return 'main'
  try {
    // 同步读，不需要 await：窗口 label 在 WebView 启动时就定了
    const internals = (window as unknown as {
      __TAURI_INTERNALS__?: { metadata?: { currentWindow?: { label?: string } } }
    }).__TAURI_INTERNALS__
    return internals?.metadata?.currentWindow?.label ?? 'main'
  } catch {
    return 'main'
  }
}

/** 这个平台到底能不能做系统级悬浮字幕。 */
export function subtitleSupported(): boolean {
  if (androidBridge()?.supported) return androidBridge()!.supported!() === '1'
  return inTauri()
}

/**
 * 安卓 10+ 的「显示在其他应用上层」授权状态。
 * 桌面永远返回 true（置顶窗口不需要授权）。
 */
export function overlayPermissionGranted(): boolean {
  const bridge = androidBridge()
  if (!bridge?.canDraw) return true
  try {
    return bridge.canDraw() === '1'
  } catch {
    return false
  }
}

/** 跳系统设置页让用户开权限。桌面无操作。 */
export function requestOverlayPermission(): void {
  try {
    androidBridge()?.requestPermission?.()
  } catch {
    /* 设置页打不开就算了，界面上会继续提示未授权 */
  }
}

/** 显示/隐藏字幕容器。桌面要显式开关第二个窗口；安卓由原生服务自己管。 */
export async function setSubtitleVisible(show: boolean): Promise<boolean> {
  const bridge = androidBridge()
  if (bridge?.update) {
    try {
      if (!show) bridge.close?.()
      // 安卓悬浮字幕只在录音中才允许打开（toggleSubtitle 已校验），
      // 创建时直接带 recording:true，避免先推 false 再推 true 的竞态让头部停在「未在录音」
      if (show) bridge.update(JSON.stringify({ show: true, state: { recording: true, engineReady: false }, text: '' }))
      return show
    } catch {
      return false
    }
  }
  if (!inTauri()) return false
  try {
    const { invoke } = await import('@tauri-apps/api/core')
    return await invoke<boolean>('subtitle_window', { show })
  } catch {
    return false
  }
}

/** 字幕是否已经在显示（刷新页面后恢复开关用）。 */
export async function subtitleIsVisible(): Promise<boolean> {
  const bridge = androidBridge()
  if (bridge?.supported) return false
  if (!inTauri()) return false
  try {
    const { invoke } = await import('@tauri-apps/api/core')
    return await invoke<boolean>('subtitle_visible')
  } catch {
    return false
  }
}

/** 推送字幕正文。partial 每几百毫秒一次，这里不排队、后到的直接覆盖先到的。 */
export async function pushSubtitleLine(payload: SubtitlePayload): Promise<void> {
  const bridge = androidBridge()
  if (bridge?.update) {
    try {
      bridge.update(JSON.stringify({ text: payload.text ?? '', prev: payload.prev ?? '', done: Boolean(payload.done) }))
    } catch {
      /* 原生侧异常不影响录音 */
    }
    return
  }
  if (!inTauri()) return
  try {
    const { emit } = await import('@tauri-apps/api/event')
    await emit('subtitle:line', payload)
  } catch {
    /* 窗口还没建好时事件会丢，下一句会补上 */
  }
}

/** 推送录音状态（是否在录、引擎是否就绪）。 */
export async function pushSubtitleState(state: SubtitleState): Promise<void> {
  const bridge = androidBridge()
  if (bridge?.update) {
    try {
      bridge.update(JSON.stringify({ state }))
    } catch {
      /* 同上 */
    }
    return
  }
  if (!inTauri()) return
  try {
    const { emit } = await import('@tauri-apps/api/event')
    await emit('subtitle:state', state)
  } catch {
    /* 同上 */
  }
}
