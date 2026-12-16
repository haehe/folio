import test from 'node:test'
import assert from 'node:assert/strict'
import {
  addDocument,
  addSegment,
  addSegmentWithFormula,
  appendStreamClip,
  createFormulaAttachment,
  editSegment,
  emptyWorkspace,
  getDocument,
  locateFormulaLine,
  markFormulaOcrResult,
  mergeWorkspaces,
  moveGroup,
  parseWorkspace,
  promoteAllReadyFormulas,
  promoteFormulaAttachment,
  revertFormulaAttachment,
  serializeWorkspace,
  type FormulaAttachment,
  type Workspace,
} from '../src/core'

const CROP = 'assets/' + 'a'.repeat(32) + '.png'
const source = { pdfHash: 'h'.repeat(8), pdfPath: 'assets/paper.pdf', page: 3, rect: [0.1, 0.2, 0.3, 0.1] as [number, number, number, number] }

function streamFormulaWorkspace(): Workspace {
  let ws = addDocument(emptyWorkspace(), '论文')
  const docId = ws.documents[0].id
  return appendStreamClip(
    ws,
    docId,
    { title: '公式 · P3', body: '![](' + CROP + ')', kind: 'image', source: { type: 'pdf', path: source.pdfPath, page: 3, rect: source.rect } },
    { formulaAttachment: { source, cropAsset: CROP } },
  )
}

function attachmentFixture(body: string) {
  let ws = addDocument(emptyWorkspace(), 'D')
  const docId = ws.documents[0].id
  ws = addSegment(ws, docId, { title: '公式', body })
  const segmentId = ws.documents[0].items[0].segmentId
  const base = createFormulaAttachment(ws.segments[segmentId], CROP, source)
  const attachment: FormulaAttachment = { ...base, candidateLatex: 'x + 1', ocrStatus: 'ready' }
  ws = { ...ws, formulaAttachments: { [attachment.id]: attachment } }
  return { ws, docId, segmentId, attachment }
}

test('零 Markdown 污染：附件仅存 .chenxi/index.json，往返一致', () => {
  const ws = streamFormulaWorkspace()
  const files = serializeWorkspace(ws)
  const md = files['documents/' + ws.documents[0].id + '.md']
  assert.doesNotMatch(md, /pdfHash/)
  assert.doesNotMatch(md, /formulaAttachments/)
  assert.doesNotMatch(md, /equationTag/)
  assert.match(md, /\.\.\/assets\/a{32}\.png/)
  const index = JSON.parse(files['.chenxi/index.json'])
  assert.ok(index.formulaAttachments)
  assert.deepEqual(parseWorkspace(files), ws)
})

test('1 行 ↔ 1 行原子转正与切回原图，保留缩进与列表前缀', () => {
  const f = attachmentFixture('  - ![](' + CROP + ')')
  const promoted = promoteFormulaAttachment(f.ws, f.attachment.id)
  assert.equal(promoted.segments[f.segmentId].body, '  - $$x + 1$$')
  const fa = promoted.formulaAttachments![f.attachment.id]
  assert.equal(fa.displayMode, 'latex')
  assert.equal(fa.ocrStatus, 'confirmed')
  // 单行且无换行。
  assert.equal(promoted.segments[f.segmentId].body.includes('\n'), false)
  const reverted = revertFormulaAttachment(promoted, f.attachment.id)
  assert.equal(reverted.segments[f.segmentId].body, '  - ![](' + CROP + ')')
  assert.equal(reverted.formulaAttachments![f.attachment.id].displayMode, 'image')
})

test('appendStreamClip 与 addSegmentWithFormula 支持预先传入确定性 attachmentId', () => {
  let ws = addDocument(emptyWorkspace(), 'D')
  const docId = ws.documents[0].id
  ws = appendStreamClip(
    ws,
    docId,
    { title: '流式公式', body: '![](' + CROP + ')', kind: 'image' },
    { formulaAttachment: { source, cropAsset: CROP, attachmentId: 'fa-stream-fixed' } },
  )
  assert.ok(ws.formulaAttachments?.['fa-stream-fixed'])

  ws = addSegmentWithFormula(
    ws,
    docId,
    { title: '抽屉公式', body: '![](' + CROP + ')', kind: 'image' },
    { formulaAttachment: { source, cropAsset: CROP, attachmentId: 'fa-drawer-fixed' } },
  )
  assert.ok(ws.formulaAttachments?.['fa-drawer-fixed'])
  assert.equal(ws.formulaAttachments?.['fa-drawer-fixed']?.cropAsset, CROP)
})

test('promoteFormulaAttachment 兼容带 alt + 尖括号的图片 Markdown', () => {
  const f = attachmentFixture('![摘录图片](<' + CROP + '>)')
  const promoted = promoteFormulaAttachment(f.ws, f.attachment.id)
  assert.equal(promoted.segments[f.segmentId].body, '$$x + 1$$')
  assert.equal(promoted.formulaAttachments![f.attachment.id].displayMode, 'latex')
})

