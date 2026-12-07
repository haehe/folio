/**
 * 项级代数操作：插入 / 移动 / 删除 / 替换运算符 / 施加数学算子（零 DOM 依赖）。
 *
 * 所有函数都只返回新的合法 LaTeX 字符串，绝不原地修改输入。
 */

import type { InsertOptions, MathOpKind, TermToken } from './types'
import { isSimpleAtom, stripSign, tokensToLatex } from './scan'
import { mergeTokenRange, replaceTokenRange, tokenizeLatexTerms } from './tokens'

/**
 * 把拖拽的项插入目标公式的任意槽位（行首 / 项之间 / 等号左右 / 行尾 / 空行）。
 *
 * `insertIndex` 为 token 之间的槽位索引（0..tokens.length）。目标为空时直接返回
 * 拖拽项；两项之间未显式传运算符时自动补 `+`（`flipSign` 时按原符号切换 `+`/`-`）。
 */
export function insertTermIntoLatex(
  targetLatex: string,
  draggedTerm: string,
  insertIndex: number,
  opts: InsertOptions = {},
): string {
  const { sign, body } = stripSign(draggedTerm)
  const flip = opts.flipSign ?? false
  const signChar: '+' | '-' = flip ? (sign === '+' ? '-' : '+') : sign
  const target = targetLatex.trim()
  if (!target) {
    return (signChar === '-' ? '-' : '') + body
  }

  const parsed = tokenizeLatexTerms(target)
  if (!parsed.canTokenize) {
    // 多行 / 环境公式：优雅回退为行尾追加（不自动补 +）。
    const op = opts.operator
    return op ? target + ' ' + op + ' ' + body : target + ' ' + (signChar === '-' ? '-' : '') + body
  }

  const tokens = parsed.tokens
  const idx = Math.max(0, Math.min(insertIndex, tokens.length))
  const before = tokens.slice(0, idx)
  const after = tokens.slice(idx)
  const prevIsTerm = before.length > 0 && before[before.length - 1].kind === 'term'
  const nextIsTerm = after.length > 0 && after[0].kind === 'term'
  // 仅当显式传入运算符、或 Alt 跨等号触发 flipSign 时才带运算符；否则直接用空格并置拼接。
  const useOperator = (opts.operator !== undefined && opts.operator !== '') || flip

  const parts: string[] = []
  const left = tokensToLatex(before)
  if (left) parts.push(left)
  if (useOperator) {
    const operator = opts.operator ?? signChar
    if (prevIsTerm) parts.push(operator)
    parts.push((!prevIsTerm && signChar === '-' ? '-' : '') + body)
    if (nextIsTerm) parts.push(operator)
  } else {
    parts.push((signChar === '-' ? '-' : '') + body)
  }
  const right = tokensToLatex(after)
  if (right) parts.push(right)
  return sanitizeLatex(parts.join(' '))
}

type DeriveItem =
  | { kind: 'term'; sign: '+' | '-'; body: string; tokenStart: number; tokenEnd: number }
  | { kind: 'sep'; raw: string; tokenStart: number; tokenEnd: number }

/** 把 token 列表折叠为「带符号项 + 结构运算符」的规范序列（`+`/`-` 并入其后的项）。 */
function toItems(tokens: TermToken[]): DeriveItem[] {
  const items: DeriveItem[] = []
  let pendingSign: '+' | '-' = '+'
  let signStart = -1
  for (let i = 0; i < tokens.length; i++) {
    const t = tokens[i]
    if (t.kind === 'op') {
      if (t.raw === '+' || t.raw === '-') {
        if (signStart < 0) signStart = i
        pendingSign = t.raw as '+' | '-'
        continue
      }
      items.push({ kind: 'sep', raw: t.raw, tokenStart: i, tokenEnd: i })
      pendingSign = '+'
      signStart = -1
      continue
    }
    const e = stripSign(t.raw)
    const sign: '+' | '-' = (pendingSign === '-') !== (e.sign === '-') ? '-' : '+'
    items.push({ kind: 'term', sign, body: e.body, tokenStart: signStart >= 0 ? signStart : i, tokenEnd: i })
    pendingSign = '+'
    signStart = -1
  }
  return items
}

