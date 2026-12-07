import { describe, expect, it } from 'vitest'
import { PICKER_EXTENSIONS, extensionOf, isImageFile, isTextFile, looksBinary, resolveMime, sniffImageMime } from './filetypes'

const PNG = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0])
const JPEG = Uint8Array.from([0xff, 0xd8, 0xff, 0xe0, 0, 0, 0, 0])
const GIF = Uint8Array.from([0x47, 0x49, 0x46, 0x38, 0x39, 0x61, 0, 0])

describe('extensionOf', () => {
  it('取最后一个点之后并转小写', () => {
    expect(extensionOf('课件.PDF')).toBe('pdf')
    expect(extensionOf('a.b.xlsx')).toBe('xlsx')
    expect(extensionOf('noext')).toBe('')
    expect(extensionOf('.env')).toBe('')
    expect(extensionOf('trailing.')).toBe('')
  })
})

describe('sniffImageMime', () => {
  it('只认文件头，不猜内容', () => {
    expect(sniffImageMime(PNG)).toBe('image/png')
    expect(sniffImageMime(JPEG)).toBe('image/jpeg')
    expect(sniffImageMime(GIF)).toBe('image/gif')
    expect(sniffImageMime(Uint8Array.from([1, 2, 3, 4, 5, 6, 7, 8]))).toBeNull()
    expect(sniffImageMime(new Uint8Array(0))).toBeNull()
  })
})

describe('resolveMime', () => {
  it('扩展名优先（安卓相册常把照片报成 octet-stream）', () => {
    expect(resolveMime('照片.png', 'application/octet-stream')).toBe('image/png')
    expect(resolveMime('笔记.csv', null)).toBe('text/csv')
  })

  it('没有扩展名时按文件头嗅探', () => {
    expect(resolveMime('IMG_0001', 'application/octet-stream', PNG)).toBe('image/png')
  })

  it('扩展名和文件头都不认识时才信系统声明，octet-stream 不算', () => {
    expect(resolveMime('x.unknown', 'application/x-foo')).toBe('application/x-foo')
    expect(resolveMime('x.unknown', 'application/octet-stream')).toBe('application/octet-stream')
  })
})

describe('isImageFile / isTextFile', () => {
  it('照片按扩展名或 image/* 声明都算图片', () => {
    expect(isImageFile('a.webp')).toBe(true)
    expect(isImageFile('noext', 'image/jpeg')).toBe(true)
    expect(isImageFile('a.docx')).toBe(false)
  })

  it('文本判定：有扩展名就只看扩展名，没有才看声明', () => {
    expect(isTextFile('a.md')).toBe(true)
    expect(isTextFile('a.docx', 'text/plain')).toBe(false)
    expect(isTextFile('noext', 'text/plain')).toBe(true)
    expect(isTextFile('noext', 'application/octet-stream')).toBe(false)
  })
})

describe('looksBinary', () => {
  it('含 NUL 或大量控制字符就是二进制', () => {
    expect(looksBinary(Uint8Array.from([65, 0, 66]))).toBe(true)
    expect(looksBinary(new TextEncoder().encode('第一行\n第二行\n'))).toBe(false)
  })
})

describe('PICKER_EXTENSIONS', () => {
  it('阅读器能读的格式都要能从系统选择器选进来', () => {
    for (const extension of ['pdf', 'pptx', 'docx', 'xlsx', 'csv', 'json', 'yaml', 'yml', 'log', 'epub', 'webp', 'gif', 'bmp', 'heic', 'html']) {
      expect(PICKER_EXTENSIONS, extension).toContain(extension)
    }
  })

  it('老二进制 Office / WPS / 电子书 / 压缩包也要能选进来，进来后走外部打开', () => {
    for (const extension of ['doc', 'ppt', 'xls', 'wps', 'et', 'dps', 'rtf', 'odt', 'pages', 'key', 'mobi', 'azw3', 'caj', 'ofd', 'zip', 'rar', '7z']) {
      expect(PICKER_EXTENSIONS, extension).toContain(extension)
    }
  })
})
