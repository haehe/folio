import {
  uid,
  type FormulaAttachment,
  type FormulaAttachmentSource,
  type Segment,
} from './model'
import { anchorLine, fingerprint, reanchorAnchor, slicePatch } from './slices'

/** 公式卡片的默认标题（OCR 未剥离编号前）。 */
export function defaultFormulaTitle(page: number): string {
  return `公式 · P${page}`
}
/** 剥离出公式编号后的标题。 */
export function formulaTagTitle(equationTag: string, page: number): string {
  return `公式 ${equationTag} · P${page}`
}
/** 标题是否仍是「公式 · P${page}」默认名。 */
export function isDefaultFormulaTitle(title: string, page: number): boolean {
  return title.trim() === defaultFormulaTitle(page)
}

/**
 * 连续磁吸的防重叠高度估算：用裁切图的宽高比估算卡内图片渲染高度，
 * 再叠加标题/页脚等固定高度，得到草稿柱卡片初始高度。
 */
export function estimateFormulaCardHeight(pixelSize: { width: number; height: number }): number {
  const renderedImgH = Math.min(220, Math.max(36, Math.round((pixelSize.height / Math.max(1, pixelSize.width)) * 240)))
  return Math.min(360, Math.max(140, renderedImgH + 112))
}

function splitLinePrefix(line: string): { prefix: string; content: string } {
  const m = /^(\s*(?:[-*+]\s+|\d+[.)]\s+)?)([\s\S]*)$/.exec(line)
  return { prefix: m?.[1] ?? '', content: m?.[2] ?? '' }
}

function extractDisplayLatex(line: string): string | undefined {
  const { content } = splitLinePrefix(line)
  const match = /^\$\$([\s\S]*?)\$\$$/.exec(content.trim())
  return match ? match[1].trim() : undefined
}

/** 依据锚点 / 行指纹 / 裁切图路径，在正文中定位唯一单行（零起始行号）。 */
export function locateFormulaLine(
  segment: Pick<Segment, 'body'>,
  attachment: Pick<FormulaAttachment, 'anchor' | 'lineHash' | 'cropAsset'>,
): number | undefined {
  const lines = (segment.body ?? '').replace(/\r\n/g, '\n').split('\n')
  if (attachment.anchor) {
    const line = anchorLine(segment, attachment.anchor)
    if (line !== undefined) return line
  }
  if (attachment.lineHash) {
    const idx = lines.findIndex((l) => fingerprint(l) === attachment.lineHash)
    if (idx >= 0) return idx
  }
  if (attachment.cropAsset) {
    const base = attachment.cropAsset.replace(/^\.\.\//, '')
    const idx = lines.findIndex((l) => l.includes(attachment.cropAsset) || l.includes(base))
    if (idx >= 0) return idx
  }
  return undefined
}

/** 源正文变化后重对账：优先 `reanchorAnchor`，回退 `lineHash` / `cropAsset` 匹配。 */
export function reconcileFormulaAttachment(
  attachment: FormulaAttachment,
  previous: Segment,
  segment: Segment,
): FormulaAttachment {
  const lines = (segment.body ?? '').replace(/\r\n/g, '\n').split('\n')
  const reanchored = attachment.anchor ? reanchorAnchor(attachment.anchor, previous, segment) : undefined
  const line = reanchored ? anchorLine(segment, reanchored) : locateFormulaLine(segment, attachment)
  if (line !== undefined) {
    const anchor = reanchored ?? slicePatch(segment, line).sliceAnchor
    const bodyLine = lines[line] ?? ''
    return {
      ...attachment,
      ...(anchor ? { anchor, lineHash: anchor.hash } : { anchor: undefined, lineHash: fingerprint(bodyLine) }),
      ...(attachment.displayMode === 'latex'
        ? { candidateLatex: extractDisplayLatex(bodyLine) ?? attachment.candidateLatex }
        : {}),
    }
  }
  if (reanchored) return { ...attachment, anchor: reanchored, lineHash: reanchored.hash }
  return { ...attachment, anchor: undefined }
}

/** 从正文中创建一张新的公式附件记录（计算 lineHash 与 anchor）。 */
export function createFormulaAttachment(
  segment: Segment,
  cropAsset: string,
  source: FormulaAttachmentSource,
  now = new Date().toISOString(),
  attachmentId?: string,
): FormulaAttachment {
  const line = locateFormulaLine(segment, { lineHash: '', cropAsset })
  const anchor = line !== undefined ? slicePatch(segment, line).sliceAnchor : undefined
  const bodyLine = line !== undefined ? segment.body.split('\n')[line] : ''
  return {
    id: attachmentId ?? uid('fa'),
    cardId: segment.id,
    lineHash: fingerprint(bodyLine),
    ...(anchor ? { anchor } : {}),
    source,
    cropAsset,
    ocrStatus: 'pending',
    displayMode: 'image',
    updatedAt: now,
  }
}

/** 1 行 ↔ 1 行原子转正：把图片行原地替换为单行 `$$ latex $$`（保留行首缩进与列表前缀）。 */
export function imageLineToLatex(line: string, latex: string, cropAsset?: string): string | undefined {
  const { prefix, content } = splitLinePrefix(line)
  const match = /^!\[[^\]]*\]\(\s*(?:<([^>]+)>|([^()]+))\s*\)\s*$/.exec(content)
  if (!match) return undefined
  const local = (path: string) => path.trim().replace(/^\.\.?\//, '')
  if (cropAsset && local(match[1] ?? match[2]) !== local(cropAsset)) return undefined
  return prefix + '$$' + latex.trim() + '$$'
}

/** 1 行 ↔ 1 行原子切回原图：把 `$$ … $$` 行原地替换回 `![](assets/<hash>.png)`。 */
export function latexLineToImage(line: string, cropAsset: string): string | undefined {
  const { prefix, content } = splitLinePrefix(line)
  if (!/^\$\$(?:(?!\$\$).)+\$\$\s*$/.test(content)) return undefined
  return prefix + '![](' + cropAsset + ')'
}
