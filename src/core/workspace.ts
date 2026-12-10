import {
  emptyWorkspace,
  uid,
  type CanvasFrame,
  type DerivationBlock,
  type DocumentKind,
  type HistoryAction,
  type Link,
  type LinkKind,
  type NoteDocument,
  type Placement,
  type Position,
  type RowLinkRef,
  type Segment,
  type SegmentDraft,
  type SliceAnchor,
  type Workspace,
} from './model'
import { plugins, type LayoutEdge } from './plugins'
import { anchorLine, reanchor, reanchorAnchor, slicePatch } from './slices'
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
/** 过滤组框中已不存在的成员，并清理空组框。 */
function pruneFrames(doc: NoteDocument): NoteDocument {
  if (!doc.frames?.length) return doc
  const ids = new Set(doc.items.map((p) => p.id))
  const frames = doc.frames
    .map((frame) => ({ ...frame, memberIds: frame.memberIds.filter((id) => ids.has(id)) }))
    .filter((frame) => frame.memberIds.length > 0)
  return frames.length ? { ...doc, frames } : { ...doc, frames: undefined }
}
/** 编辑源正文后，把依赖该碎片的行级溯源锚点重新定位；目标行失效则平滑降级。 */
function reanchorLinkRowRefs(links: Link[], segmentId: string, previous: Segment, updated: Segment): Link[] {
  return links.map((link) => {
    if (!link.rowRefs?.length || (link.a !== segmentId && link.b !== segmentId)) return link
    const rowRefs: RowLinkRef[] = []
    for (const ref of link.rowRefs) {
      const targetAnchor =
        link.b === segmentId ? reanchorAnchor(ref.targetAnchor, previous, updated) : ref.targetAnchor
      if (!targetAnchor) continue
      let sourceAnchor = ref.sourceAnchor
      let sourceWholeCard = ref.sourceWholeCard
      if (link.a === segmentId && !ref.sourceWholeCard && ref.sourceAnchor) {
        sourceAnchor = reanchorAnchor(ref.sourceAnchor, previous, updated)
        if (!sourceAnchor) sourceWholeCard = true
      }
      rowRefs.push({
        id: ref.id,
        targetAnchor,
        sourceWholeCard,
        ...(sourceAnchor && !sourceWholeCard ? { sourceAnchor } : {}),
      })
    }
    return rowRefs.length ? { ...link, rowRefs } : { ...link, rowRefs: undefined }
  })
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
    result.documents = result.documents.map((doc) => {
      if (!doc.items.some((item) => item.segmentId === segmentId && item.derivationBlocks?.length)) return doc
      return {
        ...doc,
        items: doc.items.map((item) => {
          if (item.segmentId !== segmentId || !item.derivationBlocks?.length) return item
          const blocks = item.derivationBlocks
            .map((block) => {
              const anchor = reanchorAnchor(block.anchor, source, updated)
              return anchor ? { ...block, anchor } : null
            })
            .filter((block): block is DerivationBlock => block !== null)
          return blocks.length ? { ...item, derivationBlocks: blocks } : { ...item, derivationBlocks: undefined }
        }),
      }
    })
    result.links = reanchorLinkRowRefs(result.links, segmentId, source, updated)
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
  patch: Partial<Pick<Placement, 'x' | 'y' | 'context' | 'slice' | 'sliceAnchor' | 'derivationBlocks'>>,
): Workspace {
  const doc = getDocument(ws, documentId)
  return replaceDocument(ws, {
    ...doc,
    items: doc.items.map((item) => {
      if (item.id !== placementId) return item
      const next = { ...item, ...patch }
      if ('slice' in patch && !('sliceAnchor' in patch)) delete next.sliceAnchor
      if ('derivationBlocks' in patch && patch.derivationBlocks === undefined) delete next.derivationBlocks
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
  const updated = pruneFrames({ ...doc, items: doc.items.filter((p) => p.id !== placementId) }),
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
    .map((doc) => pruneFrames({ ...doc, items: doc.items.filter((item) => !ownedIds.has(item.segmentId)) }))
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

// —— 画布多维关系与宣纸组框（v0.2.0） ——

/** 解析某张碎片作为「目标」时，来自各条边的行级溯源（已重新定位到当前正文行号）。 */
export interface RowRefResolution {
  refId: string
  sourceSegmentId: string
  sourceTitle: string
  sourceWholeCard: boolean
  sourceLine?: number
  targetLine: number
  /** 悬停预览要渲染的 Markdown 文本。 */
  sourcePreview: string
  /** 来源碎片的完整源正文（只读视图字段，供悬停上下文小窗逐行截取；严禁改写）。 */
  sourceBody: string
  /** 来源碎片所属文档标题（跨文档引用时用于上下文小窗顶栏展示）。 */
  sourceDocTitle?: string
}
export function rowRefsFor(ws: Workspace, targetSegmentId: string, documentId?: string): RowRefResolution[] {
  const target = ws.segments[targetSegmentId]
  if (!target) return []
  const result: RowRefResolution[] = []
  for (const link of ws.links) {
    if (documentId !== undefined && link.documentId !== documentId) continue
    if (link.b !== targetSegmentId || !link.rowRefs?.length) continue
    const source = ws.segments[link.a]
    if (!source) continue
    for (const ref of link.rowRefs) {
      const targetLine = anchorLine(target, ref.targetAnchor)
      if (targetLine === undefined) continue
      const sourceLine = ref.sourceWholeCard ? undefined : ref.sourceAnchor ? anchorLine(source, ref.sourceAnchor) : undefined
      const lineText = source.body.split('\n')[sourceLine ?? 0]
      const sourcePreview = ref.sourceWholeCard
        ? [source.title, lineText].filter(Boolean).join('\n\n')
        : (lineText ?? source.title)
      result.push({
        refId: ref.id,
        sourceSegmentId: source.id,
        sourceTitle: source.title,
        sourceWholeCard: Boolean(ref.sourceWholeCard),
        ...(sourceLine !== undefined ? { sourceLine } : {}),
        targetLine,
        sourcePreview,
        sourceBody: source.body,
        sourceDocTitle: ws.documents.find((d) => d.id === source.documentId)?.title,
      })
    }
  }
  return result
}

/** 建立或更新一条有向边 `a -> b`。同向已存在的边被合并，避免重复。 */
export function upsertCanvasLink(
  ws: Workspace,
  documentId: string,
  a: string,
  b: string,
  kind: LinkKind = 'derive',
  label?: string,
): Workspace {
  if (a === b || !ws.segments[a] || !ws.segments[b]) return ws
  const existing = ws.links.find((link) => link.a === a && link.b === b)
  if (existing) {
    const patch: Partial<Link> = { kind, documentId }
    if (label !== undefined) patch.label = label
    return { ...ws, links: ws.links.map((link) => (link === existing ? { ...link, ...patch } : link)) }
  }
  const link: Link = { id: uid('link'), a, b, kind, documentId }
  if (label !== undefined) link.label = label
  return { ...ws, links: [...ws.links, link] }
}
/** 切换连线类型或修改短注。 */
export function updateCanvasLink(
  ws: Workspace,
  a: string,
  b: string,
  patch: Partial<Pick<Link, 'kind' | 'label'>>,
): Workspace {
  return {
    ...ws,
    links: ws.links.map((link) => (link.a === a && link.b === b ? { ...link, ...patch } : link)),
  }
}
/** 删除一条有向边。 */
export function removeCanvasLink(ws: Workspace, a: string, b: string): Workspace {
  return { ...ws, links: ws.links.filter((link) => !(link.a === a && link.b === b)) }
}
/** 给一条 `source -> target` 的推导边绑定行级溯源（合并到已有边或新建 `derive` 边）。 */
export function addRowLink(
  ws: Workspace,
  documentId: string,
  sourceSegmentId: string,
  targetSegmentId: string,
  ref: Omit<RowLinkRef, 'id'> & { id?: string },
): Workspace {
  if (sourceSegmentId === targetSegmentId || !ws.segments[sourceSegmentId] || !ws.segments[targetSegmentId])
    return ws
  const rowRef: RowLinkRef = {
    id: ref.id ?? uid('row'),
    targetAnchor: ref.targetAnchor,
    sourceWholeCard: Boolean(ref.sourceWholeCard),
    ...(ref.sourceAnchor && !ref.sourceWholeCard ? { sourceAnchor: ref.sourceAnchor } : {}),
  }
  const existing = ws.links.find((link) => link.a === sourceSegmentId && link.b === targetSegmentId)
  if (existing) {
    return {
      ...ws,
      links: ws.links.map((link) =>
        link === existing
          ? {
              ...link,
              kind: link.kind ?? 'derive',
              documentId: link.documentId ?? documentId,
              rowRefs: [...(link.rowRefs ?? []), rowRef],
            }
          : link,
      ),
    }
  }
  return {
    ...ws,
    links: [
      ...ws.links,
      { id: uid('link'), a: sourceSegmentId, b: targetSegmentId, kind: 'derive', documentId, rowRefs: [rowRef] },
    ],
  }
}
/** 解除某条边上的单个行级关联。 */
export function removeRowLink(ws: Workspace, a: string, b: string, rowRefId: string): Workspace {
  return {
    ...ws,
    links: ws.links.map((link) => {
      if (link.a !== a || link.b !== b || !link.rowRefs?.length) return link
      const rowRefs = link.rowRefs.filter((ref) => ref.id !== rowRefId)
      if (rowRefs.length === link.rowRefs.length) return link
      return { ...link, rowRefs: rowRefs.length ? rowRefs : undefined }
    }),
  }
}
/** 把多张卡片打包为宣纸组框。成员同时只会属于一个组框。 */
export function createCanvasFrame(
  ws: Workspace,
  documentId: string,
  title: string,
  memberIds: string[] = [],
): Workspace {
  const doc = getDocument(ws, documentId)
  const name = title.trim()
  if (!name) throw new Error('请为组框拟一个眉题')
  const members = [...new Set(memberIds.filter((id) => doc.items.some((p) => p.id === id)))]
  const frames = (doc.frames ?? [])
    .map((frame) => ({ ...frame, memberIds: frame.memberIds.filter((id) => !members.includes(id)) }))
    .filter((frame) => frame.memberIds.length > 0)
  return replaceDocument(ws, { ...doc, frames: [...frames, { id: uid('frame'), title: name, memberIds: members }] })
}
/** 修改组框眉题、折叠态或颜色。 */
export function updateCanvasFrame(
  ws: Workspace,
  documentId: string,
  frameId: string,
  patch: Partial<Pick<CanvasFrame, 'title' | 'collapsed' | 'color'>>,
): Workspace {
  const doc = getDocument(ws, documentId)
  if (!doc.frames?.length) return ws
  if (patch.title !== undefined && !patch.title.trim()) throw new Error('请为组框拟一个眉题')
  return replaceDocument(ws, {
    ...doc,
    frames: doc.frames.map((frame) => (frame.id === frameId ? { ...frame, ...patch } : frame)),
  })
}
/** 解散组框（保留成员卡片）。 */
export function removeCanvasFrame(ws: Workspace, documentId: string, frameId: string): Workspace {
  const doc = getDocument(ws, documentId)
  if (!doc.frames?.length) return ws
  const frames = doc.frames.filter((frame) => frame.id !== frameId)
  return replaceDocument(ws, { ...doc, frames: frames.length ? frames : undefined })
}
/** 折叠 / 展开某张卡片下方的纵深子树。 */
export function togglePlacementCollapse(ws: Workspace, documentId: string, placementId: string): Workspace {
  const doc = getDocument(ws, documentId)
  return replaceDocument(ws, {
    ...doc,
    items: doc.items.map((item) => (item.id === placementId ? { ...item, collapsed: !item.collapsed } : item)),
  })
}
/** 以 `lineIndex` 为锚点，在某处出现位置中开启 / 关闭一个自由推导块。 */
export function togglePlacementDerivationBlock(
  ws: Workspace,
  documentId: string,
  placementId: string,
  lineIndex: number,
  mode: 'one-sided' | 'two-sided' = 'one-sided',
): Workspace {
  const doc = getDocument(ws, documentId)
  const placement = doc.items.find((p) => p.id === placementId)
  if (!placement) return ws
  const segment = ws.segments[placement.segmentId]
  if (!segment) return ws
  const anchor = slicePatch(segment, lineIndex).sliceAnchor
  if (!anchor) return ws
  const blocks = placement.derivationBlocks ?? []
  const targetLine = anchorLine(segment, anchor)
  const existing = blocks.findIndex((block) => anchorLine(segment, block.anchor) === targetLine)
  const next = existing >= 0 ? blocks.filter((_, i) => i !== existing) : [...blocks, { anchor, mode }]
  return replaceDocument(ws, {
    ...doc,
    items: doc.items.map((item) =>
      item.id === placementId
        ? next.length
          ? { ...item, derivationBlocks: next }
          : { ...item, derivationBlocks: undefined }
        : item,
    ),
  })
}
/** 切换某处出现位置中，一个自由推导块的「单边 / 双边」模式。 */
export function setPlacementDerivationMode(
  ws: Workspace,
  documentId: string,
  placementId: string,
  lineIndex: number,
  mode: 'one-sided' | 'two-sided',
): Workspace {
  const doc = getDocument(ws, documentId)
  const placement = doc.items.find((p) => p.id === placementId)
  if (!placement?.derivationBlocks?.length) return ws
  const segment = ws.segments[placement.segmentId]
  if (!segment) return ws
  let changed = false
  const blocks = placement.derivationBlocks.map((block) => {
    if (anchorLine(segment, block.anchor) !== lineIndex || block.mode === mode) return block
    changed = true
    return { ...block, mode }
  })
  if (!changed) return ws
  return replaceDocument(ws, {
    ...doc,
    items: doc.items.map((item) => (item.id === placementId ? { ...item, derivationBlocks: blocks } : item)),
  })
}
/** 批量落位卡片坐标（用于一键理序与平滑撤回）。 */
export function applyCanvasPositions(
  ws: Workspace,
  documentId: string,
  positions: ReadonlyMap<string, Position>,
): Workspace {
  const doc = getDocument(ws, documentId)
  return replaceDocument(ws, {
    ...doc,
    items: doc.items.map((item) => {
      const next = positions.get(item.id)
      return next ? { ...item, x: next.x, y: next.y } : item
    }),
  })
}
