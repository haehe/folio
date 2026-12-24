let selectionPill = null
let selectionTimer = null
let orbController = null

const ORB_SIZE = 42
const ORB_MARGIN = 18
const ORB_BOTTOM_MARGIN = 24
const ORB_DRAG_THRESHOLD = 5

const ATTACHMENT_SELECTORS = [
  'img[src^="blob:"]',
  'img[src^="data:image/"]',
  '[data-testid*="image"]',
  '[data-test-id*="image"]',
  '[data-message-author-role] img',
  '[class*="preview"] img',
  '[class*="attachment"]',
  '[class*="upload"] img',
  '[aria-label*="image" i]',
  '[aria-label*="attachment" i]',
]
const DROPZONE_SELECTORS = [
  '[xap-dropzone]',
  '.input-area-container',
  'input-area-v2',
  'rich-textarea',
  '[data-testid*="dropzone"]',
  '[class*="dropzone"]',
  '[class*="composer"]',
]

const captureUtils =
  globalThis.FolioCaptureUtils ||
  {
    clampOrbPosition({ x, y, viewportWidth, viewportHeight, size, margin }) {
      const safeMargin = Math.max(0, Number(margin) || 0)
      const orbSize = Math.max(1, Number(size) || 1)
      const maxX = Math.max(safeMargin, Math.round((Number(viewportWidth) || 0) - orbSize - safeMargin))
      const maxY = Math.max(safeMargin, Math.round((Number(viewportHeight) || 0) - orbSize - safeMargin))
      return {
        x: Math.max(safeMargin, Math.min(maxX, Math.round(Number(x) || 0))),
        y: Math.max(safeMargin, Math.min(maxY, Math.round(Number(y) || 0))),
      }
    },
    orbPositionFromState({ side, topRatio, viewportWidth, viewportHeight, size, margin }) {
      const safeMargin = Math.max(0, Number(margin) || 0)
      const orbSize = Math.max(1, Number(size) || 1)
      const maxX = Math.max(safeMargin, Math.round((Number(viewportWidth) || 0) - orbSize - safeMargin))
      const maxY = Math.max(safeMargin, Math.round((Number(viewportHeight) || 0) - orbSize - safeMargin))
      const ratio = Math.max(0, Math.min(1, Number.isFinite(Number(topRatio)) ? Number(topRatio) : 1))
      const availableY = Math.max(0, maxY - safeMargin)
      return {
        x: side === 'right' ? maxX : safeMargin,
        y: availableY <= 0 ? safeMargin : Math.round(safeMargin + ratio * availableY),
      }
    },
    normalizeOrbState({ x, y, viewportWidth, viewportHeight, size, margin }) {
      const clamped = this.clampOrbPosition({ x, y, viewportWidth, viewportHeight, size, margin })
      const safeMargin = Math.max(0, Number(margin) || 0)
      const orbSize = Math.max(1, Number(size) || 1)
      const maxX = Math.max(safeMargin, Math.round((Number(viewportWidth) || 0) - orbSize - safeMargin))
      const maxY = Math.max(safeMargin, Math.round((Number(viewportHeight) || 0) - orbSize - safeMargin))
      const midpoint = safeMargin + Math.max(0, maxX - safeMargin) / 2
      const side = clamped.x > midpoint ? 'right' : 'left'
      const topRatio = maxY <= safeMargin ? 0 : Math.max(0, Math.min(1, (clamped.y - safeMargin) / Math.max(1, maxY - safeMargin)))
      const snapped = this.orbPositionFromState({ side, topRatio, viewportWidth, viewportHeight, size, margin })
      return { side, topRatio, x: snapped.x, y: snapped.y }
    },
  }

function sendMessage(message) {
  return new Promise((resolve, reject) => {
    chrome.runtime.sendMessage(message, (response) => {
      const error = chrome.runtime.lastError
      if (error) {
        reject(new Error(error.message))
        return
      }
      if (!response?.ok) {
        reject(new Error(response?.error || 'Request failed'))
        return
      }
      resolve(response.data)
    })
  })
}

function bridge(path, options) {
  return sendMessage({ type: 'folio:bridge-request', path, options })
}

