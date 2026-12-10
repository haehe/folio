/**
 * 公式推导单项芯片与包裹型容器。
 *
 * 保留原有 DOM 结构与 class（`dv-chip` / `dv-wrapper` / `dv-wrapper-head` /
 * `dv-wrapper-body` / `dv-wrapper-tail` / `dv-inner-chip`）以及所有事件语义：
 * 选中、Pointer 拖拽复制/移动、包裹壳下钻与内部项拖入。
 *
 * 拖拽已从 HTML5 `draggable` 全面切换为 Pointer 事件状态机（见 `./pointerDrag.ts`）：
 * 芯片 / 分式子项 / 角标子项只发出起拖意图（`onStartChipDrag`），落点判定与执行由
 * `DerivationOutliner` 持有。
 *
 * v0.3.0 体验升级：
 * - 分式分数线独立热区 `.dv-frac-bar-hit`（单击选中整个分式、双击就地编辑、拖拽整块）；
 * - 分子/分母子项与普通芯片统一：单击/Shift 多选、双击编辑、操作胶囊、全套快捷键；
 * - 角标项 `.dv-script-chip`（`base_sub^sup`）采用与分式一致的点击/编辑/拖入/移出逻辑。
 */

import { Fragment } from 'react'
import type { PointerEvent as ReactPointerEvent } from 'react'
import type { TermToken, WrapperStructure } from './types'
import { ChipMath } from './helpers'
import type { FracFocusState, ScriptFocusState, WrapperFocusState } from './helpers'
import { mergeTokenRange, parseScriptTerm, parseWrapperTerm, splitFrac, tokenizeLatexTerms } from './index'

/** 芯片起拖来源描述（供 `DerivationOutliner` 组装 `DragState`）。 */
export interface ChipDragSource {
  rowId: string
  tokenIndex: number
  raw: string
  sourceLatex: string
  isMultiCopy?: boolean
  fracPart?: 'num' | 'den'
  fracSubTokenIndex?: number
  scriptPart?: 'sup' | 'sub'
  scriptSubTokenIndex?: number
}

export interface DerivationChipProps {
  rowId: string
  token: TermToken
  index: number
  latex: string
  tokens: TermToken[]
  chipSel: { rowId: string; indices: number[] }
  wrapperFocus: WrapperFocusState | null
  fracFocus: FracFocusState | null
  scriptFocus: ScriptFocusState | null
  bodyDrop: { rowId: string; tokenIndex: number; slot: number } | null
  dropCaret: { rowId: string; slot: number } | null
  fracDrop: { rowId: string; tokenIndex: number; part: 'num' | 'den'; slot: number } | null
  scriptDrop: { rowId: string; tokenIndex: number; part: 'sup' | 'sub'; slot: number } | null
  suppressChipClickRef: { current: boolean }
  onSelectChip: (rowId: string, tokenIndex: number, shift: boolean, kind: 'term' | 'op') => void
  onOpenShellEdit: (rowId: string, tokenIndex: number, wrapper: WrapperStructure) => void
  onOpenFracEdit: (rowId: string, tokenIndex: number) => void
  onOpenScriptEdit: (rowId: string, tokenIndex: number) => void
  onOpenFracSubEdit: (rowId: string, tokenIndex: number, part: 'num' | 'den', from: number, to: number) => void
  onOpenScriptSubEdit: (rowId: string, tokenIndex: number, part: 'sup' | 'sub', from: number, to: number) => void
  onSetWrapperFocus: (value: WrapperFocusState | null) => void
  onSetFracFocus: (value: FracFocusState | null) => void
  onSetScriptFocus: (value: ScriptFocusState | null) => void
  onStartChipDrag: (ev: ReactPointerEvent, source: ChipDragSource) => void
}

/** 判定起拖指针事件是否符合条件（仅左键、非框选、未点中交互控件）。 */
function canStartDrag(ev: ReactPointerEvent): boolean {
  if (ev.button !== 0) return false
  if (ev.shiftKey) return false
  const target = ev.target as HTMLElement | null
  if (target && target.closest && target.closest('button, a, input, textarea')) return false
  return true
}

function expandInnerSelection(indices: number[], focusIndex: number): number[] {
  if (!indices.length) return [focusIndex]
  const anchor = indices[0] ?? focusIndex
  const start = Math.min(anchor, focusIndex)
  const end = Math.max(anchor, focusIndex)
  return Array.from({ length: end - start + 1 }, (_, offset) => start + offset)
}

