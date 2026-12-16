import {
  BookOpen,
  Check,
  ChevronDown,
  ChevronRight,
  ChevronUp,
  CircleHelp,
  Crop,
  Download,
  FileText,
  FolderOpen,
  GitBranch,
  Grip,
  HardDrive,
  Keyboard,
  Layers2,
  LayoutDashboard,
  Library,
  Link2,
  ListFilter,
  Moon,
  PanelLeft,
  PanelLeftClose,
  PanelLeftOpen,
  PanelRightOpen,
  Pencil,
  Plus,
  Search,
  Settings,
  Settings2,
  Shapes,
  Sigma,
  Sparkles,
  Star,
  Sun,
  Timer,
  Trash2,
  X,
} from 'lucide-react'
import { useCallback, useEffect, useRef, useState, type ChangeEvent, type ReactNode } from 'react'
import {
  addDocument,
  addRowLink,
  addSegment,
  addSegmentWithFormula,
  alignParallelBlockPositions,
  appendStreamClip,
  applyCanvasPositions,
  clampRowRefContextLines,
  completeSchedule,
  createCanvasFrame,
  DEFAULT_ROW_REF_CONTEXT_LINES,
  detach,
  documentDeleteImpact,
  editDocument,
  editSegment,
  exportMarkdown,
  exportWorkspaceBundleWithAssets,
  findLineIndex,
  fingerprint,
  flashcardSummary,
  dueSchedules,
  localReflow,
  locateFormulaLine,
  magnetize,
  markFormulaOcrResult,
  MAX_ROW_REF_CONTEXT_LINES,
  mergeWorkspaces,
  MIN_ROW_REF_CONTEXT_LINES,
  moveGroup,
  namedConcepts,
  nextDueFlashcard,
  parseWorkspaceBundle,
  plugins,
  promoteAllReadyFormulas,
  promoteFormulaAttachment,
  rateFlashcard,
  referenceConcept,
  referenceSegment,
  removeCanvasFrame,
  removeCanvasLink,
  removeDocument,
  removePlacement,
  removeRowLink,
  remapWorkspaceAssetPaths,
  revertFormulaAttachment,
  slicePatch,
  snoozeSchedule,
  togglePlacementCollapse,
  togglePlacementDerivationBlock,
  updateCanvasFrame,
  updateCanvasLink,
  updatePlacement,
  upsertCanvasLink,
  createFormulaAttachment,
  type DocumentKind,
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
import { WritingDrawer, MarkdownContent, type FormulaRenderProps } from './editor'
import { DerivationSettingsModal } from './editor/DerivationSettingsModal'
import { PdfReader, type PdfPopoutState, type PdfViewMode, type StreamClipMeta } from './pdf/PdfReader'
import { ScreenCaptureOverlay, type ScreenCaptureResult } from './pdf/ScreenCaptureOverlay'
import { archiveScreenCapture, captureScreenFrame } from './services/screenCapture'
import { change, download, downloadFile, flush, openVault, reload, useVault } from './services/vault'
import {
  cancelFormulaModelDownload,
  chooseFormulaModelDir,
  configureFormulaOcr,
  downloadFormulaModel,
  formulaOcrStatus,
  onFormulaDownloadProgress,
  scheduleFormulaOcr,
  type FormulaOcrDownloadProgress,
  type FormulaOcrStatus,
} from './services/formulaOcr'
import { importAsset, notifyAssetsChanged, readAsset } from './services/assets'
import { Canvas } from './ui/Canvas'
import { Concepts, ConceptSources, PluginPanel, Reading, SearchPanel, Timeline } from './ui/Panels'
import { Companion, CompanionSettingsPanel, PairingBanner } from './ui/Companion'
import { Dialog, IconButton, types } from './ui/common'
import { SettingsModal, type CategoryId } from './ui/SettingsModal'
import { APP_VERSION, CHANGELOG, unseenChangelog, type ChangelogEntry } from './core/changelog'
import { clampFontSize, DEFAULT_FONT_SIZE, fontScaleOf, MAX_FONT_SIZE, MIN_FONT_SIZE } from './core/fontSize'
import { writeClipboardText } from './utils/clipboard'
import {
  COMPANION_DEGRADED_NOTICE,
  companionOnline,
  companionSupported,
  companionVaultId,
  consumeCompanionWakeups,
  kaguyaQuietMode,
  onCompanionIncoming,
  onCompanionOnline,
  pushContextActivity,
  pushContextFocus,
  pushContextSnippet,
  pushFlashcardSummary,
  pushOfflineSnapshot,
  pushScheduleReminder,
  pushScheduleSnapshot,
  pushScheduleUpsert,
  pushScheduleRemove,
  refreshCompanionStatus,
  respondToCompanion,
  sendCompanionEvent,
  shareStudySnippetsEnabled,
  startCompanion,
  truncateForSnippet,
  useCompanion,
} from './services/companion'
import {
  CANVAS_SPACING_PRESETS,
  clampCanvasSpacing,
  DEFAULT_CANVAS_SPACING,
  MAX_CANVAS_SPACING,
  MIN_CANVAS_SPACING,
} from './core/canvasSpacing'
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

type Mode = 'canvas' | 'read' | 'history'
type NavEntry = { segmentId: string; placementId?: string }
type Drawer =
  | { kind: 'search' | 'timeline' }
  | { kind: 'inspect'; segmentId: string; placementId?: string; autoFocusBody?: boolean; sessionKey?: string; stack?: NavEntry[]; flashLine?: number }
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

type PendingClipboardFormula = {
  source: FormulaAttachmentSource
  cropAsset: string
  status: 'pending' | 'ready' | 'failed' | 'confirmed'
  latex?: string
  equationTag?: string
  attachmentId?: string
}

function stored<T>(key: string, fallback: T): T {
  try {
    return JSON.parse(localStorage.getItem('folio.ui.' + key) || 'null') ?? fallback
  } catch {
    return fallback
  }
}
function keep(key: string, v: unknown) {
  try {
    localStorage.setItem('folio.ui.' + key, JSON.stringify(v))
  } catch {
    /* UI preferences are optional. */
  }
}

function stripLinePrefix(line: string): string {
  return (/^(?:\s*(?:[-*+]\s+|\d+[.)]\s+)?)?([\s\S]*)$/.exec(line)?.[1] ?? line).trim()
}

