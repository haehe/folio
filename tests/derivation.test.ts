import test from 'node:test'
import assert from 'node:assert/strict'
import {
  applyBinaryOpAfterTerm,
  applyMathOperatorToTerm,
  applyOperatorTemplate,
  buildContinuationLatex,
  deleteTokenRange,
  formatDerivationRow,
  insertTermIntoLatex,
  insertTermIntoWrapperBody,
  isCrossEqualsDrop,
  mergeTokenRange,
  moveTermInLatex,
  parseComplexSlots,
  parseDerivationRow,
  parseWrapperTerm,
  rebuildComplexSlots,
  rebuildWrapperTerm,
  replaceOperatorAt,
  replaceTokenRange,
  sanitizeOperatorSequence,
  splitTermToken,
  stepTermSelection,
  tokenizeLatexTerms,
  unwrapWrapperTerm,
} from '../src/editor/derivation'
import { DEFAULT_CONFIG, sanitizeConfig } from '../src/editor/derivationConfig'

test('tokenizeLatexTerms 顶层切分运算符与关系符并保护完整项', () => {
  const r = tokenizeLatexTerms('a + b + c^3 = p')
  assert.equal(r.canTokenize, true)
  assert.deepEqual(
    r.tokens.map((t) => [t.kind, t.raw]),
    [
      ['term', 'a'],
      ['op', '+'],
      ['term', 'b'],
      ['op', '+'],
      ['term', 'c^3'],
      ['op', '='],
      ['term', 'p'],
    ],
  )
})

test('tokenizeLatexTerms 保护上下标、分式、积分、求和与括号整体', () => {
  const samples = [
    'x_{i,j}^{(k)}',
    '\\frac{a}{b}',
    '\\sqrt[n]{x}',
    '\\sum_{i=1}^n x_i',
    '\\int_0^1 f(x)\\,dx',
    '\\lim_{x\\to 0} f(x)',
    '(a+b)^2',
    'e^{-x^2}',
    '\\left(a+b\\right)',
  ]
  for (const sample of samples) {
    const r = tokenizeLatexTerms(sample)
    assert.equal(r.canTokenize, true, sample)
    assert.equal(r.tokens.length, 1, sample)
    assert.equal(r.tokens[0].kind, 'term', sample)
    assert.equal(r.tokens[0].raw, sample, sample)
  }
})

test('tokenizeLatexTerms 将显式 {…} 分组视为单个 grouped 项', () => {
  const r = tokenizeLatexTerms('{a + b} + c^3 = p')
  assert.equal(r.canTokenize, true)
  assert.deepEqual(
    r.tokens.map((t) => [t.kind, t.raw, t.grouped ?? false]),
    [
      ['term', '{a + b}', true],
      ['op', '+', false],
      ['term', 'c^3', false],
      ['op', '=', false],
      ['term', 'p', false],
    ],
  )
})

test('tokenizeLatexTerms 对多行环境优雅回退', () => {
  assert.equal(tokenizeLatexTerms('\\begin{aligned}a &= b\\end{aligned}').canTokenize, false)
  assert.equal(tokenizeLatexTerms('a \\\\ b').canTokenize, false)
  assert.equal(tokenizeLatexTerms('\\begin{cases}x & y\\end{cases}').canTokenize, false)
})

test('tokenizeLatexTerms 一元负号不当作运算符，二元加减正常切分', () => {
  const unary = tokenizeLatexTerms('-x + y')
  assert.deepEqual(
    unary.tokens.map((t) => [t.kind, t.raw]),
    [
      ['term', '-x'],
      ['op', '+'],
      ['term', 'y'],
    ],
  )
})

