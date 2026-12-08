import type { Link, LinkKind, NoteDocument, Placement, Position, Workspace } from './model'
import { cardHeight, cardWidth, stackGap, stackedGroupPositions, type CardHeights } from './layout'

export type LayoutScope = 'global' | { kind: 'cluster'; seedPlacementId: string }

export interface Lineage {
  upstream: string[]
  downstream: string[]
  parallel: string[]
}

export interface BusRoute {
  a: string
  b: string
  kind: LinkKind | 'legacy'
  linkCount: number
  path: string
  labelX: number
  labelY: number
  x1: number
  y1: number
  x2: number
  y2: number
  /** hierarchy/derive 的目标顶端口坐标（用于克制锚点圆点）。 */
  endX?: number
  endY?: number
  rowCount: number
}

export type CanvasSnapSide = 'left' | 'right' | 'top' | 'bottom'

const gapX = 52
const layerGap = 88
const clusterGap = 104
const isolatedGapX = 52
const isolatedGapY = 92
const round = (n: number) => Math.round(n)

function segmentMap(items: Placement[]): Map<string, Placement> {
  const map = new Map<string, Placement>()
  for (const item of items) if (!map.has(item.segmentId)) map.set(item.segmentId, item)
  return map
}

function frameOf(doc: NoteDocument): Map<string, string> {
  const map = new Map<string, string>()
  for (const frame of doc.frames ?? []) for (const id of frame.memberIds) map.set(id, frame.id)
  return map
}

function collapsedSet(doc: NoteDocument): Set<string> {
  const collapsed = new Set<string>()
  const frameOfMap = frameOf(doc)
  const collapsedFrames = new Set((doc.frames ?? []).filter((f) => f.collapsed).map((f) => f.id))
  for (const item of doc.items) {
    if (item.collapsed) collapsed.add(item.id)
    const frame = frameOfMap.get(item.id)
    if (frame && collapsedFrames.has(frame)) collapsed.add(item.id)
  }
  return collapsed
}

/** 全部边（任意类型）、组框成员与 groupId 拼接块构成的无向连通分量。 */
function connectedComponents(doc: NoteDocument, links: Link[]): Set<string>[] {
  const bySeg = segmentMap(doc.items)
  const adj = new Map<string, Set<string>>()
  for (const item of doc.items) adj.set(item.id, new Set())
  const addEdge = (a: string, b: string) => {
    adj.get(a)?.add(b)
    adj.get(b)?.add(a)
  }
  for (const link of links) {
    const a = bySeg.get(link.a),
      b = bySeg.get(link.b)
    if (a && b) addEdge(a.id, b.id)
  }
  for (const frame of doc.frames ?? []) {
    const members = frame.memberIds.filter((id) => adj.has(id))
    for (let i = 1; i < members.length; i++) addEdge(members[0], members[i])
  }
  // 同一 groupId 视为一个整体块，避免拆散。
  const byGroup = new Map<string, string[]>()
  for (const item of doc.items) {
    if (!item.groupId) continue
    const list = byGroup.get(item.groupId) ?? []
    list.push(item.id)
    byGroup.set(item.groupId, list)
  }
  for (const members of byGroup.values()) for (let i = 1; i < members.length; i++) addEdge(members[0], members[i])

  const seen = new Set<string>()
  const components: Set<string>[] = []
  for (const item of doc.items) {
    if (seen.has(item.id)) continue
    const comp = new Set<string>()
    const stack = [item.id]
    while (stack.length) {
      const id = stack.pop()!
      if (seen.has(id)) continue
      seen.add(id)
      comp.add(id)
      for (const next of adj.get(id) ?? []) if (!seen.has(next)) stack.push(next)
    }
    components.push(comp)
  }
  return components
}

