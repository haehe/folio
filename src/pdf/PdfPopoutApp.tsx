import { useEffect, useRef, useState } from 'react'
import { PdfReader, type PdfAiRegionPayload, type PdfAiTextPayload, type PdfPopoutState, type StreamClipMeta } from './PdfReader'
import { AiChatSidebar } from './AiChatSidebar'
import type { SegmentDraft, Source } from '../core'
import {
  configureAiChat,
  DEFAULT_AI_PROMPT_TEMPLATE,
  enqueueAiBridgeAsk,
  formatAiPdfPrompt,
  getAiChatConfig,
  getAiChatProvider,
  openAiChat,
  setAiBridgeContext,
  type AiChatConfig,
} from '../services/aiChat'
import { writeClipboardText } from '../utils/clipboard'

/**
 * 独立 PDF 窗口入口（`chenxi://app/index.html?view=pdf`）：
 * 不启动 vault 轮询，跟随主窗口同步主题与状态，渲染全视口 `PdfReader`，
 * 划词/框选结果经 `pdf-window-clip` 回传主窗口，「合并回主软件」经 `pdf-window-dock` 收回侧栏。
 */
export function PdfPopoutApp() {
  const [state, setState] = useState<PdfPopoutState>({})
  const [aiChatOpen, setAiChatOpen] = useState(false)
  const [aiChatHint, setAiChatHint] = useState('')
  const [aiChatFocusKey, setAiChatFocusKey] = useState(0)
  const [aiChatConfig, setAiChatConfig] = useState<AiChatConfig>({
    providerId: 'gemini',
    promptTemplate: DEFAULT_AI_PROMPT_TEMPLATE,
    panelWidth: 440,
    bridgePort: 17369,
    bridgeToken: '',
  })
  const [aiChatContext, setAiChatContext] = useState<Source | undefined>()
  const stateRef = useRef(state)
  stateRef.current = state
  const aiProvider = getAiChatProvider(aiChatConfig.providerId)
  const useCompactAiBar = Boolean(window.desktop?.aiChat) && aiProvider.mode === 'chrome-app'

  function defaultAiHint() {
    return useCompactAiBar
      ? 'Chrome 伴读扩展已就绪，可继续把提示词或截图发往 Gemini'
      : '已复制到剪贴板，在下方输入框按 Ctrl+V 即可提问'
  }

  function copiedAiHint() {
    return useCompactAiBar ? '已发往 Chrome 伴读扩展，可直接点击填入提示词' : '已复制选区，按 Ctrl+V 提问'
  }

  useEffect(() => {
    let disposed = false
    void getAiChatConfig().then((config) => {
      if (!disposed) setAiChatConfig(config)
    })
    return () => {
      disposed = true
    }
  }, [])

  useEffect(() => {
    const d = window.desktop
    if (!d) return
    const apply = (patch: PdfPopoutState) => {
      setState((prev) => ({ ...prev, ...patch }))
      if (patch.theme) document.documentElement.dataset.theme = patch.theme
    }
    const offOpen = d.pdfWindow.onOpen((s) => {
      if (s) apply(s)
    })
    const offSync = d.pdfWindow.onSync((p) => apply(p))
    void d.pdfWindow.ready()
    return () => {
      offOpen()
      offSync()
    }
  }, [])

  useEffect(() => {
    document.documentElement.dataset.theme = state.theme || 'light'
  }, [state.theme])

  useEffect(() => {
    if (!state.source?.path || state.source.type !== 'pdf') return
    void setAiBridgeContext({
      docTitle: state.source.label || state.source.path.split('/').pop() || '论文原文',
      page: state.source.page,
      pdfPath: state.source.path,
    })
  }, [state.source?.label, state.source?.page, state.source?.path, state.source?.type])

  function sync(patch: PdfPopoutState) {
    setState((prev) => ({ ...prev, ...patch }))
    void window.desktop?.pdfWindow.state(patch)
  }

  async function handleAiChatConfigure(patch: Partial<AiChatConfig>) {
    const next = await configureAiChat(patch)
    setAiChatConfig(next)
    return next
  }

  async function focusAiChat(hint: string, context: Source, promptText?: string) {
    setAiChatContext(context)
    setAiChatHint(hint)
    if (!window.desktop?.aiChat) {
      await openAiChat({ target: 'pdf', providerId: aiChatConfig.providerId, promptText })
      setAiChatOpen(true)
      return
    }
    setAiChatOpen(true)
    setAiChatFocusKey((value) => value + 1)
  }

  async function askAiText(payload: PdfAiTextPayload) {
    const docTitle = payload.source.label || payload.source.path.split('/').pop() || '论文原文'
    const prompt = formatAiPdfPrompt({
      template: aiChatConfig.promptTemplate,
      docTitle,
      page: payload.page,
      selectedText: payload.selectedText,
    })
    await writeClipboardText(prompt)
    await setAiBridgeContext({ docTitle, page: payload.page, pdfPath: payload.source.path })
    await enqueueAiBridgeAsk({
      kind: 'text',
      prompt,
      text: payload.selectedText,
      docTitle,
      page: payload.page,
      pdfPath: payload.source.path,
    })
    await focusAiChat(copiedAiHint(), { ...payload.source, page: payload.page, rect: undefined }, prompt)
  }

  async function askAiRegion(payload: PdfAiRegionPayload) {
    const docTitle = payload.source.label || payload.source.path.split('/').pop() || '论文原文'
    const prompt = `请结合《${docTitle}》第 ${payload.page} 页这张截图，解释其中的公式或图表，并给出关键结论。`
    await setAiBridgeContext({ docTitle, page: payload.page, pdfPath: payload.source.path })
    await enqueueAiBridgeAsk({
      kind: 'image',
      prompt,
      imageBytes: payload.imageBytes,
      imageDataUrl: payload.imageDataUrl,
      docTitle,
      page: payload.page,
      pdfPath: payload.source.path,
    })
    await focusAiChat(
      payload.copied
        ? useCompactAiBar
          ? '已发往 Chrome 伴读扩展并复制截图到剪贴板'
          : '已复制高清截图，按 Ctrl+V 粘贴提问'
        : useCompactAiBar
          ? '已发往 Chrome 伴读扩展；若图片未自动挂载，请按 Ctrl+V 粘贴截图'
          : '截图已准备好，请手动上传或粘贴后再提问',
      { ...payload.source, page: payload.page },
    )
  }

  function saveClipboardNote(text: string) {
    void window.desktop?.pdfWindow.clip({
      kind: 'ai-note',
      text,
      source: aiChatContext ?? stateRef.current.source,
      streamEnabled: Boolean(stateRef.current.streamEnabled),
    })
  }

  function handleClip(draft: SegmentDraft, meta: StreamClipMeta, streaming: boolean) {
    void window.desktop?.pdfWindow.clip({
      draft,
      meta,
      streaming,
      cropMode: stateRef.current.cropMode ?? 'formula',
    })
  }

  function dock() {
    void window.desktop?.pdfWindow.dock(stateRef.current)
  }

  return (
    <div className="pdf-popout-shell">
      <PdfReader
        isDetached
        source={state.source}
        viewMode={state.viewMode}
        zoom={state.zoom}
        cropInsetEnabled={state.cropInsetEnabled ?? true}
        pdfStreamSession={{ enabled: Boolean(state.streamEnabled), lastSnappedPlacementId: null }}
        onDock={dock}
        onClose={dock}
        onSourceChange={(source) => sync({ source })}
        onStreamSessionChange={(session) => sync({ streamEnabled: session.enabled })}
        onViewModeChange={(mode) => sync({ viewMode: mode })}
        onStateChange={(patch) => sync(patch)}
        onClip={(draft, meta) => handleClip(draft, meta ?? {}, false)}
        onStreamClip={(draft, meta) => handleClip(draft, meta, true)}
        aiChatOpen={aiChatOpen}
        aiChatBar={
          useCompactAiBar ? (
            <AiChatSidebar
              target="pdf"
              variant="compact"
              open={aiChatOpen}
              config={aiChatConfig}
              currentSource={aiChatContext ?? state.source}
              hint={aiChatHint}
              focusKey={aiChatFocusKey}
              onClose={() => setAiChatOpen(false)}
              onConfigure={handleAiChatConfigure}
              onSaveNote={saveClipboardNote}
            />
          ) : null
        }
        onToggleAiChat={() => {
          setAiChatOpen((value) => !value)
          setAiChatFocusKey((value) => value + 1)
          setAiChatHint(defaultAiHint())
        }}
        onAskAiText={(payload) => {
          void askAiText(payload)
        }}
        onAskAiRegion={(payload) => {
          void askAiRegion(payload)
        }}
      />
      {(!window.desktop?.aiChat || aiProvider.mode === 'embedded') && (
        <AiChatSidebar
          target="pdf"
          open={aiChatOpen}
          variant="sidebar"
          config={aiChatConfig}
          currentSource={aiChatContext ?? state.source}
          hint={aiChatHint}
          focusKey={aiChatFocusKey}
          onClose={() => setAiChatOpen(false)}
          onConfigure={handleAiChatConfigure}
          onSaveNote={saveClipboardNote}
        />
      )}
    </div>
  )
}