function deliveryMessage(kind, delivery, cropMode) {
  if (delivery === 'stream') {
    return kind === 'image' && cropMode !== 'chart' ? '公式已磁吸到草稿柱 · 后台识别中' : '已磁吸到拾序草稿柱'
  }
  if (kind === 'image') {
    return cropMode === 'chart'
      ? '图表已复制到剪贴板（Ctrl+V 粘贴进笔记）'
      : '公式已复制到剪贴板 · 后台识别中（Ctrl+V 粘贴进笔记）'
  }
  return '已复制到剪贴板（Ctrl+V 粘贴进笔记）'
}

function findComposer() {
  return (
    document.querySelector('#prompt-textarea') ||
    document.querySelector('div[contenteditable="true"]') ||
    document.querySelector('.ql-editor') ||
    document.querySelector('textarea')
  )
}

function insertText(target, text) {
  if (!target || !text) return
  target.focus()
  if (target instanceof HTMLTextAreaElement || target instanceof HTMLInputElement) {
    const setter = Object.getOwnPropertyDescriptor(target.constructor.prototype, 'value')?.set
    const current = target.value || ''
    setter ? setter.call(target, `${current}${current ? '\n' : ''}${text}`) : (target.value = `${current}${current ? '\n' : ''}${text}`)
    target.dispatchEvent(new Event('input', { bubbles: true }))
    return
  }
  document.execCommand('insertText', false, text)
}

function wait(ms) {
  return new Promise((resolve) => window.setTimeout(resolve, ms))
}

function formatOrbError(error) {
  const message = error instanceof Error ? error.message.trim() : String(error || '').trim()
  if (!message || /Extension context invalidated|Receiving end does not exist|message port closed/i.test(message)) {
    return '扩展已更新，请刷新当前页面'
  }
  return message
}

function uniqueNodes(nodes) {
  return Array.from(new Set(nodes.filter(Boolean)))
}

function parseImageDataUrl(dataUrl) {
  const match = typeof dataUrl === 'string' ? dataUrl.trim().match(/^data:(image\/[a-z0-9.+-]+);base64,([a-z0-9+/=\s]+)$/i) : null
  if (!match) return null
  try {
    const bytes = Uint8Array.from(atob(match[2].replace(/\s+/g, '')), (char) => char.charCodeAt(0))
    return { mime: match[1].toLowerCase(), bytes }
  } catch {
    return null
  }
}

function dataUrlToPngFile(dataUrl) {
  const parsed = parseImageDataUrl(dataUrl)
  if (!parsed) return null
  const blob = new Blob([parsed.bytes], { type: parsed.mime })
  const file = new File([blob], 'folio-crop.png', { type: parsed.mime })
  return { blob, file }
}

function composerContainerOf(composer) {
  if (!composer) return document.body
  return (
    composer.closest('form') ||
    composer.closest('[data-testid*="composer"]') ||
    composer.closest('[class*="composer"]') ||
    composer.closest('[class*="input"]') ||
    composer.parentElement ||
    document.body
  )
}

function countImageAttachments(root) {
  const scope = root || document.body
  let total = 0
  for (const selector of ATTACHMENT_SELECTORS) total += scope.querySelectorAll(selector).length
  return total
}

function attachmentCountForComposer(composer) {
  const container = composerContainerOf(composer)
  return Math.max(countImageAttachments(container), countImageAttachments(document.body))
}

function imageFileInputs(composer) {
  const container = composerContainerOf(composer)
  const nodes = uniqueNodes([...container.querySelectorAll('input[type="file"]'), ...document.querySelectorAll('input[type="file"]')])
  return nodes.filter((input) => {
    const accept = String(input.getAttribute('accept') || '').toLowerCase()
    return !accept || accept.includes('image') || accept.includes('png')
  })
}

function dropTargets(composer) {
  const container = composerContainerOf(composer)
  const parents = [composer, composer?.parentElement, composer?.closest('form'), container]
  const selectorTargets = DROPZONE_SELECTORS.flatMap((selector) => Array.from(document.querySelectorAll(selector)))
  return uniqueNodes([...parents, ...selectorTargets])
}

