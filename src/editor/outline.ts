export interface OutlineRow {
  id: string
  depth: number
  marker: string
  text: string
  /** 该块首行在源正文 `split('\n')` 中的零起始行号（用于行级溯源拖放）。 */
  line?: number
}

export function newRow(text = '', depth = 0, marker = '- ', line?: number): OutlineRow {
  return { id: crypto.randomUUID(), text, depth, marker, ...(line !== undefined ? { line } : {}) }
}

export function parseRows(body: string): OutlineRow[] {
  if (!body) return [newRow()]
  return body.split('\n').map(line => {
    const match = line.match(/^(\s*)([-*+]\s+|\d+\.\s+)?(.*)$/)!
    return newRow(match[3], Math.ceil(match[1].replace(/\t/g, '  ').length / 2), match[2] || '')
  })
}

export function rowsToBody(rows: OutlineRow[]): string {
  return rows.map(row => '  '.repeat(row.depth) + row.marker + row.text).join('\n')
}

export function subtreeEnd(rows: OutlineRow[], index: number): number {
  let end = index + 1
  while (end < rows.length && rows[end].depth > rows[index].depth) end++
  return end
}

export function indentSubtree(rows: OutlineRow[], index: number, outdent: boolean): OutlineRow[] {
  const delta = outdent ? -1 : 1
  if (outdent ? rows[index].depth === 0 : index === 0 || rows[index].depth >= rows[index - 1].depth + 1) return rows
  const end = subtreeEnd(rows, index)
  return rows.map((row, i) => i >= index && i < end ? { ...row, depth: row.depth + delta } : row)
}

/**
 * 提取以 `rootIdx` 为根的整棵子树，并按相对缩进（`depth - baseDepth`）标准化为根 `depth = 0`，
 * 方便交给内嵌推导器渲染与编辑。
 */
export function extractSubtree(rows: OutlineRow[], rootIdx: number): OutlineRow[] {
  if (rootIdx < 0 || rootIdx >= rows.length) return []
  const base = rows[rootIdx].depth
  const end = subtreeEnd(rows, rootIdx)
  return rows.slice(rootIdx, end).map((row) => ({ ...row, depth: row.depth - base }))
}

/**
 * 把（相对缩进的）子树写回 `rootIdx` 位置替换旧子树，恢复 `baseDepth`。
 * 位置对齐时可复用旧行的 `id`，避免内嵌编辑器因根行 id 变化被整体重挂载。
 */
export function mergeSubtree(
  rows: OutlineRow[],
  rootIdx: number,
  subRows: OutlineRow[],
  baseDepth: number,
): OutlineRow[] {
  if (rootIdx < 0 || rootIdx >= rows.length) return rows
  const end = subtreeEnd(rows, rootIdx)
  const previous = rows.slice(rootIdx, end)
  const restored = subRows.map((row, i) => {
    const prev = previous[i]
    return { ...row, id: prev ? prev.id : row.id, depth: Math.max(0, row.depth + baseDepth) }
  })
  const next = rows.slice()
  next.splice(rootIdx, end - rootIdx, ...restored)
  return next
}

/**
 * 移动整棵子树（携带全部缩进后代）。
 *
 * `placement`：`before` 插到目标行之前（同深度）、`after` 插到目标行子树之后（同深度）、
 * `child` 成为目标行的第一个子节点（depth = 目标行 depth + 1）。
 * 拖入自身或自身后代内部时安全拦截，原样返回。
 */
export function moveSubtree(
  rows: OutlineRow[],
  sourceIdx: number,
  targetIdx: number,
  placement: 'before' | 'after' | 'child',
): OutlineRow[] {
  if (sourceIdx < 0 || sourceIdx >= rows.length || targetIdx < 0 || targetIdx >= rows.length) return rows
  if (sourceIdx === targetIdx) return rows
  const srcEnd = subtreeEnd(rows, sourceIdx)
  if (targetIdx >= sourceIdx && targetIdx < srcEnd) return rows

  const subtree = rows.slice(sourceIdx, srcEnd)
  const rest = rows.slice(0, sourceIdx).concat(rows.slice(srcEnd))
  const targetId = rows[targetIdx].id
  let insertAt = rest.findIndex((r) => r.id === targetId)
  if (insertAt < 0) return rows

  const sourceDepth = rows[sourceIdx].depth
  const targetDepth = rows[targetIdx].depth
  let delta: number
  if (placement === 'child') {
    delta = targetDepth + 1 - sourceDepth
    insertAt += 1
  } else {
    delta = targetDepth - sourceDepth
    if (placement === 'after') insertAt += 1
  }

  const moved = subtree.map((r) => ({ ...r, depth: Math.max(0, r.depth + delta) }))
  const next = rest.slice()
  next.splice(insertAt, 0, ...moved)
  return next
}

