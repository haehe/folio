/**
 * 复杂符号槽位解析与重建（积分 / 求和 / 连乘 / 极限 / 求导 / 偏导 / 分式 / 根式 / 上下标）。
 *
 * 槽位模型用于芯片就地微编辑：把复杂符号拆成若干可单独编辑的字段，
 * 编辑后按原结构重建为合法 LaTeX。
 */

import type { ComplexSlot, ComplexSlots } from './types'
import {
  braceArg,
  isEnclosedParen,
  leftRightInner,
  readGroup,
  scriptArg,
  skipSpace,
  stripOuterDelims,
  withCoef,
} from './scan'

function parseSubSupSlots(s: string): ComplexSlots | null {
  let depth = 0
  let baseEnd = -1
  for (let j = 0; j < s.length; j++) {
    const ch = s[j]
    if (ch === '\\') {
      j++
      continue
    }
    if (ch === '{') depth++
    else if (ch === '}') depth--
    else if (depth === 0 && (ch === '_' || ch === '^')) {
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
  const slots: ComplexSlot[] = [{ key: 'base', label: '主体', value: base }]
  if (sub) slots.push({ key: 'sub', label: '下标', value: sub })
  if (sup) slots.push({ key: 'sup', label: '上标', value: sup })
  return { kind: 'subsup', slots }
}

/** 解析常见复杂符号的独立可编辑槽位（括号平衡感知，不破坏嵌套）。 */
export function parseComplexSlots(raw: string): ComplexSlots {
  const s = raw.trim()
  if (!s) return { kind: 'plain', slots: [] }

  const big = /^\\(int|sum|prod|lim)(?![a-zA-Z])/.exec(s)
  if (big) {
    const kind = big[1] as 'int' | 'sum' | 'prod' | 'lim'
    const coef = s.slice(0, big.index).trim()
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
    i = skipSpace(s, i)
    const rest = s.slice(i).trim()

    if (kind === 'int') {
      let integrand = rest
      let diff = 'x'
      const m = /^(.*?)(?:\\,|\\;|\\:|\\!)?\s*d([a-zA-Z])$/.exec(rest)
      if (m) {
        integrand = (m[1] || '').trim()
        diff = m[2]
      }
      return {
        kind: 'int',
        slots: withCoef(coef, [
          { key: 'lower', label: '下限', value: lower },
          { key: 'upper', label: '上限', value: upper },
          { key: 'integrand', label: '被积式', value: integrand },
          { key: 'diff', label: '微分', value: diff },
        ]),
      }
    }
    if (kind === 'sum' || kind === 'prod') {
      return {
        kind,
        slots: withCoef(coef, [
          { key: 'sub', label: '下标', value: lower },
          { key: 'sup', label: '上标', value: upper },
          { key: 'body', label: '通项', value: rest },
        ]),
      }
    }
    return {
      kind: 'lim',
      slots: withCoef(coef, [
        { key: 'condition', label: '趋近条件', value: lower },
        { key: 'body', label: '表达式', value: rest },
      ]),
    }
  }

  const deriv = /^\\(frac)\s*\{\s*(d|\\partial)\s*\}\s*\{\s*(?:d|\\partial)\s*([a-zA-Z])\s*\}/.exec(s)
  if (deriv) {
    const isPartial = deriv[2] === '\\partial'
    const coef = s.slice(0, deriv.index).trim()
    const rest = stripOuterDelims(s.slice(deriv.index + deriv[0].length))
    return {
      kind: isPartial ? 'pderiv' : 'deriv',
      slots: withCoef(coef, [
        { key: 'var', label: '求导变量', value: deriv[4] },
        { key: 'body', label: '被求导式', value: rest },
      ]),
    }
  }

  const frac = /^\\(frac|dfrac|tfrac)\b/.exec(s)
  if (frac) {
    const coef = s.slice(0, frac.index).trim()
    let i = skipSpace(s, frac.index + frac[0].length)
    const a = braceArg(s, i)
    if (a) {
      i = skipSpace(s, a.end)
      const b = braceArg(s, i)
      if (b && skipSpace(s, b.end) === s.length) {
        return {
          kind: 'frac',
          slots: withCoef(coef, [
            { key: 'num', label: '分子', value: a.val },
            { key: 'den', label: '分母', value: b.val },
          ]),
        }
      }
    }
    return { kind: 'plain', slots: [] }
  }

  const sqrt = /^\\sqrt\b/.exec(s)
  if (sqrt) {
    const coef = s.slice(0, sqrt.index).trim()
    let i = skipSpace(s, sqrt.index + sqrt[0].length)
    let index = ''
    if (s[i] === '[') {
      const end = readGroup(s, i)
      index = s.slice(i + 1, end - 1).trim()
      i = skipSpace(s, end)
    }
    const b = braceArg(s, i)
    if (b && skipSpace(s, b.end) === s.length) {
      return {
        kind: 'sqrt',
        slots: withCoef(coef, [
          { key: 'index', label: '根次', value: index },
          { key: 'body', label: '被开方数', value: b.val },
        ]),
      }
    }
    return { kind: 'plain', slots: [] }
  }

  const subsup = parseSubSupSlots(s)
  if (subsup) return subsup

  return { kind: 'plain', slots: [] }
}

/** 根据更新后的槽位值重建复杂符号 LaTeX（未传入的槽位回退到原值）。 */
export function rebuildComplexSlots(parsed: ComplexSlots, updatedValues: Record<string, string>): string {
  const base: Record<string, string> = {}
  for (const slot of parsed.slots) base[slot.key] = slot.value
  const val = (key: string, fb = ''): string => {
    const v = key in updatedValues ? updatedValues[key] : base[key]
    return (v === undefined ? fb : v).trim()
  }
  const coef = val('coef')
  const pre = coef ? coef + ' ' : ''

  switch (parsed.kind) {
    case 'int': {
      const lower = val('lower')
      const upper = val('upper')
      const integrand = val('integrand')
      const diff = val('diff', 'x') || 'x'
      const limits = (lower ? `_{${lower}}` : '') + (upper ? `^{${upper}}` : '')
      return `${pre}\\int${limits} ${integrand}\\,d${diff}`
    }
    case 'sum':
    case 'prod': {
      const sub = val('sub')
      const sup = val('sup')
      const body = val('body')
      return `${pre}\\${parsed.kind}${sub ? `_{${sub}}` : ''}${sup ? `^{${sup}}` : ''} ${body}`
    }
    case 'lim': {
      const condition = val('condition')
      const body = val('body')
      return `${pre}\\lim${condition ? `_{${condition}}` : ''} ${body}`
    }
    case 'deriv':
    case 'pderiv': {
      const v = val('var', 'x') || 'x'
      const body = val('body')
      const d = parsed.kind === 'pderiv' ? '\\partial' : 'd'
      const denom = d + (d === '\\partial' ? ' ' : '') + v
      return `${pre}\\frac{${d}}{${denom}}\\left(${body}\\right)`
    }
    case 'frac':
      return `${pre}\\frac{${val('num')}}{${val('den')}}`
    case 'sqrt': {
      const index = val('index')
      return `${pre}\\sqrt${index ? `[${index}]` : ''}{${val('body')}}`
    }
    case 'subsup': {
      const base = val('base')
      const sub = val('sub')
      const sup = val('sup')
      return `${base}${sub ? `_{${sub}}` : ''}${sup ? `^{${sup}}` : ''}`
    }
    default:
      return val('raw')
  }
}
