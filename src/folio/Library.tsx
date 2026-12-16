import { useMemo, useRef, useState, type KeyboardEvent } from 'react'
import type { NoteDocument, Workspace } from '../core/model'
import { namedConcepts, searchSegments } from '../core/workspace'
import { Brand, Icon } from './Icon'
import './library.css'

interface LibraryProps {
  ws: Workspace
  doc: NoteDocument
  path: string
  onOpen: () => void
  onNew: () => void
  onSelect: (id: string, segmentId?: string) => void
  onAdvanced: (panel?: string) => void
  onClose: () => void
}

// Shared with the full workspace. Favorites belong to a particular vault.
function readStars(key: string): Set<string> {
  try {
    const ids: unknown = JSON.parse(localStorage.getItem(key) || '[]')
    if (Array.isArray(ids)) return new Set(ids.filter((id) => typeof id === 'string'))
  } catch {
    /* Storage may be unavailable in private browsing. */
  }
  return new Set()
}

function Match({ text, query }: { text: string; query: string }) {
  const start = query ? text.toLowerCase().indexOf(query) : -1
  if (start < 0) return text
  const end = start + query.length
  return (
    <>
      {text.slice(0, start)}
      <span className="library-hit">{text.slice(start, end)}</span>
      {text.slice(end)}
    </>
  )
}

export function Library(props: LibraryProps) {
  return <VaultLibrary key={props.path} {...props} />
}

