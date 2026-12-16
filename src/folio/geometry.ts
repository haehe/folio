import type { NoteDocument, Placement, Position, Workspace } from '../core'

export const clamp = (v: number, l: number, r: number) => Math.max(l, Math.min(v, r))
export const reduced = () => matchMedia('(prefers-reduced-motion: reduce)').matches
export const at = (x: number, y: number) => 'translate3d(' + x + 'px,' + y + 'px,0)'
export const parts = (host: HTMLElement) => [...host.querySelectorAll<HTMLElement>('.part[data-id]')]
export function stacks(doc: NoteDocument) {
  const map = new Map<string, Placement[]>()
  for (const p of doc.items) {
    const id = p.groupId || p.id
    if (!map.has(id)) map.set(id, [])
    map.get(id)!.push(p)
  }
  return [...map.values()]
}
export type Tile = Position & { w: number; h: number; node: HTMLElement; items: Placement[] }
export type Slot = { target: Tile; index: number; y: number }
export function magneticSlot(
  item: Tile,
  tiles: Tile[],
  pos: Position,
  dy: number,
  grip: number,
  previous?: Slot,
) {
  let best: Slot | undefined,
    cost = Infinity
  for (const t of tiles) {
    if (t === item) continue
    const overlap = Math.min(pos.x + item.w, t.x + t.w) - Math.max(pos.x, t.x)
    if (overlap < Math.min(item.w, t.w) * 0.38) continue
    const edges = [
      t.y,
      ...parts(t.node)
        .slice(1)
        .map((n) => t.y + n.offsetTop),
      t.y + t.h,
    ]
    edges.forEach((edge, index) => {
      const first = index === 0,
        last = index === edges.length - 1,
        mid = !first && !last
      const sticky = previous?.target === t && previous.index === index
      const distance = first ? edge - pos.y - item.h : pos.y - edge
      const halo = sticky ? 11 : 0,
        inside = mid && Math.abs(pos.y + grip - edge) < 22 + halo
      const toward = first ? dy > 0 : dy < 0
      if (!inside && (distance > (mid ? 20 : toward ? 31 : 12) + halo || distance < -(mid ? 36 : 53) - halo))
        return
      if (!sticky && distance > 16 && Math.abs(dy) < 5) return
      const score =
        Math.min(Math.abs(distance), inside ? Math.abs(pos.y + grip - edge) : Infinity) - (sticky ? 12 : 0)
      if (score < cost) {
        best = { target: t, index, y: edge }
        cost = score
      }
    })
  }
  return best
}

// The four invisible rails are sized by the same container rules as their cards.
// Layout is in paper coordinates; zoom only affects the final transform.
export function layout(host: HTMLElement, groups: Placement[][], zoom: number, ws: Workspace) {
  const space = host.parentElement!,
    viewport = space.parentElement!
  const width = Math.min(790, viewport.clientWidth)
  if (!width) return []
  host.style.width = width + 'px'
  host.style.transform = 'scale(' + zoom + ')'
  const guides = host.querySelector<HTMLElement>('.rails')!
  const rail = [...guides.children].map((e) => getComputedStyle(e))
  const top = parseFloat(getComputedStyle(guides).paddingTop),
    narrow = rail[1].position !== 'absolute'
  const nodes = host.querySelectorAll<HTMLElement>('.stack')
  const placed: Tile[] = []
  const index = new Map<string, Tile>()
  const bottom = (name: string) => {
    const t = index.get(name)
    return t ? t.y + t.h : 0
  }
  const prepared = groups.map((items, i) => {
    const first = items[0],
      node = nodes[i]
    const kind = ws.segments[first.segmentId]?.kind
    const rank =
      first.segmentId === 'position-quote'
        ? 0
        : first.segmentId === 'position-question'
          ? 1
          : first.segmentId === 'position-vector'
            ? 2
            : first.segmentId === 'position-rotation'
              ? 3
              : 4
    const w = rank < 4 ? parseFloat(rail[rank].width) : Math.min(kind === 'excerpt' ? 430 : 450, width * 0.85)
    node.style.width = w + 'px'
    return { items, node, first, w, rank }
  })
  for (const { items, node, first, w, rank } of prepared) {
    let x = first.x,
      y = first.y
    if (rank < 4 && !first.reference && first.x === first.capture?.x && first.y === first.capture.y) {
      const style = rail[rank],
        margin = parseFloat(style.marginTop)
      x = parseFloat(style.marginLeft)
      if (rank === 0) y = top
      if (rank === 1) {
        if (narrow) y = bottom('position-quote') + margin
        else {
          x = width - w - parseFloat(style.right)
          y = parseFloat(style.top)
        }
      }
      if (rank === 2)
        y = Math.max(bottom('position-quote'), narrow ? bottom('position-question') : 0) + margin
      if (rank === 3) y = (bottom('position-vector') || bottom('position-quote')) + margin
    }
    const tile = {
      node,
      items,
      x: clamp(x, 4, width - w - 4),
      y: Math.max(4, y),
      w,
      h: node.getBoundingClientRect().height / zoom,
    }
    let occupied: Tile | undefined
    while (
      (occupied = placed.find(
        (t) =>
          tile.x < t.x + t.w + 6 &&
          t.x < tile.x + w + 6 &&
          tile.y < t.y + t.h + 6 &&
          t.y < tile.y + tile.h + 6,
      ))
    ) {
      tile.y = occupied.y + occupied.h + 20
    }
    placed.push(tile)
    index.set(first.segmentId, tile)
    node.style.transform = at(tile.x, tile.y)
  }
  const h =
    Math.max(innerWidth <= 800 ? 180 : 0, ...placed.map((t) => t.y + t.h)) + (innerHeight <= 870 ? 14 : 24)
  host.style.height = h + 'px'
  space.style.width = width * zoom + 'px'
  space.style.height = Math.ceil(h * zoom) + 'px'
  return placed
}

