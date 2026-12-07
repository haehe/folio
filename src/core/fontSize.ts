// 字号偏好：纯函数工具，供 App.tsx 与单元测试共同引用。

/** 默认字号（px） */
export const DEFAULT_FONT_SIZE = 14
/** 允许的最小字号（px） */
export const MIN_FONT_SIZE = 12
/** 允许的最大字号（px） */
export const MAX_FONT_SIZE = 22

/**
 * 解析任意来源的字号值：数字或数字字符串，四舍五入后限制在
 * [MIN_FONT_SIZE, MAX_FONT_SIZE]；无法解析为有限数字时回退默认字号。
 */
export function clampFontSize(val: unknown): number {
  let n: number
  if (typeof val === 'number') n = val
  else if (typeof val === 'string' && val.trim() !== '') n = Number(val)
  else return DEFAULT_FONT_SIZE
  if (!Number.isFinite(n)) return DEFAULT_FONT_SIZE
  return Math.min(MAX_FONT_SIZE, Math.max(MIN_FONT_SIZE, Math.round(n)))
}

/** 返回 `clampFontSize(size) / 14` 的缩放倍率，保留到千分位。 */
export function fontScaleOf(size: number): number {
  return Math.round((clampFontSize(size) / DEFAULT_FONT_SIZE) * 1000) / 1000
}