/** 单个关系簇的严格分层排布（局部坐标从 0 起，允许为负）。 */
function layoutCluster(
  cluster: Set<string>,
  doc: NoteDocument,
  links: Link[],
  heights: CardHeights,
  frameOfMap: Map<string, string>,
  collapsed: Set<string>,
  spacingScale = 1,
): Map<string, Position> {
  const colGap = Math.max(24, Math.round(gapX * spacingScale))
  const rowGap = Math.max(56, Math.round(layerGap * spacingScale))
  const bySeg = segmentMap(doc.items)
  const byId = new Map(doc.items.map((item) => [item.id, item]))
  const ids = [...cluster]

  // 1. groupId 拼接块（竖排整体）。
  const gidOf = new Map<string, string>()
  for (const id of ids) {
    const gid = byId.get(id)!.groupId
    if (gid) gidOf.set(id, gid)
  }
  const blocks: string[][] = []
  const blockOf = new Map<string, string>()
  const seenBlock = new Set<string>()
  for (const id of ids) {
    if (seenBlock.has(id)) continue
    const gid = gidOf.get(id)
    if (gid) {
      const members = ids
        .filter((x) => gidOf.get(x) === gid)
        .sort((a, b) => byId.get(a)!.y - byId.get(b)!.y)
      for (const m of members) {
        seenBlock.add(m)
        blockOf.set(m, members[0])
      }
      blocks.push(members)
    } else {
      seenBlock.add(id)
      blockOf.set(id, id)
      blocks.push([id])
    }
  }
  const blockHeight = new Map<string, number>()
  const blockWidth = new Map<string, number>()
  for (const block of blocks) {
    blockWidth.set(block[0], cardWidth)
    blockHeight.set(block[0], block.reduce((sum, id) => sum + cardHeight(byId.get(id)!, heights) + stackGap, -stackGap))
  }

  // 2. hierarchy / derive 有向骨架（block -> block）。
  const childrenOf = new Map<string, string[]>()
  const parentsOf = new Map<string, string[]>()
  for (const block of blocks) {
    childrenOf.set(block[0], [])
    parentsOf.set(block[0], [])
  }
  for (const link of links) {
    if (link.kind !== 'hierarchy' && link.kind !== 'derive') continue
    const a = bySeg.get(link.a),
      b = bySeg.get(link.b)
    if (!a || !b || !cluster.has(a.id) || !cluster.has(b.id)) continue
    if (collapsed.has(a.id)) continue
    const ba = blockOf.get(a.id)!,
      bb = blockOf.get(b.id)!
    if (ba === bb) continue
    if (!childrenOf.get(ba)!.includes(bb)) childrenOf.get(ba)!.push(bb)
    if (!parentsOf.get(bb)!.includes(ba)) parentsOf.get(bb)!.push(ba)
  }

  // 3. parallel / legacy 无向邻接 -> 平行组（block 左右并排）。
  const parAdj = new Map<string, Set<string>>()
  for (const block of blocks) parAdj.set(block[0], new Set())
  for (const link of links) {
    if (link.kind && link.kind !== 'parallel') continue
    const a = bySeg.get(link.a),
      b = bySeg.get(link.b)
    if (!a || !b || !cluster.has(a.id) || !cluster.has(b.id)) continue
    const ba = blockOf.get(a.id)!,
      bb = blockOf.get(b.id)!
    if (ba === bb) continue
    parAdj.get(ba)!.add(bb)
    parAdj.get(bb)!.add(ba)
  }
  const groupOf = new Map<string, string>()
  const groups: string[][] = []
  const seenGroup = new Set<string>()
  const blockMinX = (key: string) => Math.min(...blocks.find((b) => b[0] === key)!.map((id) => byId.get(id)!.x))
  for (const block of blocks) {
    const key = block[0]
    if (seenGroup.has(key)) continue
    const group: string[] = []
    const stack = [key]
    while (stack.length) {
      const cur = stack.pop()!
      if (seenGroup.has(cur)) continue
      seenGroup.add(cur)
      group.push(cur)
      for (const next of parAdj.get(cur) ?? []) if (!seenGroup.has(next)) stack.push(next)
    }
    group.sort((a, b) => blockMinX(a) - blockMinX(b))
    for (const m of group) groupOf.set(m, group[0])
    groups.push(group)
  }
  const groupWidth = new Map<string, number>()
  const groupMaxH = new Map<string, number>()
  for (const group of groups) {
    groupWidth.set(group[0], group.reduce((sum, key) => sum + blockWidth.get(key)! + colGap, -colGap))
    groupMaxH.set(group[0], Math.max(...group.map((key) => blockHeight.get(key)!)))
  }
  const groupMinX = (key: string) => {
    const g = groups.find((gr) => gr[0] === key) ?? [key]
    return Math.min(...g.map((b) => blockMinX(b)))
  }

  // 4. 超节点 DAG（group -> group）。
  const superChildren = new Map<string, Set<string>>()
  const superParents = new Map<string, Set<string>>()
  for (const group of groups) {
    superChildren.set(group[0], new Set())
    superParents.set(group[0], new Set())
  }
  for (const [parent, kids] of childrenOf) {
    const pg = groupOf.get(parent)!
    for (const kid of kids) {
      const kg = groupOf.get(kid)!
      if (pg === kg) continue
      superChildren.get(pg)!.add(kg)
      superParents.get(kg)!.add(pg)
    }
  }

  const superKeys = groups.map((g) => g[0])
  const indeg = new Map<string, number>(superKeys.map((k) => [k, superParents.get(k)!.size]))
  const superLayer = new Map<string, number>()
  const queue = superKeys.filter((k) => indeg.get(k) === 0)
  for (const k of queue) superLayer.set(k, 0)
  let qi = 0
  while (qi < queue.length) {
    const k = queue[qi++]
    for (const child of superChildren.get(k) ?? []) {
      const next = (superLayer.get(k) ?? 0) + 1
      if (!superLayer.has(child) || superLayer.get(child)! < next) superLayer.set(child, next)
      indeg.set(child, indeg.get(child)! - 1)
      if (indeg.get(child) === 0) queue.push(child)
    }
  }
  for (const k of superKeys) if (!superLayer.has(k)) superLayer.set(k, 0)

  // ALAP 下沉（sink-pulled）：有子节点的超节点尽量贴近其最浅子层，
  // 避免无父支路源头孤悬最顶层；迭代直到稳定。
  for (let round = 0; round < 8; round++) {
    let changed = false
    for (const k of superKeys) {
      const children = [...(superChildren.get(k) ?? [])]
      if (!children.length) continue
      const minChild = Math.min(...children.map((c) => superLayer.get(c)!))
      const target = minChild - 1
      if (target > (superLayer.get(k) ?? 0)) {
        superLayer.set(k, target)
        changed = true
      }
    }
    if (!changed) break
  }

  const bySuperLayer = new Map<number, string[]>()
  for (const k of superKeys) {
    const l = superLayer.get(k)!
    const list = bySuperLayer.get(l) ?? []
    list.push(k)
    bySuperLayer.set(l, list)
  }
  const layerOrder = [...bySuperLayer.keys()].sort((a, b) => a - b)

  // 层内排序：重心 + 同组框聚拢。
  const frameKeyOfGroup = new Map<string, string | undefined>()
  for (const group of groups) {
    const frames = new Set(group.flatMap((key) => blocks.find((b) => b[0] === key)!.map((id) => frameOfMap.get(id))).filter((f): f is string => Boolean(f)))
    frameKeyOfGroup.set(group[0], frames.size === 1 ? [...frames][0] : undefined)
  }
  const sortedLayers: string[][] = []
  let prevOrder = new Map<string, number>()
  for (const l of layerOrder) {
    let nodes = bySuperLayer.get(l)!
    if (l === 0) nodes = nodes.slice().sort((a, b) => groupMinX(a) - groupMinX(b))
    else {
      nodes = nodes.slice().sort((a, b) => {
        const avg = (xs: number[]) => (xs.length ? xs.reduce((s, v) => s + v, 0) / xs.length : Number.MAX_SAFE_INTEGER)
        const ba = [...(superParents.get(a) ?? [])].map((p) => prevOrder.get(p) ?? 0)
        const bb = [...(superParents.get(b) ?? [])].map((p) => prevOrder.get(p) ?? 0)
        return avg(ba) - avg(bb) || groupMinX(a) - groupMinX(b)
      })
    }
    const emitted = new Set<string>()
    const clustered: string[] = []
    for (const k of nodes) {
      if (emitted.has(k)) continue
      const frame = frameKeyOfGroup.get(k)
      if (frame) {
        for (const k2 of nodes) if (!emitted.has(k2) && frameKeyOfGroup.get(k2) === frame) {
          clustered.push(k2)
          emitted.add(k2)
        }
      } else {
        clustered.push(k)
        emitted.add(k)
      }
    }
    nodes = clustered
    sortedLayers.push(nodes)
    prevOrder = new Map(nodes.map((k, i) => [k, i]))
  }

  // 5. 自底向上确定 x（父组居中于子组群上方，叶组顺序排开）。
  const superX = new Map<string, number>()
  let nextLeafX = 0
  for (let li = sortedLayers.length - 1; li >= 0; li--) {
    const nodes = sortedLayers[li]
    const raw = new Map<string, number>()
    const leaves: string[] = []
    for (const k of nodes) {
      const kids = [...(superChildren.get(k) ?? [])].filter((c) => superX.has(c))
      if (kids.length) {
        const centers = kids.map((c) => superX.get(c)! + groupWidth.get(c)! / 2)
        raw.set(k, (Math.min(...centers) + Math.max(...centers)) / 2 - groupWidth.get(k)! / 2)
      } else {
        leaves.push(k)
      }
    }
    for (const k of leaves) {
      raw.set(k, nextLeafX)
      nextLeafX += groupWidth.get(k)! + colGap
    }
    const ordered = nodes.slice().sort((a, b) => raw.get(a)! - raw.get(b)!)
    let cursor = raw.get(ordered[0])!
    for (const k of ordered) {
      let x = raw.get(k)!
      if (x < cursor) x = cursor
      superX.set(k, x)
      cursor = x + groupWidth.get(k)! + colGap
    }
  }

  // 6. 自顶向下居中 pass：多因结论卡居中到前提群正下方，并保证同层不重叠。
  for (const l of layerOrder) {
    const nodes = sortedLayers[l]
    for (const k of nodes) {
      const parents = [...(superParents.get(k) ?? [])]
      if (parents.length > 1) {
        const centers = parents.map((p) => superX.get(p)! + groupWidth.get(p)! / 2)
        superX.set(k, (Math.min(...centers) + Math.max(...centers)) / 2 - groupWidth.get(k)! / 2)
      }
    }
    const ordered = nodes.slice().sort((a, b) => superX.get(a)! - superX.get(b)!)
    let cursor = superX.get(ordered[0])!
    for (const k of ordered) {
      if (superX.get(k)! < cursor) superX.set(k, cursor)
      cursor = superX.get(k)! + groupWidth.get(k)! + colGap
    }
  }

  // 7. 各层 y。
  const layerTop = new Map<number, number>()
  let y = 0
  for (const l of layerOrder) {
    layerTop.set(l, y)
    y += Math.max(0, ...bySuperLayer.get(l)!.map((k) => groupMaxH.get(k)!)) + rowGap
  }

  // 8. 展开：group -> block 左右并排 -> 成员竖排。
  const positions = new Map<string, Position>()
  for (const group of groups) {
    const gx = superX.get(group[0])!
    const gy = layerTop.get(superLayer.get(group[0])!)!
    let bx = gx
    for (const key of group) {
      const block = blocks.find((b) => b[0] === key)!
      let my = gy
      for (const id of block) {
        positions.set(id, { x: round(bx), y: round(my) })
        my += cardHeight(byId.get(id)!, heights) + stackGap
      }
      bx += blockWidth.get(key)! + colGap
    }
  }
  return positions
}