/** 计算选中行 ID 对应的不重叠顶层子树区间（若父子同时被选中，自动去重只保留祖先区间）。 */
export function selectedSubtreeRanges(rows: OutlineRow[], sourceIds: string[]): Array<{ start: number; end: number }> {
  if (!sourceIds.length) return []
  const idSet = new Set(sourceIds)
  const ranges: Array<{ start: number; end: number }> = []
  for (let i = 0; i < rows.length; i++) {
    if (!idSet.has(rows[i].id)) continue
    const end = subtreeEnd(rows, i)
    ranges.push({ start: i, end })
    i = end - 1
  }
  return ranges
}

/** 判断目标行是否落入任意被拖动子树内部（含根行自身及其后代）。 */
export function isTargetInSelectedSubtrees(rows: OutlineRow[], sourceIds: string[], targetId: string): boolean {
  const targetIdx = rows.findIndex((r) => r.id === targetId)
  if (targetIdx < 0) return true
  return selectedSubtreeRanges(rows, sourceIds).some(({ start, end }) => targetIdx >= start && targetIdx < end)
}

/**
 * 按原始文档顺序整体移动多行及其各自子树到目标位置，保持各块内部相对缩进。
 */
export function moveBlockGroup(
  rows: OutlineRow[],
  sourceIds: string[],
  targetId: string,
  placement: 'before' | 'after' | 'child',
): OutlineRow[] {
  const ranges = selectedSubtreeRanges(rows, sourceIds)
  if (!ranges.length) return rows
  if (isTargetInSelectedSubtrees(rows, sourceIds, targetId)) return rows

  const extracted = ranges.map(({ start, end }) => rows.slice(start, end))
  const rest: OutlineRow[] = []
  let cursor = 0
  for (const { start, end } of ranges) {
    if (start > cursor) rest.push(...rows.slice(cursor, start))
    cursor = end
  }
  if (cursor < rows.length) rest.push(...rows.slice(cursor))

  const targetIdx = rest.findIndex((r) => r.id === targetId)
  if (targetIdx < 0) return rows

  const targetDepth = rest[targetIdx].depth
  const insertAt =
    placement === 'before' ? targetIdx : placement === 'after' ? subtreeEnd(rest, targetIdx) : targetIdx + 1
  const baseDepth = placement === 'child' ? targetDepth + 1 : targetDepth

  const moved = extracted.flatMap((subtree) => {
    const delta = baseDepth - subtree[0].depth
    return subtree.map((r) => ({ ...r, depth: Math.max(0, r.depth + delta) }))
  })
  const next = rest.slice()
  next.splice(insertAt, 0, ...moved)
  return next
}

