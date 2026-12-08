import { hostPermission } from '../data'
import { inspectForm } from '../form'
import { pageAccessError, waitForApprovedPage } from '../navigation'
import type { SiteContent } from './router'

function visibleText(expectedUrl: string) {
  if (location.href !== expectedUrl) return undefined
  return { title: document.title, text: (document.body?.innerText ?? '').trim().slice(0, 14000) }
}

export async function readWebsite(url: string, signal: AbortSignal): Promise<SiteContent> {
  if (!await chrome.permissions.contains(hostPermission(url))) throw new Error('Chrome needs access to read this website.')
  signal.throwIfAborted()
  const existing = (await chrome.tabs.query({})).find(tab => tab.id !== undefined && tab.url === url && !tab.pendingUrl)
  const tab = existing ?? await chrome.tabs.create({ url, active: false })
  if (tab.id === undefined) throw new Error('Chrome could not open the website.')
  try {
    const loadedUrl = await waitForApprovedPage(tab.id, url)
    signal.throwIfAborted()
    const [page] = await chrome.scripting.executeScript({ target: { tabId: tab.id }, func: visibleText, args: [loadedUrl] })
    if (!page?.documentId || !page.result) throw new Error('The website changed before it could be read.')
    const [form] = await chrome.scripting.executeScript({ target: { tabId: tab.id, documentIds: [page.documentId] },
      func: inspectForm, args: [{ url: loadedUrl }] })
    if (!form?.result || 'error' in form.result) throw new Error('The website changed before its fields could be read.')
    return { ...page.result, fields: form.result.fields.map(({ label, kind, required, options }) => ({ label, kind, required,
      choices: options.map(option => option.label) })) }
  } catch (error) {
    throw pageAccessError(error, url)
  } finally {
    if (!existing) await chrome.tabs.remove(tab.id).catch(() => undefined)
  }
}
