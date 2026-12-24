import { useCallback, useEffect, useState } from 'react'
import { RefreshCw } from 'lucide-react'
import { Heading } from './components'
import { isTrystUrl } from './tryst'

declare const __TAB_READER_INSTALLER__: string

const connector = 'com.smartbrowser.open_tabs'
const connectorPermission: chrome.permissions.Permissions = { permissions: ['nativeMessaging'] }
const resumeScanKey = 'tryst.resumeScan'

type BrowserWindow = { browser?: string; profile?: boolean; titles: string[] }
type ScanError = 'access' | 'reload' | 'setup' | 'unavailable'

const scanErrors: Record<ScanError, string> = {
  access: 'Allow Smart Browser Assistant to connect to the Windows tab reader, then scan again.',
  reload: 'Reload Smart Browser Assistant to pick up its Windows tab reader permission.',
  setup: __TAB_READER_INSTALLER__
    ? 'Download and install the Windows tab reader, then scan again.'
    : 'Register the Windows tab reader for this extension. Run this command in PowerShell from the folder loaded in Chrome, usually dist, then scan again.',
  unavailable: 'The Windows tab reader could not complete the scan. Try again from the extension dashboard in a regular Chrome window.',
}

function isTabList(windows: unknown): windows is string[][] {
  return Array.isArray(windows) && windows.every(window =>
    Array.isArray(window) && window.every(title => typeof title === 'string'))
}

