import { Marginalia } from './Manuscript'
import { Icon } from '../folio/Icon'
import {
  ArrowDownLeft,
  ArrowUpRight,
  BookOpen,
  ChevronDown,
  ChevronRight,
  CircleDot,
  FileText,
  Fingerprint,
  GitBranch,
  GripVertical,
  Layers3,
  Link2,
  Pencil,
  Plus,
  Search,
  Unlink,
  X,
} from 'lucide-react'
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import {
  buildReadingPlan,
  conceptEntries,
  conceptSheetEntries,
  conceptSheets,
  DEFAULT_ROW_REF_CONTEXT_LINES,
  plugins,
  referenceCount,
  rowRefsFor,
  getSliceLine,
  placementTitle,
  slicePatch,
  searchSegments,
  type Link,
  type NoteDocument,
  type Placement,
  type ReadingBlock,
  type Segment,
  type Source,
  type Workspace,
} from '../core'
import { MarkdownContent, type ConceptPreviewResolver, type FormulaRenderProps } from '../editor'
import { IconButton, RelationLinks, types } from './common'

export function SearchPanel({
  ws,
  doc,
  query,
  setQuery,
  close,
  reference,
  pullConcept,
  inspect,
  openDoc,
}: {
  ws: Workspace
  doc: NoteDocument
  query: string
  setQuery: (v: string) => void
  close: () => void
  reference: (id: string) => void
  pullConcept: (id: string) => void
  inspect: (s: Segment) => void
  openDoc: (id: string) => void
}) {
  const result = searchSegments(ws, query)
  const [scope, setScope] = useState<'all' | 'other'>('all')
  const visible = result.filter((s) => scope === 'all' || s.documentId !== doc.id)
  const docs = query.trim()
    ? ws.documents.filter((d) => d.title.toLowerCase().includes(query.trim().toLowerCase()))
    : []
  return (
    <aside className="dock">
      <div className="panel-heading">
        <h2>
          <Search />
          全库检索
        </h2>
        <IconButton label="关闭检索" onClick={close}>
          <X />
        </IconButton>
      </div>
      <label className="input-search">
        <Search />
        <input
          autoFocus
          placeholder="搜索标题、正文、#标签…"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
        />
      </label>
      <div className="pills">
        <button className={scope === 'all' ? 'selected' : ''} onClick={() => setScope('all')}>
          全部文档
        </button>
        <button className={scope === 'other' ? 'selected' : ''} onClick={() => setScope('other')}>
          其他文档
        </button>
      </div>
      <div className="dock-scroll">
        {!!docs.length && (
          <>
            <h4>文档与概念</h4>
            {docs.map((d) => (
              <div
                key={d.id}
                className="page-hit"
                draggable={d.kind === 'concept'}
                onDragStart={(e) => {
                  if (d.kind === 'concept') {
                    e.dataTransfer.setData('application/x-folio-concept', d.id)
                    e.dataTransfer.effectAllowed = 'copy'
                  }
                }}
              >
                <button className="list-row" onClick={() => openDoc(d.id)}>
                  {d.kind === 'concept' ? <Fingerprint /> : <FileText />}
                  {d.title}
                  <ChevronRight />
                </button>
                {d.kind === 'concept' && (
                  <IconButton label={'引用概念「' + d.title + '」'} onClick={() => pullConcept(d.id)}>
                    <Plus />
                  </IconButton>
                )}
              </div>
            ))}
          </>
        )}
        <h4>
          {query ? '匹配的碎片' : '库中的碎片'} <span>{visible.length}</span>
        </h4>
        {visible.map((s) => (
          <div
            className="search-hit"
            key={s.id}
            draggable
            onDragStart={(e) => {
              e.dataTransfer.setData('application/x-folio-segment', s.id)
              e.dataTransfer.effectAllowed = 'copy'
            }}
          >
            <div className="hit-top">
              <GripVertical size={14} />
              <button onClick={() => inspect(s)}>{s.title}</button>
              <IconButton label={'引用「' + s.title + '」'} onClick={() => reference(s.id)}>
                <Plus />
              </IconButton>
            </div>
            <small>
              <FileText />
              {ws.documents.find((d) => d.id === s.documentId)?.title}
            </small>
          </div>
        ))}
        {!visible.length && <p className="muted empty-line">没有匹配的碎片。</p>}
        {plugins
          .actions('command')
          .filter((a) => a.title.includes(query))
          .map((a) => (
            <button
              className="list-row"
              key={a.id}
              onClick={() => a.run({ workspace: ws, documentId: doc.id })}
            >
              {a.title}
            </button>
          ))}
      </div>
      <div className="dock-foot">
        <ArrowDownLeft size={14} /> 拖至画布或点 ＋ 引用到当前文档
      </div>
    </aside>
  )
}

