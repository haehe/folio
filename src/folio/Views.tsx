import { memo, useLayoutEffect, useMemo, useRef, useState } from 'react'
import type { KeyboardEvent, RefObject } from 'react'
import { buildReadingPlan } from '../core/canvasGraph'
import { exportMarkdown } from '../core/markdown'
import type { HistoryEntry, NoteDocument, Placement, Segment, Source, Workspace } from '../core/model'
import { placementTitle } from '../core/slices'
import { rowRefsFor } from '../core/workspace'
import { InlineContent, MarkdownContent } from '../editor/MarkdownContent'
import { download } from '../services/vault'
import { Icon } from './Icon'
import './views-live.css'

interface ViewProps {
  ws: Workspace
  doc: NoteDocument
  view: 'article' | 'history'
  onReveal: (id: string) => void
  onSource?: (source: Source) => void
  onConcept?: (name: string) => void
}

interface Passage {
  id: string
  placement?: Placement
  frame?: string
  joined?: boolean
}

function readingOrder(doc: NoteDocument, links: Workspace['links']): Passage[] {
  // The editor and the Markdown exporter use the same graph traversal.
  const plan = buildReadingPlan(doc, links)
  let frame: string | undefined
  return [...plan.main, ...plan.supplemental].flatMap((block) => {
    const heading = block.frameTitle !== frame ? block.frameTitle : undefined
    frame = block.frameTitle
    return block.placements.map((placement, index) => ({
      id: placement.id,
      placement,
      frame: index === 0 ? heading : undefined,
    }))
  })
}

function stepLabel(event: HistoryEntry, segment?: Segment) {
  if (event.action === 'create' && segment?.source?.type === 'pdf' && segment.source.page)
    return '摘录第 ' + segment.source.page + ' 页'
  const verb = { create: '记录', reference: '引用', magnetize: '拼接', detach: '拆开', remove: '移除' }[
    event.action
  ]
  return verb + (segment?.title || '碎片')
}

function replay(doc: NoteDocument, events: HistoryEntry[], index: number): Passage[] {
  // History stores placement order, not historical Markdown. Never invent removed text.
  const byId = new Map(doc.items.map((p) => [p.id, p]))
  const order = events[index]?.order ?? doc.items.map((p) => p.id)
  const groups = new Map<string, string>()
  if (index === events.length - 1) {
    for (const item of doc.items) if (item.groupId) groups.set(item.id, item.groupId)
  } else {
    // Old events refer to segment IDs. An ambiguous repeated reference gets no seam.
    const unique = new Map<string, string | null>()
    for (const p of doc.items) unique.set(p.segmentId, unique.has(p.segmentId) ? null : p.id)
    for (let i = 0; i <= index; i++) {
      const event = events[i]
      const item = unique.get(event.segmentId)
      if (!item) continue
      if (event.action === 'detach' || event.action === 'remove') groups.delete(item)
      const target = event.targetId && unique.get(event.targetId)
      if (event.action !== 'magnetize' || !target || target === item) continue
      const from = groups.get(item)
      const to = groups.get(target) ?? from ?? event.id
      if (from && from !== to) {
        for (const [key, group] of groups) if (group === from) groups.set(key, to)
      }
      groups.set(item, to)
      groups.set(target, to)
    }
  }
  return order.map((id, i) => ({
    id,
    placement: byId.get(id),
    joined: i > 0 && groups.has(id) && groups.get(id) === groups.get(order[i - 1]),
  }))
}

function ExportButton({ ws, doc }: Pick<ViewProps, 'ws' | 'doc'>) {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  async function save() {
    if (busy) return
    setBusy(true)
    setError('')
    try {
      const text = exportMarkdown(ws, doc.id)
      if (window.desktop) await window.desktop.exportMarkdown(doc.title, text)
      else download(doc.title + '.md', text)
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : '导出失败，请重试')
    } finally {
      setBusy(false)
    }
  }
  return (
    <header className="fv-heading">
      <h2 className="fv-title">{doc.title}</h2>
      <button
        type="button"
        className="fv-export"
        onClick={save}
        disabled={busy}
        aria-label="导出 Markdown"
        title="导出 Markdown"
      >
        <Icon name="glass" size={16} />
        {busy ? '导出中…' : '导出 Markdown'}
      </button>
      {error && <p role="alert">{error}</p>}
    </header>
  )
}

