import {
  emptyWorkspace,
  type HistoryEntry,
  type Link,
  type NoteDocument,
  type Placement,
  type Segment,
  type Workspace,
} from './model'
import { reanchor } from './slices'
import { buildReadingPlan } from './canvasGraph'
import { getDocument, namedConcepts, rowRefsFor } from './workspace'

type SegmentMeta = Pick<Segment, 'color' | 'kind' | 'source' | 'createdAt' | 'updatedAt'>
type PlacementMeta = Pick<Placement, 'x' | 'y' | 'capture' | 'groupId' | 'sliceAnchor' | 'slice' | 'origin' | 'collapsed' | 'derivationBlocks'>
interface Index {
  version: 1
  order: string[]
  documents: Partial<Record<string, Pick<NoteDocument, 'createdAt' | 'updatedAt' | 'pdfSource' | 'frames'>>>
  segments: Partial<Record<string, SegmentMeta>>
  placements: Partial<Record<string, PlacementMeta>>
  links: Link[]
  history: HistoryEntry[]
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
    ? text.replace(/(\]\(<?)assets\//g, '$1../assets/')
    : text.replace(/(\]\(<?)\.\.\/assets\//g, '$1assets/')
}
function sourceLine(segment: Segment, toDisk: boolean) {
  if (!segment.source) return ''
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
  }
  for (const doc of ws.documents) {
    index.order.push(doc.id)
    index.documents[doc.id] = {
      createdAt: doc.createdAt,
      updatedAt: doc.updatedAt,
      ...(doc.pdfSource ? { pdfSource: doc.pdfSource } : {}),
      ...(doc.frames ? { frames: doc.frames } : {}),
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
          const sourcePath = file.replace(/^\.\.\/assets\//, 'assets/')
          const meta = segment.source
          segment.source = {
            ...(meta?.path === sourcePath ? meta : {}),
            path: sourcePath,
            type: meta?.type ?? (/\.pdf$/i.test(file) ? 'pdf' : 'text'),
            ...(page ? { page: Number(page) } : {}),
          }
        }
      } else delete segment.source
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
  // 组框成员必须指向真实存在的位置；解析时清理失效成员与空组框。
  for (const doc of ws.documents) {
    if (!doc.frames?.length) continue
    const ids = new Set(doc.items.map((item) => item.id))
    const frames = doc.frames
      .map((frame) => ({ ...frame, memberIds: frame.memberIds.filter((id) => ids.has(id)) }))
      .filter((frame) => frame.memberIds.length > 0)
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
  return ws
}
