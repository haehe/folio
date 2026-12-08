import { forwardRef, useCallback, useEffect, useImperativeHandle, useRef, useState } from 'react'
import type { ChangeEvent, CSSProperties, KeyboardEvent as ReactKeyboardEvent } from 'react'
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
import {
  applyBinaryOpAfterTerm,
  applyMathOperatorToTerm,
  applyOperatorTemplate,
  buildCollapsedDerivationLatex,
  buildContinuationLatex,
  deleteTokenRange,
  formatDerivationRow,
  insertTermIntoLatex,
  isCrossEqualsDrop,
  mergeTokenRange,
  moveTermInLatex,
  parseComplexSlots,
  parseDerivationRow,
  parseWrapperTerm,
  rebuildComplexSlots,
  rebuildWrapperTerm,
  replaceOperatorAt,
  replaceTokenRange,
  splitTermToken,
  stepTermSelection,
  tokenizeLatexTerms,
  unwrapWrapperTerm,
} from './derivation'
import type { DerivationRowData, MathOpKind, WrapperStructure } from './derivation'
import { loadConfig, onConfigChange } from './derivationConfig'
import type { DerivationConfig } from './derivationConfig'
import { autoSize, ChipMath, computeSlot, PreviewMath, rowKind } from './derivation/helpers'
import type { ChipEditState, DragState, ExtMenuState, WrapperFocusState } from './derivation/helpers'
import { DerivationToolbar } from './derivation/DerivationToolbar'
import { DerivationChip } from './derivation/DerivationChip'
import { DerivationChipEditor, DerivationExtPopover } from './derivation/DerivationOverlays'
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
}