interface Box {
  minX: number
  minY: number
  width: number
  height: number
}
function bboxOf(local: Map<string, Position>, ids: Set<string>, doc: NoteDocument, heights: CardHeights): Box {
  let minX = Infinity,
    minY = Infinity,
    maxX = -Infinity,
    maxY = -Infinity
  const byId = new Map(doc.items.map((item) => [item.id, item]))
  for (const id of ids) {
    const p = local.get(id)!
    const h = cardHeight(byId.get(id)!, heights)
    minX = Math.min(minX, p.x)
    minY = Math.min(minY, p.y)
    maxX = Math.max(maxX, p.x + cardWidth)
    maxY = Math.max(maxY, p.y + h)
  }
  return { minX, minY, width: maxX - minX, height: maxY - minY }
}
function applyOffset(
  local: Map<string, Position>,
  ids: Set<string>,
  result: Map<string, Position>,
  ox: number,
  oy: number,
) {
  for (const id of ids) {
    const p = local.get(id)!
    result.set(id, { x: round(p.x + ox), y: round(p.y + oy) })
  }
}

function componentSortKey(comp: Set<string>, doc: NoteDocument) {
  const items = doc.items.filter((item) => comp.has(item.id))
  return {
    x: Math.min(...items.map((item) => item.x)),
    y: Math.min(...items.map((item) => item.y)),
  }
}

function componentHasRelations(comp: Set<string>, doc: NoteDocument, links: Link[]) {
  const bySeg = segmentMap(doc.items)
  for (const link of links) {
    const a = bySeg.get(link.a)
    const b = bySeg.get(link.b)
    if (a && b && comp.has(a.id) && comp.has(b.id)) return true
  }
  return (doc.frames ?? []).some((frame) => frame.memberIds.filter((id) => comp.has(id)).length > 1)
}

function isolatedBlockLayout(comp: Set<string>, doc: NoteDocument, heights: CardHeights) {
  const items = doc.items.filter((item) => comp.has(item.id))
  return stackedGroupPositions(items, heights)
}

/**
 * 自动排布：关系簇内部严格分层（parallel 同层并排、hierarchy/derive 严格父子分层、
 * 重心排序、多因居中、groupId 竖排块、同层与层距随间距倍率缩放（默认 52px / 88px，下限 24px / 56px）；多个簇左到右；
 * 独立卡片统一排在外围网格（逐行累加高度，绝不压盖）。
 */
