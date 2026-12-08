// 画布自动排布间距偏好：纯函数工具，供 App.tsx、Canvas.tsx 与单元测试共同引用。

/** 默认排布间距倍率 */
export const DEFAULT_CANVAS_SPACING = 1
/** 允许的最小间距倍率 */
export const MIN_CANVAS_SPACING = 0.7
/** 允许的最大间距倍率 */
export const MAX_CANVAS_SPACING = 2.2

export interface CanvasSpacingPreset {
  label: string
  value: number
}

/** 快捷档位预设。 */
export const CANVAS_SPACING_PRESETS: CanvasSpacingPreset[] = [
  { label: '紧凑', value: 0.75 },
  { label: '标准', value: 1 },
  { label: '舒展', value: 1.4 },
  { label: '宽松', value: 1.8 },
]

/**
 * 解析任意来源的间距倍率：数字或数字字符串，四舍五入到 0.01 后限制在
 * [MIN_CANVAS_SPACING, MAX_CANVAS_SPACING]；无法解析为有限数字时回退默认倍率。
 */
export function clampCanvasSpacing(val: unknown): number {
  let n: number
  if (typeof val === 'number') n = val
  else if (typeof val === 'string' && val.trim() !== '') n = Number(val)
  else return DEFAULT_CANVAS_SPACING
  if (!Number.isFinite(n)) return DEFAULT_CANVAS_SPACING
  const rounded = Math.round(n * 100) / 100
  return Math.min(MAX_CANVAS_SPACING, Math.max(MIN_CANVAS_SPACING, rounded))
}
