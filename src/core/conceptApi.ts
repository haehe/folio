import type { NoteDocument, Segment, Workspace } from './model'
import {
  addDocument,
  conceptSheetEntries,
  conceptSheets,
  editSegment,
  ensureConceptSheet,
  searchConceptCandidates,
  searchSegments,
} from './workspace'

export type ConceptApiRequest =
  | { action: 'list'; query?: string }
  | { action: 'get'; id: string }
  | { action: 'search'; query?: string; limit?: number }
  | {
      action: 'create'
      title?: string
      description?: string
      initialSheetTitle?: string
      body?: string
    }
  | {
      action: 'upsertSheet'
      id: string
      title?: string
      body?: unknown
      mode?: 'replace' | 'append'
    }

export interface ConceptApiResult {
  statusCode: number
  body: Record<string, unknown>
  nextWorkspace?: Workspace
}

const norm = (value: string) => value.trim().normalize('NFC').toLocaleLowerCase()

function previewOf(text: string, maxLines = 3): string {
  const lines = String(text || '')
    .replace(/\r\n/g, '\n')
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean)
    .slice(0, maxLines)
  return lines.join('\n')
}

function findConcept(ws: Workspace, idOrTitle: string): NoteDocument | undefined {
  const raw = String(idOrTitle || '').trim()
  if (!raw) return undefined
  const byId = ws.documents.find((doc) => doc.kind === 'concept' && doc.id === raw)
  if (byId) return byId
  const target = norm(raw)
  return ws.documents.find((doc) => doc.kind === 'concept' && norm(doc.title) === target)
}

function summarizeConcept(ws: Workspace, doc: NoteDocument) {
  const sheets = conceptSheets(ws, doc.id)
  const docKey = norm(doc.title)
  return {
    id: doc.id,
    title: doc.title,
    description: doc.description,
    createdAt: doc.createdAt,
    updatedAt: doc.updatedAt,
    refCount: conceptSheetEntries(ws, doc.title).length,
    sheets: sheets.map((sheet) => ({
      id: sheet.id,
      title: sheet.title,
      isPrimary: norm(sheet.title) === docKey,
      preview: previewOf(sheet.body),
    })),
  }
}

function serializeConceptDetail(ws: Workspace, doc: NoteDocument) {
  const sheets = conceptSheets(ws, doc.id)
  const docKey = norm(doc.title)
  const docTitleById = new Map(ws.documents.map((d) => [d.id, d.title]))
  const toRef = (seg: Segment) => ({
    segmentId: seg.id,
    title: seg.title,
    documentId: seg.documentId,
    documentTitle: docTitleById.get(seg.documentId) ?? '',
    preview: previewOf(seg.body, 2),
  })
  return {
    id: doc.id,
    title: doc.title,
    description: doc.description,
    createdAt: doc.createdAt,
    updatedAt: doc.updatedAt,
    sheets: sheets.map((sheet) => ({
      id: sheet.id,
      title: sheet.title,
      isPrimary: norm(sheet.title) === docKey,
      body: sheet.body,
      updatedAt: sheet.updatedAt,
      references: conceptSheetEntries(ws, doc.title, sheet.title).map(toRef),
    })),
    allReferences: conceptSheetEntries(ws, doc.title).map(toRef),
  }
}

/**
 * 纯无副作用函数，处理 `/v1/concepts/*` 与 `/v1/search` 本地协议请求；
 * 当发生写入时在 `result.nextWorkspace` 中返回新工作区，不直接触碰磁盘。
 */
