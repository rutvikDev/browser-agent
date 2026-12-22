import { waitForApprovedPage } from '../navigation'
import { attachTemplatePhotos, type AttachPhotoResult, type ModelPhotos } from './templatePhotos'
import { mapTemplateFields, type SavedTemplateField, type TemplateControl, type TemplateWrite } from './templateFieldMapping'
import { maxCitiesPerTemplate, postingCityKey, scheduledPrimaryCity, tysonsCityNames, type PostingCity } from './postingCities'
import { modelScheduleDate } from './modelSchedule'
import { openingSimilarity, postingBodyHtml, postingOpeningPattern, readReferenceBody, writePostingCopy } from './postingCopy'
import { postingTitleName, withoutAgeRestrictionEmoji } from './postingTitle'

const origin = 'https://skipthegames.com'
const listUrl = origin + '/account/all_templates'
const createUrl = origin + '/account/create_your_post?new=true'
const proofreadPath = '/account/create_your_post/proofread'
const templateEditorLock = 'skipthegames-template-editor'

export function templatePageStage(value?: string) {
  if (!value) return
  const url = new URL(value)
  if (url.origin !== origin) return
  const path = url.pathname.replace(/\/$/, '')
  if (path === proofreadPath && /^\d+$/.test(url.searchParams.get('cache_id') ?? '')) return 'proofread'
  if (path === '/account/create_your_post' && url.searchParams.get('new') === 'true' && !url.searchParams.has('template_id')) return 'draft'
}

export function savedTemplateUrl(id: number) {
  return origin + '/account/create_your_post/post?template_id=' + id
}

export async function closeSavedTemplateTab(tabId: number, savedId: number, { proofreadCacheId, justCreated = false }: {
  proofreadCacheId?: string; justCreated?: boolean
} = {}) {
  const deadline = Date.now() + 8000
  do {
    const tab = await chrome.tabs.get(tabId).catch(() => undefined)
    if (!tab) return true
    if (tab.pinned) return false
    if (!tab.pendingUrl) {
      const url = tab.url ? new URL(tab.url) : undefined
      let sameSave = false
      if (url?.origin === origin && /^\/account(?:\/|$)/.test(url.pathname)) {
        const path = url.pathname.replace(/\/$/, '')
        const pageId = url.searchParams.get('template_id')
        const pageCacheId = url.searchParams.get('cache_id')
        const draft = templatePageStage(url.href) === 'draft'
        const sameProofread = pageCacheId !== null && proofreadCacheId === pageCacheId
        const accountLanding = pageCacheId === null && !draft && ['/account', '/account/all_templates', '/account/create_your_post'].includes(path)
        const saveRedirect = justCreated && (path === '/account/create_your_post/post' || (pageCacheId === null && !draft))
        sameSave = pageId === null ? sameProofread || accountLanding || saveRedirect : pageId === String(savedId)
      }
      if (sameSave) {
        if (await chrome.tabs.remove(tabId).then(() => true, () => false)) return true
      } else if (tab.status !== 'loading') return false
    }
    await new Promise(resolve => setTimeout(resolve, 200))
  } while (Date.now() < deadline)
  return false
}

function templateTitleKey(text: string) {
  return text.normalize('NFKC').replace(/[\p{Cf}\uFE0E\uFE0F]/gu, '').replace(/[^\p{L}\p{N}\p{M}]+/gu, ' ').trim().toLowerCase()
}

export function templateIdsForTitle(templates: ExistingTemplate[], title: string) {
  const expected = templateTitleKey(title)
  return templates.filter(item => templateTitleKey(item.title) === expected).map(item => item.id)
}

export function savedTemplateId(templates: ExistingTemplate[], title: string, previousIds: number[], legacyDate?: string) {
  const matches = [...new Set(templateIdsForTitle(templates, title))].filter(id => !previousIds.includes(id))
  if (matches.length === 1) return matches[0]
  if (matches.length || !legacyDate) return
  // Older receipts could include the new ID in their baseline after the proofread step.
  const sameDay = templateIdsForTitle(templates.filter(item => item.createdOn === legacyDate), title)
  if (sameDay.length === 1) return sameDay[0]
}

export async function savedTemplateOnTab(tabId: number | undefined, title: string, previousIds: number[]) {
  if (tabId === undefined) return
  const tab = await chrome.tabs.get(tabId).catch(() => undefined)
  if (!tab?.url || tab.pendingUrl || tab.status !== 'complete') return
  const url = new URL(tab.url)
  const id = url.searchParams.get('template_id') ?? ''
  if (url.origin !== origin || !/^\/account\/create_your_post(?:\/post)?\/?$/.test(url.pathname) ||
    url.searchParams.has('new') || !/^\d+$/.test(id) || previousIds.includes(Number(id))) return
  const [result] = await chrome.scripting.executeScript({ target: { tabId }, args: [id, templateTitleKey(title)],
    func: (expectedId, expectedTitle) => {
      const params = new URLSearchParams(location.search)
      if (location.origin !== 'https://skipthegames.com' || params.get('template_id') !== expectedId || params.has('new') ||
        !/^\/account\/create_your_post(?:\/post)?\/?$/.test(location.pathname)) return false
      const normalize = (text: string) => text.normalize('NFKC').replace(/[\p{Cf}\uFE0E\uFE0F]/gu, '')
        .replace(/[^\p{L}\p{N}\p{M}]+/gu, ' ').trim().toLowerCase()
      const headings = [...document.querySelectorAll<HTMLElement>('h1, h2, h3, [role=heading], [class*=title i], [id*=title i]')]
        .filter(el => el.getClientRects().length && getComputedStyle(el).visibility === 'visible')
        .map(el => el.innerText)
      const fields = location.pathname.replace(/\/$/, '').endsWith('/post') ? [] :
        [...document.querySelectorAll<HTMLInputElement>('input[type=text], input:not([type])')]
          .filter(input => input.form && input.getClientRects().length && /title/i.test(input.name + ' ' + input.placeholder))
          .map(input => input.value)
      return Boolean(expectedTitle && [...headings, ...fields, ...document.body.innerText.split(/\r?\n/)]
        .some(text => normalize(text) === expectedTitle))
    },
  }).catch(() => [])
  if (result?.result === true) return Number(id)
}

export class TemplateActionRejected extends Error {}