export function OpenTabs() {
  const [windows, setWindows] = useState<BrowserWindow[]>()
  const [scannedTabIds, setScannedTabIds] = useState<number[]>([])
  const [redirecting, setRedirecting] = useState(false)
  const [scanning, setScanning] = useState(false)
  const [error, setError] = useState<ScanError>()
  const [scanDetails, setScanDetails] = useState('')
  const tabCount = windows?.reduce((count, window) => count + window.titles.length, 0) ?? 0
  const runtime = globalThis.chrome?.runtime
  const installerUrl = __TAB_READER_INSTALLER__ && runtime?.getURL(__TAB_READER_INSTALLER__)

  const scan = useCallback(async (resuming = false) => {
    setScanning(true)
    setWindows(undefined)
    setScannedTabIds([])
    setError(undefined)
    setScanDetails('')
    try {
      if (!globalThis.chrome?.permissions) throw new Error('Chrome extension permissions are unavailable on this page.')
      if (chrome.extension?.inIncognitoContext) throw new Error('Tryst is open in an Incognito window.')
      const manifest = chrome.runtime.getManifest()
      if (!manifest.permissions?.includes('nativeMessaging')) {
        if (!manifest.optional_permissions?.includes('nativeMessaging')) {
          setError('reload')
          return
        }
        const allowed = resuming
          ? await chrome.permissions.contains(connectorPermission)
          : await chrome.permissions.request(connectorPermission)
        if (!allowed) {
          setError('access')
          return
        }
      }
      if (typeof chrome.runtime.sendNativeMessage !== 'function') {
        if (resuming) throw new Error('Chrome did not make native messaging available after refreshing the dashboard.')
        // Chrome can grant the permission before it adds native messaging to the current page.
        sessionStorage.setItem(resumeScanKey, 'true')
        window.location.reload()
        return
      }
      const [reply, chromeTabs] = await Promise.all([
        chrome.runtime.sendNativeMessage(connector, { action: 'list-tryst' }) as Promise<{
          status?: unknown
          windows?: unknown
          browsers?: unknown
          profiles?: unknown
          dashboardProfile?: unknown
          reason?: unknown
        } | undefined>,
        chrome.tabs.query({ windowType: 'normal' }).catch(() => []),
      ])
      if (reply?.status !== 'ok' || !isTabList(reply.windows)) {
        throw new Error(typeof reply?.reason === 'string' ? reply.reason : 'The installed reader did not return scan results.')
      }
      const browsers = Array.isArray(reply.browsers) ? reply.browsers : []
      const profiles = Array.isArray(reply.profiles) ? reply.profiles : []
      const dashboardProfile = Array.isArray(reply.dashboardProfile) ? reply.dashboardProfile : []
      const dashboardTitles = reply.windows.flatMap((titles, index) => dashboardProfile[index] === true ? titles : [])
      const matches = reply.windows.map((titles, index) => {
        const browser = browsers[index]
        return { titles, browser: typeof browser === 'string' ? browser : undefined, profile: profiles[index] === true }
      })
      const backgroundWindows = new Map<number, BrowserWindow>()
      const redirectTabIds: number[] = []
      const seenRedirectIds = new Set<number>()
      for (const tab of chromeTabs) {
        if (tab.incognito || !isTrystUrl(tab.url)) continue
        if (tab.id !== undefined && !seenRedirectIds.has(tab.id)) {
          seenRedirectIds.add(tab.id)
          redirectTabIds.push(tab.id)
        }
        if (tab.active) continue
        const title = tab.title?.trim() || 'Untitled tab'
        const listed = dashboardTitles.indexOf(title)
        if (listed !== -1) {
          dashboardTitles.splice(listed, 1)
          continue
        }
        const window = backgroundWindows.get(tab.windowId) ?? { browser: 'Chrome', titles: [] }
        window.titles.push(title)
        backgroundWindows.set(tab.windowId, window)
      }
      setWindows([...matches, ...backgroundWindows.values()])
      setScannedTabIds(redirectTabIds)
    } catch (failure) {
      const details = failure instanceof Error ? failure.message : typeof failure === 'string' ? failure : ''
      const needsSetup = /(?:native messaging host (?:not found|is forbidden)|failed to start native messaging host|native host has exited)/i.test(details)
      const needsReload = /only permissions specified in the manifest/i.test(details)
      setError(needsReload ? 'reload' : needsSetup ? 'setup' : 'unavailable')
      setScanDetails(details)
    } finally {
      setScanning(false)
    }
  }, [])

  const runRedirect = useCallback(async () => {
    if (redirecting || scanning || scannedTabIds.length === 0) return
    setRedirecting(true)
    try {
      await chrome.runtime.sendMessage({
        channel: 'tryst',
        action: 'redirect-tabs',
        tabIds: scannedTabIds,
      })
    } finally {
      setRedirecting(false)
    }
  }, [redirecting, scanning, scannedTabIds])

  useEffect(() => {
    if (sessionStorage.getItem(resumeScanKey) === null) return
    sessionStorage.removeItem(resumeScanKey)
    void scan(true)
  }, [scan])

  return <div className="open-tabs">
    <Heading title="Tryst" description="Find tryst.link tabs across open browser windows." action={
      <div className="open-tabs-actions">
        {installerUrl && <a className="button secondary" href={installerUrl}
          download={`install-tab-reader-${runtime?.id}.exe`}>Download Windows installer</a>}
        <button type="button" className="button secondary" onClick={() => void scan()} disabled={scanning}>
          <RefreshCw size={16} aria-hidden="true" /> Scan browser windows
        </button>
      </div>
    } />
    <div role="status" className="muted open-tabs-status">
      {scanning && 'Checking for tryst.link tabs…'}
      {windows && (tabCount > 0
        ? `${tabCount} matching ${tabCount === 1 ? 'tab' : 'tabs'}`
        : 'No verified tryst.link tabs found. Leave a Tryst tab selected in another window, then scan again.')}
    </div>
    {windows && tabCount === 0 && <button type="button" className="button secondary" onClick={() => {
      void chrome.windows.create({ url: chrome.runtime.getURL('index.html#open-tabs') })
        .catch(() => setError('unavailable'))
    }}>Open scanner in a separate window</button>}
    {error && <section className="panel editor-body tab-reader-error" role="alert">
      <p>{scanErrors[error]}</p>
      {scanDetails && <p className="muted">{scanDetails}</p>}
      {error === 'reload' && <button type="button" className="button secondary" onClick={() => chrome.runtime.reload()}>Reload extension</button>}
      {error === 'setup' && !__TAB_READER_INSTALLER__ &&
        <code>{`.\\windows-tab-reader\\register-open-tabs.ps1 -ExtensionId ${chrome.runtime.id}`}</code>}
    </section>}
    {windows && windows.length > 0 && <div className="open-tab-profiles">
      {windows.map(({ browser, profile, titles }, index) => <section className="panel tab-window" key={index}>
        <div className="panel-head"><h2>{browser ? `${browser} ${profile ? 'profile' : 'window'}` : 'Window'} {index + 1}</h2></div>
        <ul>{titles.map((title, position) => <li key={position} className="record">{title}</li>)}</ul>
      </section>)}
    </div>}
    {windows && tabCount > 0 && !error && <div className="manual-run-panel">
      <button type="button" className="button primary" onClick={() => void runRedirect()}
        disabled={redirecting || scanning || scannedTabIds.length === 0}>
        Run
      </button>
    </div>}
  </div>
}
