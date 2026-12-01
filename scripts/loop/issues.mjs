#!/usr/bin/env node
/**
 * 问题台账 CRUD（Loop 的「增删改查」本体）。
 * 用法：
 *   node scripts/loop/issues.mjs list [--status open] [--area android-asr]
 *   node scripts/loop/issues.mjs show MOB-001
 *   node scripts/loop/issues.mjs add --title "..." --severity P1 --area mobile-ui [--evidence "..."]
 *   node scripts/loop/issues.mjs set MOB-001 --status fixed --note "改了 X"
 *   node scripts/loop/issues.mjs close MOB-001 --note "门禁 mobile-ui 通过"
 *   node scripts/loop/issues.mjs open MOB-001            # 复开（回归失败时用）
 *   node scripts/loop/issues.mjs stats
 * 所有写操作会落盘 scripts/loop/issues.json，并按 id 去重。
 */
import { readFileSync, writeFileSync, existsSync, mkdirSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const HERE = dirname(fileURLToPath(import.meta.url))
const STORE = resolve(HERE, 'issues.json')
const SEVERITIES = ['P0', 'P1', 'P2', 'P3']
const STATUSES = ['open', 'in-progress', 'fixed', 'verified', 'wontfix']

export function loadIssues() {
  if (!existsSync(STORE)) return { schema: 1, issues: [] }
  return JSON.parse(readFileSync(STORE, 'utf8'))
}

export function saveIssues(store) {
  if (!existsSync(dirname(STORE))) mkdirSync(dirname(STORE), { recursive: true })
  writeFileSync(STORE, `${JSON.stringify(store, null, 2)}\n`, 'utf8')
}

export function addIssue(store, issue) {
  const next = { status: 'open', severity: 'P2', evidence: [], notes: [], roundCreated: 0, ...issue }
  if (!next.id) throw new Error('issue 需要 id')
  if (!SEVERITIES.includes(next.severity)) throw new Error(`severity 必须是 ${SEVERITIES.join('/')}`)
  if (store.issues.some(item => item.id === next.id)) throw new Error(`已存在 ${next.id}`)
  store.issues.push(next)
  saveIssues(store)
  return next
}

export function nextIssueId(store, prefix, area = '') {
  const stem = (prefix || area || 'GEN').toUpperCase().replace(/[^A-Z0-9]+/g, '-').slice(0, 6) || 'GEN'
  const matched = store.issues
    .map(item => new RegExp(`^${stem}-(\\d+)$`).exec(item.id))
    .filter(Boolean)
    .map(match => Number(match[1]))
  const max = matched.length ? Math.max(...matched) : 0
  return `${stem}-${String(max + 1).padStart(3, '0')}`
}

function parseArgs(argv) {
  const flags = {}
  const positional = []
  for (let i = 0; i < argv.length; i += 1) {
    const token = argv[i]
    if (!token.startsWith('--')) { positional.push(token); continue }
    const key = token.slice(2)
    const value = argv[i + 1] && !argv[i + 1].startsWith('--') ? argv[++i] : true
    if (key === 'evidence' || key === 'note') {
      flags[key] = flags[key] ? [].concat(flags[key], value) : value
    } else flags[key] = value
  }
  return { flags, positional }
}

function statusRank(status) {
  return { open: 0, 'in-progress': 1, fixed: 2, verified: 3, wontfix: 4 }[status] ?? 9
}

function printTable(issues) {
  if (!issues.length) { console.log('（空）'); return }
  const rows = issues.map(item => [item.id, item.severity, item.status, item.area || '-', item.title.slice(0, 46)])
  const widths = rows[0].map((_, index) => Math.max(...rows.map(row => String(row[index]).length)))
  for (const row of rows) console.log(row.map((cell, index) => String(cell).padEnd(widths[index])).join('  '))
}

function main() {
  const { flags, positional } = parseArgs(process.argv.slice(2))
  const store = loadIssues()
  const action = positional[0] || 'list'

  if (action === 'list') {
    let issues = [...store.issues]
    if (flags.status) issues = issues.filter(item => item.status === flags.status)
    if (flags.area) issues = issues.filter(item => item.area === flags.area)
    if (flags.severity) issues = issues.filter(item => item.severity === flags.severity)
    issues.sort((a, b) => (a.severity + String(a.id)).localeCompare(b.severity + String(b.id)))
    printTable(issues)
    console.log(`\n合计 ${issues.length} 条 / 台账共 ${store.issues.length} 条`)
    return
  }

  if (action === 'show') {
    const id = positional[1]
    const issue = store.issues.find(item => item.id === id)
    if (!issue) throw new Error(`找不到 ${id}`)
    console.log(JSON.stringify(issue, null, 2))
    return
  }

  if (action === 'add') {
    if (!flags.title) throw new Error('add 需要 --title')
    const id = flags.id || nextIssueId(store, flags.severity ? 'GEN' : 'GEN', flags.area)
    const issue = addIssue(store, {
      id, title: flags.title, severity: flags.severity || 'P2', area: flags.area || '',
      evidence: flags.evidence ? [].concat(flags.evidence) : [],
      notes: flags.note ? [].concat(flags.note) : [],
      roundCreated: Number(flags.round || 0),
    })
    console.log(`已新增 ${issue.id}  ${issue.severity}  ${issue.title}`)
    return
  }

  if (action === 'set' || action === 'close' || action === 'open') {
    const id = positional[1]
    const issue = store.issues.find(item => item.id === id)
    if (!issue) throw new Error(`找不到 ${id}`)
    if (action === 'close') issue.status = flags.status || 'verified'
    else if (action === 'open') issue.status = 'open'
    else if (flags.status) issue.status = flags.status
    if (issue.status && !STATUSES.includes(issue.status)) throw new Error(`status 必须是 ${STATUSES.join('/')}`)
    if (flags.severity) {
      if (!SEVERITIES.includes(flags.severity)) throw new Error(`severity 必须是 ${SEVERITIES.join('/')}`)
      issue.severity = flags.severity
    }
    if (flags.title) issue.title = flags.title
    if (flags.area) issue.area = flags.area
    if (flags.evidence) issue.evidence = [...(issue.evidence || []), ...[].concat(flags.evidence)]
    if (flags.note) issue.notes = [...(issue.notes || []), ...[].concat(flags.note)].map(String)
    if (flags.round) issue.roundUpdated = Number(flags.round)
    if (issue.status === 'verified' && !issue.roundClosed) issue.roundClosed = Number(flags.round || 0)
    saveIssues(store)
    console.log(`${issue.id} → ${issue.status}${issue.roundClosed ? `（R${issue.roundClosed} 关闭）` : ''}`)
    return
  }

  if (action === 'stats') {
    const byStatus = {}
    const bySeverity = {}
    for (const issue of store.issues) {
      byStatus[issue.status] = (byStatus[issue.status] || 0) + 1
      bySeverity[issue.severity] = (bySeverity[issue.severity] || 0) + 1
    }
    const open = store.issues.filter(item => statusRank(item.status) <= 1)
    console.log(JSON.stringify({ total: store.issues.length, byStatus, bySeverity, active: open.map(item => item.id) }, null, 2))
    return
  }

  throw new Error(`未知动作 ${action}`)
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try { main() } catch (error) { console.error(`✗ ${error.message}`); process.exit(1) }
}
