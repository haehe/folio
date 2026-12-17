export interface VaultSnapshot {
  path: string
  revision: string
  files: Record<string, string>
}
export interface OcrStatus {
  available: boolean
  runtimeAvailable: boolean
  backend: string
  preferredBackend: 'auto' | 'directml' | 'cpu'
  modelReady: boolean
  modelDir: string
  missingFiles: string[]
  mirror: 'hf-mirror' | 'huggingface'
  downloading: boolean
  lastError: string
}
export interface OcrRecognizeResult {
  ok: boolean
  latex?: string
  error?: string
}
export interface OcrChooseResult {
  canceled: boolean
  modelDir?: string
  modelReady?: boolean
  missingFiles?: string[]
}
export interface OcrDownloadProgress {
  file: string
  fileIndex: number
  totalFiles: number
  receivedBytes: number
  totalBytes: number
  percent: number
}
export interface DesktopOcrBridge {
  status(): Promise<OcrStatus>
  recognize(assetPath: string): Promise<OcrRecognizeResult>
  configure(patch: Record<string, unknown>): Promise<{ ok: boolean }>
  chooseModelDir(): Promise<OcrChooseResult>
  downloadModel(): Promise<{ ok: boolean }>
  cancelDownload(): Promise<{ ok: boolean }>
  onDownloadProgress(callback: (progress: OcrDownloadProgress) => void): () => void
}
export interface PdfPopoutState {
  source?: { type: 'pdf' | 'image' | 'text' | 'web' | `plugin:${string}`; path: string; label?: string; page?: number; rect?: [number, number, number, number] }
  theme?: string
  viewMode?: 'paged' | 'continuous'
  streamEnabled?: boolean
  cropMode?: 'formula' | 'chart'
  zoom?: number
  cropInsetEnabled?: boolean
}
export interface PdfWindowBridge {
  open(state: PdfPopoutState): Promise<boolean>
  ready(): Promise<void>
  sync(patch: PdfPopoutState): Promise<void>
  dock(state?: PdfPopoutState): Promise<void>
  clip(payload: unknown): Promise<void>
  state(patch: PdfPopoutState): Promise<void>
  onOpen(callback: (state: PdfPopoutState | null) => void): () => void
  onSync(callback: (patch: PdfPopoutState) => void): () => void
  onClip(callback: (payload: unknown) => void): () => void
  onDock(callback: (state: PdfPopoutState) => void): () => void
  onClosed(callback: () => void): () => void
  onState(callback: (patch: PdfPopoutState) => void): () => void
}
export type AiChatProviderId = 'gemini' | 'deepseek' | 'chatgpt'
export type AiChatProviderMode = 'chrome-app' | 'embedded'
export type AiChatAction = 'reload' | 'back' | 'focus' | 'open-external' | 'realign'
export interface AiChatBounds {
  x: number
  y: number
  width: number
  height: number
}
export interface AiChatConfig {
  providerId: AiChatProviderId
  promptTemplate: string
  panelWidth: number
  bridgePort: number
  bridgeToken: string
}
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
export interface AiBridgeAskPayload {
  kind?: 'text' | 'image'
  prompt?: string
  text?: string
  imageBytes?: Uint8Array | ArrayBuffer | number[]
  imageDataUrl?: string
  docTitle?: string
  page?: number
  pdfPath?: string
}
export type AiImageInput =
  | Uint8Array
  | ArrayBuffer
  | number[]
  | string
  | {
      imageBytes?: Uint8Array | ArrayBuffer | number[]
      imageDataUrl?: string
    }
