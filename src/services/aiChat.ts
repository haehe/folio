import { writeClipboardText } from '../utils/clipboard'

export const AI_CHAT_PROVIDERS = [
  { id: 'gemini', label: 'Gemini', url: 'https://gemini.google.com/app', mode: 'chrome-app', titleHint: 'Gemini' },
  { id: 'deepseek', label: 'DeepSeek', url: 'https://chat.deepseek.com', mode: 'embedded' },
  { id: 'chatgpt', label: 'ChatGPT', url: 'https://chatgpt.com', mode: 'embedded' },
] as const

export type AiChatProviderId = (typeof AI_CHAT_PROVIDERS)[number]['id']
export type AiChatProviderMode = (typeof AI_CHAT_PROVIDERS)[number]['mode']
export type AiChatTarget = 'app' | 'pdf'
export type AiChatAction = 'reload' | 'back' | 'focus' | 'open-external' | 'realign'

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

export type AiImagePayload =
  | string
  | Uint8Array
  | ArrayBuffer
  | number[]
  | {
      imageBytes?: Uint8Array | ArrayBuffer | number[]
      imageDataUrl?: string
    }

export interface AiChatBounds {
  x: number
  y: number
  width: number
  height: number
}

export const DEFAULT_AI_PROMPT_TEMPLATE =
  '请结合上下文解释以下来自《{doc}》第 {page} 页的内容，给出关键推导与直观理解：\n\n{text}'

const DEFAULT_AI_CHAT_CONFIG: AiChatConfig = {
  providerId: 'gemini',
  promptTemplate: DEFAULT_AI_PROMPT_TEMPLATE,
  panelWidth: 440,
  bridgePort: 17369,
  bridgeToken: '',
}
const CONFIG_KEY = 'folio.aiChat.config'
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

function clampPanelWidth(value: unknown): number {
  const width = Number(value)
  if (!Number.isFinite(width)) return DEFAULT_AI_CHAT_CONFIG.panelWidth
  return Math.max(320, Math.min(760, Math.round(width)))
}

function sanitizeAiChatConfig(raw: unknown): AiChatConfig {
  const input = raw && typeof raw === 'object' ? (raw as Partial<AiChatConfig>) : {}
  const providerId = AI_CHAT_PROVIDERS.some((provider) => provider.id === input.providerId)
    ? (input.providerId as AiChatProviderId)
    : DEFAULT_AI_CHAT_CONFIG.providerId
  return {
    providerId,
    promptTemplate:
      typeof input.promptTemplate === 'string' && input.promptTemplate.trim()
        ? input.promptTemplate.replace(/\r\n/g, '\n')
        : DEFAULT_AI_CHAT_CONFIG.promptTemplate,
    panelWidth: clampPanelWidth(input.panelWidth),
    bridgePort: Math.max(1024, Math.min(65535, Math.round(Number(input.bridgePort) || DEFAULT_AI_CHAT_CONFIG.bridgePort))),
    bridgeToken: typeof input.bridgeToken === 'string' ? input.bridgeToken.trim() : '',
  }
}

function providerUrlOf(providerId: AiChatProviderId): string {
  return getAiChatProvider(providerId).url
}

function normalizeImageBytes(input: unknown): Uint8Array | null {
  if (!input) return null
  if (input instanceof Uint8Array) return input.byteLength ? input : null
  if (input instanceof ArrayBuffer) return input.byteLength ? new Uint8Array(input) : null
  if (ArrayBuffer.isView(input)) {
    return input.byteLength ? new Uint8Array(input.buffer, input.byteOffset, input.byteLength) : null
  }
  if (Array.isArray(input)) {
    if (!input.length) return null
    const bytes = input.map((value) => Number(value))
    if (bytes.some((value) => !Number.isFinite(value) || value < 0 || value > 255)) return null
    return Uint8Array.from(bytes)
  }
  return null
}

