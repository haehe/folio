import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'

import { pdfAssetsPlugin } from './src/pdf/pdfAssetsPlugin'

export default defineConfig({ plugins: [react(), pdfAssetsPlugin()], base: './' })
