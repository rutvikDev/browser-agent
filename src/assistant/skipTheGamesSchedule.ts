import { SignInRequired, waitForApprovedPage } from '../navigation'
import {
  ALL_TEMPLATES_URL,
  DEFAULT_SCHEDULE_TABS,
  MAX_SCHEDULE_SLOTS,
  POST_SCHEDULE_STORAGE_KEY,
  SKIPTHEGAMES_ORIGIN,
  buildPostingTimeBatches,
  filterTemplateEntries,
  findScheduleEntryForSavedTemplate,
  isAllTemplatesUrl,
  isNeverPostedText,
  isPublishPostLabel,
  isTemplateFullyScheduled,
  localDateYmd,
  scheduleRecordMatchesDate,
  templateRunKey,
  type PostScheduleState,
  type ScheduledRecord,
  type TemplateScheduleEntry,
} from './postScheduleModel'

export {
  ALL_TEMPLATES_URL,
  DEFAULT_SCHEDULE_TABS,
  MAX_SCHEDULE_SLOTS,
  POST_SCHEDULE_STORAGE_KEY,
  SKIPTHEGAMES_ORIGIN,
  buildPostingTimeBatches,
  filterTemplateEntries,
  findScheduleEntryForSavedTemplate,
  isAllTemplatesUrl,
  isNeverPostedText,
  isPublishPostLabel,
  isTemplateFullyScheduled,
  localDateYmd,
  templateRunKey,
  type PostScheduleState,
  type ScheduledRecord,
  type TemplateScheduleEntry,
}

const SKIPTHEGAMES_ORIGINS = ['https://skipthegames.com/*', 'https://*.skipthegames.com/*']
const POST_SCHEDULE_LOCK = 'post-scheduling-state-lock'

export type ScanTemplatesResult = {
  tabId: number
  entries: TemplateScheduleEntry[]
  scannedAt: string
}

function emptyPostScheduleState(): PostScheduleState {
  return { entries: [], scheduledRecords: {} }
}

export async function readPostScheduleState(): Promise<PostScheduleState> {
  if (!globalThis.chrome?.storage?.local) return emptyPostScheduleState()
  const result = await chrome.storage.local.get(POST_SCHEDULE_STORAGE_KEY)
  const saved = result[POST_SCHEDULE_STORAGE_KEY] as PostScheduleState | undefined
  if (!saved || typeof saved !== 'object') return emptyPostScheduleState()
  return {
    entries: Array.isArray(saved.entries) ? saved.entries : [],
    scannedAt: typeof saved.scannedAt === 'string' ? saved.scannedAt : undefined,
    scanTabId: typeof saved.scanTabId === 'number' ? saved.scanTabId : undefined,
    scheduleTabId: typeof saved.scheduleTabId === 'number' ? saved.scheduleTabId : undefined,
    scheduledRecords: saved.scheduledRecords && typeof saved.scheduledRecords === 'object' ? saved.scheduledRecords : {},
  }
}

export async function updatePostScheduleState(
  updater: (current: PostScheduleState) => PostScheduleState,
): Promise<PostScheduleState> {
  const apply = async () => {
    const current = await readPostScheduleState()
    const next = updater(current)
    if (globalThis.chrome?.storage?.local) {
      await chrome.storage.local.set({ [POST_SCHEDULE_STORAGE_KEY]: next })
    }
    return next
  }
  if (globalThis.navigator?.locks) {
    return navigator.locks.request(POST_SCHEDULE_LOCK, apply)
  }
  return apply()
}

export async function ensureSkipthegamesPermission(): Promise<void> {
  if (await chrome.permissions.contains({ origins: SKIPTHEGAMES_ORIGINS })) return
  try {
    const granted = await chrome.permissions.request({ origins: SKIPTHEGAMES_ORIGINS })
    if (granted) return
  } catch (error) {
    if (await chrome.permissions.contains({ origins: SKIPTHEGAMES_ORIGINS })) return
    throw error
  }
  throw new Error('Chrome needs site access for skipthegames.com to scan templates and open schedule pages.')
}

async function openTemplatesTab(preferredTabId?: number, active = false): Promise<number> {
  let tabId = preferredTabId
  if (tabId !== undefined) {
    const existing = await chrome.tabs.get(tabId).catch(() => undefined)
    if (!existing) tabId = undefined
  }
  if (tabId !== undefined) {
    const updated = await chrome.tabs.update(tabId, { url: ALL_TEMPLATES_URL, active }).catch(() => undefined)
    if (!updated) tabId = undefined
  }
  if (tabId === undefined) {
    const created = await chrome.tabs.create({ url: ALL_TEMPLATES_URL, active })
    if (created.id === undefined) throw new Error('Could not open a Chrome tab for Skipthegames.')
    tabId = created.id
  }
  try {
    await waitForApprovedPage(tabId, ALL_TEMPLATES_URL, (expected, actual) => isAllTemplatesUrl(actual, expected))
  } catch (error) {
    if (error instanceof SignInRequired) {
      await chrome.tabs.update(tabId, { active: true }).catch(() => undefined)
    }
    throw error
  }
  return tabId
}

