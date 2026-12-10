import {
  BookOpen,
  Check,
  ChevronDown,
  ChevronRight,
  ChevronUp,
  CircleHelp,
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
  PanelRightOpen,
  Pencil,
  Plus,
  Search,
  Settings,
  Settings2,
  Shapes,
  Star,
  Sun,
  Trash2,
  X,
} from 'lucide-react'
import { useCallback, useEffect, useRef, useState, type ChangeEvent } from 'react'
import {
  addDocument,
  addRowLink,
  addSegment,
  alignParallelBlockPositions,
  applyCanvasPositions,
  clampRowRefContextLines,
  createCanvasFrame,
  DEFAULT_ROW_REF_CONTEXT_LINES,
  detach,
  documentDeleteImpact,
  editDocument,
  editSegment,
  exportMarkdown,
  exportWorkspaceBundle,
  findLineIndex,
  localReflow,
  magnetize,
  MAX_ROW_REF_CONTEXT_LINES,
  mergeWorkspaces,
  MIN_ROW_REF_CONTEXT_LINES,
  moveGroup,
  namedConcepts,
  parseWorkspaceBundle,
  plugins,
  referenceConcept,
  referenceSegment,
  removeCanvasFrame,
  removeCanvasLink,
  removeDocument,
  removePlacement,
  removeRowLink,
  slicePatch,
  togglePlacementCollapse,
  togglePlacementDerivationBlock,
  updateCanvasFrame,
  updateCanvasLink,
  updatePlacement,
  upsertCanvasLink,
  type DocumentKind,
  type NoteDocument,
  type Placement,
  type Position,
  type Segment,
  type SegmentDraft,
  type Source,
  type Workspace,
  type WorkspaceBundle,
} from './core'
import { WritingDrawer, MarkdownContent } from './editor'
import { DerivationSettingsModal } from './editor/DerivationSettingsModal'
import { PdfReader } from './pdf/PdfReader'
import { change, download, downloadFile, flush, openVault, reload, useVault } from './services/vault'
import { Canvas } from './ui/Canvas'
import { Concepts, ConceptSources, PluginPanel, Reading, SearchPanel, Timeline } from './ui/Panels'
import { Dialog, IconButton, types } from './ui/common'
import { APP_VERSION, CHANGELOG, unseenChangelog, type ChangelogEntry } from './core/changelog'
import { clampFontSize, DEFAULT_FONT_SIZE, fontScaleOf, MAX_FONT_SIZE, MIN_FONT_SIZE } from './core/fontSize'
import {
  CANVAS_SPACING_PRESETS,
  clampCanvasSpacing,
  DEFAULT_CANVAS_SPACING,
  MAX_CANVAS_SPACING,
  MIN_CANVAS_SPACING,
} from './core/canvasSpacing'

