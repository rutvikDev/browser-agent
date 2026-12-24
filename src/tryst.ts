export const trystDomain = 'tryst.link'
export const trystDashboardUrl = 'https://app.tryst.link/members/providers'

const dashboardTarget = new URL(trystDashboardUrl)

function normalizePath(pathname: string) {
  return pathname.replace(/\/+$/, '') || '/'
}

function parseHttpUrl(address?: string): { url: URL; host: string } | undefined {
  if (!address) return undefined
  try {
    const url = new URL(address)
    if (url.protocol !== 'https:' && url.protocol !== 'http:') return undefined
    const host = url.hostname.replace(/\.+$/, '')
    return { url, host }
  } catch {
    return undefined
  }
}

export function isTrystUrl(address?: string): boolean {
  const parsed = parseHttpUrl(address)
  if (!parsed) return false
  return parsed.host === trystDomain || parsed.host.endsWith(`.${trystDomain}`)
}

export function isTrystHomepageUrl(address?: string): boolean {
  const parsed = parseHttpUrl(address)
  if (!parsed) return false
  const isApexOrWww = parsed.host === trystDomain || parsed.host === `www.${trystDomain}`
  return isApexOrWww && parsed.url.pathname === '/'
}

export function isTrystDashboardUrl(address?: string): boolean {
  const parsed = parseHttpUrl(address)
  if (!parsed) return false
  return parsed.host === dashboardTarget.hostname &&
    normalizePath(parsed.url.pathname) === normalizePath(dashboardTarget.pathname)
}

