import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import {
  addDocument,
  addSegment,
  conceptSheets,
  editSegment,
  ensureConceptSheet,
  emptyWorkspace,
  getDocument,
  searchConceptCandidates,
  serializeWorkspace,
  parseWorkspace,
  type Workspace,
} from '../src/core/index'

const root = process.cwd()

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

test('concept hover preview sits in a pointer-events:none viewport portal with an immediate, timer-free close', () => {
  const css = fs.readFileSync(path.join(root, 'src/editor/editor.css'), 'utf8')
  const block = css.match(/\.concept-hover-popover\s*\{[^}]*\}/)
  assert.ok(block, '存在 .concept-hover-popover 样式块')
  assert.match(block![0], /pointer-events:\s*none/, '预览窗容器强制 pointer-events: none')

  const src = fs.readFileSync(path.join(root, 'src/editor/MarkdownContent.tsx'), 'utf8')
  assert.match(src, /createPortal/, '悬停预览通过 createPortal 挂载视口层')
  assert.match(src, /className="concept-hover-popover"/, '渲染 .concept-hover-popover 容器')
  // 严格不留存：离开即同步清除，绝不使用留存定时器。
  assert.match(src, /const leave = \(\) => setHover\(null\)/, 'onMouseLeave 立即清空预览状态')
  assert.doesNotMatch(src, /CONCEPT_HOVER_LEAVE|conceptHoverTimer|conceptPreviewTimer/, '不存在概念悬停留存定时器')
})

test('Canvas.tsx no longer has the drag-to-snap parallel confirmation popup or magnet auto-attach', () => {
  const src = fs.readFileSync(path.join(root, 'src/ui/Canvas.tsx'), 'utf8')
  assert.doesNotMatch(src, /pendingParallel/, '已彻底移除 pendingParallel 平行确认弹窗')
  assert.doesNotMatch(src, /findMagnetTarget/, '拖动卡片不再自动贴卡（findMagnetTarget 已移除）')
  assert.doesNotMatch(src, /className="pending-parallel"/)
})

test('App.goConcept ensures missing concept sheets instead of leaving [[概念#义项]] dangling', () => {
  const src = fs.readFileSync(path.join(root, 'src/App.tsx'), 'utf8')
  assert.match(src, /if \(d\) \{\s*if \(sheet\) change\(\(w\) => ensureConceptSheet\(w, d.id, sheet\)\.workspace\)/s)
  assert.match(src, /if \(sheet\) next = ensureConceptSheet\(next, createdId, sheet\)\.workspace/)
})

test('history canvas keeps the knowledge tray read-only', () => {
  const src = fs.readFileSync(path.join(root, 'src/App.tsx'), 'utf8')
  assert.match(src, /onStagePlacements=\{mode === 'history' \? undefined : stagePlacements\}/)
  assert.match(src, /onStageAll=\{mode === 'history' \? undefined : stageAllCards\}/)
  assert.match(src, /onReleaseAll=\{mode === 'history' \? undefined : releaseAllCards\}/)
  assert.match(src, /onDropStaged=\{mode === 'history' \? undefined : dropStagedCard\}/)
})
