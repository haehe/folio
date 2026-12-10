import { useEffect, useState } from 'react'
import { Plus, RotateCcw, Trash2 } from 'lucide-react'
import {
  DEFAULT_CONFIG,
  loadConfig,
  saveConfig,
  SHORTCUT_MATRIX,
  type DerivationConfig,
  type DerivationKeys,
} from './derivationConfig'
import { Dialog } from '../ui/common'
import './derivation.css'

type KeyField = keyof DerivationKeys

const KEY_LABELS: Record<KeyField, string> = {
  popover: '唤起扩展菜单',
  pack: '打包合并多项',
  split: '拆开内部因子',
  edit: '进入源码编辑',
}

function keyLabel(key: string) {
  if (key.length === 1) return key.toUpperCase()
  return key
}

export function DerivationSettingsModal({ onClose }: { onClose: () => void }) {
  const [config, setConfig] = useState<DerivationConfig>(() => loadConfig())
  const [recording, setRecording] = useState<KeyField | null>(null)
  const [draft, setDraft] = useState({ symbol: '', label: '', template: '' })

  useEffect(() => {
    if (!recording) return
    const onKey = (ev: KeyboardEvent) => {
      ev.preventDefault()
      ev.stopPropagation()
      if (['Control', 'Shift', 'Alt', 'Meta'].includes(ev.key)) return
      const key = ev.key
      const next: DerivationConfig = { ...config, keys: { ...config.keys, [recording]: key } }
      setConfig(next)
      saveConfig(next)
      setRecording(null)
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [recording, config])

  const update = (next: DerivationConfig) => {
    setConfig(next)
    saveConfig(next)
  }

  const toggleOp = (id: string, enabled: boolean) => {
    update({ ...config, operators: config.operators.map((o) => (o.id === id ? { ...o, enabled } : o)) })
  }
  const removeOp = (id: string) => {
    update({ ...config, operators: config.operators.filter((o) => o.id !== id) })
  }
  const addOp = () => {
    const symbol = draft.symbol.trim()
    const label = draft.label.trim()
    const template = draft.template.trim()
    if (!symbol || !template.includes('$1')) return
    update({
      ...config,
      operators: [
        ...config.operators,
        { id: 'custom-' + crypto.randomUUID(), symbol, label: label || symbol, template, enabled: true },
      ],
    })
    setDraft({ symbol: '', label: '', template: '' })
  }
  const resetKeys = () => update({ ...config, keys: { ...DEFAULT_CONFIG.keys } })
  const resetAll = () =>
    update({ keys: { ...DEFAULT_CONFIG.keys }, operators: DEFAULT_CONFIG.operators.map((o) => ({ ...o })) })

  return (
    <Dialog title="公式推导键位与扩展设置" close={onClose} wide>
      <div className="dv-settings">
        <section className="dv-settings-section">
          <h3>键位设置（点击录键）</h3>
          <div className="dv-key-grid">
            {(['popover', 'pack', 'split', 'edit'] as KeyField[]).map((f) => (
              <button
                key={f}
                type="button"
                className={'dv-key-row' + (recording === f ? ' is-recording' : '')}
                onClick={() => setRecording(f)}
              >
                <span>{KEY_LABELS[f]}</span>
                <kbd>{recording === f ? '按下新键…' : keyLabel(config.keys[f])}</kbd>
              </button>
            ))}
          </div>
          <button type="button" className="dv-text-btn" onClick={resetKeys}>
            <RotateCcw size={13} />
            恢复默认键位
          </button>
          <div className="dv-readonly-card">
            内置直觉键位：
            <kbd>Enter</kbd> 创建下一行 · <kbd>+ - * / =</kbd> 直接输入运算符 ·{' '}
            <kbd>Delete / Backspace</kbd> 删除 · <kbd>Tab / Shift+Tab</kbd> 缩进中间步 ·{' '}
            <kbd>Ctrl+Enter</kbd> 沿用续推 · <kbd>Ctrl+Z / Ctrl+Y</kbd> 撤销重做
          </div>
          <div className="dv-shortcut-matrix">
            {SHORTCUT_MATRIX.map((entry) => (
              <div key={entry.key + entry.label} className="dv-shortcut-row">
                <kbd>{entry.key}</kbd>
                <span>{entry.label}</span>
                <em>{entry.scope === 'chip' ? '选中项' : entry.scope === 'row' ? '整行' : '全局'}</em>
              </div>
            ))}
          </div>
        </section>

        <section className="dv-settings-section">
          <h3>扩展算子库（选中项/符号后按扩展键唤起）</h3>
          <div className="dv-op-list">
            {config.operators.map((o) => (
              <label key={o.id} className="dv-op-row">
                <input type="checkbox" checked={o.enabled} onChange={(e) => toggleOp(o.id, e.target.checked)} />
                <span className="dv-op-symbol">{o.symbol}</span>
                <span className="dv-op-label">{o.label}</span>
                <code>{o.template}</code>
                {!o.builtin && (
                  <button type="button" className="dv-op-del" title="删除自定义算子" onClick={() => removeOp(o.id)}>
                    <Trash2 size={12} />
                  </button>
                )}
              </label>
            ))}
          </div>
          <div className="dv-op-add">
            <input
              placeholder="显示符号（如 ∑）"
              value={draft.symbol}
              onChange={(e) => setDraft({ ...draft, symbol: e.target.value })}
            />
            <input
              placeholder="名称"
              value={draft.label}
              onChange={(e) => setDraft({ ...draft, label: e.target.value })}
            />
            <input
              placeholder="LaTeX 模板（含 $1）"
              value={draft.template}
              onChange={(e) => setDraft({ ...draft, template: e.target.value })}
            />
            <button type="button" className="btn" onClick={addOp}>
              <Plus size={13} />
              添加
            </button>
          </div>
          <button type="button" className="dv-text-btn" onClick={resetAll}>
            <RotateCcw size={13} />
            一键恢复默认
          </button>
        </section>
      </div>
    </Dialog>
  )
}
