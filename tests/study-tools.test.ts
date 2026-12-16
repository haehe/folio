import test from 'node:test'
import assert from 'node:assert/strict'
import {
  addDeck,
  addFlashcard,
  addSchedule,
  applySrs,
  charLength,
  clampFlashcardText,
  completeSchedule,
  dueFlashcards,
  dueSchedules,
  emptyWorkspace,
  flashcardSummary,
  FLASHCARD_MAX_CHARS,
  parseWorkspace,
  rateFlashcard,
  removeDeck,
  removeSchedule,
  schedulePayload,
  serializeWorkspace,
  snoozeSchedule,
  sortSchedules,
  SNIPPET_MAX_CHARS,
  toLocalIso,
  truncateChars,
  updateFlashcard,
  type Flashcard,
} from '../src/core'
import { nextDueFlashcard } from '../src/core/workspace'

const ISO_OFFSET = /(?:Z|[+-]\d{2}:\d{2})$/
const SEED_TIME = '2026-12-16T11:00:00.000+08:00'

function fixedCard(overrides: Partial<Flashcard> = {}): Flashcard {
  return {
    id: 'card-x',
    deckId: 'deck-x',
    front: 'front',
    hint: 'hint',
    back: 'back',
    reps: 0,
    intervalDays: 0,
    ease: 2.5,
    lapses: 0,
    dueAt: SEED_TIME,
    lastReviewedAt: null,
    reviewedToday: false,
    createdAt: SEED_TIME,
    updatedAt: SEED_TIME,
    ...overrides,
  }
}

test('SM-2：good 首次复习将间隔推为 1 天、reps 递增，且 dueAt 带本地时区偏移', () => {
  const next = applySrs(fixedCard(), 'good', SEED_TIME)
  assert.equal(next.reps, 1)
  assert.equal(next.intervalDays, 1)
  assert.equal(next.reviewedToday, true)
  assert.equal(next.lastReviewedAt, SEED_TIME)
  assert.match(next.dueAt, ISO_OFFSET)
})

test('SM-2：again 记为一次 lapses 并把 reps 归零、interval 回到 1 天', () => {
  const studied = applySrs(fixedCard({ reps: 4, intervalDays: 15, ease: 2.6 }), 'again', SEED_TIME)
  assert.equal(studied.reps, 0)
  assert.equal(studied.intervalDays, 1)
  assert.equal(studied.lapses, 1)
  assert.ok(studied.ease >= 1.3)
})

test('SM-2：ease 不低于 1.3 下限', () => {
  let card = fixedCard()
  for (let i = 0; i < 12; i++) card = applySrs(card, 'again', SEED_TIME)
  assert.equal(card.ease, 1.3)
})

test('SM-2：reps=2 之后按 ease 乘性放大间隔', () => {
  let card = fixedCard()
  card = applySrs(card, 'good', SEED_TIME) // reps 0 -> 1, interval 1
  card = applySrs(card, 'good', SEED_TIME) // reps 1 -> 2, interval 6
  card = applySrs(card, 'good', SEED_TIME) // reps 2 -> 3, interval ~ round(6*ease)
  assert.ok(card.intervalDays >= 6)
  assert.equal(card.reps, 3)
})

test('300 字上限：截断保留码点计数且不切断代理对', () => {
  const long = 'a'.repeat(320)
  assert.equal(charLength(truncateChars(long, 300)), 300)
  assert.equal(truncateChars(long, 300), 'a'.repeat(300))
  const emoji = '😀'.repeat(200)
  assert.equal(charLength(clampFlashcardText(emoji)), 200)
  const mixed = '😀'.repeat(400)
  assert.equal(charLength(clampFlashcardText(mixed)), FLASHCARD_MAX_CHARS)
  assert.equal(FLASHCARD_MAX_CHARS, 300)
  assert.equal(SNIPPET_MAX_CHARS, 500)
})

test('日程排序：未完成优先，已完成沉底，按开始时间升序', () => {
  const base = emptyWorkspace()
  let ws = addSchedule(base, { title: 'later', startAt: '2026-12-16T20:00:00+08:00' })
  ws = addSchedule(ws, { title: 'earlier', startAt: '2026-12-16T09:00:00+08:00' })
  ws = addSchedule(ws, { title: 'done', startAt: '2026-12-16T08:00:00+08:00' })
  const doneId = Object.values(ws.schedules!).find((i) => i.title === 'done')!.id
  ws = completeSchedule(ws, doneId, true)
  const sorted = sortSchedules(Object.values(ws.schedules!))
  assert.deepEqual(sorted.map((i) => i.title), ['earlier', 'later', 'done'])
})