test('mergeTokenRange 打包连续 token 自动加括号且不重复嵌套', () => {
  const tokens = tokenizeLatexTerms('a + b + c^3 = p').tokens
  assert.equal(mergeTokenRange(tokens, 0, 0), 'a')
  assert.equal(mergeTokenRange(tokens, 0, 2), '(a + b)')
  assert.equal(mergeTokenRange(tokens, 2, 4), '(b + c^3)')
  // 含高大命令用 \left(...\right)
  const frac = tokenizeLatexTerms('\\frac{a}{b} + c').tokens
  assert.equal(mergeTokenRange(frac, 0, 2), '\\left(\\frac{a}{b} + c\\right)')
  // 单个显式分组项原样返回，不重复包裹
  const grouped = tokenizeLatexTerms('{a + b} + c').tokens
  assert.equal(mergeTokenRange(grouped, 0, 0), '{a + b}')
})

test('splitTermToken 拆开显式分组与括号，合并再拆开往返一致', () => {
  assert.deepEqual(splitTermToken('{a+b}'), ['a', '+', 'b'])
  assert.deepEqual(splitTermToken('(a + b)'), ['a', '+', 'b'])
  assert.deepEqual(splitTermToken('\\left(a+b\\right)'), ['a', '+', 'b'])
  // 往返：merge 得到的 (a + b) 再拆开，还原三个 token
  const tokens = tokenizeLatexTerms('a + b').tokens
  const packed = mergeTokenRange(tokens, 0, 2)
  assert.equal(packed, '(a + b)')
  assert.deepEqual(splitTermToken(packed), ['a', '+', 'b'])
})

test('splitTermToken 乘积拆因子与分式拆分子分母', () => {
  assert.deepEqual(splitTermToken('2 x y'), ['2', 'x', 'y'])
  assert.deepEqual(splitTermToken('\\frac{1}{2} m v^2'), ['\\frac{1}{2}', 'm', 'v^2'])
  assert.deepEqual(splitTermToken('m v^2'), ['m', 'v^2'])
  assert.deepEqual(splitTermToken('\\frac{A}{B}'), ['A', 'B'])
  assert.equal(splitTermToken('c^3'), null)
})

test('insertTermIntoLatex 空行、并置插入与移项变号（跨行不再自动补 +）', () => {
  assert.equal(insertTermIntoLatex('', 'c^3', 0), 'c^3')
  assert.equal(insertTermIntoLatex('', 'c^3', 0, { flipSign: true }), '-c^3')
  // 跨行插入：仅用空格并置拼接，不自动补 +
  assert.equal(insertTermIntoLatex('c', 'a', 1), 'c \\cdot a')
  assert.equal(insertTermIntoLatex('c', 'a', 0), 'a \\cdot c')
  assert.equal(insertTermIntoLatex('a + c', 'b', 1), 'a \\cdot b + c')
  assert.equal(insertTermIntoLatex('a = p', 'x', 2), 'a = x \\cdot p')
  // 跨等号移项变号仍带符号
  assert.equal(insertTermIntoLatex('a + b = c', 'b', 5, { flipSign: true }), 'a + b = c - b')
})

test('insertTermIntoLatex 显式运算符与多行回退', () => {
  assert.equal(insertTermIntoLatex('a + c', 'b', 1, { operator: '\\times' }), 'a \\times b + c')
  // 多行环境回退为行尾追加（不自动补 +），绝不崩溃
  assert.equal(
    insertTermIntoLatex('\\begin{aligned}a &= b\\end{aligned}', 'x', 0),
    '\\begin{aligned}a &= b\\end{aligned} x',
  )
})

test('buildContinuationLatex 提取最后一个等号右侧或复用整行', () => {
  assert.equal(buildContinuationLatex('a + b = c^3'), '= c^3')
  assert.equal(buildContinuationLatex('a = b = c'), '= c')
  assert.equal(buildContinuationLatex('a + b'), '= a + b')
  assert.equal(buildContinuationLatex(''), '')
})

test('isCrossEqualsDrop 只在跨过等号时成立', () => {
  assert.equal(isCrossEqualsDrop('a + b = c', 1, 'a + b = c', 5), true)
  assert.equal(isCrossEqualsDrop('a + b = c', 1, 'a + b = c', 3), false)
  assert.equal(isCrossEqualsDrop('a + b', 1, 'a + b = c', 5), false)
})

