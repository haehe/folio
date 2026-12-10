export type BubbleColor = 'mint' | 'sand' | 'lavender' | 'blue' | 'rose' | 'peach'
export type ContentKind = 'text' | 'formula' | 'image' | 'excerpt'
export type DocumentKind = 'document' | 'concept'
export interface Source {
  type: 'pdf' | 'image' | 'text' | `plugin:${string}`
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
}
export function emptyWorkspace(): Workspace {
  return { version: 1, documents: [], segments: {}, links: [], history: [] }
}
export function uid(prefix: string): string {
  return `${prefix}-${globalThis.crypto.randomUUID()}`
}
