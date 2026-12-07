import {
  emptyWorkspace,
  uid,
  type DocumentKind,
  type HistoryAction,
  type Link,
  type NoteDocument,
  type Placement,
  type Position,
  type Segment,
  type SegmentDraft,
  type Workspace,
} from './model'
import { plugins, type LayoutEdge } from './plugins'
import { reanchor } from './slices'
import { cardHeight, grouped, settle, stackGap, type CardHeights } from './layout'

const now = () => new Date().toISOString()
const key = (name: string) => name.trim().normalize('NFC').toLocaleLowerCase()
function replaceDocument(ws: Workspace, doc: NoteDocument): Workspace {
  return {
    ...ws,
    documents: ws.documents.map((item) => (item.id === doc.id ? { ...doc, updatedAt: now() } : item)),
  }
}
export function getDocument(ws: Workspace, id: string): NoteDocument {
  const doc = ws.documents.find((item) => item.id === id)
  if (!doc) throw new Error('找不到此文档')
  return doc
}
function record(
  ws: Workspace,
  doc: NoteDocument,
  action: HistoryAction,
  segmentId: string,
  targetId?: string,
): Workspace {
  return {
    ...ws,
    history: [
      ...ws.history,
      {
        id: uid('event'),
        at: now(),
        documentId: doc.id,
        action,
        segmentId,
        ...(targetId ? { targetId } : {}),
        order: doc.items.map((item) => item.id),
      },
    ],
  }
}
export function addDocument(
  ws: Workspace,
  title: string,
  kind: DocumentKind = 'document',
  description = '',
): Workspace {
  const name = title.trim()
  if (!name) throw new Error('请输入文档名称')
  if (
    kind === 'concept' &&
    ws.documents.some((doc) => doc.kind === 'concept' && key(doc.title) === key(name))
  )
    return ws
  const time = now()
  return {
    ...ws,
    documents: [
      ...ws.documents,
      { id: uid('doc'), title: name, kind, description, items: [], createdAt: time, updatedAt: time },
    ],
  }
}
export function editDocument(
  ws: Workspace,
  documentId: string,
  patch: Partial<Pick<NoteDocument, 'title' | 'description' | 'pdfSource'>>,
): Workspace {
  if (patch.title !== undefined && !patch.title.trim()) throw new Error('请输入文档名称')
  return replaceDocument(ws, { ...getDocument(ws, documentId), ...patch })
}
export function namedConcepts(segment: Pick<Segment, 'title' | 'body' | 'tags'>): string[] {
  const plain = `${segment.title}\n${segment.body}`.replace(/```[\s\S]*?```|`[^`\n]*`/g, '')
  const wiki = Array.from(plain.matchAll(/\[\[([^\[\]\n|]+)(?:\|[^\[\]\n]+)?\]\]/g), (m) => m[1].trim())
  const tags = Array.from(plain.matchAll(/(?:^|[\s（(，,])#([\p{L}\p{N}_/-]+)/gu), (m) => m[1])
  return [
    ...new Set([...segment.tags.map((x) => x.trim().replace(/^#/, '')), ...tags, ...wiki].filter(Boolean)),
  ]
}
function touchConcepts(ws: Workspace, segment: Segment): Workspace {
  for (const name of namedConcepts(segment)) {
    ws = addDocument(ws, name, 'concept')
    plugins.emit('concept:aggregated', {
      concept: name,
      segmentIds: conceptEntries(ws, name).map((item) => item.id),
    })
  }
  return ws
}
/** Finds a free grid slot near the requested capture point. Explicitly placed cards may subsequently be moved freely. */
function nextPosition(doc: NoteDocument): Position {
  for (let i = 0; ; i++) {
    const x = 35 + (i % 3) * 328,
      y = 55 + Math.floor(i / 3) * 288
    if (doc.items.every((item) => Math.abs(item.x - x) >= 275 || Math.abs(item.y - y) >= 245)) return { x, y }
  }
}
function place(
  ws: Workspace,
  doc: NoteDocument,
  segmentId: string,
  action: 'create' | 'reference',
  position?: Position,
) {
  const capture = position ?? nextPosition(doc)
  const placement: Placement = {
    ...capture,
    capture,
    id: uid('p'),
    segmentId,
    ...(action === 'reference' ? { reference: true } : {}),
  }
  const updated = { ...doc, items: [...doc.items, placement] }
  return record(replaceDocument(ws, updated), updated, action, segmentId)
}
export function addSegment(
  ws: Workspace,
  documentId: string,
  draft: SegmentDraft,
  position?: Position,
): Workspace {
  const doc = getDocument(ws, documentId),
    title = draft.title.trim(),
    time = now()
  if (!title) throw new Error('请为碎片拟一个简短标题')
  const segment: Segment = {
    body: '',
    kind: 'text',
    color: 'mint',
    tags: [],
    ...draft,
    title,
    id: uid('s'),
    documentId,
    createdAt: time,
    updatedAt: time,
  }
  const result = place(
    { ...ws, segments: { ...ws.segments, [segment.id]: segment } },
    doc,
    segment.id,
    'create',
    position,
  )
  plugins.emit('bubble:created', { documentId, segmentId: segment.id })
  plugins.emit('markdown:changed', { documentId, segmentId: segment.id })
  return touchConcepts(result, segment)
}
export function editSegment(ws: Workspace, segmentId: string, patch: Partial<SegmentDraft>): Workspace {
  const source = ws.segments[segmentId]
  if (!source) throw new Error('找不到原始碎片')
  if (patch.title !== undefined && !patch.title.trim()) throw new Error('碎片标题不能为空')
  const updated = { ...source, ...patch, updatedAt: now() }
  plugins.emit('bubble:edited', { segmentId })
  plugins.emit('markdown:changed', { documentId: source.documentId, segmentId })
  const result = replaceDocument(
    { ...ws, segments: { ...ws.segments, [segmentId]: updated } },
    getDocument(ws, source.documentId),
  )
  if (source.body !== updated.body) {
    result.documents = result.documents.map((doc) => {
      const selected = (item: Placement) => item.segmentId === segmentId && (item.sliceAnchor || item.slice)
      if (!doc.items.some(selected)) return doc
      return {
        ...doc,
        items: doc.items.map((item) => (selected(item) ? reanchor(item, updated, source) : item)),
      }
    })
  }
  return touchConcepts(result, updated)
}
export function referenceSegment(
  ws: Workspace,
  documentId: string,
  segmentId: string,
  position?: Position,
): Workspace {
  if (!ws.segments[segmentId]) throw new Error('找不到引用来源')
  plugins.emit('bubble:referenced', { documentId, segmentId })
  plugins.emit('markdown:changed', { documentId, segmentId })
  return place(ws, getDocument(ws, documentId), segmentId, 'reference', position)
}
/** Reuse a concept's definition across contexts; mentions in other papers remain independent. */
export function referenceConcept(
  ws: Workspace,
  documentId: string,
  conceptId: string,
  position?: Position,
): Workspace {
  getDocument(ws, documentId)
  const concept = getDocument(ws, conceptId)
  if (concept.kind !== 'concept') throw new Error('请选择独立概念页')
  const definition = concept.items.find(
    (p) => !p.reference && key(ws.segments[p.segmentId].title) === key(concept.title),
  )
  if (definition) return referenceSegment(ws, documentId, definition.segmentId, position)
  const next = addSegment(ws, conceptId, { title: concept.title, body: concept.description })
  const source = getDocument(next, conceptId).items.at(-1)!
  return referenceSegment(next, documentId, source.segmentId, position)
}
export function referenceCount(ws: Workspace, segmentId: string): number {
  return Math.max(
    0,
    ws.documents.reduce(
      (total, doc) => total + doc.items.filter((p) => p.segmentId === segmentId).length,
      0,
    ) - 1,
  )
}
export function updatePlacement(
  ws: Workspace,
  documentId: string,
  placementId: string,
  patch: Partial<Pick<Placement, 'x' | 'y' | 'context' | 'slice' | 'sliceAnchor'>>,
): Workspace {
  const doc = getDocument(ws, documentId)
  return replaceDocument(ws, {
    ...doc,
    items: doc.items.map((item) => {
      if (item.id !== placementId) return item
      const next = { ...item, ...patch }
      if ('slice' in patch && !('sliceAnchor' in patch)) delete next.sliceAnchor
      return reanchor(next, ws.segments[item.segmentId])
    }),
  })
}
export function moveGroup(
  ws: Workspace,
  documentId: string,
  placementId: string,
  x: number,
  y: number,
): Workspace {
  const doc = getDocument(ws, documentId),
    selected = doc.items.find((item) => item.id === placementId)
  if (!selected || !Number.isFinite(x) || !Number.isFinite(y)) return ws
  const moving = members(doc, selected),
    dx = x - selected.x,
    dy = y - selected.y
  return replaceDocument(ws, {
    ...doc,
    items: doc.items.map((item) =>
      moving.includes(item) ? { ...item, x: item.x + dx, y: item.y + dy } : item,
    ),
  })
}
function members(doc: NoteDocument, selected: Placement): Placement[] {
  return selected.groupId ? doc.items.filter((p) => p.groupId === selected.groupId) : [selected]
}
function combineLink(links: Link[], a: string, b: string) {
  if (a === b || links.some((link) => (link.a === a && link.b === b) || (link.a === b && link.b === a)))
    return links
  return [...links, { a, b }]
}
export function magnetize(
  ws: Workspace,
  documentId: string,
  movingId: string,
  targetId: string,
  side: 'before' | 'after' = 'after',
  heights: CardHeights = {},
): Workspace {
  const doc = getDocument(ws, documentId),
    moving = doc.items.find((p) => p.id === movingId),
    target = doc.items.find((p) => p.id === targetId)
  if (!target || !moving || target === moving || (moving.groupId && target.groupId === moving.groupId))
    return ws
  const movers = members(doc, moving),
    targets = members(doc, target),
    groupId = target.groupId ?? moving.groupId ?? uid('group')
  const insertion = targets.indexOf(target) + (side === 'after' ? 1 : 0)
  const sequence = [...targets.slice(0, insertion), ...movers, ...targets.slice(insertion)]
  // Keep the target in place. Position each card under its predecessor for a movable vertical stack.
  const base = targets[0],
    anchor = sequence.indexOf(base)
  const above = sequence.slice(0, anchor).reduce((sum, p) => sum + cardHeight(p, heights) + stackGap, 0)
  let y = Math.max(24, base.y - above)
  const grouped = sequence.map((p) => {
    const joined = { ...p, groupId, origin: p.origin ?? { x: p.x, y: p.y }, x: base.x, y }
    y += cardHeight(p, heights) + stackGap
    return joined
  })
  const ordered = doc.items.filter((p) => !movers.includes(p) && !targets.includes(p))
  const at = doc.items.slice(0, doc.items.indexOf(targets[0])).filter((p) => !movers.includes(p)).length
  ordered.splice(at, 0, ...grouped)
  const previous = targets[insertion - 1],
    following = targets[insertion]
  let links = ws.links
  if (previous) links = combineLink(links, previous.segmentId, movers[0].segmentId)
  if (following) links = combineLink(links, movers[movers.length - 1].segmentId, following.segmentId)
  const updated = { ...doc, items: settle(ordered, heights, targetId) }
  plugins.emit('bubble:magnetized', { documentId, segmentId: moving.segmentId, targetId: target.segmentId })
  plugins.emit('markdown:changed', { documentId })
  return record(
    { ...replaceDocument(ws, updated), links },
    updated,
    'magnetize',
    moving.segmentId,
    target.segmentId,
  )
}
function ungroup(item: Placement): Placement {
  const { groupId: _g, origin, ...rest } = item
  return { ...rest, ...origin }
}
export function detach(
  ws: Workspace,
  documentId: string,
  placementId: string,
  heights: CardHeights = {},
): Workspace {
  const doc = getDocument(ws, documentId),
    selected = doc.items.find((p) => p.id === placementId)
  if (!selected?.groupId) return ws
  const count = members(doc, selected).length
  const items = doc.items.map((p) =>
    p.groupId === selected.groupId && (count <= 2 || p.id === placementId) ? ungroup(p) : p,
  )
  const updated = { ...doc, items: settle(items, heights, placementId) }
  plugins.emit('bubble:detached', { documentId, segmentId: selected.segmentId })
  return record(replaceDocument(ws, updated), updated, 'detach', selected.segmentId)
}
export function removePlacement(ws: Workspace, documentId: string, placementId: string): Workspace {
  const original = getDocument(ws, documentId),
    selected = original.items.find((p) => p.id === placementId)
  if (!selected) return ws
  // Canonical placement IDs survive reordering and intra-document references.
  const isOriginal = selected.id === canonicalPlacement(ws, selected.segmentId)?.id
  if (isOriginal && referenceCount(ws, selected.segmentId))
    throw new Error('此碎片仍有引用。请先移除相应文档中的引用。')
  const result = detach(ws, documentId, placementId),
    doc = getDocument(result, documentId)
  const updated = { ...doc, items: doc.items.filter((p) => p.id !== placementId) },
    next = replaceDocument(result, updated)
  if (isOriginal) {
    next.segments = { ...next.segments }
    delete next.segments[selected.segmentId]
    next.links = next.links.filter((link) => link.a !== selected.segmentId && link.b !== selected.segmentId)
  }
  plugins.emit('bubble:removed', { documentId, segmentId: selected.segmentId })
  plugins.emit('markdown:changed', { documentId })
  return record(next, updated, 'remove', selected.segmentId)
}
/** Segments owned by a document, i.e. the source blocks it carries. */
function ownedSegments(ws: Workspace, documentId: string): Set<string> {
  return new Set(
    Object.values(ws.segments)
      .filter((segment) => segment.documentId === documentId)
      .map((segment) => segment.id),
  )
}
/** Deletes a document and every source block it owns. References from other documents are dropped with it. */
export function removeDocument(ws: Workspace, documentId: string): Workspace {
  getDocument(ws, documentId)
  if (ws.documents.length <= 1) throw new Error('工作区至少需要保留一篇文档')
  const ownedIds = ownedSegments(ws, documentId)
  const segments: Record<string, Segment> = {}
  for (const [id, segment] of Object.entries(ws.segments))
    if (!ownedIds.has(id)) segments[id] = segment
  const documents = ws.documents
    .filter((doc) => doc.id !== documentId)
    .map((doc) => ({ ...doc, items: doc.items.filter((item) => !ownedIds.has(item.segmentId)) }))
  const links = ws.links.filter((link) => !ownedIds.has(link.a) && !ownedIds.has(link.b))
  const history = ws.history.filter(
    (entry) =>
      entry.documentId !== documentId &&
      !ownedIds.has(entry.segmentId) &&
      (!entry.targetId || !ownedIds.has(entry.targetId)),
  )
  plugins.emit('markdown:changed', { documentId })
  return { ...ws, documents, segments, links, history }
}
/** Impact preview for the delete confirmation dialog. */
export function documentDeleteImpact(
  ws: Workspace,
  documentId: string,
): { ownedSegments: number; externalRefs: number } {
  const ownedIds = ownedSegments(ws, documentId)
  const externalRefs = ws.documents
    .filter((doc) => doc.id !== documentId)
    .reduce((total, doc) => total + doc.items.filter((item) => ownedIds.has(item.segmentId)).length, 0)
  return { ownedSegments: ownedIds.size, externalRefs }
}
export function canonicalPlacement(ws: Workspace, segmentId: string): Placement | undefined {
  const segment = ws.segments[segmentId],
    owner = ws.documents.find((doc) => doc.id === segment?.documentId)
  return owner?.items.find((p) => p.segmentId === segmentId && !p.reference)
}
export function conceptEntries(ws: Workspace, name: string): Segment[] {
  const target = key(name)
  return Object.values(ws.segments).filter(
    (s) =>
      key(s.title) === target ||
      namedConcepts(s).some((n) => key(n) === target) ||
      ws.documents.some(
        (doc) => doc.kind === 'concept' && doc.id === s.documentId && key(doc.title) === target,
      ),
  )
}
export function searchSegments(ws: Workspace, query: string): Segment[] {
  const tokens = key(query).match(/#?\[\[[^\]]+\]\]|\S+/g) ?? []
  return Object.values(ws.segments).filter((s) => {
    const doc = ws.documents.find((d) => d.id === s.documentId)
    const names = namedConcepts(s).map(key)
    if (doc?.kind === 'concept') names.push(key(doc.title))
    const fullText = key([s.title, s.body, doc?.title, s.source?.label, ...names].join('\n'))
    return tokens.every((token) => {
      if (!token.startsWith('#') && !token.startsWith('[[')) return fullText.includes(token)
      const name = token.replace(/^#/, '').replace(/^\[\[|\]\]$/g, '')
      return (
        names.some((concept) => concept === name || concept.startsWith(name + '/')) || key(s.title) === name
      )
    })
  })
}
/** Compact each group into a column. Weighted suggestions change nearby ordering without mutating markdown order. */
export function autoLayout(
  ws: Workspace,
  documentId: string,
  suggestions: LayoutEdge[] = [],
  cardHeights: CardHeights = {},
): Workspace {
  const doc = getDocument(ws, documentId),
    edges = [...suggestions, ...plugins.edges(ws, doc)]
  const pending = grouped(doc.items),
    positions = new Map<string, Position>()
  let last: Placement[] = []
  const heights = [55, 55, 55]
  while (pending.length) {
    let best = 0,
      highest = 0
    for (let i = 0; i < pending.length && edges.length; i++) {
      const weight = edges.reduce(
        (sum, e) =>
          sum +
          ((last.some((p) => p.segmentId === e.a) && pending[i].some((p) => p.segmentId === e.b)) ||
          (last.some((p) => p.segmentId === e.b) && pending[i].some((p) => p.segmentId === e.a))
            ? e.weight
            : 0),
        0,
      )
      if (weight > highest) {
        highest = weight
        best = i
      }
    }
    const group = pending.splice(best, 1)[0],
      col = heights.indexOf(Math.min(...heights))
    for (const p of group) {
      positions.set(p.id, { x: 35 + col * 328, y: heights[col] })
      heights[col] += cardHeight(p, cardHeights) + stackGap
    }
    heights[col] += 50
    last = group
  }
  return replaceDocument(ws, { ...doc, items: doc.items.map((p) => ({ ...p, ...positions.get(p.id)! })) })
}
export { emptyWorkspace }
