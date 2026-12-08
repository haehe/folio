import test from 'node:test'
import assert from 'node:assert/strict'
import {
  addDocument,
  addRowLink,
  addSegment,
  alignParallelBlockPositions,
  applyCanvasPositions,
  computeBusRoutes,
  computeLayeredLayout,
  computeLineage,
  createCanvasFrame,
  createDemoWorkspace,
  editSegment,
  emptyWorkspace,
  getDocument,
  getSliceLine,
  localReflow,
  magnetize,
  mergeWorkspaces,
  findMagnetTarget,
  parseWorkspace,
  removeCanvasFrame,
  removeCanvasLink,
  removePlacement,
  removeRowLink,
  resolveNonOverlappingPositions,
  rowRefsFor,
  stackedGroupPositions,
  serializeWorkspace,
  slicePatch,
  togglePlacementCollapse,
  updateCanvasLink,
  upsertCanvasLink,
  type Placement,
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
        title,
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

function twoSegments() {
  let ws = addDocument(emptyWorkspace(), '推导')
  const docId = ws.documents[0].id
  ws = addSegment(ws, docId, { title: '前提', body: '- 第一行\n- 第二行\n- 第三行' })
  ws = addSegment(ws, docId, { title: '结论', body: '结论一\n结论二' })
  const doc = getDocument(ws, docId)
  const [a, b] = doc.items
  return { ws, docId, a, b }
}

function patchDocument(ws: Workspace, docId: string, edit: (doc: Workspace['documents'][number]) => Workspace['documents'][number]) {
  return {
    ...ws,
    documents: ws.documents.map((doc) => (doc.id === docId ? edit(doc) : doc)),
  }
}

function maxPathX(path: string) {
  const nums = path.match(/-?\d+/g)?.map(Number) ?? []
  const xs = nums.filter((_, index) => index % 2 === 0)
  return xs.length ? Math.max(...xs) : -Infinity
}

function dcMotorFixture() {
  let ws = addDocument(emptyWorkspace(), 'DC Motor')
  const docId = ws.documents[0].id
  const titles = [
    'model of DC motor',
    'Electrical model',
    'Mechanical model',
    'interconnection',
    'feedback interconnection',
    'Steady-state speed',
    'voltage-to-speed transfer function',
    'characteristic',
    'voltage-to-current',
    'characteristic',
    'isolated note',
  ]
  for (const title of titles) ws = addSegment(ws, docId, { title })
  const initial = getDocument(ws, docId)
  const [root, electrical, mechanical, interconnection, feedback, steady, speed, speedChar, current, currentChar, stray] = initial.items
  ws = patchDocument(ws, docId, (doc) => ({
    ...doc,
    items: doc.items.map((item) => {
      const next =
        item.id === root.id
          ? { x: 35, y: 55 }
          : item.id === electrical.id
            ? { x: 35, y: 220 }
            : item.id === mechanical.id
              ? { x: 420, y: 220 }
              : item.id === interconnection.id
                ? { x: 220, y: 405 }
                : item.id === feedback.id
                  ? { x: 560, y: 405 }
                  : item.id === steady.id
                    ? { x: 390, y: 590 }
                    : item.id === speed.id
                      ? { x: 980, y: 90 }
                      : item.id === speedChar.id
                        ? { x: 980, y: 280, groupId: 'g-speed' }
                        : item.id === current.id
                          ? { x: 980, y: 470 }
                          : item.id === currentChar.id
                            ? { x: 980, y: 660, groupId: 'g-current' }
                            : { x: 1350, y: 110 }
      const groupId = item.id === speed.id ? 'g-speed' : item.id === current.id ? 'g-current' : next.groupId
      return { ...item, ...next, ...(groupId ? { groupId } : {}) }
    }),
  }))
  const linked = [
    [root.segmentId, electrical.segmentId, 'hierarchy'],
    [root.segmentId, mechanical.segmentId, 'hierarchy'],
    [electrical.segmentId, mechanical.segmentId, 'parallel'],
    [electrical.segmentId, interconnection.segmentId, 'derive'],
    [mechanical.segmentId, interconnection.segmentId, 'derive'],
    [interconnection.segmentId, feedback.segmentId, 'parallel'],
    [feedback.segmentId, steady.segmentId, 'hierarchy'],
  ] as const
  for (const [a, b, kind] of linked) ws = upsertCanvasLink(ws, docId, a, b, kind)
  return {
    ws,
    docId,
    ids: { root, electrical, mechanical, interconnection, feedback, steady, speed, speedChar, current, currentChar, stray },
  }
}

test('typed links, row refs, frames and collapse persist only in the vault index', () => {
  const { ws: initial, docId, a, b } = twoSegments()
  let ws = upsertCanvasLink(initial, docId, a.segmentId, b.segmentId, 'derive', '特例')
  ws = addRowLink(ws, docId, a.segmentId, b.segmentId, {
    sourceAnchor: slicePatch(initial.segments[a.segmentId], 1).sliceAnchor,
    targetAnchor: slicePatch(initial.segments[b.segmentId], 0).sliceAnchor,
  })
  ws = createCanvasFrame(ws, docId, '前置方程', [a.id, b.id])
  ws = togglePlacementCollapse(ws, docId, a.id)

  const files = serializeWorkspace(ws)
  const index = files['.chenxi/index.json']
  assert.match(index, /"derive"/)
  assert.match(index, /前置方程/)
  assert.match(index, /"collapsed": true/)
  assert.doesNotMatch(files[`documents/${docId}.md`], /derive/)
  assert.doesNotMatch(files[`documents/${docId}.md`], /前置方程/)
  assert.deepEqual(parseWorkspace(files), ws)
})

test('row refs reanchor after editing the target body and degrade when the target line is removed', () => {
  const { ws: initial, docId, a, b } = twoSegments()
  const targetAnchor = slicePatch(initial.segments[b.segmentId], 0).sliceAnchor
  let ws = addRowLink(initial, docId, a.segmentId, b.segmentId, {
    sourceAnchor: slicePatch(initial.segments[a.segmentId], 1).sliceAnchor,
    targetAnchor,
  })
  const link = () => ws.links.find((l) => l.a === a.segmentId && l.b === b.segmentId)!
  assert.equal(link().rowRefs!.length, 1)

  // 在目标行前插入一行，锚点应重新定位到新索引。
  ws = editSegment(ws, b.segmentId, { body: '新增\n结论一\n结论二' })
  const ref = link().rowRefs![0]
  const asPlacement = (anchor: NonNullable<typeof ref.sourceAnchor>) =>
    ({ id: 'x', segmentId: b.segmentId, x: 0, y: 0, sliceAnchor: anchor }) as Placement
  assert.equal(getSliceLine(ws.segments[b.segmentId], asPlacement(ref.targetAnchor)), 1)

  // 删除目标行后，该行级关联被平滑清理。
  ws = editSegment(ws, b.segmentId, { body: '结论二' })
  assert.equal(link().rowRefs, undefined)
})

test('removing a placement cleans its frame membership and links', () => {
  const { ws: initial, docId, a } = twoSegments()
  let ws = createCanvasFrame(initial, docId, '仅此一张', [a.id])
  ws = upsertCanvasLink(ws, docId, a.segmentId, ws.segments[Object.keys(ws.segments)[1]].id, 'derive')
  assert.equal(getDocument(ws, docId).frames!.length, 1)
  ws = removePlacement(ws, docId, a.id)
  assert.equal(getDocument(ws, docId).frames, undefined)
  assert.equal(ws.links.some((l) => l.a === a.segmentId || l.b === a.segmentId), false)
})

test('mergeWorkspaces remaps frame member ids, link document id and preserves row refs', () => {
  const current = addDocument(emptyWorkspace(), '已有')
  const incoming = twoSegments()
  let inc = upsertCanvasLink(incoming.ws, incoming.docId, incoming.a.segmentId, incoming.b.segmentId, 'derive')
  inc = addRowLink(inc, incoming.docId, incoming.a.segmentId, incoming.b.segmentId, {
    targetAnchor: slicePatch(incoming.ws.segments[incoming.b.segmentId], 0).sliceAnchor,
    sourceWholeCard: true,
  })
  inc = createCanvasFrame(inc, incoming.docId, '组框', [incoming.a.id, incoming.b.id])

  const result = mergeWorkspaces(current, inc)
  const ws = result.workspace
  const mergedDoc = ws.documents.find((d) => d.title === '推导')!
  assert.equal(mergedDoc.frames!.length, 1)
  for (const frame of mergedDoc.frames!)
    for (const id of frame.memberIds) assert.ok(mergedDoc.items.some((item) => item.id === id))
  const link = ws.links.find((l) => l.kind === 'derive')!
  assert.equal(link.documentId, mergedDoc.id)
  assert.equal(link.rowRefs!.length, 1)
  assert.deepEqual(parseWorkspace(serializeWorkspace(ws)), ws)
})

function hierarchyFixture() {
  let ws = addDocument(emptyWorkspace(), '分层')
  const docId = ws.documents[0].id
  for (const title of ['根', '子一', '子二', '孙']) ws = addSegment(ws, docId, { title })
  const doc = getDocument(ws, docId)
  const [root, c1, c2, grand] = doc.items
  ws = upsertCanvasLink(ws, docId, root.segmentId, c1.segmentId, 'hierarchy')
  ws = upsertCanvasLink(ws, docId, root.segmentId, c2.segmentId, 'hierarchy')
  ws = upsertCanvasLink(ws, docId, c1.segmentId, grand.segmentId, 'hierarchy')
  return { ws, docId, root, c1, c2, grand }
}

test('computeLayeredLayout places parents above children and keeps siblings disjoint', () => {
  const { ws, docId, root, c1, c2, grand } = hierarchyFixture()
  const doc = getDocument(ws, docId)
  const positions = computeLayeredLayout(doc, ws.links, {})
  const rootP = positions.get(root.id)!
  const c1P = positions.get(c1.id)!
  const c2P = positions.get(c2.id)!
  const grandP = positions.get(grand.id)!
  assert.ok(rootP.y < c1P.y && rootP.y < c2P.y)
  assert.ok(c1P.y < grandP.y)
  assert.ok(
    Math.abs(c1P.x - c2P.x) >= 272 || Math.abs(c1P.y - c2P.y) >= 190,
    '兄弟卡片不应重叠',
  )
})

test('computeLayeredLayout cluster scope only moves the seeded component', () => {
  const { ws, docId, root, c1, c2, grand } = hierarchyFixture()
  let ws2 = addSegment(ws, docId, { title: '游离卡' })
  const stray = getDocument(ws2, docId).items.at(-1)!
  const doc = getDocument(ws2, docId)
  const before = new Map(doc.items.map((p) => [p.id, { x: p.x, y: p.y }]))
  const positions = computeLayeredLayout(doc, ws2.links, {}, { kind: 'cluster', seedPlacementId: root.id })
  assert.deepEqual(positions.get(stray.id), before.get(stray.id))
  assert.notDeepEqual(positions.get(root.id), before.get(root.id))
  // 簇内其它卡片也可能被理顺，但游离卡必须纹丝不动。
  assert.ok(positions.get(c1.id) && positions.get(c2.id) && positions.get(grand.id))
})

test('localReflow nudges only the anchored cluster and preserves the rest', () => {
  const { ws, docId, root } = hierarchyFixture()
  let ws2 = addSegment(ws, docId, { title: '旁观卡' })
  const stray = getDocument(ws2, docId).items.at(-1)!
  const doc = getDocument(ws2, docId)
  const positions = localReflow(doc, ws2.links, {}, root.id)
  assert.deepEqual(positions.get(stray.id), { x: stray.x, y: stray.y })
  // 簇内成员之间不允许重叠。
  const members = doc.items.filter((p) => p.id !== stray.id)
  for (const a of members)
    for (const b of members) {
      if (a.id === b.id) continue
      const pa = positions.get(a.id)!
      const pb = positions.get(b.id)!
      assert.ok(
        Math.abs(pa.x - pb.x) >= 272 || pa.y + 190 <= pb.y || pb.y + 190 <= pa.y,
        `${a.title} 与 ${b.title} 应互不重叠`,
      )
    }
})

test('computeBusRoutes shares a derive collector and routes parallel links as bezier', () => {
  const { ws, docId, c1, c2, root } = hierarchyFixture()
  let ws2 = upsertCanvasLink(ws, docId, c1.segmentId, root.segmentId, 'derive')
  ws2 = upsertCanvasLink(ws2, docId, c2.segmentId, root.segmentId, 'derive')
  ws2 = upsertCanvasLink(ws2, docId, root.segmentId, c2.segmentId, 'parallel')
  const doc = getDocument(ws2, docId)
  const positions = computeLayeredLayout(doc, ws2.links, {})
  const routes = computeBusRoutes(doc, ws2.links, {}, positions)
  const deriveRoutes = routes.filter((r) => r.kind === 'derive')
  const parallelRoutes = routes.filter((r) => r.kind === 'parallel')
  assert.equal(deriveRoutes.length, 2)
  assert.equal(parallelRoutes.length, 1)
  assert.equal(new Set(deriveRoutes.map((r) => r.labelY)).size, 1, '多条 derive 应共享汇流横梁')
  assert.equal(parallelRoutes[0].y1, parallelRoutes[0].y2, 'parallel 连线应严格水平')
  assert.ok(!parallelRoutes[0].path.includes('C'))
  assert.ok(deriveRoutes[0].path.includes('L'))
  for (const route of routes) {
    assert.ok(route.path.startsWith('M '))
    assert.ok(Number.isFinite(route.labelX) && Number.isFinite(route.labelY))
  }
})

test('computeLineage walks upstream and downstream closures and lists direct parallels', () => {
  const { ws, docId, root, c1, c2, grand } = hierarchyFixture()
  let ws2 = upsertCanvasLink(ws, docId, grand.segmentId, root.segmentId, 'derive')
  ws2 = upsertCanvasLink(ws2, docId, root.segmentId, grand.segmentId, 'parallel')
  const lineage = computeLineage(root.segmentId, ws2.links)
  assert.deepEqual(lineage.downstream.slice().sort(), [c1.segmentId, c2.segmentId, grand.segmentId].sort())
  const grandLineage = computeLineage(grand.segmentId, ws2.links)
  assert.deepEqual(grandLineage.upstream.slice().sort(), [c1.segmentId, root.segmentId].sort())
  assert.ok(lineage.parallel.includes(grand.segmentId))
})

test('old vault links without kind and frames load and round-trip unchanged', () => {
  const files = {
    'documents/a.md': '# 旧库\n\n<!-- chenxi:block s-a p-a -->\n## 旧块\n\n正文\n',
    '.chenxi/index.json': JSON.stringify({
      version: 1,
      order: ['a'],
      documents: { a: {} },
      segments: { 's-a': { color: 'mint', kind: 'text' } },
      placements: { 'p-a': { x: 35, y: 55, capture: { x: 35, y: 55 } } },
      links: [{ a: 's-a', b: 's-other' }],
      history: [],
    }),
  }
  // 悬空的旧链接会被解析器忽略，同时不丢其它内容。
  const ws = parseWorkspace(files)
  assert.equal(ws.links.length, 0)
  assert.equal(getDocument(ws, 'a').items.length, 1)
  assert.deepEqual(parseWorkspace(serializeWorkspace(ws)), ws)
})

test('canvas link update, removal and position batch are idempotent and round-trip', () => {
  const { ws, docId, a, b } = twoSegments()
  let state = upsertCanvasLink(ws, docId, a.segmentId, b.segmentId, 'derive')
  state = updateCanvasLink(state, a.segmentId, b.segmentId, { kind: 'parallel', label: '近似' })
  assert.equal(state.links.length, 1)
  assert.equal(state.links[0].kind, 'parallel')
  const positions = new Map([[a.id, { x: 100, y: 200 }]])
  state = applyCanvasPositions(state, docId, positions)
  assert.deepEqual(getDocument(state, docId).items.find((p) => p.id === a.id)!.x, 100)
  state = removeCanvasLink(state, a.segmentId, b.segmentId)
  assert.equal(state.links.length, 0)
  state = removeCanvasFrame(state, docId, '不存在')
  assert.equal(getDocument(state, docId).frames, undefined)
  assert.deepEqual(parseWorkspace(serializeWorkspace(state)), state)
})

test('computeBusRoutes draws a straight orthogonal line when endpoints are vertically aligned', () => {
  const { ws: initial, docId, a, b } = twoSegments()
  let ws = upsertCanvasLink(initial, docId, a.segmentId, b.segmentId, 'hierarchy')
  ws = applyCanvasPositions(ws, docId, new Map([[b.id, { x: initial.documents[0].items.find((p) => p.id === a.id)!.x, y: 240 }]]))
  const doc = getDocument(ws, docId)
  const positions = new Map(doc.items.map((p) => [p.id, { x: p.x, y: p.y }]))
  const route = computeBusRoutes(doc, ws.links, {}, positions).find((r) => r.kind === 'hierarchy')!
  assert.ok(route.path.startsWith('M '))
  assert.ok(!route.path.includes('Q'), '垂直对齐时应直接画直线，不应有圆角反折')
})

test('rowRefsFor resolves target and source lines and whole-card sources', () => {
  const { ws: initial, docId, a, b } = twoSegments()
  const targetAnchor = slicePatch(initial.segments[b.segmentId], 0).sliceAnchor
  let ws = addRowLink(initial, docId, a.segmentId, b.segmentId, {
    sourceAnchor: slicePatch(initial.segments[a.segmentId], 1).sliceAnchor,
    targetAnchor,
  })
  const resolved = rowRefsFor(ws, b.segmentId)
  assert.equal(resolved.length, 1)
  assert.equal(resolved[0].targetLine, 0)
  assert.equal(resolved[0].sourceLine, 1)
  assert.equal(resolved[0].sourceWholeCard, false)
  assert.match(resolved[0].sourcePreview, /第二行/)

  const whole = rowRefsFor(addRowLink(initial, docId, a.segmentId, b.segmentId, { targetAnchor, sourceWholeCard: true }), b.segmentId)
  assert.equal(whole[0].sourceWholeCard, true)
  assert.equal(whole[0].sourceLine, undefined)
})

test('parallel cards in the same cluster share the same y after layout', () => {
  let ws = addDocument(emptyWorkspace(), '平行')
  const docId = ws.documents[0].id
  ws = addSegment(ws, docId, { title: '甲' })
  ws = addSegment(ws, docId, { title: '乙' })
  const doc = getDocument(ws, docId)
  const [a, b] = doc.items
  ws = upsertCanvasLink(ws, docId, a.segmentId, b.segmentId, 'parallel')
  const positions = computeLayeredLayout(getDocument(ws, docId), ws.links, {})
  assert.equal(positions.get(a.id)!.y, positions.get(b.id)!.y)
})

test('isolated cards are placed in the periphery below relation clusters', () => {
  const { ws: hws, docId, root, c1 } = hierarchyFixture()
  let ws = addSegment(hws, docId, { title: '孤立卡' })
  const doc = getDocument(ws, docId)
  const stray = doc.items.at(-1)!
  const positions = computeLayeredLayout(doc, ws.links, {})
  const clusterMaxY = Math.max(positions.get(root.id)!.y, positions.get(c1.id)!.y)
  assert.ok(positions.get(stray.id)!.y > clusterMaxY, '孤立卡应排在关系簇下方')
})

test('a many-to-one conclusion is centered under its premise group', () => {
  let ws = addDocument(emptyWorkspace(), '汇合')
  const docId = ws.documents[0].id
  ws = addSegment(ws, docId, { title: '前提一' })
  ws = addSegment(ws, docId, { title: '前提二' })
  ws = addSegment(ws, docId, { title: '结论' })
  const doc = getDocument(ws, docId)
  const [p1, p2, concl] = doc.items
  ws = upsertCanvasLink(ws, docId, p1.segmentId, concl.segmentId, 'derive')
  ws = upsertCanvasLink(ws, docId, p2.segmentId, concl.segmentId, 'derive')
  const positions = computeLayeredLayout(getDocument(ws, docId), ws.links, {})
  const c1 = positions.get(p1.id)!
  const c2 = positions.get(p2.id)!
  const cc = positions.get(concl.id)!
  assert.ok(cc.y > c1.y && cc.y > c2.y, '结论应在前提下方')
  const conclCenter = cc.x + 272 / 2
  const premMin = Math.min(c1.x, c2.x)
  const premMax = Math.max(c1.x, c2.x) + 272
  assert.ok(conclCenter >= premMin - 1 && conclCenter <= premMax + 1, '结论应居中于前提群下方')
})

test('cluster-scope layout leaves other clusters untouched', () => {
  let ws = addDocument(emptyWorkspace(), '双簇')
  const docId = ws.documents[0].id
  for (const title of ['A1', 'A2', 'B1', 'B2']) ws = addSegment(ws, docId, { title })
  const doc = getDocument(ws, docId)
  const [a1, a2, b1, b2] = doc.items
  ws = upsertCanvasLink(ws, docId, a1.segmentId, a2.segmentId, 'hierarchy')
  ws = upsertCanvasLink(ws, docId, b1.segmentId, b2.segmentId, 'hierarchy')
  const before = new Map(doc.items.map((p) => [p.id, { x: p.x, y: p.y }]))
  const positions = computeLayeredLayout(getDocument(ws, docId), ws.links, {}, { kind: 'cluster', seedPlacementId: a1.id })
  assert.deepEqual(positions.get(b1.id), before.get(b1.id))
  assert.deepEqual(positions.get(b2.id), before.get(b2.id))
  assert.notDeepEqual(positions.get(a2.id), before.get(a2.id))
})

test('removeCanvasLink and removeRowLink remove links and row refs', () => {
  const { ws: initial, docId, a, b } = twoSegments()
  let ws = addRowLink(initial, docId, a.segmentId, b.segmentId, {
    targetAnchor: slicePatch(initial.segments[b.segmentId], 0).sliceAnchor,
    sourceWholeCard: true,
  })
  const link = ws.links.find((l) => l.a === a.segmentId && l.b === b.segmentId)!
  const refId = link.rowRefs![0].id
  ws = removeRowLink(ws, a.segmentId, b.segmentId, refId)
  assert.equal(ws.links.find((l) => l.a === a.segmentId && l.b === b.segmentId)!.rowRefs, undefined)
  ws = removeCanvasLink(ws, a.segmentId, b.segmentId)
  assert.equal(ws.links.length, 0)
})

test('parallel route stays horizontal for cards of different heights', () => {
  let ws = addDocument(emptyWorkspace(), '平行')
  const docId = ws.documents[0].id
  ws = addSegment(ws, docId, { title: '高卡' })
  ws = addSegment(ws, docId, { title: '矮卡' })
  const doc = getDocument(ws, docId)
  const [a, b] = doc.items
  ws = upsertCanvasLink(ws, docId, a.segmentId, b.segmentId, 'parallel')
  const positions = new Map([
    [a.id, { x: 35, y: 55 }],
    [b.id, { x: 363, y: 55 }],
  ])
  const heights = { [a.id]: 300, [b.id]: 120 }
  const route = computeBusRoutes(doc, ws.links, heights, positions).find((r) => r.kind === 'parallel')!
  assert.equal(route.y1, route.y2)
  assert.equal(route.y1, 115)
})

test('isolated cards of different heights never overlap in the periphery grid', () => {
  let ws = addDocument(emptyWorkspace(), '网格')
  const docId = ws.documents[0].id
  for (const title of ['a', 'b', 'c', 'd', 'e', 'f']) ws = addSegment(ws, docId, { title })
  const doc = getDocument(ws, docId)
  const items = doc.items
  const heights: Record<string, number> = {}
  items.forEach((p, i) => {
    heights[p.id] = i === 0 ? 300 : 120
  })
  const positions = computeLayeredLayout(doc, ws.links, heights, 'global')
  for (const a of items)
    for (const b of items) {
      if (a.id === b.id) continue
      const pa = positions.get(a.id)!
      const pb = positions.get(b.id)!
      const ah = heights[a.id]
      const bh = heights[b.id]
      assert.ok(
        Math.abs(pa.x - pb.x) >= 272 || pa.y + ah <= pb.y || pb.y + bh <= pa.y,
        `${a.id} 与 ${b.id} 不应重叠`,
      )
  }
})

test('stackedGroupPositions keeps grouped cards flush after height changes', () => {
  const items: Placement[] = [
    { id: 'a', segmentId: 'sa', x: 120, y: 80, groupId: 'g-1' },
    { id: 'b', segmentId: 'sb', x: 180, y: 220, groupId: 'g-1' },
  ]
  const first = stackedGroupPositions(items, { a: 120, b: 90 })
  assert.deepEqual(first.get('a'), { x: 120, y: 80 })
  assert.deepEqual(first.get('b'), { x: 120, y: 205 })
  const grown = stackedGroupPositions(items, { a: 260, b: 90 })
  assert.deepEqual(grown.get('b'), { x: 120, y: 345 })
})

test('computeBusRoutes keeps the bus channel clear of taller siblings', () => {
  let ws = addDocument(emptyWorkspace(), '通道')
  const docId = ws.documents[0].id
  ws = addSegment(ws, docId, { title: '父' })
  ws = addSegment(ws, docId, { title: '高兄弟' })
  ws = addSegment(ws, docId, { title: '子' })
  const doc = getDocument(ws, docId)
  const [parent, tallSibling, child] = doc.items
  ws = upsertCanvasLink(ws, docId, parent.segmentId, child.segmentId, 'hierarchy')
  const positions = new Map([
    [parent.id, { x: 35, y: 55 }],
    [tallSibling.id, { x: 363, y: 55 }],
    [child.id, { x: 35, y: 400 }],
  ])
  const heights = { [parent.id]: 120, [tallSibling.id]: 300, [child.id]: 120 }
  const route = computeBusRoutes(doc, ws.links, heights, positions).find((r) => r.kind === 'hierarchy')!
  assert.ok(route.labelY > 355, '横梁应在高兄弟底边下方')
  assert.ok(route.labelY < 400, '横梁应在子卡顶边上方')
})

test('computeBusRoutes ignores unrelated far-away cards when checking blockers', () => {
  let ws = addDocument(emptyWorkspace(), '无遮挡')
  const docId = ws.documents[0].id
  ws = addSegment(ws, docId, { title: '父' })
  ws = addSegment(ws, docId, { title: '子' })
  ws = addSegment(ws, docId, { title: '远处旁观卡' })
  const doc = getDocument(ws, docId)
  const [parent, child, far] = doc.items
  ws = upsertCanvasLink(ws, docId, parent.segmentId, child.segmentId, 'hierarchy')
  const positions = new Map([
    [parent.id, { x: 35, y: 55 }],
    [child.id, { x: 35, y: 345 }],
    [far.id, { x: 980, y: 200 }],
  ])
  const heights = { [parent.id]: 120, [child.id]: 120, [far.id]: 120 }
  const route = computeBusRoutes(doc, ws.links, heights, positions).find((r) => r.kind === 'hierarchy')!
  assert.ok(!route.path.includes('675'), '无关远处卡片不应把连线甩到画布右侧')
  assert.ok(!route.path.includes('Q'), '同列上下连线应保持直接垂直')
})

test('computeBusRoutes detours only around the blocking card edge, not the canvas edge', () => {
  let ws = addDocument(emptyWorkspace(), '局部绕行')
  const docId = ws.documents[0].id
  ws = addSegment(ws, docId, { title: '父' })
  ws = addSegment(ws, docId, { title: '障碍' })
  ws = addSegment(ws, docId, { title: '子' })
  const doc = getDocument(ws, docId)
  const [parent, obstacle, child] = doc.items
  ws = upsertCanvasLink(ws, docId, parent.segmentId, child.segmentId, 'hierarchy')
  const positions = new Map([
    [parent.id, { x: 35, y: 55 }],
    [obstacle.id, { x: 180, y: 190 }],
    [child.id, { x: 420, y: 355 }],
  ])
  const heights = { [parent.id]: 120, [obstacle.id]: 150, [child.id]: 120 }
  const route = computeBusRoutes(doc, ws.links, heights, positions).find((r) => r.kind === 'hierarchy')!
  assert.ok(route.path.includes('Q'), '静止时遇到真实遮挡应进行圆角绕行')
  assert.ok(route.path.includes('470'), '绕行只应贴着障碍卡右外缘')
})

test('computeBusRoutes stays simple while dragging even if a card blocks the static route', () => {
  let ws = addDocument(emptyWorkspace(), '拖动中')
  const docId = ws.documents[0].id
  ws = addSegment(ws, docId, { title: '父' })
  ws = addSegment(ws, docId, { title: '障碍' })
  ws = addSegment(ws, docId, { title: '子' })
  const doc = getDocument(ws, docId)
  const [parent, obstacle, child] = doc.items
  ws = upsertCanvasLink(ws, docId, parent.segmentId, child.segmentId, 'derive')
  const positions = new Map([
    [parent.id, { x: 35, y: 55 }],
    [obstacle.id, { x: 180, y: 200 }],
    [child.id, { x: 420, y: 365 }],
  ])
  const heights = { [parent.id]: 120, [obstacle.id]: 150, [child.id]: 120 }
  const staticRoute = computeBusRoutes(doc, ws.links, heights, positions).find((r) => r.kind === 'derive')!
  const dragRoute = computeBusRoutes(doc, ws.links, heights, positions, { isDragging: true }).find((r) => r.kind === 'derive')!
  assert.ok(maxPathX(staticRoute.path) > maxPathX(dragRoute.path), '拖动时不应保留静止态绕行外扩')
  assert.equal(dragRoute.labelY, Math.round(((55 + 120) + 365) / 2))
})

test('computeBusRoutes keeps a slightly offset parallel sibling in the same row band', () => {
  let ws = addDocument(emptyWorkspace(), '同层错位')
  const docId = ws.documents[0].id
  for (const title of ['电学模型', '机械模型', '后续结论']) ws = addSegment(ws, docId, { title })
  const doc = getDocument(ws, docId)
  const [electrical, mechanical, conclusion] = doc.items
  ws = upsertCanvasLink(ws, docId, electrical.segmentId, conclusion.segmentId, 'derive')
  const positions = new Map([
    [electrical.id, { x: 35, y: 220 }],
    [mechanical.id, { x: 363, y: 205 }],
    [conclusion.id, { x: 760, y: 520 }],
  ])
  const heights = { [electrical.id]: 190, [mechanical.id]: 265, [conclusion.id]: 150 }
  const route = computeBusRoutes(getDocument(ws, docId), ws.links, heights, positions).find((r) => r.kind === 'derive')!
  assert.ok(route.labelY > positions.get(mechanical.id)!.y + heights[mechanical.id], '横梁应落在更高平行兄弟底边下方')
  assert.ok(!route.path.includes(String(positions.get(mechanical.id)!.x + 272 + 18)), '不应被误导到机械模型右外缘绕行')
})

test('alignParallelBlockPositions keeps parallel partners level regardless of which side is dragged', () => {
  let ws = addDocument(emptyWorkspace(), '平行闭包')
  const docId = ws.documents[0].id
  for (const title of ['甲', '乙', '乙-补充']) ws = addSegment(ws, docId, { title })
  const doc = getDocument(ws, docId)
  const [a, b, bChild] = doc.items
  ws = patchDocument(ws, docId, (current) => ({
    ...current,
    items: current.items.map((item) =>
      item.id === a.id
        ? { ...item, x: 35, y: 240 }
        : item.id === b.id
          ? { ...item, x: 363, y: 120, groupId: 'g-b' }
          : { ...item, x: 363, y: 255, groupId: 'g-b' },
    ),
  }))
  ws = upsertCanvasLink(ws, docId, a.segmentId, b.segmentId, 'parallel')
  const placed = getDocument(ws, docId)
  const original = new Map(placed.items.map((item) => [item.id, { x: item.x, y: item.y }]))
  const draggedA = new Map(original)
  draggedA.set(a.id, { x: 35, y: 320 })
  const alignedFromA = alignParallelBlockPositions(placed, ws.links, draggedA, a.id)
  assert.equal(alignedFromA.get(a.id)!.y, 320)
  assert.equal(alignedFromA.get(b.id)!.y, 320)
  assert.equal(alignedFromA.get(bChild.id)!.y, 455)
  const draggedB = new Map(original)
  draggedB.set(b.id, { x: 363, y: 90 })
  draggedB.set(bChild.id, { x: 363, y: 225 })
  const alignedFromB = alignParallelBlockPositions(placed, ws.links, draggedB, b.id)
  assert.equal(alignedFromB.get(a.id)!.y, 90)
  assert.equal(alignedFromB.get(b.id)!.y, 90)
  assert.equal(alignedFromB.get(bChild.id)!.y, 225)
})

test('findMagnetTarget detects vertical splice zones and magnetize binds the stack', () => {
  let ws = addDocument(emptyWorkspace(), '上下拼接')
  const docId = ws.documents[0].id
  for (const title of ['待拼卡', '目标卡']) ws = addSegment(ws, docId, { title })
  const doc = getDocument(ws, docId)
  const [moving, target] = doc.items
  const positions = new Map([
    [moving.id, { x: 35, y: 55 }],
    [target.id, { x: 35, y: 240 }],
  ])
  const heights = { [moving.id]: 120, [target.id]: 140 }
  const beforeHit = findMagnetTarget(doc.items, positions, heights, moving.id, { x: 35, y: 135 })
  assert.deepEqual(beforeHit, { targetId: target.id, side: 'top' })
  const beforeWs = magnetize(ws, docId, moving.id, target.id, 'before', heights)
  const beforeDoc = getDocument(beforeWs, docId)
  assert.deepEqual(beforeDoc.items.map((item) => item.id), [moving.id, target.id])
  assert.equal(beforeDoc.items[0].groupId, beforeDoc.items[1].groupId)
  assert.equal(beforeDoc.items[1].y, beforeDoc.items[0].y + heights[moving.id] + 5)

  const afterHit = findMagnetTarget(doc.items, positions, heights, moving.id, { x: 35, y: 360 })
  assert.deepEqual(afterHit, { targetId: target.id, side: 'bottom' })
  const afterWs = magnetize(ws, docId, moving.id, target.id, 'after', heights)
  const afterDoc = getDocument(afterWs, docId)
  assert.deepEqual(afterDoc.items.map((item) => item.id), [target.id, moving.id])
  assert.equal(afterDoc.items[0].groupId, afterDoc.items[1].groupId)
  assert.equal(afterDoc.items[1].y, afterDoc.items[0].y + heights[target.id] + 5)
})

test('DC motor regression: layout, routing, drag mode and grouped blocks remain stable', () => {
  const { ws, docId, ids } = dcMotorFixture()
  const doc = getDocument(ws, docId)
  const heights: Record<string, number> = {
    [ids.root.id]: 150,
    [ids.electrical.id]: 190,
    [ids.mechanical.id]: 184,
    [ids.interconnection.id]: 168,
    [ids.feedback.id]: 166,
    [ids.steady.id]: 172,
    [ids.speed.id]: 214,
    [ids.speedChar.id]: 144,
    [ids.current.id]: 198,
    [ids.currentChar.id]: 152,
    [ids.stray.id]: 140,
  }
  const positions = computeLayeredLayout(doc, ws.links, heights, 'global')
  const placed = doc.items.map((item) => ({ item, pos: positions.get(item.id)! }))
  for (const a of placed)
    for (const b of placed) {
      if (a.item.id === b.item.id) continue
      const separated =
        a.pos.x + 272 <= b.pos.x ||
        b.pos.x + 272 <= a.pos.x ||
        a.pos.y + heights[a.item.id as keyof typeof heights] <= b.pos.y ||
        b.pos.y + heights[b.item.id as keyof typeof heights] <= a.pos.y
      assert.ok(separated, `${a.item.id} 与 ${b.item.id} 不应重叠`)
    }
  assert.equal(positions.get(ids.electrical.id)!.y, positions.get(ids.mechanical.id)!.y, 'parallel 子卡必须同层')
  assert.equal(positions.get(ids.interconnection.id)!.y, positions.get(ids.feedback.id)!.y, 'parallel 汇流卡必须同层')
  assert.equal(positions.get(ids.speed.id)!.x, positions.get(ids.speedChar.id)!.x, '独立拼接块应保持同列')
  assert.equal(
    positions.get(ids.speedChar.id)!.y,
    positions.get(ids.speed.id)!.y + heights[ids.speed.id] + 5,
    'groupId 成员高度变化后仍应严丝合缝',
  )
  assert.ok(positions.get(ids.speed.id)!.y > positions.get(ids.steady.id)!.y, '无关系拼接块应落在关系簇外围')
  const routes = computeBusRoutes(doc, ws.links, heights, positions)
  const maxRight = Math.max(...doc.items.map((item) => positions.get(item.id)!.x + 272))
  for (const route of routes) {
    assert.ok(maxPathX(route.path) <= maxRight + 18, `${route.a}->${route.b} 不应甩到画布最右侧`)
    assert.ok(Number.isFinite(route.labelX) && Number.isFinite(route.labelY))
  }
  const dragRoutes = computeBusRoutes(doc, ws.links, heights, positions, { isDragging: true })
  for (const route of dragRoutes) {
    assert.ok(maxPathX(route.path) <= maxRight, `${route.a}->${route.b} 拖动时不应触发大绕行`)
  }
})

test('ALAP sink pulls a rootless source branch down beside its sibling premise', () => {
  let ws = addDocument(emptyWorkspace(), '继承')
  const docId = ws.documents[0].id
  for (const title of ['源头', '中间', 'interconnection', 'Simplify', 'timescales']) ws = addSegment(ws, docId, { title })
  const doc = getDocument(ws, docId)
  const [source, mid, interconnection, simplify, timescales] = doc.items
  ws = upsertCanvasLink(ws, docId, source.segmentId, mid.segmentId, 'hierarchy')
  ws = upsertCanvasLink(ws, docId, mid.segmentId, interconnection.segmentId, 'hierarchy')
  ws = upsertCanvasLink(ws, docId, interconnection.segmentId, simplify.segmentId, 'derive')
  ws = upsertCanvasLink(ws, docId, timescales.segmentId, simplify.segmentId, 'derive')
  const positions = computeLayeredLayout(getDocument(ws, docId), ws.links, {}, 'global')
  assert.equal(positions.get(timescales.id)!.y, positions.get(interconnection.id)!.y)
  assert.ok(positions.get(timescales.id)!.y < positions.get(simplify.id)!.y)
})

test('isolated cards and groupId blocks all land below relation clusters', () => {
  let ws = addDocument(emptyWorkspace(), '散件')
  const docId = ws.documents[0].id
  for (const title of ['父', '子', '块甲', '块甲二', '散卡']) ws = addSegment(ws, docId, { title })
  const doc = getDocument(ws, docId)
  const [parent, child, blkA, blkB, stray] = doc.items
  ws = patchDocument(ws, docId, (d) => ({
    ...d,
    items: d.items.map((p) => (p.id === blkA.id ? { ...p, groupId: 'g' } : p.id === blkB.id ? { ...p, groupId: 'g' } : p)),
  }))
  ws = upsertCanvasLink(ws, docId, parent.segmentId, child.segmentId, 'hierarchy')
  const positions = computeLayeredLayout(getDocument(ws, docId), ws.links, {}, 'global')
  const clusterMaxY = Math.max(positions.get(parent.id)!.y, positions.get(child.id)!.y)
  assert.ok(positions.get(blkA.id)!.y > clusterMaxY, 'groupId 独立块应在关系簇下方')
  assert.ok(positions.get(blkB.id)!.y > clusterMaxY)
  assert.ok(positions.get(stray.id)!.y > clusterMaxY)
})

test('larger spacingScale increases horizontal gaps between isolated cards', () => {
  let ws = addDocument(emptyWorkspace(), '间距')
  const docId = ws.documents[0].id
  for (const title of ['甲', '乙']) ws = addSegment(ws, docId, { title })
  const doc = getDocument(ws, docId)
  const [a, b] = doc.items
  const tight = computeLayeredLayout(doc, ws.links, {}, 'global', 1)
  const loose = computeLayeredLayout(doc, ws.links, {}, 'global', 2)
  assert.ok(loose.get(b.id)!.x - tight.get(b.id)!.x > 20, '调大 spacingScale 应拉开水平间距')
})

test('larger spacingScale also pushes isolated blocks farther below relation clusters', () => {
  const { ws, docId } = hierarchyFixture()
  let next = addSegment(ws, docId, { title: '散件' })
  const doc = getDocument(next, docId)
  const stray = doc.items.at(-1)!
  const tight = computeLayeredLayout(doc, next.links, {}, 'global', 1)
  const loose = computeLayeredLayout(doc, next.links, {}, 'global', 2)
  assert.ok(loose.get(stray.id)!.y - tight.get(stray.id)!.y >= 80, '调大 spacingScale 应同步拉开关系簇与散件区')
})

test('resolveNonOverlappingPositions separates cards whose heights suddenly grow', () => {
  const items: Placement[] = [
    { id: 'p1', segmentId: 's1', x: 35, y: 55 },
    { id: 'p2', segmentId: 's2', x: 35, y: 120 },
    { id: 'p3', segmentId: 's3', x: 363, y: 55 },
  ]
  const base = new Map(items.map((p) => [p.id, { x: p.x, y: p.y }]))
  const heights: Record<string, number> = { p1: 300, p2: 120, p3: 120 }
  const positions = resolveNonOverlappingPositions(items, base, heights, 8, 8)
  for (const a of items)
    for (const b of items) {
      if (a.id === b.id) continue
      const pa = positions.get(a.id)!
      const pb = positions.get(b.id)!
      const ah = heights[a.id]
      const bh = heights[b.id]
      assert.ok(
        pa.x + 272 <= pb.x || pb.x + 272 <= pa.x || pa.y + ah <= pb.y || pb.y + bh <= pa.y,
        `${a.id} 与 ${b.id} 不应重叠`,
      )
    }
})

test('resolveNonOverlappingPositions keeps a widened parallel sibling on the same row', () => {
  const items: Placement[] = [
    { id: 'left', segmentId: 's-left', x: 35, y: 55 },
    { id: 'right', segmentId: 's-right', x: 307, y: 55 },
    { id: 'below', segmentId: 's-below', x: 307, y: 170 },
  ]
  const base = new Map(items.map((p) => [p.id, { x: p.x, y: p.y }]))
  const heights: Record<string, number> = { left: 300, right: 120, below: 120 }
  const positions = resolveNonOverlappingPositions(items, base, heights, 8, 8)
  assert.equal(positions.get('right')!.y, 55, '右侧平行卡被横向让位后仍应保持同一平行行')
  assert.ok(positions.get('right')!.x > 307, '右侧平行卡应继续向右让位')
  assert.ok(
    positions.get('right')!.x + 272 + 8 <= positions.get('below')!.x ||
      positions.get('below')!.x + 272 + 8 <= positions.get('right')!.x ||
      positions.get('right')!.y + heights.right + 8 <= positions.get('below')!.y ||
      positions.get('below')!.y + heights.below + 8 <= positions.get('right')!.y,
    '保持同排后，右侧平行卡与下方遮挡块仍应满足最小安全间距',
  )
})

test('findMagnetTarget rejects shallow vertical overlap and far horizontal gaps for parallel', () => {
  const items: Placement[] = [
    { id: 'm', segmentId: 'sm', x: 35, y: 55 },
    { id: 't', segmentId: 'st', x: 363, y: 100 },
  ]
  const positions = new Map(items.map((p) => [p.id, { x: p.x, y: p.y }]))
  const heights: Record<string, number> = { m: 200, t: 200 }
  assert.equal(findMagnetTarget(items, positions, heights, 'm', { x: 35, y: 250 }), undefined)
  assert.equal(findMagnetTarget(items, positions, heights, 'm', { x: 35, y: 100 }), undefined)
})
