import test from 'node:test'
import assert from 'node:assert/strict'
import {
  addDeck,
  addDocument,
  addFlashcard,
  addSchedule,
  addSegment,
  emptyWorkspace,
  exportWorkspaceBundle,
  mergeWorkspaces,
  parseWorkspaceBundle,
  serializeWorkspace,
  type Workspace,
} from '../src/core'

function baseWithSchedule(): Workspace {
  let ws = addDocument(emptyWorkspace(), '文档')
  ws = addSegment(ws, ws.documents[0].id, { title: '卡片', body: '正文' })
  ws = addSchedule(ws, { title: '线代复习', startAt: '2026-12-16T19:30:00+08:00', leadMinutes: 15, reminderMode: 'strong' })
  ws = addDeck(ws, '概率论公式卡组')
  ws = addFlashcard(ws, { deckId: Object.values(ws.flashcardDecks!)[0].id, front: '写出全概率公式', back: 'P(A)=ΣP(Bi)P(A|Bi)' })
  return ws
}

test('数据包往返：日程 / 卡组 / 闪卡随 .folio.json 完整保留', () => {
  const ws = baseWithSchedule()
  const raw = exportWorkspaceBundle(ws, '0.5.0')
  const parsed = parseWorkspaceBundle(raw)
  assert.deepEqual(Object.keys(parsed.workspace.schedules!).length >= 1, true)
  assert.deepEqual(parsed.workspace.schedules, ws.schedules)
  assert.deepEqual(parsed.workspace.flashcardDecks, ws.flashcardDecks)
  assert.deepEqual(parsed.workspace.flashcards, ws.flashcards)
  // 序列化后日程仍随索引稳定保留。
  const serialized = JSON.parse(serializeWorkspace(ws)['.chenxi/index.json'])
  assert.deepEqual(serialized.schedules, ws.schedules)
})

test('merge：导入的日程与闪卡并入，卡组 ID 冲突破重映射且闪卡跟随', () => {
  const current = baseWithSchedule()
  const incoming = baseWithSchedule()
  const merged = mergeWorkspaces(current, incoming)
  const scheduleCount = Object.keys(merged.workspace.schedules ?? {}).length
  // 同 id 日程被重映射而非丢弃。
  assert.equal(scheduleCount, Object.keys(current.schedules!).length + Object.keys(incoming.schedules!).length)
  // 卡组数量翻倍，闪卡数量翻倍且都指向现存卡组。
  assert.equal(Object.keys(merged.workspace.flashcardDecks ?? {}).length, 2)
  const cards = Object.values(merged.workspace.flashcards ?? {})
  assert.equal(cards.length, 2)
  for (const card of cards) {
    assert.ok(merged.workspace.flashcardDecks![card.deckId], '闪卡必须指向现存卡组')
  }
})

test('merge：导入闪卡指向已缺失卡组时被丢弃', () => {
  const current = baseWithSchedule()
  // 构造一份卡组缺失、仅含闪卡的导入工作区。
  const raw = JSON.stringify({
    format: 'folio-workspace-bundle',
    version: 1,
    appVersion: '0.5.0',
    exportedAt: '2026-12-16T00:00:00.000Z',
    files: {
      'documents/doc-a.md': '# A\n\n<!-- chenxi:block s-1 p-1 -->\n## T\n\nbody\n',
      '.chenxi/index.json': JSON.stringify({
        version: 1,
        order: ['doc-a'],
        documents: {},
        segments: {},
        placements: {},
        links: [],
        history: [],
        flashcards: { 'card-orphan': { id: 'card-orphan', deckId: 'deck-missing', front: 'q', hint: '', back: 'a', reps: 0, intervalDays: 0, ease: 2.5, lapses: 0, dueAt: '2026-12-16T00:00:00+08:00', lastReviewedAt: null, reviewedToday: false, createdAt: 'x', updatedAt: 'x' } },
      }),
    },
  })
  const parsed = parseWorkspaceBundle(raw)
  // 解析阶段即丢弃悬空闪卡（无对应卡组）。
  assert.equal(parsed.workspace.flashcards, undefined)
  const merged = mergeWorkspaces(current, parsed.workspace)
  assert.equal(Object.keys(merged.workspace.flashcards ?? {}).length, 1)
})

test('重复合并原库不会增加日程、卡组和闪卡', () => {
  const original = baseWithSchedule()
  const { workspace } = mergeWorkspaces(original, parseWorkspaceBundle(exportWorkspaceBundle(original, '0.5.4')).workspace)
  assert.deepEqual(workspace.schedules, original.schedules)
  assert.deepEqual(workspace.flashcardDecks, original.flashcardDecks)
  assert.deepEqual(workspace.flashcards, original.flashcards)
})

test('同 ID 文档分叉后，日程与历史顺序仍定位导入的卡片', () => {
  const original = baseWithSchedule()
  const doc = original.documents[0]
  Object.values(original.schedules!)[0].link = { documentId: doc.id, segmentId: doc.items[0].segmentId }
  const incoming = structuredClone(original)
  incoming.documents[0].description = '补充'
  const { workspace } = mergeWorkspaces(original, incoming)
  const imported = workspace.documents[1]
  assert.ok(imported)
  assert.deepEqual(Object.values(workspace.schedules!)[1].link, { documentId: imported.id, segmentId: imported.items[0].segmentId })
  assert.deepEqual(workspace.history.find(h => h.documentId === imported.id)?.order, [imported.items[0].id])
})

test('闪卡中的图片与链接随资源导出，并保留题面及页码', async () => {
  const { collectWorkspaceAssetPaths, remapWorkspaceAssetPaths } = await import('../src/core')
  const ws = baseWithSchedule()
  const card = Object.values(ws.flashcards!)[0]
  card.front = '看图 ![](<assets/figure 1.png>)'
  card.hint = '[提示](assets/paper.pdf#page=5)'
  assert.deepEqual(collectWorkspaceAssetPaths(ws), ['assets/figure 1.png', 'assets/paper.pdf'])
  const next = remapWorkspaceAssetPaths(ws, { 'assets/figure 1.png': 'assets/new.png', 'assets/paper.pdf': 'assets/new.pdf' })
  assert.equal(next.flashcards![card.id].front, '看图 ![](<assets/new.png>)')
  assert.equal(next.flashcards![card.id].hint, '[提示](assets/new.pdf#page=5)')
  assert.equal(ws.flashcards![card.id].front, '看图 ![](<assets/figure 1.png>)')
})
