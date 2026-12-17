import { Fragment, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import type { ReactNode } from 'react'
import { createPortal } from 'react-dom'
import katex from 'katex'
import 'katex/dist/katex.min.css'
import { Link2, X } from 'lucide-react'
import { DEFAULT_ROW_REF_CONTEXT_LINES, extractRowContextWindow, parseConceptLink, plugins, type FormulaAttachment, type RowRefResolution } from '../core'
import { subscribeAssetsChanged } from '../services/assets'
import { assetBlob, readLocalAsset } from './assets'
import { buildCollapsedDerivationLatex } from './derivation/rows'
import { FormulaCornerBadge, FormulaLatexHover } from './FormulaAttachmentPopover'
import './editor.css'

/** 公式附件渲染所需的回调与数据，仅当传入时才显示图码一体微标 / 对照浮窗。 */
export interface FormulaRenderProps {
  formulaAttachments?: Record<string, FormulaAttachment>
  onPromoteFormula?: (attachmentId: string) => void
  onRetryFormula?: (attachmentId: string) => void
  onRevertFormula?: (attachmentId: string) => void
  onEditFormulaLatex?: (attachment: FormulaAttachment) => void
  onOpenFormulaSource?: (attachment: FormulaAttachment) => void
}

/** `[[概念]]` 悬停预览的解析结果（严格不访问磁盘，仅读当前 Workspace）。 */
export interface ConceptPreview {
  conceptTitle: string
  sheetTitle?: string
  lines: string[]
  empty: boolean
}
export type ConceptPreviewResolver = (raw: string) => ConceptPreview | null

function LocalImage({
  path,
  alt,
  attachment,
  onPromote,
  onRetry,
}: {
  path: string
  alt: string
  attachment?: FormulaAttachment
  onPromote?: (id: string) => void
  onRetry?: (id: string) => void
}) {
  const [image, setImage] = useState<{ path: string; url?: string }>()
  const [assetVersion, setAssetVersion] = useState(0)
  useEffect(() => subscribeAssetsChanged(() => setAssetVersion((version) => version + 1)), [])
  useEffect(() => {
    let disposed = false, url = ''
    readLocalAsset(path).then(bytes => {
      if (disposed) return
      url = URL.createObjectURL(assetBlob(bytes, path))
      setImage({ path, url })
    }).catch(() => { if (!disposed) setImage({ path }) })
    return () => { disposed = true; if (url) URL.revokeObjectURL(url) }
  }, [path, assetVersion])
  if (image?.path !== path || !image.url) {
    return <span className="en-image-placeholder">{image?.path === path ? '附件未找到' : '正在读取图片'} · {alt || path.split('/').pop()}</span>
  }
  return (
    <span className="en-inline-image-wrap">
      <img className={'en-inline-image' + (attachment ? ' en-formula-crop-img' : '')} src={image.url} alt={alt || '笔记图片'} loading="lazy" draggable={false}/>
      {attachment && <FormulaCornerBadge attachment={attachment} onPromote={onPromote} onRetry={onRetry} />}
    </span>
  )
}

function Formula({ math, display = false }: { math: string; display?: boolean }) {
  const html = katex.renderToString(math, { displayMode: display, throwOnError: false, trust: false, strict: 'ignore', maxSize: 30, maxExpand: 600 })
  return <span className={display ? 'en-display-math' : 'en-inline-math'} dangerouslySetInnerHTML={{ __html: html }}/>
}

const token = /(!\[[^\]]*\]\((?:<[^>]+>|[^)]+)\)|\[\[[^\]\n]+\]\]|\$\$[\s\S]*?\$\$|(?<!\\)\$(?:\\.|[^$\n])+?\$|\*\*[^*\n]+\*\*|__[^_\n]+__|\*[^*\n]+\*|`[^`\n]+`|#[\p{L}\p{N}_/-]+)/gu
function attachmentForImage(formula: FormulaRenderProps | undefined, segmentId: string | undefined, path: string) {
  return formula?.formulaAttachments
    ? Object.values(formula.formulaAttachments).find(
        (a) =>
          a.cropAsset === path &&
          a.displayMode === 'image' &&
          (!segmentId || a.cardId === segmentId),
      )
    : undefined
}
function attachmentForLatex(formula: FormulaRenderProps | undefined, segmentId: string | undefined, latex: string) {
  return formula?.formulaAttachments
    ? Object.values(formula.formulaAttachments).find(
        (a) =>
          a.displayMode === 'latex' &&
          (a.candidateLatex ?? '') === latex &&
          (!segmentId || a.cardId === segmentId),
      )
    : undefined
}
export function InlineContent({ text, onConcept, displayInlineMath = false, formula, segmentId, resolveConceptPreview }: {text: string; onConcept?: (name: string) => void; displayInlineMath?: boolean; formula?: FormulaRenderProps; segmentId?: string; resolveConceptPreview?: ConceptPreviewResolver}) {
  const parts: ReactNode[] = []
  let start = 0
  for (const match of text.matchAll(token)) {
    const item = match[0], i = match.index!
    parts.push(text.slice(start, i))
    let node: ReactNode
    if (item.startsWith('![')) {
      const m = /^!\[([^\]]*)\]\(<?(.+?)>?\)$/.exec(item)!
      const path = m[2].replace(/^\.\//, '').replace(/^\.\.\/assets\//,'assets/')
      const attachment = attachmentForImage(formula, segmentId, path)
      node = <LocalImage path={path} alt={m[1]} attachment={attachment} onPromote={formula?.onPromoteFormula} onRetry={formula?.onRetryFormula}/>
    } else if (item.startsWith('[[') || item[0] === '#') {
      const name = item[0] === '#' ? item.slice(1) : item.slice(2,-2)
      const label = item[0] === '#' ? item : name
      if (item.startsWith('[[') && name.includes('#')) {
        // `[[概念#义项]]`：展示概念名 + 极简淡色义项角标，点击时把完整 `概念#义项` 传给 onConcept。
        const link = parseConceptLink(item)
        const raw = link.sheet ? `${link.concept}#${link.sheet}` : link.concept
        node = (
          <ConceptToken raw={raw} label={link.concept} sheet={link.sheet} onConcept={onConcept} resolveConceptPreview={resolveConceptPreview}/>
        )
      } else {
        const raw = item[0] === '#' ? name : name
        node = <ConceptToken raw={raw} label={label} onConcept={onConcept} resolveConceptPreview={resolveConceptPreview}/>
      }
    } else if (item.startsWith('$$')) {
      const latex = item.slice(2,-2).trim()
      const attachment = attachmentForLatex(formula, segmentId, latex)
      node = attachment ? (
        <FormulaLatexHover attachment={attachment} onRevert={formula?.onRevertFormula} onEditLatex={formula?.onEditFormulaLatex} onOpenSource={formula?.onOpenFormulaSource}>
          <Formula math={latex} display/>
        </FormulaLatexHover>
      ) : <Formula math={latex} display/>
    }
    else if (item.startsWith('$')) node = <Formula math={(displayInlineMath ? '\\displaystyle ' : '') + item.slice(1,-1)}/>
    else if (item.startsWith('**') || item.startsWith('__')) node = <strong>{item.slice(2,-2)}</strong>
    else if (item.startsWith('*')) node = <em>{item.slice(1,-1)}</em>
    else node = <code>{item.slice(1,-1)}</code>
    parts.push(<Fragment key={i}>{node}</Fragment>)
    start = i + item.length
  }
  parts.push(text.slice(start))
  return <>{parts}</>
}

