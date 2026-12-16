import { ScreenCaptureOverlay } from '../pdf/ScreenCaptureOverlay'
import { archiveScreenCapture, captureScreenFrame, screenClip } from '../services/screenCapture'
import { usePdfClipboard } from '../services/usePdfClipboard'
import { useFormulaOcr } from '../services/useFormulaOcr'
import 'katex/dist/katex.min.css'
import './style.css'
import './motion.css'
import './chrome.css'
import './views.css'
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import {
  addDocument,
  editDocument,
  editSegment,
  getDocument,
  removePlacement,
  referenceSegment,
  promoteFormulaAttachment,
  revertFormulaAttachment,
  togglePlacementDerivationBlock,
  upsertCanvasLink,
  type SegmentDraft,
  type Workspace,
  type Source,
  type Position,
  type Placement,
} from '../core'
import { change, flush, reload, useVault } from '../services/vault'
import { useCompanionSync, type Wakeup } from '../services/useCompanionSync'
import { importAsset } from '../services/assets'
import type { PdfPopoutState, StreamClipMeta } from '../pdf/PdfReader'
import { Icon } from './Icon'
import { Library } from './Library'
import { Reader } from './Reader'
import { Views } from './Views'
import { Board, type BoardHandle } from './Board'
import { useChrome } from './useChrome'
import { Popup, type Panel } from './Popup'
import { appendClip, importReading, type Action } from './actions'
import { readOption, remember } from '../services/preferences'
import './reading.css'
import './night.css'

const modes = { spatial: '碎片画布', article: '成文', history: '回溯' }
type Mode = keyof typeof modes
type Vault = ReturnType<typeof useVault>

export function Reading() {
  const vault = useVault()
  if (!vault.ws)
    return (
      <div className="folio-boot" role="status">
        {vault.message || '正在打开本地笔记库…'}
        {vault.status === 'error' && <button onClick={() => void reload()}>重新读取</button>}
      </div>
    )
  return <Session key={vault.loaded} {...vault} ws={vault.ws} />
}

