import type { Placement, Position } from './model'

export type CardHeights = Readonly<Record<string, number>>
export const cardWidth = 272
export const stackGap = 5
const groupGap = 22
export function cardHeight(p: Placement, heights: CardHeights): number {
  const height = heights[p.id]
  return Number.isFinite(height) && height > 0 ? height : p.reference ? 130 : 190
}
export function grouped(items: Placement[]): Placement[][] {
  const groups = new Map<string, Placement[]>()
  for (const item of items) {
    const id = item.groupId ?? item.id
    let group = groups.get(id)
    if (!group) {
      group = []
      groups.set(id, group)
    }
    group.push(item)
  }
  return Array.from(groups.values())
}
export function stackedGroupPositions(
  items: Placement[],
  heights: CardHeights = {},
  basePosition: (item: Placement) => Position = (item) => item,
): Map<string, Position> {
  const positions = new Map<string, Position>()
  const handled = new Set<string>()
  for (const item of items) {
    if (!item.groupId) {
      positions.set(item.id, basePosition(item))
      continue
    }
    if (handled.has(item.groupId)) continue
    const group = items
      .filter((member) => member.groupId === item.groupId)
      .sort((a, b) => basePosition(a).y - basePosition(b).y || basePosition(a).x - basePosition(b).x)
    const anchor = basePosition(group[0])
    let y = anchor.y
    for (const member of group) {
      positions.set(member.id, { x: anchor.x, y })
      y += cardHeight(member, heights) + stackGap
    }
    handled.add(item.groupId)
  }
  return positions
}
/** Grapheme wrapping and formula/image loading change card heights. Recalculate visual positions without rewriting Markdown. */
export function canvasPositions(
  items: Placement[],
  heights: CardHeights = {},
  priority?: string,
): Map<string, Position> {
  const slots: { x: number; y: number; bottom: number }[] = []
  const positions = new Map<string, Position>()
  const groups = grouped(items).sort((a, b) => {
    if (priority && a.some((p) => p.id === priority)) return -1
    if (priority && b.some((p) => p.id === priority)) return 1
    return a[0].y - b[0].y || a[0].x - b[0].x
  })
  for (const group of groups) {
    const x = group[0].x
    let y = group[0].y
    const height = group.reduce((sum, p) => sum + cardHeight(p, heights) + stackGap, -stackGap)
    // Visit obstacles from top to bottom once. A downward shift cannot hit a previously cleared slot.
    for (const slot of slots
      .filter((s) => Math.abs(s.x - x) < cardWidth + groupGap)
      .sort((a, b) => a.y - b.y)) {
      if (y < slot.bottom + groupGap && y + height + groupGap > slot.y) y = slot.bottom + groupGap
    }
    slots.push({ x, y, bottom: y + height })
    for (const item of group) {
      positions.set(item.id, { x, y })
      y += cardHeight(item, heights) + stackGap
    }
  }
  return positions
}
export function settle(items: Placement[], heights: CardHeights, priority?: string): Placement[] {
  const positions = canvasPositions(items, heights, priority)
  return items.map((item) => {
    const position = positions.get(item.id)!
    return position.x === item.x && position.y === item.y ? item : { ...item, ...position }
  })
}

/**
 * 铁律防重叠：把每个单卡或 groupId 竖排块当作不可拆分矩形，
 * 自顶向下 / 左到右扫描，若任意两块边缘距离 < minGap（重叠或负边距），
 * 同一平行行内优先水平右移以维持同 y，否则向下顺延推开，直到两两边缘距离 >= 最小安全间隙。
 */
export function resolveNonOverlappingPositions(
  items: Placement[],
  basePositions: ReadonlyMap<string, Position>,
  heights: CardHeights = {},
  minGapX = 8,
  minGapY = 8,
): Map<string, Position> {
  const stacked = stackedGroupPositions(items, heights, (item) => basePositions.get(item.id) ?? item)
  const byId = new Map(items.map((item) => [item.id, item]))
  interface Block {
    key: string
    ids: string[]
    x: number
    y: number
    w: number
    h: number
  }
  const blocks: Block[] = []
  const seen = new Set<string>()
  for (const item of items) {
    const key = item.groupId ?? item.id
    if (seen.has(key)) continue
    seen.add(key)
    const members = items
      .filter((member) => (member.groupId ?? member.id) === key)
      .sort((a, b) => (stacked.get(a.id)?.y ?? 0) - (stacked.get(b.id)?.y ?? 0))
    const anchor = stacked.get(members[0].id) ?? { x: members[0].x, y: members[0].y }
    const h = members.reduce((sum, member) => sum + cardHeight(member, heights) + stackGap, -stackGap)
    blocks.push({ key, ids: members.map((m) => m.id), x: anchor.x, y: anchor.y, w: cardWidth, h })
  }
  blocks.sort((a, b) => a.y - b.y || a.x - b.x)

  const placed: { x: number; y: number; w: number; h: number }[] = []
  const result = new Map<string, Position>()
  for (const block of blocks) {
    let x = block.x
    let y = block.y
    let guard = 0
    let moved = true
    let preserveRow = false
    while (moved && guard++ < 120) {
      moved = false
      for (const p of placed) {
        const xHit = x < p.x + p.w + minGapX && x + block.w + minGapX > p.x
        const yHit = y < p.y + p.h + minGapY && y + block.h + minGapY > p.y
        if (!xHit || !yHit) continue
        const verticalDepth = Math.min(y + block.h, p.y + p.h) - Math.max(y, p.y)
        if (preserveRow && y === block.y) {
          x = p.x + p.w + minGapX
        } else if (verticalDepth > Math.min(block.h, p.h) * 0.5) {
          x = p.x + p.w + minGapX
          preserveRow = true
        } else {
          y = p.y + p.h + minGapY
          preserveRow = false
        }
        moved = true
      }
    }
    placed.push({ x, y, w: block.w, h: block.h })
    let my = y
    for (const id of block.ids) {
      result.set(id, { x, y: my })
      my += cardHeight(byId.get(id)!, heights) + stackGap
    }
  }
  return result
}
