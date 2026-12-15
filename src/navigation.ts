import { hostPermission, store } from './data'

export class SignInRequired extends Error {}

export async function signInWithSavedCredentials(tabId: number, configured: string, siteId: string | undefined, signal: AbortSignal) {
  if (!siteId) return false
  const credentials = await store.credential({ id: siteId, url: configured })
  if (!credentials) return false
  const tab = await chrome.tabs.get(tabId)
  if (!tab.url || new URL(tab.url).origin !== new URL(configured).origin) return false
  signal.throwIfAborted()
  const [result] = await chrome.scripting.executeScript({ target: { tabId },
    args: [credentials.username, credentials.password], func: (loginName: string, loginPassword: string) => {
    const forms = [...document.querySelectorAll<HTMLFormElement>('form')].filter(form => form.querySelector('input[type=password]'))
    if (forms.length !== 1) return false
    const form = forms[0]
    const password = form.querySelector<HTMLInputElement>('input[type=password]')
    const username = form.querySelector<HTMLInputElement>('input[type=email], input[autocomplete=username], input[name=username], input[name=account], input[type=text]')
    if (!password || !username || form.method.toLowerCase() !== 'post' ||
        new URL(form.action).origin !== location.origin || !form.contains(username) || !form.contains(password)) return false
    username.value = loginName
    password.value = loginPassword
    username.dispatchEvent(new Event('input', { bubbles: true }))
    password.dispatchEvent(new Event('input', { bubbles: true }))
    form.requestSubmit()
    return true
  } })
  if (!result?.result) return false
  const deadline = Date.now() + 10000
  while (Date.now() < deadline) {
    signal.throwIfAborted()
    const current = await chrome.tabs.get(tabId)
    if (current.status === 'complete' && !current.pendingUrl && current.url && current.url !== tab.url) return true
    if (current.status === 'complete' && !current.pendingUrl && current.url === tab.url) {
      const [remaining] = await chrome.scripting.executeScript({ target: { tabId }, func: () =>
        [...document.querySelectorAll<HTMLInputElement>('input[type=password]')].some(input => input.getClientRects().length > 0) }).catch(() => [])
      if (remaining?.result === false) return true
    }
    await new Promise(resolve => setTimeout(resolve, 200))
  }
  return false
}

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

async function pageNeedsSignIn(tabId: number) {
  const [scan] = await chrome.scripting.executeScript({ target: { tabId }, func: () => {
    const passwords = [...document.querySelectorAll<HTMLInputElement>('input[type=password]')]
      .filter(input => !input.disabled && input.getClientRects().length > 0)
    if (passwords.length !== 1) return false
    const form = passwords[0].form
    if (!form || !form.getClientRects().length) return false
    const username = form.querySelector<HTMLInputElement>('input[type=email], input[autocomplete=username], input[name=username], input[name=account], input[type=text]')
    return Boolean(username && !username.disabled && username.getClientRects().length > 0)
  } }).catch(() => [])
  return scan?.result === true
}

export async function waitForApprovedPage(tabId: number, configured: string, matchesPage = isApprovedPage) {
  const deadline = Date.now() + 15000
  let lastTab: chrome.tabs.Tab | undefined
  do {
    try { lastTab = await chrome.tabs.get(tabId) }
    catch { throw new Error('The website tab was closed. Start a new workflow to reopen it.') }
    const { url, pendingUrl, status } = lastTab
    if (url && url !== 'about:blank' && !pendingUrl && status === 'complete') {
      if (url.startsWith('chrome-error:')) throw pageLoadError(configured)
      const destination = new URL(url)
      if (destination.origin === new URL(configured).origin && await pageNeedsSignIn(tabId)) {
        throw new SignInRequired('Sign in on the website to continue.')
      }
      if (matchesPage(configured, url)) return url
      if (destination.origin === new URL(configured).origin && /(?:^|\/)(?:sign-?in|log-?in|auth)(?:\.(?:html?|php|aspx?))?(?:\/|$)/i.test(destination.pathname)) {
        throw new SignInRequired('Sign in on the website to continue.')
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
