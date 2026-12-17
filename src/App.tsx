import { useFormulaOcr } from './services/useFormulaOcr'
import { Icon, Brand } from './folio/Icon'
import { PageBar } from './ui/PageBar'
import { readOption as stored, remember as keep, readTheme, saveTheme } from './services/preferences'
import {
  isOpenableSourceUrl,
  onAiBridgeClip,
  onAiBridgeConceptRequest,
  onAiBridgeStateCommand,
  respondAiBridgeConceptRequest,
  setAiBridgeState,
  type AiBridgeClipPayload,
} from './services/aiChat'
import {
  ArrowLeft,
  Check,
  ChevronRight,
  Download,
  FileText,
  FolderOpen,
  GitBranch,
  HardDrive,
  Keyboard,
  Layers2,
  LayoutDashboard,
  Link2,
  ListFilter,
  Moon,
  PanelLeft,
  PanelLeftOpen,
  Plus,
  Settings,
  Sparkles,
  Sun,
  Trash2,
  X,
} from 'lucide-react'
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type ChangeEvent, type ReactNode } from 'react'
import {
  addDocument,
  addRowLink,
  addSegment,
  addSegmentWithFormula,
  alignParallelBlockPositions,
  appendStreamClip,
  applyCanvasPositions,
  assignPlacementToFrame,
  clampRowRefContextLines,
  conceptSheets,
  createCanvasFrame,
  DEFAULT_ROW_REF_CONTEXT_LINES,
  detach,
  documentDeleteImpact,
  editDocument,
  editSegment,
  ensureConceptSheet,
  exportMarkdown,
  getDocument,
  handleConceptApiRequest,
  exportWorkspaceBundleWithAssets,
  collectWorkspaceAssetPaths,
  findLineIndex,
  localReflow,
  locateFormulaLine,
  magnetize,
  mergeWorkspaces,
  moveGroup,
  namedConcepts,
  parseConceptLink,
  parseWorkspaceBundle,
  plugins,
  promoteFormulaAttachment,
  referenceConcept,
  referenceSegment,
  renameConceptDocument,
  searchConceptCandidates,
  setPlacementKnowledgeStaged,
  removeCanvasFrame,
  removeCanvasLink,
  removeConceptSheet,
  removeDocument,
  removePlacement,
  removeRowLink,
  remapWorkspaceAssetPaths,
  renameConceptSheet,
  revertFormulaAttachment,
  restoreCanvasFrames,
  slicePatch,
  togglePlacementCollapse,
  togglePlacementDerivationBlock,
  updateCanvasFrame,
  updateCanvasLink,
  updatePlacement,
  updatePlacementScatterPositions,
  upsertCanvasLink,
  type ConceptApiRequest,
  type DocumentKind,
  type CanvasFrame,
  type FormulaAttachmentSource,
  type NoteDocument,
  type Placement,
  type Position,
  type Segment,
  type SegmentDraft,
  type Source,
  type Workspace,
  type WorkspaceBundle,
} from './core'
import {
  WritingDrawer,
  MarkdownContent,
  type ConceptPreviewResolver,
  type FormulaRenderProps,
} from './editor'
import { DerivationSettingsModal } from './editor/DerivationSettingsModal'
import { PdfReader, type PdfPopoutState, type PdfViewMode, type StreamClipMeta } from './pdf/PdfReader'
import { processCapturedImageDataUrl } from './services/screenCapture'
import { change, download, downloadFile, flush, openVault, reload, useVault } from './services/vault'
import {
  cancelFormulaModelDownload,
  chooseFormulaModelDir,
  configureFormulaOcr,
  downloadFormulaModel,
  formulaOcrStatus,
  onFormulaDownloadProgress,
  type FormulaOcrDownloadProgress,
  type FormulaOcrStatus,
} from './services/formulaOcr'
import { importAsset, notifyAssetsChanged, readAsset } from './services/assets'
import { Canvas, type CanvasMode } from './ui/Canvas'
import { ConceptPage } from './ui/ConceptPage'
import { Concepts, ConceptSources, PluginPanel, Reading, SearchPanel, Timeline } from './ui/Panels'
import { Companion, CompanionSettingsPanel, PairingBanner } from './ui/Companion'
import { PageMenu } from './ui/Manuscript'
import { Dialog, IconButton, types } from './ui/common'
import { SettingsModal, type CategoryId } from './ui/SettingsModal'
import { APP_VERSION, CHANGELOG, unseenChangelog, type ChangelogEntry } from './core/changelog'
import { clampFontSize, DEFAULT_FONT_SIZE, fontScaleOf } from './core/fontSize'
import { usePdfClipboard } from './services/usePdfClipboard'
import { companionOnline, pushContextSnippet, truncateForSnippet } from './services/companion'
import { useCompanionSync } from './services/useCompanionSync'
import { clampCanvasSpacing, DEFAULT_CANVAS_SPACING } from './core/canvasSpacing'
import {
  checkForUpdates,
  configureUpdater,
  downloadUpdate,
  installUpdate,
  onUpdaterState,
  openReleasePage,
  updaterStatus,
  type UpdaterState,
} from './services/updater'
import './paper.css'
import './manuscript.css'

type Mode = 'canvas' | 'read' | 'history'
type NavEntry = { segmentId: string; placementId?: string }
type Drawer =
  | { kind: 'search' | 'timeline' }
  | {
      kind: 'inspect'
      segmentId: string
      placementId?: string
      autoFocusBody?: boolean
      sessionKey?: string
      stack?: NavEntry[]
      flashLine?: number
    }
  | {
      kind: 'new'
      key: string
      pos?: Position
      draft: Partial<SegmentDraft>
      stack?: NavEntry[]
      formulaAttachment?: { source: FormulaAttachmentSource; cropAsset: string; attachmentId: string }
    }
  | { kind: 'plugin'; id: string }
  | { kind: 'companion'; tab?: 'pomodoro' | 'schedule' | 'flashcard'; deckId?: string }

