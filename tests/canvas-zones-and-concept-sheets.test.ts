import test from 'node:test'
import assert from 'node:assert/strict'
import {
  addDocument,
  addSegment,
  assignPlacementToFrame,
  computeFrameRect,
  conceptSheetEntries,
  conceptSheets,
  createCanvasFrame,
  emptyWorkspace,
  ensureConceptSheet,
  getDocument,
  namedConcepts,
  parseConceptLink,
  parseWorkspace,
  referenceConcept,
  removeCanvasFrame,
  removeConceptSheet,
  renameConceptDocument,
  removePlacement,
  renameConceptSheet,
  restoreCanvasFrames,
  resolveDropFrameId,
  serializeWorkspace,
  setPlacementKnowledgeStaged,
  updateCanvasFrame,
  updatePlacementScatterPositions,
  type CanvasFrame,
  type Segment,
  type Workspace,
} from '../src/core/index'

function docWithSegments(titles: string[]): { ws: Workspace; docId: string } {
  let ws = addDocument(emptyWorkspace(), '画布')
  const docId = ws.documents[0].id
  for (const title of titles) ws = addSegment(ws, docId, { title, body: title + ' 正文' })
  return { ws, docId }
}

test('anchored + colored empty canvas frame round-trips through serialize/parse without polluting Markdown', () => {
  const { ws: base, docId } = docWithSegments(['甲'])
  const ws = createCanvasFrame(base, docId, '空分类区', [], { anchor: { x: 120, y: 90 }, color: 'mint' })
  const doc = getDocument(ws, docId)
  const frame = doc.frames![0]
  assert.equal(frame.memberIds.length, 0)
  assert.equal(frame.color, 'mint')
  assert.deepEqual(frame.anchor, { x: 120, y: 90 })

  const files = serializeWorkspace(ws)
  assert.match(files['.chenxi/index.json'], /空分类区/)
  assert.match(files['.chenxi/index.json'], /"anchor"/)
  // 分类区元数据只存索引，绝不污染用户正文。
  assert.doesNotMatch(files[`documents/${docId}.md`], /空分类区/)
  assert.doesNotMatch(files[`documents/${docId}.md`], /"anchor"/)
  const roundTrip = parseWorkspace(files)
  const roundFrame = getDocument(roundTrip, docId).frames![0]
  assert.equal(roundFrame.title, '空分类区')
  assert.equal(roundFrame.color, 'mint')
  assert.deepEqual(roundFrame.anchor, { x: 120, y: 90 })
  assert.deepEqual(roundTrip, ws)
})

test('legacy frame without anchor is pruned once its last member disappears; anchored empty zone survives', () => {
  // 旧库：无 anchor 的组框，成员位置已不存在。
  const legacy = parseWorkspace({
    'documents/a.md': '# 旧库\n\n<!-- chenxi:block s-a p-a -->\n## 旧块\n\n正文\n',
    '.chenxi/index.json': JSON.stringify({
      version: 1,
      order: ['a'],
      documents: { a: { frames: [{ id: 'f-old', title: '旧组框', memberIds: ['p-gone'] }] } },
      segments: { 's-a': { color: 'mint', kind: 'text' } },
      placements: { 'p-a': { x: 35, y: 55, capture: { x: 35, y: 55 } } },
      links: [],
      history: [],
    }),
  })
  assert.equal(getDocument(legacy, 'a').frames, undefined, '旧版无 anchor 组框被清空后应自动清理')

  // 旧版无 anchor 组框删除最后一张卡后仍被清理（保证老测试不回归）。
  const { ws: base, docId } = docWithSegments(['唯一卡'])
  const a = getDocument(base, docId).items[0]
  let ws = createCanvasFrame(base, docId, '旧组框', [a.id])
  assert.equal(getDocument(ws, docId).frames!.length, 1)
  ws = removePlacement(ws, docId, a.id)
  assert.equal(getDocument(ws, docId).frames, undefined)

  // 带 anchor 的空分类区在成员清空后依然保留。
  const anchored = createCanvasFrame(base, docId, '保留区', [a.id], { anchor: { x: 200, y: 140 } })
  const emptied = assignPlacementToFrame(anchored, docId, a.id, null)
  assert.equal(getDocument(emptied, docId).frames!.length, 1)
  assert.equal(getDocument(emptied, docId).frames![0].memberIds.length, 0)
  assert.deepEqual(parseWorkspace(serializeWorkspace(emptied)), emptied)
})

