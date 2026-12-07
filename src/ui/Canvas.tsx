import {
  BookOpen,
  GitMerge,
  Hand,
  Link2,
  Magnet,
  Maximize,
  Minus,
  MoreHorizontal,
  MousePointer2,
  Plus,
  ScrollText,
  SearchX,
} from 'lucide-react'
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type PointerEvent as ReactPointerEvent,
} from 'react'
import type {
  BubbleColor,
  CardHeights,
  NoteDocument,
  Placement,
  Position,
  Segment,
  SegmentDraft,
  Workspace,
} from '../core'
import { canvasPositions, placementTitle } from '../core'
import { MarkdownContent } from '../editor'
import './canvas.css'
import { IconButton, types } from './common'

const WIDTH = 272
const palette: Record<BubbleColor, string> = {
  mint: '#a9b89a',
  sand: '#c9bb92',
  lavender: '#b0a5bd',
  blue: '#93aebd',
  rose: '#c9a294',
  peach: '#c2a483',
}
type Props = {
  links: Workspace['links']
  order?: string[]
  ws: Workspace
  doc: NoteDocument
  items: Placement[]
  exploded: boolean
  titlesOnly: boolean
  onInspect: (p: Placement) => void
  onNew: (pos?: Position, draft?: Partial<SegmentDraft>) => void
  onMove: (id: string, x: number, y: number) => void
  onJoin: (id: string, target: string, before: boolean, heights: CardHeights) => void
  onReference: (id: string, pos: Position) => void
  onConceptReference: (id: string, pos: Position) => void
  onContext: (p: Placement) => void
  clearFilter: () => void
}
type Drag = {
  id: string
  start: Position
  base: Position
  dx: number
  dy: number
  moved: boolean
  target?: string
  before: boolean
}
function preview(s: Segment) {
  if (s.kind === 'image') return s.body.match(/!\[[^\]]*\]\((?:<[^>]*>|[^)]*)\)/)?.[0] || s.body
  if (s.kind === 'formula') return s.body.match(/\$\$[\s\S]+?\$\$/)?.[0] || s.body
  return s.body
    .split('\n')
    .filter(Boolean)
    .slice(0, 2)
    .map((t) => t.replace(/^\s*[-*>]+\s*/, ''))
    .join(' ')
}
export function Canvas(props: Props) {
  const { ws, doc, items, exploded } = props
  const box = useRef<HTMLDivElement>(null)
  const [size, setSize] = useState({ w: 1000, h: 650 })
  const [scale, setScale] = useState(1),
    [autoFit, setAutoFit] = useState(true)
  const [pan, setPan] = useState({ x: 0, y: 0 })
  const [tool, setTool] = useState<'pointer' | 'hand'>('pointer')
  const [magnet, setMagnet] = useState(true),
    [drag, setDrag] = useState<Drag>()
  const moving = useRef<Drag | undefined>(undefined)
  const panning = useRef<{ start: Position; pan: Position } | undefined>(undefined)
  const cards = useRef(new Map<string, HTMLElement>())
  const [heights, setHeights] = useState<Record<string, number>>({})
  const resizeCards = useCallback(() => {
    setHeights((prev) => {
      const next = Object.fromEntries([...cards.current].map(([id, el]) => [id, el.offsetHeight]))
      return Object.keys(next).length === Object.keys(prev).length &&
        Object.keys(next).every((k) => next[k] === prev[k])
        ? prev
        : next
    })
  }, [])
  useLayoutEffect(() => {
    const el = box.current
    if (!el) return
    const update = () => setSize({ w: el.clientWidth, h: el.clientHeight })
    const ro = new ResizeObserver(update)
    ro.observe(el)
    update()
    return () => ro.disconnect()
  }, [])
  useLayoutEffect(() => {
    const ro = new ResizeObserver(resizeCards)
    cards.current.forEach((el) => ro.observe(el))
    resizeCards()
    return () => ro.disconnect()
  }, [items, resizeCards])
  useEffect(() => {
    setAutoFit(true)
    setPan({ x: 0, y: 0 })
  }, [doc.id, exploded])
  const arranged = canvasPositions(doc.items, heights)
  const basePos = (p: Placement): Position =>
    exploded ? (p.capture ?? p.origin ?? p) : (arranged.get(p.id) ?? p)
  const points = items.map((p) => basePos(p))
  const minX = Math.min(0, ...points.map((p) => p.x - 20)),
    minY = Math.min(0, ...points.map((p) => p.y - 16))
  const fitW = Math.max(1000, ...points.map((p) => p.x + WIDTH + 28)) - minX
  const fitH = Math.max(505, ...items.map((p) => basePos(p).y + (heights[p.id] || 174) + 18)) - minY
  const fitted = Math.min(1.3, Math.max(0.3, Math.min((size.w - 24) / fitW, (size.h - 70) / fitH)))
  const zoom = autoFit ? fitted : scale
  const offset = {
    x: (size.w - fitW * zoom) / 2 - minX * zoom + pan.x,
    y: Math.max(8, (size.h - 72 - fitH * zoom) / 2) - minY * zoom + pan.y,
  }
  const world = (x: number, y: number): Position => {
    const r = box.current!.getBoundingClientRect()
    return { x: (x - r.left - offset.x) / zoom, y: (y - r.top - offset.y) / zoom }
  }
  function changeZoom(next: number) {
    const n = Math.max(0.25, Math.min(2.4, next))
    setScale(n)
    setAutoFit(false)
  }
  function fit() {
    setAutoFit(true)
    setPan({ x: 0, y: 0 })
  }
  function position(p: Placement): Position {
    const base = basePos(p)
    const group = items.find((i) => i.id === drag?.id)?.groupId
    return drag && (p.id === drag.id || (group && p.groupId === group))
      ? { x: base.x + drag.dx, y: base.y + drag.dy }
      : base
  }
  function start(e: ReactPointerEvent, p?: Placement) {
    if ((e.button !== 0 && e.button !== 1) || (e.target as HTMLElement).closest('button, input, a')) return
    if (tool === 'hand' || e.button === 1 || !p) {
      if (p) e.stopPropagation()
      panning.current = { start: { x: e.clientX, y: e.clientY }, pan }
    } else {
      e.stopPropagation()
      moving.current = {
        id: p.id,
        start: { x: e.clientX, y: e.clientY },
        base: basePos(p),
        dx: 0,
        dy: 0,
        moved: false,
        before: false,
      }
    }
    box.current?.setPointerCapture(e.pointerId)
  }
  function pointerMove(e: ReactPointerEvent) {
    if (panning.current) {
      const p = panning.current
      setPan({ x: p.pan.x + e.clientX - p.start.x, y: p.pan.y + e.clientY - p.start.y })
      return
    }
    const d = moving.current
    if (!d) return
    if (!d.moved && Math.hypot(e.clientX - d.start.x, e.clientY - d.start.y) < 5) return
    if (exploded) return
    const dx = (e.clientX - d.start.x) / zoom,
      dy = (e.clientY - d.start.y) / zoom
    const at = world(e.clientX, e.clientY)
    const group = items.find((i) => i.id === d.id)?.groupId
    const target = magnet
      ? items.find(
          (p) =>
            p.id !== d.id &&
            (!group || group !== p.groupId) &&
            at.x >= basePos(p).x - 12 &&
            at.x <= basePos(p).x + WIDTH + 12 &&
            at.y >= basePos(p).y - 18 &&
            at.y <= basePos(p).y + (heights[p.id] || 180) + 18,
        )
      : undefined
    moving.current = {
      ...d,
      dx,
      dy,
      moved: true,
      target: target?.id,
      before: !!target && at.y < basePos(target).y + (heights[target.id] || 180) / 2,
    }
    setDrag({ ...moving.current })
  }
  function end(cancel = false) {
    const d = moving.current
    moving.current = undefined
    panning.current = undefined
    setDrag(undefined)
    if (!d || cancel) return
    const p = items.find((p) => p.id === d.id)
    if (!p) return
    if (!d.moved) {
      props.onInspect(p)
      return
    }
    if (d.target) props.onJoin(d.id, d.target, d.before, heights)
    else props.onMove(d.id, Math.round(p.x + d.dx), Math.round(p.y + d.dy))
  }
  const nodes = new Map(items.map((p) => [p.segmentId, p]))
  const edges = props.links.flatMap((link) => {
    const a = nodes.get(link.a),
      b = nodes.get(link.b)
    if (!a || !b) return []
    const ap = position(a),
      bp = position(b)
    const rightward = Math.abs(ap.x - bp.x) > WIDTH * 0.67
    const dir = (rightward ? ap.x < bp.x : ap.y < bp.y) ? 1 : -1
    const ah = heights[a.id] || 166,
      bh = heights[b.id] || 166
    const x1 = ap.x + (rightward ? (dir === 1 ? WIDTH : 0) : WIDTH / 2),
      y1 = ap.y + (rightward ? ah / 2 : dir === 1 ? ah : 0)
    const x2 = bp.x + (rightward ? (dir === 1 ? 0 : WIDTH) : WIDTH / 2),
      y2 = bp.y + (rightward ? bh / 2 : dir === 1 ? 0 : bh)
    const bend = Math.max(25, Math.min(100, Math.abs(rightward ? x2 - x1 : y2 - y1) * 0.55)) * dir
    return [
      {
        key: a.id + b.id,
        path:
          'M ' +
          x1 +
          ' ' +
          y1 +
          ' C ' +
          (x1 + (rightward ? bend : 0)) +
          ' ' +
          (y1 + (rightward ? 0 : bend)) +
          ' ' +
          (x2 - (rightward ? bend : 0)) +
          ' ' +
          (y2 - (rightward ? 0 : bend)) +
          ' ' +
          x2 +
          ' ' +
          y2,
        x1,
        y1,
        x2,
        y2,
      },
    ]
  })
  return (
    <div
      className={'canvas ' + (tool === 'hand' ? 'pan-mode' : '') + (exploded ? ' exploded' : '')}
      ref={box}
      onPointerDown={(e) => start(e)}
      onPointerMove={pointerMove}
      onPointerUp={() => end()}
      onPointerCancel={() => end(true)}
      onWheel={(e) => {
        if (e.ctrlKey || e.metaKey) changeZoom(zoom * (e.deltaY > 0 ? 0.92 : 1.08))
        else setPan((v) => ({ x: v.x - e.deltaX, y: v.y - e.deltaY }))
      }}
      onDoubleClick={(e) => {
        if (!(e.target as HTMLElement).closest('.card,.float-control,button') && !exploded)
          props.onNew(world(e.clientX, e.clientY))
      }}
      onDragOver={(e) => e.preventDefault()}
      onDrop={(e) => {
        e.preventDefault()
        const pos = world(e.clientX, e.clientY)
        const clip = e.dataTransfer.getData('application/x-chenxi-pdf-clip'),
          id = e.dataTransfer.getData('application/x-folio-segment'),
          concept = e.dataTransfer.getData('application/x-folio-concept')
        if (clip) {
          try {
            props.onNew(pos, JSON.parse(clip))
          } catch {
            /* Unsupported clipboard payload. */
          }
        } else if (concept && ws.documents.some((d) => d.id === concept && d.kind === 'concept'))
          props.onConceptReference(concept, pos)
        else if (id && ws.segments[id]) props.onReference(id, pos)
      }}
    >
      <div
        className="canvas-world"
        style={{ transform: 'translate(' + offset.x + 'px,' + offset.y + 'px) scale(' + zoom + ')' }}
      >
        <svg className="connections" aria-hidden="true">
          {edges.map((e) => (
            <g key={e.key}>
              <path d={e.path} />
            </g>
          ))}
        </svg>
        {items.map((p) => {
          const s = ws.segments[p.segmentId]
          if (!s) return null
          const kind = types[s.kind],
            Icon = kind.icon,
            pt = position(p),
            external = !!p.reference || s.documentId !== doc.id
          const num = (props.order ? props.order.indexOf(p.id) : doc.items.findIndex((i) => i.id === p.id)) + 1
          return (
            <article
              key={p.id}
              role="button"
              tabIndex={0}
              aria-label={s.title}
              ref={(el) => {
                if (el) cards.current.set(p.id, el)
                else cards.current.delete(p.id)
              }}
              className={
                'card color-' +
                s.color +
                (!exploded && p.groupId ? ' joined' : '') +
                (drag?.id === p.id ? ' dragging' : '') +
                (drag?.target === p.id ? ' target' : '') +
                (external ? ' reference' : '')
              }
              style={{ transform: 'translate(' + pt.x + 'px,' + pt.y + 'px)', width: WIDTH }}
              onPointerDown={(e) => start(e, p)}
              onContextMenu={(e) => {
                e.preventDefault()
                props.onContext(p)
              }}
              onKeyDown={(e) => {
                if (e.target === e.currentTarget && (e.key === 'Enter' || e.key === ' ')) {
                  e.preventDefault()
                  props.onInspect(p)
                }
              }}
            >
              <div className="card-head">
                <span className="card-kind">
                  <Icon size={13} />
                  {external ? (s.documentId === doc.id ? '片段引用' : '跨文档引用') : kind.label}
                </span>
                <span className="card-seq">{String(num).padStart(2, '0')}</span>
                <button className="more-card" title="碎片详情" onClick={() => props.onInspect(p)}>
                  <MoreHorizontal size={17} />
                </button>
              </div>
              <h3>{placementTitle(s, p)}</h3>
              {!external && !props.titlesOnly && (
                <div className={'card-body kind-' + s.kind}>
                  <MarkdownContent text={preview(s)} />
                </div>
              )}
              <div className="card-foot">
                {s.tags[0] && <span className="card-tag"># {s.tags[0]}</span>}
                <span className="source-hint">
                  {external ? (
                    <>
                      <Link2 /> {ws.documents.find((d) => d.id === s.documentId)?.title}
                    </>
                  ) : s.source?.type === 'pdf' ? (
                    <>
                      <ScrollText /> P. {s.source.page || 1}
                    </>
                  ) : p.groupId ? (
                    <>
                      <GitMerge /> 已拼接
                    </>
                  ) : null}
                </span>
              </div>
              {drag?.target === p.id && (
                <div className={'snap-indicator ' + (drag.before ? 'before' : 'after')}>
                  <Magnet size={13} />
                  松开后拼接到{drag.before ? '前' : '后'}方
                </div>
              )}
            </article>
          )
        })}
        <svg className="connections ports" aria-hidden="true">
          {edges.map((e) => (
            <g key={e.key}>
              <circle cx={e.x1} cy={e.y1} r="3.3" />
              <circle cx={e.x2} cy={e.y2} r="3.3" />
            </g>
          ))}
        </svg>
      </div>
      {!items.length && (
        <div className="canvas-empty">
          {doc.items.length ? <SearchX /> : <BookOpen />}
          <h3>{doc.items.length ? '没有符合筛选的碎片' : '从第一张碎片开始'}</h3>
          <button className="btn" onClick={() => (doc.items.length ? props.clearFilter() : props.onNew())}>
            {doc.items.length ? '清除筛选' : '新建碎片'}
          </button>
        </div>
      )}
      <div className="float-control zoom-tools" onPointerDown={(e) => e.stopPropagation()}>
        <IconButton label="缩小画布" onClick={() => changeZoom(zoom - 0.1)}>
          <Minus />
        </IconButton>
        <span>{Math.round(zoom * 100)}%</span>
        <IconButton label="放大画布" onClick={() => changeZoom(zoom + 0.1)}>
          <Plus />
        </IconButton>
        <i />
        <IconButton label="适应画布" onClick={fit}>
          <Maximize />
        </IconButton>
      </div>
      <div className="float-control canvas-tools" onPointerDown={(e) => e.stopPropagation()}>
        <IconButton
          label="选择与拖动碎片"
          className={tool === 'pointer' ? 'tool-active' : ''}
          onClick={() => setTool('pointer')}
        >
          <MousePointer2 />
        </IconButton>
        <IconButton
          label="平移画布"
          className={tool === 'hand' ? 'tool-active' : ''}
          onClick={() => setTool('hand')}
        >
          <Hand />
        </IconButton>
        <i />
        <IconButton label="在画布添加碎片" onClick={() => props.onNew()}>
          <Plus />
        </IconButton>
        <IconButton
          label={magnet ? '关闭磁吸' : '启用磁吸'}
          aria-pressed={magnet}
          className={magnet ? 'magnetic' : ''}
          onClick={() => setMagnet(!magnet)}
        >
          <Magnet />
        </IconButton>
      </div>
      {items.length > 0 && (
        <button
          title="导航图 · 点击复位"
          className="minimap float-control"
          onClick={fit}
          onPointerDown={(e) => e.stopPropagation()}
        >
          <svg viewBox={[minX, minY, fitW, fitH].join(' ')} aria-label="画布导航图">
            <rect className="mini-bg" x={minX + 2} y={minY + 2} width={fitW - 4} height={fitH - 4} rx="25" />
            {items.map((p) => (
              <rect
                key={p.id}
                x={basePos(p).x}
                y={basePos(p).y}
                width={WIDTH}
                height={heights[p.id] || 150}
                rx="10"
                fill={palette[ws.segments[p.segmentId].color]}
              />
            ))}
          </svg>
        </button>
      )}
    </div>
  )
}
