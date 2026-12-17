import {
  emptyWorkspace,
  type Flashcard,
  type FlashcardDeck,
  type FormulaAttachment,
  type HistoryEntry,
  type Link,
  type NoteDocument,
  type Placement,
  type ScheduleItem,
  type Segment,
  type Workspace,
} from './model'
import { reanchor, slicePatch } from './slices'
import { locateFormulaLine } from './formulaAttachments'
import { clampFlashcardText } from './studyTools'
import { buildReadingPlan } from './canvasGraph'
import { getDocument, namedConcepts, rowRefsFor } from './workspace'

type SegmentMeta = Pick<Segment, 'color' | 'kind' | 'source' | 'createdAt' | 'updatedAt'>
type PlacementMeta = Pick<
  Placement,
  'x' | 'y' | 'capture' | 'groupId' | 'sliceAnchor' | 'slice' | 'origin' | 'collapsed' | 'derivationBlocks' | 'scatterPos' | 'knowledgeStaged'
>
interface Index {
  version: 1
  order: string[]
  documents: Partial<Record<string, Pick<NoteDocument, 'createdAt' | 'updatedAt' | 'pdfSource' | 'frames' | 'pdfStreamSession'>>>
  segments: Partial<Record<string, SegmentMeta>>
  placements: Partial<Record<string, PlacementMeta>>
  links: Link[]
  history: HistoryEntry[]
  /** 图码一体公式附件元数据（仅存索引，绝不写入 Markdown）。 */
  formulaAttachments?: Record<string, FormulaAttachment>
  /** 学习伴侣 · 日程表（仅存索引，绝不写入 Markdown）。 */
  schedules?: Record<string, ScheduleItem>
  /** 学习伴侣 · 闪卡卡组（仅存索引，绝不写入 Markdown）。 */
  flashcardDecks?: Record<string, FlashcardDeck>
  /** 学习伴侣 · 复习闪卡（仅存索引，绝不写入 Markdown）。 */
  flashcards?: Record<string, Flashcard>
}
const indexPath = '.chenxi/index.json'
const tagBoundary = '<!-- chenxi:tags -->'
const contextBoundary = '<!-- chenxi:context -->'
const sourceBoundary = '<!-- chenxi:source -->'
const reservedKeys = new Set(['__proto__', 'prototype', 'constructor'])
// Escape a literal anchor typed into a note. This avoids treating a pasted Markdown example as a new block.
function writeContent(text: string) {
  return assetLinks(text, true).replace(/^(\\*)(?=<!-- chenxi:)/gm, '$1\\')
}
function readContent(text: string) {
  return assetLinks(text, false).replace(/^\\(\\*)(?=<!-- chenxi:)/gm, '$1')
}
// The vault key is relative to the root. Standalone document exports also sit at that level.
function assetLinks(text: string, toDisk: boolean) {
  return toDisk
    ? text.replace(/(\]\(<?)(?:\.\/)?assets\//g, '$1../assets/')
    : text.replace(/(\]\(<?)(?:\.\.\/|\.\/)?assets\//g, '$1assets/')
}
function sourceLine(segment: Segment, toDisk: boolean) {
  if (!segment.source) return ''
  if (segment.source.type === 'web') return ''
  const { path, page } = segment.source
  const label = page ? `出处 · 第 ${page} 页` : '出处'
  return assetLinks(`[${label}](<${path.replace(/>/g, '%3E')}${page ? '#page=' + page : ''}>)`, toDisk)
}
function stableId(text: string) {
  let hash = 2166136261
  for (let i = 0; i < text.length; i++) hash = Math.imul(hash ^ text.charCodeAt(i), 16777619)
  return (hash >>> 0).toString(36)
}
function safeCommentText(text: string) {
  return text.replace(/\r?\n+/g, ' ').replace(/-->/g, ' - ').replace(/--+/g, ' - ').trim()
}
export function exportMarkdown(ws: Workspace, docId: string): string {
  const doc = getDocument(ws, docId),
    chunks = [`# ${doc.title}`]
  if (doc.description) chunks.push(doc.description)
  const plan = buildReadingPlan(doc, ws.links)
  let lastFrame: string | undefined
  for (const block of [...plan.main, ...plan.supplemental]) {
    // 组框小节注释：同一组框的连续卡片只标一次眉标。
    if (block.frameTitle && block.frameTitle !== lastFrame) {
      chunks.push(`<!-- 组框：${safeCommentText(block.frameTitle)} -->`)
      lastFrame = block.frameTitle
    } else if (!block.frameTitle) {
      lastFrame = undefined
    }
    for (const p of block.placements) {
      const segment = ws.segments[p.segmentId]
      if (!segment) throw new Error(`缺少碎片 ${p.segmentId}`)
      chunks.push(`## ${segment.title}`)
      if (segment.body) chunks.push(segment.body)
      // 行关联缩进子项：仅作导出投影，绝不改动源库 Markdown（见 serializeWorkspace）。
      for (const ref of rowRefsFor(ws, segment.id, doc.id)) {
        const label = ref.sourceWholeCard
          ? `← ${ref.sourceTitle}`
          : `← ${ref.sourceTitle} · L${(ref.sourceLine ?? 0) + 1}`
        const preview = ref.sourcePreview.replace(/\r?\n/g, '\n  ')
        chunks.push(`  - ${label}\n    ${preview}`)
      }
      if (p.context) chunks.push(p.context)
      if (segment.source) chunks.push(sourceLine(segment, false))
      if (p.reference) {
        const source = ws.documents.find((d) => d.id === segment.documentId)
        if (source) chunks.push(`> 引用自《${source.title}》`)
      }
    }
  }
  return chunks.join('\n\n') + '\n'
}
export function serializeWorkspace(ws: Workspace): Record<string, string> {
  const files: Record<string, string> = {}
  const index: Index = {
    version: 1,
    order: [],
    documents: {},
    segments: {},
    placements: {},
    links: ws.links,
    history: ws.history,
    ...(ws.formulaAttachments && Object.keys(ws.formulaAttachments).length
      ? { formulaAttachments: ws.formulaAttachments }
      : {}),
    ...(ws.schedules && Object.keys(ws.schedules).length ? { schedules: ws.schedules } : {}),
    ...(ws.flashcardDecks && Object.keys(ws.flashcardDecks).length
      ? { flashcardDecks: ws.flashcardDecks }
      : {}),
    ...(ws.flashcards && Object.keys(ws.flashcards).length ? { flashcards: ws.flashcards } : {}),
  }
  for (const doc of ws.documents) {
    index.order.push(doc.id)
    index.documents[doc.id] = {
      createdAt: doc.createdAt,
      updatedAt: doc.updatedAt,
      ...(doc.pdfSource ? { pdfSource: doc.pdfSource } : {}),
      ...(doc.frames ? { frames: doc.frames } : {}),
      ...(doc.pdfStreamSession && (doc.pdfStreamSession.enabled || doc.pdfStreamSession.lastSnappedPlacementId)
        ? { pdfStreamSession: doc.pdfStreamSession }
        : {}),
    }
    const chunks = [`# ${doc.title}`]
    if (doc.description) chunks.push(writeContent(doc.description))
    for (const item of doc.items) {
      const { id, segmentId, reference, context, ...position } = reanchor(item, ws.segments[item.segmentId])
      index.placements[id] = position
      const segment = ws.segments[segmentId]
      if (!segment) throw new Error(`找不到碎片来源 ${segmentId}`)
      if (reference || segment.documentId !== doc.id) {
        chunks.push(`<!-- chenxi:reference ${segmentId} ${id} -->\n((${segmentId}))`)
      } else {
        const { color, kind, source, createdAt, updatedAt } = segment
        index.segments[segmentId] = { color, kind, ...(source ? { source } : {}), createdAt, updatedAt }
        chunks.push(`<!-- chenxi:block ${segmentId} ${id} -->\n## ${segment.title}`)
        if (segment.body) chunks.push(writeContent(segment.body))
        if (segment.tags.length)
          chunks.push(
            `${tagBoundary}\n${segment.tags.map((t) => (/\s/.test(t) ? `#[[${t}]]` : `#${t.replace(/^#/, '')}`)).join(' ')}`,
          )
        if (source) chunks.push(`${sourceBoundary}\n${sourceLine(segment, true)}`)
      }
      if (context) chunks.push(`${contextBoundary}\n${writeContent(context)}`)
    }
    files[`${doc.kind === 'concept' ? 'concepts' : 'documents'}/${doc.id}.md`] = chunks.join('\n\n') + '\n'
  }
  files[indexPath] = JSON.stringify(index, null, 2) + '\n'
  return files
}
const anchorPattern = /^<!-- chenxi:(block|reference) ([\w.-]+) ([\w.-]+) -->[ \t]*$/
interface Section {
  marker: 'block' | 'reference'
  segmentId: string
  id: string
  lines: string[]
}
// Fence-aware splitting preserves headings and anchor examples inside Markdown code blocks.
function sectionsOf(content: string, documentId: string) {
  const preamble: string[] = [],
    sections: Section[] = []
  const lines = content
    .replace(/^\uFEFF/, '')
    .replace(/\r\n?/g, '\n')
    .split('\n')
  let fence = ''
  const headings = new Set<number>()
  let firstAnchor = -1
  for (const [i, line] of lines.entries()) {
    if (!fence && anchorPattern.test(line)) {
      firstAnchor = i
      break
    }
    if (!fence && /^##\s+/.test(line)) headings.add(i)
    const delim = /^ {0,3}(`{3,}|~{3,})/.exec(line)?.[1]
    if (!delim) continue
    if (!fence) fence = delim
    else if (delim[0] === fence[0] && delim.length >= fence.length && line.trim() === delim) fence = ''
  }
  let section: Section | undefined
  for (const [i, line] of lines.entries()) {
    // Managed fragment text escapes literal anchors. Even an unfinished code fence must never swallow later blocks.
    const anchor = firstAnchor >= 0 && i >= firstAnchor && anchorPattern.exec(line)
    if (anchor) {
      section = { marker: anchor[1] as Section['marker'], segmentId: anchor[2], id: anchor[3], lines: [] }
      sections.push(section)
    } else if (firstAnchor < 0 && headings.has(i)) {
      const name = stableId(`${documentId}\n${sections.length}\n${line}`)
      section = { marker: 'block', segmentId: `s-${name}`, id: `p-${name}`, lines: [line] }
      sections.push(section)
    } else (section?.lines ?? preamble).push(line)
  }
  return { preamble, sections }
}
function splitField(content: string, boundary: string): [string, string] {
  const token = `\n\n${boundary}\n`,
    index = content.lastIndexOf(token)
  return index < 0 ? [content, ''] : [content.slice(0, index), content.slice(index + token.length)]
}
function readIndex(text?: string): Index {
  if (!text)
    return { version: 1, order: [], documents: {}, segments: {}, placements: {}, links: [], history: [] }
  const index = JSON.parse(text) as Index
  if (
    index.version !== 1 ||
    !Array.isArray(index.order) ||
    !Array.isArray(index.links) ||
    !Array.isArray(index.history) ||
    !index.documents ||
    !index.placements ||
    !index.segments
  )
    throw new Error('笔记库空间索引格式无效')
  return index
}
/** 过滤无效日程记录，保留字段完整的条目；无有效条目时返回 undefined。 */
function sanitizeSchedules(value: unknown): Record<string, ScheduleItem> | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined
  const out: Record<string, ScheduleItem> = {}
  for (const [id, item] of Object.entries(value as Record<string, unknown>)) {
    if (reservedKeys.has(id) || !item || typeof item !== 'object') continue
    const record = item as ScheduleItem
    if (typeof record.id !== 'string' || typeof record.title !== 'string' || typeof record.startAt !== 'string') continue
    out[id] = {
      ...record,
      completed: Boolean(record.completed),
      reminderMode: record.reminderMode === 'strong' ? 'strong' : 'normal',
    }
  }
  return Object.keys(out).length ? out : undefined
}
/** 过滤无效卡组记录。 */
function sanitizeDecks(value: unknown): Record<string, FlashcardDeck> | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined
  const out: Record<string, FlashcardDeck> = {}
  for (const [id, deck] of Object.entries(value as Record<string, unknown>)) {
    if (reservedKeys.has(id) || !deck || typeof deck !== 'object') continue
    const record = deck as FlashcardDeck
    if (typeof record.id !== 'string' || typeof record.title !== 'string') continue
    out[id] = { ...record }
  }
  return Object.keys(out).length ? out : undefined
}
/** 过滤无效闪卡，并把文本字段规整到 ≤ 300 字符；闪卡必须归属现存卡组。 */
function sanitizeFlashcards(
  value: unknown,
  decks: Record<string, FlashcardDeck> | undefined,
): Record<string, Flashcard> | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined
  const out: Record<string, Flashcard> = {}
  for (const [id, card] of Object.entries(value as Record<string, unknown>)) {
    if (reservedKeys.has(id) || !card || typeof card !== 'object') continue
    const record = card as Flashcard
    if (typeof record.id !== 'string' || typeof record.front !== 'string' || typeof record.deckId !== 'string') continue
    if (!decks || !decks[record.deckId]) continue
    out[id] = {
      ...record,
      front: clampFlashcardText(record.front),
      hint: clampFlashcardText(record.hint ?? ''),
      back: clampFlashcardText(record.back ?? ''),
    }
  }
  return Object.keys(out).length ? out : undefined
}
export function parseWorkspace(files: Record<string, string>): Workspace {
  const index = readIndex(files[indexPath]),
    ws = emptyWorkspace(),
    time = new Date().toISOString()
  const placements = new Set<string>(),
    docs = new Set<string>()
  for (const [path, content] of Object.entries(files)) {
    const match = /^(documents|concepts)\/([^/]+)\.md$/i.exec(path)
    if (!match) continue
    const docId = match[2]
    if (reservedKeys.has(docId)) throw new Error(`文档标识不可用：${docId}`)
    if (docs.has(docId)) throw new Error(`文档标识重复：${docId}`)
    docs.add(docId)
    const { preamble, sections } = sectionsOf(content, docId)
    const heading = preamble.findIndex((line) => /^#\s+/.test(line))
    const title = heading >= 0 ? preamble[heading].replace(/^#\s+/, '').trim() : docId
    if (heading >= 0) preamble.splice(heading, 1)
    const doc: NoteDocument = {
      title,
      id: docId,
      kind: match[1] === 'concepts' ? 'concept' : 'document',
      description: readContent(preamble.join('\n').replace(/^\n|\n$/g, '')),
      createdAt: time,
      updatedAt: time,
      ...index.documents[docId],
      items: [],
    }
    // Foreign Markdown without second-level headings opens as one editable text fragment.
    if (!sections.length && doc.description && !index.documents[docId]) {
      const name = stableId(docId)
      sections.push({
        marker: 'block',
        segmentId: `s-${name}`,
        id: `p-${name}`,
        lines: [`## ${title}`, '', doc.description],
      })
      doc.description = ''
    }
    ws.documents.push(doc)
    for (const [n, section] of sections.entries()) {
      if (reservedKeys.has(section.id) || reservedKeys.has(section.segmentId))
        throw new Error('Markdown 块标识不可用')
      if (placements.has(section.id)) throw new Error(`重复的块位置：${section.id}`)
      placements.add(section.id)
      const [main, context] = splitField(section.lines.join('\n').replace(/\n$/, ''), contextBoundary)
      const place: Placement = {
        x: 35 + (n % 3) * 328,
        y: 55 + Math.floor(n / 3) * 288,
        ...index.placements[section.id],
        id: section.id,
        segmentId: section.segmentId,
      }
      if (context) place.context = readContent(context)
      doc.items.push(place)
      if (section.marker === 'reference') {
        const ref = /^\(\(([\w.-]+)\)\)(?:\n([\s\S]*))?$/.exec(main)
        if (!ref || reservedKeys.has(ref[1])) throw new Error(`引用块 ${section.id} 的链接格式无效`)
        place.reference = true
        place.segmentId = ref[1]
        if (ref[2]?.trim())
          place.context = [readContent(ref[2].trim()), place.context].filter(Boolean).join('\n\n')
        continue
      }
      if (Object.hasOwn(ws.segments, section.segmentId))
        throw new Error(`重复的原始碎片：${section.segmentId}`)
      const [beforeSource, sourceText] = splitField(main, sourceBoundary)
      const [beforeTags, tagText] = splitField(beforeSource, tagBoundary)
      const lines = beforeTags.split('\n'),
        titleLine = lines.shift() ?? ''
      if (!/^##\s/.test(titleLine)) throw new Error(`碎片 ${section.segmentId} 缺少 Markdown 二级标题`)
      if (lines[0] === '') lines.shift()
      const segment: Segment = {
        color: 'mint',
        kind: 'text',
        createdAt: time,
        updatedAt: time,
        ...index.segments[section.segmentId],
        id: section.segmentId,
        documentId: doc.id,
        title: titleLine.replace(/^##\s+/, ''),
        body: readContent(lines.join('\n')),
        tags: Array.from(tagText.matchAll(/#\[\[([^\]]+)\]\]|#([^\s#]+)/g), (match) => match[1] ?? match[2]),
      }
      if (sourceText) {
        const link = /\]\(<([^>]+)>\)/.exec(sourceText)?.[1]
        if (link) {
          const [, file, page] = /^(.*?)(?:#page=(\d+))?$/.exec(link)!
          const sourcePath = file.replace(/^(?:\.\.\/|\.\/)?assets\//, 'assets/')
          const meta = segment.source
          segment.source = {
            ...(meta?.path === sourcePath ? meta : {}),
            path: sourcePath,
            type: meta?.type ?? (/\.pdf$/i.test(file) ? 'pdf' : 'text'),
            ...(page ? { page: Number(page) } : {}),
          }
        }
      }
      ws.segments[section.segmentId] = segment
    }
  }
  ws.documents.sort(
    (a, b) =>
      (index.order.includes(a.id) ? index.order.indexOf(a.id) : Infinity) -
      (index.order.includes(b.id) ? index.order.indexOf(b.id) : Infinity),
  )
  for (const doc of ws.documents)
    for (const item of doc.items)
      if (!Object.hasOwn(ws.segments, item.segmentId))
        throw new Error(`《${doc.title}》引用的原始块缺失：${item.segmentId}`)
  for (const doc of ws.documents)
    doc.items = doc.items.map((item) => reanchor(item, ws.segments[item.segmentId]))
  // 组框成员必须指向真实存在的位置；解析时清理失效成员与空组框（带锚点的空分类区保留）。
  for (const doc of ws.documents) {
    if (!doc.frames?.length) continue
    const ids = new Set(doc.items.map((item) => item.id))
    const frames = doc.frames
      .map((frame) => ({ ...frame, memberIds: frame.memberIds.filter((id) => ids.has(id)) }))
      .filter((frame) => frame.memberIds.length > 0 || Boolean(frame.anchor))
    if (frames.length) doc.frames = frames
    else delete doc.frames
  }
  // Tags and wikilinks added by an external editor create the same addressable concept pages as in-app edits.
  const normalize = (text: string) => text.trim().normalize('NFC').toLocaleLowerCase()
  const concepts = new Set(
    ws.documents.filter((doc) => doc.kind === 'concept').map((doc) => normalize(doc.title)),
  )
  for (const segment of Object.values(ws.segments)) {
    for (const title of namedConcepts(segment)) {
      const name = normalize(title)
      if (concepts.has(name)) continue
      concepts.add(name)
      let id = `concept-${stableId(name)}`
      while (docs.has(id)) id += '-c'
      docs.add(id)
      ws.documents.push({
        id,
        title,
        kind: 'concept',
        description: '',
        items: [],
        createdAt: time,
        updatedAt: time,
      })
    }
  }
  ws.links = index.links.filter((link) => ws.segments[link.a] && ws.segments[link.b])
  ws.history = index.history
  // 公式附件：过滤失效记录，并把锚点对账到当前正文行（失效则平滑降级为无锚点）。
  if (index.formulaAttachments) {
    const attachments: Record<string, FormulaAttachment> = {}
    for (const [id, attachment] of Object.entries(index.formulaAttachments)) {
      if (reservedKeys.has(id) || !attachment || typeof attachment !== 'object' || !ws.segments[attachment.cardId])
        continue
      const line = locateFormulaLine(ws.segments[attachment.cardId], attachment)
      const anchor = line !== undefined ? slicePatch(ws.segments[attachment.cardId], line).sliceAnchor : undefined
      attachments[id] = {
        ...attachment,
        ...(anchor ? { anchor, lineHash: anchor.hash } : { anchor: undefined }),
      }
    }
    if (Object.keys(attachments).length) ws.formulaAttachments = attachments
  }
  // 学习伴侣：日程 / 闪卡卡组 / 闪卡仅存索引，过滤保留字段完整的记录；闪卡必须归属现存卡组。
  const schedules = sanitizeSchedules(index.schedules)
  if (schedules) ws.schedules = schedules
  const decks = sanitizeDecks(index.flashcardDecks)
  if (decks) ws.flashcardDecks = decks
  const flashcards = sanitizeFlashcards(index.flashcards, decks)
  if (flashcards) ws.flashcards = flashcards
  return ws
}