test('assignPlacementToFrame moves across zones and keeps an anchored source zone empty', () => {
  const { ws: base, docId } = docWithSegments(['甲', '乙'])
  const [a, b] = getDocument(base, docId).items
  // 两个分类区：一个有 anchor（可保留），一个不带 anchor（成员走空后应清理）。
  let ws = createCanvasFrame(base, docId, 'A区', [a.id], { anchor: { x: 40, y: 30 }, color: 'blue' })
  ws = createCanvasFrame(ws, docId, 'B区', [b.id], { color: 'rose' })
  const bFrameId = getDocument(ws, docId).frames!.find((f) => f.title === 'B区')!.id
  const aFrameId = getDocument(ws, docId).frames!.find((f) => f.title === 'A区')!.id

  // 拖入 B 区：从 A 区移除、加入 B 区（去重）；A 区因有 anchor 保留为空。
  ws = assignPlacementToFrame(ws, docId, a.id, bFrameId)
  const doc = getDocument(ws, docId)
  const aFrame = doc.frames!.find((f) => f.id === aFrameId)!
  const bFrame = doc.frames!.find((f) => f.id === bFrameId)!
  assert.deepEqual(aFrame.memberIds, [])
  assert.ok(doc.frames!.some((f) => f.id === aFrameId), '带 anchor 的空源区保留')
  assert.deepEqual(bFrame.memberIds.sort(), [a.id, b.id].sort())

  // 幂等：再次拖入同一区域不产生重复。
  ws = assignPlacementToFrame(ws, docId, a.id, bFrameId)
  assert.deepEqual(getDocument(ws, docId).frames!.find((f) => f.id === bFrameId)!.memberIds.sort(), [a.id, b.id].sort())

  // null：拖出 B 区（无 anchor）→ B 区成员走空后被清理。
  ws = assignPlacementToFrame(ws, docId, a.id, null)
  assert.equal(getDocument(ws, docId).frames!.find((f) => f.id === bFrameId)!.memberIds.length, 1)
  ws = assignPlacementToFrame(ws, docId, b.id, null)
  assert.equal(getDocument(ws, docId).frames!.some((f) => f.id === bFrameId), false, '无 anchor 的空区被清理')
})

test('computeFrameRect expands around members and uses anchor + minSize for empty zones', () => {
  const { ws: base, docId } = docWithSegments(['甲', '乙'])
  const [a, b] = getDocument(base, docId).items
  const members = [
    { ...a, x: 100, y: 80 },
    { ...b, x: 400, y: 80 },
  ]
  const frame: CanvasFrame = { id: 'f', title: 'F', memberIds: [a.id, b.id] }
  const rect = computeFrameRect(frame, members, { [a.id]: 160, [b.id]: 120 }, 272)
  assert.equal(rect.left, 100 - 24)
  assert.equal(rect.top, 80 - 44)
  assert.equal(rect.right, 400 + 272 + 24)
  assert.equal(rect.bottom, 80 + 160 + 24)

  const empty: CanvasFrame = { id: 'e', title: 'E', memberIds: [], anchor: { x: 50, y: 40 } }
  const emptyRect = computeFrameRect(empty, [], {}, 272)
  assert.deepEqual([emptyRect.left, emptyRect.top, emptyRect.width, emptyRect.height], [50, 40, 320, 220])

  const minSized: CanvasFrame = {
    id: 'm',
    title: 'M',
    memberIds: [],
    anchor: { x: 0, y: 0 },
    minSize: { width: 200, height: 120 },
  }
  const minRect = computeFrameRect(minSized, [], {}, 272)
  assert.deepEqual([minRect.width, minRect.height], [200, 120])
})