/**
 * `[[概念]]` 词条：点击跳转概念页；悬停时通过 `createPortal` 在视口层展示纯指针预览窗。
 * 严格不留存：`onMouseLeave` 立即清除预览（0ms 延迟、无任何留存定时器）；
 * 预览窗容器 `pointer-events: none`，只要鼠标离开词条本体，预览立刻消失，绝不阻挡正文。
 */
function ConceptToken({ raw, label, sheet, onConcept, resolveConceptPreview }: { raw: string; label: string; sheet?: string; onConcept?: (name: string) => void; resolveConceptPreview?: ConceptPreviewResolver }) {
  const [hover, setHover] = useState<{ preview: ConceptPreview; anchor: DOMRect } | null>(null)
  const enter = (el: HTMLElement) => {
    if (!resolveConceptPreview) return
    const preview = resolveConceptPreview(raw)
    setHover(preview ? { preview, anchor: el.getBoundingClientRect() } : null)
  }
  const leave = () => setHover(null)
  const events = { onMouseEnter: (e: React.MouseEvent<HTMLElement>) => enter(e.currentTarget), onMouseLeave: leave }
  return (
    <>
      {onConcept ? (
        <button type="button" className="en-concept" {...events} onClick={e => { e.stopPropagation(); onConcept(raw) }}>
          {label}
          {sheet && <small className="en-concept-sheet">{sheet}</small>}
        </button>
      ) : (
        <span className="en-concept" {...events}>
          {label}
          {sheet && <small className="en-concept-sheet">{sheet}</small>}
        </span>
      )}
      {hover && <ConceptPreviewPopover preview={hover.preview} anchor={hover.anchor}/>}
    </>
  )
}

