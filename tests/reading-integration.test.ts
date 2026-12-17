import test, { type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import {
  __getState, __resetCompanion, startCompanion, applyKaguyaPomodoro, endPomodoro,
  pausePomodoro, reflectPomodoro, resumePomodoro, startLocalBreak, startLocalPomodoro,
} from '../src/services/companion'
import {
  addDocument, addSegmentWithFormula, appendStreamClip, emptyWorkspace, getDocument,
  markFormulaOcrResult, parseWorkspace, promoteFormulaAttachment, revertFormulaAttachment, serializeWorkspace,
} from '../src/core'

function clock(t: TestContext) {
  const original = Object.getOwnPropertyDescriptor(globalThis, 'sessionStorage')
  const store = new Map<string, string>()
  Object.defineProperty(globalThis, 'sessionStorage', { configurable: true, value: {
    getItem: (key: string) => store.get(key) ?? null,
    setItem: (key: string, value: string) => store.set(key, value),
    removeItem: (key: string) => store.delete(key),
  } })
  let now = 1000000
  t.mock.method(Date, 'now', () => now)
  t.after(() => {
    __resetCompanion()
    if (original) Object.defineProperty(globalThis, 'sessionStorage', original)
    else Reflect.deleteProperty(globalThis, 'sessionStorage')
  })
  const messages: string[] = []
  const reload = (seconds = 0) => {
    __resetCompanion()
    now += seconds * 1000
    startCompanion((text) => messages.push(text))
    return __getState().pomodoro
  }
  return Object.assign(reload, { messages })
}

test('番茄钟跨阅读、刷新使用截止时间，暂停冻结，停止清除', (t) => {
  const reload = clock(t)
  startLocalPomodoro(1, '验证引理')
  assert.equal(reload(9).remainingSec, 51)
  pausePomodoro()
  const paused = reload(300)
  assert.equal(paused.goal, '验证引理')
  assert.equal(paused.paused, true)
  assert.equal(paused.remainingSec, 51)
  resumePomodoro()
  assert.equal(reload(15).remainingSec, 36)
  endPomodoro()
  assert.equal(reload().phase, 'idle')
})

test('专注过期只结算一次，休息结束直接准备下一轮', (t) => {
  const reload = clock(t)
  startLocalPomodoro(1)
  assert.equal(reload(60).awaitingOutcome, true)
  assert.equal(reload().awaitingOutcome, true)
  assert.equal(reload.messages.length, 1)
  reflectPomodoro('almost')
  assert.equal(reload(18).awaitingOutcome, false)
  assert.equal(reload().outcome, 'almost')
  startLocalBreak(5)
  assert.equal(reload(5).remainingSec, 295)
  const finished = reload(300)
  assert.equal(finished.phase, 'select')
  assert.equal(finished.awaitingOutcome, false)
  assert.equal(reload.messages.length, 2)
})

test('Kaguya 接管后清除旧本地时钟，镜像归零不擅自发起结算', (t) => {
  const reload = clock(t)
  startLocalPomodoro(25)
  applyKaguyaPomodoro({ phase: 'study', remainingSec: 0 })
  assert.equal(__getState().pomodoro.origin, 'kaguya')
  assert.equal(__getState().pomodoro.awaitingOutcome, false)
  assert.equal(reload().phase, 'idle')
})

for (const stream of [false, true]) {
  test('三栏' + (stream ? '连续' : '普通') + '公式使用队列附件 ID，重试转正后能恢复原图和来源', () => {
    const initial = addDocument(emptyWorkspace(), '临时文档')
    const doc = initial.documents[0].id
    const rect: [number, number, number, number] = [0.1, 0.2, 0.6, 0.1]
    const source = { pdfHash: 'test', pdfPath: 'assets/test.pdf', page: 8, rect }
    const cropAsset = 'assets/example.png'
    const body = '![](' + cropAsset + ')'
    const id = 'fa-test'
    const draft = { kind: 'image' as const, title: '公式 · P8', body, source: { type: 'pdf' as const, path: source.pdfPath, rect, page: 8 } }
    let w = stream
      ? appendStreamClip(initial, doc, draft, { formulaAttachment: { source, cropAsset, attachmentId: id } })
      : addSegmentWithFormula(initial, doc, draft, { formulaAttachment: { source, cropAsset, attachmentId: id } })
    const card = getDocument(w, doc).items[0].segmentId
    assert.equal(w.formulaAttachments?.[id].cardId, card)
    w = markFormulaOcrResult(w, id, { ok: false })
    assert.equal(w.segments[card].body, body)
    w = markFormulaOcrResult(w, id, { ok: true, latex: 'a^2' })
    w = parseWorkspace(serializeWorkspace(promoteFormulaAttachment(w, id)))
    assert.equal(w.segments[card].body, '$$a^2$$')
    assert.deepEqual(w.formulaAttachments?.[id].source, source)
    assert.equal(revertFormulaAttachment(w, id).segments[card].body, body)
  })
}
