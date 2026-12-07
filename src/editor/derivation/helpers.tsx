/**
 * 公式推导 UI 辅助：状态类型、文本域自增高、KaTeX 渲染与槽位计算。
 *
 * 这些工具从 `DerivationOutliner.tsx` 提取，保持原行为与 DOM class 不变。
 */

import katex from 'katex'
import type { OutlineRow } from '../outline'
import type { ComplexSlots, WrapperStructure } from './types'
import { tokenizeLatexTerms } from './tokens'

export interface DragState {
  sourceRowId: string
  sourceTokenIndex: number
  raw: string
  sourceLatex: string
  isMultiCopy?: boolean
}

export interface ExtMenuState {
  rowId: string
  from: number
  to: number
  indices: number[]
  raw: string
  multi: boolean
  splittable: boolean
}

export type ChipEditState =
  | { mode: 'inline'; scope: 'row'; rowId: string; from: number; to: number; snapshot: string; inlineValue: string }
  | {
      mode: 'slot'
      scope: 'row'
      rowId: string
      from: number
      to: number
      snapshot: string
      inlineValue: string
      parsed: ComplexSlots
      slotValues: Record<string, string>
    }
  | {
      mode: 'inline'
      scope: 'wrapper'
      rowId: string
      wrapperTokenIndex: number
      from: number
      to: number
      snapshot: string
      inlineValue: string
      wrapper: WrapperStructure
    }
  | {
      mode: 'slot'
      scope: 'wrapper'
      rowId: string
      wrapperTokenIndex: number
      from: number
      to: number
      snapshot: string
      inlineValue: string
      parsed: ComplexSlots
      slotValues: Record<string, string>
      wrapper: WrapperStructure
    }
  | {
      mode: 'wrapper-shell'
      rowId: string
      wrapperTokenIndex: number
      snapshot: string
      wrapper: WrapperStructure
      slotValues: Record<string, string>
    }

export type WrapperFocusState = {
  rowId: string
  tokenIndex: number
  part: 'shell' | 'inner'
  innerIndices: number[]
  innerAnchor: number
  innerFocus: number
}

export function autoSize(el: HTMLTextAreaElement | null) {
  if (!el) return
  el.style.height = 'auto'
  el.style.height = Math.max(28, el.scrollHeight) + 'px'
}

export function ChipMath({ math }: { math: string }) {
  const html = katex.renderToString(math, {
    displayMode: false,
    throwOnError: false,
    strict: 'ignore',
    trust: false,
    maxSize: 30,
    maxExpand: 600,
  })
  return <span className="dv-chip-math" dangerouslySetInnerHTML={{ __html: html }} />
}

export function PreviewMath({ math }: { math: string }) {
  if (!math.trim()) return null
  const html = katex.renderToString(math, {
    displayMode: true,
    throwOnError: false,
    strict: 'ignore',
    trust: false,
    maxSize: 30,
    maxExpand: 600,
  })
  return <span className="dv-preview-math" dangerouslySetInnerHTML={{ __html: html }} />
}

export function rowKind(row: OutlineRow): 'formula' | 'text' {
  const t = row.text.trim()
  if (!t) return 'formula'
  return /^\s*(∎\s*)?\$\$/.test(t) ? 'formula' : 'text'
}

export function computeSlot(container: HTMLElement, latex: string, clientX: number): number {
  const parsed = tokenizeLatexTerms(latex)
  const tokens = parsed.tokens
  if (!parsed.canTokenize || !tokens.length) return 0
  const chips = container.querySelectorAll<HTMLElement>('.dv-chip')
  if (!chips.length) return tokens.length
  let slot = tokens.length
  for (let i = 0; i < chips.length; i++) {
    const rect = chips[i].getBoundingClientRect()
    if (clientX < rect.left + rect.width / 2) {
      slot = i
      break
    }
  }
  return Math.min(slot, tokens.length)
}
