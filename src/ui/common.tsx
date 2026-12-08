import { AlignLeft, FileImage, Quote, Sigma, X } from 'lucide-react'
import { useEffect, useRef, type ButtonHTMLAttributes, type ReactNode } from 'react'
import type { ContentKind } from '../core/model'
import { partitionSegmentLinks, type Link, type Segment, type Workspace } from '../core'

export const types = {
  text: { label: '思考笔记', icon: AlignLeft },
  excerpt: { label: '阅读摘录', icon: Quote },
  formula: { label: '公式推导', icon: Sigma },
  image: { label: '图像资料', icon: FileImage },
} satisfies Record<ContentKind, { label: string; icon: typeof AlignLeft }>

export function IconButton({
  label,
  children,
  className = '',
  ...props
}: ButtonHTMLAttributes<HTMLButtonElement> & { label: string }) {
  return (
    <button type="button" className={'icon-btn ' + className} title={label} aria-label={label} {...props}>
      {children}
    </button>
  )
}

/** 三种关系的方向标签与关系色点类名，供阅读与抽屉共用。 */
const RELATION_GROUPS = [
  { key: 'hierarchyUp', title: '纵深 · ↑ 来源', cls: 'rel-hierarchy' },
  { key: 'hierarchyDown', title: '纵深 · ↓ 延伸', cls: 'rel-hierarchy' },
  { key: 'derivePremise', title: '推演 · ← 承接自', cls: 'rel-derive' },
  { key: 'deriveConclusion', title: '推演 · → 推导出', cls: 'rel-derive' },
  { key: 'parallel', title: '平行 · ⇄ 平行', cls: 'rel-parallel' },
] as const

/**
 * 把某碎片的所有双向连接按三种关系明显分区，只显示对方碎片名称（可带短注）。
 * 点击名称跳转查看；`onRemove` 提供时保留「×」删除连线按钮。
 */
export function RelationLinks({
  ws,
  segmentId,
  links,
  onOpen,
  onRemove,
}: {
  ws: Workspace
  segmentId: string
  links?: Link[]
  onOpen?: (s: Segment) => void
  onRemove?: (a: string, b: string) => void
}) {
  const part = partitionSegmentLinks(ws, segmentId, links)
  const total =
    part.hierarchyUp.length +
    part.hierarchyDown.length +
    part.derivePremise.length +
    part.deriveConclusion.length +
    part.parallel.length
  if (!total) return null

  const renderItem = (link: Link) => {
    const other = ws.segments[link.a === segmentId ? link.b : link.a]
    if (!other) return null
    return (
      <div key={link.id ?? link.a + '→' + link.b} className="relation-item">
        <button type="button" className="relation-item-main" title={other.title} onClick={() => onOpen?.(other)}>
          <span className="relation-item-title">{other.title}</span>
          {link.label && <span className="relation-item-label">{link.label}</span>}
        </button>
        {onRemove && (
          <button
            type="button"
            className="relation-item-del"
            title="删除此关联"
            aria-label={'删除与' + other.title + '的关联'}
            onPointerDown={(e) => e.stopPropagation()}
            onMouseDown={(e) => e.stopPropagation()}
            onClick={(e) => {
              e.stopPropagation()
              onRemove(link.a, link.b)
            }}
          >
            <X size={12} />
          </button>
        )}
      </div>
    )
  }

  return (
    <div className="relation-links">
      {RELATION_GROUPS.map((group) => {
        const list = part[group.key]
        if (!list.length) return null
        return (
          <div key={group.key} className={'relation-group ' + group.cls}>
            <div className="relation-group-title">
              <i className="rel-dot" aria-hidden="true" />
              {group.title}
              <span>{list.length}</span>
            </div>
            {list.map(renderItem)}
          </div>
        )
      })}
    </div>
  )
}
export function Dialog({
  title,
  children,
  close,
  wide = false,
}: {
  title: string
  children: ReactNode
  close: () => void
  wide?: boolean
}) {
  const ref = useRef<HTMLDivElement>(null)
  useEffect(() => {
    const last = document.activeElement as HTMLElement | null
    const target = ref.current?.querySelector<HTMLElement>('input, textarea, button')
    target?.focus()
    const handle = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation()
        close()
      }
      if (e.key === 'Tab') {
        const all = Array.from(
          ref.current?.querySelectorAll<HTMLElement>(
            'button:not(:disabled), input, textarea, select, [tabindex="0"]',
          ) ?? [],
        )
        if (e.shiftKey && document.activeElement === all[0]) {
          e.preventDefault()
          all.at(-1)?.focus()
        }
        if (!e.shiftKey && document.activeElement === all.at(-1)) {
          e.preventDefault()
          all[0]?.focus()
        }
      }
    }
    document.addEventListener('keydown', handle)
    return () => {
      document.removeEventListener('keydown', handle)
      last?.focus()
    }
  }, [])
  return (
    <div
      className="modal-backdrop"
      onMouseDown={(e) => {
        if (e.currentTarget === e.target) close()
      }}
    >
      <div
        ref={ref}
        className={'dialog ' + (wide ? 'wide' : '')}
        role="dialog"
        aria-modal="true"
        aria-label={title}
      >
        <div className="panel-heading">
          <h2>{title}</h2>
          <IconButton label="关闭" onClick={close}>
            <X />
          </IconButton>
        </div>
        {children}
      </div>
    </div>
  )
}
