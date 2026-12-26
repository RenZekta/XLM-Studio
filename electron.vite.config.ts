import { resolve } from 'path'
import { defineConfig, externalizeDepsPlugin } from 'electron-vite'
import react from '@vitejs/plugin-react'

export default defineConfig({
  main: {
    plugins: [externalizeDepsPlugin()]
  },
  preload: {
    plugins: [externalizeDepsPlugin()]
  },
  renderer: {
    // web.html is the same UI for a browser (the web UI): there 'electron' is a stand-in that talks over HTTPS.
    define: { 'process.contextIsolated': 'false' },
    build: {
      rollupOptions: { input: { index: resolve('src/renderer/index.html'), web: resolve('src/renderer/web.html') } }
    },
    resolve: {
      alias: {
        electron: resolve('src/web/electron.ts'),
        '@electron-toolkit/preload': resolve('src/web/toolkit.ts'),
        '@renderer': resolve('src/renderer/src'),
        '@shared': resolve('src/shared')
      }
    },
    plugins: [react()]
  }
})
