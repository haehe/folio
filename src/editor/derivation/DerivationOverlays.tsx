/**
 * 公式推导浮层：扩展算子菜单（`dv-ext-popover`）与芯片 / 槽位 / 外壳微编辑（`dv-chip-editor`）。
 *
 * 纯展示组件，完整保留原有 DOM 结构与 class；所有写回通过 props 回调交给
 * `DerivationOutliner` 处理。
 */

import { Copy, Trash2 } from 'lucide-react'
import type { DerivationConfig } from '../derivationConfig'
import type { ChipEditState, ExtMenuState } from './helpers'
import { canExpandParens, canFactorOut, canSimplifyOrCancel } from './algebra'
import { rebuildComplexSlots } from './slots'

export interface DerivationExtPopoverProps {
  extMenu: ExtMenuState
  config: DerivationConfig
  onApplyTemplate: (rowId: string, from: number, to: number, template: string) => void
  onMerge: (rowId: string, indices: number[]) => void
  onWrap: (rowId: string, indices: number[]) => void
  onFactor: (rowId: string, indices: number[]) => void
  onExpand: (rowId: string, indices: number[]) => void
  onSimplify: (rowId: string, indices: number[]) => void
  onSplit: (rowId: string, from: number) => void
  onCopy: (raw: string) => void
  onDelete: (rowId: string, indices: number[]) => void
}

