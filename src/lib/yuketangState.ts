import type { RainState } from '../services/yuketang'

/**
 * 雨课堂连接状态机（纯函数，可单测）。
 *
 * 存在的理由：UI 想显示「正在连接」，但 450ms 一次的 /status 轮询会带回
 * 连接器还没建会话时的 disconnected。以前 UI 直接 setConnectionState(data.state)，
 * 于是「正在连接」刚亮起来就被打回「未登录」，用户以为连接失败，反复点扫码。
 *
 * 规则：一旦进入 connecting / waiting_scan，只有在拿到强证据（connected）、
 * 明确失败、或超过 LOCK_MS 之后，才允许离开。
 */
export type RainEvent =
  | { type: 'probe'; state: RainState }
  | { type: 'probe_failed' }
  | { type: 'login_requested' }
  | { type: 'login_timeout' }
  | { type: 'session_expired' }

export const LOGIN_LOCK_MS = 12000

const LOCKED: RainState[] = ['connecting', 'waiting_scan']

function isLocked(state: RainState) {
  return LOCKED.includes(state)
}

export function nextRainState(
  current: RainState,
  event: RainEvent,
  loginStartedAt = 0,
  now = Date.now(),
): RainState {
  switch (event.type) {
    case 'login_requested':
      if (current === 'connected') return current
      return 'connecting'

    case 'login_timeout':
      return 'error'

    case 'session_expired':
      return 'disconnected'

    case 'probe_failed':
      return 'offline'

    case 'probe': {
      const incoming = event.state
      // 连接器说已连上，是强证据，任何状态都接受
      if (incoming === 'connected') return 'connected'
      // 连接器在等扫码，说明登录请求已被受理，可以推进
      if (incoming === 'waiting_scan') return 'waiting_scan'
      if (incoming === 'checking') return isLocked(current) ? current : 'checking'
      if (incoming === 'disconnected') {
        // 登录刚发起，连接器还没来得及建会话，这段时间不打回
        if (isLocked(current) && now - loginStartedAt < LOGIN_LOCK_MS) return current
        if (isLocked(current)) return 'error'
        return 'disconnected'
      }
      if (incoming === 'offline') return 'offline'
      if (incoming === 'error') return isLocked(current) ? current : 'error'
      return incoming
    }

    default:
      return current
  }
}

/** connecting 超时后要显示什么 */
export function rainStateCopy(state: RainState, seconds = 0): string {
  switch (state) {
    case 'checking':
      return '正在检查雨课堂'
    case 'offline':
      return '雨课堂引擎没启动'
    case 'disconnected':
      return '雨课堂未登录'
    case 'connecting':
      return seconds >= 6 ? `引擎还在响应（${seconds} 秒）` : '正在连接雨课堂'
    case 'waiting_scan':
      return '等待微信确认'
    case 'connected':
      return '已连接'
    case 'error':
      return '连接没成功'
    default:
      return '未知状态'
  }
}