/** 把规范序列序列化为干净合法的单行 LaTeX（无悬空运算符、等号后不出现多余 `+`）。 */
function serializeItems(items: DeriveItem[]): string {
  let out = ''
  let started = false
  let prevIsTerm = false
  for (const item of items) {
    if (item.kind === 'sep') {
      out += (out ? ' ' : '') + item.raw
      started = true
      prevIsTerm = false
      continue
    }
    if (!started || !prevIsTerm) {
      out += (out ? ' ' : '') + (item.sign === '-' ? '-' + item.body : item.body)
    } else {
      out += ' ' + item.sign + ' ' + item.body
    }
    started = true
    prevIsTerm = true
  }
  return out
}

/** 计算 token 槽位（0..tokens.length）在规范序列间隙中的位置（0..items.length）。 */
function itemGapForSlot(items: DeriveItem[], slot: number): number {
  let gap = 0
  for (const item of items) {
    if (item.tokenEnd < slot) {
      gap++
      continue
    }
    if (item.tokenStart < slot) gap++
    break
  }
  return gap
}

/**
 * 同行拖拽：把 `fromTokenIndex` 处的项移动到 `targetSlot` 槽位（重排，不复制）。
 *
 * 加减号随项移动并清理悬空运算符；跨过顶层 `=` 时自动变号；移空的一侧补 `0`；
 * 落点紧贴原项左右时保持不变。
 */
export function moveTermInLatex(
  latex: string,
  fromTokenIndex: number,
  targetSlot: number,
  opts: { flipSign?: boolean } = {},
): string {
  const src = latex.trim()
  if (!src) return src
  const parsed = tokenizeLatexTerms(src)
  if (!parsed.canTokenize || !parsed.tokens.length) return src
  const tokens = parsed.tokens
  if (tokens[fromTokenIndex]?.kind !== 'term') return src

  // 纯乘积项（无任何运算符）：简单移动并保持并置，绝不引入 `+`。
  if (!tokens.some((t) => t.kind === 'op')) {
    const slot = Math.max(0, Math.min(targetSlot, tokens.length))
    if (slot === fromTokenIndex || slot === fromTokenIndex + 1) return src
    const rest = tokens.filter((_, i) => i !== fromTokenIndex)
    let insertAt = slot <= fromTokenIndex ? slot : slot - 1
    insertAt = Math.max(0, Math.min(rest.length, insertAt))
    rest.splice(insertAt, 0, tokens[fromTokenIndex])
    return sanitizeLatex(tokensToLatex(rest))
  }

  const items = toItems(tokens)
  const itemIdx = items.findIndex((it) => it.kind === 'term' && it.tokenEnd === fromTokenIndex)
  if (itemIdx < 0) return src
  const moved = items[itemIdx] as Extract<DeriveItem, { kind: 'term' }>

  const slot = Math.max(0, Math.min(targetSlot, tokens.length))
  const origSlot = itemGapForSlot(items, slot)
  if (origSlot === itemIdx || origSlot === itemIdx + 1) return src

  const eqIdx = items.findIndex((it) => it.kind === 'sep' && it.raw === '=')
  const cross = eqIdx >= 0 && (itemIdx < eqIdx) !== (origSlot <= eqIdx)
  const flip = cross || opts.flipSign === true
  const sign: '+' | '-' = flip ? (moved.sign === '-' ? '+' : '-') : moved.sign

  const rest = items.filter((_, j) => j !== itemIdx)
  let insertAt = origSlot <= itemIdx ? origSlot : origSlot - 1
  insertAt = Math.max(0, Math.min(rest.length, insertAt))
  rest.splice(insertAt, 0, { kind: 'term', sign, body: moved.body, tokenStart: -1, tokenEnd: -1 })

  const eqPos = rest.findIndex((it) => it.kind === 'sep' && it.raw === '=')
  if (eqPos >= 0) {
    const leftHasTerm = rest.slice(0, eqPos).some((it) => it.kind === 'term')
    const rightHasTerm = rest.slice(eqPos + 1).some((it) => it.kind === 'term')
    const zero: DeriveItem = { kind: 'term', sign: '+', body: '0', tokenStart: -1, tokenEnd: -1 }
    if (!leftHasTerm) rest.splice(0, 0, zero)
    if (!rightHasTerm) rest.push(zero)
  }

  return sanitizeLatex(serializeItems(rest))
}

