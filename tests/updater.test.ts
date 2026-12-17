import test from 'node:test'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { existsSync, readFileSync } from 'node:fs'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'

const require = createRequire(import.meta.url)
const { DEFAULT_KEEP_LOCALES, pruneElectronLocales, pruneOnnxRuntimeBinaries } = require('../scripts/after-pack.cjs') as {
  DEFAULT_KEEP_LOCALES: string[]
  pruneElectronLocales: (localesDir: string, keepLocales: string[]) => Promise<string[]>
  pruneOnnxRuntimeBinaries: (rootDir: string, input: { platform: string; arch: string | number }) => Promise<string[]>
}
const {
  resolveDesktopChannel,
  channelMetadata,
  sanitizeUpdaterConfig,
  compareSemver,
  pickLatestRelease,
  createUpdaterController,
  formatUpdaterError,
} = require('../electron/updater.cjs') as {
  resolveDesktopChannel: (input: { packageJson?: { folioChannel?: string } | null; env?: { FOLIO_CHANNEL?: string } | null }) => 'release' | 'local-test'
  channelMetadata: (channel: 'release' | 'local-test') => {
    channel: 'release' | 'local-test'
    appName: string
    appUserModelId: string
    windowTitle: string
    pdfWindowTitle: string
  }
  sanitizeUpdaterConfig: (value: unknown) => { mode: string; checkOnStartup: boolean; allowPrerelease: boolean; mirrorBaseUrl: string }
  compareSemver: (a: string, b: string) => number
  pickLatestRelease: (releases: unknown[], options?: { allowPrerelease?: boolean }) => { version: string } | null
  formatUpdaterError: (error: unknown) => string
  createUpdaterController: (options: Record<string, unknown>) => {
    loadConfig(): Promise<unknown>
    getState(): { status: string; availableVersion: string; mode: string; canAutoInstall: boolean; channel: 'release' | 'local-test'; error: string }
    configure(patch: Record<string, unknown>): Promise<unknown>
    checkForUpdates(): Promise<unknown>
    downloadUpdate(): Promise<unknown>
    quitAndInstall(): boolean
  }
}

class FakeUpdater {
  availableVersion: string | null
  downloadCalls = 0
  checkCalls = 0
  quitCalls = 0
  autoDownload = true
  autoInstallOnAppQuit = true
  allowPrerelease = false
  allowDowngrade = true
  feedCalls: Array<Record<string, unknown>> = []
  checkedFeeds: Array<Record<string, unknown> | null> = []
  currentFeed: Record<string, unknown> | null = null
  throwOnCheck: Error | null = null
  throwOnDownload: Error | null = null
  quitArgs: [boolean, boolean] | null = null
  private listeners = new Map<string, Array<(payload?: unknown) => void>>()

  constructor(availableVersion: string | null) {
    this.availableVersion = availableVersion
  }

  on(event: string, handler: (payload?: unknown) => void) {
    this.listeners.set(event, [...(this.listeners.get(event) ?? []), handler])
  }

  emit(event: string, payload?: unknown) {
    for (const handler of this.listeners.get(event) ?? []) handler(payload)
  }

  async checkForUpdates() {
    this.checkCalls += 1
    this.checkedFeeds.push(this.currentFeed ? { ...this.currentFeed } : null)
    if (this.throwOnCheck) throw this.throwOnCheck
    this.emit('checking-for-update')
    if (this.availableVersion) this.emit('update-available', { version: this.availableVersion, releaseNotes: 'notes' })
    else this.emit('update-not-available')
  }

  async downloadUpdate() {
    if (this.throwOnDownload) throw this.throwOnDownload
    this.downloadCalls += 1
    this.emit('download-progress', { percent: 50, bytesPerSecond: 1024, transferred: 50, total: 100 })
    this.emit('update-downloaded', { version: this.availableVersion, releaseNotes: 'notes' })
  }

  setFeedURL(feed: Record<string, unknown>) {
    this.currentFeed = { ...feed }
    this.feedCalls.push({ ...feed })
  }

  quitAndInstall(isSilent?: boolean, isForceRunAfter?: boolean) {
    this.quitCalls += 1
    this.quitArgs = [Boolean(isSilent), Boolean(isForceRunAfter)]
  }
}

test('resolveDesktopChannel defaults to release and accepts package/env local-test overrides', () => {
  assert.equal(resolveDesktopChannel({ packageJson: {}, env: {} }), 'release')
  assert.equal(resolveDesktopChannel({ packageJson: { folioChannel: 'local-test' }, env: {} }), 'local-test')
  assert.equal(resolveDesktopChannel({ packageJson: {}, env: { FOLIO_CHANNEL: 'local-test' } }), 'local-test')
})

