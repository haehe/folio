import test from 'node:test'
import assert from 'node:assert/strict'
import {
  expandSnippet,
  indentSubtree,
  isInsideUnclosedDisplayMath,
  latexSnippets,
  mathEnvironment,
  moveSubtree,
  parseLogseqBlocks,
  parseRows,
  rowsToBody,
  serializeLogseqBlocks,
} from '../src/editor/outline'

test('大纲缩进带上全部后代并保留邻近段落与 Markdown 公式', () => {
  const raw = '- 引导块\n- 推导\n  - 代换\n    - $x_1$\n- 结论\n\n$$\nf(x)=x+1\n$$'
  const rows = parseRows(raw)
  const nested = indentSubtree(rows, 1, false)
  assert.deepEqual(nested.slice(0,5).map(r => r.depth), [0,1,2,3,0])
  assert.equal(rowsToBody(indentSubtree(nested,1,true)),raw)
  assert.equal(indentSubtree(rows,0,false),rows)
})

test('分式与积分模板按参数序号跳转，最终定位在展开内容尾部', () => {
  const fraction = expandSnippet(latexSnippets.find(s => s.trigger === 'frac')!.expansion)
  assert.equal(fraction.text,'\\frac{}{}')
  assert.deepEqual(fraction.stops.map(({start,end})=>[start,end]),[[6,6],[8,8],[9,9]])
  const integral = expandSnippet(latexSnippets.find(s => s.trigger === 'int')!.expansion)
  assert.deepEqual(integral.stops.map(({start,end})=>integral.text.slice(start,end)), ['a','b','f(x)','x',''])
})

test('区分行内、块级及转义美元符号，公式补全仅在数学环境中触发', () => {
  assert.equal(mathEnvironment('费用 \\$10，$x'), '$')
  assert.equal(mathEnvironment('$$\na+b'), '$$')
  assert.equal(mathEnvironment('$$\na+b\n$$'), '')
  assert.equal(mathEnvironment('费用 \\$10，$x$'), '')
})

test('Logseq 块解析将多行块级公式归为单块并支持层级往返序列化', () => {
  const sample = '$$\n\\mathrm{Attention}(Q,K,V)=V\n$$\n\n- 第一点\n  - 子说明\n- 第二点'
  const blocks = parseLogseqBlocks(sample)
  assert.equal(blocks.length, 4)
  assert.equal(blocks[0].text, '$$\n\\mathrm{Attention}(Q,K,V)=V\n$$')
  assert.deepEqual(blocks.slice(1).map((b) => b.depth), [0, 1, 0])
  const roundTripped = parseLogseqBlocks(serializeLogseqBlocks(blocks))
  assert.equal(roundTripped.length, blocks.length)
  assert.equal(roundTripped[0].text, blocks[0].text)
  assert.equal(isInsideUnclosedDisplayMath('$$\nE=mc^2'), true)
  assert.equal(isInsideUnclosedDisplayMath('$$\nE=mc^2\n$$'), false)
})

test('moveSubtree 携带后代移动、设为子节点并拦截非法落点', () => {
  const rows = parseRows('- a\n  - a1\n    - a1x\n  - a2\n- b\n- c')
  // before：把 b 移到 a 前
  const before = moveSubtree(rows, 4, 0, 'before')
  assert.deepEqual(before.slice(0, 2).map((r) => r.text), ['b', 'a'])
  // after：把 a（含子树）移到 b 后
  const after = moveSubtree(rows, 0, 4, 'after')
  assert.equal(after[0].text, 'b')
  assert.equal(after[1].text, 'a')
  assert.equal(after[1].depth, 0)
  // child：把 c 设为 b 的子节点
  const child = moveSubtree(rows, 5, 4, 'child')
  const ci = child.findIndex((r) => r.id === rows[5].id)
  assert.equal(child[ci].depth, rows[4].depth + 1)
  // 拖入自身后代：安全拦截
  assert.deepEqual(moveSubtree(rows, 0, 1, 'child'), rows)
})
