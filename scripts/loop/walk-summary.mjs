import { readFileSync } from 'node:fs'
const data = JSON.parse(readFileSync('output/audit/walk-390.json', 'utf8'))
let page = ''
for (const r of data.results) {
  if (r.page !== page) { page = r.page; console.log(`\n### ${page}`) }
  const err = r.errors.length ? ` ERR[${r.errors.slice(-1)[0].slice(0, 90)}]` : ''
  const dlg = r.dialogs.length ? ` DLG[${r.dialogs.map(d => d.message).join('|').slice(0, 60)}]` : ''
  const ch = r.choosers.length ? ' FILE' : ''
  console.log(`${String(r.index).padStart(2)} ${(r.changed ? '●' : '○')} ${r.label.padEnd(26).slice(0, 26)} → ${(r.afterModals[0] || r.afterSnippet).slice(0, 70)}${err}${dlg}${ch}`)
}
