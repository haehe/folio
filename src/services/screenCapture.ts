import { estimateFormulaCardHeight } from '../core'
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