function aiNoteTitle(text: string): string {
  const firstLine = text
    .replace(/\r\n/g, '\n')
    .split('\n')
    .map((line) => line.replace(/^#+\s*/, '').trim())
    .find(Boolean)
  return (firstLine || 'AI 笔记').slice(0, 24)
}

function buildAiBridgeNoteBody(clip: AiBridgeClipPayload): string {
  const content = (clip.markdown || clip.text).trim()
  const meta = [clip.provider.trim(), clip.sourceUrl.trim()].filter(Boolean).join(' · ')
  if (!meta) return content
  return `> ${meta}\n\n${content}`
}

function parseWebSourceUrl(value: string): URL | null {
  if (!value.trim()) return null
  try {
    const url = new URL(value)
    if (isOpenableSourceUrl(url.toString())) return url
  } catch {
    /* ignore */
  }
  return null
}

function webSourceOf(url: URL, title: string, page?: number | null): Source {
  return {
    type: 'web',
    path: url.toString(),
    label: title.trim() || url.hostname || url.toString(),
    ...(page && page > 0 ? { page } : {}),
  }
}

function sourceUrlWithPage(source: Source): string {
  const url = new URL(source.path)
  if (source.page && !url.hash) url.hash = `page=${source.page}`
  return url.toString()
}

function aiBridgeImageTitle(clip: AiBridgeClipPayload): string {
  const prefix = clip.cropMode === 'chart' ? '图表' : '公式'
  const detail = clip.title.trim() || (clip.page ? `第 ${clip.page} 页` : clip.provider.trim() || 'Chrome 伴读')
  return `${prefix} · ${detail}`
}

const modeInfo = [
  { id: 'canvas', label: '碎片画布', icon: LayoutDashboard },
  { id: 'read', label: '连贯文档', icon: FileText },
  { id: 'history', label: '思维回溯', icon: GitBranch },
] as const

function DocForm({
  initial,
  kind,
  close,
  save,
}: {
  initial?: NoteDocument
  kind: DocumentKind
  close: () => void
  save: (t: string, d: string) => void
}) {
  const [title, setTitle] = useState(initial?.title || ''),
    [desc, setDesc] = useState(initial?.description || '')
  return (
    <Dialog title={initial ? '文档信息' : kind === 'concept' ? '新建概念' : '新建文档'} close={close}>
      <form
        className="form-root"
        onSubmit={(e) => {
          e.preventDefault()
          if (title.trim()) save(title.trim(), desc.trim())
        }}
      >
        <label>
          {kind === 'concept' ? '概念名称' : '文档名称'}
          <input
            autoFocus
            required
            value={title}
            onChange={(e) => setTitle(e.target.value)}
            placeholder="为这次研究取个名字"
          />
        </label>
        <label>
          文档说明
          <textarea
            value={desc}
            onChange={(e) => setDesc(e.target.value)}
            placeholder="研究主题、文献题名或来源（选填）"
          />
        </label>
        <div className="actions">
          <button className="btn" type="button" onClick={close}>
            取消
          </button>
          <button className="btn primary" disabled={!title.trim()}>
            {initial ? '保存' : '创建'}
          </button>
        </div>
      </form>
    </Dialog>
  )
}
function PdfFloatingPanel({
  title,
  onDock,
  children,
}: {
  title: string
  onDock: () => void
  children: ReactNode
}) {
  const ref = useRef<HTMLDivElement>(null)
  const drag = useRef<{ x: number; y: number; left: number; top: number } | null>(null)
  return (
    <div
      ref={ref}
      className="en-reader-floating"
      style={{ left: 'max(16px, calc(100vw - 500px))', top: '12vh' }}
    >
      <div
        className="en-reader-float-head"
        onPointerDown={(e) => {
          if ((e.target as HTMLElement).closest('button')) return
          const el = ref.current
          if (!el) return
          e.currentTarget.setPointerCapture(e.pointerId)
          const rect = el.getBoundingClientRect()
          drag.current = { x: e.clientX, y: e.clientY, left: rect.left, top: rect.top }
        }}
        onPointerMove={(e) => {
          const el = ref.current
          const d = drag.current
          if (!el || !d) return
          el.style.left = Math.max(0, Math.min(innerWidth - el.offsetWidth, d.left + e.clientX - d.x)) + 'px'
          el.style.top = Math.max(0, Math.min(innerHeight - el.offsetHeight, d.top + e.clientY - d.y)) + 'px'
        }}
        onPointerUp={() => {
          drag.current = null
        }}
        onPointerCancel={() => {
          drag.current = null
        }}
      >
        <b>{title}</b>
        <button type="button" onClick={onDock}>
          合并回侧栏
        </button>
      </div>
      {children}
    </div>
  )
}
export function App() {
  const vault = useVault()
  if (!vault.ws)
    return (
      <div className="boot" role="status">
        <Brand />
        <h2>拾序 Folio</h2>
        <p>{vault.message || '正在打开本地笔记库…'}</p>
        {vault.status === 'error' && (
          <button className="btn" onClick={() => void reload()}>
            重新读取
          </button>
        )}
      </div>
    )
  return (
    <Workbench
      loaded={vault.loaded}
      key={vault.path}
      ws={vault.ws}
      status={vault.status}
      path={vault.path}
      message={vault.message}
    />
  )
}
function Workbench({
  loaded,
  ws,
  status,
  path,
  message,
}: {
  loaded: number
  ws: Workspace
  status: string
  path: string
  message: string
}) {
  // Desktop keeps the registered app URL and carries this same intent in its fragment.
  // Only the first vault receives it. Switching libraries must not reopen a stale editor.
  const [notes, setNotes] = useState(true)
  const [focusPage, setFocusPage] = useState(false)
  const [entry, setEntry] = useState(() => {
    const params = new URLSearchParams(window.location.search || window.location.hash.slice(1))
    const advanced = params.get('view') === 'advanced'
    const panel = advanced && loaded === 1 ? params.get('panel') : null
    const id = params.get('segment')
    const segment = (panel === 'editor' || panel === 'derive') && id && Object.hasOwn(ws.segments, id) ? ws.segments[id] : undefined
    const tab = params.get('tab')
    const pdf = panel === 'float' && id && Object.hasOwn(ws.segments, id) ? ws.segments[id].source : undefined
    return { advanced, panel, segment, pdf, placement: params.get('placement'), tab, deckId: params.get('deck') ?? undefined }
  })
  const [current, setCurrent] = useState(() => {
    const active = stored('current.' + path, ws.documents[0]?.id || '')
    const target = entry.segment
    if (
      !target ||
      ws.documents.find((item) => item.id === active)?.items.some((p) => p.segmentId === target.id)
    )
      return active
    return target.documentId
  })
  const doc = ws.documents.find((d) => d.id === current) || ws.documents[0]
  const [mode, setMode] = useState<Mode>(() =>
    entry.panel === 'read'
      ? 'read'
      : entry.panel === 'canvas' || entry.panel === 'editor' || entry.panel === 'derive' || entry.panel === 'float'
        ? 'canvas'
        : stored('mode.' + path + doc?.id, doc?.id === 'transformer' ? 'canvas' : 'read'),
  )
  const [canvasMode, setCanvasMode] = useState<CanvasMode>(() =>
    (stored('canvasMode.' + path + doc?.id, 'knowledge') as CanvasMode) === 'scatter' ? 'scatter' : 'knowledge',
  )
  useEffect(() => {
    setCanvasMode(
      (stored('canvasMode.' + path + doc?.id, 'knowledge') as CanvasMode) === 'scatter' ? 'scatter' : 'knowledge',
    )
  }, [doc?.id, path])
  const [hub, setHub] = useState(entry.panel === 'concepts'),
    [collapsed, setCollapsed] = useState(() => localStorage.getItem('folio.sidebarCollapsed') === '1'),
    [pdf, setPdf] = useState(false)
  const [pdfFloating, setPdfFloating] = useState(entry.panel === 'float' && !window.desktop)
  const [pdfDetached, setPdfDetached] = useState(false)
  const [pdfViewMode, setPdfViewMode] = useState<PdfViewMode>(() => stored('pdfViewMode', 'continuous'))
  const [cropInsetEnabled, setCropInsetEnabled] = useState(() => stored('cropInsetEnabled', true))
  const pdfStateRef = useRef<PdfPopoutState>({})
  useEffect(() => {
    localStorage.setItem('folio.sidebarCollapsed', collapsed ? '1' : '0')
  }, [collapsed])
  const isConcept = !hub && doc.kind === 'concept'
  const manuscript = !hub && !isConcept && mode === 'read'
  const quiet = manuscript && focusPage
  const [drawer, setDrawer] = useState<Drawer | undefined>(() => {
      if (entry.panel === 'companion')
        return {
          kind: 'companion',
          tab: entry.tab === 'schedule' || entry.tab === 'flashcard' ? entry.tab : undefined,
          deckId: entry.deckId,
        }
      if (entry.segment)
        return {
          kind: 'inspect',
          segmentId: entry.segment.id,
          placementId: doc?.items.find((p) => p.id === entry.placement && p.segmentId === entry.segment?.id)?.id
            ?? doc?.items.find((p) => p.segmentId === entry.segment?.id)?.id,
          autoFocusBody: true,
          stack: [],
        }
    }),
    [query, setQuery] = useState('')
  const [tag, setTag] = useState(''),
    [kind, setKind] = useState(''),
    [frameFilter, setFrameFilter] = useState(''),
    [filterOpen, setFilterOpen] = useState(false)
  const [modal, setModal] = useState<
    | 'settings'
    | 'library'
    | 'shortcuts'
    | 'doc'
    | 'concept'
    | 'rename'
    | 'reload'
    | 'derivation'
    | 'changelog'
    | 'delete-doc'
    | 'whats-new'
    | undefined
  >(() => (entry.panel === 'settings' || entry.panel === 'library' ? entry.panel : undefined))
  const [returning, setReturning] = useState(false)
  const [notice, setNotice] = useState('')
  const [settingsCategory, setSettingsCategory] = useState<CategoryId | undefined>()
  const [theme, setTheme] = useState(readTheme),
    [fav, setFav] = useState<string[]>(() => stored('stars.' + path, [])),
    [fontSize, setFontSize] = useState(() => clampFontSize(stored('fontSize', DEFAULT_FONT_SIZE)))
  const [sortStar, setSortStar] = useState(false),
    [titlesOnly, setTitlesOnly] = useState(false)
  const [canvasSpacing, setCanvasSpacing] = useState(() =>
    clampCanvasSpacing(stored('canvasSpacing', DEFAULT_CANVAS_SPACING)),
  )
  const [rowRefContextLines, setRowRefContextLines] = useState(() =>
    clampRowRefContextLines(stored('rowRefContextLines', DEFAULT_ROW_REF_CONTEXT_LINES)),
  )
  const [pdfKey, setPdfKey] = useState(0)
  const [jumpSource, setJumpSource] = useState<Source | undefined>(() => {
    if (entry.panel !== 'float') return
    const source = entry.pdf?.type === 'pdf' ? entry.pdf :
      doc?.pdfSource ?? doc?.items.map((p) => ws.segments[p.segmentId]?.source).find((s) => s?.type === 'pdf')
    if (source) return { ...source, page: stored('page.' + path + source.path, source.page ?? 1), rect: undefined }
  })
  const [autoPromoteFormula, setAutoPromoteFormula] = useState(() => stored('autoPromoteFormula', true))
  const [ocrStatus, setOcrStatus] = useState<FormulaOcrStatus | undefined>()
  const [ocrDownload, setOcrDownload] = useState<FormulaOcrDownloadProgress | null>(null)
  const [updaterState, setUpdaterState] = useState<UpdaterState>({
    channel: 'release',
    status: 'idle',
    currentVersion: APP_VERSION,
    availableVersion: '',
    releaseNotes: '',
    releaseUrl: 'https://github.com/haehe/folio/releases',
    downloadProgress: null,
    mode: 'unset',
    checkOnStartup: true,
    allowPrerelease: true,
    mirrorBaseUrl: '',
    canAutoInstall: false,
    lastCheckedAt: null,
    error: '',
    isDesktop: Boolean(window.desktop?.updater),
    runtime: window.desktop?.updater ? 'portable' : 'web',
  })
  const [historyStep, setHistoryStep] = useState<string>()
  const [conceptSheet, setConceptSheet] = useState('')
  const [deleteTarget, setDeleteTarget] = useState<NoteDocument>()
  const [bundlePreview, setBundlePreview] = useState<{
    bundle: WorkspaceBundle
    workspace: Workspace
    assets: Record<string, Uint8Array>
    stats: { docs: number; concepts: number; segments: number; assets: number }
  }>()
  const [whatsNew, setWhatsNew] = useState<ChangelogEntry[]>([])
  const whatsNewShownRef = useRef(false)
  const [rowDrop, setRowDrop] = useState<{
    source: Placement
    targetSegmentId: string
    targetLine: number
    targetText: string
  }>()
  const bundleInput = useRef<HTMLInputElement>(null)
  const pop = useRef<HTMLDivElement>(null)
  const frameUndoRef = useRef<
    Array<{ documentId: string; mode: CanvasMode; positions: Map<string, Position>; scatterPositions: Map<string, Position>; frames?: CanvasFrame[] }>
  >([])
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  const notify = useCallback((text: string) => {
    setNotice(text)
    clearTimeout(timer.current)
    timer.current = setTimeout(() => setNotice(''), 3300)
  }, [])
  useEffect(() => {
    if ((entry.panel === 'editor' || entry.panel === 'derive') && !entry.segment) notify('当前笔记库中没有找到这个碎片')
  }, [entry, notify])
  async function returnToReading() {
    if (returning) return
    // The writing drawer emits live updates only while its title is valid.
    const title = document.querySelector<HTMLInputElement>('.wp-drawer .wp-title')
    if (title && !title.value.trim()) {
      notify(drawer?.kind === 'new' ? '请先填写碎片标题，或取消新建' : '请先补全碎片标题，再返回阅读')
      title.focus()
      return
    }
    setReturning(true)
    try {
      await flush()
      if (doc) keep('current.' + path, doc.id)
      const url = new URL(window.location.href)
      url.search = ''
      url.hash = ''
      window.history.replaceState(null, '', url.href)
      whatsNewShownRef.current = true
      setEntry({ advanced: false, panel: null, segment: undefined, pdf: undefined, placement: null, tab: null, deckId: undefined })
      setHub(false)
      setMode('read')
      setDrawer(undefined)
      setModal(undefined)
      setFocusPage(false)
      setPdf(false)
      setPdfFloating(false)
      setFilterOpen(false)
      setReturning(false)
    } catch (error) {
      setReturning(false)
      notify('未能返回阅读。' + (error instanceof Error ? error.message : String(error)))
    }
  }
  const backToReading = entry.advanced && (
    <button
      type="button"
      className="back-to-reading"
      disabled={returning}
      title="返回阅读"
      aria-label="返回阅读"
      onClick={returnToReading}
    >
      {manuscript ? <Icon name="back" /> : <ArrowLeft size={15} aria-hidden="true" />}
      <span>{returning ? '保存中…' : '返回阅读'}</span>
    </button>
  )
  useLayoutEffect(() => {
    saveTheme(theme)
    for (const palette of plugins.themes())
      for (const [name, v] of Object.entries(palette.colors)) {
        if (theme === palette.id) document.documentElement.style.setProperty('--custom-' + name, v!)
        else if (!plugins.themes().some((p) => p.id === theme && name in p.colors))
          document.documentElement.style.removeProperty('--custom-' + name)
      }
  }, [theme])
  useEffect(() => {
    const size = clampFontSize(fontSize)
    document.documentElement.style.setProperty('--font-size', size + 'px')
    document.documentElement.style.setProperty('--font-scale', String(fontScaleOf(size)))
    keep('fontSize', size)
  }, [fontSize])
  useEffect(() => {
    keep('canvasSpacing', clampCanvasSpacing(canvasSpacing))
  }, [canvasSpacing])
  useEffect(() => {
    keep('rowRefContextLines', clampRowRefContextLines(rowRefContextLines))
  }, [rowRefContextLines])
  useEffect(() => {
    keep('autoPromoteFormula', autoPromoteFormula)
  }, [autoPromoteFormula])
  useEffect(() => {
    keep('pdfViewMode', pdfViewMode)
  }, [pdfViewMode])
  useEffect(() => {
    keep('cropInsetEnabled', cropInsetEnabled)
  }, [cropInsetEnabled])
  useEffect(() => {
    if (modal !== 'settings') return
    let disposed = false
    const refresh = () => {
      void formulaOcrStatus().then((s) => {
        if (!disposed) setOcrStatus(s)
      })
    }
    refresh()
    const timer = setInterval(refresh, 2500)
    return () => {
      disposed = true
      clearInterval(timer)
    }
  }, [modal])
  useEffect(() => onFormulaDownloadProgress((p) => setOcrDownload(p)), [])
  useEffect(() => {
    void setAiBridgeState({
      documents: ws.documents.filter((item) => item.kind === 'document').map((item) => ({ id: item.id, title: item.title })),
      activeDocumentId: doc?.id ?? '',
      streamEnabled: Boolean(doc?.pdfStreamSession?.enabled),
    })
  }, [ws.documents, doc?.id, doc?.pdfStreamSession?.enabled])
  useEffect(
    () =>
      onAiBridgeClip((clip) => {
        void saveAiBridgeClip(clip).catch((error) => notify(error instanceof Error ? error.message : '保存 Chrome 伴读摘录失败'))
      }),
    [cropInsetEnabled, doc.id, doc.pdfStreamSession?.enabled, jumpSource, doc.pdfSource, doc.items, ws, notify],
  )
  useEffect(
    () =>
      onAiBridgeStateCommand((command) => {
        if (command.activeDocumentId && ws.documents.some((item) => item.id === command.activeDocumentId && item.kind === 'document')) {
          setCurrent(command.activeDocumentId)
          keep('current.' + path, command.activeDocumentId)
        }
        if (typeof command.streamEnabled === 'boolean') {
          const streamEnabled = command.streamEnabled
          const targetId = command.activeDocumentId && ws.documents.some((item) => item.id === command.activeDocumentId)
            ? command.activeDocumentId
            : doc.id
          change((workspace) =>
            editDocument(workspace, targetId, {
              pdfStreamSession: {
                enabled: streamEnabled,
                lastSnappedPlacementId:
                  streamEnabled
                    ? getDocument(workspace, targetId).pdfStreamSession?.lastSnappedPlacementId ?? null
                    : null,
              },
            }),
          )
        }
      }),
      [doc.id, path, ws.documents],
  )
  const wsRef = useRef(ws)
  wsRef.current = ws
  useEffect(
    () =>
      onAiBridgeConceptRequest((payload) => {
        const requestId = typeof payload?.requestId === 'string' ? payload.requestId : ''
        if (!requestId) return
        try {
          const result = handleConceptApiRequest(wsRef.current, payload as unknown as ConceptApiRequest)
          if (result.nextWorkspace) {
            const nextWs = result.nextWorkspace
            change(() => nextWs)
          }
          void respondAiBridgeConceptRequest({
            requestId,
            statusCode: result.statusCode,
            body: result.body,
          })
        } catch (error) {
          void respondAiBridgeConceptRequest({
            requestId,
            statusCode: 500,
            body: { ok: false, error: error instanceof Error ? error.message : 'Concept API error' },
          })
        }
      }),
    [],
  )
  useEffect(() => {
    let disposed = false
    void updaterStatus().then((state) => {
      if (!disposed) setUpdaterState(state)
    })
    const off = onUpdaterState((state) => {
      if (!disposed) setUpdaterState(state)
    })
    return () => {
      disposed = true
      off()
    }
  }, [])
  const companionVaultRef = useCompanionSync(ws, path, doc, mode, notify, applyWakeup)
  useEffect(() => {
    if (!filterOpen) return
    const outside = (e: PointerEvent) => {
      if (!pop.current?.contains(e.target as Node)) setFilterOpen(false)
    }
    document.addEventListener('pointerdown', outside)
    return () => document.removeEventListener('pointerdown', outside)
  }, [filterOpen])
  function safe(fn: () => void) {
    try {
      fn()
    } catch (e) {
      notify(e instanceof Error ? e.message : '操作失败')
    }
  }
  /** 分类区成员 / 位置变动：记录撤销快照后再提交，供 Ctrl+Z 撤销。 */
  function frameChange(work: (w: Workspace) => Workspace) {
    frameUndoRef.current.push({
      documentId: doc.id,
      mode: canvasMode,
      positions: new Map(doc.items.map((item) => [item.id, { x: item.x, y: item.y }])),
      scatterPositions: new Map(doc.items.map((item) => [item.id, item.scatterPos ?? { x: item.x, y: item.y }])),
      frames: doc.frames?.map((frame) => ({ ...frame, memberIds: [...frame.memberIds] })),
    })
    if (frameUndoRef.current.length > 40) frameUndoRef.current.shift()
    change(work)
  }
  function undoFrame(): boolean {
    const prev = frameUndoRef.current.pop()
    if (!prev) return false
    change((w) => {
      const restored = restoreCanvasFrames(w, prev.documentId, prev.frames)
      return prev.mode === 'scatter'
        ? updatePlacementScatterPositions(restored, prev.documentId, prev.scatterPositions)
        : applyCanvasPositions(restored, prev.documentId, prev.positions)
    })
    notify('已撤销分类区操作')
    return true
  }
  function selectDoc(id: string) {
    setHistoryStep(undefined)
    setConceptSheet('')
    setCurrent(id)
    if (matchMedia('(max-width:650px)').matches) setCollapsed(false)
    keep('current.' + path, id)
    setHub(false)
    setDrawer(undefined)
    setPdf(false)
    setJumpSource(undefined)
    setTag('')
    setKind('')
    setMode(stored('mode.' + path + id, 'read'))
    setFilterOpen(false)
  }
  function switchMode(next: Mode) {
    setHistoryStep(undefined)
    setMode(next)
    keep('mode.' + path + doc.id, next)
    setDrawer(next === 'history' ? { kind: 'timeline' } : undefined)
    setFilterOpen(false)
  }
  function applyWakeup(action: {
    action: string
    id?: string | null
    deck?: string | null
    doc?: string | null
  }) {
    setModal(undefined)
    setHub(false)
    setPdf(false)
    if (action.action === 'schedule.open') {
      const target = action.id && ws.schedules?.[action.id]?.link?.documentId
      if (target && ws.documents.some((d) => d.id === target)) selectDoc(target)
      setDrawer({ kind: 'companion', tab: 'schedule' })
    } else if (action.action === 'flashcard.openReview') {
      setDrawer({ kind: 'companion', tab: 'flashcard', deckId: action.deck ?? undefined })
    } else if (action.action === 'document.open' && action.doc) {
      if (ws.documents.some((d) => d.id === action.doc)) selectDoc(action.doc)
      else notify('唤醒的文档不在当前库中')
    }
  }
  function add(
    pos?: Position,
    draft: Partial<SegmentDraft> = {},
    formulaAttachment?: { source: FormulaAttachmentSource; cropAsset: string; attachmentId: string },
  ) {
    setHub(false)
    setDrawer({ kind: 'new', key: crypto.randomUUID(), pos, draft, stack: [], formulaAttachment })
    setFilterOpen(false)
  }
  function search() {
    setHub(false)
    setDrawer({ kind: 'search' })
    setQuery('')
    setFilterOpen(false)
  }
  function inspect(p: Placement) {
    setDrawer({ kind: 'inspect', segmentId: p.segmentId, placementId: p.id, stack: [] })
    setFilterOpen(false)
  }
  function inspectS(s: Segment) {
    setDrawer({
      kind: 'inspect',
      segmentId: s.id,
      placementId: doc.items.find((p) => p.segmentId === s.id)?.id,
      stack: [],
    })
  }
  function openSegmentWithLine(s: Segment, line?: number) {
    setDrawer({
      kind: 'inspect',
      segmentId: s.id,
      placementId: doc.items.find((p) => p.segmentId === s.id)?.id,
      stack: [],
      ...(line !== undefined ? { flashLine: line } : {}),
    })
  }
  function reference(id: string, pos?: Position) {
    safe(() => {
      change((w) => referenceSegment(w, doc.id, id, pos))
      setHub(false)
      setMode('canvas')
      notify('已在当前文档添加引用')
    })
  }
  function pullConcept(id: string, pos?: Position) {
    safe(() => {
      change((w) => referenceConcept(w, doc.id, id, pos))
      setHub(false)
      setMode('canvas')
      notify('已添加概念引用')
    })
  }
  function relate(
    id: string,
    target: string,
    side: 'left' | 'right' | 'top' | 'bottom',
    heights: Record<string, number>,
  ) {
    const moving = doc.items.find((p) => p.id === id),
      targetP = doc.items.find((p) => p.id === target)
    if (!moving || !targetP) return
    if (side === 'top') {
      change((w) => magnetize(w, doc.id, id, target, 'before', heights))
      notify('已拼接到前方')
    } else if (side === 'bottom') {
      change((w) => magnetize(w, doc.id, id, target, 'after', heights))
      notify('已拼接到后方')
    } else {
      const dir = side === 'left' ? -1 : 1
      const gap = Math.round(52 * canvasSpacing)
      change((w) => {
        const moved = moveGroup(w, doc.id, id, targetP.x + dir * (272 + gap), targetP.y)
        let linked = upsertCanvasLink(moved, doc.id, moving.segmentId, targetP.segmentId, 'parallel')
        const parent = linked.links.find((l) => l.kind === 'hierarchy' && l.b === targetP.segmentId)
        if (parent) linked = upsertCanvasLink(linked, doc.id, parent.a, moving.segmentId, 'hierarchy')
        return reflow(linked, id, heights)
      })
      notify('已建立平行并列关系')
    }
  }
  function reflow(w: Workspace, anchorId: string, cardHeights: Record<string, number>): Workspace {
    const ndoc = w.documents.find((d) => d.id === doc.id)
    if (!ndoc) return w
    const positions = localReflow(ndoc, w.links, cardHeights, anchorId, canvasSpacing)
    return applyCanvasPositions(w, doc.id, positions)
  }
  // 拖动卡片本体只做自由移位：不再自动贴卡 / 不再联动左右平行块（对齐仅在显式理序时发生）。
  function moveCard(id: string, x: number, y: number, _altKey: boolean) {
    change((w) => moveGroup(w, doc.id, id, x, y))
  }
  function changeCanvasMode(next: CanvasMode) {
    setCanvasMode(next)
    keep('canvasMode.' + path + doc.id, next)
  }
  function moveCardScatter(positions: Map<string, Position>) {
    change((w) => updatePlacementScatterPositions(w, doc.id, positions))
  }
  function applyScatterPositions(positions: Map<string, Position>) {
    change((w) => updatePlacementScatterPositions(w, doc.id, positions))
  }
  function assignScatterFrame(placementIds: string[], positions: Map<string, Position>, frameId: string | null) {
    frameChange((w) => {
      let next = positions.size ? updatePlacementScatterPositions(w, doc.id, positions) : w
      for (const placementId of placementIds) next = assignPlacementToFrame(next, doc.id, placementId, frameId)
      return next
    })
  }
  function stagePlacements(placementIds: string[]) {
    change((w) => setPlacementKnowledgeStaged(w, doc.id, placementIds, true))
  }
  function stageAllCards() {
    change((w) => setPlacementKnowledgeStaged(w, doc.id, doc.items.map((p) => p.id), true))
  }
  function releaseAllCards() {
    change((w) =>
      setPlacementKnowledgeStaged(w, doc.id, doc.items.filter((p) => p.knowledgeStaged).map((p) => p.id), false),
    )
  }
  function dropStagedCard(placementId: string, pos: Position) {
    change((w) => setPlacementKnowledgeStaged(w, doc.id, [placementId], false, pos))
  }
  function handleRowDrop(source: Placement, targetSegmentId: string, targetLine: number, targetText: string) {
    setRowDrop({ source, targetSegmentId, targetLine, targetText })
  }
  function confirmRowLink(sourceLineIndex: number | 'whole') {
    if (!rowDrop) return
    const sourceSeg = ws.segments[rowDrop.source.segmentId],
      targetSeg = ws.segments[rowDrop.targetSegmentId]
    if (!sourceSeg || !targetSeg) {
      setRowDrop(undefined)
      return
    }
    const targetIdx = findLineIndex(targetSeg, rowDrop.targetText, rowDrop.targetLine)
    const targetAnchor = slicePatch(targetSeg, targetIdx ?? 0).sliceAnchor
    change((w) =>
      addRowLink(w, doc.id, rowDrop.source.segmentId, rowDrop.targetSegmentId, {
        ...(sourceLineIndex === 'whole'
          ? { sourceWholeCard: true }
          : { sourceAnchor: slicePatch(sourceSeg, sourceLineIndex).sliceAnchor }),
        targetAnchor: targetAnchor!,
      }),
    )
    setRowDrop(undefined)
    notify('已建立行级溯源')
  }
  const conceptPreviewResolver: ConceptPreviewResolver = useCallback(
    (raw) => {
      const { concept, sheet } = parseConceptLink(raw.trim())
      const norm = (t: string) => t.trim().normalize('NFC').toLocaleLowerCase()
      const target = ws.documents.find((d) => d.kind === 'concept' && norm(d.title) === norm(concept))
      if (!target) return null
      const sheets = conceptSheets(ws, target.id)
      const wanted = sheet ?? target.title
      const sheetSeg = sheets.find((s) => norm(s.title) === norm(wanted))
      const body = sheetSeg?.body ?? (sheet ? '' : target.description)
      const lines = body
        .replace(/\r\n/g, '\n')
        .split('\n')
        .map((line) => line.trim())
        .filter(Boolean)
        .slice(0, 4)
      return {
        conceptTitle: target.title,
        ...(sheet ? { sheetTitle: sheet } : {}),
        lines,
        empty: lines.length === 0,
      }
    },
    [ws],
  )
  const conceptCandidatesFor = useCallback((query: string) => searchConceptCandidates(ws, query), [ws])
  function goConcept(raw: string) {
    const { concept: name, sheet } = parseConceptLink(raw.trim())
    const d = ws.documents.find((d) => d.kind === 'concept' && d.title === name)
    if (d) {
      if (sheet) change((w) => ensureConceptSheet(w, d.id, sheet).workspace)
      selectDoc(d.id)
      setConceptSheet(sheet ?? '')
      setMode('read')
      return
    }
    change((w) => {
      let next = addDocument(w, name, 'concept')
      const createdId = next.documents.at(-1)!.id
      if (sheet) next = ensureConceptSheet(next, createdId, sheet).workspace
      selectDoc(createdId)
      setConceptSheet(sheet ?? '')
      return next
    })
  }
  function showPdf(src?: Source) {
    setHub(false)
    setDrawer(undefined)
    setPdf(true)
    setJumpSource(src)
    setPdfKey((i) => i + 1)
  }
  const enqueueFormulaOcr = useFormulaOcr(ws, path, autoPromoteFormula, notify)
  const { bindPendingClipboardFormulas, handleInstantPdfClip } = usePdfClipboard(path, autoPromoteFormula, notify)
  function getCurrentPdfContext() {
    return pdfStateRef.current.source ?? jumpSource ?? src
  }
  async function saveAiBridgeClip(clip: AiBridgeClipPayload) {
    const webUrl = parseWebSourceUrl(clip.sourceUrl)
    if (clip.kind === 'image') {
      const cropMode = clip.cropMode === 'chart' ? 'chart' : 'formula'
      const processed = await processCapturedImageDataUrl({
        imageDataUrl: clip.imageDataUrl,
        cropMode,
        roughBox: clip.roughBox,
        cropInsetEnabled,
      })
      const assetPath = await importAsset(cropMode === 'chart' ? 'chrome-chart-crop.png' : 'chrome-formula-crop.png', processed.png)
      const source = webUrl
        ? webSourceOf(webUrl, clip.title || 'Chrome 伴读', clip.page)
        : ({ type: 'image', path: assetPath, label: 'Chrome 伴读截图' } satisfies Source)
      const draft: SegmentDraft = {
        title: aiBridgeImageTitle(clip),
        body: '![](' + assetPath + ')',
        kind: 'image',
        source,
      }
      const meta: StreamClipMeta = {
        estimatedHeight: processed.estimatedHeight,
        ...(cropMode === 'formula'
          ? {
              formulaAttachment: {
                source: { pdfHash: '', pdfPath: '', page: clip.page || 1, rect: [0, 0, 1, 1] },
                cropAsset: assetPath,
              },
            }
          : {}),
      }
      if (doc.pdfStreamSession?.enabled) {
        handleStreamClip(draft, meta)
        return
      }
      await handleInstantPdfClip(draft, meta)
      return
    }
    const currentPdfContext = getCurrentPdfContext()
    const body = buildAiBridgeNoteBody(clip)
    if (!body) return
    const source = webUrl
      ? webSourceOf(webUrl, clip.title || clip.provider || '网页来源', clip.page)
      : currentPdfContext
        ? { ...currentPdfContext, rect: undefined }
        : undefined
    const draft: SegmentDraft = {
      title: clip.title.trim() || aiNoteTitle(body),
      body,
      kind: 'text',
      ...(source ? { source } : {}),
    }
    if (doc.pdfStreamSession?.enabled) {
      change((w) => appendStreamClip(w, doc.id, draft))
      notify('已磁吸到拾序草稿柱')
    } else {
      await handleInstantPdfClip(draft)
    }
  }
  function retryFormulaOcr(attachmentId: string) {
    const attachment = ws.formulaAttachments?.[attachmentId]
    if (!attachment) return
    if (!window.desktop) {
      notify('Web 预览版保持高清原图')
      return
    }
    enqueueFormulaOcr(attachmentId, attachment.cropAsset, true)
    notify('正在重新识别公式…')
  }
  async function refreshOcrStatus() {
    setOcrStatus(await formulaOcrStatus())
  }
  async function handleOcrConfigure(patch: Record<string, unknown>) {
    if (await configureFormulaOcr(patch)) await refreshOcrStatus()
  }
  async function handleChooseFormulaModelDir() {
    const result = await chooseFormulaModelDir()
    if (!result) return
    if (!result.canceled) {
      notify(result.modelReady ? '模型目录已就绪' : '所选目录缺少模型文件')
    }
    await refreshOcrStatus()
  }
  async function handleDownloadFormulaModel() {
    setOcrDownload(null)
    const ok = await downloadFormulaModel()
    notify(ok ? '模型下载完成' : '模型下载失败，请检查网络后重试')
    await refreshOcrStatus()
  }
  async function handleCancelFormulaDownload() {
    await cancelFormulaModelDownload()
    setOcrDownload(null)
    await refreshOcrStatus()
  }
  function sendCurrentSnippet() {
    const excerpt = [
      doc.title,
      ...doc.items.slice(0, 3).map((p) => ws.segments[p.segmentId]?.body ?? ''),
    ].join('\n\n')
    pushContextSnippet(companionVaultRef.current, {
      trigger: 'summary',
      documentTitle: doc.title,
      excerpt: truncateForSnippet(excerpt),
      hasLatex: /\$|\\\(|\\\[/.test(excerpt),
    })
  }
  function ocrBadge(): string {
    const s = ocrStatus
    if (!s) return '正在读取…'
    if (!window.desktop) return 'Web 预览已降级'
    if (!s.runtimeAvailable) return '运行时不可用'
    if (!s.modelReady) return '未安装模型（Pix2Text MFR 1.5 ONNX）'
    if (s.backend === 'directml') return '已就绪 · DirectML GPU'
    if (s.backend === 'cpu') return '已就绪 · CPU'
    return '已就绪'
  }
  function handleStreamClip(draft: SegmentDraft, meta: StreamClipMeta) {
    safe(() => {
      const attachmentId = meta.formulaAttachment ? 'fa-' + crypto.randomUUID() : undefined
      change((w) => {
        return appendStreamClip(w, doc.id, draft, {
          estimatedHeight: meta.estimatedHeight,
          ...(meta.formulaAttachment
            ? { formulaAttachment: { ...meta.formulaAttachment, attachmentId } }
            : {}),
        })
      })
      if (attachmentId && meta.formulaAttachment) {
        const cropAsset = meta.formulaAttachment.cropAsset
        if (window.desktop) {
          enqueueFormulaOcr(attachmentId, cropAsset)
          notify('已磁吸摘录 · 后台识别中…')
        } else {
          notify('已磁吸摘录 · Web 预览保持原图')
        }
      } else {
        notify('已磁吸摘录到草稿柱')
      }
    })
  }
  function popoutPdf() {
    const state: PdfPopoutState = {
      ...pdfStateRef.current,
      source: pdfStateRef.current.source ?? jumpSource ?? src,
      viewMode: pdfViewMode,
      streamEnabled: doc.pdfStreamSession?.enabled,
      cropInsetEnabled,
      theme,
    }
    if (window.desktop) {
      void window.desktop.pdfWindow.open(state).catch((e) => {
        setPdfDetached(false)
        setPdf(true)
        notify(String(e))
      })
      setPdf(false)
      setPdfDetached(true)
    } else {
      setJumpSource(state.source)
      setPdfFloating(true)
      setPdf(false)
    }
  }
  useEffect(() => {
    if (entry.panel === 'float' && window.desktop) popoutPdf()
  }, [])
  function togglePdfEntry() {
    if (pdfFloating) {
      setPdfFloating(false)
      setPdf(true)
      return
    }
    if (window.desktop && pdfDetached) {
      const state: PdfPopoutState = {
        ...pdfStateRef.current,
        source: pdfStateRef.current.source ?? src,
        cropInsetEnabled,
        theme,
      }
      void window.desktop.pdfWindow.open(state).catch((e) => notify(String(e)))
      return
    }
    if (pdf) setPdf(false)
    else showPdf()
  }
  const formulaProps: FormulaRenderProps = {
    formulaAttachments: ws.formulaAttachments,
    onPromoteFormula: (id) =>
      safe(() => {
        const attachment = ws.formulaAttachments?.[id]
        const segment = attachment ? ws.segments[attachment.cardId] : undefined
        if (attachment && segment && locateFormulaLine(segment, attachment) === undefined) {
          notify('未能在正文中找到这条公式行')
          return
        }
        let changed = false
        change((w) => {
          const next = promoteFormulaAttachment(w, id)
          changed = next !== w
          return next
        })
        notify(changed ? '已转正公式为 LaTeX' : '这条公式当前无法转正')
      }),
    onRetryFormula: retryFormulaOcr,
    onRevertFormula: (id) =>
      safe(() => {
        const attachment = ws.formulaAttachments?.[id]
        const segment = attachment ? ws.segments[attachment.cardId] : undefined
        if (attachment && segment && locateFormulaLine(segment, attachment) === undefined) {
          notify('未能在正文中找到这条公式行')
          return
        }
        let changed = false
        change((w) => {
          const next = revertFormulaAttachment(w, id)
          changed = next !== w
          return next
        })
        notify(changed ? '已切回原图' : '这条公式当前无法切回原图')
      }),
    onEditFormulaLatex: (attachment) => {
      const seg = ws.segments[attachment.cardId]
      if (seg) openSegmentWithLine(seg, locateFormulaLine(seg, attachment))
    },
    onOpenFormulaSource: (attachment) => {
      if (!attachment.source.pdfPath) {
        notify('此公式来自网页或截图，无 PDF 来源')
        return
      }
      setHub(false)
      setPdf(true)
      setJumpSource({
        type: 'pdf',
        path: attachment.source.pdfPath,
        page: attachment.source.page,
        rect: attachment.source.rect,
        label: attachment.source.pdfPath.split('/').pop(),
      })
      setPdfKey((i) => i + 1)
    },
  }
  async function exportDoc() {
    try {
      const md = exportMarkdown(ws, doc.id)
      if (window.desktop) {
        if (!(await window.desktop.exportMarkdown(doc.title, md))) return
      } else download(doc.title + '.md', md)
      notify('已导出 Markdown 文档')
    } catch (e) {
      notify(String(e))
    }
  }
  function confirmDelete(target: NoteDocument) {
    safe(() => {
      const removingCurrent = target.id === doc.id
      change((w) => removeDocument(w, target.id))
      const nextFav = fav.filter((id) => id !== target.id)
      setFav(nextFav)
      keep('stars.' + path, nextFav)
      if (removingCurrent) {
        const remaining = ws.documents.filter((d) => d.id !== target.id)
        if (remaining[0]) {
          setCurrent(remaining[0].id)
          keep('current.' + path, remaining[0].id)
          setMode(stored('mode.' + path + remaining[0].id, 'read'))
        }
      }
      setHub(false)
      setDrawer(undefined)
      setPdf(false)
      setModal(undefined)
      setDeleteTarget(undefined)
      notify('已删除文档')
    })
  }
  async function exportBundle() {
    try {
      const stamp = new Date()
      const ymd = `${stamp.getFullYear()}${String(stamp.getMonth() + 1).padStart(2, '0')}${String(
        stamp.getDate(),
      ).padStart(2, '0')}`
      const exported = await exportWorkspaceBundleWithAssets(ws, APP_VERSION, readAsset)
      downloadFile(`folio-workspace-${ymd}.folio.json`, exported.json)
      const docCount = ws.documents.filter((item) => item.kind === 'document').length
      notify(
        exported.skippedAssets.length
          ? `已导出 ${docCount} 篇文档、${exported.assetCount} 个资源；${exported.skippedAssets.length} 个过大或无法读取的资源已跳过`
          : `已导出 ${docCount} 篇文档、${exported.assetCount} 个资源`,
      )
    } catch (e) {
      notify(e instanceof Error ? e.message : '导出数据包失败')
    }
  }
  async function onBundleFile(e: ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0]
    e.target.value = ''
    if (!file) return
    try {
      const raw = await file.text()
      setBundlePreview(parseWorkspaceBundle(raw))
    } catch (err) {
      setBundlePreview(undefined)
      notify(err instanceof Error ? err.message : '数据包解析失败')
    }
  }
  async function applyBundle(mode: 'merge' | 'replace') {
    if (!bundlePreview) return
    try {
      const importedPathMap = new Map<string, string>()
      const localPaths = new Set(mode === 'merge' ? collectWorkspaceAssetPaths(ws) : [])
      for (const [oldPath, bytes] of Object.entries(bundlePreview.assets)) {
        // Legacy assets can use readable filenames. Reuse one only after checking its bytes.
        if (localPaths.has(oldPath)) {
          const local = await readAsset(oldPath).catch(() => undefined)
          if (local?.length === bytes.length && local.every((byte, i) => byte === bytes[i])) continue
        }
        const ext = /\.[A-Za-z0-9]+$/.exec(oldPath)?.[0] ?? '.bin'
        const fileName = 'bundle-import' + ext
        const nextPath = await importAsset(fileName, bytes)
        importedPathMap.set(oldPath, nextPath)
      }
      const importedWorkspace = remapWorkspaceAssetPaths(bundlePreview.workspace, importedPathMap)
      if (mode === 'replace') change(() => importedWorkspace)
      // The bundle owns its path map. An existing local path may contain different bytes.
      else change((w) => mergeWorkspaces(w, importedWorkspace).workspace)
      await flush()
      notifyAssetsChanged()
      if (mode === 'replace') {
        setFav([])
        keep('stars.' + path, [])
        const first = importedWorkspace.documents[0]?.id ?? ''
        setCurrent(first)
        keep('current.' + path, first)
      }
      setBundlePreview(undefined)
      setHub(false)
      setDrawer(undefined)
      setPdf(false)
      setModal(undefined)
      notify(
        mode === 'replace'
          ? `已替换当前工作区 · 导入 ${bundlePreview.stats.assets} 个资源`
          : `已合并数据包 · 导入 ${bundlePreview.stats.assets} 个资源`,
      )
    } catch (err) {
      notify(err instanceof Error ? err.message : '导入失败')
    }
  }
  function dismissWhatsNew() {
    keep('lastSeenVersion', APP_VERSION)
    setModal(undefined)
  }
  useEffect(() => {
    if (entry.panel || whatsNewShownRef.current) return
    const unseen = unseenChangelog(stored('lastSeenVersion', ''), APP_VERSION)
    if (!unseen.length) return
    whatsNewShownRef.current = true
    setWhatsNew(unseen)
    setModal((m) => m ?? 'whats-new')
  }, [entry.panel])
  useEffect(() => {
    function key(e: KeyboardEvent) {
      const active = (e.target as HTMLElement)?.closest('input,textarea,select,[contenteditable=true]')
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k' && !modal) {
        e.preventDefault()
        search()
        return
      }
      if ((e.ctrlKey || e.metaKey) && e.key === '\\' && !modal) {
        e.preventDefault()
        setCollapsed((v) => !v)
        return
      }
      if (e.key === 'Escape' && !modal) {
        setDrawer(undefined)
        setFilterOpen(false)
        setFocusPage(false)
        if (matchMedia('(max-width:650px)').matches) setCollapsed(false)
        return
      }
      if (active || modal) return
      if (e.key.toLowerCase() === 'n' && !e.ctrlKey && !e.metaKey && !e.altKey) {
        e.preventDefault()
        add()
      }
      if (e.key === '?') setModal('shortcuts')
    }
    window.addEventListener('keydown', key)
    return () => window.removeEventListener('keydown', key)
  }, [modal, doc?.id])
  useEffect(() => {
    const pdfWin = window.desktop?.pdfWindow
    if (!pdfWin) return
    const offClip = pdfWin.onClip((payload) => {
      const p = payload as { draft?: SegmentDraft; meta?: StreamClipMeta; streaming?: boolean } | null
      if (!p?.draft) return
      if (p.streaming) handleStreamClip(p.draft, p.meta ?? {})
      else
        void handleInstantPdfClip(p.draft, p.meta).catch((e) =>
          notify(e instanceof Error ? e.message : '复制到剪贴板失败'),
        )
    })
    const offDock = pdfWin.onDock((state) => {
      pdfStateRef.current = { ...pdfStateRef.current, ...(state ?? {}) }
      setPdfFloating(false)
      setPdfDetached(false)
      setJumpSource(state?.source)
      setPdfKey((i) => i + 1)
      setPdf(true)
      if (state?.source) {
        recordPdfState({ source: state.source })
        if (!entry.pdf || entry.pdf.path !== state.source.path || doc.pdfSource?.path === state.source.path)
          change((w) => editDocument(w, doc.id, { pdfSource: state.source }))
      }
    })
    const offClosed = pdfWin.onClosed(() => {
      setPdfFloating(false)
      setPdfDetached(false)
      setJumpSource(pdfStateRef.current.source)
      setPdfKey((i) => i + 1)
      setPdf(true)
    })
    const offState = pdfWin.onState((p) => {
      if (p?.viewMode) setPdfViewMode(p.viewMode)
      if (typeof p?.streamEnabled === 'boolean') {
        const enabled = p.streamEnabled
        change((w) => editDocument(w, doc.id, { pdfStreamSession: { enabled, lastSnappedPlacementId: null } }))
      }
      if (p?.source?.page) keep('page.' + path + p.source.path, p.source.page)
      pdfStateRef.current = { ...pdfStateRef.current, ...(p ?? {}) }
    })
    return () => {
      offClip()
      offDock()
      offClosed()
      offState()
    }
  }, [doc?.id])
  if (!doc)
    return (
      <div className="boot" role="status">
        <Brand />
        <h2>笔记库中还没有文档</h2>
        {backToReading}
        <button className="btn primary" onClick={() => change((w) => addDocument(w, '我的笔记'))}>
          创建第一份文档
        </button>
      </div>
    )
  const docs = ws.documents.filter((d) => d.kind === 'document')
  const allTags = [...new Set(Object.values(ws.segments).flatMap((s) => s.tags))]
  const conceptsOf = (s: Segment) => {
    const owner = ws.documents.find((d) => d.id === s.documentId)
    const names = namedConcepts(s)
    if (owner?.kind === 'concept' && !names.includes(owner.title)) names.push(owner.title)
    return names
  }
  const docTags = [...new Set(doc.items.flatMap((p) => conceptsOf(ws.segments[p.segmentId])))]
  const step =
    mode === 'history' ? ws.history.find((h) => h.id === historyStep && h.documentId === doc.id) : undefined
  const stepItems = step ? step.order.flatMap((id) => doc.items.find((p) => p.id === id) || []) : doc.items
  const stepEvents = step
    ? ws.history.filter((h) => h.documentId === doc.id && h.at <= step.at && h.action === 'magnetize')
    : null
  const shownLinks = stepEvents
    ? ws.links.filter((l) =>
        stepEvents.some(
          (h) => (h.segmentId === l.a && h.targetId === l.b) || (h.segmentId === l.b && h.targetId === l.a),
        ),
      )
    : ws.links
  const visible = stepItems.filter((p) => {
    const s = ws.segments[p.segmentId]
    const frameMatch =
      !frameFilter || (doc.frames ?? []).some((frame) => frame.id === frameFilter && frame.memberIds.includes(p.id))
    return (
      s &&
      frameMatch &&
      (!tag || conceptsOf(s).some((name) => name === tag || name.startsWith(tag + '/'))) &&
      (!kind || s.kind === kind)
    )
  })
  // 知识梳理模式：`knowledgeStaged` 卡片不进画布，改由左侧待选框呈现；散点整理模式全部上图。
  const stagedForCanvas = visible.filter((p) => p.knowledgeStaged)
  const canvasItems = canvasMode === 'knowledge' ? visible.filter((p) => !p.knowledgeStaged) : visible
  const ids = new Set(doc.items.map((p) => p.segmentId)),
    linkCount = ws.links.filter((l) => ids.has(l.a) && ids.has(l.b)).length
  const inspecting = drawer?.kind === 'inspect' ? ws.segments[drawer.segmentId] : undefined
  const activeP = drawer?.kind === 'inspect' ? doc.items.find((p) => p.id === drawer.placementId) : undefined
  const src =
    doc.pdfSource || doc.items.map((p) => ws.segments[p.segmentId]?.source).find((s) => s?.type === 'pdf')
  function recordPdfState(p: PdfPopoutState) {
    pdfStateRef.current = { ...pdfStateRef.current, ...p }
    if (p.source?.page) keep('page.' + path + p.source.path, p.source.page)
  }
  const cleanFilters = () => {
    setTag('')
    setKind('')
    setFrameFilter('')
    setTitlesOnly(false)
  }
  const openSettings = (initialCategory?: CategoryId) => {
    setSettingsCategory(initialCategory)
    setModal('settings')
  }
  const updateBadgeText =
    updaterState.status === 'downloaded'
      ? '更新就绪 · 重启安装'
      : updaterState.status === 'available' && updaterState.availableVersion
        ? `新版本 v${updaterState.availableVersion}`
        : ''
  const handleUpdaterConfigure = async (patch: {
    mode?: 'unset' | 'auto' | 'manual'
    checkOnStartup?: boolean
    allowPrerelease?: boolean
    mirrorBaseUrl?: string
  }) => {
    setUpdaterState(await configureUpdater(patch))
  }
  const handleUpdaterCheck = async () => {
    setUpdaterState(await checkForUpdates())
  }
  const handleUpdaterDownload = async () => {
    const next = await downloadUpdate()
    setUpdaterState(next)
    if (next.mode === 'unset') notify('请先选择自动更新或手动更新策略')
  }
  const handleUpdaterInstall = async () => {
    const ok = await installUpdate()
    if (!ok) notify('暂未能启动更新安装')
  }
  const handleUpdaterOpenReleases = async (url?: string) => {
    const ok = await openReleasePage(url)
    if (!ok) notify('未能打开 GitHub Releases 页面')
  }
  const toggleStar = () => {
    const n = fav.includes(doc.id) ? fav.filter((i) => i !== doc.id) : [...fav, doc.id]
    setFav(n)
    keep('stars.' + path, n)
  }
  const filterControl = (
    <div className="filter-root" ref={pop}>
      <button
        className={'tool-text ' + (tag || kind || frameFilter ? 'accent-text' : '')}
        title="筛选碎片"
        aria-label="筛选碎片"
        aria-expanded={filterOpen}
        onClick={() => setFilterOpen(!filterOpen)}
      >
        {manuscript ? (
          <Icon name="filter" />
        ) : (
          <>
            <ListFilter />
            筛选
          </>
        )}
        {(tag || kind || frameFilter) && <i />}
      </button>
      {filterOpen && (
        <div className="filter-pop" role="group" aria-label="筛选条件">
          <div className="panel-heading">
            <h3>筛选碎片</h3>
            <button onClick={cleanFilters}>重置</button>
          </div>
          <label>
            碎片类型
            <select autoFocus={manuscript && !matchMedia('(pointer: coarse)').matches} value={kind} onChange={(e) => setKind(e.target.value)}>
              <option value="">全部类型</option>
              {Object.entries(types).map(([k, v]) => (
                <option value={k} key={k}>
                  {v.label}
                </option>
              ))}
            </select>
          </label>
          <label>
            标签
            <select value={tag} onChange={(e) => setTag(e.target.value)}>
              <option value="">全部标签与概念</option>
              {docTags.map((t) => (
                <option key={t}>{t}</option>
              ))}
            </select>
          </label>
          {(doc.frames ?? []).length > 0 && (
            <label>
              画布分类区
              <select value={frameFilter} onChange={(e) => setFrameFilter(e.target.value)}>
                <option value="">全部分类区</option>
                {(doc.frames ?? []).map((frame) => (
                  <option key={frame.id} value={frame.id}>
                    {frame.title}
                  </option>
                ))}
              </select>
            </label>
          )}
          <label className="check-label" hidden={manuscript}>
            <input type="checkbox" checked={titlesOnly} onChange={(e) => setTitlesOnly(e.target.checked)} />
            复习时仅显示标题
          </label>
        </div>
      )}
    </div>
  )
  return (
    <div
      data-page={manuscript ? 'yes' : 'no'}
      data-focus={quiet ? 'yes' : 'no'}
      data-notes={notes && !quiet ? 'on' : 'off'}
      className={'app-shell ' + (collapsed ? 'sidebar-closed' : '')}
    >
      {collapsed && (
        <button className="dismiss-library" aria-label="关闭文库" onClick={() => setCollapsed(false)} />
      )}
      <aside
        className="sidebar"
        onClick={(event) => {
          if (
            matchMedia('(max-width:650px)').matches &&
            (event.target as Element).closest('.side-nav,.sidebar-search,.side-tags button')
          )
            setCollapsed(false)
        }}
      >
        <div className="brand">
          <Brand />
          <b>拾序</b>
          <span>Folio</span>
          <button
            type="button"
            className="brand-collapse"
            aria-label="收起左侧栏"
            title="收起左侧栏"
            onClick={() => setCollapsed((v) => !v)}
          >
            <Icon name="side" />
          </button>
        </div>
        <button className="sidebar-search" onClick={search}>
          <Icon name="search" />
          <span>搜索文库…</span>
          <kbd>{/Mac/.test(navigator.platform) ? '⌘ K' : 'Ctrl K'}</kbd>
        </button>
        <div className="side-scroll">
          <button
            className={'side-nav ' + (!hub ? 'active' : '')}
            onClick={() => {
              setHub(false)
              setDrawer(undefined)
            }}
          >
            <Icon name="library" />
            文档工作台
          </button>
          <button
            className={'side-nav ' + (hub ? 'active' : '')}
            onClick={() => {
              setHub(true)
              setDrawer(undefined)
              setPdf(false)
            }}
          >
            <Icon name="concept" />
            概念索引
          </button>
          <button
            className={'side-nav ' + ((pdf || pdfDetached) && !hub ? 'active' : '')}
            onClick={togglePdfEntry}
          >
            <Icon name="pdf" />
            阅读 PDF
          </button>
          <button
            className={'side-nav ' + (drawer?.kind === 'companion' ? 'active' : '')}
            onClick={() => {
              setHub(false)
              setDrawer(drawer?.kind === 'companion' ? undefined : { kind: 'companion' })
            }}
          >
            <Icon name="clock" />
            学习伴侣
          </button>
          <div className="side-divider" />
          <div className="side-heading">
            <span>{sortStar ? '星标文档' : '我的文档'}</span>
            <span className="head-actions">
              <IconButton
                label={sortStar ? '显示全部文档' : '只看星标文档'}
                aria-pressed={sortStar}
                onClick={() => setSortStar(!sortStar)}
              >
                <Icon name="star" />
              </IconButton>
              <IconButton label="新建文档" onClick={() => setModal('doc')}>
                <Icon name="plus" />
              </IconButton>
            </span>
          </div>
          {docs
            .filter((d) => !sortStar || fav.includes(d.id))
            .map((d) => (
              <div
                key={d.id}
                role="button"
                aria-current={!hub && doc.id === d.id ? 'page' : undefined}
                tabIndex={0}
                className={'side-doc ' + (!hub && doc.id === d.id ? 'selected' : '')}
                onClick={() => selectDoc(d.id)}
                onKeyDown={(e) => {
                  if (e.target !== e.currentTarget) return
                  if (e.key === 'Enter' || e.key === ' ') {
                    e.preventDefault()
                    selectDoc(d.id)
                  }
                }}
              >
                <Icon name="leaf" />
                <span>{d.title}</span>
                <span className="side-doc-end">
                  {ws.documents.length > 1 && (
                    <IconButton
                      className="side-delete"
                      label="删除文档"
                      onClick={(e) => {
                        e.stopPropagation()
                        setDeleteTarget(d)
                        setModal('delete-doc')
                      }}
                    >
                      <Trash2 />
                    </IconButton>
                  )}
                </span>
              </div>
            ))}
          {sortStar && !docs.some((d) => fav.includes(d.id)) && (
            <small className="no-stars">还没有星标文档</small>
          )}
          <div className="side-heading tag-head">标签</div>
          <div className="side-tags">
            {allTags.slice(0, 8).map((t, i) => (
              <button
                className={tag === t ? 'chosen' : ''}
                key={t}
                onClick={() => {
                  const selected = tag !== t && t
                  if (selected && !docTags.includes(t)) {
                    const s = Object.values(ws.segments).find((s) => s.tags.includes(t))
                    if (s) selectDoc(s.documentId)
                  }
                  setHub(false)
                  setTag(selected || '')
                  setMode('canvas')
                }}
              >
                <i
                  style={{
                    background: ['#c38a50', '#7f9f90', '#a192b6', '#8199b0', '#b49b65'][i % 5],
                  }}
                />
                {t}
              </button>
            ))}
          </div>
        </div>
        <div className="side-bottom">
          <button className="vault-switch" title="切换笔记库" onClick={() => setModal('library')}>
            <span className="vault-icon"><Icon name="case" /></span>
            <span>
              <b>本地笔记库</b>
            </span>
            <Icon name="down" />
          </button>
          {updateBadgeText && (
            <button className="sidebar-update-badge" onClick={() => openSettings('updates')}>
              <span>{updateBadgeText}</span>
              <small>{updaterState.canAutoInstall ? '偏好设置 → 版本与更新' : '查看桌面版下载入口'}</small>
            </button>
          )}
          {updaterState.runtime === 'local-test' && (
            <button
              className="sidebar-channel-pill"
              type="button"
              title="本地测试版使用独立的 拾序-本地测试 配置目录与进程锁，可与安装版同时运行"
              onClick={() => openSettings('updates')}
            >
              本地测试版
            </button>
          )}
          <div className="side-bottom-row">
            <button aria-label="偏好设置" title="偏好设置" onClick={() => openSettings()}>
              <Icon name="settings" />
            </button>
          </div>
        </div>
      </aside>
      <main className="main">
        {hub && (
          <header className="topbar">
            <IconButton
              label={collapsed ? '展开左侧栏' : '收起左侧栏'}
              onClick={() => setCollapsed(!collapsed)}
            >
              {collapsed ? <PanelLeftOpen /> : <PanelLeft />}
            </IconButton>
            {backToReading}
            <span className="crumb-divider" />
            <span className="breadcrumb">
              个人空间
              <ChevronRight />
              知识库
            </span>
            <div className="top-actions">
              <span className={'save-state ' + status}>
                <i />
                {status === 'error' ? '保存异常' : status === 'saving' ? '正在保存' : '已保存到本地'}
              </span>
              <span className="crumb-divider" />
              <IconButton label="公式推导键位与扩展设置" onClick={() => setModal('derivation')}>
                <Settings />
              </IconButton>
              <IconButton label="切换明暗主题" onClick={() => setTheme(theme === 'dark' ? 'light' : 'dark')}>
                {theme === 'dark' ? <Sun /> : <Moon />}
              </IconButton>
            </div>
          </header>
        )}
        {status === 'error' && (
          <div className="save-error" role="alert">
            <span>{message}</span>
            <button onClick={exportDoc}>导出当前文档</button>
            <button onClick={() => setModal('reload')}>重新读取</button>
          </div>
        )}
        {hub ? (
          <div className="hub-split">
            <Concepts
              ws={ws}
              select={goConcept}
              openSegment={(s) => {
                setHub(false)
                inspectS(s)
              }}
              create={() => setModal('concept')}
            />
          </div>
        ) : (
          <>
            {manuscript ? (
              <PageBar
                back={backToReading}
                collapsed={collapsed}
                toggleSidebar={() => {
                  setFocusPage(false)
                  setCollapsed((v) => !v)
                }}
                mode={mode}
                changeMode={switchMode}
                add={() => add()}
                notes={notes && !quiet}
                toggleNotes={() => {
                  if (quiet) {
                    setNotes(true)
                    setFocusPage(false)
                  } else setNotes(!notes)
                }}
                filter={filterControl}
                openFilter={() => setFilterOpen(true)}
                viewTitle={doc.title}
                exportDoc={exportDoc}
                focus={focusPage}
                hideFocus={() => setFocusPage(!focusPage)}
                position={
                  <span
                    className={'page-save ' + status}
                    role="status"
                    aria-label={status === 'saved' ? '已保存到本地' : undefined}
                  >
                    {status === 'error' ? '保存异常' : status === 'saving' ? '保存中…' : ''}
                  </span>
                }
                menu={
                  <>
                    <button onClick={() => setModal('rename')}>
                      <Icon name="pencil" />
                      编辑文档信息
                    </button>
                    <button onClick={toggleStar}>
                      <Icon name="star" />
                      {fav.includes(doc.id) ? '取消星标' : '添加星标'}
                    </button>
                    <button onClick={search}>
                      <Icon name="search" />
                      检索并引用碎片
                    </button>
                    {companionOnline() && (
                      <button onClick={sendCurrentSnippet}>
                        <Sparkles />
                        交给辉夜看看
                      </button>
                    )}
                    <button onClick={() => setDrawer({ kind: 'companion' })}>
                      <Icon name="clock" />
                      学习伴侣
                    </button>
                    <hr />
                    <button onClick={() => setModal('derivation')}>
                      <Icon name="sigma" />
                      公式推导键位与扩展
                    </button>
                    <button onClick={() => setTheme(theme === 'dark' ? 'light' : 'dark')}>
                      {theme === 'dark' ? <Sun /> : <Moon />}切换明暗主题
                    </button>
                    <button onClick={() => setModal('shortcuts')}>
                      <Keyboard />
                      快捷键帮助
                    </button>
                    {plugins.actions('toolbar').map((a) => (
                      <button key={a.id} onClick={() => a.run({ workspace: ws, documentId: doc.id })}>
                        {a.title}
                      </button>
                    ))}
                    <hr />
                    {ws.documents.length > 1 && (
                      <button
                        className="danger-item"
                        onClick={() => {
                          setDeleteTarget(doc)
                          setModal('delete-doc')
                        }}
                      >
                        <Trash2 />
                        删除当前文档
                      </button>
                    )}
                  </>
                }
              />
        ) : isConcept ? (
          <header className="workspace-compact-bar concept-bar">
            <div className="compact-bar-left">
              <IconButton
                label={collapsed ? '展开左侧栏' : '收起左侧栏'}
                onClick={() => setCollapsed(!collapsed)}
              >
                {collapsed ? <PanelLeftOpen /> : <PanelLeft />}
              </IconButton>
              <button
                type="button"
                className="back-to-reading"
                title="返回概念索引"
                aria-label="返回概念索引"
                onClick={() => {
                  setHub(true)
                  setDrawer(undefined)
                  setPdf(false)
                }}
              >
                <ArrowLeft size={15} aria-hidden="true" />
                <span>概念索引</span>
              </button>
              <h1 className="compact-doc-title" title={doc.title}>
                {doc.title}
              </h1>
            </div>
            <div className="compact-bar-right">
              <span
                className={'save-state ' + status}
                title={status === 'error' ? '保存异常' : status === 'saving' ? '正在保存' : '已保存到本地'}
              >
                <i />
                {status === 'error' ? '保存异常' : status === 'saving' ? '保存中' : ''}
              </span>
              <PageMenu>
                <div className="page-options-title">{doc.title}</div>
                <button onClick={() => setModal('rename')}>
                  <Icon name="pencil" />
                  重命名概念
                </button>
                <button onClick={() => setTheme(theme === 'dark' ? 'light' : 'dark')}>
                  {theme === 'dark' ? <Sun /> : <Moon />}
                  切换明暗主题
                </button>
                <button onClick={() => openSettings()}>
                  <Settings />
                  偏好设置
                </button>
                {ws.documents.length > 1 && <hr />}
                {ws.documents.length > 1 && (
                  <button
                    className="danger-item"
                    onClick={() => {
                      setDeleteTarget(doc)
                      setModal('delete-doc')
                    }}
                  >
                    <Trash2 />
                    删除概念
                  </button>
                )}
              </PageMenu>
            </div>
          </header>
        ) : (
          <header className="workspace-compact-bar">
                <div className="compact-bar-left">
                  <IconButton
                    label={collapsed ? '展开左侧栏' : '收起左侧栏'}
                    onClick={() => setCollapsed(!collapsed)}
                  >
                    {collapsed ? <PanelLeftOpen /> : <PanelLeft />}
                  </IconButton>
                  {backToReading}
                  <h1 className="compact-doc-title" title={doc.title}>
                    {doc.title}
                  </h1>
                  <div className="mode-switch" role="tablist" aria-label="工作区视图">
                    {modeInfo.map((m) => (
                      <button
                        role="tab"
                        aria-selected={mode === m.id}
                        key={m.id}
                        className={mode === m.id ? 'on' : ''}
                        onClick={() => switchMode(m.id)}
                      >
                        <m.icon />
                        {m.label}
                      </button>
                    ))}
                  </div>
                </div>
                <div className="compact-bar-right">
                  <button className="btn primary compact-add" onClick={() => add()} title="新建碎片 (N)">
                    <Plus />
                    新建碎片
                  </button>
                  {filterControl}
                  <span
                    className={'save-state ' + status}
                    title={status === 'error' ? '保存异常' : status === 'saving' ? '正在保存' : '已保存到本地'}
                  >
                    <i />
                    {status === 'error' ? '保存异常' : status === 'saving' ? '保存中' : ''}
                  </span>
                  <PageMenu>
                    <div className="page-options-title">{doc.title}</div>
                    <button onClick={() => setModal('rename')}>
                      <Icon name="pencil" />
                      编辑文档信息
                    </button>
                    <button onClick={toggleStar}>
                      <Icon name="star" />
                      {fav.includes(doc.id) ? '取消星标' : '添加星标'}
                    </button>
                    <button onClick={search}>
                      <Icon name="search" />
                      检索并引用碎片
                    </button>
                    {companionOnline() && (
                      <button
                        onClick={() => {
                          sendCurrentSnippet()
                          notify('已把当前文档摘要交给辉夜')
                        }}
                      >
                        <Sparkles />
                        交给辉夜看看
                      </button>
                    )}
                    <button onClick={() => setDrawer(drawer?.kind === 'companion' ? undefined : { kind: 'companion' })}>
                      <Icon name="clock" />
                      学习伴侣
                    </button>
                    <hr />
                    <button onClick={() => setModal('derivation')}>
                      <Icon name="sigma" />
                      公式推导键位与扩展
                    </button>
                    <button onClick={() => setTheme(theme === 'dark' ? 'light' : 'dark')}>
                      {theme === 'dark' ? <Sun /> : <Moon />}
                      切换明暗主题
                    </button>
                    <button onClick={() => openSettings()}>
                      <Settings />
                      偏好设置
                    </button>
                    <button onClick={exportDoc}>
                      <Download />
                      导出当前文档
                    </button>
                    <button onClick={() => setModal('shortcuts')}>
                      <Keyboard />
                      快捷键帮助
                    </button>
                    {plugins.actions('toolbar').map((a) => (
                      <button key={a.id} onClick={() => a.run({ workspace: ws, documentId: doc.id })}>
                        {a.title}
                      </button>
                    ))}
                    {ws.documents.length > 1 && <hr />}
                    {ws.documents.length > 1 && (
                      <button
                        className="danger-item"
                        onClick={() => {
                          setDeleteTarget(doc)
                          setModal('delete-doc')
                        }}
                      >
                        <Trash2 />
                        删除当前文档
                      </button>
                    )}
                  </PageMenu>
                </div>
              </header>
            )}
            <div className={'work-area ' + (pdf ? 'pdf-open' : '')}>
              {pdf && (
                <PdfReader
                  key={doc.id + '-' + pdfKey}
                  source={jumpSource || src}
                  onClose={() => setPdf(false)}
                  onPopout={popoutPdf}
                  viewMode={pdfViewMode}
                  onViewModeChange={setPdfViewMode}
                  cropInsetEnabled={cropInsetEnabled}
                  onStateChange={recordPdfState}
                  onSourceChange={(source) => {
                    if (jumpSource?.path === source.path && source.path !== src?.path) {
                      setJumpSource(source)
                      return
                    }
                    setJumpSource(undefined)
                    change((w) => editDocument(w, doc.id, { pdfSource: source }))
                  }}
                  onClip={(draft, meta) => {
                    void handleInstantPdfClip(draft, meta).catch((e) =>
                      notify(e instanceof Error ? e.message : '复制到剪贴板失败'),
                    )
                  }}
                  onStreamClip={handleStreamClip}
                  pdfStreamSession={doc.pdfStreamSession}
                  onStreamSessionChange={(session) => {
                    change((w) =>
                      editDocument(w, doc.id, {
                        pdfStreamSession: {
                          enabled: session.enabled,
                          lastSnappedPlacementId: null,
                        },
                      }),
                    )
                  }}
                />
              )}
              <div className="work-center">
                {isConcept ? (
                  <ConceptPage
                    ws={ws}
                    doc={doc}
                    initialSheet={conceptSheet}
                    editTitle={(title) => safe(() => change((w) => renameConceptDocument(w, doc.id, title)))}
                    editBody={(sheetSegmentId, body) => change((w) => editSegment(w, sheetSegmentId, { body }))}
                    createSheet={(title) =>
                      safe(() => {
                        change((w) => ensureConceptSheet(w, doc.id, title).workspace)
                        setConceptSheet(title)
                      })
                    }
                    ensureMainSheet={() =>
                      safe(() => change((w) => ensureConceptSheet(w, doc.id).workspace))
                    }
                    renameSheet={(sheetSegmentId, title) =>
                      safe(() => change((w) => renameConceptSheet(w, doc.id, sheetSegmentId, title)))
                    }
                    removeSheet={(sheetSegmentId) =>
                      safe(() => {
                        change((w) => removeConceptSheet(w, doc.id, sheetSegmentId))
                        setConceptSheet('')
                      })
                    }
                    updateSheetPlacement={(placementId, patch) =>
                      change((w) => updatePlacement(w, doc.id, placementId, patch))
                    }
                    onConcept={goConcept}
                    onInspect={inspectS}
                    conceptCandidates={conceptCandidatesFor}
                    resolveConceptPreview={conceptPreviewResolver}
                  />
                ) : mode === 'read' ? (
                  <div className="scroll-column">
                    <Reading
                      showSource={showPdf}
                      toggleStar={toggleStar}
                      starred={fav.includes(doc.id)}
                      rename={() => setModal('rename')}
                      linkCount={linkCount}
                      onClearFilters={tag || kind || frameFilter ? cleanFilters : undefined}
                      ws={ws}
                      doc={doc}
                      items={visible}
                      links={shownLinks}
                      inspect={inspect}
                      onConcept={goConcept}
                      openSegment={inspectS}
                      rowRefContextLines={rowRefContextLines}
                      formula={formulaProps}
                      onOpenRowRef={(segmentId, line) => {
                        const source = ws.segments[segmentId]
                        if (source) openSegmentWithLine(source, line)
                      }}
                      resolveConceptPreview={conceptPreviewResolver}
                    />
                    {doc.kind === 'concept' && <ConceptSources ws={ws} doc={doc} onInspect={inspectS} />}
                  </div>
                ) : (
                  <Canvas
                    links={shownLinks}
                    order={step?.order}
                    titlesOnly={titlesOnly}
                    key={doc.id}
                    ws={ws}
                    doc={doc}
                    items={canvasItems}
                    stagedItems={stagedForCanvas}
                    canvasMode={canvasMode}
                    onChangeCanvasMode={changeCanvasMode}
                    exploded={mode === 'history'}
                    spacingScale={canvasSpacing}
                    onInspect={inspect}
                    onContext={inspect}
                    onNew={add}
                    onMove={moveCard}
                    onScatterMove={moveCardScatter}
                    onScatterApply={applyScatterPositions}
                    onScatterAssign={assignScatterFrame}
                    onStagePlacements={mode === 'history' ? undefined : stagePlacements}
                    onStageAll={mode === 'history' ? undefined : stageAllCards}
                    onReleaseAll={mode === 'history' ? undefined : releaseAllCards}
                    onDropStaged={mode === 'history' ? undefined : dropStagedCard}
                    onRelate={relate}
                    onLink={(a, b, kind, label) =>
                      change((w) => upsertCanvasLink(w, doc.id, a, b, kind, label))
                    }
                    onUpdateLink={(a, b, patch) => change((w) => updateCanvasLink(w, a, b, patch))}
                    onRemoveLink={(a, b) => change((w) => removeCanvasLink(w, a, b))}
                    onCreateFrame={(title, memberIds, options) =>
                      frameChange((w) => createCanvasFrame(w, doc.id, title, memberIds, options))
                    }
                    onUpdateFrame={(frameId, patch) =>
                      patch.anchor ? frameChange((w) => updateCanvasFrame(w, doc.id, frameId, patch)) : change((w) => updateCanvasFrame(w, doc.id, frameId, patch))
                    }
                    onRemoveFrame={(frameId) => frameChange((w) => removeCanvasFrame(w, doc.id, frameId))}
                    onAssignFrame={(placementIds, positions, frameId) =>
                      frameChange((w) => {
                        let next = positions.size ? applyCanvasPositions(w, doc.id, positions) : w
                        for (const placementId of placementIds) next = assignPlacementToFrame(next, doc.id, placementId, frameId)
                        return next
                      })
                    }
                    onUndoFrame={undoFrame}
                    onToggleCollapse={(placementId) =>
                      change((w) => togglePlacementCollapse(w, doc.id, placementId))
                    }
                    onApplyPositions={(positions) =>
                      change((w) => applyCanvasPositions(w, doc.id, positions))
                    }
                    onDetach={(placementId) => {
                      change((w) => detach(w, doc.id, placementId))
                      notify('已脱离拼接')
                    }}
                    onRowDrop={handleRowDrop}
                    onConceptReference={pullConcept}
                    onReference={reference}
                    formula={formulaProps}
                    clearFilter={cleanFilters}
                  />
                )}
              </div>
              {drawer?.kind === 'search' && (
                <SearchPanel
                  ws={ws}
                  doc={doc}
                  query={query}
                  setQuery={setQuery}
                  close={() => setDrawer(undefined)}
                  reference={reference}
                  pullConcept={pullConcept}
                  inspect={inspectS}
                  openDoc={selectDoc}
                />
              )}
              {drawer?.kind === 'timeline' && (
                <Timeline
                  ws={ws}
                  doc={doc}
                  selected={step?.id}
                  selectStep={setHistoryStep}
                  close={() => {
                    setDrawer(undefined)
                    setHistoryStep(undefined)
                  }}
                  inspect={inspectS}
                />
              )}
              {drawer?.kind === 'plugin' && (
                <PluginPanel id={drawer.id} ws={ws} doc={doc} close={() => setDrawer(undefined)} />
              )}
              {drawer?.kind === 'companion' && (
                <Companion
                  ws={ws}
                  doc={doc}
                  initialTab={drawer.tab}
                  initialDeckId={drawer.deckId}
                  close={() => setDrawer(undefined)}
                />
              )}
              {(inspecting || drawer?.kind === 'new') && (
                <WritingDrawer
                  key={
                    drawer?.kind === 'new'
                      ? `${drawer.key}:${loaded}`
                      : drawer?.kind === 'inspect' && drawer.sessionKey
                        ? `${drawer.sessionKey}:${loaded}`
                        : `${inspecting!.id}:${activeP?.id ?? ''}:${loaded}`
                  }
                  ws={ws}
                  doc={doc}
                  placement={activeP}
                  segment={inspecting}
                  isNew={drawer?.kind === 'new'}
                  openDerivation={entry.panel === 'derive' && inspecting?.id === entry.segment?.id}
                  autoFocusBody={drawer?.kind === 'inspect' ? Boolean(drawer.autoFocusBody) : false}
                  initialDraft={drawer?.kind === 'new' ? drawer.draft : undefined}
                  suggestions={[...new Set([...allTags, ...ws.documents.map((d) => d.title)])]}
                  canGoBack={Boolean(
                    (drawer?.kind === 'inspect' || drawer?.kind === 'new') &&
                      drawer.stack &&
                      drawer.stack.length > 0,
                  )}
                  onGoBack={() =>
                    setDrawer((prev) => {
                      if (!prev || (prev.kind !== 'inspect' && prev.kind !== 'new') || !prev.stack?.length) {
                        return undefined
                      }
                      const nextStack = prev.stack.slice(0, -1)
                      const last = prev.stack[prev.stack.length - 1]
                      return {
                        kind: 'inspect',
                        segmentId: last.segmentId,
                        placementId: last.placementId,
                        stack: nextStack,
                      }
                    })
                  }
                  onClose={() => setDrawer(undefined)}
                  onLiveUpdate={
                    inspecting
                      ? (patch) => {
                          if (patch.title?.trim()) {
                            change((w) =>
                              bindPendingClipboardFormulas(
                                editSegment(w, inspecting.id, patch),
                                inspecting.id,
                              ),
                            )
                          }
                        }
                      : undefined
                  }
                  onCreate={(draft, focusBodyAfter, derivationLines) =>
                    safe(() => {
                      let createdSegmentId = ''
                      let createdPlacementId = ''
                      const dropPos = drawer?.kind === 'new' ? drawer.pos : undefined
                      const sessionKey = drawer?.kind === 'new' ? drawer.key : undefined
                      const formulaAttachment = drawer?.kind === 'new' ? drawer.formulaAttachment : undefined
                      change((w) => {
                        let next = formulaAttachment
                          ? addSegmentWithFormula(w, doc.id, draft, {
                              formulaAttachment,
                              position: dropPos,
                            })
                          : addSegment(w, doc.id, draft, dropPos)
                        const nextDoc = next.documents.find((d) => d.id === doc.id)
                        const lastItem = nextDoc?.items.at(-1)
                        if (lastItem) {
                          createdSegmentId = lastItem.segmentId
                          createdPlacementId = lastItem.id
                          next = bindPendingClipboardFormulas(next, lastItem.segmentId)
                          // 散点整理模式新建卡片：标记为待选，切到知识梳理时自动排在左侧待选框。
                          if (canvasMode === 'scatter')
                            next = setPlacementKnowledgeStaged(next, doc.id, [lastItem.id], true)
                          for (const block of derivationLines ?? []) {
                            next = togglePlacementDerivationBlock(
                              next,
                              doc.id,
                              lastItem.id,
                              block.line,
                              block.mode,
                            )
                          }
                        }
                        return next
                      })
                      setHub(false)
                      setTag('')
                      setKind('')
                      if (formulaAttachment) {
                        if (window.desktop) {
                          enqueueFormulaOcr(formulaAttachment.attachmentId, formulaAttachment.cropAsset)
                          notify('碎片已加入当前文档 · 后台识别中…')
                        } else {
                          notify('碎片已加入当前文档 · Web 预览保持原图')
                        }
                      }
                      if (createdSegmentId) {
                        setDrawer({
                          kind: 'inspect',
                          segmentId: createdSegmentId,
                          placementId: createdPlacementId,
                          autoFocusBody: focusBodyAfter,
                          sessionKey,
                          stack: [],
                        })
                      }
                      if (!formulaAttachment) notify('碎片已加入当前文档')
                    })
                  }
                  onSource={(source) => {
                    setHub(false)
                    setPdf(true)
                    setJumpSource(source)
                    setPdfKey((i) => i + 1)
                  }}
                  onConcept={goConcept}
                  conceptCandidates={conceptCandidatesFor}
                  resolveConceptPreview={conceptPreviewResolver}
                  onUpdatePlacement={(patch) => {
                    if (activeP) change((w) => updatePlacement(w, doc.id, activeP.id, patch))
                  }}
                  onDetach={() => {
                    if (activeP) change((w) => detach(w, doc.id, activeP.id))
                    notify('已拆离，双链记录已保留')
                  }}
                  onRemove={() =>
                    safe(() => {
                      if (activeP) change((w) => removePlacement(w, doc.id, activeP.id))
                      setDrawer(undefined)
                    })
                  }
                  onOpenSegment={(targetSeg, highlightLine) => {
                    const targetPlacement = doc.items.find((p) => p.segmentId === targetSeg.id)
                    setDrawer((prev) => {
                      const prevStack =
                        prev && (prev.kind === 'inspect' || prev.kind === 'new') && prev.stack
                          ? prev.stack
                          : []
                      const nextStack = inspecting
                        ? [...prevStack, { segmentId: inspecting.id, placementId: activeP?.id }]
                        : prevStack
                      return {
                        kind: 'inspect',
                        segmentId: targetSeg.id,
                        placementId: targetPlacement?.id,
                        stack: nextStack,
                        ...(highlightLine !== undefined ? { flashLine: highlightLine } : {}),
                      }
                    })
                  }}
                  onRemoveRowRef={(sourceSegmentId, refId) => {
                    if (inspecting) change((w) => removeRowLink(w, sourceSegmentId, inspecting.id, refId))
                  }}
                  onRemoveLink={(a, b) => change((w) => removeCanvasLink(w, a, b))}
                  flashLineIndex={drawer?.kind === 'inspect' ? drawer.flashLine : undefined}
                  rowRefContextLines={rowRefContextLines}
                  formula={formulaProps}
                />
              )}
            </div>
            {!manuscript && !isConcept && (
              <footer className="statusbar">
                <span>
                  <Layers2 />
                  {visible.length}
                  {visible.length !== doc.items.length ? '/' + doc.items.length : ''} 个碎片
                </span>
                <i />
                <span>
                  <Link2 />
                  {linkCount} 条双链
                </span>
                {(tag || kind || frameFilter) && (
                  <button onClick={cleanFilters}>
                    清除筛选 <X size={12} />
                  </button>
                )}
                <span className="status-right">
                  <HardDrive />
                  本地工作区
                </span>
              </footer>
            )}
          </>
        )}
      </main>
      {(modal === 'doc' || modal === 'concept' || modal === 'rename') && (
        <DocForm
          initial={modal === 'rename' ? doc : undefined}
          kind={modal === 'concept' ? 'concept' : modal === 'rename' ? doc.kind : 'document'}
          close={() => setModal(undefined)}
          save={(t, d) =>
            safe(() => {
              if (modal === 'rename') change((w) => editDocument(w, doc.id, { title: t, description: d }))
              else {
                const existing =
                  modal === 'concept' &&
                  ws.documents.find(
                    (v) => v.kind === 'concept' && v.title.toLocaleLowerCase() === t.toLocaleLowerCase(),
                  )
                if (existing) selectDoc(existing.id)
                else {
                  const created = addDocument(ws, t, modal === 'concept' ? 'concept' : 'document', d)
                  change(() => created)
                  selectDoc(created.documents.at(-1)!.id)
                }
              }
              setModal(undefined)
            })
          }
        />
      )}
      {modal === 'shortcuts' && (
        <Dialog title="工作台快捷操作" close={() => setModal(undefined)}>
          <div className="shortcut-list">
            {[
              ['检索整个笔记库', 'Ctrl / ⌘ + K'],
              ['新建碎片', 'N'],
              ['在指定位置记录', '双击画布空白处'],
              ['磁吸并调整成文顺序', '拖至目标卡片的上半部或下半部'],
              ['平移画布', '拖动空白处'],
              ['调整大纲层级', 'Tab / Shift + Tab'],
              ['关闭面板', 'Esc'],
            ].map(([k, v]) => (
              <div key={k}>
                <span>{k}</span>
                <kbd>{v}</kbd>
              </div>
            ))}
          </div>
        </Dialog>
      )}
      {modal === 'settings' && (
        <SettingsModal
          theme={theme}
          setTheme={setTheme}
          fontSize={fontSize}
          setFontSize={setFontSize}
          collapsed={collapsed}
          setCollapsed={setCollapsed}
          canvasSpacing={canvasSpacing}
          setCanvasSpacing={setCanvasSpacing}
          rowRefContextLines={rowRefContextLines}
          setRowRefContextLines={setRowRefContextLines}
          pdfViewMode={pdfViewMode}
          setPdfViewMode={setPdfViewMode}
          cropInsetEnabled={cropInsetEnabled}
          setCropInsetEnabled={setCropInsetEnabled}
          autoPromoteFormula={autoPromoteFormula}
          setAutoPromoteFormula={setAutoPromoteFormula}
          ocrStatus={ocrStatus}
          ocrDownload={ocrDownload}
          ocrBadge={ocrBadge}
          onOcrConfigure={handleOcrConfigure}
          onDownloadFormulaModel={() => void handleDownloadFormulaModel()}
          onCancelFormulaDownload={() => void handleCancelFormulaDownload()}
          onChooseFormulaModelDir={() => void handleChooseFormulaModelDir()}
          onOpenLibrary={() => setModal('library')}
          onOpenShortcuts={() => setModal('shortcuts')}
          onOpenDerivation={() => setModal('derivation')}
          onOpenChangelog={() => setModal('changelog')}
          updater={updaterState}
          onUpdaterConfigure={(patch) => void handleUpdaterConfigure(patch)}
          onUpdaterCheck={() => void handleUpdaterCheck()}
          onUpdaterDownload={() => void handleUpdaterDownload()}
          onUpdaterInstall={() => void handleUpdaterInstall()}
          onUpdaterOpenReleases={(url) => void handleUpdaterOpenReleases(url)}
          onPlugins={(id) => {
            setModal(undefined)
            setHub(false)
            setDrawer({ kind: 'plugin', id })
          }}
          companionPanel={
            <CompanionSettingsPanel
              onOpen={() => {
                setModal(undefined)
                setHub(false)
                setDrawer({ kind: 'companion' })
              }}
            />
          }
          close={() => {
            setModal(undefined)
            setSettingsCategory(undefined)
          }}
          version={APP_VERSION}
          initialCategory={settingsCategory}
        />
      )}
      {modal === 'whats-new' && (
        <Dialog title="本次更新" close={dismissWhatsNew}>
          <div className="form-root">
            <ul className="whats-new-list">
              {whatsNew.map((entry) => (
                <li key={entry.version}>
                  <b>v{entry.version}</b>
                  <ul>
                    {entry.items.map((item, i) => (
                      <li key={i}>{item}</li>
                    ))}
                  </ul>
                </li>
              ))}
            </ul>
            <div className="actions">
              <button
                className="btn"
                onClick={() => {
                  dismissWhatsNew()
                  setModal('changelog')
                }}
              >
                查看全部历史
              </button>
              <button className="btn primary" onClick={dismissWhatsNew}>
                知道了
              </button>
            </div>
          </div>
        </Dialog>
      )}
      {modal === 'changelog' && (
        <Dialog title="版本日志" close={() => setModal(undefined)}>
          <div className="changelog">
            {CHANGELOG.map((entry) => (
              <section className="changelog-item" key={entry.version}>
                <div className="changelog-ver">
                  v{entry.version}
                  <span>{entry.title}</span>
                </div>
                <ul>
                  {entry.items.map((item, i) => (
                    <li key={i}>{item}</li>
                  ))}
                </ul>
              </section>
            ))}
          </div>
        </Dialog>
      )}
      {modal === 'library' && (
        <Dialog title="本地笔记库" close={() => setModal(undefined)}>
          <div className="form-root">
            <div className="path-box">
              <FolderOpen />
              <div>
                <b>当前文件夹</b>
                <p>{path}</p>
              </div>
            </div>
            {window.desktop ? (
              <div className="actions">
                <button
                  className="btn"
                  onClick={() => void window.desktop?.revealVault().catch((e) => notify(String(e)))}
                >
                  在文件管理器中打开
                </button>
                <button
                  className="btn primary"
                  onClick={async () => {
                    try {
                      if (await openVault()) {
                        setModal(undefined)
                        setDrawer(undefined)
                        setPdf(false)
                        setTag('')
                        setKind('')
                        setHub(false)
                      }
                    } catch (e) {
                      notify(String(e))
                    }
                  }}
                >
                  切换笔记库
                </button>
              </div>
            ) : (
              <p className="muted">开发预览会将笔记保存在此浏览器中。桌面版支持选择本地 Markdown 文件夹。</p>
            )}
            <div className="bundle-card">
              <div className="bundle-head">
                <b>工作区数据包（网页版 ⇄ 桌面端）</b>
                <p>导出完整笔记库为 JSON 文件，再导入到另一端，或合并进当前库。</p>
              </div>
              <div className="actions">
                <button className="btn" onClick={() => void exportBundle()}>
                  <Download />
                  导出数据包
                </button>
                <button className="btn" onClick={() => bundleInput.current?.click()}>
                  <FileText />
                  导入数据包
                </button>
              </div>
              <input
                ref={bundleInput}
                type="file"
                accept=".json,.folio.json"
                hidden
                onChange={(e) => void onBundleFile(e)}
              />
              {bundlePreview && (
                <div className="bundle-preview">
                  <ul className="delete-impact">
                    <li>文档：{bundlePreview.stats.docs} 篇</li>
                    <li>概念：{bundlePreview.stats.concepts} 个</li>
                    <li>碎片：{bundlePreview.stats.segments} 个</li>
                    <li>资源：{bundlePreview.stats.assets} 个</li>
                    <li>导出时间：{bundlePreview.bundle.exportedAt}</li>
                  </ul>
                  <p className="muted">
                    「替换」会用数据包内容覆盖当前工作区；「合并」仅并入新增内容，保留现有笔记。
                  </p>
                  <div className="actions">
                    <button className="btn danger" onClick={() => void applyBundle('replace')}>
                      替换当前库
                    </button>
                    <button className="btn primary" onClick={() => void applyBundle('merge')}>
                      合并到当前库
                    </button>
                  </div>
                </div>
              )}
            </div>
          </div>
        </Dialog>
      )}
      {modal === 'reload' && (
        <Dialog title="重新读取本地文件？" close={() => setModal(undefined)}>
          <p>这会用磁盘上的笔记替换工作台中的内容。可以先导出当前文档保留修改。</p>
          <div className="actions">
            <button className="btn" onClick={() => setModal(undefined)}>
              返回
            </button>
            <button
              className="btn primary"
              onClick={async () => {
                try {
                  await reload()
                  setModal(undefined)
                  setDrawer(undefined)
                } catch (e) {
                  notify(String(e))
                }
              }}
            >
              重新读取
            </button>
          </div>
        </Dialog>
      )}
      {modal === 'delete-doc' &&
        deleteTarget &&
        (() => {
          const impact = documentDeleteImpact(ws, deleteTarget.id)
          return (
            <Dialog
              title="删除文档"
              close={() => {
                setModal(undefined)
                setDeleteTarget(undefined)
              }}
            >
              <div className="form-root">
                <p className="delete-summary">
                  确定删除{deleteTarget.kind === 'concept' ? '概念' : '文档'}《{deleteTarget.title}》吗？
                </p>
                <ul className="delete-impact">
                  <li>自有碎片：{impact.ownedSegments} 个</li>
                  <li>其他文档中的引用：{impact.externalRefs} 处</li>
                </ul>
                {impact.externalRefs > 0 ? (
                  <p className="muted">删除后，其他文档中引用这些碎片的卡片也会一并移除。</p>
                ) : null}
                <div className="actions">
                  <button
                    className="btn"
                    onClick={() => {
                      setModal(undefined)
                      setDeleteTarget(undefined)
                    }}
                  >
                    取消
                  </button>
                  <button className="btn danger" onClick={() => confirmDelete(deleteTarget)}>
                    删除
                  </button>
                </div>
              </div>
            </Dialog>
          )
        })()}
      {modal === 'derivation' && <DerivationSettingsModal onClose={() => setModal(undefined)} />}
      {rowDrop && ws.segments[rowDrop.source.segmentId] && (
        <Dialog
          title={`选择来源行（来自《${ws.segments[rowDrop.source.segmentId].title}》）`}
          close={() => setRowDrop(undefined)}
        >
          <div className="form-root row-pick">
            <button className="btn" onClick={() => confirmRowLink('whole')}>
              整张卡片（不限定具体行）
            </button>
            <div className="row-pick-list">
              {ws.segments[rowDrop.source.segmentId].body.split('\n').map((line, i) => {
                if (!line.trim()) return null
                return (
                  <button key={i} className="row-pick-item" onClick={() => confirmRowLink(i)}>
                    <span className="row-pick-idx">{i}</span>
                    <MarkdownContent text={line} />
                  </button>
                )
              })}
            </div>
          </div>
        </Dialog>
      )}
      {pdfFloating && (
        <PdfFloatingPanel
          title={src?.label || src?.path?.split('/').pop() || '论文原文'}
          onDock={() => {
            setJumpSource(pdfStateRef.current.source)
            setPdfFloating(false)
            setPdf(true)
          }}
        >
          <PdfReader
            key={doc.id + '-float'}
            source={jumpSource || src}
            onClose={() => {
              setJumpSource(pdfStateRef.current.source)
              setPdfFloating(false)
              setPdf(true)
            }}
            viewMode={pdfViewMode}
            onViewModeChange={setPdfViewMode}
            cropInsetEnabled={cropInsetEnabled}
            onStateChange={recordPdfState}
            onSourceChange={(source) => {
              if (jumpSource?.path === source.path && source.path !== src?.path) {
                setJumpSource(source)
                return
              }
              setJumpSource(undefined)
              change((w) => editDocument(w, doc.id, { pdfSource: source }))
            }}
            onClip={(draft, meta) => {
              void handleInstantPdfClip(draft, meta).catch((e) =>
                notify(e instanceof Error ? e.message : '复制到剪贴板失败'),
              )
            }}
            onStreamClip={handleStreamClip}
            pdfStreamSession={doc.pdfStreamSession}
            onStreamSessionChange={(session) => {
              change((w) =>
                editDocument(w, doc.id, {
                  pdfStreamSession: {
                    enabled: session.enabled,
                    lastSnappedPlacementId: null,
                  },
                }),
              )
            }}
          />
        </PdfFloatingPanel>
      )}
      <PairingBanner />
      {notice && (
        <div className="toast" role="status">
          <Check />
          {notice}
        </div>
      )}
    </div>
  )
}
