import { createRoot } from 'react-dom/client'
import { startVault } from './services/vault'
import { App } from './App'
import { PdfPopoutApp } from './pdf/PdfPopoutApp'
import { ScreenCaptureView } from './pdf/ScreenCaptureOverlay'
import './app.css'

const view = new URLSearchParams(window.location.search).get('view')
const root = createRoot(document.getElementById('root')!)
if (view === 'pdf') {
  root.render(<PdfPopoutApp />)
} else if (view === 'capture') {
  root.render(<ScreenCaptureView />)
} else {
  startVault()
  root.render(<App />)
}