export function computeLayeredLayout(
  doc: NoteDocument,
  links: Link[],
  heights: CardHeights = {},
  scope: LayoutScope = 'global',
  spacingScale = 1,
  respectCollapsed = true,
): Map<string, Position> {
  const cg = Math.round(clusterGap * spacingScale)
  const igx = Math.max(4, Math.round(isolatedGapX * spacingScale))
  const igy = Math.max(8, Math.round(isolatedGapY * spacingScale))
  const gridGap = Math.max(16, Math.round(96 * spacingScale))
  const items = doc.items
  const result = new Map(items.map((item) => [item.id, { x: item.x, y: item.y }]))
  if (!items.length) return result
  const frameOfMap = frameOf(doc)
  const collapsed = respectCollapsed ? collapsedSet(doc) : new Set<string>()
  const components = connectedComponents(doc, links)

  if (scope !== 'global') {
    const comp = components.find((c) => c.has(scope.seedPlacementId))
    if (!comp || comp.size <= 1) return result
    const local = layoutCluster(comp, doc, links, heights, frameOfMap, collapsed, spacingScale)
    const box = bboxOf(local, comp, doc, heights)
    const members = [...comp]
    const minX = Math.min(...members.map((id) => doc.items.find((item) => item.id === id)!.x))
    const minY = Math.min(...members.map((id) => doc.items.find((item) => item.id === id)!.y))
    applyOffset(local, comp, result, minX - box.minX, minY - box.minY)
    return result
  }

  const orderedComponents = components.slice().sort((a, b) => {
    const pa = componentSortKey(a, doc)
    const pb = componentSortKey(b, doc)
    return pa.y - pb.y || pa.x - pb.x
  })
  const clusters: Set<string>[] = []
  const isolated: Set<string>[] = []
  for (const comp of orderedComponents) {
    if (comp.size <= 1 || !componentHasRelations(comp, doc, links)) isolated.push(comp)
    else clusters.push(comp)
  }

  const laid = clusters.map((comp) => {
    const local = layoutCluster(comp, doc, links, heights, frameOfMap, collapsed, spacingScale)
    const box = bboxOf(local, comp, doc, heights)
    return { comp, local, box }
  })

  let cursorX = 35
  let cursorY = 55
  let rowBottom = 55
  const maxRowWidth = 1600
  for (const c of laid) {
    if (cursorX + c.box.width > 35 + maxRowWidth && cursorX > 35) {
      cursorX = 35
      cursorY = rowBottom + cg
    }
    applyOffset(c.local, c.comp, result, cursorX - c.box.minX, cursorY - c.box.minY)
    cursorX += c.box.width + cg
    rowBottom = Math.max(rowBottom, cursorY + c.box.height)
  }

  // 外围网格：逐行累加块高度，避免独立 groupId 拼接块压到下一行。
  const isolatedBlocks = isolated.map((comp) => {
    const local = isolatedBlockLayout(comp, doc, heights)
    const box = bboxOf(local, comp, doc, heights)
    return { comp, local, box }
  })
  let gridTop = laid.length ? rowBottom + gridGap : 55
  let gridX = 35
  let rowY = gridTop
  let rowMaxH = 0
  for (const block of isolatedBlocks) {
    if (gridX + block.box.width > 35 + maxRowWidth && gridX > 35) {
      rowY += rowMaxH + igy
      gridX = 35
      rowMaxH = 0
    }
    applyOffset(block.local, block.comp, result, gridX - block.box.minX, rowY - block.box.minY)
    rowMaxH = Math.max(rowMaxH, block.box.height)
    gridX += block.box.width + igx
  }

  return result
}

/** 局部弹性让位：仅重排锚点所在关系簇，绝不退回一维堆叠。 */
export function localReflow(
  doc: NoteDocument,
  links: Link[],
  heights: CardHeights = {},
  anchorId: string,
  spacingScale = 1,
): Map<string, Position> {
  const result = new Map(doc.items.map((item) => [item.id, { x: item.x, y: item.y }]))
  const comp = connectedComponents(doc, links).find((c) => c.has(anchorId))
  if (!comp || comp.size <= 1) return result
  const local = layoutCluster(comp, doc, links, heights, frameOf(doc), collapsedSet(doc), spacingScale)
  const box = bboxOf(local, comp, doc, heights)
  const members = [...comp]
  const minX = Math.min(...members.map((id) => doc.items.find((item) => item.id === id)!.x))
  const minY = Math.min(...members.map((id) => doc.items.find((item) => item.id === id)!.y))
  applyOffset(local, comp, result, minX - box.minX, minY - box.minY)
  return result
}

function roundedOrtho(x1: number, y1: number, x2: number, y2: number, busY: number): string {
  if (Math.abs(x2 - x1) < 16) return `M ${round(x1)} ${round(y1)} L ${round(x2)} ${round(y2)}`
  const r = Math.min(8, Math.abs(x2 - x1) / 2, Math.abs(busY - y1), Math.abs(y2 - busY))
  if (r < 1)
    return (
      `M ${round(x1)} ${round(y1)}` +
      ` L ${round(x1)} ${round(busY)}` +
      ` L ${round(x2)} ${round(busY)}` +
      ` L ${round(x2)} ${round(y2)}`
    )
  const s = x2 >= x1 ? 1 : -1
  const sy1 = busY >= y1 ? 1 : -1
  const sy2 = y2 >= busY ? 1 : -1
  return (
    `M ${round(x1)} ${round(y1)}` +
    ` L ${round(x1)} ${round(busY - sy1 * r)}` +
    ` Q ${round(x1)} ${round(busY)} ${round(x1 + s * r)} ${round(busY)}` +
    ` L ${round(x2 - s * r)} ${round(busY)}` +
    ` Q ${round(x2)} ${round(busY)} ${round(x2)} ${round(busY + sy2 * r)}` +
    ` L ${round(x2)} ${round(y2)}`
  )
}
function detourPath(x1: number, y1: number, x2: number, y2: number, routeX: number, chTop: number, chBottom: number): string {
  const r = Math.min(
    8,
    Math.abs(routeX - x1) / 2,
    Math.abs(x2 - routeX) / 2,
    Math.abs(chTop - y1),
    Math.abs(chBottom - chTop) / 2,
    Math.abs(y2 - chBottom),
  )
  if (r < 1)
    return (
      `M ${round(x1)} ${round(y1)}` +
      ` L ${round(x1)} ${round(chTop)}` +
      ` L ${round(routeX)} ${round(chTop)}` +
      ` L ${round(routeX)} ${round(chBottom)}` +
      ` L ${round(x2)} ${round(chBottom)}` +
      ` L ${round(x2)} ${round(y2)}`
    )
  const s1 = routeX >= x1 ? 1 : -1
  const s2 = x2 >= routeX ? 1 : -1
  return (
    `M ${round(x1)} ${round(y1)}` +
    ` L ${round(x1)} ${round(chTop - r)}` +
    ` Q ${round(x1)} ${round(chTop)} ${round(x1 + s1 * r)} ${round(chTop)}` +
    ` L ${round(routeX - s1 * r)} ${round(chTop)}` +
    ` Q ${round(routeX)} ${round(chTop)} ${round(routeX)} ${round(chTop + r)}` +
    ` L ${round(routeX)} ${round(chBottom - r)}` +
    ` Q ${round(routeX)} ${round(chBottom)} ${round(routeX + s2 * r)} ${round(chBottom)}` +
    ` L ${round(x2 - s2 * r)} ${round(chBottom)}` +
    ` Q ${round(x2)} ${round(chBottom)} ${round(x2)} ${round(chBottom + r)}` +
    ` L ${round(x2)} ${round(y2)}`
  )
}

