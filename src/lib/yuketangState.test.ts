import { describe, expect, it } from 'vitest'
import { LOGIN_LOCK_MS, nextRainState, rainStateCopy } from './yuketangState'

const T0 = 1_000_000

describe('雨课堂连接状态机', () => {
  it('登录刚发起时，轮询回来的 disconnected 不能把「正在连接」打回', () => {
    const started = T0
    const state = nextRainState('connecting', { type: 'probe', state: 'disconnected' }, started, started + 800)
    expect(state).toBe('connecting')
  })

  it('锁定期内多个轮询连续回来也保持 connecting', () => {
    const started = T0
    let state: ReturnType<typeof nextRainState> = 'connecting'
    for (const offset of [450, 900, 1350, 4000, LOGIN_LOCK_MS - 100]) {
      state = nextRainState(state, { type: 'probe', state: 'disconnected' }, started, started + offset)
      expect(state).toBe('connecting')
    }
  })

  it('超过锁定期还是 disconnected，转成明确的失败态', () => {
    const started = T0
    const state = nextRainState('connecting', { type: 'probe', state: 'disconnected' }, started, started + LOGIN_LOCK_MS + 1)
    expect(state).toBe('error')
  })

  it('一旦拿到 connected，任何状态都接受', () => {
    for (const from of ['checking', 'offline', 'disconnected', 'connecting', 'waiting_scan', 'error'] as const) {
      expect(nextRainState(from, { type: 'probe', state: 'connected' })).toBe('connected')
    }
  })

  it('waiting_scan 优先于 connecting，说明登录请求已被受理', () => {
    expect(nextRainState('connecting', { type: 'probe', state: 'waiting_scan' }, T0, T0 + 450)).toBe('waiting_scan')
  })

  it('非锁定态下 disconnected 正常生效', () => {
    expect(nextRainState('connected', { type: 'probe', state: 'disconnected' })).toBe('disconnected')
    expect(nextRainState('checking', { type: 'probe', state: 'disconnected' })).toBe('disconnected')
  })

  it('引擎探测失败直接进 offline，不等锁定期', () => {
    expect(nextRainState('connected', { type: 'probe_failed' })).toBe('offline')
    expect(nextRainState('connecting', { type: 'probe_failed' }, T0, T0 + 100)).toBe('offline')
  })

  it('已连接时再点登录不会把状态降级', () => {
    expect(nextRainState('connected', { type: 'login_requested' })).toBe('connected')
    expect(nextRainState('disconnected', { type: 'login_requested' })).toBe('connecting')
  })

  it('登录超时和会话过期各走各的出口', () => {
    expect(nextRainState('connecting', { type: 'login_timeout' })).toBe('error')
    expect(nextRainState('connected', { type: 'session_expired' })).toBe('disconnected')
  })

  it('文案覆盖所有状态，且连接中会显示秒数', () => {
    for (const state of ['checking', 'offline', 'disconnected', 'connecting', 'waiting_scan', 'connected', 'error'] as const) {
      expect(rainStateCopy(state).length).toBeGreaterThan(0)
    }
    expect(rainStateCopy('connecting', 8)).toContain('8')
  })
})
