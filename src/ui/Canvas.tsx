import { readOption, remember } from '../services/preferences'
import { bindCanvasZoom } from '../utils/canvasZoom'
import {
  BookOpen,
  ChevronDown,
  ChevronUp,
  Frame,
  GitMerge,
  Hand,
  Inbox,
  Link2,
  Maximize,
  Minus,
  MoreHorizontal,
  MousePointer2,
  PanelLeft,
  PanelLeftOpen,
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
  computeBusRoutes,
  computeFrameRect,
  computeLayeredLayout,
  computeLineage,
  placementTitle,
  resolveDropFrameId,
  resolveNonOverlappingPositions,
  type FrameRect,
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
const frameColorLabels: Record<BubbleColor, string> = {
  mint: '青葱',
  sand: '秋沙',
  lavender: '熏衣',
  blue: '远山',
  rose: '胭脂',
  peach: '春桃',
}
function frameColorLabel(color: BubbleColor): string {
  return frameColorLabels[color]
}
type DragSide = CanvasSnapSide
export type CanvasMode = 'scatter' | 'knowledge'
type Props = {
  links: Workspace['links']
  order?: string[]
  ws: Workspace
  doc: NoteDocument
  items: Placement[]
  /** 当前文档 `knowledgeStaged === true` 的待选卡片（知识梳理模式左侧待选框）。 */
  stagedItems?: Placement[]
  exploded: boolean
  titlesOnly: boolean
  /** 碎片画布「散点整理 / 知识梳理」双子模式。 */
  canvasMode: CanvasMode
  onChangeCanvasMode: (mode: CanvasMode) => void
  onInspect: (p: Placement) => void
  onNew: (pos?: Position, draft?: Partial<SegmentDraft>) => void
  onMove: (id: string, x: number, y: number, altKey: boolean) => void
  /** 散点整理模式下的自由移位（只写 `scatterPos`，绝不影响知识梳理 `x, y`）。 */
  onScatterMove?: (positions: Map<string, Position>) => void
  /** 散点整理模式下批量落位（整框拖动 / 撤销）。 */
  onScatterApply?: (positions: Map<string, Position>) => void
  /** 散点整理模式下落入 / 拖出分类区。 */
  onScatterAssign?: (placementIds: string[], positions: Map<string, Position>, frameId: string | null) => void
  onRelate: (id: string, target: string, side: DragSide, heights: CardHeights) => void
  onReference: (id: string, pos: Position) => void
  onConceptReference: (id: string, pos: Position) => void
  onContext: (p: Placement) => void
  onLink: (a: string, b: string, kind: LinkKind, label?: string) => void
  onUpdateLink: (a: string, b: string, patch: Partial<Pick<Link, 'kind' | 'label'>>) => void
  onRemoveLink: (a: string, b: string) => void
  onCreateFrame: (title: string, memberIds: string[], options?: { color?: BubbleColor; anchor?: Position }) => void
  onUpdateFrame: (frameId: string, patch: Partial<CanvasFrame>) => void
  onRemoveFrame: (frameId: string) => void
  onAssignFrame?: (placementIds: string[], positions: Map<string, Position>, frameId: string | null) => void
  onToggleCollapse: (placementId: string) => void
  onApplyPositions: (positions: Map<string, Position>) => void
  onDetach: (placementId: string) => void
  /** 左侧待选框：单卡收回 / 全部收回 / 全部放上画布 / 从待选框拖到画布。 */
  onStagePlacements?: (placementIds: string[]) => void
  onStageAll?: () => void
  onReleaseAll?: () => void
  onDropStaged?: (placementId: string, pos: Position) => void
  /** 分类区成员 / 位置变动的 App 级撤销栈（当画布自身布局撤销栈为空时调用）。 */
  onUndoFrame?: () => boolean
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
/** 悬停四方拖线端口的中文提示（松开时建立的关系）。 */
const portHints: Record<DragSide, string> = {
  top: '松开：双卡合并',
  bottom: '松开：建立推导',
  left: '松开：建立纵深关联',
  right: '松开：建立纵深关联',
}
const clampZoom = (scale: number) => Math.max(0.25, Math.min(2.4, scale))
type CanvasView = { scale: number; autoFit: boolean; pan: Position; pinchHeight?: number }

export function Canvas(props: Props) {
  const { ws, doc, items, exploded, stagedItems = [] } = props
  const box = useRef<HTMLDivElement>(null)
  const [size, setSize] = useState({ w: 1000, h: 650 })
  const [{ scale, autoFit, pan, pinchHeight }, setView] = useState<CanvasView>({
    scale: 1, autoFit: true, pan: { x: 0, y: 0 },
  })
  const [tool, setTool] = useState<'pointer' | 'hand' | 'frame'>('pointer')
  const [drag, setDrag] = useState<Drag>()
  const [trayOpen, setTrayOpen] = useState(() => readOption('knowledgeTray', true))
  const [draggingFrame, setDraggingFrame] = useState(false)
  const [portDrag, setPortDrag] = useState<{ from: DragSide; segmentId: string; x: number; y: number }>()
  const [marquee, setMarquee] = useState<{ x1: number; y1: number; x2: number; y2: number }>()
  const [frameDraft, setFrameDraft] = useState<{ memberIds: string[]; x: number; y: number }>()
  const [frameTitle, setFrameTitle] = useState('宣纸组框')
  const [frameColor, setFrameColor] = useState<BubbleColor>('blue')
  const [dropFrameId, setDropFrameId] = useState<string | null>(null)
  const [linkEdit, setLinkEdit] = useState<{ a: string; b: string; x: number; y: number }>()
  const [selectedLink, setSelectedLink] = useState<{ a: string; b: string }>()
  const [linkLabel, setLinkLabel] = useState('')
  const [linkFocus, setLinkFocus] = useState(false)
  const linkLabelInputRef = useRef<HTMLInputElement>(null)
  const [focusMode, setFocusMode] = useState(false)
  const [hoveredId, setHoveredId] = useState<string>()
  const [selectedId, setSelectedId] = useState<string>()
  const [ghost, setGhost] = useState<{ x: number; y: number; title: string }>()
  const [semanticZoom, setSemanticZoom] = useState(false)
  const [framePortDrag, setFramePortDrag] = useState<{ frameId: string; x: number; y: number }>()
  const moving = useRef<Drag | undefined>(undefined)
  const panning = useRef<{ start: Position; pan: Position } | undefined>(undefined)
  const porting = useRef<{ from: DragSide; segmentId: string; sourceId: string; frameId?: string } | undefined>(undefined)
  const marqueeRef = useRef<{ start: Position } | undefined>(undefined)
  const cards = useRef(new Map<string, HTMLElement>())
  const layoutUndo = useRef<Map<string, Position>[]>([])
  const frameDragRef = useRef<{
    frameId: string
    start: Position
    empty: boolean
    anchor?: Position
    members: Map<string, Position>
  } | undefined>(undefined)
  const rowHighlightRef = useRef<HTMLElement | undefined>(undefined)
  const handledLayoutRequest = useRef(props.layoutRequest ?? 0)
  const [heights, setHeights] = useState<Record<string, number>>({})
  const frameBoxEls = useRef(new Map<string, HTMLElement>())
  const frameDragOffset = useRef<{ dx: number; dy: number }>({ dx: 0, dy: 0 })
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
  }, [doc.id, exploded])
  useEffect(() => {
    if (linkEdit && linkFocus) {
      linkLabelInputRef.current?.focus()
      setLinkFocus(false)
    }
  }, [linkEdit, linkFocus])
  const effectiveMode: CanvasMode = exploded ? 'knowledge' : props.canvasMode
  const rawBasePos = (p: Placement): Position => {
    if (exploded) return p.capture ?? p.origin ?? p
    return effectiveMode === 'scatter' ? (p.scatterPos ?? { x: p.x, y: p.y }) : p
  }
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
    return next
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
    // 折叠分类区仅在散点整理模式隐藏其成员；知识梳理模式不渲染大框，成员始终可见。
    if (effectiveMode === 'scatter')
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
    .filter((frame) => frame.memberIds.length > 0 || Boolean(frame.anchor))
  // 分类区几何跟随整框拖动的提交态；拖动中由 DOM transform 直接跟手（GPU 合成），不在此处逐帧重算。
  const framePosition = (p: Placement): Position => basePos(p)
  const frameItems: Placement[] = visibleItems.map((p) => ({ ...p, ...framePosition(p) }))
  const frameRects = new Map<string, FrameRect>()
  for (const frame of frames)
    frameRects.set(
      frame.id,
      computeFrameRect(
        { ...frame, memberIds: frame.memberIds.filter((id) => visibleItems.some((p) => p.id === id)) },
        frameItems,
        heights,
        WIDTH,
      ),
    )
  const collapsedSummaries = allFrames
    .filter((frame) => frame.collapsed)
    .map((frame) => {
      const members = doc.items.filter((p) => frame.memberIds.includes(p.id))
      const anchor = members.length
        ? { x: Math.min(...members.map((p) => basePos(p).x)), y: Math.min(...members.map((p) => basePos(p).y)) }
        : (frame.anchor ?? { x: 35, y: 55 })
      return { frame, anchor, count: members.length }
    })
  const collapsedAnchors = new Map<string, Position>()
  for (const { frame, anchor } of collapsedSummaries) for (const id of frame.memberIds) collapsedAnchors.set(id, anchor)

  const routePositions = new Map(items.map((p) => [p.id, collapsedAnchors.get(p.id) ?? position(p)]))
  const routes = computeBusRoutes(doc, props.links, heights, routePositions, {
    isDragging: Boolean(drag || draggingFrame),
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
    if ((e.button !== 0 && e.button !== 1)) return
    const t = e.target as HTMLElement
    if (t.closest('button, input, a, .route-hit, .route-label, .link-pop, .frame-draft, .frame-head')) return
    if (p) setSelectedId(p.id)
    if (!p) closeLinkEdit()
    if ((tool === 'frame' || e.shiftKey) && effectiveMode === 'scatter' && e.button === 0 && !p) {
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
  /** 整框拖动：整个顶栏均可拖拽；用 GPU transform 直接跟手，拖动期间不触发 left/top 布局重排，也不逐像素重算连线。 */
  function startFrameDrag(e: ReactPointerEvent, frame: CanvasFrame) {
    if ((e.target as HTMLElement).closest('input, button, a, .frame-palette')) return
    e.stopPropagation()
    const members = doc.items.filter((p) => frame.memberIds.includes(p.id))
    frameDragRef.current = {
      frameId: frame.id,
      start: { x: e.clientX, y: e.clientY },
      empty: members.length === 0,
      anchor: frame.anchor,
      members: new Map(members.map((p) => [p.id, basePos(p)])),
    }
    frameDragOffset.current = { dx: 0, dy: 0 }
    frameBoxEls.current.get(frame.id)?.classList.add('is-dragging-frame')
    setDraggingFrame(true)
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
      const drag = frameDragRef.current
      const dx = (e.clientX - drag.start.x) / zoom
      const dy = (e.clientY - drag.start.y) / zoom
      frameDragOffset.current = { dx, dy }
      const el = frameBoxEls.current.get(drag.frameId)
      if (el) el.style.transform = 'translate3d(' + dx + 'px,' + dy + 'px,0)'
      for (const [id, base] of drag.members) {
        const cardEl = cards.current.get(id)
        if (cardEl) cardEl.style.transform = 'translate(' + (base.x + dx) + 'px,' + (base.y + dy) + 'px)'
      }
      return
    }
    const d = moving.current
    if (!d) return
    if (!d.moved && Math.hypot(e.clientX - d.start.x, e.clientY - d.start.y) < 5) return
    if (exploded) return
    const liveHeights = currentHeights()
    const dx = (e.clientX - d.start.x) / zoom
    const dy = (e.clientY - d.start.y) / zoom
    const draggedX = d.base.x + dx
    const draggedY = d.base.y + dy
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
    moving.current = { ...d, dx, dy, moved: true, alt: e.altKey, rowTarget }
    setDrag({ ...moving.current })
    // 分类区实时命中（散点模式下用于分堆）：未触发行关联时给出高亮，带回滞防抖。
    if (!rowTarget && frameRects.size) {
      const h = liveHeights[d.id] || 180
      const next = resolveDropFrameId(allFrames, frameIdOf.get(d.id) ?? null, { x: draggedX, y: draggedY, width: WIDTH, height: h }, Object.fromEntries(frameRects))
      setDropFrameId(next)
    } else setDropFrameId(null)
  }
  function end(cancel = false) {
    const d = moving.current
    moving.current = undefined
    panning.current = undefined
    setDrag(undefined)
    setGhost(undefined)
    setDropFrameId(null)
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
    const x = Math.round(d.base.x + d.dx)
    const y = Math.round(d.base.y + d.dy)
    const selected = items.find((item) => item.id === d.id)
    const movingIds = selected?.groupId
      ? items.filter((item) => item.groupId === selected.groupId).map((item) => item.id)
      : [d.id]
    const positions = new Map<string, Position>()
    for (const id of movingIds) {
      const current = previewPositions.get(id)
      if (current) positions.set(id, { x: Math.round(current.x), y: Math.round(current.y) })
    }
    // 分类区命中（仅散点模式下渲染分类区大框）：命中变化则归类，否则自由落位。
    const currentFrame = frameIdOf.get(d.id) ?? null
    if (frameRects.size) {
      const h = currentHeights()[d.id] || 180
      const hit = resolveDropFrameId(allFrames, currentFrame, { x, y, width: WIDTH, height: h }, Object.fromEntries(frameRects))
      if (hit !== currentFrame) {
        if (effectiveMode === 'scatter') props.onScatterAssign?.(movingIds, positions, hit)
        else props.onAssignFrame?.(movingIds, positions, hit)
        return
      }
    }
    if (effectiveMode === 'scatter') props.onScatterMove?.(positions)
    else props.onMove(d.id, x, y, d.alt)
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
        if (port.frameId) {
          // 分类区端口：把整框全部成员与目标建立推导连线。
          const members = doc.items.filter((p) => frameIdOf.get(p.id) === port.frameId)
          for (const member of members) if (member.segmentId !== target.segmentId) props.onLink(member.segmentId, target.segmentId, 'derive')
        } else if (port.from === 'top') {
          // 上端口：双卡上下合并（磁吸成文块），绝不建立平行关系。
          props.onRelate(port.sourceId, target.id, 'top', currentHeights())
        } else if (port.from === 'bottom') {
          props.onLink(port.segmentId, target.segmentId, 'derive')
        } else {
          props.onLink(port.segmentId, target.segmentId, 'hierarchy')
        }
      }
      setPortDrag(undefined)
      setFramePortDrag(undefined)
      return
    }
    if (frameDragRef.current) {
      const drag = frameDragRef.current
      frameDragRef.current = undefined
      const { dx, dy } = frameDragOffset.current
      frameDragOffset.current = { dx: 0, dy: 0 }
      setDraggingFrame(false)
      const el = frameBoxEls.current.get(drag.frameId)
      if (el) {
        el.classList.remove('is-dragging-frame')
        el.style.transform = ''
      }
      const positions = new Map<string, Position>()
      for (const [id, base] of drag.members) positions.set(id, { x: Math.round(base.x + dx), y: Math.round(base.y + dy) })
      if (drag.empty) {
        const rect = frameRects.get(drag.frameId)
        const anchor = drag.anchor ?? (rect ? { x: rect.left, y: rect.top } : undefined)
        if (anchor && (dx || dy))
          props.onUpdateFrame(drag.frameId, { anchor: { x: Math.round(anchor.x + dx), y: Math.round(anchor.y + dy) } })
      } else if (positions.size) {
        // 松手一次性提交所有成员坐标与分类区锚点（散点模式只写 scatterPos）。
        if (effectiveMode === 'scatter') props.onScatterApply?.(positions)
        else props.onApplyPositions(positions)
        if (drag.anchor && (dx || dy))
          props.onUpdateFrame(drag.frameId, { anchor: { x: Math.round(drag.anchor.x + dx), y: Math.round(drag.anchor.y + dy) } })
      }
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
    const fd = frameDragRef.current
    frameDragRef.current = undefined
    frameDragOffset.current = { dx: 0, dy: 0 }
    if (fd) {
      const el = frameBoxEls.current.get(fd.frameId)
      if (el) {
        el.classList.remove('is-dragging-frame')
        el.style.transform = ''
      }
      for (const id of fd.members.keys()) {
        const cardEl = cards.current.get(id)
        if (cardEl) cardEl.style.transform = ''
      }
    }
    setDraggingFrame(false)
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
      setFrameColor('blue')
      setFrameDraft({ memberIds, x: x1, y: y1 - 40 })
    }
  }
  /** 在视口中心落下空分类区草稿，确认后创建带 anchor 与 color 的空分类区。 */
  function newZoneDraft() {
    const center = world(size.w / 2, size.h / 2)
    setFrameTitle('分类区')
    setFrameColor('blue')
    setFrameDraft({ memberIds: [], x: center.x, y: center.y })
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
    if (before) {
      props.onApplyPositions(before)
      return
    }
    props.onUndoFrame?.()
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
  }, [selectedLink])
  const linkEditPos = linkEdit ? popupPos(linkEdit.x, linkEdit.y, -210, 8) : undefined
  const frameDraftPos = frameDraft ? popupPos(frameDraft.x, frameDraft.y, 0, 0) : undefined
  return (
    <div
      className={
        'canvas canvas-mode-' +
        effectiveMode +
        ' ' +
        (tool === 'hand' ? 'pan-mode' : '') +
        (drag ? ' dragging-card' : '') +
        (draggingFrame ? ' dragging-frame' : '') +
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
          concept = e.dataTransfer.getData('application/x-folio-concept'),
          staged = e.dataTransfer.getData('application/x-folio-staged')
        if (staged && props.onDropStaged) {
          props.onDropStaged(staged, pos)
        } else if (clip) {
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
      {!exploded && (
        <div className="canvas-mode-switch float-control" onPointerDown={(e) => e.stopPropagation()}>
          <button
            type="button"
            className={effectiveMode === 'knowledge' ? 'on' : ''}
            onClick={() => props.onChangeCanvasMode('knowledge')}
          >
            知识梳理
          </button>
          <button
            type="button"
            className={effectiveMode === 'scatter' ? 'on' : ''}
            onClick={() => props.onChangeCanvasMode('scatter')}
          >
            散点整理
          </button>
        </div>
      )}
      {effectiveMode === 'knowledge' && (
        <aside className={'knowledge-tray' + (trayOpen ? '' : ' collapsed')} onPointerDown={(e) => e.stopPropagation()}>
          <div className="knowledge-tray-head">
            <button
              type="button"
              className="tray-toggle"
              title={trayOpen ? '折叠待选框' : '展开待选框'}
              aria-label={trayOpen ? '折叠待选框' : '展开待选框'}
              onClick={() => {
                const nextOpen = !trayOpen
                remember('knowledgeTray', nextOpen)
                setTrayOpen(nextOpen)
              }}
            >
              {trayOpen ? <PanelLeft size={14} /> : <PanelLeftOpen size={14} />}
            </button>
            {trayOpen && <span className="tray-title">待选框</span>}
            {trayOpen && <span className="tray-count">{stagedItems.length}</span>}
          </div>
          {trayOpen && (
            <>
              {!exploded && (props.onStageAll || props.onReleaseAll) && (
                <div className="tray-actions">
                  <button type="button" className="tray-btn" onClick={() => props.onStageAll?.()}>
                    全部收回待选框
                  </button>
                  <button type="button" className="tray-btn primary" onClick={() => props.onReleaseAll?.()}>
                    全部放上画布
                  </button>
                </div>
              )}
              <div className="tray-list">
                {stagedItems.length === 0 ? (
                  <div className="tray-empty">暂无待选卡片</div>
                ) : (
                  stagedItems.map((p) => {
                    const s = ws.segments[p.segmentId]
                    if (!s) return null
                    const frameId = frameIdOf.get(p.id)
                    const frameInfo = frameId ? allFrames.find((f) => f.id === frameId) : undefined
                    return (
                      <div
                        key={p.id}
                        className="tray-card"
                        draggable={!exploded && Boolean(props.onDropStaged)}
                        title={s.title}
                        onDragStart={(e) => {
                          if (exploded || !props.onDropStaged) return
                          e.dataTransfer.setData('application/x-folio-staged', p.id)
                          e.dataTransfer.effectAllowed = 'move'
                        }}
                      >
                        <span className={'tray-dot dot-' + (frameInfo?.color ?? s.color)} />
                        <div className="tray-card-text">
                          <div className="tray-card-title">{placementTitle(s, p)}</div>
                          <div className="tray-card-summary">{preview(s)}</div>
                        </div>
                        {frameInfo && <span className="tray-frame-tag">{frameInfo.title}</span>}
                      </div>
                    )
                  })
                )}
              </div>
            </>
          )}
        </aside>
      )}
      <div
        className="canvas-world"
        style={{ transform: 'translate(' + offset.x + 'px,' + offset.y + 'px) scale(' + zoom + ')' }}
      >
        {effectiveMode === 'scatter' && frames.map((frame) => {
          const base = frameRects.get(frame.id)
          if (!base) return null
          const members = visibleItems.filter((p) => frame.memberIds.includes(p.id))
          const empty = members.length === 0
          const isTarget = dropFrameId === frame.id
          return (
            <div
              key={frame.id}
              ref={(el) => {
                if (el) frameBoxEls.current.set(frame.id, el)
                else frameBoxEls.current.delete(frame.id)
              }}
              className={
                'frame-box' +
                (frame.collapsed ? ' collapsed' : '') +
                ' frame-color-' + (frame.color ?? 'blue') +
                (isTarget ? ' is-ink-target' : '') +
                (empty ? ' is-empty' : '')
              }
              style={{ left: base.left, top: base.top, width: base.width, height: base.height }}
            >
              <div className="frame-head" onPointerDown={(e) => startFrameDrag(e, frame)}>
                <SquareDashed size={13} />
                <input
                  value={frame.title}
                  onChange={(e) => props.onUpdateFrame(frame.id, { title: e.target.value })}
                />
                <div className="frame-palette" role="group" aria-label="分类区配色">
                  {(Object.keys(palette) as BubbleColor[]).map((c) => (
                    <button
                      key={c}
                      type="button"
                      className={'frame-dot dot-' + c + (frame.color === c ? ' on' : '')}
                      title={'配色 · ' + frameColorLabel(c)}
                      aria-label={'配色 · ' + frameColorLabel(c)}
                      onPointerDown={(e) => e.stopPropagation()}
                      onClick={(e) => {
                        e.stopPropagation()
                        props.onUpdateFrame(frame.id, { color: c })
                      }}
                    />
                  ))}
                </div>
                <span className="frame-count">{members.length}</span>
                <button
                  title={frame.collapsed ? '展开分类区' : '折叠分类区'}
                  onPointerDown={(e) => e.stopPropagation()}
                  onClick={() => props.onUpdateFrame(frame.id, { collapsed: !frame.collapsed })}
                >
                  {frame.collapsed ? <ChevronDown size={14} /> : <ChevronUp size={14} />}
                </button>
                <button
                  title="解散分类区"
                  onPointerDown={(e) => e.stopPropagation()}
                  onClick={() => props.onRemoveFrame(frame.id)}
                >
                  <X size={14} />
                </button>
              </div>
              {empty && <div className="frame-empty-hint">拖拽碎片到此处归类</div>}
              <span className="frame-port frame-port-bottom" onPointerDown={(e) => startFramePort(e, frame, 'bottom')} />
            </div>
          )
        })}
        {effectiveMode === 'scatter' && collapsedSummaries.map(({ frame, anchor, count }) => (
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
        {effectiveMode === 'knowledge' && (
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
        )}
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
          const frameId = frameIdOf.get(p.id)
          const frameInfo = frameId ? allFrames.find((f) => f.id === frameId) : undefined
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
                (external ? ' reference' : '') +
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
              {effectiveMode === 'knowledge' && frameInfo && (
                <span className={'card-frame-label frame-label-' + (frameInfo.color ?? 'blue')}>{frameInfo.title}</span>
              )}
              {effectiveMode === 'knowledge' && !exploded && (
                <>
                  <span className="card-port port-top" title="向上拖：双卡合并" onPointerDown={(e) => startPort(e, p, 'top')} />
                  <span className="card-port port-bottom" title="向下拖：建立推导" onPointerDown={(e) => startPort(e, p, 'bottom')} />
                  <span className="card-port port-left" title="向左拖：建立纵深关联" onPointerDown={(e) => startPort(e, p, 'left')} />
                  <span className="card-port port-right" title="向右拖：建立纵深关联" onPointerDown={(e) => startPort(e, p, 'right')} />
                </>
              )}
              {effectiveMode === 'knowledge' && !exploded && props.onStagePlacements && (
                <button
                  className="card-stage-tab"
                  title="收回待选框"
                  aria-label="收回待选框"
                  onPointerDown={(e) => e.stopPropagation()}
                  onClick={(e) => {
                    e.stopPropagation()
                    props.onStagePlacements?.([p.id])
                  }}
                >
                  <Inbox size={12} />
                </button>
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
            {portDrag ? portHints[portDrag.from] : '松开：建立推导连线'}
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
        {frameDraft &&
          frameDraftPos &&
          createPortal(
            <div
              className="frame-draft"
              style={{ left: frameDraftPos.x, top: frameDraftPos.y }}
              onPointerDown={(e) => e.stopPropagation()}
              onClick={(e) => e.stopPropagation()}
            >
              <div className="pop-title">{frameDraft.memberIds.length ? '命名宣纸组框' : '新建分类区'}</div>
              <input
                autoFocus
                value={frameTitle}
                onChange={(e) => setFrameTitle(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    const title = frameTitle.trim() || (frameDraft.memberIds.length ? '宣纸组框' : '分类区')
                    props.onCreateFrame(
                      title,
                      frameDraft.memberIds,
                      frameDraft.memberIds.length ? { color: frameColor } : { color: frameColor, anchor: { x: frameDraft.x, y: frameDraft.y } },
                    )
                    setFrameDraft(undefined)
                  }
                  if (e.key === 'Escape') setFrameDraft(undefined)
                }}
              />
              <div className="frame-color-row" role="group" aria-label="水墨配色">
                {(Object.keys(palette) as BubbleColor[]).map((c) => (
                  <button
                    type="button"
                    key={c}
                    className={'frame-dot dot-' + c + (frameColor === c ? ' on' : '')}
                    title={'水墨 · ' + frameColorLabel(c)}
                    aria-label={'水墨 · ' + frameColorLabel(c)}
                    onClick={() => setFrameColor(c)}
                  />
                ))}
              </div>
              <div className="frame-draft-actions">
                <button
                  onClick={(e) => {
                    e.stopPropagation()
                    const title = frameTitle.trim() || (frameDraft.memberIds.length ? '宣纸组框' : '分类区')
                    props.onCreateFrame(
                      title,
                      frameDraft.memberIds,
                      frameDraft.memberIds.length ? { color: frameColor } : { color: frameColor, anchor: { x: frameDraft.x, y: frameDraft.y } },
                    )
                    setFrameDraft(undefined)
                  }}
                >
                  {frameDraft.memberIds.length ? '打包为组框' : '创建分类区'}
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
        {effectiveMode === 'scatter' && (
          <IconButton label="框选成组" className={tool === 'frame' ? 'tool-active' : ''} onClick={() => setTool('frame')}>
            <Frame />
          </IconButton>
        )}
        {effectiveMode === 'scatter' && (
          <IconButton label="新建分类区" onClick={newZoneDraft}>
            <SquareDashed />
          </IconButton>
        )}
        <i />
        <IconButton label="在画布添加碎片" onClick={() => props.onNew()}>
          <Plus />
        </IconButton>
        <IconButton
          label="脉络聚光"
          aria-pressed={focusMode}
          className={focusMode ? 'tool-active' : ''}
          onClick={() => setFocusMode(!focusMode)}
        >
          <Scan />
        </IconButton>
        {effectiveMode === 'knowledge' && (
          <>
            <i />
            <IconButton label="理顺当前簇" onClick={() => reorder('cluster')}>
              <GitMerge />
            </IconButton>
            <IconButton label="全局理序" onClick={() => reorder('global')}>
              <Workflow />
            </IconButton>
          </>
        )}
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
