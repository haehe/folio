/**
 * 公式推导单项芯片与包裹型容器。
 *
 * 完整保留原有 DOM 结构与 class（`dv-chip` / `dv-wrapper` / `dv-wrapper-head` /
 * `dv-wrapper-body` / `dv-wrapper-tail` / `dv-inner-chip`）以及所有事件语义：
 * 选中、拖拽复制/移动、包裹壳下钻与内部项拖入。拖拽编排状态仍由
 * `DerivationOutliner` 持有，本组件只通过 props/refs 触发。
 */

import { Fragment } from 'react'
import type { TermToken, WrapperStructure } from './types'
import { ChipMath } from './helpers'
import type { DragState, WrapperFocusState } from './helpers'
import { insertTermIntoWrapperBody, mergeTokenRange, parseWrapperTerm, tokenizeLatexTerms } from './index'

export interface DerivationChipProps {
  rowId: string
  token: TermToken
  index: number
  latex: string
  tokens: TermToken[]
  chipSel: { rowId: string; indices: number[] }
  wrapperFocus: WrapperFocusState | null
  bodyDrop: { rowId: string; tokenIndex: number; slot: number } | null
  dropCaret: { rowId: string; slot: number } | null
  dragRef: { current: DragState | null }
  suppressChipClickRef: { current: boolean }
  marqueeRef: { current: { rowId: string; startX: number; moved: boolean } | null }
  onSelectChip: (rowId: string, tokenIndex: number, shift: boolean, kind: 'term' | 'op') => void
  onOpenShellEdit: (rowId: string, tokenIndex: number, wrapper: WrapperStructure) => void
  onWriteWrapperLatex: (
    rowId: string,
    tokenIndex: number,
    newWrapperLatex: string,
    typingKey: string,
    useTyping: boolean,
  ) => void
  onSetDragging: (value: boolean) => void
  onSetDropCaret: (value: { rowId: string; slot: number } | null) => void
  onSetBodyDrop: (value: { rowId: string; tokenIndex: number; slot: number } | null) => void
  onSetChipSel: (value: { rowId: string; indices: number[] }) => void
  onSetWrapperFocus: (value: WrapperFocusState | null) => void
}

