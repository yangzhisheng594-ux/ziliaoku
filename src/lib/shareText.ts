/** 安卓分享：通知写好后直接调系统分享面板，能发微信/QQ。 */
type ShareBridge = { text?: (value: string, title: string) => string }

export async function shareText(text: string, title: string): Promise<'shared' | 'copied' | 'failed'> {
  const bridge = (window as unknown as { ZlkShare?: ShareBridge }).ZlkShare
  if (bridge?.text) {
    try {
      return bridge.text(text, title) === '1' ? 'shared' : 'failed'
    } catch {
      return 'failed'
    }
  }
  const nav = navigator as Navigator & { share?: (data: { title?: string; text?: string }) => Promise<void> }
  if (nav.share) {
    try {
      await nav.share({ title, text })
      return 'shared'
    } catch {
      return 'failed'
    }
  }
  try {
    await navigator.clipboard.writeText(text)
    return 'copied'
  } catch {
    return 'failed'
  }
}
