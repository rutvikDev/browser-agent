import { useState } from 'react'
import { RefreshCw } from 'lucide-react'
import { Heading } from './components'
import { isTrystUrl } from './tryst'

declare const __TAB_READER_INSTALLER__: string

const connector = 'com.smartbrowser.open_tabs'
const connectorPermission: chrome.permissions.Permissions = { permissions: ['nativeMessaging'] }

type BrowserWindow = { browser?: string; profile?: boolean; titles: string[] }
type ScanError = 'access' | 'setup' | 'unavailable'
type RedirectSummary = {
  matched: number
  redirected: number
  alreadyDashboard: number
  skipped: number
  failed: number
}

const scanErrors: Record<ScanError, string> = {
  access: 'Allow Smart Browser Assistant to connect to the Windows tab reader, then scan again.',
  setup: __TAB_READER_INSTALLER__
    ? 'Install the Windows tab reader once, then scan again.'
    : 'Register the Windows tab reader for this extension. Run this command in PowerShell from the folder loaded in Chrome, usually dist, then scan again.',
  unavailable: 'The Windows tab reader could not complete the scan. Try again from the extension dashboard in a regular Chrome window.',
}

function isTabList(windows: unknown): windows is string[][] {
  return Array.isArray(windows) && windows.every(window =>
    Array.isArray(window) && window.every(title => typeof title === 'string'))
}

export function OpenTabs() {
  const [windows, setWindows] = useState<BrowserWindow[]>()
  const [redirectSummary, setRedirectSummary] = useState<RedirectSummary>()
  const [scanning, setScanning] = useState(false)
  const [error, setError] = useState<ScanError>()
  const tabCount = windows?.reduce((count, window) => count + window.titles.length, 0) ?? 0

  async function scan() {
    setScanning(true)
    setWindows(undefined)
    setRedirectSummary(undefined)
    setError(undefined)
    try {
      if (!globalThis.chrome?.permissions || chrome.extension.inIncognitoContext) {
        setError('unavailable')
        return
      }
      if (!await chrome.permissions.request(connectorPermission)) {
        setError('access')
        return
      }
      const [reply, chromeTabs] = await Promise.all([
        chrome.runtime.sendNativeMessage(connector, { action: 'list-tryst' }) as Promise<{
          status?: unknown
          windows?: unknown
          browsers?: unknown
          profiles?: unknown
          dashboardProfile?: unknown
        } | undefined>,
        chrome.tabs.query({ windowType: 'normal' }).catch(() => []),
      ])
      if (reply?.status !== 'ok' || !isTabList(reply.windows)) throw new Error('Windows scan unavailable')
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
      if (redirectTabIds.length > 0) {
        const response = await chrome.runtime.sendMessage({
          channel: 'tryst',
          action: 'redirect-tabs',
          tabIds: redirectTabIds,
        }) as { ok?: boolean; summary?: RedirectSummary } | undefined
        if (response?.ok && response.summary) setRedirectSummary(response.summary)
      }
    } catch (failure) {
      const needsSetup = failure instanceof Error && /native messaging host (?:not found|is forbidden)/i.test(failure.message)
      setError(needsSetup ? 'setup' : 'unavailable')
    } finally {
      setScanning(false)
    }
  }

  return <div className="open-tabs">
    <Heading title="Tryst" description="Find tryst.link tabs across open browser windows." action={
      <button type="button" className="button secondary" onClick={() => void scan()} disabled={scanning}>
        <RefreshCw size={16} aria-hidden="true" /> Scan browser windows
      </button>
    } />
    <div role="status" className="muted open-tabs-status">
      {scanning && 'Checking for tryst.link tabs…'}
      {windows && (tabCount > 0
        ? `${tabCount} matching ${tabCount === 1 ? 'tab' : 'tabs'}` + (redirectSummary
          ? ` — redirected ${redirectSummary.redirected} to Tryst Dashboard` +
            (redirectSummary.alreadyDashboard > 0 ? `, ${redirectSummary.alreadyDashboard} already on Dashboard` : '') +
            (redirectSummary.skipped > 0 ? `, ${redirectSummary.skipped} skipped` : '') +
            (redirectSummary.failed > 0 ? `, ${redirectSummary.failed} failed` : '') +
            (tabCount > redirectSummary.matched
              ? `, ${tabCount - redirectSummary.matched} in another browser/profile (open the extension there to redirect)`
              : '')
          : ' — no controllable Tryst tabs in this browser profile')
        : 'No verified tryst.link tabs found. Leave a Tryst tab selected in another window, then scan again.')}
    </div>
    {windows && tabCount === 0 && <button type="button" className="button secondary" onClick={() => {
      void chrome.windows.create({ url: chrome.runtime.getURL('index.html#open-tabs') })
        .catch(() => setError('unavailable'))
    }}>Open scanner in a separate window</button>}
    {error && <section className="panel editor-body tab-reader-error" role="alert">
      <p>{scanErrors[error]}</p>
      {error === 'setup' && (__TAB_READER_INSTALLER__
        ? <a className="button primary" href={chrome.runtime.getURL(__TAB_READER_INSTALLER__)}
          download={`install-tab-reader-${chrome.runtime.id}.exe`}>Download Windows installer</a>
        : <code>{`.\\windows-tab-reader\\register-open-tabs.ps1 -ExtensionId ${chrome.runtime.id}`}</code>)}
    </section>}
    {windows && windows.length > 0 && <div className="open-tab-profiles">
      {windows.map(({ browser, profile, titles }, index) => <section className="panel tab-window" key={index}>
        <div className="panel-head"><h2>{browser ? `${browser} ${profile ? 'profile' : 'window'}` : 'Window'} {index + 1}</h2></div>
        <ul>{titles.map((title, position) => <li key={position} className="record">{title}</li>)}</ul>
      </section>)}
    </div>}
  </div>
}
