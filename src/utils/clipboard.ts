export async function writeClipboardText(text: string): Promise<void> {
  if (window.desktop?.copyText) {
    await window.desktop.copyText(text)
    return
  }
  if (navigator.clipboard?.writeText) {
    try {
      await navigator.clipboard.writeText(text)
      return
    } catch {
      /* fall back below */
    }
  }
  const node = document.createElement('textarea')
  node.value = text
  node.setAttribute('readonly', 'true')
  node.style.position = 'fixed'
  node.style.opacity = '0'
  node.style.pointerEvents = 'none'
  document.body.appendChild(node)
  node.select()
  node.setSelectionRange(0, node.value.length)
  try {
    if (!document.execCommand('copy')) throw new Error('copy failed')
  } finally {
    document.body.removeChild(node)
  }
}
