import { forwardRef, useCallback, useEffect, useImperativeHandle, useRef, useState } from 'react'
import type { ChangeEvent, CSSProperties, KeyboardEvent as ReactKeyboardEvent, PointerEvent as ReactPointerEvent } from 'react'
import { createPortal } from 'react-dom'
import { ChevronDown, ChevronRight } from 'lucide-react'
import { plugins, type RowRefResolution, DEFAULT_ROW_REF_CONTEXT_LINES } from '../core'
import {
  assignBodyLines,
  expandSnippet,
  indentSubtree,
  latexSnippets,
  mathEnvironment,
  moveSubtree,
  newRow,
  parseLogseqBlocks,
  serializeLogseqBlocks,
  subtreeEnd,
} from './outline'
import type { OutlineRow, TabStop } from './outline'
import { InlineContent, RowRefSubitem } from './MarkdownContent'
import type { LogseqOutlinerHandle } from './LogseqOutliner'
import { writeClipboardText } from '../utils/clipboard'
import {
  applyBinaryOpAfterTerm,
  applyMathOperatorToTerm,
  applyOperatorTemplate,
  buildCollapsedDerivationLatex,
  buildContinuationLatex,
  canExpandParens,
  canFactorOut,
  canSimplifyOrCancel,
  cancelFactorInFractionLatex,
  checkDerivationEquivalence,
  deleteTokenRange,
  expandParensLatex,
  expandSelectedInLatex,
  factorOutLatex,
  formatDerivationRow,
  insertTermIntoLatex,
  insertTermIntoFracPart,
  insertTermIntoScriptPart,
  insertTermIntoWrapperBody,
  isCrossEqualsDrop,
  isUnmodifiedContinuation,
  mergeTokenRange,
  moveFracSubTermOutSameRow,
  moveScriptSubTermOutSameRow,
  moveTermInLatex,
  moveTermIntoFracPart,
  moveTermIntoScriptPart,
  parseComplexSlots,
  parseDerivationRow,
  parseScriptTerm,
  parseWrapperTerm,
  rebuildComplexSlots,
  rebuildScriptTerm,
  rebuildWrapperTerm,
  replaceOperatorAt,
  replaceTokenRange,
  simplifyOrCancelLatex,
  splitFrac,
  splitTermToken,
  stepTermSelection,
  suggestCancelFactors,
  tokenizeLatexTerms,
  unwrapWrapperTerm,
  wrapRangeInParens,
} from './derivation'
import type {
  ComplexSlots,
  DerivationEquivalenceResult,
  DerivationRowData,
  MathOpKind,
  WrapperStructure,
} from './derivation'
import { loadConfig, onConfigChange } from './derivationConfig'
import type { DerivationConfig } from './derivationConfig'
import { autoSize, ChipMath, PreviewMath, rowKind } from './derivation/helpers'
import type {
  ChipEditState,
  DragState,
  ExtMenuState,
  FracFocusState,
  ScriptFocusState,
  SubTarget,
  WrapperFocusState,
} from './derivation/helpers'
import { DerivationToolbar } from './derivation/DerivationToolbar'
import { DerivationChip } from './derivation/DerivationChip'
import type { ChipDragSource } from './derivation/DerivationChip'
import { resolvePointerDropTarget } from './derivation/pointerDrag'
import type { PointerDropTarget } from './derivation/pointerDrag'
import { DerivationChipEditor, DerivationExtPopover } from './derivation/DerivationOverlays'
import { completionFor, detectLatexCommand, filterLatexCandidates, nextLatexSlot } from './latexIme'
import type { LatexSlot } from './latexIme'
import { caretViewportRect, LatexImePopup } from './LatexImePopup'
import './derivation.css'

export interface DerivationOutlinerProps {
  initial: string
  onChange: (body: string) => void
  suggestions?: string[]
  onConcept?: (name: string) => void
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
  /** 内嵌为普通大纲行中的自由推导块（默认 false，不影响独立「公式推导」卡片）。 */
  embedded?: boolean
  /** 内嵌推导块的推导模式（单边 / 双边）。 */
  mode?: 'one-sided' | 'two-sided'
  /** 切换内嵌推导块模式。 */
  onModeChange?: (mode: 'one-sided' | 'two-sided') => void
  /** 退出内嵌推导块（还原为普通大纲子树）。 */
  onCloseEmbedded?: () => void
}

