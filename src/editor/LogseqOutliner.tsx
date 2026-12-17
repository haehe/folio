import { forwardRef, useCallback, useEffect, useImperativeHandle, useRef, useState } from 'react'
import type { KeyboardEvent as ReactKeyboardEvent, ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { ChevronDown, ChevronRight } from 'lucide-react'
import { plugins, type ConceptCandidate, type RowRefResolution, DEFAULT_ROW_REF_CONTEXT_LINES } from '../core'
import {
  assignBodyLines,
  expandSnippet,
  indentSubtree,
  isInsideUnclosedDisplayMath,
  isTargetInSelectedSubtrees,
  latexSnippets,
  mathEnvironment,
  moveBlockGroup,
  moveSubtree,
  newRow,
  parseLogseqBlocks,
  serializeLogseqBlocks,
  subtreeEnd,
} from './outline'
import type { OutlineRow, TabStop } from './outline'
import { applyEmbeddedBody, embeddedSubtreeBody } from './derivationEmbed'
import { InlineContent, MarkdownContent, RowRefSubitem, type ConceptPreviewResolver, type FormulaRenderProps } from './MarkdownContent'
import { buildCollapsedDerivationLatex, buildContinuationLatex, checkDerivationEquivalence } from './derivation'
import type { DerivationEquivalenceStatus } from './derivation'
import { completionFor, detectLatexCommand, filterLatexCandidates, nextLatexSlot } from './latexIme'
import type { LatexSlot } from './latexIme'
import { caretViewportRect, LatexImePopup } from './LatexImePopup'
import { writeClipboardText } from '../utils/clipboard'

export interface LogseqOutlinerHandle {
  focusFirst: () => void
  focusEnd: () => void
  insertSnippetText: (text: string) => void
}

export interface LogseqOutlinerProps {
  initial: string
  onChange: (body: string) => void
  suggestions?: string[]
  onConcept?: (name: string) => void
  /** `[[` 全局概念检索：返回匹配的概念与义项候选（由工作台注入，纯只读索引）。 */
  conceptCandidates?: (query: string) => ConceptCandidate[]
  /** `[[概念]]` 词条悬停预览解析器（严格不留存，视口层 portal）。 */
  resolveConceptPreview?: ConceptPreviewResolver
  placeholder?: string
  /** 所属碎片 ID，用于跨画布拖卡碰行的行级溯源。 */
  segmentId?: string
  /** 指向本碎片各行的行级溯源（已解析到正文行号）。 */
  rowRefs?: RowRefResolution[]
  onOpenRowRef?: (segmentId: string, line?: number) => void
  onRemoveRowRef?: (sourceSegmentId: string, refId: string) => void
  /** 需要短暂水墨脉冲高亮的来源行号。 */
  flashLineIndex?: number
  /** 行引用悬停上下文小窗的上下文行数。 */
  rowRefContextLines?: number
  formula?: FormulaRenderProps
  /** 自由推导块（行号已解析到源正文，零起始行号）。 */
  openDerivation?: boolean
  derivationLines?: { line: number; mode: 'one-sided' | 'two-sided' }[]
  /** 开启 / 关闭某行的自由推导块。 */
  onToggleDerivationBlock?: (lineIndex: number, mode: 'one-sided' | 'two-sided') => void
  /** 幂等开启某行的自由推导块（已开启时只确保模式匹配，绝不关闭）。 */
  onEnableDerivationBlock?: (lineIndex: number, mode: 'one-sided' | 'two-sided') => void
  /** 切换某行的单边 / 双边模式。 */
  onSetDerivationMode?: (lineIndex: number, mode: 'one-sided' | 'two-sided') => void
  /**
   * 内嵌推导器渲染器（由书写页注入，避免 editor 模块循环依赖）：
   * 传入某自由推导块根行的相对缩进正文，返回完整交互式推导器节点。
   */
  renderDerivationBlock?: (params: {
    rowId: string
    body: string
    mode: 'one-sided' | 'two-sided'
    onChange: (nextBody: string) => void
    onModeChange: (mode: 'one-sided' | 'two-sided') => void
    onClose: () => void
    /** 真正移除该推导块持久化记录（解除推导块），与「退出到阅读态」区分。 */
    onDetach?: () => void
  }) => ReactNode
}

function autoSizeTextarea(el: HTMLTextAreaElement | null) {
  if (!el) return
  el.style.height = 'auto'
  el.style.height = Math.max(26, el.scrollHeight) + 'px'
}

/** 判断文本是否包含成对的 $…$ / $$…$$ 公式（用于区分“公式行”与普通文本行）。 */
function containsFormula(text: string): boolean {
  return text.trim() !== '' && /\$\$[\s\S]+\$\$|(?<!\\)\$(?:\\.|[^$\n])+?\$/.test(text)
}

/** 判断一行是否适合作为推导块父行：含成对公式，或含 `=` 的推导表达式。 */
function isDerivableLine(text: string): boolean {
  if (containsFormula(text)) return true
  const core = text.replace(/^\s*[-*+]\s+/, '').trim()
  return core !== '' && core.includes('=')
}

/** 提取一行中的首个公式 LaTeX（优先 $$…$$，其次 $…$）。 */
function rowFormulaLatex(text: string): string | undefined {
  const display = text.match(/\$\$([\s\S]*?)\$\$/)
  if (display) return display[1].trim()
  const inline = text.match(/(?<!\\)\$((?:\\.|[^$\n])+?)\$/)
  if (inline) return inline[1].trim()
  return undefined
}

function CustomExtensionBlock({ render, text }: { render: (text: string) => HTMLElement; text: string }) {
  const ref = useRef<HTMLDivElement>(null)
  useEffect(() => {
    const el = ref.current
    if (el) el.replaceChildren(render(text))
    return () => {
      el?.replaceChildren()
    }
  }, [render, text])
  return <div ref={ref} />
}

export const LogseqOutliner = forwardRef<LogseqOutlinerHandle, LogseqOutlinerProps>(function LogseqOutliner(
  { initial, onChange, suggestions = [], onConcept, conceptCandidates, resolveConceptPreview, placeholder = '开始书写想法、大纲或公式…', segmentId, rowRefs = [], onOpenRowRef, onRemoveRowRef, flashLineIndex, rowRefContextLines = DEFAULT_ROW_REF_CONTEXT_LINES, formula, openDerivation, derivationLines = [], onToggleDerivationBlock, onEnableDerivationBlock, onSetDerivationMode, renderDerivationBlock },
  ref,
) {
  const [rows, setRows] = useState<OutlineRow[]>(() => parseLogseqBlocks(initial))
  const [folded, setFolded] = useState<Set<string>>(() => new Set())
  const [activeId, setActiveId] = useState('')
  const [selectedId, setSelectedId] = useState('')
  const [selectedRowIds, setSelectedRowIds] = useState<string[]>([])
  const [cursor, setCursor] = useState(0)
  const [suggestIdx, setSuggestIdx] = useState(0)
  const [rowDragging, setRowDragging] = useState(false)
  const [draggedIds, setDraggedIds] = useState<string[]>([])
  const [rowDrop, setRowDrop] = useState<{ targetId: string; placement: 'before' | 'child' | 'after' } | null>(null)
  const [flashRowId, setFlashRowId] = useState<string>()
  // —— `\` LaTeX 实时候选状态 ——
  const [imeQuery, setImeQuery] = useState<{ rowId: string; start: number; query: string } | null>(null)
  const [imeIndex, setImeIndex] = useState(0)
  const [imeAnchor, setImeAnchor] = useState({ left: 0, top: 0 })
  const imeSlotsRef = useRef<{ rowId: string; slots: LatexSlot[]; exit: number } | null>(null)
  // —— 自由推导块确认条 ——
  const [derivConfirm, setDerivConfirm] = useState<{ rowId: string; line: number } | null>(null)
  const derivCheckCache = useRef(new Map<string, DerivationEquivalenceStatus>())
  const derivByRowRef = useRef(new Map<string, { line: number; mode: 'one-sided' | 'two-sided' }>())
  // —— 推导块双态：交互编辑态（含于 activeDerivIds）vs 阅读态（.wp-deriv-shell 边框外壳） ——
  const [activeDerivIds, setActiveDerivIds] = useState<Set<string>>(() => {
    const line = derivationLines[0]?.line
    if (openDerivation && line !== undefined) {
      for (const [id, range] of assignBodyLines(rows)) {
        if (line >= range.start && line <= range.end) return new Set([id])
      }
    }
    return new Set()
  })

  const setDerivActive = useCallback((rowId: string, active: boolean) => {
    setActiveDerivIds((prev) => {
      const next = new Set(prev)
      if (active) next.add(rowId)
      else next.delete(rowId)
      return next
    })
  }, [])

  const textareaMap = useRef(new Map<string, HTMLTextAreaElement>())
  const rootRef = useRef<HTMLDivElement>(null)
  const rowDragRef = useRef<{ sourceIds: string[]; primaryIdx: number } | null>(null)
  const stopsRef = useRef<{ row: string; stops: TabStop[] }>({ row: '', stops: [] })
  const rowsRef = useRef(rows)
  rowsRef.current = rows
  const lastEmittedBodyRef = useRef(initial)
  useEffect(() => {
    if (flashLineIndex === undefined) return
    let target: string | undefined
    for (const [rowId, range] of assignBodyLines(rowsRef.current)) {
      if (flashLineIndex >= range.start && flashLineIndex <= range.end) {
        target = rowId
        break
      }
    }
    if (!target) return
    setFlashRowId(target)
    const timer = setTimeout(() => setFlashRowId(undefined), 1500)
    return () => clearTimeout(timer)
  }, [flashLineIndex])
  const pastRef = useRef<OutlineRow[][]>([])
  const futureRef = useRef<OutlineRow[][]>([])
  const typingRef = useRef<{ key: string; at: number } | null>(null)
  const selectDragRef = useRef<{ anchorId: string; startY: number; moved: boolean } | null>(null)
  const suppressClickRef = useRef(false)
  const focusRowIdRef = useRef('')

  const applyRows = useCallback(
    (nextRows: OutlineRow[]) => {
      const body = serializeLogseqBlocks(nextRows)
      rowsRef.current = nextRows
      setRows(nextRows)
      lastEmittedBodyRef.current = body
      onChange(body)
    },
    [onChange],
  )

  useEffect(() => {
    const currentBody = serializeLogseqBlocks(rowsRef.current)
    if (initial === currentBody || initial === lastEmittedBodyRef.current) return
    const nextRows = parseLogseqBlocks(initial)
    typingRef.current = null
    rowsRef.current = nextRows
    lastEmittedBodyRef.current = initial
    setRows(nextRows)
    setFolded(new Set())
    setActiveId('')
    setSelectedId('')
    setSelectedRowIds([])
    setImeQuery(null)
    setDerivConfirm(null)
    focusRowIdRef.current = ''
  }, [initial])

  const pushHistory = useCallback(() => {
    pastRef.current.push(rowsRef.current)
    if (pastRef.current.length > 100) pastRef.current.shift()
    futureRef.current = []
  }, [])

  const commit = useCallback(
    (nextRows: OutlineRow[]) => {
      typingRef.current = null
      pushHistory()
      applyRows(nextRows)
    },
    [pushHistory, applyRows],
  )

  const commitTyping = useCallback(
    (key: string, nextRows: OutlineRow[]) => {
      const now = Date.now()
      const s = typingRef.current
      if (s && s.key === key && now - s.at < 400) {
        applyRows(nextRows)
        return
      }
      typingRef.current = null
      pushHistory()
      applyRows(nextRows)
      typingRef.current = { key, at: now }
    },
    [pushHistory, applyRows],
  )

  const clearSelection = useCallback(() => {
    setSelectedId('')
    setSelectedRowIds([])
    focusRowIdRef.current = ''
  }, [])

  const undo = useCallback(() => {
    const past = pastRef.current
    if (!past.length) return
    typingRef.current = null
    const prev = past.pop()!
    futureRef.current.push(rowsRef.current)
    if (futureRef.current.length > 100) futureRef.current.shift()
    clearSelection()
    setActiveId('')
    applyRows(prev)
  }, [applyRows, clearSelection])

  const redo = useCallback(() => {
    const future = futureRef.current
    if (!future.length) return
    typingRef.current = null
    const next = future.pop()!
    pastRef.current.push(rowsRef.current)
    if (pastRef.current.length > 100) pastRef.current.shift()
    clearSelection()
    setActiveId('')
    applyRows(next)
  }, [applyRows, clearSelection])

  const focusRow = useCallback((rowId: string, selStart?: number, selEnd = selStart) => {
    setActiveId(rowId)
    setSelectedId('')
    setSelectedRowIds([])
    focusRowIdRef.current = ''
    queueMicrotask(() => {
      const el = textareaMap.current.get(rowId)
      if (!el) return
      autoSizeTextarea(el)
      el.focus()
      const len = el.value.length
      const start = selStart === undefined ? len : Math.max(0, Math.min(len, selStart))
      const end = selEnd === undefined ? start : Math.max(0, Math.min(len, selEnd))
      el.setSelectionRange(start, end)
      setCursor(start)
    })
  }, [])

  useImperativeHandle(
    ref,
    () => ({
      focusFirst() {
        const list = rowsRef.current
        if (!list.length) return
        focusRow(list[0].id, list[0].text.length)
      },
      focusEnd() {
        const list = rowsRef.current
        if (!list.length) return
        const last = list[list.length - 1]
        if (last.text.trim() !== '') {
          const added = newRow('', 0, '- ')
          commit([...list, added])
          focusRow(added.id, 0)
        } else {
          focusRow(last.id, last.text.length)
        }
      },
      insertSnippetText(snippetText: string) {
        const list = rowsRef.current
        const activeIdx = list.findIndex((r) => r.id === activeId)
        if (activeIdx >= 0) {
          const row = list[activeIdx]
          const next = [...list]
          if (!row.text.trim()) {
            next[activeIdx] = { ...row, text: snippetText }
            commit(next)
            focusRow(row.id, snippetText.length)
          } else {
            const added = newRow(snippetText, row.depth, row.marker || '- ')
            next.splice(activeIdx + 1, 0, added)
            commit(next)
            focusRow(added.id, snippetText.length)
          }
        } else {
          const last = list[list.length - 1]
          if (last && !last.text.trim()) {
            const next = [...list]
            next[list.length - 1] = { ...last, text: snippetText }
            commit(next)
            focusRow(last.id, snippetText.length)
          } else {
            const added = newRow(snippetText, 0, '- ')
            commit([...list, added])
            focusRow(added.id, snippetText.length)
          }
        }
      },
    }),
    [activeId, commit, focusRow],
  )

  const visibleIndices: number[] = []
  let hiddenAfterDepth = Infinity
  for (let idx = 0; idx < rows.length; idx++) {
    const row = rows[idx]
    if (row.depth > hiddenAfterDepth) continue
    hiddenAfterDepth = Infinity
    visibleIndices.push(idx)
    if (subtreeEnd(rows, idx) > idx + 1 && folded.has(row.id)) hiddenAfterDepth = row.depth
  }
  const visibleRowIds = visibleIndices.map((idx) => rows[idx].id)

  const selectedIdRef = useRef(selectedId)
  selectedIdRef.current = selectedId
  const selectedRowIdsRef = useRef(selectedRowIds)
  selectedRowIdsRef.current = selectedRowIds
  const visibleRowIdsRef = useRef<string[]>([])
  visibleRowIdsRef.current = visibleRowIds

  const extendSelection = (anchorId: string, currentId: string) => {
    const vis = visibleRowIdsRef.current
    const a = vis.indexOf(anchorId)
    const c = vis.indexOf(currentId)
    if (a < 0 || c < 0) return
    const min = Math.min(a, c)
    const max = Math.max(a, c)
    setActiveId('')
    setSelectedRowIds(vis.slice(min, max + 1))
    focusRowIdRef.current = currentId
  }

  const setSingleSelection = (rowId: string) => {
    setActiveId('')
    setSelectedId(rowId)
    setSelectedRowIds([rowId])
    focusRowIdRef.current = rowId
  }

  const selectRow = (rowId: string, shift: boolean) => {
    if (shift && selectedIdRef.current) extendSelection(selectedIdRef.current, rowId)
    else setSingleSelection(rowId)
  }

  const toggleBulletSelection = (rowId: string) => {
    setActiveId('')
    const current = selectedRowIdsRef.current
    const order = new Map(rowsRef.current.map((r, index) => [r.id, index]))
    const nextSet = new Set(current)
    if (nextSet.has(rowId)) nextSet.delete(rowId)
    else nextSet.add(rowId)
    const next = [...nextSet].sort((a, b) => (order.get(a) ?? 0) - (order.get(b) ?? 0))
    setSelectedRowIds(next)
    setSelectedId(next[0] ?? '')
    focusRowIdRef.current = next.includes(rowId) ? rowId : (next[next.length - 1] ?? '')
  }

  const deleteSelectedRows = () => {
    const list = rowsRef.current
    const ids = new Set(selectedRowIdsRef.current)
    if (!ids.size) return
    const remaining = list.filter((r) => !ids.has(r.id))
    commit(remaining.length ? remaining : [newRow('', 0, '- ')])
    clearSelection()
  }

  const indentSelectedRows = (outdent: boolean) => {
    const list = rowsRef.current
    const ids = new Set(selectedRowIdsRef.current)
    if (!ids.size) return
    const topLevel = list
      .map((row, i) => ({ row, i }))
      .filter(({ row }) => ids.has(row.id))
      .filter(({ row, i }) => {
        let parentIdx = -1
        for (let j = i - 1; j >= 0; j--) {
          if (list[j].depth < row.depth) {
            parentIdx = j
            break
          }
        }
        return parentIdx < 0 || !ids.has(list[parentIdx].id)
      })
    let working = list
    for (const { row } of topLevel) {
      const idx = working.findIndex((r) => r.id === row.id)
      if (idx < 0) continue
      working = indentSubtree(working, idx, outdent)
    }
    commit(working)
  }

  const copySelectedRows = () => {
    const list = rowsRef.current
    const ids = new Set(selectedRowIdsRef.current)
    if (!ids.size) return
    void writeClipboardText(serializeLogseqBlocks(list.filter((r) => ids.has(r.id)))).catch(() => {})
  }

  const foldRow = (rowId: string) => {
    setFolded((prev) => {
      const next = new Set(prev)
      if (next.has(rowId)) next.delete(rowId)
      else next.add(rowId)
      return next
    })
  }

  const undoRef = useRef(undo)
  undoRef.current = undo
  const redoRef = useRef(redo)
  redoRef.current = redo
  const commitRef = useRef(commit)
  commitRef.current = commit
  const focusRowRef = useRef(focusRow)
  focusRowRef.current = focusRow
  const extendSelectionRef = useRef(extendSelection)
  extendSelectionRef.current = extendSelection
  const indentSelectedRowsRef = useRef(indentSelectedRows)
  indentSelectedRowsRef.current = indentSelectedRows
  const deleteSelectedRowsRef = useRef(deleteSelectedRows)
  deleteSelectedRowsRef.current = deleteSelectedRows
  const copySelectedRowsRef = useRef(copySelectedRows)
  copySelectedRowsRef.current = copySelectedRows
  const foldRowRef = useRef(foldRow)
  foldRowRef.current = foldRow

  // 捕获阶段拦截：撤销/重做、方向键多选、批量缩进/删除/复制、Enter 新建、F2 编辑、Space 折叠、Esc 取消。
  useEffect(() => {
    const onKey = (ev: KeyboardEvent) => {
      const el = document.activeElement as HTMLElement | null
      if (el && el.closest('textarea, input, select, [contenteditable="true"]')) return
      if (document.querySelector('.modal-backdrop, [role="dialog"]')) return
      // 事件发生在内嵌推导器内部时，交由其自身处理，避免与外层大纲快捷键冲突。
      const origin = ev.target as HTMLElement | null
      if (origin && origin.closest && origin.closest('.dv-outliner.is-embedded')) return
      // 焦点或活跃选区落在内嵌推导块内（如点击后焦点切到 `.dv-outliner` 根容器）时同样让行。
      const activeEl = document.activeElement as HTMLElement | null
      if (activeEl && activeEl.closest && activeEl.closest('.dv-outliner.is-embedded')) return
      if (document.querySelector('.dv-outliner.is-embedded .dv-row.is-selected, .dv-outliner.is-embedded .dv-chip.is-selected, .dv-outliner.is-embedded .dv-inner-chip.is-inner-selected')) return

      const mod = ev.ctrlKey || ev.metaKey
      if (mod && !ev.shiftKey && (ev.key === 'z' || ev.key === 'Z')) {
        ev.preventDefault()
        ev.stopPropagation()
        ev.stopImmediatePropagation()
        undoRef.current()
        return
      }
      if (mod && ((ev.shiftKey && (ev.key === 'z' || ev.key === 'Z')) || ev.key === 'y' || ev.key === 'Y')) {
        ev.preventDefault()
        ev.stopPropagation()
        ev.stopImmediatePropagation()
        redoRef.current()
        return
      }

      const vis = visibleRowIdsRef.current
      const selIds = selectedRowIdsRef.current
      const hasSel = selIds.length > 0

      if (ev.key === 'ArrowDown' || ev.key === 'ArrowUp') {
        if (!vis.length) return
        ev.preventDefault()
        ev.stopPropagation()
        ev.stopImmediatePropagation()
        const dir = ev.key === 'ArrowDown' ? 1 : -1
        if (!hasSel) {
          const id = ev.key === 'ArrowDown' ? vis[0] : vis[vis.length - 1]
          setActiveId('')
          setSelectedId(id)
          setSelectedRowIds([id])
          focusRowIdRef.current = id
          return
        }
        const focusId = focusRowIdRef.current || selIds[selIds.length - 1]
        const curIdx = vis.indexOf(focusId)
        const target = curIdx + dir
        if (target >= 0 && target < vis.length) {
          const targetId = vis[target]
          if (ev.shiftKey) {
            const anchorId = selectedIdRef.current || selIds[0]
            extendSelectionRef.current(anchorId, targetId)
          } else {
            setActiveId('')
            setSelectedId(targetId)
            setSelectedRowIds([targetId])
            focusRowIdRef.current = targetId
          }
        }
        return
      }

      if (!hasSel) return

      if (ev.key === 'Tab') {
        ev.preventDefault()
        ev.stopPropagation()
        ev.stopImmediatePropagation()
        indentSelectedRowsRef.current(ev.shiftKey)
        return
      }
      if (ev.key === 'Delete' || ev.key === 'Backspace') {
        ev.preventDefault()
        ev.stopPropagation()
        ev.stopImmediatePropagation()
        deleteSelectedRowsRef.current()
        return
      }
      if (mod && (ev.key === 'c' || ev.key === 'C')) {
        ev.preventDefault()
        ev.stopPropagation()
        ev.stopImmediatePropagation()
        copySelectedRowsRef.current()
        return
      }
      if (ev.key === 'Enter' && !ev.shiftKey && !ev.ctrlKey && !ev.metaKey && !ev.altKey) {
        ev.preventDefault()
        ev.stopPropagation()
        ev.stopImmediatePropagation()
        const list = rowsRef.current
        const ids = new Set(selIds)
        let lastIdx = -1
        for (let i = list.length - 1; i >= 0; i--) {
          if (ids.has(list[i].id)) {
            lastIdx = i
            break
          }
        }
        if (lastIdx >= 0) {
          const added = newRow('', list[lastIdx].depth, list[lastIdx].marker || '- ')
          const next = [...list]
          next.splice(lastIdx + 1, 0, added)
          commitRef.current(next)
          clearSelection()
          focusRowRef.current(added.id, 0)
        }
        return
      }
      if (ev.key === 'F2') {
        ev.preventDefault()
        ev.stopPropagation()
        ev.stopImmediatePropagation()
        const focusId = focusRowIdRef.current || selIds[selIds.length - 1]
        const row = rowsRef.current.find((r) => r.id === focusId)
        clearSelection()
        focusRowRef.current(focusId, row ? row.text.length : 0)
        return
      }
      if (ev.key === ' ') {
        const anchorId = selectedIdRef.current || selIds[0]
        const anchorIdx = rowsRef.current.findIndex((r) => r.id === anchorId)
        if (anchorIdx >= 0 && subtreeEnd(rowsRef.current, anchorIdx) > anchorIdx + 1) {
          ev.preventDefault()
          ev.stopPropagation()
          ev.stopImmediatePropagation()
          foldRowRef.current(anchorId)
        }
        return
      }
      if (ev.key === 'Escape') {
        ev.preventDefault()
        ev.stopPropagation()
        ev.stopImmediatePropagation()
        clearSelection()
        return
      }
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [clearSelection])

  // 点击出写页外时取消行选中，避免全局快捷键误触。
  useEffect(() => {
    if (!selectedRowIds.length) return
    const onDown = (ev: PointerEvent) => {
      if (rootRef.current && !rootRef.current.contains(ev.target as Node)) clearSelection()
    }
    document.addEventListener('pointerdown', onDown)
    return () => document.removeEventListener('pointerdown', onDown)
  }, [selectedRowIds.length, clearSelection])

  // 点击内嵌推导块内部时清空外层大纲的选中态，避免两层选中互相抢键。
  useEffect(() => {
    const onDown = (ev: PointerEvent) => {
      const target = ev.target as HTMLElement | null
      if (target && target.closest && target.closest('.dv-outliner.is-embedded')) {
        if (selectedRowIdsRef.current.length) clearSelection()
      }
    }
    document.addEventListener('pointerdown', onDown, true)
    return () => document.removeEventListener('pointerdown', onDown, true)
  }, [clearSelection])

  const replaceText = (
    rowIndex: number,
    from: number,
    to: number,
    replacement: string,
    nextStart = from + replacement.length,
    nextEnd = nextStart,
  ) => {
    const row = rows[rowIndex]
    const next = [...rows]
    next[rowIndex] = { ...row, text: row.text.slice(0, from) + replacement + row.text.slice(to) }
    commit(next)
    focusRow(row.id, nextStart, nextEnd)
  }

  const activeRow = rows.find((r) => r.id === activeId)
  const beforeCursor = activeRow ? activeRow.text.slice(0, cursor) : ''
  const linkMatch = /(?:\[\[([^\]\[]*)|(?:^|\s)#([\p{L}\p{N}_\-/]*))$/u.exec(beforeCursor)
  const linkQuery = linkMatch?.[1] ?? linkMatch?.[2] ?? ''
  const isWikiQuery = linkMatch?.[1] !== undefined && Boolean(conceptCandidates)
  // 全局概念检索候选（含义项角标与上下文摘要）；无精确同名词条时附加「+ 新建概念」。
  const wikiItems: {
    key: string
    label: string
    sheet?: string
    insertText: string
    previewLines: string[]
    create?: boolean
  }[] = isWikiQuery
    ? (() => {
        const items: typeof wikiItems = conceptCandidates!(linkQuery)
          .slice(0, 8)
          .map((c) => ({
            key: 'c:' + c.conceptId + ':' + c.insertText,
            label: c.conceptTitle,
            ...(c.sheetTitle ? { sheet: c.sheetTitle } : {}),
            insertText: c.insertText,
            previewLines: c.previewLines,
            create: false,
          }))
        const typed = linkQuery.trim()
        if (typed && !items.some((i) => !i.sheet && i.label === typed))
          items.push({ key: 'new', label: typed, insertText: typed, previewLines: [], create: true })
        return items
      })()
    : []
  const matches = linkMatch && !isWikiQuery
    ? [...new Set(suggestions)]
        .filter((item) => item.toLocaleLowerCase().includes(linkQuery.toLocaleLowerCase()))
        .slice(0, 6)
    : []
  const suggestCount = isWikiQuery ? wikiItems.length : matches.length
  // 渐进上下文展开：候选 ≤5 条时逐条展开 2~3 行上下文，>5 条时仅展开当前高亮项。
  const showAllContext = wikiItems.length <= 5

  const applySuggestion = (rowIndex: number, choice: string) => {
    const isWiki = linkMatch?.[1] !== undefined
    const from = cursor - linkQuery.length
    const to = isWiki && rows[rowIndex].text.slice(cursor, cursor + 2) === ']]' ? cursor + 2 : cursor
    replaceText(rowIndex, from, to, isWiki ? choice + ']]' : choice + ' ')
    setSuggestIdx(0)
  }
  const applyWikiItem = (rowIndex: number, item: (typeof wikiItems)[number]) => {
    const from = cursor - linkQuery.length
    const to = rows[rowIndex].text.slice(cursor, cursor + 2) === ']]' ? cursor + 2 : cursor
    replaceText(rowIndex, from, to, '[[' + item.insertText + ']]')
    setSuggestIdx(0)
  }

  const imeCandidates = imeQuery ? filterLatexCandidates(imeQuery.query) : []

  const applyImeCandidate = (rowIndex: number, candidate: (typeof imeCandidates)[number]) => {
    if (!imeQuery || imeQuery.rowId !== rows[rowIndex].id) return
    const from = imeQuery.start
    const to = from + 1 + imeQuery.query.length
    const completion = completionFor(candidate)
    const slots = completion.slots.map((slot) => ({ start: from + slot.start, end: from + slot.end }))
    const exit = from + completion.text.length
    const first = slots[0]
    imeSlotsRef.current = { rowId: rows[rowIndex].id, slots, exit }
    replaceText(rowIndex, from, to, completion.text, first ? first.start : exit, first ? first.end : exit)
    setImeQuery(null)
    setImeIndex(0)
  }

  const allSnippets = [...plugins.snippets(), ...latexSnippets]

  /** 找到某行所属自由推导块的模式（无则返回 undefined）。 */
  const derivModeAt = (rowIndex: number): 'one-sided' | 'two-sided' | undefined => {
    const list = rowsRef.current
    if (rowIndex < 0 || rowIndex >= list.length) return undefined
    if (list[rowIndex].depth === 0) return derivByRowRef.current.get(list[rowIndex].id)?.mode
    let probeDepth = list[rowIndex].depth
    for (let j = rowIndex - 1; j >= 0; j--) {
      if (list[j].depth < probeDepth) {
        const d = derivByRowRef.current.get(list[j].id)
        if (d) return d.mode
        probeDepth = list[j].depth
      }
    }
    return undefined
  }

  /** 判断某行是否处于某个推导块子树内部（是其子孙，而非推导块根行本身）。 */
  const insideDerivSubtree = (list: OutlineRow[], rowIndex: number): boolean => {
    const row = list[rowIndex]
    if (!row || row.depth <= 0) return false
    let probeDepth = row.depth
    for (let j = rowIndex - 1; j >= 0; j--) {
      if (list[j].depth < probeDepth) {
        if (derivByRowRef.current.has(list[j].id)) return true
        probeDepth = list[j].depth
      }
    }
    return false
  }

  /**
   * 开启自由推导块；单边模式下若其唯一子行仍为空，自动用父行公式预填 `= RHS` 并聚焦。
   *
   * 顺序关键：先 `commit(next)` 让正文（含预填子行）同步进 `draftRef`，再用实时行号幂等开启，
   * 避免旧实现的「先切换、后填充」导致切换态/锚点失配，进而让后续 Enter 退回外层反复生成重复块。
   */
  const activateDerivation = (parentRowId: string, line: number) => {
    const list = rowsRef.current
    const rootIdx = list.findIndex((r) => r.id === parentRowId)
    if (rootIdx < 0) return
    let next = list
    let childRow: OutlineRow | null = null
    const end = subtreeEnd(list, rootIdx)
    if (end - rootIdx - 1 === 1) {
      const child = list[rootIdx + 1]
      if (!child.text.trim()) {
        const parentLatex = rowFormulaLatex(list[rootIdx].text)
        if (parentLatex) {
          const cont = buildContinuationLatex(parentLatex)
          if (cont) {
            const filled = '$$' + cont + '$$'
            next = [...list]
            next[rootIdx + 1] = { ...child, text: filled }
            childRow = next[rootIdx + 1]
          }
        }
      }
    }
    if (next !== list) commit(next)
    // 幂等开启：已开启时仅确保模式匹配，绝不反手关闭。
    onEnableDerivationBlock?.(line, 'one-sided')
    setDerivActive(parentRowId, true)
    if (childRow) focusRow(childRow.id, Math.max(0, childRow.text.length - 2))
  }

  const handleKeyDown = (event: ReactKeyboardEvent<HTMLTextAreaElement>, rowIndex: number) => {
    if (event.nativeEvent.isComposing || event.keyCode === 229 || event.ctrlKey || event.metaKey || event.altKey) {
      return
    }
    const row = rows[rowIndex]
    const target = event.currentTarget
    const start = target.selectionStart
    const end = target.selectionEnd
    const prefix = row.text.slice(0, start)
    const mathEnv = mathEnvironment(prefix)

    // —— `\` LaTeX 实时候选：浮窗打开时接管 ↑/↓/Enter/Tab/数字键/Esc ——
    if (imeQuery && imeQuery.rowId === row.id && imeCandidates.length) {
      if (event.key === 'Escape') {
        event.preventDefault()
        event.stopPropagation()
        setImeQuery(null)
        return
      }
      if (event.key === 'ArrowDown') {
        event.preventDefault()
        setImeIndex((imeIndex + 1) % imeCandidates.length)
        return
      }
      if (event.key === 'ArrowUp') {
        event.preventDefault()
        setImeIndex((imeIndex - 1 + imeCandidates.length) % imeCandidates.length)
        return
      }
      if ((event.key === 'Enter' || event.key === 'Tab') && !event.shiftKey) {
        event.preventDefault()
        event.stopPropagation()
        applyImeCandidate(rowIndex, imeCandidates[imeIndex % imeCandidates.length])
        return
      }
      if (/^[1-9]$/.test(event.key)) {
        const choice = imeCandidates[Number(event.key) - 1]
        if (choice) {
          event.preventDefault()
          applyImeCandidate(rowIndex, choice)
          return
        }
      }
    }

    // —— 智能槽位：存在活动槽位队列时，Tab / Shift+Tab 在槽位间跳转 ——
    if (event.key === 'Tab' && imeSlotsRef.current && imeSlotsRef.current.rowId === row.id) {
      event.preventDefault()
      const state = imeSlotsRef.current
      const targetSlot = nextLatexSlot(state.slots, start, event.shiftKey ? -1 : 1)
      if ('exit' in targetSlot) {
        focusRow(row.id, state.exit)
        imeSlotsRef.current = null
      } else {
        focusRow(row.id, targetSlot.start, targetSlot.end)
      }
      return
    }

    if (event.key === 'Escape') {
      event.preventDefault()
      event.stopPropagation()
      setActiveId('')
      setSelectedId(row.id)
      setSelectedRowIds([row.id])
      focusRowIdRef.current = row.id
      target.blur()
      return
    }

    if (suggestCount && (event.key === 'ArrowDown' || event.key === 'ArrowUp')) {
      event.preventDefault()
      setSuggestIdx((suggestIdx + (event.key === 'ArrowDown' ? 1 : suggestCount - 1)) % suggestCount)
      return
    }
    if (suggestCount && !event.shiftKey && (event.key === 'Enter' || event.key === 'Tab')) {
      event.preventDefault()
      event.stopPropagation()
      if (isWikiQuery) applyWikiItem(rowIndex, wikiItems[suggestIdx % suggestCount])
      else applySuggestion(rowIndex, matches[suggestIdx % suggestCount])
      return
    }

    if (event.key === 'ArrowUp' && !event.shiftKey && start === end) {
      if (row.text.lastIndexOf('\n', start - 1) === -1) {
        const visPos = visibleIndices.indexOf(rowIndex)
        if (visPos > 0) {
          event.preventDefault()
          const prevRow = rows[visibleIndices[visPos - 1]]
          focusRow(prevRow.id, prevRow.text.length)
          return
        }
      }
    }
    if (event.key === 'ArrowDown' && !event.shiftKey && start === end) {
      if (row.text.indexOf('\n', start) === -1) {
        const visPos = visibleIndices.indexOf(rowIndex)
        if (visPos >= 0 && visPos < visibleIndices.length - 1) {
          event.preventDefault()
          const nextRow = rows[visibleIndices[visPos + 1]]
          focusRow(nextRow.id, 0)
          return
        }
      }
    }

    if (event.key === 'Tab') {
      event.preventDefault()
      const snippet =
        mathEnv &&
        !event.shiftKey &&
        allSnippets.find(
          (s) =>
            prefix.endsWith(s.trigger) &&
            !/[a-zA-Z]/.test(prefix.charAt(prefix.length - s.trigger.length - 1)),
        )
      if (snippet) {
        let from = start - snippet.trigger.length
        if (prefix[from - 1] === '\\' && snippet.expansion.startsWith('\\')) from--
        const parsed = expandSnippet(snippet.expansion)
        const stops = parsed.stops.map((st) => ({ start: from + st.start, end: from + st.end }))
        const firstStop = stops.shift()
        stopsRef.current = { row: row.id, stops }
        replaceText(
          rowIndex,
          from,
          end,
          parsed.text,
          firstStop?.start ?? from + parsed.text.length,
          firstStop?.end,
        )
      } else if (!event.shiftKey && stopsRef.current.row === row.id && stopsRef.current.stops.length) {
        const nextStop = stopsRef.current.stops.shift()!
        focusRow(row.id, nextStop.start, nextStop.end)
      } else {
        const indented = indentSubtree(rows, rowIndex, event.shiftKey)
        commit(indented)
        focusRow(row.id, start, end)
        // Enter + Tab 无打断触发：缩进成子行后，基于新树定位真实父行（含公式或 `=` 推导式）并浮现确认条。
        if (!event.shiftKey) {
          const moved = indented[rowIndex]
          let parentIdx = -1
          for (let j = rowIndex - 1; j >= 0; j--) {
            if (indented[j].depth < moved.depth) {
              parentIdx = j
              break
            }
          }
          if (
            parentIdx >= 0 &&
            isDerivableLine(indented[parentIdx].text) &&
            !derivByRowRef.current.has(indented[parentIdx].id) &&
            !insideDerivSubtree(indented, rowIndex) &&
            !insideDerivSubtree(indented, parentIdx)
          ) {
            const line = assignBodyLines(indented).get(indented[parentIdx].id)?.start
            if (line !== undefined) setDerivConfirm({ rowId: indented[parentIdx].id, line })
          }
        }
      }
      return
    }

    if (event.key === 'Enter') {
      if (event.shiftKey) return
      // 刚开启推导块的确认条：按 Enter 直接开启（焦点可能落在子行或父行）。
      if (
        derivConfirm &&
        onToggleDerivationBlock &&
        (derivConfirm.rowId === row.id || rows[rowIndex - 1]?.id === derivConfirm.rowId)
      ) {
        event.preventDefault()
        event.stopPropagation()
        activateDerivation(derivConfirm.rowId, derivConfirm.line)
        setDerivConfirm(null)
        return
      }
      // 光标恰停在成对公式的闭合 `$` / `$$` 之前时视为公式已写完：跳到闭合符之后换行，避免卡在公式内部。
      const remainder = row.text.slice(end)
      const closingLen =
        mathEnv === '$$' && remainder.startsWith('$$')
          ? 2
          : mathEnv === '$' && remainder.startsWith('$') && !remainder.startsWith('$$')
            ? 1
            : 0
      if (!closingLen && isInsideUnclosedDisplayMath(prefix)) return
      event.preventDefault()
      event.stopPropagation()
      const splitAt = closingLen ? end + closingLen : end
      const next = [...rows]
      let createdText = row.text.slice(splitAt)
      // 单边链式：在推导块内 Enter 自动承接上一行等号右侧。
      if (derivModeAt(rowIndex) === 'one-sided') {
        const headText = row.text.slice(0, splitAt)
        const currentLatex = rowFormulaLatex(headText) ?? rowFormulaLatex(row.text)
        if (currentLatex) {
          const cont = buildContinuationLatex(currentLatex)
          if (cont) createdText = '$$' + cont + '$$'
        }
      }
      const created = newRow(createdText, row.depth, row.marker || '- ')
      next[rowIndex] = { ...row, text: row.text.slice(0, splitAt) }
      next.splice(rowIndex + 1, 0, created)
      commit(next)
      const caret = createdText.endsWith('$$') ? Math.max(0, createdText.length - 2) : createdText.length
      focusRow(created.id, caret)
      return
    }

    if (event.key === 'Backspace' && start === 0 && end === 0) {
      if (row.depth > 0) {
        event.preventDefault()
        commit(indentSubtree(rows, rowIndex, true))
        focusRow(row.id, 0)
        return
      }
      if (rowIndex > 0) {
        event.preventDefault()
        const prev = rows[rowIndex - 1]
        const joinPos = prev.text.length
        const next = [...rows]
        next.splice(rowIndex - 1, 2, { ...prev, text: prev.text + row.text })
        commit(next)
        focusRow(prev.id, joinPos)
        return
      }
    }

    if (
      event.key === '$' &&
      prefix.endsWith('$') &&
      row.text[start] === '$' &&
      !prefix.endsWith('$$') &&
      mathEnvironment(prefix.slice(0, -1)) === ''
    ) {
      event.preventDefault()
      replaceText(rowIndex, start, end, '$$', start + 1)
      return
    }
    if (
      start === end &&
      '$)]}'.includes(event.key) &&
      row.text[start] === event.key &&
      (mathEnv || event.key !== '$')
    ) {
      event.preventDefault()
      focusRow(row.id, start + 1)
      return
    }
    const closing =
      event.key === '$'
        ? '$'
        : mathEnv
          ? ({ '(': ')', '[': ']', '{': '}' } as Record<string, string>)[event.key]
          : undefined
    if (closing && prefix[prefix.length - 1] !== '\\') {
      event.preventDefault()
      replaceText(rowIndex, start, end, event.key + row.text.slice(start, end) + closing, start + 1, end + 1)
    }
  }

  const bodyLineRanges = assignBodyLines(rows)
  const badgeByRow = new Map<string, RowRefResolution[]>()
  for (const badge of rowRefs) {
    for (const [rowId, range] of bodyLineRanges) {
      if (badge.targetLine >= range.start && badge.targetLine <= range.end) {
        const list = badgeByRow.get(rowId) ?? []
        list.push(badge)
        badgeByRow.set(rowId, list)
        break
      }
    }
  }

  // —— 自由推导块：把已解析行号映射到大纲行 ——
  const derivByRow = new Map<string, { line: number; mode: 'one-sided' | 'two-sided' }>()
  for (const d of derivationLines) {
    for (const [rowId, range] of bodyLineRanges) {
      if (range.start === d.line) {
        derivByRow.set(rowId, d)
        break
      }
    }
  }
  derivByRowRef.current = derivByRow

  const derivStatusOf = (
    rowId: string,
    prevLatex: string | undefined,
    currLatex: string | undefined,
    mode: 'one-sided' | 'two-sided',
  ): DerivationEquivalenceStatus | undefined => {
    if (!prevLatex || !currLatex) return undefined
    const key = rowId + '\u0000' + prevLatex + '\u0000' + currLatex + '\u0000' + mode
    const cached = derivCheckCache.current.get(key)
    if (cached) return cached
    const status = checkDerivationEquivalence(prevLatex, currLatex, mode).status
    derivCheckCache.current.set(key, status)
    return status
  }
  const renderOutlineRow = (rowIndex: number): ReactNode => {
    const row = rows[rowIndex]
    const hasChildren = subtreeEnd(rows, rowIndex) > rowIndex + 1
    const isFolded = folded.has(row.id)
    const isActive = activeId === row.id
    const isSelected = selectedRowIds.includes(row.id)
    const hasMath = row.text.includes('$')
    const customRenderer = !isActive && row.text.trim() ? plugins.renderers().find((r) => r.match(row.text)) : null
    const headingMatch = !isActive ? /^(#{1,6})\s+(.+)$/.exec(row.text) : null
    const deriv = derivByRow.get(row.id)
        // 折叠自由推导父行时，复用 buildCollapsedDerivationLatex 展示「首行 = 结论」。
        let derivCollapsed: string | undefined
        if (deriv && hasChildren && isFolded && !isActive && row.text.trim()) {
          const firstLatex = rowFormulaLatex(row.text)
          const descendants: string[] = []
          for (let j = rowIndex + 1; j < subtreeEnd(rows, rowIndex); j++) {
            const latex = rowFormulaLatex(rows[j].text)
            if (latex) descendants.push(latex)
          }
          if (firstLatex && descendants.length) derivCollapsed = buildCollapsedDerivationLatex(firstLatex, descendants)
        }
        // 推导块内：找最近推导根，并取块内上一行公式作比较基准。
        let derivRootIdx = -1
        let derivPrevLatex: string | undefined
        if (row.depth > 0) {
          let probeDepth = row.depth
          for (let j = rowIndex - 1; j >= 0; j--) {
            if (rows[j].depth < probeDepth) {
              if (derivByRow.has(rows[j].id)) {
                derivRootIdx = j
                break
              }
              probeDepth = rows[j].depth
            }
          }
          if (derivRootIdx >= 0) {
            for (let j = rowIndex - 1; j >= derivRootIdx; j--) {
              const latex = rowFormulaLatex(rows[j].text)
              if (latex) {
                derivPrevLatex = latex
                break
              }
            }
          }
        }
        const derivStatus =
          derivRootIdx >= 0
            ? derivStatusOf(
                row.id,
                derivPrevLatex,
                rowFormulaLatex(row.text),
                derivByRow.get(rows[derivRootIdx].id)!.mode,
              )
            : undefined
        const derivCheckNode = derivStatus ? (
          <span
            className={
              'wp-deriv-check is-' +
              (derivStatus === 'equivalent' ? 'eq' : derivStatus === 'mismatch' ? 'mismatch' : 'skip')
            }
            title={derivStatus === 'equivalent' ? '等价' : derivStatus === 'mismatch' ? '不等价' : '跳过'}
          >
            {derivStatus === 'equivalent' ? '✓' : derivStatus === 'mismatch' ? '≠' : '?'}
          </span>
        ) : null

        return (
          <div
            key={row.id}
            data-row-id={row.id}
            data-segment-id={segmentId}
            data-row-drop-index={row.line ?? rowIndex}
            data-row-text={row.text.trim()}
            className={
              'wp-block' +
              (isActive ? ' is-active' : '') +
              (isSelected ? ' is-selected' : '') +
              (draggedIds.includes(row.id) ? ' is-group-dragging' : '') +
              (isFolded ? ' is-folded' : '') +
              (deriv ? ' is-derivation' : '') +
              (derivRootIdx >= 0 ? ' is-in-derivation' : '') +
              (flashRowId === row.id ? ' is-flashing' : '') +
              (rowDrop?.targetId === row.id ? ' row-drop-' + rowDrop.placement : '')
            }
            style={{ '--depth': Math.min(row.depth, 12) } as React.CSSProperties}
            onDragOver={(ev) => {
              const drag = rowDragRef.current
              if (!drag) return
              ev.preventDefault()
              ev.dataTransfer.dropEffect = 'move'
              if (isTargetInSelectedSubtrees(rowsRef.current, drag.sourceIds, row.id)) {
                setRowDrop(null)
                return
              }
              const rect = ev.currentTarget.getBoundingClientRect()
              const y = ev.clientY - rect.top
              const placement = y < rect.height * 0.25 ? 'before' : y < rect.height * 0.75 ? 'child' : 'after'
              setRowDrop({ targetId: row.id, placement })
            }}
            onDrop={(ev) => {
              const drag = rowDragRef.current
              if (!drag) return
              ev.preventDefault()
              ev.stopPropagation()
              const list = rowsRef.current
              if (!isTargetInSelectedSubtrees(list, drag.sourceIds, row.id)) {
                const rect = ev.currentTarget.getBoundingClientRect()
                const y = ev.clientY - rect.top
                const placement = y < rect.height * 0.25 ? 'before' : y < rect.height * 0.75 ? 'child' : 'after'
                if (drag.sourceIds.length > 1) {
                  const next = moveBlockGroup(list, drag.sourceIds, row.id, placement)
                  if (next !== list) {
                    commit(next)
                    setSelectedRowIds(drag.sourceIds)
                    setSelectedId(drag.sourceIds[0] ?? '')
                    focusRowIdRef.current = drag.sourceIds[drag.sourceIds.length - 1] ?? ''
                  }
                } else {
                  const src = list.findIndex((r) => r.id === drag.sourceIds[0])
                  const targetIdx = list.findIndex((r) => r.id === row.id)
                  if (src >= 0 && targetIdx >= 0 && targetIdx !== src) {
                    commit(moveSubtree(list, src, targetIdx, placement))
                  }
                }
                if (placement === 'child') {
                  setFolded((prev) => {
                    const next = new Set(prev)
                    next.delete(row.id)
                    return next
                  })
                }
              }
              setRowDragging(false)
              setDraggedIds([])
              setRowDrop(null)
              rowDragRef.current = null
            }}
          >
            {row.depth > 0 && (
              <div className="wp-guides" aria-hidden="true">
                {Array.from({ length: Math.min(row.depth, 12) }, (_, g) => (
                  <span key={g} className="wp-guide" style={{ left: g * 22 + 9 }} />
                ))}
              </div>
            )}
            <div className="wp-gutter">
              {hasChildren ? (
                <button
                  type="button"
                  className="wp-fold-btn"
                  aria-label={isFolded ? '展开子块' : '折叠子块'}
                  aria-expanded={!isFolded}
                  onClick={(ev) => {
                    ev.stopPropagation()
                    setFolded((prev) => {
                      const next = new Set(prev)
                      if (isFolded) next.delete(row.id)
                      else next.add(row.id)
                      return next
                    })
                  }}
                >
                  {isFolded ? <ChevronRight size={13} /> : <ChevronDown size={13} />}
                </button>
              ) : (
                <span className="wp-fold-spacer" />
              )}
              <button
                type="button"
                className={'wp-bullet' + (hasChildren && isFolded ? ' folded-dot' : '')}
                tabIndex={-1}
                aria-label="拖拽移动此块（按住 Shift 点击圆点多选后可整体拖动）"
                title="拖拽移动此块；按住 Shift 点击圆点可多选后整体拖动"
                draggable
                onDragStart={(ev) => {
                  const curSel = selectedRowIdsRef.current
                  const groupIds = curSel.length > 1 && curSel.includes(row.id) ? [...curSel] : [row.id]
                  rowDragRef.current = { sourceIds: groupIds, primaryIdx: rowIndex }
                  setDraggedIds(groupIds)
                  const dragText = rowsRef.current
                    .filter((r) => groupIds.includes(r.id))
                    .map((r) => r.text)
                    .join('\n')
                  ev.dataTransfer.setData('text/plain', dragText)
                  ev.dataTransfer.effectAllowed = 'move'
                  setRowDragging(true)
                }}
                onDragEnd={() => {
                  setRowDragging(false)
                  setDraggedIds([])
                  setRowDrop(null)
                  rowDragRef.current = null
                }}
                onClick={(ev) => {
                  ev.stopPropagation()
                  if (ev.shiftKey) {
                    ev.preventDefault()
                    toggleBulletSelection(row.id)
                  } else {
                    focusRow(row.id, row.text.length)
                  }
                }}
              >
                <i />
              </button>
            </div>
            <div className="wp-block-main">
              {isActive ? (
                <>
                  <textarea
                    className="wp-block-input"
                    aria-label={'第 ' + (rowIndex + 1) + ' 个大纲块'}
                    placeholder={rowIndex === 0 ? placeholder : '继续书写，Tab 缩进，输入 $ 写公式…'}
                    rows={1}
                    value={row.text}
                    ref={(el) => {
                      if (el) {
                        textareaMap.current.set(row.id, el)
                        autoSizeTextarea(el)
                      } else {
                        textareaMap.current.delete(row.id)
                      }
                    }}
                    onFocus={(ev) => {
                      autoSizeTextarea(ev.target)
                      setCursor(ev.target.selectionStart)
                    }}
                    onSelect={(ev) => setCursor(ev.currentTarget.selectionStart)}
                    onBlur={() => setActiveId((curr) => (curr === row.id ? '' : curr))}
                    onChange={(ev) => {
                      autoSizeTextarea(ev.target)
                      const val = ev.target.value
                      const next = [...rows]
                      next[rowIndex] = { ...row, text: val }
                      const caret = ev.target.selectionStart
                      const delta = val.length - row.text.length
                      if (stopsRef.current.row === row.id) {
                        stopsRef.current.stops = stopsRef.current.stops.map((st) =>
                          st.start >= caret - delta ? { start: st.start + delta, end: st.end + delta } : st,
                        )
                      }
                      if (imeSlotsRef.current && imeSlotsRef.current.rowId === row.id) {
                        imeSlotsRef.current.slots = imeSlotsRef.current.slots.map((slot) =>
                          slot.start >= caret - delta ? { start: slot.start + delta, end: slot.end + delta } : slot,
                        )
                        imeSlotsRef.current.exit += delta
                      }
                      // 用户继续输入普通文字时，确认条自动消失，按普通大纲处理。
                      if (derivConfirm) setDerivConfirm(null)
                      const detected = detectLatexCommand(val.slice(0, caret))
                      if (detected) {
                        setImeQuery({ rowId: row.id, start: detected.start, query: detected.query })
                        setImeIndex(0)
                        setImeAnchor(caretViewportRect(ev.target))
                      } else {
                        setImeQuery((cur) => (cur && cur.rowId === row.id ? null : cur))
                      }
                      commitTyping(row.id, next)
                      setCursor(caret)
                      setSuggestIdx(0)
                    }}
                    onKeyDown={(ev) => handleKeyDown(ev, rowIndex)}
                  />
                  {isWikiQuery &&
                    wikiItems.length > 0 &&
                    (() => {
                      // 视口级浮层：在当前编辑容器左侧弹出；左侧空间不足自动安全折返至视口内。
                      const width = Math.min(360, window.innerWidth - 24)
                      const container = rootRef.current?.getBoundingClientRect()
                      let left = container ? container.left - width - 12 : 12
                      if (left < 12) left = container ? Math.min(container.right + 12, window.innerWidth - width - 12) : 12
                      left = Math.max(12, left)
                      const top = Math.max(12, container ? container.top + 8 : 80)
                      return createPortal(
                        <div className="en-complete wp-complete wiki-pop" role="listbox" aria-label="概念检索" style={{ left, top, width }}>
                          {wikiItems.map((item, idx) => (
                            <button
                              key={item.key}
                              role="option"
                              aria-selected={idx === suggestIdx % suggestCount}
                              type="button"
                              onMouseDown={(ev) => ev.preventDefault()}
                              onClick={() => applyWikiItem(rowIndex, item)}
                            >
                              <span className="wp-suggest-title">
                                {item.create ? '+ 新建概念 “' + item.label + '”' : item.label}
                                {item.sheet && !item.create && <small className="en-concept-sheet">{item.sheet}</small>}
                              </span>
                              {!item.create &&
                                item.previewLines.length > 0 &&
                                (showAllContext || idx === suggestIdx % suggestCount) && (
                                  <span className="wp-suggest-context">
                                    {item.previewLines.slice(0, 3).map((line, li) => (
                                      <span key={li} className="wp-suggest-line">
                                        <InlineContent text={line} displayInlineMath />
                                      </span>
                                    ))}
                                  </span>
                                )}
                              {item.create && (
                                <span className="wp-suggest-context">按下 Enter 在正文写入 [[{item.label}]]</span>
                              )}
                            </button>
                          ))}
                        </div>,
                        document.body,
                      )
                    })()}
                  {!isWikiQuery && matches.length > 0 && (
                    <div className="en-complete wp-complete" role="listbox" aria-label="概念联想">
                      {matches.map((choice, idx) => (
                        <button
                          key={choice}
                          role="option"
                          aria-selected={idx === suggestIdx % suggestCount}
                          type="button"
                          onMouseDown={(ev) => ev.preventDefault()}
                          onClick={() => applySuggestion(rowIndex, choice)}
                        >
                          {choice}
                        </button>
                      ))}
                    </div>
                  )}
                  {hasMath && (
                    <div className="wp-math-live">
                      <MarkdownContent text={row.text} onConcept={onConcept} formula={formula} segmentId={segmentId} resolveConceptPreview={resolveConceptPreview} />
                    </div>
                  )}
                  {derivCheckNode}
                </>
              ) : (
                <div
                  className={'wp-block-view' + (!row.text.trim() ? ' is-empty' : '')}
                  onPointerDown={(ev) => {
                    if (ev.button !== 0) return
                    const t = ev.target as HTMLElement
                    if (t.closest('button, a, input, textarea')) return
                    if (!row.text.trim()) return
                    const anchorId = ev.shiftKey && selectedIdRef.current ? selectedIdRef.current : row.id
                    selectDragRef.current = { anchorId, startY: ev.clientY, moved: false }
                    document.body.style.userSelect = 'none'
                    const onMove = (mv: PointerEvent) => {
                      const d = selectDragRef.current
                      if (!d) return
                      if (!d.moved && Math.abs(mv.clientY - d.startY) > 3) {
                        d.moved = true
                        setActiveId('')
                        setSelectedId(d.anchorId)
                        setSelectedRowIds([d.anchorId])
                        focusRowIdRef.current = d.anchorId
                      }
                      if (d.moved) {
                        const el = document.elementFromPoint(mv.clientX, mv.clientY)
                        const rid = el?.closest('.wp-block')?.getAttribute('data-row-id')
                        if (rid) extendSelection(d.anchorId, rid)
                      }
                    }
                    const onUp = () => {
                      if (selectDragRef.current?.moved) {
                        suppressClickRef.current = true
                        setTimeout(() => {
                          suppressClickRef.current = false
                        }, 0)
                      }
                      selectDragRef.current = null
                      document.body.style.userSelect = ''
                      window.removeEventListener('pointermove', onMove)
                      window.removeEventListener('pointerup', onUp)
                    }
                    window.addEventListener('pointermove', onMove)
                    window.addEventListener('pointerup', onUp)
                  }}
                  onClick={(ev) => {
                    if (suppressClickRef.current) {
                      suppressClickRef.current = false
                      return
                    }
                    if ((ev.target as HTMLElement).closest('button, a, input, textarea')) return
                    if (!row.text.trim()) {
                      focusRow(row.id, row.text.length)
                      return
                    }
                    if (ev.shiftKey) {
                      selectRow(row.id, true)
                      return
                    }
                    if (containsFormula(row.text)) {
                      selectRow(row.id, false)
                      return
                    }
                    focusRow(row.id, row.text.length)
                  }}
                  onDoubleClick={(ev) => {
                    if ((ev.target as HTMLElement).closest('button, a')) return
                    // 阅读态外壳内的行双击交由外壳重新进入交互态，不直接进入源码编辑。
                    if (deriv || derivRootIdx >= 0) return
                    focusRow(row.id, row.text.length)
                  }}
                >
                  {derivCollapsed ? (
                    <div className="wp-md-deriv-collapsed">
                      <InlineContent text={'$$' + derivCollapsed + '$$'} onConcept={onConcept} formula={formula} segmentId={segmentId} resolveConceptPreview={resolveConceptPreview} />
                    </div>
                  ) : !row.text.trim() ? (
                    <span className="wp-placeholder">{rowIndex === 0 ? placeholder : '点击书写…'}</span>
                  ) : customRenderer ? (
                    <CustomExtensionBlock text={row.text} render={customRenderer.render} />
                  ) : headingMatch ? (
                    <div className={'wp-md-heading h' + headingMatch[1].length}>
                      <InlineContent text={headingMatch[2]} onConcept={onConcept} formula={formula} segmentId={segmentId} resolveConceptPreview={resolveConceptPreview} />
                    </div>
                  ) : row.text.includes('\n') ? (
                    <MarkdownContent text={row.text} onConcept={onConcept} formula={formula} segmentId={segmentId} resolveConceptPreview={resolveConceptPreview} />
                  ) : (
                    <InlineContent text={row.text} onConcept={onConcept} formula={formula} segmentId={segmentId} resolveConceptPreview={resolveConceptPreview} />
                  )}
                  {derivCheckNode}
                  {!deriv && derivRootIdx < 0 && onToggleDerivationBlock && containsFormula(row.text) && (
                    <button
                      type="button"
                      className="wp-deriv-convert"
                      title="把含公式的此行开启为自由推导块"
                      onClick={(ev) => {
                        ev.stopPropagation()
                        const startLine = bodyLineRanges.get(row.id)?.start
                        if (startLine !== undefined) activateDerivation(row.id, startLine)
                      }}
                    >
                      转为推导块
                    </button>
                  )}
                </div>
              )}
              {(badgeByRow.get(row.id) ?? []).map((badge) => (
                <RowRefSubitem
                  key={badge.refId}
                  badge={badge}
                  onOpen={(segmentId, line) => onOpenRowRef?.(segmentId, line)}
                  onRemove={(refId) => onRemoveRowRef?.(badge.sourceSegmentId, refId)}
                  rowRefContextLines={rowRefContextLines}
                />
              ))}
              {derivConfirm && derivConfirm.rowId === row.id && (
                <div
                  className="wp-deriv-bar"
                  onPointerDown={(ev) => ev.stopPropagation()}
                  onMouseDown={(ev) => ev.stopPropagation()}
                  onClick={(ev) => ev.stopPropagation()}
                >
                  <span>将此公式树设为推导块</span>
                  <button
                    type="button"
                    onClick={() => {
                      activateDerivation(derivConfirm.rowId, derivConfirm.line)
                      setDerivConfirm(null)
                    }}
                  >
                    开启（Enter）
                  </button>
                  <span className="wp-deriv-mode">按 Enter 或点击开启 · 继续输入文字则按普通大纲处理</span>
                </div>
              )}
            </div>
          </div>
        )
  }

  // 内嵌推导块根行会接管其整棵子树，跳过被涵盖的子行。
  let skipUntil = -1
  const visibleIndexSet = new Set(visibleIndices)
  return (
    <div
      className="wp-outliner"
      ref={rootRef}
      onClick={(e) => {
        if (e.target === e.currentTarget) {
          setSelectedId('')
          setSelectedRowIds([])
          const last = rows[rows.length - 1]
          if (last && last.text.trim() !== '') {
            const added = newRow('', 0, '- ')
            commit([...rows, added])
            focusRow(added.id, 0)
          } else if (last) {
            focusRow(last.id, last.text.length)
          }
        }
      }}
    >
      {visibleIndices.map((rowIndex) => {
        if (rowIndex < skipUntil) return null
        const row = rows[rowIndex]
        const deriv = derivByRow.get(row.id)
        const derivActive = deriv ? activeDerivIds.has(row.id) : false
        const derivEnd = subtreeEnd(rows, rowIndex)
        // 交互编辑态：整棵子树交给内嵌交互式推导器渲染。
        if (deriv && renderDerivationBlock && derivActive) {
          skipUntil = derivEnd
          return (
            <div
              key={row.id}
              data-row-id={row.id}
              data-segment-id={segmentId}
              className={
                'wp-block is-derivation is-embedded' + (flashRowId === row.id ? ' is-flashing' : '')
              }
              style={{ '--depth': Math.min(row.depth, 12) } as React.CSSProperties}
            >
              <div className="wp-block-main">
                {renderDerivationBlock({
                  rowId: row.id,
                  body: embeddedSubtreeBody(rows, rowIndex),
                  mode: deriv.mode,
                  onChange: (nextBody) => {
                    // 禁止使用闭包捕获的旧 rowIndex：改过根行文本后行号可能已漂移，按 id 动态重查。
                    const liveIdx = rowsRef.current.findIndex((r) => r.id === row.id)
                    if (liveIdx < 0) return
                    const applied = applyEmbeddedBody(rowsRef.current, liveIdx, nextBody, rowsRef.current[liveIdx].depth)
                    commitTyping(row.id, applied)
                  },
                  onModeChange: (m) => onSetDerivationMode?.(bodyLineRanges.get(row.id)?.start ?? deriv.line, m),
                  onClose: () => setDerivActive(row.id, false),
                  onDetach: () => {
                    onToggleDerivationBlock?.(bodyLineRanges.get(row.id)?.start ?? deriv.line, deriv.mode)
                    setDerivActive(row.id, false)
                  },
                })}
              </div>
            </div>
          )
        }
        // 阅读态：柔和边框外壳包裹根行与整棵子树（双击重新进入交互态）。
        if (deriv && !derivActive) {
          skipUntil = derivEnd
          const isFoldedRoot = folded.has(row.id)
          const childIdxs = isFoldedRoot
            ? []
            : Array.from({ length: derivEnd - rowIndex - 1 }, (_, k) => rowIndex + 1 + k).filter((j) =>
                visibleIndexSet.has(j),
              )
          return (
            <div
              key={row.id}
              className={'wp-deriv-shell' + (isFoldedRoot ? ' is-folded' : '')}
              data-deriv-root={row.id}
              data-segment-id={segmentId}
              onDoubleClick={(ev) => {
                const target = ev.target as HTMLElement
                if (target.closest && target.closest('button, a, input, textarea')) return
                setDerivActive(row.id, true)
                setFolded((prev) => {
                  const next = new Set(prev)
                  next.delete(row.id)
                  return next
                })
              }}
            >
              <div className="wp-deriv-shell-bar" onClick={(ev) => ev.stopPropagation()}>
                <span>推导块 · 双击进入</span>
                <button
                  type="button"
                  onClick={(ev) => {
                    ev.stopPropagation()
                    onToggleDerivationBlock?.(bodyLineRanges.get(row.id)?.start ?? deriv.line, deriv.mode)
                    setDerivActive(row.id, false)
                  }}
                >
                  解除推导块
                </button>
              </div>
              {renderOutlineRow(rowIndex)}
              {childIdxs.map((j) => renderOutlineRow(j))}
            </div>
          )
        }
        return renderOutlineRow(rowIndex)
      })}
      {imeQuery && imeCandidates.length > 0 && (
        <LatexImePopup
          anchor={imeAnchor}
          candidates={imeCandidates}
          activeIndex={imeIndex}
          onPick={(candidate) => {
            const idx = rows.findIndex((r) => r.id === imeQuery.rowId)
            if (idx >= 0) applyImeCandidate(idx, candidate)
          }}
          onHover={setImeIndex}
        />
      )}
    </div>
  )
})
