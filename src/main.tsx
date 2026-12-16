import { createRoot } from 'react-dom/client'
import { startVault } from './services/vault'
import { applyTheme, readTheme } from './services/preferences'

const view = new URLSearchParams(window.location.search || window.location.hash.slice(1)).get('view')
const root = createRoot(document.getElementById('root')!)

// The two work surfaces share one vault, but have separate keyboard scopes and styles.
async function boot() {
  if (view !== 'capture' && view !== 'pdf') {
    document.documentElement.dataset.view = view === 'advanced' ? 'advanced' : 'reading'
    applyTheme(readTheme())
  }
  if (view === 'pdf' || view === 'capture' || view === 'advanced') {
    await import('./app.css')
    if (view === 'pdf') {
      const { PdfPopoutApp } = await import('./pdf/PdfPopoutApp')
      root.render(<PdfPopoutApp />)
    } else if (view === 'capture') {
      const { ScreenCaptureView } = await import('./pdf/ScreenCaptureOverlay')
      root.render(<ScreenCaptureView />)
    } else {
      const { App } = await import('./App')
      startVault()
      root.render(<App />)
    }
    return
  }
  const { Reading } = await import('./folio/Reading')
  startVault()
  root.render(<Reading />)
}

void boot().catch((error) => {
  document.getElementById('root')!.textContent = '无法载入工作台，请刷新重试。' + String(error)
})