interface Rect {
  id?: string
  left: number
  right: number
  top: number
  bottom: number
}

interface ComputeBusRouteOptions {
  isDragging?: boolean
}

interface SegmentLine {
  x1: number
  y1: number
  x2: number
  y2: number
}

function overlaps(a1: number, a2: number, b1: number, b2: number) {
  const minA = Math.min(a1, a2)
  const maxA = Math.max(a1, a2)
  const minB = Math.min(b1, b2)
  const maxB = Math.max(b1, b2)
  return maxA > minB && maxB > minA
}

function verticalHitsRect(x: number, y1: number, y2: number, rect: Rect) {
  return x > rect.left && x < rect.right && overlaps(y1, y2, rect.top, rect.bottom)
}

function horizontalHitsRect(y: number, x1: number, x2: number, rect: Rect) {
  return y > rect.top && y < rect.bottom && overlaps(x1, x2, rect.left, rect.right)
}

function pathObstacles(rects: Rect[], segments: SegmentLine[]) {
  return rects.filter((rect) =>
    segments.some((segment) => {
      if (segment.x1 === segment.x2) return verticalHitsRect(segment.x1, segment.y1, segment.y2, rect)
      if (segment.y1 === segment.y2) return horizontalHitsRect(segment.y1, segment.x1, segment.x2, rect)
      return false
    }),
  )
}

function routeSegments(sx: number, sy: number, tx: number, ty: number, busY: number): SegmentLine[] {
  if (Math.abs(tx - sx) < 16) return [{ x1: sx, y1: sy, x2: tx, y2: ty }]
  return [
    { x1: sx, y1: sy, x2: sx, y2: busY },
    { x1: sx, y1: busY, x2: tx, y2: busY },
    { x1: tx, y1: busY, x2: tx, y2: ty },
  ].filter((segment) => segment.x1 !== segment.x2 || segment.y1 !== segment.y2)
}

function detourSegments(sx: number, sy: number, tx: number, ty: number, routeX: number, chTop: number, chBottom: number): SegmentLine[] {
  return [
    { x1: sx, y1: sy, x2: sx, y2: chTop },
    { x1: sx, y1: chTop, x2: routeX, y2: chTop },
    { x1: routeX, y1: chTop, x2: routeX, y2: chBottom },
    { x1: routeX, y1: chBottom, x2: tx, y2: chBottom },
    { x1: tx, y1: chBottom, x2: tx, y2: ty },
  ].filter((segment) => segment.x1 !== segment.x2 || segment.y1 !== segment.y2)
}

/** 按真实纵向重叠聚类成“行”，避免轻微高低错位把平行兄弟误判成上下两层。 */
function rowBands(doc: NoteDocument, positions: ReadonlyMap<string, Position>, heights: CardHeights) {
  const placed = doc.items
    .map((item) => {
      const p = positions.get(item.id)
      if (!p) return undefined
      return { id: item.id, top: p.y, bottom: p.y + cardHeight(item, heights) }
    })
    .filter((item): item is { id: string; top: number; bottom: number } => Boolean(item))
    .sort((a, b) => a.top - b.top || a.bottom - b.bottom)
  const byId = new Map<string, { top: number; bottom: number; ids: string[] }>()
  const bands: { top: number; bottom: number; ids: string[] }[] = []
  for (const item of placed) {
    const band = bands.find((candidate) => item.top < candidate.bottom && item.bottom > candidate.top)
    if (band) {
      band.top = Math.min(band.top, item.top)
      band.bottom = Math.max(band.bottom, item.bottom)
      band.ids.push(item.id)
    } else bands.push({ top: item.top, bottom: item.bottom, ids: [item.id] })
  }
  for (const band of bands) for (const id of band.ids) byId.set(id, band)
  return byId
}

function collectParallelPlacementIds(doc: NoteDocument, links: Link[], seedPlacementId: string) {
  const seed = doc.items.find((item) => item.id === seedPlacementId)
  if (!seed) return new Set<string>()
  const bySegment = new Map(doc.items.map((item) => [item.segmentId, item]))
  const queue = [seed.segmentId]
  const seenSegments = new Set(queue)
  const placementIds = new Set<string>([seed.id])
  while (queue.length) {
    const current = queue.shift()!
    for (const link of links) {
      if (link.kind && link.kind !== 'parallel') continue
      const next = link.a === current ? link.b : link.b === current ? link.a : undefined
      if (!next || seenSegments.has(next)) continue
      seenSegments.add(next)
      queue.push(next)
      const placement = bySegment.get(next)
      if (placement) placementIds.add(placement.id)
    }
  }
  return placementIds
}

