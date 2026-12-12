import { describe, expect, it } from 'vitest'
import { countLocalDocs, filterLocalDocs, sortLocalDocs, type LocalDocFile } from './localDocs'

const file = (name: string, ext: string, mtime: number): LocalDocFile => ({ name, ext, path: `/sdcard/Download/${name}`, size: 1, mtime })

const mixed: LocalDocFile[] = [
  file('a.db', 'db', 50),
  file('笔记.txt', 'txt', 40),
  file('实验报告.docx', 'docx', 30),
  file('课表.pdf', 'pdf', 20),
  file('成绩.xlsx', 'xlsx', 60),
  file('旧课件.pdf', 'pdf', 10),
]

describe('手机里的文档排序与筛选', () => {
  it('主流格式排前面：PDF → Word → 表格 → txt → 其余', () => {
    const order = sortLocalDocs(mixed).map(item => item.name)
    expect(order).toEqual(['课表.pdf', '旧课件.pdf', '实验报告.docx', '成绩.xlsx', '笔记.txt', 'a.db'])
  })

  it('同一档按修改时间倒序，保证第一个不会是小众格式', () => {
    const first = sortLocalDocs(mixed)[0]
    expect(first.ext).toBe('pdf')
    expect(first.name).toBe('课表.pdf')
  })

  it('按格式筛选只留该格式，其他 tab 不漏主流文件', () => {
    expect(filterLocalDocs(mixed, 'pdf', '').map(item => item.name)).toEqual(['课表.pdf', '旧课件.pdf'])
    expect(filterLocalDocs(mixed, 'word', '').map(item => item.name)).toEqual(['实验报告.docx'])
    expect(filterLocalDocs(mixed, 'sheet', '').map(item => item.name)).toEqual(['成绩.xlsx'])
    expect(filterLocalDocs(mixed, 'other', '').map(item => item.name)).toEqual(['笔记.txt', 'a.db'])
    expect(filterLocalDocs(mixed, 'all', '')).toHaveLength(mixed.length)
  })

  it('搜索按文件名，不区分大小写，可叠加格式筛选', () => {
    expect(filterLocalDocs([...mixed, file('PDF-讲义.PDF', 'PDF', 70)], 'all', 'pdf').map(item => item.name)).toEqual(['PDF-讲义.PDF', '课表.pdf', '旧课件.pdf'])
    expect(filterLocalDocs(mixed, 'all', '报告')).toHaveLength(1)
  })

  it('计数与筛选结果一致，供 tab 角标用', () => {
    const counts = countLocalDocs(mixed)
    expect(counts).toEqual({ all: 6, pdf: 2, word: 1, sheet: 1, other: 2 });
    (['all', 'pdf', 'word', 'sheet', 'other'] as const).forEach(tab => {
      expect(filterLocalDocs(mixed, tab, '')).toHaveLength(counts[tab === 'all' ? 'all' : tab])
    })
  })
})
