import { ChevronRight, FileText, Link2, Pencil, Plus, X } from 'lucide-react'
import { useEffect, useMemo, useState } from 'react'
import {
  anchorLine,
  conceptSheetEntries,
  conceptSheets,
  rowRefsFor,
  type ConceptCandidate,
  type NoteDocument,
  type Placement,
  type Segment,
  type Workspace,
} from '../core'
import { LogseqOutliner, type ConceptPreviewResolver } from '../editor'
import { DerivationOutliner } from '../editor/DerivationOutliner'
import { anchorForLine, liveBodySegment, resolveDerivationLines, type DerivationLine } from '../editor/derivationEmbed'
import './conceptPage.css'

export interface ConceptPageProps {
  ws: Workspace
  doc: NoteDocument
  /** 由 `goConcept` 解析 `parseConceptLink` 传入的初始义项目标名。 */
  initialSheet?: string
  editTitle: (title: string) => void
  editBody: (sheetSegmentId: string, body: string) => void
  createSheet: (title: string) => void
  renameSheet: (sheetSegmentId: string, title: string) => void
  removeSheet: (sheetSegmentId: string) => void
  /** 旧概念尚无任何 Sheet 时，首次输入 / 点击懒创建「主定义」Sheet（绝不空白报错）。 */
  ensureMainSheet: (body: string) => void
  updateSheetPlacement: (placementId: string, patch: Partial<Placement>) => void
  onConcept: (raw: string) => void
  onInspect: (s: Segment) => void
  /** `[[` 全局概念检索候选（含义项与上下文），由工作台注入。 */
  conceptCandidates?: (query: string) => ConceptCandidate[]
  /** `[[概念]]` 词条悬停预览解析器。 */
  resolveConceptPreview?: ConceptPreviewResolver
}