function extractAllTemplatesInTab(): { error?: string; entries?: TemplateScheduleEntry[] } {
  const clean = (text: string | null | undefined) => (text ?? '').replace(/\s+/g, ' ').trim()
  const bodyText = clean(document.body?.innerText)
  if (/not reachable right now/i.test(document.title) || /distributed denial of service/i.test(bodyText)) {
    return { error: 'Skipthegames returned a network/VPN block page ("not reachable right now"). Check your VPN or connection and try again.' }
  }
  if (!/^\/account\/all_templates\/?$/.test(location.pathname)) {
    return { error: `Expected /account/all_templates, but the tab is on ${location.pathname}.` }
  }

  const tables = [...document.querySelectorAll('table')]
  const targetTable = tables.find(table => {
    const headerText = clean(table.rows[0]?.innerText).toLowerCase()
    return headerText.includes('template name') || headerText.includes('last posted')
  }) ?? tables[0]

  if (!targetTable) {
    return { error: 'Could not find the templates table on this page.' }
  }

  const rows = [...targetTable.querySelectorAll('tr')]
  if (!rows.length) return { entries: [] }

  const headerCells = [...rows[0].querySelectorAll('th, td')]
  const headerNames = headerCells.map(cell => clean(cell.textContent).toLowerCase())
  const columnIndex = (pattern: RegExp, fallback: number) => {
    const idx = headerNames.findIndex(name => pattern.test(name))
    return idx >= 0 ? idx : fallback
  }

  const titleIdx = columnIndex(/template\s*name/i, 0)
  const categoryIdx = columnIndex(/category/i, 1)
  const lastPostedIdx = columnIndex(/last\s*posted/i, 2)
  const createdIdx = columnIndex(/date\s*created/i, 3)

  const entries: TemplateScheduleEntry[] = []
  rows.forEach((row, rowIndex) => {
    const cells = [...row.querySelectorAll('td')]
    if (!cells.length) return

    const anchors = [...row.querySelectorAll<HTMLAnchorElement>('a[href]')]
    const ownLinks = anchors.map(link => {
      try {
        return { link, url: new URL(link.getAttribute('href')!, location.href) }
      } catch {
        return undefined
      }
    }).filter((item): item is { link: HTMLAnchorElement; url: URL } =>
      Boolean(item && item.url.origin === location.origin))

    const titleCell = cells[titleIdx] ?? cells[0]
    const titleAnchor = titleCell?.querySelector<HTMLAnchorElement>('a[href]')
    const previewLink = ownLinks.find(({ url }) => /template_id=\d+/i.test(url.search))

    const rawLabel = clean(titleAnchor?.textContent) || clean(previewLink?.link.textContent) || clean(titleCell?.textContent)
    const fallbackTitle = clean(titleAnchor?.title) || clean(previewLink?.link.title)
    const title = !rawLabel || /(?:…|\.\.\.)$/.test(rawLabel) ? (fallbackTitle || rawLabel) : rawLabel
    if (!title) return

    const idMatch = ownLinks
      .map(({ url }) => url.searchParams.get('template_id'))
      .find(value => value && /^\d+$/.test(value))
    const id = idMatch ? Number(idMatch) : undefined

    const controls = [...row.querySelectorAll<HTMLElement>('a, button, input[type=button], input[type=submit]')]
      .filter(el => !titleCell || !titleCell.contains(el))
    const labelOf = (el: HTMLElement) => clean(el instanceof HTMLInputElement ? el.value : el.textContent).toLowerCase()
    const scheduleControl = controls.find(el => labelOf(el) === 'schedule') ??
      controls.find(el => /\bschedule\b/i.test(labelOf(el)))
    const scheduleHref = scheduleControl instanceof HTMLAnchorElement
      ? new URL(scheduleControl.getAttribute('href') || scheduleControl.href, location.href).href
      : scheduleControl instanceof HTMLButtonElement || scheduleControl instanceof HTMLInputElement
        ? (scheduleControl.getAttribute('formaction') ? new URL(scheduleControl.getAttribute('formaction')!, location.href).href : undefined)
        : undefined

    const editLink = ownLinks.find(({ link }) => clean(link.textContent).toLowerCase() === 'edit')
    const category = clean(cells[categoryIdx]?.textContent)
    const lastPosted = clean(cells[lastPostedIdx]?.textContent)
    const createdOn = /\b\d{4}-\d{2}-\d{2}\b/.exec(clean(cells[createdIdx]?.textContent))?.[0] ?? clean(cells[createdIdx]?.textContent)

    entries.push({
      id,
      rowIndex,
      title,
      category,
      lastPosted,
      neverPosted: /\bnever\s+posted\b/i.test(lastPosted),
      createdOn,
      scheduleUrl: scheduleHref,
      hasScheduleControl: Boolean(scheduleControl),
      editUrl: editLink?.url.href,
    })
  })

  return { entries }
}