test('parseDerivationRow / formatDerivationRow 往返与批注、结论标记', () => {
  assert.deepEqual(parseDerivationRow('$$a + b + c^3 = p$$'), {
    latex: 'a + b + c^3 = p',
    note: undefined,
    done: false,
  })
  assert.deepEqual(parseDerivationRow('$$a + b = p$$ // 移项整理'), {
    latex: 'a + b = p',
    note: '移项整理',
    done: false,
  })
  assert.deepEqual(parseDerivationRow('∎ $$a = b$$ // 证毕'), {
    latex: 'a = b',
    note: '证毕',
    done: true,
  })
  // 往返一致
  for (const text of ['$$a + b + c^3 = p$$', '$$a + b = p$$ // 移项整理', '∎ $$a = b$$ // 证毕']) {
    const data = parseDerivationRow(text)
    assert.equal(formatDerivationRow(data), text)
  }
})

test('replaceTokenRange 在保持其余 token 的前提下替换区间', () => {
  assert.equal(replaceTokenRange('a + b + c', 0, 2, '{a+b}'), '{a+b} + c')
  assert.equal(replaceTokenRange('a + b + c', 2, 2, 'x'), 'a + x + c')
})

test('moveTermInLatex 同侧重排：加减号随项移动', () => {
  // a + b = a + c，把 a(0) 拖到 b 后（slot 3）→ b + a = a + c
  assert.equal(moveTermInLatex('a + b = a + c', 0, 3), 'b + a = a + c')
  // 把 b(2) 拖到 a 前（slot 0）→ b + a = a + c
  assert.equal(moveTermInLatex('a + b = a + c', 2, 0), 'b + a = a + c')
  // a - b = c，把 b(2) 拖到 a 前 → -b + a = c
  assert.equal(moveTermInLatex('a - b = c', 2, 0), '-b + a = c')
})

test('moveTermInLatex 同行跨等号移项并自动变号', () => {
  // a + b = c，把 b(2) 拖到 c 后（slot 5）→ a = c - b
  assert.equal(moveTermInLatex('a + b = c', 2, 5), 'a = c - b')
  // a - b = c，把 b(2) 拖到 c 后 → a = c + b
  assert.equal(moveTermInLatex('a - b = c', 2, 5), 'a = c + b')
})

test('moveTermInLatex 原侧移空自动补 0', () => {
  // a = b，把 a(0) 拖到右侧（slot 3）→ 0 = b - a
  assert.equal(moveTermInLatex('a = b', 0, 3), '0 = b - a')
})

test('moveTermInLatex 拖回原位保持不变', () => {
  assert.equal(moveTermInLatex('a + b = c', 2, 2), 'a + b = c')
  assert.equal(moveTermInLatex('a + b = c', 2, 3), 'a + b = c')
})

test('deleteTokenRange 删项连带符号、删运算符与等号侧补 0', () => {
  assert.equal(deleteTokenRange('3b - e = 0', 2, 2), '3b = 0')
  assert.equal(deleteTokenRange('a + b = c', 0, 0), 'b = c')
  assert.equal(deleteTokenRange('a = c', 0, 0), '0 = c')
  assert.equal(deleteTokenRange('c + a', 1, 1), 'c \\cdot a')
  assert.equal(deleteTokenRange('c', 0, 0), '')
})

test('replaceOperatorAt 替换运算符与 ÷ 合成分式', () => {
  assert.equal(replaceOperatorAt('c + a', 1, '-'), 'c - a')
  assert.equal(replaceOperatorAt('c + a', 1, '\\cdot'), 'c \\cdot a')
  assert.equal(replaceOperatorAt('c + a', 1, '='), 'c = a')
  assert.equal(replaceOperatorAt('c + a', 1, 'div'), '\\frac{c}{a}')
})

test('applyMathOperatorToTerm 包裹微积分/开方/平方', () => {
  assert.equal(applyMathOperatorToTerm('f', 0, 0, 'int'), '\\int f\\,dx')
  assert.equal(applyMathOperatorToTerm('f', 0, 0, 'deriv'), '\\frac{d}{dx}(f)')
  assert.equal(applyMathOperatorToTerm('f', 0, 0, 'pderiv'), '\\frac{\\partial}{\\partial x}(f)')
  assert.equal(applyMathOperatorToTerm('x', 0, 0, 'sqrt'), '\\sqrt{x}')
  assert.equal(applyMathOperatorToTerm('x', 0, 0, 'pow2'), 'x^2')
})

