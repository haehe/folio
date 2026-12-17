export type BubbleColor = 'mint' | 'sand' | 'lavender' | 'blue' | 'rose' | 'peach'
export type ContentKind = 'text' | 'formula' | 'image' | 'excerpt'
export type DocumentKind = 'document' | 'concept'
export interface Source {
  type: 'pdf' | 'image' | 'text' | 'web' | `plugin:${string}`
  path: string
  label?: string
  /** Source adapters can persist a timestamp, chapter, response ID or other locator. */
  locator?: Record<string, string | number | boolean>
  page?: number
  /** Rectangle in page-relative coordinates, [left, top, width, height]. */
  rect?: [number, number, number, number]
}
export interface Segment {
  id: string
  documentId: string
  title: string
  body: string
  tags: string[]
  kind: ContentKind
  color: BubbleColor
  source?: Source
  createdAt: string
  updatedAt: string
}
export type SegmentDraft = Pick<Segment, 'title'> &
  Partial<Pick<Segment, 'body' | 'tags' | 'color' | 'kind' | 'source'>>
export interface Position {
  x: number
  y: number
}
/** Only bounded fingerprints and a line number are persisted. The visible slice always reads from Markdown. */
export interface SliceAnchor {
  line: number
  length: number
  hash: string
  before: string[]
  after: string[]
}
/**
 * 笔记内的「自由推导块」：以行指纹锚定到一条含公式的父行（与 `sliceAnchor` 同构），
 * 元数据仅持久化到 `.chenxi/index.json`，源 Markdown 保持纯标准缩进公式列表。
 */
export interface DerivationBlock {
  anchor: SliceAnchor
  mode: 'one-sided' | 'two-sided'
}
export interface Placement extends Position {
  id: string
  segmentId: string
  /** Original position when this occurrence was first captured or referenced. */
  capture?: Position
  reference?: boolean
  groupId?: string
  context?: string
  sliceAnchor?: SliceAnchor
  /** Legacy label kept for reading older vaults. */
  slice?: string
  /** Last free position before joining a group, used by the thought-chain view. */
  origin?: Position
  /** Folded state of the depth subtree rooted at this card. */
  collapsed?: boolean
  /** 自由推导块（按行指纹定位，仅存于索引，不写入 Markdown）。 */
  derivationBlocks?: DerivationBlock[]
  /** 散点整理模式下的独立坐标（未设置时回退到 `{ x, y }`；仅存索引，绝不写入 Markdown）。 */
  scatterPos?: Position
  /** 是否暂存在「知识梳理」左侧待选框（为 `true` 时在知识梳理画布中不渲染；仅存索引，绝不写入 Markdown）。 */
  knowledgeStaged?: boolean
}
/** 连续摘录会话（PDF 侧栏按文档记忆，持久化于 index.json 的 documents[docId].pdfStreamSession）。 */
export interface PdfStreamSession {
  enabled: boolean
  /** 上一次磁吸挂载点的 `Placement.id`（勿与 `FormulaAttachment.cardId` 的 `Segment.id` 混淆）。 */
  lastSnappedPlacementId: string | null
}
export interface NoteDocument {
  id: string
  title: string
  kind: DocumentKind
  description: string
  pdfSource?: Source
  items: Placement[]
  /** 宣纸组框：把多张卡片打包成一个可折叠、可整体移动的视觉分组。 */
  frames?: CanvasFrame[]
  /** 连续摘录会话状态（默认关闭且无挂载点时可省略）。 */
  pdfStreamSession?: PdfStreamSession
  createdAt: string
  updatedAt: string
}
/** 画布有向边类型：纵深层级、推演汇合、平行参照。 */
export type LinkKind = 'hierarchy' | 'derive' | 'parallel'
/** 行级溯源引用：把某条连线绑定到两张卡片的特定正文行。 */
export interface RowLinkRef {
  id: string
  sourceAnchor?: SliceAnchor
  targetAnchor: SliceAnchor
  /** 未指定来源行时整卡作为来源。 */
  sourceWholeCard?: boolean
}
/**
 * 有向边 `a -> b`。例如母概念 `a` -> 子概念 `b`、前提 `a` -> 结论 `b`。
 * 老数据没有 `kind` 时按无向 / parallel 兼容显示处理。
 */