// Runs in the tab. Require the current template and the site's exact action before clicking.
function templateSaveAction(stage: 'draft' | 'proofread', title: string, expectedWords: string, click: boolean) {
  const path = location.pathname.replace(/\/$/, '')
  const params = new URLSearchParams(location.search)
  const expectedPage = stage === 'draft' ? path === '/account/create_your_post' && params.get('new') === 'true' && !params.has('template_id') :
    path === '/account/create_your_post/proofread' && /^\d+$/.test(params.get('cache_id') ?? '')
  if (location.origin !== 'https://skipthegames.com' || !expectedPage) return 'Skipthegames opened an unexpected page while saving.'

  const clean = (text: string) => text.normalize('NFC').trim().replace(/\s+/g, ' ')
  const visible = (el: HTMLElement) => el.getClientRects().length > 0 && getComputedStyle(el).visibility === 'visible' &&
    !el.closest('[hidden], [aria-hidden=true], [inert]')
  if (stage === 'draft') {
    const expected = clean(title)
    if (!expected || ![...document.querySelectorAll<HTMLInputElement>('input[type=text], input:not([type])')]
      .some(input => input.form && visible(input) && clean(input.value) === expected)) return 'title-unavailable'
  } else {
    // Skipthegames can render title emojis as images and split the title across elements.
    const titleWords = (text: string) => text.normalize('NFKC').replace(/[\p{Cf}\uFE0E\uFE0F]/gu, '')
      .replace(/[^\p{L}\p{N}\p{M}]+/gu, ' ').trim().toLowerCase()
    const headings = [...document.querySelectorAll<HTMLElement>(
      'h1, h2, h3, h4, h5, h6, [role=heading], [class*=title i], [id*=title i], a, strong',
    )].filter(visible)
    const candidates = [...document.body.innerText.split(/\r?\n/), ...headings.map(heading => heading.innerText)]
    if (!expectedWords || !candidates.some(candidate => titleWords(candidate) === expectedWords)) return 'title-unavailable'
  }

  const labels = stage === 'draft' ? ['create template'] : ['the template is good lets save it', 'this template is good lets save it']
  const actionText = (text: string) => clean(text.normalize('NFKC').replace(/\p{Cf}/gu, '').replace(/\p{Pd}/gu, ' ')
    .replace(/['‘’ʼ]/g, '')).toLowerCase()
  function matchesAction(element: HTMLElement) {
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
  const actions = controls.length ? controls : [...document.querySelectorAll<HTMLElement>('a, [onclick], label[for]')].filter(matchesAction)
  // The proofread page can repeat its save action above and below the preview.
  const action = stage === 'draft' && actions.length > 1 ? undefined : actions[0]
  if (!action) return 'action-unavailable'
  const formControl = action instanceof HTMLButtonElement || action instanceof HTMLInputElement ? action : undefined
  const target = action instanceof HTMLAnchorElement ? action.href :
    formControl?.getAttribute('formaction') || formControl?.form?.getAttribute('action')
  if (target && new URL(target, document.baseURI).origin !== location.origin) return 'The template action points outside Skipthegames.'
  if (click) action.click()
  return null
}

async function runTemplateAction(tabId: number, title: string, stage: 'draft' | 'proofread', click: boolean) {
  const deadline = Date.now() + 5000
  const expectedWords = templateTitleKey(title)
  let result: string | undefined
  do {
    const [entry] = await chrome.scripting.executeScript({ target: { tabId }, func: templateSaveAction,
      args: [stage, title, expectedWords, click] })
    if (entry?.result === null) return
    result = entry?.result
    if (result === undefined) throw new Error('Could not check the Skipthegames template page.')
    if (result !== 'action-unavailable' && result !== 'title-unavailable') throw new TemplateActionRejected(result)
    await new Promise(resolve => setTimeout(resolve, 200))
  } while (Date.now() < deadline)
  if (result === 'title-unavailable') throw new TemplateActionRejected('Could not confirm the template title on the Skipthegames ' + stage + ' page.')
  throw new TemplateActionRejected(stage === 'draft' ? 'Could not find the Create template button.' : 'Could not find “The template is good—let’s save it” on the proofread page.')
}

function verifyPostingCityCount(cities: string[]) {
  if (!cities.length || cities.length > maxCitiesPerTemplate || new Set(cities.map(postingCityKey)).size !== cities.length) {
    throw new Error(`The draft needs between 1 and ${maxCitiesPerTemplate} distinct posting cities.`)
  }
}

export async function createTemplateProofread(tabId: number, title: string, titleCity: string, cities: string[]) {
  verifyPostingCityCount(cities)
  const tab = await chrome.tabs.get(tabId)
  if (templatePageStage(tab.url) === 'draft') {
    await inspect(tabId, { mode: 'verifyLocation', title, titleCity, cities })
    await runTemplateAction(tabId, title, 'draft', true)
    const deadline = Date.now() + 15000
    while (true) {
      const next = await chrome.tabs.get(tabId)
      if (next.status === 'complete' && templatePageStage(next.url) === 'proofread') break
      if (Date.now() >= deadline || (next.url && new URL(next.url).origin !== origin)) {
        throw new Error('Skipthegames did not open the proofread page. Check the draft for validation errors.')
      }
      await new Promise(resolve => setTimeout(resolve, 200))
    }
  }
  await runTemplateAction(tabId, title, 'proofread', false)
}

export async function saveModelTemplate(tabId: number, title: string, beforeSave: () => Promise<void>) {
  await runTemplateAction(tabId, title, 'proofread', false)
  await beforeSave()
  await runTemplateAction(tabId, title, 'proofread', true)
}

function sameTemplatePage(expected: string, actual: string) {
  function canonical(value: string) {
    const url = new URL(value)
    if (url.origin === origin && url.pathname === '/account/create_your_post') url.searchParams.delete('cache_id')
    url.searchParams.sort()
    return url.href
  }
  return canonical(actual) === canonical(expected)
}

export type ExistingTemplate = { title: string; edit?: string; id: number; createdOn?: string }
type Draft = { title: string; fields: SavedTemplateField[]; locationKey?: string; category?: string }
type ModelTemplateSource = { tabId: number; url: string; name: string; draft: Draft; bodyKey: string; referenceBody: string }

export async function closeTemplateSourceTab(tabId: number, url: string) {
  const tab = await chrome.tabs.get(tabId).catch(() => undefined)
  if (tab?.url && sameTemplatePage(url, tab.pendingUrl || tab.url)) {
    await chrome.tabs.remove(tabId).catch(() => undefined)
  }
}

function templateBody<T extends TemplateControl>(controls: T[]) {
  const textareas = controls.filter(control => control.type === 'textarea')
  if (textareas.length === 1) return textareas[0]
  const matches = textareas.filter(control => /\b(post body|body|description|post content)\b/i.test(
    (control.name + ' ' + control.label).replace(/[_-]/g, ' '),
  ))
  return matches.length === 1 ? matches[0] : undefined
}

// This function runs in the tab and only reads the signed-in account's template list.
export async function accountTemplates(fresh: boolean, allPages = false): Promise<ExistingTemplate[]> {
  const isList = (url: URL) => url.origin === 'https://skipthegames.com' && /^\/account\/all_templates\/?$/.test(url.pathname)
  const pageUrl = new URL(location.href)
  if (!isList(pageUrl)) return []
  const signal = AbortSignal.timeout(allPages ? 20000 : 8000)
  async function readList(url: URL) {
    const response = await fetch(url, { cache: 'no-store', credentials: 'same-origin', signal })
    const loaded = new URL(response.url, url)
    if (!response.ok || !isList(loaded) || loaded.searchParams.get('page') !== url.searchParams.get('page')) return
    return new DOMParser().parseFromString(await response.text(), 'text/html')
  }

  const urls = allPages ? [pageUrl, ...[2, 3].map(number => {
    const url = new URL(pageUrl)
    url.searchParams.set('page', String(number))
    return url
  })] : [pageUrl]
  const pages = await Promise.all(urls.map(url => !fresh && url.href === pageUrl.href ? document : readList(url)))
  const templates: ExistingTemplate[] = []
  for (const [index, page] of pages.entries()) {
    if (!page) {
      if (!allPages) return []
      throw new Error(`Could not read page ${index + 1} of saved templates.`)
    }
    const base = urls[index]
    for (const row of page.querySelectorAll('tr')) {
      const links = [...row.querySelectorAll<HTMLAnchorElement>('a[href]')]
      const own = links.map(link => ({ link, url: new URL(link.getAttribute('href')!, base) }))
        .filter(({ url }) => url.origin === base.origin && url.pathname.startsWith('/account/'))
      const preview = own.find(({ url }) => /^\/account\/create_your_post\/post\/?$/.test(url.pathname) && /^\d+$/.test(url.searchParams.get('template_id') ?? ''))
      if (!preview) continue
      const label = preview.link.textContent?.trim() ?? ''
      const title = !label || /(?:…|\.\.\.)$/.test(label) ? preview.link.title.trim() || label : label
      if (!title) continue
      const edit = own.find(({ link }) => link.textContent?.trim().toLowerCase() === 'edit')
      const table = row.closest('table')
      const headings = table?.rows[0]?.cells
      const dateHeading = headings && [...headings].find(heading => /^date\s+created/i.test(heading.textContent?.trim() ?? ''))
      const index = dateHeading?.cellIndex ?? -1
      const createdOn = /\b\d{4}-\d{2}-\d{2}\b/.exec(row.cells[index]?.textContent ?? '')?.[0]
      templates.push({ title, edit: edit?.url.href, id: Number(preview.url.searchParams.get('template_id')), createdOn })
    }

  }
  return templates
}

export function findTemplate(templates: ExistingTemplate[], name: string, city: string, cityAliases: string[] = []) {
  function words(value: string) {
    return value.normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? []
  }
  const model = words(name)
  const cityWords = words(scheduledPrimaryCity(city)).join(' ')
  const cityNames = postingCityKey(city) === postingCityKey(tysonsCityNames[0])
    ? tysonsCityNames.map(alias => words(alias).join(' ')) : [cityWords, ...cityAliases.map(alias => words(alias).join(' '))]
  const contains = (title: string, phrase: string) => (' ' + words(title).join(' ') + ' ').includes(' ' + phrase + ' ')
  const [givenName] = model
  const candidates = givenName ? templates.filter(item => contains(postingTitleName(item.title) ?? item.title, givenName)) : []
  candidates.sort((left, right) => right.id - left.id)
  const matches = cityWords ? candidates.filter(item => cityNames.some(alias => contains(item.title, alias))) : []
  return {
    matching: matches[0],
    matches,
    source: candidates.find(item => item.edit),
  }
}

type FormRequest = { mode: 'read' } | { mode: 'inspect' } | { mode: 'readPostingCities'; templateId: number; category?: never } |
  { mode: 'verifyLocation'; title: string; titleCity: string; cities: string[]; category?: never } |
  { mode: 'location' | 'availableLocations'; category?: string; cities: PostingCity[] } |
  { mode: 'fill'; fields: TemplateWrite[]; category?: string; title: string; body: { key: string; text: string; html: string } }
type FormResult = { error?: string; draft?: Draft; controls?: TemplateControl[]; locationKey?: string; needsReview?: string[];
  postingCities?: string[]; availableCities?: PostingCity[]; unavailableCities?: PostingCity[] }

// Read the existing edit page and fill only a separate Create template page.
// This code runs in the page so it can read and update the active rich text editor.
export async function templateForm(request: FormRequest, cityAliases: string[] = []): Promise<FormResult> {
  const fail = (error: string) => ({ error })
  if (location.protocol !== 'https:' || location.hostname !== 'skipthegames.com' || !location.pathname.startsWith('/account/')) {
    return fail('Open the signed-in Skipthegames account.')
  }
  const normalize = (text: string) => text.trim().replace(/\s+/g, ' ').toLowerCase()
  const visible = (element: Element) => element.getClientRects().length > 0 &&
    getComputedStyle(element).visibility === 'visible' && !element.closest('[hidden], [aria-hidden=true], [inert]')
  const actions = [...document.querySelectorAll<HTMLElement>('button, input[type=submit], input[type=button], a, [role=button]')]
  const findAction = (label: string) => actions.find(el => visible(el) && [el.getAttribute('aria-label') ?? '',
    el instanceof HTMLInputElement ? el.value : el.textContent ?? '',
  ].some(value => normalize(value) === label))
  const params = new URLSearchParams(location.search)
  const precedes = (first: Node, last: Node) => Boolean(first.compareDocumentPosition(last) & Node.DOCUMENT_POSITION_FOLLOWING)
  function postingCityRows(before: HTMLElement) {
    type Row = { city: string; remove?: HTMLElement }
    const actionLabel = (action: HTMLElement) => normalize(action.getAttribute('aria-label') || action.textContent || '')
    const locationActions = [...document.querySelectorAll<HTMLElement>('a, button, [role=button]')]
      .filter(action => precedes(action, before) && visible(action))
    const cityActions = locationActions.filter(action => ['change city', 'remove city'].includes(actionLabel(action)))
    const addCity = locationActions.find(action => actionLabel(action) === 'add city')
    function cityTextNodes(root: Node) {
      const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT)
      const nodes: Node[] = []
      for (let node = walker.nextNode(); node; node = walker.nextNode()) {
        const parent = node.parentElement
        if (node.textContent?.trim() && parent && !parent.closest('select, script, style, a, button, [role=button]') && visible(parent)) nodes.push(node)
      }
      return nodes
    }
    const textNodes = cityTextNodes(document.body)
    const cityLabel = /^city\s*:/i
    const labelledCities = cityActions.map((action, index) => {
      const previous = cityActions[index - 1]
      const texts = textNodes.filter(node => precedes(node, action) && (!previous || precedes(previous, node)))
        .map(node => node.textContent!.trim())
      const labelIndex = texts.map(text => cityLabel.test(text)).lastIndexOf(true)
      const pairedRemove = previous && actionLabel(previous) === 'change city' && actionLabel(action) === 'remove city'
      const city = labelIndex < 0 ? '' : texts.slice(labelIndex).join(' ').replace(cityLabel, '').trim().replace(/\s+/g, ' ')
      return { city, labelled: labelIndex >= 0, pairedRemove, remove: actionLabel(action) === 'remove city' ? action : undefined }
    })
    if (labelledCities.some(({ labelled }) => labelled)) {
      const rows: Row[] = []
      for (const { city, labelled, pairedRemove, remove } of labelledCities) {
        if (city) rows.push({ city, remove })
        else if (!labelled && pairedRemove && rows.length) rows[rows.length - 1].remove = remove
        else return
      }
      return rows
    }

    const rows = new Map<Element, Row>()
    const matched = new Set<HTMLElement>()
    for (const action of cityActions) {
      if (matched.has(action)) continue
      for (let row = action.parentElement; row && !row.contains(before) && !(addCity && row.contains(addCity)); row = row.parentElement) {
        const rowActions = cityActions.filter(item => row.contains(item))
        if (new Set(rowActions.map(actionLabel)).size !== rowActions.length) break
        const firstAction = rowActions[0]
        const labels = cityTextNodes(row).filter(node => precedes(node, firstAction)).map(node => node.textContent!.trim())
        if (!labels.length) continue
        rows.set(row, { city: labels.join(' ').replace(/\s+/g, ' '), remove: rowActions.find(item => actionLabel(item) === 'remove city') })
        for (const item of rowActions) matched.add(item)
        break
      }
    }
    if (rows.size && matched.size === cityActions.length) return [...rows.values()]
  }
  if (request.mode === 'readPostingCities') {
    const save = findAction('save changes')
    if (params.get('template_id') !== String(request.templateId) || !save) {
      return fail('Could not verify that the selected template editor opened.')
    }
    const rows = postingCityRows(save)
    if (!rows?.length) return fail('Could not read the selected posting cities.')
    return { postingCities: rows.map(row => row.city) }
  }
  const title = [...document.querySelectorAll<HTMLInputElement>('input')]
    .find(input => input.type === 'text' && visible(input) && (/make it descriptive|title of your post/i.test(input.placeholder) ||
      /(?:^|[_\[\-])title(?:$|\]|[_\-])/i.test(input.name)))
  const form = title?.form
  if (!title || !form || !Array.from(form.elements).some(control => control instanceof HTMLTextAreaElement)) {
    return fail('Could not verify the title and body fields on the template form.')
  }
  const end = findAction(request.mode === 'read' ? 'save changes' : 'create template')
  if (request.mode === 'read' && !end && !/^\d+$/.test(params.get('template_id') ?? '')) {
    return fail('Could not verify that the existing template editor opened.')
  }
  if (request.mode !== 'read' && (location.pathname.replace(/\/$/, '') !== '/account/create_your_post' ||
    params.get('new') !== 'true' || params.has('template_id') || findAction('save changes') || !end)) {
    return fail('Skipthegames did not open a new template draft. No fields were changed.')
  }
  const beforeTitle = (el: HTMLElement) => precedes(el, title)
  type Editor = { getContent(): string; getContainer(): HTMLElement; setContent(value: string): void; save(): void }
  const tiny = (window as Window & { tinymce?: { get(id: string): Editor | null } }).tinymce
  const format = /^(text|number|tel|email|url|checkbox|radio|select-one|textarea)$/
  const controls = new Map<string, HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement>()
  const descriptions: TemplateControl[] = []
  const occurrences = new Map<string, number>()
  const compact = (value: string | null | undefined) => (value ?? '').trim().replace(/\s+/g, ' ').slice(0, 120)
  function labelText(element?: Element | null) {
    const copy = element?.cloneNode(true) as Element | undefined
    copy?.querySelectorAll('input, select, textarea, [contenteditable], iframe').forEach(control => control.remove())
    return compact(copy?.textContent)
  }
  type Control = HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement
  for (const control of document.querySelectorAll<Control>('input, select, textarea')) {
    const choice = control instanceof HTMLInputElement && ['checkbox', 'radio'].includes(control.type)
    const inDetails = control.form === form || choice || (precedes(title, control) && Boolean(end && precedes(control, end)))
    const editor = control instanceof HTMLTextAreaElement ? tiny?.get(control.id) : undefined
    const editorContainer = editor?.getContainer()
    const shown = visible(control) || (choice && [...(control.labels ?? [])].some(visible)) ||
      Boolean(editorContainer && visible(editorContainer))
    if (!inDetails || !shown || (request.mode === 'read' && control.disabled) ||
      control.matches('[readonly]') || !format.test(control.type) || control === title) continue
    const labelledBy = (control.getAttribute('aria-labelledby') ?? '').split(/\s+/)
      .map(id => id && labelText(document.getElementById(id))).filter(Boolean).join(' ')
    const label = compact(control.getAttribute('aria-label')) ||
      compact(labelledBy) || compact([...(control.labels ?? [])].map(labelText).join(' ')) ||
      compact(control.getAttribute('placeholder'))
    const group = labelText(control.closest('fieldset')?.querySelector(':scope > legend')) ||
      labelText(control.closest('tr')?.querySelector(':scope > th'))
    const name = control.name || control.id
    if (!name && !label) continue
    const base = JSON.stringify([name || label, control.type, choice ? control.value : ''])
    const occurrence = occurrences.get(base) ?? 0
    occurrences.set(base, occurrence + 1)
    const key = base + ':' + occurrence
    controls.set(key, control)
    descriptions.push({ key, name, type: control.type, label, group,
      options: control instanceof HTMLSelectElement ? [...control.options].map(option => ({
        label: compact(option.textContent), value: option.value,
      })) : undefined })
  }
  const read = (control: HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement) =>
    control instanceof HTMLTextAreaElement ? tiny?.get(control.id)?.getContent() ?? control.value : control.value
  const isLocationCaption = (text: string) => /^your\s+location[\s:*]*(?:\(?required\)?)?[\s*]*$/i.test(text.trim())
  const findLocationKey = () => {
    const textFields = descriptions.filter(field => field.type === 'text' && !controls.get(field.key)?.matches(':disabled'))
    const labelled = textFields.filter(field => [field.label, field.group].some(isLocationCaption))
    if (labelled.length) return labelled.length === 1 ? labelled[0]?.key : undefined

    // Skipthegames can render the caption and its input in separate columns without a label association.
    const nearby = new Set<string>()
    for (const caption of document.querySelectorAll('label, legend, th, td, dt, h2, h3, h4, div, span, p, strong, b, [role=rowheader]')) {
      if (!precedes(title, caption) || !isLocationCaption(caption.textContent ?? '') || !visible(caption)) continue
      for (let row = caption.parentElement; row && row !== form && !row.contains(title); row = row.parentElement) {
        const inputs = [...row.querySelectorAll<HTMLInputElement>('input')].filter(input => input.type === 'text' && visible(input))
        if (!inputs.length) continue
        const [input] = inputs
        if (inputs.length === 1 && input && (caption.contains(input) || precedes(caption, input))) {
          const field = textFields.find(item => controls.get(item.key) === input)
          if (field) nearby.add(field.key)
        }
        break
      }
    }
    if (nearby.size) return nearby.size === 1 ? [...nearby][0] : undefined

    const named = textFields.filter(field => /^(?:your location|post location|location)$/.test(
      field.name.toLowerCase().replace(/[^a-z]+/g, ' ').trim(),
    ))
    return named.length === 1 ? named[0]?.key : undefined
  }
  const locationKey = ['read', 'inspect', 'verifyLocation'].includes(request.mode) ? findLocationKey() : undefined
  // The category and city selectors precede the details form on this page.
  const category = [...document.querySelectorAll<HTMLSelectElement>('select')]
    .find(element => element.form !== form && beforeTitle(element) && element.getClientRects().length)
  if (request.mode === 'read') {
    return { draft: { title: title.value, locationKey, category: category?.selectedOptions[0]?.textContent?.trim(), fields: descriptions.map(description => {
      const control = controls.get(description.key)!
      return { ...description, value: read(control),
        checked: control instanceof HTMLInputElement && ['checkbox', 'radio'].includes(control.type) ? control.checked : undefined,
        selectedLabel: control instanceof HTMLSelectElement ? control.selectedOptions[0]?.textContent?.trim() : undefined }
    }) } }
  }
  if (request.mode === 'inspect') return { controls: descriptions, locationKey }
  const change = (element: HTMLElement) => {
    element.dispatchEvent(new Event('input', { bubbles: true }))
    element.dispatchEvent(new Event('change', { bubbles: true }))
  }
  const categoryName = request.category
  if ((request.mode === 'location' || request.mode === 'availableLocations') && category && categoryName &&
    category.selectedOptions[0]?.textContent?.trim() !== categoryName) {
    const option = [...category.options].find(item => item.textContent?.trim() === categoryName)
    if (option) {
      category.value = option.value
      change(category)
    }
  }
  if (request.mode === 'fill') {
    const body = controls.get(request.body.key)
    if (!(body instanceof HTMLTextAreaElement) || body.disabled) return fail('Could not confirm the destination post body.')
    const expectedTitle = request.title
    title.value = expectedTitle
    change(title)
    // Clear defaults first. The site warns when adding a checkbox while another
    // option in the same group is still checked, even if it is about to be cleared.
    for (const field of request.fields) {
      const control = controls.get(field.key)
      if (field.checked === false && control instanceof HTMLInputElement && control.type === 'checkbox' &&
        control.checked && !control.disabled) control.click()
    }
    for (const field of request.fields) {
      const control = controls.get(field.key)
      if (!control || control.disabled) continue
      if (control instanceof HTMLInputElement && field.checked !== undefined) {
        if (control.checked === field.checked) continue
        if (control.type === 'checkbox' || field.checked) {
          control.click()
          continue
        }
        control.checked = false
      } else if (control instanceof HTMLTextAreaElement && tiny?.get(control.id)) {
        const editor = tiny.get(control.id)!
        editor.setContent(field.value)
        editor.save()
      } else if (!(control instanceof HTMLSelectElement) || [...control.options].some(option => option.value === field.value)) {
        control.value = field.value
      }
      change(control)
    }
    const editor = tiny?.get(body.id)
    if (editor) {
      editor.setContent(request.body.html)
      editor.save()
    } else {
      body.value = request.body.text
    }
    change(body)
    await new Promise(resolve => setTimeout(resolve, 350))
    const fields = request.fields.filter(field => {
      const control = controls.get(field.key)
      if (!control?.isConnected || control.disabled) return true
      return field.checked !== undefined && control instanceof HTMLInputElement ? control.checked !== field.checked : read(control) !== field.value
    }).map(field => field.label)
    if (categoryName && category?.selectedOptions[0]?.textContent?.trim() !== categoryName) fields.push('Category')
    if (!title.isConnected || title.value !== expectedTitle) fields.push('Title')
    const compactBody = (value: string) => value.trim().replace(/\s+/g, ' ')
    if (!body.isConnected) {
      fields.push('Post body')
    } else if (editor) {
      function describeBody(html: string) {
        const parsed = document.createElement('template')
        parsed.innerHTML = html
        const content = parsed.content
        content.querySelectorAll('br, p, li, div').forEach(element => element.after(document.createTextNode(' ')))
        const styles = [...content.querySelectorAll<HTMLElement>('[style]')].map(element => element.style)
        const absoluteLink = document.createElement('a')
        return {
          text: compactBody(content.textContent ?? ''),
          bold: content.querySelectorAll('strong, b').length + styles.filter(style => style.fontWeight === 'bold' || style.fontWeight === '700').length,
          colors: styles.filter(style => style.color).length,
          sizes: styles.filter(style => style.fontSize).length,
          lists: [...content.querySelectorAll('ol, ul')].map(list => [list.localName, list.getAttribute('start') ?? '1', list.children.length]),
          links: [...content.querySelectorAll('a[href]')].map(link => {
            absoluteLink.href = link.getAttribute('href') ?? ''
            return absoluteLink.href
          }),
        }
      }
      const { text: expectedText, ...expectedFormatting } = describeBody(request.body.html)
      const { text: savedText, ...savedFormatting } = describeBody(editor.getContent())
      if (savedText !== expectedText) fields.push('Post body')
      if (JSON.stringify(savedFormatting) !== JSON.stringify(expectedFormatting)) fields.push('Post body formatting')
    } else if (compactBody(body.value) !== compactBody(request.body.text)) {
      fields.push('Post body')
    }
    return { needsReview: fields }
  }
  // The posting cities are a separate control from the profile's "Your location" text.
  const exact = (a: string, b: string) => a.trim().localeCompare(b.trim(), undefined, { sensitivity: 'base' }) === 0
  const links = (text: string) => [...document.querySelectorAll<HTMLElement>('a, button')]
    .filter(element => beforeTitle(element) && exact(element.textContent ?? '', text) && element.getClientRects().length)
  const locationSelects = () => [...document.querySelectorAll<HTMLSelectElement>('select')].filter(element => beforeTitle(element) && visible(element))
  function regionOption(label: string) {
    const options = locationSelects().flatMap(element => [...element.options]
      .filter(option => !option.disabled && exact(option.textContent ?? '', label)).map(option => ({ element, option })))
    return options.length === 1 ? options[0] : undefined
  }
  async function waitFor<T>(check: () => T | undefined, timeout = 8000) {
    const deadline = Date.now() + timeout
    do {
      const result = check()
      if (result !== undefined) return result
      await new Promise(resolve => setTimeout(resolve, 200))
    } while (Date.now() < deadline)
  }
  const withoutQualifier = (name: string) => name.replace(/\s*\([^)]*\)\s*$/, '')
  function sameCity(first: string, second: string) {
    const a = withoutQualifier(first)
    const b = withoutQualifier(second)
    return exact(a, b) || (cityAliases.some(alias => exact(a, alias)) && cityAliases.some(alias => exact(b, alias)))
  }
  function cityOption(options: HTMLOptionElement[], city: string) {
    const matches = options.filter(option => exact(option.textContent ?? '', city))
    if (matches.length === 1) return matches[0]
    const qualified = options.filter(option => sameCity(option.textContent ?? '', city))
    return qualified.length === 1 ? qualified[0] : undefined
  }
  function displayedCity(city: string) {
    const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT)
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      const parent = node.parentElement
      if (parent && beforeTitle(parent) && !parent.closest('select, script, style, a, button') &&
        visible(parent) && sameCity(node.textContent ?? '', city)) return parent
    }
    return false
  }
  if (request.mode === 'verifyLocation') {
    const field = locationKey && controls.get(locationKey)
    if (title.value !== request.title) return fail('The draft title no longer matches the title prepared for ' + request.titleCity + '.')
    if (!field || field.matches(':disabled') || read(field).trim().normalize('NFC') !== request.titleCity.normalize('NFC')) {
      return fail('The “Your location” field must match the title city (' + request.titleCity + ').')
    }
    const actual = postingCityRows(title)?.map(row => row.city)
    if (!actual) return fail('Could not verify the selected posting cities in the draft.')
    const missing = request.cities.filter(city => !actual.some(value => sameCity(city, value)))
    if (missing.length) return fail('These posting cities are missing from the draft: ' + missing.join(', ') + '.')
    if (actual.length !== request.cities.length || actual.some(city => !request.cities.some(value => sameCity(city, value)))) {
      return fail('The draft contains posting cities outside the verified selection or has repeated cities.')
    }
    return {}
  }
  const [primary, ...nearby] = request.cities
  if (!primary) return { postingCities: [] }
  const limit = request.cities.length
  async function cityPicker(place: PostingCity) {
    const region = await waitFor(() => regionOption(place.region), 5000)
    if (!region) return
    function populatedPicker() {
      const element = locationSelects().find(select => region && precedes(region.element, select) && !select.disabled)
      const options = element ? [...element.options].filter(option => option.value && !option.disabled &&
        !/^(?:please\s+)?(?:select|choose)(?:\s+(?:a\s+)?city)?$/i.test(option.textContent?.trim() ?? '')) : []
      return element && options.length ? { element, options } : undefined
    }
    const switchingRegion = region.element.value !== region.option.value
    const previous = populatedPicker()
    if (switchingRegion || !previous) {
      region.element.value = region.option.value
      change(region.element)
    }
    const picker = await waitFor(() => {
      const next = populatedPicker()
      return next && (!switchingRegion || !next.options.every(option => previous?.options.includes(option))) ? next : undefined
    }, 5000)
    return picker
  }
  async function choose(place: PostingCity) {
    const picker = await cityPicker(place)
    const option = picker && cityOption(picker.options, place.city)
    if (!picker || !option) return false
    picker.element.value = option.value
    change(picker.element)
    return Boolean(await waitFor(() => displayedCity(place.city) ? true : undefined, 5000))
  }
  function openNearbyPicker(place: PostingCity) {
    if (regionOption(place.region)) return true
    const add = links('add city').at(-1)
    if (!add) return false
    add.click()
    return true
  }
  if (request.mode === 'availableLocations') {
    const regions = [...new Set(request.cities.map(place => place.region))]
    const requestedRegion = () => regions.find(region => regionOption(region))
    if (!requestedRegion()) (links('change city')[0] ?? links('add city').at(-1))?.click()
    await waitFor(requestedRegion, 5000)
    const supported = new Set<PostingCity>()
    for (const region of regions) {
      if (!regionOption(region)) continue
      const places = request.cities.filter(place => place.region === region)
      const picker = await cityPicker(places[0])
      if (!picker) continue
      for (const place of places) if (cityOption(picker.options, place.city)) supported.add(place)
    }
    return {
      availableCities: request.cities.filter(place => supported.has(place)),
      unavailableCities: request.cities.filter(place => !supported.has(place)),
    }
  }
  if (!displayedCity(primary.city)) {
    links('change city')[0]?.click()
    if (!await choose(primary)) return { postingCities: [] }
  }
  // Keep the confirmed primary row and clear inherited posting cities before adding the verified group.
  while (true) {
    const current = postingCityRows(title)
    if (!current?.some(row => sameCity(row.city, primary.city))) return fail('Could not isolate the primary posting city from the inherited cities.')
    if (current.length === 1) break
    const extra = current.find(row => !sameCity(row.city, primary.city)) ?? current.at(-1)
    if (!extra?.remove) return fail('Could not clear an inherited posting city.')
    extra.remove.click()
    if (!await waitFor(() => {
      const remaining = postingCityRows(title)
      return remaining && remaining.length < current.length ? true : undefined
    }, 3000)) {
      return fail('Could not clear an inherited posting city.')
    }
  }
  const selected = [primary.city]
  for (const place of nearby) {
    if (selected.length >= limit) break
    if (selected.some(city => exact(city, place.city))) continue
    if (!openNearbyPicker(place)) break
    if (await choose(place)) selected.push(place.city)
  }
  return { postingCities: selected }
}

