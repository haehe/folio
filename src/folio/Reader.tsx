import {
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
  type PointerEvent,
  type CSSProperties,
} from 'react'
import type { PDFDocumentLoadingTask, PDFDocumentProxy } from 'pdfjs-dist'
import { clipSource, type SegmentDraft, type Source } from '../core'
import { readLocalAsset } from '../editor/assets'
import { PageSlot, openPdfTask, type StreamClipMeta } from '../pdf/PdfReader'
import { Icon } from './Icon'
import { readOption, remember } from '../services/preferences'
import './reader.css'

type Rect = NonNullable<Source['rect']>
type Point = { x: number; y: number }
type Tool = 'text' | 'formula' | 'chart' | 'pan'
type Highlight = { id: string; source: Source }
type ReaderProps = {
  source?: Source
  onFloat: () => void
  onOpen: () => void
  onClip: (draft: SegmentDraft, meta?: StreamClipMeta, point?: Point) => void
  onReveal: (id: string) => void
  highlights: Highlight[]
  jump?: { source: Source; nonce: number }
  onPage: (page: number) => void
  paged: boolean
  onPaged: (paged: boolean) => void
  leading?: ReactNode
  streamEnabled?: boolean
  onStreamChange?: (enabled: boolean) => void
}
type SelectionDraft = { draft: SegmentDraft; left: number; top: number }
const reduce = () => matchMedia('(prefers-reduced-motion:reduce)').matches
const clamp = (n: number, min: number, max: number) => Math.max(min, Math.min(max, n))
const dimensions = ([x, y, w, h]: Rect): CSSProperties => ({
  left: x * 100 + '%',
  top: y * 100 + '%',
  width: w * 100 + '%',
  height: h * 100 + '%',
})
const scalar = (n: number) => Math.round(clamp(n, 0, 1) * 100000) / 100000
const noOp = () => {}

// PDF.js positions each run independently. A release just beyond the last glyph
// can otherwise move Chromium's caret to the end of the entire text layer.
function finishLine(e: globalThis.PointerEvent) {
  const layer = e.target
  if (
    e.pointerType !== 'mouse' ||
    !(layer instanceof HTMLElement) ||
    !layer.classList.contains('en-pdf-text')
  )
    return
  const s = window.getSelection()
  if (!s?.anchorNode || s.isCollapsed || !layer.contains(s.anchorNode)) return
  let nearest: HTMLElement | undefined,
    edge = false,
    distance = Infinity
  for (const span of layer.querySelectorAll<HTMLElement>('span:not(.markedContent)')) {
    const r = span.getBoundingClientRect()
    if (e.clientY < r.top - 2 || e.clientY > r.bottom + 2 || !r.width || !span.firstChild?.textContent)
      continue
    const dx = Math.min(Math.abs(e.clientX - r.left), Math.abs(e.clientX - r.right))
    if (dx >= distance) continue
    nearest = span
    edge = e.clientX > r.left + r.width / 2 !== (span.dir === 'rtl')
    distance = dx
  }
  const text = nearest?.firstChild
  if (text instanceof Text) s.setBaseAndExtent(s.anchorNode, s.anchorOffset, text, edge ? text.length : 0)
}

// A Range can include both PDF.js span boxes and glyph boxes for the same run.
// Reading the selected text nodes alone omits duplicate highlights and stray line breaks.
function selectionBoxes(range: Range) {
  const root = range.commonAncestorContainer
  if (root instanceof Text) return [...range.getClientRects()]
  const boxes: DOMRect[] = []
  const runs = document.createTreeWalker(root, NodeFilter.SHOW_TEXT)
  const fragment = document.createRange()
  for (let node = runs.nextNode(); node; node = runs.nextNode()) {
    if (!range.intersectsNode(node)) continue
    fragment.selectNodeContents(node)
    if (node === range.startContainer) fragment.setStart(node, range.startOffset)
    if (node === range.endContainer) fragment.setEnd(node, range.endOffset)
    boxes.push(...fragment.getClientRects())
  }
  return boxes
}

