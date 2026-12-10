import { EXAM_PAPER } from './examPaper'

export type PaperType = 'choice' | 'judge' | 'blank' | 'term' | 'short' | 'essay'
export type PaperDocKind = 'original' | 'answer' | 'drill'

export type PaperQuestion = {
  no: number
  type: PaperType
  stem: string
  options: string[]
  answer: string
  analysis: string
}

export type PaperSection = {
  title: string
  type: PaperType
  label: string
  points: number
  questions: PaperQuestion[]
}

export const PAPER_META = EXAM_PAPER.meta
export const PAPER_SECTIONS: PaperSection[] = EXAM_PAPER.sections.map(section => ({
  title: section.title,
  type: section.type as PaperType,
  label: section.label,
  points: section.points,
  questions: section.questions.map(question => ({
    no: question.no,
    type: question.type as PaperType,
    stem: question.stem,
    options: [...question.options],
    answer: question.answer,
    analysis: question.analysis,
  })),
}))

export const ALL_PAPER_QUESTIONS = PAPER_SECTIONS.flatMap(section =>
  section.questions.map(question => ({ ...question, sectionLabel: section.label })))

export type PaperDoc = {
  id: string
  title: string
  subtitle: string
  course: string
  subject: '专业课' | '公共课'
  kind: PaperDocKind
  format: 'word' | 'pdf'
  formatLabel: string
  sizeLabel: string
  questionCount: number
  sectionTypes?: PaperType[]
  coverImage?: string
  coverChar: string
  accent: string
  copyright: boolean
  netdiskUrl: string
  netdiskDemo?: boolean
  tags: string[]
  updatedAt: string
  description: string
}

const DEMO_NETDISK = '/test-papers/netdisk.html'

export const PAPER_DOCS: PaperDoc[] = [
  {
    id: 'water-a-word',
    title: '水域生态学 A卷',
    subtitle: '2026－2027－01 结课考试原卷',
    course: '水域生态学',
    subject: '专业课',
    kind: 'original',
    format: 'word',
    formatLabel: 'Word',
    sizeLabel: '130 KB',
    questionCount: 47,
    coverChar: '水',
    accent: '#2563eb',
    copyright: true,
    netdiskUrl: `${DEMO_NETDISK}?file=${encodeURIComponent('华农水域生态学A卷2026－2027－01.docx')}`,
    netdiskDemo: true,
    tags: ['真题', '期末', 'A卷', '2026'],
    updatedAt: '2026-12-04',
    description: '华中农业大学《水域生态学》结课考试 A 卷，含单选、判断、填空、名词解释、简答和论述六种题型。',
  },
  {
    id: 'water-a-answer',
    title: '水域生态学 A卷答案',
    subtitle: '官方参考答案与逐题解析',
    course: '水域生态学',
    subject: '专业课',
    kind: 'answer',
    format: 'pdf',
    formatLabel: 'PDF',
    sizeLabel: '5 页 · 1.1 MB',
    questionCount: 47,
    coverImage: '/test-papers/water-answer-p1.jpg',
    coverChar: '答',
    accent: '#0f766e',
    copyright: true,
    netdiskUrl: `${DEMO_NETDISK}?file=${encodeURIComponent('华农水域生态学结课试卷答案2026－2027－01.pdf')}`,
    netdiskDemo: true,
    tags: ['答案', '解析', '真题', '2026'],
    updatedAt: '2026-12-04',
    description: 'A 卷官方参考答案 PDF，包含每题答案、解析和论述题答题要点。',
  },
  {
    id: 'water-drill-choice',
    title: '单选 10 题',
    subtitle: 'A卷 · 客观题专项',
    course: '水域生态学',
    subject: '专业课',
    kind: 'drill',
    format: 'word',
    formatLabel: '题库',
    sizeLabel: '10 题',
    questionCount: 10,
    sectionTypes: ['choice'],
    coverChar: '选',
    accent: '#7c3aed',
    copyright: false,
    netdiskUrl: '',
    tags: ['单选', '客观题', '专项'],
    updatedAt: '2026-12-04',
    description: '从 A 卷拆出的单选题，适合考前快速过一遍。',
  },
  {
    id: 'water-drill-judge',
    title: '判断 10 题',
    subtitle: 'A卷 · 客观题专项',
    course: '水域生态学',
    subject: '专业课',
    kind: 'drill',
    format: 'pdf',
    formatLabel: '题库',
    sizeLabel: '10 题',
    questionCount: 10,
    sectionTypes: ['judge'],
    coverChar: '判',
    accent: '#b45309',
    copyright: false,
    netdiskUrl: '',
    tags: ['判断', '客观题', '专项'],
    updatedAt: '2026-12-04',
    description: '从 A 卷拆出的判断题，重点辨析常见易错概念。',
  },
  {
    id: 'water-drill-blank',
    title: '填空 10 题',
    subtitle: 'A卷 · 记忆型专项',
    course: '水域生态学',
    subject: '专业课',
    kind: 'drill',
    format: 'word',
    formatLabel: '题库',
    sizeLabel: '10 题',
    questionCount: 10,
    sectionTypes: ['blank'],
    coverChar: '填',
    accent: '#be123c',
    copyright: false,
    netdiskUrl: '',
    tags: ['填空', '背诵', '专项'],
    updatedAt: '2026-12-04',
    description: '从 A 卷拆出的填空题，适合用来自测关键词记忆。',
  },
  {
    id: 'water-drill-term',
    title: '名词解释 10 题',
    subtitle: 'A卷 · 主观题专项',
    course: '水域生态学',
    subject: '专业课',
    kind: 'drill',
    format: 'pdf',
    formatLabel: '题库',
    sizeLabel: '10 题',
    questionCount: 10,
    sectionTypes: ['term'],
    coverChar: '名',
    accent: '#0369a1',
    copyright: false,
    netdiskUrl: '',
    tags: ['名词解释', '主观题', '专项'],
    updatedAt: '2026-12-04',
    description: 'A 卷名词解释题及参考答案，练手写定义。',
  },
  {
    id: 'water-drill-essay',
    title: '简答 + 论述 7 题',
    subtitle: 'A卷 · 大题专项',
    course: '水域生态学',
    subject: '专业课',
    kind: 'drill',
    format: 'pdf',
    formatLabel: '题库',
    sizeLabel: '7 题',
    questionCount: 7,
    sectionTypes: ['short', 'essay'],
    coverChar: '答',
    accent: '#15803d',
    copyright: false,
    netdiskUrl: '',
    tags: ['简答', '论述', '主观题'],
    updatedAt: '2026-12-04',
    description: '从 A 卷拆出的简答题、论述题和答题要点。',
  },
]

