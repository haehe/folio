/**
 * 离线代数引擎：基于 `@cortex-js/compute-engine` 的纯本地符号计算封装。
 *
 * 本文件只做纯函数式封装，零 DOM 依赖，可在 `node:test` 下直接运行。
 * 所有对外函数都包裹 `try/catch`：任意非法或半成品 LaTeX 永不抛错崩溃，
 * 一律返回 `null` 或 `{ status: 'skipped' }`。
 */

import { ComputeEngine, expand, numericValue } from '@cortex-js/compute-engine'
import type { Expression, MathJsonExpression } from '@cortex-js/compute-engine'
import { leftRightInner, readCommand, readGroup, skipSpace, splitProductFactors, stripSign, tokensToLatex } from './scan'
import { mergeTokenRange, tokenizeLatexTerms } from './tokens'
import { sanitizeLatex } from './ops'
import type { TermToken } from './types'

type Engine = ComputeEngine

/** 模块级单例：懒加载 ComputeEngine，避免无谓初始化与重复构造。 */
let engine: Engine | null = null
function getEngine(): Engine {
  if (!engine) engine = new ComputeEngine()
  return engine
}

export type DerivationEquivalenceStatus = 'equivalent' | 'mismatch' | 'skipped'
export interface DerivationEquivalenceResult {
  status: DerivationEquivalenceStatus
  reason?: string
}

/** 代数辅助前置校验结果：不满足时给出可展示的中文原因。 */
export interface AlgebraGuardResult {
  ok: boolean
  reason?: string
}

/**
 * 含微积分 / 拉氏变换 / 极限等非初等算子时无法用初等代数可靠判定，
 * 直接跳过（避免误报）。`\frac{d}{d…}` 与 `\frac{\mathrm{d}}{\mathrm{d}…}`
 * 识别为求导；`\partial` 识别偏导；`\mathcal{L}` 识别拉氏变换。
 */
