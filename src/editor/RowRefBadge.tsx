import { Link2, X } from 'lucide-react'
import { DEFAULT_ROW_REF_CONTEXT_LINES, type RowRefResolution } from '../core'
import { RowRefContextPopover, useRowRefPopover } from './MarkdownContent'

/** 行级溯源徽标：行末克制的 `← 来源 · L行号`，悬停浮现上下文小窗、点击跳转、× 解除。 */
export function RowRefBadge({
  badge,
  onOpen,
  onRemove,
  rowRefContextLines = DEFAULT_ROW_REF_CONTEXT_LINES,
}: {
  badge: RowRefResolution
  onOpen: (segmentId: string, line?: number) => void
  onRemove: (refId: string) => void
  rowRefContextLines?: number
}) {
  const pop = useRowRefPopover()
  const label = badge.sourceWholeCard
    ? `← ${badge.sourceTitle}`
    : `← ${badge.sourceTitle} · L${(badge.sourceLine ?? 0) + 1}`
  return (
    <>
      <span
        className="row-ref-badge"
        onPointerDown={(e) => e.stopPropagation()}
        onMouseDown={(e) => e.stopPropagation()}
        onClick={(e) => e.stopPropagation()}
        onMouseEnter={(e) => pop.enter(badge, e.currentTarget)}
        onMouseLeave={pop.scheduleLeave}
      >
        <button
          className="row-ref-main"
          title="跳转并高亮来源行"
          onPointerDown={(e) => e.stopPropagation()}
          onMouseDown={(e) => e.stopPropagation()}
          onClick={(e) => {
            e.stopPropagation()
            onOpen(badge.sourceSegmentId, badge.sourceLine)
          }}
        >
          <Link2 size={11} />
          {label}
        </button>
        <button
          className="row-ref-del"
          title="解除此行关联"
          onPointerDown={(e) => e.stopPropagation()}
          onMouseDown={(e) => e.stopPropagation()}
          onClick={(e) => {
            e.stopPropagation()
            onRemove(badge.refId)
          }}
        >
          <X size={10} />
        </button>
      </span>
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
