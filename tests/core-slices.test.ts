import test from 'node:test'
import assert from 'node:assert/strict'
import {
  addDocument,
  addSegment,
  editSegment,
  emptyWorkspace,
  getDocument,
  getSliceLine,
  parseWorkspace,
  placementTitle,
  referenceSegment,
  serializeWorkspace,
  slicePatch,
  updatePlacement,
} from '../src/core'
import type { Workspace } from '../src/core'

function fixture() {
  let ws = addDocument(emptyWorkspace(), '定义')
  const owner = ws.documents[0].id
  ws = addSegment(ws, owner, { title: '归一化', body: '- 前提\n  - 当前定义\n- 性质' })
  const id = ws.documents[0].items[0].segmentId
  ;((ws = addDocument(ws, '实验')), (ws = referenceSegment(ws, ws.documents[1].id, id)))
  const doc = ws.documents[1].id,
    p = ws.documents[1].items[0].id
  ws = updatePlacement(ws, doc, p, slicePatch(ws.segments[id], 1))
  const result = (state: Workspace) => {
    const item = getDocument(state, doc).items[0],
      source = state.segments[id]
    return [getSliceLine(source, item), placementTitle(source, item)]
  }
  return { ws, id, owner, doc, p, result }
}

test('anchored slices reflect inline edits, move with inserted rows and follow reordered source lines', () => {
  const f = fixture()
  let { ws } = f
  assert.deepEqual(f.result(ws), [1, '当前定义'])
  ws = editSegment(ws, f.id, { body: '- 前提\n  - 新定义\n- 性质' })
  assert.deepEqual(f.result(ws), [1, '新定义'])
  ws = editSegment(ws, f.id, { body: '- 新增导言\n- 前提\n  - 新定义\n- 性质' })
  assert.deepEqual(f.result(ws), [2, '新定义'])
  ws = editSegment(ws, f.id, { body: '- 性质\n  - 新定义\n- 新增导言\n- 前提' })
  assert.deepEqual(f.result(ws), [1, '新定义'])
  const files = serializeWorkspace(ws)
  assert.doesNotMatch(files['.chenxi/index.json'], /新定义/)
  assert.deepEqual(parseWorkspace(files), ws)
  ws = editSegment(ws, f.id, { body: '- 性质\n- 新增导言\n- 前提' })
  assert.deepEqual(f.result(ws), [undefined, '归一化'])
  assert.equal(getDocument(ws, f.doc).items[0].sliceAnchor, undefined)
})

test('reopening after an external edit rebases the same slice, deletion falls back to the source title', () => {
  const f = fixture(),
    files = serializeWorkspace(f.ws),
    path = `documents/${f.owner}.md`
  files[path] = files[path].replace('- 前提\n  - 当前定义', '- 导言\n- 前提\n  - 外部改写定义')
  const reopened = parseWorkspace(files)
  assert.deepEqual(f.result(reopened), [2, '外部改写定义'])
  const saved = serializeWorkspace(reopened)
  assert.doesNotMatch(saved['.chenxi/index.json'], /外部改写定义/)
  saved[path] = saved[path].replace('  - 外部改写定义\n', '')
  assert.deepEqual(f.result(parseWorkspace(saved)), [undefined, '归一化'])
})

test('old string slices migrate, unresolved legacy names and explicit clearing use the live segment title', () => {
  const f = fixture(),
    files = serializeWorkspace(f.ws),
    meta = JSON.parse(files['.chenxi/index.json'])
  const item = meta.placements[f.p]
  delete item.sliceAnchor
  item.slice = '当前定义'
  files['.chenxi/index.json'] = JSON.stringify(meta)
  let ws = parseWorkspace(files)
  assert.deepEqual(f.result(ws), [1, '当前定义'])
  assert.equal(getDocument(ws, f.doc).items[0].slice, undefined)
  assert.ok(getDocument(ws, f.doc).items[0].sliceAnchor)
  ws = editSegment(ws, f.id, { body: '- 前提\n  - 通过旧库引用编辑源块\n- 性质' })
  assert.deepEqual(f.result(ws), [1, '通过旧库引用编辑源块'])
  ws = updatePlacement(ws, f.doc, f.p, slicePatch(ws.segments[f.id], undefined))
  assert.deepEqual(f.result(ws), [undefined, '归一化'])
  item.slice = '已彻底删除的旧切片'
  files['.chenxi/index.json'] = JSON.stringify(meta)
  assert.deepEqual(f.result(parseWorkspace(files)), [undefined, '归一化'])
})