async function openTemplatePage(url: string, active = true) {
  const tab = await chrome.tabs.create({ url, active })
  if (tab.id === undefined) throw new Error('Could not open the Skipthegames tab.')
  await waitForApprovedPage(tab.id, url, sameTemplatePage)
  return tab.id
}

export async function loadAccountTemplates(fresh = false, { allowEmpty = false, allPages = false } = {}) {
  const { id: tabId } = await chrome.tabs.create({ url: listUrl, active: false })
  if (tabId === undefined) throw new Error('Could not open the Skipthegames tab.')
  try {
    await waitForApprovedPage(tabId, listUrl, sameTemplatePage)
    const [list] = await chrome.scripting.executeScript({ target: { tabId }, func: accountTemplates, args: [fresh, allPages] })
    if (!list?.result || (!allowEmpty && !list.result.length)) throw new Error('No templates were found in the signed-in account.')
    return list.result
  } finally {
    const tab = await chrome.tabs.get(tabId).catch(() => undefined)
    if (tab && ((allowEmpty && !tab.active) || (tab.url && sameTemplatePage(listUrl, tab.pendingUrl || tab.url)))) {
      await chrome.tabs.remove(tabId).catch(() => undefined)
    }
  }
}

export async function readSavedTemplateCities(template: ExistingTemplate) {
  const edit = template.edit
  if (!edit || new URL(edit).origin !== origin) throw new Error('The existing template has no edit link.')
  const { id: tabId } = await chrome.tabs.create({ url: edit, active: false })
  if (tabId === undefined) throw new Error('Could not open the existing template.')
  try {
    await waitForApprovedPage(tabId, edit, sameTemplatePage)
    const { postingCities } = await inspect(tabId, { mode: 'readPostingCities', templateId: template.id })
    if (!postingCities?.length) throw new Error('Could not read the selected posting cities.')
    return [...new Map(postingCities.map(city => [postingCityKey(city), city])).values()]
  } finally {
    const tab = await chrome.tabs.get(tabId).catch(() => undefined)
    if (tab && !tab.active) await chrome.tabs.remove(tabId).catch(() => undefined)
  }
}

