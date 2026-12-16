import { useEffect, useMemo, useRef } from 'react'
import {
  createFormulaAttachment, fingerprint, markFormulaOcrResult, promoteFormulaAttachment, slicePatch,
  type FormulaAttachmentSource, type SegmentDraft, type Workspace,
} from '../core'
import type { StreamClipMeta } from '../pdf/PdfReader'
import { writeClipboardText } from '../utils/clipboard'
import { scheduleFormulaOcr } from './formulaOcr'
import { change } from './vault'

type PendingClipboardFormula = {
  source: FormulaAttachmentSource
  cropAsset: string
  status: 'pending' | 'ready' | 'failed'
  latex?: string
  equationTag?: string
  markdown: string
  boundIds: string[]
}

function stripLinePrefix(line: string): string {
  return (/^(?:\s*(?:[-*+]\s+|\d+[.)]\s+)?)?([\s\S]*)$/.exec(line)?.[1] ?? line).trim()
}

export function bindPendingClipboardFormulasToSegment(
  ws: Workspace,
  segmentId: string,
  pendingEntries: Iterable<PendingClipboardFormula>,
): { workspace: Workspace; bound: boolean } {
  const segment = ws.segments[segmentId]
  if (!segment) return { workspace: ws, bound: false }
  const lines = segment.body.replace(/\r\n/g, '\n').split('\n')
  let next = ws
  let bound = false
  for (const entry of pendingEntries) {
    const existing = Object.values(next.formulaAttachments ?? {}).find(
      (attachment) => attachment.cardId === segmentId && attachment.cropAsset === entry.cropAsset,
    )
    if (existing) {
      if (!entry.boundIds.includes(existing.id)) entry.boundIds.push(existing.id)
      continue
    }
    let lineIndex = lines.findIndex(
      (line) => line.includes(entry.cropAsset) || line.includes(entry.cropAsset.replace(/^\.\.\//, '')),
    )
    let displayMode: 'image' | 'latex' = 'image'
    if (lineIndex < 0 && entry.latex) {
      const spaced = `$$ ${entry.latex.trim()} $$`
      const compact = `$$${entry.latex.trim()}$$`
      lineIndex = lines.findIndex((line) => {
        const content = stripLinePrefix(line)
        return content === spaced || content === compact
      })
      if (lineIndex >= 0) displayMode = 'latex'
    }
    if (lineIndex < 0) continue
    const line = lines[lineIndex] ?? ''
    const anchor = slicePatch(segment, lineIndex).sliceAnchor
    const attachment =
      displayMode === 'image'
        ? {
            ...createFormulaAttachment(segment, entry.cropAsset, entry.source),
            ocrStatus: entry.status,
            ...(entry.latex ? { candidateLatex: entry.latex } : {}),
            ...(entry.equationTag !== undefined ? { equationTag: entry.equationTag } : {}),
          }
        : {
            id: 'fa-' + crypto.randomUUID(),
            cardId: segmentId,
            lineHash: anchor?.hash ?? fingerprint(line),
            ...(anchor ? { anchor } : {}),
            source: entry.source,
            cropAsset: entry.cropAsset,
            ocrStatus: 'confirmed' as const,
            displayMode: 'latex' as const,
            ...(entry.latex ? { candidateLatex: entry.latex } : {}),
            ...(entry.equationTag !== undefined ? { equationTag: entry.equationTag } : {}),
            updatedAt: new Date().toISOString(),
          }
    entry.boundIds.push(attachment.id)
    next = {
      ...next,
      formulaAttachments: {
        ...(next.formulaAttachments ?? {}),
        [attachment.id]: attachment,
      },
    }
    bound = true
  }
  return { workspace: next, bound }
}

// Keep the most recent formula across navigation in this window, scoped to one vault.
export function usePdfClipboard(path: string, auto: boolean, notify: (message: string) => void) {
  const key = 'folio.clipboardFormula.' + path
  const latest = useRef({ auto, notify })
  latest.current = { auto, notify }
  const session = useMemo(() => {
    const entries = new Map<string, PendingClipboardFormula>()
    try {
      const saved = JSON.parse(sessionStorage.getItem(key) || 'null')
      if (saved?.cropAsset && saved.source && saved.markdown && Array.isArray(saved.boundIds)) {
        entries.set(saved.cropAsset, saved)
      }
    } catch { /* Clipboard recovery is optional. */ }
    return { entries, active: true }
  }, [key])

  function persist() {
    try {
      const last = [...session.entries.values()].at(-1)
      if (last) sessionStorage.setItem(key, JSON.stringify(last))
    } catch { /* Continue in memory. */ }
  }
  function recognize(entry: PendingClipboardFormula) {
    scheduleFormulaOcr(entry.cropAsset, result => {
      if (!session.active || session.entries.get(entry.cropAsset) !== entry) return
      entry.status = result.ok ? 'ready' : 'failed'
      entry.latex = result.ok ? result.latex : undefined
      entry.equationTag = result.equationTag
      persist()
      if (entry.boundIds.length) {
        change(w => {
          let next = w
          for (const id of entry.boundIds) {
            const a = next.formulaAttachments?.[id]
            if (a?.cropAsset !== entry.cropAsset || a.displayMode !== 'image' || a.ocrStatus !== 'pending') continue
            next = markFormulaOcrResult(next, id, result)
            if (result.ok && latest.current.auto) next = promoteFormulaAttachment(next, id)
          }
          return next
        })
        if (result.ok && !latest.current.auto) latest.current.notify('公式识别完成，可一键转正')
        return
      }
      // A slow recognition must never overwrite a newer clipboard selection.
      if (!result.ok || !result.latex || !latest.current.auto || !window.desktop?.replaceCopiedText) return
      void window.desktop.replaceCopiedText(entry.markdown, `$$ ${result.latex} $$`)
        .then(changed => { if (changed) latest.current.notify('公式已识别并更新到剪贴板，可直接粘贴') })
        .catch(() => latest.current.notify('公式已识别，保留原图剪贴板内容'))
    })
  }
  useEffect(() => {
    session.active = true
    for (const entry of session.entries.values()) if (entry.status === 'pending' && window.desktop?.ocr) recognize(entry)
    return () => { session.active = false }
  }, [session])

  function bindPendingClipboardFormulas(ws: Workspace, segmentId: string) {
    if (!session.entries.size) return ws
    const bound = bindPendingClipboardFormulasToSegment(ws, segmentId, session.entries.values())
    if (bound.bound) persist()
    return bound.workspace
  }
  async function handleInstantPdfClip(draft: SegmentDraft, meta?: StreamClipMeta) {
    const markdown = draft.body ?? ''
    if (!markdown) return
    await writeClipboardText(markdown)
    if (draft.kind === 'image' && window.desktop?.ocr && meta?.formulaAttachment) {
      const { source, cropAsset } = meta.formulaAttachment
      const entry: PendingClipboardFormula = { source, cropAsset, markdown, status: 'pending', boundIds: [] }
      session.entries.delete(cropAsset)
      session.entries.set(cropAsset, entry)
      persist()
      recognize(entry)
      notify('已复制公式图到剪贴板 · 后台识别中…')
    } else notify(draft.kind === 'image' ? '已复制图片到剪贴板' : '已复制选中文字到剪贴板')
  }
  return { bindPendingClipboardFormulas, handleInstantPdfClip }
}