function clickScheduleControlInTab(target: { id?: number; rowIndex: number; title: string; scheduleUrl?: string }): { clicked: boolean; href?: string; error?: string } {
  const clean = (text: string | null | undefined) => (text ?? '').replace(/\s+/g, ' ').trim()
  const tables = [...document.querySelectorAll('table')]
  const targetTable = tables.find(table => {
    const headerText = clean(table.rows[0]?.innerText).toLowerCase()
    return headerText.includes('template name') || headerText.includes('last posted')
  }) ?? tables[0]
  if (!targetTable) return { clicked: false, error: 'Could not find the templates table on this page.' }

  const rows = [...targetTable.querySelectorAll('tr')]
  const findScheduleControl = (row: HTMLTableRowElement) => {
    const controls = [...row.querySelectorAll<HTMLElement>('a, button, input[type=button], input[type=submit]')]
    const labelOf = (el: HTMLElement) => clean(el instanceof HTMLInputElement ? el.value : el.textContent).toLowerCase()
    return controls.find(el => labelOf(el) === 'schedule') ??
      controls.find(el => /\bschedule\b/i.test(labelOf(el)))
  }

  const matchedRow = rows.find((row, index) => {
    if (!row.querySelector('td')) return false
    const anchors = [...row.querySelectorAll<HTMLAnchorElement>('a[href]')]
    if (target.scheduleUrl) {
      const hasExactSchedule = anchors.some(anchor => {
        try {
          return new URL(anchor.getAttribute('href') || anchor.href, location.href).href === target.scheduleUrl
        } catch {
          return false
        }
      })
      if (hasExactSchedule) return true
    }
    if (target.id !== undefined) {
      const hasId = anchors.some(anchor => {
        try {
          return new URL(anchor.getAttribute('href') || anchor.href, location.href).searchParams.get('template_id') === String(target.id)
        } catch {
          return false
        }
      })
      if (hasId) return true
    }
    return index === target.rowIndex && clean(row.innerText).includes(target.title)
  })

  if (!matchedRow) {
    return { clicked: false, error: `Could not locate the row for "${target.title}" on all_templates.` }
  }

  const control = findScheduleControl(matchedRow)
  if (!control) {
    return { clicked: false, error: `Could not find the schedule button for "${target.title}".` }
  }

  const href = control instanceof HTMLAnchorElement
    ? new URL(control.getAttribute('href') || control.href, location.href).href
    : undefined

  if (control instanceof HTMLAnchorElement && control.target && control.target !== '_self') {
    control.removeAttribute('target')
  }
  control.scrollIntoView({ block: 'center' })
  control.click()
  return { clicked: true, href }
}

async function waitForRedirectedSchedulePage(tabId: number, previousUrl: string): Promise<void> {
  const deadline = Date.now() + 15000
  let sawNavigation = false
  while (Date.now() < deadline) {
    const tab = await chrome.tabs.get(tabId).catch(() => undefined)
    if (!tab) throw new Error('The Skipthegames tab was closed before the schedule page finished loading.')
    if (tab.url && tab.url !== previousUrl && !isAllTemplatesUrl(tab.url)) {
      sawNavigation = true
    }
    if (tab.status === 'complete' && !tab.pendingUrl && tab.url && tab.url !== 'about:blank') {
      if (sawNavigation || !isAllTemplatesUrl(tab.url)) {
        // Give client scripts a brief moment after document load.
        await new Promise(resolve => setTimeout(resolve, 350))
        return
      }
    }
    await new Promise(resolve => setTimeout(resolve, 250))
  }
}

async function closeTemplatesScanTab(tabId?: number) {
  if (!tabId) return
  const tab = await chrome.tabs.get(tabId).catch(() => undefined)
  const url = tab?.pendingUrl || tab?.url
  if (url && isAllTemplatesUrl(url)) await chrome.tabs.remove(tabId).catch(() => undefined)
}

export async function scanAllTemplates(options: { tabId?: number; focusTab?: boolean; closeTab?: boolean } = {}): Promise<ScanTemplatesResult> {
  await ensureSkipthegamesPermission()
  const tabId = await openTemplatesTab(options.tabId, options.focusTab ?? false)
  try {
    const [result] = await chrome.scripting.executeScript({
      target: { tabId },
      func: extractAllTemplatesInTab,
    })
    const payload = result?.result
    if (!payload) throw new Error('Could not read the templates list from Skipthegames.')
    if (payload.error) throw new Error(payload.error)
    return { tabId, entries: payload.entries ?? [], scannedAt: new Date().toISOString() }
  } finally {
    if (options.closeTab) await closeTemplatesScanTab(tabId)
  }
}

