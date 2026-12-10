import { useEffect, useState } from 'react'

/**
 * 书架 / 真题共用的列数记忆。
 * 2–5 列都能选，默认 3 列（跟原来书架一致）。存在本机，换页不丢。
 */
export const GRID_COL_COUNTS = [2, 3, 4, 5] as const
const KEY = 'zlk-grid-cols'

export function readGridCols(): number {
  try {
    const raw = Number(localStorage.getItem(KEY))
    return (GRID_COL_COUNTS as readonly number[]).includes(raw) ? raw : 3
  } catch {
    return 3
  }
}

function apply(cols: number) {
  document.documentElement.style.setProperty('--zlk-cols', String(cols))
}

export function useGridCols(): [number, (next: number) => void] {
  const [cols, setCols] = useState<number>(() => readGridCols())

  useEffect(() => {
    apply(cols)
    const sync = () => setCols(readGridCols())
    window.addEventListener('zlk-grid-cols', sync)
    return () => window.removeEventListener('zlk-grid-cols', sync)
  }, [cols])

  const update = (next: number) => {
    const safe = (GRID_COL_COUNTS as readonly number[]).includes(next) ? next : 3
    try { localStorage.setItem(KEY, String(safe)) } catch { /* 隐私模式写不进去也不影响这一轮 */ }
    apply(safe)
    setCols(safe)
    window.dispatchEvent(new Event('zlk-grid-cols'))
  }

  return [cols, update]
}

/** 点一下换下一档：2 → 3 → 4 → 5 → 2 */
export function nextGridCols(current: number): number {
  const at = (GRID_COL_COUNTS as readonly number[]).indexOf(current)
  return GRID_COL_COUNTS[(at + 1) % GRID_COL_COUNTS.length]
}
