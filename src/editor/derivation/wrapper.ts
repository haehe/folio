/**
 * 包裹型容器解析与重建：积分 / 求和 / 连乘 / 极限 / 求导 / 偏导 / 根式。
 *
 * 一个包裹型项被建模为「外壳（head/tail + 参数槽位） + 内部式（body）」，
 * 支持下钻编辑外壳参数、拖入内部式以及拆壳外置。
 */

import type { WrapperStructure } from './types'
import { braceArg, readGroup, scriptArg, skipSpace, stripOuterDelims, withCoef } from './scan'
import { tokenizeLatexTerms } from './tokens'
import { insertTermIntoLatex, sanitizeLatex } from './ops'

function splitDifferential(body: string): { body: string; tail: string; diff: string } {
  const m = /^(.*?)(\\,|\\;|\\:|\\!)?\s*d([a-zA-Z])\s*$/.exec(body)
  if (m) {
    return { body: (m[1] || '').trim(), tail: (m[2] || '') + 'd' + m[3], diff: m[3] }
  }
  return { body: body.trim(), tail: '', diff: 'x' }
}

/** 解析包裹型容器（积分/求和/连乘/极限/求导/偏导/根式）为「外壳 + 内部式」。 */
export function parseWrapperTerm(raw: string): WrapperStructure | null {
  const s = raw.trim()
  if (!s) return null

  const big = /^\\(int|sum|prod|lim)(?![a-zA-Z])/.exec(s)
  if (big) {
    const kind = big[1] as 'int' | 'sum' | 'prod' | 'lim'
    const coeff = s.slice(0, big.index).trim()
    let i = big.index + big[0].length
    let lower = ''
    let upper = ''
    if (s[i] === '_') {
      const r = scriptArg(s, i)
      if (r) {
        lower = r.val
        i = r.end
      }
    }
    if (s[i] === '^') {
      const r = scriptArg(s, i)
      if (r) {
        upper = r.val
        i = r.end
      }
    }
    const headLatex = `\\${kind}` + (lower ? `_{${lower}}` : '') + (upper ? `^{${upper}}` : '')
    const rest = s.slice(skipSpace(s, i)).trim()

    if (kind === 'int') {
      const d = splitDifferential(rest)
      const bodyLatex = stripOuterDelims(d.body)
      return {
        kind: 'int',
        coeff,
        headLatex,
        bodyLatex,
        tailLatex: d.tail,
        raw: s,
        shellSlots: withCoef(coeff, [
          { key: 'lower', label: '下限', value: lower },
          { key: 'upper', label: '上限', value: upper },
          { key: 'diff', label: '微分', value: d.diff },
        ]),
      }
    }
    if (kind === 'sum' || kind === 'prod') {
      return {
        kind,
        coeff,
        headLatex,
        bodyLatex: stripOuterDelims(rest),
        tailLatex: '',
        raw: s,
        shellSlots: withCoef(coeff, [
          { key: 'sub', label: '下标', value: lower },
          { key: 'sup', label: '上标', value: upper },
        ]),
      }
    }
    return {
      kind: 'lim',
      coeff,
      headLatex,
      bodyLatex: stripOuterDelims(rest),
      tailLatex: '',
      raw: s,
      shellSlots: withCoef(coeff, [{ key: 'condition', label: '趋近条件', value: lower }]),
    }
  }

  const deriv = /^\\(frac)\s*\{\s*(d|\\partial)\s*\}\s*\{\s*(?:d|\\partial)\s*([a-zA-Z])\s*\}/.exec(s)
  if (deriv) {
    const isPartial = deriv[2] === '\\partial'
    const coeff = s.slice(0, deriv.index).trim()
    return {
      kind: isPartial ? 'pderiv' : 'deriv',
      coeff,
      headLatex: deriv[0],
      bodyLatex: stripOuterDelims(s.slice(deriv.index + deriv[0].length)),
      tailLatex: '',
      raw: s,
      shellSlots: withCoef(coeff, [{ key: 'var', label: '求导变量', value: deriv[4] }]),
    }
  }

  const sqrt = /^\\sqrt\b/.exec(s)
  if (sqrt) {
    const coeff = s.slice(0, sqrt.index).trim()
    let i = skipSpace(s, sqrt.index + sqrt[0].length)
    let index = ''
    let headLatex = '\\sqrt'
    if (s[i] === '[') {
      const end = readGroup(s, i)
      index = s.slice(i + 1, end - 1).trim()
      headLatex = `\\sqrt[${index}]`
      i = skipSpace(s, end)
    }
    const b = braceArg(s, i)
    if (b && skipSpace(s, b.end) === s.length) {
      return {
        kind: 'sqrt',
        coeff,
        headLatex,
        bodyLatex: stripOuterDelims(b.val),
        tailLatex: '',
        raw: s,
        shellSlots: withCoef(coeff, [{ key: 'index', label: '根次', value: index }]),
      }
    }
    return null
  }

  return null
}