export function alignParallelBlockPositions(
  doc: NoteDocument,
  links: Link[],
  positions: ReadonlyMap<string, Position>,
  seedPlacementId: string,
): Map<string, Position> {
  const aligned = new Map(positions)
  const seed = doc.items.find((item) => item.id === seedPlacementId)
  const seedPos = seed ? aligned.get(seed.id) : undefined
  if (!seed || !seedPos) return aligned
  const parallelIds = collectParallelPlacementIds(doc, links, seedPlacementId)
  if (parallelIds.size <= 1) return aligned
  const shiftedGroups = new Set<string>()
  const seedGroup = seed.groupId ?? seed.id
  for (const item of doc.items) {
    if (!parallelIds.has(item.id)) continue
    const groupKey = item.groupId ?? item.id
    if (groupKey === seedGroup || shiftedGroups.has(groupKey)) continue
    shiftedGroups.add(groupKey)
    const members = doc.items
      .filter((member) => (member.groupId ?? member.id) === groupKey)
      .sort((a, b) => {
        const pa = aligned.get(a.id) ?? positions.get(a.id)
        const pb = aligned.get(b.id) ?? positions.get(b.id)
        return (pa?.y ?? a.y) - (pb?.y ?? b.y) || (pa?.x ?? a.x) - (pb?.x ?? b.x)
      })
    const anchor = members[0]
    const anchorPos = aligned.get(anchor.id) ?? positions.get(anchor.id)
    if (!anchorPos) continue
    const dy = seedPos.y - anchorPos.y
    if (!dy) continue
    for (const member of members) {
      const current = aligned.get(member.id) ?? positions.get(member.id)
      if (current) aligned.set(member.id, { x: current.x, y: current.y + dy })
    }
  }
  return aligned
}

export function findMagnetTarget(
  items: Placement[],
  positions: ReadonlyMap<string, Position>,
  heights: CardHeights,
  movingId: string,
  dragged: Position,
): { targetId: string; side: CanvasSnapSide } | undefined {
  const moving = items.find((item) => item.id === movingId)
  if (!moving) return undefined
  const movingH = cardHeight(moving, heights)
  const draggedRect = {
    left: dragged.x,
    right: dragged.x + cardWidth,
    top: dragged.y,
    bottom: dragged.y + movingH,
  }
  const bestFor = (
    current: { targetId: string; side: CanvasSnapSide; score: number; axis: number } | undefined,
    next: { targetId: string; side: CanvasSnapSide; score: number; axis: number },
  ) =>
    !current ||
    next.score < current.score ||
    (next.score === current.score && next.axis < current.axis)
      ? next
      : current
  let best: { targetId: string; side: CanvasSnapSide; score: number; axis: number } | undefined
  for (const item of items) {
    if (item.id === moving.id) continue
    if (moving.groupId && item.groupId === moving.groupId) continue
    const pos = positions.get(item.id)
    if (!pos) continue
    const targetRect = {
      left: pos.x,
      right: pos.x + cardWidth,
      top: pos.y,
      bottom: pos.y + cardHeight(item, heights),
    }
    const verticalOverlap = Math.min(draggedRect.bottom, targetRect.bottom) - Math.max(draggedRect.top, targetRect.top)
    const horizontalOverlap = Math.min(draggedRect.right, targetRect.right) - Math.max(draggedRect.left, targetRect.left)
    const gapLeft = targetRect.left - draggedRect.right
    const gapRight = draggedRect.left - targetRect.right
    const gapTop = targetRect.top - draggedRect.bottom
    const gapBottom = draggedRect.top - targetRect.bottom
    const verticalRange = (gap: number) => gap >= -30 && gap <= 72
    const horizontalRange = (gap: number) => gap >= -16 && gap <= 40
    const minHeight = Math.min(movingH, cardHeight(item, heights))
    if (horizontalOverlap > 48 && verticalRange(gapTop))
      best = bestFor(best, { targetId: item.id, side: 'top', score: Math.abs(gapTop), axis: 0 })
    if (horizontalOverlap > 48 && verticalRange(gapBottom))
      best = bestFor(best, { targetId: item.id, side: 'bottom', score: Math.abs(gapBottom), axis: 0 })
    if (verticalOverlap > minHeight * 0.5 && horizontalRange(gapLeft))
      best = bestFor(best, { targetId: item.id, side: 'left', score: Math.abs(gapLeft), axis: 1 })
    if (verticalOverlap > minHeight * 0.5 && horizontalRange(gapRight))
      best = bestFor(best, { targetId: item.id, side: 'right', score: Math.abs(gapRight), axis: 1 })
  }
  return best ? { targetId: best.targetId, side: best.side } : undefined
}

/**
 * 计算连线路径：`parallel` 严格水平直线；`hierarchy`/`derive` 横梁取在相邻层之间的
 * 空白通道正中，跨层长边从右侧空白通道圆角绕行，保证不与任何卡片矩形重叠。
 */
