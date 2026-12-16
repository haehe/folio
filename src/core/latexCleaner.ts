import katex from 'katex'

export interface LatexCleanResult {
  ok: boolean
  latex: string
  equationTag?: string
  error?: string
}

/** 显式编号（`\tag{}` / `\quad (...)`）允许裸整数；孤立结尾编号要求带小数或字母，避免误伤 `0 (3)`。 */
const explicitTag = /^(?:[A-Za-z]?\d+(?:\.\d+)?|[A-Za-z]\.\d+)$/
const looseTag = /^(?:[A-Za-z]\.\d+|[A-Za-z]\d+(?:\.\d+)?|\d+\.\d+)$/

function stripOuterDelimiters(s: string): string {
  let t = s
  const strip = (start: string, end: string) => {
    if (t.startsWith(start) && t.endsWith(end) && t.length >= start.length + end.length) {
      const inner = t.slice(start.length, t.length - end.length).trim()
      if (inner) t = inner
    }
  }
  strip('$$', '$$')
  strip('\\[', '\\]')
  strip('\\(', '\\)')
  strip('$', '$')
  return t
}

/** 剥离末尾孤立公式编号（绝不误伤 `f(x)`、`\sin(x)`、`(a+b)` 等表达式内部括号）。 */
function extractEquationTag(s: string): { latex: string; tag?: string } {
  // 1. \tag{...}
  let m = /(\s*)\\tag\{([^{}]+)\}\s*$/.exec(s)
  if (m && explicitTag.test(m[2].trim())) return { latex: s.slice(0, m.index), tag: m[2].trim() }
  // 2. \quad / \qquad 后跟 (tag) 或 [tag]
  m = /(\s*\\(?:qquad|quad))\s*[([（]([^()[\]（）]+)[)\]）]\s*$/.exec(s)
  if (m && explicitTag.test(m[2].trim())) return { latex: s.slice(0, m.index), tag: m[2].trim() }
  // 3. 末尾空白后的孤立 (tag) / （tag） / [tag]
  m = /(\s+)[([（]([^()[\]（）]+)[)\]）]\s*$/.exec(s)
  if (m && looseTag.test(m[2].trim())) return { latex: s.slice(0, m.index), tag: m[2].trim() }
  return { latex: s }
}

/** 单行规整：OCR 的多行 / 顶层 `\\` 统一折叠为单行 `\begin{aligned} ... \end{aligned}`，输出绝不含原始换行。 */
function toSingleLine(latex: string): string {
  if (latex.includes('\\begin{')) return latex.replace(/\s*\n\s*/g, ' ').trim()
  const hasBreak = latex.includes('\n') || /\\\\/.test(latex)
  if (!hasBreak) return latex.replace(/\s*\n\s*/g, ' ').trim()
  const rows = latex
    .split(/\n|\\\\/)
    .map((row) => row.trim())
    .filter(Boolean)
  if (rows.length <= 1) return rows[0] ?? ''
  return '\\begin{aligned} ' + rows.join(' \\\\ ') + ' \\end{aligned}'
}

function repairLatex(latex: string): string {
  let t = latex.trim()
  // 末尾孤立反斜杠
  t = t.replace(/\\+$/, '')
  // 未成对 \left / \right
  const leftCount = (t.match(/\\left\b/g) ?? []).length
  const rightCount = (t.match(/\\right\b/g) ?? []).length
  if (leftCount > rightCount) {
    t += ' \\right.'.repeat(leftCount - rightCount)
  } else if (rightCount > leftCount) {
    let excess = rightCount - leftCount
    t = t.replace(/\\right\b/g, () => (excess-- > 0 ? '' : '\\right'))
  }
  // 未闭合花括号
  let open = 0
  let close = 0
  for (const ch of t) {
    if (ch === '{') open++
    else if (ch === '}') close++
  }
  if (open > close) {
    t += '}'.repeat(open - close)
  } else if (close > open) {
    let excess = close - open
    while (excess-- > 0) {
      const idx = t.lastIndexOf('}')
      if (idx < 0) break
      t = t.slice(0, idx) + t.slice(idx + 1)
    }
  }
  return t
}

/** 清洗并校验 OCR LaTeX：仅通过 KaTeX 校验时返回 `ok: true`。 */
export function cleanAndValidateLatex(raw: string): LatexCleanResult {
  let latex = (raw ?? '').replace(/\r\n/g, '\n').trim()
  if (!latex) return { ok: false, latex: '', error: '空公式' }
  latex = stripOuterDelimiters(latex)
  if (!latex) return { ok: false, latex: '', error: '空公式' }
  const tag = extractEquationTag(latex)
  latex = toSingleLine(tag.latex)
  latex = repairLatex(latex)
  try {
    katex.renderToString(latex, {
      displayMode: true,
      throwOnError: true,
      strict: 'ignore',
      trust: false,
      maxSize: 30,
      maxExpand: 600,
    })
  } catch (e) {
    return { ok: false, latex, error: e instanceof Error ? e.message : String(e) }
  }
  return tag.tag !== undefined ? { ok: true, latex, equationTag: tag.tag } : { ok: true, latex }
}
