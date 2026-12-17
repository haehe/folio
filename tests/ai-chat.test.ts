import test from 'node:test'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { mkdtempSync, readdirSync, readFileSync, rmSync, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import vm from 'node:vm'
import { isOpenableSourceUrl } from '../src/services/aiChat'

const require = createRequire(import.meta.url)
const { createBridgeConfigStore, resolveSafeVaultAssetPath } = require('../electron/ai-chat-bridge.cjs') as {
  createBridgeConfigStore: (filePath: string) => {
    getBridgeConfig: () => Promise<{ port: number; token: string }>
    regenerateBridgeToken: () => Promise<{ port: number; token: string }>
  }
  resolveSafeVaultAssetPath: (vaultRoot: string, relativePath: string) => string | null
}
const { ensureContextMenu, parseBridgeConfigInput, startCapture } = require('../extensions/folio-chrome-companion/background.js') as {
  ensureContextMenu: () => Promise<void>
  parseBridgeConfigInput: (value: string) => { port: number; token: string }
  startCapture: (mode: 'formula' | 'chart', tabId?: number) => Promise<Record<string, unknown>>
}
const { parsePageFromUrl, computeCropSpec, clampOrbPosition, normalizeOrbState } = require('../extensions/folio-chrome-companion/capture-utils.js') as {
  parsePageFromUrl: (value: string) => number | null
  computeCropSpec: (input: {
    displayWidth: number
    displayHeight: number
    imageWidth: number
    imageHeight: number
    box: { left: number; top: number; width: number; height: number }
    mode: 'formula' | 'chart'
  }) => { crop: [number, number, number, number]; roughBox: [number, number, number, number] | null }
  clampOrbPosition: (input: {
    x: number
    y: number
    viewportWidth: number
    viewportHeight: number
    size: number
    margin: number
  }) => { x: number; y: number }
  normalizeOrbState: (input: {
    x: number
    y: number
    viewportWidth: number
    viewportHeight: number
    size: number
    margin: number
  }) => { side: 'left' | 'right'; topRatio: number; x: number; y: number }
}
const { dataUrlToPngFile, createFloatingOrbController } = require('../extensions/folio-chrome-companion/content.js') as {
  dataUrlToPngFile: (value: string) => { blob: Blob; file: File } | null
  createFloatingOrbController: (input: Record<string, unknown>) => { init: () => Promise<Record<string, unknown>>; getHost: () => any }
}

class FakeElement {
  tagName: string
  children: FakeElement[] = []
  parentElement: FakeElement | null = null
  style: Record<string, string> = {}
  className = ''
  id = ''
  type = ''
  value = ''
  checked = false
  selected = false
  disabled = false
  textContent = ''
  offsetWidth = 280
  offsetHeight = 240
  shadowRoot: FakeElement | null = null
  listeners = new Map<string, Array<(event: any) => unknown>>()

  constructor(tagName: string) {
    this.tagName = tagName.toUpperCase()
  }

  append(...nodes: FakeElement[]) {
    for (const node of nodes) this.appendChild(node)
  }

  appendChild(node: FakeElement) {
    node.parentElement = this
    this.children.push(node)
    return node
  }

  addEventListener(type: string, handler: (event: any) => unknown) {
    const bucket = this.listeners.get(type) || []
    bucket.push(handler)
    this.listeners.set(type, bucket)
  }

  removeEventListener(type: string, handler: (event: any) => unknown) {
    const bucket = this.listeners.get(type) || []
    this.listeners.set(
      type,
      bucket.filter((item) => item !== handler),
    )
  }

  async dispatch(type: string, eventInit: Record<string, unknown> = {}) {
    let stopped = false
    const event = {
      type,
      stopped: false,
      stopPropagation() {
        stopped = true
        event.stopped = true
      },
      preventDefault() {
        event.defaultPrevented = true
      },
      defaultPrevented: false,
      ...eventInit,
    }
    const bucket = this.listeners.get(type) || []
    for (const handler of bucket) {
      await handler(event)
    }
    return { stopped, event }
  }

  attachShadow() {
    this.shadowRoot = new FakeElement('#shadow-root')
    return this.shadowRoot
  }

  querySelector(selector: string): FakeElement | null {
    const match = (node: FakeElement) => {
      if (selector.startsWith('#')) return node.id === selector.slice(1)
      if (selector.startsWith('.')) return node.className.split(/\s+/).includes(selector.slice(1))
      return node.tagName.toLowerCase() === selector.toLowerCase()
    }
    for (const child of this.children) {
      if (match(child)) return child
      const nested = child.querySelector(selector)
      if (nested) return nested
    }
    return null
  }

  contains(node: FakeElement | null) {
    if (!node) return false
    if (node === this) return true
    return this.children.some((child) => child.contains(node))
  }

  set innerHTML(_value: string) {
    this.children = []
  }

  get innerHTML() {
    return ''
  }
}

class FakeDocument {
  documentElement = new FakeElement('html')
  body = new FakeElement('body')
  listeners = new Map<string, Array<(event: any) => void>>()

  constructor() {
    this.documentElement.appendChild(this.body)
  }

  createElement(tagName: string) {
    return new FakeElement(tagName)
  }

  addEventListener(type: string, handler: (event: any) => void) {
    const bucket = this.listeners.get(type) || []
    bucket.push(handler)
    this.listeners.set(type, bucket)
  }

  querySelector(selector: string) {
    return this.documentElement.querySelector(selector)
  }
}

function createFakeWindow() {
  const listeners = new Map<string, Array<(event: any) => void>>()
  return {
    innerWidth: 1280,
    innerHeight: 720,
    addEventListener(type: string, handler: (event: any) => void) {
      const bucket = listeners.get(type) || []
      bucket.push(handler)
      listeners.set(type, bucket)
    },
    removeEventListener(type: string, handler: (event: any) => void) {
      const bucket = listeners.get(type) || []
      listeners.set(
        type,
        bucket.filter((item) => item !== handler),
      )
    },
    setTimeout,
    clearTimeout,
  }
}

function createChromeRuntimeHarness() {
  let currentError: { message: string } | null = null
  let lastErrorRead = false
  let uncheckedLastErrorCount = 0
  const runtime = {}
  Object.defineProperty(runtime, 'lastError', {
    configurable: true,
    get() {
      lastErrorRead = true
      return currentError ?? undefined
    },
  })
  const withLastError = (message: string | null, callback: () => void) => {
    currentError = message ? { message } : null
    lastErrorRead = false
    callback()
    if (!lastErrorRead) uncheckedLastErrorCount += 1
    currentError = null
  }
  return {
    runtime,
    withLastError,
    getUncheckedLastErrorCount: () => uncheckedLastErrorCount,
  }
}

test('createBridgeConfigStore persists initial token and regenerates cleanly', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'folio-bridge-cfg-'))
  try {
    const store = createBridgeConfigStore({ userDataDir: dir })
    const first = await store.getBridgeConfig()
    assert.equal(first.port, 17369)
    assert.match(first.token, /^folio_ext_[0-9a-f]{24}$/)

    const reloaded = await createBridgeConfigStore({ userDataDir: dir }).getBridgeConfig()
    assert.equal(reloaded.token, first.token)

    const regenerated = await store.regenerateBridgeToken()
    assert.equal(regenerated.port, 17369)
    assert.match(regenerated.token, /^folio_ext_[0-9a-f]{24}$/)
    assert.notEqual(regenerated.token, first.token)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('capture-utils.js can be injected repeatedly into the same page global context without SyntaxError', () => {
  const source = readFileSync(new URL('../extensions/folio-chrome-companion/capture-utils.js', import.meta.url), 'utf8')
  const context = vm.createContext({ URL, URLSearchParams, globalThis: {} as any })
  context.globalThis = context
  vm.runInContext(source, context)
  vm.runInContext(source, context)
  assert.equal(typeof context.FolioCaptureUtils.parsePageFromUrl, 'function')
  assert.equal(context.FolioCaptureUtils.parsePageFromUrl('https://example.com/a.pdf#page=4'), 4)
})

test('parseBridgeConfigInput extracts port and raw token from pasted companion config text', () => {
  assert.deepEqual(parseBridgeConfigInput('127.0.0.1:17369 folio_ext_demoToken'), {
    port: 17369,
    token: 'folio_ext_demoToken',
  })
  assert.deepEqual(parseBridgeConfigInput('127.0.0.1:18456\nfolio_ext_demoToken'), {
    port: 18456,
    token: 'folio_ext_demoToken',
  })
})

test('ensureContextMenu coalesces concurrent calls and always consumes runtime.lastError', async () => {
  const originalChrome = (globalThis as any).chrome
  const runtimeHarness = createChromeRuntimeHarness()
  const menus = new Set<string>()
  const calls: string[] = []
  ;(globalThis as any).chrome = {
    runtime: runtimeHarness.runtime,
    contextMenus: {
      update: (_id: string, _props: { title: string; contexts: string[] }, callback: () => void) => {
        calls.push('update')
        runtimeHarness.withLastError(menus.has('folio-save-selection') ? null : 'Cannot find menu item', callback)
      },
      removeAll: (callback: () => void) => {
        calls.push('removeAll')
        menus.clear()
        runtimeHarness.withLastError(null, callback)
      },
      create: (props: { id: string }, callback: () => void) => {
        calls.push(`create:${props.id}`)
        const duplicate = menus.has(props.id)
        if (!duplicate) menus.add(props.id)
        runtimeHarness.withLastError(duplicate ? `Cannot create item with duplicate id ${props.id}` : null, callback)
      },
    },
  }

  try {
    await Promise.all([ensureContextMenu(), ensureContextMenu(), ensureContextMenu()])
    assert.deepEqual(calls, ['update', 'removeAll', 'create:folio-save-selection'])
    assert.deepEqual([...menus], ['folio-save-selection'])
    assert.equal(runtimeHarness.getUncheckedLastErrorCount(), 0)

    calls.length = 0
    await Promise.all([ensureContextMenu(), ensureContextMenu()])
    assert.deepEqual(calls, ['update'])
    assert.equal(runtimeHarness.getUncheckedLastErrorCount(), 0)
  } finally {
    ;(globalThis as any).chrome = originalChrome
  }
})

test('parsePageFromUrl reads page hints from hash or query', () => {
  assert.equal(parsePageFromUrl('https://example.com/paper.pdf#page=12'), 12)
  assert.equal(parsePageFromUrl('https://example.com/viewer?file=a.pdf&page=7'), 7)
  assert.equal(parsePageFromUrl('https://example.com/#foo=1&page=9'), 9)
  assert.equal(parsePageFromUrl('not a url'), null)
})

test('web source whitelist only allows http, https, and file URLs', () => {
  assert.equal(isOpenableSourceUrl('https://example.com/paper'), true)
  assert.equal(isOpenableSourceUrl('http://example.com/paper'), true)
  assert.equal(isOpenableSourceUrl('file:///C:/papers/demo.pdf'), true)
  assert.equal(isOpenableSourceUrl('javascript:alert(1)'), false)
  assert.equal(isOpenableSourceUrl('data:text/plain,hi'), false)
})

test('computeCropSpec scales selection to native pixels with formula padding and chart exact crop', () => {
  assert.deepEqual(
    computeCropSpec({
      displayWidth: 500,
      displayHeight: 400,
      imageWidth: 1000,
      imageHeight: 800,
      box: { left: 50, top: 40, width: 100, height: 60 },
      mode: 'formula',
    }),
    {
      crop: [80, 60, 240, 160],
      roughBox: [20, 20, 200, 120],
    },
  )
  assert.deepEqual(
    computeCropSpec({
      displayWidth: 500,
      displayHeight: 400,
      imageWidth: 1000,
      imageHeight: 800,
      box: { left: 50, top: 40, width: 100, height: 60 },
      mode: 'chart',
    }),
    {
      crop: [100, 80, 200, 120],
      roughBox: null,
    },
  )
})

test('clampOrbPosition and normalizeOrbState keep the floating orb inside the viewport and snap to edges', () => {
  assert.deepEqual(
    clampOrbPosition({ x: -12, y: 999, viewportWidth: 320, viewportHeight: 240, size: 42, margin: 18 }),
    { x: 18, y: 180 },
  )
  assert.deepEqual(
    normalizeOrbState({ x: 280, y: 120, viewportWidth: 320, viewportHeight: 240, size: 42, margin: 18 }),
    { side: 'right', topRatio: 0.6296296296296297, x: 260, y: 120 },
  )
  assert.deepEqual(
    normalizeOrbState({ x: 40, y: 60, viewportWidth: 320, viewportHeight: 240, size: 42, margin: 18 }),
    { side: 'left', topRatio: 0.25925925925925924, x: 18, y: 60 },
  )
})

test('dataUrlToPngFile decodes base64 image data without fetch(dataUrl) or clipboardData monkey-patching', () => {
  const image = dataUrlToPngFile('data:image/png;base64,iVBORw0KGgo=')
  assert.ok(image)
  assert.equal(image?.blob.type, 'image/png')
  assert.equal(image?.file.name, 'folio-crop.png')
  assert.equal(image?.blob.size, 8)

  const contentSource = readFileSync(new URL('../extensions/folio-chrome-companion/content.js', import.meta.url), 'utf8')
  assert.doesNotMatch(contentSource, /fetch\(dataUrl\)/)
  assert.doesNotMatch(contentSource, /Object\.defineProperty\(event, 'clipboardData'/)
})

test('floating orb buttons trigger capture, update bridge state, isolate host events, and hide immediately', async () => {
  const fakeDocument = new FakeDocument()
  const fakeWindow = createFakeWindow()
  const captureModes: string[] = []
  const bridgeCalls: Array<{ path: string; body: unknown }> = []
  const persistedStates: Array<Record<string, unknown>> = []
  let failCapture = false

  const controller = createFloatingOrbController({
    document: fakeDocument,
    window: fakeWindow,
    bridge: async (path: string, opts?: { method?: string; body?: unknown }) => {
      bridgeCalls.push({ path, body: opts?.body ?? null })
      return { documents: [{ id: 'doc-1', title: 'Doc 1' }, { id: 'doc-2', title: 'Doc 2' }], activeDocumentId: 'doc-1', streamEnabled: false }
    },
    requestState: async () => ({ side: 'left', topRatio: 0.9565217391304348, hidden: false }),
    persistState: async (next: Record<string, unknown>) => {
      persistedStates.push(next)
      return { side: 'left', topRatio: 0.9565217391304348, ...next }
    },
    startCapture: async (mode: string) => {
      if (failCapture) throw new Error('Extension context invalidated.')
      captureModes.push(mode)
      return { ok: true }
    },
    onDockChange: () => undefined,
  })

  await controller.init()

  const host = controller.getHost()
  assert.ok(host?.shadowRoot)
  const orb = host.shadowRoot.querySelector('.folio-orb-button') as FakeElement
  const menu = host.shadowRoot.querySelector('.folio-orb-menu') as FakeElement
  const formulaBtn = host.shadowRoot.querySelector('.folio-orb-primary') as FakeElement
  const secondaryBtns = menu.children
    .flatMap((c) => (c.className.includes('folio-orb-actions') || c.className.includes('folio-orb-meta') ? c.children : [c]))
    .filter((n) => n.tagName === 'BUTTON' && n.className === 'folio-orb-secondary')
  const chartBtn = secondaryBtns[0]
  const hideBtn = secondaryBtns[1]
  const selectEl = host.shadowRoot.querySelector('.folio-orb-select') as FakeElement
  const toggleEl = host.shadowRoot.querySelector('input') as FakeElement
  const statusEl = host.shadowRoot.querySelector('.folio-orb-status') as FakeElement

  const ptr = await menu.dispatch('pointerdown')
  assert.equal(ptr.stopped, true)

  // Open orb menu via tap (pointerdown + pointerup without drag)
  await orb.dispatch('pointerdown', { pointerId: 1, clientX: 20, clientY: 20 })
  for (const fn of fakeWindow.addEventListener ? [] : []) void fn
  await formulaBtn.dispatch('click')
  await chartBtn.dispatch('click')
  assert.deepEqual(captureModes, ['formula', 'chart'])

  selectEl.value = 'doc-2'
  await selectEl.dispatch('change')
  toggleEl.checked = true
  await toggleEl.dispatch('change')
  assert.ok(bridgeCalls.some((c) => c.path === '/v1/state' && (c.body as any)?.activeDocumentId === 'doc-2'))
  assert.ok(bridgeCalls.some((c) => c.path === '/v1/state' && (c.body as any)?.streamEnabled === true))

  failCapture = true
  await formulaBtn.dispatch('click')
  assert.match(statusEl.textContent, /扩展已更新，请刷新当前页面/)

  await hideBtn.dispatch('click')
  assert.equal(host.style.display, 'none')
  assert.deepEqual(persistedStates.at(-1), { hidden: true })
})

test('background hides the floating orb before captureVisibleTab and restores it afterwards', async () => {
  const calls: Array<string> = []
  const originalChrome = (globalThis as any).chrome
  ;(globalThis as any).chrome = {
    tabs: {
      get: async () => ({ id: 7, windowId: 3, index: 0, url: 'https://chatgpt.com/', title: 'ChatGPT' }),
      sendMessage: async (_tabId: number, message: { type: string; hidden?: boolean }) => {
        if (message.type === 'folio:set-orb-capture-hidden') calls.push(`hidden:${message.hidden ? 'on' : 'off'}`)
        if (message.type === 'folio:start-overlay-capture') calls.push('overlay')
      },
      captureVisibleTab: async () => {
        calls.push('capture')
        return 'data:image/png;base64,iVBORw0KGgo='
      },
    },
    scripting: {
      executeScript: async () => {
        calls.push('script')
      },
    },
  }

  try {
    await startCapture('formula', 7)
  } finally {
    ;(globalThis as any).chrome = originalChrome
  }

  assert.deepEqual(calls.slice(0, 3), ['hidden:on', 'capture', 'hidden:off'])
})

test('App UI removes internal capture, internal AI companion, bulk formula promote, and top auto-layout while keeping tablist semantics', () => {
  const appSource = readFileSync(new URL('../src/App.tsx', import.meta.url), 'utf8')
  const settingsSource = readFileSync(new URL('../src/ui/SettingsModal.tsx', import.meta.url), 'utf8')
  const popoutSource = readFileSync(new URL('../src/pdf/PdfPopoutApp.tsx', import.meta.url), 'utf8')

  assert.doesNotMatch(appSource, /批量转正公式|自动排布|屏幕截取|AI 伴读|Gemini · 贴边|贴边伴读/)
  assert.doesNotMatch(settingsSource, /AI 伴读默认站点|屏幕截取快捷键|SCREEN_CAPTURE_SHORTCUT/)
  assert.doesNotMatch(popoutSource, /AI 伴读|ScreenCapture/)
  assert.match(appSource, /className="mode-switch"\s+role="tablist"/)
  assert.match(appSource, /role="tab"/)
})

test('saveAiBridgeClip routes non-stream Chrome clips through clipboard helpers instead of creating new cards', () => {
  const source = readFileSync(new URL('../src/App.tsx', import.meta.url), 'utf8')
  const start = source.indexOf('async function saveAiBridgeClip(clip: AiBridgeClipPayload) {')
  const end = source.indexOf('\n  function sendCurrentSnippet()', start)
  assert.notEqual(start, -1)
  assert.notEqual(end, -1)
  const body = source.slice(start, end)
  assert.match(body, /await handleInstantPdfClip\(draft, meta\)/)
  assert.match(body, /await handleInstantPdfClip\(draft\)/)
  assert.match(body, /appendStreamClip\(w, doc\.id, draft\)/)
  assert.doesNotMatch(body, /addSegmentWithFormula\(/)
  assert.doesNotMatch(body, /addSegment\(/)
})

test('resolveSafeVaultAssetPath keeps relative paths inside vault and blocks traversal or absolute paths', () => {
  const root = join(tmpdir(), 'folio-vault-demo')
  assert.equal(resolveSafeVaultAssetPath(root, 'assets/paper.png'), join(root, 'assets', 'paper.png'))
  assert.equal(resolveSafeVaultAssetPath(root, '../secret.txt'), null)
  assert.equal(resolveSafeVaultAssetPath(root, 'assets/bad\0.png'), null)
  assert.equal(resolveSafeVaultAssetPath(root, 'C:\\Windows\\win.ini'), null)
  assert.equal(resolveSafeVaultAssetPath('', 'assets/paper.png'), null)
})

test('all relative Electron .cjs require targets exist on disk', () => {
  const electronDir = new URL('../electron/', import.meta.url)
  const files = readdirSync(electronDir).filter((name) => name.endsWith('.cjs'))
  assert.ok(files.length > 0)
  for (const file of files) {
    const source = readFileSync(new URL(file, electronDir), 'utf8')
    for (const match of source.matchAll(/require\(\s*['"](\.\/[^'"]+)['"]\s*\)/g)) {
      const target = match[1]
      const targetUrl = new URL(target, electronDir)
      assert.equal(existsSync(targetUrl), true, `${file} requires missing module ${target}`)
    }
  }
})
