import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import test from 'node:test'
const require = createRequire(import.meta.url)
const { resolveSenderView, createBinder } = require('../electron/ipc-guard.cjs')

type FakeWindow = { isDestroyed(): boolean; webContents: any }

function makeWindow(url: string, destroyed = false): { win: FakeWindow; wc: any; frame: any } {
  const frame = { url }
  const wc = { mainFrame: frame }
  const win: FakeWindow = { isDestroyed: () => destroyed, webContents: wc }
  return { win, wc, frame }
}

function eventFor(wc: any, frame: any) {
  return { sender: wc, senderFrame: frame }
}

function windowsFrom(entries: { app?: string; pdf?: string; capture?: string }): { windows: any; wc: any; frame: any; app: any } {
  const app = entries.app !== undefined ? makeWindow(entries.app) : null
  const pdf = entries.pdf !== undefined ? makeWindow(entries.pdf) : null
  const capture = entries.capture !== undefined ? makeWindow(entries.capture) : null
  const self = app ?? pdf ?? capture
  return {
    windows: { app: app?.win ?? null, pdf: pdf?.win ?? null, capture: capture?.win ?? null },
    wc: self?.wc,
    frame: self?.frame,
    app,
  }
}

test('resolves app view for the main window URL', () => {
  const { windows, wc, frame } = windowsFrom({ app: 'chenxi://app/index.html' })
  assert.equal(resolveSenderView(eventFor(wc, frame), windows), 'app')
})

test('resolves pdf and capture views from query', () => {
  const pdf = windowsFrom({ pdf: 'chenxi://app/index.html?view=pdf' })
  assert.equal(resolveSenderView(eventFor(pdf.wc, pdf.frame), pdf.windows), 'pdf')
  const capture = windowsFrom({ capture: 'chenxi://app/index.html?view=capture' })
  assert.equal(resolveSenderView(eventFor(capture.wc, capture.frame), capture.windows), 'capture')
})

test('rejects wrong protocols', () => {
  const https = windowsFrom({ app: 'https://app/index.html' })
  assert.equal(resolveSenderView(eventFor(https.wc, https.frame), https.windows), null)
  const file = windowsFrom({ app: 'file:///index.html' })
  assert.equal(resolveSenderView(eventFor(file.wc, file.frame), file.windows), null)
})

test('rejects wrong host and wrong path', () => {
  const host = windowsFrom({ app: 'chenxi://evil/index.html' })
  assert.equal(resolveSenderView(eventFor(host.wc, host.frame), host.windows), null)
  const p = windowsFrom({ app: 'chenxi://app/other.html' })
  assert.equal(resolveSenderView(eventFor(p.wc, p.frame), p.windows), null)
})

test('rejects unknown view', () => {
  const { windows, wc, frame } = windowsFrom({ app: 'chenxi://app/index.html?view=admin' })
  assert.equal(resolveSenderView(eventFor(wc, frame), windows), null)
})

test('rejects sub frame senders', () => {
  const { wc } = makeWindow('chenxi://app/index.html')
  const subFrame = { url: 'chenxi://app/index.html' }
  const windows = { app: { isDestroyed: () => false, webContents: wc }, pdf: null, capture: null }
  assert.equal(resolveSenderView(eventFor(wc, subFrame), windows), null)
})

test('rejects destroyed windows', () => {
  const { wc, frame } = makeWindow('chenxi://app/index.html', true)
  const windows = { app: { isDestroyed: () => true, webContents: wc }, pdf: null, capture: null }
  assert.equal(resolveSenderView(eventFor(wc, frame), windows), null)
})

test('rejects cross-window forgery using app URL on another window contents', () => {
  const pdf = makeWindow('chenxi://app/index.html')
  const appWin = makeWindow('chenxi://app/index.html').win
  const windows = { app: appWin, pdf: pdf.win, capture: null }
  assert.equal(resolveSenderView(eventFor(pdf.wc, pdf.frame), windows), null)
})

