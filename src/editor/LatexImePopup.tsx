/**
 * `\` LaTeX 实时候选视口级浮窗。
 *
 * 通过 `createPortal` 渲染到 `document.body`（`position: fixed; z-index: 9999`），
 * 不被抽屉或卡片的 overflow/isolation 裁切；按光标屏幕位置定位并防视口边缘溢出。
 */

import { useLayoutEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import katex from 'katex'
import type { LatexImeCandidate } from './latexIme'

export interface LatexImePopupProps {
  anchor: { left: number; top: number }
  candidates: LatexImeCandidate[]
  activeIndex: number
  onPick: (candidate: LatexImeCandidate, index: number) => void
  onHover: (index: number) => void
}

export function LatexImePopup({ anchor, candidates, activeIndex, onPick, onHover }: LatexImePopupProps) {
  const ref = useRef<HTMLDivElement>(null)
  const [pos, setPos] = useState<{ left: number; top: number } | null>(null)

  useLayoutEffect(() => {
    const el = ref.current
    if (!el) return
    const update = () => {
      const margin = 8
      const w = el.offsetWidth
      const h = el.offsetHeight
      const vw = window.innerWidth
      const vh = window.innerHeight
      const left = Math.max(margin, Math.min(anchor.left, vw - w - margin))
      let top = anchor.top + 6
      if (top + h > vh - margin) top = anchor.top - h - 6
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
  }, [anchor.left, anchor.top])

  return createPortal(
    <div
      ref={ref}
      className="latex-ime-popup"
      role="listbox"
      aria-label="LaTeX 命令候选"
      style={pos ?? { left: anchor.left, top: anchor.top + 6 }}
    >
      {candidates.map((candidate, index) => {
        const html = katex.renderToString(candidate.preview ?? candidate.template, {
          displayMode: false,
          throwOnError: false,
          strict: 'ignore',
          trust: false,
          maxSize: 20,
          maxExpand: 500,
        })
        return (
          <button
            key={candidate.command}
            type="button"
            role="option"
            aria-selected={index === activeIndex}
            className={'latex-ime-item' + (index === activeIndex ? ' is-active' : '')}
            onMouseDown={(ev) => ev.preventDefault()}
            onMouseEnter={() => onHover(index)}
            onClick={() => onPick(candidate, index)}
          >
            <span className="latex-ime-preview" dangerouslySetInnerHTML={{ __html: html }} />
            <span className="latex-ime-body">
              <code className="latex-ime-template">{candidate.template}</code>
              <span className="latex-ime-name">{candidate.name}</span>
            </span>
            {index < 9 && <kbd className="latex-ime-key">{index + 1}</kbd>}
          </button>
        )
      })}
    </div>,
    document.body,
  )
}

/** 计算文本域光标所在位置的屏幕坐标（位于光标行下方），用于浮窗定位。 */
export function caretViewportRect(el: HTMLTextAreaElement): { left: number; top: number } {
  const caret = el.selectionStart ?? el.value.length
  const rect = el.getBoundingClientRect()
  const style = window.getComputedStyle(el)
  const mirror = document.createElement('div')
  mirror.style.cssText = [
    'position:absolute',
    'left:-9999px',
    'top:-9999px',
    'visibility:hidden',
    'white-space:pre-wrap',
    'overflow-wrap:break-word',
    'word-break:break-word',
    'overflow:hidden',
    `width:${el.clientWidth}px`,
    `box-sizing:${style.boxSizing}`,
    `font:${style.font}`,
    `font-kerning:${style.fontKerning}`,
    `font-stretch:${style.fontStretch}`,
    `font-variant:${style.fontVariant}`,
    `letter-spacing:${style.letterSpacing}`,
    `line-height:${style.lineHeight}`,
    `tab-size:${style.tabSize}`,
    `text-indent:${style.textIndent}`,
    `text-transform:${style.textTransform}`,
    `text-rendering:${style.textRendering}`,
    `padding:${style.padding}`,
    'border:0',
  ].join(';')
  mirror.textContent = el.value.slice(0, caret)
  const marker = document.createElement('span')
  marker.textContent = '\u200b'
  mirror.appendChild(marker)
  document.body.appendChild(mirror)
  const mirrorRect = mirror.getBoundingClientRect()
  const markerRect = marker.getBoundingClientRect()
  document.body.removeChild(mirror)

  const padLeft = parseFloat(style.paddingLeft) || 0
  const borderLeft = parseFloat(style.borderLeftWidth) || 0
  const borderTop = parseFloat(style.borderTopWidth) || 0
  const fontSize = parseFloat(style.fontSize) || 14
  const lineHeight = parseFloat(style.lineHeight) || fontSize * 1.2
  const left = rect.left + borderLeft + (markerRect.left - mirrorRect.left) - el.scrollLeft
  const top = rect.top + borderTop + (markerRect.top - mirrorRect.top) - el.scrollTop + lineHeight
  return { left: Math.max(rect.left + borderLeft + padLeft, left), top }
}