test('tokenizeLatexTerms 顶层空格切分并列项，显式分组与积分保持整体', () => {
  assert.deepEqual(
    tokenizeLatexTerms('c a').tokens.map((t) => [t.kind, t.raw]),
    [
      ['term', 'c'],
      ['term', 'a'],
    ],
  )
  assert.deepEqual(
    tokenizeLatexTerms('3 b').tokens.map((t) => [t.kind, t.raw]),
    [
      ['term', '3'],
      ['term', 'b'],
    ],
  )
  // 显式大括号分组不拆散
  const grouped = tokenizeLatexTerms('{c a}').tokens
  assert.equal(grouped.length, 1)
  assert.equal(grouped[0].grouped, true)
  // \cdot / \times 识别为 op
  assert.deepEqual(
    tokenizeLatexTerms('a \\cdot b').tokens.map((t) => [t.kind, t.raw]),
    [
      ['term', 'a'],
      ['op', '\\cdot'],
      ['term', 'b'],
    ],
  )
  // 大算子整体不被顶层空格切碎
  assert.equal(tokenizeLatexTerms('\\int_0^1 x\\,dx').tokens.length, 1)
  assert.equal(tokenizeLatexTerms('\\sum_{i=1}^n a_i').tokens.length, 1)
  assert.equal(tokenizeLatexTerms('\\lim_{x\\to 0} f(x)').tokens.length, 1)
})

test('splitTermToken 拆开黏连系数与变量，且拆开后真正变成多个独立 token', () => {
  assert.deepEqual(splitTermToken('3b'), ['3', 'b'])
  assert.deepEqual(splitTermToken('ab'), ['a', 'b'])
  assert.deepEqual(splitTermToken('2x^2y'), ['2', 'x^2', 'y'])
  assert.deepEqual(splitTermToken('{c a}'), ['c', 'a'])
  // 拆开后重新 tokenize 确认确实变成多个独立 token（不再黏死）
  for (const glued of ['3b', 'ab', '2x^2y', '{c a}']) {
    const pieces = splitTermToken(glued)!
    const joined = pieces.join(' ')
    const retok = tokenizeLatexTerms(joined)
    assert.equal(retok.tokens.length, pieces.length, joined)
  }
})

test('applyOperatorTemplate 用 $1 占位符替换选中项', () => {
  assert.equal(applyOperatorTemplate('x', 0, 0, '\\int $1\\,dx'), '\\int x\\,dx')
  assert.equal(applyOperatorTemplate('x', 0, 0, '\\int_{a}^{b} $1\\,dx'), '\\int_{a}^{b} x\\,dx')
  assert.equal(applyOperatorTemplate('x', 0, 0, '\\frac{d}{dx}\\left($1\\right)'), '\\frac{d}{dx}\\left(x\\right)')
  assert.equal(
    applyOperatorTemplate('x', 0, 0, '\\frac{\\partial}{\\partial x}\\left($1\\right)'),
    '\\frac{\\partial}{\\partial x}\\left(x\\right)',
  )
  // 平方对简单原子简化，对复合项保留括号
  assert.equal(applyOperatorTemplate('x', 0, 0, '($1)^2'), 'x^2')
  assert.equal(applyOperatorTemplate('x^2', 0, 0, '($1)^2'), '(x^2)^2')
  // 自定义模板
  assert.equal(applyOperatorTemplate('x', 0, 0, '\\mathbf{$1}'), '\\mathbf{x}')
})

