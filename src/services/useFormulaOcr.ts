import { useEffect, useRef } from 'react'
import { markFormulaOcrResult, promoteFormulaAttachment, type Workspace } from '../core'
import { scheduleFormulaOcr } from './formulaOcr'
import { change } from './vault'

// Carry only jobs started in this window across a workbench reload. Opening an
// imported library must never start a bulk conversion of its existing images.
export function useFormulaOcr(ws: Workspace, path: string, auto: boolean, notify: (s: string) => void) {
  const active = useRef(new Set<string>())
  const latest = useRef({ auto, notify })
  latest.current = { auto, notify }
  const key = 'folio.ocr.' + path
  function persist() {
    try {
      if (active.current.size) sessionStorage.setItem(key, JSON.stringify([...active.current]))
      else sessionStorage.removeItem(key)
    } catch { /* The queue still works without reload recovery. */ }
  }
  function enqueue(id: string, asset: string, retry = false) {
    if (!window.desktop?.ocr || active.current.has(id)) return
    active.current.add(id)
    persist()
    scheduleFormulaOcr(asset, (result) => {
      if (!active.current.delete(id)) return
      let message = ''
      change((w) => {
        const attachment = w.formulaAttachments?.[id]
        if (attachment?.cropAsset !== asset || attachment.displayMode !== 'image' || !w.segments[attachment.cardId]) return w
        const next = markFormulaOcrResult(w, id, result)
        if (!result.ok) message = '未能识别公式，已保留原图。可在编辑碎片中重试。'
        else if (latest.current.auto) {
          const promoted = promoteFormulaAttachment(next, id)
          if (promoted !== next) {
            if (retry) message = '识别成功，已转正为 LaTeX。'
            return promoted
          }
          message = '原图位置已变化，已保留识别结果。'
        } else message = '公式识别完成，可在编辑碎片中转正。'
        return next
      })
      persist()
      if (message) latest.current.notify(message)
    })
  }
  useEffect(() => {
    const jobs = active.current
    try {
      const ids = JSON.parse(sessionStorage.getItem(key) || '[]')
      if (Array.isArray(ids)) for (const id of ids) {
        const attachment = ws.formulaAttachments?.[id]
        if (attachment?.displayMode === 'image') enqueue(id, attachment.cropAsset)
      }
      persist()
    } catch { /* Ignore inaccessible or malformed session data. */ }
    return () => jobs.clear()
  }, [key])
  return enqueue
}
