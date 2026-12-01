// UX 巡检（文案）：按规则扫描全部面向用户的文字。
//   1 正文里不许出现手把手操作指令（按钮文案 / aria-label / placeholder 除外，动作本就该放在按钮上）
//   2 空状态必须两行：第一行状态，第二行用户收益
//   3 提示与报错不许是机器/系统视角、说明书口吻、长路径教程
// 用法：node scripts/loop/ux-patrol.mjs [--json]
import { readFileSync, readdirSync, writeFileSync, mkdirSync } from 'node:fs'
import { join } from 'node:path'

const SRC = join(process.cwd(), 'src')
const files = readdirSync(SRC).filter(f => f.endsWith('.tsx'))

const IMPERATIVE = /(点击|点按|轻点|单击|双击|右击|右键|请选择|请先|请点|请打开|请前往|请进入|前往|步骤|第一步|第二步|依次|按住|勾选|填入|选一种|选择一门|→)/
const MACHINE = /(尚未接入|尚未开发|尚未上线|未实现|未接入|服务不可用|接口|字段|参数|进程|端口|连接器|sidecar|schema|数据库|localStorage|IndexedDB|undefined|NaN|错误码|请检查|校验失败|非\s*AI\s*生成|演示版|演示用|当前版本|孤儿|pid|实例)/
const MESSAGE_CALL = /\b(?:setError|setMessage|setConnectorError|setHint|setToast|showToast|alert)\(\s*(['"`])((?:\\.|(?!\1)[^\\])*)\1/g

// 逐字符走一遍 JSX，拿到每段可见文字及其角色（button / attr / body）
function unitsOf(source) {
  const units = []
  const stack = []
  let i = 0
  const lineAt = idx => source.slice(0, idx).split('\n').length
  const readTag = start => {
    let j = start + 1, depth = 0, quote = ''
    while (j < source.length) {
      const c = source[j]
      if (quote) { if (c === quote) quote = '' }
      else if (c === '"' || c === "'" || c === '`') quote = c
      else if (c === '{') depth++
      else if (c === '}') depth--
      else if (c === '>' && depth === 0) return j
      j++
    }
    return source.length
  }
  while (i < source.length) {
    if (source[i] === '<' && /[A-Za-z/]/.test(source[i + 1] ?? '')) {
      const end = readTag(i)
      const tag = source.slice(i, end + 1)
      const name = /^<\/?\s*([A-Za-z][\w.]*)/.exec(tag)?.[1] ?? ''
      const closing = tag.startsWith('</')
      const selfClose = /\/>$/.test(tag) || /^(input|img|br|hr|meta|link)$/i.test(name)
      if (closing) { for (let k = stack.length - 1; k >= 0; k--) if (stack[k] === name) { stack.length = k; break } }
      else if (!selfClose) stack.push(name)
      for (const m of tag.matchAll(/(aria-label|title|placeholder|alt)\s*=\s*(?:'([^']*)'|"([^"]*)")/g)) {
        const text = (m[2] ?? m[3] ?? '').trim()
        if (/[\u4e00-\u9fa5]/.test(text)) units.push({ text, role: 'attr', line: lineAt(i) })
      }
      i = end + 1
      continue
    }
    if (source[i] === '{') {
      let j = i + 1, depth = 1, quote = ''
      while (j < source.length && depth > 0) {
        const c = source[j]
        if (quote) { if (c === '\\') { j += 2; continue } if (c === quote) quote = '' }
        else if (c === '"' || c === "'" || c === '`') quote = c
        else if (c === '{') depth++
        else if (c === '}') depth--
        j++
      }
      const expr = source.slice(i, j)
      const role = stack.includes('button') || stack.includes('option') ? 'button' : 'body'
      for (const m of expr.matchAll(/(['"`])((?:\\.|(?!\1)[^\\])*)\1/g)) {
        const text = m[2].trim()
        if (/[\u4e00-\u9fa5]/.test(text) && !/^(className|class)/.test(text)) units.push({ text, role, line: lineAt(i), empty: stack.empty ?? false })
      }
      i = j
      continue
    }
    const next = source.indexOf('<', i)
    const stop = next === -1 ? source.length : next
    if (stop === i) { i++; continue }
    const text = source.slice(i, stop).replace(/\{[\s\S]*$/, '').trim()
    if (/[\u4e00-\u9fa5]/.test(text)) units.push({ text, role: stack.includes('button') ? 'button' : 'body', line: lineAt(i) })
    i = stop
  }
  return units
}

// 空状态：className 含 empty 的元素，内部要有「状态 + 收益」两段文字
function emptyBlocks(source) {
  const blocks = []
  const re = /className=(?:"([^"]*empty[^"]*)"|\{`([^`]*empty[^`]*)`\})/g
  let m
  while ((m = re.exec(source))) {
    const cls = m[1] ?? m[2] ?? ''
    if (!cls.split(/\s+/).some(t => /(^|-)empty$/.test(t) || t === 'empty-state')) continue
    const tagStart = source.lastIndexOf('<', m.index)
    let j = m.index, depth = 0, quote = ''
    while (j < source.length) {
      const c = source[j]
      if (quote) { if (c === quote) quote = '' }
      else if (c === '"' || c === "'" || c === '`') quote = c
      else if (c === '{') depth++
      else if (c === '}') depth--
      else if (c === '>' && depth === 0) break
      j++
    }
    const name = /^<\s*([A-Za-z][\w.]*)/.exec(source.slice(tagStart))?.[1] ?? 'div'
    let k = j + 1, level = 1
    const open = new RegExp(`<${name}[\\s>]`, 'g'), close = new RegExp(`</${name}>`, 'g')
    while (k < source.length && level > 0) {
      open.lastIndex = k; close.lastIndex = k
      const o = open.exec(source), c = close.exec(source)
      if (!c) break
      if (o && o.index < c.index) { level++; k = o.index + 1 } else { level--; k = c.index + 1 }
    }
    const inner = source.slice(j + 1, k).replace(/<>/g, '').replace(/<\/>/g, '')
    // 按「顶层子元素」分组：第一组是状态，第二组必须是收益
    const groups = []
    let p = 0
    while (p < inner.length) {
      const lt = inner.indexOf('<', p)
      if (lt === -1) { const t = inner.slice(p).trim(); if (/[\u4e00-\u9fa5]/.test(t)) groups.push(t); break }
      if (lt > p) { const t = inner.slice(p, lt).trim(); if (/[\u4e00-\u9fa5]/.test(t)) groups.push(t) }
      let q = lt + 1, d = 0, qt = ''
      while (q < inner.length) {
        const c = inner[q]
        if (qt) { if (c === qt) qt = '' }
        else if (c === '"' || c === "'" || c === '`') qt = c
        else if (c === '{') d++
        else if (c === '}') d--
        else if (c === '>' && d === 0) break
        q++
      }
      const tag = inner.slice(lt, q + 1)
      const nm = /^<\s*([A-Za-z][\w.]*)/.exec(tag)?.[1] ?? ''
      if (tag.startsWith('</') || /\/>$/.test(tag) || /^(input|img|br|hr)$/i.test(nm)) { p = q + 1; continue }
      let r = q + 1, lv = 1, bodyEnd = inner.length
      const op = new RegExp(`<${nm}[\\s>]`, 'g'), cl = new RegExp(`</${nm}>`, 'g')
      while (r < inner.length && lv > 0) {
        op.lastIndex = r; cl.lastIndex = r
        const o = op.exec(inner), c = cl.exec(inner)
        if (!c) break
        if (o && o.index < c.index) { lv++; r = o.index + 1 } else { lv--; if (lv === 0) bodyEnd = c.index; r = c.index + 1 }
      }
      const body = inner.slice(q + 1, bodyEnd)
      const txt = unitsOf(body).filter(u => u.role !== 'button').map(u => u.text).join(' ').trim()
      if (nm !== 'button') {
        if (/[\u4e00-\u9fa5]/.test(txt)) groups.push(txt)
        else if (!body.includes('<') && /\{[^}]*\}/.test(body)) groups.push('（动态文案）')
      }
      p = r
    }
    blocks.push({ line: source.slice(0, tagStart).split('\n').length, texts: groups })
    if (process.env.UX_DEBUG) console.error('BLOCK', source.slice(0, tagStart).split('\n').length, JSON.stringify(groups), JSON.stringify(inner.slice(0, 120)))
  }
  return blocks
}

const findings = []
for (const file of files) {
  const source = readFileSync(join(SRC, file), 'utf8')
  const stripped = source.replace(/^[ \t]*\/\/.*$/gm, '').replace(/\/\*[\s\S]*?\*\//g, m => m.replace(/[^\n]/g, ' '))
  for (const u of unitsOf(stripped)) {
    const hits = []
    if (u.role !== 'button' && u.role !== 'attr' && IMPERATIVE.test(u.text)) hits.push('正文含操作指令')
    if (u.role === 'attr' && IMPERATIVE.test(u.text)) hits.push('提示含操作指令')
    if (MACHINE.test(u.text)) hits.push('机器视角文案')
    if (hits.length) findings.push({ file, line: u.line, rule: hits.join('/'), text: u.text })
  }
  for (const m of stripped.matchAll(MESSAGE_CALL)) {
    const text = m[2]
    if (!/[\u4e00-\u9fa5]/.test(text)) continue
    const hits = []
    if (IMPERATIVE.test(text)) hits.push('报错含操作指令')
    if (MACHINE.test(text)) hits.push('机器视角文案')
    if (hits.length) findings.push({ file, line: stripped.slice(0, m.index).split('\n').length, rule: hits.join('/'), text })
  }
  for (const b of emptyBlocks(stripped)) {
    const meaningful = b.texts.filter(t => t.length > 1)
    const ok = meaningful.length >= 2 && (meaningful[1] === '（动态文案）' || meaningful[1].length >= 8)
    if (!ok) {
      findings.push({ file, line: b.line, rule: '空状态缺少收益说明', text: meaningful.join(' | ') || '(空)' })
    }
  }
}

mkdirSync(join(process.cwd(), 'output', 'ux-patrol'), { recursive: true })
writeFileSync(join(process.cwd(), 'output', 'ux-patrol', 'text-findings.json'), JSON.stringify(findings, null, 2))
if (process.argv.includes('--json')) console.log(JSON.stringify({ total: findings.length, findings }, null, 2))
else {
  console.log(`文案违规 ${findings.length} 条`)
  for (const f of findings) console.log(`${f.file}:${f.line} [${f.rule}] ${f.text}`)
}
process.exitCode = findings.length ? 1 : 0