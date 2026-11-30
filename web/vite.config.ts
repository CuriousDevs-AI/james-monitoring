import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'
import { fileURLToPath } from 'node:url'

// Built into the Python package so users never need Node. `npm run dev` proxies the API to a local `jm run`.
export default defineConfig({
  plugins: [react(), tailwindcss()],
  resolve: { alias: { '@': fileURLToPath(new URL('./src', import.meta.url)) } },
  build: { outDir: '../james_monitoring/web', emptyOutDir: true, assetsDir: 'assets' },
  server: { port: 5173, proxy: { '/api': process.env.JM_API ?? 'http://127.0.0.1:8765' } },
})
