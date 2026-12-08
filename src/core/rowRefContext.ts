// 行引用悬停「上下文小窗」：纯函数工具，供 App.tsx、编辑器组件与单元测试共同引用。

/** 默认上下文行数（以目标行为中心，向上/向下各展开的行数）。 */
export const DEFAULT_ROW_REF_CONTEXT_LINES = 2
/** 允许的最小上下文行数。 */
export const MIN_ROW_REF_CONTEXT_LINES = 0
/** 允许的最大上下文行数。 */
export const MAX_ROW_REF_CONTEXT_LINES = 6
/** localStorage 存储键（与 App.tsx 的 `stored`/`keep` 前缀拼接后一致）。 */
export const ROW_REF_CONTEXT_LINES_KEY = 'folio.ui.rowRefContextLines'

/**
 * 解析任意来源的上下文行数：数字或数字字符串，四舍五入后限制在
 * [MIN_ROW_REF_CONTEXT_LINES, MAX_ROW_REF_CONTEXT_LINES]；无法解析时回退默认值。
 */
export function clampRowRefContextLines(val: unknown): number {
  let n: number
  if (typeof val === 'number') n = val
  else if (typeof val === 'string' && val.trim() !== '') n = Number(val)
  else return DEFAULT_ROW_REF_CONTEXT_LINES
  if (!Number.isFinite(n)) return DEFAULT_ROW_REF_CONTEXT_LINES
  return Math.min(MAX_ROW_REF_CONTEXT_LINES, Math.max(MIN_ROW_REF_CONTEXT_LINES, Math.round(n)))
}

export interface RowContextLine {
  /** 在源正文（`split('\n')` 后）中的零起始行号。 */
  lineIndex: number
  /** 该行文本（不含换行符）。 */
  text: string
  /** 是否为目标来源行（整卡引用时恒为 false）。 */
  isTarget: boolean
}

export interface RowContextWindow {
  lines: RowContextLine[]
  /** 窗口上方是否还有被截断的正文。 */
  truncatedTop: boolean
  /** 窗口下方是否还有被截断的正文。 */
  truncatedBottom: boolean
}

/**
 * 从源正文中截取一段上下文窗口：
 * - 行号引用（`centerLine` 为数字）以目标行为中心，取
 *   `[max(0, centerLine - radius), min(len - 1, centerLine + radius)]`（闭区间）。
 * - 整卡引用（`centerLine === undefined`）取前 `min(len, 1 + radius * 2)` 行。
 */
export function extractRowContextWindow(
  body: string,
  centerLine: number | undefined,
  radius: number,
): RowContextWindow {
  const r = clampRowRefContextLines(radius)
  const lines = (body ?? '').replace(/\r\n/g, '\n').split('\n')
  const len = lines.length
  if (!len) return { lines: [], truncatedTop: false, truncatedBottom: false }

  let start: number
  let end: number
  if (centerLine === undefined) {
    start = 0
    end = Math.min(len, 1 + r * 2) - 1
  } else {
    start = Math.max(0, centerLine - r)
    end = Math.min(len - 1, centerLine + r)
  }

  const out: RowContextLine[] = []
  if (start <= end) {
    for (let i = start; i <= end; i++) {
      out.push({ lineIndex: i, text: lines[i], isTarget: i === centerLine })
    }
  }
  return {
    lines: out,
    truncatedTop: start > 0,
    truncatedBottom: end < len - 1,
  }
}
