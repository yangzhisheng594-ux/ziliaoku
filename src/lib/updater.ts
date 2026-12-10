/**
 * 应用内更新：检查 GitHub Release，下载 APK，交给安卓系统安装器。
 *
 * 不依赖 Tauri updater 插件：安卓端的安装必须走原生 DownloadManager + FileProvider，
 * 这里用最小桥接完成，不引入额外签名密钥和远端更新服务器。
 * 桌面端目前只打开 GitHub Release 页面，安卓端可完整下载并安装。
 */
export type ReleaseAsset = {
  name: string
  url: string
  size: number
  sha256: string
}

export type UpdateRelease = {
  version: string
  notes: string
  releaseUrl: string
  apk: ReleaseAsset | null
}

export type UpdateCheck = {
  release: UpdateRelease | null
  hasUpdate: boolean
  error: string
}

const REPO = 'yangzhisheng594-ux/ziliaoku'
const API = `https://api.github.com/repos/${REPO}/releases/latest`
const CACHE_KEY = 'zlk.update.latest.v1'
const CACHE_TTL = 24 * 60 * 60 * 1000

export function compareVersions(a: string, b: string): number {
  const clean = (value: string) => value.trim().replace(/^v/i, '').split(/[.+-]/).map(item => Number.parseInt(item, 10) || 0)
  const left = clean(a)
  const right = clean(b)
  const length = Math.max(left.length, right.length)
  for (let index = 0; index < length; index += 1) {
    const diff = (left[index] ?? 0) - (right[index] ?? 0)
    if (diff !== 0) return diff > 0 ? 1 : -1
  }
  return 0
}

function normalizeVersion(tag: string): string {
  return tag.trim().replace(/^v/i, '')
}

function digestOf(value: unknown): string {
  if (typeof value !== 'string' || !value.trim()) return ''
  return value.trim().toLowerCase().replace(/^sha256:/, '')
}

async function requestLatestRelease(): Promise<UpdateRelease | null> {
  const response = await fetch(API, { headers: { Accept: 'application/vnd.github+json' } })
  if (!response.ok) return null
  const data = await response.json() as {
    tag_name?: string
    body?: string
    html_url?: string
    assets?: Array<{ name?: string; browser_download_url?: string; size?: number; digest?: string }>
  }
  if (!data.tag_name) return null
  const apkAsset = data.assets?.find(asset => /\.apk$/i.test(asset.name ?? ''))
  return {
    version: normalizeVersion(data.tag_name),
    notes: data.body ?? '',
    releaseUrl: data.html_url ?? `https://github.com/${REPO}/releases`,
    apk: apkAsset?.browser_download_url
      ? {
          name: apkAsset.name ?? 'update.apk',
          url: apkAsset.browser_download_url,
          size: apkAsset.size ?? 0,
          sha256: digestOf(apkAsset.digest),
        }
      : null,
  }
}

export async function fetchLatestRelease(): Promise<UpdateRelease | null> {
  try {
    const release = await requestLatestRelease()
    if (release) localStorage.setItem(CACHE_KEY, JSON.stringify({ at: Date.now(), release }))
    return release
  } catch {
    return null
  }
}

export function cachedRelease(): UpdateRelease | null {
  try {
    const cached = JSON.parse(localStorage.getItem(CACHE_KEY) ?? 'null') as { at?: number; release?: UpdateRelease } | null
    if (!cached?.release || !cached.at) return null
    return cached.release
  } catch {
    return null
  }
}

/** 启动时静默检查一次，24 小时内不重复请求；失败不影响主流程。 */
export async function refreshUpdateCache(currentVersion = __APP_VERSION__): Promise<UpdateRelease | null> {
  try {
    const cached = JSON.parse(localStorage.getItem(CACHE_KEY) ?? 'null') as { at?: number; release?: UpdateRelease } | null
    if (cached?.release && cached.at && Date.now() - cached.at < CACHE_TTL) return cached.release
    const release = await fetchLatestRelease()
    if (!release) return null
    if (compareVersions(release.version, currentVersion) > 0 && !release.apk) return release
    return release
  } catch {
    return null
  }
}

export async function checkForUpdate(currentVersion = __APP_VERSION__): Promise<UpdateCheck> {
  const release = await fetchLatestRelease()
  if (!release) return { release: null, hasUpdate: false, error: '暂时无法获取版本信息' }
  return {
    release,
    hasUpdate: compareVersions(release.version, currentVersion) > 0,
    error: '',
  }
}

export type NativeUpdateBridge = {
  download?: (url: string, version: string) => string
  progress?: (id: string) => string
  verify?: (id: string, sha256: string) => string
  install?: (id: string) => string
  canInstall?: () => string
  openInstallSettings?: () => void
  cancel?: (id: string) => void
}

export function nativeUpdateBridge(): NativeUpdateBridge | null {
  if (typeof window === 'undefined') return null
  return (window as unknown as { ZlkUpdate?: NativeUpdateBridge }).ZlkUpdate ?? null
}