/** Preserve line geometry so a quote spanning two lines does not highlight an entire column. */
function measureSelection(s: Selection, el: HTMLElement, source: Source): SelectionDraft | undefined {
  if (!s.rangeCount || s.isCollapsed) return
  const range = s.getRangeAt(0)
  const page = s.anchorNode?.parentElement?.closest<HTMLElement>('.en-pdf-page-slot')
  if (!page || !el.contains(page) || !page.contains(range.commonAncestorContainer)) return
  const text = s.toString().trim()
  if (!text) return
  const r = page.getBoundingClientRect(),
    bounds = el.getBoundingClientRect()
  const lines = selectionBoxes(range).filter((b) => b.width > 0.4 && b.height > 0.4)
  if (!lines.length || !r.width || !r.height) return
  const normalize = (box: DOMRect): Rect => [
    scalar((box.x - r.left) / r.width),
    scalar((box.y - r.top) / r.height),
    scalar(box.width / r.width),
    scalar(box.height / r.height),
  ]
  const left = Math.min(...lines.map((r) => r.left)),
    top = Math.min(...lines.map((r) => r.top))
  const right = Math.max(...lines.map((r) => r.right)),
    bottom = Math.max(...lines.map((r) => r.bottom))
  const rect = normalize(new DOMRect(left, top, right - left, bottom - top))
  const locator = { folioLines: JSON.stringify(lines.slice(0, 500).map(normalize)) }
  const src = { ...source, page: Number(page.dataset.page), rect, locator }
  const line = text.split(/\r?\n/, 1)[0].trim()
  const letters = Array.from(line)
  const limit = /[\u3400-\u9fff]/.test(line) ? 24 : 48
  const prefix = letters.slice(0, limit).join('')
  const title = letters.length <= limit ? line : (prefix.replace(/\s+\S*$/, '').trim() || prefix) + '…'
  const draft = { ...clipSource('pdf', src, { text }), title }
  const edge = lines.at(-1)!
  return {
    draft,
    left: clamp(edge.right - 56, bounds.left + 6, bounds.right - 128),
    top:
      edge.bottom + 52 < Math.min(innerHeight, bounds.bottom)
        ? edge.bottom + 7
        : Math.max(bounds.top + 4, lines[0].y - 46),
  }
}

function ranges(source: Source): Rect[] {
  const raw = source.locator?.folioLines
  if (typeof raw === 'string') {
    try {
      const rects = JSON.parse(raw)
      if (
        Array.isArray(rects) &&
        rects.length &&
        rects.every((r) => Array.isArray(r) && r.length === 4 && r.every(Number.isFinite))
      )
        return rects
    } catch {
      /* Earlier documents only stored one rectangle. */
    }
  }
  return source.rect ? [source.rect] : []
}

function ExtractAction({
  selection,
  add,
  cancel,
}: {
  selection: SelectionDraft
  add: (point?: Point) => void
  cancel: () => void
}) {
  const drag = useRef<{ x: number; y: number; moving: boolean } | null>(null)
  const preview = useRef<HTMLDivElement>(null)
  const overBoard = (x: number, y: number) => {
    const n = document.elementFromPoint(x, y)
    return n?.closest('.desk,#canvas,.stage[data-mode="spatial"],.studio .scroll') && !n.closest('.float')
  }
  function move(e: PointerEvent<HTMLButtonElement>) {
    const d = drag.current,
      card = preview.current
    if (!d || !card || (!d.moving && Math.hypot(e.clientX - d.x, e.clientY - d.y) < 5)) return
    d.moving = true
    card.hidden = false
    card.classList.toggle('is-over', !!overBoard(e.clientX, e.clientY))
    const x = clamp(e.clientX + 10, 4, innerWidth - card.offsetWidth - 5)
    const y = clamp(e.clientY + 12, 4, innerHeight - card.offsetHeight - 5)
    card.style.transform = 'translate3d(' + x + 'px,' + y + 'px,0)'
  }
  return (
    <>
      <button
        type="button"
        className="reader-extract extract-action"
        style={{ left: selection.left, top: selection.top }}
        aria-keyshortcuts="Control+Enter Meta+Enter"
        onPointerDown={(e) => {
          if (e.button || !e.isPrimary) return
          e.preventDefault()
          drag.current = { x: e.clientX, y: e.clientY, moving: false }
          e.currentTarget.setPointerCapture(e.pointerId)
        }}
        onPointerMove={move}
        onPointerUp={(e) => {
          const d = drag.current
          drag.current = null
          if (!d) return
          if (!d.moving) add()
          else if (overBoard(e.clientX, e.clientY)) add({ x: e.clientX, y: e.clientY })
          else if (preview.current) preview.current.hidden = true
        }}
        onPointerCancel={cancel}
        onBlur={() => {
          if (!drag.current) cancel()
        }}
        onClick={(e) => {
          if (!e.detail) add()
        }}
      >
        <Icon name="quote" size={16} />
        摘到画布
        <span aria-hidden className="reader-grip" />
      </button>
      <div ref={preview} hidden aria-hidden className="reader-drag-preview">
        <div>
          <Icon name="quote" size={16} />第 {selection.draft.source?.page} 页
        </div>
        <p>{selection.draft.body}</p>
      </div>
    </>
  )
}