test('到期提醒：leadMinutes 提前触发，snoozedUntil 未到时抑制', () => {
  const now = new Date('2026-12-16T18:00:00+08:00')
  const item = {
    id: 'sch-1',
    title: 'meeting',
    startAt: '2026-12-16T18:20:00+08:00',
    endAt: null,
    leadMinutes: 30,
    reminderMode: 'strong' as const,
    completed: false,
    completedAt: null,
    snoozedUntil: null,
    createdAt: SEED_TIME,
    updatedAt: SEED_TIME,
  }
  assert.equal(dueSchedules([item], now).length, 1)
  const snoozed = { ...item, snoozedUntil: '2026-12-16T18:10:00+08:00' }
  assert.equal(dueSchedules([snoozed], now).length, 0)
})

test('日程时区：addSchedule 校验非法时间并保留偏移 ISO', () => {
  assert.throws(() => addSchedule(emptyWorkspace(), { title: 'x', startAt: 'not-a-date' }), /有效的开始时间/)
  const ws = addSchedule(emptyWorkspace(), { title: 'x', startAt: '2026-12-16T19:30:00+08:00' })
  const item = Object.values(ws.schedules!)[0]
  assert.match(item.startAt, ISO_OFFSET)
  assert.equal(item.reminderMode, 'normal')
})

test('flashcard summary：到期 / 逾期 / 今日已复习 / 连续天数', () => {
  const now = new Date('2026-12-16T18:00:00+08:00')
  const cards: Flashcard[] = [
    fixedCard({ id: 'c1', deckId: 'deck-x', dueAt: '2026-12-16T12:00:00+08:00', lastReviewedAt: '2026-12-16T09:00:00+08:00' }),
    fixedCard({ id: 'c2', deckId: 'deck-x', dueAt: '2026-12-10T12:00:00+08:00' }), // 逾期
    fixedCard({ id: 'c3', deckId: 'deck-x', dueAt: '2026-12-20T12:00:00+08:00' }), // 未到期
  ]
  const summary = flashcardSummary([{ id: 'deck-x', title: '数学', createdAt: SEED_TIME, updatedAt: SEED_TIME }], cards, now)
  assert.equal(summary.totalDue, 2)
  assert.equal(summary.overdueCount, 1)
  assert.equal(summary.reviewedToday, 1)
  assert.equal(summary.streakDays >= 1, true)
  assert.deepEqual(summary.decks[0], { deckId: 'deck-x', title: '数学', dueCount: 2, overdueCount: 1 })
})

test('到期闪卡选择：限定卡组与无卡返回', () => {
  const base = emptyWorkspace()
  let ws = addDeck(base, 'A')
  ws = addDeck(ws, 'B')
  const [deckA, deckB] = Object.values(ws.flashcardDecks!)
  ws = addFlashcard(ws, { deckId: deckA.id, front: 'a-q', back: 'a-a' })
  const cardId = Object.values(ws.flashcards!)[0].id
  const future = rateFlashcard(ws, cardId, 'easy')
  // 限定 A 组：已排期到未来，无到期卡片。
  assert.equal(nextDueFlashcard(future, deckA.id), undefined)
  assert.equal(nextDueFlashcard(future, deckB.id), undefined)
})

