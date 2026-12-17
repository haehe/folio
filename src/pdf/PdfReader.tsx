import { useEffect, useLayoutEffect, useRef, useState, type DragEvent, type PointerEvent, type ReactNode } from 'react'
import {
  ArrowLeft,
  ArrowRight,
  BookOpen,
  Check,
  FilePlus2,
  FileText,
  GripVertical,
  Hand,
  Image as ImageIcon,
  Infinity as InfinityIcon,
  Maximize,
  Minus,
  PictureInPicture2,
  Plus,
  Scan,
  Scissors,
  Sparkles,
  Sigma,
  X,
} from 'lucide-react'
import { getDocument, GlobalWorkerOptions, TextLayer } from 'pdfjs-dist'
import type { PDFDocumentProxy, PDFDocumentLoadingTask, PDFPageProxy, RenderTask } from 'pdfjs-dist'
import workerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url'
import { clipSource, estimateFormulaCardHeight } from '../core'
import type { FormulaAttachmentSource, PdfStreamSession, SegmentDraft, Source } from '../core'
import { cropFormulaFromPdfPage, cropRegionFromPdfPage } from '../utils/pdfFormulaAutoFit'
import { archiveAsset, readLocalAsset } from '../editor/assets'
import { buildAiImagePayload, copyImageToClipboard } from '../services/aiChat'
import './pdf.css'

GlobalWorkerOptions.workerSrc = workerUrl
type Rect = NonNullable<Source['rect']>
type Point = [number, number]
export const PDF_CLIP_MIME = 'application/x-chenxi-pdf-clip'
/** 连续摘录一次事件的元数据：公式附件 + 防重叠高度估算。 */
export interface StreamClipMeta {
  stream?: boolean
  estimatedHeight?: number
  formulaAttachment?: { source: FormulaAttachmentSource; cropAsset: string }
}
export type PdfViewMode = 'paged' | 'continuous'
export interface PdfAiTextPayload {
  page: number
  source: Source
  selectedText: string
}
export interface PdfAiRegionPayload {
  page: number
  source: Source
  copied: boolean
  imageBytes?: Uint8Array
  imageDataUrl?: string
}
/** 独立 PDF 窗口与主窗口之间同步的状态。 */
export interface PdfPopoutState {
  source?: Source
  theme?: string
  viewMode?: PdfViewMode
  streamEnabled?: boolean
  cropMode?: 'formula' | 'chart'
  zoom?: number
  cropInsetEnabled?: boolean
}
interface Props {
  source?: Source
  onSourceChange?: (source: Source) => void
  onClip: (draft: SegmentDraft, meta?: StreamClipMeta) => void
  onStreamClip?: (draft: SegmentDraft, meta: StreamClipMeta) => void
  pdfStreamSession?: PdfStreamSession
  onStreamSessionChange?: (session: { enabled: boolean }) => void
  onClose: () => void
  isDetached?: boolean
  onPopout?: () => void
  onDock?: () => void
  viewMode?: PdfViewMode
  onViewModeChange?: (mode: PdfViewMode) => void
  cropInsetEnabled?: boolean
  zoom?: number
  onStateChange?: (patch: PdfPopoutState) => void
  aiChatOpen?: boolean
  aiChatBar?: ReactNode
  onToggleAiChat?: () => void
  onAskAiText?: (payload: PdfAiTextPayload) => void
  onAskAiRegion?: (payload: PdfAiRegionPayload) => void
}
const within = (v: number) => Math.max(0, Math.min(1, v))
const clampZoom = (v: number) => Math.max(0.5, Math.min(4, v))
function rectBetween(a: Point, b: Point): Rect {
  return [Math.min(a[0], b[0]), Math.min(a[1], b[1]), Math.abs(a[0] - b[0]), Math.abs(a[1] - b[1])]
}
function rectStyle(rect: Rect) {
  return { left: rect[0] * 100 + '%', top: rect[1] * 100 + '%', width: rect[2] * 100 + '%', height: rect[3] * 100 + '%' }
}
function textTitle(text: string): string {
  return text.trim().slice(0, 16) || '文字摘录'
}

/** 统一的 PDF 加载任务配置（离线 CMap / 标准字体，禁用 worker fetch）。 */
export function openPdfTask(bytes: Uint8Array) {
  const base = new URL('pdf-resources/', document.baseURI).href
  return getDocument({
    data: new Uint8Array(bytes),
    isEvalSupported: false,
    cMapUrl: base + 'cmaps/',
    cMapPacked: true,
    standardFontDataUrl: base + 'standard_fonts/',
    useWorkerFetch: false,
  })
}

interface PdfPageProps {
  pdf: PDFDocumentProxy
  pageNumber: number
  width: number
  zoom: number
  selected: Source
  crop: boolean
  pan: boolean
  mode: 'formula' | 'chart'
  cropInsetEnabled: boolean
  continuous: boolean
  markRect?: Rect
  pulseKey?: number
  onClip: (draft: SegmentDraft, meta?: StreamClipMeta) => void
  onCommit: (draft: SegmentDraft, meta?: StreamClipMeta) => void
  onStreamClip: (draft: SegmentDraft, meta: StreamClipMeta) => void
  onMark: (rect: Rect, pageNumber: number) => void
  onError: (msg: string) => void
  onPageSize?: (size: { width: number; height: number } | null) => void
  onRenderStateChange?: (pageNumber: number, rendered: boolean) => void
  askAiCrop?: boolean
  onAskAiText?: (payload: PdfAiTextPayload) => void
  onAskAiRegion?: (payload: PdfAiRegionPayload) => void
}

