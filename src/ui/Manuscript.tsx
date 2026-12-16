import { useEffect, useRef, type ReactNode } from 'react'
import { Icon } from '../folio/Icon'
import type { Workspace, Link, Segment } from '../core'
import { partitionSegmentLinks } from '../core'

export function PageMenu({ children }: { children: ReactNode }) {
  const ref = useRef<HTMLDetailsElement>(null)
  useEffect(() => {
    function dismiss(e: PointerEvent) {
      const panel = ref.current
      if (panel?.open && !panel.contains(e.target as Node)) panel.open = false
    }
    document.addEventListener('pointerdown', dismiss)
    return () => document.removeEventListener('pointerdown', dismiss)
  }, [])
  return (
    <details
      className="page-menu"
      ref={ref}
      onBlur={(e) => {
        if (e.relatedTarget && !e.currentTarget.contains(e.relatedTarget as Node))
          e.currentTarget.open = false
      }}
      onKeyDown={(e) => {
        if (e.key === 'Escape' && e.currentTarget.open) {
          e.stopPropagation()
          e.currentTarget.open = false
          e.currentTarget.querySelector('summary')?.focus()
        }
      }}
    >
      <summary title="更多操作" aria-label="更多操作">
        <Icon name="dots" />
      </summary>
      <div
        className="page-options"
        onClick={(e) => {
          if ((e.target as Element).closest('button') && ref.current) {
            ref.current.open = false
            ref.current.querySelector('summary')?.focus()
          }
        }}
      >
        {children}
      </div>
    </details>
  )
}

const directions = {
  hierarchyUp: '来源',
  hierarchyDown: '延伸',
  derivePremise: '承接',
  deriveConclusion: '推导',
  parallel: '关联',
} as const

export function Marginalia({
  ws,
  segmentId,
  links,
  onOpen,
}: {
  ws: Workspace
  segmentId: string
  links?: Link[]
  onOpen?: (s: Segment) => void
}) {
  const groups = partitionSegmentLinks(ws, segmentId, links)
  const seen = new Set<string>()
  const notes = (Object.keys(directions) as Array<keyof typeof directions>).flatMap((direction) =>
    groups[direction].flatMap((link) => {
      const forward = link.a === segmentId
      const peer = ws.segments[forward ? link.b : link.a]
      if (!peer) return []
      const key = link.id ?? direction + peer.id + (link.label ?? '')
      if (seen.has(key)) return []
      seen.add(key)
      return [
        <div className="margin-entry" key={key}>
          {forward && link.label && <p>{link.label}</p>}
          <button
            type="button"
            onClick={() => onOpen?.(peer)}
            aria-label={directions[direction] + '碎片，' + peer.title}
            title={(link.label ? link.label + ' · ' : '') + directions[direction] + ' · ' + peer.title}
          >
            <Icon name="cite" size={15} />
            <span>
              {direction !== 'parallel' && <small>{directions[direction]} </small>}
              {peer.title}
            </span>
          </button>
        </div>,
      ]
    }),
  )
  if (!notes.length) return null
  return (
    <aside className="margin-notes" aria-label="关联碎片">
      {notes}
    </aside>
  )
}