/** 视口级概念悬停预览窗：定位到词条附近并防溢出，纯只读、`pointer-events: none`。 */
function ConceptPreviewPopover({ preview, anchor }: { preview: ConceptPreview; anchor: DOMRect }) {
  const ref = useRef<HTMLDivElement>(null)
  const [pos, setPos] = useState<{ left: number; top: number } | null>(null)
  useLayoutEffect(() => {
    const el = ref.current
    if (!el) return
    const margin = 10
    const w = el.offsetWidth
    const h = el.offsetHeight
    const vw = window.innerWidth
    const vh = window.innerHeight
    const left = Math.max(margin, Math.min(anchor.left, vw - w - margin))
    let top = anchor.bottom + 8
    if (top + h > vh - margin) top = anchor.top - h - 8
    if (top < margin) top = margin
    setPos({ left, top })
  }, [anchor.bottom, anchor.left, anchor.top, preview])
  const lines = preview.lines.slice(0, 4)
  return createPortal(
    <div
      ref={ref}
      className="concept-hover-popover"
      role="tooltip"
      style={pos ? { left: pos.left, top: pos.top } : { left: anchor.left, top: anchor.bottom + 8 }}
    >
      <div className="concept-hover-head">
        <span className="concept-hover-title">{preview.conceptTitle}</span>
        {preview.sheetTitle && <span className="concept-hover-sheet">{preview.sheetTitle}</span>}
      </div>
      {preview.empty || !lines.length ? (
        <div className="concept-hover-empty">尚无正文</div>
      ) : (
        <div className="concept-hover-body">
          {lines.map((line, i) => (
            <div key={i} className="concept-hover-line">
              <InlineContent text={line} displayInlineMath/>
            </div>
          ))}
        </div>
      )}
    </div>,
    document.body,
  )
}

/** 行引用悬停状态管理：离开防抖 160ms，方便鼠标移入小窗内部滚动或点击跳转。 */
export function useRowRefPopover() {
  const [popover, setPopover] = useState<{ badge: RowRefResolution; anchor: DOMRect } | null>(null)
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  useEffect(() => () => { if (timer.current) clearTimeout(timer.current) }, [])
  const enter = (badge: RowRefResolution, el: HTMLElement) => {
    if (timer.current) clearTimeout(timer.current)
    setPopover({ badge, anchor: el.getBoundingClientRect() })
  }
  const scheduleLeave = () => {
    if (timer.current) clearTimeout(timer.current)
    timer.current = setTimeout(() => setPopover(null), 160)
  }
  const cancelLeave = () => { if (timer.current) clearTimeout(timer.current) }
  return { popover, enter, scheduleLeave, cancelLeave }
}

/**
 * 视口级行引用上下文小窗：通过 `createPortal` 渲染到 `document.body`，
 * 不随画布缩放、不被抽屉或卡片 overflow/isolation 裁切；按触发元素做视口防溢出定位。
 */
export function RowRefContextPopover({
  badge,
  anchor,
  contextLines,
  onOpen,
  onEnter,
  onLeave,
}: {
  badge: RowRefResolution
  anchor: DOMRect
  contextLines: number
  onOpen?: (segmentId: string, line?: number) => void
  onEnter?: () => void
  onLeave?: () => void
}) {
  const ref = useRef<HTMLDivElement>(null)
  const [pos, setPos] = useState<{ left: number; top: number } | null>(null)
  const ctx = useMemo(
    () => extractRowContextWindow(badge.sourceBody, badge.sourceLine, contextLines),
    [badge.sourceBody, badge.sourceLine, contextLines],
  )
  useLayoutEffect(() => {
    const el = ref.current
    if (!el) return
    const update = () => {
      const margin = 10
      const w = el.offsetWidth
      const h = el.offsetHeight
      const vw = window.innerWidth
      const vh = window.innerHeight
      const left = Math.max(margin, Math.min(anchor.left, vw - w - margin))
      let top = anchor.bottom + 8
      if (top + h > vh - margin) top = anchor.top - h - 8
      if (top < margin) top = margin
      setPos({ left, top })
    }
    update()
    const ro = new ResizeObserver(update)
    ro.observe(el)
    window.addEventListener('resize', update)
    return () => {
      ro.disconnect()
      window.removeEventListener('resize', update)
    }
  }, [anchor.bottom, anchor.left, anchor.top, ctx])
  return createPortal(
    <div
      ref={ref}
      className="row-ref-popover"
      role="tooltip"
      style={pos ? { left: pos.left, top: pos.top } : { left: anchor.left, top: anchor.bottom + 8 }}
      onMouseEnter={onEnter}
      onMouseLeave={onLeave}
    >
      <div className="row-ref-popover-head">
        <span className="row-ref-popover-title">{badge.sourceTitle}</span>
        {badge.sourceDocTitle && <span className="row-ref-popover-doc">{badge.sourceDocTitle}</span>}
        {onOpen && (
          <button
            type="button"
            className="row-ref-popover-jump"
            onClick={() => onOpen(badge.sourceSegmentId, badge.sourceLine)}
          >
            <Link2 size={12} />
            跳转来源
          </button>
        )}
      </div>
      <div className="row-ref-popover-body">
        {ctx.truncatedTop && <div className="row-ref-popover-ellipsis">…</div>}
        {ctx.lines.map((line) => (
          <div key={line.lineIndex} className={'row-ref-popover-line' + (line.isTarget ? ' is-target' : '')}>
            <InlineContent text={line.text} />
          </div>
        ))}
        {ctx.truncatedBottom && <div className="row-ref-popover-ellipsis">…</div>}
      </div>
    </div>,
    document.body,
  )
}

