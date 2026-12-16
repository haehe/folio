import { readOption, remember } from '../services/preferences'
import { bindCanvasZoom } from '../utils/canvasZoom'
import {
  BookOpen,
  ChevronDown,
  ChevronUp,
  Frame,
  GitMerge,
  Hand,
  Link2,
  Magnet,
  Maximize,
  Minus,
  MoreHorizontal,
  MousePointer2,
  Plus,
  Scan,
  ScrollText,
  SearchX,
  SquareDashed,
  Unlink,
  Workflow,
  X,
} from 'lucide-react'
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type PointerEvent as ReactPointerEvent,
} from 'react'
import { createPortal } from 'react-dom'
import type {
  BubbleColor,
  CanvasSnapSide,
  CanvasFrame,
  CardHeights,
  Link,
  LinkKind,
  NoteDocument,
  Placement,
  Position,
  Segment,
  SegmentDraft,
  Workspace,
} from '../core'
import {
  alignParallelBlockPositions,
  computeBusRoutes,
  computeLayeredLayout,
  computeLineage,
  findMagnetTarget,
  placementTitle,
  resolveNonOverlappingPositions,
} from '../core'
import { MarkdownContent, type FormulaRenderProps } from '../editor'
import { buildCollapsedDerivationLatex, collectFormulaLatex } from '../editor/derivation'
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
type DragSide = CanvasSnapSide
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
  onMove: (id: string, x: number, y: number, altKey: boolean) => void
  onRelate: (id: string, target: string, side: DragSide, heights: CardHeights) => void
  onReference: (id: string, pos: Position) => void
  onConceptReference: (id: string, pos: Position) => void
  onContext: (p: Placement) => void
  onLink: (a: string, b: string, kind: LinkKind, label?: string) => void
  onUpdateLink: (a: string, b: string, patch: Partial<Pick<Link, 'kind' | 'label'>>) => void
  onRemoveLink: (a: string, b: string) => void
  onCreateFrame: (title: string, memberIds: string[]) => void
  onUpdateFrame: (frameId: string, patch: Partial<CanvasFrame>) => void
  onRemoveFrame: (frameId: string) => void
  onToggleCollapse: (placementId: string) => void
  onApplyPositions: (positions: Map<string, Position>) => void
  onDetach: (placementId: string) => void
  layoutRequest?: number
  spacingScale?: number
  onRowDrop: (source: Placement, targetSegmentId: string, targetLineHint: number, targetText: string) => void
  clearFilter: () => void
  formula?: FormulaRenderProps
}
type Drag = {
  id: string
  start: Position
  base: Position
  dx: number
  dy: number
  moved: boolean
  alt: boolean
  target?: string
  side: DragSide
  rowTarget?: { segmentId: string; line: number; text: string }
}
function preview(s: Segment) {
  if (s.kind === 'image') return s.body.match(/!\[[^\]]*\]\((?:<[^>]*>|[^)]*)\)/)?.[0] || s.body
  if (s.kind === 'formula') {
    const formulas = collectFormulaLatex(s.body)
    if (formulas.length >= 2) {
      const collapsed = buildCollapsedDerivationLatex(formulas[0], formulas.slice(1))
      if (collapsed) return '$$' + collapsed + '$$'
    }
    return s.body.match(/\$\$[\s\S]+?\$\$/)?.[0] || s.body
  }
  return s.body
    .split('\n')
    .filter(Boolean)
    .slice(0, 2)
    .map((t) => t.replace(/^\s*[-*>]+\s*/, ''))
    .join(' ')
}
const sideLabel: Record<DragSide, string> = {
  left: '平行并列 · 松开水平对齐',
  right: '平行并列 · 松开水平对齐',
  top: '松开拼接到前方',
  bottom: '松开拼接到后方',
}
const edgeGlow: Record<DragSide, { dragged: DragSide; target: DragSide }> = {
  left: { dragged: 'right', target: 'left' },
  right: { dragged: 'left', target: 'right' },
  top: { dragged: 'bottom', target: 'top' },
  bottom: { dragged: 'top', target: 'bottom' },
}
const clampZoom = (scale: number) => Math.max(0.25, Math.min(2.4, scale))
type CanvasView = { scale: number; autoFit: boolean; pan: Position; pinchHeight?: number }