function assignFiles(input, files) {
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'files')?.set
  if (setter) setter.call(input, files)
  else input.files = files
}

async function attachImageToPage(composer, file, blob) {
  if (!composer || !file || !blob) return false
  const transfer = new DataTransfer()
  transfer.items.add(file)

  const before = attachmentCountForComposer(composer)
  const editorTargets = uniqueNodes([composer, composer.parentElement, composer.closest('rich-textarea')])
  for (const target of editorTargets) {
    try {
      const event = new ClipboardEvent('paste', { clipboardData: transfer, bubbles: true, cancelable: true })
      target.dispatchEvent(event)
    } catch {
      /* ignore and continue to fallback strategies */
    }
  }
  await wait(180)
  if (attachmentCountForComposer(composer) > before) return true

  for (const input of imageFileInputs(composer)) {
    try {
      assignFiles(input, transfer.files)
      input.dispatchEvent(new Event('input', { bubbles: true }))
      input.dispatchEvent(new Event('change', { bubbles: true }))
    } catch {
      /* ignore and continue */
    }
  }
  await wait(180)
  if (attachmentCountForComposer(composer) > before) return true

  for (const target of dropTargets(composer)) {
    for (const type of ['dragenter', 'dragover', 'drop']) {
      try {
        target.dispatchEvent(new DragEvent(type, { dataTransfer: transfer, bubbles: true, cancelable: true }))
      } catch {
        break
      }
    }
  }
  await wait(180)
  return attachmentCountForComposer(composer) > before
}

function defaultOrbStateForViewport(viewportWidth, viewportHeight) {
  const defaultY = Math.max(ORB_MARGIN, Math.round(viewportHeight - ORB_SIZE - ORB_BOTTOM_MARGIN))
  const clamped = captureUtils.clampOrbPosition({
    x: ORB_MARGIN,
    y: defaultY,
    viewportWidth,
    viewportHeight,
    size: ORB_SIZE,
    margin: ORB_MARGIN,
  })
  const maxY = Math.max(ORB_MARGIN, Math.round(viewportHeight - ORB_SIZE - ORB_MARGIN))
  return {
    side: 'left',
    topRatio: maxY <= ORB_MARGIN ? 0 : Math.max(0, Math.min(1, (clamped.y - ORB_MARGIN) / Math.max(1, maxY - ORB_MARGIN))),
    hidden: false,
  }
}