export function Reader(props: ReaderProps) {
  return <DocumentReader key={props.source?.path || 'empty'} {...props} />
}

function DocumentReader({
  source,
  jump,
  onOpen,
  onFloat,
  onClip,
  onReveal,
  onPage,
  paged,
  onPaged,
  highlights,
  leading,
  streamEnabled,
  onStreamChange,
}: ReaderProps) {
  const path = source?.type === 'pdf' ? source.path : undefined
  const label = source?.label || path?.split(/[\\/]/).pop() || '打开 PDF'
  const viewport = useRef<HTMLDivElement>(null)
  const reader = useRef<HTMLElement>(null)
  const [pdf, setPdf] = useState<PDFDocumentProxy>()
  const [error, setError] = useState('')
  const [password, setPassword] = useState('')
  const passwordHandler = useRef<((value: string) => void) | null>(null)
  const [locked, setLocked] = useState(false)
  const [aspect, setAspect] = useState(1.414)
  const [width, setWidth] = useState(0)
  const [zoom, setZoom] = useState(1)
  const [page, setPage] = useState(source?.page || 1)
  const [pageInput, setPageInput] = useState(String(page))
  const [tool, setTool] = useState<Tool>('text')
  const [localStream, setLocalStream] = useState(streamEnabled ?? false)
  const stream = streamEnabled ?? localStream
  function setStream(value: boolean) {
    setLocalStream(value)
    onStreamChange?.(value)
  }
  const [inset, setInset] = useState(() => readOption('cropInsetEnabled', true))
  const [selection, setSelection] = useState<SelectionDraft>()
  const [popover, setPopover] = useState<'options' | 'find'>()
  const [query, setQuery] = useState('')
  const [result, setResult] = useState('')
  const [region, setRegion] = useState<{ rect: Rect; page: number }>()
  const [flash, setFlash] = useState<Source>()
  const [ready, setReady] = useState(0)
  const [space, setSpace] = useState(false)
  const marks = useMemo(() => {
    const byPage = new Map<number, { id: string; rect: Rect; line: number; region: boolean }[]>()
    for (const { id, source: s } of highlights) {
      if (s.path !== path || !s.page || !s.rect) continue
      const boxes = byPage.get(s.page) || []
      ranges(s).forEach((rect, line) => boxes.push({ id, rect, line, region: !!s.locator?.folioCrop }))
      byPage.set(s.page, boxes)
    }
    return byPage
  }, [path, highlights])
  const slots = useRef(new Map<number, HTMLDivElement>())
  const lastPage = useRef(page)
  const notify = useRef(onPage)
  notify.current = onPage
  const pan = useRef<{ x: number; y: number; left: number; top: number } | undefined>(undefined)
  const crop = tool === 'formula' || tool === 'chart'
  const activeSearch = useRef<HTMLElement[]>([])
  const initial = useRef(source?.page || 1)
  const quietUntil = useRef(0)
  const pointerSelecting = useRef(false)

  useEffect(() => {
    if (!path) return
    let live = true,
      task: PDFDocumentLoadingTask | undefined
    void (async () => {
      try {
        const bytes = await readLocalAsset(path)
        if (!live) return
        task = openPdfTask(bytes)
        task.onPassword = (submit: (p: string) => void) => {
          if (!live) return
          passwordHandler.current = submit
          setPassword('')
          setLocked(true)
        }
        const doc = await task.promise
        if (!live) return
        const first = (await doc.getPage(1)).getViewport({ scale: 1 })
        if (!live) return
        setAspect(first.height / first.width)
        setPassword('')
        setLocked(false)
        passwordHandler.current = null
        setPdf(doc)
      } catch (e) {
        if (live) setError('无法读取 PDF。' + (e instanceof Error ? e.message : '请重新选择文件。'))
      }
    })()
    return () => {
      live = false
      void task?.destroy().catch(noOp)
    }
  }, [path])

  useLayoutEffect(() => {
    const el = viewport.current
    if (!el) return
    let timer = 0,
      measured = false
    const observer = new ResizeObserver(([entry]) => {
      const w = Math.max(140, Math.min(940, Math.floor(entry.contentRect.width)))
      window.clearTimeout(timer)
      if (!measured) {
        measured = true
        setWidth(w)
      } else
        timer = window.setTimeout(() => {
          const slot = slots.current.get(lastPage.current)
          if (slot) {
            const b = el.getBoundingClientRect(),
              r = slot.getBoundingClientRect()
            const x = b.x + Math.min(b.width, r.width) / 2,
              y = b.y + Math.min(b.height, r.height) / 2
            scaleAnchor.current = {
              x,
              y,
              rx: (x - r.x) / r.width,
              ry: (y - r.y) / r.height,
              page: lastPage.current,
            }
          }
          setWidth(w)
        }, 90)
    })
    observer.observe(el)
    return () => {
      observer.disconnect()
      window.clearTimeout(timer)
    }
  }, [])

  function showPage(n: number) {
    if (lastPage.current === n) return
    lastPage.current = n
    setPage(n)
    setPageInput(String(n))
    notify.current(n)
  }
  function navigate(n: number, rect?: Rect, instant = false) {
    if (!pdf) return
    const dest = clamp(Math.trunc(n) || 1, 1, pdf.numPages)
    showPage(dest)
    setPageInput(String(dest))
    setSelection(undefined)
    setRegion(undefined)
    quietUntil.current = performance.now() + 450
    requestAnimationFrame(() => {
      const el = viewport.current,
        slot = slots.current.get(dest)
      if (!el || !slot) return
      const r = slot.getBoundingClientRect(),
        box = el.getBoundingClientRect()
      const y = rect
        ? (rect[1] + rect[3] / 2) * r.height - box.height / 2
        : -parseFloat(getComputedStyle(el).paddingTop)
      const x = rect ? (rect[0] + rect[2] / 2) * r.width - box.width / 2 : 0
      el.scrollTo({
        top: el.scrollTop + r.top - box.top + y,
        left: el.scrollLeft + r.left - box.left + x,
        behavior: instant || reduce() || Math.abs(r.top - box.top) > box.height ? 'instant' : 'smooth',
      })
    })
  }
  const loaded = !!pdf && !!width
  useLayoutEffect(() => {
    if (!loaded) return
    if (jump && jump.source.path === path) {
      setFlash(jump.source)
      navigate(jump.source.page || 1, jump.source.rect)
      const timer = window.setTimeout(() => setFlash(undefined), 1400)
      return () => window.clearTimeout(timer)
    }
    navigate(initial.current, undefined, true)
  }, [loaded, jump?.nonce])
  useLayoutEffect(() => {
    if (loaded) navigate(lastPage.current, undefined, true)
  }, [paged])
  function onScroll() {
    const el = viewport.current
    if (selection) setSelection(undefined)
    if (!el || !pdf || paged || performance.now() < quietUntil.current) return
    const y = el.getBoundingClientRect().top + el.clientHeight * 0.33
    let low = 1,
      high = pdf.numPages
    while (low < high) {
      const mid = Math.ceil((low + high) / 2)
      if ((slots.current.get(mid)?.getBoundingClientRect().top ?? Infinity) <= y) low = mid
      else high = mid - 1
    }
    showPage(low)
  }

  const scaleAnchor = useRef<{ x: number; y: number; rx: number; ry: number; page: number } | null>(null)
  function changeScale(next: number, at?: Point) {
    const el = viewport.current,
      slot = slots.current.get(lastPage.current)
    const z = clamp(next, 0.5, 4)
    if (!el || !slot || Math.abs(z - zoom) < 0.001) return
    const b = el.getBoundingClientRect(),
      r = slot.getBoundingClientRect()
    const x = at?.x ?? b.x + b.width / 2,
      y = at?.y ?? b.y + b.height / 2
    scaleAnchor.current = { x, y, rx: (x - r.x) / r.width, ry: (y - r.y) / r.height, page: lastPage.current }
    setZoom(z)
  }
  useLayoutEffect(() => {
    const a = scaleAnchor.current
    if (!a) return
    const el = viewport.current,
      r = slots.current.get(a.page)?.getBoundingClientRect()
    if (!el || !r) return
    el.scrollBy({
      left: r.left + a.rx * r.width - a.x,
      top: r.top + a.ry * r.height - a.y,
      behavior: 'instant',
    })
    scaleAnchor.current = null
  }, [zoom, width])
  useEffect(() => {
    const el = viewport.current
    if (!el) return
    const wheel = (e: WheelEvent) => {
      if (!e.ctrlKey && !e.metaKey) return
      e.preventDefault()
      changeScale(zoom * (e.deltaY < 0 ? 1.1 : 1 / 1.1), { x: e.clientX, y: e.clientY })
    }
    el.addEventListener('wheel', wheel, { passive: false })
    return () => el.removeEventListener('wheel', wheel)
  }, [zoom])

  function cancel() {
    setSelection(undefined)
    window.getSelection()?.removeAllRanges()
  }
  function commit(draft: SegmentDraft, meta?: StreamClipMeta, point?: Point) {
    cancel()
    setRegion(undefined)
    if (!stream) setTool('text')
    onClip(draft, stream ? { ...meta, stream: true } : meta, point)
  }
  function readSelection(released = false) {
    const el = viewport.current,
      s = window.getSelection()
    if (!el || tool !== 'text' || !source || !s || space || pan.current) return
    const data = measureSelection(s, el, source)
    if (data && stream && released) commit(data.draft)
    else setSelection(data)
  }
  const live = useRef({ readSelection, selection, commit })
  live.current = { readSelection, selection, commit }
  useEffect(() => {
    function onSelect() {
      if (!pointerSelecting.current && !document.activeElement?.closest('.reader-extract'))
        live.current.readSelection()
    }
    function onRelease(e: globalThis.PointerEvent) {
      if (!pointerSelecting.current) return
      pointerSelecting.current = false
      if (e.type === 'pointerup')
        requestAnimationFrame(() => {
          finishLine(e)
          live.current.readSelection(true)
        })
    }
    function onDown(e: globalThis.PointerEvent) {
      const node = e.target as HTMLElement
      if (!node.closest('.reader-options,.reader-search,.reader-more,.reading .find')) setPopover(undefined)
      if (!node.closest('.reader-extract')) setSelection(undefined)
      pointerSelecting.current = !!node.closest('.en-pdf-text') && !!reader.current?.contains(node)
    }
    function onKey(e: KeyboardEvent) {
      if (e.isComposing || document.querySelector('dialog[open]')) return
      if (
        e.code === 'Space' &&
        !(e.target as HTMLElement)?.closest('input,button,textarea,[contenteditable=true]')
      )
        setSpace(true)
      const cmd = e.ctrlKey || e.metaKey
      if (cmd && e.key.toLowerCase() === 'f' && path) {
        e.preventDefault()
        e.stopPropagation()
        setPopover('find')
        reader.current?.querySelector<HTMLInputElement>('.reader-search input')?.select()
      }
      if (e.key === 'Escape') {
        if (
          live.current.selection ||
          reader.current?.querySelector('.reader-options,.reader-search,.reader-mode')
        ) {
          e.preventDefault()
          e.stopPropagation()
          if (reader.current?.querySelector('.reader-options,.reader-search')) {
            reader.current
              .querySelector<HTMLButtonElement>('.reading :is(.find,.reader-more)[aria-expanded="true"]')
              ?.focus()
          }
          setPopover(undefined)
          setTool('text')
          setRegion(undefined)
          if (live.current.selection) cancel()
        }
      }
      if (
        e.key === 'Tab' &&
        !e.shiftKey &&
        live.current.selection &&
        document.activeElement !== reader.current?.querySelector('.reader-extract')
      ) {
        e.preventDefault()
        reader.current?.querySelector<HTMLButtonElement>('.reader-extract')?.focus({ preventScroll: true })
      }
      if (cmd && e.key === 'Enter' && live.current.selection) {
        e.preventDefault()
        e.stopPropagation()
        live.current.commit(live.current.selection.draft)
      }
    }
    function releaseSpace(e: KeyboardEvent) {
      if (e.code === 'Space') setSpace(false)
    }
    const reset = () => {
      setSpace(false)
      endPan()
      pointerSelecting.current = false
    }
    window.addEventListener('blur', reset)
    document.addEventListener('keyup', releaseSpace, true)
    document.addEventListener('keydown', onKey, true)
    document.addEventListener('pointerdown', onDown, true)
    document.addEventListener('pointerup', onRelease, true)
    document.addEventListener('pointercancel', onRelease, true)
    document.addEventListener('selectionchange', onSelect)
    return () => {
      document.removeEventListener('keyup', releaseSpace, true)
      window.removeEventListener('blur', reset)
      document.removeEventListener('keydown', onKey, true)
      document.removeEventListener('pointerdown', onDown, true)
      document.removeEventListener('pointerup', onRelease, true)
      document.removeEventListener('pointercancel', onRelease, true)
      document.removeEventListener('selectionchange', onSelect)
    }
  }, [path])

  function selectTool(next: Tool) {
    cancel()
    setTool(next)
    setRegion(undefined)
    setPopover(undefined)
  }
  function startPan(e: PointerEvent<HTMLDivElement>) {
    const el = viewport.current
    if (!el || (!space && tool !== 'pan' && e.button !== 1)) return
    e.preventDefault()
    e.currentTarget.setPointerCapture(e.pointerId)
    pan.current = { x: e.clientX, y: e.clientY, left: el.scrollLeft, top: el.scrollTop }
    el.classList.add('reader-grabbing')
  }
  function endPan() {
    pan.current = undefined
    viewport.current?.classList.remove('reader-grabbing')
  }
  function hit(e: React.MouseEvent<HTMLDivElement>) {
    if (space || tool !== 'text' || !window.getSelection()?.isCollapsed) return
    const slot = (e.target as HTMLElement).closest<HTMLElement>('.en-pdf-page-slot')
    if (!slot) return
    const b = slot.getBoundingClientRect(),
      x = (e.clientX - b.x) / b.width,
      y = (e.clientY - b.y) / b.height
    const box = marks
      .get(Number(slot.dataset.page))
      ?.findLast(({ rect: [l, t, w, h] }) => x >= l && x <= l + w && y >= t && y <= t + h)
    if (box) onReveal(box.id)
  }
  function find() {
    const key = query.trim().toLowerCase()
    const root = slots.current.get(page)
    if (!key || !root) return
    const items = [...root.querySelectorAll<HTMLElement>('.en-pdf-text span:not(.markedContent)')]
    const matches = items.filter((n) => n.textContent?.toLowerCase().includes(key))
    const previous = activeSearch.current[0]
    previous?.classList.remove('reader-hit')
    const idx = (matches.indexOf(previous) + 1) % Math.max(1, matches.length)
    const next = matches[idx]
    if (!next) {
      setResult('本页无匹配')
      return
    }
    setResult(idx + 1 + ' / ' + matches.length)
    activeSearch.current = [next]
    next.classList.add('reader-hit')
    next.scrollIntoView({ block: 'nearest', inline: 'nearest', behavior: reduce() ? 'instant' : 'smooth' })
  }
  useEffect(() => {
    setResult('')
    activeSearch.current[0]?.classList.remove('reader-hit')
    activeSearch.current = []
  }, [query, page, popover, ready])

  const pages = pdf && width ? (paged ? [page] : Array.from({ length: pdf.numPages }, (_, i) => i + 1)) : []
  const tools: [Tool, string, string][] = [
    ['text', 'select', '选择文字'],
    ['formula', 'sigma', '框选公式'],
    ['chart', 'pdf', '框选图表'],
    ['pan', 'hand', '拖动页面'],
  ]
  return (
    <section className="reader live-reader" aria-label="PDF 阅读器" ref={reader}>
      <header className="bar reading">
        {leading}
        <button
          className="file"
          title={label}
          aria-label={path ? '打开其他 PDF' : '打开 PDF'}
          onClick={onOpen}
        >
          <Icon name="pdf" size={16} />
          <span>{label}</span>
        </button>
        {pdf && (
          <>
            <label className="pagecount">
              <input
                aria-label="PDF 页码"
                name="pdfPage"
                inputMode="numeric"
                autoComplete="off"
                value={pageInput}
                onFocus={(e) => e.currentTarget.select()}
                onChange={(e) => setPageInput(e.target.value.replace(/\D/g, ''))}
                onBlur={() => pageInput !== String(page) && navigate(Number(pageInput) || page)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') navigate(Number(pageInput) || page)
                  if (e.key === 'Escape') setPageInput(String(page))
                  if (['ArrowUp', 'ArrowDown'].includes(e.key)) {
                    e.preventDefault()
                    navigate(page + (e.key === 'ArrowUp' ? -1 : 1))
                  }
                }}
              />
              <i>/</i>
              {pdf.numPages}
            </label>
            <button
              className="fit"
              title="切换阅读宽度"
              aria-label="切换阅读宽度"
              aria-pressed={zoom !== 1}
              onClick={() => changeScale(zoom === 1 ? 1.25 : 1)}
            >
              <Icon name="fit" size={18} />
            </button>
            <button
              className="find"
              aria-label="在页内查找"
              title="在页内查找"
              aria-expanded={popover === 'find'}
              onClick={() => setPopover(popover === 'find' ? undefined : 'find')}
            >
              <Icon name="search" size={18} />
            </button>
            <button
              className="reader-more"
              aria-label="阅读选项"
              title="阅读选项与框选摘录"
              aria-expanded={popover === 'options'}
              onClick={() => setPopover(popover === 'options' ? undefined : 'options')}
            >
              <Icon name="dots" size={18} />
            </button>
          </>
        )}
      </header>
      {popover === 'options' && (
        <div className="reader-options" role="group" aria-label="阅读选项">
          {tools.map(([id, symbol, text]) => (
            <button key={id} aria-pressed={tool === id} onClick={() => selectTool(id)}>
              <Icon name={symbol} size={16} />
              {text}
            </button>
          ))}
          <hr />
          <button
            aria-pressed={stream}
            onClick={() => {
              setStream(!stream)
              setPopover(undefined)
            }}
          >
            <Icon name="magnet" size={16} />
            连续摘录
          </button>
          <button
            aria-pressed={!paged}
            onClick={() => {
              onPaged(!paged)
              setPopover(undefined)
            }}
          >
            <Icon name="library" size={16} />
            连续浏览
          </button>
          <button aria-pressed={inset} onClick={() => {
            remember('cropInsetEnabled', !inset)
            setInset(!inset)
          }}>
            <Icon name="crop" size={16} />
            框选内缩
          </button>
          <button onClick={() => {
            setPopover(undefined)
            onFloat()
          }}>
            <Icon name="glass" size={16} />
            PDF 浮窗
          </button>
          <div className="reader-controls">
            <button aria-label="上一页" disabled={page === 1} onClick={() => navigate(page - 1)}>
              <Icon name="right" size={16} />
            </button>
            <button aria-label="缩小 PDF" disabled={zoom <= 0.5} onClick={() => changeScale(zoom - 0.25)}>
              <Icon name="minus" size={16} />
            </button>
            <button aria-label="还原阅读宽度" onClick={() => changeScale(1)}>
              {Math.round(zoom * 100)}%
            </button>
            <button aria-label="放大 PDF" disabled={zoom >= 4} onClick={() => changeScale(zoom + 0.25)}>
              <Icon name="plus" size={16} />
            </button>
            <button aria-label="下一页" disabled={page === pdf?.numPages} onClick={() => navigate(page + 1)}>
              <Icon name="right" size={16} />
            </button>
          </div>
          <hr />
          <button
            onClick={() => {
              setPopover(undefined)
              onOpen()
            }}
          >
            <Icon name="folder" size={16} />
            打开其他 PDF
          </button>
        </div>
      )}
      {popover === 'find' && (
        <form
          className="reader-search"
          onSubmit={(e) => {
            e.preventDefault()
            find()
          }}
        >
          <input
            autoFocus
            type="search"
            aria-label="查找内容"
            placeholder={'在第 ' + page + ' 页查找…'}
            name="readerSearch"
            autoComplete="off"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
          />
          <small role="status">{result}</small>
          <button>查找</button>
        </form>
      )}
      {error && (
        <div className="reader-warning" role="alert">
          {error}
          <button
            onClick={() => {
              setError('')
              if (!pdf) onOpen()
            }}
          >
            {pdf ? '关闭' : '重新选择'}
          </button>
        </div>
      )}
      <div
        className="bed"
        ref={viewport}
        onScroll={onScroll}
        onClick={hit}
        onWheel={() => {
          quietUntil.current = 0
        }}
        onPointerDownCapture={startPan}
        onPointerUp={endPan}
        onPointerCancel={endPan}
        onLostPointerCapture={endPan}
        onPointerMove={(e) => {
          const p = pan.current
          if (p) e.currentTarget.scrollTo(p.left + p.x - e.clientX, p.top + p.y - e.clientY)
        }}
      >
        {!path ? (
          <div className="reader-empty">
            <Icon name="pdf" size={32} />
            <strong>打开论文原文</strong>
            <p>划选文字，或框选公式和图表，摘到画布。</p>
            <button className="reader-call" onClick={onOpen}>
              选择 PDF 文件
            </button>
          </div>
        ) : locked ? (
          <form
            className="reader-empty"
            onSubmit={(e) => {
              e.preventDefault()
              passwordHandler.current?.(password)
            }}
          >
            <label>
              输入 PDF 密码
              <input
                type="password"
                name="pdfPassword"
                autoComplete="off"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
              />
            </label>
            <button className="reader-call" disabled={!password}>
              打开 PDF
            </button>
          </form>
        ) : !pdf && !error ? (
          <div className="reader-empty" role="status">
            正在读取论文…
          </div>
        ) : null}
        {pdf && source && (
          <div className="en-pdf-slots" style={{ minWidth: width * zoom }}>
            {pages.map((n) => (
              <PageSlot
                key={n}
                pdf={pdf}
                pageNumber={n}
                source={source}
                customSelection
                initialAspect={aspect}
                scrollRoot={viewport.current}
                width={width}
                zoom={zoom}
                crop={crop && !space}
                pan={tool === 'pan' || space}
                mode={tool === 'chart' ? 'chart' : 'formula'}
                continuous={stream}
                cropInsetEnabled={inset}
                markRect={crop && region?.page === n ? region.rect : undefined}
                onClip={noOp}
                onCommit={commit}
                onStreamClip={commit}
                onError={setError}
                onMark={(rect, page) => setRegion({ rect, page })}
                registerSlot={(i, node) => {
                  if (node) slots.current.set(i, node)
                  else slots.current.delete(i)
                }}
                onRenderStateChange={(i, done) => {
                  if (i === lastPage.current && done) setReady((v) => v + 1)
                }}
                overlay={
                  <>
                    {marks.get(n)?.map(({ id, rect, line, region }) => (
                      <button
                        type="button"
                        key={id + '-' + line}
                        className="reader-mark extract-mark"
                        data-region={region || undefined}
                        style={dimensions(rect)}
                        tabIndex={line ? -1 : 0}
                        aria-label={'在画布中查看第 ' + n + ' 页摘录'}
                        aria-hidden={!!line}
                        onClick={(e) => {
                          e.stopPropagation()
                          onReveal(id)
                        }}
                      />
                    ))}
                    {flash?.page === n &&
                      ranges(flash).map((r, i) => (
                        <span
                          key={String(jump?.nonce) + '-' + i}
                          className="reader-flash"
                          style={dimensions(r)}
                        />
                      ))}
                  </>
                }
              />
            ))}
          </div>
        )}
      </div>
      {(tool !== 'text' || stream) && (
        <div className="reader-mode">
          {tool !== 'text' && (
            <button title="退出工具" onClick={() => selectTool('text')}>
              {tools.find((t) => t[0] === tool)?.[2]}　×
            </button>
          )}
          {stream && (
            <button title="关闭连续摘录" onClick={() => setStream(false)}>
              连续摘录　×
            </button>
          )}
        </div>
      )}
      {selection && (
        <ExtractAction
          selection={selection}
          add={(point) => commit(selection.draft, undefined, point)}
          cancel={cancel}
        />
      )}
    </section>
  )
}
