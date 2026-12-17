import { createRoot } from 'react-dom/client'
import { startVault } from './services/vault'
import { applyTheme, readTheme } from './services/preferences'
import { App } from './App'
import { PdfPopoutApp } from './pdf/PdfPopoutApp'
import { ScreenCaptureView } from './pdf/ScreenCaptureOverlay'
import './app.css'

const view = new URLSearchParams(window.location.search || window.location.hash.slice(1)).get('view')
const root = createRoot(document.getElementById('root')!)

// PDF / 截屏独立视图与主工作台共用同一份笔记库，但拥有各自更精简的键盘与样式作用域。
if (view === 'pdf') {
  root.render(<PdfPopoutApp />)
} else if (view === 'capture') {
  root.render(<ScreenCaptureView />)
} else {
  // 挂载主 App 前先声明 advanced 视图并同步主题，确保 paper.css / manuscript.css 生效且无白屏闪烁。
  document.documentElement.dataset.view = 'advanced'
  applyTheme(readTheme())
  startVault()
  root.render(<App />)
}