test('locateFormulaLine 兼容正文里的 ../assets 相对路径引用', () => {
  const f = attachmentFixture('![](../' + CROP + ')')
  assert.equal(locateFormulaLine(f.ws.segments[f.segmentId], f.attachment), 0)
})

test('editSegment 后公式附件锚点自动重对账', () => {
  let ws = addDocument(emptyWorkspace(), 'D')
  const docId = ws.documents[0].id
  ws = addSegment(ws, docId, { title: '公式', body: '![](' + CROP + ')' })
  const segmentId = ws.documents[0].items[0].segmentId
  const base = createFormulaAttachment(ws.segments[segmentId], CROP, source)
  ws = { ...ws, formulaAttachments: { [base.id]: base } }
  assert.equal(locateFormulaLine(ws.segments[segmentId], base), 0)

  ws = editSegment(ws, segmentId, { body: '- 前言\n![](' + CROP + ')' })
  const after = ws.formulaAttachments![base.id]
  assert.equal(locateFormulaLine(ws.segments[segmentId], after), 1)
  assert.ok(after.anchor)
})

test('editSegment 后已转正公式同步刷新 candidateLatex，避免 UI 失联', () => {
  const f = attachmentFixture('![](' + CROP + ')')
  let ws = { ...f.ws, formulaAttachments: { [f.attachment.id]: { ...f.attachment, candidateLatex: 'x + 1', ocrStatus: 'ready' } } }
  ws = promoteFormulaAttachment(ws, f.attachment.id)

  ws = editSegment(ws, f.segmentId, { body: '$$x + 2$$' })

  assert.equal(ws.formulaAttachments![f.attachment.id].candidateLatex, 'x + 2')
  assert.equal(locateFormulaLine(ws.segments[f.segmentId], ws.formulaAttachments![f.attachment.id]), 0)
})

test('promoteAllReadyFormulas 一次批量转正当前文档所有 ready 公式', () => {
  let ws = addDocument(emptyWorkspace(), 'D')
  const docId = ws.documents[0].id
  ws = addSegment(ws, docId, { title: 'A', body: '![](' + CROP + ')' })
  const a = ws.documents[0].items[0].segmentId
  ws = addSegment(ws, docId, { title: 'B', body: '![](' + CROP + ')' })
  const b = ws.documents[0].items[1].segmentId
  const fa1 = { ...createFormulaAttachment(ws.segments[a], CROP, source), candidateLatex: 'a + 1', ocrStatus: 'ready' as const }
  const fa2 = { ...createFormulaAttachment(ws.segments[b], CROP, source), candidateLatex: 'b + 1', ocrStatus: 'ready' as const }
  const fa3 = { ...createFormulaAttachment(ws.segments[b], CROP, source), candidateLatex: 'b + 2', ocrStatus: 'failed' as const }
  ws = { ...ws, formulaAttachments: { [fa1.id]: fa1, [fa2.id]: fa2, [fa3.id]: fa3 } }

  const next = promoteAllReadyFormulas(ws, docId)
  assert.equal(next.formulaAttachments![fa1.id].displayMode, 'latex')
  assert.equal(next.formulaAttachments![fa2.id].displayMode, 'latex')
  // failed 与已 latex 的不受影响。
  assert.equal(next.formulaAttachments![fa3.id].displayMode, 'image')
  assert.equal(next.segments[a].body, '$$a + 1$$')
  assert.equal(next.segments[b].body, '$$b + 1$$')
})

test('markFormulaOcrResult 通过置 ready，失败置 failed 并保持原图', () => {
  let ws = addDocument(emptyWorkspace(), 'D')
  const docId = ws.documents[0].id
  ws = addSegment(ws, docId, { title: '公式', body: '![](' + CROP + ')' })
  const segmentId = ws.documents[0].items[0].segmentId
  const base = createFormulaAttachment(ws.segments[segmentId], CROP, source)
  ws = { ...ws, formulaAttachments: { [base.id]: base } }

  ws = markFormulaOcrResult(ws, base.id, { ok: true, latex: 'y = 2x', equationTag: '2.4' })
  assert.equal(ws.formulaAttachments![base.id].ocrStatus, 'ready')
  assert.equal(ws.formulaAttachments![base.id].candidateLatex, 'y = 2x')
  assert.equal(ws.formulaAttachments![base.id].equationTag, '2.4')
  assert.equal(ws.segments[segmentId].body, '![](' + CROP + ')')

  ws = markFormulaOcrResult(ws, base.id, { ok: false })
  assert.equal(ws.formulaAttachments![base.id].ocrStatus, 'failed')
})

