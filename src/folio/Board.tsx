import { bindCanvasZoom } from '../utils/canvasZoom'
import {
  Fragment,
  memo,
  useEffect,
  useImperativeHandle,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type Ref,
  type PointerEvent,
  type KeyboardEvent,
} from 'react'
import {
  alignParallelBlockPositions,
  applyCanvasPositions,
  detach,
  magnetize,
  placementTitle,
  type NoteDocument,
  type Placement,
  type Position,
  type Segment,
  type Source,
  type Workspace,
} from '../core'
import { InlineContent, MarkdownContent } from '../editor/MarkdownContent'
import { Icon } from './Icon'
import type { Action } from './actions'
import {
  at,
  clamp,
  layout,
  magneticSlot,
  parts,
  reduced,
  settle,
  snapshot,
  stacks,
  tween,
  type Slot,
  type Tile,
} from './geometry'

export interface BoardHandle {
  insertion: (client?: Position) => Position
  arrange: () => void
}
interface Props {
  ref: Ref<BoardHandle>
  ws: Workspace
  doc: NoteDocument
  active: boolean
  focus?: { id: string; nonce: number }
  magnet: boolean
  onMagnet: () => void
  apply: (action: Action) => void
  onSource: (s: Source) => void
  onConcept: (name: string) => void
  onEdit: (p: Placement) => void
  onDelete: (p: Placement) => void
  onCreate: (formula?: boolean) => void
}
interface Drag {
  id: number
  start: Position
  scroll: Position
  pos: Position
  item?: Tile
  moved: boolean
  slot?: Slot
  grip: number
}
function tileFor(tiles: Tile[], id: string) {
  return tiles.find((t) => t.items.some((p) => p.id === id))
}
function moveItems(list: Map<string, Position>, t: Tile, pos: Position) {
  t.items.forEach((p, i) =>
    list.set(p.id, { x: Math.round(pos.x), y: Math.round(pos.y + parts(t.node)[i].offsetTop) }),
  )
}

const Content = memo(function Content({
  p,
  s,
  onSource,
  onConcept,
}: Pick<Props, 'onSource' | 'onConcept'> & { p: Placement; s: Segment }) {
  const title = placementTitle(s, p)
  const source = s.source?.type === 'pdf' ? s.source : undefined
  const emphasis = source?.locator?.emphasis
  const text = s.body || s.title
  const mark = typeof emphasis === 'string' && emphasis && text.includes(emphasis) ? emphasis : ''
  const body = <MarkdownContent text={s.body} onConcept={onConcept} />
  const heading =
    s.body && (s.body.startsWith(title) || (s.body.startsWith('$$') && title === '公式')) ? null : (
      <h2>
        <InlineContent text={title} onConcept={onConcept} />
      </h2>
    )
  return (
    <>
      {source && (
        <button
          className="backlink"
          onClick={() => onSource(source)}
          aria-label={'跳到第 ' + (source.page || 1) + ' 页原文'}
        >
          <Icon name="quote" />
          <span>第 {source.page || 1} 页</span>
          {source.locator?.section && <span>{source.locator.section}</span>}
          <Icon name="glass" />
        </button>
      )}
      {p.reference && (
        <span className="ref-label">
          <Icon name="cite" />
          引用
        </span>
      )}
      {source && s.kind === 'excerpt' ? (
        <blockquote>
          {mark ? (
            <>
              <InlineContent text={text.slice(0, text.indexOf(mark))} onConcept={onConcept} />
              <span className="paper-mark">{mark}</span>
              <InlineContent text={text.slice(text.indexOf(mark) + mark.length)} onConcept={onConcept} />
            </>
          ) : (
            <InlineContent text={text} onConcept={onConcept} />
          )}
        </blockquote>
      ) : s.id === 'position-rotation' ? (
        <>
          <p>
            <InlineContent text={s.title} />
          </p>
          <figure>{body}</figure>
        </>
      ) : s.id === 'position-question' ? (
        <>
          <p>
            <InlineContent text={s.title} />
          </p>
          {body}
        </>
      ) : (
        <>
          {!source && s.id !== 'position-matrix' && heading}
          {body}
        </>
      )}
      {p.context && <small>{p.context}</small>}
    </>
  )
})
function kind(s: Segment) {
  if (s.id === 'position-question') return 'scratch'
  if (s.id === 'position-matrix') return 'proof'
  if (s.id === 'position-rotation') return 'inner'
  if (s.source?.type === 'pdf') return 'source quote'
  return 'thought'
}

