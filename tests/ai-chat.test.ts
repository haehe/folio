import test from 'node:test'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { readFileSync } from 'node:fs'
import { formatAiPdfPrompt, isOpenableSourceUrl } from '../src/services/aiChat'

const require = createRequire(import.meta.url)
const { parseBridgeConfigInput } = require('../extensions/folio-chrome-companion/background.js') as {
  parseBridgeConfigInput: (value: string) => { port: number; token: string }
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
const { startCapture } = require('../extensions/folio-chrome-companion/background.js') as {
  startCapture: (mode: 'formula' | 'chart', tabId?: number) => Promise<Record<string, unknown>>
}
const { findChromiumExecutable, openChromeAppWindow } = require('../electron/ai-chat-chrome.cjs') as {
  findChromiumExecutable: (env?: Record<string, string | undefined>, existsSync?: (path: string) => boolean) => string | null
  openChromeAppWindow: (input: {
    url: string
    shell: { openExternal: (url: string) => Promise<void> }
    execPath?: string | null
    spawnImpl?: (command: string, args: string[], options: Record<string, unknown>) => { unref: () => void }
  }) => Promise<{ ok: boolean; mode: string; launched: boolean }>
}
const {
  sanitizeAiChatConfig,
  buildChromeUserAgent,
  isAllowedAuthPopupUrl,
  resolveSafeVaultAssetPath,
  normalizeScreenBounds,
  createAiChatManager,
} = require('../electron/ai-chat.cjs') as {
  sanitizeAiChatConfig: (value: unknown) => { providerId: string; promptTemplate: string; panelWidth: number; bridgePort: number; bridgeToken: string }
  buildChromeUserAgent: (chromeVersion: string) => string
  isAllowedAuthPopupUrl: (value: string) => boolean
  resolveSafeVaultAssetPath: (vaultRoot: string, relativePath: string) => string | null
  normalizeScreenBounds: (bounds: { x: number; y: number; width: number; height: number }) => { x: number; y: number; width: number; height: number }
  createAiChatManager: (options: Record<string, unknown>) => {
    open: (input: { target: 'app'; providerId?: string; bounds?: { x: number; y: number; width: number; height: number } }) => Promise<boolean>
    action: (input: { target: 'app'; action: string }) => Promise<boolean>
    close: (input: { target: 'app' }) => Promise<boolean>
    getConfig: () => Promise<{ bridgePort: number; bridgeToken: string }>
    getBridgeConfig: () => Promise<{ port: number; token: string }>
    regenerateBridgeToken: () => Promise<{ port: number; token: string }>
  }
}

function createManagerHarness() {
  const addedViews: unknown[] = []
  const removedViews: unknown[] = []
  const setBoundsCalls: Array<{ x: number; y: number; width: number; height: number }> = []
  const setVisibleCalls: boolean[] = []
  const loadURLCalls: string[] = []
  const chromeLaunches: string[] = []

  class MockWebContentsView {
    webContents = {
      loadURL: async (url: string) => {
        loadURLCalls.push(url)
      },
      setUserAgent: () => undefined,
      focus: () => undefined,
      setWindowOpenHandler: () => undefined,
      on: () => undefined,
      isDestroyed: () => false,
      close: () => undefined,
      getURL: () => 'https://chat.deepseek.com',
      reload: () => undefined,
      canGoBack: () => false,
      goBack: () => undefined,
    }

    setBounds(bounds: { x: number; y: number; width: number; height: number }) {
      setBoundsCalls.push(bounds)
    }

    setVisible(visible: boolean) {
      setVisibleCalls.push(visible)
    }
  }

  class MockBrowserWindow {
    webContents = { setUserAgent: () => undefined }
    once() { return this }
    on() { return this }
    show() { return this }
    close() { return this }
    isDestroyed() { return false }
    loadURL() { return Promise.resolve() }
  }

  const hostWindow = {
    isDestroyed: () => false,
    contentView: {
      addChildView: (view: unknown) => addedViews.push(view),
      removeChildView: (view: unknown) => removedViews.push(view),
    },
  }

  const writes: unknown[] = []
  const manager = createAiChatManager({
    BrowserWindow: MockBrowserWindow,
    WebContentsView: MockWebContentsView,
    shell: { openExternal: async () => undefined },
    openChromeApp: async ({ url }: { url: string }) => {
      chromeLaunches.push(url)
      return { ok: true, mode: 'chrome-app', launched: true }
    },
    getHostWindow: () => hostWindow,
    readConfig: async () => ({ providerId: 'gemini', panelWidth: 440, bridgePort: 9, bridgeToken: '' }),
    writeConfig: async (next: unknown) => {
      writes.push(next)
    },
  })

  return { manager, addedViews, removedViews, setBoundsCalls, setVisibleCalls, loadURLCalls, chromeLaunches, writes }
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
  disabled = false
  textContent = ''
  shadowRoot: FakeElement | null = null
  listeners = new Map<string, Array<(event: any) => void>>()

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

  addEventListener(type: string, handler: (event: any) => void) {
    const bucket = this.listeners.get(type) || []
    bucket.push(handler)
    this.listeners.set(type, bucket)
  }

  removeEventListener(type: string, handler: (event: any) => void) {
    const bucket = this.listeners.get(type) || []
    this.listeners.set(
      type,
      bucket.filter((item) => item !== handler),
    )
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

test('findChromiumExecutable prefers installed Chrome before Edge and falls back to null', () => {
  const env = {
    ProgramFiles: 'C:\\Program Files',
    'ProgramFiles(x86)': 'C:\\Program Files (x86)',
    LocalAppData: 'C:\\Users\\demo\\AppData\\Local',
  }
  const existing = new Set([
    'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
    'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
  ])
  assert.equal(findChromiumExecutable(env, (value) => existing.has(value)), 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe')
  assert.equal(findChromiumExecutable(env, () => false), null)
})

test('openChromeAppWindow launches app mode without user-data-dir and falls back to shell when missing', async () => {
  const launches: Array<{ command: string; args: string[] }> = []
  const external: string[] = []
  const result = await openChromeAppWindow({
    url: 'https://gemini.google.com/app',
    execPath: 'C:\\Chrome\\chrome.exe',
    shell: { openExternal: async (url: string) => external.push(url) },
    spawnImpl: (command, args) => {
      launches.push({ command, args })
      return { unref: () => undefined }
    },
  })
  assert.deepEqual(result, { ok: true, mode: 'chrome-app', launched: true })
  assert.deepEqual(launches, [{ command: 'C:\\Chrome\\chrome.exe', args: ['--app=https://gemini.google.com/app', '--new-window'] }])
  assert.equal(launches[0]?.args.some((arg) => arg.startsWith('--user-data-dir')), false)
  assert.deepEqual(external, [])

  const fallback = await openChromeAppWindow({
    url: 'https://gemini.google.com/app',
    execPath: null,
    shell: { openExternal: async (url: string) => external.push(url) },
  })
  assert.deepEqual(fallback, { ok: true, mode: 'external', launched: true })
  assert.equal(external.at(-1), 'https://gemini.google.com/app')
})

test('sanitizeAiChatConfig normalizes provider, prompt template, width bounds, and bridge fields', () => {
  assert.deepEqual(sanitizeAiChatConfig({}), {
    providerId: 'gemini',
    promptTemplate: '请结合上下文解释以下来自《{doc}》第 {page} 页的内容，给出关键推导与直观理解：\n\n{text}',
    panelWidth: 440,
    bridgePort: 17369,
    bridgeToken: '',
  })
  assert.deepEqual(sanitizeAiChatConfig({ providerId: 'chatgpt', promptTemplate: 'hi\r\n{text}', panelWidth: 900, bridgePort: 70000, bridgeToken: ' token ' }), {
    providerId: 'chatgpt',
    promptTemplate: 'hi\n{text}',
    panelWidth: 760,
    bridgePort: 65535,
    bridgeToken: 'token',
  })
})

test('buildChromeUserAgent strips Electron tokens and keeps a clean Chrome UA', () => {
  const ua = buildChromeUserAgent('138.0.7204.35')
  assert.match(ua, /Chrome\/138\.0\.7204\.35/)
  assert.match(ua, /Safari\/537\.36/)
  assert.doesNotMatch(ua, /Electron\//)
  assert.doesNotMatch(ua, /Folio|拾序/)
})

test('isAllowedAuthPopupUrl allows known OAuth hosts and rejects unsafe schemes', () => {
  assert.equal(isAllowedAuthPopupUrl('https://accounts.google.com/o/oauth2/auth'), true)
  assert.equal(isAllowedAuthPopupUrl('https://auth.openai.com/login'), true)
  assert.equal(isAllowedAuthPopupUrl('https://chat.deepseek.com/sign/in'), true)
  assert.equal(isAllowedAuthPopupUrl('http://accounts.google.com/o/oauth2/auth'), false)
  assert.equal(isAllowedAuthPopupUrl('javascript:alert(1)'), false)
})

test('resolveSafeVaultAssetPath keeps paths inside the vault and blocks traversal', () => {
  const root = 'C:\\vault'
  assert.equal(resolveSafeVaultAssetPath(root, 'assets/paper.pdf'), 'C:\\vault\\assets\\paper.pdf')
  assert.equal(resolveSafeVaultAssetPath(root, '../outside.txt'), null)
  assert.equal(resolveSafeVaultAssetPath(root, 'assets/hi\0.png'), null)
})

test('formatAiPdfPrompt injects document, page, and selected text placeholders', () => {
  assert.equal(
    formatAiPdfPrompt({
      template: '《{doc}》第 {page} 页\n\n{text}',
      docTitle: '注意力机制',
      page: 7,
      selectedText: 'Scaled dot-product attention',
    }),
    '《注意力机制》第 7 页\n\nScaled dot-product attention',
  )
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

test('content floating orb renders inside shadow DOM and defaults to the left edge', async () => {
  const fakeDocument = new FakeDocument()
  const fakeWindow = createFakeWindow()
  const controller = createFloatingOrbController({
    document: fakeDocument,
    window: fakeWindow,
    bridge: async () => ({ documents: [], streamEnabled: false }),
    requestState: async () => ({ side: 'left', topRatio: 0.9565217391304348, hidden: false }),
    persistState: async () => ({ side: 'left', topRatio: 0.9565217391304348, hidden: false }),
    startCapture: async () => ({ ok: true }),
    onDockChange: () => undefined,
  })

  await controller.init()

  const host = controller.getHost()
  assert.ok(host)
  assert.equal(host.style.zIndex, '2147483646')
  assert.ok(host.shadowRoot)
  const orb = host.shadowRoot?.querySelector('.folio-orb-button')
  assert.ok(orb)
  assert.equal(orb?.style.left, '18px')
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

test('AI chat UI source no longer contains stale 贴边 copy', () => {
  for (const relative of [
    '../src/App.tsx',
    '../src/pdf/PdfPopoutApp.tsx',
    '../src/pdf/AiChatSidebar.tsx',
    '../src/ui/SettingsModal.tsx',
  ]) {
    const source = readFileSync(new URL(relative, import.meta.url), 'utf8')
    assert.doesNotMatch(source, /Gemini · 贴边|贴边伴读|已聚焦右侧 Chrome Gemini/)
  }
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

test('normalizeScreenBounds preserves negative screen coordinates', () => {
  assert.deepEqual(normalizeScreenBounds({ x: -1440.4, y: -20.2, width: 800.8, height: 600.1 }), {
    x: -1440,
    y: -20,
    width: 801,
    height: 600,
  })
})

test('createAiChatManager keeps embedded providers in WebContentsView and launches Gemini via Chrome app mode', async () => {
  const harness = createManagerHarness()

  const config = await harness.manager.getConfig()
  assert.equal(config.bridgePort, 1024)
  assert.match(config.bridgeToken, /^folio_ext_[0-9a-f]{24}$/)
  assert.equal(harness.writes.length, 1)

  await harness.manager.open({
    target: 'app',
    providerId: 'deepseek',
    bounds: { x: 100, y: 50, width: 440, height: 700 },
  })
  assert.equal(harness.addedViews.length, 1)
  assert.deepEqual(harness.setBoundsCalls[0], { x: 100, y: 50, width: 440, height: 700 })
  assert.deepEqual(harness.setVisibleCalls.slice(-1), [true])
  assert.deepEqual(harness.chromeLaunches, [])

  await harness.manager.open({ target: 'app', providerId: 'gemini' })
  assert.deepEqual(harness.chromeLaunches, ['https://gemini.google.com/app'])
  assert.equal(harness.removedViews.length, 1)

  await harness.manager.action({ target: 'app', action: 'focus' })
  assert.deepEqual(harness.chromeLaunches, ['https://gemini.google.com/app', 'https://gemini.google.com/app'])

  const bridgeConfig = await harness.manager.getBridgeConfig()
  const nextBridgeConfig = await harness.manager.regenerateBridgeToken()
  assert.equal(bridgeConfig.port, 1024)
  assert.match(bridgeConfig.token, /^folio_ext_[0-9a-f]{24}$/)
  assert.match(nextBridgeConfig.token, /^folio_ext_[0-9a-f]{24}$/)
  assert.notEqual(nextBridgeConfig.token, bridgeConfig.token)
  assert.equal(await harness.manager.close({ target: 'app' }), true)
})