export function Inspector({
  ws,
  doc,
  p,
  s,
  close,
  edit,
  onSource,
  onConcept,
  update,
  detach,
  remove,
  openSegment,
}: {
  ws: Workspace
  doc: NoteDocument
  p?: Placement
  s: Segment
  close: () => void
  edit: () => void
  onSource: (source: Source) => void
  onConcept: (name: string) => void
  update: (patch: Partial<Placement>) => void
  detach: () => void
  remove: () => void
  openSegment: (s: Segment) => void
}) {
  const origin = ws.documents.find((d) => d.id === s.documentId),
    Icon = types[s.kind].icon
  const linkedCount = ws.links.filter((l) => l.a === s.id || l.b === s.id).length
  const refs = referenceCount(ws, s.id)
  const [confirm, setConfirm] = useState(false)
  const isRef = p?.reference || s.documentId !== doc.id
  return (
    <aside className="dock detail">
      <div className="panel-heading">
        <h2>
          <Layers3 />
          碎片详情
        </h2>
        <IconButton label="关闭碎片详情" onClick={close}>
          <X />
        </IconButton>
      </div>
      <div className="dock-scroll">
        <span className="detail-kind">
          <Icon size={14} /> {types[s.kind].label}
        </span>
        <h2 className="detail-title">{s.title}</h2>
        <div className="detail-origin">
          <FileText />
          {origin?.title}
        </div>
        <MarkdownContent text={s.body} onConcept={onConcept} />
        {!!s.tags.length && (
          <div className="tag-wrap">
            {s.tags.map((t) => (
              <button key={t} onClick={() => onConcept(t)}>
                # {t}
              </button>
            ))}
          </div>
        )}
        {s.source?.type === 'pdf' && (
          <button className="source-button" onClick={() => onSource(s.source!)}>
            <BookOpen size={16} />
            查看 PDF 来源 · 第 {s.source.page || 1} 页<ArrowUpRight size={14} />
          </button>
        )}
        {s.source?.type === 'web' && (
          <button className="source-button" onClick={() => onSource(s.source!)}>
            <BookOpen size={16} />
            打开网页来源{typeof s.source.page === 'number' ? ` · 第 ${s.source.page} 页` : ''}
            <ArrowUpRight size={14} />
          </button>
        )}
        <button className="btn edit-detail" onClick={edit}>
          <Pencil />
          编辑源碎片
        </button>
        {refs > 0 && (
          <p className="subtle-note">
            <Link2 size={14} />
            源文件的修改会同步到 {refs} 处引用。
          </p>
        )}
        {isRef && p && (
          <section className="context-fields">
            <h4>当前文档的引用</h4>
            <label>
              外层切片
              <select
                value={getSliceLine(s, p) ?? ''}
                onChange={(e) =>
                  update(slicePatch(s, e.target.value === '' ? undefined : Number(e.target.value)))
                }
              >
                <option value="">概念标题</option>
                {s.body.split('\n').map((raw, i) => {
                  const line = raw.replace(/^\s*[-#>]+\s*/, '').trim()
                  if (!line || line.startsWith('$$') || line.startsWith('![')) return null
                  return (
                    <option key={i} value={i}>
                      {line.slice(0, 42)}
                    </option>
                  )
                })}
              </select>
            </label>
            <label>
              场景备注
              <textarea
                value={p.context || ''}
                onChange={(e) => update({ context: e.target.value })}
                placeholder="记下这个碎片在此处的用途…"
              />
            </label>
          </section>
        )}
        {linkedCount > 0 && (
          <section className="inspector-links">
            <h4>
              双向连接 <span>{linkedCount}</span>
            </h4>
            <RelationLinks ws={ws} segmentId={s.id} onOpen={openSegment} />
          </section>
        )}
        {p?.groupId && (
          <button className="btn" onClick={detach}>
            <Unlink />
            拆离组合
          </button>
        )}
        {p && (
          <div className="remove-area">
            {confirm ? (
              <>
                <p>{isRef ? '移除此处的引用？' : '从原文档删除这张碎片？'}</p>
                <button className="danger" onClick={remove}>
                  确认{isRef ? '移除' : '删除'}
                </button>
                <button className="text-btn" onClick={() => setConfirm(false)}>
                  取消
                </button>
              </>
            ) : (
              <button className="text-btn" onClick={() => setConfirm(true)}>
                {isRef ? '移除此引用' : '删除碎片'}
              </button>
            )}
          </div>
        )}
        {plugins.actions('contextMenu').map((a) => (
          <button
            className="list-row"
            key={a.id}
            onClick={() => a.run({ workspace: ws, documentId: doc.id, segmentId: s.id })}
          >
            {a.title}
          </button>
        ))}
      </div>
    </aside>
  )
}

export function Reading({
  showSource,
  starred,
  toggleStar,
  rename,
  linkCount,
  onClearFilters,
  ws,
  doc,
  items,
  links,
  inspect,
  onConcept,
  openSegment,
  onOpenRowRef,
  rowRefContextLines = DEFAULT_ROW_REF_CONTEXT_LINES,
  formula,
  resolveConceptPreview,
}: {
  showSource: (src?: Source) => void
  starred: boolean
  toggleStar: () => void
  rename: () => void
  linkCount: number
  onClearFilters?: () => void
  ws: Workspace
  doc: NoteDocument
  items: Placement[]
  links?: Link[]
  inspect: (p: Placement) => void
  onConcept: (name: string) => void
  openSegment?: (s: Segment) => void
  onOpenRowRef?: (segmentId: string, line?: number) => void
  rowRefContextLines?: number
  formula?: FormulaRenderProps
  resolveConceptPreview?: ConceptPreviewResolver
}) {
  const [expanded, setExpanded] = useState<Set<string>>(new Set())
  const plan = useMemo(() => buildReadingPlan(doc, links ?? ws.links, items), [doc, links, items])

  const toggleExpand = (id: string) =>
    setExpanded((old) => {
      const n = new Set(old)
      if (n.has(id)) n.delete(id)
      else n.add(id)
      return n
    })

  const renderPlacement = (p: Placement) => {
    const s = ws.segments[p.segmentId]
    if (!s) return null
    const folded = p.reference && !expanded.has(p.id)
    const rowRefs = rowRefsFor(ws, s.id, doc.id)
    return (
      <div className="reading-block" data-segment={s.id}>
        <div className="passage">
          <div className="reading-title">
            {p.reference && (
              <IconButton label={folded ? '展开引用' : '折叠引用'} onClick={() => toggleExpand(p.id)}>
                {folded ? <ChevronRight /> : <ChevronDown />}
              </IconButton>
            )}
            <h2 className={/^[「『“《]/.test(placementTitle(s, p)) ? 'hang' : undefined}>
              {placementTitle(s, p)}
            </h2>
            <IconButton label={'查看' + s.title} onClick={() => inspect(p)}>
              <Icon name="glass" />
            </IconButton>
          </div>
          {!folded && (
            <>
              <MarkdownContent
                text={s.body}
                onConcept={onConcept}
                rowRefs={rowRefs}
                onOpenRowRef={onOpenRowRef}
                rowRefContextLines={rowRefContextLines}
                formula={formula}
                segmentId={s.id}
                resolveConceptPreview={resolveConceptPreview}
              />
              {p.context && <blockquote>{p.context}</blockquote>}
            </>
          )}
          {p.reference && (
            <small className="origin-note">
              <Link2 />
              引用自 {ws.documents.find((d) => d.id === s.documentId)?.title}
            </small>
          )}
        </div>
        {!folded && <Marginalia ws={ws} segmentId={s.id} links={links} onOpen={openSegment} />}
      </div>
    )
  }

  const renderBlock = (block: ReadingBlock, index: number) => {
    if (block.isGroup) {
      return (
        <section key={'g-' + index} className="reading-splice">
          {block.placements.map((p) => (
            <div key={p.id} className="reading-splice-item">
              {renderPlacement(p)}
            </div>
          ))}
        </section>
      )
    }
    return <section key={'b-' + index}>{renderPlacement(block.placements[0])}</section>
  }

  const renderWithFrames = (blocks: ReadingBlock[]) => {
    const nodes: ReactNode[] = []
    let lastFrame: string | undefined
    blocks.forEach((block, i) => {
      if (block.frameTitle !== lastFrame) {
        if (block.frameTitle)
          nodes.push(
            <div key={'frame-' + i} className="reading-frame-header">
              {block.frameTitle}
            </div>,
          )
        lastFrame = block.frameTitle
      }
      nodes.push(renderBlock(block, i))
    })
    return nodes
  }

  return (
    <div className="reader-surface">
      <article className="paper">
        <header className="page-title">
          <div className="page-titling">
            <div className="page-name">
              <h1>{doc.title}</h1>
              <div className="page-meta-actions">
                <IconButton
                  label={starred ? '取消星标' : '添加星标'}
                  aria-pressed={starred}
                  onClick={toggleStar}
                >
                  <Icon name="star" size={18} />
                </IconButton>
                <IconButton label="编辑文档信息" onClick={rename}>
                  <Icon name="pencil" size={17} />
                </IconButton>
              </div>
            </div>
            {doc.pdfSource ? (
              <button
                className="page-source"
                onClick={() => showSource(doc.pdfSource)}
                title="查看 PDF 原文"
              >
                <Icon name="pdf" size={16} />
                <span>{doc.description || doc.pdfSource.label || '查看 PDF 原文'}</span>
                <Icon name="glass" size={14} />
              </button>
            ) : (
              doc.description && <p className="page-reference">{doc.description}</p>
            )}
            {onClearFilters && (
              <button className="page-clear" onClick={onClearFilters}>
                清除筛选 <X size={12} />
              </button>
            )}
          </div>
          <div className="page-stats">
            {items.length} 个碎片 <span aria-hidden="true">·</span> {linkCount} 条关联
          </div>
        </header>
        {renderWithFrames(plan.main)}
        {plan.supplemental.length > 0 && (
          <section className="supplement-section">
            <h3 className="supplement-heading">补充碎片</h3>
            {renderWithFrames(plan.supplemental)}
          </section>
        )}
        {!items.length && <p className="muted">这里会按磁吸顺序呈现文档中的碎片。</p>}
      </article>
    </div>
  )
}

export function Concepts({
  ws,
  select,
  openSegment,
  create,
}: {
  ws: Workspace
  select: (name: string) => void
  openSegment: (s: Segment) => void
  create: () => void
}) {
  const [query, setQuery] = useState('')
  const concepts = ws.documents.filter(
    (d) => d.kind === 'concept' && d.title.toLowerCase().includes(query.toLowerCase()),
  )
  return (
    <div className="hub">
      <div className="hub-header">
        <div>
          <span className="section-type">
            <Fingerprint />
            知识库
          </span>
          <h1>概念索引</h1>
          <p>按概念查看碎片及其来源。</p>
        </div>
        <button className="btn primary" onClick={create}>
          <Plus />
          新建概念
        </button>
      </div>
      <label className="input-search">
        <Search />
        <input placeholder="查找概念…" value={query} onChange={(e) => setQuery(e.target.value)} />
      </label>
      <div className="concept-grid">
        {concepts.map((d, i) => {
          const sheets = conceptSheets(ws, d.id)
          const entries = conceptEntries(ws, d.title)
          const sheetCount = sheets.length
          return (
            <div className={'concept-tile tint-' + (i % 4)} key={d.id}>
              <button className="concept-open" onClick={() => select(d.title)}>
                <Fingerprint />
                <ArrowUpRight />
              </button>
              <button className="concept-title" onClick={() => select(d.title)}>
                {d.title}
              </button>
              <small>
                {sheetCount > 1 ? `${sheetCount} 个义项 · ` : ''}
                {entries.length} 处关联
              </small>
              {sheets.length > 1 ? (
                sheets.slice(0, 3).map((s) => (
                  <button key={s.id} className="concept-entry" onClick={() => select(`${d.title}#${s.title}`)}>
                    <FileText />
                    {s.title}
                  </button>
                ))
              ) : (
                entries.slice(0, 2).map((s) => (
                  <button key={s.id} className="concept-entry" onClick={() => openSegment(s)}>
                    <FileText />
                    {s.title}
                  </button>
                ))
              )}
            </div>
          )
        })}
      </div>
      {!concepts.length && <p className="muted">没有匹配的概念。</p>}
    </div>
  )
}
export function ConceptSources({
  ws,
  doc,
  onInspect,
}: {
  ws: Workspace
  doc: NoteDocument
  onInspect: (s: Segment) => void
}) {
  const sources = conceptSheetEntries(ws, doc.title).filter((s) => s.documentId !== doc.id)
  return (
    <div className="concept-sources">
      <h3>
        <Link2 />
        关联出处 <small>{sources.length}</small>
      </h3>
      {sources.map((s) => (
        <button key={s.id} onClick={() => onInspect(s)}>
          <b>{s.title}</b>
          <span>{ws.documents.find((d) => d.id === s.documentId)?.title}</span>
          <ArrowUpRight />
        </button>
      ))}
    </div>
  )
}

export function Timeline({
  selected,
  selectStep,
  ws,
  doc,
  close,
  inspect,
}: {
  selected?: string
  selectStep: (id?: string) => void
  ws: Workspace
  doc: NoteDocument
  close: () => void
  inspect: (s: Segment) => void
}) {
  const events = ws.history.filter((h) => h.documentId === doc.id).sort((a, b) => b.at.localeCompare(a.at))
  const labels = {
    create: '记录碎片',
    reference: '引用碎片',
    magnetize: '磁吸拼接',
    detach: '拆离组合',
    remove: '移除碎片',
  }
  return (
    <aside className="dock timeline">
      <div className="panel-heading">
        <h2>
          <GitBranch />
          思维轨迹
        </h2>
        <IconButton label="关闭时间线" onClick={close}>
          <X />
        </IconButton>
      </div>
      {selected && (
        <button className="timeline-reset" onClick={() => selectStep(undefined)}>
          返回完整轨迹
        </button>
      )}
      <div className="dock-scroll">
        {events.map((h) => (
          <div key={h.id} className={'history-event ' + (selected === h.id ? 'chosen' : '')}>
            <CircleDot size={12} />
            <div>
              <small>
                {new Date(h.at).toLocaleString('zh-CN', {
                  month: '2-digit',
                  day: '2-digit',
                  hour: '2-digit',
                  minute: '2-digit',
                })}
              </small>
              <h4>
                <button
                  aria-pressed={selected === h.id}
                  onClick={() => selectStep(h.id)}
                  title="查看此刻的拼接顺序"
                >
                  {labels[h.action]} <span>· {h.order.length} 个碎片</span>
                </button>
              </h4>
              <button disabled={!ws.segments[h.segmentId]} onClick={() => inspect(ws.segments[h.segmentId])}>
                {ws.segments[h.segmentId]?.title || '已移除的碎片'}
              </button>
              {h.targetId && <p>↳ {ws.segments[h.targetId]?.title || '已移除的碎片'}</p>}
            </div>
          </div>
        ))}
        {!events.length && <p className="muted">尚无记录。</p>}
      </div>
    </aside>
  )
}

export function PluginPanel({
  ws,
  doc,
  id,
  close,
}: {
  ws: Workspace
  doc: NoteDocument
  id: string
  close: () => void
}) {
  const mount = useRef<HTMLDivElement>(null),
    panel = plugins.panels().find((p) => p.id === id)
  useEffect(() => {
    if (panel && mount.current) return panel.mount(mount.current, { workspace: ws, documentId: doc.id })
  }, [panel, ws, doc.id])
  return (
    <aside className="dock">
      <div className="panel-heading">
        <h2>{panel?.title}</h2>
        <IconButton label="关闭插件面板" onClick={close}>
          <X />
        </IconButton>
      </div>
      <div ref={mount} />
    </aside>
  )
}
