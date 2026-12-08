import { useState } from 'react'
import { Link2, X } from 'lucide-react'
import type { RowRefResolution } from '../core'
import { MarkdownContent } from './MarkdownContent'

/** 行级溯源徽标：行末克制的 `← 来源 · L行号`，悬停预览、点击跳转、× 解除。 */
export function RowRefBadge({
  badge,
  onOpen,
  onRemove,
}: {
  badge: RowRefResolution
  onOpen: (segmentId: string, line?: number) => void
  onRemove: (refId: string) => void
}) {
  const [hover, setHover] = useState(false)
  const label = badge.sourceWholeCard
    ? `← ${badge.sourceTitle}`
    : `← ${badge.sourceTitle} · L${(badge.sourceLine ?? 0) + 1}`
  return (
    <span
      className="row-ref-badge"
      onPointerDown={(e) => e.stopPropagation()}
      onMouseDown={(e) => e.stopPropagation()}
      onClick={(e) => e.stopPropagation()}
      onMouseEnter={() => setHover(true)}
      onMouseLeave={() => setHover(false)}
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
      {hover && (
        <span className="row-ref-preview">
          <MarkdownContent text={badge.sourcePreview} />
        </span>
      )}
    </span>
  )
}
