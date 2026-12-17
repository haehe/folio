export interface AiBridgeStatus {
  running: boolean
  host: '127.0.0.1'
  port: number | null
  token: string
  extensionDir: string
  pendingCount: number
}

export interface AiBridgeClipPayload {
  id: string
  kind: 'text' | 'image'
  cropMode?: 'formula' | 'chart'
  imageDataUrl: string
  roughBox: [number, number, number, number] | null
  page: number | null
  markdown: string
  text: string
  title: string
  sourceUrl: string
  provider: string
  mode: 'stream' | 'card'
  createdAt: string
}

export interface AiBridgeWorkspaceState {
  documents: Array<{ id: string; title: string }>
  activeDocumentId: string
  streamEnabled: boolean
}

export interface AiBridgeStateCommand {
  activeDocumentId?: string
  streamEnabled?: boolean
}

const DEFAULT_BRIDGE_STATUS: AiBridgeStatus = {
  running: false,
  host: '127.0.0.1',
  port: 17369,
  token: '',
  extensionDir: '',
  pendingCount: 0,
}

const DEFAULT_BRIDGE_STATE: AiBridgeWorkspaceState = {
  documents: [],
  activeDocumentId: '',
  streamEnabled: false,
}

function desktopAiBridge() {
  return window.desktop?.aiBridge
}

export function isOpenableSourceUrl(value: string): boolean {
  try {
    const url = new URL(value)
    return url.protocol === 'https:' || url.protocol === 'http:' || url.protocol === 'file:'
  } catch {
    return false
  }
}

export async function getAiBridgeStatus(): Promise<AiBridgeStatus> {
  const api = desktopAiBridge()
  if (!api?.bridgeStatus) return { ...DEFAULT_BRIDGE_STATUS }
  try {
    return { ...DEFAULT_BRIDGE_STATUS, ...(await api.bridgeStatus()) }
  } catch {
    return { ...DEFAULT_BRIDGE_STATUS }
  }
}

export async function regenerateAiBridgeToken(): Promise<AiBridgeStatus> {
  const api = desktopAiBridge()
  if (!api?.regenerateBridgeToken) return { ...DEFAULT_BRIDGE_STATUS }
  try {
    return { ...DEFAULT_BRIDGE_STATUS, ...(await api.regenerateBridgeToken()) }
  } catch {
    return { ...DEFAULT_BRIDGE_STATUS }
  }
}

export async function setAiBridgeState(payload: AiBridgeWorkspaceState): Promise<AiBridgeWorkspaceState> {
  const api = desktopAiBridge()
  if (!api?.setBridgeState) return { ...DEFAULT_BRIDGE_STATE }
  try {
    return { ...DEFAULT_BRIDGE_STATE, ...(await api.setBridgeState(payload)) }
  } catch {
    return { ...DEFAULT_BRIDGE_STATE }
  }
}

export async function revealAiExtensionDir(): Promise<boolean> {
  const api = desktopAiBridge()
  if (!api?.revealExtensionDir) return false
  try {
    return await api.revealExtensionDir()
  } catch {
    return false
  }
}

export function onAiBridgeClip(callback: (payload: AiBridgeClipPayload) => void): () => void {
  const api = desktopAiBridge()
  if (!api?.onBridgeClip) return () => undefined
  return api.onBridgeClip(callback)
}

export function onAiBridgeStateCommand(callback: (payload: AiBridgeStateCommand) => void): () => void {
  const api = desktopAiBridge()
  if (!api?.onBridgeStateCommand) return () => undefined
  return api.onBridgeStateCommand(callback)
}

export function onAiBridgeConceptRequest(callback: (payload: Record<string, unknown>) => void): () => void {
  const api = desktopAiBridge()
  if (!api?.onConceptRequest) return () => undefined
  return api.onConceptRequest(callback)
}

export async function respondAiBridgeConceptRequest(payload: {
  requestId: string
  statusCode: number
  body: Record<string, unknown>
}): Promise<boolean> {
  const api = desktopAiBridge()
  if (!api?.respondConceptRequest) return false
  try {
    return await api.respondConceptRequest(payload)
  } catch {
    return false
  }
}