export const DerivationOutliner = forwardRef<LogseqOutlinerHandle, DerivationOutlinerProps>(
  function DerivationOutliner(
    { initial, onChange, suggestions = [], onConcept, placeholder = '输入公式推导，如 a + b = c…', segmentId, rowRefs = [], onOpenRowRef, onRemoveRowRef, flashLineIndex, rowRefContextLines = DEFAULT_ROW_REF_CONTEXT_LINES },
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
    const [rowDragging, setRowDragging] = useState(false)
    const [rowDrop, setRowDrop] = useState<{ targetId: string; placement: 'before' | 'child' | 'after' } | null>(null)
    const [flashRowId, setFlashRowId] = useState<string>()
    const [extMenu, setExtMenu] = useState<ExtMenuState | null>(null)
    const [chipEdit, setChipEdit] = useState<ChipEditState | null>(null)
    const [wrapperFocus, setWrapperFocus] = useState<WrapperFocusState | null>(null)
    const [ghostCopy, setGhostCopy] = useState<{ rowId: string; latex: string } | null>(null)
    const [config, setConfig] = useState<DerivationConfig>(() => loadConfig())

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
    const rowDragRef = useRef<{ sourceIdx: number } | null>(null)
    const selectDragRef = useRef<{ anchorId: string } | null>(null)
    const rootRef = useRef<HTMLDivElement>(null)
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
            const added = newRow('', 0, '- ')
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
        const added = newRow(text, depth, '- ')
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
      setGhostCopy(null)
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

    const getWrapperAt = (rowId: string, tokenIndex: number): WrapperStructure | null => {
      const row = rowsRef.current.find((r) => r.id === rowId)
      if (!row) return null
      const parsed = tokenizeLatexTerms(parseDerivationRow(row.text).latex)
      const raw = parsed.tokens[tokenIndex]?.raw
      return raw ? parseWrapperTerm(raw) : null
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
      const from = chipEdit.mode === 'wrapper-shell' ? chipEdit.wrapperTokenIndex : chipEdit.from
      setChipEdit(null)
      setExtMenu(null)
      setWrapperFocus(null)
      setChipSel({ rowId, indices: [from] })
    }

    const cancelChipEdit = () => {
      if (!chipEdit) return
      const rowId = chipEdit.rowId
      const from = chipEdit.mode === 'wrapper-shell' ? chipEdit.wrapperTokenIndex : chipEdit.from
      const isWrapperInner = (chipEdit.mode === 'inline' || chipEdit.mode === 'slot') && chipEdit.scope === 'wrapper'
      if (isWrapperInner) {
        writeWrapperLatex(rowId, chipEdit.wrapperTokenIndex, rebuildWrapperTerm(chipEdit.wrapper, chipEdit.snapshot), '', false)
      } else {
        const row = rowsRef.current.find((r) => r.id === rowId)
        if (row) {
          const data = parseDerivationRow(row.text)
          updateRowData(rowId, { latex: chipEdit.snapshot, note: data.note, done: data.done })
        }
      }
      setChipEdit(null)
      setChipSel({ rowId, indices: [from] })
    }

    const applyInlineChipValue = (value: string) => {
      if (!chipEdit || chipEdit.mode !== 'inline') return
      if (chipEdit.scope === 'row') {
        const row = rowsRef.current.find((r) => r.id === chipEdit.rowId)
        const data = row ? parseDerivationRow(row.text) : { note: undefined, done: false }
        const newLatex = replaceTokenRange(chipEdit.snapshot, chipEdit.from, chipEdit.to, value)
        applyRowDataTyping('chip-inline:' + chipEdit.rowId, chipEdit.rowId, { latex: newLatex, note: data.note, done: data.done })
      } else {
        const newBody = replaceTokenRange(chipEdit.snapshot, chipEdit.from, chipEdit.to, value)
        writeWrapperLatex(chipEdit.rowId, chipEdit.wrapperTokenIndex, rebuildWrapperTerm(chipEdit.wrapper, newBody), 'chip-inline:' + chipEdit.rowId, true)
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
      } else {
        const newBody = replaceTokenRange(chipEdit.snapshot, chipEdit.from, chipEdit.to, rebuilt)
        writeWrapperLatex(chipEdit.rowId, chipEdit.wrapperTokenIndex, rebuildWrapperTerm(chipEdit.wrapper, newBody), 'chip-slot:' + chipEdit.rowId, true)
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
      setGhostCopy(null)
      if (shift && selectedId) {
        extendSelection(selectedId, rowId)
      } else {
        setSelectedId(rowId)
        setSelectedRowIds([rowId])
      }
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
      void navigator.clipboard?.writeText(serializeLogseqBlocks(list.filter((r) => ids.has(r.id)))).catch(() => {})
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
      void navigator.clipboard?.writeText(raw).catch(() => {})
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

    // 捕获阶段拦截：撤销重做、删除、直接输入运算符、扩展算子菜单。
    useEffect(() => {
      const onKey = (ev: KeyboardEvent) => {
        const el = document.activeElement as HTMLElement | null
        if (el && el.closest('textarea, input, select, [contenteditable="true"]')) return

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

            const key = ev.key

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
      if (!chipSel.indices.length && !selectedRowIds.length && !extMenu) return
      const onDown = (ev: PointerEvent) => {
        if (rootRef.current && !rootRef.current.contains(ev.target as Node)) {
          setChipSel({ rowId: '', indices: [] })
          setSelectedId('')
          setSelectedRowIds([])
          setExtMenu(null)
          setChipEdit(null)
          setWrapperFocus(null)
          setGhostCopy(null)
        }
      }
      document.addEventListener('pointerdown', onDown)
      return () => document.removeEventListener('pointerdown', onDown)
    }, [chipSel.indices.length, selectedRowIds.length, extMenu])

    // 行选中态键盘：Tab 缩进 / Space 折叠 / Ctrl+Enter 续推 / Enter 新建行 / 编辑键进源码。
    useEffect(() => {
      if (!selectedId) return
      const onKey = (ev: KeyboardEvent) => {
        const el = document.activeElement as HTMLElement | null
        if (el && el.closest('textarea, input, select, [contenteditable="true"]')) return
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
          continueStep(selectedId)
          return
        }
        if (ev.key === 'Enter' && !ev.shiftKey && !ev.altKey) {
          ev.preventDefault()
          const prevLatex = rowKind(row) === 'formula' ? parseDerivationRow(row.text).latex.trim() : ''
          const added = newRow('', row.depth, row.marker || '- ')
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
    }, [selectedId, commit, continueStep, focusRow])

    const allSnippets = [...plugins.snippets(), ...latexSnippets]

    const handleSourceKeyDown = (ev: ReactKeyboardEvent<HTMLTextAreaElement>, rowIndex: number) => {
      if (ev.nativeEvent.isComposing || ev.keyCode === 229) return
      if (ev.key === 'Escape') {
        ev.preventDefault()
        setGhostCopy(null)
        setActiveId('')
        return
      }
      if (ev.key === 'Enter' && !ev.shiftKey && !ev.ctrlKey && !ev.metaKey && !ev.altKey) {
        ev.preventDefault()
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
        commit(indentSubtree(rowsRef.current, rowIndex, ev.shiftKey))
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

    return (
      <div
        className="dv-outliner"
        ref={rootRef}
        onDragOver={(ev) => ev.preventDefault()}
        onDrop={(ev) => {
          ev.preventDefault()
          if (ev.target !== ev.currentTarget) return
          const drag = dragRef.current
          if (!drag) return
          const added = newRow(formatDerivationRow({ latex: drag.raw.trim() }), 0, '- ')
          commit([...rowsRef.current, added])
          if (drag.isMultiCopy) setChipSel({ rowId: '', indices: [] })
          setDragging(false)
          setDropCaret(null)
        }}
      >
        <DerivationToolbar
          trunkOnly={trunkOnly}
          onToggleTrunk={() => setTrunkOnly((v) => !v)}
          popoverKey={config.keys.popover}
          canUndo={canUndo}
          canRedo={canRedo}
          onUndo={undo}
          onRedo={redo}
        />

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
                if (dragRef.current) {
                  ev.preventDefault()
                  ev.dataTransfer.dropEffect =
                    dragRef.current.isMultiCopy || dragRef.current.sourceRowId !== row.id ? 'copy' : 'move'
                  setDropCaret({ rowId: row.id, slot: computeSlot(ev.currentTarget, data.latex, ev.clientX) })
                  return
                }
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
                if (dragRef.current) {
                  const drag = dragRef.current
                  const slot = computeSlot(ev.currentTarget, data.latex, ev.clientX)
                  let nextLatex: string
                  if (drag.sourceRowId === row.id && !drag.isMultiCopy) {
                    nextLatex = moveTermInLatex(data.latex, drag.sourceTokenIndex, slot)
                  } else {
                    const flip = ev.altKey && isCrossEqualsDrop(drag.sourceLatex, drag.sourceTokenIndex, data.latex, slot)
                    nextLatex = insertTermIntoLatex(data.latex, drag.raw, slot, { flipSign: flip })
                  }
                  updateRowData(row.id, { latex: nextLatex, note: data.note, done: data.done })
                  if (drag.isMultiCopy) setChipSel({ rowId: '', indices: [] })
                  setDropCaret(null)
                  setDragging(false)
                  return
                }
                if (rowDragRef.current) {
                  const src = rowDragRef.current.sourceIdx
                  const list = rowsRef.current
                  const targetIdx = list.findIndex((r) => r.id === row.id)
                  if (targetIdx >= 0 && targetIdx !== src) {
                    const rect = ev.currentTarget.getBoundingClientRect()
                    const y = ev.clientY - rect.top
                    const placement = y < rect.height * 0.25 ? 'before' : y < rect.height * 0.75 ? 'child' : 'after'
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
                      if (kind !== 'formula' || !row.text.trim()) return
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
                      if (kind === 'text') {
                        focusRow(row.id)
                      }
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
                                bodyDrop={bodyDrop}
                                dropCaret={dropCaret}
                                dragRef={dragRef}
                                suppressChipClickRef={suppressChipClickRef}
                                marqueeRef={marqueeRef}
                                onSelectChip={selectChip}
                                onOpenShellEdit={openShellEdit}
                                onWriteWrapperLatex={writeWrapperLatex}
                                onSetDragging={setDragging}
                                onSetDropCaret={setDropCaret}
                                onSetBodyDrop={setBodyDrop}
                                onSetChipSel={setChipSel}
                                onSetWrapperFocus={setWrapperFocus}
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
                    onApplyTemplate={applyTemplate}
                    onMerge={mergeSelection}
                    onSplit={splitSelection}
                    onCopy={copyText}
                    onDelete={deleteSelection}
                  />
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
      </div>
    )
  },
)
