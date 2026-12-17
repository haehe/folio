import { archiveAsset } from '../editor/assets'
import type { StreamClipMeta } from '../pdf/PdfReader'
import { estimateFormulaCardHeight } from '../core'
import type { SegmentDraft } from '../core'
import { autoFitScreenFormulaRgba } from '../utils/pdfFormulaAutoFit'

export interface ProcessCapturedImageResult {
  png: Uint8Array
  pixelSize: { width: number; height: number }
  estimatedHeight: number
}

const clamp = (value: number, min: number, max: number) => Math.max(min, Math.min(max, value))

function canvasToPng(canvas: HTMLCanvasElement): Promise<Uint8Array> {
  return new Promise((resolve, reject) => {
    canvas.toBlob(async (blob) => {
      if (!blob) {
        reject(new Error('图像导出失败'))
        return
      }
      resolve(new Uint8Array(await blob.arrayBuffer()))
    }, 'image/png')
  })
}

function normalizeRoughBox(
  roughBox: [number, number, number, number] | null | undefined,
  width: number,
  height: number,
): [number, number, number, number] {
  if (!roughBox) return [0, 0, width, height]
  const [x, y, w, h] = roughBox.map((value) => Number(value))
  if (![x, y, w, h].every(Number.isFinite)) return [0, 0, width, height]
  const x0 = clamp(Math.floor(x), 0, width)
  const y0 = clamp(Math.floor(y), 0, height)
  const x1 = clamp(Math.ceil(x + w), 0, width)
  const y1 = clamp(Math.ceil(y + h), 0, height)
  const finalWidth = Math.max(1, x1 - x0)
  const finalHeight = Math.max(1, y1 - y0)
  return [x0, y0, finalWidth, finalHeight]
}

async function decodeImageDataUrlToCanvas(imageDataUrl: string): Promise<HTMLCanvasElement> {
  const response = await fetch(imageDataUrl)
  if (!response.ok) throw new Error('无法读取截图数据')
  const blob = await response.blob()
  const bitmap = await createImageBitmap(blob)
  try {
    const canvas = document.createElement('canvas')
    canvas.width = bitmap.width
    canvas.height = bitmap.height
    canvas.getContext('2d')?.drawImage(bitmap, 0, 0)
    return canvas
  } finally {
    bitmap.close()
  }
}

export async function processCapturedCanvasSelection({
  canvas,
  cropMode,
  roughBox,
  cropInsetEnabled,
}: {
  canvas: HTMLCanvasElement
  cropMode: 'formula' | 'chart'
  roughBox?: [number, number, number, number] | null
  cropInsetEnabled?: boolean
}): Promise<ProcessCapturedImageResult> {
  const validRoughBox = normalizeRoughBox(roughBox, canvas.width, canvas.height)
  const [x0, y0, width, height] = validRoughBox
  let out = document.createElement('canvas')
  if (cropMode === 'chart') {
    out.width = Math.max(1, width)
    out.height = Math.max(1, height)
    out.getContext('2d')?.drawImage(canvas, x0, y0, width, height, 0, 0, out.width, out.height)
  } else {
    const sourceCtx = canvas.getContext('2d', { willReadFrequently: true })
    if (!sourceCtx) throw new Error('无法创建离屏画布')
    const fit = autoFitScreenFormulaRgba(
      sourceCtx.getImageData(0, 0, canvas.width, canvas.height).data,
      canvas.width,
      canvas.height,
      validRoughBox,
      cropInsetEnabled ? {} : { insetRatio: 0 },
    )
    const normalized = document.createElement('canvas')
    normalized.width = canvas.width
    normalized.height = canvas.height
    normalized.getContext('2d')?.putImageData(new ImageData(fit.rgba, canvas.width, canvas.height), 0, 0)
    const rx = clamp(Math.floor(fit.rect[0]), 0, canvas.width)
    const ry = clamp(Math.floor(fit.rect[1]), 0, canvas.height)
    const rw = clamp(Math.ceil(fit.rect[2]), 1, canvas.width - rx)
    const rh = clamp(Math.ceil(fit.rect[3]), 1, canvas.height - ry)
    out.width = rw
    out.height = rh
    out.getContext('2d')?.drawImage(normalized, rx, ry, rw, rh, 0, 0, rw, rh)
  }
  const png = await canvasToPng(out)
  return {
    png,
    pixelSize: { width: out.width, height: out.height },
    estimatedHeight: estimateFormulaCardHeight({ width: out.width, height: out.height }),
  }
}