function collectDisplayFormulaLatex(text: string): string[] {
  return Array.from((text ?? '').replace(/\r\n/g, '\n').matchAll(/\$\$([\s\S]*?)\$\$/g), (m) => m[1].trim()).filter(
    Boolean,
  )
}

function ExtensionBlock({render, text}: {render: (text: string) => HTMLElement; text: string}) {
  const element = useRef<HTMLDivElement>(null)
  useEffect(() => {
    const container = element.current
    if (container) container.replaceChildren(render(text))
    return () => { container?.replaceChildren() }
  }, [render, text])
  return <div ref={element}/>
}

export function MarkdownContent({ text, onConcept, className = '', rowRefs, onOpenRowRef, rowRefContextLines = DEFAULT_ROW_REF_CONTEXT_LINES, formula, segmentId, resolveConceptPreview }: { text: string; onConcept?: (name:string)=>void; className?: string; rowRefs?: RowRefResolution[]; onOpenRowRef?: (segmentId: string, line?: number) => void; rowRefContextLines?: number; formula?: FormulaRenderProps; segmentId?: string; resolveConceptPreview?: ConceptPreviewResolver }) {
  const [folded, setFolded] = useState<Set<number>>(new Set())
  const [shortened,setShortened] = useState<Set<number>>(new Set())
  // Preserve a multiline display formula as one row, while tracking the physical source line interval per block.
  const rawBlocks = text.replace(/\r\n/g, '\n').match(/(?:\$\$[\s\S]*?\$\$|[^\n])+(?:\n|$)|\n/g) || []
  let lineCursor = 0
  const blocks = rawBlocks.map(raw => {
    const line = raw.replace(/\n$/, '')
    const m = /^(\s*)([-*+]\s+|\d+\.\s+)?([\s\S]*)$/.exec(line)!
    const startLine = lineCursor
    lineCursor += line.split('\n').length
    return { depth: Math.ceil(m[1].replace(/\t/g,'  ').length / 2), bullet: !!m[2], content: m[3], startLine, endLine: lineCursor - 1 }
  })
  let hiddenUntilDepth = Infinity
  return <div className={'en-markdown ' + className}>{blocks.map((block, i) => {
    const { depth, bullet, content, startLine, endLine } = block
    if (depth > hiddenUntilDepth) return null
    hiddenUntilDepth = Infinity
    const children = (blocks[i + 1]?.depth ?? 0) > depth
    if (children && folded.has(i)) hiddenUntilDepth = depth
    const renderer = plugins.renderers().find(extension => extension.match(content))
    const heading = /^#{1,6}\s+(.+)$/.exec(content)
    const refs = (rowRefs ?? []).filter(ref => ref.targetLine >= startLine && ref.targetLine <= endLine)
    // 折叠公式父行时展示「首行 = 结论」：仅当隐藏子块中确实存在公式。
    let collapsedLatex: string | undefined
    if (children && folded.has(i)) {
      const parentLatex = collectDisplayFormulaLatex(content)[0]
      if (parentLatex) {
        const descendant: string[] = []
        for (let j = i + 1; j < blocks.length && blocks[j].depth > depth; j++) {
          descendant.push(...collectDisplayFormulaLatex(blocks[j].content))
        }
        if (descendant.length) collapsedLatex = buildCollapsedDerivationLatex(parentLatex, descendant)
      }
    }
    return <Fragment key={i}>
      <div className={'en-md-line' + (bullet ? ' en-md-bullet' : '')} style={depth ? { paddingInlineStart: depth * 14 } : undefined}>
        {children ? <button type="button" className="en-fold" aria-label={folded.has(i) ? '展开子块' : '折叠子块'} aria-expanded={!folded.has(i)} onClick={e => { e.stopPropagation(); setFolded(current => { const next = new Set(current); if (next.has(i)) next.delete(i); else next.add(i); return next }) }}>{folded.has(i) ? '▸' : '▾'}</button> : bullet && <span className="en-dot" aria-hidden="true">•</span>}
        <div className={'en-md-text'+(shortened.has(i)?' en-shortened':'')}><div>{renderer ? <ExtensionBlock text={content} render={renderer.render}/> : collapsedLatex ? <Formula math={collapsedLatex} display/> : heading ? <strong><InlineContent text={heading[1]} onConcept={onConcept} formula={formula} segmentId={segmentId} resolveConceptPreview={resolveConceptPreview}/></strong> : <InlineContent text={content} onConcept={onConcept} formula={formula} segmentId={segmentId} resolveConceptPreview={resolveConceptPreview}/>}</div>{content.length>240 && !content.includes('![') && <button type="button" className="en-shorten" onClick={e=>{e.stopPropagation();setShortened(prev=>{const next=new Set(prev);if(next.has(i))next.delete(i);else next.add(i);return next})}}>{shortened.has(i)?'展开全文':'收起长段'}</button>}</div>
      </div>
      {refs.map(ref => <RowRefSubitem key={ref.refId} badge={ref} depth={depth} onOpen={onOpenRowRef} rowRefContextLines={rowRefContextLines}/>)}
    </Fragment>
  })}</div>
}

