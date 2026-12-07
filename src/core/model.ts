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
}
export interface NoteDocument {
  id: string
  title: string
  kind: DocumentKind
  description: string
  pdfSource?: Source
  items: Placement[]
  createdAt: string
  updatedAt: string
}
export interface Link {
  a: string
  b: string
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
