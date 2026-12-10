/**
 * Helpers for the "live draft" free derivation block (pure functions, no DOM / React).
 *
 * WritingDrawer cards may not be persisted yet (`!placement || !segment`), or the body may
 * already be edited while the old `segment.body` is still stale. Computing anchors from the
 * stale body would fail to locate the line and silently break "open derivation block".
 * These helpers always build a temporary segment from the live draft body.
 */

import type { DerivationBlock, Segment, SliceAnchor } from '../core'
import { anchorLine, slicePatch } from '../core'
import { buildContinuationLatex } from './derivation'
import {
  extractSubtree,
  mergeSubtree,
  parseLogseqBlocks,
  serializeLogseqBlocks,
  type OutlineRow,
} from './outline'

export type DerivationMode = 'one-sided' | 'two-sided'

export interface DerivationLine {
  line: number
  mode: DerivationMode
}

/** Build a temporary segment carrying the live draft body (anchors only read `body`). */
export function liveBodySegment(base: Segment | undefined, body: string): Segment {
  return { ...(base ?? ({} as Segment)), body }
}

/** Resolve derivation block anchors to line numbers against the given body (drop stale anchors). */
export function resolveDerivationLines(body: string, blocks: DerivationBlock[]): DerivationLine[] {
  const segment = { body } as Segment
  return blocks
    .map((block) => {
      const line = anchorLine(segment, block.anchor)
      return line === undefined ? null : { line, mode: block.mode }
    })
    .filter((item): item is DerivationLine => item !== null)
}

/** Build an anchor for a zero-based line number against the given body. */
export function anchorForLine(body: string, lineIndex: number): SliceAnchor | undefined {
  return slicePatch({ body } as Segment, lineIndex).sliceAnchor
}

/**
 * In one-sided mode, when a freshly opened derivation block has a single empty child row,
 * fill it with the parent formula's continuation (`= RHS`). Returns '' when not applicable.
 */
export function continuationForEmptyChild(parentLatex: string | undefined): string {
  if (!parentLatex) return ''
  const cont = buildContinuationLatex(parentLatex)
  return cont ? '$$' + cont + '$$' : ''
}

/** Extract the subtree rooted at `rootIdx`, normalized so the root depth becomes 0. */
export function embeddedSubtreeBody(rows: OutlineRow[], rootIdx: number): string {
  return serializeLogseqBlocks(extractSubtree(rows, rootIdx))
}

/** Write the embedded (relative-depth) body back into the outer row tree. */
export function applyEmbeddedBody(
  rows: OutlineRow[],
  rootIdx: number,
  embeddedBody: string,
  baseDepth: number,
): OutlineRow[] {
  const subRows = parseLogseqBlocks(embeddedBody)
  // 深度钳制：内嵌推导子树写回外层时，任何子行绝不允许退回 depth === 0，
  // 否则会被外层 LogseqOutliner 的 subtreeEnd 截断并泄漏到推导块之外。
  if (subRows.length > 0) {
    subRows[0] = { ...subRows[0], depth: 0 }
    for (let i = 1; i < subRows.length; i++) {
      subRows[i] = { ...subRows[i], depth: Math.max(1, subRows[i].depth) }
    }
  }
  return mergeSubtree(rows, rootIdx, subRows, baseDepth)
}
