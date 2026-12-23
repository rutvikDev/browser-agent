import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import tailwind from '@tailwindcss/vite'
import { execFileSync } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, rmSync, rmdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseEnv } from 'node:util'

const windowsFramework = process.platform === 'win32' && process.env.WINDIR
  ? ['Framework64', 'Framework']
    .map(framework => join(process.env.WINDIR!, 'Microsoft.NET', framework, 'v4.0.30319'))
    .find(framework => existsSync(join(framework, 'csc.exe')))
  : undefined
const tabReaderInstaller = 'windows-tab-reader/install-tab-reader.exe'

function buildTabReaderInstaller(framework: string) {
  const temporary = mkdtempSync(join(tmpdir(), 'smart-browser-tab-reader-'))
  const compiler = join(framework, 'csc.exe')
  const nativeSource = (file: string) => fileURLToPath(new URL(`./native/${file}`, import.meta.url))
  const references = ['System.Web.Extensions.dll', 'WPF/UIAutomationClient.dll', 'WPF/UIAutomationTypes.dll', 'WPF/WindowsBase.dll']
    .map(file => `/reference:${join(framework, file)}`)
  try {
    execFileSync(compiler, ['/nologo', '/target:winexe', '/optimize+', '/out:open-tabs.exe', ...references,
      nativeSource('open-tabs.cs')], { cwd: temporary, windowsHide: true })
    execFileSync(compiler, ['/nologo', '/target:winexe', '/optimize+', '/out:install-tab-reader.exe',
      references[0], '/resource:open-tabs.exe,OpenTabsHost,private', nativeSource('install-open-tabs.cs')],
    { cwd: temporary, windowsHide: true })
    return readFileSync(join(temporary, 'install-tab-reader.exe'))
  } finally {
    rmSync(join(temporary, 'open-tabs.exe'), { force: true })
    rmSync(join(temporary, 'install-tab-reader.exe'), { force: true })
    rmdirSync(temporary)
  }
}

export default defineConfig({
  base: './',
  define: {
    __TAB_READER_INSTALLER__: JSON.stringify(windowsFramework ? tabReaderInstaller : ''),
  },
  plugins: [react(), tailwind(), {
    name: 'windows-tab-reader',
    apply: 'build',
    generateBundle() {
      for (const file of ['open-tabs.cs', 'register-open-tabs.ps1']) {
        const source = readFileSync(new URL(`./native/${file}`, import.meta.url))
        this.emitFile({ type: 'asset', fileName: `windows-tab-reader/${file}`, source })
      }
      if (windowsFramework) {
        this.emitFile({ type: 'asset', fileName: tabReaderInstaller, source: buildTabReaderInstaller(windowsFramework) })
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
