import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { Scan, Undo2, ExternalLink, BookOpen } from 'lucide-react'
import type { FormulaAttachment } from '../core'
import { assetBlob, readLocalAsset } from './assets'

/** 读取本地资源并转为 object URL（供弹窗原图对照）。 */
function useAssetImage(path: string): string | undefined {
  const [url, setUrl] = useState<string>()
  useEffect(() => {
    let disposed = false
    let created = ''
    readLocalAsset(path)
      .then((bytes) => {
        if (disposed) return
        created = URL.createObjectURL(assetBlob(bytes, path))
        setUrl(created)
      })
      .catch(() => {
        if (!disposed) setUrl(undefined)
      })
    return () => {
      disposed = true
      if (created) URL.revokeObjectURL(created)
    }
  }, [path])
  return url
}

/** image 模式角落水墨微标：pending / ready / failed。 */
export function FormulaCornerBadge({
  attachment,
  onPromote,
  onRetry,
}: {
  attachment: FormulaAttachment
  onPromote?: (id: string) => void
  onRetry?: (id: string) => void
}) {
  if (typeof window !== 'undefined' && !window.desktop) return null
  if (attachment.ocrStatus === 'pending') {
    return (
      <span className="en-formula-badge is-pending" title="识别中…" aria-label="公式识别中">
        <i />
      </span>
    )
  }
  if (attachment.ocrStatus === 'ready') {
    return (
      <button
        type="button"
        className="en-formula-badge is-ready"
        title="一键转正为 LaTeX"
        onPointerDown={(e) => e.stopPropagation()}
        onMouseDown={(e) => e.stopPropagation()}
        onClick={(e) => {
          e.stopPropagation()
          onPromote?.(attachment.id)
        }}
      >
        <SigmaBadge tag={attachment.equationTag} />
      </button>
    )
  }
  return (
    <button
      type="button"
      className="en-formula-badge is-failed"
      title="保持原图（点击重试）"
      onPointerDown={(e) => e.stopPropagation()}
      onMouseDown={(e) => e.stopPropagation()}
      onClick={(e) => {
        e.stopPropagation()
        onRetry?.(attachment.id)
      }}
    >
      <i />
    </button>
  )
}

function SigmaBadge({ tag }: { tag?: string }) {
  if (tag) {
    return (
      <span className="en-formula-badge-inner">
        <Scan size={11} />
        转正
        <em className="en-formula-badge-tag">{tag}</em>
      </span>
    )
  }
  return (
    <span className="en-formula-badge-inner">
      <Scan size={11} />
      转正
    </span>
  )
}

/** latex 模式悬停对照浮窗：原图对照 + 切回原图 / 编辑 LaTeX / 回溯 PDF。 */
export function FormulaLatexPopover({
  attachment,
  anchor,
  onRevert,
  onEditLatex,
  onOpenSource,
  onEnter,
  onLeave,
}: {
  attachment: FormulaAttachment
  anchor: DOMRect
  onRevert?: (id: string) => void
  onEditLatex?: (attachment: FormulaAttachment) => void
  onOpenSource?: (attachment: FormulaAttachment) => void
  onEnter?: () => void
  onLeave?: () => void
}) {
  const ref = useRef<HTMLDivElement>(null)
  const [pos, setPos] = useState<{ left: number; top: number } | null>(null)
  const image = useAssetImage(attachment.cropAsset)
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
  }, [anchor.bottom, anchor.left, anchor.top])
  return createPortal(
    <div
      ref={ref}
      className="formula-latex-popover"
      role="tooltip"
      style={pos ? { left: pos.left, top: pos.top } : { left: anchor.left, top: anchor.bottom + 8 }}
      onMouseEnter={onEnter}
      onMouseLeave={onLeave}
    >
      <div className="flp-head">
        <span className="flp-title">公式对照</span>
        {attachment.equationTag && <span className="flp-tag">{attachment.equationTag}</span>}
      </div>
      <div className="flp-body">
        {image ? (
          <img src={image} alt="公式原图对照" draggable={false} />
        ) : (
          <span className="flp-loading">正在读取原图…</span>
        )}
      </div>
      <div className="flp-actions">
        <button type="button" onPointerDown={(e) => e.stopPropagation()} onMouseDown={(e) => e.stopPropagation()} onClick={() => onRevert?.(attachment.id)}>
          <Undo2 size={12} />
          切回原图
        </button>
        <button type="button" onPointerDown={(e) => e.stopPropagation()} onMouseDown={(e) => e.stopPropagation()} onClick={() => onEditLatex?.(attachment)}>
          <ExternalLink size={12} />
          编辑 LaTeX
        </button>
        <button type="button" onPointerDown={(e) => e.stopPropagation()} onMouseDown={(e) => e.stopPropagation()} onClick={() => onOpenSource?.(attachment)}>
          <BookOpen size={12} />
          回溯 PDF
        </button>
      </div>
    </div>,
    document.body,
  )
}

/** 悬停 latex 公式时托管浮窗（160ms 离开防抖）。 */
export function FormulaLatexHover({
  attachment,
  onRevert,
  onEditLatex,
  onOpenSource,
  children,
}: {
  attachment: FormulaAttachment
  onRevert?: (id: string) => void
  onEditLatex?: (attachment: FormulaAttachment) => void
  onOpenSource?: (attachment: FormulaAttachment) => void
  children: ReactNode
}) {
  const [anchor, setAnchor] = useState<DOMRect | null>(null)
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  useEffect(() => () => {
    if (timer.current) clearTimeout(timer.current)
  }, [])
  const enter = (el: HTMLElement) => {
    if (timer.current) clearTimeout(timer.current)
    setAnchor(el.getBoundingClientRect())
  }
  const scheduleLeave = () => {
    if (timer.current) clearTimeout(timer.current)
    timer.current = setTimeout(() => setAnchor(null), 160)
  }
  return (
    <span
      className="en-formula-latex-anchor"
      onMouseEnter={(e) => enter(e.currentTarget)}
      onMouseLeave={scheduleLeave}
    >
      {children}
      {anchor && (
        <FormulaLatexPopover
          attachment={attachment}
          anchor={anchor}
          onRevert={onRevert}
          onEditLatex={onEditLatex}
          onOpenSource={onOpenSource}
          onEnter={() => {
            if (timer.current) clearTimeout(timer.current)
          }}
          onLeave={scheduleLeave}
        />
      )}
    </span>
  )
}
