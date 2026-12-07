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