export interface Link {
  a: string
  b: string
  id?: string
  kind?: LinkKind
  label?: string
  documentId?: string
  rowRefs?: RowLinkRef[]
}
export interface CanvasFrame {
  id: string
  title: string
  /** 存储 `Placement.id` 列表。 */
  memberIds: string[]
  collapsed?: boolean
  color?: BubbleColor
  /**
   * 空分类区锚点 / 最后位置（仅存索引，绝不写入 Markdown）。
   * 当 frame 无成员但仍需保留时（如用户拖走最后一张卡），以它为左上角呈现。
   */
  anchor?: Position
  /** 空分类区最小尺寸；默认 `{ width: 320, height: 220 }`。 */
  minSize?: { width: number; height: number }
}
export type HistoryAction = 'create' | 'reference' | 'magnetize' | 'detach' | 'remove'
export interface HistoryEntry {
  id: string
  at: string
  documentId: string
  action: HistoryAction
  segmentId: string
  targetId?: string
  /** Exact placement order following the operation. */
  order: string[]
}
export interface Workspace {
  version: 1
  documents: NoteDocument[]
  segments: Record<string, Segment>
  links: Link[]
  history: HistoryEntry[]
  /** 图码一体公式附件元数据（仅存索引，绝不写入 Markdown 正文）。 */
  formulaAttachments?: Record<string, FormulaAttachment>
  /** 学习伴侣 · 日程表（仅存索引，绝不写入 Markdown 正文）。 */
  schedules?: Record<string, ScheduleItem>
  /** 学习伴侣 · 闪卡卡组（仅存索引，绝不写入 Markdown 正文）。 */
  flashcardDecks?: Record<string, FlashcardDeck>
  /** 学习伴侣 · 复习闪卡（SM-2 SRS，仅存索引，绝不写入 Markdown 正文）。 */
  flashcards?: Record<string, Flashcard>
}
export function emptyWorkspace(): Workspace {
  return { version: 1, documents: [], segments: {}, links: [], history: [] }
}

/** PDF 公式摘录的 PDF 来源定位（坐标/页码/哈希，仅存 `.chenxi/index.json`）。 */
export interface FormulaAttachmentSource {
  pdfHash: string
  pdfPath: string
  page: number
  rect: [number, number, number, number]
}
export type FormulaOcrStatus = 'pending' | 'ready' | 'failed' | 'confirmed'
export type FormulaDisplayMode = 'image' | 'latex'
/** 一张「图码一体」公式卡片：以原图为主态，可一键转正为 LaTeX，也可随时切回原图。 */
export interface FormulaAttachment {
  id: string
  /** 所属碎片 `Segment.id`。 */
  cardId: string
  /** 该唯一单行正文的指纹（复用 `slices.ts` 的 `fingerprint(line)`）。 */
  lineHash: string
  anchor?: SliceAnchor
  source: FormulaAttachmentSource
  /** 如 `assets/<hash>.png`。 */
  cropAsset: string
  ocrStatus: FormulaOcrStatus
  displayMode: FormulaDisplayMode
  candidateLatex?: string
  equationTag?: string
  updatedAt: string
}
export function uid(prefix: string): string {
  return `${prefix}-${globalThis.crypto.randomUUID()}`
}

// —— 学习伴侣：番茄钟 / 日程表 / 复习闪卡（仅存 `.chenxi/index.json`，不改写 Markdown）——

/** 强 / 普通提醒模式，对齐 Kaguya `tasks.py` 的 `'normal' | 'strong'`。 */
export type ScheduleReminderMode = 'normal' | 'strong'
/** 日程关联的笔记定位（可选）。 */
export interface ScheduleLink {
  documentId?: string
  segmentId?: string
  label?: string
}
/** 一条日程 / 待办。`startAt` / `endAt` / `snoozedUntil` 均为带本地时区偏移的 ISO8601。 */
export interface ScheduleItem {
  id: string
  title: string
  startAt: string
  endAt?: string | null
  allDay?: boolean
  leadMinutes?: number
  reminderMode: ScheduleReminderMode
  completed: boolean
  completedAt?: string | null
  snoozedUntil?: string | null
  link?: ScheduleLink
  createdAt: string
  updatedAt: string
}
/** 一个闪卡卡组。 */
export interface FlashcardDeck {
  id: string
  title: string
  createdAt: string
  updatedAt: string
}
/** SM-2 复习评分。 */
export type FlashcardRating = 'again' | 'hard' | 'good' | 'easy'
/** 一张复习闪卡；`front` / `hint` / `back` 均严格 ≤ 300 字符（保留纯文本与 LaTeX 原文）。 */
export interface Flashcard {
  id: string
  deckId: string
  front: string
  hint: string
  back: string
  reps: number
  intervalDays: number
  ease: number
  lapses: number
  dueAt: string
  lastReviewedAt: string | null
  reviewedToday: boolean
  createdAt: string
  updatedAt: string
}
