/**
 * 底层 LaTeX 扫描工具（零 DOM 依赖）。
 *
 * 提供命令 / 分组 / 括号 / `\left…\right` 的平衡感知读取，以及乘积因子、
 * 分式、前置系数等原子级拆分。这些工具被 tokens / ops / slots / wrapper 复用，
 * 不直接对外暴露（`derivation/index.ts` 只重导出原公开 API）。
 */

import type { ComplexSlot, TermToken } from './types'

/** 顶层可切分的运算符 / 关系符。命令类必须先整体读取再比对。 */
export const COMMAND_OPERATORS = new Set([
  '\\pm',
  '\\mp',
  '\\le',
  '\\ge',
  '\\leq',
  '\\geq',
  '\\approx',
  '\\equiv',
  '\\neq',
  '\\ne',
  '\\Rightarrow',
  '\\implies',
  '\\iff',
  '\\Leftrightarrow',
  '\\to',
  '\\rightarrow',
  '\\cdot',
  '\\times',
])

/** 前缀大算子（绑定上下限，紧跟的被积项 / 求和项不应被顶层空格切碎）。 */
const BIG_OPS = new Set([
  '\\int',
  '\\sum',
  '\\prod',
  '\\lim',
  '\\oint',
  '\\iint',
  '\\iiint',
  '\\bigcup',
  '\\bigcap',
  '\\bigvee',
  '\\bigwedge',
])

export function isBigOp(cmd: string): boolean {
  return BIG_OPS.has(cmd)
}

