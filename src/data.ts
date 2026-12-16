import type { PageAction } from './assistant/page'
import { clearMediaDatabase } from './media'

export type Website = { id: string; name: string; url: string; enabled: boolean }
export type WebsiteCredential = { siteId: string; url: string; username: string; password: string }
export const fieldTypes = ['Text', 'Number', 'Date', 'Time', 'Checkbox', 'Image', 'Video'] as const
export type FieldType = typeof fieldTypes[number]
export type TemplateField = { id: string; label: string; type: FieldType; value: string }
export type Template = { id: string; name: string; fields: TemplateField[] }
export type Status = 'Pending' | 'Running' | 'Review Required' | 'Completed' | 'Failed' | 'Cancelled'
export type PreparedDraft = {
  conversationId: string; profileId: string; destinationUrl: string; savedSiteId?: string
  tabId: number; documentId: string; url: string; signature: string; action: PageAction
}
export type Activity = {
  id: string; website: string; template: string; started: string; status: Status
  issues: string[]; error?: string; applied?: boolean; attachedImages?: number
  assistantRunning?: boolean
  receipt?: { text: string; url: string; confirmedAt: string; filenameOnly?: boolean }
  destinationUrl?: string
  draft?: PreparedDraft
}

const demoOrigin = 'http://127.0.0.1:4173'
const profileDemoWebsites: Website[] = [
  { id: 'demo-casting-profile', name: 'Casting Profile', url: `${demoOrigin}/casting-profile`, enabled: true },
  { id: 'demo-performer-intake', name: 'Performer Intake', url: `${demoOrigin}/performer-intake`, enabled: true },
]
export const demoWebsites: Website[] = [
  { id: 'demo-product', name: 'Product Portal', url: `${demoOrigin}/product`, enabled: true },
  { id: 'demo-inventory', name: 'Inventory Management', url: `${demoOrigin}/inventory`, enabled: true },
  { id: 'demo-registration', name: 'Event Registration', url: `${demoOrigin}/registration`, enabled: true },
  ...profileDemoWebsites,
]
export const demoTemplate: Template = {
  id: 'demo-template', name: 'Sample product & event',
  fields: [
    ['Name', 'Text', 'Avery Morgan'], ['Title', 'Text', 'Field Notes Kit'],
    ['Description', 'Text', 'A compact notebook and field guide for the design team.'],
    ['Date', 'Date', '2027-05-14'], ['Time', 'Time', '10:30'], ['Category', 'Text', 'Supplies'],
    ['Location', 'Text', 'Studio A'], ['Quantity', 'Number', '24'],
    ['Featured', 'Checkbox', 'true'], ['Availability', 'Text', 'In stock'], ['Attendance', 'Text', 'In person'],
  ].map(([label, type, value], index) => ({ id: `sample-${index}`, label, type: type as FieldType, value })),
}

function missingDemoWebsites(websites: Website[], saved: Record<string, unknown>) {
  const entries = websites.map(site => [`website:${site.id}`, site] as const)
  return Object.fromEntries(entries.filter(([key]) => !(key in saved)))
}