test('applyBinaryOpAfterTerm 连续按键永远替换已有运算符，绝不堆叠', () => {
  // a + c 选中 a 按 * → 替换为 a \cdot c
  assert.equal(applyBinaryOpAfterTerm('a + c', 0, '\\cdot'), 'a \\cdot c')
  // 再按 + → 替换回 a + c（绝不出现 a + * + c）
  assert.equal(applyBinaryOpAfterTerm('a \\cdot c', 0, '+'), 'a + c')
  // 末尾插入
  assert.equal(applyBinaryOpAfterTerm('a', 0, '+'), 'a +')
})

test('sanitizeOperatorSequence 清理相邻二元运算符（保留后输入者）', () => {
  const t = (raw: string) => ({ id: raw, kind: 'term' as const, raw })
  const o = (raw: string) => ({ id: raw, kind: 'op' as const, raw })
  assert.equal(sanitizeOperatorSequence([t('a'), o('+'), o('*'), t('c')]), 'a * c')
  assert.equal(sanitizeOperatorSequence([t('a'), o('+'), o('+'), t('c')]), 'a + c')
  assert.equal(sanitizeOperatorSequence([t('a'), o('='), o('='), t('c')]), 'a = c')
})

test('tokenize 与 sanitize 禁止 + 黏连成 +d 项', () => {
  // tokenize：+ 永远是 op，绝不吸收进 term
  assert.deepEqual(
    tokenizeLatexTerms('a + + d').tokens.map((x) => [x.kind, x.raw]),
    [
      ['term', 'a'],
      ['op', '+'],
      ['op', '+'],
      ['term', 'd'],
    ],
  )
  // sanitize：a + + d → a + d
  assert.equal(sanitizeOperatorSequence(tokenizeLatexTerms('a + + d').tokens), 'a + d')
  // = 右侧首位不留前导 +
  assert.equal(sanitizeOperatorSequence(tokenizeLatexTerms('= + d').tokens), '= d')
  // - + 归并为 -
  assert.equal(sanitizeOperatorSequence(tokenizeLatexTerms('a - + d').tokens), 'a - d')
  // 式首前导 + 被剥除
  assert.equal(sanitizeOperatorSequence(tokenizeLatexTerms('+ d').tokens), 'd')
})

test('stepTermSelection 左右跳过 op、Shift 扩展多选且起止恒为 term', () => {
  const tokens = tokenizeLatexTerms('a + b * c').tokens // terms: a(0) b(2) c(4)
  // 无选中时向右选第 1 个 term
  assert.deepEqual(stepTermSelection(tokens, -1, -1, 1, false), { anchor: 0, focus: 0 })
  // 无选中时向左选最后 1 个 term
  assert.deepEqual(stepTermSelection(tokens, -1, -1, -1, false), { anchor: 4, focus: 4 })
  // 向右步进（不扩展）：跳过 op
  assert.deepEqual(stepTermSelection(tokens, 0, 0, 1, false), { anchor: 2, focus: 2 })
  // Shift 向右扩展：anchor 不变
  assert.deepEqual(stepTermSelection(tokens, 0, 0, 1, true), { anchor: 0, focus: 2 })
  // 再 Shift 向右到末尾
  assert.deepEqual(stepTermSelection(tokens, 0, 2, 1, true), { anchor: 0, focus: 4 })
  // 边界停住
  assert.deepEqual(stepTermSelection(tokens, 0, 4, 1, true), { anchor: 0, focus: 4 })
})

test('derivationConfig 默认值与序列化校验', () => {
  assert.deepEqual(sanitizeConfig(null), DEFAULT_CONFIG)
  assert.deepEqual(sanitizeConfig(JSON.parse(JSON.stringify(DEFAULT_CONFIG))), DEFAULT_CONFIG)
  const partial = sanitizeConfig({
    keys: { popover: 'q' },
    operators: [{ id: 'x', symbol: 'X', label: '自定义', template: '\\boxed{$1}', enabled: true }],
  })
  assert.equal(partial.keys.popover, 'q')
  assert.equal(partial.keys.pack, '(')
  assert.equal(partial.operators.length, 1)
  assert.equal(partial.operators[0].id, 'x')
})