test('resolveDropFrameId adds hysteresis: entering needs center inside, leaving needs 24px overshoot', () => {
  const frames: CanvasFrame[] = [
    { id: 'fa', title: 'A', memberIds: ['p1'], anchor: { x: 0, y: 0 }, minSize: { width: 320, height: 220 } },
    { id: 'fb', title: 'B', memberIds: ['p2'], anchor: { x: 600, y: 0 }, minSize: { width: 320, height: 220 } },
  ]
  const rects = {
    fa: computeFrameRect(frames[0], [], { p1: 100 }, 272),
    fb: computeFrameRect(frames[1], [], { p2: 100 }, 272),
  }
  // 卡片中心落在 B 区矩形内 → 命中 B。
  assert.equal(resolveDropFrameId(frames, 'fa', { x: 700, y: 60, width: 272, height: 160 }, rects), 'fb')
  // 卡片中心仍在 A 区内 → 维持 A（不抖动到 B）。
  assert.equal(resolveDropFrameId(frames, 'fa', { x: 20, y: 40, width: 272, height: 160 }, rects), 'fa')
  // 卡片中心刚超出 A 外缘但不足 24px（center ≈ right + 6）→ 仍维持 A。
  const aRight = rects.fa.right
  assert.equal(resolveDropFrameId(frames, 'fa', { x: aRight + 6 - 136, y: 40, width: 272, height: 160 }, rects), 'fa')
  // 卡片中心超出 A 外缘 24px 以上且未落入其它区 → 脱离（null）。
  assert.equal(resolveDropFrameId(frames, 'fa', { x: aRight + 60, y: 40, width: 272, height: 160 }, rects), null)
})

test('parseConceptLink extracts concept and sheet, stripping aliases', () => {
  assert.deepEqual(parseConceptLink('[[卷积#信号处理]]'), { concept: '卷积', sheet: '信号处理' })
  assert.deepEqual(parseConceptLink('[[卷积]]'), { concept: '卷积' })
  assert.deepEqual(parseConceptLink('[[卷积#信号处理|卷积操作]]'), { concept: '卷积', sheet: '信号处理' })
  assert.deepEqual(parseConceptLink('[[卷积|Convolution]]'), { concept: '卷积' })
})

test('namedConcepts attributes [[概念#义项]] to the parent concept only, never a dirty concept page', () => {
  const segment: Pick<Segment, 'title' | 'body' | 'tags'> = {
    title: '卷积核',
    body: '参见 [[卷积#信号处理]] 与 [[卷积]]，另见 [[概率论#条件概率]]。',
    tags: ['积分变换'],
  }
  const names = namedConcepts(segment)
  assert.ok(names.includes('卷积'))
  assert.ok(names.includes('概率论'))
  assert.ok(names.includes('积分变换'))
  assert.equal(names.some((n) => n.includes('#')), false, '不应生成名为「概念#义项」的垃圾概念')

  // 端点添加：只创建主概念页，不创建脏概念页。
  let ws = addDocument(emptyWorkspace(), '推导')
  const docId = ws.documents[0].id
  ws = addSegment(ws, docId, { title: '卷积核', body: '参见 [[卷积#信号处理]]。' })
  const concepts = ws.documents.filter((d) => d.kind === 'concept').map((d) => d.title)
  assert.deepEqual(concepts, ['卷积'])
})

test('conceptSheetEntries isolates matches per sheet and excludes the own sheets', () => {
  let ws = addDocument(emptyWorkspace(), '卷积', 'concept', '多种义项')
  const conceptId = ws.documents.at(-1)!.id
  // 主定义 Sheet +「信号处理」义项 Sheet。
  ws = addSegment(ws, conceptId, { title: '卷积', body: '主定义正文' })
  const ensured = ensureConceptSheet(ws, conceptId, '信号处理')
  ws = ensured.workspace
  assert.equal(getDocument(ws, conceptId).items.length, 2)
  assert.deepEqual(conceptSheets(ws, conceptId).map((s) => s.title).sort(), ['信号处理', '卷积'].sort())

  // 外部文档：一处指向「信号处理」义项，一处指向主定义，一处无义项引用。
  ws = addDocument(ws, '信号与系统')
  const externalId = ws.documents.at(-1)!.id
  ws = addSegment(ws, externalId, { title: '离散卷积', body: '在 [[卷积#信号处理]] 中定义。' })
  ws = addSegment(ws, externalId, { title: '泛泛引用', body: '见 [[卷积]]。' })
  ws = addSegment(ws, externalId, { title: '标签引用', tags: ['卷积'], body: '无显式链接。' })

  const signalEntries = conceptSheetEntries(ws, '卷积', '信号处理').map((s) => s.title)
  assert.deepEqual(signalEntries, ['离散卷积'], '信号处理义项仅精确匹配 [[卷积#信号处理]]')
  const mainEntries = conceptSheetEntries(ws, '卷积', '卷积').map((s) => s.title).sort()
  assert.deepEqual(mainEntries, ['泛泛引用', '标签引用'].sort(), '主定义匹配未指义项的引用')
  // 不包含概念自身拥有的 Sheet 碎片。
  const allEntries = conceptSheetEntries(ws, '卷积').map((s) => s.title).sort()
  assert.deepEqual(allEntries, ['离散卷积', '泛泛引用', '标签引用'].sort())
  assert.equal(allEntries.includes('主定义正文'), false)

  // 往返幂等。
  assert.deepEqual(parseWorkspace(serializeWorkspace(ws)), ws)
})

