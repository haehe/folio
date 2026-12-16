import type { Placement, Segment, SliceAnchor } from './model'

const radius = 3
function label(line: string): string {
  return line
    .trim()
    .replace(/^(?:[-*+>]+\s*|#{1,6}\s+|\d+[.)]\s+)/, '')
    .trim()
}
export function fingerprint(line: string): string {
  const text = line.trim()
  let h = 2166136261
  for (let i = 0; i < text.length; i++) h = Math.imul(h ^ text.charCodeAt(i), 16777619)
  return `${text.length.toString(36)}.${(h >>> 0).toString(36)}`
}
function makeAnchor(hashes: string[], line: number): SliceAnchor {
  return {
    line,
    length: hashes.length,
    hash: hashes[line],
    before: hashes.slice(Math.max(0, line - radius), line).reverse(),
    after: hashes.slice(line + 1, line + 1 + radius),
  }
}
function resolve(hashes: string[], anchor: SliceAnchor): number | undefined {
  const indices = hashes.map((_, i) => i)
  const contextScore = (i: number) => {
    let score = 0
    anchor.before.forEach((h, n) => {
      if (hashes[i - n - 1] === h) score += radius - n
    })
    anchor.after.forEach((h, n) => {
      if (hashes[i + n + 1] === h) score += radius - n
    })
    return score
  }
  const exact = indices.filter((i) => hashes[i] === anchor.hash)
  if (exact.length) {
    return exact.sort(
      (a, b) => contextScore(b) - contextScore(a) || Math.abs(a - anchor.line) - Math.abs(b - anchor.line),
    )[0]
  }
  // An in-place edit changes the line fingerprint. Map its surrounding unchanged interval and only take the same offset if its size is preserved.
  function boundary(direction: -1 | 1): { old: number; current: number } | undefined {
    const surrounding = direction === -1 ? anchor.before : anchor.after
    for (const [distance, h] of surrounding.entries()) {
      const first = hashes.indexOf(h)
      if (first >= 0 && first === hashes.lastIndexOf(h))
        return { old: anchor.line + direction * (distance + 1), current: first }
    }
    if (direction === -1 && surrounding.length === anchor.line) return { old: -1, current: -1 }
    if (direction === 1 && surrounding.length === anchor.length - anchor.line - 1)
      return { old: anchor.length, current: hashes.length }
  }
  const left = boundary(-1),
    right = boundary(1)
  if (left && right) {
    if (right.current - left.current !== right.old - left.old) return undefined
    return left.current + anchor.line - left.old
  }
  // For repeated neighboring lines, accept an unambiguous full-context match for the changed line.
  const matching = indices.filter(
    (i) =>
      anchor.before.every((h, n) => hashes[i - n - 1] === h) &&
      anchor.after.every((h, n) => hashes[i + n + 1] === h),
  )
  return matching.length === 1 ? matching[0] : undefined
}
export function getSliceLine(segment: Segment, placement: Placement): number | undefined {
  if (!placement.sliceAnchor && !placement.slice) return undefined
  const lines = segment.body.split('\n')
  if (placement.sliceAnchor) return resolve(lines.map(fingerprint), placement.sliceAnchor)
  const wanted = placement.slice!.trim()
  const found = lines.findIndex(
    (line) =>
      line.trim() === wanted || label(line) === wanted || line.replace(/^\s*[-#>]+\s*/, '').trim() === wanted,
  )
  return found < 0 ? undefined : found
}
/** 在源正文中重新解析一个指纹锚点所在的行号（失效返回 `undefined`）。 */
export function anchorLine(segment: Pick<Segment, 'body'>, anchor: SliceAnchor): number | undefined {
  return resolve(segment.body.split('\n').map(fingerprint), anchor)
}
export function placementTitle(segment: Segment, placement: Placement): string {
  const index = getSliceLine(segment, placement)
  return index === undefined ? segment.title : label(segment.body.split('\n')[index]) || segment.title
}
export function slicePatch(
  segment: Pick<Segment, 'body'>,
  lineIndex: number | undefined,
): Pick<Partial<Placement>, 'slice' | 'sliceAnchor'> {
  const lines = segment.body.split('\n')
  const index =
    lineIndex !== undefined && Number.isInteger(lineIndex) && lineIndex >= 0 && lineIndex < lines.length
      ? lineIndex
      : undefined
  return {
    slice: undefined,
    sliceAnchor: index === undefined ? undefined : makeAnchor(lines.map(fingerprint), index),
  }
}
/** Re-resolve a single fingerprint anchor after the source body changed. Returns `undefined` when the line vanished. */
export function reanchorAnchor(
  anchor: SliceAnchor,
  previous: Segment,
  segment: Segment,
): SliceAnchor | undefined {
  const hashes = segment.body.split('\n').map(fingerprint)
  const before = previous.body.split('\n').map(fingerprint)
  // Fast path: the anchor still resolves inside the new body using its context.
  const resolved = resolve(hashes, anchor)
  if (resolved !== undefined) return makeAnchor(hashes, resolved)
  // The line may have shifted within an unchanged block: locate via surrounding lines first.
  const prevLine = resolve(before, anchor)
  if (prevLine !== undefined) {
    const updated = resolve(hashes, makeAnchor(before, prevLine))
    if (updated !== undefined) return makeAnchor(hashes, updated)
  }
  return undefined
}
/** 依据行文本在源正文中定位零起始行号（优先在提示行附近匹配），用于跨画布拖卡碰行。 */
export function findLineIndex(segment: Segment, text: string, hint?: number): number | undefined {
  const want = text.trim()
  if (!want) return undefined
  const lines = segment.body.split('\n')
  const match = (line: string) =>
    line.trim() === want || label(line) === want || line.replace(/^\s*[-#>]+\s*/, '').trim() === want
  if (hint !== undefined && Number.isInteger(hint)) {
    for (let i = Math.max(0, hint - 2); i < Math.min(lines.length, hint + 3); i++) if (match(lines[i])) return i
  }
  const found = lines.findIndex(match)
  return found < 0 ? undefined : found
}
/** Migrate legacy label copies and refresh the line context after source or external-file edits. */
export function reanchor(placement: Placement, segment: Segment, previous = segment): Placement {  const { slice, sliceAnchor, ...rest } = placement
  if (!slice && !sliceAnchor) return 'slice' in placement || 'sliceAnchor' in placement ? rest : placement
  const legacyLine = !sliceAnchor && slice ? getSliceLine(previous, placement) : undefined
  const old = sliceAnchor ? placement : { ...rest, ...slicePatch(previous, legacyLine) }
  const updated = slicePatch(segment, getSliceLine(segment, old)).sliceAnchor
  return updated ? { ...rest, sliceAnchor: updated } : rest
}
