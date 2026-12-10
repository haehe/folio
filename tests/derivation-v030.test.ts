import test from 'node:test'
import assert from 'node:assert/strict'
import {
  buildContinuationLatex,
  canExpandParens,
  canFactorOut,
  canSimplifyOrCancel,
  cancelFactorInFractionLatex,
  checkDerivationEquivalence,
  expandParensLatex,
  expandSelectedInLatex,
  factorOutLatex,
  formatDerivationRow,
  insertTermIntoLatex,
  insertTermIntoFracPart,
  insertTermIntoScriptPart,
  isUnmodifiedContinuation,
  isWholeLineFormula,
  moveFracSubTermOut,
  moveFracSubTermOutSameRow,
  moveScriptSubTermOutSameRow,
  moveTermIntoFracPart,
  moveTermIntoScriptPart,
  parseDerivationRow,
  parseScriptTerm,
  rebuildScriptTerm,
  reciprocalTermLatex,
  removeScriptSubTerm,
  sanitizeOperatorSequence,
  simplifyOrCancelLatex,
  suggestCancelFactors,
  wrapRangeInParens,
} from '../src/editor/derivation'
import { rowKind } from '../src/editor/derivation/helpers'
import type { OutlineRow } from '../src/editor/outline'
import { DEFAULT_KEYS, SHORTCUT_MATRIX } from '../src/editor/derivationConfig'
import {
  anchorForLine,
  applyEmbeddedBody,
  continuationForEmptyChild,
  embeddedSubtreeBody,
  liveBodySegment,
  resolveDerivationLines,
} from '../src/editor/derivationEmbed'
import { parseLogseqBlocks, serializeLogseqBlocks } from '../src/editor/outline'
import {
  completionFor,
  detectLatexCommand,
  filterLatexCandidates,
  LATEX_IME_CANDIDATES,
  nextLatexSlot,
} from '../src/editor/latexIme'
import {
  addDocument,
  addSegment,
  emptyWorkspace,
  parseWorkspace,
  serializeWorkspace,
  setPlacementDerivationMode,
  togglePlacementDerivationBlock,
} from '../src/core/index'

test('checkDerivationEquivalence 同变量纯代数变换判为等价', () => {
  assert.deepEqual(checkDerivationEquivalence('a + b', 'b + a'), { status: 'equivalent' })
  assert.deepEqual(checkDerivationEquivalence('(x+1)^2', 'x^2 + 2x + 1'), { status: 'equivalent' })
  // 单边链式：有等号取右侧比较
  assert.deepEqual(checkDerivationEquivalence('a + b = c', '= c'), { status: 'equivalent' })
  // 双边：整式化 LHS - RHS 后比较
  assert.deepEqual(checkDerivationEquivalence('x + 1 = 2', 'x = 1', 'two-sided'), { status: 'equivalent' })
})

test('checkDerivationEquivalence 显著不等判为 mismatch', () => {
  assert.deepEqual(checkDerivationEquivalence('x', 'x + 1'), { status: 'mismatch' })
  assert.deepEqual(checkDerivationEquivalence('x^2', 'x^3'), { status: 'mismatch' })
})

test('checkDerivationEquivalence 自由变量集合不一致（物理近似去变量）跳过', () => {
  const result = checkDerivationEquivalence('L s + R', 's + R')
  assert.equal(result.status, 'skipped')
  assert.match(result.reason ?? '', /变量/)
})

test('checkDerivationEquivalence 含微积分/拉氏变换/极限跳过', () => {
  for (const latex of ['\\int f\\,dx', '\\frac{d}{dx} x^2', '\\partial_x f', '\\sum_{i=1}^n i', '\\lim_{x\\to 0} f', '\\mathcal{L}\\{f\\}']) {
    const result = checkDerivationEquivalence(latex, 'F')
    assert.equal(result.status, 'skipped', latex)
    assert.match(result.reason ?? '', /非初等/)
  }
})

test('checkDerivationEquivalence 非法/半成品公式不崩', () => {
  assert.doesNotThrow(() => checkDerivationEquivalence('$$\\frac{', 'x'))
  assert.equal(checkDerivationEquivalence('$$\\frac{', 'x').status, 'skipped')
  assert.equal(checkDerivationEquivalence('', 'x').status, 'skipped')
})