test('appendStreamClip 连续磁吸并更新/重置 lastSnappedPlacementId', () => {
  let ws = addDocument(emptyWorkspace(), '论文')
  const docId = ws.documents[0].id
  ws = appendStreamClip(ws, docId, { title: '公式 · P1', body: '![](' + CROP + ')', kind: 'image' })
  const p1 = getDocument(ws, docId).items.at(-1)!.id
  assert.deepEqual(getDocument(ws, docId).pdfStreamSession, { enabled: true, lastSnappedPlacementId: p1 })

  ws = appendStreamClip(ws, docId, { title: '公式 · P2', body: '![](' + CROP + ')', kind: 'image' }, { estimatedHeight: 200 })
  const doc = getDocument(ws, docId)
  const p2 = doc.items.at(-1)!.id
  assert.deepEqual(doc.pdfStreamSession, { enabled: true, lastSnappedPlacementId: p2 })
  // 两张卡片已磁吸到同一组。
  const first = doc.items.find((p) => p.id === p1)!
  const second = doc.items.find((p) => p.id === p2)!
  assert.equal(first.groupId, second.groupId)

  // 手动移动挂载点 → 优雅重置挂载点。
  ws = moveGroup(ws, docId, p2, second.x + 40, second.y)
  assert.equal(getDocument(ws, docId).pdfStreamSession!.lastSnappedPlacementId, null)
})

test('mergeWorkspaces 合并时重映射 cardId 与 lastSnappedPlacementId', () => {
  const t = '2026-12-10T00:00:00.000Z'
  const current: Workspace = {
    version: 1,
    documents: [{ id: 'doc-current', title: '已有文档', kind: 'document', description: '', items: [{ id: 'p-cur', segmentId: 's-shared', x: 10, y: 10 }], createdAt: t, updatedAt: t }],
    segments: { 's-shared': { id: 's-shared', documentId: 'doc-current', title: 's', body: 'x', tags: [], kind: 'text', color: 'mint', createdAt: t, updatedAt: t } },
    links: [],
    history: [],
  }
  const incoming: Workspace = {
    version: 1,
    documents: [{ id: 'doc-in', title: '传入文档', kind: 'document', description: '', items: [{ id: 'p-in', segmentId: 's-shared', x: 10, y: 10 }], pdfStreamSession: { enabled: true, lastSnappedPlacementId: 'p-in' }, createdAt: t, updatedAt: t }],
    segments: { 's-shared': { id: 's-shared', documentId: 'doc-in', title: '公式', body: '![](' + CROP + ')', tags: [], kind: 'image', color: 'mint', createdAt: t, updatedAt: t } },
    links: [],
    history: [],
    formulaAttachments: { 'fa-in': { id: 'fa-in', cardId: 's-shared', lineHash: 'x', source, cropAsset: CROP, ocrStatus: 'pending', displayMode: 'image', updatedAt: t } },
  }

  const merged = mergeWorkspaces(current, incoming).workspace
  const mergedFa = Object.values(merged.formulaAttachments ?? {})[0]
  assert.ok(mergedFa)
  assert.notEqual(mergedFa.cardId, 's-shared')
  assert.ok(merged.segments[mergedFa.cardId])
  const mergedDoc = merged.documents.find((d) => d.title === '传入文档')!
  assert.equal(mergedDoc.pdfStreamSession!.lastSnappedPlacementId, 'p-in')
})

test('迟到的 OCR 不得覆盖图后批注、用户替换的图片或同行其他公式', () => {
  for (const body of ['![](' + CROP + ') 留下批注', '![](' + CROP + ') ![](assets/other.png)']) {
    const f = attachmentFixture(body)
    assert.equal(promoteFormulaAttachment(f.ws, f.attachment.id), f.ws)
  }
  const f = attachmentFixture('![](' + CROP + ')')
  const changed = editSegment(f.ws, f.segmentId, { body: '![](assets/replaced.png)' })
  assert.equal(promoteFormulaAttachment(changed, f.attachment.id), changed)
  const promoted = promoteFormulaAttachment(f.ws, f.attachment.id)
  const annotated = editSegment(promoted, f.segmentId, { body: '$$x+1$$ 以及 $$y$$' })
  assert.equal(revertFormulaAttachment(annotated, f.attachment.id), annotated)
})

test('剪贴板公式粘贴至两张卡片时，原图与来源分别保留', async () => {
  const { bindPendingClipboardFormulasToSegment } = await import('../src/services/usePdfClipboard')
  let ws = addDocument(emptyWorkspace(), '论文')
  const doc = ws.documents[0].id
  const entry = { source, cropAsset: CROP, markdown: '![](' + CROP + ')', status: 'ready' as const, boundIds: [] as string[], latex: 'x+1' }
  for (const body of [entry.markdown, '$$ x+1 $$']) {
    ws = addSegment(ws, doc, { title: '引用', body })
    const id = getDocument(ws, doc).items.at(-1)!.segmentId
    ws = bindPendingClipboardFormulasToSegment(ws, id, [entry]).workspace
    assert.equal(bindPendingClipboardFormulasToSegment(ws, id, [entry]).workspace, ws)
  }
  const attachments = Object.values(ws.formulaAttachments!)
  assert.equal(attachments.length, 2)
  assert.notEqual(attachments[0].cardId, attachments[1].cardId)
  assert.deepEqual(attachments.map(a => a.displayMode), ['image', 'latex'])
  for (const a of attachments) {
    assert.deepEqual(a.source, source)
    assert.equal(a.cropAsset, CROP)
  }
})
