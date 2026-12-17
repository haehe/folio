import test from 'node:test'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import {
  addDocument,
  addSegment,
  emptyWorkspace,
  handleConceptApiRequest,
  type ConceptApiRequest,
} from '../src/core'

const require = createRequire(import.meta.url)
const { createAiChatBridge } = require('../electron/ai-chat-bridge.cjs') as {
  createAiChatBridge: (opts: Record<string, unknown>) => {
    start: () => Promise<{ running: boolean; host: string; port: number | null }>
    stop: () => Promise<void>
  }
}

function seedWorkspace() {
  let ws = emptyWorkspace()
  ws = addDocument(ws, '信号与系统', 'document', '教材笔记')
  const docId = ws.documents[0]!.id
  ws = addSegment(ws, docId, {
    title: 'LTI 系统输出',
    body: '系统响应等于输入与冲激响应的 [[卷积#信号处理]]，也与 [[卷积]] 有关。',
  })
  const conv = ws.documents.find((d) => d.kind === 'concept' && d.title === '卷积')!
  ws = addSegment(ws, conv.id, {
    title: '卷积',
    body: '连续定义：$(f * g)(t) = \\int f(\\tau)g(t-\\tau)d\\tau$',
  })
  ws = addSegment(ws, conv.id, {
    title: '信号处理',
    body: '离散序列线性卷积 $y[n] = \\sum x[k]h[n-k]$',
  })
  return ws
}

test('handleConceptApiRequest lists, gets, searches, creates idempotently, and upserts sheets', () => {
  let ws = seedWorkspace()

  const listAll = handleConceptApiRequest(ws, { action: 'list' })
  assert.equal(listAll.statusCode, 200)
  assert.equal(listAll.body.ok, true)
  assert.equal(listAll.body.count, 1)
  const listed = (listAll.body.concepts as any[])[0]
  assert.equal(listed.title, '卷积')
  assert.equal(listed.sheets.length, 2)
  assert.equal(listed.refCount, 1)

  const listMiss = handleConceptApiRequest(ws, { action: 'list', query: '不存在' })
  assert.equal(listMiss.statusCode, 200)
  assert.equal(listMiss.body.count, 0)

  const getByTitle = handleConceptApiRequest(ws, { action: 'get', id: '卷积' })
  assert.equal(getByTitle.statusCode, 200)
  assert.equal((getByTitle.body.concept as any).sheets[1].references.length, 1)

  const getMiss = handleConceptApiRequest(ws, { action: 'get', id: 'missing-id' })
  assert.equal(getMiss.statusCode, 404)

  const badCreate = handleConceptApiRequest(ws, { action: 'create', title: '   ' })
  assert.equal(badCreate.statusCode, 400)

  const idempotentCreate = handleConceptApiRequest(ws, { action: 'create', title: '卷积' })
  assert.equal(idempotentCreate.statusCode, 200)
  assert.equal(idempotentCreate.body.created, false)
  assert.equal(idempotentCreate.nextWorkspace, undefined)

  const created = handleConceptApiRequest(ws, {
    action: 'create',
    title: '傅里叶变换',
    description: '正交频域分解',
    initialSheetTitle: '信号处理',
    body: '$$X(j\\omega) = \\int x(t)e^{-j\\omega t}dt$$',
  })
  assert.equal(created.statusCode, 201)
  assert.equal(created.body.created, true)
  assert.ok(created.nextWorkspace)
  ws = created.nextWorkspace!
  assert.equal((created.body.concept as any).sheets[0].title, '信号处理')

  const addedSheet = handleConceptApiRequest(ws, {
    action: 'upsertSheet',
    id: '傅里叶变换',
    title: 'AI 直觉',
    body: '- 频率分解视角。',
  })
  assert.equal(addedSheet.statusCode, 201)
  assert.equal(addedSheet.body.created, true)
  ws = addedSheet.nextWorkspace!

  const appendedSheet = handleConceptApiRequest(ws, {
    action: 'upsertSheet',
    id: '傅里叶变换',
    title: 'AI 直觉',
    body: '- 能量守恒（帕塞瓦尔）。',
    mode: 'append',
  })
  assert.equal(appendedSheet.statusCode, 200)
  assert.equal(appendedSheet.body.created, false)
  assert.equal(
    (appendedSheet.body.sheet as any).body,
    '- 频率分解视角。\n\n- 能量守恒（帕塞瓦尔）。',
  )
  ws = appendedSheet.nextWorkspace!

  const missingSheetTarget = handleConceptApiRequest(ws, {
    action: 'upsertSheet',
    id: 'nope',
    title: 'AI',
    body: 'x',
  })
  assert.equal(missingSheetTarget.statusCode, 404)

  const searched = handleConceptApiRequest(ws, { action: 'search', query: '帕塞瓦尔', limit: 10 })
  assert.equal(searched.statusCode, 200)
  assert.ok((searched.body.segments as any[]).length >= 1)
})

test('HTTP bridge serves /v1/concepts*, /v1/search with Bearer auth and forwards mutations cleanly', async () => {
  let ws = seedWorkspace()
  const token = 'folio_ext_concept_api_test_token'
  const bridge = createAiChatBridge({
    preferredPort: 0,
    token,
    version: '0.7.0',
    channel: 'local-test',
    onConceptRequest: async (req: ConceptApiRequest) => {
      const res = handleConceptApiRequest(ws, req)
      if (res.nextWorkspace) ws = res.nextWorkspace
      return { statusCode: res.statusCode, body: res.body }
    },
  })

  const status = await bridge.start()
  assert.equal(status.running, true)
  assert.ok(status.port)
  const baseUrl = `http://127.0.0.1:${status.port}`
  const headers = {
    Authorization: `Bearer ${token}`,
    'Content-Type': 'application/json',
  }

  try {
    const unauth = await fetch(`${baseUrl}/v1/concepts`)
    assert.equal(unauth.status, 401)

    const listRes = await fetch(`${baseUrl}/v1/concepts`, { headers })
    assert.equal(listRes.status, 200)
    const listJson = (await listRes.json()) as any
    assert.equal(listJson.count, 1)

    const createRes = await fetch(`${baseUrl}/v1/concepts`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ title: '拉普拉斯变换', description: '复频域工具' }),
    })
    assert.equal(createRes.status, 201)

    const sheetRes = await fetch(
      `${baseUrl}/v1/concepts/${encodeURIComponent('拉普拉斯变换')}/sheets`,
      {
        method: 'POST',
        headers,
        body: JSON.stringify({ title: 'AI 总结', body: '- S 平面收敛域分析。', mode: 'replace' }),
      },
    )
    assert.equal(sheetRes.status, 201)

    const detailRes = await fetch(`${baseUrl}/v1/concepts/${encodeURIComponent('拉普拉斯变换')}`, {
      headers,
    })
    assert.equal(detailRes.status, 200)
    const detailJson = (await detailRes.json()) as any
    assert.equal(detailJson.concept.sheets.length, 1)
    assert.equal(detailJson.concept.sheets[0].title, 'AI 总结')

    const searchRes = await fetch(`${baseUrl}/v1/search?q=${encodeURIComponent('卷积')}`, {
      headers,
    })
    assert.equal(searchRes.status, 200)
    const searchJson = (await searchRes.json()) as any
    assert.ok(searchJson.concepts.length >= 2)
  } finally {
    await bridge.stop()
  }
})