test('channelMetadata returns exact desktop identity for release and local-test', () => {
  assert.deepEqual(channelMetadata('release'), {
    channel: 'release',
    appName: '拾序',
    appUserModelId: 'cn.folio.notes',
    windowTitle: '拾序 · Folio',
    pdfWindowTitle: '拾序 · PDF 阅读器',
  })
  assert.deepEqual(channelMetadata('local-test'), {
    channel: 'local-test',
    appName: '拾序-本地测试',
    appUserModelId: 'cn.folio.notes.local-test',
    windowTitle: '拾序 · Folio [本地测试]',
    pdfWindowTitle: '拾序 · PDF 阅读器 [本地测试]',
  })
})

test('sanitizeUpdaterConfig clamps mode, booleans and HTTPS mirror prefix', () => {
  assert.deepEqual(sanitizeUpdaterConfig({}), {
    mode: 'unset',
    checkOnStartup: true,
    allowPrerelease: true,
    mirrorBaseUrl: '',
  })
  assert.deepEqual(sanitizeUpdaterConfig({ mode: 'manual', checkOnStartup: false, allowPrerelease: false, mirrorBaseUrl: 'https://mirror.example.com/root/' }), {
    mode: 'manual',
    checkOnStartup: false,
    allowPrerelease: false,
    mirrorBaseUrl: 'https://mirror.example.com/root',
  })
  assert.equal(sanitizeUpdaterConfig({ mode: 'broken', mirrorBaseUrl: 'http://mirror.example.com' }).mode, 'unset')
  assert.equal(sanitizeUpdaterConfig({ mirrorBaseUrl: 'file:///tmp/foo' }).mirrorBaseUrl, '')
})

test('compareSemver orders stable and prerelease versions', () => {
  assert.equal(compareSemver('0.5.1', '0.5.0'), 1)
  assert.equal(compareSemver('v0.5.1-beta.2', '0.5.1-beta.10'), -1)
  assert.equal(compareSemver('0.5.1', '0.5.1-beta.10'), 1)
})

test('pickLatestRelease ignores drafts and filters prereleases when disabled', () => {
  const releases = [
    { tag_name: 'v0.5.2', draft: true, prerelease: false },
    { tag_name: 'v0.5.1-beta.2', draft: false, prerelease: true },
    { tag_name: 'v0.5.1', draft: false, prerelease: false },
    { tag_name: 'v0.5.3-beta.1', draft: false, prerelease: true },
  ]
  assert.equal(pickLatestRelease(releases, { allowPrerelease: false })?.version, '0.5.1')
  assert.equal(pickLatestRelease(releases, { allowPrerelease: true })?.version, '0.5.3-beta.1')
})

test('unset and manual modes never auto-download packaged updates', async () => {
  for (const mode of ['unset', 'manual'] as const) {
    const updater = new FakeUpdater('0.5.2')
    const controller = createUpdaterController({
      currentVersion: '0.5.1',
      canAutoInstall: true,
      updater,
      initialConfig: { mode },
    })
    await controller.loadConfig()
    await controller.checkForUpdates()
    assert.equal(updater.downloadCalls, 0)
    assert.equal(controller.getState().status, 'available')
  }
})

test('auto mode downloads immediately when NSIS auto-install is available', async () => {
  const updater = new FakeUpdater('0.5.2')
  const controller = createUpdaterController({
    currentVersion: '0.5.1',
    canAutoInstall: true,
    updater,
    initialConfig: { mode: 'auto' },
  })
  await controller.loadConfig()
  await controller.checkForUpdates()
  await Promise.resolve()
  assert.equal(updater.downloadCalls, 1)
  assert.equal(controller.getState().status, 'downloaded')
})

test('portable builds never attempt silent install even in auto mode', async () => {
  let fetched = 0
  const controller = createUpdaterController({
    currentVersion: '0.5.1',
    canAutoInstall: false,
    initialConfig: { mode: 'auto' },
    fetchReleases: async () => {
      fetched += 1
      return [{ tag_name: 'v0.5.2', draft: false, prerelease: false, body: 'notes' }]
    },
  })
  await controller.loadConfig()
  await controller.checkForUpdates()
  assert.equal(fetched, 1)
  assert.equal(controller.getState().canAutoInstall, false)
  assert.equal(controller.getState().status, 'available')
})