export async function availablePostingCities(cities: PostingCity[], category?: string) {
  const tabId = await openTemplatePage(createUrl, false)
  try {
    const result = await navigator.locks.request(templateEditorLock, async () => {
      await chrome.tabs.update(tabId, { active: true })
      return inspect(tabId, { mode: 'availableLocations', category, cities })
    })
    return { cities: result.availableCities ?? [], unavailable: result.unavailableCities ?? [] }
  } finally {
    // This tab is only used to inspect the new-template picker.
    await chrome.tabs.remove(tabId).catch(() => undefined)
  }
}

async function inspect(tabId: number, request: FormRequest) {
  const deadline = Date.now() + 8000
  let error: string | undefined
  do {
    const [inspection] = await chrome.scripting.executeScript({ target: { tabId }, world: 'MAIN', func: templateForm, args: [request, tysonsCityNames] })
    if (inspection?.result && !inspection.result.error) return inspection.result
    error = inspection?.result?.error
    await new Promise(resolve => setTimeout(resolve, 350))
  } while (Date.now() < deadline)
  throw new Error(error || 'Could not read the Skipthegames form.')
}

async function readSourceDraft(tabId: number, expectedTitle: string) {
  const read = await inspect(tabId, { mode: 'read' })
  if (!read.draft) throw new Error('Could not read the existing template.')
  const cleanTitle = (value: string) => value.trim().replace(/\s+/g, ' ').normalize('NFC')
  if (cleanTitle(read.draft.title) !== cleanTitle(expectedTitle)) throw new Error('The edit page title differs from the selected template.')
  return read.draft
}