test('splitTermToken 拆离前置系数与复杂符号', () => {
  assert.deepEqual(splitTermToken('2\\int_0^1 x\\,dx'), ['2', '\\int_0^1 x\\,dx'])
  assert.deepEqual(splitTermToken('3\\frac{a}{b}'), ['3', '\\frac{a}{b}'])
})

test('parseWrapperTerm 解析包裹型容器为外壳 + 内部式', () => {
  const int = parseWrapperTerm('\\int_{3}^{d} sdcs\\,dx')
  assert.equal(int!.kind, 'int')
  assert.equal(int!.headLatex, '\\int_{3}^{d}')
  assert.equal(int!.bodyLatex, 'sdcs')
  assert.equal(int!.tailLatex, '\\,dx')

  const intParen = parseWrapperTerm('\\int_{3}^{d} (sdcs + a)\\,dx')
  assert.equal(intParen!.bodyLatex, 'sdcs + a')

  const sum = parseWrapperTerm('\\sum_{i=1}^{n} a_i')
  assert.equal(sum!.kind, 'sum')
  assert.equal(sum!.bodyLatex, 'a_i')

  const deriv = parseWrapperTerm('\\frac{d}{dx}(f)')
  assert.equal(deriv!.kind, 'deriv')
  assert.equal(deriv!.bodyLatex, 'f')
})

test('unwrapWrapperTerm 拆出内部式为旁置独立块', () => {
  const out = unwrapWrapperTerm('\\int_{3}^{d} sdcs\\,dx')
  assert.equal(out, '\\int_{3}^{d} 1\\,dx + sdcs')
  // 确认为 3 个独立顶层 token
  assert.deepEqual(
    tokenizeLatexTerms(out!).tokens.map((t) => t.kind),
    ['term', 'op', 'term'],
  )
})

test('insertTermIntoWrapperBody 拖入内部以 + 连接且不合组', () => {
  const out = insertTermIntoWrapperBody('\\int_{3}^{d} sdcs\\,dx', 'a', 1)
  assert.equal(out, '\\int_{3}^{d} (sdcs + a)\\,dx')
  const body = parseWrapperTerm(out)!.bodyLatex
  assert.deepEqual(
    tokenizeLatexTerms(body).tokens.map((t) => [t.kind, t.raw]),
    [
      ['term', 'sdcs'],
      ['op', '+'],
      ['term', 'a'],
    ],
  )
})

test('rebuildWrapperTerm 删空补 1、改外壳参数保留内部式', () => {
  const w = parseWrapperTerm('\\int_{3}^{d} sdcs\\,dx')!
  assert.equal(rebuildWrapperTerm(w, ''), '\\int_{3}^{d} 1\\,dx')
  assert.equal(rebuildWrapperTerm(w, 'sdcs', { lower: '0', upper: '1', diff: 't' }), '\\int_{0}^{1} sdcs\\,dt')
})

test('unwrapWrapperTerm 替换回行内无 + + 且无 dx 泄漏', () => {
  const unwrapped = unwrapWrapperTerm('\\int_{3}^{d} sdcs\\,dx')!
  const result = replaceTokenRange('\\int_{3}^{d} sdcs\\,dx + a', 0, 0, unwrapped)
  assert.equal(result, '\\int_{3}^{d} 1\\,dx + sdcs + a')
  // 结果不含重复加号，且 \,dx 保持整体（token 数 5：wrapper、+、sdcs、+、a）
  assert.deepEqual(
    tokenizeLatexTerms(result).tokens.map((t) => [t.kind, t.raw]),
    [
      ['term', '\\int_{3}^{d} 1\\,dx'],
      ['op', '+'],
      ['term', 'sdcs'],
      ['op', '+'],
      ['term', 'a'],
    ],
  )
})

test('insertTermIntoWrapperBody 拖入 122 无多余 (sdcs) 包裹', () => {
  const out = insertTermIntoWrapperBody('\\int_{3}^{d} sdcs\\,dx', '122', 0)
  assert.equal(out, '\\int_{3}^{d} (122 + sdcs)\\,dx')
})

