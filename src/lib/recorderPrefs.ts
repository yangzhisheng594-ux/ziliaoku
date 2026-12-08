/** 录音文稿的复制偏好。默认只复制正文：多数人粘出去就是为了直接用。 */

export const COPY_STAMP_KEY = 'ziliaoku-copy-stamp'

export function copyWithStamp(): boolean {
  try { return localStorage.getItem(COPY_STAMP_KEY) === '1' } catch { return false }
}

export function setCopyWithStamp(value: boolean) {
  try { localStorage.setItem(COPY_STAMP_KEY, value ? '1' : '0') } catch { /* 隐私模式忽略 */ }
}

/** 去掉每行开头的 [00:12] / [75:30] 时间戳，其它方括号内容（引用编号之类）原样保留。 */
export function stripTimestamps(text: string): string {
  return text.replace(/^[ \t]*\[\d{1,3}:\d{2}(?::\d{2})?\][ \t]*/gm, '')
}
