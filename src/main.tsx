import { createRoot } from 'react-dom/client'
import { startVault } from './services/vault'
import { App } from './App'
import './app.css'
startVault()
createRoot(document.getElementById('root')!).render(<App />)