export function docQuestions(doc: PaperDoc): PaperQuestion[] {
  if (!doc.sectionTypes?.length) return ALL_PAPER_QUESTIONS
  return ALL_PAPER_QUESTIONS.filter(question => doc.sectionTypes!.includes(question.type))
}

const STRIP = /[\s，。、；：？！“”‘’（）()《》〈〉【】\[\]·,.;:'"!?/\\|+_-]/g

function normalize(value: string): string {
  return value.toLowerCase().replace(STRIP, '')
}

/** 0 = 不命中；1 = 完整子串；0.75 = 逐字顺序命中；0.4 = 覆盖一半以上字符 */
export function fuzzyScore(query: string, text: string): number {
  const q = normalize(query)
  if (!q) return 1
  const t = normalize(text)
  if (!t) return 0
  if (t.includes(q)) return 1
  // 中文按二元字组做模糊：允许词序不同、少量字错，但不能把散落在全文里的单字拼成命中
  if (q.length < 2) return 0
  const grams: string[] = []
  for (let index = 0; index < q.length - 1; index += 1) grams.push(q.slice(index, index + 2))
  const hit = grams.filter(gram => t.includes(gram)).length
  if (hit === grams.length) return 0.75
  return hit / grams.length >= 0.6 ? 0.4 : 0
}

export function splitQuery(query: string): string[] {
  return query.trim().split(/\s+/).filter(Boolean)
}

export function scoreText(query: string, text: string): number {
  const terms = splitQuery(query)
  if (!terms.length) return 1
  const scores = terms.map(term => fuzzyScore(term, text))
  if (scores.some(score => score === 0)) return 0
  return scores.reduce((sum, score) => sum + score, 0) / scores.length
}

export function questionText(question: PaperQuestion): string {
  return [question.stem, ...question.options, question.answer, question.analysis].join(' ')
}

export const TYPE_LABELS: Record<PaperType, string> = {
  choice: '单选',
  judge: '判断',
  blank: '填空',
  term: '名词解释',
  short: '简答',
  essay: '论述',
}