test('local-test channel always disables auto install, silent download, and quitAndInstall', async () => {
  let fetched = 0
  const updater = new FakeUpdater('0.5.2')
  const controller = createUpdaterController({
    channel: 'local-test',
    currentVersion: '0.5.1',
    canAutoInstall: true,
    updater,
    initialConfig: { mode: 'auto' },
    fetchReleases: async () => {
      fetched += 1
      return [{ tag_name: 'v0.5.2', draft: false, prerelease: false, body: 'notes' }]
    },
  })
  await controller.loadConfig()
  await controller.checkForUpdates()
  assert.equal(fetched, 1)
  assert.equal(updater.downloadCalls, 0)
  assert.equal(updater.quitCalls, 0)
  assert.equal(controller.quitAndInstall(), false)
  assert.equal(updater.quitCalls, 0)
  assert.equal(updater.quitArgs, null)
  assert.deepEqual(
    { channel: controller.getState().channel, canAutoInstall: controller.getState().canAutoInstall, status: controller.getState().status },
    { channel: 'local-test', canAutoInstall: false, status: 'available' },
  )
})

test('packaged updater syncs allowPrerelease and other updater flags on load, configure, and checks', async () => {
  const updater = new FakeUpdater(null)
  const controller = createUpdaterController({
    currentVersion: '0.5.1',
    canAutoInstall: true,
    updater,
    readConfig: async () => ({ allowPrerelease: false }),
  })

  await controller.loadConfig()
  assert.equal(updater.autoDownload, false)
  assert.equal(updater.autoInstallOnAppQuit, false)
  assert.equal(updater.allowDowngrade, false)
  assert.equal(updater.allowPrerelease, false)

  await controller.configure({ allowPrerelease: false })
  assert.equal(updater.allowPrerelease, false)

  await controller.configure({ allowPrerelease: true })
  assert.equal(updater.allowPrerelease, true)

  updater.allowPrerelease = false
  await controller.checkForUpdates()
  assert.equal(updater.allowPrerelease, true)
})

test('packaged updater applies mirrored generic feed and resets back to GitHub feed', async () => {
  let fetched = 0
  const updater = new FakeUpdater('0.5.3')
  const controller = createUpdaterController({
    currentVersion: '0.5.1',
    canAutoInstall: true,
    updater,
    initialConfig: { mirrorBaseUrl: 'https://mirror.example.com/root/', allowPrerelease: true },
    fetchReleases: async () => {
      fetched += 1
      return [{ tag_name: 'v0.5.3', draft: false, prerelease: false, body: 'notes' }]
    },
  })

  await controller.loadConfig()
  await controller.checkForUpdates()

  assert.equal(fetched, 1)
  assert.deepEqual(updater.feedCalls[0], {
    provider: 'generic',
    url: 'https://mirror.example.com/root/https://github.com/haehe/folio/releases/download/v0.5.3',
  })
  assert.deepEqual(updater.checkedFeeds[0], updater.feedCalls[0])

  await controller.configure({ mirrorBaseUrl: '' })
  await controller.checkForUpdates()

  assert.deepEqual(updater.feedCalls[1], { provider: 'github', owner: 'haehe', repo: 'folio' })
  assert.deepEqual(updater.checkedFeeds[1], updater.feedCalls[1])
})

test('packaged updater installs silently and relaunches automatically', async () => {
  const updater = new FakeUpdater('0.6.0')
  const controller = createUpdaterController({
    currentVersion: '0.5.4',
    canAutoInstall: true,
    updater,
  })

  await controller.loadConfig()
  assert.equal(controller.quitAndInstall(), true)
  assert.deepEqual(updater.quitArgs, [true, true])
})

test('updater errors map No published versions on GitHub to a friendly Chinese message', async () => {
  assert.equal(
    formatUpdaterError(new Error('No published versions on GitHub')),
    '未在 GitHub 找到可用发布版本（若为内测版请确认已开启「接收内测版本」）',
  )

  const updater = new FakeUpdater(null)
  updater.throwOnCheck = new Error('No published versions on GitHub')
  const controller = createUpdaterController({
    currentVersion: '0.5.1',
    canAutoInstall: true,
    updater,
  })

  await controller.loadConfig()
  await controller.checkForUpdates()
  assert.equal(controller.getState().status, 'error')
  assert.equal(controller.getState().error, '未在 GitHub 找到可用发布版本（若为内测版请确认已开启「接收内测版本」）')
})

