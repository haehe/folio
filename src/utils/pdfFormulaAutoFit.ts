import type { PDFPageProxy } from 'pdfjs-dist'

/** 旋转后视口坐标系的归一化矩形：`[left, top, width, height]`，取值 0~1。 */
export type NormRect = [number, number, number, number]

export interface AutoFitOptions {
  /** 粗略框选区域外扩边距（pt）。 */
  padPt?: number
  /** 离屏局部渲染倍率。 */
  renderScale?: number
  /** 上下边缘蹭字杂带的垂直重叠比例阈值。 */
  minVerticalOverlap?: number
  /** 最终紧贴边界的纯白留白（px）。 */
  whiteMarginPx?: number
  /** 局部画布单边像素封顶。 */
  maxCanvasPx?: number
  /** 灰度二值化阈值。 */
  threshold?: number
  /** 框选判定内缩比例（0~1）：把粗略框四边各内缩以抗手抖蹭字；`0` 关闭内缩。 */
  insetRatio?: number
  /** 内缩像素封顶，避免大框被缩得过多。 */
  maxInsetPx?: number
  /** 屏幕截取时判定前景/背景的亮度差阈值。 */
  foregroundDelta?: number
  /** 横向贯穿多少比例视为 UI 分隔线/窗框水平线。 */
  solidRowRatio?: number
}

export interface AutoFitPixelResult {
  /** 最终裁切区（含白边，已钳制到画布内），画布像素坐标。 */
  rect: NormRect
  /** 墨迹紧贴包围盒（不含白边），画布像素坐标。 */
  inkRect: NormRect
  /** 是否全白无墨迹并安全回落到原始框。 */
  fellBack: boolean
  pixelSize: { width: number; height: number }
}

export interface AutoFitResult {
  blob: Blob
  /** 修正后边界反算为旋转后视口 0~1 归一化坐标。 */
  rect: NormRect
  pixelSize: { width: number; height: number }
}

export interface ScreenFormulaAutoFitResult extends AutoFitPixelResult {
  rgba: Uint8ClampedArray<ArrayBuffer>
  bgLum: number
  darkBg: boolean
}

const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v))
const luminance = (r: number, g: number, b: number) => 0.299 * r + 0.587 * g + 0.114 * b

function blankResult(rect: NormRect, fellBack: boolean): AutoFitPixelResult {
  return { rect, inkRect: rect, fellBack, pixelSize: { width: rect[2], height: rect[3] } }
}

function median(values: number[]): number {
  if (!values.length) return 255
  const sorted = [...values].sort((a, b) => a - b)
  const mid = Math.floor(sorted.length / 2)
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2
}

function clampPixelRect(roughBoxPx: NormRect, width: number, height: number): NormRect {
  const x = clamp(Math.floor(roughBoxPx[0]), 0, width)
  const y = clamp(Math.floor(roughBoxPx[1]), 0, height)
  const w = clamp(Math.ceil(roughBoxPx[2]), 0, width - x)
  const h = clamp(Math.ceil(roughBoxPx[3]), 0, height - y)
  return [x, y, w, h]
}

function estimateBoxBackgroundLum(
  rgba: Uint8ClampedArray | Uint8Array,
  width: number,
  height: number,
  roughBoxPx: NormRect,
): number {
  const [x, y, w, h] = clampPixelRect(roughBoxPx, width, height)
  if (w <= 0 || h <= 0) return 255
  const ring = Math.max(2, Math.min(6, Math.floor(Math.min(w, h) / 6)))
  const samples: number[] = []
  for (let yy = y; yy < y + h; yy++) {
    for (let xx = x; xx < x + w; xx++) {
      const inRing = w <= ring * 2 || h <= ring * 2 || xx < x + ring || xx >= x + w - ring || yy < y + ring || yy >= y + h - ring
      if (!inRing) continue
      const i = (yy * width + xx) * 4
      samples.push(luminance(rgba[i], rgba[i + 1], rgba[i + 2]))
    }
  }
  if (!samples.length) {
    for (let yy = y; yy < y + h; yy++) {
      for (let xx = x; xx < x + w; xx++) {
        const i = (yy * width + xx) * 4
        samples.push(luminance(rgba[i], rgba[i + 1], rgba[i + 2]))
      }
    }
  }
  return median(samples)
}

