import { useCallback, useLayoutEffect, useRef } from 'react'

type LibrarySwitch = (open: boolean, focus?: boolean) => void

const $ = <T extends HTMLElement = HTMLElement>(selector: string) => document.querySelector<T>(selector)
const clamp = (value: number, min: number, max: number) => Math.min(max, Math.max(min, value))
const ease = 'cubic-bezier(.22,.75,.22,1)'

// Only the background travels. React owns the button state, content and focus.
function installIndicators(signal: AbortSignal, reduced: MediaQueryList) {
  const moving = new Map<HTMLElement, { fill: HTMLElement; animation: Animation }>()
  const pending = new Map<HTMLElement, number>()
  function stop(group: HTMLElement) {
    const current = moving.get(group)
    if (!current) return
    moving.delete(group)
    current.animation.cancel()
    current.fill.remove()
    group.classList.remove('in-transit')
  }
  function reset() {
    pending.forEach((request) => cancelAnimationFrame(request))
    pending.clear()
    moving.forEach((_, group) => stop(group))
  }
  document.addEventListener(
    'click',
    (e) => {
      const target =
        e.target instanceof Element
          ? e.target.closest<HTMLButtonElement>('.modes button[data-mode], .tools button:is(.point,.move)')
          : null
      const group = target?.closest<HTMLElement>('.modes,.tools')
      if (!target || !group || target.disabled) return
      const pressed = group.querySelector<HTMLElement>(
        'button:is([data-mode],.point,.move)[aria-pressed=true]',
      )
      if (pressed === target) return
      const previous = moving.get(group)?.fill || pressed
      const queued = pending.get(group)
      if (queued !== undefined) cancelAnimationFrame(queued)
      pending.delete(group)
      if (!previous || reduced.matches || !e.detail || !target.animate) {
        stop(group)
        return
      }
      const from = previous.getBoundingClientRect()
      stop(group)
      // React can replace the whole view in the click. Check the committed DOM first.
      pending.set(
        group,
        requestAnimationFrame(() => {
          pending.delete(group)
          if (!target.isConnected || target.getAttribute('aria-pressed') !== 'true') return
          const box = group.getBoundingClientRect()
          const to = target.getBoundingClientRect()
          if (!from.width || !to.width) return
          const fill = document.createElement('span')
          fill.className = 'traveling-fill'
          fill.setAttribute('aria-hidden', 'true')
          Object.assign(fill.style, {
            left: to.left - box.left - group.clientLeft + 'px',
            top: to.top - box.top - group.clientTop + 'px',
            width: to.width + 'px',
            height: to.height + 'px',
          })
          group.classList.add('in-transit')
          group.append(fill)
          const animation = fill.animate(
            [
              { transform: `translateX(${from.left - to.left}px) scaleX(${from.width / to.width})` },
              { transform: 'none' },
            ],
            { duration: group.matches('.tools') ? 132 : 175, easing: ease },
          )
          moving.set(group, { fill, animation })
          animation.onfinish = animation.oncancel = () => {
            if (moving.get(group)?.fill === fill) stop(group)
          }
        }),
      )
    },
    { signal, capture: true },
  )
  reduced.addEventListener('change', reset, { signal })
  window.addEventListener('resize', reset, { signal })
  signal.addEventListener('abort', reset)
}

function installHints(signal: AbortSignal, reduced: MediaQueryList) {
  const fine = matchMedia('(hover:hover) and (pointer:fine)')
  const hint = document.createElement('div')
  // The control already exposes the same accessible name.
  hint.className = 'chrome-hint'
  hint.setAttribute('aria-hidden', 'true')
  const target =
    '.bar button[aria-label],#library footer button[aria-label],.float button[aria-label],.stack .attach,.stack .unjoin'
  let owner: HTMLButtonElement | null = null
  let original = ''
  let warmUntil = 0
  let timer: number | undefined
  function clear() {
    window.clearTimeout(timer)
    if (hint.isConnected) warmUntil = performance.now() + 290
    hint.remove()
    if (owner && original && !owner.hasAttribute('title')) owner.title = original
    owner = null
    original = ''
  }
  function schedule(element: Element, keyboard = false) {
    const btn = element.closest<HTMLButtonElement>(target)
    if (!btn || btn.disabled || owner === btn) return
    clear()
    owner = btn
    original = btn.title
    const label = btn.getAttribute('aria-label') || original
    if (original) btn.removeAttribute('title')
    const warm = !keyboard && performance.now() < warmUntil
    timer = window.setTimeout(
      () => {
        if (
          !label ||
          !btn.isConnected ||
          !btn.offsetWidth ||
          btn.disabled ||
          $('dialog[open]') ||
          !btn.matches(keyboard ? ':focus-visible' : ':hover')
        )
          return
        hint.textContent = label
        const box = btn.getBoundingClientRect()
        document.body.append(hint)
        const width = hint.offsetWidth,
          height = hint.offsetHeight
        const above = box.top > innerHeight / 2 && box.top > height + 12
        hint.style.left =
          Math.round(clamp(box.left + (box.width - width) / 2, 8, innerWidth - 8 - width)) + 'px'
        hint.style.top = Math.round(above ? box.top - height - 7 : box.bottom + 7) + 'px'
        if (!keyboard && !warm && !reduced.matches) {
          hint.animate?.(
            [
              { opacity: 0, translate: above ? '0 2px' : '0 -2px' },
              { opacity: 1, translate: '0 0' },
            ],
            { duration: 105, easing: ease },
          )
        }
      },
      keyboard || warm ? 0 : 490,
    )
  }
  document.addEventListener(
    'pointerover',
    (e) => {
      if (fine.matches && e.pointerType === 'mouse' && !e.buttons && e.target instanceof Element)
        schedule(e.target)
    },
    { signal },
  )
  document.addEventListener(
    'pointerout',
    (e) => {
      if (owner && (!(e.relatedTarget instanceof Node) || !owner.contains(e.relatedTarget))) clear()
    },
    { signal },
  )
  document.addEventListener(
    'focusin',
    (e) => {
      if (e.target instanceof Element && e.target.matches(':focus-visible')) schedule(e.target, true)
    },
    { signal },
  )
  for (const type of ['focusout', 'pointerdown', 'keydown', 'scroll']) {
    document.addEventListener(type, clear, { signal, capture: true })
  }
  window.addEventListener('resize', clear, { signal })
  window.addEventListener('blur', clear, { signal })
  signal.addEventListener('abort', clear)
}

