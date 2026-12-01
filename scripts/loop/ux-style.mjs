/**
 * UX 巡检（视觉红线，静态 CSS）：
 *   2 分层靠微色阶，禁用粗黑边框（≥2px 且深色 / 纯黑）
 *   3 侧栏与换页要有动效：同组滑动、跨组淡入淡出
 *   4 流式文字水墨渐显 + 数字等宽
 *   6 动效分性格：拖拽无过渡、反馈带回弹
 * 用法：node scripts/loop/ux-style.mjs
 */
import { readFileSync, readdirSync, writeFileSync, mkdirSync } from 'node:fs'
import { join } from 'node:path'

const SRC = join(process.cwd(), 'src')
const css = readdirSync(SRC).filter(f => f.endsWith('.css'))
const text = css.map(f => ({ file: f, body: readFileSync(join(SRC, f), 'utf8') }))
const all = text.map(t => t.body).join('\n')

// 收集 :root 变量，便于把 var(--x) 还原成真实颜色
const vars = {}
for (const m of all.matchAll(/(--[\w-]+)\s*:\s*([^;}]+)/g)) vars[m[1]] = m[2].trim()
const resolve = value => {
  let out = value, guard = 0
  while (/var\(/.test(out) && guard++ < 6) out = out.replace(/var\(\s*(--[\w-]+)\s*(?:,[^)]*)?\)/g, (_, name) => vars[name] ?? 'unknown')
  return out.trim()
}
function luminance(color) {
  const c = color.trim().toLowerCase()
  if (c === 'black') return 0
  const hex = /^#([0-9a-f]{3,8})$/.exec(c)
  if (hex) {
    let h = hex[1]
    if (h.length === 3 || h.length === 4) h = h.split('').map(x => x + x).join('')
    const r = parseInt(h.slice(0, 2), 16), g = parseInt(h.slice(2, 4), 16), b = parseInt(h.slice(4, 6), 16)
    return (0.2126 * r + 0.7152 * g + 0.0722 * b) / 255
  }
  const rgb = /rgba?\(\s*([\d.]+)[\s,]+([\d.]+)[\s,]+([\d.]+)/.exec(c)
  if (rgb) return (0.2126 * +rgb[1] + 0.7152 * +rgb[2] + 0.0722 * +rgb[3]) / 255
  return null
}

const findings = []
for (const { file, body } of text) {
  const lines = body.split(/\r?\n/)
  lines.forEach((line, i) => {
    for (const m of line.matchAll(/border(?:-(?:top|right|bottom|left|block|inline))?\s*:\s*([^;}]+)/g)) {
      const raw = m[1]
      const width = /([\d.]+)px/.exec(raw)
      if (!width || parseFloat(width[1]) < 2) continue
      const colorToken = raw.replace(/[\d.]+px/, '').replace(/\b(solid|dashed|dotted|double|none|hidden)\b/g, '').trim()
      const color = resolve(colorToken)
      const lum = luminance(color)
      if (lum !== null && lum < 0.4) findings.push({ file, line: i + 1, rule: '粗黑边框', detail: `${raw.trim()} → ${color}` })
    }
    if (/border[^:]*:\s*[^;}]*(#000\b|#000000\b|\bblack\b)/i.test(line)) findings.push({ file, line: i + 1, rule: '纯黑边框', detail: line.trim().slice(0, 120) })
  })
}

const need = [
  { rule: '换页动效缺失', ok: /\.page-content\.anim-fade/.test(all) && /\.page-content\.anim-slide/.test(all), detail: '需要 anim-fade / anim-slide 两套换页动效' },
  { rule: '侧栏动效缺失', ok: /\.sidebar\s*\{[^}]*transition/.test(all) && /\.nav-item\s*\{[^}]*transition/.test(all), detail: '侧栏与导航项需要过渡' },
  { rule: '流式文字无渐显', ok: /@keyframes\s+ux-ink-in/.test(all) && /filter:\s*blur/.test(all), detail: '需要 blur→清晰的水墨渐显' },
  { rule: '数字未等宽', ok: /font-variant-numeric:\s*tabular-nums/.test(all), detail: '计时与计数需要 tabular-nums' },
  { rule: '拖拽仍有过渡', ok: /\.is-dragging[^{]*\{[^}]*transition:\s*none/.test(all), detail: '拖拽态必须 transition: none' },
  { rule: '反馈缺回弹', ok: /cubic-bezier\(\s*\.34\s*,\s*1\.56/.test(all), detail: '点赞/收藏反馈需要 overshoot 曲线' },
]
for (const n of need) if (!n.ok) findings.push({ file: 'src/*.css', line: 0, rule: n.rule, detail: n.detail })

mkdirSync(join(process.cwd(), 'output', 'ux-patrol'), { recursive: true })
writeFileSync(join(process.cwd(), 'output', 'ux-patrol', 'style-findings.json'), JSON.stringify(findings, null, 2))
console.log(`视觉红线违规 ${findings.length} 条`)
for (const f of findings) console.log(`${f.file}:${f.line} [${f.rule}] ${f.detail}`)
process.exitCode = findings.length ? 1 : 0