export async function readModelTemplateSource(templates: ExistingTemplate[], model: { name: string }, city: string,
  savedIds?: ReadonlySet<number>): Promise<ModelTemplateSource> {
  function select(available: ExistingTemplate[]) {
    const { matching, source } = findTemplate(available, model.name, city)
    return matching?.edit ? matching : source
  }
  const reference = select(templates.filter(template => !savedIds?.has(template.id))) ?? select(templates)
  const edit = reference?.edit
  if (!edit) throw new Error('No editable template matched ' + model.name + '.')
  const modelName = model.name.split(/\s+from\s+/i)[0].trim()
  const name = reference.title.toLowerCase().includes(modelName.toLowerCase()) ? modelName : modelName.split(/\s+/)[0] ?? modelName
  const tabId = await openTemplatePage(edit, false)
  const { draft, sourceBody } = await navigator.locks.request(templateEditorLock, async () => {
    await chrome.tabs.update(tabId, { active: true })
    let draft = await readSourceDraft(tabId, reference.title)
    let sourceBody = templateBody(draft.fields)
    const deadline = Date.now() + 5000
    while (!sourceBody?.value.trim() && Date.now() < deadline) {
      await new Promise(resolve => setTimeout(resolve, 350))
      draft = await readSourceDraft(tabId, reference.title)
      sourceBody = templateBody(draft.fields)
    }
    if (!sourceBody) throw new Error('Could not identify a single reference post body.')
    return { draft, sourceBody }
  }).catch(async reason => {
    await closeTemplateSourceTab(tabId, edit)
    throw reason
  })
  return { tabId, url: edit, name, draft, bodyKey: sourceBody.key, referenceBody: readReferenceBody(sourceBody.value) }
}

