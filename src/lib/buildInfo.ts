/** 安卓原生安装包信息（用于「安装包版本 vs 界面版本」自检） */
export type NativeBuildInfo = {
  packageName: string
  versionName: string
  versionCode: number
  firstInstallTime: number
  lastUpdateTime: number
}

type BuildBridge = {
  info?: () => string
  clearWebCache?: () => void
}

export function nativeBuildInfo(): NativeBuildInfo | null {
  const bridge = (window as unknown as { BuildInfo?: BuildBridge }).BuildInfo
  if (!bridge?.info) return null
  try {
    return JSON.parse(bridge.info()) as NativeBuildInfo
  } catch {
    return null
  }
}

export function clearWebCache(): void {
  ;(window as unknown as { BuildInfo?: BuildBridge }).BuildInfo?.clearWebCache?.()
}
