/**
 * 推导行编解码与续推（零 DOM 依赖）。
 *
 * 负责把 Markdown 行与 `DerivationRowData` 相互转换，并从上一行提取可续推表达式。
 */

import type { DerivationRowData } from './types'
import { tokensToLatex } from './scan'
import { tokenizeLatexTerms } from './tokens'

/**
 * 沿用上一行续推：有顶层 `=` 时取最后一个 `=` 右侧表达式并前缀 `= `；
 * 无 `=` 时复用整行表达式前缀 `= `。
 */
export function buildContinuationLatex(sourceLatex: string): string {
  const s = sourceLatex.trim()
  if (!s) return ''
  const parsed = tokenizeLatexTerms(s)
  if (parsed.canTokenize && parsed.tokens.length) {
    let lastEq = -1
    for (let i = 0; i < parsed.tokens.length; i++) {
      const t = parsed.tokens[i]
      if (t.kind === 'op' && t.raw === '=') lastEq = i
    }
    if (lastEq >= 0) {
      const rhs = tokensToLatex(parsed.tokens.slice(lastEq + 1))
      return rhs ? '= ' + rhs : '= '
    }
  }
  return '= ' + s
}

/** 解析一行 Markdown 为推导步骤数据（容忍缺省 `$$` 的纯文本行）。 */
export function parseDerivationRow(text: string): DerivationRowData {
  let s = (text ?? '').trim()
  let done = false
  if (s.startsWith('∎')) {
    done = true
    s = s.slice(1).trimStart()
  }
  if (s.startsWith('$$')) {
    const close = s.indexOf('$$', 2)
    if (close >= 0) {
      const latex = s.slice(2, close).trim()
      let remainder = s.slice(close + 2).trimStart()
      let note: string | undefined
      if (remainder.startsWith('//')) note = remainder.slice(2).trim() || undefined
      else if (remainder.includes('//')) note = remainder.slice(remainder.indexOf('//') + 2).trim() || undefined
      return { latex, note, done }
    }
  }
  return { latex: s, note: undefined, done }
}

/** 把推导步骤数据编码为标准 Markdown 行（兼容现有 outline 编解码与外部编辑器）。 */
export function formatDerivationRow(data: DerivationRowData): string {
  const math = '$$' + (data.latex ?? '').trim() + '$$'
  const note = data.note?.trim() ? ' // ' + data.note.trim() : ''
  return (data.done ? '∎ ' : '') + math + note
}
