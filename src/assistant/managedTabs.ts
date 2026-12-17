export type ManagedTabOptions = {
  origin?: string
  preserveIfActive?: boolean
}

type ManagedTabRecord = {
  tabId: number
  origin?: string
  preserveIfActive?: boolean
}

export type CloseTabResult = {
  closed: number[]
  skipped: { tabId: number; reason: 'already-closed' | 'in-use' | 'active' | 'origin-mismatch' | 'remove-failed' }[]
}

const operationTabs = new Map<string, Map<number, ManagedTabRecord>>()
const tabOwners = new Map<number, Set<string>>()
let registeredOnRemoved: typeof chrome.tabs.onRemoved | undefined

function ensureTabRemovedListener() {
  const onRemoved = globalThis.chrome?.tabs?.onRemoved
  if (typeof onRemoved?.addListener !== 'function' || registeredOnRemoved === onRemoved) return
  registeredOnRemoved = onRemoved
  onRemoved.addListener(tabId => {
    const owners = tabOwners.get(tabId)
    if (!owners) return
    for (const operationId of owners) {
      operationTabs.get(operationId)?.delete(tabId)
      if (operationTabs.get(operationId)?.size === 0) {
        operationTabs.delete(operationId)
      }
    }
    tabOwners.delete(tabId)
  })
}

export function registerManagedTab(operationId: string, tabId: number, options: ManagedTabOptions = {}): void {
  ensureTabRemovedListener()
  let tabs = operationTabs.get(operationId)
  if (!tabs) {
    tabs = new Map()
    operationTabs.set(operationId, tabs)
  }
  tabs.set(tabId, { tabId, origin: options.origin, preserveIfActive: options.preserveIfActive })
  let owners = tabOwners.get(tabId)
  if (!owners) {
    owners = new Set()
    tabOwners.set(tabId, owners)
  }
  owners.add(operationId)
}

export function unregisterManagedTab(operationId: string, tabId: number): void {
  const tabs = operationTabs.get(operationId)
  if (tabs) {
    tabs.delete(tabId)
    if (tabs.size === 0) operationTabs.delete(operationId)
  }
  const owners = tabOwners.get(tabId)
  if (owners) {
    owners.delete(operationId)
    if (owners.size === 0) tabOwners.delete(tabId)
  }
}

export function isTabManaged(tabId: number, operationId?: string): boolean {
  if (operationId !== undefined) {
    return Boolean(operationTabs.get(operationId)?.has(tabId))
  }
  return Boolean(tabOwners.get(tabId)?.size)
}

export function getManagedTabIds(operationId: string): number[] {
  return [...(operationTabs.get(operationId)?.keys() ?? [])]
}

async function safeCloseOwnedTab(
  record: ManagedTabRecord,
  options: { preserveIfActive?: boolean } = {},
): Promise<{ closed: boolean; reason?: CloseTabResult['skipped'][number]['reason'] }> {
  const { tabId, origin } = record
  const preserveIfActive = options.preserveIfActive ?? record.preserveIfActive ?? false

  const activeOwners = tabOwners.get(tabId)
  if (activeOwners && activeOwners.size > 0) {
    return { closed: false, reason: 'in-use' }
  }

  if (typeof globalThis.chrome?.tabs?.get !== 'function' || typeof globalThis.chrome?.tabs?.remove !== 'function') {
    return { closed: false, reason: 'remove-failed' }
  }

  const tab = await chrome.tabs.get(tabId).catch(() => undefined)
  if (!tab) {
    return { closed: false, reason: 'already-closed' }
  }
  if (preserveIfActive && tab.active) {
    return { closed: false, reason: 'active' }
  }
  if (origin && tab.url && tab.url !== 'about:blank') {
    try {
      if (new URL(tab.url).origin !== origin) {
        return { closed: false, reason: 'origin-mismatch' }
      }
    } catch {
      return { closed: false, reason: 'origin-mismatch' }
    }
  }

  try {
    await chrome.tabs.remove(tabId)
    return { closed: true }
  } catch {
    return { closed: false, reason: 'remove-failed' }
  }
}

export async function closeManagedTabs(
  operationId: string,
  options: { preserveIfActive?: boolean } = {},
): Promise<CloseTabResult> {
  const tabs = operationTabs.get(operationId)
  if (!tabs || tabs.size === 0) {
    return { closed: [], skipped: [] }
  }

  const records = [...tabs.values()]
  operationTabs.delete(operationId)
  for (const record of records) {
    const owners = tabOwners.get(record.tabId)
    if (owners) {
      owners.delete(operationId)
      if (owners.size === 0) tabOwners.delete(record.tabId)
    }
  }

  const result: CloseTabResult = { closed: [], skipped: [] }
  for (const record of records) {
    const outcome = await safeCloseOwnedTab(record, options)
    if (outcome.closed) result.closed.push(record.tabId)
    else if (outcome.reason) result.skipped.push({ tabId: record.tabId, reason: outcome.reason })
  }
  return result
}

export async function closeManagedTab(
  operationId: string,
  tabId: number,
  options: ManagedTabOptions = {},
): Promise<boolean> {
  const existingRecord = operationTabs.get(operationId)?.get(tabId)
  unregisterManagedTab(operationId, tabId)
  const record: ManagedTabRecord = existingRecord ?? {
    tabId,
    origin: options.origin,
    preserveIfActive: options.preserveIfActive,
  }
  const outcome = await safeCloseOwnedTab(record, { preserveIfActive: options.preserveIfActive })
  return outcome.closed
}
