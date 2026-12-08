import { forwardRef, useCallback, useEffect, useImperativeHandle, useRef, useState } from 'react'
import type { KeyboardEvent as ReactKeyboardEvent } from 'react'
import { ChevronDown, ChevronRight } from 'lucide-react'
import { plugins, type RowRefResolution, DEFAULT_ROW_REF_CONTEXT_LINES } from '../core'
import {
  assignBodyLines,
  expandSnippet,
  indentSubtree,
  isInsideUnclosedDisplayMath,
  latexSnippets,
  mathEnvironment,
  moveSubtree,
  newRow,
  parseLogseqBlocks,
  serializeLogseqBlocks,
  subtreeEnd,
} from './outline'
import type { OutlineRow, TabStop } from './outline'
import { InlineContent, MarkdownContent, RowRefSubitem } from './MarkdownContent'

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

function autoSizeTextarea(el: HTMLTextAreaElement | null) {
  if (!el) return
  el.style.height = 'auto'
  el.style.height = Math.max(26, el.scrollHeight) + 'px'
}

/** 判断文本是否包含成对的 $…$ / $$…$$ 公式（用于区分“公式行”与普通文本行）。 */
function containsFormula(text: string): boolean {
  return text.trim() !== '' && /\$\$[\s\S]+\$\$|(?<!\\)\$(?:\\.|[^$\n])+?\$/.test(text)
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
  { initial, onChange, suggestions = [], onConcept, placeholder = '开始书写想法、大纲或公式…', segmentId, rowRefs = [], onOpenRowRef, onRemoveRowRef, flashLineIndex, rowRefContextLines = DEFAULT_ROW_REF_CONTEXT_LINES },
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
  const [rowDrop, setRowDrop] = useState<{ targetId: string; placement: 'before' | 'child' | 'after' } | null>(null)
  const [flashRowId, setFlashRowId] = useState<string>()

  const textareaMap = useRef(new Map<string, HTMLTextAreaElement>())
  const rootRef = useRef<HTMLDivElement>(null)
  const rowDragRef = useRef<{ sourceIdx: number } | null>(null)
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
  const pastRef = useRef<OutlineRow[][]>([])
  const futureRef = useRef<OutlineRow[][]>([])
  const typingRef = useRef<{ key: string; at: number } | null>(null)
  const selectDragRef = useRef<{ anchorId: string; startY: number; moved: boolean } | null>(null)
  const suppressClickRef = useRef(false)
  const focusRowIdRef = useRef('')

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
    void navigator.clipboard?.writeText(serializeLogseqBlocks(list.filter((r) => ids.has(r.id)))).catch(() => {})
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
  const matches = linkMatch
    ? [...new Set(suggestions)]
        .filter((item) => item.toLocaleLowerCase().includes(linkQuery.toLocaleLowerCase()))
        .slice(0, 6)
    : []

  const applySuggestion = (rowIndex: number, choice: string) => {
    const isWiki = linkMatch?.[1] !== undefined
    const from = cursor - linkQuery.length
    const to = isWiki && rows[rowIndex].text.slice(cursor, cursor + 2) === ']]' ? cursor + 2 : cursor
    replaceText(rowIndex, from, to, isWiki ? choice + ']]' : choice + ' ')
    setSuggestIdx(0)
  }

  const allSnippets = [...plugins.snippets(), ...latexSnippets]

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

    if (matches.length && (event.key === 'ArrowDown' || event.key === 'ArrowUp')) {
      event.preventDefault()
      setSuggestIdx((suggestIdx + (event.key === 'ArrowDown' ? 1 : matches.length - 1)) % matches.length)
      return
    }
    if (matches.length && !event.shiftKey && (event.key === 'Enter' || event.key === 'Tab')) {
      event.preventDefault()
      applySuggestion(rowIndex, matches[suggestIdx % matches.length])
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
        commit(indentSubtree(rows, rowIndex, event.shiftKey))
        focusRow(row.id, start, end)
      }
      return
    }

    if (event.key === 'Enter') {
      if (event.shiftKey || isInsideUnclosedDisplayMath(prefix)) return
      event.preventDefault()
      const next = [...rows]
      const created = newRow(row.text.slice(end), row.depth, row.marker || '- ')
      next[rowIndex] = { ...row, text: prefix }
      next.splice(rowIndex + 1, 0, created)
      commit(next)
      focusRow(created.id, 0)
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
        const row = rows[rowIndex]
        const hasChildren = subtreeEnd(rows, rowIndex) > rowIndex + 1
        const isFolded = folded.has(row.id)
        const isActive = activeId === row.id
        const isSelected = selectedRowIds.includes(row.id)
        const hasMath = row.text.includes('$')
        const customRenderer = !isActive && row.text.trim() ? plugins.renderers().find((r) => r.match(row.text)) : null
        const headingMatch = !isActive ? /^(#{1,6})\s+(.+)$/.exec(row.text) : null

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
              (isFolded ? ' is-folded' : '') +
              (flashRowId === row.id ? ' is-flashing' : '') +
              (rowDrop?.targetId === row.id ? ' row-drop-' + rowDrop.placement : '')
            }
            style={{ '--depth': Math.min(row.depth, 12) } as React.CSSProperties}
            onDragOver={(ev) => {
              if (!rowDragRef.current) return
              ev.preventDefault()
              ev.dataTransfer.dropEffect = 'move'
              const rect = ev.currentTarget.getBoundingClientRect()
              const y = ev.clientY - rect.top
              const placement = y < rect.height * 0.25 ? 'before' : y < rect.height * 0.75 ? 'child' : 'after'
              setRowDrop(rowDragRef.current.sourceIdx === rowIndex ? null : { targetId: row.id, placement })
            }}
            onDrop={(ev) => {
              if (!rowDragRef.current) return
              ev.preventDefault()
              ev.stopPropagation()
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
                onClick={(ev) => {
                  if (ev.shiftKey) selectRow(row.id, true)
                  else focusRow(row.id, row.text.length)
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
                      commitTyping(row.id, next)
                      setCursor(caret)
                      setSuggestIdx(0)
                    }}
                    onKeyDown={(ev) => handleKeyDown(ev, rowIndex)}
                  />
                  {matches.length > 0 && (
                    <div className="en-complete wp-complete" role="listbox" aria-label="概念联想">
                      {matches.map((choice, idx) => (
                        <button
                          key={choice}
                          role="option"
                          aria-selected={idx === suggestIdx % matches.length}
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
                      <MarkdownContent text={row.text} onConcept={onConcept} />
                    </div>
                  )}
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
                    focusRow(row.id, row.text.length)
                  }}
                >
                  {!row.text.trim() ? (
                    <span className="wp-placeholder">{rowIndex === 0 ? placeholder : '点击书写…'}</span>
                  ) : customRenderer ? (
                    <CustomExtensionBlock text={row.text} render={customRenderer.render} />
                  ) : headingMatch ? (
                    <div className={'wp-md-heading h' + headingMatch[1].length}>
                      <InlineContent text={headingMatch[2]} onConcept={onConcept} />
                    </div>
                  ) : row.text.includes('\n') ? (
                    <MarkdownContent text={row.text} onConcept={onConcept} />
                  ) : (
                    <InlineContent text={row.text} onConcept={onConcept} />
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
            </div>
          </div>
        )
      })}
    </div>
  )
})
