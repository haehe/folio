/**
 * 芯片 Pointer 事件拖拽：命中判定与几何辅助（零 React / DOM 依赖，仅用浏览器 API）。
 *
 * 统一替换 HTML5 `draggable` 拖拽，彻底消除「红禁 / 复制虚线」原生闪烁：
 * 落点判定全部基于 `document.elementsFromPoint`，按严格优先级命中。
 */

export type FracPartKind = 'num' | 'den'

export interface PointerDropTarget {
  kind: 'frac' | 'script' | 'wrapper' | 'row' | 'blank' | 'none'
  rowId?: string
  tokenIndex?: number
  part?: FracPartKind
  scriptPart?: 'sup' | 'sub'
  slot?: number
}

/** 分式分子/分母内部子项槽位：按 `.dv-frac-sub` 横坐标计算插入位置。 */
export function computeFracSlot(partEl: HTMLElement, clientX: number): number {
  const subs = Array.from(partEl.querySelectorAll<HTMLElement>('.dv-frac-sub'))
  let slot = subs.length
  for (let k = 0; k < subs.length; k++) {
    const rect = subs[k].getBoundingClientRect()
    if (clientX < rect.left + rect.width / 2) {
      slot = k
      break
    }
  }
  return slot
}

/** 角标上标/下标内部子项槽位：按 `.dv-script-sub` 横坐标计算插入位置。 */
export function computeScriptSlot(partEl: HTMLElement, clientX: number): number {
  const subs = Array.from(partEl.querySelectorAll<HTMLElement>('.dv-script-sub'))
  let slot = subs.length
  for (let k = 0; k < subs.length; k++) {
    const rect = subs[k].getBoundingClientRect()
    if (clientX < rect.left + rect.width / 2) {
      slot = k
      break
    }
  }
  return slot
}

/** 包裹容器内部子项槽位：按 `.dv-inner-chip` 横坐标计算插入位置。 */
export function computeWrapperSlot(wrapperEl: HTMLElement, clientX: number): number {
  const chips = Array.from(wrapperEl.querySelectorAll<HTMLElement>('.dv-inner-chip'))
  let slot = chips.length
  for (let k = 0; k < chips.length; k++) {
    const rect = chips[k].getBoundingClientRect()
    if (clientX < rect.left + rect.width / 2) {
      slot = k
      break
    }
  }
  return slot
}

/** 行级槽位：按 `.dv-chip` 横坐标计算 token 插入位置。 */
export function computeRowSlot(rowEl: HTMLElement, clientX: number): number {
  const chips = Array.from(rowEl.querySelectorAll<HTMLElement>('.dv-chip'))
  let slot = chips.length
  for (let k = 0; k < chips.length; k++) {
    const rect = chips[k].getBoundingClientRect()
    if (clientX < rect.left + rect.width / 2) {
      slot = k
      break
    }
  }
  return slot
}

/**
 * 按严格优先级命中落点（全部限制在 `root` 内部）：
 * 1. `.dv-frac-part[data-frac-target]` → 分式分子/分母；
 * 2. `.dv-script-part[data-script-target]` → 角标上标/下标；
 * 3. `.dv-wrapper` → 包裹容器内部；
 * 4. `.dv-row[data-row-id]` → 行内 token 槽位；
 * 5. `.dv-outliner` 空白区 → 新建行落点。
 */
export function resolvePointerDropTarget(
  clientX: number,
  clientY: number,
  root: HTMLElement | null,
): PointerDropTarget {
  if (!root) return { kind: 'none' }
  const elements = document.elementsFromPoint(clientX, clientY)

  const nearestWithin = (selector: string): HTMLElement | null => {
    for (const el of elements) {
      if (!(el instanceof Element)) continue
      if (!root.contains(el)) continue
      const hit = el.closest<HTMLElement>(selector)
      if (hit && root.contains(hit)) return hit
    }
    return null
  }

  const frac = nearestWithin('.dv-frac-part[data-frac-target]')
  if (frac) {
    const rowId = frac.getAttribute('data-row-id')
    const tokenIndex = Number(frac.getAttribute('data-token-index') ?? '-1')
    const part = frac.getAttribute('data-frac-target')
    if (rowId && tokenIndex >= 0 && (part === 'num' || part === 'den')) {
      return { kind: 'frac', rowId, tokenIndex, part, slot: computeFracSlot(frac, clientX) }
    }
  }

  const script = nearestWithin('.dv-script-part[data-script-target]')
  if (script) {
    const rowId = script.getAttribute('data-row-id')
    const tokenIndex = Number(script.getAttribute('data-token-index') ?? '-1')
    const part = script.getAttribute('data-script-target')
    if (rowId && tokenIndex >= 0 && (part === 'sup' || part === 'sub')) {
      return { kind: 'script', rowId, tokenIndex, scriptPart: part, slot: computeScriptSlot(script, clientX) }
    }
  }

  const wrapper = nearestWithin('.dv-wrapper')
  if (wrapper) {
    const rowId = wrapper.getAttribute('data-row-id')
    const tokenIndex = Number(wrapper.getAttribute('data-token-index') ?? '-1')
    if (rowId && tokenIndex >= 0) {
      return { kind: 'wrapper', rowId, tokenIndex, slot: computeWrapperSlot(wrapper, clientX) }
    }
  }

  const row = nearestWithin('.dv-row[data-row-id]')
  if (row) {
    const rowId = row.getAttribute('data-row-id')
    if (rowId) return { kind: 'row', rowId, slot: computeRowSlot(row, clientX) }
  }

  for (const el of elements) {
    if (!(el instanceof Element)) continue
    if (root.contains(el) && el.classList.contains('dv-outliner')) return { kind: 'blank' }
  }
  return { kind: 'none' }
}