export function DerivationExtPopover({
  extMenu,
  config,
  onApplyTemplate,
  onMerge,
  onWrap,
  onFactor,
  onExpand,
  onSimplify,
  onSplit,
  onCopy,
  onDelete,
}: DerivationExtPopoverProps) {
  const wrapMode = config.keys.pack === '('
  const factorGuard = canFactorOut(extMenu.raw)
  const expandGuard = canExpandParens(extMenu.raw)
  const simplifyGuard = canSimplifyOrCancel(extMenu.raw)
  return (
    <div className="dv-ext-popover" onClick={(ev) => ev.stopPropagation()}>
      <div className="dv-ext-title">扩展算子</div>
      <div className="dv-ext-list">
        {config.operators
          .filter((o) => o.enabled)
          .map((o, i) => (
            <button
              key={o.id}
              type="button"
              className="dv-ext-btn"
              title={o.label}
              onClick={() => onApplyTemplate(extMenu.rowId, extMenu.from, extMenu.to, o.template)}
            >
              <span className="dv-ext-symbol">{o.symbol}</span>
              <span className="dv-ext-label">{o.label}</span>
              {i < 9 && <kbd>{i + 1}</kbd>}
            </button>
          ))}
      </div>
      <div className="dv-ext-aux">
        {wrapMode ? (
          <button type="button" onClick={() => onWrap(extMenu.rowId, extMenu.indices)}>
            括号分组（( / （）
          </button>
        ) : extMenu.multi ? (
          <button type="button" onClick={() => onMerge(extMenu.rowId, extMenu.indices)}>
            打包（{config.keys.pack.toUpperCase()}）
          </button>
        ) : null}
        <button
          type="button"
          disabled={!factorGuard.ok}
          title={factorGuard.ok ? '提取公因式（Alt+F）' : factorGuard.reason}
          onClick={() => onFactor(extMenu.rowId, extMenu.indices)}
        >
          提因式（Alt+F）
        </button>
        <button
          type="button"
          disabled={!expandGuard.ok}
          title={expandGuard.ok ? '展开括号（Alt+E）' : expandGuard.reason}
          onClick={() => onExpand(extMenu.rowId, extMenu.indices)}
        >
          展开（Alt+E）
        </button>
        <button
          type="button"
          disabled={!simplifyGuard.ok}
          title={simplifyGuard.ok ? '约分化简（Alt+S）' : simplifyGuard.reason}
          onClick={() => onSimplify(extMenu.rowId, extMenu.indices)}
        >
          约分化简（Alt+S）
        </button>
        {extMenu.splittable && (
          <button type="button" onClick={() => onSplit(extMenu.rowId, extMenu.from)}>
            拆开（{config.keys.split.toUpperCase()}）
          </button>
        )}
        <button type="button" onClick={() => onCopy(extMenu.raw)}>
          <Copy size={12} />
          复制
        </button>
        <button type="button" onClick={() => onDelete(extMenu.rowId, extMenu.indices)}>
          <Trash2 size={12} />
          删除
        </button>
      </div>
    </div>
  )
}

export interface DerivationChipEditorProps {
  chipEdit: ChipEditState
  setChipEdit: (next: ChipEditState) => void
  onInlineChange: (value: string) => void
  onSlotValues: (values: Record<string, string>) => void
  onShellValues: (values: Record<string, string>) => void
  onCommit: () => void
  onCancel: () => void
}

export function DerivationChipEditor({
  chipEdit,
  setChipEdit,
  onInlineChange,
  onSlotValues,
  onShellValues,
  onCommit,
  onCancel,
}: DerivationChipEditorProps) {
  return (
    <div className="dv-chip-editor" onClick={(ev) => ev.stopPropagation()}>
      {chipEdit.mode === 'inline' ? (
        <input
          className="dv-chip-inline-editor"
          autoFocus
          value={chipEdit.inlineValue}
          onChange={(ev) => onInlineChange(ev.target.value)}
          onKeyDown={(ev) => {
            if (ev.key === 'Enter') {
              ev.preventDefault()
              onCommit()
            } else if (ev.key === 'Escape') {
              ev.preventDefault()
              onCancel()
            }
          }}
        />
      ) : chipEdit.mode === 'wrapper-shell' ? (
        <div
          className="dv-slot-editor"
          onKeyDown={(ev) => {
            if (ev.key === 'Enter') {
              ev.preventDefault()
              onCommit()
            } else if (ev.key === 'Escape') {
              ev.preventDefault()
              onCancel()
            }
          }}
        >
          {chipEdit.wrapper.shellSlots.map((slot, idx) => (
            <label key={slot.key} className="dv-slot-field">
              <span>{slot.label}</span>
              <input
                autoFocus={idx === 0}
                value={chipEdit.slotValues[slot.key] ?? ''}
                onChange={(ev) => onShellValues({ ...chipEdit.slotValues, [slot.key]: ev.target.value })}
              />
            </label>
          ))}
          <button
            type="button"
            className="dv-slot-source-btn"
            title="切为源码编辑"
            onClick={() =>
              setChipEdit({
                mode: 'inline',
                scope: 'row',
                rowId: chipEdit.rowId,
                from: chipEdit.wrapperTokenIndex,
                to: chipEdit.wrapperTokenIndex,
                snapshot: chipEdit.snapshot,
                inlineValue: chipEdit.wrapper.raw,
              })
            }
          >
            源码
          </button>
        </div>
      ) : (
        <div
          className="dv-slot-editor"
          onKeyDown={(ev) => {
            if (ev.key === 'Enter') {
              ev.preventDefault()
              onCommit()
            } else if (ev.key === 'Escape') {
              ev.preventDefault()
              onCancel()
            }
          }}
        >
          {chipEdit.parsed.slots.map((slot, idx) => (
            <label key={slot.key} className="dv-slot-field">
              <span>{slot.label}</span>
              <input
                autoFocus={idx === 0}
                value={chipEdit.slotValues[slot.key] ?? ''}
                onChange={(ev) => onSlotValues({ ...chipEdit.slotValues, [slot.key]: ev.target.value })}
              />
            </label>
          ))}
          <button
            type="button"
            className="dv-slot-source-btn"
            title="切为源码编辑"
            onClick={() => {
              const rebuilt = rebuildComplexSlots(chipEdit.parsed, chipEdit.slotValues)
              if (chipEdit.scope === 'row' || chipEdit.scope === 'frac' || chipEdit.scope === 'script') {
                const from = chipEdit.scope === 'row' ? chipEdit.from : chipEdit.tokenIndex
                const to = chipEdit.scope === 'row' ? chipEdit.to : chipEdit.tokenIndex
                setChipEdit({
                  mode: 'inline',
                  scope: 'row',
                  rowId: chipEdit.rowId,
                  from,
                  to,
                  snapshot: chipEdit.snapshot,
                  inlineValue: rebuilt,
                })
              } else {
                setChipEdit({
                  mode: 'inline',
                  scope: 'wrapper',
                  rowId: chipEdit.rowId,
                  wrapperTokenIndex: chipEdit.wrapperTokenIndex,
                  from: chipEdit.from,
                  to: chipEdit.to,
                  snapshot: chipEdit.snapshot,
                  inlineValue: rebuilt,
                  wrapper: chipEdit.wrapper,
                })
              }
            }}
          >
            源码
          </button>
        </div>
      )}
    </div>
  )
}