function normalizeImageDataUrl(value: unknown): string {
  if (typeof value !== 'string') return ''
  const trimmed = value.trim()
  const match = /^data:(image\/[a-z0-9.+-]+);base64,([a-z0-9+/=\s]+)$/i.exec(trimmed)
  if (!match) return ''
  const mime = match[1].toLowerCase()
  const base64 = match[2].replace(/\s+/g, '')
  if (!base64) return ''
  return `data:${mime};base64,${base64}`
}

function bytesToDataUrl(bytes: Uint8Array): string {
  let binary = ''
  for (let index = 0; index < bytes.length; index += 0x8000) {
    binary += String.fromCharCode(...bytes.subarray(index, index + 0x8000))
  }
  return `data:image/png;base64,${btoa(binary)}`
}

function dataUrlToBlob(dataUrl: string): Blob | null {
  const match = /^data:(image\/[a-z0-9.+-]+);base64,([a-z0-9+/=\s]+)$/i.exec(dataUrl)
  if (!match) return null
  try {
    const bytes = Uint8Array.from(atob(match[2].replace(/\s+/g, '')), (char) => char.charCodeAt(0))
    return new Blob([bytes], { type: match[1].toLowerCase() })
  } catch {
    return null
  }
}

function normalizeDesktopImagePayload(payload: AiImagePayload): { imageBytes?: number[]; imageDataUrl?: string } | null {
  if (typeof payload === 'string') {
    const imageDataUrl = normalizeImageDataUrl(payload)
    return imageDataUrl ? { imageDataUrl } : null
  }
  const objectPayload = payload && typeof payload === 'object' && !ArrayBuffer.isView(payload) && !Array.isArray(payload) && !(payload instanceof ArrayBuffer)
    ? payload
    : null
  const imageDataUrl = normalizeImageDataUrl(objectPayload?.imageDataUrl)
  const imageBytes = normalizeImageBytes(objectPayload?.imageBytes ?? payload)
  if (!imageBytes && !imageDataUrl) return null
  return {
    ...(imageBytes ? { imageBytes: Array.from(imageBytes) } : {}),
    ...(imageDataUrl ? { imageDataUrl } : {}),
  }
}

export function getAiChatProvider(providerId: AiChatProviderId) {
  return AI_CHAT_PROVIDERS.find((provider) => provider.id === providerId) ?? AI_CHAT_PROVIDERS[0]
}

function desktopAiChat() {
  return window.desktop?.aiChat
}

export function isOpenableSourceUrl(value: string): boolean {
  try {
    const url = new URL(value)
    return url.protocol === 'https:' || url.protocol === 'http:' || url.protocol === 'file:'
  } catch {
    return false
  }
}

function readPreviewConfig(): AiChatConfig {
  try {
    return sanitizeAiChatConfig(JSON.parse(localStorage.getItem(CONFIG_KEY) || 'null'))
  } catch {
    return { ...DEFAULT_AI_CHAT_CONFIG }
  }
}

function writePreviewConfig(config: AiChatConfig): AiChatConfig {
  const next = sanitizeAiChatConfig(config)
  try {
    localStorage.setItem(CONFIG_KEY, JSON.stringify(next))
  } catch {
    /* ignore preview storage failures */
  }
  return next
}

export function formatAiPdfPrompt({
  template,
  docTitle,
  page,
  selectedText,
}: {
  template: string
  docTitle: string
  page: number
  selectedText: string
}): string {
  const base = typeof template === 'string' && template.trim() ? template : DEFAULT_AI_PROMPT_TEMPLATE
  return base
    .replace(/\{doc\}/g, docTitle || '未命名 PDF')
    .replace(/\{page\}/g, Number.isFinite(page) ? String(page) : '?')
    .replace(/\{text\}/g, selectedText || '')
}

export async function getAiChatConfig(): Promise<AiChatConfig> {
  const api = desktopAiChat()
  if (!api) return readPreviewConfig()
  try {
    return sanitizeAiChatConfig(await api.config())
  } catch {
    return { ...DEFAULT_AI_CHAT_CONFIG }
  }
}

