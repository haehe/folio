import test from 'node:test'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { existsSync, readFileSync } from 'node:fs'

const require = createRequire(import.meta.url)
const { createAiChatBridge, MAX_BODY_BYTES, buildQueueItem, buildClipItem } = require('../electron/ai-chat-bridge.cjs') as {
  createAiChatBridge: (options: {
    preferredPort?: number
    token?: string
    version?: string
    channel?: string
    extensionDir?: string
    onClip?: (clip: Record<string, unknown>) => void | Promise<void>
    onStateCommand?: (command: Record<string, unknown>) => void | Promise<void>
  }) => {
    start: () => Promise<{ running: boolean; host: string; port: number; token: string; extensionDir: string; pendingCount: number }>
    stop: () => Promise<void>
    getStatus: () => { running: boolean; host: string; port: number | null; token: string; extensionDir: string; pendingCount: number }
    getState: () => { documents: Array<{ id: string; title: string }>; activeDocumentId: string; streamEnabled: boolean }
    setToken: (token: string) => void
    setContext: (context: { docTitle?: string; page?: number; pdfPath?: string }) => void
    setWorkspaceState: (state: { documents?: Array<{ id: string; title: string }>; activeDocumentId?: string; streamEnabled?: boolean }) => { documents: Array<{ id: string; title: string }>; activeDocumentId: string; streamEnabled: boolean }
    enqueueAsk: (payload: { prompt?: string; text?: string; imageBytes?: Uint8Array; docTitle?: string; page?: number }) => { id: string; kind: 'text' | 'image'; imageDataUrl: string } | null
  }
  MAX_BODY_BYTES: number
  buildQueueItem: (payload: { prompt?: string; text?: string; imageBytes?: Uint8Array | ArrayBuffer | number[]; imageDataUrl?: string; docTitle?: string; page?: number }) => { id: string; kind: 'text' | 'image'; imageDataUrl: string } | null
  buildClipItem: (payload: Record<string, unknown>) => Record<string, unknown>
}

async function request(
  port: number,
  path: string,
  init: RequestInit = {},
  token = 'folio_ext_test_token',
): Promise<{ status: number; body: any }> {
  const headers = new Headers(init.headers || {})
  if (path !== '/v1/health' && !headers.has('X-Folio-Token')) headers.set('X-Folio-Token', token)
  const response = await fetch(`http://127.0.0.1:${port}${path}`, { ...init, headers })
  return {
    status: response.status,
    body: await response.json(),
  }
}

test('ai chat bridge health never exposes token and auth protects other endpoints', async () => {
  const bridge = createAiChatBridge({ token: 'folio_ext_test_token', version: '0.6.0', channel: 'local-test', preferredPort: 0 })
  const status = await bridge.start()
  try {
    const health = await request(status.port, '/v1/health', {}, '')
    assert.equal(health.status, 200)
    assert.equal(health.body.ok, true)
    assert.equal('token' in health.body, false)

    const unauthorized = await fetch(`http://127.0.0.1:${status.port}/v1/context`)
    assert.equal(unauthorized.status, 401)

    const wrongToken = await request(status.port, '/v1/context', { headers: { 'X-Folio-Token': 'wrong' } }, 'wrong')
    assert.equal(wrongToken.status, 401)
  } finally {
    await bridge.stop()
  }
})

