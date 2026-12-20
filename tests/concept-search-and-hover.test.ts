import test from 'node:test'
import assert from 'node:assert/strict'
import {
  addDocument,
  addSegment,
  conceptSheets,
  editSegment,
  ensureConceptSheet,
  emptyWorkspace,
  searchConceptCandidates,
  serializeWorkspace,
  parseWorkspace,
  type Workspace,
} from '../src/core/index'

function conceptWithSheets(): { ws: Workspace; conceptId: string } {
  let ws = addDocument(emptyWorkspace(), '卷积', 'concept', '汇集不同语境下的定义。')
  const conceptId = ws.documents.at(-1)!.id
  ws = addSegment(ws, conceptId, {
    title: '卷积',
    body: '主定义第一行\n\n主定义第二行\n主定义第三行\n主定义第四行',
  })
  ws = ensureConceptSheet(ws, conceptId, '信号处理').workspace
  const signal = conceptSheets(ws, conceptId).find((s) => s.title === '信号处理')!
  ws = editSegment(ws, signal.id, { body: '信号处理义项第一行\n信号处理第二行\n信号处理第三行' })
  return { ws, conceptId }
}

test('searchConceptCandidates returns concepts and all their sheets with primary vs multi-sheet insertText', () => {
  const { ws } = conceptWithSheets()
  const all = searchConceptCandidates(ws, '')
  assert.equal(all.length, 2, '主定义 + 一个义项')
  const main = all.find((c) => c.isPrimary)!
  assert.equal(main.conceptTitle, '卷积')
  assert.equal(main.insertText, '卷积')
  assert.equal(main.sheetTitle, undefined)
  assert.deepEqual(main.previewLines, ['主定义第一行', '主定义第二行', '主定义第三行'], '只取前 3 行非空正文')

  const signalCand = all.find((c) => c.sheetTitle === '信号处理')!
  assert.equal(signalCand.isPrimary, false)
  assert.equal(signalCand.insertText, '卷积#信号处理')
  assert.deepEqual(signalCand.previewLines, ['信号处理义项第一行', '信号处理第二行', '信号处理第三行'])
})

test('searchConceptCandidates fuzzy-matches by concept name (all sheets) or sheet name (that sheet)', () => {
  const { ws } = conceptWithSheets()
  // 命中概念名：返回该概念下属全部义项（含主定义）。
  const byConcept = searchConceptCandidates(ws, '卷')
  assert.deepEqual(
    byConcept.map((c) => c.insertText).sort(),
    ['卷积', '卷积#信号处理'].sort(),
  )
  // 命中义项名：只返回该义项。
  const bySheet = searchConceptCandidates(ws, '信号')
  assert.deepEqual(bySheet.map((c) => c.insertText), ['卷积#信号处理'])
  // 无匹配：空。
  assert.deepEqual(searchConceptCandidates(ws, '不存在的概念'), [])
})

test('searchConceptCandidates results stay serialization-stable and zero Markdown pollution', () => {
  const { ws, conceptId } = conceptWithSheets()
  const files = serializeWorkspace(ws)
  assert.match(files[`concepts/${conceptId}.md`], /## 信号处理/)
  assert.deepEqual(parseWorkspace(files), ws)
})
