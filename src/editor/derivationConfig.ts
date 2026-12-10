/** 公式推导：键位 + 扩展算子库配置（localStorage 持久化，纯函数可单测）。 */

export interface OperatorDef {
  id: string
  /** 显示符号（优雅数学符号或 unicode）。 */
  symbol: string
  /** 简洁中文名。 */
  label: string
  /** LaTeX 模板，`$1` 代表选中项。 */
  template: string
  enabled: boolean
  builtin?: boolean
}

export interface DerivationKeys {
  /** 唤起扩展菜单。 */
  popover: string
  /** 打包合并多项。 */
  pack: string
  /** 拆开内部因子。 */
  split: string
  /** 进入源码编辑。 */
  edit: string
}

export interface DerivationConfig {
  keys: DerivationKeys
  operators: OperatorDef[]
}

export const DEFAULT_KEYS: DerivationKeys = { popover: 'p', pack: '(', split: 'u', edit: 'F2' }

/** 代数辅助固定快捷键（不进入 DerivationKeys 录制，内置统一矩阵）。 */
export interface AlgebraShortcut {
  id: 'factor' | 'expand' | 'simplify'
  /** 显示用快捷键（匹配时按 `Alt + F/E/S` 判断）。 */
  key: string
  label: string
  hint: string
}

export const ALGEBRA_SHORTCUTS: AlgebraShortcut[] = [
  { id: 'factor', key: 'Alt+F', label: '提取公因式', hint: '选中括号组/行项后输入任意因子 c' },
  { id: 'expand', key: 'Alt+E', label: '展开括号', hint: '分配律展开选中括号或乘积结构' },
  { id: 'simplify', key: 'Alt+S', label: '约分化简', hint: '约分与合并同类项' },
]

/** 统一快捷键矩阵（供设置弹窗查看）。 */
export interface ShortcutEntry {
  key: string
  label: string
  scope: 'chip' | 'row' | 'any'
}

export const SHORTCUT_MATRIX: ShortcutEntry[] = [
  { key: '(', label: '括号分组', scope: 'chip' },
  { key: 'Alt+F', label: '提取公因式', scope: 'chip' },
  { key: 'Alt+E', label: '展开括号', scope: 'chip' },
  { key: 'Alt+S', label: '约分化简', scope: 'chip' },
  { key: 'P', label: '扩展算子菜单', scope: 'chip' },
  { key: 'U', label: '拆分内部因子', scope: 'chip' },
  { key: 'F2', label: '源码编辑', scope: 'row' },
  { key: 'Enter', label: '新建下一行（自动等价校验）', scope: 'row' },
  { key: 'Ctrl+Enter', label: '沿用上一行续推', scope: 'row' },
]

export const DEFAULT_OPERATORS: OperatorDef[] = [
  { id: 'int', symbol: '∫', label: '不定积分', template: '\\int $1\\,dx', enabled: true, builtin: true },
  { id: 'int-ab', symbol: '∫ₐᵇ', label: '定积分', template: '\\int_{a}^{b} $1\\,dx', enabled: true, builtin: true },
  { id: 'deriv', symbol: 'd/dx', label: '求导', template: '\\frac{d}{dx}\\left($1\\right)', enabled: true, builtin: true },
  { id: 'pderiv', symbol: '∂/∂x', label: '偏导', template: '\\frac{\\partial}{\\partial x}\\left($1\\right)', enabled: true, builtin: true },
  { id: 'sum', symbol: '∑', label: '求和', template: '\\sum_{i=1}^{n} $1', enabled: true, builtin: true },
  { id: 'lim', symbol: 'lim', label: '极限', template: '\\lim_{x \\to 0} $1', enabled: true, builtin: true },
  { id: 'pow2', symbol: 'x²', label: '平方', template: '($1)^2', enabled: true, builtin: true },
  { id: 'sqrt', symbol: '√', label: '开方', template: '\\sqrt{$1}', enabled: true, builtin: true },
  { id: 'abs', symbol: '|·|', label: '绝对值', template: '\\left|$1\\right|', enabled: true, builtin: true },
  { id: 'grad', symbol: '∇', label: '梯度', template: '\\nabla $1', enabled: true, builtin: true },
  { id: 'expect', symbol: '𝔼[·]', label: '期望', template: '\\mathbb{E}\\left[$1\\right]', enabled: false, builtin: true },
  { id: 'transpose', symbol: '⊤', label: '转置', template: '($1)^{\\top}', enabled: false, builtin: true },
  { id: 'prod', symbol: '∏', label: '连乘', template: '\\prod_{i=1}^{n} $1', enabled: false, builtin: true },
]

export const DEFAULT_CONFIG: DerivationConfig = { keys: DEFAULT_KEYS, operators: DEFAULT_OPERATORS }

const STORAGE_KEY = 'folio.derivation.config'

/** 校验并合并任意输入为合法配置（默认值兜底）。 */
export function sanitizeConfig(raw: unknown): DerivationConfig {
  const keys: DerivationKeys = { ...DEFAULT_KEYS }
  const operators: OperatorDef[] = []
  if (raw && typeof raw === 'object') {
    const r = raw as Partial<DerivationConfig>
    if (r.keys && typeof r.keys === 'object') {
      const k = r.keys as unknown as Record<string, unknown>
      for (const field of ['popover', 'pack', 'split', 'edit'] as const) {
        const v = k[field]
        if (typeof v === 'string' && v.trim()) keys[field] = v.trim()
      }
    }
    if (Array.isArray(r.operators)) {
      for (const item of r.operators) {
        if (!item || typeof item !== 'object') continue
        const op = item as Partial<OperatorDef>
        if (typeof op.id === 'string' && typeof op.template === 'string' && op.template.includes('$1')) {
          operators.push({
            id: op.id,
            symbol: typeof op.symbol === 'string' ? op.symbol : op.id,
            label: typeof op.label === 'string' ? op.label : op.id,
            template: op.template,
            enabled: op.enabled !== false,
            builtin: op.builtin === true,
          })
        }
      }
    }
  }
  if (!operators.length) {
    return { keys, operators: DEFAULT_OPERATORS.map((o) => ({ ...o })) }
  }
  return { keys, operators }
}

export function loadConfig(): DerivationConfig {
  try {
    if (typeof localStorage !== 'undefined') {
      const raw = localStorage.getItem(STORAGE_KEY)
      if (raw) return sanitizeConfig(JSON.parse(raw))
    }
  } catch {
    /* 配置损坏时回退默认 */
  }
  return { keys: { ...DEFAULT_KEYS }, operators: DEFAULT_OPERATORS.map((o) => ({ ...o })) }
}

type Listener = (cfg: DerivationConfig) => void
const listeners = new Set<Listener>()

/** 订阅配置变更（用于实时同步到已打开的 DerivationOutliner）。 */
export function onConfigChange(fn: Listener): () => void {
  listeners.add(fn)
  return () => {
    listeners.delete(fn)
  }
}

export function saveConfig(cfg: DerivationConfig): void {
  try {
    if (typeof localStorage !== 'undefined') localStorage.setItem(STORAGE_KEY, JSON.stringify(cfg))
  } catch {
    /* 持久化失败不影响内存中的配置 */
  }
  for (const fn of listeners) fn(cfg)
}