test('ai chat bridge serves context and queue items with ack support', async () => {
  const bridge = createAiChatBridge({ token: 'folio_ext_test_token', preferredPort: 0 })
  const status = await bridge.start()
  try {
    bridge.setContext({ docTitle: 'Attention Is All You Need', page: 7, pdfPath: 'assets/paper.pdf' })
    const context = await request(status.port, '/v1/context')
    assert.deepEqual(context.body, {
      docTitle: 'Attention Is All You Need',
      page: 7,
      pdfPath: 'assets/paper.pdf',
      hasActivePdf: true,
    })

    const textItem = bridge.enqueueAsk({ prompt: 'Explain this', text: 'Scaled dot-product attention', docTitle: 'Paper', page: 7 })
    assert.ok(textItem)
    const imageItem = bridge.enqueueAsk({ prompt: 'Explain the formula', imageBytes: Uint8Array.from([137, 80, 78, 71]), docTitle: 'Paper', page: 8 })
    assert.ok(imageItem)

    const next = await request(status.port, '/v1/queue/next')
    assert.equal(next.body.item.kind, 'image')
    assert.match(next.body.item.imageDataUrl, /^data:image\/png;base64,/) 

    const noneAfterLatest = await request(status.port, `/v1/queue/next?after=${encodeURIComponent(next.body.item.id)}`)
    assert.equal(noneAfterLatest.body.item, null)

    const ack = await request(status.port, '/v1/queue/ack', {
      method: 'POST',
      body: JSON.stringify({ id: next.body.item.id }),
    })
    assert.deepEqual(ack.body, { ok: true })

    const nextAfterAck = await request(status.port, '/v1/queue/next')
    assert.equal(nextAfterAck.body.item.id, textItem?.id)
  } finally {
    await bridge.stop()
  }
})

test('buildQueueItem accepts typed bytes and base64 data URLs while rejecting invalid image-only payloads', () => {
  const fromBytes = buildQueueItem({
    prompt: 'Explain this image',
    imageBytes: Uint8Array.from([137, 80, 78, 71]),
  })
  assert.ok(fromBytes)
  assert.equal(fromBytes?.kind, 'image')
  assert.match(fromBytes?.imageDataUrl || '', /^data:image\/png;base64,/)

  const fromArrayBuffer = buildQueueItem({
    prompt: 'Explain this image',
    imageBytes: Uint8Array.from([137, 80, 78, 71]).buffer,
  })
  assert.ok(fromArrayBuffer)
  assert.equal(fromArrayBuffer?.kind, 'image')

  const fromDataUrl = buildQueueItem({
    imageDataUrl: 'data:image/png;base64,iVBORw0KGgo=',
    prompt: 'Explain this image',
  })
  assert.ok(fromDataUrl)
  assert.equal(fromDataUrl?.imageDataUrl, 'data:image/png;base64,iVBORw0KGgo=')

  assert.equal(buildQueueItem({ imageDataUrl: 'data:text/plain;base64,SGVsbG8=' }), null)
  assert.equal(buildQueueItem({ imageBytes: [999] }), null)
})

test('ai chat bridge clip endpoint sanitizes payload and enforces limits', async () => {
  const clips: Array<Record<string, unknown>> = []
  const bridge = createAiChatBridge({ token: 'folio_ext_test_token', preferredPort: 0, onClip: (clip) => clips.push(clip) })
  const status = await bridge.start()
  try {
    bridge.setWorkspaceState({ streamEnabled: false })
    const created = await request(status.port, '/v1/clips', {
      method: 'POST',
      body: JSON.stringify({
        kind: 'image',
        cropMode: 'formula',
        imageDataUrl: 'data:image/png;base64,iVBORw0KGgo=',
        roughBox: [12.2, 18, 240, 96],
        page: 4,
        markdown: 'hello\u0000\r\nworld',
        text: '',
        title: 'Answer',
        sourceUrl: 'https://chatgpt.com/c/1',
        provider: 'chatgpt',
        mode: 'stream',
      }),
    })
    assert.equal(created.status, 200)
    assert.equal(created.body.delivery, 'clipboard')
    assert.equal(clips.length, 1)
    assert.equal(clips[0].kind, 'image')
    assert.equal(clips[0].cropMode, 'formula')
    assert.deepEqual(clips[0].roughBox, [12.2, 18, 240, 96])
    assert.equal(clips[0].page, 4)
    assert.equal(clips[0].markdown, 'hello\nworld')
    assert.equal(clips[0].mode, 'stream')

    bridge.setWorkspaceState({ streamEnabled: true })
    const streamed = await request(status.port, '/v1/clips', {
      method: 'POST',
      body: JSON.stringify({
        kind: 'text',
        text: 'plain text',
      }),
    })
    assert.equal(streamed.status, 200)
    assert.equal(streamed.body.delivery, 'stream')

    const invalidImage = await request(status.port, '/v1/clips', {
      method: 'POST',
      body: JSON.stringify({ kind: 'image', imageDataUrl: 'data:text/plain;base64,SGVsbG8=' }),
    })
    assert.equal(invalidImage.status, 400)

    const tooLarge = await request(status.port, '/v1/clips', {
      method: 'POST',
      body: JSON.stringify({ markdown: 'x'.repeat(MAX_BODY_BYTES + 16) }),
    })
    assert.equal(tooLarge.status, 413)
  } finally {
    await bridge.stop()
  }
})

