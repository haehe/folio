/**
 * Own zoom only while the pointer is over this canvas. React's delegated wheel
 * listener is passive, so cancel browser pinch here, including at the zoom limits.
 */
export function bindCanvasZoom(
  element: HTMLElement,
  zoomAt: (factor: number, clientX: number, clientY: number) => void,
) {
  let gestureScale: number | null = null
  const wheel = (event: WheelEvent) => {
    if (!(event.ctrlKey || event.metaKey) || event.defaultPrevented || !event.cancelable) return
    event.preventDefault()
    if (gestureScale !== null || !event.deltaY) return
    // Chromium encodes a pinch as a series of small logarithmic wheel deltas.
    // Limit a discrete mouse notch to about 10% without quantising finger movement.
    const unit = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? element.clientHeight : 1
    const step = Math.max(-0.1, Math.min(0.1, -event.deltaY * unit / 100))
    zoomAt(Math.exp(step), event.clientX, event.clientY)
  }

  // Safari reports the cumulative scale since gesturestart, not an increment.
  function gesture(event: Event) {
    const { scale, clientX, clientY } = event as MouseEvent & { scale: number }
    if (event.type === 'gestureend') {
      if (gestureScale !== null) event.preventDefault()
      gestureScale = null
      return
    }
    if (event.defaultPrevented || !event.cancelable || !Number.isFinite(scale) || scale <= 0) return
    event.preventDefault()
    const previous = gestureScale
    gestureScale = scale
    if (event.type === 'gesturestart' || previous === null || previous === scale) return
    const bounds = element.getBoundingClientRect()
    zoomAt(scale / previous, clientX ?? bounds.left + bounds.width / 2, clientY ?? bounds.top + bounds.height / 2)
  }

  const gestures = ['gesturestart', 'gesturechange', 'gestureend']
  element.addEventListener('wheel', wheel, { passive: false })
  for (const type of gestures) element.addEventListener(type, gesture, { passive: false })
  return () => {
    element.removeEventListener('wheel', wheel)
    for (const type of gestures) element.removeEventListener(type, gesture)
  }
}