const PassageContent = memo(function PassageContent({
  ws,
  doc,
  placement: p,
  onReveal,
  onSource,
  onConcept,
}: Omit<ViewProps, 'view'> & { placement: Placement }) {
  const s = ws.segments[p.segmentId]
  if (!s) return <p className="fv-unavailable">原碎片已移除</p>
  const title = placementTitle(s, p)
  const pdf = s.source?.type === 'pdf' ? s.source : undefined
  const owner = p.reference && ws.documents.find((d) => d.id === s.documentId)
  const refs = rowRefsFor(ws, s.id, doc.id)
  const showTitle = title.trim() && title.trim() !== s.body.trim() && !/^第\s*\d+\s*页(?:摘录)?$/.test(title)
  const text = (
    <MarkdownContent
      text={s.body}
      segmentId={s.id}
      onConcept={onConcept}
      rowRefs={refs}
      onOpenRowRef={(segmentId) => {
        const origin = doc.items.find((item) => item.segmentId === segmentId)
        if (origin) onReveal(origin.id)
      }}
    />
  )
  return (
    <div className="fv-body">
      {pdf && (
        <button
          type="button"
          className="fv-citation"
          title={pdf.label ?? pdf.path.split('/').pop()}
          aria-label={pdf.page ? '跳到原文第 ' + pdf.page + ' 页' : '查看原文'}
          onClick={() => (onSource ? onSource(pdf) : onReveal(p.id))}
        >
          <Icon name="quote" size={16} />
          {pdf.page ? '第 ' + pdf.page + ' 页' : '原文'}
          <Icon name="glass" size={16} />
        </button>
      )}
      {showTitle && (
        <h2>
          <InlineContent text={title} onConcept={onConcept} />
        </h2>
      )}
      {s.kind === 'excerpt' ? <blockquote>{text}</blockquote> : text}
      {p.context && <MarkdownContent text={p.context} className="fv-context" onConcept={onConcept} />}
      {owner && (
        <p className="fv-attribution">
          <Icon name="cite" size={16} />
          引用自《{owner.title}》
        </p>
      )}
    </div>
  )
})

const reduceMotion = () => window.matchMedia('(prefers-reduced-motion: reduce)').matches
function usePageTransition(root: RefObject<HTMLDivElement | null>, step: string, target?: string) {
  const positions = useRef(new Map<string, number>())
  useLayoutEffect(() => {
    const host = root.current
    if (!host) return
    const preview = host.querySelector<HTMLElement>('.fv-preview')
    const paragraphs = [...host.querySelectorAll<HTMLElement>('[data-paragraph]')]
    if (preview && target && preview.scrollHeight > preview.clientHeight) {
      const selected = paragraphs.find((node) => node.dataset.paragraph === target)
      if (selected) {
        const r = selected.getBoundingClientRect()
        const frame = preview.getBoundingClientRect()
        if (r.top < frame.top || r.top + Math.min(90, r.height) > frame.bottom)
          preview.scrollTop += r.top - frame.top - Math.max(20, (frame.height - r.height) * 0.55)
      }
    }
    if (reduceMotion() || !host.animate) return
    const viewport = (preview ?? host).getBoundingClientRect()
    const before = positions.current
    const next = new Map<string, number>()
    const lineRects = paragraphs.map((node) => ({ node, rect: node.getBoundingClientRect() }))
    const animations: Animation[] = []
    function enter(node: HTMLElement, y: number, duration: number) {
      animations.push(
        node.animate(
          [
            { opacity: 0.26, translate: '0 ' + y + 'px' },
            { opacity: 1, translate: '0 0' },
          ],
          { duration, easing: 'cubic-bezier(.2,.74,.22,1)' },
        ),
      )
    }
    const header = host.querySelector<HTMLElement>('.fv-heading,.fv-history')
    if (!before.size && header) enter(header, preview ? -4 : 5, 155)
    for (const { node, rect } of lineRects) {
      if (rect.bottom < Math.max(0, viewport.top) || rect.top > Math.min(innerHeight, viewport.bottom))
        continue
      const id = node.dataset.paragraph!
      const old = before.get(id)
      next.set(id, rect.top)
      if (old === undefined || Math.abs(old - rect.top) > 1)
        enter(
          node,
          old === undefined ? 7 : Math.max(-30, Math.min(30, (old - rect.top) * 0.45)),
          before.size ? 165 : 215,
        )
    }
    positions.current = next
    const stop = () => animations.forEach((animation) => animation.cancel())
    const media = window.matchMedia('(prefers-reduced-motion: reduce)')
    media.addEventListener('change', stop)
    return () => {
      stop()
      media.removeEventListener('change', stop)
    }
  }, [root, step, target])
}