export function handleConceptApiRequest(ws: Workspace, req: ConceptApiRequest): ConceptApiResult {
  if (req.action === 'list') {
    const q = norm(req.query || '')
    const concepts = ws.documents
      .filter((doc) => doc.kind === 'concept')
      .filter((doc) => {
        if (!q) return true
        if (norm(doc.title).includes(q) || norm(doc.description).includes(q)) return true
        return conceptSheets(ws, doc.id).some((sheet) => norm(sheet.title).includes(q))
      })
      .map((doc) => summarizeConcept(ws, doc))
    return {
      statusCode: 200,
      body: { ok: true, count: concepts.length, concepts },
    }
  }

  if (req.action === 'get') {
    const concept = findConcept(ws, req.id)
    if (!concept) return { statusCode: 404, body: { ok: false, error: 'Concept not found' } }
    return {
      statusCode: 200,
      body: { ok: true, concept: serializeConceptDetail(ws, concept) },
    }
  }

  if (req.action === 'search') {
    const query = String(req.query || '')
    const limitNum = Number(req.limit)
    const limit = Number.isFinite(limitNum) ? Math.max(1, Math.min(100, Math.round(limitNum))) : 20
    const conceptCandidates = searchConceptCandidates(ws, query).slice(0, limit)
    const docTitleById = new Map(ws.documents.map((d) => [d.id, d.title]))
    const segments = searchSegments(ws, query)
      .slice(0, limit)
      .map((seg) => ({
        segmentId: seg.id,
        title: seg.title,
        documentId: seg.documentId,
        documentTitle: docTitleById.get(seg.documentId) ?? '',
        kind: seg.kind,
        tags: seg.tags,
        preview: previewOf(seg.body),
      }))
    return {
      statusCode: 200,
      body: { ok: true, query, concepts: conceptCandidates, segments },
    }
  }

  if (req.action === 'create') {
    const title = String(req.title || '').trim()
    if (!title) return { statusCode: 400, body: { ok: false, error: 'Missing concept title' } }
    const existing = findConcept(ws, title)
    if (existing) {
      return {
        statusCode: 200,
        body: { ok: true, created: false, concept: serializeConceptDetail(ws, existing) },
      }
    }
    const description = typeof req.description === 'string' ? req.description.trim() : ''
    let next = addDocument(ws, title, 'concept', description)
    const createdDoc = findConcept(next, title)!
    const hasInitialBody = typeof req.body === 'string' && req.body.length > 0
    const initialSheetTitle = typeof req.initialSheetTitle === 'string' ? req.initialSheetTitle.trim() : ''
    if (hasInitialBody || initialSheetTitle) {
      const ensured = ensureConceptSheet(next, createdDoc.id, initialSheetTitle || undefined)
      next = ensured.workspace
      if (hasInitialBody) {
        next = editSegment(next, ensured.segmentId, { body: req.body! })
      }
    }
    const updatedDoc = findConcept(next, createdDoc.id)!
    return {
      statusCode: 201,
      nextWorkspace: next,
      body: { ok: true, created: true, concept: serializeConceptDetail(next, updatedDoc) },
    }
  }

  if (req.action === 'upsertSheet') {
    const concept = findConcept(ws, req.id)
    if (!concept) return { statusCode: 404, body: { ok: false, error: 'Concept not found' } }
    const title = String(req.title || '').trim()
    if (!title) return { statusCode: 400, body: { ok: false, error: 'Missing sheet title' } }
    if (typeof req.body !== 'string') {
      return { statusCode: 400, body: { ok: false, error: 'Missing sheet body string' } }
    }
    const sheets = conceptSheets(ws, concept.id)
    const existing = sheets.find((s) => norm(s.title) === norm(title))
    if (existing) {
      const nextBody =
        req.mode === 'append'
          ? [existing.body.trimEnd(), req.body].filter(Boolean).join('\n\n')
          : req.body
      const next = editSegment(ws, existing.id, { body: nextBody })
      const updated = next.segments[existing.id]
      return {
        statusCode: 200,
        nextWorkspace: next,
        body: {
          ok: true,
          created: false,
          conceptId: concept.id,
          sheet: { id: updated.id, title: updated.title, body: updated.body },
        },
      }
    }
    const ensured = ensureConceptSheet(ws, concept.id, title)
    const next = editSegment(ensured.workspace, ensured.segmentId, { body: req.body })
    const createdSheet = next.segments[ensured.segmentId]
    return {
      statusCode: 201,
      nextWorkspace: next,
      body: {
        ok: true,
        created: true,
        conceptId: concept.id,
        sheet: { id: createdSheet.id, title: createdSheet.title, body: createdSheet.body },
      },
    }
  }

  return { statusCode: 400, body: { ok: false, error: 'Unsupported concept API action' } }
}