async function runScheduleSlotPipelineInTab(
  times24h: string[],
  autoPublish: boolean,
  targetSlots: number,
): Promise<{
  error?: string
  initialSlots: number
  finalSlots: number
  clicksPerformed: number
  totalSelects: number
  filled: number
  unmatched: string[]
  published: boolean
}> {
  const clean = (text: string | null | undefined) => (text ?? '').replace(/\s+/g, ' ').trim()
  const visible = (el: HTMLElement) => el.getClientRects().length > 0 &&
    getComputedStyle(el).visibility !== 'hidden' &&
    !el.closest('[hidden], [aria-hidden=true], [inert]')

  const bodyText = clean(document.body?.innerText)
  if (/not reachable right now/i.test(document.title) || /distributed denial of service/i.test(bodyText)) {
    return {
      error: 'Skipthegames returned a network/VPN block page.',
      initialSlots: 0,
      finalSlots: 0,
      clicksPerformed: 0,
      totalSelects: 0,
      filled: 0,
      unmatched: times24h,
      published: false,
    }
  }

  let pendingRequests = 0
  let lastNetworkActivity = Date.now()
  const originalFetch = window.fetch.bind(window)
  const originalXhrSend = XMLHttpRequest.prototype.send

  window.fetch = function (...args) {
    pendingRequests++
    lastNetworkActivity = Date.now()
    return originalFetch(...args).finally(() => {
      pendingRequests = Math.max(0, pendingRequests - 1)
      lastNetworkActivity = Date.now()
    })
  }

  XMLHttpRequest.prototype.send = function (...args) {
    pendingRequests++
    lastNetworkActivity = Date.now()
    this.addEventListener('loadend', () => {
      pendingRequests = Math.max(0, pendingRequests - 1)
      lastNetworkActivity = Date.now()
    }, { once: true })
    return originalXhrSend.apply(this, args as [Document | XMLHttpRequestBodyInit | null | undefined])
  }

  try {
    const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms))

    const waitUntil = async (predicate: () => boolean, timeoutMs: number) => {
      const deadline = Date.now() + timeoutMs
      while (Date.now() < deadline) {
        if (predicate()) return true
        await sleep(45)
      }
      return predicate()
    }

    const waitForNetworkIdle = async (quietMs = 90, timeoutMs = 4000) => {
      const deadline = Date.now() + timeoutMs
      while (Date.now() < deadline) {
        if (pendingRequests === 0 && Date.now() - lastNetworkActivity >= quietMs) return true
        await sleep(40)
      }
      return pendingRequests === 0
    }

    const findControls = (exactLabel: string) =>
      [...document.querySelectorAll<HTMLElement>('a, button, input[type=button], input[type=submit], [role=button]')]
        .filter(el => {
          if (!visible(el)) return false
          if ((el instanceof HTMLButtonElement || el instanceof HTMLInputElement) && el.disabled) return false
          const label = clean(el instanceof HTMLInputElement ? el.value : el.textContent).toLowerCase()
          return label === exactLabel
        })

    const findAddButton = () => {
      const matches = findControls('add')
      return matches[matches.length - 1]
    }

    const getTimeSelects = () =>
      [...document.querySelectorAll<HTMLSelectElement>('select')]
        .filter(select => visible(select) && [...select.options].some(opt => /choose\s+time/i.test(clean(opt.textContent))))

    const countSlots = () => {
      const dateInputs = [...document.querySelectorAll<HTMLInputElement>('input')]
        .filter(input => visible(input) && (
          /^yyyy-mm-dd$/i.test(clean(input.placeholder)) ||
          input.type === 'date' ||
          /date/i.test(`${input.name} ${input.id}`)
        ))
      return Math.max(dateInputs.length, getTimeSelects().length)
    }

    const parseMinutes = (raw: string): number | undefined => {
      const normalized = clean(raw).toLowerCase()
      const match = /^(\d{1,2})\s*:\s*(\d{2})(?::\d{2})?\s*(a\.?m\.?|p\.?m\.?)?$/.exec(normalized)
      if (!match) return undefined
      let hour = Number(match[1])
      const minute = Number(match[2])
      const meridiem = match[3]?.replace(/\./g, '')
      if (minute < 0 || minute > 59) return undefined
      if (meridiem === 'am') {
        if (hour === 12) hour = 0
        else if (hour < 1 || hour > 12) return undefined
      } else if (meridiem === 'pm') {
        if (hour === 12) hour = 12
        else if (hour >= 1 && hour <= 11) hour += 12
        else return undefined
      } else if (hour < 0 || hour > 23) {
        return undefined
      }
      return hour * 60 + minute
    }

    const slotTarget = targetSlots > 0 ? targetSlots : (times24h.length || 15)
    await waitUntil(() => Boolean(findAddButton()) || countSlots() > 0, 5000)

    const initialSlots = countSlots()
    let clicksPerformed = 0

    for (let i = 0; i < 15; i++) {
      if (countSlots() >= slotTarget && getTimeSelects().length >= slotTarget) break
      const addButton = findAddButton()
      if (!addButton) break

      const prevSlots = countSlots()
      const prevSelects = getTimeSelects().length
      addButton.scrollIntoView({ block: 'center' })
      addButton.click()
      clicksPerformed++

      await waitUntil(
        () => (countSlots() > prevSlots || getTimeSelects().length > prevSelects) && pendingRequests === 0,
        4000,
      )
      await waitForNetworkIdle(90, 4000)
    }

    await waitForNetworkIdle(120, 4000)
    const finalSlots = countSlots()

    if (!times24h.length) {
      return {
        initialSlots,
        finalSlots,
        clicksPerformed,
        totalSelects: getTimeSelects().length,
        filled: 0,
        unmatched: [],
        published: false,
      }
    }

    const selectOptionForSlot = async (index: number, time24: string) => {
      const selects = getTimeSelects()
      const select = selects[index]
      if (!select) return false
      const targetMinutes = parseMinutes(time24)
      if (targetMinutes === undefined) return false
      const optionIndex = [...select.options].findIndex(opt => {
        if (opt.disabled) return false
        const label = clean(opt.textContent)
        if (/choose\s+time/i.test(label)) return false
        return parseMinutes(label) === targetMinutes || parseMinutes(opt.value) === targetMinutes
      })
      if (optionIndex < 0) return false
      const option = select.options[optionIndex]
      select.selectedIndex = optionIndex
      select.value = option.value
      select.dispatchEvent(new Event('input', { bubbles: true }))
      select.dispatchEvent(new Event('change', { bubbles: true }))
      await waitForNetworkIdle(75, 3000)
      return true
    }

    for (let index = 0; index < times24h.length; index++) {
      await selectOptionForSlot(index, times24h[index])
    }

    await waitForNetworkIdle(200, 4000)

    const verifySlots = () => {
      const selects = getTimeSelects()
      const badIndices: number[] = []
      times24h.forEach((time24, index) => {
        const select = selects[index]
        const expected = parseMinutes(time24)
        const selectedOption = select?.options[select.selectedIndex]
        const selectedMinutes = selectedOption && !/choose\s+time/i.test(clean(selectedOption.textContent))
          ? (parseMinutes(clean(selectedOption.textContent)) ?? parseMinutes(selectedOption.value))
          : undefined
        if (expected === undefined || selectedMinutes !== expected) {
          badIndices.push(index)
        }
      })
      return { totalSelects: selects.length, badIndices }
    }

    let check = verifySlots()
    if (check.badIndices.length) {
      for (const index of check.badIndices) {
        await selectOptionForSlot(index, times24h[index])
      }
      await waitForNetworkIdle(200, 4000)
      check = verifySlots()
    }

    const unmatched = check.badIndices.map(index => times24h[index])
    const filled = times24h.length - unmatched.length

    if (check.totalSelects < times24h.length || unmatched.length > 0) {
      return {
        error: `Only ${filled} of ${times24h.length} time slots verified (${check.totalSelects} dropdowns present). Publish skipped so no blank slots are submitted.`,
        initialSlots,
        finalSlots,
        clicksPerformed,
        totalSelects: check.totalSelects,
        filled,
        unmatched,
        published: false,
      }
    }

    if (!autoPublish) {
      return {
        initialSlots,
        finalSlots,
        clicksPerformed,
        totalSelects: check.totalSelects,
        filled,
        unmatched,
        published: false,
      }
    }

    const actionText = (text: string) => clean(
      text.normalize('NFKC').replace(/\p{Cf}/gu, '').replace(/\p{Pd}/gu, ' ').replace(/['‘’ʼ]/g, ''),
    ).toLowerCase()
    const labels = ['the post is good lets publish it', 'this post is good lets publish it']
    const matchesAction = (element: HTMLElement) => {
      if (element.matches(':disabled') || element.closest('[aria-disabled=true]') || !visible(element)) return false
      const labelledBy = (element.getAttribute('aria-labelledby') ?? '').split(/\s+/)
        .map(id => document.getElementById(id)?.textContent ?? '').join(' ')
      const names = element instanceof HTMLInputElement
        ? [element.value, element.alt, ...[...(element.labels ?? [])].map(label => label.innerText)]
        : [element.innerText, element.textContent]
      return [labelledBy, element.getAttribute('aria-label'), ...names, element.title]
        .some(name => name && labels.includes(actionText(name)))
    }
    const controls = [...document.querySelectorAll<HTMLElement>(
      'button, input[type=submit], input[type=button], input[type=image], a[href], [role=button]',
    )].filter(matchesAction)
    const actions = controls.length
      ? controls
      : [...document.querySelectorAll<HTMLElement>('a, [onclick], label[for]')].filter(matchesAction)

    const action = actions[0]
    if (!action) {
      return {
        error: 'Could not find “The post is good—let’s publish it” button.',
        initialSlots,
        finalSlots,
        clicksPerformed,
        totalSelects: check.totalSelects,
        filled,
        unmatched,
        published: false,
      }
    }

    const formControl = action instanceof HTMLButtonElement || action instanceof HTMLInputElement ? action : undefined
    const target = action instanceof HTMLAnchorElement
      ? action.href
      : formControl?.getAttribute('formaction') || formControl?.form?.getAttribute('action')
    if (target && new URL(target, document.baseURI).origin !== location.origin) {
      return {
        error: 'The publish action points outside Skipthegames.',
        initialSlots,
        finalSlots,
        clicksPerformed,
        totalSelects: check.totalSelects,
        filled,
        unmatched,
        published: false,
      }
    }

    action.scrollIntoView({ block: 'center' })
    action.click()
    return {
      initialSlots,
      finalSlots,
      clicksPerformed,
      totalSelects: check.totalSelects,
      filled,
      unmatched,
      published: true,
    }
  } finally {
    window.fetch = originalFetch
    XMLHttpRequest.prototype.send = originalXhrSend
  }
}