export interface AiChatBridge {
  config(): Promise<AiChatConfig>
  configure(patch: Partial<AiChatConfig>): Promise<AiChatConfig>
  open(options: { target: 'app' | 'pdf'; providerId?: AiChatProviderId; bounds?: AiChatBounds }): Promise<boolean>
  setBounds(options: { target: 'app' | 'pdf'; bounds: AiChatBounds }): Promise<boolean>
  setVisible(options: { target: 'app' | 'pdf'; visible: boolean }): Promise<boolean>
  close(options: { target: 'app' | 'pdf' }): Promise<boolean>
  action(options: { target: 'app' | 'pdf'; action: AiChatAction }): Promise<boolean>
  bridgeStatus(): Promise<AiBridgeStatus>
  setBridgeState(payload: AiBridgeWorkspaceState): Promise<AiBridgeWorkspaceState>
  regenerateBridgeToken(): Promise<AiBridgeStatus>
  revealExtensionDir(): Promise<boolean>
  enqueueBridgeAsk(payload: AiBridgeAskPayload): Promise<{ id: string; kind: 'text' | 'image'; prompt: string; text: string; imageDataUrl: string; docTitle: string; page: number | null; createdAt: string } | null>
  setBridgeContext(payload: { docTitle?: string; page?: number; pdfPath?: string }): Promise<boolean>
  openExternalSource(value: string): Promise<boolean>
  onBridgeClip(callback: (payload: AiBridgeClipPayload) => void): () => void
  onBridgeStateCommand(callback: (payload: AiBridgeStateCommand) => void): () => void
}
export interface ScreenCaptureBridge {
  start(): Promise<boolean>
  image(): Promise<Uint8Array>
  commit(payload: { png: Uint8Array; mode: 'formula' | 'chart'; estimatedHeight?: number }): Promise<boolean>
  cancel(): Promise<boolean>
  onImage(callback: (png: Uint8Array) => void): () => void
  onClip(callback: (clip: { assetPath: string; mode: 'formula' | 'chart'; estimatedHeight?: number }) => void): () => void
}
export interface UpdaterConfig {
  mode: 'unset' | 'auto' | 'manual'
  checkOnStartup: boolean
  allowPrerelease: boolean
  mirrorBaseUrl: string
}
export interface UpdaterDownloadProgress {
  percent: number
  bytesPerSecond: number
  transferred: number
  total: number
}
export interface UpdaterState extends UpdaterConfig {
  channel: 'release' | 'local-test'
  status: 'idle' | 'checking' | 'available' | 'not-available' | 'downloading' | 'downloaded' | 'error'
  currentVersion: string
  availableVersion: string
  releaseNotes: string
  releaseUrl: string
  downloadProgress: UpdaterDownloadProgress | null
  canAutoInstall: boolean
  lastCheckedAt: string | null
  error: string
}
export interface UpdaterBridge {
  status(): Promise<UpdaterState>
  configure(patch: Partial<UpdaterConfig>): Promise<UpdaterState>
  check(): Promise<UpdaterState>
  download(): Promise<UpdaterState>
  install(): Promise<boolean>
  openReleases(url?: string): Promise<boolean>
  onState(callback: (state: UpdaterState) => void): () => void
}
export interface CompanionClientInfo {
  clientId: string
  displayName: string
  clientVersion: string
  pairedAt: string
  capabilities: string[]
  online: boolean
}
export interface CompanionStatus {
  enabled: boolean
  online: boolean
  serverId: string
  protocolVersion: string
  port: number
  activeVaultId: string | null
  shareStudySnippets: boolean
  capabilities: string[]
  clients: CompanionClientInfo[]
  companionDir: string
}
export interface CompanionInboundMessage {
  socketId: string
  clientId: string | null
  message: { id: string; type: string; kind: string; payload: Record<string, unknown> }
}
export interface CompanionPairingRequest {
  socketId: string
  clientId: string
  displayName: string
  clientVersion: string
  capabilities: string[]
}
export interface CompanionWakeupAction {
  action: string
  vaultId: string | null
  id: string | null
  deck: string | null
  doc: string | null
}
export interface CompanionEnvelope {
  id?: string
  type: string
  vaultId?: string
  payload?: Record<string, unknown>
  extensions?: Record<string, unknown>
}
export interface CompanionReply {
  socketId: string
  replyTo: string
  type: string
  payload?: Record<string, unknown>
}
export interface CompanionBridge {
  status(): Promise<CompanionStatus>
  enable(permissions?: { shareStudySnippets?: boolean }): Promise<CompanionStatus>
  disable(): Promise<CompanionStatus>
  setPermissions(patch: { shareStudySnippets?: boolean }): Promise<CompanionStatus>
  listClients(): Promise<CompanionClientInfo[]>
  revokeClient(clientId: string): Promise<CompanionClientInfo[]>
  respondPairing(socketId: string, allow: boolean): Promise<boolean>
  sendEvent(message: CompanionEnvelope): Promise<boolean>
  request(message: CompanionEnvelope): Promise<unknown>
  respond(reply: CompanionReply): Promise<boolean>
  setActiveVault(folder: string): Promise<string | null>
  pushOffline(payload: { activeVaultId: string | null; vaults: Record<string, unknown> }): Promise<boolean>
  consumeWakeups(): Promise<CompanionWakeupAction[]>
  markWakeupReady(): Promise<boolean>
  onMessage(callback: (payload: CompanionInboundMessage) => void): () => void
  onPairing(callback: (payload: CompanionPairingRequest) => void): () => void
  onOnline(callback: (payload: { socketId: string; clientId: string; displayName: string; vaultId: string | null }) => void): () => void
  onPermissions(callback: (payload: { shareStudySnippets: boolean }) => void): () => void
  onWakeup(callback: (payload: CompanionWakeupAction) => void): () => void
}
export interface DesktopBridge {
  loadVault(): Promise<VaultSnapshot>
  chooseVault(): Promise<VaultSnapshot | null>
  saveVault(files: Record<string, string>, revision: string): Promise<string>
  revealVault(): Promise<void>
  importAsset(fileName: string, bytes: Uint8Array): Promise<string>
  readAsset(relativePath: string): Promise<Uint8Array>
  exportMarkdown(title: string, markdown: string): Promise<boolean>
  copyText(text: string): Promise<boolean>
  replaceCopiedText(expected: string, replacement: string): Promise<boolean>
  copyImage(payload: AiImageInput): Promise<boolean>
  readClipboardText(): Promise<string>
  revealAsset(relativePath: string): Promise<boolean>
  onVaultChange(callback: () => void): () => void
  onBeforeClose(callback: () => Promise<void>): () => void
  aiChat: AiChatBridge
  ocr: DesktopOcrBridge
  updater: UpdaterBridge
  pdfWindow: PdfWindowBridge
  screenCapture: ScreenCaptureBridge
  companion: CompanionBridge
}
declare global {
  interface Window { desktop?: DesktopBridge }
}