export function DerivationChip({
  rowId,
  token: t,
  index: i,
  latex,
  tokens,
  chipSel,
  wrapperFocus,
  fracFocus,
  scriptFocus,
  bodyDrop,
  dropCaret,
  fracDrop,
  scriptDrop,
  suppressChipClickRef,
  onSelectChip,
  onOpenShellEdit,
  onOpenFracEdit,
  onOpenScriptEdit,
  onOpenFracSubEdit,
  onOpenScriptSubEdit,
  onSetWrapperFocus,
  onSetFracFocus,
  onSetScriptFocus,
  onStartChipDrag,
}: DerivationChipProps) {
  const selected = chipSel.rowId === rowId && chipSel.indices.includes(i)
  const wrapper = t.kind === 'term' ? parseWrapperTerm(t.raw) : null
  const fracPair = t.kind === 'term' && !wrapper ? splitFrac(t.raw) : null
  const script = t.kind === 'term' && !wrapper && !fracPair ? parseScriptTerm(t.raw) : null
  const fracNumTokens = fracPair ? tokenizeLatexTerms(fracPair[0]).tokens : []
  const fracDenTokens = fracPair ? tokenizeLatexTerms(fracPair[1]).tokens : []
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

  const fracPartSelected = (part: 'num' | 'den', bi: number) =>
    fracFocus?.rowId === rowId && fracFocus?.tokenIndex === i && fracFocus?.part === part && fracFocus.indices.includes(bi)

  const scriptPartSelected = (part: 'sup' | 'sub', bi: number) =>
    scriptFocus?.rowId === rowId && scriptFocus?.tokenIndex === i && scriptFocus?.part === part && scriptFocus.indices.includes(bi)

  const startTermDrag = (ev: ReactPointerEvent) => {
    if (!canStartDrag(ev)) return
    // 多选打包：整段复制（源项不删除）。
    const isMulti = chipSel.rowId === rowId && chipSel.indices.length > 1 && chipSel.indices.includes(i)
    if (isMulti) {
      const from = Math.min(...chipSel.indices)
      const to = Math.max(...chipSel.indices)
      onStartChipDrag(ev, {
        rowId,
        tokenIndex: from,
        raw: mergeTokenRange(tokens, from, to),
        sourceLatex: latex,
        isMultiCopy: true,
      })
      return
    }
    onStartChipDrag(ev, { rowId, tokenIndex: i, raw: t.raw, sourceLatex: latex })
  }

  const startFracSubDrag = (ev: ReactPointerEvent, part: 'num' | 'den', bi: number, raw: string) => {
    if (!canStartDrag(ev)) return
    onStartChipDrag(ev, {
      rowId,
      tokenIndex: i,
      raw,
      sourceLatex: latex,
      fracPart: part,
      fracSubTokenIndex: bi,
    })
  }

  const startScriptSubDrag = (ev: ReactPointerEvent, part: 'sup' | 'sub', bi: number, raw: string) => {
    if (!canStartDrag(ev)) return
    onStartChipDrag(ev, {
      rowId,
      tokenIndex: i,
      raw,
      sourceLatex: latex,
      scriptPart: part,
      scriptSubTokenIndex: bi,
    })
  }

  const renderFracPart = (part: 'num' | 'den', partTokens: TermToken[]) => {
    const isDrop = fracDrop?.rowId === rowId && fracDrop?.tokenIndex === i && fracDrop.part === part
    return (
      <span
        className={'dv-frac-part' + (isDrop ? ' is-frac-drop' : '')}
        data-frac-target={part}
        data-row-id={rowId}
        data-token-index={i}
      >
        {partTokens.map((pt, bi) => (
          <Fragment key={part + bi}>
            {isDrop && fracDrop.slot === bi && <span className="dv-drop-caret" aria-hidden="true" />}
            <span
              data-frac-part={part}
              data-frac-idx={bi}
              className={
                'dv-inner-chip dv-frac-sub ' +
                (pt.kind === 'op' ? 'dv-chip-op' : 'dv-chip-term') +
                (fracPartSelected(part, bi) ? ' is-inner-selected' : '')
              }
              onClick={(ev) => {
                ev.stopPropagation()
                const current = fracPartSelected(part, bi)
                if (current && !ev.shiftKey) {
                  onSetFracFocus(null)
                  return
                }
                const samePart =
                  fracFocus?.rowId === rowId && fracFocus?.tokenIndex === i && fracFocus?.part === part
                onSetScriptFocus(null)
                onSetFracFocus({
                  rowId,
                  tokenIndex: i,
                  part,
                  indices: ev.shiftKey && samePart ? expandInnerSelection(fracFocus.indices, bi) : [bi],
                })
              }}
              onDoubleClick={(ev) => {
                ev.stopPropagation()
                if (pt.kind !== 'term') return
                onOpenFracSubEdit(rowId, i, part, bi, bi)
              }}
              onPointerDown={(ev) => {
                ev.stopPropagation()
                if (pt.kind === 'term') startFracSubDrag(ev, part, bi, pt.raw)
              }}
            >
              <ChipMath math={pt.raw} />
            </span>
          </Fragment>
        ))}
        {isDrop && fracDrop.slot === partTokens.length && <span className="dv-drop-caret" aria-hidden="true" />}
      </span>
    )
  }

  const renderScriptPart = (part: 'sup' | 'sub', body: string) => {
    const partTokens = tokenizeLatexTerms(body).tokens
    const isDrop = scriptDrop?.rowId === rowId && scriptDrop?.tokenIndex === i && scriptDrop.part === part
    return (
      <span
        className={'dv-script-part is-' + part + (isDrop ? ' is-script-drop' : '')}
        data-script-target={part}
        data-row-id={rowId}
        data-token-index={i}
      >
        {partTokens.map((pt, bi) => (
          <Fragment key={part + bi}>
            {isDrop && scriptDrop.slot === bi && <span className="dv-drop-caret" aria-hidden="true" />}
            <span
              data-script-part={part}
              data-script-idx={bi}
              className={
                'dv-inner-chip dv-script-sub ' +
                (pt.kind === 'op' ? 'dv-chip-op' : 'dv-chip-term') +
                (scriptPartSelected(part, bi) ? ' is-inner-selected' : '')
              }
              onClick={(ev) => {
                ev.stopPropagation()
                const current = scriptPartSelected(part, bi)
                if (current && !ev.shiftKey) {
                  onSetScriptFocus(null)
                  return
                }
                const samePart =
                  scriptFocus?.rowId === rowId && scriptFocus?.tokenIndex === i && scriptFocus?.part === part
                onSetFracFocus(null)
                onSetScriptFocus({
                  rowId,
                  tokenIndex: i,
                  part,
                  indices: ev.shiftKey && samePart ? expandInnerSelection(scriptFocus.indices, bi) : [bi],
                })
              }}
              onDoubleClick={(ev) => {
                ev.stopPropagation()
                if (pt.kind !== 'term') return
                onOpenScriptSubEdit(rowId, i, part, bi, bi)
              }}
              onPointerDown={(ev) => {
                ev.stopPropagation()
                if (pt.kind === 'term') startScriptSubDrag(ev, part, bi, pt.raw)
              }}
            >
              <ChipMath math={pt.raw} />
            </span>
          </Fragment>
        ))}
        {isDrop && scriptDrop.slot === partTokens.length && <span className="dv-drop-caret" aria-hidden="true" />}
      </span>
    )
  }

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
        onClick={(ev) => {
          if (suppressChipClickRef.current) {
            suppressChipClickRef.current = false
            return
          }
          ev.stopPropagation()
          onSelectChip(rowId, i, ev.shiftKey, t.kind)
        }}
        onPointerDown={(ev) => {
          if (t.kind === 'term') startTermDrag(ev)
        }}
      >
        {wrapper ? (
          <span
            className={'dv-wrapper' + (bodyDrop?.rowId === rowId && bodyDrop?.tokenIndex === i ? ' is-wrapper-drop' : '')}
            data-row-id={rowId}
            data-token-index={i}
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
        ) : fracPair ? (
          <span className="dv-frac-stack">
            {renderFracPart('num', fracNumTokens)}
            <span
              className="dv-frac-bar-hit"
              onClick={(ev) => {
                ev.stopPropagation()
                onSetWrapperFocus(null)
                onSetFracFocus(null)
                onSetScriptFocus(null)
                onSelectChip(rowId, i, ev.shiftKey, 'term')
              }}
              onDoubleClick={(ev) => {
                ev.stopPropagation()
                onOpenFracEdit(rowId, i)
              }}
              onPointerDown={(ev) => {
                ev.stopPropagation()
                startTermDrag(ev)
              }}
            >
              <span className="dv-frac-bar" aria-hidden="true" />
            </span>
            {renderFracPart('den', fracDenTokens)}
          </span>
        ) : script ? (
          <span className="dv-script-chip" data-row-id={rowId} data-token-index={i}>
            <span
              className="dv-script-base"
              onClick={(ev) => {
                ev.stopPropagation()
                onSetWrapperFocus(null)
                onSetFracFocus(null)
                onSetScriptFocus(null)
                onSelectChip(rowId, i, ev.shiftKey, 'term')
              }}
              onDoubleClick={(ev) => {
                ev.stopPropagation()
                onOpenScriptEdit(rowId, i)
              }}
              onPointerDown={(ev) => {
                ev.stopPropagation()
                startTermDrag(ev)
              }}
            >
              <ChipMath math={script.base} />
            </span>
            {(script.sub || script.sup) && (
              <span className="dv-script-scripts">
                {script.sup && renderScriptPart('sup', script.sup)}
                {script.sub && renderScriptPart('sub', script.sub)}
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