function createFloatingOrbController(options) {
  const doc = options.document
  const win = options.window
  const state = {
    dock: defaultOrbStateForViewport(win.innerWidth || 0, win.innerHeight || 0),
    position: { x: ORB_MARGIN, y: ORB_MARGIN },
    menuOpen: false,
    captureHidden: false,
    dragging: false,
  }
  const refs = {
    host: null,
    shadowRoot: null,
    orb: null,
    menu: null,
    status: null,
    documentSelect: null,
    streamToggle: null,
  }
  let dragSession = null

  function currentViewport() {
    return {
      width: Math.max(0, win.innerWidth || doc.documentElement?.clientWidth || 0),
      height: Math.max(0, win.innerHeight || doc.documentElement?.clientHeight || 0),
    }
  }

  function applyDockState(next) {
    const viewport = currentViewport()
    const fallback = defaultOrbStateForViewport(viewport.width, viewport.height)
    state.dock = {
      side: next?.side === 'right' ? 'right' : 'left',
      topRatio: Number.isFinite(Number(next?.topRatio)) ? Math.max(0, Math.min(1, Number(next.topRatio))) : fallback.topRatio,
      hidden: Boolean(next?.hidden),
    }
    state.position = captureUtils.orbPositionFromState({
      side: state.dock.side,
      topRatio: state.dock.topRatio,
      viewportWidth: viewport.width,
      viewportHeight: viewport.height,
      size: ORB_SIZE,
      margin: ORB_MARGIN,
    })
  }

  function ensureHost() {
    if (refs.host) return refs.host
    const host = doc.createElement('div')
    host.id = 'folio-floating-orb-host'
    host.style.position = 'fixed'
    host.style.inset = '0'
    host.style.zIndex = '2147483646'
    host.style.pointerEvents = 'none'
    const shadowRoot = host.attachShadow({ mode: 'open' })
    const style = doc.createElement('style')
    style.textContent = `
      .folio-orb-stage { position: fixed; inset: 0; pointer-events: none; }
      .folio-orb-button {
        position: fixed;
        width: ${ORB_SIZE}px;
        height: ${ORB_SIZE}px;
        border: 0;
        border-radius: 999px;
        background: radial-gradient(circle at 30% 28%, #3a3128 0, #222 58%, #161616 100%);
        color: #f6f1e6;
        box-shadow: 0 14px 30px rgba(10, 10, 12, 0.26), inset 0 1px 0 rgba(255,255,255,0.1);
        font: 600 19px/1 "STKaiti", "KaiTi", serif;
        letter-spacing: 1px;
        cursor: grab;
        pointer-events: auto;
        user-select: none;
        touch-action: none;
      }
      .folio-orb-button:active { cursor: grabbing; }
      .folio-orb-menu {
        position: fixed;
        width: min(280px, calc(100vw - 24px));
        display: none;
        pointer-events: auto;
        box-sizing: border-box;
        padding: 12px;
        border-radius: 18px;
        border: 1px solid rgba(32, 24, 18, 0.12);
        background: rgba(255, 250, 242, 0.98);
        color: #2f251a;
        font: 13px/1.45 -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
        box-shadow: 0 20px 46px rgba(16, 12, 8, 0.16);
      }
      .folio-orb-menu.is-open { display: grid; gap: 10px; }
      .folio-orb-actions { display: grid; gap: 8px; }
      .folio-orb-menu button,
      .folio-orb-menu select,
      .folio-orb-menu input {
        font: inherit;
      }
      .folio-orb-menu button {
        border: 0;
        border-radius: 12px;
        padding: 9px 11px;
        cursor: pointer;
      }
      .folio-orb-primary {
        background: #1f252b;
        color: #fff;
      }
      .folio-orb-secondary {
        background: rgba(31, 37, 43, 0.08);
        color: #2f251a;
      }
      .folio-orb-label { display: grid; gap: 6px; }
      .folio-orb-select {
        width: 100%;
        border: 1px solid rgba(47, 36, 24, 0.14);
        border-radius: 12px;
        padding: 8px 10px;
        background: #fffdf8;
        color: inherit;
      }
      .folio-orb-toggle {
        display: flex;
        align-items: center;
        gap: 8px;
      }
      .folio-orb-meta {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 10px;
      }
      .folio-orb-hint,
      .folio-orb-status {
        color: #6f6559;
      }
    `
    const stage = doc.createElement('div')
    stage.className = 'folio-orb-stage'
    const orb = doc.createElement('button')
    orb.type = 'button'
    orb.className = 'folio-orb-button'
    orb.textContent = '拾'
    const menu = doc.createElement('div')
    menu.className = 'folio-orb-menu'

    const actions = doc.createElement('div')
    actions.className = 'folio-orb-actions'
    const formulaButton = doc.createElement('button')
    formulaButton.type = 'button'
    formulaButton.className = 'folio-orb-primary'
    formulaButton.textContent = '框选公式（自动适应 + OCR）'
    formulaButton.addEventListener('click', async () => {
      await runAction(async () => {
        state.menuOpen = false
        render()
        await options.startCapture('formula')
      }, { reopenMenuOnError: true })
    })
    const chartButton = doc.createElement('button')
    chartButton.type = 'button'
    chartButton.className = 'folio-orb-secondary'
    chartButton.textContent = '框选图表（原彩）'
    chartButton.addEventListener('click', async () => {
      await runAction(async () => {
        state.menuOpen = false
        render()
        await options.startCapture('chart')
      }, { reopenMenuOnError: true })
    })
    actions.append(formulaButton, chartButton)

    const documentLabel = doc.createElement('label')
    documentLabel.className = 'folio-orb-label'
    documentLabel.textContent = '目标拾序文档'
    const documentSelect = doc.createElement('select')
    documentSelect.className = 'folio-orb-select'
    documentSelect.addEventListener('change', async () => {
      await runAction(async () => {
        if (!documentSelect.value) return
        await options.bridge('/v1/state', { method: 'POST', body: { activeDocumentId: documentSelect.value } })
        await refreshWorkspaceState()
      })
    })
    documentLabel.appendChild(documentSelect)

    const toggleLabel = doc.createElement('label')
    toggleLabel.className = 'folio-orb-toggle'
    const streamToggle = doc.createElement('input')
    streamToggle.type = 'checkbox'
    streamToggle.addEventListener('change', async () => {
      await runAction(async () => {
        await options.bridge('/v1/state', { method: 'POST', body: { streamEnabled: Boolean(streamToggle.checked) } })
        await refreshWorkspaceState()
      })
    })
    const toggleText = doc.createElement('span')
    toggleText.textContent = '连续摘录'
    toggleLabel.append(streamToggle, toggleText)

    const hint = doc.createElement('div')
    hint.className = 'folio-orb-hint'
    hint.textContent = '关 = 复制剪贴板，开 = 磁吸草稿柱'

    const meta = doc.createElement('div')
    meta.className = 'folio-orb-meta'
    const status = doc.createElement('div')
    status.className = 'folio-orb-status'
    status.textContent = '未连接，请点扩展图标配对'
    const hideButton = doc.createElement('button')
    hideButton.type = 'button'
    hideButton.className = 'folio-orb-secondary'
    hideButton.textContent = '隐藏悬浮球'
    hideButton.addEventListener('click', async () => {
      await runAction(async () => {
        state.dock.hidden = true
        state.menuOpen = false
        render()
        await options.persistState({ hidden: true })
      }, {
        onError: () => {
          state.dock.hidden = false
          state.menuOpen = true
          render()
        },
      })
    })
    meta.append(status, hideButton)

    menu.append(actions, documentLabel, toggleLabel, hint, meta)
    stage.append(orb, menu)
    shadowRoot.append(style, stage)
    doc.documentElement.appendChild(host)

    refs.host = host
    refs.shadowRoot = shadowRoot
    refs.orb = orb
    refs.menu = menu
    refs.status = status
    refs.documentSelect = documentSelect
    refs.streamToggle = streamToggle

    const stopHostInterception = (event) => {
      if (typeof event.stopPropagation === 'function') event.stopPropagation()
    }
    orb.addEventListener('pointerdown', stopHostInterception)
    orb.addEventListener('mousedown', stopHostInterception)
    menu.addEventListener('pointerdown', stopHostInterception)
    menu.addEventListener('mousedown', stopHostInterception)
    orb.addEventListener('pointerdown', onPointerDown)
    return host
  }

  function setStatus(message) {
    if (refs.status) refs.status.textContent = message
  }

  async function runAction(action, options = {}) {
    try {
      await action()
    } catch (error) {
      options.onError?.(error)
      if (options.reopenMenuOnError) {
        state.menuOpen = true
        render()
      }
      setStatus(formatOrbError(error))
    }
  }

  function effectiveVisible() {
    return !state.dock.hidden && !state.captureHidden
  }

  function positionMenu() {
    if (!refs.menu || !state.menuOpen) return
    const viewport = currentViewport()
    const menuWidth = refs.menu.offsetWidth || 280
    const menuHeight = refs.menu.offsetHeight || 240
    const gap = 10
    const left = state.dock.side === 'left'
      ? Math.min(viewport.width - menuWidth - 12, state.position.x + ORB_SIZE + gap)
      : Math.max(12, state.position.x - menuWidth - gap)
    const top = Math.max(12, Math.min(viewport.height - menuHeight - 12, state.position.y - Math.round((menuHeight - ORB_SIZE) / 2)))
    refs.menu.style.left = `${Math.round(left)}px`
    refs.menu.style.top = `${Math.round(top)}px`
  }

  function render() {
    if (!effectiveVisible()) {
      if (refs.host) refs.host.style.display = 'none'
      options.onDockChange?.(state.dock.hidden ? null : { side: state.dock.side, x: state.position.x, y: state.position.y })
      return
    }
    ensureHost()
    refs.host.style.display = 'block'
    refs.orb.style.left = `${state.position.x}px`
    refs.orb.style.top = `${state.position.y}px`
    refs.menu.className = state.menuOpen ? 'folio-orb-menu is-open' : 'folio-orb-menu'
    positionMenu()
    options.onDockChange?.({ side: state.dock.side, x: state.position.x, y: state.position.y })
  }

  async function refreshWorkspaceState() {
    if (!refs.status || !refs.documentSelect || !refs.streamToggle) return
    try {
      const workspaceState = await options.bridge('/v1/state')
      refs.status.textContent = '已连接拾序'
      refs.documentSelect.innerHTML = ''
      for (const item of workspaceState.documents || []) {
        const option = doc.createElement('option')
        option.value = item.id
        option.textContent = item.title || item.id
        if (item.id === workspaceState.activeDocumentId) option.selected = true
        refs.documentSelect.appendChild(option)
      }
      refs.documentSelect.disabled = false
      refs.streamToggle.disabled = false
      refs.streamToggle.checked = Boolean(workspaceState.streamEnabled)
    } catch {
      refs.status.textContent = '未连接，请点扩展图标配对'
      refs.documentSelect.innerHTML = ''
      const option = doc.createElement('option')
      option.value = ''
      option.textContent = '未连接拾序'
      refs.documentSelect.appendChild(option)
      refs.documentSelect.disabled = true
      refs.streamToggle.disabled = true
      refs.streamToggle.checked = false
    }
  }

  async function toggleMenu() {
    state.menuOpen = !state.menuOpen
    render()
    if (state.menuOpen) await refreshWorkspaceState()
  }

  async function persistPosition(x, y) {
    const viewport = currentViewport()
    const normalized = captureUtils.normalizeOrbState({
      x,
      y,
      viewportWidth: viewport.width,
      viewportHeight: viewport.height,
      size: ORB_SIZE,
      margin: ORB_MARGIN,
    })
    await options.persistState({ side: normalized.side, topRatio: normalized.topRatio, hidden: false })
  }

  function onPointerMove(event) {
    if (!dragSession || event.pointerId !== dragSession.pointerId) return
    const nextX = dragSession.startX + (event.clientX - dragSession.pointerStartX)
    const nextY = dragSession.startY + (event.clientY - dragSession.pointerStartY)
    const delta = Math.max(Math.abs(event.clientX - dragSession.pointerStartX), Math.abs(event.clientY - dragSession.pointerStartY))
    if (delta > ORB_DRAG_THRESHOLD) {
      state.dragging = true
      state.menuOpen = false
    }
    if (!state.dragging) return
    const viewport = currentViewport()
    state.position = captureUtils.clampOrbPosition({
      x: nextX,
      y: nextY,
      viewportWidth: viewport.width,
      viewportHeight: viewport.height,
      size: ORB_SIZE,
      margin: ORB_MARGIN,
    })
    render()
  }

  async function onPointerEnd(event) {
    if (!dragSession || event.pointerId !== dragSession.pointerId) return
    win.removeEventListener('pointermove', onPointerMove)
    win.removeEventListener('pointerup', onPointerEnd)
    win.removeEventListener('pointercancel', onPointerEnd)
    const dragged = state.dragging
    dragSession = null
    state.dragging = false
    if (dragged) {
      await persistPosition(state.position.x, state.position.y)
      return
    }
    await toggleMenu()
  }

  function onPointerDown(event) {
    if (typeof event.preventDefault === 'function') event.preventDefault()
    dragSession = {
      pointerId: event.pointerId,
      pointerStartX: event.clientX,
      pointerStartY: event.clientY,
      startX: state.position.x,
      startY: state.position.y,
    }
    state.dragging = false
    win.addEventListener('pointermove', onPointerMove)
    win.addEventListener('pointerup', onPointerEnd)
    win.addEventListener('pointercancel', onPointerEnd)
  }

  function handleResize() {
    applyDockState(state.dock)
    render()
  }

  function handleOutsidePointerDown(event) {
    if (!state.menuOpen || !refs.host) return
    const path = typeof event.composedPath === 'function' ? event.composedPath() : []
    if (path.includes(refs.host)) return
    state.menuOpen = false
    render()
  }

  function handleKeyDown(event) {
    if (event.key !== 'Escape' || !state.menuOpen) return
    state.menuOpen = false
    render()
  }

  return {
    async init() {
      applyDockState(await options.requestState().catch(() => null))
      ensureHost()
      doc.addEventListener('pointerdown', handleOutsidePointerDown, true)
      doc.addEventListener('keydown', handleKeyDown, true)
      win.addEventListener('resize', handleResize)
      render()
      return refs
    },
    applyExternalState(next) {
      applyDockState(next)
      render()
    },
    setCaptureHidden(hidden) {
      state.captureHidden = Boolean(hidden)
      render()
    },
    getDockPosition() {
      return effectiveVisible() ? { side: state.dock.side, x: state.position.x, y: state.position.y } : null
    },
    getHost() {
      return refs.host
    },
  }
}

