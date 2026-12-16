import { useDeferredValue, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { archiveAsset, imageMarkdown } from '../editor/assets'
import { writeClipboardText } from '../utils/clipboard'
import katex from 'katex'
import {
  canonicalPlacement,
  conceptEntries,
  referenceCount,
  searchSegments,
  type LinkKind,
  type NoteDocument,
  type Placement,
  type SegmentDraft,
  type Source,
  type Workspace,
} from '../core'
import { InlineContent, MarkdownContent } from '../editor/MarkdownContent'
import { Icon } from './Icon'
import { readTheme, saveTheme } from '../services/preferences'
import './popup.css'

type ComposePanel = { type: 'compose'; placement?: Placement; formula?: boolean }
export type Panel =
  | { type: 'tools' | 'settings' | 'new' | 'reference' }
  | ComposePanel
  | { type: 'delete'; placement: Placement }
  | { type: 'concept'; name: string }

interface Props {
  panel: Panel
  ws: Workspace
  doc: NoteDocument
  setPanel: (panel?: Panel) => void
  link: (from: string, to: string, kind: LinkKind) => void
  formulaAction: (id: string, action: 'retry' | 'promote' | 'revert') => void
  derive: (placement: Placement, line: number) => void
  save: (draft: SegmentDraft, placement?: Placement) => void
  create: (title: string) => void
  remove: (placement: Placement) => void
  reference: (id: string) => void
  onCapture: () => void
  onAdvanced: (name: string, segment?: string) => void
  onSource: (source: Source) => void
  undo: (redo?: boolean) => void
  canUndo: boolean
  canRedo: boolean
  arrange: () => void
  grid: boolean
  magnet: boolean
  setGrid: (grid: boolean) => void
  setMagnet: (magnet: boolean) => void
  open: () => void
}

const modifier = /Mac/.test(navigator.platform) ? '⌘' : 'Ctrl '
const clamp = (n: number, low: number, high: number) => Math.max(low, Math.min(n, high))

function position(dialog: HTMLDialogElement, panel: Panel, origin: Element | null) {
  if (window.innerWidth <= 800) {
    dialog.style.left = ''
    dialog.style.top = ''
    return
  }
  const w = dialog.offsetWidth,
    h = dialog.offsetHeight
  let x = (window.innerWidth - w) / 2,
    y = (window.innerHeight - h) / 2
  if (panel.type === 'tools') {
    const button = document.querySelector('.writing .options')?.getBoundingClientRect()
    if (button) {
      x = button.right - w
      y = button.bottom + 8
    }
  } else if (panel.type === 'compose') {
    const studio = document.querySelector('.studio')?.getBoundingClientRect()
    const id = panel.placement?.id
    const piece =
      id && document.querySelector('.part[data-id="' + CSS.escape(id) + '"]')?.getBoundingClientRect()
    if (studio)
      x = clamp(
        piece ? piece.left : studio.left + (studio.width - w) / 2,
        studio.left + 12,
        studio.right - w - 12,
      )
    // Keep the caret stationary as a preview appears or changes height.
    y = piece ? piece.top : window.innerHeight * 0.456 - Math.min(h, 270) / 2
  } else if (panel.type === 'reference') {
    y = (window.innerHeight - Math.min(603, window.innerHeight * 0.46 + 185)) / 2
  } else if (panel.type === 'concept' && origin?.matches('.en-concept,.linknote,.fv-reference')) {
    const anchor = origin.getBoundingClientRect()
    x = anchor.left + (anchor.width - w) / 2
    y = anchor.bottom + 10 + h < window.innerHeight - 20 ? anchor.bottom + 10 : anchor.top - h - 12
  }
  dialog.style.left = Math.round(clamp(x, 10, window.innerWidth - w - 10)) + 'px'
  dialog.style.top = Math.round(clamp(y, 12, window.innerHeight - h - 12)) + 'px'
}

export function Popup(props: Props) {
  const { panel, setPanel } = props
  const ref = useRef<HTMLDialogElement>(null)
  const [deleting, setDeleting] = useState(false)
  useLayoutEffect(() => {
    const dialog = ref.current!
    const origin = document.activeElement
    const place = () => position(dialog, panel, origin)
    dialog.showModal()
    place()
    const field = dialog.querySelector<HTMLElement>('[data-initial]')
    field?.focus({ preventScroll: true })
    if (field instanceof HTMLTextAreaElement && panel.type === 'compose' && panel.formula && !panel.placement)
      field.select()
    const observer = new ResizeObserver(place)
    observer.observe(dialog)
    window.addEventListener('resize', place)
    const motion = matchMedia('(prefers-reduced-motion: reduce)').matches
      ? undefined
      : dialog.animate(
          [
            {
              transform: 'translateY(' + (panel.type === 'tools' ? -4 : 5) + 'px) scale(.994)',
              opacity: 0.3,
            },
            { transform: 'none', opacity: 1 },
          ],
          { duration: 154, easing: 'cubic-bezier(.2,.76,.17,1)' },
        )
    return () => {
      window.removeEventListener('resize', place)
      observer.disconnect()
      motion?.cancel()
      dialog.close()
    }
  }, [panel])

  useLayoutEffect(() => {
    if (panel.type === 'compose')
      ref.current?.querySelector<HTMLElement>('[data-initial]')?.focus({ preventScroll: true })
  }, [deleting, panel.type])
  return (
    <dialog
      className="dialog-layer folio-popup"
      data-panel={panel.type}
      aria-labelledby="popupTitle"
      ref={ref}
      onCancel={(e) => {
        e.preventDefault()
        if (deleting) setDeleting(false)
        else setPanel(undefined)
      }}
      onClick={(e) => {
        if (e.target !== e.currentTarget || panel.type === 'compose' || panel.type === 'new') return
        const r = e.currentTarget.getBoundingClientRect()
        if (e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom)
          setPanel(undefined)
      }}
    >
      {panel.type === 'compose' ? (
        <Composer {...props} panel={panel} deleting={deleting} setDeleting={setDeleting} />
      ) : panel.type === 'delete' ? (
        <DeletePanel {...props} placement={panel.placement} cancel={() => setPanel(undefined)} />
      ) : panel.type === 'new' ? (
        <NewDocument {...props} />
      ) : panel.type === 'reference' || panel.type === 'concept' ? (
        <References {...props} />
      ) : (
        <Options {...props} />
      )}
    </dialog>
  )
}

function NewDocument({ setPanel, create, open }: Props) {
  const [name, setName] = useState('')
  return (
    <form
      onSubmit={(e) => {
        e.preventDefault()
        if (name.trim()) {
          create(name.trim())
          setPanel(undefined)
        }
      }}
    >
      <h2 id="popupTitle">新建文档</h2>
      <div className="fields">
        <input
          data-initial
          name="title"
          aria-label="文档名称"
          placeholder="文档名称…"
          autoComplete="off"
          value={name}
          onChange={(e) => setName(e.target.value)}
        />
      </div>
      <div className="actions">
        <button
          type="button"
          className="popup-link"
          data-action="open"
          onClick={() => {
            setPanel(undefined)
            open()
          }}
        >
          打开 PDF
        </button>
        <button value="cancel" type="button" onClick={() => setPanel(undefined)}>
          取消
        </button>
        <button value="accept" disabled={!name.trim()}>
          新建
        </button>
      </div>
    </form>
  )
}

function DeletePanel({
  ws,
  placement,
  cancel,
  remove,
  setPanel,
}: Props & { placement: Placement; cancel: () => void }) {
  const segment = ws.segments[placement.segmentId]
  const original = canonicalPlacement(ws, placement.segmentId)?.id === placement.id
  const blocked = original && referenceCount(ws, placement.segmentId)
  const action = original ? '删除碎片' : '移除引用'
  return (
    <>
      <h2 id="popupTitle">{blocked ? '碎片仍被引用' : action}</h2>
      <div className="fields">
        <p>「{segment.title}」</p>
        <p className="caption">
          {blocked
            ? '这条碎片有 ' + blocked + ' 处引用，请先移除引用。'
            : original
              ? '碎片和相关连线会一起删除。可在画布选项中撤销。'
              : '仅移除画布中的这处引用，原碎片会保留。'}
        </p>
      </div>
      <div className="actions">
        <button data-initial type="button" value="cancel" onClick={cancel}>
          {blocked ? '知道了' : '取消'}
        </button>
        {!blocked && (
          <button
            type="button"
            value="accept"
            className="popup-danger"
            onClick={() => {
              remove(placement)
              setPanel(undefined)
            }}
          >
            {action}
          </button>
        )}
      </div>
    </>
  )
}

const example = String.raw`R(\theta) = \begin{pmatrix}\cos\theta & -\sin\theta \\ \sin\theta & \cos\theta \end{pmatrix}`
function formulaPreview(raw: string) {
  const latex = raw
    .trim()
    .replace(/^\$\$([\s\S]*)\$\$$|^\$([^$]*)\$$/, (_, block, inline) => block ?? inline)
    .trim()
  if (!latex) return
  try {
    const html = katex.renderToString(latex, {
      displayMode: true,
      trust: false,
      strict: 'ignore',
      maxSize: 8,
      maxExpand: 600,
    })
    return { html, markdown: '$$' + latex + '$$' }
  } catch {
    return
  }
}

function Composer(
  props: Props & { panel: ComposePanel; deleting: boolean; setDeleting: (value: boolean) => void },
) {
  const {
    ws,
    panel: { placement, formula },
    save,
    setPanel,
    onAdvanced,
    deleting,
    setDeleting,
  } = props
  const segment = placement && ws.segments[placement.segmentId]
  const formulaLine = segment?.body.split('\n').findIndex((line) => /\$.+\$/.test(line)) ?? -1
  const [copyStatus, setCopyStatus] = useState('')
  const attachments = segment ? Object.values(ws.formulaAttachments ?? {}).filter((a) => a.cardId === segment.id) : []
  // A formula card may also contain prose, multiple equations or a pasted image.
  // Only unwrap a single standalone equation for the dedicated LaTeX editor.
  const equation = segment?.kind === 'formula' && /^\s*\$\$((?:(?!\$\$)[\s\S])+)\$\$\s*$/.exec(segment.body)
  const math = !!equation || !!formula
  const initial = equation ? equation[1].trim() : (segment?.body ?? (math ? example : ''))
  // Follow asynchronous recognition until the user starts editing.
  const [editedBody, setBody] = useState<string>()
  const body = editedBody ?? initial
  const [editedTitle, setTitle] = useState<string>()
  const title = editedTitle ?? segment?.title ?? ''
  const [pasting, setPasting] = useState(false)
  const [pasteError, setPasteError] = useState('')
  async function pasteImage(field: HTMLTextAreaElement, file: File) {
    const { selectionStart, selectionEnd, value } = field
    setPasting(true)
    setPasteError('')
    try {
      const path = await archiveAsset(file, file.name || '粘贴图片.png')
      if (!field.isConnected) return
      if (field.value !== value) {
        setPasteError('正文已更新，请重新粘贴图片。')
        return
      }
      const md = imageMarkdown(path, file.name || '粘贴图片')
      setBody(value.slice(0, selectionStart) + md + value.slice(selectionEnd))
      const caret = selectionStart + md.length
      requestAnimationFrame(() => {
        if (field.isConnected && document.activeElement === field) field.setSelectionRange(caret, caret)
      })
    } catch {
      setPasteError('图片保存失败，请检查笔记库存储空间后重试。')
    } finally {
      setPasting(false)
    }
  }
  const preview = useDeferredValue(body)
  const formatted = /(?:\$|\[\[|!\[|\*|__|\x60|#|^\s*[-+]\s)/m.test(preview)
  const rendered = useMemo(() => (math ? formulaPreview(body) : undefined), [body, math])
  const valid = !pasting && (!placement || !!title.trim()) && (math ? !!rendered : !!segment || !!body.trim())
  const dirty = pasting || body !== initial || title !== (segment?.title || '')
  const count = segment ? referenceCount(ws, segment.id) : 0
  function commit(advanced = false) {
    if (!valid) return
    if (dirty || !segment) {
      const first = body.trim().split('\n', 1)[0]
      const image = /^!\[([^\]]*)\]\(<assets\/[^>]+>\)$/.exec(first)
      const fallback = math ? '公式' : image ? image[1] || '图片' : Array.from(first).slice(0, 48).join('')
      const draft: SegmentDraft = {
        title: title.trim() || fallback,
        body: segment && body === initial ? segment.body : (rendered?.markdown ?? body),
      }
      // editSegment applies a patch, preserving tags, source anchors, kind and color.
      if (!segment) draft.kind = math ? 'formula' : image ? 'image' : 'text'
      save(draft, placement)
    }
    setPanel(undefined)
    if (advanced && placement) onAdvanced('editor', placement.segmentId)
  }
  if (deleting && placement)
    return <DeletePanel {...props} placement={placement} cancel={() => setDeleting(false)} />
  return (
    <form
      onSubmit={(e) => {
        e.preventDefault()
        commit()
      }}
      onKeyDown={(e) => {
        if ((e.ctrlKey || e.metaKey) && e.key === 'Enter' && !e.nativeEvent.isComposing) {
          e.preventDefault()
          commit()
        }
      }}
    >
      <h2>
        <Icon name={math ? 'sigma' : 'pencil'} />
        <span id="popupTitle">
          {placement ? '编辑' : '新建'}
          {math ? '公式' : '碎片'}
        </span>
        {placement && (
          <button
            type="button"
            className="popup-subtle"
            data-action="editor"
            disabled={!valid}
            onClick={() => commit(true)}
          >
            {dirty ? '保存并高级编辑' : '高级编辑'}
            <Icon name="glass" />
          </button>
        )}
      </h2>
      <div className="fields">
        <input
          name="title"
          aria-label="碎片标题"
          placeholder={placement ? '碎片标题…' : '标题（选填）…'}
          autoComplete="off"
          value={title}
          onChange={(e) => setTitle(e.target.value)}
        />
        <textarea
          name="note"
          rows={4}
          aria-label="碎片内容"
          autoComplete="off"
          data-initial
          className={math ? 'math-input' : ''}
          spellCheck={!math}
          placeholder={math ? '输入 LaTeX 公式…' : '写下想法…'}
          value={body}
          readOnly={pasting}
          aria-busy={pasting}
          onPaste={(e) => {
            if (math || pasting) return
            const image = Array.from(e.clipboardData.files).find(file => file.type.startsWith('image/'))
            if (!image) return
            e.preventDefault()
            void pasteImage(e.currentTarget, image)
          }}
          onChange={(e) => setBody(e.target.value)}
        />
        {pasteError && <p className="message-error" role="alert">{pasteError}</p>}
        {math ? (
          rendered ? (
            <div
              className="preview"
              aria-label="公式预览"
              dangerouslySetInnerHTML={{ __html: rendered.html }}
            />
          ) : (
            body.trim() && (
              <p className="message-error" role="status">
                公式还不完整，请检查括号和命令。
              </p>
            )
          )
        ) : (
          formatted && (
            <div className="preview" aria-label="Markdown 预览">
              <MarkdownContent text={preview} />
            </div>
          )
        )}
        <div className="clip-actions">
          {placement && (
            <button type="button" className="popup-source" disabled={!body.trim()} onClick={() => {
              void writeClipboardText(rendered?.markdown ?? body).then(
                () => setCopyStatus('已复制'), () => setCopyStatus('复制失败，请手动复制'))
            }}>复制到剪贴板</button>
          )}
          {copyStatus && <span className="caption" role="status">{copyStatus}</span>}
          {attachments.map((a, i) => {
            const action = a.displayMode === 'latex' ? 'revert' : a.ocrStatus === 'ready' ? 'promote' : 'retry'
            if (action === 'retry' && !window.desktop?.ocr) return null
            return (
              <button type="button" key={a.id} className="popup-source" disabled={dirty}
                onClick={() => props.formulaAction(a.id, action)}>
                {attachments.length > 1 && '公式 ' + (i + 1) + ' · '}
                {action === 'revert' ? '切回原图' : action === 'promote' ? '转正为 LaTeX' : '重新识别公式'}
              </button>
            )
          })}
          {placement && (formulaLine >= 0 || !!placement.derivationBlocks?.length) && (
            <button type="button" className="popup-source" disabled={dirty}
              onClick={() => props.derive(placement, formulaLine)}>
              {placement.derivationBlocks?.length ? '继续自由推导' : '自由推导'}
              <Icon name="glass" />
            </button>
          )}
        </div>
        {segment && <Relations {...props} from={segment.id} dirty={dirty} />}
        {count > 0 && <p className="caption">修改会同步到 {count} 处引用。</p>}
      </div>
      <div className="actions">
        {placement && (
          <button type="button" data-action="delete" className="popup-link" onClick={() => setDeleting(true)}>
            {placement.reference ? '移除引用' : '删除'}
          </button>
        )}
        {!placement && <kbd className="save-hint">{modifier} ↵</kbd>}
        <button type="button" value="cancel" onClick={() => setPanel(undefined)}>
          取消
        </button>
        <button value="accept" disabled={!valid} aria-keyshortcuts="Control+Enter Meta+Enter">
          {placement ? '保存' : '添加到画布'}
          {placement && (
            <kbd className="save-hint" aria-hidden="true">
              {modifier} ↵
            </kbd>
          )}
        </button>
      </div>
    </form>
  )
}

function Relations({ from, doc, ws, dirty, link }: Props & { from: string; dirty: boolean }) {
  const [to, setTo] = useState('')
  const [kind, setKind] = useState<LinkKind>('derive')
  const [open, setOpen] = useState(false)
  if (doc.items.length < 2) return null
  const outgoing = ws.links.filter((l) => l.a === from)
  const selected = outgoing.find((l) => l.b === to)
  const foreign = selected?.documentId && selected.documentId !== doc.id
  return (
    <details className="clip-links" onToggle={(e) => setOpen(e.currentTarget.open)}>
      <summary>碎片关系</summary>
      {open && (
        <div className="clip-actions">
          <select aria-label="关联到碎片" name="target" value={to} onChange={(e) => {
            setTo(e.target.value)
            setKind(outgoing.find((l) => l.b === e.target.value)?.kind ?? 'derive')
          }}>
            <option value="">选择目标碎片…</option>
            {[...new Set(doc.items.map((p) => p.segmentId))].filter((id) => id !== from).map((id) =>
              <option key={id} value={id}>{ws.segments[id]?.title}</option>,
            )}
          </select>
          <select aria-label="关系类型" name="relation" value={kind}
            onChange={(e) => setKind(e.target.value as LinkKind)}>
            <option value="derive">推导</option>
            <option value="hierarchy">层级</option>
            <option value="parallel">平行</option>
          </select>
          <button type="button" className="popup-source"
            disabled={dirty || !to || !!foreign || selected?.kind === kind}
            onClick={() => link(from, to, kind)}>{selected ? '更新关系' : '建立关系'}</button>
          {foreign && <span className="caption">请在原文档中修改这条关系。</span>}
        </div>
      )}
    </details>
  )
}

function Options(props: Props) {
  const { panel, undo, canUndo, canRedo, arrange, onAdvanced, setPanel } = props
  const [grid, setGrid] = useState(props.grid)
  const [magnet, setMagnet] = useState(props.magnet)
  const [theme, setTheme] = useState(readTheme)
  const tools = panel.type === 'tools'
  const close = () => setPanel(undefined)
  function advanced(name: string, label: string) {
    return (
      <button
        type="button"
        data-action={name}
        onClick={() => {
          close()
          onAdvanced(name)
        }}
      >
        {label}
        <Icon name="glass" />
      </button>
    )
  }
  return (
    <form
      onSubmit={(e) => {
        e.preventDefault()
        props.setGrid(grid)
        if (!tools) {
          props.setMagnet(magnet)
          if (theme !== readTheme()) saveTheme(theme)
        }
        close()
      }}
    >
      <h2 id="popupTitle">{tools ? '画布选项' : '显示设置'}</h2>
      <div className="fields">
        {tools && (
          <>
            <div className="menu">
              <button
                type="button"
                data-action="undo"
                disabled={!canUndo}
                onClick={() => {
                  close()
                  undo()
                }}
              >
                撤销<kbd>{modifier}Z</kbd>
              </button>
              <button
                type="button"
                data-action="redo"
                disabled={!canRedo}
                onClick={() => {
                  close()
                  undo(true)
                }}
              >
                重做<kbd>{modifier}Shift Z</kbd>
              </button>
              <button
                type="button"
                data-action="arrange"
                onClick={() => {
                  close()
                  arrange()
                }}
              >
                整理画布
              </button>
              <button type="button" data-action="capture" aria-label="屏幕截取" aria-keyshortcuts="Alt+Shift+S"
                onClick={() => { close(); props.onCapture() }}>
                屏幕截取<kbd>Alt Shift S</kbd>
              </button>
              <button type="button" data-action="reference" onClick={() => setPanel({ type: 'reference' })}>
                引用其他碎片
                <Icon name="cite" />
              </button>
            </div>
            <hr />
          </>
        )}
        {!tools && (
          <label>
            <input
              name="dark"
              type="checkbox"
              checked={theme === 'dark'}
              onChange={(e) => setTheme(e.target.checked ? 'dark' : 'light')}
            />
            深色模式（黑蓝）
          </label>
        )}
        <label>
          <input name="grid" type="checkbox" checked={grid} onChange={(e) => setGrid(e.target.checked)} />
          显示画布点阵
        </label>
        {!tools && (
          <label>
            <input
              name="mag"
              type="checkbox"
              checked={magnet}
              onChange={(e) => setMagnet(e.target.checked)}
            />
            拖动时磁吸拼接
          </label>
        )}
        <hr />
        <div className="menu">
          {tools ? (
            <>
              {advanced('canvas', '高级画布')}
              {advanced('read', '全页成文')}
              {advanced('companion', '陪伴工具')}
            </>
          ) : (
            <>
              {advanced('library', '笔记库与备份')}
              {advanced('settings', '更多设置')}
            </>
          )}
        </div>
      </div>
      <div className="actions">
        <button type="button" value="cancel" onClick={close}>
          取消
        </button>
        <button value="accept">应用</button>
      </div>
    </form>
  )
}

function References({ ws, doc, panel, onSource, reference, onAdvanced, setPanel }: Props) {
  const name = panel.type === 'concept' ? panel.name : undefined
  const [search, setSearch] = useState('')
  const [limit, setLimit] = useState(24)
  const query = useDeferredValue(search.trim())
  const owners = useMemo(() => new Map(ws.documents.map((d) => [d.id, d.title])), [ws.documents])
  const matches = useMemo(() => {
    const results = name ? conceptEntries(ws, name) : searchSegments(ws, query)
    return results.sort(
      (a, b) =>
        Number(a.documentId === doc.id) - Number(b.documentId === doc.id) ||
        b.updatedAt.localeCompare(a.updatedAt),
    )
  }, [name, ws, query, doc.id])
  const close = () => setPanel(undefined)
  function add(id: string) {
    close()
    reference(id)
  }
  return (
    <>
      <h2 id="popupTitle">{name || '引用其他碎片'}</h2>
      <div className="fields">
        {!name && (
          <input
            data-initial
            type="search"
            name="query"
            autoComplete="off"
            aria-label="搜索文库碎片"
            placeholder="搜索标题、正文或标签…"
            value={search}
            onChange={(e) => {
              setSearch(e.target.value)
              setLimit(24)
            }}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !e.nativeEvent.isComposing && matches[0] && query === search.trim()) {
                e.preventDefault()
                add(matches[0].id)
              }
            }}
          />
        )}
        <div key={query} className="popup-matches" aria-busy={query !== search.trim()}>
          {matches.slice(0, limit).map((s) => {
            const source = s.source
            return (
              <div key={s.id} className="popup-match">
                <button
                  type="button"
                  data-reference={s.id}
                  aria-label={'引用 · ' + s.title}
                  onClick={() => add(s.id)}
                >
                  <span>
                    <span className="caption">{owners.get(s.documentId)}</span>
                    <strong>
                      <InlineContent text={s.title} />
                    </strong>
                  </span>
                  <Icon name="cite" />
                </button>
                {name && s.body && <MarkdownContent text={s.body} />}
                {source?.type === 'pdf' && (
                  <button
                    type="button"
                    className="popup-source"
                    title={source.label}
                    onClick={() => {
                      close()
                      onSource(source)
                    }}
                  >
                    查看原文{source.page ? ' · 第 ' + source.page + ' 页' : ''}
                    <Icon name="glass" />
                  </button>
                )}
              </div>
            )
          })}
          {!matches.length && <p role="status">{name ? '文库里还没有相关碎片。' : '没有找到匹配的碎片。'}</p>}
          {matches.length > limit && (
            <button type="button" onClick={() => setLimit(limit + 24)}>
              显示更多
            </button>
          )}
        </div>
      </div>
      <div className="actions">
        {name && (
          <button
            type="button"
            className="popup-link"
            data-action="concepts"
            onClick={() => {
              close()
              onAdvanced('concepts')
            }}
          >
            打开知识库
          </button>
        )}
        <button type="button" value="cancel" onClick={close}>
          关闭
        </button>
      </div>
    </>
  )
}