export const store = {
  async credential(site: Pick<Website, 'id' | 'url'>) {
    const key = 'credential:' + site.id
    const saved = (await chrome.storage.local.get(key))[key] as WebsiteCredential | undefined
    return saved?.url === site.url ? saved : undefined
  },
  async saveCredential(site: Pick<Website, 'id' | 'url'>, username: string, password: string) {
    const key = 'website:' + site.id
    const saved = (await chrome.storage.local.get(key))[key] as Website | undefined
    if (!saved || !saved.enabled || saved.url !== site.url) throw new Error('Save and enable this website before adding its login.')
    if (!username.trim() || !password) throw new Error('Enter both the login name and password.')
    await chrome.storage.local.set({ ['credential:' + site.id]: { siteId: site.id, url: site.url, username: username.trim(), password } satisfies WebsiteCredential })
  },
  removeCredential(id: string) { return chrome.storage.local.remove('credential:' + id) },
  async read() {
    const records = await chrome.storage.local.get(null)
    const list = <T,>(prefix: string) => Object.entries(records)
      .filter(([key]) => key.startsWith(`${prefix}:`)).map(([, value]) => value as T)
    return { websites: list<Website>('website'), templates: list<Template>('template'), activity: list<Activity>('activity') }
  },
  save(kind: 'website' | 'template' | 'activity', record: Website | Template | Activity) {
    const write = () => chrome.storage.local.set({ [`${kind}:${record.id}`]: record })
    if (kind !== 'website' || !('url' in record)) return write()
    return navigator.locks.request('website-catalog', async () => {
      const { websites } = await store.read()
      const existing = websites.find(site => site.url === record.url && site.id !== record.id)
      if (existing) throw new Error('This URL is already saved as ' + existing.name + '.')
      const previous = websites.find(site => site.id === record.id)
      await write()
      if (previous && previous.url !== record.url) await store.removeCredential(record.id)
    })
  },
  remove(kind: 'website' | 'template', id: string) {
    const remove = () => chrome.storage.local.remove(kind === 'website' ? [`website:${id}`, `credential:${id}`] : `template:${id}`)
    return kind === 'website' ? navigator.locks.request('website-catalog', remove) : remove()
  },
  rememberWebsite(destination: { url: string; name: string; savedId?: string }) {
    return navigator.locks.request('website-catalog', async () => {
      const { websites } = await store.read()
      const url = websiteUrl(destination.url)
      const existing = destination.savedId ? websites.find(site => site.id === destination.savedId) : websites.find(site => site.url === url.href && site.enabled)
      if (existing?.enabled && existing.url === url.href) return existing
      if (destination.savedId || websites.some(site => site.url === url.href && !site.enabled)) throw new Error('The website is disabled or its configuration changed.')
      const name = websites.some(site => site.name === destination.name) ? url.host + url.pathname + url.search : destination.name
      const record = { id: crypto.randomUUID(), name, url: url.href, enabled: true }
      await chrome.storage.local.set({ ['website:' + record.id]: record })
      return record
    })
  },
  async seed() {
    const keys = profileDemoWebsites.map(site => `website:${site.id}`)
    const data = await chrome.storage.local.get(['initialized', 'profileDemoSitesAdded', ...keys])
    if (!data.initialized) {
      await store.loadDemo()
    } else if (!data.profileDemoSitesAdded) {
      await chrome.storage.local.set({ ...missingDemoWebsites(profileDemoWebsites, data), profileDemoSitesAdded: true })
    }
  },
  async loadDemo() {
    const records = await chrome.storage.local.get(null)
    const additions: Record<string, unknown> = { ...missingDemoWebsites(demoWebsites, records), initialized: true, profileDemoSitesAdded: true }
    const key = `template:${demoTemplate.id}`
    if (!records[key]) additions[key] = demoTemplate
    await chrome.storage.local.set(additions)
  },
}

export const websiteAddressInText = /https?:\/\/[^\s<>"\x60]+|(?<![\w.@/:-])(?:localhost|127\.0\.0\.1)(?=:\d|[/?#])[^\s<>"\x60]*/gi

export function websiteUrl(value: string) {
  const address = value.trim()
  const url = new URL(/^(?:localhost|127\.0\.0\.1)(?=:\d|[/?#])/i.test(address) ? 'http://' + address : address)
  const loopback = ['localhost', '127.0.0.1'].includes(url.hostname)
  if ((url.protocol !== 'https:' && !(url.protocol === 'http:' && loopback)) || url.username || url.password) {
    throw new Error('Use an HTTPS URL or a local HTTP demo URL, without login details.')
  }
  if (!url.search) url.search = ''
  if (!url.hash) url.hash = ''
  return url
}

export function hostPermission(url: string) {
  const target = websiteUrl(url)
  return { origins: [`${target.protocol}//${target.hostname}/*`] }
}

export function errorMessage(error: unknown) {
  return error instanceof Error ? error.message : String(error)
}

export const storageResetEpoch = '2026-12-16-seq-photos'

export async function clearAllExtensionStorage() {
  await Promise.allSettled([
    chrome.storage?.local?.clear(),
    chrome.storage?.session?.clear(),
    chrome.alarms?.clearAll(),
    clearMediaDatabase(),
  ])
}

