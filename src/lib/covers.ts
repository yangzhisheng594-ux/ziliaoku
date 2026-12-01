import * as pdfjs from 'pdfjs-dist'
import pdfWorker from 'pdfjs-dist/build/pdf.worker.min.mjs?url'
import { isImageFile } from './filetypes'

pdfjs.GlobalWorkerOptions.workerSrc = pdfWorker

const COVER_WIDTH = 360
const COVER_HEIGHT = 520

function canvasToJpeg(canvas: HTMLCanvasElement) {
  return new Promise<Blob | null>(resolve => canvas.toBlob(resolve, 'image/jpeg', 0.82))
}

function drawCover(source: CanvasImageSource, sourceWidth: number, sourceHeight: number) {
  const canvas = document.createElement('canvas')
  canvas.width = COVER_WIDTH
  canvas.height = COVER_HEIGHT
  const context = canvas.getContext('2d')
  if (!context) return canvasToJpeg(canvas)
  const scale = Math.max(COVER_WIDTH / sourceWidth, COVER_HEIGHT / sourceHeight)
  const width = sourceWidth * scale
  const height = sourceHeight * scale
  context.fillStyle = '#ffffff'
  context.fillRect(0, 0, COVER_WIDTH, COVER_HEIGHT)
  context.drawImage(source, (COVER_WIDTH - width) / 2, (COVER_HEIGHT - height) / 2, width, height)
  return canvasToJpeg(canvas)
}

export async function createDocumentCover(file: File): Promise<Blob | null> {
  // 只看 MIME 会让 octet-stream 的照片失去缩略图（安卓分享进来的图基本都是这样），改成「名字或类型任一说是图就当图」
  if (isImageFile(file.name, file.type)) {
    try {
      const image = await createImageBitmap(file)
      const cover = await drawCover(image, image.width, image.height)
      image.close()
      return cover
    } catch { return null }
  }
  if (file.type !== 'application/pdf' && !file.name.toLowerCase().endsWith('.pdf')) return null
  try {
    const pdf = await pdfjs.getDocument({ data: new Uint8Array(await file.arrayBuffer()) }).promise
    const page = await pdf.getPage(1)
    const base = page.getViewport({ scale: 1 })
    const viewport = page.getViewport({ scale: Math.min(COVER_WIDTH / base.width, COVER_HEIGHT / base.height) })
    const canvas = document.createElement('canvas')
    canvas.width = Math.ceil(viewport.width)
    canvas.height = Math.ceil(viewport.height)
    const context = canvas.getContext('2d')
    if (!context) return null
    await page.render({ canvas, canvasContext: context, viewport }).promise
    const cover = await drawCover(canvas, canvas.width, canvas.height)
    await pdf.destroy()
    return cover
  } catch { return null }
}

export async function createCourseDocumentCover(file: Blob): Promise<Blob | null> {
  try {
    const pdf = await pdfjs.getDocument({ data: new Uint8Array(await file.arrayBuffer()) }).promise
    const page = await pdf.getPage(1)
    const base = page.getViewport({ scale: 1 })
    const scale = Math.min(960 / base.width, 540 / base.height)
    const viewport = page.getViewport({ scale })
    const canvas = document.createElement('canvas')
    canvas.width = Math.ceil(viewport.width)
    canvas.height = Math.ceil(viewport.height)
    const context = canvas.getContext('2d')
    if (!context) return null
    context.fillStyle = '#ffffff'
    context.fillRect(0, 0, canvas.width, canvas.height)
    await page.render({ canvas, canvasContext: context, viewport }).promise
    const cover = await canvasToJpeg(canvas)
    await pdf.destroy()
    return cover
  } catch { return null }
}
