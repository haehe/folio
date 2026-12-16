import { APP_VERSION } from '../core/changelog'

export type UpdaterMode = 'unset' | 'auto' | 'manual'
export type UpdaterStatus = 'idle' | 'checking' | 'available' | 'not-available' | 'downloading' | 'downloaded' | 'error'
export type UpdaterChannel = 'release' | 'local-test'
export type UpdaterRuntime = 'installed' | 'portable' | 'local-test' | 'web'

export interface UpdaterDownloadProgress {
  percent: number
  bytesPerSecond: number
  transferred: number
  total: number
}

export interface UpdaterState {
  channel: UpdaterChannel
  status: UpdaterStatus
  currentVersion: string
  availableVersion: string
  releaseNotes: string
  releaseUrl: string
  downloadProgress: UpdaterDownloadProgress | null
  mode: UpdaterMode
  checkOnStartup: boolean
  allowPrerelease: boolean
  mirrorBaseUrl: string
  canAutoInstall: boolean
  lastCheckedAt: string | null
  error: string
  isDesktop: boolean
  runtime: UpdaterRuntime
}

const FALLBACK_RELEASE_URL = 'https://github.com/haehe/folio/releases'

const FALLBACK_STATE: UpdaterState = {
  channel: 'release',
  status: 'idle',
  currentVersion: APP_VERSION,
  availableVersion: '',
  releaseNotes: '',
  releaseUrl: FALLBACK_RELEASE_URL,
  downloadProgress: null,
  mode: 'unset',
  checkOnStartup: true,
  allowPrerelease: true,
  mirrorBaseUrl: '',
  canAutoInstall: false,
  lastCheckedAt: null,
  error: '',
  isDesktop: false,
  runtime: 'web',
}

function runtimeOf(canAutoInstall: boolean, isDesktop: boolean, channel: UpdaterChannel): UpdaterRuntime {
  if (!isDesktop) return 'web'
  if (channel === 'local-test') return 'local-test'
  return canAutoInstall ? 'installed' : 'portable'
}

function normalizeState(state?: Partial<UpdaterState>): UpdaterState {
  const isDesktop = Boolean(window.desktop?.updater)
  const canAutoInstall = Boolean(state?.canAutoInstall)
  const channel: UpdaterChannel = state?.channel === 'local-test' ? 'local-test' : 'release'
  return {
    ...FALLBACK_STATE,
    ...state,
    currentVersion: state?.currentVersion || APP_VERSION,
    releaseUrl: state?.releaseUrl || FALLBACK_RELEASE_URL,
    isDesktop,
    canAutoInstall,
    channel,
    runtime: runtimeOf(canAutoInstall, isDesktop, channel),
  }
}

export async function updaterStatus(): Promise<UpdaterState> {
  const api = window.desktop?.updater
  if (!api) return { ...FALLBACK_STATE }
  try {
    return normalizeState(await api.status())
  } catch {
    return normalizeState()
  }
}

export async function configureUpdater(patch: {
  mode?: UpdaterMode
  checkOnStartup?: boolean
  allowPrerelease?: boolean
  mirrorBaseUrl?: string
}): Promise<UpdaterState> {
  const api = window.desktop?.updater
  if (!api) return { ...FALLBACK_STATE }
  try {
    return normalizeState(await api.configure(patch))
  } catch {
    return normalizeState()
  }
}

export async function checkForUpdates(): Promise<UpdaterState> {
  const api = window.desktop?.updater
  if (!api) return { ...FALLBACK_STATE }
  try {
    return normalizeState(await api.check())
  } catch {
    return normalizeState({ status: 'error', error: '检查更新失败' })
  }
}

export async function downloadUpdate(): Promise<UpdaterState> {
  const api = window.desktop?.updater
  if (!api) return { ...FALLBACK_STATE }
  try {
    return normalizeState(await api.download())
  } catch {
    return normalizeState({ status: 'error', error: '下载更新失败' })
  }
}

export async function installUpdate(): Promise<boolean> {
  const api = window.desktop?.updater
  if (!api) return false
  try {
    return await api.install()
  } catch {
    return false
  }
}

export async function openReleasePage(url?: string): Promise<boolean> {
  const api = window.desktop?.updater
  if (!api) {
    window.open(url || FALLBACK_RELEASE_URL, '_blank', 'noopener,noreferrer')
    return true
  }
  try {
    return await api.openReleases(url)
  } catch {
    return false
  }
}

export function onUpdaterState(callback: (state: UpdaterState) => void): () => void {
  const api = window.desktop?.updater
  if (!api) return () => {}
  try {
    return api.onState((state) => callback(normalizeState(state)))
  } catch {
    return () => {}
  }
}