function Session({ ws, path, message, status }: Vault & { ws: Workspace }) {
  const currentKey = 'current.' + path
  const [current, setCurrent] = useState(() => readOption(currentKey, ''))
  const doc = ws.documents.find((d) => d.id === current) || ws.documents[0]
  const input = useRef<HTMLInputElement>(null)
  const [busy, setBusy] = useState(false)
  const [info, setInfo] = useState('')
  const [screen, setScreen] = useState<HTMLCanvasElement>()
  const [drag, setDrag] = useState(false)
  const [focus, setFocus] = useState<{ id: string; nonce: number }>()
  const [mode, setMode] = useState<Mode>('spatial')
  const [panel, setPanel] = useState<Panel>()
  const [jump, setJump] = useState<{ source: Source; nonce: number }>()
  const [magnet, setMagnet] = useState(() => readOption('magnet', true))
  const [paged, setPaged] = useState(() => readOption<string>('pdfViewMode', 'continuous') === 'paged')
  function changePaged(value: boolean) {
    remember('pdfViewMode', value ? 'paged' : 'continuous')
    setPaged(value)
  }
  const [grid, setGrid] = useState(() => readOption('grid', true))
  const board = useRef<BoardHandle>(null)
  const past = useRef<Workspace[]>([]),
    future = useRef<Workspace[]>([])
  const library = useChrome()
  const source = useMemo(() => {
    if (!doc) return
    const pdf =
      jump?.source ||
      doc.pdfSource ||
      doc.items.map((p) => ws.segments[p.segmentId]?.source).find((s) => s?.type === 'pdf')
    if (!pdf) return
    return { ...pdf, page: jump?.source.page || readOption('page.' + path + pdf.path, pdf.page || 1) }
  }, [doc, jump, ws.segments, path])
  const highlights = useMemo(
    () =>
      doc?.items.flatMap((p) => {
        const src = ws.segments[p.segmentId]?.source
        return src?.type === 'pdf' && src.path === source?.path ? [{ id: p.id, source: src }] : []
      }) || [],
    [doc, ws.segments, source?.path],
  )

  const notify = useCallback(
    (error: unknown) => setInfo(error instanceof Error ? error.message : String(error)),
    [],
  )
  useEffect(() => {
    if (!info) return
    const timer = window.setTimeout(() => setInfo(''), 3600)
    return () => clearTimeout(timer)
  }, [info])
  useLayoutEffect(() => {
    document.body.classList.toggle('plain', !grid)
    remember('grid', grid)
    remember('magnet', magnet)
  }, [grid, magnet])
  useEffect(() => {
    if (!doc) return
    remember(currentKey, doc.id)
    document.title = doc.title + ' · 拾序 Folio'
  }, [doc?.id, doc?.title, currentKey])

  function apply(action: Action, record = true) {
    try {
      change((w) => {
        const next = action(w)
        if (next !== w && record) {
          past.current = [...past.current.slice(-39), w]
          future.current = []
        }
        return next
      })
    } catch (e) {
      notify(e)
    }
  }
  function undo(redo = false) {
    const [from, to] = redo ? [future, past] : [past, future]
    const target = from.current.pop()
    if (!target) return
    change((w) => {
      to.current.push(w)
      // Companion events can arrive while reading. Canvas undo owns neither reviews nor schedules.
      return { ...target, schedules: w.schedules, flashcardDecks: w.flashcardDecks, flashcards: w.flashcards }
    })
    setFocus(undefined)
    setMode('spatial')
  }
  function reveal(id: string) {
    setMode('spatial')
    setFocus({ id, nonce: performance.now() })
  }
  function openSource(s: Source) {
    if (s.type !== 'pdf') return
    setJump({ source: s, nonce: performance.now() })
    if (innerWidth <= 800) document.querySelector('.reader')?.scrollIntoView({ block: 'start' })
  }
  function select(id: string, segmentId?: string) {
    if (!segmentId || doc?.id !== id) setJump(undefined)
    if (doc?.id !== id) {
      past.current = []
      future.current = []
      setCurrent(id)
      setFocus(undefined)
    }
    setMode('spatial')
    setPanel(undefined)
    if (innerWidth < 1100) library(false, false)
    if (innerWidth <= 800) window.scrollTo({ top: 0 })
    const p = segmentId && ws.documents.find((d) => d.id === id)?.items.find((i) => i.segmentId === segmentId)
    if (p) reveal(p.id)
  }
  const [pendingWakeup, setPendingWakeup] = useState<Wakeup>()
  useCompanionSync(ws, path, doc, 'read', notify, setPendingWakeup)
  useEffect(() => {
    // Never reload over an unsaved draft or an active screen selection.
    if (!pendingWakeup || panel || screen || busy) return
    const event = pendingWakeup
    setPendingWakeup(undefined)
    if (event.action === 'document.open' && event.doc) {
      if (ws.documents.some((d) => d.id === event.doc)) select(event.doc)
      else notify('唤醒的文档不在当前库中')
    } else if (event.action === 'schedule.open' || event.action === 'flashcard.openReview') {
      const target = event.id && ws.schedules?.[event.id]?.link?.documentId
      void advanced('companion', undefined, {
        tab: event.action === 'schedule.open' ? 'schedule' : 'flashcard',
        deck: event.deck ?? '', document: target || '',
      })
    }
  }, [pendingWakeup, panel, screen, busy])
  async function advanced(
    name = 'canvas',
    segment?: string,
    intent?: { tab?: string; deck?: string; document?: string; placement?: string },
  ) {
    try {
      await flush()
      if (doc) remember(currentKey, doc.id)
      const params = new URLSearchParams({ view: 'advanced', panel: name })
      if (segment) params.set('segment', segment)
      if (intent) {
        if (intent.tab) params.set('tab', intent.tab)
        if (intent.placement) params.set('placement', intent.placement)
        if (intent.deck) params.set('deck', intent.deck)
        if (ws.documents.some((d) => d.id === intent.document)) remember(currentKey, intent.document)
      }
      const url = new URL(window.location.href)
      url.search = ''
      url.hash = params.toString()
      window.history.replaceState(null, '', url)
      window.location.reload()
    } catch (e) {
      notify(e)
    }
  }
  const open = () => input.current?.click()
  async function startCapture() {
    if (screen) return
    try {
      if (window.desktop?.screenCapture) {
        await window.desktop.screenCapture.start()
        return
      }
      const frame = await captureScreenFrame()
      if (frame) setScreen(frame)
      else notify('浏览器不支持屏幕截取，或已取消。')
    } catch (error) { notify(error) }
  }
  useEffect(() => window.desktop?.screenCapture?.onClip((clip) => {
    const { draft, meta } = screenClip(clip)
    capture(draft, { ...meta, stream: doc?.pdfStreamSession?.enabled })
  }))

  const importing = useRef(false)
  async function choose(file?: File) {
    if (!file || importing.current) return
    importing.current = true
    setBusy(true)
    setInfo('')
    try {
      if (!(await file.slice(0, 1024).text()).includes('%PDF-'))
        throw new Error('无法识别这份文件，请选择 PDF。')
      const label = file.name.replace(/(\.pdf)?$/i, '.pdf')
      const asset = await importAsset(label, new Uint8Array(await file.arrayBuffer()))
      let id = ''
      change((w) => {
        const result = importReading(w, { type: 'pdf', path: asset, page: 1, label })
        id = result.id
        return result.ws
      })
      if (id) select(id)
      await flush()
    } catch (e) {
      notify(e)
    } finally {
      importing.current = false
      setBusy(false)
    }
  }
  useEffect(() => {
    const segmentType = 'application/x-folio-segment'
    const overCanvas = (e: DragEvent) => e.target instanceof Element && e.target.closest('#canvas') &&
      e.dataTransfer?.types.includes(segmentType) && !panel && !screen
    const files = (e: DragEvent) => e.dataTransfer?.types.includes('Files')
    function over(e: DragEvent) {
      if (overCanvas(e)) {
        e.preventDefault()
        e.dataTransfer!.dropEffect = 'copy'
      } else if (files(e)) {
        e.preventDefault()
        setDrag(true)
      }
    }
    function leave(e: DragEvent) {
      if (!e.relatedTarget) setDrag(false)
    }
    function drop(e: DragEvent) {
      if (overCanvas(e)) {
        e.preventDefault()
        const id = e.dataTransfer!.getData(segmentType)
        if (Object.hasOwn(ws.segments, id)) reference(id, { x: e.clientX, y: e.clientY })
        return
      }
      if (!files(e)) return
      e.preventDefault()
      setDrag(false)
      const filesIn = e.dataTransfer?.files
      if (filesIn && filesIn.length > 1) return notify('一次请拖入一份 PDF。')
      void choose(filesIn?.[0])
    }
    function key(e: KeyboardEvent) {
      if (screen || e.defaultPrevented || e.isComposing || document.querySelector('dialog[open]')) return
      const mod = e.ctrlKey || e.metaKey,
        k = e.key.toLowerCase()
      if (mod && k === 'o') {
        e.preventDefault()
        open()
        return
      }
      if ((e.target as HTMLElement)?.closest('input,textarea,select,[contenteditable=true]')) return
      if (e.altKey && e.shiftKey && e.code === 'KeyS' && !e.repeat) {
        e.preventDefault()
        void startCapture()
      }
      if (mod && (k === 'z' || k === 'y')) {
        e.preventDefault()
        undo(e.shiftKey || k === 'y')
      }
      if (!e.altKey && !e.repeat && k === 'n') {
        e.preventDefault()
        setPanel({ type: 'compose' })
      }
    }
    window.addEventListener('dragover', over)
    window.addEventListener('dragleave', leave)
    window.addEventListener('drop', drop)
    window.addEventListener('keydown', key)
    return () => {
      window.removeEventListener('dragover', over)
      window.removeEventListener('dragleave', leave)
      window.removeEventListener('drop', drop)
      window.removeEventListener('keydown', key)
    }
  })
  const [autoPromote] = useState(() => readOption('autoPromoteFormula', true))
  const enqueueFormula = useFormulaOcr(ws, path, autoPromote, notify)
  const { bindPendingClipboardFormulas, handleInstantPdfClip } = usePdfClipboard(path, autoPromote, notify)

  // An independent PDF can outlive the advanced workspace that opened it.
  useEffect(() => {
    const pdf = window.desktop?.pdfWindow
    if (!pdf || !doc) return
    function sync(state: PdfPopoutState) {
      if (state.viewMode) changePaged(state.viewMode === 'paged')
      if (state.source?.page) remember('page.' + path + state.source.path, state.source.page)
      const enabled = state.streamEnabled
      if (typeof enabled === 'boolean') {
        change(w => {
          const current = getDocument(w, doc.id)
          if (Boolean(current.pdfStreamSession?.enabled) === enabled) return w
          return editDocument(w, doc.id, { pdfStreamSession: { enabled, lastSnappedPlacementId: null } })
        })
      }
    }
    const offClip = pdf.onClip(payload => {
      const clip = payload as { draft?: SegmentDraft; meta?: StreamClipMeta; streaming?: boolean } | null
      if (!clip?.draft) return
      if (clip.streaming) capture(clip.draft, { ...clip.meta, stream: true })
      else void handleInstantPdfClip(clip.draft, clip.meta).catch(notify)
    })
    const offState = pdf.onState(sync)
    const offDock = pdf.onDock(state => {
      sync(state)
      if (state.source) openSource(state.source)
    })
    return () => { offClip(); offState(); offDock() }
  })
  function capture(draft: SegmentDraft, meta?: StreamClipMeta, point?: Position) {
    const attachmentId = meta?.formulaAttachment ? 'fa-' + crypto.randomUUID() : undefined
    const pos = board.current?.insertion(point) || { x: 32, y: 32 }
    let placement = ''
    apply((w) => {
      const next = appendClip(w, doc.id, draft, pos, meta, attachmentId)
      const after = getDocument(next, doc.id)
      placement =
        (meta?.stream ? after.pdfStreamSession?.lastSnappedPlacementId : after.items.at(-1)?.id) || ''
      const created = after.items.at(-1)
      return !meta && created ? bindPendingClipboardFormulas(next, created.segmentId) : next
    })
    if (placement && attachmentId && meta?.formulaAttachment) {
      if (window.desktop?.ocr) enqueueFormula(attachmentId, meta.formulaAttachment.cropAsset)
      else notify('已保留公式原图')
    }
    if (placement) reveal(placement)
  }
  function reference(id: string, point?: Position) {
    let placement = ''
    apply((w) => {
      const next = referenceSegment(w, doc.id, id, board.current?.insertion(point))
      placement = getDocument(next, doc.id).items.at(-1)!.id
      return next
    })
    if (placement) reveal(placement)
  }
  function create(title: string) {
    const next = addDocument(ws, title)
    apply(() => next, false)
    select(next.documents.at(-1)!.id)
  }
  function concept(name: string) {
    const target = ws.documents.find((d) => d.kind === 'concept' && d.title === name)
    if (target) select(target.id)
    else setPanel({ type: 'concept', name })
  }
  function save(draft: SegmentDraft, placement?: Placement) {
    if (placement) apply(w => bindPendingClipboardFormulas(editSegment(w, placement.segmentId, draft), placement.segmentId))
    else capture(draft)
  }
  const newNote = (formula = false) => setPanel({ type: 'compose', formula })
  const picker = (
    <input
      ref={input}
      name="pdf"
      hidden
      accept=".pdf,application/pdf"
      type="file"
      aria-label="选择 PDF 文件"
      onChange={(e) => {
        void choose(e.target.files?.[0])
        e.target.value = ''
      }}
    />
  )
  if (!doc)
    return (
      <div className="folio-boot">
        {picker}
        <button onClick={open}>打开 PDF</button>
        <button onClick={() => create('未命名笔记')}>新建文档</button>
      </div>
    )
  return (
    <>
      {picker}
      <h1 className="visually-hidden">{doc.title} · 拾序 Folio</h1>
      <a className="skip" href="#canvas">
        跳至碎片画布
      </a>
      <Library
        ws={ws}
        doc={doc}
        path={path}
        onOpen={open}
        onSelect={select}
        onClose={() => library(false)}
        onNew={() => setPanel({ type: 'new' })}
        onAdvanced={(name) => (name === 'settings' ? setPanel({ type: 'settings' }) : void advanced(name))}
      />
      <main>
        <Reader
          source={source}
          onOpen={open}
          onFloat={() => {
            const origin = doc.items.find((p) => ws.segments[p.segmentId]?.source?.path === source?.path)
            void advanced('float', origin?.segmentId)
          }}
          paged={paged}
          onPaged={changePaged}
          onClip={capture}
          onReveal={reveal}
          highlights={highlights}
          streamEnabled={doc.pdfStreamSession?.enabled ?? false}
          onStreamChange={(enabled) =>
            apply((w) =>
              editDocument(w, doc.id, { pdfStreamSession: { enabled, lastSnappedPlacementId: null } }),
            )
          }
          jump={jump}
          onPage={(n) => source && remember('page.' + path + source.path, n)}
          leading={
            <>
              <button
                className="restore"
                aria-keyshortcuts={'Control+\\ Meta+\\'}
                aria-label="展开文库"
                aria-controls="library"
                onClick={() => library(true)}
              >
                <Icon name="side" />
              </button>
              {doc.pdfSource && source?.path !== doc.pdfSource.path && (
                <button aria-label="返回当前笔记的 PDF" onClick={() => setJump(undefined)}>
                  <span style={{ transform: 'rotate(180deg)' }}>
                    <Icon name="right" size={16} />
                  </span>
                </button>
              )}
            </>
          }
        />
        <div
          className="splitter"
          tabIndex={0}
          role="separator"
          aria-label="调整阅读区宽度"
          aria-orientation="vertical"
        />
        <section className="studio" aria-label={doc.title}>
          <header className="bar writing">
            <div className="modes" role="group" aria-label="笔记视图">
              {(Object.keys(modes) as Mode[]).map((m) => (
                <button key={m} data-mode={m} aria-pressed={m === mode} onClick={() => setMode(m)}>
                  {modes[m]}
                </button>
              ))}
            </div>
            <button className="create" aria-label="新建碎片" onClick={() => newNote()}>
              <Icon name="plus" />
              新建碎片
            </button>
            <button className="options" aria-label="画布选项" onClick={() => setPanel({ type: 'tools' })}>
              <Icon name="dots" />
            </button>
          </header>
          <div className="stage" data-mode={mode}>
            <Board
              ref={board}
              key={doc.id}
              ws={ws}
              doc={doc}
              active={mode === 'spatial'}
              focus={focus}
              onSource={openSource}
              onConcept={concept}
              onEdit={(placement) => setPanel({ type: 'compose', placement })}
              onDelete={(placement) => setPanel({ type: 'delete', placement })}
              onCreate={newNote}
              magnet={magnet}
              onMagnet={() => setMagnet(!magnet)}
              apply={apply}
            />
            {mode !== 'spatial' && (
              <Views
                key={mode}
                ws={ws}
                doc={doc}
                view={mode}
                onReveal={reveal}
                onSource={openSource}
                onConcept={concept}
              />
            )}
          </div>
        </section>
      </main>
      {panel && (
        <Popup
          key={panel.type}
          panel={panel}
          ws={ws}
          doc={doc}
          setPanel={setPanel}
          save={save}
          link={(a, b, kind) => {
            apply((w) => upsertCanvasLink(w, doc.id, a, b, kind))
            setPanel(undefined)
            notify('已保存碎片关系')
          }}
          formulaAction={(id, action) => {
            const attachment = ws.formulaAttachments?.[id]
            if (!attachment) return
            if (action === 'retry') {
              enqueueFormula(id, attachment.cropAsset, true)
              notify('正在重新识别公式…')
            } else {
              apply((w) => {
                const next = action === 'promote' ? promoteFormulaAttachment(w, id) : revertFormulaAttachment(w, id)
                if (next === w) notify('原公式行已变化，请检查碎片内容。')
                return next
              })
            }
            setPanel(undefined)
          }}
          derive={(p, line) => {
            if (!p.derivationBlocks?.length && ws.segments[p.segmentId].kind !== 'formula')
              apply((w) => togglePlacementDerivationBlock(w, doc.id, p.id, line))
            void advanced('derive', p.segmentId, { placement: p.id })
          }}
          create={create}
          remove={(p) => apply((w) => removePlacement(w, doc.id, p.id))}
          onCapture={() => void startCapture()}
          onAdvanced={advanced}
          undo={undo}
          canUndo={!!past.current.length}
          canRedo={!!future.current.length}
          arrange={() => {
            setMode('spatial')
            board.current?.arrange()
          }}
          grid={grid}
          magnet={magnet}
          setGrid={setGrid}
          setMagnet={setMagnet}
          open={open}
          onSource={openSource}
          reference={reference}
        />
      )}
      {screen && (
        <ScreenCaptureOverlay canvas={screen} cropInsetEnabled={readOption('cropInsetEnabled', true)}
          onCancel={() => setScreen(undefined)}
          onCommit={(result) => {
            setScreen(undefined)
            void archiveScreenCapture(result).then(({ draft, meta }) =>
              capture(draft, { ...meta, stream: doc.pdfStreamSession?.enabled }),
            ).catch(notify)
          }}
        />
      )}
      {(drag || busy) && (
        <div className="file-drop" role="status">
          <span>
            <Icon name="pdf" />
            {busy ? '正在打开 PDF…' : '松开以打开 PDF'}
          </span>
        </div>
      )}
      {status === 'error' ? (
        <div className="folio-alert" role="alert">
          保存失败，改动尚未写入。{message}
        </div>
      ) : (
        info && (
          <div className="folio-alert" role="status">
            {info}
          </div>
        )
      )}
    </>
  )
}