export interface LatexSnippet { trigger: string; expansion: string }
export const latexSnippets: LatexSnippet[] = [
  { trigger: 'frac', expansion: '\\frac{${1}}{${2}}$0' },
  { trigger: '//', expansion: '\\frac{${1}}{${2}}$0' },
  { trigger: 'sqrt', expansion: '\\sqrt{${1}}$0' },
  { trigger: 'int', expansion: '\\int_{${1:a}}^{${2:b}} ${3:f(x)}\\,d${4:x}$0' },
  { trigger: 'sum', expansion: '\\sum_{${1:i=1}}^{${2:n}} ${3:x_i}$0' },
  { trigger: 'lim', expansion: '\\lim_{${1:x}\\to${2:0}} ${3:f(x)}$0' },
  { trigger: 'dd', expansion: '\\frac{d${1:y}}{d${2:x}}$0' },
  { trigger: 'sub', expansion: '_{${1}}$0' },
  { trigger: 'sup', expansion: '^{${1}}$0' },
  { trigger: 'matrix', expansion: '\\begin{bmatrix}${1:a} & ${2:b} \\\\ ${3:c} & ${4:d}\\end{bmatrix}$0' },
  { trigger: 'align', expansion: '\\begin{aligned}${1:a} &= ${2:b}\\end{aligned}$0' },
  ...['alpha','beta','gamma','delta','theta','lambda','mu','pi','sigma','omega','nabla','partial','infty'].map(name => ({ trigger: name, expansion: '\\' + name + '$0' })),
]
export interface TabStop { start: number; end: number }
export function expandSnippet(expansion: string) {
  let text = '', last = 0
  const stops: (TabStop & { index: number })[] = []
  for (const match of expansion.matchAll(/\$\{(\d+)(?::([^}]*))?\}|\$(\d+)/g)) {
    text += expansion.slice(last, match.index)
    const start = text.length
    text += match[2] ?? ''
    stops.push({ start, end: text.length, index: Number(match[1] ?? match[3]) || Number.MAX_SAFE_INTEGER })
    last = match.index! + match[0].length
  }
  text += expansion.slice(last)
  return { text, stops: stops.sort((a,b) => a.index - b.index) }
}

export function mathEnvironment(prefix: string) {
  let mode = ''
  for (let i = 0; i < prefix.length; i++) {
    if (prefix[i] === '\\') { i++; continue }
    if (prefix[i] !== '$') continue
    const mark = prefix[i + 1] === '$' ? '$$' : '$'
    if (mark === '$$') i++
    if (!mode) mode = mark
    else if (mode === mark) mode = ''
  }
  return mode
}

export function isInsideUnclosedDisplayMath(prefix: string): boolean {
  return mathEnvironment(prefix) === '$$'
}

/**
 * Parse Markdown body into Logseq-style outline blocks while grouping
 * multi-line `$$...$$` display math into a single editable block.
 */
export function parseLogseqBlocks(body: string): OutlineRow[] {
  if (!body || !body.trim()) return [newRow('', 0, '- ')]
  const rawLines = body.replace(/\r\n/g, '\n').split('\n')
  const blocks: OutlineRow[] = []
  let idx = 0
  while (idx < rawLines.length) {
    const line = rawLines[idx]
    if (line.trim() === '') {
      idx++
      continue
    }
    const startIdx = idx
    const match = line.match(/^(\s*)([-*+]\s+|\d+\.\s+)?(.*)$/)!
    const depth = Math.ceil(match[1].replace(/\t/g, '  ').length / 2)
    const marker = match[2] || ''
    const text = match[3]

    if (text.trimStart().startsWith('$$') && !/^\$\$[\s\S]+\$\$\s*$/.test(text.trim())) {
      const acc = [text]
      idx++
      while (idx < rawLines.length) {
        const nextLine = rawLines[idx]
        acc.push(nextLine)
        idx++
        if (nextLine.trimEnd().endsWith('$$')) break
      }
      blocks.push(newRow(acc.join('\n'), depth, marker, startIdx))
      continue
    }

    blocks.push(newRow(text, depth, marker, startIdx))
    idx++
  }
  return blocks.length ? blocks : [newRow('', 0, '- ')]
}

export function serializeLogseqBlocks(rows: OutlineRow[]): string {
  return rows
    .map(row => {
      const indent = '  '.repeat(row.depth)
      const lines = (row.text ?? '').split('\n')
      if (lines.length <= 1) return indent + row.marker + (lines[0] ?? '')
      return indent + row.marker + lines[0] + '\n' + lines.slice(1).join('\n')
    })
    .join('\n')
}

/** 计算每个大纲块在序列化正文中的起始 / 结束行号（用于把行级溯源定位到具体行）。 */
export function assignBodyLines(rows: OutlineRow[]): Map<string, { start: number; end: number }> {
  const map = new Map<string, { start: number; end: number }>()
  let line = 0
  for (const row of rows) {
    const count = Math.max(1, (row.text ?? '').split('\n').length)
    map.set(row.id, { start: line, end: line + count - 1 })
    line += count
  }
  return map
}
