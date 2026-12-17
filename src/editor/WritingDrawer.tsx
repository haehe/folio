import { useEffect, useRef, useState } from 'react'
import {
  ArrowLeft,
  ArrowUpRight,
  BookOpen,
  Check,
  ChevronDown,
  ChevronRight,
  Ellipsis,
  FileText,
  ImagePlus,
  Link2,
  Maximize,
  Settings,
  Sigma,
  Unlink,
  X,
} from 'lucide-react'
import {
  DEFAULT_ROW_REF_CONTEXT_LINES,
  anchorLine,
  getSliceLine,
  plugins,
  referenceCount,
  rowRefsFor,
  slicePatch,
  type BubbleColor,
  type ConceptCandidate,
  type DerivationBlock,
  type NoteDocument,
  type Placement,
  type Segment,
  type SegmentDraft,
  type Source,
  type Workspace,
} from '../core'
import { IconButton, RelationLinks, types } from '../ui/common'
import { archiveAsset, imageMarkdown } from './assets'
import { LogseqOutliner, type LogseqOutlinerHandle } from './LogseqOutliner'
import type { ConceptPreviewResolver, FormulaRenderProps } from './MarkdownContent'
import { DerivationOutliner } from './DerivationOutliner'
import { anchorForLine, liveBodySegment, resolveDerivationLines, type DerivationLine } from './derivationEmbed'
import { DerivationSettingsModal } from './DerivationSettingsModal'
import './writing-drawer.css'

const colors: { key: BubbleColor; title: string; value: string }[] = [
  { key: 'mint', title: '竹青', value: '#c7d3b8' },
  { key: 'sand', title: '古宣', value: '#e5d9b8' },
  { key: 'lavender', title: '烟紫', value: '#d3c9dd' },
  { key: 'blue', title: '花青', value: '#bfd3dc' },
  { key: 'rose', title: '淡朱磦', value: '#e3c4b8' },
  { key: 'peach', title: '淡赭', value: '#e0cab0' },
]

function stored<T>(key: string, fallback: T): T {
  try {
    return JSON.parse(localStorage.getItem('folio.ui.' + key) || 'null') ?? fallback
  } catch {
    return fallback
  }
}

function keep(key: string, value: unknown) {
  try {
    localStorage.setItem('folio.ui.' + key, JSON.stringify(value))
  } catch {
    /* optional UI preference */
  }
}

export interface WritingDrawerProps {
  ws: Workspace
  doc: NoteDocument
  placement?: Placement
  segment?: Segment
  isNew?: boolean
  openDerivation?: boolean
  autoFocusBody?: boolean
  initialDraft?: Partial<SegmentDraft>
  suggestions?: string[]
  canGoBack?: boolean
  onGoBack?: () => void
  onClose: () => void
  onLiveUpdate?: (patch: Partial<SegmentDraft>) => void
  onCreate?: (
    draft: SegmentDraft,
    focusBodyAfter: boolean,
    derivationLines?: DerivationLine[],
  ) => void
  onSource?: (source: Source) => void
  onConcept?: (name: string) => void
  /** `[[` 全局概念检索候选（含义项与上下文），由工作台注入。 */
  conceptCandidates?: (query: string) => ConceptCandidate[]
  /** `[[概念]]` 词条悬停预览解析器。 */
  resolveConceptPreview?: ConceptPreviewResolver
  onUpdatePlacement?: (patch: Partial<Placement>) => void
  onDetach?: () => void
  onRemove?: () => void
  onOpenSegment?: (segment: Segment, highlightLine?: number) => void
  onRemoveRowRef?: (sourceSegmentId: string, refId: string) => void
  onRemoveLink?: (a: string, b: string) => void
  /** 打开时短暂水墨脉冲高亮的来源行号。 */
  flashLineIndex?: number
  /** 行引用悬停上下文小窗的上下文行数（以目标行为中心的展开半径）。 */
  rowRefContextLines?: number
  formula?: FormulaRenderProps
}

function draftFromSegment(segment: Segment): SegmentDraft {
  return {
    title: segment.title,
    body: segment.body,
    kind: segment.kind,
    tags: segment.tags,
    color: segment.color,
    source: segment.source,
  }
}

function sameDraft(a: SegmentDraft, b: SegmentDraft): boolean {
  const aTags = a.tags ?? []
  const bTags = b.tags ?? []
  return (
    a.title === b.title &&
    a.body === b.body &&
    a.kind === b.kind &&
    a.color === b.color &&
    (a.source?.path ?? '') === (b.source?.path ?? '') &&
    (a.source?.page ?? 0) === (b.source?.page ?? 0) &&
    aTags.join('\u0000') === bTags.join('\u0000')
  )
}

