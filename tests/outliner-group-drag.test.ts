import test from 'node:test'
import assert from 'node:assert/strict'
import { isTargetInSelectedSubtrees, moveBlockGroup, type OutlineRow } from '../src/editor/outline'

function sampleTree(): OutlineRow[] {
  return [
    { id: 'r1', depth: 0, marker: '- ', text: '一' },
    { id: 'r1a', depth: 1, marker: '- ', text: '一.a' },
    { id: 'r2', depth: 0, marker: '- ', text: '二' },
    { id: 'r3', depth: 0, marker: '- ', text: '三' },
    { id: 'r3a', depth: 1, marker: '- ', text: '三.a' },
    { id: 'r4', depth: 0, marker: '- ', text: '四' },
  ]
}

test('moveBlockGroup moves consecutive top-level rows together after target subtree', () => {
  const rows = sampleTree()
  const next = moveBlockGroup(rows, ['r1', 'r2'], 'r3', 'after')
  assert.deepEqual(
    next.map((r) => [r.id, r.depth]),
    [
      ['r3', 0],
      ['r3a', 1],
      ['r1', 0],
      ['r1a', 1],
      ['r2', 0],
      ['r4', 0],
    ],
  )
})

test('moveBlockGroup moves non-contiguous selected rows in document order and preserves relative nesting', () => {
  const rows = sampleTree()
  const next = moveBlockGroup(rows, ['r4', 'r1'], 'r2', 'before')
  assert.deepEqual(
    next.map((r) => [r.id, r.depth]),
    [
      ['r1', 0],
      ['r1a', 1],
      ['r4', 0],
      ['r2', 0],
      ['r3', 0],
      ['r3a', 1],
    ],
  )
})

test('moveBlockGroup supports child placement and deduplicates ancestor+descendant selections', () => {
  const rows = sampleTree()
  const next = moveBlockGroup(rows, ['r1', 'r1a', 'r2'], 'r3', 'child')
  assert.deepEqual(
    next.map((r) => [r.id, r.depth]),
    [
      ['r3', 0],
      ['r1', 1],
      ['r1a', 2],
      ['r2', 1],
      ['r3a', 1],
      ['r4', 0],
    ],
  )
})

test('moveBlockGroup and isTargetInSelectedSubtrees reject dropping inside any selected subtree', () => {
  const rows = sampleTree()
  assert.equal(isTargetInSelectedSubtrees(rows, ['r1', 'r2'], 'r1a'), true)
  assert.equal(isTargetInSelectedSubtrees(rows, ['r1', 'r2'], 'r2'), true)
  assert.equal(isTargetInSelectedSubtrees(rows, ['r1', 'r2'], 'r4'), false)

  assert.equal(moveBlockGroup(rows, ['r1', 'r2'], 'r1a', 'after'), rows)
  assert.equal(moveBlockGroup(rows, ['r1', 'r2'], 'r2', 'before'), rows)
})
