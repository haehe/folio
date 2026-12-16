import { parseWorkspace, serializeWorkspace } from './markdown'
import {
  uid,
  type CanvasFrame,
  type Flashcard,
  type FlashcardDeck,
  type FormulaAttachment,
  type Link,
  type NoteDocument,
  type Placement,
  type ScheduleItem,
  type Segment,
  type Workspace,
} from './model'

/** 工作区数据包：网页版与桌面版之间互通的完整笔记库快照。 */
export interface WorkspaceBundle {
  format: 'folio-workspace-bundle'
  version: 1
  appVersion: string
  exportedAt: string
  files: Record<string, string>
  assets?: Record<string, string>
}

export interface BundleStats {
  docs: number
  concepts: number
  segments: number
  assets: number
}

export interface ExportWorkspaceBundleWithAssetsResult {
  json: string
  bundle: WorkspaceBundle
  assetCount: number
  skippedAssets: string[]
}

export interface MergeResult {
  workspace: Workspace
  addedDocs: number
  updatedConcepts: number
  skippedDocs: number
  addedSegments: number
}

const reservedKeys = new Set(['__proto__', 'prototype', 'constructor'])
const filePathPattern = /^(documents|concepts)\/([^/]+)\.md$/i
const assetPathPattern = /^assets\/([^/\\]+)$/i
const indexPath = '.chenxi/index.json'
// Match a Markdown target or a standalone local path in one pass. Never rescan replacements.
const textAssetPattern = /!?\[[^\]\n]*\]\(\s*(<[^>\n]+>|[^)\n]+)\s*\)|(?<![\w./:-])(?:\.\.\/|\.\/)?assets\/[^\s<>()'"`]+/g
const exportableAssetPattern = /\.(?:png|jpg|jpeg|webp|gif|svg|bmp|avif|pdf)$/i
const pdfAssetPattern = /\.pdf$/i

function normalizeAssetPath(path: string | undefined): string | undefined {
  if (!path) return undefined
  const trimmed = path.trim().replace(/^["'`]+|["'`]+$/g, '')
  let normalized = trimmed.replace(/^<+|>+$/g, '')
  if (normalized.startsWith('./')) normalized = normalized.slice(2)
  if (normalized.startsWith('../assets/')) normalized = normalized.slice(3)
  if (!normalized.startsWith('assets/')) return undefined
  if (normalized.includes('\\') || normalized.includes('..')) return undefined
  const name = normalized.slice('assets/'.length)
  if (!name || name.includes('/')) return undefined
  if (reservedKeys.has(name)) return undefined
  return normalized
}

function assetPathFromMarkdownTarget(target: string): string {
  const trimmed = target.trim()
  if (trimmed.startsWith('<') && trimmed.endsWith('>')) return trimmed.slice(1, -1)
  return trimmed.split(/\s+/, 1)[0] ?? ''
}

function mapTextAssets(text: string, map: (path: string) => string): string {
  return text.replace(textAssetPattern, (full: string, target?: string) => {
    const path = assetPathFromMarkdownTarget(target ?? full).split(/[?#]/, 1)[0]
    const normalized = normalizeAssetPath(path)
    if (!normalized) return full
    const start = full.indexOf(normalized, target ? full.indexOf('](') + 2 : 0)
    return start < 0 ? full : full.slice(0, start) + map(normalized) + full.slice(start + normalized.length)
  })
}

function collectInlineAssetPaths(text: string | undefined, found: Set<string>) {
  if (text) mapTextAssets(text, path => { found.add(path); return path })
}

function collectSourceAssetPath(path: string | undefined, found: Set<string>) {
  const normalized = normalizeAssetPath(path)
  if (normalized) found.add(normalized)
}

function replaceTextAssetPaths(text: string, pathMap: ReadonlyMap<string, string>): string {
  return mapTextAssets(text, path => pathMap.get(path) ?? path)
}

function remapDirectAssetPath(path: string | undefined, pathMap: ReadonlyMap<string, string>): string | undefined {
  if (!path) return path
  const normalized = normalizeAssetPath(path)
  if (!normalized) return path
  const mapped = pathMap.get(normalized)
  if (!mapped) return path
  if (path.startsWith('./assets/')) return './' + mapped
  return path.startsWith('../assets/') ? '../' + mapped : mapped
}

/** 收集工作区中被正文、来源和公式附件引用到的资源路径。 */
export function collectWorkspaceAssetPaths(ws: Workspace): string[] {
  const found = new Set<string>()
  for (const segment of Object.values(ws.segments)) {
    collectInlineAssetPaths(segment.body, found)
    collectSourceAssetPath(segment.source?.path, found)
  }
  for (const doc of ws.documents) {
    collectInlineAssetPaths(doc.description, found)
    collectSourceAssetPath(doc.pdfSource?.path, found)
    for (const item of doc.items) collectInlineAssetPaths(item.context, found)
  }
  for (const attachment of Object.values(ws.formulaAttachments ?? {})) {
    collectSourceAssetPath(attachment.cropAsset, found)
    collectSourceAssetPath(attachment.source.pdfPath, found)
  }
  for (const card of Object.values(ws.flashcards ?? {})) {
    for (const text of [card.front, card.hint, card.back]) collectInlineAssetPaths(text, found)
  }
  return [...found].sort()
}

/** 兼容 Node / 浏览器的分块 Base64 编码。 */
export function encodeBytesBase64(bytes: Uint8Array): string {
  if (typeof Buffer !== 'undefined') return Buffer.from(bytes).toString('base64')
  if (typeof btoa !== 'function') throw new Error('当前环境不支持 Base64 编码')
  const parts: string[] = []
  const chunkSize = 0x6000
  for (let offset = 0; offset < bytes.length; offset += chunkSize) {
    const chunk = bytes.subarray(offset, Math.min(bytes.length, offset + chunkSize))
    let binary = ''
    for (let i = 0; i < chunk.length; i++) binary += String.fromCharCode(chunk[i]!)
    parts.push(btoa(binary))
  }
  return parts.join('')
}

/** 兼容 Node / 浏览器的分块 Base64 解码。 */
export function decodeBytesBase64(b64: string): Uint8Array {
  if (typeof b64 !== 'string') throw new Error('资源 Base64 内容无效')
  if (typeof Buffer !== 'undefined') return new Uint8Array(Buffer.from(b64, 'base64'))
  if (typeof atob !== 'function') throw new Error('当前环境不支持 Base64 解码')
  const chunkSize = 0x8000
  const chunks: Uint8Array[] = []
  let total = 0
  for (let offset = 0; offset < b64.length; offset += chunkSize) {
    const chunk = atob(b64.slice(offset, offset + chunkSize))
    const out = new Uint8Array(chunk.length)
    for (let i = 0; i < chunk.length; i++) out[i] = chunk.charCodeAt(i)
    total += out.length
    chunks.push(out)
  }
  const merged = new Uint8Array(total)
  let cursor = 0
  for (const chunk of chunks) {
    merged.set(chunk, cursor)
    cursor += chunk.length
  }
  return merged
}

/** 打包为格式化 JSON 字符串，供下载或复制。 */
export function exportWorkspaceBundle(ws: Workspace, appVersion: string, assets?: Record<string, string>): string {
  const bundle: WorkspaceBundle = {
    format: 'folio-workspace-bundle',
    version: 1,
    appVersion,
    exportedAt: new Date().toISOString(),
    files: serializeWorkspace(ws),
    ...(assets && Object.keys(assets).length ? { assets } : {}),
  }
  return JSON.stringify(bundle, null, 2)
}

/** 同步导出 Markdown 文件，并异步补齐引用到的图片 / 小体积 PDF 资源。 */
export async function exportWorkspaceBundleWithAssets(
  ws: Workspace,
  appVersion: string,
  readAssetFn: (path: string) => Promise<Uint8Array>,
  opts: { maxPdfBytes?: number } = {},
): Promise<ExportWorkspaceBundleWithAssetsResult> {
  const maxPdfBytes = opts.maxPdfBytes ?? 25 * 1024 * 1024
  const assets: Record<string, string> = {}
  const skippedAssets: string[] = []
  for (const path of collectWorkspaceAssetPaths(ws)) {
    if (!exportableAssetPattern.test(path)) continue
    let bytes: Uint8Array
    try {
      bytes = await readAssetFn(path)
    } catch {
      skippedAssets.push(path)
      continue
    }
    if (pdfAssetPattern.test(path) && bytes.byteLength > maxPdfBytes) {
      skippedAssets.push(path)
      continue
    }
    assets[path] = encodeBytesBase64(bytes)
  }
  const json = exportWorkspaceBundle(ws, appVersion, assets)
  return {
    json,
    bundle: JSON.parse(json) as WorkspaceBundle,
    assetCount: Object.keys(assets).length,
    skippedAssets,
  }
}

/** 严格校验并解析数据包，任何不安全或格式错误的输入都会抛出清晰的中文错误。 */
export function parseWorkspaceBundle(raw: string): {
  bundle: WorkspaceBundle
  workspace: Workspace
  assets: Record<string, Uint8Array>
  stats: BundleStats
} {
  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch {
    throw new Error('数据包不是有效的 JSON 文本')
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed))
    throw new Error('数据包格式无效')
  const bundle = parsed as WorkspaceBundle
  if (bundle.format !== 'folio-workspace-bundle') throw new Error('不是拾序工作区数据包')
  if (bundle.version !== 1) throw new Error(`不支持的数据包版本：${String(bundle.version)}`)
  const files = bundle.files
  if (typeof files !== 'object' || files === null || Array.isArray(files))
    throw new Error('数据包缺少文件清单')
  const entries = Object.entries(files)
  if (entries.length === 0) throw new Error('数据包没有包含任何文件')
  const safeFiles: Record<string, string> = {}
  for (const [path, content] of entries) {
    if (typeof content !== 'string') throw new Error(`数据包文件内容无效：${path}`)
    if (reservedKeys.has(path) || path.includes('..') || path.includes('\\') || path.startsWith('/'))
      throw new Error(`数据包路径不安全：${path}`)
    const match = filePathPattern.exec(path)
    if (path === indexPath) {
      safeFiles[path] = content
    } else if (match) {
      if (reservedKeys.has(match[2])) throw new Error(`数据包路径不安全：${path}`)
      safeFiles[path] = content
    } else {
      throw new Error(`数据包包含不支持的路径：${path}`)
    }
  }
  const assetsField = bundle.assets
  const assets: Record<string, Uint8Array> = {}
  if (assetsField !== undefined) {
    if (typeof assetsField !== 'object' || assetsField === null || Array.isArray(assetsField)) {
      throw new Error('数据包资源清单无效')
    }
    for (const [path, b64] of Object.entries(assetsField)) {
      if (typeof b64 !== 'string') throw new Error(`数据包资源内容无效：${path}`)
      const match = assetPathPattern.exec(path)
      if (!match || reservedKeys.has(match[1]) || path.includes('..') || path.includes('\\')) {
        throw new Error(`数据包资源路径不安全：${path}`)
      }
      try {
        assets[path] = decodeBytesBase64(b64)
      } catch {
        throw new Error(`数据包资源解码失败：${path}`)
      }
    }
  }
  const workspace = parseWorkspace(safeFiles)
  if (workspace.documents.length < 1) throw new Error('数据包至少需要包含一篇文档')
  const stats: BundleStats = {
    docs: workspace.documents.filter((doc) => doc.kind === 'document').length,
    concepts: workspace.documents.filter((doc) => doc.kind === 'concept').length,
    segments: Object.keys(workspace.segments).length,
    assets: Object.keys(assets).length,
  }
  return { bundle, workspace, assets, stats }
}

/** 导入端若重算资产路径，统一修正正文、来源与公式附件中的历史路径。 */
export function remapWorkspaceAssetPaths(ws: Workspace, pathMap: Map<string, string> | Record<string, string>): Workspace {
  const entries = pathMap instanceof Map ? [...pathMap.entries()] : Object.entries(pathMap)
  if (!entries.length) return ws
  const normalizedEntries = entries
    .map(([from, to]) => [normalizeAssetPath(from), normalizeAssetPath(to)] as const)
    .filter((entry): entry is readonly [string, string] => Boolean(entry[0] && entry[1]))
  if (!normalizedEntries.length) return ws
  const normalizedMap = new Map<string, string>(normalizedEntries)

  const segments: Record<string, Segment> = {}
  let changed = false
  for (const [id, segment] of Object.entries(ws.segments)) {
    const body = replaceTextAssetPaths(segment.body, normalizedMap)
    const sourcePath = remapDirectAssetPath(segment.source?.path, normalizedMap)
    const next: Segment =
      body !== segment.body || sourcePath !== segment.source?.path
        ? {
            ...segment,
            body,
            ...(segment.source
              ? {
                  source: {
                    ...segment.source,
                    ...(sourcePath ? { path: sourcePath } : {}),
                  },
                }
              : {}),
          }
        : segment
    if (next !== segment) changed = true
    segments[id] = next
  }

  const documents = ws.documents.map((doc) => {
    const description = replaceTextAssetPaths(doc.description, normalizedMap)
    const pdfPath = remapDirectAssetPath(doc.pdfSource?.path, normalizedMap)
    const items = doc.items.map((item) => {
      const context = item.context ? replaceTextAssetPaths(item.context, normalizedMap) : item.context
      if (context === item.context) return item
      changed = true
      return { ...item, context }
    })
    if (description === doc.description && pdfPath === doc.pdfSource?.path && items.every((item, i) => item === doc.items[i])) {
      return doc
    }
    changed = true
    return {
      ...doc,
      description,
      items,
      ...(doc.pdfSource
        ? {
            pdfSource: {
              ...doc.pdfSource,
              ...(pdfPath ? { path: pdfPath } : {}),
            },
          }
        : {}),
    }
  })

  const formulaAttachments = ws.formulaAttachments
    ? Object.fromEntries(
        Object.entries(ws.formulaAttachments).map(([id, attachment]) => {
          const cropAsset = remapDirectAssetPath(attachment.cropAsset, normalizedMap) ?? attachment.cropAsset
          const pdfPath = remapDirectAssetPath(attachment.source.pdfPath, normalizedMap) ?? attachment.source.pdfPath
          const next =
            cropAsset !== attachment.cropAsset || pdfPath !== attachment.source.pdfPath
              ? {
                  ...attachment,
                  cropAsset,
                  source: { ...attachment.source, pdfPath },
                }
              : attachment
          if (next !== attachment) changed = true
          return [id, next]
        }),
      )
    : undefined

  const flashcards = { ...ws.flashcards }
  for (const [id, card] of Object.entries(flashcards)) {
    const [front, hint, back] = [card.front, card.hint, card.back].map(text => replaceTextAssetPaths(text, normalizedMap))
    if (front === card.front && hint === card.hint && back === card.back) continue
    flashcards[id] = { ...card, front, hint, back }
    changed = true
  }
  if (!changed) return ws
  return {
    ...ws,
    documents,
    segments,
    ...(ws.flashcards ? { flashcards } : {}),
    ...(formulaAttachments ? { formulaAttachments } : ws.formulaAttachments ? { formulaAttachments: ws.formulaAttachments } : {}),
  }
}

const normalizeName = (text: string) => text.trim().normalize('NFC').toLocaleLowerCase()
// Parsed bundles and the in-memory vault can have different property order.
function signature(value: unknown): string {
  return JSON.stringify(value, (_, item) =>
    item && typeof item === 'object' && !Array.isArray(item)
      ? Object.fromEntries(Object.keys(item).sort().map(key => [key, item[key]]))
      : item,
  )
}
function segmentSignature(segment: Segment): string {
  return signature([segment.title, segment.body, segment.tags, segment.kind, segment.color, segment.source])
}
// Compare ordered contents independently of generated placement IDs and free canvas coordinates.
function documentSignature(ws: Workspace, doc: NoteDocument): string {
  const items = doc.items.map(({ segmentId, reference, context, slice, sliceAnchor, derivationBlocks, groupId, collapsed }) => {
    const s = ws.segments[segmentId]
    return [reference ? segmentId : null, s && segmentSignature(s), context, slice, sliceAnchor, derivationBlocks, groupId, collapsed]
  })
  return signature([doc.kind, doc.title, doc.description, doc.pdfSource, items, doc.frames])
}
function hasLink(links: Link[], a: string, b: string): boolean {
  return links.some(
    (link) => (link.a === a && link.b === b) || (!link.kind && link.a === b && link.b === a),
  )
}

/**
 * 将 incoming 安全合并进 current，绝不丢失现有文档与碎片。
 * 同 ID 且内容完全一致的普通文档被跳过；同名概念聚合进现有概念页；其余冲突 ID 自动重映射。
 */
export function mergeWorkspaces(current: Workspace, incoming: Workspace): MergeResult {
  const resultDocs: NoteDocument[] = current.documents.map((doc) => ({ ...doc, items: [...doc.items] }))
  const docById = new Map(resultDocs.map((doc) => [doc.id, doc]))
  const segments: Record<string, Segment> = { ...current.segments }
  const links = [...current.links]
  const history = [...current.history]

  const docIds = new Set(current.documents.map((doc) => doc.id))
  const segIds = new Set(Object.keys(current.segments))
  const placeIds = new Set(current.documents.flatMap((doc) => doc.items.map((item) => item.id)))
  const historyIds = new Set(current.history.map((entry) => entry.id))
  const frameIds = new Set(current.documents.flatMap((doc) => (doc.frames ?? []).map((frame) => frame.id)))

  const fresh = (prefix: string, taken: Set<string>) => {
    let id = uid(prefix)
    while (taken.has(id)) id = uid(prefix)
    taken.add(id)
    return id
  }

  // 预重映射所有与 current 冲突的碎片 ID 与位置 ID（默认保持不变）。
  const segIdMap = new Map<string, string>()
  for (const id of Object.keys(incoming.segments)) segIdMap.set(id, id)
  for (const id of Object.keys(incoming.segments)) if (segIds.has(id)) segIdMap.set(id, fresh('s', segIds))

  const placeIdMap = new Map<string, string>()
  for (const doc of incoming.documents) for (const item of doc.items) placeIdMap.set(item.id, item.id)
  for (const doc of incoming.documents)
    for (const item of doc.items) if (placeIds.has(item.id)) placeIdMap.set(item.id, fresh('p', placeIds))

  const docIdMap = new Map<string, string>()
  for (const doc of incoming.documents) docIdMap.set(doc.id, doc.id)

  const skipped = new Set<string>()
  const mergeTarget = new Map<string, string>()
  const duplicateSegments = new Set<string>()
  let addedDocs = 0
  let updatedConcepts = 0
  let skippedDocs = 0
  let addedSegments = 0

  // 第一遍：决定跳过 / 聚合 / 新增，并分配文档 ID。
  for (const inDoc of incoming.documents) {
    if (inDoc.kind !== 'concept') {
      const existing = current.documents.find((doc) => doc.id === inDoc.id)
      if (existing && documentSignature(current, existing) === documentSignature(incoming, inDoc)) {
        // References in other documents must resolve to the retained owners.
        inDoc.items.forEach((item, index) => {
          const retained = existing.items[index]
          placeIdMap.set(item.id, retained.id)
          if (!item.reference) segIdMap.set(item.segmentId, retained.segmentId)
        })
        skipped.add(inDoc.id)
        skippedDocs++
        continue
      }
    } else {
      const existingConcept = resultDocs.find(
        (doc) => doc.kind === 'concept' && normalizeName(doc.title) === normalizeName(inDoc.title),
      )
      if (existingConcept) {
        mergeTarget.set(inDoc.id, existingConcept.id)
        updatedConcepts++
        const existingOwn = new Map(
          Object.values(current.segments)
            .filter((segment) => segment.documentId === existingConcept.id)
            .map((segment) => [segmentSignature(segment), segment.id]),
        )
        for (const segment of Object.values(incoming.segments)) {
          if (segment.documentId !== inDoc.id) continue
          const same = existingOwn.get(segmentSignature(segment))
          if (same) {
            segIdMap.set(segment.id, same)
            duplicateSegments.add(segment.id)
          }
        }
        continue
      }
    }
    if (docIds.has(inDoc.id)) docIdMap.set(inDoc.id, fresh('doc', docIds))
    else docIds.add(inDoc.id)
    addedDocs++
  }

  // 第二遍（先碎片后位置）：先把所有自有碎片落到目标文档，再补位置，避免跨文档引用悬空。
  for (const inDoc of incoming.documents) {
    if (skipped.has(inDoc.id)) continue
    const targetId = mergeTarget.get(inDoc.id) ?? docIdMap.get(inDoc.id)!
    if (!docById.has(targetId)) {
      const created: NoteDocument = { ...inDoc, id: targetId, items: [] }
      delete created.frames
      docById.set(targetId, created)
      resultDocs.push(created)
    }
    for (const segment of Object.values(incoming.segments)) {
      if (segment.documentId !== inDoc.id) continue
      if (duplicateSegments.has(segment.id)) continue
      const newSegId = segIdMap.get(segment.id)!
      if (segments[newSegId]) continue
      segments[newSegId] = { ...segment, id: newSegId, documentId: targetId }
      addedSegments++
    }
  }
  for (const inDoc of incoming.documents) {
    if (skipped.has(inDoc.id)) continue
    const target = docById.get(mergeTarget.get(inDoc.id) ?? docIdMap.get(inDoc.id)!)!
    const isMerge = mergeTarget.has(inDoc.id)
    for (const item of inDoc.items) {
      const newSegId = segIdMap.get(item.segmentId)!
      if (!segments[newSegId]) continue
      if (isMerge) {
        const retained = target.items.find(p => p.segmentId === newSegId &&
          (item.reference
            ? p.reference && signature([p.context, p.slice, p.sliceAnchor]) === signature([item.context, item.slice, item.sliceAnchor])
            : !p.reference && duplicateSegments.has(item.segmentId)))
        if (retained) {
          placeIdMap.set(item.id, retained.id)
          continue
        }
      }
      const newPlaceId = placeIdMap.get(item.id)!
      if (target.items.some((p) => p.id === newPlaceId)) continue
      const placement: Placement = { ...item, id: newPlaceId, segmentId: newSegId }
      target.items.push(placement)
    }
  }

  const finalDocMap = new Map<string, string>()
  for (const doc of incoming.documents) {
    finalDocMap.set(doc.id, mergeTarget.get(doc.id) ?? docIdMap.get(doc.id) ?? doc.id)
  }

  // 重映射双链，保留方向、类型、短注与行级溯源；跳过悬空引用与重复项。
  const linkIds = new Set(links.flatMap(link => link.id ? [link.id] : []))
  for (const link of incoming.links) {
    const a = segIdMap.get(link.a)
    const b = segIdMap.get(link.b)
    if (!a || !b || !segments[a] || !segments[b]) continue
    if (hasLink(links, a, b)) continue
    const documentId = link.documentId ? (finalDocMap.get(link.documentId) ?? link.documentId) : undefined
    const id = link.id && linkIds.has(link.id) ? fresh('link', linkIds) : link.id
    if (id) linkIds.add(id)
    links.push({
      ...link,
      ...(id ? { id } : {}),
      a,
      b,
      ...(documentId ? { documentId } : {}),
      rowRefs: link.rowRefs ? link.rowRefs.map((ref) => ({ ...ref })) : undefined,
    })
  }

  // 合并宣纸组框，重映射成员位置 ID；成员缺失或组框为空则跳过。
  for (const inDoc of incoming.documents) {
    if (skipped.has(inDoc.id) || !inDoc.frames?.length) continue
    const target = docById.get(mergeTarget.get(inDoc.id) ?? docIdMap.get(inDoc.id)!)!
    const added: CanvasFrame[] = []
    for (const frame of inDoc.frames) {
      const memberIds = frame.memberIds
        .map((id) => placeIdMap.get(id)!)
        .filter((id) => target.items.some((item) => item.id === id))
      if (!memberIds.length) continue
      if (target.frames?.some(f => signature(f) === signature({ ...frame, memberIds }))) continue
      let id = frame.id
      if (frameIds.has(id)) id = fresh('frame', frameIds)
      frameIds.add(id)
      added.push({ ...frame, id, memberIds })
    }
    if (added.length) target.frames = [...(target.frames ?? []), ...added]
  }

  for (const entry of incoming.history) {
    const documentId = finalDocMap.get(entry.documentId)
    if (!documentId) continue
    const segmentId = segIdMap.get(entry.segmentId)
    const targetId = entry.targetId ? segIdMap.get(entry.targetId) : undefined
    if (!segmentId || !segments[segmentId]) continue
    if (targetId !== undefined && !segments[targetId]) continue
    const order = entry.order.map(id => placeIdMap.get(id) ?? id)
    const mapped = { ...entry, documentId, segmentId, order, ...(targetId ? { targetId } : {}) }
    if (historyIds.has(entry.id)) {
      if (documentId === entry.documentId && segmentId === entry.segmentId) continue
      mapped.id = fresh('h', historyIds)
    }
    historyIds.add(mapped.id)
    history.push(mapped)
  }

  // 合并公式附件：重映射 cardId（与碎片 ID 同步）与附件 id，丢弃悬空记录。
  const formulaAttachments: Record<string, FormulaAttachment> = { ...(current.formulaAttachments ?? {}) }
  const faIds = new Set(Object.keys(formulaAttachments))
  for (const [id, attachment] of Object.entries(incoming.formulaAttachments ?? {})) {
    const cardId = segIdMap.get(attachment.cardId)
    if (!cardId || !segments[cardId]) continue
    if (signature(formulaAttachments[id]) === signature({ ...attachment, cardId })) continue
    let nextId = id
    if (faIds.has(nextId)) nextId = fresh('fa', faIds)
    faIds.add(nextId)
    formulaAttachments[nextId] = { ...attachment, id: nextId, cardId }
  }

  // 重映射连续摘录挂载点（Placement.id），目标卡片不存在时优雅重置。
  for (const inDoc of incoming.documents) {
    if (skipped.has(inDoc.id)) continue
    const session = inDoc.pdfStreamSession
    if (!session) continue
    const target = docById.get(mergeTarget.get(inDoc.id) ?? docIdMap.get(inDoc.id)!)!
    const lastId = session.lastSnappedPlacementId ? placeIdMap.get(session.lastSnappedPlacementId) : null
    const exists = lastId ? target.items.some((p) => p.id === lastId) : false
    target.pdfStreamSession = { enabled: Boolean(session.enabled), lastSnappedPlacementId: exists ? lastId! : null }
  }

  // 合并学习伴侣：日程去重合并（同 id 保留现有）；闪卡卡组重映射 id，闪卡跟随卡组重映射并丢弃悬空。
  const schedules: Record<string, ScheduleItem> = { ...(current.schedules ?? {}) }
  const scheduleIds = new Set(Object.keys(schedules))
  for (const [id, item] of Object.entries(incoming.schedules ?? {})) {
    const link = item.link && { ...item.link }
    if (link?.documentId) link.documentId = finalDocMap.get(link.documentId)
    if (link?.segmentId) link.segmentId = segIdMap.get(link.segmentId)
    const mapped = link ? { ...item, link } : item
    if (signature(schedules[id]) === signature(mapped)) continue
    let nextId = id
    if (scheduleIds.has(nextId)) nextId = fresh('sch', scheduleIds)
    scheduleIds.add(nextId)
    schedules[nextId] = { ...mapped, id: nextId }
  }

  const flashcardDecks: Record<string, FlashcardDeck> = { ...(current.flashcardDecks ?? {}) }
  const deckIds = new Set(Object.keys(flashcardDecks))
  const deckIdMap = new Map<string, string>()
  for (const [id, deck] of Object.entries(incoming.flashcardDecks ?? {})) {
    deckIdMap.set(id, id)
    if (deckIds.has(id) && signature(flashcardDecks[id]) !== signature(deck)) deckIdMap.set(id, fresh('deck', deckIds))
  }
  for (const [id, deck] of Object.entries(incoming.flashcardDecks ?? {})) {
    const nextId = deckIdMap.get(id)!
    deckIds.add(nextId)
    flashcardDecks[nextId] = { ...deck, id: nextId }
  }

  const flashcards: Record<string, Flashcard> = { ...(current.flashcards ?? {}) }
  const cardIds = new Set(Object.keys(flashcards))
  for (const [id, card] of Object.entries(incoming.flashcards ?? {})) {
    const deckId = deckIdMap.get(card.deckId)
    if (!deckId || !flashcardDecks[deckId]) continue
    if (signature(flashcards[id]) === signature({ ...card, deckId })) continue
    let nextId = id
    if (cardIds.has(nextId)) nextId = fresh('card', cardIds)
    cardIds.add(nextId)
    flashcards[nextId] = { ...card, id: nextId, deckId }
  }

  const workspace: Workspace = { version: 1, documents: resultDocs, segments, links, history }
  if (Object.keys(formulaAttachments).length) workspace.formulaAttachments = formulaAttachments
  if (Object.keys(schedules).length) workspace.schedules = schedules
  if (Object.keys(flashcardDecks).length) workspace.flashcardDecks = flashcardDecks
  if (Object.keys(flashcards).length) workspace.flashcards = flashcards
  return {
    workspace,
    addedDocs,
    updatedConcepts,
    skippedDocs,
    addedSegments,
  }
}