export const DerivationOutliner = forwardRef<LogseqOutlinerHandle, DerivationOutlinerProps>(
  function DerivationOutliner(
    { initial, onChange, suggestions = [], onConcept, placeholder = '输入公式推导，如 a + b = c…', segmentId, rowRefs = [], onOpenRowRef, onRemoveRowRef, flashLineIndex, rowRefContextLines = DEFAULT_ROW_REF_CONTEXT_LINES, embedded = false, mode = 'one-sided', onModeChange, onCloseEmbedded },
    ref,
  ) {
    const [rows, setRows] = useState<OutlineRow[]>(() => parseLogseqBlocks(initial))
    const [folded, setFolded] = useState<Set<string>>(() => new Set())
    const [trunkOnly, setTrunkOnly] = useState(false)
    const [selectedId, setSelectedId] = useState('')
    const [selectedRowIds, setSelectedRowIds] = useState<string[]>([])
    const [activeId, setActiveId] = useState('')
    const [editingNoteId, setEditingNoteId] = useState('')
    const [chipSel, setChipSel] = useState<{ rowId: string; indices: number[] }>({ rowId: '', indices: [] })
    const [dragging, setDragging] = useState(false)
    const [dropCaret, setDropCaret] = useState<{ rowId: string; slot: number } | null>(null)
    const [bodyDrop, setBodyDrop] = useState<{ rowId: string; tokenIndex: number; slot: number } | null>(null)
    const [fracDrop, setFracDrop] = useState<{ rowId: string; tokenIndex: number; part: 'num' | 'den'; slot: number } | null>(null)
    const [scriptDrop, setScriptDrop] = useState<{ rowId: string; tokenIndex: number; part: 'sup' | 'sub'; slot: number } | null>(null)
    const [rowDragging, setRowDragging] = useState(false)
    const [rowDrop, setRowDrop] = useState<{ targetId: string; placement: 'before' | 'child' | 'after' } | null>(null)
    const [flashRowId, setFlashRowId] = useState<string>()
    const [extMenu, setExtMenu] = useState<ExtMenuState | null>(null)
    const [chipEdit, setChipEdit] = useState<ChipEditState | null>(null)
    const [wrapperFocus, setWrapperFocus] = useState<WrapperFocusState | null>(null)
    const [fracFocus, setFracFocus] = useState<FracFocusState | null>(null)
    const [scriptFocus, setScriptFocus] = useState<ScriptFocusState | null>(null)
    const [ghostCopy, setGhostCopy] = useState<{ rowId: string; latex: string } | null>(null)
    const [dragGhost, setDragGhost] = useState<{ x: number; y: number; raw: string; action: string } | null>(null)
    const [config, setConfig] = useState<DerivationConfig>(() => loadConfig())
    // —— 代数辅助（提取公因式浮窗 / 等价校验徽标忽略） ——
    const [factorPrompt, setFactorPrompt] = useState<{
      rowId: string
      from: number
      to: number
      expr: string
      draft: string
      sub?: SubTarget
    } | null>(null)
    const [cancelPrompt, setCancelPrompt] = useState<{
      rowId: string
      from: number
      to: number
      expr: string
      draft: string
      options: string[]
      sub?: SubTarget
    } | null>(null)
    const [ignoredChecks, setIgnoredChecks] = useState<Set<string>>(() => new Set())
    const derivCheckCache = useRef(new Map<string, DerivationEquivalenceResult>())
    // —— `\` LaTeX 实时候选状态 ——
    const [imeQuery, setImeQuery] = useState<{ rowId: string; start: number; query: string } | null>(null)
    const [imeIndex, setImeIndex] = useState(0)
    const [imeAnchor, setImeAnchor] = useState({ left: 0, top: 0 })
    const imeSlotsRef = useRef<{ rowId: string; slots: LatexSlot[]; exit: number } | null>(null)
    // —— 代数辅助前置校验提示（2 秒自动收起的克制提示） ——
    const [algebraNotice, setAlgebraNotice] = useState<string | null>(null)
    const algebraNoticeTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
    const showAlgebraNotice = useCallback((reason: string) => {
      setAlgebraNotice(reason)
      if (algebraNoticeTimerRef.current) clearTimeout(algebraNoticeTimerRef.current)
      algebraNoticeTimerRef.current = setTimeout(() => setAlgebraNotice(null), 2000)
    }, [])
    const showAlgebraNoticeRef = useRef(showAlgebraNotice)
    showAlgebraNoticeRef.current = showAlgebraNotice
    useEffect(
      () => () => {
        if (algebraNoticeTimerRef.current) clearTimeout(algebraNoticeTimerRef.current)
      },
      [],
    )

    const textareaMap = useRef(new Map<string, HTMLTextAreaElement>())
    const stopsRef = useRef<{ row: string; stops: TabStop[] }>({ row: '', stops: [] })
    const rowsRef = useRef(rows)
    rowsRef.current = rows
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
    const dragRef = useRef<DragState | null>(null)
    const pointerDragRef = useRef<{ source: DragState; startX: number; startY: number; active: boolean; target: PointerDropTarget; altKey: boolean } | null>(null)
    const dragCleanupRef = useRef<(() => void) | null>(null)
    const rowDragRef = useRef<{ sourceIdx: number } | null>(null)
    const selectDragRef = useRef<{ anchorId: string } | null>(null)
    const rootRef = useRef<HTMLDivElement>(null)
    const embeddedRef = useRef(embedded)
    embeddedRef.current = embedded
    // 把 DOM 焦点切到推导块根容器，确保本块捕获阶段键盘监听优先于外层大纲。
    const focusRoot = useCallback(() => {
      const el = rootRef.current
      if (!el) return
      const active = document.activeElement as HTMLElement | null
      // 仅保留本块内部编辑控件的焦点；若用户从别处输入框点进来，需要把焦点切回推导块根容器。
      if (active && el.contains(active) && active.closest('textarea, input, select, [contenteditable="true"]')) return
      el.focus({ preventScroll: true })
    }, [])
    const pastRef = useRef<OutlineRow[][]>([])
    const futureRef = useRef<OutlineRow[][]>([])
    const typingRef = useRef<{ key: string; at: number } | null>(null)

    useEffect(() => onConfigChange((cfg) => setConfig(cfg)), [])

    const applyRows = useCallback(
      (nextRows: OutlineRow[]) => {
        rowsRef.current = nextRows
        setRows(nextRows)
        onChange(serializeLogseqBlocks(nextRows))
      },
      [onChange],
    )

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

    const undo = useCallback(() => {
      const past = pastRef.current
      if (!past.length) return
      typingRef.current = null
      const prev = past.pop()!
      futureRef.current.push(rowsRef.current)
      if (futureRef.current.length > 100) futureRef.current.shift()
      setSelectedId('')
      setSelectedRowIds([])
      setChipSel({ rowId: '', indices: [] })
      setExtMenu(null)
      setGhostCopy(null)
      setFracFocus(null)
      setScriptFocus(null)
      applyRows(prev)
    }, [applyRows])

    const redo = useCallback(() => {
      const future = futureRef.current
      if (!future.length) return
      typingRef.current = null
      const next = future.pop()!
      pastRef.current.push(rowsRef.current)
      if (pastRef.current.length > 100) pastRef.current.shift()
      setSelectedId('')
      setSelectedRowIds([])
      setChipSel({ rowId: '', indices: [] })
      setExtMenu(null)
      setGhostCopy(null)
      setFracFocus(null)
      setScriptFocus(null)
      applyRows(next)
    }, [applyRows])

    const defaultCursorPos = (text: string) => {
      const m = /^\s*(∎\s*)?\$\$/.exec(text)
      if (!m) return text.length
      return m[0].length + parseDerivationRow(text).latex.length
    }

    const focusCursor = useCallback((rowId: string, start: number, end = start) => {
      setActiveId(rowId)
      queueMicrotask(() => {
        const el = textareaMap.current.get(rowId)
        if (!el) return
        autoSize(el)
        el.focus()
        const len = el.value.length
        el.setSelectionRange(Math.max(0, Math.min(len, start)), Math.max(0, Math.min(len, end)))
      })
    }, [])

    const focusRow = useCallback((rowId: string, selStart?: number, selEnd = selStart) => {
      setActiveId(rowId)
      setSelectedId('')
      setSelectedRowIds([])
      setChipSel({ rowId: '', indices: [] })
      setExtMenu(null)
      setChipEdit(null)
      setWrapperFocus(null)
      setFracFocus(null)
      setScriptFocus(null)
      setFactorPrompt(null)
      setCancelPrompt(null)
      setFracDrop(null)
      setScriptDrop(null)
      setGhostCopy(null)
      const row = rowsRef.current.find((r) => r.id === rowId)
      queueMicrotask(() => {
        const el = textareaMap.current.get(rowId)
        if (!el) return
        autoSize(el)
        el.focus()
        const len = el.value.length
        const def = row ? defaultCursorPos(row.text) : len
        const s = selStart === undefined ? def : Math.max(0, Math.min(len, selStart))
        const e = selEnd === undefined ? s : Math.max(0, Math.min(len, selEnd))
        el.setSelectionRange(s, e)
      })
    }, [])

    useImperativeHandle(
      ref,
      () => ({
        focusFirst() {
          const list = rowsRef.current
          if (!list.length) return
          focusRow(list[0].id)
        },
        focusEnd() {
          const list = rowsRef.current
          if (!list.length) return
          const last = list[list.length - 1]
          if (last.text.trim() !== '') {
            const added = newRow('', embeddedRef.current ? 1 : 0, '- ')
            commit([...list, added])
            focusRow(added.id, 0)
          } else {
            focusRow(last.id, last.text.length)
          }
        },
        insertSnippetText(text: string) {
          const list = rowsRef.current
          const activeIdx = list.findIndex((r) => r.id === activeId)
          if (activeIdx >= 0) {
            const row = list[activeIdx]
            const next = [...list]
            if (!row.text.trim()) {
              next[activeIdx] = { ...row, text }
              commit(next)
              focusRow(row.id, text.length)
            } else {
              const added = newRow(text, row.depth, row.marker || '- ')
              next.splice(activeIdx + 1, 0, added)
              commit(next)
              focusRow(added.id, text.length)
            }
          } else {
            const last = list[list.length - 1]
            if (last && !last.text.trim()) {
              const next = [...list]
              next[list.length - 1] = { ...last, text }
              commit(next)
              focusRow(last.id, text.length)
            } else {
              const added = newRow(text, 0, '- ')
              commit([...list, added])
              focusRow(added.id, text.length)
            }
          }
        },
      }),
      [activeId, commit, focusRow],
    )

    const updateRowText = useCallback(
      (rowId: string, text: string) => {
        const idx = rowsRef.current.findIndex((r) => r.id === rowId)
        if (idx < 0) return
        const next = [...rowsRef.current]
        next[idx] = { ...next[idx], text }
        commit(next)
      },
      [commit],
    )

    const updateRowData = useCallback(
      (rowId: string, data: DerivationRowData) => {
        updateRowText(rowId, formatDerivationRow(data))
      },
      [updateRowText],
    )

    const applyRowDataTyping = useCallback(
      (key: string, rowId: string, data: DerivationRowData) => {
        const idx = rowsRef.current.findIndex((r) => r.id === rowId)
        if (idx < 0) return
        const next = [...rowsRef.current]
        next[idx] = { ...next[idx], text: formatDerivationRow(data) }
        commitTyping(key, next)
      },
      [commitTyping],
    )

    const insertRowAfter = useCallback(
      (index: number, text: string, depth: number, focus: boolean) => {
        const list = rowsRef.current
        const added = newRow(text, embeddedRef.current ? Math.max(1, depth) : depth, '- ')
        const next = [...list]
        next.splice(index + 1, 0, added)
        commit(next)
        if (focus) focusRow(added.id)
        return added
      },
      [commit, focusRow],
    )

    const replaceRowText = (
      rowIndex: number,
      from: number,
      to: number,
      replacement: string,
      nextStart = from + replacement.length,
      nextEnd = nextStart,
    ) => {
      const row = rowsRef.current[rowIndex]
      const isFormula = rowKind(row) === 'formula'
      const full = isFormula ? parseDerivationRow(row.text).latex : row.text
      const data = isFormula ? parseDerivationRow(row.text) : null
      const nextFull = full.slice(0, from) + replacement + full.slice(to)
      const next = [...rowsRef.current]
      next[rowIndex] = {
        ...row,
        text: isFormula ? formatDerivationRow({ latex: nextFull, note: data!.note, done: data!.done }) : nextFull,
      }
      commit(next)
      focusCursor(row.id, nextStart, nextEnd)
    }

    const selectChip = (rowId: string, tokenIndex: number, shift: boolean, kind: 'term' | 'op') => {
      setSelectedId('')
      setSelectedRowIds([])
      setActiveId('')
      setExtMenu(null)
      setChipEdit(null)
      setWrapperFocus(null)
      setFracFocus(null)
      setScriptFocus(null)
      setFactorPrompt(null)
      setCancelPrompt(null)
      setFracDrop(null)
      setScriptDrop(null)
      setGhostCopy(null)
      focusRoot()
      const row = rowsRef.current.find((r) => r.id === rowId)
      if (!row) return
      const tokens = tokenizeLatexTerms(parseDerivationRow(row.text).latex).tokens
      if (kind === 'op') {
        chipAnchorRef.current = -1
        chipFocusRef.current = -1
        setChipSel({ rowId, indices: [tokenIndex] })
        return
      }
      const prev = chipSelRef.current
      if (!shift || prev.rowId !== rowId || !prev.indices.length) {
        chipAnchorRef.current = tokenIndex
        chipFocusRef.current = tokenIndex
        setChipSel({ rowId, indices: [tokenIndex] })
        return
      }
      // 扩展：收集区间内所有 term（跳过 op），起止恒为 term。
      const anchor = chipAnchorRef.current >= 0 ? chipAnchorRef.current : tokenIndex
      const min = Math.min(anchor, tokenIndex)
      const max = Math.max(anchor, tokenIndex)
      const selected: number[] = []
      for (let i = min; i <= max; i++) if (tokens[i]?.kind === 'term') selected.push(i)
      chipFocusRef.current = tokenIndex
      setChipSel({ rowId, indices: selected.length ? selected : [tokenIndex] })
    }

    // 选中分式/角标子项时，清掉外层芯片/行选中态，保证子项选区独立（外层分式不被误选）。
    const setFracSubFocus = (value: FracFocusState | null) => {
      if (value) {
        setChipSel({ rowId: '', indices: [] })
        setSelectedId('')
        setSelectedRowIds([])
      }
      setFracFocus(value)
    }

    const setScriptSubFocus = (value: ScriptFocusState | null) => {
      if (value) {
        setChipSel({ rowId: '', indices: [] })
        setSelectedId('')
        setSelectedRowIds([])
      }
      setScriptFocus(value)
    }

    const mergeSelection = (rowId: string, indices: number[]) => {
      const row = rowsRef.current.find((r) => r.id === rowId)
      if (!row) return
      const data = parseDerivationRow(row.text)
      const parsed = tokenizeLatexTerms(data.latex)
      if (!parsed.canTokenize) return
      const from = Math.min(...indices)
      const to = Math.max(...indices)
      const merged = mergeTokenRange(parsed.tokens, from, to)
      updateRowData(rowId, { latex: replaceTokenRange(data.latex, from, to, merged), note: data.note, done: data.done })
      setChipSel({ rowId: '', indices: [] })
      setExtMenu(null)
    }

    const wrapSelection = (rowId: string, indices: number[]) => {
      const row = rowsRef.current.find((r) => r.id === rowId)
      if (!row) return
      const data = parseDerivationRow(row.text)
      const parsed = tokenizeLatexTerms(data.latex)
      if (!parsed.canTokenize) return
      const from = Math.min(...indices)
      const to = Math.max(...indices)
      const wrapped = wrapRangeInParens(data.latex, from, to)
      if (wrapped === data.latex) return
      updateRowData(rowId, { latex: wrapped, note: data.note, done: data.done })
      setChipSel({ rowId: '', indices: [] })
      setExtMenu(null)
    }

    const selectionPayload = (rowId: string, indices: number[]) => {
      const row = rowsRef.current.find((r) => r.id === rowId)
      if (!row || !indices.length) return null
      const data = parseDerivationRow(row.text)
      const parsed = tokenizeLatexTerms(data.latex)
      if (!parsed.canTokenize) return null
      const from = Math.min(...indices)
      const to = Math.max(...indices)
      const tokens = parsed.tokens.slice(from, to + 1)
      if (!tokens.some((t) => t.kind === 'term')) return null
      return {
        row,
        data,
        parsed,
        from,
        to,
        expr: tokens.length === 1 && tokens[0].kind === 'term' ? tokens[0].raw : mergeTokenRange(parsed.tokens, from, to),
      }
    }

    const openExtMenuForSelection = (rowId: string, indices: number[]) => {
      const payload = selectionPayload(rowId, indices)
      if (!payload) return
      const { from, to, expr, parsed } = payload
      const singleTerm = from === to && parsed.tokens[from]?.kind === 'term'
      setExtMenu({
        rowId,
        from,
        to,
        indices,
        raw: expr,
        multi: indices.length > 1,
        splittable: singleTerm && !!splitTermToken(expr),
      })
    }

    const openFactorPromptForSelection = (rowId: string, indices: number[]) => {
      const payload = selectionPayload(rowId, indices)
      if (!payload) return
      setFactorPrompt({ rowId, from: payload.from, to: payload.to, expr: payload.expr, draft: '' })
      setExtMenu(null)
    }

    const openCancelPromptForSelection = (rowId: string, indices: number[]) => {
      const payload = selectionPayload(rowId, indices)
      if (!payload) return
      const suggestion = suggestCancelFactors(payload.expr)
      setCancelPrompt({
        rowId,
        from: payload.from,
        to: payload.to,
        expr: payload.expr,
        draft: suggestion?.defaultFactor ?? '',
        options: suggestion?.options ?? [],
      })
      setExtMenu(null)
    }

    const applyAlgebraSelection = (rowId: string, indices: number[], kind: 'expand' | 'simplify') => {
      if (kind === 'simplify') {
        openCancelPromptForSelection(rowId, indices)
        return
      }
      const payload = selectionPayload(rowId, indices)
      if (!payload) return
      // 展开：针对整行做选区感知的分配律 / 全展开（替代局部 replaceTokenRange）。
      const result = expandSelectedInLatex(payload.data.latex, payload.from, payload.to)
      if (!result) return
      updateRowData(rowId, { latex: result, note: payload.data.note, done: payload.data.done })
      setExtMenu(null)
      setChipSel({ rowId: '', indices: [] })
      setFracFocus(null)
    }

    const commitFactorPrompt = () => {
      if (!factorPrompt) return
      const row = rowsRef.current.find((r) => r.id === factorPrompt.rowId)
      if (!row) return
      const factor = factorPrompt.draft.trim()
      if (!factor) return
      const result = factorOutLatex(factorPrompt.expr, factor)
      if (!result) return
      if (factorPrompt.sub) {
        const newBody = replaceTokenRange(factorPrompt.sub.body, factorPrompt.from, factorPrompt.to, result)
        writeTermLatex(factorPrompt.rowId, factorPrompt.sub.tokenIndex, factorPrompt.sub.rebuild(newBody), '', false)
      } else {
        const data = parseDerivationRow(row.text)
        updateRowData(factorPrompt.rowId, {
          latex: replaceTokenRange(data.latex, factorPrompt.from, factorPrompt.to, result),
          note: data.note,
          done: data.done,
        })
      }
      setFactorPrompt(null)
      setChipSel({ rowId: '', indices: [] })
      setFracFocus(null)
      setScriptFocus(null)
    }

    const commitCancelPrompt = (factor?: string) => {
      if (!cancelPrompt) return
      const row = rowsRef.current.find((r) => r.id === cancelPrompt.rowId)
      if (!row) return
      const factorStr = (factor ?? cancelPrompt.draft).trim()
      const result = factorStr
        ? cancelFactorInFractionLatex(cancelPrompt.expr, factorStr)
        : simplifyOrCancelLatex(cancelPrompt.expr)
      if (!result) return
      if (cancelPrompt.sub) {
        const newBody = replaceTokenRange(cancelPrompt.sub.body, cancelPrompt.from, cancelPrompt.to, result)
        writeTermLatex(cancelPrompt.rowId, cancelPrompt.sub.tokenIndex, cancelPrompt.sub.rebuild(newBody), '', false)
      } else {
        const data = parseDerivationRow(row.text)
        updateRowData(cancelPrompt.rowId, {
          latex: replaceTokenRange(data.latex, cancelPrompt.from, cancelPrompt.to, result),
          note: data.note,
          done: data.done,
        })
      }
      setCancelPrompt(null)
      setChipSel({ rowId: '', indices: [] })
      setFracFocus(null)
      setScriptFocus(null)
    }

    const dropIntoFracPart = (rowId: string, tokenIndex: number, part: 'num' | 'den', slot: number) => {
      const drag = dragRef.current
      if (!drag) return
      const row = rowsRef.current.find((r) => r.id === rowId)
      if (!row) return
      const data = parseDerivationRow(row.text)
      const parsed = tokenizeLatexTerms(data.latex)
      const fracTok = parsed.tokens[tokenIndex]
      if (!fracTok || fracTok.kind !== 'term') return

      if (drag.isMultiCopy) {
        // 多选打包项：直接复制进目标分子/分母。
        const newFrac = insertTermIntoFracPart(fracTok.raw, part, drag.raw.trim(), slot)
        updateRowData(rowId, {
          latex: replaceTokenRange(data.latex, tokenIndex, tokenIndex, newFrac),
          note: data.note,
          done: data.done,
        })
        setChipSel({ rowId: '', indices: [] })
      } else if (drag.sourceRowId === rowId) {
        // 同行：外部项 / 分式子项移入（moveTermIntoFracPart 内部处理源项清理）。
        const nextLatex = moveTermIntoFracPart(
          data.latex,
          drag.sourceTokenIndex,
          tokenIndex,
          part,
          slot,
          drag.fracPart && typeof drag.fracSubTokenIndex === 'number'
            ? { part: drag.fracPart, subTokenIndex: drag.fracSubTokenIndex }
            : undefined,
        )
        updateRowData(rowId, { latex: nextLatex, note: data.note, done: data.done })
      } else {
        // 跨行统一按复制处理：源项保持不变，分母子项也不额外取倒数。
        const newFrac = insertTermIntoFracPart(fracTok.raw, part, drag.raw.trim(), slot)
        updateRowData(rowId, {
          latex: replaceTokenRange(data.latex, tokenIndex, tokenIndex, newFrac),
          note: data.note,
          done: data.done,
        })
      }

      setFracDrop(null)
      setDropCaret(null)
      setDragging(false)
      dragRef.current = null
      setFracFocus(null)
    }

    const dropIntoScriptPart = (rowId: string, tokenIndex: number, part: 'sup' | 'sub', slot: number) => {
      const drag = dragRef.current
      if (!drag) return
      const row = rowsRef.current.find((r) => r.id === rowId)
      if (!row) return
      const data = parseDerivationRow(row.text)
      const parsed = tokenizeLatexTerms(data.latex)
      const scriptTok = parsed.tokens[tokenIndex]
      if (!scriptTok || scriptTok.kind !== 'term') return

      if (drag.isMultiCopy) {
        const newScript = insertTermIntoScriptPart(scriptTok.raw, part, drag.raw.trim(), slot)
        updateRowData(rowId, {
          latex: replaceTokenRange(data.latex, tokenIndex, tokenIndex, newScript),
          note: data.note,
          done: data.done,
        })
        setChipSel({ rowId: '', indices: [] })
      } else if (drag.sourceRowId === rowId) {
        const nextLatex = moveTermIntoScriptPart(
          data.latex,
          drag.sourceTokenIndex,
          tokenIndex,
          part,
          slot,
          drag.scriptPart && typeof drag.scriptSubTokenIndex === 'number'
            ? { part: drag.scriptPart, subTokenIndex: drag.scriptSubTokenIndex }
            : undefined,
        )
        updateRowData(rowId, { latex: nextLatex, note: data.note, done: data.done })
      } else {
        const newScript = insertTermIntoScriptPart(scriptTok.raw, part, drag.raw.trim(), slot)
        updateRowData(rowId, {
          latex: replaceTokenRange(data.latex, tokenIndex, tokenIndex, newScript),
          note: data.note,
          done: data.done,
        })
      }

      setScriptDrop(null)
      setDropCaret(null)
      setDragging(false)
      dragRef.current = null
      setScriptFocus(null)
    }

    const splitSelection = (rowId: string, index: number) => {
      const row = rowsRef.current.find((r) => r.id === rowId)
      if (!row) return
      const data = parseDerivationRow(row.text)
      const parsed = tokenizeLatexTerms(data.latex)
      if (!parsed.canTokenize) return
      const raw = parsed.tokens[index]?.raw
      if (!raw) return
      // 包裹型优先拆开外壳与内部式
      const unwrapped = unwrapWrapperTerm(raw)
      if (unwrapped) {
        updateRowData(rowId, {
          latex: replaceTokenRange(data.latex, index, index, unwrapped),
          note: data.note,
          done: data.done,
        })
        setChipSel({ rowId: '', indices: [] })
        setExtMenu(null)
        return
      }
      const pieces = splitTermToken(raw)
      if (!pieces || !pieces.length) return
      updateRowData(rowId, {
        latex: replaceTokenRange(data.latex, index, index, pieces.join(' ')),
        note: data.note,
        done: data.done,
      })
      setChipSel({ rowId: '', indices: [] })
      setExtMenu(null)
    }

    const replaceOperator = (rowId: string, opIndex: number, op: string) => {
      const row = rowsRef.current.find((r) => r.id === rowId)
      if (!row) return
      const data = parseDerivationRow(row.text)
      updateRowData(rowId, {
        latex: replaceOperatorAt(data.latex, opIndex, op),
        note: data.note,
        done: data.done,
      })
      setChipSel({ rowId: '', indices: [] })
    }

    const applyMathOp = (rowId: string, fromIdx: number, toIdx: number, kind: MathOpKind) => {
      const row = rowsRef.current.find((r) => r.id === rowId)
      if (!row) return
      const data = parseDerivationRow(row.text)
      updateRowData(rowId, {
        latex: applyMathOperatorToTerm(data.latex, fromIdx, toIdx, kind),
        note: data.note,
        done: data.done,
      })
      setChipSel({ rowId: '', indices: [] })
    }

    const applyBinaryOp = (rowId: string, termEndIdx: number, op: string) => {
      const row = rowsRef.current.find((r) => r.id === rowId)
      if (!row) return
      const data = parseDerivationRow(row.text)
      updateRowData(rowId, {
        latex: applyBinaryOpAfterTerm(data.latex, termEndIdx, op),
        note: data.note,
        done: data.done,
      })
      setChipSel({ rowId: '', indices: [] })
    }

    const writeWrapperLatex = (rowId: string, tokenIndex: number, newWrapperLatex: string, typingKey: string, useTyping: boolean) => {
      const row = rowsRef.current.find((r) => r.id === rowId)
      if (!row) return
      const data = parseDerivationRow(row.text)
      const full = replaceTokenRange(data.latex, tokenIndex, tokenIndex, newWrapperLatex)
      const patch = { latex: full, note: data.note, done: data.done }
      if (useTyping) applyRowDataTyping(typingKey, rowId, patch)
      else updateRowData(rowId, patch)
    }

    /** 把行内某个 term token 原地替换为新 LaTeX（分式/角标就地编辑写回通用）。 */
    const writeTermLatex = (rowId: string, tokenIndex: number, newTermLatex: string, typingKey: string, useTyping: boolean) => {
      const row = rowsRef.current.find((r) => r.id === rowId)
      if (!row) return
      const data = parseDerivationRow(row.text)
      const full = replaceTokenRange(data.latex, tokenIndex, tokenIndex, newTermLatex)
      const patch = { latex: full, note: data.note, done: data.done }
      if (useTyping) applyRowDataTyping(typingKey, rowId, patch)
      else updateRowData(rowId, patch)
    }

    /** 用新的分子/分母正文重建分式（分子删空补 1、分母删空消去分式外壳）。 */
    const setFracPartRaw = (fracRaw: string, part: 'num' | 'den', body: string): string => {
      const pair = splitFrac(fracRaw)
      if (!pair) return fracRaw
      const b = (body ?? '').trim()
      if (part === 'num') return `\\frac{${b || '1'}}{${pair[1]}}`
      return b ? `\\frac{${pair[0]}}{${b}}` : pair[0].trim() || '1'
    }

    const getTermRawAt = (rowId: string, tokenIndex: number): string => {
      const row = rowsRef.current.find((r) => r.id === rowId)
      if (!row) return ''
      return tokenizeLatexTerms(parseDerivationRow(row.text).latex).tokens[tokenIndex]?.raw ?? ''
    }

    const getWrapperAt = (rowId: string, tokenIndex: number): WrapperStructure | null => {
      const row = rowsRef.current.find((r) => r.id === rowId)
      if (!row) return null
      const parsed = tokenizeLatexTerms(parseDerivationRow(row.text).latex)
      const raw = parsed.tokens[tokenIndex]?.raw
      return raw ? parseWrapperTerm(raw) : null
    }

    /** 双击分数线：打开整个分式的「分子 / 分母」就地槽位编辑。 */
    const openFracEdit = (rowId: string, tokenIndex: number) => {
      const row = rowsRef.current.find((r) => r.id === rowId)
      const raw = getTermRawAt(rowId, tokenIndex)
      if (!row || !splitFrac(raw)) return
      const slots = parseComplexSlots(raw)
      if (slots.kind !== 'frac') return
      const slotValues: Record<string, string> = {}
      for (const s of slots.slots) slotValues[s.key] = s.value
      setExtMenu(null)
      setChipEdit({
        mode: 'slot',
        scope: 'frac',
        rowId,
        tokenIndex,
        snapshot: parseDerivationRow(row.text).latex,
        inlineValue: raw,
        parsed: slots,
        slotValues,
      })
    }

    /** 双击角标主体：打开整个角标项的「主体 / 下标 / 上标」就地槽位编辑。 */
    const openScriptEdit = (rowId: string, tokenIndex: number) => {
      const row = rowsRef.current.find((r) => r.id === rowId)
      const raw = getTermRawAt(rowId, tokenIndex)
      if (!row || !parseScriptTerm(raw)) return
      const slots = parseComplexSlots(raw)
      if (slots.kind !== 'subsup') return
      const slotValues: Record<string, string> = {}
      for (const s of slots.slots) slotValues[s.key] = s.value
      setExtMenu(null)
      setChipEdit({
        mode: 'slot',
        scope: 'script',
        rowId,
        tokenIndex,
        snapshot: parseDerivationRow(row.text).latex,
        inlineValue: raw,
        parsed: slots,
        slotValues,
      })
    }

    /** 双击分子/分母子项：就地编辑该子项并实时写回分式内部。 */
    const openFracSubEdit = (rowId: string, tokenIndex: number, part: 'num' | 'den', from: number, to: number) => {
      const raw = getTermRawAt(rowId, tokenIndex)
      const pair = splitFrac(raw)
      if (!pair) return
      const body = part === 'num' ? pair[0] : pair[1]
      const bodyTokens = tokenizeLatexTerms(body).tokens
      const selected = bodyTokens.slice(from, to + 1)
      const singleTerm = selected.length === 1 && selected[0].kind === 'term'
      const inlineValue = singleTerm ? selected[0].raw : mergeTokenRange(bodyTokens, from, to)
      setExtMenu(null)
      setChipEdit({
        mode: 'inline',
        scope: 'frac',
        rowId,
        tokenIndex,
        part,
        from,
        to,
        snapshot: body,
        inlineValue,
        fracRaw: raw,
      })
    }

    /** 双击角标上标/下标子项：就地编辑该子项并实时写回角标内部。 */
    const openScriptSubEdit = (rowId: string, tokenIndex: number, part: 'sup' | 'sub', from: number, to: number) => {
      const raw = getTermRawAt(rowId, tokenIndex)
      const script = parseScriptTerm(raw)
      if (!script) return
      const body = part === 'sup' ? script.sup : script.sub
      if (!body) return
      const bodyTokens = tokenizeLatexTerms(body).tokens
      const selected = bodyTokens.slice(from, to + 1)
      const singleTerm = selected.length === 1 && selected[0].kind === 'term'
      const inlineValue = singleTerm ? selected[0].raw : mergeTokenRange(bodyTokens, from, to)
      setExtMenu(null)
      setChipEdit({
        mode: 'inline',
        scope: 'script',
        rowId,
        tokenIndex,
        part,
        from,
        to,
        snapshot: body,
        inlineValue,
        scriptRaw: raw,
      })
    }

    /** 选中普通芯片按 `^` / `_`：快速为其加上标/下标并进入角标槽位编辑。 */
    const addScriptToSelection = (part: 'sup' | 'sub') => {
      const chip = chipSelRef.current
      if (chip.indices.length !== 1) return
      const row = rowsRef.current.find((r) => r.id === chip.rowId)
      if (!row) return
      const data = parseDerivationRow(row.text)
      const parsed = tokenizeLatexTerms(data.latex)
      const raw = parsed.tokens[chip.indices[0]]?.raw
      if (!raw || parsed.tokens[chip.indices[0]].kind !== 'term') return
      if (parseWrapperTerm(raw) || splitFrac(raw) || parseScriptTerm(raw)) return
      const slots: ComplexSlots = {
        kind: 'subsup',
        slots: [
          { key: 'base', label: '主体', value: raw },
          { key: part, label: part === 'sup' ? '上标' : '下标', value: '' },
        ],
      }
      setChipEdit({
        mode: 'slot',
        scope: 'script',
        rowId: chip.rowId,
        tokenIndex: chip.indices[0],
        snapshot: data.latex,
        inlineValue: raw,
        parsed: slots,
        slotValues: { base: raw, [part]: '' },
      })
      setExtMenu(null)
    }

    const openChipEdit = (rowId: string, from: number, to: number) => {
      const row = rowsRef.current.find((r) => r.id === rowId)
      if (!row) return
      const data = parseDerivationRow(row.text)
      const parsed = tokenizeLatexTerms(data.latex)
      if (!parsed.canTokenize) return
      const tokens = parsed.tokens
      const selected = tokens.slice(from, to + 1)
      const singleTerm = selected.length === 1 && selected[0].kind === 'term'
      const raw = singleTerm ? selected[0].raw : mergeTokenRange(tokens, from, to)
      const slots = parseComplexSlots(raw)
      setExtMenu(null)
      if (slots.kind !== 'plain') {
        const slotValues: Record<string, string> = {}
        for (const s of slots.slots) slotValues[s.key] = s.value
        setChipEdit({ mode: 'slot', scope: 'row', rowId, from, to, snapshot: data.latex, inlineValue: raw, parsed: slots, slotValues })
      } else {
        setChipEdit({ mode: 'inline', scope: 'row', rowId, from, to, snapshot: data.latex, inlineValue: raw })
      }
    }

    const openShellEdit = (rowId: string, tokenIndex: number, wrapper: WrapperStructure) => {
      const row = rowsRef.current.find((r) => r.id === rowId)
      if (!row) return
      const slotValues: Record<string, string> = {}
      for (const s of wrapper.shellSlots) slotValues[s.key] = s.value
      setExtMenu(null)
      setChipEdit({
        mode: 'wrapper-shell',
        rowId,
        wrapperTokenIndex: tokenIndex,
        snapshot: parseDerivationRow(row.text).latex,
        wrapper,
        slotValues,
      })
    }

    const openInnerEdit = (
      rowId: string,
      wrapperTokenIndex: number,
      wrapper: WrapperStructure,
      from: number,
      to: number,
    ) => {
      const bodyTokens = tokenizeLatexTerms(wrapper.bodyLatex).tokens
      const selected = bodyTokens.slice(from, to + 1)
      const singleTerm = selected.length === 1 && selected[0].kind === 'term'
      const raw = singleTerm ? selected[0].raw : mergeTokenRange(bodyTokens, from, to)
      const slots = parseComplexSlots(raw)
      setExtMenu(null)
      if (slots.kind !== 'plain') {
        const slotValues: Record<string, string> = {}
        for (const s of slots.slots) slotValues[s.key] = s.value
        setChipEdit({ mode: 'slot', scope: 'wrapper', rowId, wrapperTokenIndex, from, to, snapshot: wrapper.bodyLatex, inlineValue: raw, parsed: slots, slotValues, wrapper })
      } else {
        setChipEdit({ mode: 'inline', scope: 'wrapper', rowId, wrapperTokenIndex, from, to, snapshot: wrapper.bodyLatex, inlineValue: raw, wrapper })
      }
    }

    const commitChipEdit = () => {
      if (!chipEdit) return
      const rowId = chipEdit.rowId
      const selIdx =
        chipEdit.mode === 'wrapper-shell'
          ? chipEdit.wrapperTokenIndex
          : chipEdit.scope === 'frac' || chipEdit.scope === 'script'
            ? chipEdit.tokenIndex
            : chipEdit.from
      setChipEdit(null)
      setExtMenu(null)
      setWrapperFocus(null)
      setFracFocus(null)
      setScriptFocus(null)
      setChipSel({ rowId, indices: [selIdx] })
    }

    const cancelChipEdit = () => {
      if (!chipEdit) return
      const rowId = chipEdit.rowId
      const selIdx =
        chipEdit.mode === 'wrapper-shell'
          ? chipEdit.wrapperTokenIndex
          : chipEdit.scope === 'frac' || chipEdit.scope === 'script'
            ? chipEdit.tokenIndex
            : chipEdit.from
      if (chipEdit.mode === 'inline' && chipEdit.scope === 'wrapper') {
        writeWrapperLatex(rowId, chipEdit.wrapperTokenIndex, rebuildWrapperTerm(chipEdit.wrapper, chipEdit.snapshot), '', false)
      } else if (chipEdit.mode === 'inline' && chipEdit.scope === 'frac') {
        writeTermLatex(rowId, chipEdit.tokenIndex, chipEdit.fracRaw, '', false)
      } else if (chipEdit.mode === 'inline' && chipEdit.scope === 'script') {
        writeTermLatex(rowId, chipEdit.tokenIndex, chipEdit.scriptRaw, '', false)
      } else if (chipEdit.mode === 'slot' && (chipEdit.scope === 'frac' || chipEdit.scope === 'script')) {
        const row = rowsRef.current.find((r) => r.id === rowId)
        if (row) {
          const data = parseDerivationRow(row.text)
          updateRowData(rowId, { latex: chipEdit.snapshot, note: data.note, done: data.done })
        }
      } else {
        const row = rowsRef.current.find((r) => r.id === rowId)
        if (row) {
          const data = parseDerivationRow(row.text)
          updateRowData(rowId, { latex: chipEdit.snapshot, note: data.note, done: data.done })
        }
      }
      setChipEdit(null)
      setChipSel({ rowId, indices: [selIdx] })
    }

    const applyInlineChipValue = (value: string) => {
      if (!chipEdit || chipEdit.mode !== 'inline') return
      if (chipEdit.scope === 'row') {
        const row = rowsRef.current.find((r) => r.id === chipEdit.rowId)
        const data = row ? parseDerivationRow(row.text) : { note: undefined, done: false }
        const newLatex = replaceTokenRange(chipEdit.snapshot, chipEdit.from, chipEdit.to, value)
        applyRowDataTyping('chip-inline:' + chipEdit.rowId, chipEdit.rowId, { latex: newLatex, note: data.note, done: data.done })
      } else if (chipEdit.scope === 'wrapper') {
        const newBody = replaceTokenRange(chipEdit.snapshot, chipEdit.from, chipEdit.to, value)
        writeWrapperLatex(chipEdit.rowId, chipEdit.wrapperTokenIndex, rebuildWrapperTerm(chipEdit.wrapper, newBody), 'chip-inline:' + chipEdit.rowId, true)
      } else if (chipEdit.scope === 'frac') {
        const newPart = replaceTokenRange(chipEdit.snapshot, chipEdit.from, chipEdit.to, value)
        writeTermLatex(chipEdit.rowId, chipEdit.tokenIndex, setFracPartRaw(chipEdit.fracRaw, chipEdit.part, newPart), 'chip-inline:' + chipEdit.rowId, true)
      } else if (chipEdit.scope === 'script') {
        const newPart = replaceTokenRange(chipEdit.snapshot, chipEdit.from, chipEdit.to, value)
        const script = parseScriptTerm(chipEdit.scriptRaw)
        if (script) {
          const next: { base: string; sub?: string; sup?: string } = { ...script }
          const np = (newPart ?? '').trim()
          if (np) next[chipEdit.part] = np
          else delete next[chipEdit.part]
          writeTermLatex(chipEdit.rowId, chipEdit.tokenIndex, rebuildScriptTerm(next), 'chip-inline:' + chipEdit.rowId, true)
        }
      }
      setChipEdit({ ...chipEdit, inlineValue: value })
    }

    const applySlotValues = (values: Record<string, string>) => {
      if (!chipEdit || chipEdit.mode !== 'slot') return
      const rebuilt = rebuildComplexSlots(chipEdit.parsed, values)
      if (chipEdit.scope === 'row') {
        const row = rowsRef.current.find((r) => r.id === chipEdit.rowId)
        const data = row ? parseDerivationRow(row.text) : { note: undefined, done: false }
        const newLatex = replaceTokenRange(chipEdit.snapshot, chipEdit.from, chipEdit.to, rebuilt)
        applyRowDataTyping('chip-slot:' + chipEdit.rowId, chipEdit.rowId, { latex: newLatex, note: data.note, done: data.done })
      } else if (chipEdit.scope === 'wrapper') {
        const newBody = replaceTokenRange(chipEdit.snapshot, chipEdit.from, chipEdit.to, rebuilt)
        writeWrapperLatex(chipEdit.rowId, chipEdit.wrapperTokenIndex, rebuildWrapperTerm(chipEdit.wrapper, newBody), 'chip-slot:' + chipEdit.rowId, true)
      } else if (chipEdit.scope === 'frac' || chipEdit.scope === 'script') {
        writeTermLatex(chipEdit.rowId, chipEdit.tokenIndex, rebuilt, 'chip-slot:' + chipEdit.rowId, true)
      }
      setChipEdit({ ...chipEdit, slotValues: values })
    }

    const applyWrapperShellValues = (values: Record<string, string>) => {
      if (!chipEdit || chipEdit.mode !== 'wrapper-shell') return
      writeWrapperLatex(chipEdit.rowId, chipEdit.wrapperTokenIndex, rebuildWrapperTerm(chipEdit.wrapper, chipEdit.wrapper.bodyLatex, values), 'wrapper-shell:' + chipEdit.rowId, true)
      setChipEdit({ ...chipEdit, slotValues: values })
    }

    const applyToWrapperBody = (rowId: string, tokenIndex: number, fn: (body: string) => string) => {
      const wrapper = getWrapperAt(rowId, tokenIndex)
      if (!wrapper) return
      writeWrapperLatex(rowId, tokenIndex, rebuildWrapperTerm(wrapper, fn(wrapper.bodyLatex)), '', false)
    }

    const applyTemplate = (rowId: string, fromIdx: number, toIdx: number, template: string) => {
      const row = rowsRef.current.find((r) => r.id === rowId)
      if (!row) return
      const data = parseDerivationRow(row.text)
      updateRowData(rowId, {
        latex: applyOperatorTemplate(data.latex, fromIdx, toIdx, template),
        note: data.note,
        done: data.done,
      })
      setChipSel({ rowId: '', indices: [] })
      setExtMenu(null)
    }

    const deleteSelection = (rowId: string, indices: number[]) => {
      const row = rowsRef.current.find((r) => r.id === rowId)
      if (!row) return
      const data = parseDerivationRow(row.text)
      const from = Math.min(...indices)
      const to = Math.max(...indices)
      const nextLatex = deleteTokenRange(data.latex, from, to)
      if (!nextLatex.trim() && !data.note && !data.done) {
        updateRowText(rowId, '')
      } else {
        updateRowData(rowId, { latex: nextLatex, note: data.note, done: data.done })
      }
      setChipSel({ rowId: '', indices: [] })
      setExtMenu(null)
    }

    const visibleRowIdsOf = () => {
      const list = rowsRef.current
      const vis: string[] = []
      let hiddenAfter = Infinity
      for (let i = 0; i < list.length; i++) {
        if (list[i].depth > hiddenAfter) continue
        hiddenAfter = Infinity
        if (trunkOnlyRef.current && list[i].depth > 0) {
          hiddenAfter = 0
          continue
        }
        vis.push(list[i].id)
        if (subtreeEnd(list, i) > i + 1 && foldedRef.current.has(list[i].id)) hiddenAfter = list[i].depth
      }
      return vis
    }

    const extendSelection = (anchorId: string, currentId: string) => {
      const vis = visibleRowIdsOf()
      const a = vis.indexOf(anchorId)
      const c = vis.indexOf(currentId)
      if (a < 0 || c < 0) return
      const min = Math.min(a, c)
      const max = Math.max(a, c)
      setSelectedRowIds(vis.slice(min, max + 1))
    }

    const selectRow = (rowId: string, shift: boolean) => {
      setChipSel({ rowId: '', indices: [] })
      setActiveId('')
      setExtMenu(null)
      setFracFocus(null)
      setScriptFocus(null)
      setFactorPrompt(null)
      setCancelPrompt(null)
      setFracDrop(null)
      setScriptDrop(null)
      setGhostCopy(null)
      if (shift && selectedId) {
        extendSelection(selectedId, rowId)
      } else {
        setSelectedId(rowId)
        setSelectedRowIds([rowId])
      }
      focusRoot()
    }

    const deleteSelectedRows = () => {
      const list = rowsRef.current
      const ids = new Set(selectedRowIdsRef.current)
      if (!ids.size) return
      const remaining = list.filter((r) => !ids.has(r.id))
      commit(remaining.length ? remaining : [newRow('', 0, '- ')])
      setSelectedId('')
      setSelectedRowIds([])
    }

    // 内嵌态深度钳制：根行锁定 depth 0，其余行最小 depth 1，杜绝任何子行逃逸为顶层兄弟行。
    const clampEmbeddedDepths = (list: OutlineRow[]): OutlineRow[] => {
      if (!embeddedRef.current) return list
      return list.map((row, i) => {
        if (i === 0) return row.depth === 0 ? row : { ...row, depth: 0 }
        return row.depth >= 1 ? row : { ...row, depth: 1 }
      })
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
      commit(clampEmbeddedDepths(working))
    }

    const copySelectedRows = () => {
      const list = rowsRef.current
      const ids = new Set(selectedRowIdsRef.current)
      if (!ids.size) return
      void writeClipboardText(serializeLogseqBlocks(list.filter((r) => ids.has(r.id)))).catch(() => {})
    }

    const marqueeSelect = (rowId: string, startX: number, clientX: number) => {
      const row = rowsRef.current.find((r) => r.id === rowId)
      if (!row) return
      const tokens = tokenizeLatexTerms(parseDerivationRow(row.text).latex).tokens
      const rowEl = rootRef.current?.querySelector(`.dv-row[data-row-id="${rowId}"]`)
      const chips = Array.from(rowEl?.querySelectorAll<HTMLElement>('.dv-chip[data-chip-kind="term"]') ?? [])
      const min = Math.min(startX, clientX)
      const max = Math.max(startX, clientX)
      const selected: number[] = []
      let first = -1
      let last = -1
      for (const chip of chips) {
        const rect = chip.getBoundingClientRect()
        if (rect.right >= min && rect.left <= max) {
          const idx = Number(chip.getAttribute('data-idx'))
          if (tokens[idx]?.kind === 'term') {
            selected.push(idx)
            if (first < 0 || idx < first) first = idx
            if (idx > last) last = idx
          }
        }
      }
      if (first >= 0) {
        chipAnchorRef.current = first
        chipFocusRef.current = last
        setChipSel({ rowId, indices: selected })
        setSelectedId('')
        setSelectedRowIds([])
      }
    }

    const startMarquee = (rowId: string, startX: number) => {
      marqueeRef.current = { rowId, startX, moved: false }
      document.body.style.userSelect = 'none'
      const onMove = (mv: PointerEvent) => {
        const m = marqueeRef.current
        if (!m) return
        if (Math.abs(mv.clientX - m.startX) > 4) m.moved = true
        if (m.moved) marqueeSelect(m.rowId, m.startX, mv.clientX)
      }
      const onUp = () => {
        if (marqueeRef.current?.moved) {
          suppressChipClickRef.current = true
          setTimeout(() => {
            suppressChipClickRef.current = false
          }, 0)
        }
        marqueeRef.current = null
        document.body.style.userSelect = ''
        window.removeEventListener('pointermove', onMove)
        window.removeEventListener('pointerup', onUp)
      }
      window.addEventListener('pointermove', onMove)
      window.addEventListener('pointerup', onUp)
    }

    const copyText = (raw: string) => {
      void writeClipboardText(raw).catch(() => {})
    }

    const continueStep = (rowId: string) => {
      const list = rowsRef.current
      const idx = list.findIndex((r) => r.id === rowId)
      if (idx < 0) return
      const data = parseDerivationRow(list[idx].text)
      const cont = buildContinuationLatex(data.latex)
      if (!cont) {
        focusRow(rowId)
        return
      }
      insertRowAfter(idx, formatDerivationRow({ latex: cont }), list[idx].depth, true)
    }

    const toggleDone = (rowId: string) => {
      const row = rowsRef.current.find((r) => r.id === rowId)
      if (!row) return
      const data = parseDerivationRow(row.text)
      updateRowData(rowId, { latex: data.latex, note: data.note, done: !data.done })
    }

    // —— 分式分子/分母 与 角标上标/下标 的统一子项选中模型（与普通芯片一致的全套操作） ——

    const currentSubFocus = (): (SubTarget & { kind: 'frac' | 'script'; rowId: string; indices: number[] }) | null => {
      const ff = fracFocusRef.current
      if (ff) {
        const raw = getTermRawAt(ff.rowId, ff.tokenIndex)
        const pair = splitFrac(raw)
        if (!pair) return null
        const body = ff.part === 'num' ? pair[0] : pair[1]
        return {
          kind: 'frac',
          rowId: ff.rowId,
          indices: ff.indices,
          tokenIndex: ff.tokenIndex,
          part: ff.part,
          body,
          rebuild: (b) => setFracPartRaw(raw, ff.part, b),
        }
      }
      const sf = scriptFocusRef.current
      if (sf) {
        const raw = getTermRawAt(sf.rowId, sf.tokenIndex)
        const script = parseScriptTerm(raw)
        if (!script) return null
        const body = sf.part === 'sup' ? script.sup : script.sub
        if (!body) return null
        return {
          kind: 'script',
          rowId: sf.rowId,
          indices: sf.indices,
          tokenIndex: sf.tokenIndex,
          part: sf.part,
          body,
          rebuild: (b) => {
            const next: { base: string; sub?: string; sup?: string } = { ...script }
            const np = (b ?? '').trim()
            if (np) next[sf.part] = np
            else delete next[sf.part]
            return rebuildScriptTerm(next)
          },
        }
      }
      return null
    }

    const clearSubFocus = () => {
      setFracFocus(null)
      setScriptFocus(null)
    }

    const applySubBody = (f: SubTarget & { rowId: string }, newBody: string) => {
      if (newBody === f.body) return
      writeTermLatex(f.rowId, f.tokenIndex, f.rebuild(newBody), '', false)
    }

    const subSelectedExpr = (f: SubTarget & { indices: number[] }): string => {
      if (!f.indices.length) return ''
      const tokens = tokenizeLatexTerms(f.body).tokens
      const from = Math.min(...f.indices)
      const to = Math.max(...f.indices)
      const sel = tokens.slice(from, to + 1)
      if (!sel.some((t) => t.kind === 'term')) return ''
      return sel.length === 1 && sel[0].kind === 'term' ? sel[0].raw : mergeTokenRange(tokens, from, to)
    }

    const deleteSubSelection = () => {
      const f = currentSubFocus()
      if (!f || !f.indices.length) return
      const from = Math.min(...f.indices)
      const to = Math.max(...f.indices)
      applySubBody(f, deleteTokenRange(f.body, from, to))
      clearSubFocus()
    }

    const wrapSubSelection = () => {
      const f = currentSubFocus()
      if (!f || !f.indices.length) return
      const from = Math.min(...f.indices)
      const to = Math.max(...f.indices)
      const wrapped = wrapRangeInParens(f.body, from, to)
      if (wrapped === f.body) return
      applySubBody(f, wrapped)
      clearSubFocus()
    }

    const applySubOperator = (key: string) => {
      const f = currentSubFocus()
      if (!f || !f.indices.length) return
      const tokens = tokenizeLatexTerms(f.body).tokens
      const from = Math.min(...f.indices)
      const to = Math.max(...f.indices)
      const selTokens = tokens.slice(from, to + 1)
      const isOpSel = selTokens.length === 1 && selTokens[0].kind === 'op'
      let newBody: string
      if (isOpSel) {
        const map: Record<string, string> = { '+': '+', '-': '-', '*': '\\cdot', '=': '=' }
        const op = map[key]
        if (!op) return
        newBody = replaceOperatorAt(f.body, from, op)
      } else if (key === '/') {
        newBody = applyMathOperatorToTerm(f.body, from, to, 'div')
      } else {
        const op = key === '+' ? '+' : key === '-' ? '-' : key === '*' ? '\\cdot' : '='
        newBody = applyBinaryOpAfterTerm(f.body, to, op)
      }
      applySubBody(f, newBody)
      clearSubFocus()
    }

    const applySubExpand = () => {
      const f = currentSubFocus()
      if (!f || !f.indices.length) return
      const from = Math.min(...f.indices)
      const to = Math.max(...f.indices)
      const result = expandSelectedInLatex(f.body, from, to)
      if (!result) return
      applySubBody(f, result)
      clearSubFocus()
    }

    const openSubFactorPrompt = () => {
      const f = currentSubFocus()
      if (!f || !f.indices.length) return
      const expr = subSelectedExpr(f)
      if (!expr) return
      setFactorPrompt({
        rowId: f.rowId,
        from: Math.min(...f.indices),
        to: Math.max(...f.indices),
        expr,
        draft: '',
        sub: { tokenIndex: f.tokenIndex, part: f.part, body: f.body, rebuild: f.rebuild },
      })
      setExtMenu(null)
    }

    const openSubCancelPrompt = () => {
      const f = currentSubFocus()
      if (!f || !f.indices.length) return
      const expr = subSelectedExpr(f)
      if (!expr) return
      const suggestion = suggestCancelFactors(expr)
      setCancelPrompt({
        rowId: f.rowId,
        from: Math.min(...f.indices),
        to: Math.max(...f.indices),
        expr,
        draft: suggestion?.defaultFactor ?? '',
        options: suggestion?.options ?? [],
        sub: { tokenIndex: f.tokenIndex, part: f.part, body: f.body, rebuild: f.rebuild },
      })
      setExtMenu(null)
    }

    const openSubExtMenu = () => {
      const f = currentSubFocus()
      if (!f || !f.indices.length) return
      const expr = subSelectedExpr(f)
      if (!expr) return
      const tokens = tokenizeLatexTerms(f.body).tokens
      const from = Math.min(...f.indices)
      const to = Math.max(...f.indices)
      const singleTerm = from === to && tokens[from]?.kind === 'term'
      setExtMenu({
        rowId: f.rowId,
        from,
        to,
        indices: f.indices,
        raw: expr,
        multi: f.indices.length > 1,
        splittable: singleTerm && !!splitTermToken(expr),
        sub: { tokenIndex: f.tokenIndex, part: f.part, body: f.body, rebuild: f.rebuild },
      })
    }

    const applySubTemplate = (template: string) => {
      const f = currentSubFocus()
      if (!f || !f.indices.length) return
      const from = Math.min(...f.indices)
      const to = Math.max(...f.indices)
      applySubBody(f, applyOperatorTemplate(f.body, from, to, template))
      clearSubFocus()
      setExtMenu(null)
    }

    const mergeSubSelection = () => {
      const f = currentSubFocus()
      if (!f || !f.indices.length) return
      const tokens = tokenizeLatexTerms(f.body).tokens
      const from = Math.min(...f.indices)
      const to = Math.max(...f.indices)
      const merged = mergeTokenRange(tokens, from, to)
      applySubBody(f, replaceTokenRange(f.body, from, to, merged))
      clearSubFocus()
      setExtMenu(null)
    }

    const splitSubSelection = (idx: number) => {
      const f = currentSubFocus()
      if (!f) return
      const raw = tokenizeLatexTerms(f.body).tokens[idx]?.raw
      if (!raw) return
      const pieces = splitTermToken(raw)
      if (!pieces || !pieces.length) return
      applySubBody(f, replaceTokenRange(f.body, idx, idx, pieces.join(' ')))
      clearSubFocus()
      setExtMenu(null)
    }

    const copySubSelection = () => {
      const f = currentSubFocus()
      if (!f) return
      const expr = subSelectedExpr(f)
      if (expr) copyText(expr)
    }

    // —— 扩展算子浮层：选中位于子项内部时，各动作写回子项而非整行 ——
    const extApplyTemplate = (rowId: string, from: number, to: number, template: string) => {
      if (extMenu?.sub) applySubTemplate(template)
      else applyTemplate(rowId, from, to, template)
    }
    const extMerge = (rowId: string, indices: number[]) => {
      if (extMenu?.sub) mergeSubSelection()
      else mergeSelection(rowId, indices)
    }
    const extWrap = (rowId: string, indices: number[]) => {
      if (extMenu?.sub) wrapSubSelection()
      else wrapSelection(rowId, indices)
    }
    const extFactor = (rowId: string, indices: number[]) => {
      if (extMenu?.sub) openSubFactorPrompt()
      else openFactorPromptForSelection(rowId, indices)
    }
    const extExpand = (rowId: string, indices: number[]) => {
      if (extMenu?.sub) applySubExpand()
      else applyAlgebraSelection(rowId, indices, 'expand')
    }
    const extSimplify = (rowId: string, indices: number[]) => {
      if (extMenu?.sub) openSubCancelPrompt()
      else applyAlgebraSelection(rowId, indices, 'simplify')
    }
    const extSplit = (rowId: string, index: number) => {
      if (extMenu?.sub) splitSubSelection(index)
      else splitSelection(rowId, index)
    }
    const extDelete = (rowId: string, indices: number[]) => {
      if (extMenu?.sub) deleteSubSelection()
      else deleteSelection(rowId, indices)
    }

    // 让捕获阶段快捷键始终拿到最新状态 / 函数。
    const chipSelRef = useRef(chipSel)
    chipSelRef.current = chipSel
    const selectedIdRef = useRef(selectedId)
    selectedIdRef.current = selectedId
    const selectedRowIdsRef = useRef(selectedRowIds)
    selectedRowIdsRef.current = selectedRowIds
    const foldedRef = useRef(folded)
    foldedRef.current = folded
    const trunkOnlyRef = useRef(trunkOnly)
    trunkOnlyRef.current = trunkOnly
    const chipAnchorRef = useRef(-1)
    const chipFocusRef = useRef(-1)
    const marqueeRef = useRef<{ rowId: string; startX: number; moved: boolean } | null>(null)
    const suppressChipClickRef = useRef(false)
    const wrapperFocusRef = useRef(wrapperFocus)
    wrapperFocusRef.current = wrapperFocus
    const fracFocusRef = useRef(fracFocus)
    fracFocusRef.current = fracFocus
    const scriptFocusRef = useRef(scriptFocus)
    scriptFocusRef.current = scriptFocus
    const extMenuRef = useRef(extMenu)
    extMenuRef.current = extMenu
    const configRef = useRef(config)
    configRef.current = config
    const deleteSelectionRef = useRef(deleteSelection)
    deleteSelectionRef.current = deleteSelection
    const undoRef = useRef(undo)
    undoRef.current = undo
    const redoRef = useRef(redo)
    redoRef.current = redo
    const replaceOperatorRef = useRef(replaceOperator)
    replaceOperatorRef.current = replaceOperator
    const applyMathOpRef = useRef(applyMathOp)
    applyMathOpRef.current = applyMathOp
    const applyBinaryOpRef = useRef(applyBinaryOp)
    applyBinaryOpRef.current = applyBinaryOp
    const openChipEditRef = useRef(openChipEdit)
    openChipEditRef.current = openChipEdit
    const openShellEditRef = useRef(openShellEdit)
    openShellEditRef.current = openShellEdit
    const openInnerEditRef = useRef(openInnerEdit)
    openInnerEditRef.current = openInnerEdit
    const openFracEditRef = useRef(openFracEdit)
    openFracEditRef.current = openFracEdit
    const openScriptEditRef = useRef(openScriptEdit)
    openScriptEditRef.current = openScriptEdit
    const openFracSubEditRef = useRef(openFracSubEdit)
    openFracSubEditRef.current = openFracSubEdit
    const openScriptSubEditRef = useRef(openScriptSubEdit)
    openScriptSubEditRef.current = openScriptSubEdit
    const addScriptToSelectionRef = useRef(addScriptToSelection)
    addScriptToSelectionRef.current = addScriptToSelection
    const applyToWrapperBodyRef = useRef(applyToWrapperBody)
    applyToWrapperBodyRef.current = applyToWrapperBody
    const deleteSelectedRowsRef = useRef(deleteSelectedRows)
    deleteSelectedRowsRef.current = deleteSelectedRows
    const indentSelectedRowsRef = useRef(indentSelectedRows)
    indentSelectedRowsRef.current = indentSelectedRows
    const copySelectedRowsRef = useRef(copySelectedRows)
    copySelectedRowsRef.current = copySelectedRows
    const mergeSelectionRef = useRef(mergeSelection)
    mergeSelectionRef.current = mergeSelection
    const splitSelectionRef = useRef(splitSelection)
    splitSelectionRef.current = splitSelection
    const applyTemplateRef = useRef(applyTemplate)
    applyTemplateRef.current = applyTemplate
    const wrapSelectionRef = useRef(wrapSelection)
    wrapSelectionRef.current = wrapSelection
    const openExtMenuForSelectionRef = useRef(openExtMenuForSelection)
    openExtMenuForSelectionRef.current = openExtMenuForSelection
    const openFactorPromptForSelectionRef = useRef(openFactorPromptForSelection)
    openFactorPromptForSelectionRef.current = openFactorPromptForSelection
    const applyAlgebraSelectionRef = useRef(applyAlgebraSelection)
    applyAlgebraSelectionRef.current = applyAlgebraSelection
    const deleteSubSelectionRef = useRef(deleteSubSelection)
    deleteSubSelectionRef.current = deleteSubSelection
    const wrapSubSelectionRef = useRef(wrapSubSelection)
    wrapSubSelectionRef.current = wrapSubSelection
    const applySubOperatorRef = useRef(applySubOperator)
    applySubOperatorRef.current = applySubOperator
    const applySubExpandRef = useRef(applySubExpand)
    applySubExpandRef.current = applySubExpand
    const openSubFactorPromptRef = useRef(openSubFactorPrompt)
    openSubFactorPromptRef.current = openSubFactorPrompt
    const openSubCancelPromptRef = useRef(openSubCancelPrompt)
    openSubCancelPromptRef.current = openSubCancelPrompt
    const openSubExtMenuRef = useRef(openSubExtMenu)
    openSubExtMenuRef.current = openSubExtMenu
    const applySubTemplateRef = useRef(applySubTemplate)
    applySubTemplateRef.current = applySubTemplate
    const mergeSubSelectionRef = useRef(mergeSubSelection)
    mergeSubSelectionRef.current = mergeSubSelection
    const splitSubSelectionRef = useRef(splitSubSelection)
    splitSubSelectionRef.current = splitSubSelection
    const copySubSelectionRef = useRef(copySubSelection)
    copySubSelectionRef.current = copySubSelection

    // —— Pointer 事件拖拽状态机（芯片 / 分式子项，替换 HTML5 draggable） ——

    const dropIntoWrapper = (rowId: string, tokenIndex: number, slot: number) => {
      const drag = dragRef.current
      if (!drag) return
      const wrapper = getWrapperAt(rowId, tokenIndex)
      if (!wrapper) return
      const newWrapper = insertTermIntoWrapperBody(wrapper.raw, drag.raw, slot)
      writeWrapperLatex(rowId, tokenIndex, newWrapper, '', false)
      if (drag.isMultiCopy) setChipSel({ rowId: '', indices: [] })
      setBodyDrop(null)
      setDragging(false)
      setDropCaret(null)
      dragRef.current = null
    }

    const dropIntoRow = (rowId: string, slot: number, altKey: boolean) => {
      const drag = dragRef.current
      if (!drag) return
      const row = rowsRef.current.find((r) => r.id === rowId)
      if (!row) return
      const data = parseDerivationRow(row.text)
      let nextLatex: string
      if (drag.fracPart && typeof drag.fracSubTokenIndex === 'number') {
        if (drag.sourceRowId === rowId) {
          const res = moveFracSubTermOutSameRow(data.latex, drag.sourceTokenIndex, drag.fracPart, drag.fracSubTokenIndex, slot)
          if (res.error) {
            showAlgebraNoticeRef.current(res.error)
            setDropCaret(null)
            setDragging(false)
            setFracFocus(null)
            dragRef.current = null
            return
          }
          nextLatex = res.latex
          updateRowData(rowId, { latex: nextLatex, note: data.note, done: data.done })
        } else {
          updateRowData(rowId, {
            latex: insertTermIntoLatex(data.latex, drag.raw, slot),
            note: data.note,
            done: data.done,
          })
        }
        setDropCaret(null)
        setDragging(false)
        setFracFocus(null)
        setScriptFocus(null)
        dragRef.current = null
        return
      }
      if (drag.scriptPart && typeof drag.scriptSubTokenIndex === 'number') {
        if (drag.sourceRowId === rowId) {
          nextLatex = moveScriptSubTermOutSameRow(data.latex, drag.sourceTokenIndex, drag.scriptPart, drag.scriptSubTokenIndex, slot)
          updateRowData(rowId, { latex: nextLatex, note: data.note, done: data.done })
        } else {
          updateRowData(rowId, {
            latex: insertTermIntoLatex(data.latex, drag.raw, slot),
            note: data.note,
            done: data.done,
          })
        }
        setDropCaret(null)
        setDragging(false)
        setScriptFocus(null)
        dragRef.current = null
        return
      }
      if (drag.sourceRowId === rowId && !drag.isMultiCopy) {
        nextLatex = moveTermInLatex(data.latex, drag.sourceTokenIndex, slot)
      } else {
        const flip = altKey && isCrossEqualsDrop(drag.sourceLatex, drag.sourceTokenIndex, data.latex, slot)
        nextLatex = insertTermIntoLatex(data.latex, drag.raw, slot, { flipSign: flip })
      }
      updateRowData(rowId, { latex: nextLatex, note: data.note, done: data.done })
      if (drag.isMultiCopy) setChipSel({ rowId: '', indices: [] })
      setDropCaret(null)
      setDragging(false)
      dragRef.current = null
    }

    const dropIntoBlank = () => {
      const drag = dragRef.current
      if (!drag) return
      let inserted = drag.raw.trim()
      if (drag.fracPart && typeof drag.fracSubTokenIndex === 'number') {
        inserted = drag.raw.trim()
      }
      const added = newRow(formatDerivationRow({ latex: inserted }), embeddedRef.current ? 1 : 0, '- ')
      commit([...rowsRef.current, added])
      if (drag.isMultiCopy) setChipSel({ rowId: '', indices: [] })
      setDragging(false)
      setDropCaret(null)
      dragRef.current = null
    }

    const executeDrop = (_drag: DragState, target: PointerDropTarget, altKey: boolean) => {
      if (target.kind === 'frac') {
        dropIntoFracPart(target.rowId!, target.tokenIndex!, target.part!, target.slot ?? 0)
      } else if (target.kind === 'script') {
        dropIntoScriptPart(target.rowId!, target.tokenIndex!, target.scriptPart!, target.slot ?? 0)
      } else if (target.kind === 'wrapper') {
        dropIntoWrapper(target.rowId!, target.tokenIndex!, target.slot ?? 0)
      } else if (target.kind === 'row') {
        dropIntoRow(target.rowId!, target.slot ?? 0, altKey)
      } else if (target.kind === 'blank') {
        dropIntoBlank()
      }
    }

    const ghostActionFor = (drag: DragState, target: PointerDropTarget, altKey: boolean): string => {
      if (target.kind === 'none') return ''
      if (target.kind === 'blank') return drag.isMultiCopy ? '复制' : '新建行'
      const sameRow = target.rowId === drag.sourceRowId
      if (target.kind === 'frac') {
        const crossLine = drag.fracPart ? drag.fracPart !== target.part : target.part === 'den'
        if (sameRow && crossLine) return '取倒数'
        return drag.isMultiCopy ? '复制' : sameRow ? '同行移动' : '跨行复制'
      }
      if (target.kind === 'script') {
        return drag.isMultiCopy ? '复制' : sameRow ? '移入角标' : '跨行复制'
      }
      if (target.kind === 'wrapper') {
        return drag.isMultiCopy ? '复制' : sameRow ? '同行移动' : '跨行复制'
      }
      // 同行分式子项移出到行槽位：按语义给出「移出 · 取倒数 / 拆出分式」提示。
      if (drag.fracPart && typeof drag.fracSubTokenIndex === 'number' && sameRow) {
        return drag.fracPart === 'den' ? '移出 · 取倒数' : '拆出分式'
      }
      if (drag.scriptPart && typeof drag.scriptSubTokenIndex === 'number' && sameRow) {
        return '移出角标'
      }
      const targetRow = rowsRef.current.find((r) => r.id === target.rowId)
      const targetLatex = targetRow ? parseDerivationRow(targetRow.text).latex : ''
      if (altKey && targetLatex && isCrossEqualsDrop(drag.sourceLatex, drag.sourceTokenIndex, targetLatex, target.slot ?? 0)) {
        return '变号'
      }
      return drag.isMultiCopy ? '复制' : sameRow ? '同行移动' : '跨行复制'
    }

    const endChipDrag = () => {
      const cleanup = dragCleanupRef.current
      if (cleanup) {
        cleanup()
        dragCleanupRef.current = null
      }
      pointerDragRef.current = null
      dragRef.current = null
      setDragging(false)
      setDropCaret(null)
      setBodyDrop(null)
      setFracDrop(null)
      setScriptDrop(null)
      setDragGhost(null)
      document.body.classList.remove('dv-pointer-dragging')
      // 松手后同一事件循环内若有 click，需被抑制；此后复位，避免影响下一次单击。
      setTimeout(() => {
        suppressChipClickRef.current = false
      }, 0)
    }

    const startChipDrag = (ev: ReactPointerEvent, source: ChipDragSource) => {
      // 启动前先清理上一次残留的监听，防止分式子项起拖冒泡造成重复挂载。
      if (dragCleanupRef.current) {
        dragCleanupRef.current()
        dragCleanupRef.current = null
      }
      const drag: DragState = {
        sourceRowId: source.rowId,
        sourceTokenIndex: source.tokenIndex,
        raw: source.raw,
        sourceLatex: source.sourceLatex,
        ...(source.isMultiCopy ? { isMultiCopy: true } : {}),
        ...(source.fracPart && typeof source.fracSubTokenIndex === 'number'
          ? { fracPart: source.fracPart, fracSubTokenIndex: source.fracSubTokenIndex }
          : {}),
        ...(source.scriptPart && typeof source.scriptSubTokenIndex === 'number'
          ? { scriptPart: source.scriptPart, scriptSubTokenIndex: source.scriptSubTokenIndex }
          : {}),
      }
      dragRef.current = drag
      pointerDragRef.current = { source: drag, startX: ev.clientX, startY: ev.clientY, active: false, target: { kind: 'none' }, altKey: ev.altKey }

      const onMove = (mv: PointerEvent) => {
        const st = pointerDragRef.current
        if (!st) return
        st.altKey = mv.altKey
        if (!st.active) {
          if (Math.hypot(mv.clientX - st.startX, mv.clientY - st.startY) > 5) {
            st.active = true
            suppressChipClickRef.current = true
            document.body.classList.add('dv-pointer-dragging')
            setDragging(true)
          } else {
            return
          }
        }
        const target = resolvePointerDropTarget(mv.clientX, mv.clientY, rootRef.current)
        st.target = target
        if (target.kind === 'frac') {
          setFracDrop({ rowId: target.rowId!, tokenIndex: target.tokenIndex!, part: target.part!, slot: target.slot ?? 0 })
          setBodyDrop(null)
          setDropCaret(null)
          setScriptDrop(null)
        } else if (target.kind === 'script') {
          setScriptDrop({ rowId: target.rowId!, tokenIndex: target.tokenIndex!, part: target.scriptPart!, slot: target.slot ?? 0 })
          setBodyDrop(null)
          setFracDrop(null)
          setDropCaret(null)
        } else if (target.kind === 'wrapper') {
          setBodyDrop({ rowId: target.rowId!, tokenIndex: target.tokenIndex!, slot: target.slot ?? 0 })
          setFracDrop(null)
          setScriptDrop(null)
          setDropCaret(null)
        } else if (target.kind === 'row') {
          setDropCaret({ rowId: target.rowId!, slot: target.slot ?? 0 })
          setFracDrop(null)
          setScriptDrop(null)
          setBodyDrop(null)
        } else {
          setFracDrop(null)
          setBodyDrop(null)
          setScriptDrop(null)
          setDropCaret(null)
        }
        setDragGhost({ x: mv.clientX, y: mv.clientY, raw: st.source.raw, action: ghostActionFor(st.source, target, mv.altKey) })
      }

      const onUp = () => {
        const st = pointerDragRef.current
        if (st && st.active) {
          dragRef.current = st.source
          executeDrop(st.source, st.target, st.altKey)
        }
        endChipDrag()
      }

      const onCancel = () => endChipDrag()

      const onKey = (ke: KeyboardEvent) => {
        if (ke.key === 'Escape') endChipDrag()
      }

      window.addEventListener('pointermove', onMove)
      window.addEventListener('pointerup', onUp)
      window.addEventListener('pointercancel', onCancel)
      window.addEventListener('keydown', onKey)
      dragCleanupRef.current = () => {
        window.removeEventListener('pointermove', onMove)
        window.removeEventListener('pointerup', onUp)
        window.removeEventListener('pointercancel', onCancel)
        window.removeEventListener('keydown', onKey)
      }
    }

    // 捕获阶段拦截：撤销重做、删除、直接输入运算符、扩展算子菜单。
    useEffect(() => {
      const onKey = (ev: KeyboardEvent) => {
        const el = document.activeElement as HTMLElement | null
        if (el && el.closest('textarea, input, select, [contenteditable="true"]')) return

        // 内嵌态：仅当焦点 / 事件落在本块内，或本块存在活跃选区时才响应，
        // 避免同一篇笔记的多个推导块互相抢键，也避免与外层大纲冲突。
        if (embeddedRef.current) {
          const root = rootRef.current
          const activeInRoot = !!root && !!el && root.contains(el)
          const targetInRoot = !!root && ev.target instanceof Node && root.contains(ev.target)
          const hasActiveSel = !!root && !!root.querySelector('.dv-row.is-selected, .dv-chip.is-selected, .dv-inner-chip.is-inner-selected')
          if (!activeInRoot && !targetInRoot && !hasActiveSel) return
        }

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

        const cfg = configRef.current

        if (extMenuRef.current) {
          const menu = extMenuRef.current
          if (ev.key === 'Escape') {
            ev.preventDefault()
            ev.stopPropagation()
            ev.stopImmediatePropagation()
            setExtMenu(null)
            return
          }
          if (ev.key >= '1' && ev.key <= '9') {
            ev.preventDefault()
            ev.stopPropagation()
            ev.stopImmediatePropagation()
            const ops = cfg.operators.filter((o) => o.enabled)
            const op = ops[Number(ev.key) - 1]
            if (op) applyTemplateRef.current(menu.rowId, menu.from, menu.to, op.template)
            return
          }
          return
        }

        // 包裹型容器下钻态：外壳 ↔ 内部普通块
        const wf = wrapperFocusRef.current
        if (wf) {
          const wrapper = getWrapperAt(wf.rowId, wf.tokenIndex)
          if (!wrapper) {
            setWrapperFocus(null)
          } else {
            const bodyTokens = tokenizeLatexTerms(wrapper.bodyLatex).tokens
            const innerTermIdxs = bodyTokens.map((bt, bi) => (bt.kind === 'term' ? bi : -1)).filter((bi) => bi >= 0)
            const key = ev.key

            if (key === 'Escape') {
              ev.preventDefault()
              ev.stopPropagation()
              ev.stopImmediatePropagation()
              setWrapperFocus(null)
              return
            }
            if (key === 'ArrowLeft' || key === 'ArrowRight') {
              ev.preventDefault()
              ev.stopPropagation()
              ev.stopImmediatePropagation()
              const dir = key === 'ArrowRight' ? 1 : -1
              if (wf.part === 'shell') {
                if (innerTermIdxs.length) {
                  const idx = dir === 1 ? innerTermIdxs[0] : innerTermIdxs[innerTermIdxs.length - 1]
                  setWrapperFocus({ ...wf, part: 'inner', innerIndices: [idx], innerAnchor: idx, innerFocus: idx })
                }
              } else {
                const r = stepTermSelection(bodyTokens, wf.innerAnchor, wf.innerFocus, dir, ev.shiftKey)
                if (r && r.focus !== wf.innerFocus) {
                  const min = Math.min(r.anchor, r.focus)
                  const max = Math.max(r.anchor, r.focus)
                  setWrapperFocus({
                    ...wf,
                    part: 'inner',
                    innerIndices: innerTermIdxs.filter((bi) => bi >= min && bi <= max),
                    innerAnchor: r.anchor,
                    innerFocus: r.focus,
                  })
                } else if (!ev.shiftKey) {
                  setWrapperFocus({ ...wf, part: 'shell', innerIndices: [], innerAnchor: -1, innerFocus: -1 })
                }
              }
              return
            }
            if (key === 'Enter' && !mod && !ev.shiftKey) {
              ev.preventDefault()
              ev.stopPropagation()
              ev.stopImmediatePropagation()
              if (wf.part === 'shell') {
                openShellEditRef.current(wf.rowId, wf.tokenIndex, wrapper)
              } else {
                openInnerEditRef.current(wf.rowId, wf.tokenIndex, wrapper, Math.min(...wf.innerIndices), Math.max(...wf.innerIndices))
              }
              return
            }
            if (key === 'Delete' || key === 'Backspace') {
              ev.preventDefault()
              ev.stopPropagation()
              ev.stopImmediatePropagation()
              if (wf.part === 'shell') {
                const row = rowsRef.current.find((r) => r.id === wf.rowId)
                if (row) {
                  const data = parseDerivationRow(row.text)
                  updateRowData(wf.rowId, { latex: deleteTokenRange(data.latex, wf.tokenIndex, wf.tokenIndex), note: data.note, done: data.done })
                }
                setChipSel({ rowId: '', indices: [] })
                setWrapperFocus(null)
              } else {
                applyToWrapperBodyRef.current(wf.rowId, wf.tokenIndex, (body) => deleteTokenRange(body, Math.min(...wf.innerIndices), Math.max(...wf.innerIndices)))
              }
              return
            }
            if (key.toLowerCase() === cfg.keys.split.toLowerCase()) {
              ev.preventDefault()
              ev.stopPropagation()
              ev.stopImmediatePropagation()
              if (wf.part === 'shell') {
                const unwrapped = unwrapWrapperTerm(wrapper.raw)
                if (unwrapped) writeWrapperLatex(wf.rowId, wf.tokenIndex, unwrapped, '', false)
                setWrapperFocus(null)
                setChipSel({ rowId: '', indices: [] })
              } else {
                applyToWrapperBodyRef.current(wf.rowId, wf.tokenIndex, (body) => {
                  const raw = tokenizeLatexTerms(body).tokens[wf.innerFocus]?.raw ?? ''
                  const pieces = splitTermToken(raw)
                  return pieces ? replaceTokenRange(body, wf.innerFocus, wf.innerFocus, pieces.join(' ')) : body
                })
              }
              return
            }
            if (wf.part === 'inner' && (key === '+' || key === '-' || key === '*' || key === '=' || key === '/')) {
              ev.preventDefault()
              ev.stopPropagation()
              ev.stopImmediatePropagation()
              const to = Math.max(...wf.innerIndices)
              applyToWrapperBodyRef.current(wf.rowId, wf.tokenIndex, (body) => {
                if (key === '/') return applyMathOperatorToTerm(body, Math.min(...wf.innerIndices), to, 'div')
                const op = key === '+' ? '+' : key === '-' ? '-' : key === '*' ? '\\cdot' : '='
                return applyBinaryOpAfterTerm(body, to, op)
              })
              return
            }
            // 下钻态吞掉其余按键，避免作用到外层
            return
          }
        }

        // 分式分子/分母 与 角标上标/下标 子项选中态：与普通芯片一致的全套快捷键。
        const sub = currentSubFocus()
        if (sub) {
          const key = ev.key
          if (key === 'Escape') {
            ev.preventDefault()
            ev.stopPropagation()
            ev.stopImmediatePropagation()
            clearSubFocus()
            return
          }
          if (key === 'ArrowLeft' || key === 'ArrowRight') {
            ev.preventDefault()
            ev.stopPropagation()
            ev.stopImmediatePropagation()
            const tokens = tokenizeLatexTerms(sub.body).tokens
            const termIdx = tokens.map((t, i) => (t.kind === 'term' ? i : -1)).filter((i) => i >= 0)
            if (!termIdx.length) return
            const anchor = sub.indices[0] ?? termIdx[0]
            const focus = sub.indices[sub.indices.length - 1] ?? anchor
            const r = stepTermSelection(tokens, anchor, focus, key === 'ArrowRight' ? 1 : -1, ev.shiftKey)
            if (r) {
              const min = Math.min(r.anchor, r.focus)
              const max = Math.max(r.anchor, r.focus)
              const indices = termIdx.filter((i) => i >= min && i <= max)
              if (sub.kind === 'frac') {
                const ff = fracFocusRef.current
                if (ff) setFracFocus({ ...ff, indices })
              } else {
                const sf = scriptFocusRef.current
                if (sf) setScriptFocus({ ...sf, indices })
              }
            }
            return
          }
          if (key === 'Enter' || key === 'F2' || key.toLowerCase() === cfg.keys.edit.toLowerCase()) {
            ev.preventDefault()
            ev.stopPropagation()
            ev.stopImmediatePropagation()
            const from = Math.min(...sub.indices)
            const to = Math.max(...sub.indices)
            if (sub.kind === 'frac') {
              openFracSubEditRef.current(sub.rowId, sub.tokenIndex, sub.part as 'num' | 'den', from, to)
            } else {
              openScriptSubEditRef.current(sub.rowId, sub.tokenIndex, sub.part as 'sup' | 'sub', from, to)
            }
            return
          }
          if (key === 'Delete' || key === 'Backspace') {
            ev.preventDefault()
            ev.stopPropagation()
            ev.stopImmediatePropagation()
            deleteSubSelectionRef.current()
            return
          }
          if (ev.altKey) {
            const lower = key.toLowerCase()
            if (lower === 'f') {
              ev.preventDefault()
              ev.stopPropagation()
              ev.stopImmediatePropagation()
              const expr = subSelectedExpr(sub)
              if (!expr) return
              const guard = canFactorOut(expr)
              if (!guard.ok) {
                showAlgebraNoticeRef.current(guard.reason ?? '当前选中不满足提公因式条件')
                return
              }
              openSubFactorPromptRef.current()
              return
            }
            if (lower === 'e') {
              ev.preventDefault()
              ev.stopPropagation()
              ev.stopImmediatePropagation()
              const expr = subSelectedExpr(sub)
              if (!expr) return
              const guard = canExpandParens(expr)
              if (!guard.ok) {
                showAlgebraNoticeRef.current(guard.reason ?? '当前选中不满足展开条件')
                return
              }
              applySubExpandRef.current()
              return
            }
            if (lower === 's') {
              ev.preventDefault()
              ev.stopPropagation()
              ev.stopImmediatePropagation()
              const expr = subSelectedExpr(sub)
              if (!expr) return
              const guard = canSimplifyOrCancel(expr)
              if (!guard.ok) {
                showAlgebraNoticeRef.current(guard.reason ?? '当前选中不满足约分条件')
                return
              }
              openSubCancelPromptRef.current()
              return
            }
          }
          if (key === '+' || key === '-' || key === '*' || key === '=' || key === '/') {
            ev.preventDefault()
            ev.stopPropagation()
            ev.stopImmediatePropagation()
            applySubOperatorRef.current(key)
            return
          }
          if (key === '(' || key === '（') {
            ev.preventDefault()
            ev.stopPropagation()
            ev.stopImmediatePropagation()
            wrapSubSelectionRef.current()
            return
          }
          if (mod && (key === 'c' || key === 'C')) {
            ev.preventDefault()
            ev.stopPropagation()
            ev.stopImmediatePropagation()
            copySubSelectionRef.current()
            return
          }
          if (key.toLowerCase() === cfg.keys.popover.toLowerCase()) {
            ev.preventDefault()
            ev.stopPropagation()
            ev.stopImmediatePropagation()
            openSubExtMenuRef.current()
            return
          }
          if (key.toLowerCase() === cfg.keys.pack.toLowerCase()) {
            ev.preventDefault()
            ev.stopPropagation()
            ev.stopImmediatePropagation()
            if (sub.indices.length > 1) mergeSubSelectionRef.current()
            return
          }
          if (key.toLowerCase() === cfg.keys.split.toLowerCase()) {
            ev.preventDefault()
            ev.stopPropagation()
            ev.stopImmediatePropagation()
            if (sub.indices.length === 1) splitSubSelectionRef.current(sub.indices[0])
            return
          }
          // 子项选中态吞掉其余按键，避免作用到外层
          return
        }

        // 方向键导航：左右在 term 间移动（Shift 扩展），上下换行（Shift 扩展多行）；无选中时自动起选。
        if (ev.key === 'ArrowLeft' || ev.key === 'ArrowRight' || ev.key === 'ArrowUp' || ev.key === 'ArrowDown') {
          if (document.querySelector('.modal-backdrop, [role="dialog"]')) return
          const vis = visibleRowIdsOf()
          const currentRowId = chipSelRef.current.rowId || selectedIdRef.current
          const hasSel = chipSelRef.current.indices.length > 0 || selectedRowIdsRef.current.length > 0

          if (!hasSel || !currentRowId || !vis.includes(currentRowId)) {
            // 无选中态自动起选
            if (!vis.length) return
            ev.preventDefault()
            ev.stopPropagation()
            ev.stopImmediatePropagation()
            if (ev.key === 'ArrowLeft' || ev.key === 'ArrowRight') {
              const firstId = vis[0]
              const row = rowsRef.current.find((r) => r.id === firstId)
              const tokens = row ? tokenizeLatexTerms(parseDerivationRow(row.text).latex).tokens : []
              const termIdx = tokens.map((t, i) => (t.kind === 'term' ? i : -1)).filter((i) => i >= 0)
              if (termIdx.length) {
                const idx = ev.key === 'ArrowRight' ? termIdx[0] : termIdx[termIdx.length - 1]
                chipAnchorRef.current = idx
                chipFocusRef.current = idx
                setChipSel({ rowId: firstId, indices: [idx] })
                setSelectedId('')
                setSelectedRowIds([])
                setExtMenu(null)
              } else {
                setSelectedId(firstId)
                setSelectedRowIds([firstId])
                setChipSel({ rowId: '', indices: [] })
              }
            } else {
              const id = ev.key === 'ArrowDown' ? vis[0] : vis[vis.length - 1]
              setSelectedId(id)
              setSelectedRowIds([id])
              setChipSel({ rowId: '', indices: [] })
              setExtMenu(null)
            }
            return
          }

          ev.preventDefault()
          ev.stopPropagation()
          ev.stopImmediatePropagation()
          if (ev.key === 'ArrowLeft' || ev.key === 'ArrowRight') {
            const row = rowsRef.current.find((r) => r.id === currentRowId)
            if (row) {
              const tokens = tokenizeLatexTerms(parseDerivationRow(row.text).latex).tokens
              const dir = ev.key === 'ArrowRight' ? 1 : -1
              let anchor = chipAnchorRef.current
              let focus = chipFocusRef.current
              if (chipSelRef.current.indices.length === 0 || chipSelRef.current.rowId !== currentRowId) {
                anchor = -1
                focus = -1
              }
              const result = stepTermSelection(tokens, anchor, focus, dir, ev.shiftKey)
              if (result) {
                chipAnchorRef.current = result.anchor
                chipFocusRef.current = result.focus
                const min = Math.min(result.anchor, result.focus)
                const max = Math.max(result.anchor, result.focus)
                const termIdx = tokens.map((t, i) => (t.kind === 'term' ? i : -1)).filter((i) => i >= 0)
                setChipSel({ rowId: currentRowId, indices: termIdx.filter((i) => i >= min && i <= max) })
                setSelectedId('')
                setSelectedRowIds([])
                setExtMenu(null)
              }
            }
          } else {
            const dir = ev.key === 'ArrowDown' ? 1 : -1
            const curIdx = vis.indexOf(currentRowId)
            const target = curIdx + dir
            if (target >= 0 && target < vis.length) {
              const targetId = vis[target]
              if (ev.shiftKey) {
                const anchorId = selectedIdRef.current || chipSelRef.current.rowId || targetId
                extendSelection(anchorId, targetId)
              } else {
                setSelectedId(targetId)
                setSelectedRowIds([targetId])
                setChipSel({ rowId: '', indices: [] })
                chipAnchorRef.current = -1
                chipFocusRef.current = -1
                setExtMenu(null)
              }
            }
          }
          return
        }

        const chip = chipSelRef.current
        if (chip.indices.length > 0) {
          const row = rowsRef.current.find((r) => r.id === chip.rowId)
          if (row) {
            const data = parseDerivationRow(row.text)
            const parsed = tokenizeLatexTerms(data.latex)
            const first = chip.indices[0]
            const last = chip.indices[chip.indices.length - 1]
            const selTokens = parsed.tokens.slice(first, last + 1)
            const isOpSel = selTokens.length === 1 && selTokens[0].kind === 'op'
            const hasTerm = selTokens.some((t) => t.kind === 'term')
            const selExpr = hasTerm
              ? selTokens.length === 1 && selTokens[0].kind === 'term'
                ? selTokens[0].raw
                : mergeTokenRange(parsed.tokens, first, last)
              : selTokens[0]?.raw ?? ''

            const key = ev.key
            const wantsParenWrap = cfg.keys.pack === '(' && (key === '(' || key === '（')

            if (hasTerm && ev.altKey) {
              const lower = key.toLowerCase()
              if (lower === 'f') {
                ev.preventDefault()
                ev.stopPropagation()
                ev.stopImmediatePropagation()
                const guard = canFactorOut(selExpr)
                if (!guard.ok) {
                  showAlgebraNoticeRef.current(guard.reason ?? '当前选中不满足提公因式条件')
                  return
                }
                openFactorPromptForSelectionRef.current(chip.rowId, chip.indices)
                return
              }
              if (lower === 'e') {
                ev.preventDefault()
                ev.stopPropagation()
                ev.stopImmediatePropagation()
                const guard = canExpandParens(selExpr)
                if (!guard.ok) {
                  showAlgebraNoticeRef.current(guard.reason ?? '当前选中不满足展开条件')
                  return
                }
                applyAlgebraSelectionRef.current(chip.rowId, chip.indices, 'expand')
                return
              }
              if (lower === 's') {
                ev.preventDefault()
                ev.stopPropagation()
                ev.stopImmediatePropagation()
                const guard = canSimplifyOrCancel(selExpr)
                if (!guard.ok) {
                  showAlgebraNoticeRef.current(guard.reason ?? '当前选中不满足约分条件')
                  return
                }
                applyAlgebraSelectionRef.current(chip.rowId, chip.indices, 'simplify')
                return
              }
            }

            if (key === 'Enter' && !ev.shiftKey && !ev.ctrlKey && !ev.metaKey && !ev.altKey) {
              ev.preventDefault()
              ev.stopPropagation()
              ev.stopImmediatePropagation()
              const wrapper =
                selTokens.length === 1 && selTokens[0].kind === 'term' ? parseWrapperTerm(selTokens[0].raw) : null
              const wf = wrapperFocusRef.current
              if (wrapper && !(wf && wf.rowId === chip.rowId && wf.tokenIndex === first)) {
                setWrapperFocus({
                  rowId: chip.rowId,
                  tokenIndex: first,
                  part: 'shell',
                  innerIndices: [],
                  innerAnchor: -1,
                  innerFocus: -1,
                })
                return
              }
              setWrapperFocus(null)
              openChipEditRef.current(chip.rowId, first, last)
              return
            }

            if (key === 'Delete' || key === 'Backspace') {
              ev.preventDefault()
              ev.stopPropagation()
              ev.stopImmediatePropagation()
              deleteSelectionRef.current(chip.rowId, chip.indices)
              setChipSel({ rowId: '', indices: [] })
              return
            }
            if (key === 'Escape') {
              ev.preventDefault()
              ev.stopPropagation()
              ev.stopImmediatePropagation()
              if (wrapperFocusRef.current) {
                setWrapperFocus(null)
                return
              }
              setChipSel({ rowId: '', indices: [] })
              return
            }
            if (key.toLowerCase() === cfg.keys.popover.toLowerCase()) {
              ev.preventDefault()
              ev.stopPropagation()
              ev.stopImmediatePropagation()
              const singleTerm = selTokens.length === 1 && selTokens[0].kind === 'term'
              const raw = singleTerm
                ? selTokens[0].raw
                : hasTerm
                  ? mergeTokenRange(parsed.tokens, first, last)
                  : (selTokens[0]?.raw ?? '')
              setExtMenu({
                rowId: chip.rowId,
                from: first,
                to: last,
                indices: chip.indices,
                raw,
                multi: selTokens.length > 1,
                splittable: singleTerm && !!splitTermToken(raw),
              })
              return
            }

            if (isOpSel) {
              const map: Record<string, string> = {
                '+': '+',
                '-': '-',
                '*': '\\cdot',
                '/': 'div',
                '=': '=',
                '<': '<',
                '>': '>',
              }
              if (map[key] !== undefined) {
                ev.preventDefault()
                ev.stopPropagation()
                ev.stopImmediatePropagation()
                replaceOperatorRef.current(chip.rowId, first, map[key])
                return
              }
            } else if (hasTerm) {
              if (key === '+' || key === '-' || key === '*' || key === '=') {
                ev.preventDefault()
                ev.stopPropagation()
                ev.stopImmediatePropagation()
                const op = key === '+' ? '+' : key === '-' ? '-' : key === '*' ? '\\cdot' : '='
                applyBinaryOpRef.current(chip.rowId, last, op)
                return
              }
              if (key === '/') {
                ev.preventDefault()
                ev.stopPropagation()
                ev.stopImmediatePropagation()
                applyMathOpRef.current(chip.rowId, first, last, 'div')
                return
              }
              if ((key === '^' || key === '_') && chip.indices.length === 1) {
                ev.preventDefault()
                ev.stopPropagation()
                ev.stopImmediatePropagation()
                addScriptToSelectionRef.current(key === '^' ? 'sup' : 'sub')
                return
              }
              if (wantsParenWrap) {
                ev.preventDefault()
                ev.stopPropagation()
                ev.stopImmediatePropagation()
                wrapSelectionRef.current(chip.rowId, chip.indices)
                return
              }
              if (key.toLowerCase() === cfg.keys.pack.toLowerCase()) {
                ev.preventDefault()
                ev.stopPropagation()
                ev.stopImmediatePropagation()
                if (chip.indices.length > 1) mergeSelectionRef.current(chip.rowId, chip.indices)
                return
              }
              if (key.toLowerCase() === cfg.keys.split.toLowerCase()) {
                ev.preventDefault()
                ev.stopPropagation()
                ev.stopImmediatePropagation()
                if (chip.indices.length === 1) splitSelectionRef.current(chip.rowId, first)
                return
              }
            }
          }
        }

        if (selectedRowIdsRef.current.length > 0) {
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
          if (ev.key === 'Escape') {
            ev.preventDefault()
            ev.stopPropagation()
            ev.stopImmediatePropagation()
            setSelectedId('')
            setSelectedRowIds([])
            return
          }
        }
      }
      window.addEventListener('keydown', onKey, true)
      return () => window.removeEventListener('keydown', onKey, true)
    }, [])

    // 点击写页外时取消选中。
    useEffect(() => {
      if (!chipSel.indices.length && !selectedRowIds.length && !extMenu && !fracFocus && !scriptFocus) return
      const onDown = (ev: PointerEvent) => {
        if (rootRef.current && !rootRef.current.contains(ev.target as Node)) {
          setChipSel({ rowId: '', indices: [] })
          setSelectedId('')
          setSelectedRowIds([])
          setExtMenu(null)
          setChipEdit(null)
          setWrapperFocus(null)
          setFracFocus(null)
          setScriptFocus(null)
          setFactorPrompt(null)
          setCancelPrompt(null)
          setFracDrop(null)
          setScriptDrop(null)
          setGhostCopy(null)
        }
      }
      document.addEventListener('pointerdown', onDown)
      return () => document.removeEventListener('pointerdown', onDown)
    }, [chipSel.indices.length, selectedRowIds.length, extMenu, fracFocus, scriptFocus])

    // 行选中态键盘：Tab 缩进 / Space 折叠 / Ctrl+Enter 续推 / Enter 新建行 / 编辑键进源码。
    useEffect(() => {
      if (!selectedId) return
      const onKey = (ev: KeyboardEvent) => {
        const el = document.activeElement as HTMLElement | null
        if (el && el.closest('textarea, input, select, [contenteditable="true"]')) return
        if (embeddedRef.current) {
          const root = rootRef.current
          const activeInRoot = !!root && !!el && root.contains(el)
          const hasActiveSel = !!root && !!root.querySelector('.dv-row.is-selected, .dv-chip.is-selected')
          if (!activeInRoot && !hasActiveSel) return
        }
        const list = rowsRef.current
        const idx = list.findIndex((r) => r.id === selectedId)
        if (idx < 0) return
        const row = list[idx]
        if (ev.key === ' ') {
          if (subtreeEnd(list, idx) > idx + 1) {
            ev.preventDefault()
            setFolded((prev) => {
              const next = new Set(prev)
              if (next.has(row.id)) next.delete(row.id)
              else next.add(row.id)
              return next
            })
          }
          return
        }
        if (ev.key === 'Enter' && (ev.ctrlKey || ev.metaKey)) {
          ev.preventDefault()
          ev.stopPropagation()
          continueStep(selectedId)
          return
        }
        if (ev.key === 'Enter' && !ev.shiftKey && !ev.altKey) {
          ev.preventDefault()
          ev.stopPropagation()
          const prevLatex = rowKind(row) === 'formula' ? parseDerivationRow(row.text).latex.trim() : ''
          if (embedded && mode === 'one-sided' && prevLatex) {
            const cont = buildContinuationLatex(prevLatex)
            const text = cont ? formatDerivationRow({ latex: cont }) : ''
            const added = newRow(text, embedded ? Math.max(1, row.depth) : row.depth, row.marker || '- ')
            const next = [...list]
            next.splice(idx + 1, 0, added)
            commit(next)
            if (cont) focusRow(added.id, cont.length)
            else setGhostCopy({ rowId: added.id, latex: prevLatex })
            return
          }
          const added = newRow('', embedded ? Math.max(1, row.depth) : row.depth, row.marker || '- ')
          const next = [...list]
          next.splice(idx + 1, 0, added)
          commit(next)
          focusRow(added.id, 0)
          if (prevLatex) setGhostCopy({ rowId: added.id, latex: prevLatex })
          return
        }
        if (ev.key.toLowerCase() === configRef.current.keys.edit.toLowerCase()) {
          ev.preventDefault()
          focusRow(selectedId)
          return
        }
      }
      document.addEventListener('keydown', onKey)
      return () => document.removeEventListener('keydown', onKey)
    }, [selectedId, commit, continueStep, focusRow, embedded, mode])

    const allSnippets = [...plugins.snippets(), ...latexSnippets]

    const imeCandidates = imeQuery ? filterLatexCandidates(imeQuery.query) : []

    const applyImeCandidate = (rowIndex: number, candidate: (typeof imeCandidates)[number]) => {
      if (!imeQuery) return
      const row = rowsRef.current[rowIndex]
      if (!row || imeQuery.rowId !== row.id) return
      const from = imeQuery.start
      const to = from + 1 + imeQuery.query.length
      const completion = completionFor(candidate)
      const slots = completion.slots.map((slot) => ({ start: from + slot.start, end: from + slot.end }))
      const exit = from + completion.text.length
      const first = slots[0]
      imeSlotsRef.current = { rowId: row.id, slots, exit }
      replaceRowText(rowIndex, from, to, completion.text, first ? first.start : exit, first ? first.end : exit)
      setImeQuery(null)
      setImeIndex(0)
    }

    const handleSourceKeyDown = (ev: ReactKeyboardEvent<HTMLTextAreaElement>, rowIndex: number) => {
      if (ev.nativeEvent.isComposing || ev.keyCode === 229) return
      const imeRow = rowsRef.current[rowIndex]
      if (imeRow) {
        const target = ev.currentTarget
        const start = target.selectionStart
        // `\` LaTeX 实时候选：浮窗打开时接管 ↑/↓/Enter/Tab/数字键/Esc。
        if (imeQuery && imeQuery.rowId === imeRow.id && imeCandidates.length) {
          if (ev.key === 'Escape') {
            ev.preventDefault()
            setImeQuery(null)
            return
          }
          if (ev.key === 'ArrowDown') {
            ev.preventDefault()
            setImeIndex((imeIndex + 1) % imeCandidates.length)
            return
          }
          if (ev.key === 'ArrowUp') {
            ev.preventDefault()
            setImeIndex((imeIndex - 1 + imeCandidates.length) % imeCandidates.length)
            return
          }
          if ((ev.key === 'Enter' || ev.key === 'Tab') && !ev.shiftKey) {
            ev.preventDefault()
            ev.stopPropagation()
            applyImeCandidate(rowIndex, imeCandidates[imeIndex % imeCandidates.length])
            return
          }
          if (/^[1-9]$/.test(ev.key)) {
            const choice = imeCandidates[Number(ev.key) - 1]
            if (choice) {
              ev.preventDefault()
              applyImeCandidate(rowIndex, choice)
              return
            }
          }
        }
        // 智能槽位：存在活动槽位队列时，Tab / Shift+Tab 在槽位间跳转。
        if (ev.key === 'Tab' && imeSlotsRef.current && imeSlotsRef.current.rowId === imeRow.id) {
          ev.preventDefault()
          const state = imeSlotsRef.current
          const targetSlot = nextLatexSlot(state.slots, start, ev.shiftKey ? -1 : 1)
          if ('exit' in targetSlot) {
            focusCursor(imeRow.id, state.exit)
            imeSlotsRef.current = null
          } else {
            focusCursor(imeRow.id, targetSlot.start, targetSlot.end)
          }
          return
        }
      }
      if (ev.key === 'Escape') {
        ev.preventDefault()
        setGhostCopy(null)
        setActiveId('')
        return
      }
      if (ev.key === 'Enter' && !ev.shiftKey && !ev.ctrlKey && !ev.metaKey && !ev.altKey) {
        ev.preventDefault()
        ev.stopPropagation()
        const rowForEnter = rowsRef.current[rowIndex]
        const caret = ev.currentTarget.selectionStart
        const fullText = rowForEnter && rowKind(rowForEnter) === 'formula' ? parseDerivationRow(rowForEnter.text).latex : rowForEnter?.text ?? ''
        const atEnd = caret >= fullText.length
        if (embedded && mode === 'one-sided' && rowForEnter && rowKind(rowForEnter) === 'formula' && atEnd) {
          const currLatex = parseDerivationRow(rowForEnter.text).latex.trim()
          const prevRow = rowsRef.current[rowIndex - 1]
          let prevLatex = prevRow ? parseDerivationRow(prevRow.text).latex.trim() : ''
          // 文本父行：提取其内首个公式，与开启推导块时生成续推行的来源保持一致。
          if (prevRow && rowKind(prevRow) !== 'formula') {
            const m = prevRow.text.match(/\$\$([\s\S]*?)\$\$/) ?? prevRow.text.match(/(?<!\\)\$((?:\\.|[^$\n])+?)\$/)
            prevLatex = m ? m[1].trim() : ''
          }
          // 当前行仍是未修改的克隆行或空行：按 Enter 退出编辑态展示积木视图，严禁继续复制。
          if (isUnmodifiedContinuation(currLatex, prevLatex)) {
            setGhostCopy(null)
            setActiveId('')
            return
          }
          const cont = buildContinuationLatex(currLatex)
          if (cont) {
            setGhostCopy(null)
            const added = newRow(
              formatDerivationRow({ latex: cont }),
              embedded ? Math.max(1, rowForEnter.depth) : rowForEnter.depth,
              rowForEnter.marker || '- ',
            )
            const next = [...rowsRef.current]
            next.splice(rowIndex + 1, 0, added)
            commit(next)
            focusRow(added.id, cont.length)
            return
          }
        }
        setGhostCopy(null)
        setActiveId('')
        return
      }
      if (ev.key !== 'Tab') return
      ev.preventDefault()
      const row = rowsRef.current[rowIndex]
      if (!ev.shiftKey && ghostCopy && ghostCopy.rowId === row.id && !row.text.trim()) {
        const accepted = ghostCopy.latex
        setGhostCopy(null)
        const next = [...rowsRef.current]
        next[rowIndex] = { ...row, text: formatDerivationRow({ latex: accepted }) }
        commit(next)
        focusCursor(row.id, accepted.length)
        return
      }
      if (ev.shiftKey && ghostCopy && ghostCopy.rowId === row.id) {
        setGhostCopy(null)
      }
      const isFormula = rowKind(row) === 'formula'
      const full = isFormula ? parseDerivationRow(row.text).latex : row.text
      const target = ev.currentTarget
      const start = target.selectionStart
      const end = target.selectionEnd
      const prefix = full.slice(0, start)
      const mathEnv = isFormula ? '$' : mathEnvironment(prefix)

      const snippet =
        mathEnv &&
        !ev.shiftKey &&
        allSnippets.find(
          (s) => prefix.endsWith(s.trigger) && !/[a-zA-Z]/.test(prefix.charAt(prefix.length - s.trigger.length - 1)),
        )
      if (snippet) {
        let from = start - snippet.trigger.length
        if (prefix[from - 1] === '\\' && snippet.expansion.startsWith('\\')) from--
        const parsed = expandSnippet(snippet.expansion)
        const stops = parsed.stops.map((st) => ({ start: from + st.start, end: from + st.end }))
        const first = stops.shift()
        stopsRef.current = { row: row.id, stops }
        replaceRowText(rowIndex, from, end, parsed.text, first?.start ?? from + parsed.text.length, first?.end)
      } else if (!ev.shiftKey && stopsRef.current.row === row.id && stopsRef.current.stops.length) {
        const nextStop = stopsRef.current.stops.shift()!
        focusCursor(row.id, nextStop.start, nextStop.end)
      } else {
        commit(clampEmbeddedDepths(indentSubtree(rowsRef.current, rowIndex, ev.shiftKey)))
        focusCursor(row.id, start, end)
      }
    }

    const handleInputChange = (ev: ChangeEvent<HTMLTextAreaElement>, rowIndex: number) => {
      autoSize(ev.target)
      setGhostCopy(null)
      const row = rowsRef.current[rowIndex]
      const val = ev.target.value
      const isFormula = rowKind(row) === 'formula'
      const prevLen = isFormula ? parseDerivationRow(row.text).latex.length : row.text.length
      const caret = ev.target.selectionStart
      const delta = val.length - prevLen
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
      const detected = detectLatexCommand(val.slice(0, caret))
      if (detected) {
        setImeQuery({ rowId: row.id, start: detected.start, query: detected.query })
        setImeIndex(0)
        setImeAnchor(caretViewportRect(ev.target))
      } else {
        setImeQuery((cur) => (cur && cur.rowId === row.id ? null : cur))
      }
      const next = [...rowsRef.current]
      if (isFormula) {
        const data = parseDerivationRow(row.text)
        next[rowIndex] = { ...row, text: formatDerivationRow({ latex: val, note: data.note, done: data.done }) }
      } else {
        next[rowIndex] = { ...row, text: val }
      }
      commitTyping('latex:' + row.id, next)
    }

    const visibleIndices: number[] = []
    let hiddenAfterDepth = Infinity
    for (let idx = 0; idx < rows.length; idx++) {
      const row = rows[idx]
      if (row.depth > hiddenAfterDepth) continue
      hiddenAfterDepth = Infinity
      if (trunkOnly && row.depth > 0) {
        hiddenAfterDepth = 0
        continue
      }
      visibleIndices.push(idx)
      if (subtreeEnd(rows, idx) > idx + 1 && folded.has(row.id)) hiddenAfterDepth = row.depth
    }

    const rowNumbers = new Map<string, number>()
    let counter = 0
    for (const idx of visibleIndices) {
      const row = rows[idx]
      if (row.depth === 0 && rowKind(row) === 'formula' && row.text.trim()) {
        counter++
        rowNumbers.set(row.id, counter)
      }
    }

    const immediateChildren = (idx: number) => {
      const depth = rows[idx].depth
      let n = 0
      for (let j = idx + 1; j < rows.length && rows[j].depth > depth; j++) {
        if (rows[j].depth === depth + 1) n++
      }
      return n
    }

    const canUndo = pastRef.current.length > 0
    const canRedo = futureRef.current.length > 0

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

    const derivCheckKeyOf = (rowId: string, prevLatex: string, currLatex: string, m: 'one-sided' | 'two-sided') =>
      rowId + '\u0000' + prevLatex + '\u0000' + currLatex + '\u0000' + m

    const derivPrevLatexOf = (rowIndex: number) => {
      const prev = rows[rowIndex - 1]
      if (prev) {
        const prevLatex = parseDerivationRow(prev.text).latex.trim()
        if (rowKind(prev) === 'formula' && prevLatex) return prevLatex
      }
      for (let i = rowIndex - 1; i >= 0; i--) {
        if (rows[i].depth !== rows[rowIndex].depth || rowKind(rows[i]) !== 'formula') continue
        const latex = parseDerivationRow(rows[i].text).latex.trim()
        if (latex) return latex
      }
      return undefined
    }

    const derivStatusOf = (rowId: string, prevLatex: string | undefined, currLatex: string | undefined) => {
      if (!prevLatex || !currLatex) return null
      const key = derivCheckKeyOf(rowId, prevLatex, currLatex, mode)
      const cached = derivCheckCache.current.get(key)
      if (cached) return { key, result: cached }
      const result = checkDerivationEquivalence(prevLatex, currLatex, mode)
      derivCheckCache.current.set(key, result)
      return { key, result }
    }

    return (
      <div
        className={'dv-outliner' + (embedded ? ' is-embedded' : '')}
        ref={rootRef}
        tabIndex={-1}
        onDragOver={(ev) => ev.preventDefault()}
        onDrop={(ev) => ev.preventDefault()}
      >
        {embedded ? (
          <div className="dv-embed-head" onPointerDown={(ev) => ev.stopPropagation()}>
            <span className="dv-embed-title">自由推导块</span>
            <span className="wp-deriv-mode">
              <button
                type="button"
                className={mode === 'one-sided' ? 'is-on' : ''}
                onClick={() => onModeChange?.('one-sided')}
              >
                单边
              </button>
              <button
                type="button"
                className={mode === 'two-sided' ? 'is-on' : ''}
                onClick={() => onModeChange?.('two-sided')}
              >
                双边
              </button>
            </span>
            <DerivationToolbar
              trunkOnly={trunkOnly}
              onToggleTrunk={() => setTrunkOnly((v) => !v)}
              popoverKey={config.keys.popover}
              canUndo={canUndo}
              canRedo={canRedo}
              onUndo={undo}
              onRedo={redo}
              hint="单击项选中 · ( 加括号 · Alt+F 提公因式 · Alt+E 展开 · Alt+S 约分 · P 扩展算子 · 双击编辑"
            />
            <button
              type="button"
              className="dv-embed-exit"
              onClick={() => {
                const active = document.activeElement as HTMLElement | null
                if (active && active.closest('textarea, input') && rootRef.current?.contains(active)) active.blur()
                onCloseEmbedded?.()
              }}
            >
              退出推导块
            </button>
          </div>
        ) : (
          <DerivationToolbar
            trunkOnly={trunkOnly}
            onToggleTrunk={() => setTrunkOnly((v) => !v)}
            popoverKey={config.keys.popover}
            canUndo={canUndo}
            canRedo={canRedo}
            onUndo={undo}
            onRedo={redo}
          />
        )}

        {algebraNotice && (
          <div className="dv-algebra-notice" role="status">
            {algebraNotice}
          </div>
        )}

        {visibleIndices.map((rowIndex) => {
          const row = rows[rowIndex]
          const hasChildren = subtreeEnd(rows, rowIndex) > rowIndex + 1
          const isFolded = folded.has(row.id)
          const isActive = activeId === row.id
          const isSelected = selectedRowIds.includes(row.id)
          const kind = rowKind(row)
          const data = parseDerivationRow(row.text)
          const parsed = tokenizeLatexTerms(data.latex)
          const num = rowNumbers.get(row.id)
          const childCount = immediateChildren(rowIndex)
          const isNoteEditing = editingNoteId === row.id
          const hasGhost = !!ghostCopy && ghostCopy.rowId === row.id && !row.text.trim()
          const selectedHere = chipSel.rowId === row.id && chipSel.indices.length > 0
          const selectedPayload = selectedHere ? selectionPayload(row.id, chipSel.indices) : null
          const subFocus = !isActive ? currentSubFocus() : null
          const subFocusHere = subFocus && subFocus.rowId === row.id ? subFocus : null
          const subFocusExpr = subFocusHere ? subSelectedExpr(subFocusHere) : ''
          const prevDerivLatex = kind === 'formula' ? derivPrevLatexOf(rowIndex) : undefined
          const derivCheck = kind === 'formula' ? derivStatusOf(row.id, prevDerivLatex, data.latex.trim()) : null
          const derivIgnored = !!(derivCheck && ignoredChecks.has(derivCheck.key))
          const guardFactor = selectedPayload ? canFactorOut(selectedPayload.expr) : null
          const guardExpand = selectedPayload ? canExpandParens(selectedPayload.expr) : null
          const guardSimplify = selectedPayload ? canSimplifyOrCancel(selectedPayload.expr) : null

          // 折叠 / 仅看主干时，公式父行（含子推导）展示「首行 = 结论」。
          let collapsedLatex: string | undefined
          if (!isActive && kind === 'formula' && hasChildren && (isFolded || trunkOnly) && row.text.trim()) {
            const parentLatex = data.latex.trim()
            if (parentLatex) {
              const descendant: string[] = []
              for (let j = rowIndex + 1; j < rows.length && rows[j].depth > row.depth; j++) {
                const d = parseDerivationRow(rows[j].text).latex.trim()
                if (d) descendant.push(d)
              }
              if (descendant.length) collapsedLatex = buildCollapsedDerivationLatex(parentLatex, descendant)
            }
          }

          return (
            <div
              key={row.id}
              data-row-id={row.id}
              data-segment-id={segmentId}
              data-row-drop-index={row.line ?? rowIndex}
              data-row-text={row.text.trim()}
              className={
                'dv-row' +
                (isActive ? ' is-active' : '') +
                (isSelected ? ' is-selected' : '') +
                (isFolded ? ' is-folded' : '') +
                (flashRowId === row.id ? ' is-flashing' : '') +
                (rowDrop?.targetId === row.id ? ' row-drop-' + rowDrop.placement : '')
              }
              style={{ '--depth': Math.min(row.depth, 12) } as CSSProperties}
              onDragOver={(ev) => {
                if (rowDragRef.current) {
                  ev.preventDefault()
                  ev.dataTransfer.dropEffect = 'move'
                  const rect = ev.currentTarget.getBoundingClientRect()
                  const y = ev.clientY - rect.top
                  const placement = y < rect.height * 0.25 ? 'before' : y < rect.height * 0.75 ? 'child' : 'after'
                  setRowDrop(rowDragRef.current.sourceIdx === rowIndex ? null : { targetId: row.id, placement })
                  return
                }
              }}
              onDrop={(ev) => {
                ev.preventDefault()
                ev.stopPropagation()
                if (rowDragRef.current) {
                  const src = rowDragRef.current.sourceIdx
                  const list = rowsRef.current
                  const targetIdx = list.findIndex((r) => r.id === row.id)
                  if (targetIdx >= 0 && targetIdx !== src) {
                    const rect = ev.currentTarget.getBoundingClientRect()
                    const y = ev.clientY - rect.top
                    let placement: 'before' | 'after' | 'child' = y < rect.height * 0.25 ? 'before' : y < rect.height * 0.75 ? 'child' : 'after'
                    // 内嵌态：落到根行上时 before/after 强制转为 child，避免生成与根行同层的兄弟块。
                    if (embeddedRef.current && targetIdx === 0 && placement !== 'child') placement = 'child'
                    commit(moveSubtree(list, src, targetIdx, placement))
                    if (placement === 'child') {
                      setFolded((prev) => {
                        const next = new Set(prev)
                        next.delete(row.id)
                        return next
                      })
                    }
                  }
                  setRowDragging(false)
                  setRowDrop(null)
                  rowDragRef.current = null
                  return
                }
              }}
            >
              {row.depth > 0 && (
                <div className="dv-guides" aria-hidden="true">
                  {Array.from({ length: Math.min(row.depth, 12) }, (_, g) => (
                    <span key={g} className="dv-guide" style={{ left: g * 22 + 9 }} />
                  ))}
                </div>
              )}
              <div className="dv-gutter">
                {hasChildren ? (
                  <button
                    type="button"
                    className="dv-fold-btn"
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
                  <span className="dv-fold-spacer" />
                )}
                <button
                  type="button"
                  className={'dv-bullet' + (hasChildren && isFolded ? ' folded-dot' : '')}
                  tabIndex={-1}
                  aria-label="拖拽移动此块"
                  draggable
                  onDragStart={(ev) => {
                    if (embeddedRef.current && rowIndex === 0) {
                      ev.preventDefault()
                      return
                    }
                    rowDragRef.current = { sourceIdx: rowIndex }
                    ev.dataTransfer.setData('text/plain', row.text)
                    ev.dataTransfer.effectAllowed = 'move'
                    setRowDragging(true)
                  }}
                  onDragEnd={() => {
                    setRowDragging(false)
                    setRowDrop(null)
                    rowDragRef.current = null
                  }}
                  onClick={() => focusRow(row.id)}
                >
                  <i />
                </button>
              </div>

              <div className="dv-main">
                {isActive ? (
                  <>
                    <div className="dv-input-wrap">
                      <textarea
                        className="dv-input"
                        aria-label={'第 ' + (rowIndex + 1) + ' 个推导块'}
                        placeholder={hasGhost ? '' : rowIndex === 0 ? placeholder : '继续推导…'}
                        rows={1}
                        value={kind === 'formula' ? data.latex : row.text}
                        ref={(el) => {
                          if (el) {
                            textareaMap.current.set(row.id, el)
                            autoSize(el)
                          } else {
                            textareaMap.current.delete(row.id)
                          }
                        }}
                        onFocus={(ev) => autoSize(ev.target)}
                        onBlur={() => {
                          setGhostCopy((g) => (g?.rowId === row.id ? null : g))
                          setActiveId((curr) => (curr === row.id ? '' : curr))
                        }}
                        onChange={(ev) => handleInputChange(ev, rowIndex)}
                        onKeyDown={(ev) => handleSourceKeyDown(ev, rowIndex)}
                      />
                      {hasGhost && ghostCopy && (
                        <div className="dv-ghost-overlay" aria-hidden="true">
                          <span className="dv-ghost-text">{ghostCopy.latex}</span>
                          <kbd className="dv-ghost-kbd">Tab 补全</kbd>
                        </div>
                      )}
                    </div>
                    <div className="dv-preview">
                      {hasGhost && ghostCopy ? (
                        <div className="dv-ghost-preview" aria-hidden="true">
                          <PreviewMath math={ghostCopy.latex} />
                        </div>
                      ) : kind === 'formula' ? (
                        <PreviewMath math={data.latex} />
                      ) : row.text.trim() ? (
                        <InlineContent text={row.text} onConcept={onConcept} />
                      ) : null}
                    </div>
                  </>
                ) : (
                  <div
                    className={'dv-view' + (!row.text.trim() ? ' is-empty' : '')}
                    onPointerDown={(ev) => {
                      if (ev.button !== 0) return
                      const t = ev.target as HTMLElement
                      if (t.closest('.dv-bullet, button, a, input, textarea')) return
                      if (ev.shiftKey && kind === 'formula' && row.text.trim()) {
                        ev.preventDefault()
                        startMarquee(row.id, ev.clientX)
                        return
                      }
                      if (t.closest('.dv-chip')) return
                      if (!row.text.trim()) return
                      ev.stopPropagation()
                      selectRow(row.id, false)
                      selectDragRef.current = { anchorId: row.id }
                      document.body.style.userSelect = 'none'
                      const onMove = (mv: PointerEvent) => {
                        const el = document.elementFromPoint(mv.clientX, mv.clientY) as HTMLElement | null
                        const rid = el?.closest('.dv-row')?.getAttribute('data-row-id')
                        if (rid && rid !== row.id) extendSelection(selectDragRef.current?.anchorId ?? row.id, rid)
                      }
                      const onUp = () => {
                        selectDragRef.current = null
                        document.body.style.userSelect = ''
                        window.removeEventListener('pointermove', onMove)
                        window.removeEventListener('pointerup', onUp)
                      }
                      window.addEventListener('pointermove', onMove)
                      window.addEventListener('pointerup', onUp)
                    }}
                    onClick={(ev) => {
                      if ((ev.target as HTMLElement).closest('button, a, .dv-chip, input, textarea')) return
                      if (!row.text.trim()) {
                        focusRow(row.id)
                        return
                      }
                      ev.stopPropagation()
                      selectRow(row.id, false)
                    }}
                    onDoubleClick={(ev) => {
                      if ((ev.target as HTMLElement).closest('button, a, input, textarea')) return
                      focusRow(row.id)
                    }}
                  >
                    {!row.text.trim() ? (
                      <>
                        {dropCaret?.rowId === row.id && <span className="dv-drop-caret" aria-hidden="true" />}
                        <span className="dv-placeholder">{rowIndex === 0 ? placeholder : '↳ 中间步骤…'}</span>
                      </>
                    ) : kind === 'text' ? (
                      <InlineContent text={row.text} onConcept={onConcept} />
                    ) : collapsedLatex ? (
                      <span className="dv-formula dv-collapsed">
                        {row.depth > 0 && (
                          <span className="dv-connector" aria-hidden="true">
                            ↳
                          </span>
                        )}
                        <PreviewMath math={collapsedLatex} />
                      </span>
                    ) : (
                      <span className="dv-formula">
                        {row.depth > 0 && (
                          <span className="dv-connector" aria-hidden="true">
                            ↳
                          </span>
                        )}
                        {parsed.canTokenize && dropCaret?.rowId === row.id && dropCaret.slot === 0 && (
                          <span className="dv-drop-caret" aria-hidden="true" />
                        )}
                        {parsed.canTokenize
                          ? parsed.tokens.map((t, i) => (
                              <DerivationChip
                                key={t.id}
                                rowId={row.id}
                                token={t}
                                index={i}
                                latex={data.latex}
                                tokens={parsed.tokens}
                                chipSel={chipSel}
                                wrapperFocus={wrapperFocus}
                                fracFocus={fracFocus}
                                scriptFocus={scriptFocus}
                                bodyDrop={bodyDrop}
                                dropCaret={dropCaret}
                                fracDrop={fracDrop}
                                scriptDrop={scriptDrop}
                                suppressChipClickRef={suppressChipClickRef}
                                onSelectChip={selectChip}
                                onOpenShellEdit={openShellEdit}
                                onOpenFracEdit={openFracEdit}
                                onOpenScriptEdit={openScriptEdit}
                                onOpenFracSubEdit={openFracSubEdit}
                                onOpenScriptSubEdit={openScriptSubEdit}
                                onSetWrapperFocus={setWrapperFocus}
                                onSetFracFocus={setFracSubFocus}
                                onSetScriptFocus={setScriptSubFocus}
                                onStartChipDrag={startChipDrag}
                              />
                            ))
                          : (
                            <span className="dv-chip dv-chip-term">
                              <ChipMath math={data.latex} />
                            </span>
                          )}
                      </span>
                    )}
                    {num !== undefined && <span className="dv-num">({num})</span>}
                    {derivCheck && !derivIgnored && (
                      <button
                        type="button"
                        className={
                          'dv-equiv-badge is-' +
                          (derivCheck.result.status === 'equivalent'
                            ? 'eq'
                            : derivCheck.result.status === 'mismatch'
                              ? 'mismatch'
                              : 'skip')
                        }
                        title={
                          derivCheck.result.status === 'equivalent'
                            ? '与上一条公式等价'
                            : derivCheck.result.reason ??
                              (derivCheck.result.status === 'mismatch' ? '与上一条公式不等价' : '本步跳过校验')
                        }
                        onClick={(ev) => {
                          ev.stopPropagation()
                          if (derivCheck.result.status === 'equivalent') return
                          const detail = derivCheck.result.reason ??
                            (derivCheck.result.status === 'mismatch' ? '与上一条公式不等价。' : '本步已跳过校验。')
                          if (window.confirm(detail + '\n\n确定后将忽略当前这一条校验提示。')) {
                            setIgnoredChecks((prev) => {
                              const next = new Set(prev)
                              next.add(derivCheck.key)
                              return next
                            })
                          }
                        }}
                      >
                        {derivCheck.result.status === 'equivalent' ? '✓' : derivCheck.result.status === 'mismatch' ? '≠' : '?'}
                      </button>
                    )}
                    {data.done ? (
                      <button
                        type="button"
                        className="dv-done"
                        title="取消结论标记"
                        onClick={(ev) => {
                          ev.stopPropagation()
                          updateRowData(row.id, { latex: data.latex, note: data.note, done: false })
                        }}
                      >
                        ∎
                      </button>
                    ) : (
                      <button
                        type="button"
                        className="dv-mark-done"
                        title="标记结论"
                        onClick={(ev) => {
                          ev.stopPropagation()
                          toggleDone(row.id)
                        }}
                      >
                        ∎
                      </button>
                    )}
                    {isNoteEditing ? (
                      <input
                        className="dv-note-input"
                        autoFocus
                        value={data.note ?? ''}
                        placeholder="// 依据批注，支持 [[双链]]"
                        onChange={(ev) =>
                          applyRowDataTyping('note:' + row.id, row.id, {
                            latex: data.latex,
                            note: ev.target.value,
                            done: data.done,
                          })
                        }
                        onBlur={() => setEditingNoteId('')}
                        onKeyDown={(ev) => {
                          if (ev.key === 'Enter' || ev.key === 'Escape') {
                            ev.preventDefault()
                            ev.stopPropagation()
                            setEditingNoteId('')
                          }
                        }}
                      />
                    ) : data.note ? (
                      <span
                        className="dv-note"
                        title="点击编辑批注"
                        onClick={(ev) => {
                          ev.stopPropagation()
                          setEditingNoteId(row.id)
                        }}
                      >
                        <InlineContent text={data.note} onConcept={onConcept} />
                      </span>
                    ) : (
                      <button
                        type="button"
                        className="dv-note-btn"
                        title="添加依据批注"
                        onClick={(ev) => {
                          ev.stopPropagation()
                          setEditingNoteId(row.id)
                        }}
                      >
                        // 依据
                      </button>
                    )}
                    {selectedPayload && !isActive && (
                      <div className="dv-chip-bar" onClick={(ev) => ev.stopPropagation()}>
                        {config.keys.pack === '(' ? (
                          <button type="button" className="dv-chip-bar-btn dv-sym" onClick={() => wrapSelection(row.id, chipSel.indices)}>
                            <ChipMath math="\left(\cdot\right)" />
                          </button>
                        ) : chipSel.indices.length > 1 ? (
                          <button type="button" className="dv-chip-bar-btn" onClick={() => mergeSelection(row.id, chipSel.indices)}>
                            打包
                          </button>
                        ) : null}
                        <button
                          type="button"
                          className="dv-chip-bar-btn"
                          disabled={!guardFactor?.ok}
                          title={guardFactor && !guardFactor.ok ? guardFactor.reason : '提取公因式（Alt+F）'}
                          onClick={() => openFactorPromptForSelection(row.id, chipSel.indices)}
                        >
                          提因式
                        </button>
                        <button
                          type="button"
                          className="dv-chip-bar-btn"
                          disabled={!guardExpand?.ok}
                          title={guardExpand && !guardExpand.ok ? guardExpand.reason : '展开括号（Alt+E）'}
                          onClick={() => applyAlgebraSelection(row.id, chipSel.indices, 'expand')}
                        >
                          展开
                        </button>
                        <button
                          type="button"
                          className="dv-chip-bar-btn"
                          disabled={!guardSimplify?.ok}
                          title={guardSimplify && !guardSimplify.ok ? guardSimplify.reason : '约分化简（Alt+S）'}
                          onClick={() => applyAlgebraSelection(row.id, chipSel.indices, 'simplify')}
                        >
                          约分化简
                        </button>
                        <span className="dv-chip-bar-sep" aria-hidden="true" />
                        <button type="button" className="dv-chip-bar-btn" onClick={() => openExtMenuForSelection(row.id, chipSel.indices)}>
                          扩展
                        </button>
                      </div>
                    )}
                    {subFocusHere && !isActive && (
                      <div className="dv-chip-bar" onClick={(ev) => ev.stopPropagation()}>
                        <button type="button" className="dv-chip-bar-btn dv-sym" onClick={() => wrapSubSelection()}>
                          <ChipMath math="\left(\cdot\right)" />
                        </button>
                        <button
                          type="button"
                          className="dv-chip-bar-btn"
                          disabled={!canFactorOut(subFocusExpr).ok}
                          title={canFactorOut(subFocusExpr).ok ? '提取公因式（Alt+F）' : canFactorOut(subFocusExpr).reason}
                          onClick={() => openSubFactorPrompt()}
                        >
                          提因式
                        </button>
                        <button
                          type="button"
                          className="dv-chip-bar-btn"
                          disabled={!canExpandParens(subFocusExpr).ok}
                          title={canExpandParens(subFocusExpr).ok ? '展开括号（Alt+E）' : canExpandParens(subFocusExpr).reason}
                          onClick={() => applySubExpand()}
                        >
                          展开
                        </button>
                        <button
                          type="button"
                          className="dv-chip-bar-btn"
                          disabled={!canSimplifyOrCancel(subFocusExpr).ok}
                          title={canSimplifyOrCancel(subFocusExpr).ok ? '约分化简（Alt+S）' : canSimplifyOrCancel(subFocusExpr).reason}
                          onClick={() => openSubCancelPrompt()}
                        >
                          约分化简
                        </button>
                        <span className="dv-chip-bar-sep" aria-hidden="true" />
                        <button type="button" className="dv-chip-bar-btn" onClick={() => openSubExtMenu()}>
                          扩展
                        </button>
                      </div>
                    )}
                    {trunkOnly && hasChildren && childCount > 0 && (
                      <button
                        type="button"
                        className="dv-expand-pill"
                        onClick={(ev) => {
                          ev.stopPropagation()
                          setTrunkOnly(false)
                          setFolded((prev) => {
                            const next = new Set(prev)
                            next.delete(row.id)
                            return next
                          })
                        }}
                      >
                        ↳ 展开 {childCount} 步推导 ▾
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

                {/* 扩展算子菜单（仅在按扩展键后原地弹出） */}
                {extMenu && extMenu.rowId === row.id && (
                  <DerivationExtPopover
                    extMenu={extMenu}
                    config={config}
                    onApplyTemplate={extApplyTemplate}
                    onMerge={extMerge}
                    onWrap={extWrap}
                    onFactor={extFactor}
                    onExpand={extExpand}
                    onSimplify={extSimplify}
                    onSplit={extSplit}
                    onCopy={copyText}
                    onDelete={extDelete}
                  />
                )}

                {factorPrompt && factorPrompt.rowId === row.id && (
                  <div className="dv-factor-popover" onClick={(ev) => ev.stopPropagation()}>
                    <div className="dv-factor-title">提取公因式</div>
                    <div className="dv-factor-expr">
                      <PreviewMath math={factorPrompt.expr} />
                    </div>
                    <div className="dv-factor-form">
                      <input
                        autoFocus
                        value={factorPrompt.draft}
                        placeholder="输入公因数 c"
                        onChange={(ev) => setFactorPrompt({ ...factorPrompt, draft: ev.target.value })}
                        onKeyDown={(ev) => {
                          if (ev.key === 'Enter') {
                            ev.preventDefault()
                            ev.stopPropagation()
                            commitFactorPrompt()
                          } else if (ev.key === 'Escape') {
                            ev.preventDefault()
                            ev.stopPropagation()
                            setFactorPrompt(null)
                          }
                        }}
                      />
                      <button type="button" className="btn" onClick={commitFactorPrompt}>
                        确定
                      </button>
                      <button type="button" className="dv-text-btn" onClick={() => setFactorPrompt(null)}>
                        取消
                      </button>
                    </div>
                  </div>
                )}

                {cancelPrompt && cancelPrompt.rowId === row.id && (
                  <div className="dv-factor-popover" onClick={(ev) => ev.stopPropagation()}>
                    <div className="dv-factor-title">约分化简</div>
                    <div className="dv-factor-expr">
                      <PreviewMath math={cancelPrompt.expr} />
                    </div>
                    {cancelPrompt.options.length > 0 && (
                      <div className="dv-factor-chips">
                        {cancelPrompt.options.map((opt, idx) => (
                          <button
                            key={opt}
                            type="button"
                            className="dv-factor-chip"
                            title={idx === 0 ? '按默认最大公因式正好约掉' : '按此因子约分'}
                            onClick={() => commitCancelPrompt(opt)}
                          >
                            {idx === 0 ? `${opt}（全部）` : opt}
                          </button>
                        ))}
                      </div>
                    )}
                    <div className="dv-factor-form">
                      <input
                        autoFocus
                        value={cancelPrompt.draft}
                        placeholder="输入想约去的公因式"
                        onFocus={(ev) => ev.target.select()}
                        onChange={(ev) => setCancelPrompt({ ...cancelPrompt, draft: ev.target.value })}
                        onKeyDown={(ev) => {
                          if (ev.key === 'Enter') {
                            ev.preventDefault()
                            ev.stopPropagation()
                            commitCancelPrompt()
                          } else if (ev.key === 'Escape') {
                            ev.preventDefault()
                            ev.stopPropagation()
                            setCancelPrompt(null)
                          }
                        }}
                      />
                      <button type="button" className="btn" onClick={() => commitCancelPrompt()}>
                        确定
                      </button>
                      <button type="button" className="dv-text-btn" onClick={() => setCancelPrompt(null)}>
                        取消
                      </button>
                    </div>
                  </div>
                )}

                {/* 芯片 / 复杂符号就地微编辑 */}
                {chipEdit && chipEdit.rowId === row.id && (
                  <DerivationChipEditor
                    chipEdit={chipEdit}
                    setChipEdit={setChipEdit}
                    onInlineChange={applyInlineChipValue}
                    onSlotValues={applySlotValues}
                    onShellValues={applyWrapperShellValues}
                    onCommit={commitChipEdit}
                    onCancel={cancelChipEdit}
                  />
                )}
              </div>
            </div>
          )
        })}
        {imeQuery && imeCandidates.length > 0 && (
          <LatexImePopup
            anchor={imeAnchor}
            candidates={imeCandidates}
            activeIndex={imeIndex}
            onPick={(candidate) => {
              const idx = rowsRef.current.findIndex((r) => r.id === imeQuery.rowId)
              if (idx >= 0) applyImeCandidate(idx, candidate)
            }}
            onHover={setImeIndex}
          />
        )}
        {dragGhost &&
          createPortal(
            <div className="dv-drag-ghost" style={{ left: dragGhost.x + 12, top: dragGhost.y + 14 }}>
              <ChipMath math={dragGhost.raw} />
              {dragGhost.action && <span className="dv-drag-ghost-action">{dragGhost.action}</span>}
            </div>,
            document.body,
          )}
      </div>
    )
  },
)
