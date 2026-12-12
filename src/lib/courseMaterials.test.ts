import { describe, expect, it } from 'vitest'
import { addMaterial, addMaterials, countByKind, inferMaterialKind, makeMaterial, materialsForSession, removeMaterial, removeMaterialFromSession, type CourseMaterial } from './courseMaterials'

const material = (kind: CourseMaterial['kind'], refId: string): CourseMaterial => ({
  id: `id-${refId}`, kind, source: kind === 'recording' ? 'recording' : 'document', refId, title: refId, addedAt: 1,
})

describe('课程资料夹', () => {
  it('文件名能分到课件/教材/真题/录音，不乱塞', () => {
    expect(inferMaterialKind('第3章 血液循环.pptx')).toBe('slide')
    expect(inferMaterialKind('水产动物生理学 电子教材.pdf')).toBe('book')
    expect(inferMaterialKind('2024-2025 期末真题及答案.pdf')).toBe('exam')
    expect(inferMaterialKind('第15周 课堂录音')).toBe('recording')
    expect(inferMaterialKind('随手拍.jpg')).toBe('other')
    expect(inferMaterialKind('随便什么标题', 'recording')).toBe('recording')
  })

  it('同一份资料重复加入只保留一条，换分类会覆盖', () => {
    const once = addMaterial([], material('slide', 'doc-1'))
    const twice = addMaterial(once, { ...material('exam', 'doc-1'), id: 'new-id' })
    expect(twice).toHaveLength(1)
    expect(twice[0].kind).toBe('exam')
    expect(twice[0].id).toBe('id-doc-1')
  })

  it('不同来源同 refId 不当成同一条（文档和录音可能撞 id）', () => {
    const list = addMaterial([material('slide', 'x')], { ...material('recording', 'x'), source: 'recording' })
    expect(list).toHaveLength(2)
  })

  it('一次多选加入多份，不会只留下最后一份', () => {
    const list = addMaterials([], [material('slide', 'a'), material('book', 'b'), material('exam', 'c')])
    expect(list.map(item => item.refId)).toEqual(['a', 'b', 'c'])
    expect(addMaterials(list, [material('exam', 'b')])).toHaveLength(3)
  })

  it('删除只删指定那条', () => {
    const list = [material('slide', 'a'), material('book', 'b')]
    expect(removeMaterial(list, 'id-a')).toEqual([list[1]])
  })

  it('分类计数给详情页分栏用', () => {
    const items = [material('slide', 'a'), material('slide', 'b'), material('exam', 'c'), material('recording', 'd')]
    expect(countByKind(items)).toEqual({ all: 4, slide: 2, book: 0, exam: 1, recording: 1, other: 0 })
  })

  it('makeMaterial 自动按标题推断分类', () => {
    const item = makeMaterial('document', 'doc-9', '历年真题（2023）.pdf')
    expect(item.kind).toBe('exam')
    expect(item.source).toBe('document')
  })

  it('同一份资料加进另一天的课，日期标签取并集，不把旧日期冲掉', () => {
    const monday = { ...material('slide', 'doc-1'), sessionDates: ['2026-09-07'] }
    const wednesday = { ...material('slide', 'doc-1'), sessionDates: ['2026-09-09'] }
    const list = addMaterial([monday], wednesday)
    expect(list).toHaveLength(1)
    expect(list[0].sessionDates).toEqual(['2026-09-07', '2026-09-09'])
  })

  it('分课列表只显示当天挂过的资料；从分课移除只摘标签，总课仍在', () => {
    const list = [
      { ...material('slide', 'a'), sessionDates: ['2026-09-09'] },
      { ...material('book', 'b'), sessionDates: [] },
      { ...material('exam', 'c'), sessionDates: ['2026-09-16'] },
    ]
    expect(materialsForSession(list, '2026-09-09').map(item => item.refId)).toEqual(['a'])
    const after = removeMaterialFromSession(list, 'id-a', '2026-09-09')
    expect(after).toHaveLength(3)
    expect(materialsForSession(after, '2026-09-09')).toEqual([])
  })
})
