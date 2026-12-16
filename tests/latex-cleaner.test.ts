import test from 'node:test'
import assert from 'node:assert/strict'
import { cleanAndValidateLatex } from '../src/core/latexCleaner'

test('剥离外围定界符 $$…$$ / \\[…\\] / $…$', () => {
  assert.equal(cleanAndValidateLatex('$$x + 1$$').latex, 'x + 1')
  assert.equal(cleanAndValidateLatex('\\[x + 1\\]').latex, 'x + 1')
  assert.equal(cleanAndValidateLatex('$x + 1$').latex, 'x + 1')
})

test('剥离末尾孤立公式编号并填入 equationTag', () => {
  const tag = cleanAndValidateLatex(String.raw`E = mc^2 \tag{2.4}`)
  assert.equal(tag.ok, true)
  assert.equal(tag.latex, 'E = mc^2')
  assert.equal(tag.equationTag, '2.4')

  assert.deepEqual(
    { latex: cleanAndValidateLatex(String.raw`y = mx + b \quad (3.12)`).latex, tag: cleanAndValidateLatex(String.raw`y = mx + b \quad (3.12)`).equationTag },
    { latex: 'y = mx + b', tag: '3.12' },
  )
  const qquad = cleanAndValidateLatex(String.raw`y = mx + b \qquad (3.12)`)
  assert.equal(qquad.latex, 'y = mx + b')
  assert.equal(qquad.equationTag, '3.12')

  const isolated = cleanAndValidateLatex('y = mx + b (A.1)')
  assert.equal(isolated.latex, 'y = mx + b')
  assert.equal(isolated.equationTag, 'A.1')

  const fullwidth = cleanAndValidateLatex('y = mx + b （3.12）')
  assert.equal(fullwidth.latex, 'y = mx + b')
  assert.equal(fullwidth.equationTag, '3.12')

  const bracket = cleanAndValidateLatex('y = mx + b [2.1]')
  assert.equal(bracket.latex, 'y = mx + b')
  assert.equal(bracket.equationTag, '2.1')
})

test('绝不误伤 f(x) / \\sin(x) / (a+b) 等表达式内部括号', () => {
  const f = cleanAndValidateLatex('f(x)')
  assert.equal(f.ok, true)
  assert.equal(f.latex, 'f(x)')
  assert.equal(f.equationTag, undefined)

  const sin = cleanAndValidateLatex(String.raw`\sin(x) + (a+b)`)
  assert.equal(sin.ok, true)
  assert.equal(sin.latex, String.raw`\sin(x) + (a+b)`)
  assert.equal(sin.equationTag, undefined)
})

test('多行 / 顶层 \\\\ 统一规范为单行 \\begin{aligned}，输出绝不含原始换行', () => {
  const nl = cleanAndValidateLatex('a = b\nc = d')
  assert.equal(nl.ok, true)
  assert.equal(nl.latex, '\\begin{aligned} a = b \\\\ c = d \\end{aligned}')
  assert.equal(nl.latex.includes('\n'), false)

  const bs = cleanAndValidateLatex(String.raw`a = b \\ c = d`)
  assert.equal(bs.ok, true)
  assert.equal(bs.latex, '\\begin{aligned} a = b \\\\ c = d \\end{aligned}')
})

test('修补未成对 \\left/\\right 与未闭合花括号', () => {
  const left = cleanAndValidateLatex(String.raw`\left( x + 1`)
  assert.equal(left.ok, true)
  assert.equal(left.latex, String.raw`\left( x + 1 \right.`)

  const right = cleanAndValidateLatex(String.raw`x + 1 \right)`)
  assert.equal(right.ok, true)
  assert.equal(right.latex, 'x + 1 )')

  const brace = cleanAndValidateLatex(String.raw`\frac{1}{2`)
  assert.equal(brace.ok, true)
  assert.equal(brace.latex, String.raw`\frac{1}{2}`)
})

test('KaTeX 非法语法拦截并返回 error', () => {
  const bad = cleanAndValidateLatex(String.raw`\foo{bar}`)
  assert.equal(bad.ok, false)
  assert.ok(bad.error)

  const incomplete = cleanAndValidateLatex(String.raw`\frac{1}`)
  assert.equal(incomplete.ok, false)
  assert.ok(incomplete.error)
})