/** 行级溯源缩进子项目：只读投影来源行内容，附可点击出处名；悬停浮现上下文小窗。绝不写入正文。 */
export function RowRefSubitem({ badge, onOpen, onRemove, depth, rowRefContextLines = DEFAULT_ROW_REF_CONTEXT_LINES }: { badge: RowRefResolution; onOpen?: (segmentId: string, line?: number) => void; onRemove?: (refId: string) => void; depth?: number; rowRefContextLines?: number }) {
  const label = badge.sourceWholeCard
    ? `← ${badge.sourceTitle}`
    : `← ${badge.sourceTitle} · L${(badge.sourceLine ?? 0) + 1}`
  const pop = useRowRefPopover()
  // 仅视图投影格式化：剥离大纲/推导单行的冗余列表前缀（左侧已有竖线标识），绝不改写源数据。
  const preview = useMemo(() => {
    const src = badge.sourcePreview ?? ''
    if (!src.includes('\n') && /^\s*[-*+]\s+/.test(src)) return src.replace(/^\s*[-*+]\s+/, '')
    return src
  }, [badge.sourcePreview])
  return (
    <>
      <div
        className="row-ref-subitem"
        style={depth === undefined ? { width: '100%' } : { marginInlineStart: (depth + 1) * 14 }}
        onPointerDown={(e) => e.stopPropagation()}
        onMouseDown={(e) => e.stopPropagation()}
        onClick={(e) => e.stopPropagation()}
      >
        <div className="row-ref-subitem-body">
          <InlineContent text={preview} displayInlineMath />
        </div>
        <div className="row-ref-subitem-meta">
          <button
            type="button"
            className="row-ref-subitem-src"
            title="跳转并高亮来源行"
            onPointerDown={(e) => e.stopPropagation()}
            onMouseDown={(e) => e.stopPropagation()}
            onMouseEnter={(e) => pop.enter(badge, e.currentTarget)}
            onMouseLeave={pop.scheduleLeave}
            onClick={(e) => {
              e.stopPropagation()
              onOpen?.(badge.sourceSegmentId, badge.sourceLine)
            }}
          >
            <Link2 size={11} />
            <span className="row-ref-subitem-src-label">{label}</span>
          </button>
          {onRemove && (
            <button
              type="button"
              className="row-ref-subitem-del"
              title="解除此行关联"
              onPointerDown={(e) => e.stopPropagation()}
              onMouseDown={(e) => e.stopPropagation()}
              onClick={(e) => {
                e.stopPropagation()
                onRemove(badge.refId)
              }}
            >
              <X size={11} />
            </button>
          )}
        </div>
      </div>
      {pop.popover && (
        <RowRefContextPopover
          badge={pop.popover.badge}
          anchor={pop.popover.anchor}
          contextLines={rowRefContextLines}
          onOpen={onOpen}
          onEnter={pop.cancelLeave}
          onLeave={pop.scheduleLeave}
        />
      )}
    </>
  )
}
