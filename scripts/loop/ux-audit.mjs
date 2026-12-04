/**
 * ux-audit.mjs — 前端体验硬指标审计（可循环跑，可自动修）
 *
 * 审查项（都能量化，不靠感觉）：
 *   F1 字体栈：除 theme.css 外不允许再声明 font-family（必须走 --wr-font-ui）
 *   F2 字号下限：正文/控件字号 < 12px 一律算违规（封面、装饰、角标白名单）
 *   F3 圆角收敛：只允许 0 / 6 / 10 / 16 / 22 / 999 / 50%
 *   F4 圆角禁止 !important（说明有规则在打架）
 *   F5 重复关键帧：多个 @keyframes 做同一件事（都是 rotate 360）
 *   F6 骨架屏：src 下必须存在 Skeleton 组件与 .skeleton 样式
 *   F7 主按钮尺寸：.button 高度必须 44px（触控下限）
 *
 * 用法：
 *   node scripts/loop/ux-audit.mjs           只看
 *   node scripts/loop/ux-audit.mjs --fix     自动修 F2 / F3（保守映射，跳过白名单选择器）
 *   node scripts/loop/ux-audit.mjs --json    只出 JSON
 */
import { readFileSync, readdirSync, writeFileSync, existsSync, mkdirSync } from 'node:fs'
import { join } from 'node:path'

const SRC = join(process.cwd(), 'src')
const FIX = process.argv.includes('--fix')
const JSON_ONLY = process.argv.includes('--json')

/** 字号白名单：这些选择器里的小字是版式的一部分（封面缩略、角标、装饰），不动 */
const SIZE_SKIP = /(cover|mark|spark|art|decoration|eyebrow|badge|dot\b|avatar|badge|watermark|superscript|sub\b)/i

/** 圆角映射：任何值都归到这 4 档 + 两个语义值 */
const RADIUS_ALLOW = new Set(['0', '6px', '10px', '16px', '22px', '999px', '50%'])
function mapRadius(raw) {
  const num = parseFloat(raw)
  if (Number.isNaN(num)) return raw
  if (num <= 8) return '6px'
  if (num <= 12) return '10px'
  if (num <= 18) return '16px'
  return '22px'
}

const findings = []
const push = (file, line, rule, detail) => findings.push({ file, line, rule, detail })

const cssFiles = readdirSync(SRC).filter(f => f.endsWith('.css'))
const bodies = new Map()
for (const f of cssFiles) bodies.set(f, readFileSync(join(SRC, f), 'utf8'))

