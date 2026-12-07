/**
 * 项级 token 化与区间操作（零 DOM 依赖）。
 *
 * 负责把单行 LaTeX 拆成可拖拽的项 / 运算符 token，并提供合并、拆细、
 * 区间替换、区间删除与方向键选择等能力。
 */

import type { TermToken, TokenizeResult } from './types'
import {
  COMMAND_OPERATORS,
  isBigOp,
  isEnclosedParen,
  isEnclosingBrace,
  leftRightInner,
  looksMultiline,
  readCommand,
  readGroup,
  splitFrac,
  splitLeadingCoef,
  splitProductFactors,
  tokensToLatex,
} from './scan'
import { sanitizeLatex, sanitizeOperatorSequence } from './ops'

/**
 * 括号/大括号平衡感知切分。
 *
 * 仅在顶层（`{}` `()` `[]` 与 `\left…\right` 深度均为 0）切分运算符与关系符；
 * 上下标、多参数命令、括号整体与显式 `{…}` 分组都会被完整保留。
 */
export function tokenizeLatexTerms(latex: string): TokenizeResult {
  const src = latex.trim()
  if (!src) return { canTokenize: true, tokens: [] }
  if (looksMultiline(src)) return { canTokenize: false, tokens: [] }

  const tokens: TermToken[] = []
  let buf = ''
  let termSeq = 0
  let opSeq = 0
  let brace = 0
  let paren = 0
  let bracket = 0
  const lrStack: string[] = []
  // 大算子绑定被积项/求和项后，顶层空格不再切分（如 \int_0^1 f(x)\,dx 保持整体）。
  let absorbWs = false

  const atTop = () => brace === 0 && paren === 0 && bracket === 0 && lrStack.length === 0
  const flushTerm = () => {
    const raw = buf.trim()
    if (raw) {
      tokens.push({ id: 't' + termSeq++, kind: 'term', raw, grouped: isEnclosingBrace(raw) })
    }
    buf = ''
  }
  const pushOp = (raw: string) => {
    tokens.push({ id: 'o' + opSeq++, kind: 'op', raw })
  }

  let i = 0
  const n = src.length
  while (i < n) {
    const ch = src[i]

    if (ch === '\\') {
      const cmdStart = i
      i = readCommand(src, i)
      const cmd = src.slice(cmdStart, i)

      if (cmd === '\\left' || cmd === '\\right') {
        let j = i
        let delim = ''
        if (j < n && src[j] === '\\') {
          delim = src.slice(j, j + 2)
          j += 2
        } else if (j < n) {
          delim = src[j]
          j++
        }
        buf += cmd + delim
        if (cmd === '\\left') lrStack.push(delim)
        else if (lrStack.length) lrStack.pop()
        i = j
        continue
      }

      if (atTop() && COMMAND_OPERATORS.has(cmd)) {
        flushTerm()
        pushOp(cmd)
        absorbWs = false
        continue
      }

      // 前缀大算子（含前置系数）：绑定后续被积项/求和项，抑制顶层空格切分。
      if (atTop() && isBigOp(cmd)) absorbWs = true

      buf += cmd
      continue
    }

    if (ch === '{') {
      brace++
      buf += ch
      i++
      continue
    }
    if (ch === '}') {
      if (brace > 0) brace--
      buf += ch
      i++
      continue
    }
    if (ch === '(') {
      paren++
      buf += ch
      i++
      continue
    }
    if (ch === ')') {
      if (paren > 0) paren--
      buf += ch
      i++
      continue
    }
    if (ch === '[') {
      bracket++
      buf += ch
      i++
      continue
    }
    if (ch === ']') {
      if (bracket > 0) bracket--
      buf += ch
      i++
      continue
    }

    if (atTop()) {
      if (ch === '=' || ch === '<' || ch === '>' || ch === ',' || ch === '*') {
        flushTerm()
        pushOp(ch)
        absorbWs = false
        i++
        continue
      }
      if (ch === '+') {
        // 正号永远是运算符，绝不作为一元前缀黏到项上（避免 +d）。
        flushTerm()
        pushOp('+')
        absorbWs = false
        i++
        continue
      }
      if (ch === '-') {
        // 仅负号允许作为一元前缀（式首或运算符后）。
        const lastIsTerm = tokens.length > 0 && tokens[tokens.length - 1].kind === 'term'
        if (buf.trim() || lastIsTerm) {
          flushTerm()
          pushOp('-')
          absorbWs = false
          i++
          continue
        }
      }
      if (/\s/.test(ch) && !absorbWs) {
        // 顶层空格分隔并列项 / 因子：切分为独立 token（`c a` → c、a）。
        const t = buf.trim()
        if (t !== '' && t !== '+' && t !== '-') {
          flushTerm()
          while (i < n && /\s/.test(src[i])) i++
          continue
        }
        // 缓冲区为空或仅一元符号时，跳过空白继续拼接（如 `- x` → `-x`）。
        i++
        continue
      }
    }

    buf += ch
    i++
  }
  flushTerm()
  return { canTokenize: true, tokens }
}

/**
 * 把连续的多个 token（含中间运算符）打包为一个独立项。
 *
 * 单个 token 直接原样返回（绝不重复包裹多余 `{}`）；多个 token 拼接后用
 * 显式外层 `{…}` 包裹，序列化结果为 100% 标准合法 LaTeX。
 */