export function computeBusRoutes(
  doc: NoteDocument,
  links: Link[],
  heights: CardHeights = {},
  positions: ReadonlyMap<string, Position>,
  options: ComputeBusRouteOptions = {},
): BusRoute[] {
  const bySeg = segmentMap(doc.items)
  const byId = new Map(doc.items.map((item) => [item.id, item]))
  // groupId 竖排拼接块：整块收发连线；拼接期间隐藏块内连线、视觉锚点统一到整块顶/底。
  const groupMembers = new Map<string, Placement[]>()
  const groupOf = new Map<string, string>()
  for (const item of doc.items) {
    if (!item.groupId) continue
    groupOf.set(item.id, item.groupId)
    const list = groupMembers.get(item.groupId) ?? []
    list.push(item)
    groupMembers.set(item.groupId, list)
  }
  const groupTop = new Map<string, Placement>()
  const groupBottom = new Map<string, Placement>()
  for (const [gid, members] of groupMembers) {
    const sorted = members.slice().sort(
      (a, b) =>
        (positions.get(a.id)?.y ?? a.y) - (positions.get(b.id)?.y ?? b.y) ||
        (positions.get(a.id)?.x ?? a.x) - (positions.get(b.id)?.x ?? b.x),
    )
    groupTop.set(gid, sorted[0])
    groupBottom.set(gid, sorted[sorted.length - 1])
  }
  const rows = rowBands(doc, positions, heights)
  const rects = doc.items.flatMap((item) => {
    const p = positions.get(item.id)
    if (!p) return []
    return [
      {
        id: item.id,
        left: p.x,
        right: p.x + cardWidth,
        top: p.y,
        bottom: p.y + cardHeight(item, heights),
      },
    ]
  })
  const routes: BusRoute[] = []
  const mergedHierarchy = new Map<string, BusRoute>()
  for (const link of links) {
    const a = bySeg.get(link.a),
      b = bySeg.get(link.b)
    if (!a || !b) continue
    const pa = positions.get(a.id),
      pb = positions.get(b.id)
    if (!pa || !pb) continue
    const ah = cardHeight(byId.get(a.id)!, heights)
    const bh = cardHeight(byId.get(b.id)!, heights)
    const kind = link.kind ?? 'legacy'
    const rowCount = link.rowRefs?.length ?? 0
    const aGroup = groupOf.get(a.id)
    const bGroup = groupOf.get(b.id)

    // 拼接期间隐藏拼接块内部连线：不修改 links，脱离磁吸后自动恢复原路由。
    if (aGroup && aGroup === bGroup) continue

    if (kind === 'parallel' || kind === 'legacy') {
      const top = Math.max(pa.y, pb.y)
      const bottom = Math.min(pa.y + ah, pb.y + bh)
      const lineY = bottom >= top ? (top + bottom) / 2 : pa.y + Math.min(ah, bh) / 2
      const x1 = Math.min(pa.x, pb.x) + cardWidth
      const x2 = Math.max(pa.x, pb.x)
      routes.push({
        a: link.a,
        b: link.b,
        kind,
        linkCount: 1,
        rowCount,
        path: `M ${round(x1)} ${round(lineY)} L ${round(x2)} ${round(lineY)}`,
        x1: round(x1),
        y1: round(lineY),
        x2: round(x2),
        y2: round(lineY),
        labelX: round((x1 + x2) / 2),
        labelY: round(lineY),
      })
      continue
    }

    // hierarchy / derive：起点锚到拼接块最下方卡片底部中心，终点锚到最上方卡片顶部中心。
    const src = aGroup ? groupBottom.get(aGroup)! : a
    const dst = bGroup ? groupTop.get(bGroup)! : b
    const pSrc = positions.get(src.id)
    const pDst = positions.get(dst.id)
    if (!pSrc || !pDst) continue
    const hSrc = cardHeight(byId.get(src.id)!, heights)
    const sx = pSrc.x + cardWidth / 2
    const sy = pSrc.y + hSrc
    const tx = pDst.x + cardWidth / 2
    const ty = pDst.y
    const srcRow = rows.get(src.id)
    const dstRow = rows.get(dst.id)
    const excluded = new Set<string>()
    if (aGroup) for (const m of groupMembers.get(aGroup)!) excluded.add(m.id)
    else excluded.add(a.id)
    if (bGroup) for (const m of groupMembers.get(bGroup)!) excluded.add(m.id)
    else excluded.add(b.id)
    const obstacles = rects.filter((rect) => !excluded.has(rect.id!))

    let path: string
    let labelX: number
    let labelY: number
    if (options.isDragging) {
      const busY = (sy + ty) / 2
      path = roundedOrtho(sx, sy, tx, ty, busY)
      labelX = (sx + tx) / 2
      labelY = busY
    } else {
      const chTop = srcRow ? srcRow.bottom + 12 : sy
      const chBottom = dstRow ? dstRow.top - 12 : ty
      const busY = srcRow && dstRow && srcRow !== dstRow && chTop < chBottom ? (srcRow.bottom + dstRow.top) / 2 : (sy + ty) / 2
      const directObstacles = pathObstacles(obstacles, routeSegments(sx, sy, tx, ty, busY))
      if (!directObstacles.length || !(srcRow && dstRow && chTop < chBottom)) {
        path = roundedOrtho(sx, sy, tx, ty, busY)
        labelX = (sx + tx) / 2
        labelY = busY
      } else {
        const midX = (sx + tx) / 2
        const candidates = [...new Set(directObstacles.flatMap((rect) => [rect.left - 18, rect.right + 18]))].sort(
          (a, b) => Math.abs(a - midX) - Math.abs(b - midX),
        )
        const routeX = candidates.find(
          (candidate) => !pathObstacles(obstacles, detourSegments(sx, sy, tx, ty, candidate, chTop, chBottom)).length,
        )
        if (routeX === undefined) {
          path = roundedOrtho(sx, sy, tx, ty, busY)
          labelX = (sx + tx) / 2
          labelY = busY
        } else {
          path = detourPath(sx, sy, tx, ty, routeX, chTop, chBottom)
          labelX = (sx + routeX) / 2
          labelY = (chTop + chBottom) / 2
        }
      }
    }

    // 同一拼接块对同一外部目标的同类型连线合并为一条视觉总线（保留 rowCount 累加）。
    const mergeKey = src.id + '→' + dst.id + ':' + kind
    const merged = mergedHierarchy.get(mergeKey)
    if (merged) {
      merged.linkCount += 1
      merged.rowCount += rowCount
      continue
    }
    const route: BusRoute = {
      a: link.a,
      b: link.b,
      kind,
      linkCount: 1,
      rowCount,
      path,
      x1: round(sx),
      y1: round(sy),
      x2: round(tx),
      y2: round(ty),
      endX: round(tx),
      endY: round(ty),
      labelX: round(labelX),
      labelY: round(labelY),
    }
    mergedHierarchy.set(mergeKey, route)
    routes.push(route)
  }
  return routes
}

/** 计算某节点完整上游前提链、下游纵深/结论链与直接平行参照，供脉络聚光使用。 */
export function computeLineage(segmentId: string, links: Link[]): Lineage {
  const parallel = new Set<string>()
  for (const link of links) {
    if (link.kind === 'parallel' || !link.kind) {
      if (link.a === segmentId) parallel.add(link.b)
      else if (link.b === segmentId) parallel.add(link.a)
    }
  }
  const upstream = new Set<string>()
  const downstream = new Set<string>()
  const upSeen = new Set([segmentId])
  const upQueue = [segmentId]
  while (upQueue.length) {
    const current = upQueue.shift()!
    for (const link of links) {
      if (!link.kind || link.kind === 'parallel') continue
      if (link.b === current && !upSeen.has(link.a)) {
        upSeen.add(link.a)
        upstream.add(link.a)
        upQueue.push(link.a)
      }
    }
  }
  const downSeen = new Set([segmentId])
  const downQueue = [segmentId]
  while (downQueue.length) {
    const current = downQueue.shift()!
    for (const link of links) {
      if (!link.kind || link.kind === 'parallel') continue
      if (link.a === current && !downSeen.has(link.b)) {
        downSeen.add(link.b)
        downstream.add(link.b)
        downQueue.push(link.b)
      }
    }
  }
  return { upstream: [...upstream], downstream: [...downstream], parallel: [...parallel] }
}