/**
 * 计算用于自动适应判定的「核心框」：从用户粗略框四边各内缩 `insetRatio`（受 `maxInsetPx` 封顶），
 * 使判定不被手抖时轻微擦过框边的上下邻行杂字干扰；内缩后至少保留原框宽高的 60% 且不小于 6px，
 * 小框不会被缩没。`insetRatio === 0` 时返回与原始粗略框完全一致的像素框（完全向后兼容）。
 */
export function computeCoreRoughBox(
  roughBoxPx: NormRect,
  width: number,
  height: number,
  opts: AutoFitOptions = {},
): NormRect {
  const rx = clamp(Math.floor(roughBoxPx[0]), 0, width)
  const ry = clamp(Math.floor(roughBoxPx[1]), 0, height)
  const rw = clamp(Math.ceil(roughBoxPx[2]), 0, width - rx)
  const rh = clamp(Math.ceil(roughBoxPx[3]), 0, height - ry)
  const insetRatio = opts.insetRatio ?? 0.04
  if (insetRatio <= 0 || rw <= 0 || rh <= 0) return [rx, ry, rw, rh]
  const maxInsetPx = opts.maxInsetPx ?? 10
  const minW = Math.max(6, rw * 0.6)
  const minH = Math.max(6, rh * 0.6)
  const cw = Math.min(rw, Math.max(minW, rw - Math.min(maxInsetPx, rw * insetRatio) * 2))
  const ch = Math.min(rh, Math.max(minH, rh - Math.min(maxInsetPx, rh * insetRatio) * 2))
  return [rx + (rw - cw) / 2, ry + (rh - ch) / 2, cw, ch]
}

/**
 * 纯像素算法：行列像素投影自动适应裁剪（可在 Node 无 DOM 环境单测）。
 * 输入为局部离屏渲染的 RGBA 与粗略框（同一画布像素坐标系）。
 */
export function autoFitFormulaPixels(
  rgba: Uint8ClampedArray | Uint8Array,
  width: number,
  height: number,
  roughBoxPx: NormRect,
  opts: AutoFitOptions = {},
): AutoFitPixelResult {
  const threshold = opts.threshold ?? 215
  const minOverlap = opts.minVerticalOverlap ?? 0.25
  const margin = opts.whiteMarginPx ?? 11

  const fallback = (): AutoFitPixelResult => {
    const x = clamp(Math.round(roughBoxPx[0]), 0, width)
    const y = clamp(Math.round(roughBoxPx[1]), 0, height)
    const w = clamp(Math.round(roughBoxPx[2]), 0, width - x)
    const h = clamp(Math.round(roughBoxPx[3]), 0, height - y)
    return blankResult([x, y, w, h], true)
  }

  if (width <= 0 || height <= 0) return fallback()
  const core = computeCoreRoughBox(roughBoxPx, width, height, opts)
  if (core[2] <= 0 || core[3] <= 0) return fallback()

  const isInk = (x: number, y: number): boolean => {
    const i = (y * width + x) * 4
    return 0.299 * rgba[i] + 0.587 * rgba[i + 1] + 0.114 * rgba[i + 2] < threshold
  }
  const rowHasInk = (y: number): boolean => {
    for (let x = 0; x < width; x++) if (isInk(x, y)) return true
    return false
  }

  // 纵向投影：按全白行切分水平墨迹带。
  const bands: Array<[number, number]> = []
  for (let y = 0; y < height; ) {
    if (!rowHasInk(y)) {
      y++
      continue
    }
    const top = y
    while (y < height && rowHasInk(y)) y++
    bands.push([top, y])
  }
  if (!bands.length) return fallback()

  const coreTop = core[1]
  const coreBottom = core[1] + core[3]
  const centerY = (coreTop + coreBottom) / 2
  const kept = bands.filter(([top, bottom]) => {
    const overlap = Math.max(0, Math.min(bottom, coreBottom) - Math.max(top, coreTop))
    const ratio = overlap / (bottom - top)
    if (ratio >= minOverlap) return true
    if (top <= centerY && centerY < bottom) return true
    // 与核心框边界连通：墨迹带真正跨越核心框的上/下边缘（整块墨迹被误切时向外补全）。
    if ((top <= coreTop && bottom > coreTop) || (top < coreBottom && bottom >= coreBottom)) return true
    return false
  })
  if (!kept.length) return fallback()

  const top = Math.min(...kept.map((b) => b[0]))
  const bottom = Math.max(...kept.map((b) => b[1]))

  // 横向投影：在保留纵向范围内紧缩左右空白列，并补全被粗略框左右边切断的墨迹。
  let inkLeft = -1
  let inkRight = -1
  for (let x = 0; x < width; x++) {
    let any = false
    for (let yy = top; yy < bottom; yy++) {
      if (isInk(x, yy)) {
        any = true
        break
      }
    }
    if (any) {
      if (inkLeft < 0) inkLeft = x
      inkRight = x
    }
  }
  if (inkLeft < 0) return fallback()

  const inkRect: NormRect = [inkLeft, top, inkRight - inkLeft + 1, bottom - top]
  const rect: NormRect = [
    Math.max(0, inkLeft - margin),
    Math.max(0, top - margin),
    Math.min(width, inkRight + margin + 1) - Math.max(0, inkLeft - margin),
    Math.min(height, bottom + margin) - Math.max(0, top - margin),
  ]
  return { rect, inkRect, fellBack: false, pixelSize: { width: rect[2], height: rect[3] } }
}