export async function processCapturedImageDataUrl({
  imageDataUrl,
  cropMode,
  roughBox,
  cropInsetEnabled,
}: {
  imageDataUrl: string
  cropMode: 'formula' | 'chart'
  roughBox?: [number, number, number, number] | null
  cropInsetEnabled?: boolean
}): Promise<ProcessCapturedImageResult> {
  const canvas = await decodeImageDataUrlToCanvas(imageDataUrl)
  return processCapturedCanvasSelection({ canvas, cropMode, roughBox, cropInsetEnabled })
}

/**
 * Web 预览版屏幕截取降级：`getDisplayMedia` 抓取单帧到离屏画布后立即释放轨道。
 * 不支持或用户取消时返回 `null`（调用方弹轻提示，不报错）。
 */
export async function captureScreenFrame(): Promise<HTMLCanvasElement | null> {
  if (!navigator.mediaDevices?.getDisplayMedia) return null
  let stream: MediaStream | null = null
  try {
    stream = await navigator.mediaDevices.getDisplayMedia({ video: true })
  } catch {
    return null
  }
  try {
    const track = stream.getVideoTracks()[0]
    if (!track) return null
    const video = document.createElement('video')
    video.muted = true
    video.playsInline = true
    video.srcObject = stream
    await video.play()
    await new Promise((resolve) => setTimeout(resolve, 150))
    const width = video.videoWidth || 1280
    const height = video.videoHeight || 720
    const canvas = document.createElement('canvas')
    canvas.width = width
    canvas.height = height
    canvas.getContext('2d')!.drawImage(video, 0, 0, width, height)
    return canvas
  } finally {
    stream.getTracks().forEach((track) => track.stop())
  }
}

/**
 * Web 预览版把截取结果归档为图片并生成碎片卡片（与桌面端 `folio:screen-capture-clip` 等效）。
 */
export async function archiveScreenCapture(result: {
  png: Uint8Array
  mode: 'formula' | 'chart'
  estimatedHeight?: number
}): Promise<{ draft: SegmentDraft; meta: StreamClipMeta }> {
  const assetPath = await archiveAsset(
    new Blob([result.png as unknown as BlobPart], { type: 'image/png' }),
    result.mode === 'chart' ? '屏幕截取图表.png' : '屏幕截取公式.png',
  )
  return screenClip({ ...result, assetPath })
}

/** 由截屏提交结果生成草稿卡片与磁吸元数据（桌面端 `folio:screen-capture-clip` 与网页端共用）。 */
export function screenClip(result: { assetPath: string; mode: 'chart' | 'formula'; estimatedHeight?: number }) {
  const { assetPath } = result
  const source = { type: 'image' as const, path: assetPath, label: '屏幕截取' }
  const draft: SegmentDraft = {
    title: result.mode === 'chart' ? '图表 · 屏幕截取' : '公式 · 屏幕截取',
    body: '![](' + assetPath + ')',
    kind: 'image',
    source,
  }
  const meta: StreamClipMeta = { estimatedHeight: result.estimatedHeight }
  if (result.mode === 'formula') {
    meta.formulaAttachment = {
      source: { pdfHash: '', pdfPath: '', page: 1, rect: [0, 0, 1, 1] },
      cropAsset: assetPath,
    }
  }
  return { draft, meta }
}

/** 供卡片高度估算的辅助（保持与 PdfReader 一致的估算口径）。 */
export function screenCaptureCardHeight(pixelSize: { width: number; height: number }): number {
  return estimateFormulaCardHeight(pixelSize)
}
