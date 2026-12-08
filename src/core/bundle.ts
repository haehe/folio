import { parseWorkspace, serializeWorkspace } from './markdown'
import {
  uid,
  type CanvasFrame,
  type Link,
  type NoteDocument,
  type Placement,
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
}

export interface BundleStats {
  docs: number
  concepts: number
  segments: number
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
const indexPath = '.chenxi/index.json'

/** 打包为格式化 JSON 字符串，供下载或复制。 */
export function exportWorkspaceBundle(ws: Workspace, appVersion: string): string {
  const bundle: WorkspaceBundle = {
    format: 'folio-workspace-bundle',
    version: 1,
    appVersion,
    exportedAt: new Date().toISOString(),
    files: serializeWorkspace(ws),
  }
  return JSON.stringify(bundle, null, 2)
}

/** 严格校验并解析数据包，任何不安全或格式错误的输入都会抛出清晰的中文错误。 */
export function parseWorkspaceBundle(raw: string): {
  bundle: WorkspaceBundle
  workspace: Workspace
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
  const workspace = parseWorkspace(safeFiles)
  if (workspace.documents.length < 1) throw new Error('数据包至少需要包含一篇文档')
  const stats: BundleStats = {
    docs: workspace.documents.filter((doc) => doc.kind === 'document').length,
    concepts: workspace.documents.filter((doc) => doc.kind === 'concept').length,
    segments: Object.keys(workspace.segments).length,
  }
  return { bundle, workspace, stats }
}

const normalizeName = (text: string) => text.trim().normalize('NFC').toLocaleLowerCase()
function segmentSignature(segment: Segment): string {
  return JSON.stringify([segment.title, segment.body, segment.tags, segment.kind, segment.color])
}
/** 文档自有碎片内容的顺序无关指纹，用于判断两份同 ID 文档是否内容一致。 */
function ownSignature(ws: Workspace, documentId: string): string {
  return Object.values(ws.segments)
    .filter((segment) => segment.documentId === documentId)
    .map(segmentSignature)
    .sort()
    .join('\u0000')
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
      if (existing && existing.title === inDoc.title && ownSignature(current, existing.id) === ownSignature(incoming, inDoc.id)) {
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
      if (isMerge && !item.reference && duplicateSegments.has(item.segmentId)) continue
      const newPlaceId = placeIdMap.get(item.id)!
      if (target.items.some((p) => p.id === newPlaceId)) continue
      if (
        isMerge &&
        item.reference &&
        target.items.some((p) => p.reference && p.segmentId === newSegId && (p.context ?? '') === (item.context ?? ''))
      )
        continue
      const placement: Placement = { ...item, id: newPlaceId, segmentId: newSegId }
      target.items.push(placement)
    }
  }

  const finalDocMap = new Map<string, string>()
  for (const doc of incoming.documents) {
    finalDocMap.set(doc.id, mergeTarget.get(doc.id) ?? docIdMap.get(doc.id) ?? doc.id)
  }

  // 重映射双链，保留方向、类型、短注与行级溯源；跳过悬空引用与重复项。
  for (const link of incoming.links) {
    const a = segIdMap.get(link.a)
    const b = segIdMap.get(link.b)
    if (!a || !b || !segments[a] || !segments[b]) continue
    if (hasLink(links, a, b)) continue
    const documentId = link.documentId ? (finalDocMap.get(link.documentId) ?? link.documentId) : undefined
    links.push({
      ...link,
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
      let id = frame.id
      if (frameIds.has(id)) id = fresh('frame', frameIds)
      frameIds.add(id)
      added.push({ ...frame, id, memberIds })
    }
    if (added.length) target.frames = [...(target.frames ?? []), ...added]
  }

  for (const entry of incoming.history) {
    const documentId = finalDocMap.get(entry.documentId) ?? entry.documentId
    const segmentId = segIdMap.get(entry.segmentId)
    const targetId = entry.targetId ? segIdMap.get(entry.targetId) : undefined
    if (!segmentId || !segments[segmentId]) continue
    if (targetId !== undefined && !segments[targetId]) continue
    if (historyIds.has(entry.id)) continue
    historyIds.add(entry.id)
    history.push({ ...entry, documentId, segmentId, ...(targetId ? { targetId } : {}) })
  }

  return {
    workspace: { version: 1, documents: resultDocs, segments, links, history },
    addedDocs,
    updatedConcepts,
    skippedDocs,
    addedSegments,
  }
}