/** 判断拖拽是否跨过顶层 `=`（配合 Alt 键实现移项变号）。 */
export function isCrossEqualsDrop(
  sourceLatex: string,
  sourceTokenIndex: number,
  targetLatex: string,
  targetSlotIndex: number,
): boolean {
  const a = tokenizeLatexTerms(sourceLatex)
  const b = tokenizeLatexTerms(targetLatex)
  if (!a.canTokenize || !b.canTokenize) return false
  const eqA = a.tokens.findIndex((t) => t.kind === 'op' && t.raw === '=')
  const eqB = b.tokens.findIndex((t) => t.kind === 'op' && t.raw === '=')
  if (eqA < 0 || eqB < 0) return false
  const sourceSide = sourceTokenIndex < eqA ? 0 : 1
  const targetSide = targetSlotIndex <= eqB ? 0 : 1
  return sourceSide !== targetSide
}

/** 把第 `opIndex` 个运算符替换为 `+`/`-`/`\cdot`/`=`/`\le`/`\ge`/`\Rightarrow` 等；`div` 合并左右项为分式。 */
export function replaceOperatorAt(latex: string, opIndex: number, op: string): string {
  const parsed = tokenizeLatexTerms(latex)
  if (!parsed.canTokenize || !parsed.tokens.length) return latex
  const tokens = parsed.tokens
  if (tokens[opIndex]?.kind !== 'op') return latex
  if (op === 'div') {
    const left = tokens[opIndex - 1]
    const right = tokens[opIndex + 1]
    if (left?.kind === 'term' && right?.kind === 'term') {
      return replaceTokenRange(latex, opIndex - 1, opIndex + 1, `\\frac{${left.raw}}{${right.raw}}`)
    }
    return replaceTokenRange(latex, opIndex, opIndex, '\\div')
  }
  return replaceTokenRange(latex, opIndex, opIndex, op)
}

/** 对选中的项（或打包范围）T 施加数学算子：包裹（积分/求导/偏导/开方/平方/变分子）或连接符号。 */
export function applyMathOperatorToTerm(latex: string, fromIdx: number, toIdx: number, kind: MathOpKind): string {
  const parsed = tokenizeLatexTerms(latex)
  if (!parsed.canTokenize || !parsed.tokens.length) return latex
  const tokens = parsed.tokens
  const a = Math.max(0, Math.min(fromIdx, toIdx))
  const b = Math.min(tokens.length - 1, Math.max(fromIdx, toIdx))
  if (a > b) return latex

  const selected = tokens.slice(a, b + 1)
  if (!selected.some((t) => t.kind === 'term')) return latex
  const T = selected.length === 1 ? selected[0].raw : mergeTokenRange(tokens, a, b)
  const simple = tokenizeLatexTerms(T).tokens.length === 1
  const wrap = simple ? `(${T})` : `\\left(${T}\\right)`

  switch (kind) {
    case 'int':
      return replaceTokenRange(latex, a, b, `\\int ${T}\\,dx`)
    case 'deriv':
      return replaceTokenRange(latex, a, b, `\\frac{d}{dx}${wrap}`)
    case 'pderiv':
      return replaceTokenRange(latex, a, b, `\\frac{\\partial}{\\partial x}(${T})`)
    case 'sqrt':
      return replaceTokenRange(latex, a, b, `\\sqrt{${T}}`)
    case 'pow2':
      return replaceTokenRange(latex, a, b, isSimpleAtom(T) ? `${T}^2` : `(${T})^2`)
    case 'div': {
      const left = tokens[a - 1]
      if (left && left.kind === 'term') {
        return replaceTokenRange(latex, a - 1, b, `\\frac{${left.raw}}{${T}}`)
      }
      return replaceTokenRange(latex, a, b, `\\frac{${T}}{1}`)
    }
    case 'add':
    case 'sub':
    case 'mul':
    case 'eq': {
      const op = kind === 'add' ? '+' : kind === 'sub' ? '-' : kind === 'mul' ? '\\cdot' : '='
      const after = tokens[b + 1]
      if (after && after.kind === 'op') return replaceTokenRange(latex, b + 1, b + 1, op)
      const next = [...tokens]
      next.splice(b + 1, 0, { id: 'o_ins', kind: 'op', raw: op })
      return tokensToLatex(next)
    }
  }
}