async function openSchedulePageInNewTab(
  entry: TemplateScheduleEntry,
  active: boolean,
): Promise<{ tabId: number; url: string }> {
  if (entry.scheduleUrl && !isAllTemplatesUrl(entry.scheduleUrl)) {
    const tab = await chrome.tabs.create({ url: entry.scheduleUrl, active })
    if (tab.id === undefined) throw new Error('Could not open a Chrome tab for Skipthegames.')
    const loadedUrl = await waitForApprovedPage(tab.id, entry.scheduleUrl, (_expected, actual) => {
      try {
        const url = new URL(actual)
        return url.origin === SKIPTHEGAMES_ORIGIN && !isAllTemplatesUrl(actual)
      } catch {
        return false
      }
    }).catch(async error => {
      if (error instanceof SignInRequired) {
        await chrome.tabs.update(tab.id!, { active: true }).catch(() => undefined)
      }
      throw error
    })
    return { tabId: tab.id, url: loadedUrl }
  }

  const tabId = await openTemplatesTab(undefined, active)
  const beforeTab = await chrome.tabs.get(tabId)
  const previousUrl = beforeTab.url ?? ALL_TEMPLATES_URL
  const [clickRes] = await chrome.scripting.executeScript({
    target: { tabId },
    func: clickScheduleControlInTab,
    args: [{
      id: entry.id,
      rowIndex: entry.rowIndex,
      title: entry.title,
      scheduleUrl: entry.scheduleUrl,
    }],
  })
  const clickPayload = clickRes?.result
  if (!clickPayload?.clicked) {
    throw new Error(clickPayload?.error || `Could not click the schedule button for "${entry.title}".`)
  }
  await waitForRedirectedSchedulePage(tabId, previousUrl)
  const afterTab = await chrome.tabs.get(tabId)
  return { tabId, url: afterTab.url ?? previousUrl }
}

