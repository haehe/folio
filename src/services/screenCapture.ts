import { archiveAsset } from '../editor/assets'
import type { StreamClipMeta } from '../pdf/PdfReader'
import { estimateFormulaCardHeight } from '../core'
import type { SegmentDraft } from '../core'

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
