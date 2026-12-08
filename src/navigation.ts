import { hostPermission } from './data'

export class SignInRequired extends Error {}

function pageLoadError(url: string) {
  const { hostname } = new URL(url)
  const hint = hostname === 'localhost' || hostname === '127.0.0.1'
    ? 'Check that the local server is running and that the port and form URL are correct.'
    : 'Check the URL and open it in Chrome before trying again.'
  return new Error('Chrome could not load ' + url + '. ' + hint)
}

export function pageAccessError(error: unknown, url: string) {
  return error instanceof Error && /showing error page|net::ERR_[A-Z_]+/i.test(error.message) ? pageLoadError(url) : error
}

function googleForm(url: URL) {
  if (url.origin !== 'https://docs.google.com') return null
  return url.pathname.match(/^\/forms\/(?:u\/(\d+)\/)?d\/(e\/)?([\w-]+)\/viewform\/?$/)
}

function isApprovedPage(configured: string, actual: string) {
  if (actual === configured) return true
  const expected = new URL(configured)
  const destination = new URL(actual)
  const savedForm = googleForm(expected)
  const loadedForm = googleForm(destination)
  if (!savedForm || !loadedForm || savedForm[2] !== loadedForm[2] || savedForm[3] !== loadedForm[3]) return false
  if (destination.username || destination.password || expected.hash !== destination.hash) return false
  if (savedForm[1] !== undefined && savedForm[1] !== loadedForm[1]) return false

  // Google can add source and account-routing parameters to the same form link.
  // Keep any explicit account choice and all form parameters, including prefilled entries.
  for (const key of ['usp', 'pli']) {
    expected.searchParams.delete(key)
    destination.searchParams.delete(key)
  }
  if (!expected.searchParams.has('authuser')) destination.searchParams.delete('authuser')
  expected.searchParams.sort()
  destination.searchParams.sort()
  return expected.searchParams.toString() === destination.searchParams.toString()
}

export async function waitForApprovedPage(tabId: number, configured: string) {
  const deadline = Date.now() + 15000
  let lastTab: chrome.tabs.Tab | undefined
  do {
    try { lastTab = await chrome.tabs.get(tabId) }
    catch { throw new Error('The website tab was closed. Start a new workflow to reopen it.') }
    const { url, pendingUrl, status } = lastTab
    if (url && url !== 'about:blank' && !pendingUrl && status === 'complete') {
      if (url.startsWith('chrome-error:')) throw pageLoadError(configured)
      if (isApprovedPage(configured, url)) return url
      if (new URL(url).origin === new URL(configured).origin && /(?:^|\/)(?:sign-?in|log-?in|auth)(?:\/|$)/i.test(new URL(url).pathname)) {
        throw new SignInRequired('Sign in on the website, then select Retry profile.')
      }
      throw new Error('The website opened a different page. Sign in if prompted and retry using the direct form URL.')
    }
    await new Promise(resolve => setTimeout(resolve, 200))
  } while (Date.now() < deadline)

  if (!(await chrome.permissions.contains(hostPermission(configured)))) {
    throw new Error('Chrome host access is missing. Grant access for this website in Website Master and try again.')
  }
  if (lastTab?.status === 'complete' && !lastTab.url) {
    const { hostname } = new URL(configured)
    if (hostname === 'localhost' || hostname === '127.0.0.1') throw pageLoadError(configured)
    throw new Error('The website may have redirected to a sign-in or another site. Open the website tab, complete any sign-in, and try again.')
  }
  throw new Error('The form took too long to open. Check the website tab and try again.')
}