function VaultLibrary({ ws, doc, path, onOpen, onNew, onSelect, onAdvanced, onClose }: LibraryProps) {
  const key = 'folio.ui.stars.' + path
  const [stars, setStars] = useState(() => readStars(key))
  const [starredOnly, setStarredOnly] = useState(false)
  const [search, setSearch] = useState('')
  const [tag, setTag] = useState('')
  const [limit, setLimit] = useState(24)
  const input = useRef<HTMLInputElement>(null)
  const results = useRef<HTMLElement>(null)
  const query = search.trim().toLowerCase()
  const filtering = Boolean(query || tag)
  const index = useMemo(() => {
    const owners = new Map(ws.documents.map((d) => [d.id, d]))
    const papers: NoteDocument[] = []
    const notes: NoteDocument[] = []
    for (const d of ws.documents) {
      if (d.kind !== 'document') continue
      const pdf = d.pdfSource || d.items.some((i) => ws.segments[i.segmentId]?.source?.type === 'pdf')
      if (pdf) papers.push(d)
      else notes.push(d)
    }
    const tags = new Set<string>()
    for (const s of Object.values(ws.segments)) {
      for (const t of s.tags) if (t) tags.add(t)
    }
    return { owners, papers, notes, tags: [...tags] }
  }, [ws.documents, ws.segments])

  const matches = useMemo(() => {
    if (!query && !tag) return []
    const segments = query ? searchSegments(ws, query) : Object.values(ws.segments)
    return segments.filter(
      (s) =>
        index.owners.has(s.documentId) &&
        (!tag || namedConcepts(s).some(name => name === tag || name.startsWith(tag + '/'))) &&
        (!starredOnly || stars.has(s.documentId)),
    )
  }, [query, tag, starredOnly, stars, ws, index])

  function toggleStar(id: string) {
    const next = new Set(stars)
    if (next.has(id)) next.delete(id)
    else next.add(id)
    setStars(next)
    try {
      localStorage.setItem(key, JSON.stringify([...next]))
    } catch {
      /* Keep the in-memory selection. */
    }
  }

  function filter(value: string, selected = '') {
    setSearch(value)
    setTag(selected)
    setLimit(24)
  }

  function showDocuments(starsOnly: boolean) {
    filter('')
    setStarredOnly(starsOnly)
    results.current?.querySelectorAll('details').forEach((folder) => {
      folder.open = true
    })
  }

  function navigate(e: KeyboardEvent<HTMLElement>) {
    if (e.nativeEvent.isComposing) return
    if (e.key === 'Escape' && (search || tag || starredOnly)) {
      e.preventDefault()
      e.stopPropagation()
      if (search || tag) filter('')
      else setStarredOnly(false)
      input.current?.focus()
      return
    }
    if (!filtering) return
    const inSearch = e.target === input.current
    if (!inSearch && !(e.target as Element).matches('[data-library-result]')) return
    if (!['ArrowDown', 'ArrowUp'].includes(e.key) && !(inSearch && e.key === 'Enter')) return
    const buttons = Array.from(
      results.current?.querySelectorAll<HTMLButtonElement>('[data-library-result]') ?? [],
    )
    if (!buttons.length) return
    e.preventDefault()
    if (e.key === 'Enter') buttons[0].click()
    else {
      const i = inSearch ? -1 : buttons.indexOf(e.target as HTMLButtonElement)
      if (e.key === 'ArrowDown') buttons[Math.min(i + 1, buttons.length - 1)].focus()
      else if (i === 0) input.current?.focus()
      else buttons[i < 0 ? buttons.length - 1 : i - 1].focus()
    }
  }

  function documentRow(d: NoteDocument) {
    const starred = stars.has(d.id)
    const action = (starred ? '取消星标' : '添加星标') + ' · ' + d.title
    return (
      <div key={d.id} className="library-row" data-current={doc.id === d.id || undefined}>
        <button
          type="button"
          className="library-document"
          data-library-result=""
          title={d.title}
          aria-current={doc.id === d.id ? 'page' : undefined}
          onClick={() => onSelect(d.id)}
        >
          <Icon name="leaf" />
          <span>
            <Match text={d.title} query={query} />
          </span>
        </button>
        <button
          type="button"
          className="library-star"
          aria-label={action}
          title={action}
          aria-pressed={starred}
          onClick={() => toggleStar(d.id)}
        >
          <Icon name="star" />
        </button>
      </div>
    )
  }

  const allowed = (d: NoteDocument) => !starredOnly || stars.has(d.id)
  const papers = index.papers.filter(allowed)
  const notes = index.notes.filter(allowed)
  const documents = tag
    ? []
    : [...papers, ...notes].filter((d) =>
        [d.title, d.pdfSource?.label, d.description].some((value) => value?.toLowerCase().includes(query)),
      )
  const noHits = !documents.length && !matches.length
  return (
    <aside id="library" className="library-panel" aria-label="文库" onKeyDown={navigate}>
      <header className="bar brand">
        <div>
          <Brand />
          拾序<em lang="en">Folio</em>
        </div>
        <button type="button" className="collapse" aria-keyshortcuts={'Control+\\ Meta+\\'} aria-label="收起文库" title="收起文库" onClick={onClose}>
          <Icon name="side" />
        </button>
      </header>
      <nav aria-label="浏览文库">
        <label className="search">
          <Icon name="search" />
          <input
            ref={input}
            type="search"
            name="library"
            autoComplete="off"
            placeholder="搜索文库…"
            aria-label="搜索文库"
            aria-keyshortcuts="Control+k Meta+k"
            value={search}
            onChange={(e) => filter(e.currentTarget.value)}
          />
          <kbd>{/Mac/.test(navigator.platform) ? '⌘ K' : 'Ctrl K'}</kbd>
        </label>
        <div className="shortcuts">
          <button type="button" className="library-open" onClick={onOpen}>
            <Icon name="pdf" />
            打开 PDF
          </button>
          <button type="button" onClick={() => showDocuments(false)}>
            <Icon name="library" />
            全部文档
          </button>
          <button type="button" aria-pressed={starredOnly} onClick={() => showDocuments(!starredOnly)}>
            <Icon name="star" />
            星标
          </button>
          <button type="button" onClick={() => onAdvanced('concepts')}>
            <Icon name="concept" />
            概念索引
          </button>
        </div>
        <section ref={results} className="folders" aria-label="文档与碎片">
          <h2>
            <span>{tag || (query ? '搜索结果' : starredOnly ? '星标文档' : '我的文档')}</span>
            <button type="button" title="新建文档" aria-label="新建文档" onClick={onNew}>
              <Icon name="plus" size={16} />
            </button>
          </h2>
          {filtering ? (
            <div className="library-results">
              {documents.map(documentRow)}
              {matches.slice(0, limit).map((s) => {
                const owner = index.owners.get(s.documentId)!
                const label = s.title || s.body.trim().slice(0, 100) || '未命名碎片'
                return (
                  <button
                    key={s.id}
                    type="button"
                    className="library-segment"
                    draggable
                    onDragStart={(e) => {
                      e.dataTransfer.setData('application/x-folio-segment', s.id)
                      e.dataTransfer.effectAllowed = 'copy'
                    }}
                    data-library-result=""
                    title={label}
                    onClick={() => onSelect(owner.id, s.id)}
                  >
                    <Icon name={s.kind === 'formula' ? 'sigma' : 'quote'} size={16} />
                    <span>
                      <span>
                        <Match text={label} query={query} />
                      </span>
                      <small>{owner.title}</small>
                    </span>
                  </button>
                )
              })}
              {matches.length > limit && (
                <button type="button" className="library-more" onClick={() => setLimit(limit + 24)}>
                  显示更多碎片
                </button>
              )}
            </div>
          ) : (
            [
              { title: '论文精读', items: papers },
              { title: '笔记', items: notes },
            ].map(
              ({ title, items }) =>
                items.length > 0 && (
                  <details key={title} open>
                    <summary>
                      <Icon name="right" />
                      <Icon name="folder" />
                      {title}
                    </summary>
                    <div className="tree">{items.map(documentRow)}</div>
                  </details>
                ),
            )
          )}
          {noHits && (
            <p role="status" className="empty">
              {filtering ? '没有匹配的内容' : starredOnly ? '还没有星标文档' : '还没有文档'}
            </p>
          )}
        </section>
        {index.tags.length > 0 && !query && (
          <section className="tags">
            <h2>标签</h2>
            {index.tags.map((t) => (
              <button
                key={t}
                type="button"
                title={t}
                aria-pressed={tag === t}
                onClick={() => {
                  setStarredOnly(false)
                  filter('', t === tag ? '' : t)
                }}
              >
                <i aria-hidden="true" />
                <span>{t}</span>
              </button>
            ))}
          </section>
        )}
      </nav>
      <footer>
        <button
          type="button"
          className="library-vault"
          title={path || '本地笔记库'}
          onClick={() => onAdvanced('library')}
        >
          <Icon name="case" />
          本地笔记库
          <Icon name="down" />
        </button>
        <button
          type="button"
          className="options"
          title="设置"
          aria-label="设置"
          onClick={() => onAdvanced('settings')}
        >
          <Icon name="settings" />
        </button>
      </footer>
    </aside>
  )
}