type Mode = 'canvas' | 'read' | 'history'
type NavEntry = { segmentId: string; placementId?: string }
type Drawer =
  | { kind: 'search' | 'timeline' }
  | { kind: 'inspect'; segmentId: string; placementId?: string; autoFocusBody?: boolean; sessionKey?: string; stack?: NavEntry[]; flashLine?: number }
  | { kind: 'new'; key: string; pos?: Position; draft: Partial<SegmentDraft>; stack?: NavEntry[] }
  | { kind: 'plugin'; id: string }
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
    [collapsed, setCollapsed] = useState(false),
    [pdf, setPdf] = useState(false)
  const [headerCollapsed, setHeaderCollapsed] = useState(
    () => localStorage.getItem('folio.headerCollapsed') === '1',
  )
  useEffect(() => {
    localStorage.setItem('folio.headerCollapsed', headerCollapsed ? '1' : '0')
  }, [headerCollapsed])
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
  const [layoutRequest, setLayoutRequest] = useState(0)
  const [historyStep, setHistoryStep] = useState<string>()
  const [deleteTarget, setDeleteTarget] = useState<NoteDocument>()
  const [bundlePreview, setBundlePreview] = useState<{
    bundle: WorkspaceBundle
    workspace: Workspace
    stats: { docs: number; concepts: number; segments: number }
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
  function add(pos?: Position, draft: Partial<SegmentDraft> = {}) {
    setHub(false)
    setDrawer({ kind: 'new', key: crypto.randomUUID(), pos, draft, stack: [] })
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
  function exportBundle() {
    const stamp = new Date()
    const ymd = `${stamp.getFullYear()}${String(stamp.getMonth() + 1).padStart(2, '0')}${String(
      stamp.getDate(),
    ).padStart(2, '0')}`
    downloadFile(`folio-workspace-${ymd}.folio.json`, exportWorkspaceBundle(ws, APP_VERSION))
    notify('已导出工作区数据包')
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
      if (mode === 'replace') change(() => bundlePreview.workspace)
      else change((w) => mergeWorkspaces(w, bundlePreview.workspace).workspace)
      await flush()
      if (mode === 'replace') {
        setFav([])
        keep('stars.' + path, [])
        const first = bundlePreview.workspace.documents[0]?.id ?? ''
        setCurrent(first)
        keep('current.' + path, first)
      }
      setBundlePreview(undefined)
      setHub(false)
      setDrawer(undefined)
      setPdf(false)
      setModal(undefined)
      notify(mode === 'replace' ? '已替换当前工作区' : '已合并数据包')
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
  const inspecting = drawer?.kind === 'inspect' ? ws.segments[drawer.segmentId] : undefined
  const activeP = drawer?.kind === 'inspect' ? doc.items.find((p) => p.id === drawer.placementId) : undefined
  const src =
    doc.pdfSource || doc.items.map((p) => ws.segments[p.segmentId]?.source).find((s) => s?.type === 'pdf')
  const cleanFilters = () => {
    setTag('')
    setKind('')
    setTitlesOnly(false)
  }
  const openSettings = () => setModal('settings')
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
          <div className="side-bottom-row">
            <button onClick={openSettings}>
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
          <IconButton label={collapsed ? '展开侧边栏' : '收起侧边栏'} onClick={() => setCollapsed(!collapsed)}>
            <PanelLeft />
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
                <button
                  className={'btn ' + (pdf ? 'selected' : '')}
                  onClick={() => (pdf ? setPdf(false) : showPdf())}
                >
                  <BookOpen />
                  阅读 PDF
                </button>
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
                <span className="crumb-divider" />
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
                  onSourceChange={(source) => {
                    if (jumpSource?.path === source.path && source.path !== src?.path) {
                      setJumpSource(source)
                      return
                    }
                    setJumpSource(undefined)
                    change((w) => editDocument(w, doc.id, { pdfSource: source }))
                  }}
                  onClip={(draft) => add(undefined, draft)}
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
                          if (patch.title?.trim()) change((w) => editSegment(w, inspecting.id, patch))
                        }
                      : undefined
                  }
                  onCreate={(draft, focusBodyAfter, derivationLines) =>
                    safe(() => {
                      let createdSegmentId = ''
                      let createdPlacementId = ''
                      const dropPos = drawer?.kind === 'new' ? drawer.pos : undefined
                      const sessionKey = drawer?.kind === 'new' ? drawer.key : undefined
                      change((w) => {
                        let next = addSegment(w, doc.id, draft, dropPos)
                        const nextDoc = next.documents.find((d) => d.id === doc.id)
                        const lastItem = nextDoc?.items.at(-1)
                        if (lastItem) {
                          createdSegmentId = lastItem.segmentId
                          createdPlacementId = lastItem.id
                          for (const block of derivationLines ?? []) {
                            next = togglePlacementDerivationBlock(next, doc.id, lastItem.id, block.line, block.mode)
                          }
                        }
                        return next
                      })
                      setHub(false)
                      setTag('')
                      setKind('')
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
                      notify('碎片已加入当前文档')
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
        <Dialog title="偏好设置" close={() => setModal(undefined)}>
          <div className="form-root">
            <label>
              外观
              <select value={theme} onChange={(e) => setTheme(e.target.value)}>
                <option value="light">浅色 · 水墨宣纸</option>
                <option value="dark">深色 · 宿墨夜砚</option>
                {plugins.themes().map((t) => (
                  <option key={t.id} value={t.id}>
                    {t.title}
                  </option>
                ))}
              </select>
            </label>
            <div className="font-size-block">
              <div className="font-size-head">
                <span className="font-size-label">字体大小</span>
                <span className="font-size-value">{fontSize}px</span>
                <button
                  className="font-size-reset"
                  disabled={fontSize === DEFAULT_FONT_SIZE}
                  onClick={() => setFontSize(DEFAULT_FONT_SIZE)}
                >
                  恢复默认
                </button>
              </div>
              <input
                className="font-size-slider"
                type="range"
                min={MIN_FONT_SIZE}
                max={MAX_FONT_SIZE}
                step={1}
                value={fontSize}
                aria-label="字体大小"
                onChange={(e) => setFontSize(clampFontSize(e.target.value))}
              />
              <div className="font-size-presets">
                {[
                  [13, '紧凑'],
                  [14, '标准'],
                  [16, '舒适'],
                  [18, '大字'],
                ].map(([v, label]) => (
                  <button
                    key={v}
                    className={fontSize === v ? 'on' : ''}
                    onClick={() => setFontSize(v as number)}
                  >
                    {label} {v}
                  </button>
                ))}
              </div>
              <div className="font-size-preview" aria-hidden="true">
                <span>研究笔记 · 有序整理与自由联想</span>
                <span className="font-size-preview-math">a² + b² = c² · Σxᵢ · √n</span>
              </div>
            </div>
            <div className="font-size-block">
              <div className="font-size-head">
                <span className="font-size-label">画布排布间距</span>
                <span className="font-size-value">{canvasSpacing.toFixed(2)}×</span>
                <button
                  className="font-size-reset"
                  disabled={canvasSpacing === DEFAULT_CANVAS_SPACING}
                  onClick={() => setCanvasSpacing(DEFAULT_CANVAS_SPACING)}
                >
                  恢复默认
                </button>
              </div>
              <input
                className="font-size-slider"
                type="range"
                min={MIN_CANVAS_SPACING}
                max={MAX_CANVAS_SPACING}
                step={0.05}
                value={canvasSpacing}
                aria-label="画布排布间距"
                onChange={(e) => setCanvasSpacing(clampCanvasSpacing(e.target.value))}
              />
              <div className="font-size-presets">
                {CANVAS_SPACING_PRESETS.map((preset) => (
                  <button
                    key={preset.value}
                    className={canvasSpacing === preset.value ? 'on' : ''}
                    onClick={() => setCanvasSpacing(preset.value)}
                  >
                    {preset.label} {preset.value}
                  </button>
                ))}
              </div>
            </div>
            <div className="font-size-block">
              <div className="font-size-head">
                <span className="font-size-label">行引用悬停上下文行数</span>
                <span className="font-size-value">{rowRefContextLines} 行</span>
                <button
                  className="font-size-reset"
                  disabled={rowRefContextLines === DEFAULT_ROW_REF_CONTEXT_LINES}
                  onClick={() => setRowRefContextLines(DEFAULT_ROW_REF_CONTEXT_LINES)}
                >
                  恢复默认
                </button>
              </div>
              <input
                className="font-size-slider"
                type="range"
                min={MIN_ROW_REF_CONTEXT_LINES}
                max={MAX_ROW_REF_CONTEXT_LINES}
                step={1}
                value={rowRefContextLines}
                aria-label="行引用悬停上下文行数"
                onChange={(e) => setRowRefContextLines(clampRowRefContextLines(e.target.value))}
              />
              <div className="font-size-presets">
                {[0, 1, 2, 4].map((v) => (
                  <button
                    key={v}
                    className={rowRefContextLines === v ? 'on' : ''}
                    onClick={() => setRowRefContextLines(v)}
                  >
                    {v === 0 ? '仅此行' : v === 1 ? '前后 1 行' : v === 2 ? '前后 2 行' : '前后 4 行'}
                  </button>
                ))}
              </div>
            </div>
            <button className="list-row" onClick={() => setModal('library')}>
              <Library />
              管理本地笔记库
              <ChevronRight />
            </button>
            <button className="list-row" onClick={() => setModal('shortcuts')}>
              <Keyboard />
              快捷操作
              <ChevronRight />
            </button>
            <button className="list-row" onClick={() => setModal('derivation')}>
              <Settings />
              公式推导键位与扩展
              <ChevronRight />
            </button>
            {plugins.panels().map((p) => (
              <button
                className="list-row"
                key={p.id}
                onClick={() => {
                  setModal(undefined)
                  setHub(false)
                  setDrawer({ kind: 'plugin', id: p.id })
                }}
              >
                {p.title}
                <ChevronRight />
              </button>
            ))}
          </div>
          <div className="version-foot">
            <span>拾序 Folio v{APP_VERSION}</span>
            <button className="version-log-btn" onClick={() => setModal('changelog')}>
              版本日志
            </button>
          </div>
        </Dialog>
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
                <button className="btn" onClick={exportBundle}>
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
      {notice && (
        <div className="toast" role="status">
          <Check />
          {notice}
        </div>
      )}
    </div>
  )
}