test('ai chat bridge state endpoint mirrors renderer workspace state and forwards commands', async () => {
  const commands: Array<Record<string, unknown>> = []
  const bridge = createAiChatBridge({
    token: 'folio_ext_test_token',
    preferredPort: 0,
    onStateCommand: (command) => commands.push(command),
  })
  const status = await bridge.start()
  try {
    bridge.setWorkspaceState({
      documents: [
        { id: 'doc-1', title: '第一页' },
        { id: 'doc-2', title: '第二页' },
      ],
      activeDocumentId: 'doc-2',
      streamEnabled: true,
    })
    const state = await request(status.port, '/v1/state')
    assert.deepEqual(state.body, {
      documents: [
        { id: 'doc-1', title: '第一页' },
        { id: 'doc-2', title: '第二页' },
      ],
      activeDocumentId: 'doc-2',
      streamEnabled: true,
    })

    const updated = await request(status.port, '/v1/state', {
      method: 'POST',
      body: JSON.stringify({ activeDocumentId: 'doc-1', streamEnabled: false }),
    })
    assert.equal(updated.status, 200)
    assert.deepEqual(commands, [{ activeDocumentId: 'doc-1', streamEnabled: false }])
    assert.equal(bridge.getState().activeDocumentId, 'doc-1')
    assert.equal(bridge.getState().streamEnabled, false)
  } finally {
    await bridge.stop()
  }
})

test('buildClipItem validates image data URL and numeric roughBox', () => {
  const clip = buildClipItem({
    kind: 'image',
    cropMode: 'chart',
    imageDataUrl: 'data:image/png;base64,iVBORw0KGgo=',
    roughBox: [1, 2, 3, 4],
  })
  assert.equal(clip.kind, 'image')
  assert.equal(clip.cropMode, 'chart')
  assert.deepEqual(clip.roughBox, [1, 2, 3, 4])
  assert.equal(buildClipItem({ kind: 'image', imageDataUrl: 'data:image/png;base64,iVBORw0KGgo=', roughBox: ['x'] }).error, 'Image clip roughBox must be a numeric 4-tuple')
})

test('chrome companion manifest references existing vanilla assets', () => {
  const root = new URL('../extensions/folio-chrome-companion/', import.meta.url)
  const manifestPath = new URL('manifest.json', root)
  const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'))
  assert.equal(manifest.manifest_version, 3)
  assert.equal(manifest.side_panel.default_path, 'sidepanel.html')
  assert.equal(manifest.permissions.includes('sidePanel'), true)
  assert.equal(manifest.permissions.includes('scripting'), true)
  assert.equal(manifest.commands['capture-formula'].suggested_key.default, 'Alt+Shift+F')
  assert.equal(manifest.commands['capture-chart'].suggested_key.default, 'Alt+Shift+G')
  for (const relative of ['background.js', 'content.js', 'content.css', 'popup.html', 'popup.js', 'sidepanel.html', 'sidepanel.js', 'capture.html', 'capture.js', 'capture-utils.js', 'capture-overlay.js']) {
    assert.equal(existsSync(new URL(relative, root)), true, `${relative} should exist`)
  }
})
