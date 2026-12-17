import test from 'node:test'
import assert from 'node:assert/strict'
import {
  addDocument,
  addSegment,
  autoLayout,
  canonicalPlacement,
  conceptEntries,
  createDemoWorkspace,
  detach,
  editSegment,
  emptyWorkspace,
  exportMarkdown,
  getDocument,
  magnetize,
  moveGroup,
  parseWorkspace,
  plugins,
  referenceCount,
  referenceSegment,
  removePlacement,
  searchSegments,
  serializeWorkspace,
  updatePlacement,
} from '../src/core/index'

const seed = () => createDemoWorkspace()

test('demo Markdown round trip includes sources, assets, exact outline body and original display order', () => {
  const ws = seed(),
    files = serializeWorkspace(ws)
  assert.match(files['documents/transformer.md'], /\(\.\.\/assets\/multi-head-attention\.svg\)/)
  assert.match(files['documents/transformer.md'], /<\.\.\/assets\/attention-reading\.pdf#page=1>/)
  assert.doesNotMatch(files['.chenxi/index.json'], /序列中的每个词/)
  assert.ok(files['concepts/self-attention.md'])
  assert.deepEqual(parseWorkspace(files), ws)
})

test('shared edits write only the canonical Markdown body; reference annotations remain local', () => {
  let ws = referenceSegment(seed(), 'inbox', 'scaled-dot-product')
  const id = getDocument(ws, 'inbox').items.at(-1)!.id
  ws = updatePlacement(ws, 'inbox', id, { context: '此处采用行向量约定。', slice: '归一化' })
  ws = editSegment(ws, 'scaled-dot-product', { body: '新的数学说明 $a_i$。' })
  assert.equal(referenceCount(ws, 'scaled-dot-product'), 1)
  const files = serializeWorkspace(ws)
  assert.match(files['documents/transformer.md'], /新的数学说明/)
  assert.doesNotMatch(files['documents/inbox.md'], /新的数学说明/)
  assert.match(files['documents/inbox.md'], /此处采用行向量约定/)
  assert.deepEqual(parseWorkspace(files), ws)
  assert.match(exportMarkdown(ws, 'inbox'), /新的数学说明 \$a_i\$。\n\n此处采用行向量约定。/)
  files['documents/transformer.md'] = files['documents/transformer.md'].replace('新的数学说明', '从外部编辑')
  assert.match(exportMarkdown(parseWorkspace(files), 'inbox'), /从外部编辑/)
})

test('magnetic order, logical export and Markdown source all agree; moving and detaching preserve links', () => {
  const original = seed()
  let ws = magnetize(original, 'transformer', 'p-positional-encoding', 'p-self-attention-idea', 'before')
  const doc = getDocument(ws, 'transformer')
  assert.deepEqual(
    doc.items.slice(0, 2).map((p) => p.segmentId),
    ['positional-encoding', 'self-attention-idea'],
  )
  assert.equal(doc.items[0].groupId, doc.items[1].groupId)
  assert.ok(ws.links.some((e) => e.a === 'positional-encoding' && e.b === 'self-attention-idea'))
  assert.equal(getDocument(original, 'transformer').items[0].groupId, undefined)
  const [a, b] = doc.items
  ws = moveGroup(ws, doc.id, a.id, a.x + 50, a.y + 20)
  assert.equal(getDocument(ws, doc.id).items[1].x, b.x + 50)
  assert.equal(getDocument(ws, doc.id).items[1].y, b.y + 20)
  const md = exportMarkdown(ws, doc.id)
  assert.ok(md.indexOf('## 位置编码') < md.indexOf('## 自注意力的核心思想'))
  assert.deepEqual(parseWorkspace(serializeWorkspace(ws)), ws)
  ws = detach(ws, doc.id, b.id)
  assert.equal(getDocument(ws, doc.id).items[0].groupId, undefined)
  assert.equal(getDocument(ws, doc.id).items[1].groupId, undefined)
  assert.equal(ws.history.at(-1)?.action, 'detach')
  assert.deepEqual(getDocument(ws, doc.id).items[0], getDocument(original, doc.id).items[5])
})

test('multiple source contexts aggregate at the same namespaced concept with their actual provenance', () => {
  let ws = addSegment(seed(), 'transformer', {
    title: '投影的定义',
    body: '- 与 [[代数/投影]] 有关。\n  - 子条目：$a^Tb$。',
  })
  ws = addSegment(ws, 'linear-algebra', { title: '几何解释', tags: ['代数/投影'], body: '方向分量' })
  assert.equal(ws.documents.filter((d) => d.kind === 'concept' && d.title === '代数/投影').length, 1)
  assert.deepEqual(
    conceptEntries(ws, '代数/投影').map((s) => s.documentId),
    ['transformer', 'linear-algebra'],
  )
  assert.ok(searchSegments(ws, '#代数/投影').some((s) => s.title === '几何解释'))
  assert.deepEqual(parseWorkspace(serializeWorkspace(ws)), ws)
})

test('foreign Markdown can be imported and missing references reject instead of silently discarding data', () => {
  const ws = parseWorkspace({
    'documents/other.md':
      '# 外部笔记\n\n概述\n\n## 第一段\n\n  - 子项\n\n```md\n## 不是标题\n```\n\n## 第二段\n\n尾段\n',
  })
  const doc = ws.documents[0]
  assert.equal(doc.items.length, 2)
  assert.equal(ws.segments[doc.items[0].segmentId].body, '  - 子项\n\n```md\n## 不是标题\n```')
  assert.throws(
    () =>
      parseWorkspace({ 'documents/test.md': '# Test\n\n<!-- chenxi:reference gone p-test -->\n((gone))\n' }),
    /原始块缺失/,
  )
})

test('one canonical placement remains stable across intra-document reuse and movement', () => {
  let ws = referenceSegment(seed(), 'transformer', 'self-attention-idea')
  const newPlace = getDocument(ws, 'transformer').items.at(-1)!
  ws = magnetize(ws, 'transformer', newPlace.id, 'p-self-attention-idea', 'before')
  assert.equal(canonicalPlacement(ws, newPlace.segmentId)?.id, 'p-self-attention-idea')
  assert.throws(() => removePlacement(ws, 'transformer', 'p-self-attention-idea'), /仍有引用/)
  ws = removePlacement(ws, 'transformer', newPlace.id)
  assert.deepEqual(parseWorkspace(serializeWorkspace(ws)), ws)
  assert.equal(referenceCount(ws, newPlace.segmentId), 0)
})

test('Markdown keeps nested lists, trailing spaces, multiword tags, source coordinates and user notes', () => {
  let ws = addDocument(emptyWorkspace(), '测试'),
    id = ws.documents[0].id
  ws = addSegment(ws, id, {
    title: '测试块',
    body: '- parent  \n  - child\n\n$$\na^2\n$$\n\n  ',
    tags: ['research note'],
    source: { type: 'pdf', path: 'assets/a b.pdf', page: 4, label: 'paper.pdf', rect: [0.1, 0.2, 0.5, 0.4] },
  })
  assert.deepEqual(parseWorkspace(serializeWorkspace(ws)), ws)
})

test('web source persists only in index.json without polluting Markdown bodies', () => {
  let ws = addDocument(emptyWorkspace(), '网页摘录')
  const id = ws.documents[0].id
  ws = addSegment(ws, id, {
    title: '网页片段',
    body: '来自网页的摘录。',
    source: { type: 'web', path: 'https://example.com/paper.pdf', label: 'Example Paper', page: 12 },
  })
  const files = serializeWorkspace(ws)
  assert.match(files['.chenxi/index.json'], /"type": "web"/)
  assert.doesNotMatch(files[`documents/${id}.md`], /example\.com|出处 · 第 12 页/)
  const reopened = parseWorkspace(files)
  assert.deepEqual(reopened.segments[getDocument(reopened, id).items[0].segmentId].source, {
    type: 'web',
    path: 'https://example.com/paper.pdf',
    label: 'Example Paper',
    page: 12,
  })
})

test('force providers influence the layout without reordering prose, registrations dispose cleanly', () => {
  const ws = seed(),
    doc = getDocument(ws, 'transformer')
  const dispose = plugins.registerLayoutForce(() => [
    { a: doc.items[0].segmentId, b: doc.items[5].segmentId, weight: 1 },
  ])
  try {
    const result = getDocument(autoLayout(ws, doc.id), doc.id)
    assert.deepEqual(
      result.items.map((p) => p.id),
      doc.items.map((p) => p.id),
    )
    assert.equal(result.items[5].x, 363)
  } finally {
    dispose()
  }
  assert.deepEqual(plugins.edges(ws, doc), [])
})

test('measured stacks fit the actual card heights and avoid adjacent groups after joining and splitting', async () => {
  const { canvasPositions } = await import('../src/core')
  let ws = seed()
  const doc = getDocument(ws, 'transformer')
  const heights = Object.fromEntries(doc.items.map((p, i) => [p.id, [308, 120, 245, 160, 130, 190][i]]))
  const first = doc.items[0].id,
    second = doc.items[1].id
  ws = magnetize(ws, doc.id, second, first, 'after', heights)
  const after = getDocument(ws, doc.id),
    positions = canvasPositions(after.items, heights)
  assert.equal(positions.get(second)!.y, positions.get(first)!.y + heights[first] + 5)
  function assertDisjoint(items: typeof doc.items) {
    const points = canvasPositions(items, heights)
    for (const a of items)
      for (const b of items) {
        if (a.id === b.id) continue
        const pa = points.get(a.id)!,
          pb = points.get(b.id)!
        assert.ok(
          Math.abs(pa.x - pb.x) >= 272 || pa.y + heights[a.id] <= pb.y || pb.y + heights[b.id] <= pa.y,
        )
      }
  }
  assertDisjoint(after.items)
  ws = detach(ws, doc.id, first, heights)
  assertDisjoint(getDocument(ws, doc.id).items)
})

test('literal markup anchors in user text never inject or truncate a block', () => {
  const ws = addSegment(seed(), 'inbox', {
    title: 'Markdown 示例',
    body: '复制以下两行：\n<!-- chenxi:block x y -->\n\\<!-- chenxi:tags -->\n\n<!-- chenxi:context -->\n保留正文。',
  })
  assert.deepEqual(parseWorkspace(serializeWorkspace(ws)), ws)
})

test('attached original PDF survives relocation before the first excerpt is captured', async () => {
  const { editDocument } = await import('../src/core')
  let ws = addDocument(emptyWorkspace(), '未摘录的论文')
  const id = ws.documents[0].id
  ws = editDocument(ws, id, {
    pdfSource: { type: 'pdf', path: 'assets/123abc.pdf', label: '论文.pdf', page: 2 },
  })
  assert.deepEqual(parseWorkspace(serializeWorkspace(ws)), ws)
})

test('external Markdown additions create namespaced concepts and fenced examples stay inside their sections', () => {
  const files = {
    'documents/research.md':
      '# 研究\n\n## 笔记\n\n[[研究/归一化]]\n\n```md\n<!-- chenxi:block literal sample -->\n## 示例\n```\n\n## 下一节\n\n第二节\n',
  }
  const ws = parseWorkspace(files)
  assert.equal(getDocument(ws, 'research').items.length, 2)
  assert.equal(conceptEntries(ws, '研究/归一化')[0].documentId, 'research')
  assert.ok(ws.documents.find((d) => d.title === '研究/归一化' && d.kind === 'concept'))
  assert.deepEqual(parseWorkspace(serializeWorkspace(ws)), ws)
  const edited = editSegment(ws, getDocument(ws, 'research').items[0].segmentId, { body: '```\n仍在起草' })
  assert.deepEqual(parseWorkspace(serializeWorkspace(edited)), edited)
})

test('dropping onto a card in a stack inserts at the highlighted boundary and links its new neighbors', () => {
  let ws = addDocument(emptyWorkspace(), '证明')
  const doc = ws.documents[0].id
  for (const title of ['前提', '结论', '中间步骤']) ws = addSegment(ws, doc, { title })
  const [first, last, middle] = getDocument(ws, doc).items
  const neighbors = () => ws.links.map((link) => [link.a, link.b].sort().join('/')).sort()
  ws = magnetize(ws, doc, last.id, first.id, 'after')
  assert.deepEqual(neighbors(), [[first.segmentId, last.segmentId].sort().join('/')])
  ws = magnetize(ws, doc, middle.id, last.id, 'before')
  assert.deepEqual(
    getDocument(ws, doc).items.map((p) => p.id),
    [first.id, middle.id, last.id],
  )
  const expected = [
    [first.segmentId, last.segmentId],
    [first.segmentId, middle.segmentId],
    [middle.segmentId, last.segmentId],
  ]
  assert.deepEqual(neighbors(), expected.map((pair) => pair.sort().join('/')).sort())
  assert.deepEqual(parseWorkspace(serializeWorkspace(ws)), ws)
})

test('tag and wikilink searches find the same cross-document sources, including child namespaces', () => {
  let ws = addSegment(seed(), 'inbox', { title: '方法一', body: '[[工具/线性模型]]' })
  ws = addSegment(ws, 'linear-algebra', { title: '方法二', tags: ['工具/线性模型'] })
  for (const query of ['#工具', '[[工具/线性模型]]', '#工具/线性模型']) {
    assert.deepEqual(
      searchSegments(ws, query)
        .map((s) => s.title)
        .sort(),
      ['方法一', '方法二'],
    )
  }
})

test('a concept dragged into a document references its own definition, creating it only once when absent', async () => {
  const { referenceConcept } = await import('../src/core')
  let ws = referenceConcept(seed(), 'inbox', 'self-attention', { x: 24, y: 91 })
  const existing = getDocument(ws, 'inbox').items.at(-1)!
  assert.equal(existing.segmentId, 'self-attention-definition')
  assert.equal(existing.reference, true)
  assert.equal(existing.x, 24)
  ws = addDocument(ws, '贝叶斯公式', 'concept', '依据观测更新先验概率。')
  const concept = ws.documents.at(-1)!
  ws = addSegment(ws, 'inbox', { title: '贝叶斯公式', body: '某篇论文的特殊情形。' })
  const mention = getDocument(ws, 'inbox').items.at(-1)!
  ws = referenceSegment(ws, concept.id, mention.segmentId)
  ws = referenceConcept(ws, 'inbox', concept.id)
  ws = referenceConcept(ws, 'transformer', concept.id)
  const definition = getDocument(ws, concept.id).items.filter((p) => !p.reference)
  assert.equal(definition.length, 1)
  const id = definition[0].segmentId
  assert.equal(ws.segments[id].body, concept.description)
  assert.equal(referenceCount(ws, id), 2)
  assert.equal(getDocument(ws, 'transformer').items.at(-1)?.segmentId, id)
  ws = editSegment(ws, id, { body: '更新后的定义。' })
  assert.match(exportMarkdown(ws, 'inbox'), /更新后的定义/)
  assert.equal(ws.segments[mention.segmentId].body, '某篇论文的特殊情形。')
  assert.deepEqual(parseWorkspace(serializeWorkspace(ws)), ws)
})
