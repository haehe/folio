import test from 'node:test'
import assert from 'node:assert/strict'
import {
  addDocument,
  addSegment,
  createDemoWorkspace,
  documentDeleteImpact,
  emptyWorkspace,
  exportWorkspaceBundle,
  getDocument,
  mergeWorkspaces,
  parseWorkspace,
  parseWorkspaceBundle,
  referenceSegment,
  removeDocument,
  serializeWorkspace,
  type Workspace,
} from '../src/core/index'

function workspaceWith(docId: string, segId: string, placeId: string, title: string, body: string): Workspace {
  return {
    version: 1,
    documents: [
      {
        id: docId,
        title,
        kind: 'document',
        description: '',
        items: [{ id: placeId, segmentId: segId, x: 35, y: 55, capture: { x: 35, y: 55 } }],
        createdAt: '2026-01-01T00:00:00.000Z',
        updatedAt: '2026-01-01T00:00:00.000Z',
      },
    ],
    segments: {
      [segId]: {
        id: segId,
        documentId: docId,
        title: '块',
        body,
        tags: [],
        kind: 'text',
        color: 'mint',
        createdAt: '2026-01-01T00:00:00.000Z',
        updatedAt: '2026-01-01T00:00:00.000Z',
      },
    },
    links: [],
    history: [],
  }
}

test('removeDocument deletes a document, its segments, links and cross-document references', () => {
  let ws = referenceSegment(createDemoWorkspace(), 'inbox', 'scaled-dot-product')
  assert.ok(ws.links.some((l) => l.a === 'scaled-dot-product' || l.b === 'scaled-dot-product'))
  const removed = removeDocument(ws, 'transformer')
  assert.equal(removed.documents.some((d) => d.id === 'transformer'), false)
  assert.equal(removed.segments['scaled-dot-product'], undefined)
  assert.equal(getDocument(removed, 'inbox').items.some((p) => p.segmentId === 'scaled-dot-product'), false)
  assert.equal(removed.links.some((l) => l.a === 'scaled-dot-product' || l.b === 'scaled-dot-product'), false)
  assert.equal(
    removed.history.some((h) => h.documentId === 'transformer' || h.segmentId === 'scaled-dot-product'),
    false,
  )
  assert.deepEqual(parseWorkspace(serializeWorkspace(removed)), removed)
})

test('removeDocument refuses to delete the last remaining document', () => {
  const ws = addDocument(emptyWorkspace(), '唯一文档')
  assert.throws(() => removeDocument(ws, ws.documents[0].id), /至少需要保留一篇文档/)
})

test('removeDocument can delete an isolated concept page and round trips', () => {
  let ws = addDocument(emptyWorkspace(), '自注意力', 'concept', '定义')
  const conceptId = ws.documents[0].id
  ws = addSegment(ws, conceptId, { title: '自注意力', body: '定义内容' })
  ws = addDocument(ws, '普通文档')
  const removed = removeDocument(ws, conceptId)
  assert.equal(removed.documents.some((d) => d.id === conceptId), false)
  assert.equal(Object.values(removed.segments).some((s) => s.documentId === conceptId), false)
  assert.deepEqual(parseWorkspace(serializeWorkspace(removed)), removed)
})

test('documentDeleteImpact reports owned segments and external references', () => {
  const ws = referenceSegment(createDemoWorkspace(), 'inbox', 'scaled-dot-product')
  const impact = documentDeleteImpact(ws, 'transformer')
  assert.equal(impact.ownedSegments, 6)
  assert.equal(impact.externalRefs, 1)
  assert.deepEqual(documentDeleteImpact(ws, 'inbox'), { ownedSegments: 1, externalRefs: 0 })
})

test('exportWorkspaceBundle and parseWorkspaceBundle round trip the full workspace', () => {
  const ws = createDemoWorkspace()
  const raw = exportWorkspaceBundle(ws, '0.1.5')
  const { bundle, workspace, stats } = parseWorkspaceBundle(raw)
  assert.equal(bundle.format, 'folio-workspace-bundle')
  assert.equal(bundle.version, 1)
  assert.equal(bundle.appVersion, '0.1.5')
  assert.deepEqual(workspace, ws)
  assert.equal(stats.docs, ws.documents.filter((d) => d.kind === 'document').length)
  assert.equal(stats.concepts, ws.documents.filter((d) => d.kind === 'concept').length)
  assert.equal(stats.segments, Object.keys(ws.segments).length)
})

test('parseWorkspaceBundle rejects invalid JSON, format, version and file lists', () => {
  assert.throws(() => parseWorkspaceBundle('{ not json'), /JSON/)
  assert.throws(() => parseWorkspaceBundle(JSON.stringify({ format: 'other' })), /不是拾序工作区数据包/)
  assert.throws(
    () => parseWorkspaceBundle(JSON.stringify({ format: 'folio-workspace-bundle', version: 2, files: {} })),
    /版本/,
  )
  assert.throws(
    () => parseWorkspaceBundle(JSON.stringify({ format: 'folio-workspace-bundle', version: 1, files: {} })),
    /文件/,
  )
  assert.throws(
    () => parseWorkspaceBundle(JSON.stringify({ format: 'folio-workspace-bundle', version: 1, files: [] })),
    /文件清单/,
  )
})

