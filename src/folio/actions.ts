import {
  addDocument,
  addSegment,
  addSegmentWithFormula,
  appendStreamClip,
  editDocument,
  getDocument,
  updatePlacement,
} from '../core'
import type { Workspace, Source, SegmentDraft, Position } from '../core'
import type { StreamClipMeta } from '../pdf/PdfReader'

export type Action = (ws: Workspace) => Workspace

export function importReading(ws: Workspace, source: Source) {
  const existing = ws.documents.find((d) => d.pdfSource?.path === source.path)
  if (existing) return { ws, id: existing.id }
  const title = source.label?.replace(/\.pdf$/i, '').trim() || '阅读笔记'
  let unique = title
  for (let i = 2; ws.documents.some((d) => d.title === unique); i++) unique = title + ' (' + i + ')'
  const next = addDocument(ws, unique)
  const id = next.documents.at(-1)!.id
  return { ws: editDocument(next, id, { pdfSource: source }), id }
}

export function appendClip(
  ws: Workspace,
  id: string,
  draft: SegmentDraft,
  pos: Position,
  meta?: StreamClipMeta,
  attachmentId?: string,
) {
  const formulaAttachment = meta?.formulaAttachment && { ...meta.formulaAttachment, attachmentId }
  if (meta?.stream) {
    const next = appendStreamClip(ws, id, draft, { ...meta, formulaAttachment })
    const last = getDocument(next, id).pdfStreamSession?.lastSnappedPlacementId
    const p = getDocument(next, id).items.find((i) => i.id === last)
    return p && !p.groupId ? updatePlacement(next, id, p.id, pos) : next
  }
  return formulaAttachment
    ? addSegmentWithFormula(ws, id, draft, { formulaAttachment, position: pos })
    : addSegment(ws, id, draft, pos)
}
