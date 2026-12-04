/**
 * 说话人分离桥的 JS 端（对应 SpeakerDiarizer.kt）。
 *
 * 和 NativeAsr 是两套东西：
 *   - NativeAsr 负责「把话变成字」，录音时逐句吐出来；
 *   - NativeDiarization 负责「这句是谁说的」，录音结束后拿整段 PCM 跑一次。
 *
 * 之所以分开：说话人分离要全局聚类，必须看到整段音频才能保证同一个人
 * 从头到尾是同一个编号。流式场景下谁也做不到这件事。
 */
export type DiarizationSegment = {
  /** 起点，毫秒 */
  start: number
  /** 终点，毫秒 */
  end: number
  /** 说话人编号，从 0 开始 */
  speaker: number
}

export type DiarizationEvent =
  | { type: 'state'; stage: 'loading' | 'processing' | 'idle' }
  | { type: 'progress'; percent: number }
  | {
      type: 'result'
      segments: DiarizationSegment[]
      speakers: number
      /** 音频超过 15 分钟，只处理了前面一段 */
      truncated: boolean
      elapsedMs: number
      coveredSeconds: number
      reportedSeconds: number
    }
  | { type: 'error'; message: string }

type DiarizationBridge = {
  isAvailable: () => boolean
  isRunning: () => boolean
  run: (pcmPath: string, seconds: number) => void
  cancel: () => void
}

declare global {
  interface Window {
    NativeDiarization?: DiarizationBridge
    __nativeDiarEvent?: (event: DiarizationEvent) => void
  }
}

/** 包里有分轨模型才挂了这个桥。 */
export function diarizationAvailable(): boolean {
  try { return Boolean(window.NativeDiarization?.isAvailable()) } catch { return false }
}

export function diarizationRunning(): boolean {
  try { return Boolean(window.NativeDiarization?.isRunning()) } catch { return false }
}

export function subscribeDiarization(handler: (event: DiarizationEvent) => void): () => void {
  window.__nativeDiarEvent = handler
  return () => { if (window.__nativeDiarEvent === handler) delete window.__nativeDiarEvent }
}

export function runDiarization(pcmPath: string, seconds: number): boolean {
  const bridge = window.NativeDiarization
  if (!bridge || !pcmPath) return false
  try { bridge.run(pcmPath, Math.round(seconds)); return true } catch { return false }
}

export function cancelDiarization() {
  try { window.NativeDiarization?.cancel() } catch { /* 桥已卸载 */ }
}

/**
 * 把分离结果贴回已有文稿。
 *
 * 注意 offsetMs 的含义：它是「这句话说完」的时刻（识别出结果的时间），
 * 不是句子起点，所以它天然落在两句之间的静音里。直接拿这个点去找片段，
 * 大半会落在空档上，表现为「分出了 N 位说话人，但稿子大量没标签」。
 *
 * 做法：从 offsetMs 往前退一个句子窗口，和每个片段算重叠长度，取重叠最长的那个。
 * 编号对齐现有体系（spk-1 ~ spk-6），改名、颜色、导出全部直接复用。
 */
const LINE_WINDOW_MS = 2500

export function assignSpeakers<T extends { offsetMs: number }>(
  lines: T[],
  segments: DiarizationSegment[],
): (T & { speaker: string })[] {
  if (!segments.length) return lines.map(line => ({ ...line, speaker: 'unknown' }))
  return lines.map(line => {
    const end = line.offsetMs
    const start = Math.max(0, end - LINE_WINDOW_MS)
    let best: DiarizationSegment | null = null
    let bestOverlap = 0
    for (const segment of segments) {
      const overlap = Math.min(end, segment.end) - Math.max(start, segment.start)
      if (overlap > bestOverlap) { bestOverlap = overlap; best = segment }
    }
    return { ...line, speaker: best ? speakerIdOf(best.speaker) : 'unknown' }
  })
}

/** 聚类编号 0 起 → spk-1 起；超过 6 人并到最后一个（界面只准备了 6 个）。 */
export function speakerIdOf(index: number): string {
  const safe = Number.isFinite(index) ? Math.max(0, Math.round(index)) : 0
  return `spk-${Math.min(safe, 5) + 1}`
}

/** 界面显示用：spk-1 → 说话人一 */
export function speakerText(speaker: string | undefined): string {
  if (!speaker || speaker === 'unknown') return ''
  const match = /^spk-([1-6])$/.exec(speaker)
  return match ? `说话人${'一二三四五六'[Number(match[1]) - 1]}` : ''
}