test('createBinder passes only business args through to handler', () => {
  const handlers = new Map<string, (event: unknown, ...args: unknown[]) => unknown>()
  const fakeIpc = { handle: (channel: string, fn: any) => handlers.set(channel, fn) }
  const { win, wc, frame } = makeWindow('chenxi://app/index.html')
  const bind = createBinder(fakeIpc, () => ({ app: win, pdf: null, capture: null }))
  let received: unknown[] | null = null
  bind('save', ['app'], (...args: unknown[]) => { received = args; return 'ok' })
  const files = { 'a.md': '# hi' }
  const result = handlers.get('folio:save')!(eventFor(wc, frame), files, 'rev-1')
  assert.equal(result, 'ok')
  assert.equal(received![0], files)
  assert.equal(received![1], 'rev-1')
  assert.equal(received!.length, 2)
})

test('createBinder rejects disallowed views', () => {
  const handlers = new Map<string, (event: unknown, ...args: unknown[]) => unknown>()
  const fakeIpc = { handle: (channel: string, fn: any) => handlers.set(channel, fn) }
  const { win, wc, frame } = makeWindow('chenxi://app/index.html?view=pdf')
  const bind = createBinder(fakeIpc, () => ({ app: win, pdf: null, capture: null }))
  bind('save', ['app'], () => 'should-not-run')
  assert.throws(
    () => handlers.get('folio:save')!(eventFor(wc, frame), {}, 'rev'),
    /无效的桌面请求来源/,
  )
})

test('createBinder allows copy-text from app and pdf with exact text args', () => {
  const handlers = new Map<string, (event: unknown, ...args: unknown[]) => unknown>()
  const fakeIpc = { handle: (channel: string, fn: any) => handlers.set(channel, fn) }
  const app = makeWindow('chenxi://app/index.html')
  const pdf = makeWindow('chenxi://app/index.html?view=pdf')
  const bind = createBinder(fakeIpc, () => ({ app: app.win, pdf: pdf.win, capture: null }))
  const received: string[] = []
  bind('copy-text', ['app', 'pdf'], (text: string) => {
    received.push(text)
    return true
  })

  assert.equal(handlers.get('folio:copy-text')!(eventFor(app.wc, app.frame), 'alpha'), true)
  assert.equal(handlers.get('folio:copy-text')!(eventFor(pdf.wc, pdf.frame), 'beta'), true)
  assert.deepEqual(received, ['alpha', 'beta'])
})

test('createBinder rejects copy-text from capture view', () => {
  const handlers = new Map<string, (event: unknown, ...args: unknown[]) => unknown>()
  const fakeIpc = { handle: (channel: string, fn: any) => handlers.set(channel, fn) }
  const app = makeWindow('chenxi://app/index.html')
  const pdf = makeWindow('chenxi://app/index.html?view=pdf')
  const capture = makeWindow('chenxi://app/index.html?view=capture')
  const bind = createBinder(fakeIpc, () => ({ app: app.win, pdf: pdf.win, capture: capture.win }))
  bind('copy-text', ['app', 'pdf'], () => true)

  assert.throws(
    () => handlers.get('folio:copy-text')!(eventFor(capture.wc, capture.frame), 'gamma'),
    /无效的桌面请求来源/,
  )
})

test('only the current main entry can reload after a workbench change', () => {
  const { isWorkspaceReload } = require('../electron/ipc-guard.cjs')
  const main = 'chenxi://app/index.html'
  const advanced = main + '#view=advanced&panel=float'
  assert.equal(isWorkspaceReload(main, main), true)
  assert.equal(isWorkspaceReload(advanced, advanced), true)
  assert.equal(isWorkspaceReload(main, advanced), false)
  for (const url of ['https://example.org', main + '?view=pdf', main + '?view=capture', main + '.other', 'chenxi://other/index.html']) {
    assert.equal(isWorkspaceReload(main, url), false)
    assert.equal(isWorkspaceReload(url, url), false)
  }
})