export async function configureAiChat(patch: Partial<AiChatConfig>): Promise<AiChatConfig> {
  const api = desktopAiChat()
  if (!api) return writePreviewConfig({ ...readPreviewConfig(), ...patch })
  try {
    return sanitizeAiChatConfig(await api.configure(patch))
  } catch {
    return sanitizeAiChatConfig({ ...DEFAULT_AI_CHAT_CONFIG, ...patch })
  }
}

export async function openAiChat({
  target,
  providerId,
  bounds,
  promptText,
}: {
  target: AiChatTarget
  providerId?: AiChatProviderId
  bounds?: AiChatBounds
  promptText?: string
}): Promise<boolean> {
  const config = providerId ? sanitizeAiChatConfig({ ...readPreviewConfig(), providerId }) : await getAiChatConfig()
  const api = desktopAiChat()
  if (!api) {
    if (promptText) await writeClipboardText(promptText)
    window.open(providerUrlOf(config.providerId), '_blank', 'noopener,noreferrer')
    return true
  }
  try {
    return await api.open({ target, providerId: config.providerId, bounds })
  } catch {
    return false
  }
}

export async function setAiChatBounds(target: AiChatTarget, bounds: AiChatBounds): Promise<boolean> {
  const api = desktopAiChat()
  if (!api) return false
  try {
    return await api.setBounds({ target, bounds })
  } catch {
    return false
  }
}

export async function setAiChatVisible(target: AiChatTarget, visible: boolean): Promise<boolean> {
  const api = desktopAiChat()
  if (!api) return false
  try {
    return await api.setVisible({ target, visible })
  } catch {
    return false
  }
}

export async function closeAiChat(target: AiChatTarget): Promise<boolean> {
  const api = desktopAiChat()
  if (!api) return true
  try {
    return await api.close({ target })
  } catch {
    return false
  }
}

export async function runAiChatAction(target: AiChatTarget, action: AiChatAction): Promise<boolean> {
  const api = desktopAiChat()
  if (!api) {
    if (action === 'open-external') {
      const config = await getAiChatConfig()
      window.open(providerUrlOf(config.providerId), '_blank', 'noopener,noreferrer')
      return true
    }
    return false
  }
  try {
    return await api.action({ target, action })
  } catch {
    return false
  }
}

export async function getAiBridgeStatus(): Promise<AiBridgeStatus> {
  const api = desktopAiChat()
  if (!api?.bridgeStatus) return { ...DEFAULT_BRIDGE_STATUS }
  try {
    return { ...DEFAULT_BRIDGE_STATUS, ...(await api.bridgeStatus()) }
  } catch {
    return { ...DEFAULT_BRIDGE_STATUS }
  }
}

export async function regenerateAiBridgeToken(): Promise<AiBridgeStatus> {
  const api = desktopAiChat()
  if (!api?.regenerateBridgeToken) return { ...DEFAULT_BRIDGE_STATUS }
  try {
    return { ...DEFAULT_BRIDGE_STATUS, ...(await api.regenerateBridgeToken()) }
  } catch {
    return { ...DEFAULT_BRIDGE_STATUS }
  }
}

export async function setAiBridgeState(payload: AiBridgeWorkspaceState): Promise<AiBridgeWorkspaceState> {
  const api = desktopAiChat()
  if (!api?.setBridgeState) return { ...DEFAULT_BRIDGE_STATE }
  try {
    return { ...DEFAULT_BRIDGE_STATE, ...(await api.setBridgeState(payload)) }
  } catch {
    return { ...DEFAULT_BRIDGE_STATE }
  }
}

export async function revealAiExtensionDir(): Promise<boolean> {
  const api = desktopAiChat()
  if (!api?.revealExtensionDir) return false
  try {
    return await api.revealExtensionDir()
  } catch {
    return false
  }
}