test('parseComplexSlots / rebuildComplexSlots 覆盖各类复杂符号槽位', () => {
  // 定积分改上下限/被积式/微分变量
  const int = parseComplexSlots('\\int_{a}^{b} f\\,dx')
  assert.equal(int.kind, 'int')
  assert.equal(rebuildComplexSlots(int, { lower: '0', upper: '1', integrand: 'x^2', diff: 't' }), '\\int_{0}^{1} x^2\\,dt')
  // 不定积分填上下限升定积分
  const indef = parseComplexSlots('\\int f\\,dx')
  assert.equal(rebuildComplexSlots(indef, { lower: '0', upper: '1' }), '\\int_{0}^{1} f\\,dx')
  assert.equal(rebuildComplexSlots(indef, {}), '\\int f\\,dx')

  // 求和 / 连乘改上下标与通项
  const sum = parseComplexSlots('\\sum_{i=1}^{n} a_i')
  assert.equal(sum.kind, 'sum')
  assert.equal(rebuildComplexSlots(sum, { sub: 'j=0', sup: 'm', body: 'b_j' }), '\\sum_{j=0}^{m} b_j')
  const prod = parseComplexSlots('\\prod_{i=1}^{n} a_i')
  assert.equal(prod.kind, 'prod')
  assert.equal(rebuildComplexSlots(prod, { sub: 'j=1', sup: 'k', body: 'c_j' }), '\\prod_{j=1}^{k} c_j')

  // 极限改趋近条件
  const lim = parseComplexSlots('\\lim_{x \\to 0} f(x)')
  assert.equal(lim.kind, 'lim')
  assert.equal(rebuildComplexSlots(lim, { condition: 'y \\to 1', body: 'g(y)' }), '\\lim_{y \\to 1} g(y)')

  // 求导 / 偏导改变量
  const deriv = parseComplexSlots('\\frac{d}{dx}\\left(f\\right)')
  assert.equal(deriv.kind, 'deriv')
  assert.equal(rebuildComplexSlots(deriv, { var: 't', body: 'g' }), '\\frac{d}{dt}\\left(g\\right)')
  const pderiv = parseComplexSlots('\\frac{\\partial}{\\partial x}\\left(f\\right)')
  assert.equal(pderiv.kind, 'pderiv')
  assert.equal(rebuildComplexSlots(pderiv, { var: 'y' }), '\\frac{\\partial}{\\partial y}\\left(f\\right)')

  // 分式改分子分母
  const frac = parseComplexSlots('\\frac{a}{b}')
  assert.equal(frac.kind, 'frac')
  assert.equal(rebuildComplexSlots(frac, { num: 'x', den: 'y' }), '\\frac{x}{y}')

  // 根式改根次
  const sqrt = parseComplexSlots('\\sqrt[n]{x}')
  assert.equal(sqrt.kind, 'sqrt')
  assert.equal(rebuildComplexSlots(sqrt, { index: '3', body: 'y' }), '\\sqrt[3]{y}')

  // 带上下标项改指数/下标
  const subsup = parseComplexSlots('3x_{i}^{2}')
  assert.equal(subsup.kind, 'subsup')
  assert.equal(rebuildComplexSlots(subsup, { sub: 'j', sup: '3' }), '3x_{j}^{3}')
})

test('多选行项自动分组后复制插入同行或新行，源行项保留不删除', () => {
  const src = 'a + b = c'
  const parsed = tokenizeLatexTerms(src)
  assert.equal(parsed.canTokenize, true)
  // 选中行项 a (0) 与 b (2) 自动分组为 (a + b)
  const grouped = mergeTokenRange(parsed.tokens, 0, 2)
  assert.equal(grouped, '(a + b)')

  // 复制插入同行末尾，源行 a + b = c 完整保留，且新增带括号的 (a + b)
  const sameRowCopy = insertTermIntoLatex(src, grouped, parsed.tokens.length, { operator: '+' })
  assert.equal(sameRowCopy, 'a + b = c + (a + b)')

  // 复制插入空行，直接成为独立行项 (a + b)
  const newRowCopy = insertTermIntoLatex('', grouped, 0)
  assert.equal(newRowCopy, '(a + b)')
})