export function Board({
  ref,
  ws,
  doc,
  active,
  focus,
  magnet,
  apply,
  onCreate,
  onEdit,
  onDelete,
  onSource,
  onConcept,
  onMagnet,
}: Props) {
  const scroll = useRef<HTMLDivElement>(null),
    desk = useRef<HTMLDivElement>(null),
    guide = useRef<HTMLDivElement>(null)
  const tiles = useRef<Tile[]>([]),
    drag = useRef<Drag | null>(null),
    before = useRef(new Map<string, DOMRect>())
  const [selected, select] = useState(doc.id === 'position-reading' ? 'p-position-rotation' : '')
  const [pan, setPan] = useState(false),
    [zoom, setZoom] = useState(1)
  const [space, setSpace] = useState(false)
  const groups = useMemo(() => stacks(doc), [doc.items])
  const frame = useRef(0)
  const id = doc.id
  const anchor = useRef<{ x: number; y: number; dx: number; dy: number; zoom: number; at: number } | null>(null)

  useLayoutEffect(() => {
    anchor.current = null
    if (!active) return
    // The tools are siblings of the scroll viewport inside this canvas stage.
    const stage = scroll.current!.parentElement!
    return bindCanvasZoom(stage, (factor, x, y) => {
      if (drag.current) return
      const bounds = desk.current!.getBoundingClientRect()
      if (!bounds.width || !bounds.height) return
      // Keep the original point across a pinch, even if the first few frames
      // fit without scrollbars and the browser has to clamp scrollTop to zero.
      const prev = anchor.current
      const at = performance.now()
      const continuing = prev && at - prev.at < 200
      const current = continuing ? prev.zoom : bounds.width / desk.current!.offsetWidth
      const next = clamp(current * factor, 0.5, 2)
      if (next === current) return
      anchor.current = continuing && prev.x === x && prev.y === y
        ? { ...prev, zoom: next, at }
        : { x, y, dx: (x - bounds.left) / bounds.width, dy: (y - bounds.top) / bounds.height, zoom: next, at }
      setZoom(next)
    })
  }, [active])

  function wire() {
    const host = desk.current
    if (!host || !host.clientWidth) return
    const box = host.getBoundingClientRect()
    const bySegment = new Map<string, HTMLElement>()
    tiles.current.forEach((t) => t.items.forEach((p) => bySegment.set(p.segmentId, t.node)))
    const paths = host.querySelectorAll<SVGPathElement>('.wires path')
    paths.forEach((path) => {
      const a = bySegment.get(path.dataset.from!),
        b = bySegment.get(path.dataset.to!)
      if (!a || !b || a === b) {
        path.removeAttribute('d')
        return
      }
      const from = a.getBoundingClientRect(),
        to = b.getBoundingClientRect(),
        down = to.top > from.top
      const x = (from.x + from.width * 0.225 - box.x) / zoom,
        u = (to.x + to.width * 0.325 - box.x) / zoom
      const y = ((down ? from.bottom : from.top) - box.y) / zoom,
        v = ((down ? to.top : to.bottom) - box.y) / zoom
      const r = (v - y) * 0.71
      path.setAttribute(
        'd',
        'M' + x + ' ' + y + ' C ' + x + ' ' + (y + r) + ' ' + u + ' ' + (v - r) + ' ' + u + ' ' + v,
      )
    })
  }
  function follow() {
    cancelAnimationFrame(frame.current)
    const end = performance.now() + (reduced() ? 0 : 245)
    function run() {
      wire()
      if (performance.now() < end) frame.current = requestAnimationFrame(run)
    }
    run()
  }
  useLayoutEffect(() => {
    const board = scroll.current!,
      host = desk.current!
    if (!active) return
    const render = () => {
      if (drag.current?.moved) return
      tiles.current = layout(host, groups, zoom, ws)
      // The stacked layout scrolls the whole document. Keep its unscaled height
      // so that enlarging the board scrolls only the board, not the page.
      board.style.setProperty('--board-height', host.style.height)
      wire()
    }
    render()
    settle(tiles.current, before.current, zoom)
    before.current.clear()
    follow()
    const observer = new ResizeObserver(render)
    observer.observe(board)
    tiles.current.forEach((t) => observer.observe(t.node))
    return () => {
      observer.disconnect()
      cancelAnimationFrame(frame.current)
    }
  }, [groups, active, zoom, ws])
  useLayoutEffect(() => {
    const point = anchor.current
    if (!point) return
    const r = desk.current!.getBoundingClientRect()
    scroll.current!.scrollBy({
      left: r.left + point.dx * r.width - point.x,
      top: r.top + point.dy * r.height - point.y,
      behavior: 'instant',
    })
  }, [zoom])
  useLayoutEffect(() => {
    if (!active || !focus) return
    const node = parts(desk.current!).find((n) => n.dataset.id === focus.id)
    if (!node) return
    select(focus.id)
    const behavior = reduced() ? 'instant' : 'smooth'
    node.scrollIntoView({ block: 'nearest', inline: 'nearest', behavior })
    tween(
      node,
      [
        { opacity: 0.3, translate: '0 7px' },
        { opacity: 1, translate: '0 0' },
      ],
      210,
    )
  }, [focus, active])
  useEffect(() => {
    function key(e: globalThis.KeyboardEvent) {
      if (e.key === 'Escape') {
        cancel()
        select('')
        return
      }
      if (
        !active ||
        (e.target instanceof HTMLElement &&
          e.target.closest('button,input,textarea,dialog,[contenteditable]'))
      )
        return
      if (e.code === 'Space' && !e.repeat) {
        e.preventDefault()
        setSpace(true)
      }
      const p = doc.items.find((p) => p.id === selected)
      if (p && (e.key === 'Backspace' || e.key === 'Delete') && !document.querySelector('dialog[open]')) {
        e.preventDefault()
        onDelete(p)
      }
    }
    const up = (e: globalThis.KeyboardEvent) => {
      if (e.code === 'Space') setSpace(false)
    }
    const blur = () => {
      cancel()
      setSpace(false)
    }
    window.addEventListener('keydown', key)
    window.addEventListener('keyup', up)
    window.addEventListener('blur', blur)
    return () => {
      window.removeEventListener('keydown', key)
      window.removeEventListener('keyup', up)
      window.removeEventListener('blur', blur)
    }
  })
  useEffect(
    () => () => {
      document.body.classList.remove('is-dragging')
    },
    [],
  )
  function change(action: Action) {
    before.current = snapshot(desk.current!)
    apply(action)
  }
  useImperativeHandle(ref, () => ({
    insertion(client) {
      const deskBox = desk.current!.getBoundingClientRect(),
        width = desk.current!.clientWidth || 520
      const bottom = Math.max(0, ...tiles.current.map((t) => t.y + t.h))
      if (!client) return { x: Math.round(width * 0.09), y: Math.round(bottom ? bottom + 24 : 36) }
      return {
        x: Math.round(
          clamp((client.x - deskBox.left) / zoom - 90, 6, width - Math.min(width * 0.85, 430) - 6),
        ),
        y: Math.max(6, Math.round((client.y - deskBox.top) / zoom - 32)),
      }
    },
    arrange() {
      const points = new Map<string, Position>()
      let y = 32
      for (const t of tiles.current) {
        moveItems(points, t, { x: Math.max(8, (desk.current!.clientWidth - t.w) * 0.5), y })
        y += t.h + 24
      }
      change((w) => applyCanvasPositions(w, id, points))
      scroll.current?.scrollTo({ top: 0, left: 0, behavior: reduced() ? 'instant' : 'smooth' })
    },
  }))
  function move(t: Tile, pos: Position, independent = false) {
    const points = new Map<string, Position>()
    moveItems(points, t, { x: clamp(pos.x, 4, desk.current!.clientWidth - t.w - 4), y: Math.max(4, pos.y) })
    if (!independent) {
      const links = ws.links.filter((l) => l.kind === 'parallel' && (!l.documentId || l.documentId === id))
      if (links.length) {
        for (const other of tiles.current) if (other !== t) moveItems(points, other, other)
        const aligned = alignParallelBlockPositions(doc, links, points, t.items[0].id)
        for (const [key, pos] of aligned) {
          if (pos !== points.get(key) || t.items.some((p) => p.id === key)) points.set(key, pos)
          else points.delete(key)
        }
      }
    }
    change((w) => applyCanvasPositions(w, id, points))
  }
  function join(origin: Tile, target: Tile, index: number) {
    const root = origin.items[0],
      dest = target.items[Math.min(index, target.items.length - 1)]
    const heights = Object.fromEntries(parts(desk.current!).map((n) => [n.dataset.id!, n.offsetHeight]))
    const stay = new Map(
      doc.items
        .filter((i) => !origin.items.includes(i) && !target.items.includes(i))
        .map((p) => [p.id, { x: p.x, y: p.y }]),
    )
    change((w) =>
      applyCanvasPositions(
        magnetize(w, id, root.id, dest.id, index === target.items.length ? 'after' : 'before', heights),
        id,
        stay,
      ),
    )
    select(root.id)
    requestAnimationFrame(() => {
      if (!desk.current) return
      const n = parts(desk.current).find((n) => n.dataset.id === root.id)
      n?.scrollIntoView({ block: 'nearest', behavior: reduced() ? 'instant' : 'smooth' })
    })
  }
  function split(p: Placement) {
    const tile = tileFor(tiles.current, p.id)
    if (!tile) return
    const points = new Map(doc.items.filter((i) => i.id !== p.id).map((i) => [i.id, { x: i.x, y: i.y }]))
    if (!p.origin) points.set(p.id, { x: Math.round(tile.x + 22), y: Math.round(tile.y + tile.h + 22) })
    change((w) => applyCanvasPositions(detach(w, id, p.id), id, points))
    select(p.id)
  }
  function attach(p: Placement) {
    const tile = tileFor(tiles.current, p.id)
    if (!tile) return
    if (tile.items.length > 1) {
      split(p)
      return
    }
    const nearest = tiles.current
      .filter((t) => t !== tile)
      .sort((a, b) => Math.abs(a.y + a.h - tile.y) - Math.abs(b.y + b.h - tile.y))[0]
    if (nearest) join(tile, nearest, nearest.items.length)
  }
  function key(e: KeyboardEvent<HTMLDivElement>, items: Placement[]) {
    if (e.target !== e.currentTarget) return
    const p = items.find((p) => p.id === selected) || items[0],
      t = tileFor(tiles.current, p.id)
    if (!t) return
    if (e.key === 'Enter') {
      e.preventDefault()
      if (e.metaKey || e.ctrlKey || (tiles.current.length === 1 && items.length === 1)) onEdit(p)
      else attach(p)
    }
    if (e.key === 'F2') {
      e.preventDefault()
      onEdit(p)
    }
    if (!e.key.startsWith('Arrow')) return
    e.preventDefault()
    const amount = e.shiftKey ? 28 : 6
    move(t, {
      x: t.x + (e.key === 'ArrowLeft' ? -amount : e.key === 'ArrowRight' ? amount : 0),
      y: t.y + (e.key === 'ArrowUp' ? -amount : e.key === 'ArrowDown' ? amount : 0),
    }, e.altKey)
  }
  function start(e: PointerEvent<HTMLDivElement>) {
    if (
      drag.current ||
      !e.isPrimary ||
      e.button > 1 ||
      (e.target as HTMLElement).closest('button,a,textarea,input')
    )
      return
    const p = (e.target as HTMLElement).closest<HTMLElement>('.part')
    const item =
      pan || space || e.button === 1
        ? undefined
        : tiles.current.find((t) => t.node.contains(e.target as Node))
    if (!item && !pan && !space && e.button !== 1) {
      select('')
      return
    }
    if (item) select(p?.dataset.id || item.items[0].id)
    const board = scroll.current!
    drag.current = {
      id: e.pointerId,
      start: { x: e.clientX, y: e.clientY },
      scroll: { x: board.scrollLeft, y: board.scrollTop },
      item,
      moved: false,
      grip: item ? (e.clientY - item.node.getBoundingClientRect().top) / zoom : 0,
      pos: { x: item?.x || 0, y: item?.y || 0 },
    }
  }
  function preview(d: Drag, near?: Slot) {
    if (d.slot?.target === near?.target && d.slot?.index === near?.index) return
    for (const child of desk.current!.querySelectorAll<HTMLElement>('[data-shift]')) {
      child.style.translate = ''
      delete child.dataset.shift
    }
    d.slot = near
    const line = guide.current!
    line.hidden = !near
    if (!near) return
    const t = near.target
    line.style.width = t.w * 0.91 + 'px'
    line.style.transform = at(t.x + t.w * 0.045, near.y + (near.index ? 2 : -33))
    tween(
      line,
      [
        { opacity: 0, scale: '.94 1' },
        { opacity: 1, scale: '1 1' },
      ],
      115,
    )
    if (near.index && near.index < t.items.length) {
      const from = parts(t.node)[near.index]
      for (const child of [...t.node.children] as HTMLElement[])
        if (child.offsetTop >= from.offsetTop) {
          child.style.translate = '0 33px'
          child.dataset.shift = ''
        }
    }
  }
  function progress(e: PointerEvent<HTMLDivElement>) {
    const d = drag.current,
      board = scroll.current!
    if (!d || e.pointerId !== d.id || !e.buttons) return
    const dx = e.clientX - d.start.x,
      dy = e.clientY - d.start.y
    if (!d.moved) {
      if (Math.hypot(dx, dy) < 4) return
      d.moved = true
      board.setPointerCapture(e.pointerId)
      if (d.item) {
        d.item.node.dataset.grab = ''
        document.body.classList.add('is-dragging')
      } else board.classList.add('panning')
    }
    const item = d.item
    if (!item) {
      board.scrollTo(d.scroll.x - dx, d.scroll.y - dy)
      return
    }
    const box = board.getBoundingClientRect()
    if (e.clientY < box.top + 30) board.scrollTop -= 11
    if (e.clientY > box.bottom - 30) board.scrollTop += 11
    d.pos = {
      x: clamp(
        item.x + (dx + board.scrollLeft - d.scroll.x) / zoom,
        3,
        desk.current!.clientWidth - item.w - 3,
      ),
      y: Math.max(3, item.y + (dy + board.scrollTop - d.scroll.y) / zoom),
    }
    item.node.style.transform = at(d.pos.x, d.pos.y)
    preview(d, magnet ? magneticSlot(item, tiles.current, d.pos, dy / zoom, d.grip, d.slot) : undefined)
    wire()
  }
  function cancel(commit = false, independent = false) {
    const d = drag.current
    if (!d) return
    drag.current = null
    const item = d.item,
      slot = d.slot
    preview(d)
    document.body.classList.remove('is-dragging')
    scroll.current?.classList.remove('panning')
    if (!item || !d.moved) return
    delete item.node.dataset.grab
    if (!commit) {
      item.node.style.transform = at(item.x, item.y)
      wire()
      return
    }
    if (slot) join(item, slot.target, slot.index)
    else move(item, d.pos, independent)
  }
  function resize(delta: number) {
    anchor.current = null
    setZoom((z) => (delta === 0 ? 1 : clamp(Math.round((z + delta) * 100) / 100, 0.5, 2)))
  }
  const segments = new Set(doc.items.map((p) => p.segmentId))
  return (
    <>
      <div
        className={'scroll' + (pan || space ? ' pan' : '')}
        hidden={!active}
        id="canvas"
        tabIndex={-1}
        ref={scroll}
        onPointerDown={start}
        onPointerMove={progress}
        onPointerUp={(e) => cancel(true, e.altKey)}
        onPointerCancel={() => cancel()}
        onDoubleClick={(e) => {
          if (!pan && !(e.target as Element).closest('.stack,button')) onCreate()
        }}
        onLostPointerCapture={() => cancel()}
        onPointerLeave={() => {
          if (!drag.current?.moved) cancel()
        }}
      >
        <div className="space">
          <div className="desk" ref={desk}>
            <div className="rails" aria-hidden>
              <i className="source" />
              <i className="scratch" />
              <i className="group" />
              <i className="test" />
            </div>
            <svg className="wires" aria-hidden>
              {ws.links
                .filter(
                  (l) => segments.has(l.a) && segments.has(l.b) && (!l.documentId || l.documentId === id),
                )
                .map((l, i) => (
                  <path key={l.id || i} data-from={l.a} data-to={l.b} />
                ))}
            </svg>
            {groups.map((items) => (
              <div
                key={items[0].id}
                role="group"
                tabIndex={0}
                aria-label={items.map((i) => ws.segments[i.segmentId]?.title).join('，')}
                aria-describedby="card-help"
                className={'card stack' + (items.some((i) => i.id === selected) ? ' selected' : '')}
                onKeyDown={(e) => key(e, items)}
                onFocus={(e) => {
                  if (e.target === e.currentTarget && !items.some((i) => i.id === selected))
                    select(items[0].id)
                }}
              >
                {items.map((p, i) => {
                  const s = ws.segments[p.segmentId]
                  if (!s) return null
                  return (
                    <Fragment key={p.id}>
                      {i > 0 && (
                        <div className="seam">
                          <button className="unjoin" aria-label="拆开碎片" onClick={() => split(p)}>
                            <Icon name="join" />
                          </button>
                        </div>
                      )}
                      <section
                        className={'part ' + kind(s)}
                        data-id={p.id}
                        onDoubleClick={(e) => {
                          if (!(e.target as Element).closest('button')) onEdit(p)
                        }}
                      >
                        <Content p={p} s={s} onSource={onSource} onConcept={onConcept} />
                        <div className="part-actions">
                          <button aria-label="编辑碎片" onClick={() => onEdit(p)}>
                            <Icon name="pencil" size={16} />
                          </button>
                          {(items.length > 1 || groups.length > 1) && (
                            <button
                              className="attach"
                              aria-label={items.length > 1 ? '拆出此碎片' : '拼到邻近碎片下方'}
                              data-split={items.length > 1 ? '' : undefined}
                              onClick={() => attach(p)}
                            >
                              <Icon name="splice" />
                            </button>
                          )}
                        </div>
                      </section>
                    </Fragment>
                  )
                })}
              </div>
            ))}
            <div className="guide drop-line" ref={guide} hidden>
              <span>
                <Icon name="magnet" size={16} />
                松开拼接
              </span>
            </div>
          </div>
        </div>
        {!groups.length && (
          <div className="empty-desk">
            <Icon name="quote" size={22} />
            <p>{doc.pdfSource ? '选中 PDF 文字，摘到这里' : '在画布上写下第一条笔记'}</p>
            <button onClick={() => onCreate()}>
              <Icon name="plus" size={16} />
              新建碎片
            </button>
          </div>
        )}
      </div>
      <div className="tools float" role="group" aria-label="画布工具" hidden={!active}>
        <button className="point" aria-label="选择" aria-pressed={!pan} onClick={() => setPan(false)}>
          <Icon name="select" />
        </button>
        <button className="move" aria-label="平移" aria-pressed={pan} onClick={() => setPan(true)}>
          <Icon name="hand" />
        </button>
        <i />
        <button className="note" aria-label="写笔记" onClick={() => onCreate()}>
          <Icon name="pencil" />
        </button>
        <button className="formula" aria-label="插入公式" onClick={() => onCreate(true)}>
          <Icon name="sigma" />
        </button>
        <button className="magnet" aria-label="磁吸拼接" aria-pressed={magnet} onClick={onMagnet}>
          <Icon name="magnet" />
        </button>
      </div>
      <div className="scale float" role="group" aria-label="画布缩放" hidden={!active}>
        <button className="out" aria-label="缩小" disabled={zoom <= 0.5} onClick={() => resize(-0.1)}>
          <Icon name="minus" />
        </button>
        <button className="size" aria-label="恢复原始缩放" onClick={() => resize(0)}>
          {Math.round(zoom * 100)}%
        </button>
        <button className="in" aria-label="放大" disabled={zoom >= 2} onClick={() => resize(0.1)}>
          <Icon name="plus" />
        </button>
      </div>
      <span className="visually-hidden" id="card-help">
        双击或按 F2 编辑，方向键移动，回车拼接或拆开。拖近碎片边缘，松开拼接。
      </span>
    </>
  )
}
