const fs = require('node:fs/promises')
const path = require('node:path')
const { replaceFile } = require('./vault.cjs')

const GITHUB_RELEASES_API_URL = 'https://api.github.com/repos/haehe/folio/releases?per_page=10'
const GITHUB_RELEASES_URL = 'https://github.com/haehe/folio/releases'
const DEFAULT_UPDATER_CONFIG = Object.freeze({
  mode: 'unset',
  checkOnStartup: true,
  allowPrerelease: true,
  mirrorBaseUrl: '',
})

function resolveDesktopChannel({ packageJson, env }) {
  if (packageJson?.folioChannel === 'local-test' || env?.FOLIO_CHANNEL === 'local-test') return 'local-test'
  return 'release'
}

function channelMetadata(channel) {
  if (channel === 'local-test') {
    return {
      channel: 'local-test',
      appName: '拾序-本地测试',
      appUserModelId: 'cn.folio.notes.local-test',
      windowTitle: '拾序 · Folio [本地测试]',
      pdfWindowTitle: '拾序 · PDF 阅读器 [本地测试]',
    }
  }
  return {
    channel: 'release',
    appName: '拾序',
    appUserModelId: 'cn.folio.notes',
    windowTitle: '拾序 · Folio',
    pdfWindowTitle: '拾序 · PDF 阅读器',
  }
}

function sanitizeMirrorBaseUrl(value) {
  if (typeof value !== 'string') return ''
  const trimmed = value.trim()
  if (!trimmed) return ''
  try {
    const parsed = new URL(trimmed)
    if (parsed.protocol !== 'https:') return ''
    parsed.hash = ''
    return parsed.toString().replace(/\/+$/, '')
  } catch {
    return ''
  }
}

function sanitizeUpdaterConfig(raw) {
  const input = raw && typeof raw === 'object' ? raw : {}
  return {
    mode: ['unset', 'auto', 'manual'].includes(input.mode) ? input.mode : DEFAULT_UPDATER_CONFIG.mode,
    checkOnStartup:
      typeof input.checkOnStartup === 'boolean' ? input.checkOnStartup : DEFAULT_UPDATER_CONFIG.checkOnStartup,
    allowPrerelease:
      typeof input.allowPrerelease === 'boolean' ? input.allowPrerelease : DEFAULT_UPDATER_CONFIG.allowPrerelease,
    mirrorBaseUrl: sanitizeMirrorBaseUrl(input.mirrorBaseUrl),
  }
}