export function DerivationChip({
  rowId,
  token: t,
  index: i,
  latex,
  tokens,
  chipSel,
  wrapperFocus,
  bodyDrop,
  dropCaret,
  dragRef,
  suppressChipClickRef,
  marqueeRef,
  onSelectChip,
  onOpenShellEdit,
  onWriteWrapperLatex,
  onSetDragging,
  onSetDropCaret,
  onSetBodyDrop,
  onSetChipSel,
  onSetWrapperFocus,
}: DerivationChipProps) {
  const selected = chipSel.rowId === rowId && chipSel.indices.includes(i)
  const wrapper = t.kind === 'term' ? parseWrapperTerm(t.raw) : null
  const wrapperBodyTokens = wrapper ? tokenizeLatexTerms(wrapper.bodyLatex).tokens : []
  const showWrapperParen =
    !!wrapper &&
    (wrapper.kind === 'deriv' ||
      wrapper.kind === 'pderiv' ||
      wrapperBodyTokens.some((x) => x.kind === 'op' && (x.raw === '+' || x.raw === '-')))
  const isDrilled = wrapperFocus?.rowId === rowId && wrapperFocus?.tokenIndex === i
  const shellActive = !!isDrilled && wrapperFocus?.part === 'shell'

  const focusShell = () =>
    onSetWrapperFocus({
      rowId,
      tokenIndex: i,
      part: 'shell',
      innerIndices: [],
      innerAnchor: -1,
      innerFocus: -1,
    })

  return (
    <Fragment>
      <span
        className={
          'dv-chip ' +
          (t.kind === 'op' ? 'dv-chip-op' : 'dv-chip-term') +
          (selected && !isDrilled ? ' is-selected' : '') +
          (isDrilled ? ' is-wrapper-focus' : '')
        }
        data-chip-kind={t.kind}
        data-idx={i}
        draggable={t.kind === 'term'}
        onClick={(ev) => {
          if (suppressChipClickRef.current) {
            suppressChipClickRef.current = false
            return
          }
          ev.stopPropagation()
          onSelectChip(rowId, i, ev.shiftKey, t.kind)
        }}
        onDragStart={(ev) => {
          if (ev.shiftKey || marqueeRef.current) {
            ev.preventDefault()
            return
          }
          const isMulti = chipSel.rowId === rowId && chipSel.indices.length > 1 && chipSel.indices.includes(i)
          if (isMulti) {
            const from = Math.min(...chipSel.indices)
            const to = Math.max(...chipSel.indices)
            const groupedRaw = mergeTokenRange(tokens, from, to)
            dragRef.current = {
              sourceRowId: rowId,
              sourceTokenIndex: from,
              raw: groupedRaw,
              sourceLatex: latex,
              isMultiCopy: true,
            }
            ev.dataTransfer.setData('text/plain', groupedRaw)
            ev.dataTransfer.effectAllowed = 'copy'
          } else {
            dragRef.current = {
              sourceRowId: rowId,
              sourceTokenIndex: i,
              raw: t.raw,
              sourceLatex: latex,
            }
            ev.dataTransfer.setData('text/plain', t.raw)
            ev.dataTransfer.effectAllowed = 'copyMove'
          }
          onSetDragging(true)
        }}
        onDragEnd={() => {
          onSetDragging(false)
          onSetDropCaret(null)
          onSetBodyDrop(null)
          dragRef.current = null
        }}
      >
        {wrapper ? (
          <span
            className={'dv-wrapper' + (bodyDrop?.rowId === rowId && bodyDrop?.tokenIndex === i ? ' is-wrapper-drop' : '')}
            onDragOver={(ev) => {
              if (!dragRef.current) return
              ev.preventDefault()
              ev.stopPropagation()
              ev.dataTransfer.dropEffect = 'copy'
              const chips = Array.from(ev.currentTarget.querySelectorAll<HTMLElement>('.dv-inner-chip'))
              let slot = wrapperBodyTokens.length
              for (let k = 0; k < chips.length; k++) {
                const rect = chips[k].getBoundingClientRect()
                if (ev.clientX < rect.left + rect.width / 2) {
                  slot = k
                  break
                }
              }
              onSetBodyDrop({ rowId, tokenIndex: i, slot })
            }}
            onDragLeave={(ev) => {
              if (ev.currentTarget.contains(ev.relatedTarget as Node)) return
              onSetBodyDrop(null)
            }}
            onDrop={(ev) => {
              if (!dragRef.current) return
              ev.preventDefault()
              ev.stopPropagation()
              const drag = dragRef.current
              const chips = Array.from(ev.currentTarget.querySelectorAll<HTMLElement>('.dv-inner-chip'))
              let slot = wrapperBodyTokens.length
              for (let k = 0; k < chips.length; k++) {
                const rect = chips[k].getBoundingClientRect()
                if (ev.clientX < rect.left + rect.width / 2) {
                  slot = k
                  break
                }
              }
              const newWrapper = insertTermIntoWrapperBody(wrapper.raw, drag.raw, slot)
              onWriteWrapperLatex(rowId, i, newWrapper, '', false)
              if (drag.isMultiCopy) onSetChipSel({ rowId: '', indices: [] })
              onSetBodyDrop(null)
              onSetDragging(false)
              onSetDropCaret(null)
            }}
          >
            <span
              className={'dv-wrapper-head' + (shellActive ? ' is-shell-active' : '')}
              onClick={(ev) => {
                if (wrapperFocus?.rowId === rowId && wrapperFocus?.tokenIndex === i) {
                  ev.stopPropagation()
                  focusShell()
                }
              }}
              onDoubleClick={(ev) => {
                ev.stopPropagation()
                focusShell()
                onOpenShellEdit(rowId, i, wrapper)
              }}
            >
              <ChipMath math={wrapper.headLatex} />
            </span>
            <span className="dv-wrapper-body">
              {showWrapperParen && <ChipMath math="(" />}
              {wrapperBodyTokens.map((bt, bi) => {
                const innerSelected =
                  wrapperFocus?.rowId === rowId &&
                  wrapperFocus?.tokenIndex === i &&
                  wrapperFocus?.part === 'inner' &&
                  wrapperFocus.innerIndices.includes(bi)
                return (
                  <Fragment key={bi}>
                    {bodyDrop?.rowId === rowId && bodyDrop?.tokenIndex === i && bodyDrop.slot === bi && (
                      <span className="dv-drop-caret" aria-hidden="true" />
                    )}
                    <span
                      data-inner-idx={bi}
                      className={
                        'dv-inner-chip ' +
                        (bt.kind === 'op' ? 'dv-chip-op' : 'dv-chip-term') +
                        (innerSelected ? ' is-inner-selected' : '')
                      }
                      onClick={(ev) => {
                        ev.stopPropagation()
                        onSetWrapperFocus({
                          rowId,
                          tokenIndex: i,
                          part: 'inner',
                          innerIndices: [bi],
                          innerAnchor: bt.kind === 'term' ? bi : -1,
                          innerFocus: bt.kind === 'term' ? bi : -1,
                        })
                      }}
                    >
                      <ChipMath math={bt.raw} />
                    </span>
                  </Fragment>
                )
              })}
              {bodyDrop?.rowId === rowId && bodyDrop?.tokenIndex === i && bodyDrop.slot === wrapperBodyTokens.length && (
                <span className="dv-drop-caret" aria-hidden="true" />
              )}
              {showWrapperParen && <ChipMath math=")" />}
            </span>
            {wrapper.tailLatex && (
              <span
                className={'dv-wrapper-tail' + (shellActive ? ' is-shell-active' : '')}
                onClick={(ev) => {
                  if (wrapperFocus?.rowId === rowId && wrapperFocus?.tokenIndex === i) {
                    ev.stopPropagation()
                    focusShell()
                  }
                }}
                onDoubleClick={(ev) => {
                  ev.stopPropagation()
                  focusShell()
                  onOpenShellEdit(rowId, i, wrapper)
                }}
              >
                <ChipMath math={wrapper.tailLatex} />
              </span>
            )}
          </span>
        ) : (
          <ChipMath math={t.raw} />
        )}
      </span>
      {dropCaret?.rowId === rowId && dropCaret.slot === i + 1 && <span className="dv-drop-caret" aria-hidden="true" />}
    </Fragment>
  )
}
