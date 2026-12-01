// UX 巡检（文案）：按规则扫描全部面向用户的文字。
//   1 正文里不许出现手把手操作指令（按钮文案 / aria-label / placeholder 除外，动作本就该放在按钮上）
//   2 空状态只说状态，短一句人话；不许写成功能推销/收益广告
//   3 提示与报错不许是机器/系统视角、说明书口吻、长路径教程
// 用法：node scripts/loop/ux-patrol.mjs [--json]
import { readFileSync, readdirSync, writeFileSync, mkdirSync } from 'node:fs'
import { join } from 'node:path'

const SRC = join(process.cwd(), 'src')
const files = readdirSync(SRC).filter(f => f.endsWith('.tsx'))

const IMPERATIVE = /(点击|点按|轻点|单击|双击|右击|右键|请选择|请先|请点|请打开|请前往|请进入|前往|步骤|第一步|第二步|依次|按住|勾选|填入|选一种|选择一门|→)/
const MACHINE = /(尚未接入|尚未开发|尚未上线|未实现|未接入|服务不可用|接口|字段|参数|进程|端口|连接器|sidecar|schema|数据库|localStorage|IndexedDB|undefined|NaN|错误码|请检查|校验失败|非\s*AI\s*生成|演示版|演示用|当前版本|孤儿|pid|实例)/
const MESSAGE_CALL = /\b(?:setError|setMessage|setConnectorError|setHint|setToast|showToast|alert)\(\s*(['"`])((?:\\.|(?!\1)[^\\])*)\1/g
// 营销腔：把界面写成广告。空状态、副标题、提示都不许出现。
const MARKETING = /(考前只|一次找齐|收在一处|随时能恢复|随时能找回|随时能翻回来|读到哪都记得|反复读也不乱|不用满库找|只看这一份|只翻这一份|只刷这一份|一眼找回|一眼找|省去|随时接着读|一句不丢|不会漏掉|自动成文|就能找到原话|回头找一句话很快|集中攻一遍|轻松|高效|一键|助你|让你的|尽在|无缝|赋能|沉浸式)/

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

// 空状态：className 含 empty 的元素，只要求一句状态；出现第二句就必须是事实，不能是广告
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
    // 每个可见字符串单独成组：三元里的多个分支各算一句，不能拼起来算长度
    const groups = []
    const pushSeg = seg => {
      const t = seg.trim()
      if (!/[\u4e00-\u9fa5]/.test(t)) return
      if (t.includes('{')) {
        const us = unitsOf(t).filter(u => u.role !== 'button').map(u => u.text).filter(Boolean)
        if (us.length) groups.push(...us)
        else if (/\{[^}]*\}/.test(t)) groups.push('（动态文案）')
      } else groups.push(t)
    }
    let p = 0
    while (p < inner.length) {
      const lt = inner.indexOf('<', p)
      if (lt === -1) { pushSeg(inner.slice(p)); break }
      if (lt > p) pushSeg(inner.slice(p, lt))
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
      const parts = unitsOf(body).filter(u => u.role !== 'button').map(u => u.text).filter(Boolean)
      if (nm !== 'button') {
        if (parts.length) groups.push(...parts)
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
    if (u.role !== 'button' && MARKETING.test(u.text)) hits.push('营销腔文案')
    if (hits.length) findings.push({ file, line: u.line, rule: hits.join('/'), text: u.text })
  }
  for (const m of stripped.matchAll(MESSAGE_CALL)) {
    const text = m[2]
    if (!/[\u4e00-\u9fa5]/.test(text)) continue
    const hits = []
    if (IMPERATIVE.test(text)) hits.push('报错含操作指令')
    if (MACHINE.test(text)) hits.push('机器视角文案')
    if (MARKETING.test(text)) hits.push('营销腔文案')
    if (hits.length) findings.push({ file, line: stripped.slice(0, m.index).split('\n').length, rule: hits.join('/'), text })
  }
  for (const b of emptyBlocks(stripped)) {
    const meaningful = b.texts.filter(t => t.length > 1)
    if (!meaningful.length) {
      findings.push({ file, line: b.line, rule: '空状态没有说明状态', text: '(空)' })
      continue
    }
    for (const t of meaningful) {
      if (t === '（动态文案）') continue
      if (MARKETING.test(t)) findings.push({ file, line: b.line, rule: '空状态写成营销文案', text: t })
      else if (t.length > 16) findings.push({ file, line: b.line, rule: '空状态文案过长（≤16字）', text: t })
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