const NON_ELEMENTARY_PATTERN =
  /\\(?:int|oint|iint|iiint|partial|lim|sum|prod)(?![a-zA-Z])|\\frac\s*\{\s*(?:\\mathrm\{d\}|d)\s*\}\s*\{\s*(?:\\mathrm\{d\}|d)|\\mathcal\s*\{\s*L\s*\}/g

/** 引擎自带常量符号（`isConstant` 在部分版本对 π/e 判定有误，这里显式兜底）。 */
const CONSTANT_SYMBOLS = new Set([
  'Pi',
  'ExponentialE',
  'ImaginaryUnit',
  'Infinity',
  'ComplexInfinity',
  'NotANumber',
  'True',
  'False',
  'Undefined',
  'Nothing',
])

function nonElementary(latex: string): boolean {
  NON_ELEMENTARY_PATTERN.lastIndex = 0
  return NON_ELEMENTARY_PATTERN.test(latex)
}

/** 在顶层（不在 `{}` 或 `\left…\right` 内）查找第一个 `=`，返回左右两侧。 */
function splitTopLevelEquals(latex: string): { lhs: string; rhs: string } | null {
  let brace = 0
  let leftRight = 0
  const s = latex
  for (let i = 0; i < s.length; i++) {
    const ch = s[i]
    if (ch === '\\') {
      let j = i + 1
      while (j < s.length && /[a-zA-Z]/.test(s[j])) j++
      const cmd = s.slice(i, j)
      if (cmd === '\\left') leftRight++
      else if (cmd === '\\right') leftRight = Math.max(0, leftRight - 1)
      i = j - 1
      continue
    }
    if (ch === '{') brace++
    else if (ch === '}') brace = Math.max(0, brace - 1)
    else if (ch === '=' && brace === 0 && leftRight === 0)
      return { lhs: s.slice(0, i).trim(), rhs: s.slice(i + 1).trim() }
  }
  return null
}

/**
 * 代数辅助共同拒绝的非初等/特殊算子：求和、微积分、极限、偏导、δ 以及
 * 花体/黑板粗体等装饰体。命中这些算子时严禁自动改写，避免破坏公式语义。
 */
const SPECIAL_ALGEBRA_PATTERN =
  /\\(?:iiint|iint|oint|int|sum|prod|lim|partial|delta|mathcal|mathbb|nabla)(?![a-zA-Z])/g

function hasSpecialAlgebraOps(latex: string): boolean {
  SPECIAL_ALGEBRA_PATTERN.lastIndex = 0
  return SPECIAL_ALGEBRA_PATTERN.test(latex)
}

/** 分式命令（约分化简仅适用于分式）。 */
const FRACTION_PATTERN = /\\(?:dfrac|tfrac|frac)(?![a-zA-Z])/g

function hasFraction(latex: string): boolean {
  FRACTION_PATTERN.lastIndex = 0
  return FRACTION_PATTERN.test(latex)
}

/**
 * 约分化简（Alt+S）前置校验：
 * 必须是分式，且不含求和/微积分/特殊算子；否则拒绝，绝不强行改写。
 * 除显式 `\frac` 外，负幂（如 `x^{-1}`）或复合乘积构成的非平凡分式同样放行。
 */
export function canSimplifyOrCancel(exprLatex: string): AlgebraGuardResult {
  const expr = (exprLatex ?? '').trim()
  if (hasSpecialAlgebraOps(expr)) return { ok: false, reason: '含求和/微积分/特殊算子，不支持自动约分' }
  if (hasFraction(expr)) return { ok: true }
  const split = splitRationalLatex(getEngine(), expr)
  if (split && split.den.is(1) !== true) return { ok: true }
  return { ok: false, reason: '约分化简仅适用于分式' }
}

/** 展开括号（Alt+E）前置校验：必须含括号，且不含非初等/特殊算子。 */
export function canExpandParens(exprLatex: string): AlgebraGuardResult {
  const expr = (exprLatex ?? '').trim()
  if (!(expr.includes('(') || expr.includes('\\left('))) return { ok: false, reason: '展开括号需选中含括号的表达式' }
  if (hasSpecialAlgebraOps(expr)) return { ok: false, reason: '含求和/微积分/特殊算子，不支持自动展开' }
  return { ok: true }
}

/** 提取公因式（Alt+F）前置校验：非空、不含顶层 `=`、不含积分/求和/极限等非初等算子。 */
export function canFactorOut(exprLatex: string): AlgebraGuardResult {
  const expr = (exprLatex ?? '').trim()
  if (!expr) return { ok: false, reason: '提公因式需先选中表达式' }
  if (splitTopLevelEquals(expr)) return { ok: false, reason: '含等号的完整等式不支持提公因式' }
  if (hasSpecialAlgebraOps(expr)) return { ok: false, reason: '含积分/求和/极限等非初等算子，不支持提公因式' }
  return { ok: true }
}

/** 解析一条输入为「可比对表达式」；失败返回 `null`。 */
function parseComparable(ce: Engine, latex: string, mode: 'one-sided' | 'two-sided'): Expression | null {
  const split = splitTopLevelEquals(latex)
  if (!split) {
    const parsed = ce.parse(latex)
    return parsed.isValid ? parsed : null
  }
  if (mode === 'two-sided') {
    // 双边：整条等式成立等价于 `LHS - RHS ≡ 0`。
    const lhs = ce.parse(split.lhs)
    const rhs = ce.parse(split.rhs)
    if (!lhs.isValid || !rhs.isValid) return null
    return lhs.add(rhs.neg())
  }
  // 单边链式：比较「当前侧」——有等号取右侧，无等号取整式。
  const rhs = ce.parse(split.rhs || split.lhs)
  return rhs.isValid ? rhs : null
}

/** 提取自由变量（排除内置常量）。 */
function freeVariables(ce: Engine, expr: Expression): string[] {
  const vars: string[] = []
  for (const sym of Array.from(expr.symbols)) {
    if (CONSTANT_SYMBOLS.has(sym)) continue
    try {
      if (ce.parse(sym).isConstant) continue
    } catch {
      /* 解析失败按变量处理 */
    }
    vars.push(sym)
  }
  return vars.sort()
}

function sameSet(a: string[], b: string[]): boolean {
  return a.length === b.length && a.every((v, i) => v === b[i])
}

/** 符号化简判定 `expr ≡ 0`：`true` / `false` / `undefined`（无法判定）。 */
function symbolicZero(ce: Engine, expr: Expression): boolean | undefined {
  const simplified = expr.simplify()
  const isZero = simplified.is(0)
  if (isZero === undefined) {
    const equalZero = simplified.isEqual(ce.parse('0'))
    return equalZero === undefined ? undefined : equalZero
  }
  if (isZero) return true
  // `is(0)` 判为 false 时，盒式 `add/neg` 组合可能留下「未能合并的零式」
  // （如 `\frac{1}{R}\cdot\frac{Js+b}{k} - \frac{Js+b}{Rk}`），
  // 用其序列化 LaTeX 重新解析再化简一次，确认是否实为 0，避免误报 mismatch。
  if (simplified.latex && !simplified.latex.startsWith('\\error')) {
    try {
      const rebuilt = ce.parse(simplified.latex).simplify()
      if (rebuilt.is(0) === true) return true
    } catch {
      /* 重建失败则维持原判定 */
    }
  }
  return false
}

/** 确定性伪随机数发生器：数值采样对测试可复现。 */
function mulberry32(seed: number): () => number {
  let a = seed >>> 0
  return () => {
    a |= 0
    a = (a + 0x6d2b79f5) | 0
    let t = Math.imul(a ^ (a >>> 15), 1 | a)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

/** 采样一个避奇点的实数（远离 0 与常见极点附近）。 */
function sampleValue(rand: () => number): number {
  let v = (rand() - 0.5) * 12
  if (Math.abs(v) < 0.75) v += v < 0 ? -1 : 1
  return v
}

/** 数值采样：把自由变量代入多组实数，验证差值是否恒为 0（容差 1e-7）。 */
function numericZero(ce: Engine, diff: Expression, vars: string[]): boolean {
  const rand = mulberry32(0x51f0e)
  for (let i = 0; i < 12; i++) {
    const subs: Record<string, number> = {}
    for (const v of vars) subs[v] = sampleValue(rand)
    let value: unknown
    try {
      value = numericValue(diff.subs(subs).N())
    } catch {
      continue
    }
    // 遇到奇点（非有限数）跳过该采样点，不据以判定。
    if (typeof value === 'number' && Number.isFinite(value) && Math.abs(value) > 1e-7) return false
  }
  return true
}

/**
 * 判定相邻两步推导是否等价。
 *
 * - `one-sided`（单边链式）：比对两侧的「当前侧」——有等号取右侧，无等号取整式；
 * - `two-sided`（双边）：把整条等式化为 `LHS - RHS` 后比较其等价性。
 *
 * 检测到非初等算子、自由变量集合不一致、或公式无法解析时返回 `skipped`，
 * 绝不误报 mismatch；纯代数变换先符号化简，再数值采样验证。
 */
export function checkDerivationEquivalence(
  prevLatex: string,
  nextLatex: string,
  mode: 'one-sided' | 'two-sided' = 'one-sided',
): DerivationEquivalenceResult {
  try {
    const prev = (prevLatex ?? '').trim()
    const next = (nextLatex ?? '').trim()
    if (!prev || !next) return { status: 'skipped', reason: '空公式' }
    if (nonElementary(prev) || nonElementary(next))
      return { status: 'skipped', reason: '含微积分/极限/求和等非初等算子' }

    const ce = getEngine()
    const prevExpr = parseComparable(ce, prev, mode)
    const nextExpr = parseComparable(ce, next, mode)
    if (!prevExpr || !nextExpr) return { status: 'skipped', reason: '公式无法解析' }

    const prevVars = freeVariables(ce, prevExpr)
    const nextVars = freeVariables(ce, nextExpr)
    if (!sameSet(prevVars, nextVars))
      return { status: 'skipped', reason: '自由变量集合不一致（可能做了近似或换元）' }

    const diff = prevExpr.add(nextExpr.neg())
    const zero = symbolicZero(ce, diff)
    if (zero === false) return { status: 'mismatch' }
    if (zero === true) return { status: 'equivalent' }
    // 符号化简无法判定时，交由数值采样验证。
    return numericZero(ce, diff, prevVars) ? { status: 'equivalent' } : { status: 'mismatch' }
  } catch {
    return { status: 'skipped', reason: '代数引擎处理失败' }
  }
}

/** 从表达式中提取任意用户输入的因子 c，生成 `c \left( 各项 / c \right)`（支持非整除强提）。 */
export function factorOutLatex(exprLatex: string, factorLatex: string): string | null {
  if (!canFactorOut(exprLatex).ok) return null
  try {
    const expr = (exprLatex ?? '').trim()
    const factor = (factorLatex ?? '').trim()
    if (!expr || !factor) return null
    const ce = getEngine()
    const quotient = ce.parse(`\\frac{${expr}}{${factor}}`).simplify()
    if (!quotient.isValid) return null
    const q = quotient.latex
    if (!q || q.startsWith('\\error')) return null
    return `${factor} \\left( ${q} \\right)`
  } catch {
    return null
  }
}

/** 括号展开 / 乘入分配律。 */
export function expandParensLatex(exprLatex: string): string | null {
  if (!canExpandParens(exprLatex).ok) return null
  try {
    const expr = (exprLatex ?? '').trim()
    if (!expr) return null
    const ce = getEngine()
    const parsed = ce.parse(expr)
    if (!parsed.isValid) return null
    const result = expand(parsed)
    if (!result || !result.isValid) return null
    const latex = result.latex
    return latex && !latex.startsWith('\\error') ? latex : null
  } catch {
    return null
  }
}

/** 分子/分母公因式约分与同类项合并。 */
export function simplifyOrCancelLatex(exprLatex: string): string | null {
  if (!canSimplifyOrCancel(exprLatex).ok) return null
  try {
    const expr = (exprLatex ?? '').trim()
    if (!expr) return null
    const ce = getEngine()
    const result = ce.parse(expr).simplify()
    if (!result.isValid) return null
    const latex = result.latex
    return latex && !latex.startsWith('\\error') ? latex : null
  } catch {
    return null
  }
}

// —— 分配律单步展开 / 约分化简（v0.3.0 第四轮） ——

interface SignedTerm {
  sign: '+' | '-'
  body: string
}

/** 按顶层 `+` / `-` 分解为带符号项（`\cdot` 乘积链整体作为一项）。 */
function decomposeSignedTerms(latex: string): SignedTerm[] | null {
  const parsed = tokenizeLatexTerms(latex)
  if (!parsed.canTokenize || !parsed.tokens.length) return null
  const terms: SignedTerm[] = []
  let pending: '+' | '-' = '+'
  let parts: TermToken[] = []
  const flush = () => {
    const joined = parts.map((t) => t.raw).join(' ').trim()
    parts = []
    if (!joined) return
    const e = stripSign(joined)
    const sign: '+' | '-' = (pending === '-') !== (e.sign === '-') ? '-' : '+'
    terms.push({ sign, body: e.body })
  }
  for (const t of parsed.tokens) {
    if (t.kind === 'op' && (t.raw === '+' || t.raw === '-')) {
      flush()
      pending = t.raw === '-' ? '-' : '+'
      continue
    }
    parts.push(t)
  }
  flush()
  return terms.length ? terms : null
}

/** 把带符号项序列化回规范求和 LaTeX（首项负号前缀 `- `，其后 ` + ` / ` - `）。 */
function serializeSignedTerms(terms: SignedTerm[]): string {
  let out = ''
  for (let i = 0; i < terms.length; i++) {
    const t = terms[i]
    if (i === 0) out = (t.sign === '-' ? '- ' : '') + t.body
    else out += (t.sign === '-' ? ' - ' : ' + ') + t.body
  }
  return out
}

/** 取反一组带符号项（把每个 `+`/`-` 翻转）。 */
function negateSignedTerms(terms: SignedTerm[]): SignedTerm[] {
  return terms.map((t) => ({ sign: t.sign === '-' ? '+' : '-', body: t.body }))
}

function isMulOpToken(raw: string): boolean {
  return raw === '\\cdot' || raw === '\\times' || raw === '*'
}

function readLeftRightTerm(raw: string): { inner: string; rest: string } | null {
  const s = (raw ?? '').trim()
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
        k = skipSpace(s, end)
        if (k >= s.length) return null
        if (s[k] === '\\') k = readCommand(s, k)
        else k++
        continue
      }
      if (cmd === '\\right') {
        depth--
        if (depth === 0) {
          let m = skipSpace(s, end)
          if (m >= s.length) return { inner: s.slice(innerStart, k).trim(), rest: '' }
          if (s[m] === '\\') m = readCommand(s, m)
          else m++
          return { inner: s.slice(innerStart, k).trim(), rest: s.slice(skipSpace(s, m)).trim() }
        }
        k = skipSpace(s, end)
        if (k >= s.length) return null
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

/** 提取单个 token 最外层括号的「内部表达式 + 尾随幂次」；非括号 token 返回 null。 */
function parenBase(raw: string): { inner: string; power: string | null } | null {
  const s = (raw ?? '').trim()
  if (!s) return null
  if (s[0] === '(') {
    const end = readGroup(s, 0)
    if (s[end - 1] !== ')') return null
    const inner = s.slice(1, end - 1).trim()
    const rest = s.slice(end).trim()
    if (!rest) return { inner, power: null }
    const m = /^\^\s*(.+)$/.exec(rest)
    return m ? { inner, power: m[1].trim() } : null
  }
  const lr = leftRightInner(s)
  if (lr !== null) return { inner: lr, power: null }
  const lrTerm = readLeftRightTerm(s)
  if (lrTerm) {
    if (!lrTerm.rest) return { inner: lrTerm.inner, power: null }
    const m = /^\^\s*(.+)$/.exec(lrTerm.rest)
    return m ? { inner: lrTerm.inner, power: m[1].trim() } : null
  }
  return null
}

/** 用 replacement 替换 token 区间 [from, to]，并做一次规范清理。 */
function rebuildTokensRange(tokens: TermToken[], from: number, to: number, replacement: string): string {
  const parts: string[] = []
  const head = tokensToLatex(tokens.slice(0, from))
  if (head) parts.push(head)
  if (replacement.trim()) parts.push(replacement.trim())
  const tail = tokensToLatex(tokens.slice(to + 1))
  if (tail) parts.push(tail)
  return sanitizeLatex(parts.join(' '))
}

/**
 * 针对选中的 token 区间做括号展开：
 * - 单选一个外层是 `(...)` / `\left(...\right)` 的括号项时，扫描其紧邻顶层乘积链
 *   （经 `\cdot` / `\times` / `*` 或相邻项连接），若存在相邻乘积因子则执行**单步分配律**
 *   （保留相邻因子不展开，前导 `-` 正确分配到每一项）；
 * - 多选（`fromIdx < toIdx`）时整体交给 `expandParensLatex` 完整展开；
 * - 其余（带幂次 / 去外层括号 / 前紧邻负号）按保守语义交给 `expandParensLatex` 或去括号。
 */
export function expandSelectedInLatex(fullLatex: string, fromIdx: number, toIdx: number): string | null {
  try {
    const src = (fullLatex ?? '').trim()
    if (!src) return null
    const parsed = tokenizeLatexTerms(src)
    if (!parsed.canTokenize || !parsed.tokens.length) return null
    const tokens = parsed.tokens
    const a = Math.max(0, Math.min(fromIdx, toIdx))
    const b = Math.min(tokens.length - 1, Math.max(fromIdx, toIdx))
    if (a > b) return null

    // 多 token 选区：整体完整展开。
    if (a < b) {
      const selected = tokens.slice(a, b + 1)
      if (!selected.some((t) => t.kind === 'term')) return null
      const expr = mergeTokenRange(tokens, a, b)
      const expanded = expandParensLatex(expr)
      if (!expanded) return null
      const leadingMinus = a > 0 && tokens[a - 1].kind === 'op' && tokens[a - 1].raw === '-'
      if (!leadingMinus) return rebuildTokensRange(tokens, a, b, expanded)
      const terms = decomposeSignedTerms(expanded)
      return rebuildTokensRange(tokens, a - 1, b, terms ? serializeSignedTerms(negateSignedTerms(terms)) : expanded)
    }

    // 单 token 选区。
    const tok = tokens[a]
    if (tok.kind !== 'term') return null
    const base = parenBase(tok.raw)
    if (!base) return null

    // 扫描紧邻顶层乘积链。
    let lo = a
    while (lo > 0) {
      const left = tokens[lo - 1]
      if (left.kind === 'term') {
        lo -= 1
        continue
      }
      if (left.kind === 'op' && isMulOpToken(left.raw)) {
        if (lo - 2 >= 0 && tokens[lo - 2].kind === 'term') {
          lo -= 2
          continue
        }
        break
      }
      break
    }
    let hi = a
    while (hi < tokens.length - 1) {
      const right = tokens[hi + 1]
      if (right.kind === 'term') {
        hi += 1
        continue
      }
      if (right.kind === 'op' && isMulOpToken(right.raw)) {
        if (hi + 2 < tokens.length && tokens[hi + 2].kind === 'term') {
          hi += 2
          continue
        }
        break
      }
      break
    }

    const factors: string[] = []
    let selFactorIdx = -1
    for (let i = lo; i <= hi; i++) {
      if (tokens[i].kind !== 'term') continue
      if (i === a) selFactorIdx = factors.length
      factors.push(tokens[i].raw)
    }
    if (selFactorIdx < 0) return null
    const leftFactors = factors.slice(0, selFactorIdx).join(' \\cdot ')
    const rightFactors = factors.slice(selFactorIdx + 1).join(' \\cdot ')
    const hasAdjacent = leftFactors !== '' || rightFactors !== ''
    const leadingMinus = lo > 0 && tokens[lo - 1].kind === 'op' && tokens[lo - 1].raw === '-'

    // 单步分配律：有相邻乘积因子且无尾随幂次、内部含至少两个带符号项。
    if (hasAdjacent && base.power === null) {
      const terms = decomposeSignedTerms(base.inner)
      if (terms && terms.length >= 2) {
        const pieces: SignedTerm[] = terms.map((t) => ({
          sign: t.sign,
          body: [leftFactors, t.body, rightFactors].filter(Boolean).join(' \\cdot '),
        }))
        if (!leadingMinus) return rebuildTokensRange(tokens, lo, hi, serializeSignedTerms(pieces))
        return rebuildTokensRange(tokens, lo - 1, hi, serializeSignedTerms(negateSignedTerms(pieces)))
      }
      return null
    }

    // 带幂次：整体交给 expandParensLatex（保持相邻因子 / 前导负号绑定）。
    if (base.power !== null) {
      const expanded = expandParensLatex(tok.raw)
      if (!expanded) return null
      const needsParens = hasAdjacent || leadingMinus
      return rebuildTokensRange(tokens, lo, hi, needsParens ? `(${expanded})` : expanded)
    }

    // 前紧邻负号去括号：`x - (a - b)` → `x - a + b`。
    if (leadingMinus) {
      const terms = decomposeSignedTerms(base.inner)
      if (!terms) return null
      return rebuildTokensRange(tokens, lo - 1, hi, serializeSignedTerms(negateSignedTerms(terms)))
    }

    // 其余：去外层多余括号（内部含乘积时展开）。
    const expanded = expandParensLatex(base.inner)
    return rebuildTokensRange(tokens, lo, hi, expanded ?? base.inner)
  } catch {
    return null
  }
}

// —— 有理分式统一分解（基于 ComputeEngine MathJSON AST） ——

type MathJson = MathJsonExpression

/** MathJSON 节点头（函数名；非函数节点返回 null）。 */
function jsonHead(json: MathJson): string | null {
  if (Array.isArray(json)) return typeof json[0] === 'string' ? json[0] : null
  if (json && typeof json === 'object') {
    const fn = (json as { fn?: unknown }).fn
    if (Array.isArray(fn)) return typeof fn[0] === 'string' ? fn[0] : null
  }
  return null
}

/** MathJSON 节点参数（函数对象 `{ fn: [...] }` 或简写 `[...]`）。 */
function jsonArgs(json: MathJson): MathJson[] {
  if (Array.isArray(json)) return json.slice(1) as MathJson[]
  if (json && typeof json === 'object') {
    const fn = (json as { fn?: unknown }).fn
    if (Array.isArray(fn)) return fn.slice(1) as MathJson[]
  }
  return []
}

/** 若节点是 `["Negate", x]`，返回被取反的 `x`；否则 null。 */
function jsonNegated(json: MathJson): MathJson | null {
  if (jsonHead(json) === 'Negate') {
    const args = jsonArgs(json)
    if (args.length === 1) return args[0]
  }
  return null
}

/** 由「乘积因子列表」构造规范乘积表达式。 */
function boxProduct(ce: Engine, factors: MathJson[]): Expression {
  if (!factors.length) return ce.expr(1)
  if (factors.length === 1) return ce.expr(factors[0])
  return ce.expr(['Multiply', ...factors] as unknown as MathJsonExpression)
}

/**
 * 把某个 MathJSON 因子递归拆成「分子因子 + 分母因子」：
 * - 递归剥离外层 `Delimiter`（如 `(R \cdot \frac{(Js+b)}{R})`）；
 * - `Divide[N, D]`：N 的分子 × D 的分母进分子，N 的分母 × D 的分子进分母；
 * - `Negate[x]`：负号归到分子；
 * - `Multiply` / `InvisibleOperator`：逐因子分解，非分式因子进分子；
 * - 负幂 `Power[base, Negate[n]]` / `Power[base, -n]`：正幂化后进分母。
 */
function decomposeRational(json: MathJson, num: MathJson[], den: MathJson[]): void {
  while (jsonHead(json) === 'Delimiter' && jsonArgs(json).length === 1) json = jsonArgs(json)[0]
  const head = jsonHead(json)
  const args = jsonArgs(json)

  if (head === 'Divide' && args.length === 2) {
    const numN: MathJson[] = []
    const denN: MathJson[] = []
    const numD: MathJson[] = []
    const denD: MathJson[] = []
    decomposeRational(args[0], numN, denN)
    decomposeRational(args[1], numD, denD)
    num.push(...numN, ...denD)
    den.push(...denN, ...numD)
    return
  }

  if (head === 'Negate' && args.length === 1) {
    const n: MathJson[] = []
    const d: MathJson[] = []
    decomposeRational(args[0], n, d)
    const numPart: MathJson = n.length === 1 ? n[0] : (['Multiply', ...n] as unknown as MathJson)
    num.push(['Negate', numPart] as unknown as MathJson)
    den.push(...d)
    return
  }

  if (head === 'Multiply' || head === 'InvisibleOperator') {
    for (const factor of args) {
      const sub = decomposeOneRational(factor)
      if (sub) {
        num.push(...sub.num)
        den.push(...sub.den)
      } else {
        num.push(factor)
      }
    }
    return
  }

  if (head === 'Power' && args.length === 2) {
    const exp = args[1]
    if (typeof exp === 'number' && exp < 0) {
      den.push(['Power', args[0], -exp] as unknown as MathJson)
      return
    }
    const negated = jsonNegated(exp)
    if (negated !== null) {
      den.push(['Power', args[0], negated] as unknown as MathJson)
      return
    }
    num.push(json)
    return
  }

  num.push(json)
}

function decomposeOneRational(json: MathJson): { num: MathJson[]; den: MathJson[] } | null {
  const num: MathJson[] = []
  const den: MathJson[] = []
  decomposeRational(json, num, den)
  if (!num.length && !den.length) return null
  return { num, den }
}

/**
 * 统一有理分式分解：把 `expr` 拆成规范总分子 `num` 与总分母 `den`。
 * 例：`R \cdot \frac{(Js+b)}{R}` → `num = R \cdot (Js+b)`、`den = R`；
 *     复合分式 `\frac{Js+b}{\frac{1}{R} \cdot k}` → `num = R(Js+b)`、`den = k`。
 * 若表达式不构成分式（无任何分母因子）返回 `null`。
 */
export function splitRationalAst(ce: Engine, expr: Expression): { num: Expression; den: Expression } | null {
  try {
    const one = decomposeOneRational(expr.json)
    if (!one || !one.den.length) return null
    const num = boxProduct(ce, one.num)
    const den = boxProduct(ce, one.den)
    if (!num.isValid || !den.isValid) return null
    return { num, den }
  } catch {
    return null
  }
}

/** 用 raw 形式解析（不做数值约分 / 去括号），保留源表达式结构供分式分解。 */
function parseRaw(ce: Engine, latex: string): Expression | null {
  const expr = ce.parse(latex, { form: 'raw' })
  return expr && expr.isValid ? expr : null
}

/** 以 raw 形式解析并做有理分式分解。 */
function splitRationalLatex(ce: Engine, latex: string): { num: Expression; den: Expression } | null {
  const expr = parseRaw(ce, latex)
  if (!expr) return null
  return splitRationalAst(ce, expr)
}

/** 把公因式拆成乘积原子因子（和式因子保留整体），供快捷胶囊去重展示。 */
function factorAtoms(latex: string): string[] {
  const s = (latex ?? '').trim()
  if (!s) return []
  const parsed = tokenizeLatexTerms(s)
  if (!parsed.canTokenize) return [s]
  const hasAddSub = parsed.tokens.some((t) => t.kind === 'op' && (t.raw === '+' || t.raw === '-'))
  if (hasAddSub) return [s]
  const factors = splitProductFactors(s)
  if (factors && factors.length > 1) {
    return factors.map((f) => f.trim()).filter((f) => f && !/[+=]/.test(f))
  }
  return [s]
}

function dedupe(list: string[]): string[] {
  const seen = new Set<string>()
  const out: string[] = []
  for (const item of list) {
    const k = (item ?? '').trim()
    if (!k || seen.has(k)) continue
    seen.add(k)
    out.push(k)
  }
  return out
}

/**
 * 约分化简前的因子建议：基于 `splitRationalAst` 分解总分子/总分母，
 * 计算 `S = simplify(num/den)`，据此推导可约去的默认整约因子 G，
 * 并拆解出快捷选项（首项为默认整约因子）。
 */
export function suggestCancelFactors(exprLatex: string): { defaultFactor: string; options: string[] } | null {
  try {
    if (!canSimplifyOrCancel(exprLatex).ok) return null
    const ce = getEngine()
    const split = splitRationalLatex(ce, exprLatex)
    if (!split) return null
    const { num, den } = split
    const S = ce.expr(['Divide', num.json, den.json] as unknown as MathJsonExpression).simplify()
    if (!S.isValid) return null
    let G: Expression
    const sArgs = jsonHead(S.json) === 'Divide' ? jsonArgs(S.json) : []
    if (sArgs.length === 2) {
      // 仍为分式：以 den / S.den 计算约去的公因式。
      G = ce.expr(['Divide', den.json, sArgs[1]] as unknown as MathJsonExpression).simplify()
    } else {
      // 分母完全约掉：整约因子即分母自身。
      G = den
    }
    if (!G.isValid) return null
    const trivial = G.is(1) === true || G.is(-1) === true || G.is(0) === true
    const defaultFactor = trivial ? '' : G.latex
    if (!trivial) {
      const check = ce.expr(['Divide', num.json, G.json] as unknown as MathJsonExpression).simplify()
      if (!check.isValid) return { defaultFactor: '', options: [] }
    }
    const options = dedupe([defaultFactor, ...factorAtoms(defaultFactor)]).slice(0, 6)
    return { defaultFactor, options }
  } catch {
    return null
  }
}

/**
 * 按指定公因式 c 约分：`newNum = simplify(num/c)`、`newDen = simplify(den/c)`；
 * 分母约成 1 去分母、约成 -1 取反、否则重建分式。未传因子时回退整约。
 *
 * 返回非空结果前运行等价性守卫：`checkDerivationEquivalence(expr, result)`，
 * 一旦判为 `mismatch` 绝不返回错误结果（避免复合分式错约）。
 */
export function cancelFactorInFractionLatex(exprLatex: string, factorLatex?: string): string | null {
  try {
    const expr = (exprLatex ?? '').trim()
    if (!expr) return null
    const factor = (factorLatex ?? '').trim()
    if (!factor) return simplifyOrCancelLatex(expr)
    if (!canSimplifyOrCancel(expr).ok) return null
    const ce = getEngine()
    const split = splitRationalLatex(ce, expr)
    if (!split) return null
    const c = ce.parse(factor)
    if (!c.isValid) return null
    const cJson = c.json
    const newNum = ce.expr(['Divide', split.num.json, cJson] as unknown as MathJsonExpression).simplify()
    if (!newNum.isValid || !newNum.latex || newNum.latex.startsWith('\\error')) return null
    const newDen = ce.expr(['Divide', split.den.json, cJson] as unknown as MathJsonExpression).simplify()
    if (!newDen.isValid || !newDen.latex || newDen.latex.startsWith('\\error')) return null
    let result: string
    if (newDen.is(1) === true) {
      result = newNum.latex
    } else if (newDen.is(-1) === true) {
      const neg = newNum.neg().simplify()
      if (!neg.isValid || !neg.latex || neg.latex.startsWith('\\error')) return null
      result = neg.latex
    } else {
      result = `\\frac{${newNum.latex}}{${newDen.latex}}`
    }
    // 等价性守卫：对非初等算子表达式跳过（引擎已前置拒绝特殊算子），其余必须等价。
    if (nonElementary(expr) || nonElementary(result)) return result
    const guard = checkDerivationEquivalence(expr, result, 'one-sided')
    if (guard.status === 'mismatch') return null
    return result
  } catch {
    return null
  }
}
