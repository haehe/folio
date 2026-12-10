/**
 * 项级代数操作：插入 / 移动 / 删除 / 替换运算符 / 施加数学算子（零 DOM 依赖）。
 *
 * 所有函数都只返回新的合法 LaTeX 字符串，绝不原地修改输入。
 */

import type { InsertOptions, MathOpKind, TermToken } from './types'
import {
  isSimpleAtom,
  readCommand,
  scriptArg,
  skipSpace,
  splitFrac,
  stripOuterDelims,
  stripSign,
  tokensToLatex,
} from './scan'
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

/**
 * 清理相邻的二元运算符（保留后输入的那个），剥除项前缀多余 `+`，返回合法 LaTeX。
 *
 * 结构不变量：任意两个相邻的顶层 `term` 之间必须存在显式运算符，绝不能裸粘。
 * 因此当相邻两个 `term` 之间没有任何 `op` 时，自动补入乘积运算符 `\cdot`
 * （顶层空格并置在引擎中语义为隐式乘法，显式化后保证每个运算符槽位可点击切换）。
 */
export function sanitizeOperatorSequence(tokens: TermToken[]): string {
  const cleaned: TermToken[] = []
  for (const t of tokens) {
    if (t.kind === 'term') {
      const prev = cleaned[cleaned.length - 1]
      if (prev && prev.kind === 'term') cleaned.push({ id: 'o_mul', kind: 'op', raw: '\\cdot' })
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

/** 把选中的单个或多个连续行项整体包裹为 `\left( ... \right)`（`(` 加括号分组）。 */
export function wrapRangeInParens(latex: string, fromIdx: number, toIdx: number): string {
  const parsed = tokenizeLatexTerms(latex)
  if (!parsed.canTokenize || !parsed.tokens.length) return latex
  const tokens = parsed.tokens
  const a = Math.max(0, Math.min(fromIdx, toIdx))
  const b = Math.min(tokens.length - 1, Math.max(fromIdx, toIdx))
  if (a > b) return latex
  const selected = tokens.slice(a, b + 1)
  if (!selected.some((t) => t.kind === 'term')) return latex
  const inner = selected.map((t) => t.raw).join(' ')
  return replaceTokenRange(latex, a, b, `\\left( ${inner} \\right)`)
}

/**
 * 从分式 `\frac{A}{B}` 的分子或分母中移除某个子项（按该子项在分子/分母内部的
 * token 索引定位），返回重建后的合法 LaTeX：
 * - 乘积因子（`X \cdot Y` / `(X)Y` / 隐式并置）删除一个因子时，连带其相邻的
 *   `\cdot` / `\times` 一起删除，剩余因子以显式 `\cdot` 连接；
 * - 整个分母被移空时分式外壳退化，直接返回分子（空分子兜底 `1`）；
 * - 整个分子被移空时补 `1` 保留 `\frac{1}{分母}`。
 */
export function removeFracSubTerm(fracRaw: string, part: 'num' | 'den', subTokenIndex: number): string {
  const pair = splitFrac(fracRaw)
  if (!pair) return fracRaw
  const [numRaw, denRaw] = pair
  const body = part === 'num' ? numRaw : denRaw
  const other = part === 'num' ? denRaw : numRaw
  const parsed = tokenizeLatexTerms(body)
  if (!parsed.canTokenize || !parsed.tokens.length) return fracRaw
  const tokens = parsed.tokens
  const idx = Math.max(0, Math.min(subTokenIndex, tokens.length - 1))
  if (tokens[idx]?.kind !== 'term') return fracRaw

  const isSign = (t: TermToken | undefined) => t?.kind === 'op' && (t.raw === '+' || t.raw === '-')
  const isMul = (t: TermToken | undefined) => t?.kind === 'op' && (t.raw === '\\cdot' || t.raw === '\\times')

  let from = idx
  let to = idx
  if (idx > 0 && (isSign(tokens[idx - 1]) || isMul(tokens[idx - 1]))) from = idx - 1
  else if (idx < tokens.length - 1 && (isSign(tokens[idx + 1]) || isMul(tokens[idx + 1]))) to = idx + 1

  const rest = tokens.filter((_, i) => i < from || i > to)
  while (rest.length && isMul(rest[0])) rest.shift()
  while (rest.length && isMul(rest[rest.length - 1])) rest.pop()
  const remaining = sanitizeOperatorSequence(rest)

  if (!remaining) {
    if (part === 'den') return numRaw.trim() || '1'
    return `\\frac{1}{${denRaw}}`
  }
  const newNum = part === 'num' ? remaining : numRaw
  const newDen = part === 'den' ? remaining : denRaw
  return `\\frac{${newNum}}{${newDen}}`
}

/**
 * 把分式分子/分母中的某个子项 X 移出到目标公式的某个槽位：
 * - 分母移出时目标端插入倒数 `\frac{1}{X}`（X 为分子时原样插入 X）；
 * - 源分式同步移除该子项（单因子分母移空时消去分式外壳）。
 * 返回 `{ source, target }` 两份新 LaTeX，均保持合法且不原地修改。
 */
export function moveFracSubTermOut(
  sourceLatex: string,
  fracTokenIndex: number,
  part: 'num' | 'den',
  subTokenIndex: number,
  targetLatex: string,
  targetSlot: number,
): { source: string; target: string } {
  const unchanged = { source: sourceLatex, target: targetLatex }
  const parsed = tokenizeLatexTerms(sourceLatex)
  if (!parsed.canTokenize) return unchanged
  const fracTok = parsed.tokens[fracTokenIndex]
  if (!fracTok || fracTok.kind !== 'term') return unchanged
  const pair = splitFrac(fracTok.raw)
  if (!pair) return unchanged
  const body = part === 'num' ? pair[0] : pair[1]
  const bodyParsed = tokenizeLatexTerms(body)
  if (!bodyParsed.canTokenize) return unchanged
  const subTok = bodyParsed.tokens[subTokenIndex]
  if (!subTok || subTok.kind !== 'term') return unchanged
  const X = subTok.raw
  const newFrac = removeFracSubTerm(fracTok.raw, part, subTokenIndex)
  const source = replaceTokenRange(sourceLatex, fracTokenIndex, fracTokenIndex, newFrac)
  const inserted = part === 'den' ? `\\frac{1}{${X}}` : X
  const target = insertTermIntoLatex(targetLatex, inserted, targetSlot)
  return { source, target }
}

/**
 * 计算一项的倒数 LaTeX（供「同行移入分母 / 跨分式线移动」保持数学等价用）：
 * - 剥离外层可安全剥除的多余括号 `(...)` / `\left(...\right)` 后判断；
 * - 外层是 `\frac{1}{X}`（`\frac` / `\dfrac` / `\tfrac`）时倒数直接化简为 `X`；
 * - 外层是 `\frac{A}{B}`（`A !== '1'`）时倒数为 `\frac{B}{A}`；
 * - 其余一般项 `X`（如 `R`、`Js + b`、`(Js + b)`）倒数为 `\frac{1}{X}`。
 */
export function reciprocalTermLatex(termLatex: string): string {
  const s = stripOuterDelims(termLatex ?? '')
  if (!s) return '\\frac{1}{1}'
  if (/^\\(?:frac|dfrac|tfrac)\b/.test(s)) {
    const pair = splitFrac(s)
    if (pair) {
      const [A, B] = pair
      if ((A ?? '').trim() === '1') return (B ?? '').trim() || '1'
      return `\\frac{${B}}{${A}}`
    }
  }
  return `\\frac{1}{${s}}`
}

/**
 * 把一项拖入分式 `\frac{A}{B}` 的分子或分母：
 * - 分子为 `1` 时直接替换为拖入项；分母为 `1` 时同样直接替换（避免出现 `1 \cdot X`）；
 * - `mode: 'mul'` 且目标部分含顶层 `+`/`-` 时，为目标部分加括号再以 `\cdot` 乘入；
 * - 目标部分为单项 / 纯乘积时，在 `slot` 处以 `\cdot` 插入；
 * - 其余含顶层 `+`/`-` 且 `mode: 'auto'` 时，在 `slot` 处以 `+` 插入。
 */
export function insertTermIntoFracPart(
  fracRaw: string,
  part: 'num' | 'den',
  termLatex: string,
  slot = 0,
  opts: { mode?: 'auto' | 'mul' } = {},
): string {
  const pair = splitFrac(fracRaw)
  if (!pair) return fracRaw
  const [numRaw, denRaw] = pair
  const term = (termLatex ?? '').trim()
  if (!term) return fracRaw
  const body = part === 'num' ? numRaw : denRaw
  const other = part === 'num' ? denRaw : numRaw

  if (body.trim() === '1') {
    return part === 'num' ? `\\frac{${term}}{${other}}` : `\\frac{${other}}{${term}}`
  }

  const parsed = tokenizeLatexTerms(body)
  if (!parsed.canTokenize) return fracRaw
  const hasAddSub = parsed.tokens.some((t) => t.kind === 'op' && (t.raw === '+' || t.raw === '-'))
  const mode = opts.mode ?? 'auto'

  let newBody: string
  if (mode === 'mul' && hasAddSub) {
    newBody = `${term} \\cdot (${body})`
  } else if (!hasAddSub) {
    newBody = insertTermIntoLatex(body, term, slot, { operator: '\\cdot' })
  } else {
    newBody = insertTermIntoLatex(body, term, slot, { operator: '+' })
  }

  const newNum = part === 'num' ? newBody : other
  const newDen = part === 'den' ? newBody : other
  return `\\frac{${newNum}}{${newDen}}`
}

/** 判断两个 token 是否处于同一乘积链（中间仅隔 `\cdot` / `\times` / `*` / 隐式并置）。 */
function sameProductChain(tokens: TermToken[], a: number, b: number): boolean {
  const lo = Math.min(a, b)
  const hi = Math.max(a, b)
  for (let i = lo + 1; i < hi; i++) {
    const t = tokens[i]
    if (t.kind === 'op') {
      if (t.raw === '\\cdot' || t.raw === '\\times' || t.raw === '*') continue
      return false
    }
    // term 表示隐式并置，仍属乘积链
  }
  return true
}

/** 移除某项并清理相邻的 `+` / `-` / `\cdot` / `\times` 及首尾残留乘积算符。 */
function removeTermAndAdjacentOps(tokens: TermToken[], idx: number): TermToken[] {
  const t = tokens[idx]
  if (!t || t.kind !== 'term') return tokens
  let from = idx
  let to = idx
  const next = tokens[idx + 1]
  const prev = tokens[idx - 1]
  const isMul = (raw: string) => raw === '\\cdot' || raw === '\\times' || raw === '*'
  if (next && next.kind === 'op' && isMul(next.raw)) {
    to = idx + 1
  } else if (prev && prev.kind === 'op' && isMul(prev.raw)) {
    from = idx - 1
  } else if (prev && prev.kind === 'op' && (prev.raw === '+' || prev.raw === '-')) {
    from = idx - 1
  } else if (next && next.kind === 'op' && (next.raw === '+' || next.raw === '-')) {
    to = idx + 1
  }
  const rest = tokens.filter((_, i) => i < from || i > to)
  while (rest.length && rest[0].kind === 'op' && isMul(rest[0].raw)) rest.shift()
  while (rest.length && rest[rest.length - 1].kind === 'op' && isMul(rest[rest.length - 1].raw)) rest.pop()
  return rest
}

/** 在 token 列表中定位指定 raw 的 term（优先在 fallback 附近查找，其次全量）。 */
function findTermTokenIndex(tokens: TermToken[], raw: string, fallbackIndex: number): number {
  const lo = Math.max(0, fallbackIndex - 3)
  const hi = Math.min(tokens.length - 1, fallbackIndex + 3)
  for (let i = lo; i <= hi; i++) if (tokens[i].kind === 'term' && tokens[i].raw === raw) return i
  for (let i = 0; i < tokens.length; i++) if (tokens[i].kind === 'term' && tokens[i].raw === raw) return i
  return -1
}

/**
 * 把同行的一项 / 分式子项移入目标分式的分子或分母：
 * - 源项与目标分式同处一乘积链时用 `mode: 'mul'`；
 * - 外部项先清理（连带相邻 `+` / `-` / `\cdot`），分式子项先 `removeFracSubTerm` 取出；
 * - 再对目标分式应用 `insertTermIntoFracPart`（内部处理删除后的索引偏移）。
 */
export function moveTermIntoFracPart(
  latex: string,
  sourceTokenIndex: number,
  targetFracIndex: number,
  targetPart: 'num' | 'den',
  targetSlot: number,
  sourceFrac?: { part: 'num' | 'den'; subTokenIndex: number },
): string {
  const src = (latex ?? '').trim()
  if (!src) return src
  const parsed = tokenizeLatexTerms(src)
  if (!parsed.canTokenize || !parsed.tokens.length) return src
  const tokens = parsed.tokens
  const srcTok = tokens[sourceTokenIndex]
  const tgtTok = tokens[targetFracIndex]
  if (!srcTok || srcTok.kind !== 'term' || !tgtTok || tgtTok.kind !== 'term') return src
  if (!splitFrac(tgtTok.raw)) return src

  let X: string
  let sourceReduced: string | null = null
  if (sourceFrac && typeof sourceFrac.subTokenIndex === 'number') {
    const pair = splitFrac(srcTok.raw)
    if (!pair) return src
    const body = sourceFrac.part === 'num' ? pair[0] : pair[1]
    const bodyParsed = tokenizeLatexTerms(body)
    const subTok = bodyParsed.tokens[sourceFrac.subTokenIndex]
    if (!subTok || subTok.kind !== 'term') return src
    X = subTok.raw
    sourceReduced = removeFracSubTerm(srcTok.raw, sourceFrac.part, sourceFrac.subTokenIndex)
  } else {
    X = srcTok.raw
  }

  // 同行移动自动取倒数：外部项移入分母、或分式内/分式间跨分式线移动时取倒数，
  // 保证整行始终数学等价；同侧重排保持原样。跨行拖入不走本函数（保持原项）。
  const needsReciprocal = sourceFrac ? sourceFrac.part !== targetPart : targetPart === 'den'
  if (needsReciprocal) X = reciprocalTermLatex(X)

  const mode: 'auto' | 'mul' = sameProductChain(tokens, sourceTokenIndex, targetFracIndex) ? 'mul' : 'auto'

  let nextTokens: TermToken[]
  if (sourceReduced !== null) {
    nextTokens = tokens.map((t, i) => (i === sourceTokenIndex ? { ...t, raw: sourceReduced! } : t))
  } else {
    nextTokens = removeTermAndAdjacentOps(tokens, sourceTokenIndex)
  }

  let tgtIdx: number
  if (sourceFrac && sourceTokenIndex === targetFracIndex) {
    tgtIdx = sourceTokenIndex
  } else {
    tgtIdx = findTermTokenIndex(nextTokens, tgtTok.raw, targetFracIndex)
  }
  if (tgtIdx < 0) return src

  const newFrac = insertTermIntoFracPart(nextTokens[tgtIdx].raw, targetPart, X, targetSlot, { mode })
  nextTokens[tgtIdx] = { ...nextTokens[tgtIdx], raw: newFrac }
  return sanitizeLatex(tokensToLatex(nextTokens))
}

/**
 * 数学等价的同行分式子项移出：把分式 `\frac{A}{B}` 的分子/分母某个子项移到
 * 目标公式的某个槽位，同时保证结果与原式严格等价：
 * - 分子乘积因子（无顶层 `+`/`-`）：缩减分式后以 `\cdot` 接出；
 * - 分子加减和式：按拆项律拆为两个分式并按原顺序拼回（支持跨等号变号）；
 * - 分母单项/乘积因子：缩减分式并对移出项取倒数后以 `\cdot` 接回；
 * - 分母加减和式：数学上不可拆分，返回 `error` 且不改动原式。
 */
export function moveFracSubTermOutSameRow(
  latex: string,
  fracTokenIndex: number,
  part: 'num' | 'den',
  subTokenIndex: number,
  targetSlot: number,
): { latex: string; error?: string } {
  const unchanged = { latex }
  const parsed = tokenizeLatexTerms(latex)
  if (!parsed.canTokenize) return unchanged
  const fracTok = parsed.tokens[fracTokenIndex]
  if (!fracTok || fracTok.kind !== 'term') return unchanged
  const pair = splitFrac(fracTok.raw)
  if (!pair) return unchanged
  const [numRaw, denRaw] = pair
  const body = part === 'num' ? numRaw : denRaw
  const bodyParsed = tokenizeLatexTerms(body)
  if (!bodyParsed.canTokenize || !bodyParsed.tokens.length) return unchanged
  const bodyTokens = bodyParsed.tokens
  const subTok = bodyTokens[subTokenIndex]
  if (!subTok || subTok.kind !== 'term') return unchanged

  const hasAddSub = bodyTokens.some((t) => t.kind === 'op' && (t.raw === '+' || t.raw === '-'))

  // 分母加减和式：数学上不可拆分，温和拒绝且保持原式。
  if (part === 'den' && hasAddSub) {
    return { latex, error: '分母中的加减项无法单独移出（需先提公因式或整体移动）' }
  }

  // 分子加减和式：拆项律拆分（保持源项顺序，等价）。
  if (part === 'num' && hasAddSub) {
    return splitNumeratorSum(latex, fracTokenIndex, pair, subTokenIndex, targetSlot)
  }

  // 乘积因子（分子或分母）。
  const X = subTok.raw
  const newFrac = removeFracSubTerm(fracTok.raw, part, subTokenIndex)
  const source = replaceTokenRange(latex, fracTokenIndex, fracTokenIndex, newFrac)
  if (part === 'den') {
    return { latex: insertTermIntoLatex(source, reciprocalTermLatex(X), targetSlot, { operator: '\\cdot' }) }
  }
  const e = stripSign(X)
  return { latex: insertTermIntoLatex(source, e.body, targetSlot, { operator: e.sign === '-' ? '-' : '\\cdot' }) }
}

/** 分子加减和式拆项：把被拖项拆成独立分式，剩余部分保留分式，按 `+`/`-` 拼回。 */
function splitNumeratorSum(
  latex: string,
  fracTokenIndex: number,
  pair: string[],
  subTokenIndex: number,
  targetSlot: number,
): { latex: string; error?: string } {
  const [numRaw, denRaw] = pair
  const bodyParsed = tokenizeLatexTerms(numRaw)
  if (!bodyParsed.canTokenize) return { latex }
  const items = toItems(bodyParsed.tokens)
  const movedIdx = items.findIndex((it) => it.kind === 'term' && it.tokenEnd === subTokenIndex)
  if (movedIdx < 0) return { latex }
  const moved = items[movedIdx] as Extract<DeriveItem, { kind: 'term' }>
  const restItems = items.filter((_, j) => j !== movedIdx)
  if (!restItems.some((it) => it.kind === 'term')) return { latex }

  const toFracItem = (it: DeriveItem): DeriveItem =>
    it.kind === 'sep'
      ? it
      : { kind: 'term', sign: it.sign, body: `\\frac{${it.body}}{${denRaw}}`, tokenStart: -1, tokenEnd: -1 }

  const tokenCount = tokenizeLatexTerms(latex).tokens.length
  const slot = Math.max(0, Math.min(targetSlot, tokenCount))

  // 落点紧贴原分式（原位）：按原顺序完整拆分为两个分式。
  if (slot === fracTokenIndex || slot === fracTokenIndex + 1) {
    const splitFull = serializeItems(items.map(toFracItem))
    return { latex: replaceTokenRange(latex, fracTokenIndex, fracTokenIndex, splitFull) }
  }

  // 重定位：剩余分式留在原位，被拖分式插入目标槽位（跨等号自动变号）。
  const restFracBody = serializeItems(restItems)
  const restFrac = `\\frac{${restFracBody}}{${denRaw}}`
  const sourceLatex = replaceTokenRange(latex, fracTokenIndex, fracTokenIndex, restFrac)
  const movedFrac = `\\frac{${moved.body}}{${denRaw}}`
  const cross = isCrossEqualsDrop(latex, fracTokenIndex, sourceLatex, slot)
  const sign: '+' | '-' = cross ? (moved.sign === '-' ? '+' : '-') : moved.sign
  return { latex: insertTermIntoLatex(sourceLatex, movedFrac, slot, { operator: sign }) }
}

/** 上下标（`base_sub^sup`）解析结果。 */
export interface ScriptTerm {
  base: string
  sub?: string
  sup?: string
}

/**
 * 解析上下标项（`s^2`、`J_m`、`e^{-st}`、`(R+Ls)^2`）：
 * 括号平衡扫描顶层 `^`/`_`，排除 `\int`/`\sum`/`\prod`/`\lim` 等包裹容器与顶层分式。
 */
export function parseScriptTerm(raw: string): ScriptTerm | null {
  const s = (raw ?? '').trim()
  if (!s) return null
  if (/^\\(frac|dfrac|tfrac|binom|dbinom|tbinom)\b/.test(s)) return null
  if (/^\\(?:int|sum|prod|lim|oint|iint|iiint|bigcup|bigcap|bigvee|bigwedge)(?![a-zA-Z])/.test(s)) return null

  let baseEnd = -1
  let brace = 0
  let paren = 0
  let bracket = 0
  for (let j = 0; j < s.length; j++) {
    const ch = s[j]
    if (ch === '\\') {
      const end = readCommand(s, j)
      j = end - 1
      continue
    }
    if (ch === '{') brace++
    else if (ch === '}') brace--
    else if (ch === '(') paren++
    else if (ch === ')') paren--
    else if (ch === '[') bracket++
    else if (ch === ']') bracket--
    else if (brace === 0 && paren === 0 && bracket === 0 && (ch === '_' || ch === '^')) {
      baseEnd = j
      break
    }
  }
  if (baseEnd <= 0) return null
  const base = s.slice(0, baseEnd).trim()
  if (!base) return null

  let sub = ''
  let sup = ''
  let i = baseEnd
  while (i < s.length) {
    const ch = s[i]
    if (ch === '_') {
      const r = scriptArg(s, i)
      if (r) {
        sub = r.val
        i = r.end
        continue
      }
      i++
    } else if (ch === '^') {
      const r = scriptArg(s, i)
      if (r) {
        sup = r.val
        i = r.end
        continue
      }
      i++
    } else break
  }
  if (skipSpace(s, i) !== s.length) return null
  if (!sub && !sup) return null
  const out: ScriptTerm = { base }
  if (sub) out.sub = sub
  if (sup) out.sup = sup
  return out
}

/** 规范重建上下标 LaTeX（单字母/单数字直接 `_x`/`^2`，多字符用 `_{…}`/`^{…}`，空角标省略）。 */
export function rebuildScriptTerm(script: ScriptTerm): string {
  const base = (script?.base ?? '').trim()
  if (!base) return ''
  const wrap = (v: string): string => {
    const t = (v ?? '').trim()
    if (!t) return ''
    return /^[a-zA-Z0-9]$/.test(t) ? t : `{${t}}`
  }
  const sub = (script.sub ?? '').trim()
  const sup = (script.sup ?? '').trim()
  let out = base
  if (sub) out += '_' + wrap(sub)
  if (sup) out += '^' + wrap(sup)
  return out
}

/** 从上下标的 `sup`/`sub` 部分移除指定子项（及相邻运算符），移空时自动消去角标外壳。 */
export function removeScriptSubTerm(scriptRaw: string, part: 'sup' | 'sub', subTokenIndex: number): string {
  const parsed = parseScriptTerm(scriptRaw)
  if (!parsed) return scriptRaw
  const body = part === 'sup' ? parsed.sup : parsed.sub
  if (!body) return scriptRaw
  const bodyParsed = tokenizeLatexTerms(body)
  if (!bodyParsed.canTokenize || !bodyParsed.tokens.length) return scriptRaw
  const tokens = bodyParsed.tokens
  const idx = Math.max(0, Math.min(subTokenIndex, tokens.length - 1))
  if (tokens[idx]?.kind !== 'term') return scriptRaw
  const rest = removeTermAndAdjacentOps(tokens, idx)
  const remaining = sanitizeOperatorSequence(rest)
  const next: ScriptTerm = { ...parsed }
  if (remaining) next[part] = remaining
  else delete next[part]
  return rebuildScriptTerm(next)
}

/** 把一项拖入上下标的 `sup`/`sub` 部分（无 `+`/`-` 用 `\cdot`，含 `+`/`-` 按 `auto`/`mul` 处理）。 */
export function insertTermIntoScriptPart(
  scriptRaw: string,
  part: 'sup' | 'sub',
  termLatex: string,
  slot = 0,
  opts: { mode?: 'auto' | 'mul' } = {},
): string {
  const term = (termLatex ?? '').trim()
  if (!term) return scriptRaw
  const parsed = parseScriptTerm(scriptRaw)
  if (!parsed) {
    // 无角标的普通底数：直接为其新增上标/下标（分式/包裹容器除外）。
    const base = (scriptRaw ?? '').trim()
    if (!base) return scriptRaw
    if (/^\\(?:frac|dfrac|tfrac|binom|dbinom|tbinom)\b/.test(base)) return scriptRaw
    if (/^\\(?:int|sum|prod|lim|oint|iint|iiint|bigcup|bigcap|bigvee|bigwedge)(?![a-zA-Z])/.test(base)) return scriptRaw
    return rebuildScriptTerm({ base, [part]: term })
  }
  const body = part === 'sup' ? parsed.sup : parsed.sub
  if (!body) return rebuildScriptTerm({ ...parsed, [part]: term })

  const bodyParsed = tokenizeLatexTerms(body)
  if (!bodyParsed.canTokenize) return scriptRaw
  const hasAddSub = bodyParsed.tokens.some((t) => t.kind === 'op' && (t.raw === '+' || t.raw === '-'))
  const mode = opts.mode ?? 'auto'

  let newBody: string
  if (mode === 'mul' && hasAddSub) {
    newBody = `${term} \\cdot (${body})`
  } else if (!hasAddSub) {
    newBody = insertTermIntoLatex(body, term, slot, { operator: '\\cdot' })
  } else {
    newBody = insertTermIntoLatex(body, term, slot, { operator: '+' })
  }
  return rebuildScriptTerm({ ...parsed, [part]: newBody })
}

/** 同行把一项 / 角标子项拖入目标角标项的 `sup`/`sub`（或同一角标的上标 ↔ 下标互拖）。 */
export function moveTermIntoScriptPart(
  latex: string,
  sourceTokenIndex: number,
  targetScriptIndex: number,
  targetPart: 'sup' | 'sub',
  targetSlot: number,
  sourceScript?: { part: 'sup' | 'sub'; subTokenIndex: number },
): string {
  const src = (latex ?? '').trim()
  if (!src) return src
  const parsed = tokenizeLatexTerms(src)
  if (!parsed.canTokenize || !parsed.tokens.length) return src
  const tokens = parsed.tokens
  const srcTok = tokens[sourceTokenIndex]
  const tgtTok = tokens[targetScriptIndex]
  if (!srcTok || srcTok.kind !== 'term' || !tgtTok || tgtTok.kind !== 'term') return src
  if (!parseScriptTerm(tgtTok.raw)) return src

  let X: string
  let sourceReduced: string | null = null
  if (sourceScript && typeof sourceScript.subTokenIndex === 'number') {
    const script = parseScriptTerm(srcTok.raw)
    if (!script) return src
    const body = sourceScript.part === 'sup' ? script.sup : script.sub
    if (!body) return src
    const bodyParsed = tokenizeLatexTerms(body)
    const subTok = bodyParsed.tokens[sourceScript.subTokenIndex]
    if (!subTok || subTok.kind !== 'term') return src
    X = subTok.raw
    sourceReduced = removeScriptSubTerm(srcTok.raw, sourceScript.part, sourceScript.subTokenIndex)
  } else {
    X = srcTok.raw
  }

  const mode: 'auto' | 'mul' = sameProductChain(tokens, sourceTokenIndex, targetScriptIndex) ? 'mul' : 'auto'

  let nextTokens: TermToken[]
  if (sourceReduced !== null) {
    nextTokens = tokens.map((t, i) => (i === sourceTokenIndex ? { ...t, raw: sourceReduced! } : t))
  } else {
    nextTokens = removeTermAndAdjacentOps(tokens, sourceTokenIndex)
  }

  let tgtIdx: number
  if (sourceScript && sourceTokenIndex === targetScriptIndex) {
    tgtIdx = sourceTokenIndex
  } else {
    tgtIdx = findTermTokenIndex(nextTokens, tgtTok.raw, targetScriptIndex)
  }
  if (tgtIdx < 0) return src

  const newScript = insertTermIntoScriptPart(nextTokens[tgtIdx].raw, targetPart, X, targetSlot, { mode })
  nextTokens[tgtIdx] = { ...nextTokens[tgtIdx], raw: newScript }
  return sanitizeLatex(tokensToLatex(nextTokens))
}

/** 同行从上下标的 `sup`/`sub` 移出子项到行槽位（角标移除该项，移出项插入目标槽位）。 */
export function moveScriptSubTermOutSameRow(
  latex: string,
  scriptTokenIndex: number,
  part: 'sup' | 'sub',
  subTokenIndex: number,
  targetSlot: number,
): string {
  const parsed = tokenizeLatexTerms(latex)
  if (!parsed.canTokenize) return latex
  const scriptTok = parsed.tokens[scriptTokenIndex]
  if (!scriptTok || scriptTok.kind !== 'term') return latex
  const script = parseScriptTerm(scriptTok.raw)
  if (!script) return latex
  const body = part === 'sup' ? script.sup : script.sub
  if (!body) return latex
  const bodyParsed = tokenizeLatexTerms(body)
  const subTok = bodyParsed.tokens[subTokenIndex]
  if (!subTok || subTok.kind !== 'term') return latex
  const reduced = removeScriptSubTerm(scriptTok.raw, part, subTokenIndex)
  const source = replaceTokenRange(latex, scriptTokenIndex, scriptTokenIndex, reduced)
  return insertTermIntoLatex(source, subTok.raw, targetSlot)
}