/** 单点行间公式自动吸边（纯像素）：吸附到距点最近的水平墨迹带并取整带包围盒。 */
export function autoFitFormulaPointPixels(
  rgba: Uint8ClampedArray | Uint8Array,
  width: number,
  height: number,
  pointPx: [number, number],
  opts: AutoFitOptions = {},
): AutoFitPixelResult {
  const threshold = opts.threshold ?? 215
  const margin = opts.whiteMarginPx ?? 11
  if (width <= 0 || height <= 0) return blankResult([0, 0, 1, 1], true)
  const px = clamp(Math.round(pointPx[0]), 0, width - 1)
  const py = clamp(Math.round(pointPx[1]), 0, height - 1)

  const isInk = (x: number, y: number): boolean => {
    const i = (y * width + x) * 4
    return 0.299 * rgba[i] + 0.587 * rgba[i + 1] + 0.114 * rgba[i + 2] < threshold
  }
  const rowHasInk = (y: number): boolean => {
    for (let x = 0; x < width; x++) if (isInk(x, y)) return true
    return false
  }

  let found: number | undefined
  for (let d = 0; d <= height; d++) {
    const up = py - d
    const down = py + d
    if (up >= 0 && rowHasInk(up)) {
      found = up
      break
    }
    if (down < height && rowHasInk(down)) {
      found = down
      break
    }
  }
  if (found === undefined) return blankResult([px, py, 1, 1], true)

  let top = found
  while (top - 1 >= 0 && rowHasInk(top - 1)) top--
  let bottom = found + 1
  while (bottom < height && rowHasInk(bottom)) bottom++

  let inkLeft = -1
  let inkRight = -1
  for (let x = 0; x < width; x++) {
    let any = false
    for (let yy = top; yy < bottom; yy++) {
      if (isInk(x, yy)) {
        any = true
        break
      }
    }
    if (any) {
      if (inkLeft < 0) inkLeft = x
      inkRight = x
    }
  }
  if (inkLeft < 0) return blankResult([px, py, 1, 1], true)

  const inkRect: NormRect = [inkLeft, top, inkRight - inkLeft + 1, bottom - top]
  const rect: NormRect = [
    Math.max(0, inkLeft - margin),
    Math.max(0, top - margin),
    Math.min(width, inkRight + margin + 1) - Math.max(0, inkLeft - margin),
    Math.min(height, bottom + margin) - Math.max(0, top - margin),
  ]
  return { rect, inkRect, fellBack: false, pixelSize: { width: rect[2], height: rect[3] } }
}

/**
 * 屏幕截取公式自动适应：以粗框局部背景亮度中位数估计底色，输出白底黑字灰度 RGBA，
 * 并抹除横向贯穿的窗口边框/分隔线后再做自动裁剪。
 */
