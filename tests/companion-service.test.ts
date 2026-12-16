import test from 'node:test'
import assert from 'node:assert/strict'
import {
  __getState,
  __resetCompanion,
  applyKaguyaPomodoro,
  fallbackPomodoroOnDisconnect,
  pausePomodoro,
  reflectPomodoro,
  resumePomodoro,
  startLocalBreak,
  startLocalPomodoro,
  endPomodoro,
  COMPANION_DEGRADED_NOTICE,
  COMPANION_PROTOCOL_VERSION,
  COMPANION_CAPABILITIES,
  truncateForSnippet,
  COMPANION_WEB_VAULT_ID,
} from '../src/services/companion'

test('协议契约常量：版本 1.0 与 7 项能力', () => {
  assert.equal(COMPANION_PROTOCOL_VERSION, '1.0')
  assert.deepEqual([...COMPANION_CAPABILITIES], [
    'pomodoro.v1',
    'schedule.v1',
    'flashcard.v1',
    'flashcard.quiz.v1',
    'context.v1',
    'kaguya.feed.v1',
    'app.wakeup.v1',
  ])
})

test('网页版降级文案与固定 vaultId', () => {
  assert.match(COMPANION_DEGRADED_NOTICE, /网页版/)
  assert.equal(COMPANION_WEB_VAULT_ID, 'vlt_web_preview')
})

test('本地番茄钟：预设分钟档启动、暂停、继续、结束均更新视图', () => {
  __resetCompanion()
  startLocalPomodoro(25, '推导熵增')
  const started = __getState().pomodoro
  assert.equal(started.phase, 'study')
  assert.equal(started.minutes, 25)
  assert.equal(started.remainingSec, 25 * 60)
  assert.equal(started.origin, 'local')
  pausePomodoro()
  assert.equal(__getState().pomodoro.paused, true)
  resumePomodoro()
  assert.equal(__getState().pomodoro.paused, false)
  endPomodoro()
  assert.equal(__getState().pomodoro.phase, 'idle')
})

test('1 分钟联调档与休息档（5/10/15）', () => {
  __resetCompanion()
  startLocalPomodoro(1)
  assert.equal(__getState().pomodoro.minutes, 1)
  startLocalBreak(10)
  assert.equal(__getState().pomodoro.phase, 'rest')
  assert.equal(__getState().pomodoro.minutes, 10)
})

test('Kaguya 权威状态镜像为「辉夜牵头」来源', () => {
  __resetCompanion()
  applyKaguyaPomodoro({ phase: 'study', minutes: 25, remainingSec: 1200.4, paused: false, round: 1, goal: '熵增' })
  const view = __getState().pomodoro
  assert.equal(view.origin, 'kaguya')
  assert.equal(view.remainingSec, 1200)
  assert.equal(view.phase, 'study')
})

test('断线回退：专注进行中掉线切本地计时并标记回退提示', () => {
  __resetCompanion()
  applyKaguyaPomodoro({ phase: 'study', minutes: 25, remainingSec: 600, paused: false, round: 1, goal: '' })
  fallbackPomodoroOnDisconnect()
  const view = __getState().pomodoro
  assert.equal(view.origin, 'local-fallback')
  assert.equal(view.fallbackNotice, true)
  assert.ok(view.remainingSec > 0)
})

test('断线回退：暂停中或空闲不触发回退', () => {
  __resetCompanion()
  applyKaguyaPomodoro({ phase: 'study', minutes: 25, remainingSec: 600, paused: true, round: 1, goal: '' })
  fallbackPomodoroOnDisconnect()
  assert.equal(__getState().pomodoro.origin, 'kaguya')
  __resetCompanion()
  fallbackPomodoroOnDisconnect()
  assert.equal(__getState().pomodoro.phase, 'idle')
})

test('反思：完成 / 差不多记录结果', () => {
  __resetCompanion()
  applyKaguyaPomodoro({ phase: 'choice', minutes: 25, remainingSec: 0, paused: false, round: 1, goal: '' })
  reflectPomodoro('almost')
  assert.equal(__getState().pomodoro.outcome, 'almost')
})

test('snippet 截断到 ≤500 字符', () => {
  const long = 'x'.repeat(600)
  assert.equal(Array.from(truncateForSnippet(long)).length, 500)
})