function PdfPage({
  pdf,
  pageNumber,
  width,
  zoom,
  selected,
  crop,
  pan,
  mode,
  cropInsetEnabled,
  continuous,
  markRect,
  pulseKey,
  onClip,
  onCommit,
  onStreamClip,
  onMark,
  onError,
  onPageSize,
  onRenderStateChange,
  askAiCrop,
  onAskAiText,
  onAskAiRegion,
}: PdfPageProps) {
  const stage = useRef<HTMLDivElement>(null)
  const surface = useRef<HTMLDivElement>(null)
  const anchor = useRef<Point | null>(null)
  const dragChart = useRef(false)
  const generation = useRef(0)
  const clipRef = useRef<SegmentDraft | undefined>(undefined)
  const [rendered, setRendered] = useState(false)
  const [attaching, setAttaching] = useState(false)
  const [size, setSize] = useState<{ width: number; height: number } | null>(null)
  const [askBubble, setAskBubble] = useState<{ draft: SegmentDraft; x: number; y: number } | null>(null)
  const lastPulseRef = useRef(0)
  const selectedRef = useRef(selected)
  selectedRef.current = selected
  const cropRef = useRef(crop)
  cropRef.current = crop
  const panRef = useRef(pan)
  panRef.current = pan
  const continuousRef = useRef(continuous)
  continuousRef.current = continuous
  const clipStateRef = useRef(onClip)
  clipStateRef.current = onClip
  const commitRef = useRef(onCommit)
  commitRef.current = onCommit
  const streamRef = useRef(onStreamClip)
  streamRef.current = onStreamClip
  const markRef = useRef(onMark)
  markRef.current = onMark
  const errorRef = useRef(onError)
  errorRef.current = onError
  const pageSizeRef = useRef(onPageSize)
  pageSizeRef.current = onPageSize
  const renderStateRef = useRef(onRenderStateChange)
  renderStateRef.current = onRenderStateChange

  useEffect(() => {
    generation.current++
    anchor.current = null
    setRendered(false)
    renderStateRef.current?.(pageNumber, false)
    if (!pdf || !surface.current) return
    let disposed = false
    let task: RenderTask | undefined
    let layer: TextLayer | undefined
    const container = surface.current
    container.replaceChildren()
    void (async () => {
      try {
        const raw = await pdf.getPage(pageNumber)
        if (disposed) return
        const natural = raw.getViewport({ scale: 1 })
        const pageWidth = Math.max(1, width * zoom)
        const view = raw.getViewport({ scale: pageWidth / natural.width })
        const density = Math.min(window.devicePixelRatio || 1, 2, 4096 / Math.max(view.width, view.height))
        const canvas = document.createElement('canvas')
        canvas.width = Math.max(1, Math.floor(view.width * density))
        canvas.height = Math.max(1, Math.floor(view.height * density))
        canvas.style.width = '100%'
        canvas.style.height = '100%'
        const context = canvas.getContext('2d')!
        const text = document.createElement('div')
        text.className = 'en-pdf-text'
        text.style.setProperty('--scale-factor', String(view.scale))
        setSize({ width: view.width, height: view.height })
        pageSizeRef.current?.({ width: view.width, height: view.height })
        container.replaceChildren(canvas, text)
        task = raw.render({ canvasContext: context, viewport: view, transform: [density, 0, 0, density, 0, 0] })
        layer = new TextLayer({ textContentSource: raw.streamTextContent(), container: text, viewport: view })
        await Promise.all([task.promise, layer.render()])
        if (!disposed) {
          setRendered(true)
          setSize({ width: view.width, height: view.height })
          pageSizeRef.current?.({ width: view.width, height: view.height })
          renderStateRef.current?.(pageNumber, true)
        }
      } catch (e) {
        if (!disposed) errorRef.current('第 ' + pageNumber + ' 页读取失败。' + (e instanceof Error ? e.message : ''))
      }
    })()
    return () => {
      disposed = true
      task?.cancel()
      layer?.cancel()
      container.replaceChildren()
      pageSizeRef.current?.(null)
      renderStateRef.current?.(pageNumber, false)
    }
  }, [pdf, pageNumber, zoom, width])

  useEffect(() => {
    function selectionChanged() {
      const sel = window.getSelection()
      const el = stage.current
      const currentSelected = selectedRef.current
      if (!el || !currentSelected || cropRef.current || panRef.current || !sel || !sel.rangeCount || sel.isCollapsed) {
        setAskBubble(null)
        return
      }
      const range = sel.getRangeAt(0)
      const value = sel.toString().trim()
      if (!value || !el.contains(range.commonAncestorContainer)) {
        setAskBubble(null)
        return
      }
      const box = el.getBoundingClientRect()
      const selectedBox = range.getBoundingClientRect()
      const rect = rectBetween(
        [within((selectedBox.left - box.left) / box.width), within((selectedBox.top - box.top) / box.height)],
        [within((selectedBox.right - box.left) / box.width), within((selectedBox.bottom - box.top) / box.height)],
      )
      const draft = { ...clipSource('pdf', { ...currentSelected, page: pageNumber, rect, locator: undefined }, { text: value }), title: textTitle(value) }
      clipRef.current = draft
      setAskBubble(
        onAskAiText
          ? {
              draft,
              x: Math.max(10, Math.min(box.width - 128, selectedBox.right - box.left - 104)),
              y: Math.max(10, Math.min(box.height - 38, selectedBox.bottom - box.top + 8)),
            }
          : null,
      )
      clipStateRef.current(draft)
    }
    document.addEventListener('selectionchange', selectionChanged)
    return () => document.removeEventListener('selectionchange', selectionChanged)
  }, [pageNumber])

  useEffect(() => {
    function commitSelectionAfterPointerUp() {
      if (cropRef.current || panRef.current) return
      window.setTimeout(() => {
        const current = clipRef.current
        const sel = window.getSelection()
        if (!current || current.kind === 'image' || !sel || sel.isCollapsed || !stage.current) return
        if (!stage.current.contains(sel.anchorNode) || !stage.current.contains(sel.focusNode)) return
        if (continuousRef.current) streamRef.current(current, {})
        else commitRef.current(current)
        clipRef.current = undefined
        sel.removeAllRanges()
      }, 0)
    }
    document.addEventListener('pointerup', commitSelectionAfterPointerUp)
    return () => document.removeEventListener('pointerup', commitSelectionAfterPointerUp)
  }, [])

  useEffect(() => {
    if (!askBubble) return
    const timer = window.setTimeout(() => setAskBubble(null), 5200)
    return () => window.clearTimeout(timer)
  }, [askBubble])

  function position(e: PointerEvent): Point {
    const box = e.currentTarget.getBoundingClientRect()
    return [within((e.clientX - box.left) / box.width), within((e.clientY - box.top) / box.height)]
  }
  function pdfHashOf(src: Source | undefined): string {
    return (src?.path ?? '').replace(/^assets\//, '').replace(/\.[^.]*$/, '')
  }
  async function finishCrop(e: PointerEvent<HTMLDivElement>) {
    if (!crop || !anchor.current || !selected || !rendered || !pdf) return
    const rect = rectBetween(anchor.current, position(e))
    anchor.current = null
    if (e.currentTarget.hasPointerCapture(e.pointerId)) e.currentTarget.releasePointerCapture(e.pointerId)
    if (rect[2] * (size?.width ?? 1) < 4 || rect[3] * (size?.height ?? 1) < 4) {
      markRef.current(rect, pageNumber)
      return
    }
    const version = generation.current
    const asChart = mode === 'chart' || dragChart.current
    dragChart.current = false
    markRef.current(rect, pageNumber)
    setAttaching(true)
    try {
      const pageProxy = await pdf.getPage(pageNumber)
      const fitOpts = cropInsetEnabled ? {} : { insetRatio: 0 }
      const result = askAiCrop
        ? await cropRegionFromPdfPage(pageProxy, rect, fitOpts)
        : asChart
          ? await cropRegionFromPdfPage(pageProxy, rect, fitOpts)
          : await cropFormulaFromPdfPage(pageProxy, rect, fitOpts)
      if (generation.current !== version) return
      if (askAiCrop) {
        const src: Source = { ...selected, page: pageNumber, rect: result.rect }
        const imagePayload = buildAiImagePayload({ imageBytes: new Uint8Array(await result.blob.arrayBuffer()) })
        const copied = await copyImageToClipboard(imagePayload)
        onAskAiRegion?.({ page: pageNumber, source: src, copied, ...imagePayload })
        markRef.current(result.rect, pageNumber)
        return
      }
      const imagePath = await archiveAsset(result.blob, asChart ? '第' + pageNumber + '页图表.png' : '第' + pageNumber + '页公式.png')
      if (generation.current !== version) return
      const src: Source = { ...selected, page: pageNumber, rect: result.rect, locator: { folioCrop: asChart ? 'chart' : 'formula' } }
      if (asChart) {
        const draft: SegmentDraft = { title: '图表 · P' + pageNumber, body: '![](' + imagePath + ')', kind: 'image', source: src }
        if (continuousRef.current) streamRef.current(draft, { estimatedHeight: estimateFormulaCardHeight(result.pixelSize) })
        else commitRef.current(draft)
      } else {
        const draft: SegmentDraft = { title: '公式 · P' + pageNumber, body: '![](' + imagePath + ')', kind: 'image', source: src }
        const formulaAttachment = { source: { pdfHash: pdfHashOf(selected), pdfPath: selected.path, page: pageNumber, rect: result.rect }, cropAsset: imagePath }
        if (continuousRef.current) streamRef.current(draft, { estimatedHeight: estimateFormulaCardHeight(result.pixelSize), formulaAttachment })
        else commitRef.current(draft, { estimatedHeight: estimateFormulaCardHeight(result.pixelSize), formulaAttachment })
      }
      markRef.current(result.rect, pageNumber)
    } catch (err) {
      errorRef.current(err instanceof Error ? err.message : '图像摘录失败')
    } finally {
      setAttaching(false)
    }
  }
  function drag(e: DragEvent) {
    const current = clipRef.current
    if (!current) return
    e.dataTransfer.setData(PDF_CLIP_MIME, JSON.stringify(current))
    e.dataTransfer.setData('text/plain', current.body ?? '')
    e.dataTransfer.effectAllowed = 'copy'
  }

  useEffect(() => {
    if (!pulseKey || !markRect || lastPulseRef.current === pulseKey) return
    lastPulseRef.current = pulseKey
    const el = stage.current?.querySelector('.en-pdf-mark') as HTMLElement | null
    if (!el) return
    el.classList.add('en-pdf-mark-pulse')
    const timer = setTimeout(() => el.classList.remove('en-pdf-mark-pulse'), 1600)
    return () => clearTimeout(timer)
  }, [pulseKey, markRect])

  return (
    <div
      ref={stage}
      className={
        'en-pdf-page' +
        (crop ? ' cropping' : '') +
        (pan ? ' panning' : '') +
        (dragChart.current ? ' chart-drag' : '')
      }
      style={size ? { width: size.width, height: size.height } : undefined}
      onDragStart={drag}
      onPointerDown={(e) => {
        if (!crop || pan || !rendered || attaching) return
        e.preventDefault()
        e.currentTarget.setPointerCapture(e.pointerId)
        anchor.current = position(e)
        dragChart.current = e.shiftKey
      }}
      onPointerMove={(e) => {
        if (crop && anchor.current) onMark(rectBetween(anchor.current, position(e)), pageNumber)
      }}
      onPointerCancel={() => {
        anchor.current = null
      }}
      onPointerUp={(e) => {
        void finishCrop(e)
      }}
    >
      <div className="en-pdf-surface" ref={surface} />
      {markRect && <div className="en-pdf-mark" style={rectStyle(markRect)} />}
      {askBubble && (
        <button
          type="button"
          className="en-pdf-ai-pill"
          style={{ left: askBubble.x, top: askBubble.y }}
          onPointerDown={(event) => event.stopPropagation()}
          onClick={() => {
            if (askBubble.draft.source?.type === 'pdf') {
              onAskAiText?.({
                page: pageNumber,
                source: askBubble.draft.source,
                selectedText: askBubble.draft.body ?? '',
              })
            }
            setAskBubble(null)
          }}
        >
          <Sparkles size={13} />
          问 AI
        </button>
      )}
    </div>
  )
}

interface PageSlotProps {
  initialAspect?: number
  scrollRoot?: HTMLElement | null
  pdf: PDFDocumentProxy
  pageNumber: number
  width: number
  zoom: number
  source: Source
  crop: boolean
  pan: boolean
  mode: 'formula' | 'chart'
  cropInsetEnabled: boolean
  continuous: boolean
  markRect?: Rect
  pulseKey?: number
  onClip: (draft: SegmentDraft, meta?: StreamClipMeta) => void
  onCommit: (draft: SegmentDraft, meta?: StreamClipMeta) => void
  onStreamClip: (draft: SegmentDraft, meta: StreamClipMeta) => void
  onMark: (rect: Rect, pageNumber: number) => void
  onError: (msg: string) => void
  onPageSize?: (size: { width: number; height: number } | null) => void
  registerSlot?: (pageNumber: number, el: HTMLDivElement | null) => void
  onRenderStateChange?: (pageNumber: number, rendered: boolean) => void
  askAiCrop?: boolean
  onAskAiText?: (payload: PdfAiTextPayload) => void
  onAskAiRegion?: (payload: PdfAiRegionPayload) => void
}

function PageSlot(props: PageSlotProps) {
  const slotRef = useRef<HTMLDivElement>(null)
  const [aspect, setAspect] = useState<number>(props.initialAspect || 1.414)
  const [visible, setVisible] = useState(false)
  const registerSlotRef = useRef(props.registerSlot)
  registerSlotRef.current = props.registerSlot
  useEffect(() => {
    let disposed = false
    void props.pdf
      .getPage(props.pageNumber)
      .then((p) => {
        if (disposed) return
        const v = p.getViewport({ scale: 1 })
        setAspect(v.height / Math.max(1, v.width))
      })
      .catch(() => {})
    return () => {
      disposed = true
    }
  }, [props.pdf, props.pageNumber])
  useEffect(() => {
    const el = slotRef.current
    if (!el) return
    const observer = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) setVisible(entry.isIntersecting)
      },
      { root: props.scrollRoot ?? null, rootMargin: '600px 0px' },
    )
    observer.observe(el)
    return () => observer.disconnect()
  }, [props.scrollRoot])
  useLayoutEffect(() => {
    registerSlotRef.current?.(props.pageNumber, slotRef.current)
    return () => registerSlotRef.current?.(props.pageNumber, null)
  }, [props.pageNumber])

  const pageWidth = Math.max(1, props.width * props.zoom)
  const pageHeight = Math.round(pageWidth * aspect)
  return (
    <div
      ref={slotRef}
      className="en-pdf-page-slot"
      data-page={props.pageNumber}
      style={{ width: pageWidth, height: pageHeight }}
    >
      {visible && (
        <PdfPage
          pdf={props.pdf}
          pageNumber={props.pageNumber}
          width={props.width}
          zoom={props.zoom}
          selected={props.source}
          crop={props.crop}
          pan={props.pan}
          mode={props.mode}
          cropInsetEnabled={props.cropInsetEnabled}
          continuous={props.continuous}
          markRect={props.markRect}
            pulseKey={props.pulseKey}
            onClip={props.onClip}
            onCommit={props.onCommit}
            onStreamClip={props.onStreamClip}
            onMark={props.onMark}
            onError={props.onError}
            onPageSize={props.onPageSize}
            onRenderStateChange={props.onRenderStateChange}
            askAiCrop={props.askAiCrop}
            onAskAiText={props.onAskAiText}
            onAskAiRegion={props.onAskAiRegion}
          />
        )}
      </div>
  )
}