export async function enqueueAiBridgeAsk(payload: AiBridgeAskPayload): Promise<boolean> {
  const api = desktopAiChat()
  if (!api?.enqueueBridgeAsk) return false
  try {
    const desktopPayload = normalizeDesktopImagePayload({ imageBytes: payload.imageBytes, imageDataUrl: payload.imageDataUrl })
    return Boolean(
      await api.enqueueBridgeAsk({
        ...payload,
        ...(desktopPayload ?? {}),
      }),
    )
  } catch (error) {
    console.error('enqueueAiBridgeAsk failed', error)
    return false
  }
}

export async function setAiBridgeContext(payload: { docTitle?: string; page?: number; pdfPath?: string }): Promise<boolean> {
  const api = desktopAiChat()
  if (!api?.setBridgeContext) return false
  try {
    return await api.setBridgeContext(payload)
  } catch {
    return false
  }
}

export function onAiBridgeClip(callback: (payload: AiBridgeClipPayload) => void): () => void {
  const api = desktopAiChat()
  if (!api?.onBridgeClip) return () => undefined
  return api.onBridgeClip(callback)
}

export function onAiBridgeStateCommand(callback: (payload: AiBridgeStateCommand) => void): () => void {
  const api = desktopAiChat()
  if (!api?.onBridgeStateCommand) return () => undefined
  return api.onBridgeStateCommand(callback)
}

export async function openExternalSource(value: string): Promise<boolean> {
  const api = desktopAiChat()
  if (api?.openExternalSource) {
    try {
      return await api.openExternalSource(value)
    } catch {
      return false
    }
  }
  try {
    const url = new URL(value)
    if (!isOpenableSourceUrl(url.toString()) || (url.protocol !== 'https:' && url.protocol !== 'http:')) return false
    window.open(url.toString(), '_blank', 'noopener,noreferrer')
    return true
  } catch {
    return false
  }
}

export async function copyImageToClipboard(payload: AiImagePayload): Promise<boolean> {
  const desktopPayload = normalizeDesktopImagePayload(payload)
  if (window.desktop?.copyImage) {
    try {
      if (desktopPayload && (await window.desktop.copyImage(desktopPayload))) return true
    } catch (error) {
      console.error('desktop copyImage failed', error)
    }
  }
  if (!navigator.clipboard?.write || typeof ClipboardItem === 'undefined') return false
  try {
    const imageDataUrl = desktopPayload?.imageDataUrl ?? ''
    const imageBytes = desktopPayload?.imageBytes ? Uint8Array.from(desktopPayload.imageBytes) : null
    const blob = imageDataUrl ? dataUrlToBlob(imageDataUrl) : imageBytes ? new Blob([imageBytes], { type: 'image/png' }) : null
    if (!blob) return false
    await navigator.clipboard.write([
      new ClipboardItem({
        [blob.type || 'image/png']: blob,
      }),
    ])
    return true
  } catch (error) {
    console.error('browser clipboard image write failed', error)
    return false
  }
}

export function buildAiImagePayload(input: { imageBytes?: Uint8Array | ArrayBuffer | number[]; imageDataUrl?: string }): {
  imageBytes?: Uint8Array
  imageDataUrl?: string
} {
  const imageBytes = normalizeImageBytes(input.imageBytes)
  const imageDataUrl = normalizeImageDataUrl(input.imageDataUrl) || (imageBytes ? bytesToDataUrl(imageBytes) : '')
  return {
    ...(imageBytes ? { imageBytes } : {}),
    ...(imageDataUrl ? { imageDataUrl } : {}),
  }
}

export async function readClipboardText(): Promise<string> {
  if (window.desktop?.readClipboardText) {
    try {
      return await window.desktop.readClipboardText()
    } catch {
      return ''
    }
  }
  if (!navigator.clipboard?.readText) return ''
  try {
    return await navigator.clipboard.readText()
  } catch {
    return ''
  }
}

export async function revealLocalAsset(relativePath: string): Promise<boolean> {
  if (!window.desktop?.revealAsset) return false
  try {
    return await window.desktop.revealAsset(relativePath)
  } catch {
    return false
  }
}
