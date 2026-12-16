import type { Flashcard, FlashcardDeck, FlashcardRating, ScheduleItem } from './model'

/**
 * 学习伴侣纯函数核心：SM-2 间隔重复排期、日程时区时间格式化与排序、
 * 300 / 500 字截断与复习摘要统计。全部为无副作用纯函数，供渲染进程与桌面协调器共用。
 */

/** 单张闪卡 `front` / `hint` / `back` 的字符上限。 */
export const FLASHCARD_MAX_CHARS = 300
/** `context.snippet` 摘录文本的字符上限。 */
export const SNIPPET_MAX_CHARS = 500

const MIN_EASE = 1.3
const DAY_MS = 86_400_000
const RATING_QUALITY: Record<FlashcardRating, number> = { again: 2, hard: 3, good: 4, easy: 5 }

/** 按 Unicode 码点计数（emoji 等代理对按 1 计），与截断保持口径一致。 */
export function charLength(text: string): number {
  return Array.from(String(text ?? '')).length
}

/** 截断到 `max` 个字符（保留纯文本 / LaTeX 原文，不做任何转义），超限追加省略号。 */
export function truncateChars(text: string, max = FLASHCARD_MAX_CHARS): string {
  const value = String(text ?? '')
  const points = Array.from(value)
  if (points.length <= max) return value
  return points.slice(0, Math.max(0, max)).join('')
}

/** 校验并规整一张闪卡的三个文本字段，确保均 ≤ 300 字符。 */
export function clampFlashcardText(text: string, max = FLASHCARD_MAX_CHARS): string {
  return truncateChars(text, max)
}

function pad(value: number): string {
  return String(Math.abs(Math.floor(value))).padStart(2, '0')
}

/** 生成带本地时区偏移的 ISO8601 时间戳，如 `2026-12-16T11:00:00.000+08:00`。 */
export function toLocalIso(date: Date = new Date()): string {
  const offsetMin = -date.getTimezoneOffset()
  const sign = offsetMin >= 0 ? '+' : '-'
  const stamp =
    `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}` +
    `T${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}.` +
    `${String(Math.abs(date.getMilliseconds())).padStart(3, '0')}`
  return `${stamp}${sign}${pad(offsetMin / 60)}:${pad(offsetMin % 60)}`
}

