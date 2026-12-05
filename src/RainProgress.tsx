import { Loading } from './Loading'

const FLOW = ['连接雨课堂账号', '读取课堂列表', '筛选可保存课件', '下载并存入资料库']

/**
 * 雨课堂这条链路是全站最长的等待：扫码 → 拉课程 → 筛课件 → 逐份下载。
 * 无限转圈在这里最伤人，所以换成「已知阶段的确定性进度」：
 * 进度线走快起慢收的缓动（Fast Power），当前步用细环，已完成打勾。
 */
export function RainProgress({ stage, detail, seconds, failed }: { stage: number; detail?: string; seconds?: number; failed?: boolean }) {
  const total = FLOW.length
  const ratio = Math.max(0, Math.min(total, stage + (failed ? 0 : 0.45))) / total
  return (
    <div className="rain-progress" role="status" aria-live="polite">
      <div className="rain-progress-track" aria-hidden="true">
        <i className="rain-progress-fill" style={{ width: `${Math.round(ratio * 1000) / 10}%` }} />
      </div>
      <ol className="rain-progress-steps">
        {FLOW.map((label, index) => {
          const state = index < stage ? 'done' : index === stage ? (failed ? 'error' : 'active') : 'idle'
          return (
            <li key={label} className={`rain-progress-step ${state}`}>
              <span className="rain-progress-dot">
                {state === 'active' ? <Loading size="sm" /> : state === 'done' ? '✓' : state === 'error' ? '!' : index + 1}
              </span>
              <span className="rain-progress-label">{label}</span>
            </li>
          )
        })}
      </ol>
      {(detail || seconds !== undefined) && (
        <p className="rain-progress-detail">
          {detail}
          {seconds !== undefined && seconds >= 2 && <span className="rain-progress-clock"> · 已用 {seconds} 秒</span>}
        </p>
      )}
      {seconds !== undefined && seconds >= 25 && !failed && (
        <p className="rain-progress-hint">课件多的课程会慢一些，别关窗口，存完会自己出现。</p>
      )}
    </div>
  )
}