export type ScheduleTabOutcome = {
  tabId: number
  url: string
  slotsCount: number
  clicksPerformed: number
  timesFilled: number
  unmatchedTimes: string[]
  timeRange: string
  published: boolean
  publishError?: string
}

async function runPipelineInTab(
  tabId: number,
  times24h: string[],
  autoPublish: boolean,
  targetSlots = times24h.length || MAX_SCHEDULE_SLOTS,
) {
  const tab = await chrome.tabs.get(tabId).catch(() => undefined)
  if (!tab?.id) throw new Error('The Skipthegames tab is no longer open.')
  const [res] = await chrome.scripting.executeScript({
    target: { tabId },
    world: 'MAIN',
    func: runScheduleSlotPipelineInTab,
    args: [times24h, autoPublish, targetSlots],
  })
  const payload = res?.result
  if (!payload) throw new Error('Could not run the schedule slot pipeline on the Skipthegames tab.')
  return payload
}

async function waitForPublishSubmit(tabId: number, previousUrl: string): Promise<void> {
  const deadline = Date.now() + 12000
  let sawLoading = false
  while (Date.now() < deadline) {
    const tab = await chrome.tabs.get(tabId).catch(() => undefined)
    if (!tab) return
    if (tab.status === 'loading' || tab.pendingUrl || (tab.url && tab.url !== previousUrl)) {
      sawLoading = true
    }
    if (sawLoading && tab.status === 'complete' && !tab.pendingUrl) {
      await new Promise(resolve => setTimeout(resolve, 250))
      return
    }
    await new Promise(resolve => setTimeout(resolve, 200))
  }
}

export async function openScheduleBatchForTemplate(
  entry: TemplateScheduleEntry,
  options: { tabCount?: number; slotsPerTab?: number; focusFirstTab?: boolean; autoPublish?: boolean; onProgress?: (message: string) => void } = {},
): Promise<{
  tabs: ScheduleTabOutcome[]
  totalSlots: number
  totalTimesFilled: number
  totalPublished: number
}> {
  await ensureSkipthegamesPermission()
  const tabCount = options.tabCount ?? DEFAULT_SCHEDULE_TABS
  const slotsPerTab = options.slotsPerTab ?? MAX_SCHEDULE_SLOTS
  const focusFirstTab = options.focusFirstTab ?? true
  const autoPublish = options.autoPublish ?? true
  const batches = buildPostingTimeBatches(tabCount, slotsPerTab)
  let finishedBatches = 0

  const runBatch = async (times: string[], index: number): Promise<ScheduleTabOutcome> => {
    const opened = await openSchedulePageInNewTab(entry, focusFirstTab && index === 0)
    const pipeline = await runPipelineInTab(opened.tabId, times, autoPublish)
    if (pipeline.published) {
      await waitForPublishSubmit(opened.tabId, opened.url)
    }
    finishedBatches++
    options.onProgress?.(`Reviewed scheduling batch ${finishedBatches} of ${batches.length}.`)
    return {
      tabId: opened.tabId,
      url: opened.url,
      slotsCount: pipeline.finalSlots,
      clicksPerformed: pipeline.clicksPerformed,
      timesFilled: pipeline.filled,
      unmatchedTimes: pipeline.unmatched,
      timeRange: times.length ? `${times[0]}–${times[times.length - 1]}` : '',
      published: pipeline.published,
      publishError: pipeline.error,
    }
  }

  let tabs: ScheduleTabOutcome[]
  if (entry.scheduleUrl && !isAllTemplatesUrl(entry.scheduleUrl)) {
    tabs = await Promise.all(batches.map((times, index) => runBatch(times, index)))
  } else {
    tabs = []
    for (let index = 0; index < batches.length; index++) {
      tabs.push(await runBatch(batches[index], index))
    }
  }

  if (focusFirstTab && tabs[0]) {
    await chrome.tabs.update(tabs[0].tabId, { active: true }).catch(() => undefined)
  }

  return {
    tabs,
    totalSlots: tabs.reduce((sum, tab) => sum + tab.slotsCount, 0),
    totalTimesFilled: tabs.reduce((sum, tab) => sum + tab.timesFilled, 0),
    totalPublished: tabs.filter(tab => tab.published).length,
  }
}

