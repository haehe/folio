import { useEffect, useRef, useState } from 'react'
import { PdfReader, type PdfPopoutState, type StreamClipMeta } from './PdfReader'
import type { SegmentDraft } from '../core'

/**
 * 独立 PDF 窗口入口（`chenxi://app/index.html?view=pdf`）：
 * 不启动 vault 轮询，跟随主窗口同步主题与状态，渲染全视口 `PdfReader`，
 * 划词/框选结果经 `pdf-window-clip` 回传主窗口，「合并回主软件」经 `pdf-window-dock` 收回侧栏。
 */
export function PdfPopoutApp() {
  const [state, setState] = useState<PdfPopoutState>({})
  const stateRef = useRef(state)
  stateRef.current = state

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

  function sync(patch: PdfPopoutState) {
    setState((prev) => ({ ...prev, ...patch }))
    void window.desktop?.pdfWindow.state(patch)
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
      />
    </div>
  )
}