test('factorOutLatex 提取任意因子（含非整除强提）', () => {
  // L s + R 强提 R → R( Ls/R + 1 )
  const forced = factorOutLatex('L s + R', 'R')
  assert.ok(forced, '强提结果非空')
  assert.match(forced!, /^R\s*\\left\(/)
  assert.match(forced!, /\+1/)
  // 整除情形
  assert.equal(factorOutLatex('2 x + 4', '2'), '2 \\left( x+2 \\right)')
  // 非法输入返回 null 而不抛错
  assert.equal(factorOutLatex('', 'x'), null)
  assert.equal(factorOutLatex('$$\\frac{', 'x'), null)
})

test('expandParensLatex 括号展开 / 乘入分配律', () => {
  assert.equal(expandParensLatex('(x+1)^2'), 'x^2+2x+1')
  const foil = expandParensLatex('(a+b)(c+d)')
  assert.ok(foil)
  for (const term of ['ac', 'ad', 'bc', 'bd']) assert.ok(foil!.includes(term), term)
  assert.equal(expandParensLatex('2(x+1)'), '2x+2')
  assert.equal(expandParensLatex('$$\\frac{'), null)
})

test('simplifyOrCancelLatex 约分与同类项合并', () => {
  assert.equal(simplifyOrCancelLatex('\\frac{2 x}{2}'), 'x')
  assert.equal(simplifyOrCancelLatex('\\frac{x^2+x}{x}'), 'x+1')
  // 约分化简前置校验：非分式不再强行合并同类项
  assert.equal(simplifyOrCancelLatex('x + x'), null)
  assert.equal(simplifyOrCancelLatex('$$\\frac{'), null)
})

test('latexIme 前缀筛选与光标前命令检测', () => {
  assert.deepEqual(detectLatexCommand('x + \\fr'), { start: 4, query: 'fr' })
  assert.deepEqual(detectLatexCommand('\\'), { start: 0, query: '' })
  assert.deepEqual(detectLatexCommand('\\alp'), { start: 0, query: 'alp' })
  assert.equal(detectLatexCommand('x + 1'), null)
  assert.equal(detectLatexCommand('\\frac{'), null)

  const frac = filterLatexCandidates('fr')
  assert.ok(frac.length > 0)
  assert.equal(frac[0].command, '\\frac')

  const alpha = filterLatexCandidates('alp')
  assert.equal(alpha[0].command, '\\alpha')

  // 中文别名过滤
  const byName = filterLatexCandidates('分式')
  assert.equal(byName[0].command, '\\frac')
})

test('latexIme \\frac 补齐 \\frac{}{} 与连续 Tab 跳槽光标计算', () => {
  const frac = LATEX_IME_CANDIDATES.find((c) => c.command === '\\frac')!
  const completed = completionFor(frac)
  assert.equal(completed.text, '\\frac{}{}')
  assert.deepEqual(completed.slots, [
    { start: 6, end: 6 },
    { start: 8, end: 8 },
  ])

  // Tab：槽 0 → 槽 1 → 退出
  assert.deepEqual(nextLatexSlot(completed.slots, 6, 1), { start: 8, end: 8 })
  assert.deepEqual(nextLatexSlot(completed.slots, 8, 1), { exit: true })
  // Shift+Tab：槽 1 → 槽 0；槽 0 保持
  assert.deepEqual(nextLatexSlot(completed.slots, 8, -1), { start: 6, end: 6 })
  assert.deepEqual(nextLatexSlot(completed.slots, 6, -1), { start: 6, end: 6 })
})

test('自由推导块元数据仅存 index.json，源 Markdown 保持纯净', () => {
  let ws = addDocument(emptyWorkspace(), '推导块测试')
  const docId = ws.documents[0].id
  ws = addSegment(ws, docId, {
    title: '推导',
    body: '- 前提 $a + b = c$\n  - $= c$\n- 普通行',
  })
  const placement = ws.documents[0].items[0]

  ws = togglePlacementDerivationBlock(ws, docId, placement.id, 0, 'one-sided')
  assert.equal(ws.documents[0].items[0].derivationBlocks?.length, 1)
  ws = setPlacementDerivationMode(ws, docId, placement.id, 0, 'two-sided')
  assert.equal(ws.documents[0].items[0].derivationBlocks![0].mode, 'two-sided')

  const files = serializeWorkspace(ws)
  const md = files['documents/' + docId + '.md']
  // 源 Markdown 绝不注入任何自定义语法或 HTML 注释
  assert.doesNotMatch(md, /chenxi:derivation|derivationBlocks|derivation-block/)
  assert.doesNotMatch(md, /<!--.*derivation.*-->/)
  // 索引中持久化推导块
  assert.match(files['.chenxi/index.json'], /derivationBlocks/)

  // 往返无损
  const back = parseWorkspace(files)
  assert.deepEqual(back.documents[0].items[0].derivationBlocks, ws.documents[0].items[0].derivationBlocks)
})

test('自由推导块折行承接 buildContinuationLatex 正常', () => {
  assert.equal(buildContinuationLatex('a + b = c^3'), '= c^3')
  assert.equal(buildContinuationLatex('a = b = c'), '= c')
  assert.equal(buildContinuationLatex('a + b'), '= a + b')
  assert.equal(buildContinuationLatex(''), '')
})

test('wrapRangeInParens 用 \left( ... \right) 包裹单项或多项', () => {
  assert.equal(wrapRangeInParens('a + b + c', 0, 2), '\\left( a + b \\right) + c')
  assert.equal(wrapRangeInParens('x', 0, 0), '\\left( x \\right)')
})

test('sanitizeOperatorSequence / insertTermIntoLatex 强制显式运算符连接', () => {
  const t = (raw: string) => ({ id: raw, kind: 'term' as const, raw })
  assert.equal(sanitizeOperatorSequence([t('a'), t('b'), t('c')]), 'a \\cdot b \\cdot c')
  assert.equal(insertTermIntoLatex('c', 'a', 1), 'c \\cdot a')
})

test('moveFracSubTermOut 从分母移出时目标端变倒数且源分式可消壳', () => {
  assert.deepEqual(
    moveFracSubTermOut('y + \\frac{A}{X}', 2, 'den', 0, 'z', 1),
    { source: 'y + A', target: 'z \\cdot \\frac{1}{X}' },
  )
})

test('SHORTCUT_MATRIX 与默认 pack 键锁定 Phase B 约定', () => {
  assert.equal(DEFAULT_KEYS.pack, '(')
  assert.ok(SHORTCUT_MATRIX.some((entry) => entry.key === 'Alt+F' && entry.label.includes('提取公因式')))
  assert.ok(SHORTCUT_MATRIX.some((entry) => entry.key === '(' && entry.label.includes('括号分组')))
})

test('自由推导块锚点基于实时草稿正文生成与回读', () => {
  const body = '- 前提 $a + b = c$\n  - $= c$\n- 普通行'
  const anchor = anchorForLine(body, 0)
  assert.ok(anchor, '实时正文可生成锚点')
  const blocks = [{ anchor: anchor!, mode: 'one-sided' as const }]
  // 用实时正文回读，与开启时生成的锚点一致
  assert.deepEqual(resolveDerivationLines(body, blocks), [{ line: 0, mode: 'one-sided' }])
  // liveBodySegment 只替换 body，供锚点计算
  const live = liveBodySegment(undefined, body)
  assert.equal(live.body, body)
  // 正文对不上时不会误报
  assert.deepEqual(resolveDerivationLines('- 完全不同的行', blocks), [])
})

test('新建卡本地自由推导块在正文前插行后仍跟随原锚点', () => {
  const original = '- 前提 $a + b = c$\n  - $$= c$$'
  const anchor = anchorForLine(original, 0)
  assert.ok(anchor)
  const shifted = '- 新增说明\n' + original
  assert.deepEqual(resolveDerivationLines(shifted, [{ anchor: anchor!, mode: 'one-sided' }]), [
    { line: 1, mode: 'one-sided' },
  ])
})

test('内嵌推导块子树往返序列化保持缩进层级且零语法污染', () => {
  const body = '- $a + b = c$\n  - $= c$\n  - $= c$\n- 尾行'
  const rows = parseLogseqBlocks(body)
  const sub = embeddedSubtreeBody(rows, 0)
  // 相对缩进标准化：根 0 层、子 1 层
  assert.equal(sub, '- $a + b = c$\n  - $= c$\n  - $= c$')
  // 源 Markdown 不含任何专有语法 / 注释污染
  assert.doesNotMatch(sub, /chenxi|derivationBlocks|derivation-block/i)
  assert.doesNotMatch(sub, /<!--/)
  // 写回外层行树后与原正文逐字一致
  const merged = applyEmbeddedBody(rows, 0, sub, rows[0].depth)
  assert.equal(serializeLogseqBlocks(merged), body)
})

test('单边模式开启推导块时为空子行生成 = RHS 续推文本', () => {
  assert.equal(continuationForEmptyChild('a + b = c^3'), '$$= c^3$$')
  assert.equal(continuationForEmptyChild('a + b'), '$$= a + b$$')
  assert.equal(continuationForEmptyChild(undefined), '')
})

const mkRow = (text: string): OutlineRow => ({ id: text, depth: 0, marker: '- ', text })

test('rowKind 将整行单美元公式识别为 formula，混排文本仍为 text', () => {
  assert.equal(rowKind(mkRow('$a = b$')), 'formula')
  assert.equal(rowKind(mkRow('$a = b$ // 注释')), 'formula')
  assert.equal(rowKind(mkRow('∎ $a = b$')), 'formula')
  assert.equal(rowKind(mkRow('$$a = b$$')), 'formula')
  assert.equal(rowKind(mkRow('∎ $$a = b$$')), 'formula')
  // 混排公式句与纯文本仍为普通文本行
  assert.equal(rowKind(mkRow('已知 $a=1$ 求 $b$')), 'text')
  assert.equal(rowKind(mkRow('这是一句说明')), 'text')
  assert.equal(rowKind(mkRow('$a=1$ 且 $b=2$')), 'text')
})

test('isWholeLineFormula 与 parseDerivationRow 支持整行单美元公式', () => {
  assert.equal(isWholeLineFormula('$a = b$'), true)
  assert.equal(isWholeLineFormula('已知 $a=1$ 求 $b$'), false)
  assert.deepEqual(parseDerivationRow('$a = b$ // 说明'), {
    latex: 'a = b',
    note: '说明',
    done: false,
  })
  assert.deepEqual(parseDerivationRow('$a + b = p$'), {
    latex: 'a + b = p',
    note: undefined,
    done: false,
  })
  assert.deepEqual(parseDerivationRow('∎ $a = b$ // 证毕'), {
    latex: 'a = b',
    note: '证毕',
    done: true,
  })
  // 兼容既有 `$$…$$`
  assert.deepEqual(parseDerivationRow('$$a + b = p$$ // 移项整理'), {
    latex: 'a + b = p',
    note: '移项整理',
    done: false,
  })
  // 混排文本按原样返回，不被误拆
  assert.deepEqual(parseDerivationRow('已知 $a=1$ 求 $b$'), {
    latex: '已知 $a=1$ 求 $b$',
    note: undefined,
    done: false,
  })
})

test('内嵌单边模式在选中行按 Enter 时复制上一行 = RHS', () => {
  const prevLatex = parseDerivationRow('$a + b = c^3$').latex.trim()
  const cont = buildContinuationLatex(prevLatex)
  assert.equal(cont, '= c^3')
  assert.equal(formatDerivationRow({ latex: cont }), '$$= c^3$$')
})

test('canSimplifyOrCancel 与 simplifyOrCancelLatex 拒绝非分式与特殊算子，放行合法分式', () => {
  assert.deepEqual(canSimplifyOrCancel('a + b'), { ok: false, reason: '约分化简仅适用于分式' })
  assert.equal(simplifyOrCancelLatex('a + b'), null)
  for (const latex of ['\\frac{a}{b} + \\sum_{i=1}^n i', '\\delta \\cdot \\frac{x}{y}', '\\frac{1}{2} \\int f']) {
    assert.equal(canSimplifyOrCancel(latex).ok, false, latex)
    assert.match(canSimplifyOrCancel(latex).reason ?? '', /求和\/微积分\/特殊算子/)
    assert.equal(simplifyOrCancelLatex(latex), null, latex)
  }
  assert.deepEqual(canSimplifyOrCancel('\\frac{2 x}{2}'), { ok: true })
  assert.equal(simplifyOrCancelLatex('\\frac{2 x}{2}'), 'x')
  assert.equal(simplifyOrCancelLatex('\\dfrac{x^2}{x}'), 'x')
})

test('canExpandParens / canFactorOut 拒绝无括号或含等号/非初等算子输入', () => {
  assert.deepEqual(canExpandParens('a + b'), { ok: false, reason: '展开括号需选中含括号的表达式' })
  assert.equal(expandParensLatex('a + b'), null)
  assert.equal(canExpandParens('\\sum_{i} (a + b)').ok, false)

  assert.deepEqual(canFactorOut(''), { ok: false, reason: '提公因式需先选中表达式' })
  assert.equal(canFactorOut('x = y + 1').ok, false)
  assert.match(canFactorOut('x = y + 1').reason ?? '', /等号/)
  assert.equal(canFactorOut('\\int f\\,dx').ok, false)
  assert.equal(factorOutLatex('\\int f\\,dx', 'x'), null)
  assert.equal(factorOutLatex('x = y', 'x'), null)

  assert.equal(canFactorOut('L s + R').ok, true)
  assert.equal(canExpandParens('2(x+1)').ok, true)
})

test('LATEX_IME_CANDIDATES 覆盖工科高频符号且空槽命令均带可读 preview', () => {
  assert.ok(LATEX_IME_CANDIDATES.length >= 100, '候选数应 ≥ 100，实际 ' + LATEX_IME_CANDIDATES.length)
  const commands = new Set(LATEX_IME_CANDIDATES.map((c) => c.command))
  for (const cmd of ['\\mathbb', '\\mathcal', '\\tilde', '\\bar', '\\Delta']) {
    assert.ok(commands.has(cmd), '缺少 ' + cmd)
  }
  for (const c of LATEX_IME_CANDIDATES) {
    if (c.template.includes('{}')) {
      assert.ok(c.preview && c.preview.trim().length > 0, c.command + ' 缺少非空 preview')
      assert.ok(!c.preview.includes('{}'), c.command + ' 的 preview 仍含空槽 {}')
    }
  }
})

test('filterLatexCandidates 区分大小写命令前缀优先级', () => {
  const upper = filterLatexCandidates('D')
  assert.equal(upper[0].command, '\\Delta')
  const lower = filterLatexCandidates('d')
  const deltaIdx = lower.findIndex((c) => c.command === '\\delta')
  const upperIdx = lower.findIndex((c) => c.command === '\\Delta')
  assert.ok(deltaIdx >= 0)
  assert.ok(upperIdx < 0 || deltaIdx < upperIdx, '小写 \\d 时小写命令应排在大写之前')
})

test('filterLatexCandidates 分级排序：最精确匹配恒居首、前缀按长度升序', () => {
  // 输入 `in` → `\in` 绝对第 1，`\int` 紧随其后（不回归为 `\int` 抢第 1）。
  const inList = filterLatexCandidates('in')
  assert.equal(inList[0].command, '\\in')
  const intIdx = inList.findIndex((c) => c.command === '\\int')
  assert.ok(intIdx > 0, '\\int 应排在 \\in 之后')

  // 输入 `sin` → `\sin` 第 1，`\sinh` 排后。
  const sinList = filterLatexCandidates('sin')
  assert.equal(sinList[0].command, '\\sin')
  const sinhIdx = sinList.findIndex((c) => c.command === '\\sinh')
  assert.ok(sinhIdx > 0, '\\sinh 应排在 \\sin 之后')

  // 输入 `le` → `\le` 第 1，`\leq` 排后。
  const leList = filterLatexCandidates('le')
  assert.equal(leList[0].command, '\\le')
  const leqIdx = leList.findIndex((c) => c.command === '\\leq')
  assert.ok(leqIdx > 0, '\\leq 应排在 \\le 之后')

  // 区分大小写前缀不回归：输入大写 `D` 时 `\Delta` 第 1。
  const upper = filterLatexCandidates('D')
  assert.equal(upper[0].command, '\\Delta')
})

test('单边未修改克隆行识别校验（防止 Enter 连生重复行）', () => {
  const prevLatex = 'a + b = c^3'
  assert.equal(buildContinuationLatex(prevLatex), '= c^3')
  assert.equal(isUnmodifiedContinuation('= c^3', prevLatex), true)
  assert.equal(isUnmodifiedContinuation('', prevLatex), true)
  assert.equal(isUnmodifiedContinuation('= c^3 + d', prevLatex), false)
  assert.equal(isUnmodifiedContinuation('= c^4', prevLatex), false)
})

test('applyEmbeddedBody 深度钳制：子行 depth=0 被钳制为 depth>=1 不泄漏到外层', () => {
  const rows = parseLogseqBlocks('- 根行')
  // 内嵌编辑器异常写回时子行退回 depth=0：必须被钳制为根行的子行（缩进 2 空格）。
  const merged = applyEmbeddedBody(rows, 0, '- 根行\n- 逃逸行', 0)
  const serialized = serializeLogseqBlocks(merged)
  assert.equal(serialized, '- 根行\n  - 逃逸行')
  // 绝不允许出现两个顶层兄弟行。
  assert.equal(serialized.split('\n').filter((l) => l.startsWith('- ')).length, 1)
})

test('expandSelectedInLatex 单括号项单步分配律（保留相邻因子，前导负号守恒）', () => {
  assert.equal(
    expandSelectedInLatex('(R + Ls) \\cdot (Js + b)', 0, 0),
    'R \\cdot (Js + b) + Ls \\cdot (Js + b)',
  )
  assert.equal(
    expandSelectedInLatex('x - (a - b) \\cdot (c + d)', 2, 2),
    'x - a \\cdot (c + d) + b \\cdot (c + d)',
  )
  // 前紧邻负号去括号：x - (a - b) → x - a + b
  assert.equal(expandSelectedInLatex('x - (a - b)', 2, 2), 'x - a + b')
  assert.equal(expandSelectedInLatex('\\left(x+1\\right)^2', 0, 0), 'x^2 + 2x + 1')
  assert.equal(
    expandSelectedInLatex('(a+b) \\cdot x \\cdot (a+b)', 4, 4),
    '(a+b) \\cdot x \\cdot a + (a+b) \\cdot x \\cdot b',
  )
})

test('expandSelectedInLatex 多选整体全展开', () => {
  const full = expandSelectedInLatex('(R + Ls) \\cdot (Js + b)', 0, 2)
  assert.ok(full, '多选展开结果非空')
  assert.doesNotMatch(full!, /[()]/)
  for (const term of ['JLs^2', 'JRs', 'Lbs', 'Rb']) assert.ok(full!.includes(term), term)
})

test('suggestCancelFactors 建议默认整约因子与快捷选项', () => {
  const sug = suggestCancelFactors('\\frac{2ks + 4k}{2k}')
  assert.ok(sug)
  assert.equal(sug!.defaultFactor, '2k')
  assert.deepEqual(sug!.options, ['2k', '2', 'k'])
})

test('cancelFactorInFractionLatex 按指定因子约分 / 默认整约 / 去分母', () => {
  assert.equal(cancelFactorInFractionLatex('\\frac{2ks + 4k}{2k}', 'k'), '\\frac{2s+4}{2}')
  assert.equal(cancelFactorInFractionLatex('\\frac{2ks + 4k}{2k}', '2'), '\\frac{ks+2k}{k}')
  assert.equal(cancelFactorInFractionLatex('\\frac{2ks + 4k}{2k}', '2k'), 's+2')
  // 未传因子：回退整约（分母约成 1 去分母）
  assert.equal(cancelFactorInFractionLatex('\\frac{2ks + 4k}{2k}'), 's+2')
})

test('insertTermIntoFracPart 分子 1 替换 / 乘入加括号 / 纯乘积 slot 插入', () => {
  assert.equal(insertTermIntoFracPart('\\frac{1}{s}', 'num', 'K'), '\\frac{K}{s}')
  assert.equal(insertTermIntoFracPart('\\frac{a+b}{c}', 'num', 'k', 0, { mode: 'mul' }), '\\frac{k \\cdot (a+b)}{c}')
  assert.equal(insertTermIntoFracPart('\\frac{a}{b \\cdot c}', 'den', 'd', 1), '\\frac{a}{b \\cdot d \\cdot c}')
})

test('moveTermIntoFracPart 外部项乘入 / 同分式分子分母互拖', () => {
  assert.equal(
    moveTermIntoFracPart('k \\cdot \\frac{a+b}{c}', 0, 2, 'num', 0),
    '\\frac{k \\cdot (a+b)}{c}',
  )
  // 分母子项跨分式线移入分子需取倒数，保证整行数学等价（a/(b·c) → a·(1/b)/c）。
  const cross = moveTermIntoFracPart('\\frac{a}{b \\cdot c}', 0, 0, 'num', 1, { part: 'den', subTokenIndex: 0 })
  assert.equal(cross, '\\frac{a \\cdot \\frac{1}{b}}{c}')
  assert.equal(checkDerivationEquivalence('\\frac{a}{b \\cdot c}', cross, 'one-sided').status, 'equivalent')
})

test('suggestCancelFactors / cancelFactorInFractionLatex 复合分式约分（MathJSON AST）', () => {
  const expr = '(R \\cdot \\frac{(Js + b)}{R})'
  const sug = suggestCancelFactors(expr)
  assert.ok(sug)
  assert.equal(sug!.defaultFactor, 'R')
  assert.ok(sug!.options.includes('R'))

  const result = cancelFactorInFractionLatex(expr, 'R')
  assert.ok(result, '约分结果非空')
  // 约去 R 后与 Js + b 等价，绝不返回 \frac{Js+b}{R} 等不等价结果。
  assert.equal(checkDerivationEquivalence('Js + b', result!, 'one-sided').status, 'equivalent')
  assert.notEqual(result, '\\frac{Js+b}{R}')
  assert.notEqual(checkDerivationEquivalence(expr, result!, 'one-sided').status, 'mismatch')

  // 不带外层括号的复合分式同样根治错约。
  const result2 = cancelFactorInFractionLatex('R \\cdot \\frac{Js + b}{R}', 'R')
  assert.ok(result2)
  assert.equal(checkDerivationEquivalence('Js + b', result2!, 'one-sided').status, 'equivalent')
  assert.notEqual(result2, '\\frac{Js+b}{R}')
})

test('reciprocalTermLatex 求倒数（\frac{1}{X} 化简 / 一般分式翻转 / 普通项）', () => {
  assert.equal(reciprocalTermLatex('R'), '\\frac{1}{R}')
  assert.equal(reciprocalTermLatex('\\frac{1}{R}'), 'R')
  assert.equal(reciprocalTermLatex('\\frac{a}{b}'), '\\frac{b}{a}')
  assert.equal(reciprocalTermLatex('\\frac{b}{a}'), '\\frac{a}{b}')
  assert.equal(reciprocalTermLatex('Js + b'), '\\frac{1}{Js + b}')
  assert.equal(reciprocalTermLatex('(Js + b)'), '\\frac{1}{Js + b}')
})

test('moveTermIntoFracPart 同行移入分母自动取倒数且保持等价', () => {
  // R·(Js+b)/k 把 R 移入分母 → 分母含 1/R 且等价
  const r1 = moveTermIntoFracPart('R \\cdot \\frac{Js + b}{k}', 0, 2, 'den', 0)
  assert.ok(r1.includes('\\frac{1}{R}'), '分母应含 1/R，实际：' + r1)
  assert.equal(checkDerivationEquivalence('R \\cdot \\frac{Js + b}{k}', r1, 'one-sided').status, 'equivalent')

  // 1/R · (Js+b)/k 把 1/R 移入分母 → 分母含 R 且等价
  const r2 = moveTermIntoFracPart('\\frac{1}{R} \\cdot \\frac{Js + b}{k}', 0, 2, 'den', 0)
  assert.doesNotMatch(r2, /\\frac\{1\}\{R\}/, '原 1/R 应被取倒数移除，实际：' + r2)
  assert.ok(r2.includes('R'), '分母应含 R，实际：' + r2)
  assert.equal(checkDerivationEquivalence('\\frac{1}{R} \\cdot \\frac{Js + b}{k}', r2, 'one-sided').status, 'equivalent')

  // 同分式分子移入分母同样等价
  const r3 = moveTermIntoFracPart('\\frac{a}{b}', 0, 0, 'den', 0, { part: 'num', subTokenIndex: 0 })
  assert.equal(checkDerivationEquivalence('\\frac{a}{b}', r3, 'one-sided').status, 'equivalent')
})

test('insertTermIntoFracPart 跨行拖入保持原项（不取倒数）', () => {
  assert.equal(insertTermIntoFracPart('\\frac{a}{b}', 'den', 'R', 0), '\\frac{a}{R \\cdot b}')
  assert.equal(insertTermIntoFracPart('\\frac{a}{1}', 'den', 'R', 0), '\\frac{a}{R}')
})

test('moveFracSubTermOutSameRow 分子乘积因子移出且等价', () => {
  const original = '\\frac{R \\cdot (Js + b)}{k}'
  const result = moveFracSubTermOutSameRow(original, 0, 'num', 0, 1)
  assert.equal(result.error, undefined)
  assert.match(result.latex, /\\cdot\s*R/)
  assert.equal(checkDerivationEquivalence(original, result.latex, 'one-sided').status, 'equivalent')
})

test('moveFracSubTermOutSameRow 分子加减和式按拆项律拆分', () => {
  assert.deepEqual(moveFracSubTermOutSameRow('\\frac{a + b}{c}', 0, 'num', 0, 1), {
    latex: '\\frac{a}{c} + \\frac{b}{c}',
  })
  assert.deepEqual(moveFracSubTermOutSameRow('\\frac{a - b}{c}', 0, 'num', 2, 1), {
    latex: '\\frac{a}{c} - \\frac{b}{c}',
  })
  // 拆项结果严格等价
  assert.equal(
    checkDerivationEquivalence('\\frac{a + b}{c}', '\\frac{a}{c} + \\frac{b}{c}', 'one-sided').status,
    'equivalent',
  )
  assert.equal(
    checkDerivationEquivalence('\\frac{a - b}{c}', '\\frac{a}{c} - \\frac{b}{c}', 'one-sided').status,
    'equivalent',
  )
})

test('moveFracSubTermOutSameRow 分母乘积移出取倒数且互逆还原', () => {
  const r1 = moveFracSubTermOutSameRow('\\frac{Js + b}{R \\cdot k}', 0, 'den', 0, 1)
  assert.ok(r1.latex.includes('\\frac{1}{R}'), '分母移出应含 1/R，实际：' + r1.latex)
  assert.equal(checkDerivationEquivalence('\\frac{Js + b}{R \\cdot k}', r1.latex, 'one-sided').status, 'equivalent')

  // \frac{1}{R} 移出取倒数还原为 R，与拖入分母严格互逆
  const r2 = moveFracSubTermOutSameRow('\\frac{Js + b}{\\frac{1}{R} \\cdot k}', 0, 'den', 0, 1)
  assert.ok(r2.latex.includes('R'), '1/R 移出应还原为 R，实际：' + r2.latex)
  assert.doesNotMatch(r2.latex, /\\frac\{1\}\{R\}/)
  assert.equal(checkDerivationEquivalence('\\frac{Js + b}{\\frac{1}{R} \\cdot k}', r2.latex, 'one-sided').status, 'equivalent')
})

test('moveFracSubTermOutSameRow 分母加减和式拒绝且保持原式', () => {
  const result = moveFracSubTermOutSameRow('\\frac{a}{b + c}', 0, 'den', 0, 1)
  assert.ok(result.error, '应返回错误提示')
  assert.equal(result.latex, '\\frac{a}{b + c}')
})

test('parseScriptTerm / rebuildScriptTerm 覆盖常见上下标', () => {
  assert.deepEqual(parseScriptTerm('s^2'), { base: 's', sup: '2' })
  assert.deepEqual(parseScriptTerm('J_m'), { base: 'J', sub: 'm' })
  assert.deepEqual(parseScriptTerm('e^{-st}'), { base: 'e', sup: '-st' })
  assert.deepEqual(parseScriptTerm('(R+Ls)^2'), { base: '(R+Ls)', sup: '2' })
  // 顶层分式与大算子不作为角标项
  assert.equal(parseScriptTerm('\\frac{a}{b}'), null)
  assert.equal(parseScriptTerm('\\sum_i x'), null)
  assert.equal(parseScriptTerm('R'), null)

  assert.equal(rebuildScriptTerm({ base: 's', sup: '2' }), 's^2')
  assert.equal(rebuildScriptTerm({ base: 'J', sub: 'm' }), 'J_m')
  assert.equal(rebuildScriptTerm({ base: 'e', sup: '-st' }), 'e^{-st}')
  assert.equal(rebuildScriptTerm({ base: '(R+Ls)', sup: '2' }), '(R+Ls)^2')
  assert.equal(rebuildScriptTerm({ base: 'x', sub: 'ij', sup: 'k' }), 'x_{ij}^k')
})

test('removeScriptSubTerm 移空自动消去角标外壳', () => {
  assert.equal(removeScriptSubTerm('x_{a \\cdot b}', 'sub', 0), 'x_b')
  assert.equal(removeScriptSubTerm('x_a', 'sub', 0), 'x')
  assert.equal(removeScriptSubTerm('x^a', 'sup', 0), 'x')
})

test('insertTermIntoScriptPart 拖入上标/下标', () => {
  assert.equal(insertTermIntoScriptPart('x^2', 'sup', 'a', 1), 'x^{2 \\cdot a}')
  assert.equal(insertTermIntoScriptPart('x', 'sub', 'i'), 'x_i')
  assert.equal(insertTermIntoScriptPart('x^{a+b}', 'sup', 'k', 0, { mode: 'mul' }), 'x^{k \\cdot (a+b)}')
})

test('moveTermIntoScriptPart / moveScriptSubTermOutSameRow 角标项互拖与移出', () => {
  assert.equal(moveTermIntoScriptPart('k \\cdot x^2', 0, 2, 'sup', 1), 'x^{2 \\cdot k}')
  assert.equal(moveScriptSubTermOutSameRow('s^{a \\cdot b}', 0, 'sup', 0, 1), 's^b \\cdot a')
})