test('序列化往返：schedules 与 flashcards 仅存 .chenxi/index.json，绝不写入 Markdown', () => {
  let ws = addSchedule(emptyWorkspace(), { title: '线代第三章习题复盘', startAt: '2026-12-16T19:30:00+08:00', leadMinutes: 15, reminderMode: 'strong' })
  ws = addDeck(ws, '概率论公式卡组')
  const deckId = Object.values(ws.flashcardDecks!)[0].id
  ws = addFlashcard(ws, { deckId, front: '写出全概率公式', hint: '完备事件组', back: 'P(A)=ΣP(Bi)P(A|Bi)' })
  const files = serializeWorkspace(ws)
  const index = JSON.parse(files['.chenxi/index.json'])
  assert.ok(index.schedules && Object.keys(index.schedules).length >= 1)
  assert.ok(index.flashcardDecks && Object.keys(index.flashcardDecks).length >= 1)
  assert.ok(index.flashcards && Object.keys(index.flashcards).length >= 1)
  for (const [path, content] of Object.entries(files)) {
    if (path === '.chenxi/index.json') continue
    assert.doesNotMatch(content, /线代第三章习题复盘/)
    assert.doesNotMatch(content, /全概率公式/)
    assert.doesNotMatch(content, /完备事件组/)
  }
  const parsed = parseWorkspace(files)
  assert.deepEqual(parsed.schedules, ws.schedules)
  assert.deepEqual(parsed.flashcardDecks, ws.flashcardDecks)
  assert.deepEqual(parsed.flashcards, ws.flashcards)
})

test('往返幂等：第二次序列化与第一次一致', () => {
  let ws = addDeck(emptyWorkspace(), 'deck')
  ws = addFlashcard(ws, { deckId: Object.values(ws.flashcardDecks!)[0].id, front: 'q', back: 'a' })
  ws = addSchedule(ws, { title: 's', startAt: '2026-12-16T19:30:00+08:00' })
  const first = serializeWorkspace(ws)
  const reparsed = parseWorkspace(first)
  const second = serializeWorkspace(reparsed)
  assert.deepEqual(second, first)
})

test('删除卡组级联删除其闪卡；删除日程干净移除', () => {
  let ws = addDeck(emptyWorkspace(), 'deck')
  const deckId = Object.values(ws.flashcardDecks!)[0].id
  ws = addFlashcard(ws, { deckId, front: 'q', back: 'a' })
  assert.equal(Object.keys(ws.flashcards!).length, 1)
  ws = removeDeck(ws, deckId)
  assert.equal(ws.flashcardDecks, undefined)
  assert.equal(ws.flashcards, undefined)
  const withSchedule = addSchedule(emptyWorkspace(), { title: 's', startAt: '2026-12-16T19:30:00+08:00' })
  const id = Object.values(withSchedule.schedules!)[0].id
  const removed = removeSchedule(withSchedule, id)
  assert.equal(removed.schedules, undefined)
})

test('applySrs 排期后的 dueAt 落在未来（用于 dueFlashcards 过滤）', () => {
  const card = fixedCard()
  const rated = applySrs(card, 'good', SEED_TIME)
  assert.equal(dueFlashcards([rated], new Date(SEED_TIME)).length, 0)
})

test('schedulePayload 归一化输出带 vaultId 与 null 兜底', () => {
  const ws = addSchedule(emptyWorkspace(), { title: 's', startAt: '2026-12-16T19:30:00+08:00' })
  const item = Object.values(ws.schedules!)[0]
  const payload = schedulePayload(item, 'vlt_test')
  assert.equal(payload.vaultId, 'vlt_test')
  assert.equal(payload.kind, 'schedule')
  assert.equal(payload.endAt, null)
  assert.equal(payload.completed, false)
})

test('snoozeSchedule 将 snoozedUntil 设为未来', () => {
  const ws = addSchedule(emptyWorkspace(), { title: 's', startAt: '2026-12-16T19:30:00+08:00' })
  const id = Object.values(ws.schedules!)[0].id
  const snoozed = snoozeSchedule(ws, id, 10)
  const item = snoozed.schedules![id]
  assert.match(item.snoozedUntil!, ISO_OFFSET)
  assert.ok(new Date(item.snoozedUntil!).getTime() > Date.now() - 1000)
})

test('updateFlashcard 将文本规整到 300 字上限', () => {
  let ws = addDeck(emptyWorkspace(), 'deck')
  const deckId = Object.values(ws.flashcardDecks!)[0].id
  ws = addFlashcard(ws, { deckId, front: 'q', back: 'a' })
  const id = Object.values(ws.flashcards!)[0].id
  const updated = updateFlashcard(ws, id, { front: 'x'.repeat(400) })
  assert.equal(charLength(updated.flashcards![id].front), 300)
})

test('toLocalIso 生成带本地时区偏移的时间戳', () => {
  assert.match(toLocalIso(new Date('2026-12-16T11:00:00.000Z')), /^2026-12-1\dT\d{2}:\d{2}:\d{2}\.\d{3}[+-]\d{2}:\d{2}$/)
})
