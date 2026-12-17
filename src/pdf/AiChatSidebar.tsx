import { useEffect, useRef, useState } from 'react'
import { ExternalLink, RefreshCw, ArrowLeft, Sparkles, X } from 'lucide-react'
import type { Source } from '../core'
import {
  AI_CHAT_PROVIDERS,
  getAiChatProvider,
  openAiChat,
  revealAiExtensionDir,
  setAiChatBounds,
  setAiBridgeContext,
  setAiChatVisible,
  closeAiChat,
  runAiChatAction,
  revealLocalAsset,
  readClipboardText,
  type AiChatConfig,
  type AiChatProviderId,
  type AiChatTarget,
} from '../services/aiChat'

interface Props {
  target: AiChatTarget
  open: boolean
  config: AiChatConfig
  variant?: 'sidebar' | 'compact'
  suspended?: boolean
  currentSource?: Source
  hint?: string
  focusKey?: number
  onClose: () => void
  onConfigure: (patch: Partial<AiChatConfig>) => Promise<AiChatConfig> | void
  onSaveNote: (text: string) => void
}

const MIN_WIDTH = 320
const MAX_WIDTH = 760

function clampWidth(value: number): number {
  return Math.max(MIN_WIDTH, Math.min(MAX_WIDTH, Math.round(value)))
}