/** 判定是否含多行环境 / 换行符，此时无法按单行安全切分。 */
export function looksMultiline(latex: string): boolean {
  return /\\begin\{|\\end\{|\\\\|[\r\n]/.test(latex)
}

/** 最外层是否为单个完整显式 `{...}` 分组（首个 `{` 在最后一个字符处闭合）。 */
export function isEnclosingBrace(raw: string): boolean {
  if (raw[0] !== '{') return false
  let depth = 0
  for (let i = 0; i < raw.length; i++) {
    const ch = raw[i]
    if (ch === '\\') {
      i++
      continue
    }
    if (ch === '{') depth++
    else if (ch === '}') {
      depth--
      if (depth === 0) return i === raw.length - 1
    }
  }
  return false
}

/** 读取一条命令：`\` + 连续字母，或 `\` + 单个非字母符号（如 `\,` `\{`）。 */
export function readCommand(s: string, i: number): number {
  let j = i + 1
  if (j < s.length && /[a-zA-Z]/.test(s[j])) {
    while (j < s.length && /[a-zA-Z]/.test(s[j])) j++
  } else {
    j++
  }
  return j
}

/** 读取一组平衡括号（`{}` / `()` / `[]`），返回越过闭合括号的索引。 */
export function readGroup(s: string, i: number): number {
  const open = s[i]
  const close = open === '{' ? '}' : open === '(' ? ')' : ']'
  let depth = 0
  for (let j = i; j < s.length; j++) {
    const ch = s[j]
    if (ch === '\\') {
      j++
      continue
    }
    if (ch === open) depth++
    else if (ch === close) {
      depth--
      if (depth === 0) return j + 1
    }
  }
  return s.length
}

export function skipSpace(s: string, i: number): number {
  while (i < s.length && /\s/.test(s[i])) i++
  return i
}

/** 是否为真正的“简单原子”（单个字母/数字/命令，无上下标、括号或分组）。 */
export function isSimpleAtom(raw: string): boolean {
  return /^(\\[a-zA-Z]+|[a-zA-Z0-9])$/.test(raw.trim())
}

/** 最外层是否已是完整配对的 `(…)`。 */
export function isEnclosedParen(raw: string): boolean {
  const s = raw.trim()
  if (s[0] !== '(') return false
  return readGroup(s, 0) === s.length
}

/** 序列化 token 列表为可读 LaTeX（相邻 token 间空一格，隐式乘法自然成立）。 */
export function tokensToLatex(tokens: TermToken[]): string {
  return tokens.map((t) => t.raw).join(' ')
}

/** 读取 `\left…\right` 内部的纯 LaTeX；仅当整个字符串是一个完整 left-right 时返回。 */
export function leftRightInner(s: string): string | null {
  if (!s.startsWith('\\left')) return null
  let j = readCommand(s, 0)
  j = skipSpace(s, j)
  if (j >= s.length) return null
  if (s[j] === '\\') j = readCommand(s, j)
  else j++
  const innerStart = j
  let k = innerStart
  let depth = 1
  while (k < s.length) {
    if (s[k] === '\\') {
      const end = readCommand(s, k)
      const cmd = s.slice(k, end)
      if (cmd === '\\left') {
        depth++
        k = end
        k = skipSpace(s, k)
        if (s[k] === '\\') k = readCommand(s, k)
        else k++
        continue
      }
      if (cmd === '\\right') {
        depth--
        if (depth === 0) {
          let m = end
          m = skipSpace(s, m)
          if (s[m] === '\\') m = readCommand(s, m)
          else m++
          if (skipSpace(s, m) === s.length) return s.slice(innerStart, k).trim()
          return null
        }
        k = end
        k = skipSpace(s, k)
        if (s[k] === '\\') k = readCommand(s, k)
        else k++
        continue
      }
      k = end
      continue
    }
    k++
  }
  return null
}

/** 读取一个乘积因子（一个原子 + 其上下标）的结束索引。 */
function readFactorEnd(s: string, i: number): number {
  let j = i
  const c = s[i]

  if (c === '{' || c === '(' || c === '[') {
    j = readGroup(s, i)
  } else if (c === '\\') {
    const cmdEnd = readCommand(s, i)
    const cmd = s.slice(i, cmdEnd)
    if (/^\\(frac|dfrac|tfrac|binom|dbinom|tbinom)$/.test(cmd)) {
      j = cmdEnd
      j = skipSpace(s, j)
      if (s[j] === '{') j = readGroup(s, j)
      j = skipSpace(s, j)
      if (s[j] === '{') j = readGroup(s, j)
    } else if (cmd === '\\sqrt') {
      j = cmdEnd
      j = skipSpace(s, j)
      if (s[j] === '[') j = readGroup(s, j)
      if (s[j] === '{') j = readGroup(s, j)
    } else if (cmd === '\\left') {
      j = cmdEnd
      j = skipSpace(s, j)
      if (s[j] === '\\') j = readCommand(s, j)
      else j++
      // 扫描到匹配的 \right 结束
      let depth = 1
      while (j < s.length) {
        if (s[j] === '\\') {
          const end = readCommand(s, j)
          const word = s.slice(j, end)
          if (word === '\\left') {
            depth++
            j = end
            j = skipSpace(s, j)
            if (s[j] === '\\') j = readCommand(s, j)
            else j++
            continue
          }
          if (word === '\\right') {
            depth--
            j = end
            j = skipSpace(s, j)
            if (s[j] === '\\') j = readCommand(s, j)
            else j++
            if (depth === 0) break
            continue
          }
          j = end
          continue
        }
        j++
      }
    } else {
      j = cmdEnd
    }
  } else {
    j = i + 1
  }

  // 附带上下标（`^…` / `_…`）
  for (;;) {
    const k = skipSpace(s, j)
    const ch = s[k]
    if (ch === '^' || ch === '_') {
      j = k + 1
      j = skipSpace(s, j)
      if (s[j] === '{') j = readGroup(s, j)
      else if (s[j] === '\\') j = readCommand(s, j)
      else j++
    } else break
  }
  return j
}

/** 不宜按乘积拆分的“大运算符 / 函数”前缀。 */
const NO_PRODUCT_SPLIT =
  /^\\(?:int|sum|prod|lim|oint|iint|iiint|bigcup|bigcap|sqrt|sin|cos|tan|log|ln|exp|det|gcd|max|min|sinh|cosh|tanh|arcsin|arccos|arctan|operatorname)\b/

/** 把乘积项按顶层乘法因子拆分，保持各自上下标与命令参数完整。 */
export function splitProductFactors(s: string): string[] | null {
  if (!s || /^[+-]/.test(s) || NO_PRODUCT_SPLIT.test(s)) return null
  const factors: string[] = []
  let i = 0
  const n = s.length
  while (i < n) {
    i = skipSpace(s, i)
    if (i >= n) break
    const end = readFactorEnd(s, i)
    if (end <= i) {
      i++
      continue
    }
    factors.push(s.slice(i, end).trim())
    i = end
  }
  return factors.length ? factors : null
}

/** 提取 `\frac{A}{B}` 的分子与分母。 */
export function splitFrac(s: string): string[] | null {
  if (!/^\\(frac|dfrac|tfrac|binom|dbinom|tbinom)\b/.test(s)) return null
  const cmdEnd = readCommand(s, 0)
  let j = skipSpace(s, cmdEnd)
  if (s[j] !== '{') return null
  const aEnd = readGroup(s, j)
  const A = s.slice(j + 1, aEnd - 1).trim()
  j = skipSpace(s, aEnd)
  if (s[j] !== '{') return null
  const bEnd = readGroup(s, j)
  const B = s.slice(j + 1, bEnd - 1).trim()
  if (skipSpace(s, bEnd) !== s.length) return null
  if (!A && !B) return null
  return [A, B]
}

const COMPLEX_CMDS = ['\\int', '\\sum', '\\prod', '\\lim', '\\frac', '\\dfrac', '\\tfrac', '\\sqrt', '\\binom']

/** 拆出「前置系数 + 复杂符号」黏连项（如 `2\int_0^1 x\,dx` → `['2', '\int_0^1 x\,dx']`）。 */
export function splitLeadingCoef(raw: string): string[] | null {
  const s = raw.trim()
  if (!s) return null
  let depth = 0
  for (let i = 0; i < s.length; i++) {
    const ch = s[i]
    if (ch === '\\') {
      const end = readCommand(s, i)
      const cmd = s.slice(i, end)
      if (depth === 0 && COMPLEX_CMDS.includes(cmd)) {
        const coef = s.slice(0, i).trim()
        return coef ? [coef, s.slice(i)] : null
      }
      i = end - 1
      continue
    }
    if (ch === '{') depth++
    else if (ch === '}') depth--
  }
  return null
}

/** 去掉项首的 `+` / `-` 符号，返回符号与剩余主体。 */
export function stripSign(term: string): { sign: '+' | '-'; body: string } {
  const t = term.trim()
  if (t.startsWith('-')) return { sign: '-', body: t.slice(1).trim() }
  if (t.startsWith('+')) return { sign: '+', body: t.slice(1).trim() }
  return { sign: '+', body: t }
}

export function stripOuterDelims(s: string): string {
  const t = s.trim()
  const lr = leftRightInner(t)
  if (lr !== null) return lr
  if (isEnclosedParen(t)) return t.slice(1, -1).trim()
  return t
}

export function braceArg(s: string, i: number): { val: string; end: number } | null {
  if (s[i] !== '{') return null
  const end = readGroup(s, i)
  return { val: s.slice(i + 1, end - 1).trim(), end }
}

export function scriptArg(s: string, i: number): { val: string; end: number } | null {
  let j = skipSpace(s, i + 1)
  if (s[j] === '{') {
    const end = readGroup(s, j)
    return { val: s.slice(j + 1, end - 1).trim(), end }
  }
  if (j < s.length) return { val: s[j], end: j + 1 }
  return null
}

export function withCoef(coef: string, extra: ComplexSlot[]): ComplexSlot[] {
  return coef ? [{ key: 'coef', label: '系数', value: coef }, ...extra] : extra
}