export async function openScheduleForTemplate(
  entry: TemplateScheduleEntry,
  options: { tabId?: number; focusTab?: boolean; targetSlots?: number; times24h?: string[] } = {},
): Promise<{ tabId: number; url: string; slotsCount: number; clicksPerformed: number; timesFilled: number }> {
  await ensureSkipthegamesPermission()
  const focusTab = options.focusTab ?? true
  const targetSlots = options.targetSlots ?? MAX_SCHEDULE_SLOTS
  const tabId = await openTemplatesTab(options.tabId, focusTab)
  const beforeTab = await chrome.tabs.get(tabId)
  const previousUrl = beforeTab.url ?? ALL_TEMPLATES_URL

  const [clickRes] = await chrome.scripting.executeScript({
    target: { tabId },
    func: clickScheduleControlInTab,
    args: [{
      id: entry.id,
      rowIndex: entry.rowIndex,
      title: entry.title,
      scheduleUrl: entry.scheduleUrl,
    }],
  })

  const clickPayload = clickRes?.result
  if (!clickPayload?.clicked) {
    throw new Error(clickPayload?.error || `Could not click the schedule button for "${entry.title}".`)
  }

  await waitForRedirectedSchedulePage(tabId, previousUrl)
  let afterTab = await chrome.tabs.get(tabId)
  if (afterTab.url && isAllTemplatesUrl(afterTab.url) && clickPayload.href && !isAllTemplatesUrl(clickPayload.href)) {
    await chrome.tabs.update(tabId, { url: clickPayload.href, active: focusTab })
    await waitForRedirectedSchedulePage(tabId, previousUrl)
    afterTab = await chrome.tabs.get(tabId)
  } else if (focusTab) {
    await chrome.tabs.update(tabId, { active: true }).catch(() => undefined)
  }

  const times = options.times24h ?? buildPostingTimeBatches(1, targetSlots)[0]
  const pipeline = await runPipelineInTab(tabId, times, false)
  if (pipeline.error) throw new Error(pipeline.error)

  return {
    tabId,
    url: afterTab.url ?? clickPayload.href ?? previousUrl,
    slotsCount: pipeline.finalSlots,
    clicksPerformed: pipeline.clicksPerformed,
    timesFilled: pipeline.filled,
  }
}

export async function expandScheduleSlots(
  tabId: number,
  targetSlots = MAX_SCHEDULE_SLOTS,
): Promise<{ initialSlots: number; finalSlots: number; clicksPerformed: number }> {
  await ensureSkipthegamesPermission()
  const pipeline = await runPipelineInTab(tabId, [], false, targetSlots)
  if (pipeline.error) throw new Error(pipeline.error)
  return {
    initialSlots: pipeline.initialSlots,
    finalSlots: pipeline.finalSlots,
    clicksPerformed: pipeline.clicksPerformed,
  }
}

export async function focusTab(tabId: number): Promise<void> {
  await chrome.tabs.update(tabId, { active: true })
}

export type ScheduleSavedTemplateResult = {
  entry: TemplateScheduleEntry
  scan: ScanTemplatesResult
  state: PostScheduleState
  outcome?: Awaited<ReturnType<typeof openScheduleBatchForTemplate>>
  skippedAlreadyScheduled: boolean
}

const SCAN_TEMPLATES_LOCK = 'skipthegames-all-templates-scan'
const inFlightScheduleRuns = new Map<string, Promise<ScheduleSavedTemplateResult>>()