/** 用扩展算子模板包裹 / 变换选中项：模板中的 `$1` 为选中项 LaTeX 占位符。 */
export function applyOperatorTemplate(latex: string, fromIdx: number, toIdx: number, template: string): string {
  const parsed = tokenizeLatexTerms(latex)
  if (!parsed.canTokenize || !parsed.tokens.length) return latex
  const tokens = parsed.tokens
  const a = Math.max(0, Math.min(fromIdx, toIdx))
  const b = Math.min(tokens.length - 1, Math.max(fromIdx, toIdx))
  if (a > b) return latex

  const selected = tokens.slice(a, b + 1)
  if (!selected.some((t) => t.kind === 'term')) return latex
  const T = selected.length === 1 ? selected[0].raw : mergeTokenRange(tokens, a, b)
  // 平方模板对“简单原子”自动简化为 `T^2`，避免 `x^2^2` 这类歧义。
  const replacement = template === '($1)^2' && isSimpleAtom(T) ? `${T}^2` : template.replaceAll('$1', T)
  return replaceTokenRange(latex, a, b, replacement)
}

/** 清理相邻的二元运算符（保留后输入的那个），剥除项前缀多余 `+`，返回合法 LaTeX。 */
export function sanitizeOperatorSequence(tokens: TermToken[]): string {
  const cleaned: TermToken[] = []
  for (const t of tokens) {
    if (t.kind === 'term') {
      cleaned.push({ ...t, raw: t.raw.trim().replace(/^\+/, '').trim() })
      continue
    }
    const prev = cleaned[cleaned.length - 1]
    if (prev && prev.kind === 'op') {
      const a = prev.raw
      const b = t.raw
      let merged = b
      if (a === '=' && b === '+') merged = '='
      else if (b === '+' && (a === '+' || a === '-')) merged = a
      else if (a === '-' && b === '-') merged = '+'
      cleaned[cleaned.length - 1] = { ...prev, raw: merged }
      continue
    }
    cleaned.push(t)
  }
  if (cleaned[0]?.kind === 'op' && cleaned[0].raw === '+') cleaned.shift()
  return tokensToLatex(cleaned)
}

/** 对整个 LaTeX 结果做一次 tokenize + sanitize（清理 `+ +` / 前导 `+`）。 */
export function sanitizeLatex(latex: string): string {
  const parsed = tokenizeLatexTerms(latex)
  return parsed.canTokenize ? sanitizeOperatorSequence(parsed.tokens) : latex
}

/**
 * 在项后插入一个二元运算符：若其后已存在运算符则直接替换，绝不堆叠出 `+ *`、`+ +`。
 */
export function applyBinaryOpAfterTerm(latex: string, termEndIdx: number, op: string): string {
  const parsed = tokenizeLatexTerms(latex)
  if (!parsed.canTokenize || !parsed.tokens.length) return latex
  const tokens = parsed.tokens
  if (tokens[termEndIdx]?.kind !== 'term') return latex
  const after = tokens[termEndIdx + 1]
  if (after && after.kind === 'op') {
    return replaceTokenRange(latex, termEndIdx + 1, termEndIdx + 1, op)
  }
  const next = [...tokens]
  next.splice(termEndIdx + 1, 0, { id: 'o_bin', kind: 'op', raw: op })
  return sanitizeOperatorSequence(next)
}
