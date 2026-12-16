import test from 'node:test'
import assert from 'node:assert/strict'
import {
  emptyWorkspace,
  getDocument,
  serializeWorkspace,
  parseWorkspace,
  collectWorkspaceAssetPaths,
  type Source,
} from '../src/core'
import { importReading, appendClip } from '../src/folio/actions'
import { createReadingDemo } from '../src/folio/readingDemo'
import { stacks } from '../src/folio/geometry'
const pdf: Source = { type: 'pdf', path: 'assets/paper-a.pdf', label: '研究笔记.pdf', page: 1 }
const source: Source = {
  ...pdf,
  page: 42,
  rect: [0.09, 0.11, 0.6, 0.04],
  locator: { folioLines: '[[0.09,0.11,0.6,0.04]]' },
}
const excerpt = { title: '观察', kind: 'excerpt' as const, body: '保留原始文本', source }

test('同一附件重开保留已有笔记，重名的另一附件不会覆盖笔记', () => {
  const first = importReading(emptyWorkspace(), pdf)
  const next = appendClip(first.ws, first.id, excerpt, { x: 20, y: 25 })
  const same = importReading(next, { ...pdf, label: '已改名.pdf' })
  assert.equal(same.id, first.id)
  assert.equal(same.ws, next)
  const other = importReading(same.ws, { ...pdf, path: 'assets/paper-b.pdf' })
  assert.notEqual(other.id, first.id)
  assert.equal(getDocument(other.ws, other.id).title, '研究笔记 (2)')
  assert.equal(getDocument(other.ws, other.id).items.length, 0)
  assert.equal(getDocument(other.ws, first.id).items.length, 1)
})

test('普通摘录、连续拼接及页内定位信息可以跨工作台读写', () => {
  const { ws, id } = importReading(emptyWorkspace(), pdf)
  let next = appendClip(ws, id, excerpt, { x: 25, y: 10 })
  next = appendClip(next, id, excerpt, { x: 25, y: 180 }, { stream: true })
  next = appendClip(next, id, excerpt, { x: 25, y: 290 }, { stream: true })
  const parsed = parseWorkspace(serializeWorkspace(next))
  const doc = getDocument(parsed, id)
  assert.deepEqual(
    stacks(doc).map((g) => g.length),
    [1, 2],
  )
  assert.deepEqual(parsed.segments[doc.items[1].segmentId].source, source)
  assert.equal(doc.pdfStreamSession?.lastSnappedPlacementId, doc.items[2].id)
  assert.equal(doc.pdfStreamSession?.enabled, true)
  assert.deepEqual(doc.pdfSource, pdf)
  assert.ok(collectWorkspaceAssetPaths(parsed).includes(pdf.path))
})

test('普通公式框选以图文附件存储并保留回跳区域', () => {
  const { ws, id } = importReading(emptyWorkspace(), pdf)
  const cropAsset = 'assets/' + 'b'.repeat(32) + '.png'
  const meta = {
    formulaAttachment: {
      cropAsset,
      source: { pdfHash: 'a'.repeat(32), pdfPath: pdf.path, page: 42, rect: source.rect! },
    },
  }
  const next = appendClip(
    ws,
    id,
    { title: '公式', source, kind: 'image', body: '![公式](<' + cropAsset + '>)' },
    { x: 30, y: 90 },
    meta,
  )
  const saved = parseWorkspace(serializeWorkspace(next))
  const [file] = Object.values(saved.formulaAttachments || {})
  assert.equal(file.cropAsset, cropAsset)
  assert.deepEqual(file.source.rect, source.rect)
  assert.equal(file.cardId, getDocument(saved, id).items[0].segmentId)
  assert.ok(collectWorkspaceAssetPaths(saved).includes(cropAsset))
})

test('首屏示例使用可保存的真实文档和附件', () => {
  const saved = parseWorkspace(serializeWorkspace(createReadingDemo()))
  const doc = saved.documents[0]
  assert.equal(doc.pdfSource?.page, 6)
  assert.equal(stacks(doc).length, 4)
  assert.equal(doc.items.length, 5)
  const assets = collectWorkspaceAssetPaths(saved)
  assert.ok(assets.includes('assets/position-guide.pdf'))
  assert.ok(assets.includes('assets/rotation-steps.svg'))
})