test('electron-builder config keeps Windows updater and packaging invariants', () => {
  const yaml = readFileSync(new URL('../electron-builder.yml', import.meta.url), 'utf8')
  assert.match(yaml, /appId:\s*cn\.folio\.notes/)
  assert.match(yaml, /afterPack:\s*scripts\/after-pack\.cjs/)
  assert.match(yaml, /electronLanguages:\s*[\s\S]*zh-CN[\s\S]*en-US/)
  assert.match(yaml, /onnxruntime-node/)
  assert.match(yaml, /deleteAppDataOnUninstall:\s*false/)
  assert.match(yaml, /extraResources:/)
  assert.match(yaml, /extensions\/folio-chrome-companion/)
  assert.doesNotMatch(yaml, /fileAssociations\s*:/)
  assert.match(yaml, /!electron\/\*\*\/\*\.d\.ts/)
  assert.doesNotMatch(yaml, /\.agent-collab\//)
})

test('package.json keeps only Electron runtime dependencies in dependencies', () => {
  const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')) as {
    dependencies: Record<string, string>
    devDependencies: Record<string, string>
  }
  assert.deepEqual(Object.keys(pkg.dependencies).sort(), ['electron-updater', 'onnxruntime-node'])
  for (const name of ['@cortex-js/compute-engine', 'katex', 'lucide-react', 'pdfjs-dist', 'react', 'react-dom']) {
    assert.equal(typeof pkg.devDependencies[name], 'string')
    assert.equal(name in pkg.dependencies, false)
  }
})

test('after-pack pruning helpers keep only target onnx binaries and selected locales', async () => {
  const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'folio-after-pack-'))
  try {
    const onnxRoot = path.join(tempDir, 'node_modules', 'onnxruntime-node', 'bin', 'napi-v6')
    await fs.mkdir(path.join(onnxRoot, 'win32', 'x64'), { recursive: true })
    await fs.mkdir(path.join(onnxRoot, 'win32', 'arm64'), { recursive: true })
    await fs.mkdir(path.join(onnxRoot, 'linux', 'x64'), { recursive: true })
    await fs.mkdir(path.join(onnxRoot, 'darwin', 'arm64'), { recursive: true })
    for (const file of ['onnxruntime.dll', 'DirectML.dll', 'dxcompiler.dll', 'onnxruntime_binding.node']) {
      await fs.writeFile(path.join(onnxRoot, 'win32', 'x64', file), file)
    }
    await fs.writeFile(path.join(onnxRoot, 'win32', 'arm64', 'onnxruntime_binding.node'), 'arm64')
    await fs.writeFile(path.join(onnxRoot, 'linux', 'x64', 'onnxruntime_binding.node'), 'linux')
    await fs.writeFile(path.join(onnxRoot, 'darwin', 'arm64', 'onnxruntime_binding.node'), 'darwin')

    const localesDir = path.join(tempDir, 'locales')
    await fs.mkdir(localesDir, { recursive: true })
    await fs.writeFile(path.join(localesDir, 'zh-CN.pak'), 'zh')
    await fs.writeFile(path.join(localesDir, 'en-US.pak'), 'en')
    await fs.writeFile(path.join(localesDir, 'fr.pak'), 'fr')
    await fs.writeFile(path.join(localesDir, 'ja.pak'), 'ja')
    const chromiumLicense = path.join(tempDir, 'LICENSES.chromium.html')
    await fs.writeFile(chromiumLicense, 'license')

    await pruneOnnxRuntimeBinaries(tempDir, { platform: 'win32', arch: 'x64' })
    await pruneElectronLocales(localesDir, DEFAULT_KEEP_LOCALES)

    for (const file of ['onnxruntime.dll', 'DirectML.dll', 'dxcompiler.dll', 'onnxruntime_binding.node']) {
      assert.equal(existsSync(path.join(onnxRoot, 'win32', 'x64', file)), true)
    }
    assert.equal(existsSync(path.join(onnxRoot, 'win32', 'arm64')), false)
    assert.equal(existsSync(path.join(onnxRoot, 'linux')), false)
    assert.equal(existsSync(path.join(onnxRoot, 'darwin')), false)
    assert.equal(existsSync(path.join(localesDir, 'zh-CN.pak')), true)
    assert.equal(existsSync(path.join(localesDir, 'en-US.pak')), true)
    assert.equal(existsSync(path.join(localesDir, 'fr.pak')), false)
    assert.equal(existsSync(path.join(localesDir, 'ja.pak')), false)
    assert.equal(existsSync(chromiumLicense), true)
  } finally {
    await fs.rm(tempDir, { recursive: true, force: true })
  }
})