export function snapshot(host: HTMLElement) {
  return new Map(parts(host).map((n) => [n.dataset.id!, n.getBoundingClientRect()]))
}
const running = new WeakMap<Element, Animation>()
export function tween(node: Element, frames: Keyframe[], duration = 185) {
  running.get(node)?.cancel()
  if (reduced()) return
  const animation = node.animate(frames, { duration, easing: 'cubic-bezier(.2,.76,.17,1)' })
  running.set(node, animation)
  return animation
}
export function settle(tiles: Tile[], previous: Map<string, DOMRect>, zoom: number) {
  if (!previous.size || reduced()) return
  for (const { node } of tiles) {
    const entries = parts(node)
    const last = entries.map((n) => n.getBoundingClientRect())
    const before = previous.get(entries[0].dataset.id!),
      end = last[0]
    if (!before) {
      tween(
        node,
        [
          { translate: '0 10px', opacity: 0.05 },
          { translate: '0 0', opacity: 1 },
        ],
        205,
      )
      continue
    }
    const dx = (before.x - end.x) / zoom,
      dy = (before.y - end.y) / zoom,
      sx = before.width / end.width
    const time = clamp(153 + Math.hypot(dx, dy) * 0.24, 170, 235)
    if (Math.hypot(dx, dy) > 0.2 || Math.abs(sx - 1) > 0.001)
      tween(
        node,
        [
          { translate: dx + 'px ' + dy + 'px', scale: sx + ' 1' },
          { translate: '0 0', scale: '1 1' },
        ],
        time,
      )
    entries.forEach((part, i) => {
      const prev = previous.get(part.dataset.id!)
      if (!prev) {
        tween(part, [{ opacity: 0 }, { opacity: 1 }])
        return
      }
      const x = ((prev.x - last[i].x) / zoom - dx) / sx,
        y = (prev.y - last[i].y) / zoom - dy,
        w = prev.width / last[i].width / sx
      if (Math.hypot(x, y) > 0.2 || Math.abs(w - 1) > 0.001) {
        tween(
          part,
          [
            { translate: x + 'px ' + y + 'px', scale: w + ' 1' },
            { translate: '0 0', scale: '1 1' },
          ],
          time,
        )
        const paper = document.createElement('div')
        paper.className = 'fold-paper'
        paper.style.height = part.offsetHeight + 'px'
        part.prepend(paper)
        const animation = tween(paper, [{ opacity: 1 }, { opacity: 1, offset: 0.62 }, { opacity: 0 }], 210)
        animation?.finished.then(
          () => paper.remove(),
          () => paper.remove(),
        )
        if (part.previousElementSibling)
          tween(part.previousElementSibling, [{ opacity: 0.05 }, { opacity: 1 }], 195)
      }
    })
  }
}