export function Canvas(props: Props) {
  const { ws, doc, items, exploded } = props
  const box = useRef<HTMLDivElement>(null)
  const [size, setSize] = useState({ w: 1000, h: 650 })
  const [{ scale, autoFit, pan, pinchHeight }, setView] = useState<CanvasView>({
    scale: 1, autoFit: true, pan: { x: 0, y: 0 },
  })
  const [tool, setTool] = useState<'pointer' | 'hand' | 'frame'>('pointer')
  const [magnet, setMagnet] = useState(() => readOption('magnet', true)),
    [drag, setDrag] = useState<Drag>()
  const [portDrag, setPortDrag] = useState<{ from: DragSide; segmentId: string; x: number; y: number }>()
  const [marquee, setMarquee] = useState<{ x1: number; y1: number; x2: number; y2: number }>()
  const [frameDraft, setFrameDraft] = useState<{ memberIds: string[]; x: number; y: number }>()
  const [frameTitle, setFrameTitle] = useState('宣纸组框')
  const [linkEdit, setLinkEdit] = useState<{ a: string; b: string; x: number; y: number }>()
  const [selectedLink, setSelectedLink] = useState<{ a: string; b: string }>()
  const [linkLabel, setLinkLabel] = useState('')
  const [linkFocus, setLinkFocus] = useState(false)
  const linkLabelInputRef = useRef<HTMLInputElement>(null)
  const [focusMode, setFocusMode] = useState(false)
  const [hoveredId, setHoveredId] = useState<string>()
  const [selectedId, setSelectedId] = useState<string>()
  const [ghost, setGhost] = useState<{ x: number; y: number; title: string }>()
  const [frameDrag, setFrameDrag] = useState<{ frameId: string; dx: number; dy: number }>()
  const [semanticZoom, setSemanticZoom] = useState(false)
  const [framePortDrag, setFramePortDrag] = useState<{ frameId: string; x: number; y: number }>()
  const moving = useRef<Drag | undefined>(undefined)
  const panning = useRef<{ start: Position; pan: Position } | undefined>(undefined)
  const porting = useRef<{ from: DragSide; segmentId: string; sourceId: string; frameId?: string } | undefined>(undefined)
  const marqueeRef = useRef<{ start: Position } | undefined>(undefined)
  const cards = useRef(new Map<string, HTMLElement>())
  const layoutUndo = useRef<Map<string, Position>[]>([])
  const frameDragRef = useRef<{ frameId: string; start: Position; members: Map<string, Position> } | undefined>(undefined)
  const rowHighlightRef = useRef<HTMLElement | undefined>(undefined)
  const handledLayoutRequest = useRef(props.layoutRequest ?? 0)
  const [heights, setHeights] = useState<Record<string, number>>({})
  const [pendingParallel, setPendingParallel] = useState<{
    sourceId: string
    targetId: string
    side: DragSide
    x: number
    y: number
    dx: number
    dy: number
    alt: boolean
  }>()
  const resizeCards = useCallback(() => {
    setHeights((prev) => {
      const next = Object.fromEntries([...cards.current].map(([id, el]) => [id, el.offsetHeight]))
      return Object.keys(next).length === Object.keys(prev).length &&
        Object.keys(next).every((k) => next[k] === prev[k])
        ? prev
        : next
    })
  }, [])
  /** 从 DOM 实时读取卡片高度，防止字体放大或图片加载后旧高度缓存导致上下间距过近。 */
  function currentHeights(): Record<string, number> {
    const next: Record<string, number> = { ...heights }
    for (const [id, el] of cards.current) next[id] = el.offsetHeight
    return next
  }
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
    setView({ scale: 1, autoFit: true, pan: { x: 0, y: 0 } })
    setPendingParallel(undefined)
  }, [doc.id, exploded])
  useEffect(() => {
    if (linkEdit && linkFocus) {
      linkLabelInputRef.current?.focus()
      setLinkFocus(false)
    }
  }, [linkEdit, linkFocus])
  const rawBasePos = (p: Placement): Position => (exploded ? (p.capture ?? p.origin ?? p) : p)
  const stackedBasePositions = exploded
    ? new Map(items.map((p) => [p.id, rawBasePos(p)]))
    : resolveNonOverlappingPositions(
        items,
        new Map(items.map((p) => [p.id, rawBasePos(p)])),
        heights,
        8,
        8,
      )
  const basePos = (p: Placement): Position => stackedBasePositions.get(p.id) ?? rawBasePos(p)
  const bySeg = new Map(items.map((p) => [p.segmentId, p]))
  const frameIdOf = new Map<string, string>()
  for (const frame of doc.frames ?? []) for (const id of frame.memberIds) frameIdOf.set(id, frame.id)
  const previewPositions = (() => {
    const next = new Map(items.map((p) => [p.id, basePos(p)]))
    if (frameDrag) {
      for (const p of items) {
        if (frameIdOf.get(p.id) !== frameDrag.frameId) continue
        const current = next.get(p.id)
        if (current) next.set(p.id, { x: current.x + frameDrag.dx, y: current.y + frameDrag.dy })
      }
    }
    if (!drag && pendingParallel) {
      const selected = items.find((item) => item.id === pendingParallel.sourceId)
      if (!selected) return next
      const movingIds = selected.groupId
        ? items.filter((item) => item.groupId === selected.groupId).map((item) => item.id)
        : [selected.id]
      for (const id of movingIds) {
        const current = next.get(id)
        if (current) next.set(id, { x: current.x + pendingParallel.dx, y: current.y + pendingParallel.dy })
      }
      return pendingParallel.alt ? next : alignParallelBlockPositions(doc, props.links, next, selected.id)
    }
    if (!drag) return next
    const selected = items.find((item) => item.id === drag.id)
    if (!selected) return next
    const movingIds = selected.groupId
      ? items.filter((item) => item.groupId === selected.groupId).map((item) => item.id)
      : [selected.id]
    for (const id of movingIds) {
      const current = next.get(id)
      if (current) next.set(id, { x: current.x + drag.dx, y: current.y + drag.dy })
    }
    return drag.alt ? next : alignParallelBlockPositions(doc, props.links, next, selected.id)
  })()
  const position = (p: Placement): Position => previewPositions.get(p.id) ?? basePos(p)
  const points = items.map((p) => position(p))
  const minX = Math.min(0, ...points.map((p) => p.x - 20)),
    minY = Math.min(0, ...points.map((p) => p.y - 16))
  const fitW = Math.max(1000, ...points.map((p) => p.x + WIDTH + 28)) - minX
  const fitH = Math.max(505, ...items.map((p) => basePos(p).y + (heights[p.id] || 174) + 18)) - minY
  // Semantic zoom reflows card titles. Keep the initial centering height until
  // Fit is requested, while the minimap continues to use the live card bounds.
  const viewHeight = pinchHeight ?? fitH
  const fitted = Math.min(1.3, Math.max(0.3, Math.min((size.w - 24) / fitW, (size.h - 70) / viewHeight)))
  const zoom = autoFit ? fitted : scale
  useEffect(() => {
    if (autoFit) {
      setSemanticZoom(false)
      return
    }
    setSemanticZoom((prev) => {
      if (zoom < 0.46) return true
      if (zoom > 0.54) return false
      return prev
    })
  }, [autoFit, zoom])
  const offsetAt = useCallback(
    (z: number, p: Position) => ({
      x: (size.w - fitW * z) / 2 - minX * z + p.x,
      y: Math.max(8, (size.h - 72 - viewHeight * z) / 2) - minY * z + p.y,
    }),
    [size.w, size.h, fitW, viewHeight, minX, minY],
  )
  const offset = offsetAt(zoom, pan)
  useLayoutEffect(() => {
    const element = box.current!
    return bindCanvasZoom(element, (factor, clientX, clientY) => {
      const bounds = element.getBoundingClientRect()
      const x = clientX - bounds.left
      const y = clientY - bounds.top
      // Commit scale and translation together so a burst of wheel events cannot
      // lose steps or move the point beneath the user's fingers.
      setView((view) => {
        const from = view.autoFit ? fitted : view.scale
        const next = clampZoom(from * factor)
        if (next === from) return view
        const a = offsetAt(from, view.pan)
        const b = offsetAt(next, view.pan)
        return {
          scale: next,
          autoFit: false,
          pinchHeight: viewHeight,
          pan: {
            x: view.pan.x + x - (x - a.x) * (next / from) - b.x,
            y: view.pan.y + y - (y - a.y) * (next / from) - b.y,
          },
        }
      })
    })
  }, [fitted, offsetAt, viewHeight])
  const world = (x: number, y: number): Position => {
    const r = box.current!.getBoundingClientRect()
    return { x: (x - r.left - offset.x) / zoom, y: (y - r.top - offset.y) / zoom }
  }
  /** 把画布世界坐标换算为视口坐标并 clamp，供视口级弹层（createPortal 到 body）使用。 */
  const popupPos = (wx: number, wy: number, dx = 0, dy = 0): Position => {
    const r = box.current?.getBoundingClientRect()
    const vw = window.innerWidth
    const vh = window.innerHeight
    const margin = 12
    const maxW = 420
    const maxH = 240
    const raw = r
      ? { x: r.left + offset.x + wx * zoom + dx, y: r.top + offset.y + wy * zoom + dy }
      : { x: (vw - maxW) / 2, y: (vh - maxH) / 2 }
    const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(v, hi))
    return {
      x: clamp(raw.x, margin, Math.max(margin, vw - maxW - margin)),
      y: clamp(raw.y, margin, Math.max(margin, vh - maxH - margin)),
    }
  }
  function changeZoom(next: number) {
    setView((view) => ({ ...view, scale: clampZoom(next), autoFit: false }))
  }
  function fit() {
    setView({ scale: 1, autoFit: true, pan: { x: 0, y: 0 } })
  }

  const hidden = new Set<string>()
  {
    const children = new Map<string, string[]>()
    for (const p of items) children.set(p.id, [])
    for (const link of props.links) {
      if (link.kind !== 'hierarchy' && link.kind !== 'derive') continue
      const a = bySeg.get(link.a),
        b = bySeg.get(link.b)
      if (!a || !b) continue
      children.get(a.id)!.push(b.id)
    }
    const stack = items.filter((p) => p.collapsed).map((p) => p.id)
    while (stack.length) {
      const id = stack.pop()!
      for (const kid of children.get(id) ?? []) {
        if (hidden.has(kid)) continue
        hidden.add(kid)
        stack.push(kid)
      }
    }
    for (const frame of doc.frames ?? []) {
      if (!frame.collapsed) continue
      for (const id of frame.memberIds) hidden.add(id)
    }
  }
  const descendantCount = (placementId: string) => {
    const seg = items.find((p) => p.id === placementId)?.segmentId
    if (!seg) return 0
    const { downstream } = computeLineage(seg, props.links)
    const segSet = new Set(items.map((p) => p.segmentId))
    return downstream.filter((s) => segSet.has(s)).length
  }
  const visibleItems = items.filter((p) => !hidden.has(p.id))
  // 拼接块内的卡片序号与最下方卡片：用于「仅整块底部出端口」与「下方卡脱离磁吸」入口。
  const groupStackIndex = new Map<string, number>()
  const groupBottomId = new Map<string, string>()
  {
    const byGroup = new Map<string, Placement[]>()
    for (const p of visibleItems) {
      if (!p.groupId) continue
      const list = byGroup.get(p.groupId) ?? []
      list.push(p)
      byGroup.set(p.groupId, list)
    }
    for (const [gid, members] of byGroup) {
      const sorted = members
        .slice()
        .sort((a, b) => basePos(a).y - basePos(b).y || basePos(a).x - basePos(b).x)
      sorted.forEach((m, i) => groupStackIndex.set(m.id, i))
      groupBottomId.set(gid, sorted[sorted.length - 1].id)
    }
  }
  const allFrames = doc.frames ?? []
  const frames = allFrames
    .filter((frame) => !frame.collapsed)
    .map((frame) => ({
      ...frame,
      memberIds: frame.memberIds.filter((id) => visibleItems.some((p) => p.id === id)),
    }))
    .filter((frame) => frame.memberIds.length > 0)
  const collapsedSummaries = allFrames
    .filter((frame) => frame.collapsed)
    .map((frame) => {
      const members = doc.items.filter((p) => frame.memberIds.includes(p.id))
      const anchor = members.length
        ? { x: Math.min(...members.map((p) => basePos(p).x)), y: Math.min(...members.map((p) => basePos(p).y)) }
        : { x: 35, y: 55 }
      return { frame, anchor, count: members.length }
    })
  const collapsedAnchors = new Map<string, Position>()
  for (const { frame, anchor } of collapsedSummaries) for (const id of frame.memberIds) collapsedAnchors.set(id, anchor)

  const routePositions = new Map(items.map((p) => [p.id, collapsedAnchors.get(p.id) ?? position(p)]))
  const routes = computeBusRoutes(doc, props.links, heights, routePositions, {
    isDragging: Boolean(drag || frameDrag),
  })
  const linkFor = (a: string, b: string) => props.links.find((l) => l.a === a && l.b === b)
  const openLinkEdit = (a: string, b: string, x: number, y: number, focusLabel: boolean) => {
    setLinkEdit({ a, b, x, y })
    setSelectedLink({ a, b })
    setLinkLabel(linkFor(a, b)?.label ?? '')
    if (focusLabel) setLinkFocus(true)
  }
  const closeLinkEdit = () => {
    setLinkEdit(undefined)
    setSelectedLink(undefined)
  }

  const focusLineage = hoveredId
    ? computeLineage(items.find((p) => p.id === hoveredId)?.segmentId ?? '', props.links)
    : undefined
  const focusSegments = focusLineage
    ? new Set([...(focusLineage.upstream ?? []), ...(focusLineage.downstream ?? []), ...(focusLineage.parallel ?? [])])
    : undefined

  function start(e: ReactPointerEvent, p?: Placement) {
    setPendingParallel(undefined)
    if ((e.button !== 0 && e.button !== 1)) return
    const t = e.target as HTMLElement
    if (t.closest('button, input, a, .route-hit, .route-label, .link-pop, .frame-draft, .frame-head')) return
    if (p) setSelectedId(p.id)
    if (!p) closeLinkEdit()
    if ((tool === 'frame' || e.shiftKey) && e.button === 0 && !p) {
      const at = world(e.clientX, e.clientY)
      marqueeRef.current = { start: at }
      setMarquee({ x1: at.x, y1: at.y, x2: at.x, y2: at.y })
    } else if (tool === 'hand' || e.button === 1 || !p) {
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
        alt: e.altKey,
        side: 'left',
      }
    }
    box.current?.setPointerCapture(e.pointerId)
  }
  function startPort(e: ReactPointerEvent, p: Placement, from: DragSide) {
    e.stopPropagation()
    e.preventDefault()
    porting.current = { from, segmentId: p.segmentId, sourceId: p.id }
    const at = world(e.clientX, e.clientY)
    setPortDrag({ from, segmentId: p.segmentId, x: at.x, y: at.y })
    box.current?.setPointerCapture(e.pointerId)
  }
  function startFramePort(e: ReactPointerEvent, frame: { id: string }, from: DragSide) {
    e.stopPropagation()
    e.preventDefault()
    porting.current = { from, segmentId: '', sourceId: frame.id, frameId: frame.id }
    const at = world(e.clientX, e.clientY)
    setFramePortDrag({ frameId: frame.id, x: at.x, y: at.y })
    box.current?.setPointerCapture(e.pointerId)
  }
  function startFrameDrag(e: ReactPointerEvent, frame: { id: string; memberIds: string[] }) {
    if ((e.target as HTMLElement).closest('input, button, a')) return
    e.stopPropagation()
    const members = doc.items.filter((p) => frame.memberIds.includes(p.id))
    if (!members.length) return
    frameDragRef.current = {
      frameId: frame.id,
      start: { x: e.clientX, y: e.clientY },
      members: new Map(members.map((p) => [p.id, basePos(p)])),
    }
    setFrameDrag({ frameId: frame.id, dx: 0, dy: 0 })
    box.current?.setPointerCapture(e.pointerId)
  }
  function rowUnderPoint(clientX: number, clientY: number) {
    for (const el of document.elementsFromPoint(clientX, clientY)) {
      const row = (el as HTMLElement).closest?.('[data-row-drop-index]')
      if (row) {
        return {
          el: row as HTMLElement,
          segmentId: row.getAttribute('data-segment-id') ?? '',
          line: Number(row.getAttribute('data-row-drop-index')) || 0,
          text: row.getAttribute('data-row-text') ?? '',
        }
      }
    }
    return undefined
  }
  function clearRowHighlight() {
    if (rowHighlightRef.current) {
      rowHighlightRef.current.classList.remove('is-row-drop-target')
      rowHighlightRef.current.removeAttribute('data-hint')
      rowHighlightRef.current = undefined
    }
  }
  function pointerMove(e: ReactPointerEvent) {
    if (panning.current) {
      const p = panning.current
      const next = { x: p.pan.x + e.clientX - p.start.x, y: p.pan.y + e.clientY - p.start.y }
      setView((view) => ({ ...view, pan: next }))
      return
    }
    if (porting.current) {
      const at = world(e.clientX, e.clientY)
      if (porting.current.frameId) setFramePortDrag((prev) => (prev ? { ...prev, x: at.x, y: at.y } : prev))
      else setPortDrag((prev) => (prev ? { ...prev, x: at.x, y: at.y } : prev))
      return
    }
    if (marqueeRef.current) {
      const at = world(e.clientX, e.clientY)
      setMarquee({ x1: marqueeRef.current.start.x, y1: marqueeRef.current.start.y, x2: at.x, y2: at.y })
      return
    }
    if (frameDragRef.current) {
      const dx = (e.clientX - frameDragRef.current.start.x) / zoom
      const dy = (e.clientY - frameDragRef.current.start.y) / zoom
      setFrameDrag({ frameId: frameDragRef.current.frameId, dx, dy })
      return
    }
    const d = moving.current
    if (!d) return
    if (!d.moved && Math.hypot(e.clientX - d.start.x, e.clientY - d.start.y) < 5) return
    if (exploded) return
    const liveHeights = currentHeights()
    const dx = (e.clientX - d.start.x) / zoom,
      dy = (e.clientY - d.start.y) / zoom
      const group = items.find((i) => i.id === d.id)?.groupId
      const draggedX = d.base.x + dx,
        draggedY = d.base.y + dy
      let target: Placement | undefined
      let side: DragSide = 'left'
      if (magnet) {
        const snap = findMagnetTarget(items, stackedBasePositions, liveHeights, d.id, { x: draggedX, y: draggedY })
        if (snap && (!group || items.find((p) => p.id === snap.targetId)?.groupId !== group)) {
          target = items.find((p) => p.id === snap.targetId)
          side = snap.side
        }
      }
    const rowHit = rowUnderPoint(e.clientX, e.clientY)
    let rowTarget: Drag['rowTarget']
    if (rowHit) {
      const source = items.find((p) => p.id === d.id)
      const title = source ? placementTitle(ws.segments[source.segmentId], source) : ''
      if (rowHighlightRef.current !== rowHit.el) clearRowHighlight()
      rowHighlightRef.current = rowHit.el
      rowHit.el.setAttribute('data-hint', `松开以关联《${title}》`)
      rowHit.el.classList.add('is-row-drop-target')
      setGhost({ x: e.clientX, y: e.clientY, title })
      rowTarget = { segmentId: rowHit.segmentId, line: rowHit.line, text: rowHit.text }
    } else {
      clearRowHighlight()
      setGhost(undefined)
    }
    moving.current = { ...d, dx, dy, moved: true, alt: e.altKey, target: target?.id, side, rowTarget }
    setDrag({ ...moving.current })
  }
  function end(cancel = false) {
    const d = moving.current
    moving.current = undefined
    panning.current = undefined
    setDrag(undefined)
    setGhost(undefined)
    clearRowHighlight()
    if (!d || cancel) return
    const p = items.find((p) => p.id === d.id)
    if (!p) return
    if (!d.moved) {
      props.onInspect(p)
      return
    }
    if (d.rowTarget) {
      props.onRowDrop(p, d.rowTarget.segmentId, d.rowTarget.line, d.rowTarget.text)
      return
    }
    if (d.target) {
      const liveHeights = currentHeights()
      if (d.side === 'left' || d.side === 'right') {
        const x = Math.round(d.base.x + d.dx)
        const y = Math.round(d.base.y + d.dy)
        const target = items.find((item) => item.id === d.target)
        if (target) {
          const t = basePos(target)
          const sh = liveHeights[d.id] || 180
          const th = liveHeights[target.id] || 180
          const leftCard = Math.min(x, t.x)
          const rightCard = Math.max(x, t.x)
          const barX = (leftCard + WIDTH + rightCard) / 2
          const barY = (Math.max(y, t.y) + Math.min(y + sh, t.y + th)) / 2
          setPendingParallel({ sourceId: d.id, targetId: target.id, side: d.side, x: barX, y: barY, dx: d.dx, dy: d.dy, alt: d.alt })
        } else props.onMove(d.id, x, y, d.alt)
      } else {
        props.onRelate(d.id, d.target, d.side, liveHeights)
      }
    } else props.onMove(d.id, Math.round(d.base.x + d.dx), Math.round(d.base.y + d.dy), d.alt)
  }
  function handlePointerUp(e: ReactPointerEvent) {
    if (porting.current) {
      const port = porting.current
      porting.current = undefined
      const at = world(e.clientX, e.clientY)
      const target = items.find(
        (p) =>
          p.id !== port.sourceId &&
          at.x >= basePos(p).x - 8 &&
          at.x <= basePos(p).x + WIDTH + 8 &&
          at.y >= basePos(p).y - 8 &&
          at.y <= basePos(p).y + (heights[p.id] || 180) + 8,
      )
      if (target) {
        const base = basePos(target),
          h = heights[target.id] || 180
        const relX = at.x - base.x,
          relY = at.y - base.y
        const kind: LinkKind =
          relX < WIDTH * 0.25 || relX > WIDTH * 0.75 ? 'parallel' : relY < h * 0.5 ? 'derive' : 'hierarchy'
        if (port.frameId) {
          const members = doc.items.filter((p) => frameIdOf.get(p.id) === port.frameId)
          for (const member of members) if (member.segmentId !== target.segmentId) props.onLink(member.segmentId, target.segmentId, 'derive')
        } else {
          props.onLink(port.segmentId, target.segmentId, kind)
        }
      }
      setPortDrag(undefined)
      setFramePortDrag(undefined)
      return
    }
    if (frameDragRef.current) {
      const drag = frameDragRef.current
      frameDragRef.current = undefined
      const positions = new Map<string, Position>()
      for (const [id, base] of drag.members) {
        const current = frameDrag
        positions.set(id, {
          x: Math.round(base.x + (current ? current.dx : 0)),
          y: Math.round(base.y + (current ? current.dy : 0)),
        })
      }
      setFrameDrag(undefined)
      props.onApplyPositions(positions)
      return
    }
    if (marqueeRef.current) {
      marqueeRef.current = undefined
      finishMarquee()
      return
    }
    end()
  }
  function handlePointerCancel() {
    porting.current = undefined
    setPortDrag(undefined)
    setFramePortDrag(undefined)
    frameDragRef.current = undefined
    setFrameDrag(undefined)
    marqueeRef.current = undefined
    setMarquee(undefined)
    end(true)
  }
  function finishMarquee() {
    const rect = marquee
    setMarquee(undefined)
    if (!rect) return
    const x1 = Math.min(rect.x1, rect.x2),
      x2 = Math.max(rect.x1, rect.x2)
    const y1 = Math.min(rect.y1, rect.y2),
      y2 = Math.max(rect.y1, rect.y2)
    const memberIds = visibleItems
      .filter((p) => {
        const base = basePos(p)
        const h = heights[p.id] || 180
        return base.x + WIDTH >= x1 && base.x <= x2 && base.y + h >= y1 && base.y <= y2
      })
      .map((p) => p.id)
    if (memberIds.length >= 2) {
      setFrameTitle('宣纸组框')
      setFrameDraft({ memberIds, x: x1, y: y1 - 40 })
    }
  }
  function reorder(scope: 'cluster' | 'global') {
    const before = new Map(items.map((p) => [p.id, { x: p.x, y: p.y }]))
    layoutUndo.current.push(before)
    const cardHeights = currentHeights()
    if (scope === 'global') {
      const positions = computeLayeredLayout(doc, props.links, cardHeights, 'global', props.spacingScale ?? 1)
      props.onApplyPositions(positions)
      fit()
    } else {
      const seed = selectedId ?? hoveredId ?? items[0]?.id ?? ''
      const positions = computeLayeredLayout(doc, props.links, cardHeights, { kind: 'cluster', seedPlacementId: seed }, props.spacingScale ?? 1)
      props.onApplyPositions(positions)
    }
  }
  function undoLayout() {
    const before = layoutUndo.current.pop()
    if (before) props.onApplyPositions(before)
  }
  const undoRef = useRef(undoLayout)
  undoRef.current = undoLayout
  const removeSelectedRef = useRef<() => void>(() => {})
  removeSelectedRef.current = () => {
    if (selectedLink) {
      props.onRemoveLink(selectedLink.a, selectedLink.b)
      closeLinkEdit()
    }
  }
  useEffect(() => {
    if (!props.layoutRequest || props.layoutRequest === handledLayoutRequest.current) return
    handledLayoutRequest.current = props.layoutRequest
    reorder('global')
  }, [props.layoutRequest])
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const active = (e.target as HTMLElement)?.closest?.('input, textarea, select, [contenteditable=true]')
      if (active || document.querySelector('.modal-backdrop')) return
      if (e.key === 'Escape' && pendingParallel) {
        e.preventDefault()
        setPendingParallel(undefined)
        return
      }
      if ((e.ctrlKey || e.metaKey) && !e.shiftKey && e.key.toLowerCase() === 'z') {
        e.preventDefault()
        undoRef.current()
        return
      }
      if ((e.key === 'Delete' || e.key === 'Backspace') && selectedLink) {
        e.preventDefault()
        removeSelectedRef.current()
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [selectedLink, pendingParallel])
  const linkEditPos = linkEdit ? popupPos(linkEdit.x, linkEdit.y, -210, 8) : undefined
  const pendingParallelPos = pendingParallel ? popupPos(pendingParallel.x, pendingParallel.y, -210, -120) : undefined
  const frameDraftPos = frameDraft ? popupPos(frameDraft.x, frameDraft.y, 0, 0) : undefined
  return (
    <div
      className={
        'canvas ' +
        (tool === 'hand' ? 'pan-mode' : '') +
        (drag ? ' dragging-card' : '') +
        (exploded ? ' exploded' : '') +
        (semanticZoom ? ' semantic' : '')
      }
      ref={box}
      onPointerDown={(e) => start(e)}
      onPointerMove={pointerMove}
      onPointerUp={handlePointerUp}
      onPointerCancel={handlePointerCancel}
      onWheel={(e) => {
        if (e.ctrlKey || e.metaKey || e.defaultPrevented) return
        const { deltaX, deltaY } = e
        setView((view) => ({ ...view, pan: { x: view.pan.x - deltaX, y: view.pan.y - deltaY } }))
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
        {frames.map((frame) => {
          const members = visibleItems.filter((p) => frame.memberIds.includes(p.id))
          if (!members.length) return null
          const xs = members.map((p) => position(p).x),
            ys = members.map((p) => position(p).y)
          const left = Math.min(...xs) - 18,
            top = Math.min(...ys) - 36
          const right = Math.max(...xs.map((x, i) => x + WIDTH)) + 18
          const bottom = Math.max(...ys.map((y, i) => y + (heights[members[i].id] || 180))) + 18
          return (
            <div
              key={frame.id}
              className={'frame-box' + (frame.collapsed ? ' collapsed' : '')}
              style={{ left, top, width: right - left, height: bottom - top }}
            >
              <div className="frame-head" onPointerDown={(e) => startFrameDrag(e, frame)}>
                <SquareDashed size={13} />
                <input
                  value={frame.title}
                  onChange={(e) => props.onUpdateFrame(frame.id, { title: e.target.value })}
                />
                <span className="frame-count">{frame.memberIds.length}</span>
                <button
                  title={frame.collapsed ? '展开组框' : '折叠组框'}
                  onClick={() => props.onUpdateFrame(frame.id, { collapsed: !frame.collapsed })}
                >
                  {frame.collapsed ? <ChevronDown size={14} /> : <ChevronUp size={14} />}
                </button>
                <button title="解散组框" onClick={() => props.onRemoveFrame(frame.id)}>
                  <X size={14} />
                </button>
              </div>
              <span className="frame-port frame-port-bottom" onPointerDown={(e) => startFramePort(e, frame, 'bottom')} />
            </div>
          )
        })}
        {collapsedSummaries.map(({ frame, anchor, count }) => (
          <div
            key={frame.id}
            className="frame-summary card"
            style={{ left: anchor.x, top: anchor.y, width: WIDTH }}
          >
            <div className="frame-summary-head">
              <SquareDashed size={13} />
              <span className="frame-summary-title">{frame.title}</span>
              <span className="frame-summary-count">+{count}</span>
            </div>
            <div className="frame-summary-foot">
              <button onClick={() => props.onUpdateFrame(frame.id, { collapsed: false })}>
                <ChevronDown size={13} /> 展开组框
              </button>
              <button title="解散组框" onClick={() => props.onRemoveFrame(frame.id)}>
                <X size={13} />
              </button>
            </div>
          </div>
        ))}
        <svg className="connections" aria-hidden="true">
          {routes.map((route) => {
            const link = linkFor(route.a, route.b)
            const canEditRoute = route.linkCount === 1
            const dimmed = focusMode && focusSegments && !focusSegments.has(route.a) && !focusSegments.has(route.b)
            const focused = focusMode && focusSegments && (focusSegments.has(route.a) || focusSegments.has(route.b))
            const selected = selectedLink && selectedLink.a === route.a && selectedLink.b === route.b
            return (
              <g
                key={route.a + '→' + route.b}
                className={
                  'route-' + route.kind + (selected ? ' route-selected' : '') + (dimmed ? ' dimmed' : focused ? ' focused' : '')
                }
              >
                <path
                  d={route.path}
                  className="route-hit"
                  onPointerDown={(e) => e.stopPropagation()}
                  onClick={() => canEditRoute && openLinkEdit(route.a, route.b, route.labelX, route.labelY, false)}
                  onDoubleClick={() => canEditRoute && openLinkEdit(route.a, route.b, route.labelX, route.labelY, true)}
                />
                <path d={route.path} className="route-visible" />
                {route.endX !== undefined && (
                  <circle cx={route.endX} cy={route.endY} r="3.2" className="route-anchor" />
                )}
                {(link?.label || route.rowCount > 0 || route.linkCount > 1) &&
                  (() => {
                    const text = !canEditRoute
                      ? route.rowCount > 0
                        ? '合并 ' + route.linkCount + ' 条连线 · ' + route.rowCount + ' 处行关联'
                        : '合并 ' + route.linkCount + ' 条连线'
                      : link?.label
                        ? link.label
                        : '含 ' + route.rowCount + ' 处行关联'
                    const w = Math.max(48, text.length * 11 + 20)
                    return (
                      <g
                        className="route-label"
                        transform={'translate(' + route.labelX + ',' + route.labelY + ')'}
                        onPointerDown={(e) => e.stopPropagation()}
                        onClick={() => canEditRoute && openLinkEdit(route.a, route.b, route.labelX, route.labelY, false)}
                        onDoubleClick={() => canEditRoute && openLinkEdit(route.a, route.b, route.labelX, route.labelY, true)}
                      >
                        <rect x={-w / 2} y="-11" width={w} height="22" rx="7" />
                        <text textAnchor="middle" dy="3.5">
                          {text}
                        </text>
                      </g>
                    )
                  })()}
              </g>
            )
          })}
        </svg>
        {visibleItems.map((p) => {
          const s = ws.segments[p.segmentId]
          if (!s) return null
          const kind = types[s.kind],
            Icon = kind.icon,
            pt = position(p),
            external = !!p.reference || s.documentId !== doc.id
          const num = (props.order ? props.order.indexOf(p.id) : doc.items.findIndex((i) => i.id === p.id)) + 1
          const children = descendantCount(p.id)
          const dimmed = focusMode && focusSegments && !focusSegments.has(p.segmentId) && hoveredId !== p.id
          const focused = focusMode && focusSegments && (focusSegments.has(p.segmentId) || hoveredId === p.id)
          const isDragged = drag?.id === p.id && drag.target
          const isTarget = drag?.target === p.id
          const draggedEdge = isDragged ? edgeGlow[drag.side].dragged : undefined
          const targetEdge = isTarget ? edgeGlow[drag.side].target : undefined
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
              onMouseEnter={() => setHoveredId(p.id)}
              onMouseLeave={() => setHoveredId((cur) => (cur === p.id ? undefined : cur))}
              className={
                'card color-' +
                s.color +
                ' card-kind-' +
                s.kind +
                (!exploded && p.groupId ? ' joined' : '') +
                (drag?.id === p.id ? ' dragging' : '') +
                (isTarget ? ' target' : '') +
                (external ? ' reference' : '') +
                (draggedEdge ? ' edge-glow-' + draggedEdge : '') +
                (targetEdge ? ' edge-glow-' + targetEdge : '') +
                (dimmed ? ' dimmed' : focused ? ' focused' : '')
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
              {!exploded && (!p.groupId || groupBottomId.get(p.groupId) === p.id) && (
                <span className="card-port port-bottom" onPointerDown={(e) => startPort(e, p, 'bottom')} />
              )}
              {!exploded && p.groupId && (groupStackIndex.get(p.id) ?? 0) > 0 && (
                <button
                  className="card-detach-tab"
                  title="脱离磁吸拼接"
                  aria-label="脱离磁吸拼接"
                  onPointerDown={(e) => e.stopPropagation()}
                  onClick={(e) => {
                    e.stopPropagation()
                    props.onDetach(p.id)
                  }}
                >
                  <Unlink size={12} />
                  <span className="detach-text">脱离</span>
                </button>
              )}
              <div className="card-head">
                <span className="card-kind">
                  <Icon size={13} />
                  {external ? (s.documentId === doc.id ? '片段引用' : '跨文档引用') : kind.label}
                </span>
                <span className="card-seq">{String(Math.max(1, num)).padStart(2, '0')}</span>
                <button className="more-card" title="碎片详情" onClick={() => props.onInspect(p)}>
                  <MoreHorizontal size={17} />
                </button>
              </div>
              <h3>{placementTitle(s, p)}</h3>
              {!external && !props.titlesOnly && (
                <div className={'card-body kind-' + s.kind}>
                  <MarkdownContent text={preview(s)} formula={props.formula} segmentId={s.id} />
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
              {children > 0 && !exploded && (
                <button
                  className={'collapse-toggle' + (p.collapsed ? ' collapsed' : '')}
                  title={p.collapsed ? '展开子树' : '折叠子树'}
                  onClick={(e) => {
                    e.stopPropagation()
                    props.onToggleCollapse(p.id)
                  }}
                >
                  {p.collapsed ? (
                    <>
                      <ChevronDown size={13} /> +{children}
                    </>
                  ) : (
                    <ChevronUp size={13} />
                  )}
                </button>
              )}
              {isTarget && (
                <div className={'snap-indicator side-' + drag.side}>
                  <Magnet size={13} />
                  {sideLabel[drag.side]}
                </div>
              )}
            </article>
          )
        })}
        {portDrag &&
          (() => {
            const source = porting.current ? items.find((p) => p.id === porting.current!.sourceId) : undefined
            if (!source) return null
            const sp = position(source)
            const sx = sp.x + WIDTH / 2
            const sy = sp.y + (heights[source.id] || 180) / 2
            return (
              <svg className="connections ports" aria-hidden="true">
                <line x1={sx} y1={sy} x2={portDrag.x} y2={portDrag.y} className="port-line" />
              </svg>
            )
          })()}
        {framePortDrag &&
          (() => {
            const frame = doc.frames?.find((f) => f.id === framePortDrag.frameId)
            if (!frame) return null
            const members = doc.items.filter((p) => frame.memberIds.includes(p.id))
            const sx = members.length ? Math.min(...members.map((p) => position(p).x)) + WIDTH / 2 : framePortDrag.x
            const sy = members.length ? Math.min(...members.map((p) => position(p).y)) : framePortDrag.y
            return (
              <svg className="connections ports" aria-hidden="true">
                <line x1={sx} y1={sy} x2={framePortDrag.x} y2={framePortDrag.y} className="port-line" />
              </svg>
            )
          })()}
        {(portDrag || framePortDrag) && (
          <div
            className="port-hint"
            style={{
              left: (portDrag?.x ?? framePortDrag!.x) + 16,
              top: (portDrag?.y ?? framePortDrag!.y) + 16,
            }}
          >
            松手建立推演 / 纵深 / 平行连线
          </div>
        )}
        {linkEdit &&
          linkEditPos &&
          createPortal(
            <div
              className="link-pop"
              style={{ left: linkEditPos.x, top: linkEditPos.y }}
              onPointerDown={(e) => e.stopPropagation()}
              onClick={(e) => e.stopPropagation()}
            >
              <div className="pop-title">连线设置</div>
              <div className="pop-desc">选择关系类型，并可补充一句短注。</div>
              <div className="link-pop-kinds">
                {(
                  [
                    ['hierarchy', '纵深'],
                    ['derive', '推演'],
                    ['parallel', '平行'],
                  ] as const
                ).map(([value, label]) => (
                  <button
                    key={value}
                    className={linkFor(linkEdit.a, linkEdit.b)?.kind === value ? 'on' : ''}
                    onClick={(e) => {
                      e.stopPropagation()
                      props.onUpdateLink(linkEdit.a, linkEdit.b, { kind: value })
                    }}
                  >
                    {label}
                  </button>
                ))}
              </div>
              <input
                ref={linkLabelInputRef}
                className="link-pop-label"
                value={linkLabel}
                placeholder="短注（2–4 字）"
                onChange={(e) => setLinkLabel(e.target.value)}
                onBlur={() => props.onUpdateLink(linkEdit.a, linkEdit.b, { label: linkLabel.trim() || undefined })}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') (e.target as HTMLInputElement).blur()
                }}
              />
              <div className="link-pop-actions">
                <button
                  className="danger"
                  onClick={(e) => {
                    e.stopPropagation()
                    props.onRemoveLink(linkEdit.a, linkEdit.b)
                    closeLinkEdit()
                  }}
                >
                  删除连线
                </button>
                <button
                  onClick={(e) => {
                    e.stopPropagation()
                    closeLinkEdit()
                  }}
                >
                  关闭
                </button>
              </div>
            </div>,
            document.body,
          )}
        {pendingParallel &&
          pendingParallelPos &&
          createPortal(
            <div
              className="pending-parallel"
              style={{ left: pendingParallelPos.x, top: pendingParallelPos.y }}
              onPointerDown={(e) => e.stopPropagation()}
              onClick={(e) => e.stopPropagation()}
            >
              <div className="pop-title">建立平行关系？</div>
              <div className="pop-desc">将这两张卡片左右并排，作为同一层级的平行参照。</div>
              <div className="pending-parallel-actions">
                <button
                  className="pending-parallel-confirm"
                  onPointerDown={(e) => e.stopPropagation()}
                  onClick={(e) => {
                    e.stopPropagation()
                    props.onRelate(pendingParallel.sourceId, pendingParallel.targetId, pendingParallel.side, currentHeights())
                    setPendingParallel(undefined)
                  }}
                >
                  建立平行关系
                </button>
                <button
                  className="pending-parallel-cancel"
                  onPointerDown={(e) => e.stopPropagation()}
                  onClick={(e) => {
                    e.stopPropagation()
                    setPendingParallel(undefined)
                  }}
                >
                  取消
                </button>
              </div>
            </div>,
            document.body,
          )}
        {frameDraft &&
          frameDraftPos &&
          createPortal(
            <div
              className="frame-draft"
              style={{ left: frameDraftPos.x, top: frameDraftPos.y }}
              onPointerDown={(e) => e.stopPropagation()}
              onClick={(e) => e.stopPropagation()}
            >
              <div className="pop-title">命名宣纸组框</div>
              <input
                autoFocus
                value={frameTitle}
                onChange={(e) => setFrameTitle(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    props.onCreateFrame(frameTitle.trim() || '宣纸组框', frameDraft.memberIds)
                    setFrameDraft(undefined)
                  }
                  if (e.key === 'Escape') setFrameDraft(undefined)
                }}
              />
              <div className="frame-draft-actions">
                <button
                  onClick={(e) => {
                    e.stopPropagation()
                    props.onCreateFrame(frameTitle.trim() || '宣纸组框', frameDraft.memberIds)
                    setFrameDraft(undefined)
                  }}
                >
                  打包为组框
                </button>
                <button
                  onClick={(e) => {
                    e.stopPropagation()
                    setFrameDraft(undefined)
                  }}
                >
                  取消
                </button>
              </div>
            </div>,
            document.body,
          )}
        {marquee && (
          <div
            className="marquee"
            style={{
              left: Math.min(marquee.x1, marquee.x2),
              top: Math.min(marquee.y1, marquee.y2),
              width: Math.abs(marquee.x2 - marquee.x1),
              height: Math.abs(marquee.y2 - marquee.y1),
            }}
          />
        )}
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
        <IconButton label="平移画布" className={tool === 'hand' ? 'tool-active' : ''} onClick={() => setTool('hand')}>
          <Hand />
        </IconButton>
        <IconButton label="框选成组" className={tool === 'frame' ? 'tool-active' : ''} onClick={() => setTool('frame')}>
          <Frame />
        </IconButton>
        <i />
        <IconButton label="在画布添加碎片" onClick={() => props.onNew()}>
          <Plus />
        </IconButton>
        <IconButton
          label={magnet ? '关闭磁吸' : '启用磁吸'}
          aria-pressed={magnet}
          className={magnet ? 'magnetic' : ''}
          onClick={() => {
            remember('magnet', !magnet)
            setMagnet(!magnet)
          }}
        >
          <Magnet />
        </IconButton>
        <IconButton
          label="脉络聚光"
          aria-pressed={focusMode}
          className={focusMode ? 'tool-active' : ''}
          onClick={() => setFocusMode(!focusMode)}
        >
          <Scan />
        </IconButton>
        <i />
        <IconButton label="理顺当前簇" onClick={() => reorder('cluster')}>
          <GitMerge />
        </IconButton>
        <IconButton label="全局理序" onClick={() => reorder('global')}>
          <Workflow />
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
            {visibleItems.map((p) => (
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
      {ghost &&
        createPortal(
          <div className="row-drop-ghost" style={{ left: ghost.x, top: ghost.y }}>
            <Link2 size={13} />
            {ghost.title}
          </div>,
          document.body,
        )}
    </div>
  )
}
