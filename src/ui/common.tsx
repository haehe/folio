import { AlignLeft, FileImage, Quote, Sigma, X } from 'lucide-react'
import { useEffect, useRef, type ButtonHTMLAttributes, type ReactNode } from 'react'
import type { ContentKind } from '../core/model'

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