test('parseWorkspaceBundle rejects path traversal and prototype keys', () => {
  const ok: Record<string, string> = {
    'documents/a.md': '# 甲\n\n## 块\n\n正文\n',
    '.chenxi/index.json': JSON.stringify({
      version: 1,
      order: [],
      documents: {},
      segments: {},
      placements: {},
      links: [],
      history: [],
    }),
  }
  const bundle = (files: Record<string, string>) =>
    JSON.stringify({ format: 'folio-workspace-bundle', version: 1, appVersion: 'x', exportedAt: '', files })
  assert.throws(() => parseWorkspaceBundle(bundle({ ...ok, '../evil.md': 'x' })), /路径/, '未拦截 ../')
  assert.throws(
    () => parseWorkspaceBundle(bundle({ ...ok, 'documents/evil\\name.md': 'x' })),
    /路径/,
    '未拦截反斜杠',
  )
  assert.throws(() => parseWorkspaceBundle(bundle({ ...ok, '/documents/a.md': 'x' })), /路径/, '未拦截前导斜杠')
  const withProto: Record<string, string> = { ...ok }
  Object.defineProperty(withProto, '__proto__', { value: 'x', enumerable: true, writable: true, configurable: true })
  assert.throws(() => parseWorkspaceBundle(bundle(withProto)), /路径/, '未拦截 __proto__')
})

test('mergeWorkspaces skips identical documents and aggregates same-name concepts', () => {
  const ws = createDemoWorkspace()
  const result = mergeWorkspaces(ws, createDemoWorkspace())
  assert.equal(result.skippedDocs, 4)
  assert.equal(result.addedDocs, 0)
  assert.equal(result.addedSegments, 0)
  assert.equal(result.updatedConcepts, 5)
  assert.deepEqual(result.workspace, ws)
})

test('mergeWorkspaces merges a same-name concept into the existing page without duplicating its definition', () => {
  let current = addDocument(emptyWorkspace(), '自注意力', 'concept', '定义')
  const cid = current.documents[0].id
  current = addSegment(current, cid, { title: '自注意力', body: '定义 A' })

  let incoming = addDocument(emptyWorkspace(), '自注意力', 'concept')
  const iid = incoming.documents[0].id
  incoming = addSegment(incoming, iid, { title: '自注意力', body: '定义 A' })
  incoming = addSegment(incoming, iid, { title: '补充', body: '定义 B' })

  const result = mergeWorkspaces(current, incoming)
  assert.equal(result.updatedConcepts, 1)
  assert.equal(result.addedDocs, 0)
  assert.equal(result.addedSegments, 1)
  const merged = getDocument(result.workspace, cid)
  assert.equal(merged.items.length, 2)
  const defs = Object.values(result.workspace.segments).filter((s) => s.title === '自注意力' && s.documentId === cid)
  assert.equal(defs.length, 1)
  assert.deepEqual(parseWorkspace(serializeWorkspace(result.workspace)), result.workspace)
})

test('mergeWorkspaces remaps conflicting document, segment and placement ids without dangling references', () => {
  const current = workspaceWith('doc-a', 's-a', 'p-a', '甲', 'A 内容')
  const incoming = workspaceWith('doc-a', 's-a', 'p-a', '乙', 'B 内容')
  const result = mergeWorkspaces(current, incoming)
  assert.equal(result.addedDocs, 1)
  assert.equal(result.skippedDocs, 0)
  assert.equal(result.addedSegments, 1)
  const ws = result.workspace
  assert.equal(ws.documents.length, 2)
  assert.equal(ws.documents.filter((d) => d.id === 'doc-a').length, 1)
  assert.equal(Object.keys(ws.segments).length, 2)
  for (const doc of ws.documents)
    for (const item of doc.items) assert.ok(ws.segments[item.segmentId], `悬空碎片引用 ${item.segmentId}`)
  assert.deepEqual(parseWorkspace(serializeWorkspace(ws)), ws)
})

test('mergeWorkspaces appends a brand-new document and never loses existing content', () => {
  const current = workspaceWith('doc-a', 's-a', 'p-a', '甲', 'A 内容')
  const incoming = workspaceWith('doc-b', 's-b', 'p-b', '乙', 'B 内容')
  const result = mergeWorkspaces(current, incoming)
  assert.equal(result.addedDocs, 1)
  assert.equal(result.skippedDocs, 0)
  assert.equal(result.updatedConcepts, 0)
  assert.equal(result.addedSegments, 1)
  const ws = result.workspace
  assert.equal(ws.documents.length, 2)
  assert.ok(ws.documents.find((d) => d.id === 'doc-a'))
  assert.ok(ws.segments['s-a'])
  assert.ok(ws.segments['s-b'])
  assert.deepEqual(parseWorkspace(serializeWorkspace(ws)), ws)
})

test('跳过相同文档时仍能在新文档中引用原碎片', () => {
  const local = workspaceWith('d','s','p','同一文档','正文')
  const copy = workspaceWith('d','s2','p2','同一文档','正文')
  const next = addDocument(copy, '引用集')
  const target = next.documents.find(d => d.title === '引用集')!
  const { workspace } = mergeWorkspaces(local, referenceSegment(next, target.id, 's2'))
  assert.equal(getDocument(workspace, target.id).items[0]?.segmentId, 's')
  const same = addDocument(local,'同 ID 引用集')
  const other = same.documents.find(d => d.title === '同 ID 引用集')!
  const merged = mergeWorkspaces(local, referenceSegment(same, other.id, 's'))
  assert.equal(getDocument(merged.workspace, other.id).items[0]?.segmentId,'s')
})