/** 连贯文档阅读计划中的一块：单个碎片，或一个不可拆散的 groupId 拼接块。 */
export interface ReadingBlock {
  /** 顺序排列的碎片；拼接块按块内自上而下，普通块为单个。 */
  placements: Placement[]
  /** 该块首个卡片所属宣纸组框的眉题（无则 undefined）。 */
  frameTitle?: string
  /** 是否为 groupId 拼接块（需要连续分组容器渲染）。 */
  isGroup: boolean
  /** 是否带轻量「并列」逻辑标识（与同簇卡片存在 parallel / legacy 关系）。 */
  parallel: boolean
}

export interface ReadingPlan {
  /** 主逻辑簇（含组框与拼接块），按拓扑分层顺序。 */
  main: ReadingBlock[]
  /** 末尾「补充碎片」：无连线且不属组框的独立散件 / 独立拼接块，按画布 y→x 排序。 */
  supplemental: ReadingBlock[]
}

/**
 * 严格按画布碎片逻辑生成连贯文档序列：主逻辑簇优先、独立散件在后；
 * 簇内复用 `computeLayeredLayout` 的分层结果（上游前提排在下游结论之前，
 * parallel 同层左到右，groupId 块连续不拆散）。
 */
export function buildReadingPlan(doc: NoteDocument, links: Link[], items?: Placement[]): ReadingPlan {
  const subset = items ?? doc.items
  const subsetIds = new Set(subset.map((p) => p.id))
  const bySeg = segmentMap(doc.items)
  const byId = new Map(doc.items.map((item) => [item.id, item]))
  const positions = computeLayeredLayout(doc, links, {}, 'global', 1, false)
  const components = connectedComponents(doc, links)

  const frameTitleOf = new Map<string, string>()
  for (const frame of doc.frames ?? []) for (const id of frame.memberIds) frameTitleOf.set(id, frame.title)

  const hasParallelRelation = (id: string) =>
    links.some((link) => {
      if (link.kind && link.kind !== 'parallel') return false
      const a = bySeg.get(link.a),
        b = bySeg.get(link.b)
      return (a?.id === id && Boolean(b)) || (b?.id === id && Boolean(a))
    })

  const clusters = components
    .filter((comp) => comp.size > 1 && componentHasRelations(comp, doc, links))
    .sort((a, b) => {
      const pa = componentSortKey(a, doc),
        pb = componentSortKey(b, doc)
      return pa.y - pb.y || pa.x - pb.x
    })
  const clusterIds = new Set<string>()
  const orderedMain: Placement[] = []
  for (const comp of clusters) {
    for (const id of comp) clusterIds.add(id)
    const members = [...comp]
      .filter((id) => subsetIds.has(id))
      .map((id) => byId.get(id)!)
    members.sort((a, b) => {
      const pa = positions.get(a.id)!,
        pb = positions.get(b.id)!
      return pa.y - pb.y || pa.x - pb.x
    })
    orderedMain.push(...members)
  }

  const orderedSupplemental = subset.filter((p) => !clusterIds.has(p.id))
  orderedSupplemental.sort((a, b) => a.y - b.y || a.x - b.x)

  const toBlocks = (list: Placement[]): ReadingBlock[] => {
    const blocks: ReadingBlock[] = []
    for (let i = 0; i < list.length; ) {
      const head = list[i]
      const gid = head.groupId
      if (gid) {
        const members = [head]
        let j = i + 1
        while (j < list.length && list[j].groupId === gid) {
          members.push(list[j])
          j++
        }
        blocks.push({
          placements: members,
          frameTitle: frameTitleOf.get(head.id),
          isGroup: true,
          parallel: members.some((m) => hasParallelRelation(m.id)),
        })
        i = j
      } else {
        blocks.push({
          placements: [head],
          frameTitle: frameTitleOf.get(head.id),
          isGroup: false,
          parallel: hasParallelRelation(head.id),
        })
        i++
      }
    }
    return blocks
  }

  return { main: toBlocks(orderedMain), supplemental: toBlocks(orderedSupplemental) }
}

/** 把某碎片的所有双向连接按三种关系与方向明确分区。 */
export interface SegmentLinkPartition {
  /** 纵深 · 上游来源（本碎片作为下游，`↑ 来源`）。 */
  hierarchyUp: Link[]
  /** 纵深 · 下游延伸（本碎片作为上游，`↓ 延伸`）。 */
  hierarchyDown: Link[]
  /** 推演 · 前提（`← 承接自`）。 */
  derivePremise: Link[]
  /** 推演 · 结论（`→ 推导出`）。 */
  deriveConclusion: Link[]
  /** 平行 / legacy（`⇄ 平行`）。 */
  parallel: Link[]
}

/** 仅按对方碎片名字分区展示三种关系；`links` 缺省时使用工作区全部连线。 */
export function partitionSegmentLinks(ws: Workspace, segmentId: string, links?: Link[]): SegmentLinkPartition {
  const all = links ?? ws.links
  const result: SegmentLinkPartition = {
    hierarchyUp: [],
    hierarchyDown: [],
    derivePremise: [],
    deriveConclusion: [],
    parallel: [],
  }
  for (const link of all) {
    const isSource = link.a === segmentId
    const isTarget = link.b === segmentId
    if (!isSource && !isTarget) continue
    const kind = link.kind ?? 'legacy'
    if (kind === 'hierarchy') {
      if (isTarget) result.hierarchyUp.push(link)
      else result.hierarchyDown.push(link)
    } else if (kind === 'derive') {
      if (isTarget) result.derivePremise.push(link)
      else result.deriveConclusion.push(link)
    } else {
      result.parallel.push(link)
    }
  }
  return result
}