export function WritingDrawer({
  ws,
  doc,
  placement,
  segment,
  isNew = false,
  openDerivation = false,
  autoFocusBody = false,
  initialDraft,
  suggestions = [],
  canGoBack = false,
  onGoBack,
  onClose,
  onLiveUpdate,
  onCreate,
  onSource,
  onConcept,
  conceptCandidates,
  resolveConceptPreview,
  onUpdatePlacement,
  onDetach,
  onRemove,
  onOpenSegment,
  onRemoveRowRef,
  onRemoveLink,
  flashLineIndex,
  rowRefContextLines = DEFAULT_ROW_REF_CONTEXT_LINES,
  formula,
}: WritingDrawerProps) {
  const [draft, setDraft] = useState<SegmentDraft>(() =>
    segment
      ? draftFromSegment(segment)
      : {
          title: '',
          body: '',
          kind: 'text',
          tags: [],
          color: 'mint',
          ...initialDraft,
        },
  )
  const draftRef = useRef(draft)
  draftRef.current = draft
  const lastEmittedRef = useRef<SegmentDraft | null>(segment ? draftFromSegment(segment) : null)

  const userPickedKindRef = useRef(Boolean(segment?.kind || initialDraft?.kind))
  const isComposingTitleRef = useRef(false)
  const autoCreatedRef = useRef(false)
  const titleInputRef = useRef<HTMLInputElement>(null)
  const outlinerRef = useRef<LogseqOutlinerHandle>(null)
  const fileInputRef = useRef<HTMLInputElement>(null)
  const moreMenuRef = useRef<HTMLDivElement>(null)
  const colorMenuRef = useRef<HTMLDivElement>(null)
  const mountedRef = useRef(true)

  const [newTagText, setNewTagText] = useState('')
  const [showColorMenu, setShowColorMenu] = useState(false)
  const [showLatexHelp, setShowLatexHelp] = useState(false)
  const [showDerivSettings, setShowDerivSettings] = useState(false)
  const [showMoreMenu, setShowMoreMenu] = useState(false)
  // 新建卡尚未落盘时的自由推导块锚点，正文插行/缩进后仍能跟随实时草稿重定位。
  const [localDerivationBlocks, setLocalDerivationBlocks] = useState<DerivationBlock[]>([])
  const [confirmRemove, setConfirmRemove] = useState(false)
  const [uploading, setUploading] = useState(false)
  const [errorMsg, setErrorMsg] = useState('')
  const [wide, setWide] = useState(() => stored('writerWide', false))
  const [width, setWidth] = useState(() => {
    const saved = stored('writerWidth', 540)
    return Number.isFinite(saved) && saved >= 360 && saved <= 960 ? saved : 540
  })
  const [resizing, setResizing] = useState(false)
  const [refsOpen, setRefsOpen] = useState(true)

  useEffect(() => {
    mountedRef.current = true
    if (isNew && titleInputRef.current) {
      titleInputRef.current.focus()
    } else if (!isNew && autoFocusBody && outlinerRef.current) {
      outlinerRef.current.focusFirst()
    }
    return () => {
      mountedRef.current = false
    }
  }, [isNew, autoFocusBody])

  useEffect(() => {
    lastEmittedRef.current = segment ? draftFromSegment(segment) : null
  }, [segment?.id])

  useEffect(() => {
    if (isNew || !segment) return
    const next = draftFromSegment(segment)
    if (sameDraft(draftRef.current, next) || sameDraft(lastEmittedRef.current ?? next, next)) return
    draftRef.current = next
    lastEmittedRef.current = next
    setDraft(next)
  }, [
    isNew,
    segment?.id,
    segment?.title,
    segment?.body,
    segment?.kind,
    segment?.color,
    segment?.source?.path,
    segment?.source?.page,
    segment?.tags.join('\u0000'),
  ])

  useEffect(() => {
    if (!showColorMenu && !showMoreMenu) return
    const onDown = (ev: PointerEvent) => {
      if (showColorMenu && colorMenuRef.current && !colorMenuRef.current.contains(ev.target as Node)) {
        setShowColorMenu(false)
      }
      if (showMoreMenu && moreMenuRef.current && !moreMenuRef.current.contains(ev.target as Node)) {
        setShowMoreMenu(false)
        setConfirmRemove(false)
      }
    }
    document.addEventListener('pointerdown', onDown)
    return () => document.removeEventListener('pointerdown', onDown)
  }, [showColorMenu, showMoreMenu])

  const startResize = (ev: React.PointerEvent<HTMLDivElement>) => {
    ev.preventDefault()
    setResizing(true)
    setWide(false)
    keep('writerWide', false)
    const startX = ev.clientX
    const startW = width
    const onMove = (moveEv: PointerEvent) => {
      const next = Math.max(
        360,
        Math.min(Math.floor(window.innerWidth * 0.78), startW + (startX - moveEv.clientX)),
      )
      setWidth(next)
      keep('writerWidth', next)
    }
    const onUp = () => {
      setResizing(false)
      window.removeEventListener('pointermove', onMove)
      window.removeEventListener('pointerup', onUp)
    }
    window.addEventListener('pointermove', onMove)
    window.addEventListener('pointerup', onUp)
  }

  const toggleWide = () => {
    const next = !wide
    setWide(next)
    keep('writerWide', next)
  }

  const applyPatch = (patch: Partial<SegmentDraft>) => {
    const next: SegmentDraft = { ...draftRef.current, ...patch }
    if (patch.body !== undefined && !userPickedKindRef.current && !patch.kind) {
      const trimmed = patch.body.trimStart().replace(/^[-*+]\s+/, '')
      // 仅图片自动识别；`$` 公式不再强切为旧版整页 formula 卡片，普通大纲里可自由开启推导块。
      next.kind = trimmed.startsWith('![') ? 'image' : 'text'
    }
    draftRef.current = next
    setDraft(next)
    setErrorMsg('')
    if (!isNew && segment && next.title.trim()) {
      lastEmittedRef.current = {
        title: next.title.trim(),
        body: next.body,
        kind: next.kind,
        color: next.color,
        tags: next.tags,
        ...(next.source ? { source: next.source } : {}),
      }
      onLiveUpdate?.({
        title: next.title.trim(),
        body: next.body,
        kind: next.kind,
        color: next.color,
        tags: next.tags,
      })
    }
  }

  const commitNewDraft = (focusBodyAfter = false) => {
    if (!isNew || autoCreatedRef.current) return true
    const cur = draftRef.current
    const cleanTitle = (cur.title || '').trim()
    if (!cleanTitle) {
      setErrorMsg('请先为这条碎片拟一个简短标题')
      titleInputRef.current?.focus()
      return false
    }
    autoCreatedRef.current = true
    const derivationLines = resolveDerivationLines(cur.body ?? '', localDerivationBlocks)
    onCreate?.({ ...cur, title: cleanTitle }, focusBodyAfter, derivationLines.length ? derivationLines : undefined)
    return true
  }

  // 输入标题即自动创建：中文输入法组合态不触发，落字后立即创建，避免重复创建。
  const maybeAutoCreate = (title: string) => {
    if (!isNew || isComposingTitleRef.current || autoCreatedRef.current) return
    if (title.trim()) commitNewDraft(false)
  }

  const handleCloseAttempt = () => {
    if (isNew) {
      const cur = draftRef.current
      if ((cur.title || '').trim()) {
        commitNewDraft(false)
        onClose()
        return
      }
      if ((cur.body || '').trim() || cur.source) {
        setErrorMsg('请输入标题后再关闭，或点击右上角「取消」')
        titleInputRef.current?.focus()
        return
      }
    }
    onClose()
  }

  const handleImageFile = async (file?: File) => {
    if (!file || uploading) return
    if (!/^image\/(png|jpeg|webp|gif|avif|bmp|svg\+xml)$/.test(file.type)) {
      setErrorMsg('请选择 PNG、JPG、WebP 或 SVG 等图片文件')
      return
    }
    setUploading(true)
    setErrorMsg('')
    try {
      const path = await archiveAsset(file, file.name || '粘贴图片.png')
      if (!mountedRef.current) return
      const md = imageMarkdown(path, file.name || '粘贴图片')
      if (outlinerRef.current) {
        outlinerRef.current.insertSnippetText(md)
      } else {
        const prevBody = (draftRef.current.body || '').trimEnd()
        applyPatch({
          body: (prevBody ? prevBody + '\n' : '') + '- ' + md,
          kind: draftRef.current.kind === 'text' && !prevBody ? 'image' : draftRef.current.kind,
        })
      }
    } catch (err) {
      if (mountedRef.current) setErrorMsg(err instanceof Error ? err.message : '图片归档失败')
    } finally {
      if (mountedRef.current) setUploading(false)
    }
  }

  const addTagFromInput = (raw: string) => {
    const cleaned = raw
      .split(/[\s,#，]+/)
      .map((s) => s.trim())
      .filter(Boolean)
    if (!cleaned.length) return
    applyPatch({ tags: [...new Set([...(draftRef.current.tags || []), ...cleaned])] })
    setNewTagText('')
  }

  const removeTag = (tagToRemove: string) => {
    applyPatch({ tags: (draftRef.current.tags || []).filter((t) => t !== tagToRemove) })
  }

  const originDoc = segment ? ws.documents.find((d) => d.id === segment.documentId) : doc
  const isReference = Boolean(placement?.reference || (segment && segment.documentId !== doc.id))
  const refs = segment ? referenceCount(ws, segment.id) : 0
  const linkedLinks = segment ? ws.links.filter((l) => l.a === segment.id || l.b === segment.id) : []
  const rowRefs = segment ? rowRefsFor(ws, segment.id, doc.id) : []
  const currentSwatch = colors.find((c) => c.key === draft.color) || colors[0]
  const currentKindMeta = types[draft.kind || 'text'] || types.text
  const KindIcon = currentKindMeta.icon
  const source = draft.source

  // 自由推导块：以实时草稿正文解析锚点（新卡未落盘时回退到本地状态）。
  const hasPlacement = Boolean(placement && segment)
  // 锚点瞬时未解析（正文刚落字、索引尚未重锚）时沿用上一次命中的行号，避免内嵌推导块闪屏。
  const stickyDerivRef = useRef(new Map<string, number>())
  const derivationLines: DerivationLine[] = hasPlacement
    ? (placement!.derivationBlocks ?? [])
        .map((block): DerivationLine | null => {
          const key = block.anchor.hash + ':' + block.anchor.line
          const line = anchorLine(liveBodySegment(segment!, draft.body ?? ''), block.anchor)
          if (line !== undefined) {
            stickyDerivRef.current.set(key, line)
            return { line, mode: block.mode }
          }
          const sticky = stickyDerivRef.current.get(key)
          return sticky === undefined ? null : { line: sticky, mode: block.mode }
        })
        .filter((item): item is DerivationLine => item !== null)
    : resolveDerivationLines(draft.body ?? '', localDerivationBlocks)

  // 若当前有未同步的草稿正文，先同步回源碎片，保证锚点与持久化正文一致。
  const syncLiveDraft = () => {
    if (isNew || !segment) return
    const cur = draftRef.current
    if (!cur.title.trim()) return
    onLiveUpdate?.({
      title: cur.title.trim(),
      body: cur.body,
      kind: cur.kind,
      color: cur.color,
      tags: cur.tags,
    })
  }

  const derivBlockKey = (block: DerivationBlock) => block.anchor.hash + ':' + block.anchor.line
  // 查找已有推导块：同时匹配实时锚点行号与 sticky 缓存，避免改过根行文本后锚点短暂失配。
  const derivBlockMatchesLine = (block: DerivationBlock, live: Segment, lineIndex: number): boolean =>
    anchorLine(live, block.anchor) === lineIndex || stickyDerivRef.current.get(derivBlockKey(block)) === lineIndex

  const toggleDerivationBlock = (lineIndex: number, mode: 'one-sided' | 'two-sided') => {
    if (!placement || !segment || !onUpdatePlacement) {
      const anchor = anchorForLine(draftRef.current.body ?? '', lineIndex)
      if (!anchor) return
      const live = liveBodySegment(undefined, draftRef.current.body ?? '')
      setLocalDerivationBlocks((prev) => {
        const existing = prev.findIndex((block) => derivBlockMatchesLine(block, live, lineIndex))
        return existing >= 0 ? prev.filter((_, i) => i !== existing) : [...prev, { anchor, mode }]
      })
      return
    }
    syncLiveDraft()
    const live = liveBodySegment(segment, draftRef.current.body ?? '')
    const anchor = anchorForLine(draftRef.current.body ?? '', lineIndex)
    if (!anchor) return
    const blocks = placement.derivationBlocks ?? []
    const existing = blocks.findIndex((block) => derivBlockMatchesLine(block, live, lineIndex))
    if (existing >= 0) {
      stickyDerivRef.current.delete(derivBlockKey(blocks[existing]))
      const next = blocks.filter((_, i) => i !== existing)
      onUpdatePlacement({ derivationBlocks: next.length ? next : undefined })
      return
    }
    onUpdatePlacement({ derivationBlocks: [...blocks, { anchor, mode }] })
  }

  const setDerivationMode = (lineIndex: number, mode: 'one-sided' | 'two-sided') => {
    if (!placement || !segment || !onUpdatePlacement) {
      setLocalDerivationBlocks((prev) => {
        const live = liveBodySegment(undefined, draftRef.current.body ?? '')
        return prev.map((block) => (derivBlockMatchesLine(block, live, lineIndex) ? { ...block, mode } : block))
      })
      return
    }
    syncLiveDraft()
    const live = liveBodySegment(segment, draftRef.current.body ?? '')
    const blocks = (placement.derivationBlocks ?? []).map((block) =>
      derivBlockMatchesLine(block, live, lineIndex) ? { ...block, mode } : block,
    )
    onUpdatePlacement({ derivationBlocks: blocks })
  }

  // 幂等开启推导块：已开启时仅确保模式匹配，绝不反手关闭（供激活推导块时安全调用）。
  const enableDerivationBlock = (lineIndex: number, mode: 'one-sided' | 'two-sided') => {
    if (!placement || !segment || !onUpdatePlacement) {
      const anchor = anchorForLine(draftRef.current.body ?? '', lineIndex)
      if (!anchor) return
      setLocalDerivationBlocks((prev) => {
        const live = liveBodySegment(undefined, draftRef.current.body ?? '')
        const existing = prev.findIndex((block) => derivBlockMatchesLine(block, live, lineIndex))
        return existing >= 0
          ? prev.map((block, i) => (i === existing ? { ...block, mode } : block))
          : [...prev, { anchor, mode }]
      })
      return
    }
    syncLiveDraft()
    const live = liveBodySegment(segment, draftRef.current.body ?? '')
    const anchor = anchorForLine(draftRef.current.body ?? '', lineIndex)
    if (!anchor) return
    const blocks = placement.derivationBlocks ?? []
    const existing = blocks.findIndex((block) => derivBlockMatchesLine(block, live, lineIndex))
    const next: DerivationBlock[] =
      existing >= 0
        ? blocks.map((block, i) => (i === existing ? { ...block, mode } : block))
        : [...blocks, { anchor, mode }]
    onUpdatePlacement({ derivationBlocks: next })
  }

  return (
    <aside
      className={'wp-drawer' + (wide ? ' is-wide' : '') + (resizing ? ' is-resizing' : '')}
      style={wide ? undefined : { width: width + 'px' }}
      role="region"
      aria-label={isNew ? '新建碎片书写页' : '碎片书写页：' + draft.title}
      onPaste={(ev) => {
        const file = Array.from(ev.clipboardData.files || []).find((f) => f.type.startsWith('image/'))
        if (file) {
          ev.preventDefault()
          void handleImageFile(file)
        }
      }}
      onKeyDown={(ev) => {
        if (ev.nativeEvent.isComposing) return
        if (ev.key === 'Escape') {
          ev.stopPropagation()
          if (showColorMenu) {
            setShowColorMenu(false)
            return
          }
          if (showMoreMenu) {
            setShowMoreMenu(false)
            setConfirmRemove(false)
            return
          }
          if (showLatexHelp) {
            setShowLatexHelp(false)
            return
          }
          if (document.activeElement instanceof HTMLTextAreaElement) {
            document.activeElement.blur()
            return
          }
          handleCloseAttempt()
        } else if (ev.key === 'Enter' && (ev.ctrlKey || ev.metaKey)) {
          ev.preventDefault()
          if (isNew) commitNewDraft(false)
        }
      }}
    >
      <div className="wp-resize-handle" title="拖动调整书写页宽度" onPointerDown={startResize} />

      <header className="wp-topbar">
        <div className="wp-topbar-left">
          {canGoBack && (
            <IconButton label="返回上一条碎片" onClick={onGoBack}>
              <ArrowLeft size={15} />
            </IconButton>
          )}
          <div className="wp-popover-wrap" ref={colorMenuRef}>
            <button
              type="button"
              className="wp-color-dot"
              title={'碎片色块：' + currentSwatch.title}
              aria-label="切换碎片颜色"
              aria-expanded={showColorMenu}
              onClick={() => setShowColorMenu((v) => !v)}
            >
              <i style={{ background: currentSwatch.value }} />
            </button>
            {showColorMenu && (
              <div className="wp-color-pop">
                {colors.map((swatch) => (
                  <button
                    key={swatch.key}
                    type="button"
                    title={swatch.title}
                    aria-label={swatch.title}
                    aria-pressed={swatch.key === draft.color}
                    style={{ background: swatch.value }}
                    onClick={() => {
                      applyPatch({ color: swatch.key })
                      setShowColorMenu(false)
                    }}
                  >
                    {draft.color === swatch.key && <Check size={12} />}
                  </button>
                ))}
              </div>
            )}
          </div>
          <label className="wp-kind-pill" title="切换碎片类型">
            <KindIcon size={13} />
            <select
              aria-label="碎片类型"
              value={draft.kind || 'text'}
              onChange={(ev) => {
                userPickedKindRef.current = true
                applyPatch({ kind: ev.target.value as SegmentDraft['kind'] })
              }}
            >
              <option value="text">思考笔记</option>
              <option value="formula">公式推导</option>
              <option value="excerpt">阅读摘录</option>
              <option value="image">图像资料</option>
            </select>
          </label>
          {originDoc && (
            <span className="wp-origin-crumb" title={originDoc.title}>
              <FileText size={12} />
              {originDoc.title}
            </span>
          )}
        </div>

        <div className="wp-topbar-right">
          {isNew && (
            <>
              <span className="wp-auto-hint">输入标题自动创建</span>
              <button type="button" className="wp-text-action" onClick={onClose}>
                取消
              </button>
            </>
          )}
          <IconButton
            label="公式推导键位与扩展设置"
            onClick={() => setShowDerivSettings(true)}
          >
            <Settings size={15} />
          </IconButton>
          <IconButton
            label="公式快捷片段"
            className={showLatexHelp ? 'wp-icon-active' : ''}
            onClick={() => setShowLatexHelp((v) => !v)}
          >
            <Sigma size={15} />
          </IconButton>
          <IconButton
            label="插入图片（也支持 Ctrl+V 粘贴）"
            disabled={uploading}
            onClick={() => fileInputRef.current?.click()}
          >
            <ImagePlus size={15} />
          </IconButton>
          <IconButton
            label={wide ? '恢复分屏宽度' : '展开宽屏书写'}
            className={wide ? 'wp-icon-active' : ''}
            onClick={toggleWide}
          >
            <Maximize size={15} />
          </IconButton>
          {!isNew && segment && (
            <div className="wp-popover-wrap" ref={moreMenuRef}>
              <IconButton
                label="更多操作"
                aria-expanded={showMoreMenu}
                onClick={() => {
                  setShowMoreMenu((v) => !v)
                  setConfirmRemove(false)
                }}
              >
                <Ellipsis size={16} />
              </IconButton>
              {showMoreMenu && (
                <div className="wp-more-pop">
                  {placement?.groupId && (
                    <button
                      type="button"
                      className="wp-menu-item"
                      onClick={() => {
                        setShowMoreMenu(false)
                        onDetach?.()
                      }}
                    >
                      <Unlink size={14} />
                      拆离磁吸组合
                    </button>
                  )}
                  {plugins.actions('contextMenu').map((act) => (
                    <button
                      key={act.id}
                      type="button"
                      className="wp-menu-item"
                      onClick={() => {
                        setShowMoreMenu(false)
                        act.run({ workspace: ws, documentId: doc.id, segmentId: segment.id })
                      }}
                    >
                      {act.title}
                    </button>
                  ))}
                  {placement &&
                    (confirmRemove ? (
                      <div className="wp-menu-confirm">
                        <p>{isReference ? '移除此处的引用？' : '从原文档删除这条碎片？'}</p>
                        <div>
                          <button
                            type="button"
                            className="danger"
                            onClick={() => {
                              setShowMoreMenu(false)
                              setConfirmRemove(false)
                              onRemove?.()
                            }}
                          >
                            {isReference ? '确认移除' : '确认删除'}
                          </button>
                          <button type="button" className="text-btn" onClick={() => setConfirmRemove(false)}>
                            取消
                          </button>
                        </div>
                      </div>
                    ) : (
                      <button
                        type="button"
                        className="wp-menu-item is-danger"
                        onClick={() => setConfirmRemove(true)}
                      >
                        {isReference ? '移除此引用' : '删除碎片'}
                      </button>
                    ))}
                </div>
              )}
            </div>
          )}
          <IconButton label="关闭书写页 (Esc)" onClick={handleCloseAttempt}>
            <X size={17} />
          </IconButton>
        </div>
      </header>

      <input
        type="file"
        hidden
        accept="image/*"
        ref={fileInputRef}
        onChange={(ev) => {
          void handleImageFile(ev.target.files?.[0])
          ev.target.value = ''
        }}
      />

      <div className="wp-scroll">
        <div className="wp-page">
          {!isNew && refs > 0 && (
            <div className="wp-banner wp-banner-sync">
              <Link2 size={13} />
              源文件的修改将实时同步到 {refs} 处引用
            </div>
          )}
          {showLatexHelp && (
            <div className="wp-banner wp-banner-help">
              行内公式 $…$，块级公式 $$…$$。公式内输入 frac、//、sqrt、int、sum、lim、dd、sub、sup、matrix、align 或希腊字母（如 alpha、nabla），按 Tab 自动展开并跳至下一参数。
            </div>
          )}
          {errorMsg && (
            <div className="en-error" role="alert">
              {errorMsg}
            </div>
          )}

          <input
            ref={titleInputRef}
            className="wp-title"
            value={draft.title}
            placeholder={isNew ? '输入标题即自动创建，回车开始书写…' : '无标题碎片'}
            autoComplete="off"
            onChange={(ev) => {
              const v = ev.target.value
              applyPatch({ title: v })
              maybeAutoCreate(v)
            }}
            onCompositionStart={() => {
              isComposingTitleRef.current = true
            }}
            onCompositionEnd={(ev) => {
              isComposingTitleRef.current = false
              const v = (ev.target as HTMLInputElement).value
              applyPatch({ title: v })
              maybeAutoCreate(v)
            }}
            onKeyDown={(ev) => {
              if (ev.nativeEvent.isComposing) return
              if (ev.key === 'Enter') {
                ev.preventDefault()
                if (isNew) {
                  if (draftRef.current.title.trim()) {
                    if (autoCreatedRef.current) outlinerRef.current?.focusFirst()
                    else commitNewDraft(true)
                  } else {
                    outlinerRef.current?.focusFirst()
                  }
                } else {
                  outlinerRef.current?.focusFirst()
                }
              }
            }}
            onBlur={() => {
              if (isNew && !autoCreatedRef.current && draftRef.current.title.trim()) {
                commitNewDraft(false)
              }
            }}
          />

          <div className="wp-meta-bar">
            {source?.type === 'pdf' && (
              <button type="button" className="wp-pdf-pill" onClick={() => onSource?.(source)}>
                <BookOpen size={13} />
                PDF · 第 {source.page || 1} 页
                <ArrowUpRight size={12} />
              </button>
            )}
            {(draft.tags || []).map((tag) => (
              <span key={tag} className="wp-tag-chip">
                <button type="button" className="wp-tag-link" onClick={() => onConcept?.(tag)}>
                  # {tag}
                </button>
                <button
                  type="button"
                  className="wp-tag-del"
                  aria-label={'移除标签 ' + tag}
                  onClick={() => removeTag(tag)}
                >
                  <X size={11} />
                </button>
              </span>
            ))}
            <input
              className="wp-tag-add"
              value={newTagText}
              placeholder="+ 添加标签"
              onChange={(ev) => setNewTagText(ev.target.value)}
              onKeyDown={(ev) => {
                if (ev.nativeEvent.isComposing) return
                if (ev.key === 'Enter' || ev.key === ',' || ev.key === ' ') {
                  if (newTagText.trim()) {
                    ev.preventDefault()
                    addTagFromInput(newTagText)
                  }
                } else if (ev.key === 'Backspace' && !newTagText && (draft.tags || []).length) {
                  removeTag((draft.tags || [])[(draft.tags || []).length - 1])
                }
              }}
              onBlur={() => {
                if (newTagText.trim()) addTagFromInput(newTagText)
              }}
            />
          </div>

          {draft.kind === 'formula' ? (
            <DerivationOutliner
              ref={outlinerRef}
              initial={draft.body || ''}
              suggestions={suggestions}
              onConcept={onConcept}
              segmentId={segment?.id}
              rowRefs={rowRefs}
              onOpenRowRef={(segmentId, line) => {
                const source = ws.segments[segmentId]
                if (source) onOpenSegment?.(source, line)
              }}
              onRemoveRowRef={(sourceSegmentId, refId) => onRemoveRowRef?.(sourceSegmentId, refId)}
              flashLineIndex={flashLineIndex}
              rowRefContextLines={rowRefContextLines}
              onChange={(nextBody) => applyPatch({ body: nextBody })}
            />
          ) : (
            <LogseqOutliner
              ref={outlinerRef}
              initial={draft.body || ''}
              suggestions={suggestions}
              onConcept={onConcept}
              conceptCandidates={conceptCandidates}
              resolveConceptPreview={resolveConceptPreview}
              segmentId={segment?.id}
              rowRefs={rowRefs}
              onOpenRowRef={(segmentId, line) => {
                const source = ws.segments[segmentId]
                if (source) onOpenSegment?.(source, line)
              }}
              onRemoveRowRef={(sourceSegmentId, refId) => onRemoveRowRef?.(sourceSegmentId, refId)}
              flashLineIndex={flashLineIndex}
              rowRefContextLines={rowRefContextLines}
              formula={formula}
              openDerivation={openDerivation}
              derivationLines={derivationLines}
              onToggleDerivationBlock={toggleDerivationBlock}
              onEnableDerivationBlock={enableDerivationBlock}
              onSetDerivationMode={setDerivationMode}
              renderDerivationBlock={({ rowId, body, mode, onChange, onModeChange, onClose }) => (
                <DerivationOutliner
                  key={rowId}
                  embedded
                  mode={mode}
                  onModeChange={onModeChange}
                  onCloseEmbedded={onClose}
                  initial={body}
                  suggestions={suggestions}
                  onConcept={onConcept}
                  segmentId={segment?.id}
                  rowRefs={rowRefs}
                  onOpenRowRef={(segmentId, line) => {
                    const source = ws.segments[segmentId]
                    if (source) onOpenSegment?.(source, line)
                  }}
                  onRemoveRowRef={(sourceSegmentId, refId) => onRemoveRowRef?.(sourceSegmentId, refId)}
                  onChange={onChange}
                />
              )}
              onChange={(nextBody) => applyPatch({ body: nextBody })}
            />
          )}

          <div className="wp-kbd-bar">
            {draft.kind === 'formula' ? (
              <>
                <span>单击项选中 · 双击行编辑</span>
                <span>拖拽拼装 · Alt 跨等号变号</span>
                <span>Tab 缩进中间步</span>
                <span>Enter / F2 编辑 · Esc 渲染</span>
              </>
            ) : (
              <>
                <span>Enter 新块</span>
                <span>Shift+Enter 块内换行</span>
                <span>Tab / Shift+Tab 层级</span>
                <span>$ 公式 + Tab 补全</span>
                <span>[[ 双链</span>
              </>
            )}
          </div>

          {!isNew && isReference && placement && segment && (
            <section className="wp-subpanel">
              <div className="wp-subpanel-head">
                <Link2 size={13} />
                当前文档引用设置
              </div>
              <div className="wp-ref-grid">
                <label>
                  外层展示切片
                  <select
                    value={getSliceLine(segment, placement) ?? ''}
                    onChange={(ev) =>
                      onUpdatePlacement?.(
                        slicePatch(segment, ev.target.value === '' ? undefined : Number(ev.target.value)),
                      )
                    }
                  >
                    <option value="">概念标题</option>
                    {segment.body.split('\n').map((line, idx) => {
                      const clean = line.replace(/^\s*[-#>]+\s*/, '').trim()
                      if (!clean || clean.startsWith('$$') || clean.startsWith('![')) return null
                      return (
                        <option key={idx} value={idx}>
                          {clean.slice(0, 48)}
                        </option>
                      )
                    })}
                  </select>
                </label>
                <label>
                  当前场景备注
                  <textarea
                    value={placement.context || ''}
                    rows={2}
                    placeholder="记下这条引用在当前推导中的具体作用…"
                    onChange={(ev) => onUpdatePlacement?.({ context: ev.target.value })}
                  />
                </label>
              </div>
            </section>
          )}

          {!isNew && linkedLinks.length > 0 && (
            <section className="wp-subpanel wp-links-panel">
              <button type="button" className="wp-subpanel-toggle" onClick={() => setRefsOpen((v) => !v)}>
                {refsOpen ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
                <Link2 size={13} />
                双向连接
                <span className="wp-count">{linkedLinks.length}</span>
              </button>
              {refsOpen && (
                <div className="wp-links-list">
                  <RelationLinks
                    ws={ws}
                    segmentId={segment!.id}
                    onOpen={(linked) => onOpenSegment?.(linked)}
                    onRemove={(a, b) => onRemoveLink?.(a, b)}
                  />
                </div>
              )}
            </section>
          )}
        </div>
      </div>

      {showDerivSettings && <DerivationSettingsModal onClose={() => setShowDerivSettings(false)} />}
    </aside>
  )
}
