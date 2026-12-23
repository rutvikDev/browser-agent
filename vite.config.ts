import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import tailwind from '@tailwindcss/vite'
import { readFileSync } from 'node:fs'
import { parseEnv } from 'node:util'

export default defineConfig({
  base: './',
  plugins: [react(), tailwind(), {
    name: 'windows-tab-reader',
    apply: 'build',
    generateBundle() {
      for (const file of ['open-tabs.cs', 'register-open-tabs.ps1']) {
        const source = readFileSync(new URL(`./native/${file}`, import.meta.url))
        this.emitFile({ type: 'asset', fileName: `windows-tab-reader/${file}`, source })
      }
    },
  }, {
    name: 'local-schedule-credentials',
    apply: 'build',
    generateBundle() {
      let contents: string
      try { contents = readFileSync(new URL('./.env', import.meta.url), 'utf8') }
      catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'ENOENT') return
        throw error
      }
      const { token } = parseEnv(contents)
      if (token) this.emitFile({ type: 'asset', fileName: 'local-schedule-token.txt', source: token })
    },
  }],
  build: {
    rollupOptions: {
      input: { dashboard: 'index.html', popup: 'popup.html', background: 'src/background.ts' },
      output: { entryFileNames: chunk => chunk.name === 'background' ? 'background.js' : 'assets/[name]-[hash].js' },
    },
  },
})
