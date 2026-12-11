import { useSyncExternalStore } from 'react'

/** 封面偏好：开着就用文件真实内容生成封面，关掉就统一用资料哭设计封面。 */
const COVER_PRELOAD_KEY = 'ziliaoku-cover-preload-v1'
const listeners = new Set<() => void>()

function emit() {
  listeners.forEach(listener => listener())
}

function subscribe(listener: () => void) {
  listeners.add(listener)
  const onStorage = (event: StorageEvent) => {
    if (event.key === COVER_PRELOAD_KEY) emit()
  }
  window.addEventListener('storage', onStorage)
  return () => {
    listeners.delete(listener)
    window.removeEventListener('storage', onStorage)
  }
}

export function coverPreloadEnabled() {
  try {
    return localStorage.getItem(COVER_PRELOAD_KEY) !== 'off'
  } catch {
    return true
  }
}

export function setCoverPreloadEnabled(enabled: boolean) {
  try {
    localStorage.setItem(COVER_PRELOAD_KEY, enabled ? 'on' : 'off')
  } catch {
    // 本地存储不可用时只影响持久化，当前页面仍然生效。
  }
  emit()
}

export function useCoverPreload() {
  return useSyncExternalStore(subscribe, coverPreloadEnabled, () => true)
}