export function formatPhotoAttachmentStatus(name: string, selection: ModelPhotos, result?: AttachPhotoResult) {
  if (selection.libraryError) return ' ' + selection.libraryError
  if (!selection.candidateCount) return ' No eligible photos were found for ' + name + ' in Model pics.'
  if (!result) return ' Review the photo fields before saving.'
  if (!selection.photos.length) return ' No additional distinct photos were available.'
  const parts = [' Uploaded ' + result.attached + ' of ' + selection.photos.length + ' selected photos.']
  if (result.skippedNoSlot) parts.push(' Skipthegames had ' + result.attached + ' available photo slots.')
  if (result.attachFailed) parts.push(' Skipthegames did not confirm ' + result.attachFailed + ' photo uploads.')
  return parts.join('')
}

export async function prepareModelTemplate(source: ModelTemplateSource,
  schedule: { date: string; timezone: string; titleIndex: number; titleCity?: string },
  geography: { cities: PostingCity[]; note?: string },
  openings: { read: () => readonly string[]; reserve: (pattern: string) => void },
  selection: ModelPhotos = { photos: [], candidateCount: 0 },
  onProgress?: (message: string) => void) {
  const { name, referenceBody, tabId: sourceTab } = source
  const limit = geography.cities.length
  const primary = geography.cities[0]
  if (!primary) throw new Error(geography.note || 'Could not resolve the primary posting city.')
  verifyPostingCityCount(geography.cities.map(place => place.city))
  const city = primary.city.replace(/\s*\([^)]*\)\s*$/, '').trim()
  const titleCity = scheduledPrimaryCity(withoutAgeRestrictionEmoji(schedule.titleCity ?? city).replace(/\s*\([^)]*\)\s*$/, '').trim())
  let draft = source.draft
  const reference = { name, city: titleCity, date: schedule.date, timezone: schedule.timezone, titleIndex: schedule.titleIndex,
    title: draft.title, body: referenceBody }
  onProgress?.('Preparing the title and body…')
  let earlierOpenings = openings.read()
  let copy = await writePostingCopy(reference, earlierOpenings)
  let currentOpenings = openings.read()
  while (openingSimilarity(copy.body, reference, currentOpenings) && !openingSimilarity(copy.body, reference, earlierOpenings)) {
    earlierOpenings = currentOpenings
    copy = await writePostingCopy(reference, earlierOpenings)
    currentOpenings = openings.read()
  }
  const openingPattern = postingOpeningPattern(copy.body, reference)
  openings.reserve(openingPattern)
  if (modelScheduleDate(schedule.timezone) !== schedule.date) throw new Error('The scheduled day changed before the draft was ready.')
  onProgress?.('Opening the draft and setting posting locations…')
  const draftTab = await openTemplatePage(createUrl, false)
  const { controls, locationKey, selected } = await navigator.locks.request(templateEditorLock, async () => {
    await chrome.tabs.update(draftTab, { active: true })
    const postingCity = await inspect(draftTab, { mode: 'location', category: draft.category, cities: geography.cities })
    const selected = postingCity.postingCities ?? []
    if (!selected.some(value => postingCityKey(value) === postingCityKey(city))) {
      throw new Error('Skipthegames did not confirm ' + city + ' as the primary posting location.')
    }
    const selectedKeys = new Set(selected.map(postingCityKey))
    const missing = geography.cities.filter(place => !selectedKeys.has(postingCityKey(place.city)))
    if (missing.length) throw new Error('Skipthegames did not confirm these verified posting cities: ' + missing.map(place => place.city).join(', ') + '.')
    const inspection = await inspect(draftTab, { mode: 'inspect' })
    if (!inspection.controls) throw new Error('Could not read the new form controls.')
    const expectedChoices = inspection.controls.filter(field => field.type === 'checkbox' || field.type === 'radio').length
    const enoughSourceFields = () => draft.fields.filter(field => field.checked !== undefined).length >= Math.ceil(expectedChoices * .8)
    if (!enoughSourceFields()) {
      await chrome.tabs.update(sourceTab, { active: true })
      const deadline = Date.now() + 12000
      while (!enoughSourceFields() && Date.now() < deadline) {
        await new Promise(resolve => setTimeout(resolve, 400))
        draft = await readSourceDraft(sourceTab, source.draft.title)
      }
      if (!enoughSourceFields()) {
        throw new Error('The source editor exposed only ' + draft.fields.length + ' fields for a draft with ' + inspection.controls.length + ' controls.')
      }
    }
    return { controls: inspection.controls, locationKey: inspection.locationKey, selected }
  })
  const draftBody = templateBody(controls)
  if (!draftBody) throw new Error('Could not identify a single destination post body.')
  const otherFields = draft.fields.filter(field => field.key !== source.bodyKey)
  if (!locationKey) throw new Error('Could not identify a single “Your location” field for ' + titleCity + '.')
  onProgress?.('Filling and checking the template fields…')
  const plan = await mapTemplateFields(otherFields.filter(field => field.key !== draft.locationKey),
    controls.filter(field => field.key !== draftBody.key && field.key !== locationKey))
  plan.writes.push({ key: locationKey, value: titleCity, label: 'Your location' })
  const fill = await navigator.locks.request(templateEditorLock, async () => {
    await chrome.tabs.update(draftTab, { active: true })
    const [res] = await chrome.scripting.executeScript({
      target: { tabId: draftTab }, world: 'MAIN', func: templateForm,
      args: [{ mode: 'fill', fields: plan.writes, category: draft.category, title: copy.title,
        body: { key: draftBody.key, text: copy.body, html: postingBodyHtml(copy.body) } }],
    })
    if (!res?.result || res.result.error) throw new Error(res?.result?.error || 'Could not fill the new template.')
    await inspect(draftTab, { mode: 'verifyLocation', title: copy.title, titleCity, cities: geography.cities.map(place => place.city) })
    return res.result
  })
  if (selection.photos.length) onProgress?.('Uploading model photos…')
  const photoResult = selection.photos.length
    ? await attachTemplatePhotos(draftTab, selection.photos).catch(() => ({ attached: 0, attachFailed: selection.photos.length, skippedNoSlot: 0 }))
    : { attached: 0, attachFailed: 0, skippedNoSlot: 0 }
  const photoStatus = formatPhotoAttachmentStatus(name, selection, photoResult)
  const photoBadge = photoStatus.trim()
  const photoError = selection.libraryError
    ? selection.libraryError
    : selection.photos.length && (photoResult.attached === 0 || photoResult.attachFailed > 0 ||
      (selection.requireAll && photoResult.attached !== selection.photos.length))
      ? photoBadge
      : undefined
  const location = ' Set ' + selected.length + ' of ' + limit + ' posting locations.' +
    (selected.length < limit ? ' Review the remaining posting locations.' : '')
  const issues = [...new Set([...plan.unresolved, ...(fill.needsReview ?? [])])]
  const fields = ' Mapped ' + plan.writes.length + ' of ' + otherFields.length + ' other source fields.' +
    (issues.length ? ' Review these fields: ' + issues.join(', ') + '.' : ' Verified all mapped values.')
  const ai = plan.aiError ? ' Ollama could not review uncertain fields: ' + plan.aiError : plan.aiMatches ? ' Ollama matched ' + plan.aiMatches + ' additional fields.' : ''
  const openingReview = copy.openingNeedsReview ? ' Review the opening. Its wording is similar to another draft in this batch.' : ''
  const copyStatus = copy.protectedSource
    ? 'Preserved the original rates, contacts, links, and body without adding an extra header.'
    : 'Reviewed the body without adding an extra header.'
  const cities = geography.cities.map(place => ({ ...place, added: true }))
  return { tabId: draftTab, city, cities, photoBadge, photoError, openingPattern,
    copy: { sourceTitle: draft.title, sourceBody: referenceBody, title: copy.title, titleCity, body: copy.body },
    message: photoError ?? (copyStatus + location + fields + ai +
    (geography.note ? ' ' + geography.note : '') + openingReview + photoStatus) }
}