function bindPendingClipboardFormulasToSegment(
  ws: Workspace,
  segmentId: string,
  pendingEntries: Iterable<PendingClipboardFormula>,
): { workspace: Workspace; bound: boolean } {
  const segment = ws.segments[segmentId]
  if (!segment) return { workspace: ws, bound: false }
  const lines = segment.body.replace(/\r\n/g, '\n').split('\n')
  let next = ws
  let bound = false
  for (const entry of pendingEntries) {
    const existing = Object.values(next.formulaAttachments ?? {}).find(
      (attachment) => attachment.cardId === segmentId && attachment.cropAsset === entry.cropAsset,
    )
    if (existing) {
      entry.attachmentId = existing.id
      continue
    }
    let lineIndex = lines.findIndex((line) => line.includes(entry.cropAsset) || line.includes(entry.cropAsset.replace(/^\.\.\//, '')))
    let displayMode: 'image' | 'latex' = 'image'
    if (lineIndex < 0 && entry.latex) {
      const spaced = `$$ ${entry.latex.trim()} $$`
      const compact = `$$${entry.latex.trim()}$$`
      lineIndex = lines.findIndex((line) => {
        const content = stripLinePrefix(line)
        return content === spaced || content === compact
      })
      if (lineIndex >= 0) displayMode = 'latex'
    }
    if (lineIndex < 0) continue
    const line = lines[lineIndex] ?? ''
    const anchor = slicePatch(segment, lineIndex).sliceAnchor
    const attachment =
      displayMode === 'image'
        ? {
            ...createFormulaAttachment(segment, entry.cropAsset, entry.source, undefined, entry.attachmentId),
            ocrStatus: entry.status,
            ...(entry.latex ? { candidateLatex: entry.latex } : {}),
            ...(entry.equationTag !== undefined ? { equationTag: entry.equationTag } : {}),
          }
        : {
            id: entry.attachmentId ?? 'fa-' + crypto.randomUUID(),
            cardId: segmentId,
            lineHash: anchor?.hash ?? fingerprint(line),
            ...(anchor ? { anchor } : {}),
            source: entry.source,
            cropAsset: entry.cropAsset,
            ocrStatus: 'confirmed' as const,
            displayMode: 'latex' as const,
            ...(entry.latex ? { candidateLatex: entry.latex } : {}),
            ...(entry.equationTag !== undefined ? { equationTag: entry.equationTag } : {}),
            updatedAt: new Date().toISOString(),
          }
    entry.attachmentId = attachment.id
    if (displayMode === 'latex') entry.status = 'confirmed'
    next = {
      ...next,
      formulaAttachments: {
        ...(next.formulaAttachments ?? {}),
        [attachment.id]: attachment,
      },
    }
    bound = true
  }
  return { workspace: next, bound }
}

const modeInfo = [
  { id: 'canvas', label: '碎片画布', icon: LayoutDashboard },
  { id: 'read', label: '连贯文档', icon: FileText },
  { id: 'history', label: '思维回溯', icon: GitBranch },
] as const

function Logo() {
  return (
    <span className="brand-icon">
      <img src={import.meta.env.BASE_URL + 'folio.svg'} alt="" />
    </span>
  )
}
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
function PdfFloatingPanel({ title, onDock, children }: { title: string; onDock: () => void; children: ReactNode }) {
  const ref = useRef<HTMLDivElement>(null)
  const drag = useRef<{ x: number; y: number; left: number; top: number } | null>(null)
  return (
    <div ref={ref} className="en-reader-floating" style={{ left: 'max(16px, calc(100vw - 500px))', top: '12vh' }}>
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
          el.style.left = d.left + (e.clientX - d.x) + 'px'
          el.style.top = d.top + (e.clientY - d.y) + 'px'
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
      <div className="boot">
        <Logo />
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
  const [current, setCurrent] = useState(() => stored('current.' + path, ws.documents[0]?.id || ''))
  const doc = ws.documents.find((d) => d.id === current) || ws.documents[0]
  const [mode, setMode] = useState<Mode>(() =>
    stored('mode.' + path + doc?.id, doc?.id === 'transformer' ? 'canvas' : 'read'),
  )
  const [hub, setHub] = useState(false),
    [collapsed, setCollapsed] = useState(() => localStorage.getItem('folio.sidebarCollapsed') === '1'),
    [pdf, setPdf] = useState(false)
  const [pdfFloating, setPdfFloating] = useState(false)
  const [pdfDetached, setPdfDetached] = useState(false)
  const [pdfViewMode, setPdfViewMode] = useState<PdfViewMode>(() =>
    stored('pdfViewMode', 'continuous'),
  )
  const [cropInsetEnabled, setCropInsetEnabled] = useState(() => stored('cropInsetEnabled', true))
  const pdfStateRef = useRef<PdfPopoutState>({})
  const [capture, setCapture] = useState<{ canvas: HTMLCanvasElement } | null>(null)
  const [headerCollapsed, setHeaderCollapsed] = useState(
    () => localStorage.getItem('folio.headerCollapsed') === '1',
  )
  useEffect(() => {
    localStorage.setItem('folio.headerCollapsed', headerCollapsed ? '1' : '0')
  }, [headerCollapsed])
  useEffect(() => {
    localStorage.setItem('folio.sidebarCollapsed', collapsed ? '1' : '0')
  }, [collapsed])
  const hideChrome = !hub && headerCollapsed
  const [drawer, setDrawer] = useState<Drawer>(),
    [query, setQuery] = useState('')
  const [tag, setTag] = useState(''),
    [kind, setKind] = useState(''),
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
  >()
  const [notice, setNotice] = useState('')
  const [settingsCategory, setSettingsCategory] = useState<CategoryId | undefined>()
  const [theme, setTheme] = useState(() => stored('theme', 'light')),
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
  const [jumpSource, setJumpSource] = useState<Source>()
  const [autoPromoteFormula, setAutoPromoteFormula] = useState(() => stored('autoPromoteFormula', true))
  const autoPromoteFormulaRef = useRef(autoPromoteFormula)
  autoPromoteFormulaRef.current = autoPromoteFormula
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
  const [layoutRequest, setLayoutRequest] = useState(0)
  const workspaceRef = useRef(ws)
  workspaceRef.current = ws
  const [historyStep, setHistoryStep] = useState<string>()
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
  const pendingClipboardFormulasRef = useRef(new Map<string, PendingClipboardFormula>())
  const pop = useRef<HTMLDivElement>(null)
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  const notify = useCallback((text: string) => {
    setNotice(text)
    clearTimeout(timer.current)
    timer.current = setTimeout(() => setNotice(''), 3300)
  }, [])
  useEffect(() => {
    document.documentElement.dataset.theme = theme
    keep('theme', theme)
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
  useEffect(() => startCompanion(), [])
  const companion = useCompanion()
  const companionVaultRef = useRef('')
  companionVaultRef.current = companionVaultId(path)
  const schedulePushRef = useRef<Record<string, string>>({})
  const remindedRef = useRef<Record<string, string>>({})
  const activeSinceRef = useRef(Date.now())
  // 日程变化时向已认证在线连接补推 snapshot（切库）/ upsert / remove，并刷新离线快照。
  useEffect(() => {
    const vaultId = companionVaultRef.current
    if (!companionSupported()) return
    void refreshCompanionStatus().then(() => {
      // 切库 / 首次加载时补推全量日程快照（vaultId 由状态刷新后确定）。
      if (companionVaultRef.current) pushScheduleSnapshot(workspaceRef.current, companionVaultRef.current)
    })
    const previous = schedulePushRef.current
    const current = ws.schedules ?? {}
    const currentKeys = Object.keys(current)
    for (const id of currentKeys) {
      const serialized = JSON.stringify(current[id])
      if (vaultId && previous[id] !== serialized) pushScheduleUpsert(ws, vaultId, id)
    }
    if (vaultId) {
      for (const id of Object.keys(previous)) if (!(id in current)) pushScheduleRemove(vaultId, id)
    }
    schedulePushRef.current = Object.fromEntries(currentKeys.map((id) => [id, JSON.stringify(current[id])]))
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ws.schedules, companion.status?.activeVaultId])
  // 闪卡排期变化后推送权威摘要。
  useEffect(() => {
    if (!companionSupported() || !companionVaultRef.current) return
    pushFlashcardSummary(ws, companionVaultRef.current)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ws.flashcards, ws.flashcardDecks, companion.status?.activeVaultId])
  // 离线快照（日程 + 闪卡摘要）变更时刷新（主进程负责 2s 防抖 + 关闭前写入）。
  useEffect(() => {
    if (!companionSupported() || !companionVaultRef.current) return
    pushOfflineSnapshot(ws, companionVaultRef.current, path.split(/[\\/]/).filter(Boolean).pop() ?? path, shareStudySnippetsEnabled())
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ws.schedules, ws.flashcards, ws.flashcardDecks, companion.status?.activeVaultId, companion.status?.shareStudySnippets])
  // 日程到点提醒（辉夜非 quiet 模式时发送）。
  useEffect(() => {
    if (!companionSupported()) return
    const timer = setInterval(() => {
      const vaultId = companionVaultRef.current
      if (!vaultId) return
      const now = new Date()
      for (const item of dueSchedules(Object.values(workspaceRef.current.schedules ?? {}), now)) {
        const reminderKey = `${item.startAt}|${item.snoozedUntil ?? ''}|${item.completed ? '1' : '0'}`
        if (remindedRef.current[item.id] === reminderKey) continue
        remindedRef.current[item.id] = reminderKey
        pushScheduleReminder(workspaceRef.current, vaultId, item.id, kaguyaQuietMode())
      }
    }, 30_000)
    return () => clearInterval(timer)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [companion.status?.activeVaultId])
  // 文档聚焦 / 视图切换推送 context.focus（500ms 防抖）。
  useEffect(() => {
    if (!companionSupported() || !doc) return
    const timer = setTimeout(() => {
      if (!companionVaultRef.current) return
      pushContextFocus(companionVaultRef.current, {
        vaultName: path.split(/[\\/]/).filter(Boolean).pop() ?? path,
        documentId: doc.id,
        documentTitle: doc.title,
        viewMode: mode === 'read' ? 'reading' : 'canvas',
      })
    }, 500)
    return () => clearTimeout(timer)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [doc?.id, mode, companion.status?.activeVaultId])
  // 处理 Kaguya → Folio 业务请求：更新 Workspace 后返回成功响应，并补推权威 upsert。
  useEffect(() => {
    if (!companionSupported()) return
    return onCompanionIncoming(({ socketId, message }) => {
      const reply = (type: string, payload?: Record<string, unknown>) =>
        respondToCompanion({ socketId, replyTo: message.id, type, payload })
      const vaultId = companionVaultRef.current
      try {
        if (message.type === 'schedule.complete') {
          const scheduleId = String(message.payload.scheduleId ?? '')
          const completed = Boolean(message.payload.completed)
          let updated = workspaceRef.current
          change((w) => {
            updated = completeSchedule(w, scheduleId, completed)
            return updated
          })
          reply(message.type, { ok: true, data: { scheduleId, completed } })
          pushScheduleUpsert(updated, vaultId, scheduleId)
        } else if (message.type === 'schedule.snooze') {
          const scheduleId = String(message.payload.scheduleId ?? '')
          const minutes = Number(message.payload.minutes ?? 10)
          let updated = workspaceRef.current
          change((w) => {
            updated = snoozeSchedule(w, scheduleId, minutes)
            return updated
          })
          reply(message.type, { ok: true, data: { scheduleId, minutes } })
          pushScheduleUpsert(updated, vaultId, scheduleId)
        } else if (message.type === 'schedule.open') {
          const scheduleId = String(message.payload.scheduleId ?? '')
          setHub(false)
          setDrawer({ kind: 'companion', tab: 'schedule' })
          const schedule = ws.schedules?.[scheduleId]
          if (schedule?.link?.documentId && ws.documents.some((d) => d.id === schedule.link!.documentId)) {
            selectDoc(schedule.link!.documentId)
          }
          reply(message.type, { ok: true, data: { scheduleId } })
        } else if (message.type === 'flashcard.quiz.request') {
          const deckId = message.payload.deckId ? String(message.payload.deckId) : null
          const card = nextDueFlashcard(workspaceRef.current, deckId)
          if (!card) reply(message.type, { ok: false, error: { code: 'NOT_FOUND', message: '当前库中没有到期闪卡', retryable: false } })
          else {
            const deck = workspaceRef.current.flashcardDecks?.[card.deckId]
            reply(message.type, {
              ok: true,
              data: {
                cardId: card.id,
                deckId: card.deckId,
                deckTitle: deck?.title ?? '',
                front: truncateForSnippet(card.front),
                hint: truncateForSnippet(card.hint),
                back: truncateForSnippet(card.back),
                format: 'markdown+latex',
                dueAt: card.dueAt,
              },
            })
          }
        } else if (message.type === 'flashcard.quiz.rate') {
          const cardId = String(message.payload.cardId ?? '')
          const rating = String(message.payload.rating ?? 'good') as 'again' | 'hard' | 'good' | 'easy'
          let updated = workspaceRef.current
          change((w) => {
            updated = rateFlashcard(w, cardId, rating)
            return updated
          })
          reply(message.type, { ok: true, data: { cardId, rating } })
          pushFlashcardSummary(updated, vaultId)
        } else if (message.type === 'flashcard.openReview') {
          const deckId = message.payload.deckId ? String(message.payload.deckId) : null
          setHub(false)
          setDrawer({ kind: 'companion', tab: 'flashcard', deckId: deckId ?? undefined })
          reply(message.type, { ok: true, data: { deckId } })
        } else if (message.type === 'kaguya.feed.refresh') {
          reply(message.type, { ok: true, data: { refreshedAt: new Date().toISOString() } })
          pushScheduleSnapshot(workspaceRef.current, vaultId)
          pushFlashcardSummary(workspaceRef.current, vaultId)
        } else {
          reply(message.type, { ok: false, error: { code: 'UNSUPPORTED_CAPABILITY', message: '暂不支持的消息类型', retryable: false } })
        }
      } catch (error) {
        reply(message.type, { ok: false, error: { code: 'NOT_FOUND', message: error instanceof Error ? error.message : '操作失败', retryable: false } })
      }
    })
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ws])
  // 冷启动 / second-instance 唤醒动作：一并消费并导航。
  useEffect(() => {
    if (!companionSupported()) return
    let disposed = false
    void consumeCompanionWakeups().then((actions) => {
      if (disposed) return
      for (const action of actions) applyWakeup(action)
    })
    return () => {
      disposed = true
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])
  // 配对 / 重连后第一时间补推当前库的 context.focus / schedule.snapshot / flashcard.summary。
  useEffect(() => {
    if (!companionSupported()) return
    return onCompanionOnline(() => {
      const vaultId = companionVaultRef.current
      pushScheduleSnapshot(workspaceRef.current, vaultId)
      pushFlashcardSummary(workspaceRef.current, vaultId)
      if (doc)
        pushContextFocus(vaultId, {
          vaultName: path.split(/[\\/]/).filter(Boolean).pop() ?? path,
          documentId: doc.id,
          documentTitle: doc.title,
          viewMode: mode === 'read' ? 'reading' : 'canvas',
        })
    })
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [doc?.id, mode])
  // context.activity（≥30s 节流或 active/idle 切换及里程碑时发送）。
  useEffect(() => {
    if (!companionSupported()) return
    const started = Date.now()
    let lastState: 'active' | 'idle' = 'active'
    let lastSent = 0
    const touch = () => {
      activeSinceRef.current = Date.now()
    }
    window.addEventListener('pointerdown', touch)
    window.addEventListener('keydown', touch)
    const tick = setInterval(() => {
      const idleFor = Date.now() - activeSinceRef.current
      const nowState: 'active' | 'idle' = idleFor > 120_000 ? 'idle' : 'active'
      const now = Date.now()
      if (nowState !== lastState || now - lastSent >= 30_000) {
        lastState = nowState
        lastSent = now
        pushContextActivity(companionVaultRef.current, {
          state: nowState,
          continuousActiveSec: Math.round((Date.now() - started) / 1000),
        })
      }
    }, 5_000)
    const offMilestone = plugins.on('bubble:created', () => {
      pushContextActivity(companionVaultRef.current, { state: 'active', continuousActiveSec: 0, milestone: 'bubble_created', milestoneLabel: '记录了一张新卡片' })
    })
    return () => {
      clearInterval(tick)
      offMilestone()
      window.removeEventListener('pointerdown', touch)
      window.removeEventListener('keydown', touch)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])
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
  function selectDoc(id: string) {
    setHistoryStep(undefined)
    setCurrent(id)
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
  function applyWakeup(action: { action: string; id?: string | null; deck?: string | null; doc?: string | null }) {
    setModal(undefined)
    setHub(false)
    setPdf(false)
    if (action.action === 'schedule.open') {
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
  function relate(id: string, target: string, side: 'left' | 'right' | 'top' | 'bottom', heights: Record<string, number>) {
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
  function moveCard(id: string, x: number, y: number, altKey: boolean) {
    change((w) => {
      if (altKey) return moveGroup(w, doc.id, id, x, y)
      const moved = moveGroup(w, doc.id, id, x, y)
      const ndoc = moved.documents.find((d) => d.id === doc.id)
      if (!ndoc) return moved
      const current = new Map(ndoc.items.map((item) => [item.id, { x: item.x, y: item.y }]))
      const aligned = alignParallelBlockPositions(ndoc, moved.links, current, id)
      return applyCanvasPositions(moved, doc.id, aligned)
    })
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
  function goConcept(name: string) {
    const d = ws.documents.find((d) => d.kind === 'concept' && d.title === name)
    if (d) {
      selectDoc(d.id)
      setMode('read')
      return
    }
    change((w) => {
      const next = addDocument(w, name, 'concept')
      selectDoc(next.documents.at(-1)!.id)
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
  function bindPendingClipboardFormulas(ws: Workspace, segmentId: string): Workspace {
    if (!pendingClipboardFormulasRef.current.size) return ws
    return bindPendingClipboardFormulasToSegment(ws, segmentId, pendingClipboardFormulasRef.current.values()).workspace
  }
  function enqueueFormulaOcr(attachmentId: string, cropAsset: string) {
    if (!window.desktop) {
      notify('Web 预览保持原图')
      return
    }
    scheduleFormulaOcr(cropAsset, (result) => {
      change((w) => {
        let next = markFormulaOcrResult(w, attachmentId, result)
        if (result.ok && autoPromoteFormulaRef.current) next = promoteFormulaAttachment(next, attachmentId)
        return next
      })
      if (result.ok && !autoPromoteFormulaRef.current) notify('公式识别完成，可一键转正')
    })
  }
  function rememberPendingClipboardFormula(source: FormulaAttachmentSource, cropAsset: string) {
    const existing = pendingClipboardFormulasRef.current.get(cropAsset)
    const entry: PendingClipboardFormula = {
      source,
      cropAsset,
      status: existing?.status ?? 'pending',
      ...(existing?.latex ? { latex: existing.latex } : {}),
      ...(existing?.equationTag !== undefined ? { equationTag: existing.equationTag } : {}),
      ...(existing?.attachmentId ? { attachmentId: existing.attachmentId } : {}),
    }
    pendingClipboardFormulasRef.current.set(cropAsset, entry)
    return entry
  }
  function enqueueClipboardFormulaOcr(entry: PendingClipboardFormula) {
    if (!window.desktop) return
    scheduleFormulaOcr(entry.cropAsset, (result) => {
      const latest = pendingClipboardFormulasRef.current.get(entry.cropAsset) ?? entry
      latest.status = result.ok ? 'ready' : 'failed'
      latest.latex = result.latex
      latest.equationTag = result.equationTag
      pendingClipboardFormulasRef.current.set(entry.cropAsset, latest)
      if (latest.attachmentId) {
        change((w) => {
          let next = markFormulaOcrResult(w, latest.attachmentId!, result)
          if (result.ok && autoPromoteFormulaRef.current) next = promoteFormulaAttachment(next, latest.attachmentId!)
          return next
        })
        if (result.ok && !autoPromoteFormulaRef.current) notify('公式识别完成，可一键转正')
        return
      }
      if (!result.ok || !result.latex || !autoPromoteFormulaRef.current) return
      void writeClipboardText(`$$ ${result.latex} $$`)
        .then(() => notify('公式已识别并更新到剪贴板，可直接粘贴'))
        .catch(() => notify('公式已识别，可直接粘贴 LaTeX'))
    })
  }
  async function handleInstantPdfClip(draft: SegmentDraft, meta?: StreamClipMeta) {
    if (draft.kind === 'image') {
      const markdown = draft.body ?? ''
      if (!markdown) return
      await writeClipboardText(markdown)
      if (window.desktop && meta?.formulaAttachment) {
        const entry = rememberPendingClipboardFormula(meta.formulaAttachment.source, meta.formulaAttachment.cropAsset)
        enqueueClipboardFormulaOcr(entry)
        notify('已复制公式图到剪贴板 · 后台识别中…')
      } else {
        notify('已复制图片到剪贴板')
      }
      return
    }
    await writeClipboardText(draft.body ?? '')
    notify('已复制选中文字到剪贴板')
  }
  function retryFormulaOcr(attachmentId: string) {
    const attachment = ws.formulaAttachments?.[attachmentId]
    if (!attachment) return
    if (!window.desktop) {
      notify('Web 预览版保持高清原图')
      return
    }
    enqueueFormulaOcr(attachmentId, attachment.cropAsset)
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
    const excerpt = [doc.title, ...doc.items.slice(0, 3).map((p) => ws.segments[p.segmentId]?.body ?? '')].join('\n\n')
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
  function handleScreenCaptureClip(draft: SegmentDraft, meta: StreamClipMeta) {
    if (doc.pdfStreamSession?.enabled) handleStreamClip(draft, meta)
    else {
      void handleInstantPdfClip(draft, meta).catch((e) => notify(e instanceof Error ? e.message : '复制到剪贴板失败'))
    }
  }
  async function startScreenCapture() {
    if (window.desktop) {
      try {
        await window.desktop.screenCapture.start()
      } catch (e) {
        notify(e instanceof Error ? e.message : '屏幕截取失败')
      }
    } else {
      const canvas = await captureScreenFrame()
      if (!canvas) {
        notify('当前浏览器不支持屏幕截取，或已取消')
        return
      }
      setCapture({ canvas })
    }
  }
  function popoutPdf() {
    const state: PdfPopoutState = {
      ...pdfStateRef.current,
      source: pdfStateRef.current.source ?? src,
      cropInsetEnabled,
      theme,
    }
    if (window.desktop) {
      void window.desktop.pdfWindow.open(state).catch((e) => notify(String(e)))
      setPdf(false)
      setPdfDetached(true)
    } else {
      setPdfFloating(true)
      setPdf(false)
    }
  }
  function togglePdfEntry() {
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
        notify('此公式来自屏幕截取，无 PDF 来源')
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
          ? `已导出 ${docCount} 篇文档、${exported.assetCount} 个资源；${exported.skippedAssets.length} 个过大 PDF 已跳过`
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
      for (const [oldPath, bytes] of Object.entries(bundlePreview.assets)) {
        const ext = /\.[A-Za-z0-9]+$/.exec(oldPath)?.[0] ?? '.bin'
        const fileName = 'bundle-import' + ext
        const nextPath = await importAsset(fileName, bytes)
        importedPathMap.set(oldPath, nextPath)
      }
      const importedWorkspace = remapWorkspaceAssetPaths(bundlePreview.workspace, importedPathMap)
      if (mode === 'replace') change(() => importedWorkspace)
      else change((w) => mergeWorkspaces(remapWorkspaceAssetPaths(w, importedPathMap), importedWorkspace).workspace)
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
    if (whatsNewShownRef.current) return
    const unseen = unseenChangelog(stored('lastSeenVersion', ''), APP_VERSION)
    if (!unseen.length) return
    whatsNewShownRef.current = true
    setWhatsNew(unseen)
    setModal((m) => m ?? 'whats-new')
  }, [])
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
    function onKey(e: KeyboardEvent) {
      if (e.altKey && e.shiftKey && (e.key === 'S' || e.key === 's')) {
        const active = (e.target as HTMLElement)?.closest('input,textarea,select,[contenteditable=true]')
        if (active) return
        e.preventDefault()
        void startScreenCapture()
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  })
  useEffect(() => {
    const pdfWin = window.desktop?.pdfWindow
    if (!pdfWin) return
    const offClip = pdfWin.onClip((payload) => {
      const p = payload as { draft?: SegmentDraft; meta?: StreamClipMeta; streaming?: boolean } | null
      if (!p?.draft) return
      if (p.streaming) handleStreamClip(p.draft, p.meta ?? {})
      else void handleInstantPdfClip(p.draft, p.meta).catch((e) => notify(e instanceof Error ? e.message : '复制到剪贴板失败'))
    })
    const offDock = pdfWin.onDock((state) => {
      pdfStateRef.current = { ...pdfStateRef.current, ...(state ?? {}) }
      setPdfFloating(false)
      setPdfDetached(false)
      setJumpSource(state?.source)
      setPdfKey((i) => i + 1)
      setPdf(true)
      if (state?.source) change((w) => editDocument(w, doc.id, { pdfSource: state.source }))
    })
    const offClosed = pdfWin.onClosed(() => {
      setPdfFloating(false)
      setPdfDetached(false)
      setJumpSource(pdfStateRef.current.source)
      setPdfKey((i) => i + 1)
      setPdf(true)
    })
    const offState = pdfWin.onState((p) => {
      pdfStateRef.current = { ...pdfStateRef.current, ...(p ?? {}) }
    })
    return () => {
      offClip()
      offDock()
      offClosed()
      offState()
    }
  }, [doc?.id])
  useEffect(() => {
    const sc = window.desktop?.screenCapture
    if (!sc) return
    return sc.onClip((clip) => {
      const draft: SegmentDraft = {
        title: clip.mode === 'chart' ? '图表 · 屏幕截取' : '公式 · 屏幕截取',
        body: '![](' + clip.assetPath + ')',
        kind: 'image',
        source: { type: 'image', path: clip.assetPath, label: '屏幕截取' },
      }
      const meta: StreamClipMeta = { estimatedHeight: clip.estimatedHeight }
      if (clip.mode === 'formula') {
        meta.formulaAttachment = {
          source: { pdfHash: '', pdfPath: '', page: 1, rect: [0, 0, 1, 1] },
          cropAsset: clip.assetPath,
        }
      }
      handleScreenCaptureClip(draft, meta)
    })
  }, [doc?.id])
  if (!doc)
    return (
      <div className="boot">
        <Logo />
        <h2>笔记库中还没有文档</h2>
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
    return (
      s &&
      (!tag || conceptsOf(s).some((name) => name === tag || name.startsWith(tag + '/'))) &&
      (!kind || s.kind === kind)
    )
  })
  const ids = new Set(doc.items.map((p) => p.segmentId)),
    linkCount = ws.links.filter((l) => ids.has(l.a) && ids.has(l.b)).length
  const readyFormulaCount = Object.values(ws.formulaAttachments ?? {}).filter(
    (a) => a.ocrStatus === 'ready' && a.displayMode === 'image' && ws.segments[a.cardId]?.documentId === doc.id,
  ).length
  const inspecting = drawer?.kind === 'inspect' ? ws.segments[drawer.segmentId] : undefined
  const activeP = drawer?.kind === 'inspect' ? doc.items.find((p) => p.id === drawer.placementId) : undefined
  const src =
    doc.pdfSource || doc.items.map((p) => ws.segments[p.segmentId]?.source).find((s) => s?.type === 'pdf')
  const cleanFilters = () => {
    setTag('')
    setKind('')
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
  return (
    <div className={'app-shell ' + (collapsed ? 'sidebar-closed' : '')}>
      <aside className="sidebar">
        <div className="brand">
          <Logo />
          <b>拾序</b>
          <span>Folio</span>
          <button
            type="button"
            className="brand-collapse"
            aria-label="收起左侧栏"
            title="收起左侧栏"
            onClick={() => setCollapsed(true)}
          >
            <PanelLeftClose size={16} />
          </button>
        </div>
        <button className="sidebar-search" onClick={search}>
          <Search />
          <span>搜索笔记库</span>
          <kbd>Ctrl K</kbd>
        </button>
        <div className="side-scroll">
          <div className="side-heading">工作空间</div>
          <button
            className={'side-nav ' + (!hub ? 'active' : '')}
            onClick={() => {
              setHub(false)
              setDrawer(undefined)
            }}
          >
            <LayoutDashboard />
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
            <Shapes />
            概念索引
          </button>
          <button
            className={'side-nav ' + ((pdf || pdfDetached) && !hub ? 'active' : '')}
            onClick={togglePdfEntry}
          >
            <BookOpen />
            阅读 PDF
          </button>
          <button className="side-nav" onClick={() => void startScreenCapture()}>
            <Crop />
            屏幕截取
            <kbd className="side-kbd">Alt+Shift+S</kbd>
          </button>
          <button
            className={'side-nav ' + (drawer?.kind === 'companion' ? 'active' : '')}
            onClick={() => {
              setHub(false)
              setDrawer(drawer?.kind === 'companion' ? undefined : { kind: 'companion' })
            }}
          >
            <Timer />
            学习伴侣
          </button>
          <div className="side-divider" />
          <div className="side-heading">
            <span>{sortStar ? '星标文档' : '我的文档'}</span>
            <span className="head-actions">
              <IconButton
                label={sortStar ? '显示全部文档' : '只看星标文档'}
                onClick={() => setSortStar(!sortStar)}
              >
                <Star className={sortStar ? 'filled' : ''} />
              </IconButton>
              <IconButton label="新建文档" onClick={() => setModal('doc')}>
                <Plus />
              </IconButton>
            </span>
          </div>
          {docs
            .filter((d) => !sortStar || fav.includes(d.id))
            .map((d) => (
              <div
                key={d.id}
                role="button"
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
                <FileText />
                <span>{d.title}</span>
                <span className="side-doc-end">
                  {!hub && doc.id === d.id && <b />}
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
                <i style={{ background: ['#e69c79', '#9bbda6', '#b8a8c4', '#a2b7cf', '#d0b477'][i % 5] }} />
                {t}
              </button>
            ))}
          </div>
        </div>
        <div className="side-bottom">
          <button className="vault-switch" onClick={() => setModal('library')}>
            <span className="vault-icon">
              <Library />
            </span>
            <span>
              <b>本地笔记库</b>
              <small>个人工作空间</small>
            </span>
            <ChevronDown />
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
            <button onClick={() => openSettings()}>
              <Settings2 />
              偏好设置
            </button>
            <IconButton label="快捷键帮助" onClick={() => setModal('shortcuts')}>
              <CircleHelp />
            </IconButton>
          </div>
        </div>
      </aside>
      <main className={'main' + (hideChrome ? ' header-collapsed' : '')}>
        {!hideChrome && (
          <header className="topbar">
          <IconButton label={collapsed ? '展开左侧栏' : '收起左侧栏'} onClick={() => setCollapsed(!collapsed)}>
            {collapsed ? <PanelLeftOpen /> : <PanelLeft />}
          </IconButton>
          <span className="crumb-divider" />
          <span className="breadcrumb">
            个人空间
            <ChevronRight />
            {hub ? '知识库' : '我的文档'}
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
            {!hub && (
              <button className="top-export" onClick={exportDoc}>
                <Download />
                导出
              </button>
            )}
          </div>
        </header>
        )}
        {status === 'error' && (
          <div className="save-error">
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
            {!hideChrome && (
            <div className="doc-header">
              <div className="doc-intro">
                <div className="doc-label">
                  <span className="label-accent" />
                  {doc.kind === 'concept' ? '概念页面' : '研究文档'}
                </div>
                <div className="title-line">
                  <h1>{doc.title}</h1>
                  <IconButton label={fav.includes(doc.id) ? '取消星标' : '添加星标'} onClick={toggleStar}>
                    <Star className={fav.includes(doc.id) ? 'filled' : ''} />
                  </IconButton>
                  {ws.documents.length > 1 && (
                    <IconButton
                      label="删除当前文档"
                      onClick={() => {
                        setDeleteTarget(doc)
                        setModal('delete-doc')
                      }}
                    >
                      <Trash2 />
                    </IconButton>
                  )}
                </div>
                <div className="doc-subtitle">
                  <BookOpen size={14} />
                  <span>{doc.description || '本地 Markdown 文档'}</span>
                  <IconButton label="编辑文档信息" onClick={() => setModal('rename')}>
                    <Pencil />
                  </IconButton>
                </div>
              </div>
              <div className="hero-actions">
                {companionOnline() && (
                  <button className="btn" onClick={() => { sendCurrentSnippet(); notify('已把当前文档摘要交给辉夜') }}>
                    <Sparkles size={14} />
                    交给辉夜看看
                  </button>
                )}
                <button className="btn primary" onClick={() => add()}>
                  <Plus />
                  新建碎片
                </button>
              </div>
            </div>
            )}
            <div className="workspace-tools">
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
              <div className="tools-right">
                <div className="filter-root" ref={pop}>
                  <button
                    className={'tool-text ' + (tag || kind ? 'accent-text' : '')}
                    onClick={() => setFilterOpen(!filterOpen)}
                  >
                    <ListFilter />
                    筛选{(tag || kind) && <i />}
                  </button>
                  {filterOpen && (
                    <div className="filter-pop">
                      <div className="panel-heading">
                        <h3>画布筛选</h3>
                        <button onClick={cleanFilters}>重置</button>
                      </div>
                      <label>
                        碎片类型
                        <select value={kind} onChange={(e) => setKind(e.target.value)}>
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
                      <label className="check-label">
                        <input
                          type="checkbox"
                          checked={titlesOnly}
                          onChange={(e) => setTitlesOnly(e.target.checked)}
                        />
                        复习时仅显示标题
                      </label>
                    </div>
                  )}
                </div>
                {mode === 'canvas' && (
                  <button
                    className="tool-text"
                    onClick={() => {
                      setLayoutRequest((value) => value + 1)
                      notify('已按组重新排布碎片')
                    }}
                  >
                    <Grip />
                    自动排布
                  </button>
                )}
                {readyFormulaCount > 0 && (
                  <button
                    className="tool-text accent-text"
                    onClick={() => {
                      change((w) => promoteAllReadyFormulas(w, doc.id))
                      notify('已批量转正 ' + readyFormulaCount + ' 个公式')
                    }}
                  >
                    <Sigma />
                    批量转正公式 ({readyFormulaCount})
                  </button>
                )}
                <span className="crumb-divider" />
                <button
                  className={'tool-text ' + (drawer?.kind === 'companion' ? 'accent-text' : '')}
                  onClick={() => setDrawer(drawer?.kind === 'companion' ? undefined : { kind: 'companion' })}
                >
                  <Timer />
                  学习伴侣
                </button>
                <IconButton label="检索并引用碎片" onClick={search}>
                  <PanelRightOpen />
                </IconButton>
                <IconButton
                  label={headerCollapsed ? '展开顶部栏' : '收起顶部栏'}
                  onClick={() => setHeaderCollapsed((v) => !v)}
                >
                  {headerCollapsed ? <ChevronDown /> : <ChevronUp />}
                </IconButton>
                {plugins.actions('toolbar').map((a) => (
                  <button key={a.id} onClick={() => a.run({ workspace: ws, documentId: doc.id })}>
                    {a.title}
                  </button>
                ))}
              </div>
            </div>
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
                  onStateChange={(p) => {
                    pdfStateRef.current = { ...pdfStateRef.current, ...p }
                  }}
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
                          lastSnappedPlacementId: doc.pdfStreamSession?.lastSnappedPlacementId ?? null,
                        },
                      }),
                    )
                  }}
                />
              )}
              <div className="work-center">
                {mode === 'read' ? (
                  <div className="scroll-column">
                    <Reading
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
                    items={visible}
                    exploded={mode === 'history'}
                    layoutRequest={layoutRequest}
                    spacingScale={canvasSpacing}
                    onInspect={inspect}
                    onContext={inspect}
                    onNew={add}
                    onMove={moveCard}
                    onRelate={relate}
                    onLink={(a, b, kind, label) => change((w) => upsertCanvasLink(w, doc.id, a, b, kind, label))}
                    onUpdateLink={(a, b, patch) => change((w) => updateCanvasLink(w, a, b, patch))}
                    onRemoveLink={(a, b) => change((w) => removeCanvasLink(w, a, b))}
                    onCreateFrame={(title, memberIds) => change((w) => createCanvasFrame(w, doc.id, title, memberIds))}
                    onUpdateFrame={(frameId, patch) => change((w) => updateCanvasFrame(w, doc.id, frameId, patch))}
                    onRemoveFrame={(frameId) => change((w) => removeCanvasFrame(w, doc.id, frameId))}
                    onToggleCollapse={(placementId) => change((w) => togglePlacementCollapse(w, doc.id, placementId))}
                    onApplyPositions={(positions) => change((w) => applyCanvasPositions(w, doc.id, positions))}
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
                <Companion ws={ws} doc={doc} initialTab={drawer.tab} initialDeckId={drawer.deckId} close={() => setDrawer(undefined)} />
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
                  autoFocusBody={drawer?.kind === 'inspect' ? Boolean(drawer.autoFocusBody) : false}
                  initialDraft={drawer?.kind === 'new' ? drawer.draft : undefined}
                  suggestions={[...new Set([...allTags, ...ws.documents.map((d) => d.title)])]}
                  canGoBack={Boolean(
                    (drawer?.kind === 'inspect' || drawer?.kind === 'new') && drawer.stack && drawer.stack.length > 0,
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
                            change((w) => bindPendingClipboardFormulas(editSegment(w, inspecting.id, patch), inspecting.id))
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
                          for (const block of derivationLines ?? []) {
                            next = togglePlacementDerivationBlock(next, doc.id, lastItem.id, block.line, block.mode)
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
                        prev && (prev.kind === 'inspect' || prev.kind === 'new') && prev.stack ? prev.stack : []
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
              {(tag || kind) && (
                <button onClick={cleanFilters}>
                  清除筛选 <X size={12} />
                </button>
              )}
              <span className="status-right">
                <HardDrive />
                本地工作区
              </span>
            </footer>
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
                  <p className="muted">「替换」会用数据包内容覆盖当前工作区；「合并」仅并入新增内容，保留现有笔记。</p>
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
      {modal === 'delete-doc' && deleteTarget && (() => {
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
            setPdfFloating(false)
            setPdf(true)
          }}
        >
          <PdfReader
            key={doc.id + '-float'}
            source={jumpSource || src}
            onClose={() => {
              setPdfFloating(false)
              setPdf(true)
            }}
            viewMode={pdfViewMode}
            onViewModeChange={setPdfViewMode}
            cropInsetEnabled={cropInsetEnabled}
            onStateChange={(p) => {
              pdfStateRef.current = { ...pdfStateRef.current, ...p }
            }}
            onSourceChange={(source) => {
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
                    lastSnappedPlacementId: doc.pdfStreamSession?.lastSnappedPlacementId ?? null,
                  },
                }),
              )
            }}
          />
        </PdfFloatingPanel>
      )}
      {capture && (
        <ScreenCaptureOverlay
          canvas={capture.canvas}
          cropInsetEnabled={cropInsetEnabled}
          onCancel={() => setCapture(null)}
          onCommit={(result: ScreenCaptureResult) => {
            setCapture(null)
            void (async () => {
              try {
                const { draft, meta } = await archiveScreenCapture(result)
                handleScreenCaptureClip(draft, meta)
              } catch (e) {
                notify(e instanceof Error ? e.message : '屏幕截取失败')
              }
            })()
          }}
        />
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
