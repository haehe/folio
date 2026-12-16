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