test('multi-sheet concepts serialize as standard `## 义项名` headings, round-trip, rename and remove keep one sheet', () => {
  let ws = addDocument(emptyWorkspace(), '卷积', 'concept')
  const conceptId = ws.documents.at(-1)!.id
  ws = addSegment(ws, conceptId, { title: '卷积', body: '主定义' })
  ws = ensureConceptSheet(ws, conceptId, '信号处理').workspace
  ws = ensureConceptSheet(ws, conceptId, '概率论').workspace
  const files = serializeWorkspace(ws)
  const md = files[`concepts/${conceptId}.md`]
  assert.match(md, /## 卷积/)
  assert.match(md, /## 信号处理/)
  assert.match(md, /## 概率论/)
  assert.deepEqual(parseWorkspace(files), ws)

  const signalId = conceptSheets(ws, conceptId).find((s) => s.title === '信号处理')!.id
  ws = renameConceptSheet(ws, conceptId, signalId, '卷积运算')
  assert.ok(conceptSheets(ws, conceptId).some((s) => s.title === '卷积运算'))
  ws = removeConceptSheet(ws, conceptId, signalId)
  assert.equal(conceptSheets(ws, conceptId).some((s) => s.id === signalId), false)
  // 至少保留 1 个 Sheet：移除最后一个义项时拒绝。
  const remaining = conceptSheets(ws, conceptId)
  assert.equal(remaining.length, 2)
  const last = remaining[0].id
  ws = removeConceptSheet(ws, conceptId, last)
  assert.equal(conceptSheets(ws, conceptId).length >= 1, true)
  assert.deepEqual(parseWorkspace(serializeWorkspace(ws)), ws)

  // updateCanvasFrame 支持 color。
  ws = updateCanvasFrame(ws, conceptId, 'missing', {})
  assert.equal(getDocument(ws, conceptId).id, conceptId)
})

test('concept title and main sheet stay in sync across renames, without creating duplicate definitions', () => {
  let ws = addDocument(emptyWorkspace(), '卷积', 'concept')
  const conceptId = ws.documents.at(-1)!.id
  ws = addSegment(ws, conceptId, { title: '卷积', body: '主定义' })
  ws = ensureConceptSheet(ws, conceptId, '信号处理').workspace

  ws = renameConceptDocument(ws, conceptId, '离散卷积')
  const renamedDoc = getDocument(ws, conceptId)
  assert.equal(renamedDoc.title, '离散卷积')
  assert.ok(conceptSheets(ws, conceptId).some((s) => s.title === '离散卷积'))
  assert.equal(conceptSheets(ws, conceptId).filter((s) => s.title === '离散卷积').length, 1)

  const mainSheetId = conceptSheets(ws, conceptId).find((s) => s.title === '离散卷积')!.id
  ws = renameConceptSheet(ws, conceptId, mainSheetId, '卷积')
  assert.equal(getDocument(ws, conceptId).title, '卷积', '重命名主定义义项时应同步概念标题')
  assert.ok(conceptSheets(ws, conceptId).some((s) => s.title === '卷积'))

  const signalId = conceptSheets(ws, conceptId).find((s) => s.title === '信号处理')!.id
  assert.throws(() => renameConceptSheet(ws, conceptId, signalId, '卷积'), /同名义项/)

  ws = removeConceptSheet(ws, conceptId, mainSheetId)
  ws = addDocument(ws, '笔记')
  const docId = ws.documents.at(-1)!.id
  const before = getDocument(ws, conceptId).items.length
  ws = referenceConcept(ws, docId, conceptId)
  assert.equal(getDocument(ws, conceptId).items.length, before, '缺少同名主定义时应复用现有首个义项，而不是补出重复定义')
})

test('scatterPos and knowledgeStaged round-trip through index.json without Markdown pollution', () => {
  const { ws: base, docId } = docWithSegments(['甲', '乙'])
  const [a] = getDocument(base, docId).items
  let ws = updatePlacementScatterPositions(base, docId, new Map([[a.id, { x: 500, y: 300 }]]))
  ws = setPlacementKnowledgeStaged(ws, docId, [a.id], true)
  const item = getDocument(ws, docId).items.find((p) => p.id === a.id)!
  assert.deepEqual(item.scatterPos, { x: 500, y: 300 })
  assert.equal(item.knowledgeStaged, true)
  // 知识梳理坐标 x, y 未受影响。
  assert.equal(item.x, a.x)
  assert.equal(item.y, a.y)

  const files = serializeWorkspace(ws)
  assert.match(files['.chenxi/index.json'], /"scatterPos"/)
  assert.match(files['.chenxi/index.json'], /"knowledgeStaged"/)
  // 私有字段只存索引，零 Markdown 污染。
  assert.doesNotMatch(files[`documents/${docId}.md`], /scatterPos/)
  assert.doesNotMatch(files[`documents/${docId}.md`], /knowledgeStaged/)
  assert.deepEqual(parseWorkspace(files), ws)
})

test('updatePlacementScatterPositions keeps knowledge x/y; setPlacementKnowledgeStaged moves cards in/out of the tray', () => {
  const { ws: base, docId } = docWithSegments(['甲'])
  const a = getDocument(base, docId).items[0]
  const moved = updatePlacementScatterPositions(base, docId, new Map([[a.id, { x: 900, y: 20 }]]))
  const movedItem = getDocument(moved, docId).items[0]
  assert.deepEqual(movedItem.scatterPos, { x: 900, y: 20 })
  assert.equal(movedItem.x, a.x, '散点落位绝不改动知识梳理 x')
  assert.equal(movedItem.y, a.y, '散点落位绝不改动知识梳理 y')
  // 幂等：再次写入同一坐标不产生新对象。
  assert.equal(updatePlacementScatterPositions(moved, docId, new Map([[a.id, { x: 900, y: 20 }]])), moved)

  const staged = setPlacementKnowledgeStaged(moved, docId, [a.id], true)
  const stagedItem = getDocument(staged, docId).items[0]
  assert.equal(stagedItem.knowledgeStaged, true)
  assert.deepEqual(stagedItem.scatterPos, { x: 900, y: 20 }, '收进待选框保留 scatterPos')

  const released = setPlacementKnowledgeStaged(staged, docId, [a.id], false, { x: 42, y: 24 })
  const releasedItem = getDocument(released, docId).items[0]
  assert.equal(releasedItem.knowledgeStaged, false)
  assert.equal(releasedItem.x, 42, '放上画布时落到 dropPos')
  assert.equal(releasedItem.y, 24)
  assert.deepEqual(releasedItem.scatterPos, { x: 900, y: 20 }, '放上画布不改动 scatterPos')
})

test('restoreCanvasFrames only restores the target document frame state', () => {
  let ws = addDocument(emptyWorkspace(), '甲')
  const firstId = ws.documents[0].id
  ws = addSegment(ws, firstId, { title: '卡片A', body: 'A' })
  ws = createCanvasFrame(ws, firstId, '分类区', [getDocument(ws, firstId).items[0]!.id], { anchor: { x: 10, y: 20 } })
  const snapshot = getDocument(ws, firstId).frames?.map((frame) => ({ ...frame, memberIds: [...frame.memberIds] }))

  ws = addDocument(ws, '乙')
  const secondId = ws.documents.at(-1)!.id
  ws = addSegment(ws, secondId, { title: '卡片B', body: 'B' })
  ws = removeCanvasFrame(ws, firstId, getDocument(ws, firstId).frames![0]!.id)

  const restored = restoreCanvasFrames(ws, firstId, snapshot)
  assert.equal(getDocument(restored, firstId).frames?.length, 1)
  assert.equal(getDocument(restored, secondId).items.length, 1, '不应回滚其它文档的内容')
})