/** 概念单页：一词多义 Sheet 标签页 + 复用 LogseqOutliner 的正文编辑 + 关联出处。 */
export function ConceptPage(props: ConceptPageProps) {
  const { ws, doc } = props
  const sheets = useMemo(
    () => conceptSheets(ws, doc.id),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [ws, doc.id],
  )
  const [activeSheetId, setActiveSheetId] = useState<string>('')
  const [allSources, setAllSources] = useState(false)
  const [editingTitle, setEditingTitle] = useState(false)

  useEffect(() => {
    if (!props.initialSheet) return
    const match = sheets.find((s) => s.title.trim().toLowerCase() === props.initialSheet!.trim().toLowerCase())
    if (match) setActiveSheetId(match.id)
    // 传入新义项名但不存在：停留在主定义或原状态，绝不空白报错。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [props.initialSheet, doc.id])

  useEffect(() => {
    if (sheets.some((s) => s.id === activeSheetId)) return
    setActiveSheetId(sheets[0]?.id ?? '')
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sheets, doc.id])

  const activeSheet = sheets.find((s) => s.id === activeSheetId) ?? sheets[0]
  const isMainSheet = activeSheet ? activeSheet.title.trim().toLowerCase() === doc.title.trim().toLowerCase() : false
  const activePlacement = activeSheet ? doc.items.find((p) => p.segmentId === activeSheet.id) : undefined
  const sources = useMemo(
    () =>
      conceptSheetEntries(ws, doc.title, allSources ? undefined : activeSheet?.title).filter(
        (s) => s.documentId !== doc.id,
      ),
    [ws, doc.title, allSources, activeSheet?.title],
  )
  const rowRefs = activeSheet ? rowRefsFor(ws, activeSheet.id, doc.id) : []
  const derivationLines: DerivationLine[] = activeSheet
    ? resolveDerivationLines(activeSheet.body, activePlacement?.derivationBlocks ?? [])
    : []

  function toggleDerivation(lineIndex: number, mode: 'one-sided' | 'two-sided') {
    if (!activePlacement || !activeSheet) return
    const live = liveBodySegment(activeSheet, activeSheet.body)
    const blocks = activePlacement.derivationBlocks ?? []
    const existing = blocks.findIndex((block) => anchorLine(live, block.anchor) === lineIndex)
    if (existing >= 0) {
      const next = blocks.filter((_, i) => i !== existing)
      props.updateSheetPlacement(activePlacement.id, { derivationBlocks: next.length ? next : undefined })
      return
    }
    const anchor = anchorForLine(activeSheet.body, lineIndex)
    if (!anchor) return
    props.updateSheetPlacement(activePlacement.id, { derivationBlocks: [...blocks, { anchor, mode }] })
  }
  function setDerivationMode(lineIndex: number, mode: 'one-sided' | 'two-sided') {
    if (!activePlacement || !activeSheet?.body) return
    const live = liveBodySegment(activeSheet, activeSheet.body)
    const blocks = (activePlacement.derivationBlocks ?? []).map((block) =>
      anchorLine(live, block.anchor) === lineIndex ? { ...block, mode } : block,
    )
    props.updateSheetPlacement(activePlacement.id, { derivationBlocks: blocks })
  }

  return (
    <div className="concept-page">
      <div className="concept-page-head">
        {editingTitle ? (
          <input
            autoFocus
            className="concept-title-input"
            defaultValue={doc.title}
            onBlur={(e) => {
              const next = e.target.value.trim()
              if (next && next !== doc.title) props.editTitle(next)
              setEditingTitle(false)
            }}
            onKeyDown={(e) => {
              if (e.key === 'Enter') (e.target as HTMLInputElement).blur()
              if (e.key === 'Escape') setEditingTitle(false)
            }}
          />
        ) : (
          <h1 className="concept-title" onDoubleClick={() => setEditingTitle(true)}>
            {doc.title}
          </h1>
        )}
        {doc.description && <p className="concept-desc">{doc.description}</p>}
      </div>

      <div className="concept-sheet-bar" role="tablist" aria-label="义项标签页">
        {sheets.map((sheet) => (
          <button
            key={sheet.id}
            role="tab"
            aria-selected={sheet.id === activeSheet?.id}
            className={'concept-sheet-tab' + (sheet.id === activeSheet?.id ? ' on' : '')}
            onClick={() => {
              setActiveSheetId(sheet.id)
              setAllSources(false)
            }}
            onDoubleClick={() => {
              const next = window.prompt('重命名义项', sheet.title)
              if (next && next.trim() && next.trim() !== sheet.title) props.renameSheet(sheet.id, next.trim())
            }}
          >
            <span className="concept-sheet-name">{sheet.title}</span>
            {sheet.id === activeSheet?.id && (
              <span
                className="concept-sheet-edit"
                role="button"
                aria-label={'重命名义项「' + sheet.title + '」'}
                title="重命名义项"
                onClick={(e) => {
                  e.stopPropagation()
                  const next = window.prompt('重命名义项', sheet.title)
                  if (next && next.trim() && next.trim() !== sheet.title) props.renameSheet(sheet.id, next.trim())
                }}
              >
                <Pencil size={11} />
              </span>
            )}
            {sheets.length > 1 && (
              <span
                className="concept-sheet-del"
                role="button"
                aria-label={'删除义项「' + sheet.title + '」'}
                title="删除此义项"
                onClick={(e) => {
                  e.stopPropagation()
                  if (window.confirm('删除义项「' + sheet.title + '」？至少保留一个义项。')) props.removeSheet(sheet.id)
                }}
              >
                <X size={11} />
              </span>
            )}
          </button>
        ))}
        <button
          className="concept-sheet-add"
          title="新建义项"
          onClick={() => {
            const next = window.prompt('新建义项名称（如「信号处理」「概率论」）', '')
            if (next && next.trim()) props.createSheet(next.trim())
          }}
        >
          <Plus size={13} /> 新建义项
        </button>
      </div>

      <div className="concept-body">
        {activeSheet ? (
          <LogseqOutliner
            key={activeSheet.id}
            initial={activeSheet.body}
            onConcept={props.onConcept}
            conceptCandidates={props.conceptCandidates}
            resolveConceptPreview={props.resolveConceptPreview}
            segmentId={activeSheet.id}
            rowRefs={rowRefs}
            onOpenRowRef={(segmentId, line) => {
              const source = ws.segments[segmentId]
              if (source) props.onInspect(source)
              void line
            }}
            formula={{ formulaAttachments: ws.formulaAttachments }}
            derivationLines={derivationLines}
            onToggleDerivationBlock={toggleDerivation}
            onSetDerivationMode={setDerivationMode}
            renderDerivationBlock={({ rowId, body, mode, onChange, onModeChange, onClose }) => (
              <DerivationOutliner
                key={rowId}
                embedded
                mode={mode}
                onModeChange={onModeChange}
                onCloseEmbedded={onClose}
                initial={body}
                onConcept={props.onConcept}
                segmentId={activeSheet.id}
                onChange={onChange}
              />
            )}
            onChange={(nextBody) => props.editBody(activeSheet.id, nextBody)}
          />
        ) : (
          <div className="concept-empty">
            <p>这个义项还没有正文，开始书写即可。</p>
            <button
              className="btn primary"
              onClick={() => props.ensureMainSheet('')}
            >
              撰写主定义
            </button>
          </div>
        )}
      </div>

      <div className="concept-sources">
        <div className="concept-sources-head">
          <h3>
            <Link2 size={14} />
            {allSources ? '全部关联出处' : '当前义项关联出处'}
            <small>{sources.length}</small>
          </h3>
          <button className="concept-sources-toggle" onClick={() => setAllSources((v) => !v)}>
            {allSources ? '只看当前义项' : '查看全部关联出处'}
          </button>
        </div>
        {sources.length ? (
          <div className="concept-source-list">
            {sources.map((s) => (
              <button key={s.id} className="concept-source-item" onClick={() => props.onInspect(s)}>
                <FileText size={13} />
                <b>{s.title}</b>
                <span>{ws.documents.find((d) => d.id === s.documentId)?.title}</span>
                <ChevronRight size={13} />
              </button>
            ))}
          </div>
        ) : (
          <p className="muted">还没有文档碎片引用这个概念{allSources ? '' : '义项'}。</p>
        )}
      </div>
    </div>
  )
}