function Timeline({
  events,
  ws,
  index,
  choose,
}: {
  events: HistoryEntry[]
  ws: Workspace
  index: number
  choose: (id: string) => void
}) {
  const steps = useRef<HTMLOListElement>(null)
  const first = useRef(true)
  useLayoutEffect(() => {
    const strip = steps.current
    const item = strip?.children[index] as HTMLElement | undefined
    if (!strip || !item) return
    if (
      item.offsetLeft < strip.scrollLeft ||
      item.offsetLeft + item.offsetWidth > strip.scrollLeft + strip.clientWidth
    )
      strip.scrollTo({
        left: item.offsetLeft + (item.offsetWidth - strip.clientWidth) / 2,
        behavior: first.current || reduceMotion() ? 'instant' : 'smooth',
      })
    first.current = false
  }, [index])
  function select(i: number, focus = false) {
    if (!events[i]) return
    choose(events[i].id)
    if (focus) steps.current?.children[i]?.querySelector('button')?.focus({ preventScroll: true })
  }
  function move(e: KeyboardEvent) {
    const destinations: Record<string, number> = {
      ArrowLeft: index - 1,
      ArrowRight: index + 1,
      Home: 0,
      End: events.length - 1,
    }
    if (!(e.key in destinations)) return
    e.preventDefault()
    e.stopPropagation()
    select(destinations[e.key], true)
  }
  return (
    <header className="fv-history">
      <div className="fv-history-tools">
        <h2 className="fv-subtitle">思维回溯</h2>
        {events.length > 0 && (
          <>
            <button
              className="fv-prev"
              type="button"
              aria-label="上一步"
              disabled={index <= 0}
              onClick={() => select(index - 1, index === 1)}
            >
              <Icon name="right" size={16} />
            </button>
            <span className="fv-counter">
              {index + 1} / {events.length}
            </span>
            <button
              className="fv-next"
              type="button"
              aria-label="下一步"
              disabled={index >= events.length - 1}
              onClick={() => select(index + 1, index === events.length - 2)}
            >
              <Icon name="right" size={16} />
            </button>
            <span aria-live="polite" className="visually-hidden">
              第 {index + 1} 步，{stepLabel(events[index], ws.segments[events[index].segmentId])}
            </span>
          </>
        )}
      </div>
      {events.length ? (
        <ol className="fv-steps" aria-label="操作时间线" onKeyDown={move} ref={steps}>
          {events.map((event, i) => {
            const label = stepLabel(event, ws.segments[event.segmentId])
            return (
              <li className={'fv-step' + (i < index ? ' fv-past' : '')} key={event.id}>
                <button
                  type="button"
                  className="fv-event"
                  aria-label={'第 ' + (i + 1) + ' 步，' + label}
                  aria-current={i === index ? 'step' : undefined}
                  title={label}
                  tabIndex={i === index ? 0 : -1}
                  onClick={() => select(i)}
                >
                  <span className="fv-label">{label}</span>
                </button>
              </li>
            )
          })}
        </ol>
      ) : (
        <p className="fv-history-note">还没有操作记录，以下是当前文档。</p>
      )}
      {events.length > 0 && <p className="fv-history-note">按当时的顺序显示现有正文</p>}
    </header>
  )
}

function Surface(props: ViewProps) {
  const { ws, doc, view, onReveal } = props
  const history = view === 'history'
  const [step, setStep] = useState<string>()
  const root = useRef<HTMLDivElement>(null)
  const events = useMemo(
    () => (history ? ws.history.filter((h) => h.documentId === doc.id) : []),
    [ws.history, doc.id, history],
  )
  const index = events.findIndex((e) => e.id === step)
  const selected = index < 0 ? events.length - 1 : index
  const event = events[selected]
  const passages = useMemo(
    () => (history ? replay(doc, events, selected) : readingOrder(doc, ws.links)),
    [history, doc, events, selected, ws.links],
  )
  const target = event && passages.find((p) => p.placement?.segmentId === event.segmentId)?.id
  usePageTransition(root, event?.id ?? view, target)
  const page = (
    <article className="fv-page" aria-label={history ? '回溯正文' : '成文'}>
      {!history && (
        <>
          <ExportButton ws={ws} doc={doc} />
          {doc.description && (
            <MarkdownContent text={doc.description} className="fv-description" onConcept={props.onConcept} />
          )}
        </>
      )}
      {passages.map(({ id, placement, frame, joined }, i) => {
        const segment = placement && ws.segments[placement.segmentId]
        const excerpt = segment?.kind === 'excerpt' || segment?.source?.type === 'pdf'
        return (
          <section
            key={id}
            data-paragraph={id}
            tabIndex={-1}
            className={[
              'fv-fragment',
              excerpt && 'fv-excerpt',
              joined && 'fv-from',
              passages[i + 1]?.joined && 'fv-to',
            ]
              .filter(Boolean)
              .join(' ')}
          >
            {frame && <p className="fv-frame-title">{frame}</p>}
            {placement && segment ? (
              <PassageContent {...props} placement={placement} />
            ) : (
              <p className="fv-unavailable">原碎片已移除</p>
            )}
            {joined && (
              <span className="fv-joint" role="img" aria-label="与上一段拼接">
                <Icon name="join" size={16} />
              </span>
            )}
            {segment && (
              <button
                type="button"
                className="fv-reveal"
                aria-label={'在画布中定位 · ' + segment.title}
                title="在画布中定位"
                onClick={() => onReveal(id)}
              >
                <Icon name="select" size={16} />
              </button>
            )}
          </section>
        )
      })}
      {!passages.length && (
        <p className="fv-empty">
          {history ? '此时还没有碎片' : '在画布上添加碎片后，可以在这里连起来阅读。'}
        </p>
      )}
    </article>
  )
  return (
    <div ref={root} className="alt fv-live">
      {history ? (
        <>
          <Timeline events={events} index={selected} ws={ws} choose={setStep} />
          <div className="fv-preview" tabIndex={0}>
            {page}
          </div>
        </>
      ) : (
        page
      )}
    </div>
  )
}

export function Views(props: ViewProps) {
  return <Surface key={props.doc.id + ':' + props.view} {...props} />
}
