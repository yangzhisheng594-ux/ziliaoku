/**
 * 悬浮字幕自动翻译的配置。
 * 存在原生 SharedPreferences（键名和 overlay 服务同一份），没桥时退回 localStorage，网页预览也能改。
 */
export type TranslateConfig = {
  enabled: boolean
  endpoint: string
  key: string
  model: string
  target: string
}

const DEFAULTS: TranslateConfig = {
  enabled: false,
  endpoint: '',
  key: '',
  model: '',
  target: '中文',
}

/** 悬浮窗和设置页共用同一份目标语言列表。 */
export const TRANSLATE_TARGETS = ['中文', 'English', '日本語', '한국어', 'Français', 'Deutsch', 'Español']

type Bridge = { get: () => string; set: (json: string) => boolean }

function bridge(): Bridge | undefined {
  return (window as unknown as { ZlkTranslate?: Bridge }).ZlkTranslate
}

export function readTranslate(): TranslateConfig {
  const b = bridge()
  if (b) {
    try {
      const raw = b.get()
      const o = JSON.parse(raw || '{}') as Partial<TranslateConfig>
      return { ...DEFAULTS, ...o, enabled: Boolean(o.enabled) }
    } catch {
      return DEFAULTS
    }
  }
  try {
    const raw = localStorage.getItem('zlk-translate')
    return raw ? { ...DEFAULTS, ...(JSON.parse(raw) as Partial<TranslateConfig>) } : DEFAULTS
  } catch {
    return DEFAULTS
  }
}

export function saveTranslate(cfg: TranslateConfig) {
  const b = bridge()
  if (b) {
    try {
      b.set(JSON.stringify(cfg))
      return
    } catch {
      // 桥挂了就走下面的兜底，至少预览能存
    }
  }
  localStorage.setItem('zlk-translate', JSON.stringify(cfg))
}

export function translateUsable(cfg: TranslateConfig): boolean {
  return cfg.enabled && cfg.endpoint.trim() !== '' && cfg.key.trim() !== '' && cfg.model.trim() !== ''
}
