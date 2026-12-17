import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'

import { pdfAssetsPlugin } from './src/pdf/pdfAssetsPlugin'

export default defineConfig({
  plugins: [react(), pdfAssetsPlugin()],
  base: './',
  build: {
    chunkSizeWarningLimit: 3000,
    rollupOptions: {
      output: {
        manualChunks(id) {
          const normalizedId = id.replace(/\\/g, '/')
          if (normalizedId.includes('/node_modules/@cortex-js/compute-engine/dist/esm-min/')) {
            const relative = normalizedId.split('/node_modules/@cortex-js/compute-engine/dist/esm-min/')[1] || ''
            if (relative.startsWith('chunks/')) {
              return `compute-engine-${relative.split('/')[1]?.replace(/\.[^.]+$/, '') || 'chunk'}`
            }
            return `compute-engine-${relative.split('/')[0]?.replace(/\.[^.]+$/, '') || 'core'}`
          }
          if (normalizedId.includes('/node_modules/pdfjs-dist/')) return 'pdfjs-vendor'
          if (normalizedId.includes('/node_modules/katex/')) return 'katex-vendor'
          if (normalizedId.includes('/node_modules/lucide-react/')) return 'ui-vendor'
          if (normalizedId.includes('/node_modules/react/') || normalizedId.includes('/node_modules/react-dom/')) {
            return 'react-vendor'
          }
          return undefined
        },
      },
    },
  },
})
