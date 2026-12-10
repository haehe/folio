/**
 * 公式推导顶部工具栏：主干/全部切换、操作提示与撤销/重做。
 *
 * 纯展示组件，所有交互通过 props 回调接入 `DerivationOutliner` 的状态编排。
 */

import { Redo2, Undo2 } from 'lucide-react'

export interface DerivationToolbarProps {
  trunkOnly: boolean
  onToggleTrunk: () => void
  /** 唤起扩展菜单的当前快捷键（用于提示文案）。 */
  popoverKey: string
  canUndo: boolean
  canRedo: boolean
  onUndo: () => void
  onRedo: () => void
  /** 覆盖默认操作提示文案（内嵌推导块用）。 */
  hint?: string
}

export function DerivationToolbar({
  trunkOnly,
  onToggleTrunk,
  popoverKey,
  canUndo,
  canRedo,
  onUndo,
  onRedo,
  hint,
}: DerivationToolbarProps) {
  return (
    <div className="dv-toolbar">
      <button type="button" className={'dv-toolbar-btn' + (trunkOnly ? ' is-on' : '')} onClick={onToggleTrunk}>
        {trunkOnly ? '展开全部' : '仅看主干（折叠中间步）'}
      </button>
      <span className="dv-toolbar-hint">
        {hint ?? `单击项选中 · ${popoverKey.toUpperCase()} 扩展算子 · 双击编辑`}
      </span>
      <div className="dv-toolbar-actions">
        <button type="button" className="dv-toolbar-icon" title="撤销 (Ctrl+Z)" disabled={!canUndo} onClick={onUndo}>
          <Undo2 size={13} />
        </button>
        <button type="button" className="dv-toolbar-icon" title="重做 (Ctrl+Shift+Z / Ctrl+Y)" disabled={!canRedo} onClick={onRedo}>
          <Redo2 size={13} />
        </button>
      </div>
    </div>
  )
}