/** 用新的内部式 / 外壳参数重建包裹型 LaTeX（空内部自动补 `1`，多项自动加保护括号）。 */
export function rebuildWrapperTerm(
  w: WrapperStructure,
  nextBodyLatex: string,
  nextShellValues?: Record<string, string>,
): string {
  let body = (nextBodyLatex ?? w.bodyLatex).trim()
  if (!body) body = '1'

  const base: Record<string, string> = {}
  for (const slot of w.shellSlots) base[slot.key] = slot.value
  if (nextShellValues) Object.assign(base, nextShellValues)
  const shell = base
  const coeff = (shell.coeff ?? w.coeff).trim()
  const pre = coeff ? coeff + ' ' : ''

  let head = w.headLatex
  let tail = w.tailLatex
  if (w.kind === 'int') {
    const lower = (shell.lower ?? '').trim()
    const upper = (shell.upper ?? '').trim()
    const diff = (shell.diff ?? 'x').trim() || 'x'
    head = `\\int` + (lower ? `_{${lower}}` : '') + (upper ? `^{${upper}}` : '')
    tail = `\\,d${diff}`
  } else if (w.kind === 'sum' || w.kind === 'prod') {
    const sub = (shell.sub ?? '').trim()
    const sup = (shell.sup ?? '').trim()
    head = `\\${w.kind}` + (sub ? `_{${sub}}` : '') + (sup ? `^{${sup}}` : '')
    tail = ''
  } else if (w.kind === 'lim') {
    const condition = (shell.condition ?? '').trim()
    head = '\\lim' + (condition ? `_{${condition}}` : '')
    tail = ''
  } else if (w.kind === 'deriv' || w.kind === 'pderiv') {
    const v = (shell.var ?? 'x').trim() || 'x'
    const d = w.kind === 'pderiv' ? '\\partial' : 'd'
    head = `\\frac{${d}}{${d}${d === '\\partial' ? ' ' : ''}${v}}`
    tail = ''
  } else if (w.kind === 'sqrt') {
    const index = (shell.index ?? '').trim()
    head = '\\sqrt' + (index ? `[${index}]` : '')
    tail = ''
  }

  const hasAddSub = tokenizeLatexTerms(body).tokens.some((t) => t.kind === 'op' && (t.raw === '+' || t.raw === '-'))
  const wrapped =
    w.kind === 'sqrt' ? body : w.kind === 'deriv' || w.kind === 'pderiv' ? `(${body})` : hasAddSub ? `(${body})` : body

  if (w.kind === 'sqrt') return pre + head + `{${wrapped}}`
  return pre + head + (wrapped ? ` ${wrapped}` : '') + tail
}

/** 把包裹型拆开：内部式拆出为旁置独立块，外壳留 `1`。 */
export function unwrapWrapperTerm(raw: string): string | null {
  const w = parseWrapperTerm(raw)
  if (!w) return null
  const body = w.bodyLatex.trim()
  if (!body || body === '1') return null
  const shell = rebuildWrapperTerm(w, '1')
  return sanitizeLatex(shell + ' + ' + body)
}

/** 把外部拖入的项以 `+` 连接插入容器内部（`bodySlot` 为内部 token 槽位）。 */
export function insertTermIntoWrapperBody(wrapperRaw: string, draggedTerm: string, bodySlot: number): string {
  const w = parseWrapperTerm(wrapperRaw)
  if (!w) return wrapperRaw
  const newBody = insertTermIntoLatex(w.bodyLatex, draggedTerm, bodySlot, { operator: '+' })
  return rebuildWrapperTerm(w, newBody)
}