function installSplitter(signal: AbortSignal) {
  const { body } = document
  let drag: { id: number; grip: HTMLElement; rect: DOMRect; before: number } | undefined
  const value = (grip: HTMLElement) => Number(grip.getAttribute('aria-valuenow') || 49.1)
  function width(grip: HTMLElement, n: number) {
    const min = Number(grip.getAttribute('aria-valuemin') || 40)
    const max = Number(grip.getAttribute('aria-valuemax') || 60)
    const percent = clamp(n, min, max)
    grip.closest('main')?.style.setProperty('--split', percent + '%')
    grip.setAttribute('aria-valuenow', String(Math.round(percent)))
  }
  function finish(cancel = false) {
    if (!drag) return
    const { id, grip, before } = drag
    drag = undefined
    body.classList.remove('resizing')
    if (cancel) width(grip, before)
    if (grip.hasPointerCapture(id)) grip.releasePointerCapture(id)
  }
  function gripAt(e: Event) {
    return e.target instanceof Element ? e.target.closest<HTMLElement>('main .splitter') : null
  }
  document.addEventListener(
    'pointerdown',
    (e) => {
      const grip = gripAt(e)
      if (!grip || e.button !== 0 || !e.isPrimary || drag) return
      const pane = grip.closest('main')!
      grip.setPointerCapture(e.pointerId)
      drag = {
        id: e.pointerId,
        grip,
        rect: pane.getBoundingClientRect(),
        before: parseFloat(getComputedStyle(pane).getPropertyValue('--split')) || value(grip),
      }
      body.classList.add('resizing')
    },
    { signal },
  )
  document.addEventListener(
    'pointermove',
    (e) => {
      if (drag && e.pointerId === drag.id && drag.rect.width)
        width(drag.grip, ((e.clientX - drag.rect.left) * 100) / drag.rect.width)
    },
    { signal },
  )
  for (const type of ['lostpointercapture', 'pointercancel', 'pointerup'] as const) {
    document.addEventListener(
      type,
      (e) => {
        if (drag?.id === e.pointerId) finish(type === 'pointercancel')
      },
      { signal },
    )
  }
  document.addEventListener(
    'dblclick',
    (e) => {
      const grip = gripAt(e)
      if (grip) width(grip, 49.1)
    },
    { signal },
  )
  document.addEventListener(
    'keydown',
    (e) => {
      if (drag && e.key === 'Escape') {
        e.preventDefault()
        finish(true)
        return
      }
      const grip = gripAt(e)
      if (!grip || !['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(e.key)) return
      e.preventDefault()
      const step = e.shiftKey ? 5 : 1
      width(
        grip,
        e.key === 'Home' ? 0 : e.key === 'End' ? 100 : value(grip) + (e.key === 'ArrowLeft' ? -step : step),
      )
    },
    { signal },
  )
  window.addEventListener('blur', () => finish(), { signal })
  signal.addEventListener('abort', () => finish())
}

export function useChrome(): LibrarySwitch {
  const toggle = useRef<LibrarySwitch>(() => {})
  // An empty vault can acquire its first document without remounting this hook.
  useLayoutEffect(() => {
    const grip = $('main .splitter')
    if (grip && !grip.hasAttribute('aria-valuenow')) {
      grip.setAttribute('aria-valuemin', '40')
      grip.setAttribute('aria-valuemax', '60')
      grip.setAttribute('aria-valuenow', '49')
    }
    const restore = $('.restore')
    if (restore && !restore.hasAttribute('aria-expanded')) {
      restore.setAttribute('aria-expanded', String(!!$('#library')?.offsetWidth))
    }
  })
  useLayoutEffect(() => {
    const events = new AbortController()
    const { signal } = events
    const { body } = document
    const compact = matchMedia('(max-width:1099px)')
    const reduced = matchMedia('(prefers-reduced-motion:reduce)')
    const railKey = 'folio.sidebarCollapsed'
    try {
      body.classList.toggle('collapsed', localStorage.getItem(railKey) === '1')
    } catch { /* The rail still works when storage is disabled. */ }
    let railVersion = 0
    let keyboard = false
    let searchOrigin: HTMLElement | null = null
    let folderFrame = 0
    const visible = () =>
      body.classList.contains('mobile') || (!compact.matches && !body.classList.contains('collapsed'))
    const sync = () => {
      const sidebar = $('#library'),
        main = $('main'),
        show = visible()
      if (sidebar) sidebar.inert = !show
      if (main) main.inert = show && compact.matches
      $('.restore')?.setAttribute('aria-expanded', String(show))
    }
    const library: LibrarySwitch = (show, focus = true) => {
      const sidebar = $('#library')
      if (!sidebar) return
      const token = ++railVersion
      const slide = !keyboard && visible() !== show && !reduced.matches && !!sidebar.getAnimations
      body.classList.toggle('rail-motion', slide)
      if (slide) sidebar.getBoundingClientRect()
      if (!compact.matches) {
        body.classList.toggle('collapsed', !show)
        try {
          localStorage.setItem(railKey, show ? '0' : '1')
        } catch { /* Keep the current session usable. */ }
      }
      body.classList.toggle('mobile', show && compact.matches)
      sync()
      if (focus) $(show ? '#library .collapse' : '.restore')?.focus({ preventScroll: true })
      if (slide) {
        const transitions = [...sidebar.getAnimations(), ...body.getAnimations()]
        Promise.allSettled(transitions.map((t) => t.finished)).then(() => {
          if (token === railVersion) body.classList.remove('rail-motion')
        })
      }
    }
    toggle.current = library
    sync()
    installHints(signal, reduced)
    installIndicators(signal, reduced)
    installSplitter(signal)
    compact.addEventListener(
      'change',
      () => {
        const focused = $('#library')?.contains(document.activeElement)
        ++railVersion
        body.classList.remove('mobile', 'rail-motion')
        sync()
        if (focused && !visible()) $('.restore')?.focus({ preventScroll: true })
      },
      { signal },
    )
    document.addEventListener(
      'pointerdown',
      (e) => {
        keyboard = false
        if (
          body.classList.contains('mobile') &&
          e.target instanceof Element &&
          !e.target.closest('#library,dialog,[role=dialog]')
        )
          library(false)
      },
      { signal, capture: true },
    )
    document.addEventListener(
      'click',
      (e) => {
        if (e.detail !== 0 || !(e.target instanceof Element)) return
        const folders = e.target.closest('#library summary')?.closest('.folders')
        if (!folders) return
        folders.classList.add('instant')
        cancelAnimationFrame(folderFrame)
        folderFrame = requestAnimationFrame(() => {
          folders.getBoundingClientRect()
          folders.classList.remove('instant')
        })
      },
      { signal, capture: true },
    )
    document.addEventListener(
      'keydown',
      (e) => {
        keyboard = true
        if (e.isComposing || e.defaultPrevented || $('dialog[open], [role=dialog][aria-modal=true]')) return
        if ((e.ctrlKey || e.metaKey) && !e.altKey && e.key === '\\') {
          e.preventDefault()
          if (!e.repeat) library(!visible())
          return
        }
        const search = $<HTMLInputElement>('#library input[name=library]')
        if (!search) return
        if ((e.ctrlKey || e.metaKey) && !e.altKey && e.key.toLowerCase() === 'k') {
          e.preventDefault()
          if (document.activeElement !== search) searchOrigin = document.activeElement as HTMLElement | null
          library(true, false)
          search.focus()
          search.select()
        } else if (e.key === 'Escape') {
          // A populated search handles Escape itself before the event reaches the document.
          if (body.classList.contains('mobile')) {
            e.preventDefault()
            library(false)
            searchOrigin = null
          } else if (document.activeElement === search) {
            e.preventDefault()
            search.blur()
            if (searchOrigin?.isConnected) searchOrigin.focus({ preventScroll: true })
            searchOrigin = null
          }
        }
      },
      { signal },
    )
    return () => {
      ++railVersion
      toggle.current = () => {}
      events.abort()
      cancelAnimationFrame(folderFrame)
      body.classList.remove('rail-motion', 'mobile', 'collapsed', 'resizing')
      const main = $('main'),
        library = $('#library')
      if (main) main.inert = false
      if (library) library.inert = false
    }
  }, [])
  return useCallback((open, focus) => toggle.current(open, focus), [])
}
