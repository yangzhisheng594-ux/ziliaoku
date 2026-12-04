import JSZip from 'jszip'

/**
 * 打开文件前的"体检"：不认扩展名，只认文件头。
 * 扩展名可以骗人（微信转发、改名、octet-stream），魔数不会。
 */
export type OfficeKind = 'docx' | 'pptx' | 'xlsx' | 'odt' | 'odp' | 'ods'

export type ProbeResult = {
  /** 真实容器类型 */
  kind: 'pdf' | 'zip' | 'ole' | 'rtf' | 'image' | 'audio' | 'video' | 'text' | 'empty' | 'unknown'
  /** zip 容器里进一步认出的 Office 类型 */
  office?: OfficeKind
  /** Office 加密后是 OLE 复合文档；扩展名还是 docx/pptx/xlsx 就说明加了密码 */
  encrypted: boolean
  /** 结构坏到读不出目录 */
  damaged: boolean
  /** 建议交给系统/第三方应用打开的原因（有值就说明内置渲染不可靠） */
  externalReason?: string
  bytes: number
}

/** Office 内置渲染的硬上限：超过这个体积，WebView 解压后内存会翻几倍，必崩 */
const OFFICE_INLINE_LIMIT = 25 * 1024 * 1024
/** PDF 走 pdfjs 流式加载，限制可以宽一些，但太大在手机上翻页会卡 */
const PDF_INLINE_LIMIT = 120 * 1024 * 1024

const startsWith = (bytes: Uint8Array, signature: number[], offset = 0) =>
  signature.every((value, index) => bytes[offset + index] === value)

/** 读文件头，判断真实类型；zip 里的 Office 子类型要再解一层目录 */
export async function probeFile(blob: Blob, extension: string): Promise<ProbeResult> {
  const bytes = new Uint8Array(await blob.slice(0, 8192).arrayBuffer())
  const size = blob.size
  const base: ProbeResult = { kind: 'unknown', encrypted: false, damaged: false, bytes: size }

  if (!size) return { ...base, kind: 'empty' }

  // PDF：%PDF
  if (startsWith(bytes, [0x25, 0x50, 0x44, 0x46])) {
    return {
      ...base,
      kind: 'pdf',
      externalReason: size > PDF_INLINE_LIMIT ? '文件超过 120 MB，手机内存扛不住连续翻页' : undefined,
    }
  }

  // 图片：常见几种够用，剩下交给 <img> 自己判断
  if (
    startsWith(bytes, [0x89, 0x50, 0x4e, 0x47]) ||
    startsWith(bytes, [0xff, 0xd8, 0xff]) ||
    startsWith(bytes, [0x47, 0x49, 0x46, 0x38]) ||
    (startsWith(bytes, [0x52, 0x49, 0x46, 0x46]) && bytes[8] === 0x57 && bytes[9] === 0x45)
  ) {
    return { ...base, kind: 'image' }
  }

  // OLE 复合文档：加密的 Office、旧版 doc/ppt/xls、部分 WPS 文件
  if (startsWith(bytes, [0xd0, 0xcf, 0x11, 0xe0])) {
    const modern = ['docx', 'pptx', 'xlsx'].includes(extension)
    return {
      ...base,
      kind: 'ole',
      encrypted: modern,
      externalReason: modern
        ? '这份文件设了打开密码，内置预览解不开'
        : `${extension.toUpperCase()} 是 Office 97-2003 老格式，网页内核读不了`,
    }
  }

  // RTF
  if (startsWith(bytes, [0x7b, 0x5c, 0x72, 0x74, 0x66])) {
    return { ...base, kind: 'rtf' }
  }

  // ZIP 容器：docx / pptx / xlsx / odt / epub 都在这
  if (startsWith(bytes, [0x50, 0x4b, 0x03, 0x04]) || startsWith(bytes, [0x50, 0x4b, 0x05, 0x06])) {
    const result: ProbeResult = { ...base, kind: 'zip' }
    // 超大文件先短路，别为了认子类型去解一遍目录，那边解压更吃内存
    if (size > OFFICE_INLINE_LIMIT) {
      result.externalReason = `文件 ${(size / 1024 / 1024).toFixed(0)} MB，超过内置预览上限，解压会吃掉几百 MB 内存`
      return result
    }
    try {
      const zip = await JSZip.loadAsync(blob)
      if (zip.file('word/document.xml')) result.office = 'docx'
      else if (zip.file('ppt/presentation.xml')) result.office = 'pptx'
      else if (zip.file('xl/workbook.xml')) result.office = 'xlsx'
      else if (zip.file('content.xml') && extension === 'odt') result.office = 'odt'
      else if (zip.file('content.xml') && extension === 'odp') result.office = 'odp'
      else if (zip.file('content.xml') && extension === 'ods') result.office = 'ods'
      else if (zip.file('mimetype')) {
        const mime = await zip.file('mimetype')!.async('string')
        if (mime.includes('opendocument.text')) result.office = 'odt'
        else if (mime.includes('opendocument.presentation')) result.office = 'odp'
        else if (mime.includes('opendocument.spreadsheet')) result.office = 'ods'
      }
      // 有 zip 目录但没有任何已知主体：可能是改名过的普通压缩包
      if (!result.office && !['zip', 'epub'].includes(extension)) result.damaged = true
    } catch {
      result.damaged = true
    }
    return result
  }

  // 剩下的按文本处理，交给编码探测
  const head = new TextDecoder('utf-8', { fatal: false }).decode(bytes.subarray(0, 512))
  if (/[\u0000-\u0008\u000e-\u001f]/.test(head)) {
    // 含大量控制字符，不是文本，也不是已知二进制
    if (['mp3', 'wav', 'ogg', 'm4a', 'aac'].includes(extension)) return { ...base, kind: 'audio' }
    if (['mp4', 'webm', 'mov', 'm4v'].includes(extension)) return { ...base, kind: 'video' }
    return { ...base, kind: 'unknown', externalReason: '认不出这个文件的真实格式，扩展名和内容对不上' }
  }
  return { ...base, kind: 'text' }
}

/**
 * 文本解码：先严格 UTF-8，失败再退 GB18030（中文 Windows 存的 CSV/TXT 基本都是它）。
 * 不做这一步，GBK 文件按 UTF-8 读出来就是一屏乱码。
 */
export function decodeTextBuffer(bytes: ArrayBuffer): string {
  const view = new Uint8Array(bytes)
  if (view[0] === 0xef && view[1] === 0xbb && view[2] === 0xbf) return new TextDecoder('utf-8').decode(view.subarray(3))
  if (view[0] === 0xff && view[1] === 0xfe) return new TextDecoder('utf-16le').decode(view.subarray(2))
  if (view[0] === 0xfe && view[1] === 0xff) return new TextDecoder('utf-16be').decode(view.subarray(2))
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(view)
  } catch {
    try {
      return new TextDecoder('gb18030').decode(view)
    } catch {
      return new TextDecoder('utf-8').decode(view)
    }
  }
}

/** 给用户看的一句话结论，统一在这里生成，避免各分支文案各说各的 */
export function describeProbe(probe: ProbeResult): string {
  if (probe.kind === 'empty') return '这个文件是空的（0 字节），可能没下载完整'
  if (probe.encrypted) return '这份文件设了打开密码，内置预览解不开。用其他应用打开并输入密码即可'
  if (probe.damaged) return '文件结构损坏，读不出内容。如果是别人发来的，让对方重新发一份'
  return probe.externalReason ?? ''
}