function unwrapLatexBoxed(tex) {
  let s = String(tex || '').trim()
  while (/\\boxed\s*\{/.test(s)) {
    const idx = s.search(/\\boxed\s*\{/)
    if (idx < 0) break
    const braceStart = s.indexOf('{', idx)
    if (braceStart < 0) break
    let depth = 0
    let end = -1
    for (let i = braceStart; i < s.length; i++) {
      if (s[i] === '{' && s[i - 1] !== '\\') depth++
      else if (s[i] === '}' && s[i - 1] !== '\\') {
        depth--
        if (depth === 0) { end = i; break }
      }
    }
    if (end < 0) break
    s = s.slice(0, idx) + s.slice(braceStart + 1, end) + s.slice(end + 1)
  }
  return s.replace(/\s+/g, ' ').trim()
}

function formatInlineLatex(tex) {
  const cleaned = unwrapLatexBoxed(tex)
  return cleaned ? `$${cleaned}$` : ''
}

function extractSelectionMarkdown(selection) {
  if (!selection || !selection.rangeCount || selection.isCollapsed) return ''
  try {
    const fragment = selection.getRangeAt(0).cloneContents()
    const wrap = document.createElement('div')
    wrap.appendChild(fragment)

    const replaceWith = (el, text) => {
      if (!el || !el.parentNode) return
      el.parentNode.replaceChild(document.createTextNode(text), el)
    }

    // 1. KaTeX 公式（含 DeepSeek / ChatGPT / Gemini / Notion 等）
    wrap.querySelectorAll('.katex-display, .katex').forEach((el) => {
      if (el.closest('.katex-display') && el.classList.contains('katex')) return
      const ann = el.querySelector('annotation[encoding="application/x-tex"], annotation')
      const tex = ann?.textContent || el.getAttribute('data-tex') || el.getAttribute('data-latex') || ''
      if (tex.trim()) replaceWith(el, formatInlineLatex(tex))
    })

    // 2. MathJax / data-math / data-latex 节点
    wrap.querySelectorAll('mjx-container, .MathJax, script[type^="math/tex"], [data-math], [data-latex]').forEach((el) => {
      if (!el.isConnected && !el.parentNode) return
      const ann = el.querySelector?.('annotation[encoding="application/x-tex"], annotation')
      const tex = el.getAttribute('data-math') || el.getAttribute('data-latex') || (el.tagName === 'SCRIPT' ? el.textContent : '') || ann?.textContent || ''
      if (tex.trim()) replaceWith(el, formatInlineLatex(tex))
    })

    // 3. Wikipedia 等公式图片
    wrap.querySelectorAll('img.mwe-math-fallback-image-inline, img.mwe-math-fallback-image-display, img[data-latex]').forEach((img) => {
      const tex = img.getAttribute('data-latex') || img.getAttribute('alt') || ''
      if (tex.trim()) replaceWith(img, formatInlineLatex(tex))
    })

    // 4. 代码块与行内代码
    wrap.querySelectorAll('pre > code, pre').forEach((el) => {
      if (!el.parentNode) return
      if (el.tagName === 'CODE' && el.parentElement?.tagName === 'PRE') return
      const code = (el.textContent || '').replace(/\n$/, '')
      replaceWith(el, `\n\`\`\`\n${code}\n\`\`\`\n`)
    })
    wrap.querySelectorAll('code').forEach((el) => {
      if (!el.parentNode) return
      replaceWith(el, `\`${el.textContent || ''}\``)
    })

    // 5. 段落换行
    wrap.querySelectorAll('br').forEach((br) => replaceWith(br, '\n'))
    wrap.querySelectorAll('p, div, li, h1, h2, h3, h4, h5, h6, tr').forEach((el) => {
      if (!el.parentNode) return
      if (el.tagName === 'LI') el.insertBefore(document.createTextNode('- '), el.firstChild)
      el.appendChild(document.createTextNode('\n'))
    })

    const out = (wrap.textContent || '').replace(/\r\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim()
    return out || selection.toString().trim()
  } catch {
    return selection.toString().trim()
  }
}

function renderSelectionPill(selection, rect) {
  if (!selection || !rect) {
    if (selectionPill) selectionPill.style.display = 'none'
    return
  }
  if (!selectionPill) {
    selectionPill = document.createElement('div')
    selectionPill.className = 'folio-selection-pill'
    const button = document.createElement('button')
    button.textContent = '存入拾序'
    button.onclick = async () => {
      const curSel = window.getSelection()
      const text = curSel?.toString().trim() || ''
      if (!text) return
      const markdown = extractSelectionMarkdown(curSel) || text
      const result = await bridge('/v1/clips', {
        method: 'POST',
        body: {
          kind: 'text',
          text,
          markdown,
          title: document.title,
          sourceUrl: location.href,
          provider: location.hostname,
          mode: 'card',
        },
      })
      button.textContent = deliveryMessage('text', result?.delivery, '', result?.ocrAvailable)
      window.clearTimeout(selectionTimer)
      selectionTimer = window.setTimeout(() => renderSelectionPill(null, null), 1200)
    }
    selectionPill.appendChild(button)
    document.documentElement.appendChild(selectionPill)
  }
  selectionPill.style.display = 'flex'
  selectionPill.style.left = `${Math.max(12, rect.left + window.scrollX)}px`
  selectionPill.style.top = `${Math.max(12, rect.bottom + window.scrollY + 8)}px`
}

function updateSelectionPill() {
  const selection = window.getSelection()
  if (!selection || selection.isCollapsed || !selection.toString().trim()) {
    renderSelectionPill(null, null)
    return
  }
  const range = selection.rangeCount ? selection.getRangeAt(0) : null
  if (!range) return
  const rect = range.getBoundingClientRect()
  renderSelectionPill(selection, rect)
}

if (typeof chrome !== 'undefined' && chrome.runtime?.onMessage) {
  orbController = createFloatingOrbController({
    document,
    window,
    bridge,
    requestState: () => sendMessage({ type: 'folio:get-orb-state' }),
    persistState: (payload) => sendMessage({ type: 'folio:set-orb-state', payload }),
    startCapture: (mode) => sendMessage({ type: 'folio:start-capture', mode }),
  })

  chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
    if (message?.type === 'folio:set-orb-capture-hidden') {
      orbController?.setCaptureHidden(Boolean(message.hidden))
      sendResponse({ ok: true })
      return false
    }

    if (message?.type === 'folio:orb-state-updated') {
      orbController?.applyExternalState(message.state || null)
      sendResponse({ ok: true })
      return false
    }

    if (message?.type === 'folio:get-selection-markdown') {
      const sel = window.getSelection()
      sendResponse({ markdown: extractSelectionMarkdown(sel) })
      return false
    }

    return undefined
  })

  document.addEventListener('mouseup', () => window.setTimeout(updateSelectionPill, 10))
  document.addEventListener('selectionchange', () => window.setTimeout(updateSelectionPill, 10))

  void orbController.init()
}

if (typeof module !== 'undefined' && module.exports) {
  module.exports = {
    ATTACHMENT_SELECTORS,
    attachImageToPage,
    createFloatingOrbController,
    dataUrlToPngFile,
    defaultOrbStateForViewport,
    parseImageDataUrl,
  }
}
