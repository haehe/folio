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

/**
 * 解析一行 Markdown 为推导步骤数据（支持 `$$…$$` 与整行 `$…$`，容忍缺省公式的纯文本行）。
 */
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
      const remainder = s.slice(close + 2).trimStart()
      let note: string | undefined
      if (remainder.startsWith('//')) note = remainder.slice(2).trim() || undefined
      else if (remainder.includes('//')) note = remainder.slice(remainder.indexOf('//') + 2).trim() || undefined
      return { latex, note, done }
    }
  }
  // 整行单美元公式：仅当 `$…$` 恰好包裹整行（右侧紧邻 `// 批注` 或行尾）时按公式解析。
  if (s.startsWith('$') && !s.startsWith('$$') && s.length >= 2) {
    const close = s.indexOf('$', 1)
    if (close > 1) {
      const remainder = s.slice(close + 1)
      if (/^\s*(\/\/[\s\S]*)?$/.test(remainder)) {
        const latex = s.slice(1, close).trim()
        const ni = remainder.indexOf('//')
        const note = ni >= 0 ? remainder.slice(ni + 2).trim() || undefined : undefined
        return { latex, note, done }
      }
    }
  }
  return { latex: s, note: undefined, done }
}

/** 判断一行是否为「整行公式」：`$$…$$` 或 `$…$` 恰好包裹整行（可带 `∎` 前缀与 `// 批注`）。 */
export function isWholeLineFormula(text: string): boolean {
  let s = (text ?? '').trim()
  if (!s) return false
  if (s.startsWith('∎')) s = s.slice(1).trimStart()
  if (s.startsWith('$$')) {
    const close = s.indexOf('$$', 2)
    return close >= 0
  }
  if (s.startsWith('$') && s.length >= 2) {
    const close = s.indexOf('$', 1)
    if (close <= 1) return false
    return /^\s*(\/\/[\s\S]*)?$/.test(s.slice(close + 1))
  }
  return false
}

/** 把推导步骤数据编码为标准 Markdown 行（兼容现有 outline 编解码与外部编辑器）。 */
export function formatDerivationRow(data: DerivationRowData): string {
  const math = '$$' + (data.latex ?? '').trim() + '$$'
  const note = data.note?.trim() ? ' // ' + data.note.trim() : ''
  return (data.done ? '∎ ' : '') + math + note
}

// —— 折叠展示「首行 = 结论」（v0.2.1 收尾） ——

/** 顶层关系符（多字符命令在前，避免与 `<`、`>` 等单字符混淆）。 */
const RELATION_COMMANDS = ['\\equiv', '\\approx', '\\le', '\\ge'] as const

interface RelationSpan {
  index: number
  op: string
}

/**
 * 扫描 LaTeX 中的顶层关系符（`=`、`\equiv`、`\approx`、`\le`、`\ge`、`<`、`>`），
 * 跳过 `{}`、`()`、`[]` 与 `\left…\right` 内部；返回按出现顺序排列的 `{ index, op }`。
 */
function topLevelRelationSpans(s: string): RelationSpan[] {
  const spans: RelationSpan[] = []
  const stack: string[] = []
  const open = new Set(['{', '(', '['])
  const close = new Set(['}', ')', ']'])
  const alpha = /[a-zA-Z]/
  let i = 0
  const n = s.length
  while (i < n) {
    const ch = s[i]
    if (ch === '\\') {
      let j = i + 1
      while (j < n && alpha.test(s[j])) j++
      const cmd = s.slice(i, j)
      if (stack.length === 0) {
        const rel = RELATION_COMMANDS.find((c) => c === cmd)
        if (rel) spans.push({ index: i, op: rel })
      }
      if ((cmd === '\\left' || cmd === '\\right') && j < n) {
        const delim = s[j]
        if (cmd === '\\left') stack.push(delim)
        else {
          const k = stack.lastIndexOf(delim)
          if (k >= 0) stack.splice(k, 1)
          else stack.pop()
        }
        i = j + 1
        continue
      }
      i = j
      continue
    }
    if (stack.length === 0 && (ch === '=' || ch === '<' || ch === '>')) {
      spans.push({ index: i, op: ch })
      i++
      continue
    }
    if (open.has(ch)) stack.push(ch)
    else if (close.has(ch)) stack.pop()
    i++
  }
  return spans
}

/**
 * 把一条多步推导折叠为 `首行 = 结论`：
 * - 取 `descendantLatexs` 中最后一个非空公式作为结论行；无有效后代时原样返回 `firstLatex`。
 * - 首行取第一个顶层关系符左侧（无关系符则取整行），结论行取最后一个顶层关系符及其右侧
 *   （无关系符则以 `=` 连接整行结论）。
 * - 任一侧为空时安全回退为 `firstLatex`。
 */
export function buildCollapsedDerivationLatex(firstLatex: string, descendantLatexs: string[]): string {
  const first = (firstLatex ?? '').trim()
  if (!first) return first
  const last = [...(descendantLatexs ?? [])]
    .reverse()
    .map((s) => (s ?? '').trim())
    .find((s) => s.length > 0)
  if (!last) return first

  const firstOp = topLevelRelationSpans(first)[0]
  const lhs = firstOp ? first.slice(0, firstOp.index).trim() : first

  const lastSpans = topLevelRelationSpans(last)
  const lastOp = lastSpans[lastSpans.length - 1]
  const relOp = lastOp ? lastOp.op : '='
  const rhs = lastOp ? last.slice(lastOp.index + lastOp.op.length).trim() : last

  if (!lhs || !rhs) return first
  return `${lhs} ${relOp} ${rhs}`
}

/**
 * 从一段 Markdown 文本中收集公式 LaTeX：优先提取所有 `$$…$$` 块；
 * 若一段文本没有任何 `$$` 包裹，则退化为逐行解析裸公式（剥离 `∎ ` 与 `// 批注`）。
 */
export function collectFormulaLatex(text: string): string[] {
  const body = (text ?? '').replace(/\r\n/g, '\n')
  const out: string[] = []
  const re = /\$\$([\s\S]*?)\$\$/g
  let m: RegExpExecArray | null
  while ((m = re.exec(body))) {
    const latex = m[1].trim()
    if (latex) out.push(latex)
  }
  if (out.length) return out
  for (const raw of body.split('\n')) {
    let s = raw.trim()
    if (!s) continue
    if (s.startsWith('∎')) s = s.slice(1).trimStart()
    s = s.replace(/\/\/.*$/, '').trim()
    if (s && !s.startsWith('$$')) out.push(s)
  }
  return out
}