function parseSemver(input) {
  const match = /^\s*v?(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?(?:\+[0-9A-Za-z.-]+)?\s*$/.exec(String(input))
  if (!match) return null
  return {
    major: Number(match[1]),
    minor: Number(match[2]),
    patch: Number(match[3]),
    prerelease: match[4] ? match[4].split('.').filter(Boolean) : [],
  }
}

function comparePrereleaseParts(a, b) {
  const leftNumeric = /^\d+$/.test(a)
  const rightNumeric = /^\d+$/.test(b)
  if (leftNumeric && rightNumeric) {
    const left = Number(a)
    const right = Number(b)
    if (left < right) return -1
    if (left > right) return 1
    return 0
  }
  if (leftNumeric) return -1
  if (rightNumeric) return 1
  if (a < b) return -1
  if (a > b) return 1
  return 0
}

function compareSemver(a, b) {
  const left = parseSemver(a)
  const right = parseSemver(b)
  if (!left || !right) return NaN
  for (const key of ['major', 'minor', 'patch']) {
    if (left[key] < right[key]) return -1
    if (left[key] > right[key]) return 1
  }
  const leftPrerelease = left.prerelease
  const rightPrerelease = right.prerelease
  if (!leftPrerelease.length && !rightPrerelease.length) return 0
  if (!leftPrerelease.length) return 1
  if (!rightPrerelease.length) return -1
  const length = Math.max(leftPrerelease.length, rightPrerelease.length)
  for (let index = 0; index < length; index++) {
    const leftPart = leftPrerelease[index]
    const rightPart = rightPrerelease[index]
    if (leftPart === undefined) return -1
    if (rightPart === undefined) return 1
    const compared = comparePrereleaseParts(leftPart, rightPart)
    if (compared) return compared
  }
  return 0
}

function normalizeReleaseNotes(value) {
  if (typeof value === 'string') return value.trim()
  if (Array.isArray(value)) {
    return value
      .map((entry) => {
        if (!entry) return ''
        if (typeof entry === 'string') return entry
        return typeof entry.note === 'string' ? entry.note : ''
      })
      .filter(Boolean)
      .join('\n\n')
      .trim()
  }
  return ''
}

function normalizeReleaseUrl(version, explicitUrl) {
  if (typeof explicitUrl === 'string' && explicitUrl.startsWith(`${GITHUB_RELEASES_URL}/`)) return explicitUrl
  const cleanVersion = String(version || '').trim().replace(/^v/i, '')
  return cleanVersion ? `${GITHUB_RELEASES_URL}/tag/v${cleanVersion}` : GITHUB_RELEASES_URL
}

function mapReleaseSummary(release) {
  const version = String(release?.tag_name ?? release?.version ?? '').trim().replace(/^v/i, '')
  return {
    version,
    releaseNotes: normalizeReleaseNotes(release?.body ?? release?.releaseNotes),
    releaseUrl: normalizeReleaseUrl(version, release?.html_url ?? release?.releaseUrl),
    prerelease: Boolean(release?.prerelease),
    draft: Boolean(release?.draft),
  }
}

function pickLatestRelease(releases, options = {}) {
  const allowPrerelease = options.allowPrerelease !== false
  if (!Array.isArray(releases)) return null
  let latest = null
  for (const raw of releases) {
    const release = mapReleaseSummary(raw)
    if (!release.version || release.draft) continue
    const parsed = parseSemver(release.version)
    if (!parsed) continue
    if (!allowPrerelease && (release.prerelease || parsed.prerelease.length > 0)) continue
    if (!latest || compareSemver(release.version, latest.version) > 0) latest = release
  }
  return latest
}

function applyMirrorBaseUrl(mirrorBaseUrl, url) {
  if (!mirrorBaseUrl) return url
  return `${mirrorBaseUrl.replace(/\/+$/, '')}/${String(url).replace(/^https?:\/\//i, 'https://')}`
}

function formatUpdaterError(error) {
  const message = error instanceof Error ? error.message : String(error ?? '')
  if (message.includes('No published versions on GitHub')) {
    return '未在 GitHub 找到可用发布版本（若为内测版请确认已开启「接收内测版本」）'
  }
  return message
}

async function readJsonFile(target) {
  try {
    return JSON.parse(await fs.readFile(target, 'utf8'))
  } catch (error) {
    if (error && error.code === 'ENOENT') return {}
    throw error
  }
}

async function fileExists(target) {
  try {
    await fs.access(target)
    return true
  } catch (error) {
    if (error && error.code === 'ENOENT') return false
    throw error
  }
}

async function fetchGitHubReleases(config, fetchImpl) {
  const response = await fetchImpl(applyMirrorBaseUrl(config.mirrorBaseUrl, GITHUB_RELEASES_API_URL), {
    headers: {
      Accept: 'application/vnd.github+json',
      'User-Agent': 'Folio-Updater',
    },
  })
  if (!response.ok) throw new Error(`检查更新失败：HTTP ${response.status}`)
  return response.json()
}

function progressSnapshot(progress, fallbackTotal) {
  const total = Number(progress?.total) || Number(fallbackTotal) || 0
  const transferred = Number(progress?.transferred) || 0
  const percent =
    typeof progress?.percent === 'number'
      ? Math.max(0, Math.min(100, progress.percent))
      : total > 0
        ? Math.max(0, Math.min(100, (transferred / total) * 100))
        : 0
  return {
    percent,
    bytesPerSecond: Number(progress?.bytesPerSecond) || 0,
    transferred,
    total,
  }
}

function createUpdaterController(options) {
  const fetchImpl = options.fetchImpl ?? globalThis.fetch
  const now = options.now ?? (() => new Date().toISOString())
  const currentVersion = String(options.currentVersion || '0.0.0')
  const channel = options.channel === 'local-test' ? 'local-test' : 'release'
  const canAutoInstall = channel === 'local-test' ? false : Boolean(options.canAutoInstall)
  const updater = canAutoInstall ? options.updater ?? null : null
  let config = sanitizeUpdaterConfig(options.initialConfig)
  let bound = false
  let usingCustomMirrorFeed = false
  let state = {
    channel,
    status: 'idle',
    currentVersion,
    availableVersion: '',
    releaseNotes: '',
    releaseUrl: GITHUB_RELEASES_URL,
    downloadProgress: null,
    mode: config.mode,
    checkOnStartup: config.checkOnStartup,
    allowPrerelease: config.allowPrerelease,
    mirrorBaseUrl: config.mirrorBaseUrl,
    canAutoInstall,
    lastCheckedAt: null,
    error: '',
  }

  const emit = () => {
    state = {
      ...state,
      mode: config.mode,
      checkOnStartup: config.checkOnStartup,
      allowPrerelease: config.allowPrerelease,
      mirrorBaseUrl: config.mirrorBaseUrl,
      canAutoInstall,
      currentVersion,
      channel,
    }
    const snapshot = getState()
    options.onState?.(snapshot)
    return snapshot
  }

  const setState = (patch) => {
    state = { ...state, ...patch }
    return emit()
  }

  const syncUpdaterOptions = () => {
    if (!updater) return
    updater.autoDownload = false
    updater.autoInstallOnAppQuit = false
    updater.allowPrerelease = Boolean(config.allowPrerelease)
    updater.allowDowngrade = false
  }

  const bindUpdater = () => {
    if (!updater || bound) return
    bound = true
    syncUpdaterOptions()
    updater.on('checking-for-update', () => {
      setState({ status: 'checking', error: '', downloadProgress: null })
    })
    updater.on('update-available', (info) => {
      const version = String(info?.version || '').trim().replace(/^v/i, '')
      const next = setState({
        status: 'available',
        availableVersion: version,
        releaseNotes: normalizeReleaseNotes(info?.releaseNotes),
        releaseUrl: normalizeReleaseUrl(version),
        error: '',
        downloadProgress: null,
      })
      if (next.mode === 'auto' && next.canAutoInstall) void downloadUpdate()
    })
    updater.on('update-not-available', () => {
      setState({
        status: 'not-available',
        availableVersion: '',
        releaseNotes: '',
        releaseUrl: GITHUB_RELEASES_URL,
        downloadProgress: null,
        error: '',
      })
    })
    updater.on('download-progress', (progress) => {
      setState({ status: 'downloading', downloadProgress: progressSnapshot(progress, state.downloadProgress?.total) })
    })
    updater.on('update-downloaded', (info) => {
      const version = String(info?.version || state.availableVersion || '').trim().replace(/^v/i, '')
      setState({
        status: 'downloaded',
        availableVersion: version,
        releaseNotes: normalizeReleaseNotes(info?.releaseNotes) || state.releaseNotes,
        releaseUrl: normalizeReleaseUrl(version, state.releaseUrl),
        downloadProgress: progressSnapshot({ percent: 100, transferred: state.downloadProgress?.total, total: state.downloadProgress?.total }),
        error: '',
      })
    })
    updater.on('error', (error) => {
      setState({ status: 'error', error: formatUpdaterError(error), downloadProgress: null })
    })
  }

  async function loadConfig() {
    if (typeof options.readConfig === 'function') config = sanitizeUpdaterConfig(await options.readConfig())
    bindUpdater()
    return emit()
  }

  async function saveConfig() {
    if (typeof options.writeConfig === 'function') await options.writeConfig(config)
  }

  async function configure(patch) {
    const next = patch && typeof patch === 'object' ? patch : {}
    config = sanitizeUpdaterConfig({ ...config, ...next })
    syncUpdaterOptions()
    await saveConfig()
    const snapshot = emit()
    if (snapshot.status === 'available' && snapshot.mode === 'auto' && snapshot.canAutoInstall) void downloadUpdate()
    return snapshot
  }

  async function checkForUpdates() {
    const lastCheckedAt = now()
    setState({ status: 'checking', error: '', downloadProgress: null, lastCheckedAt })
    syncUpdaterOptions()
    if (updater && typeof updater.checkForUpdates === 'function') {
      try {
        if (config.mirrorBaseUrl && typeof updater.setFeedURL === 'function') {
          const releases =
            typeof options.fetchReleases === 'function'
              ? await options.fetchReleases(config)
              : await fetchGitHubReleases(config, fetchImpl)
          const latest = pickLatestRelease(releases, { allowPrerelease: config.allowPrerelease })
          if (!latest || !(compareSemver(latest.version, currentVersion) > 0)) {
            setState({
              status: 'not-available',
              availableVersion: '',
              releaseNotes: '',
              releaseUrl: GITHUB_RELEASES_URL,
              downloadProgress: null,
              error: '',
              lastCheckedAt,
            })
            return getState()
          }
          updater.setFeedURL({
            provider: 'generic',
            url: applyMirrorBaseUrl(config.mirrorBaseUrl, `https://github.com/haehe/folio/releases/download/v${latest.version}`),
          })
          usingCustomMirrorFeed = true
          await updater.checkForUpdates()
        } else if (!config.mirrorBaseUrl && usingCustomMirrorFeed && typeof updater.setFeedURL === 'function') {
          updater.setFeedURL({ provider: 'github', owner: 'haehe', repo: 'folio' })
          usingCustomMirrorFeed = false
          await updater.checkForUpdates()
        } else {
          await updater.checkForUpdates()
        }
      } catch (error) {
        setState({ status: 'error', error: formatUpdaterError(error), lastCheckedAt })
      }
      return getState()
    }
    try {
      const releases =
        typeof options.fetchReleases === 'function'
          ? await options.fetchReleases(config)
          : await fetchGitHubReleases(config, fetchImpl)
      const latest = pickLatestRelease(releases, { allowPrerelease: config.allowPrerelease })
      if (!latest || !(compareSemver(latest.version, currentVersion) > 0)) {
        setState({
          status: 'not-available',
          availableVersion: '',
          releaseNotes: '',
          releaseUrl: GITHUB_RELEASES_URL,
          downloadProgress: null,
          error: '',
          lastCheckedAt,
        })
      } else {
        setState({
          status: 'available',
          availableVersion: latest.version,
          releaseNotes: latest.releaseNotes,
          releaseUrl: latest.releaseUrl,
          downloadProgress: null,
          error: '',
          lastCheckedAt,
        })
      }
    } catch (error) {
      setState({ status: 'error', error: formatUpdaterError(error), lastCheckedAt })
    }
    return getState()
  }

  async function downloadUpdate() {
    if (!updater || typeof updater.downloadUpdate !== 'function' || !canAutoInstall) return getState()
    setState({ status: 'downloading', error: '' })
    try {
      await updater.downloadUpdate()
    } catch (error) {
      setState({ status: 'error', error: formatUpdaterError(error), downloadProgress: null })
    }
    return getState()
  }

  function quitAndInstall() {
    if (!updater || typeof updater.quitAndInstall !== 'function' || !canAutoInstall) return false
    updater.quitAndInstall(false, true)
    return true
  }

  function getState() {
    return {
      ...state,
      downloadProgress: state.downloadProgress ? { ...state.downloadProgress } : null,
    }
  }

  return {
    loadConfig,
    getState,
    configure,
    checkForUpdates,
    downloadUpdate,
    quitAndInstall,
  }
}

async function createElectronUpdaterController({ app, onState, fetchImpl, channel = 'release' }) {
  const configFile = path.join(app.getPath('userData'), 'updater-config.json')
  const canAutoInstall =
    channel !== 'local-test' && Boolean(app.isPackaged) && (await fileExists(path.join(process.resourcesPath, 'app-update.yml')))
  let updater = null
  if (canAutoInstall) {
    try {
      updater = require('electron-updater').autoUpdater
    } catch {
      updater = null
    }
  }
  const controller = createUpdaterController({
    channel,
    currentVersion: app.getVersion(),
    canAutoInstall,
    updater,
    fetchImpl,
    onState,
    readConfig: async () => ({
      ...(process.platform === 'darwin' && channel === 'local-test' ? { checkOnStartup: false } : {}),
      ...await readJsonFile(configFile),
    }),
    writeConfig: async (config) => {
      await fs.mkdir(path.dirname(configFile), { recursive: true })
      await replaceFile(configFile, JSON.stringify(config, null, 2))
    },
  })
  await controller.loadConfig()
  return controller
}

module.exports = {
  DEFAULT_UPDATER_CONFIG,
  GITHUB_RELEASES_API_URL,
  GITHUB_RELEASES_URL,
  resolveDesktopChannel,
  channelMetadata,
  sanitizeUpdaterConfig,
  compareSemver,
  pickLatestRelease,
  createUpdaterController,
  createUpdaterStateMachine: createUpdaterController,
  createElectronUpdaterController,
  applyMirrorBaseUrl,
  formatUpdaterError,
}