export function PdfReader({
  source,
  onSourceChange,
  onClip,
  onStreamClip,
  pdfStreamSession,
  onStreamSessionChange,
  onClose,
  isDetached,
  onPopout,
  onDock,
  viewMode,
  onViewModeChange,
  cropInsetEnabled = true,
  zoom: zoomProp,
  onStateChange,
  aiChatOpen,
  aiChatBar,
  onToggleAiChat,
  onAskAiText,
  onAskAiRegion,
}: Props) {
  const [selected, setSelected] = useState<Source | undefined>(() => (source?.type === 'pdf' ? source : undefined))
  const [pdf, setPdf] = useState<PDFDocumentProxy>()
  const [page, setPage] = useState(source?.page ?? 1)
  const [pageInput, setPageInput] = useState(String(source?.page ?? 1))
  const [zoom, setZoom] = useState(() => clampZoom(zoomProp ?? 1))
  const [width, setWidth] = useState(410)
  const [viewModeState, setViewModeState] = useState<PdfViewMode>(() => viewMode ?? 'continuous')
  const activeViewMode = viewMode ?? viewModeState
  const [crop, setCrop] = useState(false)
  const [pan, setPan] = useState(false)
  const [mark, setMark] = useState<Rect | undefined>(source?.rect)
  const [clip, setClip] = useState<SegmentDraft>()
  const [pageSize, setPageSize] = useState<{ width: number; height: number } | null>(null)
  const [error, setError] = useState('')
  const [loading, setLoading] = useState(false)
  const [attaching, setAttaching] = useState(false)
  const [password, setPassword] = useState('')
  const [locked, setLocked] = useState(false)
  const passwordHandler = useRef<(value: string) => void>(null)
  const clipRef = useRef<SegmentDraft | undefined>(undefined)
  const viewport = useRef<HTMLDivElement>(null)
  const picker = useRef<HTMLInputElement>(null)
  const jumpRef = useRef(false)
  const programmaticScrollUntilRef = useRef(0)
  const markScrollAnchorRef = useRef<number | null>(null)
  const [jumpPulse, setJumpPulse] = useState(0)
  const slotRegistry = useRef(new Map<number, HTMLDivElement>())
  const pendingPage = useRef<number | undefined>(undefined)
  const renderedPagesRef = useRef(new Set<number>())
  const [renderedPagesVersion, setRenderedPagesVersion] = useState(0)
  const onSource = useRef(onSourceChange)
  onSource.current = onSourceChange
  const stateChangeRef = useRef(onStateChange)
  stateChangeRef.current = onStateChange
  const path = selected?.path
  const label = selected?.label || path?.split('/').pop()
  const continuous = Boolean(pdfStreamSession?.enabled)
  const [mode, setMode] = useState<'formula' | 'chart'>('formula')
  const [askAiCrop, setAskAiCrop] = useState(false)
  const panning = useRef<{ x: number; y: number; left: number; top: number } | null>(null)
  const [spaceHeld, setSpaceHeld] = useState(false)

  function registerSlot(pageNumber: number, el: HTMLDivElement | null) {
    if (el) slotRegistry.current.set(pageNumber, el)
    else slotRegistry.current.delete(pageNumber)
  }
  function registerRenderedPage(pageNumber: number, rendered: boolean) {
    const pages = renderedPagesRef.current
    const has = pages.has(pageNumber)
    if (rendered && !has) {
      pages.add(pageNumber)
      setRenderedPagesVersion((value) => value + 1)
    } else if (!rendered && has) {
      pages.delete(pageNumber)
      setRenderedPagesVersion((value) => value + 1)
    }
  }

  useEffect(() => {
    if (!viewMode) return
    setViewModeState(viewMode)
  }, [viewMode])

  useEffect(() => {
    if (source?.type === 'pdf') {
      setSelected(source)
      setPage(source.page ?? 1)
      setMark(source.rect)
      markScrollAnchorRef.current = viewport.current?.scrollTop ?? null
      jumpRef.current = Boolean(source.rect)
      setJumpPulse((v) => v + 1)
    }
  }, [source?.path, source?.page, source?.rect?.join(','), source?.type])

  useEffect(() => {
    setPageInput(String(page))
    if (selected && pdf && (!selected.rect || selected.page !== page))
      stateChangeRef.current?.({ source: { ...selected, page, rect: undefined, locator: undefined } })
  }, [page, pdf])

  useEffect(() => {
    clipRef.current = clip
  }, [clip])

  // 远页的画布只有进入视口后才会挂载。先定位占位页，纸张尺寸确定后再校准。
  useLayoutEffect(() => {
    pendingPage.current = pdf && activeViewMode === 'continuous' ? page : undefined
  }, [pdf, activeViewMode])
  useLayoutEffect(() => {
    const vp = viewport.current
    const target = pendingPage.current
    if (!target || !vp) return
    const slot = slotRegistry.current.get(target)
    if (!slot) return
    const top = vp.scrollTop + slot.getBoundingClientRect().top - vp.getBoundingClientRect().top
    if (target > 1 || jumpRef.current) programmaticScrollUntilRef.current = Date.now() + 700
    vp.scrollTop = Math.max(0, top - parseFloat(getComputedStyle(vp).paddingTop))
    if (renderedPagesRef.current.has(target)) pendingPage.current = undefined
  }, [pdf, activeViewMode, renderedPagesVersion])

  // 点击跳转回 PDF 来源 rect 时，等待真实 DOM 渲染完成后按高亮框精确居中滚动。
  useEffect(() => {
    if (!mark || !jumpRef.current || !viewport.current || !pdf) return
    if (!renderedPagesRef.current.has(page)) return
    const vp = viewport.current
    const slot = activeViewMode === 'continuous' ? slotRegistry.current.get(page) : null
    if (activeViewMode === 'continuous' && !slot) return
    const timer = requestAnimationFrame(() => {
      const container = slot ?? vp
      const markEl = container.querySelector('.en-pdf-mark') as HTMLElement | null
      if (!markEl) return
      const vpRect = vp.getBoundingClientRect()
      const mRect = markEl.getBoundingClientRect()
      const targetTop = Math.max(0, vp.scrollTop + (mRect.top - vpRect.top) - (vp.clientHeight - mRect.height) / 2)
      const targetLeft = Math.max(0, vp.scrollLeft + (mRect.left - vpRect.left) - (vp.clientWidth - mRect.width) / 2)
      jumpRef.current = false
      programmaticScrollUntilRef.current = Date.now() + 700
      vp.scrollTo({ top: targetTop, left: targetLeft, behavior: 'smooth' })
      window.setTimeout(() => {
        if (viewport.current === vp) markScrollAnchorRef.current = vp.scrollTop
      }, 720)
    })
    return () => cancelAnimationFrame(timer)
  }, [mark, page, pdf, activeViewMode, renderedPagesVersion])

  useEffect(() => {
    const el = viewport.current
    if (!el) return
    const observer = new ResizeObserver((entries) =>
      setWidth(Math.max(160, Math.floor(entries[0].contentRect.width - 26))),
    )
    observer.observe(el)
    return () => observer.disconnect()
  }, [path])

  useEffect(() => {
    setPdf(undefined)
    setError('')
    setLoading(!!path)
    setClip(undefined)
    setLocked(false)
    setPassword('')
    if (!path) return
    let disposed = false
    let task: PDFDocumentLoadingTask | undefined
    readLocalAsset(path).then((bytes) => {
      if (disposed) return
      task = openPdfTask(bytes)
      task.onPassword = (update: (value: string) => void) => {
        if (!disposed) {
          passwordHandler.current = update
          setLocked(true)
          setPassword('')
          setLoading(false)
        }
      }
      return task.promise
    }).then((doc) => {
      if (disposed || !doc) return
      setPassword('')
      setLocked(false)
      passwordHandler.current = null
      setPdf(doc)
      setLoading(false)
      setPage((p) => Math.max(1, Math.min(p, doc.numPages)))
    }).catch((e) => {
      if (!disposed) {
        setLoading(false)
        setError('无法打开 PDF。' + (e instanceof Error ? e.message : String(e)))
      }
    })
    return () => {
      disposed = true
      if (task) void task.destroy().catch(() => {})
      passwordHandler.current = null
    }
  }, [path])

  async function openFile(file?: File) {
    if (!file) return
    setError('')
    setAttaching(true)
    try {
      const path = await archiveAsset(file, file.name)
      const next = { type: 'pdf' as const, path, label: file.name, page: 1 }
      setSelected(next)
      setPage(1)
      setMark(undefined)
      markScrollAnchorRef.current = null
      setCrop(false)
      setAskAiCrop(false)
      setZoom(1)
      onSource.current?.(next)
    } catch (e) {
      setError(e instanceof Error ? e.message : '归档 PDF 失败')
    } finally {
      setAttaching(false)
    }
  }
  function navigate(n: number) {
    if (!pdf) return
    pendingPage.current = undefined
    const dest = Math.max(1, Math.min(pdf.numPages, Math.trunc(n) || 1))
    setPage(dest)
    setPageInput(String(dest))
    setMark(undefined)
    setAskAiCrop(false)
    markScrollAnchorRef.current = null
    setClip(undefined)
    if (selected) onSource.current?.({ ...selected, page: dest, rect: undefined, locator: undefined })
    if (activeViewMode === 'continuous') {
      const slot = slotRegistry.current.get(dest)
      slot?.scrollIntoView({ behavior: 'smooth', block: 'start' })
    } else {
      viewport.current?.scrollTo(0, 0)
    }
  }
  function toggleViewMode() {
    const next = activeViewMode === 'continuous' ? 'paged' : 'continuous'
    setViewModeState(next)
    onViewModeChange?.(next)
  }
  function changeZoom(next: number) {
    const z = clampZoom(next)
    setZoom(z)
    stateChangeRef.current?.({ zoom: z })
  }
  function changeMode(next: 'formula' | 'chart') {
    setMode(next)
    onStateChange?.({ cropMode: next })
  }

  // Ctrl + 滚轮缩放（非被动监听以阻止浏览器整页缩放，尽量维持视口焦距稳定）。
  useEffect(() => {
    const el = viewport.current
    if (!el) return
    const onWheel = (e: WheelEvent) => {
      if (!e.ctrlKey) return
      e.preventDefault()
      const factor = e.deltaY < 0 ? 1.1 : 1 / 1.1
      const next = clampZoom(zoom * factor)
      const rect = el.getBoundingClientRect()
      const fx = e.clientX - rect.left + el.scrollLeft
      const fy = e.clientY - rect.top + el.scrollTop
      const ratio = next / zoom
      setZoom(next)
      stateChangeRef.current?.({ zoom: next })
      requestAnimationFrame(() => {
        el.scrollLeft = fx * ratio - (e.clientX - rect.left)
        el.scrollTop = fy * ratio - (e.clientY - rect.top)
      })
    }
    el.addEventListener('wheel', onWheel, { passive: false })
    return () => el.removeEventListener('wheel', onWheel)
  }, [zoom])

  // 拖动视图 / 空格拖拽 / 中键拖拽平移。
  function startPan(e: PointerEvent) {
    const el = viewport.current
    if (!el || !(pan || spaceHeld || e.button === 1)) return
    e.preventDefault()
    el.setPointerCapture(e.pointerId)
    panning.current = { x: e.clientX, y: e.clientY, left: el.scrollLeft, top: el.scrollTop }
    el.classList.add('grabbing')
  }
  function movePan(e: PointerEvent) {
    const el = viewport.current
    const p = panning.current
    if (!el || !p) return
    el.scrollLeft = p.left - (e.clientX - p.x)
    el.scrollTop = p.top - (e.clientY - p.y)
  }
  function endPan(e: PointerEvent) {
    const el = viewport.current
    if (!el || !panning.current) return
    panning.current = null
    el.classList.remove('grabbing')
    if (el.hasPointerCapture(e.pointerId)) el.releasePointerCapture(e.pointerId)
  }

  useEffect(() => {
    const down = (e: KeyboardEvent) => {
      if (e.code === 'Space') {
        setSpaceHeld(true)
        if (!(e.target as HTMLElement)?.closest('input,textarea,select')) e.preventDefault()
      }
    }
    const up = (e: KeyboardEvent) => {
      if (e.code === 'Space') setSpaceHeld(false)
    }
    window.addEventListener('keydown', down)
    window.addEventListener('keyup', up)
    return () => {
      window.removeEventListener('keydown', down)
      window.removeEventListener('keyup', up)
    }
  }, [])

  // 连续浏览：滚动时更新当前页码。
  useEffect(() => {
    const el = viewport.current
    if (!el) return
    const onScroll = () => {
      if (Date.now() >= programmaticScrollUntilRef.current) {
        const anchor = markScrollAnchorRef.current
        if (anchor !== null && mark && Math.abs(el.scrollTop - anchor) > 24) {
          setMark(undefined)
          markScrollAnchorRef.current = null
          setClip(undefined)
        }
      }
      if (activeViewMode !== 'continuous' || !pdf) return
      let best = 0
      let bestDist = Infinity
      const rect = el.getBoundingClientRect()
      const centerY = rect.top + rect.height * 0.3
      slotRegistry.current.forEach((slot, pageNumber) => {
        const sr = slot.getBoundingClientRect()
        const dist = Math.abs(sr.top - centerY)
        if (dist < bestDist) {
          bestDist = dist
          best = pageNumber
        }
      })
      if (best > 0 && best !== page) setPage(best)
    }
    el.addEventListener('scroll', onScroll, { passive: true })
    return () => el.removeEventListener('scroll', onScroll)
  }, [activeViewMode, pdf, page, mark])

  function handleMark(rect: Rect, pageNumber: number) {
    if (activeViewMode === 'continuous' && pageNumber !== page) {
      setPage(pageNumber)
      setPageInput(String(pageNumber))
    }
    setMark(rect)
    markScrollAnchorRef.current = viewport.current?.scrollTop ?? null
  }
  function handleClipDraft(draft: SegmentDraft) {
    setClip(draft)
  }
  function handleAskAiRegion(payload: PdfAiRegionPayload) {
    setAskAiCrop(false)
    setCrop(false)
    setClip(undefined)
    onAskAiRegion?.(payload)
  }
  function handleStream(draft: SegmentDraft, meta: StreamClipMeta) {
    if (continuous && onStreamClip) onStreamClip(draft, meta)
    else setClip(draft)
  }
  function commitClip() {
    if (!clip) return
    if (continuous && onStreamClip) onStreamClip(clip, {})
    else onClip(clip)
    setClip(undefined)
  }
  const clipLabel = clip
    ? clip.kind === 'image'
      ? '摘录选中图像'
      : '摘录选中文字'
    : ''

  const pageSlots = pdf ? Array.from({ length: pdf.numPages }, (_, i) => i + 1) : []

  return (
    <aside className="en-reader" aria-label="PDF 阅读器">
      <header className="en-reader-head">
        <div className="en-reader-icon">
          <BookOpen size={19} />
        </div>
        <div>
          <span className="en-reader-kicker">PDF 阅读器</span>
          <strong title={label}>{label || '论文原文'}</strong>
        </div>
        {!isDetached && onPopout && (
          <button
            type="button"
            className="en-icon en-reader-popout"
            title="独立窗口"
            aria-label="弹出为独立窗口"
            onClick={() => {
              onStateChange?.({
                source: selected && { ...selected, page, rect: undefined, locator: undefined },
                viewMode: activeViewMode,
                streamEnabled: continuous,
                cropMode: mode,
                cropInsetEnabled,
                zoom,
              })
              onPopout()
            }}
          >
            <PictureInPicture2 size={17} />
          </button>
        )}
        {isDetached && onDock && (
          <button type="button" className="en-icon" title="合并回主软件" aria-label="合并回主软件" onClick={onDock}>
            <PictureInPicture2 size={18} />
          </button>
        )}
        {!isDetached && (
          <button type="button" className="en-icon" title="关闭分屏" aria-label="关闭分屏" onClick={onClose}>
            <X size={18} />
          </button>
        )}
      </header>
      <input
        hidden
        type="file"
        accept=".pdf,application/pdf"
        ref={picker}
        onChange={(e) => {
          void openFile(e.target.files?.[0])
          e.target.value = ''
        }}
      />
      {path && (
        <div className="en-reader-tools">
          <button className="en-icon" type="button" aria-label="打开其他 PDF" title="打开其他 PDF" disabled={attaching} onClick={() => picker.current?.click()}>
            <FilePlus2 size={16} />
          </button>
          <button
            className={'en-icon' + (continuous ? ' active' : '')}
            type="button"
            disabled={!pdf}
            aria-pressed={continuous}
            aria-label="连续摘录"
            title="连续摘录：摘录后立即磁吸到草稿柱"
            onClick={() => onStreamSessionChange?.({ enabled: !continuous })}
          >
            <InfinityIcon size={16} />
          </button>
          <button
            className={'en-icon' + (aiChatOpen ? ' active' : '')}
            type="button"
            aria-pressed={Boolean(aiChatOpen)}
            aria-label="问 AI"
            title="问 AI"
            onClick={() => onToggleAiChat?.()}
          >
            <Sparkles size={16} />
          </button>
          <div className="en-toolbar-spacer" />
          <button
            className={'en-icon' + (mode === 'formula' ? ' active' : '')}
            type="button"
            aria-pressed={mode === 'formula'}
            aria-label="公式摘录"
            title="公式（自动适应 + OCR）"
            onClick={() => changeMode('formula')}
          >
            <Sigma size={15} />
          </button>
          <button
            className={'en-icon' + (mode === 'chart' ? ' active' : '')}
            type="button"
            aria-pressed={mode === 'chart'}
            aria-label="图表摘录"
            title="图表（原样高清白底，按住 Shift 拖拽临时切换）"
            onClick={() => changeMode('chart')}
          >
            <ImageIcon size={15} />
          </button>
          <button
            className={'en-icon' + (askAiCrop ? ' active' : '')}
            type="button"
            disabled={!pdf}
            aria-pressed={askAiCrop}
            aria-label="框选问 AI"
            title="框选问 AI（复制高清公式图并聚焦 AI 侧栏）"
            onClick={() => {
              const next = !askAiCrop
              setAskAiCrop(next)
              setCrop(next)
              setPan(false)
              setClip(undefined)
              setMark(undefined)
              markScrollAnchorRef.current = null
              window.getSelection()?.removeAllRanges()
            }}
          >
            <Sparkles size={15} />
          </button>
          <button
            className={'en-icon' + (crop ? ' active' : '')}
            type="button"
            disabled={!pdf}
            aria-pressed={crop}
            aria-label="框选截图"
            title="框选截图"
            onClick={() => {
              setCrop(!crop)
              setAskAiCrop(false)
              setPan(false)
              setClip(undefined)
              setMark(undefined)
              markScrollAnchorRef.current = null
              window.getSelection()?.removeAllRanges()
            }}
          >
            <Scan size={17} />
          </button>
          <button
            className={'en-icon' + (pan ? ' active' : '')}
            type="button"
            disabled={!pdf}
            aria-pressed={pan}
            aria-label="拖动视图"
            title="拖动视图（与框选截图互斥；空格 + 左键或中键随时可拖）"
            onClick={() => {
              setPan(!pan)
              setCrop(false)
              setAskAiCrop(false)
            }}
          >
            <Hand size={16} />
          </button>
          <div className="en-toolbar-spacer" />
          <button
            className={'en-icon' + (activeViewMode === 'continuous' ? ' active' : '')}
            type="button"
            aria-pressed={activeViewMode === 'continuous'}
            aria-label="连续浏览"
            title="分页浏览 / 连续浏览切换"
            onClick={toggleViewMode}
          >
            <FileText size={15} />
          </button>
          <div className="en-toolbar-spacer" />
          <button className="en-icon" type="button" title="适宽" aria-label="适宽还原" onClick={() => changeZoom(1)}>
            <Maximize size={14} />
          </button>
          <button className="en-icon" type="button" title="缩小" aria-label="缩小 PDF" disabled={zoom <= 0.5} onClick={() => changeZoom(zoom - 0.25)}>
            <Minus size={14} />
          </button>
          <span>{Math.round(zoom * 100)}%</span>
          <button className="en-icon" type="button" title="放大" aria-label="放大 PDF" disabled={zoom >= 4} onClick={() => changeZoom(zoom + 0.25)}>
            <Plus size={14} />
          </button>
        </div>
      )}
      {path && aiChatBar}
      {error && (
        <div className="en-error" role="alert">
          {error}
        </div>
      )}
      {!path ? (
        <div className="en-reader-empty">
          <FileText size={36} strokeWidth={1.2} />
          <h3>打开论文原文</h3>
          <p>从本地 PDF 选择文字或图表，摘录到当前文档。</p>
          <button type="button" className="en-primary" disabled={attaching} onClick={() => picker.current?.click()}>
            <FilePlus2 size={15} />
            {attaching ? '正在归档…' : '选择 PDF 文件'}
          </button>
        </div>
      ) : (
        <div
          className={'en-reader-scroll' + (pan || spaceHeld ? ' grabbing-cursor' : '')}
          ref={viewport}
          onPointerDown={startPan}
          onPointerMove={movePan}
          onPointerUp={endPan}
          onPointerCancel={endPan}
        >
          {loading && <div className="en-pdf-status">正在读取原文…</div>}
          {locked && (
            <form
              className="en-password"
              onSubmit={(e) => {
                e.preventDefault()
                if (password) passwordHandler.current?.(password)
              }}
            >
              <label>
                PDF 打开密码
                <input type="password" autoFocus value={password} onChange={(e) => setPassword(e.target.value)} />
              </label>
              <button className="en-primary" type="submit">
                打开 PDF
              </button>
            </form>
          )}
          {pdf &&
            (activeViewMode === 'continuous' ? (
              <div className="en-pdf-slots">
                {pageSlots.map((n) => (
                  <PageSlot
                    key={n}
                    pdf={pdf}
                    pageNumber={n}
                    width={width}
                    zoom={zoom}
                    source={selected ?? { type: 'pdf', path: path ?? '', page: n }}
                    crop={crop}
                    pan={pan}
                    mode={mode}
                    cropInsetEnabled={cropInsetEnabled}
                    continuous={continuous}
                    markRect={n === page ? mark : undefined}
                    pulseKey={n === page ? jumpPulse : undefined}
                    onClip={handleClipDraft}
                    onCommit={onClip}
                    onStreamClip={handleStream}
                    onMark={handleMark}
                    onError={setError}
                    registerSlot={registerSlot}
                    onRenderStateChange={registerRenderedPage}
                    askAiCrop={askAiCrop}
                    onAskAiText={onAskAiText}
                    onAskAiRegion={handleAskAiRegion}
                  />
                ))}
              </div>
            ) : (
              pdf &&
              selected && (
                <PdfPage
                  pdf={pdf}
                  pageNumber={page}
                  width={width}
                  zoom={zoom}
                  selected={selected}
                  crop={crop}
                  pan={pan}
                  mode={mode}
                  cropInsetEnabled={cropInsetEnabled}
                  continuous={continuous}
                  markRect={mark}
                   pulseKey={jumpPulse}
                   onClip={handleClipDraft}
                   onCommit={onClip}
                   onStreamClip={handleStream}
                   onMark={handleMark}
                    onError={setError}
                    onPageSize={setPageSize}
                    onRenderStateChange={registerRenderedPage}
                    askAiCrop={askAiCrop}
                    onAskAiText={onAskAiText}
                    onAskAiRegion={handleAskAiRegion}
                  />
              )
            ))}
        </div>
      )}
      {pdf && (
        <>
          <div className="en-clipbar">
            {clip ? (
              <button draggable onDragStart={(e) => e.dataTransfer.setData(PDF_CLIP_MIME, JSON.stringify(clip))} onClick={commitClip} type="button" className="en-clip-button">
                <GripVertical size={14} />
                <Scissors size={15} />
                {clipLabel}
                <Check size={14} />
              </button>
            ) : (
              <span>
                {attaching
                  ? '正在保存附件…'
                  : askAiCrop
                    ? '拖出矩形即可复制高清公式图并聚焦 AI 侧栏；完成一次后自动退出。'
                  : crop
                    ? mode === 'chart'
                      ? '在页面上拖出矩形，选取图表区域（原样高清白底）。'
                      : '在页面上拖出矩形，自动适应裁剪公式；按住 Shift 临时切图表。'
                    : continuous
                      ? '连续摘录已开启：框选或划词后立即磁吸。'
                      : '普通摘录模式：松手即复制到剪贴板；如需拖入画布，可直接拖动下方提示。'}
              </span>
            )}
          </div>
          <footer className="en-reader-foot">
            <button type="button" className="en-icon" aria-label="上一页" disabled={page <= 1} onClick={() => navigate(page - 1)}>
              <ArrowLeft size={16} />
            </button>
            <label>
              <input
                aria-label="PDF 页码"
                inputMode="numeric"
                value={pageInput}
                onChange={(e) => setPageInput(e.target.value)}
                onBlur={() => {
                  if (pageInput !== String(page)) navigate(Number(pageInput))
                }}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') navigate(Number(pageInput))
                }}
              />{' '}
              / {pdf.numPages}
            </label>
            <button type="button" className="en-icon" aria-label="下一页" disabled={page >= pdf.numPages} onClick={() => navigate(page + 1)}>
              <ArrowRight size={16} />
            </button>
          </footer>
        </>
      )}
    </aside>
  )
}