export function mergeTokenRange(tokens: TermToken[], fromIdx: number, toIdx: number): string {
  if (!tokens.length) return ''
  const a = Math.max(0, Math.min(fromIdx, toIdx))
  const b = Math.min(tokens.length - 1, Math.max(fromIdx, toIdx))
  if (a > b) return ''
  const slice = tokens.slice(a, b + 1)
  if (slice.length === 1) return slice[0].raw
  const joined = slice.map((t) => t.raw).join(' ')
  // 已配对外层括号 / 分组则不重复嵌套
  if (isEnclosingBrace(joined) || isEnclosedParen(joined) || leftRightInner(joined) !== null) return joined
  const big = /\\frac|\\dfrac|\\tfrac|\\sum|\\int|\\prod|\\lim/.test(joined)
  return big ? `\\left(${joined}\\right)` : `(${joined})`
}

/** 由一段内层 LaTeX 重新 tokenize，返回各 token 原文；无法切分时返回 null。 */
function tokenizeInnerTerms(inner: string): string[] | null {
  const r = tokenizeLatexTerms(inner)
  if (!r.canTokenize || !r.tokens.length) return null
  return r.tokens.map((t) => t.raw)
}

/**
 * 将单个复合项再拆细一层，返回可拖拽的子项；无法拆分返回 null。
 *
 * 优先级：显式 `{…}` → `(…)` / `\left(…\right)` → 前置系数+复杂符号 → 乘积因子 → 分式分子分母。
 */
export function splitTermToken(raw: string): string[] | null {
  const s = raw.trim()
  if (!s) return null

  if (isEnclosingBrace(s)) {
    const inner = s.slice(1, -1).trim()
    return inner ? tokenizeInnerTerms(inner) : null
  }
  if (s[0] === '(' && readGroup(s, 0) === s.length) {
    const inner = s.slice(1, -1).trim()
    return inner ? tokenizeInnerTerms(inner) : null
  }
  const lr = leftRightInner(s)
  if (lr !== null) return tokenizeInnerTerms(lr)

  const coef = splitLeadingCoef(s)
  if (coef) return coef

  const factors = splitProductFactors(s)
  if (factors && factors.length > 1) return factors

  return splitFrac(s)
}

/** 用 replacement 替换某个 token 区间，返回重排后的合法 LaTeX。 */
export function replaceTokenRange(latex: string, fromIdx: number, toIdx: number, replacement: string): string {
  const parsed = tokenizeLatexTerms(latex)
  if (!parsed.canTokenize) return replacement.trim()
  const tokens = parsed.tokens
  const a = Math.max(0, Math.min(fromIdx, toIdx))
  const b = Math.min(tokens.length - 1, Math.max(fromIdx, toIdx))
  if (a > b) return latex
  const parts: string[] = []
  const head = tokensToLatex(tokens.slice(0, a))
  if (head) parts.push(head)
  const repl = replacement.trim()
  if (repl) parts.push(repl)
  const tail = tokensToLatex(tokens.slice(b + 1))
  if (tail) parts.push(tail)
  return sanitizeLatex(parts.join(' '))
}

/**
 * 删除选中的 token 区间（含单个项 / 符号 / 连续多选），并清理相连的多余运算符。
 *
 * - 删项时优先连同其前的 `+`/`-` 一起删（首项无前导符号时连同其后的 `+`/`-`）；
 * - 等号一侧删空时自动补 `0`；整行无 `=` 且删空时返回空字符串。
 */
export function deleteTokenRange(latex: string, fromIdx: number, toIdx: number): string {
  const src = latex.trim()
  if (!src) return ''
  const parsed = tokenizeLatexTerms(src)
  if (!parsed.canTokenize) return src
  const tokens = parsed.tokens
  if (!tokens.length) return ''
  const a = Math.max(0, Math.min(fromIdx, toIdx))
  const b = Math.min(tokens.length - 1, Math.max(fromIdx, toIdx))
  if (a > b) return src

  const isSign = (t: TermToken) => t.kind === 'op' && (t.raw === '+' || t.raw === '-')
  let delFrom = a
  let delTo = b
  if (tokens[a].kind === 'term') {
    if (a > 0 && isSign(tokens[a - 1])) delFrom = a - 1
    else if (a === b && b < tokens.length - 1 && isSign(tokens[b + 1])) delTo = b + 1
  }

  const rest = tokens.filter((_, i) => i < delFrom || i > delTo)
  if (!rest.length) return ''

  const eqIdx = rest.findIndex((t) => t.kind === 'op' && t.raw === '=')
  if (eqIdx >= 0) {
    const leftHasTerm = rest.slice(0, eqIdx).some((t) => t.kind === 'term')
    const rightHasTerm = rest.slice(eqIdx + 1).some((t) => t.kind === 'term')
    if (!leftHasTerm) rest.unshift({ id: 't0', kind: 'term', raw: '0' })
    if (!rightHasTerm) rest.push({ id: 'tz', kind: 'term', raw: '0' })
  }
  return sanitizeOperatorSequence(rest)
}

/** 方向键在 term 之间移动：左右自动跳过 op；Shift 扩展多选（起止恒为 term）。 */
export function stepTermSelection(
  tokens: TermToken[],
  anchor: number,
  focus: number,
  dir: -1 | 1,
  extend: boolean,
): { anchor: number; focus: number } | null {
  const termIdx: number[] = []
  tokens.forEach((t, i) => {
    if (t.kind === 'term') termIdx.push(i)
  })
  if (!termIdx.length) return null
  if (anchor < 0 || focus < 0 || !termIdx.includes(focus)) {
    const f = dir === 1 ? termIdx[0] : termIdx[termIdx.length - 1]
    return { anchor: f, focus: f }
  }
  const pos = termIdx.indexOf(focus)
  const nextPos = pos + dir
  if (nextPos < 0 || nextPos >= termIdx.length) return { anchor, focus }
  const f = termIdx[nextPos]
  if (extend) return { anchor, focus: f }
  return { anchor: f, focus: f }
}