/** 由本地日期得到 `YYYY-MM-DD` 键（按本地时区切分天）。 */
export function localDateKey(value: string | Date): string {
  const date = value instanceof Date ? value : new Date(value)
  if (Number.isNaN(date.getTime())) return ''
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`
}

function addDays(iso: string, days: number): string {
  const date = new Date(iso)
  return toLocalIso(new Date(date.getTime() + days * DAY_MS))
}

/**
 * SM-2 间隔重复排期：依据 `again | hard | good | easy` 更新
 * `reps` / `intervalDays` / `ease` / `lapses` / `dueAt` / `lastReviewedAt` / `reviewedToday`。
 * 返回新的闪卡对象（不可变更新）。
 */
export function applySrs(card: Flashcard, rating: FlashcardRating, now: string = toLocalIso()): Flashcard {
  const quality = RATING_QUALITY[rating] ?? 4
  let ease = card.ease > 0 ? card.ease : 2.5
  ease = Math.max(MIN_EASE, ease + (0.1 - (5 - quality) * (0.08 + (5 - quality) * 0.02)))
  let reps = card.reps
  let intervalDays = card.intervalDays
  let lapses = card.lapses
  if (quality < 3) {
    reps = 0
    intervalDays = 1
    lapses += 1
  } else {
    if (reps === 0) intervalDays = 1
    else if (reps === 1) intervalDays = 6
    else intervalDays = Math.max(1, Math.round(intervalDays * ease))
    reps += 1
  }
  return {
    ...card,
    reps,
    intervalDays,
    ease,
    lapses,
    dueAt: addDays(now, intervalDays),
    lastReviewedAt: now,
    reviewedToday: true,
    updatedAt: now,
  }
}

/** 某时刻到期的闪卡（`dueAt <= now`），可选限定卡组；按到期时间升序。 */
export function dueFlashcards(cards: Flashcard[], now: Date = new Date(), deckId?: string | null): Flashcard[] {
  const at = now.getTime()
  return cards
    .filter((card) => (!deckId || card.deckId === deckId) && new Date(card.dueAt).getTime() <= at)
    .sort((a, b) => new Date(a.dueAt).getTime() - new Date(b.dueAt).getTime())
}

/** 复习摘要（对齐 Kaguya `flashcard.summary` 载荷）。 */
export interface FlashcardSummary {
  totalDue: number
  overdueCount: number
  reviewedToday: number
  streakDays: number
  decks: Array<{ deckId: string; title: string; dueCount: number; overdueCount: number }>
}

/** 逾期阈值：早于「今日 0 点」到期的算逾期。 */
function overdueThreshold(now: Date): number {
  const midnight = new Date(now)
  midnight.setHours(0, 0, 0, 0)
  return midnight.getTime()
}

/** 计算连续复习天数：以卡片 `lastReviewedAt` 的本地日期为准，截至今日/昨日连续推。 */
export function reviewStreakDays(cards: Flashcard[], now: Date = new Date()): number {
  const dates = new Set<string>()
  for (const card of cards) {
    if (card.lastReviewedAt) dates.add(localDateKey(card.lastReviewedAt))
  }
  let streak = 0
  const cursor = new Date(now)
  cursor.setHours(0, 0, 0, 0)
  // 今日尚未复习时，从昨日开始计算连续天数。
  if (!dates.has(localDateKey(cursor))) cursor.setDate(cursor.getDate() - 1)
  while (dates.has(localDateKey(cursor))) {
    streak += 1
    cursor.setDate(cursor.getDate() - 1)
  }
  return streak
}

/** 汇总到期 / 逾期 / 今日已复习 / 连续天数与分卡组统计。 */
export function flashcardSummary(
  decks: FlashcardDeck[],
  cards: Flashcard[],
  now: Date = new Date(),
): FlashcardSummary {
  const at = now.getTime()
  const overdue = overdueThreshold(now)
  let totalDue = 0
  let overdueCount = 0
  let reviewedToday = 0
  for (const card of cards) {
    const due = new Date(card.dueAt).getTime()
    if (due <= at) {
      totalDue += 1
      if (due < overdue) overdueCount += 1
    }
    if (card.lastReviewedAt && localDateKey(card.lastReviewedAt) === localDateKey(now)) reviewedToday += 1
  }
  const byDeck = new Map<string, { dueCount: number; overdueCount: number }>()
  for (const card of cards) {
    const due = new Date(card.dueAt).getTime()
    if (due > at) continue
    const bucket = byDeck.get(card.deckId) ?? { dueCount: 0, overdueCount: 0 }
    bucket.dueCount += 1
    if (due < overdue) bucket.overdueCount += 1
    byDeck.set(card.deckId, bucket)
  }
  return {
    totalDue,
    overdueCount,
    reviewedToday,
    streakDays: reviewStreakDays(cards, now),
    decks: decks.map((deck) => ({
      deckId: deck.id,
      title: deck.title,
      dueCount: byDeck.get(deck.id)?.dueCount ?? 0,
      overdueCount: byDeck.get(deck.id)?.overdueCount ?? 0,
    })),
  }
}

/** 日程排序：未完成优先、按开始时间升序，已完成的沉底。 */
export function sortSchedules(items: ScheduleItem[]): ScheduleItem[] {
  return [...items].sort((a, b) => {
    if (a.completed !== b.completed) return a.completed ? 1 : -1
    return new Date(a.startAt).getTime() - new Date(b.startAt).getTime()
  })
}

/** 到达提醒时间（`startAt - leadMinutes` 已过且未完成、未延后至未来）的日程。 */
export function dueSchedules(items: ScheduleItem[], now: Date = new Date()): ScheduleItem[] {
  const at = now.getTime()
  return items.filter((item) => {
    if (item.completed) return false
    if (item.snoozedUntil && new Date(item.snoozedUntil).getTime() > at) return false
    const lead = (item.leadMinutes ?? 0) * 60_000
    return new Date(item.startAt).getTime() - lead <= at
  })
}

/** 供 Kaguya 投影的日程条目（归一化并保证时区偏移 ISO8601）。 */
export function schedulePayload(item: ScheduleItem, vaultId: string): Record<string, unknown> {
  return {
    id: item.id,
    title: item.title,
    kind: 'schedule',
    startAt: item.startAt,
    endAt: item.endAt ?? null,
    allDay: Boolean(item.allDay),
    leadMinutes: item.leadMinutes ?? 0,
    reminderMode: item.reminderMode,
    completed: item.completed,
    completedAt: item.completedAt ?? null,
    snoozedUntil: item.snoozedUntil ?? null,
    ...(item.link ? { link: item.link } : {}),
    vaultId,
  }
}