// ---------- F1 字体栈 ----------
for (const [file, body] of bodies) {
  if (file === 'theme.css') continue
  body.split(/\r?\n/).forEach((line, i) => {
    if (/font-family\s*:/.test(line) && !/var\(--wr-font/.test(line)) {
      push(file, i + 1, 'F1 字体栈重复声明', line.trim().slice(0, 110))
    }
  })
}

// ---------- F2 字号下限 / F3 圆角收敛 / F4 圆角 !important ----------
let fixedSize = 0, fixedRadius = 0
for (const [file, body] of bodies) {
  const lines = body.split(/\r?\n/)
  let changed = false
  const out = lines.map((line, i) => {
    // 逐行找最近的选择器（向上回看 3 行，够用且不误伤）
    const selectorHint = [line, lines[i - 1] ?? '', lines[i - 2] ?? ''].join(' ')

    // 字号
    let next = line.replace(/font-size\s*:\s*([0-9.]+)px/g, (m, n) => {
      const v = parseFloat(n)
      if (v >= 12) return m
      if (SIZE_SKIP.test(selectorHint)) return m
      push(file, i + 1, 'F2 字号小于 12px', `${n}px → 12px`)
      if (FIX) { fixedSize++; changed = true; return 'font-size: 12px' }
      return m
    })

    // 圆角
    next = next.replace(/border-radius\s*:\s*([^;}]+)/g, (m, value) => {
      if (/var\(--/.test(value)) return m
      const parts = value.split('/')[0].trim().split(/\s+/)
      const mapped = parts.map(p => {
        if (RADIUS_ALLOW.has(p)) return p
        if (/%$/.test(p)) return p
        return mapRadius(p)
      })
      const rebuilt = mapped.join(' ')
      if (rebuilt !== parts.join(' ')) {
        push(file, i + 1, 'F3 圆角不在档位内', `${value.trim()} → ${rebuilt}`)
        if (FIX) { fixedRadius++; changed = true; return `border-radius: ${rebuilt}` }
      }
      // 只允许「语义圆角」（圆形 / 直角）用 !important，像素圆角不允许
      const clean = parts.join(' ').replace(/!important/g, '').trim()
      if (/!important/.test(value) && !/^(50%|0)$/.test(clean)) {
        push(file, i + 1, 'F4 圆角用 !important', m.trim().slice(0, 100))
      }
      return m
    })

    return next
  })
  if (FIX && changed) writeFileSync(join(SRC, file), out.join('\n'), 'utf8')
}

// ---------- F5 重复关键帧 ----------
const frameSigs = new Map()
for (const [file, body] of bodies) {
  for (const m of body.matchAll(/@keyframes\s+([\w-]+)\s*\{([\s\S]*?)\n\}/g)) {
    const sig = m[2].replace(/\s+/g, '')
    if (/rotate\(360deg\)/.test(sig) && sig.length < 80) {
      if (!frameSigs.has('rotate')) frameSigs.set('rotate', [])
      frameSigs.get('rotate').push(`${file}: ${m[1]}`)
    }
  }
}
if ((frameSigs.get('rotate') ?? []).length > 1) {
  push('src/*.css', 0, 'F5 重复关键帧', `同一旋转动画写了多份 → ${frameSigs.get('rotate').join(' / ')}`)
}

// ---------- F6 骨架屏 ----------
const hasSkeletonTsx = existsSync(join(SRC, 'Skeleton.tsx'))
const hasSkeletonCss = [...bodies.values()].some(b => /\.skeleton\b/.test(b))
if (!hasSkeletonTsx || !hasSkeletonCss) {
  push('src/', 0, 'F6 骨架屏缺失', `Skeleton.tsx=${hasSkeletonTsx} / .skeleton 样式=${hasSkeletonCss}`)
}

// ---------- F7 主按钮尺寸 ----------
const all = [...bodies.values()].join('\n')
const themeBody = bodies.get('theme.css') ?? ''
if (!/--btn-h\s*:\s*44px/.test(themeBody)) {
  push('src/theme.css', 0, 'F7 主按钮偏小', '--btn-h 未定义为 44px（触控下限）')
}
const btn = /\.button\s*\{([^}]*)\}/.exec(all)
if (btn && /height\s*:\s*([0-9.]+)px/.test(btn[1]) && parseFloat(/height\s*:\s*([0-9.]+)px/.exec(btn[1])[1]) < 44) {
  push('src/*.css', 0, 'F7 主按钮偏小', `.button 写死了 ${/height\s*:\s*([0-9.]+)px/.exec(btn[1])[1]}px`)
}

// ---------- 报告 ----------
const byRule = findings.reduce((acc, f) => ((acc[f.rule] = (acc[f.rule] ?? 0) + 1), acc), {})
const penalty = Object.entries(byRule).reduce((sum, [rule, n]) => {
  const weight = rule.startsWith('F2') || rule.startsWith('F3') ? 0.3 : 8
  return sum + n * weight
}, 0)
const score = Math.max(0, Math.round(100 - penalty))

mkdirSync(join(process.cwd(), 'output', 'ux-patrol'), { recursive: true })
writeFileSync(join(process.cwd(), 'output', 'ux-patrol', 'audit-findings.json'), JSON.stringify({ score, byRule, findings }, null, 2))

if (JSON_ONLY) {
  console.log(JSON.stringify({ score, byRule, total: findings.length }, null, 2))
} else {
  if (FIX) console.log(`已自动修：字号 ${fixedSize} 处、圆角 ${fixedRadius} 处`)
  console.log(`体验得分 ${score}/100，违规 ${findings.length} 条`)
  for (const [rule, n] of Object.entries(byRule)) console.log(`  ${rule} × ${n}`)
  const shown = findings.filter(f => !f.rule.startsWith('F2') && !f.rule.startsWith('F3')).slice(0, 20)
  for (const f of shown) console.log(`  ${f.file}:${f.line} [${f.rule}] ${f.detail}`)
}
process.exitCode = findings.length ? 1 : 0