export function autoFitScreenFormulaRgba(
  rgba: Uint8ClampedArray | Uint8Array,
  width: number,
  height: number,
  roughBoxPx: NormRect,
  opts: AutoFitOptions = {},
): ScreenFormulaAutoFitResult {
  const bgLum = estimateBoxBackgroundLum(rgba, width, height, roughBoxPx)
  const darkBg = bgLum < 128
  const delta = opts.foregroundDelta ?? 36
  const lineRatio = opts.solidRowRatio ?? 0.85
  const out = new Uint8ClampedArray(rgba.length)
  const low = bgLum - delta
  const high = bgLum + delta

  for (let i = 0; i < rgba.length; i += 4) {
    const lum = luminance(rgba[i], rgba[i + 1], rgba[i + 2])
    const intensity = darkBg
      ? clamp((lum - high) / Math.max(1, 255 - high), 0, 1)
      : clamp((low - lum) / Math.max(1, low), 0, 1)
    const value = Math.round(255 * (1 - intensity))
    out[i] = value
    out[i + 1] = value
    out[i + 2] = value
    out[i + 3] = 255
  }

  const solidThreshold = Math.max(1, Math.floor(width * lineRatio))
  for (let y = 0; y < height; y++) {
    let solid = 0
    for (let x = 0; x < width; x++) {
      const i = (y * width + x) * 4
      if (out[i] < 48) solid++
    }
    if (solid < solidThreshold) continue
    for (let x = 0; x < width; x++) {
      const i = (y * width + x) * 4
      out[i] = 255
      out[i + 1] = 255
      out[i + 2] = 255
      out[i + 3] = 255
    }
  }

  const fit = autoFitFormulaPixels(out, width, height, roughBoxPx, opts)
  return { ...fit, rgba: out, bgLum, darkBg }
}

interface RenderedRegion {
  canvas: HTMLCanvasElement
  ctx: CanvasRenderingContext2D
  regionNorm: NormRect
  roughBoxPx: NormRect
  viewWidthPx: number
  viewHeightPx: number
}

/** 仅离屏渲染外扩后的局部区域（白底），绝不整页高倍渲染再裁剪。 */
async function renderPaddedRegion(
  page: PDFPageProxy,
  roughRectNorm: NormRect,
  opts: AutoFitOptions,
): Promise<RenderedRegion> {
  const padPt = opts.padPt ?? 18
  const base = page.getViewport({ scale: 1 })
  const padNormX = padPt / base.width
  const padNormY = padPt / base.height
  const rx = clamp(roughRectNorm[0], 0, 1)
  const ry = clamp(roughRectNorm[1], 0, 1)
  const rw = clamp(roughRectNorm[2], 0, 1 - rx)
  const rh = clamp(roughRectNorm[3], 0, 1 - ry)
  const left = clamp(rx - padNormX, 0, 1)
  const top = clamp(ry - padNormY, 0, 1)
  const right = clamp(rx + rw + padNormX, 0, 1)
  const bottom = clamp(ry + rh + padNormY, 0, 1)
  const regionNorm: NormRect = [left, top, right - left, bottom - top]

  let scale = opts.renderScale ?? 2.75
  let view = page.getViewport({ scale })
  const maxPx = opts.maxCanvasPx ?? 4096
  let w = regionNorm[2] * view.width
  let h = regionNorm[3] * view.height
  const cap = Math.min(1, maxPx / Math.max(w, h))
  if (cap < 1) {
    scale *= cap
    view = page.getViewport({ scale })
    w = regionNorm[2] * view.width
    h = regionNorm[3] * view.height
  }

  const canvas = document.createElement('canvas')
  canvas.width = Math.max(1, Math.ceil(w))
  canvas.height = Math.max(1, Math.ceil(h))
  const ctx = canvas.getContext('2d', { willReadFrequently: true })
  if (!ctx) throw new Error('无法创建离屏画布')
  ctx.fillStyle = '#ffffff'
  ctx.fillRect(0, 0, canvas.width, canvas.height)
  const padLeftPx = regionNorm[0] * view.width
  const padTopPx = regionNorm[1] * view.height
  const roughLeftPx = (rx - regionNorm[0]) * view.width
  const roughTopPx = (ry - regionNorm[1]) * view.height
  await page
    .render({
      canvasContext: ctx,
      viewport: view,
      transform: [1, 0, 0, 1, -padLeftPx, -padTopPx],
      background: '#ffffff',
    })
    .promise
  return {
    canvas,
    ctx,
    regionNorm,
    roughBoxPx: [roughLeftPx, roughTopPx, rw * view.width, rh * view.height],
    viewWidthPx: w,
    viewHeightPx: h,
  }
}