export function AiChatSidebar({
  target,
  open,
  config,
  variant = 'sidebar',
  suspended = false,
  currentSource,
  hint,
  focusKey = 0,
  onClose,
  onConfigure,
  onSaveNote,
}: Props) {
  const slotRef = useRef<HTMLDivElement>(null)
  const widthRef = useRef(config.panelWidth)
  const [width, setWidth] = useState(config.panelWidth)
  const [status, setStatus] = useState('')
  const desktopMode = Boolean(window.desktop?.aiChat)
  const provider = getAiChatProvider(config.providerId)
  const chromeAppMode = desktopMode && provider.mode === 'chrome-app'
  const compact = variant === 'compact'

  useEffect(() => {
    setWidth(config.panelWidth)
    widthRef.current = config.panelWidth
  }, [config.panelWidth])

  useEffect(() => {
    if (!hint) return
    setStatus(hint)
  }, [hint])

  useEffect(() => {
    if (!currentSource?.path || currentSource.type !== 'pdf') return
    void setAiBridgeContext({
      docTitle: currentSource.label || currentSource.path.split('/').pop() || '论文原文',
      page: currentSource.page,
      pdfPath: currentSource.path,
    })
  }, [currentSource?.label, currentSource?.page, currentSource?.path, currentSource?.type])

  useEffect(() => {
    if (!open) {
      void closeAiChat(target)
      return
    }
    if (chromeAppMode) {
      void openAiChat({ target, providerId: config.providerId })
      return
    }
    const slot = slotRef.current
    if (!slot || !desktopMode) return
    const rect = slot.getBoundingClientRect()
    void openAiChat({
      target,
      providerId: config.providerId,
      bounds: {
        x: Math.round(rect.left),
        y: Math.round(rect.top),
        width: Math.round(rect.width),
        height: Math.round(rect.height),
      },
    })
  }, [chromeAppMode, config.providerId, desktopMode, open, target])

  useEffect(() => {
    if (!open || !desktopMode || chromeAppMode) return
    const syncBounds = () => {
      const slot = slotRef.current
      if (!slot) return
      const rect = slot.getBoundingClientRect()
      const bounds = {
        x: Math.round(rect.left),
        y: Math.round(rect.top),
        width: Math.max(1, Math.round(rect.width)),
        height: Math.max(1, Math.round(rect.height)),
      }
      void setAiChatBounds(target, bounds)
    }
    const slot = slotRef.current
    if (!slot) return
    const observer = new ResizeObserver(() => syncBounds())
    observer.observe(slot)
    window.addEventListener('resize', syncBounds)
    syncBounds()
    return () => {
      observer.disconnect()
      window.removeEventListener('resize', syncBounds)
    }
  }, [chromeAppMode, desktopMode, open, target, width])

  useEffect(() => {
    if (!desktopMode || chromeAppMode) return
    if (!open || suspended) {
      void setAiChatVisible(target, false)
      return
    }
    const slot = slotRef.current
    if (!slot) return
    const rect = slot.getBoundingClientRect()
    void setAiChatBounds(target, {
      x: Math.round(rect.left),
      y: Math.round(rect.top),
      width: Math.max(1, Math.round(rect.width)),
      height: Math.max(1, Math.round(rect.height)),
    }).then(() => setAiChatVisible(target, true))
  }, [chromeAppMode, desktopMode, open, suspended, target, width])

  useEffect(() => {
    if (!desktopMode || !open || suspended || !focusKey) return
    void runAiChatAction(target, 'focus')
  }, [desktopMode, focusKey, open, suspended, target])

  if (!open) return null

  async function handleProvider(providerId: AiChatProviderId) {
    await onConfigure({ providerId })
    const nextProvider = getAiChatProvider(providerId)
    setStatus(
      nextProvider.mode === 'chrome-app'
        ? `已切换到 ${nextProvider.label}，Chrome 伴读扩展已接管填入流程`
        : `已切换到 ${nextProvider.label}，可继续提问`,
    )
  }

  async function handleRevealPdf() {
    if (!currentSource?.path) return
    const ok = await revealLocalAsset(currentSource.path)
    setStatus(ok ? '已定位到本地 PDF，可直接拖入网页上传' : '当前预览环境无法定位本地 PDF')
  }

  async function handleSaveClipboardNote() {
    const text = (await readClipboardText()).trim()
    if (!text) {
      setStatus('剪贴板里还没有可保存的文字答案')
      return
    }
    onSaveNote(text)
    setStatus('已将剪贴板内容保存为带 PDF 来源的笔记卡片')
  }

  async function handleRevealExtension() {
    const ok = await revealAiExtensionDir()
    setStatus(ok ? '已打开扩展目录，可在 Chrome 开发者模式中加载已解压扩展' : '未找到扩展目录')
  }

  if (compact) {
    return (
      <div className="en-reader-ai-bar" aria-label="AI 伴读控制条">
        <div className="en-reader-ai-row">
          <div className="ai-chat-provider-tabs compact">
            {AI_CHAT_PROVIDERS.map((item) => (
              <button
                key={item.id}
                type="button"
                className={item.id === config.providerId ? 'on' : ''}
                onClick={() => void handleProvider(item.id)}
              >
                {item.label}
              </button>
              ))}
            </div>
          <button type="button" className="ai-chat-text-btn" onClick={() => void openAiChat({ target, providerId: 'gemini' })}>
            打开 Gemini
          </button>
          <button type="button" className="ai-chat-text-btn" onClick={() => void handleRevealExtension()}>
            扩展目录
          </button>
          <button type="button" className="ai-chat-text-btn" onClick={onClose}>
            关闭
          </button>
        </div>
      </div>
    )
  }

  return (
    <aside className="ai-chat-sidebar" style={{ width }} aria-label="AI 伴读侧栏">
      <div
        className="ai-chat-resize-handle"
        onPointerDown={(event) => {
          const startX = event.clientX
          const startWidth = width
          const pointerId = event.pointerId
          const targetNode = event.currentTarget
          targetNode.setPointerCapture(pointerId)
          const onMove = (moveEvent: PointerEvent) => {
            const nextWidth = clampWidth(startWidth - (moveEvent.clientX - startX))
            widthRef.current = nextWidth
            setWidth(nextWidth)
          }
          const onUp = () => {
            targetNode.releasePointerCapture(pointerId)
            targetNode.removeEventListener('pointermove', onMove)
            targetNode.removeEventListener('pointerup', onUp)
            targetNode.removeEventListener('pointercancel', onUp)
            if (widthRef.current !== config.panelWidth) void onConfigure({ panelWidth: widthRef.current })
          }
          targetNode.addEventListener('pointermove', onMove)
          targetNode.addEventListener('pointerup', onUp)
          targetNode.addEventListener('pointercancel', onUp)
        }}
      />
      <header className="ai-chat-head">
        <div className="ai-chat-provider-tabs">
          {AI_CHAT_PROVIDERS.map((provider) => (
            <button
              key={provider.id}
              type="button"
              className={provider.id === config.providerId ? 'on' : ''}
              onClick={() => void handleProvider(provider.id)}
            >
              {provider.label}
            </button>
          ))}
        </div>
        <div className="ai-chat-actions">
          <button type="button" className="en-icon" title="返回" onClick={() => void runAiChatAction(target, 'back')}>
            <ArrowLeft size={14} />
          </button>
          <button type="button" className="en-icon" title="刷新" onClick={() => void runAiChatAction(target, 'reload')}>
            <RefreshCw size={14} />
          </button>
          <button type="button" className="ai-chat-text-btn" disabled={!currentSource?.path} onClick={() => void handleRevealPdf()}>
            定位 PDF
          </button>
          <button type="button" className="ai-chat-text-btn" onClick={() => void handleSaveClipboardNote()}>
            剪贴板存笔记
          </button>
          <button type="button" className="en-icon" title="在浏览器中打开" onClick={() => void runAiChatAction(target, 'open-external')}>
            <ExternalLink size={14} />
          </button>
          <button type="button" className="en-icon" title="关闭 AI 侧栏" onClick={onClose}>
            <X size={15} />
          </button>
        </div>
      </header>
      <div className="ai-chat-hint" role="status">
        <Sparkles size={14} />
        <span>{status || '已复制到剪贴板，在下方输入框按 Ctrl+V 即可提问'}</span>
      </div>
      {desktopMode ? (
        <div ref={slotRef} className="ai-chat-viewport" />
      ) : (
        <div className="ai-chat-fallback">
          <p>Web 预览不会内嵌网页登录态。点击下方按钮即可在新标签页打开 AI 站点，提示词会优先写入剪贴板。</p>
          <div className="ai-chat-fallback-grid">
            {AI_CHAT_PROVIDERS.map((provider) => (
              <button
                key={provider.id}
                type="button"
                className={provider.id === config.providerId ? 'on' : ''}
                onClick={() => void openAiChat({ target, providerId: provider.id })}
              >
                {provider.label}
              </button>
            ))}
          </div>
        </div>
      )}
    </aside>
  )
}
