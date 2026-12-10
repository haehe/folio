/**
 * 公式推导 UI 辅助：状态类型、文本域自增高、KaTeX 渲染与槽位计算。
 *
 * 这些工具从 `DerivationOutliner.tsx` 提取，保持原行为与 DOM class 不变。
 */

import katex from 'katex'
import type { OutlineRow } from '../outline'
import type { ComplexSlots, WrapperStructure } from './types'
import { tokenizeLatexTerms } from './tokens'
import { isWholeLineFormula } from './rows'

export interface DragState {
  sourceRowId: string
  sourceTokenIndex: number
  raw: string
  sourceLatex: string
  isMultiCopy?: boolean
  /** 从分式分子/分母拖出子项时的标记。 */
  fracPart?: 'num' | 'den'
  /** 被拖出子项在分子/分母内部的 token 索引。 */
  fracSubTokenIndex?: number
  /** 从角标上标/下标拖出子项时的标记。 */
  scriptPart?: 'sup' | 'sub'
  /** 被拖出子项在上标/下标内部的 token 索引。 */
  scriptSubTokenIndex?: number
}

export interface ExtMenuState {
  rowId: string
  from: number
  to: number
  indices: number[]
  raw: string
  multi: boolean
  splittable: boolean
  /** 选中位于分式/角标子项内部时的写回目标（非行级选区）。 */
  sub?: SubTarget
}

/** 分式分子/分母 或 角标上标/下标 的统一子项选中目标（供就地编辑 / 操作胶囊写回）。 */
export interface SubTarget {
  tokenIndex: number
  part: 'num' | 'den' | 'sup' | 'sub'
  body: string
  rebuild: (body: string) => string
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
  | {
      mode: 'inline'
      scope: 'frac'
      rowId: string
      tokenIndex: number
      part: 'num' | 'den'
      from: number
      to: number
      snapshot: string
      inlineValue: string
      fracRaw: string
    }
  | {
      mode: 'slot'
      scope: 'frac'
      rowId: string
      tokenIndex: number
      snapshot: string
      inlineValue: string
      parsed: ComplexSlots
      slotValues: Record<string, string>
    }
  | {
      mode: 'inline'
      scope: 'script'
      rowId: string
      tokenIndex: number
      part: 'sup' | 'sub'
      from: number
      to: number
      snapshot: string
      inlineValue: string
      scriptRaw: string
    }
  | {
      mode: 'slot'
      scope: 'script'
      rowId: string
      tokenIndex: number
      snapshot: string
      inlineValue: string
      parsed: ComplexSlots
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

/** 分式分子/分母内部子项选中态（独立于 wrapper 下钻）。 */
export interface FracFocusState {
  rowId: string
  tokenIndex: number
  part: 'num' | 'den'
  indices: number[]
}

/** 角标上标/下标内部子项选中态（与分子/分母子项享受同一套选中/编辑/操作逻辑）。 */
export interface ScriptFocusState {
  rowId: string
  tokenIndex: number
  part: 'sup' | 'sub'
  indices: number[]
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
  return isWholeLineFormula(t) ? 'formula' : 'text'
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