async function resolveScheduleEntry(
  target: { savedId?: number; title: string; date?: string; requireSavedId?: boolean },
  cachedScan?: ScanTemplatesResult,
  closeScanTab = false,
): Promise<{ entry: TemplateScheduleEntry; scan: ScanTemplatesResult; state: PostScheduleState }> {
  const findEntry = (entries: TemplateScheduleEntry[]) => target.requireSavedId && target.savedId !== undefined
    ? entries.find(entry => entry.id === target.savedId) : findScheduleEntryForSavedTemplate(entries, target)
  const fromCached = cachedScan ? findEntry(cachedScan.entries) : undefined
  if (fromCached) {
    return { entry: fromCached, scan: cachedScan!, state: await readPostScheduleState() }
  }
  const resolveLocked = async () => {
    let state = await readPostScheduleState()
    const fromState = findEntry(state.entries)
    if (fromState && state.scannedAt) {
      return {
        entry: fromState,
        scan: { tabId: state.scanTabId ?? 0, entries: state.entries, scannedAt: state.scannedAt },
        state,
      }
    }
    const scan = await scanAllTemplates({ tabId: cachedScan?.tabId ?? state.scanTabId, focusTab: false, closeTab: closeScanTab })
    state = await updatePostScheduleState(current => ({
      ...current,
      entries: scan.entries,
      scannedAt: scan.scannedAt,
      scanTabId: closeScanTab ? undefined : scan.tabId,
    }))
    const entry = findEntry(scan.entries)
    if (!entry) {
      throw new Error(`Could not find saved template "${target.title}" on Skipthegames all_templates to schedule.`)
    }
    return { entry, scan, state }
  }
  if (globalThis.navigator?.locks) {
    return navigator.locks.request(SCAN_TEMPLATES_LOCK, resolveLocked)
  }
  return resolveLocked()
}

export async function scheduleSavedTemplate(
  target: { savedId?: number; title: string; date?: string; timezone?: string; requireSavedId?: boolean },
  options: {
    cachedScan?: ScanTemplatesResult
    tabCount?: number
    slotsPerTab?: number
    focusFirstTab?: boolean
    autoPublish?: boolean
    onProgress?: (message: string) => void
    closePublishedTabs?: boolean
  } = {},
): Promise<ScheduleSavedTemplateResult> {
  options.onProgress?.('Finding the saved template in the account…')
  const { entry, scan, state } = await resolveScheduleEntry(target, options.cachedScan, options.closePublishedTabs)
  if (!entry.hasScheduleControl) {
    throw new Error(`No schedule control was found for "${entry.title}" on Skipthegames all_templates.`)
  }

  const runKey = templateRunKey(entry)
  const existingRecord = state.scheduledRecords?.[runKey]
  if (existingRecord && isTemplateFullyScheduled(existingRecord) &&
    (!target.date || scheduleRecordMatchesDate(existingRecord, target.date, target.timezone))) {
    if (!options.closePublishedTabs || !state.scanTabId) return { entry, scan, state, skippedAlreadyScheduled: true }
    await closeTemplatesScanTab(state.scanTabId)
    const nextState = await updatePostScheduleState(current => current.scanTabId === state.scanTabId
      ? { ...current, scanTabId: undefined } : current)
    return { entry, scan, state: nextState, skippedAlreadyScheduled: true }
  }

  const pending = inFlightScheduleRuns.get(runKey)
  if (pending) return pending

  const work = (async (): Promise<ScheduleSavedTemplateResult> => {
    options.onProgress?.('Opening schedule forms and filling posting times…')
    const outcome = await openScheduleBatchForTemplate(entry, {
      tabCount: options.tabCount ?? DEFAULT_SCHEDULE_TABS,
      slotsPerTab: options.slotsPerTab ?? MAX_SCHEDULE_SLOTS,
      focusFirstTab: options.focusFirstTab ?? false,
      autoPublish: options.autoPublish ?? true,
      onProgress: options.onProgress,
    })
    const primaryTabId = outcome.tabs.find(tab => !options.closePublishedTabs || !tab.published)?.tabId
    const nextRecord: ScheduledRecord = {
      scheduledAt: new Date().toISOString(),
      date: target.date,
      tabs: outcome.tabs.length,
      slots: outcome.totalSlots,
      published: outcome.totalPublished,
    }
    if (options.closePublishedTabs) await closeTemplatesScanTab(state.scanTabId)
    const nextState = await updatePostScheduleState(current => ({
      ...current,
      entries: current.entries.length ? current.entries : scan.entries,
      scannedAt: current.scannedAt ?? scan.scannedAt,
      scanTabId: options.closePublishedTabs
        ? (current.scanTabId === state.scanTabId ? undefined : current.scanTabId)
        : current.scanTabId ?? scan.tabId,
      scheduleTabId: primaryTabId ?? current.scheduleTabId,
      scheduledRecords: {
        ...(current.scheduledRecords ?? {}),
        [runKey]: nextRecord,
      },
    }))

    if (options.closePublishedTabs) {
      await Promise.all(outcome.tabs.filter(tab => tab.published).map(async ({ tabId }) => {
        const tab = await chrome.tabs.get(tabId).catch(() => undefined)
        if (tab?.url && new URL(tab.pendingUrl || tab.url).origin === SKIPTHEGAMES_ORIGIN) {
          await chrome.tabs.remove(tabId).catch(() => undefined)
        }
      }))
    }

    return { entry, scan, state: nextState, outcome, skippedAlreadyScheduled: false }
  })().finally(() => {
    inFlightScheduleRuns.delete(runKey)
  })

  inFlightScheduleRuns.set(runKey, work)
  return work
}