function toResult(
  source: HTMLCanvasElement,
  regionNorm: NormRect,
  crop: NormRect,
  sourceWidth: number,
  sourceHeight: number,
): Promise<AutoFitResult> {
  const out = document.createElement('canvas')
  out.width = Math.max(1, Math.round(crop[2]))
  out.height = Math.max(1, Math.round(crop[3]))
  const ctx = out.getContext('2d')!
  ctx.drawImage(source, crop[0], crop[1], crop[2], crop[3], 0, 0, out.width, out.height)
  const rect = regionToNormRect(regionNorm, crop, sourceWidth, sourceHeight)
  return new Promise((resolve, reject) => {
    out.toBlob((blob) => {
      if (blob) resolve({ blob, rect, pixelSize: { width: out.width, height: out.height } })
      else reject(new Error('图像导出失败'))
    }, 'image/png')
  })
}

/** 把局部画布像素裁切区反算为旋转后视口 0~1 归一化坐标。 */
export function regionToNormRect(
  regionNorm: NormRect,
  crop: NormRect,
  sourceWidth: number,
  sourceHeight: number,
): NormRect {
  return [
    regionNorm[0] + (crop[0] / sourceWidth) * regionNorm[2],
    regionNorm[1] + (crop[1] / sourceHeight) * regionNorm[3],
    (crop[2] / sourceWidth) * regionNorm[2],
    (crop[3] / sourceHeight) * regionNorm[3],
  ]
}

/** 公式自动适应裁剪：离屏局部白底渲染 + 行列像素投影紧缩。 */
export async function cropFormulaFromPdfPage(
  page: PDFPageProxy,
  roughRectNorm: NormRect,
  opts: AutoFitOptions = {},
): Promise<AutoFitResult> {
  const { canvas, ctx, regionNorm, roughBoxPx, viewWidthPx, viewHeightPx } = await renderPaddedRegion(page, roughRectNorm, opts)
  const data = ctx.getImageData(0, 0, canvas.width, canvas.height).data
  const fit = autoFitFormulaPixels(data, canvas.width, canvas.height, roughBoxPx, opts)
  return toResult(canvas, regionNorm, fit.rect, viewWidthPx, viewHeightPx)
}

/** 图表原样裁剪：高清白底，不做自动紧缩。 */
export async function cropRegionFromPdfPage(
  page: PDFPageProxy,
  roughRectNorm: NormRect,
  opts: AutoFitOptions = {},
): Promise<AutoFitResult> {
  const { canvas, regionNorm, roughBoxPx, viewWidthPx, viewHeightPx } = await renderPaddedRegion(page, roughRectNorm, opts)
  const cx = clamp(Math.round(roughBoxPx[0]), 0, canvas.width)
  const cy = clamp(Math.round(roughBoxPx[1]), 0, canvas.height)
  const cw = clamp(Math.round(roughBoxPx[2]), 0, canvas.width - cx)
  const ch = clamp(Math.round(roughBoxPx[3]), 0, canvas.height - cy)
  if (cw < 1 || ch < 1) return toResult(canvas, regionNorm, [0, 0, canvas.width, canvas.height], viewWidthPx, viewHeightPx)
  return toResult(canvas, regionNorm, [cx, cy, cw, ch], viewWidthPx, viewHeightPx)
}

/** 预留：单点行间公式自动吸边。 */
export async function autoFitFormulaAtPoint(
  page: PDFPageProxy,
  pointNorm: [number, number],
  opts: AutoFitOptions = {},
): Promise<AutoFitResult> {
  const bandHalfPt = 30
  const base = page.getViewport({ scale: 1 })
  const halfNorm = bandHalfPt / base.height
  const bandNorm: NormRect = [
    0,
    clamp(pointNorm[1] - halfNorm, 0, 1),
    1,
    clamp(pointNorm[1] + halfNorm, 0, 1) - clamp(pointNorm[1] - halfNorm, 0, 1),
  ]
  const { canvas, ctx, regionNorm, viewWidthPx, viewHeightPx } = await renderPaddedRegion(page, bandNorm, { ...opts, padPt: 0 })
  const data = ctx.getImageData(0, 0, canvas.width, canvas.height).data
  const px = ((clamp(pointNorm[0], 0, 1) - regionNorm[0]) / regionNorm[2]) * canvas.width
  const py = ((clamp(pointNorm[1], 0, 1) - regionNorm[1]) / regionNorm[3]) * canvas.height
  const fit = autoFitFormulaPointPixels(data, canvas.width, canvas.height, [px, py], opts)
  return toResult(canvas, regionNorm, fit.rect, viewWidthPx, viewHeightPx)
}
