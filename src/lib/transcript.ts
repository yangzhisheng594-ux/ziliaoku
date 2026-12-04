import type { TranscriptEntry } from './localStore'

const STAMP_PREFIX = /^\[(?:(\d{1,3}):)?(\d{1,3}):(\d{2})\]\s*/

/**
 * 把用户改过的文稿文本还原成带时间点的行。
 * 录音详情里改字改的是整段文本，光存 transcript 不改 lines，时间戳和后面所有处理都还是旧文字。
 */
export function parseTranscriptLines(transcript: string): TranscriptEntry[] {
  const lines: TranscriptEntry[] = []
  for (const row of transcript.split(/\r?\n/)) {
    const text = row.trim()
    if (!text) continue
    const stamp = text.match(STAMP_PREFIX)
    if (!stamp) continue
    const hours = stamp[1] ? Number(stamp[1]) : 0
    const minutes = Number(stamp[2])
    const seconds = Number(stamp[3])
    const offsetMs = ((hours * 60 + minutes) * 60 + seconds) * 1000
    const rest = text.slice(stamp[0].length)
    const colon = rest.indexOf('：')
    const speaker = colon > 0 ? rest.slice(0, colon).trim() : ''
    const body = colon > 0 ? rest.slice(colon + 1).trim() : rest
    if (!body) continue
    lines.push({ speaker: speaker || 'unknown', text: body, offsetMs })
  }
  return lines
}
